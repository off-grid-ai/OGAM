import SwiftUI

private let emerald = Color(red: 16 / 255, green: 185 / 255, blue: 129 / 255)

/// The AutoFill sheet: unlock, then the logins for this site first and every other one by search.
struct AutofillRootView: View {
  @ObservedObject var model: AutofillModel
  let close: () -> Void

  var body: some View {
    NavigationStack {
      content
        .navigationTitle(title)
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

  private var title: String {
    switch model.mode {
    case .configuration: return "Off Grid AI"
    case .text: return "Cards"
    case .code: return "One-time codes"
    case .save: return "Save to Vault"
    case .pick, .fill: return "Passwords"
    }
  }

  private var lockedDetail: String {
    let what: String
    switch model.mode {
    case .text: what = "fill a card"
    case .code: what = "fill a one-time code"
    case .save: what = "save this login"
    case .pick, .fill, .configuration: what = "fill a password"
    }
    return "Unlock with Face ID or your passcode to \(what)."
  }

  @ViewBuilder private var content: some View {
    switch model.phase {
    case .locked:
      if model.mode == .configuration {
        ConfigurationView(model: model)
      } else {
        MessageView(
          symbol: "lock.fill", title: "Vault is locked",
          detail: lockedDetail,
          action: ("Unlock", { Task { await model.unlock() } }))
      }
    case .unlocking:
      ProgressView("Unlocking…").frame(maxWidth: .infinity, maxHeight: .infinity)
    case .ready:
      switch model.mode {
      case .text: CardListView(model: model)
      case .save(let submitted): SaveLoginView(model: model, submitted: submitted)
      case .pick, .fill, .code, .configuration: LoginListView(model: model)
      }
    case .suggestionsOn(let count):
      MessageView(
        symbol: "checkmark.circle.fill", title: "Suggestions are on",
        detail: count == 0
          ? "Save a login with a website in Vault and it shows above the keyboard on that site."
          : "\(count) \(count == 1 ? "login shows" : "logins show") above the keyboard on \(count == 1 ? "its site" : "their sites"). They fill only while your Vault is unlocked.",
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
          Text(model.isCode ? "No login in Vault has a one-time code yet." : "No logins in Vault yet. Add one in Off Grid AI.")
            .foregroundStyle(.secondary)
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

/// Every card, with each detail one tap from the field the cursor is in. iOS lets no other app fill a
/// whole card at once, so the number, date, code and name go in one by one.
private struct CardListView: View {
  @ObservedObject var model: AutofillModel

  var body: some View {
    List {
      if model.cards.isEmpty {
        Text("No cards in Vault yet. Add one in Off Grid AI.").foregroundStyle(.secondary)
      }
      ForEach(model.cards, id: \.id) { card in
        Section(card.title.isEmpty ? "Card" : card.title) {
          ForEach(card.fields, id: \.label) { field in
            Button { model.pick(field) } label: {
              HStack {
                Text(field.label).foregroundStyle(.primary)
                Spacer(minLength: 12)
                Text(field.shown).font(.body.monospacedDigit()).foregroundStyle(.secondary)
              }
              .contentShape(Rectangle())
            }
            .accessibilityIdentifier("autofill-card-\(field.label)")
            .accessibilityLabel("\(field.label), \(card.title)")
          }
        }
      }
    }
    .accessibilityIdentifier("autofill-cards")
  }
}

/// After signing in somewhere: save the login, or the new password for a saved one. Only a tap saves.
private struct SaveLoginView: View {
  @ObservedObject var model: AutofillModel
  let submitted: AutofillModel.Submitted
  @State private var title: String
  @State private var user: String
  @State private var shown = false

  init(model: AutofillModel, submitted: AutofillModel.Submitted) {
    self.model = model
    self.submitted = submitted
    _title = State(initialValue: submitted.title ?? model.site ?? submitted.site)
    _user = State(initialValue: submitted.user)
  }

  var body: some View {
    switch model.saving {
    case .same(let login):
      MessageView(
        symbol: "checkmark.circle.fill", title: "Already in your Vault",
        detail: "\(login.title.isEmpty ? "This login" : login.title) is saved with this password.",
        action: ("Done", model.done))
    case .update(let login):
      form("Update the password for \(login.title.isEmpty ? login.displayUser : login.title)?", save: "Update password") {
        passwordRow
      }
    case .new:
      form("Save this login in your Vault?", save: "Save") {
        LabeledContent("Title") { TextField("Title", text: $title).multilineTextAlignment(.trailing) }
        LabeledContent("Username") {
          TextField("Username", text: $user)
            .multilineTextAlignment(.trailing)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
        }
        passwordRow
      }
    }
  }

  private var passwordRow: some View {
    LabeledContent("Password") {
      HStack(spacing: 12) {
        Text(shown ? submitted.password : String(repeating: "\u{2022}", count: 10)).font(.body.monospaced())
        Button { shown.toggle() } label: { Image(systemName: shown ? "eye.slash" : "eye") }
          .accessibilityLabel(shown ? "Hide password" : "Show password")
      }
    }
  }

  private func form<Rows: View>(
    _ heading: String, save: String, @ViewBuilder rows: () -> Rows
  ) -> some View {
    Form {
      Section(heading) { rows() }.headerProminence(.increased)
      if let notice = model.notice { Text(notice).foregroundStyle(.red) }
      Button(save) { model.save(title: title, user: user) }
        .frame(maxWidth: .infinity)
        .fontWeight(.semibold)
        .accessibilityIdentifier("autofill-save")
    }
  }
}

/// Settings → AutoFill & Passwords → Off Grid AI turned on.
private struct ConfigurationView: View {
  @ObservedObject var model: AutofillModel

  var body: some View {
    MessageView(
      symbol: "key.fill", title: "Off Grid AI fills your passwords",
      detail: "Your logins can show above the keyboard on their sites. They fill only while your Vault is unlocked, and nothing leaves this phone.",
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
