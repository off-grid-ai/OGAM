import CommonCrypto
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

  /// Storage answered with the piece, not with something else.
  func accepts(_ status: Int) -> Bool { status == 206 || (whole && (200..<300).contains(status)) }

  /// What storage's answer comes to: "ok", "offline", "refused" or "malformed". Throws only when the
  /// disk refuses the write.
  func finish(status: Int, sealed: Data?) throws -> String {
    guard status != 0 else { return "offline" }
    guard accepts(status) else { return "refused" }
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

/// Fetches one piece and never holds more than its size: storage that ignores the range could answer with a
/// whole recording, up to two gigabytes of it.
final class PieceDownload: NSObject, URLSessionDataDelegate {
  private let piece: SealedPiece
  private let done: (_ status: Int, _ sealed: Data?) -> Void
  private var status = 0
  private var sealed = Data()
  /// Ended here because the answer is not the piece. Its status still says what storage did.
  private var turnedDown = false

  init(_ piece: SealedPiece, done: @escaping (_ status: Int, _ sealed: Data?) -> Void) {
    self.piece = piece
    self.done = done
  }

  func start(in session: URLSession) {
    let task = session.dataTask(with: piece.request)
    task.delegate = self
    task.resume()
  }

  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    status = (response as? HTTPURLResponse)?.statusCode ?? 0
    turnedDown = !piece.accepts(status) || response.expectedContentLength > Int64(piece.end - piece.start)
    completionHandler(turnedDown ? .cancel : .allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard !turnedDown else { return }
    if sealed.count + data.count > piece.end - piece.start {
      turnedDown = true
      dataTask.cancel()
    } else {
      sealed.append(data)
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    if turnedDown { done(status, nil) } else { done(error == nil ? status : 0, sealed) }
  }
}

/// scrypt (RFC 7914): the passphrase of a share, stretched to a key. iOS has none of its own, and in the
/// app's JavaScript it takes many seconds with the screen frozen. The names are the RFC's.
// swiftlint:disable identifier_name
enum PassphraseKey {
  static func stretch(_ passphrase: Data, salt: Data, n: Int, r: Int, p: Int, bytes: Int) -> Data? {
    guard n > 1, n & (n - 1) == 0, r > 0, p > 0, bytes > 0 else { return nil }
    let block = 128 * r
    guard var mixed = pbkdf2(passphrase, salt: salt, bytes: p * block) else { return nil }
    // Apple's processors are little-endian, as scrypt's words are.
    let words = 32 * r
    let table = UnsafeMutablePointer<UInt32>.allocate(capacity: words * n)
    let room = UnsafeMutablePointer<UInt32>.allocate(capacity: words * 2 + 16)
    defer {
      table.deallocate()
      room.deallocate()
    }
    for part in 0..<p {
      let range = part * block..<(part + 1) * block
      mixed.withUnsafeBytes { UnsafeMutableRawPointer(room).copyMemory(from: $0.baseAddress! + range.lowerBound, byteCount: block) }
      mix(room, table, words, n)
      mixed.replaceSubrange(range, with: Data(bytes: room, count: block))
    }
    return pbkdf2(passphrase, salt: mixed, bytes: bytes)
  }

  private static func pbkdf2(_ passphrase: Data, salt: Data, bytes: Int) -> Data? {
    var out = Data(count: bytes)
    let status = out.withUnsafeMutableBytes { out in
      passphrase.withUnsafeBytes { passphrase in
        salt.withUnsafeBytes { salt in
          CCKeyDerivationPBKDF(
            CCPBKDFAlgorithm(kCCPBKDF2),
            passphrase.bindMemory(to: CChar.self).baseAddress, passphrase.count,
            salt.bindMemory(to: UInt8.self).baseAddress, salt.count,
            CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256), 1,
            out.bindMemory(to: UInt8.self).baseAddress, out.count)
        }
      }
    }
    return status == kCCSuccess ? out : nil
  }

  /// `x` holds the block, then as much room again, then one salsa block.
  private static func mix(_ x: UnsafeMutablePointer<UInt32>, _ table: UnsafeMutablePointer<UInt32>, _ words: Int, _ n: Int) {
    for i in 0..<n {
      (table + i * words).update(from: x, count: words)
      mixBlock(x, words)
    }
    for _ in 0..<n {
      let from = table + Int(x[words - 16] & UInt32(n - 1)) * words
      for k in 0..<words { x[k] ^= from[k] }
      mixBlock(x, words)
    }
  }

  private static func mixBlock(_ b: UnsafeMutablePointer<UInt32>, _ words: Int) {
    let y = b + words
    let x = b + words * 2
    x.update(from: b + words - 16, count: 16)
    let blocks = words / 16
    for i in 0..<blocks {
      let from = b + i * 16
      for k in 0..<16 { x[k] ^= from[k] }
      salsa8(x)
      (y + (i / 2 + (i & 1) * (blocks / 2)) * 16).update(from: x, count: 16)
    }
    b.update(from: y, count: words)
  }

  private static func salsa8(_ b: UnsafeMutablePointer<UInt32>) {
    withUnsafeTemporaryAllocation(of: UInt32.self, capacity: 16) { room in
      let x = room.baseAddress!
      x.initialize(from: b, count: 16)
      for _ in 0..<4 {
        quarter(x, 0, 4, 8, 12); quarter(x, 5, 9, 13, 1); quarter(x, 10, 14, 2, 6); quarter(x, 15, 3, 7, 11)
        quarter(x, 0, 1, 2, 3); quarter(x, 5, 6, 7, 4); quarter(x, 10, 11, 8, 9); quarter(x, 15, 12, 13, 14)
      }
      for i in 0..<16 { b[i] &+= x[i] }
    }
  }

  @inline(__always)
  private static func quarter(_ x: UnsafeMutablePointer<UInt32>, _ a: Int, _ b: Int, _ c: Int, _ d: Int) {
    var sum = x[a] &+ x[d]
    x[b] ^= sum << 7 | sum >> 25
    sum = x[b] &+ x[a]
    x[c] ^= sum << 9 | sum >> 23
    sum = x[c] &+ x[b]
    x[d] ^= sum << 13 | sum >> 19
    sum = x[d] &+ x[c]
    x[a] ^= sum << 18 | sum >> 14
  }
}

// swiftlint:enable identifier_name

/// Opens what someone shared, away from the JavaScript thread: a recording's pieces, a passphrase's key.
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
    PieceDownload(piece) { status, sealed in
      do {
        resolve(["state": try piece.finish(status: status, sealed: sealed), "status": status])
      } catch {
        // The code only: a description can hold a path.
        reject(SealedPiece.isDiskFull(error) ? "ENOSPC" : "sealed_media", "could not save the recording: \((error as NSError).code)", nil)
      }
    }.start(in: session)
  }

  /// Resolves the passphrase's key (PassphraseKey). Everything goes in and out as base64.
  @objc
  func stretchPassphrase(
    _ ask: NSDictionary,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    DispatchQueue.global(qos: .userInitiated).async {
      guard
        let passphrase = (ask["passphrase"] as? String).flatMap({ Data(base64Encoded: $0) }),
        let salt = (ask["salt"] as? String).flatMap({ Data(base64Encoded: $0) }),
        // swiftlint:disable:next identifier_name
        let n = ask["n"] as? Int, let r = ask["r"] as? Int, let p = ask["p"] as? Int, let bytes = ask["bytes"] as? Int,
        let key = PassphraseKey.stretch(passphrase, salt: salt, n: n, r: r, p: p, bytes: bytes)
      else {
        reject("sealed_media", "could not stretch the passphrase", nil)
        return
      }
      resolve(key.base64EncodedString())
    }
  }

  @objc
  func invalidate() {
    session.invalidateAndCancel()
  }
}
