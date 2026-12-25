package com.codio.tv.ui;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.RectF;
import android.os.SystemClock;

/** The big picture behind a screen, cross-fading when it changes, with the dark fades that keep text readable. */
final class Backdrop {
    private final TvView tv;
    private String want, shown, previous;
    private float mix = 1;
    private long wantSince;
    private final Paint p = new Paint(Paint.FILTER_BITMAP_FLAG);
    private final RectF full = new RectF(0, 0, TvView.W, TvView.H);
    /** Decoded at 1280x720 and stretched: a quarter of the memory, and soft anyway under the fades. */
    static final int BW = 1280, BH = 720;

    Backdrop(TvView tv) {
        this.tv = tv;
    }

    /** Change picture after the viewer has rested on something for delayMs (avoids decoding every poster passed). */
    void show(String url, long delayMs) {
        if (url == null || url.equals(want)) return;
        want = url;
        wantSince = SystemClock.uptimeMillis() + delayMs;
        if (delayMs > 0) tv.postDelayed(new Runnable() {
            @Override
            public void run() {
                tv.kick();
            }
        }, delayMs + 10);
    }

    private boolean fresh = true;

    private static Bitmap underBar, plain;

    /**
     * The fades over the picture (dark on the left behind the text, along the bottom behind the rows, and at the top
     * behind the menu) as one small picture, stretched: one pass over the screen instead of one for each fade, which is
     * what a TV's graphics chip has least of. bar: the screen has the menu at the top.
     */
    private static Bitmap shade(boolean bar) {
        Bitmap b = bar ? underBar : plain;
        if (b != null) return b;
        int w = 480, h = 270;
        float[] across = new float[w], down = new float[h];
        for (int x = 0; x < w; x++) {
            across[x] = 1 - 0.95f * (1 - ease((x * TvView.W / w - 330) / 1230f));
        }
        for (int y = 0; y < h; y++) {
            float at = y * TvView.H / h;
            float top = bar ? 0.93f * (1 - ease((at - 50) / 250f)) : 0.4f * (1 - ease(at / 220f));
            float bottom = 0.93f * ease((at - 340) / 500f) + 0.07f * ease((at - 840) / 200f);
            down[y] = (1 - top) * (1 - bottom);
        }
        byte[] a = new byte[w * h];
        // A little noise in the rounding, so the dark end doesn't show steps.
        java.util.Random noise = new java.util.Random(7);
        for (int y = 0, i = 0; y < h; y++) {
            for (int x = 0; x < w; x++, i++) a[i] = (byte) (int) Math.min(255, 255 * (1 - across[x] * down[y]) + noise.nextFloat());
        }
        b = Bitmap.createBitmap(w, h, Bitmap.Config.ALPHA_8);
        b.copyPixelsFromBuffer(java.nio.ByteBuffer.wrap(a));
        if (bar) underBar = b;
        else plain = b;
        return b;
    }

    private static float ease(float t) {
        t = Math.max(0, Math.min(1, t));
        return t * t * (3 - 2 * t);
    }

    private final Paint black = new Paint(Paint.FILTER_BITMAP_FLAG);

    void draw(Canvas c, float dt, boolean bar) {
        draw(c, dt, bar, 0);
    }

    /** bar: there's a menu at the top to keep readable. dim (0 to 1): how much darker, for text all over the picture. */
    void draw(Canvas c, float dt, boolean bar, float dim) {
        int full255 = Math.round(255 * (1 - dim));
        if (want != null && !want.equals(shown) && SystemClock.uptimeMillis() >= wantSince) {
            Bitmap next = tv.images.backdrop(want, BW, BH);
            if (next != null || tv.images.isFailed(want)) {
                previous = shown;
                shown = next != null ? want : null;
                // A picture already in memory on the screen's first frame shows at once (no fade up from black).
                mix = fresh && next != null ? 1 : 0;
                if (next == null) want = null;
            } else if (shown != null && SystemClock.uptimeMillis() >= wantSince + 700) {
                // It takes a while: better no picture than the last title's behind this one's name.
                previous = shown;
                shown = null;
                mix = 0;
            } else if (shown != null) {
                tv.soon(200);
            }
        }
        fresh = false;
        // (Asked again if it was dropped from memory meanwhile.)
        Bitmap cur = shown != null ? tv.images.backdrop(shown, BW, BH) : null;
        Bitmap prev = previous != null && mix < 1 ? tv.images.cached(previous, BW, BH, false) : null;
        if (mix < 1) {
            mix = Math.min(1, mix + dt / 0.35f);
            tv.moving();
        }
        if (prev != null) {
            p.setAlpha(cur != null ? full255 : Math.round(full255 * (1 - mix)));
            c.drawBitmap(prev, null, full, p);
        }
        if (cur != null) {
            p.setAlpha((int) (full255 * mix));
            c.drawBitmap(cur, null, full, p);
        }
        c.drawBitmap(shade(bar), null, full, black);
    }
}
