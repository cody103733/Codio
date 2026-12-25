package com.codio.tv.music;

import com.codio.tv.Log;
import com.codio.tv.SharedCore;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Music by mood ("rainy day jazz", "like Norah Jones") and the artists and albums picked from what you play and heart
 * (DESIGN.md "Music by mood"). Both are worked out on the device by the shared core (core/src/tunes.rs) from the music
 * data (ui/MovieData); without it there are no such rows and Music shows its others.
 */
public final class Picks {
    private Picks() {}

    public static final class Row {
        public String title;
        /** One of the two is null. */
        public List<Model.Artist> artists;
        public List<Model.Album> albums;

        /** Without the ones you marked Not interested. */
        public List<?> visible() {
            return artists != null ? Taste.visibleArtists(artists) : Taste.visibleAlbums(albums);
        }
    }

    public static final class Mood {
        /** Before what was found by name, else after it. */
        public boolean first;
        public List<Row> rows = new ArrayList<Row>();
    }

    private static List<Row> rows = new ArrayList<Row>();
    private static String key = "";
    private static volatile int opened;

    /** The music data has been opened: the picks are worked out (again) the next time they are asked for. */
    public static void dataOpened() {
        opened++;
    }

    private static List<Row> read(JSONArray a) {
        List<Row> out = new ArrayList<Row>();
        for (int i = 0; a != null && i < a.length(); i++) {
            JSONObject o = a.optJSONObject(i);
            JSONArray items = o == null ? null : o.optJSONArray("items");
            if (items == null) continue;
            Row r = new Row();
            r.title = o.optString("title");
            if ("albums".equals(o.optString("kind"))) r.albums = new ArrayList<Model.Album>();
            else r.artists = new ArrayList<Model.Artist>();
            for (int k = 0; k < items.length(); k++) {
                if (r.albums != null) r.albums.add(Model.Album.fromJson(items.optJSONObject(k)));
                else r.artists.add(Model.Artist.fromJson(items.optJSONObject(k)));
            }
            out.add(r);
        }
        return out;
    }

    /** The picks as last worked out. */
    public static List<Row> rows() {
        return rows;
    }

    /**
     * Works the picks out again when it's time, then runs `changed`; call from the main thread. Hearts and "Not
     * interested" count at once, plays only when there is an artist more or it's another day.
     */
    public static void load(final Runnable changed) {
        Taste.load();
        final String now = DailyMix.today() + "|" + opened + "|" + Taste.plays.size() + "|" + Taste.likedArtists.size() + "|" + Taste.likedAlbums.size()
                + "|" + Taste.likedTracks.size() + "|" + Taste.hiddenArtists.size() + "|" + Taste.hiddenAlbums.size();
        if (now.equals(key) || opened == 0) return;
        key = now;
        final String taste = Taste.saved();
        MusicNet.async(new MusicNet.Job<List<Row>>() {
            @Override
            public List<Row> run() throws Exception {
                JSONObject args = new JSONObject().put("taste", new JSONObject(taste)).put("now", System.currentTimeMillis()).put("day", DailyMix.today());
                return read(((JSONObject) SharedCore.call("musicForYou", args)).optJSONArray("rows"));
            }
        }, new MusicNet.Done<List<Row>>() {
            @Override
            public void done(List<Row> v, Exception e) {
                if (!now.equals(key)) return;
                if (e != null) Log.w("music", "picks: " + e);
                rows = v == null ? new ArrayList<Row>() : v;
                changed.run();
            }
        });
    }

    /** Artists and albums that fit the words; null when they are a name. Not on the main thread. */
    public static Mood mood(String query, JSONArray hidden) {
        try {
            Object r = SharedCore.call("musicMood", new JSONObject().put("query", query).put("day", DailyMix.today()).put("hidden", hidden));
            if (!(r instanceof JSONObject)) return null;
            Mood m = new Mood();
            m.first = ((JSONObject) r).optBoolean("first");
            m.rows = read(((JSONObject) r).optJSONArray("rows"));
            return m;
        } catch (Exception e) {
            Log.w("music", "mood: " + e);
            return null;
        }
    }

    /** What `mood` leaves out; from the main thread. */
    public static JSONArray hidden() {
        Taste.load();
        JSONArray a = new JSONArray(Taste.hiddenArtists.keySet());
        for (String id : Taste.hiddenAlbums.keySet()) a.put(id);
        return a;
    }
}
