import * as React from 'react';
import { Call, CallInvite, Voice } from '@twilio/voice-react-native-sdk';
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
import {
  waitForCallEvent,
  waitForInviteEvent,
  waitForVoiceEvent,
} from '../utilities/wait-for-event';

/**
 * The incoming call path with no tester. The suite asks the orchestrator to
 * place a call to this client, accepts the call invite through the SDK API,
 * holds the call briefly and hangs up.
 */

/**
 * How long to wait for the call invite after asking for the call. Covers the
 * orchestrator poll, the Calls API request and the push delivery.
 */
const INVITE_TIMEOUT_MS = 60_000;

/** How long to wait for a call or call invite event that needs no far end. */
const EVENT_TIMEOUT_MS = 15_000;

/** How long to stay connected before hanging up. */
const CONNECTED_HOLD_MS = 2_000;

/**
 * The caller the orchestrator places the call from. Matches `CALLER` in
 * `test/appium-orchestrator/utilities/call-placement.mjs`.
 */
const ORCHESTRATOR_CALLER = 'client:rn-e2e-caller';

type Context = {
  token: string;
  voice: Voice;
  orchestrator: Orchestrator;
  callInvite?: CallInvite;
  call?: Call;
};

const requireCallInvite = ({ callInvite }: Context): CallInvite => {
  if (!callInvite) {
    throw new Error('no call invite to act on');
  }
  return callInvite;
};

const requireCall = ({ call }: Context): Call => {
  if (!call) {
    throw new Error('no call to act on');
  }
  return call;
};

const STEPS: Array<Step<Context>> = [
  {
    name: 'initialize-push-registry',
    description:
      'iOS requires the push registry before registering, so that the SDK has ' +
      'a PushKit device token to register with',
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
    name: 'receive-call-invite',
    description: 'ask the orchestrator to place a call, then wait for the call invite',
    run: async (context, log) => {
      // Bound before the command is sent, so a fast call invite is not missed.
      const pendingInvite = waitForVoiceEvent(
        context.voice,
        Voice.Event.CallInvite,
        INVITE_TIMEOUT_MS,
      );

      context.orchestrator.send('place-incoming-call');

      const args = await pendingInvite;
      expect(args, 'Voice.Event.CallInvite was raised').not.toBeNull();

      const [callInvite] = args as any[];
      expect(callInvite, 'the CallInvite the event carried').toBeInstanceOf(
        CallInvite,
      );
      context.callInvite = callInvite;

      log.info(JSON.stringify({
        callSid: callInvite.getCallSid(),
        from: callInvite.getFrom(),
        to: callInvite.getTo(),
      }));

      expect(callInvite.getState(), 'callInvite.getState()').toBe(
        CallInvite.State.Pending,
      );
      expect(callInvite.getFrom(), 'callInvite.getFrom()').toBe(
        ORCHESTRATOR_CALLER,
      );
    },
  },
  {
    name: 'accept',
    description: 'accept the call invite through callInvite.accept()',
    run: async (context, log) => {
      const callInvite = requireCallInvite(context);

      const acceptedEvent = waitForInviteEvent(
        callInvite,
        CallInvite.Event.Accepted,
        EVENT_TIMEOUT_MS,
      );

      const call = await callInvite.accept();
      context.call = call;

      const args = await acceptedEvent;

      log.info(JSON.stringify({
        callSid: call.getSid(),
        stateAtAccept: call.getState(),
        acceptedEventRaised: args !== null,
      }));

      expect(call, 'the Call accept() resolved with').toBeInstanceOf(Call);
      expect(args, 'CallInvite.Event.Accepted was raised').not.toBeNull();

      const [eventCall] = args as any[];
      expect(eventCall.getSid(), 'the sid the Accepted event carried').toBe(
        call.getSid(),
      );
      expect(callInvite.getState(), 'callInvite.getState()').toBe(
        CallInvite.State.Accepted,
      );
    },
  },
  {
    name: 'connected',
    description: 'wait for the accepted call to connect, then hold it',
    run: async (context) => {
      const call = requireCall(context);

      // The Call starts as Connecting and native events correct it, so
      // `Connected` may already have been raised by the time `accept()`
      // resolves.
      if (call.getState() !== Call.State.Connected) {
        const didConnect = await waitForCallEvent(
          call,
          Call.Event.Connected,
          EVENT_TIMEOUT_MS,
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
        EVENT_TIMEOUT_MS,
      );

      await call.disconnect();

      const didDisconnect = await pendingDisconnect;

      log.info(JSON.stringify({ didDisconnect, state: call.getState() }));

      expect(didDisconnect, 'Call.Event.Disconnected was raised').toBe(true);
      expect(call.getState(), 'call.getState() after disconnect').toBe(
        Call.State.Disconnected,
      );
    },
  },
];

/**
 * Runs the steps in order and stops at the first step that fails or is
 * blocked. Every step needs the result of the step before it, so the remaining
 * steps are reported as skipped instead of failing against a missing call
 * invite or call. A step skipped for its platform does not stop the run.
 */
const runStepsUntilFailure = async (
  context: Context,
  log: Log,
): Promise<StepResult[]> => {
  const results: StepResult[] = [];

  for (const step of STEPS) {
    const result = await runStep(step, context, log);
    results.push(result);

    log.info(JSON.stringify({
      completed: result.step,
      outcome: result.outcome,
      note: result.note,
      progress: `${results.length}/${STEPS.length}`,
    }));

    if (result.outcome === 'failed' || result.outcome === 'blocked') {
      break;
    }
  }

  for (const step of STEPS.slice(results.length)) {
    results.push({
      step: step.name,
      outcome: 'skipped',
      note: 'an earlier step did not pass',
    });
  }

  return results;
};

/**
 * Ends whatever a failed step left behind. Never rejects. Without this, the far
 * end keeps ringing or stays connected while the next suite starts.
 */
const tearDown = async ({ call, callInvite }: Context, log: Log) => {
  const settleAndLog = async (action: string, promise: Promise<unknown>) => {
    const result = await safelySettlePromise(promise);
    log.warn(JSON.stringify({
      teardown: action,
      outcome: result.status,
      note: result.status === 'rejected' ? describeError(result.error) : undefined,
    }));
  };

  if (call && call.getState() !== Call.State.Disconnected) {
    await settleAndLog('call.disconnect()', call.disconnect());
    return;
  }

  if (callInvite && callInvite.getState() === CallInvite.State.Pending) {
    await settleAndLog('callInvite.reject()', callInvite.reject());
  }
};

export const useIncomingCallBasicCiTest: UseTestSuite = (
  token,
  { voice },
  { log },
  setTestStatus,
  orchestrator,
) => {
  const perform = React.useCallback(async () => {
    setTestStatus('in-progress');

    const context: Context = { token, voice, orchestrator };

    const results = await runStepsUntilFailure(context, log);

    await tearDown(context, log);

    await safelySettlePromise(voice.unregister(token));

    setTestStatus(statusFromSummary(summarizeResults(results, log)));
  }, [token, voice, log, setTestStatus, orchestrator]);

  return { perform };
};
