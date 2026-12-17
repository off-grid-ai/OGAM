import AuthenticationServices
import Foundation

/// The system's QuickType list for Off Grid AI, kept by the app (on every vault save) and by the
/// AutoFill extension (when it is turned on, and after each unlock). Compiled into both targets.
enum CredentialIdentitySync {
  /// Replace everything iOS holds for this app. Nothing to do while the person has not turned
  /// Off Grid AI on in AutoFill & Passwords: the extension fills the store when they do.
  static func replace(with identities: [AutofillIdentity]) async throws {
    let store = ASCredentialIdentityStore.shared
    guard await store.state().isEnabled else { return }
    if identities.isEmpty {
      try await store.removeAllCredentialIdentities()
    } else {
      try await store.replaceCredentialIdentities(identities.compactMap(\.systemIdentity))
    }
  }

  static func replace(with logins: [VaultLogin]) async throws {
    try await replace(with: AutofillIdentities.from(logins.map(AutofillLogin.init)))
  }
}

extension AutofillIdentity {
  /// A password, or a one-time code (iOS 18 on; before that, nil).
  var systemIdentity: (any ASCredentialIdentity)? {
    let service = ASCredentialServiceIdentifier(identifier: domain, type: .domain)
    guard isCode else {
      return ASPasswordCredentialIdentity(serviceIdentifier: service, user: user, recordIdentifier: recordId)
    }
    guard #available(iOS 18.0, *) else { return nil }
    return ASOneTimeCodeCredentialIdentity(serviceIdentifier: service, label: user, recordIdentifier: recordId)
  }
}
