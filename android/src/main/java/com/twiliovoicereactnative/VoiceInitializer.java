package com.twiliovoicereactnative;

import java.util.Collections;
import java.util.List;

import android.app.Application;
import android.content.Context;

import androidx.annotation.NonNull;
import androidx.startup.Initializer;

/**
 * Initializes the SDK at process start through `androidx.startup`, so host
 * apps need no `Application` wiring. `AppInitializer` instantiates this class
 * by reflection, so this class must stay public with a public no-argument
 * constructor.
 */
public class VoiceInitializer implements Initializer<VoiceApplicationProxy> {
  @NonNull
  @Override
  public VoiceApplicationProxy create(@NonNull Context context) {
    final VoiceApplicationProxy proxy = VoiceApplicationProxy
      .getOrCreate((Application) context.getApplicationContext());
    proxy.onCreate();
    return proxy;
  }

  @NonNull
  @Override
  public List<Class<? extends Initializer<?>>> dependencies() {
    return Collections.emptyList();
  }
}
