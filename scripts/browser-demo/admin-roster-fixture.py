"""Synthetic Excel files and database checks for the loopback admin portal rehearsal."""
import os
import sys
from pathlib import Path

from openpyxl import Workbook
from app.db import AuditLog, CredentialState, Enrollment, RosterImport, Section, SessionLocal, Student, User

numbers = ["PORTAL-01", "PORTAL-02"]


def workbooks():
    for name, second_name in [("invalid", None), ("valid", "Demo Two")]:
        workbook = Workbook()
        sheet = workbook.active
        sheet.append(["enrollment_number", "full_name"])
        sheet.append([numbers[0], "Demo One"])
        sheet.append([numbers[1], second_name])
        workbook.save(Path(os.environ["TMPDIR"]) / f"{name}.xlsx")


def verify(import_id, confirmed):
    with SessionLocal() as db:
        batch = db.get(RosterImport, import_id)
        assert batch and batch.status == ("confirmed" if confirmed else "preview")
        assert db.get(Section, batch.section_id).name == "A"
        expected = len(numbers) if confirmed else 0
        assert db.query(User).filter(User.username.in_(numbers)).count() == expected
        students = db.query(Student).filter(Student.enrollment_number.in_(numbers)).all()
        assert len(students) == expected
        for student in students:
            assert db.get(CredentialState, student.user_id).pending
            enrollment = db.query(Enrollment).filter_by(student_id=student.id).one()
            assert enrollment.section_id == batch.section_id and enrollment.is_active
        assert db.query(AuditLog).filter_by(action="roster.confirm", entity_id=str(import_id)).count() == int(confirmed)


if __name__ == "__main__":
    if sys.argv[1:] == ["workbooks"]:
        workbooks()
    elif len(sys.argv) == 3 and sys.argv[1] in ("preview", "confirmed"):
        verify(int(sys.argv[2]), sys.argv[1] == "confirmed")
    else:
        raise SystemExit("Use scripts/browser-demo/run.sh")
