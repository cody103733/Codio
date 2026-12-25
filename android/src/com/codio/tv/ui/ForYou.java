package com.codio.tv.ui;

import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import com.codio.tv.Log;
import com.codio.tv.SharedCore;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Calendar;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/**
 * For You: picks made on this device from what you watch (DESIGN.md "For You"). The picking is in Codio's shared
 * core (core/src/foryou.rs), the same on every app; this class reads the library, makes the TMDB lookups (the
 * viewer's own key) and keeps the result. Nothing leaves the device except those lookups.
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

    enum State { NO_KEY, NO_HISTORY, OK, FAILED, LOADING }

    interface Done {
        void done(State state, List<PickRow> rows);
    }

    private static final String API = "https://api.themoviedb.org/3";
    private static final String PREF = "foryou_v1";
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static final ExecutorService WORK = Executors.newFixedThreadPool(6, Net.named("codio-foryou", Thread.NORM_PRIORITY - 1));
    private static volatile boolean building;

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

    /** {seeds: [{imdb, kind, name, weight}], signature, seen: [ids]} from the core. */
    private static JSONObject seeds(List<Store.LibraryEntry> list) throws Exception {
        return (JSONObject) SharedCore.call("forYouSeeds", new JSONObject().put("items", libraryItems(list)).put("now", System.currentTimeMillis()));
    }

    // ------------------------------------------------------------------ TMDB

    private static final Map<String, JSONObject> memo = Collections.synchronizedMap(new LinkedHashMap<String, JSONObject>(64, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, JSONObject> e) {
            return size() > 200;
        }
    });

    /** TMDB's answer to an API path (with the viewer's key), or null. Also used by Search. */
    static JSONObject get(String path) {
        String key = CastInfo.key();
        if (key == null) return null;
        String url = API + path + (path.contains("?") ? "&" : "?") + "api_key=" + key;
        JSONObject hit = memo.get(url);
        if (hit != null) return hit;
        try {
            JSONObject o = new JSONObject(Net.get(url));
            memo.put(url, o);
            return o;
        } catch (Exception e) {
            return null;
        }
    }

    /** Runs fn over the list, six at a time, keeping the order. */
    static <T> List<JSONObject> parallel(List<T> list, final Fn<T> fn) {
        List<Future<JSONObject>> fs = new ArrayList<>();
        for (final T t : list) fs.add(WORK.submit(() -> fn.run(t)));
        List<JSONObject> out = new ArrayList<>();
        for (Future<JSONObject> f : fs) {
            JSONObject r = null;
            try {
                r = f.get();
            } catch (Exception ignored) {
            }
            out.add(r);
        }
        return out;
    }

    interface Fn<T> {
        JSONObject run(T t);
    }

    static String keyFor() {
        return Store.perProfile(PREF);
    }

    /** The saved picks (instant), or null. */
    static List<PickRow> cached(SharedPreferences prefs) {
        try {
            JSONObject o = new JSONObject(prefs.getString(keyFor(), "{}"));
            JSONArray rows = o.optJSONArray("rows");
            if (rows == null) return null;
            List<PickRow> out = new ArrayList<>();
            for (int i = 0; i < rows.length(); i++) {
                JSONObject r = rows.optJSONObject(i);
                List<Store.Meta> items = new ArrayList<>();
                JSONArray a = r.optJSONArray("items");
                for (int j = 0; a != null && j < a.length(); j++) {
                    Store.Meta m = Store.Meta.parse(a.optJSONObject(j));
                    m.reason = a.optJSONObject(j).optString("reason", "");
                    items.add(m);
                }
                out.add(new PickRow(r.optString("id"), r.optString("title"), items));
            }
            return out;
        } catch (Exception e) {
            return null;
        }
    }

    /** A new day, or something new watched (and the last build is over half an hour old). */
    static boolean needsBuild(SharedPreferences prefs, Store store) {
        try {
            JSONObject o = new JSONObject(prefs.getString(keyFor(), "{}"));
            if (!o.has("rows") || !today().equals(o.optString("day"))) return true;
            String sig = seeds(store.libraryEntries()).optString("signature");
            return !sig.equals(o.optString("sig")) && System.currentTimeMillis() - o.optLong("builtAt") > 30 * 60_000L;
        } catch (Exception e) {
            return true;
        }
    }

    /** Builds new picks in the background; done() runs on the main thread. */
    static void build(final SharedPreferences prefs, final Store store, final Done done) {
        if (CastInfo.key() == null) {
            done.done(State.NO_KEY, null);
            return;
        }
        if (building) return;
        building = true;
        final List<Store.LibraryEntry> lib = store.libraryEntries();
        final String profileKey = keyFor();
        Net.IO.execute(() -> {
            State state;
            List<PickRow> rows = null;
            try {
                JSONObject saved = new JSONObject();
                rows = make(lib, saved);
                if (rows == null) state = State.NO_HISTORY;
                else if (rows.isEmpty()) state = State.FAILED;
                else {
                    state = State.OK;
                    prefs.edit().putString(profileKey, saved.toString()).apply();
                }
            } catch (Exception e) {
                Log.w(TvView.TAG, "for you: build failed (" + e.getClass().getSimpleName() + ")");
                state = State.FAILED;
            }
            final State s = state;
            final List<PickRow> r = rows;
            main.post(() -> {
                building = false;
                done.done(s, r);
            });
        });
    }

    /** null = nothing watched yet; empty = TMDB couldn't be reached. Fills `saved` with what to keep. */
    private static List<PickRow> make(List<Store.LibraryEntry> lib, JSONObject saved) throws Exception {
        JSONObject sr = seeds(lib);
        final JSONArray seeds = sr.getJSONArray("seeds");
        if (seeds.length() == 0) return null;
        final String day = today();
        List<JSONObject> seedList = new ArrayList<>();
        for (int i = 0; i < seeds.length(); i++) seedList.add(seeds.getJSONObject(i));

        // Seeds: details with keywords, credits and both candidate lists in one call each.
        List<JSONObject> seedDetails = parallel(seedList, s -> {
            JSONObject f = get("/find/" + s.optString("imdb") + "?external_source=imdb_id");
            if (f == null) return null;
            JSONObject movie = first(f.optJSONArray("movie_results")), tv = first(f.optJSONArray("tv_results"));
            JSONObject pick = "tv".equals(s.optString("kind")) ? (tv != null ? tv : movie) : (movie != null ? movie : tv);
            if (pick == null) return null;
            String kind = pick == tv ? "tv" : "movie";
            JSONObject d = get("/" + kind + "/" + pick.optInt("id") + "?append_to_response=keywords,credits,recommendations,similar");
            if (d == null) return null;
            try {
                JSONObject seed = new JSONObject(s.toString()).put("kind", kind);
                return new JSONObject().put("seed", seed).put("key", kind + ":" + pick.optInt("id")).put("d", d);
            } catch (Exception e) {
                return null;
            }
        });
        JSONArray found = new JSONArray();
        for (JSONObject f : seedDetails) if (f != null) found.put(f);
        if (found.length() == 0) return new ArrayList<>();

        JSONObject tr = get("/trending/all/week");
        JSONArray trending = tr != null && tr.optJSONArray("results") != null ? tr.optJSONArray("results") : new JSONArray();
        JSONArray plan = (JSONArray) SharedCore.call("forYouPlan", new JSONObject().put("seeds", found).put("trending", trending).put("day", day));
        List<JSONObject> toFetch = new ArrayList<>();
        for (int i = 0; i < plan.length(); i++) toFetch.add(plan.getJSONObject(i));
        List<JSONObject> details = parallel(toFetch, c -> get("/" + c.optString("kind") + "/" + c.optLong("id") + "?append_to_response=keywords,credits,external_ids"));
        JSONArray det = new JSONArray();
        for (JSONObject d : details) det.put(d != null ? d : JSONObject.NULL);

        JSONArray savedRows = (JSONArray) SharedCore.call("forYouRows", new JSONObject().put("seeds", found).put("trending", trending)
                .put("day", day).put("seen", sr.getJSONArray("seen")).put("details", det));
        List<PickRow> rows = new ArrayList<>();
        for (int i = 0; i < savedRows.length(); i++) {
            JSONObject r = savedRows.getJSONObject(i);
            JSONArray a = r.getJSONArray("items");
            List<Store.Meta> items = new ArrayList<>();
            for (int j = 0; j < a.length(); j++) {
                JSONObject o = a.getJSONObject(j);
                // Absent rather than null, as the pages expect.
                for (String k : new String[]{"poster", "background", "description", "releaseInfo", "imdbRating"}) if (o.isNull(k)) o.remove(k);
                Store.Meta m = Store.Meta.parse(o);
                m.reason = o.optString("reason", "");
                items.add(m);
            }
            rows.add(new PickRow(r.optString("id"), r.optString("title"), items));
        }
        saved.put("day", day);
        saved.put("sig", sr.optString("signature"));
        saved.put("builtAt", System.currentTimeMillis());
        saved.put("rows", savedRows);
        return rows;
    }

    private static JSONObject first(JSONArray a) {
        return a != null && a.length() > 0 ? a.optJSONObject(0) : null;
    }

    private ForYou() {
    }
}
