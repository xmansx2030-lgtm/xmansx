"""واجهات الحضور — TEACHER أساسًا، والتصحيح الإداري للوكيل/المدير.

حالة التعديل المعروضة مشتقة من مهلة التصحيح التي تفرضها الخدمة.
"""

from django.conf import settings
from django.shortcuts import get_object_or_404
from django.utils import timezone as dj_timezone
from drf_spectacular.utils import extend_schema
from rest_framework import status as http_status
from rest_framework.request import Request
from rest_framework.response import Response

from attendance.api.serializers import (
    AdministrativePeriodSerializer,
    AdministrativeStartSerializer,
    AdministrativeSubmitSerializer,
    AttendancePreviewSerializer,
    AttendanceSectionSerializer,
    ClassRegisterQuerySerializer,
    ClassRegisterSerializer,
    CorrectStudentAttendanceResponseSerializer,
    CorrectStudentAttendanceSerializer,
    CurrentPeriodResponseSerializer,
    DailyResponseSerializer,
    EditSessionSerializer,
    MonitoringResponseSerializer,
    MultiPeriodRequestSerializer,
    MultiPeriodResponseSerializer,
    PendingSessionSerializer,
    PreparationTodaySerializer,
    QrInfoSerializer,
    QrResolveSerializer,
    RepairDailyAttendanceSummaryResponseSerializer,
    RepairDailyAttendanceSummarySerializer,
    SessionSerializer,
    StartSessionSerializer,
    SubmitSessionSerializer,
    serialize_session,
)
from attendance.models import AttendanceSession, AttendanceSessionStatus
from attendance.selectors.monitoring import get_current_section_attendance_statuses
from attendance.services import qr as qr_service
from attendance.services import sessions as sessions_service
from attendance.services.periods import get_current_attendance_period, school_now
from common.errors import ApiError
from memberships.api_base import SchoolScopedAPIView
from memberships.models import SchoolRole
from school_dashboard.cache import build_key, cached
from schools.services.settings import get_or_create_settings
from students.models import EnrollmentStatus, Section, Student

TEACHER_ROLES = (SchoolRole.TEACHER,)
ATTENDANCE_ROLES = (
    SchoolRole.TEACHER, SchoolRole.VICE_PRINCIPAL, SchoolRole.SCHOOL_MANAGER,
)
MANAGER_ONLY = (SchoolRole.SCHOOL_MANAGER,)


def _current_period_payload(school) -> dict:
    period, local_date = get_current_attendance_period(school)
    payload = None
    if period is not None:
        settings_obj = get_or_create_settings(school=school)
        payload = {
            "sequence": period.sequence,
            "name": period.name,
            "start_time": period.start_time.strftime("%H:%M"),
            "end_time": period.end_time.strftime("%H:%M"),
            "timezone": settings_obj.timezone,
        }
    return {"period": payload, "date": local_date.isoformat()}


def _teacher_membership(request: Request):
    """التحضير بصفة معلم — COUNSELOR وحده لا يحضّر."""
    if SchoolRole.TEACHER not in request.school_roles:
        raise ApiError(
            "ATTENDANCE_PERMISSION_DENIED",
            "تسجيل الحضور متاح للمعلمين فقط.",
            status_code=403,
        )
    return request.membership


def _session_payload(session: AttendanceSession, roster: list[dict], request: Request) -> dict:
    edit_deadline = None
    can_edit = session.status != AttendanceSessionStatus.SUBMITTED or bool(
        sessions_service.ADMIN_CORRECTION_ROLES.intersection(request.school_roles)
    )
    if not can_edit and session.submitted_by_membership_id == request.membership.id:
        edit_deadline = sessions_service.teacher_edit_deadline(session, school=request.school)
        can_edit = dj_timezone.now() <= edit_deadline
    return serialize_session(session, roster, can_edit=can_edit, edit_deadline=edit_deadline)


class CurrentPeriodView(SchoolScopedAPIView):
    read_roles = ATTENDANCE_ROLES
    write_roles = ATTENDANCE_ROLES

    @extend_schema(responses=CurrentPeriodResponseSerializer)
    def get(self, request: Request) -> Response:
        ttl = settings.ATTENDANCE_CURRENT_PERIOD_CACHE_TTL
        key = build_key(
            school_id=request.school.id,
            section="attendance-current-period",
            parts={},
        )
        payload = cached(
            key=key,
            ttl=ttl,
            stale_grace_seconds=ttl,
            builder=lambda: _current_period_payload(request.school),
        )
        return Response(payload)


class AttendanceSectionsView(SchoolScopedAPIView):
    """الفصول النشطة في المدرسة الحالية فقط — للمعلم (بخلاف قوائم الإدارة)."""

    read_roles = ATTENDANCE_ROLES
    write_roles = ATTENDANCE_ROLES

    @extend_schema(responses=AttendanceSectionSerializer(many=True))
    def get(self, request: Request) -> Response:
        from django.db.models import Count, Q

        sections = (
            Section.objects.filter(school=request.school, is_active=True)
            .select_related("grade")
            .annotate(
                students_count=Count(
                    "enrollments",
                    filter=Q(
                        enrollments__status=EnrollmentStatus.ACTIVE,
                        enrollments__student__status="ACTIVE",
                    ),
                )
            )
            .order_by("grade__sequence", "code")
        )
        return Response(
            [
                {
                    "id": s.id,
                    "name": s.name,
                    "grade_id": s.grade_id,
                    "grade_name": s.grade.name,
                    "department": s.department,
                    "students_count": s.students_count,
                }
                for s in sections
            ]
        )


def _attendance_section_for_teacher(request: Request, section_id: int) -> Section:
    """يعزل الفصل النشط بالمدرسة؛ الاختيار متاح عبر القائمة أو QR."""

    return get_object_or_404(
        Section.objects.filter(school=request.school, is_active=True).select_related("grade"),
        id=section_id,
    )


class AttendanceSectionPreviewView(SchoolScopedAPIView):
    """معاينة قراءة فقط؛ لا تنشئ AttendanceSession ولا تسجل بدءًا."""

    read_roles = TEACHER_ROLES
    write_roles = TEACHER_ROLES

    def _period_context(self, request):
        _teacher_membership(request)
        period, local_date = get_current_attendance_period(request.school)
        if period is None:
            raise ApiError(
                "NO_CURRENT_ATTENDANCE_PERIOD",
                "لا توجد حصة دراسية نشطة في الوقت الحالي.", status_code=409,
            )
        settings_obj = get_or_create_settings(school=request.school)
        return {
            "sequence": period.sequence, "name": period.name,
            "start_time": period.start_time.strftime("%H:%M"),
            "end_time": period.end_time.strftime("%H:%M"), "timezone": settings_obj.timezone,
        }, local_date

    @extend_schema(responses=AttendancePreviewSerializer)
    def get(self, request: Request, section_id: int) -> Response:
        section = _attendance_section_for_teacher(request, section_id)
        period, local_date = self._period_context(request)
        year = sessions_service._active_year(request.school)
        existing = AttendanceSession.objects.filter(
            school=request.school,
            section=section,
            attendance_date=local_date,
            period_sequence=period["sequence"],
        ).first()
        serialized = None
        if existing is not None:
            roster = sessions_service.get_roster(
                school=request.school,
                section=section,
                academic_year=year,
            )
            existing = _load_session(request, existing.id)
            serialized = _session_payload(existing, roster, request)
            students_count = len(roster)
        else:
            students_count = section.enrollments.filter(
                academic_year=year,
                status=EnrollmentStatus.ACTIVE,
                student__status="ACTIVE",
            ).count()

        return Response(
            {
                "attendance_date": local_date.isoformat(),
                "section": {
                    "id": section.id,
                    "name": section.name,
                    "grade_id": section.grade_id,
                    "grade_name": section.grade.name,
                    "department": section.department,
                    "students_count": students_count,
                },
                "period": period,
                "session": serialized,
            }
        )


class AdministrativePreviewView(AttendanceSectionPreviewView):
    read_roles = (SchoolRole.SCHOOL_MANAGER, SchoolRole.VICE_PRINCIPAL)

    @extend_schema(
        parameters=[AdministrativePeriodSerializer], responses=AttendancePreviewSerializer,
    )
    def get(self, request, section_id):
        return super().get(request, section_id)

    def _period_context(self, request):
        from attendance.services.admin_preparation import resolve_today_period

        serializer = AdministrativePeriodSerializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        target_date = serializer.validated_data["date"]
        snapshot = resolve_today_period(
            school=request.school, attendance_date=target_date,
            period_sequence=serializer.validated_data["period_sequence"],
        )
        return snapshot, target_date


class AdministrativeStartView(SchoolScopedAPIView):
    write_roles = (SchoolRole.SCHOOL_MANAGER, SchoolRole.VICE_PRINCIPAL)

    @extend_schema(request=AdministrativeStartSerializer, responses=SessionSerializer)
    def post(self, request):
        serializer = AdministrativeStartSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        section = _attendance_section_for_teacher(request, data["section_id"])
        year = sessions_service._active_year(request.school)
        if not sessions_service.get_roster(
            school=request.school, section=section, academic_year=year,
        ):
            raise ApiError("ATTENDANCE_EMPTY_SECTION", "لا يوجد طلاب نشطون لتحضير هذا الفصل.")
        session, roster, resumed = sessions_service.start_session(
            school=request.school, membership=request.membership, section=section,
            source="ADMIN_DASHBOARD", attendance_date=data["date"],
            period_sequence=data["period_sequence"], request=request,
        )
        session = _load_session(request, session.id)
        return Response(
            _session_payload(session, roster, request),
            status=http_status.HTTP_200_OK if resumed else http_status.HTTP_201_CREATED,
        )


class StartSessionView(SchoolScopedAPIView):
    read_roles = TEACHER_ROLES
    write_roles = TEACHER_ROLES

    @extend_schema(request=StartSessionSerializer, responses=SessionSerializer)
    def post(self, request: Request) -> Response:
        membership = _teacher_membership(request)
        serializer = StartSessionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        section = _attendance_section_for_teacher(
            request, serializer.validated_data["section_id"]
        )
        session, roster, resumed = sessions_service.start_session(
            school=request.school,
            membership=membership,
            section=section,
            source=serializer.validated_data["source"],
            expected_date=serializer.validated_data.get("expected_date"),
            expected_period_sequence=serializer.validated_data.get("expected_period_sequence"),
            request=request,
        )
        session = _load_session(request, session.id)
        return Response(
            _session_payload(session, roster, request),
            status=http_status.HTTP_200_OK if resumed else http_status.HTTP_201_CREATED,
        )


class PendingSessionsView(SchoolScopedAPIView):
    """Own unfinished sessions for the school-local day, even after the period ends."""

    read_roles = TEACHER_ROLES
    write_roles = TEACHER_ROLES

    @extend_schema(responses=PendingSessionSerializer(many=True))
    def get(self, request: Request) -> Response:
        membership = _teacher_membership(request)
        today = school_now(request.school).date()
        sessions = AttendanceSession.objects.filter(
            school=request.school, started_by_membership=membership,
            attendance_date=today, status=AttendanceSessionStatus.IN_PROGRESS,
            section__is_active=True,
        ).select_related("section__grade").order_by("period_sequence", "started_at", "id")
        return Response([
            {
                "id": session.id,
                "attendance_date": session.attendance_date.isoformat(),
                "section": {
                    "id": session.section_id, "name": session.section.name,
                    "grade_name": session.section.grade.name,
                    "department": session.section.department,
                },
                "period": {
                    key: session.bell_period_snapshot[key]
                    for key in ("sequence", "name", "start_time", "end_time", "timezone")
                },
                "started_at": session.started_at.isoformat(),
            }
            for session in sessions
        ])


def _load_session(request: Request, session_id: int) -> AttendanceSession:
    return get_object_or_404(
        AttendanceSession.objects.select_related(
            "section__grade", "submitted_by_membership__user",
            "submitted_by_membership__staff_profile", "academic_year",
        ).prefetch_related("marks"),
        id=session_id,
        school=request.school,
    )


class SessionDetailView(SchoolScopedAPIView):
    read_roles = ATTENDANCE_ROLES
    write_roles = ATTENDANCE_ROLES

    @extend_schema(responses=SessionSerializer)
    def get(self, request: Request, session_id: int) -> Response:
        session = _load_session(request, session_id)
        roster = sessions_service.get_roster(
            school=request.school,
            section=session.section,
            academic_year=session.academic_year,
        )
        return Response(
            _session_payload(session, roster, request)
        )

    @extend_schema(request=EditSessionSerializer, responses=SessionSerializer)
    def patch(self, request: Request, session_id: int) -> Response:
        serializer = EditSessionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        get_object_or_404(AttendanceSession, id=session_id, school=request.school)
        sessions_service.edit_session(
            session_id=session_id,
            school=request.school,
            membership=request.membership,
            roles=request.school_roles,
            expected_updated_at=serializer.validated_data["expected_updated_at"],
            marks=serializer.validated_data["marks"],
            reason=serializer.validated_data.get("reason", ""),
            request=request,
        )
        session = _load_session(request, session_id)
        roster = sessions_service.get_roster(
            school=request.school,
            section=session.section,
            academic_year=session.academic_year,
        )
        return Response(
            _session_payload(session, roster, request)
        )


class StudentAttendanceCorrectionView(SchoolScopedAPIView):
    write_roles = (SchoolRole.VICE_PRINCIPAL, SchoolRole.SCHOOL_MANAGER)

    @extend_schema(
        request=CorrectStudentAttendanceSerializer,
        responses=CorrectStudentAttendanceResponseSerializer,
    )
    def patch(self, request: Request, session_id: int, student_id: int) -> Response:
        serializer = CorrectStudentAttendanceSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        get_object_or_404(AttendanceSession, id=session_id, school=request.school)
        get_object_or_404(Student, id=student_id, school=request.school)
        result = sessions_service.correct_student_attendance(
            session_id=session_id,
            student_id=student_id,
            school=request.school,
            membership=request.membership,
            status=serializer.validated_data["status"],
            expected_updated_at=serializer.validated_data["expected_updated_at"],
            reason=serializer.validated_data["reason"],
            request=request,
        )
        return Response(result)


class AdministrativeSubmitView(SchoolScopedAPIView):
    write_roles = (SchoolRole.SCHOOL_MANAGER, SchoolRole.VICE_PRINCIPAL)

    @extend_schema(request=AdministrativeSubmitSerializer, responses=SessionSerializer)
    def post(self, request, session_id):
        from attendance.services.admin_preparation import resolve_today_period

        serializer = AdministrativeSubmitSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        session = _load_session(request, session_id)
        resolve_today_period(
            school=request.school, attendance_date=session.attendance_date,
            period_sequence=session.period_sequence,
        )
        sessions_service.submit_session(
            session_id=session.id, school=request.school, membership=request.membership,
            marks=serializer.validated_data["marks"], request=request,
            administrative_reason=serializer.validated_data["reason"],
        )
        session = _load_session(request, session.id)
        roster = sessions_service.get_roster(
            school=request.school, section=session.section, academic_year=session.academic_year,
        )
        return Response(_session_payload(session, roster, request))


class SubmitSessionView(SchoolScopedAPIView):
    read_roles = TEACHER_ROLES
    write_roles = TEACHER_ROLES

    @extend_schema(request=SubmitSessionSerializer, responses=SessionSerializer)
    def post(self, request: Request, session_id: int) -> Response:
        membership = _teacher_membership(request)
        serializer = SubmitSessionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        # التحقق من الانتماء للمدرسة قبل الخدمة (404 للأجنبي)
        get_object_or_404(AttendanceSession, id=session_id, school=request.school)
        sessions_service.submit_session(
            session_id=session_id,
            school=request.school,
            membership=membership,
            marks=serializer.validated_data["marks"],
            request=request,
        )
        session = _load_session(request, session_id)
        roster = sessions_service.get_roster(
            school=request.school,
            section=session.section,
            academic_year=session.academic_year,
        )
        return Response(
            _session_payload(session, roster, request)
        )


class QrResolveView(SchoolScopedAPIView):
    """‏QR يحدد الفصل فقط — الصلاحية من الجلسة والعضوية والدور، لا من الرمز."""

    read_roles = TEACHER_ROLES
    write_roles = TEACHER_ROLES

    @extend_schema(request=QrResolveSerializer, responses=AttendanceSectionSerializer)
    def post(self, request: Request) -> Response:
        _teacher_membership(request)
        serializer = QrResolveSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        section = qr_service.resolve_qr_token(
            school=request.school, token=serializer.validated_data["token"]
        )
        return Response(
            {
                "id": section.id,
                "name": section.name,
                "grade_name": section.grade.name,
                "department": section.department,
                "students_count": section.enrollments.filter(
                    status=EnrollmentStatus.ACTIVE
                ).count(),
            }
        )


class SectionQrView(SchoolScopedAPIView):
    """إدارة QR الفصل — للمدير: توليد/عرض/تجديد (القديم يبطل فورًا)."""

    read_roles = MANAGER_ONLY
    write_roles = MANAGER_ONLY

    @extend_schema(responses=QrInfoSerializer)
    def get(self, request: Request, section_id: int) -> Response:
        section = get_object_or_404(
            Section.objects.select_related("grade"), id=section_id, school=request.school
        )
        token = qr_service.ensure_qr_token(
            section=section, actor=request.user, request=request
        )
        return Response(_qr_payload(section, token))

    @extend_schema(request=None, responses=QrInfoSerializer)
    def post(self, request: Request, section_id: int) -> Response:
        section = get_object_or_404(
            Section.objects.select_related("grade"), id=section_id, school=request.school
        )
        token = qr_service.rotate_qr_token(
            section=section, actor=request.user, request=request
        )
        return Response(_qr_payload(section, token))


MONITORING_ROLES = (SchoolRole.SCHOOL_MANAGER, SchoolRole.VICE_PRINCIPAL)


class ClassRegisterView(SchoolScopedAPIView):
    read_roles = MONITORING_ROLES

    @extend_schema(parameters=[ClassRegisterQuerySerializer], responses=ClassRegisterSerializer)
    def get(self, request, section_id):
        from attendance.selectors.class_register import get_class_register

        query = ClassRegisterQuerySerializer(data=request.query_params)
        query.is_valid(raise_exception=True)
        now = school_now(request.school)
        attendance_date = query.validated_data.get("date", now.date())
        if attendance_date > now.date():
            raise ApiError("VALIDATION_ERROR", "اختر تاريخ اليوم أو يومًا سابقًا.")
        section = get_object_or_404(
            Section.objects.select_related("grade"), school=request.school, id=section_id,
        )
        result = get_class_register(
            school=request.school, section=section, attendance_date=attendance_date, now=now,
        )
        return Response(ClassRegisterSerializer(result).data)


class PreparationTodayView(SchoolScopedAPIView):
    read_roles = MONITORING_ROLES

    @extend_schema(responses=PreparationTodaySerializer)
    def get(self, request):
        from attendance.selectors.preparation import get_today_preparation

        ttl = settings.ATTENDANCE_MONITORING_CACHE_TTL
        key = build_key(
            school_id=request.school.id, section="attendance-preparation-today",
            parts={"date": school_now(request.school).date().isoformat()},
        )
        return Response(cached(
            key=key, ttl=ttl, stale_grace_seconds=ttl,
            builder=lambda: get_today_preparation(school=request.school),
        ))


def _parse_date(value: str | None):
    from datetime import date as date_cls

    if not value:
        return None
    try:
        return date_cls.fromisoformat(value)
    except ValueError:
        raise ApiError("VALIDATION_ERROR", "صيغة التاريخ غير صحيحة (YYYY-MM-DD).") from None


class PeriodAnalyticsView(SchoolScopedAPIView):
    """الغائبون عن حصة محددة — يفوض للتقرير متعدد الحصص بحصة واحدة (منطق واحد)."""

    read_roles = MONITORING_ROLES
    write_roles = MONITORING_ROLES

    @extend_schema(responses=MultiPeriodResponseSerializer)
    def get(self, request: Request) -> Response:
        from attendance.selectors.analytics import get_multi_period_report
        from attendance.services.periods import school_now

        target_date = _parse_date(request.query_params.get("date"))
        if target_date is None:
            target_date = school_now(request.school).date()
        try:
            sequence = int(request.query_params.get("period", ""))
        except ValueError:
            raise ApiError("INVALID_PERIOD_SELECTION", "حدد رقم الحصة.") from None
        payload = get_multi_period_report(
            school=request.school,
            attendance_date=target_date,
            sequences=[sequence],
            match="ALL_ABSENT",
            grade_id=_int_or_none(request.query_params.get("grade")),
            section_id=_int_or_none(request.query_params.get("section")),
            page=_int_or_none(request.query_params.get("page")) or 1,
            page_size=_int_or_none(request.query_params.get("page_size")) or 25,
        )
        return Response(payload)


def _int_or_none(value: str | None) -> int | None:
    if not value:
        return None
    try:
        return int(value)
    except ValueError:
        raise ApiError("VALIDATION_ERROR", "قيمة رقمية غير صحيحة.") from None


class MultiPeriodAnalyticsView(SchoolScopedAPIView):
    """غائبو عدة حصص — ALL_ABSENT (الأساسي) أو ANY_ABSENT. لا school_id في الطلب."""

    read_roles = MONITORING_ROLES
    write_roles = MONITORING_ROLES

    @extend_schema(
        request=MultiPeriodRequestSerializer, responses=MultiPeriodResponseSerializer
    )
    def post(self, request: Request) -> Response:
        from attendance.selectors.analytics import get_multi_period_report

        serializer = MultiPeriodRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        payload = get_multi_period_report(
            school=request.school,
            attendance_date=data["date"],
            sequences=data["period_sequences"],
            match=data["match"],
            grade_id=data.get("grade_id"),
            section_id=data.get("section_id"),
            page=data["page"],
            page_size=data["page_size"],
        )
        return Response(payload)


class DailyAnalyticsView(SchoolScopedAPIView):
    read_roles = MONITORING_ROLES
    write_roles = MONITORING_ROLES

    @extend_schema(responses=DailyResponseSerializer)
    def get(self, request: Request) -> Response:
        from attendance.models import DailyAbsenceStatus
        from attendance.selectors.analytics import get_daily_report
        from attendance.services.periods import school_now

        target_date = _parse_date(request.query_params.get("date"))
        if target_date is None:
            target_date = school_now(request.school).date()
        status_filter = request.query_params.get("status") or None
        if status_filter and status_filter not in DailyAbsenceStatus.values:
            raise ApiError("VALIDATION_ERROR", "حالة غياب غير معروفة.")
        payload = get_daily_report(
            school=request.school,
            attendance_date=target_date,
            status_filter=status_filter,
            grade_id=_int_or_none(request.query_params.get("grade")),
            page=_int_or_none(request.query_params.get("page")) or 1,
            page_size=_int_or_none(request.query_params.get("page_size")) or 25,
        )
        return Response(payload)


class RepairDailyAttendanceSummaryView(SchoolScopedAPIView):
    """Repair a derived daily row; approved attendance marks remain unchanged."""

    read_roles = MONITORING_ROLES
    write_roles = MONITORING_ROLES

    @extend_schema(
        request=RepairDailyAttendanceSummarySerializer,
        responses=RepairDailyAttendanceSummaryResponseSerializer,
    )
    def post(self, request: Request) -> Response:
        from attendance.services.daily_summary import (
            repair_student_daily_attendance_summary,
        )
        from audit.models import AuditAction
        from audit.services import record_event

        serializer = RepairDailyAttendanceSummarySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        student = get_object_or_404(
            Student,
            id=data["student_id"],
            school=request.school,
        )
        result = repair_student_daily_attendance_summary(
            school=request.school,
            student=student,
            attendance_date=data["date"],
        )
        record_event(
            AuditAction.ATTENDANCE_SUMMARY_REBUILT,
            request=request,
            actor=request.user,
            school=request.school,
            target_type="Student",
            target_id=student.id,
            metadata={
                "attendance_date": result["date"],
                "section_id": result["section_id"],
            },
        )
        return Response(result)


class MonitoringCurrentView(SchoolScopedAPIView):
    """لوحة متابعة الحصة الحالية — للوكيل والمدير حصرًا (المعلم/المرشد يرفضان
    بالكود المركزي PERMISSION_DENIED — انحراف موثق كنمط المرحلة 3).

    الحالة مشتقة بالكامل في selector — لا كتابة، لا Audit لكل Poll (ضجيج ممنوع).
    """

    read_roles = (SchoolRole.SCHOOL_MANAGER, SchoolRole.VICE_PRINCIPAL)
    write_roles = (SchoolRole.SCHOOL_MANAGER, SchoolRole.VICE_PRINCIPAL)

    @extend_schema(responses=MonitoringResponseSerializer)
    def get(self, request: Request) -> Response:
        ttl = settings.ATTENDANCE_MONITORING_CACHE_TTL
        key = build_key(
            school_id=request.school.id,
            section="attendance-monitoring",
            parts={},
        )
        payload = cached(
            key=key,
            ttl=ttl,
            stale_grace_seconds=ttl,
            builder=lambda: get_current_section_attendance_statuses(school=request.school),
        )
        return Response(payload)


def _qr_payload(section: Section, token: str) -> dict:
    return {
        "section_id": section.id,
        "section_name": section.name,
        "grade_name": section.grade.name,
        "department": section.department,
        "token": token,
        "url_path": f"/qr/{token}",
    }
