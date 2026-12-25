package com.codio.tv;

import android.os.SystemClock;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Future;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The parts of a video file a player reads before the first picture, fetched while the viewer is still on the title's
 * page: the start (track list, Dolby Vision record) and, for MKV and MP4 files that keep it at the end, the index.
 * Opening a 4K Dolby Vision file asked the server for those seven times, one after another (6 of the 8 seconds between
 * Play and the picture on a Hisense TV); from here they are instant, and the proxy carries on from the server where
 * the kept part ends. One file at a time, in memory. For something half watched, the part it goes on from comes too.
 */
final class StreamHead {
    private static final int HEAD = 4 * 1024 * 1024, TAIL_MAX = 16 * 1024 * 1024;
    /** From the place to go on from: a few seconds of a 4K film. Not much is left for it on a TV with little memory. */
    private static final int SPOT = 24 * 1024 * 1024, SPOT_LOW_RAM = 8 * 1024 * 1024, SPOT_BEFORE = 64 * 1024;
    /** The player has read this much of a kept part: it stays, so the rest is asked for ahead of time. */
    private static final long PATIENCE = 8000;
    private static final int COMMITTED = 1024 * 1024;
    private static final Pattern CONTENT_RANGE = Pattern.compile("bytes (\\d+)-(\\d+)/(\\d+)");
    private static final Pattern RANGE = Pattern.compile("bytes=(\\d+)-(\\d*)");

    private static final class Part {
        final long from;
        final byte[] data;

        Part(long from, byte[] data) {
            this.from = from;
            this.data = data;
        }

        boolean has(long at) {
            return at >= from && at < from + data.length;
        }
    }

    private static final class Entry {
        final String target;
        long total;
        String type;
        volatile Part head, tail, spot;
        volatile double seconds = -1;
        /** fetch() is through with it, whatever came of that. */
        private boolean done;

        synchronized void done() {
            done = true;
            notifyAll();
        }

        synchronized void arrived() {
            notifyAll();
        }

        /** Until fetch() is through, however long that takes (its connections have time limits of their own). */
        synchronized void awaitDone() throws InterruptedException {
            while (!done) wait();
        }

        /** Until this place in the file is here, or it is clear that it won't be; not for ever. */
        synchronized void await(long at) {
            long until = SystemClock.uptimeMillis() + PATIENCE, left;
            try {
                while (!done && !(head != null && head.has(at)) && (left = until - SystemClock.uptimeMillis()) > 0) wait(left);
            } catch (InterruptedException x) {
                Thread.currentThread().interrupt();
            }
        }

        /** The place in the file spot was fetched for (or is being). */
        long spotFor = -1;
        /** A player has it open: what is still on its way must not hold up what the player asks for. */
        volatile boolean playing;

        Entry(String target) {
            this.target = target;
        }
    }

    /** A spot this far into a file is no spot to go on from: it was saved with another, longer file. */
    static final double PAST_END = 0.97;

    private static volatile Entry entry;

    /**
     * No film or episode is this small. What a debrid addon sends when a file isn't ready after all, or the account is
     * at its limit, is: a short clip that says so.
     */
    private static final long STAND_IN = 10 * 1024 * 1024, STAND_IN_FOR = 2 * 60 * 1000;
    private static final java.util.Map<String, Long> standIns = new java.util.concurrent.ConcurrentHashMap<>();

    /** This address gave a stand-in clip a moment ago (it may be ready later). */
    static boolean standIn(String target) {
        Long at = target != null ? standIns.get(target) : null;
        return at != null && SystemClock.uptimeMillis() - at < STAND_IN_FOR;
    }

    private StreamHead() {
    }

    /** This file is here, or being fetched (or couldn't be: it isn't tried again until another one was). */
    static boolean knows(String target) {
        Entry e = entry;
        return e != null && e.target.equals(target);
    }

    /**
     * The part of a file that is here already (knows()) from this many seconds in. Blocks. Called again after watching:
     * the place to go on from has moved.
     */
    static void fetchSpot(String target, double seconds) throws IOException {
        Entry e = entry;
        if (e == null || !e.target.equals(target) || e.head == null || seconds < 1) return;
        Part tail = e.tail;
        long at = FileIndex.place(e.head.data, tail != null ? tail.data : null, seconds);
        if (at < 0 || e.seconds > 0 && seconds > e.seconds * PAST_END) return;
        at = Math.max(0, at - SPOT_BEFORE);
        synchronized (e) {
            if (e.head.has(at) || e.spotFor == at) return;
            e.spotFor = at;
            e.playing = false;
        }
        long t0 = SystemClock.uptimeMillis();
        int size = (int) Math.min(com.codio.tv.ui.Images.lowRam ? SPOT_LOW_RAM : SPOT, e.total - at);
        e.spot = null;
        HttpURLConnection c = LocalServer.openUpstream(target, "bytes=" + at + "-" + (at + size - 1));
        try {
            if (c.getResponseCode() != 206) return;
            InputStream in = c.getInputStream();
            byte[] b = new byte[size];
            int n = 0, r;
            while (n < size && !e.playing && entry == e && (r = in.read(b, n, Math.min(256 * 1024, size - n))) > 0) n += r;
            // Play was pressed before all of it was here: what there is still helps.
            if (entry != e || n < COMMITTED) return;
            e.spot = new Part(at, n < size ? java.util.Arrays.copyOf(b, n) : b);
            Log.i("CodioTiming", "the file from " + Math.round(seconds) + "s kept: " + n / 1024 + " KB in " + (SystemClock.uptimeMillis() - t0) + " ms");
        } finally {
            c.disconnect();
        }
    }

    /**
     * Play was pressed for a file that isn't here: its start and index are fetched after all, and the player's requests
     * wait for them (serve()). It would ask for the same parts, one by one, and take seconds to read an index that
     * hasn't been shortened. known runs (on another thread) once what
     * the file is like is known: standIn(), seconds().
     */
    static void starting(final String target, final Runnable known) {
        final boolean here = knows(target);
        final Entry e = here ? entry : new Entry(target);
        entry = e;
        // Not on the shared threads: addons that take their time can keep those busy.
        new Thread("codio-start") {
            @Override
            public void run() {
                try {
                    if (here) e.awaitDone();
                    else fetch(e);
                } catch (Exception x) {
                    Log.i("CodioTiming", "start of the file not kept: " + x.getClass().getSimpleName());
                }
                known.run();
            }
        }.start();
    }

    /** How long this file is by its own account, when its start is here; -1 when not known. */
    static double seconds(String target) {
        Entry e = entry;
        return e != null && e.target.equals(target) ? e.seconds : -1;
    }

    /** Fetches the parts. Blocks. Returns the HTTP code of the first answer. */
    static int fetch(String target) throws IOException {
        Entry e = new Entry(target);
        entry = e;
        return fetch(e);
    }

    private static int fetch(Entry e) throws IOException {
        try {
            return parts(e);
        } finally {
            e.done();
        }
    }

    private static int parts(Entry e) throws IOException {
        String target = e.target;
        long t0 = SystemClock.uptimeMillis();
        HttpURLConnection c = LocalServer.openUpstream(target, "bytes=0-" + (HEAD - 1));
        int code;
        try {
            code = c.getResponseCode();
            Matcher m = code == 206 ? CONTENT_RANGE.matcher(String.valueOf(c.getHeaderField("Content-Range"))) : null;
            // No byte ranges: nothing can be put together from parts.
            if (m == null || !m.matches() || !m.group(1).equals("0")) return code;
            e.total = Long.parseLong(m.group(3));
            e.type = c.getContentType();
            if (e.total < STAND_IN) {
                Log.i("CodioTiming", "a stand-in clip of " + e.total / 1024 + " KB, not the file");
                standIns.put(target, SystemClock.uptimeMillis());
            } else {
                standIns.remove(target);
            }
            e.head = new Part(0, read(c.getInputStream(), (int) Math.min(HEAD, e.total), e));
            e.arrived();
        } finally {
            c.disconnect();
        }
        long at = FileIndex.at(e.head.data, e.total, TAIL_MAX);
        if (at > 0 && entry == e) {
            c = LocalServer.openUpstream(target, "bytes=" + at + "-" + (e.total - 1));
            try {
                if (c.getResponseCode() == 206) {
                    byte[] end = read(c.getInputStream(), (int) (e.total - at), e);
                    long t1 = SystemClock.uptimeMillis();
                    String cut = FileIndex.shorten(e.head.data, end);
                    if (cut != null) Log.i("CodioTiming", "index shortened, " + cut + " in " + (SystemClock.uptimeMillis() - t1) + " ms");
                    e.tail = new Part(at, end);
                }
            } finally {
                c.disconnect();
            }
        }
        e.seconds = FileIndex.length(e.head.data, e.tail != null ? e.tail.data : null);
        Log.i("CodioTiming", "start of the file kept (" + Math.round(e.seconds) + "s long): " + e.head.data.length / 1024 + " KB"
                + (e.tail != null ? " and its last " + e.tail.data.length / 1024 + " KB" : "") + " in " + (SystemClock.uptimeMillis() - t0) + " ms");
        return code;
    }

    private static byte[] read(InputStream in, int size, Entry e) throws IOException {
        byte[] b = new byte[size];
        int n = 0, r;
        while (n < size && (r = in.read(b, n, Math.min(256 * 1024, size - n))) > 0) {
            n += r;
            if (entry != e) throw new IOException("another title was opened");
        }
        if (n < size) throw new IOException("cut off");
        return b;
    }

    /**
     * Answers a player's request from the kept parts, then from the server where they end. False = nothing was sent
     * (the file or that place isn't here). An IOException after that means the player hung up, or the server did.
     */
    static boolean serve(final String target, String range, OutputStream out, java.net.Socket client, ExecutorService pool) throws IOException {
        Entry e = entry;
        if (e == null || !e.target.equals(target)) return false;
        long from = 0;
        Matcher m = range != null ? RANGE.matcher(range.trim()) : null;
        if (m != null) {
            if (!m.matches()) return false;
            from = Long.parseLong(m.group(1));
        }
        e.await(from);
        long last = e.total - 1;
        if (m != null) {
            if (!m.group(2).isEmpty()) last = Math.min(last, Long.parseLong(m.group(2)));
        }
        e.playing = true;
        Part head = e.head, tail = e.tail, spot = e.spot;
        Part p = head != null && head.has(from) ? head : tail != null && tail.has(from) ? tail : spot != null && spot.has(from) ? spot : null;
        if (p == null || last < from) return false;
        StringBuilder sb = new StringBuilder(range != null ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n");
        if (range != null) sb.append("Content-Range: bytes ").append(from).append('-').append(last).append('/').append(e.total).append("\r\n");
        if (e.type != null) sb.append("Content-Type: ").append(e.type).append("\r\n");
        sb.append("Content-Length: ").append(last - from + 1).append("\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n");
        out.write(sb.toString().getBytes("ISO-8859-1"));

        client.setSoTimeout(0);
        Log.i("CodioTiming", "GET " + range + " from the kept " + (p == head ? "start" : p == tail ? "end" : "spot"));

        final long next = p.from + p.data.length;
        final String rest = next <= last ? "bytes=" + next + "-" + last : null;
        Future<HttpURLConnection> more = null;
        try {
            int at = (int) (from - p.from), end = (int) (Math.min(last + 1, next) - p.from), sent = 0;
            while (at < end) {
                // Most requests are a look at a few KB: only a player that keeps reading gets a connection of its own.
                if (more == null && rest != null && sent >= COMMITTED) more = open(target, rest, pool);
                int n = Math.min(128 * 1024, end - at);
                out.write(p.data, at, n);
                at += n;
                sent += n;
            }
            if (rest != null) {
                if (more == null) more = open(target, rest, pool);
                HttpURLConnection c;
                try {
                    c = more.get();
                } catch (Exception x) {
                    throw new IOException("couldn't carry on: " + x.getMessage());
                }
                Matcher r = CONTENT_RANGE.matcher(String.valueOf(c.getHeaderField("Content-Range")));
                if (c.getResponseCode() != 206 || !r.matches() || Long.parseLong(r.group(1)) != next || Long.parseLong(r.group(3)) != e.total) {
                    if (entry == e) entry = null; // not the same file any more
                    throw new IOException("the rest of the file isn't there");
                }
                // Played past: its memory is of more use to the player now.
                if (p == spot && e.spot == spot) {
                    e.spot = null;
                    e.spotFor = -1;
                }
                p = spot = null;
                InputStream in = c.getInputStream();
                byte[] buf = new byte[256 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            }
            out.flush();
        } finally {
            if (more != null) close(more, pool);
        }
        return true;
    }

    private static Future<HttpURLConnection> open(final String target, final String range, ExecutorService pool) {
        return pool.submit(new Callable<HttpURLConnection>() {
            @Override
            public HttpURLConnection call() throws Exception {
                return LocalServer.openUpstream(target, range);
            }
        });
    }

    private static void close(final Future<HttpURLConnection> f, ExecutorService pool) {
        pool.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    f.get().disconnect();
                } catch (Exception ignored) {
                }
            }
        });
    }
}
