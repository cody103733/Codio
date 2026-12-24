//! The Stremio account: what to ask api.strem.io and what its answers mean for the saved profile (sign-in, addon list,
//! settings). The apps send the requests and keep the profile; the shapes are the ones Stremio itself saves, so a
//! profile read from the old web engine's storage carries straight over. Rules follow stremio-core (MIT).

use serde_json::{json, Value};

pub const API: &str = "https://api.strem.io/api/";
pub const CINEMETA: &str = "https://v3-cinemeta.strem.io/manifest.json";

/// A request to the account: {method, authKey, ...fields} -> {url, body}. Methods: login, loginWithToken {token},
/// logout, getUser, addonCollectionGet, addonCollectionSet {addons}, datastoreMeta, datastoreGet {ids, all},
/// datastorePut {changes}, saveUser {user}.
pub fn request(a: &Value) -> Result<Value, String> {
    let method = a["method"].as_str().unwrap_or("");
    let key = a["authKey"].clone();
    let (path, body) = match method {
        "login" => ("login", json!({"type": "Login", "email": a["email"], "password": a["password"], "facebook": false})),
        "register" => ("register", json!({"type": "Register", "email": a["email"], "password": a["password"], "gdpr_consent": a["gdprConsent"]})),
        "logout" => ("logout", json!({"type": "Logout", "authKey": key})),
        "loginWithToken" => ("loginWithToken", json!({"type": "LoginWithToken", "token": a["token"]})),
        "getUser" => ("getUser", json!({"type": "GetUser", "authKey": key})),
        "saveUser" => {
            let mut b = a["user"].clone();
            if !b.is_object() {
                return Err("saveUser needs user".into());
            }
            b["type"] = json!("SaveUser");
            b["authKey"] = key;
            ("saveUser", b)
        }
        "addonCollectionGet" => ("addonCollectionGet", json!({"type": "AddonCollectionGet", "authKey": key, "update": true})),
        "addonCollectionSet" => ("addonCollectionSet", json!({"type": "AddonCollectionSet", "authKey": key, "addons": a["addons"]})),
        "datastoreMeta" => ("datastoreMeta", json!({"authKey": key, "collection": "libraryItem"})),
        "datastoreGet" => (
            "datastoreGet",
            json!({"authKey": key, "collection": "libraryItem", "ids": a["ids"].as_array().cloned().unwrap_or_default(), "all": a["all"].as_bool().unwrap_or(false)}),
        ),
        "datastorePut" => ("datastorePut", json!({"authKey": key, "collection": "libraryItem", "changes": a["changes"]})),
        _ => return Err(format!("unknown account method {method}")),
    };
    Ok(json!({ "url": format!("{API}{path}"), "body": body }))
}

/// An answer from the account: {result} -> Ok(result); {error: {message, code}} -> Err(message).
pub fn result(answer: &Value) -> Result<Value, String> {
    if let Some(e) = answer.get("error").filter(|e| !e.is_null()) {
        let msg = e["message"].as_str().or(e.as_str()).unwrap_or("The Stremio account didn't answer").to_string();
        return Err(msg);
    }
    match answer.get("result") {
        Some(r) => Ok(r.clone()),
        None => Err("The Stremio account sent an answer Codio can't read".into()),
    }
}

/// A signed-out profile: Cinemeta only, the settings kept.
pub fn signed_out(settings: &Value) -> Value {
    json!({
        "auth": null,
        "addons": [default_cinemeta()],
        "addonsLocked": false,
        "settings": if settings.is_object() { settings.clone() } else { json!({}) },
    })
}

/// Cinemeta as Stremio ships it, catalogs included: without them a signed-out Home would have nothing to load.
fn default_cinemeta() -> Value {
    serde_json::from_str(include_str!("cinemeta.json")).unwrap_or(Value::Null)
}

/// Signed in: {profile, auth: {authKey, user}} (a login answer) -> profile. The addon list comes next
/// (addonCollectionGet); settings stay.
pub fn signed_in(profile: &Value, auth: &Value) -> Value {
    let mut p = if profile.is_object() { profile.clone() } else { signed_out(&Value::Null) };
    p["auth"] = json!({ "key": auth["authKey"], "user": auth["user"] });
    p["addonsLocked"] = json!(false);
    p
}

/// The user refreshed from the account (getUser answer); a token sign-in becomes a full sign-in.
pub fn with_user(profile: &Value, auth_key: &str, user: &Value) -> Value {
    let mut p = if profile.is_object() { profile.clone() } else { signed_out(&Value::Null) };
    p["auth"] = json!({ "key": auth_key, "user": user });
    p
}

/// The addon list from the account (addonCollectionGet answer: {addons}). {profile, changed: transport urls added or
/// removed}.
pub fn with_addons(profile: &Value, answer: &Value) -> Value {
    let mut p = profile.clone();
    let urls = |l: &Value| -> Vec<String> { l.as_array().map(|a| a.iter().filter_map(|d| d["transportUrl"].as_str().map(String::from)).collect()).unwrap_or_default() };
    let Some(list) = answer["addons"].as_array() else {
        // A failed pull: keep the list but don't let a local install overwrite the account's (Stremio's lock).
        p["addonsLocked"] = json!(true);
        return json!({ "profile": p, "changed": [] });
    };
    // The same addon twice (by transport url): the first stays.
    let mut seen = vec![];
    let addons: Vec<Value> = list
        .iter()
        .filter(|d| d["transportUrl"].is_string() && d["manifest"].is_object())
        .filter(|d| {
            let u = d["transportUrl"].as_str().unwrap_or("").to_string();
            let fresh = !seen.contains(&u);
            seen.push(u);
            fresh
        })
        .cloned()
        .collect();
    let (before, after) = (urls(&profile["addons"]), urls(&json!(addons)));
    let changed: Vec<&String> = after.iter().filter(|u| !before.contains(u)).chain(before.iter().filter(|u| !after.contains(u))).collect();
    p["addons"] = json!(addons);
    p["addonsLocked"] = json!(false);
    json!({ "profile": p, "changed": changed })
}

/// Install an addon: {profile, addon (descriptor)} -> {profile, push: send the list to the account} or {error}.
pub fn install(profile: &Value, addon: &Value) -> Value {
    if profile["addonsLocked"].as_bool().unwrap_or(false) {
        return json!({ "error": "Your addons are still loading from your account. Try again in a moment." });
    }
    let Some(url) = addon["transportUrl"].as_str() else { return json!({ "error": "This addon has no address" }) };
    if addon["manifest"]["behaviorHints"]["configurationRequired"].as_bool().unwrap_or(false) {
        return json!({ "error": "This addon needs to be set up on its own page first" });
    }
    let mut p = profile.clone();
    let mut list = p["addons"].as_array().cloned().unwrap_or_default();
    if list.contains(addon) {
        return json!({ "profile": p, "push": false });
    }
    match list.iter().position(|d| d["transportUrl"] == url) {
        Some(i) => list[i] = addon.clone(),
        None => list.push(addon.clone()),
    }
    p["addons"] = json!(list);
    json!({ "profile": p, "push": p["auth"].is_object() })
}

/// Remove an addon (by transport url): {profile, push} or {error} (Cinemeta and other protected ones stay).
pub fn uninstall(profile: &Value, addon: &Value) -> Value {
    if profile["addonsLocked"].as_bool().unwrap_or(false) {
        return json!({ "error": "Your addons are still loading from your account. Try again in a moment." });
    }
    let url = addon["transportUrl"].as_str().unwrap_or("");
    let mut p = profile.clone();
    let mut list = p["addons"].as_array().cloned().unwrap_or_default();
    match list.iter().position(|d| d["transportUrl"] == url) {
        Some(i) if list[i]["flags"]["protected"].as_bool().unwrap_or(false) || addon["flags"]["protected"].as_bool().unwrap_or(false) => {
            json!({ "error": "This addon can't be removed" })
        }
        Some(i) => {
            list.remove(i);
            p["addons"] = json!(list);
            json!({ "profile": p, "push": p["auth"].is_object() })
        }
        None => json!({ "profile": p, "push": false }),
    }
}

/// New settings (merged over the old ones, so ones Codio doesn't show survive): {profile, changed}.
pub fn settings(profile: &Value, new: &Value) -> Value {
    let mut p = profile.clone();
    let mut s = p["settings"].as_object().cloned().unwrap_or_default();
    let before = s.clone();
    if let Some(n) = new.as_object() {
        for (k, v) in n {
            s.insert(k.clone(), v.clone());
        }
    }
    let changed = s != before;
    p["settings"] = json!(s);
    json!({ "profile": p, "changed": changed })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requests() {
        let r = request(&json!({"method": "login", "email": "a@b.c", "password": "x"})).unwrap();
        assert_eq!(r["url"], json!("https://api.strem.io/api/login"));
        assert_eq!(r["body"]["type"], json!("Login"));
        let r = request(&json!({"method": "datastoreGet", "authKey": "k", "all": true})).unwrap();
        assert_eq!(r["body"], json!({"authKey": "k", "collection": "libraryItem", "ids": [], "all": true}));
        assert!(request(&json!({"method": "nope"})).is_err());
        assert_eq!(result(&json!({"result": {"success": true}})).unwrap(), json!({"success": true}));
        assert_eq!(result(&json!({"error": {"message": "Wrong passphrase", "code": 3}})).unwrap_err(), "Wrong passphrase");
    }

    #[test]
    fn addons() {
        let mut p = signed_out(&json!({"bingeWatching": true}));
        let torrentio = json!({"transportUrl": "https://x/manifest.json", "manifest": {"id": "x", "name": "X"}, "flags": {}});
        let r = install(&p, &torrentio);
        assert_eq!(r["push"], json!(false));
        p = r["profile"].clone();
        assert_eq!(p["addons"].as_array().unwrap().len(), 2);
        assert!(uninstall(&p, &json!({"transportUrl": CINEMETA}))["error"].is_string());
        // Signed out, Home still has rows: the default addon comes with its catalogs.
        let fresh = signed_out(&Value::Null);
        assert_eq!(fresh["addons"][0]["transportUrl"], CINEMETA);
        assert!(fresh["addons"][0]["manifest"]["catalogs"].as_array().unwrap().len() >= 4);
        p = uninstall(&p, &torrentio)["profile"].clone();
        assert_eq!(p["addons"].as_array().unwrap().len(), 1);
        p = signed_in(&p, &json!({"authKey": "k", "user": {"_id": "u", "email": "a@b.c"}}));
        let w = with_addons(&p, &json!({"addons": [default_cinemeta(), torrentio, torrentio]}));
        assert_eq!(w["changed"], json!(["https://x/manifest.json"]));
        assert_eq!(w["profile"]["addons"].as_array().unwrap().len(), 2);
        assert_eq!(install(&w["profile"], &json!({"transportUrl": "https://y/manifest.json", "manifest": {}}))["push"], json!(true));
        let s = settings(&w["profile"], &json!({"subtitlesSize": 120}));
        assert_eq!(s["changed"], json!(true));
        assert_eq!(s["profile"]["settings"]["bingeWatching"], json!(true));
    }
}
