// swiftlint:disable file_length
import Foundation
import UIKit
import React

@objc(DownloadManagerModule)
class DownloadManagerModule: RCTEventEmitter {

  private struct LosslessStringId: Codable {
    let value: String

    init(_ value: String) {
      self.value = value
    }

    init(from decoder: Decoder) throws {
      let container = try decoder.singleValueContainer()
      if let stringValue = try? container.decode(String.self) {
        value = stringValue
        return
      }
      if let intValue = try? container.decode(Int64.self) {
        value = String(intValue)
        return
      }
      if let doubleValue = try? container.decode(Double.self) {
        value = String(Int64(doubleValue))
        return
      }
      throw DecodingError.typeMismatch(
        String.self,
        DecodingError.Context(codingPath: decoder.codingPath, debugDescription: "downloadId must be string-like")
      )
    }

    func encode(to encoder: Encoder) throws {
      var container = encoder.singleValueContainer()
      try container.encode(value)
    }
  }

  // MARK: - Types

  struct FileTask {
    let url: URL
    let relativePath: String
    let destinationDir: String
    var task: URLSessionDownloadTask?
    var taskIdentifier: Int
    var bytesDownloaded: Int64
    var totalBytes: Int64
    var completed: Bool
    /// The file's known SHA-256, when the catalogue or Hugging Face gives one.
    var sha256: String?
  }

  struct DownloadInfo {
    let downloadId: String
    let fileName: String
    let modelId: String
    var totalBytes: Int64
    var bytesDownloaded: Int64
    var status: String // pending, running, paused, completed, failed
    var startedAt: Double
    // v3 fields — mirrors Android WorkManager columns so JS hydration works on both platforms
    var modelKey: String?
    var modelType: String
    var combinedTotalBytes: Int64
    var metadataJson: String?
    // Single-file download
    var task: URLSessionDownloadTask?
    var taskIdentifier: Int?
    var localUri: String?
    // Multi-file download
    var fileTasks: [Int: FileTask] // taskIdentifier -> FileTask
    var multiFileDestDir: String?
    var isMultiFile: Bool
    /// A single file's known SHA-256.
    var sha256: String?
  }

  struct PersistedFileTask: Codable {
    let taskIdentifier: Int
    let url: String
    let relativePath: String
    let destinationDir: String
    let bytesDownloaded: Int64
    let totalBytes: Int64
    let completed: Bool
    var sha256: String?
  }

  struct PersistedDownloadInfo: Codable {
    let downloadId: String
    let fileName: String
    let modelId: String
    let totalBytes: Int64
    let bytesDownloaded: Int64
    let status: String
    let startedAt: Double
    let modelKey: String?
    let modelType: String
    let combinedTotalBytes: Int64
    let metadataJson: String?
    let taskIdentifier: Int?
    let localUri: String?
    let multiFileDestDir: String?
    let isMultiFile: Bool
    let fileTasks: [PersistedFileTask]
    /// It ended only because the app was closed. Kept, so closing the app again before the restart does not lose it.
    var closedWithApp: Bool?
    var sha256: String?

    enum CodingKeys: String, CodingKey {
      case downloadId, fileName, modelId, totalBytes, bytesDownloaded, status,
           startedAt, modelKey, modelType, combinedTotalBytes, metadataJson,
           taskIdentifier, localUri, multiFileDestDir, isMultiFile, fileTasks, closedWithApp, sha256
    }

    init(
      downloadId: String,
      fileName: String,
      modelId: String,
      totalBytes: Int64,
      bytesDownloaded: Int64,
      status: String,
      startedAt: Double,
      modelKey: String?,
      modelType: String,
      combinedTotalBytes: Int64,
      metadataJson: String?,
      taskIdentifier: Int?,
      localUri: String?,
      multiFileDestDir: String?,
      isMultiFile: Bool,
      fileTasks: [PersistedFileTask]
    ) {
      self.downloadId = downloadId
      self.fileName = fileName
      self.modelId = modelId
      self.totalBytes = totalBytes
      self.bytesDownloaded = bytesDownloaded
      self.status = status
      self.startedAt = startedAt
      self.modelKey = modelKey
      self.modelType = modelType
      self.combinedTotalBytes = combinedTotalBytes
      self.metadataJson = metadataJson
      self.taskIdentifier = taskIdentifier
      self.localUri = localUri
      self.multiFileDestDir = multiFileDestDir
      self.isMultiFile = isMultiFile
      self.fileTasks = fileTasks
    }

    init(from decoder: Decoder) throws {
      let container = try decoder.container(keyedBy: CodingKeys.self)
      downloadId = try container.decode(LosslessStringId.self, forKey: .downloadId).value
      fileName = try container.decode(String.self, forKey: .fileName)
      modelId = try container.decode(String.self, forKey: .modelId)
      totalBytes = try container.decode(Int64.self, forKey: .totalBytes)
      bytesDownloaded = try container.decode(Int64.self, forKey: .bytesDownloaded)
      status = try container.decode(String.self, forKey: .status)
      startedAt = try container.decode(Double.self, forKey: .startedAt)
      // Decode with defaults so old persisted state (pre-v3) deserialises without crashing
      modelKey = try container.decodeIfPresent(String.self, forKey: .modelKey)
      modelType = (try container.decodeIfPresent(String.self, forKey: .modelType)) ?? "text"
      closedWithApp = try container.decodeIfPresent(Bool.self, forKey: .closedWithApp)
      sha256 = try container.decodeIfPresent(String.self, forKey: .sha256)
      combinedTotalBytes = (try container.decodeIfPresent(Int64.self, forKey: .combinedTotalBytes)) ?? 0
      metadataJson = try container.decodeIfPresent(String.self, forKey: .metadataJson)
      taskIdentifier = try container.decodeIfPresent(Int.self, forKey: .taskIdentifier)
      localUri = try container.decodeIfPresent(String.self, forKey: .localUri)
      multiFileDestDir = try container.decodeIfPresent(String.self, forKey: .multiFileDestDir)
      isMultiFile = try container.decode(Bool.self, forKey: .isMultiFile)
      fileTasks = try container.decode([PersistedFileTask].self, forKey: .fileTasks)
    }
  }

  struct TaskDescription: Codable {
    let downloadId: String
    let fileName: String
    let modelId: String
    let isMultiFile: Bool
    let relativePath: String?
    let destinationDir: String?
    let fileSize: Int64?
    let totalBytes: Int64?
    let sha256: String?

    enum CodingKeys: String, CodingKey {
      case downloadId, fileName, modelId, isMultiFile, relativePath, destinationDir, fileSize, totalBytes, sha256
    }

    init(
      downloadId: String,
      fileName: String,
      modelId: String,
      isMultiFile: Bool,
      relativePath: String?,
      destinationDir: String?,
      fileSize: Int64?,
      totalBytes: Int64?,
      sha256: String?
    ) {
      self.downloadId = downloadId
      self.fileName = fileName
      self.modelId = modelId
      self.isMultiFile = isMultiFile
      self.relativePath = relativePath
      self.destinationDir = destinationDir
      self.fileSize = fileSize
      self.totalBytes = totalBytes
      self.sha256 = sha256
    }

    init(from decoder: Decoder) throws {
      let container = try decoder.container(keyedBy: CodingKeys.self)
      downloadId = try container.decode(LosslessStringId.self, forKey: .downloadId).value
      fileName = try container.decode(String.self, forKey: .fileName)
      modelId = try container.decode(String.self, forKey: .modelId)
      isMultiFile = try container.decode(Bool.self, forKey: .isMultiFile)
      relativePath = try container.decodeIfPresent(String.self, forKey: .relativePath)
      destinationDir = try container.decodeIfPresent(String.self, forKey: .destinationDir)
      fileSize = try container.decodeIfPresent(Int64.self, forKey: .fileSize)
      totalBytes = try container.decodeIfPresent(Int64.self, forKey: .totalBytes)
      sha256 = try container.decodeIfPresent(String.self, forKey: .sha256)
    }
  }

  // MARK: - State

  static var sharedSession: URLSession?
  static var sessionDelegate: DownloadSessionDelegate?
  /// The background session: it keeps downloading after the app leaves the screen, is suspended or
  /// is closed by the system. Its tasks are keyed `taskIdentifier + backgroundKeyOffset`, since each
  /// session numbers its tasks from 1.
  static var backgroundSession: URLSession?
  static let backgroundIdentifier = "ai.offgridmobile.model-downloads"
  static let backgroundKeyOffset = 1 << 40
  /// The handler iOS gives the app when it wakes it for background download events.
  static var backgroundEventsCompletionHandler: (() -> Void)?
  /// Automatic retries after a dropped connection, per download. Reset by a fresh start.
  static let maxAutoRetries = 5
  var autoRetries: [String: Int] = [:]
  /// Tries in a row that found no internet, per download: it waits, with no limit, until bytes arrive.
  var offlineRetries: [String: Int] = [:]
  /// Downloads that were running when the app was closed. The app starts them again once (interruptedDownloads.ts).
  var closedWithApp: Set<String> = []
  /// Task keys the module let go of on purpose (a hand-off, a cancel, a retry, a failed multi-file
  /// download). A late completion from one is not reattached from its description.
  var retiredTaskKeys = Set<Int>()
  /// Tasks iOS holds back until there is a connection. The first byte takes a task out.
  var waitingTaskKeys = Set<Int>()
  /// Whether the app is on screen. New tasks and hand-offs go to the fast session while it is, and to
  /// the background session while it is not.
  var isInForeground = true
  private var lifecycleObserved = false

  var downloads: [String: DownloadInfo] = [:]
  /// Left once init's restore from the sessions has finished and saved its state; it ends on a
  /// background queue after init returns, so anything that must see the restored state waits here.
  let restoreDone = DispatchGroup()
  var taskToDownloadId: [Int: String] = [:] // URLSessionTask.taskIdentifier -> downloadId
  var nextDownloadId: Int64 = 1
  var pollingTimer: Timer?
  let queue = DispatchQueue(label: "ai.offgridmobile.downloadmanager", attributes: .concurrent)
  var hasListeners = false
  private let storageKey = "ai.offgridmobile.downloadmanager.state.v1"
  /// The last number given to a download. Kept apart from the downloads, which are forgotten once
  /// saved: a number used again after a relaunch gives one model's progress to another.
  private static let lastIdKey = "ai.offgridmobile.downloadmanager.lastId.v1"

  // MARK: - Backup Exclusion

  @discardableResult
  static func excludeFromBackup(at url: URL) -> Bool {
    var mutableURL = url
    do {
      var resourceValues = URLResourceValues()
      resourceValues.isExcludedFromBackup = true
      try mutableURL.setResourceValues(resourceValues)
      NSLog("[DownloadManager] Excluded from backup: %@", url.path)
      return true
    } catch {
      NSLog("[DownloadManager] Failed to exclude from backup %@: %@", url.path, error.localizedDescription)
      return false
    }
  }

  private static func isPathWithinAppSandbox(_ path: String) -> Bool {
    let documentsDir = NSSearchPathForDirectoriesInDomains(.documentDirectory, .userDomainMask, true).first ?? ""
    let cachesDir = NSSearchPathForDirectoriesInDomains(.cachesDirectory, .userDomainMask, true).first ?? ""
    let tmpDir = NSTemporaryDirectory()
    let resolved = (path as NSString).standardizingPath
    return resolved.hasPrefix(documentsDir) || resolved.hasPrefix(cachesDir) || resolved.hasPrefix(tmpDir)
  }

  // MARK: - Durable staging

  /// A DURABLE directory to stage a completed download until JS finalizes it (moves it to the model
  /// dir / unzips it). This MUST NOT be NSTemporaryDirectory(): iOS reaps the temp dir across app
  /// relaunches and under memory pressure, so a completed-but-not-yet-finalized file staged there is
  /// gone by the time finalization runs — especially after the queued-survival rework, which now
  /// restores and finalizes downloads AFTER a relaunch. A large image zip (multi-GB) is the worst case:
  /// it commonly spans a backgrounding/relaunch before its unzip completes, and the vanished staged
  /// zip surfaced as "…couldn't be opened because there is no such file" on iOS. Documents is durable
  /// (never auto-purged), inside the sandbox allowlist, and we exclude it from iCloud backup.
  static func completedStagingDirectory() -> String {
    let documentsDir = NSSearchPathForDirectoriesInDomains(.documentDirectory, .userDomainMask, true).first
      ?? NSTemporaryDirectory()
    let dir = (documentsDir as NSString).appendingPathComponent(".download-staging")
    try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
    excludeFromBackup(at: URL(fileURLWithPath: dir))
    return dir
  }

  /// Where a saved path is now. An update can give the app a new container, so a full path saved
  /// before it points nowhere while the file sits in the new Documents: a finished picture model
  /// then stayed at 100% "processing" (iPhone, 2026-12-29).
  static func currentPath(_ saved: String) -> String {
    guard let documents = NSSearchPathForDirectoriesInDomains(.documentDirectory, .userDomainMask, true).first,
          let inside = saved.range(of: "/Documents/") else { return saved }
    return (documents as NSString).appendingPathComponent(String(saved[inside.upperBound...]))
  }

  // MARK: - RCTEventEmitter

  override init() {
    super.init()
    NSLog("[DownloadManager] Module initialized")
    setupSession()
  }

  @objc override static func requiresMainQueueSetup() -> Bool { false }

  override func supportedEvents() -> [String]! {
    ["DownloadProgress", "DownloadComplete", "DownloadError"]
  }

  override func startObserving() {
    hasListeners = true
    NSLog("[DownloadManager] startObserving called — hasListeners = true")
  }

  override func stopObserving() {
    // Do NOT set hasListeners = false.
    // Our JS listeners (from BackgroundDownloadService singleton) are permanent.
    // RN's listener lifecycle sometimes calls stop/start in quick succession,
    // which would cause us to drop events during active downloads.
    NSLog("[DownloadManager] stopObserving called — KEEPING hasListeners=true (listeners are permanent)")
  }

  // MARK: - Session Setup

  func setupSession() {
    // Listed before either session exists, so nothing this run downloads can be among them.
    let leftovers = DownloadManagerModule.sharedSession == nil ? DownloadManagerModule.leftoverFiles() : []
    if DownloadManagerModule.sharedSession == nil {
      NSLog("[DownloadManager] Creating NEW foreground URLSession")
      // A foreground (.default) session is used instead of a background session:
      // background sessions run out-of-process in nsurlsessiond and iOS throttles
      // them for battery/reliability, which made large model downloads far slower
      // than Android (same file, same network). A default session downloads at full
      // line speed while the app is in the foreground. The trade-off is that
      // in-flight downloads do not continue after the app is suspended/killed; the
      // JS layer restarts them on next launch.
      let config = URLSessionConfiguration.default
      config.allowsCellularAccess = true
      config.httpMaximumConnectionsPerHost = 6
      config.waitsForConnectivity = true
      config.timeoutIntervalForRequest = 60
      config.timeoutIntervalForResource = 60 * 60 * 24 * 7 // 7 days for very large models
      // Multi-GB model files are never reusable cache entries; attaching a URLCache
      // is pure overhead, so disable it and always read from the network.
      config.urlCache = nil
      config.requestCachePolicy = .reloadIgnoringLocalCacheData

      let delegate = DownloadSessionDelegate(module: self)
      DownloadManagerModule.sessionDelegate = delegate
      DownloadManagerModule.sharedSession = URLSession(
        configuration: config,
        delegate: delegate,
        delegateQueue: nil
      )
      NSLog("[DownloadManager] Foreground URLSession created successfully")
    } else {
      NSLog("[DownloadManager] Reusing existing URLSession, updating delegate.module")
      DownloadManagerModule.sessionDelegate?.module = self
    }

    if DownloadManagerModule.backgroundSession == nil, let delegate = DownloadManagerModule.sessionDelegate {
      // The fast session above stops when the app is suspended, which is how most iPhone downloads
      // died (PostHog 2026-11-09). Running tasks move here when the app leaves the screen, and back
      // when it returns, so a download keeps going without giving up the fast session's speed.
      let config = URLSessionConfiguration.background(withIdentifier: DownloadManagerModule.backgroundIdentifier)
      config.isDiscretionary = false
      config.sessionSendsLaunchEvents = true
      config.allowsCellularAccess = true
      config.timeoutIntervalForRequest = 60
      config.timeoutIntervalForResource = 60 * 60 * 24 * 7
      config.urlCache = nil
      config.requestCachePolicy = .reloadIgnoringLocalCacheData
      DownloadManagerModule.backgroundSession = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
    }

    observeLifecycle()
    loadPersistedState()
    restoreTasksFromSession(leftovers: leftovers)
  }

  /// The session's key for a task: its own id in the fast session, offset in the background one.
  func taskKey(_ task: URLSessionTask, in session: URLSession) -> Int {
    session === DownloadManagerModule.backgroundSession
      ? task.taskIdentifier + DownloadManagerModule.backgroundKeyOffset
      : task.taskIdentifier
  }

  /// Where new and handed-off tasks run now.
  var currentSession: URLSession {
    if !isInForeground, let background = DownloadManagerModule.backgroundSession { return background }
    return session
  }

  private func observeLifecycle() {
    guard !lifecycleObserved else { return }
    lifecycleObserved = true
    DispatchQueue.main.async {
      self.isInForeground = UIApplication.shared.applicationState != .background
      let center = NotificationCenter.default
      center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
        self?.isInForeground = false
        self?.handOffRunningTasks(toBackground: true)
      }
      center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
        guard let self, !self.isInForeground else { return }
        self.isInForeground = true
        self.handOffRunningTasks(toBackground: false)
      }
    }
  }

  /// Moves every running task to the other session, keeping its bytes: the old task is cancelled with
  /// resume data and a new one continues from there. Without resume data (a server that cannot
  /// resume) the new task starts the file again, which is still better than the download dying.
  func handOffRunningTasks(toBackground: Bool) {
    guard let background = DownloadManagerModule.backgroundSession else { return }
    let source = toBackground ? session : background
    let target = toBackground ? background : session
    let app = UIApplication.shared
    var assertion = UIBackgroundTaskIdentifier.invalid
    assertion = app.beginBackgroundTask(withName: "model-download-handoff") {
      app.endBackgroundTask(assertion)
      assertion = .invalid
    }
    let group = DispatchGroup()
    queue.async(flags: .barrier) {
      for (downloadId, info) in self.downloads where info.status == "running" || info.status == "pending" {
        let tasks: [URLSessionDownloadTask] = info.isMultiFile
          ? info.fileTasks.values.filter { !$0.completed }.compactMap { $0.task }
          : [info.task].compactMap { $0 }
        for old in tasks {
          let oldKey = self.taskKey(old, in: source)
          guard self.taskToDownloadId[oldKey] == downloadId else { continue } // not in the source session
          guard let url = old.originalRequest?.url ?? old.currentRequest?.url else { continue }
          // Drop the old key first: its cancellation then reaches handleError as an unknown task.
          self.taskToDownloadId.removeValue(forKey: oldKey)
          self.retiredTaskKeys.insert(oldKey)
          // And the old task itself: while it cancels its state reads .canceling/.completed, and a
          // progress poll would mark the download failed or completed, so the hand-off never continued.
          self.detachTask(downloadId: downloadId, oldKey: oldKey)
          group.enter()
          self.handOff(old, downloadId: downloadId, oldKey: oldKey, url: url, to: target) { group.leave() }
        }
      }
      self.persistStateLocked()
      group.notify(queue: .main) {
        if assertion != .invalid { app.endBackgroundTask(assertion) }
      }
    }
  }

  /// Cancels `old` with its resume data and continues the download in `target` from there.
  private func handOff(_ old: URLSessionDownloadTask, downloadId: String, oldKey: Int, url: URL,
                       to target: URLSession, then done: @escaping () -> Void) {
    let toBackground = target === DownloadManagerModule.backgroundSession
    old.cancel(byProducingResumeData: { data in
      NSLog("[DownloadManager] Handing off download #%@ to the %@ session (%@ resume data)",
            downloadId, toBackground ? "background" : "fast", data == nil ? "no" : "with")
      self.continueDownload(downloadId, from: old, oldKey: oldKey, url: url, resumeData: data, in: target, then: done)
    })
  }

  /// Continues a download in `target` from where `old` stopped: from its resume data when there is
  /// some, else from the start of the file. Shared by the hand-off and the automatic retry.
  func continueDownload(_ downloadId: String, from old: URLSessionDownloadTask, oldKey: Int, url: URL,
                        resumeData: Data?, in target: URLSession, then done: (() -> Void)? = nil) {
    queue.async(flags: .barrier) {
      defer { done?() }
      // Cancelled, failed or finished meanwhile (another file of a multi-file download can fail for
      // good during a retry's back-off): nothing to continue.
      guard let status = self.downloads[downloadId]?.status, status != "failed", status != "completed" else { return }
      let next = resumeData.map { target.downloadTask(withResumeData: $0) }
        ?? target.downloadTask(with: self.makeDownloadRequest(url))
      next.taskDescription = old.taskDescription
      // Paused while it waited (a retry's back-off): the new task stays suspended for Resume to start.
      let paused = self.downloads[downloadId]?.status == "paused"
      self.replaceTask(downloadId: downloadId, oldKey: oldKey, with: next, in: target)
      if !paused { next.resume() }
    }
  }

  /// Forgets the task a download is leaving (a hand-off), until replaceTask gives it the next one.
  /// Call on `queue` with a barrier.
  func detachTask(downloadId: String, oldKey: Int) {
    guard var info = downloads[downloadId] else { return }
    if info.isMultiFile { info.fileTasks[oldKey]?.task = nil } else { info.task = nil }
    downloads[downloadId] = info
  }

  /// Lets go of a task key a download holds. The fast session counts its tasks from 1 again after a
  /// relaunch, so an old entry's saved key can by now be a newer download's: Retry starts the new one
  /// first and then cancels the old, which took the new download's key and left it at 100%, never
  /// saved (iPhone 17 Pro Max, 29 Dec 2026). Call on `queue` with a barrier.
  func releaseTaskKey(_ key: Int, of downloadId: String) {
    if let owner = taskToDownloadId[key], owner != downloadId { return }
    taskToDownloadId.removeValue(forKey: key)
    retiredTaskKeys.insert(key)
  }

  /// Points a download at a new task in place of an old one (a hand-off or an automatic retry).
  /// Call on `queue` with a barrier.
  func replaceTask(downloadId: String, oldKey: Int, with next: URLSessionDownloadTask, in target: URLSession) {
    guard var info = downloads[downloadId] else { return }
    let newKey = taskKey(next, in: target)
    if info.isMultiFile, var file = info.fileTasks.removeValue(forKey: oldKey) {
      file.task = next
      file.taskIdentifier = newKey
      info.fileTasks[newKey] = file
    } else {
      info.task = next
      info.taskIdentifier = newKey
    }
    if info.status != "paused" { info.status = "running" }
    downloads[downloadId] = info
    taskToDownloadId[newKey] = downloadId
    persistStateLocked()
  }

  var session: URLSession {
    guard let urlSession = DownloadManagerModule.sharedSession else {
      fatalError("URLSession not initialized — setupSession() must be called before any download operations")
    }
    return urlSession
  }

  /// Builds the request used for every download task. Disables eager HTTP/3 (QUIC):
  /// for a single large transfer it is often slower than HTTP/2 on iOS (Android's
  /// OkHttp downloads over HTTP/2 and is noticeably faster). Also bypasses the cache
  /// for these large, non-reusable files.
  private func makeDownloadRequest(_ url: URL) -> URLRequest {
    var request = URLRequest(url: url)
    request.cachePolicy = .reloadIgnoringLocalCacheData
    if #available(iOS 14.5, *) {
      request.assumesHTTP3Capable = false
    }
    return request
  }

  private func statusString(from taskState: URLSessionTask.State) -> String {
    switch taskState {
    case .running:
      return "running"
    case .suspended:
      return "paused"
    case .canceling:
      return "failed"
    case .completed:
      return "completed"
    @unknown default:
      return "pending"
    }
  }

  private func encodeTaskDescription(_ desc: TaskDescription) -> String? {
    guard let data = try? JSONEncoder().encode(desc) else { return nil }
    return String(data: data, encoding: .utf8)
  }

  fileprivate func decodeTaskDescription(_ raw: String?) -> TaskDescription? {
    guard let raw, let data = raw.data(using: .utf8) else { return nil }
    return try? JSONDecoder().decode(TaskDescription.self, from: data)
  }

  private func toPersisted(_ info: DownloadInfo) -> PersistedDownloadInfo {
    let persistedFileTasks = info.fileTasks.values.map { fileTask in
      PersistedFileTask(
        taskIdentifier: fileTask.taskIdentifier,
        url: fileTask.url.absoluteString,
        relativePath: fileTask.relativePath,
        destinationDir: fileTask.destinationDir,
        bytesDownloaded: fileTask.bytesDownloaded,
        totalBytes: fileTask.totalBytes,
        completed: fileTask.completed,
        sha256: fileTask.sha256
      )
    }
    var saved = PersistedDownloadInfo(
      downloadId: info.downloadId,
      fileName: info.fileName,
      modelId: info.modelId,
      totalBytes: info.totalBytes,
      bytesDownloaded: info.bytesDownloaded,
      status: info.status,
      startedAt: info.startedAt,
      modelKey: info.modelKey,
      modelType: info.modelType,
      combinedTotalBytes: info.combinedTotalBytes,
      metadataJson: info.metadataJson,
      taskIdentifier: info.taskIdentifier ?? info.task?.taskIdentifier,
      localUri: info.localUri,
      multiFileDestDir: info.multiFileDestDir,
      isMultiFile: info.isMultiFile,
      fileTasks: persistedFileTasks
    )
    saved.closedWithApp = closedWithApp.contains(info.downloadId)
    saved.sha256 = info.sha256
    return saved
  }

  private func fromPersisted(_ persisted: PersistedDownloadInfo) -> DownloadInfo {
    var fileTasks: [Int: FileTask] = [:]
    for persistedTask in persisted.fileTasks {
      guard let url = URL(string: persistedTask.url) else { continue }
      fileTasks[persistedTask.taskIdentifier] = FileTask(
        url: url,
        relativePath: persistedTask.relativePath,
        destinationDir: DownloadManagerModule.currentPath(persistedTask.destinationDir),
        task: nil,
        taskIdentifier: persistedTask.taskIdentifier,
        bytesDownloaded: persistedTask.bytesDownloaded,
        totalBytes: persistedTask.totalBytes,
        completed: persistedTask.completed,
        sha256: persistedTask.sha256
      )
    }
    return DownloadInfo(
      downloadId: persisted.downloadId,
      fileName: persisted.fileName,
      modelId: persisted.modelId,
      totalBytes: persisted.totalBytes,
      bytesDownloaded: persisted.bytesDownloaded,
      status: persisted.status,
      startedAt: persisted.startedAt,
      modelKey: persisted.modelKey,
      modelType: persisted.modelType,
      combinedTotalBytes: persisted.combinedTotalBytes,
      metadataJson: persisted.metadataJson,
      task: nil,
      taskIdentifier: persisted.taskIdentifier,
      localUri: persisted.localUri.map(DownloadManagerModule.currentPath),
      fileTasks: fileTasks,
      multiFileDestDir: persisted.multiFileDestDir.map(DownloadManagerModule.currentPath),
      isMultiFile: persisted.isMultiFile,
      sha256: persisted.sha256
    )
  }

  private func persistStateLocked() {
    let payload = downloads.values.map(toPersisted)
    do {
      let data = try JSONEncoder().encode(payload)
      UserDefaults.standard.set(data, forKey: storageKey)
    } catch {
      NSLog("[DownloadManager] Failed to persist download state: %@", error.localizedDescription)
    }
  }

  /// A number no download on this phone has had before.
  func takeDownloadId() -> String {
    queue.sync(flags: .barrier) {
      let id = nextDownloadId
      nextDownloadId += 1
      UserDefaults.standard.set(Int(id), forKey: DownloadManagerModule.lastIdKey)
      return String(id)
    }
  }

  private func loadPersistedState() {
    queue.sync(flags: .barrier) {
      let lastId = Int64(UserDefaults.standard.integer(forKey: DownloadManagerModule.lastIdKey))
      nextDownloadId = max(lastId + 1, nextDownloadId)
      guard let data = UserDefaults.standard.data(forKey: storageKey) else { return }
      do {
        let payload = try JSONDecoder().decode([PersistedDownloadInfo].self, from: data)
        var restored: [String: DownloadInfo] = [:]
        var maxId: Int64 = 0
        for item in payload {
          restored[item.downloadId] = fromPersisted(item)
          if item.closedWithApp == true { closedWithApp.insert(item.downloadId) }
          if let numericId = Int64(item.downloadId), numericId > maxId { maxId = numericId }
        }
        downloads = restored
        nextDownloadId = max(maxId + 1, nextDownloadId)
        NSLog("[DownloadManager] Loaded %d persisted downloads", restored.count)
      } catch {
        NSLog("[DownloadManager] Failed to decode persisted state: %@", error.localizedDescription)
      }
    }
  }

  private func restoreMultiFileTask(
    _ downloadTask: URLSessionDownloadTask,
    key: Int,
    desc: TaskDescription,
    relativePath: String,
    destinationDir: String,
    info: inout DownloadInfo
  ) {
    let totalBytes = downloadTask.countOfBytesExpectedToReceive > 0
      ? downloadTask.countOfBytesExpectedToReceive
      : (desc.fileSize ?? 0)
    // swiftlint:disable:next force_unwrapping
    let fallbackURL = URL(string: "about:blank")!
    let fileTask = FileTask(
      url: downloadTask.originalRequest?.url ?? fallbackURL,
      relativePath: relativePath,
      destinationDir: destinationDir,
      task: downloadTask,
      taskIdentifier: key,
      bytesDownloaded: downloadTask.countOfBytesReceived,
      totalBytes: totalBytes,
      completed: false,
      sha256: desc.sha256
    )
    info.fileTasks[key] = fileTask
    info.multiFileDestDir = destinationDir
    var aggregateBytes: Int64 = 0
    for (_, file) in info.fileTasks { aggregateBytes += file.bytesDownloaded }
    info.bytesDownloaded = aggregateBytes
    if info.totalBytes <= 0 {
      var aggregateTotal: Int64 = 0
      for (_, file) in info.fileTasks { aggregateTotal += file.totalBytes }
      info.totalBytes = aggregateTotal
    }
  }

  /// The download a live task belongs to, rebuilt from the task's own description and attached to
  /// it: the persisted entry when there is one, else a fresh one. Nil for a multi-file task whose
  /// description lacks its path. Caller holds the barrier.
  private func reattach(_ downloadTask: URLSessionDownloadTask, key: Int, desc: TaskDescription) -> DownloadInfo? {
    var info = downloads[desc.downloadId] ?? DownloadInfo(
      downloadId: desc.downloadId,
      fileName: desc.fileName,
      modelId: desc.modelId,
      totalBytes: desc.totalBytes ?? 0,
      bytesDownloaded: 0,
      status: statusString(from: downloadTask.state),
      startedAt: Date().timeIntervalSince1970 * 1000,
      modelKey: nil,
      modelType: "text",
      combinedTotalBytes: 0,
      metadataJson: nil,
      task: nil,
      taskIdentifier: nil,
      localUri: nil,
      fileTasks: [:],
      multiFileDestDir: desc.destinationDir.map(DownloadManagerModule.currentPath),
      isMultiFile: desc.isMultiFile
    )
    if desc.isMultiFile {
      guard let relativePath = desc.relativePath, let destinationDir = desc.destinationDir.map(DownloadManagerModule.currentPath) else { return nil }
      restoreMultiFileTask(downloadTask, key: key, desc: desc, relativePath: relativePath, destinationDir: destinationDir, info: &info)
    } else {
      info.task = downloadTask
      info.taskIdentifier = key
      info.sha256 = info.sha256 ?? desc.sha256
      info.bytesDownloaded = downloadTask.countOfBytesReceived
      if downloadTask.countOfBytesExpectedToReceive > 0 {
        info.totalBytes = downloadTask.countOfBytesExpectedToReceive
      }
    }
    return info
  }

  /// After a relaunch, tasks that ran in the background session move back to the fast one when the
  /// app is on screen (the first didBecomeActive after launch does not move them). Main queue.
  private func returnRestoredTasksIfActive() {
    if UIApplication.shared.applicationState == .active { handOffRunningTasks(toBackground: false) }
  }

  private func restoreTasksFromSession(leftovers: [URL]) {
    // Tasks from both sessions: background tasks survive suspension and a system kill.
    var found: [(URLSessionTask, URLSession)] = []
    let group = DispatchGroup()
    let lock = NSLock()
    restoreDone.enter()
    for owner in [session, DownloadManagerModule.backgroundSession].compactMap({ $0 }) {
      group.enter()
      owner.getAllTasks { tasks in
        lock.lock(); found += tasks.map { ($0, owner) }; lock.unlock()
        group.leave()
      }
    }
    group.notify(queue: .global()) { [weak self] in
      guard let self else { return }
      self.removeDamaged(leftovers)
      self.queue.async(flags: .barrier) {
        var maxId: Int64 = self.nextDownloadId - 1
        self.taskToDownloadId = [:]

        for (task, owner) in found {
          guard let downloadTask = task as? URLSessionDownloadTask else { continue }
          let key = self.taskKey(downloadTask, in: owner)
          guard let desc = self.decodeTaskDescription(downloadTask.taskDescription) else {
            NSLog("[DownloadManager] Task #%d missing taskDescription; cancelling stale task", downloadTask.taskIdentifier)
            downloadTask.cancel()
            continue
          }

          guard var info = self.reattach(downloadTask, key: key, desc: desc) else { continue }
          info.status = self.statusString(from: downloadTask.state)
          self.downloads[desc.downloadId] = info
          self.taskToDownloadId[key] = desc.downloadId
          if let numericId = Int64(desc.downloadId), numericId > maxId { maxId = numericId }
        }

        self.nextDownloadId = max(self.nextDownloadId, maxId + 1)

        // Reconcile persisted downloads whose live task is gone after relaunch.
        // The foreground (.default) session does not survive suspension/kill, so a
        // previously 'running'/'pending' download has no URLSessionTask now. Left
        // as-is, getActiveDownloads() rehydrates dead work frozen at its last byte
        // count (a download that sits at 0% forever). Mark such orphans 'failed' so
        // the Download Manager shows a retry affordance and the retry path restarts
        // them cleanly (e.g. STT re-downloads via whisperService).
        let orphanedIds = self.downloads
          .filter { (_, info) in
            (info.status == "running" || info.status == "pending" || info.status == "paused")
              && !self.taskToDownloadId.values.contains(info.downloadId)
          }
          .map { $0.key }
        for downloadId in orphanedIds {
          // A paused one waits for the person.
          if self.downloads[downloadId]?.status != "paused" { self.closedWithApp.insert(downloadId) }
          self.downloads[downloadId]?.status = "failed"
          NSLog("[DownloadManager] Orphaned download #%@ marked failed — no live task after relaunch", downloadId)
        }
        self.settleLeftovers(leftovers, sessionsIdle: found.isEmpty)

        self.persistStateLocked()
        DispatchQueue.main.async(execute: self.returnRestoredTasksIfActive)
        NSLog("[DownloadManager] Restored %d URLSession tasks (%d downloads), %d orphaned → failed", self.taskToDownloadId.count, self.downloads.count, orphanedIds.count)
        self.restoreDone.leave()
      }
    }
  }
}

// MARK: - Files the last run left behind

extension DownloadManagerModule {
  private static let stagedPrefix = "dl_task_"
  private static let partialPrefix = "CFNetworkDownload_"

  /// Whole files that arrived but were never saved, and the pieces of downloads that were cut off.
  /// Neither can be reached again, and a model's worth of each is gigabytes.
  static func leftoverFiles(staging: String = completedStagingDirectory(), temporary: String = NSTemporaryDirectory()) -> [URL] {
    let list = { (dir: String, prefix: String) -> [URL] in
      ((try? FileManager.default.contentsOfDirectory(atPath: dir)) ?? [])
        .filter { $0.hasPrefix(prefix) }
        .map { URL(fileURLWithPath: dir).appendingPathComponent($0) }
    }
    return list(staging, stagedPrefix) + list(temporary, partialPrefix)
  }

  /// A finished file's name in the staging folder. An MLX model's files are named with their folder in front.
  static func savedName(_ downloadId: String, _ fileName: String) -> String {
    "download_\(downloadId)_\(fileName.replacingOccurrences(of: "/", with: "_"))"
  }

  /// Gives a whole file back to the stopped download it belongs to, so nobody downloads it twice,
  /// and removes the rest. Call on `queue` with a barrier, once the restore has sorted the downloads.
  func settleLeftovers(_ files: [URL], sessionsIdle: Bool) {
    let fileManager = FileManager.default
    for file in files {
      let isPartial = file.lastPathComponent.hasPrefix(DownloadManagerModule.partialPrefix)
      // A transfer still running in the background may be continuing from a piece.
      if isPartial && !sessionsIdle { continue }
      if !isPartial, let id = downloadWaiting(for: file), var info = downloads[id] {
        let saved = file.deletingLastPathComponent().appendingPathComponent(DownloadManagerModule.savedName(id, info.fileName))
        try? fileManager.removeItem(at: saved)
        if (try? fileManager.moveItem(at: file, to: saved)) != nil {
          DownloadManagerModule.excludeFromBackup(at: saved)
          info.localUri = saved.path
          info.status = "completed"
          info.bytesDownloaded = info.totalBytes
          downloads[id] = info
          closedWithApp.remove(id)
          NSLog("[DownloadManager] Download #%@ had already arrived; saved from the last run", id)
          continue
        }
      }
      NSLog("[DownloadManager] Removing leftover %@", file.lastPathComponent)
      try? fileManager.removeItem(at: file)
    }
  }

  /// The name a whole file waits under until it is saved. It carries its download's id, as two models can be the same size.
  static func stagedName(for downloadId: String?) -> String { "\(stagedPrefix)\(downloadId ?? "none")_\(UUID().uuidString).tmp" }

  private static func stagedOwner(of file: URL) -> String {
    String(file.lastPathComponent.dropFirst(stagedPrefix.count).prefix { $0 != "_" })
  }

  /// Removes the files whose known hash does not match: the app was closed before the check had
  /// finished. Not on `queue`: a hash takes seconds, and the queue must stay free.
  func removeDamaged(_ files: [URL]) {
    for file in files where file.lastPathComponent.hasPrefix(DownloadManagerModule.stagedPrefix) {
      let sha256 = queue.sync { downloads[DownloadManagerModule.stagedOwner(of: file)]?.sha256 }
      guard !DownloadManagerModule.isWhole(file, sha256: sha256, sizes: []) else { continue }
      NSLog("[DownloadManager] Removing damaged leftover %@", file.lastPathComponent)
      try? FileManager.default.removeItem(at: file)
    }
  }

  /// The stopped download this file was named for, when the file is whole.
  private func downloadWaiting(for file: URL) -> String? {
    guard let info = downloads[DownloadManagerModule.stagedOwner(of: file)], !info.isMultiFile, info.status == "failed",
          let size = (try? FileManager.default.attributesOfItem(atPath: file.path)[.size] as? NSNumber)?.int64Value,
          size > 0, size == info.totalBytes else { return nil }
    return info.downloadId
  }
}

// MARK: - React Methods

extension DownloadManagerModule {

  @objc func startDownload(_ params: NSDictionary,
                           resolver resolve: @escaping RCTPromiseResolveBlock,
                           rejecter reject: @escaping RCTPromiseRejectBlock) {
    NSLog("[DownloadManager] startDownload called with params: %@", params)

    guard let urlString = params["url"] as? String,
          let url = URL(string: urlString),
          let fileName = params["fileName"] as? String,
          let modelId = params["modelId"] as? String else {
      NSLog("[DownloadManager] startDownload: INVALID_PARAMS — missing url, fileName, or modelId")
      reject("INVALID_PARAMS", "Missing url, fileName, or modelId", nil)
      return
    }

    let totalBytes = (params["totalBytes"] as? NSNumber)?.int64Value ?? 0
    let modelKey = params["modelKey"] as? String
    let modelType = (params["modelType"] as? String) ?? "text"
    let combinedTotalBytes = (params["combinedTotalBytes"] as? NSNumber)?.int64Value ?? 0
    let metadataJson = params["metadataJson"] as? String
    let sha256 = params["sha256"] as? String
    let downloadId = takeDownloadId()

    NSLog("[DownloadManager] Starting download #%@: url=%@, fileName=%@, modelId=%@, totalBytes=%lld, modelType=%@",
          downloadId, urlString, fileName, modelId, totalBytes, modelType)

    let owner = currentSession
    let task = owner.downloadTask(with: makeDownloadRequest(url))
    let key = taskKey(task, in: owner)
    task.taskDescription = encodeTaskDescription(TaskDescription(
      downloadId: downloadId,
      fileName: fileName,
      modelId: modelId,
      isMultiFile: false,
      relativePath: nil,
      destinationDir: nil,
      fileSize: nil,
      totalBytes: totalBytes,
      sha256: sha256
    ))
    NSLog("[DownloadManager] Created URLSessionDownloadTask #%d for download #%@", task.taskIdentifier, downloadId)

    let info = DownloadInfo(
      downloadId: downloadId,
      fileName: fileName,
      modelId: modelId,
      totalBytes: totalBytes,
      bytesDownloaded: 0,
      status: "running",
      startedAt: Date().timeIntervalSince1970 * 1000,
      modelKey: modelKey,
      modelType: modelType,
      combinedTotalBytes: combinedTotalBytes,
      metadataJson: metadataJson,
      task: task,
      taskIdentifier: key,
      localUri: nil,
      fileTasks: [:],
      multiFileDestDir: nil,
      isMultiFile: false,
      sha256: sha256
    )

    queue.sync(flags: .barrier) {
      self.downloads[downloadId] = info
      self.taskToDownloadId[key] = downloadId
      self.autoRetries[downloadId] = 0
      self.offlineRetries[downloadId] = nil
      self.persistStateLocked()
      NSLog("[DownloadManager] Stored download #%@ in state (total: %d, taskMap: %d)",
            downloadId, self.downloads.count, self.taskToDownloadId.count)
    }

    task.resume()
    NSLog("[DownloadManager] task.resume() called for download #%@", downloadId)

    resolve([
      "downloadId": downloadId,
      "fileName": fileName,
      "modelId": modelId
    ] as [String: Any])
  }

  /// Start a multi-file download (for Core ML models that are directory trees, not zips)
  @objc func startMultiFileDownload(_ params: NSDictionary,
                                    resolver resolve: @escaping RCTPromiseResolveBlock,
                                    rejecter reject: @escaping RCTPromiseRejectBlock) {
    NSLog("[DownloadManager] startMultiFileDownload called with params: %@", params)

    guard let filesArray = params["files"] as? [[String: Any]],
          let fileName = params["fileName"] as? String,
          let modelId = params["modelId"] as? String,
          let destinationDir = params["destinationDir"] as? String else {
      NSLog("[DownloadManager] startMultiFileDownload: INVALID_PARAMS")
      reject("INVALID_PARAMS", "Missing files, fileName, modelId, or destinationDir", nil)
      return
    }

    let totalBytes = (params["totalBytes"] as? NSNumber)?.int64Value ?? 0
    let downloadId = takeDownloadId()

    NSLog("[DownloadManager] Starting multi-file download #%@: %d files, totalBytes=%lld, dest=%@",
          downloadId, filesArray.count, totalBytes, destinationDir)

    let fileManager = FileManager.default
    try? fileManager.createDirectory(atPath: destinationDir, withIntermediateDirectories: true)

    var fileTasks: [Int: FileTask] = [:]
    var tasks: [(URLSessionDownloadTask, Int)] = []
    let owner = currentSession

    for (index, fileInfo) in filesArray.enumerated() {
      guard let urlString = fileInfo["url"] as? String,
            let url = URL(string: urlString),
            let relativePath = fileInfo["relativePath"] as? String else {
        NSLog("[DownloadManager] Skipping file %d: missing url or relativePath", index)
        continue
      }

      let fileSize = (fileInfo["size"] as? NSNumber)?.int64Value ?? 0
      let sha256 = fileInfo["sha256"] as? String
      let task = owner.downloadTask(with: makeDownloadRequest(url))
      let key = taskKey(task, in: owner)
      task.taskDescription = encodeTaskDescription(TaskDescription(
        downloadId: downloadId,
        fileName: fileName,
        modelId: modelId,
        isMultiFile: true,
        relativePath: relativePath,
        destinationDir: destinationDir,
        fileSize: fileSize,
        totalBytes: totalBytes,
        sha256: sha256
      ))

      NSLog("[DownloadManager] File %d/%d: task#%d, relativePath=%@, size=%lld, url=%@",
            index + 1, filesArray.count, task.taskIdentifier, relativePath, fileSize, urlString)

      let fileTask = FileTask(
        url: url,
        relativePath: relativePath,
        destinationDir: destinationDir,
        task: task,
        taskIdentifier: key,
        bytesDownloaded: 0,
        totalBytes: fileSize,
        completed: false,
        sha256: sha256
      )

      fileTasks[key] = fileTask
      tasks.append((task, key))
    }

    let info = DownloadInfo(
      downloadId: downloadId,
      fileName: fileName,
      modelId: modelId,
      totalBytes: totalBytes,
      bytesDownloaded: 0,
      status: "running",
      startedAt: Date().timeIntervalSince1970 * 1000,
      modelKey: params["modelKey"] as? String,
      modelType: (params["modelType"] as? String) ?? "text",
      combinedTotalBytes: (params["combinedTotalBytes"] as? NSNumber)?.int64Value ?? 0,
      metadataJson: params["metadataJson"] as? String,
      task: nil,
      taskIdentifier: nil,
      localUri: nil,
      fileTasks: fileTasks,
      multiFileDestDir: destinationDir,
      isMultiFile: true
    )

    queue.sync(flags: .barrier) {
      self.downloads[downloadId] = info
      for (_, key) in tasks {
        self.taskToDownloadId[key] = downloadId
      }
      self.autoRetries[downloadId] = 0
      self.offlineRetries[downloadId] = nil
      self.persistStateLocked()
      NSLog("[DownloadManager] Stored multi-file download #%@ in state (taskMap entries: %d)",
            downloadId, self.taskToDownloadId.count)
    }

    for (task, _) in tasks {
      task.resume()
    }
    NSLog("[DownloadManager] Resumed all %d tasks for multi-file download #%@", tasks.count, downloadId)

    resolve([
      "downloadId": downloadId,
      "fileName": fileName,
      "modelId": modelId
    ] as [String: Any])
  }

  @objc func pauseDownload(_ downloadId: String,
                           resolver resolve: @escaping RCTPromiseResolveBlock,
                           rejecter reject: @escaping RCTPromiseRejectBlock) {
    queue.async(flags: .barrier) {
      guard var info = self.downloads[downloadId], info.status == "running" || info.status == "pending" else {
        reject("PAUSE_ERROR", "Download cannot be paused", nil)
        return
      }
      if info.isMultiFile {
        for file in info.fileTasks.values where !file.completed { file.task?.suspend() }
      } else {
        info.task?.suspend()
      }
      info.status = "paused"
      self.downloads[downloadId] = info
      self.persistStateLocked()
      resolve(true)
    }
  }

  @objc func resumeDownload(_ downloadId: String,
                            resolver resolve: @escaping RCTPromiseResolveBlock,
                            rejecter reject: @escaping RCTPromiseRejectBlock) {
    queue.async(flags: .barrier) {
      guard var info = self.downloads[downloadId], info.status == "paused" else {
        reject("RESUME_ERROR", "Download is not paused", nil)
        return
      }
      if info.isMultiFile {
        for file in info.fileTasks.values where !file.completed { file.task?.resume() }
      } else {
        guard let task = info.task else {
          reject("RESUME_ERROR", "Download stopped; retry it", nil)
          return
        }
        task.resume()
      }
      info.status = "running"
      self.downloads[downloadId] = info
      self.persistStateLocked()
      resolve(true)
    }
  }

  @objc func cancelDownload(_ downloadId: String,
                            resolver resolve: @escaping RCTPromiseResolveBlock,
                            rejecter reject: @escaping RCTPromiseRejectBlock) {
    let id = downloadId
    NSLog("[DownloadManager] cancelDownload called for #%@", id)
    queue.async(flags: .barrier) {
      guard let info = self.downloads[id] else {
        NSLog("[DownloadManager] cancelDownload: download #%@ NOT FOUND", id)
        reject("NOT_FOUND", "Download \(id) not found", nil)
        return
      }
      if info.isMultiFile {
        for (_, fileTask) in info.fileTasks {
          fileTask.task?.cancel()
          self.releaseTaskKey(fileTask.taskIdentifier, of: id)
        }
      } else {
        info.task?.cancel()
        if let taskId = info.taskIdentifier ?? info.task?.taskIdentifier { self.releaseTaskKey(taskId, of: id) }
      }
      self.downloads[id]?.status = "failed"
      self.downloads.removeValue(forKey: id)
      self.persistStateLocked()
      NSLog("[DownloadManager] Download #%@ cancelled and removed", id)
      resolve(nil)
    }
  }

  @objc func getActiveDownloads(_ resolve: @escaping RCTPromiseResolveBlock,
                                rejecter reject: @escaping RCTPromiseRejectBlock) {
    // The list is only true once the last run's downloads are sorted into live and dropped.
    restoreDone.notify(queue: .global()) { [self] in queue.sync {
      NSLog("[DownloadManager] getActiveDownloads: %d downloads in state", downloads.count)
      let result = downloads.values.map { info -> [String: Any] in
        NSLog("[DownloadManager]   -> #%@: %@ status=%@ bytes=%lld/%lld",
              info.downloadId, info.fileName, info.status, info.bytesDownloaded, info.totalBytes)
        var entry: [String: Any] = [
          "downloadId": info.downloadId,
          "fileName": info.fileName,
          "modelId": info.modelId,
          "status": DownloadManagerModule.shownStatus(info.status, waiting: isWaitingForNetwork(info)),
          "bytesDownloaded": NSNumber(value: info.bytesDownloaded),
          "totalBytes": NSNumber(value: info.totalBytes),
          "startedAt": NSNumber(value: info.startedAt),
          "modelType": info.modelType,
          "combinedTotalBytes": NSNumber(value: info.combinedTotalBytes),
          "createdAt": NSNumber(value: info.startedAt)
        ]
        if let modelKey = info.modelKey { entry["modelKey"] = modelKey }
        if let metadataJson = info.metadataJson { entry["metadataJson"] = metadataJson }
        if info.status == "failed", closedWithApp.contains(info.downloadId) { entry["reasonCode"] = "app_closed" }
        return entry
      }
      resolve(result)
    } }
  }

  @objc func getDownloadProgress(_ downloadId: String,
                                 resolver resolve: @escaping RCTPromiseResolveBlock,
                                 rejecter reject: @escaping RCTPromiseRejectBlock) {
    let id = downloadId
    queue.sync {
      guard let info = downloads[id] else {
        NSLog("[DownloadManager] getDownloadProgress: #%@ NOT FOUND", id)
        reject("NOT_FOUND", "Download \(id) not found", nil)
        return
      }
      NSLog("[DownloadManager] getDownloadProgress #%@: %@ %lld/%lld",
            id, info.status, info.bytesDownloaded, info.totalBytes)
      resolve([
        "downloadId": info.downloadId,
        "fileName": info.fileName,
        "modelId": info.modelId,
        "status": info.status,
        "bytesDownloaded": NSNumber(value: info.bytesDownloaded),
        "totalBytes": NSNumber(value: info.totalBytes)
      ] as [String: Any])
    }
  }

  @objc func moveCompletedDownload(_ downloadId: String,
                                   targetPath: String,
                                   resolver resolve: @escaping RCTPromiseResolveBlock,
                                   rejecter reject: @escaping RCTPromiseRejectBlock) {
    let id = downloadId
    NSLog("[DownloadManager] moveCompletedDownload #%@ -> %@", id, targetPath)

    // Read download info with a short sync read, then do heavy I/O async
    // so the RN bridge thread is not blocked during large file moves.
    var snapshotInfo: DownloadInfo?
    queue.sync { snapshotInfo = downloads[id] }

    guard let info = snapshotInfo else {
      NSLog("[DownloadManager] moveCompletedDownload: #%@ NOT FOUND", id)
      reject("NOT_FOUND", "Download \(id) not found or not completed", nil)
      return
    }

    if info.isMultiFile {
      NSLog("[DownloadManager] Multi-file download already at: %@", info.multiFileDestDir ?? "nil")
      let destDir = info.multiFileDestDir ?? targetPath
      DownloadManagerModule.excludeFromBackup(at: URL(fileURLWithPath: destDir))
      // Multi-file: no heavy I/O — just cleanup state and resolve immediately
      queue.async(flags: .barrier) {
        self.downloads.removeValue(forKey: id)
        self.persistStateLocked()
      }
      resolve(destDir)
      return
    }

    guard let localUri = info.localUri else {
      NSLog("[DownloadManager] moveCompletedDownload: #%@ localUri is nil (not completed yet)", id)
      reject("NOT_COMPLETED", "Download \(id) not completed yet", nil)
      return
    }

    // Perform heavy file I/O on a background queue so the JS thread stays free
    DispatchQueue.global(qos: .userInitiated).async {
      NSLog("[DownloadManager] Moving from %@ to %@ (background)", localUri, targetPath)

      let fileManager = FileManager.default
      let sourceURL = URL(fileURLWithPath: localUri)
      let targetURL = URL(fileURLWithPath: targetPath)
      let parentDir = targetURL.deletingLastPathComponent()
      try? fileManager.createDirectory(at: parentDir, withIntermediateDirectories: true)
      try? fileManager.removeItem(at: targetURL)

      do {
        do {
          try fileManager.moveItem(at: sourceURL, to: targetURL)
          NSLog("[DownloadManager] File moved successfully")
        } catch {
          NSLog("[DownloadManager] moveItem failed: %@, trying copyItem", error.localizedDescription)
          try fileManager.copyItem(at: sourceURL, to: targetURL)
          try? fileManager.removeItem(at: sourceURL)
          NSLog("[DownloadManager] File copied successfully")
        }
        DownloadManagerModule.excludeFromBackup(at: targetURL)
        self.queue.async(flags: .barrier) {
          self.downloads.removeValue(forKey: id)
          self.persistStateLocked()
          resolve(targetPath)
        }
      } catch {
        NSLog("[DownloadManager] copyItem also failed: %@", error.localizedDescription)
        reject("MOVE_FAILED", "Failed to move file: \(error.localizedDescription)", error)
      }
    }
  }

  @objc func excludePathFromBackup(
    _ path: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    guard DownloadManagerModule.isPathWithinAppSandbox(path) else {
      NSLog("[DownloadManager] excludePathFromBackup: path outside sandbox: %@", path)
      reject("INVALID_PATH", "Path is outside the app sandbox", nil)
      return
    }
    guard FileManager.default.fileExists(atPath: path) else {
      resolve(false)
      return
    }
    let result = DownloadManagerModule.excludeFromBackup(at: URL(fileURLWithPath: path))
    resolve(result)
  }

  @objc func startProgressPolling() {
    NSLog("[DownloadManager] startProgressPolling called (hasListeners=%d)", hasListeners ? 1 : 0)
    DispatchQueue.main.async {
      guard self.pollingTimer == nil else {
        NSLog("[DownloadManager] Polling timer already running, skipping")
        return
      }
      self.pollingTimer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in
        self?.pollProgress()
      }
      NSLog("[DownloadManager] Polling timer STARTED (1.5s interval)")
    }
  }

  @objc func stopProgressPolling() {
    NSLog("[DownloadManager] stopProgressPolling called")
    DispatchQueue.main.async {
      self.pollingTimer?.invalidate()
      self.pollingTimer = nil
      NSLog("[DownloadManager] Polling timer STOPPED")
    }
  }

  @objc override func addListener(_ eventName: String) {
    NSLog("[DownloadManager] addListener('%@') called — calling super", eventName)
    super.addListener(eventName)
    NSLog("[DownloadManager] addListener('%@') done — hasListeners should now be true", eventName)
  }

  @objc override func removeListeners(_ count: Double) {
    NSLog("[DownloadManager] removeListeners(%d) called — calling super", count)
    super.removeListeners(count)
  }

  // MARK: - Progress Polling

  func pollProgress() {
    guard hasListeners else { return }
    queue.async(flags: .barrier) { [weak self] in
      guard let self = self else { return }
      let activeDownloads = self.downloads.filter { $0.value.status == "running" || $0.value.status == "pending" || $0.value.status == "paused" }
      var events: [[String: Any]] = []
      for (_, var info) in activeDownloads {
        if info.isMultiFile {
          var aggregateBytes: Int64 = 0
          var aggregateTotal: Int64 = 0
          for (taskId, var fileTask) in info.fileTasks {
            // A task that has received nothing yet (a resume waiting for the network) keeps the
            // count it had, so the bar does not drop to 0% while the phone is offline.
            if let task = fileTask.task, task.countOfBytesReceived > 0 || fileTask.bytesDownloaded == 0 {
              fileTask.bytesDownloaded = task.countOfBytesReceived
              if task.countOfBytesExpectedToReceive > 0 {
                fileTask.totalBytes = task.countOfBytesExpectedToReceive
              }
              info.fileTasks[taskId] = fileTask
            }
            aggregateBytes += fileTask.bytesDownloaded
            aggregateTotal += fileTask.totalBytes
          }
          info.bytesDownloaded = aggregateBytes
          if info.totalBytes <= 0 { info.totalBytes = aggregateTotal }
        } else if let task = info.task {
          if task.countOfBytesReceived > 0 { info.bytesDownloaded = task.countOfBytesReceived }
          if task.countOfBytesExpectedToReceive > 0 {
            info.totalBytes = task.countOfBytesExpectedToReceive
          }
          info.status = self.statusString(from: task.state)
        }
        self.downloads[info.downloadId] = info
        events.append([
          "downloadId": info.downloadId,
          "fileName": info.fileName,
          "modelId": info.modelId,
          "bytesDownloaded": NSNumber(value: info.bytesDownloaded),
          "totalBytes": NSNumber(value: info.totalBytes),
          "status": DownloadManagerModule.shownStatus(info.status, waiting: self.isWaitingForNetwork(info))
        ] as [String: Any])
      }
      if !events.isEmpty {
        DispatchQueue.main.async { [weak self] in
          for event in events {
            self?.sendEvent(withName: "DownloadProgress", body: event)
          }
        }
      }
    }
  }
}

// MARK: - Waiting for the network

extension DownloadManagerModule {
  /// The session waits for a connection without an error or a timeout, which looked like a download
  /// stuck at 0%. A running download that iOS holds back is shown as waiting, as on Android.
  static func shownStatus(_ status: String, waiting: Bool) -> String {
    ["running", "pending"].contains(status) && waiting ? "waiting_for_network" : status
  }

  /// Call on `queue`.
  func isWaitingForNetwork(_ info: DownloadInfo) -> Bool {
    let keys = info.isMultiFile ? Array(info.fileTasks.keys) : [info.taskIdentifier].compactMap { $0 }
    return offlineRetries[info.downloadId] != nil || keys.contains { waitingTaskKeys.contains($0) }
  }

  func handleWaitingForConnectivity(taskId: Int) {
    NSLog("[DownloadManager] task#%d is waiting for a connection", taskId)
    queue.async(flags: .barrier) { self.waitingTaskKeys.insert(taskId) }
  }
}

// MARK: - URLSession Delegate Callbacks

extension DownloadManagerModule {

  fileprivate func handleProgress(taskId: Int,
                                  bytesWritten: Int64,
                                  totalBytesWritten: Int64,
                                  totalBytesExpected: Int64) {
    queue.async(flags: .barrier) {
      self.waitingTaskKeys.remove(taskId)
      if let id = self.taskToDownloadId[taskId] { self.offlineRetries[id] = nil }
      guard let downloadId = self.taskToDownloadId[taskId],
            var info = self.downloads[downloadId] else {
        NSLog("[DownloadManager] handleProgress: task#%d NOT FOUND in taskToDownloadId (map has %d entries)",
              taskId, self.taskToDownloadId.count)
        return
      }

      if info.isMultiFile {
        if var fileTask = info.fileTasks[taskId] {
          fileTask.bytesDownloaded = totalBytesWritten
          if totalBytesExpected > 0 { fileTask.totalBytes = totalBytesExpected }
          info.fileTasks[taskId] = fileTask
        }
        var totalDown: Int64 = 0
        for (_, fileTask) in info.fileTasks { totalDown += fileTask.bytesDownloaded }
        info.bytesDownloaded = totalDown
        // A late progress callback after a pause must not undo it (Resume would then refuse the download).
        if info.status != "paused" { info.status = "running" }
        if totalBytesWritten % (5 * 1024 * 1024) < bytesWritten || totalBytesWritten == bytesWritten {
          NSLog("[DownloadManager] Multi-file progress: download#%@ task#%d: %lld/%lld (aggregate: %lld/%lld)",
                downloadId, taskId, totalBytesWritten, totalBytesExpected, info.bytesDownloaded, info.totalBytes)
        }
      } else {
        info.bytesDownloaded = totalBytesWritten
        if totalBytesExpected > 0 { info.totalBytes = totalBytesExpected }
        info.status = "running"
        info.taskIdentifier = taskId
        if totalBytesWritten % (5 * 1024 * 1024) < bytesWritten || totalBytesWritten == bytesWritten {
          NSLog("[DownloadManager] Progress: download#%@ task#%d: %lld/%lld",
                downloadId, taskId, totalBytesWritten, totalBytesExpected)
        }
      }

      self.downloads[downloadId] = info
    }
  }

  func handleCompletion(taskId: Int, location: URL, task: URLSessionDownloadTask? = nil) {
    NSLog("[DownloadManager] handleCompletion: task#%d, location=%@", taskId, location.path)
    queue.async(flags: .barrier) {
      // After a relaunch the background session can finish a task before restoration has mapped it.
      // The task's own description names its download, so attach it here instead of dropping it.
      if self.taskToDownloadId[taskId] == nil, !self.retiredTaskKeys.contains(taskId),
         let task, let desc = self.decodeTaskDescription(task.taskDescription),
         let attached = self.reattach(task, key: taskId, desc: desc) {
        NSLog("[DownloadManager] handleCompletion: task#%d mapped from its description to #%@", taskId, desc.downloadId)
        self.downloads[desc.downloadId] = attached
        self.taskToDownloadId[taskId] = desc.downloadId
      }
      guard let downloadId = self.taskToDownloadId[taskId],
            let info = self.downloads[downloadId] else {
        NSLog("[DownloadManager] handleCompletion: task#%d NOT FOUND in taskToDownloadId", taskId)
        return
      }

      // URLSession also "finishes" a refused request: the file then holds the error page, or nothing.
      let expected = info.isMultiFile ? (info.fileTasks[taskId]?.totalBytes ?? 0) : info.totalBytes
      let received = ((try? FileManager.default.attributesOfItem(atPath: location.path))?[.size] as? NSNumber)?.int64Value ?? 0
      let http = task?.response as? HTTPURLResponse
      if let code = DownloadManagerModule.badResponseCode(status: http?.statusCode, received: received, expected: expected) {
        NSLog("[DownloadManager] Download #%@ (%@) got no file: HTTP %d, %lld of %lld bytes, from %@",
              downloadId, info.fileName, http?.statusCode ?? -1, received, expected, http?.url?.host ?? "?")
        try? FileManager.default.removeItem(at: location)
        self.handleError(taskId: taskId, error: DownloadManagerModule.badResponse(code, status: http?.statusCode, host: http?.url?.host))
        return
      }

      // The finished task must not be polled during the check: its state reads "completed".
      self.detachTask(downloadId: downloadId, oldKey: taskId)
      let encoded = http?.value(forHTTPHeaderField: "Content-Encoding") != nil
      self.verify(
        location, sha256: info.isMultiFile ? info.fileTasks[taskId]?.sha256 : info.sha256,
        // The size counts bytes on the wire, which a packed answer does not share with its file.
        sizes: encoded || DownloadManagerModule.skipsSizeCheck(info.metadataJson) ? [] : [expected, task?.countOfBytesExpectedToReceive ?? 0]
      ) { whole in self.finish(taskId: taskId, location: location, whole: whole) }
    }
  }

  /// Checks a file away from `queue` and the main thread (1-2 GB takes seconds), and answers on
  /// `queue` with a barrier. iOS is asked for the time, as the app may be in the background; if it is
  /// closed all the same, the next launch checks the file again (removeDamaged).
  private func verify(_ file: URL, sha256: String?, sizes: [Int64], then done: @escaping (Bool) -> Void) {
    let app = UIApplication.shared
    var assertion = UIBackgroundTaskIdentifier.invalid
    assertion = app.beginBackgroundTask(withName: "model-download-check") {
      app.endBackgroundTask(assertion)
      assertion = .invalid
    }
    DispatchQueue.global(qos: .utility).async {
      let whole = DownloadManagerModule.isWhole(file, sha256: sha256, sizes: sizes)
      self.queue.async(flags: .barrier) {
        done(whole)
        DispatchQueue.main.async {
          if assertion != .invalid { app.endBackgroundTask(assertion) }
        }
      }
    }
  }

  /// Saves a checked file, or fails its download when it is not the file asked for. Call on `queue` with a barrier.
  private func finish(taskId: Int, location: URL, whole: Bool) {
    let fileManager = FileManager.default
    guard let downloadId = self.taskToDownloadId[taskId], var info = self.downloads[downloadId] else {
      NSLog("[DownloadManager] task#%d was let go while its file was checked", taskId)
      try? fileManager.removeItem(at: location)
      return
    }
    guard whole else {
      NSLog("[DownloadManager] Download #%@ (%@) is not the expected file", downloadId, info.fileName)
      try? fileManager.removeItem(at: location)
      handleError(taskId: taskId, error: DownloadManagerModule.badResponse("file_corrupted", status: nil))
      return
    }
    NSLog("[DownloadManager] handleCompletion for download#%@ (%@), isMultiFile=%d, hasListeners=%d",
          downloadId, info.fileName, info.isMultiFile ? 1 : 0, self.hasListeners ? 1 : 0)

    if info.isMultiFile {
      self.handleMultiFileTaskCompletion(
        taskId: taskId, location: location, downloadId: downloadId,
        info: &info, fileManager: fileManager
      )
    } else {
      self.handleSingleFileCompletion(
        taskId: taskId, location: location, downloadId: downloadId,
        info: &info, fileManager: fileManager
      )
    }
  }

  private func handleMultiFileTaskCompletion(taskId: Int,
                                             location: URL,
                                             downloadId: String,
                                             info: inout DownloadInfo,
                                             fileManager: FileManager) {
    guard var fileTask = info.fileTasks[taskId] else {
      NSLog("[DownloadManager] handleCompletion: task#%d NOT FOUND in fileTasks", taskId)
      return
    }
    let destPath = "\(fileTask.destinationDir)/\(fileTask.relativePath)"
    let destURL = URL(fileURLWithPath: destPath)

    NSLog("[DownloadManager] Moving file task#%d: %@ -> %@", taskId, location.path, destPath)

    let parentDir = destURL.deletingLastPathComponent()
    try? fileManager.createDirectory(at: parentDir, withIntermediateDirectories: true)
    try? fileManager.removeItem(at: destURL)

    do {
      try fileManager.moveItem(at: location, to: destURL)
      NSLog("[DownloadManager] File moved: %@", fileTask.relativePath)
    } catch {
      NSLog("[DownloadManager] moveItem failed for %@: %@, trying copy",
            fileTask.relativePath, error.localizedDescription)
      do {
        try fileManager.copyItem(at: location, to: destURL)
        NSLog("[DownloadManager] File copied: %@", fileTask.relativePath)
      } catch {
        NSLog("[DownloadManager] Failed to save file %@: %@",
              fileTask.relativePath, error.localizedDescription)
      }
    }

    fileTask.completed = true
    info.fileTasks[taskId] = fileTask
    taskToDownloadId.removeValue(forKey: taskId)

    let completedCount = info.fileTasks.values.filter { $0.completed }.count
    NSLog("[DownloadManager] Multi-file progress: %d/%d files completed for download#%@",
          completedCount, info.fileTasks.count, downloadId)

    let allDone = info.fileTasks.values.allSatisfy { $0.completed }
    if allDone {
      NSLog("[DownloadManager] ALL files complete for download#%@!", downloadId)
      if let destDir = info.multiFileDestDir {
        DownloadManagerModule.excludeFromBackup(at: URL(fileURLWithPath: destDir))
      }
      info.status = "completed"
      info.bytesDownloaded = info.totalBytes
      info.localUri = info.multiFileDestDir
      downloads[downloadId] = info
      persistStateLocked()

      if hasListeners {
        NSLog("[DownloadManager] SENDING DownloadComplete event for #%@", downloadId)
        sendEvent(withName: "DownloadComplete", body: [
          "downloadId": info.downloadId,
          "fileName": info.fileName,
          "modelId": info.modelId,
          "bytesDownloaded": NSNumber(value: info.bytesDownloaded),
          "totalBytes": NSNumber(value: info.totalBytes),
          "status": "completed",
          "localUri": info.multiFileDestDir ?? ""
        ] as [String: Any])
      } else {
        NSLog("[DownloadManager] Download#%@ completed but hasListeners=false, NOT sending event!", downloadId)
      }
    } else {
      downloads[downloadId] = info
      persistStateLocked()
    }
  }

  private func handleSingleFileCompletion(taskId: Int,
                                          location: URL,
                                          downloadId: String,
                                          info: inout DownloadInfo,
                                          fileManager: FileManager) {
    // Stage the completed file in a DURABLE dir (not NSTemporaryDirectory, which iOS purges across
    // relaunch / under memory pressure) so a finalize that runs after a relaunch can still find it.
    let stagingDir = DownloadManagerModule.completedStagingDirectory()
    let destPath = "\(stagingDir)/\(DownloadManagerModule.savedName(downloadId, info.fileName))"
    let destURL = URL(fileURLWithPath: destPath)
    try? fileManager.removeItem(at: destURL)

    NSLog("[DownloadManager] Moving single file: %@ -> %@", location.path, destPath)

    do {
      try fileManager.moveItem(at: location, to: destURL)
      NSLog("[DownloadManager] Single file saved to: %@", destPath)
      // Exclude the staged file itself from backup (per-file flag; the dir flag is not inherited by
      // files created later). These are large model artifacts we never want in an iCloud backup.
      DownloadManagerModule.excludeFromBackup(at: destURL)
      info.localUri = destPath
      info.status = "completed"
      info.bytesDownloaded = info.totalBytes
      info.taskIdentifier = nil
      taskToDownloadId.removeValue(forKey: taskId)
      downloads[downloadId] = info
      persistStateLocked()

      if hasListeners {
      NSLog("[DownloadManager] SENDING DownloadComplete event for #%@ (single file)", downloadId)
        sendEvent(withName: "DownloadComplete", body: [
          "downloadId": info.downloadId,
          "fileName": info.fileName,
          "modelId": info.modelId,
          "bytesDownloaded": NSNumber(value: info.bytesDownloaded),
          "totalBytes": NSNumber(value: info.totalBytes),
          "status": "completed",
          "localUri": destPath
        ] as [String: Any])
      } else {
        NSLog("[DownloadManager] Download#%@ completed but hasListeners=false, NOT sending event!", downloadId)
      }
    } catch {
      NSLog("[DownloadManager] Failed to move single file: %@", error.localizedDescription)
      info.status = "failed"
      taskToDownloadId.removeValue(forKey: taskId)
      downloads[downloadId] = info
      persistStateLocked()
      if hasListeners {
        sendEvent(withName: "DownloadError", body: [
          "downloadId": info.downloadId,
          "fileName": info.fileName,
          "modelId": info.modelId,
          "bytesDownloaded": NSNumber(value: info.bytesDownloaded),
          "totalBytes": NSNumber(value: info.totalBytes),
          "status": "failed",
          "reason": "Failed to save download: \(error.localizedDescription)",
          // A code of its own: without one this counted as a generic "error". The temporary file is
          // gone, so this is not finalize_failed (whose bytes stay on disk for Retry to save).
          "reasonCode": DownloadManagerModule.saveFailureCode(for: error)
        ] as [String: Any])
      }
    }
  }

  /// The reason a download stopped, in the codes Android sends (src/utils/downloadErrors.ts).
  /// Moving a finished file into place failed: a full disk, or another save error.
  static func saveFailureCode(for error: Error) -> String {
    let code = reasonCode(for: error)
    return code == "disk_full" ? code : "save_failed"
  }

  /// Whether a finished file is the file asked for, by the rule Android uses (WorkerDownload.isWhole):
  /// a known SHA-256 decides, also when the size is right; without one the size does, within 0.1% of
  /// any size known for it. A file that cannot be read here is left for the save to report.
  static func isWhole(_ file: URL, sha256: String?, sizes: [Int64]) -> Bool {
    if let sha256, !sha256.isEmpty {
      guard let actual = try? StreamingFileHasher.sha256Hex(at: file) else { return true }
      return actual.caseInsensitiveCompare(sha256) == .orderedSame
    }
    let known = sizes.filter { $0 > 0 }
    guard !known.isEmpty,
          let size = (try? FileManager.default.attributesOfItem(atPath: file.path)[.size] as? NSNumber)?.int64Value else { return true }
    return known.contains { abs(Double(size - $0)) / Double($0) <= 0.001 }
  }

  /// Curated entries opt out of the size: their links are pinned to a commit.
  static func skipsSizeCheck(_ metadataJson: String?) -> Bool {
    guard let data = metadataJson?.data(using: .utf8),
          let metadata = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return false }
    return metadata["skipSizeValidation"] as? Bool ?? false
  }

  private static let badResponseDomain = "OffgridDownloadResponse"
  private static let badResponseCodeKey = "reasonCode"

  /// Why a finished transfer is not the file asked for, in the codes Android sends; nil when it is.
  static func badResponseCode(status: Int?, received: Int64, expected: Int64) -> String? {
    if let status, !(200..<300).contains(status) {
      if status >= 500 || status == 408 { return "server_unavailable" }
      return [401, 403, 404, 416, 429].contains(status) ? "http_\(status)" : "client_error"
    }
    return received == 0 && expected > 0 ? "empty_response" : nil
  }

  static func badResponse(_ code: String, status: Int?, host: String? = nil) -> NSError {
    if code == "file_corrupted" {
      return NSError(domain: badResponseDomain, code: 0,
                     userInfo: [NSLocalizedDescriptionKey: "The downloaded file is not the expected one", badResponseCodeKey: code])
    }
    let text = "\(code == "empty_response" ? "An empty file arrived" : "The server refused the file"), HTTP \(status ?? 0) from \(host ?? "?")"
    return NSError(domain: badResponseDomain, code: status ?? 0,
                   userInfo: [NSLocalizedDescriptionKey: text, badResponseCodeKey: code])
  }

  static func reasonCode(for error: Error?) -> String {
    guard let error = error as NSError? else { return "unknown_error" }
    if error.domain == badResponseDomain { return error.userInfo[badResponseCodeKey] as? String ?? "unknown_error" }
    if error.domain == NSURLErrorDomain {
      switch error.code {
      // The phone can say it is online with no internet behind it (a VPN left on): an address that is not
      // found is the phone being offline too, as on Android (PhoneNetwork.kt) and the computer.
      case NSURLErrorNetworkConnectionLost, NSURLErrorNotConnectedToInternet,
           NSURLErrorDataNotAllowed, NSURLErrorInternationalRoamingOff,
           NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed:
        return "network_lost"
      case NSURLErrorTimedOut:
        return "network_timeout"
      case NSURLErrorCannotConnectToHost, NSURLErrorBadServerResponse:
        return "server_unavailable"
      case NSURLErrorCancelled:
        return error.userInfo[NSURLErrorBackgroundTaskCancelledReasonKey] != nil ? "download_interrupted" : "user_cancelled"
      case NSURLErrorCannotWriteToFile, NSURLErrorCannotCreateFile:
        return "disk_full"
      default:
        return "unknown_error"
      }
    }
    if (error.domain == NSCocoaErrorDomain && error.code == NSFileWriteOutOfSpaceError)
      || (error.domain == NSPOSIXErrorDomain && error.code == Int(ENOSPC)) {
      return "disk_full"
    }
    return "unknown_error"
  }

  /// A stop worth trying again on its own: a dropped or slow connection, or the system ending a
  /// background transfer (the app was closed). Never a cancel by the person or a full disk.
  static func isTransient(_ code: String) -> Bool {
    code == "network_lost" || code == "network_timeout" || code == "server_unavailable"
      || code == "download_interrupted" || code == "empty_response" || code == "http_429"
  }

  func handleError(taskId: Int, error: Error?) {
    NSLog("[DownloadManager] handleError: task#%d, error=%@", taskId, error?.localizedDescription ?? "nil")
    queue.async(flags: .barrier) {
      guard let downloadId = self.taskToDownloadId[taskId],
            var info = self.downloads[downloadId] else {
        NSLog("[DownloadManager] handleError: task#%d NOT FOUND in taskToDownloadId", taskId)
        return
      }
      let code = DownloadManagerModule.reasonCode(for: error)

      // A dropped connection retries by itself from the bytes already here, with a growing wait: while
      // offline with no limit, and up to five times for a server that was reached, before the person is
      // asked to tap retry.
      let offline = code == "network_lost"
      let attempts = (offline ? self.offlineRetries[downloadId] : self.autoRetries[downloadId]) ?? 0
      if DownloadManagerModule.isTransient(code), offline || attempts < DownloadManagerModule.maxAutoRetries,
         let old = info.isMultiFile ? info.fileTasks[taskId]?.task : info.task,
         let url = old.originalRequest?.url ?? old.currentRequest?.url {
        if offline {
          self.offlineRetries[downloadId] = attempts + 1
        } else {
          self.offlineRetries[downloadId] = nil
          self.autoRetries[downloadId] = attempts + 1
        }
        self.taskToDownloadId.removeValue(forKey: taskId)
        self.retiredTaskKeys.insert(taskId)
        // While it waits, the finished task must not be polled: its state would read "completed".
        if !info.isMultiFile { info.task = nil }
        // A pause the person made stays: the retry then waits suspended for Resume (continueDownload).
        if info.status != "paused" { info.status = "pending" }
        self.downloads[downloadId] = info
        self.persistStateLocked()
        let resumeData = (error as NSError?)?.userInfo[NSURLSessionDownloadTaskResumeData] as? Data
        let delay = min(30.0, pow(2.0, Double(attempts + 1)))
        NSLog("[DownloadManager] Download #%@ stopped (%@); retry %d in %.0fs %@ resume data",
              downloadId, code, attempts + 1, delay, resumeData == nil ? "without" : "with")
        DispatchQueue.global().asyncAfter(deadline: .now() + delay) {
          self.continueDownload(downloadId, from: old, oldKey: taskId, url: url, resumeData: resumeData, in: self.currentSession)
        }
        return
      }

      NSLog("[DownloadManager] Download#%@ (%@) FAILED: %@",
            downloadId, info.fileName, error?.localizedDescription ?? "Unknown")

      if info.isMultiFile {
        NSLog("[DownloadManager] Cancelling all remaining tasks for multi-file download#%@", downloadId)
        for (_, fileTask) in info.fileTasks where !fileTask.completed {
          fileTask.task?.cancel()
          self.releaseTaskKey(fileTask.taskIdentifier, of: downloadId)
        }
      } else {
        self.taskToDownloadId.removeValue(forKey: taskId)
      }

      info.status = "failed"
      self.downloads[downloadId] = info
      self.persistStateLocked()

      if self.hasListeners {
        NSLog("[DownloadManager] SENDING DownloadError event for #%@", downloadId)
        self.sendEvent(withName: "DownloadError", body: [
          "downloadId": info.downloadId,
          "fileName": info.fileName,
          "modelId": info.modelId,
          "bytesDownloaded": NSNumber(value: info.bytesDownloaded),
          "totalBytes": NSNumber(value: info.totalBytes),
          "status": "failed",
          "reason": error?.localizedDescription ?? "Unknown error",
          "reasonCode": code
        ] as [String: Any])
      } else {
        NSLog("[DownloadManager] Download#%@ errored but hasListeners=false, NOT sending event!", downloadId)
      }
    }
  }
}

// MARK: - URLSession Delegate

class DownloadSessionDelegate: NSObject, URLSessionDownloadDelegate {
  weak var module: DownloadManagerModule?

  init(module: DownloadManagerModule) {
    self.module = module
    super.init()
    NSLog("[DownloadManager] DownloadSessionDelegate created")
  }

  func urlSession(_ session: URLSession,
                  downloadTask: URLSessionDownloadTask,
                  didWriteData bytesWritten: Int64,
                  totalBytesWritten: Int64,
                  totalBytesExpectedToWrite: Int64) {
    guard let module else { return }
    module.handleProgress(
      taskId: module.taskKey(downloadTask, in: session),
      bytesWritten: bytesWritten,
      totalBytesWritten: totalBytesWritten,
      totalBytesExpected: totalBytesExpectedToWrite
    )
  }

  func urlSession(_ session: URLSession,
                  downloadTask: URLSessionDownloadTask,
                  didFinishDownloadingTo location: URL) {
    let key = module?.taskKey(downloadTask, in: session) ?? downloadTask.taskIdentifier
    NSLog("[DownloadManager] Delegate: didFinishDownloadingTo for task#%d at %@",
          downloadTask.taskIdentifier, location.path)

    // CRITICAL: The file at `location` is deleted by URLSession as soon as this method returns.
    // We must copy it to a safe location SYNCHRONOUSLY before returning. That location must be
    // DURABLE (not NSTemporaryDirectory) — if the app is killed between here and handleCompletion,
    // a temp copy would be reaped and the completed bytes lost. See completedStagingDirectory().
    let fileManager = FileManager.default
    let stagingDir = DownloadManagerModule.completedStagingDirectory()
    let downloadId = module?.decodeTaskDescription(downloadTask.taskDescription)?.downloadId
    let safeTmp = "\(stagingDir)/\(DownloadManagerModule.stagedName(for: downloadId))"
    let safeURL = URL(fileURLWithPath: safeTmp)

    do {
      try fileManager.copyItem(at: location, to: safeURL)
      NSLog("[DownloadManager] Delegate: copied temp file to safe location: %@", safeTmp)
      module?.handleCompletion(taskId: key, location: safeURL, task: downloadTask)
    } catch {
      NSLog("[DownloadManager] Delegate: FAILED to copy temp file: %@", error.localizedDescription)
      module?.handleError(taskId: key, error: error)
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    if let error = error {
      NSLog("[DownloadManager] Delegate: didCompleteWithError for task#%d: %@",
            task.taskIdentifier, error.localizedDescription)
      module?.handleError(taskId: module?.taskKey(task, in: session) ?? task.taskIdentifier, error: error)
    } else {
      NSLog("[DownloadManager] Delegate: didCompleteWithError for task#%d: NO error (success)",
            task.taskIdentifier)
    }
  }

  func urlSession(_ session: URLSession, taskIsWaitingForConnectivity task: URLSessionTask) {
    guard let module else { return }
    module.handleWaitingForConnectivity(taskId: module.taskKey(task, in: session))
  }

  /// iOS woke the app for background download events and they are all delivered: tell it so.
  func urlSessionDidFinishEvents(forBackgroundURLSession _: URLSession) {
    DispatchQueue.main.async {
      DownloadManagerModule.backgroundEventsCompletionHandler?()
      DownloadManagerModule.backgroundEventsCompletionHandler = nil
    }
  }
}
