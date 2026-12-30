import Foundation
import UIKit

/// The GPU files LiteRT-LM saves on a model's first load, so later loads take about a second instead of ten.
/// The engine trusts any file it finds, so a wrong one makes every later load write nonsense until its memory
/// is full. A saved file is used only once a load that stayed on screen has answered with it.
struct LiteRTCache {
  let directory: URL
  private let model: String

  init?(modelPath: String, caches: URL? = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first) {
    guard let caches else { return nil }
    // Files saved for 16-bit maths must never serve 32-bit: they lived in "litert", and go.
    try? FileManager.default.removeItem(at: caches.appendingPathComponent("litert", isDirectory: true))
    directory = caches.appendingPathComponent("litert-f32", isDirectory: true)
    model = (modelPath as NSString).lastPathComponent
    try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  }

  private var proof: URL { directory.appendingPathComponent("\(model).proven") }

  /// This model's saved files and their sizes.
  private func saved() -> [String: Int] {
    let names = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
    return names.reduce(into: [:]) { sizes, name in
      guard name != proof.lastPathComponent, name.hasPrefix("\(model)_") || name.hasPrefix("\(model).") else { return }
      let file = directory.appendingPathComponent(name).path
      sizes[name] = (try? FileManager.default.attributesOfItem(atPath: file)[.size] as? NSNumber)?.intValue ?? -1
    }
  }

  /// Removes every saved file no finished load vouched for; the engine builds it again.
  func dropUnproven() {
    let proven = (try? JSONDecoder().decode([String: Int].self, from: Data(contentsOf: proof))) ?? [:]
    for (name, size) in saved() where proven[name] != size {
      try? FileManager.default.removeItem(at: directory.appendingPathComponent(name))
    }
  }

  /// Vouches for the files as they are now.
  func prove() {
    let files = saved()
    guard !files.isEmpty, let data = try? JSONEncoder().encode(files) else { return }
    try? data.write(to: proof, options: .atomic)
  }

  /// The engine is still writing when the first words come: returns once the files have stopped changing.
  func settle(checkEvery seconds: Double = 3) async {
    var before: [String: Int] = [:]
    for _ in 0..<40 {
      let now = saved()
      if now == before { return }
      before = now
      try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
    }
  }
}

/// How many times the app has left the screen, to tell whether it stayed there through a piece of GPU work.
final class ScreenLeaves: @unchecked Sendable {
  static let shared = ScreenLeaves()
  private let lock = NSLock()
  private var leaves = 0
  private var end: (() -> Void)?

  private init() {
    NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { [weak self] _ in
      guard let self else { return }
      let end = self.lock.withLock { () -> (() -> Void)? in
        self.leaves += 1
        defer { self.end = nil }
        return self.end
      }
      end?()
    }
  }

  var count: Int { lock.withLock { leaves } }

  /// Work to end when the person leaves. iOS allows the GPU until this returns, so it must wait for that work to be over.
  func onLeave(_ end: (() -> Void)?) { lock.withLock { self.end = end } }

  func isAway() async -> Bool { await MainActor.run { UIApplication.shared.applicationState == .background } }

  /// Returns once the app is back on screen.
  func waitForReturn() async {
    while await isAway() {
      try? await Task.sleep(nanoseconds: 200_000_000)
    }
  }
}
