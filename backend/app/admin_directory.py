"""Read-only, field-limited admin views over students and faculty."""
from sqlalchemy import and_, or_, select

from app.db import AcademicYear, Branch, Enrollment, Faculty, Section, Semester, Student, Subject, TeachingAssignment


def student_rows(db, *, search, year, semester, branch, section_id, offset, limit):
    statement = (
        select(Student.id.label("student_id"), Student.full_name, Student.enrollment_number,
               Section.id.label("section_id"), Section.name.label("section"), Branch.code.label("branch"),
               Semester.number.label("semester"), AcademicYear.label.label("academic_year"))
        .select_from(Student)
        .outerjoin(Enrollment, and_(Enrollment.student_id == Student.id, Enrollment.is_active.is_(True)))
        .outerjoin(Section, Section.id == Enrollment.section_id)
        .outerjoin(Branch, Branch.id == Section.branch_id)
        .outerjoin(Semester, Semester.id == Section.semester_id)
        .outerjoin(AcademicYear, AcademicYear.id == Semester.academic_year_id)
    )
    if search:
        statement = statement.where(or_(Student.full_name.icontains(search, autoescape=True),
                                        Student.enrollment_number.icontains(search, autoescape=True)))
    for column, value in ((AcademicYear.label, year), (Semester.number, semester),
                          (Branch.code, branch), (Section.id, section_id)):
        if value is not None:
            statement = statement.where(column == value)
    rows = db.execute(statement.order_by(Student.full_name, Student.id, Section.id)
                      .offset(offset).limit(limit + 1)).mappings().all()
    return {"rows": [dict(row) for row in rows[:limit]], "has_more": len(rows) > limit}


def faculty_rows(db, *, search, offset, limit):
    statement = select(Faculty.id, Faculty.full_name, Faculty.employee_code)
    if search:
        statement = statement.where(or_(Faculty.full_name.icontains(search, autoescape=True),
                                        Faculty.employee_code.icontains(search, autoescape=True)))
    rows = db.execute(statement.order_by(Faculty.full_name, Faculty.id)
                      .offset(offset).limit(limit + 1)).mappings().all()
    records = {row.id: {**row, "assignments": []} for row in rows[:limit]}
    if records:
        assigned = (
            select(TeachingAssignment.id, TeachingAssignment.faculty_id, Subject.name.label("subject"),
                   Subject.code.label("subject_code"), Section.name.label("section"), Branch.code.label("branch"),
                   Semester.number.label("semester"), AcademicYear.label.label("academic_year"))
            .select_from(TeachingAssignment)
            .join(Subject, Subject.id == TeachingAssignment.subject_id)
            .join(Section, Section.id == TeachingAssignment.section_id)
            .join(Branch, Branch.id == Section.branch_id)
            .join(Semester, Semester.id == Section.semester_id)
            .join(AcademicYear, AcademicYear.id == Semester.academic_year_id)
            .where(TeachingAssignment.faculty_id.in_(records))
            .order_by(AcademicYear.label.desc(), Semester.number, Branch.code, Section.name, Subject.code)
        )
        for row in db.execute(assigned).mappings():
            data = dict(row)
            records[data.pop("faculty_id")]["assignments"].append(data)
    return {"rows": list(records.values()), "has_more": len(rows) > limit}
