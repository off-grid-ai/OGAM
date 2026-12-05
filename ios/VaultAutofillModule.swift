import AuthenticationServices
import Foundation

/// The app's side of Vault AutoFill (JS: src/services/vaultAutofill.ts).
///
/// - Constants name where the vault lives so the AutoFill extension reads the same file and key:
///   the App Group container and the Keychain group it shares (VaultLocation, also used by the extension).
/// - `replaceLogins` hands iOS the logins' names and websites for QuickType. Only the id, title,
///   username and URLs are read from what JS sends; a password never reaches the identity store.
/// - `setEnabled` writes the shared flag the extension checks (Vault is active, i.e. Pro), and turning
///   it off empties the identity store.
/// - `getServiceState` says whether Off Grid AI is turned on in AutoFill & Passwords;
///   `requestService` asks iOS to turn it on (iOS 18) or opens that settings page (iOS 17).
@objc(OffgridVaultAutofill)
final class OffgridVaultAutofill: NSObject {
  private let location = VaultLocation(bundleId: Bundle.main.bundleIdentifier ?? "ai.offgridmobile")

  @objc static func requiresMainQueueSetup() -> Bool { false }

  @objc func constantsToExport() -> [AnyHashable: Any]! {
    guard
      let container = FileManager.default.containerURL(
        forSecurityApplicationGroupIdentifier: VaultLocation.appGroup)
    else {
      // No App Group (a build without the entitlement): the vault stays where it was.
      return [:]
    }
    return [
      "directory": location.directory(in: container).path,
      "keyService": location.keyService,
      "keychainAccessGroup": location.keychainAccessGroup,
    ]
  }

  @objc(replaceLogins:withResolver:withRejecter:)
  func replaceLogins(
    _ logins: [Any], resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    let identities = AutofillIdentities.from(logins.compactMap(AutofillLogin.init(bridge:)))
    Task {
      do {
        try await CredentialIdentitySync.replace(with: identities)
        resolve(identities.count)
      } catch {
        reject("vault_autofill", error.localizedDescription, error)
      }
    }
  }

  @objc(setEnabled:withResolver:withRejecter:)
  func setEnabled(
    _ enabled: Bool, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    UserDefaults(suiteName: VaultLocation.appGroup)?.set(enabled, forKey: location.enabledDefaultsKey)
    guard !enabled else {
      resolve(nil)
      return
    }
    Task {
      do {
        try await CredentialIdentitySync.replace(with: [AutofillIdentity]())
        resolve(nil)
      } catch {
        reject("vault_autofill", error.localizedDescription, error)
      }
    }
  }

  @objc(getServiceState:withRejecter:)
  func getServiceState(resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    ASCredentialIdentityStore.shared.getState { state in
      resolve(["supported": true, "selected": state.isEnabled])
    }
  }

  @objc(requestService:withRejecter:)
  func requestService(resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    Task { @MainActor in
      if #available(iOS 18.0, *) {
        resolve(await ASSettingsHelper.requestToTurnOnCredentialProviderExtension())
        return
      }
      do {
        try await ASSettingsHelper.openCredentialProviderAppSettings()
        resolve(true)
      } catch {
        resolve(false)
      }
    }
  }
}
