/**
 * Resolved through `expo` rather than `@expo/config-plugins` directly.
 *
 * `@expo/config-plugins` is not a dependency of this package; requiring it by
 * name works only while a hoisting node_modules layout happens to place it at
 * the top level. Under pnpm's strict linker or Yarn PnP that require fails with
 * MODULE_NOT_FOUND while `app.plugin.js` is loading, which aborts
 * `expo prebuild`. `expo` is already an optional peer dependency and re-exports
 * the same module, so this path resolves wherever the plugin can legitimately
 * run, and cannot end up as a second copy mismatched against the application's
 * own `expo`.
 */
const {
  AndroidConfig,
  withAndroidManifest,
  withInfoPlist,
  withEntitlementsPlist,
  withMainActivity,
  withMainApplication,
  WarningAggregator,
  createRunOncePlugin,
} = require('expo/config-plugins');
const { inspect } = require('util');

const TAG = 'twilio-voice-react-native';
const pkg = require('../package.json');

/**
 * Where the host application's Expo SDK version is recorded at build time.
 *
 * `Voice` also reports this version from JavaScript, but an incoming call on
 * Android runs no JavaScript at all before the native layer emits its first
 * insights event: on a cold start `VoiceFirebaseMessagingService` reaches
 * `Voice.handleMessage` before the application's JavaScript bundle has
 * constructed `Voice`. Baking the version into the built application lets the
 * native layer read it without JavaScript having run.
 */
const ANDROID_EXPO_VERSION_METADATA = 'com.twilio.voice.expo_version';
const IOS_EXPO_VERSION_KEY = 'TwilioVoiceExpoVersion';

/**
 * The launcher activity keys. The names must match `Constants.java`.
 */
const ANDROID_LAUNCHER_WINDOW_FLAGS_METADATA =
  'com.twilio.voice.launcher_window_flags';
const ANDROID_LAUNCHER_PERMISSION_PROMPT_METADATA =
  'com.twilio.voice.launcher_permission_prompt';

const APS_ENVIRONMENT_DEFAULT = 'development';

/* ------------------------------------------------- android: expo version */

/**
 * The Expo SDK version to bake into the built application, or undefined when it
 * cannot be determined.
 *
 * `sdkVersion` is resolved by `expo/config` before mods run. When it is absent
 * the mods below add nothing, which leaves the version reported from
 * JavaScript alone -- the behaviour of every release before this one.
 */
function expoSdkVersion(cfg) {
  return typeof cfg.sdkVersion === 'string' && cfg.sdkVersion.length > 0
    ? cfg.sdkVersion
    : undefined;
}

function withVoiceExpoVersionMetaData(config) {
  return withAndroidManifest(config, (cfg) => {
    const version = expoSdkVersion(cfg);
    if (!version) return cfg;

    AndroidConfig.Manifest.addMetaDataItemToMainApplication(
      AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults),
      ANDROID_EXPO_VERSION_METADATA,
      version
    );
    return cfg;
  });
}

/* ------------------------------------------------ android: launcher keys */

const LAUNCHER_OPTIONS = [
  ['launcherWindowFlags', ANDROID_LAUNCHER_WINDOW_FLAGS_METADATA],
  ['launcherPermissionPrompt', ANDROID_LAUNCHER_PERMISSION_PROMPT_METADATA],
];

/**
 * An absent option turns the behavior on. A present option must be a
 * boolean. The `in` check makes an explicit `undefined`, such as an unset
 * environment variable, fail the prebuild instead of keeping the behavior on.
 */
function launcherMetaDataValue(opts, option) {
  if (!(option in opts)) return 'true';

  const value = opts[option];
  if (typeof value !== 'boolean') {
    throw new Error(
      `${TAG}: the "${option}" plugin option must be true or false, ` +
        `but it is ${inspect(value)}. Omit "${option}" to keep the default.`
    );
  }
  return String(value);
}

/**
 * Writes the keys that turn on the library's launcher activity window flags
 * and permission prompt. The options are validated before the mod runs, so a
 * bad value fails every prebuild, iOS included.
 */
function withVoiceLauncherMetaData(config, opts) {
  const items = LAUNCHER_OPTIONS.map(([option, name]) => [
    name,
    launcherMetaDataValue(opts, option),
  ]);

  return withAndroidManifest(config, (cfg) => {
    const mainApplication = AndroidConfig.Manifest.getMainApplicationOrThrow(
      cfg.modResults
    );
    for (const [name, value] of items) {
      AndroidConfig.Manifest.addMetaDataItemToMainApplication(
        mainApplication,
        name,
        value
      );
    }
    return cfg;
  });
}

/* -------------------------------------------- android: leftover wiring */

/**
 * Earlier versions of this plugin wrote proxy calls into `MainActivity` and
 * `MainApplication`. A prebuild that does not clean the native projects keeps
 * those calls. `VoiceActivityProxy` applies the window flags and requests the
 * permissions whatever the launcher options say, so a leftover call silently
 * overrides a `false` option. These mods only read the source and warn.
 */
const LEFTOVER_WIRING = [
  {
    withFile: withMainActivity,
    file: 'MainActivity',
    proxy: 'VoiceActivityProxy',
    effect:
      'VoiceActivityProxy shows the launcher activity over the lock screen ' +
      'and requests the permissions, whatever the launcherWindowFlags and ' +
      'launcherPermissionPrompt options say.',
  },
  {
    withFile: withMainApplication,
    file: 'MainApplication',
    proxy: 'VoiceApplicationProxy',
    effect:
      'The SDK now sets itself up, so VoiceApplicationProxy is not needed.',
  },
];

function withVoiceLeftoverWiringWarnings(config) {
  for (const { withFile, file, proxy, effect } of LEFTOVER_WIRING) {
    config = withFile(config, (cfg) => {
      if (new RegExp(`\\b${proxy}\\b`).test(cfg.modResults.contents)) {
        WarningAggregator.addWarningAndroid(
          TAG,
          `${file} still uses ${proxy}, likely left by an earlier version ` +
            `of this plugin. ${effect} Clean the native projects when you ` +
            'prebuild to remove it.'
        );
      }
      return cfg;
    });
  }
  return config;
}

/* ------------------------------------------------------------------ ios */

function withVoiceInfoPlist(config, { microphoneUsageDescription }) {
  return withInfoPlist(config, (cfg) => {
    cfg.modResults.NSMicrophoneUsageDescription =
      cfg.modResults.NSMicrophoneUsageDescription || microphoneUsageDescription;
    const modes = new Set(cfg.modResults.UIBackgroundModes || []);
    modes.add('audio');
    modes.add('voip');
    cfg.modResults.UIBackgroundModes = Array.from(modes);

    const version = expoSdkVersion(cfg);
    if (version) {
      cfg.modResults[IOS_EXPO_VERSION_KEY] = version;
    }

    return cfg;
  });
}

/**
 * Set `aps-environment`, the entitlement that decides which APNs environment
 * the application's VoIP token is issued against.
 *
 * Precedence puts the application's own app config first. Defaulting silently
 * to `development` meant the no-props plugin entry that every documentation
 * example shows produced a release build whose VoIP token was registered
 * against the APNs sandbox: the build succeeded, `Voice.register()` resolved,
 * and incoming calls never arrived. Falling back to the default now says so in
 * the prebuild output.
 */
function withVoiceEntitlements(config, { apsEnvironment }) {
  return withEntitlementsPlist(config, (cfg) => {
    const resolved =
      cfg.ios?.entitlements?.['aps-environment'] ||
      cfg.modResults['aps-environment'] ||
      apsEnvironment;

    if (resolved) {
      cfg.modResults['aps-environment'] = resolved;
      return cfg;
    }

    cfg.modResults['aps-environment'] = APS_ENVIRONMENT_DEFAULT;
    console.warn(
      [
        `${TAG}: "aps-environment" is not set, defaulting to`,
        `"${APS_ENVIRONMENT_DEFAULT}". A release, TestFlight or App Store build`,
        'needs "production", otherwise its VoIP token is registered against the',
        'APNs sandbox and incoming calls never arrive, with no error anywhere.',
        '',
        'Set it either in app config:',
        '',
        '    "ios": { "entitlements": { "aps-environment": "production" } }',
        '',
        'or as a plugin prop:',
        '',
        `    ["@twilio/voice-react-native-sdk", { "apsEnvironment": "production" }]`,
      ].join('\n')
    );
    return cfg;
  });
}

/* ---------------------------------------------------------------- plugin */

const withTwilioVoice = (config, props = {}) => {
  const opts = {
    microphoneUsageDescription: 'This app uses the microphone for voice calls.',
    ...props,
  };

  config = withVoiceExpoVersionMetaData(config);
  config = withVoiceLauncherMetaData(config, opts);
  config = withVoiceLeftoverWiringWarnings(config);
  config = withVoiceInfoPlist(config, opts);
  config = withVoiceEntitlements(config, opts);
  return config;
};

module.exports = createRunOncePlugin(withTwilioVoice, pkg.name, pkg.version);
