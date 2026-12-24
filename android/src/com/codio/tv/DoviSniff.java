package com.codio.tv;

import android.os.SystemClock;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Reads the start of a video file and finds its Dolby Vision configuration record (MKV BlockAddIDExtraData or an MP4
 * dvcC/dvvC/dvwC box). A file whose record says "no backward-compatible base layer" (Profile 5, most streaming-service
 * 4K rips) only looks right on a Dolby Vision decoder: VLC shows it green and purple. Those are what this finds.
 */
final class DoviSniff {
    private static final String TAG = "CodioDV";
    private static final int READ_BYTES = 3 * 1024 * 1024;
    private static final int TIME_LIMIT_MS = 4000;

    private DoviSniff() {
    }

    /** What the file says, or null when it carries no Dolby Vision record in its first megabytes (or couldn't be read). */
    static final class Config {
        int profile, level, compat;
        boolean baseLayer;

        /** No HDR10/SDR/HLG picture underneath: only a Dolby Vision decoder shows the right colours. */
        boolean dvOnly() {
            return baseLayer && compat == 0;
        }

        @Override public String toString() {
            return "Dolby Vision profile " + profile + " level " + level + " compat " + compat + (dvOnly() ? " (no HDR10 base)" : "");
        }
    }

    /** Blocks for up to a few seconds. Never throws. */
    static Config read(String url) {
        long t0 = SystemClock.uptimeMillis();
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(TIME_LIMIT_MS);
            c.setReadTimeout(TIME_LIMIT_MS);
            c.setRequestProperty("Range", "bytes=0-" + (READ_BYTES - 1));
            int code = c.getResponseCode();
            if (code != 200 && code != 206) {
                Log.e(TAG, "sniff: HTTP " + code);
                return null;
            }
            byte[] buf = new byte[READ_BYTES];
            int n = 0;
            InputStream in = c.getInputStream();
            while (n < buf.length && SystemClock.uptimeMillis() - t0 < TIME_LIMIT_MS) {
                int r = in.read(buf, n, Math.min(64 * 1024, buf.length - n));
                if (r < 0) break;
                n += r;
                // The track headers come first: stop as soon as the record is there.
                Config found = find(buf, n);
                if (found != null) {
                    Log.e(TAG, "sniff " + (SystemClock.uptimeMillis() - t0) + " ms: " + found);
                    return found;
                }
            }
            Log.e(TAG, "sniff " + (SystemClock.uptimeMillis() - t0) + " ms: no Dolby Vision record in " + n + " bytes");
            return null;
        } catch (Throwable t) {
            Log.e(TAG, "sniff failed after " + (SystemClock.uptimeMillis() - t0) + " ms: " + t);
            return null;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    static Config find(byte[] b, int n) {
        for (int i = 0; i + 8 < n; i++) {
            // MP4 box: size(4) 'dvcC'|'dvvC'|'dvwC' record
            if (b[i] == 'd' && b[i + 1] == 'v' && (b[i + 2] == 'c' || b[i + 2] == 'v' || b[i + 2] == 'w') && b[i + 3] == 'C') {
                Config c = record(b, i + 4, n);
                if (c != null) return c;
            }
            // MKV BlockAddIDExtraData (ID 0x41ED) with a one-byte size of 20-40 bytes.
            if ((b[i] & 0xFF) == 0x41 && (b[i + 1] & 0xFF) == 0xED) {
                int size = b[i + 2] & 0xFF;
                if ((size & 0x80) != 0 && (size & 0x7F) >= 20 && (size & 0x7F) <= 40) {
                    Config c = record(b, i + 3, n);
                    if (c != null) return c;
                }
            }
        }
        return null;
    }

    /** DOVIDecoderConfigurationRecord: version major/minor, profile(7) level(6) rpu el bl, compat id(4). */
    private static Config record(byte[] b, int at, int n) {
        if (at + 5 > n) return null;
        int major = b[at] & 0xFF, b2 = b[at + 2] & 0xFF, b3 = b[at + 3] & 0xFF, b4 = b[at + 4] & 0xFF;
        if (major != 1 && major != 2) return null;
        Config c = new Config();
        c.profile = b2 >> 1;
        c.level = ((b2 & 1) << 5) | (b3 >> 3);
        boolean rpu = (b3 & 4) != 0;
        c.baseLayer = (b3 & 1) != 0;
        c.compat = b4 >> 4;
        if (c.profile < 4 || c.profile > 10 || c.level < 1 || c.level > 13 || !rpu) return null;
        return c;
    }
}
