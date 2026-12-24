package com.codio.tv.music;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONArray;
import org.json.JSONObject;
import org.json.JSONTokener;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadFactory;

/**
 * The network part of Music: calls to MusicBrainz, ListenBrainz and music addons, with Codio's User-Agent, one call a
 * second to each metadata server (MusicBrainz asks for that) and a small disk cache. The same rules as
 * windows/desktop/codio-music.js. Addon links (they can hold a personal token) are never logged or cached.
 */
public final class MusicNet {
    private MusicNet() {}

    static final String USER_AGENT = "Codio/1.9 ( https://github.com/cody103733/Codio )";
    static final long DAY = 24L * 3600 * 1000;

    private static Context app;
    private static File cacheDir;
    private static SharedPreferences prefs;
    public static final Handler MAIN = new Handler(Looper.getMainLooper());
    /**
     * Background work for Music (searches, rows, addon calls). Newest first: a page just opened doesn't wait behind the
     * work the page before it queued.
     */
    public static final ExecutorService POOL = new java.util.concurrent.ThreadPoolExecutor(8, 8, 0L, java.util.concurrent.TimeUnit.MILLISECONDS,
            new java.util.concurrent.LinkedBlockingDeque<Runnable>() {
                @Override
                public boolean offer(Runnable r) {
                    return offerFirst(r);
                }
            }, new ThreadFactory() {
        int n = 0;

        @Override
        public synchronized Thread newThread(Runnable r) {
            Thread t = new Thread(r, "codio-music-" + (n++));
            t.setDaemon(true);
            t.setPriority(Thread.NORM_PRIORITY - 1);
            return t;
        }
    });

    public static synchronized void init(Context c) {
        if (app != null) return;
        app = c.getApplicationContext();
        cacheDir = new File(app.getCacheDir(), "music-cache");
        cacheDir.mkdirs();
        prefs = app.getSharedPreferences("codio_music", Context.MODE_PRIVATE);
        POOL.execute(new Runnable() {
            @Override
            public void run() {
                pruneCache();
            }
        });
    }

    /** Nothing in the cache is read after 30 days; also keep it under 40 MB (low-storage TVs), oldest first. */
    static void pruneCache() {
        try {
            File[] files = cacheDir.listFiles();
            if (files == null) return;
            long now = System.currentTimeMillis(), total = 0;
            List<File> kept = new ArrayList<>();
            for (File f : files) {
                if (now - f.lastModified() > 31 * DAY) f.delete();
                else {
                    kept.add(f);
                    total += f.length();
                }
            }
            if (total <= 40L * 1024 * 1024) return;
            Collections.sort(kept, new Comparator<File>() {
                @Override
                public int compare(File a, File b) {
                    return Long.compare(a.lastModified(), b.lastModified());
                }
            });
            for (File f : kept) {
                if (total <= 30L * 1024 * 1024) break;
                total -= f.length();
                f.delete();
            }
        } catch (Exception ignored) {
            // the cache is a bonus
        }
    }

    public static Context context() {
        return app;
    }

    public static SharedPreferences prefs() {
        return prefs;
    }

    public static final class Reply {
        public int status;
        public int retryAfter = -1;
        public byte[] body = new byte[0];

        public String text() {
            return new String(body, StandardCharsets.UTF_8);
        }

        /** The JSON body (a JSONObject or JSONArray), or null. */
        public Object json() {
            try {
                String t = text().trim();
                return t.length() == 0 ? null : new JSONTokener(t).nextValue();
            } catch (Exception e) {
                return null;
            }
        }

        public JSONObject object() {
            Object o = json();
            return o instanceof JSONObject ? (JSONObject) o : null;
        }
    }

    /** One request; follows up to 3 redirects. headers may be null. */
    public static Reply fetch(String url, String method, Map<String, String> headers, byte[] body, int timeoutMs) throws IOException {
        for (int hop = 0; ; hop++) {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(12000);
            c.setReadTimeout(timeoutMs);
            c.setInstanceFollowRedirects(false);
            c.setRequestMethod(method);
            c.setRequestProperty("User-Agent", USER_AGENT);
            c.setRequestProperty("Accept", "application/json");
            if (headers != null) for (Map.Entry<String, String> e : headers.entrySet()) c.setRequestProperty(e.getKey(), e.getValue());
            if (body != null) {
                c.setDoOutput(true);
                c.setFixedLengthStreamingMode(body.length);
                c.getOutputStream().write(body);
            }
            try {
                int code = c.getResponseCode();
                if (code >= 300 && code < 400 && c.getHeaderField("Location") != null && hop < 3) {
                    url = new URL(new URL(url), c.getHeaderField("Location")).toString();
                    method = "GET";
                    body = null;
                    continue;
                }
                Reply r = new Reply();
                r.status = code;
                String ra = c.getHeaderField("Retry-After");
                if (ra != null) {
                    try {
                        r.retryAfter = Integer.parseInt(ra.trim());
                    } catch (NumberFormatException ignored) {
                    }
                }
                InputStream in = code / 100 == 2 ? c.getInputStream() : c.getErrorStream();
                if (in != null) {
                    ByteArrayOutputStream out = new ByteArrayOutputStream(16384);
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n);
                        if (out.size() > 8 * 1024 * 1024) throw new IOException("Answer too large");
                    }
                    in.close();
                    r.body = out.toByteArray();
                }
                return r;
            } finally {
                c.disconnect();
            }
        }
    }

    public static Reply get(String url, int timeoutMs) throws IOException {
        return fetch(url, "GET", null, null, timeoutMs);
    }

    // Calls to one server start at least gap ms apart (MusicBrainz asks for no more than one a second); they may overlap.
    // Waiting calls go newest first, like Codio for Windows: a page just opened (an album) asks last, after the dozens of
    // lookups the page before it queued, and used to wait for all of them.
    private static final class Lane {
        long next;
        final java.util.ArrayDeque<Object> pages = new java.util.ArrayDeque<>();
    }

    private static final Map<String, Lane> LANES = new HashMap<>();

    private static Lane lane(String origin) {
        synchronized (LANES) {
            Lane l = LANES.get(origin);
            if (l == null) LANES.put(origin, l = new Lane());
            return l;
        }
    }

    public static void spaced(String origin, long gapMs) {
        Lane l = lane(origin);
        Object me = new Object();
        synchronized (l) {
            l.pages.addLast(me);
            try {
                for (;;) {
                    long now = System.currentTimeMillis();
                    boolean mine = l.pages.peekLast() == me;
                    if (mine && now >= l.next) {
                        l.pages.removeLast();
                        l.next = now + gapMs;
                        l.notifyAll();
                        return;
                    }
                    l.wait(mine ? Math.max(1, Math.min(250, l.next - now)) : 250);
                }
            } catch (InterruptedException e) {
                l.pages.remove(me);
                l.notifyAll();
            }
        }
    }

    private static final Object BG = new Object();

    /**
     * Background work (matching chart albums and artists): one at a time, and only once nothing else is waiting for that
     * server, so a page you open goes first.
     */
    public static void spacedBackground(String origin, long gapMs) {
        Lane l = lane(origin);
        synchronized (BG) {
            synchronized (l) {
                try {
                    for (;;) {
                        long now = System.currentTimeMillis();
                        if (l.pages.isEmpty() && now >= l.next) {
                            l.next = now + gapMs;
                            return;
                        }
                        l.wait(Math.max(1, Math.min(250, l.next - now)));
                    }
                } catch (InterruptedException ignored) {
                    // go now
                }
            }
        }
    }

    // ---- disk cache

    private static File cacheFile(String key, String ext) {
        try {
            byte[] d = MessageDigest.getInstance("SHA-1").digest(key.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (byte b : d) sb.append(String.format("%02x", b));
            return new File(cacheDir, sb + ext);
        } catch (Exception e) {
            return new File(cacheDir, Integer.toHexString(key.hashCode()) + ext);
        }
    }

    public static byte[] readCache(String key, long ttl) {
        try {
            File f = cacheFile(key, ".json");
            if (!f.exists() || System.currentTimeMillis() - f.lastModified() > ttl) return null;
            FileInputStream in = new FileInputStream(f);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            in.close();
            return out.toByteArray();
        } catch (Exception e) {
            return null;
        }
    }

    public static void writeCache(String key, byte[] body) {
        try {
            FileOutputStream out = new FileOutputStream(cacheFile(key, ".json"));
            out.write(body);
            out.close();
        } catch (Exception ignored) {
            // the cache is a bonus
        }
    }

    /** Thrown when a metadata server is busy (503/429) or says no. */
    public static final class Busy extends IOException {
        public final int status;

        Busy(int status, String m) {
            super(m);
            this.status = status;
        }
    }

    /**
     * MusicBrainz or ListenBrainz: queued (one call a second per server), cached, JSON only. Returns the parsed body
     * (a JSONObject or JSONArray), or null for an empty answer (204).
     */
    public static Object metadata(String origin, String path, long ttl) throws IOException {
        return metadata(origin, path, ttl, false);
    }

    public static Object metadata(String origin, String path, long ttl, boolean background) throws IOException {
        String url = origin + path;
        byte[] cached = readCache(url, ttl);
        if (cached != null) {
            try {
                return new JSONTokener(new String(cached, StandardCharsets.UTF_8)).nextValue();
            } catch (Exception ignored) {
            }
        }
        for (int attempt = 0; attempt < 3; attempt++) {
            if (background) spacedBackground(origin, 1000);
            else spaced(origin, 1000);
            Reply r = get(url, 15000);
            if (r.status == 200) {
                writeCache(url, r.body);
                return r.json();
            }
            if (r.status == 204) return null;
            if ((r.status == 503 || r.status == 429) && attempt < 2) {
                try {
                    Thread.sleep(3000);
                } catch (InterruptedException ignored) {
                }
                continue;
            }
            throw new Busy(r.status, "The music database answered " + r.status);
        }
        throw new Busy(503, "The music database is busy");
    }

    // ---- music lookups through the shared core (core/src/musicweb.rs): the core says what to ask and what the answer
    // means; this side sends the request, spaces and caches it.

    /** The core's request for a lookup: {url, cacheKey, ttlMs, host, gapMs, background, take?}. */
    public static JSONObject request(JSONObject args) throws Exception {
        return (JSONObject) com.codio.tv.SharedCore.call("musicRequest", args);
    }

    /** What an answer means (the core's musicParse), given the lookup's args. */
    public static Object parse(JSONObject args, int status, Object json, int retryAfter) throws Exception {
        JSONObject a = new JSONObject(args.toString());
        a.put("status", status).put("json", json == null ? JSONObject.NULL : json);
        if (retryAfter >= 0) a.put("retryAfter", retryAfter);
        return com.codio.tv.SharedCore.call("musicParse", a);
    }

    static String origin(String url) {
        try {
            URL u = new URL(url);
            return u.getProtocol() + "://" + u.getAuthority();
        } catch (Exception e) {
            return url;
        }
    }

    /** The MusicBrainz server set in Music settings, as a base link, or null for musicbrainz.org. */
    static String mbBaseLink() {
        String base = mbBase();
        if (base.length() == 0) return null;
        base = base.replaceAll("/+$", "");
        return base.matches("(?i)^https?://.*") ? base : "https://" + base;
    }

    /** One answer for a request (cached, spaced): {status, json}. Busy when a metadata server stays busy. */
    static Object[] answer(JSONObject r) throws IOException {
        String url = r.optString("url"), key = r.optString("cacheKey", url), host = r.optString("host");
        long ttl = r.optLong("ttlMs", 0), gap = r.optLong("gapMs", 0);
        boolean background = r.optBoolean("background", false);
        if (ttl > 0) {
            byte[] cached = readCache(key, ttl);
            if (cached != null) {
                try {
                    return new Object[] {200, new JSONTokener(new String(cached, StandardCharsets.UTF_8)).nextValue()};
                } catch (Exception ignored) {
                    // read it again
                }
            }
        }
        boolean metadata = "musicbrainz".equals(host) || "listenbrainz".equals(host) || "labs".equals(host);
        for (int attempt = 0; ; attempt++) {
            if (gap > 0) {
                if (background) spacedBackground(origin(url), gap);
                else spaced(origin(url), gap);
            }
            Reply rep = get(url, "addon".equals(host) ? 12000 : 15000);
            if (metadata && (rep.status == 503 || rep.status == 429)) {
                if (attempt < 2) {
                    try {
                        Thread.sleep(3000);
                    } catch (InterruptedException ignored) {
                    }
                    continue;
                }
                throw new Busy(rep.status, "The music database is busy");
            }
            Object json = rep.json();
            // Deezer says "too many requests" with a 200: not kept
            boolean refused = "deezer".equals(host) && json instanceof JSONObject && ((JSONObject) json).has("error");
            if (rep.status == 200 && ttl > 0 && !refused) writeCache(key, rep.body);
            return new Object[] {rep.status, json, rep.retryAfter};
        }
    }

    /**
     * A whole lookup: the core's request, the answer (cached and spaced as the core says), and what it means, following
     * the core's "ask this instead" answers. Blocking. Throws when the server can't be reached.
     */
    public static Object lookup(JSONObject args) throws Exception {
        if (!args.has("base") && args.optString("what").startsWith("mb")) {
            String base = mbBaseLink();
            if (base != null) args = new JSONObject(args.toString()).put("base", base);
        }
        for (int hop = 0; ; hop++) {
            Object[] a = answer(request(args));
            Object out = parse(args, (Integer) a[0], a[1], a.length > 2 ? (Integer) a[2] : -1);
            if (hop < 3 && out instanceof JSONObject && ((JSONObject) out).has("retry")) {
                args = ((JSONObject) out).getJSONObject("retry");
                continue;
            }
            return out;
        }
    }

    /** A lookup's result as songs / albums / artists (empty when the lookup failed). */
    public static List<Model.Track> tracks(Object o) {
        List<Model.Track> out = new ArrayList<>();
        JSONArray a = arr(o);
        for (int i = 0; i < a.length(); i++) {
            Model.Track t = Model.Track.fromJson(a.optJSONObject(i));
            if (t != null) out.add(t);
        }
        return out;
    }

    public static List<Model.Album> albums(Object o) {
        List<Model.Album> out = new ArrayList<>();
        JSONArray a = arr(o);
        for (int i = 0; i < a.length(); i++) {
            Model.Album x = Model.Album.fromJson(a.optJSONObject(i));
            if (x != null) out.add(x);
        }
        return out;
    }

    public static List<Model.Artist> artists(Object o) {
        List<Model.Artist> out = new ArrayList<>();
        JSONArray a = arr(o);
        for (int i = 0; i < a.length(); i++) {
            Model.Artist x = Model.Artist.fromJson(a.optJSONObject(i));
            if (x != null) out.add(x);
        }
        return out;
    }

    /** {"what": what, k1: v1, k2: v2...} */
    public static JSONObject args(String what, Object... kv) {
        JSONObject o = new JSONObject();
        try {
            o.put("what", what);
            for (int i = 0; i + 1 < kv.length; i += 2) o.put((String) kv[i], kv[i + 1] == null ? JSONObject.NULL : kv[i + 1]);
        } catch (Exception ignored) {
        }
        return o;
    }

    public static JSONArray arr(Object o) {
        return o instanceof JSONArray ? (JSONArray) o : new JSONArray();
    }

    public static JSONObject obj(Object o) {
        return o instanceof JSONObject ? (JSONObject) o : new JSONObject();
    }

    // ---- settings

    public static String mbBase() {
        String s = prefs.getString("mbBase", "");
        return s == null ? "" : s.trim();
    }

    public static void setMbBase(String s) {
        prefs.edit().putString("mbBase", s == null ? "" : s.trim()).apply();
    }

    /** Your own Last.fm API key; with one, the Popular rows use Last.fm's chart instead of Apple's. */
    public static String lastfmKey() {
        String s = prefs.getString("lastfmKey", "");
        return s == null ? "" : s.trim();
    }

    public static void setLastfmKey(String s) {
        prefs.edit().putString("lastfmKey", s == null ? "" : s.trim()).apply();
    }

    /** True when you picked Last.fm's chart (Apple's, the closest to Billboard, is the default). */
    /** The genre charts shown on the Music page (Apple genre ids, in the order picked). */
    public static java.util.List<String> chartGenres() {
        String s = prefs.getString("chartGenres", null);
        java.util.List<String> out = new java.util.ArrayList<>();
        if (s == null) s = "14,18,6,21,15";
        for (String g : s.split(",")) if (g.matches("\\d+")) out.add(g);
        return out;
    }

    public static void setChartGenres(java.util.List<String> ids) {
        prefs.edit().putString("chartGenres", android.text.TextUtils.join(",", ids)).apply();
    }

    /** Moves a picked genre `by` places (negative: earlier on the Music page). */
    public static void moveChartGenre(String id, int by) {
        java.util.List<String> now = chartGenres();
        int at = now.indexOf(id), to = at + by;
        if (at < 0 || to < 0 || to >= now.size()) return;
        now.remove(at);
        now.add(to, id);
        setChartGenres(now);
    }

    public static void toggleChartGenre(String id) {
        java.util.List<String> now = chartGenres();
        if (!now.remove(id)) now.add(id);
        setChartGenres(now);
    }

    public static boolean chartLastfm() {
        return prefs.getBoolean("chartLastfm", false);
    }

    public static void setChartLastfm(boolean on) {
        prefs.edit().putBoolean("chartLastfm", on).apply();
    }

    /** The Last.fm key in use for the charts: only when you picked Last.fm. */
    public static String activeLastfmKey() {
        return chartLastfm() ? lastfmKey() : "";
    }

    /** Result callback, always delivered on the main thread. */
    public interface Done<T> {
        void done(T value, Exception error);
    }

    public interface Job<T> {
        T run() throws Exception;
    }

    public static <T> void async(final Job<T> job, final Done<T> done) {
        POOL.execute(new Runnable() {
            @Override
            public void run() {
                T v = null;
                Exception err = null;
                try {
                    v = job.run();
                } catch (Exception e) {
                    err = e;
                }
                final T fv = v;
                final Exception fe = err;
                MAIN.post(new Runnable() {
                    @Override
                    public void run() {
                        done.done(fv, fe);
                    }
                });
            }
        });
    }
}
