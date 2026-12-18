import Foundation
import Sodium

/// Opens the phone vault's sealed file: the format `sealVaultSnapshot` in @offgrid/sync writes.
///
/// Envelope `{ v: 1, nonce, box }` (base64), where `box` is NaCl `secretbox` (XSalsa20-Poly1305,
/// tag first) of the JSON `{ v: 1, records }`. tweetnacl's `secretbox` output is byte for byte
/// libsodium's `crypto_secretbox_easy`, so libsodium opens it unchanged.
public enum SealedVaultError: Error, Equatable {
  case notSealedVault
  case wrongKeyLength
  case cannotOpen
  case malformed
}

public enum SealedVault {
  public static let keyBytes = 32
  static let nonceBytes = 24

  /// Every record in the vault, items and tombstones. Throws when the key is wrong or the file changed.
  public static func open(sealed: Data, keyBase64: String) throws -> [VaultRecord] {
    guard let key = Data(base64Encoded: keyBase64) else { throw SealedVaultError.wrongKeyLength }
    return try open(sealed: sealed, key: key)
  }

  public static func open(sealed: Data, key: Data) throws -> [VaultRecord] {
    try json(sealed: sealed, key: key).compactMap(VaultRecord.init(json:))
  }

  /// The vault's records in the app's own shape, with the logins waiting in the inbox laid over them:
  /// for one item, the later copy wins. An inbox file that does not open with this key is left out.
  public static func records(vault: Data, inbox: [Data], keyBase64: String) throws -> [[String: Any]] {
    guard let key = Data(base64Encoded: keyBase64) else { throw SealedVaultError.wrongKeyLength }
    var byId: [String: [String: Any]] = [:]
    let waiting = inbox.flatMap { (try? json(sealed: $0, key: key)) ?? [] }
    for case let record as [String: Any] in try json(sealed: vault, key: key) + waiting {
      guard let id = record["id"] as? String else { continue }
      if let held = byId[id], modifiedAt(held) >= modifiedAt(record) { continue }
      byId[id] = record
    }
    return Array(byId.values)
  }

  static func modifiedAt(_ record: [String: Any]) -> Double {
    (record["modifiedAt"] as? NSNumber)?.doubleValue ?? 0
  }

  private static func json(sealed: Data, key: Data) throws -> [Any] {
    guard key.count == keyBytes else { throw SealedVaultError.wrongKeyLength }
    guard
      let envelope = try? JSONSerialization.jsonObject(with: sealed) as? [String: Any],
      envelope["v"] as? Int == 1,
      let nonceText = envelope["nonce"] as? String,
      let boxText = envelope["box"] as? String,
      let nonce = Data(base64Encoded: nonceText),
      let box = Data(base64Encoded: boxText),
      nonce.count == nonceBytes
    else { throw SealedVaultError.notSealedVault }

    guard
      let opened = Sodium().secretBox.open(
        authenticatedCipherText: Array(box), secretKey: Array(key), nonce: Array(nonce))
    else { throw SealedVaultError.cannotOpen }

    guard
      let body = try? JSONSerialization.jsonObject(with: Data(opened)) as? [String: Any],
      body["v"] as? Int == 1,
      let records = body["records"] as? [Any]
    else { throw SealedVaultError.malformed }
    return records
  }

  /// The same format the other way: what the extension saved, for the app to take in (VaultInboxEntry).
  public static func seal(records: [[String: Any]], keyBase64: String) throws -> Data {
    guard let key = Data(base64Encoded: keyBase64), key.count == keyBytes else {
      throw SealedVaultError.wrongKeyLength
    }
    let body = try JSONSerialization.data(withJSONObject: ["v": 1, "records": records])
    guard
      let sealed: (authenticatedCipherText: [UInt8], nonce: [UInt8]) =
        Sodium().secretBox.seal(message: Array(body), secretKey: Array(key))
    else { throw SealedVaultError.malformed }
    return try JSONSerialization.data(withJSONObject: [
      "v": 1,
      "nonce": Data(sealed.nonce).base64EncodedString(),
      "box": Data(sealed.authenticatedCipherText).base64EncodedString(),
    ])
  }
}
