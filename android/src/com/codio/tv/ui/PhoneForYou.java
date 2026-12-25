package com.codio.tv.ui;

import android.graphics.Color;
import android.graphics.Outline;
import android.graphics.drawable.GradientDrawable;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewOutlineProvider;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.List;

/**
 * For You on phones (the "For You" pill on Home, like the iPhone's ForYouView): a featured pick,
 * then the rows. DESIGN.md "For You".
 */
final class PhoneForYou extends PhoneUi.Page {
    private LinearLayout list;
    private LinearLayout content;
    private List<ForYou.PickRow> rows;

    PhoneForYou(PhoneUi ui) {
        super(ui);
    }

    @Override
    View build() {
        LinearLayout col = new LinearLayout(ctx());
        col.setOrientation(LinearLayout.VERTICAL);
        col.setBackgroundColor(Color.BLACK);
        col.addView(ui.largeTitle(Menus.label("homePills", "forYou"), true));
        ScrollView scroll = new ScrollView(ctx());
        list = new LinearLayout(ctx());
        list.setOrientation(LinearLayout.VERTICAL);
        list.setPadding(0, 0, 0, dp(30));
        scroll.addView(list);
        col.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        content = new LinearLayout(ctx());
        content.setOrientation(LinearLayout.VERTICAL);
        list.addView(content);

        rows = ForYou.cached(ui.host.prefs());
        if (rows.isEmpty()) message(ForYou.LOADING, true);
        else show();
        refresh(false);
        return col;
    }

    @Override
    void onShow() {
        // Back from a title that was watched or rated.
        if (content != null) refresh(false);
    }

    private void refresh(boolean fresh) {
        if (!fresh && !ForYou.needsBuild(ui.host.prefs(), ui.store)) return;
        ForYou.build(ui.host.prefs(), ui.store, fresh, (got, words) -> {
            if (!got.isEmpty()) {
                rows = got;
                show();
            } else if (rows.isEmpty()) {
                message(words, false);
            }
        });
    }

    private void message(String text, boolean loading) {
        content.removeAllViews();
        LinearLayout box = new LinearLayout(ctx());
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);
        box.setPadding(dp(24), dp(60), dp(24), dp(24));
        if (loading) {
            ProgressBar p = new ProgressBar(ctx());
            p.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(Theme.RED));
            box.addView(p, new LinearLayout.LayoutParams(dp(40), dp(40)));
        }
        TextView t = PhoneKit.text(ctx(), text, 15, Theme.TEXT_DIM, PhoneKit.REGULAR);
        t.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams tl = new LinearLayout.LayoutParams(-1, -2);
        tl.topMargin = dp(16);
        box.addView(t, tl);
        if (!loading) {
            TextView b = PhoneKit.button(ctx(), "Try again", true);
            b.setOnClickListener(v -> {
                message(ForYou.LOADING, true);
                refresh(true);
            });
            LinearLayout.LayoutParams bl = new LinearLayout.LayoutParams(-2, -2);
            bl.topMargin = dp(20);
            box.addView(b, bl);
        }
        content.addView(box);
    }

    private void show() {
        content.removeAllViews();
        if (rows.isEmpty() || rows.get(0).items.isEmpty()) return;
        content.addView(featured(rows.get(0).items.get(0)));
        for (ForYou.PickRow r : rows) content.addView(row(ui, r));
        TextView again = PhoneKit.link(ctx(), "New picks", Theme.RED);
        again.setGravity(Gravity.CENTER);
        again.setPadding(dp(16), dp(26), dp(16), dp(8));
        again.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                refresh(true);
            }
        });
        content.addView(again, new LinearLayout.LayoutParams(-1, -2));
    }

    /** The day's first pick: its wide picture, Play and More info. */
    private View featured(final Store.Meta m) {
        LinearLayout col = new LinearLayout(ctx());
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(dp(16), dp(6), dp(16), 0);
        FrameLayout pic = new FrameLayout(ctx());
        final float r = dp(10);
        pic.setOutlineProvider(new ViewOutlineProvider() {
            @Override
            public void getOutline(View view, Outline outline) {
                outline.setRoundRect(0, 0, view.getWidth(), view.getHeight(), r);
            }
        });
        pic.setClipToOutline(true);
        pic.setBackground(PhoneKit.round(Theme.CARD, r));
        ImageView img = new ImageView(ctx());
        img.setScaleType(ImageView.ScaleType.CENTER_CROP);
        int w = ctx().getResources().getDisplayMetrics().widthPixels - dp(32);
        PhoneKit.image(img, m.background != null ? m.background : m.poster, w);
        pic.addView(img, new FrameLayout.LayoutParams(-1, -1));
        View shade = new View(ctx());
        shade.setBackground(new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, new int[]{0x00000000, 0x00000000, 0xD9000000}));
        pic.addView(shade, new FrameLayout.LayoutParams(-1, -1));
        TextView name = PhoneKit.text(ctx(), m.name, 22, Color.WHITE, PhoneKit.BOLD);
        name.setMaxLines(2);
        name.setEllipsize(TextUtils.TruncateAt.END);
        FrameLayout.LayoutParams nl = new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM);
        nl.setMargins(dp(14), 0, dp(14), dp(12));
        pic.addView(name, nl);
        pic.setClickable(true);
        pic.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                ui.openDetail(m);
            }
        });
        col.addView(pic, new LinearLayout.LayoutParams(-1, Math.round(w * 9f / 16f)));
        String line = m.metaLine();
        String g = m.genreLine();
        if (!g.isEmpty()) line = line.isEmpty() ? g : line + "  ·  " + g;
        if (!line.isEmpty()) {
            TextView meta = PhoneKit.text(ctx(), line, 13, Theme.TEXT_DIM, PhoneKit.REGULAR);
            meta.setPadding(0, dp(4), 0, 0);
            col.addView(meta);
        }
        TextView d = PhoneKit.text(ctx(), m.description, 14, Theme.TEXT_DIM, PhoneKit.REGULAR);
        d.setMaxLines(3);
        d.setEllipsize(TextUtils.TruncateAt.END);
        d.setPadding(0, dp(8), 0, 0);
        d.setVisibility(m.description != null ? View.VISIBLE : View.GONE);
        col.addView(d);
        if (!m.full) ui.store.loadMeta(m, (full, error) -> {
            d.setText(m.description);
            d.setVisibility(m.description != null ? View.VISIBLE : View.GONE);
        });
        LinearLayout btns = new LinearLayout(ctx());
        TextView play = PhoneKit.button(ctx(), "▶  Play", true);
        play.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if ("movie".equals(m.type)) ui.play(m, null);
                else ui.openDetail(m);
            }
        });
        TextView info = PhoneKit.button(ctx(), "More info", false);
        info.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                ui.openDetail(m);
            }
        });
        btns.addView(play, new LinearLayout.LayoutParams(0, -2, 1));
        LinearLayout.LayoutParams il = new LinearLayout.LayoutParams(0, -2, 1);
        il.leftMargin = dp(10);
        btns.addView(info, il);
        LinearLayout.LayoutParams bl = new LinearLayout.LayoutParams(-1, -2);
        bl.topMargin = dp(14);
        col.addView(btns, bl);
        return col;
    }

    /** A title and a row of posters, also "More like this" on a title's page. */
    static View row(final PhoneUi ui, ForYou.PickRow r) {
        android.content.Context ctx = ui.getContext();
        LinearLayout box = new LinearLayout(ctx);
        box.setOrientation(LinearLayout.VERTICAL);
        TextView t = PhoneKit.text(ctx, r.title, 17, Color.WHITE, PhoneKit.BOLD);
        t.setSingleLine(true);
        t.setEllipsize(TextUtils.TruncateAt.END);
        t.setPadding(PhoneKit.dp(ctx, 16), PhoneKit.dp(ctx, 26), PhoneKit.dp(ctx, 16), PhoneKit.dp(ctx, 8));
        box.addView(t);
        HorizontalScrollView hs = new HorizontalScrollView(ctx);
        hs.setHorizontalScrollBarEnabled(false);
        hs.setClipToPadding(false);
        LinearLayout inner = new LinearLayout(ctx);
        inner.setPadding(PhoneKit.dp(ctx, 16), 0, PhoneKit.dp(ctx, 8), 0);
        hs.addView(inner);
        for (final Store.Meta m : r.items) {
            PhonePoster p = new PhonePoster(ctx, PhoneKit.dp(ctx, 112) * 2);
            p.bind(m, ui.downloads);
            p.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    ui.openDetail(m);
                }
            });
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(PhoneKit.dp(ctx, 112), PhoneKit.dp(ctx, 168));
            lp.rightMargin = PhoneKit.dp(ctx, 8);
            inner.addView(p, lp);
        }
        box.addView(hs, new LinearLayout.LayoutParams(-1, PhoneKit.dp(ctx, 168)));
        return box;
    }
}
