package com.twiliovoicereactnative;

import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;

/**
 * Receives the incoming call full-screen intent. The full-screen intent is a system launch, so
 * this trampoline shows when locked and starts the launcher activity without the unlock prompt.
 * A tap goes to {@link NotificationTrampolineActivity}, which SystemUI starts only after the
 * unlock.
 */
public final class NotificationFullScreenTrampolineActivity extends NotificationTrampolineActivity {
  @Override
  protected void onCreate(Bundle savedInstanceState) {
    // The manifest showWhenLocked attribute covers API 27 and later.
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O_MR1) {
      getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED);
    }
    super.onCreate(savedInstanceState);
  }
}
