package com.codio.tv.ui;

import com.codio.tv.music.Model;
import com.codio.tv.music.MusicNet;
import com.codio.tv.music.Podcasts;

import java.util.List;

/**
 * The rows of the Podcasts part of the TV's Music: Continue listening, New episodes from the shows you follow, Your shows
 * and Top podcasts. What was loaded is kept while the app runs.
 */
final class PodcastRows {
    private static List<Podcasts.Show> top;
    private static List<Model.Track> fresh;
    private static long freshAt;
    private static int freshFor = -1;
    private boolean loadingTop, loadingFresh;
    /** Told when an answer came in. */
    private final Runnable changed;

    PodcastRows(Runnable changed) {
        this.changed = changed;
    }

    boolean busy() {
        return loadingTop || loadingFresh;
    }

    /** Asks for what isn't known yet (New episodes again after half an hour, or when you follow another show). */
    void load() {
        if (top == null && !loadingTop) {
            loadingTop = true;
            MusicNet.async(new MusicNet.Job<List<Podcasts.Show>>() {
                @Override
                public List<Podcasts.Show> run() throws Exception {
                    return Podcasts.top();
                }
            }, new MusicNet.Done<List<Podcasts.Show>>() {
                @Override
                public void done(List<Podcasts.Show> v, Exception e) {
                    loadingTop = false;
                    if (v != null && !v.isEmpty()) top = v;
                    changed.run();
                }
            });
        }
        final int count = Podcasts.followed().size();
        if (!loadingFresh && (fresh == null || freshFor != count || System.currentTimeMillis() - freshAt > 30 * 60 * 1000L)) {
            loadingFresh = true;
            MusicNet.async(new MusicNet.Job<List<Model.Track>>() {
                @Override
                public List<Model.Track> run() {
                    return Podcasts.newEpisodes(false);
                }
            }, new MusicNet.Done<List<Model.Track>>() {
                @Override
                public void done(List<Model.Track> v, Exception e) {
                    loadingFresh = false;
                    fresh = v != null ? v : new java.util.ArrayList<Model.Track>();
                    freshFor = count;
                    freshAt = System.currentTimeMillis();
                    changed.run();
                }
            });
        }
    }

    void addTo(List<MusicStrip> out) {
        row(out, "Continue listening", Podcasts.inProgress());
        row(out, "New episodes", fresh);
        row(out, "Your shows", Podcasts.followed());
        row(out, "Top podcasts", top);
    }

    private static void row(List<MusicStrip> out, String title, List<?> items) {
        if (items != null && !items.isEmpty()) out.add(new MusicStrip(title, items));
    }
}
