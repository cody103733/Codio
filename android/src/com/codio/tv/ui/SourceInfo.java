package com.codio.tv.ui;

import java.util.LinkedHashSet;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * What matters when choosing a source, read from the text its addon writes about it (every addon has its own way, with
 * the file's name in it somewhere): the kind of release, the sound, the size, the file and the languages. The source
 * list shows these in the same places on every row.
 */
final class SourceInfo {
    /** "BluRay Remux  ·  Dolby TrueHD 7.1 Atmos", or null when the text says neither. */
    final String what;
    /** "18.4 GB", or null. */
    final String size;
    /** The file's name, or null. */
    final String file;
    /** Flags of the languages in it, or "". */
    final String flags;

    private static final Pattern SIZE = Pattern.compile("(?i)(\\d+(?:[.,]\\d+)?)\\s?(GB|GiB|MB|MiB)\\b");
    private static final Pattern CHANNELS = Pattern.compile("(?<!\\d)([2567])[ ._]([01])(?!\\d)");
    private static final Pattern RELEASE = Pattern.compile("(?i)(2160p|1440p|1080p|720p|480p|x26[45]|h[ .]?26[45]|web-?dl|web-?rip|blu-?ray|hdtv|dvdrip|\\.mkv|\\.mp4)");
    private static final int FLAG_A = 0x1F1E6, FLAG_Z = 0x1F1FF;

    SourceInfo(String name, String description) {
        String text = (name != null ? name : "") + "\n" + (description != null ? description : "");
        String kind = kind(text), sound = sound(text);
        what = kind == null ? sound : sound == null ? kind : kind + "  ·  " + sound;
        Matcher m = SIZE.matcher(text);
        size = m.find() ? m.group(1).replace(',', '.') + " " + m.group(2).toUpperCase().replace("IB", "B") : null;
        file = file(text);
        flags = flags(text);
    }

    private static boolean has(String text, String pattern) {
        return Pattern.compile("(?i)(?<![a-z0-9])(?:" + pattern + ")(?![a-z])").matcher(text).find();
    }

    private static String kind(String t) {
        boolean disc = has(t, "blu-?ray|bd-?rip|br-?rip|uhd[ ._]bd");
        if (has(t, "(?:bd)?-?remux")) return "BluRay Remux";
        if (disc) return "BluRay";
        if (has(t, "web[ ._-]?dl")) return "WEB-DL";
        if (has(t, "web[ ._-]?rip")) return "WEBRip";
        if (has(t, "hdtv")) return "HDTV";
        if (has(t, "web")) return "WEB";
        if (has(t, "dvd-?rip|dvd")) return "DVD";
        if (has(t, "hd-?cam|cam-?rip|telesync|hd-?ts")) return "Filmed in a cinema";
        return null;
    }

    private static String sound(String t) {
        String s = null;
        if (has(t, "true-?hd")) s = "Dolby TrueHD";
        else if (has(t, "dts[ ._:-]?x(?!26)")) s = "DTS:X";
        else if (has(t, "dts[ ._-]?hd(?:[ ._-]?ma)?|dts-?ma")) s = "DTS-HD";
        else if (has(t, "ddp|dd\\+|e-?ac-?3|dolby digital plus")) s = "Dolby Digital+";
        else if (has(t, "dts")) s = "DTS";
        else if (has(t, "dd|ac-?3|dolby digital")) s = "Dolby Digital";
        else if (has(t, "flac")) s = "FLAC";
        else if (has(t, "aac")) s = "AAC";
        else if (has(t, "opus")) s = "Opus";
        boolean atmos = has(t, "atmos");
        if (s == null) return atmos ? "Dolby Atmos" : null;
        Matcher m = CHANNELS.matcher(t);
        while (m.find()) {
            // "Atmos 7 1" and "DDP5.1", not the 2.0 of a size or a version.
            String c = m.group(1) + "." + m.group(2);
            if (c.equals("7.1") || c.equals("5.1") || c.equals("2.0") || c.equals("6.1")) {
                s += " " + c;
                break;
            }
        }
        return atmos ? s + " Atmos" : s;
    }

    /** The line (or part between bullets) that looks most like a release's file name. */
    private static String file(String text) {
        String best = null;
        for (String line : text.split("[\\r\\n]+|  ·  ")) {
            String l = strip(line);
            if (l.length() < 12 || !RELEASE.matcher(l).find()) continue;
            int words = l.split("[ ._-]+").length;
            if (words < 4) continue;
            if (best == null || l.length() > best.length()) best = l;
        }
        return best;
    }

    /** Without the pictures addons put in front of a line. */
    private static String strip(String s) {
        int from = 0;
        while (from < s.length()) {
            int cp = s.codePointAt(from);
            if (Character.isLetterOrDigit(cp) || cp == '[' || cp == '(') break;
            from += Character.charCount(cp);
        }
        return s.substring(from).trim();
    }

    private static String flags(String t) {
        Set<String> out = new LinkedHashSet<>();
        for (int i = 0; i < t.length() && out.size() < 10; ) {
            int a = t.codePointAt(i), n = Character.charCount(a);
            if (a >= FLAG_A && a <= FLAG_Z && i + n < t.length()) {
                int b = t.codePointAt(i + n);
                if (b >= FLAG_A && b <= FLAG_Z) {
                    out.add(t.substring(i, i + n + Character.charCount(b)));
                    n += Character.charCount(b);
                }
            }
            i += n;
        }
        StringBuilder sb = new StringBuilder();
        for (String f : out) sb.append(sb.length() > 0 ? " " : "").append(f);
        return sb.toString();
    }
}
