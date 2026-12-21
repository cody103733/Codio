package com.codio.tv.ui;

import com.codio.tv.music.MusicNet;
import com.codio.tv.music.MusicPlayer;
import com.codio.tv.music.Podcasts;

import java.util.ArrayList;
import java.util.List;

/** Search for podcast shows (from the Podcasts part of Music), in Apple's podcast directory. OK on a show opens it. */
final class PodcastSearchScreen extends MusicPage {
    private String query = "";
    private List<Podcasts.Show> results;
    private boolean searching, asked;
    private int request;

    PodcastSearchScreen(TvView tv) {
        super(tv, false);
    }

    @Override
    void onShow() {
        // Straight to the keyboard the first time.
        if (asked) return;
        asked = true;
        MusicNet.MAIN.post(new Runnable() {
            @Override
            public void run() {
                if (tv.top() == PodcastSearchScreen.this) type();
            }
        });
    }

    private void type() {
        tv.push(new TextEntryScreen(tv, "Search podcasts", "A show's name or a topic", query, false, new TextEntryScreen.Done() {
            @Override
            public void done(String text) {
                if (text.trim().length() > 0) search(text.trim());
            }
        }));
    }

    @Override
    List<String> buttons() {
        List<String> b = new ArrayList<String>();
        b.add(query.length() == 0 ? "Search podcasts" : "New search");
        if (MusicPlayer.hasQueue()) b.add("Now playing");
        return b;
    }

    @Override
    void button(int index) {
        if (index == 1) tv.push(new MusicNowScreen(tv));
        else type();
    }

    @Override
    String note() {
        if (searching) return "Searching for “" + query + "”…";
        if (results != null && results.isEmpty()) return "No shows found for “" + query + "”.";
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
                rebuild();
                zone = strips.isEmpty() ? HEAD : 0;
                if (!strips.isEmpty()) strips.get(0).focusIn();
            }
        });
    }

    @Override
    void rebuild() {
        List<MusicStrip> out = new ArrayList<MusicStrip>();
        if (results != null && !results.isEmpty()) out.add(new MusicStrip("Shows for “" + query + "”", results));
        setStrips(out);
    }
}
