package com.codio.tv.ui;

import android.content.SharedPreferences;

import com.codio.tv.SharedCore;

import org.json.JSONObject;

/**
 * "Are you still watching?" (Settings > Playback, off unless turned on): after this many episodes in a row that
 * started by themselves with nobody pressing or touching anything, the next one waits for the viewer instead.
 * The rule is Codio's shared core (core/src/still.rs), the same on every app; this class keeps the count.
 */
public final class StillWatching {
    public static final String PREF = "still_watching";
    private static int run;

    private StillWatching() {
    }

    /** A key was pressed or the screen touched: somebody is there. */
    public static void touched() {
        run = 0;
    }

    /** The next episode is about to start by itself. True = go ahead (it's counted); false = ask first. */
    public static boolean mayContinue(SharedPreferences p) {
        try {
            JSONObject r = (JSONObject) SharedCore.call("stillWatching", new JSONObject().put("run", run).put("after", p.getInt(PREF, 0)));
            run = r.optInt("run", 0);
            return r.optBoolean("go", true);
        } catch (Exception e) {
            // Without the core nobody is asked (the setting is off unless turned on).
            return true;
        }
    }
}
