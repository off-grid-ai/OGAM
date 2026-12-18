import Foundation

/// What saving a login from Safari or another app means for the vault: a new login, a new password
/// for a saved one, or nothing. Same rule as Android's (pro/vault/autofillRequest.ts).
public enum SavedLogin: Equatable {
  case new
  case update(VaultLogin)
  case same(VaultLogin)

  public static func decide(user: String, password: String, site: String, in logins: [VaultLogin]) -> SavedLogin {
    let name = user.trimmingCharacters(in: .whitespaces).lowercased()
    let saved = logins.matching([site]).first {
      $0.username.trimmingCharacters(in: .whitespaces).lowercased() == name
    }
    guard let saved else { return .new }
    return saved.password == password ? .same(saved) : .update(saved)
  }
}

/// A login on its way into the vault: one record in the app's own shape (`VaultSyncRecord`), sealed and
/// left for the app, which holds the only writer of the vault.
public struct VaultInboxEntry {
  public let record: [String: Any]

  /// A new login for the site.
  public init(title: String, user: String, password: String, site: String, now: Date = Date()) {
    self.init(
      id: Self.newId(),
      item: ["kind": "login", "title": title, "username": user, "password": password, "urls": [site]],
      modifiedAt: Self.wholeSeconds(now))
  }

  /// A saved login with a new password: everything else it holds is kept.
  public init?(updating id: String, password: String, in records: [[String: Any]], now: Date = Date()) {
    guard
      let previous = records.first(where: { $0["id"] as? String == id }),
      var item = previous["item"] as? [String: Any]
    else { return nil }
    item["password"] = password
    let before = SealedVault.modifiedAt(previous)
    self.init(
      id: id, item: item,
      // It must win over the copy it replaces, even inside the same second.
      modifiedAt: max(Self.wholeSeconds(now), before + 1000),
      deviceOnly: previous["deviceOnly"] as? Bool == true)
  }

  private init(id: String, item: [String: Any], modifiedAt: Double, deviceOnly: Bool = false) {
    var record: [String: Any] = ["id": id, "modifiedAt": Int(modifiedAt), "deleted": false, "item": item]
    if deviceOnly { record["deviceOnly"] = true }
    self.record = record
  }

  private static func wholeSeconds(_ date: Date) -> Double { floor(date.timeIntervalSince1970) * 1000 }

  /// 16 random bytes in base64, the id every other device makes (`newVaultSyncId`).
  private static func newId() -> String {
    var generator = SystemRandomNumberGenerator()
    return Data((0..<16).map { _ in UInt8.random(in: 0...255, using: &generator) }).base64EncodedString()
  }
}

/// A strong password for a new account: letters, digits and dashes, which almost every site takes,
/// with at least one of each, inside the length the site asks for.
public enum NewPassword {
  public static func make(rules: String? = nil) -> String {
    let length = max(8, min(20, limit("maxlength", in: rules) ?? 20))
    let sets = ["abcdefghijkmnopqrstuvwxyz", "ABCDEFGHJKLMNPQRSTUVWXYZ", "23456789", "-"].map(Array.init)
    let all = sets.flatMap { $0 }
    var generator = SystemRandomNumberGenerator()
    while true {
      let made = (0..<length).map { _ in all.randomElement(using: &generator)! }
      let dashes = made.filter { $0 == "-" }.count
      if sets.allSatisfy({ set in made.contains { set.contains($0) } }), dashes <= 3, made.first != "-", made.last != "-" {
        return String(made)
      }
    }
  }

  /// `maxlength: 16;` in a site's password rules.
  private static func limit(_ name: String, in rules: String?) -> Int? {
    for rule in (rules ?? "").lowercased().split(separator: ";") {
      let parts = rule.split(separator: ":").map { $0.trimmingCharacters(in: .whitespaces) }
      if parts.count == 2, parts[0] == name { return Int(parts[1]) }
    }
    return nil
  }
}
