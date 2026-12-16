import Foundation
import LocalAuthentication
import Security

/// Reads the phone vault the app keeps (pro/vault/phoneVault.ts) from the shared App Group: the
/// sealed file, and its key from the shared Keychain group. The key is the app's own item, with its
/// protection unchanged (this device only, passcode set, Face ID / Touch ID or the passcode), so
/// opening the vault here always asks for Face ID or the passcode. Nothing is written back.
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

  /// The live logins. Asks for Face ID or the passcode unless `allowUI` is false.
  func logins(allowUI: Bool, reason: String) throws -> [VaultLogin] {
    guard isEnabled else { throw VaultReadError.notEnabled }
    guard let sealed = sealed() else { throw VaultReadError.notSetUp }
    let key = try readKey(allowUI: allowUI, reason: reason)
    do {
      return try SealedVault.open(sealed: sealed, keyBase64: key).logins
    } catch {
      throw VaultReadError.unreadable
    }
  }

  private func sealed() -> Data? {
    guard let container else { return nil }
    for file in [location.sealedFile(in: container), location.temporaryFile(in: container)] {
      if let data = try? Data(contentsOf: file) { return data }
    }
    return nil
  }

  /// The item react-native-keychain wrote: a generic password under the vault's service and group.
  private func readKey(allowUI: Bool, reason: String) throws -> String {
    let context = LAContext()
    context.localizedReason = reason
    context.interactionNotAllowed = !allowUI
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: location.keyService,
      kSecAttrAccessGroup as String: location.keychainAccessGroup,
      kSecMatchLimit as String: kSecMatchLimitOne,
      kSecReturnData as String: true,
      kSecUseAuthenticationContext as String: context,
    ]
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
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
