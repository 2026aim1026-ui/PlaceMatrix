"""CDPC administration: user & verifier-rights management, analytics and audit-trail helpers."""

from __future__ import annotations

import csv
import io
import secrets
import statistics
from collections import Counter, defaultdict
from datetime import timedelta, timezone

from fastapi import APIRouter, Depends
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from .. import serializers as S
from ..config import settings
from ..database import get_db
from ..models import Application, AuditLog, Company, Document, Drive, Invitation, Student, Ticket, User
from ..rules import BRANCH_CODES, utcnow
from ..security import hash_password
from ..services import Actor, bad, conflict, get_actor, is_student_spoc, log, not_found
from .profile import clean_person_name, sync_student_name

router = APIRouter(prefix="/api", tags=["administration"])

STAFF_ROLES = ("VERIFIER", "SPOC", "CDPC")

# ---------------------------------------------------------------------------
# Users & verification permissions
# ---------------------------------------------------------------------------


class UserIn(BaseModel):
    email: str = Field(max_length=254)
    name: str = Field(max_length=120)
    role: str
    title: str = Field(default="", max_length=120)
    canVerify: bool = False
    linkedStudentId: str | None = None
    password: str | None = Field(default=None, max_length=200)


class UserPatch(BaseModel):
    name: str | None = Field(default=None, max_length=120)
    title: str | None = Field(default=None, max_length=120)
    role: str | None = None
    canVerify: bool | None = None
    isActive: bool | None = None
    linkedStudentId: str | None = None


def _temp_password() -> str:
    return settings.demo_password if settings.demo_mode else secrets.token_urlsafe(9)


def _check_link(db: Session, roll: str | None) -> str | None:
    if not roll:
        return None
    if db.get(Student, roll) is None:
        raise bad(f"No student profile with roll {roll}.")
    return roll


@router.post("/users")
def create_user(body: UserIn, actor: Actor = Depends(get_actor), db: Session = Depends(get_db)):
    actor.require("CDPC")
    email = body.email.strip().lower()
    if not settings.email_allowed(email):
        raise bad(f"Staff accounts must use an @{settings.allowed_email_domain} address.")
    if body.role not in STAFF_ROLES:
        raise bad("Role must be VERIFIER, SPOC or CDPC. Students join through onboarding invitations.")
    existing = db.get(User, email)
    if existing is not None:
        student = db.scalar(select(Student).where(Student.user_email == email))
        if existing.role == "STUDENT" and student is not None and body.role == "SPOC":
            # A registered student becomes a student SPOC on the same account (no second email needed).
            _make_student_spoc(db, actor, student, title=body.title)
            db.commit()
            return {"user": S.user_out(existing), "temporaryPassword": None, "studentSpoc": True}
        if existing.role == "STUDENT":
            raise conflict("This email belongs to a registered student. Only the SPOC role can be added to it "
                           "(choose role SPOC, or use Student Records → Make SPOC).")
        raise conflict("An account with this email already exists.")
    if body.password is not None and len(body.password) < 8:
        raise bad("Password must be at least 8 characters.")
    password = body.password or _temp_password()
    u = User(email=email, name=body.name.strip(), role=body.role, title=body.title.strip() or None,
             can_verify=body.canVerify if body.role == "VERIFIER" else body.role == "CDPC",
             linked_student_roll=_check_link(db, body.linkedStudentId) if body.role == "SPOC" else None,
             password_hash=hash_password(password), is_active=True)
    db.add(u)
    log(db, actor, "User", "USER_CREATED", f"{u.name} ({email}) added as {u.role}{' with verification rights' if u.can_verify and u.role == 'VERIFIER' else ''}.")
    db.commit()
    return {"user": S.user_out(u), "temporaryPassword": None if body.password else password}


@router.put("/users/{email}")
def update_user(email: str, body: UserPatch, actor: Actor = Depends(get_actor), db: Session = Depends(get_db)):
    actor.require("CDPC")
    u = db.get(User, email.lower())
    if u is None or u.role == "STUDENT":
        raise not_found("Staff user")
    changes = []
    if is_student_spoc(db, u):
        if body.role is not None and body.role != u.role:
            raise bad("This is a student SPOC. Use Student Records → Remove SPOC role to make them a student only.")
        if "linkedStudentId" in body.model_fields_set and body.linkedStudentId != u.linked_student_roll:
            raise bad("A student SPOC stays linked to their own student record.")
        if body.canVerify:
            raise bad("A student SPOC cannot get verification rights.")
        if body.name is not None and body.name.strip() and body.name.strip() != u.name:
            sync_student_name(db, db.get(Student, u.linked_student_roll), clean_person_name(body.name))
            changes.append("name updated")
            body.name = None
    if body.role is not None and body.role != u.role:
        if body.role not in STAFF_ROLES:
            raise bad("Unknown role.")
        if u.role == "SPOC" and db.scalar(select(Company.company_id).where(Company.assigned_spoc == u.email).limit(1)):
            raise bad("Reassign this SPOC's companies before changing their role.")
        if u.email == actor.email:
            raise bad("You cannot change your own role.")
        changes.append(f"role {u.role} → {body.role}")
        u.role = body.role
        if body.role != "SPOC":
            u.linked_student_roll = None
    if body.name is not None and body.name.strip():
        u.name = body.name.strip()
    if body.title is not None:
        u.title = body.title.strip() or None
    if body.canVerify is not None and body.canVerify != u.can_verify:
        u.can_verify = body.canVerify
        changes.append("verification rights " + ("granted" if body.canVerify else "revoked"))
    if body.isActive is not None and body.isActive != u.is_active:
        if u.email == actor.email:
            raise bad("You cannot deactivate your own account.")
        u.is_active = body.isActive
        changes.append("activated" if body.isActive else "deactivated")
    if "linkedStudentId" in body.model_fields_set and u.role == "SPOC":
        u.linked_student_roll = _check_link(db, body.linkedStudentId)
        changes.append(f"linked student {u.linked_student_roll or '—'}")
    log(db, actor, "User", "USER_UPDATED", f"{u.name} ({u.email}) updated" + (f": {', '.join(changes)}." if changes else "."))
    db.commit()
    return S.user_out(u)


@router.post("/users/{email}/reset-password")
def reset_password(email: str, actor: Actor = Depends(get_actor), db: Session = Depends(get_db)):
    actor.require("CDPC")
    u = db.get(User, email.lower())
    if u is None:
        raise not_found("User")
    password = _temp_password()
    u.password_hash = hash_password(password)
    log(db, actor, "User", "PASSWORD_RESET", f"Password reset for {u.email}.")
    db.commit()
    return {"temporaryPassword": password}


# ---------------------------------------------------------------------------------------------
# Student record management (CDPC only)
# ---------------------------------------------------------------------------------------------


class StudentNameIn(BaseModel):
    name: str = Field(max_length=120)


@router.put("/students/{roll}/name")
def set_student_name(roll: str, body: StudentNameIn, actor: Actor = Depends(get_actor), db: Session = Depends(get_db)):
    """CDPC corrects a student's name at any time (e.g. a typo in the Academic Section list). Audited."""
    actor.require("CDPC")
    s = db.get(Student, roll.upper())
    if s is None:
        raise not_found("Student")
    name = clean_person_name(body.name)
    if name == s.name:
        return S.student_out(s)
    old = s.name
    sync_student_name(db, s, name)
    log(db, actor, "Student", "STUDENT_NAME_CHANGED", f"{s.roll}: name changed from \"{old}\" to \"{name}\" by CDPC.")
    db.commit()
    return S.student_out(s)


def _make_student_spoc(db: Session, actor: Actor, s: Student, title: str | None = None) -> None:
    u = s.user
    if u is None or not u.is_active:
        raise bad("This student's account is deactivated. Reactivate it first.")
    if u.role != "STUDENT":
        raise bad("This student is already a SPOC.")
    u.role = "SPOC"
    u.linked_student_roll = s.roll
    u.can_verify = False
    u.title = (title or "").strip() or "Student SPOC"
    log(db, actor, "User", "STUDENT_SPOC_ASSIGNED",
        f"{s.roll} ({s.name}) is now a student SPOC on the same account; they keep their student profile.")


class StudentSpocIn(BaseModel):
    enable: bool


@router.post("/students/{roll}/spoc")
def set_student_spoc(roll: str, body: StudentSpocIn, actor: Actor = Depends(get_actor), db: Session = Depends(get_db)):
    """Give a registered student the SPOC role on their own account (one email, switch between the SPOC workspace
    and their own candidate feed), or take it away again. They can never apply to drives of companies they manage."""
    actor.require("CDPC")
    s = db.get(Student, roll.upper())
    if s is None or s.user is None:
        raise not_found("Student")
    u = s.user
    if body.enable:
        _make_student_spoc(db, actor, s)
    else:
        if not is_student_spoc(db, u):
            raise bad("This student is not a SPOC.")
        if db.scalar(select(Company.company_id).where(Company.assigned_spoc == u.email).limit(1)):
            raise bad("Reassign this SPOC's companies to someone else first (Recruitments → Change).")
        u.role, u.linked_student_roll, u.title = "STUDENT", None, "Student"
        log(db, actor, "User", "STUDENT_SPOC_REMOVED", f"{s.roll} ({s.name}) is no longer a SPOC; student profile unchanged.")
    db.commit()
    return S.student_out(s)


class StudentActiveIn(BaseModel):
    active: bool
    reason: str = Field(default="", max_length=300)


@router.post("/students/{roll}/active")
def set_student_active(roll: str, body: StudentActiveIn, actor: Actor = Depends(get_actor), db: Session = Depends(get_db)):
    """Deactivate a student who was onboarded by mistake or has left; they can no longer sign in and are not emailed.
    Nothing is deleted: applications, documents and the audit trail are kept, and the account can be reactivated."""
    actor.require("CDPC")
    s = db.get(Student, roll.upper())
    if s is None or s.user is None:
        raise not_found("Student")
    if s.user.is_active == body.active:
        return S.student_out(s)
    if not body.active and not body.reason.strip():
        raise bad("Give a reason for deactivating this student.")
    s.user.is_active = body.active
    action = "STUDENT_REACTIVATED" if body.active else "STUDENT_DEACTIVATED"
    detail = f" Reason: {body.reason.strip()}" if body.reason.strip() else ""
    log(db, actor, "Student", action, f"{s.roll} ({s.name}) {'reactivated' if body.active else 'deactivated'} by CDPC.{detail}")
    db.commit()
    return S.student_out(s)


# ---------------------------------------------------------------------------
# Audit trail helpers
# ---------------------------------------------------------------------------


class ExportLogIn(BaseModel):
    entity: str = Field(max_length=40)
    description: str = Field(max_length=500)


@router.post("/audit/export-log")
def log_export(body: ExportLogIn, actor: Actor = Depends(get_actor), db: Session = Depends(get_db)):
    """Client-side exports (e.g. student records CSV) are recorded in the audit trail."""
    actor.require("CDPC", "VERIFIER", "SPOC")
    log(db, actor, body.entity, "ROSTER_EXPORTED" if body.entity == "Application" else "RECORDS_EXPORTED", body.description)
    db.commit()
    return {"ok": True}


@router.get("/audit/export.csv")
def export_audit(actor: Actor = Depends(get_actor), db: Session = Depends(get_db)):
    actor.require("CDPC")
    buf = io.StringIO()
    w = csv.writer(buf, quoting=csv.QUOTE_ALL, lineterminator="\r\n")
    w.writerow(["Log ID", "Timestamp (UTC)", "Actor", "Actor email", "Role", "Entity", "Action", "Description"])
    for e in db.scalars(select(AuditLog).order_by(AuditLog.log_id)):
        cells = [e.log_id, e.ts.astimezone(timezone.utc).isoformat(), e.actor, e.actor_email or "", e.actor_role, e.entity, e.action_type, e.description]
        w.writerow([("'" + c) if isinstance(c, str) and c.startswith(("=", "+", "-", "@")) else c for c in cells])
    log(db, actor, "Audit", "AUDIT_EXPORTED", "Full audit trail exported as CSV.")
    db.commit()
    return Response("﻿" + buf.getvalue(), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": 'attachment; filename="placematrix_audit_trail.csv"'})


# ---------------------------------------------------------------------------
# Analytics
# ---------------------------------------------------------------------------


@router.get("/analytics/summary")
def analytics(actor: Actor = Depends(get_actor), db: Session = Depends(get_db)):
    actor.require("CDPC")
    students = db.scalars(select(Student)).all()
    drives = {d.drive_id: d for d in db.scalars(select(Drive))}
    companies = {c.company_id: c for c in db.scalars(select(Company))}
    apps = db.scalars(select(Application).options(selectinload(Application.events))).all()
    docs = db.scalars(select(Document)).all()
    tickets = db.scalars(select(Ticket)).all()
    invites = db.scalars(select(Invitation)).all()

    offers = [a for a in apps if a.stage == "OFFERED"]
    offer_ctcs = [float(drives[a.drive_id].ctc) for a in offers if a.drive_id in drives]
    placed = [s for s in students if s.placement == "PLACED"]
    verified = [s for s in students if s.verification == "VERIFIED"]

    by_branch = []
    for b in BRANCH_CODES:
        bs = [s for s in students if s.branch == b]
        if not bs:
            continue
        bp = [s for s in bs if s.placement == "PLACED"]
        bctc = [float(drives[a.drive_id].ctc) for a in offers if a.roll in {s.roll for s in bp} and a.drive_id in drives]
        by_branch.append({
            "branch": b, "students": len(bs), "verified": sum(1 for s in bs if s.verification == "VERIFIED"),
            "placed": len(bp), "placementRate": round(100 * len(bp) / len(bs), 1),
            "avgCtc": round(statistics.mean(bctc), 2) if bctc else None,
        })

    by_company = []
    for cid, c in companies.items():
        cd = [d for d in drives.values() if d.company_id == cid]
        cids = {d.drive_id for d in cd}
        capps = [a for a in apps if a.drive_id in cids and a.stage != "WITHDRAWN"]
        by_company.append({
            "company": c.name, "drives": len(cd), "applicants": len(capps),
            "shortlisted": sum(1 for a in capps if any(e.stage == "SHORTLISTED" for e in a.events)),
            "offers": sum(1 for a in capps if a.stage == "OFFERED"),
            "maxCtc": max((float(d.ctc) for d in cd), default=None),
        })
    by_company.sort(key=lambda r: (-r["offers"], -r["applicants"], r["company"]))

    active = [a for a in apps if a.stage != "WITHDRAWN"]

    def reached(stages: set[str]) -> int:
        return sum(1 for a in active if any(e.stage in stages for e in a.events))

    funnel = [
        {"stage": "Applied", "count": len(active)},
        {"stage": "Shortlisted", "count": reached({"SHORTLISTED", "ASSESSMENT", "INTERVIEW", "OFFERED"})},
        {"stage": "Assessment", "count": reached({"ASSESSMENT", "INTERVIEW", "OFFERED"})},
        {"stage": "Interview", "count": reached({"INTERVIEW", "OFFERED"})},
        {"stage": "Offered", "count": reached({"OFFERED"})},
    ]

    turnaround = [
        (s.verified_at - s.submitted_at).total_seconds() / 3600
        for s in verified if s.verified_at and s.submitted_at and s.verified_at > s.submitted_at
    ]

    today = utcnow().date()
    days = [today - timedelta(days=i) for i in range(13, -1, -1)]
    per_day = Counter(a.applied_at.astimezone(timezone.utc).date() for a in apps)
    activity = Counter(e.actor_role for e in db.scalars(select(AuditLog).where(AuditLog.ts >= utcnow() - timedelta(days=14))))

    ctc_bands = defaultdict(int)
    for v in offer_ctcs:
        band = "< 10" if v < 10 else "10–20" if v < 20 else "20–30" if v < 30 else "30–40" if v < 40 else "40+"
        ctc_bands[band] += 1

    return {
        "generatedAt": utcnow().isoformat(),
        "kpis": {
            "students": len(students),
            "verified": len(verified),
            "pendingVerification": sum(1 for s in students if s.verification == "PENDING"),
            "placed": len(placed),
            "placementRate": round(100 * len(placed) / len(verified), 1) if verified else 0,
            "offers": len(offers),
            "highestCtc": max(offer_ctcs) if offer_ctcs else None,
            "averageCtc": round(statistics.mean(offer_ctcs), 2) if offer_ctcs else None,
            "medianCtc": round(statistics.median(offer_ctcs), 2) if offer_ctcs else None,
            "openDrives": sum(1 for d in drives.values() if d.status == "OPEN"),
            "companies": sum(1 for c in companies.values() if c.status == "APPROVED"),
            "applications": len(active),
            "avgVerificationHours": round(statistics.mean(turnaround), 1) if turnaround else None,
            "openTickets": sum(1 for t in tickets if t.status == "OPEN"),
        },
        "byBranch": by_branch,
        "byCompany": by_company,
        "funnel": funnel,
        "verification": dict(Counter(s.verification for s in students)),
        "documents": dict(Counter(d.status for d in docs)),
        "tickets": {"byStatus": dict(Counter(t.status for t in tickets)), "byType": dict(Counter(t.ticket_type for t in tickets))},
        "invitations": dict(Counter(i.status for i in invites)),
        "applicationsPerDay": [{"date": d.isoformat(), "count": per_day.get(d, 0)} for d in days],
        "ctcBands": [{"band": b, "count": ctc_bands.get(b, 0)} for b in ["< 10", "10–20", "20–30", "30–40", "40+"]],
        "activityByRole": dict(activity),
    }
