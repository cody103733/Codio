package com.codio.tv.ui;

import android.os.Handler;
import android.os.Looper;
import com.codio.tv.Log;
import com.codio.tv.SharedCore;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * The Calendar (Library > Calendar): when the next episodes and movies of what you follow come out.
 *
 * Follows the movies and shows in the Library plus the shows watched in the last six months (at most 60, the most
 * recent first). Dates come from each title's page at the catalog addon (Cinemeta lists every episode, also the ones
 * still to come). Shared by the TV (CalendarScreen) and the phone (PhoneCalendar). The rules (which titles, which
 * dates, the days and their headings) are in Codio's shared core (core/src/calendar.rs), the same on every app; this
 * class fetches the pages. See DESIGN.md "Calendar".
 */
public final class ReleaseCalendar {
    private ReleaseCalendar() {}

    /** One row: a movie, an episode, or several episodes of a show that come out the same day. */
    public static final class Item {
        public String showId, type, name, poster, videoId, title;
        public int season, episode, lastEpisode;
        /** Episodes of the show out that day (1 for a movie). */
        public int count = 1;
        /** The local day it comes out, "yyyy-MM-dd", and "Today", "Friday" or "13 Dec". */
        public String day, shortDay;
        public long released;

        /** "S2 E5 · Title", "S2 E1–E8 · 8 episodes" or "Movie". */
        public String line() {
            if ("movie".equals(type)) return "Movie";
            if (count > 1) return "S" + season + " E" + episode + "–E" + lastEpisode + " · " + count + " episodes";
            return "S" + season + " E" + episode + (title == null || title.isEmpty() ? "" : " · " + title);
        }

        public Store.Meta meta(Store store) {
            Store.LibraryEntry e = store.libraryEntry(showId);
            if (e != null && e.meta != null) return e.meta;
            Store.Meta m = new Store.Meta();
            m.id = showId;
            m.type = type;
            m.name = name;
            m.poster = poster;
            return m;
        }
    }

    /** A day heading and its rows. */
    public static final class Section {
        public String day, heading;
        public final List<Item> items = new ArrayList<>();
    }

    private static final long REFRESH_EVERY = 6 * 3600_000L;

    private static final Handler main = new Handler(Looper.getMainLooper());
    private static final ExecutorService POOL = Executors.newFixedThreadPool(4, Net.named("codio-calendar", Thread.NORM_PRIORITY - 1));
    private static volatile List<Section> sections = new ArrayList<>();
    private static volatile String next;
    private static volatile boolean loading, loaded;
    private static String sig = "";
    private static long checked;
    private static final List<Runnable> listeners = new ArrayList<>();

    public static boolean loading() {
        return loading;
    }

    public static boolean loaded() {
        return loaded;
    }

    /** Main thread: run r whenever the rows changed. */
    public static void listen(Runnable r) {
        if (!listeners.contains(r)) listeners.add(r);
    }

    public static void unlisten(Runnable r) {
        listeners.remove(r);
    }

    /**
     * Main thread. Reads the titles again when what's followed changed or the last read is older than six hours
     * (force: always).
     */
    public static void refresh(Store store, boolean force) {
        if (!store.profileLoaded || loading) return;
        final List<JSONObject> titles = new ArrayList<>();
        try {
            JSONArray library = new JSONArray();
            for (Store.LibraryEntry e : store.libraryEntries()) {
                JSONObject o = new JSONObject().put("id", e.id).put("type", e.type).put("removed", e.removed).put("temp", e.temp);
                if (e.meta != null) o.put("name", e.meta.name).put("poster", e.meta.poster);
                if (e.lastWatched != null) o.put("lastWatched", e.lastWatched);
                if (e.mtime != null) o.put("mtime", e.mtime);
                library.put(o);
            }
            JSONArray t = (JSONArray) SharedCore.call("calendarTitles", new JSONObject().put("library", library).put("now", System.currentTimeMillis()));
            for (int i = 0; i < t.length(); i++) titles.add(t.getJSONObject(i));
        } catch (Exception e) {
            Log.w("CodioCalendar", "titles not read: " + e);
            return;
        }
        final List<Store.Addon> addons = store.addons();
        StringBuilder sb = new StringBuilder();
        for (JSONObject e : titles) sb.append(e.optString("type")).append('/').append(e.optString("id")).append(',');
        sb.append('|');
        for (Store.Addon a : addons) sb.append(a.base).append(',');
        String s = sb.toString();
        if (!force && s.equals(sig) && System.currentTimeMillis() - checked < REFRESH_EVERY) return;
        sig = s;
        loading = true;
        if (titles.isEmpty()) {
            finish(new JSONArray());
            return;
        }
        final List<JSONObject> found = Collections.synchronizedList(new ArrayList<JSONObject>());
        final AtomicInteger left = new AtomicInteger(titles.size());
        for (final JSONObject t : titles) {
            POOL.execute(new Runnable() {
                @Override
                public void run() {
                    try {
                        found.addAll(itemsFor(t, addons));
                    } catch (Throwable ignored) {
                    }
                    if (left.decrementAndGet() == 0) {
                        final JSONArray all = new JSONArray();
                        synchronized (found) {
                            for (JSONObject o : found) all.put(o);
                        }
                        main.post(new Runnable() {
                            @Override
                            public void run() {
                                finish(all);
                            }
                        });
                    }
                }
            });
        }
    }

    private static void finish(JSONArray all) {
        page(all);
        checked = System.currentTimeMillis();
        loading = false;
        loaded = true;
        for (Runnable r : new ArrayList<>(listeners)) r.run();
    }

    private static JSONArray lastItems = new JSONArray();

    /** Lays the rows out in days (again at midnight: "Tomorrow" becomes "Today"). */
    private static void page(JSONArray all) {
        lastItems = all;
        lastDay = dayKey(System.currentTimeMillis());
        List<Section> out = new ArrayList<>();
        String n = null;
        try {
            JSONObject p = (JSONObject) SharedCore.call("calendarPage", new JSONObject().put("items", all).put("now", System.currentTimeMillis()).put("tz", tz()));
            JSONArray secs = p.getJSONArray("sections");
            for (int i = 0; i < secs.length(); i++) {
                JSONObject so = secs.getJSONObject(i);
                Section s = new Section();
                s.day = so.optString("day");
                s.heading = so.optString("heading");
                JSONArray its = so.getJSONArray("items");
                for (int k = 0; k < its.length(); k++) s.items.add(item(its.getJSONObject(k)));
                out.add(s);
            }
            n = p.isNull("next") ? null : p.optString("next", null);
        } catch (Exception e) {
            Log.w("CodioCalendar", "page not laid out: " + e);
        }
        sections = out;
        next = n;
    }

    private static String lastDay = "";

    private static Item item(JSONObject o) {
        Item i = new Item();
        i.showId = o.optString("showId");
        i.type = o.optString("type");
        i.name = o.optString("name");
        i.poster = o.has("poster") ? o.optString("poster") : null;
        i.videoId = o.optString("videoId");
        i.title = o.optString("title");
        i.season = o.optInt("season");
        i.episode = o.optInt("episode");
        i.lastEpisode = o.optInt("lastEpisode");
        i.count = o.optInt("count", 1);
        i.day = o.optString("day");
        i.shortDay = o.optString("shortDay");
        i.released = o.optLong("released");
        return i;
    }

    /** This device's offset from UTC now, in minutes. */
    private static int tz() {
        return TimeZone.getDefault().getOffset(System.currentTimeMillis()) / 60000;
    }

    /** The days to show: today and later first, then what came out in the past week (newest first). */
    public static List<Section> sections() {
        if (!lastDay.equals(dayKey(System.currentTimeMillis()))) page(lastItems);
        return sections;
    }

    /** "Next: Show S2 E5 · Friday", or what the row says while there is nothing yet. */
    public static String nextLine() {
        if (!lastDay.equals(dayKey(System.currentTimeMillis()))) page(lastItems);
        if (next != null) return next;
        return loaded ? "Upcoming episodes and movies" : "Looking for release dates…";
    }

    // ------------------------------------------------------------------ reading

    private static List<JSONObject> itemsFor(JSONObject t, List<Store.Addon> addons) {
        List<JSONObject> out = new ArrayList<>();
        String id = t.optString("id"), type = t.optString("type");
        for (Store.Addon a : addons) {
            if (!a.supports("meta", type, id)) continue;
            try {
                JSONObject r = new JSONObject(Net.get(a.base + "/meta/" + Store.enc(type) + "/" + Store.enc(id) + ".json"));
                JSONObject m = r.optJSONObject("meta");
                if (m == null) continue;
                JSONArray items = (JSONArray) SharedCore.call("calendarItems",
                        new JSONObject().put("meta", m).put("title", t).put("now", System.currentTimeMillis()).put("tz", tz()));
                for (int i = 0; i < items.length(); i++) out.add(items.getJSONObject(i));
                return out;
            } catch (Exception ignored) {
            }
        }
        return out;
    }

    static String dayKey(long ms) {
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date(ms));
    }
}
