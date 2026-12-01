package com.codio.tv.ui;

import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.RectF;
import android.view.KeyEvent;

import com.codio.tv.music.Model;
import com.codio.tv.music.MusicNet;
import com.codio.tv.music.MusicPlayer;
import com.codio.tv.music.Podcasts;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** A podcast: its cover and name on the left, Follow and Play latest, then its episodes, newest first, on the right. */
final class PodcastShowScreen extends Screen implements TvMusicKit.Listening {
    private static final int BUTTONS = 0, LIST = 1;
    private static final float LX = 640, ROW_H = 96, LIST_Y = 190;

    private final Podcasts.Show show;
    private String error;
    private List<Model.Track> episodes = new ArrayList<Model.Track>();
    private boolean loading = true;
    private int zone = BUTTONS, button, focus;
    private final Smooth scroll = new Smooth(0.1f, 0.4f);
    private final RectF r = new RectF();

    PodcastShowScreen(TvView tv, Podcasts.Show s) {
        super(tv);
        TvMusicKit.start(tv);
        show = s;
        MusicNet.async(new MusicNet.Job<Podcasts.Feed>() {
            @Override
            public Podcasts.Feed run() throws Exception {
                return Podcasts.feed(show, false);
            }
        }, new MusicNet.Done<Podcasts.Feed>() {
            @Override
            public void done(Podcasts.Feed f, Exception e) {
                loading = false;
                if (f == null) {
                    error = "Couldn't load this show's episodes";
                } else {
                    if (f.show.title.length() > 0) show.title = f.show.title;
                    if (f.show.author.length() > 0) show.author = f.show.author;
                    if (show.artworkURL == null) show.artworkURL = f.show.artworkURL;
                    show.description = f.show.description;
                    episodes = f.episodes;
                    if (episodes.isEmpty()) error = "This show has no episodes to play";
                }
                PodcastShowScreen.this.tv.kick();
            }
        });
    }

    @Override
    public void musicChanged() {}

    private List<String> buttons() {
        List<String> b = new ArrayList<String>();
        b.add(Podcasts.isFollowed(show) ? "Following" : "Follow");
        if (!episodes.isEmpty()) b.add("Play latest");
        if (MusicPlayer.hasQueue()) b.add("Now playing");
        return b;
    }

    private float listBottom() {
        return TvView.H - (MusicPlayer.hasQueue() ? TvMusicKit.BAR_H : 0) - 20;
    }

    @Override
    void draw(Canvas c, float dt) {
        c.drawColor(Theme.BG);
        float x = TvView.MARGIN, cw = 440;
        TvMusicKit.cover(tv, c, show.artworkURL, show.title, x, 100, cw, false, Math.round(cw * tv.scale()));
        tv.tSmall.setColor(Theme.TEXT_FAINT);
        c.drawText("Podcast", x, 100 + cw + 50, tv.tSmall);
        tv.tSmall.setColor(Theme.TEXT_DIM);
        float h = tv.drawWrapped(c, show.title, tv.tTitle, x, 100 + cw + 64, cw + 40, 2);
        c.drawText(tv.fit(show.author, tv.tBody, cw + 40), x, 100 + cw + 64 + h + 40, tv.tBody);
        if (show.description != null) {
            tv.tSmall.setColor(Theme.TEXT_FAINT);
            tv.drawWrapped(c, show.description.replace('\n', ' '), tv.tSmall, x, 100 + cw + 64 + h + 84, cw + 40, 3);
            tv.tSmall.setColor(Theme.TEXT_DIM);
        }

        List<String> b = buttons();
        button = Math.min(button, b.size() - 1);
        float bx = LX;
        for (int i = 0; i < b.size(); i++) {
            tv.drawChip(c, bx, 100, b.get(i), zone == BUTTONS && i == button, "Following".equals(b.get(i)));
            bx += tv.chipWidth(b.get(i)) + 14;
        }
        float bottom = listBottom(), w = TvView.W - TvView.MARGIN - LX;
        if (loading) tv.spinner(c, LX + 30, LIST_Y + 60, 24, dt);
        if (error != null) c.drawText(error, LX, LIST_Y + 50, tv.tBody);
        float visible = bottom - LIST_Y;
        scroll.to(Math.max(0, Math.min(episodes.size() * ROW_H - visible, (focus + 1) * ROW_H - visible / 2)));
        float sy = step(scroll, dt);
        c.save();
        c.clipRect(LX - 10, LIST_Y, TvView.W, bottom);
        Model.Track now = MusicPlayer.current();
        for (int i = 0; i < episodes.size(); i++) {
            float y = LIST_Y + i * ROW_H - sy;
            if (y + ROW_H < LIST_Y || y > bottom) continue;
            Model.Track t = episodes.get(i);
            boolean f = zone == LIST && i == focus, playing = now != null && now.same(t), played = Podcasts.isPlayed(t);
            r.set(LX, y, LX + w, y + ROW_H - 8);
            if (f) {
                tv.fill.setColor(Theme.FOCUS);
                c.drawRoundRect(r, 12, 12, tv.fill);
            }
            int main = f ? Theme.ON_FOCUS : playing ? Theme.RED_SOFT : played ? Theme.TEXT_FAINT : Color.WHITE, dim = f ? Theme.ON_FOCUS_DIM : Theme.TEXT_FAINT;
            tv.tLabel.setColor(main);
            c.drawText(tv.fit(t.title, tv.tLabel, w - 60), LX + 30, y + 40, tv.tLabel);
            tv.tSmall.setColor(dim);
            String line = TvMusicKit.episodeLine(t);
            if (playing) line = (MusicPlayer.playing() ? "Playing" : "Paused") + (line.length() > 0 ? "  ·  " + line : "");
            c.drawText(tv.fit(line, tv.tSmall, w - 60), LX + 30, y + 74, tv.tSmall);
            double frac = Podcasts.fraction(t);
            if (frac > 0 && frac < 1) {
                tv.fill.setColor(f ? 0x33000000 : Theme.RAISED);
                c.drawRect(LX + 30, y + ROW_H - 16, LX + w - 30, y + ROW_H - 12, tv.fill);
                tv.fill.setColor(Theme.RED);
                c.drawRect(LX + 30, y + ROW_H - 16, LX + 30 + (float) ((w - 60) * frac), y + ROW_H - 12, tv.fill);
            }
        }
        tv.tLabel.setColor(Color.WHITE);
        tv.tSmall.setColor(Theme.TEXT_DIM);
        c.restore();
        TvMusicKit.nowBar(tv, c, dt);
    }

    @Override
    boolean holdsOk() {
        return zone == LIST;
    }

    @Override
    void longOk() {
        if (zone == LIST && focus < episodes.size()) TvMusicKit.options(tv, episodes.get(focus), episodes);
    }

    @Override
    boolean key(int k, KeyEvent e) {
        if (TvMusicKit.mediaKey(k)) return true;
        if (zone == BUTTONS) {
            List<String> b = buttons();
            if (k == TvView.LEFT && button > 0) button--;
            else if (k == TvView.RIGHT && button < b.size() - 1) button++;
            else if (k == TvView.DOWN && !episodes.isEmpty()) zone = LIST;
            else if (k == TvView.OK) {
                String label = b.get(button);
                if ("Play latest".equals(label)) MusicPlayer.playQueue(Collections.singletonList(episodes.get(0)), 0, false);
                else if ("Now playing".equals(label)) tv.push(new MusicNowScreen(tv));
                else {
                    boolean on = Podcasts.isFollowed(show);
                    Podcasts.setFollowed(show, !on);
                    tv.toast(on ? "Unfollowed" : "Following " + show.title);
                }
            }
            return true;
        }
        if (k == TvView.UP) {
            if (focus > 0) focus--;
            else zone = BUTTONS;
        } else if (k == TvView.DOWN && focus < episodes.size() - 1) focus++;
        else if (k == TvView.OK && focus < episodes.size()) TvMusicKit.open(tv, episodes.get(focus), episodes);
        return true;
    }
}
