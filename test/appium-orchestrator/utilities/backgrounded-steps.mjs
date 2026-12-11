// @ts-check

'use strict';

/**
 * @import { TestOrchestratorSetup } from '../test-suites/setup.mjs'
 */
import { appIdOf } from './harness-ui.mjs';
import { PROCESS_RESTARTED, StageError } from './run-reason.mjs';

/**
 * The host steps of `backgrounded-call-test` that move the harness between
 * the foreground and the background while its process stays alive.
 */

/** @typedef {TestOrchestratorSetup['driver']} Driver */
/** @typedef {{ timeoutMs?: number, pollMs?: number }} WaitOptions */

/** `queryAppState` values. */
const NOT_RUNNING = 1;
const BACKGROUND_SUSPENDED = 2;
const BACKGROUND = 3;
const FOREGROUND = 4;

const BACKGROUND_TIMEOUT_MS = 15000;
const FOREGROUND_TIMEOUT_MS = 30000;
const POLL_MS = 100;

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Polls `queryAppState` until `isDone` accepts a state or the time runs out.
 * Records each state change.
 *
 * @param {Driver} driver
 * @param {(state: number) => boolean} isDone
 * @param {(state: number) => boolean} isFatal Ends the wait at once.
 * @param {number} timeoutMs
 * @param {number} pollMs
 * @returns {Promise<{ state: number, states: number[], done: boolean }>}
 */
async function pollAppState(driver, isDone, isFatal, timeoutMs, pollMs) {
  const appId = appIdOf(driver);
  const started = Date.now();
  /** @type {number[]} */
  const states = [];
  let state = NaN;

  do {
    state = Number(await driver.queryAppState(appId));
    if (states[states.length - 1] !== state) {
      states.push(state);
    }
    if (isDone(state) || isFatal(state)) {
      return { state, states, done: isDone(state) };
    }
    await sleep(pollMs);
  } while (Date.now() - started < timeoutMs);

  return { state, states, done: false };
}

/**
 * Send the harness to the background with `mobile: backgroundApp`, which a
 * `seconds` of -1 leaves there until the driver activates it again. Then wait
 * until `queryAppState` reports a background state.
 *
 * @param {Driver} driver
 * @param {WaitOptions} [options]
 * @returns {Promise<{ backgroundState: number, states: number[], ms: number }>}
 */
export async function backgroundApp(driver, { timeoutMs = BACKGROUND_TIMEOUT_MS, pollMs = POLL_MS } = {}) {
  const started = Date.now();
  await driver.execute('mobile: backgroundApp', { seconds: -1 });

  const { state, states, done } = await pollAppState(
    driver,
    (s) => s === BACKGROUND || s === BACKGROUND_SUSPENDED,
    (s) => s === NOT_RUNNING,
    timeoutMs,
    pollMs
  );

  if (state === NOT_RUNNING) {
    throw new StageError('background', `the app stopped running (states ${states.join(',')})`);
  }
  if (!done) {
    throw new StageError(
      'background',
      `the app was not in the background ${timeoutMs} ms after backgroundApp (states ${states.join(',')})`
    );
  }
  return { backgroundState: state, states, ms: Date.now() - started };
}

/**
 * Bring the harness back with `activateApp`, wait for the foreground, and
 * check that the boot id did not change. A changed boot id means the process
 * died in the background and a new one started.
 *
 * @param {Driver} driver
 * @param {TestOrchestratorSetup['testElements']} testElements
 * @param {string} oldBootId
 * @param {WaitOptions} [options]
 * @returns {Promise<{ states: number[], ms: number }>}
 */
export async function foregroundApp(
  driver,
  testElements,
  oldBootId,
  { timeoutMs = FOREGROUND_TIMEOUT_MS, pollMs = POLL_MS } = {}
) {
  const started = Date.now();
  await driver.activateApp(appIdOf(driver));

  const { states, done } = await pollAppState(driver, (s) => s === FOREGROUND, () => false, timeoutMs, pollMs);
  if (!done) {
    throw new StageError(
      'foreground',
      `the app was not in the foreground ${timeoutMs} ms after activateApp (states ${states.join(',')})`
    );
  }

  const bootId = await readBootId(testElements, 'foreground', {
    timeoutMs: Math.max(0, timeoutMs - (Date.now() - started)),
    pollMs,
  });
  if (bootId !== oldBootId) {
    throw new StageError('foreground', `${PROCESS_RESTARTED} (boot id ${oldBootId} -> ${bootId})`);
  }
  return { states, ms: Date.now() - started };
}

/**
 * Reads the boot id until the boot id is not empty. The boot id element can
 * read empty, or fail to be found, while the harness redraws. A boot id that
 * cannot be read says nothing about a process restart.
 *
 * @param {TestOrchestratorSetup['testElements']} testElements
 * @param {import('./run-reason.mjs').Stage} stage The stage to fail when the
 * boot id cannot be read.
 * @param {WaitOptions} [options]
 * @returns {Promise<string>}
 */
export async function readBootId(testElements, stage, { timeoutMs = FOREGROUND_TIMEOUT_MS, pollMs = POLL_MS } = {}) {
  const started = Date.now();
  let lastError = '';
  do {
    try {
      const bootId = (await testElements.text.bootId.getText()).trim();
      if (bootId !== '') {
        return bootId;
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(pollMs);
  } while (Date.now() - started < timeoutMs);

  throw new StageError(
    stage,
    `the boot id was empty or unreadable for ${timeoutMs} ms${lastError ? ` (last error: ${lastError})` : ''}`
  );
}
