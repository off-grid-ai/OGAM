import Foundation
import LocalAuthentication
import Security

/// Reads the phone vault the app keeps (pro/vault/phoneVault.ts) from the shared App Group: the
/// sealed file, and its key from the shared Keychain group. The key is the app's own item, with its
/// protection unchanged (this device only, passcode set, Face ID / Touch ID or the passcode). While an
/// earlier unlock still lasts, the copy the app kept opens it without asking (VaultHold). The vault
/// file is never written here: a login saved from another app goes to the inbox, sealed with the same
/// key, and the app takes it in.
enum VaultReadError: Error, Equatable {
  /// No vault on this phone yet: it is made the first time Vault opens in the app.
  case notSetUp
  /// Vault autofill is off: Pro is not active on this phone.
  case notEnabled
  /// The person cancelled Face ID / the passcode.
  case cancelled
  /// A key is needed and nobody may be asked (the QuickType path): hand over to the UI.
  case interactionRequired
  /// The key is gone (the app was reinstalled) or the file does not open with it.
  case unreadable
}

/// The vault opened for one AutoFill request; it leaves memory with the extension.
struct OpenedVault {
  let key: String
  /// In the app's own shape, so a saved login keeps every field it had.
  let records: [[String: Any]]

  var items: [VaultRecord] { records.compactMap(VaultRecord.init(json:)) }
}

struct VaultReader {
  let location: VaultLocation
  private let container: URL?
  private let defaults: UserDefaults?

  init(bundleId: String = Bundle.main.bundleIdentifier ?? "ai.offgridmobile.VaultAutofill") {
    location = VaultLocation(bundleId: bundleId)
    container = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: VaultLocation.appGroup)
    defaults = UserDefaults(suiteName: VaultLocation.appGroup)
  }

  /// Pro is active on this phone (the app says so each time it starts).
  var isEnabled: Bool { defaults?.bool(forKey: location.enabledDefaultsKey) == true }

  var isSetUp: Bool { sealed() != nil }

  /// Open the vault: with an unlock that still lasts, else by asking for Face ID or the passcode.
  /// `allowUI` false never asks.
  func open(allowUI: Bool, reason: String) throws -> OpenedVault {
    guard isEnabled else { throw VaultReadError.notEnabled }
    guard let sealed = sealed() else { throw VaultReadError.notSetUp }
    if let held = heldKey(), let opened = try? opened(sealed, key: held) { return opened }
    let key = try readKey(allowUI: allowUI, reason: reason)
    do {
      return try opened(sealed, key: key)
    } catch {
      throw VaultReadError.unreadable
    }
  }

  /// Leave a login for the app: one sealed file, readable only with the vault's key.
  func save(_ entry: VaultInboxEntry, in vault: OpenedVault) throws {
    guard let container else { throw VaultReadError.notSetUp }
    let inbox = location.inbox(in: container)
    try FileManager.default.createDirectory(at: inbox, withIntermediateDirectories: true)
    let sealed = try SealedVault.seal(records: [entry.record], keyBase64: vault.key)
    try sealed.write(
      to: inbox.appendingPathComponent("\(UUID().uuidString).sealed"),
      options: [.atomic, .completeFileProtection])
  }

  private func opened(_ sealed: Data, key: String) throws -> OpenedVault {
    OpenedVault(key: key, records: try SealedVault.records(vault: sealed, inbox: inbox(), keyBase64: key))
  }

  private func inbox() -> [Data] {
    guard let container else { return [] }
    let files = try? FileManager.default.contentsOfDirectory(
      at: location.inbox(in: container), includingPropertiesForKeys: nil)
    return (files ?? []).filter { $0.pathExtension == "sealed" }.compactMap { try? Data(contentsOf: $0) }
  }

  /// The key kept by an unlock that still lasts. It never asks for anything.
  private func heldKey() -> String? {
    let context = LAContext()
    context.interactionNotAllowed = true
    var result: CFTypeRef?
    guard
      SecItemCopyMatching(query(location.holdService, context) as CFDictionary, &result) == errSecSuccess,
      let data = result as? Data, let hold = VaultHold(data), hold.isAlive(at: Date())
    else { return nil }
    return hold.key
  }

  private func sealed() -> Data? {
    guard let container else { return nil }
    for file in [location.sealedFile(in: container), location.temporaryFile(in: container)] {
      if let data = try? Data(contentsOf: file) { return data }
    }
    return nil
  }

  /// An item react-native-keychain wrote: a generic password under one service in the vault's group.
  private func query(_ service: String, _ context: LAContext) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccessGroup as String: location.keychainAccessGroup,
      kSecMatchLimit as String: kSecMatchLimitOne,
      kSecReturnData as String: true,
      kSecUseAuthenticationContext as String: context,
    ]
  }

  private func readKey(allowUI: Bool, reason: String) throws -> String {
    let context = LAContext()
    context.localizedReason = reason
    context.interactionNotAllowed = !allowUI
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query(location.keyService, context) as CFDictionary, &result)
    switch status {
    case errSecSuccess:
      guard let data = result as? Data, let key = String(data: data, encoding: .utf8) else {
        throw VaultReadError.unreadable
      }
      return key
    case errSecInteractionNotAllowed:
      throw VaultReadError.interactionRequired
    case errSecUserCanceled, errSecAuthFailed:
      throw VaultReadError.cancelled
    default:
      throw VaultReadError.unreadable
    }
  }
}
