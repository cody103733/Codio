package com.codio.tv.ui;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;

import com.codio.tv.Log;
import com.codio.tv.SharedCore;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Codio's own engine: the Stremio account, the addon list, settings and the library, kept by the app itself instead
 * of the hidden web page. The rules are in the shared core (core/src/account.rs, core/src/library.rs); this class
 * sends the requests and keeps the files. The saved shapes are Stremio's own, so the first start adopts what the web
 * page had saved (adoptWeb) and Store reads both the same way.
 */
public final class Engine {
    private static final String TAG = "CodioEngine";

    /**
     * Does the app run on this engine (true) or on the hidden web page (false)? Off until it has been tried on a TV;
     * a test switch turns it on: adb shell am start -n com.codio.tv/.MainActivity --es engine native
     * (--es engine web goes back). Set once at start, before anything reads it.
     */
    public static boolean ON = false;

    /** Told about changes and events ("AddonInstalled", "Error:<event>"), on the main thread. */
    public interface Listener {
        void changed();

        void event(String name, String message);
    }

    private static Engine instance;

    public static synchronized Engine get(Context c) {
        if (instance == null) instance = new Engine(c.getApplicationContext());
        return instance;
    }

    private final File dir;
    private final Handler main = new Handler(Looper.getMainLooper());
    private Listener listener;

    private JSONObject profile;
    private final Map<String, JSONObject> items = new LinkedHashMap<>();
    private JSONObject autoPlay;
    private boolean adopted;

    private Engine(Context c) {
        dir = new File(c.getFilesDir(), "engine");
        load();
    }

    public void listen(Listener l) {
        listener = l;
    }

    // ------------------------------------------------------------------ what the screens read

    /** Has the engine taken over from the web page (its own files exist)? */
    public synchronized boolean adopted() {
        return adopted;
    }

    public synchronized String profileText() {
        return profile.toString();
    }

    /** The library as a Stremio library bucket: {"uid", "items": {id: item}}. */
    public synchronized String libraryText() {
        try {
            JSONObject all = new JSONObject();
            for (Map.Entry<String, JSONObject> e : items.entrySet()) all.put(e.getKey(), e.getValue());
            return new JSONObject().put("uid", uid() != null ? uid() : JSONObject.NULL).put("items", all).toString();
        } catch (Exception e) {
            return "{\"items\":{}}";
        }
    }

    public synchronized JSONObject autoPlay() {
        return autoPlay;
    }

    public synchronized void setAutoPlay(JSONObject settings) {
        autoPlay = settings;
        write("autoplay.json", settings.toString());
    }

    public synchronized JSONObject item(String id) {
        return id != null ? items.get(id) : null;
    }

    public synchronized String authKey() {
        JSONObject auth = profile.optJSONObject("auth");
        return auth != null ? auth.optString("key", null) : null;
    }

    private String uid() {
        JSONObject auth = profile.optJSONObject("auth");
        JSONObject user = auth != null ? auth.optJSONObject("user") : null;
        return user != null ? user.optString("_id", null) : null;
    }

    // ------------------------------------------------------------------ files

    private void load() {
        String p = read("profile.json"), l = read("library.json"), a = read("autoplay.json");
        adopted = p != null;
        try {
            profile = p != null ? new JSONObject(p) : signedOut(null);
        } catch (Exception e) {
            Log.e(TAG, "profile unreadable, starting signed out", e);
            profile = signedOut(null);
        }
        readItems(l, items);
        try {
            autoPlay = a != null ? new JSONObject(a) : null;
        } catch (Exception ignored) {
        }
    }

    private static void readItems(String bucket, Map<String, JSONObject> into) {
        if (bucket == null) return;
        try {
            JSONObject all = new JSONObject(bucket).optJSONObject("items");
            JSONArray names = all != null ? all.names() : null;
            if (names == null) return;
            for (int i = 0; i < names.length(); i++) {
                JSONObject it = all.optJSONObject(names.getString(i));
                if (it != null) into.put(names.getString(i), it);
            }
        } catch (Exception e) {
            Log.e(TAG, "library unreadable", e);
        }
    }

    private String read(String name) {
        File f = new File(dir, name);
        if (!f.exists()) return null;
        try {
            byte[] b = new byte[(int) f.length()];
            java.io.FileInputStream in = new java.io.FileInputStream(f);
            int at = 0, r;
            while (at < b.length && (r = in.read(b, at, b.length - at)) > 0) at += r;
            in.close();
            return new String(b, StandardCharsets.UTF_8);
        } catch (Exception e) {
            Log.e(TAG, "can't read " + name, e);
            return null;
        }
    }

    /** Written to a new file first, then swapped in, so a crash mid-write can't lose the library. */
    private void write(String name, String text) {
        try {
            if (!dir.exists() && !dir.mkdirs()) throw new java.io.IOException("can't make " + dir);
            File tmp = new File(dir, name + ".new");
            FileOutputStream out = new FileOutputStream(tmp);
            out.write(text.getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
            out.close();
            if (!tmp.renameTo(new File(dir, name))) throw new java.io.IOException("can't replace " + name);
        } catch (Exception e) {
            Log.e(TAG, "can't save " + name, e);
        }
    }

    private void saveProfile() {
        write("profile.json", profile.toString());
        adopted = true;
    }

    private final Runnable saveLibrary = new Runnable() {
        @Override
        public void run() {
            String text;
            synchronized (Engine.this) {
                text = libraryText();
            }
            write("library.json", text);
        }
    };

    private void libraryChanged() {
        Net.LOCAL.execute(saveLibrary);
        changed();
    }

    private void changed() {
        main.post(new Runnable() {
            @Override
            public void run() {
                if (listener != null) listener.changed();
            }
        });
    }

    private void event(final String name, final String message) {
        Log.i(TAG, "event " + name + (message != null && !message.isEmpty() ? ": " + message : ""));
        main.post(new Runnable() {
            @Override
            public void run() {
                if (listener != null) listener.event(name, message);
            }
        });
    }

    /** The web page's saved profile and library, taken over once (the first start on this engine). */
    public synchronized void adoptWeb(String webProfile, String recent, String all, String autoPlayJson) {
        if (adopted) return;
        // A copy of what the web page had, untouched, in case the first runs on this engine write something wrong.
        try {
            write("web-backup.json", new JSONObject().put("profile", orNull(webProfile)).put("recent", orNull(recent))
                    .put("library", orNull(all)).put("autoplay", orNull(autoPlayJson)).put("savedAt", now()).toString());
        } catch (Exception e) {
            Log.w(TAG, "no backup of the web page's data", e);
        }
        try {
            profile = webProfile != null ? new JSONObject(webProfile) : signedOut(null);
        } catch (Exception e) {
            profile = signedOut(null);
        }
        items.clear();
        readItems(all, items);
        Map<String, JSONObject> newer = new LinkedHashMap<>();
        readItems(recent, newer);
        merge(new ArrayList<>(newer.values()));
        try {
            if (autoPlayJson != null) setAutoPlay(new JSONObject(autoPlayJson));
        } catch (Exception ignored) {
        }
        Log.i(TAG, "took over the web page's profile and " + items.size() + " library items");
        saveProfile();
        libraryChanged();
    }

    // ------------------------------------------------------------------ the core

    private static JSONObject core(String fn, Object args) throws Exception {
        Object r = SharedCore.call(fn, args);
        if (!(r instanceof JSONObject)) throw new IllegalStateException(fn + ": no object");
        return (JSONObject) r;
    }

    private JSONObject signedOut(JSONObject settings) {
        try {
            return core("accountSignedOut", new JSONObject().put("settings", settings != null ? settings : JSONObject.NULL));
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    /** One account request (blocking): the result, or an exception with the account's message. */
    private Object api(String method, JSONObject args) throws Exception {
        JSONObject a = args != null ? args : new JSONObject();
        a.put("method", method);
        if (!a.has("authKey")) {
            String key = authKey();
            if (key != null) a.put("authKey", key);
        }
        JSONObject req = core("accountRequest", a);
        String answer = Net.postJson(req.getString("url"), req.getJSONObject("body").toString());
        return SharedCore.call("accountResult", new JSONObject(answer));
    }

    // ------------------------------------------------------------------ actions from the screens

    /** A Ctx action as the web engine took them: {"action":"Ctx","args":{"action":name,"args":...}}. */
    public void dispatch(JSONObject action) {
        JSONObject inner = action.optJSONObject("args");
        if (inner == null) return;
        final String name = inner.optString("action");
        final Object args = inner.opt("args");
        Net.IO.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    Engine.this.act(name, args);
                } catch (Exception e) {
                    Log.e(TAG, name + " failed", e);
                    event("Error:" + name, e.getMessage());
                }
            }
        });
    }

    private void act(String name, Object args) throws Exception {
        switch (name) {
            case "Authenticate": {
                JSONObject a = (JSONObject) args;
                if ("LoginWithToken".equals(a.optString("type"))) loginWithToken(a.getString("token"));
                else login(a.getString("email"), a.getString("password"));
                break;
            }
            case "Logout":
                logout();
                break;
            case "InstallAddon":
                addon("accountInstall", (JSONObject) args, "AddonInstalled");
                break;
            case "UninstallAddon":
                addon("accountUninstall", (JSONObject) args, "AddonUninstalled");
                break;
            case "UpdateSettings":
                settings((JSONObject) args);
                break;
            case "AddToLibrary":
                put(core("libraryAdd", new JSONObject().put("item", orNull(item(((JSONObject) args).optString("id")))).put("meta", args).put("now", now())));
                break;
            case "RemoveFromLibrary": {
                JSONObject it = item(String.valueOf(args));
                if (it != null) put(core("libraryRemove", it));
                break;
            }
            case "RewindLibraryItem": {
                JSONObject it = item(String.valueOf(args));
                if (it != null) put(core("libraryRewind", it));
                break;
            }
            case "SyncLibraryWithAPI":
                syncLibrary();
                break;
            default:
                Log.w(TAG, "action not handled: " + name);
        }
    }

    private static Object orNull(Object o) {
        return o != null ? o : JSONObject.NULL;
    }

    private static double now() {
        return System.currentTimeMillis();
    }

    private void login(String email, String password) throws Exception {
        JSONObject auth = (JSONObject) api("login", new JSONObject().put("email", email).put("password", password));
        signedIn(auth);
    }

    private void loginWithToken(String token) throws Exception {
        signedIn((JSONObject) api("loginWithToken", new JSONObject().put("token", token)));
    }

    /** A new account: its addons and library replace the ones here. */
    private void signedIn(JSONObject auth) throws Exception {
        synchronized (this) {
            profile = core("accountSignedIn", new JSONObject().put("profile", profile).put("auth", auth));
            items.clear();
            saveProfile();
        }
        libraryChanged();
        event("UserAuthenticated", null);
        pullAddons();
        pullLibrary();
    }

    private void logout() throws Exception {
        if (authKey() != null) {
            try {
                api("logout", null);
            } catch (Exception e) {
                Log.w(TAG, "sign-out not confirmed by the account", e);
            }
        }
        synchronized (this) {
            profile = signedOut(profile.optJSONObject("settings"));
            items.clear();
            saveProfile();
        }
        libraryChanged();
        event("UserLoggedOut", null);
    }

    private void addon(String fn, JSONObject descriptor, String done) throws Exception {
        JSONObject r;
        synchronized (this) {
            r = core(fn, new JSONObject().put("profile", profile).put("addon", descriptor));
            if (r.has("error")) throw new IllegalStateException(r.getString("error"));
            profile = r.getJSONObject("profile");
            saveProfile();
        }
        changed();
        event(done, null);
        if (r.optBoolean("push")) api("addonCollectionSet", new JSONObject().put("addons", profile.optJSONArray("addons")));
    }

    private void settings(JSONObject s) throws Exception {
        synchronized (this) {
            JSONObject r = core("accountSettings", new JSONObject().put("profile", profile).put("settings", s));
            if (!r.optBoolean("changed")) return;
            profile = r.getJSONObject("profile");
            saveProfile();
        }
        changed();
    }

    // ------------------------------------------------------------------ library

    /** Saves an item (its time moves on only when something changed) and sends it to the account. */
    public void put(JSONObject item) throws Exception {
        if (item == null || item == JSONObject.NULL) return;
        String id = item.optString("_id");
        JSONObject saved;
        synchronized (this) {
            JSONObject r = core("libraryTouch", new JSONObject().put("item", item).put("before", orNull(items.get(id))).put("now", now()));
            if (!r.optBoolean("changed")) return;
            saved = r.getJSONObject("item");
            items.put(id, saved);
        }
        libraryChanged();
        if (authKey() != null) {
            try {
                api("datastorePut", new JSONObject().put("changes", new JSONArray().put(saved)));
            } catch (Exception e) {
                // Sent with the next sync (newer here than there).
                Log.w(TAG, "library item not sent yet", e);
            }
        }
    }

    /** Progress while a video plays (see core/src/library.rs progress); kept here, sent with put() now and then. */
    public synchronized JSONObject progress(JSONObject meta, JSONArray videos, String videoId, double timeMs, double durationMs) throws Exception {
        JSONObject r = core("libraryProgress", new JSONObject().put("item", orNull(items.get(meta.optString("id")))).put("meta", meta)
                .put("videos", videos != null ? videos : new JSONArray()).put("videoId", videoId).put("time", timeMs).put("duration", durationMs).put("now", now()));
        return r.getJSONObject("item");
    }

    private synchronized void merge(List<JSONObject> incoming) {
        try {
            JSONArray mine = new JSONArray();
            for (JSONObject it : items.values()) mine.put(it);
            JSONArray in = new JSONArray();
            for (JSONObject it : incoming) in.put(it);
            JSONArray merged = (JSONArray) SharedCore.call("libraryMerge", new JSONObject().put("mine", mine).put("incoming", in));
            items.clear();
            for (int i = 0; i < merged.length(); i++) {
                JSONObject it = merged.getJSONObject(i);
                items.put(it.optString("_id"), it);
            }
        } catch (Exception e) {
            Log.e(TAG, "library merge failed", e);
        }
    }

    // ------------------------------------------------------------------ sync with the account

    private volatile long syncedAt;

    /** Coming back to the app: it can stay open for days, so the start alone isn't enough. Blocking. */
    public void syncIfOld() {
        if (System.currentTimeMillis() - syncedAt > 300000) sync();
    }

    /** At start and now and then: the user, the addon list and the library, both ways. Blocking. */
    public void sync() {
        if (authKey() == null) return;
        syncedAt = System.currentTimeMillis();
        try {
            JSONObject user = (JSONObject) api("getUser", null);
            synchronized (this) {
                profile = core("accountWithUser", new JSONObject().put("profile", profile).put("authKey", authKey()).put("user", user));
                saveProfile();
            }
        } catch (Exception e) {
            Log.w(TAG, "user not refreshed", e);
        }
        try {
            pullAddons();
        } catch (Exception e) {
            Log.w(TAG, "addons not refreshed", e);
            event("Error:PullAddonsFromAPI", e.getMessage());
        }
        try {
            syncLibrary();
        } catch (Exception e) {
            Log.w(TAG, "library not synced", e);
        }
    }

    private void pullAddons() throws Exception {
        Object answer;
        try {
            answer = api("addonCollectionGet", null);
        } catch (Exception e) {
            synchronized (this) {
                profile = core("accountWithAddons", new JSONObject().put("profile", profile).put("answer", new JSONObject())).getJSONObject("profile");
            }
            throw e;
        }
        JSONObject r;
        synchronized (this) {
            r = core("accountWithAddons", new JSONObject().put("profile", profile).put("answer", answer));
            profile = r.getJSONObject("profile");
            saveProfile();
        }
        if (r.optJSONArray("changed") != null && r.optJSONArray("changed").length() > 0) changed();
    }

    private void pullLibrary() throws Exception {
        JSONArray all = (JSONArray) api("datastoreGet", new JSONObject().put("all", true));
        List<JSONObject> list = new ArrayList<>();
        for (int i = 0; i < all.length(); i++) if (all.optJSONObject(i) != null) list.add(all.getJSONObject(i));
        merge(list);
        libraryChanged();
    }

    private void syncLibrary() throws Exception {
        if (authKey() == null) return;
        Object remote = api("datastoreMeta", null);
        JSONObject plan;
        synchronized (this) {
            JSONArray local = new JSONArray();
            for (JSONObject it : items.values()) local.put(it);
            plan = core("librarySyncPlan", new JSONObject().put("local", local).put("remote", remote).put("now", now()));
        }
        JSONArray pull = plan.optJSONArray("pull"), push = plan.optJSONArray("push");
        if (pull != null && pull.length() > 0) {
            JSONArray got = (JSONArray) api("datastoreGet", new JSONObject().put("ids", pull).put("all", false));
            List<JSONObject> list = new ArrayList<>();
            for (int i = 0; i < got.length(); i++) if (got.optJSONObject(i) != null) list.add(got.getJSONObject(i));
            merge(list);
            libraryChanged();
        }
        if (push != null && push.length() > 0) {
            JSONArray changes = new JSONArray();
            synchronized (this) {
                for (int i = 0; i < push.length(); i++) {
                    JSONObject it = items.get(push.getString(i));
                    if (it != null) changes.put(it);
                }
            }
            if (changes.length() > 0) api("datastorePut", new JSONObject().put("changes", changes));
        }
        Log.i(TAG, "library synced: " + (pull != null ? pull.length() : 0) + " in, " + (push != null ? push.length() : 0) + " out");
    }
}
