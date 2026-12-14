import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { REPO_ROOT, run } from './lib.mjs';

/**
 * fmt 11.0.2 does not compile as C++20 under Xcode 26.4 and later. React
 * Native 0.76 to 0.81 pin fmt 11.0.2. This is a React Native and Xcode
 * problem, not an SDK problem, so a matrix app whose installed React Native
 * pins fmt 11.0.2 builds fmt as C++17, the same fix as `test/expo`.
 */
export function pinsBrokenFmt(appDir) {
  const podspec = join(
    appDir,
    'node_modules/react-native/third-party-podspecs/fmt.podspec'
  );
  return (
    existsSync(podspec) &&
    /spec\.version\s*=\s*["']11\.0\.2["']/.test(readFileSync(podspec, 'utf8'))
  );
}

/**
 * The Xcode project name, which is also the workspace, scheme and product
 * name. Expo derives the name from the app name, and the community CLI uses
 * the app name as given, so the name is read from the generated folder. The
 * name comes from the `.xcodeproj`, because the `.xcworkspace` only exists
 * after `pod install`.
 */
export function iosAppName(appDir) {
  const project = readdirSync(join(appDir, 'ios')).find((f) =>
    f.endsWith('.xcodeproj')
  );
  if (!project) {
    throw new Error(`no .xcodeproj in ${join(appDir, 'ios')}`);
  }
  return project.slice(0, -'.xcodeproj'.length);
}

/**
 * Install pods, build an unsigned Release app for a device, then run the
 * package check on it. The steps match the `package-check-ios-*` jobs in
 * `ci.yml`, with pods linked as static libraries.
 *
 * Resolves to the `.app` path.
 */
export async function buildIosRelease(stage, appDir) {
  const iosDir = join(appDir, 'ios');

  await stage('pod-install', () => {
    // check-ios-package.sh is told the linkage is `unset`, so USE_FRAMEWORKS
    // must be absent. RCT_NEW_ARCH_ENABLED=1 keeps a runner's
    // RCT_NEW_ARCH_ENABLED=0 from turning the New Architecture off.
    const env = { ...process.env, RCT_NEW_ARCH_ENABLED: '1' };
    delete env.USE_FRAMEWORKS;
    return run('pod', ['install'], { cwd: iosDir, env });
  });

  const name = iosAppName(appDir);
  const app = join(iosDir, `build/Build/Products/Release-iphoneos/${name}.app`);

  await stage('build', async () => {
    await run(
      'xcodebuild',
      [
        '-workspace',
        `${name}.xcworkspace`,
        '-scheme',
        name,
        '-configuration',
        'Release',
        '-sdk',
        'iphoneos',
        '-derivedDataPath',
        './build',
        'CODE_SIGNING_ALLOWED=NO',
        'CODE_SIGNING_REQUIRED=NO',
        'CODE_SIGN_IDENTITY=',
        'CODE_SIGN_ENTITLEMENTS=',
        'build',
      ],
      { cwd: iosDir }
    );
    if (!existsSync(app)) {
      throw new Error(`xcodebuild succeeded but ${app} does not exist`);
    }
  });

  await stage('package-check', () =>
    run(join(REPO_ROOT, 'test/scripts/check-ios-package.sh'), [
      iosDir,
      name,
      'unset',
    ])
  );

  return app;
}
