//
//  TwilioVoiceReactNative+PromiseAdapter.m
//  TwilioVoiceReactNative
//
//  Copyright © 2025 Twilio, Inc. All rights reserved.
//

#import "TwilioVoiceReactNative.h"
#import "TwilioVoiceReactNativeConstants.h"

@implementation TwilioVoiceReactNativeCallPromise

- (instancetype)initWithResolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
    if (self = [super init]) {
        _resolve = [resolve copy];
        _reject = [reject copy];
    }
    return self;
}

@end

@implementation TwilioVoiceReactNative (PromiseAdapter)

- (void)resolvePromise:(RCTPromiseResolveBlock)resolver value:(id)value {
    resolver(value);
}

// The JS error mapper reads a decimal string code as a Twilio error code.
- (void)rejectPromise:(RCTPromiseRejectBlock)rejecter code:(NSNumber *)code message:(NSString *)message {
    rejecter([code stringValue], message, nil);
}

- (void)rejectPromise:(RCTPromiseRejectBlock)rejecter name:(NSString *)name message:(NSString *)message {
    rejecter(name, message, nil);
}

- (void)rejectUnsupportedPlatform:(NSString *)method reject:(RCTPromiseRejectBlock)rejecter {
    [self rejectPromise:rejecter
                   name:kTwilioVoiceReactNativeErrorCodeUnsupportedPlatformError
                message:[NSString stringWithFormat:@"%@ is not supported on iOS", method]];
}

#pragma mark - Call promise ownership

- (void)storeCallPromiseResolve:(RCTPromiseResolveBlock)resolver
                         reject:(RCTPromiseRejectBlock)rejecter
                        forUuid:(NSString *)uuid {
    TwilioVoiceReactNativeCallPromise *promise =
        [[TwilioVoiceReactNativeCallPromise alloc] initWithResolve:resolver reject:rejecter];
    @synchronized (self.callPromises) {
        self.callPromises[uuid] = promise;
    }
}

/**
 * Remove and return the promise stored for `uuid`, or nil when it has already
 * been taken.
 *
 * Take-and-clear under the lock is what makes the promise settle exactly once:
 * the CallKit transaction's completion block and `performVoiceCallWithUUID` run
 * on different queues and either can be the one that settles a given call, so
 * whichever gets the promise settles it and the other gets nil.
 */
- (TwilioVoiceReactNativeCallPromise *)takeCallPromiseForUuid:(NSString *)uuid {
    @synchronized (self.callPromises) {
        TwilioVoiceReactNativeCallPromise *promise = self.callPromises[uuid];
        [self.callPromises removeObjectForKey:uuid];
        return promise;
    }
}

@end
