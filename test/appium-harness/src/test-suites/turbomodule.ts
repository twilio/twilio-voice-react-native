import * as React from 'react';
import { Platform } from 'react-native';
import {
  AudioDevice,
  Call,
  CallInvite,
  OutgoingCallMessage,
  PreflightTest,
  RTCStats,
  TwilioErrors,
  Voice,
} from '@twilio/voice-react-native-sdk';
import type { UseTestSuite } from '../test-suites';
import { delay } from '../utilities/delay';
import { expect } from '../utilities/expect';
import { randomUuid } from '../utilities/random-uuid';
import {
  describeError,
  runSteps,
  statusFromSummary,
  summarizeResults,
  type Log,
  type Step,
} from '../utilities/run-steps';
import { safelySettlePromise } from '../utilities/safely-settle-promise';
import { waitForCallEvent, waitForVoiceEvent } from '../utilities/wait-for-event';

/**
 * The TurboModule behavior changes that need no push and no incoming call
 * (VBLOCKS-7696). See `turbomodule-incoming.ts` for the steps that need an
 * incoming call.
 *
 * The unknown-uuid steps construct SDK objects with a random uuid. The
 * constructors are `@internal`, but calling one from JavaScript reaches the
 * same native lookup that a stale object reaches, so each step checks the real
 * native rejection and the error mapper in `src/utility/nativePromise.ts`.
 *
 * The iOS speaker rejection with no call in progress is covered by
 * `select-audio-device` in `voice-api-test`, so this suite does not repeat it.
 */

const CONNECT_TIMEOUT_MS = 30_000;
const EVENT_TIMEOUT_MS = 15_000;
const AUDIO_DEVICE_SETTLE_DELAY_MS = 1_000;

/**
 * Lets the media path run before `getStats()`, so the stats report has
 * candidate pairs and a remote track to assert on.
 */
const STATS_DELAY_MS = 5_000;

const USER_DEFINED_MESSAGE = 'user-defined-message';

type Context = {
  token: string;
  voice: Voice;
  call?: Call;
};

const requireCall = ({ call }: Context): Call => {
  if (!call) {
    throw new Error('no connected call to act on');
  }
  return call;
};

/**
 * Settles `promise`, asserts that it rejected with an instance of
 * `ErrorClass`, and returns the rejection reason.
 */
const expectRejectedWith = async (
  promise: Promise<unknown>,
  ErrorClass: Function,
  label: string,
  log: Log,
): Promise<unknown> => {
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

  const error = result.status === 'rejected' ? result.error : undefined;
  expect(error, `the rejection reason of ${label}`).toBeInstanceOf(ErrorClass);
  return error;
};

const fakeAudioDevice = () =>
  new AudioDevice({
    uuid: randomUuid(),
    type: AudioDevice.Type.Speaker,
    nativeType: 'harness-unknown-device',
    name: 'harness unknown device',
  } as ConstructorParameters<typeof AudioDevice>[0]);

const fakeCallInvite = () =>
  new CallInvite(
    {
      uuid: randomUuid(),
      callSid: 'CA00000000000000000000000000000000',
      customParameters: {},
      from: 'client:harness-unknown-caller',
      to: 'client:harness-unknown-callee',
    } as ConstructorParameters<typeof CallInvite>[0],
    CallInvite.State.Pending,
  );

const fakeCall = (uuid: string) =>
  new Call({
    uuid,
    customParameters: {},
  } as ConstructorParameters<typeof Call>[0]);

const VALID_MESSAGE = {
  content: { harness: 'turbomodule-test' },
  contentType: 'application/json',
  messageType: USER_DEFINED_MESSAGE,
};

const STEPS: Array<Step<Context>> = [
  {
    name: 'audio-device-select-unknown-uuid',
    description:
      'AudioDevice.select() rejects with an InvalidStateError when no native ' +
      'audio device matches the uuid. 1.8 resolved and discarded the failure',
    run: async (_context, log) => {
      await expectRejectedWith(
        fakeAudioDevice().select(),
        TwilioErrors.InvalidStateError,
        'select() of an unknown audio device',
        log,
      );
    },
  },
  {
    name: 'call-invite-accept-unknown-uuid',
    description:
      'CallInvite.accept() rejects with an InvalidStateError when no native ' +
      'call invite matches the uuid. 1.8 never settled on iOS, and rejected ' +
      'with an InvalidArgumentError on Android',
    run: async (_context, log) => {
      await expectRejectedWith(
        fakeCallInvite().accept(),
        TwilioErrors.InvalidStateError,
        'accept() of an unknown call invite',
        log,
      );
    },
  },
  {
    name: 'call-invite-reject-unknown-uuid',
    description:
      'CallInvite.reject() rejects with an InvalidStateError when no native ' +
      'call invite matches the uuid. 1.8 resolved and discarded the failure',
    run: async (_context, log) => {
      await expectRejectedWith(
        fakeCallInvite().reject(),
        TwilioErrors.InvalidStateError,
        'reject() of an unknown call invite',
        log,
      );
    },
  },
  {
    name: 'call-invite-send-message-unknown-uuid',
    description:
      'CallInvite.sendMessage() rejects with an InvalidStateError when no ' +
      'native call invite matches the uuid',
    run: async (_context, log) => {
      await expectRejectedWith(
        fakeCallInvite().sendMessage(VALID_MESSAGE),
        TwilioErrors.InvalidStateError,
        'sendMessage() on an unknown call invite',
        log,
      );
    },
  },
  {
    name: 'call-invite-is-valid',
    description:
      'CallInvite.isValid() resolves true without a native call. 1.8 ' +
      'rejected on Android, which did not implement the native method',
    run: async () => {
      expect(await fakeCallInvite().isValid(), 'isValid()').toBe(true);
    },
  },
  {
    name: 'call-methods-unknown-uuid',
    description:
      'every Call method that reaches native code rejects with an ' +
      'InvalidStateError when no native call matches a well-formed uuid. ' +
      '1.8 rejected with an InvalidArgumentError on Android',
    run: async (_context, log) => {
      const call = fakeCall(randomUuid());

      const methods: Array<[string, () => Promise<unknown>]> = [
        ['disconnect()', () => call.disconnect()],
        ['getStats()', () => call.getStats()],
        ['hold(true)', () => call.hold(true)],
        ['mute(true)', () => call.mute(true)],
        ['postFeedback()', () =>
          call.postFeedback(Call.Score.Five, Call.Issue.NotReported)],
        ['sendDigits("1")', () => call.sendDigits('1')],
        ['sendMessage()', () => call.sendMessage(VALID_MESSAGE)],
      ];

      // Collected, so one regressed method does not hide the others.
      const failures: string[] = [];
      for (const [label, invoke] of methods) {
        try {
          await expectRejectedWith(
            invoke(),
            TwilioErrors.InvalidStateError,
            label,
            log,
          );
        } catch (error) {
          failures.push(`${label}: ${describeError(error)}`);
        }
      }

      expect(failures, 'Call methods not rejecting with InvalidStateError')
        .toHaveLength(0);
    },
  },
  {
    name: 'call-malformed-uuid',
    description:
      'a Call method on a uuid that is not a UUID string rejects with an ' +
      'InvalidArgumentError on Android, which parses the uuid, and with an ' +
      'InvalidStateError on iOS, which only looks the uuid up',
    run: async (_context, log) => {
      await expectRejectedWith(
        fakeCall('not-a-uuid').mute(true),
        Platform.OS === 'android'
          ? TwilioErrors.InvalidArgumentError
          : TwilioErrors.InvalidStateError,
        'mute(true) on a malformed uuid',
        log,
      );
    },
  },
  {
    name: 'call-scope-connected',
    description:
      'an outgoing call raises Call.Event.Connected through the Call scope',
    run: async (context, log) => {
      const call = await context.voice.connect(context.token);
      context.call = call;

      Object.values(Call.Event).forEach((eventName) => {
        call.on(eventName, (...args: any[]) => {
          log.info(JSON.stringify({ eventName, args }));
        });
      });

      if (call.getState() !== Call.State.Connected) {
        const didConnect = await waitForCallEvent(
          call,
          Call.Event.Connected,
          CONNECT_TIMEOUT_MS,
        );
        expect(didConnect, 'Call.Event.Connected was raised').toBe(true);
      }

      log.info(JSON.stringify({ callSid: call.getSid() }));
    },
  },
  // TODO: VBLOCKS-7358 - in-call audio device selection is not verified on
  // Android yet.
  {
    name: 'voice-scope-audio-devices-updated',
    description:
      'selecting a different audio device during the call raises ' +
      'Voice.Event.AudioDevicesUpdated through the Voice scope',
    platforms: ['ios'],
    run: async (context, log) => {
      requireCall(context);
      const { voice } = context;

      const { audioDevices, selectedDevice } = await voice.getAudioDevices();
      const target = audioDevices.find(
        (audioDevice) => audioDevice.uuid !== selectedDevice?.uuid,
      );

      log.info(JSON.stringify({
        audioDevices: audioDevices.map(({ name, type }) => ({ name, type })),
        selected: selectedDevice?.name,
        target: target?.name,
      }));

      expect(target, 'an audio device other than the selected one')
        .toBeDefined();

      // Restored in a `finally`, because audio routing outlives the suite.
      try {
        const updated = waitForVoiceEvent(
          voice,
          Voice.Event.AudioDevicesUpdated,
          EVENT_TIMEOUT_MS,
        );

        await (target as AudioDevice).select();

        const args = await updated;
        expect(args, 'Voice.Event.AudioDevicesUpdated was raised')
          .not.toBeNull();
      } finally {
        if (selectedDevice) {
          await safelySettlePromise(selectedDevice.select());
          await delay(AUDIO_DEVICE_SETTLE_DELAY_MS);
        }
      }
    },
  },
  {
    name: 'rtcstats-field-spellings',
    description:
      'getStats() during the call holds numbers in requestsReceived, ' +
      'responsesReceived and bytesReceived, and leaves the deprecated ' +
      'misspelled fields undefined, because no native layer emits them',
    run: async (context, log) => {
      const call = requireCall(context);

      await delay(STATS_DELAY_MS);
      // TODO: VBLOCKS-7113 - both native layers resolve with one report per
      // peer connection, not the single report that the return type declares.
      const reports = (await call.getStats()) as unknown as
        RTCStats.StatsReport[];

      const pairs = reports
        .flatMap((report) => report.iceCandidatePairStats)
        .map((pair) => ({
          requestsReceived: pair.requestsReceived,
          responsesReceived: pair.responsesReceived,
          requestsReceieved: pair.requestsReceieved,
          responsesRecieved: pair.responsesRecieved,
        }));
      const tracks = reports
        .flatMap((report) => report.remoteAudioTrackStats)
        .map((track) => ({
          bytesReceived: track.bytesReceived,
          bytesRecieved: track.bytesRecieved,
        }));

      log.info(JSON.stringify({ pairs, tracks }));

      expect(pairs.length > 0, 'the report has an ICE candidate pair')
        .toBe(true);
      expect(tracks.length > 0, 'the report has a remote audio track')
        .toBe(true);

      pairs.forEach((pair, index) => {
        const label = `iceCandidatePairStats[${index}]`;
        expect(pair.requestsReceived, `${label}.requestsReceived`)
          .toBeTypeOf('number');
        expect(pair.responsesReceived, `${label}.responsesReceived`)
          .toBeTypeOf('number');
        expect(pair.requestsReceieved, `${label}.requestsReceieved`)
          .toBeUndefined();
        expect(pair.responsesRecieved, `${label}.responsesRecieved`)
          .toBeUndefined();
      });

      tracks.forEach((track, index) => {
        const label = `remoteAudioTrackStats[${index}]`;
        expect(track.bytesReceived, `${label}.bytesReceived`)
          .toBeTypeOf('number');
        expect(track.bytesRecieved, `${label}.bytesRecieved`)
          .toBeUndefined();
      });
    },
  },
  {
    name: 'call-message-scope-sent',
    description:
      'a call message sent on the call raises OutgoingCallMessage.Event.Sent ' +
      'through the CallMessage scope',
    run: async (context, log) => {
      const call = requireCall(context);

      const outgoingCallMessage = await call.sendMessage(VALID_MESSAGE);

      const outcome = await new Promise<string>((resolve) => {
        const timeoutId = setTimeout(() => resolve('timeout'), EVENT_TIMEOUT_MS);
        outgoingCallMessage.on(OutgoingCallMessage.Event.Sent, () => {
          clearTimeout(timeoutId);
          resolve('sent');
        });
        outgoingCallMessage.on(OutgoingCallMessage.Event.Failure, (error) => {
          clearTimeout(timeoutId);
          resolve(`failure: ${describeError(error)}`);
        });
      });

      log.info(JSON.stringify({ outcome }));
      expect(outcome, 'the call message outcome').toBe('sent');
    },
  },
  {
    name: 'call-scope-disconnected',
    description:
      'call.disconnect() raises Call.Event.Disconnected through the Call scope',
    run: async (context) => {
      const call = requireCall(context);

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
  {
    name: 'preflight-test-scope-connected',
    description:
      'a preflight test raises PreflightTest.Event.Connected through the ' +
      'PreflightTest scope',
    run: async ({ token, voice }, log) => {
      const preflightTest = await voice.runPreflight(token);

      // Bound right after `runPreflight` resolves, because the constructor
      // flushes buffered native events on the next tick.
      const connected = new Promise<boolean>((resolve) => {
        const timeoutId = setTimeout(() => resolve(false), CONNECT_TIMEOUT_MS);
        preflightTest.on(PreflightTest.Event.Connected, () => {
          clearTimeout(timeoutId);
          resolve(true);
        });
      });

      const didConnect = await connected;

      log.info(JSON.stringify({ didConnect }));

      // Stopped either way, so the next suite does not start beside it.
      await safelySettlePromise(preflightTest.stop());

      expect(didConnect, 'PreflightTest.Event.Connected was raised')
        .toBe(true);
    },
  },
];

/**
 * TurboModule behavior-change suite, the part that needs no incoming call.
 */
export const useTurboModuleTest: UseTestSuite = (
  token,
  { voice },
  { log },
  setTestStatus,
) => {
  const perform = React.useCallback(async () => {
    setTestStatus('in-progress');

    const context: Context = { token, voice };

    const results = await runSteps(STEPS, context, log);

    // A step that failed mid-call leaves the call up.
    if (context.call && context.call.getState() !== Call.State.Disconnected) {
      await safelySettlePromise(context.call.disconnect());
    }

    setTestStatus(statusFromSummary(summarizeResults(results, log)));
  }, [token, voice, log, setTestStatus]);

  return { perform };
};
