:warning: **Important**: Version `1.9.0` adds TurboModule support and requires React Native 0.76 or later. Applications on earlier React Native versions should stay on `1.8.x`. Please refer to this [section](#upgrading-to-190) for more details.

:warning: **Important**: If you are currently using a `2.0.0-preview.x` release and would like to migrate to `1.8.0` or later, please refer to this [section](#migrating-from-200-previewx) for more details.

1.9.0 (In Progress)
===================

## Upgrading to 1.9.0

Use this checklist when you move an application from `1.8.x` to `1.9.0`.

- Confirm that the application uses React Native 0.76 or later. Applications on
  earlier versions should stay on `1.8.x`.
- Handle rejections from `AudioDevice.select()`, `CallInvite.reject()`,
  `CallInvite.accept()` and `CallInvite.sendMessage()`, for example with `try`
  and `catch` around each `await`. On iOS, `CallInvite.accept()` and
  `CallInvite.sendMessage()` now reject in cases where earlier versions never
  settled or resolved. `AudioDevice.select()` and `CallInvite.reject()` now
  reject on both platforms.
- On Android, check for `InvalidStateError` instead of `InvalidArgumentError`
  when a call or call invite no longer exists.
- On Android, check the action and the extras of the intent that the launcher
  activity receives from an incoming call notification, not the intent flags.
- If the application patches the iOS native files, such as with
  `patch-package`, rename the patches to the `.mm` file names.
- On Android, optionally remove the `VoiceApplicationProxy` and
  `VoiceActivityProxy` wiring. The 1.8 wiring still works. Removing
  `VoiceActivityProxy` also turns off the lock screen display and the
  permission requests of the launcher activity. See
  [Launcher Activity Behavior](#launcher-activity-behavior).
- If the application uses the Expo config plugin, clean the native projects
  when you prebuild after the upgrade.

### Launcher Activity Behavior

The launcher activity keeps its 1.8 behavior after the upgrade. The behavior
covers two things. The launcher activity shows over the lock screen, and the
launcher activity requests the `RECORD_AUDIO`, `BLUETOOTH_CONNECT` and
`POST_NOTIFICATIONS` permissions. In 1.9.0, the
`com.twilio.voice.launcher_window_flags` and
`com.twilio.voice.launcher_permission_prompt` meta-data keys in
`AndroidManifest.xml` turn on each behavior. Both keys default to `false`.

| Your 1.8 setup | What 1.9.0 does | To change the behavior |
| --- | --- | --- |
| Bare, with `VoiceActivityProxy` | `VoiceActivityProxy` still applies both behaviors. | Removing `VoiceActivityProxy` turns off both behaviors. To keep a behavior, set its key to `true`. |
| Bare, without `VoiceActivityProxy` | Nothing changes. Both behaviors stay off. | Set a key to `true` to turn on its behavior. |
| Expo config plugin | The plugin sets both keys to `true`. The 1.8 plugin added `VoiceActivityProxy` for you, so both behaviors stay on. | Set the `launcherWindowFlags` or `launcherPermissionPrompt` plugin option to `false`. |

An Expo application upgraded without a clean prebuild keeps the 1.8
`VoiceActivityProxy` edits. The application behaves as in 1.8, but setting
`launcherWindowFlags` or `launcherPermissionPrompt` to `false` has no effect
until a clean prebuild removes the edits.

## Features

### TurboModules

- The SDK now supports TurboModules, which requires React Native 0.76 or later.
  - Android applications must apply the React Native Gradle plugin.
    Applications created from the React Native 0.71 or later template already
    include the plugin.
  - The SDK's `peerDependencies` now require `react-native` `>=0.76`, so
    package managers warn when an application uses an earlier version.

### Android Initialization

- The Android SDK now sets itself up when the application process starts. An
  application no longer needs the `VoiceApplicationProxy` and
  `VoiceActivityProxy` wiring in `MainApplication` and `MainActivity`. An
  application that keeps the wiring does not need to change. See the Android
  getting-started guides.
- An application without `VoiceActivityProxy` can turn on the 1.8 launcher
  activity behavior with two `AndroidManifest.xml` meta-data keys. Both keys
  default to `false`.
  - `com.twilio.voice.launcher_window_flags` lets the launcher activity show
    over the lock screen.
  - `com.twilio.voice.launcher_permission_prompt` makes the launcher activity
    request the microphone, Bluetooth and notification permissions.
- An application without the `VoiceApplicationProxy` and `VoiceActivityProxy`
  wiring now receives and answers incoming calls. The application also answers
  a call from the notification Accept action, and raises
  `CallInvite.Event.NotificationTapped` when the user taps the notification.
- The Expo config plugin has the new `launcherWindowFlags` and
  `launcherPermissionPrompt` options. Both options default to `true`. Set an
  option to `false` to turn off its key.

### RTCStats

- `RTCStats.IceCandidatePairStats` has the new `requestsReceived` and
  `responsesReceived` fields, and `RTCStats.RemoteTrackStats` has the new
  `bytesReceived` field. These fields hold the values that the native layer
  reports.

## Changes

### Android Initialization

- The SDK now sets itself up before `Application.onCreate()` runs. A
  `VoiceApplicationProxy.onCreate()` call in an application that keeps the 1.8
  wiring then does nothing. When the application removed the
  `androidx.startup.InitializationProvider` entry, the
  `VoiceApplicationProxy.onCreate()` call is what sets up the SDK.
- The SDK adds the `androidx.startup:startup-runtime` 1.1.1 dependency, and
  merges an `androidx.startup.InitializationProvider` entry into the
  application manifest. An application that removes that entry still works.
  The SDK then sets itself up the first time the application uses it.
- The launcher activity now receives a copy of the incoming call notification
  intent when the user taps the notification or its Accept action. The copy
  keeps the action and the extras, but not the intent flags, and can have
  `FLAG_ACTIVITY_BROUGHT_TO_FRONT` added. The launcher activity should check
  the action and the extras, not the intent flags.
- `CallInvite.Event.NotificationTapped` is now raised when the application
  becomes visible, instead of when the launcher activity is created. When the
  call invite is cancelled before the application is visible, the SDK does not
  raise `CallInvite.Event.NotificationTapped`, and the application receives
  `CallInvite.Event.Cancelled` instead. For example, on a locked phone, the
  permission dialog of `VoiceActivityProxy` can cover the launcher activity
  until the caller hangs up.
- `VoiceActivityProxy.onNewIntent()` and `VoiceActivityProxy.onCreate()` no
  longer pass the activity intent to the SDK. Launch intents and deep-link
  intents to the launcher activity no longer start the SDK.
- An incoming call notification that a 1.8 build posted, and that still shows
  after the upgrade, only opens the application.
- The Expo config plugin no longer edits `MainApplication.kt` and
  `MainActivity.kt`. The plugin writes the two launcher meta-data keys
  instead.
- Clean the native projects when you prebuild after the upgrade, so the native
  projects are generated without the 1.8 edits. A project that keeps the 1.8
  edits, such as one upgraded without a clean prebuild, still builds and still
  works.
- A leftover `VoiceActivityProxy` call still applies the window flags and the
  permission prompt when `launcherWindowFlags` or `launcherPermissionPrompt` is
  `false`. The prebuild now warns when `MainActivity` or `MainApplication` still
  has the 1.8 edits.
- The Expo config plugin no longer fails the prebuild when another config
  plugin overrides `onNewIntent`, `onDestroy` or `onTerminate`, or when
  `MainApplication` or `MainActivity` is a Java file. The plugin now fails the
  prebuild when `launcherWindowFlags` or `launcherPermissionPrompt` is not
  `true` or `false`.

### Errors

- On Android, a method now rejects with an `InvalidStateError` instead of an
  `InvalidArgumentError` when no native call or call invite matches the uuid.
  iOS already rejected with an `InvalidStateError` in this case. This applies
  to `Call.disconnect()`, `Call.getStats()`, `Call.hold()`, `Call.mute()`,
  `Call.postFeedback()`, `Call.sendDigits()`, `Call.sendMessage()`,
  `CallInvite.accept()` and `CallInvite.sendMessage()`. Android still rejects
  with an `InvalidArgumentError` when the uuid is not a valid UUID string.
  Applications that check for an `InvalidArgumentError` after a call or call
  invite ends should check for an `InvalidStateError` instead.

### iOS Native Files

- `TwilioVoiceReactNative.m` and the `TwilioVoiceReactNative+*.m` files now
  use the `.mm` extension. Applications that patch these files, such as with
  `patch-package`, must update the patches to the `.mm` file names.

### Native SDK versions

- Updated the native Twilio Voice SDK dependencies.

  - Twilio Voice Android SDK upgraded from `6.10.3` to `6.10.6`.

  - Twilio Voice iOS SDK upgraded from `6.13.6` to `6.13.7`.

### Deprecations

- `RTCStats.IceCandidatePairStats.requestsReceieved`,
  `RTCStats.IceCandidatePairStats.responsesRecieved` and
  `RTCStats.RemoteTrackStats.bytesRecieved` are deprecated. These misspelled
  fields never held a value. Use `requestsReceived`, `responsesReceived` and
  `bytesReceived` instead.

## Fixes

- `AudioDevice.select()` now rejects with an `InvalidStateError` when the audio
  device cannot be selected. Earlier versions resolved, and the selection
  silently did not apply. The method rejects in the following cases.
  - On both platforms, when no audio device matches the `AudioDevice` uuid.
  - On iOS, when the audio session refuses the route.
- `CallInvite.reject()` now rejects with an `InvalidStateError` when no native
  call invite matches the `CallInvite` uuid. Earlier versions resolved and
  discarded the failure.
- Fixed a memory leak when sending call messages. Earlier versions retained
  every sent message for the life of the application.

### Platform Specific Fixes

#### Android

- `CallInvite.isValid()` now resolves `true`. Earlier versions rejected.
- An application whose launcher is an `activity-alias` no longer crashes when
  the SDK shows the incoming call notification.
- `VoiceApplicationProxy.onCreate()` now sets up the SDK once, however many
  `VoiceApplicationProxy` objects the application creates. Earlier versions
  replaced the first `VoiceApplicationProxy` with each new one.

#### iOS

- `CallInvite.accept()` now rejects with an `InvalidStateError` when no native
  call invite matches the `CallInvite` uuid. Earlier versions never settled
  the promise. For example, no native call invite matches after the caller
  cancels the call invite, or after the call invite is declined from the
  CallKit UI.
- `CallInvite.sendMessage()` now rejects with an `InvalidStateError` after the
  `CallInvite` is accepted. Earlier versions sent the message on the accepted
  call instead. Use `Call.sendMessage()` on the `Call` that
  `CallInvite.accept()` resolves with instead.
- `CallInvite.reject()` now rejects with an `InvalidStateError` after the
  `CallInvite` is accepted. Earlier versions disconnected the accepted call
  instead.
- `CallInvite.sendMessage()` now rejects with an `InvalidStateError` when the
  native SDK drops the message. Earlier versions resolved with an
  `OutgoingCallMessage` that never raised the `Sent` or `Failure` event.
- Fixed the iOS podspec source URL. Installs through React Native or Expo
  autolinking were not affected.
- The high packet loss quality warning in the
  `Call.Event.QualityWarningsChanged` and `PreflightTest.Event.QualityWarning`
  events now arrives as `Call.QualityWarning.HighPacketLoss`
  (`high-packet-loss`). Earlier versions sent `high-packets-lost-fraction`,
  which matched no `Call.QualityWarning` value. Applications that compared
  against `high-packets-lost-fraction` should compare against
  `Call.QualityWarning.HighPacketLoss` instead.

## Known Issues

- On iOS, selecting the speaker while no call is in progress rejects, because
  the audio session can only route to the speaker during a call. Earlier
  versions resolved in this case without routing to the speaker. Select the
  speaker during a call instead.
- On iOS, selecting the earpiece audio device keeps the audio on a connected
  Bluetooth headset. The CallKit audio picker can route the audio to the
  earpiece. This was observed with 1.9.0-rc1.
- On Android, an application that builds a release with R8 enabled crashes on
  the first incoming call, and no incoming call notification appears. This was
  observed with 1.9.0-rc1. The issue has not been checked on earlier versions.
- On Android, an application on React Native 0.89 fails to build, because the
  compile SDK version that the SDK declares is too low. This affects bare React Native 0.89
  applications and Expo SDK 59 applications. iOS is not affected. SDK 1.8.2 has
  the same issue.
  - Bare applications can work around the issue. Set
    `TwilioVoiceReactNative_compileSdkVersion` to 36 or higher in the `ext`
    block of the root `android/build.gradle`.
  - No Expo workaround has been verified.

1.8.2 (December 7, 2026)
========================

## Fixes

### Platform Specific Fixes

#### Android

- Fixed app crashes when building call notifications.
  - An incoming call crashed the app when the caller identity contained `$`
    or `\`.
  - With a contact handle template set, an incoming call crashed the app when
    a custom TwiML parameter value used in the template contained `$` or `\`
    or was empty, or when any custom parameter key was not a valid regular
    expression.
  - An outgoing call crashed the app when the call recipient contained `$` or
    `\`.
  - A call crashed the app when the caller name was empty.
- The `${from}`, `${to}` and `${KEY}` placeholders in call notifications are
  now replaced literally, matching iOS. A custom parameter key now matches only
  its exact `${KEY}` placeholder.
- A `\` or `$0` in a caller identity, call recipient or custom parameter value
  now shows as sent. Before this change, a `\` that did not crash the app was
  dropped, so `C:\x` showed as `C:x`, and `$0` showed the placeholder itself.
  Apps that escape these characters to avoid the crash no longer need to on
  this version. Older versions still crash on unescaped values.
- When the caller name would be empty, the call notification now shows the
  `unknown_call_recipient` string resource, which defaults to `Unknown`.
- If building the caller name for a call notification fails, the call
  notification now shows the `unknown_call_recipient` string resource instead
  of crashing the app, so the call still rings.

1.8.1 (October 12, 2026)
========================

## Fixes

### Platform Specific Fixes

#### Android

- Fixed notification buttons acting on the wrong call when notifications for
  more than one call were posted at the same time. With two incoming calls
  ringing, "Answer" or "Decline" on the first call's notification acted on the
  second call, while the notification still showed the first caller. The
  hang-up button on concurrent active or outgoing calls was affected the same
  way. Each call's notification now carries its own `PendingIntent`s.

1.8.0 (September 24, 2026)
==========================

Expo support is now available on the existing 1.x release line, without changing how framework-less ("bare") React Native applications are set up. Expo applications only need to add a config plugin entry.

The `2.0.0-preview.x` releases introduced Expo support while we evaluated the integration through the preview channel. Delivering it on 1.x means no major-version upgrade is required. Development will continue on the 1.x line and the `2.0.0-preview.x` releases will no longer be maintained.

## Migrating from 2.0.0-preview.x

If you are currently using a `2.0.0-preview.x` release, migrate to `1.8.0` to continue receiving updates:

- Install `@twilio/voice-react-native-sdk@1.8.0` from npm. Because `1.8.0` has a lower semantic version than the preview releases, package managers will not automatically move applications from `2.0.0-preview.x` to `1.8.0`.

- If you are using Expo, configure the SDK using the config plugin described below. Existing manual `Info.plist`, entitlements, and Google Services configuration that is now handled by the plugin can be removed.

- If you are using bare React Native, we recommend you delete your fork and install `@twilio/voice-react-native-sdk@1.8.0` from npm. Bare React Native is supported natively in 1.8.0, and staying on a fork stops you receiving native SDK and security updates.

## Features

### Expo

- Expo applications are supported through a config plugin. Add
  `"@twilio/voice-react-native-sdk"` to `plugins` in your app config and run
  `expo prebuild`. See the [Expo setup guide](/docs/expo/app-config.md).

  A [development build](https://docs.expo.dev/develop/development-builds/introduction/)
  is required. Expo Go is not supported, because this library contains native
  code that Expo Go does not include.

  Set `android.googleServicesFile` in your app config. Expo installs your
  `google-services.json` and applies the Google Services Gradle plugin from it,
  and incoming calls will not reach the device without it.

  Exercised on Expo SDK 52 through 57.

### ICE configuration

- Added support for custom ICE servers and ICE transport policy on outgoing
  calls started with `Voice.connect`, via the new `iceServers` and
  `iceTransportPolicy` options.

- The same two options are supported when accepting an incoming call with
  `CallInvite.accept`.

### AudioDevice

- Added `AudioDevice.nativeType`, which exposes the audio device type exactly as
  reported by the native layer, alongside the well-known `AudioDevice.type`.

## Changes

- Updated the native Twilio Voice SDK dependencies.

  - Twilio Voice Android SDK upgraded from `6.7.1` to `6.10.3`.

  - Twilio Voice iOS SDK upgraded from `6.13.3` to `6.13.6`.

- Errors raised by native methods are now consistently surfaced as
  `TwilioErrors` subclasses. Previously this applied to some methods but not
  others: `Voice.connect` and `CallInvite.accept` already constructed a typed
  error, while methods such as `Call.mute`, `Call.disconnect` and
  `Voice.getVersion` let the underlying React Native bridge error propagate.

  This changes what those methods throw. Where the native layer reports a
  Twilio error code, the error is the matching `TwilioErrors` subclass and
  `code` carries that code, as before. Where it reports a failure without a
  code, the error is now an `InvalidStateError`, an `InvalidArgumentError` or
  an `UnexpectedNativeError`, and `code` on those three is `undefined` --
  1.7.0 gave the React Native bridge's generic `'EUNSPECIFIED'` there.

  Applications that read the bridge's undocumented `error.userInfo` property,
  or that relied on `code` being present, should read `error.message` and
  branch on `instanceof` instead:

  ```ts
  import { TwilioErrors } from '@twilio/voice-react-native-sdk';

  try {
    await call.mute(true);
  } catch (error) {
    if (error instanceof TwilioErrors.InvalidStateError) {
      // the call was not in a state that can be muted
    }
  }
  ```

- Updated the local TypeScript version used by the library.

## Fixes

- Fixed the Expo SDK version being absent from call insights metadata.

  `Voice` records the version natively during construction. That call was
  fire-and-forget, so a call, registration or preflight test started shortly
  after construction could reach the native layer first. On iOS the native SDK
  memoizes publisher metadata on the first insights event, so a miss there
  persisted for the rest of the application session. `connect`, `register`,
  `unregister`, `runPreflight` and `initializePushRegistry` now wait for the
  version to be recorded. Failing to record it can no longer reject any of
  them.

  Separately, the version was not reported at all for applications running an
  over-the-air update, whose manifests nest the app config under
  `extra.expoClient` rather than carrying `sdkVersion` at the top level.

  `CallInvite.accept` now waits for it as well, and the config plugin records
  the version in the built application -- as Android manifest meta-data and as
  an iOS `Info.plist` key -- so that an incoming call on a cold start reports
  it too. That path runs before the application's JavaScript has constructed
  `Voice`, so no amount of waiting in JavaScript could have covered it.

- Fixed an unresolved native module surfacing as a `TypeError` naming a
  property rather than an error naming the cause. Importing the SDK into an
  application whose native code is missing -- not rebuilt since the dependency
  was added, `pod install` not run, or running in Expo Go -- now throws an
  `InvalidStateError` listing what to check. React Native raises its own
  invariant for this on iOS but not on Android, so on Android the first symptom
  came from wherever the module was first read.

- Fixed `new Voice()` being able to throw. Recording the Expo SDK version is
  telemetry and is documented as never preventing a call, registration or
  preflight test, but a synchronous failure from the native binding propagated
  out of the constructor rather than being swallowed.

### Platform Specific Fixes

#### Android

- Fixed `Call.hold` and `Call.mute` returning an incorrect value.

- Fixed `CallInvite.sendMessage`.

- Fixed null pointer exception crashes that could occur when accepting or
  rejecting invalid `CallInvite`s from the native notification.

- Fixed `AudioDevice.uuid` changing whenever the available audio devices were
  re-evaluated, which happens when a device is selected. An application that
  selected a device and then compared `selectedDevice.uuid` against the device
  it had selected saw a mismatch even though the correct device was active. A
  device now keeps its `uuid` for as long as it remains available.

- Fixed audio device types being misreported in release builds where a code
  shrinker had renamed the underlying AudioSwitch classes.

- Fixed `getAudioDevices` dropping a device when two devices of the same type
  reported the same name, which two headsets of the same model do. The two
  shared one `uuid`, so the list returned one entry short and the `uuid` that
  went missing was no longer accepted by `selectAudioDevice`. Selecting a
  device triggers a re-evaluation, so the list shrank immediately after a
  selection.

#### iOS

- Fixed `PreflightTest` rejection paths.

- Fixed `Voice.connect` never settling when CallKit rejected the start-call
  transaction, for example while another call was already active. The promise
  stayed pending for the lifetime of the application, so the caller saw a hang
  rather than an error. It now rejects with the reason CallKit reported.

  The same promise is now owned by whichever path settles it first, keyed by
  the call's UUID. Previously the resolver was stored only after the CallKit
  transaction had already started, so a fast failure could still find no
  resolver and hang; the success path did not clear it, so a later failure
  could settle an already-settled promise; and it was read and written from two
  queues without synchronization.

- Fixed `Voice.connect` never settling when the Twilio Voice iOS SDK declined
  to create the call. It now rejects with an `InvalidStateError`.

- Fixed `AudioDevice.uuid` changing whenever the available audio devices were
  re-evaluated, the same defect fixed on Android above. A device now keeps its
  `uuid` for as long as it remains available.

- Fixed the speaker output override never being cleared. After the speaker had
  been selected once, selecting any other device moved only the input, so audio
  kept playing out of the speaker and `getAudioDevices` correctly reported
  `Speaker` as the active route.

2.0.0-preview.2 (April 29, 2026)
================================

## Features

- Added support for custom ICE servers and ICE transport policy for outgoing calls initiated with `Voice.connect` via the new `iceServers` and `iceTransportPolicy` options.

## Changes

- Updated the native Twilio Voice iOS SDK and Twilio Voice Android SDK dependencies.

  - Twilio Voice Android SDK upgraded from `6.7.1` to `6.10.3`.

  - Twilio Voice iOS SDK upgraded from `6.13.3` to `6.13.6`.

2.0.0-preview.1 (January 5, 2026)
=================================

## Features

- Version 2.x of the Twilio Voice React Native SDK adds out-of-the-box support for Expo, allowing the SDK to be used in Expo projects without manual native code. See the [Expo setup documentation](/docs/expo/app-config.md) for more information on how to configure your Expo application.

  If you are using the Twilio Voice React Native SDK version 2.x in an existing framework-less (bare) React Native application, please follow this [Bare React Native setup guide](/docs/bare-rn-support-guide.md).

## Changes

- Updated local Typescript version used by the library.

1.7.0 (October 8, 2025)
=======================

## Features

### PreflightTest

- You can now perform a `PreflightTest` to help evaluate the quality of calls made on a device ahead of time. Please see this documentation for more details: [Mobile SDK PreflightTest](https://www.twilio.com/docs/voice/sdks/mobile-preflight-test).

## Changes

### Platform Specific Changes

#### iOS

- Updated the Twilio Voice iOS SDK version to `6.13.3`. This update fixes a Bluetooth device type deprecation warning when building with Xcode 26.

## Fixes

- The call contact handle template feature now caches the set value. This fixes an issue where the handle template value would be `null` when an incoming call was received and the React Native JS runtime was not initialized or was restarted by the OS.

1.6.1 (July 7, 2025)
====================

## Changes

### Platform Specific Changes

#### Android

- Added Bluetooth permissions to the Twilio Voice RN SDK manifest.

## Fixes

### Platform Specific Fixes

#### Android

- Updated Audioswitch library to version `1.2.2`. This should fix missing Bluetooth audio devices on Android platforms.

1.6.0 (June 18, 2025)
=====================

## Features

- Added support for React Native applications using the New Architecture. If you are migrating your app from the Old Architecture to the New Architecture, and are already using the Twilio Voice React Native SDK, you will need to adjust your `MainApplication.java` file. Please see the updated Getting Started docs for [Java](/docs/getting-started-android-java.md) or [Kotlin](/docs/getting-started-android-kotlin.md).

  - If you are encountering this error:
  `java.lang.IllegalArgumentException: You can call getDefaultReactHost only with instances of DefaultReactNativeHost` when attempting to use this SDK with a NewArch application, please update your application logic in accordance with our updated Android Getting Started guides as linked above.

1.5.0 (April 2, 2025)
===================

## Fixes

### Platform Specific Fixes

#### Android

- Updated the RNModule methods to invoke all Voice Service API methods from only
  the main thread.


1.4.0 (Feb 11, 2025)
====================

## Changes

### Platform Specific Changes

#### Android

- Updated the Twilio Voice Android SDK dependency to `6.7.1`.

#### iOS

- Updated the Twilio Voice iOS SDK dependency to `6.12.1`.


1.3.0 (Dec 10, 2024)
====================

## Changes

- Added a new API for customizing the displayed name for incoming calls in CallKit on iOS.
  See `voice.setIncomingCallContactHandleTemplate` and the associated API docs for more information.

- Added a new API for customizing the displayed name for outgoing, incoming, and answered call notifications on Android.
  See `voice.setIncomingCallContactHandleTemplate` and `voice.connect` for more information.

## Fixes

- Fixed a scenario where posting feedback for a call with the `Echo` issue would not post correctly to Twilio Insights.

1.2.1 (Oct 31, 2024)
====================

## Features

### Platform Specific Features

#### Android

- Added opt-out functionality for the built-in Firebase Messaging service.
  Please see [this document](/docs/out-of-band-firebase-messaging-service.md) for more details.

## Fixes

### Platform Specific Fixes

#### Android

- Fixed crash issue where system restarts service without an Intent (intent == null).


1.2.0 (Sep 16, 2024)
====================

## Changes

### Call Message Events (GA)

The Call Message Events feature in the Twilio Voice React Native SDK, previously released in `1.0.0` as Beta, is promoted to Generally Available (GA).

- **(Breaking)** The error code for attempting to send a call message with a payload size exceeding maximum limits has changed from `31209` to `31212`.

- The behavior of `call.sendMessage` has been changed to support future `contentType`s.
  Please see the [API Docs](https://github.com/twilio/twilio-voice-react-native/blob/latest/docs/api/voice-react-native-sdk.callmessage_interface.md) for more information.

### Platform Specific Changes

#### Android

- Now pulling version `6.6.2` of the Twilio Voice Android SDK.

#### iOS

- Now pulling version `6.11.2` of the Twilio Voice iOS SDK.

1.1.1 (Aug 28, 2024)
====================

## Changes

### Platform Specific Changes

#### Android

- Bumped `minSdkVersion` to `23` to match the latest versions of React Native.

## Fixes

### Platform Specific Fixes

#### Android

- Fixed crash issue on API 34 when activity is not running in background or foreground and an incoming call is received.

- Fixed some RTCStats members not available on Android. Specifically, `mos`, `bytesSent`, and `bytesReceived`.

1.1.0 (Aug 20, 2024)
====================

## Features

### Platform Specific Features

#### Android

- Added support for Android 34.

- The SDK now gracefully handles missing microphone permissions on the Android platform.
  When using the Javascript API, `callInvite.accept()` and `voice.connect()` will now reject with error `PermissionsError` and code `31401`.
  When accepting an incoming call through the native notification, the analogous `31401` error can be caught by attaching a listener to `voice.on(Voice.Event.Error, ...)`. See the following example:
  ```ts
  voice.on(Voice.Event.Error, (error) => {
    // handle error
    if (error.code === 31401) {
      // show the end-user that they did not give the app the proper permissions
    }
  });
  ```

## Fixes

### Platform Specific Fixes

#### iOS

- Resolved an issue where Call Messages were not being constructed with the specified `contentType` or `messageType`.

- Resolved an issue where some `OutgoingCallMessage.Event.Failure` events were not being raised due to a race condition.

## Changes

### Call Message Events (Beta)

- **(Breaking)** Removed `CallMessage.MessageType` and `CallMessage.ContentType` enumerations and types. These types have been replaced by `string`.

- **(Breaking)** Simplified the `Call` and `CallInvite` APIs for sending call messages. `Call.sendMessage` and `CallInvite.sendMessage` now take a plain-JS object, or interface, as a parameter.

The following is an example of the updated API considering the above changes.

For outgoing calls:
```ts
const call = await voice.connect(...);
const outgoingCallMessage = await call.sendMessage({
  content: { foo: 'bar' },
  contentType: 'application/json',
  messageType: 'user-defined-message',
});
```

For call invites:
```ts
voice.on(Voice.Event.CallInvite, (callInvite) => {
  const outgoingCallMessage = await callInvite.sendMessage({
    content: { foo: 'bar' },
    contentType: 'application/json',
    messageType: 'user-defined-message',
  });
});
```

- Added new error codes. See the following table for details:
  | Error Code | Description |
  | --- | --- |
  | 31210 | Raised when a Call Message is sent with an invalid message type. |
  | 31211 | Raised when attempting to send a Call Message before the Call/CallInvite is ready to send messages. This can typically happen when the Call/CallInvite is not yet in a ringing state. |

1.0.0 (Mar 25, 2024)
====================

Twilio Voice React Native SDK has now reached milestone `1.0.0` and is Generally
Available (GA). Included in this version are the following.

## Features

### Call Message Events (Beta)

- Allow sending and receiving "user-defined" messages during an ongoing Voice Call and during a pending Call Invite.
- To send a CallMessage, and handle `sent` and `failure` cases:
```ts
const message = new CallMessage({
   content: { key1: 'This is a messsage from the parent call' },
   contentType: CallMessage.ContentType.ApplicationJson,
   messageType: CallMessage.MessageType.UserDefinedMessage
});
const outgoingCallMessage: OutgoingCallMessage = await call.sendMessage(message);

outgoingCallMessage.addListener(OutgoingCallMessage.Event.Failure, (error) => {
   // outgoingCallMessage failed, handle error
});

outgoingCallMessage.addListener(OutgoingCallMessage.Event.Sent, () => {
    // outgoingCallMessage sent
});
```
- To `receive` a CallMessage:
```ts
call.addListener(Call.Event.MessageReceived, (message: CallMessage) => {
  // callMessage received
});
```
- Related docs: https://www.twilio.com/docs/voice/sdks/call-message-events

## Fixes

- Fixed and improved the docstrings for the `Voice` and `Call` listeners. The descriptions of the events and listeners should now point to the correct docstrings.
- Call quality warning events should now properly pass arguments to listener functions.

## Changes

- The API for `call.getInitialConnectedTimestamp()` has now changed.
  Please see the API documentation [here](https://github.com/twilio/twilio-voice-react-native/blob/latest/docs/api/voice-react-native-sdk.call_class.getinitialconnectedtimestamp_method.md) for details.
  The method `call.getInitialConnectedTimestamp()` now returns a `Date` object.
  ```ts
  const call = voice.connect(...);
  const date = call.getInitialConnectedTimestamp();
  const millisecondsSinceEpoch = date.getTime();
  ```

- The API for Call Invite events has now changed.

  The following events have been moved from the `Voice` class to the `CallInvite` class:
  - `Voice#callInviteAccepted` is now `CallInvite#accepted`
  - `Voice#callInviteRejected` is now `CallInvite#rejected`
  - `Voice#callInviteNotificationTapped` is now `CallInvite#notificationTapped`
  - `Voice#cancelledCallInvite` is now `CallInvite#cancelled`

  Please see the `Voice` class API documentation [here](https://github.com/twilio/twilio-voice-react-native/blob/latest/docs/api/voice-react-native-sdk.voice_class.md) for details.

  Please see the `CallInvite` class API documentation [here](https://github.com/twilio/twilio-voice-react-native/blob/latest/docs/api/voice-react-native-sdk.callinvite_class.md) for details.

- Call Notifications can be customized on Android.

  The following features regarding a call notificaiton can now be modified
  - incoming/outgoing/answered call notification tray icon
  - name of caller/or recipient

  The incoming/outgoing/answered call notification tray icon can be changed by adding a drawable resources with the following id to your application
  - `incoming_call_small_icon` for incoming call notifications
  - `answered_call_small_icon` for answered call notifications
  - `outgoing_call_small_icon` for outgoing call notifications

  The name of the caller/or recipient of a call in the notification can be set by adding the following string resources with the following ids to your application.
  - `incoming_call_caller_name_text` for incoming call notifications
  - `outgoing_call_caller_name_text` for outgoing call notifications
  - `answered_call_caller_name_text` for answered call notifications
  NOTE: For `incoming_call_caller_name_text` & `answered_call_caller_name_text`, the substring `${from}` will be replaced with the caller and for `outgoing_call_caller_name_text`, the substring `${to}` will be replaced with the recipient of the call (if available, defaulting to "unknown").

- Custom functionality around the `displayName` TwiML parameter has been removed.

  In previous versions of the SDK, passing a custom TwiML parameter `displayName` would override the notification on Android platforms. Now, this functionality has been removed and notification customization is handled with the above features.

### Platform Specific Changes

#### Android
- Call timestamp now in simplified ISO-8601 format, not stored as a double from epoch.
- Uses system provided notification styles for incoming & ongoing calls. This insures visual consistency between devices.
- Fixed issue where call records were not being removed after call was ended.


#### iOS
- The call connected timestamp is now in simplified ISO-8601 format.
- A new method `CallInvite.updateCallerHandle()` has been added. Use this method to update the caller's name displayed in the iOS system incoming call UI. This method is specific to iOS and unavailable in Android.

1.0.0-beta.4 (Jan 11, 2024)
===========================

Twilio Voice React Native SDK has now reached milestone `beta.4`. Included in this version are the following.

## Fixes

### Platform Specific Features

#### JS
- Fixed an issue with exported types. Typescript language server hinting should now properly prioritize the narrower, more helpful, event-emitter types.
- Narrowed the `CustomParameters` type to `Record<string, string>` instead of `Record<string, any>`.
- Fixed inconsistency with `AudioDevice` typings, preferring `undefined` over `null` for optional values.
- Fixed an issue with `call.isMuted()` and `call.isOnHold()` APIs. They should now always return `boolean | undefined` instead of potentially returning `null`.
- Fixed an issue with `call.getFrom()`, `call.getTo()`, and `call.getSid()` APIs. They should now always return `string | undefined` instead of potentially returning `null`.

#### iOS
- Fixed a bug where the call invite results in a rejected event when the call is hung up by the caller.
- Fixed a bug where the `registered` and `unregistered` events are not fired on iOS.
- Fixed an issue where timestamps emitted by the iOS layer were in the wrong units (seconds instead of milliseconds).

#### Android
- Replace frontline notification images with generic phone images
- In call notifications now display when accepting a call from JS application
- Audio routing for incoming and outgoing calls are now correctly routed
- Internal simplification of call accepted/rejected intent message paths
- Refactored internals & added permissions for Bluetooth and notifications. *Please Note that these changes require changes to the application integrating the SDK. For more information, please refer to the [Beta.4 migration guide](docs/migration-guide-beta.4.md).*


1.0.0-beta.3 (August 26, 2023)
==============================

Twilio Voice React Native SDK has now reached milestone `beta.3`. Included in this version are the following.

## Features

- Added documentation about outgoing call ringback tones.
- Added more call info persistance. The native layers will now persist call state and initial connected timestamps.

### Platform Specific Features

#### iOS
- Applications can now choose to use their own iOS PushKit implementation or delegate the incoming call handling to the SDK's default handler by calling the `Voice.initializePushRegistry()` method, referred henceforth as the "SDK PushKit handler".

  Note that when not using the "SDK PushKit handler", applications will need to notify the SDK upon receiving PushKit device token updates so the SDK can perform registration properly. Applications will also need to notify the SDK upon receiving push notifications so the SDK can report incoming calls to the iOS CallKit framework properly. See [docs/applications-own-pushkit-handler.md](docs/applications-own-pushkit-handler.md) for more details.

#### Android
- Incoming call notifications can now be tapped to bring the application into the foreground.
- Tapping on an incoming call notification will emit an event.
  See `Voice.Event.CallInviteNotificationTapped` for more information.
- Use latest versions of Twilio Voice Android SDK and the Audioswitch libraries.

## Fixes

### Platform Specific Fixes

#### iOS
- Fixed a bug where switching from Bluetooth to the iOS earpiece during a call does not have any effect or error.
- Fixed an issue where audio device types were incorrectly labeled using capitalized descriptions. I.e. `Earpiece` instead of `earpiece`.
- Fixed return value of `Call.mute` and `Call.hold` to return the new mute/hold value. Thanks to our community (@treycucco with PR #164) for this addition!

#### Android
- `IncomingCallService` now specifies foreground service type MICROPHONE on `API >= 30` devices.
  This fixes issues with microphone access for backgrounded apps.
  Note that this change also resulted in the compiled SDK verison being bumped to `33` from `29`.

1.0.0-beta.2 (June 23, 2023)
============================

Twilio Voice React Native SDK has now reached milestone `beta.2`. Included in this version are the following.

## Fixes

- Pinned to a specific version of the Twilio Voice iOS SDK. This fixes issues with some builds failing on iOS platforms.
- Fixed the Intent flags on Android platforms. This fixes issues with the application crashing on newer versions of Android.
- Calls will now persist their state through JS runtimes. Now, if the React Native JS layer encounters a restart, and if your code performs `Voice.getCalls`, the `Call` objects will now have the proper state.

## Features

- Calls will now persist a timestamp (millseconds since epoch) of when they initially receive the `Call.Event.Connected` event.
  See `Call.getInitialConnectedTimestamp`.

1.0.0-beta.1 (March 10, 2023)
=============================

Twilio Voice React Native SDK is now in beta! Please see the following changes with this new release.
Additionally, we are also introducing the new Twilio Voice React Native Reference App as an example implementation of the Twilio Voice React Native SDK and serves to inspire developers who want to leverage the power of Twilio Programmable Voice in their React Native applications. Please see this [page](https://github.com/twilio/twilio-voice-react-native-app) for more details.

## Changes
- The integration testing app formerly under `example/` has been renamed/moved to `test/app/`.
- The React Native dependency within the integration testing app has been updated from `0.63.4` to `0.66.5`.

### API Changes
- The `voice.connect` method now has the following function signature
  ```ts
  voice.connect(token: string, options?: Voice.ConnectOptions);

  interface Voice.ConnectOptions {
    contactHandle?: string;
    params?: Record<string, string>;
  }
  ```
  Not passing an options object or leaving any member of the options object undefined will result in those options using default values.
  See the API documentation for descriptions of options [here](https://github.com/twilio/twilio-voice-react-native/blob/1.0.0-beta.1/docs/voice-react-native-sdk.md).

## Features

- The SDK now exports error classes and emits error objects specific to an error code. See the below code snippet for usage.
  ```ts
  import { TwilioErrors } from '@twilio/voice-react-native-sdk';
  // ...
  voice.on(Voice.Event.Error, (error: TwilioErrors.TwilioError) => {
    if (error instanceof TwilioErrors.AuthorizationErrors.AccessTokenInvalid) {
      // Update your UI to reflect an invalid access token.
    }

    // Alternatively, your application logic can use the error code.

    if (error.code === 20101) {
      // Update your UI to reflect an invalid access token.
    }
  });
  ```
  See the [API Docs](https://github.com/twilio/twilio-voice-react-native/blob/1.0.0-beta.1/docs/voice-react-native-sdk.twilioerrors_namespace.md) for all error classes.

## Fixes

- Fixed an issue where some types on the `Call` and `Voice` classes were being incorrectly exported. Types and references to `addEventListener` are instead now correctly exported as `addListener`.
- Fixed an issue where available audio devices were sometimes incorrectly emitted and returned by the SDK on Android platforms. This occurs more frequently in development environments when the JS bundle is reloaded, but could happen in production environments as well.
- Fixed a warning that occurred on more recent versions of React Native when the SDK constructed a `NativeEventEmitter`.
- Fixed an issue where devices running Android 12+ encountered crashes when receiving an incoming call or making an outgoing call.

1.0.0-preview.1 (September 1, 2022)
===================================

- This is the initial preview release of Twilio Voice React Native SDK. Please check out the [README](README.md) for more details.
