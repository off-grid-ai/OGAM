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
    return records.compactMap(VaultRecord.init(json:))
  }
}
