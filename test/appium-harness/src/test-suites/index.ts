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
  perform: () => Promise<void>;
}

/**
 * An action the harness cannot take on its own, so it asks the orchestrator.
 */
export type OrchestratorCommand = 'place-incoming-call';

/**
 * Asks the orchestrator to act while a suite runs.
 *
 * `send` writes `<n>:<command>` into the `text_orchestratorCommand` element,
 * such as `1:place-incoming-call`. The sequence number `n` goes up by one for
 * every command in a runtime, and the element is never cleared. The
 * orchestrator polls the element every 2 seconds and acts on the latest
 * command when `n` has gone up. So the orchestrator acts on only the last of
 * several commands sent within one poll.
 */
export type Orchestrator = {
  send: (command: OrchestratorCommand) => void;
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
