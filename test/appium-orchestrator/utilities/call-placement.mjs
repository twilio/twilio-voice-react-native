// @ts-check

'use strict';

import twilio from 'twilio';

/**
 * Places the incoming calls that a suite asks for.
 *
 * The `kind` in the `callPlacement` block of `secrets.json` selects how. Only
 * `rest` exists so far. With `rest`, the orchestrator calls the Twilio Calls
 * API itself with an API key, which suits a local run. CI will place calls
 * through the credential vendor instead.
 */

/**
 * The caller and ring timeout match the vendor's `place-incoming-call` action,
 * so a local run rings the client the same way CI will.
 */
const CALLER = 'client:rn-e2e-caller';
const RING_TIMEOUT_SECONDS = 60;

/**
 * Repeats the greeting for about a minute, so audio keeps flowing for the whole
 * call. 40 plays at an estimated 1.5 seconds each. The play length is a guess,
 * not a measurement.
 */
const TWIML = (() => {
  const response = new twilio.twiml.VoiceResponse();
  response.say({ loop: 40 }, 'Ahoy world');
  return response.toString();
})();

/**
 * Places an incoming call to this run's client, and resolves with the call SID.
 *
 * @typedef {{ placeIncomingCall: () => Promise<string> }} CallPlacer
 */

/**
 * Build the placer that the `callPlacement` block describes, for the client
 * `identity` names.
 *
 * Returns why no placer could be built instead of throwing, so the suites that
 * need one are reported as blocked while every other suite still runs.
 *
 * @param {unknown} callPlacement The `callPlacement` block of `secrets.json`.
 * @param {unknown} identity The `identity` of `token.json`.
 * @returns {CallPlacer | { reason: string }}
 */
export function createCallPlacer(callPlacement, identity) {
  if (typeof identity !== 'string' || identity === '') {
    return { reason: 'token.json has no identity to call' };
  }
  if (typeof callPlacement !== 'object' || callPlacement === null) {
    return { reason: 'secrets.json has no callPlacement block' };
  }

  const config = /** @type {Record<string, unknown>} */ (callPlacement);

  if (config.kind === 'rest') {
    return createRestCallPlacer(config, identity);
  }

  return { reason: `callPlacement.kind "${config.kind}" is not supported` };
}

/**
 * @param {Record<string, unknown>} config
 * @param {string} identity
 * @returns {CallPlacer | { reason: string }}
 */
function createRestCallPlacer(config, identity) {
  const { accountSid, apiKeySid, apiKeySecret } = config;

  if (
    typeof accountSid !== 'string' || accountSid === '' ||
    typeof apiKeySid !== 'string' || apiKeySid === '' ||
    typeof apiKeySecret !== 'string' || apiKeySecret === ''
  ) {
    return {
      reason: 'callPlacement needs accountSid, apiKeySid and apiKeySecret for kind "rest"',
    };
  }
  if (!accountSid.startsWith('AC')) {
    return { reason: 'callPlacement.accountSid must be an Account SID that starts with AC' };
  }

  // The twilio constructor throws on a malformed config. The constructor error
  // messages do not carry a credential.
  /** @type {ReturnType<typeof twilio>} */
  let client;
  try {
    client = twilio(apiKeySid, apiKeySecret, { accountSid });
  } catch (error) {
    return {
      reason: `callPlacement could not build a Twilio client: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }

  return {
    async placeIncomingCall() {
      try {
        const call = await client.calls.create({
          to: `client:${identity}`,
          from: CALLER,
          twiml: TWIML,
          timeout: RING_TIMEOUT_SECONDS,
        });
        return call.sid;
      } catch (error) {
        // twilio 4.x does not export `RestException` from the package root,
        // so a Calls API error is recognized by its numeric `status`. The
        // status, code and message do not carry a credential.
        const restError = /** @type {{ status?: unknown, code?: unknown }} */ (error);
        if (error instanceof Error && typeof restError.status === 'number') {
          throw new Error(
            `the Calls API answered HTTP ${restError.status}: ` +
              `${restError.code ?? 'no code'} ${error.message}`
          );
        }
        throw error;
      }
    },
  };
}
