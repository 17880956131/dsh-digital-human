package com.zhiming.bridge;

import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

public class NotifyListener extends NotificationListenerService {
    public static volatile int count = 0;

    @Override
    public void onListenerConnected() {
        count = getActiveNotifications() == null ? 0 : getActiveNotifications().length;
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        count++;
    }

    @Override
    public void onNotificationRemoved(StatusBarNotification sbn) {
        count = Math.max(0, count - 1);
    }
}
