"""Set APPROVE_TEST_DATABASE_URL to a disposable PostgreSQL database to run."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import csv
import io
import json
import os
from pathlib import Path
import subprocess
import sys
from threading import Barrier
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from openpyxl import Workbook, load_workbook
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker

from app.core import hash_password
from app.db import AttendanceAttempt, AttendanceOutcome, AttendanceSession, AuditLog, Section, SessionParticipant, TeachingAssignment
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
                   BOOTSTRAP_ADMIN_EMAIL=ADMIN, BOOTSTRAP_ADMIN_PASSWORD=PASSWORD + "-bootstrap")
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
def bootstrap_client(database):
    def session():
        with database() as db:
            yield db

    app.dependency_overrides[get_db] = session
    try:
        with TestClient(app, base_url="http://testserver/api/v1/") as api:
            yield api
    finally:
        del app.dependency_overrides[get_db]


@pytest.fixture
def client(bootstrap_client):
    # Use a separate peer so bootstrap traffic does not affect quota tests.
    with TestClient(app, base_url="http://testserver/api/v1/", client=("bootstrap", 1)) as setup:
        headers = login(setup, ADMIN, PASSWORD + "-bootstrap")
        response = setup.post("auth/change-password", headers=headers, json={
            "current_password": PASSWORD + "-bootstrap", "new_password": PASSWORD})
        assert response.status_code == 200
    return bootstrap_client


def activated_login(client, account):
    issued = client.post(f"admin/users/{account['user_id']}/activation")
    assert issued.status_code == 200
    assert issued.headers["Cache-Control"] == "no-store"
    post(client, "auth/activate", {"code": issued.json()["code"], "new_password": PASSWORD})
    return login(client, account["username"], PASSWORD)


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
    assert client.get("admin/sections").status_code == 401
    assert client.post("departments", json=payload).status_code == 401
    client.headers.update(login(client, ADMIN, PASSWORD))
    assert client.get("auth/me").json()["roles"] == ["admin"]
    post(client, "departments", payload)
    faculty = post(client, "admin/faculty", {"username": "fixture-faculty",
                   "employee_code": "TEST-F", "full_name": "Test Faculty"})
    client.headers.update(activated_login(client, faculty))
    assert client.get("auth/me").json()["roles"] == ["faculty"]
    assert client.get("admin/sections").status_code == 403
    assert client.post("departments", json={"name": "Another Department"}).status_code == 403


@pytest.fixture
def preview(client, request):
    roster = getattr(request, "param", ROWS)
    client.headers.update(login(client, ADMIN, PASSWORD))
    department = post(client, "departments", {"name": "Test Department"})
    branch = post(client, "branches", {"department_id": department["id"], "code": "T", "name": "Test"})
    year = post(client, "academic-years", {"label": "Test Year"})
    semester = post(client, "semesters", {"academic_year_id": year["id"], "number": 1})
    section = post(client, "sections", {"branch_id": branch["id"], "semester_id": semester["id"],
                                        "name": "Test Section"})
    workbook = Workbook()
    workbook.active.append(["enrollment_number", "full_name"])
    for row in roster:
        workbook.active.append(row)
    content = io.BytesIO()
    workbook.save(content)
    response = client.post("admin/roster-imports/preview", params={"section_id": section["id"]},
                           files={"file": ("test.xlsx", content.getvalue())})
    assert response.status_code == 200
    batch = response.json()
    assert (batch["total_rows"], batch["valid_rows"], batch["errors"]) == (len(roster), len(roster), [])
    return batch["import_id"], section["id"]


def test_preview_creates_no_students(client, database, preview):
    batch, section = preview
    sections = client.get("admin/sections")
    assert sections.headers["Cache-Control"] == "no-store"
    with database() as db:
        semester_id = db.get(Section, section).semester_id
    assert sections.json() == [{"id": section, "name": "Test Section", "branch": "T",
                               "semester": 1, "semester_id": semester_id, "academic_year": "Test Year"}]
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
        user = User(username=username, password_hash=hash_password(PASSWORD), must_change_password=False)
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
    accounts = client.post(f"admin/roster-imports/{import_id}/confirm").json()["accounts"]
    with database() as db:
        section = db.get(Section, section_id)
        branch_id, semester_id = section.branch_id, section.semester_id
    subject = post(client, "subjects", {"branch_id": branch_id, "name": "Test subject", "code": "TEST"})
    room = post(client, "rooms", {"name": "Test room"})
    faculty = post(client, "admin/faculty", {"username": "teacher", "employee_code": "T1", "full_name": "Teacher"})
    assignment = {"faculty_user_id": faculty["user_id"], "section_id": section_id, "subject_id": subject["id"]}
    assignment_id = post(client, "admin/teaching-assignments", assignment)["id"]
    return {"accounts": accounts, "assignment": assignment, "branch_id": branch_id, "semester_id": semester_id,
            "start": {"assignment_id": assignment_id, "room_id": room["id"], "topic": "Test topic"},
            "teacher": activated_login(client, faculty),
            "student": activated_login(client, accounts[0])}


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
    other_token = activated_login(client, other)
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


def test_faculty_progress_is_private_and_distinguishes_attempts_from_present(client, teaching, monkeypatch):
    other = post(client, "admin/faculty", {"username": "progress-other", "employee_code": "PR2",
                                         "full_name": "Other faculty"})
    outsider = activated_login(client, other)
    teacher, student = teaching["teacher"], teaching["student"]
    sid = client.post("faculty/sessions", headers=teacher, json=teaching["start"]).json()["id"]
    path = f"faculty/sessions/{sid}/check-in-progress"
    initial = client.get(path, headers=teacher)
    assert initial.status_code == 200 and initial.headers["Cache-Control"] == "no-store"
    assert initial.json() == {"eligible": 2, "attempted": 0, "present": 0}
    assert client.get(path, headers=outsider).status_code == 404
    assert client.get(path, headers=student).status_code == 403
    with TestClient(app, base_url="http://testserver/api/v1/") as anonymous:
        assert anonymous.get(path).status_code == 401
    # A QR-only check-in counts as an attempt, not as a Present decision.
    monkeypatch.setattr("app.main.now", lambda: datetime(2100, 1, 1, tzinfo=timezone.utc))
    qr = client.get(f"faculty/sessions/{sid}/qr", headers=teacher).json()["qr_payload"]
    assert client.post(f"student/sessions/{sid}/check-in", headers=student, json={"qr_payload": qr}).status_code == 200
    assert client.get(path, headers=teacher).json() == {"eligible": 2, "attempted": 1, "present": 0}
    client.post(f"faculty/sessions/{sid}/close", headers=teacher).raise_for_status()
    roster = client.get(f"faculty/sessions/{sid}/review", headers=teacher).json()
    no_show = next(row for row in roster if row["status"] == "ABSENT")
    client.post(f"faculty/sessions/{sid}/review/{no_show['student_id']}", headers=teacher,
                json={"expected_version": no_show["version"], "status": "PRESENT",
                      "reason": "Verified from the signed class register"}).raise_for_status()
    assert client.get(path, headers=teacher).json() == {"eligible": 2, "attempted": 1, "present": 1}


def test_review_notifications_follow_attempt_and_resolution(client, teaching, monkeypatch):
    teacher, student = teaching["teacher"], teaching["student"]
    other = post(client, "admin/faculty", {"username": "notify-other", "employee_code": "N2",
                                         "full_name": "Other faculty"})
    outsider = activated_login(client, other)
    sid = client.post("faculty/sessions", headers=teacher, json=teaching["start"]).json()["id"]
    path = "faculty/review-notifications"
    assert client.get(path, headers=teacher).json() == []
    assert client.get(path, headers=student).status_code == 403
    assert client.get(path, headers=client.headers).status_code == 403
    monkeypatch.setattr("app.main.now", lambda: datetime(2030, 1, 1, tzinfo=timezone.utc))
    qr = client.get(f"faculty/sessions/{sid}/qr", headers=teacher).json()["qr_payload"]
    for _ in range(2):
        result = client.post(f"student/sessions/{sid}/check-in", headers=student, json={"qr_payload": qr})
        assert result.json()["status"] == "PENDING_REVIEW"
    notice = client.get(path, headers=teacher)
    assert notice.headers["Cache-Control"] == "no-store"
    assert notice.json() == [{**teaching["start"], "id": sid, "closed_at": None, "pending": 1}]
    assert client.get(path, headers=outsider).json() == []
    closed = client.post(f"faculty/sessions/{sid}/close", headers=teacher).json()
    assert client.get(path, headers=teacher).json() == [{
        **teaching["start"], "id": sid, "closed_at": closed["closed_at"], "pending": 1,
    }]
    review = f"faculty/sessions/{sid}/review"
    row = next(x for x in client.get(review, headers=teacher).json() if x["status"] == "PENDING_REVIEW")
    client.post(f"{review}/{row['student_id']}", headers=teacher, json={
        "expected_version": row["version"], "status": "PRESENT", "reason": "Verified from class record",
    }).raise_for_status()
    assert client.get(path, headers=teacher).json() == []


def test_student_can_recover_own_saved_check_in_without_resubmitting(client, teaching, monkeypatch):
    teacher, student = teaching["teacher"], teaching["student"]
    other = activated_login(client, teaching["accounts"][1])
    sid = client.post("faculty/sessions", headers=teacher, json=teaching["start"]).json()["id"]
    path = f"student/sessions/{sid}/check-in-status"
    empty = {"session_id": sid, "closed": False, "status": "NO_ATTEMPT",
             "attempted_at": None, "qr_verified": False}
    assert client.get(path, headers=student).json() == empty
    assert client.get(path, headers=teacher).status_code == 403
    assert client.get("student/sessions/0/check-in-status", headers=student).status_code == 404
    fixed = datetime(2030, 1, 1, tzinfo=timezone.utc)
    monkeypatch.setattr("app.main.now", lambda: fixed)
    qr = client.get(f"faculty/sessions/{sid}/qr", headers=teacher).json()["qr_payload"]
    client.post(f"student/sessions/{sid}/check-in", headers=student, json={"qr_payload": qr}).raise_for_status()
    saved = client.get(path, headers=student)
    assert saved.headers["Cache-Control"] == "no-store"
    assert datetime.fromisoformat(saved.json()["attempted_at"]) == fixed
    assert saved.json() == {**empty, "status": "PENDING_REVIEW",
                            "attempted_at": saved.json()["attempted_at"], "qr_verified": True}
    assert client.get(path, headers=other).json() == empty
    client.post(f"faculty/sessions/{sid}/close", headers=teacher).raise_for_status()
    assert client.get(path, headers=student).json() == {**saved.json(), "closed": True}
    assert client.get(path, headers=other).json() == {**empty, "closed": True, "status": "ABSENT"}


def test_faculty_workspace_lists_only_own_classes(client, database, teaching):
    path = "faculty/workspace"
    other = post(client, "admin/faculty", {"username": "alternate", "employee_code": "T2", "full_name": "Other"})
    other_token = activated_login(client, other)
    assert client.get(path).status_code == 403
    assert client.get(path, headers=teaching["student"]).status_code == 403
    client.headers.update(teaching["teacher"])
    start = teaching["start"]
    opened = post(client, "faculty/sessions", start)
    response = client.get(path)
    assert response.headers["Cache-Control"] == "no-store"
    data = response.json()
    assert data["assignments"] == [{"id": start["assignment_id"], "code": "TEST", "subject": "Test subject",
                                    "section": "Test Section", "section_id": teaching["assignment"]["section_id"],
                                    "branch": "T", "semester": 1, "semester_id": teaching["semester_id"],
                                    "academic_year": "Test Year"}]
    assert data["rooms"] == [{"id": start["room_id"], "name": "Test room", "building": None}]
    assert data["sessions"] == [{"id": opened["id"], **start}]
    assert data["recent_closed"] == []
    closed = client.post(f"faculty/sessions/{opened['id']}/close").json()
    assert client.get(path).json()["recent_closed"] == [{**start, **closed}]
    assert client.get(path, headers=other_token).json() == {
        "assignments": [], "rooms": data["rooms"], "sessions": [], "recent_closed": []}
    assert client.get(path).json()["sessions"] == []
    with database() as db:
        instant = datetime.now(timezone.utc)
        additional = [AttendanceSession(**start, closed_at=instant) for _ in range(21)]
        db.add_all(additional)
        db.flush()
        newest = sorted((s.id for s in additional), reverse=True)[:20]
        db.commit()
    assert [s["id"] for s in client.get(path).json()["recent_closed"]] == newest
    client.headers.pop("Authorization")
    assert client.get(path).status_code == 401


def test_pending_check_in_and_retries(client, database, teaching):
    opened = client.post("faculty/sessions", json=teaching["start"], headers=teaching["teacher"]).json()
    path = f"student/sessions/{opened['id']}/check-in"
    assert client.post(path).status_code == 403  # admin
    assert client.post(path, headers=teaching["teacher"]).status_code == 403
    client.headers.pop("Authorization")
    assert client.post(path).status_code == 401
    client.headers.update(teaching["student"])
    assert client.post(path, json={"student_id": 2, "verified": True}).status_code == 422
    assert client.post(path, params={"status": "VERIFIED_PRESENT"}).status_code == 422
    with database() as db:
        assert db.query(AttendanceAttempt).count() == 0
        student = db.query(Student).filter_by(enrollment_number=ROWS[0][0]).one()
        student_id = student.id
        db.query(Enrollment).filter_by(student_id=student_id).update({"is_active": False})
        db.commit()
    barrier = Barrier(2)

    def submit(_):
        barrier.wait(timeout=10)
        return client.post(path)

    with ThreadPoolExecutor(max_workers=2) as pool:
        replies = list(pool.map(submit, range(2)))
    assert [r.status_code for r in replies] == [200, 200]
    receipt = replies[0].json()
    assert receipt == replies[1].json() == client.post(path).json()
    assert receipt == {"session_id": opened["id"], "student_id": student_id,
                       "attempted_at": receipt["attempted_at"], "status": "PENDING_REVIEW"}
    with database() as db:
        attempt = db.query(AttendanceAttempt).one()
        assert attempt.attempted_at == datetime.fromisoformat(receipt["attempted_at"])
    with database() as db:
        db.add(AttendanceAttempt(session_id=opened["id"], student_id=student_id))
        with pytest.raises(IntegrityError):
            db.commit()
    assert client.post(f"faculty/sessions/{opened['id']}/close", headers=teaching["teacher"]).status_code == 200
    assert client.post(path).status_code == 409
    with database() as db:
        assert db.query(AttendanceAttempt).one().status == "PENDING_REVIEW"


def test_check_in_requires_frozen_eligibility(client, teaching, database):
    with database() as db:
        student_id = db.query(Student.id).filter_by(enrollment_number=ROWS[0][0]).scalar()
        db.query(Enrollment).filter_by(student_id=student_id).update({"is_active": False})
        db.commit()
    session_id = client.post("faculty/sessions", json=teaching["start"], headers=teaching["teacher"]).json()["id"]
    with database() as db:
        db.query(Enrollment).filter_by(student_id=student_id).update({"is_active": True})
        db.commit()
    display = client.get(f"faculty/sessions/{session_id}/qr", headers=teaching["teacher"]).json()
    assert client.post(f"student/sessions/{session_id}/check-in", headers=teaching["student"],
                       json={"qr_payload": display["qr_payload"]}).status_code == 404
    anchor = client.post(f"admin/rooms/{teaching['start']['room_id']}/anchors").json()
    display = client.post(f"anchor/sessions/{session_id}/advertisement",
                          headers={"Authorization": "Bearer " + anchor["credential"]}).json()
    assert client.post(f"student/sessions/{session_id}/check-in", headers=teaching["student"],
                       json={"ble_payload": display["ble_payload"]}).status_code == 404
    assert client.post(f"student/sessions/{session_id}/device-challenge", headers=teaching["student"]).status_code == 404
    for target in (session_id, 0):
        assert client.post(f"student/sessions/{target}/check-in", headers=teaching["student"]).status_code == 404
    with database() as db:
        assert db.query(AttendanceAttempt).count() == 0
        db.add(AttendanceAttempt(session_id=session_id, student_id=student_id))
        with pytest.raises(IntegrityError):
            db.commit()


@pytest.mark.parametrize("proof_mode", ["none", "valid", "expired"])
def test_check_in_races_with_close(client, teaching, database, monkeypatch, proof_mode):
    session_id = client.post("faculty/sessions", json=teaching["start"], headers=teaching["teacher"]).json()["id"]
    fixed = datetime.now(timezone.utc)
    monkeypatch.setattr("app.main.now", lambda: fixed)
    path = f"faculty/sessions/{session_id}/qr"
    body = {"qr_payload": client.get(path, headers=teaching["teacher"]).json()["qr_payload"]} if proof_mode != "none" else None
    if proof_mode == "expired":
        monkeypatch.setattr("app.main.now", lambda: fixed + timedelta(seconds=30))
    barrier = Barrier(2)

    def send(path, headers, json=None):
        barrier.wait(timeout=10)
        return client.post(path, headers=headers, json=json)

    check_in = f"student/sessions/{session_id}/check-in"
    with ThreadPoolExecutor(max_workers=2) as pool:
        close = pool.submit(send, f"faculty/sessions/{session_id}/close", teaching["teacher"])
        submit = pool.submit(send, check_in, teaching["student"], body)
        assert close.result().status_code == 200
        status = submit.result().status_code
    accepted_status = 422 if proof_mode == "expired" else 200
    assert status in (accepted_status, 409)
    assert client.post(check_in, headers=teaching["student"]).status_code == 409
    with database() as db:
        attempts = db.query(AttendanceAttempt).all()
        assert len(attempts) == int(status == accepted_status)
        student_id = db.query(Student.id).filter_by(enrollment_number=ROWS[0][0]).scalar()
        assert db.get(AttendanceOutcome, (session_id, student_id)).status == ("PENDING_REVIEW" if status == accepted_status else "ABSENT")
        if attempts:
            assert attempts[0].attempted_at <= db.get(AttendanceSession, session_id).closed_at
            assert attempts[0].qr_verified_at == (fixed if proof_mode == "valid" else None)


def test_upgrade_preserves_session_snapshot(client, teaching, database):
    with database() as db:
        env = dict(os.environ, DATABASE_URL=db.get_bind().url.render_as_string(hide_password=False))

    def migrate(direction, revision):
        subprocess.run([sys.executable, "-m", "alembic", direction, revision],
                       cwd=BACKEND, env=env, check=True)

    migrate("downgrade", "0005_append_only_audit")
    client.headers.update(teaching["teacher"])
    opened = post(client, "faculty/sessions", teaching["start"])
    path = f"faculty/sessions/{opened['id']}"
    before = client.get(path).json()
    assert len(before["student_ids"]) == 2
    migrate("upgrade", "head")
    assert client.get(path).json() == before
    with database() as db:
        assert db.query(AttendanceAttempt).count() == 0
    assert client.post(f"student/sessions/{opened['id']}/check-in", headers=teaching["student"]).status_code == 200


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


def test_bootstrap_and_legacy_session_invalidation(bootstrap_client, database):
    from app.core import access_token, hash_token
    from app.db import RefreshSession

    api = bootstrap_client
    with database() as db:
        uid = db.query(User).one().id
        db.add(RefreshSession(user_id=uid, token_hash=hash_token("test-legacy-refresh"),
                              expires_at=datetime.now(timezone.utc) + timedelta(days=1)))
        db.commit()
    # Simulate the exact claims emitted before versioning.
    import jwt
    from app.core import settings, decode_access
    claims = decode_access(access_token(uid, ["admin"], True))
    del claims["version"]
    legacy = {"Authorization": "Bearer " + jwt.encode(claims, settings().jwt_secret_key, algorithm="HS256")}
    payload = {"username": ADMIN, "password": PASSWORD + "-bootstrap"}
    limited = post(api, "auth/login", payload)
    assert limited["must_change_password"] and "refresh_token" not in limited
    restricted = {"Authorization": "Bearer " + limited["access_token"]}
    for headers in (restricted, legacy):
        assert api.post("departments", headers=headers, json={"name": "Forbidden"}).status_code == 403
    assert api.post("auth/refresh", json={"refresh_token": "test-legacy-refresh"}).status_code == 401
    assert api.post("auth/change-password", headers=restricted, json={
        "current_password": payload["password"], "new_password": PASSWORD}).status_code == 200
    for headers in (restricted, legacy):
        assert api.get("auth/me", headers=headers).status_code == 401
    assert api.post("auth/refresh", json={"refresh_token": "test-legacy-refresh"}).status_code == 401
    api.headers.update(login(api, ADMIN, PASSWORD))
    assert api.get("auth/me").json()["roles"] == ["admin"]


def test_activation_lifecycle(client, database, monkeypatch):
    from app import main
    from app.core import hash_token
    from app.db import CredentialState

    client.headers.update(login(client, ADMIN, PASSWORD))
    account = post(client, "admin/faculty", {"username": "activate-test", "full_name": "Test", "employee_code": "A"})
    assert set(account) == {"user_id", "username", "pending_activation"}
    path = f"admin/users/{account['user_id']}/activation"
    def issue():
        response = client.post(path)
        assert response.status_code == 200 and response.headers["Cache-Control"] == "no-store"
        return response.json()["code"]
    def redeem(code):
        return client.post("auth/activate", json={"code": code, "new_password": PASSWORD})
    original = issue()
    replacement = issue()
    assert redeem(original).status_code == 400
    with database() as db:
        state = db.get(CredentialState, account["user_id"])
        assert state.code_digest == hash_token(replacement)
        boundary = state.expires_at
        assert db.get(User, account["user_id"]).password_hash == "!"
    with monkeypatch.context() as patch:
        patch.setattr(main, "now", lambda: boundary)
        assert redeem(replacement).status_code == 400
    code = issue()
    bad = client.post("auth/activate", json={"code": code, "new_password": "x"})
    assert bad.status_code == 422 and code not in bad.text
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(redeem, (code, code)))
    assert sorted(r.status_code for r in results) == [200, 400]
    assert redeem(code).status_code == 400
    assert client.post(path).status_code == 404
    with database() as db:
        state = db.get(CredentialState, account["user_id"])
        assert not state.pending and state.code_digest is None and state.expires_at is None
        events = db.query(AuditLog).filter_by(entity_type="user", entity_id=str(account["user_id"])).all()
        assert [e.action for e in sorted(events, key=lambda e: e.id)] == [
            "activation.issue", "activation.replace", "activation.replace", "activation.complete"]
        assert all(e.details is None for e in events)
    client.headers.update(login(client, account["username"], PASSWORD))
    assert client.post(path).status_code == 403


def test_imported_student_activation_by_enrollment(client, preview):
    batch, _ = preview
    account = client.post(f"admin/roster-imports/{batch}/confirm").json()["accounts"][0]
    payload = {"enrollment_number": account["username"]}
    path = "admin/student-activations"
    admin_headers = dict(client.headers)
    client.headers.pop("Authorization")
    assert client.post(path, json=payload).status_code == 401
    assert client.post("auth/login", json={"username": account["username"], "password": PASSWORD}).status_code == 401
    assert client.post(path, headers=admin_headers, json={"enrollment_number": "missing"}).status_code == 404
    issued = client.post(path, headers=admin_headers, json=payload)
    assert issued.status_code == 200 and issued.headers["Cache-Control"] == "no-store"
    assert issued.json()["user_id"] == account["user_id"]
    redemption = {"code": issued.json()["code"], "new_password": PASSWORD}
    assert client.post("auth/activate", json=redemption).status_code == 200
    assert client.post("auth/activate", json=redemption).status_code == 400
    student = login(client, account["username"], PASSWORD)
    assert client.get("auth/me", headers=student).json()["roles"] == ["student"]
    assert client.post(path, headers=student, json=payload).status_code == 403
    assert client.post(path, headers=admin_headers, json=payload).status_code == 404


def test_student_device_request_needs_admin_approval_and_does_not_replace_device(client, preview):
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    batch, _ = preview
    account = client.post(f"admin/roster-imports/{batch}/confirm").json()["accounts"][0]
    admin_headers = dict(client.headers)
    student_headers = activated_login(client, account)
    def make_key():
        return ec.generate_private_key(ec.SECP256R1()).public_key().public_bytes(
            serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint).hex()
    key = {"public_key_hex": make_key()}
    other = {"public_key_hex": make_key()}
    request_path, queue = "student/device-enrollment", "admin/device-enrollments"
    assert client.post(request_path, json=key).status_code == 403
    assert client.post(request_path, headers=student_headers, json={"public_key_hex": "04" + "0" * 128}).status_code == 422
    first = client.post(request_path, headers=student_headers, json=key)
    assert first.status_code == 200 and first.json()["status"] == "PENDING"
    assert client.post(request_path, headers=student_headers, json=key).json() == first.json()
    assert client.post(request_path, headers=student_headers, json=other).status_code == 409
    assert client.get(queue, headers=student_headers).status_code == 403
    pending = client.get(queue, headers=admin_headers).json()
    assert len(pending) == 1 and pending[0]["fingerprint"] == first.json()["fingerprint"]
    assert "public_key" not in pending[0]
    path = f"{queue}/{pending[0]['id']}/decision"
    approval = {"fingerprint": pending[0]["fingerprint"], "decision": "approve"}
    assert client.post(path, headers=student_headers, json=approval).status_code == 403
    assert client.post(path, headers=admin_headers, json={**approval, "fingerprint": "0"*64}).status_code == 409
    assert client.post(path, headers=admin_headers, json=approval).json()["status"] == "BOUND"
    assert client.get(queue, headers=admin_headers).json() == []
    assert client.post(request_path, headers=student_headers, json=key).json()["status"] == "BOUND"
    assert client.post(request_path, headers=student_headers, json=other).status_code == 409


def test_guided_device_replacement_revokes_exact_binding_and_audits_reason(client, teaching, database):
    student = teaching["student"]
    enrollment = teaching["accounts"][0]["username"]
    _, old_key = synthetic_device()
    _, new_key = synthetic_device()
    path = "admin/student-device-binding"
    args = {"enrollment_number": enrollment}
    found = client.get(path, params=args)
    assert found.headers["Cache-Control"] == "no-store"
    assert found.json()["device_id"] is None
    assert client.get(path, params=args, headers=student).status_code == 403
    sid = found.json()["student_id"]
    old_id = client.post(f"admin/students/{sid}/devices", json=old_key).json()["id"]
    found = client.get(path, params=args).json()
    assert found["device_id"] == old_id and len(found["fingerprint"]) == 64
    assert old_key["public_key_hex"] not in json.dumps(found)
    enroll = "student/device-enrollment"
    assert client.post(enroll, headers=student, json=new_key).status_code == 409
    revoke = f"admin/students/{sid}/devices/revoke-for-replacement"
    payload = {"device_id": old_id, "reason": "Student verified; old phone replaced"}
    assert client.post(revoke, headers=student, json=payload).status_code == 403
    assert client.post(revoke, json={**payload, "reason": "  "}).status_code == 422
    assert client.post(revoke, json={**payload, "device_id": old_id + 1}).status_code == 409
    assert client.get(path, params=args).json()["device_id"] == old_id
    assert client.post(revoke, json=payload).json() == {"id": old_id, "revoked": True}
    assert client.get(path, params=args).json()["device_id"] is None
    fresh = client.post(enroll, headers=student, json=new_key)
    assert fresh.json()["status"] == "PENDING"
    assert client.get(path, params=args).json()["device_id"] is None
    request = client.get("admin/device-enrollments").json()[0]
    approved = client.post(f"admin/device-enrollments/{request['id']}/decision", json={
        "fingerprint": fresh.json()["fingerprint"], "decision": "approve", "reason": "Compared in person"
    })
    assert approved.json()["status"] == "BOUND"
    assert client.post(revoke, json=payload).status_code == 409
    assert client.get(path, params=args).json()["device_id"] == approved.json()["id"]
    with database() as db:
        audit = db.query(AuditLog).filter_by(action="device.revoke").one()
        assert audit.actor_user_id and json.loads(audit.details) == {"student_id": sid, "reason": payload["reason"]}
        decision = db.query(AuditLog).filter_by(action="device.approve").one()
        assert json.loads(decision.details)["reason"] == "Compared in person"


def test_correction_audit_is_admin_only_and_lists_actor_and_reason(client, teaching):
    teacher, student = teaching["teacher"], teaching["student"]
    path = "admin/attendance-correction-audit"
    assert client.get(path, headers=student).status_code == 403
    assert client.get(path, headers=teacher).status_code == 403
    assert client.get(path).json() == {"items": [], "before_id": None}
    sid = client.post("faculty/sessions", headers=teacher, json=teaching["start"]).json()["id"]
    session = f"faculty/sessions/{sid}"
    client.post(session + "/close", headers=teacher).raise_for_status()
    row = client.get(session + "/review", headers=teacher).json()[0]
    reason = "Checked the signed class register"
    client.post(f"{session}/review/{row['student_id']}", headers=teacher, json={
        "status": "PRESENT", "reason": reason, "expected_version": row["version"],
    }).raise_for_status()
    response = client.get(path)
    assert response.headers["Cache-Control"] == "no-store"
    row = response.json()["items"][0]
    assert row["actor_user_id"] == teaching["assignment"]["faculty_user_id"]
    assert row["reason"] == reason and row["previous"] == "ABSENT" and row["status"] == "PRESENT"
    assert row["created_at"] and row["session_id"] == sid
    assert client.get(path, params={"before_id": row["id"]}).json() == {"items": [], "before_id": None}


def test_activation_disabled_and_throttled(client, database, monkeypatch):
    from app.main import cfg
    client.headers.update(login(client, ADMIN, PASSWORD))
    account = post(client, "admin/faculty", {"username": "inactive", "full_name": "Test", "employee_code": "D"})
    path = f"admin/users/{account['user_id']}/activation"
    code = client.post(path).json()["code"]
    with database() as db:
        db.get(User, account["user_id"]).is_active = False
        db.commit()
    assert client.post(path).status_code == 404
    monkeypatch.setattr(cfg, "activation_peer_limit", 1)
    payload = {"code": code, "new_password": PASSWORD}
    assert client.post("auth/activate", json=payload).status_code == 400
    denied = client.post("auth/activate", json=payload)
    assert denied.status_code == 429 and int(denied.headers["Retry-After"]) > 0
    assert client.post("auth/login", json={"username": "inactive", "password": PASSWORD}).status_code == 401


def test_legacy_reissue_racing_redemption(client, database):
    from app.db import CredentialState
    with database() as db:
        user = User(username="legacy-faculty", password_hash=hash_password(PASSWORD))
        db.add(user)
        db.flush()
        uid = user.id
        db.add(UserRole(user_id=uid, role_id=db.query(Role).filter_by(name="faculty").one().id))
        db.commit()
    old_token = login(client, "legacy-faculty", PASSWORD)
    client.headers.update(login(client, ADMIN, PASSWORD))
    path = f"admin/users/{uid}/activation"
    code = client.post(path).json()["code"]
    assert client.post("auth/login", json={"username": "legacy-faculty", "password": PASSWORD}).status_code == 401
    assert client.get("auth/me", headers=old_token).status_code == 401
    with ThreadPoolExecutor(max_workers=2) as pool:
        issuance = pool.submit(client.post, path)
        redemption = pool.submit(client.post, "auth/activate", json={"code": code, "new_password": PASSWORD})
        issued, redeemed = issuance.result(), redemption.result()
    assert (issued.status_code, redeemed.status_code) in {(200, 400), (404, 200)}
    if issued.status_code == 200:
        post(client, "auth/activate", {"code": issued.json()["code"], "new_password": PASSWORD})
    with database() as db:
        assert db.get(CredentialState, uid).code_digest is None
        assert db.query(AuditLog).filter_by(action="activation.complete", entity_id=str(uid)).count() == 1


def test_activation_rolls_back_on_write_failure(client, database):
    from sqlalchemy import event
    from app.db import CredentialState
    client.headers.update(login(client, ADMIN, PASSWORD))
    account = post(client, "admin/faculty", {"username": "rollback", "full_name": "Test", "employee_code": "R"})
    uid = account["user_id"]
    code = client.post(f"admin/users/{uid}/activation").json()["code"]

    def fail_audit(mapper, connection, row):
        if row.action == "activation.complete":
            raise RuntimeError("fixture write failure")

    event.listen(AuditLog, "before_insert", fail_audit)
    try:
        with pytest.raises(RuntimeError, match="fixture write failure"):
            client.post("auth/activate", json={"code": code, "new_password": PASSWORD})
    finally:
        event.remove(AuditLog, "before_insert", fail_audit)
    with database() as db:
        assert db.get(CredentialState, uid).pending
        assert db.get(User, uid).password_hash == "!"
    post(client, "auth/activate", {"code": code, "new_password": PASSWORD})


@pytest.mark.parametrize("mutation", [
    "UPDATE audit_logs SET details = 'changed'",
    "DELETE FROM audit_logs",
    "TRUNCATE TABLE audit_logs",
])
def test_audit_log_is_append_only(database, mutation):
    from sqlalchemy.exc import DBAPIError

    def event(action):
        return AuditLog(action=action, entity_type="synthetic", details="original")

    with database.begin() as db:
        db.add(event("fixture.committed"))
    with pytest.raises(DBAPIError) as denied:
        with database.begin() as db:
            db.add(event("fixture.rolled_back"))
            db.flush()
            db.execute(text(mutation))
    assert denied.value.orig.sqlstate == "42501"
    assert denied.value.orig.diag.message_primary == "audit_logs is append-only"
    with database.begin() as db:
        db.add(event("fixture.next"))
    with database() as db:
        assert db.query(AuditLog.action, AuditLog.details).order_by(AuditLog.id).all() == [
            ("fixture.committed", "original"), ("fixture.next", "original")]


@pytest.fixture
def fail_audit_insert():
    from sqlalchemy import event
    from contextlib import contextmanager

    @contextmanager
    def fail(action):
        def reject(mapper, connection, row):
            if row.action == action:
                raise RuntimeError("synthetic audit failure")
        event.listen(AuditLog, "before_insert", reject)
        try:
            with pytest.raises(RuntimeError, match="synthetic audit failure"):
                yield
        finally:
            event.remove(AuditLog, "before_insert", reject)
    return fail


def test_password_change_audit(bootstrap_client, database, fail_audit_insert):
    api = bootstrap_client
    initial = PASSWORD + "-bootstrap"
    api.headers.update(login(api, ADMIN, initial))
    path = "auth/change-password"
    payload = {"current_password": initial, "new_password": PASSWORD}
    assert api.post(path, json={**payload, "current_password": "wrong"}).status_code == 400
    assert api.post(path, json={**payload, "new_password": initial}).status_code == 400
    with fail_audit_insert("password.change"):
        api.post(path, json=payload)
    # The same restricted token and bootstrap password still work after rollback.
    assert api.post(path, json=payload).status_code == 200
    assert api.post(path, json=payload).status_code == 401
    api.headers.update(login(api, ADMIN, PASSWORD))
    assert api.post(path, json={"current_password": PASSWORD, "new_password": PASSWORD + "-next"}).status_code == 200
    with database() as db:
        uid = db.query(User).filter_by(username=ADMIN).one().id
        rows = db.query(AuditLog).filter_by(action="password.change").all()
        assert len(rows) == 2
        for row in rows:
            assert (row.actor_user_id, row.entity_type, row.entity_id, row.details) == (uid, "user", str(uid), None)
            assert row.created_at.tzinfo is not None


def test_teaching_assignment_audit(client, database, teaching, fail_audit_insert):
    path = "admin/teaching-assignments"
    assignment = teaching["assignment"]
    subject = post(client, "subjects", {"branch_id": teaching["branch_id"], "code": "T2", "name": "Second subject"})
    payload = {**assignment, "subject_id": subject["id"]}
    assert client.post(path, json=assignment).status_code == 409
    assert client.post(path, json={**payload, "section_id": -1}).status_code == 404
    assert client.post(path, json=payload, headers=teaching["teacher"]).status_code == 403
    with fail_audit_insert("teaching_assignment.create"):
        client.post(path, json=payload)
    # A committed assignment after the injected failure would make this retry conflict.
    second_id = post(client, path, payload)["id"]
    assert client.post(path, json=payload).status_code == 409
    with database() as db:
        uid = db.query(User).filter_by(username=ADMIN).one().id
        rows = db.query(AuditLog).filter_by(action="teaching_assignment.create").order_by(AuditLog.id).all()
        assert [row.entity_id for row in rows] == [str(teaching["start"]["assignment_id"]), str(second_id)]
        for row in rows:
            assert (row.actor_user_id, row.entity_type, row.details) == (uid, "teaching_assignment", None)
            assert row.created_at.tzinfo is not None


def test_qr_rotation_authorization_and_scope(client, database, teaching, monkeypatch):
    other = post(client, "admin/faculty", {"username": "qr-other", "employee_code": "Q2", "full_name": "Other"})
    other_headers = activated_login(client, other)
    client.headers.update(teaching["teacher"])
    first = post(client, "faculty/sessions", teaching["start"])["id"]
    second = post(client, "faculty/sessions", teaching["start"])["id"]
    path = f"faculty/sessions/{first}/qr"
    start = datetime(2030, 1, 1, tzinfo=timezone.utc)
    monkeypatch.setattr("app.main.now", lambda: start + timedelta(seconds=14))
    display = client.get(path)
    assert display.status_code == 200 and display.headers["cache-control"] == "no-store"
    body = {"qr_payload": display.json()["qr_payload"]}
    assert display.json()["scan_payload"] == f"approve:check-in:v1:{first}:{body['qr_payload']}"
    assert datetime.fromisoformat(display.json()["issued_at"]) == start + timedelta(seconds=14)
    assert datetime.fromisoformat(display.json()["expires_at"]) == start + timedelta(seconds=15)
    assert client.get(path).json() == display.json()
    assert client.get(path, headers=other_headers).status_code == 404
    assert client.get(path, headers=teaching["student"]).status_code == 403
    client.headers.pop("Authorization")
    assert client.get(path).status_code == 401
    path_student = f"student/sessions/{first}/check-in"
    original = body["qr_payload"]
    changed = original[:-1] + ("1" if original[-1] == "0" else "0")
    assert client.post(path_student, headers=teaching["student"], json={"qr_payload": changed}).status_code == 422
    for target in (second, first):
        if target == first:
            monkeypatch.setattr("app.main.now", lambda: start + timedelta(seconds=15))
            assert client.get(path, headers=teaching["teacher"]).json()["qr_payload"] != body["qr_payload"]
        reply = client.post(f"student/sessions/{target}/check-in", headers=teaching["student"], json=body)
        assert reply.status_code == 422 and body["qr_payload"] not in reply.text
    assert client.post(path_student, headers=teaching["student"], json={"qr_payload": "invalid"}).json() == {
        "detail": "Invalid check-in request; attempt pending review"}
    with database() as db:
        assert db.query(AttendanceAttempt).count() == 2
        assert all(a.qr_verified_at is None for a in db.query(AttendanceAttempt))
    assert client.post(f"faculty/sessions/{first}/close", headers=teaching["teacher"]).status_code == 200
    assert client.get(path, headers=teaching["teacher"]).status_code == 409
    assert client.post(path_student, headers=teaching["student"], json=body).status_code == 409


def test_qr_shared_display_and_single_evidence(client, database, teaching, monkeypatch):
    other = activated_login(client, teaching["accounts"][1])
    client.headers.update(teaching["teacher"])
    session = post(client, "faculty/sessions", teaching["start"])["id"]
    fixed = datetime.now(timezone.utc)
    monkeypatch.setattr("app.main.now", lambda: fixed)
    body = {"qr_payload": client.get(f"faculty/sessions/{session}/qr").json()["qr_payload"]}
    path = f"student/sessions/{session}/check-in"
    legacy = client.post(path, headers=teaching["student"]).json()
    assert "qr_verified_at" not in legacy
    barrier = Barrier(3)

    def submit(headers):
        barrier.wait(timeout=10)
        return client.post(path, headers=headers, json=body)

    with ThreadPoolExecutor(max_workers=3) as pool:
        responses = list(pool.map(submit, [teaching["student"], other, teaching["student"]]))
    assert all(r.status_code == 200 for r in responses)
    first, second, retry = (r.json() for r in responses)
    assert first == retry == {**legacy, "qr_verified_at": first["qr_verified_at"]}
    assert second["student_id"] != first["student_id"]
    assert first["status"] == second["status"] == "PENDING_REVIEW"
    monkeypatch.setattr("app.main.now", lambda: fixed + timedelta(seconds=30))
    assert client.post(path, headers=other, json=body).status_code == 422
    next_body = {"qr_payload": client.get(f"faculty/sessions/{session}/qr").json()["qr_payload"]}
    assert client.post(path, headers=other, json=next_body).json() == second
    with database() as db:
        attempts = db.query(AttendanceAttempt).all()
        assert len(attempts) == 2 and all(a.qr_verified_at == fixed for a in attempts)


def test_qr_upgrade_preserves_existing_pending_attempt(client, database, teaching):
    client.headers.update(teaching["teacher"])
    sid = post(client, "faculty/sessions", teaching["start"])["id"]
    with database() as db:
        env = dict(os.environ, DATABASE_URL=db.get_bind().url.render_as_string(hide_password=False))
        student = db.query(Student.id).filter_by(enrollment_number=ROWS[0][0]).scalar()
    subprocess.run([sys.executable, "-m", "alembic", "downgrade", "0006_attendance_attempts"],
                   cwd=BACKEND, env=env, check=True)
    with database.begin() as db:
        db.execute(text("INSERT INTO attendance_attempts (session_id, student_id, attempted_at, status) "
                        "VALUES (:sid, :student, CURRENT_TIMESTAMP, 'PENDING_REVIEW')"),
                   {"sid": sid, "student": student})
    subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], cwd=BACKEND, env=env, check=True)
    receipt = client.post(f"student/sessions/{sid}/check-in", headers=teaching["student"]).json()
    assert receipt["status"] == "PENDING_REVIEW" and "qr_verified_at" not in receipt


def test_anchor_discovers_only_open_sessions_in_its_room(client, teaching):
    room = teaching["start"]["room_id"]
    other_room = post(client, "rooms", {"name": "Other discovery room"})["id"]
    anchor = client.post(f"admin/rooms/{room}/anchors").json()
    headers = {"Authorization": "Bearer " + anchor["credential"]}
    path = "anchor/sessions"
    assert client.get(path, headers={"Authorization": ""}).status_code == 401
    assert client.get(path, headers={"Authorization": "Bearer invalid"}).status_code == 401
    assert client.get(path, headers=teaching["teacher"]).status_code == 401
    assert client.get(path, headers=headers).json() == {"sessions": []}

    def start(room_id, topic):
        response = client.post("faculty/sessions", headers=teaching["teacher"],
                               json=teaching["start"] | {"room_id": room_id, "topic": topic})
        assert response.status_code == 200
        return response.json()["id"]

    first = start(room, "First synthetic class")
    start(other_room, "Different classroom")
    one = client.get(path, headers=headers)
    assert one.status_code == 200 and one.headers["cache-control"] == "no-store"
    [row] = one.json()["sessions"]
    assert set(row) == {"id", "topic", "started_at"}
    assert (row["id"], row["topic"]) == (first, "First synthetic class")
    assert datetime.fromisoformat(row["started_at"]).utcoffset() == timedelta(0)
    second = start(room, "Second synthetic class")
    assert [x["id"] for x in client.get(path, headers=headers).json()["sessions"]] == [second, first]
    assert client.get(f"admin/anchors/{anchor['id']}").json()["last_issued_at"] is None

    assert client.post(f"faculty/sessions/{second}/close", headers=teaching["teacher"]).status_code == 200
    assert [x["id"] for x in client.get(path, headers=headers).json()["sessions"]] == [first]
    assert client.post(f"anchor/sessions/{second}/advertisement", headers=headers).status_code == 409
    assert client.post(f"anchor/sessions/{first}/advertisement", headers=headers).status_code == 200
    assert client.post(f"admin/anchors/{anchor['id']}/revoke").status_code == 200
    assert client.get(path, headers=headers).status_code == 401


def test_ble_registration_scope_expiry_and_revocation(client, teaching, database, monkeypatch):
    from app.db import BleEvidence

    room = teaching["start"]["room_id"]
    path = f"admin/rooms/{room}/anchors"
    assert client.post(path, headers=teaching["teacher"]).status_code == 403
    assert client.post("admin/rooms/0/anchors").status_code == 404
    registration = client.post(path)
    assert registration.status_code == 200 and registration.headers["cache-control"] == "no-store"
    anchor = registration.json()
    auth = {"Authorization": "Bearer " + anchor["credential"]}
    status_path = f"admin/anchors/{anchor['id']}"
    assert client.get(status_path).json()["last_issued_at"] is None
    assert client.get(status_path, headers=teaching["student"]).status_code == 403
    other_room = post(client, "rooms", {"name": "Other synthetic room"})
    def start(room_id):
        return client.post("faculty/sessions", headers=teaching["teacher"],
                           json=teaching["start"] | {"room_id": room_id}).json()["id"]

    sid, sibling, outside = start(room), start(room), start(other_room["id"])
    issue = f"anchor/sessions/{sid}/advertisement"
    check = f"student/sessions/{sid}/check-in"
    base = datetime(2030, 1, 1, tzinfo=timezone.utc)
    monkeypatch.setattr("app.main.now", lambda: base + timedelta(seconds=29))
    assert client.post(issue, headers=teaching["student"]).status_code == 401
    assert client.post(f"anchor/sessions/{outside}/advertisement", headers=auth).status_code == 404
    first = client.post(issue, headers=auth)
    assert first.status_code == 200 and first.headers["cache-control"] == "no-store"
    assert first.json() == client.post(issue, headers=auth).json()
    body = {"ble_payload": first.json()["ble_payload"]}
    assert len(bytes.fromhex(body["ble_payload"])) == 16
    assert datetime.fromisoformat(first.json()["expires_at"]) == base + timedelta(seconds=30)
    assert client.get(status_path).json()["last_issued_at"]
    for target in (sibling, outside):
        assert client.post(f"student/sessions/{target}/check-in", json=body, headers=teaching["student"]).status_code == 422
    monkeypatch.setattr("app.main.now", lambda: base + timedelta(seconds=30))
    assert client.post(check, json=body, headers=teaching["student"]).status_code == 422
    fresh = client.post(issue, headers=auth).json()["ble_payload"]
    assert fresh != body["ble_payload"]
    assert client.post(check, headers=teaching["student"],
                       json={"ble_payload": fresh, "qr_payload": "qr1." + "0"*64}).status_code == 422
    assert client.post(status_path + "/revoke", headers=teaching["teacher"]).status_code == 403
    for _ in range(2):
        assert client.post(status_path + "/revoke").status_code == 200
    assert client.post(issue, headers=auth).status_code == 401
    assert client.post(check, headers=teaching["student"], json={"ble_payload": fresh}).status_code == 422
    with database() as db:
        assert db.query(AttendanceAttempt).count() == 3
        assert db.query(BleEvidence).count() == 0
        assert db.query(AuditLog).filter_by(entity_type="room_anchor").count() == 2


def test_ble_separate_evidence_retries_and_close(client, teaching, database, monkeypatch):
    from app.db import BleEvidence

    second = activated_login(client, teaching["accounts"][1])
    room = teaching["start"]["room_id"]
    anchor = client.post(f"admin/rooms/{room}/anchors").json()
    credential = {"Authorization": "Bearer " + anchor["credential"]}
    teacher = teaching["teacher"]
    sid = client.post("faculty/sessions", headers=teacher, json=teaching["start"]).json()["id"]
    fixed = datetime.now(timezone.utc)
    monkeypatch.setattr("app.main.now", lambda: fixed)
    issue = f"anchor/sessions/{sid}/advertisement"
    body = {"ble_payload": client.post(issue, headers=credential).json()["ble_payload"]}
    check = f"student/sessions/{sid}/check-in"
    qr = client.get(f"faculty/sessions/{sid}/qr", headers=teacher).json()["qr_payload"]
    legacy = client.post(check, headers=teaching["student"], json={"qr_payload": qr}).json()
    assert "qr_verified_at" in legacy and "ble_verified_at" not in legacy
    barrier = Barrier(3)

    def submit(headers):
        barrier.wait(timeout=10)
        return client.post(check, headers=headers, json=body)

    with ThreadPoolExecutor(max_workers=3) as pool:
        replies = list(pool.map(submit, [teaching["student"], second, teaching["student"]]))
    assert all(r.status_code == 200 for r in replies)
    first, independent, retry = (r.json() for r in replies)
    assert retry == first == {**legacy, "ble_verified_at": first["ble_verified_at"]}
    assert "qr_verified_at" not in independent and independent["status"] == first["status"] == "PENDING_REVIEW"
    assert client.post(f"faculty/sessions/{sid}/close", headers=teacher).status_code == 200
    assert client.post(issue, headers=credential).status_code == 409
    assert client.post(check, json=body, headers=second).status_code == 409
    assert client.post(f"admin/anchors/{anchor['id']}/revoke").status_code == 200
    with database() as db:
        evidence = db.query(BleEvidence).all()
        assert len(evidence) == 2 and all(e.anchor_id == anchor["id"] and e.verified_at == fixed for e in evidence)


def test_ble_migration_preserves_qr_receipt(client, teaching, database):
    teacher = teaching["teacher"]
    sid = client.post("faculty/sessions", headers=teacher, json=teaching["start"]).json()["id"]
    with database() as db:
        env = dict(os.environ, DATABASE_URL=db.get_bind().url.render_as_string(hide_password=False))
        student = db.query(Student.id).filter_by(enrollment_number=ROWS[0][0]).scalar()
    subprocess.run([sys.executable, "-m", "alembic", "downgrade", "0007_session_qr"], cwd=BACKEND, env=env, check=True)
    verified = datetime.now(timezone.utc)
    with database.begin() as db:
        db.add(AttendanceAttempt(session_id=sid, student_id=student, qr_verified_at=verified))
    subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], cwd=BACKEND, env=env, check=True)
    response = client.post(f"student/sessions/{sid}/check-in", headers=teaching["student"])
    assert response.status_code == 200
    receipt = response.json()
    assert receipt["status"] == "PENDING_REVIEW" and "ble_verified_at" not in receipt
    assert datetime.fromisoformat(receipt["qr_verified_at"]) == verified


def synthetic_device():
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    key = ec.generate_private_key(ec.SECP256R1())
    point = key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    return key, {"public_key_hex": point.hex()}


def signed_check_in(key, challenge):
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec
    signature = key.sign(challenge.encode("ascii"), ec.ECDSA(hashes.SHA256()))
    return {"device_proof": {"challenge": challenge, "signature_hex": signature.hex()}}


def test_device_binding_lifecycle(client, database, teaching, monkeypatch):
    other = activated_login(client, teaching["accounts"][1])
    key, registration = synthetic_device()
    replacement, new_registration = synthetic_device()
    student = teaching["student"]
    teacher = teaching["teacher"]
    sid = client.post("faculty/sessions", headers=teacher, json=teaching["start"]).json()["id"]
    sibling = client.post("faculty/sessions", headers=teacher, json=teaching["start"]).json()["id"]
    path = f"student/sessions/{sid}"
    with database() as db:
        student_id = db.query(Student.id).filter_by(enrollment_number=ROWS[0][0]).scalar()
    register = f"admin/students/{student_id}/devices"
    assert client.post(path + "/device-challenge", headers=student).status_code == 409
    assert client.post(register, json=registration, headers=student).status_code == 403
    assert client.post(register, json={"public_key_hex": "04" + "00"*64}).status_code == 422
    device = post(client, register, registration)["id"]
    assert client.post(register, json=new_registration).status_code == 409
    assert client.post(path + "/device-challenge", headers=teacher).status_code == 403
    fixed = datetime.now(timezone.utc)
    monkeypatch.setattr("app.main.now", lambda: fixed)
    def issue():
        response = client.post(path + "/device-challenge", headers=student)
        assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
        return response.json()["challenge"]

    old = issue()
    current = issue()
    def submit(body, headers=student):
        return client.post(path + "/check-in", headers=headers, json=body)

    assert submit(signed_check_in(key, old)).status_code == 422
    assert submit(signed_check_in(replacement, current)).status_code == 422
    assert submit(signed_check_in(key, current), other).status_code == 422
    assert client.post(f"student/sessions/{sibling}/check-in", headers=student,
                       json=signed_check_in(key, current)).status_code == 422
    pending = submit(None).json()
    assert pending["status"] == "PENDING_REVIEW" and "device_verified_at" not in pending
    monkeypatch.setattr("app.main.now", lambda: fixed + timedelta(seconds=60))
    assert submit(signed_check_in(key, current)).status_code == 422
    body = signed_check_in(key, issue())
    barrier = Barrier(2)
    def concurrent(_):
        barrier.wait(timeout=10)
        return submit(body)
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(concurrent, range(2)))
    assert sorted(r.status_code for r in responses) == [200, 422]
    receipt = next(r.json() for r in responses if r.status_code == 200)
    assert receipt == submit(None).json() == {**pending, "device_verified_at": receipt["device_verified_at"]}
    outstanding = signed_check_in(key, issue())
    revoke = f"admin/devices/{device}/revoke"
    assert client.post(revoke, headers=student).status_code == 403
    assert client.post(revoke).status_code == client.post(revoke).status_code == 200
    assert submit(outstanding).status_code == 422
    assert client.post(register, json=registration).status_code == 409
    post(client, register, new_registration)
    new = issue()
    assert submit(signed_check_in(key, new)).status_code == 422
    assert submit(signed_check_in(replacement, new)).json() == receipt
    body = signed_check_in(replacement, issue())
    assert client.post(f"faculty/sessions/{sid}/close", headers=teacher).status_code == 200
    assert client.post(path + "/device-challenge", headers=student).status_code == 409
    assert submit(body).status_code == 409
    from app.db import DeviceEvidence
    with database() as db:
        assert db.query(DeviceEvidence).one().device_id == device
        assert db.query(AuditLog).filter_by(action="device.register").count() == 2
        assert db.query(AuditLog).filter_by(action="device.revoke").count() == 1


def test_device_migration_preserves_pending_evidence(client, teaching, database):
    from app.db import BleEvidence, RoomAnchor
    room = teaching["start"]["room_id"]
    sid = client.post("faculty/sessions", headers=teaching["teacher"], json=teaching["start"]).json()["id"]
    with database() as db:
        env = dict(os.environ, DATABASE_URL=db.get_bind().url.render_as_string(hide_password=False))
        student = db.query(Student.id).filter_by(enrollment_number=ROWS[0][0]).scalar()
    subprocess.run([sys.executable, "-m", "alembic", "downgrade", "0008_ble_anchors"], cwd=BACKEND, env=env, check=True)
    verified = datetime.now(timezone.utc)
    with database.begin() as db:
        anchor = RoomAnchor(room_id=room, credential_digest="0"*64)
        db.add_all([anchor, AttendanceAttempt(session_id=sid, student_id=student, qr_verified_at=verified)])
        db.flush()
        db.add(BleEvidence(session_id=sid, student_id=student, anchor_id=anchor.id, verified_at=verified))
    subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], cwd=BACKEND, env=env, check=True)
    receipt = client.post(f"student/sessions/{sid}/check-in", headers=teaching["student"]).json()
    assert receipt["status"] == "PENDING_REVIEW" and "device_verified_at" not in receipt
    assert datetime.fromisoformat(receipt["ble_verified_at"]) == datetime.fromisoformat(receipt["qr_verified_at"]) == verified


@pytest.mark.parametrize("mode", ["combined", "incremental", "isolation", "legacy", "close_race"])
def test_device_with_qr_and_ble(client, teaching, database, monkeypatch, fail_audit_insert, mode):
    teacher, student = teaching["teacher"], teaching["student"]
    room_id = teaching["start"]["room_id"]
    key, registration = synthetic_device()
    with database() as db:
        student_id = db.query(Student.id).filter_by(enrollment_number=ROWS[0][0]).scalar()
    post(client, f"admin/students/{student_id}/devices", registration)
    anchor = client.post(f"admin/rooms/{room_id}/anchors").json()
    sid = client.post("faculty/sessions", headers=teacher, json=teaching["start"]).json()["id"]
    fixed = datetime.now(timezone.utc)
    monkeypatch.setattr("app.main.now", lambda: fixed)
    path = f"student/sessions/{sid}"
    challenge = client.post(path + "/device-challenge", headers=student).json()["challenge"]
    qr = client.get(f"faculty/sessions/{sid}/qr", headers=teacher).json()["qr_payload"]
    ble = client.post(f"anchor/sessions/{sid}/advertisement",
                      headers={"Authorization": "Bearer " + anchor["credential"]}).json()["ble_payload"]
    proofs = {"qr_payload": qr, "ble_payload": ble}
    wrong_key, _ = synthetic_device()
    check = path + "/check-in"
    assert client.post(check, headers=student, json=proofs | signed_check_in(wrong_key, challenge)).status_code == 422
    pending = client.post(check, headers=student).json()
    assert set(pending) == {"status", "student_id", "session_id", "attempted_at"}
    signed = signed_check_in(key, challenge)
    faculty = f"faculty/sessions/{sid}"

    def submit(body):
        return client.post(check, headers=student, json=body)

    def close():
        return client.post(faculty + "/close", headers=teacher)

    def race(first, second):
        barrier = Barrier(2)
        def run(callback):
            barrier.wait(timeout=10)
            return callback()
        with ThreadPoolExecutor(max_workers=2) as pool:
            return list(pool.map(run, (first, second)))

    expected = "PRESENT"
    if mode == "combined":
        with fail_audit_insert("attendance.auto_present"):
            submit(proofs | signed)
        assert client.post(check, headers=student).json() == pending
        response = submit(proofs | signed)
        assert response.status_code == 200
        receipt = response.json()
        assert receipt["attendance_status"] == "PRESENT" and receipt["status"] == "PENDING_REVIEW"
        assert receipt["device_verified_at"] == receipt["qr_verified_at"] == receipt["ble_verified_at"]
        assert submit(proofs | signed).status_code == 422  # single-use challenge
        assert client.post(check, headers=student).json() == receipt
    elif mode == "isolation":
        # Other participants' QR and this student's QR in a sibling session cannot fill the gap.
        other = activated_login(client, teaching["accounts"][1])
        assert client.post(check, headers=other, json={"qr_payload": qr}).status_code == 200
        sibling = client.post("faculty/sessions", headers=teacher, json=teaching["start"]).json()["id"]
        qr2 = client.get(f"faculty/sessions/{sibling}/qr", headers=teacher).json()["qr_payload"]
        assert client.post(f"student/sessions/{sibling}/check-in", headers=student, json={"qr_payload": qr2}).status_code == 200
        partial = submit(signed | {"ble_payload": ble}).json()
        assert "attendance_status" not in partial and "qr_verified_at" not in partial
        expected = "PENDING_REVIEW"
    else:
        partial = submit(signed | {"ble_payload": ble}).json()
        assert "attendance_status" not in partial and "qr_verified_at" not in partial
        def scan():
            return submit({"qr_payload": qr})
        if mode == "incremental":
            first, second = race(scan, scan)
            assert first.status_code == second.status_code == 200
            assert first.json() == second.json() and first.json()["attendance_status"] == "PRESENT"
        elif mode == "legacy":
            # Simulate three pieces of evidence accepted under the old pending-only policy.
            with database.begin() as db:
                db.get(AttendanceAttempt, (sid, student_id)).qr_verified_at = fixed
            assert "attendance_status" not in scan().json()
            expected = "PENDING_REVIEW"
        else:
            final, closed = race(scan, close)
            assert closed.status_code == 200 and final.status_code in (200, 409)
            if final.status_code == 409:
                expected = "PENDING_REVIEW"
            else:
                assert final.json()["attendance_status"] == "PRESENT"
    assert close().status_code == 200
    assert submit({"qr_payload": qr}).status_code == 409
    rows = client.get(faculty + "/review", headers=teacher).json()
    own = next(row for row in rows if row["student_id"] == student_id)
    assert own["status"] == expected and own["version"] == 0 and own["reviewer_user_id"] is None
    other_status = "PENDING_REVIEW" if mode == "isolation" else "ABSENT"
    assert all(row["status"] == other_status for row in rows if row["student_id"] != student_id)
    with database() as db:
        events = db.query(AuditLog).filter_by(action="attendance.auto_present").all()
        assert len(events) == int(expected == "PRESENT")
        if events:
            assert events[0].entity_id == f"{sid}:{student_id}" and events[0].actor_user_id is None
            assert events[0].created_at == fixed
    if mode == "combined":
        path = f"{faculty}/review/{student_id}"
        decision = {"status": "ABSENT", "expected_version": 0, "reason": ""}
        assert client.post(path, headers=teacher, json=decision).status_code == 422
        decision["reason"] = "Synthetic faculty correction"
        assert client.post(path, headers=teacher, json=decision).json()["version"] == 1
        assert close().status_code == 200
        with database() as db:
            correction = db.query(AuditLog).filter_by(action="attendance.review").one()
            assert correction.actor_user_id == teaching["assignment"]["faculty_user_id"]
            assert json.loads(correction.details)["previous"] == "PRESENT"


@pytest.mark.parametrize("preview", [ROWS + [("TEST-03", "Test Three"), ("TEST-04", "Test Four")]], indirect=True)
def test_faculty_review_four_students(client, teaching, database, monkeypatch, fail_audit_insert):
    other = post(client, "admin/faculty", {"username": "review-other", "employee_code": "R2", "full_name": "Other"})
    outsider = activated_login(client, other)
    accounts = teaching["accounts"]
    students = [teaching["student"]] + [activated_login(client, a) for a in accounts[1:3]]
    with database() as db:
        ids = [db.query(Student.id).filter_by(user_id=a["user_id"]).scalar() for a in accounts]
    teacher = teaching["teacher"]
    sid = client.post("faculty/sessions", headers=teacher, json=teaching["start"]).json()["id"]
    faculty = f"faculty/sessions/{sid}"
    review = faculty + "/review"
    student = f"student/sessions/{sid}"
    check = student + "/check-in"
    key, registration = synthetic_device()
    post(client, f"admin/students/{ids[2]}/devices", registration)
    anchor = client.post(f"admin/rooms/{teaching['start']['room_id']}/anchors").json()
    base = datetime(2030, 1, 1, tzinfo=timezone.utc)
    monkeypatch.setattr("app.main.now", lambda: base)
    qr = client.get(faculty + "/qr", headers=teacher).json()["qr_payload"]
    ble = client.post(f"anchor/sessions/{sid}/advertisement",
                      headers={"Authorization": "Bearer " + anchor["credential"]}).json()["ble_payload"]
    monkeypatch.setattr("app.main.now", lambda: base + timedelta(seconds=30))
    for h, proof in zip(students[:2], [{"qr_payload": qr}, {"ble_payload": ble}]):
        assert client.post(check, headers=h, json=proof).status_code == 422
    challenge = client.post(student + "/device-challenge", headers=students[2]).json()["challenge"]
    assert client.post(check, headers=students[2], json=signed_check_in(key, challenge)).status_code == 200
    assert client.get(review, headers=teacher).status_code == 409
    assert client.post(faculty + "/close", headers=teacher).status_code == 200
    roster = {r["student_id"]: r for r in client.get(review, headers=teacher).json()}
    assert [roster[i]["status"] for i in ids] == ["PENDING_REVIEW"]*3 + ["ABSENT"]
    assert roster[ids[0]]["attempted_at"] and not roster[ids[0]]["qr_verified_at"]
    assert roster[ids[1]]["attempted_at"] and not roster[ids[1]]["ble_verified_at"]
    assert roster[ids[2]]["device_verified_at"] and roster[ids[3]]["attempted_at"] is None
    path = f"{review}/{ids[3]}"
    decision = {"expected_version": 0, "status": "PRESENT", "reason": "Confirmed against the signed class register"}
    for headers, status in [(outsider, 404), (students[0], 403)]:
        assert client.get(review, headers=headers).status_code == status
        assert client.post(path, headers=headers, json=decision).status_code == status
    assert client.post(path, headers=teacher, json=decision | {"reason": "  "}).status_code == 422
    assert client.post(review + "/0", headers=teacher, json=decision).status_code == 404
    with fail_audit_insert("attendance.review"):
        client.post(path, headers=teacher, json=decision)
    assert client.get(review, headers=teacher).json() == list(roster.values())
    def decide(target, data):
        response = client.post(target, headers=teacher, json=data)
        assert response.status_code == 200
        return response.json()
    corrected = decide(path, decision)
    assert corrected == decide(path, decision)
    assert corrected["reviewer_user_id"] == teaching["assignment"]["faculty_user_id"]
    assert corrected["reviewed_at"] and corrected["status"] == "PRESENT" and corrected["version"] == 1
    assert client.post(path, headers=teacher, json=decision | {"status": "ABSENT"}).status_code == 409
    assert decide(f"{review}/{ids[0]}", decision)["status"] == "PRESENT"
    assert decide(f"{review}/{ids[1]}", decision | {"status": "ABSENT"})["status"] == "ABSENT"
    assert client.post(faculty + "/close", headers=teacher).status_code == 200
    assert next(r for r in client.get(review, headers=teacher).json() if r["student_id"] == ids[3])["status"] == "PRESENT"
    with database() as db:
        logs = db.query(AuditLog).filter_by(action="attendance.review").order_by(AuditLog.id).all()
        assert len(logs) == 3
        assert logs[0].actor_user_id == corrected["reviewer_user_id"]
        assert logs[0].created_at == datetime.fromisoformat(corrected["reviewed_at"])
        assert json.loads(logs[0].details) == {"session_id": sid, "student_id": ids[3], "previous": "ABSENT",
            "status": "PRESENT", "reason": decision["reason"], "version": 1}


def test_review_migration_preserves_uncertain_legacy_rosters(client, teaching, database):
    teacher = teaching["teacher"]
    with database() as db:
        env = dict(os.environ, DATABASE_URL=db.get_bind().url.render_as_string(hide_password=False))
    subprocess.run([sys.executable, "-m", "alembic", "downgrade", "0009_device_binding"], cwd=BACKEND, env=env, check=True)
    sessions = [client.post("faculty/sessions", headers=teacher, json=teaching["start"]).json()["id"] for _ in range(2)]
    with database.begin() as db:
        db.get(AttendanceSession, sessions[0]).closed_at = datetime.now(timezone.utc)
    subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], cwd=BACKEND, env=env, check=True)
    for sid in sessions:
        path = f"faculty/sessions/{sid}"
        assert client.post(path + "/close", headers=teacher).status_code == 200
        rows = client.get(path + "/review", headers=teacher).json()
        assert len(rows) == 2 and all(r["status"] == "PENDING_REVIEW" and r["attempted_at"] is None for r in rows)


def test_review_concurrent_decisions(client, teaching, database):
    teacher, student = teaching["teacher"], teaching["student"]
    sid = client.post("faculty/sessions", headers=teacher, json=teaching["start"]).json()["id"]
    student_id = client.post(f"student/sessions/{sid}/check-in", headers=student).json()["student_id"]
    faculty = f"faculty/sessions/{sid}"
    assert client.post(faculty + "/close", headers=teacher).status_code == 200
    barrier = Barrier(2)
    def decide(status):
        barrier.wait(timeout=10)
        return client.post(faculty + f"/review/{student_id}", headers=teacher,
                           json={"status": status, "reason": "Synthetic decision", "expected_version": 0})
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(decide, ["ABSENT", "PRESENT"]))
    assert sorted(r.status_code for r in results) == [200, 409]
    winner = next(r.json() for r in results if r.status_code == 200)
    with database() as db:
        assert db.get(AttendanceOutcome, (sid, student_id)).status == winner["status"]
        assert db.query(AuditLog).filter_by(action="attendance.review").count() == 1


@pytest.mark.parametrize("preview", [ROWS + [("TEST-03", "Test Three"), ("TEST-04", "Test Four")]], indirect=True)
def test_closed_attendance_reporting(client, teaching, database):
    start = teaching["start"]
    other = post(client, "admin/faculty", {"username": "report-other", "employee_code": "R2", "full_name": "Other"})
    outsider = activated_login(client, other)
    teacher, student = teaching["teacher"], teaching["student"]
    pending_student = activated_login(client, teaching["accounts"][3])
    own = "student/attendance-report"
    base = f"faculty/assignments/{start['assignment_id']}"
    assert client.get(own, headers=student).json() == []
    assert client.get(own, headers=teacher).status_code == 403
    assert client.get(base + "/history", headers=outsider).status_code == 404
    assert client.get(base + "/attendance-summary", headers=student).status_code == 403
    assert client.get(base + "/attendance-summary", headers=outsider).status_code == 404

    instant = datetime(2030, 1, 1, tzinfo=timezone.utc)
    statuses = ["PPPAA", "PPPAX", "PPPPA", "XXXXX"]
    with database() as db:
        students = db.query(Student).order_by(Student.enrollment_number).all()
        students[0].full_name = ' \t=1+1,"test"'
        ids = [s.id for s in students]
        sessions = []
        for day in range(6):
            date = instant + timedelta(days=day)
            row = AttendanceSession(**start, started_at=date, closed_at=date if day < 5 else None)
            db.add(row)
            db.flush()
            sessions.append(row.id)
            for sid, sequence in zip(ids, statuses):
                db.add(SessionParticipant(session_id=row.id, student_id=sid))
                db.flush()
                status = sequence[day] if day < 5 else "P"
                # Include an unclassified legacy snapshot row.
                if day == 4 and sid == ids[3]:
                    continue
                db.add(AttendanceOutcome(session_id=row.id, student_id=sid, version=0,
                                         status={"P": "PRESENT", "A": "ABSENT", "X": "PENDING_REVIEW"}[status]))
        db.query(Enrollment).update({Enrollment.is_active: False})
        db.commit()

    summary = client.get(base + "/attendance-summary", headers=teacher)
    assert summary.headers["cache-control"] == "no-store"
    assert summary.json() == {"students": 4, "above_60": 2, "above_75": 1, "no_decisions": 1, "pending_sessions": 6}
    report = client.get(own, headers=student, params={"student_id": ids[3]}).json()
    assert len(report) == 1
    assert (report[0]["semester_id"], report[0]["percentage"], report[0]["pending"]) == (teaching["semester_id"], 60, 0)
    assert report[0]["subjects"] == [{"subject_id": teaching["assignment"]["subject_id"], "subject": "Test subject",
                                      "code": "TEST", "present": 3, "absent": 2, "pending": 0, "percentage": 60}]
    pending = client.get(own, headers=pending_student).json()[0]
    assert pending["percentage"] is None and pending["pending"] == 5 and pending["absent"] == 0
    dates = {"from_date": "2030-01-03", "to_date": "2030-01-04"}
    window = client.get(own, headers=student, params={**dates, "student_id": ids[3]})
    assert window.headers["Cache-Control"] == "no-store"
    span = window.json()[0]
    assert (span["present"], span["absent"], span["pending"], span["percentage"]) == (1, 1, 0, 50)
    assert span["subjects"][0]["percentage"] == 50
    assert client.get(own, headers=pending_student, params=dates).json()[0]["pending"] == 2
    assert client.get(own, headers=student, params={"from_date": "2030-01-06"}).json() == []
    assert client.get(own, headers=student, params={"to_date": "2030-01-01"}).json()[0]["present"] == 1
    assert client.get(own, headers=student, params={"from_date": "2030-02-01", "to_date": "2030-01-01"}).status_code == 422
    assert client.get(own, headers=student, params={"from_date": "2030-02-31"}).status_code == 422
    assert client.get(own, headers=teacher, params=dates).status_code == 403
    history = base + "/history"
    assert [s["id"] for s in client.get(history, headers=teacher).json()["sessions"]] == sessions[:5][::-1]
    filtered = client.get(history, headers=teacher, params={"from_date": "2030-01-03", "to_date": "2030-01-03"})
    assert [s["id"] for s in filtered.json()["sessions"]] == [sessions[2]]
    assert client.get(history, headers=teacher, params={"from_date": "2030-02-01", "to_date": "2030-01-01"}).status_code == 422
    def export(sid, headers):
        return client.get(f"faculty/sessions/{sid}/attendance.csv", headers=headers)
    assert export(sessions[-1], teacher).status_code == 409
    assert export(sessions[0], outsider).status_code == 404
    assert export(sessions[0], student).status_code == 403
    result = export(sessions[4], teacher)
    assert result.headers["cache-control"] == "no-store"
    assert result.headers["content-disposition"] == f'attachment; filename="attendance-{sessions[4]}.csv"'
    rows = list(csv.reader(io.StringIO(result.text)))
    assert rows[0] == ["Enrollment number", "Student name", "Attendance"]
    assert rows[1] == ["TEST-01", "'  =1+1,\"test\"", "ABSENT"]
    assert rows[-1][-1] == "PENDING_REVIEW"
    correction = {"status": "PRESENT", "reason": "Synthetic correction", "expected_version": 0}
    assert client.post(f"faculty/sessions/{sessions[4]}/review/{ids[0]}", json=correction, headers=teacher).status_code == 200
    assert client.get(own, headers=student).json()[0]["percentage"] == 80
    assert client.get(base + "/attendance-summary", headers=teacher).json()["above_75"] == 2


def test_reports_separate_classes_and_semesters(client, teaching, database):
    from app.db import AcademicYear, Semester, Subject

    teacher, student = teaching["teacher"], teaching["student"]
    with database() as db:
        original = db.get(TeachingAssignment, teaching["start"]["assignment_id"])
        first = db.get(Section, original.section_id)
        year = db.get(AcademicYear, db.get(Semester, first.semester_id).academic_year_id)
        next_term = Semester(number=2, academic_year_id=year.id)
        subject = Subject(branch_id=first.branch_id, name="Second subject", code="TEST2")
        db.add_all([next_term, subject])
        db.flush()
        other_section = Section(branch_id=first.branch_id, semester_id=next_term.id, name="Other")
        db.add(other_section)
        db.flush()
        second = TeachingAssignment(faculty_id=original.faculty_id, section_id=first.id, subject_id=subject.id)
        later = TeachingAssignment(faculty_id=original.faculty_id, section_id=other_section.id, subject_id=subject.id)
        db.add_all([second, later])
        db.flush()
        student_id = db.query(Student.id).filter_by(user_id=teaching["accounts"][0]["user_id"]).scalar()
        instant = datetime(2030, 1, 1, tzinfo=timezone.utc)
        session_ids = []
        for assignment, statuses in [(original, ["PRESENT"] * 26), (second, ["ABSENT"]), (later, ["PENDING_REVIEW"])]:
            for status in statuses:
                session = AttendanceSession(assignment_id=assignment.id, room_id=teaching["start"]["room_id"],
                                            started_at=instant, closed_at=instant, topic="Reporting fixture")
                db.add(session)
                db.flush()
                db.add(SessionParticipant(session_id=session.id, student_id=student_id))
                db.flush()
                db.add(AttendanceOutcome(session_id=session.id, student_id=student_id, status=status, version=0))
                if assignment == original:
                    session_ids.append(session.id)
        original_id, second_id = original.id, second.id
        db.commit()

    reports = client.get("student/attendance-report", headers=student).json()
    later_report, first_report = reports
    assert later_report["semester"] == 2 and later_report["percentage"] is None
    assert first_report["semester"] == 1 and first_report["percentage"] == 96.3
    assert [s["percentage"] for s in first_report["subjects"]] == [100, 0]
    base = f"faculty/assignments/{original_id}"
    page = client.get(base + "/history", headers=teacher).json()
    assert [s["id"] for s in page["sessions"]] == session_ids[1:][::-1]
    last = client.get(base + "/history", headers=teacher, params={"before_id": page["next_before_id"]}).json()
    assert [s["id"] for s in last["sessions"]] == session_ids[:1] and last["next_before_id"] is None
    assert client.get(base + "/attendance-summary", headers=teacher).json()["above_75"] == 1
    assert client.get(f"faculty/assignments/{second_id}/attendance-summary", headers=teacher).json()["above_60"] == 0


def test_faculty_onboarding_uses_one_time_code_and_scoped_assignment(client):
    client.headers.update(login(client, ADMIN, PASSWORD))
    username = "onboarding-fixture"
    payload = {"username": username, "employee_code": "ONBOARD-1", "full_name": "Fixture Faculty"}
    assert client.get("admin/faculty", params={"username": username}).status_code == 404
    faculty = post(client, "admin/faculty", payload)
    assert faculty["pending_activation"]
    assert client.post("admin/faculty", json=payload).status_code == 409
    assert client.post("admin/faculty", json={**payload, "username": "x" * 81}).status_code == 422
    directory = client.get("admin/faculty", params={"username": username})
    assert directory.headers["cache-control"] == "no-store"
    assert directory.json() == {**payload, "user_id": faculty["user_id"],
                                "is_active": True, "must_change_password": True}
    assert client.post("auth/login", json={"username": username, "password": PASSWORD}).status_code == 401

    dept = post(client, "departments", {"name": "Onboarding"})
    branches = [post(client, "branches", {"department_id": dept["id"], "code": code, "name": code})
                for code in ("FIRST", "OTHER")]
    year = post(client, "academic-years", {"label": "Onboarding Year"})
    semester = post(client, "semesters", {"academic_year_id": year["id"], "number": 1})
    section = post(client, "sections", {"branch_id": branches[0]["id"], "semester_id": semester["id"], "name": "A"})
    subjects = [post(client, "subjects", {"branch_id": branch["id"], "code": branch["code"], "name": "Fixture"})
                for branch in branches]
    assert client.get(f"admin/sections/{section['id']}/subjects").json() == [subjects[0]]
    assignment = {"faculty_user_id": faculty["user_id"], "section_id": section["id"], "subject_id": subjects[0]["id"]}
    assert client.post("admin/teaching-assignments", json={**assignment, "subject_id": subjects[1]["id"]}).status_code == 422
    saved = post(client, "admin/teaching-assignments", assignment)
    assert client.post("admin/teaching-assignments", json=assignment).status_code == 409

    path = f"admin/users/{faculty['user_id']}/activation"
    first = post(client, path, {})
    second = client.post(path, json={})
    assert second.status_code == 200 and second.headers["cache-control"] == "no-store"
    def attempt(code):
        return client.post("auth/activate", json={"code":code, "new_password":PASSWORD})
    assert attempt(first["code"]).status_code == 400
    assert attempt(second.json()["code"]).status_code == 200
    assert attempt(second.json()["code"]).status_code == 400
    assert not client.get("admin/faculty", params={"username": username}).json()["must_change_password"]
    assert client.post(path, json={}).status_code == 404
    client.headers.update(login(client, username, PASSWORD))
    assert client.get("auth/me").json()["roles"] == ["faculty"]
    assert [a["id"] for a in client.get("faculty/workspace").json()["assignments"]] == [saved["id"]]
    assert client.get("admin/faculty", params={"username": username}).status_code == 403
    assert client.post("admin/faculty", json=payload).status_code == 403
    assert client.get(f"admin/sections/{section['id']}/subjects").status_code == 403


def test_full_semester_exports_are_scoped_and_spreadsheet_safe(client, teaching, database):
    from app.db import Faculty, Semester, Subject

    teacher, student = teaching["teacher"], teaching["student"]
    sem = teaching["semester_id"]
    first_section = teaching["assignment"]["section_id"]
    outsider = post(client, "admin/faculty", {"username": "other-export", "employee_code": "X-01",
                                              "full_name": "Other Faculty"})
    outside = activated_login(client, outsider)
    with database() as db:
        original = db.get(TeachingAssignment, teaching["start"]["assignment_id"])
        one = db.get(Section, first_section)
        two = Section(branch_id=one.branch_id, semester_id=sem, name="Second section")
        future = Semester(academic_year_id=db.get(Semester, sem).academic_year_id, number=2)
        subject = Subject(branch_id=one.branch_id, code="OTHER", name="Other subject")
        db.add_all([two, future, subject])
        db.flush()
        next_section = Section(branch_id=one.branch_id, semester_id=future.id, name="Next semester")
        db.add(next_section)
        db.flush()
        outside_id = db.query(Faculty.id).filter_by(user_id=outsider["user_id"]).scalar()
        own_other = TeachingAssignment(faculty_id=original.faculty_id, section_id=two.id, subject_id=subject.id)
        shared_subject = TeachingAssignment(faculty_id=outside_id, section_id=one.id, subject_id=original.subject_id)
        future_assignment = TeachingAssignment(faculty_id=original.faculty_id, section_id=next_section.id, subject_id=subject.id)
        db.add_all([own_other, shared_subject, future_assignment])
        db.flush()
        person = db.query(Student).filter_by(enrollment_number="TEST-01").one()
        person.enrollment_number, person.full_name = "0007", "=2+2"
        pending_only = db.query(Student).filter_by(enrollment_number="TEST-02").one()
        now = datetime(2030, 1, 1, tzinfo=timezone.utc)
        for assignment, status, closed in [(original, "PRESENT", True), (original, "ABSENT", True),
                                            (original, None, True), (original, "PRESENT", False),
                                            (own_other, "PRESENT", True), (shared_subject, "ABSENT", True),
                                            (future_assignment, "ABSENT", True)]:
            session = AttendanceSession(assignment_id=assignment.id, room_id=teaching["start"]["room_id"],
                                        started_at=now, closed_at=now if closed else None, topic="Export fixture")
            db.add(session)
            db.flush()
            db.add(SessionParticipant(session_id=session.id, student_id=person.id))
            if assignment == original and status is None:
                db.add(SessionParticipant(session_id=session.id, student_id=pending_only.id))
            db.flush()
            if status:
                db.add(AttendanceOutcome(session_id=session.id, student_id=person.id, status=status, version=0))
        other_section, next_sem = two.id, future.id
        db.commit()

    faculty = f"faculty/semesters/{sem}/attendance"
    admin = f"admin/semesters/{sem}/attendance"
    assert client.get(faculty + ".csv", headers=student).status_code == 403
    assert client.get(admin + ".xlsx", headers=teacher).status_code == 403
    assert client.get(admin + ".csv", headers=student).status_code == 403
    assert client.get(faculty + ".csv", headers=outside, params={"section_id": other_section}).status_code == 404
    assert client.get(f"faculty/semesters/{next_sem}/attendance.xlsx", headers=outside).status_code == 404
    assert client.get(admin + ".csv", params={"section_id": -1}).status_code == 422
    assert client.get(admin + ".pdf").status_code == 422
    assert client.get("admin/semesters/9999/attendance.csv").status_code == 404

    def rows(response):
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        assert response.content.startswith(b"\xef\xbb\xbf")
        return list(csv.DictReader(io.StringIO(response.content.decode("utf-8-sig"))))

    result = client.get(faculty + ".csv", headers=teacher)
    assert result.headers["content-disposition"] == f'attachment; filename="semester-{sem}-attendance.csv"'
    export = rows(result)
    assert {(r["Subject code"], r["Section"]) for r in export} == {
        ("TEST", "Test Section"), ("OTHER", "Second section")}
    own = next(r for r in export if r["Subject code"] == "TEST" and r["Enrollment number"] == "0007")
    assert [own[k] for k in ("Eligible sessions", "Present", "Absent", "Pending review", "Attendance %")] == [
        "3", "1", "1", "1", "50.00"]
    assert own["Student name"] == "'=2+2"
    undecided = next(r for r in export if r["Enrollment number"] == "TEST-02")
    assert undecided["Attendance %"] == "" and undecided["Pending review"] == "1"
    all_rows = rows(client.get(admin + ".csv"))
    all_test = next(r for r in all_rows if r["Subject code"] == "TEST" and r["Enrollment number"] == "0007")
    assert all_test["Attendance %"] == "33.33"
    assert len(rows(client.get(admin + ".csv", params={"section_id": first_section}))) == 2
    assert {r["Subject code"] for r in rows(client.get(faculty + ".csv", headers=teacher,
                                                      params={"section_id": other_section}))} == {"OTHER"}
    result = client.get(admin + ".xlsx", params={"section_id": first_section})
    assert result.status_code == 200 and result.headers["content-type"].endswith("spreadsheetml.sheet")
    assert f"semester-{sem}-section-{first_section}-attendance.xlsx" in result.headers["content-disposition"]
    workbook = load_workbook(io.BytesIO(result.content))
    sheet = workbook.active
    assert sheet.freeze_panes == "A2"
    assert sheet["G2"].value == "0007" and sheet["G2"].data_type == "s"
    assert sheet["H2"].value == "=2+2" and sheet["H2"].data_type == "s"
    assert sheet["M2"].value == pytest.approx(1/3) and sheet["M2"].number_format == "0.00%"
    assert sheet["M3"].value is None


def test_admin_directory_lists_student_enrollments_and_faculty_assignments(client, teaching, database):
    students, faculty = "admin/directory/students", "admin/directory/faculty"
    anonymous = TestClient(app, base_url="http://testserver/api/v1/")
    for endpoint in (students, faculty):
        assert anonymous.get(endpoint).status_code == 401
        for role in ("teacher", "student"):
            assert client.get(endpoint, headers=teaching[role]).status_code == 403
        assert client.post(endpoint, json={}).status_code == 405
    assert client.get(students, params={"limit": 51}).status_code == 422

    page = client.get(students, params={"limit": 1})
    assert page.status_code == 200 and page.headers["Cache-Control"] == "no-store"
    assert page.json()["has_more"]
    assert page.json()["rows"][0]["enrollment_number"] == "TEST-01"
    assert client.get(students, params={"offset": 1, "limit": 1}).json()["rows"][0]["enrollment_number"] == "TEST-02"
    section = teaching["assignment"]["section_id"]
    result = client.get(students, params={"q": "test-02", "year": "Test Year", "semester": 1,
                                          "branch": "T", "section_id": section}).json()
    assert len(result["rows"]) == 1
    assert result["rows"][0]["full_name"] == "Test Two"
    assert set(result["rows"][0]) == {"student_id", "full_name", "enrollment_number", "section_id",
                                      "section", "branch", "semester", "academic_year"}
    assert not client.get(students, params={"q": "%"}).json()["rows"]
    with database() as db:
        second = db.query(Student).filter_by(enrollment_number="TEST-02").one()
        db.query(Enrollment).filter_by(student_id=second.id).one().is_active = False
        db.commit()
    assert len(client.get(students, params={"section_id": section}).json()["rows"]) == 1
    assert client.get(students, params={"q": "test-02"}).json()["rows"][0]["section"] is None

    post(client, "admin/faculty", {"username": "unassigned", "employee_code": "U1", "full_name": "Unassigned"})
    result = client.get(faculty, params={"q": "t1"})
    assert result.status_code == 200 and result.headers["Cache-Control"] == "no-store"
    profile, = result.json()["rows"]
    assert set(profile) == {"id", "full_name", "employee_code", "assignments"}
    assignment, = profile["assignments"]
    assert assignment["subject"] == "Test subject" and assignment["section"] == "Test Section"
    assert client.get(faculty, params={"q": "unassigned"}).json()["rows"][0]["assignments"] == []


def test_admin_directory_writes_are_audited_and_preserve_attendance(client, teaching, database):
    from app.db import CredentialState, Faculty

    section = teaching["assignment"]["section_id"]
    target = client.get("admin/directory/students", params={"q": "test-01"}).json()["rows"][0]
    faculty = client.get("admin/directory/faculty", params={"q": "teacher"}).json()["rows"][0]
    faculty_id = faculty["id"]
    student_id = target["student_id"]
    name_path = f"admin/directory/students/{student_id}/name"
    faculty_name_path = f"admin/directory/faculty/{faculty_id}/name"
    assignment_path = f"admin/directory/faculty/{faculty_id}/assignments"
    new_subject = post(client, "subjects", {"branch_id": teaching["branch_id"], "name": "Another subject", "code": "OTHER"})
    name = {"expected_name": target["full_name"], "full_name": "Corrected Name", "reason": "Verified roster spelling"}
    faculty_name = {"expected_name": faculty["full_name"], "full_name": "Corrected Teacher", "reason": "Verified staff records"}
    assignment = {"section_id": section, "subject_id": new_subject["id"], "reason": "Approved timetable"}
    for endpoint, payload in ((name_path, name), (faculty_name_path, faculty_name), (assignment_path, assignment)):
        assert TestClient(app, base_url="http://testserver/api/v1/").post(endpoint, json=payload).status_code == 401
        for key in ("student", "teacher"):
            assert client.post(endpoint, json=payload, headers=teaching[key]).status_code == 403
        assert client.post(endpoint, json={**payload, "reason": "   "}).status_code == 422

    opened = client.post("faculty/sessions", json=teaching["start"], headers=teaching["teacher"])
    assert opened.status_code == 200
    session_id = opened.json()["id"]
    assert client.post(f"faculty/sessions/{session_id}/close", headers=teaching["teacher"]).status_code == 200

    def original_state(db):
        student = db.get(Student, student_id)
        credentials = db.get(CredentialState, student.user_id)
        outcome = db.get(AttendanceOutcome, (session_id, student_id))
        enrollment = db.query(Enrollment).filter_by(student_id=student_id, section_id=section).one()
        user = db.get(User, student.user_id)
        return (student.enrollment_number, user.username, user.password_hash, credentials.version,
                credentials.pending, enrollment.is_active, outcome.status)
    with database() as db:
        before = original_state(db)

    denied = client.post(name_path, json={**name, "enrollment_number": "not-allowed"})
    assert denied.status_code == 422
    assert client.post(name_path, json=name).json()["full_name"] == "Corrected Name"
    assert client.post(name_path, json={**name, "full_name": "A stale edit"}).status_code == 409
    assert client.post(faculty_name_path, json=faculty_name).json()["full_name"] == "Corrected Teacher"
    added = client.post(assignment_path, json=assignment)
    assert added.status_code == 200
    assignment_id = added.json()["id"]
    assert client.post(assignment_path, json=assignment).status_code == 409
    assert client.get("admin/directory/students", params={"q": "test-01"}).json()["rows"][0]["full_name"] == "Corrected Name"
    faculty_row = client.get("admin/directory/faculty", params={"q": "t1"}).json()["rows"][0]
    assert faculty_row["full_name"] == "Corrected Teacher"
    assert {row["id"] for row in faculty_row["assignments"]} == {teaching["start"]["assignment_id"], assignment_id}

    with database() as db:
        assert original_state(db) == before
        assert db.get(Faculty, faculty_id).employee_code == "T1"
        events = db.query(AuditLog).filter_by(action="directory.name.correct").all()
        assert len(events) == 2 and all(e.actor_user_id and e.created_at for e in events)
        student_event = next(e for e in events if e.entity_type == "student")
        assert json.loads(student_event.details) == {"previous_name": name["expected_name"],
                                                     "full_name": name["full_name"], "reason": name["reason"]}
        assignment_event = db.query(AuditLog).filter_by(action="teaching_assignment.create", entity_id=str(assignment_id)).one()
        assert json.loads(assignment_event.details)["reason"] == assignment["reason"]


@pytest.mark.parametrize("preview", [[(f"{i:05d}", f"Demo Student {i}") for i in range(100)]], indirect=True)
@pytest.mark.parametrize("file_format", ["xlsx", "csv"])
def test_bulk_roster_downloads_codes_once(client, database, preview, file_format):
    from app.core import hash_token
    from app.db import CredentialState

    batch, _ = preview
    path = f"admin/roster-imports/{batch}/confirm"
    admin_headers = dict(client.headers)
    client.headers.pop("Authorization")
    assert client.post(path, params={"activation_format": file_format}).status_code == 401
    client.headers.update(admin_headers)
    faculty = post(client, "admin/faculty", {"username": "bulk-test-faculty",
                   "employee_code": "BULK-TEST", "full_name": "Test Faculty"})
    faculty_headers = activated_login(client, faculty)
    assert client.post(path, params={"activation_format": file_format}, headers=faculty_headers).status_code == 403

    result = client.post(path, params={"activation_format": file_format})
    assert result.status_code == 200
    assert "no-store" in result.headers["Cache-Control"]
    assert result.headers["Content-Disposition"].endswith(f"activation-codes.{file_format}\"")
    if file_format == "xlsx":
        sheet = load_workbook(io.BytesIO(result.content), read_only=True).active
        rows = list(sheet.values)
    else:
        rows = list(csv.reader(io.StringIO(result.content.decode("utf-8-sig"))))
    assert tuple(rows[0]) == ("Enrollment number", "Student name", "Activation code")
    entries = rows[1:]
    assert [(r[0], r[1]) for r in entries] == [(f"{i:05d}", f"Demo Student {i}") for i in range(100)]
    assert len({r[2] for r in entries}) == 100

    with database() as db:
        states = db.query(User, CredentialState).join(CredentialState).filter(User.username.in_(
            [r[0] for r in entries])).all()
        assert len(states) == 100
        state_by_user = {u.username: s for u, s in states}
        for number, _, code in entries:
            state = state_by_user[number]
            assert state.pending and state.code_digest == hash_token(code)
            assert state.expires_at > datetime.now(timezone.utc)
        assert db.query(AuditLog).filter_by(action="activation.issue", details=None).count() == 101

    code = entries[0][2]
    assert client.post(path, params={"activation_format": file_format}).status_code == 404
    assert code not in client.get(f"admin/roster-imports/{batch}").text
    student = entries[0][0]
    assert client.post("auth/login", json={"username": student, "password": PASSWORD}).status_code == 401
    payload = {"code": code, "new_password": PASSWORD}
    assert client.post("auth/activate", json=payload).status_code == 200
    assert client.post("auth/activate", json=payload).status_code == 400
    assert login(client, student, PASSWORD)


def test_bulk_roster_export_failure_rolls_back_import(client, database, preview, monkeypatch):
    from app import main

    batch, _ = preview
    def fail(*args):
        raise RuntimeError("test exporter failed")
    with monkeypatch.context() as patch:
        patch.setattr(main, "activation_file", fail)
        with pytest.raises(RuntimeError, match="test exporter failed"):
            client.post(f"admin/roster-imports/{batch}/confirm?activation_format=xlsx")
    with database() as db:
        assert db.get(RosterImport, batch).status == "preview"
        assert db.query(Student).count() == 0
        assert db.query(AuditLog).filter_by(action="activation.issue").count() == 0
    assert client.post(f"admin/roster-imports/{batch}/confirm?activation_format=xlsx").status_code == 200


def test_admin_transfers_and_deenrolls_without_rewriting_sessions(client, teaching, database):
    from app.db import Branch
    section = teaching["assignment"]["section_id"]
    data = client.get("admin/directory/students", params={"q":"test-01"}).json()["rows"][0]
    student_id = data["student_id"]
    path = f"admin/directory/students/{student_id}/enrollment"
    with database() as db:
        branch = db.get(Branch, teaching["branch_id"])
        dept_id = branch.department_id
    other = post(client, "branches", {"department_id":dept_id, "code":"OTHER", "name":"Other branch"})
    target = post(client, "sections", {"branch_id":other["id"], "semester_id":teaching["semester_id"], "name":"B"})
    payload = {"from_section_id":section, "to_section_id":target["id"], "reason":"Approved branch correction"}
    for role in ("student", "teacher"):
        assert client.post(path, json=payload, headers=teaching[role]).status_code == 403
        assert client.get("admin/audit-history", headers=teaching[role]).status_code == 403
    assert client.post(path, json={**payload, "reason":" "}).status_code == 422
    assert client.post(path, json={**payload, "to_section_id":section}).status_code == 422
    opened = client.post("faculty/sessions", json=teaching["start"], headers=teaching["teacher"]).json()["id"]
    assert client.post(path, json=payload).status_code == 200
    assert client.post(path, json=payload).status_code == 409
    moved = client.get("admin/directory/students", params={"q":"test-01"}).json()["rows"][0]
    assert moved["section_id"] == target["id"] and moved["branch"] == "OTHER"
    with database() as db:
        assert db.get(SessionParticipant, (opened, student_id)) is not None
        db.add(AuditLog(action="credential.private", entity_type="user", entity_id="1",
                        details=json.dumps({"secret":"synthetic-hidden-test-value"})))
        db.commit()
    assert client.post(f"faculty/sessions/{opened}/close", headers=teaching["teacher"]).status_code == 200
    assert client.post(path, json={"from_section_id":target["id"], "reason":"Withdrawn from section"}).status_code == 200
    assert client.get("admin/directory/students", params={"q":"test-01"}).json()["rows"][0]["section_id"] is None
    fresh = client.post("faculty/sessions", json=teaching["start"], headers=teaching["teacher"]).json()["id"]
    with database() as db:
        assert db.get(AttendanceOutcome, (opened, student_id)).status == "ABSENT"
        assert db.get(SessionParticipant, (fresh, student_id)) is None
        assert db.query(Enrollment).filter_by(student_id=student_id).count() == 2
    history = client.get("admin/audit-history")
    assert history.status_code == 200 and history.headers["Cache-Control"] == "no-store"
    assert "synthetic-hidden-test-value" not in history.text and "credential.private" not in history.text
    rows = [row for row in history.json()["items"] if row["action"].startswith("directory.enrollment")]
    assert [row["action"] for row in rows] == ["directory.enrollment.end", "directory.enrollment.transfer"]
    assert rows[0]["reason"] == "Withdrawn from section"
    assert "OTHER" in rows[1]["changes"]["to_section"] and rows[1]["actor"]
    assert client.get("admin/audit-history", params={"action":"directory.enrollment.end"}).json()["items"] == [rows[0]]
    assert client.get("admin/audit-history", params={"action":"credential.private"}).status_code == 422
    assert client.post("admin/audit-history", json={}).status_code == 405


def test_admin_idle_deadline_is_enforced_even_after_refresh(client, monkeypatch):
    from app import admin_sessions

    at = datetime.now(timezone.utc)
    monkeypatch.setattr(admin_sessions, "now", lambda: at)
    logged = client.post("auth/login", json={"username": ADMIN, "password": PASSWORD}).json()
    assert logged["admin_session_expires_in"] == 900
    bearer = lambda values: {"Authorization": "Bearer " + values["access_token"]}
    at += timedelta(minutes=14)
    assert client.get("admin/sections", headers=bearer(logged)).status_code == 200
    renewed = client.post("auth/refresh", json={"refresh_token": logged["refresh_token"]}).json()
    assert renewed["admin_session_expires_in"] == 60
    at += timedelta(minutes=1)
    assert client.get("admin/sections", headers=bearer(renewed)).status_code == 401
    assert client.post("auth/admin-activity", headers=bearer(renewed)).status_code == 401
    assert client.post("auth/refresh", json={"refresh_token":renewed["refresh_token"]}).status_code == 401


def test_admin_activity_never_extends_the_four_hour_maximum(client, monkeypatch, database):
    from app import admin_sessions
    from app.db import AdminLoginSession

    initial = datetime.now(timezone.utc)
    at = initial
    monkeypatch.setattr(admin_sessions, "now", lambda: at)
    logged = client.post("auth/login", json={"username": ADMIN, "password": PASSWORD}).json()
    headers = {"Authorization":"Bearer " + logged["access_token"]}
    for _ in range(17):
        at += timedelta(minutes=14)
        assert client.post("auth/admin-activity", headers=headers).status_code == 200
    assert at - initial == timedelta(hours=3, minutes=58)
    assert client.post("auth/admin-activity", headers=headers).json()["admin_session_expires_in"] == 120
    with database() as db:
        clock = db.query(AdminLoginSession).one()
        assert clock.absolute_expires_at == clock.idle_expires_at == initial + timedelta(hours=4)
    at = initial + timedelta(hours=4)
    assert client.get("admin/sections", headers=headers).status_code == 401
    assert client.post("auth/refresh", json={"refresh_token":logged["refresh_token"]}).status_code == 401


def test_admin_logout_revokes_access_and_faculty_session_is_unchanged(client):
    logged = client.post("auth/login", json={"username": ADMIN, "password": PASSWORD}).json()
    admin = {"Authorization":"Bearer " + logged["access_token"]}
    faculty = post_as_admin(client, admin)
    teacher = {"Authorization":"Bearer " + faculty["access_token"]}
    assert "admin_session_expires_in" not in faculty
    assert client.post("auth/admin-activity", headers=teacher).status_code == 403
    assert client.post("auth/logout", headers=admin, json={"refresh_token":logged["refresh_token"]}).status_code == 200
    assert client.get("admin/sections", headers=admin).status_code == 401
    assert client.get("auth/me", headers=teacher).status_code == 200
    refreshed = client.post("auth/refresh", json={"refresh_token":faculty["refresh_token"]})
    assert refreshed.status_code == 200 and "admin_session_expires_in" not in refreshed.json()


def post_as_admin(client, admin):
    client.headers.update(admin)
    faculty = post(client, "admin/faculty", {"username":"timeout-teacher", "employee_code":"TO-1", "full_name":"Timeout Teacher"})
    issued = client.post(f"admin/users/{faculty['user_id']}/activation").json()["code"]
    post(client, "auth/activate", {"code":issued, "new_password":PASSWORD})
    return client.post("auth/login", json={"username":faculty["username"], "password":PASSWORD}).json()
