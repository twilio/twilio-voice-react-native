//
//  TwilioVoiceReactNative.h
//  TwilioVoiceReactNative
//
//  Copyright © 2022 Twilio, Inc. All rights reserved.
//

#import <AVFoundation/AVFoundation.h>

#import <React/RCTBridgeModule.h>
#import <React/RCTInvalidating.h>
#import <TwilioVoiceReactNativeSpec/TwilioVoiceReactNativeSpec.h>

@class CXCallController;
@class CXProvider;
@class TVOCall;
@class TVOCallInvite;
@class TVOCancelledCallInvite;
@class TVODefaultAudioDevice;
@class TVOPreflightTest;
@class TwilioVoiceReactNativeCallPromise;

FOUNDATION_EXPORT NSString * const kTwilioVoiceReactNativeEventKeyCall;
FOUNDATION_EXPORT NSString * const kTwilioVoiceReactNativeEventKeyCallInvite;
FOUNDATION_EXPORT NSString * const kTwilioVoiceReactNativeEventKeyCancelledCallInvite;

@interface TwilioVoiceReactNative : NativeTwilioVoiceReactNativeSpecBase <NativeTwilioVoiceReactNativeSpec, RCTInvalidating>

@property (nonatomic, readonly, strong) NSMutableDictionary<NSString *, TVOCall *> *callMap;
@property (nonatomic, readonly, strong) NSMutableDictionary<NSString *, NSString *> *callConnectMap;
@property (nonatomic, readonly, strong) NSMutableDictionary<NSString *, TVOCallInvite *> *callInviteMap;
@property (nonatomic, readonly, strong) NSMutableDictionary<NSString *, TVOCancelledCallInvite *> *cancelledCallInviteMap;

@property (nonatomic, strong) CXProvider *callKitProvider;
@property (nonatomic, strong) CXCallController *callKitCallController;

@property (nonatomic, copy) NSString *accessToken;
@property (nonatomic, copy) NSDictionary *twimlParams;
@property (nonatomic, strong) NSMutableDictionary<NSString *, NSArray<NSDictionary *> *> *iceServersMap;
@property (nonatomic, strong) NSMutableDictionary<NSString *, NSString *> *iceTransportPolicyMap;
@property (nonatomic, strong) void(^callKitCompletionCallback)(BOOL, NSError *error);

/**
 * Promises for in-flight `Voice.connect()` calls, keyed by the UUID of the call
 * CallKit was asked to start.
 *
 * A single resolver property could not be settled safely. `voice_connect_ios`
 * assigned it only after `makeCallWithAccessToken:` had already started the
 * asynchronous CallKit transaction, so the transaction's completion block could
 * run first, observe nil and leave `Voice.connect()` pending for the lifetime
 * of the application -- the very defect that block exists to prevent. The
 * success path resolved without clearing the property, so a later failure could
 * invoke an already-settled block. And the property was read and written from
 * both the React Native bridge queue and the main queue without
 * synchronization.
 *
 * The promise is now stored before the transaction starts, and both settle
 * paths take and clear it for one UUID under a lock, so exactly one of them can
 * settle it. Use `storeCallPromiseResolve:reject:forUuid:` and
 * `takeCallPromiseForUuid:` rather than touching this directly.
 */
@property (nonatomic, strong) NSMutableDictionary<NSString *, TwilioVoiceReactNativeCallPromise *> *callPromises;

@property (nonatomic, strong) TVOPreflightTest *preflightTest;
@property (nonatomic, copy) NSString *preflightTestUuid;
@property (nonatomic, strong) NSMutableArray *preflightTestEvents;

// Indicates if the disconnect is triggered from app UI, instead of the system Call UI
@property (nonatomic, assign) BOOL userInitiatedDisconnect;

@property (nonatomic, strong) AVAudioPlayer *ringbackPlayer;

+ (TVODefaultAudioDevice *)twilioAudioDevice;

- (NSString *)warningNameWithNumber:(NSNumber *)warning;
- (NSMutableArray *)callQualityWarningsArrayFromSet:(NSSet<NSNumber *> *)qualityWarnings;

@end

@interface TwilioVoiceReactNative (EventEmitter)

// Emits through the Codegen emitters on the New Architecture, and through
// RCTDeviceEventEmitter on the legacy architecture.
- (void)sendEventWithName:(NSString *)eventName body:(id)body;

@end

@interface TwilioVoiceReactNative (CallKit)

- (void)initializeCallKit;
- (void)initializeCallKitWithConfiguration:(NSDictionary *)configuration;
- (void)makeCallWithAccessToken:(NSString *)accessToken
                         params:(NSDictionary *)params
                  contactHandle:(NSString *)contactHandle
                     iceServers:(NSArray<NSDictionary *> * _Nullable)iceServers
             iceTransportPolicy:(NSString * _Nullable)iceTransportPolicy
                       resolver:(RCTPromiseResolveBlock)resolver
                       rejecter:(RCTPromiseRejectBlock)rejecter;
- (void)reportNewIncomingCall:(TVOCallInvite *)callInvite;
- (void)endCallWithUuid:(NSUUID *)uuid;
/* Initiate the answering from the app UI */
- (void)answerCallInvite:(NSUUID *)uuid
              completion:(void(^)(BOOL success, NSError *error))completionHandler;
- (void)updateCall:(NSString *)uuid callerHandle:(NSString *)handle;

/* Utility */
- (NSDictionary *)callInfo:(TVOCall *)call;
- (NSDictionary *)callInviteInfo:(TVOCallInvite *)callInvite;
- (NSDictionary *)cancelledCallInviteInfo:(TVOCancelledCallInvite *)cancelledCallInvite;

@end

NS_ASSUME_NONNULL_BEGIN

/* The resolve and reject blocks of one in-flight `Voice.connect()` promise. */
@interface TwilioVoiceReactNativeCallPromise : NSObject

@property (nonatomic, copy, readonly) RCTPromiseResolveBlock resolve;
@property (nonatomic, copy, readonly) RCTPromiseRejectBlock reject;

- (instancetype)initWithResolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject;

@end

NS_ASSUME_NONNULL_END

@interface TwilioVoiceReactNative (PromiseAdapter)

- (void)resolvePromise:(RCTPromiseResolveBlock)resolver value:(id _Nullable)value;
- (void)rejectPromise:(RCTPromiseRejectBlock)rejecter code:(NSNumber *)code message:(NSString *)message;
- (void)rejectPromise:(RCTPromiseRejectBlock)rejecter name:(NSString *)name message:(NSString *)message;
- (void)rejectUnsupportedPlatform:(NSString *)method reject:(RCTPromiseRejectBlock)rejecter;

/* Settle-once ownership of the `Voice.connect()` promise. See callPromises. */
- (void)storeCallPromiseResolve:(RCTPromiseResolveBlock)resolver
                         reject:(RCTPromiseRejectBlock)rejecter
                        forUuid:(NSString *)uuid;
- (TwilioVoiceReactNativeCallPromise * _Nullable)takeCallPromiseForUuid:(NSString *)uuid;

@end

// Clang counts only the protocol methods that the primary @implementation
// defines. So each PreflightTest export is a thin RCT_EXPORT_METHOD in
// TwilioVoiceReactNative.mm that calls one of these methods. The methods are
// implemented in TwilioVoiceReactNative+PreflightTest.mm. This category has a
// distinct name, because that file declares the (PreflightTest) category.
@interface TwilioVoiceReactNative (PreflightTestBindings)

- (void)impl_voice_runPreflight:(NSString *)accessToken
                        options:(NSDictionary *)jsPreflightOptions
                       resolver:(RCTPromiseResolveBlock)resolver
                       rejecter:(RCTPromiseRejectBlock)rejecter;
- (void)impl_preflightTest_getCallSid:(NSString *)uuid
                             resolver:(RCTPromiseResolveBlock)resolver
                             rejecter:(RCTPromiseRejectBlock)rejecter;
- (void)impl_preflightTest_getEndTime:(NSString *)uuid
                             resolver:(RCTPromiseResolveBlock)resolver
                             rejecter:(RCTPromiseRejectBlock)rejecter;
- (void)impl_preflightTest_getLatestSample:(NSString *)uuid
                                  resolver:(RCTPromiseResolveBlock)resolver
                                  rejecter:(RCTPromiseRejectBlock)rejecter;
- (void)impl_preflightTest_getReport:(NSString *)uuid
                            resolver:(RCTPromiseResolveBlock)resolver
                            rejecter:(RCTPromiseRejectBlock)rejecter;
- (void)impl_preflightTest_getStartTime:(NSString *)uuid
                               resolver:(RCTPromiseResolveBlock)resolver
                               rejecter:(RCTPromiseRejectBlock)rejecter;
- (void)impl_preflightTest_getState:(NSString *)uuid
                           resolver:(RCTPromiseResolveBlock)resolver
                           rejecter:(RCTPromiseRejectBlock)rejecter;
- (void)impl_preflightTest_stop:(NSString *)uuid
                       resolver:(RCTPromiseResolveBlock)resolver
                       rejecter:(RCTPromiseRejectBlock)rejecter;
- (void)impl_preflightTest_flushEvents:(RCTPromiseResolveBlock)resolver
                              rejecter:(RCTPromiseRejectBlock)rejecter;

@end
