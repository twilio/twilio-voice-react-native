import * as React from 'react';
import { Call, Voice } from '@twilio/voice-react-native-sdk';
import { KillOwnProcess } from '../../modules/kill-own-process';
import type { Orchestrator, UseTestSuite } from '../test-suites';
import { delay } from '../utilities/delay';
import { expect } from '../utilities/expect';
import {
  describeError,
  runStep,
  statusFromSummary,
  summarizeResults,
  type Log,
  type Step,
  type StepResult,
} from '../utilities/run-steps';
import { safelySettlePromise } from '../utilities/safely-settle-promise';
import { waitForCallEvent } from '../utilities/wait-for-event';

/**
 * The incoming call path when the app process is killed. The suite runs in two
 * JavaScript runtimes.
 *
 * Runtime 1 (`process-killed-test`) registers, arms the kill and asks the
 * orchestrator to kill the harness and answer an incoming call. The
 * orchestrator presses home, which fires the kill, places the call, answers it
 * from the notification shade or CallKit, and relaunches the harness.
 *
 * Runtime 2 (`process-killed-test:resume:<n>:<callSid>`) checks that the
 * answer from the system UI produced one connected call, then hangs up.
 */

/**
 * How long runtime 1 stays alive after asking for the kill. A runtime that
 * outlives this was never killed.
 */
const KILL_TIMEOUT_MS = 90_000;

/** How long to wait for a call state that needs no far end. */
const CALL_TIMEOUT_MS = 15_000;

const CALL_POLL_MS = 500;

/** How long to stay connected before hanging up. */
const CONNECTED_HOLD_MS = 2_000;

/** How long the call invite may outlive the disconnect. */
const INVITE_CLEARED_TIMEOUT_MS = 2_000;

type Runtime1Context = {
  token: string;
  voice: Voice;
  orchestrator: Orchestrator;
};

type Runtime2Context = {
  voice: Voice;
  orchestrator: Orchestrator;
  sequence: number;
  callSid: string;
  call?: Call;
};

type Resume = { sequence: number; callSid: string };

const parseResume = (args: string[]): Resume | string => {
  const [keyword, sequenceText, callSid, ...rest] = args;
  if (
    keyword !== 'resume' ||
    sequenceText === undefined ||
    !/^[1-9]\d*$/.test(sequenceText) ||
    callSid === undefined ||
    !callSid.startsWith('CA') ||
    rest.length > 0
  ) {
    return `malformed resume "${args.join(':')}"`;
  }
  return { sequence: Number(sequenceText), callSid };
};

const requireCall = ({ call }: Runtime2Context): Call => {
  if (!call) {
    throw new Error('no call to act on');
  }
  return call;
};

const RUNTIME_1_STEPS: Array<Step<Runtime1Context>> = [
  {
    name: 'initialize-push-registry',
    description: 'iOS requires the push registry before registering',
    platforms: ['ios'],
    run: async ({ voice }) => {
      await voice.initializePushRegistry();
    },
  },
  {
    name: 'register',
    description: 'register this client for incoming calls',
    run: async ({ token, voice }) => {
      await voice.register(token);
    },
  },
  {
    name: 'arm-kill',
    description: 'kill this process as soon as it enters the background',
    run: async () => {
      KillOwnProcess!.armKillOnBackground(0);
    },
  },
  {
    name: 'send-kill-command',
    description: 'ask the orchestrator to kill this process and answer a call',
    run: async ({ orchestrator }) => {
      orchestrator.send('kill-and-answer-incoming-call');
    },
  },
];

const RUNTIME_2_STEPS: Array<Step<Runtime2Context>> = [
  {
    name: 'find-call',
    description: 'find the call that the answer from the system UI created',
    run: async (context, log) => {
      const deadline = Date.now() + CALL_TIMEOUT_MS;
      let calls: Call[] = [];
      while (Date.now() < deadline) {
        calls = [...(await context.voice.getCalls()).values()];
        const match = calls.find((c) => c.getSid() === context.callSid);
        if (match) {
          context.call = match;
          return;
        }
        await delay(CALL_POLL_MS);
      }

      log.info(JSON.stringify({
        expectedCallSid: context.callSid,
        callSids: calls.map((c) => c.getSid()),
      }));

      // The REST call SID is expected to equal the client leg's SID because
      // the REST call targets the client directly. That is inferred, so a
      // single call with another SID is accepted and logged.
      expect(calls.length, 'calls in voice.getCalls()').toBe(1);
      context.call = calls[0];
    },
  },
  {
    name: 'connected',
    description: 'the answered call connects, then hold it',
    run: async (context) => {
      const call = requireCall(context);
      if (call.getState() !== Call.State.Connected) {
        const didConnect = await waitForCallEvent(
          call,
          Call.Event.Connected,
          CALL_TIMEOUT_MS,
        );
        expect(didConnect, 'Call.Event.Connected was raised').toBe(true);
      }
      expect(call.getState(), 'call.getState()').toBe(Call.State.Connected);
      await delay(CONNECTED_HOLD_MS);
    },
  },
  {
    name: 'disconnect',
    description: 'hang up through call.disconnect()',
    run: async (context, log) => {
      const call = requireCall(context);

      // Bound before disconnecting, because `Call` does not replay
      // `Call.Event.Disconnected`.
      const pendingDisconnect = waitForCallEvent(
        call,
        Call.Event.Disconnected,
        CALL_TIMEOUT_MS,
      );
      await call.disconnect();
      const didDisconnect = await pendingDisconnect;

      log.info(JSON.stringify({ didDisconnect, state: call.getState() }));
      expect(didDisconnect, 'Call.Event.Disconnected was raised').toBe(true);
    },
  },
  {
    name: 'no-call-invite',
    description: 'no call invite remains for the call after it ends',
    run: async (context) => {
      // iOS keeps the invite of an answered call until the call ends, and
      // removes the invite just after it raises `Call.Event.Disconnected`.
      // So the check polls instead of reading once.
      const deadline = Date.now() + INVITE_CLEARED_TIMEOUT_MS;
      let remaining = 0;
      while (Date.now() < deadline) {
        const invites = [...(await context.voice.getCallInvites()).values()];
        remaining = invites.filter((i) => i.getCallSid() === context.callSid).length;
        if (remaining === 0) {
          return;
        }
        await delay(CALL_POLL_MS);
      }
      expect(remaining, 'call invites for the call').toBe(0);
    },
  },
];

/**
 * Runs the steps in order and stops at the first step that fails or is
 * blocked, because every step needs the result of the step before it.
 */
const runStepsUntilFailure = async <C>(
  steps: Array<Step<C>>,
  context: C,
  log: Log,
): Promise<StepResult[]> => {
  const results: StepResult[] = [];

  for (const step of steps) {
    const result = await runStep(step, context, log);
    results.push(result);

    log.info(JSON.stringify({
      completed: result.step,
      outcome: result.outcome,
      note: result.note,
      progress: `${results.length}/${steps.length}`,
    }));

    if (result.outcome === 'failed' || result.outcome === 'blocked') {
      break;
    }
  }

  for (const step of steps.slice(results.length)) {
    results.push({
      step: step.name,
      outcome: 'skipped',
      note: 'an earlier step did not pass',
    });
  }

  return results;
};

export const useProcessKilledTest: UseTestSuite = (
  token,
  { voice },
  { log },
  setTestStatus,
  orchestrator,
) => {
  const runtime1 = React.useCallback(async () => {
    // A missing module is a harness build problem, such as a stale build or
    // broken autolinking, so the run fails instead of reporting blocked.
    if (KillOwnProcess === null) {
      const results: StepResult[] = [{
        step: 'require-kill-module',
        outcome: 'failed',
        note: 'the KillOwnProcess module is not linked',
      }];
      setTestStatus(statusFromSummary(summarizeResults(results, log)));
      return;
    }

    const results = await runStepsUntilFailure(
      RUNTIME_1_STEPS,
      { token, voice, orchestrator },
      log,
    );
    const summary = summarizeResults(results, log);
    if (summary.failed > 0 || summary.blocked > 0) {
      await safelySettlePromise(voice.unregister(token));
      setTestStatus(statusFromSummary(summary));
      return;
    }

    // The orchestrator kills this process from here on.
    await delay(KILL_TIMEOUT_MS);

    log.error(JSON.stringify({
      killed: false,
      note: `still alive ${KILL_TIMEOUT_MS} ms after asking for the kill`,
    }));
    await safelySettlePromise(voice.unregister(token));
    setTestStatus('failure');
  }, [token, voice, log, setTestStatus, orchestrator]);

  const runtime2 = React.useCallback(async (resume: Resume) => {
    orchestrator.continueAfter(resume.sequence);

    const context: Runtime2Context = {
      voice,
      orchestrator,
      sequence: resume.sequence,
      callSid: resume.callSid,
    };

    const results = await runStepsUntilFailure(RUNTIME_2_STEPS, context, log);

    // Ends a call that a failed step left connected, so the next suite does
    // not inherit it.
    const { call } = context;
    if (call && call.getState() !== Call.State.Disconnected) {
      const teardown = await safelySettlePromise(call.disconnect());
      log.warn(JSON.stringify({
        teardown: 'call.disconnect()',
        outcome: teardown.status,
        note: teardown.status === 'rejected'
          ? describeError(teardown.error)
          : undefined,
      }));
    }

    await safelySettlePromise(voice.unregister(token));

    setTestStatus(statusFromSummary(summarizeResults(results, log)));
  }, [token, voice, log, setTestStatus, orchestrator]);

  const perform = React.useCallback(async (args: string[]) => {
    setTestStatus('in-progress');

    if (args.length === 0) {
      await runtime1();
      return;
    }

    const resume = parseResume(args);
    if (typeof resume === 'string') {
      log.error(JSON.stringify({ message: resume }));
      setTestStatus('failure');
      return;
    }
    await runtime2(resume);
  }, [runtime1, runtime2, log, setTestStatus]);

  return { perform };
};
