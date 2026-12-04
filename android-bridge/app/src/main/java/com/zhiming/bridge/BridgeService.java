package com.zhiming.bridge;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStatsManager;
import android.content.Context;
import android.content.Intent;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.net.TrafficStats;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.provider.Settings;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;

import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

public class BridgeService extends Service implements SensorEventListener {
    private static final String BASE = "http://127.0.0.1:8100";
    private final Handler handler = new Handler(Looper.getMainLooper());
    private SensorManager sensorManager;
    private float light = -1f;
    private float[] gravity = null;
    private long lastPost = 0;
    private long lastCpuTotal = 0;
    private long lastCpuIdle = 0;
    private long lastRx = 0;
    private long lastTx = 0;
    private long lastNetAt = 0;
    private WindowManager overlayManager = null;
    private View overlayView = null;
    public static final String ACTION_SHOW_OVERLAY = "com.zhiming.bridge.SHOW_OVERLAY";
    public static final String ACTION_HIDE_OVERLAY = "com.zhiming.bridge.HIDE_OVERLAY";
    private static boolean overlayWanted = false;
    private WindowManager.LayoutParams overlayParams = null;
    private float walkSpeed = 1.2f;
    private float walkDir = 1f;
    private long walkPausedUntil = 0;
    private float targetX = -1f;
    private float targetY = -1f;
    private long pauseUntil = 0;
    private boolean shyMode = false;

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            new Thread(BridgeService.this::collectAndPost).start();
            handler.postDelayed(this, 30000);
        }
    };

    @Override public void onCreate() {
        super.onCreate();
        NotificationChannel channel = new NotificationChannel("bridge", "智命桥", NotificationManager.IMPORTANCE_LOW);
        getSystemService(NotificationManager.class).createNotificationChannel(channel);
        Notification notification = new Notification.Builder(this, "bridge")
                .setContentTitle("智命桥运行中")
                .setContentText("每 30 秒把系统状态同步给豆宝")
                .setSmallIcon(android.R.drawable.ic_menu_info_details)
                .build();
        startForeground(1, notification);
        sensorManager = (SensorManager) getSystemService(Context.SENSOR_SERVICE);
        if (sensorManager != null) {
            Sensor lightSensor = sensorManager.getDefaultSensor(Sensor.TYPE_LIGHT);
            if (lightSensor != null) sensorManager.registerListener(this, lightSensor, SensorManager.SENSOR_DELAY_NORMAL);
        }
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        handler.removeCallbacks(tick);
        handler.post(tick);
        if (intent != null && ACTION_SHOW_OVERLAY.equals(intent.getAction())) {
            overlayWanted = true;
            showOverlay();
        } else if (intent != null && ACTION_HIDE_OVERLAY.equals(intent.getAction())) {
            overlayWanted = false;
            hideOverlay();
        }
        return START_STICKY;
    }

    private void showOverlay() {
        if (overlayView != null) return;
        if (!Settings.canDrawOverlays(this)) {
            post("bridge-error", "没有悬浮窗权限");
            return;
        }
        overlayManager = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
        if (overlayManager == null) return;
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.TRANSPARENT);

        WebView web = new WebView(this);
        web.addJavascriptInterface(new OverlayBridge(), "ZhiMingOverlay");
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        web.setBackgroundColor(Color.TRANSPARENT);
        web.loadUrl("http://127.0.0.1:8100/?overlay=1&t=" + System.currentTimeMillis());

        WindowManager.LayoutParams params = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                (int) (300 * getResources().getDisplayMetrics().density),
                Build.VERSION.SDK_INT >= 26
                        ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                        : WindowManager.LayoutParams.TYPE_PHONE,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
                PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.TOP | Gravity.START;
        android.util.DisplayMetrics metrics = getResources().getDisplayMetrics();
        params.x = Math.max(0, metrics.widthPixels - (int) (190 * metrics.density));
        params.y = Math.max(0, metrics.heightPixels - (int) (320 * metrics.density));
        params.width = (int) (180 * metrics.density);

        FrameLayout.LayoutParams webParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT);
        root.addView(web, webParams);

        Button drag = new Button(this);
        drag.setText("✥");
        drag.setTextSize(12);
        drag.setBackgroundColor(Color.argb(90, 0, 0, 0));
        drag.setTextColor(Color.argb(200, 255, 255, 255));
        FrameLayout.LayoutParams dragParams = new FrameLayout.LayoutParams(
                (int) (34 * getResources().getDisplayMetrics().density),
                (int) (30 * getResources().getDisplayMetrics().density));
        dragParams.gravity = Gravity.TOP | Gravity.END;
        root.addView(drag, dragParams);
        final int[] startX = new int[2];
        final int[] startY = new int[2];
        drag.setOnTouchListener((v, event) -> {
            if (event.getAction() == MotionEvent.ACTION_DOWN) {
                walkPausedUntil = System.currentTimeMillis() + 4000;
                startX[0] = params.x;
                startY[0] = params.y;
                startX[1] = (int) event.getRawX();
                startY[1] = (int) event.getRawY();
                return true;
            }
            if (event.getAction() == MotionEvent.ACTION_MOVE) {
                params.x = startX[0] + (int) event.getRawX() - startX[1];
                params.y = startY[0] + (int) event.getRawY() - startY[1];
                try { overlayManager.updateViewLayout(root, params); } catch (Exception ignored) {}
                return true;
            }
            return false;
        });



        Button close = new Button(this);
        close.setText("×");
        close.setTextSize(12);
        close.setBackgroundColor(Color.argb(90, 0, 0, 0));
        close.setTextColor(Color.argb(200, 255, 255, 255));
        close.setOnClickListener(v -> { overlayWanted = false; hideOverlay(); });
        FrameLayout.LayoutParams closeParams = new FrameLayout.LayoutParams(
                (int) (30 * getResources().getDisplayMetrics().density),
                (int) (30 * getResources().getDisplayMetrics().density));
        closeParams.gravity = Gravity.TOP | Gravity.START;
        root.addView(close, closeParams);
        overlayParams = params;
        walkPausedUntil = 0;
        try {
            overlayManager.addView(root, params);
            overlayView = root;
            startWalker();
        } catch (Exception error) {
            post("bridge-error", "悬浮窗失败 " + error.getClass().getSimpleName());
        }
    }

    public class OverlayBridge {
        @android.webkit.JavascriptInterface
        public void hide() {
            handler.post(() -> { overlayWanted = false; hideOverlay(); });
        }

        @android.webkit.JavascriptInterface
        public void dragBy(float dx, float dy) {
            handler.post(() -> {
                if (overlayParams == null || overlayManager == null || overlayView == null) return;
                float density = getResources().getDisplayMetrics().density;
                android.util.DisplayMetrics metrics = getResources().getDisplayMetrics();
                int maxX = metrics.widthPixels - (int) (180 * density);
                int maxY = metrics.heightPixels - (int) (300 * density) - (int) (40 * density);
                overlayParams.x = Math.max(0, Math.min(maxX, overlayParams.x + (int) (dx * density)));
                overlayParams.y = Math.max(0, Math.min(maxY, overlayParams.y + (int) (dy * density)));
                walkPausedUntil = System.currentTimeMillis() + 3000;
                targetX = -1f;
                try { overlayManager.updateViewLayout(overlayView, overlayParams); } catch (Exception ignored) {}
            });
        }

        @android.webkit.JavascriptInterface
        public void setExpression(String expression) {
            float speed;
            switch (expression == null ? "" : expression) {
                case "happy": speed = 2.4f; break;
                case "surprised": speed = 1.9f; break;
                case "angry": speed = 2.0f; break;
                case "sad": speed = 0.5f; break;
                case "shy": speed = 0.25f; break;
                default: speed = 1.2f;
            }
            handler.post(() -> {
                walkSpeed = speed;
                shyMode = "shy".equals(expression);
            });
        }
    }

    private void startWalker() {
        handler.postDelayed(new Runnable() {
            @Override public void run() {
                if (overlayView == null || overlayParams == null) {
                    handler.postDelayed(this, 200);
                    return;
                }
                long now = System.currentTimeMillis();
                if (now < walkPausedUntil || now < pauseUntil) {
                    handler.postDelayed(this, 60);
                    return;
                }
                android.util.DisplayMetrics metrics = getResources().getDisplayMetrics();
                int maxX = Math.max(1, metrics.widthPixels - (int) (180 * metrics.density));
                int maxY = Math.max(1, metrics.heightPixels - (int) (300 * metrics.density) - (int) (40 * metrics.density));
                if (targetX < 0 || targetY < 0) {
                    if (shyMode) {
                        targetX = (overlayParams.x < maxX / 2) ? 4 : maxX - 4;
                        targetY = maxY - 10;
                    } else {
                        targetX = 20 + (float) Math.random() * Math.max(1, maxX - 40);
                        targetY = maxY * (0.35f + (float) Math.random() * 0.55f);
                    }
                }
                float dx = targetX - overlayParams.x;
                float dy = targetY - overlayParams.y;
                float distance = (float) Math.sqrt(dx * dx + dy * dy);
                if (distance < 6f) {
                    targetX = -1f;
                    targetY = -1f;
                    pauseUntil = now + 2500 + (long) (Math.random() * 4000);
                } else if (walkSpeed > 0.05f) {
                    float step = walkSpeed * 6f;
                    float factor = Math.min(1f, step / distance);
                    overlayParams.x = Math.max(0, Math.min(maxX, Math.round(overlayParams.x + dx * factor)));
                    overlayParams.y = Math.max(0, Math.min(maxY, Math.round(overlayParams.y + dy * factor)));
                    try { overlayManager.updateViewLayout(overlayView, overlayParams); } catch (Exception ignored) {}
                }
                handler.postDelayed(this, 50);
            }
        }, 50);
    }

    private void hideOverlay() {
        if (overlayView != null && overlayManager != null) {
            try { overlayManager.removeView(overlayView); } catch (Exception ignored) {}
        }
        overlayView = null;
        overlayParams = null;
    }

    @Override public void onDestroy() {
        hideOverlay();
        handler.removeCallbacks(tick);
        if (sensorManager != null) sensorManager.unregisterListener(this);
        super.onDestroy();
    }

    private void collectAndPost() {
        BatteryManager battery = (BatteryManager) getSystemService(Context.BATTERY_SERVICE);
        int level = battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
        boolean charging = battery.isCharging();
        int tempTenths = 0;
        try {
            android.content.Intent batteryIntent = registerReceiver(null,
                    new android.content.IntentFilter(android.content.Intent.ACTION_BATTERY_CHANGED));
            if (batteryIntent != null) tempTenths = batteryIntent.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0);
        } catch (Exception ignored) {
        }
        post("battery", "电量 " + level + "%，" + (charging ? "充电中" : "未充电")
                + (tempTenths > 0 ? "，电池温度 " + (tempTenths / 10.0) + "℃" : ""));

        String foreground = foregroundPackage();
        if (foreground != null) post("foreground", "前台应用 " + foreground);

        if (NotifyListener.count > 0) post("notification", "通知栏有 " + NotifyListener.count + " 条通知");
        if (light >= 0) post("light", "环境光 " + Math.round(light) + " lux");
        collectResources();
    }

    private void collectResources() {
        try (java.io.BufferedReader reader = new java.io.BufferedReader(
                new java.io.FileReader("/proc/stat"))) {
            String line = reader.readLine();
            if (line != null && line.startsWith("cpu ")) {
                String[] parts = line.trim().split("\\s+");
                long total = 0;
                for (int i = 1; i < parts.length; i++) total += Long.parseLong(parts[i]);
                long idle = Long.parseLong(parts[4]) + (parts.length > 5 ? Long.parseLong(parts[5]) : 0);
                if (lastCpuTotal > 0 && total > lastCpuTotal) {
                    double busy = 100.0 * (1 - (double) (idle - lastCpuIdle) / (total - lastCpuTotal));
                    post("cpu", "CPU 占用 " + Math.max(0, Math.min(100, Math.round(busy))) + "%");
                }
                lastCpuTotal = total;
                lastCpuIdle = idle;
            }
        } catch (Exception error) {
            try (java.io.BufferedReader reader = new java.io.BufferedReader(
                    new java.io.FileReader("/proc/loadavg"))) {
                String load = reader.readLine();
                if (load != null) post("cpu", "系统负载 " + load.split("\\s+")[0]);
            } catch (Exception ignored) {
                post("bridge-error", "CPU 读取失败 " + error.getClass().getSimpleName());
            }
        }
        try {
            long rx = TrafficStats.getTotalRxBytes();
            long tx = TrafficStats.getTotalTxBytes();
            if (rx < 0 || tx < 0) {
                int uid = android.os.Process.myUid();
                rx = TrafficStats.getUidRxBytes(uid);
                tx = TrafficStats.getUidTxBytes(uid);
            }
            long now = System.currentTimeMillis();
            if (lastNetAt > 0 && now > lastNetAt && rx >= 0 && tx >= 0) {
                long seconds = Math.max(1, (now - lastNetAt) / 1000);
                long rxRate = Math.max(0, (rx - lastRx) / seconds);
                long txRate = Math.max(0, (tx - lastTx) / seconds);
                post("network", "网络 下 " + rxRate / 1024 + " KB/s，上 " + txRate / 1024 + " KB/s");
            }
            if (rx < 0 || tx < 0) {
                post("bridge-error", "网络统计不可用");
            }
            lastRx = rx;
            lastTx = tx;
            lastNetAt = now;
        } catch (Exception error) {
            post("bridge-error", "网络读取失败 " + error.getClass().getSimpleName());
        }
        try {
            BatteryManager battery = (BatteryManager) getSystemService(Context.BATTERY_SERVICE);
            int microAmps = battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CURRENT_NOW);
            if (microAmps != 0 && microAmps != Integer.MIN_VALUE) {
                int mA = Math.round(Math.abs(microAmps) / 1000.0f);
                post("power", "电流 " + mA + " mA" + (microAmps < 0 ? "（放电）" : "（充电）"));
            }
        } catch (Exception ignored) {
        }
    }

    private String foregroundPackage() {
        try {
            UsageStatsManager manager = (UsageStatsManager) getSystemService(Context.USAGE_STATS_SERVICE);
            long now = System.currentTimeMillis();
            UsageEvents events = manager.queryEvents(now - 120000, now);
            UsageEvents.Event event = new UsageEvents.Event();
            String last = null;
            while (events.hasNextEvent()) {
                events.getNextEvent(event);
                int type = event.getEventType();
                if (type == UsageEvents.Event.MOVE_TO_FOREGROUND
                        || (android.os.Build.VERSION.SDK_INT >= 29 && type == UsageEvents.Event.ACTIVITY_RESUMED)) {
                    last = event.getPackageName();
                }
            }
            return last;
        } catch (Exception error) {
            return null;
        }
    }

    private void post(String kind, String text) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("kind", kind);
            payload.put("text", text);
            payload.put("source", "android-bridge");
            HttpURLConnection connection = (HttpURLConnection) new URL(BASE + "/api/system/ingest").openConnection();
            connection.setConnectTimeout(4000);
            connection.setReadTimeout(4000);
            connection.setRequestMethod("POST");
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json");
            try (OutputStream out = connection.getOutputStream()) {
                out.write(payload.toString().getBytes(StandardCharsets.UTF_8));
            }
            connection.getResponseCode();
            connection.disconnect();
        } catch (Exception ignored) {
        }
    }

    @Override public void onSensorChanged(SensorEvent event) {
        if (event.sensor.getType() == Sensor.TYPE_LIGHT) light = event.values[0];
    }

    @Override public void onAccuracyChanged(Sensor sensor, int accuracy) {}

    @Override public IBinder onBind(Intent intent) { return null; }
}
