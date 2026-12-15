/**
 * Shared helpers for the compatibility matrix scripts, `expo-matrix.mjs` and
 * `bare-matrix.mjs`.
 *
 * Each script builds one cell of the matrix: one app on one platform. Each
 * script prints exactly one JSON line on stdout, whether the cell passes or
 * fails, so a CI job can collect the lines into a result matrix. All command
 * output goes to stderr.
 */

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..'
);

export const APP_PACKAGE = 'com.example.twiliovoicematrix';

const PLATFORMS = ['android', 'ios'];

/**
 * Parse the arguments that both matrix scripts share:
 * `<target> <tarball> <workDir> [--platform android|ios] [--build] [--result <file>] [--drop-registry-token]`.
 */
export function parseArgs(usage) {
  const positional = [];
  const opts = {
    platform: 'android',
    build: false,
    resultFile: undefined,
    dropRegistryToken: false,
  };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--build') {
      opts.build = true;
    } else if (arg === '--drop-registry-token') {
      opts.dropRegistryToken = true;
    } else if (arg === '--platform') {
      opts.platform = argv[++i];
    } else if (arg === '--result') {
      opts.resultFile = argv[++i];
    } else {
      positional.push(arg);
    }
  }
  const [target, tarball, workDir] = positional;
  if (!target || !tarball || !workDir || !PLATFORMS.includes(opts.platform)) {
    console.error(`usage: ${usage}`);
    process.exit(2);
  }
  return {
    ...opts,
    target,
    tarball: resolve(tarball),
    workDir: resolve(workDir),
  };
}

/**
 * Output that means a package could not be downloaded. Curated Artifactory
 * answers 403 for a package that curation has not approved yet, so a new Expo
 * or React Native release can fail this way before anything is wrong with the
 * SDK.
 *
 * The pattern leaves out Gradle's "Could not resolve" and npm's "Could not
 * resolve dependency", because a variant mismatch or a peer range conflict is
 * an SDK problem, not a download problem.
 */
const FETCH_FAILURE =
  /\bE40[34]\b|\b40[34] (Forbidden|Not Found)\b|ETARGET|No matching version found|Could not (GET|HEAD) '|Received status code 40[34]/i;

/**
 * Thrown by `run` when a command exits non-zero. `output` is the tail of the
 * command's combined stdout and stderr.
 */
export class CommandError extends Error {
  constructor(message, output) {
    super(message);
    this.output = output;
  }
}

const OUTPUT_TAIL = 256 * 1024;

/**
 * Run a command and stream its output to stderr, so a long Gradle or Xcode
 * build shows progress in the CI log. Resolves to the command's output.
 */
export function run(cmd, args, { cwd, env } = {}) {
  process.stderr.write(`  $ ${cmd} ${args.join(' ')}\n`);
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      env: env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    const collect = (chunk) => {
      process.stderr.write(chunk);
      output = (output + chunk).slice(-OUTPUT_TAIL);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === 0) {
        resolvePromise(output);
      } else {
        const how = signal ? `was killed by ${signal}` : `exited with ${code}`;
        reject(new CommandError(`${cmd} ${how}`, output));
      }
    });
  });
}

/**
 * The newest stable version of an npm package whose version starts with
 * `prefix`, such as `52.` for an Expo major.
 *
 * The obvious spelling is a dist-tag such as `sdk-52` or `latest`. This
 * repository resolves npm through an Artifactory virtual registry that mirrors
 * versions without mirroring dist-tags, so this lists the versions instead.
 */
export function newestVersion(pkg, prefix = '') {
  const out = execFileSync('npm', ['view', pkg, 'versions', '--json'], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  const parsed = JSON.parse(out);
  const versions = (Array.isArray(parsed) ? parsed : [parsed]).filter(
    (v) => /^\d+\.\d+\.\d+$/.test(v) && v.startsWith(prefix)
  );
  if (!versions.length) {
    throw new CommandError(
      `no stable ${pkg} version starts with "${prefix}"`,
      'No matching version found'
    );
  }
  const key = (v) => v.split('.').map(Number);
  versions.sort((a, b) => {
    const [x, y] = [key(a), key(b)];
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  });
  return versions[versions.length - 1];
}

/**
 * Removes the Artifactory token lines from `~/.npmrc` and `~/.yarnrc.yml`
 * after a cell's last package download, because the build that follows runs
 * code from unpinned packages. The registry lines stay, so a later download
 * fails instead of falling back to the public registry.
 */
export function dropRegistryToken() {
  const tokenLines = [
    ['.npmrc', /:_authToken=/],
    ['.yarnrc.yml', /^npm(AuthToken|AlwaysAuth):/],
  ];
  for (const [file, pattern] of tokenLines) {
    const path = join(homedir(), file);
    if (!existsSync(path)) continue;
    const kept = readFileSync(path, 'utf8')
      .split('\n')
      .filter((line) => !pattern.test(line));
    writeFileSync(path, kept.join('\n'));
  }
}

export function installedVersion(appDir, pkg) {
  return JSON.parse(
    readFileSync(join(appDir, 'node_modules', pkg, 'package.json'), 'utf8')
  ).version;
}

export function addTarballDependency(appDir, tarball) {
  const pkgPath = join(appDir, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  pkg.dependencies['@twilio/voice-react-native-sdk'] = `file:${tarball}`;
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
}

/**
 * A placeholder `google-services.json`. The SDK's Android manifest pulls in
 * Firebase messaging, so the build needs this file. Nothing in it talks to FCM.
 */
export function writeGoogleServices(path) {
  writeFileSync(
    path,
    JSON.stringify(
      {
        project_info: {
          project_number: '000000000000',
          project_id: 'placeholder-project',
          storage_bucket: 'placeholder',
        },
        client: [
          {
            client_info: {
              mobilesdk_app_id: '1:000000000000:android:0000000000000000',
              android_client_info: { package_name: APP_PACKAGE },
            },
            oauth_client: [],
            // Not in Google's AIza[0-9A-Za-z_-]{35} key shape, so secret
            // scanners do not flag this placeholder.
            api_key: [{ current_key: 'not-a-real-api-key' }],
            services: {
              appinvite_service: { other_platform_oauth_client: [] },
            },
          },
        ],
        configuration_version: '1',
      },
      null,
      2
    )
  );
}

/**
 * Run one matrix cell and print its result line.
 *
 * `body` receives `stage(name, fn)`. Each stage that finishes is recorded as
 * `pass`. The first stage that throws is recorded as `fail`, and the result's
 * `failure` field names that stage and a cause. The cause is `fetch` when the
 * output shows a package that could not be downloaded, and `error` otherwise.
 * `body` sets the remaining result fields on `result`.
 */
export async function runCell(result, resultFile, body) {
  const started = Date.now();
  Object.assign(result, {
    buildType: 'release',
    result: 'pass',
    stages: {},
    failure: null,
  });
  let current = null;

  const stage = async (name, fn) => {
    current = name;
    process.stderr.write(`\n[${result.target} ${result.platform}] ${name}\n`);
    await fn();
    result.stages[name] = 'pass';
  };

  try {
    await body(stage);
  } catch (err) {
    // A `CommandError` carries `output`. An `execFileSync` error carries `stderr`.
    const output =
      err instanceof CommandError ? err.output : String(err.stderr ?? '');
    result.result = 'fail';
    result.stages[current] = 'fail';
    result.failure = {
      stage: current,
      cause: FETCH_FAILURE.test(`${err.message}\n${output}`) ? 'fetch' : 'error',
      // An `execFileSync` message embeds the whole stderr. The CI log has it.
      message: err.message.slice(0, 1000),
    };
    process.stderr.write(`\n${err.stack ?? err.message}\n`);
    process.exitCode = 1;
  }

  result.seconds = Math.round((Date.now() - started) / 1000);
  const line = JSON.stringify(result);
  console.log(line);
  if (resultFile) {
    mkdirSync(dirname(resolve(resultFile)), { recursive: true });
    writeFileSync(resultFile, `${line}\n`);
  }
}
