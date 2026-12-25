package com.codio.tv.ui;

import android.content.Context;
import android.net.ConnectivityManager;

import com.codio.tv.BuildConfig;
import com.codio.tv.Log;
import com.codio.tv.SharedCore;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * The movie data and the small search model behind For You, More like this and searching by topic (titles/README.md),
 * and the music data behind music by mood (tunes/): files from Codio's GitHub page, kept on the device and opened by the shared core. Looks for newer ones once a
 * week, on phones only on Wi-Fi.
 */
public final class MovieData {
    private static final String BASE = "https://github.com/cody103733/Codio/releases/download/movie-data/";
    private static final long WEEK = 7L * 24 * 3600 * 1000;
    /** "tunes" comes along when the list has it. */
    private static final String[] KINDS = {"titles", "model", "tunes"};

    private MovieData() {}

    /** Opens what is there and fetches what is new, in the background. */
    public static void start(final Context context) {
        final Context app = context.getApplicationContext();
        Thread t = new Thread(() -> {
            try {
                run(app);
            } catch (Exception e) {
                Log.w("data", "movie data: " + e);
            }
        }, "codio-movie-data");
        t.setPriority(Thread.MIN_PRIORITY);
        t.start();
    }

    private static void run(Context app) throws Exception {
        File dir = new File(app.getFilesDir(), "movie-data"), list = new File(dir, "titles.json");
        dir.mkdirs();
        boolean all = true;
        for (String kind : KINDS) {
            File f = newest(dir, kind);
            boolean good = f != null && open(kind, f);
            // Without music data there is nothing to fetch before the list is looked at again.
            if (!kind.equals("tunes") || f != null) all &= good;
        }
        if (all && Math.abs(System.currentTimeMillis() - list.lastModified()) < WEEK) return;
        ConnectivityManager net = (ConnectivityManager) app.getSystemService(Context.CONNECTIVITY_SERVICE);
        if (BuildConfig.PHONE && net != null && net.isActiveNetworkMetered()) return;
        // The first screens go first: this is a big download for a TV that is just starting.
        Thread.sleep(all ? 60000 : 8000);
        byte[] about = Net.getBytes(BASE + "titles.json", 20000, false);
        JSONObject o = new JSONObject(new String(about, "UTF-8"));
        for (String kind : KINDS) {
            JSONObject want = o.optJSONObject(kind);
            if (want == null) continue;
            String name = want.getString("file");
            if (!name.matches("[\\w-]+\\.bin")) throw new IOException("odd file name " + name);
            File f = new File(dir, name);
            if (f.exists()) continue;
            fetch(BASE + name, f, want.getLong("size"));
            if (!open(kind, f)) {
                f.delete();
                throw new IOException(name + " can't be read");
            }
            // The core has the new one open; what is left of the old one goes.
            File[] old = dir.listFiles((d, n) -> n.startsWith(kind + "-") && !n.equals(name));
            if (old != null) for (File x : old) x.delete();
        }
        try (FileOutputStream out = new FileOutputStream(list)) {
            out.write(about);
        }
    }

    private static File newest(File dir, String kind) {
        File best = null;
        File[] all = dir.listFiles((d, n) -> n.startsWith(kind + "-") && n.endsWith(".bin"));
        if (all != null) for (File f : all) if (best == null || f.getName().compareTo(best.getName()) > 0) best = f;
        return best;
    }

    private static boolean open(String kind, File f) {
        try {
            JSONObject r = (JSONObject) SharedCore.call("titlesOpen", new JSONObject().put(kind, f.getPath()));
            if (r.optBoolean(kind)) {
                if (kind.equals("tunes")) com.codio.tv.music.Picks.dataOpened();
                return true;
            }
            f.delete();
        } catch (Exception e) {
            Log.w("data", "couldn't open " + f.getName() + ": " + e.getMessage());
        }
        return false;
    }

    private static void fetch(String url, File to, long size) throws IOException {
        File part = new File(to.getPath() + ".part");
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setUseCaches(false);
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        try {
            if (c.getResponseCode() != 200) throw new IOException("HTTP " + c.getResponseCode() + " for " + to.getName());
            try (InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(part)) {
                byte[] buf = new byte[65536];
                int r;
                while ((r = in.read(buf)) > 0) out.write(buf, 0, r);
            }
        } finally {
            c.disconnect();
        }
        if (part.length() != size || !part.renameTo(to)) {
            part.delete();
            throw new IOException(to.getName() + " was cut off");
        }
    }
}
