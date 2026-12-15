#!/usr/bin/env node
/**
 * Build the SDK into a fresh Expo app for one Expo SDK major on one platform,
 * to prove the config plugin applies cleanly against that major's templates
 * and the app builds for release.
 *
 * The SDK is installed from an `npm pack` tarball rather than a workspace link.
 * That is the shape a customer gets. A link resolves the SDK's own
 * devDependencies from the monorepo, which is how a bare-app bundling failure
 * once passed unnoticed in this repository's own dev setup.
 *
 * Usage:
 *   node test/scripts/expo-matrix.mjs <expoMajor|latest> <tarball> <workDir>
 *     [--platform android|ios] [--build] [--result <file>]
 *     [--drop-registry-token]
 *
 * Without --build it stops after the plugin assertions, which is the fast
 * signal for whether the plugin's mods applied. With --build it also builds
 * the release app and runs the package check on it. The platform defaults to
 * android. The result line is printed on stdout and, with --result, written to
 * <file>. See compat/lib.mjs for the result line. CI passes
 * --drop-registry-token, which edits the home npm and yarn config, so do not
 * pass it locally.
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { buildAndroidRelease } from './compat/android.mjs';
import { buildIosRelease, iosAppName, pinsBrokenFmt } from './compat/ios.mjs';
import {
  APP_PACKAGE,
  REPO_ROOT,
  addTarballDependency,
  dropRegistryToken,
  installedVersion,
  newestVersion,
  parseArgs,
  run,
  runCell,
  writeGoogleServices,
} from './compat/lib.mjs';

const args = parseArgs(
  'expo-matrix.mjs <expoMajor|latest> <tarball> <workDir> [--platform android|ios] [--build] [--result <file>] [--drop-registry-token]'
);
// `latest` resolves to the newest stable Expo major in the scaffold stage, so
// a registry failure still produces a result line.
let major = args.target === 'latest' ? null : Number(args.target);
if (major !== null && !Number.isInteger(major)) {
  console.error(`<expoMajor> must be a number, such as 52, or latest, not "${args.target}"`);
  process.exit(2);
}

const appDir = join(args.workDir, `expo${args.target}-${args.platform}`);

function addFmtCxx17Plugin() {
  // Copied into the app so `expo/config-plugins` resolves from the app.
  mkdirSync(join(appDir, 'plugins'), { recursive: true });
  copyFileSync(
    join(REPO_ROOT, 'test/expo/plugins/withFmtCxx17.js'),
    join(appDir, 'plugins/withFmtCxx17.js')
  );
  const appJsonPath = join(appDir, 'app.json');
  const appJson = JSON.parse(readFileSync(appJsonPath, 'utf8'));
  appJson.expo.plugins.push('./plugins/withFmtCxx17');
  writeFileSync(appJsonPath, JSON.stringify(appJson, null, 2));
  process.stderr.write('  react-native pins fmt 11.0.2, so fmt builds as C++17\n');
}

async function scaffold() {
  rmSync(appDir, { recursive: true, force: true });
  mkdirSync(args.workDir, { recursive: true });

  if (major === null) {
    major = Number(newestVersion('expo').split('.')[0]);
  }
  result.sdk = String(major);

  const template = `expo-template-blank-typescript@${newestVersion(
    'expo-template-blank-typescript',
    `${major}.`
  )}`;
  const creator = `create-expo-app@${newestVersion('create-expo-app')}`;
  process.stderr.write(`  ${creator}, ${template}\n`);
  await run(
    'npx',
    ['--yes', creator, appDir, '--template', template, '--no-install'],
    { cwd: args.workDir }
  );
}

/**
 * Expo 52 to 54 depend on `postcss@8.4.49`, which the Artifactory curation
 * policy blocks for a critical CVE. The override uses the same `postcss`
 * version that the repository's own `resolutions` pin.
 */
function pinPostcss() {
  const pkgPath = join(appDir, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  pkg.overrides = { ...(pkg.overrides || {}), postcss: '8.5.28' };
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
}

/**
 * npm nests `expo-asset` under `node_modules/expo` in an Expo 52 app, and the
 * Expo 52 Metro config only resolves `expo-asset` from the project root. A
 * direct dependency puts `expo-asset` at the root. The range is the one that
 * `expo` 52 declares.
 */
function addExpoAssetDependency() {
  const pkgPath = join(appDir, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  pkg.dependencies['expo-asset'] = '~11.0.5';
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
}

function configure() {
  addTarballDependency(appDir, args.tarball);
  pinPostcss();
  if (major === 52) addExpoAssetDependency();
  writeGoogleServices(join(appDir, 'google-services.json'));

  const appJsonPath = join(appDir, 'app.json');
  const appJson = JSON.parse(readFileSync(appJsonPath, 'utf8'));
  appJson.expo.android = {
    ...(appJson.expo.android || {}),
    package: APP_PACKAGE,
    googleServicesFile: './google-services.json',
  };
  appJson.expo.ios = {
    ...(appJson.expo.ios || {}),
    bundleIdentifier: APP_PACKAGE,
  };
  appJson.expo.plugins = [
    ...(appJson.expo.plugins || []),
    '@twilio/voice-react-native-sdk',
  ];
  writeFileSync(appJsonPath, JSON.stringify(appJson, null, 2));
}

async function prebuild() {
  if (args.platform === 'ios' && pinsBrokenFmt(appDir)) {
    addFmtCxx17Plugin();
  }
  const prebuildArgs = ['expo', 'prebuild', '--clean', '--platform', args.platform];
  // Before Expo 55, `expo prebuild` downloads its template with a fetch that
  // sends no Artifactory token, and Artifactory rejects the download. npm sends
  // the token, so npm downloads the template and the prebuild reads the file
  // through `--template`. Expo 55 and later ship the template inside `expo`.
  if (major < 55) {
    const version = newestVersion('expo-template-bare-minimum', `${major}.`);
    const packed = JSON.parse(
      execFileSync(
        'npm',
        [
          'pack',
          `expo-template-bare-minimum@${version}`,
          '--pack-destination',
          args.workDir,
          '--json',
        ],
        { cwd: args.workDir, encoding: 'utf8' }
      )
    );
    prebuildArgs.push('--template', join(args.workDir, packed[0].filename));
  }
  if (args.platform === 'ios') {
    // The prebuild logs a failed pod install as a warning and still succeeds,
    // so the pod install runs as its own stage.
    prebuildArgs.push('--no-install');
  }
  await run('npx', prebuildArgs, { cwd: appDir });
}

const KOTLIN_FILES = ['MainApplication.kt', 'MainActivity.kt'];
const LAUNCHER_KEYS = [
  'com.twilio.voice.launcher_window_flags',
  'com.twilio.voice.launcher_permission_prompt',
];

function assertAndroidPluginOutput(failures) {
  // The library initializes itself, so the plugin leaves the template Kotlin alone.
  const base = join(appDir, 'android/app/src/main/java', ...APP_PACKAGE.split('.'));
  for (const file of KOTLIN_FILES) {
    const path = join(base, file);
    if (!existsSync(path)) {
      failures.push(`${file} missing`);
    } else if (readFileSync(path, 'utf8').includes('com.twiliovoicereactnative')) {
      failures.push(`${file} references com.twiliovoicereactnative`);
    }
  }

  const manifestPath = join(appDir, 'android/app/src/main/AndroidManifest.xml');
  if (!existsSync(manifestPath)) {
    failures.push('AndroidManifest.xml missing');
    return;
  }
  const manifest = readFileSync(manifestPath, 'utf8');
  const metaDataValue = (name) =>
    manifest.match(
      new RegExp(`android:name="${name.replace(/\./g, '\\.')}"\\s+android:value="([^"]*)"`)
    )?.[1];

  /**
   * The native layer reads the Expo SDK version from the manifest before any
   * JavaScript runs. That is the only way an incoming call that launches the
   * process cold can report the version, so a prebuild that silently stopped
   * emitting it would go unnoticed until the insights data came back wrong.
   */
  const expoVersion = metaDataValue('com.twilio.voice.expo_version');
  if (expoVersion === undefined) {
    failures.push('AndroidManifest.xml lacks com.twilio.voice.expo_version');
  } else if (!/^\d+\.\d+\.\d+$/.test(expoVersion)) {
    failures.push(`com.twilio.voice.expo_version unresolved: "${expoVersion}"`);
  }

  // The matrix app sets no plugin option, so both keys keep the 1.8 behavior on.
  for (const name of LAUNCHER_KEYS) {
    const value = metaDataValue(name);
    if (value !== 'true') {
      failures.push(
        value === undefined
          ? `AndroidManifest.xml lacks ${name}`
          : `${name} is "${value}", expected "true"`
      );
    }
  }
}

function readPlist(path) {
  return JSON.parse(
    execFileSync('plutil', ['-convert', 'json', '-o', '-', path], { encoding: 'utf8' })
  );
}

function assertIosPluginOutput(failures) {
  const name = iosAppName(appDir);
  const infoPath = join(appDir, 'ios', name, 'Info.plist');
  const entitlementsPath = join(appDir, 'ios', name, `${name}.entitlements`);

  if (!existsSync(infoPath)) {
    failures.push(`${name}/Info.plist missing`);
  } else {
    const info = readPlist(infoPath);
    if (!info.NSMicrophoneUsageDescription) {
      failures.push('Info.plist lacks NSMicrophoneUsageDescription');
    }
    for (const mode of ['audio', 'voip']) {
      if (!(info.UIBackgroundModes || []).includes(mode)) {
        failures.push(`Info.plist UIBackgroundModes lacks ${mode}`);
      }
    }
    // The iOS counterpart of com.twilio.voice.expo_version.
    const expoVersion = info.TwilioVoiceExpoVersion;
    if (!/^\d+\.\d+\.\d+$/.test(expoVersion ?? '')) {
      failures.push(`Info.plist TwilioVoiceExpoVersion is "${expoVersion}", expected x.y.z`);
    }
  }

  if (!existsSync(entitlementsPath)) {
    failures.push(`${name}/${name}.entitlements missing`);
  } else if (!readPlist(entitlementsPath)['aps-environment']) {
    failures.push('entitlements lack aps-environment');
  }
}

function assertPluginApplied() {
  const failures = [];
  if (args.platform === 'android') {
    assertAndroidPluginOutput(failures);
  } else {
    assertIosPluginOutput(failures);
  }
  if (failures.length) {
    throw new Error(`plugin output incomplete:\n  - ${failures.join('\n  - ')}`);
  }
}

const result = {
  target: `expo-${args.target}`,
  platform: args.platform,
  sdk: major === null ? null : String(major),
  expo: null,
  reactNative: null,
  appPackage: APP_PACKAGE,
  artifact: null,
};

await runCell(result, args.resultFile, async (stage) => {
  await stage('scaffold', scaffold);
  await stage('configure', configure);
  await stage('install', async () => {
    await run('npm', ['install', '--no-audit', '--no-fund'], { cwd: appDir });
    result.expo = installedVersion(appDir, 'expo');
    result.reactNative = installedVersion(appDir, 'react-native');
  });
  await stage('prebuild', prebuild);
  if (args.dropRegistryToken) {
    await stage('drop-registry-token', dropRegistryToken);
  }
  await stage('plugin-assertions', assertPluginApplied);

  if (!args.build) {
    result.buildType = 'none';
  } else if (args.platform === 'android') {
    result.artifact = await buildAndroidRelease(stage, appDir);
  } else {
    result.artifact = await buildIosRelease(stage, appDir);
  }
});
