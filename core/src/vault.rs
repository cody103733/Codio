//! Sync passcode (SYNC.md): the box of private settings kept in the hidden library entry `codio:vault`.
//!
//! The format is the one every app has written since 2026-11-17, so boxes made by older versions still open and older
//! versions can still open what this writes: PBKDF2-HMAC-SHA256 of the trimmed, NFC passcode (32 bytes), then
//! AES-256-GCM with a 12-byte nonce and the 16-byte tag after the ciphertext. `sync/vector.json` is checked in the
//! tests below.
//!
//! The apps keep the network calls, their storage and the random bytes (salt and nonce come in from the app's own
//! secure random source); everything else is here: the passcode rule, the key, locking and unlocking, the merge rules
//! and the shape of the hidden entry.

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use hmac::{Hmac, Mac};
use serde_json::{json, Map, Value};
use sha2::Sha256;
use unicode_normalization::UnicodeNormalization;

pub const VAULT_ID: &str = "codio:vault";
/// The old unlocked TMDB entry, emptied by every write.
pub const LEGACY_TMDB_ID: &str = "codio:tmdb";
pub const ITERATIONS: u32 = 600_000;
pub const MIN_PASSCODE: usize = 6;
/// The synced items, in the order they are merged.
pub const NAMES: [&str; 6] = ["tmdbKey", "musicAddons", "listenBrainz", "musicBrainzServer", "lastfmKey", "ratings"];

// ---------------------------------------------------------------- the passcode and its key

/// Leading and trailing spaces trimmed, Unicode NFC (as `String.normalize('NFC')`, `Normalizer.Form.NFC` and
/// `precomposedStringWithCanonicalMapping` gave it).
pub fn normalise(passcode: &str) -> String {
    trim_js(passcode).nfc().collect()
}

/// JavaScript's `trim()`: White_Space plus the BOM. Java's `trim()` (only <= U+0020) and Swift's
/// `.whitespacesAndNewlines` differ on rare characters; a passcode starting or ending with one of those is not
/// realistic, and the stored key (not the passcode) is what devices keep.
fn trim_js(s: &str) -> &str {
    s.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}

/// Why this passcode can't be used, or None. The length counts UTF-16 units, as the apps always did.
pub fn passcode_problem(passcode: &str) -> Option<String> {
    let n = normalise(passcode).encode_utf16().count();
    if n < MIN_PASSCODE {
        Some(format!("Use at least {MIN_PASSCODE} characters"))
    } else {
        None
    }
}

/// PBKDF2-HMAC-SHA256, one 32-byte block.
pub fn derive_key(passcode: &str, salt: &[u8], iterations: u32) -> [u8; 32] {
    let pass = normalise(passcode);
    let keyed = <Hmac<Sha256> as Mac>::new_from_slice(pass.as_bytes()).expect("HMAC takes any key length");
    let mut mac = keyed.clone();
    mac.update(salt);
    mac.update(&[0, 0, 0, 1]);
    let mut u: [u8; 32] = mac.finalize().into_bytes().into();
    let mut out = u;
    for _ in 1..iterations.max(1) {
        let mut mac = keyed.clone();
        mac.update(&u);
        u = mac.finalize().into_bytes().into();
        for (o, x) in out.iter_mut().zip(u.iter()) {
            *o ^= x;
        }
    }
    out
}

fn b64(bytes: &[u8]) -> String {
    base64::encode(bytes)
}

/// Standard base64; line breaks and spaces (which Android's Base64.DEFAULT accepted) are skipped.
fn unb64(text: &str) -> Option<Vec<u8>> {
    let clean: String = text.chars().filter(|c| !c.is_whitespace()).collect();
    base64::decode(clean).ok()
}

fn key_of(v: &Value) -> Option<[u8; 32]> {
    let raw = unb64(v.as_str()?)?;
    raw.try_into().ok()
}

// ---------------------------------------------------------------- the box

/// Locks `items` into a box. `iv` must be 12 fresh random bytes from the app.
pub fn seal(key: &[u8; 32], salt: &str, iter: u32, items: &Value, iv: &[u8]) -> Result<Value, String> {
    if iv.len() != 12 {
        return Err("the nonce must be 12 bytes".into());
    }
    let plain = serde_json::to_vec(&json!({ "v": 1, "items": items })).map_err(|e| e.to_string())?;
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "bad key".to_string())?;
    let data = cipher.encrypt(Nonce::from_slice(iv), plain.as_slice()).map_err(|_| "could not lock the box".to_string())?;
    Ok(json!({ "v": 1, "kdf": "pbkdf2-sha256", "iter": iter, "salt": salt, "iv": b64(iv), "data": b64(&data) }))
}

/// The items in the box, or None when this key doesn't open it (or the box is damaged).
pub fn open(key: &[u8; 32], box_: &Value) -> Option<Value> {
    let iv = unb64(box_.get("iv")?.as_str()?)?;
    let data = unb64(box_.get("data")?.as_str()?)?;
    if iv.len() != 12 || data.len() < 16 {
        return None;
    }
    let cipher = Aes256Gcm::new_from_slice(key).ok()?;
    let plain = cipher.decrypt(Nonce::from_slice(&iv), data.as_slice()).ok()?;
    let o: Value = serde_json::from_slice(&plain).ok()?;
    Some(match o.get("items") {
        Some(Value::Object(m)) => Value::Object(m.clone()),
        _ => json!({}),
    })
}

/// A box read from the hidden entry's `name`, or None when the text is not one.
pub fn box_from_text(text: &str) -> Option<Value> {
    if text.is_empty() {
        return None;
    }
    let b: Value = serde_json::from_str(text).ok()?;
    let ok = ["salt", "iv", "data"].iter().all(|k| b.get(*k).map_or(false, Value::is_string));
    ok.then_some(b)
}

/// The box in a `datastoreGet` answer, or None when the account has none yet.
pub fn box_from_answer(answer: &Value) -> Option<Value> {
    let list = answer.get("result")?.as_array()?;
    let item = list.iter().find(|i| i.get("_id").and_then(Value::as_str) == Some(VAULT_ID))?;
    box_from_text(item.get("name").and_then(Value::as_str).unwrap_or(""))
}

/// The `datastoreGet` body that reads the box.
pub fn read_request(auth_key: &str) -> Value {
    json!({ "authKey": auth_key, "collection": "libraryItem", "ids": [VAULT_ID], "all": false })
}

fn hidden_item(id: &str, name: &str, now: f64) -> Value {
    let t = crate::library::iso(now);
    json!({
        "_id": id, "name": name, "type": "other", "poster": null, "posterShape": "poster", "removed": true, "temp": true,
        "_ctime": t, "_mtime": t,
        "state": { "lastWatched": null, "timeWatched": 0, "timeOffset": 0, "overallTimeWatched": 0, "timesWatched": 0,
                   "flaggedWatched": 0, "duration": 0, "video_id": null, "watched": null, "noNotif": true },
        "behaviorHints": { "defaultVideoId": null, "featuredVideoId": null, "hasScheduledVideos": false },
    })
}

/// The `datastorePut` body that saves the box and empties the old unlocked TMDB entry.
pub fn write_request(auth_key: &str, box_: &Value, now: f64) -> Value {
    let name = serde_json::to_string(box_).unwrap_or_default();
    json!({
        "authKey": auth_key, "collection": "libraryItem",
        "changes": [hidden_item(VAULT_ID, &name, now), hidden_item(LEGACY_TMDB_ID, "", now)],
    })
}

// ---------------------------------------------------------------- merging (SYNC.md "Merging")

fn addon_list(v: &Value) -> Vec<Value> {
    v.as_array()
        .map(|a| {
            a.iter()
                .filter(|o| o.get("url").and_then(Value::as_str).map_or(false, |u| !u.is_empty()) && o.get("manifest").map_or(false, Value::is_object))
                .cloned()
                .collect()
        })
        .unwrap_or_default()
}

/// An item's fingerprint: the addon links in order, the ListenBrainz token, a hash of the ratings, the trimmed text otherwise.
pub fn print(name: &str, v: &Value) -> String {
    match name {
        "musicAddons" => addon_list(v).iter().map(|a| a["url"].as_str().unwrap_or("")).collect::<Vec<_>>().join("\n"),
        "listenBrainz" => v.get("token").and_then(Value::as_str).unwrap_or("").to_string(),
        "ratings" => crate::rating::print(v),
        _ => v.as_str().map(|s| trim_js(s).to_string()).unwrap_or_default(),
    }
}

fn join(name: &str, remote: &Value, local: &Value) -> Value {
    if name == "musicAddons" {
        let mut out = addon_list(remote);
        for a in addon_list(local) {
            if !out.iter().any(|r| r["url"] == a["url"]) {
                out.push(a);
            }
        }
        return Value::Array(out);
    }
    if print(name, remote).is_empty() {
        local.clone()
    } else {
        remote.clone()
    }
}

/// The fingerprints of this device's values.
pub fn prints(local: &Value) -> Map<String, Value> {
    NAMES.iter().map(|n| (n.to_string(), json!(print(n, local.get(*n).unwrap_or(&Value::Null))))).collect()
}

/// Did something change here since this device and the account last agreed? (`before` null: never agreed.)
pub fn changed_here(local: &Value, before: &Value) -> bool {
    let Some(b) = before.as_object() else { return true };
    prints(local).iter().any(|(n, p)| b.get(n) != Some(p))
}

/// One sync: this device's values (`local`, by item name), the opened box (`remote`, null when the account has no box
/// yet), and what each item looked like when they last agreed (`before`, null the first time). Returns
/// `{items, apply, prints, write}`: the items to lock into the box, the values this device must take, the new
/// fingerprints to remember, and whether the box must be written.
pub fn merge(local: &Value, remote: &Value, before: &Value, now: f64) -> Value {
    let had_box = remote.is_object();
    let empty = Map::new();
    let remote = remote.as_object().unwrap_or(&empty);
    let before = before.as_object().unwrap_or(&empty);
    let mut items = remote.clone();
    let mut apply = Map::new();
    let mut prints = Map::new();
    let mut write = !had_box;
    for n in NAMES {
        let local_v = local.get(n).cloned().unwrap_or(Value::Null);
        let r = remote.get(n).filter(|r| r.is_object());
        let rv = r.map(|r| r.get("value").cloned().unwrap_or(Value::Null));
        let r_at = r.and_then(|r| r.get("at")).and_then(Value::as_f64).unwrap_or(now);
        let (value, at) = match (&rv, before.get(n)) {
            (None, _) => (local_v.clone(), now),
            // Every rating has its own time: always the newest of each, whichever device it was given on.
            (Some(rv), _) if n == "ratings" => {
                let v = crate::rating::join(rv, &local_v);
                let at = if print(n, &v) == print(n, rv) { r_at } else { now };
                (v, at)
            }
            (Some(rv), None) => {
                let v = join(n, rv, &local_v);
                let at = if print(n, &v) == print(n, rv) { r_at } else { now };
                (v, at)
            }
            (Some(_), Some(b)) if Some(print(n, &local_v).as_str()) != b.as_str() => (local_v.clone(), now),
            (Some(rv), Some(_)) => (rv.clone(), r_at),
        };
        if print(n, &value) != print(n, &local_v) {
            apply.insert(n.to_string(), value.clone());
        }
        if rv.as_ref().map_or(true, |rv| print(n, &value) != print(n, rv)) {
            write = true;
        }
        prints.insert(n.to_string(), json!(print(n, &value)));
        items.insert(n.to_string(), json!({ "value": value, "at": at }));
    }
    json!({ "items": items, "apply": apply, "prints": prints, "write": write })
}

// ---------------------------------------------------------------- the JSON calls (ffi.rs)

fn salt_arg(v: &Value) -> Result<Vec<u8>, String> {
    unb64(v.as_str().unwrap_or("")).filter(|s| !s.is_empty()).ok_or_else(|| "salt missing".to_string())
}

fn iter_arg(v: &Value) -> u32 {
    v.as_u64().filter(|n| *n > 0 && *n <= u32::MAX as u64).map(|n| n as u32).unwrap_or(ITERATIONS)
}

/// `vaultKey {passcode, salt, iter}` -> `{key}` (base64), or `{problem}` (a message to show) for a passcode that's
/// too short.
pub fn call_key(a: &Value) -> Result<Value, String> {
    let passcode = a["passcode"].as_str().unwrap_or("");
    if let Some(p) = passcode_problem(passcode) {
        return Ok(json!({ "problem": p }));
    }
    let salt = salt_arg(&a["salt"])?;
    Ok(json!({ "key": b64(&derive_key(passcode, &salt, iter_arg(&a["iter"]))) }))
}

/// `vaultSeal {key, salt, iter, items, iv}` -> the box.
pub fn call_seal(a: &Value) -> Result<Value, String> {
    let key = key_of(&a["key"]).ok_or("key missing")?;
    let iv = unb64(a["iv"].as_str().unwrap_or("")).ok_or("nonce missing")?;
    let salt = a["salt"].as_str().ok_or("salt missing")?;
    let items = if a["items"].is_object() { a["items"].clone() } else { json!({}) };
    seal(&key, salt, iter_arg(&a["iter"]), &items, &iv)
}

/// `vaultOpen {key, box, salt?}` -> the items, or null when the key doesn't open it (or the box was locked under
/// another salt, i.e. the passcode was changed on another device).
pub fn call_open(a: &Value) -> Value {
    let Some(key) = key_of(&a["key"]) else { return Value::Null };
    let b = match &a["box"] {
        Value::String(s) => box_from_text(s),
        v @ Value::Object(_) => Some(v.clone()),
        _ => None,
    };
    let Some(b) = b else { return Value::Null };
    if let Some(salt) = a["salt"].as_str() {
        if b.get("salt").and_then(Value::as_str) != Some(salt) {
            return Value::Null;
        }
    }
    open(&key, &b).unwrap_or(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vector() -> Value {
        serde_json::from_str(include_str!("../../sync/vector.json")).unwrap()
    }

    fn hex(b: &[u8]) -> String {
        b.iter().map(|x| format!("{x:02x}")).collect()
    }

    #[test]
    fn opens_the_shared_vector() {
        let v = vector();
        let b = &v["box"];
        let salt = unb64(b["salt"].as_str().unwrap()).unwrap();
        let key = derive_key(v["passcode"].as_str().unwrap(), &salt, b["iter"].as_u64().unwrap() as u32);
        assert_eq!(hex(&key), v["keyHex"].as_str().unwrap());
        let items = open(&key, b).expect("vector opens");
        let plain: Value = serde_json::from_str(v["plain"].as_str().unwrap()).unwrap();
        assert_eq!(items, plain["items"]);
        // Sealing again with the vector's nonce gives the same bytes the other apps made.
        let iv = unb64(b["iv"].as_str().unwrap()).unwrap();
        let again = seal(&key, b["salt"].as_str().unwrap(), 600_000, &plain["items"], &iv).unwrap();
        assert_eq!(open(&key, &again).unwrap(), plain["items"]);
    }

    #[test]
    fn wrong_key_or_salt_does_not_open() {
        let v = vector();
        let mut key = [7u8; 32];
        assert!(open(&key, &v["box"]).is_none());
        let salt = unb64(v["box"]["salt"].as_str().unwrap()).unwrap();
        key = derive_key(v["passcode"].as_str().unwrap(), &salt, 600_000);
        let k = b64(&key);
        assert!(!call_open(&json!({"key": k, "box": v["box"]})).is_null());
        assert!(call_open(&json!({"key": k, "box": v["box"], "salt": "AAAA"})).is_null());
        // The box as text, as it is in the hidden entry.
        let text = serde_json::to_string(&v["box"]).unwrap();
        assert!(!call_open(&json!({"key": k, "box": text})).is_null());
    }

    #[test]
    fn passcode_rules() {
        assert_eq!(normalise("  a\u{0301}bc  "), "ábc");
        assert!(passcode_problem("  12345 ").is_some());
        assert!(passcode_problem("123456").is_none());
        let r = call_key(&json!({"passcode": "abc", "salt": "AQID"})).unwrap();
        assert!(r["problem"].is_string());
        // Same key whether the accent is composed or not.
        let a = call_key(&json!({"passcode": "caf\u{e9}-123", "salt": "AQID", "iter": 1000})).unwrap();
        let b = call_key(&json!({"passcode": " cafe\u{0301}-123", "salt": "AQID", "iter": 1000})).unwrap();
        assert_eq!(a["key"], b["key"]);
    }

    #[test]
    fn box_round_trip_through_calls() {
        let key = b64(&[1u8; 32]);
        let items = json!({"tmdbKey": {"value": "k", "at": 1}, "future": {"value": [1, 2], "at": 2}});
        let b = call_seal(&json!({"key": key, "salt": "AQID", "iter": 600000, "items": items, "iv": b64(&[9u8; 12])})).unwrap();
        assert_eq!(b["kdf"], "pbkdf2-sha256");
        assert_eq!(b["iter"], 600000);
        assert_eq!(call_open(&json!({"key": key, "box": b, "salt": "AQID"})), items);
        assert!(call_seal(&json!({"key": key, "salt": "AQID", "items": items, "iv": b64(&[9u8; 8])})).is_err());
    }

    #[test]
    fn hidden_entry() {
        let b = json!({"v": 1, "salt": "s", "iv": "i", "data": "d"});
        let put = write_request("AUTH", &b, 0.0);
        assert_eq!(put["changes"][0]["_id"], VAULT_ID);
        assert_eq!(put["changes"][0]["removed"], true);
        assert_eq!(put["changes"][1]["_id"], LEGACY_TMDB_ID);
        assert_eq!(put["changes"][1]["name"], "");
        assert_eq!(put["changes"][0]["_mtime"], "1970-01-01T00:00:00.000Z");
        let answer = json!({"result": [{"_id": VAULT_ID, "name": put["changes"][0]["name"]}]});
        assert_eq!(box_from_answer(&answer).unwrap(), b);
        assert!(box_from_answer(&json!({"result": [{"_id": VAULT_ID, "name": ""}]})).is_none());
        assert!(box_from_answer(&json!({"result": []})).is_none());
    }

    fn addon(url: &str) -> Value {
        json!({"url": url, "manifest": {"id": url}})
    }

    #[test]
    fn merge_ratings_keeps_the_newest_of_each() {
        let local = json!({"ratings": {"tt1": {"stars": 4, "at": 5}, "tt2": {"stars": 1, "at": 1}}});
        let remote = json!({"ratings": {"value": {"tt2": {"stars": 3.5, "at": 2}, "tt3": {"stars": 5, "at": 1}}, "at": 2}});
        let m = merge(&local, &remote, &json!({"ratings": "old"}), 9.0);
        let all = &m["items"]["ratings"]["value"];
        assert_eq!((&all["tt1"]["stars"], &all["tt2"]["stars"], &all["tt3"]["stars"]), (&json!(4), &json!(3.5), &json!(5)));
        assert_eq!(&m["apply"]["ratings"], all);
        assert_eq!(m["write"], true);
        // Both have everything: nothing to do.
        let again = merge(&json!({"ratings": all}), &json!({"ratings": m["items"]["ratings"]}), &m["prints"], 10.0);
        assert!(again["apply"]["ratings"].is_null());
    }

    #[test]
    fn merge_first_box_takes_this_device() {
        let local = json!({"tmdbKey": " k1 ", "musicAddons": [addon("a")], "listenBrainz": null});
        let m = merge(&local, &Value::Null, &Value::Null, 5.0);
        assert_eq!(m["write"], true);
        assert_eq!(m["items"]["tmdbKey"]["value"], " k1 ");
        assert_eq!(m["items"]["tmdbKey"]["at"], 5.0);
        assert_eq!(m["prints"]["tmdbKey"], "k1");
        assert_eq!(m["apply"], json!({}));
    }

    #[test]
    fn merge_first_join_keeps_both() {
        let local = json!({"tmdbKey": "mine", "musicAddons": [addon("b"), addon("a")], "musicBrainzServer": "x"});
        let remote = json!({
            "tmdbKey": {"value": "", "at": 1},
            "musicAddons": {"value": [addon("a")], "at": 2},
            "musicBrainzServer": {"value": "y", "at": 3},
            "future": {"value": 1, "at": 4},
        });
        let m = merge(&local, &remote, &Value::Null, 9.0);
        // Empty on the account: this device's key goes up.
        assert_eq!(m["items"]["tmdbKey"]["value"], "mine");
        // Addons joined: the account's, then the ones only here.
        assert_eq!(print("musicAddons", &m["items"]["musicAddons"]["value"]), "a\nb");
        assert_eq!(m["apply"]["musicAddons"].as_array().unwrap().len(), 2);
        // The account's server wins the first time.
        assert_eq!(m["apply"]["musicBrainzServer"], "y");
        assert_eq!(m["items"]["musicBrainzServer"]["at"], 3.0);
        // Unknown items are kept.
        assert_eq!(m["items"]["future"]["value"], 1);
        assert_eq!(m["write"], true);
    }

    #[test]
    fn merge_later_syncs() {
        let remote = json!({
            "tmdbKey": {"value": "new-from-phone", "at": 7},
            "listenBrainz": {"value": {"token": "t1", "user": "u"}, "at": 7},
            "musicAddons": {"value": [addon("a")], "at": 7},
            "musicBrainzServer": {"value": "", "at": 7},
            "lastfmKey": {"value": "", "at": 7},
            "ratings": {"value": {}, "at": 7},
        });
        let before = json!({"tmdbKey": "old", "listenBrainz": "t1", "musicAddons": "a", "musicBrainzServer": "", "lastfmKey": "", "ratings": ""});
        // Nothing changed here: the account's values are taken, the box stays as it is.
        let local = json!({"tmdbKey": "old", "listenBrainz": {"token": "t1", "user": "u"}, "musicAddons": [addon("a")], "musicBrainzServer": "", "lastfmKey": ""});
        assert!(!changed_here(&local, &before));
        let m = merge(&local, &remote, &before, 9.0);
        assert_eq!(m["apply"], json!({"tmdbKey": "new-from-phone"}));
        assert_eq!(m["write"], false);
        // Signed out of ListenBrainz here: the sign-out travels.
        let local2 = json!({"tmdbKey": "old", "listenBrainz": null, "musicAddons": [addon("a")]});
        assert!(changed_here(&local2, &before));
        let m = merge(&local2, &remote, &before, 9.0);
        assert_eq!(m["items"]["listenBrainz"]["value"], Value::Null);
        assert_eq!(m["items"]["listenBrainz"]["at"], 9.0);
        assert_eq!(m["write"], true);
        assert_eq!(m["prints"]["listenBrainz"], "");
    }

    #[test]
    fn junk_addons_are_not_counted() {
        assert_eq!(print("musicAddons", &json!([{"url": "a"}, {"url": "", "manifest": {}}, addon("b"), 3])), "b");
        assert_eq!(print("tmdbKey", &json!(12)), "");
    }
}
