import CryptoKit
import Foundation

/// A login's one-time code (RFC 6238), with the same rules as @offgrid/sync's vault-totp.ts: a bare
/// setup key, or an otpauth://totp link with its own algorithm, digits and period.
public enum OneTimeCode {
  private struct Parameters {
    var secret: Data
    var algorithm = "SHA1"
    var digits = 6
    var period = 30
  }

  public static func current(secret: String, at now: Date = Date()) -> String? {
    guard let parameters = parse(secret.trimmingCharacters(in: .whitespacesAndNewlines)) else { return nil }
    var counter = UInt64(now.timeIntervalSince1970 / Double(parameters.period)).bigEndian
    let message = Data(bytes: &counter, count: 8)
    let key = SymmetricKey(data: parameters.secret)
    let mac: [UInt8]
    switch parameters.algorithm {
    case "SHA1": mac = Array(HMAC<Insecure.SHA1>.authenticationCode(for: message, using: key))
    case "SHA256": mac = Array(HMAC<SHA256>.authenticationCode(for: message, using: key))
    case "SHA512": mac = Array(HMAC<SHA512>.authenticationCode(for: message, using: key))
    default: return nil
    }
    let offset = Int(mac[mac.count - 1] & 0x0f)
    let number = mac[offset..<offset + 4].reduce(UInt32(0)) { $0 << 8 | UInt32($1) } & 0x7fff_ffff
    let modulus = (0..<parameters.digits).reduce(UInt32(1)) { value, _ in value * 10 }
    let code = String(number % modulus)
    return String(repeating: "0", count: parameters.digits - code.count) + code
  }

  private static func parse(_ text: String) -> Parameters? {
    guard text.lowercased().hasPrefix("otpauth:") else {
      return base32(text).map { Parameters(secret: $0) }
    }
    guard
      let components = URLComponents(string: text), components.host?.lowercased() == "totp"
    else { return nil }
    var query: [String: String] = [:]
    for item in components.queryItems ?? [] { query[item.name.lowercased()] = item.value ?? "" }
    guard
      let secret = base32(query["secret"] ?? ""),
      let digits = Int(query["digits"] ?? "6"), (6...8).contains(digits),
      let period = Int(query["period"] ?? "30"), (1...3600).contains(period)
    else { return nil }
    return Parameters(
      secret: secret, algorithm: (query["algorithm"] ?? "SHA1").uppercased(), digits: digits, period: period)
  }

  /// RFC 4648 base32; spaces, dashes and padding ignored. nil on any other character, or when empty.
  static func base32(_ text: String) -> Data? {
    let alphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")
    var out = Data()
    var buffer: UInt32 = 0
    var bits = 0
    for character in text.uppercased() where !character.isWhitespace && character != "-" && character != "=" {
      guard let value = alphabet.firstIndex(of: character) else { return nil }
      buffer = (buffer << 5 | UInt32(value)) & 0xffff
      bits += 5
      if bits >= 8 {
        bits -= 8
        out.append(UInt8(buffer >> UInt32(bits) & 0xff))
      }
    }
    return out.isEmpty ? nil : out
  }
}
