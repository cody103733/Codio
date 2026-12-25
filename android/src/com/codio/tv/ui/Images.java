package com.codio.tv.ui;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.BitmapShader;
import android.graphics.Canvas;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Shader;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import com.codio.tv.Log;
import android.util.LruCache;

import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;

/**
 * Downloads and decodes pictures off the UI thread, already cut to the exact size they are drawn at (so drawing is a
 * plain 1:1 copy), with rounded corners baked in. The newest request goes first, so what's on screen wins over
 * what the viewer has already scrolled past.
 */
public final class Images {
    private static final String TAG = "CodioImages";

    public interface Listener {
        void imageReady();
    }

    private final LruCache<String, Bitmap> cache;
    /** Pictures that didn't load, and when to try them again (never for one the server doesn't have). */
    private final Map<String, Long> failed = new HashMap<>();
    private static final long RETRY_MS = 60000;
    private final Map<String, Job> pending = new HashMap<>();
    private final ArrayDeque<Job> queue = new ArrayDeque<>();
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Listener listener;
    private int busy = 0;
    /** Mostly waiting for servers; decoding is what a TV with little memory has less room for. */
    private static final int WORKERS = Runtime.getRuntime().availableProcessors() >= 4 ? 5 : 3;
    private static final int MAX_QUEUE = 60;

    private static final class Job {
        String key, url;
        final long asked = SystemClock.uptimeMillis();
        int w, h;
        float radius;
        boolean opaque;
        /** Full colour even without see-through parts: in 16 bits a big dark picture shows steps. */
        boolean rich;
        /** "cover" crop, or "fit" inside w x h keeping the aspect (logos). */
        boolean fit;
    }

    /** Under about 2.5 GB of memory (the Fire TV has 1.7 GB): smaller picture cache, trimmed while a video plays. */
    public static boolean lowRam;

    public Images(Listener listener, android.content.Context ctx) {
        this.listener = listener;
        long max = Runtime.getRuntime().maxMemory();
        try {
            android.app.ActivityManager am = (android.app.ActivityManager) ctx.getSystemService(android.content.Context.ACTIVITY_SERVICE);
            android.app.ActivityManager.MemoryInfo mi = new android.app.ActivityManager.MemoryInfo();
            am.getMemoryInfo(mi);
            lowRam = am.isLowRamDevice() || mi.totalMem < 2500L * 1024 * 1024;
        } catch (Exception ignored) {
        }
        int bytes = (int) Math.min((lowRam ? 40L : 96L) * 1024 * 1024, max / 4);
        Log.i(TAG, "image cache " + (bytes >> 20) + " MB (heap " + (max >> 20) + " MB)");
        cache = new LruCache<String, Bitmap>(bytes) {
            @Override
            protected int sizeOf(String key, Bitmap value) {
                return value.getByteCount();
            }
        };
    }

    private static String key(String url, int w, int h, boolean fit) {
        return w + "x" + h + (fit ? "f" : "") + "|" + url;
    }

    /** Poster/thumbnail cut to w x h with rounded corners, or null while it loads. */
    public Bitmap get(String url, int w, int h, float radius) {
        return request(url, w, h, radius, radius <= 0, false);
    }

    /** Full-screen backdrop (opaque, no corners). */
    public Bitmap backdrop(String url, int w, int h) {
        return request(url, w, h, 0, true, false, !lowRam);
    }

    /** Title logo, fitted inside w x h with transparency kept. */
    public Bitmap logo(String url, int w, int h) {
        return request(url, w, h, 0, false, true);
    }

    public boolean isFailed(String url) {
        return url != null && failed.containsKey(url);
    }

    /** Pictures that have just come in: they fade in instead of popping up. Identity counts, not what's in them. */
    private final Map<Bitmap, Long> fresh = new java.util.IdentityHashMap<>();
    private static final float FADE_MS = 180;

    /** How far a picture has faded in, 0 to 1 (1 = there for a while already). */
    public float arrived(Bitmap b) {
        if (fresh.isEmpty()) return 1;
        Long at = fresh.get(b);
        if (at == null) return 1;
        float f = (SystemClock.uptimeMillis() - at) / FADE_MS;
        if (f < 1) return Math.max(0.05f, f);
        fresh.remove(b);
        return 1;
    }

    /** Asked for a while ago and still not here (or it failed): time to show something else in its place. */
    public boolean late(String url, int w, int h, boolean fit) {
        if (url == null || isFailed(url)) return true;
        Job j = pending.get(key(url.startsWith("//") ? "https:" + url : url, w, h, fit));
        return j != null && SystemClock.uptimeMillis() - j.asked > 700;
    }

    /** Peek without loading. */
    public Bitmap cached(String url, int w, int h, boolean fit) {
        return url == null ? null : cache.get(key(url, w, h, fit));
    }

    private Bitmap request(String url, int w, int h, float radius, boolean opaque, boolean fit) {
        return request(url, w, h, radius, opaque, fit, false);
    }

    private Bitmap request(String url, int w, int h, float radius, boolean opaque, boolean fit, boolean rich) {
        if (url == null || w <= 0 || h <= 0) return null;
        if (url.startsWith("//")) url = "https:" + url;
        String k = key(url, w, h, fit);
        Bitmap b = cache.get(k);
        if (b != null) return b;
        Long retry = failed.get(url);
        if (retry != null && SystemClock.uptimeMillis() < retry) return null;
        Job j = pending.get(k);
        if (j != null) {
            // Asked again: it's still wanted, move it to the front.
            if (queue.remove(j)) queue.addLast(j);
            return null;
        }
        j = new Job();
        j.key = k;
        j.url = url;
        j.w = w;
        j.h = h;
        j.radius = radius;
        j.opaque = opaque;
        j.fit = fit;
        j.rich = rich;
        pending.put(k, j);
        queue.addLast(j);
        // Forget the oldest requests: the viewer has moved on from them.
        while (queue.size() > MAX_QUEUE) pending.remove(queue.pollFirst().key);
        pump();
        return null;
    }

    private void pump() {
        while (busy < (lowRam ? 3 : WORKERS) && !queue.isEmpty()) {
            final Job j = queue.pollLast();
            busy++;
            POOL.execute(new Runnable() {
                @Override
                public void run() {
                    Bitmap b = null;
                    boolean missing = false;
                    try {
                        b = load(j);
                    } catch (Throwable t) {
                        missing = t instanceof Net.Missing;
                        Log.w(TAG, "image failed: " + t);
                    }
                    final Bitmap result = b;
                    final long retryAt = missing ? Long.MAX_VALUE : SystemClock.uptimeMillis() + RETRY_MS;
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            busy--;
                            pending.remove(j.key);
                            if (result != null) {
                                failed.remove(j.url);
                                cache.put(j.key, result);
                                if (fresh.size() > 100) fresh.clear();
                                fresh.put(result, SystemClock.uptimeMillis());
                                listener.imageReady();
                            } else {
                                failed.put(j.url, retryAt);
                            }
                            pump();
                        }
                    });
                }
            });
        }
    }

    private static final java.util.concurrent.ExecutorService POOL =
            java.util.concurrent.Executors.newFixedThreadPool(WORKERS, Net.named("codio-img", Thread.MIN_PRIORITY + 1));

    private static Bitmap load(Job j) throws Exception {
        byte[] data = Pictures.get(j.url);
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(data, 0, data.length, o);
        if (o.outWidth <= 0 || o.outHeight <= 0) return null;
        int sw = o.outWidth, sh = o.outHeight;
        // Scale factor so the decoded picture still covers (or fits) the target.
        float need = j.fit ? Math.min((float) j.w / sw, (float) j.h / sh) : Math.max((float) j.w / sw, (float) j.h / sh);
        int sample = 1;
        // Largest power-of-two shrink that still leaves at least the size it's drawn at.
        while (need < 1 && sw / (sample * 2) >= sw * need && sh / (sample * 2) >= sh * need) sample *= 2;
        o = new BitmapFactory.Options();
        o.inSampleSize = sample;
        o.inPreferredConfig = j.opaque && !j.rich ? Bitmap.Config.RGB_565 : Bitmap.Config.ARGB_8888;
        o.inDither = false;
        Bitmap src = BitmapFactory.decodeByteArray(data, 0, data.length, o);
        if (src == null) return null;
        int w = j.w, h = j.h;
        if (j.fit) {
            float s = Math.min((float) j.w / src.getWidth(), (float) j.h / src.getHeight());
            w = Math.max(1, Math.round(src.getWidth() * s));
            h = Math.max(1, Math.round(src.getHeight() * s));
        }
        Bitmap out = Bitmap.createBitmap(w, h, j.opaque && !j.rich ? Bitmap.Config.RGB_565 : Bitmap.Config.ARGB_8888);
        // Nothing shows through it, so the graphics chip need not mix it with what is behind.
        if (j.opaque) out.setHasAlpha(false);
        Canvas c = new Canvas(out);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
        Matrix m = new Matrix();
        float s = j.fit ? (float) w / src.getWidth() : Math.max((float) w / src.getWidth(), (float) h / src.getHeight());
        m.setScale(s, s);
        m.postTranslate((w - src.getWidth() * s) / 2f, (h - src.getHeight() * s) / 2f);
        if (j.radius > 0) {
            BitmapShader shader = new BitmapShader(src, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP);
            shader.setLocalMatrix(m);
            p.setShader(shader);
            c.drawRoundRect(new RectF(0, 0, w, h), j.radius, j.radius, p);
        } else {
            c.drawBitmap(src, m, p);
        }
        src.recycle();
        out.prepareToDraw();
        return out;
    }

    /** Drop queued work (e.g. when leaving a screen). */
    public void clearQueue() {
        for (Iterator<Job> it = queue.iterator(); it.hasNext(); ) pending.remove(it.next().key);
        queue.clear();
    }

    public void trim() {
        cache.trimToSize(cache.maxSize() / 3);
    }
}
