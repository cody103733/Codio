package com.codio.tv.ui;

import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;

import com.codio.tv.Log;
import com.codio.tv.SharedCore;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * For You and "More like this": picks made on this device from everything you watched and rated (DESIGN.md "For You").
 * The picking is in Codio's shared core (core/src/foryou.rs), the same on every app; this class hands it the library
 * and the ratings, and keeps the day's picks. Nothing leaves the device.
 */
final class ForYou {
    static final class PickRow {
        final String id, title;
        final List<Store.Meta> items;

        PickRow(String id, String title, List<Store.Meta> items) {
            this.id = id;
            this.title = title;
            this.items = items;
        }
    }

    interface Done {
        /** The rows, or none and what the page says instead. */
        void done(List<PickRow> rows, String message);
    }

    private static final String PREF = "foryou_v2";
    static final String LOADING = "Finding titles that fit what you watch…";
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static final ExecutorService WORK = Executors.newSingleThreadExecutor(Net.named("codio-foryou", Thread.NORM_PRIORITY - 1));
    private static boolean building;

    static String today() {
        Calendar c = Calendar.getInstance();
        return String.format(Locale.US, "%04d-%02d-%02d", c.get(Calendar.YEAR), c.get(Calendar.MONTH) + 1, c.get(Calendar.DAY_OF_MONTH));
    }

    /** The library as the core reads it: Stremio library items (id, type, name, removed, temp, state). */
    private static JSONArray libraryItems(List<Store.LibraryEntry> list) throws Exception {
        JSONArray items = new JSONArray();
        for (Store.LibraryEntry e : list) {
            JSONObject raw = e.meta != null && e.meta.raw != null ? e.meta.raw.optJSONObject("state") : null;
            JSONObject st = raw != null ? new JSONObject(raw.toString()) : new JSONObject();
            st.put("timeOffset", e.offset).put("duration", e.duration).put("overallTimeWatched", e.overall);
            if (e.lastWatched != null) st.put("lastWatched", e.lastWatched);
            items.put(new JSONObject().put("_id", e.id).put("type", e.type).put("name", e.meta != null ? e.meta.name : "")
                    .put("removed", e.removed).put("temp", e.temp).put("state", st));
        }
        return items;
    }

    /** What the core reads: the library, the ratings and the time. Main thread. */
    private static JSONObject args(List<Store.LibraryEntry> lib, JSONObject ratings) throws Exception {
        return new JSONObject().put("items", libraryItems(lib)).put("ratings", ratings).put("now", System.currentTimeMillis());
    }

    private static String keyFor() {
        return Store.perProfile(PREF);
    }

    private static JSONObject saved(SharedPreferences prefs) {
        try {
            return new JSONObject(prefs.getString(keyFor(), "{}"));
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private static List<PickRow> parse(JSONArray rows) {
        List<PickRow> out = new ArrayList<>();
        for (int i = 0; rows != null && i < rows.length(); i++) {
            JSONObject r = rows.optJSONObject(i);
            JSONArray a = r.optJSONArray("items");
            List<Store.Meta> items = new ArrayList<>();
            for (int j = 0; a != null && j < a.length(); j++) items.add(Store.Meta.parse(a.optJSONObject(j)));
            out.add(new PickRow(r.optString("id"), r.optString("title"), items));
        }
        return out;
    }

    /** The saved picks (instant); empty when there are none. */
    static List<PickRow> cached(SharedPreferences prefs) {
        return parse(saved(prefs).optJSONArray("rows"));
    }

    /** A new day, or something new watched or rated. */
    static boolean needsBuild(SharedPreferences prefs, Store store) {
        JSONObject o = saved(prefs);
        if (!o.has("rows") || !today().equals(o.optString("day"))) return true;
        try {
            JSONObject seeds = (JSONObject) SharedCore.call("forYouSeeds", args(store.libraryEntries(), Ratings.all()));
            return !seeds.optString("signature").equals(o.optString("sig"));
        } catch (Exception e) {
            return true;
        }
    }

    /** Makes the picks in the background; done() runs on the main thread. fresh: other picks than today's so far. */
    static void build(final SharedPreferences prefs, final Store store, boolean fresh, final Done done) {
        if (building) return;
        building = true;
        final List<Store.LibraryEntry> lib = store.libraryEntries();
        final JSONObject ratings = Ratings.all();
        final String profileKey = keyFor(), day = today();
        JSONObject old = saved(prefs);
        final int mix = (day.equals(old.optString("day")) ? old.optInt("mix") : 0) + (fresh ? 1 : 0);
        WORK.execute(() -> {
            JSONObject r = null;
            try {
                r = (JSONObject) SharedCore.call("forYou", args(lib, ratings).put("day", mix > 0 ? day + "#" + mix : day));
                if (r.getJSONArray("rows").length() > 0) {
                    prefs.edit().putString(profileKey, new JSONObject().put("day", day).put("mix", mix)
                            .put("sig", r.optString("signature")).put("rows", r.getJSONArray("rows")).toString()).apply();
                }
            } catch (Exception e) {
                Log.w(TvView.TAG, "for you: build failed (" + e.getMessage() + ")");
            }
            final List<PickRow> rows = parse(r != null ? r.optJSONArray("rows") : null);
            final String message = r != null ? r.optString("message") : "Couldn't make your picks.";
            main.post(() -> {
                building = false;
                done.done(rows, message);
            });
        });
    }

    /** The "More like this" row for a title's page; done() runs on the main thread, with no rows when there's nothing. */
    static void moreLikeThis(Store.Meta m, Store store, final Done done) {
        final String id = m.id;
        final List<Store.LibraryEntry> lib = store.libraryEntries();
        final JSONObject ratings = Ratings.all();
        WORK.execute(() -> {
            JSONObject r = null;
            try {
                r = (JSONObject) SharedCore.call("moreLikeThis", args(lib, ratings).put("imdb", id));
            } catch (Exception e) {
                Log.w(TvView.TAG, "more like this failed (" + e.getMessage() + ")");
            }
            final List<PickRow> rows = parse(r != null ? r.optJSONArray("rows") : null);
            main.post(() -> done.done(rows, ""));
        });
    }

    private ForYou() {
    }
}
