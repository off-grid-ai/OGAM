import SwiftUI

private let emerald = Color(red: 16 / 255, green: 185 / 255, blue: 129 / 255)

/// The AutoFill sheet: unlock, then the logins for this site first and every other one by search.
struct AutofillRootView: View {
  @ObservedObject var model: AutofillModel
  let close: () -> Void

  var body: some View {
    NavigationStack {
      content
        .navigationTitle(model.mode == .configuration ? "Off Grid AI" : "Passwords")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: model.mode == .configuration ? .confirmationAction : .cancellationAction) {
            Button(model.mode == .configuration ? "Done" : "Cancel", action: close)
              .accessibilityIdentifier("autofill-close")
          }
        }
    }
    .tint(emerald)
    .task { if model.mode != .configuration { await model.unlock() } }
  }

  @ViewBuilder private var content: some View {
    switch model.phase {
    case .locked:
      if model.mode == .configuration {
        ConfigurationView(model: model)
      } else {
        MessageView(
          symbol: "lock.fill", title: "Vault is locked",
          detail: "Unlock with Face ID or your passcode to fill a password.",
          action: ("Unlock", { Task { await model.unlock() } }))
      }
    case .unlocking:
      ProgressView("Unlocking…").frame(maxWidth: .infinity, maxHeight: .infinity)
    case .ready:
      LoginListView(model: model)
    case .suggestionsOn(let count):
      MessageView(
        symbol: "checkmark.circle.fill", title: "Suggestions are on",
        detail: count == 0
          ? "Save a login with a website in Vault and it shows above the keyboard on that site."
          : "\(count) \(count == 1 ? "login shows" : "logins show") above the keyboard on \(count == 1 ? "its site" : "their sites"). Face ID keeps each one locked until you pick it.",
        action: ("Done", close))
    case .blocked(let blocked):
      BlockedView(blocked: blocked, close: close)
    case .failed:
      MessageView(
        symbol: "exclamationmark.triangle.fill", title: "Vault didn't open",
        detail: "Something went wrong reading your Vault. Try again.",
        action: ("Try again", { Task { await model.unlock() } }))
    }
  }
}

private struct LoginListView: View {
  @ObservedObject var model: AutofillModel

  var body: some View {
    List {
      if let notice = model.notice {
        Label(notice, systemImage: "info.circle").foregroundStyle(.secondary)
      }
      if !model.query.isEmpty {
        Section {
          if model.results.isEmpty {
            Text("Nothing matches \u{201C}\(model.query)\u{201D}").foregroundStyle(.secondary)
          }
          rows(model.results)
        }
      } else {
        if !model.requested.isEmpty {
          Section(model.site.map { "For \($0)" } ?? "For this site") {
            if model.matches.isEmpty {
              Text("No saved login for this site. Pick one below or search.")
                .foregroundStyle(.secondary)
            }
            rows(model.matches)
          }
        }
        if !model.others.isEmpty {
          Section(model.requested.isEmpty ? "Logins" : "Other logins") { rows(model.others) }
        }
        if model.logins.isEmpty {
          Text("No logins in Vault yet. Add one in Off Grid AI.").foregroundStyle(.secondary)
        }
      }
    }
    .searchable(text: $model.query, prompt: "Search logins")
    .accessibilityIdentifier("autofill-list")
  }

  private func rows(_ logins: [VaultLogin]) -> some View {
    ForEach(logins, id: \.id) { login in
      Button { model.pick(login) } label: {
        HStack(spacing: 12) {
          Image(systemName: "key.fill").foregroundStyle(emerald).frame(width: 24)
          VStack(alignment: .leading, spacing: 2) {
            Text(login.title.isEmpty ? (login.urls.first ?? "Login") : login.title)
              .foregroundStyle(.primary)
            if !login.username.isEmpty {
              Text(login.username).font(.subheadline).foregroundStyle(.secondary)
            }
          }
          Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
      }
      .accessibilityIdentifier("autofill-login-\(login.id)")
      .accessibilityLabel(login.title)
    }
  }
}

/// Settings → AutoFill & Passwords → Off Grid AI turned on.
private struct ConfigurationView: View {
  @ObservedObject var model: AutofillModel

  var body: some View {
    MessageView(
      symbol: "key.fill", title: "Off Grid AI fills your passwords",
      detail: "Your logins can show above the keyboard on their sites. Face ID keeps each one locked until you pick it, and nothing leaves this phone.",
      action: ("Turn on suggestions", { Task { await model.unlock() } }))
  }
}

private struct BlockedView: View {
  let blocked: AutofillModel.Blocked
  let close: () -> Void

  var body: some View {
    switch blocked {
    case .notSetUp:
      MessageView(
        symbol: "lock.shield", title: "Set up Vault first",
        detail: "Open Off Grid AI, go to Vault and unlock it once. Your logins then fill here.",
        action: ("Close", close))
    case .notEnabled:
      MessageView(
        symbol: "sparkles", title: "Vault autofill is part of Pro",
        detail: "Open Off Grid AI to turn on Pro. Your logins stay safe in Vault meanwhile.",
        action: ("Close", close))
    case .unreadable:
      MessageView(
        symbol: "exclamationmark.lock", title: "Vault can't be opened",
        detail: "Its key is no longer on this phone. Open Vault in Off Grid AI and choose Start over; logins on your paired devices come back.",
        action: ("Close", close))
    }
  }
}

private struct MessageView: View {
  let symbol: String
  let title: String
  let detail: String
  let action: (String, () -> Void)

  var body: some View {
    VStack(spacing: 16) {
      Image(systemName: symbol).font(.system(size: 44)).foregroundStyle(emerald)
      Text(title).font(.title3.weight(.semibold)).multilineTextAlignment(.center)
      Text(detail).foregroundStyle(.secondary).multilineTextAlignment(.center)
      Button(action.0, action: action.1)
        .buttonStyle(.borderedProminent)
        .controlSize(.large)
        .padding(.top, 8)
        .accessibilityIdentifier("autofill-primary")
    }
    .padding(32)
    .frame(maxWidth: 480, maxHeight: .infinity)
    .frame(maxWidth: .infinity)
  }
}
