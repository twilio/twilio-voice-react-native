package com.twiliovoicereactnative;

import static com.twiliovoicereactnative.CallRecordDatabase.CallRecord;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

import android.app.Activity;
import android.app.Application;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.content.pm.ActivityInfo;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.IBinder;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import com.facebook.react.ReactNativeHost;
import com.facebook.react.ReactPackage;

public class VoiceApplicationProxy {
  private static final SDKLog logger = new SDKLog(VoiceApplicationProxy.class);
  private static volatile VoiceApplicationProxy instance = null;
  private static boolean created = false;
  // Set last, so a reader that sees true also sees every field the body set.
  private static volatile boolean ready = false;
  private Application context = null;
  private final CallRecordDatabase callRecordDatabase = new CallRecordDatabase();
  private final PreflightTestRecordDatabase preflightTestRecordDatabase = new PreflightTestRecordDatabase();
  private AudioSwitchManager audioSwitchManager;
  private MediaPlayerManager mediaPlayerManager;
  // Created with the proxy, so a module built before onCreate() can set its context.
  private final JSEventEmitter jsEventEmitter = new JSEventEmitter();
  private LauncherActivityCallbacks launcherActivityCallbacks = null;
  private static volatile boolean launcherResolved = false;
  private static volatile Class<?> launcherClass = null;
  private VoiceService.VoiceServiceAPI voiceServiceApi = null;
  // VoiceService calls made before the binding connects. Main thread only.
  private final List<Consumer<VoiceService.VoiceServiceAPI>> pendingVoiceServiceCalls =
    new ArrayList<>();
  private final ServiceConnection voiceServiceObserver = new ServiceConnection() {
    @Override
    public void onServiceConnected(ComponentName name, IBinder service) {
      if (!name.getClassName().equals(VoiceService.class.getName())) {
        return;
      }
      voiceServiceApi = (VoiceService.VoiceServiceAPI)service;
      final List<Consumer<VoiceService.VoiceServiceAPI>> calls =
        new ArrayList<>(pendingVoiceServiceCalls);
      pendingVoiceServiceCalls.clear();
      for (Consumer<VoiceService.VoiceServiceAPI> call: calls) {
        call.accept(voiceServiceApi);
      }
    }
    @Override
    public void onServiceDisconnected(ComponentName name) {
      voiceServiceApi = null;
    }
  };
  public abstract static class VoiceReactNativeHost extends ReactNativeHost {
    public VoiceReactNativeHost(Application application) {
      super(application);
    }
    @Override
    protected List<ReactPackage> getPackages() {
      return List.of(new TwilioVoiceReactNativePackage());
    }
    public Application getAssociatedApplication() {
      return super.getApplication();
    }
  }

  public VoiceApplicationProxy(Application application) {
    context = application;
    register(this);
  }
  public VoiceApplicationProxy(VoiceReactNativeHost reactNativeHost) {
    context = reactNativeHost.getAssociatedApplication();
    register(this);
  }
  private static void register(VoiceApplicationProxy proxy) {
    synchronized (VoiceApplicationProxy.class) {
      if (null == instance) {
        instance = proxy;
      } else {
        logger.debug("Voice application proxy already created, keeping the existing instance");
      }
    }
  }
  static VoiceApplicationProxy getOrCreate(Application application) {
    synchronized (VoiceApplicationProxy.class) {
      if (null == instance) {
        new VoiceApplicationProxy(application);
      }
      return instance;
    }
  }
  static boolean isReady() {
    return ready;
  }
  public void onCreate() {
    if (this != instance) {
      instance.onCreate();
      return;
    }
    synchronized (VoiceApplicationProxy.class) {
      if (created) {
        logger.debug("onCreate(..) skipped, already created");
        return;
      }
      created = true;
    }
    logger.debug("onCreate(..) invoked");
    // record the Expo SDK version before anything can emit an insights event
    recordExpoVersion();
    registerLauncherActivityCallbacks();
    // construct notification channels
    NotificationUtility.createNotificationChannels(context);
    // launch and bind to voice call service
    context.bindService(
      new Intent(context, VoiceService.class),
      voiceServiceObserver,
      Context.BIND_AUTO_CREATE);
    // Activate audio engine
    audioSwitchManager = new AudioSwitchManager(context);
    mediaPlayerManager = new MediaPlayerManager(context);
    audioSwitchManager.start();
    ready = true;
  }
  /**
   * Record the host application's Expo SDK version from the manifest meta-data
   * the Expo config plugin writes.
   *
   * `Voice` also reports this version from JavaScript, but an incoming call on
   * a cold start reaches {@link VoiceFirebaseMessagingService#onMessageReceived}
   * -- and through it the native SDK's first insights event -- before the
   * application's JavaScript bundle has constructed `Voice`, so on that path
   * there is no JavaScript to report it. The native SDK memoizes publisher
   * metadata on its first insights event, so a miss there persists for the rest
   * of the process.
   *
   * Does nothing when the meta-data is absent, which is the case for a bare
   * React Native application and for an Expo application prebuilt with an
   * earlier version of the config plugin. The value from JavaScript still
   * applies in both cases, and takes precedence when it arrives because it is
   * read from the running manifest rather than baked in at build time.
   */
  private void recordExpoVersion() {
    if (null != System.getProperty(Constants.EXPO_VERSION)) {
      return;
    }

    try {
      final ApplicationInfo applicationInfo = context
        .getPackageManager()
        .getApplicationInfo(context.getPackageName(), PackageManager.GET_META_DATA);
      if (null == applicationInfo.metaData) {
        return;
      }

      final Object value = applicationInfo.metaData.get(Constants.EXPO_VERSION_METADATA);
      if (null == value || String.valueOf(value).isEmpty()) {
        return;
      }

      System.setProperty(Constants.EXPO_VERSION, String.valueOf(value));
    } catch (PackageManager.NameNotFoundException e) {
      logger.warning(e, String.format(
        "Could not read the \"%s\" manifest meta-data", Constants.EXPO_VERSION_METADATA));
    }
  }

  /**
   * Registers {@link LauncherActivityCallbacks} when the host manifest turns on
   * at least one launcher meta-data key. An app without the keys runs no SDK
   * code at activity creation.
   */
  private void registerLauncherActivityCallbacks() {
    boolean windowFlags = false;
    boolean permissionPrompt = false;
    try {
      final Bundle metaData = context
        .getPackageManager()
        .getApplicationInfo(context.getPackageName(), PackageManager.GET_META_DATA)
        .metaData;
      if (null != metaData) {
        windowFlags = readBooleanMetaData(metaData, Constants.LAUNCHER_WINDOW_FLAGS_METADATA);
        permissionPrompt = readBooleanMetaData(metaData, Constants.LAUNCHER_PERMISSION_PROMPT_METADATA);
      }
    } catch (PackageManager.NameNotFoundException e) {
      logger.warning(e, "Could not read the launcher manifest meta-data");
    }
    logger.debug(String.format("Launcher window flags %b, launcher permission prompt %b",
      windowFlags, permissionPrompt));
    if (windowFlags || permissionPrompt) {
      launcherActivityCallbacks = new LauncherActivityCallbacks(windowFlags, permissionPrompt);
      context.registerActivityLifecycleCallbacks(launcherActivityCallbacks);
    }
  }

  /**
   * Applies the launcher meta-data keys to a launcher activity that was created before
   * {@link #onCreate()} registered {@link LauncherActivityCallbacks}. Main thread only.
   */
  static void applyLauncherSetup(@Nullable Activity activity) {
    final LauncherActivityCallbacks callbacks = VoiceApplicationProxy.instance.launcherActivityCallbacks;
    if ((null != callbacks) && (null != activity)) {
      callbacks.apply(activity);
    }
  }

  /**
   * Whether the launcher meta-data shows the launcher activity over the lock screen.
   */
  static boolean launcherShowsWhenLocked() {
    final LauncherActivityCallbacks callbacks = VoiceApplicationProxy.instance.launcherActivityCallbacks;
    return (null != callbacks) && callbacks.appliesWindowFlags();
  }

  /**
   * Only a boolean turns a key on. Any other type, such as a string, reads as
   * false with a warning.
   */
  private static boolean readBooleanMetaData(Bundle metaData, String key) {
    final Object value = metaData.get(key);
    if (null == value) {
      return false;
    }
    if (!(value instanceof Boolean)) {
      logger.warning(String.format(
        "Ignoring the \"%s\" manifest meta-data. Use android:value=\"true\" or \"false\".", key));
      return false;
    }
    return (Boolean) value;
  }

  public void onTerminate() {
    if (this != instance) {
      instance.onTerminate();
      return;
    }
    logger.debug("onTerminate(..) invoked");
    // shutdown notificaiton channels
    NotificationUtility.destroyNotificationChannels(context);
    // shutdown audioswitch & media manager
    audioSwitchManager.stop();
    // verify that no call records are leaked
    for (CallRecord callRecord: callRecordDatabase.getCollection()) {
      logger.warning(
        String.format(
          "Call Record leaked: { uuid: %s callSid: %s }",
          (null != callRecord.getUuid()) ? callRecord.getUuid() : "null",
          (null != callRecord.getCallSid()) ? callRecord.getCallSid() : "null"));
    }
    callRecordDatabase.clear();
  }
  static CallRecordDatabase getCallRecordDatabase() {
    return VoiceApplicationProxy.instance.callRecordDatabase;
  }
  static PreflightTestRecordDatabase getPreflightTestRecordDatabase() {
    return VoiceApplicationProxy.instance.preflightTestRecordDatabase;
  }
  static AudioSwitchManager getAudioSwitchManager() {
    return VoiceApplicationProxy.instance.audioSwitchManager;
  }
  static MediaPlayerManager getMediaPlayerManager() {
    return VoiceApplicationProxy.instance.mediaPlayerManager;
  }
  static JSEventEmitter getJSEventEmitter() {
    return VoiceApplicationProxy.instance.jsEventEmitter;
  }

  static Context getApplicationContext() {
    return VoiceApplicationProxy.instance.context;
  }

  /**
   * Resolves the launcher activity class once per process. An app that switches between
   * activity-alias launchers at runtime keeps the same class when the aliases share a target.
   */
  static Class<?> getMainActivityClass() {
    if (!launcherResolved) {
      launcherClass = resolveMainActivityClass();
      launcherResolved = true;
    }
    return launcherClass;
  }

  private static Class<?> resolveMainActivityClass() {
    Context context = VoiceApplicationProxy.instance.context;
    PackageManager packageManager = context.getPackageManager();
    Intent launchIntent = packageManager.getLaunchIntentForPackage(context.getPackageName());
    ComponentName componentName = (null != launchIntent) ? launchIntent.getComponent() : null;
    if (null == componentName) {
      logger.warning("No launcher activity found");
      return null;
    }
    String className = componentName.getClassName();
    try {
      ActivityInfo activityInfo = packageManager.getActivityInfo(componentName, 0);
      // An activity-alias launcher names the alias, which is not a class.
      if (null != activityInfo.targetActivity) {
        className = activityInfo.targetActivity;
      }
    } catch (PackageManager.NameNotFoundException e) {
      logger.warning(e, String.format(
        "Could not resolve the launcher \"%s\"", componentName.flattenToShortString()));
    }
    try {
      return Class.forName(className);
    } catch (ClassNotFoundException e) {
      logger.warning(e, String.format("Could not load the launcher class \"%s\"", className));
      return null;
    }
  }

  static VoiceService.VoiceServiceAPI getVoiceServiceApi() {
    if (null == VoiceApplicationProxy.instance.voiceServiceApi) {
      logger.error("Voice Service not bound!");
    }
    return VoiceApplicationProxy.instance.voiceServiceApi;
  }

  /**
   * Runs the call now when VoiceService is bound. Otherwise the call waits until the binding
   * connects. Main thread only.
   */
  static void withVoiceServiceApi(@NonNull Consumer<VoiceService.VoiceServiceAPI> call) {
    final VoiceApplicationProxy proxy = VoiceApplicationProxy.instance;
    if (null != proxy.voiceServiceApi) {
      call.accept(proxy.voiceServiceApi);
      return;
    }
    logger.debug("Voice Service not bound yet, queueing the call");
    proxy.pendingVoiceServiceCalls.add(call);
  }
}
