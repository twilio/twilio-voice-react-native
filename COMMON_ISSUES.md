# Common Issues

* Expo is supported from 1.8.0 through a config plugin. See [Expo setup](./docs/expo/app-config.md). A [development build](https://docs.expo.dev/develop/development-builds/introduction/) is required; Expo Go is not supported, because this library contains native code that Expo Go does not include.

* Version 1.9.0 and later requires React Native 0.76 or later, because the SDK supports TurboModules. On earlier React Native versions, the Android build fails with `Plugin with id 'com.facebook.react' not found`, or the iOS build fails when it compiles the SDK. Applications on earlier versions should stay on 1.8.x.

* Running the example app on Android using `yarn run android` may fail if the emulator is still starting up. When this happens, you can re-run the app once the emulator is fully started.

* Please note that the Twilio Voice React Native SDK is tightly integrated with the iOS CallKit framework. This provides the best call and audio experience, and requires the application to be run on a physical device. The SDK will not work on an iOS simulator.
