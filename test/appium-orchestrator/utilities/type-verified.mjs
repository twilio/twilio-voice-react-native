// @ts-check

'use strict';

/**
 * @import { TestOrchestratorSetup } from '../test-suites/setup.mjs'
 */

const ATTEMPTS = 3;
const CHARACTER_DELAY_MS = 150;

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Type `text` into `element` and confirm that the field holds it.
 *
 * On iOS 27, the harness's controlled `TextInput` drops keystrokes that arrive
 * quickly. A plain `setValue('registration-test')` reached the harness as
 * `reration-test`. The first attempt types at full speed. Each retry clears the
 * field and types one character at a time, which is slow but reliable.
 *
 * A secure field reads back as one bullet per character, so only the length is
 * compared. Neither the secure text nor its read back is logged.
 *
 * Android does not drop keystrokes, so Android keeps the plain `setValue`.
 *
 * @param {TestOrchestratorSetup['driver']} driver
 * @param {TestOrchestratorSetup['testElements']['textInput']['token']} element
 * @param {string} text
 * @param {{ secure?: boolean }} [options]
 */
export async function typeVerified(driver, element, text, { secure = false } = {}) {
  if (!driver.isIOS) {
    await element.setValue(text, { mask: secure });
    return;
  }

  /** @type {string} */
  let mismatch = '';
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    if (attempt === 1) {
      await element.setValue(text, { mask: secure });
    } else {
      await element.clearValue();
      for (const character of text) {
        await element.addValue(character, { mask: secure });
        await sleep(CHARACTER_DELAY_MS);
      }
    }

    // `getValue` calls the W3C property endpoint, which WebDriverAgent lacks.
    const typed = String((await element.getAttribute('value')) ?? '');
    const matches = secure ? typed.length === text.length : typed === text;
    if (matches) {
      return;
    }

    mismatch = secure
      ? `typed ${typed.length} of ${text.length} characters`
      : `typed "${typed}", expected "${text}"`;
    console.log(`typeVerified attempt ${attempt} of ${ATTEMPTS}: ${mismatch}`);
  }

  throw new Error(`typeVerified gave up after ${ATTEMPTS} attempts: ${mismatch}`);
}
