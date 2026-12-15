'use strict';

/**
 * Fetch short-lived TURN credentials from the Network Traversal Service and
 * write them as the harness `e2e-tests-ice-server.ts` module.
 *
 * Usage:
 *   mint-turn-credentials.mjs [--transport <udp|tcp>] --out <path>
 *
 * Without fresh credentials the ice-test valid-* variants either skip or fail
 * on expiry.
 */

import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import twilio from 'twilio';
import { parseEnvVar } from './common.mjs';

const TTL_SECONDS = 3600;

const TRANSPORTS = ['udp', 'tcp'];

const urlOf = (server) => server.url || server.urls;

const isTurn = (server) => /^turn:/.test(urlOf(server));

function parseOptions() {
  const { values } = parseArgs({
    options: {
      transport: { type: 'string', default: 'udp' },
      out: { type: 'string' },
    },
  });
  const { transport, out } = values;

  if (!TRANSPORTS.includes(transport)) {
    throw new Error(`--transport must be "udp" or "tcp", got "${transport}".`);
  }
  if (!out) {
    throw new Error('--out is required.');
  }

  return { transport, out };
}

async function main() {
  const { transport, out } = parseOptions();

  const client = twilio(parseEnvVar('API_KEY_SID'), parseEnvVar('API_KEY_SECRET'), {
    accountSid: parseEnvVar('ACCOUNT_SID'),
  });
  const { iceServers = [] } = await client.tokens.create({ ttl: TTL_SECONDS });

  // Relay-only connections succeed on Android and time out on iOS over udp.
  // Forcing tcp separates a blocked udp path on the phone's network from a
  // platform defect. So a missing transport fails instead of falling back to
  // another transport, which would test the wrong path without saying so.
  const turn = iceServers.find(
    (server) => isTurn(server) && urlOf(server).includes(`transport=${transport}`)
  );

  if (!turn) {
    throw new Error(
      `no TURN server for transport=${transport}; the valid-* variants will skip`
    );
  }

  const iceServer = {
    serverUrl: urlOf(turn),
    username: turn.username,
    password: turn.credential,
  };

  // The mode applies only when the file is created.
  writeFileSync(
    out,
    '// Generated per run. Gitignored. One hour TTL.\n' +
      `export const iceServer = ${JSON.stringify(iceServer, null, 2)};\n`,
    { mode: 0o600 }
  );

  console.error(`    TURN credentials minted for transport=${transport}`);
}

main().catch((error) => {
  console.error(`    TURN credentials not minted: ${error?.message ?? error}`);
  process.exitCode = 1;
});
