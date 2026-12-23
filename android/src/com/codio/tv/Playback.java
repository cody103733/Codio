package com.codio.tv;

import android.os.Handler;
import android.os.Looper;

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
 * Everything runs on the main thread except the requests.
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

        /** Auto-play is off: the viewer picks from the source list. */
        void showList(Store.Meta m, String videoId);

        void sourcesChanged(Store.Sources s);

        void toast(String text);

        boolean dvPreferred();

        boolean tv4k();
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
    private long firstAt;
    /** Auto-play is picking (vs. the viewer chose a source, or only the list is wanted). */
    private boolean picking;
    /** The candidates being tried (frozen once auto-play starts) and which one is playing. */
    private JSONArray trying;
    private int index = -1;
    private String playingUrl;
    private boolean started, progressed, failed;
    private double time, duration;
    private long savedAt;
    private boolean active;
    /** Counts every source start, so a late timer of an earlier one does nothing. */
    private int attempt;

    Playback(Store store, Engine engine, Host host) {
        this.store = store;
        this.engine = engine;
        this.host = host;
    }

    boolean active() {
        return active;
    }

    // ------------------------------------------------------------------ starting

    /** Play: auto-play picks (chosen == null), or this source. */
    void play(Store.Meta m, String vid, Store.Source chosen) {
        stopPlayer(false);
        String want = vid != null ? vid : m.id;
        // The sources may be loading already (the title's page asked for them early).
        boolean same = meta != null && meta.id.equals(m.id) && want.equals(videoId) && (pending > 0 || !streams.isEmpty());
        if (same) {
            trying = null;
            index = -1;
            started = progressed = failed = false;
            time = duration = 0;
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
        autoPlay = autoPlaySettings();
        streams.clear();
        ranked = new JSONArray();
        trying = null;
        index = -1;
        firstAt = 0;
        started = progressed = failed = false;
        time = duration = 0;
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

    JSONObject autoPlaySettings() {
        try {
            JSONObject saved = engine.autoPlay();
            return (JSONObject) SharedCore.call("autoplaySettings", new JSONObject().put("saved", saved != null ? saved : JSONObject.NULL)
                    .put("tv", !BuildConfig.PHONE).put("tv4k", host.tv4k()));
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
        pending = reqs.length();
        publish();
        if (pending == 0) {
            if (active) fail("None of your addons has sources for this.");
            return;
        }
        for (int i = 0; i < reqs.length(); i++) {
            final JSONObject r = reqs.optJSONObject(i);
            Net.IO.execute(new Runnable() {
                @Override
                public void run() {
                    JSONArray got = null;
                    try {
                        JSONObject answer = new JSONObject(Net.get(r.getString("url")));
                        got = (JSONArray) SharedCore.call("addonStreams", new JSONObject().put("answer", answer).put("addon", r.optString("addon")));
                    } catch (Exception e) {
                        Log.w(TAG, r.optString("addon") + ": no sources (" + e.getMessage() + ")");
                    }
                    final JSONArray list = got;
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (s != session) return;
                            pending--;
                            if (list != null) for (int j = 0; j < list.length(); j++) streams.add(list.optJSONObject(j));
                            if (firstAt == 0 && !streams.isEmpty()) {
                                firstAt = System.currentTimeMillis();
                                main.postDelayed(waitTick(s), 500);
                            }
                            rank();
                            publish();
                            if (active && picking && trying == null) {
                                if (ready()) decide();
                                else if (pending == 0 && streams.isEmpty()) fail("No sources found.");
                            }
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

    private void rank() {
        try {
            JSONArray list = new JSONArray();
            for (JSONObject x : streams) list.put(x);
            Object want = SharedCore.call("wantFromVideoId", new JSONObject().put("videoId", videoId).put("name", meta.name != null ? meta.name : JSONObject.NULL));
            JSONObject settings = store.settingsCopy();
            JSONObject options = new JSONObject().put("runtime", meta.runtime != null ? meta.runtime : JSONObject.NULL)
                    .put("audioLanguage", settings != null ? settings.opt("audioLanguage") : JSONObject.NULL)
                    .put("want", want).put("dolbyVision", host.dvPreferred()).put("httpOnly", true);
            ranked = (JSONArray) SharedCore.call("rank", new JSONObject().put("streams", list).put("settings", autoPlay).put("options", options));
        } catch (Exception e) {
            Log.e(TAG, "ranking failed", e);
            ranked = new JSONArray();
        }
    }

    private boolean ready() {
        try {
            JSONObject top = ranked.optJSONObject(0);
            return (Boolean) SharedCore.call("autoplayReady", new JSONObject().put("loading", pending > 0).put("count", ranked.length())
                    .put("waitedMs", firstAt > 0 ? System.currentTimeMillis() - firstAt : 0)
                    .put("topQuality", top != null ? top.opt("quality") : JSONObject.NULL).put("settings", autoPlay));
        } catch (Exception e) {
            return pending == 0;
        }
    }

    /** The list as the source screens read it (Store.Sources). */
    private void publish() {
        try {
            JSONArray list = new JSONArray();
            for (JSONObject x : streams) {
                list.put(new JSONObject().put("addon", x.optString("addonName")).put("name", x.opt("name"))
                        .put("description", x.has("description") ? x.opt("description") : x.opt("title"))
                        .put("href", x.optString("url")).put("url", x.optString("url")));
            }
            JSONObject o = new JSONObject().put("key", meta.type + "/" + meta.id + "/" + videoId).put("loading", pending > 0)
                    .put("streams", list).put("ranked", ranked);
            store.updateSources(o.toString(), new Store.Callback<Store.Sources>() {
                @Override
                public void done(Store.Sources s, Exception error) {
                    host.sourcesChanged(s);
                }
            });
        } catch (Exception e) {
            Log.w(TAG, "source list not shown", e);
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
        started = false;
        playingUrl = c.optString("link");
        String q = c.optString("quality", "");
        host.status("starting", "Starting" + (q.isEmpty() || "null".equals(q) ? "" : " in " + ("2160p".equals(q) ? "4K" : q)) + "…");
        double from = resumeAt();
        Log.i(TAG, "starting source " + (i + 1) + "/" + trying.length() + (q.isEmpty() ? "" : " " + q) + (from > 0 ? " from " + Math.round(from) + "s" : ""));
        com.codio.tv.ui.PlayerState.playingUrl = playingUrl;
        for (String prop : new String[]{"time-pos", "duration", "pause", "paused-for-cache", "aid", "sid", "track-list", "video-params"}) p.handle("mpv-observe-prop", prop);
        JSONArray cmd = new JSONArray().put("loadfile").put(playingUrl).put("replace");
        if (from > 1) cmd.put("start=" + from);
        p.handle("mpv-command", cmd);
        final int s = session, at = attempt;
        int timeout = autoPlay.optInt("startupTimeoutSeconds", 20);
        if (picking && timeout > 0) {
            main.postDelayed(new Runnable() {
                @Override
                public void run() {
                    if (attempt == at && !started && active) skip("This source did not start within " + autoPlay.optInt("startupTimeoutSeconds", 20) + "s.");
                }
            }, timeout * 1000L);
        }
        subtitles(s);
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

    private void skip(String reason) {
        if (trying == null) return;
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

    /** The addons' subtitles for this video, added to the player's list. */
    private void subtitles(final int s) {
        final JSONArray reqs;
        try {
            reqs = (JSONArray) SharedCore.call("addonRequests", new JSONObject().put("addons", store.addonDescriptors())
                    .put("resource", "subtitles").put("type", meta.type).put("id", videoId));
        } catch (Exception e) {
            return;
        }
        for (int i = 0; i < reqs.length(); i++) {
            final JSONObject r = reqs.optJSONObject(i);
            Net.IO.execute(new Runnable() {
                @Override
                public void run() {
                    try {
                        final JSONArray subs = new JSONObject(Net.get(r.getString("url"))).optJSONArray("subtitles");
                        if (subs == null) return;
                        main.post(new Runnable() {
                            @Override
                            public void run() {
                                PlayerShell p = host.player();
                                if (s != session || p == null) return;
                                int added = 0;
                                for (int j = 0; j < subs.length() && added < 40; j++) {
                                    JSONObject sub = subs.optJSONObject(j);
                                    String url = sub != null ? sub.optString("url", "") : "";
                                    if (!url.startsWith("http")) continue;
                                    p.handle("mpv-command", new JSONArray().put("sub-add").put(url).put("auto")
                                            .put(r.optString("addon")).put(sub.optString("lang", "")));
                                    added++;
                                }
                            }
                        });
                    } catch (Exception e) {
                        Log.w(TAG, r.optString("addon") + ": no subtitles (" + e.getMessage() + ")");
                    }
                }
            });
        }
    }

    /** What the player reports (the shell's signals: mpv-prop-change {name, data}, mpv-event-ended {reason, error}). */
    void shell(String signal, Object arg) {
        if (!active || !(arg instanceof JSONObject)) return;
        JSONObject a = (JSONObject) arg;
        if ("mpv-prop-change".equals(signal)) {
            String name = a.optString("name");
            Object data = a.opt("data");
            if ("time-pos".equals(name) && data instanceof Number) {
                double t = ((Number) data).doubleValue();
                if (!started && t > 0) {
                    started = true;
                    host.started(meta, videoId);
                }
                time = t;
                if (started && duration > 0) progress();
            } else if ("duration".equals(name) && data instanceof Number) {
                duration = ((Number) data).doubleValue();
            } else if ("video-params".equals(name) && data instanceof JSONObject && picking && trying != null) {
                JSONObject v = (JSONObject) data;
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
            } else if ("eof".equals(a.optString("reason"))) {
                save(true);
            } else if (err != null) {
                failed = !started;
                save(true);
            }
        }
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
                    JSONObject item = engine.progress(Store.preview(m), videos(m), vid, t, d);
                    if (stopping) item = (JSONObject) SharedCore.call("libraryStopped", new JSONObject().put("item", item)
                            .put("nextVideoId", next != null ? next : JSONObject.NULL).put("progressed", prog).put("failed", bad));
                    engine.put(item);
                } catch (Exception e) {
                    Log.e(TAG, "progress not saved", e);
                }
            }
        });
    }

    private static JSONArray videos(Store.Meta m) {
        JSONArray out = new JSONArray();
        try {
            for (Store.Video v : m.videos) out.put(new JSONObject().put("id", v.id).put("season", v.season).put("episode", v.episode)
                    .put("released", v.released != null ? v.released : JSONObject.NULL));
        } catch (Exception ignored) {
        }
        return out;
    }

    private String nextVideoId() {
        if (meta == null || meta.videos.isEmpty()) return null;
        for (int i = 0; i < meta.videos.size() - 1; i++) if (meta.videos.get(i).id.equals(videoId)) return meta.videos.get(i + 1).id;
        return null;
    }

    /** The viewer moved the spot (Codio's own controls). */
    void seeked(final double seconds) {
        if (!active || !started) return;
        time = seconds;
        final String id = meta.id;
        final double d = duration * 1000;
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
        if (!active) return;
        if (save && started) save(true);
        active = false;
        attempt++;
        PlayerShell p = host.player();
        if (p != null) p.handle("mpv-command", new JSONArray().put("stop"));
    }
}
