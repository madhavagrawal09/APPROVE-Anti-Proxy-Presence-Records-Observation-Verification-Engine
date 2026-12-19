# APPROVE faculty and admin portal

A React, TypeScript, and Vite web app with two role-specific entry points: faculty at `/` and administrators at `/admin`. Both are served from the same static build on staging.

## Run locally

Use Node 24, and start the [backend](../backend/README.md) with migrations applied and synthetic accounts. An operator prepares the academic year, semester, branch, section, subjects, and rooms before onboarding accounts or teaching assignments.

```sh
npm ci
npm run dev
```

Vite forwards `/api` to `http://127.0.0.1:8000` by default. Set `APPROVE_DEV_API` for a different local backend. Use `npm run build` to type-check and produce `dist/`. An HTTPS static host must serve the entry point at both `/` and `/admin` and route same-origin `/api/v1` requests to the backend. The portal uses relative API URLs. See the [browser rehearsal](../docs/BROWSER-DEMO.md) for the synthetic setup.

## Faculty workflow

1. Sign in, select an assigned subject and section and a room, enter the class topic, and choose **Start class**. The QR refreshes at the server's 15-second boundary.
2. Project the QR without showing private attendance counts, review notices, or controls. Reloading the portal or signing out does not close the session. Sign back in and use **Resume**.
3. Close the class, stop projecting, and open **Review attendance**. Check-in evidence is distinct from the attendance decision. To correct an outcome, choose **Change attendance**, select a status, and enter a reason. If another edit wins first, the portal reloads the current decision rather than silently overwriting it.
4. Open **Attendance history and reports** for closed-session CSVs or semester reports. Faculty exports are scoped to their own assignments.

## Administrator workflow

| Screen | What it does |
| --- | --- |
| **Roster import** | Select a section and preview an Excel workbook before confirming. Installations can **Confirm import** without codes, or **Import and download activation codes** in CSV or Excel for newly created pending accounts. |
| **Directory → Students** | Search by name or enrollment number; filter by year, semester, branch and section; correct names; transfer enrollments within the same academic year and semester; and de-enroll without deleting accounts or rewriting prior attendance. |
| **Directory → Faculty** / **Faculty accounts** | View teaching assignments, correct names, provision a faculty account, assign a subject and section, and issue a one-time first-login code. Faculty accounts do not enroll student devices. |
| **Device approvals** | Verify the student and compare the public-key fingerprint shown on their phone before approving. A replacement requires an explicit, reasoned revocation of the old binding and a separate approval for the new one. |
| **Semester reports** | Download CSV or Excel for the entire selected semester or one section. Attendance percentages reflect closed-session decisions and audited corrections; pending entries are counted separately. |
| **Audit history** | Read the actor, time, changes and recorded reason for supported actions. Select **Attendance corrections** to see faculty corrections. There is no separate Correction History tab. |

### Roster import and individual code reissue

Use `enrollment_number` and `full_name` headers; `email` is optional. The upload limit is 5 MB. Invalid or empty previews cannot be confirmed. Changing the workbook or destination clears the preview.

Activation downloads contain the enrollment number, name and expiring one-time code, not a password or a device approval. Treat the file as temporary credentials and share codes individually through an approved private channel. If the download is interrupted, **Check import status** before retrying. If the import already succeeded, the original plaintext file cannot be fetched again.

For a lost, expired, or undelivered individual code, open **Directory → Students → Reissue a student code**. Verify the student and enter their enrollment number. A new code replaces the prior one; it does not reset a password for an already-activated account. Students open **Activate account**, set a password, and sign in with their enrollment number. There is no standalone Student Activation tab.

### Sessions and existing records

Admin sessions time out after 15 minutes without activity or four hours since login, with a warning about one minute before sign-out. The backend enforces both deadlines; background requests do not extend them. Reloading clears in-memory credentials. Faculty and student sign-in behavior is different. Deployment of the admin timeout requires migration `0012_admin_login_sessions` and the runtime grants documented in the backend guide.

Transfers, enrollments ending, and name/assignment edits are scoped and audited where appropriate. Do not enter credentials, activation codes, or sensitive student details in an audit reason. Assignment removal and password recovery for active accounts are not part of this portal.

## Test and pilot verification

Run `npx playwright install chromium` once, then `npm test`. Set `CHROMIUM_PATH` to use an installed browser. Portal regression tests use synthetic API responses; the [end-to-end browser demo](../docs/BROWSER-DEMO.md) also exercises a disposable PostgreSQL-backed service. Before handoff, rehearse onboarding, an interrupted import, device replacement, class closure and correction, and report reconciliation with synthetic data. Do not treat simulated proof as a physical device test.
