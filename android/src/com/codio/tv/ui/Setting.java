package com.codio.tv.ui;

import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * One row of Settings, as the shared core lists it (core/menus/settings.json, see Menus): a choice with a fixed list of
 * values, kept where this app has always kept it, or an action the screen handles itself (looked up by id).
 */
final class Setting {
    /**
     * Where a value lives: with Smart auto-play (the engine's storage), on this device only, in the synced profile, or
     * on this device for each profile (falls back to the old device-wide value until the profile changes it). ACTION is
     * a row with no value of its own (Account, Addons, Legal...).
     */
    static final int AUTOPLAY = 0, DEVICE = 1, PROFILE = 2, DEVICE_PROFILE = 3, ACTION = 4;

    final String id, section, label, help, key;
    final int kind;
    final Object dflt;
    final Object[] values;
    final String[] labels;
    /** Left/Right step through the values without wrapping around (a slider, e.g. Audio sync). */
    final boolean slider;
    /** Rarely changed: under "More options" at the end of its section. */
    final boolean extra;
    /** The setting this one belongs to: it isn't shown while that one is off. */
    private final String underId;
    private Setting parent;

    private Setting(String section, JSONObject r) {
        this.section = section;
        id = r.optString("id");
        label = r.optString("label");
        help = r.optString("help");
        kind = "choice".equals(r.optString("kind")) ? kind(r.optString("store")) : ACTION;
        key = r.optString("key");
        dflt = plain(r.opt("default"));
        JSONArray v = r.optJSONArray("values"), l = r.optJSONArray("labels");
        int n = v != null ? v.length() : 0;
        values = new Object[n];
        labels = new String[n];
        for (int i = 0; i < n; i++) {
            values[i] = plain(v.opt(i));
            labels[i] = l != null ? l.optString(i, String.valueOf(values[i])) : String.valueOf(values[i]);
        }
        slider = r.optBoolean("slider");
        extra = r.optBoolean("extra");
        underId = r.isNull("under") ? null : r.optString("under");
    }

    /** Shown now: not when the setting it belongs to is off. */
    boolean applies(Store store, SharedPreferences prefs) {
        if (parent == null) return true;
        Object v = parent.current(store, prefs);
        return !Boolean.FALSE.equals(v) && !"off".equals(v);
    }

    Object current(Store store, SharedPreferences prefs) {
        if (kind == AUTOPLAY) return store.autoPlay.has(key) ? store.autoPlay.opt(key) : dflt;
        if (kind == PROFILE) {
            JSONObject st = store.profileJson.optJSONObject("settings");
            return st != null && st.has(key) ? st.opt(key) : dflt;
        }
        if (kind == DEVICE_PROFILE) return prefs.getString(Store.perProfile(key), prefs.getString(key, String.valueOf(dflt)));
        if (dflt instanceof Boolean) return prefs.getBoolean(key, (Boolean) dflt);
        if (dflt instanceof Integer) return prefs.getInt(key, (Integer) dflt);
        return prefs.getString(key, String.valueOf(dflt));
    }

    int index(Store store, SharedPreferences prefs) {
        Object v = current(store, prefs);
        for (int i = 0; i < values.length; i++) {
            if (values[i] instanceof Number && v instanceof Number) {
                if (((Number) values[i]).doubleValue() == ((Number) v).doubleValue()) return i;
            } else if (String.valueOf(values[i]).equals(String.valueOf(v))) {
                return i;
            }
        }
        return -1;
    }

    String value(Store store, SharedPreferences prefs) {
        int i = index(store, prefs);
        return i >= 0 ? labels[i] : String.valueOf(current(store, prefs));
    }

    /** The value one step along (dir -1 or 1): wraps around, or stops at the ends for a slider. */
    int stepped(Store store, SharedPreferences prefs, int dir) {
        int i = index(store, prefs);
        Object v = current(store, prefs);
        if (i < 0 && slider && v instanceof Number) {
            // A value between two steps: carry on from the nearest one.
            for (int k = 0; k < values.length; k++) {
                if (i < 0 || Math.abs(((Number) values[k]).doubleValue() - ((Number) v).doubleValue())
                        < Math.abs(((Number) values[i]).doubleValue() - ((Number) v).doubleValue())) i = k;
            }
        }
        if (i < 0) return 0;
        if (slider) return Math.max(0, Math.min(values.length - 1, i + dir));
        return (i + dir + values.length) % values.length;
    }

    /** Saves value n. False when the synced profile hasn't loaded yet (nothing was saved). */
    boolean set(int n, Store store, TvView.Host host) {
        if (n < 0 || n >= values.length) return true;
        Object v = values[n];
        try {
            if (kind == AUTOPLAY) {
                store.autoPlay.put(key, v);
                host.saveAutoPlay(store.autoPlay.toString());
            } else if (kind == PROFILE) {
                JSONObject st = store.profileJson.optJSONObject("settings");
                if (st == null) return false;
                JSONObject all = store.settingsCopy();
                all.put(key, v);
                st.put(key, v);
                store.changedHere();
                host.dispatch(Core.ctx("UpdateSettings", all));
            } else if (kind == DEVICE_PROFILE) {
                host.prefs().edit().putString(Store.perProfile(key), String.valueOf(v)).apply();
            } else {
                SharedPreferences.Editor e = host.prefs().edit();
                if (v instanceof Boolean) e.putBoolean(key, (Boolean) v);
                else if (v instanceof Integer) e.putInt(key, (Integer) v);
                else e.putString(key, String.valueOf(v));
                e.apply();
                if ("audio_delay_ms".equals(key)) host.audioSyncChanged();
                if (NewEpisodes.PREF.equals(key)) host.newEpisodeAlertsChanged();
            }
        } catch (Exception ignored) {
        }
        return true;
    }

    // ------------------------------------------------------------------ the list

    /** Every row of Settings in the order shown, from the shared core (see Menus): choices and actions. */
    static List<Setting> all() {
        List<Setting> l = new ArrayList<>();
        JSONArray sections = Menus.settings().optJSONArray("sections");
        for (int i = 0; sections != null && i < sections.length(); i++) {
            JSONObject sec = sections.optJSONObject(i);
            JSONArray rows = sec != null ? sec.optJSONArray("rows") : null;
            for (int j = 0; rows != null && j < rows.length(); j++) {
                JSONObject r = rows.optJSONObject(j);
                if (r != null) l.add(new Setting(sec.optString("title"), r));
            }
        }
        // "under" names a row by id: point each row at it now that all of them exist.
        for (Setting s : l) {
            for (Setting p : l) if (p.id.equals(s.underId) && p != s && p.kind != ACTION) s.parent = p;
        }
        return l;
    }

    private static int kind(String store) {
        switch (store) {
            case "autoplay":
                return AUTOPLAY;
            case "profile":
                return PROFILE;
            case "deviceProfile":
                return DEVICE_PROFILE;
            case "device":
                return DEVICE;
            default:
                return ACTION;
        }
    }

    /** A JSON value as the app stores it: whole numbers as Integer, so prefs.getInt/putInt keep working. */
    private static Object plain(Object v) {
        if (v == null) return JSONObject.NULL;
        if (v instanceof Number) {
            double d = ((Number) v).doubleValue();
            if (d == Math.rint(d) && Math.abs(d) <= Integer.MAX_VALUE) return (int) d;
        }
        return v;
    }
}
