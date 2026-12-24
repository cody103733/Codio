// Checks the iPhone's passcode key (used by the access lock) against sync/vector.json (run in CI on macOS). The box
// itself is opened and sealed by Codio's shared core, checked by `cargo test` in core/ (vault.rs):
//   swiftc ios/Codio/Store/VaultCrypto.swift sync/main.swift -o /tmp/vault-check && /tmp/vault-check sync/vector.json
import Foundation

let path = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "sync/vector.json"
let v = try! JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: path))) as! [String: Any]
let box = v["box"] as! [String: Any]
let key = VaultCrypto.deriveKey(v["passcode"] as! String, salt: Data(base64Encoded: box["salt"] as! String)!, iterations: box["iter"] as! Int)!
let hex = key.map { String(format: "%02x", $0) }.joined()
guard hex == v["keyHex"] as! String else { print("key mismatch: \(hex)"); exit(1) }
print("passcode key OK")
