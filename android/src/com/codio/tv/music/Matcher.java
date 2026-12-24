package com.codio.tv.music;

import com.codio.tv.music.Model.Addon;
import com.codio.tv.music.Model.Results;
import com.codio.tv.music.Model.Track;

import com.codio.tv.Log;
import com.codio.tv.SharedCore;
import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Finding the audio for a track (windows/src/routes/Codio/music/match.ts): ask each music addon, in the order you put them,
 * and trust only an exact answer.
 *   1. The track came from this addon: use its own id.
 *   2. The track has an ISRC and the addon lists "isrc": /resolve-isrc.
 *   3. The addon lists "resolve": /resolve with title, artist and length.
 *   4. Otherwise search "artist title" and take a result only if it passes the strict check.
 * A wrong song is worse than none, so a doubtful match counts as a miss and the next addon is tried.
 */
public final class Matcher {
    private Matcher() {}

    /** Lower case, no accents, no "(Remastered 2011)" / "- Live" style tails, no punctuation (core/src/music.rs). */
    public static String normalise(String text) {
        try {
            return (String) SharedCore.call("musicNormalise", new JSONObject().put("text", text == null ? "" : text));
        } catch (Exception e) {
            return text == null ? "" : text.trim().toLowerCase(Locale.US);
        }
    }

    /**
     * Is candidate the recording wanted? An equal ISRC says yes outright; otherwise title and artist must agree and the
     * length must be within a few seconds (when both are known). The rule is in Codio's shared core (core/src/music.rs).
     */
    public static boolean isSameRecording(Track wanted, Track candidate) {
        try {
            Object i = SharedCore.call("musicMatch", new JSONObject().put("wanted", wanted.toJson()).put("candidates", new JSONArray().put(candidate.toJson())));
            return i instanceof Number && ((Number) i).intValue() == 0;
        } catch (Exception e) {
            return false;
        }
    }

    /** The results that are the song, surest first (at most three), by the same rule. */
    private static List<Track> pick(Track wanted, List<Track> found) {
        List<Track> out = new ArrayList<>();
        if (found.isEmpty()) return out;
        try {
            JSONArray list = new JSONArray();
            for (Track t : found) list.put(t.toJson());
            JSONArray places = (JSONArray) SharedCore.call("musicPick", new JSONObject().put("wanted", wanted.toJson()).put("candidates", list));
            for (int i = 0; i < places.length(); i++) out.add(found.get(places.getInt(i)));
        } catch (Exception e) {
            Log.w("music", "picking the song failed: " + e.getMessage());
        }
        return out;
    }

    public static final class Playable {
        public String url, quality, format;
        public Addon addon;
    }

    /** Looks up an ISRC for a track that has none (the track's MusicBrainz recording). */
    public interface IsrcLookup {
        String find() throws Exception;
    }

    private static Playable via(Addon addon, String id, String direct, Addons.Waiting waiting) throws Exception {
        Playable p = new Playable();
        p.addon = addon;
        if (direct != null) {
            p.url = direct;
            return p;
        }
        Addons.Stream s = Addons.streamFor(addon, id, waiting);
        if (s == null) return null;
        p.url = s.url;
        p.quality = s.quality;
        p.format = s.format;
        return p;
    }

    /** Blocking: run it on a background thread. Null when no addon has the song. */
    public static Playable findAudio(Track track, List<Addon> addons, IsrcLookup isrcLookup) {
        return findAudio(track, addons, isrcLookup, null);
    }

    /** As above; waiting (may be null) hears "still preparing" texts and can stop the search when the song is skipped. */
    public static Playable findAudio(Track track, List<Addon> addons, IsrcLookup isrcLookup, Addons.Waiting waiting) {
        Track wanted = track;
        boolean isrcTried = track.isrc != null;
        for (Addon addon : addons) {
            if (waiting != null && waiting.cancelled()) return null;
            try {
                if (addon.url.equals(track.addon) && !track.id.startsWith("mbid:")) {
                    Playable own = via(addon, track.id, track.streamURL, waiting);
                    if (own != null) return own;
                }
                if (wanted.isrc == null && !isrcTried && isrcLookup != null && (addon.has("isrc") || addon.has("resolve"))) {
                    isrcTried = true;
                    String code = null;
                    try {
                        code = isrcLookup.find();
                    } catch (Exception ignored) {
                    }
                    if (code != null) {
                        wanted = copy(track);
                        wanted.isrc = code;
                    }
                }
                if (wanted.isrc != null && addon.has("isrc")) {
                    String id = Addons.resolveIsrc(addon, wanted.isrc);
                    if (id != null) {
                        Playable hit = via(addon, id, null, waiting);
                        if (hit != null) return hit;
                    }
                }
                if (addon.has("resolve")) {
                    Track item = Addons.resolveTrack(addon, wanted);
                    if (item != null) {
                        Playable hit = via(addon, item.id, item.streamURL, waiting);
                        if (hit != null) return hit;
                    }
                }
                if (addon.has("search")) {
                    Results found = Addons.search(addon, (wanted.artist + " " + wanted.title).trim());
                    // The same song is often listed more than once, and not every copy has a link: try the first three.
                    for (Track t : pick(wanted, found.tracks)) {
                        if (waiting != null && waiting.cancelled()) return null;
                        Playable hit = via(addon, t.id, t.streamURL, waiting);
                        if (hit != null) return hit;
                    }
                }
            } catch (Exception ignored) {
                // this addon failed: try the next one
            }
        }
        return null;
    }

    private static Track copy(Track t) {
        return Track.fromJson(t.toJson());
    }
}
