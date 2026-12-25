package com.codio.tv.ui;

import android.graphics.Canvas;
import android.graphics.Paint;
import android.view.KeyEvent;

/**
 * Rating a title on the TV: five big stars over its picture. Left and right move half a star, OK saves. Opened by the
 * Rate button on a title's page, and by itself after a movie or a show's last episode ("How was it?").
 */
final class RateScreen extends Screen {
    private static final float WIDTH = 900;

    private final Store.Meta meta;
    private final String heading;
    private final boolean rated;
    private final Backdrop backdrop;
    private Ratings.View now;
    /** On the button under the stars: Remove rating, or Not now. */
    private boolean below;

    RateScreen(TvView tv, Store.Meta meta, boolean asked) {
        super(tv);
        this.meta = meta;
        double stars = Ratings.stars(meta.id);
        rated = stars > 0;
        heading = asked ? "How was it?" : rated ? "Your rating" : "Rate this";
        now = Ratings.open(stars);
        backdrop = new Backdrop(tv);
    }

    private void centered(Canvas c, String s, Paint p, float y) {
        c.drawText(s, (TvView.W - p.measureText(s)) / 2, y, p);
    }

    @Override
    void draw(Canvas c, float dt) {
        backdrop.show(HomeScreen.backgroundOf(meta), 0);
        backdrop.draw(c, dt, false);
        c.drawColor(Theme.SCRIM);
        centered(c, tv.fit(meta.name, tv.tTitle, 1400), tv.tTitle, 300);
        tv.tHero.setTextSize(64);
        centered(c, heading, tv.tHero, 390);
        Stars.draw(c, (TvView.W - WIDTH) / 2, 540, WIDTH, now.fills);
        tv.tHero.setTextSize(56);
        centered(c, now.label + "  ·  " + now.word, tv.tHero, 720);
        tv.tHero.setTextSize(64);
        centered(c, "◀  ▶  half a star        OK  save", tv.tSmall, 784);
        String label = rated ? "Remove rating" : "Not now";
        // The same width drawButton gives it.
        float w = 76 + tv.tLabel.measureText(label);
        tv.drawButton(c, (TvView.W - w) / 2, 850, label, false, below, false);
    }

    @Override
    boolean key(int k, KeyEvent e) {
        switch (k) {
            case TvView.LEFT:
            case TvView.RIGHT:
                below = false;
                now = Ratings.step(now.stars, k == TvView.LEFT ? -1 : 1);
                return true;
            case TvView.UP:
                below = false;
                return true;
            case TvView.DOWN:
                below = true;
                return true;
            case TvView.OK:
                // A held OK that opened this page must not save at once.
                if (e != null && e.getRepeatCount() > 0) return true;
                // Saved first: the page below reads the rating as it comes back.
                if (!below) tv.toast(Ratings.save(meta, now.stars));
                else if (rated) tv.toast(Ratings.save(meta, 0));
                tv.pop();
                return true;
            default:
                return false;
        }
    }
}
