package com.codio.tv.music;

import android.util.Xml;

import org.json.JSONArray;
import org.json.JSONObject;
import org.xmlpull.v1.XmlPullParser;

import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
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
    static String ITUNES = "https://itunes.apple.com";
    static String CHARTS = "https://rss.applemarketingtools.com";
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

    // ---- finding shows

    private static String enc(String s) {
        try {
            return URLEncoder.encode(s, "UTF-8");
        } catch (Exception e) {
            return s;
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

    private static String art(JSONObject r) {
        String a = Model.str(r, "artworkUrl600");
        if (a == null) a = Model.str(r, "artworkUrl100");
        return a;
    }

    private static Show fromApple(JSONObject r) {
        String feed = Model.str(r, "feedUrl");
        if (feed == null || r.optLong("collectionId", 0) == 0) return null;
        Show s = new Show();
        s.id = String.valueOf(r.optLong("collectionId"));
        s.title = r.optString("collectionName", r.optString("trackName", ""));
        s.author = r.optString("artistName", "");
        s.artworkURL = art(r);
        s.feedURL = feed;
        return s;
    }

    /** Shows matching the words (Apple's podcast directory). */
    public static List<Show> search(String q) throws IOException {
        String url = ITUNES + "/search?media=podcast&entity=podcast&limit=40&country=" + Discovery.country() + "&term=" + enc(q.trim());
        JSONArray a = cachedJson(url, DAY).optJSONArray("results");
        List<Show> out = new ArrayList<Show>();
        for (int i = 0; a != null && i < a.length(); i++) {
            Show s = fromApple(a.optJSONObject(i));
            if (s != null) out.add(s);
        }
        return out;
    }

    /** Looks shows up by Apple id, in one call. */
    static List<Show> lookup(List<String> ids) throws IOException {
        List<Show> out = new ArrayList<Show>();
        if (ids.isEmpty()) return out;
        StringBuilder b = new StringBuilder();
        for (String id : ids) b.append(b.length() > 0 ? "," : "").append(id);
        JSONArray a = cachedJson(ITUNES + "/lookup?entity=podcast&country=" + Discovery.country() + "&id=" + b, 7 * DAY).optJSONArray("results");
        Map<String, Show> byId = new HashMap<String, Show>();
        for (int i = 0; a != null && i < a.length(); i++) {
            Show s = fromApple(a.optJSONObject(i));
            if (s != null) byId.put(s.id, s);
        }
        for (String id : ids) if (byId.containsKey(id)) out.add(byId.get(id));
        return out;
    }

    /** Apple's top podcasts for this country (falls back to the US chart). */
    public static List<Show> top() throws IOException {
        IOException last = null;
        for (String cc : new String[]{Discovery.country(), "us"}) {
            List<String> ids = new ArrayList<String>();
            try {
                JSONObject feed = cachedJson(CHARTS + "/api/v2/" + cc + "/podcasts/top/50/podcasts.json", 6 * HOUR).optJSONObject("feed");
                JSONArray r = feed == null ? null : feed.optJSONArray("results");
                for (int i = 0; r != null && i < r.length(); i++) {
                    String id = Model.str(r.optJSONObject(i), "id");
                    if (id != null && id.matches("\\d+")) ids.add(id);
                }
            } catch (IOException e) {
                last = e;
            }
            if (ids.isEmpty()) {
                // the older iTunes chart, in case the newer one is down
                try {
                    JSONObject feed = cachedJson(ITUNES + "/" + cc + "/rss/toppodcasts/limit=50/json", 6 * HOUR).optJSONObject("feed");
                    JSONArray e = feed == null ? null : feed.optJSONArray("entry");
                    for (int i = 0; e != null && i < e.length(); i++) {
                        JSONObject id = e.optJSONObject(i).optJSONObject("id");
                        JSONObject at = id == null ? null : id.optJSONObject("attributes");
                        String v = at == null ? null : Model.str(at, "im:id");
                        if (v != null && v.matches("\\d+")) ids.add(v);
                    }
                } catch (IOException e2) {
                    last = e2;
                }
            }
            if (!ids.isEmpty()) return lookup(ids);
            if (cc.equals("us")) break;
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

    /** Reads a show's RSS feed (stops after MAX_EPISODES episodes). */
    static Feed read(Show show) throws IOException {
        HttpURLConnection[] holder = new HttpURLConnection[1];
        InputStream in = open(show.feedURL, holder);
        try {
            XmlPullParser p = Xml.newPullParser();
            p.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, false);
            p.setInput(in, null);
            return parse(p, show);
        } catch (IOException e) {
            throw e;
        } catch (Exception e) {
            throw new IOException("The show's feed couldn't be read");
        } finally {
            try {
                in.close();
            } catch (Exception ignored) {
            }
            if (holder[0] != null) holder[0].disconnect();
        }
    }

    static Feed parse(XmlPullParser p, Show given) throws Exception {
        Feed f = new Feed();
        Show s = new Show();
        s.id = given.id;
        s.feedURL = given.feedURL;
        s.title = given.title;
        s.author = given.author;
        s.artworkURL = given.artworkURL;
        f.show = s;
        String chTitle = null, chAuthor = null, chImage = null, chDesc = null;
        boolean inItem = false, inImage = false;
        String title = null, guid = null, date = null, audio = null, dur = null, image = null, desc = null, summary = null;
        int depthOfItem = -1;
        for (int ev = p.getEventType(); ev != XmlPullParser.END_DOCUMENT; ev = p.next()) {
            if (ev == XmlPullParser.START_TAG) {
                String n = p.getName();
                if (n == null) continue;
                n = n.toLowerCase(Locale.ROOT);
                if (n.equals("item") || n.equals("entry")) {
                    inItem = true;
                    depthOfItem = p.getDepth();
                    title = guid = date = audio = dur = image = desc = summary = null;
                } else if (inItem) {
                    if (n.equals("title") && title == null) title = text(p);
                    else if (n.equals("guid") || (n.equals("id") && guid == null)) guid = text(p);
                    else if (n.equals("pubdate") || (n.equals("published") && date == null)) date = text(p);
                    else if (n.equals("enclosure")) {
                        String u = p.getAttributeValue(null, "url");
                        String type = p.getAttributeValue(null, "type");
                        if (u != null && audio == null && (type == null || type.startsWith("audio") || type.startsWith("video"))) audio = u.trim();
                    } else if (n.equals("link") && "enclosure".equals(p.getAttributeValue(null, "rel")) && audio == null) {
                        audio = p.getAttributeValue(null, "href");
                    } else if (n.equals("itunes:duration")) dur = text(p);
                    else if (n.equals("itunes:image")) image = p.getAttributeValue(null, "href");
                    else if (n.equals("description") || n.equals("content:encoded")) {
                        String t = text(p);
                        if (t != null && (desc == null || t.length() > desc.length())) desc = t;
                    } else if (n.equals("itunes:summary")) summary = text(p);
                } else {
                    if (n.equals("image")) inImage = true;
                    if (n.equals("title") && chTitle == null && !inImage) chTitle = text(p);
                    else if (n.equals("url") && inImage && chImage == null) chImage = text(p);
                    else if (n.equals("itunes:image") && p.getAttributeValue(null, "href") != null) chImage = p.getAttributeValue(null, "href");
                    else if (n.equals("itunes:author") && chAuthor == null) chAuthor = text(p);
                    else if ((n.equals("description") || n.equals("itunes:summary")) && chDesc == null) chDesc = text(p);
                }
            } else if (ev == XmlPullParser.END_TAG) {
                String n = p.getName() == null ? "" : p.getName().toLowerCase(Locale.ROOT);
                if (n.equals("image")) inImage = false;
                if (inItem && (n.equals("item") || n.equals("entry")) && p.getDepth() == depthOfItem) {
                    inItem = false;
                    if (audio != null && audio.startsWith("http")) {
                        Model.Track t = new Model.Track();
                        t.id = PREFIX + hash(guid != null && guid.trim().length() > 0 ? guid.trim() : audio);
                        t.title = clean(title != null ? title : "Episode");
                        t.streamURL = audio;
                        t.artworkURL = image != null ? image.trim() : null;
                        t.durationMs = seconds(dur) * 1000L;
                        long when = when(date);
                        DATES.put(t.id, when);
                        String note = plain(desc != null ? desc : summary);
                        if (note != null) NOTES.put(t.id, note);
                        f.episodes.add(t);
                        if (f.episodes.size() >= MAX_EPISODES) break;
                    }
                }
            }
        }
        if (chTitle != null && chTitle.trim().length() > 0) s.title = clean(chTitle);
        if (chAuthor != null && chAuthor.trim().length() > 0) s.author = clean(chAuthor);
        if (s.artworkURL == null && chImage != null) s.artworkURL = chImage.trim();
        s.description = plain(chDesc);
        for (Model.Track t : f.episodes) {
            t.artist = s.title;
            t.album = label(DATES.get(t.id), t.durationMs);
            if (t.artworkURL == null) t.artworkURL = s.artworkURL;
            SHOWS.put(t.id, s);
        }
        // newest first, whatever order the feed uses
        final Map<String, Long> d = DATES;
        Collections.sort(f.episodes, new Comparator<Model.Track>() {
            @Override
            public int compare(Model.Track a, Model.Track b) {
                long x = d.containsKey(a.id) ? d.get(a.id) : 0, y = d.containsKey(b.id) ? d.get(b.id) : 0;
                return x == y ? 0 : x > y ? -1 : 1;
            }
        });
        return f;
    }

    private static String text(XmlPullParser p) throws Exception {
        StringBuilder b = new StringBuilder();
        int depth = p.getDepth();
        for (int ev = p.next(); !(ev == XmlPullParser.END_TAG && p.getDepth() == depth); ev = p.next()) {
            if (ev == XmlPullParser.END_DOCUMENT) break;
            if (ev == XmlPullParser.TEXT || ev == XmlPullParser.CDSECT || ev == XmlPullParser.ENTITY_REF) {
                String t = p.getText();
                if (t != null) b.append(t);
            }
        }
        return b.toString();
    }

    static String clean(String s) {
        return s == null ? "" : s.replaceAll("\\s+", " ").trim();
    }

    /** Show notes as plain text (no HTML), at most 1500 characters. */
    static String plain(String html) {
        if (html == null) return null;
        String t = html.replaceAll("(?i)<br\\s*/?>|</p>|</li>", "\n").replaceAll("<[^>]*>", "");
        t = t.replace("&nbsp;", " ").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&#8217;", "’");
        t = t.replaceAll("[ \\t\\x0B\\f\\r]+", " ").replaceAll("\\n\\s*\\n+", "\n\n").trim();
        if (t.length() == 0) return null;
        return t.length() > 1500 ? t.substring(0, 1500).trim() + "…" : t;
    }

    /** "1:02:03", "62:03", "3723" or "3723.5" as seconds. */
    static long seconds(String s) {
        if (s == null) return 0;
        s = s.trim();
        try {
            if (s.contains(":")) {
                long total = 0;
                for (String part : s.split(":")) total = total * 60 + (long) Double.parseDouble(part.trim());
                return total;
            }
            return (long) Double.parseDouble(s);
        } catch (Exception e) {
            return 0;
        }
    }

    private static final String[] DATE_FORMATS = {
        "EEE, dd MMM yyyy HH:mm:ss Z", "EEE, dd MMM yyyy HH:mm:ss zzz", "EEE, dd MMM yyyy HH:mm Z", "dd MMM yyyy HH:mm:ss Z",
        "EEE, dd MMM yyyy", "yyyy-MM-dd'T'HH:mm:ssXXX", "yyyy-MM-dd'T'HH:mm:ss'Z'",
    };

    static long when(String s) {
        if (s == null) return 0;
        s = s.trim().replaceAll("\\s+", " ");
        for (String f : DATE_FORMATS) {
            try {
                SimpleDateFormat fmt = new SimpleDateFormat(f, Locale.US);
                if (f.endsWith("'Z'")) fmt.setTimeZone(java.util.TimeZone.getTimeZone("UTC"));
                Date d = fmt.parse(s);
                if (d != null) return d.getTime();
            } catch (Exception ignored) {
            }
        }
        return 0;
    }

    /** "Nov 28 · 42 min" (the year too when it isn't this year). */
    public static String label(Long date, long durationMs) {
        StringBuilder b = new StringBuilder();
        if (date != null && date > 0) {
            Date d = new Date(date);
            boolean thisYear = new SimpleDateFormat("yyyy", Locale.US).format(d).equals(new SimpleDateFormat("yyyy", Locale.US).format(new Date()));
            b.append(new SimpleDateFormat(thisYear ? "MMM d" : "MMM d, yyyy", Locale.US).format(d));
        }
        long min = Math.round(durationMs / 60000.0);
        if (min > 0) {
            if (b.length() > 0) b.append(" · ");
            b.append(min >= 60 ? (min / 60) + " hr " + (min % 60 > 0 ? (min % 60) + " min" : "") : min + " min");
        }
        return b.toString().trim();
    }

    /** FNV-1a 64-bit, as hex: the same episode id on every Codio app. */
    public static String hash(String s) {
        long h = 0xcbf29ce484222325L;
        for (byte b : s.getBytes(StandardCharsets.UTF_8)) {
            h ^= (b & 0xff);
            h *= 0x100000001b3L;
        }
        return Long.toHexString(h);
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
            long since = System.currentTimeMillis() - 60 * DAY;
            for (Future<Feed> j : jobs) {
                try {
                    Feed f = j.get(40, TimeUnit.SECONDS);
                    int n = 0;
                    for (Model.Track t : f.episodes) {
                        if (n >= 3 || date(t) < since) break;
                        out.add(t);
                        n++;
                    }
                } catch (Exception ignored) {
                    // one show that doesn't answer doesn't stop the others
                }
            }
        } finally {
            pool.shutdownNow();
        }
        final Map<String, Long> d = DATES;
        Collections.sort(out, new Comparator<Model.Track>() {
            @Override
            public int compare(Model.Track a, Model.Track b) {
                long x = d.containsKey(a.id) ? d.get(a.id) : 0, y = d.containsKey(b.id) ? d.get(b.id) : 0;
                return x == y ? 0 : x > y ? -1 : 1;
            }
        });
        return out.size() > 40 ? new ArrayList<Model.Track>(out.subList(0, 40)) : out;
    }

    // ---- progress: where you are in each episode, and which you finished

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
            List<String> keys = new ArrayList<String>();
            for (Iterator<String> it = all.keys(); it.hasNext(); ) keys.add(it.next());
            final JSONObject a = all;
            Collections.sort(keys, new Comparator<String>() {
                @Override
                public int compare(String x, String y) {
                    long p = a.optJSONObject(x) == null ? 0 : a.optJSONObject(x).optLong("at"), q = a.optJSONObject(y) == null ? 0 : a.optJSONObject(y).optLong("at");
                    return p == q ? 0 : p < q ? -1 : 1;
                }
            });
            for (int i = 0; i < keys.size() - 500; i++) all.remove(keys.get(i));
        }
        MusicNet.prefs().edit().putString(PROGRESS, all.toString()).apply();
    }

    /** Seconds heard so far (0 when new or finished). */
    public static double position(Model.Track t) {
        JSONObject e = t == null ? null : progressAll().optJSONObject(t.id);
        return e == null || e.optBoolean("done") ? 0 : e.optDouble("p", 0);
    }

    /** 0..1 of the episode heard, or -1 when never started. */
    public static double fraction(Model.Track t) {
        JSONObject e = t == null ? null : progressAll().optJSONObject(t.id);
        if (e == null) return -1;
        if (e.optBoolean("done")) return 1;
        double d = e.optDouble("d", 0);
        if (d <= 0 && t.durationMs > 0) d = t.durationMs / 1000.0;
        return d > 0 ? Math.min(1, e.optDouble("p", 0) / d) : 0;
    }

    public static boolean isPlayed(Model.Track t) {
        JSONObject e = t == null ? null : progressAll().optJSONObject(t.id);
        return e != null && e.optBoolean("done");
    }

    /** Where to start: the saved place, unless it is at the very start or the end. */
    public static double resumeAt(Model.Track t) {
        double p = position(t);
        double d = t.durationMs / 1000.0;
        return p > 15 && (d <= 0 || p < d - 20) ? Math.max(0, p - 3) : 0;
    }

    private static long lastSave;

    /** Called while playing; written every 10 seconds (or now). Near the end counts as finished. */
    public static void heard(Model.Track t, double pos, double dur, boolean now) {
        if (!is(t) || pos < 1) return;
        long ms = System.currentTimeMillis();
        if (!now && ms - lastSave < 10000) return;
        lastSave = ms;
        JSONObject all = progressAll();
        JSONObject e = all.optJSONObject(t.id);
        boolean wasDone = e != null && e.optBoolean("done");
        try {
            e = new JSONObject();
            e.put("p", pos).put("d", dur).put("at", ms).put("t", t.toJson());
            boolean done = dur > 60 && pos >= dur - Math.min(45, dur * 0.05);
            e.put("done", done || (wasDone && pos < 15));
            all.put(t.id, e);
        } catch (Exception ignored) {
        }
        saveAll(all);
        if (now) changed();
    }

    public static void setPlayed(Model.Track t, boolean played) {
        if (!is(t)) return;
        JSONObject all = progressAll();
        try {
            JSONObject e = new JSONObject();
            e.put("p", 0).put("d", t.durationMs / 1000.0).put("at", System.currentTimeMillis()).put("t", t.toJson()).put("done", played);
            all.put(t.id, e);
        } catch (Exception ignored) {
        }
        saveAll(all);
        changed();
    }

    /** Episodes you started and haven't finished, the latest first. */
    public static List<Model.Track> inProgress() {
        JSONObject all = progressAll();
        List<JSONObject> list = new ArrayList<JSONObject>();
        for (Iterator<String> it = all.keys(); it.hasNext(); ) {
            JSONObject e = all.optJSONObject(it.next());
            if (e != null && !e.optBoolean("done") && e.optDouble("p", 0) > 15 && e.optJSONObject("t") != null) list.add(e);
        }
        Collections.sort(list, new Comparator<JSONObject>() {
            @Override
            public int compare(JSONObject a, JSONObject b) {
                long x = a.optLong("at"), y = b.optLong("at");
                return x == y ? 0 : x > y ? -1 : 1;
            }
        });
        List<Model.Track> out = new ArrayList<Model.Track>();
        for (JSONObject e : list) {
            Model.Track t = Model.Track.fromJson(e.optJSONObject("t"));
            if (t != null && out.size() < 20) out.add(t);
        }
        return out;
    }
}
