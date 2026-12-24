package com.codio.tv.music;

import com.codio.tv.music.Model.Addon;
import com.codio.tv.music.Model.Album;
import com.codio.tv.music.Model.Artist;
import com.codio.tv.music.Model.Results;
import com.codio.tv.music.Model.Track;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * Music addons: plain HTTP servers that follow Eclipse Music's addon protocol (https://eclipsemusic.app/docs), as in
 * windows/src/routes/Codio/music/addons.ts. The list lives on this device (pref codioMusicAddons), and goes locked to your other devices with the sync passcode (ui/Vault). Addon links, which
 * can hold a personal token, go to nobody but the addon itself.
 */
public final class Addons {
    private Addons() {}

    private static final String KEY = "codioMusicAddons";

    public interface Changed {
        void changed();
    }

    private static final List<Changed> LISTENERS = new CopyOnWriteArrayList<>();

    public static void listen(Changed c) {
        if (!LISTENERS.contains(c)) LISTENERS.add(c);
    }

    public static void unlisten(Changed c) {
        LISTENERS.remove(c);
    }

    public static List<Addon> load() {
        List<Addon> out = new ArrayList<>();
        try {
            JSONArray a = new JSONArray(MusicNet.prefs().getString(KEY, "[]"));
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o == null || Model.str(o, "url") == null || o.optJSONObject("manifest") == null) continue;
                Addon ad = new Addon();
                ad.url = o.getString("url");
                ad.manifest = o.getJSONObject("manifest");
                out.add(ad);
            }
        } catch (Exception ignored) {
        }
        return out;
    }

    public static void save(List<Addon> list) {
        JSONArray a = new JSONArray();
        try {
            for (Addon ad : list) a.put(new JSONObject().put("url", ad.url).put("manifest", ad.manifest));
        } catch (Exception ignored) {
        }
        MusicNet.prefs().edit().putString(KEY, a.toString()).apply();
        for (Changed c : LISTENERS) c.changed();
    }

    /** What was typed or pasted, as the addon's base link (no manifest.json). */
    public static String baseLink(String text) {
        try {
            return (String) com.codio.tv.SharedCore.call("musicAddonLink", new JSONObject().put("text", text));
        } catch (Exception e) {
            return text.trim();
        }
    }

    // The protocol itself (which link to call, what the answer means) is the shared core's (core/src/musicweb.rs, the
    // "addon..." lookups); this side sends the call and passes on notices.

    static JSONObject json(Addon addon) {
        try {
            return new JSONObject().put("url", addon.url).put("manifest", addon.manifest);
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    /** A call to an addon: {status, json, retryAfter}; status 0 when it couldn't be reached. */
    private static Object[] call(Addon addon, JSONObject args) throws Exception {
        if (addon != null) args.put("addon", json(addon));
        JSONObject r = MusicNet.request(args);
        MusicNet.Reply rep;
        try {
            rep = MusicNet.get(r.getString("url"), 12000);
        } catch (java.io.IOException e) {
            return new Object[] {0, null, -1};
        }
        Object j = rep.json();
        if (addon != null) notice(addon, j);
        return new Object[] {rep.status, j, rep.retryAfter};
    }

    /** One call and what its answer means; throws when the addon couldn't be reached. */
    private static Object ask(Addon addon, JSONObject args) throws Exception {
        Object[] a = call(addon, args);
        if ((Integer) a[0] == 0) throw new java.io.IOException("Couldn't reach " + (addon == null ? "the addon" : addon.name()));
        return MusicNet.parse(args, (Integer) a[0], a[1], (Integer) a[2]);
    }

    public static Addon fetchManifest(String text) throws Exception {
        JSONObject args = MusicNet.args("addonManifest", "link", text);
        Object[] a;
        try {
            a = call(null, args);
        } catch (Exception e) {
            throw new Exception("Couldn't reach that link");
        }
        if ((Integer) a[0] == 0) throw new Exception("Couldn't reach that link");
        JSONObject m;
        try {
            m = (JSONObject) MusicNet.parse(args, (Integer) a[0], a[1], -1);
        } catch (IllegalArgumentException e) {
            // the core's words, after "Codio core: "
            String msg = String.valueOf(e.getMessage()).replaceFirst("^Codio core: ", "");
            throw new Exception(msg);
        }
        Addon ad = new Addon();
        ad.url = m.getString("url");
        ad.manifest = m.getJSONObject("manifest");
        return ad;
    }

    // Notices an addon sends along (shown as a short message).
    public interface Notice {
        void notice(String message, String level);
    }

    private static final List<Notice> NOTICES = new CopyOnWriteArrayList<>();

    public static void onNotice(Notice n) {
        NOTICES.add(n);
    }

    private static void notice(Addon addon, Object json) {
        if (!(json instanceof JSONObject) || ((JSONObject) json).optJSONObject("notice") == null || NOTICES.isEmpty()) return;
        try {
            Object n = com.codio.tv.SharedCore.call("musicAddonNotice", new JSONObject().put("addon", json(addon)).put("json", json));
            if (!(n instanceof JSONObject)) return;
            for (Notice l : NOTICES) l.notice(((JSONObject) n).optString("text"), ((JSONObject) n).optString("level", "info"));
        } catch (Exception ignored) {
        }
    }

    public static Results search(Addon addon, String q) throws Exception {
        JSONObject j = MusicNet.obj(ask(addon, MusicNet.args("addonSearch", "q", q)));
        Results out = new Results();
        out.tracks = MusicNet.tracks(j.opt("tracks"));
        out.albums = MusicNet.albums(j.opt("albums"));
        out.artists = MusicNet.artists(j.opt("artists"));
        return out;
    }

    public static final class Stream {
        public final String url, quality, format;

        Stream(String url, String quality, String format) {
            this.url = url;
            this.quality = quality;
            this.format = format;
        }
    }

    /** How a caller follows a "still preparing" wait (e.g. TorBox is caching the song). */
    public interface Waiting {
        /** True once the caller has moved on (the song was skipped): the wait stops. */
        boolean cancelled();

        /** The text to show while waiting, or null when the wait is over. Called on the background thread. */
        void preparing(String text);
    }

    public static Stream streamFor(Addon addon, String id) throws Exception {
        return streamFor(addon, id, null);
    }

    /** The audio link for an addon's own track id. While the addon says it is still preparing the song (TorBox downloading
     *  it), wait as long as the core says and ask again (the core gives up after 3 minutes). A real "no source" returns null at once. */
    public static Stream streamFor(Addon addon, String id, Waiting waiting) throws Exception {
        long started = System.currentTimeMillis();
        boolean waited = false;
        int misses = 0;
        try {
            while (true) {
                JSONObject args = MusicNet.args("addonStream", "id", id);
                Object[] a = call(addon, args);
                if (waiting != null && waiting.cancelled()) return null;
                args.put("elapsedMs", System.currentTimeMillis() - started).put("misses", misses);
                Object out = MusicNet.parse(args, (Integer) a[0], a[1], (Integer) a[2]);
                if (!(out instanceof JSONObject)) return null;
                JSONObject o = (JSONObject) out;
                if (Model.str(o, "url") != null) return new Stream(o.optString("url"), Model.str(o, "quality"), Model.str(o, "format"));
                if (!o.has("wait")) return null;
                if (o.optBoolean("lost")) misses++;
                waited = true;
                if (waiting != null) waiting.preparing(o.optString("text"));
                Thread.sleep(o.optLong("wait", 5000));
                if (waiting != null && waiting.cancelled()) return null;
            }
        } finally {
            if (waited && waiting != null && !waiting.cancelled()) waiting.preparing(null);
        }
    }

    public static String resolveIsrc(Addon addon, String isrc) throws Exception {
        Object id = ask(addon, MusicNet.args("addonResolveIsrc", "isrc", isrc));
        return id instanceof String ? (String) id : null;
    }

    public static Track resolveTrack(Addon addon, Track t) throws Exception {
        Object item = ask(addon, MusicNet.args("addonResolve", "track", t.toJson()));
        return item instanceof JSONObject ? Track.fromJson((JSONObject) item) : null;
    }

    /** A row an addon offers for the Music home (one of its catalogs). */
    public static final class CatalogRow {
        public Addon addon;
        public String id, name, type;
        public List<Object> items = new ArrayList<>();
    }

    public static List<CatalogRow> loadCatalogs(List<Addon> addons) {
        final List<CatalogRow> rows = new ArrayList<>();
        for (Addon addon : addons) {
            if (!addon.has("catalog")) continue;
            JSONArray cs = addon.manifest.optJSONArray("catalogs");
            for (int i = 0; cs != null && i < cs.length(); i++) {
                JSONObject c = cs.optJSONObject(i);
                if (c == null || Model.str(c, "id") == null) continue;
                try {
                    String type = c.optString("type", "track");
                    JSONArray items = MusicNet.arr(ask(addon, MusicNet.args("addonCatalog", "catalog", c.optString("id"), "type", type, "skip", 0)));
                    CatalogRow row = new CatalogRow();
                    row.addon = addon;
                    row.id = c.optString("id");
                    row.name = c.optString("name", row.id);
                    row.type = type;
                    for (int k = 0; k < items.length(); k++) {
                        JSONObject it = items.optJSONObject(k);
                        Object m = "album".equals(type) ? Album.fromJson(it) : "artist".equals(type) ? Artist.fromJson(it) : Track.fromJson(it);
                        if (m != null) row.items.add(m);
                    }
                    if (!row.items.isEmpty()) rows.add(row);
                } catch (Exception ignored) {
                    // a row that fails is left out
                }
            }
        }
        return rows;
    }

    public static final class AlbumDetail {
        public String title, artist, artworkURL, year;
        public List<Track> tracks = new ArrayList<>();
    }

    public static AlbumDetail albumDetail(Addon addon, String id) throws Exception {
        Object j = ask(addon, MusicNet.args("addonAlbum", "id", id));
        if (!(j instanceof JSONObject)) return null;
        JSONObject o = (JSONObject) j;
        AlbumDetail d = new AlbumDetail();
        d.title = o.optString("title", "");
        d.artist = o.optString("artist", "");
        d.artworkURL = Model.str(o, "artworkURL");
        d.year = Model.str(o, "year");
        d.tracks = MusicNet.tracks(o.opt("tracks"));
        return d;
    }

    public static final class ArtistDetail {
        public String name, artworkURL, bio;
        public List<Track> topTracks = new ArrayList<>();
        public List<Album> albums = new ArrayList<>();
    }

    public static ArtistDetail artistDetail(Addon addon, String id) throws Exception {
        Object j = ask(addon, MusicNet.args("addonArtist", "id", id));
        if (!(j instanceof JSONObject)) return null;
        JSONObject o = (JSONObject) j;
        ArtistDetail d = new ArtistDetail();
        d.name = o.optString("name", "");
        d.artworkURL = Model.str(o, "artworkURL");
        d.bio = Model.str(o, "bio");
        d.topTracks = MusicNet.tracks(o.opt("topTracks"));
        d.albums = MusicNet.albums(o.opt("albums"));
        return d;
    }

    /** The installed addon whose manifest id is id, or null. */
    public static Addon byUrl(String url) {
        if (url == null) return null;
        for (Addon a : load()) if (a.url.equals(url)) return a;
        return null;
    }
}
