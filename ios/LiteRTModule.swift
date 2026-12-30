import Foundation
import React

/// LiteRT-LM and MLX on the iPhone, with the same methods, results and events as Android's LiteRTModule.kt, so
/// src/services/litert.ts drives them all. A .litertlm file runs in LiteRTChat.swift; an MLX model, named by the
/// first weights file in its folder, in MLXChat.swift.
@objc(LiteRTModule)
class LiteRTModule: RCTEventEmitter {
  private var hasListeners = false
  private lazy var liteRT = LiteRTChat { [weak self] in self?.send($0, $1) }
  private lazy var mlx = MLXChat { [weak self] in self?.send($0, $1) }
  /// The engine of the loaded model. Changed only on this module's own queue, where React Native calls every method.
  private lazy var chat: any PhoneChat = liteRT

  private func send(_ event: LiteRTChat.Event, _ body: String) {
    if hasListeners { sendEvent(withName: event.rawValue, body: body) }
  }

  override static func requiresMainQueueSetup() -> Bool { false }
  override func supportedEvents() -> [String]! { LiteRTChat.Event.allCases.map(\.rawValue) }
  override func startObserving() { hasListeners = true }
  override func stopObserving() { hasListeners = false }

  override func invalidate() {
    let chat = chat
    Task { await chat.unload() }
    super.invalidate()
  }

  /// Runs the work off the calling thread and settles the promise with its result, or with `code` when it throws.
  private func settle(_ resolve: @escaping RCTPromiseResolveBlock, _ reject: @escaping RCTPromiseRejectBlock,
                      code: String, _ work: @escaping (any PhoneChat) async throws -> Any?) {
    let chat = chat
    Task {
      do {
        resolve(try await work(chat))
      } catch let error as LiteRTChat.Failure {
        reject(error.code, error.message, error)
      } catch {
        reject(code, error.localizedDescription, error)
      }
    }
  }

  @objc func loadModel(_ modelPath: String, backend: String, vision: Bool, audio: Bool, maxNumTokens: Int,
                       resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    let last = chat
    chat = modelPath.hasSuffix(".safetensors") ? mlx : liteRT
    settle(resolve, reject, code: "LITERT_LOAD_ERROR") {
      if last !== $0 { await last.unload() }  // two models never share the phone's memory
      let loaded = try await $0.load(path: modelPath, gpu: backend != "cpu", vision: vision, audio: audio, maxTokens: maxNumTokens)
      return ["backend": loaded.backend, "maxNumTokens": loaded.maxTokens, "vision": loaded.vision, "audio": loaded.audio]
    }
  }

  /// Of these MLX model kinds (config.json's model_type), the ones this app runs.
  @objc func supportedMLXTypes(_ types: [String], resolver resolve: @escaping RCTPromiseResolveBlock, rejecter _: @escaping RCTPromiseRejectBlock) {
    Task { resolve(await MLXChat.supported(types)) }
  }

  @objc func resetConversation(_ systemPrompt: String, temperature: Double, topK: Int, topP: Double, toolsJson: String, historyJson: String,
                               resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    settle(resolve, reject, code: "LITERT_CONV_ERROR") {
      try await $0.reset(system: systemPrompt, temperature: temperature, topK: topK, topP: topP, toolsJson: toolsJson, historyJson: historyJson)
      return nil
    }
  }

  @objc func useSideConversation(_ on: Bool, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    settle(resolve, reject, code: "LITERT_CONV_ERROR") { await $0.useSideConversation(on) }
  }

  @objc func sendMessage(_ text: String, imageUri: String?,
                         resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    send(text, images: imageUri.map { [$0] }, audio: nil, resolve, reject)
  }

  @objc func sendMessageWithImages(_ text: String, imageUris: [String]?,
                                   resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    send(text, images: imageUris, audio: nil, resolve, reject)
  }

  @objc func sendMessageWithAudio(_ text: String, audioUris: [String]?,
                                  resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    send(text, images: nil, audio: audioUris, resolve, reject)
  }

  @objc func sendMessageWithMedia(_ text: String, imageUris: [String]?, audioUris: [String]?,
                                  resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    send(text, images: imageUris, audio: audioUris, resolve, reject)
  }

  private func send(_ text: String, images: [String]?, audio: [String]?,
                    _ resolve: @escaping RCTPromiseResolveBlock, _ reject: @escaping RCTPromiseRejectBlock) {
    settle(resolve, reject, code: "LITERT_GEN_ERROR") {
      try await $0.send(text: text, images: images ?? [], audio: audio ?? [])
      return nil
    }
  }

  @objc func respondToToolCall(_ callId: String, result: String) {
    chat.toolCalls.answer(callId, with: result)
  }

  @objc func stopGeneration(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    settle(resolve, reject, code: "LITERT_GEN_ERROR") {
      await $0.stopAndWait()
      return nil
    }
  }

  @objc func unloadModel(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    settle(resolve, reject, code: "LITERT_LOAD_ERROR") {
      await $0.unload()
      return nil
    }
  }

  @objc func getActiveBackend(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    settle(resolve, reject, code: "LITERT_LOAD_ERROR") { await $0.backend }
  }

  @objc func getMemoryInfo(_ resolve: @escaping RCTPromiseResolveBlock, rejecter _: @escaping RCTPromiseRejectBlock) {
    let mb = 1_048_576.0
    let total = Double(ProcessInfo.processInfo.physicalMemory) / mb
    let free = Double(os_proc_available_memory()) / mb
    resolve(["totalRamMb": total, "usedRamMb": max(0, total - free), "availRamMb": free, "gpuPrivateMb": 0, "lowMemory": free < 512])
  }
}
