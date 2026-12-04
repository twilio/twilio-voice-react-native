import * as React from 'react';
import { NativeModules, Platform } from 'react-native';
import {
  Call,
  CallInvite,
  CallKit,
  Voice,
} from '@twilio/voice-react-native-sdk';
import type { UseTestSuite } from '../test-suites';
import { delay } from '../utilities/delay';
import { expect } from '../utilities/expect';
import {
  runSteps,
  statusFromSummary,
  summarizeResults,
  type Step,
} from '../utilities/run-steps';
import {
  safelySettlePromise,
  type PromiseResult,
} from '../utilities/safely-settle-promise';
import { waitForCallEvent, waitForVoiceEvent } from '../utilities/wait-for-event';

/**
 * VBLOCKS-7712 spike. The device rings itself, so no outside caller is needed.
 *
 * The token must carry a push credential for this app and an outgoing TwiML
 * App that dials the caller's own `From` identity back. The vendor
 * `mint-voice-token` variant `ftl-self-call` mints that token.
 *
 * The RN SDK reports both the outgoing call and the incoming call to CallKit.
 * The default CallKit configuration allows one call group, so answering the
 * incoming call may end the outgoing call. This suite sets the limit first,
 * and logs the hold state of both calls to show what CallKit did.
 */

const EVENT_TIMEOUT_MS = 15_000;
const CALL_INVITE_TIMEOUT_MS = 30_000;
const ACCEPT_TIMEOUT_MS = 30_000;
const CONNECTED_HOLD_MS = 5_000;
const SETTLE_DELAY_MS = 2_000;
const NATIVE_ANSWER_TIMEOUT_MS = 90_000;
const NATIVE_END_TIMEOUT_MS = 120_000;

const CALLKIT_DEFAULT_MAXIMUM_CALL_GROUPS = 1;
const CALLKIT_SELF_CALL_MAXIMUM_CALL_GROUPS = 2;

type State = {
  outgoingCall?: Call;
  callInvite?: CallInvite;
  incomingCall?: Call;
  outgoingConnected?: Promise<boolean>;
  /**
   * Kept so teardown can disconnect a Call that `accept` yields after the
   * `accept-invite` step stops waiting.
   */
  pendingAccept?: Promise<PromiseResult<Call, unknown>>;
  /**
   * Bound as soon as the invite arrives, so a native CallKit answer that comes
   * before the next step starts is not missed.
   */
  accepted?: Promise<Call>;
  /** Set once the native-only outgoing leg is placed. */
  rawOutgoingPlaced?: boolean;
};

type RawCallState = {
  state: 'none' | 'connecting' | 'ringing' | 'connected' | 'disconnected';
  sid: string | null;
  error: string | null;
};

/**
 * The test app's `SelfCallTrigger` native module. It places the outgoing leg
 * with the native Voice SDK directly, so CallKit only ever sees the incoming
 * call. Only the iOS test app has it.
 */
type SelfCallTriggerModule = {
  connect: (token: string) => Promise<string>;
  getState: () => Promise<RawCallState>;
  disconnect: () => Promise<void>;
};

const selfCallTrigger = NativeModules.SelfCallTrigger as
  | SelfCallTriggerModule
  | undefined;

const RAW_POLL_MS = 500;

const waitForRawState = async (
  wanted: RawCallState['state'],
  timeoutMs: number,
): Promise<RawCallState> => {
  const deadline = Date.now() + timeoutMs;
  let current = await selfCallTrigger!.getState();
  while (current.state !== wanted && Date.now() < deadline) {
    await delay(RAW_POLL_MS);
    current = await selfCallTrigger!.getState();
  }
  return current;
};

type Context = {
  voice: Voice;
  token: string;
  callKitMaximumCallGroups: number;
  state: State;
};

/**
 * Native applies only the keys present, so a partial object is enough. The
 * setting replaces the native CXProvider for the rest of the app process.
 */
const setCallKitMaximumCallGroups = (voice: Voice, groups: number) =>
  voice.setCallKitConfiguration({
    callKitMaximumCallGroups: groups,
  } as CallKit.ConfigurationOptions);

const describeCall = (call: Call | undefined) =>
  call
    ? {
        sid: call.getSid(),
        state: call.getState(),
        isOnHold: call.isOnHold(),
      }
    : null;

const STEPS: Array<Step<Context>> = [
  {
    name: 'set-callkit-configuration',
    description:
      'set the CallKit call group limit explicitly, so an earlier suite in ' +
      'the same app process cannot change it',
    platforms: ['ios'],
    run: async ({ voice, callKitMaximumCallGroups }, log) => {
      log.info(JSON.stringify({ callKitMaximumCallGroups }));
      await setCallKitMaximumCallGroups(voice, callKitMaximumCallGroups);
    },
  },
  {
    name: 'initialize-push-registry',
    description: 'iOS needs a PushKit device token before register',
    platforms: ['ios'],
    run: async ({ voice }) => {
      await voice.initializePushRegistry();
    },
  },
  {
    name: 'register',
    description: 'register resolves and Voice.Event.Registered is raised',
    run: async ({ voice, token }, log) => {
      const registered = waitForVoiceEvent(
        voice,
        Voice.Event.Registered,
        EVENT_TIMEOUT_MS,
      );
      await voice.register(token);
      const args = await registered;
      log.info(JSON.stringify({ registeredEventRaised: args !== null }));
      expect(args, 'Voice.Event.Registered').not.toBeNull();
    },
  },
  {
    name: 'connect-to-self',
    description:
      'an outgoing call with no params rings this device back as a ' +
      'CallInvite',
    run: async ({ voice, token, state }, log) => {
      await delay(SETTLE_DELAY_MS);

      const invited = waitForVoiceEvent(
        voice,
        Voice.Event.CallInvite,
        CALL_INVITE_TIMEOUT_MS,
      );

      state.outgoingCall = await voice.connect(token);
      state.outgoingConnected = waitForCallEvent(
        state.outgoingCall,
        Call.Event.Connected,
        CALL_INVITE_TIMEOUT_MS + ACCEPT_TIMEOUT_MS,
      );

      const args = await invited;
      state.callInvite = args ? (args[0] as CallInvite) : undefined;
      const invite = state.callInvite;
      if (invite) {
        state.accepted = new Promise((resolve) => {
          invite.on(CallInvite.Event.Accepted, resolve);
        });
      }

      log.info(JSON.stringify({
        outgoingCall: describeCall(state.outgoingCall),
        callInviteReceived: state.callInvite !== undefined,
        callInviteFrom: state.callInvite?.getFrom(),
        callInviteTo: state.callInvite?.getTo(),
      }));

      expect(state.callInvite, 'Voice.Event.CallInvite').toBeDefined();
    },
  },
  {
    name: 'accept-invite',
    description: 'callInvite.accept resolves with a Call',
    run: async ({ state }, log) => {
      expect(state.callInvite, 'the CallInvite').toBeDefined();

      state.pendingAccept = safelySettlePromise(state.callInvite!.accept());
      const result = await Promise.race([
        state.pendingAccept,
        delay(ACCEPT_TIMEOUT_MS).then(() => ({ status: 'timeout' as const })),
      ]);

      if (result.status === 'resolved') {
        state.incomingCall = result.value;
      }

      log.info(JSON.stringify({
        accept: result.status,
        ...(result.status === 'rejected' ? { error: String(result.error) } : {}),
        incomingCall: describeCall(state.incomingCall),
      }));

      expect(result.status, 'callInvite.accept').toBe('resolved');
    },
  },
  {
    name: 'both-calls-connected',
    description:
      'the outgoing call raises Connected once the incoming call is ' +
      'answered, and both calls stay up while CallKit holds two calls',
    run: async ({ state }, log) => {
      const outgoingConnected = await state.outgoingConnected;

      const outgoingDisconnected = waitForCallEvent(
        state.outgoingCall!,
        Call.Event.Disconnected,
        CONNECTED_HOLD_MS,
      );
      const incomingDisconnected = waitForCallEvent(
        state.incomingCall!,
        Call.Event.Disconnected,
        CONNECTED_HOLD_MS,
      );
      const [outgoingDropped, incomingDropped] = await Promise.all([
        outgoingDisconnected,
        incomingDisconnected,
      ]);

      log.info(JSON.stringify({
        outgoingConnected,
        outgoingDropped,
        incomingDropped,
        outgoingCall: describeCall(state.outgoingCall),
        incomingCall: describeCall(state.incomingCall),
      }));

      expect(outgoingConnected, 'outgoing Call.Event.Connected').toBe(true);
      expect(outgoingDropped, 'outgoing call ended early').toBe(false);
      expect(incomingDropped, 'incoming call ended early').toBe(false);
    },
  },
  {
    name: 'hang-up-ends-both',
    description:
      'disconnecting the incoming call ends the dial, so the outgoing call ' +
      'also raises Disconnected',
    run: async ({ state }, log) => {
      const outgoingDisconnected = waitForCallEvent(
        state.outgoingCall!,
        Call.Event.Disconnected,
        EVENT_TIMEOUT_MS,
      );
      await state.incomingCall!.disconnect();
      const outgoingEnded = await outgoingDisconnected;

      log.info(JSON.stringify({
        outgoingEnded,
        outgoingCall: describeCall(state.outgoingCall),
      }));

      expect(outgoingEnded, 'outgoing Call.Event.Disconnected').toBe(true);
    },
  },
  {
    name: 'unregister',
    description: 'unregister resolves',
    run: async ({ voice, token }) => {
      await delay(SETTLE_DELAY_MS);
      await voice.unregister(token);
    },
  },
];

const stepNamed = (name: string): Step<Context> => {
  const step = STEPS.find((candidate) => candidate.name === name);
  if (!step) {
    throw new Error(`No step named ${name}`);
  }
  return step;
};

/**
 * The UI test `testIncomingSelfCallNativeControls` answers from the CallKit
 * banner, and starts the hang-up once `await-native-end` is logged as running.
 *
 * The outgoing leg goes through the `SelfCallTrigger` native module and not
 * `voice.connect`. With `voice.connect`, CallKit held an outgoing call that
 * stayed "connecting" for the whole ring, and iOS 27.2.1 never showed the
 * incoming call's answer UI.
 */
const NATIVE_STEPS: Array<Step<Context>> = [
  stepNamed('set-callkit-configuration'),
  stepNamed('initialize-push-registry'),
  stepNamed('register'),
  {
    name: 'connect-to-self-without-callkit',
    description:
      'the native-only outgoing leg rings this device back as a CallInvite',
    platforms: ['ios'],
    run: async ({ voice, token, state }, log) => {
      expect(selfCallTrigger, 'the SelfCallTrigger native module').toBeDefined();
      await delay(SETTLE_DELAY_MS);

      const invited = waitForVoiceEvent(
        voice,
        Voice.Event.CallInvite,
        CALL_INVITE_TIMEOUT_MS,
      );

      await selfCallTrigger!.connect(token);
      state.rawOutgoingPlaced = true;

      const args = await invited;
      state.callInvite = args ? (args[0] as CallInvite) : undefined;
      const invite = state.callInvite;
      if (invite) {
        state.accepted = new Promise((resolve) => {
          invite.on(CallInvite.Event.Accepted, resolve);
        });
      }

      log.info(JSON.stringify({
        rawOutgoingCall: await selfCallTrigger!.getState(),
        callInviteReceived: state.callInvite !== undefined,
        callInviteFrom: state.callInvite?.getFrom(),
      }));

      expect(state.callInvite, 'Voice.Event.CallInvite').toBeDefined();
    },
  },
  {
    name: 'await-native-answer',
    description:
      'the UI test answers from the CallKit banner, and ' +
      'CallInvite.Event.Accepted carries a Call',
    platforms: ['ios'],
    run: async ({ state }, log) => {
      expect(state.accepted, 'the CallInvite').toBeDefined();

      const call = await Promise.race([
        state.accepted!,
        delay(NATIVE_ANSWER_TIMEOUT_MS).then(() => null),
      ]);
      if (call) {
        state.incomingCall = call;
      }

      log.info(JSON.stringify({
        nativeAnswer: call !== null,
        incomingCall: describeCall(state.incomingCall),
      }));

      expect(call, 'CallInvite.Event.Accepted').not.toBeNull();
    },
  },
  {
    name: 'both-legs-connected',
    description:
      'the native-only outgoing leg connects once the incoming call is ' +
      'answered, and the incoming call stays up',
    platforms: ['ios'],
    run: async ({ state }, log) => {
      const rawOutgoingCall = await waitForRawState(
        'connected',
        ACCEPT_TIMEOUT_MS,
      );
      const incomingDropped = await waitForCallEvent(
        state.incomingCall!,
        Call.Event.Disconnected,
        CONNECTED_HOLD_MS,
      );

      log.info(JSON.stringify({
        rawOutgoingCall,
        incomingDropped,
        incomingCall: describeCall(state.incomingCall),
      }));

      expect(rawOutgoingCall.state, 'native-only outgoing leg').toBe('connected');
      expect(incomingDropped, 'incoming call ended early').toBe(false);
    },
  },
  {
    name: 'await-native-end',
    description:
      'the UI test taps End in the CallKit call UI, the incoming call raises ' +
      'Disconnected, and the native-only outgoing leg ends',
    platforms: ['ios'],
    run: async ({ state }, log) => {
      const startedAt = Date.now();
      const incomingEnded = await waitForCallEvent(
        state.incomingCall!,
        Call.Event.Disconnected,
        NATIVE_END_TIMEOUT_MS,
      );
      const incoming = { ended: incomingEnded, afterMs: Date.now() - startedAt };
      const rawOutgoingCall = await waitForRawState(
        'disconnected',
        EVENT_TIMEOUT_MS,
      );

      log.info(JSON.stringify({
        incoming,
        rawOutgoingCall,
        incomingCall: describeCall(state.incomingCall),
      }));

      expect(incoming.ended, 'incoming Call.Event.Disconnected').toBe(true);
      expect(rawOutgoingCall.state, 'native-only outgoing leg').toBe('disconnected');
    },
  },
  stepNamed('unregister'),
];

/**
 * The control run sets the native default of one call group, and shows
 * whether raising the limit is needed at all.
 */
const makeIncomingSelfCallTest = (
  callKitMaximumCallGroups: number,
  steps: Array<Step<Context>> = STEPS,
): UseTestSuite => (
  token,
  { voice },
  { log },
  setTestStatus,
) => {
  const perform = React.useCallback(async () => {
    setTestStatus('in-progress');

    const eventLoggers = Object.values(Voice.Event).map((eventName) => {
      const listener = (...args: any[]) => {
        log.info(JSON.stringify({ eventName, args }));
      };
      voice.on(eventName, listener);
      return { eventName, listener };
    });

    const state: State = {};
    const results = await runSteps(
      steps,
      { voice, token, callKitMaximumCallGroups, state },
      log,
    );

    // Never leave a live call, a registration or a CallKit change behind for
    // the next suite.
    if (!state.incomingCall && state.pendingAccept) {
      const accepted = await Promise.race([
        state.pendingAccept,
        delay(EVENT_TIMEOUT_MS).then(() => null),
      ]);
      if (accepted?.status === 'resolved') {
        state.incomingCall = accepted.value;
      }
    }
    // A CallKit answer can arrive after `await-native-answer` stops waiting.
    if (!state.incomingCall && state.accepted) {
      const call = await Promise.race([
        state.accepted,
        delay(EVENT_TIMEOUT_MS).then(() => null),
      ]);
      if (call) {
        state.incomingCall = call;
      }
    }
    for (const call of [state.incomingCall, state.outgoingCall]) {
      if (call && call.getState() !== Call.State.Disconnected) {
        await safelySettlePromise(call.disconnect());
      }
    }
    if (state.rawOutgoingPlaced) {
      await safelySettlePromise(selfCallTrigger!.disconnect());
    }
    if (state.callInvite && !state.pendingAccept && !state.incomingCall) {
      await safelySettlePromise(state.callInvite.reject());
    }
    await Promise.race([
      safelySettlePromise(voice.unregister(token)),
      delay(EVENT_TIMEOUT_MS),
    ]);
    if (Platform.OS === 'ios') {
      await safelySettlePromise(
        setCallKitMaximumCallGroups(voice, CALLKIT_DEFAULT_MAXIMUM_CALL_GROUPS),
      );
    }

    eventLoggers.forEach(({ eventName, listener }) => {
      voice.off(eventName, listener);
    });

    const { failed, blocked } = summarizeResults(results, log);
    setTestStatus(statusFromSummary({ failed, blocked }));
  }, [token, voice, log, setTestStatus]);

  return { perform };
};

export const useIncomingSelfCallTest = makeIncomingSelfCallTest(
  CALLKIT_SELF_CALL_MAXIMUM_CALL_GROUPS,
);
export const useIncomingSelfCallDefaultCallKitTest = makeIncomingSelfCallTest(
  CALLKIT_DEFAULT_MAXIMUM_CALL_GROUPS,
);
export const useIncomingSelfCallNativeTest = makeIncomingSelfCallTest(
  CALLKIT_DEFAULT_MAXIMUM_CALL_GROUPS,
  NATIVE_STEPS,
);
