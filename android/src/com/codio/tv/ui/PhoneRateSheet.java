package com.codio.tv.ui;

import android.app.AlertDialog;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.MotionEvent;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * Rating a title on the phone: five stars across the whole sheet. Tap one or slide a finger over them (each half star
 * ticks), or use the minus and plus next to the words. Opened by Rate on a title's page, and by itself after a movie or
 * a show's last episode ("How was it?").
 */
final class PhoneRateSheet {
    private PhoneRateSheet() {
    }

    /** `then` runs after a rating was saved or removed. */
    static void open(final PhoneUi ui, final Store.Meta m, boolean asked, final Runnable then) {
        final Context c = ui.getContext();
        final double had = Ratings.stars(m.id);
        final Ratings.View[] now = {Ratings.open(had)};
        LinearLayout box = new LinearLayout(c);
        box.setOrientation(LinearLayout.VERTICAL);
        int side = PhoneKit.dp(c, 16);
        box.setPadding(side, PhoneKit.dp(c, 4), side, 0);
        TextView name = PhoneKit.text(c, m.name, 14, Theme.TEXT_DIM, false);
        name.setGravity(Gravity.CENTER);
        name.setMaxLines(2);
        box.addView(name);

        final TextView words = PhoneKit.text(c, "", 18, Color.WHITE, true);
        words.setGravity(Gravity.CENTER);
        final StarsView stars = new StarsView(c, now, () -> words.setText(now[0].label + "  ·  " + now[0].word));
        box.addView(stars, new LinearLayout.LayoutParams(-1, PhoneKit.dp(c, 88)));
        LinearLayout row = new LinearLayout(c);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.addView(stepper(c, "−", "Half a star less", () -> stars.show(Ratings.step(now[0].stars, -1))));
        row.addView(words, new LinearLayout.LayoutParams(0, -2, 1));
        row.addView(stepper(c, "+", "Half a star more", () -> stars.show(Ratings.step(now[0].stars, 1))));
        box.addView(row);
        stars.changed.run();

        AlertDialog.Builder b = ui.dialog().setTitle(asked ? "How was it?" : had > 0 ? "Your rating" : "Rate this").setView(box)
                .setPositiveButton("Save", (d, w) -> {
                    ui.toast(Ratings.save(m, now[0].stars));
                    if (then != null) then.run();
                })
                .setNegativeButton(asked ? "Not now" : "Cancel", null);
        if (had > 0) b.setNeutralButton("Remove", (d, w) -> {
            ui.toast(Ratings.save(m, 0));
            if (then != null) then.run();
        });
        b.show();
    }

    private static View stepper(Context c, String sign, String what, final Runnable run) {
        TextView t = PhoneKit.text(c, sign, 26, Color.WHITE, true);
        t.setGravity(Gravity.CENTER);
        t.setContentDescription(what);
        int s = PhoneKit.dp(c, 52);
        t.setBackground(PhoneKit.pressable(PhoneKit.round(Theme.RAISED, s / 2f), s / 2f));
        t.setOnClickListener(v -> run.run());
        t.setLayoutParams(new LinearLayout.LayoutParams(s, s));
        return t;
    }

    private static final class StarsView extends View {
        final Ratings.View[] now;
        final Runnable changed;

        StarsView(Context c, Ratings.View[] now, Runnable changed) {
            super(c);
            this.now = now;
            this.changed = changed;
        }

        void show(Ratings.View v) {
            if (v.stars == now[0].stars) return;
            now[0] = v;
            performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
            setContentDescription(v.label + " stars");
            changed.run();
            invalidate();
        }

        @Override
        protected void onDraw(Canvas c) {
            Stars.draw(c, 0, getHeight() / 2f, getWidth(), now[0].fills);
        }

        @Override
        public boolean onTouchEvent(MotionEvent e) {
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    getParent().requestDisallowInterceptTouchEvent(true);
                    show(Ratings.at(e.getX() / getWidth()));
                    return true;
                case MotionEvent.ACTION_MOVE:
                    show(Ratings.at(e.getX() / getWidth()));
                    return true;
                default:
                    return super.onTouchEvent(e);
            }
        }
    }
}
