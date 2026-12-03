package com.twiliovoicereactnative;

class Constants {
  public static final String VOICE_CHANNEL_GROUP = "notification-group";
  public static final String VOICE_CHANNEL_LOW_IMPORTANCE = "notification-channel-low-importance";
  public static final String VOICE_CHANNEL_HIGH_IMPORTANCE = "notification-channel-high-importance";
  public static final String VOICE_CHANNEL_DEFAULT_IMPORTANCE = "notification-channel-normal-importance";
  public static final String ACTION_ACCEPT_CALL = "ACTION_ACCEPT_CALL";
  public static final String ACTION_REJECT_CALL = "ACTION_REJECT_CALL";
  public static final String ACTION_CANCEL_ACTIVE_CALL_NOTIFICATION = "ACTION_CANCEL_ACTIVE_CALL_NOTIFICATION";
  public static final String ACTION_INCOMING_CALL = "ACTION_INCOMING_CALL";
  public static final String ACTION_CANCEL_CALL = "ACTION_CANCEL_CALL";
  public static final String ACTION_CALL_DISCONNECT = "ACTION_CALL_DISCONNECT";
  public static final String ACTION_RAISE_OUTGOING_CALL_NOTIFICATION = "ACTION_RAISE_OUTGOING_CALL_NOTIFICATION";
  public static final String ACTION_PUSH_APP_TO_FOREGROUND = "ACTION_PUSH_APP_TO_FOREGROUND";
  public static final String ACTION_FOREGROUND_AND_DEPRIORITIZE_INCOMING_CALL_NOTIFICATION = "ACTION_FOREGROUND_AND_DEPRIORITIZE_INCOMING_CALL_NOTIFICATION";
  /**
   * Marks the incoming call full-screen intent, so the full-screen intent is a separate
   * PendingIntent from the content intent.
   */
  public static final String CATEGORY_FULL_SCREEN_INTENT = "com.twilio.voice.category.FULL_SCREEN_INTENT";
  public static final String MSG_KEY_UUID = "UUID";
  public static final String MSG_KEY_NOTIFICATION_ID = "NOTIFICATION_ID";
  public static final String JS_EVENT_KEY_CALL_INFO = "call";
  public static final String JS_EVENT_KEY_CALL_INVITE_INFO = "callInvite";
  public static final String JS_EVENT_KEY_CANCELLED_CALL_INVITE_INFO = "cancelledCallInvite";
  public static final String PREFERENCES_FILE = "com.twilio.twiliovoicereactnative.preferences";
  public static final String INCOMING_CALL_CONTACT_HANDLE_TEMPLATE_PREFERENCES_KEY = "incomingCallContactHandleTemplatePreferenceKey";
  public static final String GLOBAL_ENV = "com.twilio.voice.env";
  public static final String SDK_VERSION = "com.twilio.voice.env.sdk.version";
  public static final String EXPO_VERSION = "com.twilio.voice.env.sdk.expo_version";
  /**
   * Manifest meta-data the Expo config plugin writes with the host
   * application's Expo SDK version, read by
   * {@link VoiceApplicationProxy#onCreate} so that the version is available on
   * the incoming-call path, which runs before any JavaScript.
   */
  public static final String EXPO_VERSION_METADATA = "com.twilio.voice.expo_version";
  /**
   * Manifest meta-data that turns on the window flags for the launcher
   * activity, applied by {@link LauncherActivityCallbacks}. Defaults to false.
   */
  public static final String LAUNCHER_WINDOW_FLAGS_METADATA = "com.twilio.voice.launcher_window_flags";
  /**
   * Manifest meta-data that turns on the permission prompt for the launcher
   * activity, shown by {@link LauncherActivityCallbacks}. Defaults to false.
   */
  public static final String LAUNCHER_PERMISSION_PROMPT_METADATA = "com.twilio.voice.launcher_permission_prompt";
}
