from django.db import transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone

from audit.models import AuditAction
from audit.services import record_event
from common.errors import ApiError
from staff.models import StaffImportJob, StaffImportStatus, StaffRowStatus
from staff.services.imports.pipeline import (
    build_normalized_row,
    categorize_rows,
    normalized_staged_rows,
    store_preview,
)

EDITABLE_STATUSES = {StaffRowStatus.ERROR, StaffRowStatus.DUPLICATE_IN_FILE}
FIELDS = ("full_name", "mobile", "employee_number", "job_title")


@transaction.atomic
def correct_row(*, job_id, row_number, school, actor, corrections, request=None):
    source = get_object_or_404(
        StaffImportJob.objects.select_for_update(), id=job_id, school=school
    )
    job = source
    if source.status == StaffImportStatus.COMPLETED:
        if source.summary.get("source_import_id"):
            raise ApiError("IMPORT_NOT_READY", "افتح تقرير الاستيراد الأصلي لتصحيح الصف.", 409)
        report_row = next(
            (row for row in source.summary.get("review_rows", [])
             if row["row_number"] == row_number),
            None,
        )
        if (
            report_row is None
            or report_row["status"] not in EDITABLE_STATUSES
            or row_number in source.summary.get("corrected_rows", [])
        ):
            raise ApiError("STAFF_IMPORT_ROW_NOT_EDITABLE", "هذا الصف غير متاح للتصحيح.", 409)
        if not corrections.get("full_name") or not corrections.get("mobile"):
            raise ApiError("VALIDATION_ERROR", "أدخل الاسم ورقم الجوال لاستكمال الصف.")
        job = _get_correction_draft(source, actor)
    elif source.status != StaffImportStatus.READY_FOR_REVIEW:
        raise ApiError("IMPORT_NOT_READY", "المعاينة غير جاهزة للتصحيح.", 409)

    staged = list(job.rows.all())
    normalized = normalized_staged_rows(staged)
    existing = next((row for row in normalized if row["row_number"] == row_number), None)
    if job == source:
        editable = existing and (
            existing["status"] in EDITABLE_STATUSES
            or (
                job.summary.get("source_import_id")
                and existing["status"] != StaffRowStatus.NEEDS_MANUAL_ACTION
            )
        )
        if not editable:
            raise ApiError(
                "STAFF_IMPORT_ROW_NOT_EDITABLE", "حدّث المعاينة لاختيار صف متاح للتصحيح.", 409
            )

    values = {**(existing or {}), **corrections}
    corrected = build_normalized_row(
        row_number, tuple(values.get(field) for field in FIELDS),
        {field: index for index, field in enumerate(FIELDS)},
    )
    if "mobile" in corrections and "INVALID_MOBILE" in corrected["errors"]:
        raise ApiError("INVALID_MOBILE", "رقم الجوال غير صالح.")
    if existing and "mobile" not in corrections and "INVALID_MOBILE" in existing["errors"]:
        corrected["errors"] = [
            "INVALID_MOBILE" if code == "MISSING_MOBILE" else code
            for code in corrected["errors"]
        ]
    result = categorize_rows(
        school, [row for row in normalized if row["row_number"] != row_number] + [corrected]
    )
    job.summary = {
        **job.summary,
        "preview_revision": job.summary.get("preview_revision", 0) + 1,
    }
    store_preview(job, result, staged)
    record_event(
        AuditAction.STAFF_IMPORT_VALIDATED,
        request=request, actor=actor, school=school,
        target_type="StaffImportJob", target_id=job.id,
        metadata={"corrected_row": row_number, "fields": sorted(corrections)},
    )
    return source, job, corrected


def _get_correction_draft(source, actor):
    draft = StaffImportJob.objects.select_for_update().filter(
        id=source.summary.get("correction_job_id"),
        school_id=source.school_id,
        status=StaffImportStatus.READY_FOR_REVIEW,
    ).first()
    if draft:
        return draft
    draft = StaffImportJob.objects.create(
        school_id=source.school_id,
        uploaded_by=actor,
        original_filename=source.original_filename,
        status=StaffImportStatus.READY_FOR_REVIEW,
        validated_at=timezone.now(),
        summary={
            **{key: source.summary[key] for key in (
                "header_row", "source_sheet_names", "workbook_sheet_count"
            ) if key in source.summary},
            "source_import_id": source.id,
        },
    )
    source.summary = {**source.summary, "correction_job_id": draft.id}
    source.save(update_fields=["summary", "updated_at"])
    return draft
