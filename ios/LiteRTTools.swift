import Foundation
import LiteRTLM

/// Tool calls the model made that the app has not answered yet. The engine waits for each answer.
final class LiteRTToolCalls: @unchecked Sendable {
  private static let timeout = Duration.seconds(30)
  private static let cancelledAnswer = "Error: Tool call cancelled"
  private let lock = NSLock()
  private var waiting: [String: CheckedContinuation<String, Never>] = [:]
  private var asked = 0
  private var cancelled = false
  private let announce: @Sendable (String) -> Void

  /// How many tool calls the model has made.
  var count: Int { lock.withLock { asked } }

  init(announce: @escaping @Sendable (String) -> Void) { self.announce = announce }

  /// A new reply starts: its calls are answered again.
  func begin() { lock.withLock { cancelled = false } }

  /// Tells the app about the call and waits for its result, for at most 30 seconds.
  func run(_ name: String, argumentsJson: String) async -> String {
    let id = UUID().uuidString
    let timer = Task {
      try await Task.sleep(for: Self.timeout)
      answer(id, with: "Error: Tool call timed out")
    }
    defer { timer.cancel() }
    return await withCheckedContinuation { continuation in
      let live = lock.withLock { () -> Bool in
        guard !cancelled else { return false }
        waiting[id] = continuation
        asked += 1
        return true
      }
      guard live else { return continuation.resume(returning: Self.cancelledAnswer) }
      let arguments = (try? JSONSerialization.jsonObject(with: Data(argumentsJson.utf8))) ?? [String: Any]()
      let call = (try? JSONSerialization.data(withJSONObject: ["id": id, "name": name, "arguments": arguments])) ?? Data()
      announce(String(decoding: call, as: UTF8.self))
    }
  }

  func answer(_ id: String, with result: String) {
    lock.withLock { waiting.removeValue(forKey: id) }?.resume(returning: result)
  }

  func cancelAll() {
    let all = lock.withLock { () -> [CheckedContinuation<String, Never>] in
      defer { waiting.removeAll() }
      cancelled = true
      return Array(waiting.values)
    }
    all.forEach { $0.resume(returning: Self.cancelledAnswer) }
  }
}

/// One of the app's tools, as the engine sees it: its schema, and a call answered by the app.
struct LiteRTTool: OpenApiTool {
  let name: String
  let schema: String
  let calls: LiteRTToolCalls

  func getToolDescriptionJsonString() -> String { schema }
  func execute(paramsJsonString: String) async throws -> String { await calls.run(name, argumentsJson: paramsJsonString) }

  /// The app sends OpenAI's shape, `{type, function: {name, description, parameters}}`; the engine wants the inner part.
  static func parse(_ json: String, calls: LiteRTToolCalls) -> [LiteRTTool] {
    let list = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [[String: Any]] ?? []
    return list.compactMap { entry in
      let function = entry["function"] as? [String: Any] ?? entry
      guard let name = function["name"] as? String,
            let data = try? JSONSerialization.data(withJSONObject: function.filter { ["name", "description", "parameters"].contains($0.key) })
      else { return nil }
      return LiteRTTool(name: name, schema: String(decoding: data, as: UTF8.self), calls: calls)
    }
  }
}
