package com.codio.tv.ui;

import com.codio.tv.music.Model;
import com.codio.tv.music.MusicNet;
import com.codio.tv.music.MusicPlayer;
import com.codio.tv.music.Podcasts;

import java.util.ArrayList;
import java.util.List;

/**
 * Podcasts (from Music): Continue listening, New episodes from the shows you follow, Your shows and Top podcasts.
 * Search finds shows in Apple's podcast directory. OK on an episode plays it, OK on a show opens it, hold OK for more.
 */
final class PodcastsScreen extends MusicPage {
    private static List<Podcasts.Show> top;
    private static List<Model.Track> fresh;
    private static long freshAt;
    private static int freshFor = -1;
    private static boolean loadingTop, loadingFresh;
    private String query = "";
    private List<Podcasts.Show> results;
    private boolean searching;
    private int request;
    private final Runnable changed = new Runnable() {
        @Override
        public void run() {
            load();
            rebuild();
        }
    };

    PodcastsScreen(TvView tv) {
        super(tv, false);
        load();
        rebuild();
    }

    @Override
    void onShow() {
        Podcasts.listeners.add(changed);
        load();
        rebuild();
    }

    @Override
    void onHide() {
        Podcasts.listeners.remove(changed);
    }

    @Override
    List<String> buttons() {
        List<String> b = new ArrayList<String>();
        b.add(query.length() == 0 ? "Search podcasts" : "New search");
        if (query.length() > 0) b.add("Clear search");
        if (MusicPlayer.hasQueue()) b.add("Now playing");
        return b;
    }

    @Override
    void button(int index) {
        String label = buttons().get(index);
        if ("Now playing".equals(label)) tv.push(new MusicNowScreen(tv));
        else if ("Clear search".equals(label)) {
            query = "";
            results = null;
            headFocus = 0;
            rebuild();
        } else {
            tv.push(new TextEntryScreen(tv, "Search podcasts", "A show's name or a topic", query, false, new TextEntryScreen.Done() {
                @Override
                public void done(String text) {
                    if (text.trim().length() > 0) search(text.trim());
                }
            }));
        }
    }

    @Override
    String note() {
        if (query.length() > 0) {
            if (searching) return "Searching for “" + query + "”…";
            if (results != null && results.isEmpty()) return "No shows found for “" + query + "”.";
            return null;
        }
        if (Podcasts.followed().isEmpty()) return "Follow a show and its new episodes show up here. Podcasts are free: they come straight from each show's own feed.";
        return null;
    }

    private void search(final String q) {
        query = q;
        searching = busy = true;
        results = null;
        final int id = ++request;
        rebuild();
        MusicNet.async(new MusicNet.Job<List<Podcasts.Show>>() {
            @Override
            public List<Podcasts.Show> run() throws Exception {
                return Podcasts.search(q);
            }
        }, new MusicNet.Done<List<Podcasts.Show>>() {
            @Override
            public void done(List<Podcasts.Show> v, Exception e) {
                if (id != request) return;
                searching = busy = false;
                results = v != null ? v : new ArrayList<Podcasts.Show>();
                if (e != null) tv.toast("Couldn't reach the podcast directory");
                zone = results.isEmpty() ? HEAD : 0;
                if (!results.isEmpty()) {
                    rebuild();
                    strips.get(0).focusIn();
                }
                rebuild();
            }
        });
    }

    private void load() {
        if (top == null && !loadingTop) {
            loadingTop = true;
            busy = true;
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
                    busy = loadingFresh || searching;
                    rebuild();
                }
            });
        }
        final int count = Podcasts.followed().size();
        if (!loadingFresh && (fresh == null || freshFor != count || System.currentTimeMillis() - freshAt > 30 * 60 * 1000L)) {
            loadingFresh = true;
            busy = true;
            MusicNet.async(new MusicNet.Job<List<Model.Track>>() {
                @Override
                public List<Model.Track> run() {
                    return Podcasts.newEpisodes(false);
                }
            }, new MusicNet.Done<List<Model.Track>>() {
                @Override
                public void done(List<Model.Track> v, Exception e) {
                    loadingFresh = false;
                    fresh = v;
                    freshFor = count;
                    freshAt = System.currentTimeMillis();
                    busy = loadingTop || searching;
                    rebuild();
                }
            });
        }
    }

    private void row(List<MusicStrip> out, String title, List<?> items) {
        if (items != null && !items.isEmpty()) out.add(new MusicStrip(title, items));
    }

    @Override
    void rebuild() {
        List<MusicStrip> out = new ArrayList<MusicStrip>();
        if (query.length() > 0) {
            row(out, "Shows for “" + query + "”", results);
        } else {
            row(out, "Continue listening", Podcasts.inProgress());
            row(out, "New episodes", fresh);
            row(out, "Your shows", Podcasts.followed());
            row(out, "Top podcasts", top);
        }
        setStrips(out);
    }
}
