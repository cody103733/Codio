package com.codio.tv.music;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;

/**
 * An artist's picture. MusicBrainz has none, so: Deezer's photo of the artist with exactly that name, else the cover of
 * their most played album (ListenBrainz). What was found is kept for a month (a miss for a day)
 * (windows/desktop/codio-music.js artistPicture). Blocking: run it on MusicNet.POOL.
 */
public final class ArtistPhotos {
    private ArtistPhotos() {}

    // What to ask and what the answers mean is the shared core's (deezerArtist, lbTopAlbums in core/src/musicweb.rs).

    private static String deezer(String name) throws Exception {
        return Model.str(MusicNet.obj(MusicNet.lookup(MusicNet.args("deezerArtist", "name", name))), "picture");
    }

    private static String albumCover(String id) throws Exception {
        return Model.str(MusicNet.obj(MusicNet.lookup(MusicNet.args("lbTopAlbums", "id", id))), "picture");
    }

    /** The picture's address, or null when there is none. */
    public static String find(String artistMbid, String name) {
        if (!MusicBrainz.isMbid(artistMbid)) return null;
        String key = "artist-picture:" + artistMbid;
        byte[] cached = MusicNet.readCache(key, 30 * MusicNet.DAY);
        if (cached != null) {
            try {
                JSONObject saved = new JSONObject(new String(cached, StandardCharsets.UTF_8));
                if (Model.str(saved, "url") != null) return saved.optString("url");
                if (System.currentTimeMillis() - saved.optLong("at", 0) < MusicNet.DAY) return null;
            } catch (Exception ignored) {
            }
        }
        String url = null;
        try {
            if (name != null && name.length() > 0) url = deezer(name);
        } catch (Exception ignored) {
        }
        try {
            if (url == null) url = albumCover(artistMbid);
        } catch (Exception ignored) {
        }
        try {
            JSONObject o = new JSONObject().put("at", System.currentTimeMillis());
            if (url != null) o.put("url", url);
            MusicNet.writeCache(key, o.toString().getBytes(StandardCharsets.UTF_8));
        } catch (Exception ignored) {
        }
        return url;
    }
}
