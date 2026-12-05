# APPROVE Backend — Phase 1
Requires Python 3.11+ and PostgreSQL 15+.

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

Set BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD (minimum 16 characters) then run `python scripts/bootstrap_admin.py`. It refuses to create a second administrator.

Roster workbook headers: `enrollment_number`, `full_name`; optional `email`. Preview does not create accounts. Only the administrator who created a pending preview can inspect or confirm it. Previews expire 24 hours after creation by default. Set `ROSTER_PREVIEW_TTL_HOURS` to a positive whole number of hours to change the window for all pending previews. Expired previews remain stored. Upload the workbook again to create a fresh preview. Confirmation returns temporary passwords once; transfer them only through a private approved channel and do not retain them in logs.

Run tests with `pytest`. Before a live pilot, add PostgreSQL integration tests, secure credential delivery, backup/restore exercises, HTTPS, and secrets management.

### Manual faculty sessions

Under `/api/v1`, an administrator posts `faculty_user_id` (from faculty provisioning), `section_id`, and `subject_id` to `/admin/teaching-assignments`. The section and subject must share a branch. Faculty list their assignments at `GET /faculty/teaching-assignments` and start a session with `POST /faculty/sessions`, supplying `assignment_id`, `room_id`, and `topic`.

The start transaction snapshots students with active accounts and active enrollments in the assigned section. The starting faculty member can inspect the snapshot at `GET /faculty/sessions/{id}` and close it with `POST /faculty/sessions/{id}/close`. Repeated closes return the original close time. Opening and closing record session lifecycle events only.

### Pilot request limits

| Route | Key | Default | Environment settings |
|---|---|---|---|
| Login | Client address across usernames | 120 per minute | `LOGIN_PEER_LIMIT`, `LOGIN_WINDOW_SECONDS` |
| Login | Submitted username and client address | 8 per minute | `LOGIN_IDENTITY_PEER_LIMIT`, `LOGIN_WINDOW_SECONDS` |
| Roster preview | Authenticated administrator ID | 10 per minute | `ROSTER_PREVIEW_LIMIT`, `ROSTER_PREVIEW_WINDOW_SECONDS` |

All settings take positive integers. Each admitted login counts before account lookup, including successful logins and unknown usernames. The larger address budget accommodates shared campus networks. Each authorized preview counts before the handler reads the uploaded file or parses the workbook, including invalid workbooks. FastAPI has already parsed and potentially spooled the multipart body at that point. Configure request size and upload time limits at the ingress.

Exhausted quotas return HTTP 429 with `Retry-After` in seconds. Windows align to Unix time boundaries. A burst spanning a boundary can consume two windows' allowances. PostgreSQL workers share atomic counters. Keep worker clocks synchronized and use identical limits and a shared JWT secret. The three key spaces each have 65,536 secret-hashed slots, reused across windows. Unrelated keys can occasionally share a quota. Rotating the secret changes their mapping. The table stores counters and deadlines without raw addresses or usernames.

The application uses the ASGI client address. For a direct deployment start Uvicorn with `--no-proxy-headers`. Behind a reverse proxy, trust only the actual ingress addresses with `--forwarded-allow-ips`, restrict direct backend access, and configure the ingress to replace incoming forwarding headers. With address forwarding disabled, users behind one proxy share its address budget. Tune the limits using expected campus traffic before deployment.
