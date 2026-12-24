import AVFoundation
import Foundation
import React
import Speech

/// The iPhone's own voice and speech recognition. Both stay on the phone: Apple's voices are installed
/// ones, and recognition is refused rather than sent to Apple's servers.
@objc(SystemSpeechModule)
class SystemSpeechModule: RCTEventEmitter, AVSpeechSynthesizerDelegate {

  private static let event = "SystemSpeechEvent"
  /// What Speech reports for a recording with no words in it.
  private static let noSpeechCode = 1110

  private let synthesizer = AVSpeechSynthesizer()
  private var ids: [ObjectIdentifier: String] = [:]
  private var recognitions: [UUID: SFSpeechRecognitionTask] = [:]
  private var hasListeners = false

  override init() {
    super.init()
    synthesizer.delegate = self
  }

  override static func requiresMainQueueSetup() -> Bool { false }

  override var methodQueue: DispatchQueue! { .main }

  override func supportedEvents() -> [String]! { [Self.event] }

  override func startObserving() { hasListeners = true }

  override func stopObserving() { hasListeners = false }

  private func send(_ type: String, _ utterance: AVSpeechUtterance, value: Int = 0) {
    guard hasListeners, let id = ids[ObjectIdentifier(utterance)] else { return }
    sendEvent(withName: Self.event, body: ["type": type, "id": id, "value": value])
  }

  // MARK: - Voice

  /// Bells, Zarvox and the other joke voices are not for reading a reply.
  private static func readsReplies(_ voice: AVSpeechSynthesisVoice) -> Bool {
    if #available(iOS 17.0, *) { return !voice.voiceTraits.contains(.isNoveltyVoice) }
    return !voice.identifier.hasPrefix("com.apple.speech.synthesis.voice.")
  }

  private static func gender(_ voice: AVSpeechSynthesisVoice) -> String {
    switch voice.gender {
    case .female: return "Female"
    case .male: return "Male"
    default: return ""
    }
  }

  @objc
  func voices(_ resolve: @escaping RCTPromiseResolveBlock,
              rejecter _: @escaping RCTPromiseRejectBlock) {
    let preferred = AVSpeechSynthesisVoice(language: AVSpeechSynthesisVoice.currentLanguageCode())?.identifier
    resolve(AVSpeechSynthesisVoice.speechVoices().filter(Self.readsReplies).map { voice in
      [
        "id": voice.identifier,
        "name": voice.name,
        "language": voice.language,
        "languageLabel": Locale.current.localizedString(forIdentifier: voice.language) ?? voice.language,
        "gender": Self.gender(voice),
        "isDefault": voice.identifier == preferred,
      ] as [String: Any]
    })
  }

  /// Apple's rate is not a multiplier: 0.5 is normal speed and each 0.1 above it is a large step.
  private static func rate(for speed: Double) -> Float {
    let normal = AVSpeechUtteranceDefaultSpeechRate
    let rate = speed <= 1 ? normal * Float(speed) : normal + Float(speed - 1) * 0.12
    return min(max(rate, AVSpeechUtteranceMinimumSpeechRate), AVSpeechUtteranceMaximumSpeechRate)
  }

  /// Say `text` after whatever is already queued. Progress arrives as events carrying `id`.
  @objc(speak:text:voiceId:speed:)
  func speak(_ id: String, text: String, voiceId: String?, speed: Double) {
    let utterance = AVSpeechUtterance(string: text)
    if let voiceId { utterance.voice = AVSpeechSynthesisVoice(identifier: voiceId) }
    utterance.rate = Self.rate(for: speed)
    ids[ObjectIdentifier(utterance)] = id
    synthesizer.speak(utterance)
  }

  @objc
  func stopSpeaking() {
    synthesizer.stopSpeaking(at: .immediate)
  }

  func speechSynthesizer(_: AVSpeechSynthesizer, didStart utterance: AVSpeechUtterance) {
    send("start", utterance)
  }

  func speechSynthesizer(_: AVSpeechSynthesizer, willSpeakRangeOfSpeechString range: NSRange,
                         utterance: AVSpeechUtterance) {
    send("range", utterance, value: range.location)
  }

  func speechSynthesizer(_: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    send("done", utterance)
    ids[ObjectIdentifier(utterance)] = nil
  }

  func speechSynthesizer(_: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    ids[ObjectIdentifier(utterance)] = nil
  }

  // MARK: - Recognition

  /// A recognizer for a language like "en": the phone's own region when it speaks it, else any region.
  private static func recognizer(for language: String) -> SFSpeechRecognizer? {
    let asked = Locale(identifier: language).languageCode
    let sameLanguage = SFSpeechRecognizer.supportedLocales().filter { $0.languageCode == asked }
    let own = Locale.preferredLanguages.map(Locale.init(identifier:)).first { phone in
      phone.languageCode == asked && sameLanguage.contains { $0.regionCode == phone.regionCode }
    }
    let candidates = [own].compactMap { $0 } + sameLanguage.sorted { $0.identifier < $1.identifier }
    let recognizers = candidates.lazy.compactMap(SFSpeechRecognizer.init(locale:))
    return recognizers.first { $0.supportsOnDeviceRecognition } ?? recognizers.first
  }

  @objc
  func canRecognize(_ resolve: @escaping RCTPromiseResolveBlock,
                    rejecter _: @escaping RCTPromiseRejectBlock) {
    let language = Locale.preferredLanguages.first ?? "en"
    resolve(Self.recognizer(for: language)?.supportsOnDeviceRecognition == true)
  }

  @objc(transcribe:language:resolver:rejecter:)
  func transcribe(_ path: String, language: String,
                  resolver resolve: @escaping RCTPromiseResolveBlock,
                  rejecter reject: @escaping RCTPromiseRejectBlock) {
    SFSpeechRecognizer.requestAuthorization { status in
      DispatchQueue.main.async { [weak self] in
        guard status == .authorized else {
          return reject("not-allowed", "Speech recognition is turned off for Off Grid AI in Settings", nil)
        }
        self?.recognize(path, language: language, resolve: resolve, reject: reject)
      }
    }
  }

  private func recognize(_ path: String, language: String,
                         resolve: @escaping RCTPromiseResolveBlock,
                         reject: @escaping RCTPromiseRejectBlock) {
    guard let recognizer = Self.recognizer(for: language), recognizer.supportsOnDeviceRecognition else {
      return reject("language-not-supported", "This iPhone cannot recognize \(language) on its own", nil)
    }
    let url = path.hasPrefix("file://") ? URL(string: path) : URL(fileURLWithPath: path)
    guard let url else { return reject("audio", "The recording could not be read", nil) }
    let request = SFSpeechURLRecognitionRequest(url: url)
    request.requiresOnDeviceRecognition = true
    // Without these, only what was said after the last pause comes back (see HeardSpeech).
    request.shouldReportPartialResults = true
    if #available(iOS 16.0, *) { request.addsPunctuation = true }

    let id = UUID()
    var settled = false
    var heard = HeardSpeech()
    recognitions[id] = recognizer.recognitionTask(with: request) { [weak self] result, error in
      DispatchQueue.main.async {
        guard !settled else { return }
        if let result {
          heard.add(result.bestTranscription.formattedString,
                    from: result.bestTranscription.segments.first?.timestamp ?? 0,
                    finished: result.isFinal || result.speechRecognitionMetadata != nil)
        }
        guard error != nil || result?.isFinal == true else { return }
        settled = true
        self?.recognitions[id] = nil
        if let error = error as NSError? {
          if error.code == Self.noSpeechCode { return resolve(heard.text) }
          return reject("recognizer", error.localizedDescription, error)
        }
        resolve(heard.text)
      }
    }
  }
}

/// What a recording says, put together from the recognizer's results.
///
/// On the phone itself, the recognizer finishes a stretch of speech at a pause and starts its text
/// over, so its last result can hold only the last sentence. On other versions each result holds
/// everything so far. A result that starts no later and repeats the earlier words replaces them; any
/// other follows them, so nothing said is lost.
struct HeardSpeech {
  private var stretches: [(start: TimeInterval, text: String)] = []
  /// The stretch still being worked out. Its times are not reliable yet.
  private var unfinished = ""

  mutating func add(_ text: String, from start: TimeInterval, finished: Bool) {
    guard finished else {
      unfinished = text
      return
    }
    unfinished = ""
    guard !text.isEmpty else { return }
    let words = Self.letters(text)
    stretches.removeAll { $0.start >= start && words.contains(Self.letters($0.text)) }
    stretches.append((start, text))
  }

  private static func letters(_ text: String) -> String {
    String(text.lowercased().unicodeScalars.filter(CharacterSet.alphanumerics.contains))
  }

  var text: String {
    (stretches.map(\.text) + [unfinished]).filter { !$0.isEmpty }.joined(separator: " ")
  }
}
