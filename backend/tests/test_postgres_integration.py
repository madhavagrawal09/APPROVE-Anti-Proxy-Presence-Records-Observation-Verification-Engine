"""Set APPROVE_TEST_DATABASE_URL to a disposable PostgreSQL database to run."""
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
