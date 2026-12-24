package com.codio.tv.ui;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Comparator;

/**
 * Picture files kept on disk by address, whatever the server says about caching. Covers and posters never change at
 * the same address, yet many servers (Cover Art Archive's redirects, some addons) mark them uncacheable, so without
 * this the same cover was downloaded again on every visit. Kept under a size cap, least recently used first out.
 */
public final class Pictures {
    private Pictures() {}

    private static File dir;
    private static final long MAX_BYTES = 80L * 1024 * 1024, KEEP_BYTES = 60L * 1024 * 1024;
    private static final long MAX_AGE_MS = 90L * 24 * 3600 * 1000;
    /** A file's date is moved forward on use at most this often (fewer disk writes). */
    private static final long TOUCH_MS = 24L * 3600 * 1000;

    public static synchronized void init(File cacheDir) {
        if (dir != null) return;
        dir = new File(cacheDir, "pictures");
        dir.mkdirs();
        Net.IO.execute(new Runnable() {
            @Override
            public void run() {
                prune();
            }
        });
    }

    /** The picture's bytes: from disk when kept, otherwise downloaded and kept. Background threads only. */
    static byte[] get(String url) throws IOException {
        File d = dir;
        if (d == null || !url.startsWith("http")) return Net.getBytes(url);
        File f = new File(d, name(url));
        long now = System.currentTimeMillis();
        if (f.isFile() && f.length() > 0) {
            try {
                byte[] b = read(f);
                if (now - f.lastModified() > TOUCH_MS) f.setLastModified(now);
                return b;
            } catch (IOException ignored) {
                f.delete();
            }
        }
        byte[] b = Net.getBytes(url, 0, false);
        try {
            File tmp = new File(d, f.getName() + ".part" + Thread.currentThread().getId());
            FileOutputStream out = new FileOutputStream(tmp);
            out.write(b);
            out.close();
            if (!tmp.renameTo(f)) tmp.delete();
        } catch (IOException ignored) {
            // keeping it is a bonus
        }
        return b;
    }

    private static byte[] read(File f) throws IOException {
        byte[] b = new byte[(int) f.length()];
        FileInputStream in = new FileInputStream(f);
        try {
            int off = 0;
            while (off < b.length) {
                int r = in.read(b, off, b.length - off);
                if (r < 0) throw new IOException("short picture file");
                off += r;
            }
        } finally {
            in.close();
        }
        return b;
    }

    private static String name(String url) {
        try {
            byte[] h = MessageDigest.getInstance("SHA-1").digest(url.getBytes("UTF-8"));
            StringBuilder sb = new StringBuilder(40);
            for (byte x : h) sb.append(Character.forDigit((x >> 4) & 15, 16)).append(Character.forDigit(x & 15, 16));
            return sb.toString();
        } catch (Exception e) {
            return Integer.toHexString(url.hashCode()) + "-" + url.length();
        }
    }

    /** At start: drop old files, then the least recently used ones past the cap (TVs have little storage). */
    static void prune() {
        try {
            File[] files = dir.listFiles();
            if (files == null) return;
            long now = System.currentTimeMillis(), total = 0;
            for (File f : files) {
                if (f.getName().contains(".part") || now - f.lastModified() > MAX_AGE_MS) f.delete();
                else total += f.length();
            }
            if (total <= MAX_BYTES) return;
            files = dir.listFiles();
            if (files == null) return;
            final long[] dates = new long[files.length];
            for (int i = 0; i < files.length; i++) dates[i] = files[i].lastModified();
            Integer[] order = new Integer[files.length];
            for (int i = 0; i < order.length; i++) order[i] = i;
            Arrays.sort(order, new Comparator<Integer>() {
                @Override
                public int compare(Integer a, Integer b) {
                    return Long.compare(dates[a], dates[b]);
                }
            });
            for (Integer i : order) {
                if (total <= KEEP_BYTES) break;
                total -= files[i].length();
                files[i].delete();
            }
        } catch (Exception ignored) {
            // the cache is a bonus
        }
    }
}
