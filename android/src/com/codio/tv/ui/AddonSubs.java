package com.codio.tv.ui;

import android.os.Handler;
import android.os.Looper;

import com.codio.tv.Log;
import com.codio.tv.SharedCore;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The subtitles the addons have for the video that plays (rules in core/src/tracks.rs). The addons are asked when a
 * menu wants the list or a remembered choice needs it, and a file goes to the player only once it is picked: the
 * player opens every subtitle file it gets, which makes starting and seeking slow. Main thread.
 */
public final class AddonSubs {
    private static final String TAG = "CodioSubs";
    /** Subtitles that were picked show up as a track within this time, or they didn't load. */
    private static final long LOAD_MS = 20000;
    private static final ExecutorService ASK = Executors.newFixedThreadPool(3, Net.named("codio-subs", Thread.NORM_PRIORITY - 1));

    /** What this needs from the playing video. */
    public interface Video {
        /** Arguments for the core's subtitleRequests: {addons, type, id, stream}. */
        JSONObject request() throws Exception;

        /** Arguments for the core's subtitleLanguages: {saved, settings}. */
        JSONObject languages() throws Exception;

        /** Hands the player a subtitle file. */
        void add(String url);

        /** Turns a subtitle track on. */
        void select(int id);

        /** The viewer picked these in the menu. */
        void chosen(Row row);

        void toast(String text);
    }

    public static final class Row {
        public final JSONObject json;
        public final String url, label, detail;

        Row(JSONObject o) {
            json = o;
            url = o.optString("url");
            label = o.optString("label");
            detail = o.optString("detail");
        }
    }

    private final Video video;
    private final Handler main = new Handler(Looper.getMainLooper());
    private int session;
    private JSONArray requests;
    private JSONArray json;
    private List<Row> rows;
    private boolean loading;
    private final List<Runnable> then = new ArrayList<>();
    /** Files the player has, and their track ids. */
    private final Map<String, Integer> added = new HashMap<>();
    /** Handed to the player, its track isn't there yet; and the subtitle tracks there were before. */
    private Row waiting;
    private final Set<Integer> before = new HashSet<>();
    private JSONArray tracks = new JSONArray();
    private int pick;

    public AddonSubs(Video video) {
        this.video = video;
    }

    /** Another movie or episode. */
    public void reset() {
        session++;
        requests = null;
        json = null;
        rows = null;
        loading = false;
        then.clear();
        newFile();
    }

    /** The player opens a new file, without the subtitles added to the last one. */
    public void newFile() {
        pick++;
        waiting = null;
        added.clear();
        tracks = new JSONArray();
    }

    private JSONArray requests() {
        if (requests == null) {
            try {
                requests = (JSONArray) SharedCore.call("subtitleRequests", video.request());
            } catch (Exception e) {
                Log.w(TAG, "no subtitle requests", e);
                requests = new JSONArray();
            }
        }
        return requests;
    }

    /** Some addon may have subtitles for this video. */
    public boolean available() {
        return requests().length() > 0;
    }

    public boolean loading() {
        return loading;
    }

    /** The list, empty until it has loaded. */
    public List<Row> rows() {
        return rows != null ? rows : new ArrayList<Row>();
    }

    /** The list as the core gave it; null before it has loaded. */
    public JSONArray json() {
        return json;
    }

    /** Loads the list unless it is there already, then runs done (not when another video starts meanwhile). */
    public void load(Runnable done) {
        if (rows != null) {
            if (done != null) done.run();
            return;
        }
        if (done != null) then.add(done);
        if (loading) return;
        final JSONArray reqs = requests();
        final JSONObject[] answers = new JSONObject[reqs.length()];
        final int[] left = {reqs.length()};
        final int s = session;
        loading = true;
        if (reqs.length() == 0) {
            show(new JSONArray());
            return;
        }
        JSONArray urls = new JSONArray();
        for (int i = 0; i < reqs.length(); i++) urls.put(reqs.optJSONObject(i).optString("url"));
        String[] plan = AddonHealth.plan(urls, true);
        for (String p : plan) if (!p.equals("ask")) left[0]--;
        for (int i = 0; i < reqs.length(); i++) {
            if (plan[i].equals("check")) AddonHealth.check(urls.optString(i));
            if (!plan[i].equals("ask")) continue;
            final int n = i;
            final JSONObject r = reqs.optJSONObject(i);
            ASK.execute(new Runnable() {
                @Override
                public void run() {
                    JSONObject got = null;
                    try {
                        got = new JSONObject().put("addon", r.optString("addon")).put("answer", new JSONObject(Net.addon(r.getString("url"))));
                    } catch (Exception e) {
                        Log.w(TAG, r.optString("addon") + ": no subtitles (" + e.getMessage() + ")");
                    }
                    final JSONObject answer = got;
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (s != session) return;
                            answers[n] = answer;
                            if (--left[0] == 0) list(answers, s);
                        }
                    });
                }
            });
        }
    }

    private void list(final JSONObject[] answers, final int s) {
        final JSONArray all = new JSONArray();
        for (JSONObject a : answers) if (a != null) all.put(a);
        JSONObject who = null;
        try {
            who = video.languages();
        } catch (Exception ignored) {
        }
        final JSONObject languages = who;
        ASK.execute(new Runnable() {
            @Override
            public void run() {
                JSONArray got = new JSONArray();
                try {
                    got = (JSONArray) SharedCore.call("subtitleRows", new JSONObject().put("answers", all)
                            .put("languages", SharedCore.call("subtitleLanguages", languages)));
                } catch (Exception e) {
                    Log.e(TAG, "subtitle list", e);
                }
                final JSONArray list = got;
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        if (s == session) show(list);
                    }
                });
            }
        });
    }

    private void show(JSONArray list) {
        loading = false;
        json = list;
        rows = new ArrayList<>();
        for (int i = 0; i < list.length(); i++) rows.add(new Row(list.optJSONObject(i)));
        Log.i(TAG, rows.size() + " subtitles from addons");
        List<Runnable> run = new ArrayList<>(then);
        then.clear();
        for (Runnable r : run) r.run();
    }

    /** The viewer picked these. */
    public void choose(Row row) {
        video.chosen(row);
        play(row);
    }

    public void play(final Row row) {
        final int p = ++pick;
        Integer id = added.get(row.url);
        if (id != null) {
            waiting = null;
            video.select(id);
            return;
        }
        waiting = row;
        before.clear();
        before.addAll(subs(tracks));
        video.add(row.url);
        main.postDelayed(new Runnable() {
            @Override
            public void run() {
                if (pick != p || waiting != row) return;
                waiting = null;
                Log.w(TAG, "subtitles didn't load");
                video.toast("Those subtitles didn't load. Try another one.");
            }
        }, LOAD_MS);
    }

    /** The viewer went for something else (off, or a track of the video's own). */
    public void cancel() {
        pick++;
        waiting = null;
    }

    private static List<Integer> subs(JSONArray tracks) {
        List<Integer> out = new ArrayList<>();
        for (int i = 0; i < tracks.length(); i++) {
            JSONObject t = tracks.optJSONObject(i);
            if (t != null && "sub".equals(t.optString("type"))) out.add(t.optInt("id", -1));
        }
        return out;
    }

    /** The player's track list changed. */
    public void tracks(JSONArray list) {
        tracks = list;
        if (waiting == null) return;
        for (int id : subs(list)) {
            if (before.contains(id) || added.containsValue(id)) continue;
            added.put(waiting.url, id);
            Log.i(TAG, "addon subtitles on: " + waiting.label + ", track " + id);
            waiting = null;
            video.select(id);
            return;
        }
    }

    /** The video's own subtitle tracks among these. */
    static List<PlayerState.Track> own(List<PlayerState.Track> subs, AddonSubs addon) {
        if (addon == null || addon.added.isEmpty()) return subs;
        List<PlayerState.Track> out = new ArrayList<>();
        for (PlayerState.Track t : subs) if (!addon.owns(t.id)) out.add(t);
        return out;
    }

    /** This track came from an addon: menus list it there, not among the video's own. */
    public boolean owns(int trackId) {
        return added.containsValue(trackId);
    }

    /** On their way to the screen. */
    public boolean waitingFor(Row row) {
        return waiting != null && waiting.url.equals(row.url);
    }

    public boolean on(Row row, int sid) {
        Integer id = added.get(row.url);
        return waiting != null ? waitingFor(row) : id != null && id == sid;
    }

    /** The addon subtitles that are on (or on their way), or null. */
    public Row current(int sid) {
        if (waiting != null) return waiting;
        for (Row r : rows()) if (on(r, sid)) return r;
        return null;
    }
}
