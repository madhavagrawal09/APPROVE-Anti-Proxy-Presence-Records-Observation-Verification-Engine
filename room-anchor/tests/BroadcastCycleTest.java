package org.approve.anchor;

import java.util.HexFormat;

/** Host-side synthetic radio and scheduler. Run with assertions enabled and JDK 17+. */
public final class BroadcastCycleTest implements BroadcastCycle.Ports {
    private final BroadcastCycle cycle = new BroadcastCycle(this);
    private static final String TOKEN = "00a102930485067708690a5b0c4d0eff";
    long request;
    byte[] frame;
    int timeout;
    long delay;
    Runnable next;
    @Override public void fetch(long id) { request = id; }
    @Override public void later(Runnable action, long ms) { next = action; delay = ms; }
    @Override public void advertise(long id, byte[] data, int ms) { frame = data; assert timeout == ms; }
    @Override public void stopRadio() { frame = null; }
    @Override public void scheduleRotation(long id, int ms) { timeout = ms; }
    @Override public void status(String message) { assert !message.contains(TOKEN); }

    void verify() {
        cycle.start();
        long first = request;
        cycle.received(first, TOKEN, 4200, 5300);
        assert timeout == 4200;
        assert HexFormat.of().formatHex(frame).equals("41505631" + TOKEN);
        // Android supplies the configured company ID separately. iOS receives it little-endian.
        int company = 0x1234;
        byte[] manufacturer = new byte[22];
        manufacturer[0] = (byte)company; manufacturer[1] = (byte)(company >> 8);
        System.arraycopy(frame, 0, manufacturer, 2, frame.length);
        assert HexFormat.of().formatHex(manufacturer).equals("341241505631" + TOKEN);
        cycle.expire(first);
        assert frame == null && delay == 1100;
        next.run();
        assert request != first;
        cycle.fail(first, "Stale failure");
        cycle.received(first, TOKEN, 200, 500);
        assert frame == null && cycle.isActive();
        cycle.received(request, "01".repeat(16), 25000, 26000);
        assert HexFormat.of().formatHex(frame).equals("41505631" + "01".repeat(16));
        cycle.fail(request, "Bluetooth permission lost");
        assert frame == null && !cycle.isActive();
        cycle.start();
        cycle.received(request, TOKEN, -2, 900);
        assert frame == null && delay == 900;
        cycle.stop("Stopped");
        next.run();
        assert !cycle.isActive();
        cycle.start();
        cycle.fail(request, "Credential revoked");
        cycle.received(request, TOKEN, 500, 1500);
        assert frame == null && !cycle.isActive();
        cycle.start();
        cycle.received(request, TOKEN, -4000, -5);
        assert frame == null && !cycle.isActive();
        cycle.start();
        cycle.received(request, "bad", 1000, 2000);
        assert frame == null && !cycle.isActive();
    }
    public static void main(String[] args) {
        if (!BroadcastCycleTest.class.desiredAssertionStatus()) throw new AssertionError("Use -ea");
        new BroadcastCycleTest().verify();
        System.out.println("PASS: frame, rotation, expiry, stop, permission loss, revocation, malformed response and late callbacks");
    }
}
