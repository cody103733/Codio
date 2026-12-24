package com.codio.tv.ui;

import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;

import com.codio.tv.Log;
import com.codio.tv.SharedCore;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Sleep timer (chosen in the video player and in Music's now playing): stop after 15, 30, 45, 60 or 90 minutes, or at
 * the end of what's playing now. One timer for the whole app; videos, songs and podcasts all stop when it runs out.
 * The rules (choices, labels, when to stop) are Codio's shared core (core/src/sleep.rs), the same on every app; this
 * class keeps the state and the alarm.
 */
public final class SleepTimer {
    /** What "at the end" waits for: the episode or movie playing, or the song or podcast episode playing. */
    public static final int VIDEO = 1, MUSIC = 2;

    private static final Handler H = new Handler(Looper.getMainLooper());
    /** {endsAt (on SystemClock.elapsedRealtime), endOf}: kept here, changed only by the core. */
    private static JSONObject state = new JSONObject();
    private static Runnable sleep;
    private static final List<Runnable> watchers = new ArrayList<Runnable>();

    private static final Runnable RING = new Runnable() {
        @Override
        public void run() {
            JSONObject v = ask("tick", null);
            if (!v.optBoolean("stop")) {
                arm(v);
                return;
            }
            changed();
            if (sleep != null) sleep.run();
        }
    };

    private SleepTimer() {
    }

    private static String kind(int what) {
        return what == VIDEO ? "video" : what == MUSIC ? "music" : null;
    }

    /** Asks the core and keeps the new state. Without the core the timer stays off. */
    private static JSONObject ask(String op, JSONObject extra) {
        try {
            JSONObject a = extra != null ? extra : new JSONObject();
            a.put("op", op).put("state", state).put("now", SystemClock.elapsedRealtime());
            JSONObject v = (JSONObject) SharedCore.call("sleepTimer", a);
            state = v.optJSONObject("state") != null ? v.getJSONObject("state") : new JSONObject();
            return v;
        } catch (Exception e) {
            Log.w("Codio", "sleep timer: " + e.getMessage());
            state = new JSONObject();
            return new JSONObject();
        }
    }

    private static JSONObject with(String k, Object v) {
        try {
            return new JSONObject().put(k, v);
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private static void arm(JSONObject v) {
        H.removeCallbacks(RING);
        if (v.has("due") && !v.isNull("due")) H.postDelayed(RING, Math.max(0, v.optLong("due")));
    }

    /** What stops everything when the time is up (MainActivity). */
    public static void install(Runnable stopEverything) {
        sleep = stopEverything;
    }

    public static void watch(Runnable r) {
        if (!watchers.contains(r)) watchers.add(r);
    }

    public static void unwatch(Runnable r) {
        watchers.remove(r);
    }

    private static void changed() {
        for (Runnable r : new ArrayList<Runnable>(watchers)) r.run();
    }

    public static void off() {
        arm(ask("off", null));
        changed();
    }

    public static boolean on() {
        return state.optDouble("endsAt", 0) > 0 || endOf() != null;
    }

    private static String endOf() {
        return state.isNull("endOf") ? null : state.optString("endOf", null);
    }

    /** Set to stop at the end of this kind of thing (VIDEO or MUSIC). */
    public static boolean waitsForEndOf(int what) {
        String k = kind(what);
        return k != null && k.equals(endOf());
    }

    /** Minutes left, rounded up (0 when no time is set). */
    public static int minutesLeft() {
        return ask("look", null).optInt("minutesLeft", 0);
    }

    /**
     * What just played reached its end and the next would start by itself: true means stop here instead (the timer
     * was set to the end of it, and is now spent).
     */
    public static boolean stopsAtEndOf(int what) {
        if (!waitsForEndOf(what)) return false;
        boolean stop = ask("ended", with("kind", kind(what))).optBoolean("stop");
        if (stop) changed();
        return stop;
    }

    /** The video player closed: "end of this episode" doesn't carry over to whatever plays later. */
    public static void videoClosed() {
        if (waitsForEndOf(VIDEO)) {
            ask("videoClosed", null);
            changed();
        }
    }

    /** The button: "Sleep timer", "Sleep · 23 min", "Sleep · end of episode". */
    public static String label(String endWord) {
        return ask("look", with("endWord", endWord)).optString("label", "Sleep timer");
    }

    /** The choices, in order: Off, the minutes, then the end of what's playing. */
    public static String[] choices(String endWord) {
        JSONArray a = ask("look", with("endWord", endWord)).optJSONArray("choices");
        if (a == null) return new String[]{"Off"};
        String[] out = new String[a.length()];
        for (int i = 0; i < out.length; i++) out[i] = a.optString(i);
        return out;
    }

    /** Which of choices() is picked now (-1 = some minutes are running). */
    public static int chosen() {
        return ask("look", null).optInt("chosen", 0);
    }

    /** Picks choices()[i] for the player of this kind. */
    public static void pick(int i, int what) {
        JSONObject a = with("i", i);
        try {
            a.put("kind", kind(what));
        } catch (Exception ignored) {
        }
        arm(ask("pick", a));
        changed();
    }
}
