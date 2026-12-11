import Foundation

/// One record of the phone vault, as @offgrid/sync's `VaultSyncRecord` writes it. AutoFill only
/// reads logins; every other kind (notes, cards, identities, one-time codes) is kept as `.other`
/// so a count or a check never mistakes it for a login.
public struct VaultRecord: Equatable {
  public enum Content: Equatable {
    /// A deletion. It wins over the item, so a deleted login never fills.
    case deleted
    case login(VaultLogin)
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

  init?(json value: Any) {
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
      content: .login(VaultLogin(id: id, title: title, username: username, password: password, urls: urls)),
      deviceOnly: deviceOnly)
  }
}

public struct VaultLogin: Equatable {
  public let id: String
  public let title: String
  public let username: String
  public let password: String
  public let urls: [String]

  public init(id: String, title: String, username: String, password: String, urls: [String]) {
    self.id = id
    self.title = title
    self.username = username
    self.password = password
    self.urls = urls
  }

  /// What the list and the keyboard bar show for it: the username, or the title when it has none.
  public var displayUser: String { username.isEmpty ? title : username }
}

extension Array where Element == VaultRecord {
  /// The live logins, tombstones left out, sorted by title the way the app's list is.
  public var logins: [VaultLogin] {
    compactMap { record -> VaultLogin? in
      if case .login(let login) = record.content { return login }
      return nil
    }
    .sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
  }
}
