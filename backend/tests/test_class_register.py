from datetime import date, datetime, time
from zoneinfo import ZoneInfo

import pytest
from django.utils import timezone

from academics.models import BellPeriod, SchoolWeekDay
from attendance.models import (
    AttendanceChange,
    AttendanceDayContext,
    AttendanceMark,
    AttendanceSession,
)
from attendance.services.periods import _PY_TO_SCHOOL_WEEKDAY
from excuses.models import AbsenceExcuse, AbsenceExcuseCoverage
from memberships.models import SchoolMembership
from students.models import StudentEnrollment
from tests.attendance_helpers import make_students, setup_attendance_env

DAY = date(2026, 10, 5)
NOW = datetime(2026, 10, 6, 9, 0, tzinfo=ZoneInfo("Asia/Riyadh"))
PERIODS = [
    {
        "sequence": number, "name": f"الحصة {number}", "start_time": starts,
        "end_time": ends, "is_attendance_period": True,
    }
    for number, starts, ends in [
        (1, "07:00", "07:45"), (2, "08:00", "08:45"), (3, "10:00", "10:45"),
    ]
]


@pytest.fixture()
def register_env(role_client, monkeypatch):
    client, school, user = role_client(["SCHOOL_MANAGER"])
    env = setup_attendance_env(school, students_count=4)
    monkeypatch.setattr("attendance.api.views.school_now", lambda _: NOW)
    membership = SchoolMembership.objects.get(school=school, user=user)
    register = f"/api/v1/attendance/register/sections/{env['section'].pk}/"
    return env | {
        "client": client, "school": school, "membership": membership, "url": register,
    }


def make_session(env, *, number, status):
    return AttendanceSession.objects.create(
        school=env["school"], academic_year=env["year"], section=env["section"],
        attendance_date=DAY, period_sequence=number, bell_period_snapshot=PERIODS[number - 1],
        status=status, started_by_membership=env["membership"], roster_fingerprint="fixture",
        submitted_by_membership=env["membership"] if status == "SUBMITTED" else None,
        submitted_at=timezone.now() if status == "SUBMITTED" else None,
        unprepared_alert_minutes_snapshot=10,
    )


@pytest.mark.django_db
def test_register_uses_historical_roster_snapshot_and_active_excuses(register_env):
    env = register_env
    school = env["school"]
    AttendanceDayContext.objects.create(
        school=school, academic_year=env["year"], attendance_date=DAY,
        schedule_snapshot={"is_school_day": True, "periods": PERIODS},
        timezone_snapshot="Asia/Riyadh",
    )
    approved = make_session(env, number=1, status="SUBMITTED")
    draft = make_session(env, number=2, status="IN_PROGRESS")
    first, second, third, transferred_later = env["students"]
    for session, student in [(approved, first), (approved, second), (draft, third)]:
        AttendanceMark.objects.create(
            school=school, session=session, student=student, status="ABSENT",
        )
    excuse = AbsenceExcuse.objects.create(
        school=school, student=first, status="APPROVED", reason_type="OTHER",
        recorded_by_membership=env["membership"], recorded_at=timezone.now(),
    )
    AbsenceExcuseCoverage.objects.create(
        school=school, excuse=excuse, student=first, attendance_session=approved,
        attendance_date=DAY, period_sequence_snapshot=1,
    )
    StudentEnrollment.objects.filter(student=transferred_later).update(
        ended_at=NOW.date(), status="TRANSFERRED",
    )
    joined_later = make_students(school, env["section"], env["year"], 1, prefix="19960")[0]
    StudentEnrollment.objects.filter(student=joined_later).update(enrolled_at=NOW.date())

    response = env["client"].get(env["url"], {"date": DAY.isoformat()})
    assert response.status_code == 200
    payload = response.json()
    assert payload["schedule_status"] == "SCHEDULED"
    assert [p["status"] for p in payload["periods"]] == [
        "SUBMITTED", "IN_PROGRESS", "NOT_RECORDED",
    ]
    assert [p["session_id"] for p in payload["periods"]] == [approved.id, None, None]
    assert all(not p["can_prepare"] for p in payload["periods"])
    assert {s["id"]: s["absences"] for s in payload["students"]} == {
        first.id: {"1": "EXCUSED"}, second.id: {"1": "ABSENT"},
        third.id: {}, transferred_later.id: {},
    }

    response = env["client"].patch(
        f"/api/v1/attendance/sessions/{approved.id}/students/{second.id}/",
        {
            "status": "PRESENT", "reason": "تمت مراجعة سجل الحصة",
            "expected_updated_at": payload["periods"][0]["session_updated_at"],
        },
        content_type="application/json",
    )
    assert response.status_code == 200
    refreshed = env["client"].get(env["url"], {"date": DAY.isoformat()}).json()
    assert {s["id"]: s["absences"] for s in refreshed["students"]}[second.id] == {}
    assert AttendanceChange.objects.filter(session=approved, student=second).exists()


@pytest.mark.django_db
def test_register_today_preserves_upcoming_period_and_skips_nonattendance_period(register_env):
    env = register_env
    school = env["school"]
    BellPeriod.objects.filter(bell_schedule=env["schedule"]).delete()
    for item in [*PERIODS, dict(PERIODS[-1], sequence=4, is_attendance_period=False)]:
        BellPeriod.objects.create(
            school=school, bell_schedule=env["schedule"],
            **{
                **item, "start_time": time.fromisoformat(item["start_time"]),
                "end_time": time.fromisoformat(item["end_time"]),
            },
        )
    SchoolWeekDay.objects.update_or_create(
        school=school, weekday=_PY_TO_SCHOOL_WEEKDAY[NOW.weekday()],
        defaults={"is_school_day": True, "bell_schedule": env["schedule"]},
    )
    response = env["client"].get(env["url"])
    assert response.status_code == 200
    payload = response.json()
    assert payload["date"] == NOW.date().isoformat()
    assert [p["status"] for p in payload["periods"]] == [
        "NOT_RECORDED", "NOT_RECORDED", "UPCOMING",
    ]
    assert [p["can_prepare"] for p in payload["periods"]] == [True, True, False]
    assert not AttendanceDayContext.objects.filter(school=school).exists()


@pytest.mark.django_db
def test_register_preserves_saved_sessions_without_a_historical_schedule(register_env):
    env = register_env
    make_session(env, number=3, status="SUBMITTED")
    payload = env["client"].get(env["url"], {"date": DAY.isoformat()}).json()
    assert payload["schedule_status"] == "UNKNOWN"
    assert [p["sequence"] for p in payload["periods"]] == [3]
    assert not AttendanceDayContext.objects.filter(school=env["school"]).exists()


@pytest.mark.django_db
def test_register_enforces_school_and_role_scope(register_env, role_client):
    env = register_env
    teacher, _, _ = role_client(["TEACHER"], school=env["school"])
    other_school, _, _ = role_client(["SCHOOL_MANAGER"])
    deputy, _, _ = role_client(["VICE_PRINCIPAL"], school=env["school"])
    assert teacher.get(env["url"]).status_code == 403
    assert other_school.get(env["url"]).status_code == 404
    assert deputy.get(env["url"]).status_code == 200
    assert env["client"].get(env["url"], {"date": "2026-10-07"}).status_code == 400
