import XCTest

/// VBLOCKS-7712 local iOS push experiment on Firebase Test Lab and Device Run.
///
/// Each harness test runs one Appium harness suite through the harness UI and
/// attaches `text_testSuiteOutput` to the test result. The harness reads its
/// access token from the gitignored bundled token module, unless `VOICE_TOKEN`
/// in the `.xctestrun` file is passed as the `-e2eToken` launch argument.
/// These tests never type a token.
///
/// Every test runs by default. Select one test for a run with
/// `OnlyTestIdentifiers` in the generated `.xctestrun` file.
final class PushExperimentUITests: XCTestCase {
  private static let pollInterval: TimeInterval = 1

  /// The `get-device-token` step logs `deviceTokenLength` once. PushKit can
  /// call back after that step runs, so a length of 0 is retried on a fresh
  /// launch before the test fails.
  private static let pushTokenAttempts = 3
  private static let pushTokenRetryDelay: TimeInterval = 10

  override func setUp() {
    super.setUp()
    continueAfterFailure = true

    addUIInterruptionMonitor(withDescription: "System alert") { alert in
      for label in ["Allow", "OK", "Allow While Using App"] {
        let button = alert.buttons[label]
        if button.exists {
          button.tap()
          return true
        }
      }
      return false
    }
  }

  /// Result (a): does a PushKit token arrive?
  func testVoiceApiPushToken() {
    warmPushToken()
  }

  /// Runs `voice-api-test` until PushKit delivers a device token. The first
  /// launch on Test Lab can have no token, and `register` needs one.
  /// Returns whether a token arrived. The test fails if no token arrived.
  @discardableResult
  private func warmPushToken() -> Bool {
    var tokenLengths: [Int] = []

    for attempt in 1...Self.pushTokenAttempts {
      let run = runSuite("voice-api-test", timeout: 180, attempt: attempt)
      let tokenLength = Self.deviceTokenLengths(in: run.output).last ?? 0
      tokenLengths.append(tokenLength)

      XCTAssertEqual(
        run.status, "success",
        "voice-api-test attempt \(attempt) ended with status \(run.status)"
      )

      if tokenLength > 0 {
        break
      }
      if attempt < Self.pushTokenAttempts {
        Thread.sleep(forTimeInterval: Self.pushTokenRetryDelay)
      }
    }

    attachText("deviceTokenLength per attempt: \(tokenLengths)", named: "push-token-summary")
    XCTAssertGreaterThan(
      tokenLengths.last ?? 0, 0,
      "No PushKit token arrived in \(tokenLengths.count) launches"
    )
    return (tokenLengths.last ?? 0) > 0
  }

  /// Result (b): does `register` succeed? Needs a bundled token that carries a
  /// push credential matching the app as the service signs it.
  func testRegistration() {
    let run = runSuite("registration-test", timeout: 300, attempt: 1)
    XCTAssertEqual(run.status, "success", "registration-test ended with status \(run.status)")
  }

  /// Result (c): does an incoming call arrive? Place each call to the token's
  /// client identity within 60 seconds of each wait. Read the result from the
  /// attached output, because the status can be `blocked` without ICE
  /// credentials even when an invite arrives.
  func testIncomingIce() {
    let run = runSuite("incoming-ice-test", timeout: 20 * 60, attempt: 1)
    XCTAssertEqual(run.status, "success", "incoming-ice-test ended with status \(run.status)")
  }

  /// Self-call spike (option A). The device registers, calls its own identity
  /// and accepts the resulting invite. The token comes from `VOICE_TOKEN` in
  /// the `EnvironmentVariables` of the `.xctestrun` file.
  func testIncomingSelfCall() throws {
    try Self.requireVoiceToken()
    let run = runSuite("incoming-self-call-test", timeout: 300, attempt: 1)
    XCTAssertEqual(run.status, "success", "incoming-self-call-test ended with status \(run.status)")
  }

  /// Control run with the native default of one CallKit call group. Read the
  /// attached output for what CallKit did to the outgoing call on answer.
  func testIncomingSelfCallDefaultCallKit() throws {
    try Self.requireVoiceToken()
    let run = runSuite("incoming-self-call-default-callkit-test", timeout: 300, attempt: 1)
    XCTAssertEqual(
      run.status, "success",
      "incoming-self-call-default-callkit-test ended with status \(run.status)"
    )
  }

  /// Self-call with the native CallKit controls that the manual incoming
  /// suite uses. The test answers from the CallKit banner, then hangs up
  /// through the app switcher's call card and the CallKit End button. Every
  /// system UI it reaches is attached, because the device's own outgoing call
  /// is also in CallKit and can change what that UI shows.
  func testIncomingSelfCallNativeControls() throws {
    try Self.requireVoiceToken()
    guard warmPushToken() else { return }
    // `launch()` terminates the warm-up app first.
    let suiteId = "incoming-self-call-native-test"
    let app = launchAndStartSuite(suiteId)

    // The harness runs every step even after a step fails, so wait for the
    // connect step's own result. The answer deadline then counts from the ring.
    let inviteResult = waitForSuiteOutput(
      app,
      containingAnyOf: [Self.inviteReceived, Self.inviteMissing],
      timeout: 120
    )
    guard inviteResult == Self.inviteReceived else {
      attachCallKitSnapshot(named: "no-invite")
      let run = waitForSuiteToFinish(app, suiteId: suiteId, timeout: 60, attempt: 1)
      XCTFail(
        "No CallInvite arrived (\(inviteResult ?? "timed out")). " +
        "See rawOutgoingCall in the \(suiteId) output. Status: \(run.status)"
      )
      return
    }
    answerFromCallKitBanner(app)
    // `both-calls-connected` holds both calls for 5 seconds first.
    XCTAssertTrue(
      waitForSuiteOutput(app, containing: "await-native-end", timeout: 90),
      "await-native-end did not start"
    )
    hangUpFromCallKit(app)

    app.activate()
    let run = waitForSuiteToFinish(app, suiteId: suiteId, timeout: 180, attempt: 1)
    XCTAssertEqual(run.status, "success", "\(suiteId) ended with status \(run.status)")
  }

  /// Simulator UI probe. `FakeIncomingCall.m` reports a fake call to CallKit,
  /// so no push or Twilio call is needed. The probe attaches each call screen
  /// and records what it finds instead of stopping at the first failure.
  func testFakeCallUIProbe() {
    let app = XCUIApplication()
    app.launchArguments = ["-fakeIncomingCall", "0"]
    app.launch()
    let status = app.staticTexts["fakeCallStatus"]
    XCTAssertTrue(status.waitForExistence(timeout: 60), "fakeCallStatus not found")

    answerFromCallKitBanner { timeout in
      self.waitForLabel(status, toBe: "answered", timeout: timeout)
    }
    attachText("fakeCallStatus: \(status.label)", named: "probe-after-answer")
    Thread.sleep(forTimeInterval: 2)
    attachCallKitSnapshot(named: "probe-in-call")

    let springboard = Self.springboard
    let from = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.998))
    let to = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.55))
    from.press(forDuration: 0.5, thenDragTo: to)
    Thread.sleep(forTimeInterval: 2)
    let callCards = springboard.otherElements.matching(
      NSPredicate(format: "label BEGINSWITH %@", "Call with")
    )
    attachText("call cards: \(callCards.allElementsBoundByIndex.map(\.label))", named: "probe-call-cards")
    attachCallKitSnapshot(named: "probe-app-switcher")

    app.activate()
    Thread.sleep(forTimeInterval: 2)
    let islands = springboard.otherElements.matching(
      NSPredicate(format: "identifier BEGINSWITH %@", "jindo-container-view")
    )
    let island = islands.allElementsBoundByIndex.first(where: \.isHittable)
    attachText(
      "islands: \(islands.allElementsBoundByIndex.map { "\($0.identifier) \($0.frame) hittable=\($0.isHittable)" })",
      named: "probe-islands"
    )
    island?.tap()
    Thread.sleep(forTimeInterval: 2)
    attachCallKitSnapshot(named: "probe-after-island-tap")

    let endButtons = Self.inCallService.buttons.matching(identifier: "End")
    let end = endButtons.allElementsBoundByIndex.first(where: \.isHittable)
    attachText(
      "end buttons: \(endButtons.allElementsBoundByIndex.map { "\($0.label) \($0.frame) hittable=\($0.isHittable)" })",
      named: "probe-end-buttons"
    )
    end?.tap()

    app.activate()
    XCTAssertTrue(waitForLabel(status, toBe: "ended", timeout: 10), "fakeCallStatus is \(status.label), not ended")
  }

  private func waitForLabel(_ element: XCUIElement, toBe text: String, timeout: TimeInterval) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    while true {
      if element.exists && element.label == text {
        return true
      }
      if Date() >= deadline {
        return false
      }
      Thread.sleep(forTimeInterval: Self.pollInterval)
    }
  }

  /// Call ticket spike stage 2. Can a Test Lab device reach the spike Service?
  /// The spike Service holds no secrets, so the only correct answer is 401.
  /// The test does not launch the app, and the request carries no credential.
  ///
  /// The build stays free of run configuration. The run step sets
  /// `SPIKE_VENDOR_URL` in the `EnvironmentVariables` of the `.xctestrun` file.
  func testVendorReachability() async {
    guard
      let urlString = ProcessInfo.processInfo.environment["SPIKE_VENDOR_URL"],
      let url = URL(string: urlString)
    else {
      XCTFail("SPIKE_VENDOR_URL is not set to a URL in the .xctestrun file")
      return
    }

    var request = URLRequest(url: url, timeoutInterval: 30)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("CallTicket anything", forHTTPHeaderField: "Authorization")
    request.httpBody = Data(#"{"action":"place-incoming-call"}"#.utf8)

    var lines = ["url: \(url)"]
    let started = Date()
    do {
      let (data, response) = try await URLSession.shared.data(for: request)
      let http = response as? HTTPURLResponse
      let status = http?.statusCode ?? -1
      let body = String(decoding: data.prefix(1000), as: UTF8.self)
      lines += [
        "status: \(status)",
        "finalUrl: \(response.url?.absoluteString ?? "none")",
        "headers: \(http?.allHeaderFields ?? [:])",
        "body: \(body)",
      ]
      XCTAssertEqual(status, 401, "The spike Service answered \(status), not 401")
      XCTAssertTrue(body.contains("Authentication failed"), "The 401 body is not the vendor's")
    } catch {
      lines += [
        "error: \(error)",
        "urlErrorCode: \((error as? URLError)?.code.rawValue ?? 0)",
      ]
      XCTFail("The POST to the spike Service failed: \(error)")
    }
    lines.insert(
      "elapsedSeconds: \(String(format: "%.2f", Date().timeIntervalSince(started)))",
      at: 1
    )
    attachText(lines.joined(separator: "\n"), named: "vendor-reachability")
  }

  // MARK: - Harness driver

  /// Without `VOICE_TOKEN`, the harness falls back to the bundled token, which
  /// cannot self-call. Stop the test instead of letting that look like a push
  /// or CallKit failure.
  private static func requireVoiceToken() throws {
    let token = ProcessInfo.processInfo.environment["VOICE_TOKEN"] ?? ""
    _ = try XCTUnwrap(
      token.isEmpty ? nil : token,
      "VOICE_TOKEN is empty or not set in the .xctestrun file"
    )
  }

  private struct SuiteRun {
    let status: String
    let output: String
  }

  private func runSuite(_ suiteId: String, timeout: TimeInterval, attempt: Int) -> SuiteRun {
    let app = launchAndStartSuite(suiteId, attempt: attempt)
    return waitForSuiteToFinish(app, suiteId: suiteId, timeout: timeout, attempt: attempt)
  }

  private func launchAndStartSuite(_ suiteId: String, attempt: Int = 1) -> XCUIApplication {
    let app = XCUIApplication()
    if attempt > 1 {
      app.terminate()
    }
    // The harness reads `-e2eToken` through RN `Settings`.
    if let token = ProcessInfo.processInfo.environment["VOICE_TOKEN"], !token.isEmpty {
      app.launchArguments = ["-e2eToken", token]
    }
    app.launch()

    let suiteIdField = app.textFields["textInput_testSuiteId"]
    XCTAssertTrue(suiteIdField.waitForExistence(timeout: 60), "textInput_testSuiteId not found")
    enterText(suiteId, into: suiteIdField)

    let startButton = app.buttons["button_startTestSuite"]
    XCTAssertTrue(startButton.waitForExistence(timeout: 10), "button_startTestSuite not found")
    startButton.tap()
    return app
  }

  private func waitForSuiteToFinish(
    _ app: XCUIApplication,
    suiteId: String,
    timeout: TimeInterval,
    attempt: Int
  ) -> SuiteRun {
    let statusText = app.staticTexts["text_testSuiteStatus"]
    let deadline = Date().addingTimeInterval(timeout)
    var status = statusText.label
    while ["not-started", "in-progress"].contains(status) && Date() < deadline {
      Thread.sleep(forTimeInterval: Self.pollInterval)
      // Any tap lets the interruption monitor handle a pending system alert.
      if app.alerts.count > 0 || app.springboardAlertExists {
        app.tap()
      }
      status = statusText.label
    }

    let output = app.staticTexts["text_testSuiteOutput"].label
    attachText(
      "suite: \(suiteId)\nattempt: \(attempt)\nstatus: \(status)\n\n\(output)",
      named: "\(suiteId)-attempt-\(attempt)"
    )
    return SuiteRun(status: status, output: output)
  }

  private static let inviteReceived = #""callInviteReceived":true"#
  private static let inviteMissing = #""callInviteReceived":false"#

  /// Polls without tapping, so a pending CallKit banner is left alone.
  private func waitForSuiteOutput(
    _ app: XCUIApplication,
    containing text: String,
    timeout: TimeInterval
  ) -> Bool {
    waitForSuiteOutput(app, containingAnyOf: [text], timeout: timeout) != nil
  }

  /// Returns the first of `texts` that the suite output contains, or `nil` on
  /// timeout. The output shows each log body as escaped JSON, so backslashes
  /// are removed before matching.
  private func waitForSuiteOutput(
    _ app: XCUIApplication,
    containingAnyOf texts: [String],
    timeout: TimeInterval
  ) -> String? {
    let outputText = app.staticTexts["text_testSuiteOutput"]
    let deadline = Date().addingTimeInterval(timeout)
    // Checks at least once, so a zero timeout reads the current output.
    while true {
      let output = outputText.exists
        ? outputText.label.replacingOccurrences(of: "\\", with: "")
        : ""
      if let match = texts.first(where: { output.contains($0) }) {
        return match
      }
      if Date() >= deadline {
        return nil
      }
      Thread.sleep(forTimeInterval: Self.pollInterval)
    }
  }

  // MARK: - CallKit driver

  private static let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  private static let inCallService = XCUIApplication(bundleIdentifier: "com.apple.InCallService")

  /// Each key matches a button's identifier or label. The banner layout
  /// differs by iOS version, so identifiers come first. iOS 18.3 also holds a
  /// hidden `Accept` button labeled "Answer call" that does not answer, so
  /// `acceptCall` leads. "End & Accept" is left out, because ending the
  /// device's own outgoing call ends the self-call.
  private static let answerKeys = [
    "acceptCall", "Accept", "Answer call", "Answer", "Hold & Accept", "Accept & Hold",
  ]
  private static let answerAccepted = #""nativeAnswer":true"#

  /// The Function's `<Dial timeout>` is 60 seconds. The deadline ends before
  /// the ring does, because an answer after the ring ends crashes the app.
  private static let answerDeadline: TimeInterval = 45
  private static let answerCheckTimeout: TimeInterval = 5
  private static let callKitSnapshotInterval: TimeInterval = 5

  private func answerFromCallKitBanner(_ app: XCUIApplication) {
    answerFromCallKitBanner { timeout in
      self.waitForSuiteOutput(app, containing: Self.answerAccepted, timeout: timeout)
    }
  }

  /// Taps hittable answer buttons one at a time until `answered` returns true
  /// within the given timeout. A tapped button is not tapped again.
  private func answerFromCallKitBanner(answered: (TimeInterval) -> Bool) {
    let systemApps = [
      ("com.apple.springboard", Self.springboard),
      ("com.apple.InCallService", Self.inCallService),
    ]
    let deadline = Date().addingTimeInterval(Self.answerDeadline)
    var nextSnapshot = Date()
    var tapped: [String] = []
    while Date() < deadline {
      if answered(0) {
        return
      }
      // Records what iOS shows while the probe waits, so a run that finds no
      // answer button shows what was on screen instead.
      if Date() >= nextSnapshot {
        attachCallKitSnapshot(named: "callkit-wait")
        nextSnapshot = Date().addingTimeInterval(Self.callKitSnapshotInterval)
      }
      if let candidate = nextAnswerButton(in: systemApps, skipping: tapped) {
        tapped.append(candidate.key)
        attachText(
          "tapping: \(candidate.key)\n\n\(candidate.systemApp.debugDescription)",
          named: "callkit-banner"
        )
        candidate.button.tap()
        if answered(Self.answerCheckTimeout) {
          return
        }
        continue
      }
      Thread.sleep(forTimeInterval: Self.pollInterval)
    }
    attachCallKitSnapshot(named: "callkit-banner-not-answered")
    XCTFail(
      "The call was not answered within \(Int(Self.answerDeadline)) seconds. " +
      "Tapped: \(tapped.isEmpty ? "nothing" : tapped.joined(separator: "; "))"
    )
  }

  private struct AnswerCandidate {
    let systemApp: XCUIApplication
    let button: XCUIElement
    /// Names the button by app, identifier, label and frame.
    let key: String
  }

  /// Returns the first hittable answer button that was not tapped yet.
  private func nextAnswerButton(
    in systemApps: [(String, XCUIApplication)],
    skipping tapped: [String]
  ) -> AnswerCandidate? {
    // A query on a system app that is not running fails the test.
    for (bundleId, systemApp) in systemApps where systemApp.state != .notRunning {
      for answerKey in Self.answerKeys {
        let matches = systemApp.buttons.matching(
          NSPredicate(format: "identifier == %@ OR label == %@", answerKey, answerKey)
        )
        for button in matches.allElementsBoundByIndex where button.exists && button.isHittable {
          let key = "\(bundleId) '\(button.identifier)' '\(button.label)' \(button.frame)"
          if !tapped.contains(key) {
            return AnswerCandidate(systemApp: systemApp, button: button, key: key)
          }
        }
      }
    }
    return nil
  }

  private func attachCallKitSnapshot(named name: String) {
    let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    screenshot.name = name
    screenshot.lifetime = .keepAlways
    add(screenshot)
    attachText(
      Self.springboard.debugDescription + "\n\n" + Self.inCallService.debugDescription,
      named: name
    )
  }

  private static let inCallUITimeout: TimeInterval = 10

  /// Opens the CallKit in-call UI and taps End. The app switcher shows a
  /// "Call with" card on iOS 27, but not on iOS 18.3. The fallback taps the
  /// Dynamic Island, which shows the ongoing call on iOS 18.3.
  private func hangUpFromCallKit(_ app: XCUIApplication) {
    var tried: [String] = []
    if let alert = allowSpringboardAlert() {
      tried.append("allowed alert '\(alert)'")
    }
    if openInCallUIFromAppSwitcher() {
      tried.append("app switcher card")
      if tapEndInCallUI(route: "app-switcher") {
        return
      }
    } else {
      tried.append("app switcher: no \"Call with\" card")
    }

    // Closes the app switcher, so the Dynamic Island shows the call.
    app.activate()
    Thread.sleep(forTimeInterval: 2)
    if openInCallUIFromDynamicIsland() {
      tried.append("Dynamic Island")
      if tapEndInCallUI(route: "dynamic-island") {
        return
      }
    } else {
      tried.append("Dynamic Island: not hittable")
    }

    attachCallKitSnapshot(named: "callkit-no-end")
    XCTFail("No route reached a hittable CallKit End button. Tried: \(tried.joined(separator: "; "))")
  }

  /// A fresh install, such as on Firebase Test Lab, asks for microphone access
  /// once the call audio starts. The modal alert makes every element behind it
  /// not hittable. The interruption monitor does not fire, because the hang-up
  /// routes only interact with springboard. Returns the label of the alert
  /// that was allowed.
  private func allowSpringboardAlert() -> String? {
    let alert = Self.springboard.alerts.firstMatch
    guard alert.waitForExistence(timeout: 3) else {
      return nil
    }
    let label = alert.label
    for title in ["Allow", "OK", "Allow While Using App"] {
      let button = alert.buttons[title]
      if button.exists {
        button.tap()
        Thread.sleep(forTimeInterval: 1)
        return label
      }
    }
    attachText(Self.springboard.debugDescription, named: "springboard-alert-no-allow")
    return nil
  }

  /// The bottom-edge drag is the gesture that opened the app switcher in the
  /// 2026-11-17 Appium probe (`mobile: dragFromToForDuration`, 0.5 seconds).
  private func openInCallUIFromAppSwitcher() -> Bool {
    let springboard = Self.springboard
    let from = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.998))
    let to = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.55))
    from.press(forDuration: 0.5, thenDragTo: to)

    let cards = springboard.otherElements.matching(
      NSPredicate(format: "label BEGINSWITH %@", "Call with")
    )
    guard cards.firstMatch.waitForExistence(timeout: Self.inCallUITimeout) else {
      attachText(springboard.debugDescription, named: "app-switcher-no-call-card")
      return false
    }
    attachText(
      "call cards: \(cards.allElementsBoundByIndex.map(\.label))\n\n\(springboard.debugDescription)",
      named: "app-switcher"
    )
    cards.firstMatch.tap()
    return true
  }

  private func openInCallUIFromDynamicIsland() -> Bool {
    let islands = Self.springboard.otherElements.matching(
      NSPredicate(format: "identifier BEGINSWITH %@", "jindo-container-view")
    )
    let deadline = Date().addingTimeInterval(Self.inCallUITimeout)
    while Date() < deadline {
      if let island = islands.allElementsBoundByIndex.first(where: \.isHittable) {
        attachText(
          "tapping: \(island.identifier) \(island.frame)\n\n\(Self.springboard.debugDescription)",
          named: "dynamic-island"
        )
        island.tap()
        return true
      }
      Thread.sleep(forTimeInterval: Self.pollInterval)
    }
    attachCallKitSnapshot(named: "dynamic-island-not-hittable")
    return false
  }

  /// Taps the first hittable End button in the in-call UI, if one appears.
  private func tapEndInCallUI(route: String) -> Bool {
    let inCallService = Self.inCallService
    let deadline = Date().addingTimeInterval(Self.inCallUITimeout)
    while Date() < deadline {
      if inCallService.state != .notRunning {
        let endButtons = inCallService.buttons.matching(
          NSPredicate(format: "identifier == %@ OR label == %@", "End", "End")
        )
        if let end = endButtons.allElementsBoundByIndex.first(where: \.isHittable) {
          attachText(
            "route: \(route)\ntapping: '\(end.identifier)' '\(end.label)' \(end.frame)\n\n" +
              inCallService.debugDescription,
            named: "callkit-in-call-ui"
          )
          end.tap()
          return true
        }
      }
      Thread.sleep(forTimeInterval: Self.pollInterval)
    }
    attachCallKitSnapshot(named: "callkit-in-call-ui-no-end-\(route)")
    return false
  }

  /// The React Native `TextInput` is controlled, so a fast `typeText` drops
  /// characters (`voice-api-test` arrived as `voii-test`). Type one character
  /// at a time and retype until the field holds the exact text.
  private func enterText(_ text: String, into field: XCUIElement) {
    for _ in 1...3 {
      field.tap()
      let current = field.value as? String ?? ""
      if !current.isEmpty && current != field.placeholderValue {
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count))
      }
      for character in text {
        field.typeText(String(character))
      }
      if field.value as? String == text {
        break
      }
    }
    XCTAssertEqual(field.value as? String, text, "\(field.identifier) does not hold the typed text")
    // The return key ends editing, so the keyboard does not cover the button.
    field.typeText("\n")
  }

  private func attachText(_ text: String, named name: String) {
    let attachment = XCTAttachment(string: text)
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }

  /// Log entry bodies are JSON strings inside the JSON output, so the quotes
  /// around `deviceTokenLength` arrive escaped.
  static func deviceTokenLengths(in output: String) -> [Int] {
    guard let regex = try? NSRegularExpression(
      pattern: #"deviceTokenLength\\?"\s*:\s*(\d+)"#
    ) else {
      return []
    }
    let range = NSRange(output.startIndex..., in: output)
    return regex.matches(in: output, range: range).compactMap { match in
      Range(match.range(at: 1), in: output).flatMap { Int(output[$0]) }
    }
  }
}

private extension XCUIApplication {
  var springboardAlertExists: Bool {
    XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.count > 0
  }
}
