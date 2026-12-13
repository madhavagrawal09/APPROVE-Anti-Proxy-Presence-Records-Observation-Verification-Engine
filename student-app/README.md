# APPROVE Student

This Expo SDK 55 app shares a React Native and TypeScript implementation between Android and iOS. It signs an activated student into the APPROVE API, scans a classroom QR in the foreground, and shows the server's pending-review receipt. Access and refresh tokens are held in memory. Restarting the app or expiration of the access token requires sign-in again.

## Local setup

Use Node 24, npm, and an SDK 55-compatible Expo development client or Expo Go installation on an emulator/simulator. From this directory run `npm ci`, then `npm run android` or `npm run ios`. iOS simulator execution requires macOS and Xcode. `npm run web` runs the same screens in a browser with camera support.

Start the backend on port 8765 using the backend README. The app defaults to `http://10.0.2.2:8765/api/v1` on the Android emulator and `http://127.0.0.1:8765/api/v1` on iOS Simulator and web. Set `EXPO_PUBLIC_API_URL` to change the API base before starting Metro or exporting a bundle. Cleartext HTTP is limited to local simulator addresses. For browser testing allow the exact local web origin in the backend's `CORS_ORIGINS`. The app has no embedded accounts, credentials, or hosted API.

## Try a check-in

1. Use the backend's roster preview, confirmation and activation flow to provision a synthetic student. Enroll the student before faculty start the session so the student is in the frozen roster.
2. Sign in to the app as that student. The assigned faculty member obtains the current display from `GET /api/v1/faculty/sessions/{session_id}/qr`. Refresh the displayed QR at the server's `expires_at`.
3. Choose **Open scanner** and grant camera access. Render the response's **scan_payload** as a QR for a one-scan check-in. The app reads both the numeric session ID and the opaque proof from this field. It posts only the proof in the body to the configured API. Scanned text cannot choose the service address.
4. The previously published faculty-review API returns only **qr_payload** and its expiry. If the display uses that raw QR, the app asks the student to enter the session number supplied separately by faculty.
5. An accepted QR shows the session number and attempt time. The receipt shows **Present** when the server confirms all three checks for this student and session, or **Pending review** when only the QR has been accepted. For an invalid or expired proof the backend returns 422 and retains the attempt; the app prompts a fresh scan. Scanning again uses the existing student/session attempt. A closed session displays the server's closure outcome. A connection failure leaves check-in unconfirmed.

Run `npm test` for API contract tests, `npm run typecheck` for TypeScript checks, and `npx expo export --platform all` to bundle the app. The web scanner packages its decoder locally. Real phones, BLE scanning and hardware-backed device signing are outside this slice.
