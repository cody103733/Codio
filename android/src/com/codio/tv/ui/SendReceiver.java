package com.codio.tv.ui;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.os.Handler;
import android.os.Looper;
import com.codio.tv.Log;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.Enumeration;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Send to TV, the TV side (SEND.md): while Codio is open on the TV, a small server on the home network takes what a
 * phone sends (/codio/play), works as its remote (/codio/control, /codio/status) and is announced as _codio._tcp so
 * phones find it. Settings > Send to TV switches it off (pref send_receiver).
 */
public final class SendReceiver {
    private static final String TAG = "CodioSend";

    /** What the TV does with a request; called on the main thread. */
    public interface Target {
        /** Play this (SEND.md /play body). Null = taken; otherwise why not. */
        String sendPlay(JSONObject req);

        String sendControl(String action, double value);

        /** state idle|loading|playing, title, episode, type, id, videoId, time, duration, paused, hasNext. */
        JSONObject sendStatus();
    }

    private static SendReceiver running;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    private final Context ctx;
    private final Target target;
    private final String id, name;
    private ServerSocket server;
    private int port;
    private NsdManager nsd;
    private NsdManager.RegistrationListener reg;
    private final ExecutorService pool = Executors.newFixedThreadPool(3, Net.named("codio-send", Thread.NORM_PRIORITY));
    private volatile boolean stopped;

    private SendReceiver(Context c, Target t) {
        ctx = c.getApplicationContext();
        target = t;
        SharedPreferences p = prefs(ctx);
        String i = p.getString("send_id", null);
        if (i == null) {
            i = UUID.randomUUID().toString().replace("-", "").substring(0, 16);
            p.edit().putString("send_id", i).apply();
        }
        id = i;
        name = SendTv.deviceName(ctx);
    }

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("codio", Context.MODE_PRIVATE);
    }

    public static boolean enabled(Context c) {
        return prefs(c).getBoolean("send_receiver", true);
    }

    /** Starts (or restarts after the setting changed) the receiver for this screen. */
    public static synchronized void start(Context c, Target t) {
        stop();
        if (!enabled(c)) return;
        running = new SendReceiver(c, t);
        running.open();
    }

    public static synchronized void stop() {
        if (running != null) running.close();
        running = null;
    }

    /** Settings line: "On · 192.168.86.70" / "Off". */
    public static String describe(Context c) {
        if (!enabled(c)) return "Off";
        String ip = localAddress();
        return ip != null ? "On  ·  " + ip : "On";
    }

    /** "http://192.168.86.70:47632" while the receiver is listening, or null. */
    public static synchronized String address() {
        String ip = localAddress();
        return running != null && running.port > 0 && ip != null ? "http://" + ip + ":" + running.port : null;
    }

    /** The TV's address on the home network (for typing it in on a phone), or null. */
    static String localAddress() {
        try {
            Enumeration<NetworkInterface> all = NetworkInterface.getNetworkInterfaces();
            while (all != null && all.hasMoreElements()) {
                NetworkInterface n = all.nextElement();
                if (!n.isUp() || n.isLoopback()) continue;
                Enumeration<InetAddress> as = n.getInetAddresses();
                while (as.hasMoreElements()) {
                    InetAddress a = as.nextElement();
                    if (a instanceof java.net.Inet4Address && a.isSiteLocalAddress()) return a.getHostAddress();
                }
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private void open() {
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    ServerSocket s = new ServerSocket();
                    s.setReuseAddress(true);
                    try {
                        s.bind(new InetSocketAddress(SendTv.PORT));
                    } catch (Exception busy) {
                        s.close();
                        s = new ServerSocket(0);
                    }
                    server = s;
                    port = s.getLocalPort();
                    Log.i(TAG, "Send to TV listening on " + port);
                    MAIN.post(new Runnable() {
                        @Override
                        public void run() {
                            announce();
                        }
                    });
                    while (!stopped) {
                        final Socket c = s.accept();
                        pool.execute(new Runnable() {
                            @Override
                            public void run() {
                                serve(c);
                            }
                        });
                    }
                } catch (Exception e) {
                    if (!stopped) Log.w(TAG, "receiver stopped: " + e);
                }
            }
        }, "codio-send-accept");
        t.setDaemon(true);
        t.start();
    }

    private void announce() {
        if (stopped) return;
        try {
            nsd = (NsdManager) ctx.getSystemService(Context.NSD_SERVICE);
            NsdServiceInfo info = new NsdServiceInfo();
            info.setServiceName("Codio " + name);
            info.setServiceType(SendTv.SERVICE);
            info.setPort(port);
            info.setAttribute("id", id);
            info.setAttribute("name", name);
            info.setAttribute("kind", "tv");
            info.setAttribute("v", "1");
            reg = new NsdManager.RegistrationListener() {
                @Override
                public void onRegistrationFailed(NsdServiceInfo s, int code) {
                    Log.w(TAG, "announce failed: " + code);
                }

                @Override
                public void onUnregistrationFailed(NsdServiceInfo s, int code) {
                }

                @Override
                public void onServiceRegistered(NsdServiceInfo s) {
                    Log.i(TAG, "announced as " + s.getServiceName());
                }

                @Override
                public void onServiceUnregistered(NsdServiceInfo s) {
                }
            };
            nsd.registerService(info, NsdManager.PROTOCOL_DNS_SD, reg);
        } catch (Exception e) {
            Log.w(TAG, "announce failed", e);
            reg = null;
        }
    }

    private void close() {
        stopped = true;
        if (nsd != null && reg != null) {
            try {
                nsd.unregisterService(reg);
            } catch (Exception ignored) {
            }
        }
        reg = null;
        try {
            if (server != null) server.close();
        } catch (Exception ignored) {
        }
        pool.shutdownNow();
    }

    // ------------------------------------------------------------------ the sender's profile

    /** True when the TV watches as the profile the phone sent (or the phone sent none, or the TV doesn't have it). */
    public static boolean onProfile(Store store, SharedPreferences prefs, JSONObject profile) {
        String want = profile != null ? profile.optString("email", "") : "";
        if (want.isEmpty()) return true;
        String now = Profiles.email(store);
        if (now != null && now.equalsIgnoreCase(want)) return true;
        return Profiles.currentIndex(Profiles.list(prefs), want) < 0;
    }

    /** Switches to the phone's profile when this TV has it. True = a switch started (wait for onProfile). */
    public static boolean switchProfile(Store store, SharedPreferences prefs, JSONObject profile, TvView tv) {
        if (onProfile(store, prefs, profile)) return false;
        org.json.JSONArray l = Profiles.list(prefs);
        JSONObject p = l.optJSONObject(Profiles.currentIndex(l, profile.optString("email")));
        if (p == null || p.optString("token", "").isEmpty()) return false;
        Profiles.switchTo(store, p, tv);
        return true;
    }

    // ------------------------------------------------------------------ HTTP

    private void serve(Socket c) {
        try {
            c.setSoTimeout(8000);
            InputStream in = new BufferedInputStream(c.getInputStream());
            String line = readLine(in);
            if (line == null) return;
            String[] parts = line.split(" ");
            if (parts.length < 2) return;
            String method = parts[0], path = parts[1];
            int q = path.indexOf('?');
            if (q >= 0) path = path.substring(0, q);
            int length = 0;
            boolean codioHeader = false;
            String h;
            while ((h = readLine(in)) != null && !h.isEmpty()) {
                int colon = h.indexOf(':');
                if (colon < 0) continue;
                String k = h.substring(0, colon).trim().toLowerCase(java.util.Locale.US), v = h.substring(colon + 1).trim();
                if (k.equals("content-length")) length = Math.min(65536, Math.max(0, Integer.parseInt(v)));
                if (k.equals("x-codio") && v.equals("1")) codioHeader = true;
            }
            byte[] body = new byte[length];
            int got = 0;
            while (got < length) {
                int n = in.read(body, got, length - got);
                if (n < 0) break;
                got += n;
            }
            if (method.equals("GET") && path.startsWith("/log/")) {
                // Settings > About > Error log: a browser on the home network reads the (already cleaned) log with the
                // code the TV shows, for 15 minutes.
                boolean ok = com.codio.tv.ErrorLog.shareCodeOk(path.substring(5));
                byte[] out = (ok ? com.codio.tv.ErrorLog.text() : "This address has run out. In Codio on the TV, open Settings > Error log again for a new one.\n").getBytes("UTF-8");
                OutputStream o = c.getOutputStream();
                o.write(("HTTP/1.1 " + (ok ? "200 OK" : "403 No") + "\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: "
                        + out.length + "\r\nConnection: close\r\n\r\n").getBytes("UTF-8"));
                o.write(out);
                o.flush();
                return;
            }
            JSONObject answer;
            int code = 200;
            // The header can't be sent by a web page without asking first (and this server never says yes), so only
            // Codio apps get past it.
            if (!codioHeader) {
                code = 403;
                answer = new JSONObject().put("ok", false).put("error", "Codio only");
            } else if (method.equals("GET") && path.equals("/codio/info")) {
                answer = new JSONObject().put("app", "codio").put("v", 1).put("id", id).put("name", name).put("kind", "tv");
            } else if (method.equals("GET") && path.equals("/codio/status")) {
                JSONObject s = onMain(new Job() {
                    @Override
                    public JSONObject run() {
                        return target.sendStatus();
                    }
                });
                answer = s != null ? s : new JSONObject().put("state", "idle");
                answer.put("ok", true);
            } else if (method.equals("POST") && (path.equals("/codio/play") || path.equals("/codio/control"))) {
                final JSONObject req = new JSONObject(new String(body, 0, got, "UTF-8"));
                final boolean play = path.equals("/codio/play");
                JSONObject r = onMain(new Job() {
                    @Override
                    public JSONObject run() throws Exception {
                        String err = play ? target.sendPlay(req) : target.sendControl(req.optString("action"), req.optDouble("value", 0));
                        return err == null ? new JSONObject().put("ok", true) : new JSONObject().put("ok", false).put("error", err);
                    }
                });
                answer = r != null ? r : new JSONObject().put("ok", false).put("error", "The TV is busy");
            } else {
                code = 404;
                answer = new JSONObject().put("ok", false).put("error", "Unknown");
            }
            byte[] out = answer.toString().getBytes("UTF-8");
            OutputStream o = c.getOutputStream();
            o.write(("HTTP/1.1 " + code + (code == 200 ? " OK" : " No") + "\r\nContent-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: "
                    + out.length + "\r\nConnection: close\r\n\r\n").getBytes("UTF-8"));
            o.write(out);
            o.flush();
        } catch (Exception e) {
            Log.w(TAG, "request failed: " + e);
        } finally {
            try {
                c.close();
            } catch (Exception ignored) {
            }
        }
    }

    private interface Job {
        JSONObject run() throws Exception;
    }

    private static JSONObject onMain(final Job job) {
        final AtomicReference<JSONObject> out = new AtomicReference<>();
        final CountDownLatch done = new CountDownLatch(1);
        MAIN.post(new Runnable() {
            @Override
            public void run() {
                try {
                    out.set(job.run());
                } catch (Exception e) {
                    Log.w(TAG, "request failed", e);
                } finally {
                    done.countDown();
                }
            }
        });
        try {
            done.await(4, TimeUnit.SECONDS);
        } catch (InterruptedException ignored) {
        }
        return out.get();
    }

    private static String readLine(InputStream in) throws java.io.IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) >= 0) {
            if (c == '\n') break;
            if (c != '\r') b.write(c);
            if (b.size() > 8192) return null;
        }
        if (c < 0 && b.size() == 0) return null;
        return b.toString("UTF-8");
    }
}
