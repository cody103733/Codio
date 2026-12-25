package com.codio.tv.ui;

import android.content.SharedPreferences;

import com.codio.tv.Log;
import com.codio.tv.SharedCore;

import org.json.JSONObject;

/**
 * Your star ratings (half to five stars), kept per profile and sent to your other devices with the sync passcode
 * (Vault). They steer For You. What the stars mean, how the control moves and when to ask "How was it?" are Codio's
 * shared core (core/src/rating.rs), the same on every app; this class keeps the list. RateScreen (TV) and
 * PhoneRateSheet draw the control.
 */
public final class Ratings {
    private static final String PREF = "ratings_v1";
    private static SharedPreferences prefs;
    /** The list as last read, and the text it came from. Never changed in place. */
    private static JSONObject read = new JSONObject();
    private static String readFrom;

    private Ratings() {
    }

    public static void init(SharedPreferences p) {
        prefs = p;
    }

    /** How a number of stars looks: stars, fills (five numbers from 0 to 1), label, word, button. */
    static final class View {
        double stars;
        final float[] fills = new float[5];
        String label = "", word = "", button = "Rate";

        private static View of(Object o) {
            View v = new View();
            if (!(o instanceof JSONObject)) return v;
            JSONObject j = (JSONObject) o;
            v.stars = j.optDouble("stars", 0);
            for (int i = 0; i < 5; i++) v.fills[i] = j.optJSONArray("fills") != null ? (float) j.optJSONArray("fills").optDouble(i, 0) : 0;
            v.label = j.optString("label");
            v.word = j.optString("word");
            v.button = j.optString("button", v.button);
            return v;
        }
    }

    private static Object core(String fn, JSONObject args) {
        try {
            return SharedCore.call(fn, args);
        } catch (Exception e) {
            Log.w(TvView.TAG, "ratings: " + fn + " failed (" + e.getMessage() + ")");
            return null;
        }
    }

    /** The whole list for this profile, as the core reads it. */
    static synchronized JSONObject all() {
        String text = prefs.getString(Store.perProfile(PREF), "{}");
        if (!text.equals(readFrom)) {
            try {
                read = new JSONObject(text);
            } catch (Exception e) {
                read = new JSONObject();
            }
            readFrom = text;
        }
        return read;
    }

    static void keep(JSONObject all) {
        prefs.edit().putString(Store.perProfile(PREF), all.toString()).apply();
    }

    static double stars(String id) {
        JSONObject r = all().optJSONObject(id);
        return r != null ? r.optDouble("stars", 0) : 0;
    }

    private static JSONObject args(Object... kv) {
        JSONObject o = new JSONObject();
        try {
            for (int i = 0; i < kv.length; i += 2) o.put((String) kv[i], kv[i + 1]);
        } catch (Exception ignored) {
        }
        return o;
    }

    static View view(double stars) {
        return View.of(core("ratingView", args("stars", stars)));
    }

    /** The control opens: on the title's rating, or in the middle. */
    static View open(double stars) {
        return View.of(core("ratingControl", args("stars", stars)));
    }

    /** Half a star down (-1) or up (1). */
    static View step(double stars, int by) {
        return View.of(core("ratingControl", args("stars", stars, "step", by)));
    }

    /** A finger this far along the stars, 0 to 1. */
    static View at(double x) {
        return View.of(core("ratingControl", args("at", x)));
    }

    /** Saves a rating (0 takes it back) and returns the words to show. */
    static String save(Store.Meta m, double stars) {
        Object r = core("ratingSave", args("all", all(), "id", m.id, "type", m.type, "name", m.name, "stars", stars, "now", System.currentTimeMillis()));
        if (!(r instanceof JSONObject)) return "Couldn't save the rating";
        keep(((JSONObject) r).optJSONObject("all"));
        Vault.maybeSync(false);
        return ((JSONObject) r).optString("toast");
    }

    // ------------------------------------------------------------------ "How was it?"

    private static String playing;
    private static double part;

    /** The video moved on: remembers how far it got. */
    static void played(String videoId, PlayerState st) {
        if (videoId == null || st.duration <= 0) return;
        if (!videoId.equals(playing)) {
            playing = videoId;
            part = 0;
        }
        part = Math.max(part, st.position() / st.duration);
    }

    /** The player closed: true when now is the time to ask for stars. */
    static boolean ask(Store.Meta m, boolean hasNext) {
        double seen = part;
        part = 0;
        playing = null;
        if (m == null || m.id == null || prefs == null) return false;
        Object r = core("ratingAsk", args("all", all(), "id", m.id, "type", m.type, "name", m.name, "part", seen, "hasNext", hasNext, "now", System.currentTimeMillis()));
        if (!(r instanceof JSONObject)) return false;
        keep((JSONObject) r);
        return true;
    }
}
