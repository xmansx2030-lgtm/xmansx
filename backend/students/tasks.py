"""مهام Celery للاستيراد.

Tenant safety: المهمة تستلم job_id فقط وتستمد المدرسة/العام من الـ Job الموثوق —
لا school_id خام من المستخدم (لا يوجد request.school هنا).
Idempotency: فحص الحالة قبل العمل — إعادة تشغيل المهمة لا تكرر معالجة منتهية.
لا retry تلقائي لأخطاء الملف نفسه (invalid/duplicate) — هي أخطاء مستخدم نهائية.
"""

import logging

from celery import shared_task
from django.db import transaction
from django.utils import timezone

from audit.models import AuditAction
from audit.services import record_event

logger = logging.getLogger("xmansx.imports")


@shared_task(name="students.process_import_job", ignore_result=True)
def process_import_job(job_id: int) -> str:
    from common.errors import ApiError
    from common.excel_security import EMPTY_FILE_MESSAGE
    from common.tenant_rls import tenant_context
    from students.models import ImportJobStatus, StudentImportJob, StudentImportRow
    from students.services.imports import comparison, parser, validation

    # The queue carries an opaque job id. Resolve its trusted tenant under the
    # narrow system bypass, then do all business reads/writes inside that tenant.
    with tenant_context(bypass=True):
        school_id = StudentImportJob.objects.filter(id=job_id).values_list(
            "school_id", flat=True
        ).first()
    if school_id is None:
        return "skipped"

    with tenant_context(school_id=school_id), transaction.atomic():
        job = (
            StudentImportJob.objects.select_for_update()
            .select_related("school", "academic_year")
            .filter(id=job_id)
            .first()
        )
        if job is None or job.status != ImportJobStatus.PROCESSING:
            return "skipped"  # idempotent: أعيد تشغيلها أو ألغيت

        try:
            with job.file.open("rb") as file_obj:
                header_row = int(job.summary.get("header_row", 1))
                raw_rows = parser.read_rows(
                    file_obj,
                    start_row=header_row + 1,
                    import_format=job.summary.get("import_format", "TABULAR"),
                    source_sheet=next(iter(job.summary.get("source_sheet_names", [])), ""),
                )

            if not raw_rows:
                raise ApiError("IMPORT_EMPTY_FILE", EMPTY_FILE_MESSAGE)
            normalized = [
                {
                    **validation.build_normalized_row(row.number, row.values, job.column_mapping),
                    "source_sheet": row.source_sheet,
                    "source_row": row.source_row,
                }
                for row in raw_rows
            ]
            validation.mark_duplicates_in_file(normalized)
            result = comparison.categorize_rows(job.school, job.academic_year, normalized)

            job.rows.all().delete()  # idempotency لإعادة المعالجة
            StudentImportRow.objects.bulk_create(
                StudentImportRow(
                    job=job,
                    row_number=row["row_number"],
                    national_id_encrypted=row["national_id_encrypted"],
                    national_id_hash=row["national_id_hash"],
                    data={
                        k: v for k, v in row.items()
                        if k not in (
                            "national_id_encrypted", "national_id_hash",
                            "errors", "row_number",
                        )
                    },
                    status=row["status"],
                    error_codes=row["errors"],
                    error_message=validation.error_message_for(row["errors"]),
                )
                for row in result["rows"]
            )

            summary = result["summary"]
            from subscriptions.usage import student_capacity_preview

            summary["student_capacity"] = student_capacity_preview(
                job.school, adding=summary["new"]
            )
            job.total_rows = len(result["rows"])
            job.valid_rows = (
                job.total_rows
                - summary["errors"]
                - summary["duplicates"]
                - summary["auto_resolved_duplicates"]
            )
            job.invalid_rows = summary["errors"]
            job.duplicate_rows = summary["duplicates"]
            job.summary = {
                **job.summary,
                **summary,
                "missing_names": result["missing"],
            }
            job.status = ImportJobStatus.READY_FOR_REVIEW
            job.validated_at = timezone.now()
            job.save()

            record_event(
                AuditAction.STUDENT_IMPORT_VALIDATED,
                school=job.school,
                actor=job.uploaded_by,
                target_type="StudentImportJob",
                target_id=job.id,
                metadata={"total_rows": job.total_rows, "errors": job.invalid_rows},
            )
            return "ready"

        except ApiError as exc:
            _fail(job, exc.code)
            return "failed"
        except Exception:
            # Stack trace للسجلات/Sentry فقط — المستخدم يرى رمزًا آمنًا
            logger.exception("import job %s parsing failed", job.id)
            _fail(job, "INVALID_IMPORT_FILE")
            return "failed"


@shared_task(name="students.commit_import_job", ignore_result=True)
def commit_student_import_job(job_id: int, actor_id: int | None = None) -> str:
    """اعتماد ملف الطلاب في الخلفية حتى لا يرتبط نجاحه بعمر طلب المتصفح."""
    from accounts.models import User
    from common.errors import ApiError
    from common.tenant_rls import tenant_context
    from students.models import ImportJobStatus, StudentImportJob
    from students.services.imports import commit as commit_service

    with tenant_context(bypass=True):
        job_info = (
            StudentImportJob.objects.filter(id=job_id)
            .values("school_id", "status")
            .first()
        )
        actor = User.objects.filter(id=actor_id).first() if actor_id is not None else None
    if job_info is None:
        return "skipped"
    if job_info["status"] == ImportJobStatus.COMPLETED:
        return "skipped"

    try:
        with tenant_context(school_id=job_info["school_id"], user_id=actor_id):
            commit_service.commit_import(
                job_id=job_id,
                actor=actor,
                request=None,
                allow_importing=True,
            )
        return "completed"
    except ApiError as exc:
        # أخطاء الأعمال تثبت حالتها داخل خدمة الاعتماد: stale/limit/year/already.
        if exc.code == "IMPORT_ALREADY_COMMITTED":
            return "skipped"
        return exc.code
    except Exception:
        logger.exception("student import job %s commit failed", job_id)
        with tenant_context(school_id=job_info["school_id"], user_id=actor_id):
            _fail_student_commit(job_id, "IMPORT_COMMIT_FAILED")
        return "failed"


@shared_task(name="students.run_purge_job", ignore_result=True)
def run_purge_job(job_id: int) -> str:
    """تنفيذ الحذف الجماعي بدفعات — tenant من الـ Job، idempotent بحالة الـ Job."""
    from django.utils import timezone

    from common.tenant_rls import tenant_context
    from students.models import PurgeJobStatus, StudentPurgeJob

    with tenant_context(bypass=True):
        school_id = StudentPurgeJob.objects.filter(id=job_id).values_list(
            "school_id", flat=True
        ).first()
    if school_id is None:
        return "skipped"

    with tenant_context(school_id=school_id), transaction.atomic():
        job = (
            StudentPurgeJob.objects.select_for_update()
            .select_related("school")
            .filter(id=job_id)
            .first()
        )
        if job is None or job.status != PurgeJobStatus.PENDING:
            return "skipped"  # retry لا يكرر عملية منتهية
        job.status = PurgeJobStatus.RUNNING
        job.started_at = timezone.now()
        job.save(update_fields=["status", "started_at", "updated_at"])

    with tenant_context(school_id=school_id):
        return _run_scoped_purge(job)


def _run_scoped_purge(job) -> str:
    """Continue a purge while PostgreSQL is pinned to the job's school."""
    from django.utils import timezone

    from audit.services import record_event
    from students.models import PurgeJobStatus, Student
    from students.services.purge import PURGE_BATCH_SIZE, purge_student

    ids = list(job.student_ids)
    deleted = failed = db_rows = storage_ok = storage_failed = 0

    for start in range(0, len(ids), PURGE_BATCH_SIZE):
        batch = ids[start:start + PURGE_BATCH_SIZE]
        # العزل: الطلاب من مدرسة الـ Job حصرًا (حتى لو تسللت معرفات غريبة)
        students = list(Student.objects.filter(school=job.school, id__in=batch))
        found_ids = {s.id for s in students}
        failed += len([i for i in batch if i not in found_ids])
        for student in students:
            try:
                rows, ok, bad = purge_student(student, actor=job.created_by, job_id=job.id)
                deleted += 1
                db_rows += rows
                storage_ok += ok
                storage_failed += bad
            except Exception:
                logger.exception("purge job %s: student purge failed", job.id)
                failed += 1
        job.processed_students = min(start + len(batch), len(ids))
        job.deleted_students = deleted
        job.failed_students = failed
        job.db_records_deleted = db_rows
        job.storage_objects_deleted = storage_ok
        job.storage_objects_failed = storage_failed
        job.save(
            update_fields=[
                "processed_students", "deleted_students", "failed_students",
                "db_records_deleted", "storage_objects_deleted",
                "storage_objects_failed", "updated_at",
            ]
        )

    if deleted == 0 and failed > 0:
        job.status = PurgeJobStatus.FAILED
        job.failed_at = timezone.now()
    elif failed > 0 or storage_failed > 0:
        # ملفات لم تنظف/طلاب فشلوا — لا ندعي COMPLETED
        job.status = PurgeJobStatus.PARTIALLY_FAILED
        job.completed_at = timezone.now()
    else:
        job.status = PurgeJobStatus.COMPLETED
        job.completed_at = timezone.now()
    job.student_ids = []  # خصوصية: لا معرفات قابلة للربط بعد الحذف
    job.save(
        update_fields=["status", "completed_at", "failed_at", "student_ids", "updated_at"]
    )

    record_event(
        "STUDENT_BULK_PURGE_COMPLETED",
        school=job.school,
        actor=job.created_by,
        target_type="StudentPurgeJob",
        target_id=job.id,
        metadata={
            "status": job.status,
            "reason": job.reason,
            "students": deleted,
            "failed": failed,
            "database_records": db_rows,
            "storage_objects": storage_ok,
            "storage_objects_failed": storage_failed,
        },  # لا اسم/هوية/جوال — أعداد فقط
    )
    return job.status


def _fail(job, error_code: str) -> None:
    from students.models import ImportJobStatus

    job.status = ImportJobStatus.FAILED
    job.error_code = error_code
    job.failed_at = timezone.now()
    job.save(update_fields=["status", "error_code", "failed_at", "updated_at"])
    record_event(
        AuditAction.STUDENT_IMPORT_FAILED,
        school=job.school,
        actor=job.uploaded_by,
        target_type="StudentImportJob",
        target_id=job.id,
        metadata={"error_code": error_code},
    )


def _fail_student_commit(job_id: int, error_code: str) -> None:
    from students.models import ImportJobStatus, StudentImportJob

    job = StudentImportJob.objects.filter(id=job_id).first()
    if job is None or job.status == ImportJobStatus.COMPLETED:
        return
    job.status = ImportJobStatus.FAILED
    job.error_code = error_code
    job.failed_at = timezone.now()
    job.save(update_fields=["status", "error_code", "failed_at", "updated_at"])
    record_event(
        AuditAction.STUDENT_IMPORT_FAILED,
        school=job.school,
        actor=job.uploaded_by,
        target_type="StudentImportJob",
        target_id=job.id,
        metadata={"error_code": error_code},
    )
