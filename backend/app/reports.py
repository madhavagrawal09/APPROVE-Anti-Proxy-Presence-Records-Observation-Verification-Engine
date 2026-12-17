"""Read-only reports over the frozen rosters of closed sessions."""
import csv
from datetime import datetime, time, timezone
import io
import unicodedata

from sqlalchemy import case, func, select

from app.db import (AcademicYear, AttendanceOutcome, AttendanceSession, Section, Semester,
                    SessionParticipant, Student, Subject, TeachingAssignment)


def roster_query(*columns):
    return (select(*columns).select_from(SessionParticipant)
            .join(AttendanceSession, AttendanceSession.id == SessionParticipant.session_id)
            .join(TeachingAssignment, TeachingAssignment.id == AttendanceSession.assignment_id)
            .outerjoin(AttendanceOutcome,
                       (AttendanceOutcome.session_id == SessionParticipant.session_id) &
                       (AttendanceOutcome.student_id == SessionParticipant.student_id))
            .where(AttendanceSession.closed_at.is_not(None)))


def tallies():
    status = AttendanceOutcome.status
    return (func.count().label("eligible"),
            func.count(case((status == "PRESENT", 1))).label("present"),
            func.count(case((status == "ABSENT", 1))).label("absent"))


def totals(eligible, present, absent):
    decided = present + absent
    return {"present": present, "absent": absent, "pending": eligible - decided,
            "percentage": round(100 * present / decided, 2) if decided else None}


def student_semesters(db, student_id, *, from_date=None, to_date=None):
    context = (Semester.id, Semester.number, AcademicYear.label, Subject.id, Subject.code, Subject.name)
    query = (roster_query(*context, *tallies())
             .join(Section, Section.id == TeachingAssignment.section_id)
             .join(Semester, Semester.id == Section.semester_id)
             .join(AcademicYear, AcademicYear.id == Semester.academic_year_id)
             .join(Subject, Subject.id == TeachingAssignment.subject_id)
             .where(SessionParticipant.student_id == student_id)
             .group_by(*context).order_by(AcademicYear.label.desc(), Semester.number.desc(), Subject.code))
    if from_date:
        query = query.where(AttendanceSession.started_at >= datetime.combine(from_date, time.min, timezone.utc))
    if to_date:
        query = query.where(AttendanceSession.started_at <= datetime.combine(to_date, time.max, timezone.utc))
    semesters = {}
    for term, number, year, subject_id, code, name, eligible, present, absent in db.execute(query):
        report = semesters.setdefault(term, {"semester_id": term, "semester": number, "academic_year": year,
                                            "subjects": []})
        report["subjects"].append({"subject_id": subject_id, "code": code, "subject": name,
                                   **totals(eligible, present, absent)})
    for report in semesters.values():
        subjects = report["subjects"]
        present, absent, pending = (sum(row[key] for row in subjects) for key in ("present", "absent", "pending"))
        report.update(totals(present + absent + pending, present, absent))
    return list(semesters.values())


def class_thresholds(db, assignment_id):
    query = (roster_query(SessionParticipant.student_id, *tallies())
             .where(TeachingAssignment.id == assignment_id).group_by(SessionParticipant.student_id))
    counts = {"students": 0, "above_60": 0, "above_75": 0, "no_decisions": 0, "pending_sessions": 0}
    for _, eligible, present, absent in db.execute(query):
        decided = present + absent
        counts["students"] += 1
        counts["no_decisions"] += decided == 0
        counts["pending_sessions"] += eligible - decided
        counts["above_60"] += present * 100 > decided * 60
        counts["above_75"] += present * 100 > decided * 75
    return counts


def spreadsheet_text(value):
    # Flatten control characters, then guard the first meaningful character.
    value = "".join(" " if unicodedata.category(c) in ("Cc", "Cf") else c for c in value)
    if unicodedata.normalize("NFKC", value).lstrip().startswith(("=", "+", "-", "@")):
        return "'" + value
    return value


def session_csv(db, session_id):
    query = (roster_query(Student.enrollment_number, Student.full_name, AttendanceOutcome.status)
             .join(Student, Student.id == SessionParticipant.student_id)
             .where(SessionParticipant.session_id == session_id).order_by(Student.enrollment_number))
    output = io.StringIO(newline="")
    writer = csv.writer(output, quoting=csv.QUOTE_ALL)
    writer.writerow(("Enrollment number", "Student name", "Attendance"))
    for number, name, status in db.execute(query):
        writer.writerow((spreadsheet_text(number), spreadsheet_text(name), status or "PENDING_REVIEW"))
    return output.getvalue()


SEMESTER_COLUMNS = ("Academic year", "Semester", "Branch", "Section", "Subject code", "Subject",
                    "Enrollment number", "Student name", "Eligible sessions", "Present", "Absent",
                    "Pending review", "Attendance %")
SEMESTER_ROW_LIMIT = 25_000


def semester_attendance(db, semester_id, *, faculty_id=None, section_id=None):
    """One row per student, section and subject, based only on closed roster snapshots."""
    from app.db import Branch

    dimensions = (AcademicYear.label, Semester.number, Branch.code, Section.name, Subject.code,
                  Subject.name, Student.enrollment_number, Student.full_name)
    query = (roster_query(*dimensions, *tallies())
             .join(Student, Student.id == SessionParticipant.student_id)
             .join(Subject, Subject.id == TeachingAssignment.subject_id)
             .join(Section, Section.id == TeachingAssignment.section_id)
             .join(Branch, Branch.id == Section.branch_id)
             .join(Semester, Semester.id == Section.semester_id)
             .join(AcademicYear, AcademicYear.id == Semester.academic_year_id)
             .where(Semester.id == semester_id)
             .group_by(*dimensions).order_by(Branch.code, Section.name, Subject.code, Student.enrollment_number))
    if faculty_id is not None:
        query = query.where(TeachingAssignment.faculty_id == faculty_id)
    if section_id is not None:
        query = query.where(Section.id == section_id)
    rows = db.execute(query.limit(SEMESTER_ROW_LIMIT + 1)).all()
    if len(rows) > SEMESTER_ROW_LIMIT:
        return None
    return [(*fields, eligible, present, absent, eligible - present - absent,
             present / (present + absent) if present + absent else None)
            for *fields, eligible, present, absent in rows]


def semester_csv(rows):
    output = io.StringIO(newline="")
    writer = csv.writer(output, quoting=csv.QUOTE_ALL)
    writer.writerow(SEMESTER_COLUMNS)
    for *fields, rate in rows:
        writer.writerow([*(spreadsheet_text(v) if isinstance(v, str) else v for v in fields),
                         "" if rate is None else f"{rate * 100:.2f}"])
    return output.getvalue().encode("utf-8-sig")


def semester_xlsx(rows):
    from openpyxl import Workbook
    from openpyxl.cell import WriteOnlyCell
    from openpyxl.styles import Font
    from openpyxl.utils import get_column_letter

    book = Workbook(write_only=True)
    sheet = book.create_sheet("Semester attendance")
    sheet.freeze_panes = "A2"
    for i, width in enumerate((16, 12, 14, 16, 16, 30, 22, 28, 17, 12, 12, 17, 16), 1):
        sheet.column_dimensions[get_column_letter(i)].width = width
    sheet.auto_filter.ref = f"A1:M{len(rows) + 1}"
    headers = [WriteOnlyCell(sheet, value=title) for title in SEMESTER_COLUMNS]
    for cell in headers:
        cell.font = Font(bold=True)
    sheet.append(headers)
    for *fields, rate in rows:
        values = []
        for value in fields:
            if isinstance(value, str):
                # Explicit string type preserves leading zeroes and never evaluates input.
                value = "".join(" " if unicodedata.category(c) in ("Cc", "Cf") else c for c in value)
                cell = WriteOnlyCell(sheet, value=value)
                cell.data_type = "s"
                values.append(cell)
            else:
                values.append(value)
        percentage = WriteOnlyCell(sheet, value=rate)
        percentage.number_format = "0.00%"
        sheet.append([*values, percentage])
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()
