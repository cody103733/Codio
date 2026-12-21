package com.codio.tv.ui;

import com.codio.tv.music.DailyMix;
import com.codio.tv.music.ListenBrainz;
import com.codio.tv.music.MusicPlayer;
import com.codio.tv.music.Taste;

/**
 * The parts of Music (DESIGN.md "Music sections"), on the TV and the phone: For you, Browse, Your music and Podcasts.
 * The one you were on is kept while the app runs. The first time, Music opens on For you when there is something to show
 * there, else on Browse.
 */
final class MusicSections {
    private MusicSections() {}

    static final int FOR_YOU = 0, BROWSE = 1, YOURS = 2, PODCASTS = 3;
    static final String[] LABELS = {"For you", "Browse", "Your music", "Podcasts"};

    private static int current = -1;

    static int current() {
        if (current < 0) current = personal() ? FOR_YOU : BROWSE;
        return current;
    }

    static void set(int section) {
        current = section;
    }

    /** Is there anything to make For you from yet? */
    static boolean personal() {
        if (!Taste.topSeeds(1).isEmpty() || !MusicPlayer.recent().isEmpty() || ListenBrainz.account() != null) return true;
        java.util.List<?> mix = DailyMix.saved();
        return mix != null && !mix.isEmpty();
    }
}
