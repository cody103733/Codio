package com.codio.tv.ui;

import android.content.Context;
import android.graphics.Color;
import android.os.Handler;
import android.os.Looper;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import com.codio.tv.music.Addons;
import com.codio.tv.music.DailyMix;
import com.codio.tv.music.ListenBrainz;
import com.codio.tv.music.Discovery;
import com.codio.tv.music.Model.Addon;
import com.codio.tv.music.Model.Album;
import com.codio.tv.music.Model.Artist;
import com.codio.tv.music.Model.Results;
import com.codio.tv.music.Model.Track;
import com.codio.tv.music.MusicBrainz;
import com.codio.tv.music.MusicNet;
import com.codio.tv.music.MusicDownloads;
import com.codio.tv.music.MusicPlayer;
import com.codio.tv.music.Picks;
import com.codio.tv.music.Taste;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * The Music tab: a search field and four parts (DESIGN.md "Music sections"): For you (rows made from your taste), Browse
 * (popular, new, the charts and your music addons' rows), Your music (downloads and hearts) and Podcasts. Searching shows
 * artists, albums and songs as each source answers, or podcast shows. The same rows as Codio for Windows.
 */
final class PhoneMusic extends PhoneUi.Page {
    private final Handler h = new Handler(Looper.getMainLooper());
    private EditText box;
    private LinearLayout content;
    private ScrollView scroll;
    private ProgressBar spin;
    private int request = 0;
    private static String lastQuery = "";

    // What the home rows are made from (filled in as each call answers).
    private int homeGen = 0;
    private List<Album> albums, freshAll, chartFresh;
    // Genre charts by Apple genre id (Music settings > Genre charts picks which).
    private final java.util.Map<String, List<Track>> genres = new java.util.HashMap<>();
    private List<Track> songs, mixRaw;
    private List<Artist> artists;
    private List<Album> more;
    private List<List<Artist>> sims = new ArrayList<>();
    private List<Taste.Seed> seeds = new ArrayList<>();
    private List<Addons.CatalogRow> catalogs = new ArrayList<>();
    private Results results;
    /** What fits the words as a mood; null when they are a name. */
    private Picks.Mood mood;
    private boolean searching;
    // Each part's rows are asked for the first time it is opened.
    private boolean loadedYou, loadedBrowse;
    private PhoneKit.Segmented parts, kinds;
    private PhonePodcasts podcasts;
    /** While searching: look for podcasts instead of songs. Starts from the part you were on. */
    private static boolean findPodcasts;

    private final Runnable tasteChanged = new Runnable() {
        @Override
        public void run() {
            if (results == null) {
                if (MusicSections.current() == MusicSections.FOR_YOU) Picks.load(draw);
                renderSoon();
            } else if (content != null) MusicKit.refreshRows(content);
        }
    };
    private final Addons.Changed addonsChanged = new Addons.Changed() {
        @Override
        public void changed() {
            h.post(new Runnable() {
                @Override
                public void run() {
                    if (content != null && results == null) {
                        if (loadedBrowse) loadCatalogs();
                        renderSoon();
                    }
                }
            });
        }
    };
    private String chartPicks;
    private String downloadsSig = "";
    private final Runnable downloadsChanged = new Runnable() {
        @Override
        public void run() {
            // progress ticks come often: only a finished song or a new status redraws the page
            String sig = MusicKit.downloadStatus() + "|" + MusicDownloads.doneTracks().size();
            if (sig.equals(downloadsSig)) {
                if (content != null) MusicKit.refreshRows(content);
                return;
            }
            downloadsSig = sig;
            if (results == null) renderSoon();
            else if (content != null) MusicKit.refreshRows(content);
        }
    };
    private final MusicPlayer.Listener playerListener = new MusicPlayer.Listener() {
        @Override
        public void changed() {
            if (content != null) MusicKit.refreshRows(content);
        }
    };

    PhoneMusic(PhoneUi ui) {
        super(ui);
    }

    @Override
    View build() {
        LinearLayout col = new LinearLayout(ctx());
        col.setOrientation(LinearLayout.VERTICAL);
        col.addView(ui.largeTitle(Menus.label("tabs", "music"), false));

        LinearLayout bar = new LinearLayout(ctx());
        bar.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout field = new LinearLayout(ctx());
        field.setGravity(Gravity.CENTER_VERTICAL);
        field.setPadding(dp(8), 0, dp(8), 0);
        field.setBackground(PhoneKit.round(PhoneKit.GROUPED, dp(10)));
        field.addView(new PhoneSearch.Magnifier(ctx()), new LinearLayout.LayoutParams(dp(22), dp(22)));
        box = new EditText(ctx());
        box.setHint("Artists, albums, songs or a mood");
        box.setHintTextColor(PhoneKit.GRAY);
        box.setTextColor(Color.WHITE);
        box.setTextSize(17);
        box.setTypeface(PhoneKit.face(PhoneKit.REGULAR));
        box.setSingleLine(true);
        box.setBackground(null);
        box.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        box.setImeOptions(EditorInfo.IME_ACTION_SEARCH);
        box.setPadding(dp(6), 0, dp(4), 0);
        field.addView(box, new LinearLayout.LayoutParams(0, -1, 1));
        bar.addView(field, new LinearLayout.LayoutParams(0, dp(36), 1));
        MusicIcons settings = new MusicIcons(ctx(), MusicIcons.SLIDERS, Theme.RED);
        settings.setPadding(0, 0, 0, 0);
        settings.setContentDescription("Music settings");
        settings.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                ui.push(new PhoneMusicAddons(ui));
            }
        });
        LinearLayout.LayoutParams sl = new LinearLayout.LayoutParams(dp(24), dp(36));
        sl.leftMargin = dp(14);
        bar.addView(settings, sl);
        LinearLayout.LayoutParams bl = new LinearLayout.LayoutParams(-1, -2);
        bl.setMargins(dp(16), 0, dp(16), dp(10));
        col.addView(bar, bl);

        parts = new PhoneKit.Segmented(ctx(), MusicSections.LABELS, MusicSections.position(MusicSections.current()));
        parts.setListener(new PhoneKit.Segmented.Listener() {
            @Override
            public void picked(int index) {
                if (index < MusicSections.ORDER.length) openPart(MusicSections.ORDER[index]);
            }
        });
        LinearLayout.LayoutParams pl = new LinearLayout.LayoutParams(-1, -2);
        pl.setMargins(dp(16), 0, dp(16), dp(6));
        col.addView(parts, pl);
        kinds = new PhoneKit.Segmented(ctx(), new String[]{"Music", "Podcasts"}, findPodcasts ? 1 : 0);
        kinds.setListener(new PhoneKit.Segmented.Listener() {
            @Override
            public void picked(int index) {
                findPodcasts = index == 1;
                h.removeCallbacks(run);
                run.run();
            }
        });
        LinearLayout.LayoutParams kl = new LinearLayout.LayoutParams(-1, -2);
        kl.setMargins(dp(16), 0, dp(16), dp(6));
        col.addView(kinds, kl);

        scroll = new ScrollView(ctx());
        scroll.setFillViewport(true);
        content = new LinearLayout(ctx());
        content.setOrientation(LinearLayout.VERTICAL);
        podcasts = new PhonePodcasts(ui);
        LinearLayout both = new LinearLayout(ctx());
        both.setOrientation(LinearLayout.VERTICAL);
        both.setPadding(0, 0, 0, dp(24));
        both.addView(content, new LinearLayout.LayoutParams(-1, -2));
        both.addView(podcasts.content, new LinearLayout.LayoutParams(-1, -2));
        scroll.addView(both, new ScrollView.LayoutParams(-1, -2));
        col.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));

        box.setText(lastQuery);
        box.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int a, int b, int c) {
            }

            @Override
            public void onTextChanged(CharSequence s, int a, int b, int c) {
            }

            @Override
            public void afterTextChanged(Editable s) {
                h.removeCallbacks(run);
                h.postDelayed(run, 350);
            }
        });
        box.setOnEditorActionListener(new TextView.OnEditorActionListener() {
            @Override
            public boolean onEditorAction(TextView v, int id, KeyEvent e) {
                h.removeCallbacks(run);
                run.run();
                keyboard(false);
                return true;
            }
        });
        return col;
    }

    /** Another part of Music (a MusicSections number): its rows from the top. */
    private void openPart(int section) {
        MusicSections.set(section);
        scroll.scrollTo(0, 0);
        search("");
    }

    /** Shows the songs or the podcasts, and the right choice above them (the parts, or what to search for). */
    private void arrange() {
        boolean typing = lastQuery.length() > 0;
        if (!typing) findPodcasts = MusicSections.current() == MusicSections.PODCASTS;
        parts.setVisibility(typing ? View.GONE : View.VISIBLE);
        kinds.setVisibility(typing ? View.VISIBLE : View.GONE);
        kinds.select(findPodcasts ? 1 : 0);
        box.setHint(findPodcasts ? "Search podcasts" : "Artists, albums, songs or a mood");
        content.setVisibility(findPodcasts ? View.GONE : View.VISIBLE);
        podcasts.content.setVisibility(findPodcasts ? View.VISIBLE : View.GONE);
    }

    @Override
    void onShow() {
        Taste.listeners.add(tasteChanged);
        ListenBrainz.listeners.add(accountChanged);
        Addons.listen(addonsChanged);
        MusicPlayer.listen(playerListener);
        MusicDownloads.listeners.add(downloadsChanged);
        podcasts.onShow();
        // The first time, or back from Music settings with other charts picked (Browse loads again).
        String picks = MusicNet.chartGenres() + "|" + Discovery.chartSource();
        if (!picks.equals(chartPicks)) {
            chartPicks = picks;
            loadedBrowse = false;
            if (results == null) search(lastQuery);
        } else if (findPodcasts && lastQuery.length() == 0) podcasts.search("");
    }

    @Override
    void onHide() {
        Taste.listeners.remove(tasteChanged);
        ListenBrainz.listeners.remove(accountChanged);
        Addons.unlisten(addonsChanged);
        MusicPlayer.unlisten(playerListener);
        MusicDownloads.listeners.remove(downloadsChanged);
        podcasts.onHide();
        keyboard(false);
    }

    private void keyboard(boolean show) {
        InputMethodManager imm = (InputMethodManager) ctx().getSystemService(Context.INPUT_METHOD_SERVICE);
        if (imm == null) return;
        if (show) imm.showSoftInput(box, InputMethodManager.SHOW_IMPLICIT);
        else imm.hideSoftInputFromWindow(box.getWindowToken(), 0);
    }

    // ------------------------------------------------------------------ search

    private final Runnable run = new Runnable() {
        @Override
        public void run() {
            search(box.getText().toString().trim());
        }
    };

    private void search(final String q) {
        lastQuery = q;
        final int id = ++request;
        arrange();
        if (q.length() == 0 || findPodcasts) {
            results = null;
            mood = null;
            searching = false;
            if (findPodcasts) podcasts.search(q);
            else loadPart();
            return;
        }
        searching = true;
        results = new Results();
        mood = null;
        render();
        final org.json.JSONArray hidden = Picks.hidden();
        MusicNet.async(new MusicNet.Job<Picks.Mood>() {
            @Override
            public Picks.Mood run() {
                return Picks.mood(q, hidden);
            }
        }, new MusicNet.Done<Picks.Mood>() {
            @Override
            public void done(Picks.Mood v, Exception e) {
                if (id != request || v == null) return;
                mood = v;
                render();
            }
        });
        final List<Results> fromAddons = new ArrayList<>();
        final Results[] mb = {new Results()};
        final Runnable show = new Runnable() {
            @Override
            public void run() {
                if (id != request) return;
                Results r = new Results();
                synchronized (fromAddons) {
                    r.artists.addAll(mb[0].artists);
                    r.albums.addAll(mb[0].albums);
                    r.tracks.addAll(mb[0].tracks);
                    for (Results a : fromAddons) {
                        r.artists.addAll(a.artists);
                        r.albums.addAll(a.albums);
                        r.tracks.addAll(a.tracks);
                    }
                }
                results = r;
                render();
            }
        };
        MusicNet.POOL.execute(new Runnable() {
            @Override
            public void run() {
                MusicBrainz.search(q, new MusicBrainz.Partial() {
                    @Override
                    public void part(Results snapshot) {
                        mb[0] = snapshot;
                        MusicNet.MAIN.post(show);
                    }
                });
                MusicNet.MAIN.post(new Runnable() {
                    @Override
                    public void run() {
                        if (id == request) {
                            searching = false;
                            render();
                        }
                    }
                });
            }
        });
        for (final Addon a : Addons.load()) {
            if (!a.has("search")) continue;
            MusicNet.POOL.execute(new Runnable() {
                @Override
                public void run() {
                    try {
                        Results r = Addons.search(a, q);
                        synchronized (fromAddons) {
                            fromAddons.add(r);
                        }
                        MusicNet.MAIN.post(show);
                    } catch (Exception ignored) {
                    }
                }
            });
        }
    }

    // ------------------------------------------------------------------ home data

    /** Asks for the rows of the part that is open (once each, while this page is up) and shows them. */
    private void loadPart() {
        int part = MusicSections.current();
        if (homeGen == 0) {
            homeGen = 1;
            mixRaw = DailyMix.saved();
            seeds = Taste.topSeeds(5);
            for (int i = 0; i < seeds.size(); i++) sims.add(null);
            // Artists like your favorites: For you shows them, Browse puts their music first.
            for (int i = 0; i < seeds.size(); i++) {
                final String id = seeds.get(i).id;
                fetch(homeGen, new MusicNet.Job<Object>() {
                    @Override
                    public Object run() {
                        return Discovery.similarArtists(id);
                    }
                }, 10 + i);
            }
        }
        if (part == MusicSections.FOR_YOU) {
            Picks.load(draw);
            if (!loadedYou) loadYou(homeGen);
            loadedYou = true;
            startMix(homeGen);
        } else if (part == MusicSections.BROWSE) {
            if (!loadedBrowse) loadBrowse(homeGen);
            loadedBrowse = true;
        }
        render();
    }

    private void loadYou(final int gen) {
        fetch(gen, new MusicNet.Job<Object>() {
            @Override
            public Object run() {
                return Discovery.newReleases();
            }
        }, 1);
        if (!seeds.isEmpty()) {
            final String first = seeds.get(0).id;
            fetch(gen, new MusicNet.Job<Object>() {
                @Override
                public Object run() {
                    return Discovery.moreFrom(first);
                }
            }, 4);
        }
    }

    private void loadBrowse(final int gen) {
        fetch(gen, new MusicNet.Job<Object>() {
            @Override
            public Object run() {
                return Discovery.chartNewReleases();
            }
        }, 5);
        fetch(gen, new MusicNet.Job<Object>() {
            @Override
            public Object run() {
                return Discovery.popularAlbums();
            }
        }, 0);
        fetch(gen, new MusicNet.Job<Object>() {
            @Override
            public Object run() {
                return Discovery.popularArtists();
            }
        }, 3);
        fetch(gen, new MusicNet.Job<Object>() {
            @Override
            public Object run() {
                return Discovery.popularSongs();
            }
        }, 2);
        loadCatalogs();
        genres.clear();
        for (final String g : MusicNet.chartGenres()) {
            MusicNet.async(new MusicNet.Job<List<Track>>() {
                @Override
                public List<Track> run() {
                    return Discovery.genreSongs(g);
                }
            }, new MusicNet.Done<List<Track>>() {
                @Override
                public void done(List<Track> v, Exception e) {
                    if (gen != homeGen || v == null || v.isEmpty()) return;
                    genres.put(g, v);
                    renderSoon();
                }
            });
        }
    }

    private void loadCatalogs() {
        final int gen = homeGen;
        final List<Addon> list = Addons.load();
        MusicNet.async(new MusicNet.Job<List<Addons.CatalogRow>>() {
            @Override
            public List<Addons.CatalogRow> run() {
                return Addons.loadCatalogs(list);
            }
        }, new MusicNet.Done<List<Addons.CatalogRow>>() {
            @Override
            public void done(List<Addons.CatalogRow> rows, Exception e) {
                if (gen != homeGen || rows == null) return;
                catalogs = rows;
                renderSoon();
            }
        });
    }

    @SuppressWarnings("unchecked")
    private void fetch(final int gen, final MusicNet.Job<Object> job, final int slot) {
        MusicNet.async(job, new MusicNet.Done<Object>() {
            @Override
            public void done(Object v, Exception e) {
                if (gen != homeGen) return;
                List<Object> list = v instanceof List ? (List<Object>) v : new ArrayList<Object>();
                switch (slot) {
                    case 0:
                        albums = (List<Album>) (List<?>) list;
                        break;
                    case 1:
                        freshAll = (List<Album>) (List<?>) list;
                        break;
                    case 2:
                        songs = (List<Track>) (List<?>) list;
                        break;
                    case 3:
                        artists = (List<Artist>) (List<?>) list;
                        break;
                    case 4:
                        more = (List<Album>) (List<?>) list;
                        break;
                    case 5:
                        chartFresh = (List<Album>) (List<?>) list;
                        break;
                    default:
                        if (slot - 10 < sims.size()) sims.set(slot - 10, (List<Artist>) (List<?>) list);
                        startMix(gen);
                        break;
                }
                renderSoon();
            }
        });
    }

    private String mixKey = "";

    /**
     * Daily mix: 50 to 100 songs from your ListenBrainz Daily Jams, your artists, artists like them and your hearts (see
     * DailyMix). Built again when the day, your favorites or your ListenBrainz account change; today's order is kept.
     */
    private void startMix(final int gen) {
        if (MusicSections.current() != MusicSections.FOR_YOU || sims.contains(null)) return;
        List<List<Artist>> lists = new ArrayList<>();
        for (List<Artist> l : sims) lists.add(l == null ? new ArrayList<Artist>() : l);
        final List<Artist> like = Taste.mergeSimilar(seeds, lists);
        final List<Taste.Seed> mine = Taste.topSeeds(8);
        ListenBrainz.Account account = ListenBrainz.account();
        final String user = account != null ? account.user : null;
        if (mine.isEmpty() && user == null) return;
        final List<Track> liked = new ArrayList<>(Taste.likedTracks());
        StringBuilder k = new StringBuilder(DailyMix.today());
        for (Taste.Seed s : mine) k.append(',').append(s.id);
        for (Artist x : like) k.append(',').append(x.id);
        k.append('|').append(user).append('|').append(account != null ? account.lastSync / (3 * 3600 * 1000L) : 0).append('|').append(liked.size());
        if (k.toString().equals(mixKey)) return;
        mixKey = k.toString();
        final DailyMix.Hidden hidden = DailyMix.Hidden.now();
        MusicNet.async(new MusicNet.Job<List<Track>>() {
            @Override
            public List<Track> run() {
                return DailyMix.build(mine, like, liked, user, hidden);
            }
        }, new MusicNet.Done<List<Track>>() {
            @Override
            public void done(List<Track> v, Exception e) {
                if (v == null || v.isEmpty() || gen != homeGen) return;
                mixRaw = v;
                renderSoon();
            }
        });
    }

    private final Runnable accountChanged = new Runnable() {
        @Override
        public void run() {
            if (results == null) startMix(homeGen);
        }
    };

    // ------------------------------------------------------------------ drawing

    private final Runnable draw = new Runnable() {
        @Override
        public void run() {
            render();
        }
    };

    private void renderSoon() {
        h.removeCallbacks(draw);
        h.postDelayed(draw, 120);
    }

    private void render() {
        if (content == null) return;
        h.removeCallbacks(draw);
        Context c = ctx();
        content.removeAllViews();
        if (results != null) {
            renderResults(c);
            return;
        }
        if (Addons.load().isEmpty()) {
            TextView t = MusicKit.note(c, "Search works now. To play songs, add a music addon first.");
            content.addView(t);
            TextView add = PhoneKit.link(c, "Add one", Theme.RED);
            add.setPadding(dp(16), dp(2), dp(16), dp(10));
            add.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    ui.push(new PhoneMusicAddons(ui));
                }
            });
            content.addView(add);
        }
        int part = MusicSections.current();
        if (part == MusicSections.FOR_YOU) renderForYou(c);
        else if (part == MusicSections.BROWSE) renderBrowse(c);
        else if (part == MusicSections.YOURS) renderYours(c);
    }

    /** Artists like your favorites, put together. */
    private List<Artist> similar() {
        List<List<Artist>> lists = new ArrayList<>();
        for (List<Artist> l : sims) lists.add(l == null ? new ArrayList<Artist>() : l);
        return Taste.mergeSimilar(seeds, lists);
    }

    /** Artists you like and ones like them: popular and new rows lead with their music. */
    private Set<String> likedIds(List<Artist> similar) {
        Set<String> liked = new HashSet<>();
        for (Taste.Seed s : seeds) liked.add(s.id);
        for (Artist a : Taste.likedArtists()) liked.add(a.id);
        for (Artist a : similar) liked.add(a.id);
        return liked;
    }

    private void renderForYou(Context c) {
        int before = content.getChildCount();
        List<Artist> merged = similar();
        Set<String> liked = likedIds(merged);
        addTracks(c, "Daily mix", mixRaw == null ? new ArrayList<Track>() : Taste.visibleTracks(mixRaw), true);
        addTracks(c, "Recently played", Taste.visibleTracks(MusicPlayer.recent()), false);
        // Picked from everything you play and heart together; the rows from similar artists stand in while there is no music data.
        List<Picks.Row> picks = Picks.rows();
        if (!picks.isEmpty()) addPicks(c, picks.subList(0, 1));
        else if (!seeds.isEmpty()) addArtists(c, "Because you played " + seeds.get(0).name, sims.get(0));
        if (!seeds.isEmpty() && more != null) addAlbums(c, "More from " + seeds.get(0).name, Taste.visibleAlbums(more));
        List<Album> forYou = new ArrayList<>();
        for (Album a : Taste.visibleAlbums(freshAll == null ? new ArrayList<Album>() : freshAll)) {
            if (a.artistMbid != null && liked.contains(a.artistMbid) && forYou.size() < 24) forYou.add(a);
        }
        addAlbums(c, "New from artists you like", forYou);
        if (!picks.isEmpty()) addPicks(c, picks.subList(1, picks.size()));
        else {
            if (seeds.size() > 1) addArtists(c, "Because you played " + seeds.get(1).name, sims.get(1));
            addArtists(c, "Similar to your favorites", merged);
        }
        boolean nothing = content.getChildCount() == before;
        if (seeds.isEmpty()) content.addView(MusicKit.note(c, "Play and heart songs, and this page starts to fit you: daily mixes, artists like the ones you play, new releases from them."));
        else if (nothing && sims.contains(null)) content.addView(spinner(c));
        else if (nothing) content.addView(MusicKit.note(c, "Couldn't load music suggestions. Check your connection, or search above."));
        if (nothing && seeds.isEmpty()) {
            TextView go = PhoneKit.link(c, "Browse the charts", Theme.RED);
            go.setPadding(dp(16), dp(2), dp(16), dp(10));
            go.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    parts.select(MusicSections.position(MusicSections.BROWSE));
                    openPart(MusicSections.BROWSE);
                }
            });
            content.addView(go);
        }
    }

    private void renderYours(Context c) {
        int before = content.getChildCount();
        downloadsSig = MusicKit.downloadStatus() + "|" + MusicDownloads.doneTracks().size();
        LinearLayout saved = MusicKit.downloadsRow(ui);
        if (saved != null) content.addView(saved);
        addTracks(c, "Liked songs", new ArrayList<>(Taste.likedTracks()), true);
        addAlbums(c, "Liked albums", new ArrayList<>(Taste.likedAlbums()));
        addArtists(c, "Liked artists", new ArrayList<>(Taste.likedArtists()));
        if (content.getChildCount() == before) content.addView(MusicKit.note(c, "Songs, albums and artists you heart are kept here, and so are the songs you download."));
    }

    private void renderBrowse(Context c) {
        int before = content.getChildCount();
        Set<String> liked = likedIds(similar());
        addAlbums(c, "New releases", favor(chartFresh, liked, 30));
        addAlbums(c, "Popular right now", favor(albums, liked, 100));
        addArtists(c, "Popular artists", artists);
        List<Track> top = Taste.visibleTracks(songs == null ? new ArrayList<Track>() : songs);
        if (!top.isEmpty()) {
            String credit = Discovery.appleMusicUrl(top.get(0)) != null ? "Chart from Apple Music" : "lastfm".equals(Discovery.chartSource()) ? "Chart data from Last.fm" : null;
            content.addView(MusicKit.chartRow(ui, "Top 100", "top", top, credit));
        }
        for (String g : MusicNet.chartGenres()) {
            List<Track> l = genres.get(g);
            if (l == null) continue;
            l = Taste.visibleTracks(l);
            if (!l.isEmpty()) content.addView(MusicKit.chartRow(ui, Discovery.chartTitle(g), g, l, "Chart from Apple Music"));
        }
        for (Addons.CatalogRow row : catalogs) {
            List<View> tiles = new ArrayList<>();
            if ("album".equals(row.type)) {
                for (Object o : row.items) tiles.add(MusicKit.albumTile(ui, (Album) o));
            } else if ("artist".equals(row.type)) {
                for (Object o : row.items) tiles.add(MusicKit.artistTile(ui, (Artist) o));
            } else {
                List<Track> ts = new ArrayList<>();
                for (Object o : row.items) ts.add((Track) o);
                tiles = MusicKit.trackTiles(ui, ts, false);
            }
            if (!tiles.isEmpty()) content.addView(MusicKit.row(c, row.name, tiles));
        }
        if (albums == null && chartFresh == null && songs == null && artists == null) content.addView(spinner(c));
        else if (content.getChildCount() == before) content.addView(MusicKit.note(c, "Couldn't load music suggestions. Check your connection, or search above."));
    }

    private View spinner(Context c) {
        ProgressBar p = new ProgressBar(c);
        p.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(Theme.RED));
        LinearLayout box = new LinearLayout(c);
        box.setGravity(Gravity.CENTER);
        box.setPadding(0, dp(40), 0, 0);
        box.addView(p, new LinearLayout.LayoutParams(dp(40), dp(40)));
        return box;
    }

    private List<Album> favor(List<Album> list, Set<String> liked, int max) {
        List<Album> visible = Taste.visibleAlbums(list == null ? new ArrayList<Album>() : list);
        List<Album> out = new ArrayList<>();
        for (Album a : visible) if (a.artistMbid != null && liked.contains(a.artistMbid)) out.add(a);
        for (Album a : visible) if (!(a.artistMbid != null && liked.contains(a.artistMbid))) out.add(a);
        return out.size() > max ? new ArrayList<>(out.subList(0, max)) : out;
    }

    /** whole: your own list, a tap plays it from there; else a tap plays that song and then songs like it. */
    private void addTracks(Context c, String heading, List<Track> list, boolean whole) {
        if (list == null || list.isEmpty()) return;
        content.addView(MusicKit.row(c, heading, MusicKit.trackTiles(ui, list, whole)));
    }

    private void addAlbums(Context c, String heading, List<Album> list) {
        if (list == null || list.isEmpty()) return;
        content.addView(MusicKit.row(c, heading, MusicKit.albumTiles(ui, list)));
    }

    private void addPicks(Context c, List<Picks.Row> rows) {
        for (Picks.Row r : rows) {
            if (r.albums != null) addAlbums(c, r.title, Taste.visibleAlbums(r.albums));
            else addArtists(c, r.title, r.artists);
        }
    }

    private void addArtists(Context c, String heading, List<Artist> list) {
        if (list == null) return;
        list = Taste.visibleArtists(list);
        if (list.isEmpty()) return;
        content.addView(MusicKit.row(c, heading, MusicKit.artistTiles(ui, list)));
    }

    private void renderResults(Context c) {
        content.removeAllViews();
        if (mood != null && mood.first) addPicks(c, mood.rows);
        if (searching && results.size() == 0) {
            content.addView(spinner(c));
            return;
        }
        if (!searching && results.size() == 0) {
            if (mood != null) {
                if (!mood.first) addPicks(c, mood.rows);
                return;
            }
            content.addView(MusicKit.note(c, "Nothing found for “" + lastQuery + "”."));
            return;
        }
        if (Addons.load().isEmpty()) content.addView(MusicKit.note(c, "To play songs, add a music addon first (Music settings, top right)."));
        List<Artist> ar = Taste.visibleArtists(results.artists);
        if (!ar.isEmpty()) content.addView(MusicKit.row(c, "Artists", MusicKit.artistTiles(ui, ar)));
        List<Album> al = Taste.visibleAlbums(results.albums);
        if (!al.isEmpty()) content.addView(MusicKit.row(c, "Albums", MusicKit.albumTiles(ui, al)));
        List<Track> ts = Taste.visibleTracks(results.tracks);
        if (!ts.isEmpty()) {
            content.addView(PhoneUi.sectionTitle(c, "Songs"));
            MusicKit.trackList(ui, content, ts, false, MusicKit.oneSong(ts));
        }
        if (mood != null && !mood.first) addPicks(c, mood.rows);
    }
}
