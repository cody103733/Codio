package com.codio.tv.ui;

import android.app.ProgressDialog;
import android.content.DialogInterface;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.view.Gravity;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.List;

/** A movie or show: Play, Download (with a quality choice), Library, for shows the seasons and episodes, and more like it. */
final class PhoneDetail extends PhoneUi.Page {
    final Store.Meta meta;
    private boolean loaded = false;
    /** Pressed before the episodes were here: done once they are. */
    private Runnable want;
    private LinearLayout col, episodesBox, seasonStrip;
    private ImageView backdrop, logo;
    private TextView title, metaLine, desc, cast, playBtn, dlBtn, status;
    private PhoneIcons listIcon, rateIcon;
    private View trailerBtn;
    private String trailer; // YouTube id, null until one is found
    private ProgressBar spin;
    private final List<Integer> seasons = new ArrayList<>();
    private int season = -1;
    private final List<EpisodeRow> episodeRows = new ArrayList<>();

    PhoneDetail(PhoneUi ui, Store.Meta meta) {
        super(ui);
        this.meta = meta;
    }

    @Override
    View build() {
        ScrollView sv = new ScrollView(ctx());
        col = new LinearLayout(ctx());
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(0, 0, 0, dp(32));
        sv.addView(col);

        FrameLayout top = new FrameLayout(ctx());
        backdrop = new ImageView(ctx());
        backdrop.setScaleType(ImageView.ScaleType.CENTER_CROP);
        top.addView(backdrop, new FrameLayout.LayoutParams(-1, -1));
        View shade = new View(ctx());
        shade.setBackground(new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, new int[]{0x66000000, 0x00000000, 0xFF000000}));
        top.addView(shade, new FrameLayout.LayoutParams(-1, -1));
        TextView back = PhoneKit.text(ctx(), "‹", 30, Color.WHITE, true);
        back.setGravity(Gravity.CENTER);
        back.setPadding(0, 0, 0, dp(4));
        back.setBackground(PhoneKit.pressable(PhoneKit.round(0x88000000, dp(20)), dp(20)));
        back.setClickable(true);
        back.setContentDescription("Back");
        back.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                ui.back();
            }
        });
        FrameLayout.LayoutParams bl = new FrameLayout.LayoutParams(dp(40), dp(40));
        bl.setMargins(dp(10), dp(10), 0, 0);
        top.addView(back, bl);
        logo = new ImageView(ctx());
        logo.setScaleType(ImageView.ScaleType.FIT_START);
        FrameLayout.LayoutParams ll = new FrameLayout.LayoutParams(dp(220), dp(70), Gravity.BOTTOM | Gravity.START);
        ll.setMargins(dp(16), 0, 0, dp(4));
        top.addView(logo, ll);
        int w = ctx().getResources().getDisplayMetrics().widthPixels;
        col.addView(top, new LinearLayout.LayoutParams(-1, Math.round(Math.min(w, dp(700)) * 9f / 16f)));

        LinearLayout body = new LinearLayout(ctx());
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(dp(16), dp(4), dp(16), 0);
        col.addView(body);
        title = PhoneKit.text(ctx(), meta.name, 24, Color.WHITE, true);
        title.setVisibility(HomeScreen.logoOf(meta) != null ? View.GONE : View.VISIBLE);
        body.addView(title);
        metaLine = PhoneKit.text(ctx(), "", 13, Theme.TEXT_DIM, false);
        metaLine.setPadding(0, dp(4), 0, dp(12));
        body.addView(metaLine);

        playBtn = PhoneKit.button(ctx(), "▶  " + Menus.label("titleButtons", "play"), true);
        playBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                play();
            }
        });
        playBtn.setOnLongClickListener(new View.OnLongClickListener() {
            @Override
            public boolean onLongClick(View v) {
                chooseSource();
                return true;
            }
        });
        body.addView(playBtn, full());
        dlBtn = PhoneKit.button(ctx(), "⬇  " + Menus.label("titleButtons", "download"), false);
        dlBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                downloadMain();
            }
        });
        body.addView(dlBtn, full());
        status = PhoneKit.text(ctx(), "", 12, Theme.TEXT_DIM, false);
        status.setGravity(Gravity.CENTER);
        status.setVisibility(View.GONE);
        body.addView(status, full());

        desc = PhoneKit.text(ctx(), "", 14, Theme.TEXT_BODY, false);
        desc.setLineSpacing(0, 1.15f);
        body.addView(desc);
        cast = PhoneKit.text(ctx(), "", 12, Theme.TEXT_DIM, false);
        cast.setPadding(0, dp(8), 0, 0);
        body.addView(cast);

        // The rest of what you can do, as the iPhone's small icons under the description, in the shared core's order.
        LinearLayout actions = new LinearLayout(ctx());
        actions.setPadding(0, dp(10), 0, 0);
        for (Menus.Item b : Menus.list("titleButtons")) {
            switch (b.id) {
                case "library":
                    listIcon = action(actions, PhoneIcons.PLUS, b.label, new Runnable() {
                        @Override
                        public void run() {
                            toggleLibrary();
                        }
                    });
                    break;
                case "rate":
                    rateIcon = action(actions, PhoneIcons.STAR, b.label, () -> PhoneRateSheet.open(ui, meta, false, this::refresh));
                    break;
                case "trailer":
                    trailerBtn = (View) action(actions, PhoneIcons.TRAILER, b.label, new Runnable() {
                        @Override
                        public void run() {
                            if (trailer != null) Trailer.play(ctx(), trailer, false);
                        }
                    }).getParent();
                    trailerBtn.setVisibility(View.GONE);
                    break;
                case "sendToTv":
                    // Send to TV: play this on a Codio TV or PC on the same Wi-Fi (PhoneSendSheet).
                    action(actions, PhoneIcons.TV, b.label, new Runnable() {
                        @Override
                        public void run() {
                            sendToTv();
                        }
                    });
                    break;
                case "sources":
                    action(actions, PhoneIcons.SOURCES, b.label, new Runnable() {
                        @Override
                        public void run() {
                            chooseSource();
                        }
                    });
                    break;
                default:
                    // Play and Download are the big buttons above.
                    break;
            }
        }
        body.addView(actions, full());

        spin = new ProgressBar(ctx());
        col.addView(spin, new LinearLayout.LayoutParams(-1, dp(48)));

        HorizontalScrollView hs = new HorizontalScrollView(ctx());
        hs.setHorizontalScrollBarEnabled(false);
        seasonStrip = new LinearLayout(ctx());
        seasonStrip.setPadding(dp(12), dp(16), dp(12), dp(4));
        hs.addView(seasonStrip);
        col.addView(hs);
        episodesBox = new LinearLayout(ctx());
        episodesBox.setOrientation(LinearLayout.VERTICAL);
        col.addView(episodesBox);
        ForYou.moreLikeThis(meta, ui.store, (rows, message) -> {
            for (ForYou.PickRow r : rows) col.addView(PhoneForYou.row(ui, r));
        });

        fillInfo();
        load();
        return sv;
    }

    private LinearLayout.LayoutParams full() {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.setMargins(0, dp(4), 0, dp(4));
        return lp;
    }

    /** One small icon with its name under it, added to the row; returns the icon. */
    private PhoneIcons action(LinearLayout row, int kind, String label, final Runnable run) {
        LinearLayout box = new LinearLayout(ctx());
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);
        box.setPadding(0, dp(8), 0, dp(8));
        box.setBackground(PhoneKit.pressable(null, dp(8)));
        box.setClickable(true);
        box.setContentDescription(label);
        box.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                run.run();
            }
        });
        PhoneIcons icon = new PhoneIcons(ctx(), kind);
        box.addView(icon, new LinearLayout.LayoutParams(dp(24), dp(24)));
        TextView t = PhoneKit.text(ctx(), label, 11, Theme.TEXT_DIM, false);
        t.setGravity(Gravity.CENTER);
        t.setPadding(0, dp(6), 0, 0);
        box.addView(t);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, -2, 1);
        lp.gravity = Gravity.TOP;
        row.addView(box, lp);
        return icon;
    }

    /** A show without its episodes. */
    private boolean episodesMissing() {
        return !"movie".equals(meta.type) && !meta.full && meta.videos.isEmpty();
    }

    /** True when the episodes are here (or it is a movie); if not, this is done once they are. */
    private boolean ready(Runnable then) {
        if ("movie".equals(meta.type) || loaded && !episodesMissing()) return true;
        want = then;
        // They didn't come before: once more.
        if (loaded) load();
        refresh();
        return false;
    }

    private void load() {
        loaded = false;
        spin.setVisibility(View.VISIBLE);
        ui.store.loadMeta(meta, new Store.Callback<Store.Meta>() {
            @Override
            public void done(Store.Meta m, Exception error) {
                if (m == null && ui.downloads.hasSavedMeta(meta.id)) {
                    // Offline: the details saved with the download.
                    Store.Meta saved = ui.downloads.savedMeta(meta.id, null);
                    meta.merge(saved);
                    if (saved.poster != null) meta.poster = saved.poster;
                }
                loaded = true;
                Runnable then = want;
                want = null;
                spin.setVisibility(View.GONE);
                fillInfo();
                buildSeasons();
                prefetch();
                if (then != null && episodesMissing()) ui.toast("Couldn't load the episodes.");
                else if (then != null) then.run();
                if (ui.online()) Trailer.find(meta, new Trailer.Done() {
                    @Override
                    public void done(String id) {
                        trailer = id;
                        if (trailerBtn != null) trailerBtn.setVisibility(id != null ? View.VISIBLE : View.GONE);
                    }
                });
            }
        });
    }

    /** Load the sources for what Play would start now, in the background, so Play starts quickly (like the TV app). */
    private void prefetch() {
        if (!ui.online() || ui.downloads.lookupActive() || ui.host.webBusy()) return;
        String vid;
        if (isSeries()) {
            Store.Video v = resumeVideo();
            if (v == null) return;
            vid = v.id;
        } else {
            if (episodesMissing()) return;
            vid = meta.id;
        }
        PhoneDownloads.Entry e = ui.downloads.entry(meta.type, meta.id, vid);
        if (e != null && PhoneDownloads.DONE.equals(e.state)) return;
        ui.host.prefetch(meta, vid);
    }

    @Override
    void onShow() {
        if (loaded) prefetch();
    }

    @Override
    void onHide() {
        want = null;
    }

    private boolean isSeries() {
        return !"movie".equals(meta.type) && !meta.videos.isEmpty();
    }

    private void fillInfo() {
        title.setText(meta.name);
        String bg = HomeScreen.backgroundOf(meta);
        if (bg != null && !bg.equals(backdrop.getTag())) PhoneKit.image(backdrop, bg, ctx().getResources().getDisplayMetrics().widthPixels);
        String lg = HomeScreen.logoOf(meta);
        if (lg == null) title.setVisibility(View.VISIBLE);
        else if (!lg.equals(logo.getTag())) PhoneKit.image(logo, lg, dp(220), new PhoneKit.Shown() {
            @Override
            public void shown(boolean ok) {
                // The logo says the name already.
                title.setVisibility(ok ? View.GONE : View.VISIBLE);
            }
        });
        String ml = meta.metaLine(), g = meta.genreLine();
        metaLine.setText(ml + (!ml.isEmpty() && !g.isEmpty() ? "  ·  " : "") + g);
        desc.setText(meta.description != null ? meta.description : "");
        StringBuilder c = new StringBuilder();
        for (String s : meta.cast) c.append(c.length() > 0 ? ", " : "Starring: ").append(s);
        cast.setText(c.toString());
        cast.setVisibility(c.length() > 0 ? View.VISIBLE : View.GONE);
        refresh();
    }

    @Override
    void refresh() {
        if (playBtn == null) return;
        playBtn.setText(want != null ? "Loading episodes…" : "▶  " + playLabel());
        if (listIcon != null) listIcon.set(ui.store.inLibrary(meta.id) ? PhoneIcons.CHECK : PhoneIcons.PLUS);
        if (rateIcon != null) {
            Ratings.View v = Ratings.view(Ratings.stars(meta.id));
            rateIcon.set(v.stars > 0 ? PhoneIcons.STAR_ON : PhoneIcons.STAR);
            TextView words = (TextView) ((LinearLayout) rateIcon.getParent()).getChildAt(1);
            words.setText(v.stars > 0 ? v.button : Menus.label("titleButtons", "rate"));
        }
        updateDownloadButton();
        for (EpisodeRow r : episodeRows) r.update();
    }

    // ------------------------------------------------------------------ play

    private Store.Video resumeVideo() {
        return ui.store.playEpisode(meta);
    }

    private String playLabel() {
        Store.LibraryEntry e = ui.store.libraryEntry(meta.id);
        String play = Menus.label("titleButtons", "play");
        if (isSeries()) {
            Store.Video v = resumeVideo();
            if (v == null) return play;
            boolean started = e != null && v.id.equals(e.videoId) && e.offset > 0;
            return (started ? "Resume" : play) + "  S" + v.season + " E" + v.episode;
        }
        PhoneDownloads.Entry d = ui.downloads.entry(meta.type, meta.id, meta.id);
        if (d != null && PhoneDownloads.DONE.equals(d.state) && d.position > 60) return "Resume";
        if (e != null && e.offset > 60000 && e.duration > 0 && e.offset / e.duration < 0.92) return "Resume";
        return play;
    }

    private void play() {
        if (!ready(this::play)) return;
        if (isSeries()) {
            Store.Video v = resumeVideo();
            if (v != null) ui.play(meta, v.id);
        } else {
            ui.play(meta, meta.id);
        }
    }

    private void sendToTv() {
        if (!ready(this::sendToTv)) return;
        if (isSeries()) {
            Store.Video v = resumeVideo();
            if (v != null) PhoneSendSheet.open(ui, meta, v.id);
        } else {
            PhoneSendSheet.open(ui, meta, meta.id);
        }
    }

    private void chooseSource() {
        if (!ready(this::chooseSource)) return;
        if (isSeries()) {
            Store.Video v = resumeVideo();
            if (v != null) ui.openSources(meta, v.id);
        } else {
            ui.openSources(meta, meta.id);
        }
    }

    private void toggleLibrary() {
        boolean in = ui.store.inLibrary(meta.id);
        if (in) ui.ctx("RemoveFromLibrary", meta.id);
        else ui.ctx("AddToLibrary", Store.preview(meta));
        ui.store.markInLibrary(meta, !in);
        ui.toast(in ? "Removed from Library" : "Added to Library");
        refresh();
    }

    // ------------------------------------------------------------------ downloads

    private void updateDownloadButton() {
        status.setVisibility(View.GONE);
        if (isSeries()) {
            int s = season >= 0 && season < seasons.size() ? seasons.get(season) : -1;
            if (s < 0) {
                dlBtn.setVisibility(View.GONE);
                return;
            }
            dlBtn.setVisibility(View.VISIBLE);
            List<Store.Video> eps = episodesOf(s);
            int done = 0, active = 0;
            for (Store.Video v : eps) {
                PhoneDownloads.Entry e = ui.downloads.entry(meta.type, meta.id, v.id);
                if (e == null) continue;
                if (PhoneDownloads.DONE.equals(e.state)) done++;
                else if (!PhoneDownloads.FAILED.equals(e.state)) active++;
            }
            String name = s == 0 ? "Specials" : "Season " + s;
            if (done == eps.size() && done > 0) dlBtn.setText("✓  " + name + " downloaded");
            else if (active > 0) dlBtn.setText("⬇  Downloading " + name + " (" + done + "/" + eps.size() + ")");
            else dlBtn.setText("⬇  Download " + name);
            return;
        }
        PhoneDownloads.Entry e = ui.downloads.entry(meta.type, meta.id, meta.id);
        dlBtn.setVisibility(View.VISIBLE);
        if (e == null) {
            dlBtn.setText("⬇  " + Menus.label("titleButtons", "download"));
            return;
        }
        status.setVisibility(View.VISIBLE);
        status.setText(describe(e));
        if (PhoneDownloads.DONE.equals(e.state)) dlBtn.setText("✓  Downloaded");
        else if (PhoneDownloads.FAILED.equals(e.state)) dlBtn.setText("⚠  Download failed");
        else dlBtn.setText("⬇  Downloading " + Math.round(e.fraction() * 100) + "%");
    }

    static String describe(PhoneDownloads.Entry e) {
        String q = e.quality != null ? PhoneKit.qualityLabel(e.quality) : e.wantQuality != null ? PhoneKit.qualityLabel(e.wantQuality) : "";
        switch (e.state) {
            case PhoneDownloads.DONE:
                return "On this phone" + (q.isEmpty() ? "" : " · " + q) + (e.bytes > 0 ? " · " + PhoneKit.size(e.bytes) : "");
            case PhoneDownloads.FAILED:
                return e.error != null ? e.error : "Download failed";
            case PhoneDownloads.WAITING:
                return "Waiting" + (q.isEmpty() ? "" : " · " + q);
            case PhoneDownloads.FINDING:
                return "Finding a source…";
            default:
                String s = e.status != null ? e.status + " · " : "";
                return s + (q.isEmpty() ? "" : q + " · ") + PhoneKit.size(e.done) + (e.bytes > 0 ? " of " + PhoneKit.size(e.bytes) : "");
        }
    }

    private void downloadMain() {
        if (!loaded && "movie".equals(meta.type) || !ready(this::downloadMain)) return;
        if (isSeries()) {
            if (season < 0 || season >= seasons.size()) return;
            downloadSeason(seasons.get(season));
            return;
        }
        PhoneDownloads.Entry e = ui.downloads.entry(meta.type, meta.id, meta.id);
        if (e != null) manage(e, null);
        else downloadOne(null);
    }

    /** Find sources, then ask which quality. */
    void downloadOne(final Store.Video v) {
        if (!ui.online()) {
            ui.toast("You're offline");
            return;
        }
        @SuppressWarnings("deprecation") final ProgressDialog pd = new ProgressDialog(ctx(), android.R.style.Theme_DeviceDefault_Dialog_Alert);
        pd.setMessage("Finding sources…");
        pd.setCancelable(true);
        final boolean[] cancelled = {false};
        pd.setOnCancelListener(new DialogInterface.OnCancelListener() {
            @Override
            public void onCancel(DialogInterface d) {
                cancelled[0] = true;
            }
        });
        pd.show();
        ui.downloads.findSources(meta, v != null ? v.id : meta.id, new PhoneDownloads.SourcesCallback() {
            @Override
            public void done(Store.Sources s) {
                if (cancelled[0]) return;
                try {
                    pd.dismiss();
                } catch (Exception ignored) {
                }
                final List<PhoneSources.Option> opts = s != null ? PhoneSources.options(s) : new ArrayList<PhoneSources.Option>();
                if (opts.isEmpty()) {
                    ui.dialog().setTitle("Can't download this")
                            .setMessage(s == null ? "The sources didn't load. Check your internet connection and try again."
                                    : "None of your addons has a downloadable source for this (torrent-only sources can't be downloaded).")
                            .setPositiveButton("OK", null).show();
                    return;
                }
                String[] labels = new String[opts.size()];
                for (int i = 0; i < opts.size(); i++) {
                    PhoneSources.Option o = opts.get(i);
                    labels[i] = PhoneKit.qualityLabel(o.quality) + (o.bytes > 0 ? "   ·   " + PhoneKit.size(o.bytes) : "");
                }
                String what = v != null ? "S" + v.season + " E" + v.episode + (v.title != null && !v.title.isEmpty() ? " · " + v.title : "") : meta.name;
                ui.dialog().setTitle("Download in which quality?")
                        .setItems(labels, new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface d, int which) {
                                confirmSpace(v, opts.get(which));
                            }
                        })
                        .setNegativeButton("Cancel", null)
                        .setCustomTitle(dialogTitle("Download in which quality?", what + "\n" + PhoneKit.size(ui.downloads.freeBytes()) + " free on this phone"))
                        .show();
            }
        });
    }

    private View dialogTitle(String t, String sub) {
        LinearLayout l = new LinearLayout(ctx());
        l.setOrientation(LinearLayout.VERTICAL);
        l.setPadding(dp(24), dp(20), dp(24), dp(8));
        l.addView(PhoneKit.text(ctx(), t, 19, Color.WHITE, true));
        TextView s = PhoneKit.text(ctx(), sub, 13, Theme.TEXT_DIM, false);
        s.setPadding(0, dp(6), 0, 0);
        l.addView(s);
        return l;
    }

    private void confirmSpace(final Store.Video v, final PhoneSources.Option o) {
        long free = ui.downloads.freeBytes();
        if (o.bytes > 0 && free > 0 && o.bytes > free - 200_000_000L) {
            ui.dialog().setTitle("Not enough space")
                    .setMessage("This file is " + PhoneKit.size(o.bytes) + " but the phone only has " + PhoneKit.size(free) + " free. Pick a lower quality or free up space.")
                    .setPositiveButton("OK", null).show();
            return;
        }
        ui.downloads.start(meta, v, o);
        ui.toast(ui.downloads.wifiOnly() && !onWifi() ? "Download will start on Wi-Fi" : "Downloading in " + PhoneKit.qualityLabel(o.quality));
        refresh();
    }

    private boolean onWifi() {
        try {
            android.net.ConnectivityManager cm = (android.net.ConnectivityManager) ctx().getSystemService(android.content.Context.CONNECTIVITY_SERVICE);
            return cm != null && !cm.isActiveNetworkMetered();
        } catch (Exception e) {
            return true;
        }
    }

    private void downloadSeason(final int s) {
        final List<Store.Video> eps = episodesOf(s);
        final List<Store.Video> todo = new ArrayList<>();
        for (Store.Video v : eps) {
            PhoneDownloads.Entry e = ui.downloads.entry(meta.type, meta.id, v.id);
            if (e == null || PhoneDownloads.FAILED.equals(e.state)) todo.add(v);
        }
        final String name = s == 0 ? "Specials" : "Season " + s;
        if (todo.isEmpty()) {
            ui.dialog().setTitle(name)
                    .setMessage("Every episode of " + name + " is already on this phone or on its way.")
                    .setPositiveButton("OK", null)
                    .setNegativeButton("Delete " + name, new DialogInterface.OnClickListener() {
                        @Override
                        public void onClick(DialogInterface d, int w) {
                            for (Store.Video v : eps) {
                                PhoneDownloads.Entry e = ui.downloads.entry(meta.type, meta.id, v.id);
                                if (e != null) ui.downloads.remove(e);
                            }
                            refresh();
                        }
                    }).show();
            return;
        }
        if (!ui.online()) {
            ui.toast("You're offline");
            return;
        }
        final String[] q = {"2160p", "1440p", "1080p", "720p", "480p"};
        String[] labels = {"4K (2160p)", "1440p", "1080p", "720p", "480p (smallest)"};
        ui.dialog().setCustomTitle(dialogTitle("Download " + name + " in which quality?",
                        todo.size() + " episode" + (todo.size() == 1 ? "" : "s") + ". If an episode isn't available in that quality, Codio takes the closest lower one.\n"
                                + PhoneKit.size(ui.downloads.freeBytes()) + " free on this phone"))
                .setItems(labels, new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int which) {
                        int n = ui.downloads.startMany(meta, todo, q[which]);
                        ui.toast("Downloading " + n + " episode" + (n == 1 ? "" : "s"));
                        refresh();
                    }
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    /** A download that exists: play, retry, cancel or delete. */
    void manage(final PhoneDownloads.Entry e, final Store.Video v) {
        final List<String> labels = new ArrayList<>();
        final List<Runnable> actions = new ArrayList<>();
        if (PhoneDownloads.DONE.equals(e.state)) {
            labels.add("Play from this phone");
            actions.add(new Runnable() {
                @Override
                public void run() {
                    ui.play(meta, e.videoId);
                }
            });
            labels.add("Delete download");
            actions.add(new Runnable() {
                @Override
                public void run() {
                    ui.downloads.remove(e);
                    ui.toast("Download deleted");
                    refresh();
                }
            });
        } else if (PhoneDownloads.FAILED.equals(e.state)) {
            labels.add("Try again (pick quality)");
            actions.add(new Runnable() {
                @Override
                public void run() {
                    ui.downloads.remove(e);
                    downloadOne(v);
                }
            });
            labels.add("Remove");
            actions.add(new Runnable() {
                @Override
                public void run() {
                    ui.downloads.remove(e);
                    refresh();
                }
            });
        } else {
            labels.add("Cancel download");
            actions.add(new Runnable() {
                @Override
                public void run() {
                    ui.downloads.remove(e);
                    ui.toast("Download cancelled");
                    refresh();
                }
            });
        }
        ui.dialog().setCustomTitle(dialogTitle(v != null ? "S" + v.season + " E" + v.episode + (v.title != null ? " · " + v.title : "") : meta.name, describe(e)))
                .setItems(labels.toArray(new String[0]), new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int which) {
                        actions.get(which).run();
                    }
                })
                .setNegativeButton("Close", null)
                .show();
    }

    // ------------------------------------------------------------------ seasons & episodes

    private void buildSeasons() {
        seasons.clear();
        seasonStrip.removeAllViews();
        episodesBox.removeAllViews();
        episodeRows.clear();
        if (!isSeries()) {
            refresh();
            return;
        }
        for (Store.Video v : meta.videos) if (!seasons.contains(v.season)) seasons.add(v.season);
        if (seasons.size() > 1 && seasons.get(0) == 0) seasons.add(seasons.remove(0));
        Store.Video resume = resumeVideo();
        int start = resume != null ? Math.max(0, seasons.indexOf(resume.season)) : 0;
        for (int i = 0; i < seasons.size(); i++) {
            final int idx = i;
            int s = seasons.get(i);
            TextView chip = PhoneKit.chip(ctx(), s == 0 ? "Specials" : "Season " + s, false);
            chip.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    selectSeason(idx);
                }
            });
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, -2);
            lp.setMargins(dp(4), 0, dp(4), 0);
            seasonStrip.addView(chip, lp);
        }
        selectSeason(start);
    }

    private List<Store.Video> episodesOf(int s) {
        List<Store.Video> out = new ArrayList<>();
        for (Store.Video v : meta.videos) if (v.season == s) out.add(v);
        return out;
    }

    private void selectSeason(int idx) {
        season = idx;
        for (int i = 0; i < seasonStrip.getChildCount(); i++) PhoneKit.styleChip((TextView) seasonStrip.getChildAt(i), i == idx);
        episodesBox.removeAllViews();
        episodeRows.clear();
        for (Store.Video v : episodesOf(seasons.get(idx))) {
            EpisodeRow r = new EpisodeRow(v);
            episodeRows.add(r);
            episodesBox.addView(r.row);
        }
        refresh();
    }

    private final class EpisodeRow {
        final Store.Video v;
        final LinearLayout row;
        final TextView state;
        final PhonePoster.Badge badge;
        final TextView sub;

        EpisodeRow(final Store.Video v) {
            this.v = v;
            row = new LinearLayout(ctx());
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(dp(16), dp(8), dp(4), dp(8));
            row.setBackground(PhoneKit.pressable(null, 0));
            row.setClickable(true);
            row.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View x) {
                    ui.play(meta, v.id);
                }
            });
            row.setOnLongClickListener(new View.OnLongClickListener() {
                @Override
                public boolean onLongClick(View x) {
                    ui.dialog().setTitle(v.episode + ". " + (v.title != null && !v.title.isEmpty() ? v.title : "Episode " + v.episode))
                            .setItems(new String[]{Menus.label("titleButtons", "play"), Menus.label("titleButtons", "sendToTv"), Menus.label("titleButtons", "sources")}, new android.content.DialogInterface.OnClickListener() {
                                @Override
                                public void onClick(android.content.DialogInterface d, int which) {
                                    if (which == 0) ui.play(meta, v.id);
                                    else if (which == 1) PhoneSendSheet.open(ui, meta, v.id);
                                    else ui.openSources(meta, v.id);
                                }
                            }).show();
                    return true;
                }
            });
            ImageView thumb = new ImageView(ctx());
            thumb.setScaleType(ImageView.ScaleType.CENTER_CROP);
            thumb.setBackground(PhoneKit.round(Theme.CARD, dp(4)));
            thumb.setClipToOutline(true);
            PhoneDownloads.Entry e0 = ui.downloads.entry(meta.type, meta.id, v.id);
            String t = v.thumbnail;
            if (e0 != null && e0.thumbFile != null && new java.io.File(e0.thumbFile).exists() && !ui.online()) t = e0.thumbFile;
            PhoneKit.image(thumb, t, dp(128));
            row.addView(thumb, new LinearLayout.LayoutParams(dp(128), dp(72)));
            LinearLayout txt = new LinearLayout(ctx());
            txt.setOrientation(LinearLayout.VERTICAL);
            txt.setPadding(dp(12), 0, dp(4), 0);
            TextView name = PhoneKit.text(ctx(), v.episode + ". " + (v.title != null && !v.title.isEmpty() ? v.title : "Episode " + v.episode), 14, Color.WHITE, true);
            name.setMaxLines(2);
            txt.addView(name);
            sub = PhoneKit.text(ctx(), "", 12, Theme.TEXT_DIM, false);
            sub.setMaxLines(2);
            txt.addView(sub);
            row.addView(txt, new LinearLayout.LayoutParams(0, -2, 1));
            FrameLayout btn = new FrameLayout(ctx());
            btn.setBackground(PhoneKit.pressable(null, dp(22)));
            btn.setClickable(true);
            btn.setContentDescription("Download episode " + v.episode);
            state = PhoneKit.text(ctx(), "⬇", 20, Color.WHITE, false);
            state.setGravity(Gravity.CENTER);
            btn.addView(state, new FrameLayout.LayoutParams(-1, -1));
            badge = new PhonePoster.Badge(ctx());
            FrameLayout.LayoutParams bl = new FrameLayout.LayoutParams(dp(26), dp(26), Gravity.CENTER);
            btn.addView(badge, bl);
            btn.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View x) {
                    PhoneDownloads.Entry e = ui.downloads.entry(meta.type, meta.id, v.id);
                    if (e != null) manage(e, v);
                    else downloadOne(v);
                }
            });
            row.addView(btn, new LinearLayout.LayoutParams(dp(48), dp(48)));
            update();
        }

        void update() {
            PhoneDownloads.Entry e = ui.downloads.entry(meta.type, meta.id, v.id);
            if (e == null) {
                state.setVisibility(View.VISIBLE);
                badge.set(null, 0);
                String when = v.released != null && v.released.length() >= 10 ? v.released.substring(0, 10) : "";
                sub.setText(v.overview != null ? v.overview : when);
                return;
            }
            state.setVisibility(View.GONE);
            badge.set(e.state.equals(PhoneDownloads.DONE) ? PhoneDownloads.DONE : e.state.equals(PhoneDownloads.FAILED) ? PhoneDownloads.FAILED : PhoneDownloads.DOWNLOADING, e.fraction());
            sub.setText(describe(e));
        }
    }
}
