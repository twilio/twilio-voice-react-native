#!/usr/bin/env node
/**
 * Build the SDK into a fresh bare React Native app from the community CLI
 * template, on one platform. This is the bare counterpart of
 * `expo-matrix.mjs`, and it prints the same result line.
 *
 * Usage:
 *   node test/scripts/bare-matrix.mjs <templateVersion|latest> <tarball> <workDir>
 *     [--platform android|ios] [--build] [--result <file>]
 *     [--drop-registry-token]
 *
 * The first argument is an `@react-native-community/template` version, and
 * `latest` resolves to the newest stable one. The app gets the React Native
 * version that the template pins. Template versions usually match React
 * Native versions, but not always. For example, template 0.86.1 pins React
 * Native 0.86.2.
 *
 * Without --build it stops after the install. With --build it also builds the
 * release app and runs the package check on it. CI passes
 * --drop-registry-token, which edits the home npm and yarn config, so do not
 * pass it locally.
 *
 * The Android setup follows `docs/getting-started-android-kotlin.md`: the
 * Google Services Gradle plugin and a `google-services.json`. The app also
 * turns R8 on, because an R8 release build is where missing keep rules show.
 * iOS needs no setup beyond the pod install, apart from the fmt fix that
 * `buildFmtAsCxx17` describes.
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { buildAndroidRelease } from './compat/android.mjs';
import { buildIosRelease, pinsBrokenFmt } from './compat/ios.mjs';
import {
  APP_PACKAGE,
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
  'bare-matrix.mjs <templateVersion|latest> <tarball> <workDir> [--platform android|ios] [--build] [--result <file>] [--drop-registry-token]'
);

const APP_NAME = 'BareMatrix';
const GOOGLE_SERVICES_PLUGIN = '4.4.1';
const appDir = join(args.workDir, `bare-${args.platform}`);

/**
 * `init` is given `--template`, because without `--template` the CLI looks
 * the template up with its own `fetch`. That `fetch` sends no registry token,
 * so Artifactory rejects the lookup. With `--template` the CLI installs the
 * template through npm, which sends the token.
 */
async function scaffold(template) {
  rmSync(appDir, { recursive: true, force: true });
  mkdirSync(args.workDir, { recursive: true });

  const cli = `@react-native-community/cli@${newestVersion('@react-native-community/cli')}`;
  process.stderr.write(`  ${cli}, ${template}\n`);
  await run(
    'npx',
    [
      '--yes',
      cli,
      'init',
      APP_NAME,
      '--template',
      template,
      '--directory',
      appDir,
      '--package-name',
      APP_PACKAGE,
      '--pm',
      'npm',
      '--skip-install',
      '--skip-git-init',
      '--install-pods',
      'false',
    ],
    { cwd: args.workDir }
  );
}

/**
 * Replace `anchor` in a file with `replacement`. Throws when the anchor is
 * missing, so a template change fails the configure stage by name.
 */
function patch(path, anchor, replacement) {
  const text = readFileSync(path, 'utf8');
  if (!text.includes(anchor)) {
    throw new Error(`${path} lacks "${anchor}". The template changed.`);
  }
  writeFileSync(path, text.replace(anchor, replacement));
}

function configure() {
  addTarballDependency(appDir, args.tarball);
  if (args.platform !== 'android') {
    return;
  }

  const gradlePlugin = 'classpath("com.facebook.react:react-native-gradle-plugin")';
  patch(
    join(appDir, 'android/build.gradle'),
    gradlePlugin,
    `${gradlePlugin}\n        classpath("com.google.gms:google-services:${GOOGLE_SERVICES_PLUGIN}")`
  );

  const appGradle = join(appDir, 'android/app/build.gradle');
  const reactPlugin = 'apply plugin: "com.facebook.react"';
  patch(
    appGradle,
    reactPlugin,
    `${reactPlugin}\napply plugin: "com.google.gms.google-services"`
  );
  patch(
    appGradle,
    'def enableProguardInReleaseBuilds = false',
    'def enableProguardInReleaseBuilds = true'
  );

  writeGoogleServices(join(appDir, 'android/app/google-services.json'));
}

/**
 * Sets C++17 on the fmt pod target after `react_native_post_install`, which
 * sets C++20 on every pod target. This is the Podfile edit that
 * `test/expo/plugins/withFmtCxx17.js` makes in the Expo apps.
 */
function buildFmtAsCxx17() {
  const podfilePath = join(appDir, 'ios/Podfile');
  const podfile = readFileSync(podfilePath, 'utf8');
  const match = podfile.match(/^( *)react_native_post_install\([\s\S]*?^\1\)\n/m);
  if (!match) {
    throw new Error(`${podfilePath} has no react_native_post_install call. The template changed.`);
  }
  const block = [
    "installer.pods_project.targets.each do |target|",
    "  next unless target.name == 'fmt'",
    '  target.build_configurations.each do |build_config|',
    "    build_config.build_settings['CLANG_CXX_LANGUAGE_STANDARD'] = 'c++17'",
    '  end',
    'end',
  ]
    .map((line) => match[1] + line)
    .join('\n');
  const end = match.index + match[0].length;
  writeFileSync(podfilePath, `${podfile.slice(0, end)}${block}\n${podfile.slice(end)}`);
  process.stderr.write('  react-native pins fmt 11.0.2, so fmt builds as C++17\n');
}

const result = {
  target: `bare-${args.target}`,
  platform: args.platform,
  sdk: null,
  expo: null,
  reactNative: null,
  appPackage: APP_PACKAGE,
  artifact: null,
};

await runCell(result, args.resultFile, async (stage) => {
  await stage('scaffold', async () => {
    const version =
      args.target === 'latest'
        ? newestVersion('@react-native-community/template')
        : args.target;
    await scaffold(`@react-native-community/template@${version}`);
  });
  await stage('configure', configure);
  await stage('install', async () => {
    await run('npm', ['install', '--no-audit', '--no-fund'], { cwd: appDir });
    result.reactNative = installedVersion(appDir, 'react-native');
  });
  if (args.dropRegistryToken) {
    await stage('drop-registry-token', dropRegistryToken);
  }

  if (!args.build) {
    result.buildType = 'none';
  } else if (args.platform === 'android') {
    result.artifact = await buildAndroidRelease(stage, appDir);
  } else {
    if (pinsBrokenFmt(appDir)) {
      await stage('fmt-cxx17', buildFmtAsCxx17);
    }
    result.artifact = await buildIosRelease(stage, appDir);
  }
});
