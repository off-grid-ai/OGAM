import Combine
import Foundation

/// What the AutoFill extension's screen shows, and what each tap does. The view controller owns the
/// system calls (complete, cancel); this owns the vault and the flow.
@MainActor
final class AutofillModel: ObservableObject {
  enum Blocked: Equatable {
    /// No vault yet: it is made the first time Vault opens in the app.
    case notSetUp
    /// Vault autofill is part of Pro, and Pro is not active on this phone.
    case notEnabled
    /// The vault's key is gone (the app was reinstalled): only Start over in the app helps.
    case unreadable
  }

  enum Phase: Equatable {
    case locked
    case unlocking
    case ready
    case blocked(Blocked)
    /// The configuration screen, after suggestions were turned on: how many logins iOS now has.
    case suggestionsOn(Int)
    case failed
  }

  /// A login another app or site offers for saving.
  struct Submitted: Equatable {
    let site: String
    let title: String?
    let user: String
    let password: String
  }

  /// What a tap gives the other app. `saved` gives nothing back: the login went into the vault.
  enum Answer {
    case login(VaultLogin)
    case code(String)
    case text(String)
    case saved
  }

  enum Mode: Equatable {
    /// The list: a login for the requested sites, or any login by search.
    case pick
    /// QuickType: fill this vault item once the vault is open.
    case fill(recordId: String)
    /// A one-time code box: a login with a code, or (QuickType) this one.
    case code(recordId: String?)
    /// The text menu's AutoFill: one detail of a card, put where the cursor is.
    case text
    /// Keep what the person just signed in with.
    case save(Submitted)
    /// Settings → AutoFill & Passwords, right after Off Grid AI is turned on.
    case configuration
  }

  @Published private(set) var phase: Phase
  @Published var query = ""
  /// Shown above the list when a QuickType pick no longer exists in the vault.
  @Published private(set) var notice: String?

  let mode: Mode
  let requested: [String]
  private(set) var logins: [VaultLogin] = []
  private(set) var cards: [VaultCard] = []
  /// For saving: a new login, a new password for a saved one, or nothing new.
  private(set) var saving: SavedLogin = .new
  private let reader: VaultReader
  private let answer: (Answer) -> Void
  private var vault: OpenedVault?

  init(mode: Mode, requested: [String], reader: VaultReader, answer: @escaping (Answer) -> Void) {
    self.mode = mode
    self.requested = requested
    self.reader = reader
    self.answer = answer
    if !reader.isEnabled {
      phase = .blocked(.notEnabled)
    } else if !reader.isSetUp {
      phase = .blocked(.notSetUp)
    } else {
      phase = .locked
    }
  }

  /// The site being filled, for headings: `instagram.com`.
  var site: String? { requested.lazy.compactMap(SiteMatch.host(of:)).first }

  var isCode: Bool {
    if case .code = mode { return true }
    return false
  }

  var matches: [VaultLogin] { logins.matching(requested) }

  /// Every login that is not already in `matches`, for picking one by hand.
  var others: [VaultLogin] {
    let matched = Set(matches.map(\.id))
    return logins.filter { !matched.contains($0.id) }
  }

  var results: [VaultLogin] { logins.searching(query) }

  /// Open the vault, asking for Face ID or the passcode unless an earlier unlock still lasts.
  /// Configuration also hands iOS the suggestion list.
  func unlock() async {
    guard phase == .locked || phase == .failed else { return }
    phase = .unlocking
    let reader = self.reader
    let reason = reason
    do {
      let opened = try await Task.detached(priority: .userInitiated) {
        try reader.open(allowUI: true, reason: reason)
      }.value
      let items = opened.items
      vault = opened
      logins = items.logins
      cards = items.cards
      // Keep the suggestions in step with the vault: a deleted login stops being offered.
      try? await CredentialIdentitySync.replace(with: logins)
      ready()
    } catch VaultReadError.cancelled {
      phase = .locked
    } catch VaultReadError.notSetUp {
      phase = .blocked(.notSetUp)
    } catch VaultReadError.notEnabled {
      phase = .blocked(.notEnabled)
    } catch VaultReadError.unreadable {
      phase = .blocked(.unreadable)
    } catch {
      phase = .failed
    }
  }

  private var reason: String {
    switch mode {
    case .save: return "Save this login in your Vault"
    case .text: return "Fill a card from your Vault"
    case .code: return "Fill a one-time code from your Vault"
    case .pick, .fill, .configuration: return "Fill a password from your Vault"
    }
  }

  func pick(_ login: VaultLogin) {
    guard case .code = mode else {
      answer(.login(login))
      return
    }
    if let code = login.totpSecret.flatMap({ OneTimeCode.current(secret: $0) }) {
      answer(.code(code))
    } else {
      notice = "That setup key cannot be read. Edit it in Vault."
    }
  }

  func pick(_ field: VaultCard.Field) {
    answer(.text(field.value))
  }

  /// Saving happens on this tap and never before it.
  func save(title: String, user: String) {
    guard case .save(let submitted) = mode, let vault else { return }
    let entry: VaultInboxEntry?
    if case .update(let login) = saving {
      entry = VaultInboxEntry(updating: login.id, password: submitted.password, in: vault.records)
    } else {
      entry = VaultInboxEntry(
        title: title, user: user, password: submitted.password, site: submitted.site)
    }
    do {
      guard let entry else { throw VaultReadError.unreadable }
      try reader.save(entry, in: vault)
      // Suggested above the keyboard from now on, not only after the app takes it in.
      let saved = [entry.record].compactMap(VaultRecord.init(json:)).logins
      let suggested = logins.filter { login in !saved.contains { $0.id == login.id } } + saved
      Task {
        try? await CredentialIdentitySync.replace(with: suggested)
        answer(.saved)
      }
    } catch {
      notice = "Not saved. Try again."
    }
  }

  func done() {
    answer(.saved)
  }

  private func ready() {
    phase = .ready
    switch mode {
    case .configuration:
      let shown = AutofillIdentities.from(logins.map(AutofillLogin.init)).filter { !$0.isCode }
      phase = .suggestionsOn(shown.count)
    case .fill(let recordId):
      fill(recordId)
    case .code(let recordId):
      // Only a login with a code has anything for this box.
      logins = logins.filter { $0.totpSecret != nil }
      if let recordId { fill(recordId) }
    case .save(let submitted):
      saving = SavedLogin.decide(
        user: submitted.user, password: submitted.password, site: submitted.site, in: logins)
    case .pick, .text:
      break
    }
  }

  private func fill(_ recordId: String) {
    if let login = logins.first(where: { $0.id == recordId }) {
      pick(login)
    } else {
      notice = "That login is no longer in your Vault."
    }
  }
}
