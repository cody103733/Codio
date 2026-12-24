package com.codio.tv.ui;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import com.codio.tv.Log;
import com.codio.tv.SharedCore;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;

/**
 * New episode alerts (Settings, Playback): shows you're watching get a "New episode" mark on Home and in the Library
 * when an episode came out after you last watched them, and phones also get a notification.
 *
 * The shows come from the library (watched in the last six months, or added to the Library); the episode dates come
 * from the catalog addons that answer "lastVideosIds" (Cinemeta does). What was found is kept in a small file, so the
 * background check on phones works without the rest of the app. The rules (which shows, which catalogs, what counts
 * as new) are in Codio's shared core (core/src/newep.rs), the same on every app; this class fetches and keeps.
 */
public final class NewEpisodes {
    private NewEpisodes() {}

    private static final String TAG = "CodioNewEpisodes";
    /** Pref (the app's "codio" preferences): "on" or "off". */
    public static final String PREF = "new_episode_alerts";
    private static final long HOUR = 3600_000L, DAY = 24 * HOUR;
    /** Ask the addons again after this long. */
    private static final long CHECK_EVERY = 3 * HOUR;

    /** The newest new episode of one show. */
    public static final class Alert {
        public String showId, type, name, poster, videoId, title;
        public int season, episode;
        /** How many new episodes the show has. */
        public int count;
        public long released;

        /** "S2 E5 · Title" */
        public String episodeLine() {
            return "S" + season + " E" + episode + (title == null || title.isEmpty() ? "" : " · " + title);
        }
    }

    private static final Object LOCK = new Object();
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static JSONObject state;
    private static volatile Map<String, Alert> alerts = new HashMap<>();
    private static boolean checking;

    public static boolean enabled(Context c) {
        return !"off".equals(prefs(c).getString(PREF, "on"));
    }

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("codio", Context.MODE_PRIVATE);
    }

    // ------------------------------------------------------------------ what the screens ask

    /** The alert for a show, or null. Cheap: called while drawing. */
    public static Alert of(String showId) {
        return showId == null ? null : alerts.get(showId);
    }

    /** Shows with a new episode, the newest first. */
    public static List<Alert> all() {
        List<Alert> l = new ArrayList<>(alerts.values());
        Collections.sort(l, new Comparator<Alert>() {
            @Override
            public int compare(Alert a, Alert b) {
                return Long.compare(b.released, a.released);
            }
        });
        return l;
    }

    /** The viewer opened the show's page: its mark goes away until another episode comes out. */
    public static void seen(Context c, String showId) {
        if (showId == null || !alerts.containsKey(showId)) return;
        synchronized (LOCK) {
            try {
                JSONObject st = state(c);
                JSONObject seen = st.optJSONObject("seen");
                if (seen == null) st.put("seen", seen = new JSONObject());
                seen.put(showId, System.currentTimeMillis());
                save(c);
            } catch (Exception ignored) {
            }
            rebuild(c);
        }
    }

    /** The setting changed. */
    public static void settingChanged(Context c) {
        synchronized (LOCK) {
            rebuild(c);
        }
    }

    // ------------------------------------------------------------------ keeping it up to date

    /**
     * Called on the main thread whenever the library was read: remembers which shows to follow and where to ask, and
     * asks the addons when that changed or the last answer is old. changed runs on the main thread when the marks changed.
     */
    public static void sync(final Context ctx, Store store, final Runnable changed) {
        final Context c = ctx.getApplicationContext();
        final JSONArray watch, sources;
        final String sig;
        try {
            long now = System.currentTimeMillis();
            JSONArray library = new JSONArray();
            for (Store.LibraryEntry e : store.libraryEntries()) {
                if (!"series".equals(e.type)) continue;
                JSONObject o = new JSONObject().put("id", e.id).put("type", e.type).put("removed", e.removed).put("temp", e.temp);
                if (e.meta != null) o.put("name", e.meta.name).put("poster", e.meta.poster);
                if (e.lastWatched != null) o.put("lastWatched", e.lastWatched);
                if (e.mtime != null) o.put("mtime", e.mtime);
                library.put(o);
            }
            JSONArray addons = new JSONArray();
            for (Store.Addon a : store.addons()) addons.put(new JSONObject().put("base", a.base).put("manifest", a.manifest));
            JSONObject f = (JSONObject) SharedCore.call("newEpisodesFollow", new JSONObject().put("library", library).put("addons", addons).put("now", now));
            watch = f.getJSONArray("watch");
            sources = f.getJSONArray("sources");
            sig = f.getString("sig");
        } catch (Exception e) {
            Log.w(TAG, "library not read: " + e);
            return;
        }
        Net.IO.execute(new Runnable() {
            @Override
            public void run() {
                boolean stale;
                String before = signature();
                synchronized (LOCK) {
                    try {
                        JSONObject st = state(c);
                        stale = !sig.equals(st.optString("sig")) || System.currentTimeMillis() - st.optLong("checked", 0) > CHECK_EVERY;
                        st.put("watch", watch);
                        st.put("sources", sources);
                        st.put("sig", sig);
                        save(c);
                    } catch (Exception e) {
                        return;
                    }
                    rebuild(c);
                }
                if (stale && enabled(c)) check(c);
                if (!before.equals(signature()) && changed != null) main.post(changed);
            }
        });
    }

    private static String signature() {
        StringBuilder sb = new StringBuilder();
        for (Alert a : all()) sb.append(a.showId).append(':').append(a.videoId).append(':').append(a.count).append(' ');
        return sb.toString();
    }

    /**
     * Asks the addons for the followed shows' latest episodes (blocking: call off the main thread). Returns the
     * alerts nobody was told about yet, and remembers them as told.
     */
    public static List<Alert> check(Context ctx) {
        final Context c = ctx.getApplicationContext();
        List<Alert> fresh = new ArrayList<>();
        JSONArray watch, sources;
        synchronized (LOCK) {
            if (checking) return fresh;
            checking = true;
            JSONObject st = state(c);
            watch = st.optJSONArray("watch");
            sources = st.optJSONArray("sources");
        }
        try {
            if (watch == null || sources == null || watch.length() == 0 || sources.length() == 0) return fresh;
            JSONObject found = new JSONObject();
            boolean answered = false;
            for (int s = 0; s < sources.length(); s++) {
                JSONArray urls = (JSONArray) SharedCore.call("newEpisodesRequests",
                        new JSONObject().put("watch", watch).put("source", sources.optJSONObject(s)).put("found", found.names() != null ? found.names() : new JSONArray()));
                for (int u = 0; u < urls.length(); u++) {
                    String url = urls.getString(u);
                    try {
                        JSONObject r = new JSONObject(Net.get(url));
                        answered = true;
                        JSONObject kept = (JSONObject) SharedCore.call("newEpisodesKeep", new JSONObject().put("answer", r).put("now", System.currentTimeMillis()));
                        JSONArray names = kept.names();
                        for (int i = 0; names != null && i < names.length(); i++) found.put(names.getString(i), kept.get(names.getString(i)));
                    } catch (Exception e) {
                        Log.w(TAG, "no answer from " + Net.shortUrl(url) + ": " + e);
                    }
                }
            }
            if (!answered) return fresh;
            synchronized (LOCK) {
                JSONObject st = state(c);
                st.put("found", found);
                st.put("checked", System.currentTimeMillis());
                rebuild(c);
                JSONObject told = st.optJSONObject("told");
                JSONArray list = new JSONArray();
                for (Alert a : all()) list.put(toJson(a));
                JSONObject t = (JSONObject) SharedCore.call("newEpisodesTell",
                        new JSONObject().put("alerts", list).put("told", told != null ? told : new JSONObject()).put("now", System.currentTimeMillis()));
                st.put("told", t.getJSONObject("told"));
                JSONArray news = t.getJSONArray("fresh");
                for (int i = 0; i < news.length(); i++) fresh.add(alertOf(news.getJSONObject(i)));
                save(c);
            }
            Log.i(TAG, "checked " + watch.length() + " shows: " + alerts.size() + " with a new episode, " + fresh.size() + " not told yet");
        } catch (Exception e) {
            Log.w(TAG, "check failed: " + e);
        } finally {
            synchronized (LOCK) {
                checking = false;
            }
        }
        return fresh;
    }

    /** Works the alerts out again from what was found, what was watched and what was seen. Hold LOCK. */
    private static void rebuild(Context c) {
        Map<String, Alert> out = new HashMap<>();
        JSONObject st = state(c);
        JSONArray watch = st.optJSONArray("watch");
        JSONObject found = st.optJSONObject("found"), seen = st.optJSONObject("seen");
        if (enabled(c) && watch != null && found != null) {
            try {
                JSONArray list = (JSONArray) SharedCore.call("newEpisodesAlerts", new JSONObject().put("watch", watch).put("found", found)
                        .put("seen", seen != null ? seen : new JSONObject()).put("now", System.currentTimeMillis()));
                for (int i = 0; i < list.length(); i++) {
                    Alert a = alertOf(list.getJSONObject(i));
                    out.put(a.showId, a);
                }
            } catch (Exception e) {
                Log.w(TAG, "alerts not worked out: " + e);
            }
        }
        alerts = out;
    }

    private static Alert alertOf(JSONObject o) {
        Alert a = new Alert();
        a.showId = o.optString("showId");
        a.type = o.optString("type", "series");
        a.name = o.optString("name");
        a.poster = o.has("poster") ? o.optString("poster") : null;
        a.videoId = o.optString("videoId");
        a.title = o.optString("title");
        a.season = o.optInt("season");
        a.episode = o.optInt("episode");
        a.count = o.optInt("count");
        a.released = o.optLong("released");
        return a;
    }

    private static JSONObject toJson(Alert a) throws Exception {
        return new JSONObject().put("showId", a.showId).put("type", a.type).put("name", a.name).put("poster", a.poster)
                .put("videoId", a.videoId).put("title", a.title).put("season", a.season).put("episode", a.episode)
                .put("count", a.count).put("released", a.released);
    }

    private static JSONObject state(Context c) {
        if (state != null) return state;
        try {
            File f = file(c);
            if (f.exists()) {
                byte[] b = new byte[(int) f.length()];
                FileInputStream in = new FileInputStream(f);
                int off = 0, r;
                while (off < b.length && (r = in.read(b, off, b.length - off)) > 0) off += r;
                in.close();
                state = new JSONObject(new String(b, StandardCharsets.UTF_8));
            }
        } catch (Exception e) {
            Log.w(TAG, "saved alerts unreadable: " + e);
        }
        if (state == null) state = new JSONObject();
        rebuild(c);
        return state;
    }

    /** Reads last run's alerts, so the marks are there before the library has loaded. */
    public static void load(Context c) {
        synchronized (LOCK) {
            state(c.getApplicationContext());
        }
    }

    private static void save(Context c) {
        try {
            FileOutputStream out = new FileOutputStream(file(c));
            out.write(state.toString().getBytes(StandardCharsets.UTF_8));
            out.close();
        } catch (Exception e) {
            Log.w(TAG, "alerts not saved: " + e);
        }
    }

    private static File file(Context c) {
        return new File(c.getFilesDir(), "new-episodes.json");
    }

    /** Milliseconds for "2026-11-10T03:12:45.123Z" (also without the time), 0 when it isn't a date. */
    static long parseIso(String s) {
        if (s == null || s.length() < 10) return 0;
        try {
            boolean time = s.length() >= 19 && s.charAt(10) == 'T';
            SimpleDateFormat f = new SimpleDateFormat(time ? "yyyy-MM-dd'T'HH:mm:ss" : "yyyy-MM-dd", Locale.US);
            f.setTimeZone(TimeZone.getTimeZone("UTC"));
            return f.parse(s.substring(0, time ? 19 : 10)).getTime();
        } catch (Exception e) {
            return 0;
        }
    }
}
