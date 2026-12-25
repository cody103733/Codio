package com.codio.tv.ui;

import android.content.ClipboardManager;
import android.content.Context;
import android.content.DialogInterface;
import android.graphics.Color;
import android.os.Handler;
import android.os.Looper;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.text.method.PasswordTransformationMethod;
import android.view.Gravity;
import android.view.View;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Settings, laid out like the iPhone's (the standard for the phones): a grouped list with Playback, Downloads,
 * Languages & subtitles, Account and About. A row's value is red; tap it for the choices and what they do. Rarely
 * changed ones wait behind "More options", and Account, Addons, the TMDB key, the sync passcode and Legal have a page
 * of their own (the same class, showing one of them).
 */
final class PhoneSettings extends PhoneUi.Page {
    private static final int MAIN = 0, ACCOUNT = 1, ADDONS = 2, CAST = 3, SYNC = 4, LEGAL = 5, LOG = 6;

    private final int page;
    /** The page's title and, on some pages, the words under it: the label and help of the row that opened it. */
    private final String title, help;
    /** Sections whose rarely changed settings are showing. */
    private final Set<String> opened = new HashSet<>();
    private LinearLayout list;
    private String sig;
    private EditText keyField;
    private TextView keyStatus;
    private final Handler h = new Handler(Looper.getMainLooper());
    /** Bumped for every key typed, so an older check that answers late is ignored. */
    private int keyCheck = 0;

    PhoneSettings(PhoneUi ui) {
        this(ui, MAIN, Menus.label("tabs", "settings"), "");
    }

    private PhoneSettings(PhoneUi ui, int page, String title, String help) {
        super(ui);
        this.page = page;
        this.title = title;
        this.help = help;
    }

    @Override
    View build() {
        ScrollView sv = new ScrollView(ctx());
        sv.setBackgroundColor(Color.BLACK);
        list = new LinearLayout(ctx());
        list.setOrientation(LinearLayout.VERTICAL);
        list.setPadding(0, 0, 0, dp(24));
        sv.addView(list);
        fill();
        return sv;
    }

    private String signature() {
        return ui.store.profileJson.toString().hashCode() + "|" + ui.store.autoPlay + "|" + Vault.signedIn() + Vault.on() + Vault.problem() + "|" + Vault.busy() + "|" + (CastInfo.key() != null);
    }

    @Override
    void onShow() {
        Vault.listeners.add(syncChanged);
        if (page == ADDONS) {
            AddonHealth.changed = this::fill;
            AddonHealth.checkAll(true);
        }
        refresh();
    }

    @Override
    void onHide() {
        Vault.listeners.remove(syncChanged);
        if (page == ADDONS) AddonHealth.changed = null;
    }

    @Override
    void refresh() {
        // Not while a key is being typed: the page would be drawn anew under the keyboard.
        if (keyField != null && keyField.hasFocus()) return;
        if (!signature().equals(sig)) fill();
    }

    @Override
    void downloadsChanged() {
    }

    @Override
    void coreEvent(String name) {
        refresh();
    }

    private void fill() {
        if (list == null) return;
        sig = signature();
        list.removeAllViews();
        list.addView(ui.largeTitle(title, page != MAIN));
        switch (page) {
            case ACCOUNT:
                account();
                break;
            case ADDONS:
                addAddons(group());
                break;
            case CAST:
                castKey();
                break;
            case SYNC:
                syncPage();
                break;
            case LEGAL:
                legal();
                break;
            case LOG:
                errorLog();
                break;
            default:
                main();
                break;
        }
    }

    private void main() {
        // The sections and rows come from the shared core; each action row keeps what it opens here, found by id.
        String section = null;
        LinearLayout group = null;
        List<Setting> extras = new ArrayList<>();
        for (Setting s : Setting.all()) {
            if (s.kind == Setting.ACTION && !ACTIONS.contains(s.id)) continue;
            if (!s.section.equals(section)) {
                addExtras(group, section, extras);
                header(s.section, section == null);
                section = s.section;
                group = group();
            }
            if (s.kind != Setting.ACTION && !s.applies(ui.store, ui.host.prefs())) continue;
            if (s.extra) extras.add(s);
            else add(group, row(s));
        }
        addExtras(group, section, extras);
        if (section == null) footer("Codio's core didn't list the settings: " + Menus.error);
        TextView ver = PhoneKit.text(ctx(), Menus.text("version").replace("{version}", ui.host.version()), 13, PhoneKit.SECONDARY, PhoneKit.REGULAR);
        ver.setGravity(Gravity.CENTER);
        ver.setPadding(0, dp(20), 0, 0);
        list.addView(ver, new LinearLayout.LayoutParams(-1, -2));
    }

    /** The action rows this app has (any other id from the core is left out). */
    private static final java.util.List<String> ACTIONS = java.util.Arrays.asList("stats", "account", "addons", "sync", "cast", "updates", "errorLog", "legal");

    /** A row of the main page: a choice, or an action with its live value. */
    private View row(final Setting s) {
        if (s.kind != Setting.ACTION) return choiceRow(s);
        switch (s.id) {
            case "stats":
                int y = Stats.thisYear();
                return link(s.label, Stats.hours(Stats.watch(ui.store.libraryEntries(), Store.profileId(), y).ms) + " h in " + y, new Runnable() {
                    @Override
                    public void run() {
                        ui.push(new PhoneStats(ui));
                    }
                });
            case "account":
                String email = Profiles.email(ui.store);
                return pageRow(ACCOUNT, s, email != null ? email : "Sign in");
            case "addons":
                return pageRow(ADDONS, s, String.valueOf(ui.store.addonDescriptors().length()));
            case "sync":
                return pageRow(SYNC, s, !Vault.on() ? "Off" : Vault.problem() == Vault.LOCKED ? "Locked" : "On");
            case "cast":
                return pageRow(CAST, s, CastInfo.key() != null ? "On" : "Off");
            case "updates":
                return button(s.label, Theme.RED, new View.OnClickListener() {
                    @Override
                    public void onClick(View v) {
                        ui.host.checkUpdates();
                    }
                });
            case "errorLog":
                return pageRow(LOG, s, "");
            default:
                return pageRow(LEGAL, s, "");
        }
    }

    /** The end of a section: "More options", and the rarely changed settings above it once it was tapped. */
    private void addExtras(LinearLayout group, final String section, List<Setting> extras) {
        if (extras.isEmpty()) return;
        final boolean open = opened.contains(section);
        if (open) for (Setting s : extras) add(group, row(s));
        add(group, button(Menus.text(open ? "fewer" : "more"), PhoneKit.SECONDARY, new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (open) opened.remove(section);
                else opened.add(section);
                fill();
            }
        }));
        extras.clear();
    }

    private void account() {
        LinearLayout acct = group();
        final String e = Profiles.email(ui.store);
        if (e == null) {
            add(acct, plain("Not signed in", Theme.TEXT_DIM));
            add(acct, button("Sign in", Theme.RED, new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    signIn();
                }
            }));
            footer(help);
            return;
        }
        add(acct, plain(e, Color.WHITE));
        add(acct, button("Profiles", Theme.RED, new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                ui.pickProfile();
            }
        }));
        add(acct, button("Sign out", PhoneKit.DESTRUCTIVE, new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                ui.dialog().setTitle("Sign out?").setMessage("Your downloads stay on this phone.")
                        .setPositiveButton("Sign out", new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface d, int w) {
                                ui.ctx("Logout", null);
                            }
                        }).setNegativeButton("Cancel", null).show();
            }
        }));
    }

    private void castKey() {
        LinearLayout cast = group();
        add(cast, keyRow());
        keyStatus = PhoneKit.text(ctx(), "", 17, Theme.TEXT_DIM, PhoneKit.REGULAR);
        keyStatus.setPadding(dp(16), dp(11), dp(16), dp(11));
        add(cast, keyStatus);
        footer("Actors' photos and For You use TMDB. Paste the free API Key from themoviedb.org (Settings, API). Codio checks it right away. "
                + "With a sync passcode, your other devices get it too.\n\nThis product uses the TMDB API but is not endorsed or certified by TMDB.");
        showKeyStatus(keyField.getText().toString().trim().isEmpty() || CastInfo.key() == null ? KEY_EMPTY : KEY_SAVED, null);
    }

    private void legal() {
        LinearLayout legal = group();
        add(legal, button("Licenses and notices", Theme.RED, new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (!WebLink.open(ctx(), Legal.NOTICE_URL)) android.widget.Toast.makeText(ctx(), "Couldn't open " + Legal.NOTICE_URL, android.widget.Toast.LENGTH_SHORT).show();
            }
        }));
        footer(Legal.TEXT);
    }

    /** Settings > About > Error log: the newest lines, and Share / Copy / Clear. The log is cleaned as it's written. */
    private void errorLog() {
        LinearLayout g = group();
        add(g, button("Share log", Theme.RED, new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                Net.IO.execute(new Runnable() {
                    @Override
                    public void run() {
                        final String text = com.codio.tv.ErrorLog.text();
                        h.post(new Runnable() {
                            @Override
                            public void run() {
                                android.content.Intent send = new android.content.Intent(android.content.Intent.ACTION_SEND);
                                send.setType("text/plain");
                                send.putExtra(android.content.Intent.EXTRA_SUBJECT, "Codio error log");
                                send.putExtra(android.content.Intent.EXTRA_TEXT, text);
                                try {
                                    ctx().startActivity(android.content.Intent.createChooser(send, "Share the error log"));
                                } catch (Exception e) {
                                    android.widget.Toast.makeText(ctx(), "No app here can share text", android.widget.Toast.LENGTH_SHORT).show();
                                }
                            }
                        });
                    }
                });
            }
        }));
        add(g, button("Copy", Theme.RED, new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                Net.IO.execute(new Runnable() {
                    @Override
                    public void run() {
                        final String text = com.codio.tv.ErrorLog.text();
                        h.post(new Runnable() {
                            @Override
                            public void run() {
                                android.content.ClipboardManager cm = (android.content.ClipboardManager) ctx().getSystemService(android.content.Context.CLIPBOARD_SERVICE);
                                if (cm != null) cm.setPrimaryClip(android.content.ClipData.newPlainText("Codio error log", text));
                                android.widget.Toast.makeText(ctx(), "Error log copied", android.widget.Toast.LENGTH_SHORT).show();
                            }
                        });
                    }
                });
            }
        }));
        add(g, button("Clear", PhoneKit.DESTRUCTIVE, new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                com.codio.tv.ErrorLog.clear();
                fill();
            }
        }));
        footer(help);
        final TextView view = PhoneKit.text(ctx(), "Loading…", 11, PhoneKit.SECONDARY, PhoneKit.REGULAR);
        view.setTypeface(android.graphics.Typeface.MONOSPACE);
        view.setTextIsSelectable(true);
        view.setPadding(dp(16), dp(16), dp(16), 0);
        list.addView(view, new LinearLayout.LayoutParams(-1, -2));
        Net.IO.execute(new Runnable() {
            @Override
            public void run() {
                String all = com.codio.tv.ErrorLog.text();
                // The newest 300 lines here, newest first; Share and Copy send all of it.
                String[] lines = all.split("\n");
                StringBuilder b = new StringBuilder();
                for (int i = lines.length - 1; i >= Math.max(1, lines.length - 300); i--) b.append(lines[i]).append('\n');
                final String shown = b.length() == 0 ? "Nothing logged yet." : b.toString();
                h.post(new Runnable() {
                    @Override
                    public void run() {
                        view.setText(shown);
                    }
                });
            }
        });
    }

    // ------------------------------------------------------------------ the grouped list

    private void header(String s, boolean first) {
        TextView t = PhoneKit.text(ctx(), s.toUpperCase(java.util.Locale.ROOT), 13, PhoneKit.SECONDARY, PhoneKit.REGULAR);
        t.setPadding(dp(32), dp(first ? 10 : 24), dp(32), dp(7));
        list.addView(t);
    }

    private void footer(String s) {
        TextView t = PhoneKit.text(ctx(), s, 13, PhoneKit.SECONDARY, PhoneKit.REGULAR);
        t.setPadding(dp(32), dp(7), dp(32), 0);
        list.addView(t);
    }

    private LinearLayout group() {
        LinearLayout g = new LinearLayout(ctx());
        g.setOrientation(LinearLayout.VERTICAL);
        g.setBackground(PhoneKit.round(PhoneKit.GROUPED, dp(10)));
        g.setClipToOutline(true);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.setMargins(dp(16), 0, dp(16), 0);
        list.addView(g, lp);
        return g;
    }

    /** Adds a row, with the thin line above it that the iPhone draws between rows. */
    private void add(LinearLayout group, View row) {
        if (group.getChildCount() > 0) {
            View line = new View(ctx());
            line.setBackgroundColor(PhoneKit.SEPARATOR);
            LinearLayout.LayoutParams ll = new LinearLayout.LayoutParams(-1, Math.max(1, dp(0.5f)));
            ll.leftMargin = dp(16);
            group.addView(line, ll);
        }
        group.addView(row, new LinearLayout.LayoutParams(-1, -2));
    }

    /** A row that opens a page: its name, what it's set to in red, and ›. */
    private View link(String label, String value, final Runnable open) {
        LinearLayout r = new LinearLayout(ctx());
        r.setGravity(Gravity.CENTER_VERTICAL);
        r.setPadding(dp(16), dp(12), dp(16), dp(12));
        r.setBackground(PhoneKit.pressable(null, 0));
        r.addView(PhoneKit.text(ctx(), label, 17, Color.WHITE, PhoneKit.REGULAR));
        TextView v = PhoneKit.text(ctx(), value + "  ›", 17, Theme.RED, PhoneKit.REGULAR);
        v.setGravity(Gravity.END);
        v.setSingleLine(true);
        v.setEllipsize(android.text.TextUtils.TruncateAt.MIDDLE);
        v.setPadding(dp(16), 0, 0, 0);
        r.addView(v, new LinearLayout.LayoutParams(0, -2, 1));
        r.setClickable(true);
        r.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View x) {
                open.run();
            }
        });
        return r;
    }

    private View pageRow(final int to, final Setting s, String value) {
        return link(s.label, value, new Runnable() {
            @Override
            public void run() {
                ui.push(new PhoneSettings(ui, to, s.label, s.help));
            }
        });
    }

    private TextView plain(String text, int color) {
        TextView t = PhoneKit.text(ctx(), text, 17, color, PhoneKit.REGULAR);
        t.setSingleLine(true);
        t.setEllipsize(android.text.TextUtils.TruncateAt.END);
        t.setPadding(dp(16), dp(11), dp(16), dp(11));
        return t;
    }

    private TextView button(String text, int color, View.OnClickListener onClick) {
        TextView t = plain(text, color);
        t.setBackground(PhoneKit.pressable(null, 0));
        t.setClickable(true);
        t.setOnClickListener(onClick);
        return t;
    }

    /** A setting with a fixed list of values: its name and the value in red; tap for the choices and what they do. */
    private View choiceRow(final Setting s) {
        return link(s.label, s.value(ui.store, ui.host.prefs()), new Runnable() {
            @Override
            public void run() {
                LinearLayout top = new LinearLayout(ctx());
                top.setOrientation(LinearLayout.VERTICAL);
                top.setPadding(dp(24), dp(20), dp(24), dp(8));
                top.addView(PhoneKit.text(ctx(), s.label, 19, Color.WHITE, true));
                TextView help = PhoneKit.text(ctx(), s.help, 14, Theme.TEXT_DIM, false);
                help.setPadding(0, dp(6), 0, 0);
                top.addView(help);
                ui.dialog().setCustomTitle(top).setSingleChoiceItems(s.labels, s.index(ui.store, ui.host.prefs()), new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int which) {
                        d.dismiss();
                        if (!s.set(which, ui.store, ui.host)) ui.toast(Menus.text("loading"));
                        fill();
                    }
                }).setNegativeButton("Cancel", null).show();
            }
        });
    }

    // ------------------------------------------------------------------ TMDB key

    private static final int KEY_EMPTY = 0, KEY_CHECKING = 1, KEY_OK = 2, KEY_BAD = 3, KEY_OFFLINE = 4, KEY_SAVED = 5;

    private View keyRow() {
        LinearLayout r = new LinearLayout(ctx());
        r.setGravity(Gravity.CENTER_VERTICAL);
        r.setPadding(dp(16), dp(2), dp(8), dp(2));
        keyField = new EditText(ctx());
        keyField.setHint("TMDB API key");
        keyField.setHintTextColor(PhoneKit.GRAY);
        keyField.setTextColor(Color.WHITE);
        keyField.setTextSize(17);
        keyField.setSingleLine(true);
        keyField.setBackground(null);
        keyField.setPadding(0, dp(9), 0, dp(9));
        keyField.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        keyField.setTransformationMethod(PasswordTransformationMethod.getInstance());
        String k = CastInfo.key();
        if (k != null) keyField.setText(k);
        keyField.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int a, int b, int c) {
            }

            @Override
            public void onTextChanged(CharSequence s, int a, int b, int c) {
            }

            @Override
            public void afterTextChanged(Editable s) {
                scheduleKeyCheck(false);
            }
        });
        r.addView(keyField, new LinearLayout.LayoutParams(0, -2, 1));
        TextView paste = PhoneKit.link(ctx(), "Paste", Theme.RED);
        paste.setPadding(dp(8), dp(8), dp(8), dp(8));
        paste.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                ClipboardManager cm = (ClipboardManager) ctx().getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null && cm.getPrimaryClip() != null && cm.getPrimaryClip().getItemCount() > 0) {
                    CharSequence t = cm.getPrimaryClip().getItemAt(0).coerceToText(ctx());
                    if (t != null) keyField.setText(t.toString().trim());
                }
            }
        });
        r.addView(paste);
        final TextView get = PhoneKit.link(ctx(), "Get a key", Theme.RED);
        get.setPadding(dp(8), dp(8), dp(8), dp(8));
        get.setVisibility(k == null || k.isEmpty() ? View.VISIBLE : View.GONE);
        get.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (!WebLink.open(ctx(), WebLink.TMDB_KEY)) android.widget.Toast.makeText(ctx(), "Couldn't open " + WebLink.TMDB_KEY, android.widget.Toast.LENGTH_SHORT).show();
            }
        });
        keyField.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int a, int b, int c) {
            }

            @Override
            public void onTextChanged(CharSequence s, int a, int b, int c) {
            }

            @Override
            public void afterTextChanged(Editable s) {
                get.setVisibility(s.toString().trim().isEmpty() ? View.VISIBLE : View.GONE);
            }
        });
        r.addView(get);
        return r;
    }

    private void showKeyStatus(int st, String why) {
        if (keyStatus == null) return;
        switch (st) {
            case KEY_CHECKING:
                keyStatus.setText("Checking the key…");
                keyStatus.setTextColor(Theme.TEXT_DIM);
                keyStatus.setOnClickListener(null);
                break;
            case KEY_OK:
            case KEY_SAVED:
                keyStatus.setText("✔  Key works. Cast photos are on.");
                keyStatus.setTextColor(0xFF30D158);
                keyStatus.setOnClickListener(null);
                break;
            case KEY_BAD:
                keyStatus.setText("✖  " + why);
                keyStatus.setTextColor(Theme.RED);
                keyStatus.setOnClickListener(null);
                break;
            case KEY_OFFLINE:
                keyStatus.setText("Couldn't reach TMDB to check it.  Retry");
                keyStatus.setTextColor(0xFFFF9F0A);
                keyStatus.setOnClickListener(new View.OnClickListener() {
                    @Override
                    public void onClick(View v) {
                        scheduleKeyCheck(true);
                    }
                });
                break;
            default:
                keyStatus.setText("No key yet");
                keyStatus.setTextColor(Theme.TEXT_DIM);
                keyStatus.setOnClickListener(null);
                break;
        }
    }

    private void scheduleKeyCheck(boolean now) {
        final int id = ++keyCheck;
        final String k = keyField.getText().toString().trim();
        if (k.isEmpty()) {
            CastInfo.saveKey(ui.host.prefs(), ui.store, "");
            showKeyStatus(KEY_EMPTY, null);
            return;
        }
        if (k.length() > 60) {
            showKeyStatus(KEY_BAD, "That's the long Read Access Token. Paste the shorter API Key instead.");
            return;
        }
        if (!CastInfo.looksLikeKey(k)) {
            showKeyStatus(KEY_BAD, "That doesn't look like a TMDB API Key (32 letters and numbers).");
            return;
        }
        showKeyStatus(KEY_CHECKING, null);
        h.postDelayed(new Runnable() {
            @Override
            public void run() {
                if (id != keyCheck) return;
                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        int code = 0;
                        try {
                            java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL("https://api.themoviedb.org/3/configuration?api_key=" + k).openConnection();
                            c.setConnectTimeout(8000);
                            c.setReadTimeout(8000);
                            code = c.getResponseCode();
                            c.disconnect();
                        } catch (Exception ignored) {
                        }
                        final int result = code == 200 ? KEY_OK : code == 401 ? KEY_BAD : KEY_OFFLINE;
                        h.post(new Runnable() {
                            @Override
                            public void run() {
                                if (id != keyCheck) return;
                                if (result != KEY_BAD) CastInfo.saveKey(ui.host.prefs(), ui.store, k);
                                showKeyStatus(result, "TMDB says this key isn't valid.");
                            }
                        });
                    }
                }, "codio-tmdb-check").start();
            }
        }, now ? 0 : 600);
    }

    // ------------------------------------------------------------------ sync passcode (ui/Vault)

    private final Runnable syncChanged = new Runnable() {
        @Override
        public void run() {
            refresh();
        }
    };

    private void syncPage() {
        LinearLayout g = group();
        TextView syncStatus = plain(Vault.busy() ? "Syncing…" : Vault.detail(), Theme.TEXT_DIM);
        syncStatus.setSingleLine(false);
        add(g, syncStatus);
        if (Vault.signedIn()) {
            if (!Vault.on()) {
                add(g, button("Set sync passcode", Theme.RED, passcodeClick("Sync passcode", "Enter the passcode you set on another device, or pick a new one. It can't be recovered, so remember it.", 0)));
            } else if (Vault.problem() == Vault.LOCKED) {
                add(g, button("Enter the new passcode", Theme.RED, passcodeClick("New sync passcode", "The passcode was changed on another device.", 0)));
                add(g, button("Start over with a new passcode", Theme.RED, passcodeClick("Start over", "Replaces the synced settings with this phone's, locked with the new passcode. Your other devices then ask for it.", 2)));
            } else {
                add(g, button("Sync now", Theme.RED, new View.OnClickListener() {
                    @Override
                    public void onClick(View v) {
                        Vault.maybeSync(true);
                    }
                }));
                add(g, button("Change passcode", Theme.RED, passcodeClick("New sync passcode", "Your other devices will ask for the new one.", 1)));
            }
            if (Vault.on()) {
                add(g, button("Turn off on this phone", PhoneKit.DESTRUCTIVE, new View.OnClickListener() {
                    @Override
                    public void onClick(View v) {
                        Vault.turnOff();
                        fill();
                    }
                }));
            }
        }
        footer(help);
    }

    /** kind 0 = turn on / unlock, 1 = change, 2 = start over. */
    private View.OnClickListener passcodeClick(final String title, final String message, final int kind) {
        return new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                final EditText pass = field("At least " + Vault.MIN_PASSCODE + " characters", InputType.TYPE_TEXT_VARIATION_PASSWORD);
                ui.dialog().setTitle(title).setMessage(message).setView(boxed(pass))
                        .setPositiveButton(kind == 1 ? "Change" : kind == 2 ? "Start over" : "Unlock", new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface d, int w) {
                                String p = pass.getText().toString();
                                if (p.trim().isEmpty()) return;
                                ui.toast(kind == 1 ? "Changing passcode…" : "Unlocking…");
                                Vault.Done done = new Vault.Done() {
                                    @Override
                                    public void done(String error) {
                                        if (error != null) ui.toast(error);
                                        else ui.toast(kind == 0 ? "Sync is on" : kind == 1 ? "Passcode changed" : "Started over with the new passcode");
                                        fill();
                                    }
                                };
                                if (kind == 0) Vault.setPasscode(p, done);
                                else if (kind == 1) Vault.changePasscode(p, done);
                                else Vault.startOver(p, done);
                            }
                        }).setNegativeButton("Cancel", null).show();
            }
        };
    }

    // ------------------------------------------------------------------ dialogs

    /** A one-line text field for a dialog; variation is an InputType.TYPE_TEXT_VARIATION_* (or flag). */
    private EditText field(String hint, int variation) {
        EditText t = new EditText(ctx());
        t.setHint(hint);
        t.setSingleLine(true);
        t.setTextColor(Color.WHITE);
        t.setHintTextColor(Theme.TEXT_FAINT);
        t.setInputType(InputType.TYPE_CLASS_TEXT | variation);
        return t;
    }

    private LinearLayout boxed(View... fields) {
        LinearLayout box = new LinearLayout(ctx());
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(20), dp(8), dp(20), 0);
        for (View f : fields) box.addView(f, new LinearLayout.LayoutParams(-1, -2));
        return box;
    }

    private void signIn() {
        final EditText email = field("Email", InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        final EditText pass = field("Password", InputType.TYPE_TEXT_VARIATION_PASSWORD);
        ui.dialog().setTitle("Sign in").setMessage("Your Stremio account (addons and library sync).").setView(boxed(email, pass))
                .setPositiveButton("Sign in", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int w) {
                        String em = email.getText().toString().trim(), pw = pass.getText().toString();
                        if (em.isEmpty() || pw.isEmpty()) return;
                        ui.ctx("Authenticate", Core.login(em, pw));
                        ui.toast("Signing in…");
                    }
                }).setNegativeButton("Cancel", null).show();
    }

    // ------------------------------------------------------------------ addons

    private void addAddons(LinearLayout group) {
        JSONArray a = ui.store.addonDescriptors();
        for (int i = 0; i < a.length(); i++) {
            final JSONObject d = a.optJSONObject(i);
            if (d == null) continue;
            JSONObject m = d.optJSONObject("manifest");
            final String name = m != null ? m.optString("name", "Addon") : "Addon";
            final boolean prot = AddonKit.isProtected(d);
            String desc = m != null ? m.optString("description", "") : "";
            LinearLayout r = new LinearLayout(ctx());
            r.setGravity(Gravity.CENTER_VERTICAL);
            r.setPadding(dp(16), dp(10), dp(16), dp(10));
            LinearLayout t = new LinearLayout(ctx());
            t.setOrientation(LinearLayout.VERTICAL);
            t.addView(PhoneKit.text(ctx(), name, 17, Color.WHITE, PhoneKit.REGULAR));
            if (!desc.isEmpty()) {
                TextView dv = PhoneKit.text(ctx(), desc, 12, Theme.TEXT_DIM, PhoneKit.REGULAR);
                dv.setMaxLines(2);
                dv.setEllipsize(android.text.TextUtils.TruncateAt.END);
                dv.setPadding(0, dp(2), 0, 0);
                t.addView(dv);
            }
            String out = AddonHealth.text(d.optString("transportUrl"));
            if (out != null) {
                TextView ov = PhoneKit.text(ctx(), out, 12, Theme.RED_SOFT, PhoneKit.REGULAR);
                ov.setPadding(0, dp(2), 0, 0);
                t.addView(ov);
            }
            r.addView(t, new LinearLayout.LayoutParams(0, -2, 1));
            if (prot) {
                TextView b = PhoneKit.text(ctx(), "Built in", 12, Theme.TEXT_DIM, PhoneKit.REGULAR);
                b.setPadding(dp(10), 0, 0, 0);
                r.addView(b);
            } else {
                TextView rm = PhoneKit.link(ctx(), "Remove", PhoneKit.DESTRUCTIVE);
                rm.setPadding(dp(10), dp(6), dp(2), dp(6));
                rm.setOnClickListener(new View.OnClickListener() {
                    @Override
                    public void onClick(View v) {
                        ui.dialog().setTitle("Remove " + name + "?")
                                .setPositiveButton("Remove", new DialogInterface.OnClickListener() {
                                    @Override
                                    public void onClick(DialogInterface dd, int w) {
                                        AddonKit.uninstall(ui.store, ui.host, d);
                                        fill();
                                    }
                                }).setNegativeButton("Cancel", null).show();
                    }
                });
                r.addView(rm);
            }
            add(group, r);
        }
        add(group, button("Add an addon", Theme.RED, new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                addLink();
            }
        }));
    }

    private void addLink() {
        final EditText t = field("Addon link", InputType.TYPE_TEXT_VARIATION_URI);
        ui.dialog().setTitle("Add an addon").setMessage("Paste the addon's link (it ends in manifest.json).").setView(boxed(t))
                .setPositiveButton("Install", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int w) {
                        String text = t.getText().toString().trim();
                        if (text.isEmpty()) return;
                        final String url = AddonKit.manifestUrl(text);
                        ui.toast(AddonKit.CHECKING);
                        AddonKit.fetch(url, new AddonKit.Done() {
                            @Override
                            public void done(JSONObject desc) {
                                String problem = desc == null ? AddonKit.NOT_AN_ADDON : ui.store.isInstalled(url) ? AddonKit.ALREADY
                                        : AddonKit.needsSetup(desc) ? AddonKit.NEEDS_SETUP : null;
                                if (problem != null) {
                                    ui.toast(problem);
                                    return;
                                }
                                AddonKit.install(ui.store, ui.host, desc);
                                fill();
                            }
                        });
                    }
                }).setNegativeButton("Cancel", null).show();
    }
}
