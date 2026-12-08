import * as React from 'react';
import {
  Call,
  CallInvite,
  TwilioErrors,
  Voice,
} from '@twilio/voice-react-native-sdk';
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
 * The TurboModule behavior changes that need an incoming call (VBLOCKS-7696).
 * The orchestrator places two calls to this client. The first call invite is
 * rejected and the second is accepted.
 *
 * `CallInvite.accept()` and `CallInvite.reject()` refuse in JavaScript once the
 * `CallInvite` state leaves `Pending`, so the native rejections after a settle
 * are only reachable through a `CallInvite` whose JavaScript state is stale.
 * The suite builds a second, `Pending` handle for the real native uuid to reach
 * them. An application reaches the same native paths when the invite is
 * settled outside JavaScript, such as from the CallKit UI.
 */

/**
 * Covers the orchestrator poll, the Calls API request and the push delivery.
 */
const INVITE_TIMEOUT_MS = 60_000;
const EVENT_TIMEOUT_MS = 15_000;

/**
 * How long the accepted call must stay connected after the stale handle
 * rejects. 1.8 disconnected the accepted call on iOS instead.
 */
const STILL_CONNECTED_MS = 3_000;

const VALID_MESSAGE = {
  content: { harness: 'turbomodule-incoming-test' },
  contentType: 'application/json',
  messageType: 'user-defined-message',
};

type Context = {
  token: string;
  voice: Voice;
  orchestrator: Orchestrator;
  rejectedInvite?: CallInvite;
  acceptedInvite?: CallInvite;
  call?: Call;
};

const requireValue = <T>(value: T | undefined, what: string): T => {
  if (!value) {
    throw new Error(`no ${what} to act on`);
  }
  return value;
};

/**
 * A second `Pending` handle for the same native call invite. The uuid is
 * private, so it is read from the field at runtime.
 */
const staleHandle = (callInvite: CallInvite) =>
  new CallInvite(
    {
      uuid: (callInvite as unknown as { _uuid: string })._uuid,
      callSid: callInvite.getCallSid(),
      customParameters: callInvite.getCustomParameters(),
      from: callInvite.getFrom(),
      to: callInvite.getTo(),
    } as ConstructorParameters<typeof CallInvite>[0],
    CallInvite.State.Pending,
  );

const expectRejectedWith = async (
  promise: Promise<unknown>,
  ErrorClass: Function,
  label: string,
  log: Log,
): Promise<void> => {
  const result = await Promise.race([
    safelySettlePromise(promise),
    delay(EVENT_TIMEOUT_MS).then(() => undefined),
  ]);

  if (!result) {
    throw new Error(`${label} did not settle`);
  }

  log.info(JSON.stringify({
    label,
    settled: result.status,
    error: result.status === 'rejected'
      ? describeError(result.error)
      : undefined,
  }));

  expect(result.status, label).toBe('rejected');
  expect(
    result.status === 'rejected' ? result.error : undefined,
    `the rejection reason of ${label}`,
  ).toBeInstanceOf(ErrorClass);
};

/**
 * Asks the orchestrator for a call and resolves with the call invite that the
 * Voice scope delivers.
 */
const receiveCallInvite = async (
  { voice, orchestrator }: Context,
  log: Log,
): Promise<CallInvite> => {
  // Bound before the command is sent, so a fast call invite is not missed.
  const pendingInvite = waitForVoiceEvent(
    voice,
    Voice.Event.CallInvite,
    INVITE_TIMEOUT_MS,
  );

  orchestrator.send('place-incoming-call');

  const args = await pendingInvite;
  expect(args, 'Voice.Event.CallInvite was raised').not.toBeNull();

  const [callInvite] = args as any[];
  expect(callInvite, 'the CallInvite the event carried')
    .toBeInstanceOf(CallInvite);

  log.info(JSON.stringify({ callSid: callInvite.getCallSid() }));

  expect(callInvite.getState(), 'callInvite.getState()')
    .toBe(CallInvite.State.Pending);

  return callInvite;
};

const STEPS: Array<Step<Context>> = [
  {
    name: 'initialize-push-registry',
    description:
      'iOS requires the push registry before registering, so that the SDK ' +
      'has a PushKit device token to register with',
    platforms: ['ios'],
    run: async ({ voice }) => {
      await voice.initializePushRegistry();
    },
  },
  {
    name: 'voice-scope-registered',
    description:
      'voice.register() raises Voice.Event.Registered through the Voice scope',
    run: async ({ token, voice }) => {
      const registered = waitForVoiceEvent(
        voice,
        Voice.Event.Registered,
        EVENT_TIMEOUT_MS,
      );

      await voice.register(token);

      expect(await registered, 'Voice.Event.Registered was raised')
        .not.toBeNull();
    },
  },
  {
    name: 'voice-scope-call-invite-to-reject',
    description:
      'an incoming call raises Voice.Event.CallInvite through the Voice scope',
    run: async (context, log) => {
      context.rejectedInvite = await receiveCallInvite(context, log);
    },
  },
  {
    name: 'call-invite-scope-rejected',
    description:
      'callInvite.reject() resolves and raises CallInvite.Event.Rejected ' +
      'through the CallInvite scope',
    run: async (context) => {
      const callInvite = requireValue(context.rejectedInvite, 'call invite');

      const rejected = waitForInviteEvent(
        callInvite,
        CallInvite.Event.Rejected,
        EVENT_TIMEOUT_MS,
      );

      await callInvite.reject();

      expect(await rejected, 'CallInvite.Event.Rejected was raised')
        .not.toBeNull();
      expect(callInvite.getState(), 'callInvite.getState()')
        .toBe(CallInvite.State.Rejected);
    },
  },
  {
    name: 'stale-invite-after-reject',
    description:
      'accept(), reject() and sendMessage() on a stale handle for the ' +
      'rejected call invite each reject with an InvalidStateError from native',
    run: async (context, log) => {
      const handle = staleHandle(
        requireValue(context.rejectedInvite, 'rejected call invite'),
      );

      // Collected, so one regressed method does not hide the others.
      const failures: string[] = [];
      const methods: Array<[string, () => Promise<unknown>]> = [
        ['accept()', () => handle.accept()],
        ['reject()', () => handle.reject()],
        ['sendMessage()', () => handle.sendMessage(VALID_MESSAGE)],
      ];
      for (const [label, invoke] of methods) {
        try {
          await expectRejectedWith(
            invoke(),
            TwilioErrors.InvalidStateError,
            `${label} after reject`,
            log,
          );
        } catch (error) {
          failures.push(`${label}: ${describeError(error)}`);
        }
      }

      expect(failures, 'stale handle methods not rejecting').toHaveLength(0);
    },
  },
  {
    name: 'voice-scope-call-invite-to-accept',
    description: 'a second incoming call raises Voice.Event.CallInvite',
    run: async (context, log) => {
      context.acceptedInvite = await receiveCallInvite(context, log);
    },
  },
  {
    name: 'call-invite-scope-accepted',
    description:
      'callInvite.accept() resolves with a connected Call and raises ' +
      'CallInvite.Event.Accepted through the CallInvite scope',
    run: async (context) => {
      const callInvite = requireValue(context.acceptedInvite, 'call invite');

      const accepted = waitForInviteEvent(
        callInvite,
        CallInvite.Event.Accepted,
        EVENT_TIMEOUT_MS,
      );

      const call = await callInvite.accept();
      context.call = call;

      expect(await accepted, 'CallInvite.Event.Accepted was raised')
        .not.toBeNull();

      // `Connected` may be raised before `accept()` resolves.
      if (call.getState() !== Call.State.Connected) {
        expect(
          await waitForCallEvent(call, Call.Event.Connected, EVENT_TIMEOUT_MS),
          'Call.Event.Connected was raised',
        ).toBe(true);
      }
    },
  },
  {
    name: 'stale-invite-send-message-after-accept',
    description:
      'sendMessage() on a stale handle for the accepted call invite rejects ' +
      'with an InvalidStateError. 1.8 sent the message on the accepted call ' +
      'on iOS',
    run: async (context, log) => {
      const handle = staleHandle(
        requireValue(context.acceptedInvite, 'accepted call invite'),
      );

      await expectRejectedWith(
        handle.sendMessage(VALID_MESSAGE),
        TwilioErrors.InvalidStateError,
        'sendMessage() after accept',
        log,
      );
    },
  },
  {
    // On Android the stale reject removes the accepted call's record, so JS
    // can no longer control the call. The later disconnect then throws when
    // CallListenerProxy.onDisconnected finds no call record.
    name: 'stale-invite-reject-after-accept',
    description:
      'reject() on a stale handle for the accepted call invite rejects with ' +
      'an InvalidStateError and leaves the call connected. 1.8 disconnected ' +
      'the accepted call',
    platforms: ['ios'],
    run: async (context, log) => {
      const call = requireValue(context.call, 'call');
      const handle = staleHandle(
        requireValue(context.acceptedInvite, 'accepted call invite'),
      );

      const disconnected = waitForCallEvent(
        call,
        Call.Event.Disconnected,
        STILL_CONNECTED_MS,
      );

      await expectRejectedWith(
        handle.reject(),
        TwilioErrors.InvalidStateError,
        'reject() after accept',
        log,
      );

      expect(await disconnected, 'Call.Event.Disconnected was raised')
        .toBe(false);
      expect(call.getState(), 'call.getState()').toBe(Call.State.Connected);
    },
  },
  {
    name: 'call-scope-disconnected',
    description:
      'call.disconnect() on the accepted call raises Call.Event.Disconnected',
    run: async (context) => {
      const call = requireValue(context.call, 'call');

      // Bound before disconnecting, because `Call` does not replay
      // `Call.Event.Disconnected`.
      const disconnected = waitForCallEvent(
        call,
        Call.Event.Disconnected,
        EVENT_TIMEOUT_MS,
      );

      await call.disconnect();

      expect(await disconnected, 'Call.Event.Disconnected was raised')
        .toBe(true);
    },
  },
];

/**
 * Runs the steps in order and stops at the first step that fails or is
 * blocked, because every step needs the result of an earlier step. The rest are
 * reported as skipped. A step skipped for its platform does not stop the run.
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
 * Ends whatever a failed step left behind. Never rejects.
 */
const tearDown = async (
  { call, rejectedInvite, acceptedInvite }: Context,
  log: Log,
) => {
  const settleAndLog = async (action: string, promise: Promise<unknown>) => {
    const result = await safelySettlePromise(promise);
    log.warn(JSON.stringify({
      teardown: action,
      outcome: result.status,
      note: result.status === 'rejected'
        ? describeError(result.error)
        : undefined,
    }));
  };

  if (call && call.getState() !== Call.State.Disconnected) {
    await settleAndLog('call.disconnect()', call.disconnect());
  }

  for (const callInvite of [rejectedInvite, acceptedInvite]) {
    if (callInvite?.getState() === CallInvite.State.Pending) {
      await settleAndLog('callInvite.reject()', callInvite.reject());
    }
  }
};

/**
 * TurboModule behavior-change suite, the part that needs an incoming call.
 */
export const useTurboModuleIncomingTest: UseTestSuite = (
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
