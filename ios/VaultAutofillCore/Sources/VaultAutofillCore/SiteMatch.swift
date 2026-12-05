import Foundation

/// Which saved logins fit the site or app asking for one.
///
/// The browser extension matches on eTLD+1 through the Public Suffix List
/// (browser-extension/docs/VAULT_AUTOFILL.md §6). The phone has no list, so it keeps the part of
/// that rule it can decide without one, and never more:
/// - the same host (a leading `www.` ignored) is an exact match, ranked first;
/// - a host that is a subdomain of the other, on a dot boundary, is a related match, ranked after.
///   `accounts.google.com` fits a login for `google.com`, and the other way round;
/// - anything else never matches: `notexample.com` is not `example.com`, and two different
///   `github.io` sites are not each other, because neither is a subdomain of the other;
/// - an IP address matches only itself.
/// Sibling subdomains (`a.example.com` and `b.example.com`) are not offered; search still finds them.
/// The same cases run in the Android tests (match-cases.json), so both phones decide alike.
public enum SiteMatch {
  public enum Kind: Int, Comparable {
    case related = 1
    case exact = 2
    public static func < (a: Kind, b: Kind) -> Bool { a.rawValue < b.rawValue }
  }

  /// The host of a saved URL or a requested site: lowercased, `www.` dropped, no port or path.
  /// A bare `instagram.com` counts as a site. nil for anything that names no host.
  public static func host(of text: String) -> String? {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    let withScheme = trimmed.contains("://") ? trimmed : "https://\(trimmed)"
    guard let components = URLComponents(string: withScheme),
      let scheme = components.scheme?.lowercased(), scheme == "https" || scheme == "http",
      var host = components.host?.lowercased(), !host.isEmpty
    else { return nil }
    if host.hasSuffix(".") { host.removeLast() }
    if host.hasPrefix("www.") { host.removeFirst(4) }
    guard host.contains(".") || host == "localhost" else { return nil }
    return host
  }

  public static func match(saved: String, requested: String) -> Kind? {
    guard let a = host(of: saved), let b = host(of: requested) else { return nil }
    if a == b { return .exact }
    if isIPAddress(a) || isIPAddress(b) { return nil }
    if a.hasSuffix(".\(b)") || b.hasSuffix(".\(a)") { return .related }
    return nil
  }

  /// The best match of any of the login's URLs against any requested site.
  public static func best(urls: [String], requested: [String]) -> Kind? {
    var best: Kind?
    for url in urls {
      for site in requested {
        if let kind = match(saved: url, requested: site), best.map({ kind > $0 }) ?? true {
          best = kind
        }
      }
    }
    return best
  }

  static func isIPAddress(_ host: String) -> Bool {
    if host.contains(":") { return true }
    let parts = host.split(separator: ".", omittingEmptySubsequences: false)
    return parts.count == 4 && parts.allSatisfy { UInt8($0) != nil }
  }
}

extension Array where Element == VaultLogin {
  /// The logins that fit the requested sites: exact matches first, then by title.
  public func matching(_ requested: [String]) -> [VaultLogin] {
    let scored: [(login: VaultLogin, kind: SiteMatch.Kind)] = compactMap { login in
      guard let kind = SiteMatch.best(urls: login.urls, requested: requested) else { return nil }
      return (login, kind)
    }
    let sorted = scored.sorted { a, b in
      if a.kind != b.kind { return a.kind > b.kind }
      return a.login.title.localizedCaseInsensitiveCompare(b.login.title) == .orderedAscending
    }
    return sorted.map { $0.login }
  }

  /// Search by title, username or website, the way the app's Vault list searches.
  public func searching(_ query: String) -> [VaultLogin] {
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !needle.isEmpty else { return self }
    return filter { login in
      ([login.title, login.username] + login.urls).contains {
        $0.range(of: needle, options: [.caseInsensitive, .diacriticInsensitive]) != nil
      }
    }
  }
}
