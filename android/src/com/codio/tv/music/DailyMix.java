package com.codio.tv.music;

import com.codio.tv.SharedCore;
import org.json.JSONArray;
import org.json.JSONObject;

import java.net.URLEncoder;
import java.text.Normalizer;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The Daily mix: 50 to 100 songs made for you, new every day and steady within the day.
 *
 * It blends your ListenBrainz Daily Jams (when signed in), a different few songs each day from the artists you play and
 * heart, songs you hearted, two or three songs each from artists like yours, and a handful from your ListenBrainz Weekly
 * Exploration. No song twice (the same title by the same artist counts as the same song), at most two per artist (three
 * when the mix would be short otherwise), nothing you marked Not interested. Songs found later in the day are added at
 * the end, so the mix you're in the middle of doesn't reshuffle.
 *
 * The rules are in Codio's shared core (core/src/dailymix.rs), the same on every app; this class fetches and keeps.
 */
public final class DailyMix {
    private DailyMix() {}

    private static final String STORE = "codioDailyMix";

    public static String today() {
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
    }

    /** What is hidden (Not interested), copied on the main thread so the mix can be built on another. */
    public static final class Hidden {
        final Set<String> tracks = new HashSet<String>(), artists = new HashSet<String>(), names = new HashSet<String>();
        /** The hidden artists' names as written (the shared core normalises them). */
        final List<String> rawNames = new ArrayList<String>();

        public static Hidden now() {
            Taste.load();
            Hidden h = new Hidden();
            h.tracks.addAll(Taste.hiddenTracks.keySet());
            h.artists.addAll(Taste.hiddenArtists.keySet());
            for (String name : Taste.hiddenArtists.values()) {
                h.names.add(norm(name));
                h.rawNames.add(name);
            }
            return h;
        }

        JSONObject toJson() {
            JSONObject o = new JSONObject();
            try {
                o.put("tracks", new JSONArray(tracks)).put("artists", new JSONArray(artists));
            } catch (Exception ignored) {
            }
            return o;
        }

        boolean hides(Model.Track t) {
            return tracks.contains(t.key()) || (t.artistMbid != null && artists.contains(t.artistMbid));
        }
    }

    private static Object lb(String path, long ttl) {
        try {
            return MusicNet.metadata(Discovery.LB, path, ttl);
        } catch (Exception e) {
            return null;
        }
    }

    private static List<Model.Track> tracks(Object json) {
        List<Model.Track> out = new ArrayList<Model.Track>();
        JSONArray a = json instanceof JSONArray ? (JSONArray) json : new JSONArray();
        for (int i = 0; i < a.length(); i++) {
            Model.Track t = Model.Track.fromJson(a.optJSONObject(i));
            if (t != null) out.add(t);
        }
        return out;
    }

    private static JSONArray json(List<Model.Track> list) {
        JSONArray a = new JSONArray();
        for (Model.Track t : list) a.put(t.toJson());
        return a;
    }

    /** The newest Daily Jams [0] and Weekly Exploration [1] ListenBrainz made for this user (they're public). Blocking. */
    @SuppressWarnings("unchecked")
    public static List<Model.Track>[] madeForYou(String user) {
        List<Model.Track>[] out = new List[]{new ArrayList<Model.Track>(), new ArrayList<Model.Track>()};
        if (user == null) return out;
        try {
            String name = URLEncoder.encode(user, "UTF-8").replace("+", "%20");
            Object list = lb("/1/user/" + name + "/playlists/createdfor?count=25", 2 * 3600 * 1000L);
            if (list == null) return out;
            JSONObject ids = (JSONObject) SharedCore.call("dailyMixMadeForYou", list);
            String[] keys = {"jams", "explore"};
            for (int k = 0; k < 2; k++) {
                if (ids.isNull(keys[k])) continue;
                Object p = lb("/1/playlist/" + ids.optString(keys[k]), 7 * MusicNet.DAY);
                if (p != null) out[k] = tracks(SharedCore.call("dailyMixPlaylist", p));
            }
        } catch (Exception ignored) {
        }
        return out;
    }

    private static final Pattern BRACKETS = Pattern.compile("\\s*[(\\[].*?[)\\]]\\s*");
    private static final Pattern DASH_TAIL = Pattern.compile("\\s+-\\s+.*$");
    private static final Pattern NOT_WORD = Pattern.compile("[^\\p{L}\\p{N}]+");

    static String norm(String s) {
        if (s == null) return "";
        String x = Normalizer.normalize(s.toLowerCase(Locale.ROOT), Normalizer.Form.NFC);
        x = BRACKETS.matcher(x).replaceAll(" ");
        x = DASH_TAIL.matcher(x).replaceAll("");
        return NOT_WORD.matcher(x).replaceAll(" ").trim();
    }

    /** Today's mix as it was last built, shown right away while the new one is put together. */
    public static synchronized List<Model.Track> saved() {
        List<Model.Track> out = new ArrayList<Model.Track>();
        try {
            JSONObject o = new JSONObject(MusicNet.prefs().getString(STORE, "{}"));
            if (!today().equals(o.optString("day"))) return out;
            JSONArray a = MusicNet.arr(o.optJSONArray("tracks"));
            for (int i = 0; i < a.length(); i++) {
                Model.Track t = Model.Track.fromJson(a.optJSONObject(i));
                if (t != null) out.add(t);
            }
        } catch (Exception ignored) {
        }
        return out;
    }

    private static synchronized void keep(List<Model.Track> merged) {
        try {
            MusicNet.prefs().edit().putString(STORE, new JSONObject().put("day", today()).put("tracks", json(merged)).toString()).apply();
        } catch (Exception ignored) {
        }
    }

    private static List<Model.Track> top(String id, String name) {
        try {
            return Model.list(MusicBrainz.getTopTracks(id, name));
        } catch (Exception e) {
            return new ArrayList<Model.Track>();
        }
    }

    /**
     * Builds today's mix. Blocking (network), so call it off the main thread. seeds = your artists (Taste.topSeeds(8)),
     * similar = artists like them (Taste.mergeSimilar), liked = your hearted songs, user = your ListenBrainz name or null.
     */
    public static List<Model.Track> build(List<Taste.Seed> seeds, List<Model.Artist> similar, List<Model.Track> liked, String user, Hidden hidden) {
        String day = today();
        try {
            JSONArray sim = new JSONArray();
            for (Model.Artist a : similar) sim.put(new JSONObject().put("id", a.id).put("name", a.name));
            JSONArray like = (JSONArray) SharedCore.call("dailyMixLikeArtists", new JSONObject().put("similar", sim).put("day", day));
            JSONArray own = new JSONArray(), likeTops = new JSONArray();
            for (int i = 0; i < seeds.size() && i < 8; i++) {
                Taste.Seed s = seeds.get(i);
                own.put(new JSONObject().put("id", s.id).put("tracks", json(top(s.id, s.name))));
            }
            for (int i = 0; i < like.length(); i++) {
                JSONObject a = like.getJSONObject(i);
                likeTops.put(new JSONObject().put("id", a.optString("id")).put("tracks", json(top(a.optString("id"), a.optString("name")))));
            }
            List<Model.Track>[] made = madeForYou(user);
            JSONObject args = new JSONObject().put("day", day).put("own", own).put("like", likeTops).put("liked", json(liked))
                    .put("jams", json(made[0])).put("explore", json(made[1])).put("saved", json(saved())).put("hidden", hidden.toJson());
            List<Model.Track> merged = tracks(SharedCore.call("dailyMix", args));
            keep(merged);
            return merged;
        } catch (Exception e) {
            return saved();
        }
    }
}
