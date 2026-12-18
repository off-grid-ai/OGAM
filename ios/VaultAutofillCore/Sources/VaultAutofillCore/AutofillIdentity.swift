import Foundation

/// A login as the app hands it to iOS for the QuickType bar: who and where, never the password.
/// The JS side builds these (`toAutofillLogins`) and drops every secret before they cross over.
public struct AutofillLogin: Equatable {
  public let id: String
  public let title: String
  public let username: String
  public let urls: [String]
  /// It has a one-time code, so a code box on its site can offer it.
  public let hasCode: Bool

  public init(id: String, title: String, username: String, urls: [String], hasCode: Bool = false) {
    self.id = id
    self.title = title
    self.username = username
    self.urls = urls
    self.hasCode = hasCode
  }

  /// From the bridge: `{ id, title, username, urls, hasCode }`. Anything else in the object is ignored, so a
  /// password could not reach the identity store even if one were sent.
  public init?(bridge value: Any) {
    guard let object = value as? [String: Any], let id = object["id"] as? String, !id.isEmpty else {
      return nil
    }
    self.init(
      id: id,
      title: object["title"] as? String ?? "",
      username: object["username"] as? String ?? "",
      urls: (object["urls"] as? [Any])?.compactMap { $0 as? String } ?? [],
      hasCode: object["hasCode"] as? Bool == true)
  }

  public init(_ login: VaultLogin) {
    self.init(
      id: login.id, title: login.title, username: login.username, urls: login.urls,
      hasCode: login.totpSecret != nil)
  }
}

/// One entry of the system's credential identity store: a site, a name to show, and the vault item
/// id that fills it. Built without AuthenticationServices so it is testable anywhere; the app and
/// the extension turn it into an `ASPasswordCredentialIdentity`.
public struct AutofillIdentity: Equatable, Hashable {
  /// The site, as a domain the system matches (`instagram.com`).
  public let domain: String
  /// What QuickType shows: the username, or the title when there is none.
  public let user: String
  /// The vault item id, handed back when the person picks it.
  public let recordId: String
  /// This entry fills the login's one-time code, not its password.
  public var isCode = false
}

public enum AutofillIdentities {
  /// One identity per login per site (and one for its code, when it has one), in a stable order. Logins with no usable website are left out:
  /// the system can only suggest by site, and the extension's list still shows them on search.
  public static func from(_ logins: [AutofillLogin]) -> [AutofillIdentity] {
    var seen = Set<AutofillIdentity>()
    var out: [AutofillIdentity] = []
    for login in logins {
      let user = login.username.isEmpty ? login.title : login.username
      guard !user.isEmpty else { continue }
      for url in login.urls {
        guard let domain = SiteMatch.host(of: url) else { continue }
        let identity = AutofillIdentity(domain: domain, user: user, recordId: login.id)
        if seen.insert(identity).inserted { out.append(identity) }
        guard login.hasCode else { continue }
        let code = AutofillIdentity(domain: domain, user: user, recordId: login.id, isCode: true)
        if seen.insert(code).inserted { out.append(code) }
      }
    }
    return out
  }
}
