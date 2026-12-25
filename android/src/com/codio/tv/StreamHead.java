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
 * the kept part ends. One file at a time, in memory.
 */
final class StreamHead {
    private static final int HEAD = 4 * 1024 * 1024, TAIL_MAX = 16 * 1024 * 1024;
    /** The player has read this much of a kept part: it stays, so the rest is asked for ahead of time. */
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
        volatile Part head, tail;

        Entry(String target) {
            this.target = target;
        }
    }

    private static volatile Entry entry;

    private StreamHead() {
    }

    /** This file is here, or being fetched (or couldn't be: it isn't tried again until another one was). */
    static boolean knows(String target) {
        Entry e = entry;
        return e != null && e.target.equals(target);
    }

    /** Fetches the parts. Blocks. Returns the HTTP code of the first answer. */
    static int fetch(String target) throws IOException {
        Entry e = new Entry(target);
        entry = e;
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
            e.head = new Part(0, read(c.getInputStream(), (int) Math.min(HEAD, e.total), e));
        } finally {
            c.disconnect();
        }
        long at = indexAt(e.head.data, e.total);
        if (at > 0 && entry == e) {
            c = LocalServer.openUpstream(target, "bytes=" + at + "-" + (e.total - 1));
            try {
                if (c.getResponseCode() == 206) e.tail = new Part(at, read(c.getInputStream(), (int) (e.total - at), e));
            } finally {
                c.disconnect();
            }
        }
        Log.i("CodioTiming", "start of the file kept: " + e.head.data.length / 1024 + " KB"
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
        long from = 0, last = e.total - 1;
        if (range != null) {
            Matcher m = RANGE.matcher(range.trim());
            if (!m.matches()) return false;
            from = Long.parseLong(m.group(1));
            if (!m.group(2).isEmpty()) last = Math.min(last, Long.parseLong(m.group(2)));
        }
        Part head = e.head, tail = e.tail;
        Part p = head != null && head.has(from) ? head : tail != null && tail.has(from) ? tail : null;
        if (p == null || last < from) return false;
        StringBuilder sb = new StringBuilder(range != null ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n");
        if (range != null) sb.append("Content-Range: bytes ").append(from).append('-').append(last).append('/').append(e.total).append("\r\n");
        if (e.type != null) sb.append("Content-Type: ").append(e.type).append("\r\n");
        sb.append("Content-Length: ").append(last - from + 1).append("\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n");
        out.write(sb.toString().getBytes("ISO-8859-1"));

        client.setSoTimeout(0);
        Log.i("CodioTiming", "GET " + range + " from the kept " + (p == head ? "start" : "end"));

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
                Matcher m = CONTENT_RANGE.matcher(String.valueOf(c.getHeaderField("Content-Range")));
                if (c.getResponseCode() != 206 || !m.matches() || Long.parseLong(m.group(1)) != next || Long.parseLong(m.group(3)) != e.total) {
                    if (entry == e) entry = null; // not the same file any more
                    throw new IOException("the rest of the file isn't there");
                }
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

    // ---------------------------------------------------------------- where the index is

    /** Where the last part of the file with its index starts; -1 when that is in the head already, unknown or too big. */
    static long indexAt(byte[] b, long total) {
        long at = -1;
        try {
            at = b.length > 4 && int32(b, 0) == 0x1A45DFA3 ? mkv(b, total) : mp4(b, total);
        } catch (RuntimeException ignored) {
            // Not a file this reads.
        }
        return at >= b.length && at < total && total - at <= TAIL_MAX ? at : -1;
    }

    /** MKV: the first of the things its SeekHead points to in the last megabytes (Cues, Tags, Attachments, Chapters). */
    private static long mkv(byte[] b, long total) {
        int[] p = {0};
        id(b, p);
        int header = (int) size(b, p);
        p[0] += header;
        if (id(b, p) != 0x18538067) return -1;
        size(b, p);
        final int segment = p[0];
        while (p[0] < b.length - 12) {
            int id = id(b, p);
            long size = size(b, p);
            if (id == 0x1F43B675) return -1; // the first Cluster: no SeekHead
            if (id != 0x114D9B74) {
                p[0] = (int) Math.min(b.length, p[0] + size);
                continue;
            }
            long best = -1;
            int end = (int) Math.min(b.length, p[0] + size);
            while (p[0] < end) {
                int entryId = id(b, p);
                long entrySize = size(b, p);
                int entryEnd = (int) Math.min(end, p[0] + entrySize);
                if (entryId == 0x4DBB) {
                    while (p[0] < entryEnd) {
                        int k = id(b, p);
                        int n = (int) size(b, p);
                        if (k == 0x53AC) {
                            long pos = 0;
                            for (int i = 0; i < n; i++) pos = pos << 8 | b[p[0] + i] & 0xFF;
                            pos += segment;
                            if (pos >= b.length && total - pos <= TAIL_MAX && (best < 0 || pos < best)) best = pos;
                        }
                        p[0] += n;
                    }
                }
                p[0] = entryEnd;
            }
            return best;
        }
        return -1;
    }

    /** MP4: what comes after the video data (the moov box), when it isn't in front of it. */
    private static long mp4(byte[] b, long total) {
        long at = 0;
        while (at + 16 <= b.length) {
            int i = (int) at;
            long size = int32(b, i) & 0xFFFFFFFFL;
            int type = int32(b, i + 4);
            if (size == 1) size = (long) int32(b, i + 8) << 32 | int32(b, i + 12) & 0xFFFFFFFFL;
            if (size < 8 || type == 0x6D6F6F76) return -1; // moov is in front
            if (type == 0x6D646174) return at + size;
            at += size;
        }
        return -1;
    }

    private static int int32(byte[] b, int i) {
        return (b[i] & 0xFF) << 24 | (b[i + 1] & 0xFF) << 16 | (b[i + 2] & 0xFF) << 8 | b[i + 3] & 0xFF;
    }

    /** An EBML element id at p, marker bits included. */
    private static int id(byte[] b, int[] p) {
        int n = Integer.numberOfLeadingZeros(b[p[0]] & 0xFF) - 23, v = 0;
        for (int i = 0; i < n; i++) v = v << 8 | b[p[0]++] & 0xFF;
        return v;
    }

    /** An EBML size at p. */
    private static long size(byte[] b, int[] p) {
        int first = b[p[0]++] & 0xFF, n = Integer.numberOfLeadingZeros(first) - 24;
        long v = first & (0x7F >> n);
        for (int i = 0; i < n; i++) v = v << 8 | b[p[0]++] & 0xFF;
        return v;
    }
}
