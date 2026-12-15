// @ts-check

'use strict';

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * @import { TestOrchestratorSetup } from '../test-suites/setup.mjs'
 */
import { LONG_SAY_LOOP } from './call-placement.mjs';
import { appIdOf, startSuite, waitForNewBootId } from './harness-ui.mjs';
import { checkNativeEventOrder, isIosOrderLine, pushEvidence } from './native-event-order.mjs';
import {
  androidStoppedState,
  answerFromSystemUi,
  drainDeviceLog,
  killViaHome,
  readDeviceLog,
  startIosSyslogStream,
} from './process-killed-steps.mjs';
import { NEW_PROCESS_BEFORE_PUSH, StageError, classifyRunReason } from './run-reason.mjs';
import { safelySettlePromise } from './safely-settle-promise.mjs';

/**
 * The orchestrator side of `process-killed-test`: the handler for its
 * `kill-and-answer-incoming-call` command, and the checks after the suite.
 */

const SUITE_ID = 'process-killed-test';

/** How many device log lines the UiAutomator2 and XCUITest drivers keep. */
const DRIVER_LOG_BUFFER_LINES = 10000;

/** How long the push may take to show the system call UI. */
const CALL_UI_TIMEOUT_MS =
  parseInt(process.env.PROCESS_KILLED_CALL_UI_TIMEOUT_MS || '', 10) || 60000;

/** How long the relaunched harness may take to show a new boot id. */
const RELAUNCH_TIMEOUT_MS = 30000;

/** `queryAppState` for an app that is not running. */
const NOT_RUNNING = 1;

/** How long to wait after the kill before checking for a new iOS process. */
const NEW_PROCESS_SETTLE_MS = 3000;

/**
 * What one run of the suite collected. The handler fills it, and
 * `finishProcessKilledRun` reads it.
 *
 * @typedef {{
 *   startedAt: number,
 *   timing: Record<string, number>,
 *   logLines: string[],
 *   callSid?: string,
 *   pushEvidence?: import('./native-event-order.mjs').PushEvidence,
 *   logReadFailures: number,
 *   stoppedState?: string,
 *   stopSyslogStream?: () => Promise<number>,
 *   error?: unknown,
 * }} ProcessKilledRun
 */

/** @returns {ProcessKilledRun} */
export function createProcessKilledRun() {
  return { startedAt: Date.now(), timing: {}, logLines: [], logReadFailures: 0 };
}

/**
 * @template T
 * @param {{ timing: Record<string, number> }} run
 * @param {string} name
 * @param {() => Promise<T>} step
 * @returns {Promise<T>}
 */
export async function timed(run, name, step) {
  const started = Date.now();
  try {
    return await step();
  } finally {
    run.timing[name] = Date.now() - started;
  }
}

/**
 * Rethrows an error from `step` as a `StageError` for `stage`, unless it is one
 * already.
 *
 * @template T
 * @param {import('./run-reason.mjs').Stage} stage
 * @param {() => Promise<T>} step
 * @returns {Promise<T>}
 */
export async function inStage(stage, step) {
  try {
    return await step();
  } catch (error) {
    if (error instanceof StageError) {
      throw error;
    }
    throw new StageError(stage, error instanceof Error ? error.message : String(error));
  }
}

/**
 * @param {TestOrchestratorSetup['driver']} driver
 * @param {{ logLines: string[], logReadFailures: number, stopSyslogStream?: unknown }} run
 * @param {string} [suiteId] Names the suite in the console line.
 */
export async function collectDeviceLog(driver, run, suiteId = SUITE_ID) {
  if (run.stopSyslogStream) {
    return;
  }
  const result = await safelySettlePromise(readDeviceLog(driver));
  // A failed read and a read that filled the driver buffer, which may have
  // dropped older lines, are both counted. A missing log line is then never
  // read as a missing push.
  if (result.status === 'rejected') {
    run.logReadFailures += 1;
    console.log(`${suiteId}: could not read the device log: ${String(result.error)}`);
    return;
  }
  run.logLines.push(...result.value);
  if (result.value.length >= DRIVER_LOG_BUFFER_LINES) {
    run.logReadFailures += 1;
    console.log(`${suiteId}: the device log read filled the driver buffer, so older lines may be missing`);
  }
}

/**
 * Kill the harness, place an incoming call, answer it from the system UI, and
 * resume the suite in the relaunched harness.
 *
 * @param {TestOrchestratorSetup} setup
 * @param {ProcessKilledRun} run
 * @param {number} sequence The sequence number of the command.
 */
export async function killAndAnswerIncomingCall(setup, run, sequence) {
  const { callPlacement, driver, testElements } = setup;
  const platform = driver.isIOS ? 'ios' : 'android';

  try {
    if (!('placeIncomingCall' in callPlacement)) {
      throw new StageError('place-call', `${SUITE_ID} asked for a call, but ${callPlacement.reason}`);
    }

    const appId = appIdOf(driver);
    const oldBootId = (await testElements.text.bootId.getText()).trim();

    // Before the home press, so the log holds the kill line.
    if (platform === 'ios') {
      const started = await safelySettlePromise(
        startIosSyslogStream(driver, (line) => {
          if (isIosOrderLine(line)) {
            run.logLines.push(line);
          }
        })
      );
      if (started.status === 'resolved') {
        run.stopSyslogStream = started.value;
      } else {
        console.log(`${SUITE_ID}: reading the syslog instead of streaming it: ${String(started.error)}`);
      }
    }
    if (!run.stopSyslogStream) {
      await drainDeviceLog(driver);
    }

    await timed(run, 'kill', () => killViaHome(driver));
    // Read after each stage, because the driver keeps only the last 10000 log
    // lines, and a later read would no longer hold the earlier markers.
    await collectDeviceLog(driver, run);

    if (platform === 'android') {
      run.stoppedState = await androidStoppedState(driver);
    } else {
      // iOS can start a new background process by itself after the kill. A
      // push to that process is not a cold start. In an observed run, that
      // process appeared within 2 s of the kill.
      await driver.pause(NEW_PROCESS_SETTLE_MS);
      const state = Number(await driver.queryAppState(appId));
      if (state !== NOT_RUNNING) {
        throw new StageError('kill', `${NEW_PROCESS_BEFORE_PUSH} (state ${state})`);
      }
    }

    run.callSid = await timed(run, 'placeCall', () =>
      inStage('place-call', () => callPlacement.placeIncomingCall({ sayLoop: LONG_SAY_LOOP }))
    );
    console.log(`${SUITE_ID}: placed incoming call ${run.callSid}`);

    try {
      await timed(run, 'callUi', () => answerFromSystemUi(driver, CALL_UI_TIMEOUT_MS));
    } catch (error) {
      await collectDeviceLog(driver, run);
      run.pushEvidence = pushEvidence(platform, run.logLines, {
        callSid: run.callSid,
        appId,
        logReadFailures: run.logReadFailures,
      });
      throw error;
    }
    await collectDeviceLog(driver, run);

    await timed(run, 'relaunch', () =>
      inStage('relaunch', async () => {
        // Android answers through the trampoline, which starts the harness
        // activity. CallKit does not bring the app forward.
        await driver.activateApp(appId);
        await waitForNewBootId(driver, testElements, oldBootId, RELAUNCH_TIMEOUT_MS);
      })
    );
    await collectDeviceLog(driver, run);

    await timed(run, 'resume', () =>
      inStage('resume', () => startSuite(setup, `${SUITE_ID}:resume:${sequence}:${run.callSid}`))
    );
  } catch (error) {
    run.error = error;
    throw error;
  }
}

/**
 * Check the run after the suite: read the device log, check the native event
 * order, classify the run, and end the far end of a failed run.
 *
 * @param {TestOrchestratorSetup} setup
 * @param {ProcessKilledRun} run
 * @param {{ harnessStatus: string, harnessDetail: string, resultsDir?: string }} options
 */
export async function finishProcessKilledRun(setup, run, { harnessStatus, harnessDetail, resultsDir }) {
  const { callPlacement, driver } = setup;
  const platform = driver.isIOS ? 'ios' : 'android';

  await collectDeviceLog(driver, run);
  if (run.stopSyslogStream) {
    const stopped = await safelySettlePromise(run.stopSyslogStream());
    console.log(
      stopped.status === 'resolved'
        ? `${SUITE_ID}: the syslog stream carried ${stopped.value} lines`
        : `${SUITE_ID}: could not stop the syslog stream: ${String(stopped.error)}`
    );
  }
  run.timing.total = Date.now() - run.startedAt;

  const order = run.callSid
    ? checkNativeEventOrder(platform, run.logLines, run.callSid)
    : undefined;

  const reason = classifyRunReason({
    error: run.error,
    harnessStatus,
    harnessDetail,
    order,
    pushEvidence: run.pushEvidence,
    stoppedState: run.stoppedState,
  });

  // A passing run already hung up through runtime 2. A failed run may have
  // left the far end ringing or connected.
  /** @type {string | undefined} */
  let endCall;
  if (reason !== null && run.callSid && 'endCall' in callPlacement) {
    const ended = await safelySettlePromise(callPlacement.endCall(run.callSid));
    endCall = ended.status === 'resolved' ? 'ended' : `failed: ${String(ended.error)}`;
    console.log(`${SUITE_ID}: end call ${run.callSid}: ${endCall}`);
  }

  /** @type {string | undefined} */
  let logFile;
  if (resultsDir) {
    logFile = join(resultsDir, `${SUITE_ID}-${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
    const written = await safelySettlePromise(
      Promise.resolve().then(() => writeFileSync(logFile ?? '', `${run.logLines.join('\n')}\n`))
    );
    if (written.status === 'rejected') {
      console.log(`::error::could not write ${logFile}: ${String(written.error)}`);
      logFile = undefined;
    }
  }

  return {
    reason,
    callSid: run.callSid ?? null,
    stoppedState: run.stoppedState ?? null,
    pushEvidence: run.pushEvidence ?? null,
    logReadFailures: run.logReadFailures,
    timing: run.timing,
    nativeOrder: order ?? null,
    endCall: endCall ?? null,
    deviceLog: logFile ?? null,
  };
}
