package com.twiliovoicereactnative;

import android.app.Activity;
import android.app.Application;
import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.os.Bundle;
import android.view.ViewTreeObserver;
import android.view.WindowManager;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.annotation.RequiresApi;
import androidx.core.content.ContextCompat;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

import static com.twiliovoicereactnative.VoiceApplicationProxy.getCallRecordDatabase;

/**
 * Receives the incoming call notification intents. The trampoline forwards the call action to
 * VoiceService, and then starts the launcher activity with the original intent. Notification
 * Accept therefore works without host code.
 */
public final class NotificationTrampolineActivity extends Activity {
  private static final SDKLog logger = new SDKLog(NotificationTrampolineActivity.class);

  // One pending forward per call, so repeated taps do not stack. Main thread only.
  private static final Map<UUID, DeferredDeprioritize> pendingDeprioritize = new HashMap<>();

  private boolean dismissKeyguardOnFocus = false;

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
    if (needsKeyguardDismissal(intent)) {
      dismissKeyguardOnFocus = true;
      return;
    }
    startLauncherAndFinish(intent);
  }

  /**
   * Requests the keyguard dismissal once the trampoline window has focus. SystemUI cancels the
   * unlock prompt of an earlier request during the notification launch animation. The keyguard
   * can still report locked in onCreate() during an unlock, so the check repeats here.
   */
  @Override
  public void onWindowFocusChanged(boolean hasFocus) {
    super.onWindowFocusChanged(hasFocus);
    if (!hasFocus || !dismissKeyguardOnFocus) {
      return;
    }
    dismissKeyguardOnFocus = false;
    final KeyguardManager keyguardManager =
      (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
    if (keyguardManager.isKeyguardLocked() && (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)) {
      requestKeyguardDismissal();
    } else {
      startLauncherAndFinish(getIntent());
    }
  }

  /**
   * A tap on the lock screen starts the trampoline without the unlock prompt, because the
   * trampoline shows when locked. A launcher activity without the window flags then resumes
   * behind the keyguard, and the tap shows nothing. The full-screen intent is a system launch, so
   * the full-screen intent never asks for the unlock.
   */
  private boolean needsKeyguardDismissal(@NonNull Intent intent) {
    if ((Build.VERSION.SDK_INT < Build.VERSION_CODES.O)
      || intent.hasCategory(Constants.CATEGORY_FULL_SCREEN_INTENT)
      || VoiceApplicationProxy.launcherShowsWhenLocked()) {
      return false;
    }
    final KeyguardManager keyguardManager =
      (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
    return keyguardManager.isKeyguardLocked();
  }

  /**
   * Starts the launcher activity after the unlock prompt settles. A cancelled prompt still starts
   * the launcher activity, so the application is in front after a later unlock.
   */
  @RequiresApi(Build.VERSION_CODES.O)
  private void requestKeyguardDismissal() {
    logger.debug("Requesting the keyguard dismissal");
    final KeyguardManager keyguardManager =
      (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
    keyguardManager.requestDismissKeyguard(this, new KeyguardManager.KeyguardDismissCallback() {
      @Override
      public void onDismissError() {
        logger.debug("The keyguard dismissal failed");
        startLauncherAndFinish(getIntent());
      }

      @Override
      public void onDismissSucceeded() {
        startLauncherAndFinish(getIntent());
      }

      @Override
      public void onDismissCancelled() {
        logger.debug("The keyguard dismissal was cancelled");
        startLauncherAndFinish(getIntent());
      }
    });
  }

  private void startLauncherAndFinish(@NonNull Intent intent) {
    startLauncherActivity(intent);
    finish();
    overridePendingTransition(0, 0);
  }

  private void forwardToVoiceService(@NonNull Intent intent) {
    final String action = intent.getAction();
    if ((null == action) || action.equals(Constants.ACTION_PUSH_APP_TO_FOREGROUND)) {
      return;
    }
    // Accept is an activity PendingIntent, so this forward is the only path from Accept to
    // VoiceService. The copy keeps the extras, including the notification id. setFlags(0) clears
    // only the flags.
    final Intent serviceIntent = new Intent(intent);
    serviceIntent.setClass(getApplicationContext(), VoiceService.class);
    serviceIntent.setFlags(0);

    final Class<?> launcher = VoiceApplicationProxy.getMainActivityClass();
    final UUID uuid = (UUID) serviceIntent.getSerializableExtra(Constants.MSG_KEY_UUID);
    if (action.equals(Constants.ACTION_FOREGROUND_AND_DEPRIORITIZE_INCOMING_CALL_NOTIFICATION)
      && (null != launcher)
      && (null != uuid)) {
      // The full-screen intent also sends this action. The deprioritize stops the ringtone, so the
      // forward waits until the user can see the application.
      cancelDeferredDeprioritize(uuid);
      final DeferredDeprioritize deferred =
        new DeferredDeprioritize(getApplication(), uuid, serviceIntent);
      pendingDeprioritize.put(uuid, deferred);
      getApplication().registerActivityLifecycleCallbacks(deferred);
      return;
    }
    getApplicationContext().startService(serviceIntent);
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

  /**
   * Drops the pending deprioritize for a settled invite. Main thread only.
   */
  static void cancelDeferredDeprioritize(@NonNull UUID uuid) {
    final DeferredDeprioritize deferred = pendingDeprioritize.remove(uuid);
    if (null != deferred) {
      deferred.cancel();
    }
  }

  /**
   * Forwards the deprioritize action to VoiceService once the user can see an application
   * activity. An activity can resume briefly behind the keyguard. While the keyguard is locked, the
   * forward therefore waits for the activity window to gain focus or for the user to unlock. The
   * keyguard can still report locked when the activity resumes after an unlock, and a dialog can
   * hold the focus, so the unlock broadcast covers that case.
   */
  private static final class DeferredDeprioritize extends BroadcastReceiver
    implements Application.ActivityLifecycleCallbacks, ViewTreeObserver.OnWindowFocusChangeListener {
    private final Application application;
    private final KeyguardManager keyguardManager;
    private final UUID uuid;
    private final Intent serviceIntent;
    private Activity watched = null;
    private boolean userPresent = false;

    DeferredDeprioritize(
      @NonNull Application application,
      @NonNull UUID uuid,
      @NonNull Intent serviceIntent) {
      this.application = application;
      this.keyguardManager = (KeyguardManager) application.getSystemService(Context.KEYGUARD_SERVICE);
      this.uuid = uuid;
      this.serviceIntent = serviceIntent;
      // Only the system can send the protected USER_PRESENT broadcast. RECEIVER_NOT_EXPORTED would
      // require a permission that SystemUI does not hold before API 33.
      ContextCompat.registerReceiver(application, this,
        new IntentFilter(Intent.ACTION_USER_PRESENT), ContextCompat.RECEIVER_EXPORTED);
    }

    @Override
    public void onReceive(Context context, Intent intent) {
      userPresent = true;
      if (null != watched) {
        forward();
      }
    }

    @Override
    public void onActivityResumed(@NonNull Activity activity) {
      // Any activity counts, so a splash launcher that finishes before resuming still counts.
      if ((activity instanceof NotificationTrampolineActivity) || activity.isFinishing()) {
        return;
      }
      if (userPresent || !keyguardManager.isKeyguardLocked() || activity.hasWindowFocus()) {
        forward();
        return;
      }
      stopWatching();
      watched = activity;
      activity.getWindow().getDecorView().getViewTreeObserver().addOnWindowFocusChangeListener(this);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
      if (hasFocus) {
        forward();
      }
    }

    @Override
    public void onActivityPaused(@NonNull Activity activity) {
      if (activity == watched) {
        stopWatching();
      }
    }

    private void cancel() {
      stopWatching();
      application.unregisterActivityLifecycleCallbacks(this);
      application.unregisterReceiver(this);
    }

    private void stopWatching() {
      if (null == watched) {
        return;
      }
      final ViewTreeObserver observer = watched.getWindow().getDecorView().getViewTreeObserver();
      if (observer.isAlive()) {
        observer.removeOnWindowFocusChangeListener(this);
      }
      watched = null;
    }

    private void forward() {
      cancel();
      if (pendingDeprioritize.get(uuid) == this) {
        pendingDeprioritize.remove(uuid);
      }
      // A deprioritize after the invite settles would repost the incoming call notification.
      final CallRecordDatabase.CallRecord callRecord =
        getCallRecordDatabase().get(new CallRecordDatabase.CallRecord(uuid));
      if ((null == callRecord)
        || (null == callRecord.getCallInvite())
        || (CallRecordDatabase.CallRecord.CallInviteState.ACTIVE != callRecord.getCallInviteState())
        || (null != callRecord.getVoiceCall())) {
        logger.debug("Dropping the deferred deprioritize for a settled invite: " + uuid);
        return;
      }
      application.startService(serviceIntent);
    }

    @Override
    public void onActivityCreated(@NonNull Activity activity, @Nullable Bundle savedInstanceState) { }

    @Override
    public void onActivityStarted(@NonNull Activity activity) { }

    @Override
    public void onActivityStopped(@NonNull Activity activity) { }

    @Override
    public void onActivitySaveInstanceState(@NonNull Activity activity, @NonNull Bundle outState) { }

    @Override
    public void onActivityDestroyed(@NonNull Activity activity) { }
  }
}
