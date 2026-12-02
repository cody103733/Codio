package com.codio.tv.ui;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;

/**
 * Send to TV (SEND.md): the phone finds Codio TVs and PCs on the home Wi-Fi (they announce themselves as
 * _codio._tcp), sends them what to play, and works them as a remote. When no TV is on the same Wi-Fi, what was sent
 * goes into the account (hidden entry codio:sendto) and the TV offers it the next time Codio opens there.
 * The receiving side is SendReceiver; the iPhone (Store/SendToTV.swift) and Windows (codio-send.js) speak the same.
 */
public final class SendTv {
    private static final String TAG = "CodioSend";
    public static final int PORT = 47632;
    public static final String SERVICE = "_codio._tcp.";
    static final String ACCOUNT_ID = "codio:sendto";
    /** What was sent through the account is offered for this long. */
    static final long ACCOUNT_FRESH_MS = 6L * 3600 * 1000;

    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    private SendTv() {}

    /** A Codio TV or PC that can take what the phone sends. */
    public static final class Receiver {
        public String id, name, host, kind;
        public int port;

        String base() {
            return "http://" + (host.contains(":") ? "[" + host + "]" : host) + ":" + port + "/codio/";
        }

        String key() {
            return id != null && !id.isEmpty() ? id : host + ":" + port;
        }
    }

    public interface Found {
        void found(Receiver r);
    }

    public interface Done {
        /** On the main thread; null answer = it didn't work (error says why). */
        void done(JSONObject answer, String error);
    }

    /** Stops looking. */
    public interface Stop {
        void stop();
    }

    // ------------------------------------------------------------------ finding TVs

    /** Looks for receivers until stopped: the network announcement, plus every TV this phone has sent to before. */
    public static Stop discover(Context c, final SharedPreferences prefs, final Found found) {
        final boolean[] stopped = {false};
        final List<String> seen = new ArrayList<>();
        final Found once = new Found() {
            @Override
            public void found(final Receiver r) {
                MAIN.post(new Runnable() {
                    @Override
                    public void run() {
                        if (stopped[0] || seen.contains(r.key())) return;
                        seen.add(r.key());
                        found.found(r);
                    }
                });
            }
        };
        // TVs used before: asked directly (works even where the network blocks announcements).
        JSONArray known = known(prefs);
        for (int i = 0; i < known.length(); i++) {
            final String hp = known.optString(i);
            Net.IO.execute(new Runnable() {
                @Override
                public void run() {
                    Receiver r = probe(hp);
                    if (r != null) once.found(r);
                }
            });
        }
        final NsdManager nsd = (NsdManager) c.getApplicationContext().getSystemService(Context.NSD_SERVICE);
        if (nsd == null) return stopper(stopped, null, null);
        // Older Androids resolve one service at a time.
        final ArrayDeque<NsdServiceInfo> queue = new ArrayDeque<>();
        final boolean[] resolving = {false};
        final Runnable[] next = new Runnable[1];
        next[0] = new Runnable() {
            @Override
            public void run() {
                if (stopped[0] || resolving[0] || queue.isEmpty()) return;
                resolving[0] = true;
                NsdServiceInfo s = queue.poll();
                try {
                    nsd.resolveService(s, new NsdManager.ResolveListener() {
                        @Override
                        public void onResolveFailed(NsdServiceInfo info, int code) {
                            MAIN.post(new Runnable() {
                                @Override
                                public void run() {
                                    resolving[0] = false;
                                    next[0].run();
                                }
                            });
                        }

                        @Override
                        public void onServiceResolved(NsdServiceInfo info) {
                            final Receiver r = fromNsd(info);
                            if (r != null) {
                                Net.IO.execute(new Runnable() {
                                    @Override
                                    public void run() {
                                        // The answer to /info is the truth (name, id); the announcement is enough if it can't be read.
                                        Receiver p = probe(r.host + ":" + r.port);
                                        once.found(p != null ? p : r);
                                    }
                                });
                            }
                            MAIN.post(new Runnable() {
                                @Override
                                public void run() {
                                    resolving[0] = false;
                                    next[0].run();
                                }
                            });
                        }
                    });
                } catch (Exception e) {
                    resolving[0] = false;
                    MAIN.post(next[0]);
                }
            }
        };
        final NsdManager.DiscoveryListener listener = new NsdManager.DiscoveryListener() {
            @Override
            public void onStartDiscoveryFailed(String t, int code) {
                Log.w(TAG, "can't look for TVs: " + code);
            }

            @Override
            public void onStopDiscoveryFailed(String t, int code) {
            }

            @Override
            public void onDiscoveryStarted(String t) {
            }

            @Override
            public void onDiscoveryStopped(String t) {
            }

            @Override
            public void onServiceFound(final NsdServiceInfo s) {
                MAIN.post(new Runnable() {
                    @Override
                    public void run() {
                        queue.add(s);
                        next[0].run();
                    }
                });
            }

            @Override
            public void onServiceLost(NsdServiceInfo s) {
            }
        };
        try {
            nsd.discoverServices(SERVICE, NsdManager.PROTOCOL_DNS_SD, listener);
        } catch (Exception e) {
            Log.w(TAG, "discovery failed", e);
            return stopper(stopped, null, null);
        }
        return stopper(stopped, nsd, listener);
    }

    private static Stop stopper(final boolean[] stopped, final NsdManager nsd, final NsdManager.DiscoveryListener l) {
        return new Stop() {
            @Override
            public void stop() {
                if (stopped[0]) return;
                stopped[0] = true;
                if (nsd != null && l != null) {
                    try {
                        nsd.stopServiceDiscovery(l);
                    } catch (Exception ignored) {
                    }
                }
            }
        };
    }

    private static Receiver fromNsd(NsdServiceInfo info) {
        if (info.getHost() == null || info.getPort() <= 0) return null;
        Receiver r = new Receiver();
        r.host = info.getHost().getHostAddress();
        if (r.host != null && r.host.contains("%")) r.host = r.host.substring(0, r.host.indexOf('%'));
        r.port = info.getPort();
        r.name = info.getServiceName();
        try {
            byte[] n = info.getAttributes().get("name");
            if (n != null) r.name = new String(n, "UTF-8");
            byte[] id = info.getAttributes().get("id");
            if (id != null) r.id = new String(id, "UTF-8");
            byte[] k = info.getAttributes().get("kind");
            if (k != null) r.kind = new String(k, "UTF-8");
        } catch (Exception ignored) {
        }
        return r;
    }

    /** Asks host[:port] whether Codio is there, or null. Off the main thread. */
    public static Receiver probe(String hostPort) {
        String host = hostPort.trim();
        int port = PORT;
        int colon = host.lastIndexOf(':');
        if (colon > 0 && host.indexOf(':') == colon) {
            try {
                port = Integer.parseInt(host.substring(colon + 1));
                host = host.substring(0, colon);
            } catch (NumberFormatException ignored) {
            }
        }
        if (host.isEmpty()) return null;
        Receiver r = new Receiver();
        r.host = host;
        r.port = port;
        try {
            JSONObject o = http("GET", r.base() + "info", null, 2500);
            if (o == null || !"codio".equals(o.optString("app"))) return null;
            r.id = o.optString("id", null);
            r.name = o.optString("name", host);
            r.kind = o.optString("kind", "tv");
            return r;
        } catch (Exception e) {
            return null;
        }
    }

    private static JSONArray known(SharedPreferences prefs) {
        try {
            return new JSONArray(prefs.getString("send_known", "[]"));
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    /** Remembers a TV that took something, so it's found again even without the announcement. Newest first, 6 kept. */
    static void remember(SharedPreferences prefs, Receiver r) {
        JSONArray was = known(prefs), now = new JSONArray();
        String hp = r.host + ":" + r.port;
        now.put(hp);
        for (int i = 0; i < was.length() && now.length() < 6; i++) if (!hp.equals(was.optString(i))) now.put(was.optString(i));
        prefs.edit().putString("send_known", now.toString()).putString("send_last", r.key()).apply();
    }

    // ------------------------------------------------------------------ talking to a TV

    /** What to play, as the TV wants it (SEND.md). startSec 0 = from the TV's own saved spot. */
    public static JSONObject request(Store.Meta m, String videoId, double startSec, JSONObject profile, String from) {
        JSONObject o = new JSONObject();
        try {
            o.put("type", m.type).put("id", m.id).put("videoId", videoId != null ? videoId : m.id)
                    .put("name", m.name != null ? m.name : "").put("time", Math.max(0, Math.round(startSec)))
                    .put("from", from != null ? from : "a phone");
            if (m.poster != null) o.put("poster", m.poster);
            if (profile != null) o.put("profile", new JSONObject().put("email", profile.optString("email")).put("name", profile.optString("name")));
            for (Store.Video v : m.videos) {
                if (v.id.equals(videoId) && (v.season > 0 || v.episode > 0)) {
                    o.put("episode", "S" + v.season + " E" + v.episode);
                    if (v.title != null && !v.title.isEmpty()) o.put("episodeTitle", v.title);
                }
            }
        } catch (Exception ignored) {
        }
        return o;
    }

    public static void play(final SharedPreferences prefs, final Receiver r, final JSONObject req, final Done done) {
        call(r, "play", req, new Done() {
            @Override
            public void done(JSONObject answer, String error) {
                if (answer != null) remember(prefs, r);
                done.done(answer, error);
            }
        });
    }

    /** action: pause, play, toggle, seek (value = seconds), skip (value = +/- seconds), next, stop. */
    public static void control(Receiver r, String action, double value, Done done) {
        JSONObject o = new JSONObject();
        try {
            o.put("action", action).put("value", value);
        } catch (Exception ignored) {
        }
        call(r, "control", o, done);
    }

    public static void status(final Receiver r, final Done done) {
        Net.IO.execute(new Runnable() {
            @Override
            public void run() {
                JSONObject a = null;
                String err = null;
                try {
                    a = http("GET", r.base() + "status", null, 2500);
                } catch (Exception e) {
                    err = "The TV isn't answering";
                }
                final JSONObject fa = a;
                final String fe = err;
                MAIN.post(new Runnable() {
                    @Override
                    public void run() {
                        done.done(fa, fe);
                    }
                });
            }
        });
    }

    private static void call(final Receiver r, final String what, final JSONObject body, final Done done) {
        Net.IO.execute(new Runnable() {
            @Override
            public void run() {
                JSONObject a = null;
                String err = null;
                try {
                    a = http("POST", r.base() + what, body, 6000);
                    if (a == null) err = "The TV said no";
                    else if (!a.optBoolean("ok", false)) {
                        err = a.optString("error", "The TV said no");
                        a = null;
                    }
                } catch (Exception e) {
                    err = "Couldn't reach " + (r.name != null ? r.name : "the TV");
                }
                final JSONObject fa = a;
                final String fe = err;
                MAIN.post(new Runnable() {
                    @Override
                    public void run() {
                        if (done != null) done.done(fa, fe);
                    }
                });
            }
        });
    }

    static JSONObject http(String method, String url, JSONObject body, int timeoutMs) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setConnectTimeout(timeoutMs);
            c.setReadTimeout(timeoutMs);
            c.setRequestMethod(method);
            c.setUseCaches(false);
            c.setRequestProperty("X-Codio", "1");
            if (body != null) {
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json");
                OutputStream out = c.getOutputStream();
                out.write(body.toString().getBytes("UTF-8"));
                out.close();
            }
            int code = c.getResponseCode();
            InputStream in = code < 400 ? c.getInputStream() : c.getErrorStream();
            if (in == null) return null;
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            byte[] b = new byte[4096];
            int n;
            while ((n = in.read(b)) > 0 && buf.size() < 65536) buf.write(b, 0, n);
            in.close();
            return new JSONObject(buf.toString("UTF-8"));
        } finally {
            c.disconnect();
        }
    }

    // ------------------------------------------------------------------ through the account (not on the same Wi-Fi)

    /** Saves what to play with the account; the TV offers it when Codio next opens there. */
    public static void sendThroughAccount(final String authKey, final JSONObject req, final Done done) {
        Net.IO.execute(new Runnable() {
            @Override
            public void run() {
                String err = null;
                try {
                    if (authKey == null) throw new IllegalStateException("Sign in first, in Settings.");
                    JSONObject o = new JSONObject(req.toString());
                    o.put("at", System.currentTimeMillis()).put("nonce", Long.toHexString(new java.security.SecureRandom().nextLong()));
                    Vault.call("datastorePut", new JSONObject().put("authKey", authKey).put("collection", "libraryItem")
                            .put("changes", new JSONArray().put(Vault.hiddenItem(ACCOUNT_ID, o.toString()))));
                } catch (IllegalStateException e) {
                    err = e.getMessage();
                } catch (Exception e) {
                    err = "Couldn't reach your account. Check the connection and try again.";
                }
                final String fe = err;
                MAIN.post(new Runnable() {
                    @Override
                    public void run() {
                        done.done(fe == null ? new JSONObject() : null, fe);
                    }
                });
            }
        });
    }

    /**
     * TV side: something sent through the account in the last 6 hours that this TV hasn't offered yet, or null.
     * Off the main thread. Marks it as offered.
     */
    public static JSONObject pendingFromAccount(String authKey, SharedPreferences prefs) {
        if (authKey == null) return null;
        try {
            JSONObject r = Vault.call("datastoreGet", new JSONObject().put("authKey", authKey).put("collection", "libraryItem")
                    .put("ids", new JSONArray().put(ACCOUNT_ID)).put("all", false));
            JSONArray items = r.optJSONArray("result");
            if (items == null) return null;
            for (int i = 0; i < items.length(); i++) {
                JSONObject it = items.optJSONObject(i);
                if (it == null || !ACCOUNT_ID.equals(it.optString("_id"))) continue;
                String name = it.optString("name", "");
                if (name.isEmpty()) return null;
                JSONObject o = new JSONObject(name);
                String nonce = o.optString("nonce", "");
                if (nonce.isEmpty() || nonce.equals(prefs.getString("send_offered", ""))) return null;
                if (Math.abs(System.currentTimeMillis() - o.optLong("at", 0)) > ACCOUNT_FRESH_MS) return null;
                if (o.optString("id", "").isEmpty()) return null;
                prefs.edit().putString("send_offered", nonce).apply();
                return o;
            }
        } catch (Exception e) {
            Log.w(TAG, "account check failed: " + e);
        }
        return null;
    }

    /** "Breaking Bad · S1 E2" for a request. */
    public static String label(JSONObject req) {
        String n = req.optString("name", "");
        String e = req.optString("episode", "");
        return n + (e.isEmpty() ? "" : "  ·  " + e);
    }

    /** This device's name, as people know it (e.g. "Cody's Pixel"). */
    public static String deviceName(Context c) {
        String n = null;
        try {
            n = android.provider.Settings.Global.getString(c.getContentResolver(), "device_name");
        } catch (Exception ignored) {
        }
        if (n == null || n.trim().isEmpty()) {
            try {
                n = android.provider.Settings.Secure.getString(c.getContentResolver(), "bluetooth_name");
            } catch (Exception ignored) {
            }
        }
        if (n == null || n.trim().isEmpty()) n = android.os.Build.MODEL;
        return n.trim();
    }

    /** "1:02:03" / "4:05". */
    public static String clock(double sec) {
        long s = Math.max(0, Math.round(sec));
        long h = s / 3600, m = (s % 3600) / 60, ss = s % 60;
        return h > 0 ? String.format(java.util.Locale.US, "%d:%02d:%02d", h, m, ss) : String.format(java.util.Locale.US, "%d:%02d", m, ss);
    }
}
