# APPROVE Room Anchor (Android)

This foreground-only Android 12+ app uses a credential issued for one room. An administrator registers it for a preconfigured room using the [backend room-anchor API](../backend/README.md#ble-room-anchor) and delivers the credential privately to the operator. Staging ships the Android Room Anchor separately from the Student APK. The operator enters the room credential, grants Nearby devices permission and taps **Find active class**. If one class is open, the app starts advertising for it; if none is open, the app shows **Waiting for class** and checks again every five seconds. If multiple classes are open, select the correct class by topic, number and start time. Keep the screen open and Bluetooth enabled during class. **Stop**, leaving the activity or turning the screen off ends the run. A new run requires credential entry. Use a trusted keyboard for entry.

## Build

Open `android/` in Android Studio or use a local Gradle installation (tested with Gradle 9.0.0, JDK 17, SDK platform 36 and build tools 36.0.0). The build binds credentials to a single HTTPS API origin. Supply the same four hex digits used for the student's `EXPO_PUBLIC_BLE_COMPANY_ID`. Use an assigned, authorized identifier on actual hardware. These example values are synthetic.

```sh
gradle -p android -PanchorOrigin=https://synthetic.example.invalid -PanchorCompanyId=FFFF assembleDebug
```

The debug APK is under `android/build/outputs/apk/debug/`. The app disables broadcasting when the origin or identifier is unconfigured. Configure a trusted TLS certificate and synchronized clocks at the API and phone. The response must include a current HTTP Date header. The credential is masked, held in memory for this run and omitted from saved state, logs and receipts. The app uses the configured origin directly and disables HTTP redirects.

## Broadcast and rotation

The app first requests `GET /api/v1/anchor/sessions` with the room credential. The server returns only IDs, topics and start times of open classes in that credential’s room. Discovery doesn’t issue a BLE token. Use an API release that provides this discovery endpoint; the current staging API supports it.

After a class is selected the app posts to `/api/v1/anchor/sessions/{session_id}/advertisement` with the room's bearer credential. The Android advertiser receives the company ID as an integer and exactly 20 bytes as its manufacturer-specific data: ASCII `APV1` and the 16 decoded `ble_payload` bytes, in order. Android encodes the company ID little-endian on air. The frame omits the room credential, session ID, student data and device name.

The server issues a token for the current 30-second UTC window. The app bounds the platform advertising timeout using the returned expiry, request timing, HTTP Date precision and local clock. It stops the current advertisement before requesting the next window. A short silent interval near rotation is expected. Late responses and radio callbacks from a prior run cannot restart broadcasting.

Closure or revocation blocks issuance and verification at the server immediately. The phone learns about it on the next request, so an already-issued frame can still be on air until its bounded timeout. A failed request or radio failure stops the run and shows an operator message. Re-enter the credential and restart after resolving the problem.

## Host-side lifecycle test

From this directory with JDK 17 or later:

```sh
classes=$(mktemp -d)
javac -d "$classes" android/src/main/java/org/approve/anchor/BroadcastCycle.java tests/BroadcastCycleTest.java
java -ea -cp "$classes" org.approve.anchor.BroadcastCycleTest
rm -r "$classes"
```

The synthetic scheduler and radio check frame bytes, boundary gaps, expiry, stale callbacks, revocation and stop behavior. This does not verify actual radio delivery or OS permission behavior. The pending pilot rehearsal needs two physical phones, a matching custom [student build](../student-app/README.md#staging-updates-and-hardware-rehearsal), and a faculty browser. Verify matching configuration, normal check-in, cutoff retry, stop/closure behavior, and whether permission denial leaves attendance pending rather than Present.
