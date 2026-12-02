package com.codio.tv.ui;

import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;

import java.util.ArrayList;
import java.util.List;

/**
 * Sleep timer (chosen in the video player and in Music's now playing): stop after 15, 30, 45, 60 or 90 minutes, or at
 * the end of what's playing now. One timer for the whole app; videos, songs and podcasts all stop when it runs out.
 * Same rule on every Codio app (DESIGN.md "Sleep timer").
 */
public final class SleepTimer {
    public static final int[] MINUTES = {15, 30, 45, 60, 90};
    /** What "at the end" waits for: the episode or movie playing, or the song or podcast episode playing. */
    public static final int VIDEO = 1, MUSIC = 2;

    private static final Handler H = new Handler(Looper.getMainLooper());
    private static long endsAt;
    private static int endOf;
    private static Runnable sleep;
    private static final List<Runnable> watchers = new ArrayList<Runnable>();

    private static final Runnable RING = new Runnable() {
        @Override
        public void run() {
            if (endsAt == 0) return;
            long left = endsAt - SystemClock.elapsedRealtime();
            if (left > 500) {
                H.postDelayed(this, left);
                return;
            }
            endsAt = 0;
            changed();
            if (sleep != null) sleep.run();
        }
    };

    private SleepTimer() {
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

    public static void setMinutes(int minutes) {
        endOf = 0;
        endsAt = SystemClock.elapsedRealtime() + minutes * 60000L;
        H.removeCallbacks(RING);
        H.postDelayed(RING, minutes * 60000L);
        changed();
    }

    public static void setEndOf(int what) {
        H.removeCallbacks(RING);
        endsAt = 0;
        endOf = what;
        changed();
    }

    public static void off() {
        H.removeCallbacks(RING);
        endsAt = 0;
        endOf = 0;
        changed();
    }

    public static boolean on() {
        return endsAt > 0 || endOf != 0;
    }

    /** Set to stop at the end of this kind of thing (VIDEO or MUSIC). */
    public static boolean waitsForEndOf(int what) {
        return endOf == what;
    }

    /** Minutes left, rounded up (0 when no time is set). */
    public static int minutesLeft() {
        if (endsAt == 0) return 0;
        long left = endsAt - SystemClock.elapsedRealtime();
        return (int) Math.max(1, (left + 59999) / 60000);
    }

    /**
     * What just played reached its end and the next would start by itself: true means stop here instead (the timer
     * was set to the end of it, and is now spent).
     */
    public static boolean stopsAtEndOf(int what) {
        if (endOf != what) return false;
        endOf = 0;
        changed();
        return true;
    }

    /** The video player closed: "end of this episode" doesn't carry over to whatever plays later. */
    public static void videoClosed() {
        if (endOf == VIDEO) {
            endOf = 0;
            changed();
        }
    }

    /** The button: "Sleep timer", "Sleep · 23 min", "Sleep · end of episode". */
    public static String label(String endWord) {
        if (endsAt > 0) return "Sleep · " + minutesLeft() + " min";
        if (endOf != 0) return "Sleep · end of " + endWord;
        return "Sleep timer";
    }

    /** The choices, in order: Off, the minutes, then the end of what's playing. */
    public static String[] choices(String endWord) {
        String[] out = new String[MINUTES.length + 2];
        out[0] = "Off";
        for (int i = 0; i < MINUTES.length; i++) out[i + 1] = MINUTES[i] + " minutes";
        out[out.length - 1] = "End of this " + endWord;
        return out;
    }

    /** Which of choices() is picked now. */
    public static int chosen() {
        if (endOf != 0) return MINUTES.length + 1;
        return endsAt > 0 ? -1 : 0;
    }

    /** Picks choices()[i] for the player of this kind. */
    public static void pick(int i, int what) {
        if (i <= 0) off();
        else if (i <= MINUTES.length) setMinutes(MINUTES[i - 1]);
        else setEndOf(what);
    }
}
