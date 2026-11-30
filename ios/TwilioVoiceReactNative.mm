//
//  TwilioVoiceReactNative.m
//  TwilioVoiceReactNative
//
//  Copyright © 2022 Twilio, Inc. All rights reserved.
//

#import <AVKit/AVKit.h>

#import "TwilioVoicePushRegistry.h"
#import "TwilioVoiceReactNative.h"
#import "TwilioVoiceReactNativeConstants.h"
#import "TwilioVoiceStatsReport.h"

NSString * const kTwilioVoiceReactNativeVoiceError = @"Voice error";
dispatch_time_t const kPushRegistryDeviceTokenRetryTimeout = 3;
dispatch_time_t const kExponentialBackoff = 2;

// Call & call invite
NSString * const kTwilioVoiceReactNativeEventKeyCall = @"call";
NSString * const kTwilioVoiceReactNativeEventKeyCallInvite = @"callInvite";
NSString * const kTwilioVoiceReactNativeEventKeyCancelledCallInvite = @"cancelledCallInvite";

// Audio device
NSString * const kTwilioVoiceAudioDeviceUid = @"uid";

static TVODefaultAudioDevice *sTwilioAudioDevice;

#import <TwilioVoice/TwilioVoice.h>

#pragma mark - Custom AVRoutePickerView Implementation

@interface TVRNAVRoutePickerView : AVRoutePickerView

- (void)present;

@end

@implementation TVRNAVRoutePickerView

- (instancetype)initWithFrame:(CGRect)frame {
    if (self = [super initWithFrame:frame]) {
        self.hidden = YES;
    }

    return self;
}

- (void)present {
    UIButton *routePickerButton;
    for (id view in self.subviews) {
        if ([view isKindOfClass:[UIButton class]]) {
            routePickerButton = (UIButton *)view;
            [routePickerButton sendActionsForControlEvents:UIControlEventTouchUpInside];
            break;
        }
    }
}

@end

#pragma mark - TwilioVoiceReactNative

@interface TwilioVoiceReactNative ()

@property (nonatomic, strong) TwilioVoicePushRegistry *twilioVoicePushRegistry;

@property(nonatomic, strong) NSData *deviceTokenData;
@property(nonatomic, strong) NSMutableDictionary *audioDevices;

/**
 * Maps an audio device's stable platform identifier to the UUID reported to
 * JavaScript, so the same physical device keeps the same UUID for the lifetime
 * of this module.
 *
 * Without this, `availableAudioDevices` mints a fresh UUID every time it runs,
 * and it runs on every route change. A device selected by UUID then came back
 * under a different one, so `selectedAudioDevice` never matched what the
 * caller had chosen. Android carried the same defect and was fixed the same
 * way in AudioSwitchManager.
 */
@property(nonatomic, strong) NSMutableDictionary<NSString *, NSString *> *audioDeviceUuids;
@property(nonatomic, strong) NSDictionary *selectedAudioDevice;
@property(nonatomic, assign) BOOL registrationInProgress;

@end

@implementation TwilioVoiceReactNative

@synthesize callableJSModules = _callableJSModules;

- (instancetype)init {
    if (self = [super init]) {
        _callMap = [NSMutableDictionary dictionary];
        _callConnectMap = [NSMutableDictionary dictionary];
        _callInviteMap = [NSMutableDictionary dictionary];
        _cancelledCallInviteMap = [NSMutableDictionary dictionary];
        _audioDevices = [NSMutableDictionary dictionary];
        _audioDeviceUuids = [NSMutableDictionary dictionary];
        _iceServersMap = [NSMutableDictionary dictionary];
        _iceTransportPolicyMap = [NSMutableDictionary dictionary];
        _callPromiseResolvers = [NSMutableDictionary dictionary];

        NSString *reactNativeSDK = kTwilioVoiceReactNativeReactNativeVoiceSDK;
        setenv("global-env-sdk", [reactNativeSDK UTF8String], 1);

        NSString *reactNativeSdkVersion = kTwilioVoiceReactNativeReactNativeVoiceSDKVer;
        setenv("com.twilio.voice.env.sdk.version", [reactNativeSdkVersion UTF8String], 1);

        // The Expo SDK version baked in by the config plugin, if any. `Voice`
        // also reports this version from JavaScript, but a PushKit wake-up can
        // reach the native layer before the JavaScript bundle has constructed
        // `Voice`, and the native SDK memoizes publisher metadata on its first
        // insights event, so a miss there persists for the rest of the process.
        // The value from JavaScript arrives later and takes precedence, because
        // it is read from the running manifest rather than baked in at build
        // time.
        id expoVersion = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"TwilioVoiceExpoVersion"];
        if ([expoVersion isKindOfClass:[NSString class]] && [(NSString *)expoVersion length] > 0) {
            setenv("com.twilio.voice.env.sdk.expo_version", [(NSString *)expoVersion UTF8String], 1);
        }

        sTwilioAudioDevice = [TVODefaultAudioDevice audioDevice];
        TwilioVoiceSDK.audioDevice = sTwilioAudioDevice;

        TwilioVoiceSDK.logLevel = TVOLogLevelTrace;

        [self subscribeToNotifications];
        [self initializeCallKit];
        [self initializeAudioDeviceList];
    }

    return self;
}

- (void)initializePushRegistry {
    self.twilioVoicePushRegistry = [TwilioVoicePushRegistry new];
    [self.twilioVoicePushRegistry updatePushRegistry];
}

- (void)subscribeToNotifications {
    [[NSNotificationCenter defaultCenter] addObserver:self
                                             selector:@selector(handlePushRegistryNotification:)
                                                 name:kTwilioVoicePushRegistryNotification
                                               object:nil];

    [[NSNotificationCenter defaultCenter] addObserver:self
                                             selector:@selector(handleRouteChange:)
                                                 name:AVAudioSessionRouteChangeNotification
                                               object:nil];
}

- (void)dealloc {
    [[NSNotificationCenter defaultCenter] removeObserver:self];
}

- (void)handlePushRegistryNotification:(NSNotification *)notification {
    NSMutableDictionary *eventBody = [notification.userInfo mutableCopy];
    NSString *type = eventBody[kTwilioVoiceReactNativeVoiceEventType];
    if ([type isEqualToString:kTwilioVoicePushRegistryNotificationDeviceTokenUpdated]) {
        self.deviceTokenData = eventBody[kTwilioVoicePushRegistryNotificationDeviceToken];

        // Skip the event emitting since 1, the listener has not registered and 2, the app does not need to know about this
        return;
    } else if ([type isEqualToString:kTwilioVoicePushRegistryNotificationIncomingPushReceived]) {
        NSDictionary *payload = eventBody[kTwilioVoicePushRegistryNotificationIncomingPushPayload];
        [TwilioVoiceSDK handleNotification:payload
                                  delegate:(id<TVONotificationDelegate>)self
                             delegateQueue:nil
                       callMessageDelegate:(id<TVOCallMessageDelegate>)self];
    }
}

+ (TVODefaultAudioDevice *)twilioAudioDevice {
    return sTwilioAudioDevice;
}

- (void)handleRouteChange:(NSNotification *)notification {
    [self availableAudioDevices];

    NSMutableArray *nativeAudioDeviceInfos = [NSMutableArray array];
    for (NSString *key in [self.audioDevices allKeys]) {
        [nativeAudioDeviceInfos addObject:self.audioDevices[key]];
    }

    NSMutableDictionary *eventBody = [@{
        kTwilioVoiceReactNativeVoiceEventType: kTwilioVoiceReactNativeVoiceEventAudioDevicesUpdated,
        kTwilioVoiceReactNativeAudioDeviceKeyAudioDevices: nativeAudioDeviceInfos
    } mutableCopy];

    if (self.selectedAudioDevice != nil) {
        eventBody[kTwilioVoiceReactNativeAudioDeviceKeySelectedDevice] = self.selectedAudioDevice;
    }

    [self sendEventWithName:kTwilioVoiceReactNativeScopeVoice body:eventBody];
}

/**
 * The UUID for an audio device, stable across calls.
 *
 * `uid` is the platform's own identifier: the port UID for a real port, or the
 * port type constant for the two built-in devices, which have no port until
 * they are routed to.
 *
 * @param uid the platform identifier for the device
 * @returns the UUID string already assigned to that device, or a new one
 */
- (NSString *)audioDeviceUuidForUid:(NSString *)uid {
    NSString *existing = self.audioDeviceUuids[uid];
    if (existing != nil) {
        return existing;
    }

    NSString *uuid = [NSUUID UUID].UUIDString;
    self.audioDeviceUuids[uid] = uuid;
    return uuid;
}

- (void)initializeAudioDeviceList {
    NSString *receiverUuid = [self audioDeviceUuidForUid:AVAudioSessionPortBuiltInReceiver];
    NSDictionary *builtInReceiver = @{ kTwilioVoiceReactNativeAudioDeviceKeyUuid: receiverUuid,
                                       kTwilioVoiceReactNativeAudioDeviceKeyType: kTwilioVoiceReactNativeAudioDeviceKeyEarpiece,
                                       kTwilioVoiceReactNativeAudioDeviceKeyNativeType: AVAudioSessionPortBuiltInReceiver,
                                       kTwilioVoiceReactNativeAudioDeviceKeyName: @"iPhone",
                                       kTwilioVoiceAudioDeviceUid: AVAudioSessionPortBuiltInReceiver};
    self.audioDevices[receiverUuid] = builtInReceiver;

    NSString *speakerUuid = [self audioDeviceUuidForUid:AVAudioSessionPortBuiltInSpeaker];
    NSDictionary *builtInSpeaker = @{ kTwilioVoiceReactNativeAudioDeviceKeyUuid: speakerUuid,
                                      kTwilioVoiceReactNativeAudioDeviceKeyType: kTwilioVoiceReactNativeAudioDeviceKeySpeaker,
                                      kTwilioVoiceReactNativeAudioDeviceKeyNativeType: AVAudioSessionPortBuiltInSpeaker,
                                      kTwilioVoiceReactNativeAudioDeviceKeyName: @"Speaker",
                                      kTwilioVoiceAudioDeviceUid: AVAudioSessionPortBuiltInSpeaker};
    self.audioDevices[speakerUuid] = builtInSpeaker;

    [self availableAudioDevices];
}

- (NSDictionary *)availableAudioDevices {
    // Pop all except the built-in earpiece and speaker
    for (NSString *key in [self.audioDevices allKeys]) {
        NSDictionary *audioDevice = self.audioDevices[key];
        if (![audioDevice[kTwilioVoiceAudioDeviceUid] isEqualToString:AVAudioSessionPortBuiltInReceiver] &&
            ![audioDevice[kTwilioVoiceAudioDeviceUid] isEqualToString:AVAudioSessionPortBuiltInSpeaker]) {
            [self.audioDevices removeObjectForKey:key];
        }
    }

    NSLog(@"Available audio input devices");
    NSArray *availableInputs = [[AVAudioSession sharedInstance] availableInputs];
    for (AVAudioSessionPortDescription *port in availableInputs) {
        NSLog(@"\t%@, %@, %@", port.portType, port. portName, port.UID);

        if ([port.portType isEqualToString:AVAudioSessionPortBluetoothHFP]) {
            NSString *uuid = [self audioDeviceUuidForUid:port.UID];
            NSDictionary *bluetoothHfpDevice = @{ kTwilioVoiceReactNativeAudioDeviceKeyUuid: uuid,
                                                  kTwilioVoiceReactNativeAudioDeviceKeyType: [self audioPortTypeMapping:port.portType],
                                                  kTwilioVoiceReactNativeAudioDeviceKeyNativeType: port.portType,
                                                  kTwilioVoiceReactNativeAudioDeviceKeyName: port.portName,
                                                  kTwilioVoiceAudioDeviceUid: port.UID };
            self.audioDevices[uuid] = bluetoothHfpDevice;
        }
    }

    NSLog(@"Current route, inputs");
    AVAudioSessionRouteDescription *currentRoute = [[AVAudioSession sharedInstance] currentRoute];
    NSArray *inputs = currentRoute.inputs;
    for (AVAudioSessionPortDescription *port in inputs) {
        NSLog(@"\t%@, %@, %@", port.portType, port.portName, port.UID);
    }

    NSLog(@"Current route, outputs");
    NSArray *outputs = currentRoute.outputs;
    for (AVAudioSessionPortDescription *port in outputs) {
        NSLog(@"\t%@, %@, %@", port.portType, port.portName, port.UID);

        if ([port.portType isEqualToString:AVAudioSessionPortBuiltInReceiver]) {
            for (NSString *key in [self.audioDevices allKeys]) {
                NSDictionary *device = self.audioDevices[key];
                if ([device[kTwilioVoiceReactNativeAudioDeviceKeyType] isEqualToString:kTwilioVoiceReactNativeAudioDeviceKeyEarpiece]) {
                    self.selectedAudioDevice = device;
                    break;
                }
            }
        } else if ([port.portType isEqualToString:AVAudioSessionPortBuiltInSpeaker]) {
            for (NSString *key in [self.audioDevices allKeys]) {
                NSDictionary *device = self.audioDevices[key];
                if ([device[kTwilioVoiceReactNativeAudioDeviceKeyType] isEqualToString:kTwilioVoiceReactNativeAudioDeviceKeySpeaker]) {
                    self.selectedAudioDevice = device;
                }
            }
        } else {
            BOOL found = NO;
            for (NSString *key in [self.audioDevices allKeys]) {
                NSDictionary *device = self.audioDevices[key];
                if ([device[kTwilioVoiceAudioDeviceUid] isEqualToString:port.UID]) {
                    found = YES;
                    self.selectedAudioDevice = device;
                    break;
                }
            }

            if (!found) {
                NSLog(@"Unidentified output device selected: %@, %@, %@", port.portType, port.portName, port.UID);
                NSString *uuid = [self audioDeviceUuidForUid:port.UID];
                NSDictionary *unidentifiedDevice = @{ kTwilioVoiceReactNativeAudioDeviceKeyUuid: uuid,
                                                      kTwilioVoiceReactNativeAudioDeviceKeyType: [self audioPortTypeMapping:port.portType],
                                                      kTwilioVoiceReactNativeAudioDeviceKeyNativeType: port.portType,
                                                      kTwilioVoiceReactNativeAudioDeviceKeyName: port.portName,
                                                      kTwilioVoiceAudioDeviceUid: port.UID };
                self.audioDevices[uuid] = unidentifiedDevice;
                self.selectedAudioDevice = unidentifiedDevice;
            }
        }
    }

    return self.audioDevices;
}

- (NSString *)audioPortTypeMapping:(NSString *)portType {
    if ([portType isEqualToString:AVAudioSessionPortBuiltInReceiver]) {
        return kTwilioVoiceReactNativeAudioDeviceKeyEarpiece;
    } else if ([portType isEqualToString:AVAudioSessionPortBuiltInSpeaker]) {
        return kTwilioVoiceReactNativeAudioDeviceKeySpeaker;
    } else if ([portType isEqualToString:AVAudioSessionPortBluetoothHFP]) {
        return kTwilioVoiceReactNativeAudioDeviceKeyBluetooth;
    }

    return kTwilioVoiceReactNativeAudioDeviceKeyUnknown;
}

- (BOOL)selectAudioDevice:(NSString *)uuid {
    if (!self.audioDevices[uuid]) {
        NSLog(@"No matching audio device found for %@", uuid);
        return NO;
    }

    NSDictionary *device = self.audioDevices[uuid];
    NSString *portUid = device[kTwilioVoiceAudioDeviceUid];
    NSString *portType = device[kTwilioVoiceReactNativeAudioDeviceKeyType];

    NSLog(@"Selecting %@(%@), %@", device[kTwilioVoiceReactNativeAudioDeviceKeyName], device[kTwilioVoiceReactNativeAudioDeviceKeyType], device[kTwilioVoiceAudioDeviceUid]);

    AVAudioSessionPortDescription *portDescription = nil;
    if ([portType isEqualToString:kTwilioVoiceReactNativeAudioDeviceKeyEarpiece]) {
        NSArray *availableInputs = [[AVAudioSession sharedInstance] availableInputs];
        for (AVAudioSessionPortDescription *port in availableInputs) {
            if ([port.portType isEqualToString:AVAudioSessionPortBuiltInMic]) {
                portDescription = port;
                break;
            }
        }

        if (!portDescription) {
            NSLog(@"Built-in mic not found");
            return NO;
        }
    } else if ([portType isEqualToString:kTwilioVoiceReactNativeAudioDeviceKeyBluetooth]) {
        NSArray *availableInputs = [[AVAudioSession sharedInstance] availableInputs];
        for (AVAudioSessionPortDescription *port in availableInputs) {
            if ([port.UID isEqualToString:portUid]) {
                portDescription = port;
                break;
            }
        }

        if (!portDescription) {
            NSLog(@"Bluetooth device %@ not found", device[kTwilioVoiceReactNativeAudioDeviceKeyName]);
            return NO;
        }
    } else if ([portType isEqualToString:kTwilioVoiceReactNativeAudioDeviceKeyUnknown]) {
        NSArray *availableInputs = [[AVAudioSession sharedInstance] availableInputs];
        for (AVAudioSessionPortDescription *port in availableInputs) {
            if ([port.UID isEqualToString:portUid]) {
                portDescription = port;
                break;
            }
        }

        if (!portDescription) {
            NSLog(@"Unknown device %@ not found", device[kTwilioVoiceReactNativeAudioDeviceKeyName]);
            return NO;
        }
    }

    // Update preferred input
    NSError *inputError;
    [[AVAudioSession sharedInstance] setPreferredInput:portDescription error:&inputError];
    if (inputError) {
        NSLog(@"Failed to set preferred input: %@", inputError);
        return NO;
    }

    // Route the output.
    //
    // The override has to be cleared as well as set. Setting the preferred
    // input moves only the input, so once the speaker had been selected the
    // override stayed latched and every later selection kept playing out of
    // the speaker: selecting the earpiece reported "Speaker" back from
    // `getAudioDevices`, because that was genuinely still the route.
    AVAudioSessionPortOverride outputOverride =
        [portType isEqualToString:kTwilioVoiceReactNativeAudioDeviceKeySpeaker]
            ? AVAudioSessionPortOverrideSpeaker
            : AVAudioSessionPortOverrideNone;

    NSError *outputError;
    [[AVAudioSession sharedInstance] overrideOutputAudioPort:outputOverride error:&outputError];
    if (outputError) {
        NSLog(@"Failed to override output port: %@", outputError);
        return NO;
    }

    return YES;
}

// TODO: Move to separate utility file someday
- (NSDictionary *)callInfo:(TVOCall *)call {
    NSMutableDictionary *callInfo = [@{kTwilioVoiceReactNativeCallInfoIsMuted: @(call.isMuted),
                                       kTwilioVoiceReactNativeCallInfoIsOnHold: @(call.isOnHold),
                                       kTwilioVoiceReactNativeCallInfoSid: call.sid,
                                       kTwilioVoiceReactNativeCallInfoState: [self stringOfState:call.state]} mutableCopy];

    if (call.uuid != nil) {
        callInfo[kTwilioVoiceReactNativeCallInfoUuid] = call.uuid.UUIDString;
    }

    if (call.from != nil) {
        callInfo[kTwilioVoiceReactNativeCallInfoFrom] = call.from;
    }

    if (call.to != nil) {
        callInfo[kTwilioVoiceReactNativeCallInfoTo] = call.to;
    }

    NSString *initialConnectedTimestamp = self.callConnectMap[call.uuid.UUIDString];
    if (initialConnectedTimestamp != nil) {
        callInfo[kTwilioVoiceReactNativeCallInfoInitialConnectedTimestamp] = initialConnectedTimestamp;
    }

    TVOCallInvite *callInvite = self.callInviteMap[call.uuid.UUIDString];
    if (callInvite && callInvite.customParameters) {
        callInfo[kTwilioVoiceReactNativeCallInviteInfoCustomParameters] = [callInvite.customParameters copy];
    }

    return callInfo;
}

- (NSDictionary *)callInviteInfo:(TVOCallInvite *)callInvite {
    NSMutableDictionary *callInviteInfo = [@{kTwilioVoiceReactNativeCallInviteInfoUuid: callInvite.uuid.UUIDString,
                                             kTwilioVoiceReactNativeCallInviteInfoCallSid: callInvite.callSid,
                                             kTwilioVoiceReactNativeCallInviteInfoTo: callInvite.to} mutableCopy];

    if (callInvite.from != nil) {
        callInviteInfo[kTwilioVoiceReactNativeCallInviteInfoFrom] = callInvite.from;
    }

    if (callInvite.customParameters != nil) {
        callInviteInfo[kTwilioVoiceReactNativeCallInviteInfoCustomParameters] = [callInvite.customParameters copy];
    }

    return callInviteInfo;
}

- (NSDictionary *)cancelledCallInviteInfo:(TVOCancelledCallInvite *)cancelledCallInvite {
    NSMutableDictionary *cancelledCallInviteInfo = [@{
        kTwilioVoiceReactNativeCancelledCallInviteInfoCallSid: cancelledCallInvite.callSid,
        kTwilioVoiceReactNativeCancelledCallInviteInfoTo: cancelledCallInvite.to
    } mutableCopy];

    if (cancelledCallInvite.from != nil) {
        cancelledCallInviteInfo[kTwilioVoiceReactNativeCancelledCallInviteInfoFrom] = cancelledCallInvite.from;
    }

    if (cancelledCallInvite.customParameters != nil) {
        cancelledCallInviteInfo[kTwilioVoiceReactNativeCancelledCallInviteInfoCustomParameters] = [cancelledCallInvite.customParameters copy];
    }

    return cancelledCallInviteInfo;
}

RCT_EXPORT_MODULE();

#pragma mark - React Native

+ (BOOL)requiresMainQueueSetup
{
    return YES;
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:(const facebook::react::ObjCTurboModule::InitParams &)params
{
    return std::make_shared<facebook::react::NativeTwilioVoiceReactNativeSpecJSI>(params);
}

- (void)sendEventWithName:(NSString *)eventName body:(id)body {
    id eventBody = body ?: @{};
#ifdef RCT_NEW_ARCH_ENABLED
    // Emits arrive on the main queue and on AVAudioSession threads, while
    // invalidate clears the callback on the module's method queue.
    @synchronized (self) {
        // An empty callback throws when called. React Native sets the callback
        // after module creation, and invalidate clears the callback.
        if (!_eventEmitterCallback) {
            NSLog(@"Codegen emitter not ready. Omitting event: %@", eventName);
            return;
        }
        if ([eventName isEqualToString:kTwilioVoiceReactNativeScopeVoice]) {
            [self emitOnVoiceEvent:eventBody];
        } else if ([eventName isEqualToString:kTwilioVoiceReactNativeScopeCall]) {
            [self emitOnCallEvent:eventBody];
        } else if ([eventName isEqualToString:kTwilioVoiceReactNativeScopeCallInvite]) {
            [self emitOnCallInviteEvent:eventBody];
        } else if ([eventName isEqualToString:kTwilioVoiceReactNativeScopeCallMessage]) {
            [self emitOnCallMessageEvent:eventBody];
        } else if ([eventName isEqualToString:kTwilioVoiceReactNativeScopePreflightTest]) {
            [self emitOnPreflightTestEvent:eventBody];
        } else {
            NSLog(@"Unknown event scope. Omitting event: %@", eventName);
        }
    }
#else
    if (_callableJSModules == nil) {
        NSLog(@"JS modules not ready. Omitting event: %@", eventName);
        return;
    }
    [_callableJSModules invokeModule:@"RCTDeviceEventEmitter"
                              method:@"emit"
                            withArgs:@[eventName, eventBody]];
#endif
}

#ifdef RCT_NEW_ARCH_ENABLED
// React Native sets the callback on the JS thread, while route change
// notifications can already emit on other threads.
- (void)setEventEmitterCallback:(EventEmitterCallbackWrapper *)eventEmitterCallbackWrapper
{
    @synchronized (self) {
        [super setEventEmitterCallback:eventEmitterCallbackWrapper];
    }
}
#endif

- (void)invalidate
{
#ifdef RCT_NEW_ARCH_ENABLED
    @synchronized (self) {
        _eventEmitterCallback = nullptr;
    }
#endif
}

#pragma mark - Bindings (Voice methods)

RCT_EXPORT_METHOD(voice_getVersion:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    [self resolvePromise:resolver value:TwilioVoiceSDK.sdkVersion];
}

RCT_EXPORT_METHOD(voice_getDeviceToken:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    if (self.deviceTokenData) {
        const char *tokenBytes = (const char *)[self.deviceTokenData bytes];
        NSMutableString *deviceTokenString = [NSMutableString string];
        for (NSUInteger i = 0; i < [self.deviceTokenData length]; ++i) {
            [deviceTokenString appendFormat:@"%02.2hhx", tokenBytes[i]];
        }
        [self resolvePromise:resolver value:deviceTokenString];
    } else {
        [self resolvePromise:resolver value:@""];
    }
}

RCT_EXPORT_METHOD(voice_initializePushRegistry:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    [self initializePushRegistry];
    [self resolvePromise:resolver value:[NSNull null]];
}

RCT_EXPORT_METHOD(voice_setCallKitConfiguration:(NSDictionary *)configuration
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    [self initializeCallKitWithConfiguration:configuration];
    [self resolvePromise:resolver value:[NSNull null]];
}

RCT_EXPORT_METHOD(voice_register:(NSString *)accessToken
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
#if TARGET_IPHONE_SIMULATOR
    if (!self.deviceTokenData) {
        NSLog(@"Please note that PushKit and incoming call are not supported on simulators");
        NSString *testDeviceToken = @"deadbeefdeadbeefdeadbeefdeadbeef";
        self.deviceTokenData = [testDeviceToken dataUsingEncoding:NSUTF8StringEncoding];
    }
#endif

    if (self.registrationInProgress) {
        NSString *errorMessage = @"Registration in progress. Please try again later";
        [self rejectPromiseWithName:resolver name:kTwilioVoiceReactNativeErrorCodeInvalidStateError message:errorMessage];
        return;
    }

    self.registrationInProgress = YES;

    [self asyncPushRegistryInitialization:kPushRegistryDeviceTokenRetryTimeout
                               completion:^(NSData *deviceTokenData) {
        if (deviceTokenData) {
            [TwilioVoiceSDK registerWithAccessToken:accessToken
                                        deviceToken:deviceTokenData
                                         completion:^(NSError *error) {
                self.registrationInProgress = NO;
                if (error) {
                    NSString *errorMessage = [error localizedDescription];
                    NSNumber *errorCode = @(error.code);
                    
                    NSDictionary *payload = @{
                        kTwilioVoiceReactNativeVoiceEventType: kTwilioVoiceReactNativeVoiceEventError,
                        kTwilioVoiceReactNativeVoiceErrorKeyError: @{
                            kTwilioVoiceReactNativeVoiceErrorKeyCode: errorCode,
                            kTwilioVoiceReactNativeVoiceErrorKeyMessage: errorMessage
                        }
                    };
                    [self sendEventWithName:kTwilioVoiceReactNativeScopeVoice body:payload];
                    
                    [self rejectPromiseWithCode:resolver code:errorCode message:errorMessage];
                } else {
                    NSDictionary *payload = @{
                        kTwilioVoiceReactNativeVoiceEventType: kTwilioVoiceReactNativeVoiceEventRegistered
                    };
                    [self sendEventWithName:kTwilioVoiceReactNativeScopeVoice body:payload];
                    
                    [self resolvePromise:resolver value:[NSNull null]];
                }
            }];
        } else {
            self.registrationInProgress = NO;
            [self rejectPromiseWithName:resolver
                name:kTwilioVoiceReactNativeErrorCodeInvalidStateError
                message:@"Failed to initialize PushKit device token"
            ];
        }
    }];
}

- (void)asyncPushRegistryInitialization:(dispatch_time_t)timeout
                             completion:(void(^)(NSData *deviceTokenData))completion {
    if (self.deviceTokenData) {
        completion(self.deviceTokenData);
        return;
    }

    if (timeout > 0) {
        __block dispatch_time_t delay = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(timeout * NSEC_PER_SEC));
        __weak __typeof(self) weakSelf = self;
        dispatch_after(delay, dispatch_get_main_queue(), ^{
            dispatch_time_t backoffTimeout = (timeout > kExponentialBackoff)? timeout - kExponentialBackoff : 0;
            [weakSelf asyncPushRegistryInitialization:backoffTimeout completion:completion];
        });
    } else {
        // Device token could be nil. The voice_register() method will handle the promise.
        completion(self.deviceTokenData);
    }
}

RCT_EXPORT_METHOD(voice_unregister:(NSString *)accessToken
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
#if TARGET_IPHONE_SIMULATOR
    if (!self.deviceTokenData) {
        NSLog(@"Please note that PushKit and incoming call are not supported on simulators");
        NSString *testDeviceToken = @"deadbeefdeadbeefdeadbeefdeadbeef";
        self.deviceTokenData = [testDeviceToken dataUsingEncoding:NSUTF8StringEncoding];
    }
#endif

    if (self.registrationInProgress) {
        NSString *errorMessage = @"Registration in progress. Please try again later";
        [self rejectPromiseWithName:resolver name:kTwilioVoiceReactNativeErrorCodeInvalidStateError message:errorMessage];
        return;
    }

    self.registrationInProgress = YES;

    [self asyncPushRegistryInitialization:kPushRegistryDeviceTokenRetryTimeout
                               completion:^(NSData *deviceTokenData) {
        if (deviceTokenData) {
            [TwilioVoiceSDK unregisterWithAccessToken:accessToken
                                          deviceToken:deviceTokenData
                                           completion:^(NSError *error) {
                self.registrationInProgress = NO;
                if (error) {
                    NSString *errorMessage = [error localizedDescription];
                    NSNumber *errorCode = @(error.code);
                    
                    NSDictionary *payload = @{
                        kTwilioVoiceReactNativeVoiceEventType: kTwilioVoiceReactNativeVoiceEventError,
                        kTwilioVoiceReactNativeVoiceErrorKeyError: @{
                            kTwilioVoiceReactNativeVoiceErrorKeyCode: errorCode,
                            kTwilioVoiceReactNativeVoiceErrorKeyMessage: errorMessage
                        }
                    };
                    
                    [self sendEventWithName:kTwilioVoiceReactNativeScopeVoice body:payload];
                    [self rejectPromiseWithCode:resolver code:errorCode message:errorMessage];
                } else {
                    NSDictionary *payload = @{
                        kTwilioVoiceReactNativeVoiceEventType: kTwilioVoiceReactNativeVoiceEventUnregistered
                    };
                    [self sendEventWithName:kTwilioVoiceReactNativeScopeVoice body:payload];
                    [self resolvePromise:resolver value:[NSNull null]];
                }
            }];
        } else {
            self.registrationInProgress = NO;
            
            NSString *errorMessage = @"Failed to initialize PushKit device token";
            [self rejectPromiseWithName:resolver
                name:kTwilioVoiceReactNativeErrorCodeInvalidStateError
                message:errorMessage
            ];
        }
    }];
}

RCT_EXPORT_METHOD(voice_connect_ios:(NSString *)accessToken
                  params:(NSDictionary *)params
                  contactHandle:(NSString *)contactHandle
                  iceServers:(NSArray<NSDictionary *> * _Nullable)iceServers
                  iceTransportPolicy:(NSString * _Nullable)iceTransportPolicy
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    // The resolver is handed over rather than assigned afterwards: the CallKit
    // transaction is asynchronous, so its completion block could otherwise run
    // before the assignment, find no resolver and leave this promise pending
    // for the lifetime of the application.
    [self makeCallWithAccessToken:accessToken
                           params:params
                    contactHandle:contactHandle
                       iceServers:iceServers
               iceTransportPolicy:iceTransportPolicy
                         resolver:resolver];
}

RCT_EXPORT_METHOD(voice_getCalls:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    NSMutableArray *callInfoArray = [NSMutableArray array];
    for (NSString *uuid in [self.callMap allKeys]) {
        TVOCall *call = self.callMap[uuid];
        [callInfoArray addObject:[self callInfo:call]];
    }
    [self resolvePromise:resolver value:callInfoArray];
}

RCT_EXPORT_METHOD(voice_getCallInvites:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    NSMutableArray *callInviteInfoArray = [NSMutableArray array];
    for (NSString *uuid in [self.callInviteMap allKeys]) {
        TVOCallInvite *callInvite = self.callInviteMap[uuid];
        [callInviteInfoArray addObject:[self callInviteInfo:callInvite]];
    }
    [self resolvePromise:resolver value:callInviteInfoArray];
}

RCT_EXPORT_METHOD(voice_getAudioDevices:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    NSMutableArray *nativeAudioDeviceInfos = [NSMutableArray array];
    for (NSString *key in [self.audioDevices allKeys]) {
        [nativeAudioDeviceInfos addObject:self.audioDevices[key]];
    }
    NSDictionary *payload = @{
        kTwilioVoiceReactNativeAudioDeviceKeyAudioDevices: nativeAudioDeviceInfos,
        kTwilioVoiceReactNativeAudioDeviceKeySelectedDevice: self.selectedAudioDevice
    };
    [self resolvePromise:resolver value:payload];
}

// This does not update `selectedAudioDevice`. The selection is recomputed from
// the route the session settled on, by `handleRouteChange:`. With no call in
// progress the session is never activated, so the route never moves, no
// notification arrives, and `voice_getAudioDevices` keeps reporting the
// previous device. Selecting the earpiece before dialing reports the speaker.
//
// TODO: VBLOCKS-7216
// Investigate setting `selectedAudioDevice` here, so the selection reports the
// caller's intent rather than only a route change that cannot happen yet.
RCT_EXPORT_METHOD(voice_selectAudioDevice:(NSString *)uuid
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    if ([self selectAudioDevice:uuid]) {
        [self resolvePromise:resolver value:[NSNull null]];
    } else {
        NSString *errorMessage = [NSString stringWithFormat:@"Failed to select audio device %@", uuid];
        [self rejectPromiseWithName:resolver name:kTwilioVoiceReactNativeErrorCodeInvalidStateError message:errorMessage];
    }
}

RCT_EXPORT_METHOD(voice_showNativeAvRoutePicker:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    TVRNAVRoutePickerView *routePicker = [[TVRNAVRoutePickerView alloc] initWithFrame:CGRectZero];

    UIWindow *window = [UIApplication sharedApplication].windows[0];
    UIViewController *rootViewController = window.rootViewController;
    if (rootViewController) {
        UIViewController *topViewController = rootViewController;
        while (topViewController.presentedViewController) {
            topViewController = topViewController.presentedViewController;
        }

        dispatch_async(dispatch_get_main_queue(), ^{
            [topViewController.view addSubview:routePicker];
            [routePicker present];
        });
    }

    [self resolvePromise:resolver value:[NSNull null]];
}

RCT_EXPORT_METHOD(voice_setExpoVersion:(NSString *)expoVersion
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    // An absent version leaves whatever was baked into Info.plist in place
    // rather than unsetting it. The variable is unset at process start, so
    // there is nothing to clear in a non-Expo application.
    if ([expoVersion length] > 0) {
        setenv("com.twilio.voice.env.sdk.expo_version", [expoVersion UTF8String], 1);
    }
    [self resolvePromise:resolver value:[NSNull null]];
}

RCT_EXPORT_METHOD(voice_setIncomingCallContactHandleTemplate:(NSString *)contactHandleTemplate
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    NSUserDefaults *preferences = [NSUserDefaults standardUserDefaults];
    NSString *preferenceKey = @"incomingCallContactHandleTemplate";
    [preferences setObject:contactHandleTemplate forKey:preferenceKey];
    [preferences synchronize];
    [self resolvePromise:resolver value:[NSNull null]];
}

#pragma mark - Bindings (Call)

- (TVOCall *)getCallFromMap:(NSString *)uuid resolver:(RCTPromiseResolveBlock)resolver {
    TVOCall *call = self.callMap[uuid];
    
    if (!call) {
        NSString *errorMessage = [NSString stringWithFormat:@"Call with uuid '%@' not found", uuid];
        [self rejectPromiseWithName:resolver
            name:kTwilioVoiceReactNativeErrorCodeInvalidStateError
            message:errorMessage
        ];
        return nil;
    }
    
    return call;
}

RCT_EXPORT_METHOD(call_disconnect:(NSString *)uuid
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    TVOCall *call = [self getCallFromMap:uuid resolver:resolver];
    if (!call) return;
    
    [self endCallWithUuid:[[NSUUID alloc] initWithUUIDString:uuid]];
    [self resolvePromise:resolver value:[NSNull null]];
}

RCT_EXPORT_METHOD(call_getState:(NSString *)uuid
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)
{
    TVOCall *call = [self getCallFromMap:uuid resolver:resolver];
    if (!call) return;
    
    NSString *state = [self stringOfState:call.state];
    [self resolvePromise:resolver value:state];
}

RCT_EXPORT_METHOD(call_getSid:(NSString *)uuid
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)
{
    TVOCall *call = [self getCallFromMap:uuid resolver:resolver];
    if (!call) return;
    
    NSString *callSid = call.state != TVOCallStateConnecting ? call.sid : @"";
    [self resolvePromise:resolver value:callSid];
}

RCT_EXPORT_METHOD(call_getFrom:(NSString *)uuid
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)
{
    TVOCall *call = [self getCallFromMap:uuid resolver:resolver];
    if (!call) return;
    
    NSString *from = [call.from length] > 0 ? call.from : @"";
    [self resolvePromise:resolver value:from];
}

RCT_EXPORT_METHOD(call_getTo:(NSString *)uuid
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)
{
    TVOCall *call = [self getCallFromMap:uuid resolver:resolver];
    if (!call) return;
    
    NSString *to = [call.to length] > 0 ? call.to : @"";
    [self resolvePromise:resolver value:to];
}

RCT_EXPORT_METHOD(call_hold:(NSString *)uuid
                  onHold:(BOOL)onHold
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    TVOCall *call = [self getCallFromMap:uuid resolver:resolver];
    if (!call) return;
    
    [call setOnHold:onHold];
    [self resolvePromise:resolver value:@(call.isOnHold)];
}

RCT_EXPORT_METHOD(call_isOnHold:(NSString *)uuid
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)
{
    TVOCall *call = [self getCallFromMap:uuid resolver:resolver];
    if (!call) return;
    
    [self resolvePromise:resolver value:@(call.isOnHold)];
}

RCT_EXPORT_METHOD(call_mute:(NSString *)uuid
                  muted:(BOOL)muted
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    TVOCall *call = [self getCallFromMap:uuid resolver:resolver];
    if (!call) return;
    
    [call setMuted:muted];
    [self resolvePromise:resolver value:@(call.isMuted)];
}

RCT_EXPORT_METHOD(call_isMuted:(NSString *)uuid
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)
{
    TVOCall *call = [self getCallFromMap:uuid resolver:resolver];
    if (!call) return;
    
    [self resolvePromise:resolver value:@(call.isMuted)];
}

RCT_EXPORT_METHOD(call_sendDigits:(NSString *)uuid
                  digits:(NSString *)digits
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    TVOCall *call = [self getCallFromMap:uuid resolver:resolver];
    if (!call) return;
    
    [call sendDigits:digits];
    [self resolvePromise:resolver value:[NSNull null]];
}

RCT_EXPORT_METHOD(call_postFeedback:(NSString *)uuid
                  score:(NSString *)score
                  issue:(NSString *)issue
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    TVOCall *call = [self getCallFromMap:uuid resolver:resolver];
    if (!call) return;
    
    [call postFeedback:[self scoreFromString:score] issue:[self issueFromString:issue]];
    [self resolvePromise:resolver value:[NSNull null]];
}

RCT_EXPORT_METHOD(call_getStats:(NSString *)uuid
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    TVOCall *call = [self getCallFromMap:uuid resolver:resolver];
    if (!call) return;
    
    [call getStatsWithBlock:^(NSArray<TVOStatsReport *> *statsReports) {
        NSAssert([statsReports count] >= 1, @"Invalid stats reports array size");
        NSArray *statsReportJson = [TwilioVoiceStatsReport jsonWithStatsReportsArray:statsReports];
        [self resolvePromise:resolver value:statsReportJson];
    }];
}

RCT_EXPORT_METHOD(call_sendMessage:(NSString *)uuid
                  content:(NSString *)content
                  contentType:(NSString *)contentType
                  messageType:(NSString *)messageType
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    TVOCallInvite *callInvite = self.callInviteMap[uuid];
    TVOCall *call = self.callMap[uuid];
    if (call) {
        TVOCallMessage *callMessage = [TVOCallMessage messageWithContent:content
                                                             messageType:messageType
                                                                   block:^(TVOCallMessageBuilder *builder) {
            builder.contentType = contentType;
        }];
        NSString *voiceEventSid = [call sendMessage:callMessage];
        [self resolvePromise:resolver value:voiceEventSid];
    } else if (callInvite) {
        TVOCallMessage *callMessage = [TVOCallMessage messageWithContent:content
                                                             messageType:messageType
                                                                   block:^(TVOCallMessageBuilder *builder) {
            builder.contentType = contentType;
        }];
        NSString *voiceEventSid = [callInvite sendMessage:callMessage];
        [self resolvePromise:resolver value:voiceEventSid];
    } else {
        NSString *errorMessage = [NSString stringWithFormat:@"Call with %@ not found", uuid];
        [self rejectPromiseWithName:resolver name:kTwilioVoiceReactNativeErrorCodeInvalidStateError message:errorMessage];
    }
}

#pragma mark - Bindings (Call Invite)

- (TVOCallInvite *)getCallInviteFromMap:(NSString *)uuid resolver:(RCTPromiseResolveBlock)resolver {
    TVOCallInvite *callInvite = self.callInviteMap[uuid];
    
    if (!callInvite) {
        [self rejectPromiseWithName:resolver
            name:kTwilioVoiceReactNativeErrorCodeInvalidStateError
            message:@"No matching call invite"
        ];
        return nil;
    }
    
    return callInvite;
}

RCT_EXPORT_METHOD(callInvite_accept:(NSString *)uuid
                  acceptOptions:(NSDictionary *)acceptOptions
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    NSArray<NSDictionary *> *iceServers = acceptOptions[kTwilioVoiceReactNativeCallOptionsKeyIceServers];
    NSString *iceTransportPolicy = acceptOptions[kTwilioVoiceReactNativeCallOptionsKeyIceTransportPolicy];

    if (iceServers) {
        self.iceServersMap[uuid] = iceServers;
    }
    if (iceTransportPolicy) {
        self.iceTransportPolicyMap[uuid] = iceTransportPolicy;
    }

    [self answerCallInvite:[[NSUUID alloc] initWithUUIDString:uuid]
                completion:^(BOOL success, NSError *error) {
        [self.iceServersMap removeObjectForKey:uuid];
        [self.iceTransportPolicyMap removeObjectForKey:uuid];

        if (!success) {
            [self rejectPromiseWithCode:resolver code:@(error.code) message:error.localizedDescription];
            return;
        }

        for (NSString *uuidKey in [self.callMap allKeys]) {
            if ([uuidKey isEqualToString:uuid]) {
                TVOCall *call = self.callMap[uuidKey];
                [self resolvePromise:resolver value:[self callInfo:call]];
                return;
            }
        }

        NSString *errorMessage = @"No matching call";
        [self rejectPromiseWithName:resolver name:kTwilioVoiceReactNativeErrorCodeInvalidStateError message:errorMessage];
    }];
}

RCT_EXPORT_METHOD(callInvite_reject:(NSString *)uuid
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    [self endCallWithUuid:[[NSUUID alloc] initWithUUIDString:uuid]];
    [self resolvePromise:resolver value:[NSNull null]];
}

RCT_EXPORT_METHOD(callInvite_isValid:(NSString *)uuid
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)
{
    [self resolvePromise:resolver value:@(YES)];
}

RCT_EXPORT_METHOD(callInvite_getCallSid:(NSString *)uuid
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)
{
    TVOCallInvite *callInvite = [self getCallInviteFromMap:uuid resolver:resolver];
    if (!callInvite) return;
    
    [self resolvePromise:resolver value:callInvite.callSid];
}

RCT_EXPORT_METHOD(callInvite_getFrom:(NSString *)uuid
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)
{
    TVOCallInvite *callInvite = [self getCallInviteFromMap:uuid resolver:resolver];
    if (!callInvite) return;
    
    [self resolvePromise:resolver value:callInvite.from];
}

RCT_EXPORT_METHOD(callInvite_getTo:(NSString *)uuid
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)
{
    TVOCallInvite *callInvite = [self getCallInviteFromMap:uuid resolver:resolver];
    if (!callInvite) return;
    
    [self resolvePromise:resolver value:callInvite.to];
}

RCT_EXPORT_METHOD(callInvite_updateCallerHandle:(NSString *)uuid
                  handle:(NSString *)handle
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    TVOCallInvite *callInvite = [self getCallInviteFromMap:uuid resolver:resolver];
    if (!callInvite) return;
    
    [self updateCall:uuid callerHandle:handle];
    [self resolvePromise:resolver value:[NSNull null]];
}

- (TVOCancelledCallInvite *)getCancelledCallInviteFromMap:(NSString *)uuid resolver:(RCTPromiseResolveBlock)resolver {
    TVOCancelledCallInvite *cancelledCallInvite = self.cancelledCallInviteMap[uuid];
    if (!cancelledCallInvite) {
        NSString *errorMessage = @"No matching cancelled call invite";
        [self rejectPromiseWithName:resolver name:kTwilioVoiceReactNativeErrorCodeInvalidStateError message:errorMessage];
        return nil;
    }
    
    return cancelledCallInvite;
}

RCT_EXPORT_METHOD(cancelledCallInvite_getCallSid:(NSString *)uuid
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)
{
    TVOCancelledCallInvite *cancelledCallInvite = [self getCancelledCallInviteFromMap:uuid resolver:resolver];
    if (!cancelledCallInvite) return;
    
    [self resolvePromise:resolver value:cancelledCallInvite.callSid];
}

RCT_EXPORT_METHOD(cancelledCallInvite_getFrom:(NSString *)uuid
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)
{
    TVOCancelledCallInvite *cancelledCallInvite = [self getCancelledCallInviteFromMap:uuid resolver:resolver];
    if (!cancelledCallInvite) return;
    
    [self resolvePromise:resolver value:cancelledCallInvite.from];
}

RCT_EXPORT_METHOD(cancelledCallInvite_getTo:(NSString *)uuid
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)
{
    TVOCancelledCallInvite *cancelledCallInvite = [self getCancelledCallInviteFromMap:uuid resolver:resolver];
    if (!cancelledCallInvite) return;
    
    [self resolvePromise:resolver value:cancelledCallInvite.to];
}

#pragma mark - Bindings (PreflightTest)

RCT_EXPORT_METHOD(voice_runPreflight:(NSString *)accessToken
                  options:(NSDictionary *)jsPreflightOptions
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    [self impl_voice_runPreflight:accessToken options:jsPreflightOptions resolver:resolver rejecter:rejecter];
}

RCT_EXPORT_METHOD(preflightTest_getCallSid:(NSString *)uuid
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    [self impl_preflightTest_getCallSid:uuid resolver:resolver rejecter:rejecter];
}

RCT_EXPORT_METHOD(preflightTest_getEndTime:(NSString *)uuid
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    [self impl_preflightTest_getEndTime:uuid resolver:resolver rejecter:rejecter];
}

RCT_EXPORT_METHOD(preflightTest_getLatestSample:(NSString *)uuid
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    [self impl_preflightTest_getLatestSample:uuid resolver:resolver rejecter:rejecter];
}

RCT_EXPORT_METHOD(preflightTest_getReport:(NSString *)uuid
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    [self impl_preflightTest_getReport:uuid resolver:resolver rejecter:rejecter];
}

RCT_EXPORT_METHOD(preflightTest_getStartTime:(NSString *)uuid
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    [self impl_preflightTest_getStartTime:uuid resolver:resolver rejecter:rejecter];
}

RCT_EXPORT_METHOD(preflightTest_getState:(NSString *)uuid
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    [self impl_preflightTest_getState:uuid resolver:resolver rejecter:rejecter];
}

RCT_EXPORT_METHOD(preflightTest_stop:(NSString *)uuid
                  resolve:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    [self impl_preflightTest_stop:uuid resolver:resolver rejecter:rejecter];
}

RCT_EXPORT_METHOD(preflightTest_flushEvents:(RCTPromiseResolveBlock)resolver
                  reject:(RCTPromiseRejectBlock)rejecter)
{
    [self impl_preflightTest_flushEvents:resolver rejecter:rejecter];
}

#pragma mark - utility

- (NSString *)stringOfState:(TVOCallState)state {
    switch (state) {
        case TVOCallStateConnecting:
            return kTwilioVoiceReactNativeCallStateConnecting;
        case TVOCallStateRinging:
            return kTwilioVoiceReactNativeCallStateRinging;
        case TVOCallStateConnected:
            return kTwilioVoiceReactNativeCallStateConnected;
        case TVOCallStateReconnecting:
            return kTwilioVoiceReactNativeCallStateReconnecting;
        case TVOCallStateDisconnected:
            return kTwilioVoiceReactNativeCallStateDisconnected;
        default:
            return kTwilioVoiceReactNativeCallStateConnecting;
    }
}

- (TVOCallFeedbackScore)scoreFromString:(NSString *)score {
    if ([score isEqualToString:kTwilioVoiceReactNativeCallFeedbackScoreNotReported]) {
        return TVOCallFeedbackScoreNotReported;
    } else if ([score isEqualToString:kTwilioVoiceReactNativeCallFeedbackScoreOne]) {
        return TVOCallFeedbackScoreOnePoint;
    } else if ([score isEqualToString:kTwilioVoiceReactNativeCallFeedbackScoreTwo]) {
        return TVOCallFeedbackScoreTwoPoints;
    } else if ([score isEqualToString:kTwilioVoiceReactNativeCallFeedbackScoreThree]) {
        return TVOCallFeedbackScoreThreePoints;
    } else if ([score isEqualToString:kTwilioVoiceReactNativeCallFeedbackScoreFour]) {
        return TVOCallFeedbackScoreFourPoints;
    } else if ([score isEqualToString:kTwilioVoiceReactNativeCallFeedbackScoreFive]) {
        return TVOCallFeedbackScoreFivePoints;
    }
    return TVOCallFeedbackScoreNotReported;
}

- (TVOCallFeedbackIssue)issueFromString:(NSString *)issue {
    if ([issue isEqualToString:kTwilioVoiceReactNativeCallFeedbackIssueNotReported]) {
        return TVOCallFeedbackIssueNotReported;
    } else if ([issue isEqualToString:kTwilioVoiceReactNativeCallFeedbackIssueDroppedCall]) {
        return TVOCallFeedbackIssueDroppedCall;
    } else if ([issue isEqualToString:kTwilioVoiceReactNativeCallFeedbackIssueAudioLatency]) {
        return TVOCallFeedbackIssueAudioLatency;
    } else if ([issue isEqualToString:kTwilioVoiceReactNativeCallFeedbackIssueOneWayAudio]) {
        return TVOCallFeedbackIssueOneWayAudio;
    } else if ([issue isEqualToString:kTwilioVoiceReactNativeCallFeedbackIssueChoppyAudio]) {
        return TVOCallFeedbackIssueChoppyAudio;
    } else if ([issue isEqualToString:kTwilioVoiceReactNativeCallFeedbackIssueNoisyCall]) {
        return TVOCallFeedbackIssueNoisyCall;
    } else if ([issue isEqualToString:kTwilioVoiceReactNativeCallFeedbackIssueEcho]) {
        return TVOCallFeedbackIssueEcho;
    }
    return TVOCallFeedbackIssueNotReported;
}

- (NSString *)warningNameWithNumber:(NSNumber *)warning {
    if ([warning intValue] < 0 || [warning intValue] > 4) {
        NSLog(@"Warning number out of TVOCallQualityWarning range");
        return @"undefined";
    }
    
    TVOCallQualityWarning warningValue = (TVOCallQualityWarning)[warning intValue];
    switch (warningValue) {
        case TVOCallQualityWarningHighRtt:
            return @"high-rtt";
        case TVOCallQualityWarningHighJitter:
            return @"high-jitter";
        case TVOCallQualityWarningHighPacketsLostFraction:
            return @"high-packets-lost-fraction";
        case TVOCallQualityWarningLowMos:
            return @"low-mos";
        case TVOCallQualityWarningConstantAudioInputLevel:
            return @"constant-audio-input-level";
        default:
            return @"undefined";
    }
}

- (NSMutableArray *)callQualityWarningsArrayFromSet:(NSSet<NSNumber *> *)qualityWarnings {
  NSMutableArray<NSString *> *warningEvents = [NSMutableArray array];
  for (NSNumber *warning in qualityWarnings) {
      NSString *event = [self warningNameWithNumber:warning];
      [warningEvents addObject:event];
  }
  return warningEvents;
}

@end
