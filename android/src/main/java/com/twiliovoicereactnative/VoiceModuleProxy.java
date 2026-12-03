package com.twiliovoicereactnative;

import android.os.Handler;
import android.os.Looper;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.WritableArray;
import com.facebook.react.bridge.WritableMap;
import com.google.firebase.messaging.FirebaseMessaging;
import com.twilio.audioswitch.AudioDevice;
import com.twilio.voice.Call;
import com.twilio.voice.ConnectOptions;
import com.twilio.voice.IceOptions;
import com.twilio.voice.PreflightOptions;
import com.twilio.voice.PreflightTest;
import com.twilio.voice.RegistrationListener;
import com.twilio.voice.UnregistrationListener;
import com.twilio.voice.Voice;

import java.util.Map;
import java.util.Objects;
import java.util.UUID;

class VoiceModuleProxy {
  private final SDKLog logger = new SDKLog(VoiceModuleProxy.class);

  private final Handler mainHandler = new Handler(Looper.getMainLooper());

  private final ReactApplicationContext reactApplicationContext;

  public VoiceModuleProxy(ReactApplicationContext reactApplicationContext) {
    this.reactApplicationContext = reactApplicationContext;
  }

  public void connect(
    String accessToken,
    Map<String, String> twimlParams,
    String notificationDisplayName,
    IceOptions iceOptions,
    ModuleProxy.UniversalPromise promise
  ) {
    logger.debug(".connect()");

    this.mainHandler.post(() -> {
      logger.debug(".connect() > runnable");

      // connect & create call record
      final UUID uuid = UUID.randomUUID();
      final String callRecipient =
        twimlParams.containsKey("to") && !(Objects.requireNonNull(twimlParams.get("to")).isBlank())
          ? twimlParams.get("to")
          : this.reactApplicationContext.getString(R.string.unknown_call_recipient);
      ConnectOptions.Builder builder = new ConnectOptions.Builder(accessToken)
        .enableDscp(true)
        .params(twimlParams)
        .callMessageListener(new CallMessageListenerProxy());

      if (iceOptions != null) {
        builder.iceOptions(iceOptions);
      }

      ConnectOptions connectOptions = builder.build();
      // A lazy initialization can still be waiting for the VoiceService binding.
      VoiceApplicationProxy.withVoiceServiceApi(voiceServiceApi -> {
        try {
          final Call call = voiceServiceApi.connect(
            connectOptions,
            new CallListenerProxy(uuid, voiceServiceApi.getServiceContext())
          );

          CallRecordDatabase.CallRecord callRecord = new CallRecordDatabase.CallRecord(
            uuid,
            call,
            callRecipient,
            twimlParams,
            CallRecordDatabase.CallRecord.Direction.OUTGOING,
            notificationDisplayName
          );

          VoiceApplicationProxy.getCallRecordDatabase().add(callRecord);

          // notify JS layer
          final WritableMap jsCall = ReactNativeArgumentsSerializer.serializeCall(callRecord);
          promise.resolve(jsCall);
        } catch (SecurityException e) {
          promise.rejectWithCode(31401, e.getMessage());
        }
      });
    });
  }

  public void getAudioDevices(ModuleProxy.UniversalPromise promise) {
    logger.debug(".getAudioDevices()");

    // Posted, so the call runs after a ModuleProxy initialization that is still pending.
    mainHandler.post(() -> {
      final AudioSwitchManager audioSwitchManager = VoiceApplicationProxy.getAudioSwitchManager();
      Map<String, AudioDevice> audioDevices = audioSwitchManager.getAudioDevices();
      String selectedAudioDeviceUuid = audioSwitchManager.getSelectedAudioDeviceUuid();
      AudioDevice selectedAudioDevice = audioSwitchManager.getSelectedAudioDevice();

      WritableMap audioDeviceInfo = ReactNativeArgumentsSerializer.serializeAudioDeviceInfo(
        audioDevices,
        selectedAudioDeviceUuid,
        selectedAudioDevice
      );

      promise.resolve(audioDeviceInfo);
    });
  }

  public void selectAudioDevice(String uuid, ModuleProxy.UniversalPromise promise) {
    logger.debug(".selectAudioDevice()");

    // Posted, so the call runs after a ModuleProxy initialization that is still pending.
    mainHandler.post(() -> {
      final AudioSwitchManager audioSwitchManager = VoiceApplicationProxy.getAudioSwitchManager();
      AudioDevice audioDevice = audioSwitchManager.getAudioDevices().get(uuid);
      if (audioDevice == null) {
        final String warningMsg = this.reactApplicationContext
          .getString(R.string.missing_audiodevice_uuid, uuid);
        promise.rejectWithName(CommonConstants.ErrorCodeInvalidStateError, warningMsg);
        return;
      }

      audioSwitchManager.getAudioSwitch().selectDevice(audioDevice);

      promise.resolve(null);
    });
  }


  public void getCalls(ModuleProxy.UniversalPromise promise) {
    logger.debug(".getCalls()");

    mainHandler.post(() -> {
      logger.debug(".getCalls() > runnable");

      WritableArray callInfos = Arguments.createArray();
      for (
        CallRecordDatabase.CallRecord callRecord :
        VoiceApplicationProxy.getCallRecordDatabase().getCollection()
      ) {
        // incoming calls that have not been acted on do not have call-objects
        if (null != callRecord.getVoiceCall()) {
          final WritableMap callInfo = ReactNativeArgumentsSerializer.serializeCall(callRecord);
          callInfos.pushMap(callInfo);
        }
      }

      promise.resolve(callInfos);
    });
  }

  public void getCallInvites(ModuleProxy.UniversalPromise promise) {
    logger.debug(".getCallInvites()");

    mainHandler.post(() -> {
      logger.debug(".getCallInvites() > runnable");

      WritableArray callInviteInfos = Arguments.createArray();
      for (
        CallRecordDatabase.CallRecord callRecord :
        VoiceApplicationProxy.getCallRecordDatabase().getCollection()
      ) {
        if (
          null != callRecord.getCallInvite() &&
            CallRecordDatabase.CallRecord.CallInviteState.ACTIVE == callRecord.getCallInviteState()
        ) {
          final WritableMap callInviteInfo =
            ReactNativeArgumentsSerializer.serializeCallInvite(callRecord);
          callInviteInfos.pushMap(callInviteInfo);
        }
      }

      promise.resolve(callInviteInfos);
    });
  }

  public void getDeviceToken(ModuleProxy.UniversalPromise promise) {
    FirebaseMessaging.getInstance().getToken()
      .addOnCompleteListener(task -> {
        if (!task.isSuccessful()) {
          final String warningMsg = reactApplicationContext.getString(
            R.string.fcm_token_registration_fail,
            task.getException()
          );
          logger.warning(warningMsg);
          promise.rejectWithName(CommonConstants.ErrorCodeInvalidStateError, warningMsg);
          return;
        }

        // Get FCM registration token
        String fcmToken = task.getResult();

        if (fcmToken == null) {
          final String warningMsg = reactApplicationContext.getString(R.string.fcm_token_null);
          logger.warning(warningMsg);
          promise.rejectWithName(CommonConstants.ErrorCodeInvalidStateError, warningMsg);
          return;
        }

        promise.resolve(fcmToken);
      });
  }

  public void getVersion(ModuleProxy.UniversalPromise promise) {
    logger.debug(".getVersion()");
    promise.resolve(Voice.getVersion());
  }

  public void handleEvent(Map<String, String> eventData, ModuleProxy.UniversalPromise promise) {
    logger.debug(".handleEvent()");

    mainHandler.post(() -> {
      logger.debug(".handleEvent() > runnable");

      // validate embedded firebase module is disabled
      if (ConfigurationProperties.isFirebaseServiceEnabled(reactApplicationContext)) {
        final String errorMsg = reactApplicationContext.getString(R.string.method_invocation_invalid);
        logger.warning("Embedded firebase messaging enabled, handleEvent invocation invalid!");
        promise.rejectWithName(CommonConstants.ErrorCodeInvalidStateError, errorMsg);
        return;
      }

      // attempt to parse message
      final boolean success = Voice.handleMessage(
        reactApplicationContext,
        eventData,
        new VoiceFirebaseMessagingService.MessageHandler(),
        new CallMessageListenerProxy()
      );

      promise.resolve(success);
    });
  }

  public void register(String token, ModuleProxy.UniversalPromise promise) {
    logger.debug(".register()");

    this.mainHandler.post(() -> {
      logger.debug(".register() > runnable");

      FirebaseMessaging.getInstance().getToken()
        .addOnCompleteListener(task -> {
          if (!task.isSuccessful()) {
            final String warningMsg = this.reactApplicationContext
              .getString(R.string.fcm_token_registration_fail, task.getException());
            logger.warning(warningMsg);
            promise.rejectWithName(CommonConstants.ErrorCodeInvalidStateError, warningMsg);
            return;
          }

          // Get new FCM registration token
          String fcmToken = task.getResult();

          if (fcmToken == null) {
            final String warningMsg = this.reactApplicationContext.getString(R.string.fcm_token_null);
            logger.warning(warningMsg);
            promise.rejectWithName(CommonConstants.ErrorCodeInvalidStateError, warningMsg);
            return;
          }

          // Log and toast
          logger.debug("Registering with FCM with token " + fcmToken);
          RegistrationListener registrationListener = RegistrationListenerProxy.createRegistrationListener(this.reactApplicationContext, promise);
          Voice.register(token, Voice.RegistrationChannel.FCM, fcmToken, registrationListener);
        });
    });
  }

  public void runPreflight(PreflightOptions preflightOptions, ModuleProxy.UniversalPromise promise) {
    final UUID uuid = UUID.randomUUID();

    final PreflightTestRecordDatabase.PreflightTestRecord existingPreflightTest = VoiceApplicationProxy
      .getPreflightTestRecordDatabase()
      .getRecord();

    if (existingPreflightTest != null) {
      logger.debug(String.format("existing preflight test: \"%s\"", existingPreflightTest.getUuid()));
      switch (existingPreflightTest.getPreflightTest().getState()) {
        case CONNECTED, CONNECTING -> {
          promise.rejectWithName(
            CommonConstants.ErrorCodeInvalidStateError,
            "Cannot start a PreflightTest while one exists in-progress."
          );
          return;
        }
      }
    } else {
      logger.debug("no existing preflight test");
    }

    mainHandler.post(() -> {
      final PreflightTest preflightTest = Voice.runPreflight(
        this.reactApplicationContext,
        preflightOptions,
        new PreflightTestListenerProxy(uuid)
      );

      VoiceApplicationProxy.getPreflightTestRecordDatabase().setRecord(uuid, preflightTest);

      promise.resolve(uuid.toString());
    });
  }

  /**
   * Record the host application's Expo SDK version, as read from the running
   * manifest by JavaScript.
   *
   * An absent version leaves whatever is already recorded in place rather than
   * clearing it. {@link VoiceApplicationProxy#onCreate} records the version
   * baked in at build time so that the incoming-call path, which runs before
   * any JavaScript, reports it; clearing on an absent value here would undo
   * that whenever JavaScript could not read the manifest. The property is unset
   * at process start, so there is nothing to clear in a non-Expo application.
   */
  public void setExpoVersion(String expoVersion, ModuleProxy.UniversalPromise promise) {
    logger.debug(String.format(".setExpoVersion(%s)", expoVersion));
    if (expoVersion != null && !expoVersion.isEmpty()) {
      System.setProperty(Constants.EXPO_VERSION, expoVersion);
    }
    promise.resolve(null);
  }

  public void setIncomingCallContactHandleTemplate(String template, ModuleProxy.UniversalPromise promise) {
    logger.debug(".setIncomingCallContactHandleTemplate()");
    ConfigurationProperties.setIncomingCallContactHandleTemplate(this.reactApplicationContext, template);
    promise.resolve(null);
  }

  public void unregister(String token, ModuleProxy.UniversalPromise promise) {
    logger.debug(".unregister()");

    mainHandler.post(() -> {
      logger.debug(".unregister() > runnable");

      FirebaseMessaging.getInstance().getToken()
        .addOnCompleteListener(task -> {
          if (!task.isSuccessful()) {
            final String warningMsg = this.reactApplicationContext
              .getString(R.string.fcm_token_registration_fail, task.getException());
            logger.warning(warningMsg);
            promise.rejectWithName(CommonConstants.ErrorCodeInvalidStateError, warningMsg);
            return;
          }

          // Get new FCM registration token
          String fcmToken = task.getResult();

          if (fcmToken == null) {
            final String warningMsg = this.reactApplicationContext
              .getString(R.string.fcm_token_null);
            logger.warning(warningMsg);
            promise.rejectWithName(CommonConstants.ErrorCodeInvalidStateError, warningMsg);
            return;
          }

          // Log and toast
          logger.debug("Registering with FCM with token " + fcmToken);
          UnregistrationListener unregistrationListener = RegistrationListenerProxy.createUnregistrationListener(this.reactApplicationContext, promise);
          Voice.unregister(token, Voice.RegistrationChannel.FCM, fcmToken, unregistrationListener);
        });
    });
  }
}
