import ExpoModulesCore
import UIKit
import os

public class KillOwnProcessModule: Module {
  private var backgroundObserver: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("KillOwnProcess")

    // Kills `graceMs` after the app enters the background. Not on
    // `willResignActive`, which Notification Center and Control Center also
    // raise. iOS suspends a backgrounded app within seconds, so a background
    // task keeps the app running until the timer fires.
    Function("armKillOnBackground") { (graceMs: Int) in
      // SIGKILL gives UserDefaults no chance to flush, so write the flag now.
      UserDefaults.standard.set(true, forKey: Self.killArmedKey)
      UserDefaults.standard.synchronize()
      DispatchQueue.main.async {
        if let observer = self.backgroundObserver {
          NotificationCenter.default.removeObserver(observer)
        }
        self.backgroundObserver = NotificationCenter.default.addObserver(
          forName: UIApplication.didEnterBackgroundNotification,
          object: nil,
          queue: .main
        ) { _ in
          os_log("KillOwnProcess: background seen, killing pid %{public}d in %{public}ld ms", getpid(), graceMs)
          let task = UIApplication.shared.beginBackgroundTask(withName: "KillOwnProcess")
          DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(graceMs)) {
            os_log("KillOwnProcess: killing pid %{public}d (background task %{public}ld)", getpid(), task.rawValue)
            kill(getpid(), SIGKILL)
          }
        }
        os_log("KillOwnProcess: armed, grace %{public}ld ms", graceMs)
      }
    }

    // Whether an earlier process armed the kill. Clears the flag. The process
    // that PushKit starts after the kill reads it to create the push registry,
    // because no suite step runs in that process before the push.
    Function("consumeKillArmedFlag") { () -> Bool in
      let armed = UserDefaults.standard.bool(forKey: Self.killArmedKey)
      UserDefaults.standard.removeObject(forKey: Self.killArmedKey)
      UserDefaults.standard.synchronize()
      os_log("KillOwnProcess: kill armed flag was %{public}@", (armed ? "set" : "not set") as NSString)
      return armed
    }
  }

  private static let killArmedKey = "KillOwnProcess.killArmed"
}
