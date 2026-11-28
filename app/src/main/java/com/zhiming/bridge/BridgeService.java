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
import android.net.TrafficStats;
import android.os.BatteryManager;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.provider.Settings;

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
        return START_STICKY;
    }

    @Override public void onDestroy() {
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
