"""Synthetic setup through the API and independent DB assertions for run.sh."""
import io
import json
import os
import sys

import httpx
from openpyxl import Workbook

from app.db import AttendanceAttempt, AttendanceOutcome, AttendanceSession, AuditLog, SessionLocal, Student, User


def seed(api):
    def post(path, **kwargs):
        response = api.post(path, **kwargs)
        response.raise_for_status()
        return response.json()

    password = os.environ["DEMO_PASSWORD"]
    username = os.environ["BOOTSTRAP_ADMIN_EMAIL"]
    bootstrap = os.environ["BOOTSTRAP_ADMIN_PASSWORD"]
    def login(secret):
        token = post("auth/login", json={"username": username, "password": secret})
        api.headers["Authorization"] = "Bearer " + token["access_token"]

    login(bootstrap)
    post("auth/change-password", json={"current_password": bootstrap, "new_password": password})
    login(password)
    dept = post("departments", json={"name": "Demo sciences"})
    branch = post("branches", json={"department_id": dept["id"], "code": "DEMO", "name": "Demo lab"})
    year = post("academic-years", json={"label": "Demo year"})
    term = post("semesters", json={"academic_year_id": year["id"], "number": 1})
    section = post("sections", json={"branch_id": branch["id"], "semester_id": term["id"], "name": "A"})
    subject = post("subjects", json={"branch_id": branch["id"], "name": "Demo optics", "code": "OPT"})
    post("rooms", json={"name": "Demo classroom"})
    teacher = post("admin/faculty", json={"username": "demo-faculty", "employee_code": "DEMO-F", "full_name": "Demo Faculty"})
    post("admin/teaching-assignments", json={"faculty_user_id": teacher["user_id"], "section_id": section["id"], "subject_id": subject["id"]})
    workbook = Workbook()
    for row in [("enrollment_number", "full_name"), ("DEMO-01", "Demo Scanner"), ("DEMO-02", "Demo No-show")]:
        workbook.active.append(row)
    buffer = io.BytesIO()
    workbook.save(buffer)
    batch = post("admin/roster-imports/preview", params={"section_id": section["id"]}, files={"file": ("demo.xlsx", buffer.getvalue())})
    accounts = post(f"admin/roster-imports/{batch['import_id']}/confirm")["accounts"]
    for account in [teacher, next(a for a in accounts if a["username"] == "DEMO-01")]:
        code = post(f"admin/users/{account['user_id']}/activation")["code"]
        post("auth/activate", json={"code": code, "new_password": password})


def verify():
    with SessionLocal() as db:
        session = db.query(AttendanceSession).one()
        teacher = db.query(User).filter_by(username="demo-faculty").one()
        scanner = db.query(Student).filter_by(enrollment_number="DEMO-01").one()
        missing = db.query(Student).filter_by(enrollment_number="DEMO-02").one()
        attempt = db.query(AttendanceAttempt).one()
        assert (attempt.session_id, attempt.student_id) == (session.id, scanner.id)
        assert session.closed_at and attempt.qr_verified_at
        assert db.get(AttendanceOutcome, (session.id, scanner.id)).status == "PENDING_REVIEW"
        outcome = db.get(AttendanceOutcome, (session.id, missing.id))
        event = db.query(AuditLog).filter_by(action="attendance.review").one()
        assert event.entity_id == f"{session.id}:{missing.id}"
        assert event.actor_user_id == outcome.reviewer_user_id == teacher.id
        assert event.created_at == outcome.reviewed_at
        assert outcome.reason == "Instructor observed the synthetic lab exercise."
        assert outcome.status == "PRESENT" and outcome.version == 1
        assert json.loads(event.details) == {"session_id": session.id, "student_id": missing.id, "previous": "ABSENT",
                                             "status": outcome.status, "reason": outcome.reason, "version": outcome.version}
    print("PASS: one QR-verified pending attempt and one audited absent-to-present correction.")


if __name__ == "__main__":
    if sys.argv[1:] == ["seed"]:
        with httpx.Client(base_url="http://127.0.0.1:8765/api/v1/", trust_env=False) as client:
            seed(client)
    elif sys.argv[1:] == ["verify"]:
        verify()
    else:
        raise SystemExit("Use run.sh to run the disposable demo.")
