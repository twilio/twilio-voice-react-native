// VBLOCKS-7712 spike. Reports a fake incoming call to CallKit when the app
// launches with `-fakeIncomingCall <delaySeconds>`. A simulator cannot receive
// VoIP pushes, so the UI probe uses this to reach the CallKit banner, the
// in-call UI and the app switcher without a push or a Twilio call.
//
// The provider writes each CallKit action it receives to the `fakeCallStatus`
// label, so the UI probe can tell whether a tap answered or ended the call.

#import <CallKit/CallKit.h>
#import <UIKit/UIKit.h>

@interface FakeIncomingCall : NSObject <CXProviderDelegate>
@property (nonatomic, strong) CXProvider *provider;
@property (nonatomic, strong) UILabel *statusLabel;
@end

@implementation FakeIncomingCall

static FakeIncomingCall *sharedFakeCall;

+ (void)load {
  [[NSNotificationCenter defaultCenter]
    addObserverForName:UIApplicationDidFinishLaunchingNotification
                object:nil
                 queue:[NSOperationQueue mainQueue]
            usingBlock:^(NSNotification *note) {
    id delay = [[NSUserDefaults standardUserDefaults] objectForKey:@"fakeIncomingCall"];
    if (delay == nil) {
      return;
    }
    sharedFakeCall = [FakeIncomingCall new];
    [sharedFakeCall reportAfter:[delay doubleValue]];
  }];
}

- (void)reportAfter:(NSTimeInterval)delay {
  CXProviderConfiguration *configuration = [CXProviderConfiguration new];
  configuration.maximumCallGroups = 1;
  configuration.maximumCallsPerCallGroup = 1;
  configuration.supportedHandleTypes = [NSSet setWithObject:@(CXHandleTypeGeneric)];
  self.provider = [[CXProvider alloc] initWithConfiguration:configuration];
  [self.provider setDelegate:self queue:nil];

  [self setStatus:@"waiting"];
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(delay * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    CXCallUpdate *update = [CXCallUpdate new];
    update.remoteHandle = [[CXHandle alloc] initWithType:CXHandleTypeGeneric value:@"fake-caller"];
    update.localizedCallerName = @"Fake Caller";
    update.hasVideo = NO;
    [self.provider reportNewIncomingCallWithUUID:[NSUUID UUID]
                                          update:update
                                      completion:^(NSError *error) {
      dispatch_async(dispatch_get_main_queue(), ^{
        [self setStatus:error ? [NSString stringWithFormat:@"report-error: %@", error] : @"reported"];
      });
    }];
  });
}

/// The label sits on the key window, which React Native creates during launch.
- (void)setStatus:(NSString *)status {
  if (self.statusLabel == nil) {
    UIWindow *window = UIApplication.sharedApplication.delegate.window;
    if (window == nil) {
      return;
    }
    self.statusLabel = [[UILabel alloc] initWithFrame:CGRectMake(16, CGRectGetHeight(window.bounds) - 80, 300, 20)];
    self.statusLabel.accessibilityIdentifier = @"fakeCallStatus";
    self.statusLabel.font = [UIFont systemFontOfSize:12];
    self.statusLabel.userInteractionEnabled = NO;
    [window addSubview:self.statusLabel];
  }
  self.statusLabel.text = status;
  [self.statusLabel.superview bringSubviewToFront:self.statusLabel];
}

- (void)providerDidReset:(CXProvider *)provider {
  [self setStatus:@"reset"];
}

- (void)provider:(CXProvider *)provider performAnswerCallAction:(CXAnswerCallAction *)action {
  [action fulfill];
  [self setStatus:@"answered"];
}

- (void)provider:(CXProvider *)provider performEndCallAction:(CXEndCallAction *)action {
  [action fulfill];
  [self setStatus:@"ended"];
}

@end
