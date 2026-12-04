import * as React from 'react';
import { Button, Platform, Text, TextInput } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useVoice } from '../hooks/useVoice';
import { useLogging } from '../hooks/useLogging';
import { useCallControlsTest } from '../test-suites/call-controls';
import { useCallMessageTest } from '../test-suites/call-message';
import { useConnectOptionsTest } from '../test-suites/connect-options';
import { useErrorsTest } from '../test-suites/errors';
import { useIncomingCallManualTest } from '../test-suites/incoming-call-manual';
import { useOutgoingCallTest } from '../test-suites/outgoing-call';
import { useIceTest } from '../test-suites/ice-test';
import { useIncomingIceTest } from '../test-suites/incoming-ice-test';
import {
  useIncomingSelfCallDefaultCallKitTest,
  useIncomingSelfCallNativeTest,
  useIncomingSelfCallTest,
} from '../test-suites/incoming-self-call';
import { usePreflightTest } from '../test-suites/preflight';
import { useQualityWarningsTest } from '../test-suites/quality-warnings';
import { useRegistrationTest } from '../test-suites/registration';
import { useVoiceApiTest } from '../test-suites/voice-api';
import { TestStatus } from '../test-suites';
import { getToken } from '../utilities/token/get-token';

/**
 * NOTE: VBLOCKS-6582
 * As part of increasing code coverage, consider refactoring the command-bus
 * so that instead of starting whole test suites via the bus
 * ("outgoing-call-test"), we use more granular commands such as
 * "call.connect(...)".
 */

type TEST_SUITE_ID =
  | 'incoming-call-test-manual'
  | 'call-controls-test'
  | 'call-message-test'
  | 'preflight-test'
  | 'registration-test'
  | 'quality-warnings-test'
  | 'outgoing-call-test'
  | 'incoming-ice-test'
  | 'incoming-self-call-test'
  | 'incoming-self-call-default-callkit-test'
  | 'incoming-self-call-native-test'
  | 'voice-api-test'
  | 'errors-test'
  | 'connect-options-test'
  | 'ice-test';

export const Application = () => {
  // Intentional that we use the preflight test token by default for all suites
  // here. We're reusing the token generation for the other test apps and the
  // preflight test token works best here.
  const [token, setToken] = React.useState<string>(getToken);
  /**
   * Set at build time to run one suite on launch with no UI interaction.
   *
   * Needed because XCUITest cannot drive a device running iOS 16 or earlier
   * under Xcode 26: on-device testing goes through CoreDevice, which requires
   * iOS 17, so WebDriverAgent has no valid destination and Appium cannot open
   * a session. Plain install and launch still work, so a build carrying this
   * value plus a bundled token exercises a suite without a driver. Unset in
   * every normal build, which leaves behaviour unchanged.
   */
  const autorunSuiteId = process.env.EXPO_PUBLIC_AUTORUN_SUITE ?? '';

  const [testSuiteId, setTestSuiteId] =
    React.useState<string>(autorunSuiteId);
  const [testStatus, setTestStatus] = React.useState<TestStatus>('not-started');

  const logging = useLogging();

  const voice = useVoice(logging);

  const callControlsTest =
    useCallControlsTest(token, voice, logging, setTestStatus);
  const callMessageTest =
    useCallMessageTest(token, voice, logging, setTestStatus);
  const preflightTest =
    usePreflightTest(token, voice, logging, setTestStatus);
  const voiceApiTest =
    useVoiceApiTest(token, voice, logging, setTestStatus);
  const registrationTest =
    useRegistrationTest(token, voice, logging, setTestStatus);
  const errorsTest =
    useErrorsTest(token, voice, logging, setTestStatus);
  const qualityWarningsTest =
    useQualityWarningsTest(token, voice, logging, setTestStatus);
  const connectOptionsTest =
    useConnectOptionsTest(token, voice, logging, setTestStatus);
  const outgoingCallTest =
    useOutgoingCallTest(token, voice, logging, setTestStatus);
  const iceTest =
    useIceTest(token, voice, logging, setTestStatus);
  const incomingIceTest =
    useIncomingIceTest(token, voice, logging, setTestStatus);
  const incomingSelfCallTest =
    useIncomingSelfCallTest(token, voice, logging, setTestStatus);
  const incomingSelfCallDefaultCallKitTest =
    useIncomingSelfCallDefaultCallKitTest(token, voice, logging, setTestStatus);
  const incomingSelfCallNativeTest =
    useIncomingSelfCallNativeTest(token, voice, logging, setTestStatus);
  const incomingCallManualTest =
    useIncomingCallManualTest(token, voice, logging, setTestStatus);

  const performTest = React.useCallback(() => {
    if (testStatus !== 'not-started') {
      logging.log.error(JSON.stringify({
        message: 'test state not clean, to run another test refresh the JS ' +
          'runtime by closing and reopening the app, or restarting the JS ' +
          'runtime through the Metro bundler',
      }));
      return;
    }

    if (token.length === 0) {
      logging.log.error(JSON.stringify({
        message: 'no token, either bundle one or pass it via the UI'
      }));
      setTestStatus('failure');
      return;
    }

    const suites: Record<TEST_SUITE_ID, () => Promise<void>> = {
      'incoming-call-test-manual': incomingCallManualTest.perform,
      'call-controls-test': callControlsTest.perform,
      'call-message-test': callMessageTest.perform,
      'preflight-test': preflightTest.perform,
      'voice-api-test': voiceApiTest.perform,
      'registration-test': registrationTest.perform,
      'errors-test': errorsTest.perform,
      'quality-warnings-test': qualityWarningsTest.perform,
      'connect-options-test': connectOptionsTest.perform,
      'outgoing-call-test': outgoingCallTest.perform,
      'ice-test': iceTest.perform,
      'incoming-ice-test': incomingIceTest.perform,
      'incoming-self-call-test': incomingSelfCallTest.perform,
      'incoming-self-call-default-callkit-test':
        incomingSelfCallDefaultCallKitTest.perform,
      'incoming-self-call-native-test': incomingSelfCallNativeTest.perform,
    };

    // `hasOwnProperty` rather than a plain lookup so that a suite id naming an
    // inherited `Object.prototype` member - `toString`, `valueOf`,
    // `constructor` - does not resolve to that member and skip the guard below.
    const perform = Object.prototype.hasOwnProperty.call(suites, testSuiteId)
      ? (suites[testSuiteId as TEST_SUITE_ID] as
          | (() => Promise<void>)
          | undefined)
      : undefined;

    if (typeof perform === 'undefined') {
      logging.log.error(JSON.stringify({
        message: `invalid suite passed "${testSuiteId}"`,
      }));
      setTestStatus('failure');
      return;
    }

    // Logged before the suite runs so the log records which suite produced it.
    // A log file that was named incorrectly can still be identified from this
    // entry rather than by reading the suite's steps and inferring the suite
    // from them.
    logging.log.info(JSON.stringify({
      message: 'starting test suite',
      testSuiteId,
      platform: Platform.OS,
      startedAt: new Date().toISOString(),
    }));

    // Consider cleaning up all the suite-specific rejections and handle them
    // all here via a safelySettlePromise.
    // Also consider adding a generic timeout-race here so no test hangs
    // indefinitely.
    //
    // TODO: VBLOCKS-7138
    return perform();
  }, [
    callControlsTest.perform,
    callMessageTest.perform,
    preflightTest.perform,
    voiceApiTest.perform,
    registrationTest.perform,
    errorsTest.perform,
    qualityWarningsTest.perform,
    connectOptionsTest.perform,
    outgoingCallTest.perform,
    iceTest.perform,
    incomingIceTest.perform,
    incomingSelfCallTest.perform,
    incomingSelfCallDefaultCallKitTest.perform,
    incomingSelfCallNativeTest.perform,
    incomingCallManualTest.perform,
    logging.log,
    setTestStatus,
    testSuiteId,
  ]);

  const hasAutorun = React.useRef(false);
  React.useEffect(() => {
    if (!autorunSuiteId || hasAutorun.current) {
      return;
    }
    hasAutorun.current = true;
    void performTest();
  }, [autorunSuiteId, performTest]);

  return (
    <SafeAreaView>
      <Text>Twilio Access Token</Text>
      <TextInput
        testID='textInput_token'
        accessibilityLabel='textInput_token'
        placeholder='Enter Token'
        secureTextEntry={true}
        value={token}
        onChangeText={setToken}
      />

      <Text>Test Suite ID</Text>
      <TextInput
        testID='textInput_testSuiteId'
        accessibilityLabel='textInput_testSuiteId'
        placeholder='Enter Test Suite ID'
        value={testSuiteId}
        onChangeText={(text) => setTestSuiteId(text)}
      />

      <Text>Test Suite Status</Text>
      {/*
        * No accessibilityLabel here, deliberately, unlike the inputs and the
        * button. On iOS an accessibilityLabel on a Text replaces what XCUITest
        * reports as the element's text, so the orchestrator read back
        * "text_testSuiteStatus" instead of the status and waited forever. The
        * orchestrator selects this element by resource-id on Android instead.
        */}
      <Text testID='text_testSuiteStatus'>
        {testStatus}
      </Text>

      <Button
        testID='button_startTestSuite'
        accessibilityLabel='button_startTestSuite'
        title='Start Test Suite'
        disabled={testStatus !== 'not-started'}
        onPress={performTest}
      />

      <Text>Test Suite Output</Text>
      {/*
        * testID only, no accessibilityLabel, for the same reason as the status
        * element above: on iOS an accessibilityLabel on a Text replaces the
        * text XCUITest reports, which would hide the very output this exists
        * to expose. The orchestrator reads this when a suite does not pass.
        */}
      <Text testID='text_testSuiteOutput'>
        {JSON.stringify(logging.logEntries, null, 2)}
      </Text>
    </SafeAreaView>
  );
};

export default Application;
