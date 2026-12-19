from datetime import date, datetime, time, timedelta, timezone
import json
import secrets
import jwt
from fastapi import FastAPI,Request,Depends,HTTPException,UploadFile,File
from fastapi import Query, Response
from fastapi.exceptions import RequestValidationError
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPBearer,HTTPAuthorizationCredentials
from pydantic import BaseModel,Field
from pydantic import ConfigDict, StringConstraints
from typing import Annotated, Literal
from sqlalchemy import and_, case, func, insert, literal, or_, select, update
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session
from app.core import settings,hash_password,verify_password,new_refresh_token,hash_token,access_token,decode_access
from app.db import *
from app import admin_audit, admin_directory, admin_sessions, reports
from app.activation_export import activation_file
from app.device import public_key, valid_signature
from app.ble import advertisement
from app.session_qr import display_payload
from app.rate_limits import consume
from app.roster import parse_roster,validate_roster

cfg=settings(); app=FastAPI(title=cfg.app_name,version="0.1.0")
app.add_middleware(CORSMiddleware,allow_origins=cfg.allowed_origins,allow_credentials=True,
    allow_methods=["GET","POST","PATCH","DELETE"],allow_headers=["Authorization","Content-Type"])
bearer=HTTPBearer(auto_error=False)
def roles(db,user_id): return [r[0] for r in db.query(Role.name).join(UserRole).filter(UserRole.user_id==user_id).all()]
@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, exc: RequestValidationError):
    if request.url.path.startswith(cfg.api_v1_prefix + "/auth/"):
        return JSONResponse({"detail": "Invalid authentication request"}, status_code=422)
    if request.url.path.endswith("/devices"):
        return JSONResponse({"detail": "Invalid device registration"}, status_code=422)
    if request.url.path.endswith("/check-in"):
        return JSONResponse({"detail": "Invalid check-in request"}, status_code=422)
    return await request_validation_exception_handler(request, exc)


def credential_version(db, user_id):
    state = db.get(CredentialState, user_id)
    return state.version if state else 0


def locked_user(db, user_id):
    # All credential writers lock the user first, including on SQLite where
    # SELECT FOR UPDATE has no effect. Refresh-session locks come second.
    if db.get_bind().dialect.name == "sqlite":
        db.execute(update(User).where(User.id == user_id).values(is_active=User.is_active))
    db.expire_all()
    return db.scalar(select(User).where(User.id == user_id).with_for_update())


def authenticated_user(request: Request, auth:HTTPAuthorizationCredentials|None=Depends(bearer),db:Session=Depends(get_db)):
    if not auth: raise HTTPException(401,"Authentication required")
    try:
        claims = decode_access(auth.credentials)
        uid = int(claims["sub"])
    except (jwt.PyJWTError,ValueError,KeyError): raise HTTPException(401,"Invalid or expired access token")
    user = db.get(User, uid)
    state = db.get(CredentialState, uid)
    if (not user or not user.is_active or (state and state.pending)
            or claims.get("version", 0) != (state.version if state else 0)
            or claims.get("must_change_password") != user.must_change_password):
        raise HTTPException(401, "Account or session unavailable")
    if not user.must_change_password and ("admin" in claims.get("roles", []) or claims.get("admin_login_id")):
        session = admin_sessions.live(db, claims.get("admin_login_id"), uid)
        request.state.admin_login_id = session.id
    return user


def current_user(user: User = Depends(authenticated_user)):
    if user.must_change_password:
        raise HTTPException(403, "Password change required")
    return user

def admin(request: Request,user:User=Depends(current_user),db:Session=Depends(get_db)):
    if "admin" not in roles(db,user.id): raise HTTPException(403,"Administrator role required")
    if not getattr(request.state, "admin_login_id", None):
        raise HTTPException(401, "Admin session timed out. Sign in again.")
    return user
def tokens(db,user):
    assigned = roles(db,user.id)
    clock = admin_sessions.start(db, user.id) if "admin" in assigned and not user.must_change_password else None
    access=access_token(user.id,assigned,user.must_change_password,credential_version(db,user.id),
                        admin_login_id=clock.id if clock else None)
    if user.must_change_password:
        return {"access_token": access, "token_type": "bearer", "must_change_password": True,
                "expires_in": cfg.access_token_minutes * 60}
    refresh=new_refresh_token()
    refresh_row = RefreshSession(user_id=user.id,token_hash=hash_token(refresh),
        expires_at=datetime.now(timezone.utc)+timedelta(days=cfg.refresh_token_days))
    db.add(refresh_row)
    if clock is not None:
        db.flush()
        db.add(AdminRefreshLink(refresh_session_id=refresh_row.id, admin_login_id=clock.id))
    db.commit()
    return {"access_token":access,"refresh_token":refresh,"token_type":"bearer",
        "expires_in":cfg.access_token_minutes*60,"must_change_password":user.must_change_password,
        **(admin_sessions.metadata(clock) if clock else {})}
class Login(BaseModel):
    username:str=Field(min_length=1,max_length=80); password:str=Field(min_length=1,max_length=256)
class Refresh(BaseModel): refresh_token:str
class PasswordChange(BaseModel):
    current_password:str; new_password:str=Field(min_length=12,max_length=128)
@app.get("/health")
def health(): return {"status":"ok","service":"approve-api"}
@app.get(cfg.api_v1_prefix + "/auth/ready")
def sign_in_ready(db: Session = Depends(get_db)):
    # No credentials, account reads, or writes. Check the same database pool as sign-in.
    headers = {"Cache-Control": "no-store"}
    try:
        db.execute(select(literal(1)))
    except SQLAlchemyError:
        return JSONResponse({"status": "unavailable"}, status_code=503, headers=headers)
    return JSONResponse({"status": "ready"}, headers=headers)


@app.post(cfg.api_v1_prefix+"/auth/login")
def login(data:Login,request:Request,db:Session=Depends(get_db)):
    peer = request.client.host if request.client else "unknown"
    consume(db, cfg.login_window_seconds, [
        ("login_peer", peer, cfg.login_peer_limit),
        ("login_identity_peer", peer + "\0" + data.username, cfg.login_identity_peer_limit),
    ])
    uid=db.scalar(select(User.id).where(User.username == data.username))
    user=locked_user(db, uid) if uid is not None else None
    if not user or not user.is_active or user.password_hash == "!" or not verify_password(data.password,user.password_hash): raise HTTPException(401,"Invalid username or password")
    return tokens(db,user)
@app.post(cfg.api_v1_prefix+"/auth/refresh")
def refresh(data:Refresh,db:Session=Depends(get_db)):
    old=hash_token(data.refresh_token)
    uid = db.scalar(select(RefreshSession.user_id).where(RefreshSession.token_hash == old))
    if uid is None: raise HTTPException(401,"Refresh token invalid or expired")
    user = locked_user(db, uid)
    session=db.query(RefreshSession).filter_by(token_hash=old).with_for_update().first()
    now=datetime.now(timezone.utc)
    if not session or session.revoked_at or session.expires_at.replace(tzinfo=timezone.utc)<=now:
        if session and session.revoked_at:
            db.query(RefreshSession).filter_by(user_id=session.user_id).update({"revoked_at":now}); db.commit()
        raise HTTPException(401,"Refresh token invalid or expired")
    if not user or not user.is_active or user.must_change_password: raise HTTPException(401,"Account unavailable")
    assigned = roles(db, user.id)
    link = db.get(AdminRefreshLink, session.id)
    clock = admin_sessions.live(db, link.admin_login_id if link else None, user.id) if "admin" in assigned or link else None
    new=new_refresh_token(); new_hash=hash_token(new); session.revoked_at=now; session.replaced_by_hash=new_hash
    replacement = RefreshSession(user_id=user.id,token_hash=new_hash,expires_at=now+timedelta(days=cfg.refresh_token_days))
    db.add(replacement)
    if clock is not None:
        db.flush()
        db.add(AdminRefreshLink(refresh_session_id=replacement.id, admin_login_id=clock.id))
    access=access_token(user.id,assigned,user.must_change_password,credential_version(db,user.id),
                        admin_login_id=clock.id if clock else None); db.commit()
    return {"access_token":access,"refresh_token":new,"token_type":"bearer","expires_in":cfg.access_token_minutes*60,
            "must_change_password":user.must_change_password, **(admin_sessions.metadata(clock) if clock else {})}


@app.post(cfg.api_v1_prefix + "/auth/admin-activity")
def record_admin_activity(request: Request, response: Response, actor: User = Depends(admin), db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    return admin_sessions.touch(db, request.state.admin_login_id, actor.id)


@app.post(cfg.api_v1_prefix+"/auth/logout")
def logout(request: Request, data:Refresh,db:Session=Depends(get_db),user:User=Depends(current_user)):
    item=db.query(RefreshSession).filter_by(user_id=user.id,token_hash=hash_token(data.refresh_token)).first()
    stamp = now()
    if item and not item.revoked_at:
        item.revoked_at = stamp
    sid = getattr(request.state, "admin_login_id", None)
    if sid:
        db.execute(update(AdminLoginSession).where(AdminLoginSession.id == sid,
                    AdminLoginSession.user_id == user.id).values(revoked_at=stamp))
    db.commit()
    return {"message":"Logged out"}
@app.get(cfg.api_v1_prefix+"/auth/me")
def me(user:User=Depends(current_user),db:Session=Depends(get_db)):
    return {"id":user.id,"username":user.username,"email":user.email,"roles":roles(db,user.id),"must_change_password":user.must_change_password}
@app.post(cfg.api_v1_prefix+"/auth/change-password")
def change_password(data:PasswordChange,user:User=Depends(authenticated_user),db:Session=Depends(get_db)):
    user = locked_user(db, user.id)
    if not user.is_active or user.password_hash == "!":
        raise HTTPException(401, "Account unavailable")
    if not verify_password(data.current_password,user.password_hash): raise HTTPException(400,"Current password is incorrect")
    if data.current_password==data.new_password: raise HTTPException(400,"New password must differ")
    user.password_hash=hash_password(data.new_password); user.must_change_password=False
    invalidate_credentials(db, user.id)
    db.add(AuditLog(actor_user_id=user.id, action="password.change", entity_type="user",
                    entity_id=str(user.id)))
    db.commit(); return {"message":"Password changed; sign in again"}


def invalidate_credentials(db, user_id):
    state = db.get(CredentialState, user_id)
    if state is None:
        state = CredentialState(user_id=user_id, version=0, pending=False)
        db.add(state)
    state.version += 1
    db.query(RefreshSession).filter_by(user_id=user_id, revoked_at=None).update({"revoked_at": now()})
    db.query(AdminLoginSession).filter_by(user_id=user_id, revoked_at=None).update({"revoked_at": now()})
    return state


def pending_account(db, username, email, *, activation_code=None, expires_at=None):
    user = User(username=username, email=email, password_hash="!", must_change_password=True)
    db.add(user)
    db.flush()
    db.add(CredentialState(user_id=user.id, pending=True,
                           code_digest=hash_token(activation_code) if activation_code else None,
                           expires_at=expires_at))
    return user


class Activation(BaseModel):
    code: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=12, max_length=128)


@app.post(cfg.api_v1_prefix + "/admin/users/{user_id}/activation")
def issue_activation(user_id: int, response: Response, actor: User = Depends(admin), db: Session = Depends(get_db)):
    user = locked_user(db, user_id)
    assigned = set(roles(db, user_id))
    if not user or not user.is_active or not user.must_change_password or not assigned or not assigned <= {"faculty", "student"}:
        raise HTTPException(404, "Eligible account not found")
    state = invalidate_credentials(db, user_id)
    action = "activation.replace" if state.code_digest else "activation.issue"
    code = secrets.token_urlsafe(32)
    deadline = now() + timedelta(hours=cfg.activation_ttl_hours)
    state.pending, state.code_digest, state.expires_at = True, hash_token(code), deadline
    user.password_hash = "!"
    db.add(AuditLog(actor_user_id=actor.id, action=action, entity_type="user", entity_id=str(user_id)))
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return {"user_id": user_id, "code": code, "expires_at": deadline}


class StudentActivationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enrollment_number: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]


@app.post(cfg.api_v1_prefix + "/admin/student-activations")
def issue_student_activation(data: StudentActivationRequest, response: Response,
                             actor: User = Depends(admin), db: Session = Depends(get_db)):
    user_id = db.scalar(select(Student.user_id).where(Student.enrollment_number == data.enrollment_number))
    if user_id is None:
        raise HTTPException(404, "Eligible account not found")
    return issue_activation(user_id, response, actor, db)


@app.post(cfg.api_v1_prefix + "/auth/activate")
def activate(data: Activation, request: Request, db: Session = Depends(get_db)):
    peer = request.client.host if request.client else "unknown"
    consume(db, cfg.login_window_seconds, [("activation_peer", peer, cfg.activation_peer_limit)])
    invalid = HTTPException(400, "Invalid or expired activation code")
    if not data.code.isascii():
        raise invalid
    digest = hash_token(data.code)
    uid = db.scalar(select(CredentialState.user_id).where(CredentialState.code_digest == digest))
    if uid is None:
        raise invalid
    user = locked_user(db, uid)
    state = db.get(CredentialState, uid)
    if (not user or not user.is_active or not state or not state.pending or state.code_digest != digest
            or not state.expires_at):
        raise invalid
    deadline = state.expires_at
    if deadline.tzinfo is None:  # SQLite stores UTC without an offset.
        deadline = deadline.replace(tzinfo=timezone.utc)
    if deadline <= now():
        raise invalid
    user.password_hash = hash_password(data.new_password)
    user.must_change_password = False
    invalidate_credentials(db, uid)
    state.pending, state.code_digest, state.expires_at = False, None, None
    db.add(AuditLog(actor_user_id=uid, action="activation.complete", entity_type="user", entity_id=str(uid)))
    db.commit()
    return {"message": "Account activated; sign in"}


@app.post(cfg.api_v1_prefix+"/departments")
def department(data:dict,db:Session=Depends(get_db),actor:User=Depends(admin)):
    name=str(data.get("name","")).strip()
    if len(name)<2 or len(name)>120: raise HTTPException(422,"Department name must contain 2–120 characters")
    obj=Department(name=name); db.add(obj); db.commit(); db.refresh(obj); return {"id":obj.id,"name":obj.name}
@app.post(cfg.api_v1_prefix+"/branches")
def branch(data:dict,db:Session=Depends(get_db),actor:User=Depends(admin)):
    dep=db.get(Department,data.get("department_id"))
    if not dep: raise HTTPException(404,"Department not found")
    obj=Branch(department_id=dep.id,code=str(data.get("code","")).strip(),name=str(data.get("name","")).strip())
    if not obj.code or not obj.name: raise HTTPException(422,"Branch code and name are required")
    db.add(obj); db.commit(); db.refresh(obj); return {"id":obj.id,"code":obj.code,"name":obj.name}
@app.post(cfg.api_v1_prefix+"/academic-years")
def academic_year(data:dict,db:Session=Depends(get_db),actor:User=Depends(admin)):
    if data.get("is_active"): db.query(AcademicYear).update({"is_active":False})
    obj=AcademicYear(label=str(data.get("label","")).strip(),is_active=bool(data.get("is_active",False)))
    db.add(obj); db.commit(); db.refresh(obj); return {"id":obj.id,"label":obj.label}
@app.post(cfg.api_v1_prefix+"/semesters")
def semester(data:dict,db:Session=Depends(get_db),actor:User=Depends(admin)):
    if not db.get(AcademicYear,data.get("academic_year_id")): raise HTTPException(404,"Academic year not found")
    obj=Semester(academic_year_id=data["academic_year_id"],number=int(data["number"]))
    if not 1<=obj.number<=12: raise HTTPException(422,"Semester number must be 1–12")
    db.add(obj); db.commit(); db.refresh(obj); return {"id":obj.id,"number":obj.number}
@app.post(cfg.api_v1_prefix+"/sections")
def section(data:dict,db:Session=Depends(get_db),actor:User=Depends(admin)):
    if not db.get(Branch,data.get("branch_id")) or not db.get(Semester,data.get("semester_id")): raise HTTPException(404,"Branch or semester not found")
    obj=Section(branch_id=data["branch_id"],semester_id=data["semester_id"],name=str(data.get("name","")).strip())
    db.add(obj); db.commit(); db.refresh(obj); return {"id":obj.id,"name":obj.name}
@app.post(cfg.api_v1_prefix+"/subjects")
def subject(data:dict,db:Session=Depends(get_db),actor:User=Depends(admin)):
    if not db.get(Branch,data.get("branch_id")): raise HTTPException(404,"Branch not found")
    obj=Subject(branch_id=data["branch_id"],code=data["code"],name=data["name"]); db.add(obj); db.commit(); db.refresh(obj)
    return {"id":obj.id,"code":obj.code,"name":obj.name}
@app.post(cfg.api_v1_prefix+"/rooms")
def room(data:dict,db:Session=Depends(get_db),actor:User=Depends(admin)):
    obj=Room(name=data["name"],building=data.get("building")); db.add(obj); db.commit(); db.refresh(obj); return {"id":obj.id,"name":obj.name}
class FacultyInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    username: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    employee_code: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]
    full_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
    email: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)] | None = None


@app.post(cfg.api_v1_prefix + "/admin/faculty")
def faculty(data: FacultyInput, db: Session = Depends(get_db), actor: User = Depends(admin)):
    role = db.scalar(select(Role).where(Role.name == "faculty"))
    if not role:
        raise HTTPException(500, "Run seed_roles.py first")
    try:
        user = pending_account(db, data.username, data.email)
        db.add(UserRole(user_id=user.id, role_id=role.id))
        profile = Faculty(user_id=user.id, employee_code=data.employee_code, full_name=data.full_name)
        db.add(profile)
        db.flush()
        db.add(AuditLog(actor_user_id=actor.id, action="faculty.provision", entity_type="faculty",
                        entity_id=str(profile.id), details=f"employee_code={data.employee_code}"))
        receipt = {"user_id": user.id, "username": data.username, "pending_activation": True}
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Username, email or employee code already exists")
    return receipt


@app.get(cfg.api_v1_prefix + "/admin/faculty")
def find_faculty(response: Response, username: Annotated[str, Query(min_length=1, max_length=80)],
                 db: Session = Depends(get_db), actor: User = Depends(admin)):
    result = db.execute(select(User.id.label("user_id"), User.username, Faculty.full_name,
                               Faculty.employee_code, User.is_active, User.must_change_password)
                        .join(Faculty, Faculty.user_id == User.id)
                        .where(User.username == username)).mappings().one_or_none()
    if result is None:
        raise HTTPException(404, "Faculty account not found")
    response.headers["Cache-Control"] = "no-store"
    return dict(result)


@app.get(cfg.api_v1_prefix + "/admin/sections/{section_id}/subjects")
def section_subjects(section_id: int, response: Response, db: Session = Depends(get_db),
                     actor: User = Depends(admin)):
    section = db.get(Section, section_id)
    if section is None:
        raise HTTPException(404, "Section not found")
    response.headers["Cache-Control"] = "no-store"
    return db.execute(select(Subject.id, Subject.code, Subject.name).where(Subject.branch_id == section.branch_id)
                      .order_by(Subject.code)).mappings().all()


DirectoryReason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=240)]


class DirectoryNameEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_name: str = Field(min_length=1, max_length=160)
    full_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
    reason: DirectoryReason


def correct_directory_name(db, actor, model, entity_type, record_id, data):
    if data.full_name == data.expected_name:
        raise HTTPException(422, "Enter a different name")
    changed_id = db.scalar(update(model).where(
        model.id == record_id, model.full_name == data.expected_name
    ).values(full_name=data.full_name).returning(model.id))
    if changed_id is None:
        if db.get(model, record_id) is None:
            raise HTTPException(404, "Directory record not found")
        raise HTTPException(409, "The name changed. Reload the directory and review the current value.")
    db.add(AuditLog(actor_user_id=actor.id, action="directory.name.correct", entity_type=entity_type,
                    entity_id=str(record_id), details=json.dumps({
                        "previous_name": data.expected_name, "full_name": data.full_name, "reason": data.reason,
                    }, ensure_ascii=False)))
    db.commit()
    return {"id": changed_id, "full_name": data.full_name}


@app.post(cfg.api_v1_prefix + "/admin/directory/students/{record_id}/name")
def correct_student_name(record_id: int, data: DirectoryNameEdit, response: Response,
                         actor: User = Depends(admin), db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    return correct_directory_name(db, actor, Student, "student", record_id, data)


@app.post(cfg.api_v1_prefix + "/admin/directory/faculty/{record_id}/name")
def correct_faculty_name(record_id: int, data: DirectoryNameEdit, response: Response,
                         actor: User = Depends(admin), db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    return correct_directory_name(db, actor, Faculty, "faculty", record_id, data)


class EnrollmentEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    from_section_id: int = Field(gt=0)
    to_section_id: int | None = Field(default=None, gt=0)
    reason: DirectoryReason


@app.post(cfg.api_v1_prefix + "/admin/directory/students/{record_id}/enrollment")
def edit_directory_enrollment(record_id: int, data: EnrollmentEdit, response: Response,
                              actor: User = Depends(admin), db: Session = Depends(get_db)):
    # Lock the student to serialize roster work, including on SQLite.
    if db.get_bind().dialect.name == "sqlite":
        db.execute(update(Student).where(Student.id == record_id).values(full_name=Student.full_name))
    student = db.scalar(select(Student.id).where(Student.id == record_id).with_for_update())
    if student is None:
        raise HTTPException(404, "Student record not found")
    source = db.scalar(select(Enrollment).where(Enrollment.student_id == record_id,
                       Enrollment.section_id == data.from_section_id).with_for_update())
    if source is None or not source.is_active:
        raise HTTPException(409, "Enrollment has changed. Reload the directory before retrying.")
    from_section = db.get(Section, source.section_id)
    to_section = None
    destination = None
    if data.to_section_id is not None:
        if data.from_section_id == data.to_section_id:
            raise HTTPException(422, "Choose a different section")
        to_section = db.get(Section, data.to_section_id)
        if to_section is None:
            raise HTTPException(404, "Destination section not found")
        if from_section.semester_id != to_section.semester_id:
            raise HTTPException(422, "Choose a section in the same academic year and semester")
        destination = db.scalar(select(Enrollment).where(Enrollment.student_id == record_id,
                                Enrollment.section_id == to_section.id).with_for_update())
        if destination is not None and destination.is_active:
            raise HTTPException(409, "The student is already enrolled in the destination section")
    # Existing session rosters and attendance decisions are deliberately untouched.
    source.is_active = False
    if to_section is not None:
        if destination is None:
            db.add(Enrollment(student_id=record_id, section_id=to_section.id, is_active=True))
        else:
            destination.is_active = True
    def section_label(section):
        return f"{db.get(Branch, section.branch_id).code} · {section.name} (#{section.id})"
    details = {"from_section": section_label(from_section), "reason": data.reason}
    if to_section is not None:
        details["to_section"] = section_label(to_section)
    action = "directory.enrollment.transfer" if to_section is not None else "directory.enrollment.end"
    db.add(AuditLog(actor_user_id=actor.id, action=action, entity_type="student",
                   entity_id=str(record_id), details=json.dumps(details, ensure_ascii=False)))
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return {"student_id": record_id, "section_id": data.to_section_id}


@app.get(cfg.api_v1_prefix + "/admin/audit-history")
def admin_audit_history(response: Response, action: Annotated[str | None, Query(max_length=80)] = None,
                        before_id: Annotated[int | None, Query(gt=0)] = None,
                        actor: User = Depends(admin), db: Session = Depends(get_db)):
    if action is not None and action not in admin_audit.EVENTS:
        raise HTTPException(422, "Unknown event type")
    response.headers["Cache-Control"] = "no-store"
    return admin_audit.history(db, action=action, before_id=before_id)


@app.get(cfg.api_v1_prefix + "/admin/directory/students")
def admin_student_directory(
    response: Response, q: Annotated[str, Query(max_length=100)] = "",
    year: Annotated[str | None, Query(max_length=20)] = None,
    semester: Annotated[int | None, Query(ge=1)] = None,
    branch: Annotated[str | None, Query(max_length=20)] = None,
    section_id: Annotated[int | None, Query(ge=1)] = None,
    offset: Annotated[int, Query(ge=0)] = 0, limit: Annotated[int, Query(ge=1, le=50)] = 25,
    actor: User = Depends(admin), db: Session = Depends(get_db),
):
    response.headers["Cache-Control"] = "no-store"
    return admin_directory.student_rows(db, search=q.strip(), year=year, semester=semester,
                                        branch=branch, section_id=section_id, offset=offset, limit=limit)


@app.get(cfg.api_v1_prefix + "/admin/directory/faculty")
def admin_faculty_directory(
    response: Response, q: Annotated[str, Query(max_length=100)] = "",
    offset: Annotated[int, Query(ge=0)] = 0, limit: Annotated[int, Query(ge=1, le=50)] = 25,
    actor: User = Depends(admin), db: Session = Depends(get_db),
):
    response.headers["Cache-Control"] = "no-store"
    return admin_directory.faculty_rows(db, search=q.strip(), offset=offset, limit=limit)


@app.get(cfg.api_v1_prefix + "/admin/sections")
def roster_sections(response: Response, db: Session = Depends(get_db), actor: User = Depends(admin)):
    query = (select(Section.id, Section.name, Branch.code.label("branch"), Semester.number.label("semester"),
                    Semester.id.label("semester_id"), AcademicYear.label.label("academic_year"))
             .join(Branch, Branch.id == Section.branch_id)
             .join(Semester, Semester.id == Section.semester_id)
             .join(AcademicYear, AcademicYear.id == Semester.academic_year_id)
             .order_by(AcademicYear.label.desc(), Branch.code, Semester.number, Section.name))
    response.headers["Cache-Control"] = "no-store"
    return db.execute(query).mappings().all()


@app.post(cfg.api_v1_prefix+"/admin/roster-imports/preview")
async def roster_preview(section_id:int,file:UploadFile=File(...),db:Session=Depends(get_db),actor:User=Depends(admin)):
    consume(db, cfg.roster_preview_window_seconds, [("roster_preview", str(actor.id), cfg.roster_preview_limit)])
    if not db.get(Section,section_id): raise HTTPException(404,"Section not found")
    if not file.filename or not file.filename.lower().endswith((".xlsx",".xlsm")): raise HTTPException(415,"Upload an .xlsx or .xlsm workbook")
    content=await file.read(5_000_001)
    if len(content)>5_000_000: raise HTTPException(413,"Workbook exceeds 5 MB")
    try: parsed=parse_roster(content)
    except ValueError as exc: raise HTTPException(422,str(exc))
    existing={x[0] for x in db.query(Student.enrollment_number).all()}; checked=validate_roster(parsed,existing)
    batch=RosterImport(section_id=section_id,created_by=actor.id,status="preview"); db.add(batch); db.flush(); errors=[]
    for row in checked:
        db.add(RosterRow(import_id=batch.id,row_number=row["row_number"],enrollment_number=row["enrollment_number"],full_name=row["full_name"],email=row["email"],errors=row["errors"]))
        if row["errors"]: errors.append({"row":row["row_number"],"errors":row["errors"]})
    db.add(AuditLog(actor_user_id=actor.id,action="roster.preview",entity_type="roster_import",entity_id=str(batch.id),details=f"rows={len(checked)}"))
    db.commit(); valid=sum(not x["errors"] for x in checked)
    return {"import_id":batch.id,"total_rows":len(checked),"valid_rows":valid,"invalid_rows":len(checked)-valid,"errors":errors}
def preview_available(batch:RosterImport, actor:User) -> bool:
    created_at = batch.created_at
    if created_at.tzinfo is None:  # SQLite returns the stored UTC timestamp without its offset.
        created_at = created_at.replace(tzinfo=timezone.utc)
    age = datetime.now(timezone.utc) - created_at
    return batch.created_by == actor.id and age.total_seconds() < cfg.roster_preview_ttl_hours * 3600

@app.get(cfg.api_v1_prefix+"/admin/roster-imports/{import_id}")
def roster_detail(import_id:int,db:Session=Depends(get_db),actor:User=Depends(admin)):
    batch=db.get(RosterImport,import_id)
    if not batch or (batch.status=="preview" and not preview_available(batch,actor)):
        raise HTTPException(404,"Import not found")
    rows=db.query(RosterRow).filter_by(import_id=import_id).order_by(RosterRow.row_number).all()
    return {"import_id":batch.id,"status":batch.status,"rows":[{"row":r.row_number,"enrollment_number":r.enrollment_number,"full_name":r.full_name,"email":r.email,"errors":r.errors} for r in rows]}
@app.post(cfg.api_v1_prefix+"/admin/roster-imports/{import_id}/confirm")
def confirm_roster(import_id: int, activation_format: Literal["xlsx", "csv"] | None = None,
                   db: Session = Depends(get_db), actor: User = Depends(admin)):
    batch=db.query(RosterImport).filter_by(id=import_id).with_for_update().first()
    if not batch or batch.status!="preview" or not preview_available(batch,actor):
        raise HTTPException(404,"Pending preview import not found")
    rows=db.query(RosterRow).filter_by(import_id=import_id).order_by(RosterRow.row_number).with_for_update().all()
    if not rows or any(r.errors for r in rows): raise HTTPException(409,"Import is empty or contains validation errors")
    if any(db.query(Student).filter_by(enrollment_number=r.enrollment_number).first() for r in rows): raise HTTPException(409,"Enrollment conflict after preview; create a new preview")
    role=db.query(Role).filter_by(name="student").first()
    if not role: raise HTTPException(500,"Run seed_roles.py first")
    accounts = []
    activation_rows = []
    deadline = now() + timedelta(hours=cfg.activation_ttl_hours) if activation_format else None
    try:
        for row in rows:
            # A leading letter keeps the actual code unchanged when opening the CSV.
            code = "A" + secrets.token_urlsafe(32) if activation_format else None
            user = pending_account(db, row.enrollment_number, row.email,
                                   activation_code=code, expires_at=deadline)
            db.add(UserRole(user_id=user.id, role_id=role.id))
            student = Student(user_id=user.id, enrollment_number=row.enrollment_number, full_name=row.full_name)
            db.add(student)
            db.flush()
            db.add(Enrollment(student_id=student.id, section_id=batch.section_id))
            accounts.append({"user_id": user.id, "username": row.enrollment_number})
            if code:
                activation_rows.append((row.enrollment_number, row.full_name, code))
                db.add(AuditLog(actor_user_id=actor.id, action="activation.issue",
                                entity_type="user", entity_id=str(user.id)))
        batch.status = "confirmed"
        db.add(AuditLog(actor_user_id=actor.id, action="roster.confirm", entity_type="roster_import",
                        entity_id=str(import_id), details=f"created_students={len(accounts)}"))
        # Serialize before commit so a file-generation failure doesn't strand accounts.
        result = (activation_file(import_id, activation_format, activation_rows) if activation_format else
                  {"import_id": import_id, "created_students": len(accounts), "accounts": accounts})
        db.commit()
    except Exception:
        db.rollback()
        raise
    return result


class AssignmentInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    faculty_user_id: int
    section_id: int
    subject_id: int


class SessionStart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    assignment_id: int
    room_id: int
    topic: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


def faculty_profile(user: User = Depends(current_user), db: Session = Depends(get_db)):
    profile = db.query(Faculty).filter_by(user_id=user.id).first()
    if not profile or "faculty" not in roles(db, user.id):
        raise HTTPException(403, "Faculty role required")
    return profile


@app.post(cfg.api_v1_prefix + "/admin/teaching-assignments")
def assign_teaching(data: AssignmentInput, actor: User = Depends(admin), db: Session = Depends(get_db)):
    profile = db.query(Faculty).filter_by(user_id=data.faculty_user_id).first()
    return save_teaching_assignment(db, actor, profile, data.section_id, data.subject_id)


class DirectoryAssignmentInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    section_id: int = Field(gt=0)
    subject_id: int = Field(gt=0)
    reason: DirectoryReason


@app.post(cfg.api_v1_prefix + "/admin/directory/faculty/{record_id}/assignments")
def assign_from_directory(record_id: int, data: DirectoryAssignmentInput, response: Response,
                          actor: User = Depends(admin), db: Session = Depends(get_db)):
    profile = db.scalar(select(Faculty).join(User, User.id == Faculty.user_id).where(
        Faculty.id == record_id, User.is_active.is_(True),
    ))
    if profile is None or "faculty" not in roles(db, profile.user_id):
        raise HTTPException(404, "Active faculty record not found")
    response.headers["Cache-Control"] = "no-store"
    return save_teaching_assignment(db, actor, profile, data.section_id, data.subject_id, reason=data.reason)


def save_teaching_assignment(db, actor, profile, section_id, subject_id, *, reason=None):
    section = db.get(Section, section_id)
    subject = db.get(Subject, subject_id)
    if not profile or not section or not subject:
        raise HTTPException(404, "Faculty, section or subject not found")
    if section.branch_id != subject.branch_id:
        raise HTTPException(422, "Subject and section must belong to the same branch")
    assignment = TeachingAssignment(faculty_id=profile.id, section_id=section.id, subject_id=subject.id)
    db.add(assignment)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Teaching assignment conflicts with existing data")
    db.add(AuditLog(actor_user_id=actor.id, action="teaching_assignment.create", entity_type="teaching_assignment",
                    entity_id=str(assignment.id),
                    details=json.dumps({"reason": reason}) if reason is not None else None))
    db.commit()
    return {"id": assignment.id}


@app.get(cfg.api_v1_prefix + "/faculty/teaching-assignments")
def my_assignments(profile: Faculty = Depends(faculty_profile), db: Session = Depends(get_db)):
    assignments = db.query(TeachingAssignment).filter_by(faculty_id=profile.id).order_by(TeachingAssignment.id)
    return [{"id": row.id, "section_id": row.section_id, "subject_id": row.subject_id} for row in assignments]


@app.get(cfg.api_v1_prefix + "/faculty/workspace")
def faculty_workspace(response: Response, profile: Faculty = Depends(faculty_profile), db: Session = Depends(get_db)):
    assignments = (select(TeachingAssignment.id, Subject.code, Subject.name.label("subject"),
                          Section.name.label("section"), Section.id.label("section_id"), Branch.code.label("branch"),
                          Semester.number.label("semester"), Semester.id.label("semester_id"), AcademicYear.label.label("academic_year"))
                   .join(Subject, Subject.id == TeachingAssignment.subject_id)
                   .join(Section, Section.id == TeachingAssignment.section_id)
                   .join(Branch, Branch.id == Section.branch_id)
                   .join(Semester, Semester.id == Section.semester_id)
                   .join(AcademicYear, AcademicYear.id == Semester.academic_year_id)
                   .where(TeachingAssignment.faculty_id == profile.id).order_by(Subject.code, Section.name))
    rooms = select(Room.id, Room.name, Room.building).order_by(Room.name)
    sessions = (select(AttendanceSession.id, AttendanceSession.topic, AttendanceSession.assignment_id,
                       AttendanceSession.room_id).join(TeachingAssignment)
                .where(TeachingAssignment.faculty_id == profile.id))
    open_sessions = sessions.where(AttendanceSession.closed_at.is_(None)).order_by(AttendanceSession.id.desc())
    recent = (sessions.add_columns(AttendanceSession.closed_at).where(AttendanceSession.closed_at.is_not(None))
              .order_by(AttendanceSession.closed_at.desc(), AttendanceSession.id.desc()).limit(20))
    response.headers["Cache-Control"] = "no-store"
    return {key: db.execute(query).mappings().all() for key, query in
            (("assignments", assignments), ("rooms", rooms), ("sessions", open_sessions), ("recent_closed", recent))}


@app.get(cfg.api_v1_prefix + "/faculty/review-notifications")
def review_notifications(response: Response, profile: Faculty = Depends(faculty_profile),
                         db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    session, participant = AttendanceSession, SessionParticipant
    attempt, outcome = AttendanceAttempt, AttendanceOutcome

    def matches(model):
        return (model.session_id == participant.session_id) & (model.student_id == participant.student_id)

    # While open, a recorded attempt without a decision is pending; the same
    # participant is counted once whether a check succeeded, failed, or retried.
    pending = or_(
        outcome.status == "PENDING_REVIEW",
        and_(session.closed_at.is_(None), attempt.student_id.is_not(None), outcome.status.is_(None)),
    )
    rows = db.execute(
        select(session.id, session.topic, session.assignment_id, session.room_id, session.closed_at,
               func.count(participant.student_id).label("pending"))
        .select_from(session)
        .join(TeachingAssignment, TeachingAssignment.id == session.assignment_id)
        .join(participant, participant.session_id == session.id)
        .outerjoin(attempt, matches(attempt))
        .outerjoin(outcome, matches(outcome))
        .where(TeachingAssignment.faculty_id == profile.id, pending)
        .group_by(session.id, session.topic, session.assignment_id, session.room_id, session.closed_at)
        .order_by(session.closed_at.is_not(None), session.id.desc())
        .limit(20)
    ).mappings()
    return [dict(row) for row in rows]


@app.post(cfg.api_v1_prefix + "/faculty/sessions")
def start_session(data: SessionStart, profile: Faculty = Depends(faculty_profile), db: Session = Depends(get_db)):
    assignment = db.query(TeachingAssignment).filter_by(id=data.assignment_id, faculty_id=profile.id).first()
    if not assignment:
        raise HTTPException(404, "Teaching assignment not found")
    if not db.get(Room, data.room_id):
        raise HTTPException(404, "Room not found")
    session = AttendanceSession(assignment_id=assignment.id, room_id=data.room_id, topic=data.topic)
    db.add(session)
    db.flush()
    eligible = (select(literal(session.id), Enrollment.student_id)
                .join(Student, Student.id == Enrollment.student_id).join(User, User.id == Student.user_id)
                .where(Enrollment.section_id == assignment.section_id, Enrollment.is_active, User.is_active))
    db.execute(insert(SessionParticipant).from_select(["session_id", "student_id"], eligible))
    db.add(AuditLog(actor_user_id=profile.user_id, action="session.start", entity_type="attendance_session",
                    entity_id=str(session.id)))
    db.commit()
    return {"id": session.id, "started_at": session.started_at}


def owned_session(session_id: int, profile: Faculty = Depends(faculty_profile), db: Session = Depends(get_db)):
    session = (db.query(AttendanceSession).join(TeachingAssignment)
               .filter(AttendanceSession.id == session_id, TeachingAssignment.faculty_id == profile.id).first())
    if not session:
        raise HTTPException(404, "Session not found")
    return session


@app.get(cfg.api_v1_prefix + "/faculty/sessions/{session_id}")
def inspect_session(session: AttendanceSession = Depends(owned_session), db: Session = Depends(get_db)):
    assignment = db.get(TeachingAssignment, session.assignment_id)
    section = db.get(Section, assignment.section_id)
    students = db.scalars(select(SessionParticipant.student_id).where(
        SessionParticipant.session_id == session.id).order_by(SessionParticipant.student_id)).all()
    return {"id": session.id, "assignment_id": assignment.id, "section_id": section.id,
            "branch_id": section.branch_id, "semester_id": section.semester_id, "subject_id": assignment.subject_id,
            "room_id": session.room_id, "topic": session.topic, "started_at": session.started_at,
            "closed_at": session.closed_at, "student_ids": students}


@app.get(cfg.api_v1_prefix + "/faculty/sessions/{session_id}/check-in-progress")
def check_in_progress(response: Response, session: AttendanceSession = Depends(owned_session),
                      db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    participants = SessionParticipant
    attempts = AttendanceAttempt
    outcomes = AttendanceOutcome
    eligible, attempted, present = db.execute(
        select(func.count(participants.student_id), func.count(attempts.student_id),
               func.count(case((outcomes.status == "PRESENT", outcomes.student_id))))
        .select_from(participants)
        .outerjoin(attempts, (attempts.session_id == participants.session_id)
                   & (attempts.student_id == participants.student_id))
        .outerjoin(outcomes, (outcomes.session_id == participants.session_id)
                   & (outcomes.student_id == participants.student_id))
        .where(participants.session_id == session.id)
    ).one()
    return {"eligible": eligible, "attempted": attempted, "present": present}


def lock_session(db: Session, session_id: int):
    # Serialize the open-state decision and timestamp with faculty closure.
    if db.get_bind().dialect.name == "sqlite":
        db.execute(update(AttendanceSession).where(AttendanceSession.id == session_id)
                   .values(closed_at=AttendanceSession.closed_at))
    return db.get(AttendanceSession, session_id, with_for_update=True, populate_existing=True)


@app.get(cfg.api_v1_prefix + "/faculty/sessions/{session_id}/qr")
def session_qr(response: Response, session: AttendanceSession = Depends(owned_session),
               db: Session = Depends(get_db)):
    session = lock_session(db, session.id)
    if session.closed_at is not None:
        raise HTTPException(409, "Session is closed")
    issued_at = now()
    payload, expires_at = display_payload(session.id, issued_at)
    response.headers["Cache-Control"] = "no-store"
    return {"qr_payload": payload, "issued_at": issued_at, "expires_at": expires_at,
            "scan_payload": f"approve:check-in:v1:{session.id}:{payload}"}


@app.post(cfg.api_v1_prefix + "/admin/rooms/{room_id}/anchors")
def register_anchor(room_id: int, response: Response, actor: User = Depends(admin), db: Session = Depends(get_db)):
    if not db.get(Room, room_id):
        raise HTTPException(404, "Room not found")
    credential = secrets.token_urlsafe(32)
    anchor = RoomAnchor(room_id=room_id, credential_digest=hash_token(credential))
    db.add(anchor)
    db.flush()
    db.add(AuditLog(actor_user_id=actor.id, action="anchor.register", entity_type="room_anchor",
                    entity_id=str(anchor.id)))
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return {"id": anchor.id, "room_id": room_id, "credential": credential}


@app.get(cfg.api_v1_prefix + "/admin/anchors/{anchor_id}")
def anchor_status(anchor_id: int, actor: User = Depends(admin), db: Session = Depends(get_db)):
    anchor = db.get(RoomAnchor, anchor_id)
    if not anchor:
        raise HTTPException(404, "Anchor not found")
    return {"id": anchor.id, "room_id": anchor.room_id, "revoked_at": anchor.revoked_at,
            "last_issued_at": anchor.last_issued_at}


@app.post(cfg.api_v1_prefix + "/admin/anchors/{anchor_id}/revoke")
def revoke_anchor(anchor_id: int, actor: User = Depends(admin), db: Session = Depends(get_db)):
    changed = db.execute(update(RoomAnchor).where(RoomAnchor.id == anchor_id, RoomAnchor.revoked_at.is_(None))
                         .values(revoked_at=now(), payload_digest=None))
    if changed.rowcount:
        db.add(AuditLog(actor_user_id=actor.id, action="anchor.revoke", entity_type="room_anchor",
                        entity_id=str(anchor_id)))
    elif not db.get(RoomAnchor, anchor_id):
        raise HTTPException(404, "Anchor not found")
    db.commit()
    return {"id": anchor_id, "revoked": True}


def authenticated_room_anchor(db: Session, auth: HTTPAuthorizationCredentials | None) -> RoomAnchor:
    if auth:
        anchor = db.scalar(select(RoomAnchor).where(
            RoomAnchor.credential_digest == hash_token(auth.credentials), RoomAnchor.revoked_at.is_(None)))
        if anchor is not None:
            return anchor
    raise HTTPException(401, "Invalid anchor credential")


@app.get(cfg.api_v1_prefix + "/anchor/sessions")
def anchor_sessions(response: Response, auth: HTTPAuthorizationCredentials | None = Depends(bearer),
                    db: Session = Depends(get_db)):
    anchor = authenticated_room_anchor(db, auth)
    sessions = db.execute(select(AttendanceSession.id, AttendanceSession.topic, AttendanceSession.started_at)
                          .where(AttendanceSession.room_id == anchor.room_id, AttendanceSession.closed_at.is_(None))
                          .order_by(AttendanceSession.started_at.desc(), AttendanceSession.id.desc()))
    response.headers["Cache-Control"] = "no-store"
    return {"sessions": [{"id": sid, "topic": topic, "started_at": review_time(started_at).astimezone(timezone.utc)}
                         for sid, topic, started_at in sessions]}


@app.post(cfg.api_v1_prefix + "/anchor/sessions/{session_id}/advertisement")
def issue_advertisement(session_id: int, response: Response, auth: HTTPAuthorizationCredentials | None = Depends(bearer),
                       db: Session = Depends(get_db)):
    anchor = authenticated_room_anchor(db, auth)
    session = lock_session(db, session_id)
    if not session or session.room_id != anchor.room_id:
        raise HTTPException(404, "Session not found")
    if session.closed_at is not None:
        raise HTTPException(409, "Session is closed")
    # Both issuance and verification acquire the session lock before the anchor lock.
    anchor = db.get(RoomAnchor, anchor.id, with_for_update=True, populate_existing=True)
    if anchor.revoked_at is not None:
        raise HTTPException(401, "Invalid anchor credential")
    at = now()
    payload, expires = advertisement(auth.credentials, session_id, at)
    anchor.session_id, anchor.payload_digest = session_id, hash_token(payload)
    anchor.last_issued_at, anchor.expires_at = at, expires
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return {"ble_payload": payload, "expires_at": expires}


class DeviceRegistration(BaseModel):
    model_config = ConfigDict(extra="forbid")
    public_key_hex: str = Field(pattern=r"^04[0-9a-f]{128}$", max_length=130)


def validate_device_key(key: str):
    try:
        public_key(key)
    except ValueError:
        raise HTTPException(422, "Invalid P-256 public key") from None


def save_device(db: Session, student_id: int, key: str, actor_id: int):
    device = StudentDevice(student_id=student_id, public_key=key)
    db.add(device)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Device registration conflicts with an existing registration") from None
    db.add(AuditLog(actor_user_id=actor_id, action="device.register", entity_type="student_device", entity_id=str(device.id)))
    return {"id": device.id, "student_id": student_id}


@app.post(cfg.api_v1_prefix + "/admin/students/{student_id}/devices")
def register_device(student_id: int, data: DeviceRegistration, actor: User = Depends(admin), db: Session = Depends(get_db)):
    consume(db, 60, [("device_register", str(actor.id), 30)])
    if not db.get(Student, student_id, with_for_update=True):
        raise HTTPException(404, "Student not found")
    validate_device_key(data.public_key_hex)
    result = save_device(db, student_id, data.public_key_hex, actor.id)
    db.query(StudentDeviceRequest).filter_by(student_id=student_id).delete()
    db.commit()
    return result


@app.post(cfg.api_v1_prefix + "/student/device-enrollment")
def request_device(data: DeviceRegistration, response: Response, user: User = Depends(current_user),
                   db: Session = Depends(get_db)):
    if "student" not in roles(db, user.id):
        raise HTTPException(403, "Student role required")
    consume(db, 60, [("device_enrollment", str(user.id), 12)])
    validate_device_key(data.public_key_hex)
    student_id = db.scalar(select(Student.id).where(Student.user_id == user.id).with_for_update())
    if student_id is None:
        raise HTTPException(404, "Student not found")
    response.headers["Cache-Control"] = "no-store"
    fingerprint = hash_token(data.public_key_hex)
    device = active_device(db, student_id)
    if device:
        if device.public_key != data.public_key_hex:
            raise HTTPException(409, "Another device is already bound")
        return {"status": "BOUND", "fingerprint": fingerprint}
    pending = db.scalar(select(StudentDeviceRequest).where(StudentDeviceRequest.student_id == student_id))
    if pending and pending.public_key != data.public_key_hex:
        raise HTTPException(409, "A different device request is already pending")
    if not pending:
        pending = StudentDeviceRequest(student_id=student_id, public_key=data.public_key_hex)
        db.add(pending)
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            raise HTTPException(409, "Another device request is already pending") from None
        db.add(AuditLog(actor_user_id=user.id, action="device.request", entity_type="student_device_request",
                        entity_id=str(pending.id)))
    db.commit()
    return {"status": "PENDING", "fingerprint": fingerprint}


@app.get(cfg.api_v1_prefix + "/admin/device-enrollments")
def device_enrollments(response: Response, actor: User = Depends(admin), db: Session = Depends(get_db)):
    found = db.execute(select(StudentDeviceRequest, Student.enrollment_number, Student.full_name)
                       .join(Student, Student.id == StudentDeviceRequest.student_id)
                       .order_by(StudentDeviceRequest.id).limit(100)).all()
    response.headers["Cache-Control"] = "no-store"
    return [{"id": req.id, "enrollment_number": enrollment, "full_name": name,
             "fingerprint": hash_token(req.public_key), "created_at": req.created_at}
            for req, enrollment, name in found]


AuditReason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


@app.get(cfg.api_v1_prefix + "/admin/student-device-binding")
def student_device_binding(response: Response, enrollment_number: Annotated[str, Query(min_length=1, max_length=40)],
                           actor: User = Depends(admin), db: Session = Depends(get_db)):
    consume(db, 60, [("device_binding_lookup", str(actor.id), 30)])
    student = db.scalar(select(Student).where(Student.enrollment_number == enrollment_number))
    if student is None:
        raise HTTPException(404, "Student not found")
    device = db.scalar(select(StudentDevice).where(StudentDevice.student_id == student.id,
                                                  StudentDevice.revoked_at.is_(None)))
    response.headers["Cache-Control"] = "no-store"
    return {"student_id": student.id, "enrollment_number": student.enrollment_number, "full_name": student.full_name,
            "device_id": device.id if device else None,
            "fingerprint": hash_token(device.public_key) if device else None}


class DeviceReplacementRevocation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    device_id: int = Field(gt=0)
    reason: AuditReason


@app.post(cfg.api_v1_prefix + "/admin/students/{student_id}/devices/revoke-for-replacement")
def revoke_for_replacement(student_id: int, data: DeviceReplacementRevocation, response: Response,
                           actor: User = Depends(admin), db: Session = Depends(get_db)):
    consume(db, 60, [("device_revoke", str(actor.id), 30)])
    if db.get(Student, student_id, with_for_update=True) is None:
        raise HTTPException(404, "Student not found")
    # Revoke exactly the binding the administrator reviewed; never revoke a newly bound replacement.
    changed = db.execute(update(StudentDevice).where(
        StudentDevice.id == data.device_id, StudentDevice.student_id == student_id,
        StudentDevice.revoked_at.is_(None)).values(
        revoked_at=now(), challenge_digest=None, expires_at=None, challenge_session_id=None))
    if not changed.rowcount:
        raise HTTPException(409, "Active binding changed. Look up the student again")
    db.add(AuditLog(actor_user_id=actor.id, action="device.revoke", entity_type="student_device",
                    entity_id=str(data.device_id), details=json.dumps({"student_id": student_id, "reason": data.reason})))
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return {"id": data.device_id, "revoked": True}


class DeviceEnrollmentDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    fingerprint: str = Field(pattern=r"^[0-9a-f]{64}$")
    decision: Literal["approve", "reject"]
    reason: AuditReason | None = None


@app.post(cfg.api_v1_prefix + "/admin/device-enrollments/{request_id}/decision")
def decide_device_enrollment(request_id: int, data: DeviceEnrollmentDecision, actor: User = Depends(admin),
                             db: Session = Depends(get_db)):
    consume(db, 60, [("device_register", str(actor.id), 30)])
    student_id = db.scalar(select(StudentDeviceRequest.student_id).where(StudentDeviceRequest.id == request_id))
    if student_id is None:
        raise HTTPException(404, "Device request not found")
    student = db.get(Student, student_id, with_for_update=True)
    pending = db.get(StudentDeviceRequest, request_id, populate_existing=True)
    if not pending or pending.student_id != student_id or hash_token(pending.public_key) != data.fingerprint:
        raise HTTPException(409, "Device request changed. Refresh and review it again")
    result = {}
    if data.decision == "approve":
        user = db.get(User, student.user_id)
        state = db.get(CredentialState, student.user_id)
        if not user or not user.is_active or user.must_change_password or (state and state.pending):
            raise HTTPException(409, "The student account is not active")
        if active_device(db, student_id):
            raise HTTPException(409, "A device is already bound. Revoke it separately before approving a replacement")
        result = save_device(db, student_id, pending.public_key, actor.id)
    db.add(AuditLog(actor_user_id=actor.id, action="device.approve" if data.decision == "approve" else "device.reject",
                    entity_type="student_device_request", entity_id=str(request_id),
                    details=json.dumps({"student_id": student_id, "reason": data.reason}) if data.reason else None))
    db.delete(pending)
    db.commit()
    return {**result, "status": "BOUND" if data.decision == "approve" else "REJECTED"}


@app.post(cfg.api_v1_prefix + "/admin/devices/{device_id}/revoke")
def revoke_device(device_id: int, actor: User = Depends(admin), db: Session = Depends(get_db)):
    consume(db, 60, [("device_revoke", str(actor.id), 30)])
    changed = db.execute(update(StudentDevice).where(StudentDevice.id == device_id, StudentDevice.revoked_at.is_(None))
                         .values(revoked_at=now(), challenge_digest=None, expires_at=None, challenge_session_id=None))
    if changed.rowcount:
        db.add(AuditLog(actor_user_id=actor.id, action="device.revoke", entity_type="student_device", entity_id=str(device_id)))
    elif not db.get(StudentDevice, device_id):
        raise HTTPException(404, "Device not found")
    db.commit()
    return {"id": device_id, "revoked": True}


def eligible_student(session_id, user, db):
    if "student" not in roles(db, user.id):
        raise HTTPException(403, "Student role required")
    student_id = db.scalar(select(Student.id).join(SessionParticipant)
                           .where(Student.user_id == user.id, SessionParticipant.session_id == session_id))
    if student_id is None:
        raise HTTPException(404, "Session not found")
    return student_id


@app.get(cfg.api_v1_prefix + "/student/sessions/{session_id}/check-in-status")
def check_in_status(session_id: int, response: Response, user: User = Depends(current_user),
                    db: Session = Depends(get_db)):
    student_id = eligible_student(session_id, user, db)
    response.headers["Cache-Control"] = "no-store"
    attempt, outcome = AttendanceAttempt, AttendanceOutcome
    closed_at, attempted_at, verified_at, status = db.execute(
        select(AttendanceSession.closed_at, attempt.attempted_at, attempt.qr_verified_at, outcome.status)
        .select_from(AttendanceSession)
        .outerjoin(attempt, (attempt.session_id == AttendanceSession.id) & (attempt.student_id == student_id))
        .outerjoin(outcome, (outcome.session_id == AttendanceSession.id) & (outcome.student_id == student_id))
        .where(AttendanceSession.id == session_id)
    ).one()
    return {"session_id": session_id, "closed": closed_at is not None,
            "status": status or ("PENDING_REVIEW" if attempted_at is not None else "NO_ATTEMPT"),
            "attempted_at": review_time(attempted_at), "qr_verified": verified_at is not None}


def active_device(db, student_id):
    return db.scalar(select(StudentDevice).where(StudentDevice.student_id == student_id,
                     StudentDevice.revoked_at.is_(None)).with_for_update())


@app.post(cfg.api_v1_prefix + "/student/sessions/{session_id}/device-challenge")
def device_challenge(session_id: int, response: Response, user: User = Depends(current_user), db: Session = Depends(get_db)):
    student_id = eligible_student(session_id, user, db)
    consume(db, 60, [("device_challenge", str(user.id), 30)])
    if lock_session(db, session_id).closed_at is not None:
        raise HTTPException(409, "Session is closed")
    device = active_device(db, student_id)
    if device is None:
        raise HTTPException(409, "No active device registration")
    challenge = f"approve:check-in:v1:{session_id}:{device.id}:{secrets.token_hex(32)}"
    expires = now() + timedelta(seconds=60)
    device.challenge_session_id, device.challenge_digest, device.expires_at = session_id, hash_token(challenge), expires
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return {"challenge": challenge, "expires_at": expires}


class DeviceProof(BaseModel):
    model_config = ConfigDict(extra="forbid")
    challenge: str = Field(pattern=r"^approve:check-in:v1:[0-9]+:[0-9]+:[0-9a-f]{64}$", max_length=150)
    signature_hex: str = Field(pattern=r"^[0-9a-f]+$", min_length=16, max_length=144)


class CheckInInput(BaseModel):
    device_proof: DeviceProof | None = None
    ble_payload: str | None = Field(default=None, pattern=r"^[0-9a-f]{32}$", max_length=32)
    qr_payload: str | None = Field(default=None, pattern=r"^qr1\.[0-9a-f]{64}$", max_length=68)
    model_config = ConfigDict(extra="forbid")


class UnreadableCheckInProof(BaseModel):
    # Recognized evidence fields that failed strict parsing still identify an attempt.
    model_config = ConfigDict(extra="forbid")
    device_proof: object = None
    ble_payload: object = None
    qr_payload: object = None


@app.post(cfg.api_v1_prefix + "/student/sessions/{session_id}/check-in")
def check_in(session_id: int, request: Request, data: CheckInInput | UnreadableCheckInProof | None = None,
             user: User = Depends(current_user), db: Session = Depends(get_db)):
    student_id = eligible_student(session_id, user, db)
    if request.query_params:
        raise HTTPException(422, "Check-in takes no query parameters")
    device_proof = data.device_proof if data else None
    proof = data.qr_payload if data else None
    ble = data.ble_payload if data else None
    quotas = []
    if proof is not None:
        quotas.append(("qr_submit", str(user.id), 30))
    if ble is not None:
        quotas.append(("ble_submit", str(user.id), 30))
    if device_proof is not None:
        quotas.append(("device_submit", str(user.id), 30))
    quota_error = None
    if quotas:
        try:
            consume(db, 60, quotas)
        except HTTPException as exc:
            if exc.status_code != 429:
                raise
            quota_error = exc
    session = lock_session(db, session_id)
    if session.closed_at is not None:
        raise HTTPException(409, "Session is closed")
    checked_at = now()
    attempt = db.get(AttendanceAttempt, (session_id, student_id))
    if attempt is None:
        attempt = AttendanceAttempt(session_id=session_id, student_id=student_id, attempted_at=checked_at)
        db.add(attempt)
        db.flush()
    if quota_error:
        db.commit()
        raise quota_error
    outcome = db.get(AttendanceOutcome, (session_id, student_id))

    def reject_proof(detail: str):
        # Preserve the attempt, without modifying any previously accepted evidence.
        present = outcome is not None and outcome.status == "PRESENT"
        db.commit()
        raise HTTPException(422, detail + ("; attendance already present" if present else "; attempt pending review"))

    if isinstance(data, UnreadableCheckInProof):
        reject_proof("Invalid check-in request")
    if ble is not None:
        anchor = db.scalar(select(RoomAnchor).where(
            RoomAnchor.payload_digest == hash_token(ble), RoomAnchor.session_id == session_id,
            RoomAnchor.room_id == session.room_id, RoomAnchor.revoked_at.is_(None)).with_for_update())
    device = active_device(db, student_id) if device_proof else None
    checked_at = now()
    if ble is not None:
        if anchor is None:
            reject_proof("Invalid or expired room advertisement")
        # Compare in UTC; SQLite returns offset-naive values stored as UTC.
        issued, expires = anchor.last_issued_at, anchor.expires_at
        if issued.tzinfo is None:
            issued, expires = issued.replace(tzinfo=timezone.utc), expires.replace(tzinfo=timezone.utc)
        if not issued <= checked_at < expires:
            reject_proof("Invalid or expired room advertisement")
    if proof is not None:
        expected, _ = display_payload(session.id, checked_at)
        if not secrets.compare_digest(expected, proof):
            reject_proof("Invalid or expired session QR")
    device_evidence = db.get(DeviceEvidence, (session_id, student_id))
    evidence = db.get(BleEvidence, (session_id, student_id))
    previously_complete = attempt.qr_verified_at is not None and evidence is not None and device_evidence is not None
    if device_proof:
        expires = device.expires_at if device else None
        if expires and expires.tzinfo is None:
            expires = expires.replace(tzinfo=timezone.utc)
        if not (device and device.challenge_session_id == session_id and expires
                and expires - timedelta(seconds=60) <= checked_at < expires
                and device.challenge_digest == hash_token(device_proof.challenge)
                and valid_signature(device.public_key, device_proof.challenge, device_proof.signature_hex)):
            reject_proof("Device proof unavailable or invalid")
        device.challenge_digest = device.challenge_session_id = device.expires_at = None
        if device_evidence is None:
            device_evidence = DeviceEvidence(session_id=session_id, student_id=student_id,
                                             device_id=device.id, verified_at=checked_at)
            db.add(device_evidence)
    if proof is not None and attempt.qr_verified_at is None:
        attempt.qr_verified_at = checked_at
    if ble is not None and evidence is None:
        evidence = BleEvidence(session_id=session_id, student_id=student_id, anchor_id=anchor.id, verified_at=checked_at)
        db.add(evidence)
    # Only the request that supplies the missing evidence can make this decision.
    # Reads and retries of complete legacy attempts must never reclassify them.
    if (not previously_complete and attempt.qr_verified_at is not None and evidence is not None
            and device_evidence is not None and (outcome is None or outcome.status == "PENDING_REVIEW")):
        if outcome is None:
            outcome = AttendanceOutcome(session_id=session_id, student_id=student_id, version=0)
            db.add(outcome)
        outcome.status = "PRESENT"
        db.add(AuditLog(action="attendance.auto_present", entity_type="attendance_outcome",
                        entity_id=f"{session_id}:{student_id}", created_at=checked_at))
    attempted_at = attempt.attempted_at
    if attempted_at.tzinfo is None:  # SQLite stores UTC without the offset.
        attempted_at = attempted_at.replace(tzinfo=timezone.utc)
    result = {"session_id": session_id, "student_id": student_id,
              "status": attempt.status, "attempted_at": attempted_at}
    if outcome is not None and outcome.status == "PRESENT":
        result["attendance_status"] = outcome.status
    if device_evidence:
        verified = device_evidence.verified_at
        result["device_verified_at"] = verified if verified.tzinfo else verified.replace(tzinfo=timezone.utc)
    if evidence:
        verified = evidence.verified_at
        result["ble_verified_at"] = verified if verified.tzinfo else verified.replace(tzinfo=timezone.utc)
    if attempt.qr_verified_at is not None:
        verified = attempt.qr_verified_at
        result["qr_verified_at"] = verified if verified.tzinfo else verified.replace(tzinfo=timezone.utc)
    db.commit()
    return result


@app.post(cfg.api_v1_prefix + "/faculty/sessions/{session_id}/close")
def close_session(session: AttendanceSession = Depends(owned_session), profile: Faculty = Depends(faculty_profile),
                  db: Session = Depends(get_db)):
    session = lock_session(db, session.id)
    if session.closed_at is None:
        session.closed_at = now()
        participant = SessionParticipant
        attempted = select(AttendanceAttempt.student_id).where(
            AttendanceAttempt.session_id == participant.session_id,
            AttendanceAttempt.student_id == participant.student_id).exists()
        classified = select(AttendanceOutcome.student_id).where(
            AttendanceOutcome.session_id == participant.session_id,
            AttendanceOutcome.student_id == participant.student_id).exists()
        rows = select(participant.session_id, participant.student_id,
                      case((attempted, "PENDING_REVIEW"), else_="ABSENT"), literal(0)).where(
                          participant.session_id == session.id, ~classified)
        db.execute(insert(AttendanceOutcome).from_select(["session_id", "student_id", "status", "version"], rows))
        db.add(AuditLog(actor_user_id=profile.user_id, action="session.close", entity_type="attendance_session",
                        entity_id=str(session.id)))
    db.commit()
    db.refresh(session)
    return {"id": session.id, "closed_at": session.closed_at}


class ReviewDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["PRESENT", "ABSENT"]
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
    expected_version: int = Field(ge=0)


@app.get(cfg.api_v1_prefix + "/admin/attendance-correction-audit")
def attendance_correction_audit(response: Response, before_id: Annotated[int | None, Query(gt=0)] = None,
                                actor: User = Depends(admin), db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    query = select(AuditLog).where(AuditLog.action == "attendance.review",
                                  AuditLog.entity_type == "attendance_outcome")
    if before_id is not None:
        query = query.where(AuditLog.id < before_id)
    rows = db.scalars(query.order_by(AuditLog.id.desc()).limit(51)).all()
    items = []
    for row in rows[:50]:
        try:
            details = json.loads(row.details or "{}")
        except (ValueError, TypeError):
            details = {}
        if not isinstance(details, dict):
            details = {}
        items.append({"id": row.id, "actor_user_id": row.actor_user_id, "created_at": review_time(row.created_at),
                      "session_id": details.get("session_id"), "student_id": details.get("student_id"),
                      "previous": details.get("previous"), "status": details.get("status"),
                      "reason": details.get("reason")})
    return {"items": items, "before_id": rows[49].id if len(rows) > 50 else None}


def review_time(value: datetime | None):
    # SQLite returns offset-naive values stored as UTC.
    return value.replace(tzinfo=timezone.utc) if value is not None and value.tzinfo is None else value


def decision_record(outcome: AttendanceOutcome):
    return {"student_id": outcome.student_id, "status": outcome.status, "version": outcome.version,
            "reviewer_user_id": outcome.reviewer_user_id, "reason": outcome.reason, "reviewed_at": review_time(outcome.reviewed_at)}


@app.get(cfg.api_v1_prefix + "/faculty/sessions/{session_id}/review")
def review_roster(response: Response, session: AttendanceSession = Depends(owned_session), db: Session = Depends(get_db)):
    if session.closed_at is None:
        raise HTTPException(409, "Close the session before review")
    response.headers["Cache-Control"] = "no-store"
    # Composite joins keep every piece of evidence scoped to this session and participant.
    def matches(model):
        return (model.session_id == AttendanceOutcome.session_id) & (model.student_id == AttendanceOutcome.student_id)

    rows = db.execute(select(AttendanceOutcome, Student.enrollment_number, Student.full_name,
                             AttendanceAttempt.attempted_at, AttendanceAttempt.qr_verified_at,
                             BleEvidence.verified_at, DeviceEvidence.verified_at)
                      .join(Student, Student.id == AttendanceOutcome.student_id)
                      .outerjoin(AttendanceAttempt, matches(AttendanceAttempt))
                      .outerjoin(BleEvidence, matches(BleEvidence)).outerjoin(DeviceEvidence, matches(DeviceEvidence))
                      .where(AttendanceOutcome.session_id == session.id).order_by(AttendanceOutcome.student_id))
    return [{**decision_record(outcome), "enrollment_number": number, "full_name": name,
             "attempted_at": review_time(attempted), "qr_verified_at": review_time(qr),
             "ble_verified_at": review_time(ble), "device_verified_at": review_time(device)}
            for outcome, number, name, attempted, qr, ble, device in rows]


@app.post(cfg.api_v1_prefix + "/faculty/sessions/{session_id}/review/{student_id}")
def review_attendance(student_id: int, data: ReviewDecision, session: AttendanceSession = Depends(owned_session),
                      profile: Faculty = Depends(faculty_profile), db: Session = Depends(get_db)):
    session = lock_session(db, session.id)
    if session.closed_at is None:
        raise HTTPException(409, "Close the session before review")
    outcome = db.get(AttendanceOutcome, (session.id, student_id))
    if outcome is None:
        raise HTTPException(404, "Participant not found")
    if outcome.version != data.expected_version:
        if (outcome.version == data.expected_version + 1 and outcome.status == data.status
                and outcome.reason == data.reason and outcome.reviewer_user_id == profile.user_id):
            return decision_record(outcome)
        raise HTTPException(409, "Decision changed; reload the review roster")
    if outcome.status == data.status:
        raise HTTPException(409, "Attendance already has that status")
    previous = outcome.status
    outcome.status, outcome.reason = data.status, data.reason
    outcome.reviewer_user_id, outcome.reviewed_at = profile.user_id, now()
    outcome.version += 1
    db.add(AuditLog(actor_user_id=profile.user_id, action="attendance.review", entity_type="attendance_outcome",
                    entity_id=f"{session.id}:{student_id}", created_at=outcome.reviewed_at,
                    details=json.dumps({"session_id": session.id, "student_id": student_id, "previous": previous,
                                        "status": outcome.status, "reason": outcome.reason, "version": outcome.version})))
    receipt = decision_record(outcome)
    db.commit()
    return receipt


@app.get(cfg.api_v1_prefix + "/student/attendance-report")
def my_attendance_report(response: Response, from_date: date | None = None, to_date: date | None = None,
                         user: User = Depends(current_user), db: Session = Depends(get_db)):
    student_id = db.scalar(select(Student.id).where(Student.user_id == user.id))
    if student_id is None or "student" not in roles(db, user.id):
        raise HTTPException(403, "Student role required")
    if from_date and to_date and from_date > to_date:
        raise HTTPException(422, "Start date must precede or match the end date")
    response.headers["Cache-Control"] = "no-store"
    return reports.student_semesters(db, student_id, from_date=from_date, to_date=to_date)


def owned_assignment(assignment_id: int, profile: Faculty = Depends(faculty_profile), db: Session = Depends(get_db)):
    assignment = db.scalar(select(TeachingAssignment).where(TeachingAssignment.id == assignment_id,
                                                            TeachingAssignment.faculty_id == profile.id))
    if assignment is None:
        raise HTTPException(404, "Class not found")
    return assignment


@app.get(cfg.api_v1_prefix + "/faculty/assignments/{assignment_id}/attendance-summary")
def class_summary(response: Response, assignment: TeachingAssignment = Depends(owned_assignment),
                  db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    return reports.class_thresholds(db, assignment.id)


@app.get(cfg.api_v1_prefix + "/faculty/assignments/{assignment_id}/history")
def class_history(response: Response, assignment: TeachingAssignment = Depends(owned_assignment),
                  from_date: date | None = None, to_date: date | None = None,
                  before_id: int | None = Query(None, gt=0), db: Session = Depends(get_db)):
    if from_date and to_date and from_date > to_date:
        raise HTTPException(422, "Start date must precede or match the end date")
    query = select(AttendanceSession).where(AttendanceSession.assignment_id == assignment.id,
                                            AttendanceSession.closed_at.is_not(None))
    if from_date:
        query = query.where(AttendanceSession.started_at >= datetime.combine(from_date, time.min, timezone.utc))
    if to_date:
        query = query.where(AttendanceSession.started_at <= datetime.combine(to_date, time.max, timezone.utc))
    if before_id:
        query = query.where(AttendanceSession.id < before_id)
    rows = db.scalars(query.order_by(AttendanceSession.id.desc()).limit(26)).all()
    response.headers["Cache-Control"] = "no-store"
    return {"sessions": [{"id": s.id, "topic": s.topic, "assignment_id": s.assignment_id, "room_id": s.room_id,
                          "started_at": review_time(s.started_at), "closed_at": review_time(s.closed_at)}
                         for s in rows[:25]], "next_before_id": rows[24].id if len(rows) > 25 else None}


@app.get(cfg.api_v1_prefix + "/faculty/sessions/{session_id}/attendance.csv")
def export_attendance(session: AttendanceSession = Depends(owned_session), db: Session = Depends(get_db)):
    if session.closed_at is None:
        raise HTTPException(409, "Close the session before exporting attendance")
    return Response(reports.session_csv(db, session.id), media_type="text/csv", headers={
        "Cache-Control": "no-store", "Content-Disposition": f'attachment; filename="attendance-{session.id}.csv"'})


SemesterFormat = Literal["csv", "xlsx"]


def semester_download(db, semester_id, file_format, *, faculty_id=None, section_id=None):
    rows = reports.semester_attendance(db, semester_id, faculty_id=faculty_id, section_id=section_id)
    if rows is None:
        raise HTTPException(413, "Report exceeds the export limit. Export one section at a time.")
    if file_format == "csv":
        data, media = reports.semester_csv(rows), "text/csv"
    else:
        data, media = reports.semester_xlsx(rows), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    section = f"-section-{section_id}" if section_id is not None else ""
    return Response(data, media_type=media, headers={
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "Content-Disposition": f'attachment; filename="semester-{semester_id}{section}-attendance.{file_format}"',
    })


@app.get(cfg.api_v1_prefix + "/faculty/semesters/{semester_id}/attendance.{file_format}")
def export_faculty_semester(semester_id: int, file_format: SemesterFormat,
                            section_id: int | None = Query(None, gt=0),
                            profile: Faculty = Depends(faculty_profile), db: Session = Depends(get_db)):
    scope = (select(TeachingAssignment.id).join(Section, Section.id == TeachingAssignment.section_id)
             .where(TeachingAssignment.faculty_id == profile.id, Section.semester_id == semester_id))
    if section_id is not None:
        scope = scope.where(Section.id == section_id)
    if db.scalar(scope.limit(1)) is None:
        raise HTTPException(404, "No teaching assignments in this semester or section")
    return semester_download(db, semester_id, file_format, faculty_id=profile.id, section_id=section_id)


@app.get(cfg.api_v1_prefix + "/admin/semesters/{semester_id}/attendance.{file_format}")
def export_admin_semester(semester_id: int, file_format: SemesterFormat,
                          section_id: int | None = Query(None, gt=0),
                          actor: User = Depends(admin), db: Session = Depends(get_db)):
    if db.get(Semester, semester_id) is None:
        raise HTTPException(404, "Semester not found")
    if section_id is not None:
        section = db.get(Section, section_id)
        if section is None or section.semester_id != semester_id:
            raise HTTPException(404, "Section not found in this semester")
    return semester_download(db, semester_id, file_format, section_id=section_id)
