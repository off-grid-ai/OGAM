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
    case ready([VaultLogin])
    case blocked(Blocked)
    /// The configuration screen, after suggestions were turned on: how many logins iOS now has.
    case suggestionsOn(Int)
    case failed
  }

  enum Mode: Equatable {
    /// The list: a login for the requested sites, or any login by search.
    case pick
    /// QuickType: fill this vault item once Face ID passes.
    case fill(recordId: String)
    /// Settings → AutoFill & Passwords, right after Off Grid AI is turned on.
    case configuration
  }

  @Published private(set) var phase: Phase
  @Published var query = ""
  /// Shown above the list when a QuickType pick no longer exists in the vault.
  @Published private(set) var notice: String?

  let mode: Mode
  let requested: [String]
  private let reader: VaultReader
  private let onPick: (VaultLogin) -> Void

  init(mode: Mode, requested: [String], reader: VaultReader, onPick: @escaping (VaultLogin) -> Void) {
    self.mode = mode
    self.requested = requested
    self.reader = reader
    self.onPick = onPick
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

  var logins: [VaultLogin] {
    if case .ready(let logins) = phase { return logins }
    return []
  }

  var matches: [VaultLogin] { logins.matching(requested) }

  /// Every login that is not already in `matches`, for picking one by hand.
  var others: [VaultLogin] {
    let matched = Set(matches.map(\.id))
    return logins.filter { !matched.contains($0.id) }
  }

  var results: [VaultLogin] { logins.searching(query) }

  /// Face ID (or the passcode), then the logins. Configuration also hands iOS the suggestion list.
  func unlock() async {
    guard phase == .locked || phase == .failed else { return }
    phase = .unlocking
    let reader = self.reader
    do {
      let logins = try await Task.detached(priority: .userInitiated) {
        try reader.logins(allowUI: true, reason: "Fill a password from your Vault")
      }.value
      // Keep the suggestions in step with the vault: a deleted login stops being offered.
      try? await CredentialIdentitySync.replace(with: logins)
      opened(logins)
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

  func pick(_ login: VaultLogin) {
    onPick(login)
  }

  private func opened(_ logins: [VaultLogin]) {
    switch mode {
    case .configuration:
      phase = .suggestionsOn(AutofillIdentities.from(logins.map(AutofillLogin.init)).count)
    case .fill(let recordId):
      if let login = logins.first(where: { $0.id == recordId }) {
        phase = .ready(logins)
        onPick(login)
      } else {
        notice = "That login is no longer in your Vault."
        phase = .ready(logins)
      }
    case .pick:
      phase = .ready(logins)
    }
  }
}
