package com.codio.tv;

import org.json.JSONObject;

/**
 * Codio's shared core (core/ in the repository, Rust), linked in as libcodio_core.so: the same rules the Windows,
 * iPhone and engine code use. One JSON call: {"fn": name, "args": ...} in, {"ok": result} or {"error": text} out.
 */
public final class SharedCore {
    private static final String TAG = "Codio";
    private static final boolean LOADED;

    static {
        boolean ok;
        try {
            System.loadLibrary("codio_core");
            ok = true;
        } catch (Throwable t) {
            Log.e(TAG, "core library missing", t);
            ok = false;
        }
        LOADED = ok;
    }

    private SharedCore() {}

    private static native String call(String request);

    /** Calls a core function; returns its result (JSONObject, JSONArray, Number, String, Boolean or JSONObject.NULL). */
    public static Object call(String fn, Object args) throws Exception {
        if (!LOADED) throw new IllegalStateException("Codio core is not available");
        JSONObject request = new JSONObject().put("fn", fn).put("args", args == null ? JSONObject.NULL : args);
        JSONObject reply = new JSONObject(call(request.toString()));
        if (reply.has("error")) throw new IllegalArgumentException("Codio core: " + reply.optString("error"));
        return reply.opt("ok");
    }
}
