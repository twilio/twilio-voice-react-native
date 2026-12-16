# Getting Started on iOS

Please check out the following if you are new to Twilio's Programmable Voice or React Native.

- [Programmable Voice](https://www.twilio.com/docs/voice/sdks)
- [React Native](https://reactnative.dev/docs/getting-started)

Version 1.9.0 and later of the SDK supports TurboModules, which requires React Native 0.76 or later. Applications on earlier React Native versions should stay on 1.8.x.

When following the React Native environment setup guide, please ensure that "React Native CLI" is selected.

## iOS

Please note that the Twilio Voice React Native SDK is tightly integrated with the iOS CallKit framework. This provides the best call and audio experience, and requires the application to be run on a physical device to place or receive calls. CallKit and PushKit are unavailable in the iOS simulator, though the SDK itself loads and runs there.

Firstly, create a Bundle Identifier (Bundle ID) through the Apple Developer Portal. Then, create a Provisioning Profile for that Bundle ID and add physical devices to that profile. Those devices will also need to be registered to the developer account.

For incoming call push notifications, create a VoIP certificate through the Apple Developer Portal. Then, use the VoIP certificate to create a Push Credential in the Twilio Console. This Push Credential will be used as part of vending access tokens, and will enable a device to receive incoming calls.

For more information on Apple Push Notification Service, please see the Twilio Programmable Voice iOS Quickstart:
https://github.com/twilio/voice-quickstart-ios

### Capabilities

In Xcode, your application will need to define the following capabilities in order to make outgoing calls and receive incoming calls.

- Background Modes
  - Audio, AirPlay, and Picture in Picture
  - Voice over IP

- Push Notifications

- Microphone usage description (`NSMicrophoneUsageDescription`)

iOS shows the `NSMicrophoneUsageDescription` string in the microphone permission prompt, and iOS terminates an application that requests microphone access without the key. Describe why your application uses the microphone, for example "This app uses the microphone for voice calls." App Review can reject an application whose usage string does not explain the use.

## Wrapping Up
Once the above has been implemented in your application, the Twilio Voice React Native SDK is ready for usage on iOS platforms.

### Access Tokens
An Access Token is required to make outgoing calls or receive incoming calls. Please check out this [page](https://www.twilio.com/docs/iam/access-tokens#create-an-access-token-for-voice) for more details on creating Access Tokens.

For more details on access tokens, please see the [iOS](https://github.com/twilio/voice-quickstart-ios) and [Android](https://github.com/twilio/voice-quickstart-android) quickstart for examples.

### Usage
The following example demonstrates how to make and receive calls. You will need to implement your own `getAccessToken()` method.

For more information on the Voice React Native SDK API, refer to the [API Docs](https://github.com/twilio/twilio-voice-react-native/blob/latest/docs/api/voice-react-native-sdk.md) or see our [Reference App](https://github.com/twilio/twilio-voice-react-native-app).

```ts
import { Call, CallInvite, Voice } from '@twilio/voice-react-native-sdk';

const voice = new Voice();

// Create the push registry when the application launches, before any sign-in.
voice.initializePushRegistry().catch((error) => {
  console.error('Could not initialize the push registry', error);
});

voice.on(Voice.Event.Error, (error) => {
  console.error('Voice error', error);
});

// Handle incoming calls.
voice.on(Voice.Event.CallInvite, async (callInvite) => {
  callInvite.on(CallInvite.Event.Cancelled, () => {
    console.log('The caller hung up before the call was answered.');
  });

  try {
    const call = await callInvite.accept();
    call.on(Call.Event.Disconnected, () => {
      console.log('The call ended.');
    });
  } catch (error) {
    console.error('Could not accept the call invite', error);
  }
});

export async function register() {
  const token = await getAccessToken(); // you will need to implement this method for your use case
  await voice.register(token);
}

// Make an outgoing call.
export async function placeCall(to: string) {
  const token = await getAccessToken();
  const call = await voice.connect(token, { params: { To: to } });
  call.on(Call.Event.Connected, () => {
    console.log('The call connected.');
  });
  call.on(Call.Event.Disconnected, () => {
    console.log('The call ended.');
  });
  return call;
}
```

The `To` parameter is passed to your TwiML application, so use the parameter names that your TwiML expects.
