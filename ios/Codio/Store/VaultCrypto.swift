import Foundation
import CommonCrypto

/// Passcode helpers for the first-launch access lock (AccessLock.swift, lock/README.md): the trimmed, NFC passcode and
/// PBKDF2-HMAC-SHA256 (32-byte key), checked in CI against sync/vector.json's key. The sync passcode's box is Codio's
/// shared core (core/src/vault.rs).
enum VaultCrypto {
    static func normalise(_ p: String) -> String {
        p.trimmingCharacters(in: .whitespacesAndNewlines).precomposedStringWithCanonicalMapping
    }

    static func deriveKey(_ passcode: String, salt: Data, iterations: Int) -> Data? {
        let pass = Array(normalise(passcode).utf8)
        var out = [UInt8](repeating: 0, count: 32)
        let status = salt.withUnsafeBytes { s -> Int32 in
            pass.withUnsafeBufferPointer { p in
                p.baseAddress!.withMemoryRebound(to: Int8.self, capacity: pass.count) { pp in
                    CCKeyDerivationPBKDF(CCPBKDFAlgorithm(kCCPBKDF2), pp, pass.count,
                                         s.bindMemory(to: UInt8.self).baseAddress, salt.count,
                                         CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256), UInt32(iterations), &out, 32)
                }
            }
        }
        return Int(status) == kCCSuccess ? Data(out) : nil
    }
}
