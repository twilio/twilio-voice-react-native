package com.twiliovoicereactnative;

import java.util.Collections;
import java.util.List;
import java.util.Set;
import java.util.Vector;
import java.util.WeakHashMap;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;

import androidx.annotation.NonNull;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

public class VoiceActivityProxy {
  private static final SDKLog logger = new SDKLog(VoiceActivityProxy.class);
  private static final int PERMISSION_REQUEST_CODE = 101;
  private static final String[] permissionList;
  // Only touched on the main thread, so no lock is needed.
  private static final Set<Activity> permissionRequested =
    Collections.newSetFromMap(new WeakHashMap<>());
  private final Activity context;
  private final PermissionsRationaleNotifier notifier;

  public interface PermissionsRationaleNotifier {
    void displayRationale(final String permission);
  }

  public VoiceActivityProxy(@NonNull Activity activity,
                            @NonNull PermissionsRationaleNotifier notifier) {
    this.context = activity;
    this.notifier = notifier;
  }
  public void onCreate(Bundle ignoredSavedInstanceState) {
    logger.debug("onCreate(): invoked");
    requestPermissionsOnce(context, notifier);
    applyWindowFlags(context);
    // handle any incoming intents
    handleIntent(context.getIntent());
  }
  public void onDestroy() {
    logger.debug("onDestroy(): invoked");
  }
  public void onNewIntent(Intent intent) {
    logger.debug("onNewIntent(...): invoked");
    handleIntent(intent);
  }
  /**
   * Lets the activity show when the screen is locked.
   */
  static void applyWindowFlags(@NonNull Activity activity) {
    activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
      | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
      | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
  }
  /**
   * Requests the missing permissions at most once per activity instance.
   * {@link LauncherActivityCallbacks} and a leftover `VoiceActivityProxy` can
   * both call this method for the same activity. The second call returns
   * before the permission check, so the user sees one request and one set of
   * rationale toasts.
   */
  static void requestPermissionsOnce(@NonNull Activity activity,
                                     @NonNull PermissionsRationaleNotifier notifier) {
    if (!permissionRequested.add(activity)) {
      logger.debug("Permission request skipped, already requested for this activity");
      return;
    }
    if (!checkPermissions(activity)) {
      requestPermissions(activity, notifier);
    }
  }
  private static void requestPermissions(@NonNull Activity activity,
                                         @NonNull PermissionsRationaleNotifier notifier) {
    List<String> permissionsRequestList = new Vector<>();
    for (final String permission: VoiceActivityProxy.permissionList) {
      permissionsRequestList.add(permission);
      if (ActivityCompat.shouldShowRequestPermissionRationale(activity, permission)) {
        notifier.displayRationale(permission);
      }
    }
    ActivityCompat.requestPermissions(
      activity,
      permissionsRequestList.toArray(new String[0]),
      PERMISSION_REQUEST_CODE);
  }
  private static boolean checkPermissions(@NonNull Activity activity) {
    for (String permission: VoiceActivityProxy.permissionList) {
      if (PackageManager.PERMISSION_GRANTED !=
        ContextCompat.checkSelfPermission(activity, permission)) {
        return false;
      }
    }
    return true;
  }
  private void handleIntent(Intent intent) {
    String action = intent.getAction();
    if ((null != action) && (!action.equals(Constants.ACTION_PUSH_APP_TO_FOREGROUND))) {
      // Accept is an activity PendingIntent, so forwarding is its only path to VoiceService. The
      // copy constructor preserves extras (including the notification id); setFlags(0) resets flags only.
      Intent copiedIntent = new Intent(intent);
      copiedIntent.setClass(context.getApplicationContext(), VoiceService.class);
      copiedIntent.setFlags(0);
      context.getApplicationContext().startService(copiedIntent);
    }
  }

  static {
    if (Build.VERSION.SDK_INT > Build.VERSION_CODES.S_V2) {
      permissionList = new String[] {
        Manifest.permission.RECORD_AUDIO,
        Manifest.permission.BLUETOOTH_CONNECT,
        Manifest.permission.POST_NOTIFICATIONS };
    } else if (Build.VERSION.SDK_INT > Build.VERSION_CODES.R) {
      permissionList = new String[] {
        Manifest.permission.RECORD_AUDIO, Manifest.permission.BLUETOOTH_CONNECT };
    } else {
      permissionList = new String[] { Manifest.permission.RECORD_AUDIO };
    }
  }
}
