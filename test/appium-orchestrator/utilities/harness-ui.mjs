// @ts-check

'use strict';

/**
 * @import { TestOrchestratorSetup } from '../test-suites/setup.mjs'
 */
import { safelySettlePromise } from './safely-settle-promise.mjs';
import { typeVerified } from './type-verified.mjs';

const TERMINAL = ['success', 'failure', 'blocked'];

/**
 * The bundle id or package name of the app under test.
 *
 * `capabilities` is what the server returned and `requestedCapabilities` is
 * what the session asked for. The returned set wins where it carries the
 * identifier, and the requested set fills the gap when Sauce Labs does not
 * echo the identifier back.
 *
 * @param {TestOrchestratorSetup['driver']} driver
 * @returns {string}
 */
export function appIdOf(driver) {
  const caps = /** @type {Record<string, any>} */ ({
    ...(driver.requestedCapabilities || {}),
    ...(driver.capabilities || {}),
  });
  const appId =
    caps['appium:appPackage'] ||
    caps.appPackage ||
    caps['appium:bundleId'] ||
    caps.bundleId;

  if (!appId) {
    throw new Error('no appPackage or bundleId capability');
  }
  return appId;
}

/**
 * Hide the software keyboard, ignoring the case where none is shown.
 *
 * @param {TestOrchestratorSetup['driver']} driver
 */
export async function hideKeyboardIfPresent(driver) {
  try {
    if (!(await driver.isKeyboardShown())) {
      return;
    }

    if (driver.isIOS) {
      // The generic hideKeyboard always fails on iOS with "Did not know how to
      // dismiss the keyboard", and webdriverio retries it three times, so each
      // call site costs about fifteen seconds. The harness inputs have no
      // return key and no accessory bar, so name the dismiss keys explicitly
      // and tap outside the keyboard if none of them exist.
      try {
        await driver.execute('mobile: hideKeyboard', {
          keys: ['Done', 'Return', 'return', 'Dismiss'],
        });
        return;
      } catch {
        const { width } = await driver.getWindowSize();
        await driver.execute('mobile: tap', { x: Math.floor(width / 2), y: 80 });
        return;
      }
    }

    await driver.hideKeyboard();
  } catch {
    // Not all drivers implement this, and "no keyboard" is not an error here.
  }
}

/**
 * Parse the `<n>:<command>` text the harness writes into
 * `text_orchestratorCommand`.
 *
 * @param {string} text
 * @returns {{ sequence: number, command: string } | null} `null` for the empty
 * text a runtime starts with.
 */
export function parseOrchestratorCommand(text) {
  const trimmed = text.trim();
  if (trimmed === '') {
    return null;
  }

  const match = /^(\d+):(.+)$/.exec(trimmed);
  if (!match) {
    throw new Error(`the harness wrote a malformed orchestrator command "${trimmed}"`);
  }

  return { sequence: Number(match[1]), command: match[2] };
}

/**
 * Type the token and the suite id, start the suite, and wait until the suite
 * leaves `not-started`.
 *
 * @param {Pick<TestOrchestratorSetup, 'accessToken' | 'driver' | 'testElements'>} setup
 * @param {string} suiteId
 */
export async function startSuite({ accessToken, driver, testElements }, suiteId) {
  await testElements.textInput.token.waitForExist({ timeout: 30000, interval: 250 });
  await typeVerified(driver, testElements.textInput.token, accessToken, { secure: true });
  await hideKeyboardIfPresent(driver);

  await testElements.textInput.testSuiteId.waitForExist({ timeout: 10000, interval: 250 });
  await typeVerified(driver, testElements.textInput.testSuiteId, suiteId);
  await hideKeyboardIfPresent(driver);

  await testElements.button.startTestSuite.click();

  await driver.waitUntil(
    async () => {
      const status = await testElements.text.testSuiteStatus.getText();
      return status === 'in-progress' || TERMINAL.includes(status);
    },
    { timeout: 15000, interval: 250, timeoutMsg: `${suiteId} never left not-started` }
  );
}

/**
 * Wait until the harness shows a boot id other than `oldBootId`, which means
 * that a new JavaScript runtime is up.
 *
 * @param {TestOrchestratorSetup['driver']} driver
 * @param {TestOrchestratorSetup['testElements']} testElements
 * @param {string} oldBootId
 * @param {number} timeoutMs
 * @returns {Promise<string>} The new boot id.
 */
export async function waitForNewBootId(driver, testElements, oldBootId, timeoutMs) {
  let newBootId = '';
  await driver.waitUntil(
    async () => {
      const result = await safelySettlePromise(testElements.text.bootId.getText());
      newBootId = result.status === 'resolved' ? result.value.trim() : '';
      return newBootId !== '' && newBootId !== oldBootId;
    },
    {
      timeout: timeoutMs,
      interval: 250,
      timeoutMsg: `no new boot id within ${timeoutMs} ms of the relaunch`,
    }
  );
  return newBootId;
}
