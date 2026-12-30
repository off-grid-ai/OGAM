import Foundation
import ImageIO
import LiteRTLM
import UniformTypeIdentifiers

/// One LiteRT-LM engine, the chat it holds, and the reply being written. Mirrors Android's LiteRTModule.kt.
actor LiteRTChat {
  enum Event: String, CaseIterable {
    case token = "litert_token"
    case thinking = "litert_thinking"
    case complete = "litert_complete"
    case error = "litert_error"
    case toolCall = "litert_tool_call"
    case debugLog = "litert_debug_log"
  }

  struct Failure: Error { let code: String; let message: String }
  struct Loaded { let backend: String; let maxTokens: Int; let vision: Bool; let audio: Bool }

  /// Kept free for iOS and the rest of the app, never given to the chat's memory.
  private static let headroomMB = 768
  /// A model never loads with less context than this.
  private static let minTokens = 1024
  /// What the engine holds beside its context. Its weights stay in mapped files, so they barely count. With the two
  /// around it, this is liteRTIPhoneMemoryMB in src/services/activeModelService/types.ts.
  private static let engineMB = 666
  /// An upper bound on the memory one token of context takes.
  private static let mbPerToken = 0.15
  private static let maxImageSide = 1024

  nonisolated let toolCalls: LiteRTToolCalls
  private(set) var backend = "cpu"

  /// A conversation and what it was built from. The library lets a stopped conversation only be closed, so the next
  /// message goes to a new one made with the same setup and the turns so far.
  private struct Chat {
    var conversation: Conversation
    let config: ([Message]) -> ConversationConfig
    var turns: [Message]
  }

  private let emit: @Sendable (Event, String) -> Void
  private var engine: Engine?
  private var chat: Chat?
  /// The person's chat, set aside while a side call (the next-message suggestion) uses its own conversation.
  private var parked: Chat?
  private var reply: Task<Void, Error>?
  private var stopped = false
  private var seesImages = false
  private var hearsAudio = false
  private var isGemma = false
  private var maxTokens = 0
  /// The loaded model's saved GPU files while this load has still to vouch for them, and the screen count it began at.
  private var unproven: (cache: LiteRTCache, leaves: Int)?
  /// Goes up with every unload, so work begun for an earlier load can tell it has been let go.
  private var generation = 0

  init(emit: @escaping @Sendable (Event, String) -> Void) {
    self.emit = emit
    toolCalls = LiteRTToolCalls { emit(.toolCall, $0) }
  }

  // MARK: - Load

  func load(path: String, gpu: Bool, vision: Bool, audio: Bool, maxTokens asked: Int) async throws -> Loaded {
    await unload()
    let modelMB = ((try? FileManager.default.attributesOfItem(atPath: path)[.size] as? NSNumber)?.intValue ?? 0) / 1_048_576
    let fits = Self.contextThatFits(asked, freeMB: os_proc_available_memory() / 1_048_576, modelMB: modelMB)
    guard fits >= min(asked, Self.minTokens) else {
      throw Failure(code: "LITERT_LOW_MEMORY", message: "Not enough free memory to run this model right now. Close other apps or choose a smaller model.")
    }
    ExperimentalFlags.optIntoExperimentalAPIs()
    ExperimentalFlags.enableBenchmark = true  // the reply's speed and context use, as on Android

    var lastError: Error?
    for chip in gpu ? [Backend.gpu, .cpu()] : [.cpu()] {
      do {
        engine = try await start(path, on: chip, vision: vision, audio: audio, maxTokens: fits)
        backend = chip.rawValue
        (maxTokens, seesImages, hearsAudio) = (fits, vision, audio)
        isGemma = (path as NSString).lastPathComponent.lowercased().contains("gemma")
        return Loaded(backend: backend, maxTokens: fits, vision: vision, audio: audio)
      } catch {
        if (error as? Failure)?.code == Self.unloaded.code { throw error }
        lastError = error
        emit(.debugLog, "load on \(chip.rawValue) failed: \(error.localizedDescription)")
      }
    }
    throw lastError ?? Failure(code: "LITERT_LOAD_ERROR", message: "The model did not load.")
  }

  private static let unloaded = Failure(code: "LITERT_UNLOADED", message: "The model was unloaded while it was loading.")

  /// Starts the engine on `chip`. iOS refuses GPU work off screen, so a load the app left the screen during is done again.
  private func start(_ path: String, on chip: Backend, vision: Bool, audio: Bool, maxTokens: Int) async throws -> Engine {
    let cache = LiteRTCache(modelPath: path)
    let config = try EngineConfig(
      modelPath: path, backend: chip,
      visionBackend: vision ? chip : nil,
      audioBackend: audio ? .cpu() : nil,  // the audio encoder has no GPU version
      maxNumTokens: maxTokens, cacheDir: cache?.directory.path,
      // The GPU's own default, 16-bit, loses digits: Gemma 4 E4B copied 4837291650 as 48721650
      // (google-ai-edge/LiteRT-LM#2814, #4001).
      activationDataType: chip.rawValue == "cpu" ? nil : .float32)
    let mine = generation
    while true {
      await ScreenLeaves.shared.waitForReturn()
      guard generation == mine else { throw Self.unloaded }
      cache?.dropUnproven()
      let leaves = ScreenLeaves.shared.count
      let next = Engine(engineConfig: config)
      do {
        try await next.initialize()
      } catch {
        guard generation == mine else { throw Self.unloaded }
        if ScreenLeaves.shared.count != leaves { continue }
        throw error
      }
      guard generation == mine else { throw Self.unloaded }
      guard ScreenLeaves.shared.count == leaves || chip.rawValue == "cpu" else { continue }
      unproven = cache.map { ($0, leaves) }
      return next
    }
  }

  /// A reply came back: once the engine has finished writing them, its saved GPU files are good for the next load.
  private func proveCache() {
    guard let (cache, leaves) = unproven else { return }
    unproven = nil
    let mine = generation
    Task {
      await cache.settle()
      if generation == mine, ScreenLeaves.shared.count == leaves { cache.prove() }
    }
  }

  /// The most context, up to what was asked, that fits beside the model in the memory iOS will still give the app.
  static func contextThatFits(_ asked: Int, freeMB: Int, modelMB: Int) -> Int {
    let left = freeMB - engineMB - modelMB / 10
    let spare = left - headroomMB
    guard spare > 0 else { return min(asked, max(1, min(minTokens, Int(Double(left) / mbPerToken)))) }
    return min(asked, max(minTokens, Int(Double(spare) / mbPerToken)))
  }

  func unload() async {
    generation += 1
    await closeConversation()
    parked?.conversation.close()
    parked = nil
    unproven = nil
    engine = nil  // the engine frees its memory when let go; its conversations are closed first
    backend = "cpu"
    seesImages = false
    hearsAudio = false
  }

  // MARK: - Conversation

  func reset(system: String, temperature: Double, topK: Int, topP: Double, toolsJson: String, historyJson: String) async throws {
    guard let engine else { throw Failure(code: "LITERT_NOT_LOADED", message: "No model loaded") }
    await closeConversation()
    let tools = LiteRTTool.parse(toolsJson, calls: toolCalls)
    let sampler = try SamplerConfig(topK: topK, topP: Float(topP), temperature: Float(temperature))
    let (system, thinking) = Self.thinking(system, gemma: isGemma)
    let config = { (turns: [Message]) in
      ConversationConfig(
        systemMessage: system.isEmpty ? nil : Message(system, role: .system),
        initialMessages: turns,
        tools: tools,
        samplerConfig: sampler,
        thinkingConfig: thinking,
        automaticToolCalling: !tools.isEmpty)
    }
    let turns = Self.history(historyJson)
    chat = Chat(conversation: try await engine.createConversation(with: config(turns)), config: config, turns: turns)
  }

  /// The app starts the system prompt with Gemma's thinking mark when thinking is on (engines.ts wantsLeadingThinkToken).
  /// Any other model gets the engine's own switch in its place: the mark is only words to it.
  static func thinking(_ system: String, gemma: Bool) -> (system: String, config: ThinkingConfig?) {
    guard !gemma else { return (system, nil) }
    let mark = "<|think|>\n"
    let on = system.hasPrefix(mark)
    return (on ? String(system.dropFirst(mark.count)) : system, ThinkingConfig(enableThinking: on))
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
    stop()
    _ = await reply?.result
    chat?.conversation.close()
    chat = nil
  }

  /// Earlier turns of the chat: `[{"role": "user" | "assistant", "content": "…"}]`. Tool turns are left out.
  private static func history(_ json: String) -> [Message] {
    let turns = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [[String: Any]] ?? []
    return turns.compactMap { turn in
      guard let text = (turn["content"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
      switch turn["role"] as? String {
      case "user": return Message(text, role: .user)
      case "assistant": return Message(text, role: .model)
      default: return nil
      }
    }
  }

  // MARK: - Reply

  func send(text: String, images: [String], audio: [String]) async throws {
    _ = await reply?.result
    let conversation = try await liveConversation()
    let message = try message(text, images: seesImages ? images : [], audio: hearsAudio ? audio : [])
    stopped = false
    let task = Task { try await self.write(message, in: conversation) }
    reply = task
    try await task.value
  }

  private func liveConversation() async throws -> Conversation {
    guard let engine, let chat else { throw Failure(code: "LITERT_NO_CONV", message: "No conversation. Call resetConversation first.") }
    if chat.conversation.isAlive { return chat.conversation }
    let next = try await engine.createConversation(with: chat.config(chat.turns))
    self.chat?.conversation = next
    return next
  }

  /// iOS refuses GPU work off screen, and the engine then writes nonsense. A reply the person leaves the app during ends
  /// with the words it has; one that had shown nothing yet is asked again when they come back.
  private func write(_ message: Message, in first: Conversation) async throws {
    var conversation = first
    var said = ""
    defer {
      reply = nil
      chat?.turns.append(message)
      if !said.isEmpty { chat?.turns.append(Message(said, role: .model)) }
    }
    let screen = ScreenLeaves.shared
    let callsBefore = toolCalls.count
    while true {
      if backend != "cpu" { await screen.waitForReturn() }
      if stopped { return emit(.complete, "") }  // stopped while it waited to ask again
      let leaves = screen.count
      toolCalls.begin()
      if backend != "cpu" {
        screen.onLeave { [toolCalls, conversation] in
          toolCalls.cancelAll()
          conversation.close()  // returns once the engine is off the GPU
        }
      }
      defer { screen.onLeave(nil) }
      // Left before there was anything to end: wait for them to come back.
      if backend != "cpu", !stopped, await screen.isAway() || screen.count != leaves {
        conversation = try await liveConversation()
        continue
      }
      var thought = false
      var finish: String?
      do {
        for try await piece in conversation.sendMessageStream(message) {
          if let reason = piece.finishReason { finish = reason }
          if let words = piece.channels["thought"], !words.isEmpty {
            thought = true
            emit(.thinking, words)
            continue
          }
          let words = piece.contents.contents.reduce(into: "") { if case .text(let text) = $1 { $0 += text } }
          if !words.isEmpty {
            said += words
            emit(.token, words)
          }
        }
      } catch {
        // A reply the person stopped, or left, ends as a finished one, as on Android.
        guard stopped || (backend != "cpu" && screen.count != leaves) else {
          emit(.error, error.localizedDescription)
          throw Failure(code: "LITERT_GEN_ERROR", message: "Generation failed: \(error.localizedDescription)")
        }
      }
      if stopped { return emit(.complete, "") }
      if backend != "cpu", screen.count != leaves {
        if said.isEmpty, !thought, toolCalls.count == callsBefore {
          conversation = try await liveConversation()
          continue
        }
        return emit(.complete, #"{"endedEarly":true}"#)
      }
      // A reply cut short proves nothing: wrong files are what make one run on.
      if !said.isEmpty, finish != "max_tokens" { proveCache() }
      return emit(.complete, speed(of: conversation, finish: finish))
    }
  }

  func stop() {
    guard reply != nil else { return }
    stopped = true
    toolCalls.cancelAll()
    chat?.conversation.close()  // ends the reply even between two tool rounds, where a cancel does nothing
  }

  /// Stop, back once the reply has ended, so its last event cannot reach the message sent after it.
  func stopAndWait() async {
    stop()
    _ = await reply?.result
  }

  private func speed(of conversation: Conversation, finish: String?) -> String {
    guard let info = try? conversation.getBenchmarkInfo() else {
      return finish == "max_tokens" ? #"{"finishReason":"max_tokens"}"# : ""
    }
    let facts: [String: Any] = [
      "finishReason": finish ?? "",
      "ttft": info.timeToFirstTokenInSecond,
      "decodeTokensPerSecond": info.lastDecodeTokensPerSecond,
      "prefillTokensPerSecond": info.lastPrefillTokensPerSecond,
      "prefillTokenCount": info.lastPrefillTokenCount,
      "decodeTokenCount": info.lastDecodeTokenCount,
      "maxNumTokens": maxTokens,
      "contextTokens": (try? conversation.getTokenCount()) ?? 0,
      "initTimeSeconds": info.initTimeInSecond,
    ].filter { ($0.value as? Double)?.isFinite ?? true }
    return (try? JSONSerialization.data(withJSONObject: facts)).map { String(decoding: $0, as: UTF8.self) } ?? ""
  }

  // MARK: - Pictures and sound

  /// Pictures, then sound, then the words: words are left out when there are none, or the model gives no reply.
  private func message(_ text: String, images: [String], audio: [String]) throws -> Message {
    var parts: [Content] = []
    do {
      parts += try images.map { .imageData(try Self.png(Self.file($0))) }
      parts += try audio.map { .audioData(try Data(contentsOf: Self.file($0))) }
    } catch {
      let reason = "Failed to read media: \(error.localizedDescription)"
      emit(.error, reason)
      throw Failure(code: "LITERT_MEDIA_ERROR", message: reason)
    }
    if parts.isEmpty || !text.isEmpty { parts.append(.text(text)) }
    return Message(contents: parts)
  }

  static func file(_ uri: String) -> URL {
    guard uri.hasPrefix("file://") else { return URL(fileURLWithPath: uri) }
    return URL(string: uri) ?? URL(fileURLWithPath: String(uri.dropFirst("file://".count)))
  }

  /// Any photo iOS can open (HEIC too) as an upright PNG no larger than the model needs.
  static func png(_ url: URL) throws -> Data {
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: maxImageSide,
    ]
    let out = NSMutableData()
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
          let writer = CGImageDestinationCreateWithData(out, UTType.png.identifier as CFString, 1, nil)
    else { throw CocoaError(.fileReadCorruptFile) }
    CGImageDestinationAddImage(writer, image, nil)
    guard CGImageDestinationFinalize(writer) else { throw CocoaError(.fileReadCorruptFile) }
    return out as Data
  }
}
