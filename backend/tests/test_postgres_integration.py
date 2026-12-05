"""Set APPROVE_TEST_DATABASE_URL to a disposable PostgreSQL database to run."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import io
import os
from pathlib import Path
import subprocess
import sys
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from openpyxl import Workbook
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from app.core import hash_password
from app.db import AttendanceSession, AuditLog, Section, SessionParticipant, TeachingAssignment
from app.db import Enrollment, Role, RosterImport, RosterRow, Student, User, UserRole, get_db
from app.main import app

BACKEND = Path(__file__).resolve().parents[1]
ADMIN = "admin@example.invalid"
PASSWORD = "fixture-only-admin-password"
ROWS = [("TEST-01", "Test One"), ("TEST-02", "Test Two")]


@pytest.fixture
def database():
    raw_url = os.getenv("APPROVE_TEST_DATABASE_URL")
    if not raw_url:
        pytest.skip("set APPROVE_TEST_DATABASE_URL for PostgreSQL integration tests")
    url = make_url(raw_url)
    assert url.get_backend_name() == "postgresql"
    schema = "approve_test_" + uuid4().hex
    control = create_engine(url)
    scoped_url = url.update_query_dict({"options": f"-csearch_path={schema}"})
    engine = create_engine(scoped_url)
    with control.begin() as conn:
        conn.execute(text(f"CREATE SCHEMA {schema}"))
    try:
        env = dict(os.environ, DATABASE_URL=scoped_url.render_as_string(hide_password=False),
                   BOOTSTRAP_ADMIN_EMAIL=ADMIN, BOOTSTRAP_ADMIN_PASSWORD=PASSWORD)
        for command in (["-m", "alembic", "upgrade", "head"],
                        ["scripts/seed_roles.py"], ["scripts/bootstrap_admin.py"]):
            subprocess.run([sys.executable, *command], cwd=BACKEND, env=env, check=True)
        yield sessionmaker(engine)
    finally:
        engine.dispose()
        with control.begin() as conn:
            conn.execute(text(f"DROP SCHEMA {schema} CASCADE"))
        control.dispose()


@pytest.fixture
def client(database):
    def session():
        with database() as db:
            yield db

    app.dependency_overrides[get_db] = session
    try:
        with TestClient(app, base_url="http://testserver/api/v1/") as api:
            yield api
    finally:
        del app.dependency_overrides[get_db]


def login(client, username, password):
    response = client.post("auth/login", json={"username": username, "password": password})
    assert response.status_code == 200
    return {"Authorization": "Bearer " + response.json()["access_token"]}


def post(client, path, payload):
    response = client.post(path, json=payload)
    assert response.status_code == 200
    return response.json()


def test_admin_login_and_role_enforcement(client):
    payload = {"name": "Test Department"}
    assert client.post("departments", json=payload).status_code == 401
    client.headers.update(login(client, ADMIN, PASSWORD))
    assert client.get("auth/me").json()["roles"] == ["admin"]
    post(client, "departments", payload)
    faculty = post(client, "admin/faculty", {"username": "fixture-faculty",
                   "employee_code": "TEST-F", "full_name": "Test Faculty"})
    client.headers.update(login(client, faculty["username"], faculty["temporary_password"]))
    assert client.get("auth/me").json()["roles"] == ["faculty"]
    assert client.post("departments", json={"name": "Another Department"}).status_code == 403


@pytest.fixture
def preview(client):
    client.headers.update(login(client, ADMIN, PASSWORD))
    department = post(client, "departments", {"name": "Test Department"})
    branch = post(client, "branches", {"department_id": department["id"], "code": "T", "name": "Test"})
    year = post(client, "academic-years", {"label": "Test Year"})
    semester = post(client, "semesters", {"academic_year_id": year["id"], "number": 1})
    section = post(client, "sections", {"branch_id": branch["id"], "semester_id": semester["id"],
                                        "name": "Test Section"})
    workbook = Workbook()
    workbook.active.append(["enrollment_number", "full_name"])
    for row in ROWS:
        workbook.active.append(row)
    content = io.BytesIO()
    workbook.save(content)
    response = client.post("admin/roster-imports/preview", params={"section_id": section["id"]},
                           files={"file": ("test.xlsx", content.getvalue())})
    assert response.status_code == 200
    batch = response.json()
    assert (batch["total_rows"], batch["valid_rows"], batch["errors"]) == (len(ROWS), len(ROWS), [])
    return batch["import_id"], section["id"]


def test_preview_creates_no_students(client, database, preview):
    batch, _ = preview
    detail = client.get(f"admin/roster-imports/{batch}").json()
    assert detail["status"] == "preview"
    assert [(r["enrollment_number"], r["full_name"]) for r in detail["rows"]] == ROWS
    with database() as db:
        assert db.query(Student).count() == db.query(Enrollment).count() == 0
        assert db.query(User.username).all() == [(ADMIN,)]


def test_confirm_creates_students_and_enrollments(client, database, preview):
    batch, section = preview
    response = client.post(f"admin/roster-imports/{batch}/confirm")
    assert response.status_code == 200
    assert response.json()["created_students"] == len(ROWS)
    with database() as db:
        assert db.query(Student).count() == db.query(Enrollment).count() == len(ROWS)
        records = (db.query(Student.enrollment_number, Student.full_name, User.username,
                            Role.name, Enrollment.section_id)
                   .select_from(Student).join(User).join(UserRole).join(Role)
                   .join(Enrollment, Enrollment.student_id == Student.id)
                   .order_by(Student.enrollment_number).all())
        assert records == [(number, name, number, "student", section) for number, name in ROWS]


@pytest.fixture
def other_admin(database):
    username = "second-admin@example.invalid"
    with database() as db:
        user = User(username=username, password_hash=hash_password(PASSWORD))
        db.add(user)
        db.flush()
        role = db.query(Role).filter_by(name="admin").one()
        db.add(UserRole(user_id=user.id, role_id=role.id))
        db.commit()
    return username


@pytest.mark.parametrize("reason", ["other_admin", "expired", "invalid"])
def test_rejected_confirmation_preserves_preview(client, database, preview, other_admin, reason, monkeypatch):
    batch_id, _ = preview
    path = f"admin/roster-imports/{batch_id}"
    if reason == "other_admin":
        client.headers.update(login(client, other_admin, PASSWORD))
        assert client.get("auth/me").json()["roles"] == ["admin"]
    elif reason == "expired":
        from app.main import cfg
        monkeypatch.setattr(cfg, "roster_preview_ttl_hours", 1)
        with database() as db:
            db.get(RosterImport, batch_id).created_at = datetime.now(timezone.utc) - timedelta(hours=2)
            db.commit()
    else:
        with database() as db:
            row = db.query(RosterRow).filter_by(import_id=batch_id).order_by(RosterRow.id.desc()).first()
            row.errors = ["Invalid fixture row"]
            db.commit()

    if reason == "invalid":
        assert client.post(path + "/confirm").status_code == 409
    else:
        for method, suffix in [(client.get, ""), (client.post, "/confirm")]:
            denied = method(path + suffix)
            missing = method("admin/roster-imports/0" + suffix)
            assert denied.status_code == missing.status_code == 404
            assert denied.json() == missing.json()

    with database() as db:
        assert db.get(RosterImport, batch_id).status == "preview"
        assert db.query(User).count() == 2
        assert db.query(Student).count() == db.query(Enrollment).count() == 0


def test_confirmed_import_remains_readable_and_cannot_be_reconfirmed(client, database, preview, other_admin):
    batch_id, _ = preview
    path = f"admin/roster-imports/{batch_id}"
    assert client.post(path + "/confirm").status_code == 200
    with database() as db:
        db.get(RosterImport, batch_id).created_at = datetime.now(timezone.utc) - timedelta(days=7)
        db.commit()
    client.headers.update(login(client, other_admin, PASSWORD))
    detail = client.get(path)
    assert detail.status_code == 200
    assert detail.json()["status"] == "confirmed"
    assert client.post(path + "/confirm").status_code == 404
    with database() as db:
        assert db.query(Student).count() == db.query(Enrollment).count() == len(ROWS)


@pytest.fixture
def teaching(client, database, preview):
    import_id, section_id = preview
    credentials = client.post(f"admin/roster-imports/{import_id}/confirm").json()["credentials"]
    with database() as db:
        section = db.get(Section, section_id)
        branch_id, semester_id = section.branch_id, section.semester_id
    subject = post(client, "subjects", {"branch_id": branch_id, "name": "Test subject", "code": "TEST"})
    room = post(client, "rooms", {"name": "Test room"})
    faculty = post(client, "admin/faculty", {"username": "teacher", "employee_code": "T1", "full_name": "Teacher"})
    assignment = {"faculty_user_id": faculty["user_id"], "section_id": section_id, "subject_id": subject["id"]}
    assignment_id = post(client, "admin/teaching-assignments", assignment)["id"]
    return {"assignment": assignment, "branch_id": branch_id, "semester_id": semester_id,
            "start": {"assignment_id": assignment_id, "room_id": room["id"], "topic": "Test topic"},
            "teacher": login(client, "teacher", faculty["temporary_password"]),
            "student": login(client, credentials[0]["username"], credentials[0]["temporary_password"])}


def test_session_snapshot_and_concurrent_close(client, database, teaching):
    assignment = teaching["assignment"]
    sibling = post(client, "sections", {"branch_id": teaching["branch_id"], "semester_id": teaching["semester_id"],
                                        "name": "Other section"})
    with database() as db:
        first, second = db.query(Enrollment).order_by(Enrollment.student_id).all()
        included, excluded = first.student_id, second.student_id
        second.is_active = False
        db.add(Enrollment(student_id=excluded, section_id=sibling["id"]))
        db.commit()

    client.headers.update(teaching["teacher"])
    start = teaching["start"]
    assert client.get("faculty/teaching-assignments").json() == [
        {"id": start["assignment_id"], "subject_id": assignment["subject_id"], "section_id": assignment["section_id"]}]
    opened = post(client, "faculty/sessions", start)
    path = f"faculty/sessions/{opened['id']}"
    with database() as db:
        for enrollment in db.query(Enrollment).filter_by(section_id=assignment["section_id"]):
            enrollment.is_active = not enrollment.is_active
        db.commit()
    detail = client.get(path).json()
    assert detail == {**start, **opened, "closed_at": None, "student_ids": [included],
                      "section_id": assignment["section_id"], "subject_id": assignment["subject_id"],
                      "semester_id": teaching["semester_id"], "branch_id": teaching["branch_id"]}
    with ThreadPoolExecutor(max_workers=2) as pool:
        replies = list(pool.map(lambda _: client.post(path + "/close"), range(2)))
    assert all(response.status_code == 200 for response in replies)
    closed = replies[0].json()
    assert closed == replies[1].json() == client.post(path + "/close").json()
    assert datetime.fromisoformat(closed["closed_at"]) >= datetime.fromisoformat(opened["started_at"])
    assert client.get(path).json() == {**detail, "closed_at": closed["closed_at"]}
    with database() as db:
        events = db.query(AuditLog.action).filter_by(entity_type="attendance_session", entity_id=str(opened["id"]))
        assert sorted(action for action, in events) == ["session.close", "session.start"]


def test_session_role_and_assignment_scope(client, database, teaching):
    other = post(client, "admin/faculty", {"username": "other", "employee_code": "T2", "full_name": "Other"})
    other_token = login(client, "other", other["temporary_password"])
    client.headers.update(teaching["teacher"])
    start = teaching["start"]
    path = f"faculty/sessions/{post(client, 'faculty/sessions', start)['id']}"
    assert client.post("admin/teaching-assignments", json=teaching["assignment"]).status_code == 403
    for token, expected in [(other_token, 404), (teaching["student"], 403)]:
        client.headers.update(token)
        assert client.post("faculty/sessions", json=start).status_code == expected
        assert client.get(path).status_code == expected
        assert client.post(path + "/close").status_code == expected
    client.headers.pop("Authorization")
    assert client.get(path).status_code == 401
    with database() as db:
        assert db.query(AttendanceSession).one().closed_at is None


def test_invalid_assignments_and_session_inputs(client, database, teaching):
    assignment = teaching["assignment"]
    dep = post(client, "departments", {"name": "Other department"})
    branch = post(client, "branches", {"department_id": dep["id"], "name": "Other", "code": "O"})
    subject = post(client, "subjects", {"branch_id": branch["id"], "name": "Other subject", "code": "O"})
    for change, expected in [({}, 409), ({"subject_id": subject["id"]}, 422), ({"faculty_user_id": -1}, 404),
                             ({"section_id": -1}, 404), ({"subject_id": -1}, 404)]:
        assert client.post("admin/teaching-assignments", json=assignment | change).status_code == expected
    client.headers.update(teaching["teacher"])
    for change, expected in [({"room_id": -1}, 404), ({"topic": "   "}, 422), ({"faculty_user_id": 1}, 422)]:
        assert client.post("faculty/sessions", json=teaching["start"] | change).status_code == expected
    with database() as db:
        assert db.query(TeachingAssignment).count() == 1
        assert db.query(AttendanceSession).count() == db.query(SessionParticipant).count() == 0


@pytest.fixture
def quota_clock(monkeypatch):
    from app import rate_limits
    from app.main import cfg

    clock = [601.25]
    monkeypatch.setattr(rate_limits, "time", lambda: clock[0])
    monkeypatch.setattr(cfg, "login_window_seconds", 60)
    monkeypatch.setattr(cfg, "roster_preview_window_seconds", 60)
    return clock


def test_login_quota_identity_isolation_and_recovery(client, monkeypatch, quota_clock):
    from app.main import cfg

    monkeypatch.setattr(cfg, "login_identity_peer_limit", 2)
    for name in (ADMIN, "unknown@example.invalid"):
        credentials = {"username": name, "password": "wrong-test-password"}
        for _ in range(2):
            assert client.post("auth/login", json=credentials).status_code == 401
        denied = client.post("auth/login", json=credentials)
        assert denied.status_code == 429
        assert denied.json() == {"detail": "Too many requests"}
        assert denied.headers["Retry-After"] == "59"
    quota_clock[0] = 659.5
    denied = client.post("auth/login", json={"username": ADMIN, "password": PASSWORD})
    assert denied.status_code == 429
    assert denied.headers["Retry-After"] == "1"
    quota_clock[0] = 660
    assert login(client, ADMIN, PASSWORD)


def test_login_peer_quota_shared_across_usernames(client, monkeypatch, quota_clock):
    from app.main import cfg

    monkeypatch.setattr(cfg, "login_peer_limit", 3)
    def attempt(index):
        return client.post("auth/login", json={"username": f"fixture-{index}", "password": PASSWORD},
                           headers={"X-Forwarded-For": f"192.0.2.{index}"})
    with ThreadPoolExecutor(max_workers=5) as pool:
        replies = list(pool.map(attempt, range(5)))
    assert sorted(response.status_code for response in replies) == [401, 401, 401, 429, 429]
    with TestClient(app, base_url="http://testserver/api/v1/", client=("192.0.2.50", 1234)) as other_peer:
        assert login(other_peer, ADMIN, PASSWORD)


def test_preview_quota_per_admin_before_workbook_processing(client, other_admin, quota_clock, monkeypatch, database):
    from app import main

    monkeypatch.setattr(main.cfg, "roster_preview_limit", 1)
    client.headers.update(login(client, ADMIN, PASSWORD))
    dep = post(client, "departments", {"name": "Test department"})
    branch = post(client, "branches", {"department_id": dep["id"], "name": "Test", "code": "Q"})
    year = post(client, "academic-years", {"label": "Test year"})
    semester = post(client, "semesters", {"academic_year_id": year["id"], "number": 1})
    section = post(client, "sections", {"branch_id": branch["id"], "semester_id": semester["id"], "name": "Q"})
    workbook = Workbook()
    workbook.active.append(["enrollment_number", "full_name"])
    workbook.active.append(ROWS[0])
    content = io.BytesIO()
    workbook.save(content)
    def upload():
        return client.post("admin/roster-imports/preview", params={"section_id": section["id"]},
                           files={"file": ("quota.xlsx", content.getvalue())})

    client.headers.pop("Authorization")
    assert upload().status_code == 401
    client.headers.update(login(client, ADMIN, PASSWORD))
    assert upload().status_code == 200
    with monkeypatch.context() as patch:
        def unexpected_parse(*args):
            pytest.fail("Limited workbook reached the parser")
        patch.setattr(main, "parse_roster", unexpected_parse)
        limited = upload()
        assert limited.status_code == 429
        assert limited.headers["Retry-After"] == "59"
    client.headers.update(login(client, other_admin, PASSWORD))
    assert upload().status_code == 200
    quota_clock[0] = 660
    client.headers.update(login(client, ADMIN, PASSWORD))
    assert upload().status_code == 200
    with database() as db:
        assert db.query(RosterImport).count() == 3
