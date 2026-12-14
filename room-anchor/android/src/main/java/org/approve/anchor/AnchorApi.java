package org.approve.anchor;

import android.os.SystemClock;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import javax.net.ssl.HttpsURLConnection;

final class AnchorApi {
    static final class Lease {
        final String token;
        final long deadline;
        final long refreshAt;
        Lease(String token, long deadline, long refreshAt) {
            this.token = token; this.deadline = deadline; this.refreshAt = refreshAt;
        }
    }
    static final class Refused extends Exception {
        final int code;
        Refused(int code) { this.code = code; }
    }
    static Lease fetch(int session, String credential) throws Exception {
        URL target = new URL(BuildConfig.API_ORIGIN + "/api/v1/anchor/sessions/" + session + "/advertisement");
        HttpsURLConnection connection = (HttpsURLConnection) target.openConnection();
        long started = SystemClock.elapsedRealtime();
        try {
            connection.setRequestMethod("POST");
            connection.setRequestProperty("Authorization", "Bearer " + credential);
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setConnectTimeout(5000);
            connection.setReadTimeout(5000);
            int code = connection.getResponseCode();
            if (code != 200) throw new Refused(code);
            long date = connection.getDate();
            if (date <= 0) throw new IllegalArgumentException();
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            try (InputStream input = connection.getInputStream()) {
                byte[] block = new byte[512];
                int n;
                while ((n = input.read(block)) != -1) {
                    if (bytes.size() + n > 2048) throw new IllegalArgumentException();
                    bytes.write(block, 0, n);
                }
            }
            JSONObject json = new JSONObject(bytes.toString(StandardCharsets.UTF_8.name()));
            long expiry = Instant.parse(json.getString("expires_at")).toEpochMilli();
            // HTTP Date has one-second precision. Bound the radio lease conservatively
            // from request start, even if the wall clock is behind or the reply is delayed.
            long deadline = Math.min(started + (expiry - date) - 1000,
                    SystemClock.elapsedRealtime() + (expiry - System.currentTimeMillis()));
            long windowLeft = expiry - date;
            if (windowLeft <= 0 || windowLeft > 30_000 || expiry % 30_000 != 0 ||
                    expiry <= System.currentTimeMillis()) throw new IllegalArgumentException();
            return new Lease(json.getString("ble_payload"), deadline, SystemClock.elapsedRealtime() + windowLeft);
        } finally { connection.disconnect(); }
    }
}
