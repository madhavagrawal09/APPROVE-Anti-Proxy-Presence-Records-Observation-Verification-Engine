# APPROVE backend

The FastAPI service is the authority for sign-in, academic records, roster provisioning, attendance evidence and decisions, audit history, and exports. Render hosts the staging API, which connects directly to Neon PostgreSQL via SQLAlchemy and psycopg. The client applications do not need Neon Data API.

## Local setup

Requires Python 3.11+ and PostgreSQL 15+. Use a disposable development database and synthetic accounts for local testing.

```bash
cd backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
# Set unique JWT_SECRET_KEY and DATABASE_URL
alembic upgrade head
python scripts/seed_roles.py
uvicorn app.main:app --reload
```
API docs: http://127.0.0.1:8000/docs — health: http://127.0.0.1:8000/health

### Pilot startup settings

Set `ENVIRONMENT=pilot` in the API process environment or its working directory's private `.env`. The default is `development`; `test` also permits SQLite. `production` applies the pilot checks. The legacy `APP_ENV` setting is accepted and must agree if both names are set. Unknown mode values stop startup.

Set `DATABASE_URL` to a `postgresql+psycopg://` URL with a database name and provision its credentials privately. Generate a dedicated signing key once with Python's `secrets.token_urlsafe(48)` and supply it as `JWT_SECRET_KEY` from private secret storage to every worker. Keep it out of source control and logs. Settings validation rejects keys shorter than 32 UTF-8 bytes, surrounding whitespace, single repeated characters, and recognized placeholder markers. These checks cannot measure entropy. The startup guard validates configuration; the database must still be reachable and migrated for database-backed routes.

Set BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD (minimum 16 characters) then run `python scripts/bootstrap_admin.py`. It refuses to create a second administrator.

Roster workbook headers: `enrollment_number`, `full_name`; optional `email`. Preview does not create accounts. Only the administrator who created a pending preview can inspect or confirm it. Previews expire 24 hours after creation by default. Set `ROSTER_PREVIEW_TTL_HOURS` to a positive whole number of hours to change the window for all pending previews. Expired previews remain stored. Upload the workbook again to create a fresh preview.

Run `pytest` from this directory with the test environment and a disposable database. The backend CI runs SQLite checks and a separate PostgreSQL integration suite; the [browser rehearsal](../docs/BROWSER-DEMO.md) runs against disposable PostgreSQL. Before introducing real records, agree on HTTPS, secrets and credential delivery, backup/restore, retention, and account recovery with the institution.

### First-login handoff

Faculty provisioning returns `user_id`, `username`, and `pending_activation`. Roster preview does not create accounts or issue codes. Confirming without an activation format returns an import receipt with the new accounts’ IDs and usernames. Confirming with `activation_format=csv` or `xlsx` returns a one-time file with enrollment number, name, and an expiring code for each newly imported student. This does not activate their accounts or approve their devices. It does not rotate codes or credentials for existing accounts. If the file is lost, check import status before taking any further action: original plaintext codes cannot be downloaded again. Reissue individual codes for pending accounts instead of resubmitting the roster.

1. A fully activated administrator verifies the recipient and posts to `/api/v1/admin/users/{user_id}/activation`. For imported students, **Directory → Students → Reissue a student code** calls `POST /api/v1/admin/student-activations` with `enrollment_number`. The response contains the user ID, one opaque code and its UTC expiry, with `Cache-Control: no-store`. The code is shown once. Reissue to the same pending user replaces the old code immediately. Issuance also supports faculty and students still using legacy temporary passwords and disables that password. Activated, disabled and administrator accounts are ineligible.
2. Use an institution-approved private handoff to the verified individual. The backend has no delivery integration. Use HTTPS, disable request/response body logging and tracing at proxies and clients, and keep codes out of URLs, general-purpose spreadsheets, and support tickets. Treat an activation download as temporary credentials, distribute each code privately and dispose of the file according to institutional policy. If delivery fails, reissue one code. The database stores only its digest.
3. The recipient posts `code` and `new_password` (12–128 characters) in the JSON body of `/api/v1/auth/activate`, then signs in normally. Codes expire after `ACTIVATION_TTL_HOURS` (default 24), including at the exact deadline. Successful redemption consumes the code. Unusable codes share one error response.

Bootstrap and legacy users with `must_change_password` receive a password-change-only access token and no refresh token. Send it to `/api/v1/auth/change-password` with the current and new passwords, then sign in again. Password change, activation, and reissue invalidate earlier access and refresh sessions. Existing activated users retain their credentials, and disabled accounts stay disabled. Recovery here covers the first-login handoff only.

### Staging migration and admin sessions

Run `alembic upgrade head` as the migration owner before deploying code that needs new tables. The current head is `0012_admin_login_sessions`. Give the runtime role only the operations the API uses: SELECT, INSERT, and UPDATE on `admin_login_sessions`, and SELECT and INSERT on `admin_refresh_links`, in addition to its existing scoped grants. Validate readiness at `/api/v1/auth/ready` without credentials before switching the portal over.

Admin sessions expire after 15 minutes of inactivity or four hours after sign-in, whichever comes first. The server enforces both limits, including on refresh. Background polling and token refresh do not count as user activity. Existing admin sessions need to sign in again when first deploying this change. Faculty and student sessions retain their existing behavior.

### Administration and pilot setup

An operator must prepare the academic year, semester, branch, section, subjects, rooms, and room anchor before onboarding a pilot section. The admin portal operates on that configuration; it is not a full academic setup or active-account recovery console. Directory name edits, teaching assignments, same-term transfers, and de-enrollments require a reason and are recorded. Transfers and de-enrollments leave open session snapshots and past attendance intact. Admin Audit history is a read-only view of selected operational events, not raw security logs.

### Manual faculty sessions

Under `/api/v1`, an administrator posts `faculty_user_id` (from faculty provisioning), `section_id`, and `subject_id` to `/admin/teaching-assignments`. The section and subject must share a branch. Faculty list their assignments at `GET /faculty/teaching-assignments` and start a session with `POST /faculty/sessions`, supplying `assignment_id`, `room_id`, and `topic`.

The start transaction snapshots students with active accounts and active enrollments in the assigned section. The starting faculty member can inspect the snapshot at `GET /faculty/sessions/{id}` and close it with `POST /faculty/sessions/{id}/close`. Repeated closes return the original close time. Closing also classifies the frozen roster for faculty review.

### Pilot request limits

| Route | Key | Default | Environment settings |
|---|---|---|---|
| Login | Client address across usernames | 120 per minute | `LOGIN_PEER_LIMIT`, `LOGIN_WINDOW_SECONDS` |
| Login | Submitted username and client address | 8 per minute | `LOGIN_IDENTITY_PEER_LIMIT`, `LOGIN_WINDOW_SECONDS` |
| Activation redemption | Client address | 12 per minute | `ACTIVATION_PEER_LIMIT`, `LOGIN_WINDOW_SECONDS` |
| Roster preview | Authenticated administrator ID | 10 per minute | `ROSTER_PREVIEW_LIMIT`, `ROSTER_PREVIEW_WINDOW_SECONDS` |

All settings take positive integers. Each admitted login counts before account lookup, including successful logins and unknown usernames. The larger address budget accommodates shared campus networks. Each authorized preview counts before the handler reads the uploaded file or parses the workbook, including invalid workbooks. FastAPI has already parsed and potentially spooled the multipart body at that point. Configure request size and upload time limits at the ingress.

Exhausted quotas return HTTP 429 with `Retry-After` in seconds. Windows align to Unix time boundaries. A burst spanning a boundary can consume two windows' allowances. PostgreSQL workers share atomic counters. Keep worker clocks synchronized and use identical limits and a shared JWT secret. The four key spaces each have 65,536 secret-hashed slots, reused across windows. Unrelated keys can occasionally share a quota. Rotating the secret changes their mapping. The table stores counters and deadlines without raw addresses or usernames.

The application uses the ASGI client address. For a direct deployment start Uvicorn with `--no-proxy-headers`. Behind a reverse proxy, trust only the actual ingress addresses with `--forwarded-allow-ips`, restrict direct backend access, and configure the ingress to replace incoming forwarding headers. With address forwarding disabled, users behind one proxy share its address budget. Tune the limits using expected campus traffic before deployment.

### Audit database permissions

PostgreSQL revision `0005_append_only_audit` rejects UPDATE, DELETE and TRUNCATE statements on `audit_logs`. Inserts participate in the same transaction as the application action. Downgrading to `0004_first_login` removes the protection and retains the rows. SQLite development databases advance through this revision without installing a trigger. Use PostgreSQL for the pilot and to test this guarantee.

Use a separate migration owner. Give the runtime role schema USAGE, SELECT and INSERT on the audit table, and USAGE on its ID sequence. Grant privileges on other application tables individually. Keep schema CREATE, object ownership, trigger management, elevated server privileges and membership in privileged roles out of the runtime account. Apply and verify the grants for each deployment and restore. This migration does not create roles or change grants. Table owners and privileged operators can remove or disable the protection. A writer can also append inaccurate events, so this control alone does not establish event authenticity or completeness.

### Student check-in attempt

An authenticated student can POST to `/api/v1/student/sessions/{session_id}/check-in` with no body or query parameters. The API uses the student's account and the roster frozen at session start. While the session is open, an initial request and retries return HTTP 200 with the same session ID, student ID, server timestamp and `PENDING_REVIEW` status. An ineligible or unknown session returns 404. Once closed, an eligible student's request returns 409, including retries. A bodyless initial attempt records the check-in time and leaves attendance pending.

### Rotating classroom QR

The assigned faculty account can GET `/api/v1/faculty/sessions/{session_id}/qr` while the session is open. Render the returned `scan_payload` (session ID and opaque proof) as the classroom QR and refresh at the UTC `expires_at` boundary. The response uses `Cache-Control: no-store`. Send the payload only in a JSON body on the existing student check-in endpoint, e.g. `{"qr_payload":"<scanned value>"}`. Use TLS and exclude bodies from telemetry.

Each 15-second UTC window has one deterministic display value per session across workers. The service uses HMAC-SHA256 with a versioned, purpose-specific key derived from the server JWT signing secret, authenticating the session ID and window number. Only the current window is accepted, with no grace period. Synchronize server clocks. Rotating the shared signing secret invalidates outstanding displays and existing login tokens. The display contains no identifiers or personal data.

Different eligible students may use one display. Each student's attempt can acquire its first `qr_verified_at` once, including a pending attempt originally made without a code. A valid retry returns the existing evidence timestamp. Invalid or expired submissions return 422 without writing evidence. Proof submissions are limited to 30 per minute per authenticated student using the shared quota store. Bodyless check-in remains supported. Only the server verification time is persisted. QR alone leaves the attempt pending. A shared live code can be relayed, so accepting it does not establish physical presence.

### BLE room anchor

An administrator registers the dedicated Android phone with `POST /api/v1/admin/rooms/{room_id}/anchors`. Transfer the one-time response credential privately to the operator. The Android app holds it in memory for the current run; the operator must re-enter it after a stop or restart. Use TLS. Keep credentials, advertisements and request bodies out of logs. To replace an anchor, revoke the old registration and register the replacement.

During an open session, the online anchor sends its credential as a Bearer token to `POST /api/v1/anchor/sessions/{session_id}/advertisement`. The response contains `ble_payload` (lowercase hex encoding of 16 opaque bytes) and `expires_at`. It is private and non-cacheable. The [Android Room Anchor](../room-anchor/README.md) advertises those bytes in the foreground and refreshes before expiry. A custom [student build](../student-app/README.md) scans and submits the observed bytes. Framing and rotation have synthetic coverage; a physical phone rehearsal is still needed.

Each anchor can serve one session at a time in its registered room. The server authenticates the anchor and issues a purpose-specific HMAC-SHA256 value truncated to 128 bits, using its random credential, session ID and 30-second UTC generation. Same-window retries return the same value. Issuing for another session replaces that anchor's current advertisement. The database keeps digests of the credential and last issued value. Administrators can inspect registration and last issuance via `GET /api/v1/admin/anchors/{id}` and immediately disable issuance and acceptance via `POST /api/v1/admin/anchors/{id}/revoke`. Last issuance shows API contact only.

An eligible student sends `{"ble_payload":"<observed hex>"}` to the existing check-in endpoint, optionally alongside `qr_payload`. Each supplied proof must validate before any evidence change. The server checks the current advertisement, registration, matching room and session, expiration and open state under lock. Valid BLE evidence adds the first server `ble_verified_at` to the receipt. Historical evidence retains the originating anchor after revocation. Bodyless and QR-only clients remain compatible. The API limits BLE submissions to 30 per minute per student. An advertisement can be shared or relayed. This records presentation of a fresh value, without asserting radio distance, device identity, or final attendance.

### Registered-device check-in

The pilot accepts a P-256 signing key. During institution-verified enrollment, the student generates the key on their device and presents **only** the 65-byte uncompressed X9.62 public point. The administrator verifies the student and the public key together and POSTs `{"public_key_hex":"<lowercase hex>"}` to `/api/v1/admin/students/{student_id}/devices`. Keep the returned registration ID for support. One registration can be active per student. Replacement requires the administrator to verify the recovery request, POST to `/api/v1/admin/devices/{device_id}/revoke`, then enroll a fresh key. Registration and revocation are audited. Previously registered keys cannot be reassigned or reused.

The native app can instead submit the public key to `POST /api/v1/student/device-enrollment` after sign-in. This queues one request without binding the device. The admin portal compares its fingerprint with the one on the student's phone, then approves or rejects it. Approval is audited and cannot replace an active registration. Migration `0011_device_enrollment_queue` adds the request queue. Include its table and ID sequence in the runtime role’s least-privilege deployment grants.

1. The authenticated student POSTs to `/api/v1/student/sessions/{session_id}/device-challenge`. The non-cacheable response gives an ASCII challenge and its UTC expiry. It is valid for 60 seconds for the student's active registration and open, eligible session. A new challenge replaces any previous one for that registration.
2. Sign the exact challenge bytes using ECDSA P-256 with SHA-256. Send `device_proof` with `challenge` and `signature_hex` (lowercase hex, ASN.1 DER signature) in the existing check-in JSON body. QR and BLE evidence can accompany it. Use TLS and exclude request and response bodies from telemetry.
3. The server consumes a valid challenge in the transaction that records evidence. The receipt includes the first `device_verified_at` and, when all three checks complete, the attendance outcome. A repeated signed submission is rejected. After a lost response, the student app can read the saved check-in status without resending the QR, BLE, or signature. An unverifiable device proof on an otherwise valid check-in returns 422 and retains the attempt and its previous evidence and outcome. Recognized evidence fields with unreadable proof values also retain an eligible pending attempt. Unrecognized request fields and malformed JSON are rejected. If signing or registration is unavailable, submit a bodyless pending check-in for faculty review.

Registration, revocation, challenge issuance and proof submission each have a 30-per-minute account quota. The server stores the public key, a digest of the one outstanding challenge, and the registration and server time of first proof. It verifies key possession only. Native clients implement Android Keystore and iOS Secure Enclave-backed signing; hardware support varies, and physical-device interoperability has not been verified end to end. No hardware identifier, attestation claim, or private key is accepted as evidence.

### Faculty attendance review

While a session is open, accepting the last of QR, room BLE and registered-device signature for the same frozen participant records `PRESENT` at version 0. The proofs may arrive together or in separate requests. The outcome and one system-authored `attendance.auto_present` audit event commit with the evidence. On successful check-in the receipt adds `attendance_status: "PRESENT"`. The original attempt field `status: "PENDING_REVIEW"` stays compatible with earlier clients. A bodyless retry recovers the receipt. Previously completed evidence is never reclassified by a read, retry, closure or backfill.
Closing a new session preserves automatic decisions and atomically fills in the remaining outcomes. A student with an attempt but incomplete or unsuccessful verification starts at `PENDING_REVIEW`. A participant with no attempt starts at `ABSENT`. Fetching a challenge alone is not a check-in. The server serializes check-in and closure so the first operation to acquire the session lock takes effect first. Repeating close preserves all decisions.

The assigned faculty member can GET `/api/v1/faculty/sessions/{session_id}/review` after closure. The roster includes the student's name and enrollment number, attempt and evidence timestamps, current outcome, version, and latest review details. To decide a pending case or correct an existing outcome, POST `{"status":"PRESENT","reason":"Confirmed against the signed class register","expected_version":0}` to that path followed by `/{student_id}`. Faculty may choose `PRESENT` or `ABSENT`. A nonblank reason is required. The server records the authenticated reviewer, UTC time, previous and new outcome, reason, student, session and version in the append-only audit log in the same transaction. An exact retry returns the saved decision; a conflicting stale edit returns 409. Evidence and original attempts are preserved.

Historical migration `0010_faculty_review` left earlier frozen participants pending rather than inferring absence from incomplete records. Its downgrade removes recorded outcomes; preserve backups and avoid destructive downgrades.

### Attendance reports

Faculty open **Attendance history and reports** from Class sessions, then choose a teaching assignment. Its semester summary counts distinct students from closed session rosters. The two thresholds overlap: a student above 75% also counts above 60%. Thresholds use the exact ratio of present decisions to all present and absent decisions. Students with no decisions have no percentage. The history date filters apply to the UTC session start date, inclusive, and do not narrow the semester summary.

Each closed session offers one CSV with enrollment number, student name, and current attendance status. Formula-like identifiers and names are escaped for spreadsheet use. The export omits review reasons, evidence, and credentials.

Students open **My attendance report** from Class check-in to see their own semester totals and subject breakdown. Semester totals weight each eligible closed session equally. Pending and unclassified roster entries are reported separately. Reports reflect subsequent faculty corrections.

**Full-semester export.** Faculty can export all their teaching assignments in a selected academic year and semester; administrators can export all assignments for that semester. Both portals can narrow the export to a section. Reports have one row per student, section and subject, grouped across all eligible closed-session roster snapshots in scope. The percentage is Present ÷ (Present + Absent); pending or unclassified records are counted separately, and a student with no decisions has a blank percentage. Current audited corrections are reflected. Open sessions, students not in the frozen roster, and review reasons or device evidence are excluded.

CSV is UTF-8 with a BOM and Excel workbooks use text cells for enrollment numbers and names. If opening CSV in Excel, import the enrollment number column as text to preserve leading zeros. Choose the Excel option to avoid that step. If a report exceeds 25,000 rows, export by section.
