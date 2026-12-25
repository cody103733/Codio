package com.codio.tv.ui;

import com.codio.tv.music.Addons;
import com.codio.tv.music.DailyMix;
import com.codio.tv.music.Discovery;
import com.codio.tv.music.ListenBrainz;
import com.codio.tv.music.Model;
import com.codio.tv.music.MusicNet;
import com.codio.tv.music.MusicPlayer;
import com.codio.tv.music.Picks;
import com.codio.tv.music.Taste;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * The Music home, in four parts (DESIGN.md "Music sections"): For you (made from what you play, heart and hide), Browse
 * (new, popular, the charts and your music addons' rows), Your music (what you hearted) and Podcasts. The same rows, in
 * the same order, as Music on Codio for Windows.
 */
final class MusicScreen extends MusicPage {
    // What was loaded is kept while the app runs, so coming back to Music is instant.
    private static List<Model.Album> popular, fresh, chartFresh, more;
    private static List<Model.Track> songs, mixRaw;
    private static List<Model.Artist> artists;
    private static List<Addons.CatalogRow> catalogs;
    private static final List<List<Model.Artist>> sims = new ArrayList<List<Model.Artist>>();
    private static String seedKey = "", mixKey = "", catalogKey = null;
    private static long loadedAt, freshAt;
    // Genre charts by Apple genre id, and the ones being asked for.
    private static final java.util.Map<String, List<Model.Track>> genreSongs = new java.util.HashMap<String, List<Model.Track>>();
    private static final Set<String> genreAsked = new HashSet<String>();

    private List<Taste.Seed> seeds = new ArrayList<Taste.Seed>();
    private List<Model.Artist> merged = new ArrayList<Model.Artist>();
    private int pending;
    private final PodcastRows podcasts = new PodcastRows(new Runnable() {
        @Override
        public void run() {
            if (MusicSections.current() == MusicSections.PODCASTS) rebuild();
        }
    });
    private final Runnable podcastsChanged = new Runnable() {
        @Override
        public void run() {
            if (MusicSections.current() == MusicSections.PODCASTS) rebuild();
        }
    };

    MusicScreen(TvView tv) {
        super(tv, true);
        headFocus = Math.max(0, MusicSections.position(MusicSections.current()));
        rebuild();
    }

    @Override
    void onShow() {
        if (nav != null) nav.focus = nav.current;
        com.codio.tv.music.Podcasts.listeners.add(podcastsChanged);
        rebuild();
    }

    @Override
    void onHide() {
        com.codio.tv.music.Podcasts.listeners.remove(podcastsChanged);
    }

    /** The four parts first, then Search and Music settings (Now playing last, so nothing moves when it shows up). */
    @Override
    List<String> buttons() {
        List<String> b = new ArrayList<String>(java.util.Arrays.asList(MusicSections.LABELS));
        b.add(MusicSections.current() == MusicSections.PODCASTS ? "Search podcasts" : "Search");
        b.add("Music settings");
        if (MusicPlayer.hasQueue()) b.add("Now playing");
        return b;
    }

    @Override
    boolean chosen(int index) {
        return index == MusicSections.position(MusicSections.current());
    }

    @Override
    float gapAfter(int index) {
        return index == MusicSections.LABELS.length - 1 ? 40 : 0;
    }

    @Override
    void button(int index) {
        int tool = index - MusicSections.LABELS.length;
        if (tool < 0) {
            MusicSections.set(MusicSections.ORDER[index]);
            rebuild();
        } else if (tool == 0) {
            tv.push(MusicSections.current() == MusicSections.PODCASTS ? new PodcastSearchScreen(tv) : new MusicSearchScreen(tv));
        } else if (tool == 1) tv.push(new MusicSettingsScreen(tv));
        else tv.push(new MusicNowScreen(tv));
    }

    @Override
    String note() {
        int part = MusicSections.current();
        if (part == MusicSections.PODCASTS) {
            return com.codio.tv.music.Podcasts.followed().isEmpty() ? "Follow a show and its new episodes show up here. Podcasts are free: they come straight from each show's own feed." : null;
        }
        if (part == MusicSections.YOURS && strips.isEmpty()) return "Hold OK on a song, an album or an artist and pick Heart: it is kept here.";
        if (Addons.load().isEmpty()) return "Search works now. To play songs, add a music addon first, in Music settings.";
        if (part == MusicSections.YOURS) return null;
        if (part == MusicSections.BROWSE) return pending == 0 && strips.isEmpty() ? "Couldn't load the charts right now (no connection?). Search for an artist, an album or a song to start." : null;
        if (pending == 0 && seeds.isEmpty()) return "Play and heart songs, and this page starts to fit you: daily mixes, artists like the ones you play, new releases from them.";
        return null;
    }

    private interface Got<T> {
        void got(T value);
    }

    private <T> void ask(MusicNet.Job<T> job, final Got<T> got) {
        pending++;
        busy = true;
        MusicNet.async(job, new MusicNet.Done<T>() {
            @Override
            public void done(T value, Exception error) {
                pending--;
                busy = pending > 0;
                got.got(value);
                rebuild();
            }
        });
    }

    private static boolean old(long at) {
        return System.currentTimeMillis() - at > 3 * 3600 * 1000L;
    }

    /** New albums (For you shows the ones by artists you like). */
    private void loadFresh() {
        if (!old(freshAt)) return;
        freshAt = System.currentTimeMillis();
        ask(new MusicNet.Job<List<Model.Album>>() {
            @Override
            public List<Model.Album> run() {
                return Discovery.newReleases();
            }
        }, new Got<List<Model.Album>>() {
            @Override
            public void got(List<Model.Album> v) {
                fresh = Model.list(v);
            }
        });
    }

    /** What Browse shows. Each part of Music asks for its rows when it is opened. */
    private void loadBrowse() {
        if (old(loadedAt)) {
            loadedAt = System.currentTimeMillis();
            genreSongs.clear();
            genreAsked.clear();
            ask(new MusicNet.Job<List<Model.Album>>() {
                @Override
                public List<Model.Album> run() {
                    return Discovery.popularAlbums();
                }
            }, new Got<List<Model.Album>>() {
                @Override
                public void got(List<Model.Album> v) {
                    popular = Model.list(v);
                }
            });
            ask(new MusicNet.Job<List<Model.Album>>() {
                @Override
                public List<Model.Album> run() {
                    return Discovery.chartNewReleases();
                }
            }, new Got<List<Model.Album>>() {
                @Override
                public void got(List<Model.Album> v) {
                    chartFresh = Model.list(v);
                }
            });
            ask(new MusicNet.Job<List<Model.Track>>() {
                @Override
                public List<Model.Track> run() {
                    return Discovery.popularSongs();
                }
            }, new Got<List<Model.Track>>() {
                @Override
                public void got(List<Model.Track> v) {
                    songs = Model.list(v);
                }
            });
            ask(new MusicNet.Job<List<Model.Artist>>() {
                @Override
                public List<Model.Artist> run() {
                    return Discovery.popularArtists();
                }
            }, new Got<List<Model.Artist>>() {
                @Override
                public void got(List<Model.Artist> v) {
                    artists = Model.list(v);
                }
            });
        }
        loadCatalogs();
        loadGenres();
    }

    /** The genre charts you picked in Music settings that aren't loaded yet. */
    private void loadGenres() {
        for (final String g : MusicNet.chartGenres()) {
            if (!genreAsked.add(g)) continue;
            ask(new MusicNet.Job<List<Model.Track>>() {
                @Override
                public List<Model.Track> run() {
                    return Discovery.genreSongs(g);
                }
            }, new Got<List<Model.Track>>() {
                @Override
                public void got(List<Model.Track> v) {
                    List<Model.Track> l = Model.list(v);
                    if (l.isEmpty()) genreAsked.remove(g);
                    else genreSongs.put(g, l);
                }
            });
        }
    }

    /** A chart as a row of numbered songs, with "See all" at the end to open the whole list. */
    private void chartRow(List<MusicStrip> out, String id, String title, List<Model.Track> shown) {
        if (shown == null || shown.isEmpty()) return;
        List<Object> items = new ArrayList<Object>(shown);
        items.add(new TvMusicKit.SeeAll(id, Discovery.chartTitle(id)));
        MusicStrip strip = new MusicStrip(title, items);
        strip.numbered = true;
        out.add(strip);
    }

    private void loadCatalogs() {
        final List<Model.Addon> addons = Addons.load();
        StringBuilder k = new StringBuilder();
        for (Model.Addon a : addons) k.append(a.id()).append(',');
        if (k.toString().equals(catalogKey)) return;
        catalogKey = k.toString();
        catalogs = null;
        if (addons.isEmpty()) return;
        ask(new MusicNet.Job<List<Addons.CatalogRow>>() {
            @Override
            public List<Addons.CatalogRow> run() {
                return Addons.loadCatalogs(addons);
            }
        }, new Got<List<Addons.CatalogRow>>() {
            @Override
            public void got(List<Addons.CatalogRow> v) {
                catalogs = v;
            }
        });
    }

    /** Artists like each of your favorites, more from the first one, then the daily mix from all of them. */
    private void loadForYou() {
        final List<Taste.Seed> now = Taste.topSeeds(5);
        StringBuilder k = new StringBuilder();
        for (Taste.Seed s : now) k.append(s.id).append(',');
        if (k.toString().equals(seedKey)) return;
        seedKey = k.toString();
        final String mine = seedKey;
        sims.clear();
        more = null;
        if (now.isEmpty()) return;
        ask(new MusicNet.Job<List<List<Model.Artist>>>() {
            @Override
            public List<List<Model.Artist>> run() {
                List<List<Model.Artist>> out = new ArrayList<List<Model.Artist>>();
                for (Taste.Seed s : now) {
                    List<Model.Artist> l;
                    try {
                        l = Model.list(Discovery.similarArtists(s.id));
                    } catch (Exception e) {
                        l = new ArrayList<Model.Artist>();
                    }
                    out.add(l);
                }
                return out;
            }
        }, new Got<List<List<Model.Artist>>>() {
            @Override
            public void got(List<List<Model.Artist>> v) {
                if (!mine.equals(seedKey) || v == null) return;
                sims.clear();
                sims.addAll(v);
            }
        });
        ask(new MusicNet.Job<List<Model.Album>>() {
            @Override
            public List<Model.Album> run() {
                return Discovery.moreFrom(now.get(0).id);
            }
        }, new Got<List<Model.Album>>() {
            @Override
            public void got(List<Model.Album> v) {
                if (mine.equals(seedKey)) more = Model.list(v);
            }
        });
    }

    /**
     * Daily mix: 50 to 100 songs from your ListenBrainz Daily Jams, your artists, artists like them and your hearts (see
     * DailyMix). Built again when the day, your favorites or your ListenBrainz account change; today's order is kept.
     */
    private void loadMix() {
        final List<Taste.Seed> mine = Taste.topSeeds(8);
        ListenBrainz.Account account = ListenBrainz.account();
        final String user = account != null ? account.user : null;
        if (mine.isEmpty() && user == null) return;
        // Wait for the artists like your favorites first.
        if (!mine.isEmpty() && sims.isEmpty()) return;
        final List<Model.Artist> like = Taste.mergeSimilar(Taste.topSeeds(5), sims);
        final List<Model.Track> liked = new ArrayList<Model.Track>(Taste.likedTracks());
        StringBuilder k = new StringBuilder(DailyMix.today());
        for (Taste.Seed s : mine) k.append(',').append(s.id);
        for (Model.Artist x : like) k.append(',').append(x.id);
        k.append('|').append(user).append('|').append(account != null ? account.lastSync / (3 * 3600 * 1000L) : 0).append('|').append(liked.size());
        if (k.toString().equals(mixKey)) return;
        mixKey = k.toString();
        final DailyMix.Hidden hidden = DailyMix.Hidden.now();
        ask(new MusicNet.Job<List<Model.Track>>() {
            @Override
            public List<Model.Track> run() {
                return DailyMix.build(mine, like, liked, user, hidden);
            }
        }, new Got<List<Model.Track>>() {
            @Override
            public void got(List<Model.Track> v) {
                if (v != null && !v.isEmpty()) mixRaw = v;
            }
        });
    }

    private static <T> List<T> first(List<T> list, int n) {
        return list.size() > n ? new ArrayList<T>(list.subList(0, n)) : list;
    }

    /** A list of your own: OK on a song plays the list from there. */
    private void own(List<MusicStrip> out, String title, List<Model.Track> items) {
        if (items.isEmpty()) return;
        MusicStrip strip = new MusicStrip(title, items);
        strip.items.whole = true;
        out.add(strip);
    }

    private void row(List<MusicStrip> out, String title, List<?> items) {
        if (items != null && !items.isEmpty()) out.add(new MusicStrip(title, items));
    }

    @Override
    void rebuild() {
        int part = MusicSections.current();
        if (part == MusicSections.PODCASTS) {
            podcasts.load();
            busy = podcasts.busy();
            List<MusicStrip> shows = new ArrayList<MusicStrip>();
            podcasts.addTo(shows);
            setStrips(shows);
            return;
        }
        // Artists like your favorites: For you shows them, Browse puts their music first.
        loadForYou();
        if (part == MusicSections.FOR_YOU) {
            Picks.load(new Runnable() {
                @Override
                public void run() {
                    rebuild();
                }
            });
            loadFresh();
            loadMix();
        } else if (part == MusicSections.BROWSE) loadBrowse();
        busy = pending > 0;
        seeds = Taste.topSeeds(5);
        merged = Taste.mergeSimilar(seeds, sims);
        Set<String> liked = new HashSet<String>();
        for (Taste.Seed s : seeds) liked.add(s.id);
        for (Model.Artist a : Taste.likedArtists()) liked.add(a.id);
        for (Model.Artist a : merged) liked.add(a.id);

        List<MusicStrip> out = new ArrayList<MusicStrip>();
        if (part == MusicSections.FOR_YOU) forYou(out, liked);
        else if (part == MusicSections.BROWSE) browse(out, liked);
        else {
            own(out, "Liked songs", new ArrayList<Model.Track>(Taste.likedTracks()));
            row(out, "Liked albums", new ArrayList<Model.Album>(Taste.likedAlbums()));
            row(out, "Liked artists", new ArrayList<Model.Artist>(Taste.likedArtists()));
        }
        setStrips(out);
    }

    private void forYou(List<MusicStrip> out, Set<String> liked) {
        if (mixRaw == null) mixRaw = DailyMix.saved();
        if (mixRaw != null) own(out, "Daily mix", Taste.visibleTracks(mixRaw));
        row(out, "Recently played", Taste.visibleTracks(MusicPlayer.recent()));
        // Picked from everything you play and heart together; the rows from similar artists stand in while there is no music data.
        List<Picks.Row> picks = Picks.rows();
        if (picks.size() > 0) row(out, picks.get(0).title, picks.get(0).visible());
        if (picks.isEmpty() && seeds.size() > 0 && sims.size() > 0) row(out, "Because you played " + seeds.get(0).name, Taste.visibleArtists(sims.get(0)));
        if (seeds.size() > 0 && more != null) row(out, "More from " + seeds.get(0).name, Taste.visibleAlbums(more));
        List<Model.Album> theirs = new ArrayList<Model.Album>();
        if (fresh != null) for (Model.Album a : Taste.visibleAlbums(fresh)) if (a.artistMbid != null && liked.contains(a.artistMbid)) theirs.add(a);
        row(out, "New from artists you like", first(theirs, 24));
        for (int i = 1; i < picks.size(); i++) row(out, picks.get(i).title, picks.get(i).visible());
        if (!picks.isEmpty()) return;
        if (seeds.size() > 1 && sims.size() > 1) row(out, "Because you played " + seeds.get(1).name, Taste.visibleArtists(sims.get(1)));
        row(out, "Similar to your favorites", merged);
    }

    /** Popular and new rows lead with the artists you like and ones like them. */
    private void browse(List<MusicStrip> out, Set<String> liked) {
        if (chartFresh != null) row(out, "New releases", first(favor(Taste.visibleAlbums(chartFresh), liked), 30));
        if (popular != null) row(out, "Popular right now", favor(Taste.visibleAlbums(popular), liked));
        if (artists != null) row(out, "Popular artists", Taste.visibleArtists(artists));
        if (songs != null) {
            List<Model.Track> shown = Taste.visibleTracks(songs);
            boolean apple = !shown.isEmpty() && Discovery.appleMusicUrl(shown.get(0)) != null;
            boolean lastfm = "lastfm".equals(Discovery.chartSource());
            chartRow(out, "top", apple ? "Top 100 (Apple Music chart, hold OK to open there)" : lastfm ? "Top 100 (data from Last.fm)" : "Top 100", shown);
        }
        for (String g : MusicNet.chartGenres()) {
            List<Model.Track> l = genreSongs.get(g);
            if (l != null) chartRow(out, g, Discovery.chartTitle(g), Taste.visibleTracks(l));
        }
        if (catalogs != null) {
            for (Addons.CatalogRow r : catalogs) {
                List<Object> shown = new ArrayList<Object>();
                for (Object o : r.items) {
                    boolean hidden = o instanceof Model.Track ? Taste.isHiddenTrack((Model.Track) o) : o instanceof Model.Album ? Taste.isHiddenAlbum((Model.Album) o) : Taste.isHiddenArtist((Model.Artist) o);
                    if (!hidden) shown.add(o);
                }
                row(out, r.name, shown);
            }
        }
    }

    private static List<Model.Album> favor(List<Model.Album> visible, Set<String> liked) {
        List<Model.Album> out = new ArrayList<Model.Album>();
        for (Model.Album a : visible) if (a.artistMbid != null && liked.contains(a.artistMbid)) out.add(a);
        for (Model.Album a : visible) if (!(a.artistMbid != null && liked.contains(a.artistMbid))) out.add(a);
        return out;
    }
}
