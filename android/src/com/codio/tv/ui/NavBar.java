package com.codio.tv.ui;

import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;

/**
 * The top bar: the logo, the places to browse as words, then Search and Settings as icons and the round Who's watching
 * avatar on the right.
 */
final class NavBar {
    static final int HOME = 0, MOVIES = 1, SERIES = 2, MUSIC = 3, SEARCH = 4, LIBRARY = 5, ADDONS = 6, SETTINGS = 7, FOR_YOU = 8;
    /** The core's tab ids, by section number (Addons opens from Settings, so it has none). */
    private static final String[] IDS = {"home", "movies", "shows", "music", "search", "library", null, "settings", "forYou"};
    /** Focus index of the profile avatar (right of the last section). */
    static final int PROFILE = IDS.length;
    /** Labels by section number, and the sections left to right: words first, then from firstIcon on the icons. */
    private static String[] labels;
    private static int[] order;
    private static int firstIcon;
    static final float Y = 44, HEIGHT = 120, AVATAR_R = 30;

    private final TvView tv;
    final int current;
    int focus;
    private final Path path = new Path();
    private final RectF box = new RectF();

    NavBar(TvView tv, int current) {
        this.tv = tv;
        if (order == null) tabs();
        // Addons opens from Settings, so Settings stays lit there.
        this.current = current == ADDONS ? SETTINGS : current;
        this.focus = this.current;
    }

    /** The tabs as the shared core lists them (see Menus); an id this app has no page for is left out. */
    private static void tabs() {
        labels = new String[IDS.length];
        java.util.List<Integer> words = new java.util.ArrayList<>(), icons = new java.util.ArrayList<>();
        for (Menus.Item it : Menus.list("tabs")) {
            int i = java.util.Arrays.asList(IDS).indexOf(it.id);
            if (i < 0) continue;
            labels[i] = it.label;
            (it.icon ? icons : words).add(i);
        }
        firstIcon = words.size();
        words.addAll(icons);
        order = new int[words.size()];
        for (int n = 0; n < order.length; n++) order[n] = words.get(n);
    }

    /** Draws the bar; scrolled = the page has moved under it, so it gets a solid band to stay readable. */
    void draw(Canvas c, boolean focused, boolean scrolled) {
        if (scrolled) {
            tv.fill.setColor(Theme.BG);
            c.drawRect(0, 0, TvView.W, HEIGHT, tv.fill);
            c.drawRect(0, HEIGHT, TvView.W, HEIGHT + 60, tv.topShade);
        }
        draw(c, focused);
    }

    void draw(Canvas c, boolean focused) {
        tv.drawLogo(c, TvView.MARGIN, Y + 2);
        float x = TvView.MARGIN + TvView.LOGO_W + 60;
        for (int n = 0; n < firstIcon; n++) {
            int i = order[n];
            String s = labels[i];
            float w = tv.chipWidth(s);
            if (focused && i == focus) {
                tv.drawChip(c, x, Y, s, true, false);
            } else {
                // Like the iPhone's tab bar: the current page in red, the rest grey.
                tv.tNav.setColor(i == current ? Theme.RED : PhoneKit.GRAY);
                c.drawText(s, x + 26, Y + 37, tv.tNav);
                tv.tNav.setColor(Theme.TEXT_DIM);
            }
            x += w + 8;
        }
        float cx = TvView.W - TvView.MARGIN - AVATAR_R, cy = Y + 28;
        for (int n = firstIcon; n < order.length; n++) {
            drawIcon(c, order[n], cx - 88 - 72 * (order.length - 1 - n), cy, focused && order[n] == focus);
        }
        boolean f = focused && focus == PROFILE;
        float r = f ? AVATAR_R + 4 : AVATAR_R;
        if (f) {
            tv.fill.setColor(Color.WHITE);
            c.drawCircle(cx, cy, r + 5, tv.fill);
        }
        Profiles.drawAvatar(c, tv.fill, tv.tLabel, cx, cy, r, Profiles.current(tv.store, tv.host.prefs()));
    }

    /** Search (a magnifier) or Settings (two sliders), centred on cx, cy. */
    private void drawIcon(Canvas c, int item, float cx, float cy, boolean f) {
        if (f) {
            tv.fill.setColor(Color.WHITE);
            box.set(cx - 32, cy - 28, cx + 32, cy + 28);
            c.drawRoundRect(box, 28, 28, tv.fill);
        }
        Paint p = tv.stroke;
        p.setColor(f ? Color.BLACK : item == current ? Theme.RED : PhoneKit.GRAY);
        p.setStrokeWidth(3.4f);
        p.setStrokeCap(Paint.Cap.ROUND);
        if (item == SEARCH) {
            c.drawCircle(cx - 2.5f, cy - 2.5f, 9.5f, p);
            c.drawLine(cx + 4.5f, cy + 4.5f, cx + 12, cy + 12, p);
        } else {
            path.reset();
            path.moveTo(cx - 13, cy - 7);
            path.lineTo(cx - 1, cy - 7);
            path.moveTo(cx + 9, cy - 7);
            path.lineTo(cx + 13, cy - 7);
            path.moveTo(cx - 13, cy + 7);
            path.lineTo(cx - 9, cy + 7);
            path.moveTo(cx + 1, cy + 7);
            path.lineTo(cx + 13, cy + 7);
            c.drawPath(path, p);
            c.drawCircle(cx + 4, cy - 7, 4.6f, p);
            c.drawCircle(cx - 4, cy + 7, 4.6f, p);
        }
        p.setStrokeCap(Paint.Cap.BUTT);
        if (f) {
            // What the icon is, for whoever hasn't met it yet.
            float w = tv.tSmall.measureText(labels[item]);
            c.drawText(labels[item], cx - w / 2, cy + 56, tv.tSmall);
        }
    }

    /** LEFT/RIGHT/OK while the bar has focus. */
    boolean key(int k) {
        int at = position(focus);
        if (k == TvView.LEFT && at > 0) {
            focus = order[at - 1];
            return true;
        }
        if (k == TvView.RIGHT && focus != PROFILE) {
            focus = at + 1 < order.length ? order[at + 1] : PROFILE;
            return true;
        }
        if (k == TvView.OK) {
            if (focus == PROFILE) tv.push(new ProfilesScreen(tv));
            else if (focus != current) tv.navigate(focus);
            return true;
        }
        return k == TvView.LEFT || k == TvView.RIGHT;
    }

    /** Where a section (or the avatar) sits, left to right. */
    private static int position(int item) {
        if (item == PROFILE) return order.length;
        for (int i = 0; i < order.length; i++) if (order[i] == item) return i;
        return 0;
    }
}
