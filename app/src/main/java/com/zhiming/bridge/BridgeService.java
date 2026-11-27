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
