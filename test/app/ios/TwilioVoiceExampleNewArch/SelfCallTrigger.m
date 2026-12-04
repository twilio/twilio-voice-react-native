// VBLOCKS-7712 spike. Places the outgoing leg of a self-call with the native
// Voice SDK directly, so the leg is never reported to CallKit.
//
// The RN SDK reports every outgoing call to CallKit. A self-call then holds an
// outgoing CallKit call that stays "connecting" until the incoming leg is
// answered, and iOS does not show the incoming call's answer UI meanwhile. The
// Voice iOS SDK tests avoid this the same way, by calling
// `TwilioVoiceSDK connectWithOptions:delegate:` without CallKit.

#import <React/RCTBridgeModule.h>
#import <TwilioVoice/TwilioVoice.h>

@interface SelfCallTrigger : NSObject <RCTBridgeModule, TVOCallDelegate>
@property (nonatomic, strong) TVOCall *call;
@property (nonatomic, copy) NSString *callState;
@property (nonatomic, copy) NSString *lastError;
@end

@implementation SelfCallTrigger

RCT_EXPORT_MODULE();

+ (BOOL)requiresMainQueueSetup {
  return NO;
}

- (dispatch_queue_t)methodQueue {
  return dispatch_get_main_queue();
}

RCT_EXPORT_METHOD(connect:(NSString *)accessToken
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject) {
  if (self.call) {
    reject(@"busy", @"A self-call trigger call already exists", nil);
    return;
  }
  self.callState = @"connecting";
  self.lastError = nil;
  TVOConnectOptions *options = [TVOConnectOptions optionsWithAccessToken:accessToken
                                                                   block:^(TVOConnectOptionsBuilder *builder) {}];
  self.call = [TwilioVoiceSDK connectWithOptions:options delegate:self];
  resolve(self.call.uuid.UUIDString);
}

RCT_EXPORT_METHOD(getState:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject) {
  resolve(@{
    @"state": self.callState ?: @"none",
    @"sid": self.call.sid ?: [NSNull null],
    @"error": self.lastError ?: [NSNull null],
  });
}

// Clears the call before the SDK reports the disconnect, so a `connect` right
// after this resolves is not rejected as busy.
RCT_EXPORT_METHOD(disconnect:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject) {
  TVOCall *call = self.call;
  self.call = nil;
  self.callState = @"disconnected";
  [call disconnect];
  resolve(nil);
}

#pragma mark - TVOCallDelegate

// Each callback ignores a call that `disconnect` already cleared, so a late
// callback cannot overwrite the state of a newer call.

- (void)callDidStartRinging:(TVOCall *)call {
  if (call != self.call) return;
  self.callState = @"ringing";
}

- (void)callDidConnect:(TVOCall *)call {
  if (call != self.call) return;
  self.callState = @"connected";
}

- (void)call:(TVOCall *)call didFailToConnectWithError:(NSError *)error {
  if (call != self.call) return;
  self.lastError = error.localizedDescription;
  self.callState = @"disconnected";
  self.call = nil;
}

- (void)call:(TVOCall *)call didDisconnectWithError:(NSError *)error {
  if (call != self.call) return;
  self.lastError = error.localizedDescription;
  self.callState = @"disconnected";
  self.call = nil;
}

@end
