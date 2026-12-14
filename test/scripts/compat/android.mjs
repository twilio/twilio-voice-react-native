import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { REPO_ROOT, run } from './lib.mjs';

/**
 * Build the R8 release APK, then run the package check on it. The release
 * build type signs with the debug keystore in both the Expo prebuild output and
 * the community CLI template, so no signing setup is needed.
 *
 * Resolves to the APK path.
 */
export async function buildAndroidRelease(stage, appDir) {
  const androidDir = join(appDir, 'android');
  const apk = join(androidDir, 'app/build/outputs/apk/release/app-release.apk');

  await stage('build', async () => {
    /**
     * One ABI keeps the native compile to a quarter of the default four. Every
     * emulator in the device matrix is arm64. A hosted CI runner with x86_64
     * emulators would set MATRIX_ABI=x86_64.
     */
    const abi = process.env.MATRIX_ABI || 'arm64-v8a';
    await run(
      './gradlew',
      [
        'assembleRelease',
        '--no-daemon',
        // Expo 52 prebuild output reads the first property, and Expo 55 and
        // later read the second. Gradle ignores a property the build never
        // reads. The bare script sets R8 on in app/build.gradle instead.
        '-Pandroid.enableProguardInReleaseBuilds=true',
        '-Pandroid.enableMinifyInReleaseBuilds=true',
        `-PreactNativeArchitectures=${abi}`,
        '-Dorg.gradle.jvmargs=-Xmx4g',
      ],
      { cwd: androidDir }
    );
    if (!existsSync(apk)) {
      throw new Error(`Gradle succeeded but ${apk} does not exist`);
    }
  });

  await stage('package-check', () =>
    run(join(REPO_ROOT, 'test/scripts/check-android-package.sh'), [androidDir])
  );

  return apk;
}
