"""إنشاء الاستئذان وإلغاؤه مع سجل غير قابل للمحو وعزل مدرسي صريح."""

from secrets import compare_digest

from django.db import IntegrityError, transaction
from django.utils import timezone

from audit.models import AuditAction
from audit.services import record_event
from common.errors import ApiError
from memberships.models import MembershipStatus, SchoolMembership, SchoolRole
from parents.access import lock_parent_school
from parents.routing import pickup_guardians
from student_leaves.models import (
    GateLeaveNotification,
    StudentGateRelease,
    StudentLeavePermission,
    StudentLeaveStatus,
)
from students.models import EnrollmentStatus, Student, StudentEnrollment, StudentStatus


def _invalidate_dashboard_on_commit(school_id: int) -> None:
    from school_dashboard.cache import invalidate_school

    transaction.on_commit(lambda: invalidate_school(school_id))


@transaction.atomic
def record_student_leave(
    *,
    school,
    membership,
    student,
    leave_date,
    leave_time,
    reason: str,
    recipient_name: str = "",
    recipient_relationship: str = "",
    recipient_id_last4: str = "",
    pickup_relation_id: int | None = None,
    custody_ack_revision: int | None = None,
    request=None,
) -> StudentLeavePermission:
    if student.school_id != school.id:
        raise ApiError("NOT_FOUND", "المورد المطلوب غير موجود.", status_code=404)
    lock_parent_school(school.id)
    student = Student.objects.select_for_update().filter(school=school, id=student.id).first()
    if student is None or student.status != StudentStatus.ACTIVE or student.merged_into_id:
        raise ApiError(
            "ACTIVE_STUDENT_REQUIRED",
            "لا يمكن تسجيل استئذان لطالب غير نشط.",
            status_code=409,
        )
    today = timezone.localdate()
    if leave_date > today:
        raise ApiError(
            "FUTURE_STUDENT_LEAVE_NOT_ALLOWED",
            "لا يمكن تسجيل استئذان بتاريخ مستقبلي.",
            status_code=400,
        )
    if student.custody_revision and student.custody_revision != custody_ack_revision:
        raise ApiError(
            "CUSTODY_LEAVE_REVIEW_REQUIRED",
            "راجع تعليمات الحضانة والاستلام لهذا الطالب وأكد المراجعة قبل تسجيل الاستئذان.",
            status_code=409,
        )

    pickup_relation = None
    if student.guardian_pickup_managed:
        pickup_relation = (
            pickup_guardians(student).select_related("user").filter(id=pickup_relation_id).first()
        )
        if pickup_relation is None:
            raise ApiError(
                "PICKUP_NOT_AUTHORIZED",
                "اختر مستلمًا من قائمة المخوّلين لهذا الطالب.",
                status_code=409,
            )
        recipient_name = pickup_relation.user.display_name
        recipient_relationship = (
            "حاضنة" if pickup_relation.is_custodian else pickup_relation.relationship_type
        )
        recipient_id_last4 = pickup_relation.pickup_id_last4

    enrollment = (
        StudentEnrollment.objects.filter(
            school=school,
            student=student,
            status=EnrollmentStatus.ACTIVE,
        )
        .select_related("grade", "section", "academic_year")
        .order_by("-academic_year__start_date")
        .first()
    )
    try:
        with transaction.atomic():
            leave = StudentLeavePermission.objects.create(
                school=school,
                student=student,
                leave_date=leave_date,
                leave_time=leave_time,
                reason=reason.strip(),
                recipient_name=recipient_name.strip(),
                recipient_relationship=recipient_relationship.strip(),
                recipient_id_last4=recipient_id_last4.strip(),
                pickup_relation=pickup_relation,
                custody_revision=student.custody_revision,
                grade_name=enrollment.grade.name if enrollment else "",
                section_name=enrollment.section.name if enrollment else "",
                recorded_by_membership=membership,
            )
    except IntegrityError as exc:
        raise ApiError(
            "ACTIVE_STUDENT_LEAVE_ALREADY_EXISTS",
            "يوجد استئذان ساري لهذا الطالب في التاريخ المحدد.",
            status_code=409,
        ) from exc

    if leave_date == today:
        guard_ids = SchoolMembership.objects.filter(
            school=school,
            status=MembershipStatus.ACTIVE,
            user__is_active=True,
            roles__role=SchoolRole.GATE_GUARD,
        ).values_list("id", flat=True)
        GateLeaveNotification.objects.bulk_create(
            GateLeaveNotification(leave_permission=leave, recipient_membership_id=guard_id)
            for guard_id in guard_ids
        )

    record_event(
        AuditAction.STUDENT_LEAVE_RECORDED,
        request=request,
        actor=membership.user,
        school=school,
        target_type="StudentLeavePermission",
        target_id=leave.id,
        metadata={"student_id": student.id, "leave_date": leave_date.isoformat(),
                  "custody_revision": student.custody_revision},
    )
    _invalidate_dashboard_on_commit(school.id)
    return leave


@transaction.atomic
def cancel_student_leave(
    *, school, membership, leave: StudentLeavePermission, reason: str, request=None
) -> StudentLeavePermission:
    locked = (
        StudentLeavePermission.objects.select_for_update()
        .filter(id=leave.id, school=school)
        .first()
    )
    if locked is None:
        raise ApiError("STUDENT_LEAVE_NOT_FOUND", "الاستئذان غير موجود.", status_code=404)
    if locked.status == StudentLeaveStatus.CANCELLED:
        raise ApiError(
            "STUDENT_LEAVE_ALREADY_CANCELLED",
            "تم إلغاء هذا الاستئذان مسبقًا.",
            status_code=409,
        )
    if StudentGateRelease.objects.filter(leave_permission=locked).exists():
        raise ApiError(
            "STUDENT_LEAVE_ALREADY_RELEASED",
            "تم تسجيل خروج الطالب فعليًا، ولا يمكن إلغاء الاستئذان بعد الخروج.",
            status_code=409,
        )
    locked.status = StudentLeaveStatus.CANCELLED
    locked.cancelled_by_membership = membership
    locked.cancelled_at = timezone.now()
    locked.cancellation_reason = reason.strip()
    locked.save(
        update_fields=[
            "status",
            "cancelled_by_membership",
            "cancelled_at",
            "cancellation_reason",
            "updated_at",
        ]
    )
    record_event(
        AuditAction.STUDENT_LEAVE_CANCELLED,
        request=request,
        actor=membership.user,
        school=school,
        target_type="StudentLeavePermission",
        target_id=locked.id,
        metadata={"student_id": locked.student_id},
    )
    _invalidate_dashboard_on_commit(school.id)
    return locked


@transaction.atomic
def confirm_gate_release(
    *, school, membership, leave: StudentLeavePermission, recipient_id_last4: str = "", request=None
) -> StudentGateRelease:
    """يسجل أول تأكيد خروج فقط، ويمنع السباق بين أجهزة الحراس."""

    if leave.school_id != school.id:
        raise ApiError("STUDENT_LEAVE_NOT_FOUND", "الاستئذان غير موجود.", status_code=404)
    lock_parent_school(school.id)
    student = Student.objects.select_for_update().filter(school=school, id=leave.student_id).first()
    locked = (
        StudentLeavePermission.objects.select_for_update()
        .filter(id=leave.id, school=school)
        .first()
    )
    if locked is None:
        raise ApiError("STUDENT_LEAVE_NOT_FOUND", "الاستئذان غير موجود.", status_code=404)
    if locked.leave_date != timezone.localdate():
        raise ApiError(
            "GATE_RELEASE_TODAY_ONLY",
            "لا يمكن تسجيل الخروج إلا لاستئذان اليوم.",
            status_code=409,
        )
    if locked.status != StudentLeaveStatus.ACTIVE:
        raise ApiError(
            "STUDENT_LEAVE_NOT_ACTIVE",
            "هذا الاستئذان لم يعد ساريًا.",
            status_code=409,
        )
    if StudentGateRelease.objects.filter(leave_permission=locked).exists():
        raise ApiError(
            "STUDENT_ALREADY_RELEASED",
            "تم تسجيل خروج الطالب مسبقًا.",
            status_code=409,
        )
    if (
        student is None
        or student.id != locked.student_id
        or student.merged_into_id
        or student.status != StudentStatus.ACTIVE
    ):
        raise ApiError(
            "PICKUP_NOT_AUTHORIZED", "سجل الطالب يحتاج إلى مراجعة الإدارة.", status_code=409
        )
    if student.custody_revision and student.custody_revision != locked.custody_revision:
        raise ApiError(
            "CUSTODY_LEAVE_REVIEW_REQUIRED",
            "تغيّرت مراجعة الحضانة بعد تسجيل الاستئذان. راجع الإدارة قبل تسليم الطالب.",
            status_code=409,
        )
    if student.guardian_pickup_managed:
        pickup = pickup_guardians(student).filter(id=locked.pickup_relation_id).first()
        if pickup is None:
            raise ApiError(
                "PICKUP_NOT_AUTHORIZED",
                "التخويل غير متاح. راجع الإدارة قبل التسليم.",
                status_code=409,
            )
        if not compare_digest(pickup.pickup_id_last4, recipient_id_last4):
            raise ApiError(
                "PICKUP_ID_MISMATCH", "تعذرت مطابقة هوية المستلم المخوّل.", status_code=409
            )

    try:
        release = StudentGateRelease.objects.create(
            school=school,
            leave_permission=locked,
            released_by_membership=membership,
        )
    except IntegrityError as exc:
        raise ApiError(
            "STUDENT_ALREADY_RELEASED",
            "تم تسجيل خروج الطالب مسبقًا.",
            status_code=409,
        ) from exc

    record_event(
        AuditAction.STUDENT_GATE_RELEASE_CONFIRMED,
        request=request,
        actor=membership.user,
        school=school,
        target_type="StudentGateRelease",
        target_id=release.id,
        metadata={"student_id": locked.student_id, "leave_permission_id": locked.id,
                  "pickup_relation_id": locked.pickup_relation_id},
    )
    _invalidate_dashboard_on_commit(school.id)
    return release
