import Foundation

/// One unlock lasts for days: the copy of the vault's key the app keeps meanwhile
/// (pro/vault/phoneVaultHold.ts), read here so AutoFill does not ask again. It is removed on Lock,
/// sign-out and a password change, and is worth nothing once its time is over.
public struct VaultHold: Equatable {
  public let key: String
  /// Epoch milliseconds.
  public let since: Double
  public let until: Double

  public init?(_ data: Data) {
    guard
      let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      object["v"] as? Int == 1,
      let key = object["key"] as? String, !key.isEmpty,
      let since = (object["since"] as? NSNumber)?.doubleValue,
      let until = (object["until"] as? NSNumber)?.doubleValue
    else { return nil }
    self.key = key
    self.since = since
    self.until = until
  }

  /// A clock set back before the unlock does not stretch it.
  public func isAlive(at now: Date) -> Bool {
    let time = now.timeIntervalSince1970 * 1000
    return since <= time && time < until
  }
}
