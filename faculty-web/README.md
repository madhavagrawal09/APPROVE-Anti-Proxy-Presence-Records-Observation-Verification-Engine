# APPROVE faculty workspace

Run the API with migrations applied and an activated synthetic faculty account. An administrator must first set up a teaching assignment and a room. From this directory, with Node.js 22.12+ or 24:

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite. The development server forwards same-origin `/api` requests to `http://127.0.0.1:8000`. Set `APPROVE_DEV_API` to use a different local API. Run `npm run build` to type-check and produce static assets in `dist/`. Serving those assets requires the same origin to route `/api/v1` to the backend and HTTPS outside loopback.

Sign in, select a teaching assignment and room, enter the topic and choose **Start class**. Students scan the displayed code with the APPROVE student app. The portal encodes the API's complete `scan_payload` and refreshes it at the server's 15-second rotation boundary. **Close class** pauses the display and asks for confirmation before ending check-ins.

Tokens stay in tab memory. Reloading the page or signing out leaves an open class running. Sign back in and use **Resume** to reopen its display. The faculty-only `GET /api/v1/faculty/workspace` lists the caller's assignments, open sessions and 20 most recently closed classes, plus the shared room directory. It returns no student records.

After closing a class, stop projecting and choose **Review attendance**. After signing back in, choose the class from **Recent closed classes**. Only opening review fetches the private roster. Each row shows its attendance decision separately from check-in evidence. Choose **Change attendance** to save a new status and a reason. A conflicting edit reloads the current decision for inspection before another change.

For the browser regression tests, run `npx playwright install chromium` once and then `npm test`. Set `CHROMIUM_PATH` to use an installed Chromium executable instead. The tests use synthetic API responses to exercise QR rotation, recovery and review conflicts without a running database.

### Administrator roster imports

Open `/admin` on the same web origin or use **Administrator sign-in** from the faculty sign-in page. Configure a static host to serve the portal entry point at `/admin`. Sign in with an administrator account that has completed its required password change. Choose the destination section and an Excel workbook, then select **Preview workbook** to inspect names, enrollment numbers, emails and row errors. Empty and invalid previews cannot be confirmed. Changing the section or workbook clears the preview.

**Confirm import** creates the student accounts pending activation and enrolls them in the selected section. If confirmation is interrupted, **Check import status** retrieves the batch status. Expired or conflicting previews require a fresh preview. The disposable PostgreSQL browser rehearsal in `scripts/browser-demo/run.sh` exercises the portal with synthetic workbooks.

To issue codes for all newly imported students in the same step, select Excel or CSV and choose
**Import and download activation codes**. The file includes enrollment number, name, and one
expiring code per student. It is returned only on successful confirmation. Treat it as temporary
credentials: share codes individually through an approved private channel and delete the file
when no longer needed. If the download is lost, check the import status before retrying. If the
import succeeded, the original file cannot be retrieved; use **Activate a student** to replace
individual codes as needed. No account is activated and no device is approved by the download.

In **Activate a student**, enter the student's enrollment number and generate a one-time code. This also works for earlier imports. Confirm the student's identity and hand the code over privately. The student opens **Activate account** in the student app or website, chooses a password, then signs in with the enrollment number. Generating a replacement invalidates the previous code.

In **Device binding requests**, refresh the queue after the student signs into the native app. Verify the student and compare the fingerprint shown on their phone with the request. Review and approve the match, or reject an unexpected request. Approval cannot replace an active registration.

### Faculty onboarding

In the administrator portal, open **Faculty onboarding → Set up faculty**. Create a faculty
account with a username, full name, and employee code, or load an existing account by username.
Select a section and one of its branch's subjects, then save the teaching assignment.
For a newly provisioned account, generate the faculty activation code and hand it off privately
with the username. Issuing a new code replaces any earlier one. The faculty member chooses
**Activate faculty account** on the faculty sign-in screen, sets a password, then signs in.
Faculty do not enroll a device. The student device approval flow is unchanged.

### Private admin tools

**Correction history** shows faculty attendance corrections in reverse order, including the actor ID, timestamp, status change, and reason. It is read-only.

**Device approvals** includes a guided replacement: look up the student by enrollment number, verify their identity, and explicitly revoke the old binding with a reason. The replacement phone must separately submit its own key and go through the normal admin approval. Compare the public-key fingerprint shown on the phone before approving, and do not put credentials or activation codes in an audit reason.

### Administrator directory

Open **Directory** in the administrator workspace. **Students** searches names and
enrollment numbers and filters active enrollments by year, semester, branch, and
section. A student with no active enrollment appears as not assigned when filters
are clear. **Faculty** searches names and employee codes and lists recorded
teaching assignments by subject, section, and term. Both views are
paginated, and restricted to signed-in administrators.

For a name correction, select **Correct name** in a directory row and enter the
corrected value and the reason. A stale edit asks you to reload instead of
overwriting a newer correction. **Add assignment** on a faculty row validates
the subject and section and requires a reason. Both actions are audited.
Neither action changes sign-in credentials, device approvals, enrollment
membership, or past attendance decisions. Removing teaching assignments is not supported.


**Transfer** moves the selected enrollment to another section in the same academic year
and semester, including across branches. **De-enroll** ends the selected enrollment
without deleting the student. Both require an explicit confirmation and a reason.
Opened sessions and earlier attendance are unchanged. **Audit history** shows
allowlisted roster, name, teaching assignment, and attendance events with the
actor, time, and any recorded reason. Credentials and raw security logs are excluded.

Administrator sign-in expires after 15 minutes without recorded user activity,
or four hours from login, whichever comes first. A warning appears about one
minute before the session ends. Background requests and access-token refreshes
do not reset either deadline. Refreshing the page still clears the in-memory
credentials. Deployment requires migration 0012 and runtime access to the two
new session tables. Existing administrator sessions must sign in again.
