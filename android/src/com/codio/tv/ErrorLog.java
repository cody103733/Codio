package com.codio.tv;

import android.content.Context;
import android.os.Build;

import java.io.File;
import java.io.FileOutputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import org.json.JSONObject;

/**
 * Codio's error log, the one a person can share (Settings > About > Error log). Every line is cleaned of links, keys
 * and e-mail addresses before it is written (see LOGGING.md, the same rules on every Codio app), so the file never
 * holds a debrid key or an account. Two files of at most 256 KB each: the newest and the one before.
 *
 * Lines come from {@link Log} (Codio's stand-in for android.util.Log: warnings, errors and the "info" lines), the web
 * engine (CodioNative.log) and crashes.
 */
public final class ErrorLog {
    private static final long MAX = 256 * 1024;
    private static final int SHARE_MAX = 160 * 1024;
    private static final ExecutorService WRITER = Executors.newSingleThreadExecutor();
    private static final SimpleDateFormat TIME = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US);

    private static volatile File file, older;
    private static String app = "Codio";
    private static String lastKey;
    private static int repeats;
    private static volatile String shareCode;
    private static volatile long shareCodeAt;

    private ErrorLog() {
    }

    /** Opens the log (more than once is fine) and catches crashes, which are written before the app closes. */
    public static synchronized void init(Context c) {
        if (file != null) return;
        File dir = null;
        try {
            dir = c.getExternalFilesDir(null); // adb pull /sdcard/Android/data/<app>/files/codio-log.txt also works
        } catch (Throwable ignored) {
        }
        if (dir == null || !(dir.isDirectory() || dir.mkdirs())) dir = c.getFilesDir();
        older = new File(dir, "codio-log.1.txt");
        String v = "?";
        try {
            v = c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName;
        } catch (Throwable ignored) {
        }
        app = "Codio " + v + " for " + (BuildConfig.PHONE ? "Android" : "Android TV") + " on " + Build.MANUFACTURER + " " + Build.MODEL
                + ", Android " + Build.VERSION.RELEASE;
        file = new File(dir, "codio-log.txt");
        add('I', "app", "started: " + app);
        final Thread.UncaughtExceptionHandler before = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler(new Thread.UncaughtExceptionHandler() {
            @Override
            public void uncaughtException(Thread t, Throwable e) {
                try {
                    writeNow(line('E', "crash", "on " + t.getName() + ": " + stack(e)));
                } catch (Throwable ignored) {
                }
                if (before != null) before.uncaughtException(t, e);
            }
        });
    }

    /** Adds a line (level E, W or I). Safe from any thread; the file is written in the background. */
    public static void add(char level, String area, String message) {
        if (file == null || message == null) return;
        final String text;
        synchronized (ErrorLog.class) {
            String key = level + area + message;
            if (key.equals(lastKey)) {
                repeats++;
                return;
            }
            StringBuilder b = new StringBuilder();
            if (repeats > 0) b.append(line('I', "log", "the line above came " + repeats + " more time" + (repeats == 1 ? "" : "s")));
            repeats = 0;
            lastKey = key;
            b.append(line(level, area, message));
            text = b.toString();
        }
        WRITER.execute(new Runnable() {
            @Override
            public void run() {
                writeNow(text);
            }
        });
    }

    public static void add(char level, String area, String message, Throwable t) {
        add(level, area, t == null ? message : message + ": " + stack(t));
    }

    private static String line(char level, String area, String message) {
        String time;
        synchronized (TIME) {
            time = TIME.format(new Date());
        }
        return time + " " + level + " " + area + ": " + scrub(message).replace("\n", "\n    ") + "\n";
    }

    private static synchronized void writeNow(String text) {
        File f = file;
        if (f == null) return;
        try {
            if (f.length() > MAX) {
                older.delete();
                f.renameTo(older);
            }
            FileOutputStream out = new FileOutputStream(f, true);
            out.write(text.getBytes(StandardCharsets.UTF_8));
            out.close();
        } catch (Throwable ignored) {
            // nowhere left to report it
        }
    }

    /** The first lines of a stack trace: enough to find the place, short enough to read. */
    static String stack(Throwable t) {
        StringBuilder b = new StringBuilder(String.valueOf(t));
        StackTraceElement[] st = t.getStackTrace();
        for (int i = 0; i < Math.min(8, st.length); i++) b.append("\n  at ").append(st[i]);
        Throwable cause = t.getCause();
        if (cause != null && cause != t) b.append("\ncaused by ").append(cause);
        return b.toString();
    }

    // ------------------------------------------------------------------ cleaning (LOGGING.md)

    /**
     * Takes out anything private: link paths and queries, e-mail addresses, keys, codes of 16+ letters and digits, and
     * internet addresses. Codio's shared core does it (core/src/logclean.rs), the same code on every app.
     */
    public static String scrub(String s) {
        if (s == null) return "";
        try {
            Object r = SharedCore.call("logClean", new JSONObject().put("text", s));
            if (r instanceof String) return (String) r;
        } catch (Throwable ignored) {
            // The core is missing (or still loading: its own "missing" line comes through here).
        }
        // Without the core only plain words are kept: no digits, links, addresses or key=value.
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (!(Character.isLetter(c) || c == ' ' || c == ',' || c == '.' || c == '(' || c == ')' || c == '\'' || c == '-')) {
                return "(line hidden: Codio's core is missing, so it could not be cleaned)";
            }
        }
        return s;
    }

    // ------------------------------------------------------------------ reading and sharing

    /** The log to share: a heading line, then the newest lines (about 160 KB at most). Read off the main thread. */
    public static String text() {
        StringBuilder b = new StringBuilder();
        synchronized (ErrorLog.class) {
            String t;
            synchronized (TIME) {
                t = TIME.format(new Date());
            }
            b.append("Codio error log, ").append(app).append(", shared ").append(t, 0, 16).append("\n");
        }
        String body = read(older) + read(file);
        if (body.length() > SHARE_MAX) {
            body = body.substring(body.length() - SHARE_MAX);
            int nl = body.indexOf('\n');
            if (nl >= 0) body = body.substring(nl + 1);
        }
        if (body.isEmpty()) body = "(nothing logged yet)\n";
        return b.append(body).toString();
    }

    /** How many errors (E lines) the log holds now. */
    public static int errors() {
        String all = read(older) + read(file);
        int n = 0, i = 0;
        while ((i = all.indexOf(" E ", i)) >= 0) {
            n++;
            i += 3;
        }
        return n;
    }

    public static synchronized void clear() {
        if (older != null) older.delete();
        if (file != null) file.delete();
        lastKey = null;
        repeats = 0;
        add('I', "app", "log cleared: " + app);
    }

    private static String read(File f) {
        if (f == null || !f.exists()) return "";
        try {
            RandomAccessFile r = new RandomAccessFile(f, "r");
            long len = Math.min(r.length(), MAX * 2);
            byte[] data = new byte[(int) len];
            r.seek(r.length() - len);
            r.readFully(data);
            r.close();
            return new String(data, StandardCharsets.UTF_8);
        } catch (Throwable e) {
            return "";
        }
    }

    /**
     * A code that lets a browser on the home network read this TV's log for 15 minutes, at
     * http://&lt;tv&gt;:47632/log/&lt;code&gt; (Send to TV's receiver serves it). A new code each time it's asked for.
     */
    public static String newShareCode() {
        shareCode = String.valueOf(100000 + new SecureRandom().nextInt(900000));
        shareCodeAt = System.currentTimeMillis();
        return shareCode;
    }

    public static boolean shareCodeOk(String code) {
        String c = shareCode;
        return c != null && c.equals(code) && System.currentTimeMillis() - shareCodeAt < 15 * 60 * 1000;
    }
}
