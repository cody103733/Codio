package com.codio.tv;

import android.os.Handler;
import android.os.Looper;

import com.codio.tv.ui.AddonHealth;
import com.codio.tv.ui.AddonSubs;
import com.codio.tv.ui.Engine;
import com.codio.tv.ui.Net;
import com.codio.tv.ui.Store;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Playing without the hidden web page: finds the sources (the viewer's addons), ranks them and tries them in turn
 * (Smart auto-play), starts the native player, adds the addons' subtitles and keeps the library's progress. The rules
 * are in the shared core (core/src/autoplay.rs, rank.rs, library.rs); this class asks the addons and drives the player.
 * Everything runs on the main thread except the requests and the ranking: a popular title can have thousands of
 * sources, so ranking and building the list happen on one background thread, at most once at a time (answers that
 * arrive meanwhile are taken together in the next pass).
 */
final class Playback {
    private static final String TAG = "CodioPlay";
    /** The library item is saved (and sent to the account) this often while a video plays. */
    private static final long SAVE_EVERY_MS = 30000;

    interface Host {
        PlayerShell player();

        /** The loading screen's line: kind "searching", "starting" or "failed". */
        void status(String kind, String text);

        /** The video is up: the player's controls replace the loading screen. */
        void started(Store.Meta m, String videoId);

        /** Another source takes over in the middle of the video: the loading screen covers the player until started(). */
        void switching(Store.Meta m, String videoId);

        /** Auto-play is off: the viewer picks from the source list. */
        void showList(Store.Meta m, String videoId);

        void sourcesChanged(Store.Sources s);

        void toast(String text);

        boolean dvPreferred();

        boolean tv4k();

        android.content.SharedPreferences prefs();
    }

    private final Store store;
    private final Engine engine;
    private final Host host;
    private final Handler main = new Handler(Looper.getMainLooper());

    // ---- the session (one movie/episode)
    private int session;
    private Store.Meta meta;
    private String videoId;
    private JSONObject autoPlay;
    private final List<JSONObject> streams = new ArrayList<>();
    private JSONArray ranked = new JSONArray();
    private int pending;
    /** A ranking pass is running / more answers came in while it ran. */
    private boolean refreshing, dirty;
    private static final java.util.concurrent.ExecutorService RANKER =
            java.util.concurrent.Executors.newSingleThreadExecutor(Net.named("codio-rank", Thread.NORM_PRIORITY - 1));
    private long firstAt;
    /** Auto-play is picking (vs. the viewer chose a source, or only the list is wanted). */
    private boolean picking;
    /** The candidates being tried (frozen once auto-play starts) and which one is playing. */
    private JSONArray trying;
    private int index = -1;
    private String playingUrl;
    private boolean started, progressed, failed;
    /** The video ended and its last spot is saved. */
    private boolean finished;
    private double time, duration;
    private long savedAt;
    private boolean active;
    /** Where this source started and when: a clock far past that right away is still the previous video's. */
    private double startedFrom;
    /** The saved spot was past the end of this file, so it plays from the start: the library hears of it once it runs. */
    private boolean rewound;
    private long startedAt;
    /** The player whose values are followed already (asking again would repeat the previous video's). */
    private PlayerShell followed;
    /** Counts every source start, so a late timer of an earlier one does nothing. */
    private int attempt;

    // ---- while it plays: a source that dies, internet that is too slow, a better match (rules in core/src/watch.rs)
    private static final long WATCH_MS = 2000;
    /** What the internet managed last time it was too slow (0: no such trouble), kept for an hour, for the next videos too. */
    private static double capMbps;
    private static long capAt;
    private Object watchState = JSONObject.NULL;
    private long watchedAt;
    /** The playing source is what the settings ask for. */
    private boolean ideal;
    /** Sources are being asked or checked for a switch. */
    private boolean looking;
    private boolean paused;
    /** The player has let go of the video before this one: its last clock ticks no longer arrive. */
    private boolean fresh;
    /** Where the next source starts, in seconds, when it takes over from one that played (-1: the library's spot). */
    private double spot = -1;
    // ---- a jump the player never comes back from (VLC, seldom: its clock says 0 and nothing moves any more)
    private static final long FROZEN_MS = 20000;
    /** The same when it says that it has loaded all it needs: then it isn't the connection. */
    private static final long LOADED_MS = 8000;
    private boolean loadedAll;
    private double loadedLast = -1;
    /** When the loading figure last moved (uptime), 0 = not since the start. */
    private long loadedAt;
    /** Where the last jump went until the clock gets there, in seconds (-1: it has). */
    private double target = -1;
    /** A clock far from where it should be, and how often it has gone on from there since. */
    private double odd = -1;
    private int oddRuns;
    /** Nothing has moved since a jump, for this long (-1: it plays); from here on it has to get going. */
    private long frozenMs = -1;
    private double frozenAt;
    /** This player says how far it has loaded (the one for Dolby Vision doesn't: a slow start would look like a freeze). */
    private boolean saysLoading;
    /** Reopened in a row at about this place. */
    private int reopened;
    private double reopenedAt;
    /** The address that stopped in the middle last, and how far it had got: twice at one place, and others go first. */
    private String stoppedUrl;
    private double stoppedAt;
    /** Addresses that didn't play, for this movie/episode. */
    private final java.util.Set<String> bad = new java.util.HashSet<>();
    private int width, height;
    private JSONArray tracks = new JSONArray();
    private Object aid = JSONObject.NULL, sid = JSONObject.NULL;
    /** The sound and subtitles that were on, to find again in the next source: {before, aid, sid}. */
    private JSONObject keepTracks;
    /** The addon subtitles that were on, for the next source of the same video. */
    private AddonSubs.Row keepSubs;
    /** The viewer picked sound or subtitles in this file: what was remembered no longer counts. */
    private boolean pickedSound, pickedSubs;
    /** The addons' subtitles for the video that plays. */
    final AddonSubs subs = new AddonSubs(new AddonSubs.Video() {
        @Override
        public JSONObject request() throws Exception {
            JSONObject playing = byUrl(streams, playingUrl);
            return new JSONObject().put("addons", store.addonDescriptors()).put("type", meta.type).put("id", videoId)
                    .put("stream", playing != null ? playing : JSONObject.NULL);
        }

        @Override
        public JSONObject languages() throws Exception {
            JSONObject saved = remembered();
            return new JSONObject().put("saved", saved != null ? saved : JSONObject.NULL).put("settings", store.settingsCopy());
        }

        @Override
        public void add(String url) {
            PlayerShell p = host.player();
            if (p != null) p.handle("mpv-command", new JSONArray().put("sub-add").put(url));
        }

        @Override
        public void select(int id) {
            setTrack("sid", id);
        }

        @Override
        public void chosen(AddonSubs.Row row) {
            pickedSubs = true;
            remember("sid", JSONObject.NULL, row);
        }

        @Override
        public void toast(String text) {
            host.toast(text);
        }
    });

    Playback(Store store, Engine engine, Host host) {
        this.store = store;
        this.engine = engine;
        this.host = host;
    }

    boolean active() {
        return active;
    }

    // ------------------------------------------------------------------ starting

    /** Goes up with every Play and every stop: a Play that waited for the episodes can tell whether it is still wanted. */
    private int presses;

    /** Play: auto-play picks (chosen == null), or this source. */
    void play(final Store.Meta m, String vid, final Store.Source chosen) {
        final int press = ++presses;
        // Play/Resume on a show: the shared core picks the episode. A show's own id is never played (an addon answers it
        // with some other video, whose progress would be saved over the show's place in the library), so before the
        // episode list has loaded, Play waits for it.
        if (!"movie".equals(m.type) && (vid == null || vid.equals(m.id))) {
            JSONObject t = playTarget(m);
            if (t.optBoolean("wait")) {
                host.status("searching", "Loading episodes…");
                store.loadMeta(m, new Store.Callback<Store.Meta>() {
                    @Override
                    public void done(final Store.Meta full, Exception error) {
                        main.post(new Runnable() {
                            @Override
                            public void run() {
                                if (press != presses) return; // cancelled, or something else was started
                                if (full != null && full.full) play(full, null, chosen);
                                else fail("Couldn't load this show's episodes.");
                            }
                        });
                    }
                });
                return;
            }
            vid = t.optString("videoId", m.id);
        }
        String want = vid != null ? vid : m.id;
        // On to another video while this one plays (Up Next): this one's last spot is saved first.
        stopPlayer(!want.equals(videoId));
        // The sources may be loading already (the title's page asked for them early).
        boolean same = meta != null && meta.id.equals(m.id) && want.equals(videoId) && (pending > 0 || !streams.isEmpty());
        if (same) {
            trying = null;
            index = -1;
            started = progressed = failed = false;
            time = duration = 0;
            forget();
            autoPlay = autoPlaySettings();
        } else {
            begin(m, vid);
        }
        active = true;
        if (chosen != null) {
            picking = false;
            trying = new JSONArray().put(candidate(chosen.url, chosen.quality));
            start(0);
            return;
        }
        picking = autoPlay.optBoolean("enabled", false);
        if (!picking) {
            active = false;
            host.showList(m, videoId);
            return;
        }
        host.status("searching", "Finding the best source…");
        if (ready()) decide();
        else if (firstAt > 0) main.postDelayed(waitTick(session), 500);
        else if (pending == 0 && streams.isEmpty() && same) fail("No sources found.");
    }

    /** Loads the sources for the list only (the source page, or early while the title's page is open). */
    void sources(Store.Meta m, String vid) {
        if (active) return;
        String key = m.type + "/" + m.id + "/" + (vid != null ? vid : m.id);
        Store.Sources s = store.sources;
        if (s != null && key.equals(s.key) && meta != null) return;
        begin(m, vid);
    }

    private void begin(Store.Meta m, String vid) {
        session++;
        meta = m;
        videoId = vid != null ? vid : m.id;
        subs.reset();
        autoPlay = autoPlaySettings();
        streams.clear();
        ranked = new JSONArray();
        trying = null;
        index = -1;
        firstAt = 0;
        started = progressed = failed = false;
        time = duration = 0;
        forget();
        fetch(session);
        // The full details (episodes, for Watched marks and what comes next).
        if (!m.full) {
            final int s = session;
            store.loadMeta(m, new Store.Callback<Store.Meta>() {
                @Override
                public void done(Store.Meta full, Exception error) {
                    if (s == session && full != null) meta = full;
                }
            });
        }
    }

    /** What the addons said about the next episode, asked while this one's end credits run: request -> its sources. */
    private final java.util.Map<String, JSONArray> ahead = new java.util.concurrent.ConcurrentHashMap<>();
    private String aheadFor;
    private long aheadAt;
    private static final long AHEAD_MS = 10 * 60000;

    /** Up Next is on screen: collects the next episode's sources and has the best one's start fetched, so it goes on at once. */
    void prepareNext(final Store.Meta m, final String vid) {
        if (BuildConfig.PHONE || vid == null || vid.equals(aheadFor) && System.currentTimeMillis() - aheadAt < AHEAD_MS) return;
        final JSONObject ap = autoPlaySettings();
        if (!ap.optBoolean("enabled", false)) return;
        aheadFor = vid;
        aheadAt = System.currentTimeMillis();
        ahead.clear();
        final List<JSONObject> asks = new ArrayList<>();
        try {
            JSONArray reqs = (JSONArray) SharedCore.call("addonRequests", new JSONObject().put("addons", store.addonDescriptors())
                    .put("resource", "stream").put("type", m.type).put("id", vid));
            JSONArray urls = new JSONArray();
            for (int i = 0; i < reqs.length(); i++) urls.put(reqs.optJSONObject(i).optString("url"));
            String[] plan = AddonHealth.plan(urls, false);
            for (int i = 0; i < reqs.length(); i++) if (plan[i].equals("ask")) asks.add(reqs.optJSONObject(i));
        } catch (Exception e) {
            Log.w(TAG, "next episode not prepared", e);
            return;
        }
        final JSONObject settings = store.settingsCopy();
        final boolean dv = host.dvPreferred();
        final java.util.concurrent.atomic.AtomicInteger left = new java.util.concurrent.atomic.AtomicInteger(asks.size());
        for (final JSONObject r : asks) {
            Net.IO.execute(new Runnable() {
                @Override
                public void run() {
                    try {
                        String url = r.getString("url");
                        JSONArray got = (JSONArray) SharedCore.call("addonStreams", new JSONObject().put("answer", new JSONObject(Net.addon(url))).put("addon", r.optString("addon")));
                        if (vid.equals(aheadFor)) ahead.put(url, got);
                    } catch (Exception e) {
                        // Asked again when it is played.
                    }
                    if (left.decrementAndGet() > 0 || !vid.equals(aheadFor)) return;
                    RANKER.execute(new Runnable() {
                        @Override
                        public void run() {
                            List<JSONObject> all = new ArrayList<>();
                            for (JSONArray a : ahead.values()) for (int i = 0; i < a.length(); i++) all.add(a.optJSONObject(i));
                            JSONArray best = rank(all, m, vid, ap, settings, dv);
                            Log.i(TAG, "next episode: " + all.size() + " sources, " + best.length() + " to try");
                            JSONObject top = best.optJSONObject(0);
                            String link = top != null ? top.optString("link") : "";
                            if (top == null || !top.optBoolean("cached") || !link.startsWith("https://") || StreamHead.knows(link)) return;
                            // (Not here: Play now would have to wait for it to rank anything.)
                            StreamHead.starting(link, 0, new Runnable() {
                                @Override
                                public void run() {
                                    // A stand-in clip: skipped when the episode starts.
                                }
                            });
                        }
                    });
                }
            });
        }
    }

    private JSONObject playTarget(Store.Meta m) {
        try {
            return store.playTarget(m);
        } catch (Exception e) {
            Log.e(TAG, "play target", e);
            JSONObject o = new JSONObject();
            try {
                o.put("wait", !m.full);
            } catch (Exception ignored) {
                // empty answer: plays the show id only if details loaded
            }
            return o;
        }
    }

    private void forget() {
        spot = -1;
        bad.clear();
        keepTracks = null;
        keepSubs = null;
        looking = false;
    }

    JSONObject autoPlaySettings() {
        try {
            JSONObject saved = engine.autoPlay();
            JSONObject s = (JSONObject) SharedCore.call("autoplaySettings", new JSONObject().put("saved", saved != null ? saved : JSONObject.NULL)
                    .put("tv", !BuildConfig.PHONE).put("tv4k", host.tv4k()));
            // The internet was too slow a moment ago: files above what it managed are tried last, for now.
            double limit = s.optDouble("maxBitrateMbps", 0);
            if (cap() > 0 && s.optBoolean("switchBetter", true) && (limit <= 0 || cap() < limit)) s.put("maxBitrateMbps", cap());
            return s;
        } catch (Exception e) {
            Log.e(TAG, "auto-play settings", e);
            return new JSONObject();
        }
    }

    // ------------------------------------------------------------------ sources

    private void fetch(final int s) {
        JSONArray reqs;
        try {
            reqs = (JSONArray) SharedCore.call("addonRequests", new JSONObject().put("addons", store.addonDescriptors())
                    .put("resource", "stream").put("type", meta.type).put("id", videoId));
        } catch (Exception e) {
            Log.e(TAG, "no addon requests", e);
            reqs = new JSONArray();
        }
        // Addons that don't answer lately (ui/AddonHealth) aren't waited for; what they send after all still counts.
        JSONArray urls = new JSONArray();
        for (int i = 0; i < reqs.length(); i++) urls.put(reqs.optJSONObject(i).optString("url"));
        final String[] plan = AddonHealth.plan(urls, true);
        pending = 0;
        for (String p : plan) if (p.equals("ask")) pending++;
        if (pending < plan.length) Log.i(TAG, "sources: waiting for " + pending + " of " + plan.length + " addons, the others don't answer lately");
        refresh();
        if (pending == 0) {
            if (active) fail("None of your addons has sources for this.");
            return;
        }
        for (int i = 0; i < reqs.length(); i++) {
            if (plan[i].equals("skip")) continue;
            final boolean late = plan[i].equals("check");
            final JSONObject r = reqs.optJSONObject(i);
            (late ? AddonHealth.CHECKS : Net.OPENED).execute(new Runnable() {
                @Override
                public void run() {
                    JSONArray got = System.currentTimeMillis() - aheadAt < AHEAD_MS ? ahead.get(r.optString("url")) : null;
                    if (got == null) try {
                        JSONObject answer = new JSONObject(late ? Net.addonNow(r.getString("url")) : Net.addon(r.getString("url")));
                        got = (JSONArray) SharedCore.call("addonStreams", new JSONObject().put("answer", answer).put("addon", r.optString("addon")));
                    } catch (Exception e) {
                        Log.w(TAG, r.optString("addon") + ": no sources (" + e.getMessage() + ")");
                    }
                    final JSONArray list = got;
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (s != session) return;
                            if (!late) pending--;
                            if (list != null) for (int j = 0; j < list.length(); j++) streams.add(list.optJSONObject(j));
                            if (firstAt == 0 && !streams.isEmpty()) {
                                firstAt = System.currentTimeMillis();
                                main.postDelayed(waitTick(s), 500);
                            }
                            if (active && picking && trying == null && pending == 0 && streams.isEmpty()) {
                                fail("No sources found.");
                                return;
                            }
                            refresh();
                        }
                    });
                }
            });
        }
    }

    /** Slow addons: auto-play doesn't wait for them forever. */
    private Runnable waitTick(final int s) {
        return new Runnable() {
            @Override
            public void run() {
                if (s != session || !active || !picking || trying != null) return;
                if (ready()) decide();
                else main.postDelayed(this, 500);
            }
        };
    }

    /**
     * Ranks the sources and rebuilds the list off the main thread, then (back on it) shows the list and lets auto-play
     * decide. Several answers arriving during one pass are ranked together in the next.
     */
    private void refresh() {
        if (refreshing) {
            dirty = true;
            return;
        }
        refreshing = true;
        dirty = false;
        final int s = session;
        final List<JSONObject> snap = new ArrayList<>(streams);
        final Store.Meta m = meta;
        final String vid = videoId;
        final JSONObject ap = autoPlay;
        final JSONObject settings = store.settingsCopy();
        final boolean dv = host.dvPreferred();
        final boolean loading = pending > 0;
        RANKER.execute(new Runnable() {
            @Override
            public void run() {
                final JSONArray r = rank(snap, m, vid, ap, settings, dv);
                final Store.Sources list = list(snap, r, m, vid, loading);
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        refreshing = false;
                        if (s == session) {
                            ranked = r;
                            if (list != null) {
                                store.setSources(list);
                                host.sourcesChanged(list);
                            }
                        }
                        if (dirty) {
                            refresh();
                            return;
                        }
                        if (s == session && active && picking && trying == null) {
                            if (ready()) decide();
                            else if (pending == 0 && streams.isEmpty()) fail("No sources found.");
                        }
                    }
                });
            }
        });
    }

    /** Background thread. */
    private static JSONArray rank(List<JSONObject> streams, Store.Meta meta, String videoId, JSONObject autoPlay, JSONObject settings, boolean dv) {
        try {
            JSONArray list = new JSONArray();
            for (JSONObject x : streams) list.put(x);
            return (JSONArray) SharedCore.call("rank", new JSONObject().put("streams", list).put("settings", autoPlay)
                    .put("options", rankOptions(meta, videoId, settings, dv)));
        } catch (Exception e) {
            Log.e(TAG, "ranking failed", e);
            return new JSONArray();
        }
    }

    /** What the core's ranking needs besides the sources and the auto-play settings. */
    private static JSONObject rankOptions(Store.Meta meta, String videoId, JSONObject settings, boolean dv) throws Exception {
        Object want = SharedCore.call("wantFromVideoId", new JSONObject().put("videoId", videoId).put("name", meta.name != null ? meta.name : JSONObject.NULL));
        return new JSONObject().put("runtime", meta.runtime != null ? meta.runtime : JSONObject.NULL)
                .put("audioLanguage", settings != null ? settings.opt("audioLanguage") : JSONObject.NULL)
                .put("want", want).put("dolbyVision", dv).put("httpOnly", true);
    }

    private boolean ready() {
        // Answers still being ranked: the ranking at hand is missing some of them.
        if (refreshing || dirty) return false;
        try {
            JSONObject top = ranked.optJSONObject(0);
            return (Boolean) SharedCore.call("autoplayReady", new JSONObject().put("loading", pending > 0).put("count", ranked.length())
                    .put("waitedMs", firstAt > 0 ? System.currentTimeMillis() - firstAt : 0)
                    .put("topQuality", top != null ? top.opt("quality") : JSONObject.NULL).put("settings", autoPlay));
        } catch (Exception e) {
            return pending == 0;
        }
    }

    /** The list as the source screens read it (Store.Sources). Background thread. */
    private static Store.Sources list(List<JSONObject> streams, JSONArray ranked, Store.Meta meta, String videoId, boolean loading) {
        try {
            JSONArray list = new JSONArray();
            for (JSONObject x : streams) {
                list.put(new JSONObject().put("addon", x.optString("addonName")).put("name", x.opt("name"))
                        .put("description", x.has("description") ? x.opt("description") : x.opt("title"))
                        .put("href", x.optString("url")).put("url", x.optString("url")));
            }
            return Store.Sources.from(new JSONObject().put("key", meta.type + "/" + meta.id + "/" + videoId).put("loading", loading)
                    .put("streams", list).put("ranked", ranked));
        } catch (Exception e) {
            Log.w(TAG, "source list not shown", e);
            return null;
        }
    }

    private static JSONObject candidate(String url, String quality) {
        try {
            return new JSONObject().put("link", url).put("quality", quality != null ? quality : JSONObject.NULL);
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private void decide() {
        if (ranked.length() == 0) {
            fail("No source matches your auto-play settings.");
            return;
        }
        trying = ranked;
        start(0);
    }

    // ------------------------------------------------------------------ the player

    private void start(int i) {
        PlayerShell p = host.player();
        JSONObject c = trying.optJSONObject(i);
        if (p == null || c == null) {
            fail(p == null ? "The video player isn't available on this device" : "No more sources to try.");
            return;
        }
        index = i;
        attempt++;
        final int thisOne = attempt;
        final String link = c.optString("link");
        if (!BuildConfig.PHONE && link.startsWith("https://")) {
            if (picking && StreamHead.standIn(link) && i + 1 < trying.length()) {
                playingUrl = link;
                started = false;
                skip(NOT_READY);
                return;
            }
            StreamHead.starting(link, spot >= 0 ? spot : resumeAt(), new Runnable() {
                @Override
                public void run() {
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            // (The viewer's own pick plays: the clip says what's the matter.)
                            if (attempt != thisOne || !active || trying == null) return;
                            if (picking && StreamHead.standIn(link) && index + 1 < trying.length()) {
                                started = false; // nothing of it counts
                                skip(NOT_READY);
                            } else if (pastEnd(link, startedFrom, spot >= 0)
                                    && (!started || finished || pastEnd(link, time, spot >= 0))) { // (not jumped back since)
                                started = false;
                                start(index);
                            }
                        }
                    });
                }
            });
        }
        started = false;
        finished = false;
        playingUrl = c.optString("link");
        String q = c.optString("quality", "");
        host.status("starting", "Starting" + (q.isEmpty() || "null".equals(q) ? "" : " in " + ("2160p".equals(q) ? "4K" : q)) + "…");
        double from = spot >= 0 ? spot : resumeAt();
        final boolean moved = spot >= 0;
        rewound = false;
        if (pastEnd(link, from, moved)) {
            Log.w(TAG, (moved ? "the spot (" : "the saved spot (") + Math.round(from) + "s) is past the end of this file");
            // Moving to another source in the last moments: they stay the last moments.
            from = moved ? Math.max(0, StreamHead.seconds(link) - 5) : 0;
            rewound = !moved;
        }
        fresh = false;
        looking = false;
        ideal = false;
        paused = false;
        width = height = 0;
        tracks = new JSONArray();
        subs.newFile();
        pickedSound = pickedSubs = false;
        watchState = JSONObject.NULL;
        Log.i(TAG, "starting source " + (i + 1) + "/" + trying.length() + (q.isEmpty() ? "" : " " + q) + (from > 0 ? " from " + Math.round(from) + "s" : ""));
        com.codio.tv.ui.PlayerState.playingUrl = playingUrl;
        startedFrom = from;
        target = from;
        odd = -1;
        frozenMs = -1;
        saysLoading = loadedAll = false;
        loadedAt = 0;
        startedAt = System.currentTimeMillis();
        if (followed != p) {
            followed = p;
            for (String prop : new String[]{"time-pos", "duration", "pause", "paused-for-cache", "cache-buffering-state", "aid", "sid", "track-list", "video-params"}) p.handle("mpv-observe-prop", prop);
        }
        JSONArray cmd = new JSONArray().put("loadfile").put(playingUrl).put("replace");
        if (from > 1) cmd.put("start=" + from);
        p.handle("mpv-command", cmd);
        final int at = attempt;
        watchedAt = System.currentTimeMillis();
        main.postDelayed(watchTick(at), WATCH_MS);
        int timeout = autoPlay.optInt("startupTimeoutSeconds", 20);
        if (picking && timeout > 0) {
            main.postDelayed(new Runnable() {
                @Override
                public void run() {
                    if (attempt == at && !started && active) skip("This source did not start within " + autoPlay.optInt("startupTimeoutSeconds", 20) + "s.");
                }
            }, timeout * 1000L);
        }
        // Addon subtitles are only added once picked (AddonSubs): the player opens every added file, which made starting
        // and seeking slow.
    }

    /** Where to start: the library's spot for this episode, unless it was nearly over. */
    private double resumeAt() {
        JSONObject it = engine.item(meta.id);
        JSONObject st = it != null ? it.optJSONObject("state") : null;
        if (st == null || !videoId.equals(st.optString("video_id"))) return 0;
        double off = st.optDouble("timeOffset", 0), dur = st.optDouble("duration", 0);
        if (off <= 0 || (dur > 0 && off > dur * 0.9)) return 0;
        return off / 1000.0;
    }

    /**
     * The player found that this source is Dolby Vision only (wrong colours on this TV). While auto-play is picking
     * and another source is left, move on and say true; otherwise false (the viewer chose it: it plays).
     */
    boolean skipDvOnly(String url) {
        if (!active || !picking || trying == null || started || url == null || !url.equals(playingUrl)) return false;
        if (index + 1 >= trying.length()) return false;
        skip("This source is Dolby Vision only and would show wrong colours on this TV.");
        return true;
    }

    /** The spot was saved with another, longer file: going on from there would end this one at once. */
    private static boolean pastEnd(String link, double from, boolean moved) {
        double length = StreamHead.seconds(link);
        return length > 0 && from > 1 && from > (moved ? length - 2 : length * StreamHead.PAST_END);
    }

    private static final String NOT_READY = "This source isn't ready yet.";

    private void skip(String reason) {
        if (trying == null) return;
        if (playingUrl != null) bad.add(playingUrl);
        if (started && time > 0) leaveSpot();
        try {
            JSONObject next = trying.optJSONObject(index + 1);
            JSONObject r = (JSONObject) SharedCore.call("autoplayNext", new JSONObject().put("reason", reason).put("index", index)
                    .put("total", trying.length()).put("quality", next != null ? next.opt("quality") : JSONObject.NULL));
            Log.w(TAG, r.optString("message"));
            if (r.isNull("next") || !picking) {
                fail(r.optString("message"));
                return;
            }
            host.toast(r.optString("message"));
            start(r.getInt("next"));
        } catch (Exception e) {
            fail(reason);
        }
    }

    private void fail(String message) {
        failed = true;
        Log.w(TAG, "play failed: " + message);
        host.status("failed", message);
    }

    // ------------------------------------------------------------------ while it plays

    private static double cap() {
        return System.currentTimeMillis() - capAt < 3600000 ? capMbps : 0;
    }

    /** Another source goes on from here, with the same sound and subtitles. */
    private void leaveSpot() {
        spot = time;
        try {
            keepTracks = new JSONObject().put("before", tracks).put("aid", aid).put("sid", sid);
            keepSubs = subs.current(sid instanceof Number ? ((Number) sid).intValue() : -1);
        } catch (Exception e) {
            keepTracks = null;
            keepSubs = null;
        }
        if (progressed && !finished) save(false);
    }

    private Runnable watchTick(final int at) {
        return new Runnable() {
            @Override
            public void run() {
                if (attempt != at || !active || finished) return;
                main.postDelayed(this, WATCH_MS);
                if (started && !looking && frozen()) reopen("The player stopped after a jump (loaded " + Math.round(loadedLast) + "%, " + frozenMs / 1000 + "s).");
                else if (started && !looking) watch();
                else watchedAt = System.currentTimeMillis();
            }
        };
    }

    /** Called every WATCH_MS (counted, not timed: a device that slept in between has not waited). */
    private boolean frozen() {
        if (frozenMs < 0 || !saysLoading) return false;
        double at = target >= 0 ? target : time;
        if (paused || duration > 0 && at > duration - 10) frozenMs = 0;
        else frozenMs += WATCH_MS;
        return frozenMs >= (loadedAll ? LOADED_MS : FROZEN_MS) && mayReopen(at);
    }

    /** Slow, but data is still coming in: opening it again would only throw that away. */
    private boolean stillLoading() {
        return loadedAt > 0 && android.os.SystemClock.uptimeMillis() - loadedAt < FROZEN_MS;
    }

    private boolean mayReopen(double at) {
        return reopened < 2 || Math.abs(at - reopenedAt) > 30;
    }

    /** The same source again, from where the viewer was. */
    private void reopen(String why) {
        reopened = Math.abs(time - reopenedAt) > 30 ? 1 : reopened + 1;
        reopenedAt = time;
        Log.w(TAG, why + " Opening it again at " + Math.round(time) + "s.");
        attempt++;
        leaveSpot();
        host.switching(meta, videoId);
        host.status("starting", "This source stopped. Reconnecting…");
        start(index);
    }

    /**
     * The clock is far from where it should be: seen from a player that lost its place (0 after a jump). It counts once
     * it goes on from there. The spot in the library must not go there before.
     */
    private boolean astray(double t) {
        double expect = target >= 0 ? target : time;
        if (Math.abs(t - expect) < 30) {
            target = odd = -1;
            return false;
        }
        oddRuns = odd >= 0 && t > odd && t < odd + 5 ? oddRuns + 1 : 0;
        odd = t;
        if (oddRuns < 12) return true; // three seconds (after a jump the old place can go on for a moment)
        target = odd = -1;
        return false;
    }

    private void watch() {
        long now = System.currentTimeMillis();
        try {
            JSONObject r = (JSONObject) SharedCore.call("sourceWatch", new JSONObject().put("state", watchState).put("dtMs", now - watchedAt)
                    .put("time", time).put("duration", duration).put("paused", paused).put("picked", !picking).put("ideal", ideal).put("settings", autoPlay));
            watchedAt = now;
            watchState = r.opt("state");
            String what = r.isNull("do") ? "" : r.optString("do"), message = r.isNull("message") ? null : r.optString("message");
            if ("lost".equals(what)) lost(message, false);
            else if ("slow".equals(what)) look("lighter", false, message);
            else if ("have".equals(what)) look("better", false, null);
            else if ("ask".equals(what)) look("better", true, null);
            else if (message != null) host.toast(message);
        } catch (Exception e) {
            Log.w(TAG, "watching the source", e);
        }
    }

    /** What the core's sourceSwitch says for these sources. Background thread, except for the values read by the caller. */
    private JSONObject switchArgs(String mode) throws Exception {
        JSONArray failed = new JSONArray();
        for (String b : bad) failed.put(b);
        return new JSONObject().put("mode", mode).put("width", width).put("height", height).put("failed", failed).put("capMbps", cap())
                .put("settings", new JSONObject(autoPlay.toString()));
    }

    private static JSONObject byUrl(List<JSONObject> list, String url) {
        for (JSONObject x : list) if (url != null && url.equals(x.optString("url"))) return x;
        return null;
    }

    /**
     * Looks for a better match or a lighter file (mode), asking the addons again first when `ask`. A source that
     * really answers takes over at the same spot; the one playing now stays next in line in case the new one fails.
     */
    private void look(final String mode, final boolean ask, final String message) throws Exception {
        looking = true;
        final int at = attempt;
        final Store.Meta m = meta;
        final String vid = videoId, url = playingUrl;
        final JSONObject args = switchArgs(mode), settings = store.settingsCopy();
        final boolean dv = host.dvPreferred();
        final List<JSONObject> have = new ArrayList<>(streams);
        final JSONArray addons = ask ? store.addonDescriptors() : null;
        SWITCHER.execute(new Runnable() {
            @Override
            public void run() {
                JSONObject answer = null, found = null;
                List<JSONObject> list = have;
                try {
                    JSONObject playing = byUrl(have, url);
                    args.put("playing", playing != null ? playing : JSONObject.NULL).put("options", rankOptions(m, vid, settings, dv));
                    if (ask) list = askAgain(addons, m, vid);
                    JSONArray all = new JSONArray();
                    for (JSONObject x : list) all.put(x);
                    answer = (JSONObject) SharedCore.call("sourceSwitch", args.put("streams", all));
                    JSONObject pick = answer.optJSONObject("pick");
                    if (pick != null && answers(pick.optString("link"))) found = pick;
                    else if (pick != null) answer.put("dead", pick.optString("link"));
                } catch (Exception e) {
                    Log.w(TAG, "looking for a " + mode + " source", e);
                }
                final JSONObject r = answer, to = found;
                final List<JSONObject> asked = ask ? list : null;
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        if (attempt != at || !active) return;
                        looking = false;
                        if (r == null || !started || finished) return;
                        ideal = r.optBoolean("ideal");
                        if (r.has("dead")) bad.add(r.optString("dead"));
                        if ("lighter".equals(mode) && !r.isNull("capMbps")) {
                            capMbps = r.optDouble("capMbps");
                            capAt = System.currentTimeMillis();
                        }
                        if (asked != null && !asked.isEmpty()) for (JSONObject x : asked) if (byUrl(streams, x.optString("url")) == null) streams.add(x);
                        Log.i(TAG, mode + " source: " + (to != null ? "moving to " + to.optString("quality") : ideal ? "this one is what was asked for" : "none"));
                        // Paused meanwhile: a video never starts by itself, the next look finds it again.
                        if (to == null || paused) return;
                        String q = to.isNull("quality") ? "" : to.optString("quality");
                        moveTo(to, r.optJSONArray("rest"), message != null ? message : "Found a better source" + (q.isEmpty() ? "" : " (" + ("2160p".equals(q) ? "4K" : q) + ")") + ". Switching.");
                    }
                });
            }
        });
    }

    private static final java.util.concurrent.ExecutorService SWITCHER =
            java.util.concurrent.Executors.newSingleThreadExecutor(Net.named("codio-switch", Thread.MIN_PRIORITY));

    /** The addons' sources as they are now, one addon at a time. Background thread. */
    private static List<JSONObject> askAgain(JSONArray addons, Store.Meta m, String vid) throws Exception {
        List<JSONObject> out = new ArrayList<>();
        JSONArray reqs = (JSONArray) SharedCore.call("addonRequests", new JSONObject().put("addons", addons)
                .put("resource", "stream").put("type", m.type).put("id", vid));
        for (int i = 0; i < reqs.length(); i++) {
            JSONObject r = reqs.optJSONObject(i);
            if (!AddonHealth.wait(r.optString("url"), false)) continue;
            try {
                JSONArray got = (JSONArray) SharedCore.call("addonStreams", new JSONObject()
                        .put("answer", new JSONObject(Net.addonNow(r.getString("url")))).put("addon", r.optString("addon")));
                for (int j = 0; j < got.length(); j++) out.add(got.optJSONObject(j));
            } catch (Exception e) {
                Log.w(TAG, r.optString("addon") + ": no sources (" + e.getMessage() + ")");
            }
        }
        return out;
    }

    /** Does this address give a video right now? Background thread. */
    private static boolean answers(String url) {
        try {
            return Boolean.TRUE.equals(SharedCore.call("sourceProbe", Net.head(url)));
        } catch (Exception e) {
            Log.i(TAG, "a source didn't answer (" + e.getClass().getSimpleName() + ")");
            return false;
        }
    }

    private void moveTo(JSONObject to, JSONArray rest, String message) {
        JSONArray list = new JSONArray().put(to);
        JSONObject current = trying != null ? trying.optJSONObject(index) : null;
        if (current != null) list.put(current);
        for (int i = 0; rest != null && i < rest.length(); i++) list.put(rest.optJSONObject(i));
        leaveSpot();
        trying = list;
        host.switching(meta, videoId);
        host.toast(message);
        start(0);
    }

    /**
     * The source stopped in the middle: the next one that answers goes on from the same spot. `ended`: the player gave
     * up (then the same address is tried again first, its link may only have dropped; last when nothing comes from where
     * it stopped, or it got no further than the time before: that part of the file is broken there); otherwise the picture stands
     * still, and nothing changes until another source answers (the internet itself may be gone for a moment).
     */
    private boolean lost(final String reason, final boolean ended) {
        if (trying == null || looking && !ended || !autoPlay.optBoolean("skipOnError", true)) return false;
        final List<JSONObject> list = new ArrayList<>();
        final JSONObject current = trying.optJSONObject(index);
        final boolean again = ended && current != null && System.currentTimeMillis() - startedAt > 60000;
        final boolean stuck = again && playingUrl != null && playingUrl.equals(stoppedUrl) && Math.abs(time - stoppedAt) < 30;
        if (ended) {
            stoppedUrl = playingUrl;
            stoppedAt = time;
        }
        if (again && !stuck) list.add(current);
        if (picking) for (int i = index + 1; i < trying.length(); i++) list.add(trying.optJSONObject(i));
        if (stuck) list.add(current);
        // No other one: this one again, if it answers.
        if (list.isEmpty() && !ended && current != null && !stillLoading() && mayReopen(time)) list.add(current);
        if (list.isEmpty()) return false;
        Log.w(TAG, reason + " At " + Math.round(time) + "s, " + list.size() + " to try.");
        if (ended) {
            leaveSpot();
            attempt++;
            started = false;
            host.switching(meta, videoId);
            host.status("starting", "This source stopped. Reconnecting…");
        }
        looking = true;
        final int at = attempt;
        final double stoodAt = time;
        SWITCHER.execute(new Runnable() {
            @Override
            public void run() {
                int found = -1;
                // The server still sends nothing where it stopped: the others first, or the viewer waits for it all over again.
                if (again && !stuck && list.size() > 1 && !LocalServer.goesOn(current.optString("link"))) list.add(list.remove(0));
                for (int round = 0; found < 0 && round < (ended ? 5 : 1) && attempt == at; round++) {
                    if (round > 0) android.os.SystemClock.sleep(4000);
                    for (int i = 0; found < 0 && i < list.size() && attempt == at; i++) if (answers(list.get(i).optString("link"))) found = i;
                }
                final int n = found;
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        if (attempt != at || !active) return;
                        looking = false;
                        if (n < 0) {
                            if (ended) fail("This source stopped, and no other one answers. Check your internet connection.");
                            return;
                        }
                        // It came back by itself, or the viewer paused it.
                        if (!ended && (paused || Math.abs(time - stoodAt) > 0.5)) return;
                        if (!ended && list.get(n) == current) {
                            reopen(reason);
                            return;
                        }
                        if (!ended) {
                            if (playingUrl != null) bad.add(playingUrl);
                            leaveSpot();
                            host.switching(meta, videoId);
                        }
                        JSONArray next = new JSONArray();
                        for (int i = n; i < list.size(); i++) next.put(list.get(i));
                        trying = next;
                        if (!list.get(n).optString("link").equals(playingUrl)) host.toast(reason + " Moving to another one.");
                        start(0);
                    }
                });
            }
        });
        return true;
    }

    /**
     * The sound and subtitles go on as they were: from the source before this one, or else as they were last picked
     * for this show or movie. The file's own tracks are known a moment after it starts.
     */
    private void sameTracks() {
        final JSONObject k = keepTracks;
        final AddonSubs.Row addon = keepSubs;
        keepTracks = null;
        keepSubs = null;
        final int at = attempt;
        main.postDelayed(new Runnable() {
            @Override
            public void run() {
                if (attempt != at || !active) return;
                try {
                    if (k == null) {
                        recall(at);
                        return;
                    }
                    JSONObject r = (JSONObject) SharedCore.call("matchTracks", k.put("after", tracks));
                    if (!pickedSound) setTrack("aid", r.opt("aid"));
                    if (pickedSubs) return;
                    if (addon != null) subs.play(addon);
                    else setTrack("sid", r.opt("sid"));
                } catch (Exception e) {
                    Log.w(TAG, "tracks not matched", e);
                }
            }
        }, 1500);
    }

    /** What was picked for this show, or Settings' Automatic subtitles, in this file (core/src/tracks.rs); the addons are asked when the file doesn't have it. */
    private void recall(final int at) throws Exception {
        JSONObject saved = remembered();
        boolean auto = Store.subtitlesAuto(host.prefs());
        if (saved == null && !auto) return;
        JSONObject r = (JSONObject) SharedCore.call("recallTracks", new JSONObject().put("saved", saved != null ? saved : JSONObject.NULL)
                .put("auto", auto).put("settings", store.settingsCopy()).put("tracks", tracks).put("aid", aid)
                .put("rows", subs.json() != null ? subs.json() : JSONObject.NULL));
        if (!pickedSound) setTrack("aid", r.opt("aid"));
        if (pickedSubs) return;
        setTrack("sid", r.opt("sid"));
        JSONObject add = r.optJSONObject("add");
        if (add != null) {
            for (AddonSubs.Row row : subs.rows()) {
                if (!row.url.equals(add.optString("url"))) continue;
                subs.play(row);
                return;
            }
        } else if (r.optBoolean("ask")) {
            subs.load(new Runnable() {
                @Override
                public void run() {
                    if (attempt != at || !active) return;
                    try {
                        recall(at);
                    } catch (Exception e) {
                        Log.w(TAG, "subtitles not found again", e);
                    }
                }
            });
        }
    }

    /** Turns a track on ("no": subtitles off); null leaves things as they are. Counts as the viewer's pick: it was. */
    private void setTrack(String kind, Object id) {
        PlayerShell p = host.player();
        if (p == null || id == null || id == JSONObject.NULL) return;
        Object now = "aid".equals(kind) ? aid : sid;
        if (id.toString().equals(String.valueOf(now)) || "no".equals(id) && now == JSONObject.NULL) return;
        VlcShell.userPickAt = android.os.SystemClock.uptimeMillis();
        p.handle("mpv-set-prop", new JSONArray().put(kind).put(id));
    }

    private static final String PICKS = "track_picks";
    /** Shows and movies whose sound and subtitles are remembered. */
    private static final int PICKS_KEPT = 200;

    /** The picks per title, oldest first. */
    private JSONObject picks() {
        try {
            return new JSONObject(host.prefs().getString(Store.perProfile(PICKS), "{}"));
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private JSONObject remembered() {
        return meta != null ? picks().optJSONObject(meta.id) : null;
    }

    /** The viewer picked sound or subtitles in the player's menu: kind "aid" or "sid", id a track's number or "no". */
    void picked(String kind, Object id) {
        if (!active || !started) return;
        if ("aid".equals(kind)) pickedSound = true;
        else {
            pickedSubs = true;
            subs.cancel();
        }
        remember(kind, id instanceof Number ? id : JSONObject.NULL, null);
    }

    private void remember(String kind, Object id, AddonSubs.Row addon) {
        try {
            JSONObject all = picks(), saved = all.optJSONObject(meta.id);
            Object now = SharedCore.call("rememberTracks", new JSONObject().put("saved", saved != null ? saved : JSONObject.NULL).put("kind", kind)
                    .put("id", id).put("tracks", tracks).put("addon", addon != null ? addon.json : JSONObject.NULL));
            all.remove(meta.id);
            while (all.length() >= PICKS_KEPT) all.remove(all.keys().next());
            host.prefs().edit().putString(Store.perProfile(PICKS), all.put(meta.id, now).toString()).apply();
        } catch (Exception e) {
            Log.w(TAG, "the choice of tracks isn't kept", e);
        }
    }

    /** What the player reports (the shell's signals: mpv-prop-change {name, data}, mpv-event-ended {reason, error}). */
    void shell(String signal, Object arg) {
        if (!active || !(arg instanceof JSONObject)) return;
        JSONObject a = (JSONObject) arg;
        if ("mpv-event-video-ready".equals(signal)) {
            if (!a.optBoolean("ready")) fresh = true;
        } else if ("mpv-prop-change".equals(signal)) {
            String name = a.optString("name");
            Object data = a.opt("data");
            if ("pause".equals(name)) paused = Boolean.TRUE.equals(data);
            else if ("cache-buffering-state".equals(name) && data instanceof Number) {
                saysLoading = true;
                loadedLast = ((Number) data).doubleValue();
                loadedAll = loadedLast >= 100;
                loadedAt = android.os.SystemClock.uptimeMillis();
                if (frozenMs > 0) frozenMs = 0; // it is loading
            }
            else if ("track-list".equals(name) && data instanceof JSONArray) {
                tracks = (JSONArray) data;
                subs.tracks(tracks);
            }
            else if ("aid".equals(name)) aid = data instanceof Number ? data : JSONObject.NULL;
            else if ("sid".equals(name)) sid = data instanceof Number ? data : JSONObject.NULL;
            if ("time-pos".equals(name) && data instanceof Number) {
                if (!started && spot >= 0 && !fresh && System.currentTimeMillis() - startedAt < 3000) return;
                if (!started && ((Number) data).doubleValue() > startedFrom + 30 && System.currentTimeMillis() - startedAt < 3000) return;
                double t = ((Number) data).doubleValue();
                if (!started && t > 0) {
                    started = true;
                    failed = false; // it was only slow
                    if (rewound) {
                        // (Progress only moves the spot forward: with the old one left there, none of this would count.)
                        rewound = false;
                        savedAt = System.currentTimeMillis(); // no save at the same moment, from the old spot
                        spotTo(0, StreamHead.seconds(playingUrl));
                    }
                    host.started(meta, videoId);
                    sameTracks();
                }
                if (started && astray(t)) return;
                if (frozenMs >= 0 && t > time) {
                    // It got there. Standing still from here on is a slow source running dry, whatever it had loaded.
                    frozenMs = 0;
                    loadedAll = false;
                }
                time = t;
                if (frozenMs >= 0 && t > frozenAt + 3 && t < frozenAt + 60) frozenMs = -1; // it plays
                else if (frozenMs >= 0 && t < frozenAt) frozenAt = t; // (it begins a little before the place asked for)
                if (started && duration > 0) progress();
            } else if ("duration".equals(name) && data instanceof Number) {
                duration = ((Number) data).doubleValue();
            } else if ("video-params".equals(name) && data instanceof JSONObject && picking && trying != null) {
                JSONObject v = (JSONObject) data;
                width = (int) v.optDouble("dw", v.optDouble("w", 0));
                height = (int) v.optDouble("dh", v.optDouble("h", 0));
                try {
                    Object why = SharedCore.call("autoplayTooSmall", new JSONObject().put("quality", trying.optJSONObject(index).opt("quality"))
                            .put("width", v.optDouble("dw", v.optDouble("w", 0))).put("height", v.optDouble("dh", v.optDouble("h", 0))).put("settings", autoPlay));
                    if (why instanceof String) skip((String) why);
                } catch (Exception ignored) {
                }
            }
        } else if ("mpv-event-ended".equals(signal)) {
            JSONObject err = a.optJSONObject("error");
            if (err != null && err.optBoolean("critical") && !started && autoPlay.optBoolean("skipOnError", true)) {
                skip(err.optString("message", "This source failed to play."));
            } else if (started && (err != null || early()) && lost("This source stopped.", true)) {
                Log.i(TAG, "looking for a source to go on with");
            } else if ("eof".equals(a.optString("reason"))) {
                save(true);
                finished = true;
            } else if (err != null) {
                failed = !started;
                save(true);
                finished = true;
            }
        }
    }

    /** "The end" well before the end: the server cut the file off. */
    private boolean early() {
        return duration > 0 && time > 0 && time < duration - Math.max(60, duration * 0.08);
    }

    /** The video's spot to the library: kept every few seconds, saved now and then. */
    private void progress() {
        progressed = true;
        if (System.currentTimeMillis() - savedAt >= SAVE_EVERY_MS) save(false);
    }

    private void save(final boolean stopping) {
        savedAt = System.currentTimeMillis();
        final Store.Meta m = meta;
        final String vid = videoId;
        final double t = time * 1000, d = duration * 1000;
        final boolean prog = progressed, bad = failed;
        final String next = nextVideoId();
        Net.IO.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject item = engine.progress(Store.preview(m), m.videoMarks(), vid, t, d);
                    if (stopping) item = (JSONObject) SharedCore.call("libraryStopped", new JSONObject().put("item", item)
                            .put("nextVideoId", next != null ? next : JSONObject.NULL).put("progressed", prog).put("failed", bad));
                    engine.put(item);
                } catch (Exception e) {
                    Log.e(TAG, "progress not saved", e);
                }
            }
        });
    }

    Store.Meta meta() {
        return meta;
    }

    String nextVideoId() {
        Store.Video next = meta != null ? meta.next(videoId) : null;
        return next != null ? next.id : null;
    }

    /** The viewer moved the spot (Codio's own controls). */
    void seeked(final double seconds) {
        if (!active || !started) return;
        time = target = frozenAt = seconds;
        odd = -1;
        frozenMs = 0;
        loadedAll = false;
        loadedLast = -1;
        spotTo(seconds, duration);
    }

    /** Moves the library's spot, back too; length in seconds. */
    private void spotTo(final double seconds, double length) {
        final String id = meta.id;
        final double d = Math.max(0, length) * 1000;
        Net.IO.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject it = engine.item(id);
                    if (it != null) engine.put((JSONObject) SharedCore.call("librarySeek", new JSONObject().put("item", it).put("time", seconds * 1000).put("duration", d).put("now", System.currentTimeMillis())));
                } catch (Exception e) {
                    Log.w(TAG, "seek not saved", e);
                }
            }
        });
    }

    /** Leaving the player or the loading screen: the spot is saved and the player stops. */
    void stopPlayer(boolean save) {
        presses++;
        if (!active) return;
        if (save && started && !finished) save(true);
        active = false;
        attempt++;
        PlayerShell p = host.player();
        if (p != null) p.handle("mpv-command", new JSONArray().put("stop"));
        StreamFeed.clear();
    }
}
