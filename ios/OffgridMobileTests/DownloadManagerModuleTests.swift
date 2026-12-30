import XCTest

@testable import OffgridMobile

final class DownloadManagerModuleTests: XCTestCase {

  private var module: DownloadManagerModule!

  override func setUp() {
    super.setUp()
    // Every module shares one URLSession, so a download an earlier test started is still in it, and
    // a new module restores it in the background: "initially empty" then saw 1 now and then.
    // A cancelled task stays listed until it winds down, so wait until the session holds none.
    // Both sessions: the background one keeps tasks across runs, and it exists only once a module
    // has set the sessions up, so the first test makes one before clearing them.
    if DownloadManagerModule.sharedSession == nil || DownloadManagerModule.backgroundSession == nil {
      waitForRestore(DownloadManagerModule())
    }
    for session in [DownloadManagerModule.sharedSession, DownloadManagerModule.backgroundSession].compactMap({ $0 }) {
      let deadline = Date().addingTimeInterval(5)
      var remaining = 1
      while remaining > 0 && Date() < deadline {
        let listed = expectation(description: "session tasks listed")
        session.getAllTasks { tasks in
          tasks.forEach { $0.cancel() }
          remaining = tasks.count
          listed.fulfill()
        }
        wait(for: [listed], timeout: 2)
        if remaining > 0 { Thread.sleep(forTimeInterval: 0.1) }
      }
    }
    // Clear persisted download state keys so tests start clean.
    UserDefaults.standard.removeObject(forKey: "ai.offgridmobile.activeDownloads")
    UserDefaults.standard.removeObject(forKey: "ai.offgridmobile.downloadmanager.state.v1")
    module = DownloadManagerModule()
    // The restore ends by saving the state. Before it ends, a test's entries could be saved with it
    // and loaded by the next test's module; and "initially empty" must see the restored state.
    waitForRestore(module)
  }

  /// A smarter model the person agreed to on Wi-Fi stays on Wi-Fi: the choice is saved with the download.
  func testWifiOnlyIsReadFromTheSavedDetails() {
    XCTAssertTrue(DownloadManagerModule.isWifiOnly("{\"wifiOnly\":true}"))
    XCTAssertFalse(DownloadManagerModule.isWifiOnly("{\"wifiOnly\":false}"))
    XCTAssertFalse(DownloadManagerModule.isWifiOnly("{\"skipSizeValidation\":true}"))
    XCTAssertFalse(DownloadManagerModule.isWifiOnly("not json"))
    XCTAssertFalse(DownloadManagerModule.isWifiOnly(nil))
  }

  override func tearDown() {
    // XCTest keeps every finished test case, so a module left here would live on into later tests.
    if let module { waitForRestore(module) }
    module = nil
    UserDefaults.standard.removeObject(forKey: "ai.offgridmobile.downloadmanager.state.v1")
    super.tearDown()
  }

  private func waitForRestore(_ module: DownloadManagerModule) {
    XCTAssertEqual(module.restoreDone.wait(timeout: .now() + 10), .success, "restore from the sessions did not finish")
  }

  // MARK: requiresMainQueueSetup

  func testRequiresMainQueueSetupReturnsFalse() {
    XCTAssertFalse(DownloadManagerModule.requiresMainQueueSetup())
  }

  // MARK: supportedEvents

  func testSupportedEventsContainsAllExpectedEvents() {
    let events = module.supportedEvents()!
    XCTAssertTrue(events.contains("DownloadProgress"))
    XCTAssertTrue(events.contains("DownloadComplete"))
    XCTAssertTrue(events.contains("DownloadError"))
    XCTAssertEqual(events.count, 3)
  }

  // MARK: getActiveDownloads

  func testGetActiveDownloadsInitiallyEmpty() {
    let exp = expectation(description: "getActiveDownloads empty")
    module.getActiveDownloads(
      { value in
        let downloads = value as? [[String: Any]] ?? []
        XCTAssertEqual(downloads.count, 0, "No active downloads expected after fresh init")
        exp.fulfill()
      },
      rejecter: { _, _, _ in XCTFail("unexpected reject"); exp.fulfill() }
    )
    waitForExpectations(timeout: 2)
  }

  // MARK: takeDownloadId

  /// Finished downloads are forgotten, so after a relaunch the numbers began at 1 again and a new
  /// download took an old one's (iPhone, 2026-12-25).
  func testANumberIsNotUsedAgainAfterARelaunch() {
    let before = Int64(module.takeDownloadId())!
    module = DownloadManagerModule()
    waitForRestore(module)
    XCTAssertGreaterThan(Int64(module.takeDownloadId())!, before)
  }

  // MARK: getDownloadProgress — unknown id

  func testGetDownloadProgressRejectsUnknownId() {
    let exp = expectation(description: "getDownloadProgress rejects unknown id")
    module.getDownloadProgress(
      "99_999",
      resolver: { _ in
        XCTFail("should reject for unknown download id")
        exp.fulfill()
      },
      rejecter: { code, _, _ in
        XCTAssertEqual(code, "NOT_FOUND")
        exp.fulfill()
      }
    )
    waitForExpectations(timeout: 2)
  }

  // MARK: cancelDownload — unknown id

  func testCancelDownloadRejectsUnknownId() {
    let exp = expectation(description: "cancelDownload rejects unknown id")
    module.cancelDownload(
      "99_999",
      resolver: { _ in
        XCTFail("should reject for unknown download id")
        exp.fulfill()
      },
      rejecter: { code, _, _ in
        XCTAssertEqual(code, "NOT_FOUND")
        exp.fulfill()
      }
    )
    waitForExpectations(timeout: 2)
  }

  // MARK: moveCompletedDownload — unknown id

  func testMoveCompletedDownloadRejectsUnknownId() {
    let exp = expectation(description: "moveCompletedDownload rejects unknown id")
    module.moveCompletedDownload(
      "99_999",
      targetPath: TestPaths.tmpModelBin,
      resolver: { _ in
        XCTFail("should reject for unknown download id")
        exp.fulfill()
      },
      rejecter: { code, _, _ in
        XCTAssertEqual(code, "NOT_FOUND")
        exp.fulfill()
      }
    )
    waitForExpectations(timeout: 2)
  }

  // MARK: startDownload — invalid params

  func testStartDownloadRejectsMissingUrl() {
    let exp = expectation(description: "startDownload rejects missing url")
    module.startDownload(
      ["fileName": "model.bin", "modelId": "m1"],
      resolver: { _ in
        XCTFail("should reject when url is missing")
        exp.fulfill()
      },
      rejecter: { code, _, _ in
        XCTAssertEqual(code, "INVALID_PARAMS")
        exp.fulfill()
      }
    )
    waitForExpectations(timeout: 2)
  }

  func testStartDownloadRejectsMissingFileName() {
    let exp = expectation(description: "startDownload rejects missing fileName")
    module.startDownload(
      ["url": TestPaths.exampleModelURL, "modelId": "m1"],
      resolver: { _ in
        XCTFail("should reject when fileName is missing")
        exp.fulfill()
      },
      rejecter: { code, _, _ in
        XCTAssertEqual(code, "INVALID_PARAMS")
        exp.fulfill()
      }
    )
    waitForExpectations(timeout: 2)
  }

  func testStartDownloadRejectsMissingModelId() {
    let exp = expectation(description: "startDownload rejects missing modelId")
    module.startDownload(
      ["url": TestPaths.exampleModelURL, "fileName": "model.bin"],
      resolver: { _ in
        XCTFail("should reject when modelId is missing")
        exp.fulfill()
      },
      rejecter: { code, _, _ in
        XCTAssertEqual(code, "INVALID_PARAMS")
        exp.fulfill()
      }
    )
    waitForExpectations(timeout: 2)
  }

  // MARK: startMultiFileDownload — invalid params

  func testStartMultiFileDownloadRejectsMissingParams() {
    let exp = expectation(description: "startMultiFileDownload rejects missing params")
    module.startMultiFileDownload(
      [:],
      resolver: { _ in
        XCTFail("should reject when params are missing")
        exp.fulfill()
      },
      rejecter: { code, _, _ in
        XCTAssertEqual(code, "INVALID_PARAMS")
        exp.fulfill()
      }
    )
    waitForExpectations(timeout: 2)
  }

  // MARK: hideNotification parameter handling

  /// hideNotification is a silent-download flag for dependency files (e.g. mmproj).
  /// The module must not crash or reject INVALID_PARAMS because this key is present.
  /// We verify by omitting URL (which is always required) — the rejection code must
  /// be INVALID_PARAMS (missing URL), not an unexpected crash or different code.
  func testStartDownloadAcceptsHideNotificationParamWithoutCrash() {
    let exp = expectation(description: "startDownload with hideNotification rejects for missing URL only")
    module.startDownload(
      ["fileName": "dep.gguf", "modelId": "test/model", "hideNotification": true],
      resolver: { _ in
        XCTFail("should reject because URL is missing, not resolve")
        exp.fulfill()
      },
      rejecter: { code, _, _ in
        XCTAssertEqual(code, "INVALID_PARAMS", "Expected INVALID_PARAMS for missing URL, not a crash from hideNotification")
        exp.fulfill()
      }
    )
    waitForExpectations(timeout: 2)
  }

  func testStartDownloadWithHideNotificationFalseRejectsMissingUrl() {
    let exp = expectation(description: "startDownload with hideNotification:false rejects missing url")
    module.startDownload(
      ["fileName": "dep.gguf", "modelId": "test/model", "hideNotification": false],
      resolver: { _ in
        XCTFail("should reject because URL is missing")
        exp.fulfill()
      },
      rejecter: { code, _, _ in
        XCTAssertEqual(code, "INVALID_PARAMS")
        exp.fulfill()
      }
    )
    waitForExpectations(timeout: 2)
  }

  // MARK: - Download entry persistence (no time-based removal)

  /// Verifies that a completed download entry stays in the downloads dictionary
  /// and is returned by getActiveDownloads — iOS does not use time-based cleanup.
  func testCompletedDownloadEntryPersistsUntilMoved() {
    // Inject a completed download entry directly
    let info = DownloadManagerModule.DownloadInfo(
      downloadId: "100",
      fileName: "test-model.gguf",
      modelId: "test/model",
      totalBytes: 1_000_000,
      bytesDownloaded: 1_000_000,
      status: "completed",
      startedAt: Date().timeIntervalSince1970 * 1000,
      modelKey: nil,
      modelType: "text",
      combinedTotalBytes: 1_000_000,
      metadataJson: nil,
      task: nil,
      taskIdentifier: nil,
      localUri: TestPaths.tmpTestModelGGUF,
      fileTasks: [:],
      multiFileDestDir: nil,
      isMultiFile: false
    )
    module.queue.sync(flags: .barrier) {
      self.module.downloads["100"] = info
    }

    let exp = expectation(description: "getActiveDownloads returns completed entry")
    module.getActiveDownloads(
      { value in
        let downloads = value as? [[String: Any]] ?? []
        XCTAssertEqual(downloads.count, 1, "Completed download must persist until moveCompletedDownload is called")
        if let first = downloads.first {
          XCTAssertEqual(first["status"] as? String, "completed")
          XCTAssertEqual(first["fileName"] as? String, "test-model.gguf")
        }
        exp.fulfill()
      },
      rejecter: { _, _, _ in XCTFail("unexpected reject"); exp.fulfill() }
    )
    waitForExpectations(timeout: 2)
  }

  /// An update moves the app's container. The finished file moves with it, the saved full path does not.
  func testAFinishedDownloadIsFoundAfterAnUpdateMovesTheApp() throws {
    let name = "download_300_\(UUID().uuidString).zip"
    let staged = DownloadManagerModule.completedStagingDirectory() + "/" + name
    let target = NSTemporaryDirectory() + "moved_\(name)"
    XCTAssertTrue(FileManager.default.createFile(atPath: staged, contents: Data(repeating: 0xAB, count: 256)))
    defer { [staged, target].forEach { try? FileManager.default.removeItem(atPath: $0) } }
    let oldPath = "/var/mobile/Containers/Data/Application/\(UUID().uuidString)/Documents/.download-staging/\(name)"
    let saved: [String: Any] = [
      "downloadId": "300", "fileName": "picture.zip", "modelId": "image:picture", "totalBytes": 256,
      "bytesDownloaded": 256, "status": "completed", "startedAt": 1, "modelType": "image",
      "localUri": oldPath, "isMultiFile": false, "fileTasks": [Any](),
    ]
    UserDefaults.standard.set(
      try JSONSerialization.data(withJSONObject: [saved]), forKey: "ai.offgridmobile.downloadmanager.state.v1")
    module = DownloadManagerModule()
    waitForRestore(module)

    let moved = expectation(description: "the file is found where the app is now")
    module.moveCompletedDownload("300", targetPath: target, resolver: { _ in
      XCTAssertTrue(FileManager.default.fileExists(atPath: target))
      moved.fulfill()
    }, rejecter: { code, message, _ in
      XCTFail("\(code ?? ""): \(message ?? "")")
      moved.fulfill()
    })
    waitForExpectations(timeout: 5)
  }

  func testAPathOutsideDocumentsIsLeftAlone() {
    XCTAssertEqual(DownloadManagerModule.currentPath("/private/tmp/model.gguf"), "/private/tmp/model.gguf")
  }

  /// Verifies that moveCompletedDownload actually moves a file from source to target.
  func testMoveCompletedDownloadMovesFileToTargetPath() {
    let fileManager = FileManager.default
    let tmpDir = NSTemporaryDirectory()
    let sourceFile = tmpDir + "dl_test_\(UUID().uuidString).bin"
    let targetFile = tmpDir + "moved_\(UUID().uuidString).bin"

    // Create a small source file
    let testData = Data(repeating: 0xAB, count: 256)
    fileManager.createFile(atPath: sourceFile, contents: testData)
    XCTAssertTrue(fileManager.fileExists(atPath: sourceFile))

    // Inject download entry pointing to the source file
    let info = DownloadManagerModule.DownloadInfo(
      downloadId: "200",
      fileName: "model.gguf",
      modelId: "test/model",
      totalBytes: 256,
      bytesDownloaded: 256,
      status: "completed",
      startedAt: Date().timeIntervalSince1970 * 1000,
      modelKey: nil,
      modelType: "text",
      combinedTotalBytes: 256,
      metadataJson: nil,
      task: nil,
      taskIdentifier: nil,
      localUri: sourceFile,
      fileTasks: [:],
      multiFileDestDir: nil,
      isMultiFile: false
    )
    module.queue.sync(flags: .barrier) {
      self.module.downloads["200"] = info
    }

    let exp = expectation(description: "moveCompletedDownload moves file")
    module.moveCompletedDownload(
      "200",
      targetPath: targetFile,
      resolver: { result in
        XCTAssertEqual(result as? String, targetFile)
        XCTAssertTrue(fileManager.fileExists(atPath: targetFile), "Target file must exist after move")
        XCTAssertFalse(fileManager.fileExists(atPath: sourceFile), "Source file must be removed after move")

        // Verify file contents
        if let movedData = fileManager.contents(atPath: targetFile) {
          XCTAssertEqual(movedData.count, 256)
        } else {
          XCTFail("Could not read moved file")
        }

        // Cleanup
        try? fileManager.removeItem(atPath: targetFile)
        exp.fulfill()
      },
      rejecter: { code, msg, _ in
        XCTFail("moveCompletedDownload should succeed but got \(code ?? ""): \(msg ?? "")")
        // Cleanup
        try? fileManager.removeItem(atPath: sourceFile)
        try? fileManager.removeItem(atPath: targetFile)
        exp.fulfill()
      }
    )
    waitForExpectations(timeout: 5)
  }

  /// Verifies that moveCompletedDownload rejects when the download is not yet completed (no localUri).
  func testMoveCompletedDownloadRejectsNotCompletedDownload() {
    // Inject a running (not completed) download entry — no localUri
    let info = DownloadManagerModule.DownloadInfo(
      downloadId: "300",
      fileName: "running-model.gguf",
      modelId: "test/model",
      totalBytes: 1_000_000,
      bytesDownloaded: 500_000,
      status: "running",
      startedAt: Date().timeIntervalSince1970 * 1000,
      modelKey: nil,
      modelType: "text",
      combinedTotalBytes: 0,
      metadataJson: nil,
      task: nil,
      taskIdentifier: nil,
      localUri: nil,
      fileTasks: [:],
      multiFileDestDir: nil,
      isMultiFile: false
    )
    module.queue.sync(flags: .barrier) {
      self.module.downloads["300"] = info
    }

    let exp = expectation(description: "moveCompletedDownload rejects not-completed download")
    module.moveCompletedDownload(
      "300",
      targetPath: TestPaths.tmpShouldNotExist,
      resolver: { _ in
        XCTFail("should reject for download that hasn't completed")
        exp.fulfill()
      },
      rejecter: { code, _, _ in
        XCTAssertEqual(code, "NOT_COMPLETED")
        exp.fulfill()
      }
    )
    waitForExpectations(timeout: 2)
  }

  // A failed save after the bytes arrived had no reason code, so it counted as a generic "error".
  func testSaveFailureHasItsOwnCodeAndAFullDiskStaysDiskFull() {
    let full = NSError(domain: NSCocoaErrorDomain, code: NSFileWriteOutOfSpaceError)
    let other = NSError(domain: NSCocoaErrorDomain, code: NSFileWriteNoPermissionError)
    XCTAssertEqual(DownloadManagerModule.saveFailureCode(for: full), "disk_full")
    XCTAssertEqual(DownloadManagerModule.saveFailureCode(for: other), "save_failed")
  }

  // MARK: - A refused or empty answer is not a file

  func testARefusedOrEmptyAnswerIsNotAFile() {
    // iPhone 17 Pro Max, 28 Dec 2026: four files of a video pack "completed" at 0 bytes.
    XCTAssertEqual(DownloadManagerModule.badResponseCode(status: 200, received: 0, expected: 816_061_024), "empty_response")
    XCTAssertEqual(DownloadManagerModule.badResponseCode(status: 403, received: 243, expected: 816_061_024), "http_403")
    XCTAssertEqual(DownloadManagerModule.badResponseCode(status: 503, received: 0, expected: 816_061_024), "server_unavailable")
    XCTAssertNil(DownloadManagerModule.badResponseCode(status: 200, received: 816_061_024, expected: 816_061_024))
    XCTAssertNil(DownloadManagerModule.badResponseCode(status: 206, received: 10, expected: 816_061_024))
    // A file that is meant to be empty, or whose size is not known, is kept.
    XCTAssertNil(DownloadManagerModule.badResponseCode(status: 200, received: 0, expected: 0))
  }

  func testAnEmptyAnswerRetriesByItselfAndARefusalDoesNot() {
    let empty = DownloadManagerModule.reasonCode(for: DownloadManagerModule.badResponse("empty_response", status: 200))
    XCTAssertEqual(empty, "empty_response")
    XCTAssertTrue(DownloadManagerModule.isTransient(empty))
    XCTAssertFalse(DownloadManagerModule.isTransient(DownloadManagerModule.reasonCode(for: DownloadManagerModule.badResponse("http_404", status: 404))))
  }

  // The session waits for a connection without an error, so the row stayed at 0% and said "Downloading".
  func testADownloadHeldBackByTheNetworkSaysItIsWaiting() {
    XCTAssertEqual(DownloadManagerModule.shownStatus("running", waiting: true), "waiting_for_network")
    XCTAssertEqual(DownloadManagerModule.shownStatus("running", waiting: false), "running")
    XCTAssertEqual(DownloadManagerModule.shownStatus("paused", waiting: true), "paused")
  }

  // A hand-off retires the old task; the download must stop pointing at it, or a progress poll reads
  // its .canceling state as "failed" and the hand-off never continues (CodeRabbit, OGAM#786).
  func testDetachTaskForgetsTheTaskBeingHandedOff() {
    let task = URLSession.shared.downloadTask(with: URL(string: "https://huggingface.co/x/resolve/main/m.gguf")!)
    let info = DownloadManagerModule.DownloadInfo(
      downloadId: "200", fileName: "m.gguf", modelId: "x/m", totalBytes: 10, bytesDownloaded: 5,
      status: "running", startedAt: 0, modelKey: nil, modelType: "text", combinedTotalBytes: 10,
      metadataJson: nil, task: task, taskIdentifier: task.taskIdentifier, localUri: nil,
      fileTasks: [:], multiFileDestDir: nil, isMultiFile: false)
    module.queue.sync(flags: .barrier) {
      self.module.downloads["200"] = info
      self.module.detachTask(downloadId: "200", oldKey: task.taskIdentifier)
    }
    task.cancel()
    module.queue.sync {
      XCTAssertNil(self.module.downloads["200"]?.task)
      XCTAssertEqual(self.module.downloads["200"]?.status, "running")
    }
  }

  // MARK: - Task numbers start again after a relaunch

  private func entry(_ id: String, status: String, total: Int64 = 10, startedAt: Double = 0, key: Int? = nil) -> DownloadManagerModule.DownloadInfo {
    DownloadManagerModule.DownloadInfo(
      downloadId: id, fileName: "m.litertlm", modelId: "x/m", totalBytes: total, bytesDownloaded: 5,
      status: status, startedAt: startedAt, modelKey: nil, modelType: "text", combinedTotalBytes: total,
      metadataJson: nil, task: nil, taskIdentifier: key, localUri: nil,
      fileTasks: [:], multiFileDestDir: nil, isMultiFile: false)
  }

  func testCancellingAnOldDownloadLeavesTheNewOneItsTask() {
    module.queue.sync(flags: .barrier) {
      self.module.downloads["31"] = self.entry("31", status: "failed", key: 1)
      self.module.downloads["32"] = self.entry("32", status: "running", key: 1)
      self.module.taskToDownloadId = [1: "32"]
    }
    let cancelled = expectation(description: "cancelled")
    module.cancelDownload("31", resolver: { _ in cancelled.fulfill() }, rejecter: { _, _, _ in XCTFail("not cancelled") })
    wait(for: [cancelled], timeout: 2)
    module.queue.sync {
      XCTAssertNil(self.module.downloads["31"])
      XCTAssertEqual(self.module.taskToDownloadId[1], "32")
      XCTAssertFalse(self.module.retiredTaskKeys.contains(1))
    }
  }

  // MARK: - Files the last run left behind

  func testAWholeFileFromTheLastRunIsSavedAndTheRestRemoved() throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    try Data(count: 1234).write(to: dir.appendingPathComponent("dl_task_40_a.tmp"))
    try Data(count: 99).write(to: dir.appendingPathComponent("dl_task_2_b.tmp"))
    try Data(count: 50).write(to: dir.appendingPathComponent("CFNetworkDownload_x.tmp"))
    try Data(count: 7).write(to: dir.appendingPathComponent("download_9_other.gguf"))
    let files = DownloadManagerModule.leftoverFiles(staging: dir.path, temporary: dir.path)
    XCTAssertEqual(files.count, 3)
    module.queue.sync(flags: .barrier) {
      self.module.downloads = ["40": self.entry("40", status: "failed", total: 1234)]
      self.module.settleLeftovers(files, sessionsIdle: true)
      XCTAssertEqual(self.module.downloads["40"]?.status, "completed")
      XCTAssertEqual(self.module.downloads["40"]?.localUri, dir.appendingPathComponent("download_40_m.litertlm").path)
    }
    XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: dir.path).sorted(), ["download_40_m.litertlm", "download_9_other.gguf"])
  }

  func testAFileOfTheSameSizeIsNeverGivenToAnotherDownload() throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    // From a cancelled download, from one that has no id, and one that came up short.
    for (owner, bytes) in [("2", 64), (nil, 64), ("1", 63)] as [(String?, Int)] {
      try Data(count: bytes).write(to: dir.appendingPathComponent(DownloadManagerModule.stagedName(for: owner)))
    }
    module.queue.sync(flags: .barrier) {
      self.module.downloads = ["1": self.entry("1", status: "failed", total: 64)]
      self.module.settleLeftovers(DownloadManagerModule.leftoverFiles(staging: dir.path, temporary: dir.path), sessionsIdle: true)
      XCTAssertEqual(self.module.downloads["1"]?.status, "failed")
    }
    XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: dir.path), [])
  }

  /// Closed again before the restart: the next launch still knows why the download stopped.
  func testADownloadTheClosingStoppedStaysOneAfterASecondClose() throws {
    let saved: [String: Any] = [
      "downloadId": "77", "fileName": "m.gguf", "modelId": "x/m", "totalBytes": 10, "bytesDownloaded": 5,
      "status": "running", "startedAt": 1, "modelType": "text", "isMultiFile": false, "fileTasks": [Any]()
    ]
    UserDefaults.standard.set(
      try JSONSerialization.data(withJSONObject: [saved]), forKey: "ai.offgridmobile.downloadmanager.state.v1")
    for _ in 0..<2 {
      module = DownloadManagerModule()
      waitForRestore(module)
      module.queue.sync {
        XCTAssertEqual(self.module.downloads["77"]?.status, "failed")
        XCTAssertTrue(self.module.closedWithApp.contains("77"))
      }
    }
  }
}

// MARK: - AppDelegate Background URL Session Tests
