import AuthenticationServices
import SwiftUI

/// Off Grid AI as the phone's password AutoFill (Settings → General → AutoFill & Passwords).
///
/// - The key / Passwords button opens the list for the site (`prepareCredentialList`).
/// - A QuickType suggestion fills at once while an earlier unlock still lasts. Otherwise the vault key
///   needs Face ID or the passcode, so `provideCredentialWithoutUserInteraction` hands over to
///   `prepareInterfaceToProvideCredential`, which asks, then fills that login.
/// - One-time codes (iOS 18) go the same two ways.
/// - Cards: iOS has no card AutoFill for other apps. The text menu's AutoFill (iOS 18) opens the cards,
///   and each detail is put where the cursor is.
/// - After a sign-in, iOS 26.2 offers the login here for saving; only a tap saves it. It can also ask
///   for a strong password for a new account.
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
    guard
      let vault = try? reader.open(allowUI: false, reason: ""),
      let login = vault.items.logins.first(where: { $0.id == credentialRequest.credentialIdentity.recordIdentifier })
    else {
      cancel(.userInteractionRequired)
      return
    }
    guard isCode(credentialRequest) else {
      answer(.login(login))
      return
    }
    guard let code = login.totpSecret.flatMap({ OneTimeCode.current(secret: $0) }) else {
      cancel(.userInteractionRequired)
      return
    }
    answer(.code(code))
  }

  override func prepareInterfaceToProvideCredential(for credentialRequest: ASCredentialRequest) {
    let identity = credentialRequest.credentialIdentity
    if isCode(credentialRequest) {
      show(.code(recordId: identity.recordIdentifier), requested: [identity.serviceIdentifier.identifier])
      return
    }
    guard let recordId = identity.recordIdentifier else {
      show(.pick, requested: [identity.serviceIdentifier.identifier])
      return
    }
    show(.fill(recordId: recordId), requested: [identity.serviceIdentifier.identifier])
  }

  override func prepareInterfaceForExtensionConfiguration() {
    show(.configuration, requested: [])
  }

  @available(iOS 18.0, *)
  override func prepareOneTimeCodeCredentialList(for serviceIdentifiers: [ASCredentialServiceIdentifier]) {
    show(.code(recordId: nil), requested: serviceIdentifiers.map(\.identifier))
  }

  @available(iOS 18.0, *)
  override func prepareInterfaceForUserChoosingTextToInsert() {
    show(.text, requested: [])
  }

  @available(iOS 26.2, *)
  override func performWithoutUserInteractionIfPossible(savePasswordRequest request: ASSavePasswordRequest) {
    guard reader.isEnabled, reader.isSetUp else {
      cancel(.failed)
      return
    }
    // A strong password just filled a form that is not sent yet: the offer comes when it is.
    if request.event == .generatedPasswordFilled {
      extensionContext.completeSavePasswordRequest(completionHandler: nil)
      return
    }
    // Saved exactly like this already: nothing to ask. Everything else is the person's choice.
    if let vault = try? reader.open(allowUI: false, reason: ""), case .same = SavedLogin.decide(
      user: request.credential.user, password: request.credential.password,
      site: request.serviceIdentifier.identifier, in: vault.items.logins)
    {
      extensionContext.completeSavePasswordRequest(completionHandler: nil)
      return
    }
    cancel(.userInteractionRequired)
  }

  @available(iOS 26.2, *)
  override func prepareInterface(for request: ASSavePasswordRequest) {
    let site = request.serviceIdentifier.identifier
    show(
      .save(
        AutofillModel.Submitted(
          site: site.contains("://") ? site : "https://\(site)", title: request.title,
          user: request.credential.user, password: request.credential.password)),
      requested: [site])
  }

  @available(iOS 26.2, *)
  override func performWithoutUserInteraction(generatePasswordsRequest request: ASGeneratePasswordsRequest) {
    guard reader.isEnabled else {
      cancel(.failed)
      return
    }
    let rules = request.passwordFieldPasswordRules ?? request.passwordRulesFromQuirks
    extensionContext.completeGeneratePasswordRequest(
      results: [ASGeneratedPassword(kind: .strong, value: NewPassword.make(rules: rules))],
      completionHandler: nil)
  }

  private func isCode(_ request: ASCredentialRequest) -> Bool {
    if #available(iOS 18.0, *) { return request.type == .oneTimeCode }
    return false
  }

  private func show(_ mode: AutofillModel.Mode, requested: [String]) {
    let model = AutofillModel(mode: mode, requested: requested, reader: reader) { [weak self] answer in
      self?.answer(answer)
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

  /// Fill once; the vault leaves memory with the extension.
  private func answer(_ answer: AutofillModel.Answer) {
    switch answer {
    case .login(let login):
      extensionContext.completeRequest(
        withSelectedCredential: ASPasswordCredential(user: login.username, password: login.password))
    case .code(let code):
      guard #available(iOS 18.0, *) else { return cancel(.failed) }
      extensionContext.completeOneTimeCodeRequest(using: ASOneTimeCodeCredential(code: code))
    case .text(let text):
      guard #available(iOS 18.0, *) else { return cancel(.failed) }
      extensionContext.completeRequest(withTextToInsert: text, completionHandler: nil)
    case .saved:
      guard #available(iOS 26.2, *) else { return cancel(.failed) }
      extensionContext.completeSavePasswordRequest(completionHandler: nil)
    }
  }

  private func cancel(_ code: ASExtensionError.Code) {
    extensionContext.cancelRequest(
      withError: NSError(domain: ASExtensionErrorDomain, code: code.rawValue))
  }
}
