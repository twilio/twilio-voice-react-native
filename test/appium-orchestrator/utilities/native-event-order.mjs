// @ts-check

'use strict';

/**
 * Checks the order of the native SDK log lines for one `process-killed-test`
 * run. The JavaScript layer cannot see these events, because the SDK drops
 * every event that is emitted before JavaScript subscribes.
 *
 * The patterns match lines seen in observed runs on an Android emulator and on
 * an iPhone.
 */

/**
 * @typedef {{
 *   name: string,
 *   pattern: RegExp,
 *   carriesCallSid: boolean,
 *   once?: boolean,
 * }} Marker
 * @typedef {{ name: string, pattern: RegExp }} Forbidden
 * @typedef {{
 *   ok: boolean,
 *   failures: string[],
 *   positions: Record<string, number | null>,
 *   jsStart: number | null,
 * }} NativeEventOrder
 */

/**
 * Android markers in the order they must appear. Most of these are
 * `logger.debug` lines, which the SDK prints only in a debug build of the
 * library.
 *
 * @type {Marker[]}
 */
export const ANDROID_MARKERS = [
  { name: 'kill', pattern: /KillOwnProcess.*killing pid/, carriesCallSid: false },
  { name: 'push', pattern: /onCallInvite/, carriesCallSid: true },
  { name: 'incomingNotification', pattern: /incomingCall: /, carriesCallSid: false },
  { name: 'trampoline', pattern: /NotificationTrampoline.*onCreate\(\)/, carriesCallSid: false },
  { name: 'nativeAccept', pattern: /acceptCall: /, carriesCallSid: false, once: true },
  { name: 'connected', pattern: /CallListenerProxy.*onConnected/, carriesCallSid: false },
];

/** @type {Forbidden[]} */
export const ANDROID_FORBIDDEN = [{ name: 'connectFailure', pattern: /connectFailure/i }];

/**
 * The React Native runtime start. On Android it must come after the incoming
 * call notification, because a push on a cold start must not need JavaScript.
 */
const ANDROID_JS_START = /ReactNativeJS.*Running/;

/** @type {Marker[]} */
export const IOS_MARKERS = [
  { name: 'kill', pattern: /KillOwnProcess: killing pid/, carriesCallSid: false },
  { name: 'reported', pattern: /Incoming call successfully reported\./, carriesCallSid: false },
  // The SDK logs no public line when the answer succeeds. CallKit activates
  // the audio session only after the app fulfills the answer action.
  {
    name: 'answered',
    pattern: /\(CallKit\).*Notifying delegate that audio session activation state changed to: 1/,
    carriesCallSid: false,
  },
];

/** @type {Forbidden[]} */
export const IOS_FORBIDDEN = [
  { name: 'reportFailed', pattern: /Failed to report incoming call/ },
  { name: 'answerFailed', pattern: /performAnswerVoiceCallWithUUID failed/ },
];

/**
 * Recorded on iOS and not asserted, because iOS may start the React Native
 * runtime when PushKit launches the app in the background.
 */
const IOS_JS_START = /Running "main"/;

/**
 * Checks that each marker appears after the marker before it, that a `once`
 * marker appears once, and that no forbidden line appears.
 *
 * @param {string[]} lines The device log lines after the drain, oldest first.
 * @param {string} callSid The call that this run placed. A marker that carries
 * a call SID only matches a line for this call.
 * @param {Marker[]} markers
 * @param {Forbidden[]} forbidden
 * @returns {Omit<NativeEventOrder, 'jsStart'>}
 */
export function checkMarkerOrder(lines, callSid, markers, forbidden) {
  /** @type {string[]} */
  const failures = [];
  /** @type {Record<string, number | null>} */
  const positions = {};

  /** @param {Marker} marker @param {string} line */
  const matches = (marker, line) =>
    marker.pattern.test(line) && (!marker.carriesCallSid || line.includes(callSid));

  // The position that the next marker must come after, and the marker there.
  let after = -1;
  /** @type {string | null} */
  let previous = null;

  for (const marker of markers) {
    const inOrder = lines.findIndex((line, i) => i > after && matches(marker, line));
    if (inOrder !== -1) {
      positions[marker.name] = inOrder;
      after = inOrder;
      previous = marker.name;
    } else {
      const anywhere = lines.findIndex((line) => matches(marker, line));
      positions[marker.name] = anywhere === -1 ? null : anywhere;
      failures.push(
        anywhere === -1
          ? `missing ${marker.name}`
          : `${marker.name} came before ${previous ?? 'the start of the log'}`
      );
    }

    if (marker.once && lines.filter((line) => matches(marker, line)).length > 1) {
      failures.push(`more than one ${marker.name}`);
    }
  }

  for (const { name, pattern } of forbidden) {
    const line = lines.find((l) => pattern.test(l));
    if (line !== undefined) {
      failures.push(`forbidden ${name}: ${line.trim()}`);
    }
  }

  return { ok: failures.length === 0, failures, positions };
}

/**
 * @param {'android' | 'ios'} platform
 * @param {string[]} lines The device log lines after the drain, oldest first.
 * @param {string} callSid The call that this run placed.
 * @returns {NativeEventOrder}
 */
export function checkNativeEventOrder(platform, lines, callSid) {
  const { failures, positions } = checkMarkerOrder(
    lines,
    callSid,
    platform === 'android' ? ANDROID_MARKERS : IOS_MARKERS,
    platform === 'android' ? ANDROID_FORBIDDEN : IOS_FORBIDDEN
  );

  const killAt = positions.kill ?? -1;
  const jsStartPattern = platform === 'android' ? ANDROID_JS_START : IOS_JS_START;
  const jsStartIndex = lines.findIndex((line, i) => i > killAt && jsStartPattern.test(line));
  const jsStart = jsStartIndex === -1 ? null : jsStartIndex;

  const notifiedAt = positions.incomingNotification;
  if (platform === 'android' && jsStart !== null && notifiedAt != null && jsStart < notifiedAt) {
    failures.push('JavaScript started before incomingNotification');
  }

  return { ok: failures.length === 0, failures, positions, jsStart };
}

/**
 * Evidence on iOS that the VoIP push reached the device. The SDK logs no line
 * for the PushKit callback itself, so this takes the CallKit report, a failed
 * CallKit report, or the system push daemon's receipt for a VoIP topic. A
 * failed report means the push arrived and the SDK failed, so the run is a
 * suite failure. Observed runs show the CallKit report. The push daemon line is
 * not yet seen in a run.
 */
export const IOS_PUSH_SEEN =
  /Incoming call successfully reported\.|Failed to report incoming call|Received message for enabled topic '[^']*\.voip'/;

/**
 * Whether an iOS syslog line can matter to `checkNativeEventOrder` or
 * `pushEvidence`. The iOS syslog stream keeps only these lines, because the
 * whole stream is too large to hold for a run.
 *
 * @param {string} line
 */
export function isIosOrderLine(line) {
  const patterns = [...IOS_MARKERS, ...IOS_FORBIDDEN].map(({ pattern }) => pattern);
  return [...patterns, IOS_JS_START, IOS_PUSH_SEEN].some((pattern) => pattern.test(line));
}

/**
 * What the device log shows about the push for one run.
 *
 * - `arrived`: the log shows the push reached the device.
 * - `not-arrived`: a complete log shows the push never reached the device.
 * - `unknown`: neither. A missing push line alone is not proof of a missing
 *   push, because a crash or a dropped invite in the push path also leaves no
 *   push line.
 *
 * @typedef {'arrived' | 'not-arrived' | 'unknown'} PushEvidence
 */

/**
 * Tells a push that never came (an environment failure) from a push that
 * showed no call UI (a suite failure).
 *
 * On Android, `ActivityManager` logs every process start. A start by the FCM
 * receiver after the kill means the push arrived. A complete log with no start
 * of the app after the kill means the push did not arrive. On iOS no verified
 * line proves a missing push, so iOS never returns `not-arrived`.
 *
 * @param {'android' | 'ios'} platform
 * @param {string[]} lines
 * @param {{ callSid: string, appId: string, logReadFailures: number }} options
 * @returns {PushEvidence}
 */
export function pushEvidence(platform, lines, { callSid, appId, logReadFailures }) {
  if (platform === 'ios') {
    return lines.some((line) => IOS_PUSH_SEEN.test(line)) ? 'arrived' : 'unknown';
  }

  const push = ANDROID_MARKERS.find((marker) => marker.name === 'push');
  if (lines.some((line) => push?.pattern.test(line) && line.includes(callSid))) {
    return 'arrived';
  }

  const kill = ANDROID_MARKERS.find((marker) => marker.name === 'kill');
  const killIndex = lines.findIndex((line) => kill?.pattern.test(line));
  if (killIndex === -1) {
    return 'unknown';
  }
  const appStarts = lines
    .slice(killIndex + 1)
    .filter((line) => line.includes('ActivityManager: Start proc') && line.includes(`:${appId}/`));
  if (appStarts.some((line) => line.includes('FirebaseInstanceIdReceiver'))) {
    return 'arrived';
  }
  if (logReadFailures > 0 || appStarts.length > 0) {
    return 'unknown';
  }
  return 'not-arrived';
}
