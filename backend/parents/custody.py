"""Two-person decisions for one student in one school."""

from django.db import transaction

from audit.services import record_event
from common.errors import ApiError
from memberships.models import SchoolMembership
from parents.access import lock_parent_school, not_found
from parents.contact_security import normalized_contact
from parents.models import CustodyReview, GuardianRegistrationRequest, GuardianStudentRelation
from parents.security import decrypt_value
from students.models import Student


def advance_custody(student):
    # Callers lock this student before changing either the record or a decision.
    student.custody_revision += 1
    student.guardian_pickup_managed = True
    student.save(update_fields=["custody_revision", "guardian_pickup_managed"])


def _require_independent(membership, student, *, registration=None):
    mobile = membership.user.mobile
    applicant = registration is not None and (
        registration.requested_by_id == membership.user_id
        or decrypt_value(registration.mobile_encrypted) == mobile
    )
    if (
        applicant
        or normalized_contact(student.guardian_mobile) == mobile
        or GuardianStudentRelation.objects.filter(
            school_id=student.school_id,
            student=student,
            user_id=membership.user_id,
        ).exists()
    ):
        raise ApiError("CUSTODY_SELF_REVIEW", "راجع الحالة مع موظف مستقل.", status_code=403)


def propose_custody(
    *, student, membership, kind, data, registration=None, relation=None, request=None
):
    if "SCHOOL_MANAGER" not in membership.role_codes():
        raise ApiError(
            "CUSTODY_MANAGER_REQUIRED", "يبدأ مدير المدرسة مراجعة الحضانة.", status_code=403
        )
    _require_independent(membership, student, registration=registration)
    pending = (
        CustodyReview.objects.select_for_update()
        .filter(
            student=student,
            status=CustodyReview.Status.PENDING,
        )
        .first()
    )
    if pending is not None:
        if not data.get("formal_restriction"):
            raise ApiError(
                "CUSTODY_REVIEW_PENDING", "توجد مراجعة قائمة لهذا الطالب.", status_code=409
            )
        pending.status = CustodyReview.Status.REJECTED
        pending.review_note = "أُغلقت المراجعة عند تسجيل قيد رسمي جديد على الطالب."
        pending.reviewed_by = membership.user
        pending.save(update_fields=["status", "review_note", "reviewed_by", "updated_at"])
        record_event(
            "CUSTODY_REVIEW_RESOLVED",
            school=student.school,
            actor=membership.user,
            request=request,
            target_type="CustodyReview",
            target_id=pending.id,
            metadata={
                "student_id": student.id,
                "status": pending.status,
                "reason": "formal_restriction",
            },
        )
    target = registration if registration is not None else relation
    advance_custody(student)
    review = CustodyReview.objects.create(
        school_id=student.school_id,
        student=student,
        kind=kind,
        registration=registration,
        relation=relation,
        proposed_by=membership.user,
        revision=student.custody_revision,
        payload={
            "data": dict(data),
            "target_updated_at": target.updated_at.isoformat(),
            "contact_revision": student.guardian_contact_revision,
        },
    )
    record_event(
        "CUSTODY_REVIEW_PROPOSED",
        school=student.school,
        actor=membership.user,
        request=request,
        target_type="CustodyReview",
        target_id=review.id,
        metadata={"student_id": student.id, "kind": kind},
    )
    return review


def custody_payload(review):
    data = review.payload["data"]
    relation = review.relation
    policy = data.get(
        "access_policy", data if review.kind == CustodyReview.Kind.PERMISSIONS else {}
    )
    if review.kind == CustodyReview.Kind.RELATION and relation:
        policy = {
            field: getattr(relation, field)
            for field in (
                "is_custodian",
                "can_view",
                "can_submit",
                "receive_notifications",
                "receive_absence_sms",
                "pickup_allowed",
                "authority_reference",
            )
        }
    allowed = (
        "is_custodian",
        "can_view",
        "can_submit",
        "receive_notifications",
        "receive_absence_sms",
        "pickup_allowed",
        "formal_restriction",
        "authority_reference",
    )
    return {
        "id": review.id,
        "kind": review.kind,
        "status": review.status,
        "student_name": review.student.full_name,
        "guardian_name": relation.user.display_name if relation else review.registration.name,
        "proposed_by": review.proposed_by.display_name if review.proposed_by else "",
        "proposed_by_id": review.proposed_by_id,
        "reviewed_by": review.reviewed_by.display_name if review.reviewed_by else "",
        "reviewed_at": review.updated_at if review.status != CustodyReview.Status.PENDING else None,
        "verification_note": data.get("verification_note", ""),
        "policy": {field: policy[field] for field in allowed if field in policy},
        "review_note": review.review_note,
    }


@transaction.atomic
def resolve_custody(*, school, membership, review_id, approve, note, request=None):
    from parents import services

    services._require_staff(school, membership)
    lock_parent_school(school.id)
    index = (
        CustodyReview.objects.filter(school=school, id=review_id)
        .values_list("student_id", flat=True)
        .first()
    )
    if index is None:
        raise not_found()
    student = Student.objects.select_for_update().get(school=school, id=index)
    review = (
        CustodyReview.objects.select_for_update(of=("self",))
        .select_related(
            "registration",
            "relation",
            "student",
            "proposed_by",
            "relation__user",
        )
        .get(school=school, student=student, id=review_id)
    )
    if review.status != CustodyReview.Status.PENDING:
        raise ApiError("CUSTODY_REVIEW_CLOSED", "أُغلقت هذه المراجعة.", status_code=409)
    result = {}
    if approve:
        if review.proposed_by_id == membership.user_id:
            raise ApiError("CUSTODY_SECOND_REVIEWER", "يلزم اعتماد موظف آخر.", status_code=403)
        _require_independent(membership, student, registration=review.registration)
        target = (
            GuardianRegistrationRequest.objects.select_for_update().get(id=review.registration_id)
            if review.registration_id
            else GuardianStudentRelation.objects.select_for_update().get(id=review.relation_id)
        )
        if (
            student.merged_into_id
            or target.school_id != school.id
            or (review.relation and review.relation.student_id != student.id)
            or student.custody_revision != review.revision
            or student.guardian_contact_revision != review.payload["contact_revision"]
            or target.updated_at.isoformat() != review.payload["target_updated_at"]
        ):
            raise ApiError(
                "CUSTODY_REVIEW_STALE",
                "تغيّرت بيانات الحالة. أغلق الطلب وابدأ مراجعة جديدة.",
                status_code=409,
            )
        proposer = SchoolMembership.objects.filter(school=school, user=review.proposed_by).first()
        if (
            proposer is None
            or not proposer.is_active_membership
            or not proposer.user.is_active
            or "SCHOOL_MANAGER" not in proposer.role_codes()
        ):
            raise ApiError(
                "CUSTODY_REVIEW_STALE", "يلزم بدء مراجعة جديدة من مدير المدرسة.", status_code=409
            )
        _require_independent(proposer, student, registration=review.registration)
        advance_custody(student)
        data = review.payload["data"]
        if review.kind == CustodyReview.Kind.REGISTRATION:
            result = services.decide_registration(
                school=school,
                membership=proposer,
                request_id=review.registration_id,
                data=data,
                request=request,
                custody_confirmed=True,
            )
        elif review.kind == CustodyReview.Kind.PERMISSIONS:
            services.update_guardian_permissions(
                school=school,
                membership=proposer,
                relation_id=review.relation_id,
                data=data,
                request=request,
                custody_confirmed=True,
            )
        else:
            services.decide_relation(
                school=school,
                membership=proposer,
                relation_id=review.relation_id,
                data=data,
                request=request,
                custody_confirmed=True,
            )
    else:
        advance_custody(student)
    review.status = CustodyReview.Status.APPROVED if approve else CustodyReview.Status.REJECTED
    review.reviewed_by = membership.user
    review.review_note = note
    review.save(update_fields=["status", "reviewed_by", "review_note", "updated_at"])
    record_event(
        "CUSTODY_REVIEW_RESOLVED",
        school=school,
        actor=membership.user,
        request=request,
        target_type="CustodyReview",
        target_id=review.id,
        metadata={"student_id": student.id, "status": review.status},
    )
    return {"id": review.id, "status": review.status, **result}
