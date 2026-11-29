"""Non-teaching dates for schools operating the national calendar."""

from academics.ministry_models import CalendarProfile, MinistryCalendarSync, SchoolCalendarPolicy
from academics.models import AcademicYear
from academics.services.ministry_source import holiday_periods


def _current_calendar(calendars, date_key):
    return max(
        (
            row for row in calendars or []
            if row["dates"]["year_start"] <= date_key
        ),
        key=lambda row: row["dates"]["year_start"],
        default=None,
    )


def _is_non_teaching_day(calendar, date_key):
    dates = calendar["dates"]
    if dates.get("year_end") and date_key > dates["year_end"]:
        return True
    holidays = calendar.get("holidays")
    if holidays is None:
        holidays = holiday_periods(calendar.get("events", []), dates)
    return any(holiday["start"] <= date_key <= holiday["end"] for holiday in holidays)


def is_ministry_non_teaching_day(school, day):
    if not SchoolCalendarPolicy.objects.filter(
        school=school, profile=CalendarProfile.NATIONAL
    ).exists():
        return False

    date_key = day.isoformat()
    calendars = (
        MinistryCalendarSync.objects.filter(key="NATIONAL")
        .values_list("snapshot__calendars", flat=True)
        .first()
    )
    current = _current_calendar(calendars, date_key)
    if current is not None:
        if current["status"] == "READY":
            return _is_non_teaching_day(current, date_key)
        if current["status"] == "INCOMPLETE" and _is_non_teaching_day(current, date_key):
            return True

    applied = (
        AcademicYear.objects.filter(
            school=school, start_date__lte=day, ministry_snapshot__isnull=False
        )
        .order_by("-start_date", "-id")
        .values_list("ministry_snapshot__calendars", flat=True)
        .first()
    )
    fallback = _current_calendar(applied, date_key)
    if fallback is None or fallback["status"] != "READY":
        return False
    if current and current["dates"]["year_start"] != fallback["dates"]["year_start"]:
        return False
    return _is_non_teaching_day(fallback, date_key)
