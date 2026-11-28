package com.zhiming.bridge;

import android.app.Activity;
import android.app.AppOpsManager;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

public class MainActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setPadding(48, 96, 48, 48);

        TextView title = new TextView(this);
        title.setText("智命桥：把手机系统数据送到豆宝");
        title.setTextSize(18);
        layout.addView(title);

        TextView status = new TextView(this);
        status.setTextSize(13);
        status.setPadding(0, 24, 0, 24);
        layout.addView(status);

        Button usage = new Button(this);
        usage.setText("1. 授权用量访问（前台应用）");
        usage.setOnClickListener(v -> startActivity(new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)));
        layout.addView(usage);

        Button notify = new Button(this);
        notify.setText("2. 授权通知访问");
        notify.setOnClickListener(v -> startActivity(new Intent("android.settings.ACTION_NOTIFICATION_LISTENER_SETTINGS")));
        layout.addView(notify);

        Button start = new Button(this);
        start.setText("3. 启动桥接");
        start.setOnClickListener(v -> {
            startForegroundService(new Intent(this, BridgeService.class));
            status.setText("桥接已启动，每 30 秒上报一次");
        });
        layout.addView(start);

        Button overlayPermission = new Button(this);
        overlayPermission.setText("4. 授权悬浮窗（显示豆宝）");
        overlayPermission.setOnClickListener(v -> {
            Intent intent = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    android.net.Uri.parse("package:" + getPackageName()));
            startActivity(intent);
        });
        layout.addView(overlayPermission);

        Button showOverlay = new Button(this);
        showOverlay.setText("5. 显示豆宝悬浮窗");
        showOverlay.setOnClickListener(v -> {
            Intent intent = new Intent(this, BridgeService.class);
            intent.setAction(BridgeService.ACTION_SHOW_OVERLAY);
            startForegroundService(intent);
            status.setText("悬浮窗已请求，若失败请先授权悬浮窗");
        });
        layout.addView(showOverlay);

        Button hideOverlay = new Button(this);
        hideOverlay.setText("隐藏悬浮窗");
        hideOverlay.setOnClickListener(v -> {
            Intent intent = new Intent(this, BridgeService.class);
            intent.setAction(BridgeService.ACTION_HIDE_OVERLAY);
            startForegroundService(intent);
            status.setText("悬浮窗已隐藏");
        });
        layout.addView(hideOverlay);

        Button stop = new Button(this);
        stop.setText("停止桥接");
        stop.setOnClickListener(v -> {
            stopService(new Intent(this, BridgeService.class));
            status.setText("已停止");
        });
        layout.addView(stop);

        setContentView(layout);
        status.setText(checkState());
    }

    private String checkState() {
        AppOpsManager ops = (AppOpsManager) getSystemService(Context.APP_OPS_SERVICE);
        boolean usage = ops != null && ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS,
                android.os.Process.myUid(), getPackageName()) == AppOpsManager.MODE_ALLOWED;
        String notification = Settings.Secure.getString(getContentResolver(), "enabled_notification_listeners");
        boolean notifyOk = notification != null && notification.contains(getPackageName());
        return "用量权限：" + (usage ? "已授权" : "未授权") + "\\n通知权限：" + (notifyOk ? "已授权" : "未授权");
    }
}
