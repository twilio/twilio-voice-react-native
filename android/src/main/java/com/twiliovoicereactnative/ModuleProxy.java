package com.twiliovoicereactnative;

import androidx.annotation.Nullable;

import com.facebook.react.bridge.LifecycleEventListener;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.WritableMap;
import com.twilio.voice.LogLevel;
import com.twilio.voice.Voice;

import java.util.UUID;

class ModuleProxy {
  public interface UniversalPromise {
    void resolve(Object value);
    void rejectWithCode(int code, String message);
    void rejectWithName(String name, String message);
  }

  /**
   * Rejects the promise with InvalidArgumentError and returns null when the
   * string is null or not a UUID.
   */
  static @Nullable UUID parseUuid(@Nullable String uuidStr, UniversalPromise promise) {
    if (null != uuidStr) {
      try {
        return UUID.fromString(uuidStr);
      } catch (IllegalArgumentException ignored) {
      }
    }
    promise.rejectWithName(
      CommonConstants.ErrorCodeInvalidArgumentError,
      String.format("\"%s\" is not a valid UUID.", uuidStr));
    return null;
  }

  private static final SDKLog logger = new SDKLog(ModuleProxy.class);

  public final VoiceModuleProxy voice;

  public final CallModuleProxy call;

  public final CallInviteModuleProxy callInvite;

  public final PreflightTestModuleProxy preflightTest;

  public ModuleProxy(ReactApplicationContext reactApplicationContext) {
    logger.debug("construction");

    System.setProperty(Constants.GLOBAL_ENV, CommonConstants.ReactNativeVoiceSDK);
    System.setProperty(Constants.SDK_VERSION, CommonConstants.ReactNativeVoiceSDKVer);
    Voice.setLogLevel(BuildConfig.DEBUG ? LogLevel.DEBUG : LogLevel.ERROR);

    VoiceInitializer.ensureInitializedFromModule(
      reactApplicationContext,
      () -> onInitialized(reactApplicationContext));
    VoiceApplicationProxy.getJSEventEmitter().setContext(reactApplicationContext);

    this.voice = new VoiceModuleProxy(reactApplicationContext);
    this.call = new CallModuleProxy(reactApplicationContext);
    this.callInvite = new CallInviteModuleProxy(reactApplicationContext);
    this.preflightTest = new PreflightTestModuleProxy();
  }

  // Runs on the main thread after the SDK initializes.
  private static void onInitialized(ReactApplicationContext reactApplicationContext) {
    VoiceApplicationProxy
      .getAudioSwitchManager()
      .setListener((audioDevices, selectedDeviceUuid, selectedDevice) -> {
        WritableMap audioDeviceInfo = ReactNativeArgumentsSerializer.serializeAudioDeviceInfo(
          audioDevices,
          selectedDeviceUuid,
          selectedDevice
        );
        audioDeviceInfo.putString(
          CommonConstants.VoiceEventType,
          CommonConstants.VoiceEventAudioDevicesUpdated
        );
        VoiceApplicationProxy.getJSEventEmitter().sendEvent(
          CommonConstants.ScopeVoice,
          audioDeviceInfo
        );
      });

    // Without InitializationProvider, the SDK can initialize after the launcher activity is
    // created. React Native calls onHostResume() right away when the host is already resumed.
    reactApplicationContext.addLifecycleEventListener(new LifecycleEventListener() {
      @Override
      public void onHostResume() {
        reactApplicationContext.removeLifecycleEventListener(this);
        VoiceApplicationProxy.applyLauncherSetup(reactApplicationContext.getCurrentActivity());
      }

      @Override
      public void onHostPause() { }

      @Override
      public void onHostDestroy() {
        reactApplicationContext.removeLifecycleEventListener(this);
      }
    });
  }
}
