const { withMainActivity } = require('expo/config-plugins');

// Stands in for another library's config plugin, such as a deep link or push
// SDK, that overrides `onNewIntent` in `MainActivity`. `app.config.js` adds
// this plugin only when `TEST_EXPO_ON_NEW_INTENT=true`.
// `test/scripts/check-expo-on-new-intent.sh` checks the prebuild output.
const MARKER = '// withOnNewIntentOverride: stands in for another plugin';

const INTENT_IMPORT = 'import android.content.Intent';

const CLASS_HEADER = /^class MainActivity\b[^\n]*\{[ \t]*$/m;
const FIRST_IMPORT = /^import /m;

function addOnNewIntentOverride(contents) {
  if (contents.includes(MARKER)) {
    return contents;
  }

  const header = contents.match(CLASS_HEADER);
  if (!header) {
    throw new Error(
      'withOnNewIntentOverride: MainActivity.kt has no MainActivity class.'
    );
  }

  const block = [
    '',
    `  ${MARKER}`,
    '  override fun onNewIntent(intent: Intent) {',
    '    super.onNewIntent(intent)',
    '    setIntent(intent)',
    '  }',
    '',
  ].join('\n');

  const end = header.index + header[0].length;
  let out = `${contents.slice(0, end)}${block}${contents.slice(end)}`;

  if (!new RegExp(`^${INTENT_IMPORT}$`, 'm').test(out)) {
    const firstImport = out.match(FIRST_IMPORT);
    if (!firstImport) {
      throw new Error(
        'withOnNewIntentOverride: MainActivity.kt has no imports.'
      );
    }
    out = `${out.slice(0, firstImport.index)}${INTENT_IMPORT}\n${out.slice(
      firstImport.index
    )}`;
  }

  return out;
}

const withOnNewIntentOverride = (config) =>
  withMainActivity(config, (modConfig) => {
    if (modConfig.modResults.language !== 'kt') {
      throw new Error(
        'withOnNewIntentOverride: only a Kotlin MainActivity is supported.'
      );
    }
    modConfig.modResults.contents = addOnNewIntentOverride(
      modConfig.modResults.contents
    );
    return modConfig;
  });

module.exports = withOnNewIntentOverride;
module.exports.addOnNewIntentOverride = addOnNewIntentOverride;
