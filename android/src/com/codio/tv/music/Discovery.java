package com.codio.tv.music;

import com.codio.tv.music.Model.Album;
import com.codio.tv.music.Model.Artist;
import com.codio.tv.music.Model.Track;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/**
 * What to listen to, without any account: what is popular right now, new releases, and artists like the ones you played
 * (windows/src/routes/Codio/music/discovery.ts). What to ask and what the answers mean is the shared core's
 * (core/src/musicweb.rs); MusicNet.lookup sends, spaces and caches (for hours or days). Blocking calls.
 */
public final class Discovery {
    private Discovery() {}

    static final String LB = "https://api.listenbrainz.org";

    private static final long KEEP = 30 * 60 * 1000L;

    private static Object look(JSONObject args) {
        try {
            return MusicNet.lookup(args);
        } catch (Exception e) {
            return null;
        }
    }

    // ---- the country's album chart: Apple's most played albums, matched to MusicBrainz release groups by title and
    // artist. Last.fm has no albums chart per country, so this is Apple's always.
    private static final Object ALBUM_LOCK = new Object();
    private static List<Album> albumPopular, albumRecent;
    private static long albumAt;

    private static void loadAlbums() {
        synchronized (ALBUM_LOCK) {
            if (albumPopular != null && System.currentTimeMillis() - albumAt < KEEP) return;
            List<Album> popular = new ArrayList<>(), recent = new ArrayList<>();
            try {
                JSONObject plan = MusicNet.obj(MusicNet.lookup(MusicNet.args("appleAlbums", "cc", country(), "now", System.currentTimeMillis())));
                JSONArray items = plan.optJSONArray("items"), wanted = plan.optJSONArray("wanted");
                JSONArray want = new JSONArray();
                for (int i = 0; wanted != null && i < wanted.length(); i++) want.put(items.optJSONObject(wanted.optInt(i)));
                JSONArray matches = new JSONArray();
                for (int i = 0; i < want.length(); ) {
                    JSONArray rest = new JSONArray();
                    for (int k = i; k < want.length(); k++) rest.put(want.opt(k));
                    JSONObject args = MusicNet.args("mbAlbumsByName", "wanted", rest);
                    int take = rest.length();
                    JSONArray found = new JSONArray();
                    try {
                        take = Math.max(1, MusicNet.request(args).optInt("take", take));
                        found = MusicNet.arr(MusicNet.lookup(args));
                    } catch (Exception ignored) {
                        // those stay unmatched
                    }
                    for (int k = 0; k < take; k++) matches.put(k < found.length() ? found.opt(k) : JSONObject.NULL);
                    i += take;
                }
                JSONObject both = (JSONObject) com.codio.tv.SharedCore.call("musicChartAlbums", new JSONObject().put("plan", plan).put("matches", matches));
                popular = MusicNet.albums(both.opt("popular"));
                recent = MusicNet.albums(both.opt("recent"));
            } catch (Exception ignored) {
                // the rows stay empty
            }
            albumPopular = popular;
            albumRecent = recent;
            albumAt = popular.isEmpty() ? 0 : System.currentTimeMillis();
        }
    }

    /** Albums people are playing now in your country. */
    public static List<Album> popularAlbums() {
        loadAlbums();
        return new ArrayList<>(albumPopular);
    }

    /** Popular albums out in the last 8 weeks, newest first. */
    public static List<Album> chartNewReleases() {
        loadAlbums();
        return new ArrayList<>(albumRecent);
    }

    /** Every album out in the last two weeks (ListenBrainz, worldwide): only used to find new music from artists you like. */
    public static List<Album> newReleases() {
        return MusicNet.albums(look(MusicNet.args("lbFreshReleases")));
    }

    // ---- the country's chart: Apple Music's public "most played" chart for the device's country (no account or key), or
    // Last.fm's with your key. ListenBrainz's own sitewide charts only reflect its few thousand listeners, which leans
    // heavily towards a handful of very active fans (mostly J-pop and K-pop).
    private static String chartKey = "";

    /** "lastfm" when your Last.fm key is set (its chart replaces Apple's), else "apple". */
    public static String chartSource() {
        return MusicNet.activeLastfmKey().isEmpty() ? "apple" : "lastfm";
    }

    /** Is this Last.fm key accepted? 1 yes, 0 no (Last.fm said so), -1 couldn't ask. Blocking. */
    public static int checkLastfm(String key) {
        if (key == null || !key.trim().matches("[A-Za-z0-9]{16,64}")) return 0;
        try {
            Object ok = MusicNet.lookup(MusicNet.args("lastfmCheck", "key", key.trim()));
            return Boolean.TRUE.equals(ok) ? 1 : 0;
        } catch (Exception e) {
            return -1;
        }
    }

    private static String countryName(String cc) {
        String name = new Locale("", cc.toUpperCase(Locale.ROOT)).getDisplayCountry(Locale.ENGLISH);
        return name == null || name.isEmpty() || name.equalsIgnoreCase(cc) ? "United States" : name;
    }

    private static final ExecutorService LOOKUPS = Executors.newFixedThreadPool(6);
    private static final Object CHART_LOCK = new Object();
    private static List<Track> chartSongs;
    private static JSONArray chartJson = new JSONArray();
    private static List<Artist> chartArtists;
    private static long chartAt;
    private static final java.util.Map<String, String> APPLE = new java.util.concurrent.ConcurrentHashMap<>();

    /** The song's page on Apple Music, for songs from Apple's chart (the chart is meant to send people there). */
    public static String appleMusicUrl(Track t) {
        if (t == null || t.id == null) return null;
        String url = APPLE.get(t.id);
        return url != null ? url : GENRE_APPLE.get(t.id);
    }

    // ---- genre charts: the iTunes Store's top 100 per genre (Apple's newer feed has no genres; Last.fm has no current
    // genre charts, so these are Apple's whichever chart you picked). The list of genres is the core's.
    public static final String[][] GENRES = genres();

    private static String[][] genres() {
        try {
            JSONArray all = ((JSONObject) com.codio.tv.SharedCore.call("musicGenres", null)).getJSONArray("all");
            String[][] out = new String[all.length()][];
            for (int i = 0; i < all.length(); i++) out[i] = new String[] {all.getJSONObject(i).getString("id"), all.getJSONObject(i).getString("name")};
            return out;
        } catch (Exception e) {
            return new String[][] {{"14", "Pop"}, {"18", "Hip-Hop/Rap"}, {"6", "Country"}, {"21", "Rock"}, {"15", "R&B/Soul"}};
        }
    }

    private static final java.util.Map<String, String> GENRE_APPLE = new java.util.concurrent.ConcurrentHashMap<>();
    private static final java.util.Map<String, List<Track>> GENRE_SONGS = new java.util.concurrent.ConcurrentHashMap<>();
    private static final java.util.Map<String, Long> GENRE_AT = new java.util.concurrent.ConcurrentHashMap<>();

    public static String genreName(String id) {
        for (String[] g : GENRES) if (g[0].equals(id)) return g[1];
        return "Genre";
    }

    /** "Top 100" for the main chart ("top"), else "Top Pop" and so on. */
    public static String chartTitle(String id) {
        return "top".equals(id) ? "Top 100" : "Top " + genreName(id);
    }

    /** A chart by id: "top" (the Top 100) or a genre id. */
    public static List<Track> chartSongs(String id) {
        return "top".equals(id) ? popularSongs() : genreSongs(id);
    }

    /** Chart songs as tracks; their Apple Music pages go to `apple`. */
    private static List<Track> chartTracks(JSONArray list, java.util.Map<String, String> apple) {
        List<Track> out = new ArrayList<>();
        for (int i = 0; i < list.length() && out.size() < 100; i++) {
            JSONObject o = list.optJSONObject(i);
            Track t = Track.fromJson(o);
            if (t == null) continue;
            if (Model.str(o, "appleUrl") != null) apple.put(t.id, o.optString("appleUrl"));
            out.add(t);
        }
        return out;
    }

    /** A genre's top 100 songs (blocking, kept 30 minutes in memory and 6 hours on disk). */
    public static List<Track> genreSongs(String genre) {
        synchronized (GENRE_SONGS) {
            List<Track> known = GENRE_SONGS.get(genre);
            Long at = GENRE_AT.get(genre);
            if (known != null && at != null && System.currentTimeMillis() - at < KEEP) return new ArrayList<>(known);
        }
        List<Track> songs = chartTracks(MusicNet.arr(look(MusicNet.args("genreSongs", "cc", country(), "genre", genre))), GENRE_APPLE);
        if (!songs.isEmpty()) {
            GENRE_SONGS.put(genre, songs);
            GENRE_AT.put(genre, System.currentTimeMillis());
        }
        return new ArrayList<>(songs);
    }

    /** Opens the song on Apple Music (its app, else the browser). False if nothing on the device can open it. */
    public static boolean openAppleMusic(android.content.Context c, Track t) {
        String url = appleMusicUrl(t);
        if (url == null) return false;
        try {
            android.content.Intent i = new android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(url));
            i.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
            c.startActivity(i);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    static String country() {
        String c = Locale.getDefault().getCountry();
        return c != null && c.matches("[A-Za-z]{2}") ? c.toLowerCase(Locale.ROOT) : "us";
    }

    /** A song's cover from Deezer, or null. Kept a month. */
    static String deezerCover(String artist, String title) {
        Object url = look(MusicNet.args("deezerCover", "artist", artist, "title", title));
        return url instanceof String ? (String) url : null;
    }

    /** The chart's songs as the core reads them (Apple's, or Last.fm's with your key). */
    private static JSONArray feedNow(String key) {
        String cc = country();
        Object j = look(key.isEmpty() ? MusicNet.args("appleSongs", "cc", cc) : MusicNet.args("lastfmSongs", "country", countryName(cc), "key", key));
        return MusicNet.arr(j);
    }

    /**
     * The chart's songs, straight from the chart: no matching needed (an addon finds a song by title and artist), so the
     * row shows at once. Apple gives covers; for Last.fm's chart (no real pictures) Deezer's cover is looked up.
     */
    private static void loadChart() {
        synchronized (CHART_LOCK) {
            String key = MusicNet.activeLastfmKey();
            if (!key.equals(chartKey)) {
                chartKey = key;
                chartSongs = null;
                chartArtists = null;
                APPLE.clear();
            }
            if (chartSongs != null && System.currentTimeMillis() - chartAt < KEEP) return;
            JSONArray feed = feedNow(key);
            List<Track> songs = chartTracks(feed, APPLE);
            List<Future<String>> covers = new ArrayList<>();
            for (final Track t : songs) covers.add(t.artworkURL != null ? null : LOOKUPS.submit(() -> deezerCover(t.artist, t.title)));
            for (int i = 0; i < songs.size(); i++) {
                try {
                    if (covers.get(i) != null) songs.get(i).artworkURL = covers.get(i).get();
                } catch (Exception ignored) {
                }
            }
            chartSongs = songs;
            chartJson = feed;
            chartAt = songs.isEmpty() ? 0 : System.currentTimeMillis();
        }
    }

    private static final Object ARTIST_LOCK = new Object();
    private static long artistsAt;
    private static String artistsKey = "";

    /** The chart's artists, in chart order, their MusicBrainz ids from an exact-name search in the background lane (so
     *  pages you open never wait behind it). */
    private static void loadArtists() {
        synchronized (ARTIST_LOCK) {
            String key = MusicNet.activeLastfmKey();
            if (chartArtists != null && key.equals(artistsKey) && System.currentTimeMillis() - artistsAt < KEEP) return;
            artistsKey = key;
            List<Artist> artists = new ArrayList<>();
            try {
                loadChart();
                JSONArray people = (JSONArray) com.codio.tv.SharedCore.call("musicChartPeople", new JSONObject().put("songs", chartJson));
                List<String> names = new ArrayList<>();
                for (int i = 0; i < people.length(); i++) names.add(people.getJSONObject(i).optString("name"));
                List<String> ids = MusicBrainz.artistIdsByNames(names);
                Set<String> seen = new HashSet<>();
                for (int i = 0; i < names.size(); i++) {
                    String id = ids.get(i);
                    if (id == null || !seen.add(id)) continue;
                    Artist a = new Artist();
                    a.id = id;
                    a.name = names.get(i);
                    artists.add(a);
                }
            } catch (Exception ignored) {
                // the row stays empty
            }
            chartArtists = artists;
            artistsAt = artists.isEmpty() ? 0 : System.currentTimeMillis();
        }
    }

    /** Songs people are playing now: the country's chart (Apple's, or Last.fm's when you picked it). */
    public static List<Track> popularSongs() {
        loadChart();
        return new ArrayList<>(chartSongs.subList(0, Math.min(100, chartSongs.size())));
    }

    /** Artists in the country's chart. */
    public static List<Artist> popularArtists() {
        loadArtists();
        return new ArrayList<>(chartArtists.subList(0, Math.min(20, chartArtists.size())));
    }

    /** Artists like this one (ListenBrainz Labs). Empty if the service doesn't answer. */
    public static List<Artist> similarArtists(String artistMbid) {
        if (!MusicBrainz.isMbid(artistMbid)) return new ArrayList<>();
        return MusicNet.artists(look(MusicNet.args("similarArtists", "id", artistMbid)));
    }

    /** {recording id, artist id or null} a song by name stands for (ListenBrainz Labs' name lookup; the main API's now asks for an account), or null. */
    static String[] lookupSong(String artist, String title) {
        JSONObject j = MusicNet.obj(look(MusicNet.args("songLookup", "artist", artist, "title", title)));
        String id = Model.str(j, "mbid");
        return id == null ? null : new String[] {id, Model.str(j, "artistMbid")};
    }

    /** Songs played in the same sittings as this one (ListenBrainz Labs), closest first. Empty if the service doesn't answer. */
    static List<Track> similarSongs(String mbid) {
        if (!MusicBrainz.isMbid(mbid)) return new ArrayList<>();
        return MusicNet.tracks(look(MusicNet.args("similarSongs", "mbid", mbid)));
    }

    /** More albums by an artist, most played first. */
    public static List<Album> moreFrom(String artistMbid) {
        if (!MusicBrainz.isMbid(artistMbid)) return new ArrayList<>();
        return MusicNet.albums(MusicNet.obj(look(MusicNet.args("lbTopAlbums", "id", artistMbid))).opt("albums"));
    }
}
