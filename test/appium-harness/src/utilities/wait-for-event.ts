import type { Call, CallInvite, Voice } from '@twilio/voice-react-native-sdk';

/**
 * Event-race helpers shared by the test suites.
 *
 * Every suite that drives a call ends up needing the same shape: bind a
 * listener, race it against a deadline, and always unbind. Getting the unbind
 * wrong leaks a listener onto an object that outlives the suite - `Voice` in
 * particular is created once per app launch and shared by every suite - so this
 * lives in one place rather than being reimplemented per suite.
 */

/**
 * Races a call event against a timeout. Resolves `true` if the event landed
 * first, `false` on timeout. Always unbinds its listener.
 */
export const waitForCallEvent = (
  call: Call,
  eventName: Call.Event,
  timeoutMs: number,
): Promise<boolean> => new Promise((resolve) => {
  let settled = false;

  const settle = (didRaise: boolean) => {
    if (settled) {
      return;
    }
    settled = true;
    clearTimeout(timeoutId);
    call.off(eventName, onEvent);
    resolve(didRaise);
  };

  const timeoutId = setTimeout(() => settle(false), timeoutMs);

  function onEvent() {
    settle(true);
  }

  call.on(eventName, onEvent);
});

/**
 * Races a voice event against a timeout. Resolves with the arguments the event
 * carried, or `null` on timeout. Always unbinds its listener.
 *
 * Unbinding matters more here than for a call: the `Voice` object is shared
 * across every suite for the lifetime of the app, so a leaked listener would
 * still be attached the next time a different suite runs.
 */
export const waitForVoiceEvent = (
  voice: Voice,
  eventName: Voice.Event,
  timeoutMs: number,
): Promise<any[] | null> => new Promise((resolve) => {
  let settled = false;

  const settle = (args: any[] | null) => {
    if (settled) {
      return;
    }
    settled = true;
    clearTimeout(timeoutId);
    voice.off(eventName, onEvent);
    resolve(args);
  };

  const timeoutId = setTimeout(() => settle(null), timeoutMs);

  function onEvent(...args: any[]) {
    settle(args);
  }

  voice.on(eventName, onEvent);
});

/**
 * Binds and unbinds a `CallInvite` listener by event name.
 *
 * `Call`, `Voice`, `OutgoingCallMessage` and `PreflightTest` all declare a
 * generic `on(event, listener)` overload; `CallInvite` does not, so a value of
 * type `CallInvite.Event` matches none of its overloads. These two casts are
 * the whole workaround, and work at runtime because the underlying emitter
 * does not care.
 *
 * TODO: VBLOCKS-7135 - add the generic overload and `Listener.Generic` to
 * `CallInvite`, then drop these casts.
 */
type LooseListener = (...args: any[]) => void;

export const onInvite = (
  callInvite: CallInvite,
  eventName: CallInvite.Event,
  listener: LooseListener,
) => {
  (callInvite.on as unknown as (e: string, l: LooseListener) => void)(
    eventName,
    listener,
  );
};

export const offInvite = (
  callInvite: CallInvite,
  eventName: CallInvite.Event,
  listener: LooseListener,
) => {
  (callInvite.off as unknown as (e: string, l: LooseListener) => void)(
    eventName,
    listener,
  );
};

/**
 * Waits for one `CallInvite` event, resolving with its arguments or `null` on
 * timeout. Always unbinds.
 */
export const waitForInviteEvent = (
  callInvite: CallInvite,
  eventName: CallInvite.Event,
  timeoutMs: number,
): Promise<any[] | null> => new Promise((resolve) => {
  let settled = false;

  const settle = (args: any[] | null) => {
    if (settled) {
      return;
    }
    settled = true;
    clearTimeout(timeoutId);
    offInvite(callInvite, eventName, onEvent);
    resolve(args);
  };

  const timeoutId = setTimeout(() => settle(null), timeoutMs);

  function onEvent(...args: any[]) {
    settle(args);
  }

  onInvite(callInvite, eventName, onEvent);
});
