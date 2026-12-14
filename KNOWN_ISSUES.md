# Known Issues

## Using an out-of-band Firebase Messaging service
If another service in your application declares itself as a Firebase Messaging
service, its functionality is likely to break, or the Twilio Voice RN SDK will
break. Please see this
[document](/docs/out-of-band-firebase-messaging-service.md) for details on how
to resolve this.

## Android builds fail on React Native 0.89
On Android, an application on React Native 0.89 fails to build, because the
compile SDK version that the SDK declares is too low. This affects bare React Native 0.89
applications and Expo SDK 59 applications. iOS is not affected. SDK 1.8.2 has
the same issue.

A bare application can work around the issue by setting
`TwilioVoiceReactNative_compileSdkVersion` to 36 or higher:

```groovy
buildscript {
    ext {
        // ...
        TwilioVoiceReactNative_compileSdkVersion = 36
    }
}
```

No Expo workaround has been verified. The `expo prebuild` command regenerates
the root `android/build.gradle`, so an Expo application cannot keep an edit
there.

## Android release builds with R8 crash on incoming calls
On Android, an application that builds a release with R8 enabled crashes on
the first incoming call, and no incoming call notification appears. This was
observed with 1.9.0-rc1. The issue has not been checked on earlier versions.

## Selecting the speaker without a call on iOS
On iOS, `AudioDevice.select()` rejects when the selected audio device is the
speaker and no call is in progress. The audio session can only route to the
speaker during a call. Versions of the SDK earlier than 1.9.0 resolved in this
case without routing to the speaker. Select the speaker during a call instead.

## Selecting the earpiece with a Bluetooth headset on iOS
On iOS, selecting the earpiece audio device keeps the audio on a connected
Bluetooth headset. The CallKit audio picker can route the audio to the
earpiece. This was observed with 1.9.0-rc1.
