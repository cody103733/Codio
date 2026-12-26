package com.codio.tv;

import android.os.SystemClock;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * One continuous download of a stream, shared by every request the player makes for it. Android's player keeps
 * reopening the file at positions a few MB apart (audio and video read separately), and a fresh connection each time
 * meant it never got ahead. Here one connection keeps downloading up to AHEAD past the furthest reader, keeps BEHIND
 * of already-read data, and any request that starts inside (or just past) that window is served from it.
 * VLC's requests come here too (body(), through StreamHead): a short jump then finds its place in the window instead of
 * downloading it again.
 */
final class StreamFeed {
    private static final String TAG = "CodioDV";
    private static final int CHUNK = 512 * 1024;
    // AHEAD past the furthest reader; data a reader still needs is kept while it's at most MAX_GAP behind the furthest
    // (the player reads audio and video at two places ~20 MB apart, and dropping the slower one froze the picture);
    // with nobody reading, BEHIND stays for a quick reopen.
    private static final long AHEAD = Math.max(32L << 20, Math.min(48L << 20, Runtime.getRuntime().maxMemory() / 10));
    private static final long BEHIND = 48L << 20, MAX_GAP = 64L << 20, JOIN_GAP = 6L << 20;
    /**
     * For VLC, which reads at one place: this much behind it. It is ahead of the picture by what it has buffered, so ten
     * seconds back in a 4K film are 80 MB behind it.
     */
    private static final long BEHIND_ONE = Math.max(32L << 20, Math.min(96L << 20, Runtime.getRuntime().maxMemory() / 5));
    /**
     * After a jump VLC looks for the right frame, now and then some steps back by a MB or two, each a new request: with
     * the first such step this much before the window is added to it over a second connection. (Not with every jump:
     * that made each of them half a second slower.) Whole chunks.
     */
    private static final int LEAD = 12 * CHUNK;
    /**
     * After a jump, once this much more has come than the film needs, what comes before the place is fetched too, a LEAD
     * at a time: ten seconds back right after a jump (it went a bit too far) is before the place it jumped to. It gives
     * way to the picture: with less than ENOUGH to spare it waits, and on a slow line it never starts. (What is ahead of
     * VLC says little: it takes all it can get for its own buffer first.)
     */
    private static final long PLENTY = 12L << 20, ENOUGH = 8L << 20;
    /** At least that many; more when ten seconds of the film and what VLC reads around them are more. */
    private static final int LEADS = 4;
    private static final long AROUND = 8L << 20;
    /** VLC may step back again by a MB or two: that much more comes at once. */
    private static final int MARGIN = 2 << 20;
    /** With this much here from the place on, its download waits while VLC reads what comes before: that is needed first. */
    private static final long WAITS = 2L << 20;
    private static final int MAX_FEEDS = 2;
    private static final long IDLE_AHEAD = 2L << 20;
    private static final long IDLE_MS = 20000;

    private static final List<StreamFeed> feeds = new ArrayList<>();

    final String target;
    private final List<byte[]> chunks = new ArrayList<>();
    private long first;         // where it began, or what has been added before that
    private long base;          // file offset of chunks.get(0)[0]
    private long end;           // file offset just after the last downloaded byte
    private long furthest;      // furthest position a reader has asked for
    private long total = -1;    // file size
    private String contentType;
    private boolean eof, dead;
    /** What comes before base while it is on its way (then it goes to the front of chunks): from leadFrom to leadEnd. */
    private byte[] lead;
    private long leadFrom, leadEnd;
    /** VLC has asked for a place before that meanwhile (-1: no): it comes next. */
    private long leadNext = -1;
    /** Somebody reads there, or is about to: it doesn't wait for anything. */
    private boolean leadNow;
    private final boolean one;
    /** VLC jumped here (it didn't just go on from a part that was kept). */
    private boolean jumped;
    private int leads;
    private final long began, beganAt = SystemClock.uptimeMillis();
    private int readers;
    private final List<long[]> positions = new ArrayList<>(); // where each active reader is
    private long lastUsed = SystemClock.uptimeMillis();
    private HttpURLConnection conn;

    private StreamFeed(String target, long start, boolean one) {
        this.target = target;
        this.one = one;
        this.began = this.first = this.base = this.end = this.furthest = start;
    }

    /** Serves "Range: bytes=start-[last]" for target from a shared feed. Returns false if it couldn't (caller falls back). */
    static boolean serve(String target, String range, OutputStream out) throws IOException {
        return serve(target, range, out, false);
    }

    /** What VLC read here last, until the player is left. */
    private static volatile String vlcs;

    static boolean reads(String target) {
        return target.equals(vlcs);
    }

    static boolean serve(String target, String range, OutputStream out, boolean one) throws IOException {
        long start, last = -1;
        try {
            String r = range.trim().toLowerCase();
            if (!r.startsWith("bytes=") || r.contains(",")) return false;
            String[] p = r.substring(6).split("-", -1);
            start = Long.parseLong(p[0].trim());
            if (p.length > 1 && !p[1].trim().isEmpty()) last = Long.parseLong(p[1].trim());
        } catch (Exception e) {
            return false;
        }
        return serve(target, start, last, out, one);
    }

    /** one: the player reads at one place at a time (VLC), so a request somewhere else means it has left the old one. */
    static boolean serve(String target, long start, long last, OutputStream out, boolean one) throws IOException {
        StreamFeed f = find(target, start, one, one);
        if (!f.waitStarted()) {
            f.release();
            return false;
        }
        try {
            f.respond(start, last, out);
        } finally {
            f.release();
        }
        return true;
    }

    /** Only what is in the file from..last, for an answer whose start was sent already. size = what the file has to have. */
    static void body(String target, long from, long last, long size, OutputStream out) throws IOException {
        StreamFeed f = find(target, from, true, false);
        try {
            if (!f.waitStarted()) throw new IOException("no download");
            synchronized (f) {
                if (f.total != size) throw new IOException("not the same file any more");
            }
            f.send(from, last, out);
        } finally {
            f.release();
        }
    }

    /** The player will be here in a moment: the download starts. */
    static void soon(String target, long from) {
        find(target, from, true, false).release();
    }

    /** Leaving the player: the memory is free again. */
    static void clear() {
        synchronized (feeds) {
            for (StreamFeed f : feeds) f.kill();
            feeds.clear();
            vlcs = null;
        }
    }

    private static StreamFeed find(String target, long start, boolean one, boolean jump) {
        synchronized (feeds) {
            if (one) vlcs = target;
            StreamFeed best = null;
            for (StreamFeed f : feeds) {
                synchronized (f) {
                    if (f.dead || !f.target.equals(target)) continue;
                    if (one && f.stepBack(start)) {
                        Log.i(TAG, "feed: a step back, adding what comes before " + (f.base >> 20) + " MB (" + ((f.base - start) >> 10) + " KB back)");
                        f.startLead(true, start - MARGIN);
                    } else if (one && f.lead != null && start < f.base && start >= f.leadFrom - LEAD && start >= 0) {
                        f.leadNow = true;
                        if (start < f.leadFrom) f.leadNext = f.leadNext >= 0 ? Math.min(f.leadNext, start) : start;
                        f.notifyAll();
                    }
                    if (start >= (f.lead == null ? f.base : f.leadNext >= 0 ? f.leadNext : f.leadFrom) && start <= f.end + JOIN_GAP && (f.total < 0 || start < f.total)) {
                        best = f;
                        break;
                    }
                }
            }
            if (best == null) {
                // VLC jumped away: what it leaves is of no use, and must not take bandwidth or memory from the new place.
                if (one) {
                    for (StreamFeed f : feeds) f.kill();
                    feeds.clear();
                }
                // Downloads nobody has read from for a few seconds go first (e.g. the file's index at its end).
                for (java.util.Iterator<StreamFeed> it = feeds.iterator(); it.hasNext(); ) {
                    StreamFeed f = it.next();
                    if (f.readers == 0 && SystemClock.uptimeMillis() - f.lastUsed > 3000) {
                        it.remove();
                        f.kill();
                    }
                }
                // Drop a feed beyond the limit: an idle one if there is one, else the least recently used.
                while (feeds.size() >= MAX_FEEDS) {
                    StreamFeed old = null;
                    for (StreamFeed f : feeds) {
                        boolean idle = f.readers == 0, oldIdle = old != null && old.readers == 0;
                        if (old == null || (idle && !oldIdle) || (idle == oldIdle && f.lastUsed < old.lastUsed)) old = f;
                    }
                    feeds.remove(old);
                    old.kill();
                }
                best = new StreamFeed(target, start, one);
                best.jumped = jump;
                feeds.add(best);
                best.startDownload();
                Log.e(TAG, "feed: new download at " + (start >> 20) + " MB");
            }
            synchronized (best) {
                best.readers++;
                best.lastUsed = SystemClock.uptimeMillis();
                if (start > best.furthest) best.furthest = start;
            }
            return best;
        }
    }

    private synchronized boolean waitStarted() {
        long until = SystemClock.uptimeMillis() + 30000;
        while (total < 0 && !dead) {
            long left = until - SystemClock.uptimeMillis();
            if (left <= 0) return false;
            try {
                wait(left);
            } catch (InterruptedException e) {
                return false;
            }
        }
        return !dead || total >= 0;
    }

    private void respond(long start, long last, OutputStream out) throws IOException {
        long tot;
        String type;
        synchronized (this) {
            tot = total;
            type = contentType;
        }
        if (last < 0 || last >= tot) last = tot - 1;
        StringBuilder sb = new StringBuilder("HTTP/1.1 206 Partial Content\r\n");
        if (type != null) sb.append("Content-Type: ").append(type).append("\r\n");
        sb.append("Accept-Ranges: bytes\r\n");
        sb.append("Content-Range: bytes ").append(start).append('-').append(last).append('/').append(tot).append("\r\n");
        sb.append("Content-Length: ").append(last - start + 1).append("\r\n");
        sb.append("Cache-Control: no-store\r\nConnection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.ISO_8859_1));
        send(start, last, out);
    }

    private void send(long start, long last, OutputStream out) throws IOException {
        long pos = start;
        byte[] buf = new byte[CHUNK];
        long[] me = {start};
        synchronized (this) {
            positions.add(me);
        }
        try {
        while (pos <= last) {
            int n;
            synchronized (this) {
                while ((pos >= end && !eof || pos < base && lead != null && pos >= leadHere(pos)) && !dead) {
                    if (pos > furthest) furthest = pos;
                    try {
                        wait(1000);
                    } catch (InterruptedException e) {
                        throw new IOException("interrupted");
                    }
                }
                boolean early = pos < base && lead != null && pos < leadHere(pos);
                if (pos < base && !early) {
                    if (dead) throw new IOException("download stopped");
                    Log.e(TAG, "feed: reader at " + (pos >> 20) + " MB fell behind the window (" + (base >> 20) + " MB)");
                    throw new IOException("position already dropped");
                }
                if (!early && pos >= end) throw new IOException(dead ? "download stopped" : "end of file");
                n = (int) Math.min(buf.length, last - pos + 1);
                if (early) {
                    n = (int) Math.min(n, leadHere(pos) - pos);
                    System.arraycopy(lead, (int) (pos - leadFrom), buf, 0, n);
                } else {
                    n = copy(pos, buf, n);
                }
                if (pos + n > furthest) furthest = pos + n;
                lastUsed = SystemClock.uptimeMillis();
                notifyAll(); // the downloader may be waiting for room
            }
            out.write(buf, 0, n);
            pos += n;
            synchronized (this) {
                me[0] = pos;
            }
        }
        out.flush();
        } finally {
            synchronized (this) {
                positions.remove(me);
                notifyAll();
            }
        }
    }

    /** Copies from the window at pos; holds the lock. */
    private int copy(long pos, byte[] buf, int max) {
        long off = pos - base;
        int i = (int) (off / CHUNK), at = (int) (off % CHUNK);
        int n = 0;
        while (n < max && i < chunks.size()) {
            byte[] c = chunks.get(i);
            int len = chunkLen(i);
            int take = Math.min(len - at, max - n);
            if (take <= 0) break;
            System.arraycopy(c, at, buf, n, take);
            n += take;
            at = 0;
            i++;
        }
        return n;
    }

    private int chunkLen(int i) {
        if (i < chunks.size() - 1) return CHUNK;
        long l = end - base - (long) i * CHUNK;
        return (int) Math.min(CHUNK, l);
    }

    private synchronized void release() {
        readers--;
        lastUsed = SystemClock.uptimeMillis();
        if (dead && readers == 0) chunks.clear();
    }

    private void kill() {
        synchronized (this) {
            dead = true;
            if (readers == 0) chunks.clear(); // (its thread may hang on to the rest for a while)
            notifyAll();
        }
        Log.e(TAG, "feed: dropped download at " + (end >> 20) + " MB");
    }

    /** Just before a window that has only begun. Holds the lock. */
    private boolean stepBack(long start) {
        return lead == null && base == first && base >= LEAD && start < base && start >= base - LEAD && furthest - base < BEHIND_ONE / 2;
    }

    /** How many LEADs before a jump are of use; what is kept behind VLC sets the limit. */
    private int leadsWanted() {
        double seconds = StreamHead.seconds(target);
        if (seconds < 1 || total <= 0) return LEADS;
        return Math.max(LEADS, (int) ((Math.min(BEHIND_ONE / 2, (long) (total / seconds * 10) + AROUND) + LEAD - 1) / LEAD));
    }

    /** How much more has come than the film needs at its average rate; what is ahead of VLC when that isn't known. */
    private long spare() {
        double seconds = StreamHead.seconds(target);
        if (seconds < 1 || total <= 0) return end - furthest - (12L << 20);
        return end - began - (long) (total / seconds * (SystemClock.uptimeMillis() - beganAt) / 1000);
    }

    /** Up to where that part is here, from this place on (no more than pos: it isn't). Holds the lock. */
    private long leadHere(long pos) {
        return pos < leadFrom ? pos : leadEnd;
    }

    /** What comes before the window, from about this place on (at most LEAD). now: VLC waits for it. Holds the lock. */
    private void startLead(boolean now, long from) {
        int size = (int) Math.min(LEAD, (base - Math.max(0, from) + CHUNK - 1) / CHUNK * CHUNK);
        if (size > base) size -= CHUNK;
        leadNow = now;
        leadNext = -1;
        lead = new byte[size];
        leadFrom = leadEnd = base - size;
        final long to = base;
        new Thread(() -> {
            boolean here = fetchLead(to);
            synchronized (this) {
                // It joins the window, unless that has moved on already.
                if (here && base == to && !dead) {
                    for (int i = 0; i < lead.length / CHUNK; i++) chunks.add(i, java.util.Arrays.copyOfRange(lead, i * CHUNK, (i + 1) * CHUNK));
                    first = base = leadFrom;
                }
                lead = null;
                if (here && !dead && leadNext >= 0 && leadNext < base) startLead(true, leadNext - MARGIN);
                notifyAll();
            }
        }, "codio-feed-lead").start();
    }

    private boolean fetchLead(long to) {
        for (int tries = 0; tries < 3; tries++) {
            HttpURLConnection c = null;
            try {
                long at;
                synchronized (this) {
                    if (dead) return false;
                    at = leadEnd;
                }
                c = LocalServer.openUpstream(target, "bytes=" + at + "-" + (to - 1));
                if (c.getResponseCode() != 206) throw new IOException("answer " + c.getResponseCode());
                InputStream in = c.getInputStream();
                byte[] buf = new byte[64 * 1024];
                while (at < to) {
                    int n = in.read(buf, 0, (int) Math.min(buf.length, to - at));
                    if (n <= 0) throw new IOException("cut off");
                    synchronized (this) {
                        while (!dead && !leadNow && !eof && spare() < ENOUGH && end - furthest < AHEAD / 2) wait(200);
                        if (dead) return false;
                        System.arraycopy(buf, 0, lead, (int) (at - leadFrom), n);
                        leadEnd = at += n;
                        notifyAll();
                    }
                }
                return true;
            } catch (InterruptedException e) {
                return false;
            } catch (IOException e) {
                Log.d(TAG, "feed: before the jump: " + e.getClass().getSimpleName());
            } finally {
                if (c != null) c.disconnect();
            }
        }
        return false;
    }

    private void startDownload() {
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    download();
                } catch (Throwable t) {
                    Log.e(TAG, "feed: download ended: " + t);
                } finally {
                    HttpURLConnection c;
                    // VLC's, through to the end of the file: what is here stays for jumps back (until clear()).
                    boolean keep;
                    synchronized (StreamFeed.this) {
                        keep = one && eof && !dead;
                        if (!keep) dead = true;
                        StreamFeed.this.notifyAll();
                        c = conn;
                        conn = null;
                    }
                    if (c != null) {
                        try {
                            c.disconnect();
                        } catch (Throwable ignored) {
                        }
                    }
                    if (!keep) synchronized (feeds) {
                        feeds.remove(StreamFeed.this);
                    }
                }
            }
        }, "codio-feed").start();
    }

    /** A connection that breaks is made again from where it was, a few times. */
    private void download() throws IOException {
        for (int tries = 0; ; ) {
            long was;
            synchronized (this) {
                was = end;
            }
            try {
                fill();
                return;
            } catch (IOException e) {
                synchronized (this) {
                    if (dead || total < 0) throw e;
                    if (end > was) tries = 0;
                }
                if (++tries > 3) throw e;
                Log.e(TAG, "feed: connection lost at " + (end >> 20) + " MB, trying again: " + e.getClass().getSimpleName());
                HttpURLConnection c;
                synchronized (this) {
                    c = conn;
                    conn = null;
                }
                if (c != null) c.disconnect();
                SystemClock.sleep(300L * tries);
            }
        }
    }

    private long ahead() {
        return readers == 0 && SystemClock.uptimeMillis() - lastUsed > 3000 ? IDLE_AHEAD : AHEAD;
    }

    private void fill() throws IOException {
        long start;
        synchronized (this) {
            start = end;
        }
        HttpURLConnection c = LocalServer.openUpstream(target, "bytes=" + start + "-");
        synchronized (this) {
            conn = c;
        }
        int code = c.getResponseCode();
        if (code != 206) throw new IOException("upstream answered " + code + " to a range request");
        String cr = c.getHeaderField("Content-Range");
        long tot = -1;
        if (cr != null && cr.indexOf('/') > 0) {
            try {
                tot = Long.parseLong(cr.substring(cr.indexOf('/') + 1).trim());
            } catch (NumberFormatException ignored) {
            }
        }
        if (tot <= 0) throw new IOException("no file size in " + cr);
        synchronized (this) {
            total = tot;
            contentType = c.getContentType();
            notifyAll();
        }
        InputStream in = c.getInputStream();
        while (true) {
            synchronized (this) {
                // Wait for room: AHEAD past the furthest reader. Stop when nobody has used this for a while.
                // Nobody reading (between the player's reopens, or a one-off look at the file's index): only a
                // little ahead, so idle downloads don't take bandwidth from the one the picture needs.
                while (!dead && (end - furthest >= ahead() || lead != null && leadNow && leadEnd < base && end - base >= WAITS)) {
                    if (readers == 0 && SystemClock.uptimeMillis() - lastUsed > IDLE_MS) return;
                    try {
                        wait(500);
                    } catch (InterruptedException e) {
                        return;
                    }
                }
                if (dead) return;
                if (readers == 0 && SystemClock.uptimeMillis() - lastUsed > IDLE_MS) return;
                // Drop what nobody needs any more (see AHEAD / BEHIND / MAX_GAP).
                long floor;
                if (one) {
                    floor = furthest - BEHIND_ONE;
                } else if (positions.isEmpty()) {
                    floor = furthest - BEHIND;
                } else {
                    long slowest = Long.MAX_VALUE;
                    for (long[] p : positions) slowest = Math.min(slowest, p[0]);
                    floor = Math.max(Math.min(furthest - BEHIND, slowest - (2L << 20)), furthest - MAX_GAP);
                }
                while (lead == null && chunks.size() > 1 && base + CHUNK <= floor) {
                    chunks.remove(0);
                    base += CHUNK;
                }
            }
            byte[] chunk;
            boolean fresh;
            int at;
            synchronized (this) {
                int lastLen = chunks.isEmpty() ? CHUNK : chunkLen(chunks.size() - 1);
                fresh = lastLen >= CHUNK;
                chunk = fresh ? null : chunks.get(chunks.size() - 1);
                at = fresh ? 0 : lastLen;
            }
            if (fresh) chunk = new byte[CHUNK];
            int n = in.read(chunk, at, CHUNK - at);
            synchronized (this) {
                if (n <= 0) {
                    if (end < total) throw new IOException("cut off");
                    eof = true;
                    notifyAll();
                    return;
                }
                if (fresh) chunks.add(chunk);
                end += n;
                if (jumped && lead == null && leads < leadsWanted() && base == first && base >= LEAD && readers > 0 && (spare() >= PLENTY || end - furthest >= AHEAD / 2)) {
                    leads++;
                    startLead(false, base - LEAD);
                }
                notifyAll();
            }
        }
    }

    /** For logging only. */
    @Override public String toString() {
        return "feed " + base + "-" + end;
    }
}
