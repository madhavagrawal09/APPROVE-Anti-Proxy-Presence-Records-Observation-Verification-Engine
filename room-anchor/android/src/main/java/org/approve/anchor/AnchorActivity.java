package org.approve.anchor;

import android.Manifest;
import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.os.*;
import android.text.InputType;
import android.view.*;
import android.widget.*;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.FormatStyle;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class AnchorActivity extends Activity implements BroadcastCycle.Ports {
    private static final String[] PERMISSIONS = {Manifest.permission.BLUETOOTH_ADVERTISE, Manifest.permission.BLUETOOTH_CONNECT};
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final BroadcastCycle cycle = new BroadcastCycle(this);
    private EditText credential;
    private LinearLayout choices;
    private long discoveryGeneration;
    private Button start;
    private TextView state;
    private String bearer;
    private int sessionId;
    private BluetoothLeAdvertiser advertiser;
    private AdvertiseCallback callback;
    private final BroadcastReceiver radioState = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (bearer != null && intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, 0) != BluetoothAdapter.STATE_ON)
                cycle.stop("Bluetooth stopped. Enable it and restart.");
        }
    };

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);
        form.setPadding(32, 32, 32, 32);
        form.setOnApplyWindowInsetsListener((view, insets) -> {
            android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars());
            view.setPadding(32 + bars.left, 32 + bars.top, 32 + bars.right, 32 + bars.bottom);
            return insets;
        });
        LinearLayout brand = new LinearLayout(this);
        brand.setOrientation(LinearLayout.HORIZONTAL);
        brand.setGravity(Gravity.CENTER_VERTICAL);
        ImageView logo = new ImageView(this);
        logo.setImageResource(R.drawable.approve_logo);
        logo.setScaleType(ImageView.ScaleType.FIT_CENTER);
        logo.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        int logoSize = Math.round(48 * getResources().getDisplayMetrics().density);
        LinearLayout.LayoutParams logoParams = new LinearLayout.LayoutParams(logoSize, logoSize);
        logoParams.setMarginEnd(Math.round(12 * getResources().getDisplayMetrics().density));
        brand.addView(logo, logoParams);
        TextView title = new TextView(this);
        title.setText("Room anchor"); title.setTextSize(24); brand.addView(title);
        form.addView(brand);
        credential = new EditText(this); credential.setHint("Room anchor credential");
        credential.setSingleLine(true);
        credential.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        credential.setSaveEnabled(false);
        credential.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        credential.setImeOptions(android.view.inputmethod.EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        form.addView(credential);
        start = new Button(this); start.setText("Find active class"); form.addView(start);
        Button stop = new Button(this); stop.setText("Stop"); form.addView(stop);
        state = new TextView(this); state.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        form.addView(state);
        choices = new LinearLayout(this);
        choices.setOrientation(LinearLayout.VERTICAL);
        form.addView(choices);
        ScrollView scroll = new ScrollView(this); scroll.addView(form); setContentView(scroll);
        start.setOnClickListener(v -> begin()); stop.setOnClickListener(v -> cycle.stop("Stopped."));
        state.setText("Keep this screen open during class.");
        registerReceiver(radioState, new IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED));
    }
    private boolean permitted() {
        for (String permission : PERMISSIONS)
            if (checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED) return false;
        return true;
    }
    private void begin() {
        if (BuildConfig.COMPANY_ID.isEmpty() || BuildConfig.API_ORIGIN.equals("https://anchor.invalid")) {
            state.setText("Configure the API origin and company identifier in this build."); return;
        }
        if (!permitted()) { requestPermissions(PERMISSIONS, 1); return; }
        String secret = credential.getText().toString();
        if (!secret.matches("[A-Za-z0-9_-]{1,256}")) { state.setText("Enter the issued room anchor credential."); return; }
        bearer = secret;
        credential.getText().clear();
        start.setEnabled(false);
        credential.setEnabled(false);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        discover();
    }
    private void discover() {
        if (bearer == null || cycle.isActive()) return;
        if (!permitted()) { cycle.stop("Nearby devices permission lost."); return; }
        final long ticket = ++discoveryGeneration;
        final String secret = bearer;
        choices.removeAllViews();
        state.setText("Looking for active classes…");
        worker.execute(() -> {
            try {
                List<AnchorApi.RoomSession> sessions = AnchorApi.discover(secret);
                handler.post(() -> showSessions(ticket, sessions));
            } catch (AnchorApi.Refused e) {
                handler.post(() -> discoveryFailed(ticket, e.code == 401 ? "Credential invalid or revoked."
                        : "Class lookup unavailable. Check that the server is updated."));
            } catch (Exception e) {
                handler.post(() -> discoveryFailed(ticket, "Could not find active classes. Check your connection and try again."));
            }
        });
    }
    private boolean finding(long ticket) {
        return bearer != null && !cycle.isActive() && discoveryGeneration == ticket;
    }
    private void discoveryFailed(long ticket, String message) {
        if (finding(ticket)) cycle.stop(message);
    }
    private void showSessions(long ticket, List<AnchorApi.RoomSession> sessions) {
        if (!finding(ticket)) return;
        if (sessions.isEmpty()) {
            state.setText("Waiting for class…");
            handler.postDelayed(() -> { if (finding(ticket)) discover(); }, 5000);
        } else if (sessions.size() == 1) {
            choose(ticket, sessions.get(0).id);
        } else {
            state.setText("More than one class is open. Choose the one to broadcast for.");
            DateTimeFormatter time = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT)
                    .withZone(ZoneId.systemDefault());
            for (AnchorApi.RoomSession session : sessions) {
                Button option = new Button(this);
                option.setText(session.topic + " · #" + session.id + " · " + time.format(session.startedAt));
                option.setOnClickListener(v -> choose(ticket, session.id));
                choices.addView(option);
            }
            Button refresh = new Button(this);
            refresh.setText("Refresh class list");
            refresh.setOnClickListener(v -> { if (finding(ticket)) discover(); });
            choices.addView(refresh);
        }
    }
    private void choose(long ticket, int id) {
        if (!finding(ticket)) return;
        ++discoveryGeneration;
        choices.removeAllViews();
        sessionId = id;
        cycle.start();
    }
    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        state.setText(permitted() ? "Bluetooth permission granted. Tap Find active class." : "Allow Nearby devices to advertise.");
    }
    @Override public void fetch(long id) {
        if (!permitted()) { cycle.fail(id, "Nearby devices permission lost."); return; }
        final String secret = bearer;
        final int target = sessionId;
        worker.execute(() -> {
            try {
                AnchorApi.Lease lease = AnchorApi.fetch(target, secret);
                handler.post(() -> {
                    long now = SystemClock.elapsedRealtime();
                    cycle.received(id, lease.token, lease.deadline - now, lease.refreshAt - now);
                });
            } catch (AnchorApi.Refused e) {
                String message = e.code == 401 ? "Credential invalid or revoked." :
                        e.code == 409 ? "Class closed. Find active classes again." : e.code == 404 ? "Room or session unavailable." : "API refused the request.";
                handler.post(() -> cycle.fail(id, message));
            } catch (Exception e) {
                handler.post(() -> cycle.fail(id, "Could not obtain a valid advertisement. Check connection and clock."));
            }
        });
    }
    @Override public void advertise(long id, byte[] frame, int lifetime) {
        try {
            BluetoothManager manager = getSystemService(BluetoothManager.class);
            BluetoothAdapter adapter = manager == null ? null : manager.getAdapter();
            advertiser = adapter == null ? null : adapter.getBluetoothLeAdvertiser();
            if (advertiser == null) { cycle.fail(id, "Enable Bluetooth on an advertising-capable phone."); return; }
            AdvertiseSettings settings = new AdvertiseSettings.Builder().setConnectable(false)
                    .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_BALANCED).setTimeout(lifetime).build();
            AdvertiseData data = new AdvertiseData.Builder()
                    .addManufacturerData(Integer.parseInt(BuildConfig.COMPANY_ID, 16), frame).build();
            callback = new AdvertiseCallback() {
                @Override public void onStartSuccess(AdvertiseSettings settings) {
                    if (cycle.current(id)) status("Broadcasting for session " + sessionId + ".");
                }
                @Override public void onStartFailure(int code) { cycle.fail(id, "Bluetooth could not start advertising."); }
            };
            advertiser.startAdvertising(settings, data, callback);
            monitorPermission(id);
        } catch (SecurityException | IllegalStateException e) { cycle.fail(id, "Bluetooth permission or adapter unavailable."); }
    }
    private void monitorPermission(long id) {
        if (!cycle.current(id)) return;
        if (!permitted()) { cycle.fail(id, "Nearby devices permission lost."); return; }
        handler.postDelayed(() -> monitorPermission(id), 1000);
    }
    @Override public void later(Runnable action, long delayMs) { handler.postDelayed(action, delayMs); }
    @Override public void scheduleRotation(long id, int ms) {
        handler.postDelayed(() -> {
            if (!cycle.current(id)) return;
            cycle.expire(id);
        }, ms);
    }
    @Override public void stopRadio() {
        handler.removeCallbacksAndMessages(null);
        if (advertiser != null && callback != null) {
            try { advertiser.stopAdvertising(callback); } catch (SecurityException | IllegalStateException ignored) {
                // The platform advertising timeout also bounds the current frame.
            }
        }
        callback = null; advertiser = null;
    }
    @Override public void status(String message) {
        state.setText(message);
        if (!cycle.isActive()) {
            ++discoveryGeneration;
            bearer = null;
            choices.removeAllViews();
            credential.getText().clear(); credential.setEnabled(true); start.setEnabled(true);
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        }
    }
    @Override protected void onStop() { cycle.stop("Stopped. Re-enter the credential to restart."); super.onStop(); }
    @Override protected void onDestroy() { unregisterReceiver(radioState); worker.shutdownNow(); super.onDestroy(); }
}
