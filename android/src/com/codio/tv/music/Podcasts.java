package com.codio.tv.music;

import com.codio.tv.Log;
import com.codio.tv.SharedCore;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

/**
 * Podcasts (in Music): shows are found with Apple's free podcast directory (iTunes Search, no key), episodes come
 * straight from each show's public RSS feed. An episode is a Model.Track whose id starts with "podcast:" and whose
 * streamURL is the episode's audio, so the music player, the mini player and phone downloads take it as it is. No addon,
 * no debrid. Followed shows and listening progress stay on this device. The same rules as the other apps (DESIGN.md
 * "Podcasts").
 */
public final class Podcasts {
    private Podcasts() {}

    public static final String PREFIX = "podcast:";
    private static final String DEFAULT_ITUNES = "https://itunes.apple.com", DEFAULT_CHARTS = "https://rss.applemarketingtools.com";
    /** The directory's hosts (tests point them elsewhere). */
    static String ITUNES = DEFAULT_ITUNES;
    static String CHARTS = DEFAULT_CHARTS;
    private static final String FOLLOWS = "podcast_follows", PROGRESS = "podcast_progress";
    private static final long HOUR = 3600 * 1000L, DAY = 24 * HOUR;
    /** The newest this many episodes of a show are read from its feed. */
    static final int MAX_EPISODES = 300;

    /** Run when follows or progress change (on the main thread). */
    public static final Set<Runnable> listeners = new HashSet<Runnable>();

    private static void changed() {
        MusicNet.MAIN.post(new Runnable() {
            @Override
            public void run() {
                for (Runnable r : new ArrayList<Runnable>(listeners)) r.run();
            }
        });
    }

    public static final class Show {
        /** Apple's id for the show, or "feed:" + a hash of the feed link. */
        public String id;
        public String title = "", author = "", artworkURL, feedURL, description;

        public JSONObject toJson() {
            JSONObject o = new JSONObject();
            try {
                o.put("id", id).put("title", title).put("author", author);
                if (artworkURL != null) o.put("artworkURL", artworkURL);
                if (feedURL != null) o.put("feedURL", feedURL);
                if (description != null) o.put("description", description);
            } catch (Exception ignored) {
            }
            return o;
        }

        public static Show fromJson(JSONObject o) {
            if (o == null || Model.str(o, "id") == null) return null;
            Show s = new Show();
            s.id = o.optString("id");
            s.title = o.optString("title", "");
            s.author = o.optString("author", "");
            s.artworkURL = Model.str(o, "artworkURL");
            s.feedURL = Model.str(o, "feedURL");
            s.description = Model.str(o, "description");
            if (s.description == null) s.description = Model.str(o, "about");
            return s;
        }
    }

    public static final class Feed {
        public Show show;
        public List<Model.Track> episodes = new ArrayList<Model.Track>();
    }

    // What is known about episodes seen this run: when they came out, their notes, their show.
    private static final Map<String, Long> DATES = new HashMap<String, Long>();
    private static final Map<String, String> NOTES = new HashMap<String, String>();
    private static final Map<String, Show> SHOWS = new HashMap<String, Show>();

    public static boolean is(Model.Track t) {
        return t != null && t.id != null && t.id.startsWith(PREFIX);
    }

    /** When the episode came out (ms), or 0. */
    public static long date(Model.Track t) {
        Long d = t == null ? null : DATES.get(t.id);
        return d == null ? 0 : d;
    }

    /** The episode's notes, as plain text, or null. */
    public static String notes(Model.Track t) {
        return t == null ? null : NOTES.get(t.id);
    }

    /** The show an episode belongs to, when it was read this run. */
    public static Show showOf(Model.Track t) {
        return t == null ? null : SHOWS.get(t.id);
    }

    // ---- finding shows (the links and the reading of Apple's answers are in the shared core: core/src/podcast.rs)

    /** Calls one of the core's podcast functions. */
    private static Object core(String fn, JSONObject args) throws IOException {
        try {
            return SharedCore.call(fn, args);
        } catch (Exception e) {
            throw new IOException(e.getMessage() == null ? "Codio core failed" : e.getMessage());
        }
    }

    private static JSONObject cachedJson(String url, long ttl) throws IOException {
        byte[] c = MusicNet.readCache(url, ttl);
        if (c != null) {
            try {
                return new JSONObject(new String(c, StandardCharsets.UTF_8));
            } catch (Exception ignored) {
            }
        }
        MusicNet.Reply r = MusicNet.get(url, 15000);
        if (r.status != 200) throw new IOException("The podcast directory answered " + r.status);
        JSONObject o = r.object();
        if (o == null) throw new IOException("The podcast directory sent nothing");
        MusicNet.writeCache(url, r.body);
        return o;
    }

    private static String url(JSONObject args) throws IOException {
        try {
            if (!ITUNES.equals(DEFAULT_ITUNES)) args.put("itunes", ITUNES);
            if (!CHARTS.equals(DEFAULT_CHARTS)) args.put("charts", CHARTS);
            args.put("country", Discovery.country());
        } catch (Exception ignored) {
        }
        Object u = core("podcastUrls", args);
        if (u instanceof String) return (String) u;
        throw new IOException("No link for the podcast directory");
    }

    private static List<Show> showsOf(Object list) {
        List<Show> out = new ArrayList<Show>();
        if (!(list instanceof JSONArray)) return out;
        JSONArray a = (JSONArray) list;
        for (int i = 0; i < a.length(); i++) {
            Show s = Show.fromJson(a.optJSONObject(i));
            if (s != null) out.add(s);
        }
        return out;
    }

    /** Shows matching the words (Apple's podcast directory). */
    public static List<Show> search(String q) throws IOException {
        try {
            String u = url(new JSONObject().put("kind", "search").put("q", q));
            return showsOf(core("podcastShows", new JSONObject().put("answer", cachedJson(u, DAY))));
        } catch (org.json.JSONException e) {
            throw new IOException(e.getMessage());
        }
    }

    /** Looks shows up by Apple id, in one call, in the order asked. */
    static List<Show> lookup(List<String> ids) throws IOException {
        if (ids.isEmpty()) return new ArrayList<Show>();
        try {
            JSONArray list = new JSONArray(ids);
            JSONObject answer = cachedJson(url(new JSONObject().put("kind", "lookup").put("ids", list)), 7 * DAY);
            return showsOf(core("podcastShows", new JSONObject().put("answer", answer).put("ids", list)));
        } catch (org.json.JSONException e) {
            throw new IOException(e.getMessage());
        }
    }

    /** Apple's top podcasts for this country (falls back to the older chart, then the US). */
    public static List<Show> top() throws IOException {
        IOException last = null;
        JSONArray charts;
        try {
            Object c = core("podcastUrls", new JSONObject().put("kind", "top").put("country", Discovery.country())
                    .put("itunes", ITUNES).put("charts", CHARTS));
            charts = c instanceof JSONArray ? (JSONArray) c : new JSONArray();
        } catch (org.json.JSONException e) {
            throw new IOException(e.getMessage());
        }
        for (int i = 0; i < charts.length(); i++) {
            JSONObject chart = charts.optJSONObject(i);
            if (chart == null) continue;
            try {
                Object ids = core("podcastChartIds", new JSONObject().put("answer", cachedJson(chart.optString("url"), 6 * HOUR)));
                List<String> list = new ArrayList<String>();
                for (int k = 0; ids instanceof JSONArray && k < ((JSONArray) ids).length(); k++) list.add(((JSONArray) ids).optString(k));
                if (list.isEmpty()) continue;
                List<Show> found = lookup(list);
                if (!found.isEmpty()) return found;
            } catch (IOException e) {
                last = e;
            } catch (org.json.JSONException e) {
                last = new IOException(e.getMessage());
            }
        }
        if (last != null) throw last;
        return new ArrayList<Show>();
    }

    // ---- feeds

    private static final Map<String, Feed> FEEDS = new HashMap<String, Feed>();
    private static final Map<String, Long> FEED_AT = new HashMap<String, Long>();

    /** A show's feed: kept an hour (fresh = read it again now). Without a connection the last copy is used. */
    public static Feed feed(Show show, boolean fresh) throws IOException {
        if (show.feedURL == null) {
            List<Show> found = lookup(java.util.Collections.singletonList(show.id));
            if (found.isEmpty()) throw new IOException("This show has no feed");
            show.feedURL = found.get(0).feedURL;
        }
        String key = "podcast-feed:" + show.feedURL;
        synchronized (FEEDS) {
            Long at = FEED_AT.get(key);
            if (!fresh && at != null && System.currentTimeMillis() - at < HOUR) return FEEDS.get(key);
        }
        if (!fresh) {
            Feed saved = savedFeed(key, show, HOUR);
            if (saved != null) return remember(key, saved);
        }
        try {
            Feed f = read(show);
            MusicNet.writeCache(key, feedJson(f).toString().getBytes(StandardCharsets.UTF_8));
            return remember(key, f);
        } catch (IOException e) {
            Feed saved = savedFeed(key, show, Long.MAX_VALUE);
            if (saved != null) return remember(key, saved);
            throw e;
        }
    }

    private static Feed remember(String key, Feed f) {
        synchronized (FEEDS) {
            FEEDS.put(key, f);
            FEED_AT.put(key, System.currentTimeMillis());
        }
        for (Model.Track t : f.episodes) SHOWS.put(t.id, f.show);
        return f;
    }

    private static JSONObject feedJson(Feed f) {
        JSONObject o = new JSONObject();
        try {
            o.put("show", f.show.toJson());
            JSONArray a = new JSONArray();
            for (Model.Track t : f.episodes) {
                JSONObject e = t.toJson();
                e.put("date", date(t));
                String n = notes(t);
                if (n != null) e.put("notes", n);
                a.put(e);
            }
            o.put("episodes", a);
        } catch (Exception ignored) {
        }
        return o;
    }

    private static Feed savedFeed(String key, Show show, long ttl) {
        byte[] c = MusicNet.readCache(key, ttl);
        if (c == null) return null;
        try {
            JSONObject o = new JSONObject(new String(c, StandardCharsets.UTF_8));
            Feed f = new Feed();
            f.show = Show.fromJson(o.optJSONObject("show"));
            if (f.show == null) f.show = show;
            f.show.id = show.id;
            JSONArray a = o.optJSONArray("episodes");
            for (int i = 0; a != null && i < a.length(); i++) {
                JSONObject e = a.optJSONObject(i);
                Model.Track t = Model.Track.fromJson(e);
                if (t == null) continue;
                DATES.put(t.id, e.optLong("date", 0));
                String n = Model.str(e, "notes");
                if (n != null) NOTES.put(t.id, n);
                f.episodes.add(t);
            }
            return f;
        } catch (Exception e) {
            return null;
        }
    }

    private static InputStream open(String link, HttpURLConnection[] holder) throws IOException {
        String url = link;
        for (int hop = 0; hop < 6; hop++) {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(12000);
            c.setReadTimeout(20000);
            c.setInstanceFollowRedirects(false);
            c.setRequestProperty("User-Agent", MusicNet.USER_AGENT);
            c.setRequestProperty("Accept", "application/rss+xml, application/xml, text/xml, */*");
            int code = c.getResponseCode();
            if (code >= 300 && code < 400 && c.getHeaderField("Location") != null) {
                url = new URL(new URL(url), c.getHeaderField("Location")).toString();
                c.disconnect();
                continue;
            }
            if (code != 200) {
                c.disconnect();
                throw new IOException("The show's feed answered " + code);
            }
            holder[0] = c;
            return c.getInputStream();
        }
        throw new IOException("The show's feed moved too often");
    }

    /** At most this much of a feed is read (the newest episodes come first in nearly every feed). */
    private static final int MAX_FEED_BYTES = 16 * 1024 * 1024;

    /** Reads a show's feed (the reading itself is in the shared core: core/src/podcast.rs). */
    static Feed read(Show show) throws IOException {
        HttpURLConnection[] holder = new HttpURLConnection[1];
        InputStream in = open(show.feedURL, holder);
        byte[] body;
        try {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream(256 * 1024);
            byte[] buf = new byte[64 * 1024];
            for (int n; out.size() < MAX_FEED_BYTES && (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            body = out.toByteArray();
        } finally {
            try {
                in.close();
            } catch (Exception ignored) {
            }
            if (holder[0] != null) holder[0].disconnect();
        }
        return parse(body, show);
    }

    static Feed parse(byte[] body, Show given) throws IOException {
        Object r;
        try {
            r = core("podcastFeed", new JSONObject().put("base64", android.util.Base64.encodeToString(body, android.util.Base64.NO_WRAP))
                    .put("show", given.toJson()).put("now", System.currentTimeMillis()).put("tzOffsetMinutes", tzOffset()));
        } catch (org.json.JSONException e) {
            throw new IOException(e.getMessage());
        }
        if (!(r instanceof JSONObject)) throw new IOException("The show's feed couldn't be read");
        JSONObject o = (JSONObject) r;
        Feed f = new Feed();
        f.show = Show.fromJson(o.optJSONObject("show"));
        if (f.show == null) f.show = given;
        f.show.id = given.id;
        if (f.show.feedURL == null) f.show.feedURL = given.feedURL;
        JSONArray a = o.optJSONArray("episodes");
        for (int i = 0; a != null && i < a.length(); i++) {
            JSONObject e = a.optJSONObject(i);
            Model.Track t = Model.Track.fromJson(e);
            if (t == null) continue;
            DATES.put(t.id, e.optLong("date", 0));
            String n = Model.str(e, "notes");
            if (n != null) NOTES.put(t.id, n);
            SHOWS.put(t.id, f.show);
            f.episodes.add(t);
        }
        return f;
    }

    /** This device's time zone, as minutes east of UTC (for "Nov 28" labels). */
    private static int tzOffset() {
        return java.util.TimeZone.getDefault().getOffset(System.currentTimeMillis()) / 60000;
    }

    // ---- following

    public static List<Show> followed() {
        List<Show> out = new ArrayList<Show>();
        try {
            JSONArray a = new JSONArray(MusicNet.prefs().getString(FOLLOWS, "[]"));
            for (int i = 0; i < a.length(); i++) {
                Show s = Show.fromJson(a.optJSONObject(i));
                if (s != null) out.add(s);
            }
        } catch (Exception ignored) {
        }
        return out;
    }

    public static boolean isFollowed(Show s) {
        for (Show x : followed()) if (x.id.equals(s.id)) return true;
        return false;
    }

    public static void setFollowed(Show s, boolean on) {
        List<Show> list = followed();
        for (Iterator<Show> it = list.iterator(); it.hasNext(); ) if (it.next().id.equals(s.id)) it.remove();
        if (on) {
            Show kept = Show.fromJson(s.toJson());
            kept.description = null;
            list.add(0, kept);
        }
        JSONArray a = new JSONArray();
        for (Show x : list) a.put(x.toJson());
        MusicNet.prefs().edit().putString(FOLLOWS, a.toString()).apply();
        changed();
    }

    /** The newest episodes of the shows you follow (from the last 60 days, up to 3 a show), newest first. */
    public static List<Model.Track> newEpisodes(boolean fresh) {
        final List<Show> shows = followed();
        List<Model.Track> out = new ArrayList<Model.Track>();
        if (shows.isEmpty()) return out;
        JSONArray feeds = new JSONArray();
        Map<String, Model.Track> byId = new HashMap<String, Model.Track>();
        ExecutorService pool = Executors.newFixedThreadPool(4);
        try {
            List<Future<Feed>> jobs = new ArrayList<Future<Feed>>();
            for (final Show s : shows) {
                jobs.add(pool.submit(new Callable<Feed>() {
                    @Override
                    public Feed call() throws Exception {
                        return feed(s, false);
                    }
                }));
            }
            for (Future<Feed> j : jobs) {
                try {
                    Feed f = j.get(40, TimeUnit.SECONDS);
                    JSONArray list = new JSONArray();
                    for (Model.Track t : f.episodes) {
                        if (list.length() >= 3) break;
                        list.put(new JSONObject().put("id", t.id).put("date", date(t)));
                        byId.put(t.id, t);
                    }
                    feeds.put(list);
                } catch (Exception ignored) {
                    // one show that doesn't answer doesn't stop the others
                }
            }
        } finally {
            pool.shutdownNow();
        }
        try {
            Object picked = SharedCore.call("podcastNewEpisodes", new JSONObject().put("feeds", feeds).put("now", System.currentTimeMillis()));
            for (int i = 0; picked instanceof JSONArray && i < ((JSONArray) picked).length(); i++) {
                Model.Track t = byId.get(((JSONArray) picked).optJSONObject(i).optString("id"));
                if (t != null) out.add(t);
            }
        } catch (Exception e) {
            Log.w("Codio", "podcast new episodes: " + e.getMessage());
        }
        return out;
    }

    // ---- progress: where you are in each episode, and which you finished (rules in core/src/podcast.rs)

    private static JSONObject progressAll() {
        try {
            return new JSONObject(MusicNet.prefs().getString(PROGRESS, "{}"));
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private static void saveAll(JSONObject all) {
        if (all.length() > 500) {
            // forget the oldest
            try {
                JSONObject list = (JSONObject) SharedCore.call("podcastProgressList", new JSONObject().put("progress", all));
                JSONArray drop = list.optJSONArray("drop");
                for (int i = 0; drop != null && i < drop.length(); i++) all.remove(drop.optString(i));
            } catch (Exception e) {
                Log.w("Codio", "podcast progress: " + e.getMessage());
            }
        }
        MusicNet.prefs().edit().putString(PROGRESS, all.toString()).apply();
    }

    /** What the saved progress means for this episode: {fraction, played, resumeAt, started, line}. */
    private static JSONObject state(Model.Track t) {
        JSONObject e = t == null ? null : progressAll().optJSONObject(t.id);
        try {
            Object r = SharedCore.call("podcastProgress", new JSONObject().put("entry", e == null ? JSONObject.NULL : e)
                    .put("durationMs", t == null ? 0 : t.durationMs).put("album", t == null || t.album == null ? JSONObject.NULL : t.album));
            if (r instanceof JSONObject) return (JSONObject) r;
        } catch (Exception ex) {
            Log.w("Codio", "podcast progress: " + ex.getMessage());
        }
        return new JSONObject();
    }

    /** 0..1 of the episode heard, or -1 when never started. */
    public static double fraction(Model.Track t) {
        JSONObject s = state(t);
        return s.isNull("fraction") ? -1 : s.optDouble("fraction", -1);
    }

    public static boolean isPlayed(Model.Track t) {
        return state(t).optBoolean("played");
    }

    /** Where to start: the saved place, unless it is at the very start or the end. */
    public static double resumeAt(Model.Track t) {
        return state(t).optDouble("resumeAt", 0);
    }

    /** "Nov 28 · 42 min · 12 min left" (or "· Played"). */
    public static String line(Model.Track t) {
        return state(t).optString("line", t == null || t.album == null ? "" : t.album);
    }

    private static long lastSave;

    /** Called while playing; written every 10 seconds (or now). Near the end counts as finished. */
    public static void heard(Model.Track t, double pos, double dur, boolean now) {
        if (!is(t) || pos < 1) return;
        long ms = System.currentTimeMillis();
        if (!now && ms - lastSave < 10000) return;
        lastSave = ms;
        JSONObject all = progressAll();
        JSONObject old = all.optJSONObject(t.id);
        try {
            Object e = SharedCore.call("podcastHeard", new JSONObject().put("entry", old == null ? JSONObject.NULL : old)
                    .put("position", pos).put("duration", Double.isNaN(dur) || Double.isInfinite(dur) ? 0 : dur).put("now", ms));
            if (!(e instanceof JSONObject)) return;
            all.put(t.id, ((JSONObject) e).put("t", t.toJson()));
        } catch (Exception ex) {
            Log.w("Codio", "podcast progress: " + ex.getMessage());
            return;
        }
        saveAll(all);
        if (now) changed();
    }

    public static void setPlayed(Model.Track t, boolean played) {
        if (!is(t)) return;
        JSONObject all = progressAll();
        try {
            Object e = SharedCore.call("podcastSetPlayed", new JSONObject().put("played", played).put("durationMs", t.durationMs).put("now", System.currentTimeMillis()));
            if (!(e instanceof JSONObject)) return;
            all.put(t.id, ((JSONObject) e).put("t", t.toJson()));
        } catch (Exception ex) {
            Log.w("Codio", "podcast progress: " + ex.getMessage());
            return;
        }
        saveAll(all);
        changed();
    }

    /** Episodes you started and haven't finished, the latest first. */
    public static List<Model.Track> inProgress() {
        JSONObject all = progressAll();
        List<Model.Track> out = new ArrayList<Model.Track>();
        try {
            JSONObject list = (JSONObject) SharedCore.call("podcastProgressList", new JSONObject().put("progress", all));
            JSONArray ids = list.optJSONArray("inProgress");
            for (int i = 0; ids != null && i < ids.length(); i++) {
                JSONObject e = all.optJSONObject(ids.optString(i));
                Model.Track t = e == null ? null : Model.Track.fromJson(e.optJSONObject("t"));
                if (t != null) out.add(t);
            }
        } catch (Exception ex) {
            Log.w("Codio", "podcast progress: " + ex.getMessage());
        }
        return out;
    }
}
