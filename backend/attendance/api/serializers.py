"""‏Serializers الحضور — serializer-first (قاعدة OPENAPI.md من المرحلة 5)."""

from datetime import datetime

from rest_framework import serializers

from attendance.models import AttendanceMarkStatus, AttendanceSession

# ---- الإدخال ----


class StartSessionSerializer(serializers.Serializer):
    section_id = serializers.IntegerField(min_value=1)
    source = serializers.ChoiceField(
        choices=["SECTION_LIST", "QR", "DIRECT_LINK"],
        default="DIRECT_LINK",
    )
    # Optional for older clients; the web client binds start to its displayed preview.
    expected_date = serializers.DateField(required=False)
    expected_period_sequence = serializers.IntegerField(min_value=1, max_value=99, required=False)

    def validate(self, attrs):
        if ("expected_date" in attrs) != ("expected_period_sequence" in attrs):
            raise serializers.ValidationError("يجب إرسال تاريخ المعاينة وحصتها معًا.")
        return attrs


class ClassRegisterQuerySerializer(serializers.Serializer):
    date = serializers.DateField(required=False)


class ClassRegisterSectionSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()
    grade_name = serializers.CharField()
    department = serializers.CharField(allow_blank=True)


class ClassRegisterPeriodSerializer(serializers.Serializer):
    sequence = serializers.IntegerField()
    name = serializers.CharField()
    start_time = serializers.CharField(allow_null=True)
    end_time = serializers.CharField(allow_null=True)
    status = serializers.ChoiceField(
        choices=["SUBMITTED", "IN_PROGRESS", "NOT_RECORDED", "UPCOMING"]
    )
    session_id = serializers.IntegerField(allow_null=True)
    session_updated_at = serializers.DateTimeField(allow_null=True)
    can_prepare = serializers.BooleanField()


class ClassRegisterStudentSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    full_name = serializers.CharField()
    absences = serializers.DictField(child=serializers.ChoiceField(choices=["ABSENT", "EXCUSED"]))


class ClassRegisterSerializer(serializers.Serializer):
    date = serializers.DateField()
    today = serializers.DateField()
    school_name = serializers.CharField()
    section = ClassRegisterSectionSerializer()
    schedule_status = serializers.ChoiceField(
        choices=["SCHEDULED", "NON_SCHOOL_DAY", "UNKNOWN"]
    )
    periods = ClassRegisterPeriodSerializer(many=True)
    students = ClassRegisterStudentSerializer(many=True)


class AdministrativePeriodSerializer(serializers.Serializer):
    date = serializers.DateField()
    period_sequence = serializers.IntegerField(min_value=1, max_value=99)


class AdministrativeStartSerializer(AdministrativePeriodSerializer, StartSessionSerializer):
    pass


class MarkInputSerializer(serializers.Serializer):
    student_id = serializers.IntegerField(min_value=1)
    # التحضير الصفي ثنائي فقط: الحاضر لا يرسل كسجل، والغائب هو الاستثناء الوحيد.
    status = serializers.ChoiceField(
        choices=[AttendanceMarkStatus.ABSENT],
        error_messages={
            "invalid_choice": (
                "خيارات التحضير هي حاضر أو غائب فقط؛ لا يسجل تأخر داخل الحصة."
            )
        },
    )


class SubmitSessionSerializer(serializers.Serializer):
    marks = MarkInputSerializer(many=True)


class AdministrativeSubmitSerializer(SubmitSessionSerializer):
    reason = serializers.CharField(max_length=300, trim_whitespace=True, allow_blank=False)


class EditSessionSerializer(SubmitSessionSerializer):
    expected_updated_at = serializers.DateTimeField()
    reason = serializers.CharField(max_length=300, required=False, allow_blank=True, default="")


class CorrectStudentAttendanceSerializer(serializers.Serializer):
    expected_updated_at = serializers.DateTimeField()
    status = serializers.ChoiceField(choices=["PRESENT", AttendanceMarkStatus.ABSENT])
    reason = serializers.CharField(max_length=300, trim_whitespace=True, allow_blank=False)


class CorrectStudentAttendanceResponseSerializer(serializers.Serializer):
    student_id = serializers.IntegerField()
    session_id = serializers.IntegerField()
    status = serializers.ChoiceField(choices=["PRESENT", AttendanceMarkStatus.ABSENT])


class RepairDailyAttendanceSummarySerializer(serializers.Serializer):
    student_id = serializers.IntegerField(min_value=1)
    date = serializers.DateField()


class RepairDailyAttendanceSummaryResponseSerializer(serializers.Serializer):
    student_id = serializers.IntegerField()
    date = serializers.DateField()
    section_id = serializers.IntegerField()
    absence_status = serializers.CharField()
    submitted_periods = serializers.IntegerField()
    absent_periods = serializers.IntegerField()
    present_periods = serializers.IntegerField()


class QrResolveSerializer(serializers.Serializer):
    token = serializers.CharField(max_length=64)


# ---- الإخراج ----


class PeriodSerializer(serializers.Serializer):
    sequence = serializers.IntegerField()
    name = serializers.CharField()
    start_time = serializers.CharField()
    end_time = serializers.CharField()
    timezone = serializers.CharField()


class CurrentPeriodResponseSerializer(serializers.Serializer):
    period = PeriodSerializer(allow_null=True)
    date = serializers.DateField()


class AttendanceSectionSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()
    grade_id = serializers.IntegerField(required=False)
    grade_name = serializers.CharField()
    department = serializers.CharField(allow_blank=True)
    students_count = serializers.IntegerField()


class PendingSectionSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()
    grade_name = serializers.CharField()
    department = serializers.CharField(allow_blank=True)


class PendingSessionSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    attendance_date = serializers.DateField()
    section = PendingSectionSerializer()
    period = PeriodSerializer()
    started_at = serializers.DateTimeField()


class RosterStudentSerializer(serializers.Serializer):
    student_id = serializers.IntegerField()
    full_name = serializers.CharField()
    national_id_masked = serializers.CharField()
    custody_review_required = serializers.BooleanField(required=False)


class MarkSerializer(serializers.Serializer):
    student_id = serializers.IntegerField()
    status = serializers.CharField()


class SessionSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    updated_at = serializers.DateTimeField()
    status = serializers.CharField()
    attendance_date = serializers.DateField()
    section = AttendanceSectionSerializer()
    period = PeriodSerializer(source="bell_period_snapshot")
    submitted_by = serializers.CharField(allow_null=True)
    submitted_at = serializers.DateTimeField(allow_null=True)
    can_edit = serializers.BooleanField()
    edit_deadline = serializers.DateTimeField(allow_null=True)
    roster = RosterStudentSerializer(many=True)
    marks = MarkSerializer(many=True)


class AttendancePreviewSerializer(serializers.Serializer):
    attendance_date = serializers.DateField()
    section = AttendanceSectionSerializer()
    period = PeriodSerializer()
    session = SessionSerializer(allow_null=True)


class QrInfoSerializer(serializers.Serializer):
    section_id = serializers.IntegerField()
    section_name = serializers.CharField()
    grade_name = serializers.CharField()
    department = serializers.CharField(allow_blank=True)
    token = serializers.CharField()
    url_path = serializers.CharField()


# ---- التحليلات (م8) — بلا PII طلاب: لا هوية ولا جوال ولي أمر ----


class MultiPeriodRequestSerializer(serializers.Serializer):
    date = serializers.DateField()
    period_sequences = serializers.ListField(
        child=serializers.IntegerField(min_value=1, max_value=99),
        min_length=1,
        max_length=20,
    )
    match = serializers.ChoiceField(choices=["ALL_ABSENT", "ANY_ABSENT"], default="ALL_ABSENT")
    grade_id = serializers.IntegerField(required=False, allow_null=True)
    section_id = serializers.IntegerField(required=False, allow_null=True)
    page = serializers.IntegerField(min_value=1, default=1)
    page_size = serializers.ChoiceField(choices=[25, 50, 100], default=25)


class PeriodStatusSerializer(serializers.Serializer):
    sequence = serializers.IntegerField()
    status = serializers.ChoiceField(choices=["ABSENT", "PRESENT"])


class AnalyticsStudentSerializer(serializers.Serializer):
    student_id = serializers.IntegerField()
    full_name = serializers.CharField()
    grade_name = serializers.CharField()
    section_name = serializers.CharField()
    department = serializers.CharField(allow_blank=True)
    period_statuses = PeriodStatusSerializer(many=True)
    # مؤشر بصمة الدخول (م8.5) — للمراجعة، لا يغير نتيجة الغياب
    morning_arrival = serializers.CharField(allow_null=True, required=False)


class IncompleteSectionSerializer(serializers.Serializer):
    section_id = serializers.IntegerField()
    section_name = serializers.CharField()
    grade_name = serializers.CharField()
    department = serializers.CharField(allow_blank=True)
    missing_sequences = serializers.ListField(child=serializers.IntegerField())
    reason = serializers.CharField()


class PeriodNameSerializer(serializers.Serializer):
    sequence = serializers.IntegerField()
    name = serializers.CharField()


class MultiPeriodSummarySerializer(serializers.Serializer):
    matching_students = serializers.IntegerField()
    complete_sections = serializers.IntegerField()
    incomplete_sections = serializers.IntegerField()


class MultiPeriodResponseSerializer(serializers.Serializer):
    date = serializers.DateField()
    periods = PeriodNameSerializer(many=True)
    match = serializers.CharField()
    summary = MultiPeriodSummarySerializer()
    students = AnalyticsStudentSerializer(many=True)
    incomplete_sections = IncompleteSectionSerializer(many=True)
    day_periods = PeriodNameSerializer(many=True)
    page = serializers.IntegerField()
    page_size = serializers.IntegerField()
    total_students = serializers.IntegerField()


class DailySummaryKpisSerializer(serializers.Serializer):
    total_students = serializers.IntegerField()
    complete_students = serializers.IntegerField()
    incomplete_students = serializers.IntegerField()
    present_students = serializers.IntegerField()
    absent_students = serializers.IntegerField()
    full_absent = serializers.IntegerField()
    partial_absent = serializers.IntegerField()
    no_absence = serializers.IntegerField()
    undetermined = serializers.IntegerField()


class DailyStudentSerializer(serializers.Serializer):
    student_id = serializers.IntegerField()
    full_name = serializers.CharField()
    grade_name = serializers.CharField()
    section_name = serializers.CharField()
    department = serializers.CharField(allow_blank=True)
    absent_periods = serializers.IntegerField()
    submitted_periods = serializers.IntegerField()
    expected_periods = serializers.IntegerField()
    unrecorded_reason = serializers.CharField(required=False)


class DailyCurrentScopeSerializer(serializers.Serializer):
    roster_students = serializers.IntegerField()
    total_students = serializers.IntegerField()
    excluded_students = serializers.IntegerField()
    inactive_assignment_students = serializers.IntegerField()
    awaiting_preparation_students = serializers.IntegerField()
    missing_summary_students = serializers.IntegerField()


class DailyResponseSerializer(serializers.Serializer):
    date = serializers.DateField()
    is_school_day = serializers.BooleanField()
    expected_periods = serializers.IntegerField()
    day_periods = PeriodNameSerializer(many=True)
    summary = DailySummaryKpisSerializer()
    current_scope = DailyCurrentScopeSerializer(allow_null=True)
    students = DailyStudentSerializer(many=True)
    page = serializers.IntegerField()
    page_size = serializers.IntegerField()
    total_students_filtered = serializers.IntegerField()


# ---- لوحة المتابعة (م7) — إخراج فقط، الاشتقاق كله في selectors/monitoring ----


class MonitoringAlertSerializer(serializers.Serializer):
    minutes = serializers.IntegerField()
    alert_at = serializers.CharField()


class MonitoringSummarySerializer(serializers.Serializer):
    total = serializers.IntegerField()
    submitted = serializers.IntegerField()
    in_progress = serializers.IntegerField()
    not_started = serializers.IntegerField()
    overdue_total = serializers.IntegerField()
    overdue_submitted = serializers.IntegerField()
    overdue_in_progress = serializers.IntegerField()
    overdue_not_started = serializers.IntegerField()


class MonitoringSectionSerializer(serializers.Serializer):
    section_id = serializers.IntegerField()
    section_name = serializers.CharField()
    grade_id = serializers.IntegerField()
    grade_name = serializers.CharField()
    department = serializers.CharField(allow_blank=True)
    students_count = serializers.IntegerField()
    attendance_status = serializers.ChoiceField(
        choices=["SUBMITTED", "IN_PROGRESS", "NOT_STARTED"]
    )
    timeliness_status = serializers.ChoiceField(choices=["ON_TIME", "OVERDUE"])
    started_at = serializers.CharField(allow_null=True)
    submitted_at = serializers.CharField(allow_null=True)
    minutes_overdue = serializers.IntegerField(allow_null=True)
    teacher_name = serializers.CharField(allow_null=True)
    session_id = serializers.IntegerField(allow_null=True)


class MonitoringResponseSerializer(serializers.Serializer):
    school_time = serializers.DateTimeField()
    date = serializers.DateField()
    period = PeriodSerializer(allow_null=True)
    alert = MonitoringAlertSerializer(allow_null=True)
    summary = MonitoringSummarySerializer(allow_null=True)
    sections = MonitoringSectionSerializer(many=True)


class PreparationSummarySerializer(serializers.Serializer):
    total = serializers.IntegerField()
    submitted = serializers.IntegerField()
    in_progress = serializers.IntegerField()
    not_started = serializers.IntegerField()
    incomplete = serializers.IntegerField()
    overdue = serializers.IntegerField()


class PreparationPeriodSerializer(PeriodSerializer):
    state = serializers.ChoiceField(choices=["CURRENT", "ENDED", "UPCOMING"])
    summary = PreparationSummarySerializer(allow_null=True)
    sections = MonitoringSectionSerializer(many=True)


class PreparationTodaySerializer(serializers.Serializer):
    date = serializers.DateField()
    school_time = serializers.DateTimeField()
    is_school_day = serializers.BooleanField()
    periods = PreparationPeriodSerializer(many=True)


def serialize_session(
    session: AttendanceSession,
    roster: list[dict],
    *,
    can_edit: bool,
    edit_deadline: datetime | None,
) -> dict:
    from students.models import Student

    custody_students = set(
        Student.objects.filter(
            school_id=session.school_id,
            id__in=[row["student_id"] for row in roster],
            custody_revision__gt=0,
        ).values_list("id", flat=True)
    )
    submitter = None
    if session.submitted_by_membership_id:
        profile = getattr(session.submitted_by_membership, "staff_profile", None)
        submitter = (
            profile.display_name
            if profile
            else session.submitted_by_membership.user.display_name
        )
    snapshot = session.bell_period_snapshot
    return {
        "id": session.id,
        "updated_at": session.updated_at.isoformat(),
        "status": session.status,
        "attendance_date": session.attendance_date.isoformat(),
        "section": {
            "id": session.section.id,
            "name": session.section.name,
            "grade_name": session.section.grade.name,
            "department": session.section.department,
            "students_count": len(roster),
        },
        "period": {
            "sequence": snapshot["sequence"],
            "name": snapshot["name"],
            "start_time": snapshot["start_time"],
            "end_time": snapshot["end_time"],
            "timezone": snapshot["timezone"],
        },
        "submitted_by": submitter,
        "submitted_at": session.submitted_at.isoformat() if session.submitted_at else None,
        "can_edit": can_edit,
        "edit_deadline": edit_deadline.isoformat() if edit_deadline else None,
        "roster": [
            {**row, "custody_review_required": True}
            if row["student_id"] in custody_students
            else row
            for row in roster
        ],
        "marks": [
            {
                "student_id": m.student_id,
                "status": m.status,
            }
            for m in session.marks.all()
        ],
    }
