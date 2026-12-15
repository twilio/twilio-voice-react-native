# Getting Started on Android
Please check out the following if you are new to Twilio's Programmable Voice or React Native.

- [Programmable Voice](https://www.twilio.com/docs/voice/sdks)
- [React Native](https://reactnative.dev/docs/getting-started)

Version 1.9.0 and later of the SDK supports TurboModules, which requires React Native 0.76 or later. Applications on earlier React Native versions should stay on 1.8.x.

When following the React Native environment setup guide, please ensure that "React Native CLI" is selected.

## Android
To get started on Android, you will need a Firebase project and a `google-services.json` file generated for that project. Place this file in the `android/app/` folder of your React Native project.

For more information on Firebase and Push Credentials, please see the Twilio Programmable Voice Android Quickstart:
https://github.com/twilio/voice-quickstart-android#quickstart

### Gradle Dependencies
You will also need to add the Google Services Gradle Plugin as a dependency in your Gradle build files.

In your `android/build.gradle`:
```
buildscript {
    // excluded for brevity
    ...

    dependencies {
        // excluded for brevity
        ...
        classpath("com.google.gms:google-services:4.4.1")
    }
}
```

And in your `android/app/build.gradle`:
```
apply plugin: "com.google.gms.google-services"
```

### Native Code
Starting with 1.9.0, the SDK sets itself up when the application process
starts. An application does not need to add `VoiceApplicationProxy` or
`VoiceActivityProxy`. An application upgraded from 1.8 can keep that wiring or
remove it. The 1.8 wiring still compiles and still works.

#### Without `VoiceActivityProxy`
`VoiceActivityProxy` also sets up the launcher activity in two ways. It lets
the launcher activity show over the lock screen, and it requests the
permissions that calls need. An application without `VoiceActivityProxy` gets
neither by default. Starting with 1.9.0, such an application can turn each one
on with a new meta-data key inside `<application>` in
`android/app/src/main/AndroidManifest.xml`:

```xml
<application>
    <!-- Excluded for brevity -->
    ...

    <meta-data
        android:name="com.twilio.voice.launcher_window_flags"
        android:value="true" />
    <meta-data
        android:name="com.twilio.voice.launcher_permission_prompt"
        android:value="true" />
</application>
```

| Key | Default | Effect when `true` |
| --- | --- | --- |
| `com.twilio.voice.launcher_window_flags` | `false` | The launcher activity shows over the lock screen, turns the screen on and keeps the screen on, as `VoiceActivityProxy` does |
| `com.twilio.voice.launcher_permission_prompt` | `false` | The launcher activity requests the missing permissions when the launcher activity starts. The launcher activity also shows a rationale toast for each permission that the user denied before |

Both keys default to `false`, so upgrading does not add the lock screen display
or the permission requests to an application that did not wire
`VoiceActivityProxy` in 1.8.

Both keys apply to the activity that the launcher starts, including the target
of an `activity-alias`. A splash activity that starts another activity and
calls `finish()` in `onCreate()` gets the window flags, and the activity it
starts does not. The splash activity finishes before `onStart()`, so the SDK
requests no permissions. Such an application must request the permissions
itself. A key value other than `true` or `false` is ignored,
and the SDK logs a warning.

Without `com.twilio.voice.launcher_permission_prompt`, the application must
request these permissions itself, for example with `PermissionsAndroid`:

- `RECORD_AUDIO`.
- `BLUETOOTH_CONNECT`, on Android 12 and later.
- `POST_NOTIFICATIONS`, on Android 13 and later.

The rationale toast text comes from the
`twiliovoicereactnative_rationale_microphone`,
`twiliovoicereactnative_rationale_bluetooth` and
`twiliovoicereactnative_rationale_notifications` string resources. Override
these string resources in your application to translate the text.

#### Keeping the 1.8 wiring
An application that keeps `VoiceActivityProxy` does not need the keys above,
because `VoiceActivityProxy.onCreate()` still applies the window flags and
requests the permissions. When the application keeps `VoiceActivityProxy` and
also sets `com.twilio.voice.launcher_permission_prompt`, the user still sees
one permission request with the `VoiceActivityProxy` rationale toasts.

The SDK now handles the incoming call notification actions itself.
`VoiceActivityProxy.onNewIntent()` no longer does anything. The
`VoiceApplicationProxy.onCreate()` call does nothing unless the application
removed the `androidx.startup.InitializationProvider` entry from its manifest.
In that case, the `VoiceApplicationProxy.onCreate()` call is what sets up the
SDK, so keep the call.

The rest of this section shows the 1.8 wiring in Java.

> React Native 0.73 made Kotlin the default for `MainActivity`/`MainApplication`,
> and the SDK's own test application in
> `test/app/android/app/src/main/java/com/example/twiliovoicereactnative` is
> Kotlin only. This guide is preserved for applications that still ship Java
> `MainActivity.java`/`MainApplication.java`. If you are starting from a recent
> template, use the [Kotlin guide](./getting-started-android-kotlin.md)
> instead.

The following sections detail the Java changes you will need to make in your application.

##### `MainActivity`
Within your `MainActivity.java` file, you will need to instantiate a `VoiceActivityProxy` and "hook" its methods into your application's `MainActivity`.

Here is an example of how to instantiate the `VoiceActivityProxy` class:
```java
public class MainActivity extends ReactActivity {
  private final VoiceActivityProxy voiceActivityProxy = new VoiceActivityProxy(
    this,
    permission -> {
      if (Manifest.permission.RECORD_AUDIO.equals(permission)) {
        Toast.makeText(
          MainActivity.this,
          "Microphone permissions needed. Please allow in your application settings.",
          Toast.LENGTH_LONG).show();
      } else if ((Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) &&
        Manifest.permission.BLUETOOTH_CONNECT.equals(permission)) {
        Toast.makeText(
          MainActivity.this,
          "Bluetooth permissions needed. Please allow in your application settings.",
          Toast.LENGTH_LONG).show();
      } else if ((Build.VERSION.SDK_INT > Build.VERSION_CODES.S_V2) &&
        Manifest.permission.POST_NOTIFICATIONS.equals(permission)) {
        Toast.makeText(
          MainActivity.this,
          "Notification permissions needed. Please allow in your application settings.",
          Toast.LENGTH_LONG).show();
      }
    });

  // Excluded for brevity
  ...
}
```

Note that you can customize the permissions toasts at this point for internationalization purposes.

Here is an example of how to "hook" the `onCreate` method:
```java
public class MainActivity extends ReactActivity {
  // Excluded for brevity
  ...

  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    voiceActivityProxy.onCreate(savedInstanceState);
  }
}
```

You will need to hook the following Android lifecycle methods:
  - `onCreate`
  - `onDestroy`
  - `onNewIntent`

`VoiceActivityProxy` exposes these three methods and no others; the older
guidance to also hook `onStart` and `onStop` is stale and no such methods exist
on the proxy.

##### `MainApplication`
You will need to instantiate a `VoiceApplicationProxy` which will need to be "hooked" into the Android application lifecycle methods:

```java
public class MainApplication extends Application implements ReactApplication {
  private final VoiceApplicationProxy voiceApplicationProxy = new VoiceApplicationProxy(this);

  // Excluded for brevity
  ...
}
```

Finally, here is an example of how to hook the `VoiceApplicationProxy` lifecycle methods onto `MainApplication`. The example keeps the rest of `MainApplication` intact and only shows the additions:

```java
public class MainApplication extends Application implements ReactApplication {
  // Excluded for brevity
  ...

  @Override
  public void onCreate() {
    super.onCreate();
    voiceApplicationProxy.onCreate();
    // your existing onCreate work follows
  }

  @Override
  public void onTerminate() {
    // Note: this method is not invoked on real devices; the OS kills the process instead.
    voiceApplicationProxy.onTerminate();
    super.onTerminate();
  }
}
```

The following lifecycle methods need to be hooked:
  - `onCreate`
  - `onTerminate`

React Native templates from 0.71+ generate `MainApplication` around
`DefaultReactNativeHost` and no longer initialize Flipper. Whichever shape
your generated `MainApplication` uses, the two calls above are what the SDK
requires; leave the rest of `MainApplication` as your template generated it.

## Wrapping Up
Once the steps above are done, the Twilio Voice React Native SDK is ready for usage on Android platforms.

### Access Tokens
An Access Token is required to make outgoing calls or receive incoming calls. Please check out this [page](https://www.twilio.com/docs/iam/access-tokens#create-an-access-token-for-voice) for more details on creating Access Tokens.

For more details on access tokens, please see the [iOS](https://github.com/twilio/voice-quickstart-ios) and [Android](https://github.com/twilio/voice-quickstart-android) quickstart for examples.

### Usage
The following example demonstrates how to make and receive calls. You will need to implement your own `getAccessToken()` method.

For more information on the Voice React Native SDK API, refer to the [API Docs](https://github.com/twilio/twilio-voice-react-native/blob/latest/docs/api/voice-react-native-sdk.md) or see our [Reference App](https://github.com/twilio/twilio-voice-react-native-app).

```ts
import { Call, CallInvite, Voice } from '@twilio/voice-react-native-sdk';

const voice = new Voice();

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
