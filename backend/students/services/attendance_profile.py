"""Read-only student attendance profile queries built on Phase 8 attendance data."""

from datetime import date

from django.db.models import Count, Q, Sum

from attendance.models import (
    AttendanceChange,
    AttendanceMark,
    AttendanceMarkStatus,
    AttendanceSession,
    AttendanceSessionStatus,
    DailyAbsenceStatus,
    DailyAttendanceSummary,
)
from schools.models import SchoolType
from students.models import Student

MAX_PROFILE_DAYS = 366

STATUS_LABELS = {
    "ACTIVE": "نشط",
    "GRADUATED": "متخرج",
    "TRANSFERRED": "منقول",
    "WITHDRAWN": "منسحب",
    "INACTIVE": "غير نشط",
    "ARCHIVED": "مؤرشف",
}
ABSENCE_LABELS = {
    DailyAbsenceStatus.FULL: "غائب يومًا كاملًا",
    DailyAbsenceStatus.PARTIAL: "حاضر مع غياب جزئي",
    DailyAbsenceStatus.NONE: "حاضر",
    DailyAbsenceStatus.UNDETERMINED: "لم يعتمد تحضير",
}
MARK_LABELS = {
    AttendanceMarkStatus.ABSENT: "غائب",
    "PRESENT": "حاضر",
    "NOT_RECORDED": "لم يعتمد تحضير الحصة",
}
GIRLS_STATUS_LABELS = {
    "ACTIVE": "نشطة",
    "GRADUATED": "متخرجة",
    "TRANSFERRED": "منقولة",
    "WITHDRAWN": "منسحبة",
    "INACTIVE": "غير نشطة",
    "ARCHIVED": "مؤرشفة",
}
GIRLS_ABSENCE_LABELS = {
    **ABSENCE_LABELS,
    DailyAbsenceStatus.FULL: "غائبة يومًا كاملًا",
    DailyAbsenceStatus.PARTIAL: "حاضرة مع غياب جزئي",
    DailyAbsenceStatus.NONE: "حاضرة",
}
GIRLS_MARK_LABELS = {**MARK_LABELS, AttendanceMarkStatus.ABSENT: "غائبة", "PRESENT": "حاضرة"}


def absence_label(status: str, school_type: str) -> str:
    labels = GIRLS_ABSENCE_LABELS if school_type == SchoolType.GIRLS else ABSENCE_LABELS
    return labels.get(status, status)


def mark_label(status: str, school_type: str) -> str:
    labels = GIRLS_MARK_LABELS if school_type == SchoolType.GIRLS else MARK_LABELS
    return labels.get(status, status)


def validate_profile_range(from_date: date, to_date: date) -> None:
    if from_date > to_date:
        raise ValueError("INVALID_ATTENDANCE_DATE_RANGE")
    if (to_date - from_date).days + 1 > MAX_PROFILE_DAYS:
        raise ValueError("ATTENDANCE_PROFILE_RANGE_TOO_LARGE")


def student_in_school(*, school, student_id: int) -> Student | None:
    return Student.objects.filter(school=school, id=student_id).first()


def profile_student_queryset(*, school, student_id: int):
    return Student.objects.filter(school=school, id=student_id).prefetch_related(
        "enrollments__grade", "enrollments__section"
    )


def _current_enrollment(student: Student, *, on_date: date | None = None):
    enrollments = list(student.enrollments.all())
    if on_date is not None:
        dated = [
            enrollment
            for enrollment in enrollments
            if enrollment.enrolled_at <= on_date
            and (enrollment.ended_at is None or enrollment.ended_at > on_date)
        ]
        return max(dated, key=lambda enrollment: enrollment.enrolled_at, default=None)
    return max(
        [enrollment for enrollment in enrollments if enrollment.status == "ACTIVE"],
        key=lambda enrollment: enrollment.enrolled_at,
        default=max(enrollments, key=lambda enrollment: enrollment.enrolled_at, default=None),
    )


def serialize_student_header(student: Student, *, school_type: str) -> dict:
    enrollment = _current_enrollment(student)
    labels = GIRLS_STATUS_LABELS if school_type == SchoolType.GIRLS else STATUS_LABELS
    return {
        "id": student.id,
        "full_name": student.full_name,
        "status": student.status,
        "status_label": labels.get(student.status, student.status),
        "national_id_masked": student.national_id_masked,
        "student_number": student.student_number,
        "grade": {"id": enrollment.grade_id, "name": enrollment.grade.name}
        if enrollment
        else None,
        "section": {"id": enrollment.section_id, "name": enrollment.section.name}
        if enrollment
        else None,
    }


def get_profile_summary(*, school, student: Student, from_date: date, to_date: date) -> dict:
    validate_profile_range(from_date, to_date)
    rows = DailyAttendanceSummary.objects.filter(
        school=school,
        student=student,
        attendance_date__range=(from_date, to_date),
    )
    full = Q(absence_status=DailyAbsenceStatus.FULL)
    totals = rows.aggregate(
        present_days=Count(
            "id",
            filter=Q(
                absence_status__in=[DailyAbsenceStatus.NONE, DailyAbsenceStatus.PARTIAL]
            ),
        ),
        full_absence_days=Count("id", filter=full),
        partial_absence_days=Count("id", filter=Q(absence_status=DailyAbsenceStatus.PARTIAL)),
        undetermined_days=Count("id", filter=Q(absence_status=DailyAbsenceStatus.UNDETERMINED)),
        absent_periods=Sum("absent_periods"),
        # م10 — الإجمالي يبقى كما هو (بند 69)؛ التصنيف بعذر/بدون عذر إضافة فوقه.
        # ‏alias مختلف عن اسم الحقل: تسميته بنفس الاسم تجعل الفلاتر التالية تشير
        # إلى الـaggregate لا إلى العمود (FieldError).
        excused_periods_total=Sum("excused_absent_periods"),
        unexcused_periods_total=Sum("unexcused_absent_periods"),
        # ‏>0 يضمن أن اليوم مصنف فعلًا: صف بعدادات صفرية لا يحسب في الاثنين معًا
        excused_full_days=Count(
            "id", filter=full & Q(unexcused_absent_periods=0) & Q(excused_absent_periods__gt=0)
        ),
        unexcused_full_days=Count(
            "id", filter=full & Q(excused_absent_periods=0) & Q(unexcused_absent_periods__gt=0)
        ),
        mixed_full_days=Count(
            "id",
            filter=full & Q(excused_absent_periods__gt=0) & Q(unexcused_absent_periods__gt=0),
        ),
    )
    return {
        # الغياب الجزئي يوم حضور: وجود حضور في أي تحضير معتمد يمنع الغياب الكامل.
        "present_days": totals["present_days"] or 0,
        "full_absence_days": totals["full_absence_days"] or 0,
        "partial_absence_days": totals["partial_absence_days"] or 0,
        "undetermined_days": totals["undetermined_days"] or 0,
        "absent_periods": totals["absent_periods"] or 0,
        "excused_absent_periods": totals["excused_periods_total"] or 0,
        "unexcused_absent_periods": totals["unexcused_periods_total"] or 0,
        "excused_full_absence_days": totals["excused_full_days"] or 0,
        "unexcused_full_absence_days": totals["unexcused_full_days"] or 0,
        "mixed_full_absence_days": totals["mixed_full_days"] or 0,
    }


def get_daily_history(*, school, student: Student, from_date: date, to_date: date):
    validate_profile_range(from_date, to_date)
    return DailyAttendanceSummary.objects.filter(
        school=school,
        student=student,
        attendance_date__range=(from_date, to_date),
    ).select_related("section__grade").order_by("-attendance_date")


def _mark_payload(mark: AttendanceMark | None, *, submitted: bool, school_type: str) -> dict:
    if mark is None and not submitted:
        status = "NOT_RECORDED"
    elif mark is None:
        status = "PRESENT"
    else:
        status = mark.status
    return {
        "status": status,
        "status_label": mark_label(status, school_type),
    }


def get_day_detail(*, school, student: Student, attendance_date: date) -> dict:
    from attendance.models import AttendanceDayContext

    summary = DailyAttendanceSummary.objects.filter(
        school=school, student=student, attendance_date=attendance_date
    ).select_related("section__grade").first()
    context = AttendanceDayContext.objects.filter(
        school=school, attendance_date=attendance_date
    ).first()
    expected = context.schedule_snapshot.get("periods", []) if context else []
    expected = [period for period in expected if period.get("is_attendance_period", True)]
    historical_enrollment = None
    if summary is None:
        from students.services.enrollments import enrollments_on_date

        historical_enrollment = enrollments_on_date(
            school=school, on_date=attendance_date,
        ).filter(student=student).select_related("section__grade").first()
    section = summary.section if summary else (
        historical_enrollment.section if historical_enrollment else None
    )
    section_id = section.id if section else None
    sessions = {
        session.period_sequence: session
        for session in AttendanceSession.objects.filter(
            school=school,
            section_id=section_id,
            attendance_date=attendance_date,
            status=AttendanceSessionStatus.SUBMITTED,
        ).prefetch_related("marks")
    } if section_id else {}
    # م10 — الجلسات المغطاة بعذر نشط: التصنيف الإداري دون تغيير الحالة الخام
    from excuses.selectors import excused_session_ids

    excused_ids = excused_session_ids(
        school=school, student=student, attendance_date=attendance_date
    )
    periods = []
    for period in expected:
        session = sessions.get(period["sequence"])
        mark = (
            next((m for m in session.marks.all() if m.student_id == student.id), None)
            if session
            else None
        )
        payload = _mark_payload(mark, submitted=session is not None, school_type=school.school_type)
        payload["excused"] = (
            session.id in excused_ids
            if mark is not None and mark.status == AttendanceMarkStatus.ABSENT
            else None
        )
        periods.append({
            "sequence": period["sequence"],
            "name": period["name"],
            "session_id": session.id if session else None,
            "session_updated_at": session.updated_at.isoformat() if session else None,
            "start_time": period.get("start_time"),
            "end_time": period.get("end_time"),
            **payload,
        })

    # تفاصيل اليوم تُشتق من الجلسات المعتمدة نفسها، لا من عدادات الملخص المخزنة؛
    # وبذلك تبقى الشاشة صحيحة حتى لو كان صف الملخص قديمًا وينتظر إعادة البناء.
    submitted_periods = len(sessions)
    absent_periods = sum(
        period["status"] == AttendanceMarkStatus.ABSENT for period in periods
    )
    present_periods = max(submitted_periods - absent_periods, 0)
    excused_absent_periods = sum(
        period["excused"] is True for period in periods
    )
    unexcused_absent_periods = max(absent_periods - excused_absent_periods, 0)
    if submitted_periods == 0:
        absence_status = DailyAbsenceStatus.UNDETERMINED
    elif absent_periods >= submitted_periods:
        absence_status = DailyAbsenceStatus.FULL
    elif absent_periods == 0:
        absence_status = DailyAbsenceStatus.NONE
    else:
        absence_status = DailyAbsenceStatus.PARTIAL
    return {
        "date": attendance_date.isoformat(),
        "absence_status": absence_status,
        "absence_status_label": absence_label(absence_status, school.school_type),
        "section": {
            "id": section.id,
            "name": section.name,
            "grade_name": section.grade.name,
        }
        if section else None,
        "expected_periods": len(expected),
        "submitted_periods": submitted_periods,
        "present_periods": present_periods,
        "absent_periods": absent_periods,
        "excused_absent_periods": excused_absent_periods,
        "unexcused_absent_periods": unexcused_absent_periods,
        "periods": periods,
    }


def get_period_marks(*, school, student: Student, from_date: date, to_date: date, status: str):
    validate_profile_range(from_date, to_date)
    return AttendanceMark.objects.filter(
        school=school,
        student=student,
        status=status,
        session__status=AttendanceSessionStatus.SUBMITTED,
        session__attendance_date__range=(from_date, to_date),
    ).select_related("session__section__grade").order_by(
        "-session__attendance_date", "session__period_sequence"
    )


def get_attendance_changes(*, school, student: Student, from_date: date, to_date: date):
    validate_profile_range(from_date, to_date)
    return AttendanceChange.objects.filter(
        school=school,
        student=student,
        session__attendance_date__range=(from_date, to_date),
    ).select_related(
        "session__section__grade", "actor_membership__staff_profile", "actor_membership__user"
    ).order_by("-changed_at")
