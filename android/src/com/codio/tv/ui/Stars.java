package com.codio.tv.ui;

import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;

/** Draws a row of five stars, each empty, half or full. */
final class Stars {
    private static final Paint PAINT = new Paint(Paint.ANTI_ALIAS_FLAG);
    private static final Path STAR = new Path();

    static {
        // Five points on a circle of radius 1, with the inner corners at 0.42.
        for (int i = 0; i < 10; i++) {
            double a = -Math.PI / 2 + i * Math.PI / 5, r = i % 2 == 0 ? 1 : 0.42;
            float x = (float) (Math.cos(a) * r), y = (float) (Math.sin(a) * r);
            if (i == 0) STAR.moveTo(x, y);
            else STAR.lineTo(x, y);
        }
        STAR.close();
    }

    private Stars() {
    }

    /** The stars fill `width` side by side, each in its own fifth, centred on y. */
    static void draw(Canvas c, float x, float y, float width, float[] fills) {
        float cell = width / 5, r = cell * 0.44f;
        for (int i = 0; i < 5; i++) {
            c.save();
            c.translate(x + cell * (i + 0.5f), y + r * 0.05f);
            c.scale(r, r);
            PAINT.setColor(Theme.LINE);
            c.drawPath(STAR, PAINT);
            if (fills[i] > 0) {
                c.clipRect(-1, -1, -1 + 2 * fills[i], 1);
                PAINT.setColor(Theme.RED);
                c.drawPath(STAR, PAINT);
            }
            c.restore();
        }
    }
}
