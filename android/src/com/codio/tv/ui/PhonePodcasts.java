package com.codio.tv.ui;

import android.app.AlertDialog;
import android.content.Context;
import android.graphics.Color;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import com.codio.tv.music.Model.Track;
import com.codio.tv.music.MusicDownloads;
import com.codio.tv.music.MusicNet;
import com.codio.tv.music.MusicPlayer;
import com.codio.tv.music.Podcasts;
import com.codio.tv.music.Podcasts.Show;

import java.util.ArrayList;
import java.util.List;

/**
 * The Podcasts part of the Music page: Continue listening, New episodes from the shows you follow, Your shows and Top
 * podcasts, or the shows found for what's typed in Music's search field (Apple's podcast directory). Same rows as the
 * iPhone (DESIGN.md "Podcasts").
 */
final class PhonePodcasts {
    private final PhoneUi ui;
    /** The rows; Music puts it in its page. */
    final LinearLayout content;
    private int request;
    private String lastQuery = "";
    private static List<Show> top;
    private static List<Track> fresh;
    private static long freshAt;
    private List<Show> results;
    private boolean searching, loadingTop, loadingFresh;
    private String error;

    private final Runnable podcastsChanged = new Runnable() {
        @Override
        public void run() {
            if (results == null) render();
        }
    };
    private final MusicPlayer.Listener playerListener = new MusicPlayer.Listener() {
        @Override
        public void changed() {
            if (content != null) refreshEpisodes(content);
        }
    };
    private final Runnable downloadsChanged = new Runnable() {
        @Override
        public void run() {
            if (content != null) refreshEpisodes(content);
        }
    };

    PhonePodcasts(PhoneUi ui) {
        this.ui = ui;
        content = new LinearLayout(ui.getContext());
        content.setOrientation(LinearLayout.VERTICAL);
    }

    private int dp(float v) {
        return PhoneKit.dp(ui.getContext(), v);
    }

    void onShow() {
        Podcasts.listeners.add(podcastsChanged);
        MusicPlayer.listen(playerListener);
        MusicDownloads.listeners.add(downloadsChanged);
    }

    void onHide() {
        Podcasts.listeners.remove(podcastsChanged);
        MusicPlayer.unlisten(playerListener);
        MusicDownloads.listeners.remove(downloadsChanged);
    }

    /** Looks for shows; an empty text brings the rows back. */
    void search(final String q) {
        if (q.length() > 0 && q.equals(lastQuery) && results != null && error == null) return;
        lastQuery = q;
        final int id = ++request;
        if (q.length() == 0) {
            results = null;
            searching = false;
            loadHome();
            return;
        }
        searching = true;
        results = new ArrayList<Show>();
        error = null;
        render();
        MusicNet.async(new MusicNet.Job<List<Show>>() {
            @Override
            public List<Show> run() throws Exception {
                return Podcasts.search(q);
            }
        }, new MusicNet.Done<List<Show>>() {
            @Override
            public void done(List<Show> v, Exception e) {
                if (id != request) return;
                searching = false;
                results = v != null ? v : new ArrayList<Show>();
                error = e != null ? "Couldn't reach the podcast directory. Check your connection." : null;
                render();
            }
        });
    }

    private void loadHome() {
        if (top == null && !loadingTop) {
            loadingTop = true;
            MusicNet.async(new MusicNet.Job<List<Show>>() {
                @Override
                public List<Show> run() throws Exception {
                    return Podcasts.top();
                }
            }, new MusicNet.Done<List<Show>>() {
                @Override
                public void done(List<Show> v, Exception e) {
                    loadingTop = false;
                    if (v != null && !v.isEmpty()) top = v;
                    render();
                }
            });
        }
        if (!loadingFresh && (fresh == null || System.currentTimeMillis() - freshAt > 30 * 60 * 1000L || freshFor != Podcasts.followed().size())) {
            loadingFresh = true;
            final int count = Podcasts.followed().size();
            MusicNet.async(new MusicNet.Job<List<Track>>() {
                @Override
                public List<Track> run() {
                    return Podcasts.newEpisodes(false);
                }
            }, new MusicNet.Done<List<Track>>() {
                @Override
                public void done(List<Track> v, Exception e) {
                    loadingFresh = false;
                    fresh = v;
                    freshAt = System.currentTimeMillis();
                    freshFor = count;
                    render();
                }
            });
        }
        render();
    }

    private static int freshFor = -1;

    private void render() {
        Context c = ui.getContext();
        content.removeAllViews();
        if (results != null) {
            if (!results.isEmpty()) {
                content.addView(PhoneUi.sectionTitle(c, "Shows"));
                for (Show s : results) content.addView(showRow(ui, s));
            } else if (searching) {
                content.addView(spinner(c));
            } else {
                content.addView(MusicKit.note(c, error != null ? error : "No shows found for “" + lastQuery + "”"));
            }
            return;
        }
        List<Track> going = Podcasts.inProgress();
        if (!going.isEmpty()) {
            content.addView(PhoneUi.sectionTitle(c, "Continue listening"));
            for (int i = 0; i < Math.min(5, going.size()); i++) content.addView(new EpisodeRow(ui, going.get(i), true));
        }
        List<Show> mine = Podcasts.followed();
        if (fresh != null && !fresh.isEmpty()) {
            content.addView(PhoneUi.sectionTitle(c, "New episodes"));
            for (int i = 0; i < Math.min(12, fresh.size()); i++) content.addView(new EpisodeRow(ui, fresh.get(i), true));
        } else if (loadingFresh && !mine.isEmpty()) {
            content.addView(PhoneUi.sectionTitle(c, "New episodes"));
            content.addView(spinner(c));
        }
        if (!mine.isEmpty()) content.addView(MusicKit.row(c, "Your shows", showTiles(ui, mine)));
        else content.addView(MusicKit.note(c, "Follow a show and its new episodes show up here. Podcasts are free: they come straight from each show's own feed."));
        if (top != null) content.addView(MusicKit.row(c, "Top podcasts", showTiles(ui, top)));
        else if (loadingTop) content.addView(spinner(c));
        else content.addView(MusicKit.note(c, "Couldn't load the top podcasts (no connection?). Search for a show to start."));
    }

    private View spinner(Context c) {
        LinearLayout box = new LinearLayout(c);
        box.setGravity(Gravity.CENTER);
        box.setPadding(0, dp(24), 0, dp(12));
        ProgressBar p = new ProgressBar(c);
        p.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(Theme.RED));
        box.addView(p, new LinearLayout.LayoutParams(dp(36), dp(36)));
        return box;
    }

    static void refreshEpisodes(android.view.ViewGroup g) {
        for (int i = 0; i < g.getChildCount(); i++) {
            View v = g.getChildAt(i);
            if (v instanceof EpisodeRow) ((EpisodeRow) v).refresh();
            else if (v instanceof android.view.ViewGroup) refreshEpisodes((android.view.ViewGroup) v);
        }
    }

    static List<View> showTiles(final PhoneUi ui, List<Show> list) {
        List<View> out = new ArrayList<View>();
        Context c = ui.getContext();
        for (final Show s : list) {
            MusicKit.Cover cv = new MusicKit.Cover(c, 128, false, s.title);
            cv.set(s.artworkURL);
            out.add(MusicKit.tile(c, cv, s.title, s.author, 128, new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    ui.push(new ShowPage(ui, s));
                }
            }, new View.OnLongClickListener() {
                @Override
                public boolean onLongClick(View v) {
                    showMenu(ui, s);
                    return true;
                }
            }));
        }
        return out;
    }

    static View showRow(final PhoneUi ui, final Show s) {
        Context c = ui.getContext();
        LinearLayout row = new LinearLayout(c);
        row.setGravity(Gravity.CENTER_VERTICAL);
        int p = PhoneKit.dp(c, 16);
        row.setPadding(p, PhoneKit.dp(c, 6), p, PhoneKit.dp(c, 6));
        row.setBackground(PhoneKit.pressable(null, 0));
        MusicKit.Cover cv = new MusicKit.Cover(c, 56, false, s.title);
        cv.set(s.artworkURL);
        LinearLayout.LayoutParams cl = new LinearLayout.LayoutParams(PhoneKit.dp(c, 56), PhoneKit.dp(c, 56));
        cl.rightMargin = PhoneKit.dp(c, 12);
        row.addView(cv, cl);
        LinearLayout text = new LinearLayout(c);
        text.setOrientation(LinearLayout.VERTICAL);
        TextView t = PhoneKit.text(c, s.title, 16, Color.WHITE, PhoneKit.REGULAR);
        t.setMaxLines(2);
        t.setEllipsize(TextUtils.TruncateAt.END);
        text.addView(t);
        text.addView(MusicKit.sub(c, s.author));
        row.addView(text, new LinearLayout.LayoutParams(0, -2, 1));
        if (Podcasts.isFollowed(s)) row.addView(PhoneKit.text(c, "Following", 13, PhoneKit.GRAY, PhoneKit.REGULAR));
        row.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                ui.push(new ShowPage(ui, s));
            }
        });
        row.setOnLongClickListener(new View.OnLongClickListener() {
            @Override
            public boolean onLongClick(View v) {
                showMenu(ui, s);
                return true;
            }
        });
        return row;
    }

    static void showMenu(final PhoneUi ui, final Show s) {
        final boolean on = Podcasts.isFollowed(s);
        new AlertDialog.Builder(ui.getContext(), android.R.style.Theme_DeviceDefault_Dialog_Alert).setTitle(s.title)
                .setItems(new String[]{on ? "Unfollow" : "Follow", "Open"}, new android.content.DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(android.content.DialogInterface d, int which) {
                        if (which == 0) {
                            Podcasts.setFollowed(s, !on);
                            ui.toast(on ? "Unfollowed" : "Following " + s.title);
                        } else {
                            ui.push(new ShowPage(ui, s));
                        }
                    }
                }).show();
    }

    static void episodeMenu(final PhoneUi ui, final Track t) {
        final List<String> labels = new ArrayList<String>();
        final List<Runnable> acts = new ArrayList<Runnable>();
        final boolean played = Podcasts.isPlayed(t);
        labels.add(played ? "Mark as not played" : "Mark as played");
        acts.add(new Runnable() {
            @Override
            public void run() {
                Podcasts.setPlayed(t, !played);
            }
        });
        labels.add("Play next");
        acts.add(new Runnable() {
            @Override
            public void run() {
                MusicPlayer.playNext(t);
                ui.toast("Plays next");
            }
        });
        labels.add("Add to queue");
        acts.add(new Runnable() {
            @Override
            public void run() {
                MusicPlayer.addToQueue(t);
                ui.toast("Added to the queue");
            }
        });
        if (com.codio.tv.BuildConfig.PHONE) {
            final MusicDownloads.Entry e = MusicDownloads.find(t);
            labels.add(e != null && !MusicDownloads.FAILED.equals(e.state) ? "Remove download" : "Download");
            acts.add(new Runnable() {
                @Override
                public void run() {
                    List<Track> one = new ArrayList<Track>();
                    one.add(t);
                    if (e != null && !MusicDownloads.FAILED.equals(e.state)) {
                        MusicDownloads.remove(one);
                        ui.toast("Download removed");
                    } else {
                        MusicDownloads.add(one);
                        ui.toast("Downloading. Find it in Music > Your music.");
                    }
                }
            });
        }
        final String notes = Podcasts.notes(t);
        if (notes != null) {
            labels.add("Episode notes");
            acts.add(new Runnable() {
                @Override
                public void run() {
                    new AlertDialog.Builder(ui.getContext(), android.R.style.Theme_DeviceDefault_Dialog_Alert).setTitle(t.title)
                            .setMessage(notes).setPositiveButton("Close", null).show();
                }
            });
        }
        final Show show = Podcasts.showOf(t);
        if (show != null && !(ui.top() instanceof ShowPage && ((ShowPage) ui.top()).show.id.equals(show.id))) {
            labels.add("Go to show");
            acts.add(new Runnable() {
                @Override
                public void run() {
                    ui.push(new ShowPage(ui, show));
                }
            });
        }
        new AlertDialog.Builder(ui.getContext(), android.R.style.Theme_DeviceDefault_Dialog_Alert).setTitle(t.title)
                .setItems(labels.toArray(new String[0]), new android.content.DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(android.content.DialogInterface d, int which) {
                        acts.get(which).run();
                    }
                }).show();
    }

    /** An episode in a list: cover (or not), title, date and length, how much is left, and a menu. Tap plays it. */
    static final class EpisodeRow extends LinearLayout {
        final Track track;
        private final TextView title, line;
        private final TextView saved;

        EpisodeRow(final PhoneUi ui, final Track t, boolean withCover) {
            super(ui.getContext());
            this.track = t;
            Context c = getContext();
            setGravity(Gravity.CENTER_VERTICAL);
            setPadding(PhoneKit.dp(c, 16), PhoneKit.dp(c, 8), PhoneKit.dp(c, 4), PhoneKit.dp(c, 8));
            setBackground(PhoneKit.pressable(null, 0));
            if (withCover) {
                MusicKit.Cover cv = new MusicKit.Cover(c, 52, false, t.artist);
                cv.set(t.artworkURL);
                LayoutParams lp = new LayoutParams(PhoneKit.dp(c, 52), PhoneKit.dp(c, 52));
                lp.rightMargin = PhoneKit.dp(c, 12);
                addView(cv, lp);
            }
            LinearLayout text = new LinearLayout(c);
            text.setOrientation(VERTICAL);
            if (withCover) text.addView(MusicKit.sub(c, t.artist));
            title = PhoneKit.text(c, t.title, 16, Color.WHITE, PhoneKit.SEMIBOLD);
            title.setMaxLines(2);
            title.setEllipsize(TextUtils.TruncateAt.END);
            text.addView(title);
            line = MusicKit.sub(c, "");
            text.addView(line);
            addView(text, new LayoutParams(0, -2, 1));
            saved = PhoneKit.text(c, "↓", 16, Theme.RED_SOFT, PhoneKit.BOLD);
            saved.setGravity(Gravity.CENTER);
            addView(saved, new LayoutParams(PhoneKit.dp(c, 22), -2));
            MusicIcons more = new MusicIcons(c, MusicIcons.MORE, PhoneKit.GRAY);
            more.setOnClickListener(new OnClickListener() {
                @Override
                public void onClick(View v) {
                    episodeMenu(ui, t);
                }
            });
            addView(more, new LayoutParams(PhoneKit.dp(c, 40), PhoneKit.dp(c, 40)));
            setOnClickListener(new OnClickListener() {
                @Override
                public void onClick(View v) {
                    Track now = MusicPlayer.current();
                    if (now != null && now.same(t)) {
                        MusicPlayer.toggle();
                        return;
                    }
                    List<Track> one = new ArrayList<Track>();
                    one.add(t);
                    MusicPlayer.playQueue(one, 0, false);
                }
            });
            setOnLongClickListener(new OnLongClickListener() {
                @Override
                public boolean onLongClick(View v) {
                    episodeMenu(ui, t);
                    return true;
                }
            });
            refresh();
        }

        void refresh() {
            Track now = MusicPlayer.current();
            boolean playingThis = now != null && now.same(track);
            boolean played = Podcasts.isPlayed(track);
            title.setTextColor(playingThis ? Theme.RED_SOFT : played ? Theme.TEXT_FAINT : Color.WHITE);
            String l = track.album == null ? "" : track.album;
            double f = Podcasts.fraction(track);
            if (played) l = (l.length() > 0 ? l + " · " : "") + "Played";
            else if (f > 0 && track.durationMs > 0) {
                long left = Math.max(1, Math.round((track.durationMs / 1000.0) * (1 - f) / 60));
                l = (l.length() > 0 ? l + " · " : "") + left + " min left";
            }
            if (playingThis) l = (MusicPlayer.playing() ? "Playing · " : "Paused · ") + l;
            line.setText(l);
            MusicDownloads.Entry e = MusicDownloads.find(track);
            saved.setVisibility(e == null || MusicDownloads.FAILED.equals(e.state) ? View.GONE : View.VISIBLE);
            if (e != null) saved.setTextColor(e.done() ? Theme.RED_SOFT : PhoneKit.GRAY);
        }
    }

    /** A show: its cover, Follow, Play latest, what it is about, and its episodes, newest first. */
    static final class ShowPage extends PhoneUi.Page {
        final Show show;
        private LinearLayout body;
        private List<Track> episodes = new ArrayList<Track>();
        private boolean loaded, failed, expanded;
        private int shown = 50;
        private final Runnable changed = new Runnable() {
            @Override
            public void run() {
                if (body != null && loaded) draw();
            }
        };
        private final MusicPlayer.Listener playerListener = new MusicPlayer.Listener() {
            @Override
            public void changed() {
                if (body != null) refreshEpisodes(body);
            }
        };
        private final Runnable downloadsChanged = new Runnable() {
            @Override
            public void run() {
                if (body != null) refreshEpisodes(body);
            }
        };

        ShowPage(PhoneUi ui, Show show) {
            super(ui);
            this.show = show;
        }

        @Override
        View build() {
            LinearLayout col = new LinearLayout(ctx());
            col.setOrientation(LinearLayout.VERTICAL);
            col.addView(ui.largeTitle("Podcast", true));
            ScrollView sv = new ScrollView(ctx());
            body = new LinearLayout(ctx());
            body.setOrientation(LinearLayout.VERTICAL);
            body.setPadding(0, 0, 0, dp(24));
            sv.addView(body);
            col.addView(sv, new LinearLayout.LayoutParams(-1, 0, 1));
            draw();
            MusicNet.async(new MusicNet.Job<Podcasts.Feed>() {
                @Override
                public Podcasts.Feed run() throws Exception {
                    return Podcasts.feed(show, false);
                }
            }, new MusicNet.Done<Podcasts.Feed>() {
                @Override
                public void done(Podcasts.Feed f, Exception e) {
                    loaded = true;
                    if (f == null) failed = true;
                    else {
                        episodes = f.episodes;
                        if (f.show.title.length() > 0) show.title = f.show.title;
                        if (f.show.author.length() > 0) show.author = f.show.author;
                        if (show.artworkURL == null) show.artworkURL = f.show.artworkURL;
                        show.description = f.show.description;
                    }
                    if (body != null) draw();
                }
            });
            return col;
        }

        @Override
        void onShow() {
            Podcasts.listeners.add(changed);
            MusicPlayer.listen(playerListener);
            MusicDownloads.listeners.add(downloadsChanged);
        }

        @Override
        void onHide() {
            Podcasts.listeners.remove(changed);
            MusicPlayer.unlisten(playerListener);
            MusicDownloads.listeners.remove(downloadsChanged);
        }

        private void draw() {
            Context c = ctx();
            body.removeAllViews();
            LinearLayout hero = new LinearLayout(c);
            hero.setPadding(dp(16), dp(4), dp(16), dp(8));
            MusicKit.Cover cover = new MusicKit.Cover(c, 132, false, show.title);
            cover.set(show.artworkURL);
            hero.addView(cover);
            LinearLayout side = new LinearLayout(c);
            side.setOrientation(LinearLayout.VERTICAL);
            side.setPadding(dp(14), 0, 0, 0);
            TextView t = PhoneKit.text(c, show.title, 20, Color.WHITE, PhoneKit.BOLD);
            t.setMaxLines(3);
            side.addView(t);
            String meta = show.author;
            if (loaded && !episodes.isEmpty()) meta += (meta.length() > 0 ? " · " : "") + episodes.size() + (episodes.size() == 1 ? " episode" : " episodes");
            TextView m = PhoneKit.text(c, meta, 14, Theme.TEXT_DIM, PhoneKit.REGULAR);
            m.setMaxLines(2);
            side.addView(m);
            hero.addView(side, new LinearLayout.LayoutParams(0, -2, 1));
            body.addView(hero);

            LinearLayout actions = new LinearLayout(c);
            actions.setPadding(dp(16), dp(6), dp(16), dp(8));
            final boolean on = Podcasts.isFollowed(show);
            TextView follow = PhoneKit.button(c, on ? "✓  Following" : "+  Follow", !on);
            follow.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    Podcasts.setFollowed(show, !on);
                    draw();
                }
            });
            actions.addView(follow);
            if (!episodes.isEmpty()) {
                TextView latest = PhoneKit.button(c, "▶  Latest", false);
                latest.setOnClickListener(new View.OnClickListener() {
                    @Override
                    public void onClick(View v) {
                        List<Track> one = new ArrayList<Track>();
                        one.add(episodes.get(0));
                        MusicPlayer.playQueue(one, 0, false);
                    }
                });
                LinearLayout.LayoutParams ll = new LinearLayout.LayoutParams(-2, -2);
                ll.leftMargin = dp(8);
                actions.addView(latest, ll);
            }
            body.addView(actions);

            if (show.description != null) {
                final TextView about = PhoneKit.text(c, show.description, 14, Theme.TEXT_DIM, PhoneKit.REGULAR);
                about.setPadding(dp(16), dp(2), dp(16), dp(8));
                about.setMaxLines(expanded ? 60 : 3);
                about.setEllipsize(TextUtils.TruncateAt.END);
                about.setOnClickListener(new View.OnClickListener() {
                    @Override
                    public void onClick(View v) {
                        expanded = !expanded;
                        about.setMaxLines(expanded ? 60 : 3);
                    }
                });
                body.addView(about);
            }
            if (!loaded) {
                LinearLayout box = new LinearLayout(c);
                box.setGravity(Gravity.CENTER);
                box.setPadding(0, dp(30), 0, 0);
                ProgressBar p = new ProgressBar(c);
                p.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(Theme.RED));
                box.addView(p, new LinearLayout.LayoutParams(dp(40), dp(40)));
                body.addView(box);
                return;
            }
            if (failed) {
                body.addView(MusicKit.note(c, "Couldn't load this show's episodes. Check your connection and try again."));
                return;
            }
            body.addView(PhoneUi.sectionTitle(c, "Episodes"));
            if (episodes.isEmpty()) body.addView(MusicKit.note(c, "This show has no episodes to play."));
            for (int i = 0; i < Math.min(shown, episodes.size()); i++) body.addView(new EpisodeRow(ui, episodes.get(i), false));
            if (episodes.size() > shown) {
                TextView more = PhoneKit.link(c, "Show more episodes", Theme.RED);
                more.setPadding(dp(16), dp(10), dp(16), dp(10));
                more.setOnClickListener(new View.OnClickListener() {
                    @Override
                    public void onClick(View v) {
                        shown += 100;
                        draw();
                    }
                });
                body.addView(more);
            }
        }
    }
}
