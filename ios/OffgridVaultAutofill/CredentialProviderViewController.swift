import AuthenticationServices
import SwiftUI

/// Off Grid AI as the phone's password AutoFill (Settings → General → AutoFill & Passwords).
///
/// - The key / Passwords button opens the list for the site (`prepareCredentialList`).
/// - A QuickType suggestion never fills silently: the vault key needs Face ID or the passcode, so
///   `provideCredentialWithoutUserInteraction` hands over to `prepareInterfaceToProvideCredential`,
///   which asks, then fills that login.
/// - Turning Off Grid AI on shows the configuration screen, which fills the suggestion list.
/// Pro, deleted items and device-only items follow the app: the vault's own records decide.
final class CredentialProviderViewController: ASCredentialProviderViewController {
  private let reader = VaultReader()

  override func prepareCredentialList(for serviceIdentifiers: [ASCredentialServiceIdentifier]) {
    show(.pick, requested: serviceIdentifiers.map(\.identifier))
  }

  override func provideCredentialWithoutUserInteraction(for credentialRequest: ASCredentialRequest) {
    guard reader.isEnabled else {
      // Pro is off: offer nothing, and stop iOS suggesting what it still holds.
      Task { try? await CredentialIdentitySync.replace(with: [AutofillIdentity]()) }
      cancel(.credentialIdentityNotFound)
      return
    }
    cancel(.userInteractionRequired)
  }

  override func prepareInterfaceToProvideCredential(for credentialRequest: ASCredentialRequest) {
    let identity = credentialRequest.credentialIdentity
    guard let recordId = identity.recordIdentifier else {
      show(.pick, requested: [identity.serviceIdentifier.identifier])
      return
    }
    show(.fill(recordId: recordId), requested: [identity.serviceIdentifier.identifier])
  }

  override func prepareInterfaceForExtensionConfiguration() {
    show(.configuration, requested: [])
  }

  private func show(_ mode: AutofillModel.Mode, requested: [String]) {
    let model = AutofillModel(mode: mode, requested: requested, reader: reader) { [weak self] login in
      self?.fill(login)
    }
    let close: () -> Void = { [weak self] in
      guard let self else { return }
      if mode == .configuration {
        self.extensionContext.completeExtensionConfigurationRequest()
      } else {
        self.cancel(.userCanceled)
      }
    }
    let host = UIHostingController(rootView: AutofillRootView(model: model, close: close))
    children.forEach { child in
      child.willMove(toParent: nil)
      child.view.removeFromSuperview()
      child.removeFromParent()
    }
    addChild(host)
    host.view.frame = view.bounds
    host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(host.view)
    host.didMove(toParent: self)
  }

  /// Fill once; the login leaves memory with the extension.
  private func fill(_ login: VaultLogin) {
    extensionContext.completeRequest(
      withSelectedCredential: ASPasswordCredential(user: login.username, password: login.password))
  }

  private func cancel(_ code: ASExtensionError.Code) {
    extensionContext.cancelRequest(
      withError: NSError(domain: ASExtensionErrorDomain, code: code.rawValue))
  }
}
