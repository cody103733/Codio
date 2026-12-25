package com.codio.tv.ui;

import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;

import com.codio.tv.Log;
import com.codio.tv.SharedCore;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Collections;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Addons that don't answer aren't waited for twice. The rules are the shared core's (core/src/health.rs); this keeps
 * its state, sends the background checks and passes on the notice. Every addon request reports here through Net.addon.
 */
public final class AddonHealth {
    private static final String TAG = "CodioAddons", KEY = "addon_health_v1";

    /** Shows a short notice to the viewer. Called on the main thread. */
    public interface Teller {
        void tell(String text);
    }

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    /** Apart from Net.IO: a dead addon must not hold up what the screens are loading. */
    public static final ExecutorService CHECKS = Executors.newFixedThreadPool(2, Net.named("codio-addon-check", Thread.MIN_PRIORITY));

    private static SharedPreferences prefs;
    private static Store store;
    private static Teller teller;
    /** The Addons page while it is open: something went out or came back. Main thread. */
    static Runnable changed;

    private static JSONObject state = new JSONObject();
    private static JSONObject texts;
    private static long textsAt;

    private AddonHealth() {}

    public static synchronized void init(SharedPreferences p, Store s, Teller t) {
        prefs = p;
        store = s;
        teller = t;
        try {
            state = new JSONObject(p.getString(KEY, "{}"));
        } catch (Exception e) {
            state = new JSONObject();
        }
        texts = null;
    }

    /** One call into the core with the state; what it answers besides the state, null when that failed. */
    private static synchronized JSONObject call(String fn, JSONObject args) {
        try {
            JSONObject r = (JSONObject) SharedCore.call(fn, args.put("state", state).put("now", System.currentTimeMillis()));
            state = r.getJSONObject("state");
            if (r.optBoolean("save")) {
                texts = null;
                if (prefs != null) prefs.edit().putString(KEY, state.toString()).apply();
                MAIN.post(() -> {
                    if (changed != null) changed.run();
                });
            }
            return r;
        } catch (Exception e) {
            Log.w(TAG, fn + " failed: " + e.getMessage());
            return null;
        }
    }

    /**
     * For each address: "ask" (and wait for it), "check" (ask without waiting: its next try after it was out) or
     * "skip". must: the viewer is after exactly this, so when all of them are out they are asked after all.
     */
    public static String[] plan(JSONArray urls, boolean must) {
        return plan(urls, must, null);
    }

    private static String[] plan(JSONArray urls, boolean must, JSONArray peers) {
        String[] out = new String[urls.length()];
        java.util.Arrays.fill(out, "ask");
        try {
            JSONObject r = call("addonPlan", new JSONObject().put("urls", urls).put("must", must).put("peers", peers));
            JSONArray p = r != null ? r.optJSONArray("plan") : null;
            for (int i = 0; p != null && i < out.length && i < p.length(); i++) out[i] = p.getString(i);
        } catch (Exception e) {
            Log.w(TAG, "no plan: " + e.getMessage());
        }
        return out;
    }

    /** Is this address worth waiting for? When it is time for its next try, that goes out in the background. */
    public static boolean wait(String url, boolean must) {
        return wait(url, must, null);
    }

    /** The same for a list on Home or in Search: asked anyway when every addon that has lists is out. */
    static boolean waitList(String url, boolean must) {
        JSONArray peers = new JSONArray();
        Store s = store;
        if (s != null) for (Store.Addon a : s.addons()) {
            JSONArray lists = a.manifest.optJSONArray("catalogs");
            if (lists != null && lists.length() > 0) peers.put(a.transportUrl);
        }
        return wait(url, must, peers);
    }

    private static boolean wait(String url, boolean must, JSONArray peers) {
        String p = plan(new JSONArray(Collections.singletonList(url)), must, peers)[0];
        if (p.equals("check")) check(url);
        return p.equals("ask");
    }

    /** How a request ended (Net.addon calls this). ok: the server answered, also when it has nothing. */
    static void heard(String url, boolean ok, long ms) {
        try {
            JSONObject r = call("addonHeard", new JSONObject().put("url", url).put("name", name(url)).put("ok", ok).put("ms", ms));
            if (r == null || r.isNull("notice")) return;
            final String text = r.getString("notice");
            Log.w(TAG, text);
            MAIN.post(() -> {
                if (teller != null) teller.tell(text);
            });
        } catch (Exception e) {
            Log.w(TAG, "not noted: " + e.getMessage());
        }
    }

    private static String name(String url) {
        // Another addon's address can be the start of this one's (the same server with and without settings in it).
        Store s = store;
        Store.Addon best = null;
        if (s != null) for (Store.Addon a : s.addons()) {
            if (url.startsWith(a.base + "/") && (best == null || a.base.length() > best.base.length())) best = a;
        }
        return best != null ? best.name : "";
    }

    static void check(final String url) {
        CHECKS.execute(() -> {
            try {
                Net.addonNow(url);
            } catch (Exception e) {
                Log.i(TAG, Net.shortUrl(url) + " is still out");
            }
        });
    }

    /** Asks addons that are out again, in the background: those whose next try is due, or all (the Addons page). */
    static void checkAll(boolean all) {
        if (store == null) return;
        JSONArray addons = new JSONArray();
        for (Store.Addon a : store.addons()) addons.put(a.transportUrl);
        // Not read yet: nothing to compare with, and everything would be forgotten.
        if (addons.length() == 0) return;
        try {
            JSONObject r = call("addonChecks", new JSONObject().put("addons", addons).put("all", all));
            JSONArray urls = r != null ? r.optJSONArray("urls") : null;
            for (int i = 0; urls != null && i < urls.length(); i++) check(urls.getString(i));
        } catch (Exception e) {
            Log.w(TAG, "no checks: " + e.getMessage());
        }
    }

    /** The line under an addon's name on the Addons page while it is out, else null. */
    static synchronized String text(String transportUrl) {
        long t = SystemClock.uptimeMillis();
        if (texts == null || t - textsAt > 20000) {
            textsAt = t;
            try {
                texts = (JSONObject) SharedCore.call("addonsDown", new JSONObject().put("state", state).put("now", System.currentTimeMillis()));
            } catch (Exception e) {
                texts = new JSONObject();
            }
        }
        String base = transportUrl.replaceFirst("/manifest\\.json$", "");
        return texts.isNull(base) ? null : texts.optString(base);
    }
}
