package com.codio.tv.ui;

import android.util.Base64;

import java.text.Normalizer;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Passcode helpers for the first-launch access lock (LockActivity, lock/README.md): the trimmed, NFC passcode and
 * PBKDF2-HMAC-SHA256. The sync passcode's box is no longer here: it is Codio's shared core (core/src/vault.rs).
 */
public final class VaultCrypto {
    private VaultCrypto() {
    }

    public static String normalise(String passcode) {
        return Normalizer.normalize(passcode == null ? "" : passcode.trim(), Normalizer.Form.NFC);
    }

    /** PBKDF2-HMAC-SHA256, 32 bytes. Written out so it runs on the fast native HMAC on every Android. */
    public static byte[] deriveKey(String passcode, byte[] salt, int iterations) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(normalise(passcode).getBytes("UTF-8"), "HmacSHA256"));
        mac.update(salt);
        mac.update(new byte[]{0, 0, 0, 1});
        byte[] u = mac.doFinal();
        byte[] out = u.clone();
        for (int i = 1; i < iterations; i++) {
            mac.update(u);
            mac.doFinal(u, 0);
            for (int j = 0; j < 32; j++) out[j] ^= u[j];
        }
        return out;
    }

    public static String b64(byte[] b) {
        return Base64.encodeToString(b, Base64.NO_WRAP);
    }

    public static byte[] unb64(String s) {
        return Base64.decode(s, Base64.DEFAULT);
    }
}
