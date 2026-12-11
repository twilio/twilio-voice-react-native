// @ts-check

'use strict';

/**
 * Why a `process-killed-test` run did not pass, written into the run's result.
 *
 * An environment reason means the device or the push service failed, not the
 * SDK. A series of local runs replaces such a run with a fresh one, and CI can
 * retry it later. Every other reason is a suite failure.
 */

/**
 * @typedef {'kill' | 'place-call' | 'call-ui' | 'relaunch' | 'resume'} Stage
 */

export const ENVIRONMENT_REASONS = [
  'env:fcm-unavailable',
  'env:no-push',
  'env:appium-session',
  'env:not-cold-start',
];

/** An orchestrator failure that names the stage of the run it happened in. */
export class StageError extends Error {
  /**
   * @param {Stage} stage
   * @param {string} message
   */
  constructor(stage, message) {
    super(message);
    this.name = 'StageError';
    this.stage = stage;
  }
}

/**
 * The message that `killViaHome` callers use when iOS starts a new background
 * process after the kill and before the push. The run then did not start the
 * app cold.
 */
export const NEW_PROCESS_BEFORE_PUSH = 'a new process appeared before the push';

/** @type {Partial<Record<Stage, string>>} */
const STAGE_REASONS = {
  kill: 'kill-not-landed',
  'place-call': 'place-call-failed',
  relaunch: 'no-relaunch',
  resume: 'resume-failed',
};

/**
 * @param {{
 *   error?: unknown,
 *   harnessStatus?: string,
 *   harnessDetail?: string,
 *   order?: { ok: boolean },
 *   pushEvidence?: import('./native-event-order.mjs').PushEvidence,
 *   stoppedState?: string,
 * }} input
 * @returns {string | null} `null` when the run passed.
 */
export function classifyRunReason({ error, harnessStatus, harnessDetail, order, pushEvidence, stoppedState }) {
  // FCM does not deliver to a stopped package, so a stopped package explains
  // any later failure.
  if (stoppedState === 'true') {
    return 'kill-not-landed';
  }
  if (error instanceof StageError) {
    if (error.stage === 'kill' && error.message.includes(NEW_PROCESS_BEFORE_PUSH)) {
      return 'env:not-cold-start';
    }
    if (error.stage === 'call-ui') {
      // `env:no-push` needs proof that the push never came. A crash or a
      // dropped invite in the push path also leaves no push line.
      if (pushEvidence === 'arrived') {
        return 'no-call-ui';
      }
      return pushEvidence === 'not-arrived' ? 'env:no-push' : 'no-call-ui-push-unknown';
    }
    return STAGE_REASONS[error.stage] ?? 'unexpected';
  }
  if (error !== undefined) {
    return 'unexpected';
  }

  if (harnessStatus === 'blocked' && /SERVICE_NOT_AVAILABLE|FCM/.test(harnessDetail ?? '')) {
    return 'env:fcm-unavailable';
  }
  if (harnessStatus !== 'success') {
    return 'suite-failure';
  }
  if (order && !order.ok) {
    return 'order';
  }
  return null;
}
