package com.twiliovoicereactnative;

import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;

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
   * React Native can construct `ModuleProxy` off the main thread, so this
   * method posts the initialization to the main thread and waits. The wait
   * happens outside the `AppInitializer` lock. A wait inside that lock would
   * deadlock against a main-thread fallback that is blocked on the same lock.
   */
  static void ensureInitializedFromModule(@NonNull Context context) {
    if (VoiceApplicationProxy.isReady() || isMainThread()) {
      ensureInitialized(context, "ModuleProxy");
      return;
    }
    logger.debug("ModuleProxy fallback waiting for the main thread");
    runOnMainAndWait(() -> ensureInitialized(context, "ModuleProxy"));
  }

  private static boolean isMainThread() {
    return Looper.myLooper() == Looper.getMainLooper();
  }

  private static void runOnMainAndWait(@NonNull Runnable runnable) {
    final CountDownLatch latch = new CountDownLatch(1);
    new Handler(Looper.getMainLooper()).post(() -> {
      try {
        runnable.run();
      } finally {
        latch.countDown();
      }
    });
    boolean interrupted = false;
    while (true) {
      try {
        latch.await();
        break;
      } catch (InterruptedException e) {
        interrupted = true;
      }
    }
    if (interrupted) {
      Thread.currentThread().interrupt();
    }
  }
}
