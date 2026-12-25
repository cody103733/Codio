package com.codio.tv.ui;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.view.View;

/** The drawn icons of a title page's actions (Library, Rate, Trailer, Send to TV, Sources), in thin lines like the iPhone's. */
final class PhoneIcons extends View {
    static final int PLUS = 0, CHECK = 1, TRAILER = 2, TV = 3, SOURCES = 4, STAR = 5, STAR_ON = 6;

    private int kind;
    private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path path = new Path();
    private final RectF r = new RectF();

    PhoneIcons(Context c, int kind) {
        super(c);
        this.kind = kind;
        p.setColor(0xFFFFFFFF);
        p.setStyle(Paint.Style.STROKE);
        p.setStrokeCap(Paint.Cap.ROUND);
        p.setStrokeJoin(Paint.Join.ROUND);
    }

    void set(int kind) {
        if (this.kind == kind) return;
        this.kind = kind;
        invalidate();
    }

    @Override
    protected void onDraw(Canvas c) {
        float u = Math.min(getWidth(), getHeight()) / 24f, cx = getWidth() / 2f, cy = getHeight() / 2f;
        p.setStrokeWidth(1.7f * u);
        path.reset();
        switch (kind) {
            case PLUS:
                path.moveTo(cx - 8 * u, cy);
                path.lineTo(cx + 8 * u, cy);
                path.moveTo(cx, cy - 8 * u);
                path.lineTo(cx, cy + 8 * u);
                break;
            case CHECK:
                path.moveTo(cx - 8 * u, cy + u);
                path.lineTo(cx - 3 * u, cy + 6 * u);
                path.lineTo(cx + 8 * u, cy - 6 * u);
                break;
            case STAR:
            case STAR_ON:
                for (int i = 0; i < 10; i++) {
                    double a = -Math.PI / 2 + i * Math.PI / 5, far = (i % 2 == 0 ? 10 : 4.4) * u;
                    float x = cx + (float) (Math.cos(a) * far), y = cy + u + (float) (Math.sin(a) * far);
                    if (i == 0) path.moveTo(x, y);
                    else path.lineTo(x, y);
                }
                path.close();
                p.setStyle(kind == STAR_ON ? Paint.Style.FILL_AND_STROKE : Paint.Style.STROKE);
                break;
            case TRAILER:
                r.set(cx - 10 * u, cy - 7 * u, cx + 10 * u, cy + 7 * u);
                c.drawRoundRect(r, 2.5f * u, 2.5f * u, p);
                path.moveTo(cx - 2 * u, cy - 3 * u);
                path.lineTo(cx + 3 * u, cy);
                path.lineTo(cx - 2 * u, cy + 3 * u);
                path.close();
                break;
            case TV:
                r.set(cx - 10 * u, cy - 8 * u, cx + 10 * u, cy + 5 * u);
                c.drawRoundRect(r, 2.5f * u, 2.5f * u, p);
                path.moveTo(cx - 4 * u, cy + 9 * u);
                path.lineTo(cx + 4 * u, cy + 9 * u);
                break;
            default:
                for (int i = -1; i <= 1; i++) {
                    path.moveTo(cx - 9 * u, cy + i * 6 * u);
                    path.lineTo(cx - 8.9f * u, cy + i * 6 * u);
                    path.moveTo(cx - 4 * u, cy + i * 6 * u);
                    path.lineTo(cx + 9 * u, cy + i * 6 * u);
                }
                break;
        }
        c.drawPath(path, p);
    }
}
