// @ts-check

'use strict';

import {
  ANDROID_FORBIDDEN,
  ANDROID_MARKERS,
  IOS_FORBIDDEN,
  IOS_MARKERS,
  IOS_PUSH_SEEN,
  checkMarkerOrder,
  pushEvidence,
} from './native-event-order.mjs';

/**
 * Checks the order of the native SDK log lines for one call of a
 * `backgrounded-call-test` run. The process stays alive in the background, so
 * the log has no kill line and must have no new JavaScript runtime.
 *
 * The patterns reuse the `process-killed-test` lines where the events are the
 * same, and are provisional until an observed run confirms them.
 *
 * @typedef {import('./native-event-order.mjs').Marker} Marker
 * @typedef {import('./native-event-order.mjs').Forbidden} Forbidden
 * @typedef {'answer' | 'decline'} CallAction
 * @typedef {{
 *   ok: boolean,
 *   failures: string[],
 *   positions: Record<string, number | null>,
 *   newRuntime: number | null,
 * }} BackgroundedOrder
 */

/**
 * @param {Marker[]} markers
 * @param {string} name
 * @returns {Marker}
 */
const marker = (markers, name) => {
  const found = markers.find((m) => m.name === name);
  if (!found) {
    throw new Error(`no marker named ${name}`);
  }
  return found;
};

/** @type {Marker} */
const ANDROID_REJECT = { name: 'nativeReject', pattern: /rejectCall: /, carriesCallSid: false, once: true };

/** @param {Marker} m @returns {Forbidden} */
const asForbidden = ({ name, pattern }) => ({ name, pattern });

const ANDROID_COMMON = [marker(ANDROID_MARKERS, 'push'), marker(ANDROID_MARKERS, 'incomingNotification')];
const IOS_REPORTED = marker(IOS_MARKERS, 'reported');
const IOS_ANSWERED = marker(IOS_MARKERS, 'answered');

/**
 * Markers in the order they must appear, by platform and by how the call was
 * handled. The Android answer goes through the notification trampoline, and
 * the Android decline goes straight to the service. The iOS SDK logs no line
 * when CallKit declines a call invite.
 *
 * @type {Record<'android' | 'ios', Record<CallAction, Marker[]>>}
 */
export const BACKGROUNDED_MARKERS = {
  android: {
    answer: [...ANDROID_COMMON, marker(ANDROID_MARKERS, 'nativeAccept'), marker(ANDROID_MARKERS, 'connected')],
    decline: [...ANDROID_COMMON, ANDROID_REJECT],
  },
  ios: {
    answer: [IOS_REPORTED, { ...IOS_ANSWERED, once: true }],
    decline: [IOS_REPORTED],
  },
};

/**
 * The Android SDK rejects a call invite through a call that fails with `600
 * Call Rejected`, so the SDK logs a connect failure on every decline. Only the
 * React Native listener line is a real failure.
 *
 * @type {Forbidden}
 */
const ANDROID_RN_CONNECT_FAILURE = {
  name: 'connectFailure',
  pattern: /CallListenerProxy: onConnectFailure/,
};

/** @type {Record<'android' | 'ios', Record<CallAction, Forbidden[]>>} */
export const BACKGROUNDED_FORBIDDEN = {
  android: {
    answer: [...ANDROID_FORBIDDEN, asForbidden(ANDROID_REJECT)],
    decline: [ANDROID_RN_CONNECT_FAILURE, asForbidden(marker(ANDROID_MARKERS, 'nativeAccept'))],
  },
  ios: {
    answer: IOS_FORBIDDEN,
    decline: [...IOS_FORBIDDEN, asForbidden(IOS_ANSWERED)],
  },
};

/** The React Native runtime start. A live process must not start a new one. */
const JS_START = {
  android: /ReactNativeJS.*Running/,
  ios: /Running "main"/,
};

/**
 * @param {'android' | 'ios'} platform
 * @param {CallAction} action
 * @param {string[]} lines The device log lines of this call, oldest first.
 * @param {string} callSid
 * @returns {BackgroundedOrder}
 */
export function checkBackgroundedOrder(platform, action, lines, callSid) {
  const { failures, positions } = checkMarkerOrder(
    lines,
    callSid,
    BACKGROUNDED_MARKERS[platform][action],
    BACKGROUNDED_FORBIDDEN[platform][action]
  );

  const newRuntimeIndex = lines.findIndex((line) => JS_START[platform].test(line));
  const newRuntime = newRuntimeIndex === -1 ? null : newRuntimeIndex;
  if (newRuntime !== null) {
    failures.push('new JavaScript runtime');
  }

  return { ok: failures.length === 0, failures, positions, newRuntime };
}

/**
 * Whether an iOS syslog line can matter to `checkBackgroundedOrder` or
 * `backgroundedPushEvidence`. The iOS syslog stream keeps only these lines.
 *
 * @param {string} line
 */
export function isIosBackgroundedLine(line) {
  const patterns = [
    ...BACKGROUNDED_MARKERS.ios.answer,
    ...BACKGROUNDED_FORBIDDEN.ios.decline,
  ].map(({ pattern }) => pattern);
  return [...patterns, JS_START.ios, IOS_PUSH_SEEN].some((pattern) => pattern.test(line));
}

/** The `VoiceFirebaseMessagingService.onMessageReceived` debug line. */
const FCM_DATA = /Bundle data:/;

/**
 * What the device log of one call shows about its push.
 *
 * On Android the process is alive, so the debug SDK logs the `Bundle data` of
 * every FCM message before the SDK parses the FCM message. A complete log with
 * no such line for the call means the push did not arrive. The `onCallInvite`
 * line alone is not proof, because a dropped call invite also leaves no
 * `onCallInvite` line. iOS is as for `process-killed-test`: no verified line
 * proves a missing push.
 *
 * @param {'android' | 'ios'} platform
 * @param {string[]} lines
 * @param {{ callSid: string, logReadFailures: number }} options
 * @returns {import('./native-event-order.mjs').PushEvidence}
 */
export function backgroundedPushEvidence(platform, lines, { callSid, logReadFailures }) {
  if (platform === 'ios') {
    return pushEvidence('ios', lines, { callSid, appId: '', logReadFailures });
  }

  const push = marker(ANDROID_MARKERS, 'push');
  if (lines.some((line) => (push.pattern.test(line) || FCM_DATA.test(line)) && line.includes(callSid))) {
    return 'arrived';
  }
  return logReadFailures > 0 ? 'unknown' : 'not-arrived';
}
