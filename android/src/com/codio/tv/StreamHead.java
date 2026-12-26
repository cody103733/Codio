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
    /** This much of an MKV says where its index is. */
    private static final int EARLY = 256 * 1024;
    private static final int HEAD = 4 * 1024 * 1024, TAIL_MAX = 16 * 1024 * 1024;
    /** From the place to go on from: a few seconds of a 4K film. Not much is left for it on a TV with little memory. */
    private static final int SPOT = 24 * 1024 * 1024, SPOT_LOW_RAM = 8 * 1024 * 1024, SPOT_BEFORE = 64 * 1024;
    /** The player has read this much of a kept part: it stays, so the rest is asked for ahead of time. */
    private static final long PATIENCE = 8000;
    private static final int COMMITTED = 1024 * 1024;
    /** With this much left of a kept part, the download of what follows starts. */
    private static final int SOON = 8 * 1024 * 1024;
    /** A player that reads this much after the kept start isn't only having a look before it goes to its place. */
    private static final int LOOK = 16 * 1024 * 1024;
    private static final Pattern CONTENT_RANGE = Pattern.compile("bytes (\\d+)-(\\d+)/(\\d+)");
    private static final Pattern RANGE = Pattern.compile("bytes=(\\d+)-(\\d*)");

    /** A piece of the file, handed on while it is still arriving. */
    private static final class Part {
        final long from;
        final byte[] data;
        /** What there will be of it, and what is here (from its start on). */
        private int size, have;

        Part(long from, int size) {
            this.from = from;
            this.data = new byte[size];
            this.size = size;
        }

        Part(long from, byte[] data) {
            this.from = from;
            this.data = data;
            size = have = data.length;
        }

        synchronized boolean has(long at) {
            return at >= from && at < from + size;
        }

        synchronized long end() {
            return from + size;
        }

        synchronized int have() {
            return have;
        }

        synchronized void here(int n) {
            if (n <= have) return;
            have = n;
            notifyAll();
        }

        /** No more is coming. */
        synchronized void over() {
            size = have;
            notifyAll();
        }

        /** How much is here once there is something at this place; no more than at when it ends there. */
        synchronized int await(int at) throws IOException {
            try {
                while (have <= at && at < size) wait();
            } catch (InterruptedException x) {
                Thread.currentThread().interrupt();
                throw new IOException("interrupted");
            }
            return have;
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

        private boolean has(long at) {
            Part h = head, t = tail, s = spot;
            return h != null && h.has(at) || t != null && t.has(at) || s != null && s.has(at);
        }

        /** Until this place in the file is here (or arriving), or it is clear that it won't be; not for ever. */
        synchronized void await(long at) {
            long until = SystemClock.uptimeMillis() + PATIENCE, left;
            try {
                while (!has(at) && (!done || spotSoon || spotComing && at >= spotFor && at < spotFor + spotSize) && (left = until - SystemClock.uptimeMillis()) > 0) wait(left);
            } catch (InterruptedException x) {
                Thread.currentThread().interrupt();
            }
        }

        /** The place in the file spot was fetched for (or is being). */
        long spotFor = -1;
        int spotSize;
        /** About to be asked for, the place in the file isn't known yet. */
        boolean spotSoon;
        /** Asked for, no answer yet. */
        boolean spotComing;
        /** The player reads from the server itself: what is still on its way must not hold that up. */
        volatile boolean playing;
        /** The player starts some way in: it only looks at the start of the file, then goes there. */
        volatile boolean glance;
        /** It has gone there: a request for the start that is still open is one it left. */
        volatile boolean went;
        /** When it got its answer there, 0 = not yet. */
        volatile long answered;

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
        if (e == null || !e.target.equals(target)) return;
        if (seconds < 1) return; // (asked while Play is on its way, which knows better)
        e.playing = false;
        spot(e, seconds);
    }

    private static void spot(final Entry e, double seconds) throws IOException {
        Part head = e.head, tail = e.tail;
        if (head == null || seconds < 1) return;
        long at = FileIndex.place(soFar(head), tail != null ? tail.data : null, seconds);
        if (at < 0 || e.seconds > 0 && seconds > e.seconds * PAST_END) {
            e.glance = false;
            return;
        }
        at = Math.max(0, at - SPOT_BEFORE);
        final boolean low = com.codio.tv.ui.Images.lowRam;
        final int size = (int) Math.min(low ? SPOT_LOW_RAM : SPOT, e.total - at);
        synchronized (e) {
            if (head.has(at)) e.glance = false;
            if (head.has(at) || e.spotFor == at || size <= 0) return;
            e.spotFor = at;
            e.spotSize = size;
            e.spotComing = true;
            e.spotSoon = false;
            e.notifyAll();
            e.spot = null;
        }
        final long t0 = SystemClock.uptimeMillis(), from = at;
        Part p = null;
        try {
            HttpURLConnection c = LocalServer.openUpstream(e.target, "bytes=" + from + "-" + (from + size - 1));
            try {
                if (c.getResponseCode() != 206) return;
                p = new Part(from, size);
                synchronized (e) {
                    if (e.spotFor != from) return;
                    e.spot = p;
                    e.spotComing = false;
                    e.notifyAll();
                }
                // The second half comes over a connection of its own: servers give each one only so much.
                final Part part = p;
                final int half = low || size < SPOT_LOW_RAM ? size : size / 2;
                final int[] second = {0};
                Thread other = null;
                if (half < size) {
                    other = new Thread("codio-spot") {
                        @Override
                        public void run() {
                            HttpURLConnection c2 = null;
                            try {
                                c2 = LocalServer.openUpstream(e.target, "bytes=" + (from + half) + "-" + (from + size - 1));
                                if (c2.getResponseCode() != 206) return;
                                InputStream in = c2.getInputStream();
                                int n = 0, r;
                                while (half + n < size && wanted(e, part) && (r = in.read(part.data, half + n, Math.min(256 * 1024, size - half - n))) > 0) {
                                    n += r;
                                    synchronized (second) {
                                        second[0] = n;
                                        if (part.have() >= half) part.here(half + n);
                                    }
                                }
                            } catch (IOException x) {
                                // What came of it still helps.
                            } finally {
                                if (c2 != null) c2.disconnect();
                            }
                        }
                    };
                    other.start();
                }
                InputStream in = c.getInputStream();
                int n = 0, r;
                while (n < half && wanted(e, p) && (r = in.read(p.data, n, Math.min(256 * 1024, half - n))) > 0) {
                    n += r;
                    synchronized (second) {
                        p.here(n < half ? n : half + second[0]);
                    }
                }
                if (other != null) {
                    if (n < half) p.over(); // a hole: the second half is of no use
                    other.join();
                }
                Log.i("CodioTiming", "the file from " + Math.round(seconds) + "s kept: " + p.have() / 1024 + " KB in " + (SystemClock.uptimeMillis() - t0) + " ms");
            } finally {
                c.disconnect();
            }
        } catch (InterruptedException x) {
            Thread.currentThread().interrupt();
        } finally {
            if (p != null) p.over();
            synchronized (e) {
                if (e.spotFor == from) {
                    e.spotComing = false;
                    if (p == null || p.have() < size) e.spotFor = -1; // may be tried again
                }
                e.notifyAll();
            }
        }
    }

    private static boolean wanted(Entry e, Part p) {
        return entry == e && e.spot == p && !e.playing;
    }

    /** What is here of a part that may still be arriving. */
    private static byte[] soFar(Part p) {
        int n = p.have();
        return n == p.data.length ? p.data : java.util.Arrays.copyOf(p.data, n);
    }

    /**
     * Play was pressed for a file that isn't here: its start and index are fetched after all, and the player's requests
     * wait for them (serve()). It would ask for the same parts, one by one, and take seconds to read an index that
     * hasn't been shortened. So is the part from this many seconds in (0 = from the start). known runs (on another
     * thread) once what the file is like is known: standIn(), seconds().
     */
    static void starting(final String target, final double from, final Runnable known) {
        final boolean here = knows(target);
        final Entry e = here ? entry : new Entry(target);
        entry = e;
        e.playing = false;
        e.glance = from >= 1;
        e.went = false;
        // Not on the shared threads: addons that take their time can keep those busy.
        new Thread("codio-start") {
            @Override
            public void run() {
                try {
                    if (here) e.awaitDone();
                    else fetch(e, from);
                } catch (Exception x) {
                    Log.i("CodioTiming", "start of the file not kept: " + x.getClass().getSimpleName());
                }
                known.run();
                try {
                    // (Here already, or on its way: then this does nothing.)
                    if (entry == e && !e.playing) spot(e, from);
                } catch (Exception x) {
                    Log.i("CodioTiming", "the place to go on from not kept: " + x.getClass().getSimpleName());
                }
            }
        }.start();
    }

    /** How long this file is by its own account, when its start is here; -1 when not known. */
    static double seconds(String target) {
        Entry e = entry;
        return e != null && e.target.equals(target) ? e.seconds : -1;
    }

    /** Fetches the parts, for a player that starts this many seconds in. Blocks. Returns the HTTP code of the first answer. */
    static int fetch(String target, double from) throws IOException {
        Entry e = new Entry(target);
        e.glance = from >= 1;
        entry = e;
        return fetch(e, from);
    }

    private static int fetch(Entry e, double from) throws IOException {
        try {
            return parts(e, from);
        } finally {
            e.done();
        }
    }

    private static int parts(final Entry e, final double from) throws IOException {
        String target = e.target;
        long t0 = SystemClock.uptimeMillis();
        HttpURLConnection c = LocalServer.openUpstream(target, "bytes=0-" + (HEAD - 1));
        int code;
        Thread end = null;
        Part head = null;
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
            head = new Part(0, (int) Math.min(HEAD, e.total));
            e.head = head;
            e.arrived();
            InputStream in = c.getInputStream();
            int n = 0, r, size = head.data.length;
            boolean looked = false;
            while (n < size && (r = in.read(head.data, n, Math.min(64 * 1024, size - n))) > 0) {
                head.here(n += r);
                if (entry != e) throw new IOException("another title was opened");
                if (looked || n < EARLY || n == size) continue;
                // An MKV says right at its start where its index is: that comes at the same time.
                looked = true;
                final long at = FileIndex.at(soFar(head), e.total, TAIL_MAX);
                if (at < size || !FileIndex.isMkv(head.data)) continue;
                end = new Thread("codio-index") {
                    @Override
                    public void run() {
                        try {
                            tail(e, at);
                            spotSoon(e, from);
                        } catch (Exception x) {
                            Log.i("CodioTiming", "index not kept: " + x.getClass().getSimpleName());
                        }
                    }
                };
                end.start();
            }
            if (n < size) throw new IOException("cut off");
        } finally {
            if (head != null) head.over();
            c.disconnect();
        }
        if (end != null) {
            try {
                end.join();
            } catch (InterruptedException x) {
                Thread.currentThread().interrupt();
            }
        }
        if (e.tail == null && entry == e) {
            long at = FileIndex.at(head.data, e.total, TAIL_MAX);
            if (at > 0) tail(e, at);
        }
        e.seconds = FileIndex.length(head.data, e.tail != null ? e.tail.data : null);
        spotSoon(e, from);
        Log.i("CodioTiming", "start of the file kept (" + Math.round(e.seconds) + "s long): " + head.data.length / 1024 + " KB"
                + (e.tail != null ? " and its last " + e.tail.data.length / 1024 + " KB" : "") + " in " + (SystemClock.uptimeMillis() - t0) + " ms");
        return code;
    }

    /** The last part of the file, with its index. */
    private static void tail(Entry e, long at) throws IOException {
        HttpURLConnection c = LocalServer.openUpstream(e.target, "bytes=" + at + "-" + (e.total - 1));
        try {
            if (c.getResponseCode() != 206) return;
            byte[] end = read(c.getInputStream(), (int) (e.total - at), e), head = soFar(e.head);
            long t1 = SystemClock.uptimeMillis();
            String cut = FileIndex.shorten(head, end);
            if (cut != null) Log.i("CodioTiming", "index shortened, " + cut + " in " + (SystemClock.uptimeMillis() - t1) + " ms");
            e.seconds = FileIndex.length(head, end);
            e.tail = new Part(at, end);
            e.arrived();
        } finally {
            c.disconnect();
        }
    }

    /** spot(), without waiting for it; once it is asked for (or it is clear that it won't be), this returns. */
    private static void spotSoon(final Entry e, final double from) {
        if (from < 1 || entry != e || e.playing) return;
        synchronized (e) {
            if (e.spotFor >= 0 || e.spotSoon) return;
            e.spotSoon = true;
        }
        new Thread("codio-spot") {
            @Override
            public void run() {
                try {
                    spot(e, from);
                } catch (Exception x) {
                    Log.i("CodioTiming", "the place to go on from not kept: " + x.getClass().getSimpleName());
                }
                synchronized (e) {
                    e.spotSoon = false;
                    e.notifyAll();
                }
            }
        }.start();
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

    /** The player reads through StreamFeed: it holds a hundred MB, too much where memory is short. */
    private static boolean feeds(Entry e) {
        return !com.codio.tv.ui.Images.lowRam && e.head != null && e.total > 0;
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
        // (It keeps its request for the start open until this one is answered.)
        if (e.glance && !startOrEnd(e, from)) {
            e.answered = 0;
            e.went = true;
        }
        e.await(from);
        long last = e.total - 1;
        if (m != null) {
            if (!m.group(2).isEmpty()) last = Math.min(last, Long.parseLong(m.group(2)));
        }
        Part head = e.head, tail = e.tail, spot = e.spot;
        Part p = head != null && head.has(from) ? head : tail != null && tail.has(from) ? tail : spot != null && spot.has(from) ? spot : null;
        if (p == null) e.playing = true;
        if (e.glance && (p == null || p == spot)) {
            e.answered = SystemClock.uptimeMillis();
            e.went = true;
            e.glance = false;
        }
        if (last < from) return false;
        if (p == null) return feeds(e) && range != null && StreamFeed.serve(target, from, last, out, true);
        StringBuilder sb = new StringBuilder(range != null ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n");
        if (range != null) sb.append("Content-Range: bytes ").append(from).append('-').append(last).append('/').append(e.total).append("\r\n");
        if (e.type != null) sb.append("Content-Type: ").append(e.type).append("\r\n");
        sb.append("Content-Length: ").append(last - from + 1).append("\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n");
        out.write(sb.toString().getBytes("ISO-8859-1"));

        client.setSoTimeout(0);
        Log.i("CodioTiming", "GET " + range + " from the kept " + (p == head ? "start" : p == tail ? "end" : "spot"));

        long next = Math.max(from, p.end()); // (it may have been cut off before from just now)
        String rest = next <= last ? "bytes=" + next + "-" + last : null;
        // From one place on, everything comes from one download that reads ahead.
        final boolean feed = feeds(e);
        boolean soon = false;
        Future<HttpURLConnection> more = null;
        try {
            int at = (int) (from - p.from), end = (int) (Math.min(last + 1, next) - p.from), sent = 0;
            while (at < end) {
                // Most requests are a look at a few KB: only a player that keeps reading gets a connection of its own.
                // (Nor one that reads ahead from the start before it goes to its place.)
                if (feed && !soon && !(p == head && (e.went || looks(e))) && rest != null && sent >= COMMITTED && end - at < SOON && p.have() >= end) {
                    soon = true;
                    StreamFeed.soon(target, next);
                }
                if (!feed && more == null && rest != null && sent >= COMMITTED && !(p == head && e.went)) more = open(target, rest, pool);
                int here = p.await(at);
                if (here <= at) {
                    // Cut off: from here on it comes from the server.
                    if (more != null) close(more, pool);
                    more = null;
                    next = p.from + at;
                    rest = "bytes=" + next + "-" + last;
                    break;
                }
                int n = Math.min(128 * 1024, Math.min(here, end) - at);
                out.write(p.data, at, n);
                at += n;
                sent += n;
            }
            final boolean look = feed && p == head && looks(e); // (untilGone() ends it)
            if (rest != null && p == head) untilGone(e, client);
            if (rest != null && look) {
                next = look(target, next, last, e.total, out);
                if (next > last) rest = null;
                else untilGone(e, client);
            }
            if (rest != null && feed) {
                StreamFeed.body(target, next, last, e.total, out);
            } else if (rest != null) {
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

    /**
     * VLC reads a little past the kept start of an MKV before it goes to its place. It gets that straight from the
     * server, as fast as it takes it: a read-ahead takes bandwidth from the place, and with plenty there VLC reads all
     * the way to its place instead of going there. Returns where to go on from; an IOException means the player hung up.
     */
    private static long look(String target, long from, long last, long total, OutputStream out) throws IOException {
        long at = from;
        HttpURLConnection c = null;
        try {
            InputStream in;
            try {
                c = LocalServer.openUpstream(target, "bytes=" + from + "-" + last);
                Matcher r = CONTENT_RANGE.matcher(String.valueOf(c.getHeaderField("Content-Range")));
                if (c.getResponseCode() != 206 || !r.matches() || Long.parseLong(r.group(1)) != from || Long.parseLong(r.group(3)) != total) return from;
                in = c.getInputStream();
            } catch (IOException x) {
                return from;
            }
            byte[] buf = new byte[256 * 1024];
            while (at <= last && at - from < LOOK) {
                int n;
                try {
                    n = in.read(buf);
                } catch (IOException x) {
                    break; // the server broke off: the read-ahead tries again from here
                }
                if (n <= 0) break;
                n = (int) Math.min(n, last + 1 - at);
                out.write(buf, 0, n);
                at += n;
            }
            return at;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /** An MKV whose player still only has a look at the start. (An MP4 starts sooner with the read-ahead there.) */
    private static boolean looks(Entry e) {
        return e.glance && FileIndex.isMkv(e.head.data);
    }

    private static boolean wait(Entry e, long since) {
        long now = SystemClock.uptimeMillis(), answered = e.answered;
        return e.went && now - since < 10000 && (answered == 0 || now - answered < 1500);
    }

    private static boolean startOrEnd(Entry e, long at) {
        Part head = e.head, tail = e.tail;
        return at < HEAD || head != null && head.has(at) || tail != null && at >= tail.from || e.total > 0 && at >= e.total - TAIL_MAX;
    }

    /**
     * The player has all of the kept start and has asked for its place: more of the start would only take bandwidth
     * from that. (Before it asks, it gets more at once: VLC reads a little past the kept start before it goes on, and
     * waiting to see whether it leaves made every resume 1.5 seconds slower.)
     */
    private static void untilGone(Entry e, java.net.Socket client) throws IOException {
        // (Not gone yet: it still only has a look. An MKV's start is asked for twice before it goes.)
        if (!e.went && looks(e)) return;
        long since = SystemClock.uptimeMillis();
        try {
            client.setSoTimeout(50);
            while (entry == e && wait(e, since)) {
                try {
                    if (client.getInputStream().read() < 0) throw new IOException("the player has gone on");
                } catch (java.net.SocketTimeoutException x) {
                    // Still there.
                }
            }
        } finally {
            client.setSoTimeout(0);
        }
        e.glance = e.went = false;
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
