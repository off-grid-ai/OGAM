import CryptoKit
import Foundation

/// One piece of a shared recording: fetched, opened with its key and put in its place in the file.
///
/// How a recording is cut up and what each piece is authenticated against is decided once, in the
/// shared sync package, and passed down. JavaScript has no AES of its own here, and four megabytes a
/// time over the bridge would cost more than the download.
struct SealedPiece {
  let url: URL
  /// The piece's bytes in the sealed object, `end` not included.
  let start: Int
  let end: Int
  /// The sealed object is this one piece, so storage may answer 200 with all of it.
  let whole: Bool
  let key: Data
  let aad: Data
  let file: URL
  /// Where the opened bytes go.
  let offset: Int

  init?(_ piece: NSDictionary) {
    guard
      let url = (piece["url"] as? String).flatMap(URL.init(string:)),
      let start = piece["start"] as? Int, let end = piece["end"] as? Int, end > start,
      let key = (piece["key"] as? String).flatMap({ Data(base64Encoded: $0) }),
      let aad = (piece["aad"] as? String)?.data(using: .ascii),
      let path = piece["path"] as? String,
      let offset = piece["offset"] as? Int
    else { return nil }
    self.url = url
    self.start = start
    self.end = end
    whole = piece["whole"] as? Bool ?? false
    self.key = key
    self.aad = aad
    file = URL(fileURLWithPath: path)
    self.offset = offset
  }

  var request: URLRequest {
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 30)
    request.setValue("bytes=\(start)-\(end - 1)", forHTTPHeaderField: "Range")
    // Asked for as it lies in storage: a transparent gzip would drop the range.
    request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
    return request
  }

  /// What storage's answer comes to: "ok", "offline", "refused" or "malformed". Throws only when the
  /// disk refuses the write.
  func finish(status: Int, sealed: Data?) throws -> String {
    guard status != 0 else { return "offline" }
    guard status == 206 || (whole && (200..<300).contains(status)) else { return "refused" }
    guard let sealed, sealed.count == end - start else { return "offline" }
    guard
      let box = try? AES.GCM.SealedBox(combined: sealed),
      let plain = try? AES.GCM.open(box, using: SymmetricKey(data: key), authenticating: aad)
    else { return "malformed" }
    try write(plain)
    return "ok"
  }

  private func write(_ plain: Data) throws {
    var folder = file.deletingLastPathComponent()
    if !FileManager.default.fileExists(atPath: folder.path) {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      // Someone else's recording, and up to two gigabytes of it: not for the person's iCloud backup.
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try? folder.setResourceValues(values)
    }
    if !FileManager.default.fileExists(atPath: file.path) {
      try Data().write(to: file)
    }
    let handle = try FileHandle(forWritingTo: file)
    defer { try? handle.close() }
    // Whatever an earlier try left from here on goes: the file's size is how far it came.
    try handle.truncate(atOffset: UInt64(offset))
    try handle.seek(toOffset: UInt64(offset))
    try handle.write(contentsOf: plain)
  }

  static func isDiskFull(_ error: Error) -> Bool {
    var next: NSError? = error as NSError
    while let at = next {
      if at.domain == NSPOSIXErrorDomain, at.code == Int(ENOSPC) { return true }
      if at.domain == NSCocoaErrorDomain, at.code == NSFileWriteOutOfSpaceError { return true }
      next = at.userInfo[NSUnderlyingErrorKey] as? NSError
    }
    return false
  }
}

/// Takes in the pieces of a shared recording away from the JavaScript thread.
@objc(SealedMediaModule)
final class SealedMediaModule: NSObject {
  // Ephemeral: the pieces and their address leave no trace in a cache.
  private let session = URLSession(configuration: .ephemeral)

  @objc
  static func requiresMainQueueSetup() -> Bool { false }

  /// Resolves { state, status }. Rejects when the disk refuses the write, with ENOSPC when it is full.
  @objc
  func takePiece(
    _ piece: NSDictionary,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let piece = SealedPiece(piece) else {
      resolve(["state": "malformed", "status": 0])
      return
    }
    session.dataTask(with: piece.request) { data, response, error in
      let status = error == nil ? (response as? HTTPURLResponse)?.statusCode ?? 0 : 0
      do {
        resolve(["state": try piece.finish(status: status, sealed: data), "status": status])
      } catch {
        // The code only: a description can hold a path.
        reject(SealedPiece.isDiskFull(error) ? "ENOSPC" : "sealed_media", "could not save the recording: \((error as NSError).code)", nil)
      }
    }.resume()
  }

  @objc
  func invalidate() {
    session.invalidateAndCancel()
  }
}
