"""واجهات الاستئذان: المدير والوكيل فقط، وعزل كامل حسب المدرسة النشطة."""

from django.db.models import Count, F, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.request import Request
from rest_framework.response import Response

from common.pagination import DefaultPagination
from memberships.api_base import SchoolScopedAPIView
from memberships.models import SchoolRole
from parents.routing import pickup_guardians, pickup_is_current
from student_leaves.api.serializers import (
    CancelStudentLeaveSerializer,
    CreateStudentLeaveSerializer,
    GateReleaseSerializer,
    GateStudentLeaveFilterSerializer,
    StudentLeaveFilterSerializer,
)
from student_leaves.models import (
    GateLeaveNotification,
    StudentGateRelease,
    StudentLeavePermission,
    StudentLeaveStatus,
)
from student_leaves.services import (
    cancel_student_leave,
    confirm_gate_release,
    record_student_leave,
)
from students.models import Student

LEAVE_ROLES = (SchoolRole.SCHOOL_MANAGER, SchoolRole.VICE_PRINCIPAL)
GUARD_ROLES = (SchoolRole.GATE_GUARD,)
GATE_ROLES = (*LEAVE_ROLES, *GUARD_ROLES)
WEEKDAY_LABELS = (
    "الاثنين",
    "الثلاثاء",
    "الأربعاء",
    "الخميس",
    "الجمعة",
    "السبت",
    "الأحد",
)


def _membership_name(membership) -> str | None:
    if membership is None:
        return None
    profile = getattr(membership, "staff_profile", None)
    return profile.display_name if profile else membership.user.display_name


def leave_row(leave: StudentLeavePermission) -> dict:
    release = getattr(leave, "gate_release", None)
    return {
        "id": leave.id,
        "student": {
            "id": leave.student_id,
            "full_name": leave.student.full_name,
            "student_number": leave.student.student_number,
            "national_id_masked": leave.student.national_id_masked,
        },
        "leave_date": leave.leave_date.isoformat(),
        "leave_time": leave.leave_time.strftime("%H:%M"),
        "weekday_label": WEEKDAY_LABELS[leave.leave_date.weekday()],
        "reason": leave.reason,
        "recipient_name": leave.recipient_name,
        "recipient_relationship": leave.recipient_relationship,
        "recipient_id_last4": leave.recipient_id_last4,
        "grade_name": leave.grade_name,
        "section_name": leave.section_name,
        "status": leave.status,
        "status_label": StudentLeaveStatus(leave.status).label,
        "recorded_by_name": _membership_name(leave.recorded_by_membership),
        "created_at": leave.created_at.isoformat(),
        "cancelled_by_name": _membership_name(leave.cancelled_by_membership),
        "cancelled_at": leave.cancelled_at.isoformat() if leave.cancelled_at else None,
        "cancellation_reason": leave.cancellation_reason,
        "gate_release": gate_release_row(release) if release else None,
    }


def gate_release_row(release: StudentGateRelease) -> dict:
    return {
        "released_at": release.released_at.isoformat(),
        "released_by_name": _membership_name(release.released_by_membership),
    }


def gate_leave_row(leave: StudentLeavePermission) -> dict:
    """الحد الأدنى اللازم للحارس؛ يتعمد حجب السبب والهوية الوطنية."""

    release = getattr(leave, "gate_release", None)
    managed = leave.student.guardian_pickup_managed
    pickup_available = (
        not managed or pickup_is_current(leave.student, leave.pickup_relation)
    ) and (
        not leave.student.custody_revision
        or leave.custody_revision == leave.student.custody_revision
    )
    show_recipient = release is None and pickup_available
    return {
        "id": leave.id,
        "student": {
            "id": leave.student_id,
            "full_name": leave.student.full_name,
            "student_number": leave.student.student_number,
        },
        "leave_date": leave.leave_date.isoformat(),
        "leave_time": leave.leave_time.strftime("%H:%M"),
        "grade_name": leave.grade_name,
        "section_name": leave.section_name,
        "recorded_by_name": _membership_name(leave.recorded_by_membership),
        "recipient_name": leave.recipient_name if show_recipient else "",
        "recipient_relationship": leave.recipient_relationship if show_recipient else "",
        "recipient_id_last4": leave.recipient_id_last4 if release is None and not managed else "",
        "pickup_verification_required": managed,
        "pickup_available": pickup_available,
        "gate_release": gate_release_row(release) if release else None,
    }


def _queryset(school):
    return StudentLeavePermission.objects.filter(school=school).select_related(
        "student",
        "pickup_relation__user",
        "recorded_by_membership__staff_profile",
        "recorded_by_membership__user",
        "cancelled_by_membership__staff_profile",
        "cancelled_by_membership__user",
        "gate_release__released_by_membership__staff_profile",
        "gate_release__released_by_membership__user",
    )


class StudentLeaveListView(SchoolScopedAPIView):
    read_roles = LEAVE_ROLES
    write_roles = LEAVE_ROLES

    def get(self, request: Request) -> Response:
        filters = StudentLeaveFilterSerializer(data=request.query_params)
        filters.is_valid(raise_exception=True)
        data = filters.validated_data
        queryset = _queryset(request.school)
        student_id = data.get("student")
        if student_id:
            queryset = queryset.filter(student_id=student_id)
        leave_date = data.get("date")
        if leave_date:
            queryset = queryset.filter(leave_date=leave_date)
        search = data.get("search", "").strip()
        if search:
            queryset = queryset.filter(
                Q(student__full_name__icontains=search)
                | Q(student__student_number__icontains=search)
            )

        today = timezone.localdate()
        active = Q(status=StudentLeaveStatus.ACTIVE)
        no_release = Q(gate_release__isnull=True)
        workflow_filters = {
            "pending": active & no_release & Q(leave_date=today),
            "released": active & Q(gate_release__isnull=False),
            "unconfirmed": active & no_release & Q(leave_date__lt=today),
            "cancelled": Q(status=StudentLeaveStatus.CANCELLED),
        }
        counts = queryset.aggregate(
            total=Count("id"),
            active=Count("id", filter=active),
            **{
                state: Count("id", filter=condition)
                for state, condition in workflow_filters.items()
            },
        )
        status_filter = data.get("status")
        if status_filter:
            queryset = queryset.filter(status=status_filter)
        if workflow := data.get("workflow"):
            queryset = queryset.filter(workflow_filters[workflow])

        paginator = DefaultPagination()
        page = paginator.paginate_queryset(queryset, request, view=self)
        response = paginator.get_paginated_response([leave_row(row) for row in page])
        response.data["summary"] = {key: counts[key] for key in ("total", "active", "cancelled")}
        response.data["workflow_summary"] = {key: counts[key] for key in workflow_filters}
        return response

    def post(self, request: Request) -> Response:
        serializer = CreateStudentLeaveSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        student = get_object_or_404(
            Student,
            id=data["student_id"],
            school=request.school,
        )
        leave = record_student_leave(
            school=request.school,
            membership=request.membership,
            student=student,
            leave_date=data["leave_date"],
            leave_time=data["leave_time"],
            reason=data["reason"],
            recipient_name=data["recipient_name"],
            recipient_relationship=data["recipient_relationship"],
            recipient_id_last4=data["recipient_id_last4"],
            pickup_relation_id=data.get("pickup_relation_id"),
            custody_ack_revision=data.get("custody_ack_revision"),
            request=request,
        )
        return Response(leave_row(_queryset(request.school).get(id=leave.id)), status=201)


class StudentPickupOptionsView(SchoolScopedAPIView):
    read_roles = LEAVE_ROLES
    http_method_names = ["get", "options"]

    def get(self, request, student_id):
        student = get_object_or_404(Student, id=student_id, school=request.school)
        options = (
            pickup_guardians(student).select_related("user").order_by("user__first_name", "id")
            if student.guardian_pickup_managed else ()
        )
        return Response({
            "managed": student.guardian_pickup_managed,
            "custody_revision": student.custody_revision,
            "options": [
                {"id": relation.id, "name": relation.user.display_name,
                 "relationship": "حاضنة" if relation.is_custodian else relation.relationship_type}
                for relation in options
            ],
        })


class StudentLeaveCancelView(SchoolScopedAPIView):
    read_roles = LEAVE_ROLES
    write_roles = LEAVE_ROLES
    http_method_names = ["post", "options"]

    def post(self, request: Request, leave_id: int) -> Response:
        serializer = CancelStudentLeaveSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        leave = get_object_or_404(StudentLeavePermission, id=leave_id, school=request.school)
        cancelled = cancel_student_leave(
            school=request.school,
            membership=request.membership,
            leave=leave,
            reason=serializer.validated_data["reason"],
            request=request,
        )
        return Response(leave_row(_queryset(request.school).get(id=cancelled.id)))


def _unread_gate_notifications(request: Request):
    return GateLeaveNotification.objects.filter(
        recipient_membership=request.membership,
        leave_permission__school=request.school,
        read_at__isnull=True,
    )


class GateStudentLeaveListView(SchoolScopedAPIView):
    read_roles = GATE_ROLES
    write_roles = GATE_ROLES
    http_method_names = ["get", "options"]

    def get(self, request: Request) -> Response:
        filters = GateStudentLeaveFilterSerializer(data=request.query_params)
        filters.is_valid(raise_exception=True)
        today = timezone.localdate()
        queryset = _queryset(request.school).filter(
            leave_date=today,
            status=StudentLeaveStatus.ACTIVE,
        )
        search = filters.validated_data.get("search", "").strip()
        if search:
            queryset = queryset.filter(
                Q(student__full_name__icontains=search)
                | Q(student__student_number__icontains=search)
            )
        notifications = []
        if SchoolRole.GATE_GUARD in request.school_roles:
            notifications = list(
                _unread_gate_notifications(request)
                .filter(
                    leave_permission__leave_date=today,
                    leave_permission__status=StudentLeaveStatus.ACTIVE,
                )
                .order_by("-leave_permission_id")
                .values(
                    leave_id=F("leave_permission_id"),
                    student_name=F("leave_permission__student__full_name"),
                )
            )
        rows = list(queryset.order_by("leave_time", "id"))
        pending = sum(1 for row in rows if getattr(row, "gate_release", None) is None)
        return Response(
            {
                "date": today.isoformat(),
                "summary": {
                    "total": len(rows),
                    "pending": pending,
                    "released": len(rows) - pending,
                },
                "results": [gate_leave_row(row) for row in rows],
                "unread_notifications": notifications,
            }
        )


class GateLeaveNotificationReadView(SchoolScopedAPIView):
    read_roles = GUARD_ROLES
    write_roles = GUARD_ROLES
    http_method_names = ["post", "options"]

    def post(self, request: Request, leave_id: int) -> Response:
        _unread_gate_notifications(request).filter(leave_permission_id=leave_id).update(
            read_at=timezone.now()
        )
        return Response(status=204)


class GateStudentLeaveReleaseView(SchoolScopedAPIView):
    read_roles = GATE_ROLES
    write_roles = GATE_ROLES
    http_method_names = ["post", "options"]

    def post(self, request: Request, leave_id: int) -> Response:
        serializer = GateReleaseSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        leave = get_object_or_404(StudentLeavePermission, id=leave_id, school=request.school)
        confirm_gate_release(
            school=request.school,
            membership=request.membership,
            leave=leave,
            recipient_id_last4=serializer.validated_data["recipient_id_last4"],
            request=request,
        )
        return Response(
            gate_leave_row(_queryset(request.school).get(id=leave_id)),
            status=201,
        )
