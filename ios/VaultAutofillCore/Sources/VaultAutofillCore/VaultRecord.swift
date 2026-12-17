import Foundation

/// One record of the phone vault, as @offgrid/sync's `VaultSyncRecord` writes it. AutoFill reads
/// logins and cards; every other kind (notes, identities, API keys, files) is kept as `.other` so a
/// count or a check never mistakes it for one of them.
public struct VaultRecord: Equatable {
  public enum Content: Equatable {
    /// A deletion. It wins over the item, so a deleted login never fills.
    case deleted
    case login(VaultLogin)
    case card(VaultCard)
    case other
  }

  public let id: String
  public let content: Content
  /// Kept on this phone only. It still fills here, as it shows in the app.
  public let deviceOnly: Bool

  public init(id: String, content: Content, deviceOnly: Bool = false) {
    self.id = id
    self.content = content
    self.deviceOnly = deviceOnly
  }

  public init?(json value: Any) {
    guard
      let record = value as? [String: Any],
      let id = record["id"] as? String, !id.isEmpty,
      let deleted = record["deleted"] as? Bool
    else { return nil }
    let deviceOnly = record["deviceOnly"] as? Bool == true
    if deleted {
      self.init(id: id, content: .deleted, deviceOnly: deviceOnly)
      return
    }
    guard let item = record["item"] as? [String: Any], let kind = item["kind"] as? String else {
      return nil
    }
    if kind == "card", let card = VaultCard(id: id, json: item) {
      self.init(id: id, content: .card(card), deviceOnly: deviceOnly)
      return
    }
    guard kind == "login" else {
      self.init(id: id, content: .other, deviceOnly: deviceOnly)
      return
    }
    guard
      let title = item["title"] as? String,
      let username = item["username"] as? String,
      let password = item["password"] as? String
    else { return nil }
    let urls = (item["urls"] as? [Any])?.compactMap { $0 as? String } ?? []
    self.init(
      id: id,
      content: .login(
        VaultLogin(
          id: id, title: title, username: username, password: password, urls: urls,
          totpSecret: (item["totpSecret"] as? String).flatMap { $0.isEmpty ? nil : $0 })),
      deviceOnly: deviceOnly)
  }
}

public struct VaultLogin: Equatable {
  public let id: String
  public let title: String
  public let username: String
  public let password: String
  public let urls: [String]
  /// The setup key or link its one-time codes come from.
  public let totpSecret: String?

  public init(
    id: String, title: String, username: String, password: String, urls: [String], totpSecret: String? = nil
  ) {
    self.id = id
    self.title = title
    self.username = username
    self.password = password
    self.urls = urls
    self.totpSecret = totpSecret
  }

  /// What the list and the keyboard bar show for it: the username, or the title when it has none.
  public var displayUser: String { username.isEmpty ? title : username }
}

/// A payment card. iOS lets no other app fill one at the payment field, so its details are inserted one
/// at a time (`fields`).
public struct VaultCard: Equatable {
  public struct Field: Equatable {
    public let label: String
    public let value: String
    /// What the list shows: never the full number or the security code.
    public let shown: String
  }

  public let id: String
  public let title: String
  public let cardholder: String
  public let number: String
  public let expMonth: Int
  public let expYear: Int
  public let cvv: String

  init?(id: String, json item: [String: Any]) {
    guard let title = item["title"] as? String, let number = item["number"] as? String, !number.isEmpty else {
      return nil
    }
    self.id = id
    self.title = title
    self.number = number
    cardholder = item["cardholder"] as? String ?? ""
    expMonth = (item["expMonth"] as? NSNumber)?.intValue ?? 0
    expYear = (item["expYear"] as? NSNumber)?.intValue ?? 0
    cvv = item["cvv"] as? String ?? ""
  }

  public var lastDigits: String { String(number.suffix(4)) }

  public var expiry: String {
    guard (1...12).contains(expMonth), expYear > 0 else { return "" }
    return String(format: "%02d/%02d", expMonth, expYear % 100)
  }

  /// In the order payment forms ask for them. An empty one is left out.
  public var fields: [Field] {
    [
      Field(label: "Card number", value: number, shown: "\u{2022}\u{2022}\u{2022}\u{2022} \(lastDigits)"),
      Field(label: "Expiry date", value: expiry, shown: expiry),
      Field(label: "Security code", value: cvv, shown: "\u{2022}\u{2022}\u{2022}"),
      Field(label: "Name on card", value: cardholder, shown: cardholder),
    ].filter { !$0.value.isEmpty }
  }
}

extension Array where Element == VaultRecord {
  /// The cards, sorted by title the way the app's list is.
  public var cards: [VaultCard] {
    compactMap { record -> VaultCard? in
      if case .card(let card) = record.content { return card }
      return nil
    }
    .sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
  }

  /// The live logins, tombstones left out, sorted by title the way the app's list is.
  public var logins: [VaultLogin] {
    compactMap { record -> VaultLogin? in
      if case .login(let login) = record.content { return login }
      return nil
    }
    .sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
  }
}
