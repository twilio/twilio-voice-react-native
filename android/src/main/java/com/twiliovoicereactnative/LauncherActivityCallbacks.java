package com.twiliovoicereactnative;

import android.Manifest;
import android.app.Activity;
import android.app.Application;
import android.os.Build;
import android.os.Bundle;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

/**
 * Applies the `VoiceActivityProxy` set-up to the launcher activity, so an
 * app without `VoiceActivityProxy` can opt in through manifest meta-data. See
 * {@link Constants#LAUNCHER_WINDOW_FLAGS_METADATA} and
 * {@link Constants#LAUNCHER_PERMISSION_PROMPT_METADATA}.
 */
class LauncherActivityCallbacks implements Application.ActivityLifecycleCallbacks {
  private final boolean windowFlags;
  private final boolean permissionPrompt;

  LauncherActivityCallbacks(boolean windowFlags, boolean permissionPrompt) {
    this.windowFlags = windowFlags;
    this.permissionPrompt = permissionPrompt;
  }

  boolean appliesWindowFlags() {
    return windowFlags;
  }

  @Override
  public void onActivityCreated(@NonNull Activity activity, @Nullable Bundle savedInstanceState) {
    if (windowFlags && isLauncher(activity)) {
      VoiceActivityProxy.applyWindowFlags(activity);
    }
  }

  /**
   * Requests the permissions after `onCreate()` returns. A leftover `VoiceActivityProxy` requests
   * the permissions in `onCreate()`, so the host rationale toasts win over the SDK toasts.
   */
  @Override
  public void onActivityStarted(@NonNull Activity activity) {
    if (permissionPrompt && isLauncher(activity)) {
      requestPermissions(activity);
    }
  }

  /**
   * Applies both keys to a launcher activity that was created before this class was registered.
   */
  void apply(@NonNull Activity activity) {
    if (!isLauncher(activity)) {
      return;
    }
    if (windowFlags) {
      VoiceActivityProxy.applyWindowFlags(activity);
    }
    if (permissionPrompt) {
      requestPermissions(activity);
    }
  }

  // An exact match, so a subclass of the launcher activity is left alone.
  private static boolean isLauncher(@NonNull Activity activity) {
    return activity.getClass() == VoiceApplicationProxy.getMainActivityClass();
  }

  private static void requestPermissions(@NonNull Activity activity) {
    VoiceActivityProxy.requestPermissionsOnce(
      activity, permission -> displayRationale(activity, permission));
  }

  private static void displayRationale(@NonNull Activity activity, @NonNull String permission) {
    final int text;
    if (Manifest.permission.RECORD_AUDIO.equals(permission)) {
      text = R.string.twiliovoicereactnative_rationale_microphone;
    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
      && Manifest.permission.BLUETOOTH_CONNECT.equals(permission)) {
      text = R.string.twiliovoicereactnative_rationale_bluetooth;
    } else if (Build.VERSION.SDK_INT > Build.VERSION_CODES.S_V2
      && Manifest.permission.POST_NOTIFICATIONS.equals(permission)) {
      text = R.string.twiliovoicereactnative_rationale_notifications;
    } else {
      return;
    }
    Toast.makeText(activity, text, Toast.LENGTH_LONG).show();
  }

  @Override
  public void onActivityResumed(@NonNull Activity activity) {}

  @Override
  public void onActivityPaused(@NonNull Activity activity) {}

  @Override
  public void onActivityStopped(@NonNull Activity activity) {}

  @Override
  public void onActivitySaveInstanceState(@NonNull Activity activity, @NonNull Bundle outState) {}

  @Override
  public void onActivityDestroyed(@NonNull Activity activity) {}
}
