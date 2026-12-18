# APPROVE Student

This Expo SDK 55 app shares a React Native and TypeScript implementation between Android and iOS. It signs an activated student into the APPROVE API, scans a classroom QR in the foreground, and shows the server's pending-review receipt. Access and refresh tokens are held in memory. Restarting the app or expiration of the access token requires sign-in again.

## Local setup

Use Node 24, npm, and an SDK 55-compatible Expo development client or Expo Go installation on an emulator/simulator. From this directory run `npm ci`, then `npm run android` or `npm run ios`. iOS simulator execution requires macOS and Xcode. `npm run web` runs the same screens in a browser with camera support.

Start the backend on port 8765 using the backend README. The app defaults to `http://10.0.2.2:8765/api/v1` on the Android emulator and `http://127.0.0.1:8765/api/v1` on iOS Simulator and web. Set `EXPO_PUBLIC_API_URL` to change the API base before starting Metro or exporting a bundle. Cleartext HTTP is limited to local simulator addresses. For browser testing allow the exact local web origin in the backend's `CORS_ORIGINS`. The app has no embedded accounts, credentials, or hosted API.

## Try a check-in

For a newly imported account, choose **Activate account** on the sign-in screen. Enter the one-time code provided privately by the administrator, set a password of at least 12 characters, and sign in with your enrollment number. The activation screen works in the web build and new native builds.

1. Use the backend's roster preview, confirmation and activation flow to provision a synthetic student. Enroll the student before faculty start the session so the student is in the frozen roster.
2. Sign in to the app as that student. The assigned faculty member obtains the current display from `GET /api/v1/faculty/sessions/{session_id}/qr`. Refresh the displayed QR at the server's `expires_at`.
3. Choose **Open scanner** and grant camera access. Render the response's **scan_payload** as a QR for a one-scan check-in. The app reads both the numeric session ID and the opaque proof from this field. It posts only the proof in the body to the configured API. Scanned text cannot choose the service address.
4. The previously published faculty-review API returns only **qr_payload** and its expiry. If the display uses that raw QR, the app asks the student to enter the session number supplied separately by faculty.
5. An accepted QR shows the session number and attempt time. The receipt shows **Present** when the server confirms all three checks for this student and session, or **Pending review** when only the QR has been accepted. For an invalid or expired proof the backend returns 422 and retains the attempt; the app prompts a fresh scan. Scanning again uses the existing student/session attempt. A closed session displays the server's closure outcome. A connection failure leaves check-in unconfirmed.

Run `npm test` for API contract tests, `npm run typecheck` for TypeScript checks, and `npx expo export --platform all` to bundle the app. The web scanner packages its decoder locally. The browser exercises QR check-in. Native evidence uses a custom build as described below.


## Native student evidence

Build the native app with Node 24 and the Expo SDK 55 prerequisites: run `npm ci`, then `npx expo run:android` or, on macOS with Xcode, `npx expo run:ios`. Expo autolinks the local `modules/approve-evidence` module. Rebuild the native binary after module or permission changes. Web and Expo Go retain QR-only check-in. Set `EXPO_PUBLIC_API_URL` to the intended HTTPS API before building a device client.

1. Sign in on the native app. It creates or reuses a P-256 key scoped to the API base and authenticated username, and sends only the public key for admin approval. Compare the fingerprint on the phone with the admin portal, then tap **Check device approval** after approval. You can also display the key for manual enrollment. For a replacement phone, the admin must revoke the previous binding before approving the replacement.
2. Scan the faculty QR and leave the pending receipt open. Choose **Sign device challenge** to request the server's single-use challenge for this session, sign its exact ASCII bytes with ECDSA/SHA-256, and submit the DER signature in lowercase hex. A retry requests a fresh challenge. The Android implementation uses Android Keystore; hardware backing varies by device. iOS requires a Secure Enclave P-256 key accessible while unlocked on that device. A simulator or unsupported device may be unable to create a key.
3. Choose **Scan room anchor** to listen in the foreground for up to ten seconds and submit one matching advertisement. Android requests Bluetooth scanning permission on Android 12+ and location permission for room detection. iOS requests Bluetooth access. Scanning stops on completion, timeout, exit or backgrounding. The app uses no peripheral names, addresses, RSSI or continuous location data.
4. Each control confirms its own evidence only after the open-session API acknowledges it. Permission denial, missing enrollment, radio failure, expiry or closure can leave that evidence unconfirmed. The QR attempt already exists for faculty review. When the final proof completes all three checks for this student and session, the server returns Present and the receipt updates immediately.

### Anchor wire format for this pilot

The API defines the 16 opaque bytes but does not specify the BLE advertising envelope. Configure the scanner and Android anchor with the same manufacturer company identifier. Set `EXPO_PUBLIC_BLE_COMPANY_ID` to exactly four hexadecimal digits before building/bundling the app; leaving it unset disables room collection. Use an identifier authorized for the actual advertiser. For synthetic local fixtures, use `FFFF`.

Use a manufacturer-specific AD structure (type `FF`) containing the two-byte company ID in little-endian order, the four ASCII bytes `APV1`, and exactly 16 bytes decoded from the API's `ble_payload`. Android's scanner API supplies the company ID separately; CoreBluetooth includes it at the start of the manufacturer data. The marker is a format discriminator. The server authenticates the current room/session token. Build the matching [Android room anchor](../room-anchor/README.md) with the same company identifier. Nearby-room interoperability and phone permission behavior still require a hardware rehearsal.

The first expired/invalid classroom QR keeps the camera open for up to 20 seconds.
The app retries once when it reads a different QR for the same session. It does
not resend the rejected code. If the fresh scan cannot be accepted, the attempt
remains available for faculty review; students can rescan manually.
