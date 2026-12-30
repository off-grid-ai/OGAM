import CryptoKit
import XCTest

@testable import OffgridMobile

/// A shared recording's pieces, opened into a real file.
final class SealedPieceTests: XCTestCase {

  private let key = Data((0..<32).map { UInt8($0) })
  private let recording = Data((0..<2_500).map { UInt8(truncatingIfNeeded: $0 * 7) })
  private let chunk = 1_000
  private var folder: URL!
  private var file: URL!

  override func setUp() {
    folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    file = folder.appendingPathComponent("meetings/shared.part")
  }

  override func tearDown() {
    try? FileManager.default.removeItem(at: folder)
  }

  private func plain(_ index: Int) -> Data {
    Data(recording[(index * chunk)..<min((index + 1) * chunk, recording.count)])
  }

  private func sealed(_ index: Int) throws -> Data {
    let nonce = try AES.GCM.Nonce(data: Data(repeating: UInt8(index + 1), count: 12))
    let box = try AES.GCM.seal(
      plain(index), using: SymmetricKey(data: key), nonce: nonce, authenticating: Data("ogai-recording:\(index):3".utf8))
    return try XCTUnwrap(box.combined)
  }

  private func piece(_ index: Int, key: Data? = nil, aad: String? = nil, whole: Bool = false) throws -> SealedPiece {
    let start = index * (chunk + 28)
    return try XCTUnwrap(SealedPiece([
      "url": "https://storage.test/video",
      "start": start,
      "end": start + plain(index).count + 28,
      "whole": whole,
      "key": (key ?? self.key).base64EncodedString(),
      "aad": aad ?? "ogai-recording:\(index):3",
      "path": file.path,
      "offset": index * chunk,
    ]))
  }

  func testThePiecesMakeTheRecordingByteForByte() throws {
    for index in 0..<3 {
      XCTAssertEqual(try piece(index).finish(status: 206, sealed: try sealed(index)), "ok")
    }
    XCTAssertEqual(try piece(2).request.value(forHTTPHeaderField: "Range"), "bytes=2056-2583")
    XCTAssertEqual(try Data(contentsOf: file), recording)
    // Someone else's recording stays out of this person's iCloud backup.
    let kept = try file.deletingLastPathComponent().resourceValues(forKeys: [.isExcludedFromBackupKey])
    XCTAssertEqual(kept.isExcludedFromBackup, true)
  }

  func testADropMidPieceLeavesTheFileAsItWasAndTheNextTryCarriesOn() throws {
    XCTAssertEqual(try piece(0).finish(status: 206, sealed: try sealed(0)), "ok")
    XCTAssertEqual(try piece(1).finish(status: 206, sealed: try sealed(1).prefix(400)), "offline")
    XCTAssertEqual(try piece(1).finish(status: 0, sealed: nil), "offline")
    XCTAssertEqual(try Data(contentsOf: file).count, chunk)
    for index in 1..<3 {
      XCTAssertEqual(try piece(index).finish(status: 206, sealed: try sealed(index)), "ok")
    }
    XCTAssertEqual(try Data(contentsOf: file), recording)
  }

  func testStorageThatRefusesWritesNothing() throws {
    for status in [403, 404, 500, 200] {
      XCTAssertEqual(try piece(0).finish(status: status, sealed: try sealed(0)), "refused")
    }
    XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
    // One piece is the whole file: storage may answer 200 with all of it.
    XCTAssertEqual(try piece(0, whole: true).finish(status: 200, sealed: try sealed(0)), "ok")
  }

  func testAWrongKeyOrAPieceFromAnotherPlaceIsNotOpened() throws {
    XCTAssertEqual(try piece(0, key: Data(count: 32)).finish(status: 206, sealed: try sealed(0)), "malformed")
    XCTAssertEqual(try piece(0, aad: "ogai-recording:1:3").finish(status: 206, sealed: try sealed(0)), "malformed")
    XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
  }
}
