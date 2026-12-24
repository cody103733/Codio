package com.codio.tv.ui;

import com.codio.tv.BuildConfig;
import com.codio.tv.Log;
import com.codio.tv.SharedCore;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * What is in Codio's menus, from the shared core (core/menus): the Settings rows, the tabs, the Home pills, the Search
 * and Library filters, the buttons on a title page and the Music sections, with the same wording on every Codio app.
 * Each screen maps the ids to its own pages and actions and draws them in its own style. Asked for once per run (the
 * Fire TV is slow); if the core can't answer, the lists are empty and Settings says why.
 */
final class Menus {
    private Menus() {}

    /** One entry of a page list. labelOn is the label while it is on (the Library button), else the same as label. */
    static final class Item {
        final String id, label, labelOn;
        /** Drawn as an icon (Search and Settings in the TV's top bar). */
        final boolean icon;

        Item(JSONObject o) {
            id = o.optString("id");
            label = o.optString("label");
            labelOn = o.optString("labelOn", label);
            icon = o.optBoolean("icon");
        }
    }

    private static JSONObject menus;
    /** The page lists read so far (some are looked up while drawing). */
    private static final Map<String, List<Item>> lists = new HashMap<>();
    /** Why the core gave no menus, or null. */
    static String error;

    static synchronized JSONObject get() {
        if (menus == null) {
            try {
                Object r = SharedCore.call("menus", new JSONObject().put("platform", BuildConfig.PHONE ? "phone" : "tv"));
                if (!(r instanceof JSONObject)) throw new IllegalStateException("Codio core: no menus");
                menus = (JSONObject) r;
            } catch (Throwable e) {
                // Remembered, so a core without menus isn't asked (and logged) again on every frame.
                Log.e("Codio", "menus", e);
                error = String.valueOf(e.getMessage() != null ? e.getMessage() : e);
                menus = new JSONObject();
            }
        }
        return menus;
    }

    /** The Settings words (more, fewer, moreHelp, fewerHelp, loading, version) and its sections. */
    static JSONObject settings() {
        JSONObject s = get().optJSONObject("settings");
        return s != null ? s : new JSONObject();
    }

    /** A Settings word, e.g. text("loading"). */
    static String text(String name) {
        return settings().optString(name);
    }

    /** A page list (tabs, homePills, searchKinds, libraryFilters, titleButtons, musicSections), in display order. */
    static synchronized List<Item> list(String name) {
        List<Item> l = lists.get(name);
        if (l != null) return l;
        l = new ArrayList<>();
        JSONArray a = get().optJSONArray(name);
        for (int i = 0; a != null && i < a.length(); i++) {
            JSONObject o = a.optJSONObject(i);
            if (o != null) l.add(new Item(o));
        }
        l = Collections.unmodifiableList(l);
        lists.put(name, l);
        return l;
    }

    /** The entry with this id in a page list, or null when this app doesn't show it. */
    static Item find(String name, String id) {
        for (Item it : list(name)) if (it.id.equals(id)) return it;
        return null;
    }

    /** The label of an entry, or "" when there is none. */
    static String label(String name, String id) {
        Item it = find(name, id);
        return it != null ? it.label : "";
    }
}
