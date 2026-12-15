package com.twiliovoicereactnative;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import com.facebook.react.BaseReactPackage;
import com.facebook.react.ReactPackage;
import com.facebook.react.bridge.NativeModule;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.module.model.ReactModuleInfo;
import com.facebook.react.module.model.ReactModuleInfoProvider;

import java.util.Collections;

// React Native CLI 15 autolinks only packages that declare `implements ReactPackage`.
public class TwilioVoiceReactNativePackage extends BaseReactPackage implements ReactPackage {
    @Nullable
    @Override
    public NativeModule getModule(@NonNull String name, @NonNull ReactApplicationContext reactContext) {
        if (TwilioVoiceReactNativeModule.NAME.equals(name)) {
            return new TwilioVoiceReactNativeModule(reactContext);
        }
        return null;
    }

    @NonNull
    @Override
    public ReactModuleInfoProvider getReactModuleInfoProvider() {
        return () -> Collections.singletonMap(
            TwilioVoiceReactNativeModule.NAME,
            new ReactModuleInfo(
                TwilioVoiceReactNativeModule.NAME,
                TwilioVoiceReactNativeModule.class.getName(),
                false,
                // Eager, as the old ReactPackage was. The module constructor sets up native
                // state, such as the SDK identity for insights, that must not wait for JavaScript.
                true,
                false,
                // Always true. On the legacy architecture, React Native ignores this flag.
                // On the New Architecture, false hides any module that implements TurboModule.
                true));
    }
}
