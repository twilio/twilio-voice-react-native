package expo.modules.killownprocess

import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Kills the harness process so that the app process is dead but the package
 * keeps `stopped=false`, unlike a force-stop.
 */
class KillOwnProcessModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("KillOwnProcess")

    // Kills `graceMs` after the last started activity stops. A stop, not a
    // pause, so a system dialog or the notification shade does not fire the
    // kill.
    Function("armKillOnBackground") { graceMs: Int ->
      val activity = appContext.currentActivity
        ?: throw IllegalStateException("no current activity")
      val application = activity.application
      Handler(Looper.getMainLooper()).post {
        application.registerActivityLifecycleCallbacks(
          KillOnBackgroundCallbacks(application, graceMs.toLong())
        )
        Log.i(TAG, "armKillOnBackground armed, grace $graceMs ms")
      }
    }

    // Android creates its push entry point natively, so no launch flag is
    // needed.
    Function("consumeKillArmedFlag") { false }
  }

  private class KillOnBackgroundCallbacks(
    private val application: Application,
    private val graceMs: Long
  ) : Application.ActivityLifecycleCallbacks {
    // Armed from the foreground, so one activity is started.
    private var startedCount = 1

    override fun onActivityStarted(activity: Activity) {
      startedCount++
    }

    override fun onActivityStopped(activity: Activity) {
      startedCount--
      if (startedCount > 0 || activity.isChangingConfigurations) {
        return
      }
      application.unregisterActivityLifecycleCallbacks(this)
      Log.i(TAG, "armKillOnBackground background seen, killing in $graceMs ms")
      Handler(Looper.getMainLooper()).postDelayed({
        Log.i(TAG, "armKillOnBackground killing pid ${Process.myPid()}")
        Process.killProcess(Process.myPid())
      }, graceMs)
    }

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
    override fun onActivityResumed(activity: Activity) {}
    override fun onActivityPaused(activity: Activity) {}
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
    override fun onActivityDestroyed(activity: Activity) {}
  }

  companion object {
    const val TAG = "KillOwnProcess"
  }
}
