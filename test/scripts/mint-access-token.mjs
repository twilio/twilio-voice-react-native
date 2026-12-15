'use strict';

/**
 * Mint a Voice access token for an e2e run from the variables in
 * `test/e2e.env`, and write `{ accessToken, identity }` for the orchestrator.
 *
 * Usage:
 *   mint-access-token.mjs --platform <android|ios> --out <path>
 */

import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import twilio from 'twilio';
import { parseEnvVar, parseOptionalEnvVar } from './common.mjs';

const { AccessToken } = twilio.jwt;

/**
 * A token from an earlier run expires mid-run if the TTL is short, and every
 * call suite then fails with AccessTokenExpired (20104).
 */
const TTL_SECONDS = 3600;

/**
 * The push credential is per platform. An FCM credential cannot deliver to
 * iOS, and an APNs credential cannot deliver to Android.
 */
const PUSH_CREDENTIAL_ENV_VAR = {
  android: 'PUSH_CREDENTIAL_SID_ANDROID',
  ios: 'PUSH_CREDENTIAL_SID_IOS',
};

function parseOptions() {
  const { values } = parseArgs({
    options: {
      platform: { type: 'string' },
      out: { type: 'string' },
    },
  });
  const { platform, out } = values;

  if (!Object.hasOwn(PUSH_CREDENTIAL_ENV_VAR, platform ?? '')) {
    throw new Error(`--platform must be "android" or "ios", got "${platform}".`);
  }
  if (!out) {
    throw new Error('--out is required.');
  }

  return { platform, out };
}

function mintToken({ platform }) {
  // A blank CLIENT_IDENTITY gets a fresh identity per run, so runs that share
  // an account do not ring each other's devices.
  const identity =
    parseOptionalEnvVar('CLIENT_IDENTITY') ??
    `local-${platform}-${randomBytes(4).toString('hex')}`;

  const pushCredentialEnvVar = PUSH_CREDENTIAL_ENV_VAR[platform];
  const pushCredentialSid = parseOptionalEnvVar(pushCredentialEnvVar);
  if (!pushCredentialSid) {
    console.error(
      `    ${pushCredentialEnvVar} is not set; incoming call suites will not ring`
    );
  }

  const accessToken = new AccessToken(
    parseEnvVar('ACCOUNT_SID'),
    parseEnvVar('API_KEY_SID'),
    parseEnvVar('API_KEY_SECRET'),
    { identity, ttl: TTL_SECONDS }
  );

  accessToken.addGrant(
    new AccessToken.VoiceGrant({
      incomingAllow: true,
      outgoingApplicationSid: parseEnvVar('OUTGOING_APPLICATION_SID'),
      ...(pushCredentialSid ? { pushCredentialSid } : {}),
    })
  );

  return { accessToken: accessToken.toJwt(), identity };
}

function main() {
  const options = parseOptions();
  const minted = mintToken(options);

  // The mode applies only when the file is created.
  writeFileSync(options.out, `${JSON.stringify(minted, null, 2)}\n`, {
    mode: 0o600,
  });

  console.error(`    access token minted for ${minted.identity}`);
}

try {
  main();
} catch (error) {
  console.error(`    access token not minted: ${error?.message ?? error}`);
  process.exitCode = 1;
}
