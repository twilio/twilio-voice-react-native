// @ts-check

'use strict';

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/**
 * @import { TestOrchestratorSetup } from '../test-suites/setup.mjs'
 */
import { appIdOf } from './harness-ui.mjs';
import { StageError } from './run-reason.mjs';

/**
 * The host steps of `process-killed-test`, and the system call UI steps that
 * `backgrounded-call-test` shares. Each one is an Appium
 * command where Appium has one, so the steps also work on a device cloud.
 */

/** @typedef {TestOrchestratorSetup['driver']} Driver */

/** How long the app may take to stop running after the home press. */
const NOT_RUNNING_TIMEOUT_MS = 15000;

const POLL_MS = 250;

/** `queryAppState` for an app that is not running. */
const NOT_RUNNING = 1;

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @param {Driver} driver */
const deviceLogType = (driver) => (driver.isIOS ? 'syslog' : 'logcat');

/**
 * Discard the device log collected so far, so the next read covers only what
 * happens after this call. Appium returns only the entries since the last read.
 *
 * @param {Driver} driver
 */
export async function drainDeviceLog(driver) {
  await driver.getLogs(deviceLogType(driver));
}

/**
 * The device log lines since the last read, oldest first.
 *
 * @param {Driver} driver
 * @returns {Promise<string[]>}
 */
export async function readDeviceLog(driver) {
  const entries = /** @type {Array<{ message?: unknown }>} */ (
    await driver.getLogs(deviceLogType(driver))
  );
  return entries.map((entry) => String(entry.message ?? ''));
}

/** How long the iOS syslog stream may take to open. */
const SYSLOG_STREAM_OPEN_TIMEOUT_MS = 10000;

/**
 * Streams the iOS syslog through `mobile: startLogsBroadcast` and passes each
 * line to `onLine`. `getLogs('syslog')` keeps only the last 10000 lines, and an
 * iPhone writes that many lines within a few seconds. So reading the log after
 * each stage still drops the marker lines, but the stream does not.
 *
 * @param {Driver} driver
 * @param {(line: string) => void} onLine
 * @returns {Promise<() => Promise<number>>} Stops the stream and returns how
 * many lines the stream carried.
 */
export async function startIosSyslogStream(driver, onLine) {
  await driver.execute('mobile: startLogsBroadcast');
  // Appium serves websockets at `/ws`, outside the server base path.
  const { protocol, hostname, port } = driver.options;
  const scheme = protocol === 'https' ? 'wss' : 'ws';
  const socket = new WebSocket(
    `${scheme}://${hostname}:${port}/ws/session/${driver.sessionId}/appium/device/syslog`
  );

  let carried = 0;
  socket.addEventListener('message', (event) => {
    carried += 1;
    onLine(String(event.data));
  });

  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', () => reject(new Error('the syslog stream failed to open')), {
      once: true,
    });
    timer = setTimeout(
      () => reject(new Error('the syslog stream did not open in time')),
      SYSLOG_STREAM_OPEN_TIMEOUT_MS
    );
  })
    .catch((error) => {
      socket.close();
      throw error;
    })
    .finally(() => clearTimeout(timer));

  return async () => {
    socket.close();
    await driver.execute('mobile: stopLogsBroadcast');
    return carried;
  };
}

/**
 * Press home, which fires the kill that the harness armed, and wait until the
 * app is not running.
 *
 * @param {Driver} driver
 * @returns {Promise<void>}
 */
export async function killViaHome(driver) {
  const appId = appIdOf(driver);
  const started = Date.now();

  if (driver.isIOS) {
    await driver.execute('mobile: pressButton', { name: 'home' });
  } else {
    await driver.execute('mobile: backgroundApp', { seconds: -1 });
  }

  /** @type {number[]} */
  const states = [];
  while (Date.now() - started < NOT_RUNNING_TIMEOUT_MS) {
    const state = Number(await driver.queryAppState(appId));
    if (states[states.length - 1] !== state) {
      states.push(state);
    }
    if (state === NOT_RUNNING) {
      return;
    }
    await sleep(100);
  }

  throw new StageError(
    'kill',
    `the app was still running ${NOT_RUNNING_TIMEOUT_MS} ms after the home press ` +
      `(states ${states.join(',')})`
  );
}

/**
 * Whether Android marks the package as stopped. A process kill leaves
 * `stopped=false`, and a force-stop sets `stopped=true`. Needs a
 * local `adb`, so a device cloud run reports `skipped`. The `ADB` environment
 * variable overrides the `adb` binary on `PATH`.
 *
 * The serial comes from the Appium session, so `adb` asks the device that the
 * driver controls even when several devices are attached.
 *
 * @param {Driver} driver
 * @returns {Promise<'false' | 'true' | 'skipped'>}
 */
export async function androidStoppedState(driver) {
  const adb = process.env.ADB || 'adb';
  const capabilities = /** @type {Record<string, unknown>} */ (driver.capabilities);
  const serial = capabilities.deviceUDID ?? capabilities.udid;
  const args = [
    ...(typeof serial === 'string' && serial ? ['-s', serial] : []),
    'shell',
    'dumpsys',
    'package',
    appIdOf(driver),
  ];
  try {
    const { stdout } = await promisify(execFile)(adb, args, { timeout: 10000 });
    const match = /\bstopped=(true|false)\b/.exec(stdout);
    return match ? /** @type {'true' | 'false'} */ (match[1]) : 'skipped';
  } catch {
    return 'skipped';
  }
}

const ANDROID_KEYCODE_BACK = 4;

/**
 * The Answer action of the incoming call notification. Some Android versions
 * expose the action label as text and others as the content description.
 */
const ANDROID_ANSWER_SELECTORS = [
  'android=new UiSelector().textMatches("(?i)^(answer|accept)$")',
  'android=new UiSelector().descriptionMatches("(?i)^(answer|accept)$")',
];

/**
 * The CallKit answer buttons, most specific first. `acceptCall` is the
 * hittable button on iOS 18.3, beside a hidden `Accept` button with the same
 * label. iOS 27 shows only `Accept`.
 */
const IOS_ANSWER_SELECTORS = [
  '-ios predicate string:type == "XCUIElementTypeButton" AND name == "acceptCall" AND hittable == 1',
  '-ios predicate string:type == "XCUIElementTypeButton" AND ' +
    '(name == "Accept" OR label == "Answer call") AND hittable == 1',
];

/**
 * The Decline action of the incoming call notification. Android 17 exposes
 * the action label as the content description. Only `Decline` matches, so the
 * tap cannot land on the `Dismiss` action of another notification.
 */
const ANDROID_DECLINE_SELECTORS = [
  'android=new UiSelector().textMatches("(?i)^decline$")',
  'android=new UiSelector().descriptionMatches("(?i)^decline$")',
];

/**
 * The CallKit decline buttons, most specific first. iOS 27 matched only
 * `Decline`.
 */
const IOS_DECLINE_SELECTORS = [
  '-ios predicate string:type == "XCUIElementTypeButton" AND name == "declineCall" AND hittable == 1',
  '-ios predicate string:type == "XCUIElementTypeButton" AND ' +
    '(name == "Decline" OR label == "Decline call") AND hittable == 1',
];

/**
 * In some local iOS 27 runs, the incoming call showed only as a status bar
 * button named "Incoming call, <time>", with no banner and no answer button.
 */
const IOS_CALL_PILL_SELECTOR =
  '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Incoming call"';

/** How long to wait between taps on the iOS status bar call button. */
const CALL_PILL_TAP_INTERVAL_MS = 5000;

/**
 * @param {Driver} driver
 * @param {string[]} selectors
 */
async function findFirst(driver, selectors) {
  for (const selector of selectors) {
    const element = await driver.$(selector);
    if (await element.isExisting()) {
      return element;
    }
  }
  return null;
}

/**
 * Answer the incoming call from the system UI: the notification shade on
 * Android, CallKit on iOS. The wait covers the push delivery.
 *
 * On iOS, `autoAcceptAlerts` in the session capabilities answers the
 * microphone alert that a fresh install shows after the answer.
 *
 * @param {Driver} driver
 * @param {number} timeoutMs
 * @returns {Promise<{ shownMs: number }>}
 */
export async function answerFromSystemUi(driver, timeoutMs) {
  return tapSystemCallUi(
    driver,
    'answer',
    driver.isIOS ? IOS_ANSWER_SELECTORS : ANDROID_ANSWER_SELECTORS,
    timeoutMs
  );
}

/**
 * Decline the incoming call from the system UI: the notification shade on
 * Android, CallKit on iOS. The wait covers the push delivery.
 *
 * The Android decline action opens no activity, so the shade stays open over
 * the app. The back press closes the shade.
 *
 * @param {Driver} driver
 * @param {number} timeoutMs
 * @returns {Promise<{ shownMs: number }>}
 */
export async function declineFromSystemUi(driver, timeoutMs) {
  const result = await tapSystemCallUi(
    driver,
    'decline',
    driver.isIOS ? IOS_DECLINE_SELECTORS : ANDROID_DECLINE_SELECTORS,
    timeoutMs
  );
  if (!driver.isIOS) {
    await driver.pressKeyCode(ANDROID_KEYCODE_BACK);
  }
  return result;
}

/**
 * Wait for the first of `selectors` in the system call UI and tap it.
 *
 * @param {Driver} driver
 * @param {string} buttonName Names the button in the timeout error.
 * @param {string[]} selectors
 * @param {number} timeoutMs
 * @returns {Promise<{ shownMs: number }>}
 */
async function tapSystemCallUi(driver, buttonName, selectors, timeoutMs) {
  const started = Date.now();

  if (!driver.isIOS) {
    await driver.openNotifications();
  }

  let lastPillTap = 0;
  while (Date.now() - started < timeoutMs) {
    try {
      const button = await findFirst(driver, selectors);
      if (button) {
        const shownMs = Date.now() - started;
        await button.click();
        return { shownMs };
      }
      if (driver.isIOS && Date.now() - lastPillTap >= CALL_PILL_TAP_INTERVAL_MS) {
        const pill = await findFirst(driver, [IOS_CALL_PILL_SELECTOR]);
        if (pill) {
          // Tapping the status bar call button is expected to expand the call
          // UI to show the answer and decline buttons.
          lastPillTap = Date.now();
          console.log(`${buttonName} from the system UI: tapped the iOS status bar call button`);
          await pill.click();
        }
      }
    } catch {
      // The source read can fail while the shade or the banner animates.
    }
    await sleep(POLL_MS);
  }

  if (!driver.isIOS) {
    // Close the shade, so the taps of the next suite do not land on it.
    await driver.pressKeyCode(ANDROID_KEYCODE_BACK).catch(() => {});
  }
  throw new StageError('call-ui', `no ${buttonName} button within ${timeoutMs} ms`);
}
