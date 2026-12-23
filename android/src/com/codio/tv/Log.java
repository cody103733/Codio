package com.codio.tv;

/**
 * android.util.Log, plus Codio's shareable error log: errors, warnings and info lines also go to {@link ErrorLog}
 * (cleaned of links and keys there). Debug and verbose lines stay in logcat only.
 */
public final class Log {
    private Log() {
    }

    public static int e(String tag, String msg) {
        ErrorLog.add('E', tag, msg);
        return android.util.Log.e(tag, msg);
    }

    public static int e(String tag, String msg, Throwable t) {
        ErrorLog.add('E', tag, msg, t);
        return android.util.Log.e(tag, msg, t);
    }

    public static int w(String tag, String msg) {
        ErrorLog.add('W', tag, msg);
        return android.util.Log.w(tag, msg);
    }

    public static int w(String tag, String msg, Throwable t) {
        ErrorLog.add('W', tag, msg, t);
        return android.util.Log.w(tag, msg, t);
    }

    public static int i(String tag, String msg) {
        ErrorLog.add('I', tag, msg);
        return android.util.Log.i(tag, msg);
    }

    public static int i(String tag, String msg, Throwable t) {
        ErrorLog.add('I', tag, msg, t);
        return android.util.Log.i(tag, msg, t);
    }

    public static int d(String tag, String msg) {
        return android.util.Log.d(tag, msg);
    }

    public static int d(String tag, String msg, Throwable t) {
        return android.util.Log.d(tag, msg, t);
    }

    public static int v(String tag, String msg) {
        return android.util.Log.v(tag, msg);
    }
}
