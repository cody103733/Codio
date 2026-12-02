package com.codio.tv.ui;

import android.app.AlertDialog;
import android.content.Context;
import android.content.DialogInterface;
import android.graphics.Color;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.SeekBar;
import android.widget.TextView;

import org.json.JSONObject;

/**
 * Send to TV on the phone: a list of the Codio TVs and PCs on this Wi-Fi to send a movie or episode to, then a remote
 * for it (SendTv, SEND.md).
 */
final class PhoneSendSheet {
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    private PhoneSendSheet() {}

    /** Where the phone would start it: its own saved spot for this video (seconds), 0 = from the TV's. */
    static double startFor(PhoneUi ui, Store.Meta m, String videoId) {
        String vid = videoId != null ? videoId : m.id;
        PhoneDownloads.Entry d = ui.downloads.entry(m.type, m.id, vid);
        if (d != null && PhoneDownloads.DONE.equals(d.state) && d.position > 30) return d.position;
        Store.LibraryEntry e = ui.store.libraryEntry(m.id);
        if (e == null || e.offset <= 30000) return 0;
        if (e.videoId != null && !e.videoId.equals(vid) && !"movie".equals(m.type)) return 0;
        if (e.duration > 0 && e.offset / e.duration > 0.92) return 0;
        return e.offset / 1000.0;
    }

    /** Pick a TV and send this movie/episode to it. */
    static void open(final PhoneUi ui, Store.Meta m, String videoId) {
        final Context c = ui.getContext();
        final JSONObject req = SendTv.request(m, videoId, startFor(ui, m, videoId), Profiles.current(ui.store, ui.host.prefs()), SendTv.deviceName(c));
        LinearLayout box = new LinearLayout(c);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(c, 8), dp(c, 4), dp(c, 8), dp(c, 8));
        TextView what = PhoneKit.text(c, SendTv.label(req) + (req.optLong("time") > 0 ? "\nFrom " + SendTv.clock(req.optLong("time")) : ""), 14, Theme.TEXT_DIM, false);
        what.setPadding(dp(c, 16), 0, dp(c, 16), dp(c, 10));
        box.addView(what);
        final LinearLayout list = new LinearLayout(c);
        list.setOrientation(LinearLayout.VERTICAL);
        box.addView(list);

        final LinearLayout looking = new LinearLayout(c);
        looking.setGravity(Gravity.CENTER_VERTICAL);
        looking.setPadding(dp(c, 16), dp(c, 10), dp(c, 16), dp(c, 10));
        final ProgressBar spin = new ProgressBar(c);
        looking.addView(spin, new LinearLayout.LayoutParams(dp(c, 22), dp(c, 22)));
        final TextView lookingText = PhoneKit.text(c, "Looking for TVs on your Wi-Fi…", 14, Theme.TEXT_DIM, false);
        lookingText.setPadding(dp(c, 12), 0, 0, 0);
        looking.addView(lookingText, new LinearLayout.LayoutParams(0, -2, 1));
        box.addView(looking);

        final AlertDialog[] shown = new AlertDialog[1];
        final int[] count = {0};
        final SendTv.Stop stop = SendTv.discover(c, ui.host.prefs(), new SendTv.Found() {
            @Override
            public void found(final SendTv.Receiver r) {
                count[0]++;
                looking.setVisibility(View.GONE);
                list.addView(tvRow(ui, r, req, shown));
            }
        });
        MAIN.postDelayed(new Runnable() {
            @Override
            public void run() {
                if (count[0] > 0) return;
                spin.setVisibility(View.GONE);
                lookingText.setText("No TVs found yet. Codio has to be open on the TV (Settings, Send to TV on), on the same Wi-Fi as this phone.");
            }
        }, 7000);

        box.addView(action(c, "⌨  Type a TV's address", "The TV shows it in Settings, Send to TV", new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                askAddress(ui, req, shown);
            }
        }));
        box.addView(action(c, "☁  Send through your account", "For a TV that isn't on this Wi-Fi: it offers this the next time Codio opens there", new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (shown[0] != null) shown[0].dismiss();
                SendTv.sendThroughAccount(KeySync.authKey(ui.store.profileJson), req, new SendTv.Done() {
                    @Override
                    public void done(JSONObject answer, String error) {
                        ui.toast(error != null ? error : "Sent. Your TV will offer it the next time Codio opens there.");
                    }
                });
            }
        }));
        ScrollView sv = new ScrollView(c);
        sv.addView(box);
        shown[0] = ui.dialog().setTitle("Send to TV").setView(sv).setNegativeButton("Close", null).create();
        shown[0].setOnDismissListener(new DialogInterface.OnDismissListener() {
            @Override
            public void onDismiss(DialogInterface d) {
                stop.stop();
            }
        });
        shown[0].show();
    }

    private static View tvRow(final PhoneUi ui, final SendTv.Receiver r, final JSONObject req, final AlertDialog[] shown) {
        final Context c = ui.getContext();
        LinearLayout row = new LinearLayout(c);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(dp(c, 16), dp(c, 10), dp(c, 8), dp(c, 10));
        row.setBackground(PhoneKit.pressable(null, dp(c, 8)));
        TextView icon = PhoneKit.text(c, "pc".equals(r.kind) ? "🖥" : "📺", 22, Color.WHITE, false);
        row.addView(icon);
        LinearLayout txt = new LinearLayout(c);
        txt.setOrientation(LinearLayout.VERTICAL);
        txt.setPadding(dp(c, 14), 0, dp(c, 8), 0);
        txt.addView(PhoneKit.text(c, r.name != null ? r.name : r.host, 16, Color.WHITE, true));
        final TextView sub = PhoneKit.text(c, "Codio is open", 12, Theme.TEXT_DIM, false);
        txt.addView(sub);
        row.addView(txt, new LinearLayout.LayoutParams(0, -2, 1));
        final TextView remote = PhoneKit.chip(c, "Remote", false);
        remote.setVisibility(View.GONE);
        remote.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (shown[0] != null) shown[0].dismiss();
                remote(ui, r);
            }
        });
        row.addView(remote);
        SendTv.status(r, new SendTv.Done() {
            @Override
            public void done(JSONObject s, String error) {
                if (s == null) return;
                String st = s.optString("state");
                if ("playing".equals(st) || "loading".equals(st)) {
                    sub.setText(("loading".equals(st) ? "Starting " : "Playing ") + statusLabel(s));
                    remote.setVisibility(View.VISIBLE);
                }
            }
        });
        row.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                sendTo(ui, r, req, shown);
            }
        });
        return row;
    }

    private static void sendTo(final PhoneUi ui, final SendTv.Receiver r, JSONObject req, final AlertDialog[] shown) {
        ui.toast("Sending to " + r.name + "…");
        SendTv.play(ui.host.prefs(), r, req, new SendTv.Done() {
            @Override
            public void done(JSONObject answer, String error) {
                if (error != null) {
                    ui.toast(error);
                    return;
                }
                if (shown[0] != null) shown[0].dismiss();
                remote(ui, r);
            }
        });
    }

    private static void askAddress(final PhoneUi ui, final JSONObject req, final AlertDialog[] shown) {
        final Context c = ui.getContext();
        final EditText in = new EditText(c);
        in.setHint("192.168.1.20");
        in.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        in.setTextColor(Color.WHITE);
        in.setSingleLine(true);
        LinearLayout wrap = new LinearLayout(c);
        wrap.setPadding(dp(c, 20), dp(c, 8), dp(c, 20), 0);
        wrap.addView(in, new LinearLayout.LayoutParams(-1, -2));
        ui.dialog().setTitle("TV's address").setMessage("On the TV: Codio, Settings, Send to TV.").setView(wrap)
                .setPositiveButton("Send", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int which) {
                        final String hp = in.getText().toString().trim();
                        if (hp.isEmpty()) return;
                        Net.IO.execute(new Runnable() {
                            @Override
                            public void run() {
                                final SendTv.Receiver r = SendTv.probe(hp);
                                MAIN.post(new Runnable() {
                                    @Override
                                    public void run() {
                                        if (r == null) ui.toast("No Codio at " + hp + ". Is Codio open on the TV?");
                                        else sendTo(ui, r, req, shown);
                                    }
                                });
                            }
                        });
                    }
                })
                .setNegativeButton("Cancel", null).show();
    }

    private static String statusLabel(JSONObject s) {
        String t = s.optString("title", "");
        String e = s.optString("episode", "");
        return t + (e.isEmpty() ? "" : "  ·  " + e);
    }

    // ------------------------------------------------------------------ the remote

    static void remote(final PhoneUi ui, final SendTv.Receiver r) {
        final Context c = ui.getContext();
        LinearLayout box = new LinearLayout(c);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(c, 20), dp(c, 4), dp(c, 20), dp(c, 8));
        final TextView title = PhoneKit.text(c, "Starting…", 17, Color.WHITE, true);
        box.addView(title);
        final TextView sub = PhoneKit.text(c, "", 13, Theme.TEXT_DIM, false);
        sub.setPadding(0, dp(c, 2), 0, dp(c, 8));
        box.addView(sub);
        final SeekBar bar = new SeekBar(c);
        bar.setMax(1000);
        box.addView(bar, new LinearLayout.LayoutParams(-1, -2));
        final TextView times = PhoneKit.text(c, "", 12, Theme.TEXT_DIM, false);
        times.setGravity(Gravity.CENTER);
        box.addView(times, new LinearLayout.LayoutParams(-1, -2));

        final double[] duration = {0};
        final boolean[] dragging = {false};
        final long[] holdUntil = {0};
        bar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override
            public void onProgressChanged(SeekBar s, int p, boolean user) {
                if (user && duration[0] > 0) times.setText(SendTv.clock(duration[0] * p / 1000.0) + " / " + SendTv.clock(duration[0]));
            }

            @Override
            public void onStartTrackingTouch(SeekBar s) {
                dragging[0] = true;
            }

            @Override
            public void onStopTrackingTouch(SeekBar s) {
                dragging[0] = false;
                holdUntil[0] = System.currentTimeMillis() + 2500;
                if (duration[0] > 0) SendTv.control(r, "seek", duration[0] * s.getProgress() / 1000.0, report(ui));
            }
        });

        LinearLayout keys = new LinearLayout(c);
        keys.setGravity(Gravity.CENTER);
        keys.setPadding(0, dp(c, 10), 0, dp(c, 4));
        final TextView back = key(c, "⟲ 10");
        final TextView pause = key(c, "❚❚");
        final TextView fwd = key(c, "30 ⟳");
        keys.addView(back, keyLp(c));
        keys.addView(pause, keyLp(c));
        keys.addView(fwd, keyLp(c));
        box.addView(keys);
        LinearLayout keys2 = new LinearLayout(c);
        keys2.setGravity(Gravity.CENTER);
        final TextView next = key(c, "Next episode ▸▸");
        final TextView stop = key(c, "■ Stop");
        keys2.addView(next, keyLp(c));
        keys2.addView(stop, keyLp(c));
        box.addView(keys2);

        final boolean[] paused = {false};
        back.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                SendTv.control(r, "skip", -10, report(ui));
            }
        });
        fwd.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                SendTv.control(r, "skip", 30, report(ui));
            }
        });
        pause.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                paused[0] = !paused[0];
                pause.setText(paused[0] ? "▶" : "❚❚");
                holdUntil[0] = System.currentTimeMillis() + 2000;
                SendTv.control(r, paused[0] ? "pause" : "play", 0, report(ui));
            }
        });
        next.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                SendTv.control(r, "next", 0, report(ui));
            }
        });
        stop.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                SendTv.control(r, "stop", 0, report(ui));
            }
        });

        final AlertDialog d = ui.dialog().setTitle(r.name).setView(box).setNegativeButton("Close", null).create();
        final boolean[] open = {true};
        final long startedAt = System.currentTimeMillis();
        final Runnable poll = new Runnable() {
            @Override
            public void run() {
                if (!open[0]) return;
                final Runnable self = this;
                SendTv.status(r, new SendTv.Done() {
                    @Override
                    public void done(JSONObject s, String error) {
                        if (!open[0]) return;
                        MAIN.postDelayed(self, 1000);
                        if (s == null) {
                            sub.setText("The TV isn't answering");
                            return;
                        }
                        String st = s.optString("state");
                        if ("idle".equals(st)) {
                            title.setText("Nothing playing");
                            sub.setText(System.currentTimeMillis() - startedAt < 15000 ? "Waiting for the TV…" : "If nothing shows up, open Codio on the TV.");
                            bar.setProgress(0);
                            times.setText("");
                            return;
                        }
                        title.setText(s.optString("title", ""));
                        String e = s.optString("episode", "");
                        sub.setText("loading".equals(st) ? (e.isEmpty() ? "" : e + "  ·  ") + "Finding the best source…" : e);
                        next.setVisibility(s.optBoolean("hasNext") ? View.VISIBLE : View.GONE);
                        duration[0] = s.optDouble("duration", 0);
                        double t = s.optDouble("time", 0);
                        if (System.currentTimeMillis() > holdUntil[0]) {
                            paused[0] = s.optBoolean("paused");
                            pause.setText(paused[0] ? "▶" : "❚❚");
                            if (!dragging[0] && duration[0] > 0) {
                                bar.setProgress((int) Math.round(1000 * t / duration[0]));
                                times.setText(SendTv.clock(t) + " / " + SendTv.clock(duration[0]));
                            }
                        }
                    }
                });
            }
        };
        d.setOnDismissListener(new DialogInterface.OnDismissListener() {
            @Override
            public void onDismiss(DialogInterface x) {
                open[0] = false;
            }
        });
        d.show();
        poll.run();
    }

    private static SendTv.Done report(final PhoneUi ui) {
        return new SendTv.Done() {
            @Override
            public void done(JSONObject answer, String error) {
                if (error != null) ui.toast(error);
            }
        };
    }

    private static TextView key(Context c, String label) {
        TextView t = PhoneKit.text(c, label, 16, Color.WHITE, true);
        t.setGravity(Gravity.CENTER);
        t.setPadding(dp(c, 14), dp(c, 12), dp(c, 14), dp(c, 12));
        t.setBackground(PhoneKit.pressable(PhoneKit.round(Theme.CARD, dp(c, 10)), dp(c, 10)));
        t.setClickable(true);
        return t;
    }

    private static LinearLayout.LayoutParams keyLp(Context c) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, -2, 1);
        lp.setMargins(dp(c, 4), dp(c, 4), dp(c, 4), dp(c, 4));
        return lp;
    }

    private static View action(Context c, String label, String help, View.OnClickListener click) {
        LinearLayout row = new LinearLayout(c);
        row.setOrientation(LinearLayout.VERTICAL);
        row.setPadding(dp(c, 16), dp(c, 10), dp(c, 16), dp(c, 10));
        row.setBackground(PhoneKit.pressable(null, dp(c, 8)));
        row.setClickable(true);
        row.addView(PhoneKit.text(c, label, 15, Color.WHITE, true));
        row.addView(PhoneKit.text(c, help, 12, Theme.TEXT_DIM, false));
        row.setOnClickListener(click);
        return row;
    }

    private static int dp(Context c, float v) {
        return PhoneKit.dp(c, v);
    }
}
