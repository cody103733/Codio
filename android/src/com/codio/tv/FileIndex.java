package com.codio.tv;

/**
 * Finds the index of a video file (where to jump to for a given minute) and shortens an MKV's: files with dozens of
 * subtitle tracks list every subtitle line in it, and VLC takes the list in a few bytes at a time, 3.5 seconds for a
 * 900 KB one on a Hisense TV. Jumping only needs the video's own entries.
 */
final class FileIndex {
    private static final int CUES = 0x1C53BB6B, TRACKS = 0x1654AE6B, CLUSTER = 0x1F43B675;

    private FileIndex() {
    }

    /** Where the last part of the file with its index starts; -1 when that is in the head already, unknown or too big. */
    static long at(byte[] b, long total, int max) {
        long at = -1;
        try {
            at = b.length > 4 && int32(b, 0) == 0x1A45DFA3 ? mkv(b, total, max) : mp4(b, total);
        } catch (RuntimeException ignored) {
            // Not a file this reads.
        }
        return at >= b.length && at < total && total - at <= max ? at : -1;
    }

    /** MKV: the first of the things its SeekHead points to in the last megabytes (Cues, Tags, Attachments, Chapters). */
    private static long mkv(byte[] b, long total, int max) {
        int[] p = {0};
        id(b, p);
        int header = len(b, p);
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
                        int n = len(b, p);
                        if (k == 0x53AC) {
                            long pos = 0;
                            for (int i = 0; i < n; i++) pos = pos << 8 | b[p[0] + i] & 0xFF;
                            pos += segment;
                            if (pos >= b.length && total - pos <= max && (best < 0 || pos < best)) best = pos;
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

    /** The size at p of something that has to fit in b (a damaged file must not send a loop backwards). */
    private static int len(byte[] b, int[] p) {
        long v = size(b, p);
        if (v > b.length) throw new IllegalArgumentException("too long");
        return (int) v;
    }

    /**
     * Keeps only the video's entries of the Cues in an MKV's last part (from what at() found on), in place: what is
     * left over becomes one Void element, so every other byte of the file stays where it is. Returns what it did, or
     * null when nothing was changed.
     */
    static String shorten(byte[] head, byte[] end) {
        try {
            long video = videoTrack(head);
            if (video < 0) return null;
            int[] p = {0};
            while (p[0] < end.length - 12) {
                int id = id(end, p);
                long size = size(end, p);
                if (size < 0 || p[0] + size > end.length) return null;
                if (id == CUES) return shorten(end, p[0], (int) (p[0] + size), video);
                p[0] += (int) size;
            }
        } catch (RuntimeException ignored) {
            // Not laid out as expected: it stays as it is.
        }
        return null;
    }

    private static String shorten(byte[] b, int from, int to, long video) {
        java.util.ArrayList<int[]> keep = new java.util.ArrayList<>();
        int all = 0, bytes = 0;
        int[] p = {from};
        while (p[0] < to) {
            int start = p[0], id = id(b, p);
            long size = size(b, p);
            if (size < 0 || p[0] + size > to) return null;
            int stop = (int) (p[0] + size);
            if (id == 0xBB) {
                all++;
                if (pointsTo(b, p[0], stop, video)) {
                    keep.add(new int[]{start, stop - start});
                    bytes += stop - start;
                }
            }
            p[0] = stop;
        }
        int left = to - from - bytes;
        if (keep.isEmpty() || keep.size() == all || left < 9) return null;
        int at = from;
        for (int[] k : keep) {
            System.arraycopy(b, k[0], b, at, k[1]);
            at += k[1];
        }
        // Void, with its size in the 8-byte form.
        b[at] = (byte) 0xEC;
        b[at + 1] = 1;
        for (int i = 0; i < 7; i++) b[at + 2 + i] = (byte) ((long) (left - 9) >> 8 * (6 - i));
        return keep.size() + " of " + all + " entries";
    }

    /** A CuePoint (its contents from..to) with a place in this track. */
    private static boolean pointsTo(byte[] b, int from, int to, long track) {
        int[] p = {from};
        while (p[0] < to) {
            int id = id(b, p);
            int stop = len(b, p) + p[0];
            if (id == 0xB7) while (p[0] < stop) {
                int k = id(b, p);
                int n = len(b, p);
                if (k == 0xF7 && number(b, p[0], n) == track) return true;
                p[0] += n;
            }
            p[0] = stop;
        }
        return false;
    }

    /** The number of the first video track, or -1. */
    private static long videoTrack(byte[] b) {
        int[] p = {0};
        if (b.length < 64 || id(b, p) != 0x1A45DFA3) return -1;
        int header = len(b, p);
        p[0] += header;
        if (id(b, p) != 0x18538067) return -1;
        size(b, p);
        while (p[0] < b.length - 12) {
            int id = id(b, p);
            long size = size(b, p);
            if (id == CLUSTER) return -1;
            if (id != TRACKS) {
                p[0] = (int) Math.min(b.length, p[0] + size);
                continue;
            }
            int end = (int) Math.min(b.length, p[0] + size);
            while (p[0] < end) {
                int entry = id(b, p);
                int stop = len(b, p) + p[0];
                if (entry == 0xAE) {
                    long number = -1, type = -1;
                    while (p[0] < stop) {
                        int k = id(b, p);
                        int n = len(b, p);
                        if (k == 0xD7) number = number(b, p[0], n);
                        if (k == 0x83) type = number(b, p[0], n);
                        p[0] += n;
                    }
                    if (type == 1) return number;
                }
                p[0] = stop;
            }
            return -1;
        }
        return -1;
    }

    private static long number(byte[] b, int at, int n) {
        long v = 0;
        for (int i = 0; i < n; i++) v = v << 8 | b[at + i] & 0xFF;
        return v;
    }
}
