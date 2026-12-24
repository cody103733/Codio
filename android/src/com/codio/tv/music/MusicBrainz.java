package com.codio.tv.music;

import com.codio.tv.music.Model.Album;
import com.codio.tv.music.Model.Artist;
import com.codio.tv.music.Model.Results;
import com.codio.tv.music.Model.Track;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;

/**
 * MusicBrainz and the Cover Art Archive: artists, albums, tracklists with ISRC codes, artwork
 * (windows/src/routes/Codio/music/musicbrainz.ts). What to ask and what the answers mean is the shared core's
 * (core/src/musicweb.rs, the "mb..." lookups); MusicNet.lookup sends, spaces and caches. All calls block: run them on
 * MusicNet.POOL. The server address is a setting (MusicNet.mbBase()), so a self-hosted mirror works.
 */
public final class MusicBrainz {
    private MusicBrainz() {}

    /**
     * Artists by exact name (or alias), 25 names a request (a OR b OR ...; MusicBrainz asks for one request a second, so
     * a chart costs one instead of twenty), in the background lane. Same order as names, null where none.
     */
    public static List<String> artistIdsByNames(List<String> names) {
        List<String> out = new ArrayList<>();
        for (int i = 0; i < names.size(); i++) out.add(null);
        for (int i = 0; i < names.size(); ) {
            int take = names.size() - i;
            try {
                JSONObject args = MusicNet.args("mbArtistsByName", "names", new JSONArray(names.subList(i, names.size())));
                take = Math.max(1, MusicNet.request(args).optInt("take", take));
                JSONArray ids = MusicNet.arr(MusicNet.lookup(args));
                for (int k = 0; k < take && k < ids.length(); k++) out.set(i + k, ids.isNull(k) ? null : ids.optString(k));
            } catch (Exception ignored) {
                // left as not found
            }
            i += take;
        }
        return out;
    }

    public static String coverUrl(String releaseGroupId, int size) {
        return "https://coverartarchive.org/release-group/" + releaseGroupId + "/front-" + size;
    }

    public static String coverUrl(String releaseGroupId) {
        return coverUrl(releaseGroupId, 250);
    }

    public static String releaseCoverUrl(String releaseId) {
        return "https://coverartarchive.org/release/" + releaseId + "/front-250";
    }

    public static boolean isMbid(String s) {
        return s != null && s.matches("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$");
    }

    /** Hands over partial results as each part arrives (one call a second each), and returns when all three are in. */
    public interface Partial {
        void part(Results snapshot);
    }

    public static Results search(final String query, final Partial onPart) {
        final Results out = new Results();
        final CountDownLatch latch = new CountDownLatch(3);
        for (final String what : new String[] {"mbSearchArtists", "mbSearchAlbums", "mbSearchSongs"}) {
            MusicNet.POOL.execute(new Runnable() {
                @Override
                public void run() {
                    try {
                        Object found = MusicNet.lookup(MusicNet.args(what, "q", query));
                        if (what.equals("mbSearchArtists")) publish(out, MusicNet.artists(found), null, null, onPart);
                        else if (what.equals("mbSearchAlbums")) publish(out, null, MusicNet.albums(found), null, onPart);
                        else publish(out, null, null, MusicNet.tracks(found), onPart);
                    } catch (Exception ignored) {
                    } finally {
                        latch.countDown();
                    }
                }
            });
        }
        try {
            latch.await();
        } catch (InterruptedException ignored) {
        }
        return out;
    }

    private static void publish(Results out, List<Artist> a, List<Album> al, List<Track> t, Partial onPart) {
        Results snap = new Results();
        synchronized (out) {
            if (a != null) out.artists = a;
            if (al != null) out.albums = al;
            if (t != null) out.tracks = t;
            snap.artists = out.artists;
            snap.albums = out.albums;
            snap.tracks = out.tracks;
        }
        if (onPart != null) onPart.part(snap);
    }

    public static final class ArtistPage {
        public String id, name, detail;
        public List<Album> albums = new ArrayList<>(), singles = new ArrayList<>(), other = new ArrayList<>();
    }

    public static ArtistPage getArtist(String id, String knownName) throws Exception {
        ArtistPage p = new ArtistPage();
        p.id = id;
        if (knownName != null) p.name = knownName;
        else {
            JSONObject artist = MusicNet.obj(MusicNet.lookup(MusicNet.args("mbArtist", "id", id)));
            p.name = artist.optString("name", "");
            p.detail = Model.str(artist, "detail");
        }
        JSONObject groups;
        try {
            groups = MusicNet.obj(MusicNet.lookup(MusicNet.args("mbArtistAlbums", "id", id)));
        } catch (Exception e) {
            groups = new JSONObject();
        }
        p.albums = MusicNet.albums(groups.opt("albums"));
        p.singles = MusicNet.albums(groups.opt("singles"));
        p.other = MusicNet.albums(groups.opt("other"));
        return p;
    }

    public static final class AlbumPage {
        public String id, title, artist, artistId, year, artworkURL;
        public List<Track> tracks = new ArrayList<>();
    }

    /** The earliest official release of the release group, with its tracks and their ISRC codes (one request, two if
     *  that one has no tracks). */
    public static AlbumPage getAlbum(String groupId) throws Exception {
        JSONObject j = MusicNet.obj(MusicNet.lookup(MusicNet.args("mbAlbum", "id", groupId)));
        AlbumPage p = new AlbumPage();
        p.id = groupId;
        p.title = j.optString("title", "");
        p.artist = j.optString("artist", "");
        p.artistId = Model.str(j, "artistId");
        p.year = Model.str(j, "year");
        p.artworkURL = j.optString("artworkURL", coverUrl(groupId));
        p.tracks = MusicNet.tracks(j.opt("tracks"));
        return p;
    }

    /** A recording's ISRC code, asked when a track from a list without them is played. */
    public static String getRecordingIsrc(String mbid) throws Exception {
        Object isrc = MusicNet.lookup(MusicNet.args("mbIsrc", "mbid", mbid));
        return isrc instanceof String ? (String) isrc : null;
    }

    /** An artist's id by name (or by the first name of "A & B", "A feat. B"), or null. */
    static String artistIdByName(String name) {
        if (name == null || name.trim().isEmpty()) return null;
        try {
            Object id = MusicNet.lookup(MusicNet.args("mbArtistByName", "name", name));
            return id instanceof String ? (String) id : null;
        } catch (Exception e) {
            return null;
        }
    }

    public static List<Track> getTopTracks(String artistId, String artistName) {
        return getTopTracks(artistId, artistName, 10);
    }

    /**
     * The artist's most listened-to tracks, up to max: from ListenBrainz (MusicBrainz itself has no popularity), or from
     * Deezer when ListenBrainz has none or asks for an account, which it does for many artists. Empty if unavailable.
     */
    public static List<Track> getTopTracks(String artistId, String artistName, int max) {
        List<Track> found = new ArrayList<>();
        if (isMbid(artistId)) {
            try {
                found = MusicNet.tracks(MusicNet.lookup(MusicNet.args("lbTopSongs", "id", artistId, "name", artistName)));
            } catch (Exception ignored) {
            }
        }
        if (found.isEmpty()) found = deezerTopTracks(artistId, artistName);
        return found.size() > max ? new ArrayList<>(found.subList(0, max)) : found;
    }

    /** By the artist's exact name. No MusicBrainz ids: the addons find these songs by title and artist. */
    private static List<Track> deezerTopTracks(String artistId, String artistName) {
        if (artistName == null || artistName.trim().isEmpty()) return new ArrayList<>();
        try {
            JSONObject artist = MusicNet.obj(MusicNet.lookup(MusicNet.args("deezerArtist", "name", artistName)));
            if (Model.str(artist, "id") == null) return new ArrayList<>();
            return MusicNet.tracks(MusicNet.lookup(MusicNet.args("deezerTop", "id", artist.optString("id"), "name", artistName, "artistMbid", artistId)));
        } catch (Exception e) {
            return new ArrayList<>();
        }
    }
}
