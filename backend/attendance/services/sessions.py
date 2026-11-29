"""جلسات التحضير: البدء، الاعتماد، التعديل — Exception-Only + Snapshot.

سياسات موثقة:
- IN_PROGRESS: أي معلم في المدرسة يستطيع متابعة/اعتماد جلسة مفتوحة (تغطية
  واقعية للفصول) — submitted_by_membership يسجل من اعتمد فعليًا.
- Roster يثبت عند البدء (بصمة)؛ تغير جوهري قبل الاعتماد → ATTENDANCE_ROSTER_CHANGED
  والواجهة تحدّث — لا تسجيل غياب لطالب خرج من الفصل.
- التحضير الصفي ثنائي: حاضر ضمنيًا أو غائب؛ التأخر الصباحي يبقى في SchoolArrival.
- نافذة تعديل المعلم من إعداد المدرسة؛ الوكيل/المدير تصحيح إداري بلا نافذة.
"""

import hashlib
from datetime import datetime, timedelta

from django.db import IntegrityError, transaction
from django.utils import timezone as dj_timezone

from academics.ministry_models import CalendarProfile, SchoolCalendarPolicy
from academics.models import AcademicYear, AcademicYearStatus, Semester, SemesterStatus
from academics.services.ministry_days import is_ministry_non_teaching_day
from attendance.models import (
    AttendanceChange,
    AttendanceMark,
    AttendanceMarkStatus,
    AttendanceSession,
    AttendanceSessionStatus,
)
from attendance.services.periods import (
    build_period_snapshot,
    get_current_attendance_period,
    school_now,
)
from audit.models import AuditAction
from audit.services import record_event
from common.errors import ApiError
from memberships.models import SchoolRole
from schools.models import School
from schools.services.settings import get_or_create_settings
from students.services.enrollments import students_for_section

ADMIN_CORRECTION_ROLES = {SchoolRole.VICE_PRINCIPAL, SchoolRole.SCHOOL_MANAGER}


def _active_year(school) -> AcademicYear:
    year = AcademicYear.objects.filter(school=school, status=AcademicYearStatus.ACTIVE).first()
    if year is None:
        raise ApiError(
            "ACTIVE_ACADEMIC_YEAR_REQUIRED",
            "لم يتم العثور على عام دراسي نشط لهذه المدرسة.",
            status_code=409,
        )
    return year


def get_roster(*, school, section, academic_year) -> list[dict]:
    """طلاب الفصل الفعالون فقط (ACTIVE + قيد ACTIVE بالعام الحالي) — استعلام واحد."""
    enrollments = students_for_section(
        school=school, section=section, academic_year=academic_year
    ).filter(student__status="ACTIVE")
    return [
        {
            "student_id": e.student_id,
            "full_name": e.student.full_name,
            "national_id_masked": e.student.national_id_masked,
        }
        for e in enrollments
    ]


def roster_fingerprint(roster: list[dict]) -> str:
    payload = ",".join(str(r["student_id"]) for r in sorted(roster, key=lambda r: r["student_id"]))
    return hashlib.sha256(payload.encode()).hexdigest()


def start_session(
    *, school, membership, section, source="DIRECT_LINK", request=None,
    attendance_date=None, period_sequence=None,
    expected_date=None, expected_period_sequence=None,
) -> tuple[AttendanceSession, list[dict], bool]:
    # Only managed schools serialize first attendance with a calendar transition.
    kwargs = {
        "membership": membership,
        "section": section,
        "source": source,
        "request": request,
        "attendance_date": attendance_date,
        "period_sequence": period_sequence,
        "expected_date": expected_date,
        "expected_period_sequence": expected_period_sequence,
    }
    if SchoolCalendarPolicy.objects.filter(
        school=school, profile=CalendarProfile.NATIONAL
    ).exists():
        with transaction.atomic():
            School.objects.select_for_update().get(pk=school.pk)
            if is_ministry_non_teaching_day(school, school_now(school).date()):
                raise ApiError(
                    "ATTENDANCE_NON_TEACHING_DAY",
                    "لا يمكن فتح التحضير في إجازة دراسية.",
                    status_code=409,
                )
            return _start_session(school=school, **kwargs)
    return _start_session(school=school, **kwargs)


def _start_session(
    *, school, membership, section, source="DIRECT_LINK", request=None,
    attendance_date=None, period_sequence=None,
    expected_date=None, expected_period_sequence=None,
) -> tuple[AttendanceSession, list[dict], bool]:
    """يفتح/يستأنف جلسة الحصة الحالية — يعيد (session, roster, resumed)."""
    if section.school_id != school.id or not section.is_active:
        raise ApiError("NOT_FOUND", "المورد المطلوب غير موجود.", status_code=404)

    year = _active_year(school)
    period, local_date = get_current_attendance_period(school)
    # Check before creating the day context, inserting a session or auditing a start.
    # These are expectations, never permission to select a past/future teacher period.
    if expected_date is not None and (
        local_date != expected_date
        or period is None
        or period.sequence != expected_period_sequence
    ):
        raise ApiError(
            "ATTENDANCE_PERIOD_CHANGED",
            "تغيرت الحصة منذ المعاينة. راجع الحصة الحالية ثم أكد بدء التحضير مجددًا.",
            status_code=409,
        )
    if attendance_date is not None or period_sequence is not None:
        from academics.models import BellPeriod
        from attendance.services.admin_preparation import resolve_today_period

        snapshot = resolve_today_period(
            school=school, attendance_date=attendance_date, period_sequence=period_sequence,
        )
        local_date = attendance_date
        period = BellPeriod.objects.filter(
            school=school, bell_schedule_id=snapshot["bell_schedule_id"],
            sequence=period_sequence, start_time=snapshot["start_time"],
            end_time=snapshot["end_time"], is_attendance_period=True,
        ).first()
    elif period is None:
        raise ApiError(
            "NO_CURRENT_ATTENDANCE_PERIOD",
            "لا توجد حصة دراسية نشطة في الوقت الحالي.",
            status_code=409,
        )
    else:
        settings_obj = get_or_create_settings(school=school)
        snapshot = build_period_snapshot(period, local_date, settings_obj.timezone)

    sequence = snapshot["sequence"]

    # Reopening an existing session is the common polling/navigation path. Avoid using a
    # failed INSERT as control flow; the unique constraint remains the concurrency authority.
    existing = (
        AttendanceSession.objects.select_related("submitted_by_membership__user")
        .filter(
            school=school,
            section=section,
            attendance_date=local_date,
            period_sequence=sequence,
        )
        .first()
    )
    if existing is not None:
        roster = get_roster(school=school, section=section, academic_year=year)
        return existing, roster, True

    # سياق اليوم يتجمد عند أول نشاط حضور (م8) — مرجع expected_periods التاريخي
    from attendance.services.day_context import get_or_refresh_pristine_day_context

    get_or_refresh_pristine_day_context(school=school, attendance_date=local_date)

    roster = get_roster(school=school, section=section, academic_year=year)
    settings_obj = get_or_create_settings(school=school)
    semester = Semester.objects.filter(school=school, status=SemesterStatus.ACTIVE).first()

    try:
        with transaction.atomic():
            session = AttendanceSession.objects.create(
                school=school,
                academic_year=year,
                semester=semester,
                section=section,
                attendance_date=local_date,
                bell_period=period,
                period_sequence=sequence,
                bell_period_snapshot=snapshot,
                roster_fingerprint=roster_fingerprint(roster),
                unprepared_alert_minutes_snapshot=(settings_obj.unprepared_period_alert_minutes),
                started_by_membership=membership,
            )
        record_event(
            AuditAction.ATTENDANCE_STARTED,
            request=request,
            actor=membership.user,
            school=school,
            target_type="AttendanceSession",
            target_id=session.id,
            metadata={
                "section_id": section.id,
                "period": sequence,
                "source": source,
            },
        )
        from school_dashboard.cache import invalidate_school

        invalidate_school(school.id)
        return session, roster, False
    except IntegrityError:
        # جلسة قائمة لنفس (الفصل، التاريخ، الحصة) — الحكم من قاعدة البيانات
        existing = AttendanceSession.objects.select_related("submitted_by_membership__user").get(
            school=school,
            section=section,
            attendance_date=local_date,
            period_sequence=sequence,
        )
        # SUBMITTED: تعاد الجلسة ليعرضها الواجهة (المرسل/الوقت/التعديل) —
        # منع الإرسال المزدوج مسؤولية submit (409) لا العرض.
        # IN_PROGRESS: أي معلم بالمدرسة يكمل (سياسة موثقة).
        return existing, roster, True


def _already_submitted_error(session: AttendanceSession) -> ApiError:
    submitter = ""
    if session.submitted_by_membership:
        profile = getattr(session.submitted_by_membership, "staff_profile", None)
        submitter = (
            profile.display_name if profile else session.submitted_by_membership.user.display_name
        )
    return ApiError(
        "ATTENDANCE_SESSION_ALREADY_SUBMITTED",
        "تم اعتماد حضور هذا الفصل مسبقاً.",
        status_code=409,
        details={
            "submitted_by": submitter,
            "submitted_at": session.submitted_at.isoformat() if session.submitted_at else None,
        },
    )


def _validate_marks(
    session: AttendanceSession, marks: list[dict], roster: list[dict]
) -> list[dict]:
    roster_ids = {r["student_id"] for r in roster}
    seen: set[int] = set()
    validated = []
    for mark in marks:
        student_id = mark["student_id"]
        if student_id in seen:
            raise ApiError("VALIDATION_ERROR", "طالب مكرر في قائمة العلامات.")
        seen.add(student_id)
        if student_id not in roster_ids:
            raise ApiError(
                "INVALID_ATTENDANCE_STUDENT",
                "أحد الطلاب لا ينتمي لهذا الفصل — حدّث الصفحة.",
            )
        status = mark["status"]
        if status != AttendanceMarkStatus.ABSENT:
            raise ApiError(
                "ATTENDANCE_STATUS_NOT_ALLOWED",
                "خيارات التحضير هي حاضر أو غائب فقط؛ لا يسجل تأخر داخل الحصة.",
            )
        validated.append(
            {
                "student_id": student_id,
                "status": status,
            }
        )
    return validated


_ROSTER_CHANGED_ERROR = (
    "ATTENDANCE_ROSTER_CHANGED",
    "تغيرت قائمة طلاب الفصل، يرجى تحديث الصفحة قبل الاعتماد.",
)


def submit_session(
    *, session_id: int, school, membership, marks: list[dict], request=None,
    administrative_reason: str = "",
) -> AttendanceSession:
    """تحديث بصمة الـ roster عند التغير يجب أن يثبت رغم رفض الاعتماد —
    لذا الخطأ يرفع بعد خروج الـ transaction بنجاح (نمط المرحلة 4)."""
    with transaction.atomic():
        session, roster, deferred_error = _submit_locked(
            session_id=session_id, school=school, membership=membership, marks=marks
        )
    if deferred_error is not None:
        raise deferred_error

    # م10 — عذر Full-Day اعتُمد ويوم كان ناقصًا: التغطية تتوسع تلقائيًا (بند 56)
    from excuses.services.coverage import reconcile_excuse_coverage_for_date

    reconcile_excuse_coverage_for_date(school=school, attendance_date=session.attendance_date)

    # تحديث ملخصات اليوم متزامنًا (م8) — الوكيل لا ينتظر worker ليرى التحليلات
    from attendance.services.daily_summary import recalculate_daily_attendance_for_section

    recalculate_daily_attendance_for_section(
        school=school, section=session.section, attendance_date=session.attendance_date,
        warning_membership=membership, warning_request=request,
    )

    validated_count = session.marks.count()
    absent = session.marks.filter(status=AttendanceMarkStatus.ABSENT).count()
    record_event(
        AuditAction.ATTENDANCE_SUBMITTED,
        request=request,
        actor=membership.user,
        school=school,
        target_type="AttendanceSession",
        target_id=session.id,
        metadata={  # أعداد فقط — لا أسماء ولا هويات
            "students": len(roster),
            "absent": absent,
            "late": validated_count - absent,
            **({"administrative_reason": administrative_reason} if administrative_reason else {}),
            **({"administrative_role": (
                "SCHOOL_MANAGER" if SchoolRole.SCHOOL_MANAGER in request.school_roles
                else "VICE_PRINCIPAL"
            )} if administrative_reason and request else {}),
        },
    )
    from school_dashboard.cache import invalidate_school

    invalidate_school(school.id)
    return session


def _submit_locked(*, session_id: int, school, membership, marks: list[dict]):
    session = (
        AttendanceSession.objects.select_for_update()
        .select_related("section")
        .get(id=session_id, school=school)
    )
    if session.status == AttendanceSessionStatus.SUBMITTED:
        raise _already_submitted_error(session)

    roster = get_roster(school=school, section=session.section, academic_year=session.academic_year)
    if roster_fingerprint(roster) != session.roster_fingerprint:
        # الفصل تغير منذ البدء — تثبت البصمة الجديدة ثم يرفض الاعتماد
        session.roster_fingerprint = roster_fingerprint(roster)
        session.save(update_fields=["roster_fingerprint", "updated_at"])
        code, message = _ROSTER_CHANGED_ERROR
        return session, roster, ApiError(code, message, status_code=409)

    validated = _validate_marks(session, marks, roster)

    session.marks.all().delete()  # مسودات سابقة إن وجدت
    AttendanceMark.objects.bulk_create(
        AttendanceMark(
            school=school,
            session=session,
            student_id=m["student_id"],
            status=m["status"],
        )
        for m in validated
    )
    session.status = AttendanceSessionStatus.SUBMITTED
    session.submitted_by_membership = membership
    session.submitted_at = dj_timezone.now()
    session.save(update_fields=["status", "submitted_by_membership", "submitted_at", "updated_at"])
    return session, roster, None


def teacher_edit_deadline(session: AttendanceSession, *, school: School) -> datetime:
    settings_obj = get_or_create_settings(school=school)
    return session.submitted_at + timedelta(minutes=settings_obj.attendance_edit_window_minutes)


def _can_edit(session: AttendanceSession, membership, roles: list[str], *, school: School) -> None:
    if ADMIN_CORRECTION_ROLES & set(roles):
        return  # تصحيح إداري — بلا نافذة
    if SchoolRole.TEACHER not in roles:
        raise ApiError(
            "ATTENDANCE_PERMISSION_DENIED",
            "ليست لديك صلاحية تعديل هذا التحضير.",
            status_code=403,
        )
    if session.submitted_by_membership_id != membership.id:
        raise ApiError(
            "ATTENDANCE_PERMISSION_DENIED",
            "لا يمكنك تعديل تحضير اعتمده معلم آخر.",
            status_code=403,
        )
    if dj_timezone.now() > teacher_edit_deadline(session, school=school):
        raise ApiError(
            "ATTENDANCE_EDIT_WINDOW_EXPIRED",
            "انتهت المدة المسموحة لك لتعديل التحضير.",
            status_code=403,
        )


def _require_current_session(session, expected_updated_at) -> None:
    # The comparison must run under the same row lock as the write. A lock alone
    # serializes writes but cannot detect an outdated form opened by another actor.
    if session.updated_at != expected_updated_at:
        raise ApiError(
            "ATTENDANCE_SESSION_CHANGED",
            "تغير هذا التحضير منذ فتحه. لم يُحفظ تصحيحك؛ راجع أحدث البيانات ثم أعد التعديل.",
            status_code=409,
        )


def edit_session(
    *,
    session_id: int,
    school,
    membership,
    roles: list[str],
    expected_updated_at,
    marks: list[dict],
    reason: str = "",
    request=None,
) -> AttendanceSession:
    """تعديل جلسة معتمدة — كل فرق يسجل في AttendanceChange (يشمل PRESENT)."""
    with transaction.atomic():
        session = (
            AttendanceSession.objects.select_for_update()
            .select_related("section")
            .get(id=session_id, school=school)
        )
        if session.status != AttendanceSessionStatus.SUBMITTED:
            raise ApiError("VALIDATION_ERROR", "لا يمكن تعديل جلسة غير معتمدة.")
        _can_edit(session, membership, roles, school=school)
        reason = reason.strip()
        if ADMIN_CORRECTION_ROLES & set(roles) and not reason:
            raise ApiError("VALIDATION_ERROR", "سبب التصحيح الإداري مطلوب.")
        _require_current_session(session, expected_updated_at)

        roster = get_roster(
            school=school, section=session.section, academic_year=session.academic_year
        )
        validated = _validate_marks(session, marks, roster)

        old_marks = {m.student_id: m for m in session.marks.all()}
        new_marks = {m["student_id"]: m for m in validated}
        changes = []

        for student_id in set(old_marks) | set(new_marks):
            old = old_marks.get(student_id)
            new = new_marks.get(student_id)
            old_status = old.status if old else "PRESENT"
            new_status = new["status"] if new else "PRESENT"
            if old_status != new_status:
                changes.append(
                    AttendanceChange(
                        school=school,
                        session=session,
                        student_id=student_id,
                        actor_membership=membership,
                        previous_status=old_status,
                        new_status=new_status,
                        reason=reason[:300],
                    )
                )

        if changes:
            AttendanceChange.objects.bulk_create(changes)
            session.marks.all().delete()
            AttendanceMark.objects.bulk_create(
                AttendanceMark(
                    school=school,
                    session=session,
                    student_id=m["student_id"],
                    status=m["status"],
                )
                for m in validated
            )
            session.save(update_fields=["updated_at"])
            record_event(
                AuditAction.ATTENDANCE_EDITED,
                request=request,
                actor=membership.user,
                school=school,
                target_type="AttendanceSession",
                target_id=session.id,
                metadata={"changes": len(changes)},
            )
    if changes:
        # م10 — مواءمة تغطيات الأعذار قبل الملخصات: غياب زال → Void،
        # غياب ظهر ضمن عذر معتمد → تغطية تلقائية (ترتيب الإجراءات لا يهم)
        from excuses.services.coverage import reconcile_excuse_coverage_for_date

        reconcile_excuse_coverage_for_date(
            school=school,
            attendance_date=session.attendance_date,
            student_ids=[c.student_id for c in changes],
        )

        # التعديل يعيد حساب ملخصات اليوم فورًا (م8) — بعد commit العلامات
        from attendance.services.daily_summary import (
            recalculate_daily_attendance_for_section,
        )

        recalculate_daily_attendance_for_section(
            school=school, section=session.section, attendance_date=session.attendance_date,
            warning_membership=membership, warning_request=request,
        )
        from school_dashboard.cache import invalidate_school

        invalidate_school(school.id)
    return session


def correct_student_attendance(
    *, session_id: int, student_id: int, school, membership, status: str,
    reason: str, expected_updated_at, request=None,
) -> dict:
    """تصحيح علامة طالب واحد في جلسة معتمدة دون إعادة كتابة علامات الفصل."""
    from students.services.enrollments import enrollments_on_date

    if not (set(membership.role_codes()) & ADMIN_CORRECTION_ROLES):
        raise ApiError(
            "ATTENDANCE_PERMISSION_DENIED", "ليست لديك صلاحية تصحيح الحضور.",
            status_code=403,
        )
    reason = reason.strip()
    if not reason:
        raise ApiError("VALIDATION_ERROR", "سبب التصحيح مطلوب.")
    if status not in ("PRESENT", AttendanceMarkStatus.ABSENT):
        raise ApiError("VALIDATION_ERROR", "حالة الحضور غير صحيحة.")

    with transaction.atomic():
        session = (
            AttendanceSession.objects.select_for_update()
            .select_related("section")
            .get(id=session_id, school=school)
        )
        if session.status != AttendanceSessionStatus.SUBMITTED:
            raise ApiError("VALIDATION_ERROR", "لا يمكن تصحيح تحضير غير معتمد.")
        mark = AttendanceMark.objects.filter(
            school=school, session=session, student_id=student_id,
        ).first()
        enrolled = enrollments_on_date(
            school=school, on_date=session.attendance_date, section=session.section,
        ).filter(student_id=student_id, academic_year=session.academic_year).exists()
        # يمكن إزالة علامة غياب قديمة ولو تغير قيد الطالب لاحقًا. إضافة غياب
        # تتطلب إثبات انتمائه للفصل في تاريخ التحضير نفسه.
        if not enrolled and not (mark and status == "PRESENT"):
            raise ApiError(
                "INVALID_ATTENDANCE_STUDENT",
                "الطالب لم يكن في هذا الفصل بتاريخ التحضير.",
                status_code=400,
            )
        previous_status = AttendanceMarkStatus.ABSENT if mark else "PRESENT"
        if previous_status == status:
            raise ApiError(
                "ATTENDANCE_STATUS_UNCHANGED", "حالة الطالب مسجلة بالفعل بهذه القيمة.",
                status_code=409,
            )
        _require_current_session(session, expected_updated_at)
        if status == AttendanceMarkStatus.ABSENT:
            AttendanceMark.objects.create(
                school=school, session=session, student_id=student_id, status=status,
            )
        else:
            mark.delete()
        AttendanceChange.objects.create(
            school=school, session=session, student_id=student_id,
            actor_membership=membership, previous_status=previous_status,
            new_status=status, reason=reason[:300],
        )
        session.save(update_fields=["updated_at"])
        record_event(
            AuditAction.ATTENDANCE_EDITED, request=request,
            actor=membership.user, school=school,
            target_type="AttendanceSession", target_id=session.id,
            metadata={"changes": 1},
        )

    from attendance.services.daily_summary import recalculate_daily_attendance_for_section
    from excuses.services.coverage import reconcile_excuse_coverage_for_date
    from school_dashboard.cache import invalidate_school

    reconcile_excuse_coverage_for_date(
        school=school, attendance_date=session.attendance_date, student_ids=[student_id],
    )
    recalculate_daily_attendance_for_section(
        school=school, section=session.section, attendance_date=session.attendance_date,
        warning_membership=membership, warning_request=request,
    )
    invalidate_school(school.id)
    return {"student_id": student_id, "session_id": session.id, "status": status}
