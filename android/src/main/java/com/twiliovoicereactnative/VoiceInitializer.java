package com.twiliovoicereactnative;

import java.util.Collections;
import java.util.List;

import android.app.Application;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;

import androidx.annotation.NonNull;
import androidx.startup.AppInitializer;
import androidx.startup.Initializer;

/**
 * Initializes the SDK at process start through `androidx.startup`, so host
 * apps need no `Application` wiring. `AppInitializer` instantiates this class
 * by reflection, so this class must stay public with a public no-argument
 * constructor.
 */
public class VoiceInitializer implements Initializer<VoiceApplicationProxy> {
  private static final SDKLog logger = new SDKLog(VoiceInitializer.class);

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

  /**
   * Initializes the SDK when the host removed `InitializationProvider` or the
   * `VoiceInitializer` meta-data. `AppInitializer` runs `create()` at most once
   * per process. Call this method on the main thread.
   */
  static void ensureInitialized(@NonNull Context context, @NonNull String caller) {
    if (VoiceApplicationProxy.isReady()) {
      logger.debug(caller + " fallback skipped, already initialized");
      return;
    }
    logger.debug("lazy fallback from " + caller);
    AppInitializer.getInstance(context.getApplicationContext())
      .initializeComponent(VoiceInitializer.class);
  }

  /**
   * Creates the proxy right away, then runs the initialization and `onInitialized` on the main
   * thread. React Native can construct `ModuleProxy` off the main thread. The caller does not wait
   * for the main thread, because the main thread can be waiting for the caller thread. Work that
   * `ModuleProxy` posts to the main thread later still runs after the initialization.
   */
  static void ensureInitializedFromModule(
    @NonNull Context context,
    @NonNull Runnable onInitialized) {
    VoiceApplicationProxy.getOrCreate((Application) context.getApplicationContext());
    final Runnable initialize = () -> {
      ensureInitialized(context, "ModuleProxy");
      onInitialized.run();
    };
    if (Looper.myLooper() == Looper.getMainLooper()) {
      initialize.run();
      return;
    }
    new Handler(Looper.getMainLooper()).post(initialize);
  }
}
