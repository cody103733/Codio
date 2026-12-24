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
    /** The core's ids, by section number. */
    private static final String[] IDS = {"forYou", "browse", "yours", "podcasts"};
    /** The sections as shown, left to right, and their labels: from the shared core (see Menus). */
    static final int[] ORDER;
    static final String[] LABELS;

    static {
        java.util.List<Menus.Item> l = new java.util.ArrayList<>();
        for (Menus.Item it : Menus.list("musicSections")) if (java.util.Arrays.asList(IDS).contains(it.id)) l.add(it);
        ORDER = new int[l.size()];
        LABELS = new String[l.size()];
        for (int i = 0; i < ORDER.length; i++) {
            ORDER[i] = java.util.Arrays.asList(IDS).indexOf(l.get(i).id);
            LABELS[i] = l.get(i).label;
        }
    }

    /** Where a section sits left to right, or -1 when it isn't shown. */
    static int position(int section) {
        for (int i = 0; i < ORDER.length; i++) if (ORDER[i] == section) return i;
        return -1;
    }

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
