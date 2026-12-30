import CoreImage
import Foundation
import MLX
import MLXLLM
import MLXLMCommon
import MLXVLM
import Tokenizers

/// What LiteRTModule drives: a loaded model, the chat it holds and the reply being written.
protocol PhoneChat: Actor {
  nonisolated var toolCalls: LiteRTToolCalls { get }
  var backend: String { get }
  func load(path: String, gpu: Bool, vision: Bool, audio: Bool, maxTokens: Int) async throws -> LiteRTChat.Loaded
  func reset(system: String, temperature: Double, topK: Int, topP: Double, toolsJson: String, historyJson: String) async throws
  func useSideConversation(_ on: Bool) async -> Bool
  func send(text: String, images: [String], audio: [String]) async throws
  func stopAndWait() async
  func unload() async
}

extension LiteRTChat: PhoneChat {}

/// One MLX model (a folder of weights, settings and tokenizer), run by Apple's mlx-swift-lm.
actor MLXChat: PhoneChat {
  typealias Failure = LiteRTChat.Failure

  /// Kept free for iOS and the rest of the app.
  private static let headroomMB = 768
  /// What the engine holds beside its weights and context.
  private static let engineMB = 400
  private static let minTokens = 1024
  /// An upper bound on the memory one token of context takes.
  private static let mbPerToken = 0.15
  /// The app starts the system prompt with this when thinking is on (engines.ts wantsLeadingThinkToken).
  private static let thinkMark = "<|think|>\n"
  /// How long leaving the app may wait for the GPU. iOS ends an app that takes about five seconds.
  private static let leaveLimit = DispatchTimeInterval.seconds(4)

  nonisolated let toolCalls: LiteRTToolCalls
  let backend = "gpu"

  /// A conversation and what it was built from: a stopped reply starts a new one with the turns so far.
  private struct Chat {
    var session: ChatSession?
    let make: ([MLXLMCommon.Chat.Message]) -> ChatSession
    var turns: [MLXLMCommon.Chat.Message]
  }

  private let emit: @Sendable (LiteRTChat.Event, String) -> Void
  private var model: ModelContainer?
  private var reasoning: ReasoningConfig?
  private var chat: Chat?
  /// The person's chat, set aside while a side call (the next-message suggestion) uses its own conversation.
  private var parked: Chat?
  private var reply: Task<Void, Error>?
  private var reading: Task<Void, Error>?
  private var stopped = false
  private var seesImages = false
  private var maxTokens = 0
  /// Goes up with every unload, so a load still under way can tell it has been let go.
  private var generation = 0

  init(emit: @escaping @Sendable (LiteRTChat.Event, String) -> Void) {
    self.emit = emit
    toolCalls = LiteRTToolCalls { emit(.toolCall, $0) }
  }

  // MARK: - Load

  func load(path: String, gpu _: Bool, vision: Bool, audio _: Bool, maxTokens asked: Int) async throws -> LiteRTChat.Loaded {
    await unload()
    let folder = URL(fileURLWithPath: path).deletingLastPathComponent()
    let left = os_proc_available_memory() / 1_048_576 - Self.weightsMB(folder) - Self.engineMB - Self.headroomMB
    let fits = min(asked, Int(Double(left) / Self.mbPerToken))
    guard fits >= min(asked, Self.minTokens) else {
      throw Failure(code: "MLX_LOW_MEMORY", message: "Not enough free memory to run this model right now. Close other apps or choose a smaller model.")
    }
    Memory.cacheLimit = 32 * 1024 * 1024
    let mine = generation
    let (loaded, sees) = try await Self.open(folder, vision: vision)
    guard generation == mine else { throw Failure(code: "MLX_UNLOADED", message: "The model was unloaded while it was loading.") }
    model = loaded
    reasoning = await loaded.configuration.reasoningConfig
    (seesImages, maxTokens) = (sees, fits)
    return LiteRTChat.Loaded(backend: backend, maxTokens: fits, vision: sees, audio: false)
  }

  /// A model with pictures is opened by the vision package, and as text only when that package does not know it.
  private static func open(_ folder: URL, vision: Bool) async throws -> (ModelContainer, Bool) {
    let factories: [(any ModelFactory, Bool)] = vision
      ? [(VLMModelFactory.shared, true), (LLMModelFactory.shared, false)]
      : [(LLMModelFactory.shared, false), (VLMModelFactory.shared, false)]
    var lastError: Error?
    for (factory, sees) in factories {
      await ScreenLeaves.shared.waitForReturn()
      let opening = Task { try await factory.loadContainer(from: folder, using: FolderTokenizer()) }
      ScreenLeaves.shared.onLeave { Self.wait { _ = await opening.result } }
      defer { ScreenLeaves.shared.onLeave(nil) }
      do { return (try await opening.value, sees) } catch { lastError = error }
    }
    throw lastError ?? Failure(code: "MLX_LOAD_ERROR", message: "The model did not load.")
  }

  static func supported(_ types: [String]) async -> [String] {
    var known: [String] = []
    for type in types {
      let text = await LLMTypeRegistry.shared.contains(type)
      let pictures = await VLMTypeRegistry.shared.contains(type)
      if text || pictures { known.append(type) }
    }
    return known
  }

  private static func weightsMB(_ folder: URL) -> Int {
    let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.fileSizeKey])) ?? []
    return files.filter { $0.pathExtension == "safetensors" }
      .reduce(0) { $0 + ((try? $1.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) } / 1_048_576
  }

  /// Holds the calling thread until `work` is over, for as long as iOS lets an app that is leaving wait.
  private static func wait(for work: @escaping @Sendable () async -> Void) {
    let done = DispatchSemaphore(value: 0)
    Task.detached { await work(); done.signal() }
    _ = done.wait(timeout: .now() + leaveLimit)
  }

  func unload() async {
    generation += 1
    await closeConversation()
    parked = nil
    model = nil
    reasoning = nil
    seesImages = false
    Memory.clearCache()
  }

  // MARK: - Conversation

  func reset(system: String, temperature: Double, topK: Int, topP: Double, toolsJson: String, historyJson: String) async throws {
    guard let model else { throw Failure(code: "MLX_NOT_LOADED", message: "No model loaded") }
    await closeConversation()
    let thinks = system.hasPrefix(Self.thinkMark)
    let instructions = thinks ? String(system.dropFirst(Self.thinkMark.count)) : system
    // Throws for a model that always reasons, when asked not to: it then reasons, as its template says.
    let context = (try? reasoning?.promptStrategy.additionalContext(forThinkingEnabled: thinks)) ?? nil
    let tools = Self.tools(toolsJson)
    let parameters = GenerateParameters(
      maxTokens: maxTokens, maxKVSize: maxTokens, temperature: Float(temperature), topP: Float(topP), topK: topK)
    let calls = toolCalls
    let make = { (turns: [MLXLMCommon.Chat.Message]) in
      ChatSession(
        model, instructions: instructions.isEmpty ? nil : instructions, history: turns,
        generateParameters: parameters, additionalContext: context,
        tools: tools.isEmpty ? nil : tools,
        toolDispatch: tools.isEmpty ? nil : { call in
          let arguments = (try? JSONEncoder().encode(call.function.arguments)) ?? Data("{}".utf8)
          return await calls.run(call.function.name, argumentsJson: String(decoding: arguments, as: UTF8.self))
        })
    }
    chat = Chat(session: nil, make: make, turns: Self.history(historyJson))
  }

  func useSideConversation(_ on: Bool) async -> Bool {
    if on {
      if parked == nil {
        _ = await reply?.result
        parked = chat
        chat = nil
      }
    } else {
      await closeConversation()
      chat = parked
      parked = nil
    }
    return parked != nil || chat != nil
  }

  private func closeConversation() async {
    await stopAndWait()
    chat = nil
  }

  /// The app's tools are already in the shape a chat template reads, `{type, function: {name, description, parameters}}`.
  private static func tools(_ json: String) -> [ToolSpec] {
    let list = (try? JSONDecoder().decode([JSONValue].self, from: Data(json.utf8))) ?? []
    return list.compactMap { $0.anyValue as? ToolSpec }
  }

  /// Earlier turns of the chat: `[{"role": "user" | "assistant", "content": "…"}]`. Tool turns are left out.
  private static func history(_ json: String) -> [MLXLMCommon.Chat.Message] {
    let turns = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [[String: Any]] ?? []
    return turns.compactMap { turn in
      guard let text = (turn["content"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
      switch turn["role"] as? String {
      case "user": return .user(text)
      case "assistant": return .assistant(text)
      default: return nil
      }
    }
  }

  // MARK: - Reply

  func send(text: String, images: [String], audio _: [String]) async throws {
    _ = await reply?.result
    guard chat != nil else { throw Failure(code: "MLX_NO_CONV", message: "No conversation. Call resetConversation first.") }
    let pictures = try seesImages ? images.map(Self.picture) : []
    stopped = false
    let task = Task { try await self.write(text, pictures) }
    reply = task
    try await task.value
  }

  /// Upright and no larger than the model needs, as for LiteRT.
  private static func picture(_ uri: String) throws -> UserInput.Image {
    guard let image = CIImage(data: try LiteRTChat.png(LiteRTChat.file(uri))) else { throw CocoaError(.fileReadCorruptFile) }
    return .ciImage(image)
  }

  private struct Said {
    var text = ""
    var thought = false
    var firstWord: Double?
    var info: GenerateCompletionInfo?
  }
  private var said = Said()

  /// iOS refuses GPU work off screen. A reply the person leaves the app during ends with the words it has; one that had
  /// shown nothing yet is asked again when they come back.
  private func write(_ text: String, _ pictures: [UserInput.Image]) async throws {
    said = Said()
    defer {
      reply = nil
      // The session keeps finished turns itself. These are for the next one, after a stop.
      chat?.turns.append(.user(text, images: pictures))
      if !said.text.isEmpty { chat?.turns.append(.assistant(said.text)) }
    }
    let screen = ScreenLeaves.shared
    let callsBefore = toolCalls.count
    while true {
      await screen.waitForReturn()
      guard !stopped, let live = chat else { return emit(.complete, "") }
      let session = live.session ?? live.make(live.turns)
      chat?.session = session
      let leaves = screen.count
      toolCalls.begin()
      let run = Task { try await self.read(session.streamDetails(to: text, images: pictures)) }
      reading = run
      screen.onLeave { [toolCalls] in
        toolCalls.cancelAll()
        run.cancel()
        Self.wait { await session.synchronize() }
      }
      let outcome = await run.result
      screen.onLeave(nil)
      reading = nil
      let left = screen.count != leaves
      if stopped || left {
        // The words so far stay in the chat; the session does not keep a reply that was cut off.
        await session.synchronize()
        chat?.session = nil
      }
      if stopped { return emit(.complete, "") }
      if left {
        if said.text.isEmpty, !said.thought, toolCalls.count == callsBefore { continue }
        return emit(.complete, #"{"endedEarly":true}"#)
      }
      if case .failure(let error) = outcome {
        chat?.session = nil
        emit(.error, error.localizedDescription)
        throw Failure(code: "MLX_GEN_ERROR", message: "Generation failed: \(error.localizedDescription)")
      }
      return emit(.complete, speed())
    }
  }

  private func read(_ stream: AsyncThrowingStream<Generation, Error>) async throws {
    let start = ContinuousClock.now
    for try await piece in stream {
      switch piece {
      case .chunk(let words) where !words.isEmpty:
        markFirstWord(since: start)
        said.text += words
        emit(.token, words)
      case .reasoning(let words) where !words.isEmpty:
        markFirstWord(since: start)
        said.thought = true
        emit(.thinking, words)
      case .info(let info): said.info = info
      default: break
      }
    }
  }

  private func markFirstWord(since start: ContinuousClock.Instant) {
    guard said.firstWord == nil else { return }
    let (seconds, atto) = start.duration(to: .now).components
    said.firstWord = Double(seconds) + Double(atto) / 1e18
  }

  func stopAndWait() async {
    guard let reply else { return }
    stopped = true
    toolCalls.cancelAll()
    reading?.cancel()
    _ = await reply.result
  }

  private func speed() -> String {
    guard let info = said.info else { return "" }
    var cut = false
    if case .length = info.stopReason { cut = true }
    let facts: [String: Any] = [
      "finishReason": cut ? "max_tokens" : "stop",
      "ttft": said.firstWord ?? info.promptTime,
      "decodeTokensPerSecond": info.tokensPerSecond,
      "prefillTokensPerSecond": info.promptTokensPerSecond,
      "prefillTokenCount": info.promptTokenCount,
      "decodeTokenCount": info.generationTokenCount,
      "maxNumTokens": maxTokens,
      "contextTokens": info.totalPromptTokenCount + info.generationTokenCount,
    ].filter { ($0.value as? Double)?.isFinite ?? true }
    return (try? JSONSerialization.data(withJSONObject: facts)).map { String(decoding: $0, as: UTF8.self) } ?? ""
  }
}

/// The folder's own tokenizer, read by Hugging Face's swift-transformers.
private struct FolderTokenizer: MLXLMCommon.TokenizerLoader {
  func load(from directory: URL) async throws -> any MLXLMCommon.Tokenizer {
    Bridge(upstream: try await AutoTokenizer.from(modelFolder: directory))
  }

  private struct Bridge: MLXLMCommon.Tokenizer {
    let upstream: any Tokenizers.Tokenizer

    func encode(text: String, addSpecialTokens: Bool) -> [Int] { upstream.encode(text: text, addSpecialTokens: addSpecialTokens) }
    func decode(tokenIds: [Int], skipSpecialTokens: Bool) -> String { upstream.decode(tokens: tokenIds, skipSpecialTokens: skipSpecialTokens) }
    func convertTokenToId(_ token: String) -> Int? { upstream.convertTokenToId(token) }
    func convertIdToToken(_ id: Int) -> String? { upstream.convertIdToToken(id) }
    var bosToken: String? { upstream.bosToken }
    var eosToken: String? { upstream.eosToken }
    var unknownToken: String? { upstream.unknownToken }

    func applyChatTemplate(messages: [[String: any Sendable]], tools: [[String: any Sendable]]?,
                           additionalContext: [String: any Sendable]?) throws -> [Int] {
      do {
        return try upstream.applyChatTemplate(messages: messages, tools: tools, additionalContext: additionalContext)
      } catch Tokenizers.TokenizerError.missingChatTemplate {
        throw MLXLMCommon.TokenizerError.missingChatTemplate
      }
    }
  }
}
