package com.codio.tv.ui;

import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;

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

/** Searching every addon that can search, shared by the TV and phone Search screens. */
final class Search {
    /**
     * The Movies / Shows / Both filter, its labels and order from the shared core (see Menus); remembered while the app
     * runs, starts on the first (Both). KIND_TYPE is the type each one keeps, null for both.
     */
    static final String[] KIND_LABEL, KIND_TYPE;
    static int kind = 0;

    static {
        List<String> labels = new ArrayList<>(), types = new ArrayList<>();
        for (Menus.Item it : Menus.list("searchKinds")) {
            if (!it.id.equals("both") && !it.id.equals("movie") && !it.id.equals("series")) continue;
            labels.add(it.label);
            types.add(it.id.equals("both") ? null : it.id);
        }
        KIND_LABEL = labels.toArray(new String[0]);
        KIND_TYPE = types.toArray(new String[0]);
    }

    interface Results {
        /** The results so far, in catalog order without repeats. */
        void results(List<Store.Meta> items);
    }

    private volatile int request = 0;
    /** Catalogs that haven't answered the running search yet. */
    int pending = 0;

    /** The filter is on Both (or there is none). */
    static boolean both() {
        return kind >= KIND_TYPE.length || KIND_TYPE[kind] == null;
    }

    static boolean wanted(String type) {
        String t = kind < KIND_TYPE.length ? KIND_TYPE[kind] : null;
        return t == null || t.equals(type);
    }

    /** Forget the search that's running (its answers are dropped). */
    void cancel() {
        request++;
        pending = 0;
    }

    /** The spelling fix the shown results are for ("Showing results for …"), or null. */
    String fixed;
    /** "Search instead for …": the next run searches exactly what was typed, with no spelling fix. */
    boolean exact;
    /** Popular titles of both kinds (read once per app run), for the spelling fix. */
    private static final List<String> popular = new ArrayList<>();
    private static boolean popularAsked;

    /** Set when the words are a topic but there is no TMDB key to look it up with: what to tell the viewer. */
    String note;

    private static final Handler main = new Handler(Looper.getMainLooper());
    /** Titles found by topic wait this long for a good first look before titles found by name show. */
    private static final long HOLD_MS = 4000;
    private String q;
    private Store store;
    private Results out;
    private List<Store.Catalog> cats;
    /** Each catalog's answer so far, and whether all are in. */
    private List<List<Store.Meta>> parts;
    private boolean namesDone, fixTried;
    /** Titles found by topic, where they go (the core's topicPlace), and whether more are coming. */
    private List<Store.Meta> topic;
    private int topicPlace;
    private boolean topicBusy;
    private long startedAt;

    /** Asks every catalog that can search, and TMDB when the words are a topic ("christmas movies"); false when there
     *  is nothing to ask (for the chosen kind). The shared core (core/src/search.rs) makes one list: best match first,
     *  then by popularity, movies and shows taking turns. When nothing fits well, it fixes the spelling from titles
     *  Codio knows and shows those results instead. */
    boolean run(final Store store, final String q, final Results out) {
        final int id = ++request;
        this.store = store;
        this.q = q;
        this.out = out;
        fixed = null;
        note = null;
        fixTried = false;
        parts = new ArrayList<>();
        topic = new ArrayList<>();
        topicBusy = false;
        startedAt = SystemClock.uptimeMillis();
        loadPopular(store);
        cats = new ArrayList<>();
        for (Store.Catalog cat : store.searchCatalogs()) if (wanted(cat.type)) cats.add(cat);
        namesDone = cats.isEmpty();
        askTopic(q, id);
        pending = cats.size() + (topicBusy ? 1 : 0);
        ask(store, cats, q, id, new Done() {
            @Override
            public void part(List<List<Store.Meta>> now, boolean last) {
                parts = now;
                namesDone = last;
                update(id);
            }
        });
        if (topicBusy) main.postDelayed(() -> update(id), HOLD_MS + 50);
        return pending > 0;
    }

    /** Shows what there is so far, and tries the spelling fix once everything is in and nothing fits. */
    private void update(final int id) {
        if (id != request || fixed != null) return;
        // Christmas films are on their way: don't show other titles first and then move them.
        if (topicBusy && topicPlace < 2 && topic.isEmpty() && SystemClock.uptimeMillis() - startedAt < HOLD_MS) return;
        final Object[] r = merge(q, parts, topic, topicPlace);
        @SuppressWarnings("unchecked") final List<Store.Meta> items = (List<Store.Meta>) r[0];
        boolean last = namesDone && !topicBusy;
        String fix = last && !fixTried && !exact && !cats.isEmpty() && (Integer) r[1] >= 3 ? suggest(store, q) : null;
        if (last) fixTried = true;
        if (fix == null) {
            if (last) pending = 0;
            out.results(items);
            return;
        }
        final List<List<Store.Meta>> first = parts;
        final String f = fix;
        ask(store, cats, f, id, new Done() {
            @Override
            public void part(List<List<Store.Meta>> more, boolean done) {
                if (!done) return;
                pending = 0;
                List<List<Store.Meta>> all = new ArrayList<>(more);
                all.addAll(first);
                Object[] r2 = merge(f, all, null, 0);
                if ((Integer) r2[1] < 3) fixed = f;
                @SuppressWarnings("unchecked") List<Store.Meta> items2 = (List<Store.Meta>) r2[0];
                out.results(fixed != null ? items2 : items);
            }
        });
    }

    // ------------------------------------------------------------------ by topic (core/src/topic.rs)

    /** One step of the core's topic search: what to ask TMDB next and the titles so far; null when q is no topic. */
    private static JSONObject topicStep(String q, String kind, JSONObject answers) {
        try {
            Object r = SharedCore.call("topicSearch", new JSONObject().put("query", q).put("kind", kind).put("day", ForYou.today())
                    .put("hasKey", CastInfo.key() != null).put("answers", answers));
            return r instanceof JSONObject ? (JSONObject) r : null;
        } catch (Exception e) {
            Log.w("search", "core topic search failed: " + e.getMessage());
            return null;
        }
    }

    private void askTopic(final String q, final int id) {
        final String kind = both() ? "both" : KIND_TYPE[Search.kind];
        final JSONObject first = topicStep(q, kind, new JSONObject());
        if (first == null) return;
        if (first.optBoolean("needsKey")) {
            note = Menus.label("searchHint", "topicKey");
            return;
        }
        topicPlace = first.optInt("place", 2);
        topicBusy = true;
        Net.IO.execute(() -> {
            JSONObject answers = new JSONObject(), step = first;
            try {
                // The keywords, the titles, then their IMDb ids in two goes.
                for (int turn = 0; turn < 8 && step != null && id == request; turn++) {
                    JSONArray need = step.optJSONArray("need");
                    if (need == null || need.length() == 0) break;
                    List<String> paths = new ArrayList<>();
                    for (int i = 0; i < need.length(); i++) paths.add(need.getString(i));
                    List<JSONObject> got = ForYou.parallel(paths, ForYou::get);
                    for (int i = 0; i < paths.size(); i++) answers.put(paths.get(i), got.get(i) != null ? got.get(i) : JSONObject.NULL);
                    step = topicStep(q, kind, answers);
                    showTopic(step, id);
                }
            } catch (Exception e) {
                Log.w("search", "topic search failed: " + e.getMessage());
            }
            main.post(() -> {
                if (id != request) return;
                topicBusy = false;
                update(id);
            });
        });
    }

    private void showTopic(JSONObject step, final int id) {
        JSONArray a = step != null ? step.optJSONArray("items") : null;
        if (a == null || a.length() == 0) return;
        final List<Store.Meta> items = new ArrayList<>();
        for (int i = 0; i < a.length(); i++) items.add(Store.Meta.parse(a.optJSONObject(i)));
        main.post(() -> {
            if (id != request) return;
            topic = items;
            update(id);
        });
    }

    private interface Done {
        void part(List<List<Store.Meta>> parts, boolean last);
    }

    private void ask(Store store, List<Store.Catalog> cats, String q, final int id, final Done done) {
        final List<List<Store.Meta>> parts = new ArrayList<>();
        for (int i = 0; i < cats.size(); i++) parts.add(null);
        final int[] left = {cats.size()};
        for (int i = 0; i < cats.size(); i++) {
            final int slot = i;
            store.loadCatalog(cats.get(i), null, 0, q, new Store.Callback<List<Store.Meta>>() {
                @Override
                public void done(List<Store.Meta> result, Exception error) {
                    if (id != request) return;
                    left[0]--;
                    if (pending > 1) pending--;
                    List<Store.Meta> got = new ArrayList<>();
                    if (result != null) for (Store.Meta m : result) if (wanted(m.type)) got.add(m);
                    parts.set(slot, got);
                    List<List<Store.Meta>> now = new ArrayList<>();
                    for (List<Store.Meta> p : parts) if (p != null) now.add(p);
                    done.part(now, left[0] == 0);
                }
            });
        }
    }

    /** {items, best fit} from the core (best 4: nothing fits well). */
    private static Object[] merge(String q, List<List<Store.Meta>> parts, List<Store.Meta> topic, int topicPlace) {
        Map<String, Store.Meta> byId = new HashMap<>();
        List<Store.Meta> plain = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        try {
            JSONArray lists = new JSONArray();
            for (List<Store.Meta> p : parts) {
                JSONArray l = new JSONArray();
                for (Store.Meta m : p) {
                    String key = m.type + m.id;
                    if (!byId.containsKey(key)) byId.put(key, m);
                    if (seen.add(key)) plain.add(m);
                    l.put(new JSONObject().put("id", key).put("name", m.name != null ? m.name : ""));
                }
                lists.put(l);
            }
            JSONArray about = new JSONArray();
            if (topic != null) for (Store.Meta m : topic) {
                String key = m.type + m.id;
                if (!byId.containsKey(key)) byId.put(key, m);
                if (seen.add(key)) plain.add(m);
                about.put(new JSONObject().put("id", key));
            }
            JSONObject r = (JSONObject) SharedCore.call("searchMerge", new JSONObject().put("query", q).put("lists", lists)
                    .put("topic", about).put("topicPlace", topicPlace));
            JSONArray items = r.getJSONArray("items");
            List<Store.Meta> out = new ArrayList<>();
            for (int i = 0; i < items.length(); i++) {
                Store.Meta m = byId.get(items.getJSONObject(i).optString("id"));
                if (m != null) out.add(m);
            }
            return new Object[]{out, r.optInt("best", 4)};
        } catch (Exception e) {
            Log.w("search", "core merge failed: " + e.getMessage());
            return new Object[]{plain, 4};
        }
    }

    private static String suggest(Store store, String q) {
        try {
            JSONArray titles = new JSONArray();
            synchronized (popular) {
                for (String t : popular) titles.put(t);
            }
            for (Store.Meta m : store.libraryItems(null)) if (m.name != null) titles.put(m.name);
            Object r = SharedCore.call("searchSuggest", new JSONObject().put("query", q).put("titles", titles));
            return r instanceof String ? (String) r : null;
        } catch (Exception e) {
            return null;
        }
    }

    private static void loadPopular(Store store) {
        if (popularAsked) return;
        popularAsked = true;
        for (String t : new String[]{"movie", "series"}) {
            List<Store.Catalog> c = store.discoverCatalogs(t);
            if (c.isEmpty()) continue;
            store.loadCatalog(c.get(0), null, 0, null, new Store.Callback<List<Store.Meta>>() {
                @Override
                public void done(List<Store.Meta> result, Exception error) {
                    if (result == null) {
                        popularAsked = false;
                        return;
                    }
                    synchronized (popular) {
                        for (Store.Meta m : result) if (m.name != null) popular.add(m.name);
                    }
                }
            });
        }
    }

    // ------------------------------------------------------------------ recent searches (kept on this device)

    private static final String RECENT = "recent_searches";
    private static final int MAX_RECENT = 8;

    static List<String> recent(SharedPreferences prefs) {
        List<String> out = new ArrayList<>();
        try {
            JSONArray a = new JSONArray(prefs.getString(RECENT, "[]"));
            for (int i = 0; i < a.length(); i++) out.add(a.getString(i));
        } catch (Exception ignored) {
        }
        return out;
    }

    /** Puts q at the front of the recent searches (called when a result is opened). */
    static void remember(SharedPreferences prefs, String q) {
        q = q.trim();
        if (q.length() < 2) return;
        JSONArray a = new JSONArray().put(q);
        for (String old : recent(prefs)) if (!old.equalsIgnoreCase(q) && a.length() < MAX_RECENT) a.put(old);
        prefs.edit().putString(RECENT, a.toString()).apply();
    }

    static void clearRecent(SharedPreferences prefs) {
        prefs.edit().remove(RECENT).apply();
    }
}
