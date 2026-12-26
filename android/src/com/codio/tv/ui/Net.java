package com.codio.tv.ui;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadFactory;

/** Small HTTP helpers. Responses go through the app-wide HttpResponseCache that MainActivity installs. */
public final class Net {
    private Net() {}

    /** For rows and background requests (images have their own pool in Images). An addon that hangs keeps a thread busy for seconds. */
    public static final ExecutorService IO = Executors.newFixedThreadPool(4, named("codio-io", Thread.NORM_PRIORITY - 1));
    /** For what the viewer has opened: a title's details, its sources and the start of its file. They don't queue behind Home's rows. */
    public static final ExecutorService OPENED = Executors.newFixedThreadPool(6, named("codio-opened", Thread.NORM_PRIORITY - 1));
    /** For work on this device only (the saved profile and library): never behind a server. */
    public static final ExecutorService LOCAL = Executors.newSingleThreadExecutor(named("codio-local", Thread.NORM_PRIORITY - 1));

    public static ThreadFactory named(final String name, final int priority) {
        return new ThreadFactory() {
            int n = 0;

            @Override
            public synchronized Thread newThread(Runnable r) {
                Thread t = new Thread(r, name + "-" + (n++));
                t.setPriority(priority);
                t.setDaemon(true);
                return t;
            }
        };
    }

    /** The server answered that it doesn't have this (asking again won't help). */
    static final class Missing extends IOException {
        Missing(String message) {
            super(message);
        }
    }

    /** The shared core's limits (core/src/sources.rs): addonMs, accountMs, playWaitMaxMs, listPage. */
    private static org.json.JSONObject limits;

    public static synchronized int limit(String name, int fallback) {
        if (limits == null) {
            try {
                limits = (org.json.JSONObject) com.codio.tv.SharedCore.call("netLimits", new org.json.JSONObject());
            } catch (Exception e) {
                return fallback;
            }
        }
        return limits.optInt(name, fallback);
    }

    private static final java.util.concurrent.ScheduledExecutorService CUT =
            Executors.newSingleThreadScheduledExecutor(named("codio-net-cut", Thread.NORM_PRIORITY));

    public static byte[] getBytes(String url) throws IOException {
        return getBytes(url, 0);
    }

    /** An addon's answer: gives up after the core's addonMs, so a hung addon can't leave a row, a search or Play waiting. */
    public static String addon(String url) throws IOException {
        return addon(url, true);
    }

    /** addon(), past the HTTP cache: what the addon says now. */
    public static String addonNow(String url) throws IOException {
        return addon(url, false);
    }

    private static String addon(String url, boolean httpCache) throws IOException {
        long began = android.os.SystemClock.elapsedRealtime();
        boolean ok = false;
        try {
            byte[] b = getBytes(url, limit("addonMs", 5000), httpCache);
            ok = true;
            return new String(b, StandardCharsets.UTF_8);
        } catch (Missing e) {
            ok = true;
            throw e;
        } finally {
            AddonHealth.heard(url, ok, android.os.SystemClock.elapsedRealtime() - began);
        }
    }

    /** Asks for a file's first bytes: {status, type, total (bytes of the whole file, 0 when it doesn't say)}. */
    public static org.json.JSONObject head(String url) throws Exception {
        return head(url, 6);
    }

    private static org.json.JSONObject head(String url, int hops) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setUseCaches(false);
        c.setConnectTimeout(8000);
        c.setReadTimeout(8000);
        c.setInstanceFollowRedirects(true);
        c.setRequestProperty("Range", "bytes=0-1");
        try {
            int code = c.getResponseCode();
            // From https to http (or back) Java doesn't follow by itself.
            String to = code / 100 == 3 ? c.getHeaderField("Location") : null;
            if (to != null && hops > 0) return head(new URL(new URL(url), to).toString(), hops - 1);
            String range = c.getHeaderField("Content-Range");
            long total = 0;
            try {
                if (range != null) total = Long.parseLong(range.substring(range.lastIndexOf('/') + 1).trim());
                else if (code == 200) total = Math.max(0, c.getContentLengthLong());
            } catch (NumberFormatException ignored) {
                // "bytes 0-1/*": it doesn't say
            }
            String type = c.getContentType();
            return new org.json.JSONObject().put("status", code).put("type", type != null ? type : "").put("total", total);
        } finally {
            c.disconnect();
        }
    }

    /** limitMs > 0: the whole request, body included, gives up after that long (a server can send headers and stall). */
    static byte[] getBytes(String url, int limitMs) throws IOException {
        return getBytes(url, limitMs, true);
    }

    /** httpCache false: skip the app-wide HTTP cache (pictures keep their own, see Pictures). */
    static byte[] getBytes(String url, int limitMs, boolean httpCache) throws IOException {
        final HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        if (!httpCache) c.setUseCaches(false);
        c.setConnectTimeout(limitMs > 0 ? limitMs : 12000);
        c.setReadTimeout(limitMs > 0 ? limitMs : 20000);
        java.util.concurrent.ScheduledFuture<?> cut = limitMs <= 0 ? null : CUT.schedule(new Runnable() {
            @Override
            public void run() {
                c.disconnect();
            }
        }, limitMs, java.util.concurrent.TimeUnit.MILLISECONDS);
        c.setInstanceFollowRedirects(true);
        c.setRequestProperty("User-Agent", "CodioTV");
        boolean ok = false;
        try {
            int code = c.getResponseCode();
            if (code == 404 || code == 410) throw new Missing("HTTP " + code + " for " + shortUrl(url));
            if (code / 100 != 2) throw new IOException("HTTP " + code + " for " + shortUrl(url));
            InputStream in = c.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream(Math.max(8192, c.getContentLength()));
            byte[] buf = new byte[16384];
            int r;
            while ((r = in.read(buf)) > 0) out.write(buf, 0, r);
            in.close();
            ok = true;
            return out.toByteArray();
        } catch (Missing e) {
            throw e;
        } catch (IOException e) {
            com.codio.tv.ErrorLog.add('W', "net", shortUrl(url) + ": " + e);
            throw e;
        } finally {
            if (cut != null) cut.cancel(false);
            // A finished answer leaves its connection open for the next request to the same server.
            if (!ok) c.disconnect();
        }
    }

    /** POST a JSON body, the answer as text (the Stremio account). Not cached. */
    public static String postJson(String url, String body) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(12000);
        c.setReadTimeout(30000);
        c.setRequestMethod("POST");
        c.setDoOutput(true);
        c.setUseCaches(false);
        c.setRequestProperty("Content-Type", "application/json");
        c.setRequestProperty("User-Agent", "CodioTV");
        try {
            byte[] b = body.getBytes(StandardCharsets.UTF_8);
            c.setFixedLengthStreamingMode(b.length);
            c.getOutputStream().write(b);
            c.getOutputStream().close();
            int code = c.getResponseCode();
            InputStream in = code / 100 == 2 ? c.getInputStream() : c.getErrorStream();
            if (in == null) throw new IOException("HTTP " + code + " for " + shortUrl(url));
            ByteArrayOutputStream out = new ByteArrayOutputStream(8192);
            byte[] buf = new byte[16384];
            int r;
            while ((r = in.read(buf)) > 0) out.write(buf, 0, r);
            in.close();
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            com.codio.tv.ErrorLog.add('W', "net", shortUrl(url) + ": " + e);
            throw e;
        }
    }

    public static String get(String url) throws IOException {
        return new String(getBytes(url), StandardCharsets.UTF_8);
    }

    /** Host and path start only: addon URLs can carry debrid keys, which must never reach the log. */
    public static String shortUrl(String url) {
        try {
            URL u = new URL(url);
            String p = u.getPath();
            int i = p.indexOf("/catalog/");
            if (i < 0) i = p.indexOf("/meta/");
            return u.getHost() + (i >= 0 ? p.substring(i) : "/…");
        } catch (Exception e) {
            return "?";
        }
    }
}
