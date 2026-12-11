import { useLogging } from '../hooks/useLogging';
import { useVoice } from '../hooks/useVoice';

/**
 * Naming the expected test suite type UseTestSuite makes it clear that it will
 * be used as a React Hook.
 */
export type UseTestSuite = (
  token: string,
  voice: ReturnType<typeof useVoice>,
  logging: ReturnType<typeof useLogging>,
  setTestStatus: (testStatus: TestStatus) => void,
  orchestrator: Orchestrator,
) => {
  /**
   * `args` are the `:`-separated parts of the suite id after the suite name.
   * Only `process-killed-test` reads them.
   */
  perform: (args: string[]) => Promise<void>;
}

/**
 * An action the harness cannot take on its own, so it asks the orchestrator.
 *
 * `kill-and-answer-incoming-call` asks the driver to press home, which fires
 * the armed kill, place an incoming call, answer it from the system UI,
 * relaunch the harness and type `process-killed-test:resume:<n>:<callSid>`.
 *
 * `background-and-answer-incoming-call` and
 * `background-and-decline-incoming-call` ask the driver to send the harness to
 * the background, place an incoming call, answer or decline it from the system
 * UI, and bring the same harness process back to the foreground.
 */
export type OrchestratorCommand =
  | 'place-incoming-call'
  | 'kill-and-answer-incoming-call'
  | 'background-and-answer-incoming-call'
  | 'background-and-decline-incoming-call';

/**
 * Asks the orchestrator to act while a suite runs.
 *
 * `send` writes `<n>:<command>` into the `text_orchestratorCommand` element,
 * such as `1:place-incoming-call`. The sequence number `n` goes up by one for
 * every command in a runtime, and the element is never cleared. The
 * orchestrator polls the element every 2 seconds and acts on the latest
 * command when `n` has gone up. So the orchestrator acts on only the last of
 * several commands sent within one poll.
 *
 * `continueAfter` sets the sequence number that the next command follows. A
 * resumed suite calls it so that the numbering continues across a kill.
 */
export type Orchestrator = {
  send: (command: OrchestratorCommand) => void;
  continueAfter: (sequence: number) => void;
};

export type TestStatus =
  | 'not-started'
  | 'in-progress'
  | 'success'
  /**
   * Everything runnable passed, but at least one step could not run in this
   * environment. Distinct from `success` so a run against an incomplete
   * environment is not reported as full coverage, and distinct from `failure`
   * so a missing dependency is not reported as a defect.
   */
  | 'blocked'
  | 'failure';
