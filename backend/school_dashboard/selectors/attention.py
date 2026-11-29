"""قائمة «يحتاج متابعة» — طابور عمل تشغيلي لا تصنيف خطورة (بنود 52-55).

كل عنصر يمثل **إجراءً إداريًا مطلوبًا الآن**، وليس حكمًا على طالب. لا درجات
خطر ولا ترتيب طلاب ولا أي قرار تلقائي — الأولوية هنا للترتيب البصري فقط.

مشتقة بالكامل من الاستعلامات القائمة: لا جدول ولا Read Model مخزّن (بند 54).
"""

from urllib.parse import urlencode

from django.db.models import Count, Max

from attendance.models import AttendanceSessionStatus
from attendance.selectors.monitoring import (
    NOT_STARTED,
    OVERDUE,
    get_current_section_attendance_statuses,
)
from audit.models import AuditAction, AuditLog
from common.errors import ApiError
from excuses.models import AbsenceExcuse, AbsenceExcuseStatus
from memberships.models import SchoolRole
from parents.models import AttendanceCorrectionRequest, ParentExcuseRequest
from parents.request_models import ParentRequestStatus
from referrals.models import ReferralStatus, StudentReferral
from student_warnings.models import StudentWarning, WarningRuleType

#: سقف العناصر المعروضة لكل نوع — طابور عمل لا تقرير شامل
MAX_ITEMS_PER_KIND = 10

PRIORITY_HIGH = "HIGH"
PRIORITY_NORMAL = "NORMAL"
WARNING_RESTORED = "WARNING_RESTORED_AFTER_EXCUSE_CANCELLATION"


def _item(*, kind, entity_type, entity_id, reason_code, text, priority, target_url,
          occurred_at=None) -> dict:
    return {
        "kind": kind,
        "entity_type": entity_type,
        "entity_id": entity_id,
        "reason_code": reason_code,
        "display_text": text,
        "priority": priority,  # للترتيب البصري فقط — ليست تقييمًا
        "target_url": target_url,
        "occurred_at": occurred_at,
    }


def overdue_sections(*, school) -> list[dict]:
    """فصول تجاوزت مهلة التحضير في الحصة الجارية."""
    monitoring = get_current_section_attendance_statuses(school=school)
    period = monitoring["period"]
    if period is None:
        return []
    items = []
    for row in monitoring.get("sections", []):
        if row["timeliness_status"] != OVERDUE:
            continue
        # الاعتماد المتأخر حقيقة تاريخية تعرض في شاشة المتابعة، لكنه لم يعد
        # مهمة مفتوحة في طابور الإجراءات بعد اعتماد الفصل.
        if row["attendance_status"] == AttendanceSessionStatus.SUBMITTED:
            continue
        not_started = row["attendance_status"] == NOT_STARTED
        department_label = f" / {row['department']}" if row.get("department") else ""
        query = urlencode({
            "date": monitoring["date"],
            "period": period["sequence"],
            "status": "OVERDUE_OPEN",
            "section": row["section_id"],
        })
        items.append(
            _item(
                kind="ATTENDANCE_OVERDUE",
                entity_type="SECTION",
                entity_id=row["section_id"],
                reason_code="SECTION_NOT_SUBMITTED" if not_started else "SECTION_LATE",
                text=(
                    f"{row['grade_name']} / فصل {row['section_name']}"
                    f"{department_label} — "
                    f"متأخر {row['minutes_overdue']} دقيقة"
                ),
                priority=PRIORITY_HIGH if not_started else PRIORITY_NORMAL,
                target_url=f"/attendance/monitoring?{query}",
            )
        )
    return items[:MAX_ITEMS_PER_KIND]


def pending_excuses(*, school) -> list[dict]:
    """أعذار بانتظار البت — تأخير البت يبقي الغياب «بدون عذر» بلا وجه حق."""
    rows = (
        AbsenceExcuse.objects.filter(school=school, status=AbsenceExcuseStatus.PENDING)
        .select_related("student")
        .order_by("recorded_at")[:MAX_ITEMS_PER_KIND]
    )
    return [
        _item(
            kind="EXCUSE_PENDING",
            entity_type="EXCUSE",
            entity_id=row.id,
            reason_code="EXCUSE_AWAITING_DECISION",
            text=f"عذر بانتظار الاعتماد — {row.student.full_name}",
            priority=PRIORITY_NORMAL,
            target_url=f"/excuses?excuse={row.id}",
            occurred_at=row.recorded_at.isoformat(),
        )
        for row in rows
    ]


def unassigned_referrals(*, school) -> list[dict]:
    """إحالات معلم لم تجد وكيلًا مطابقًا في توزيع الصفوف والفصول."""
    rows = (
        StudentReferral.objects.filter(
            school=school,
            status=ReferralStatus.PENDING_VICE,
            assigned_vice_membership__isnull=True,
        )
        .select_related("student")
        .order_by("created_at")[:MAX_ITEMS_PER_KIND]
    )
    return [
        _item(
            kind="REFERRAL_UNASSIGNED",
            entity_type="REFERRAL",
            entity_id=row.id,
            reason_code="REFERRAL_NEEDS_VICE_PRINCIPAL",
            text=f"إحالة تحتاج تعيين وكيل مسؤول — {row.student.full_name}",
            priority=PRIORITY_HIGH,
            target_url=f"/referrals?referral={row.id}",
            occurred_at=row.created_at.isoformat(),
        )
        for row in rows
    ]


def vice_referrals(*, school, membership) -> list[dict]:
    rows = (
        StudentReferral.objects.filter(
            school=school,
            assigned_vice_membership=membership,
            status__in=(ReferralStatus.PENDING_VICE, ReferralStatus.UNDER_VICE_REVIEW),
        )
        .select_related("student")
        .order_by("created_at", "id")[:MAX_ITEMS_PER_KIND]
    )
    return [
        _item(
            kind="REFERRAL_ASSIGNED",
            entity_type="REFERRAL",
            entity_id=row.id,
            reason_code=row.status,
            text=f"{row.student.full_name} — {row.get_status_display()}",
            priority=PRIORITY_NORMAL,
            target_url=f"/referrals?referral={row.id}",
            occurred_at=row.created_at.isoformat(),
        )
        for row in rows
    ]


def _restored_warning_levels(*, school, year_id, rows):
    from student_warnings.selectors.eligibility import DUE

    candidates = {
        str(row["student_id"]): {
            level for level, state in row["levels"].items() if state["state"] == DUE
        }
        for row in rows
        if row["warning_type"] == WarningRuleType.UNEXCUSED_FULL_DAY_ABSENCE
    }
    if not candidates:
        return {}

    events = list(AuditLog.objects.filter(
        school=school,
        action=AuditAction.WARNING_ELIGIBILITY_RESTORED,
        target_type="Student",
        target_id__in=candidates,
        metadata__academic_year_id=year_id,
    ).order_by("-created_at", "-id").values_list("target_id", "created_at", "metadata"))
    if not events:
        return {}

    # Issuing a warning resolves its alert, even if that warning is later voided.
    latest_issue = {
        (str(row["student_id"]), row["level"]): row["latest"]
        for row in StudentWarning.objects.filter(
            school=school,
            academic_year_id=year_id,
            warning_type=WarningRuleType.UNEXCUSED_FULL_DAY_ABSENCE,
            student_id__in={int(student_id) for student_id, _, _ in events},
        ).values("student_id", "level").annotate(latest=Max("issued_at"))
    }
    restored = {}
    for student_id, occurred_at, metadata in events:
        if student_id in restored:
            continue
        for level in reversed(metadata["levels"]):
            issued_at = latest_issue.get((student_id, level))
            if level in candidates[student_id] and (issued_at is None or issued_at < occurred_at):
                restored[student_id] = (level, occurred_at.isoformat())
                break
    return restored


def warning_due_students(*, school) -> list[dict]:
    """طلاب بلغوا عتبة إنذار ولم يصدر لهم — **عرض فقط، لا إصدار تلقائي** (بند 36)."""
    from student_warnings.selectors.eligibility import (
        eligibility_dashboard,
        warning_eligibility_url,
    )

    try:
        result = eligibility_dashboard(school=school, status_filter="due", page_size=None)
    except ApiError as error:
        if error.code == "ACTIVE_ACADEMIC_YEAR_REQUIRED":
            return []
        raise
    rows = result["results"]
    restored = _restored_warning_levels(
        school=school, year_id=result["academic_year"]["id"], rows=rows
    )

    def restored_context(row):
        if row["warning_type"] == WarningRuleType.UNEXCUSED_FULL_DAY_ABSENCE:
            return restored.get(str(row["student_id"]))
        return None

    rows.sort(key=lambda row: (restored_context(row) or (None, ""))[1], reverse=True)
    items = []
    for row in rows[:MAX_ITEMS_PER_KIND]:
        context = restored_context(row)
        text = (
            f"{row['full_name']} — عاد استحقاق {context[0]} بعد إلغاء العذر"
            if context
            else f"{row['full_name']} — بلغ عتبة "
                 f"{row['highest_due_level']} ({row['current_value']})"
        )
        items.append(_item(
            kind="WARNING_DUE",
            entity_type="STUDENT",
            entity_id=row["student_id"],
            reason_code=WARNING_RESTORED if context else "WARNING_THRESHOLD_REACHED",
            text=text,
            priority=PRIORITY_HIGH,
            target_url=warning_eligibility_url(row["student_id"], row["warning_type"]),
            occurred_at=context[1] if context else None,
        ))
    return items


def counseling_items(*, school) -> list[dict]:
    """عناصر الإرشاد (طلبات معلمين متأخرة، حالات بلا نشاط) — فاصل المرحلة 14."""
    from django.apps import apps

    if not apps.is_installed("counseling"):
        return []
    from school_dashboard.selectors import counseling_bridge

    return counseling_bridge.attention_items(school=school)


def pending_family_requests(*, school, model, request_type) -> list[dict]:
    """School review queue; never copy request text, attachments or global contacts."""
    rows = (
        model.objects.filter(
            school=school, status__in=(ParentRequestStatus.PENDING, ParentRequestStatus.NEEDS_INFO)
        )
        .select_related("student")
        .order_by("created_at", "id")[:MAX_ITEMS_PER_KIND]
    )
    label = "عذر ولي أمر" if request_type == "EXCUSE" else "طلب تصحيح حضور"
    return [
        _item(
            kind=f"PARENT_{request_type}_PENDING",
            entity_type=f"PARENT_{request_type}_REQUEST",
            entity_id=row.id,
            reason_code="FAMILY_AWAITING_INFORMATION"
            if row.status == "NEEDS_INFO"
            else "FAMILY_AWAITING_SCHOOL_REVIEW",
            text=(
                f"{label} "
                f"{'يحتاج استكمالاً' if row.status == 'NEEDS_INFO' else 'بانتظار المراجعة'} "
                f"— {row.student.full_name}"
            ),
            priority=PRIORITY_NORMAL,
            target_url=f"/parent-management?tab=requests&type={request_type}&request={row.id}",
            occurred_at=row.created_at.isoformat(),
        )
        for row in rows
    ]


def attention_queue(*, school, roles, membership=None) -> dict:
    """طابور العمل الموحد — مرتب بالأولوية البصرية ثم النوع."""
    is_manager = SchoolRole.SCHOOL_MANAGER in roles
    is_vice = SchoolRole.VICE_PRINCIPAL in roles
    deputy = is_vice and not is_manager and membership is not None
    groups = {
        "attendance_overdue": overdue_sections(school=school),
        "warning_due": warning_due_students(school=school),
        "excuse_pending": pending_excuses(school=school),
        "referral_unassigned": unassigned_referrals(school=school) if is_manager else [],
        "referral_assigned": (
            vice_referrals(school=school, membership=membership)
            if deputy else []
        ),
        "counseling": counseling_items(school=school) if is_manager else [],
        "parent_excuse_pending": pending_family_requests(
            school=school, model=ParentExcuseRequest, request_type="EXCUSE"
        ),
        "parent_correction_pending": pending_family_requests(
            school=school, model=AttendanceCorrectionRequest, request_type="CORRECTION"
        ),
    }
    items = [item for group in groups.values() for item in group]
    items.sort(
        key=lambda row: (
            row["reason_code"] != WARNING_RESTORED,
            row["priority"] != PRIORITY_HIGH,
            row["kind"],
        )
    )
    payload = {
        "total": len(items),
        "counts": {key: len(value) for key, value in groups.items()},
        "items": items,
        "item_cap_per_kind": MAX_ITEMS_PER_KIND,
    }
    if deputy:
        payload["vice_scope"] = membership.vice_principal_scope_assignments.filter(
            school=school,
        ).aggregate(grades=Count("grade"), sections=Count("section"))
    return payload
