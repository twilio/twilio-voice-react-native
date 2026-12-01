/**
 * This file is used by Jest manual mocking and meant to be utilized by
 * perfomring `jest.mock('../common')` in test files.
 */

import { EventEmitter } from 'eventemitter3';
import { settleNativePromise } from '../utility/nativePromise';
import type { Uuid } from '../type/common';
import { createNativeAudioDevicesInfo } from './AudioDevice';
import { createNativeCallInfo } from './Call';
import { createNativeCallInviteInfo } from './CallInvite';
import { createStatsReport } from './RTCStats';

/**
 * Builds the `Error` that a native `reject(code, message)` produces.
 */
export function createNativeRejection(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

function createMockWithResolvedValue(value: any) {
  return jest.fn().mockResolvedValue(value);
}

export const NativeModule = {
  /**
   * Call Mocks
   */
  call_disconnect: createMockWithResolvedValue(undefined),
  call_getStats: createMockWithResolvedValue(createStatsReport()),
  call_hold: jest.fn((_uuid: Uuid, hold: boolean) => Promise.resolve(hold)),
  call_mute: jest.fn((_uuid: Uuid, mute: boolean) => Promise.resolve(mute)),
  call_postFeedback: createMockWithResolvedValue(undefined),
  call_sendDigits: createMockWithResolvedValue(undefined),
  call_sendMessage: createMockWithResolvedValue(
    'mock-nativemodule-tracking-id'
  ),

  /**
   * Call Invite Mocks
   */
  callInvite_accept: createMockWithResolvedValue(createNativeCallInfo()),
  callInvite_reject: createMockWithResolvedValue(undefined),
  callInvite_sendMessage: createMockWithResolvedValue(
    'mock-nativemodule-tracking-id'
  ),
  callInvite_updateCallerHandle: createMockWithResolvedValue(undefined),

  /**
   * Voice Mocks
   */
  voice_connect_android: createMockWithResolvedValue(createNativeCallInfo()),
  voice_connect_ios: createMockWithResolvedValue(createNativeCallInfo()),
  voice_getAudioDevices: createMockWithResolvedValue(
    createNativeAudioDevicesInfo()
  ),
  voice_getCalls: createMockWithResolvedValue([createNativeCallInfo()]),
  voice_getCallInvites: createMockWithResolvedValue([
    createNativeCallInviteInfo(),
  ]),
  voice_getDeviceToken: createMockWithResolvedValue(
    'mock-nativemodule-devicetoken'
  ),
  voice_getVersion: createMockWithResolvedValue('mock-nativemodule-version'),
  voice_handleEvent: createMockWithResolvedValue(true),
  voice_initializePushRegistry: createMockWithResolvedValue(undefined),
  voice_register: createMockWithResolvedValue(undefined),
  voice_selectAudioDevice: createMockWithResolvedValue(undefined),
  voice_setCallKitConfiguration: createMockWithResolvedValue(undefined),
  voice_setExpoVersion: createMockWithResolvedValue(undefined),
  voice_showNativeAvRoutePicker: createMockWithResolvedValue(undefined),
  voice_setIncomingCallContactHandleTemplate:
    createMockWithResolvedValue(undefined),
  voice_unregister: createMockWithResolvedValue(undefined),
  voice_runPreflight: createMockWithResolvedValue(undefined),

  /**
   * PreflightTest mocks.
   */
  preflightTest_flushEvents: createMockWithResolvedValue(undefined),
  preflightTest_getCallSid: jest.fn(),
  preflightTest_getEndTime: jest.fn(),
  preflightTest_getLatestSample: jest.fn(),
  preflightTest_getReport: jest.fn(),
  preflightTest_getStartTime: jest.fn(),
  preflightTest_getState: jest.fn(),
  preflightTest_stop: jest.fn(),
};

export class MockNativeEventEmitter extends EventEmitter {
  addListenerSpies: [string | symbol, jest.Mock][] = [];

  addListener = jest.fn(
    (event: string | symbol, fn: (...args: any[]) => void, context?: any) => {
      const spy = jest.fn(fn);
      super.addListener(event, spy, context);
      this.addListenerSpies.push([event, spy]);
      // The real emitter returns a subscription, not the emitter.
      return {
        remove: jest.fn(() => {
          this.removeListener(event, spy, context);
        }),
      } as unknown as this;
    }
  );

  expectListenerAndReturnSpy(
    invocation: number,
    event: string | symbol,
    fn: (...args: any[]) => void
  ) {
    expect(invocation).toBeGreaterThanOrEqual(0);
    expect(invocation).toBeLessThan(this.addListenerSpies.length);

    const [spyEvent, spyFn] = this.addListenerSpies[invocation];
    expect(event).toBe(spyEvent);
    expect(fn).toEqual(spyFn.getMockImplementation());

    return spyFn;
  }

  reset() {
    this.addListenerSpies = [];
    this.removeAllListeners();
  }
}

export const NativeEventEmitter = new MockNativeEventEmitter();

class MockPlatform {
  get OS() {
    return 'uninitialized';
  }
}

export const Platform = new MockPlatform();

export const setTimeout = jest.fn();

export const getExpoVersion = jest.fn().mockReturnValue('52.0.0');

/**
 * Mirrors the real `recordExpoVersion`, minus the memoization.
 *
 * The real one records the version once per process. A mock that did the same
 * would make every suite's assertion depend on whether an earlier test in the
 * file had already constructed a `Voice`, so this one calls through on every
 * invocation and leaves the memoization to be covered by `common.test.ts`,
 * which loads the real module.
 */
export const recordExpoVersion = jest.fn(() =>
  (async () => {
    await settleNativePromise(
      NativeModule.voice_setExpoVersion(getExpoVersion() ?? null)
    );
  })().catch(() => undefined)
);
