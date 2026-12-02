"""A date-scoped class register assembled from attendance sessions and historical enrollment."""

from datetime import time

from attendance.models import (
    AttendanceDayContext,
    AttendanceMark,
    AttendanceMarkStatus,
    AttendanceSession,
    AttendanceSessionStatus,
)
from attendance.services.admin_preparation import today_schedule
from excuses.models import AbsenceExcuseCoverage, ExcuseCoverageStatus
from students.services.enrollments import enrollments_on_date


def get_class_register(*, school, section, attendance_date, now):
    is_today = attendance_date == now.date()
    if is_today:
        _, schedule, _ = today_schedule(school, now)
    else:
        schedule = AttendanceDayContext.objects.filter(
            school=school, attendance_date=attendance_date,
        ).values_list("schedule_snapshot", flat=True).first()

    scheduled = {
        period["sequence"]: period
        for period in (schedule or {}).get("periods", [])
        if period.get("is_attendance_period", True)
    }
    sessions = {
        session.period_sequence: session
        for session in AttendanceSession.objects.filter(
            school=school, section=section, attendance_date=attendance_date,
        ).only("period_sequence", "bell_period_snapshot", "status", "updated_at")
    }
    periods = []
    local_time = now.time().replace(tzinfo=None)
    for sequence in sorted(scheduled.keys() | sessions.keys()):
        session = sessions.get(sequence)
        period = scheduled.get(sequence) or session.bell_period_snapshot
        start = period.get("start_time")
        upcoming = is_today and start is not None and local_time < time.fromisoformat(start)
        status = session.status if session else "UPCOMING" if upcoming else "NOT_RECORDED"
        submitted = status == AttendanceSessionStatus.SUBMITTED
        periods.append({
            "sequence": sequence,
            "name": period.get("name") or f"الحصة {sequence}",
            "start_time": start,
            "end_time": period.get("end_time"),
            "status": status,
            "session_id": session.id if submitted else None,
            "session_updated_at": session.updated_at if submitted else None,
            "can_prepare": (
                is_today and section.is_active and sequence in scheduled
                and status in {"IN_PROGRESS", "NOT_RECORDED"}
            ),
        })

    enrollments = (
        enrollments_on_date(school=school, on_date=attendance_date, section=section)
        .order_by("student__full_name", "student_id")
        .values_list("student_id", "student__full_name")
        .distinct()
    )
    roster = dict(enrollments)
    submitted_ids = {
        session.id: sequence for sequence, session in sessions.items()
        if session.status == AttendanceSessionStatus.SUBMITTED
    }
    absences = {student_id: {} for student_id in roster}
    if submitted_ids and roster:
        excused = set(AbsenceExcuseCoverage.objects.filter(
            school=school,
            attendance_date=attendance_date,
            attendance_session_id__in=submitted_ids,
            student_id__in=roster,
            status=ExcuseCoverageStatus.ACTIVE,
        ).values_list("attendance_session_id", "student_id"))
        marks = AttendanceMark.objects.filter(
            school=school,
            session_id__in=submitted_ids,
            student_id__in=roster,
            status=AttendanceMarkStatus.ABSENT,
        ).values_list("session_id", "student_id")
        for session_id, student_id in marks:
            absences[student_id][str(submitted_ids[session_id])] = (
                "EXCUSED" if (session_id, student_id) in excused else "ABSENT"
            )

    schedule_status = "UNKNOWN"
    if schedule and schedule.get("is_school_day"):
        schedule_status = "SCHEDULED"
    elif schedule and not periods:
        schedule_status = "NON_SCHOOL_DAY"

    return {
        "date": attendance_date,
        "today": now.date(),
        "school_name": school.name,
        "section": {
            "id": section.id,
            "name": section.name,
            "grade_name": section.grade.name,
            "department": section.department,
        },
        "schedule_status": schedule_status,
        "periods": periods,
        "students": [
            {"id": student_id, "full_name": name, "absences": absences[student_id]}
            for student_id, name in roster.items()
        ],
    }
