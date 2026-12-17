package org.approve.anchor;

import android.os.SystemClock;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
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
    static final class RoomSession {
        final int id;
        final String topic;
        final Instant startedAt;
        RoomSession(int id, String topic, Instant startedAt) {
            this.id = id; this.topic = topic; this.startedAt = startedAt;
        }
    }

    static List<RoomSession> discover(String credential) throws Exception {
        HttpsURLConnection connection = connect("/anchor/sessions", "GET", credential);
        try {
            requireOk(connection);
            JSONArray rows = readJson(connection, 65536).getJSONArray("sessions");
            List<RoomSession> sessions = new ArrayList<>();
            for (int i = 0; i < rows.length(); i++) {
                JSONObject row = rows.getJSONObject(i);
                int id = row.getInt("id");
                if (id <= 0) throw new IllegalArgumentException();
                sessions.add(new RoomSession(id, row.getString("topic"), Instant.parse(row.getString("started_at"))));
            }
            return sessions;
        } finally { connection.disconnect(); }
    }

    private static HttpsURLConnection connect(String path, String method, String credential) throws Exception {
        URL target = new URL(BuildConfig.API_ORIGIN + "/api/v1" + path);
        HttpsURLConnection connection = (HttpsURLConnection) target.openConnection();
        connection.setRequestMethod(method);
        connection.setRequestProperty("Authorization", "Bearer " + credential);
        connection.setInstanceFollowRedirects(false);
        connection.setUseCaches(false);
        connection.setConnectTimeout(5000);
        connection.setReadTimeout(5000);
        return connection;
    }

    private static void requireOk(HttpsURLConnection connection) throws Exception {
        int code = connection.getResponseCode();
        if (code != 200) throw new Refused(code);
    }

    private static JSONObject readJson(HttpsURLConnection connection, int limit) throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (InputStream input = connection.getInputStream()) {
            byte[] block = new byte[512];
            int n;
            while ((n = input.read(block)) != -1) {
                if (bytes.size() + n > limit) throw new IllegalArgumentException();
                bytes.write(block, 0, n);
            }
        }
        return new JSONObject(bytes.toString(StandardCharsets.UTF_8.name()));
    }

    static Lease fetch(int session, String credential) throws Exception {
        HttpsURLConnection connection = connect("/anchor/sessions/" + session + "/advertisement", "POST", credential);
        long started = SystemClock.elapsedRealtime();
        try {
            requireOk(connection);
            long date = connection.getDate();
            if (date <= 0) throw new IllegalArgumentException();
            JSONObject json = readJson(connection, 2048);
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
