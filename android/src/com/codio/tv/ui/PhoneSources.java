package com.codio.tv.ui;

import com.codio.tv.SharedCore;
import com.codio.tv.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Picks what to download from a source list: one source per quality. The rules are in Codio's shared core
 * (core/src/download.rs), the same on every app.
 */
final class PhoneSources {
    private PhoneSources() {}

    private static final String TAG = "Codio";
    static final String[] QUALITIES = {"2160p", "1440p", "1080p", "720p", "480p"};

    /** One downloadable choice. */
    static final class Option {
        String quality;
        long bytes;
        Store.Source source;
    }

    static String text(Store.Source s) {
        return (s.name != null ? s.name : "") + " \n " + (s.description != null ? s.description : "");
    }

    /** The source's quality: the engine's, else what its text says (core), else null. */
    static String quality(Store.Source s) {
        if (s.quality != null) return s.quality;
        try {
            Object q = ((JSONObject) SharedCore.call("describe", new JSONObject().put("text", text(s)))).opt("quality");
            return q instanceof String ? (String) q : null;
        } catch (Exception e) {
            Log.w(TAG, "core describe failed", e);
            return null;
        }
    }

    private static final class Picked {
        final List<Option> options = new ArrayList<>();
        int pick = -1;
    }

    private static Picked core(Store.Sources src, String wanted) {
        Picked out = new Picked();
        try {
            JSONArray streams = new JSONArray();
            for (Store.Source s : src.list) {
                streams.put(new JSONObject().put("name", s.name).put("description", s.description).put("url", s.url)
                        .put("quality", s.quality).put("cached", s.cached).put("rank", s.rank));
            }
            JSONObject reply = (JSONObject) SharedCore.call("downloadOptions",
                    new JSONObject().put("streams", streams).put("want", wanted == null ? JSONObject.NULL : wanted));
            JSONArray list = reply.getJSONArray("options");
            for (int i = 0; i < list.length(); i++) {
                JSONObject o = list.getJSONObject(i);
                Option option = new Option();
                option.quality = o.isNull("quality") ? null : o.getString("quality");
                option.bytes = o.optLong("bytes", 0) > 0 ? o.optLong("bytes") : -1;
                option.source = src.list.get(o.getInt("index"));
                out.options.add(option);
            }
            out.pick = reply.isNull("pick") ? -1 : reply.getInt("pick");
        } catch (Exception e) {
            Log.w(TAG, "core download options failed", e);
        }
        return out;
    }

    /** Best source per quality, best quality first. */
    static List<Option> options(Store.Sources src) {
        return core(src, null).options;
    }

    /** For a whole season: the wanted quality, else the closest lower one, else the closest higher one. */
    static Option pick(Store.Sources src, String wanted) {
        Picked p = core(src, wanted);
        return p.pick >= 0 && p.pick < p.options.size() ? p.options.get(p.pick) : null;
    }

    static int indexOf(String q) {
        for (int i = 0; i < QUALITIES.length; i++) if (QUALITIES[i].equals(q)) return i;
        return 2;
    }

    /** File extension from the link or the source's text (mkv/mp4/...), mkv when unknown. */
    static String extension(Store.Source s) {
        String[] known = {"mkv", "mp4", "m4v", "avi", "webm", "mov", "ts"};
        String u = s.url != null ? s.url.toLowerCase() : "";
        int q = u.indexOf('?');
        if (q >= 0) u = u.substring(0, q);
        for (String k : known) if (u.endsWith("." + k)) return k;
        String t = text(s).toLowerCase();
        for (String k : known) if (t.contains("." + k)) return k;
        return "mkv";
    }
}
