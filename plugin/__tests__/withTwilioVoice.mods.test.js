/**
 * Covers the Android manifest mods, the iOS mods and the plugin options.
 */

const withTwilioVoice = require('../withTwilioVoice');

const baseConfig = (props, extra = {}) =>
  withTwilioVoice({ name: 't', slug: 't', ...extra }, props);

const runMod = async (config, platform, name, modResults) => {
  const mod = config.mods?.[platform]?.[name];
  if (!mod) {
    throw new Error(`mod ${platform}.${name} not registered`);
  }
  const out = await mod({ ...config, modResults, modRequest: {} });
  return out.modResults;
};

const emptyManifest = () => ({
  manifest: {
    application: [{ $: { 'android:name': '.MainApplication' } }],
  },
});

const metaDataByName = (manifest) =>
  Object.fromEntries(
    (manifest.manifest.application[0]['meta-data'] || []).map(({ $ }) => [
      $['android:name'],
      $['android:value'],
    ])
  );

const WINDOW_FLAGS = 'com.twilio.voice.launcher_window_flags';
const PERMISSION_PROMPT = 'com.twilio.voice.launcher_permission_prompt';

/**
 * The Gradle mods were removed after a real Expo 52 prebuild showed that Expo's
 * own `android.googleServicesFile` handling already adds both the
 * google-services classpath and the plugin. Ours early-returned and did
 * nothing, while still carrying a throw path if a template ever lacked the
 * anchor they searched for. Setting `android.googleServicesFile` in app config
 * is now a documented requirement instead.
 */

describe('Info.plist', () => {
  it('sets the microphone usage description and both background modes', async () => {
    const out = await runMod(baseConfig(), 'ios', 'infoPlist', {});
    expect(out.NSMicrophoneUsageDescription).toBe(
      'This app uses the microphone for voice calls.'
    );
    expect(out.UIBackgroundModes.sort()).toStrictEqual(['audio', 'voip']);
  });

  it('honours a custom microphone usage description', async () => {
    const out = await runMod(
      baseConfig({ microphoneUsageDescription: 'Custom reason' }),
      'ios',
      'infoPlist',
      {}
    );
    expect(out.NSMicrophoneUsageDescription).toBe('Custom reason');
  });

  it('does not overwrite a usage description the app already set', async () => {
    const out = await runMod(baseConfig(), 'ios', 'infoPlist', {
      NSMicrophoneUsageDescription: 'App owns this string',
    });
    expect(out.NSMicrophoneUsageDescription).toBe('App owns this string');
  });

  it('unions background modes rather than replacing them', async () => {
    const out = await runMod(baseConfig(), 'ios', 'infoPlist', {
      UIBackgroundModes: ['fetch', 'audio'],
    });
    expect(out.UIBackgroundModes.sort()).toStrictEqual([
      'audio',
      'fetch',
      'voip',
    ]);
  });

  it('is idempotent', async () => {
    const once = await runMod(baseConfig(), 'ios', 'infoPlist', {});
    const twice = await runMod(baseConfig(), 'ios', 'infoPlist', once);
    expect(twice.UIBackgroundModes.sort()).toStrictEqual(['audio', 'voip']);
  });
});

describe('entitlements', () => {
  let warn;

  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
  });

  /**
   * The severe case is a release build that silently registers its VoIP token
   * against the APNs sandbox: it builds, `Voice.register()` resolves, and
   * incoming calls never arrive. Nothing at runtime reports it, so the only
   * place it can be caught is the prebuild output.
   */
  it('defaults aps-environment to development and says so', async () => {
    const out = await runMod(baseConfig(), 'ios', 'entitlements', {});
    expect(out['aps-environment']).toBe('development');

    expect(warn).toHaveBeenCalledTimes(1);
    const flat = warn.mock.calls[0][0].replace(/\s+/g, ' ');
    expect(flat).toContain('defaulting to "development"');
    expect(flat).toContain('"aps-environment": "production"');
    expect(flat).toContain('"apsEnvironment": "production"');
  });

  it('honours a custom apsEnvironment without warning', async () => {
    const out = await runMod(
      baseConfig({ apsEnvironment: 'production' }),
      'ios',
      'entitlements',
      {}
    );
    expect(out['aps-environment']).toBe('production');
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not overwrite a value the app already set', async () => {
    const out = await runMod(baseConfig(), 'ios', 'entitlements', {
      'aps-environment': 'production',
    });
    expect(out['aps-environment']).toBe('production');
    expect(warn).not.toHaveBeenCalled();
  });

  it('honours ios.entitlements from app config', async () => {
    const out = await runMod(
      baseConfig(undefined, {
        ios: { entitlements: { 'aps-environment': 'production' } },
      }),
      'ios',
      'entitlements',
      {}
    );
    expect(out['aps-environment']).toBe('production');
    expect(warn).not.toHaveBeenCalled();
  });

  it('prefers app config over the plugin prop', async () => {
    const out = await runMod(
      baseConfig(
        { apsEnvironment: 'development' },
        { ios: { entitlements: { 'aps-environment': 'production' } } }
      ),
      'ios',
      'entitlements',
      {}
    );
    expect(out['aps-environment']).toBe('production');
  });
});

describe('Expo SDK version recorded at build time', () => {
  /**
   * An incoming call on Android runs no JavaScript before the native layer
   * emits its first insights event, so the version reported from `Voice` is
   * absent on that path. These mods bake it into the built application
   * instead.
   */
  it('adds the Android manifest meta-data', async () => {
    const out = await runMod(
      baseConfig(undefined, { sdkVersion: '52.0.0' }),
      'android',
      'manifest',
      emptyManifest()
    );
    expect(metaDataByName(out)['com.twilio.voice.expo_version']).toBe('52.0.0');
  });

  it('adds no version to the manifest when the sdk version is unknown', async () => {
    const out = await runMod(
      baseConfig(),
      'android',
      'manifest',
      emptyManifest()
    );
    expect('com.twilio.voice.expo_version' in metaDataByName(out)).toBe(false);
  });

  it('adds the iOS Info.plist key', async () => {
    const out = await runMod(
      baseConfig(undefined, { sdkVersion: '52.0.0' }),
      'ios',
      'infoPlist',
      {}
    );
    expect(out.TwilioVoiceExpoVersion).toBe('52.0.0');
  });

  it('adds nothing to Info.plist when the sdk version is unknown', async () => {
    const out = await runMod(baseConfig(), 'ios', 'infoPlist', {});
    expect('TwilioVoiceExpoVersion' in out).toBe(false);
  });

  it('ignores a non-string sdk version', async () => {
    const out = await runMod(
      baseConfig(undefined, { sdkVersion: 52 }),
      'ios',
      'infoPlist',
      {}
    );
    expect('TwilioVoiceExpoVersion' in out).toBe(false);
  });

  it('ignores an empty sdk version', async () => {
    const out = await runMod(
      baseConfig(undefined, { sdkVersion: '' }),
      'ios',
      'infoPlist',
      {}
    );
    expect('TwilioVoiceExpoVersion' in out).toBe(false);
  });
});

describe('launcher activity meta-data', () => {
  const launcherManifest = (props, manifest = emptyManifest()) =>
    runMod(baseConfig(props), 'android', 'manifest', manifest);

  const metaData = (name, value) => ({
    $: { 'android:name': name, 'android:value': value },
  });

  /**
   * An `ABSENT` option is left out of the props, because an explicit
   * `undefined` throws.
   */
  const ABSENT = 'absent';
  const launcherProps = (windowFlags, permissionPrompt) => {
    const props = {};
    if (windowFlags !== ABSENT) {
      props.launcherWindowFlags = windowFlags;
    }
    if (permissionPrompt !== ABSENT) {
      props.launcherPermissionPrompt = permissionPrompt;
    }
    return props;
  };

  it.each([
    [ABSENT, ABSENT, 'true', 'true'],
    [ABSENT, true, 'true', 'true'],
    [ABSENT, false, 'true', 'false'],
    [true, ABSENT, 'true', 'true'],
    [true, true, 'true', 'true'],
    [true, false, 'true', 'false'],
    [false, ABSENT, 'false', 'true'],
    [false, true, 'false', 'true'],
    [false, false, 'false', 'false'],
  ])(
    'launcherWindowFlags %s and launcherPermissionPrompt %s write %s and %s',
    async (windowFlags, permissionPrompt, windowFlagsValue, promptValue) => {
      const out = await launcherManifest(
        launcherProps(windowFlags, permissionPrompt)
      );
      expect(out.manifest.application[0]['meta-data']).toStrictEqual([
        metaData(WINDOW_FLAGS, windowFlagsValue),
        metaData(PERMISSION_PROMPT, promptValue),
      ]);
    }
  );

  /**
   * A prebuild that does not clean starts from the manifest of the last
   * prebuild, so the keys can already be there with other values.
   */
  it('overwrites keys left by an earlier prebuild and keeps other meta-data', async () => {
    const manifest = emptyManifest();
    manifest.manifest.application[0]['meta-data'] = [
      metaData('com.example.other', 'kept'),
      metaData(WINDOW_FLAGS, 'true'),
      metaData(PERMISSION_PROMPT, 'false'),
    ];
    const out = await launcherManifest(
      { launcherWindowFlags: false },
      manifest
    );
    expect(out.manifest.application[0]['meta-data']).toStrictEqual([
      metaData('com.example.other', 'kept'),
      metaData(WINDOW_FLAGS, 'false'),
      metaData(PERMISSION_PROMPT, 'true'),
    ]);
  });

  /**
   * The throw happens when the plugin runs, before any mod, so an iOS-only
   * prebuild also fails.
   */
  it.each([
    ['launcherWindowFlags', undefined, 'undefined'],
    ['launcherWindowFlags', null, 'null'],
    ['launcherWindowFlags', 'false', "'false'"],
    ['launcherPermissionPrompt', 'true', "'true'"],
    ['launcherPermissionPrompt', 0, '0'],
  ])('throws for %s set to %p', (option, value, shown) => {
    expect(() => baseConfig({ [option]: value })).toThrow(
      `the "${option}" plugin option must be true or false, but it is ${shown}.`
    );
  });
});

/**
 * A prebuild that does not clean keeps the proxy calls of an earlier plugin
 * version. A leftover `VoiceActivityProxy` overrides a `false` launcher
 * option, so the prebuild output names the file and the fix.
 */
describe('leftover proxy wiring', () => {
  const { WarningAggregator } = require('expo/config-plugins');
  let addWarningAndroid;

  beforeEach(() => {
    addWarningAndroid = jest
      .spyOn(WarningAggregator, 'addWarningAndroid')
      .mockImplementation(() => {});
  });

  afterEach(() => {
    addWarningAndroid.mockRestore();
  });

  const source = (contents) => ({ path: 'x.kt', language: 'kt', contents });

  it('warns when MainActivity still uses VoiceActivityProxy', async () => {
    const contents = [
      'import com.twiliovoicereactnative.VoiceActivityProxy',
      'class MainActivity : ReactActivity() {',
      '  private val voiceActivityProxy = VoiceActivityProxy(this) { }',
      '}',
    ].join('\n');
    const out = await runMod(
      baseConfig({ launcherWindowFlags: false }),
      'android',
      'mainActivity',
      source(contents)
    );
    expect(out.contents).toBe(contents);
    expect(addWarningAndroid).toHaveBeenCalledTimes(1);
    const [property, text] = addWarningAndroid.mock.calls[0];
    expect(property).toBe('twilio-voice-react-native');
    expect(text).toContain('MainActivity still uses VoiceActivityProxy');
    expect(text).toContain('Clean the native projects when you prebuild');
  });

  it('warns when MainApplication still uses VoiceApplicationProxy', async () => {
    const contents =
      'class MainApplication : Application() {\n' +
      '  private val voiceApplicationProxy = VoiceApplicationProxy(this)\n' +
      '}';
    const out = await runMod(
      baseConfig(),
      'android',
      'mainApplication',
      source(contents)
    );
    expect(out.contents).toBe(contents);
    expect(addWarningAndroid).toHaveBeenCalledTimes(1);
    expect(addWarningAndroid.mock.calls[0][1]).toContain(
      'MainApplication still uses VoiceApplicationProxy'
    );
  });

  it.each([
    ['mainActivity', 'class MainActivity : ReactActivity() {}'],
    ['mainApplication', 'class MainApplication : Application() {}'],
  ])('does not warn for a clean %s', async (mod, contents) => {
    await runMod(baseConfig(), 'android', mod, source(contents));
    expect(addWarningAndroid).not.toHaveBeenCalled();
  });
});
