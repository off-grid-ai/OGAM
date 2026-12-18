import Foundation

/// Where the phone vault lives, so the app and its AutoFill extension find the same file and key.
///
/// The sealed file sits in the shared App Group container, in a folder per app (the dev app and the
/// store app share the group, never a vault). The key sits in the Keychain under the same App Group
/// (an App Group is also a keychain access group on iOS), with the same per-app service name.
public struct VaultLocation: Equatable {
  public static let appGroup = "group.ai.offgridmobile"
  /// The old key's service, from before the vault was shared with the extension.
  public static let legacyKeyService = "off-grid-vault-key"
  static let extensionSuffix = ".VaultAutofill"

  /// The bundle id of the app that owns the vault, e.g. `ai.offgridmobile.dev`.
  public let appBundleId: String

  public init(appBundleId: String) {
    self.appBundleId = appBundleId
  }

  /// The app's own location, or the location of the app that contains this extension.
  public init(bundleId: String) {
    if bundleId.hasSuffix(Self.extensionSuffix) {
      self.init(appBundleId: String(bundleId.dropLast(Self.extensionSuffix.count)))
    } else {
      self.init(appBundleId: bundleId)
    }
  }

  public var keyService: String { "\(Self.legacyKeyService).\(appBundleId)" }
  /// The kept copy of the key while one unlock lasts (pro/vault/phoneVaultHold.ts).
  public var holdService: String { "\(keyService)-hold" }
  public var keychainAccessGroup: String { Self.appGroup }
  /// The shared defaults key that says Vault autofill may run (Pro is active on this phone).
  public var enabledDefaultsKey: String { "vaultAutofill.enabled.\(appBundleId)" }

  public func directory(in container: URL) -> URL {
    container.appendingPathComponent("vault", isDirectory: true)
      .appendingPathComponent(appBundleId, isDirectory: true)
  }

  public func sealedFile(in container: URL) -> URL {
    directory(in: container).appendingPathComponent("vault.sealed")
  }

  /// Logins saved from Safari or another app, each sealed with the vault's key, until the app next
  /// opens the vault and takes them in (pro/vault/vaultInbox.ts).
  public func inbox(in container: URL) -> URL {
    directory(in: container).appendingPathComponent("inbox", isDirectory: true)
  }

  /// A save that stopped between removing the old file and moving the new one in leaves this.
  public func temporaryFile(in container: URL) -> URL {
    directory(in: container).appendingPathComponent("vault.sealed.tmp")
  }
}
