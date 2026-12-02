package com.twiliovoicereactnative;

import android.app.Activity;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;

import androidx.annotation.NonNull;

/**
 * Receives the incoming call notification intents. The trampoline forwards the call action to
 * VoiceService, and then starts the launcher activity with the original intent. Notification
 * Accept therefore works without host code.
 */
public final class NotificationTrampolineActivity extends Activity {
  private static final SDKLog logger = new SDKLog(NotificationTrampolineActivity.class);

  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    // The manifest showWhenLocked attribute covers API 27 and later.
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O_MR1) {
      getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED);
    }
    VoiceInitializer.ensureInitialized(this, "NotificationTrampolineActivity");
    final Intent intent = getIntent();
    logger.debug("onCreate(): " + intent.getAction());
    forwardToVoiceService(intent);
    startLauncherActivity(intent);
    finish();
    overridePendingTransition(0, 0);
  }

  private void forwardToVoiceService(@NonNull Intent intent) {
    final String action = intent.getAction();
    if ((null != action) && (!action.equals(Constants.ACTION_PUSH_APP_TO_FOREGROUND))) {
      // Accept is an activity PendingIntent, so this forward is the only path from Accept to
      // VoiceService. The copy keeps the extras, including the notification id. setFlags(0) clears
      // only the flags.
      final Intent serviceIntent = new Intent(intent);
      serviceIntent.setClass(getApplicationContext(), VoiceService.class);
      serviceIntent.setFlags(0);
      getApplicationContext().startService(serviceIntent);
    }
  }

  private void startLauncherActivity(@NonNull Intent intent) {
    final Class<?> launcher = VoiceApplicationProxy.getMainActivityClass();
    if (null == launcher) {
      logger.debug("Skipping the host start");
      return;
    }
    final Intent hostIntent = new Intent(intent);
    hostIntent.setClass(this, launcher);
    hostIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    startActivity(hostIntent);
  }
}
