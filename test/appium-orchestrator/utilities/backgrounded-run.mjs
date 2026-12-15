// @ts-check

'use strict';

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * @import { TestOrchestratorSetup } from '../test-suites/setup.mjs'
 * @import { CallAction } from './backgrounded-event-order.mjs'
 */
import { LONG_SAY_LOOP } from './call-placement.mjs';
import {
  backgroundedPushEvidence,
  checkBackgroundedOrder,
  isIosBackgroundedLine,
} from './backgrounded-event-order.mjs';
import { backgroundApp, foregroundApp, readBootId } from './backgrounded-steps.mjs';
import { collectDeviceLog, inStage, timed } from './process-killed-run.mjs';
import {
  answerFromSystemUi,
  declineFromSystemUi,
  drainDeviceLog,
  startIosSyslogStream,
} from './process-killed-steps.mjs';
import { StageError, classifyRunReason } from './run-reason.mjs';
import { safelySettlePromise } from './safely-settle-promise.mjs';

/**
 * The orchestrator side of `backgrounded-call-test`: the handler for its
 * `background-and-answer-incoming-call` and
 * `background-and-decline-incoming-call` commands, and the checks after the
 * suite.
 */

const SUITE_ID = 'backgrounded-call-test';

/** How long the push may take to show the system call UI. */
const CALL_UI_TIMEOUT_MS =
  parseInt(process.env.BACKGROUNDED_CALL_UI_TIMEOUT_MS || '', 10) || 60000;

/**
 * One incoming call of a run. `logFrom` is the index in the run's log where
 * the lines of this call start.
 *
 * @typedef {{
 *   action: CallAction,
 *   logFrom: number,
 *   callSid?: string,
 *   pushEvidence?: import('./native-event-order.mjs').PushEvidence,
 *   backgroundStates?: number[],
 * }} BackgroundedCall
 */

/**
 * What one run of the suite collected. The handler fills it, and
 * `finishBackgroundedRun` reads it.
 *
 * @typedef {{
 *   startedAt: number,
 *   timing: Record<string, number>,
 *   logLines: string[],
 *   logReadFailures: number,
 *   calls: BackgroundedCall[],
 *   stopSyslogStream?: () => Promise<number>,
 *   error?: unknown,
 * }} BackgroundedRun
 */

/** @returns {BackgroundedRun} */
export function createBackgroundedRun() {
  return { startedAt: Date.now(), timing: {}, logLines: [], logReadFailures: 0, calls: [] };
}

/**
 * Starts the iOS syslog stream for the run, once. A failed start falls back to
 * reading the syslog after each stage.
 *
 * @param {TestOrchestratorSetup['driver']} driver
 * @param {BackgroundedRun} run
 */
async function startLogForRun(driver, run) {
  if (!driver.isIOS) {
    return;
  }
  const started = await safelySettlePromise(
    startIosSyslogStream(driver, (line) => {
      if (isIosBackgroundedLine(line)) {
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

/**
 * Send the harness to the background, place an incoming call, answer or
 * decline it from the system UI, and bring the same harness process back.
 *
 * @param {TestOrchestratorSetup} setup
 * @param {BackgroundedRun} run
 * @param {CallAction} action
 */
export async function backgroundAndHandleIncomingCall(setup, run, action) {
  const { callPlacement, driver, testElements } = setup;
  const platform = driver.isIOS ? 'ios' : 'android';

  try {
    if (!('placeIncomingCall' in callPlacement)) {
      throw new StageError('place-call', `${SUITE_ID} asked for a call, but ${callPlacement.reason}`);
    }

    const bootId = await readBootId(testElements, 'background');

    if (run.calls.length === 0) {
      await startLogForRun(driver, run);
      if (!run.stopSyslogStream) {
        await drainDeviceLog(driver);
      }
    } else {
      // Keeps the late lines of the previous call, such as its connect, in
      // the slice of the previous call.
      await collectDeviceLog(driver, run, SUITE_ID);
    }

    /** @type {BackgroundedCall} */
    const call = { action, logFrom: run.logLines.length };
    run.calls.push(call);

    const background = await timed(run, `${action}.background`, () =>
      inStage('background', () => backgroundApp(driver))
    );
    call.backgroundStates = background.states;
    console.log(`${SUITE_ID}: ${action}: background states ${background.states.join(',')}`);
    // Read after each stage, because the driver keeps only the last 10000 log
    // lines.
    await collectDeviceLog(driver, run, SUITE_ID);

    const callSid = await timed(run, `${action}.placeCall`, () =>
      inStage('place-call', () => callPlacement.placeIncomingCall({ sayLoop: LONG_SAY_LOOP }))
    );
    call.callSid = callSid;
    console.log(`${SUITE_ID}: ${action}: placed incoming call ${callSid}`);

    const tap = action === 'answer' ? answerFromSystemUi : declineFromSystemUi;
    try {
      await timed(run, `${action}.callUi`, () => tap(driver, CALL_UI_TIMEOUT_MS));
    } catch (error) {
      await collectDeviceLog(driver, run, SUITE_ID);
      call.pushEvidence = backgroundedPushEvidence(platform, run.logLines.slice(call.logFrom), {
        callSid,
        logReadFailures: run.logReadFailures,
      });
      throw error;
    }
    await collectDeviceLog(driver, run, SUITE_ID);

    await timed(run, `${action}.foreground`, () =>
      inStage('foreground', () => foregroundApp(driver, testElements, bootId))
    );
    await collectDeviceLog(driver, run, SUITE_ID);
  } catch (error) {
    run.error = error;
    throw error;
  }
}

/**
 * Check the run after the suite: read the device log, check the native event
 * order of each call, classify the run, and end the far end of a failed run.
 *
 * @param {TestOrchestratorSetup} setup
 * @param {BackgroundedRun} run
 * @param {{ harnessStatus: string, harnessDetail: string, resultsDir?: string }} options
 */
export async function finishBackgroundedRun(setup, run, { harnessStatus, harnessDetail, resultsDir }) {
  const { callPlacement, driver } = setup;
  const platform = driver.isIOS ? 'ios' : 'android';

  await collectDeviceLog(driver, run, SUITE_ID);
  if (run.stopSyslogStream) {
    const stopped = await safelySettlePromise(run.stopSyslogStream());
    console.log(
      stopped.status === 'resolved'
        ? `${SUITE_ID}: the syslog stream carried ${stopped.value} lines`
        : `${SUITE_ID}: could not stop the syslog stream: ${String(stopped.error)}`
    );
  }
  run.timing.total = Date.now() - run.startedAt;

  const nativeOrder = run.calls.flatMap((call, i) => {
    if (!call.callSid) {
      return [];
    }
    const lines = run.logLines.slice(call.logFrom, run.calls[i + 1]?.logFrom);
    return [
      {
        action: call.action,
        callSid: call.callSid,
        ...checkBackgroundedOrder(platform, call.action, lines, call.callSid),
      },
    ];
  });

  const reason = classifyRunReason({
    error: run.error,
    harnessStatus,
    harnessDetail,
    order: nativeOrder.length > 0 ? nativeOrder : undefined,
    pushEvidence: run.calls.find((call) => call.pushEvidence)?.pushEvidence,
  });

  // A passing run already ended both calls from the harness. A failed run may
  // have left a far end ringing or connected.
  /** @type {Record<string, string>} */
  const endCall = {};
  if (reason !== null && 'endCall' in callPlacement) {
    for (const { callSid } of run.calls) {
      if (!callSid) {
        continue;
      }
      const ended = await safelySettlePromise(callPlacement.endCall(callSid));
      endCall[callSid] = ended.status === 'resolved' ? 'ended' : `failed: ${String(ended.error)}`;
      console.log(`${SUITE_ID}: end call ${callSid}: ${endCall[callSid]}`);
    }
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
    calls: run.calls.map(({ action, callSid, pushEvidence, backgroundStates }) => ({
      action,
      callSid: callSid ?? null,
      pushEvidence: pushEvidence ?? null,
      backgroundStates: backgroundStates ?? null,
    })),
    logReadFailures: run.logReadFailures,
    timing: run.timing,
    nativeOrder,
    endCall,
    deviceLog: logFile ?? null,
  };
}
