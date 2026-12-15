import * as React from 'react';
import { AppState } from 'react-native';
import { Call, CallInvite, Voice } from '@twilio/voice-react-native-sdk';
import type {
  Orchestrator,
  OrchestratorCommand,
  UseTestSuite,
} from '../test-suites';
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
  offInvite,
  onInvite,
  waitForCallEvent,
} from '../utilities/wait-for-event';

/**
 * The incoming call path when the app is in the background and its process is
 * alive. The suite runs in one JavaScript runtime.
 *
 * For each call, the suite asks the orchestrator to send the harness to the
 * background, place a call, answer or decline it from the notification shade
 * or CallKit, and bring the harness back. The orchestrator cannot read the
 * command element while the harness is in the background, so one command
 * covers the whole round trip.
 *
 * The suite answers the first call and declines the second.
 */

/**
 * How long to wait for the call invite and for the answer or decline. Covers
 * the whole orchestrator command: background, place, system call UI and
 * foreground. On iOS the events may only reach JavaScript after the harness
 * returns to the foreground.
 */
const SYSTEM_UI_TIMEOUT_MS = 150_000;

/** How long to wait for a call state that needs no far end. */
const CALL_TIMEOUT_MS = 15_000;

const POLL_MS = 500;

/** How long to stay connected before hanging up. */
const CONNECTED_HOLD_MS = 2_000;

/** How long the call invite may outlive the end of the call. */
const INVITE_CLEARED_TIMEOUT_MS = 2_000;

/**
 * The caller the orchestrator places the call from. Matches `CALLER` in
 * `test/appium-orchestrator/utilities/call-placement.mjs`.
 */
const ORCHESTRATOR_CALLER = 'client:rn-e2e-caller';

type Context = {
  token: string;
  voice: Voice;
  orchestrator: Orchestrator;
  answeredInvite?: CallInvite;
  call?: Call;
  declinedInvite?: CallInvite;
};

type InviteOutcome = {
  callInvite: CallInvite | null;
  /** The arguments of the awaited `CallInvite` event, or `null` on timeout. */
  eventArgs: any[] | null;
};

/**
 * Logs when an event reached JavaScript and the app state at that moment, to
 * show whether the event arrived while the harness was in the background.
 */
const logEvent = (log: Log, event: string, callSid: string | undefined) => {
  log.info(JSON.stringify({
    event,
    callSid,
    at: Date.now(),
    appState: AppState.currentState,
  }));
};

/**
 * Sends `command` and waits for the next call invite and then for `eventName`
 * on that invite. The invite listener is bound inside the
 * `Voice.Event.CallInvite` listener, in the same task. Otherwise, when iOS
 * resumes JavaScript and delivers both events together, the second event could
 * arrive before the listener. Always unbinds.
 */
const sendAndAwaitInviteEvent = (
  { voice, orchestrator }: Context,
  command: OrchestratorCommand,
  eventName: CallInvite.Event,
  log: Log,
): Promise<InviteOutcome> => new Promise((resolve) => {
  let callInvite: CallInvite | null = null;
  let settled = false;

  const settle = (eventArgs: any[] | null) => {
    if (settled) {
      return;
    }
    settled = true;
    clearTimeout(timeoutId);
    voice.off(Voice.Event.CallInvite, onCallInvite);
    if (callInvite) {
      offInvite(callInvite, eventName, onInviteEvent);
    }
    resolve({ callInvite, eventArgs });
  };

  function onInviteEvent(...args: any[]) {
    logEvent(log, `CallInvite.Event.${eventName}`, callInvite?.getCallSid());
    settle(args);
  }

  function onCallInvite(invite: CallInvite) {
    if (callInvite) {
      return;
    }
    callInvite = invite;
    logEvent(log, 'Voice.Event.CallInvite', invite.getCallSid());
    onInvite(invite, eventName, onInviteEvent);
  }

  const timeoutId = setTimeout(() => settle(null), SYSTEM_UI_TIMEOUT_MS);
  voice.on(Voice.Event.CallInvite, onCallInvite);
  orchestrator.send(command);
});

const expectOrchestratorInvite = (callInvite: CallInvite | null): CallInvite => {
  expect(callInvite, 'Voice.Event.CallInvite was raised').not.toBeNull();
  const invite = callInvite as CallInvite;
  expect(invite.getFrom(), 'callInvite.getFrom()').toBe(ORCHESTRATOR_CALLER);
  return invite;
};

/** Polls until no call invite for `callSid` remains. */
const expectInviteCleared = async (voice: Voice, callSid: string) => {
  const deadline = Date.now() + INVITE_CLEARED_TIMEOUT_MS;
  let remaining = 0;
  while (Date.now() < deadline) {
    const invites = [...(await voice.getCallInvites()).values()];
    remaining = invites.filter((i) => i.getCallSid() === callSid).length;
    if (remaining === 0) {
      return;
    }
    await delay(POLL_MS);
  }
  expect(remaining, 'call invites for the call').toBe(0);
};

const requireCall = ({ call }: Context): Call => {
  if (!call) {
    throw new Error('no call to act on');
  }
  return call;
};

const requireInvite = (callInvite: CallInvite | undefined): CallInvite => {
  if (!callInvite) {
    throw new Error('no call invite to act on');
  }
  return callInvite;
};

const STEPS: Array<Step<Context>> = [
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
    name: 'answer-from-system-ui',
    description:
      'the orchestrator backgrounds the app and answers a call from the ' +
      'system UI, and the call invite is accepted',
    run: async (context, log) => {
      const { callInvite, eventArgs } = await sendAndAwaitInviteEvent(
        context,
        'background-and-answer-incoming-call',
        CallInvite.Event.Accepted,
        log,
      );
      const invite = expectOrchestratorInvite(callInvite);
      context.answeredInvite = invite;

      expect(eventArgs, 'CallInvite.Event.Accepted was raised').not.toBeNull();
      const [call] = eventArgs as any[];
      expect(call, 'the Call the Accepted event carried').toBeInstanceOf(Call);
      context.call = call;

      expect(call.getSid(), 'the sid the Accepted event carried').toBe(
        invite.getCallSid(),
      );
      expect(invite.getState(), 'callInvite.getState()').toBe(
        CallInvite.State.Accepted,
      );
    },
  },
  {
    name: 'answered-call-connected',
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
    name: 'answered-call-disconnect',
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
    name: 'answered-invite-cleared',
    description: 'no call invite remains for the answered call',
    run: async (context) => {
      const invite = requireInvite(context.answeredInvite);
      await expectInviteCleared(context.voice, invite.getCallSid());
    },
  },
  {
    name: 'decline-from-system-ui',
    description:
      'the orchestrator backgrounds the app and declines a call from the ' +
      'system UI, and the call invite is rejected',
    run: async (context, log) => {
      const { callInvite, eventArgs } = await sendAndAwaitInviteEvent(
        context,
        'background-and-decline-incoming-call',
        CallInvite.Event.Rejected,
        log,
      );
      const invite = expectOrchestratorInvite(callInvite);
      context.declinedInvite = invite;

      expect(eventArgs, 'CallInvite.Event.Rejected was raised').not.toBeNull();
      expect(invite.getState(), 'callInvite.getState()').toBe(
        CallInvite.State.Rejected,
      );
    },
  },
  {
    name: 'declined-no-call',
    description: 'the declined call left no call and no call invite',
    run: async (context) => {
      const invite = requireInvite(context.declinedInvite);
      const calls = [...(await context.voice.getCalls()).values()];
      expect(
        calls.filter((c) => c.getSid() === invite.getCallSid()).length,
        'calls for the declined call',
      ).toBe(0);
      await expectInviteCleared(context.voice, invite.getCallSid());
    },
  },
];

/**
 * Runs the steps in order and stops at the first step that fails or is
 * blocked, because every step needs the result of the step before it. The
 * decline call runs only after the answered call ended.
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
 * Ends whatever a failed step left behind, so the next suite does not inherit
 * it. Never rejects.
 */
const tearDown = async (
  { call, answeredInvite, declinedInvite }: Context,
  log: Log,
) => {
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
  }

  for (const invite of [answeredInvite, declinedInvite]) {
    if (invite && invite.getState() === CallInvite.State.Pending) {
      await settleAndLog('callInvite.reject()', invite.reject());
    }
  }
};

export const useBackgroundedCallTest: UseTestSuite = (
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
