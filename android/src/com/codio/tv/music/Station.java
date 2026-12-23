package com.codio.tv.music;

import com.codio.tv.Log;
import com.codio.tv.SharedCore;
import com.codio.tv.music.Model.Artist;
import com.codio.tv.music.Model.Track;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.Future;
import java.util.concurrent.FutureTask;

/**
 * What plays after a song or an artist you picked: an endless line of music like it
 * (windows/src/routes/Codio/music/station.ts has the same rules, ios/Codio/Music/Station.swift too).
 *
 * A song: songs people play in the same sittings as that one (ListenBrainz similar recordings), best-known songs by
 * artists like its artist (ListenBrainz similar artists), and now and then another one by the same artist.
 * An artist: up to 50 of their most played songs (not just the 10 on their page), then music like theirs, as above.
 * When the similar artists run out, the line goes on from the artists it has played. No song comes twice, nothing you
 * marked Not interested.
 */
final class Station {
    /** How many songs of an artist play before similar music, how many songs are added at a time, and how many the first time. */
    private static final int ARTIST_SONGS = 50, BATCH = 20, FIRST = 4;

    /** The song it started from; null when it started from an artist. */
    private final Track song;
    private String artistId;
    private final String artistName;
    /** An artist's own songs, as shown on their page; null once they have been handed out (or for a song). */
    private List<Track> own;
    /** The artist's songs in any order, else most played first. */
    private final boolean mixed;
    /** The songs around the picked one: played when nothing similar can be found (offline, unknown song). */
    List<Track> rest = new ArrayList<Track>();

    // What is left to draw from.
    private List<Track> songs = new ArrayList<Track>();
    private List<Artist> artists = new ArrayList<Artist>();
    /** The similar songs / similar artists have been found. */
    private boolean asked, ready;
    /** Artists' ids by name: similar songs come with the artist's name only. */
    private final Map<String, String> ids = new HashMap<String, String>();
    private final Set<String> visited = new HashSet<String>(), used = new HashSet<String>();

    private Station(Track song, String artistId, String artistName, List<Track> own, boolean mixed) {
        this.song = song;
        this.artistId = artistId;
        this.artistName = artistName == null ? "" : artistName;
        this.own = own;
        this.mixed = mixed;
    }

    static Station ofSong(Track song, List<Track> rest) {
        Station s = new Station(song, song.artistMbid, song.artist, null, false);
        s.rest = new ArrayList<Track>(rest);
        return s;
    }

    static Station ofArtist(String id, String name, List<Track> top, boolean mixed) {
        return new Station(null, id, name, new ArrayList<Track>(top), mixed);
    }

    /** Takes count from the front of the list, not always the same ones: any of the first twice as many. */
    private static <T> List<T> draw(List<T> list, int count) {
        List<T> front = new ArrayList<T>(list.subList(0, Math.min(count * 2, list.size())));
        Collections.shuffle(front);
        List<T> picked = new ArrayList<T>(front.subList(0, Math.min(count, front.size())));
        list.removeAll(picked);
        return picked;
    }

    private static JSONArray json(List<Track> list) {
        JSONArray a = new JSONArray();
        for (Track t : list) a.put(t.toJson());
        return a;
    }

    /** The songs that may still play, each once; they count as used from here on. The rule is in Codio's shared core (core/src/station.rs). */
    private List<Track> claim(List<Track> list, int max, DailyMix.Hidden hidden) {
        List<Track> out = new ArrayList<Track>();
        if (list.isEmpty()) return out;
        try {
            JSONObject args = new JSONObject().put("tracks", json(list)).put("max", max).put("used", new JSONArray(used))
                    .put("ids", new JSONObject(ids)).put("hidden", hidden.toJson()).put("names", new JSONArray(hidden.rawNames));
            JSONObject r = (JSONObject) SharedCore.call("stationClaim", args);
            JSONArray picked = r.getJSONArray("picked"), mbids = r.optJSONArray("artistMbids"), added = r.optJSONArray("used");
            for (int n = 0; n < picked.length(); n++) {
                Track t = list.get(picked.getInt(n));
                if (t.artistMbid == null && mbids != null && !mbids.isNull(n)) t.artistMbid = mbids.optString(n);
                out.add(t);
            }
            if (added != null) for (int i = 0; i < added.length(); i++) used.add(added.getString(i));
        } catch (Exception e) {
            Log.e("station", "claim", e);
        }
        return out;
    }

    /** Artists like this one; their names are remembered. */
    private List<Artist> like(String id) {
        List<Artist> list = Discovery.similarArtists(id);
        for (Artist a : list) ids.put(DailyMix.norm(a.name), a.id);
        return list;
    }

    /** The songs like the picked one, once. */
    private void findSongs() {
        if (song == null || asked) return;
        if (song.mbid != null) songs = Discovery.similarSongs(song.mbid);
        if (songs.isEmpty() || artistId == null) {
            // the id may be of a version nobody plays, or missing: ask by name
            String[] known = Discovery.lookupSong(song.artist, song.title);
            if (known != null) {
                if (artistId == null) artistId = known[1];
                if (songs.isEmpty() && !known[0].equals(song.mbid)) songs = Discovery.similarSongs(known[0]);
            }
        }
        // Nothing found (no connection?): look again next time.
        asked = !songs.isEmpty();
    }

    /** The artists like the one it started from, once. */
    private void findArtists() {
        if (ready) return;
        if (artistId == null) artistId = MusicBrainz.artistIdByName(artistName);
        if (artistId == null) return;
        visited.add(artistId);
        ids.put(DailyMix.norm(artistName), artistId);
        artists = like(artistId);
        ready = !artists.isEmpty();
    }

    /** Artists like the ones already played, once the closest ones have all had their turn. */
    private void widen(DailyMix.Hidden hidden) {
        List<String> from = new ArrayList<String>(visited);
        Collections.shuffle(from);
        for (int i = 0; i < Math.min(3, from.size()) && artists.isEmpty(); i++) artists = fresh(like(from.get(i)), hidden);
    }

    private List<Artist> fresh(List<Artist> list, DailyMix.Hidden hidden) {
        List<Artist> out = new ArrayList<Artist>();
        for (Artist a : list) if (!visited.contains(a.id) && !hidden.artists.contains(a.id)) out.add(a);
        return out;
    }

    private static List<Track> top(String id, String name, int max) {
        return new ArrayList<Track>(MusicBrainz.getTopTracks(id, name, max));
    }

    /**
     * The next songs of the line; empty when nothing (more) could be found. Blocking (network), one call at a time.
     * queue = what is in the queue already.
     */
    List<Track> next(List<Track> queue, DailyMix.Hidden hidden) {
        if (!queue.isEmpty()) {
            try {
                JSONArray k = (JSONArray) SharedCore.call("stationKeys", json(queue));
                for (int i = 0; i < k.length(); i++) used.add(k.getString(i));
            } catch (Exception e) {
                Log.e("station", "keys", e);
            }
        }
        if (own != null) {
            if (artistId == null) artistId = MusicBrainz.artistIdByName(artistName);
            List<Track> all = new ArrayList<Track>(own);
            all.addAll(top(artistId, artistName, ARTIST_SONGS * 3));
            List<Track> mine = claim(all, Math.max(1, ARTIST_SONGS - queue.size()), hidden);
            own = null;
            if (mixed) Collections.shuffle(mine);
            if (!mine.isEmpty()) return mine;
        }
        boolean first = !asked;
        findSongs();
        if (first && !songs.isEmpty()) {
            // A few right away, so there is something to skip to; the rest takes several more requests.
            List<Track> quick = claim(draw(songs, FIRST), FIRST, hidden);
            if (!quick.isEmpty()) return quick;
        }
        findArtists();
        artists = fresh(artists, hidden);
        if (artists.isEmpty()) widen(hidden);
        List<Artist> turn = draw(artists, 6);
        List<Future<List<Track>>> lists = new ArrayList<Future<List<Track>>>();
        for (final Artist a : turn) {
            visited.add(a.id);
            FutureTask<List<Track>> job = new FutureTask<List<Track>>(new Callable<List<Track>>() {
                @Override
                public List<Track> call() {
                    return top(a.id, a.name, 15);
                }
            });
            // threads of their own: this method already holds one of the pool's
            new Thread(job, "codio-station").start();
            lists.add(job);
        }
        List<Track> mine = song != null ? top(artistId, artistName, 30) : new ArrayList<Track>();
        List<Track> similar = claim(draw(songs, 8), 8, hidden);
        List<Track> firsts = new ArrayList<Track>(), seconds = new ArrayList<Track>();
        for (Future<List<Track>> f : lists) {
            List<Track> l;
            try {
                l = f.get();
            } catch (Exception e) {
                continue;
            }
            Collections.shuffle(l);
            l = claim(l, 2, hidden);
            if (l.size() > 0) firsts.add(l.get(0));
            if (l.size() > 1) seconds.add(l.get(1));
        }
        List<Track> others = new ArrayList<Track>(firsts);
        others.addAll(seconds);
        Collections.shuffle(mine);
        List<Track> more = claim(mine, 2, hidden);
        // A similar song, a song by a similar artist, and so on: the order is in the shared core (core/src/station.rs).
        List<Track> out = new ArrayList<Track>();
        try {
            @SuppressWarnings("unchecked") List<Track>[] three = new List[]{similar, others, more};
            JSONArray order = (JSONArray) SharedCore.call("stationWeave", new JSONObject().put("similar", json(similar))
                    .put("others", json(others)).put("more", json(more)).put("batch", BATCH));
            for (int i = 0; i < order.length(); i++) {
                JSONArray p = order.getJSONArray(i);
                out.add(three[p.getInt(0)].get(p.getInt(1)));
            }
        } catch (Exception e) {
            Log.e("station", "weave", e);
        }
        return out;
    }
}
