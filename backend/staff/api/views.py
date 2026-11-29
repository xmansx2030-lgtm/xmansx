"""واجهات دليل الموظفين والاستيراد.

الصلاحيات: MANAGER = إدارة كاملة؛ VICE = قراءة الدليل الأساسي (جوال مقنع)؛
COUNSELOR/TEACHER محجوبان. التفاصيل بالجوال الكامل للمدير فقط (سياسة موثقة).
لا يكشف أي endpoint مدارس المستخدم الأخرى أو أدواره فيها.
"""

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import IntegrityError, transaction
from django.shortcuts import get_object_or_404
from rest_framework import serializers
from rest_framework import status as http_status
from rest_framework.request import Request
from rest_framework.response import Response

from accounts.mobile import mask_mobile, normalize_mobile
from audit.models import AuditAction
from audit.services import record_event
from common.errors import ApiError
from common.excel_security import EMPTY_FILE_MESSAGE, read_header_candidates, validate_upload
from common.pagination import DefaultPagination
from memberships.api_base import SETTINGS_WRITE_ROLES, SchoolScopedAPIView
from memberships.models import SchoolRole
from staff.models import StaffImportJob, StaffImportRow, StaffImportStatus, StaffProfile
from staff.services import counselor_sections as counselor_section_service
from staff.services import management
from staff.services import manual as manual_service
from staff.services import vice_principal_scopes as vice_scope_service
from staff.services.directory import (
    COUNSELOR_SECTIONS_PREFETCH,
    VICE_PRINCIPAL_SCOPES_PREFETCH,
    staff_queryset,
)
from staff.services.imports import commit as commit_service
from staff.services.imports import mapping as mapping_service
from staff.services.imports import review as review_service
from staff.services.imports.pipeline import error_message_for
from staff.tasks import process_staff_import_job

MANAGER_ONLY = SETTINGS_WRITE_ROLES
DIRECTORY_READ_ROLES = (SchoolRole.SCHOOL_MANAGER, SchoolRole.VICE_PRINCIPAL)


class StaffPatchSerializer(serializers.Serializer):
    """حقول الملف الوظيفي فقط — لا school/user/membership (منع mass assignment)."""

    display_name = serializers.CharField(max_length=200, required=False)
    employee_number = serializers.CharField(
        max_length=30, required=False, allow_null=True, allow_blank=True
    )
    job_title = serializers.CharField(max_length=100, required=False, allow_blank=True)

    def validate_display_name(self, value):
        value = value.strip()
        if len(value) < 2:
            raise serializers.ValidationError("أدخل اسم الموظف كاملًا.")
        return value

    def validate_employee_number(self, value):
        return value.strip() if value is not None else None

    def validate_job_title(self, value):
        return value.strip()


class SchoolAssignableRoleField(serializers.ChoiceField):
    """يعرض أدوار الموظفين فقط، ويرد برسالة أعمال واضحة على محاولة تعيين مدير."""

    def to_internal_value(self, data):
        if data == SchoolRole.SCHOOL_MANAGER:
            raise ApiError(
                "SCHOOL_MANAGER_ASSIGNMENT_PLATFORM_ONLY",
                "لا يمكن إضافة مدير آخر من إدارة موظفي المدرسة. "
                "للمدرسة مدير واحد تتم إدارة حسابه من إدارة المنصة.",
                403,
            )
        return super().to_internal_value(data)


class StaffCreateSerializer(serializers.Serializer):
    display_name = serializers.CharField(max_length=200)
    mobile = serializers.CharField(max_length=30)
    employee_number = serializers.CharField(
        max_length=30, required=False, allow_blank=True
    )
    job_title = serializers.CharField(max_length=100, required=False, allow_blank=True)
    role = SchoolAssignableRoleField(choices=sorted(management.SCHOOL_ASSIGNABLE_ROLES))
    counselor_section_ids = serializers.ListField(
        child=serializers.IntegerField(min_value=1),
        required=False,
        allow_empty=True,
        default=list,
    )
    confirm_section_reassignment = serializers.BooleanField(default=False)
    vice_principal_grade_ids = serializers.ListField(
        child=serializers.IntegerField(min_value=1), required=False, allow_empty=True, default=list
    )
    vice_principal_section_ids = serializers.ListField(
        child=serializers.IntegerField(min_value=1), required=False, allow_empty=True, default=list
    )
    confirm_scope_reassignment = serializers.BooleanField(default=False)

    def validate_display_name(self, value):
        value = value.strip()
        if len(value) < 2:
            raise serializers.ValidationError("أدخل اسم الموظف كاملًا.")
        return value

    def validate_mobile(self, value):
        try:
            return normalize_mobile(value)
        except DjangoValidationError as exc:
            raise serializers.ValidationError(exc.messages[0]) from exc

    def validate_employee_number(self, value):
        return value.strip()

    def validate_job_title(self, value):
        return value.strip()

    def validate(self, attrs):
        if (
            attrs.get("role") != SchoolRole.COUNSELOR
            and attrs.get("counselor_section_ids")
        ):
            raise serializers.ValidationError(
                {"counselor_section_ids": "اختيار الفصول متاح للمرشد الطلابي فقط."}
            )
        if attrs.get("role") != SchoolRole.VICE_PRINCIPAL and (
            attrs.get("vice_principal_grade_ids")
            or attrs.get("vice_principal_section_ids")
        ):
            raise serializers.ValidationError(
                {"vice_principal_grade_ids": "اختيار نطاق الطلاب متاح للوكيل فقط."}
            )
        return attrs


class CounselorSectionsSerializer(serializers.Serializer):
    counselor_section_ids = serializers.ListField(
        child=serializers.IntegerField(min_value=1), allow_empty=True
    )
    confirm_section_reassignment = serializers.BooleanField(default=False)


class VicePrincipalScopesSerializer(serializers.Serializer):
    vice_principal_grade_ids = serializers.ListField(
        child=serializers.IntegerField(min_value=1), allow_empty=True
    )
    vice_principal_section_ids = serializers.ListField(
        child=serializers.IntegerField(min_value=1), allow_empty=True
    )
    confirm_scope_reassignment = serializers.BooleanField(default=False)


def _serialize_staff(
    profile: StaffProfile, *, full_mobile: bool, current_user_id: int | None = None
) -> dict:
    membership = profile.membership
    user = membership.user
    sections = (
        counselor_section_service.counselor_sections(membership)
        if SchoolRole.COUNSELOR in membership.role_codes()
        else []
    )
    vice_scopes = (
        vice_scope_service.vice_principal_scopes(membership)
        if SchoolRole.VICE_PRINCIPAL in membership.role_codes()
        else []
    )
    return {
        "id": profile.id,
        "display_name": profile.display_name,
        "employee_number": profile.employee_number,
        "job_title": profile.job_title,
        "mobile": user.mobile if full_mobile else mask_mobile(user.mobile),
        "roles": membership.role_codes(),
        "capabilities": membership.capability_codes(),
        "membership_status": membership.status,
        "joined_at": membership.joined_at.date().isoformat(),
        "is_active": profile.is_active,
        "is_current_user": membership.user_id == current_user_id,
        "counselor_sections": sections,
        "counselor_section_count": len(sections),
        "vice_principal_scopes": vice_scopes,
        "vice_principal_scope_count": len(vice_scopes),
    }


class StaffListView(SchoolScopedAPIView):
    read_roles = DIRECTORY_READ_ROLES
    write_roles = MANAGER_ONLY

    def get(self, request: Request) -> Response:
        queryset = staff_queryset(
            school=request.school,
            search=request.query_params.get("search", "").strip(),
            role=request.query_params.get("role", "").strip(),
            status=request.query_params.get("status", "").strip(),
        )
        paginator = DefaultPagination()
        page = paginator.paginate_queryset(queryset, request)
        # القائمة: جوال مقنع دائمًا (حتى للمدير) — الكامل في التفاصيل فقط
        return paginator.get_paginated_response(
            [
                _serialize_staff(
                    p, full_mobile=False, current_user_id=request.user.id
                )
                for p in page
            ]
        )

    def post(self, request: Request) -> Response:
        serializer = StaffCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        profile, temporary_password = manual_service.create_staff(
            school=request.school,
            data=serializer.validated_data,
            actor=request.user,
            request=request,
        )
        payload = _serialize_staff(
            profile, full_mobile=False, current_user_id=request.user.id
        )
        payload["temporary_password"] = temporary_password
        payload["invitation_sent"] = temporary_password is None
        return Response(payload, status=http_status.HTTP_201_CREATED)


class StaffDetailView(SchoolScopedAPIView):
    read_roles = MANAGER_ONLY  # التفاصيل (بجوال كامل) للمدير فقط — سياسة موثقة
    write_roles = MANAGER_ONLY

    def get_object(self, request, staff_id: int) -> StaffProfile:
        return get_object_or_404(
            StaffProfile.objects.select_related("membership__user").prefetch_related(
                "membership__roles",
                "membership__capabilities",
                COUNSELOR_SECTIONS_PREFETCH,
                VICE_PRINCIPAL_SCOPES_PREFETCH,
            ),
            id=staff_id,
            school=request.school,
        )

    def get(self, request: Request, staff_id: int) -> Response:
        profile = self.get_object(request, staff_id)
        return Response(
            _serialize_staff(
                profile, full_mobile=True, current_user_id=request.user.id
            )
        )

    def patch(self, request: Request, staff_id: int) -> Response:
        profile = self.get_object(request, staff_id)
        serializer = StaffPatchSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        changed = []
        for field, value in serializer.validated_data.items():
            if field == "employee_number" and value == "":
                value = None
            if getattr(profile, field) != value:
                setattr(profile, field, value)
                changed.append(field)
        if changed:
            profile.save()
            record_event(
                AuditAction.STAFF_PROFILE_UPDATED,
                request=request, actor=request.user, school=request.school,
                target_type="SchoolMembership", target_id=profile.membership_id,
                metadata={"changed_fields": changed},
            )
        return Response(
            _serialize_staff(
                profile, full_mobile=True, current_user_id=request.user.id
            )
        )

    def delete(self, request: Request, staff_id: int) -> Response:
        profile = self.get_object(request, staff_id)
        management.delete_staff(profile=profile, actor=request.user, request=request)
        return Response(status=http_status.HTTP_204_NO_CONTENT)


class StaffRolesView(StaffDetailView):
    http_method_names = ["post", "options"]

    def post(self, request: Request, staff_id: int) -> Response:
        profile = self.get_object(request, staff_id)
        role = str(request.data.get("role", "")).strip()
        management.add_role(
            membership=profile.membership, role=role, actor=request.user, request=request
        )
        profile.membership.refresh_from_db()
        return Response(
            _serialize_staff(
                self.get_object(request, staff_id),
                full_mobile=True,
                current_user_id=request.user.id,
            )
        )


class StaffCounselorSectionsView(StaffDetailView):
    http_method_names = ["get", "patch", "options"]

    def get(self, request: Request, staff_id: int) -> Response:
        return Response(
            _serialize_staff(
                self.get_object(request, staff_id),
                full_mobile=True,
                current_user_id=request.user.id,
            )
        )

    def patch(self, request: Request, staff_id: int) -> Response:
        profile = self.get_object(request, staff_id)
        serializer = CounselorSectionsSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        counselor_section_service.set_counselor_sections(
            school=request.school,
            membership=profile.membership,
            section_ids=serializer.validated_data["counselor_section_ids"],
            actor=request.user,
            confirm_reassignment=serializer.validated_data[
                "confirm_section_reassignment"
            ],
            request=request,
        )
        return Response(
            _serialize_staff(
                self.get_object(request, staff_id),
                full_mobile=True,
                current_user_id=request.user.id,
            )
        )


class StaffVicePrincipalScopesView(StaffDetailView):
    http_method_names = ["get", "patch", "options"]

    def get(self, request: Request, staff_id: int) -> Response:
        return Response(
            _serialize_staff(
                self.get_object(request, staff_id),
                full_mobile=True,
                current_user_id=request.user.id,
            )
        )

    def patch(self, request: Request, staff_id: int) -> Response:
        profile = self.get_object(request, staff_id)
        serializer = VicePrincipalScopesSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        vice_scope_service.set_vice_principal_scopes(
            school=request.school,
            membership=profile.membership,
            grade_ids=serializer.validated_data["vice_principal_grade_ids"],
            section_ids=serializer.validated_data["vice_principal_section_ids"],
            actor=request.user,
            confirm_reassignment=serializer.validated_data[
                "confirm_scope_reassignment"
            ],
            request=request,
        )
        return Response(
            _serialize_staff(
                self.get_object(request, staff_id),
                full_mobile=True,
                current_user_id=request.user.id,
            )
        )

class StaffRoleDeleteView(StaffDetailView):
    http_method_names = ["delete", "options"]

    def delete(self, request: Request, staff_id: int, role: str) -> Response:
        profile = self.get_object(request, staff_id)
        management.remove_role(
            membership=profile.membership, role=role, actor=request.user, request=request
        )
        return Response(
            _serialize_staff(
                self.get_object(request, staff_id),
                full_mobile=True,
                current_user_id=request.user.id,
            )
        )


class StaffMorningAttendanceCapabilityView(StaffDetailView):
    """منح/سحب تكليف التأخر الصباحي — مدير المدرسة فقط."""

    http_method_names = ["post", "delete", "options"]

    def post(self, request: Request, staff_id: int) -> Response:
        profile = self.get_object(request, staff_id)
        management.grant_morning_attendance(
            membership=profile.membership,
            actor=request.user,
            request=request,
        )
        return Response(
            _serialize_staff(
                self.get_object(request, staff_id),
                full_mobile=True,
                current_user_id=request.user.id,
            )
        )

    def delete(self, request: Request, staff_id: int) -> Response:
        profile = self.get_object(request, staff_id)
        management.revoke_morning_attendance(
            membership=profile.membership,
            actor=request.user,
            request=request,
        )
        return Response(
            _serialize_staff(
                self.get_object(request, staff_id),
                full_mobile=True,
                current_user_id=request.user.id,
            )
        )


class StaffSuspendView(StaffDetailView):
    http_method_names = ["post", "options"]

    def post(self, request: Request, staff_id: int) -> Response:
        profile = self.get_object(request, staff_id)
        management.suspend(membership=profile.membership, actor=request.user, request=request)
        return Response(
            _serialize_staff(
                self.get_object(request, staff_id),
                full_mobile=True,
                current_user_id=request.user.id,
            )
        )


class StaffActivateView(StaffDetailView):
    http_method_names = ["post", "options"]

    def post(self, request: Request, staff_id: int) -> Response:
        profile = self.get_object(request, staff_id)
        management.reactivate(
            membership=profile.membership, actor=request.user, request=request
        )
        return Response(
            _serialize_staff(
                self.get_object(request, staff_id),
                full_mobile=True,
                current_user_id=request.user.id,
            )
        )


class StaffReinviteView(StaffDetailView):
    http_method_names = ["post", "options"]

    def post(self, request: Request, staff_id: int) -> Response:
        profile = self.get_object(request, staff_id)
        management.reinvite(membership=profile.membership, actor=request.user, request=request)
        return Response(
            _serialize_staff(
                self.get_object(request, staff_id),
                full_mobile=True,
                current_user_id=request.user.id,
            )
        )


class StaffPasswordResetView(StaffDetailView):
    http_method_names = ["post", "options"]

    def post(self, request: Request, staff_id: int) -> Response:
        profile = self.get_object(request, staff_id)
        temporary_password = management.reset_teacher_password(
            membership=profile.membership,
            actor=request.user,
            request=request,
        )
        return Response(
            {
                "temporary_password": temporary_password,
                "must_change_password": True,
            }
        )


# ---------- الاستيراد ----------


def _serialize_job(job: StaffImportJob) -> dict:
    return {
        "id": job.id,
        "status": job.status,
        "original_filename": job.original_filename,
        "headers": job.headers,
        "header_row": int(job.summary.get("header_row", 1)),
        "source_sheet_names": job.summary.get("source_sheet_names", []),
        "workbook_sheet_count": job.summary.get("workbook_sheet_count"),
        "column_mapping": job.column_mapping,
        "suggested_mapping": job.summary.get("suggested_mapping"),
        "total_rows": job.total_rows,
        "valid_rows": job.valid_rows,
        "invalid_rows": job.invalid_rows,
        "duplicate_rows": job.duplicate_rows,
        "new_user_rows": job.new_user_rows,
        "existing_user_rows": job.existing_user_rows,
        "summary": {
            k: v
            for k, v in job.summary.items()
            if k not in (
                "suggested_mapping", "header_row", "source_sheet_names",
                "workbook_sheet_count", "review_rows",
                "source_import_id", "correction_job_id", "corrected_rows", "preview_revision",
            )
        },
        "source_import_id": job.summary.get("source_import_id"),
        "correction_job_id": job.summary.get("correction_job_id"),
        "corrected_count": len(job.summary.get("corrected_rows", [])),
        "preview_revision": job.summary.get("preview_revision", 0),
        "has_review_report": "review_rows" in job.summary,
        "error_code": job.error_code,
        "error_message": {
            "IMPORT_EMPTY_FILE": EMPTY_FILE_MESSAGE,
            "IMPORT_FILE_TOO_LARGE": "عدد صفوف الملف يتجاوز الحد المسموح.",
        }.get(job.error_code, ""),
        "created_at": job.created_at.isoformat(),
    }


class StaffImportUploadView(SchoolScopedAPIView):
    read_roles = MANAGER_ONLY
    write_roles = MANAGER_ONLY

    def get(self, request: Request) -> Response:
        jobs = StaffImportJob.objects.filter(school=request.school).order_by("-id")[:20]
        return Response([_serialize_job(j) for j in jobs])

    def post(self, request: Request) -> Response:
        uploaded = request.FILES.get("file")
        if uploaded is None:
            raise ApiError("VALIDATION_ERROR", "أرفق ملف Excel في الحقل file.")
        validate_upload(
            uploaded,
            unsupported_code="STAFF_IMPORT_INVALID_FILE",
            invalid_code="STAFF_IMPORT_INVALID_FILE",
        )
        sheet_metadata = {}
        header_row, headers = mapping_service.select_header_row(
            read_header_candidates(uploaded, sheet_metadata=sheet_metadata)
        )
        suggested = mapping_service.suggest_mapping(headers)
        job = StaffImportJob.objects.create(
            school=request.school,
            uploaded_by=request.user,
            original_filename=uploaded.name[:255],
            file=uploaded,
            headers=headers,
            summary={"suggested_mapping": suggested, "header_row": header_row, **sheet_metadata},
        )
        record_event(
            AuditAction.STAFF_IMPORT_UPLOADED,
            request=request, actor=request.user, school=request.school,
            target_type="StaffImportJob", target_id=job.id,
            metadata={"filename": job.original_filename},
        )
        return Response(_serialize_job(job), status=http_status.HTTP_201_CREATED)


class StaffImportJobView(SchoolScopedAPIView):
    read_roles = MANAGER_ONLY
    write_roles = MANAGER_ONLY

    def get(self, request: Request, job_id: int) -> Response:
        job = get_object_or_404(StaffImportJob, id=job_id, school=request.school)
        return Response(_serialize_job(job))


class StaffImportProcessView(SchoolScopedAPIView):
    read_roles = MANAGER_ONLY
    write_roles = MANAGER_ONLY

    def post(self, request: Request, job_id: int) -> Response:
        try:
            with transaction.atomic():
                job = get_object_or_404(
                    StaffImportJob.objects.select_for_update(), id=job_id, school=request.school
                )
                if job.status not in (
                    StaffImportStatus.UPLOADED,
                    StaffImportStatus.READY_FOR_REVIEW,
                    StaffImportStatus.FAILED,
                ):
                    raise ApiError("IMPORT_ALREADY_RUNNING", "الاستيراد قيد التنفيذ حالياً.", 409)
                if job.summary.get("source_import_id"):
                    raise ApiError("IMPORT_NOT_READY", "مسودة التصحيحات تُعدّل من المعاينة.", 409)
                mapping = request.data.get("mapping") or job.summary.get("suggested_mapping") or {}
                mapping = {k: v for k, v in mapping.items() if v is not None}
                mapping_service.validate_mapping(mapping, headers_count=len(job.headers))
                job.column_mapping = mapping
                job.status = StaffImportStatus.PROCESSING
                job.error_code = ""
                job.summary = {
                    **job.summary, "preview_revision": job.summary.get("preview_revision", 0) + 1,
                }
                job.save(
                    update_fields=[
                        "column_mapping", "status", "error_code", "summary", "updated_at",
                    ]
                )
        except IntegrityError as exc:
            if StaffImportJob.objects.filter(
                school=request.school, status=StaffImportStatus.PROCESSING
            ).exclude(id=job.id).exists():
                raise ApiError(
                    "IMPORT_ALREADY_RUNNING",
                    "يوجد استيراد موظفين آخر قيد التنفيذ لهذه المدرسة.",
                    409,
                ) from exc
            raise
        process_staff_import_job.delay(job.id)
        return Response(_serialize_job(job), status=http_status.HTTP_202_ACCEPTED)


class StaffImportPreviewView(SchoolScopedAPIView):
    read_roles = MANAGER_ONLY
    write_roles = MANAGER_ONLY

    def get(self, request: Request, job_id: int) -> Response:
        job = get_object_or_404(StaffImportJob, id=job_id, school=request.school)
        category = request.query_params.get("category", "").strip()
        paginator = DefaultPagination()
        if job.status == StaffImportStatus.COMPLETED and category == "NOT_APPLIED":
            report = job.summary.get("review_rows", [])
            page = paginator.paginate_queryset(report, request)
            corrected = set(job.summary.get("corrected_rows", []))
            staged = set()
            if draft_id := job.summary.get("correction_job_id"):
                staged = set(StaffImportRow.objects.filter(
                    job_id=draft_id, job__school=request.school,
                    job__status=StaffImportStatus.READY_FOR_REVIEW,
                ).values_list("row_number", flat=True))
            if corrected or staged:
                page = [
                    {**row, "data": {
                        **row["data"],
                        "corrected": row["row_number"] in corrected,
                        "in_correction_draft": row["row_number"] in staged,
                    }}
                    for row in page
                ]
            return paginator.get_paginated_response(page)
        if job.status != StaffImportStatus.READY_FOR_REVIEW:
            raise ApiError("IMPORT_NOT_READY", "المعاينة غير جاهزة بعد.", status_code=409)
        rows = job.rows.all()
        if category == "NOT_APPLIED":
            rows = rows.filter(status__in=["ERROR", "DUPLICATE_IN_FILE", "NEEDS_MANUAL_ACTION"])
        elif category:
            rows = rows.filter(status=category)
        page = paginator.paginate_queryset(rows, request)
        return paginator.get_paginated_response(
            [
                {
                    "row_number": r.row_number,
                    "status": r.status,
                    "data": r.data,  # الجوال فيه mobile_masked فقط
                    "error_codes": r.error_codes,
                    "error_message": r.error_message,
                }
                for r in page
            ]
        )


class StaffImportRowCorrectionSerializer(serializers.Serializer):
    full_name = serializers.CharField(required=False, max_length=200, allow_blank=False)
    mobile = serializers.CharField(required=False, max_length=32, allow_blank=False)
    employee_number = serializers.CharField(required=False, max_length=30, allow_blank=True)
    job_title = serializers.CharField(required=False, max_length=100, allow_blank=True)


class StaffImportRowCorrectionView(SchoolScopedAPIView):
    read_roles = MANAGER_ONLY
    write_roles = MANAGER_ONLY

    def patch(self, request: Request, job_id: int, row_number: int) -> Response:
        serializer = StaffImportRowCorrectionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        if not serializer.validated_data:
            raise ApiError("VALIDATION_ERROR", "أدخل التعديل المطلوب في هذا الصف.")
        source, job, corrected = review_service.correct_row(
            job_id=job_id, row_number=row_number, school=request.school, actor=request.user,
            request=request, corrections=serializer.validated_data,
        )
        return Response({
            "job": _serialize_job(job),
            "source": _serialize_job(source) if source != job else None,
            "row": {
                "status": corrected["status"],
                "error_codes": corrected["errors"],
                "error_message": error_message_for(corrected["errors"]),
            },
        })


class StaffImportCommitView(SchoolScopedAPIView):
    read_roles = MANAGER_ONLY
    write_roles = MANAGER_ONLY

    def post(self, request: Request, job_id: int) -> Response:
        job = get_object_or_404(StaffImportJob, id=job_id, school=request.school)
        serializer = serializers.IntegerField(min_value=0, required=False)
        revision = request.data.get("preview_revision")
        if revision is not None:
            revision = serializer.run_validation(revision)
        job, credentials = commit_service.commit_import(
            job_id=job.id, actor=request.user, request=request, preview_revision=revision
        )
        payload = _serialize_job(job)
        # كلمات المرور المؤقتة: في هذه الاستجابة فقط — تظهر مرة واحدة ولا تخزن
        payload["new_credentials"] = credentials
        return Response(payload)


class StaffImportCancelView(SchoolScopedAPIView):
    read_roles = MANAGER_ONLY
    write_roles = MANAGER_ONLY

    @transaction.atomic
    def post(self, request: Request, job_id: int) -> Response:
        jobs = StaffImportJob.objects.filter(school=request.school)
        job = get_object_or_404(jobs, id=job_id)
        source = None
        if source_id := job.summary.get("source_import_id"):
            source = get_object_or_404(jobs.select_for_update(), id=source_id)
        job = get_object_or_404(jobs.select_for_update(), id=job_id)
        if job.status in (StaffImportStatus.COMPLETED, StaffImportStatus.IMPORTING):
            raise ApiError(
                "STAFF_IMPORT_ALREADY_COMMITTED", "لا يمكن إلغاء استيراد معتمد.", 409
            )
        job.status = StaffImportStatus.CANCELLED
        job.save(update_fields=["status", "updated_at"])
        if source and source.summary.get("correction_job_id") == job.id:
            source.summary.pop("correction_job_id")
            source.save(update_fields=["summary", "updated_at"])
        job.rows.all().delete()
        if job.file:
            job.file.delete(save=False)
            job.file = None
            job.save(update_fields=["file"])
        return Response(_serialize_job(job))
