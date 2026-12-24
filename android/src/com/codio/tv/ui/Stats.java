package com.codio.tv.ui;

import android.content.SharedPreferences;

import com.codio.tv.BuildConfig;
import com.codio.tv.music.Model;
import com.codio.tv.music.MusicNet;

import com.codio.tv.Log;
import com.codio.tv.SharedCore;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import java.util.UUID;

/**
 * Your stats (TV and phone). Codio counts it itself: the seconds a video really played (from the player's clock, so
 * pauses and jumps don't count) and the songs that started, on this device, for each profile. Every device keeps its
 * own counts in the account (hidden library entry codio:stats, one slot per device), so all of them show the same
 * totals. Same rules and format as ios/Codio/Store/Stats.swift and windows/.../Codio/stats.ts (DESIGN.md "Your stats").
 */
public final class Stats {
    private static final String WATCH = "stats_watch_v2", LISTEN = "stats_listen_v1", REMOTE = "stats_remote_v1", DEVICE = "stats_device_id";
    static final String ITEM_ID = "codio:stats";
    private static final String API = "https://api.strem.io/api/";
    public static final int MAX_SONGS = 2000;

    private Stats() {
    }

    public static int thisYear() {
        return Calendar.getInstance().get(Calendar.YEAR);
    }

    private static SharedPreferences prefs() {
        return MusicNet.prefs();
    }

    private static JSONObject read(String key) {
        SharedPreferences p = prefs();
        if (p == null) return new JSONObject();
        try {
            return new JSONObject(p.getString(key, "{}"));
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private static void write(String key, JSONObject o) {
        SharedPreferences p = prefs();
        if (p != null) p.edit().putString(key, o.toString()).apply();
    }

    private static JSONObject child(JSONObject o, String key) throws Exception {
        JSONObject c = o.optJSONObject(key);
        if (c == null) o.put(key, c = new JSONObject());
        return c;
    }

    private static String deviceId() {
        SharedPreferences p = prefs();
        if (p == null) return "unknown";
        String id = p.getString(DEVICE, null);
        if (id == null) {
            id = (BuildConfig.PHONE ? "android-" : "tv-") + UUID.randomUUID().toString().substring(0, 8);
            p.edit().putString(DEVICE, id).apply();
        }
        return id;
    }

    // ---- Counting what plays

    private static String playingId;
    private static double lastPos = -1;
    private static long pendingMs;
    private static Store.Meta pendingMeta;
    private static long lastFlush;

    /**
     * The player's clock moved to pos (seconds) while m plays. Only forward steps of up to 3 s count, so a pause, a
     * seek or a source switch adds nothing. Saved every 30 s of watching and when the video stops.
     */
    public static synchronized void tick(Store.Meta m, double pos) {
        if (m == null || m.id == null || m.id.isEmpty()) return;
        if (!m.id.equals(playingId)) {
            flush();
            playingId = m.id;
            lastPos = pos;
            return;
        }
        double d = pos - lastPos;
        lastPos = pos;
        if (d > 0 && d <= 3) {
            pendingMs += Math.round(d * 1000);
            pendingMeta = m;
        }
        long now = System.currentTimeMillis();
        if (pendingMs >= 30000 || (pendingMs > 0 && now - lastFlush > 60000)) flush();
    }

    /** The video stopped (player closed). */
    public static synchronized void stopped() {
        flush();
        playingId = null;
        lastPos = -1;
    }

    private static void flush() {
        lastFlush = System.currentTimeMillis();
        if (pendingMs <= 0 || pendingMeta == null || prefs() == null) {
            pendingMs = 0;
            return;
        }
        Store.Meta m = pendingMeta;
        long add = pendingMs;
        pendingMs = 0;
        try {
            JSONObject all = read(WATCH);
            JSONObject mine = child(all, Store.profileId());
            if (!mine.has("since")) mine.put("since", System.currentTimeMillis());
            JSONObject year = child(child(mine, "years"), String.valueOf(thisYear()));
            JSONArray e = year.optJSONArray(m.id);
            long ms = (e != null ? e.optLong(0) : 0) + add;
            year.put(m.id, new JSONArray().put(ms).put(m.type == null ? "" : m.type).put(m.name == null ? "" : m.name)
                    .put(m.poster == null ? JSONObject.NULL : m.poster));
            write(WATCH, all);
            dirty = true;
        } catch (Exception ignored) {
        }
    }

    // ---- Listening

    /** A song started playing (any source, downloads too). */
    public static synchronized void record(Model.Track t) {
        if (t == null || prefs() == null) return;
        try {
            JSONObject all = read(LISTEN);
            JSONObject mine = child(all, Store.profileId());
            JSONObject y = child(mine, String.valueOf(thisYear()));
            y.put("plays", y.optInt("plays") + 1);
            y.put("seconds", y.optDouble("seconds", 0) + Math.max(0, t.durationMs) / 1000.0);
            JSONObject songs = child(y, "songs");
            String sk = norm(t.artist) + "|" + norm(t.title);
            JSONObject song = songs.optJSONObject(sk);
            if (song == null) song = new JSONObject().put("track", t.toJson()).put("count", 0);
            song.put("count", song.optInt("count") + 1);
            if (t.artworkURL != null) song.put("track", t.toJson());
            songs.put(sk, song);
            if (songs.length() > MAX_SONGS) {
                List<String> keys = sortedKeys(songs, "count");
                for (int i = MAX_SONGS; i < keys.size(); i++) songs.remove(keys.get(i));
            }
            String ak = norm(t.artist);
            if (!ak.isEmpty()) {
                JSONObject artists = child(y, "artists");
                JSONObject a = artists.optJSONObject(ak);
                artists.put(ak, new JSONObject().put("name", t.artist).put("count", (a == null ? 0 : a.optInt("count")) + 1));
            }
            write(LISTEN, all);
            dirty = true;
        } catch (Exception ignored) {
        }
    }

    private static List<String> sortedKeys(final JSONObject o, final String field) {
        List<String> keys = new ArrayList<>();
        for (Iterator<String> it = o.keys(); it.hasNext(); ) keys.add(it.next());
        Collections.sort(keys, new Comparator<String>() {
            @Override
            public int compare(String a, String b) {
                return o.optJSONObject(b).optInt(field) - o.optJSONObject(a).optInt(field);
            }
        });
        return keys;
    }

    static String norm(String s) {
        return s == null ? "" : s.trim().toLowerCase(Locale.ROOT);
    }

    // ---- This device's slot in the account, and everyone's together

    /** This device's counts for the profile, in the account's format (the shared core picks what goes in). */
    private static JSONObject mySlot(String profile) throws Exception {
        JSONObject w = read(WATCH).optJSONObject(profile), l = read(LISTEN).optJSONObject(profile);
        return (JSONObject) SharedCore.call("statsSlot", new JSONObject().put("watch", w != null ? w : new JSONObject())
                .put("listen", l != null ? l : new JSONObject()).put("kind", BuildConfig.PHONE ? "android" : "tv").put("at", System.currentTimeMillis()));
    }

    /** Every device's slot for the profile: the other devices' as last read from the account, and this one's as it is now. */
    private static List<JSONObject> slots(String profile) {
        List<JSONObject> out = new ArrayList<>();
        JSONObject others = read(REMOTE).optJSONObject(profile);
        String me = deviceId();
        if (others != null) for (Iterator<String> it = others.keys(); it.hasNext(); ) {
            String id = it.next();
            if (!id.equals(me) && others.optJSONObject(id) != null) out.add(others.optJSONObject(id));
        }
        try {
            out.add(mySlot(profile));
        } catch (Exception ignored) {
        }
        return out;
    }

    // ---- Account sync

    private static final android.os.Handler MAIN = new android.os.Handler(android.os.Looper.getMainLooper());
    private static volatile boolean dirty = true, busy;
    private static volatile long lastSync;

    /** Puts this device's counts in the account and reads the others'. At most every 10 minutes unless forced. */
    public static void sync(final String authKey, boolean force, final Runnable done) {
        if (authKey == null || prefs() == null || busy) return;
        long now = System.currentTimeMillis();
        if (!force && now - lastSync < 10 * 60000) return;
        busy = true;
        lastSync = now;
        final String profile = Store.profileId();
        Net.IO.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    synchronized (Stats.class) {
                        flush();
                    }
                    JSONObject r = call("datastoreGet", new JSONObject().put("authKey", authKey).put("collection", "libraryItem")
                            .put("ids", new JSONArray().put(ITEM_ID)).put("all", false));
                    JSONObject devices = new JSONObject();
                    JSONArray items = r.optJSONArray("result");
                    for (int i = 0; items != null && i < items.length(); i++) {
                        JSONObject it = items.optJSONObject(i);
                        if (it == null || !ITEM_ID.equals(it.optString("_id"))) continue;
                        try {
                            JSONObject box = new JSONObject(it.optString("name", "{}"));
                            if (box.optJSONObject("devices") != null) devices = box.optJSONObject("devices");
                        } catch (Exception ignored) {
                        }
                    }
                    JSONObject all = read(REMOTE);
                    all.put(profile, new JSONObject(devices.toString()));
                    write(REMOTE, all);
                    if (dirty || devices.optJSONObject(deviceId()) == null) {
                        devices.put(deviceId(), mySlot(profile));
                        JSONObject box = new JSONObject().put("v", 1).put("devices", devices);
                        call("datastorePut", new JSONObject().put("authKey", authKey).put("collection", "libraryItem")
                                .put("changes", new JSONArray().put(hiddenItem(box.toString()))));
                        dirty = false;
                    }
                } catch (Exception ignored) {
                    lastSync = 0;
                } finally {
                    busy = false;
                    if (done != null) MAIN.post(done);
                }
            }
        });
    }

    private static JSONObject call(String method, JSONObject body) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(API + method).openConnection();
        try {
            c.setConnectTimeout(15000);
            c.setReadTimeout(20000);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            OutputStream out = c.getOutputStream();
            out.write(body.toString().getBytes("UTF-8"));
            out.close();
            if (c.getResponseCode() != 200) throw new Exception("Stremio answered " + c.getResponseCode());
            InputStream in = c.getInputStream();
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            byte[] b = new byte[8192];
            int n;
            while ((n = in.read(b)) > 0) buf.write(b, 0, n);
            in.close();
            JSONObject r = new JSONObject(buf.toString("UTF-8"));
            if (r.has("error") && !r.isNull("error")) throw new Exception("Stremio said no");
            return r;
        } finally {
            c.disconnect();
        }
    }

    private static JSONObject hiddenItem(String name) throws Exception {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        String now = f.format(new Date());
        JSONObject st = new JSONObject()
                .put("lastWatched", JSONObject.NULL).put("timeWatched", 0).put("timeOffset", 0)
                .put("overallTimeWatched", 0).put("timesWatched", 0).put("flaggedWatched", 0)
                .put("duration", 0).put("video_id", JSONObject.NULL).put("watched", JSONObject.NULL)
                .put("noNotif", true);
        JSONObject hints = new JSONObject().put("defaultVideoId", JSONObject.NULL)
                .put("featuredVideoId", JSONObject.NULL).put("hasScheduledVideos", false);
        return new JSONObject().put("_id", ITEM_ID).put("name", name).put("type", "other")
                .put("poster", JSONObject.NULL).put("posterShape", "poster")
                .put("removed", true).put("temp", true).put("_ctime", now).put("_mtime", now)
                .put("state", st).put("behaviorHints", hints);
    }

    // ---- What the stats page shows

    public static final class Title {
        public Store.LibraryEntry entry;
        public double ms;
    }

    public static final class Watch {
        public double ms;
        /** All time only: what the Stremio library had before Codio counted (its running totals, less Codio's own). */
        public double before;
        /** When Codio started counting on the first of the profile's devices (ms), 0 when nothing yet. */
        public long since;
        public final List<Title> shows = new ArrayList<>(), movies = new ArrayList<>();
    }

    /** year 0 = all time. lib is the profile's library (names, posters, and the older totals for "before Codio"). */
    public static Watch watch(List<Store.LibraryEntry> lib, String profile, int year) {
        Watch out = new Watch();
        try {
            Map<String, Store.LibraryEntry> byId = new HashMap<>();
            JSONArray library = new JSONArray();
            for (Store.LibraryEntry e : lib) {
                if (e.id == null) continue;
                byId.put(e.id, e);
                library.put(new JSONObject().put("id", e.id).put("type", e.type == null ? "" : e.type).put("overall", e.overall));
            }
            JSONArray slots = new JSONArray();
            for (JSONObject slot : slots(profile)) slots.put(slot);
            JSONObject w = (JSONObject) SharedCore.call("statsWatch", new JSONObject().put("slots", slots).put("library", library).put("year", year));
            out.ms = w.optDouble("ms", 0);
            out.before = w.optDouble("before", 0);
            out.since = w.optLong("since", 0);
            titles(w.optJSONArray("shows"), byId, out.shows);
            titles(w.optJSONArray("movies"), byId, out.movies);
        } catch (Exception e) {
            Log.w("CodioStats", "stats not worked out: " + e);
        }
        return out;
    }

    private static void titles(JSONArray list, Map<String, Store.LibraryEntry> byId, List<Title> out) throws Exception {
        for (int i = 0; list != null && i < list.length(); i++) {
            JSONObject t = list.getJSONObject(i);
            Store.LibraryEntry le = byId.get(t.optString("id"));
            if (le == null || le.meta == null) {
                le = new Store.LibraryEntry();
                le.id = t.optString("id");
                le.type = t.optString("type", "movie");
                JSONObject m = new JSONObject().put("id", le.id).put("type", le.type).put("name", t.optString("name", ""));
                if (!t.isNull("poster")) m.put("poster", t.optString("poster"));
                le.meta = Store.Meta.parse(m);
                le.meta.id = le.id;
            }
            Title ti = new Title();
            ti.entry = le;
            ti.ms = t.optDouble("ms", 0);
            out.add(ti);
        }
    }

    /** Hours with one decimal under 10 ("2.5", "14"). */
    public static String hours(double ms) {
        double h = ms / 3600000.0;
        if (h < 10) return String.format(Locale.US, "%.1f", h);
        return String.valueOf(Math.round(h));
    }

    public static String count(int n, String word) {
        return n == 1 ? "1 " + word : n + " " + word + "s";
    }

    /** "Counted by Codio on all your devices since 19 Nov 2026." */
    public static String sinceLine(Watch w) {
        if (w.since <= 0) return "Codio counts what plays on all your devices, from now on.";
        return "Counted by Codio on all your devices since " + new SimpleDateFormat("d MMM yyyy", Locale.US).format(new Date(w.since)) + ".";
    }

    public static final class Song {
        public Model.Track track;
        public int count;
    }

    public static final class Artist {
        public String name;
        public int count;
    }

    public static final class Listen {
        public double seconds;
        public int plays;
        public final List<Song> songs = new ArrayList<>();
        public final List<Artist> artists = new ArrayList<>();
    }

    /** year 0 = all years added together; every device of the profile. */
    public static Listen listen(int year) {
        Listen out = new Listen();
        try {
            JSONArray slots = new JSONArray();
            for (JSONObject slot : slots(Store.profileId())) slots.put(slot);
            JSONObject l = (JSONObject) SharedCore.call("statsListen", new JSONObject().put("slots", slots).put("year", year));
            out.seconds = l.optDouble("seconds", 0);
            out.plays = l.optInt("plays");
            JSONArray songs = l.optJSONArray("songs"), artists = l.optJSONArray("artists");
            for (int i = 0; songs != null && i < songs.length(); i++) {
                Model.Track t = Model.Track.fromJson(songs.getJSONObject(i).optJSONObject("track"));
                if (t == null) continue;
                Song s = new Song();
                s.track = t;
                s.count = songs.getJSONObject(i).optInt("count");
                out.songs.add(s);
            }
            for (int i = 0; artists != null && i < artists.length(); i++) {
                Artist a = new Artist();
                a.name = artists.getJSONObject(i).optString("name");
                a.count = artists.getJSONObject(i).optInt("count");
                out.artists.add(a);
            }
        } catch (Exception e) {
            Log.w("CodioStats", "listening stats not worked out: " + e);
        }
        return out;
    }
}
