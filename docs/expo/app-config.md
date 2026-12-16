# Using this library in an Expo app

This library supports Expo through a [config plugin](https://docs.expo.dev/config-plugins/introduction/).
The plugin applies the native settings the SDK needs during `expo prebuild`, so you do not edit
`AndroidManifest.xml`, `Info.plist` or your entitlements by hand. The plugin does not edit
`MainApplication` or `MainActivity`.

The same published package supports both Expo and framework-less (bare) React Native. There is no
separate Expo build and no fork.

## Requirements

This page covers the config plugin only. The Push Credential, access token server and device
requirements that every application needs are listed under
[Prerequisites](../../README.md#prerequisites) in the README. An app wired by this plugin alone
will build and run, but cannot place or receive a call without them.

- A [development build](https://docs.expo.dev/develop/development-builds/introduction/). **Expo Go
  is not supported**, because this library contains native code that Expo Go does not include.
- Expo SDK 52 through 58. These are the versions that build; see the compatibility matrix in the
  README. The plugin does not enforce a minimum, so newer versions may work but are untested.

## Setup

### 1. Install

```sh
npx expo install @twilio/voice-react-native-sdk
```

### 2. Add the plugin

In `app.json` or `app.config.js`:

```json
{
  "expo": {
    "plugins": ["@twilio/voice-react-native-sdk"]
  }
}
```

### 3. Add your Firebase configuration, for Android

Android push notifications require a Firebase project. Set `android.googleServicesFile` so Expo
installs your `google-services.json` and applies the Google Services Gradle plugin. Also set
`android.package`:

```json
{
  "expo": {
    "android": {
      "package": "com.example.voiceapp",
      "googleServicesFile": "./google-services.json"
    }
  }
}
```

This is required. Without it, incoming calls will not reach the device.

The `android.package` value in your app config must match the package name of the Android app that
is registered in your Firebase project, which is the `package_name` value in `google-services.json`.
Replace `com.example.voiceapp` with that package name. When the values differ, the Google Services
Gradle plugin fails the Android build.

The SDK declares the Android permissions that it needs, so `app.json` does not need an
`android.permissions` entry for calling.

### 4. Set the iOS microphone description

On iOS, the plugin sets `NSMicrophoneUsageDescription` to a default message. To show your own
message in the iOS permission prompt, set the `microphoneUsageDescription` [option](#options).
An `NSMicrophoneUsageDescription` that is already set in your app config takes precedence over
the option.

### 5. Prebuild

```sh
npx expo prebuild --clean
```

Re-run this after changing your app config or after switching branches. Prebuild regenerates the
native projects, so anything you edit inside `android/` or `ios/` by hand is discarded.

### 6. Register and place a call

After the prebuild, build and run the app as a [development build](https://docs.expo.dev/develop/development-builds/introduction/).
The following example registers for incoming calls, answers an incoming call, and places an
outgoing call. You will need to implement your own `getAccessToken()` function, which fetches an
[access token](https://www.twilio.com/docs/iam/access-tokens#create-an-access-token-for-voice)
from your server.

```ts
import { Platform } from 'react-native';
import { Call, CallInvite, Voice } from '@twilio/voice-react-native-sdk';

const voice = new Voice();

// On iOS, create the push registry when the application launches, before any sign-in.
if (Platform.OS === 'ios') {
  voice.initializePushRegistry().catch((error) => {
    console.error('Could not initialize the push registry', error);
  });
}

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
  const token = await getAccessToken();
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

The `To` parameter is passed to your TwiML application, so use the parameter names that your
TwiML expects.

## What the plugin does

| Mod | Effect |
| --- | --- |
| `withAndroidManifest` | Adds the `com.twilio.voice.launcher_window_flags` and `com.twilio.voice.launcher_permission_prompt` meta-data entries, both `"true"` unless an [option](#options) turns one off. When the Expo SDK version is resolvable from the app config, also adds a `com.twilio.voice.expo_version` meta-data entry carrying that version |
| `withMainActivity`, `withMainApplication` | Read only. Warn when `MainActivity` still uses `VoiceActivityProxy` or `MainApplication` still uses `VoiceApplicationProxy`, as a prebuild that does not clean the native projects leaves the 1.8 plugin code in place. A leftover `VoiceActivityProxy` applies the window flags and the permission prompt whatever the options say |
| `withInfoPlist` | Sets `NSMicrophoneUsageDescription` and adds `audio` and `voip` to `UIBackgroundModes`. When the Expo SDK version is resolvable, also sets `TwilioVoiceExpoVersion` |
| `withEntitlementsPlist` | Sets `aps-environment` |

On Android, the SDK sets itself up, so the plugin only writes the two launcher keys. The keys keep
the 1.8 behavior of the plugin. The launcher activity shows over the lock screen, and requests the
microphone, Bluetooth and notification permissions when the launcher activity starts. See the
[Android getting-started guide](../getting-started-android-kotlin.md#without-voiceactivityproxy)
for what each key does.

On iOS, the plugin never overwrites a value you set yourself. `UIBackgroundModes` is merged, not replaced,
and an `NSMicrophoneUsageDescription` or `aps-environment` already present in your app config wins.

The Expo SDK version is recorded in two places so that it reaches call insights. `Voice` reports it
from JavaScript, but an incoming call on Android runs before your JavaScript bundle has constructed
`Voice`, so the build-time value is what that path uses. Neither value affects call behaviour.

## Options

```json
{
  "expo": {
    "plugins": [
      [
        "@twilio/voice-react-native-sdk",
        {
          "apsEnvironment": "production",
          "microphoneUsageDescription": "Acme uses your microphone for calls.",
          "launcherWindowFlags": true,
          "launcherPermissionPrompt": true
        }
      ]
    ]
  }
}
```

| Option | Default | Purpose |
| --- | --- | --- |
| `apsEnvironment` | `development`, with a warning | The `aps-environment` entitlement. Set to `production` for release builds |
| `microphoneUsageDescription` | `This app uses the microphone for voice calls.` | The `NSMicrophoneUsageDescription` string shown in the iOS permission prompt |
| `launcherWindowFlags` | `true` | On Android, set to `false` to stop the launcher activity from showing over the lock screen |
| `launcherPermissionPrompt` | `true` | On Android, set to `false` to stop the launcher activity from requesting permissions when the launcher activity starts |

`launcherWindowFlags` and `launcherPermissionPrompt` default to `true`, because the 1.8 plugin
added `VoiceActivityProxy` to `MainActivity`, and `VoiceActivityProxy` applied both behaviors. The
defaults keep that behavior after the upgrade. Without this plugin, the SDK defaults both
behaviors to off.

`launcherWindowFlags` and `launcherPermissionPrompt` must each be `true` or `false`. Any other
value, including `undefined` from an unset environment variable, fails the prebuild.

When `launcherPermissionPrompt` is `false`, your application must request these permissions
itself, for example with `PermissionsAndroid`:

- `RECORD_AUDIO`.
- `BLUETOOTH_CONNECT`, on Android 12 and later.
- `POST_NOTIFICATIONS`, on Android 13 and later.

Clean the native projects when you prebuild after changing either option.

### `aps-environment`

This entitlement decides which APNs environment your VoIP token is issued against, and getting it
wrong is invisible: a release build with `development` builds successfully, `Voice.register()`
resolves, and incoming calls never arrive. Nothing at runtime reports it.

The plugin resolves it in this order, and warns during prebuild when it falls through to the default:

1. `ios.entitlements["aps-environment"]` in your app config.
2. An `aps-environment` another config plugin has already set.
3. The `apsEnvironment` plugin option.
4. `development`.

Set it in app config if you already manage entitlements there:

```json
{
  "expo": {
    "ios": {
      "entitlements": {
        "aps-environment": "production"
      }
    }
  }
}
```

## Upgrading from 1.8

The 1.8 plugin edited `MainApplication.kt` and `MainActivity.kt`. Clean the native projects when
you prebuild after the upgrade, so the native projects are generated without those edits. A
project that keeps the 1.8 edits, such as one upgraded without a clean prebuild, still builds and
still works. In such a project, setting `launcherWindowFlags` or `launcherPermissionPrompt` to
`false` has no effect until a clean prebuild removes the edits.

An app that removed this plugin in 1.8, because of an override conflict with another config plugin,
can add this plugin back. The plugin no longer declares `onNewIntent`, `onDestroy` or
`onTerminate`, so the conflict no longer happens.
