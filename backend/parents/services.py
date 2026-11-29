"""Registration/activation with explicit approval, identity reuse and atomic grants."""

import secrets
from contextlib import contextmanager
from datetime import timedelta
from urllib.parse import quote, urlsplit

from django.conf import settings
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.db import IntegrityError, connection, transaction
from django.db.models import Exists, F, OuterRef
from django.utils import timezone
from django.utils.crypto import constant_time_compare

from accounts.models import User
from audit.services import record_event
from common.errors import ApiError
from common.security.identifiers import national_id_lookup_hash
from common.tenant_rls import can_restore_tenant_context, tenant_context
from parents.access import lock_parent_school
from parents.contact_security import normalized_contact
from parents.custody import advance_custody, propose_custody
from parents.models import (
    CustodyReview,
    GuardianActivation,
    GuardianRegistrationRequest,
    GuardianStudentRelation,
    ParentRegistrationConfig,
    RegistrationStatus,
    RelationStatus,
)
from parents.security import contact_hash, decrypt_value, encrypt_value, mobile_hash, token_hash
from schools.models import School, SchoolStatus
from students.models import Student
from subscriptions.access import (
    FULL,
    get_school_access_mode,
    live_subscription,
    subscription_access_mode,
)
from subscriptions.entitlements import parent_portal_enabled, require_feature
from subscriptions.models import EntitlementKey

GENERIC_RECEIPT = "تم استلام طلبك، وستقوم المدرسة بمراجعته."
ACCESS_FIELDS = (
    "is_custodian",
    "can_view",
    "can_submit",
    "receive_notifications",
    "authority_reference",
)
PERMISSION_FIELDS = (*ACCESS_FIELDS, "receive_absence_sms", "pickup_allowed", "pickup_id_last4")


@contextmanager
def bearer_context(kind: str, digest: str):
    # Names are constants selected by code, never SQL supplied by the caller.
    names = {
        "activation": "app.parent_activation_hash", "receipt": "app.parent_receipt_hash",
        "family": "app.parent_family_invitation_hash",
    }
    name = names[kind]
    with connection.cursor() as cursor:
        cursor.execute("SELECT current_setting(%s, true)", [name])
        previous = cursor.fetchone()[0] or ""
        cursor.execute("SELECT set_config(%s, %s, false)", [name, digest])
    try:
        yield
    finally:
        if can_restore_tenant_context():
            with connection.cursor() as cursor:
                cursor.execute("SELECT set_config(%s, %s, false)", [name, previous])


def portal_url(path: str):
    origin = settings.PARENT_PORTAL_BASE_URL.rstrip("/")
    parsed = urlsplit(origin)
    if not parsed.netloc or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ApiError("PORTAL_URL_UNCONFIGURED", "عنوان بوابة الأسرة غير مهيأ.", status_code=503)
    if parsed.scheme != "https" and parsed.hostname not in {"localhost", "127.0.0.1"}:
        raise ApiError("PORTAL_URL_UNCONFIGURED", "يلزم عنوان HTTPS للبوابة.", status_code=503)
    return f"{origin}{path}"


def registration_config(token):
    item = (
        ParentRegistrationConfig.objects.filter(token=token, enabled=True)
        .values(
            "school_id",
            "enabled",
        )
        .first()
    )
    if item is None:
        raise ApiError("REGISTRATION_UNAVAILABLE", "التسجيل غير متاح حالياً.", status_code=404)
    with tenant_context(school_id=item["school_id"]):
        school = School.objects.filter(id=item["school_id"], status=SchoolStatus.ACTIVE).first()
        if school is None:
            raise ApiError("REGISTRATION_UNAVAILABLE", "التسجيل غير متاح حالياً.", status_code=404)
        subscription = live_subscription(school, with_parent_portal=True)
        enabled = parent_portal_enabled(school, subscription=subscription)
        plan_hides_registration = (
            not enabled and EntitlementKey.PARENT_PORTAL not in school.feature_access
        )
        if plan_hides_registration or subscription_access_mode(subscription) != FULL:
            raise ApiError("REGISTRATION_UNAVAILABLE", "التسجيل غير متاح حالياً.", status_code=404)
        require_feature(school, EntitlementKey.PARENT_PORTAL, enabled=enabled)
        return school


def submit_registration(*, school, data, user=None, request=None):
    from accounts.mobile import mask_mobile
    from parents.email_recovery_services import (
        mask_recovery_email,
        normalize_email,
        recovery_email_hash,
    )

    email = normalize_email(data.get("email", ""))
    receipt = secrets.token_urlsafe(32)
    with tenant_context(school_id=school.id), transaction.atomic():
        lock_parent_school(school.id)
        require_feature(school, EntitlementKey.PARENT_PORTAL)
        # Duplicate and unmatched submissions receive identical public output.
        try:
            with transaction.atomic():
                item = GuardianRegistrationRequest.objects.create(
                    school=school,
                    name=data["name"],
                    mobile_encrypted=encrypt_value(data["mobile"]),
                    mobile_hash=mobile_hash(data["mobile"]),
                    mobile_masked=mask_mobile(data["mobile"]),
                    email_encrypted=encrypt_value(email),
                    email_hash=recovery_email_hash(email),
                    email_masked=mask_recovery_email(email),
                    identifier_encrypted=encrypt_value(data["student_identifier"]),
                    identifier_hash=national_id_lookup_hash(data["student_identifier"]),
                    relationship_type=data["relationship_type"],
                    receipt_hash=token_hash(receipt),
                    requested_by=user if user and user.is_authenticated else None,
                )
                record_event(
                    "PARENT_REGISTRATION_SUBMITTED",
                    school=school,
                    request=request,
                    target_type="GuardianRegistrationRequest",
                    target_id=item.id,
                )
        except IntegrityError:
            # No match/account/duplicate indication; a fresh opaque receipt preserves
            # a uniform public response without handing another submitter a receipt.
            pass
    return {"message": GENERIC_RECEIPT, "receipt_token": receipt}


def receipt_status(receipt: str, *, applicant_note=None):
    digest = token_hash(receipt)
    with bearer_context("receipt", digest):
        index = (
            GuardianRegistrationRequest.objects.filter(receipt_hash=digest)
            .values(
                "id",
                "school_id",
            )
            .first()
        )
    if index is None:
        return {"status": "PENDING", "message": GENERIC_RECEIPT}
    with tenant_context(school_id=index["school_id"]), transaction.atomic():
        lock_parent_school(index["school_id"])
        item = GuardianRegistrationRequest.objects.select_for_update().get(id=index["id"])
        school = item.school
        enabled = parent_portal_enabled(school)
        if not enabled and EntitlementKey.PARENT_PORTAL not in school.feature_access:
            return {"status": "PENDING", "message": GENERIC_RECEIPT}
        require_feature(school, EntitlementKey.PARENT_PORTAL, enabled=enabled)
        if applicant_note and item.status == RegistrationStatus.NEEDS_INFO:
            item.applicant_note = applicant_note
            item.status = RegistrationStatus.PENDING
            item.save(update_fields=["applicant_note", "status", "updated_at"])
        result = {"status": item.status, "message": item.decision_reason or GENERIC_RECEIPT}
        if item.status == RegistrationStatus.APPROVED:
            result.update(_receipt_activation_delivery(item))
        return result


def _receipt_activation_delivery(item):
    activation = (
        GuardianActivation.objects.filter(request_id=item.id, school_id=item.school_id)
        .select_related("student", "school")
        .order_by("-id")
        .first()
    )
    delivery = activation_delivery_stage(activation)
    if delivery in {"EXPIRED", "UNAVAILABLE"} or activation is None:
        return {"activation_delivery": delivery}
    try:
        _validate_activation(activation, item, activation.student, activation.school)
    except ApiError:
        return {"activation_delivery": "UNAVAILABLE"}
    details = {"activation_delivery": delivery}
    last4 = item.mobile_masked[-4:]
    if (
        delivery in {"SENT", "UNKNOWN", "WHATSAPP"}
        and len(last4) == 4 and last4.isascii() and last4.isdigit()
    ):
        details["mobile_last4"] = last4
    return details


def activation_delivery_stage(activation):
    if activation is None or activation.revoked_at or activation.used_at:
        return "UNAVAILABLE"
    now = timezone.now()
    if activation.expires_at <= now:
        return "EXPIRED"
    if activation.delivery_status == "SENDING":
        return "UNKNOWN" if activation.updated_at < now - timedelta(minutes=5) else "PENDING"
    return activation.delivery_status


def registrations_for_review(school):
    return (
        GuardianRegistrationRequest.objects.filter(school=school)
        .select_related("student")
        .annotate(awaiting_custody_review=Exists(CustodyReview.objects.filter(
            school=school, registration_id=OuterRef("pk"), status=CustodyReview.Status.PENDING,
        )))
    )


def registration_queue_payload(item, activation):
    payload = registration_payload(item)
    payload["awaiting_custody_review"] = item.awaiting_custody_review
    if item.status == RegistrationStatus.APPROVED and not payload["needs_reapproval"]:
        payload["activation_delivery"] = activation_delivery_stage(activation)
    return payload


def registration_payload(item):
    return {
        "id": item.id,
        "name": item.name,
        "mobile_masked": item.mobile_masked,
        "email_masked": item.email_masked,
        "relationship_type": item.relationship_type,
        "status": item.status,
        "needs_reapproval": bool(
            item.status == RegistrationStatus.APPROVED and item.student_id
            and item.custody_revision != item.student.custody_revision
        ),
        "student_id": item.student_id,
        "created_at": item.created_at.isoformat(),
        "reviewed_at": item.reviewed_at.isoformat() if item.reviewed_at else None,
        "decision_reason": item.decision_reason,
        "applicant_note": item.applicant_note,
    }


def registration_review(*, school, request_id):
    item = registrations_for_review(school).filter(id=request_id).first()
    if item is None:
        raise ApiError("NOT_FOUND", "المورد المطلوب غير موجود.", status_code=404)
    student = Student.objects.filter(
        school=school, national_id_lookup_hash=item.identifier_hash
    ).first()
    mobile = decrypt_value(item.mobile_encrypted)
    # Imported matching is only a staff aid; no grant is created by this read.
    candidates = list(
        Student.objects.filter(school=school, guardian_mobile=mobile).values(
            "id",
            "full_name",
            "national_id_masked",
        )[:50]
    )
    existing = (
        list(
            GuardianStudentRelation.objects.filter(school=school, student=student).values(
                "id",
                "status",
                "relationship_type",
                "contact_bound",
            )
        )
        if student
        else []
    )
    activations = list(
        GuardianActivation.objects.filter(school=school, request=item).order_by("-id")[:10]
    )
    contact_matches = bool(student and normalized_contact(student.guardian_mobile) == mobile)
    return {
        "request": {
            **registration_queue_payload(item, activations[0] if activations else None),
            "mobile": mobile,
            "whatsapp_available": bool(item.contact_bound and contact_matches),
        },
        "student_match": {
            "id": student.id,
            "full_name": student.full_name,
            "national_id_masked": student.national_id_masked,
            "guardian_name": student.guardian_name,
            "guardian_mobile": student.guardian_mobile,
            "contact_revision": student.guardian_contact_revision,
            "contact_matches": contact_matches,
        }
        if student
        else None,
        "sibling_candidates": candidates,
        "existing_relations": existing,
        "activations": [
            {
                "id": activation.id,
                "delivery_status": "UNKNOWN"
                if activation.delivery_status == "SENDING"
                and (activation.updated_at < timezone.now() - timedelta(minutes=5))
                else activation.delivery_status,
                "failure_code": activation.failure_code,
                "created_at": activation.created_at.isoformat(),
                "expires_at": activation.expires_at.isoformat(),
                "used_at": activation.used_at.isoformat() if activation.used_at else None,
                "revoked_at": activation.revoked_at.isoformat() if activation.revoked_at else None,
            }
            for activation in activations
        ],
    }


def _require_staff(school, membership):
    if (
        membership.school_id != school.id
        or not membership.is_active_membership
        or not set(membership.role_codes()) & {"SCHOOL_MANAGER", "VICE_PRINCIPAL"}
    ):
        raise ApiError("PERMISSION_DENIED", "ليست لديك صلاحية لتنفيذ الإجراء.", status_code=403)


def _whatsapp_recipient(student, request_mobile, *, contact_bound):
    if not contact_bound or not request_mobile or (
        request_mobile != normalized_contact(student.guardian_mobile)
    ):
        raise ApiError(
            "WHATSAPP_CONTACT_REQUIRED",
            "يتطلب واتساب ربط الطلب برقم التواصل المطابق للسجل المدرسي.",
        )
    return request_mobile


def _prepared_activation(token, delivery, recipient=""):
    result = {
        "activation_url": portal_url(f"/parent/activate#token={quote(token)}"),
        "delivery_status": delivery,
    }
    if delivery == "WHATSAPP":
        result["activation_recipient_mobile"] = recipient
    return result


def decide_registration(
    *, school, membership, request_id, data, request=None, custody_confirmed=False
):
    _require_staff(school, membership)
    require_feature(school, "PARENT_PORTAL")
    raw_token = None
    recipient = ""
    with transaction.atomic():
        lock_parent_school(school.id)
        student = None
        if data["decision"] == "APPROVE":
            student = (
                Student.objects.select_for_update()
                .filter(
                    school=school,
                    id=data.get("student_id"),
                    merged_into__isnull=True,
                )
                .first()
            )
            if student is None:
                raise ApiError("NOT_FOUND", "الطالب غير متاح.", status_code=404)
        item = (
            GuardianRegistrationRequest.objects.select_for_update()
            .filter(
                school=school,
                id=request_id,
            )
            .first()
        )
        if item is None:
            raise ApiError("NOT_FOUND", "المورد المطلوب غير موجود.", status_code=404)
        needs_reapproval = (
            item.status == RegistrationStatus.APPROVED and student is not None
            and item.student_id == student.id and item.custody_revision != student.custody_revision
        )
        if (
            item.status not in {RegistrationStatus.PENDING, RegistrationStatus.NEEDS_INFO}
            and not needs_reapproval
        ):
            raise ApiError(
                "REQUEST_ALREADY_REVIEWED", "سبق إصدار قرار لهذا الطلب.", status_code=409
            )
        note = data.get("verification_note", "").strip()
        reason = data.get("decision_reason", "").strip()
        if data["decision"] == "APPROVE":
            if len(note) < 10:
                raise ApiError("VERIFICATION_REQUIRED", "وثّق التحقق من هوية صاحب الصفة.")
            if student.national_id_lookup_hash != item.identifier_hash:
                raise ApiError("STUDENT_IDENTIFIER_MISMATCH", "الطالب لا يطابق معرف الطلب.")
            mobile = decrypt_value(item.mobile_encrypted)
            if data["delivery"] == "WHATSAPP":
                recipient = _whatsapp_recipient(
                    student, mobile, contact_bound=data["contact_bound"],
                )
            if data["contact_bound"] and mobile != normalized_contact(student.guardian_mobile):
                raise ApiError("CONTACT_MISMATCH", "تحقق مستقلاً من الصفة عند اختلاف رقم نور.")
            policy = data.get("access_policy", {})
            if policy and "SCHOOL_MANAGER" not in membership.role_codes():
                raise ApiError(
                    "PERMISSION_DENIED",
                    "اعتماد الحضانة والصلاحيات متاح لإدارة المدرسة.",
                    status_code=403,
                )
            if "SCHOOL_MANAGER" not in membership.role_codes():
                previous_link = GuardianStudentRelation.objects.filter(
                    school=school, student=student, user__mobile=mobile,
                ).exclude(status=RelationStatus.ACTIVE).first()
                if previous_link and _has_custom_permissions(previous_link, student):
                    raise ApiError(
                        "PERMISSION_DENIED",
                        "إعادة اعتماد هذه العلاقة تتطلب مدير المدرسة.",
                        status_code=403,
                    )
            if (student.custody_revision or policy.get("is_custodian")) and not custody_confirmed:
                review = propose_custody(
                    student=student, membership=membership, kind=CustodyReview.Kind.REGISTRATION,
                    data=data, registration=item, request=request,
                )
                return {"request": registration_payload(item), "custody_review_id": review.id}
            item.access_policy = policy
            item.custody_revision = student.custody_revision
            item.student = student
            item.contact_revision = student.guardian_contact_revision
            item.contact_bound = data["contact_bound"]
            item.approved_contact_hash = contact_hash(normalized_contact(student.guardian_mobile))
            item.approved_by = membership.user
            item.approved_at = timezone.now()
            item.verification_note = note
            item.status = RegistrationStatus.APPROVED
            # The exact-child database guard must see the persisted approval
            # before inserting its activation; both writes share this transaction.
            item.save()
            raw_token = secrets.token_urlsafe(32)
            GuardianActivation.objects.filter(
                request=item, used_at__isnull=True, revoked_at__isnull=True
            ).update(revoked_at=timezone.now())
            activation = GuardianActivation.objects.create(
                school=school,
                student=student,
                request=item,
                token_hash=token_hash(raw_token),
                contact_revision=student.guardian_contact_revision,
                expires_at=timezone.now()
                + timedelta(seconds=(
                    min(
                        settings.PARENT_ACTIVATION_TTL_SECONDS,
                        settings.PARENT_RECOVERY_VERIFY_TTL_SECONDS,
                    )
                    if data["delivery"] == "EMAIL" else settings.PARENT_ACTIVATION_TTL_SECONDS
                )),
                delivery_status=(
                    data["delivery"] if data["delivery"] in {"MANUAL", "WHATSAPP"} else "PENDING"
                ),
                delivery_channel=data["delivery"],
                email_hash=item.email_hash if data["delivery"] == "EMAIL" else "",
            )
            if data["delivery"] == "EMAIL":
                from parents.activation_email import queue_activation_email

                queue_activation_email(activation)
        else:
            if len(reason) < 3:
                raise ApiError("REASON_REQUIRED", "أدخل سبب القرار.")
            item.status = (
                RegistrationStatus.REJECTED
                if data["decision"] == "REJECT"
                else RegistrationStatus.NEEDS_INFO
            )
        item.decision_reason = reason
        item.reviewed_at = timezone.now()
        item.save()
        record_event(
            "PARENT_REGISTRATION_REVIEWED",
            school=school,
            actor=membership.user,
            request=request,
            target_type="GuardianRegistrationRequest",
            target_id=item.id,
            metadata={"status": item.status},
        )
    result = {"request": registration_payload(item)}
    if raw_token:
        if data["delivery"] in {"MANUAL", "WHATSAPP"}:
            result.update(_prepared_activation(raw_token, data["delivery"], recipient))
        elif data["delivery"] == "EMAIL":
            result["delivery_status"] = "PENDING"
        elif custody_confirmed:
            transaction.on_commit(lambda: deliver_activation(
                school=school, activation_id=activation.id, token=raw_token,
            ))
            result["delivery_status"] = "PENDING"
        else:
            result["delivery_status"] = deliver_activation(
                school=school,
                activation_id=activation.id,
                token=raw_token,
            )
    return result


def deliver_activation(*, school, activation_id, token):
    from school_sms.models import SchoolSmsIntegration
    from school_sms.providers import SmsProviderError, send_sms
    from school_sms.security import decrypt_secret

    with tenant_context(school_id=school.id), transaction.atomic():
        lock_parent_school(school.id)
        index = (
            GuardianActivation.objects.filter(school=school, id=activation_id)
            .values(
                "student_id",
                "request_id",
            )
            .first()
        )
        if index is None:
            return "FAILED"
        student = Student.objects.select_for_update().get(id=index["student_id"], school=school)
        approved_request = GuardianRegistrationRequest.objects.select_for_update().get(
            id=index["request_id"],
            school=school,
        )
        activation = (
            GuardianActivation.objects.select_for_update(of=("self",))
            .select_related("request")
            .get(
                school=school,
                id=activation_id,
            )
        )
        if activation.delivery_status != "PENDING" or activation.revoked_at or activation.used_at:
            return activation.delivery_status
        try:
            _validate_activation(activation, approved_request, student, school)
        except ApiError:
            activation.delivery_status = "FAILED"
            activation.failure_code = "PRE_SEND_STATE_CHANGED"
            activation.save(update_fields=["delivery_status", "failure_code", "updated_at"])
            return "FAILED"
        integration = SchoolSmsIntegration.objects.filter(school=school, is_active=True).first()
        if integration is None:
            activation.delivery_status = "FAILED"
            activation.failure_code = "SMS_UNAVAILABLE"
            activation.save(update_fields=["delivery_status", "failure_code", "updated_at"])
            return "FAILED"
        try:
            secret = decrypt_secret(integration.secret_encrypted)
        except ApiError:
            activation.delivery_status = "FAILED"
            activation.failure_code = "CREDENTIAL_UNAVAILABLE"
            activation.save(update_fields=["delivery_status", "failure_code", "updated_at"])
            return "FAILED"
        mobile = decrypt_value(activation.request.mobile_encrypted)
        activation.delivery_status = "SENDING"
        activation.save(update_fields=["delivery_status", "updated_at"])
        provider, username, sender = (
            integration.provider,
            integration.username,
            integration.sender_name,
        )
    try:
        outcome = send_sms(
            provider=provider,
            username=username,
            secret=secret,
            sender=sender,
            mobile=mobile,
            message=f"تفعيل بوابة ولي الأمر: {portal_url('/parent/activate')}#token={quote(token)}",
        )
        status, code, reference = "SENT", "", outcome.reference
    except SmsProviderError as exc:
        status, code, reference = "UNKNOWN" if exc.ambiguous else "FAILED", exc.code, ""
    except Exception:
        # No exception logging: a transport exception may contain message/token.
        status, code, reference = "UNKNOWN", "UNEXPECTED_ERROR", ""
    with tenant_context(school_id=school.id), transaction.atomic():
        lock_parent_school(school.id)
        GuardianActivation.objects.filter(
            id=activation_id, school=school, delivery_status="SENDING"
        ).update(
            delivery_status=status,
            failure_code=code,
            provider_reference=reference[:100],
            updated_at=timezone.now(),
        )
        record_event(
            "PARENT_ACTIVATION_DELIVERY",
            school=school,
            target_type="GuardianActivation",
            target_id=activation_id,
            metadata={"status": status, "code": code},
        )
    return status


def reissue_activation(*, school, membership, request_id, data, request=None):
    _require_staff(school, membership)
    index = (
        GuardianRegistrationRequest.objects.filter(id=request_id, school=school)
        .values(
            "student_id",
        )
        .first()
    )
    if not index or not index["student_id"]:
        raise ApiError("NOT_FOUND", "المورد المطلوب غير موجود.", status_code=404)
    if len(data.get("verification_note", "").strip()) < 10:
        raise ApiError("VERIFICATION_REQUIRED", "وثّق التحقق قبل إعادة إصدار التفعيل.")
    portal_url("/parent/activate")
    delivery = data.get("delivery", "EMAIL")
    recipient = ""
    with transaction.atomic():
        lock_parent_school(school.id)
        student = Student.objects.select_for_update().get(id=index["student_id"], school=school)
        item = GuardianRegistrationRequest.objects.select_for_update().get(
            id=request_id, school=school
        )
        if item.status != RegistrationStatus.APPROVED or (
            item.contact_bound and item.contact_revision != student.guardian_contact_revision
        ) or item.identifier_hash != student.national_id_lookup_hash or (
            item.custody_revision != student.custody_revision
        ):
            raise ApiError(
                "ACTIVATION_INVALID", "يلزم مراجعة الطلب واعتماده مجدداً.", status_code=409
            )
        if delivery == "WHATSAPP":
            recipient = _whatsapp_recipient(
                student, decrypt_value(item.mobile_encrypted), contact_bound=item.contact_bound,
            )
        GuardianActivation.objects.filter(
            request=item, used_at__isnull=True, revoked_at__isnull=True
        ).update(revoked_at=timezone.now())
        token = secrets.token_urlsafe(32)
        activation = GuardianActivation.objects.create(
            school=school,
            student=student,
            request=item,
            token_hash=token_hash(token),
            contact_revision=student.guardian_contact_revision,
            expires_at=timezone.now() + timedelta(seconds=(
                min(
                    settings.PARENT_ACTIVATION_TTL_SECONDS,
                    settings.PARENT_RECOVERY_VERIFY_TTL_SECONDS,
                )
                if delivery == "EMAIL" else settings.PARENT_ACTIVATION_TTL_SECONDS
            )),
            delivery_status=delivery if delivery in {"MANUAL", "WHATSAPP"} else "PENDING",
            delivery_channel=delivery,
            email_hash=item.email_hash if delivery == "EMAIL" else "",
        )
        if delivery == "EMAIL":
            from parents.activation_email import queue_activation_email

            queue_activation_email(activation)
        record_event(
            "PARENT_ACTIVATION_REISSUED",
            school=school,
            actor=membership.user,
            request=request,
            target_type="GuardianActivation",
            target_id=activation.id,
        )
    if delivery in {"MANUAL", "WHATSAPP"}:
        return _prepared_activation(token, delivery, recipient)
    if delivery == "EMAIL":
        return {"delivery_status": "PENDING"}
    return {
        "delivery_status": deliver_activation(
            school=school, activation_id=activation.id, token=token
        )
    }


def activation_index(token):
    digest = token_hash(token)
    with bearer_context("activation", digest):
        index = (
            GuardianActivation.objects.filter(token_hash=digest)
            .values(
                "id",
                "school_id",
                "student_id",
                "request_id",
            )
            .first()
        )
    if index is None:
        raise ApiError(
            "ACTIVATION_INVALID", "رابط التفعيل غير صالح أو انتهت صلاحيته.", status_code=404
        )
    return index


def _validate_activation(
    activation, item, student, school, *, for_delivery=False, allow_family=False,
):
    require_feature(school, "PARENT_PORTAL")
    if (
        (not allow_family and hasattr(activation, "family_child"))
        or activation.used_at
        or activation.revoked_at
        or activation.expires_at <= timezone.now()
        or item.status != RegistrationStatus.APPROVED
        or item.student_id != student.id
        or item.identifier_hash != student.national_id_lookup_hash
        or item.custody_revision != student.custody_revision
        or (item.contact_bound and activation.contact_revision != student.guardian_contact_revision)
        or school.status != SchoolStatus.ACTIVE
        or get_school_access_mode(school) != FULL
        or (
            activation.delivery_channel == "EMAIL"
            and (
                activation.email_hash != item.email_hash
                or not activation.email_hash
                or activation.delivery_status not in (
                    {"PENDING"} if for_delivery else {"SENDING", "SENT", "UNKNOWN"}
                )
            )
        )
    ):
        raise ApiError(
            "ACTIVATION_INVALID", "رابط التفعيل غير صالح أو انتهت صلاحيته.", status_code=409
        )


def inspect_activation(token, *, user=None):
    index = activation_index(token)
    with tenant_context(school_id=index["school_id"]):
        activation = GuardianActivation.objects.select_related("school", "request", "student").get(
            id=index["id"],
            school_id=index["school_id"],
        )
        _validate_activation(activation, activation.request, activation.student, activation.school)
        existing = User.objects.filter(
            mobile=decrypt_value(activation.request.mobile_encrypted)
        ).first()
        needs_email_proof = False
        if (
            existing and activation.delivery_channel == "EMAIL"
            and user is not None and user.is_authenticated and user.id == existing.id
        ):
            from parents.email_recovery_models import AccountRecoveryEmail
            from parents.email_recovery_services import email_scope

            with email_scope(user_id=existing.id):
                needs_email_proof = not AccountRecoveryEmail.objects.filter(
                    user_id=existing.id, verified_at__isnull=False,
                ).exists()
        return {
            "status": "VALID",
            "school_name": activation.school.name,
            "account_exists": existing is not None,
            "requires_login": bool(
                existing and (user is None or not user.is_authenticated or user.id != existing.id)
            ),
            "verifies_email": activation.delivery_channel == "EMAIL",
            "requires_current_password": needs_email_proof,
        }


def activation_account(*, item, user, new_password, confirm_password, request):
    mobile = decrypt_value(item.mobile_encrypted)
    existing = User.objects.select_for_update().filter(mobile=mobile).first()
    if existing:
        if (
            user is None
            or not user.is_authenticated
            or user.id != existing.id
            or not existing.is_active
            or not constant_time_compare(
                user.get_session_auth_hash(), existing.get_session_auth_hash()
            )
            or (
                request is not None
                and not constant_time_compare(
                    request.session.get("_auth_user_hash", ""), existing.get_session_auth_hash()
                )
            )
        ):
            raise ApiError(
                "EXISTING_ACCOUNT_LOGIN_REQUIRED",
                "سجّل الدخول إلى حسابك الحالي لإتمام الربط.",
                status_code=403,
            )
        from accounts.api.views import require_password_changed

        require_password_changed(existing)
        account = existing
    else:
        if not new_password or new_password != confirm_password:
            raise ApiError("VALIDATION_ERROR", "أدخل كلمة مرور وتأكيداً مطابقاً.")
        account = User(mobile=mobile, first_name=item.name)
        try:
            validate_password(new_password, user=account)
        except ValidationError as exc:
            raise ApiError(
                "VALIDATION_ERROR",
                "كلمة المرور لا تستوفي متطلبات الأمان.",
                details={"new_password": exc.messages},
            ) from exc
        account.set_password(new_password)
        try:
            with transaction.atomic():
                account.save()
        except IntegrityError as exc:
            raise ApiError(
                "EXISTING_ACCOUNT_LOGIN_REQUIRED",
                "سجّل الدخول إلى حسابك الحالي.",
                status_code=409,
            ) from exc
    return account, existing


def apply_activation_relation(*, account, item, activation, student):
    relation, created = GuardianStudentRelation.objects.select_for_update().get_or_create(
        school=activation.school,
        student=student,
        user=account,
    )
    if created:
        for field in ACCESS_FIELDS:
            if field in item.access_policy:
                setattr(relation, field, item.access_policy[field])
    elif relation.status != RelationStatus.ACTIVE and relation.updated_at >= item.approved_at:
        raise ApiError(
            "ACTIVATION_INVALID",
            "تغيّرت حالة العلاقة. راجع المدرسة لاستكمال التفعيل.",
            status_code=409,
        )
    relation.status = RelationStatus.ACTIVE
    relation.relationship_type = item.relationship_type
    relation.approved_by = item.approved_by
    relation.approved_at = item.approved_at
    relation.approval_revision += 1
    relation.contact_bound = item.contact_bound
    relation.contact_revision = student.guardian_contact_revision
    relation.approved_contact_hash = item.approved_contact_hash
    relation.verification_note = item.verification_note
    relation.suspended_at = None
    relation.suspension_reason = ""
    relation.revoked_at = None
    relation.revoked_by = None
    relation.save()
    activation.used_at = timezone.now()
    activation.activated_user = account
    activation.save(update_fields=["used_at", "activated_user", "updated_at"])
    item.status = RegistrationStatus.ACTIVATED
    item.requested_by = account
    item.save(update_fields=["status", "requested_by", "updated_at"])
    return relation


def complete_activation(
    *, token, user=None, new_password=None, confirm_password=None,
    current_password=None, request=None,
):
    index = activation_index(token)
    with tenant_context(school_id=index["school_id"]), transaction.atomic():
        lock_parent_school(index["school_id"])
        student = Student.objects.select_for_update().get(
            id=index["student_id"], school_id=index["school_id"]
        )
        item = GuardianRegistrationRequest.objects.select_for_update().get(id=index["request_id"])
        activation = (
            GuardianActivation.objects.select_for_update(of=("self",))
            .select_related("school")
            .get(id=index["id"])
        )
        _validate_activation(activation, item, student, activation.school)
        account, existing = activation_account(
            item=item, user=user, new_password=new_password,
            confirm_password=confirm_password, request=request,
        )
        relation = apply_activation_relation(
            account=account, item=item, activation=activation, student=student,
        )
        if activation.delivery_channel == "EMAIL":
            from parents.activation_email import verify_activation_email

            verify_activation_email(
                account, activation, item, token, existing=existing is not None,
                current_password=current_password,
            )
        elif item.email_encrypted:
            from parents.email_recovery_services import enroll_registration_email

            enroll_registration_email(
                account, decrypt_value(item.email_encrypted), new_account=existing is None
            )
        record_event(
            "PARENT_RELATION_ACTIVATED",
            school=activation.school,
            actor=account,
            request=request,
            target_type="GuardianStudentRelation",
            target_id=relation.id,
        )
        return account


@transaction.atomic
def update_guardian_permissions(*, school, membership, relation_id, data, request=None,
                                custody_confirmed=False):
    _require_staff(school, membership)
    if "SCHOOL_MANAGER" not in membership.role_codes():
        raise ApiError("PERMISSION_DENIED", "إدارة الصلاحيات متاحة لمدير المدرسة.", status_code=403)
    lock_parent_school(school.id)
    queryset = GuardianStudentRelation.objects.filter(school=school)
    student_id = queryset.filter(id=relation_id).values_list("student_id", flat=True).first()
    if student_id is None:
        raise ApiError("NOT_FOUND", "العلاقة غير متاحة.", status_code=404)
    student = Student.objects.select_for_update().get(school=school, id=student_id)
    relation = queryset.select_for_update().get(id=relation_id, student=student)
    if relation.approval_revision != data["expected_revision"]:
        raise ApiError(
            "GUARDIAN_PERMISSIONS_CHANGED",
            "تغيّرت الصلاحيات. أعد فتح العلاقة للمراجعة.",
            status_code=409,
        )
    if student.merged_into_id or (
        (data["receive_absence_sms"] or data["pickup_allowed"])
        and relation.status != RelationStatus.ACTIVE
    ):
        raise ApiError(
            "GUARDIAN_RELATION_INACTIVE",
            "فعّل العلاقة قبل تخويل الاستلام أو الرسائل النصية.",
            status_code=409,
        )
    if (
        student.custody_revision or relation.is_custodian or data["is_custodian"]
        or data.get("formal_restriction")
    ) and not custody_confirmed:
        if data.get("formal_restriction"):
            # A verified protective restriction takes effect immediately. Any grant still
            # waits for the second reviewer, including restoration after a declined review.
            switches = (
                "can_view",
                "can_submit",
                "receive_notifications",
                "receive_absence_sms",
                "pickup_allowed",
            )
            for field in switches:
                setattr(relation, field, getattr(relation, field) and data[field])
            relation.approval_revision += 1
            relation.save(update_fields=[*switches, "approval_revision", "updated_at"])
            if data["manage_sms"]:
                student.guardian_sms_managed = True
                student.save(update_fields=["guardian_sms_managed"])
            data = {**data, "expected_revision": relation.approval_revision}
        return propose_custody(
            student=student, membership=membership, kind=CustodyReview.Kind.PERMISSIONS,
            data=data, relation=relation, request=request,
        )
    if data["receive_absence_sms"]:
        queryset.filter(student=student, receive_absence_sms=True).exclude(id=relation.id).update(
            receive_absence_sms=False,
            approval_revision=F("approval_revision") + 1,
            updated_at=timezone.now(),
        )
    if data["manage_sms"] or data["receive_absence_sms"]:
        student.guardian_sms_managed = True
    if data["manage_pickup"] or data["pickup_allowed"]:
        student.guardian_pickup_managed = True
    student.save(update_fields=["guardian_sms_managed", "guardian_pickup_managed", "updated_at"])
    for field in PERMISSION_FIELDS:
        setattr(relation, field, data[field])
    if not relation.pickup_allowed:
        relation.pickup_id_last4 = ""
    relation.approval_revision += 1
    relation.verification_note = data["verification_note"]
    relation.approved_by = membership.user
    relation.approved_at = timezone.now()
    relation.save()
    record_event(
        "PARENT_PERMISSIONS_UPDATED", school=school, actor=membership.user, request=request,
        target_type="GuardianStudentRelation", target_id=relation.id,
        metadata={"revision": relation.approval_revision, **{
            field: getattr(relation, field) for field in PERMISSION_FIELDS
            if field not in {"pickup_id_last4", "authority_reference"}
        }},
    )
    return relation


def _has_custom_permissions(relation, student):
    return (
        relation.is_custodian or bool(relation.authority_reference) or not relation.can_view
        or not relation.can_submit or not relation.receive_notifications
        or student.guardian_sms_managed or student.guardian_pickup_managed
    )


def decide_relation(
    *, school, membership, relation_id, data, request=None, custody_confirmed=False
):
    _require_staff(school, membership)
    index = (
        GuardianStudentRelation.objects.filter(id=relation_id, school=school)
        .values("student_id")
        .first()
    )
    if index is None:
        raise ApiError("NOT_FOUND", "المورد المطلوب غير موجود.", status_code=404)
    with transaction.atomic():
        lock_parent_school(school.id)
        student = Student.objects.select_for_update().get(id=index["student_id"], school=school)
        relation = GuardianStudentRelation.objects.select_for_update().get(
            id=relation_id, school=school
        )
        if data["status"] == "ACTIVE":
            if (
                _has_custom_permissions(relation, student)
                and "SCHOOL_MANAGER" not in membership.role_codes()
            ):
                raise ApiError(
                    "PERMISSION_DENIED",
                    "إعادة اعتماد هذه العلاقة تتطلب مدير المدرسة.",
                    status_code=403,
                )
            if len(data.get("verification_note", "").strip()) < 10:
                raise ApiError("VERIFICATION_REQUIRED", "وثّق إعادة التحقق من صاحب الصفة.")
            relation.contact_bound = data.get("contact_bound", relation.contact_bound)
            if relation.contact_bound and relation.user.mobile != normalized_contact(
                student.guardian_mobile
            ):
                raise ApiError("CONTACT_MISMATCH", "يلزم التحقق المستقل عند اختلاف رقم التواصل.")
            if student.custody_revision and not custody_confirmed:
                review = propose_custody(
                    student=student, membership=membership, kind=CustodyReview.Kind.RELATION,
                    data=data, relation=relation, request=request,
                )
                return {
                    "id": relation.id,
                    "status": relation.status,
                    "custody_review_id": review.id,
                }
            relation.contact_revision = student.guardian_contact_revision
            relation.approved_contact_hash = contact_hash(
                normalized_contact(student.guardian_mobile)
            )
            relation.approval_revision += 1
            relation.approved_by = membership.user
            relation.approved_at = timezone.now()
            relation.verification_note = data["verification_note"]
            relation.suspended_at = None
            relation.suspension_reason = ""
            relation.revoked_at = None
            relation.revoked_by = None
        elif data["status"] == "REVOKED":
            relation.revoked_at = timezone.now()
            relation.revoked_by = membership.user
            relation.suspension_reason = data["reason"]
        else:
            relation.suspended_at = timezone.now()
            relation.suspension_reason = data["reason"]
        relation.status = data["status"]
        relation.save()
        if student.custody_revision and data["status"] != "ACTIVE":
            advance_custody(student)
        from parents.request_models import ParentNotification

        if relation.status == RelationStatus.ACTIVE:
            ParentNotification.objects.filter(
                relation=relation,
                kind="RELATION_STATUS",
                requires_action=True,
                action_completed_at__isnull=True,
            ).update(action_completed_at=timezone.now(), updated_at=timezone.now())
        ParentNotification.objects.get_or_create(
            school=school,
            relation=relation,
            user=relation.user,
            dedup_key=f"relation:{relation.id}:{relation.status}:{relation.updated_at.timestamp()}",
            defaults={
                "kind": "RELATION_STATUS",
                "title": "تغيّرت حالة علاقة أحد الأبناء",
                "body": "راجع المدرسة لاستكمال التحقق عند الحاجة.",
                "requires_action": False,
            },
        )
        record_event(
            "PARENT_RELATION_REVIEWED",
            school=school,
            actor=membership.user,
            request=request,
            target_type="GuardianStudentRelation",
            target_id=relation.id,
            metadata={"status": relation.status, "approval_revision": relation.approval_revision},
        )
    return {"id": relation.id, "status": relation.status}
