package org.approve.anchor;

/** All callbacks run on the UI thread. Every request and advertising interval has a unique ticket. */
final class BroadcastCycle {
    interface Ports {
        void fetch(long ticket);
        void later(Runnable action, long delayMs);
        void advertise(long ticket, byte[] data, int lifetimeMs);
        void stopRadio();
        void scheduleRotation(long ticket, int lifetimeMs);
        void status(String status);
    }
    private final Ports ports;
    private long ticket;
    private boolean active;

    BroadcastCycle(Ports ports) { this.ports = ports; }
    boolean isActive() { return active; }
    boolean current(long id) { return active && id == ticket; }

    void start() {
        active = true;
        rotate();
    }
    private void rotate() {
        ++ticket;
        ports.stopRadio();
        ports.status("Fetching room advertisement…");
        ports.fetch(ticket);
    }
    private long refreshDelay;
    void expire(long id) {
        if (!current(id)) return;
        final long waiting = ++ticket;
        ports.stopRadio();
        ports.status("Waiting for the next advertisement window…");
        ports.later(() -> { if (current(waiting)) rotate(); }, refreshDelay);
    }
    void stop(String message) {
        active = false;
        ++ticket;
        ports.stopRadio();
        ports.status(message);
    }
    void fail(long id, String message) { if (current(id)) stop(message); }

    void received(long id, String token, long remainingMs, long refreshInMs) {
        if (!current(id)) return;
        if (refreshInMs < 0 || refreshInMs > 30_000 || remainingMs > refreshInMs || !token.matches("[0-9a-f]{32}")) {
            stop("Invalid or expired advertisement. Check the clock and restart.");
            return;
        }
        refreshDelay = refreshInMs - Math.max(remainingMs, 0);
        if (remainingMs <= 0) { expire(id); return; }
        byte[] frame = new byte[20];
        frame[0] = 'A'; frame[1] = 'P'; frame[2] = 'V'; frame[3] = '1';
        for (int i = 0; i < 16; ++i)
            frame[4+i] = (byte) Integer.parseInt(token.substring(2*i, 2*i+2), 16);
        ports.scheduleRotation(id, (int) remainingMs);
        ports.advertise(id, frame, (int) remainingMs);
    }
}
