import XCTest

@testable import ogai_react_native

final class LiteRTCacheTests: XCTestCase {

  private var caches: URL!
  private var cache: LiteRTCache!

  override func setUpWithError() throws {
    caches = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    cache = try XCTUnwrap(LiteRTCache(modelPath: "/models/gemma.litertlm", caches: caches))
  }

  override func tearDown() {
    try? FileManager.default.removeItem(at: caches)
  }

  private func save(_ name: String, bytes: Int) throws {
    try Data(count: bytes).write(to: cache.directory.appendingPathComponent(name))
  }

  private func names() throws -> Set<String> {
    Set(try FileManager.default.contentsOfDirectory(atPath: cache.directory.path))
  }

  func testFilesNoFinishedLoadVouchedForAreRemoved() throws {
    try save("gemma.litertlm_1_2_mldrift_weight_cache.bin", bytes: 10)
    try save("gemma.litertlm.vision_encoder_1_2_mldrift_weight_cache.bin", bytes: 10)
    try save("other.litertlm_1_2_mldrift_weight_cache.bin", bytes: 10)

    cache.dropUnproven()

    XCTAssertEqual(try names(), ["other.litertlm_1_2_mldrift_weight_cache.bin"], "Another model's files are not ours to judge")
  }

  func testProvenFilesAreKeptForTheNextLoad() throws {
    try save("gemma.litertlm_1_2_mldrift_weight_cache.bin", bytes: 10)
    cache.prove()

    try XCTUnwrap(LiteRTCache(modelPath: "/moved/gemma.litertlm", caches: caches)).dropUnproven()

    XCTAssertTrue(try names().contains("gemma.litertlm_1_2_mldrift_weight_cache.bin"))
  }

  func testAFileThatChangedOrCameLaterIsRemoved() throws {
    try save("gemma.litertlm_1_2_mldrift_weight_cache.bin", bytes: 10)
    try save("gemma.litertlm_1_2_mldrift_program_cache.bin", bytes: 10)
    cache.prove()
    try save("gemma.litertlm_1_2_mldrift_weight_cache.bin", bytes: 4)
    try save("gemma.litertlm.vision_encoder_1_2_mldrift_weight_cache.bin", bytes: 10)

    cache.dropUnproven()

    XCTAssertEqual(try names(), ["gemma.litertlm_1_2_mldrift_program_cache.bin", "gemma.litertlm.proven"])
  }

  func testADeletedModelTakesItsOwnFilesAndNoOtherModels() throws {
    try save("gemma.litertlm_1_2_mldrift_weight_cache.bin", bytes: 10)
    try save("gemma.litertlm.vision_encoder_1_2_mldrift_weight_cache.bin", bytes: 10)
    cache.prove()
    let others: Set = ["gemma.litertlm_2.litertlm_1_2.xnnpack_cache", "gemma-big.litertlm_1_2.xnnpack_cache"]
    for name in others { try save(name, bytes: 10) }

    cache.forget()

    XCTAssertEqual(try names(), others)
  }

  func testFilesSavedFor16BitMathsAreDropped() throws {
    let old = caches.appendingPathComponent("litert", isDirectory: true)
    try FileManager.default.createDirectory(at: old, withIntermediateDirectories: true)

    _ = LiteRTCache(modelPath: "/models/gemma.litertlm", caches: caches)

    XCTAssertFalse(FileManager.default.fileExists(atPath: old.path))
    XCTAssertNotEqual(cache.directory.lastPathComponent, "litert")
  }

  // MARK: - Memory

  /// The app says an iPhone needs 2,048 MB and a tenth of the file at 4,096 tokens; the engine must agree.
  func testGemmaE4BLoadsWithItsWholeContextWhereTheAppSaysItFits() {
    XCTAssertEqual(LiteRTChat.contextThatFits(4096, freeMB: 2398, modelMB: 3490), 4096)
    XCTAssertGreaterThanOrEqual(LiteRTChat.contextThatFits(4096, freeMB: 1900, modelMB: 3490), 1024)
    XCTAssertLessThan(LiteRTChat.contextThatFits(4096, freeMB: 1000, modelMB: 3490), 1024)
  }

  // MARK: - Tools

  func testAToolCallThatArrivesAfterStopIsNotAnnounced() async {
    let announced = expectation(description: "announced")
    announced.isInverted = true
    let calls = LiteRTToolCalls { _ in announced.fulfill() }
    calls.cancelAll()
    let answer = await calls.run("calculator", argumentsJson: "{}")
    XCTAssertEqual(answer, "Error: Tool call cancelled")
    await fulfillment(of: [announced], timeout: 0.1)
  }

  func testTheNextReplyCanCallToolsAgain() async {
    let asked = expectation(description: "asked")
    var calls: LiteRTToolCalls!
    calls = LiteRTToolCalls { json in
      let call = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any]
      calls.answer(call?["id"] as? String ?? "", with: "4")
      asked.fulfill()
    }
    calls.cancelAll()
    calls.begin()
    let answer = await calls.run("calculator", argumentsJson: "{}")
    XCTAssertEqual(answer, "4")
    await fulfillment(of: [asked], timeout: 1)
  }
}
