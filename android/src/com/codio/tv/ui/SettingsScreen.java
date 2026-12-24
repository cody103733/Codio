package com.codio.tv.ui;

import android.graphics.Canvas;
import android.graphics.RectF;
import android.os.SystemClock;
import android.view.KeyEvent;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Settings, in sections: Up/Down move, Left/Right change a value, the panel on the right explains the focused one. */
final class SettingsScreen extends Screen {
    private static final float LIST_X = TvView.MARGIN, LIST_Y = 190, ROW_H = 78, HEAD_H = 84, LIST_W = 1060;

    private abstract class Item {
        final String label, help;
        /** Under "More options" at the end of its section. */
        boolean extra;

        Item(String label, String help) {
            this.label = label;
            this.help = help;
        }

        /** A row as the core lists it: its words, and whether it waits under "More options". */
        Item(Setting s) {
            this(s.label, s.help);
            extra = s.extra;
        }

        abstract String value();

        String help() {
            return help;
        }

        /** False while the row has nothing to do (it isn't listed then). */
        boolean applies() {
            return true;
        }

        /** Left (-1) or Right (1) on a row that cycles through values. */
        void change(int dir) {}

        void ok() {
            change(1);
        }

        boolean cycles() {
            return false;
        }
    }

    /** One of the shared choice settings (see Setting). */
    private final class Choice extends Item {
        final Setting s;

        Choice(Setting s) {
            super(s);
            this.s = s;
        }

        @Override
        boolean applies() {
            return s.applies(tv.store, tv.host.prefs());
        }

        @Override
        String value() {
            return s.value(tv.store, tv.host.prefs());
        }

        @Override
        void change(int dir) {
            if (!s.set(s.stepped(tv.store, tv.host.prefs(), dir), tv.store, tv.host)) tv.toast(Menus.text("loading"));
            arrange();
        }

        @Override
        void ok() {
            if (!s.slider) change(1);
        }

        @Override
        boolean cycles() {
            return true;
        }
    }

    /** The last row of a section with extra rows: shows or hides them. */
    private final class More extends Item {
        final String section;

        More(String section, String help) {
            super(Menus.text(opened.contains(section) ? "fewer" : "more"), help);
            this.section = section;
        }

        @Override
        String value() {
            return "";
        }

        @Override
        void ok() {
            int at = focus;
            boolean open = !opened.remove(section);
            if (open) opened.add(section);
            arrange();
            // The rows come in where this one was: go on from the first of them.
            if (open) focus = at;
        }
    }

    /** Sign in / sign out. */
    private final class Account extends Item {
        private long confirmUntil;

        Account(Setting s) {
            super(s);
        }

        @Override
        String value() {
            String e = Profiles.email(tv.store);
            if (e == null) return "Not signed in · Sign in";
            if (SystemClock.uptimeMillis() < confirmUntil) return "Press OK again to sign out";
            return e;
        }

        @Override
        void ok() {
            if (Profiles.email(tv.store) == null) {
                signIn();
                return;
            }
            long now = SystemClock.uptimeMillis();
            if (now < confirmUntil) {
                confirmUntil = 0;
                tv.ctx("Logout", null);
            } else {
                confirmUntil = now + 4000;
            }
        }
    }

    private void signIn() {
        tv.push(new TextEntryScreen(tv, "Sign in: email", null, null, false, new TextEntryScreen.Done() {
            @Override
            public void done(final String email) {
                if (email.isEmpty()) return;
                tv.push(new TextEntryScreen(tv, "Sign in: password", email, null, true, new TextEntryScreen.Done() {
                    @Override
                    public void done(String password) {
                        if (password.isEmpty()) return;
                        tv.ctx("Authenticate", Core.login(email, password));
                        tv.toast("Signing in…");
                    }
                }));
            }
        }));
    }

    // ------------------------------------------------------------------ sync passcode (ui/Vault)

    private final Runnable syncChanged = new Runnable() {
        @Override
        public void run() {
            arrange();
            tv.kick();
        }
    };

    private Item syncRow(Setting s) {
        return new Item(s) {
            @Override
            String value() {
                return Vault.label();
            }

            @Override
            String help() {
                return Vault.detail() + "\n\n" + help + (Vault.on() && Vault.problem() != Vault.LOCKED ? "\n\nPress OK to sync now." : "");
            }

            @Override
            void ok() {
                if (!Vault.signedIn()) {
                    tv.toast("Sign in first");
                } else if (!Vault.on() || Vault.problem() == Vault.LOCKED) {
                    askPasscode(Vault.on() ? "New sync passcode" : "Sync passcode", Vault.on() ? "The one set on your other device" : "Same as on your other devices, or a new one", 0);
                } else {
                    Vault.maybeSync(true);
                    tv.toast("Syncing…");
                }
            }
        };
    }

    private Item changeSyncRow(Setting s) {
        return new Item(s) {
            private int action;
            private long confirmUntil;
            @Override
            boolean applies() {
                return Vault.on();
            }

            private final String[] names = {"Change passcode", "Start over", "Turn off on this TV"};

            @Override
            String value() {
                if (action == 2 && SystemClock.uptimeMillis() < confirmUntil) return "Press OK again to turn off";
                return names[action];
            }

            @Override
            boolean cycles() {
                return true;
            }

            @Override
            void change(int dir) {
                action = (action + dir + names.length) % names.length;
                confirmUntil = 0;
            }

            @Override
            void ok() {
                if (action == 0) askPasscode("New sync passcode", "At least " + Vault.MIN_PASSCODE + " characters", 1);
                else if (action == 1) askPasscode("Start over: new sync passcode", "Replaces the synced settings with this TV's", 2);
                else {
                    long now = SystemClock.uptimeMillis();
                    if (now < confirmUntil) {
                        confirmUntil = 0;
                        Vault.turnOff();
                        arrange();
                        tv.toast("Sync is off on this TV");
                    } else {
                        confirmUntil = now + 4000;
                    }
                }
            }
        };
    }

    /** kind 0 = turn on / unlock, 1 = change, 2 = start over. */
    private void askPasscode(String title, String hint, final int kind) {
        tv.push(new TextEntryScreen(tv, title, hint, null, true, new TextEntryScreen.Done() {
            @Override
            public void done(String text) {
                if (text.trim().isEmpty()) return;
                tv.toast(kind == 1 ? "Changing passcode…" : "Unlocking…");
                Vault.Done done = new Vault.Done() {
                    @Override
                    public void done(String error) {
                        if (error != null) tv.toast(error);
                        else tv.toast(kind == 0 ? "Sync is on" : kind == 1 ? "Passcode changed. Your other devices will ask for it." : "Started over with the new passcode");
                        tv.kick();
                    }
                };
                if (kind == 0) Vault.setPasscode(text, done);
                else if (kind == 1) Vault.changePasscode(text, done);
                else Vault.startOver(text, done);
            }
        }));
    }

    private final NavBar nav;
    /** Every section heading (String) and the items under it, and the ones listed now. */
    private final List<Object> all = new ArrayList<>(), rows = new ArrayList<>();
    /** Sections whose extra rows are showing. */
    private final Set<String> opened = new HashSet<>();
    private float[] tops;
    private float height;
    private int focus;
    private boolean navFocused = false;
    private final Smooth scroll = new Smooth(0.1f, 0.4f);
    private final RectF r = new RectF();

    SettingsScreen(TvView tv) {
        super(tv);
        nav = new NavBar(tv, NavBar.SETTINGS);
        // The sections and rows come from the shared core; each action row keeps its handler here, found by id.
        String section = null;
        for (Setting s : Setting.all()) {
            Item it = s.kind == Setting.ACTION ? action(s) : new Choice(s);
            if (it == null) continue;
            if (!s.section.equals(section)) all.add(section = s.section);
            all.add(it);
        }
        if (all.isEmpty()) {
            all.add(new Item("Settings didn't load", "Codio's core didn't list the settings: " + Menus.error) {
                @Override
                String value() {
                    return "";
                }
            });
        }
        arrange();
        focus = next(-1, 1);
    }

    /** The row for an action id, with its live value and what OK does; null for one this app doesn't have. */
    private Item action(Setting s) {
        switch (s.id) {
            case "stats":
                return new Item(s) {
                    private String cached;
                    private long at;

                    @Override
                    String value() {
                        long now = SystemClock.uptimeMillis();
                        if (cached == null || now - at > 5000) {
                            int y = Stats.thisYear();
                            cached = Stats.hours(Stats.watch(SettingsScreen.this.tv.store.libraryEntries(), Store.profileId(), y).ms) + " h in " + y + "  ›";
                            at = now;
                        }
                        return cached;
                    }

                    @Override
                    void ok() {
                        SettingsScreen.this.tv.push(new StatsScreen(SettingsScreen.this.tv));
                    }
                };
            case "addons":
                return new Item(s) {
                    @Override
                    String value() {
                        return "›";
                    }

                    @Override
                    void ok() {
                        SettingsScreen.this.tv.push(new AddonsScreen(SettingsScreen.this.tv));
                    }
                };
            case "account":
                return new Account(s);
            case "profiles":
                return new Item(s) {
                    @Override
                    String value() {
                        JSONObject p = Profiles.current(SettingsScreen.this.tv.store, SettingsScreen.this.tv.host.prefs());
                        return p != null ? Profiles.name(p) + "  ›" : "Sign in first";
                    }

                    @Override
                    void ok() {
                        SettingsScreen.this.tv.push(new ProfilesScreen(SettingsScreen.this.tv));
                    }
                };
            case "cast":
                return new Item(s) {
                    @Override
                    String value() {
                        return CastInfo.key() != null ? "Key saved" : "Add key";
                    }

                    @Override
                    void ok() {
                        final TvView tv = SettingsScreen.this.tv;
                        tv.push(new TextEntryScreen(tv, "TMDB API key", "32 letters and numbers", CastInfo.key(), false, new TextEntryScreen.Done() {
                            @Override
                            public void done(String text) {
                                String k = text.trim();
                                if (!k.isEmpty() && !CastInfo.looksLikeKey(k)) {
                                    tv.toast(CastInfo.BAD_KEY);
                                    return;
                                }
                                CastInfo.saveKey(tv.host.prefs(), tv.store, k);
                                tv.toast(k.isEmpty() ? "TMDB key removed" : "TMDB key saved");
                            }
                        }));
                    }
                };
            case "getTmdbKey":
                return new Item(s) {
                    @Override
                    boolean applies() {
                        return CastInfo.key() == null;
                    }

                    @Override
                    String value() {
                        return "Open  ›";
                    }

                    @Override
                    void ok() {
                        WebLink.openOnTv(SettingsScreen.this.tv, WebLink.TMDB_KEY);
                    }
                };
            case "sync":
                return syncRow(s);
            case "changeSync":
                return changeSyncRow(s);
            case "send":
                return new Item(s) {
                    @Override
                    String value() {
                        return SendReceiver.describe(SettingsScreen.this.tv.getContext());
                    }

                    @Override
                    void ok() {
                        TvView tv = SettingsScreen.this.tv;
                        boolean on = !SendReceiver.enabled(tv.getContext());
                        tv.host.prefs().edit().putBoolean("send_receiver", on).apply();
                        tv.host.sendToTvChanged();
                        tv.toast(on ? "Phones can send to this TV" : "Send to TV is off");
                    }
                };
            case "updates":
                return new Item(s) {
                    @Override
                    String value() {
                        return "Check now";
                    }

                    @Override
                    void ok() {
                        SettingsScreen.this.tv.host.checkUpdates();
                    }
                };
            case "errorLog":
                return new Item(s) {
                    private String link;

                    @Override
                    String value() {
                        return link != null ? link : "Get address";
                    }

                    @Override
                    String help() {
                        return link == null ? help : "Open " + link + " in a browser on a phone or computer on the same Wi-Fi to see this TV's log. "
                                + "The address works for 15 minutes. Press OK again for a new one.";
                    }

                    @Override
                    void ok() {
                        String at = SendReceiver.address();
                        if (at == null) {
                            SettingsScreen.this.tv.toast(SendReceiver.enabled(SettingsScreen.this.tv.getContext())
                                    ? "This TV isn't on a home network right now" : "Switch on Send to TV first: it shares the log");
                            return;
                        }
                        link = at + "/log/" + com.codio.tv.ErrorLog.newShareCode();
                        SettingsScreen.this.tv.invalidate();
                    }
                };
            case "clearErrorLog":
                return new Item(s) {
                    @Override
                    String value() {
                        return "Clear";
                    }

                    @Override
                    void ok() {
                        com.codio.tv.ErrorLog.clear();
                        SettingsScreen.this.tv.toast("Error log cleared");
                    }
                };
            case "legal":
                return new Item(s) {
                    @Override
                    String value() {
                        return "›";
                    }

                    @Override
                    void ok() {
                        WebLink.openOnTv(SettingsScreen.this.tv, Legal.NOTICE_URL);
                    }
                };
            default:
                return null;
        }
    }

    /** Lists the rows that apply now, each section's extra ones only once asked for. */
    private void arrange() {
        Object was = focus < rows.size() ? rows.get(focus) : null;
        rows.clear();
        String section = null;
        List<Item> extras = new ArrayList<>();
        for (Object o : all) {
            if (!(o instanceof Item)) {
                addExtras(section, extras);
                section = (String) o;
                rows.add(o);
            } else if (((Item) o).applies()) {
                if (((Item) o).extra) extras.add((Item) o);
                else rows.add(o);
            }
        }
        addExtras(section, extras);
        for (int i = 0; i < rows.size(); i++) {
            Object o = rows.get(i);
            if (o == was || o instanceof More && was instanceof More && ((More) o).section.equals(((More) was).section)) focus = i;
        }
        if (focus >= rows.size() || !(rows.get(focus) instanceof Item)) focus = next(Math.min(focus, rows.size()), -1);
        tops = new float[rows.size()];
        float y = 0;
        for (int i = 0; i < rows.size(); i++) {
            tops[i] = y;
            y += rows.get(i) instanceof Item ? ROW_H : HEAD_H;
        }
        height = y;
    }

    private void addExtras(String section, List<Item> extras) {
        if (extras.isEmpty()) return;
        StringBuilder names = new StringBuilder();
        for (Item it : extras) names.append(names.length() > 0 ? ", " : "").append(it.label);
        boolean open = opened.contains(section);
        if (open) rows.addAll(extras);
        rows.add(new More(section, open ? Menus.text("fewerHelp") : Menus.text("moreHelp").replace("{names}", names)));
        extras.clear();
    }

    /** The next item from index i in direction dir, skipping headings; i itself when there is none. */
    private int next(int i, int dir) {
        for (int n = i + dir; n >= 0 && n < rows.size(); n += dir) if (rows.get(n) instanceof Item) return n;
        return i;
    }

    private Item focused() {
        return (Item) rows.get(focus);
    }

    @Override
    void onShow() {
        nav.focus = nav.current;
        arrange();
        Vault.listeners.add(syncChanged);
    }

    @Override
    void onHide() {
        Vault.listeners.remove(syncChanged);
    }

    @Override
    void draw(Canvas c, float dt) {
        c.drawColor(Theme.BG);
        float visible = TvView.H - LIST_Y;
        // The focused row stays about two thirds of the way down, the section heading above the first row in view.
        scroll.to(Math.max(0, Math.min(height - visible + 40, tops[focus] - visible * 0.62f)));
        float sy = step(scroll, dt);
        c.save();
        c.clipRect(0, LIST_Y - 20, TvView.W, TvView.H);
        // Grouped like the iPhone's Settings: grey capitals over each section, its rows on one dark rounded card with
        // thin lines between them, the values in red. The focused row turns white.
        for (int i = 0; i < rows.size(); i++) {
            float y = LIST_Y + tops[i] - sy;
            Object o = rows.get(i);
            if (!(o instanceof Item)) {
                int j = i + 1;
                while (j < rows.size() && rows.get(j) instanceof Item) j++;
                float gy = LIST_Y + tops[Math.min(i + 1, rows.size() - 1)] - sy, gb = LIST_Y + tops[j - 1] - sy + ROW_H;
                if (gb < LIST_Y - 20 || y > TvView.H) continue;
                tv.tSmall.setColor(PhoneKit.SECONDARY);
                c.drawText(((String) o).toUpperCase(java.util.Locale.ROOT), LIST_X + 30, gy - 16, tv.tSmall);
                tv.tSmall.setColor(Theme.TEXT_DIM);
                if (j > i + 1) {
                    r.set(LIST_X, gy, LIST_X + LIST_W, gb);
                    tv.fill.setColor(PhoneKit.GROUPED);
                    c.drawRoundRect(r, 14, 14, tv.fill);
                }
                continue;
            }
            if (y > TvView.H || y + ROW_H < LIST_Y - 20) continue;
            Item it = (Item) o;
            boolean f = !navFocused && i == focus;
            if (i > 0 && rows.get(i - 1) instanceof Item) {
                tv.fill.setColor(PhoneKit.SEPARATOR);
                c.drawRect(LIST_X + 30, y, LIST_X + LIST_W, y + 1.5f, tv.fill);
            }
            if (f) {
                r.set(LIST_X, y, LIST_X + LIST_W, y + ROW_H);
                tv.fill.setColor(Theme.FOCUS);
                c.drawRoundRect(r, 14, 14, tv.fill);
            }
            tv.tLabel.setColor(f ? Theme.ON_FOCUS : it instanceof More ? PhoneKit.SECONDARY : Theme.TEXT);
            // Regular weight, like the iPhone's settings rows.
            tv.tLabel.setTypeface(tv.regular);
            tv.tNav.setTypeface(tv.regular);
            c.drawText(it.label, LIST_X + 30, y + 49, tv.tLabel);
            String v = it.value();
            tv.tNav.setColor(f ? Theme.ON_FOCUS_DIM : Theme.RED);
            float vw = tv.tNav.measureText(v);
            float vx = LIST_X + LIST_W - 30 - vw - (f && it.cycles() ? 30 : 0);
            c.drawText(v, vx, y + 49, tv.tNav);
            if (f && it.cycles()) {
                c.drawText("\u2039", vx - 30, y + 49, tv.tNav);
                c.drawText("\u203A", LIST_X + LIST_W - 40, y + 49, tv.tNav);
            }
            tv.tLabel.setTypeface(tv.bold);
            tv.tNav.setTypeface(tv.bold);
        }
        c.restore();
        tv.tLabel.setColor(Theme.TEXT);
        tv.tNav.setColor(Theme.TEXT_DIM);
        float hx = LIST_X + LIST_W + 70;
        if (!navFocused) {
            Item it = focused();
            c.drawText(it.label, hx, LIST_Y + 44, tv.tLabel);
            tv.drawWrapped(c, it.help(), tv.tBody, hx, LIST_Y + 70, TvView.W - hx - TvView.MARGIN, 8);
        }
        c.drawText(Menus.text("version").replace("{version}", tv.host.version()), hx, TvView.H - 60, tv.tSmall);
        nav.draw(c, navFocused);
    }

    @Override
    boolean key(int k, KeyEvent e) {
        if (navFocused) {
            if (k == TvView.DOWN) {
                navFocused = false;
                return true;
            }
            return nav.key(k);
        }
        Item it = focused();
        switch (k) {
            case TvView.UP: {
                int n = next(focus, -1);
                if (n != focus) focus = n;
                else {
                    navFocused = true;
                    nav.focus = nav.current;
                }
                return true;
            }
            case TvView.DOWN:
                focus = next(focus, 1);
                return true;
            case TvView.LEFT:
                if (it.cycles()) it.change(-1);
                return true;
            case TvView.RIGHT:
                if (it.cycles()) it.change(1);
                return true;
            case TvView.OK:
                it.ok();
                return true;
            default:
                return false;
        }
    }

    @Override
    boolean back() {
        if (!navFocused) {
            navFocused = true;
            nav.focus = nav.current;
            return true;
        }
        return false;
    }
}
