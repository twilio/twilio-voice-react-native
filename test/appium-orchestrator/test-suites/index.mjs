// @ts-check

'use strict';

import { writeFileSync } from 'node:fs';

/**
 * @import { TestOrchestratorSetup } from './setup.mjs'
 * @import { ProcessKilledRun } from '../utilities/process-killed-run.mjs'
 * @import { BackgroundedRun } from '../utilities/backgrounded-run.mjs'
 */
import { getEnv, setupTestOrchestrator } from './setup.mjs';
import {
  backgroundAndHandleIncomingCall,
  createBackgroundedRun,
  finishBackgroundedRun,
} from '../utilities/backgrounded-run.mjs';
import {
  appIdOf,
  hideKeyboardIfPresent,
  parseOrchestratorCommand,
} from '../utilities/harness-ui.mjs';
import {
  createProcessKilledRun,
  finishProcessKilledRun,
  killAndAnswerIncomingCall,
} from '../utilities/process-killed-run.mjs';
import { safelySettlePromise } from '../utilities/safely-settle-promise.mjs';
import { typeVerified } from '../utilities/type-verified.mjs';

/**
 * Suites implemented by the harness app, and whether the orchestrator can drive
 * them unattended.
 *
 * `automated`  runs in a normal unattended pass.
 * `blocked`    cannot run unattended yet, so it only runs when SUITES names it.
 * `manual`     requires a human and is never attempted unless SUITES names it.
 *
 * Every suite here appears in the results. A suite that is not attempted is
 * reported as `Not run`. Why a suite was not run depends on the environment,
 * so the caller explains it rather than this list.
 *
 * `needs` names what the orchestrator must provide while the suite runs. A
 * suite that needs `callPlacement` in a run that cannot place calls is
 * reported as `Blocked` without being started.
 *
 * Keep in step with the `suites` record in the harness app's `src/app/index.tsx`.
 *
 * @type {Array<{ id: string, kind: 'automated' | 'blocked' | 'manual', needs?: Array<'callPlacement'> }>}
 */
const SUITES = [
  { id: 'voice-api-test', kind: 'automated' },
  { id: 'registration-test', kind: 'automated' },
  { id: 'errors-test', kind: 'automated' },
  { id: 'connect-options-test', kind: 'automated' },
  { id: 'outgoing-call-test', kind: 'automated' },
  { id: 'call-controls-test', kind: 'automated' },
  { id: 'call-message-test', kind: 'automated' },
  { id: 'preflight-test', kind: 'automated' },
  { id: 'ice-test', kind: 'automated' },
  { id: 'incoming-call-test-basic-ci', kind: 'automated', needs: ['callPlacement'] },
  { id: 'turbomodule-test', kind: 'automated' },
  { id: 'turbomodule-incoming-test', kind: 'automated', needs: ['callPlacement'] },
  { id: 'process-killed-test', kind: 'automated', needs: ['callPlacement'] },
  { id: 'backgrounded-call-test', kind: 'automated', needs: ['callPlacement'] },
  { id: 'incoming-ice-test', kind: 'blocked' },
  { id: 'quality-warnings-test', kind: 'blocked' },
  { id: 'incoming-call-test-manual', kind: 'manual' },
];

/**
 * Per-suite ceiling.
 *
 * Generous because the call suites place several real calls, each with ring,
 * connect, exercise and disconnect. At 180 seconds outgoing-call-test and
 * ice-test were cut off mid-suite and reported as timeouts, which reads like a
 * product hang rather than a harness limit.
 */
const SUITE_TIMEOUT_MS = parseInt(process.env.SUITE_TIMEOUT_MS || '', 10) || 600000;

/**
 * Restart the app so the JavaScript runtime is clean.
 *
 * The harness refuses to start a second suite in the same runtime: `performTest`
 * returns early unless status is `not-started`. Terminating force-stops the
 * process, so activating again gives a fresh runtime and a clean status.
 *
 * @param {TestOrchestratorSetup['driver']} driver
 */
async function restartApp(driver) {
  // A missing identifier fails every suite in the run, because `restartApp`
  // runs before each one.
  const appId = appIdOf(driver);

  await driver.terminateApp(appId);
  await driver.activateApp(appId);
}

/**
 * Act on the commands of a suite that needs call placement.
 *
 * `kill-and-answer-incoming-call` is only for `process-killed-test`, and the
 * `background-and-...` commands are only for `backgrounded-call-test`. Each of
 * those suites passes the run that collects its results.
 *
 * @param {string} suiteId
 * @param {TestOrchestratorSetup} setup
 * @param {{ processKilledRun?: ProcessKilledRun, backgroundedRun?: BackgroundedRun }} runs
 * @returns {(command: string, sequence: number) => Promise<void>}
 */
const callPlacementCommandHandler = (suiteId, setup, { processKilledRun, backgroundedRun }) => async (command, sequence) => {
  if (command === 'kill-and-answer-incoming-call' && processKilledRun) {
    await killAndAnswerIncomingCall(setup, processKilledRun, sequence);
    return;
  }

  if (command === 'background-and-answer-incoming-call' && backgroundedRun) {
    await backgroundAndHandleIncomingCall(setup, backgroundedRun, 'answer');
    return;
  }

  if (command === 'background-and-decline-incoming-call' && backgroundedRun) {
    await backgroundAndHandleIncomingCall(setup, backgroundedRun, 'decline');
    return;
  }

  if (command !== 'place-incoming-call') {
    throw new Error(`${suiteId} sent an unknown orchestrator command "${command}"`);
  }

  const { callPlacement } = setup;
  if (!('placeIncomingCall' in callPlacement)) {
    throw new Error(`${suiteId} asked for a call, but ${callPlacement.reason}`);
  }

  const callSid = await callPlacement.placeIncomingCall();
  console.log(`${suiteId}: placed incoming call ${callSid}`);
};

/**
 * Drive one suite to completion.
 *
 * @param {TestOrchestratorSetup['accessToken']} accessToken
 * @param {TestOrchestratorSetup['driver']} driver
 * @param {TestOrchestratorSetup['testElements']} testElements
 * @param {string} suiteId
 * @param {((command: string, sequence: number) => Promise<void>) | undefined} onCommand Acts on
 * the suite's orchestrator commands. Omit for a suite that sends none, so its
 * run reads no extra element.
 */
async function runSuite(accessToken, driver, testElements, suiteId, onCommand) {
  await testElements.textInput.token.waitForExist({ timeout: 30000, interval: 1000 });
  await typeVerified(driver, testElements.textInput.token, accessToken, { secure: true });

  /**
   * Dismiss the keyboard between fields.
   *
   * On iOS the software keyboard covers the lower half of the screen, and the
   * suite-id field ended up behind it: the token was typed, the suite id was
   * silently not, and the app then sat at `not-started` because `performTest`
   * had no suite to run. It reads as the app ignoring the start button.
   * Harmless on Android, where the field stays reachable.
   */
  await hideKeyboardIfPresent(driver);

  await testElements.textInput.testSuiteId.waitForExist({ timeout: 10000, interval: 500 });
  await typeVerified(driver, testElements.textInput.testSuiteId, suiteId);

  await hideKeyboardIfPresent(driver);

  await testElements.button.startTestSuite.waitForExist();
  await testElements.button.startTestSuite.click();

  const TERMINAL = ['success', 'failure', 'blocked'];

  // Guard against a suite that fails so fast it never reports in-progress.
  await driver.waitUntil(
    async () => {
      const status = await testElements.text.testSuiteStatus.getText();
      return status === 'in-progress' || TERMINAL.includes(status);
    },
    { timeout: 15000, interval: 500, timeoutMsg: `${suiteId} never left not-started` }
  );

  // The harness numbers its commands from 1 in every runtime, and the app is
  // restarted before each suite.
  let lastSequence = 0;

  // A failed command ends the wait at once rather than being retried by
  // `waitUntil` until the suite timeout, and is thrown once the wait ends. A
  // failed read of the element is not a failed command, so `waitUntil` retries
  // the read on the next poll.
  /** @type {unknown} */
  let commandError;

  await driver.waitUntil(
    async () => {
      if (TERMINAL.includes(await testElements.text.testSuiteStatus.getText())) {
        return true;
      }

      if (!onCommand) {
        return false;
      }

      const commandText = await testElements.text.orchestratorCommand.getText();

      try {
        const parsed = parseOrchestratorCommand(commandText);
        if (parsed && parsed.sequence > lastSequence) {
          lastSequence = parsed.sequence;
          await onCommand(parsed.command, parsed.sequence);
        }
      } catch (error) {
        commandError = error;
        return true;
      }

      return false;
    },
    { timeout: SUITE_TIMEOUT_MS, interval: 2000, timeoutMsg: `${suiteId} timed out` }
  );

  if (commandError) {
    throw commandError;
  }

  const finalStatus = await testElements.text.testSuiteStatus.getText();
  if (finalStatus === 'failure') {
    throw new Error(`${suiteId} reported failure: ${await failingSteps(testElements)}`);
  }
  return finalStatus;
}

/**
 * Summarise why a suite failed, from the log the harness renders on screen.
 *
 * Without this a failure is reported as the bare word "failure", which says
 * nothing about which step broke. Only the failing entries are kept, because
 * a passing suite's log runs to thousands of characters.
 *
 * @param {TestOrchestratorSetup['testElements']} testElements
 * @returns {Promise<string>}
 */
async function failingSteps(testElements) {
  try {
    const raw = await testElements.text.testSuiteOutput.getText();
    const entries = JSON.parse(raw);
    if (!Array.isArray(entries)) {
      return 'log was not an array';
    }

    const failures = entries
      .map((entry) => {
        try {
          return JSON.parse(entry?.body ?? '');
        } catch {
          return entry?.body;
        }
      })
      .filter((body) => body && (body.outcome === 'failed' || body.error || body.message))
      .filter((body) => body.outcome !== 'passed')
      .map((body) =>
        typeof body === 'string' ? body : JSON.stringify(body)
      );

    if (failures.length === 0) {
      return 'no failing entry in the on-screen log';
    }
    // Truncated to keep the report readable. The full on-screen log is in the
    // Sauce session's command log, as the response to the getText call above.
    return failures.slice(-3).join(' | ').slice(0, 600);
  } catch (error) {
    return `could not read the on-screen log: ${String(error)}`;
  }
}

/**
 * The result of a suite whose run the orchestrator checks after the suite,
 * such as `process-killed-test`. The run fails when the native event order
 * check fails, even if the harness reported success.
 *
 * @template {{ reason: string | null }} C
 * @param {string} id
 * @param {TestOrchestratorSetup} setup
 * @param {import('../utilities/safely-settle-promise.mjs').PromiseResult<string, any>} outcome
 * @param {number} seconds
 * @param {(options: { harnessStatus: string, harnessDetail: string, resultsDir?: string }) => Promise<C>} finish
 * @param {(checked: C) => string[]} orderFailures
 */
async function checkedRunResult(id, setup, outcome, seconds, finish, orderFailures) {
  const { testElements } = setup;
  const status = await safelySettlePromise(testElements.text.testSuiteStatus.getText());
  const output = await safelySettlePromise(testElements.text.testSuiteOutput.getText());

  const checked = await finish({
    harnessStatus: status.status === 'resolved' ? status.value : 'unknown',
    harnessDetail: output.status === 'resolved' ? output.value : '',
    resultsDir: process.env.RESULTS_DIR,
  });

  if (checked.reason === null) {
    return { id, status: 'Pass', seconds, ...checked };
  }
  if (outcome.status === 'resolved' && outcome.value === 'blocked') {
    return { id, status: 'Blocked', detail: checked.reason, seconds, ...checked };
  }

  const detail =
    outcome.status === 'rejected'
      ? String(outcome.error?.message || outcome.error)
      : checked.reason === 'order'
        ? `native event order: ${orderFailures(checked).join('; ')}`
        : checked.reason;
  return { id, status: 'Fail', detail, seconds, ...checked };
}

/**
 * @param {Array<{ id: string, status: string, detail?: string, seconds?: number }>} results
 * @param {{ platform: string, avd?: string }} context
 */
const report = (results, context) => {
  const width = Math.max(...results.map((r) => r.id.length), 10);
  console.log('');
  console.log(`platform: ${context.platform}${context.avd ? `  avd: ${context.avd}` : ''}`);
  console.log('');
  for (const r of results) {
    const seconds = r.seconds === undefined ? '' : `${r.seconds}s`;
    console.log(
      `  ${r.id.padEnd(width)}  ${r.status.padEnd(8)} ${seconds.padStart(5)}  ${r.detail || ''}`
    );
  }

  const counts = results.reduce((acc, r) => {
    acc[r.status] = (acc[r.status] || 0) + 1;
    return acc;
  }, /** @type {Record<string, number>} */ ({}));

  console.log('');
  console.log(
    Object.entries(counts)
      .map(([k, v]) => `${k}: ${v}`)
      .join('  ')
  );

  return results.some((r) => r.status === 'Fail') ? 1 : 0;
};

const main = async () => {
  // Read before setup so a bad PLATFORM or SUITES does not spend a device
  // session.
  let env;
  try {
    env = getEnv();
  } catch (error) {
    console.log(`::error::${String(error?.message || error)}`);
    return 1;
  }

  const requested = env.SUITES
    ? env.SUITES.split(',').map((s) => s.trim()).filter(Boolean)
    : null;

  // A typo would otherwise leave a requested suite silently unrun.
  const unknown = (requested ?? []).filter((id) => !SUITES.some((s) => s.id === id));
  if (unknown.length > 0) {
    console.log(`::error::SUITES names unknown suites: ${unknown.join(', ')}`);
    return 1;
  }

  const setupResult = await safelySettlePromise(setupTestOrchestrator(env));
  if (setupResult.status === 'rejected') {
    console.log(`::error::setup failed: ${String(setupResult.error?.message || setupResult.error)}`);
    console.log(setupResult.error);
    return 1;
  }

  const setup = setupResult.value;
  const { accessToken, callPlacement, driver, testElements } = setup;

  /** @type {Array<{ id: string, status: string, detail?: string, seconds?: number, [key: string]: unknown }>} */
  const results = [];

  for (const suite of SUITES) {
    const attempted = requested
      ? requested.includes(suite.id)
      : suite.kind === 'automated';

    if (!attempted) {
      results.push({ id: suite.id, status: 'Not run' });
      continue;
    }

    const needsCallPlacement = suite.needs?.includes('callPlacement') ?? false;

    if (needsCallPlacement && 'reason' in callPlacement) {
      results.push({ id: suite.id, status: 'Blocked', detail: callPlacement.reason });
      continue;
    }

    const processKilledRun =
      suite.id === 'process-killed-test' ? createProcessKilledRun() : undefined;
    const backgroundedRun =
      suite.id === 'backgrounded-call-test' ? createBackgroundedRun() : undefined;

    const started = Date.now();
    const restart = await safelySettlePromise(restartApp(driver));
    if (restart.status === 'rejected') {
      results.push({ id: suite.id, status: 'Fail', detail: `restart: ${restart.error}` });
      continue;
    }

    const outcome = await safelySettlePromise(
      runSuite(
        accessToken,
        driver,
        testElements,
        suite.id,
        needsCallPlacement
          ? callPlacementCommandHandler(suite.id, setup, { processKilledRun, backgroundedRun })
          : undefined
      )
    );
    const seconds = Math.round((Date.now() - started) / 1000);

    if (processKilledRun) {
      results.push(
        await checkedRunResult(
          suite.id,
          setup,
          outcome,
          seconds,
          (options) => finishProcessKilledRun(setup, processKilledRun, options),
          (checked) => checked.nativeOrder?.failures ?? []
        )
      );
    } else if (backgroundedRun) {
      results.push(
        await checkedRunResult(
          suite.id,
          setup,
          outcome,
          seconds,
          (options) => finishBackgroundedRun(setup, backgroundedRun, options),
          (checked) =>
            checked.nativeOrder.flatMap(({ action, failures }) =>
              failures.map((failure) => `${action}: ${failure}`)
            )
        )
      );
    } else if (outcome.status === 'rejected') {
      results.push({
        id: suite.id,
        status: 'Fail',
        detail: String(outcome.error?.message || outcome.error),
        seconds,
      });
    } else {
      // A suite whose runnable steps all passed but which could not run some of
      // them reports `blocked`, so the run is not credited as full coverage.
      results.push(
        outcome.value === 'blocked'
          ? {
              id: suite.id,
              status: 'Blocked',
              detail: 'some steps need a dependency this environment lacks',
              seconds,
            }
          : { id: suite.id, status: 'Pass', seconds }
      );
    }
  }

  // Read while the session is open. `deleteSession` below clears it.
  const sessionId = driver.sessionId;

  if (env.USE_SAUCE) {
    const sauceJobResult = results.some((r) => r.status === 'Fail') ? 'failed' : 'passed';
    await safelySettlePromise(driver.execute(`sauce:job-result=${sauceJobResult}`));
  }

  await safelySettlePromise(driver.deleteSession());

  if (process.env.RESULTS_JSON) {
    // A run that produced results but could not write the file should still
    // report those results and still set its own exit code. The failure is
    // announced rather than thrown.
    try {
      writeFileSync(
        process.env.RESULTS_JSON,
        JSON.stringify(
          {
            platform: env.PLATFORM,
            avd: env.AVD || null,
            sessionId: sessionId || null,
            results,
          },
          null,
          2
        )
      );
    } catch (error) {
      console.log(`::error::could not write ${process.env.RESULTS_JSON}: ${String(error)}`);
    }
  }

  return report(results, { platform: env.PLATFORM, avd: env.AVD });
};

main().then((exitCode) => (process.exitCode = exitCode));
