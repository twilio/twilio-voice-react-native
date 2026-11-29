/**
 * Tests the real `src/common.ts`, not the mock in `src/__mocks__/common.ts`.
 *
 * Every other suite calls `jest.mock('../common')`, so until this file existed
 * the module was never loaded under test and reported no coverage at all. It is
 * also the module that decides how the native module is resolved, which is the
 * behaviour the 1.8.0 release changes, so it is the last place that should go
 * unexercised.
 */

import { Constants } from '../constants';

describe('common', () => {
  /**
   * A resolved native promise, in the shape `settleNativePromise` expects.
   * Spelled out rather than imported so that this file does not depend on
   * module state that `jest.resetModules` clears between cases.
   */
  const resolvedNativePromise = () =>
    Promise.resolve({
      promiseKeyStatus: 'promiseStatusValueResolved',
      promiseKeyValue: undefined,
    });

  const createSubscription = () => ({ remove: jest.fn() });

  /**
   * A native module as the legacy architecture exposes it, without Codegen
   * emitters.
   */
  const createLegacyModule = () => ({
    __tag: 'native-module',
    voice_setExpoVersion: jest.fn(resolvedNativePromise),
  });

  const codegenEmitterKeys = [
    'onVoiceEvent',
    'onCallEvent',
    'onCallInviteEvent',
    'onCallMessageEvent',
    'onPreflightTestEvent',
  ] as const;

  /**
   * A native module as the New Architecture exposes it, with Codegen emitters.
   */
  const createCodegenModule = () => ({
    ...createLegacyModule(),
    ...(Object.fromEntries(
      codegenEmitterKeys.map((key) => [key, jest.fn(createSubscription)])
    ) as Record<typeof codegenEmitterKeys[number], jest.Mock>),
  });

  const loadCommon = (
    platform: 'android' | 'ios',
    nativeModule: unknown = createLegacyModule()
  ) => {
    const DeviceEventEmitter = { addListener: jest.fn(createSubscription) };

    jest.doMock('react-native', () => ({
      Platform: { OS: platform },
      TurboModuleRegistry: { get: jest.fn(() => nativeModule) },
      DeviceEventEmitter,
    }));

    const mod = require('../common');
    return { mod, DeviceEventEmitter };
  };

  const scopes = [
    [Constants.ScopeVoice, 'onVoiceEvent'],
    [Constants.ScopeCall, 'onCallEvent'],
    [Constants.ScopeCallInvite, 'onCallInviteEvent'],
    [Constants.ScopeCallMessage, 'onCallMessageEvent'],
    [Constants.ScopePreflightTest, 'onPreflightTestEvent'],
  ] as const;

  beforeEach(() => {
    jest.resetModules();
  });

  afterEach(() => {
    jest.dontMock('react-native');
  });

  describe.each(['android', 'ios'] as const)('on %s', (platform) => {
    it('resolves the native module from TurboModuleRegistry', () => {
      const { mod } = loadCommon(platform);
      expect(mod.NativeModule.__tag).toBe('native-module');
    });

    it('re-exports Platform', () => {
      const { mod } = loadCommon(platform);
      expect(mod.Platform.OS).toBe(platform);
    });

    describe('with Codegen emitters', () => {
      it.each(scopes)(
        'subscribes to %s through %s only',
        (scope, emitterKey) => {
          const nativeModule = createCodegenModule();
          const { mod, DeviceEventEmitter } = loadCommon(
            platform,
            nativeModule
          );
          const listener = jest.fn();

          const subscription = mod.NativeEventEmitter.addListener(
            scope,
            listener
          );

          const emitter = nativeModule[emitterKey];
          expect(emitter).toHaveBeenCalledTimes(1);
          expect(emitter).toHaveBeenCalledWith(listener);
          expect(subscription).toBe(jest.mocked(emitter).mock.results[0].value);
          codegenEmitterKeys
            .filter((key) => key !== emitterKey)
            .forEach((key) => {
              expect(nativeModule[key]).not.toHaveBeenCalled();
            });
          expect(DeviceEventEmitter.addListener).not.toHaveBeenCalled();
        }
      );
    });

    describe('without Codegen emitters', () => {
      it.each(scopes)(
        'subscribes to %s through DeviceEventEmitter',
        (scope) => {
          const { mod, DeviceEventEmitter } = loadCommon(platform);
          const listener = jest.fn();

          const subscription = mod.NativeEventEmitter.addListener(
            scope,
            listener
          );

          expect(DeviceEventEmitter.addListener).toHaveBeenCalledTimes(1);
          expect(DeviceEventEmitter.addListener).toHaveBeenCalledWith(
            scope,
            listener
          );
          expect(subscription).toBe(
            DeviceEventEmitter.addListener.mock.results[0].value
          );
        }
      );
    });
  });

  it('resolves identically on both platforms', () => {
    const android = loadCommon('android');
    jest.resetModules();
    const ios = loadCommon('ios');

    expect(android.mod.NativeModule.__tag).toStrictEqual(
      ios.mod.NativeModule.__tag
    );
  });

  it('re-exports getExpoVersion', () => {
    const { mod } = loadCommon('android');
    expect(typeof mod.getExpoVersion).toBe('function');
  });

  it('exposes setTimeout', () => {
    const { mod } = loadCommon('android');
    expect(typeof mod.setTimeout).toBe('function');
  });

  /**
   * Metro resolves imports statically, so an `expo-modules-core` import
   * anywhere reachable from this module makes the package unbundleable in a
   * bare React Native app. That is precisely the regression 1.8.0 undoes, and a
   * unit test is the cheapest place to catch it coming back.
   */
  it('does not import expo-modules-core', () => {
    const { readFileSync } = require('fs');
    const { join } = require('path');
    const source = readFileSync(join(__dirname, '..', 'common.ts'), 'utf8');

    expect(source).not.toMatch(/expo-modules-core/);
    expect(source).not.toMatch(/requireNativeModule/);
  });

  /**
   * `TurboModuleRegistry.get` returns `null` when the native code is missing.
   */
  describe.each(['android', 'ios'] as const)(
    'with no native module, on %s',
    (platform) => {
      it('throws naming the cause', () => {
        expect(() => loadCommon(platform, null)).toThrow(
          /native module could not be found/
        );
      });

      it('lists what to check', () => {
        let error: Error | undefined;
        try {
          loadCommon(platform, null);
        } catch (e) {
          error = e as Error;
        }

        expect(error).toBeDefined();
        const flat = (error as Error).message.replace(/\s+/g, ' ');
        expect(flat).toContain('was not rebuilt after adding this dependency');
        expect(flat).toContain('pod install');
        expect(flat).toContain('expo prebuild');
        expect(flat).toContain('Expo Go');
      });

      it('is an InvalidStateError', () => {
        let error: Error | undefined;
        try {
          loadCommon(platform, null);
        } catch (e) {
          error = e as Error;
        }

        expect((error as Error).name).toBe('InvalidStateError');
      });
    }
  );

  describe('recordExpoVersion', () => {
    it('records the version once per process', async () => {
      const voice_setExpoVersion = jest.fn(resolvedNativePromise);
      const { mod } = loadCommon('android', {
        __tag: 'native-module',
        voice_setExpoVersion,
      });

      await mod.recordExpoVersion();
      await mod.recordExpoVersion();

      expect(voice_setExpoVersion).toHaveBeenCalledTimes(1);
    });

    it('returns the same promise on every call', () => {
      const { mod } = loadCommon('android');
      expect(mod.recordExpoVersion()).toBe(mod.recordExpoVersion());
    });

    /**
     * The native call's argument is evaluated before any `.catch` could be
     * attached to its result, so a synchronous throw -- an unresolved binding
     * on the native module, for instance -- used to propagate straight out of
     * the `Voice` constructor, which the SDK documents as impossible.
     */
    it('swallows a synchronous throw from the native module', async () => {
      const { mod } = loadCommon('android', {
        __tag: 'native-module',
        voice_setExpoVersion: jest.fn(() => {
          throw new Error('mock synchronous native failure');
        }),
      });

      await expect(mod.recordExpoVersion()).resolves.toBeUndefined();
    });

    it('swallows a rejection from the native module', async () => {
      const { mod } = loadCommon('android', {
        __tag: 'native-module',
        voice_setExpoVersion: jest.fn(() =>
          Promise.reject(new Error('mock native failure'))
        ),
      });

      await expect(mod.recordExpoVersion()).resolves.toBeUndefined();
    });
  });
});
