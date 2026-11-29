/**
 * Copyright © 2022 Twilio, Inc. All rights reserved. Licensed under the Twilio
 * license.
 *
 * See LICENSE in the project root for license information.
 */

import * as ReactNative from 'react-native';
import { Constants } from './constants';
import { InvalidStateError } from './error/InvalidStateError';
import spec from './specs/NativeTwilioVoiceReactNative';
import type { TwilioVoiceReactNative as TwilioVoiceReactNativeType } from './type/NativeModule';
import { getExpoVersion } from './utility/expoVersion';
import { settleNativePromise } from './utility/nativePromise';

/**
 * An unresolved native module has to be reported here, with a cause.
 *
 * `TurboModuleRegistry.get` returns `null` when the native code is missing.
 * Carrying on with `null` would leave the first symptom as a bare `TypeError`
 * from the `Voice` constructor. That `TypeError` names a property rather than
 * the reason the native module is missing.
 */
if (spec == null) {
  throw new InvalidStateError(
    [
      'The TwilioVoiceReactNative native module could not be found. The',
      'JavaScript for @twilio/voice-react-native-sdk loaded but its native code',
      'did not. Common causes:',
      '',
      '  - The application was not rebuilt after adding this dependency.',
      '    Reloading JavaScript is not enough; the native binary has to be',
      '    rebuilt and reinstalled.',
      '  - On iOS, `pod install` has not been run since adding this dependency.',
      '  - On Expo, the config plugin was added but `expo prebuild` has not been',
      '    run.',
      '  - The application is running in Expo Go, which cannot load this',
      "    library's native code. Use a development build instead.",
    ].join('\n')
  );
}

/**
 * Native code still resolves the envelopes that `settleNativePromise` expects,
 * so the native module keeps the hand-written type until VBLOCKS-7669.
 */
export const NativeModule = spec as unknown as TwilioVoiceReactNativeType;

const codegenEmitterKeys = {
  [Constants.ScopeVoice]: 'onVoiceEvent',
  [Constants.ScopeCall]: 'onCallEvent',
  [Constants.ScopeCallInvite]: 'onCallInviteEvent',
  [Constants.ScopeCallMessage]: 'onCallMessageEvent',
  [Constants.ScopePreflightTest]: 'onPreflightTestEvent',
} as const;

/**
 * The Codegen emitters exist only on the New Architecture. On the legacy
 * architecture, native code emits through `RCTDeviceEventEmitter` under the
 * scope name.
 */
const codegenEmitters = typeof spec.onVoiceEvent === 'function' ? spec : null;

export const NativeEventEmitter = {
  addListener(
    scope: keyof typeof codegenEmitterKeys,
    listener: (event: any) => void
  ) {
    if (codegenEmitters) {
      return codegenEmitters[codegenEmitterKeys[scope]](listener);
    }
    return ReactNative.DeviceEventEmitter.addListener(scope, listener);
  },
};

export const Platform = ReactNative.Platform;

export const setTimeout = global.setTimeout;

export { getExpoVersion };

/**
 * Resolves once the native layer has recorded the host application's Expo SDK
 * version, so that the version is present in the metadata of any insights
 * event the native layer emits afterwards.
 *
 * Memoized rather than per-`Voice`: the version cannot change within a process,
 * and the promise is awaited from {@link (CallInvite:class).accept} as well as
 * from `Voice`, which is reached from an incoming call and so cannot rely on
 * whichever `Voice` instance happened to start it.
 */
let expoVersionPromise: Promise<void> | undefined;

/**
 * Record the host application's Expo SDK version with the native layer, once
 * per process.
 *
 * Never rejects. Failing to record the version is a telemetry concern and must
 * never prevent a call, registration or preflight test. The native call is made
 * inside an async function so that a synchronous throw -- an unresolved binding
 * on the native module, for instance -- is turned into a rejection this catches
 * rather than propagating out of the caller.
 *
 * @returns a promise that resolves once the attempt has finished, successfully
 * or not.
 */
export function recordExpoVersion(): Promise<void> {
  if (typeof expoVersionPromise === 'undefined') {
    expoVersionPromise = (async () => {
      await settleNativePromise(
        NativeModule.voice_setExpoVersion(getExpoVersion())
      );
    })().catch(() => undefined);
  }
  return expoVersionPromise;
}
