const fs = require('fs');
const path = require('path');

// Adds a call to test/scripts/spec_conformance_errors.rb after
// `react_native_post_install` in the Podfile that an Expo test app generates.
// The Ruby helper fails the SDK pod build on a missing, renamed or mistyped
// spec method.
const MARKER =
  '# withSpecConformanceErrors: fail the SDK pod build on spec mistakes';

const HELPER = path.join(__dirname, '..', 'scripts', 'spec_conformance_errors');

const RN_POST_INSTALL = /^( *)react_native_post_install\([\s\S]*?^\1\)\n/m;

function addSpecConformanceErrors(podfile, platformProjectRoot) {
  if (podfile.includes(MARKER)) {
    return podfile;
  }
  const match = podfile.match(RN_POST_INSTALL);
  if (!match) {
    throw new Error(
      'withSpecConformanceErrors: the Podfile has no react_native_post_install call.'
    );
  }
  const indent = match[1];
  const helper = path.relative(platformProjectRoot, HELPER);
  const block = [
    '',
    MARKER,
    `require_relative '${helper}'`,
    'add_spec_conformance_errors(installer)',
  ]
    .map((line) => (line ? indent + line : line))
    .join('\n');
  const end = match.index + match[0].length;
  return `${podfile.slice(0, end)}${block}\n${podfile.slice(end)}`;
}

// This file sits outside every Expo test app, so `expo/config-plugins` is
// resolved from the app that loads the plugin.
const withSpecConformanceErrors = (config) => {
  const projectRoot = config._internal?.projectRoot ?? process.cwd();
  const { withDangerousMod } = require(require.resolve('expo/config-plugins', {
    paths: [projectRoot],
  }));
  return withDangerousMod(config, [
    'ios',
    async (modConfig) => {
      const { platformProjectRoot } = modConfig.modRequest;
      const podfilePath = path.join(platformProjectRoot, 'Podfile');
      const podfile = await fs.promises.readFile(podfilePath, 'utf8');
      await fs.promises.writeFile(
        podfilePath,
        addSpecConformanceErrors(podfile, platformProjectRoot)
      );
      return modConfig;
    },
  ]);
};

module.exports = withSpecConformanceErrors;
