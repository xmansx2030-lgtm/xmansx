"""اختبارات مسار الاستيراد كاملًا عبر API — ملفات xlsx حقيقية وCelery eager."""

from datetime import date

import pytest

from academics.models import AcademicYear, AcademicYearStatus
from students.models import (
    EnrollmentStatus,
    ImportJobStatus,
    Student,
    StudentEnrollment,
    StudentImportJob,
)
from students.services.imports.mapping import suggest_mapping
from students.tasks import commit_student_import_job
from tests.xlsx_helper import (
    build_noor_report_upload,
    build_official_noor_upload,
    build_xlsx_upload,
    noor_row,
)

IMPORTS_URL = "/api/v1/student-imports/"


def test_noor_mapping_suggests_girls_school_headers():
    assert suggest_mapping(
        ["هوية الطالبة", "اسم الطالبة الرباعي", "الصف", "فصل الطالبة", "الرقم الأكاديمي"]
    ) == {
        "national_id": 0,
        "full_name": 1,
        "grade": 2,
        "section": 3,
        "student_number": 4,
        "department": None,
        "guardian_name": None,
        "guardian_mobile": None,
    }


@pytest.fixture
def import_manager(role_client):
    """مدير مدرسة + عام دراسي نشط — الأساس لكل اختبارات الاستيراد."""
    client, school, user = role_client(["SCHOOL_MANAGER"])
    year = AcademicYear.objects.create(
        school=school, name="2026/2027",
        start_date=date(2026, 8, 23), end_date=date(2027, 6, 25),
        status=AcademicYearStatus.ACTIVE,
    )
    return client, school, year


def upload(client, rows, **kwargs):
    return client.post(IMPORTS_URL, {"file": build_xlsx_upload(rows, **kwargs)})


def process(client, job_id, mapping=None):
    body = {"mapping": mapping} if mapping else {}
    return client.post(
        f"{IMPORTS_URL}{job_id}/process/", body, content_type="application/json"
    )


@pytest.mark.django_db
def test_second_processing_import_returns_conflict_instead_of_database_error(import_manager):
    client, school, _ = import_manager
    first = upload(client, [noor_row("1012345601", "الطالب الأول")]).json()
    second = upload(client, [noor_row("1012345602", "الطالب الثاني")]).json()
    StudentImportJob.objects.filter(id=first["id"]).update(status=ImportJobStatus.PROCESSING)

    response = process(client, second["id"])

    assert response.status_code == 409
    assert response.json()["code"] == "IMPORT_ALREADY_RUNNING"
    assert StudentImportJob.objects.get(id=second["id"]).status == ImportJobStatus.UPLOADED
    assert StudentImportJob.objects.filter(
        school=school, status=ImportJobStatus.PROCESSING
    ).count() == 1


def commit_and_refresh(client, job_id):
    """Queue commit, then read the final job after eager Celery runs in tests."""
    queued = client.post(f"{IMPORTS_URL}{job_id}/commit/")
    assert queued.status_code == 202
    assert queued.json()["status"] == ImportJobStatus.IMPORTING
    commit_student_import_job(job_id)
    return client.get(f"{IMPORTS_URL}{job_id}/")


def run_import(client, rows):
    """upload -> process (eager) -> commit worker -> final job response."""
    job = upload(client, rows).json()
    process(client, job["id"])
    return commit_and_refresh(client, job["id"])


@pytest.mark.django_db
def test_upload_suggests_mapping_from_noor_headers(import_manager):
    client, _, _ = import_manager
    response = upload(client, [noor_row("1012345678", "أحمد محمد")])
    assert response.status_code == 201
    body = response.json()
    assert body["status"] == "UPLOADED"
    suggested = body["suggested_mapping"]
    assert suggested["national_id"] == 0
    assert suggested["full_name"] == 1
    assert suggested["grade"] == 2
    assert suggested["section"] == 3


@pytest.mark.django_db
@pytest.mark.parametrize(
    ("field", "phone_header"),
    [
        ("national_id", "رقم جوال الطالب"),
        ("student_number", "رقم جوال الطالب"),
        ("guardian_mobile", "هاتف العمل"),
        ("guardian_mobile", "هاتف المنزل"),
    ],
)
def test_import_rejects_phone_column_as_identifier_or_guardian_mobile(
    import_manager, field, phone_header
):
    client, _, _ = import_manager
    headers = ["رقم الهوية", "اسم الطالب", "الصف", "الفصل", phone_header]
    job = upload(
        client,
        [["1012345678", "أحمد محمد", "الثالث الثانوي", "1", "0501234567"]],
        headers=headers,
    ).json()
    mapping = {
        "national_id": 0,
        "full_name": 1,
        "grade": 2,
        "section": 3,
        field: 4,
    }
    response = process(client, job["id"], mapping)

    assert response.status_code == 400
    assert response.json()["code"] == "IMPORT_INCOMPATIBLE_COLUMN"
    assert StudentImportJob.objects.get(id=job["id"]).status == ImportJobStatus.UPLOADED


@pytest.mark.django_db
def test_official_noor_allows_student_mobile_header_as_guardian_mobile(import_manager):
    client, school, _ = import_manager
    upload_file = build_official_noor_upload(
        [{
            "grade": "الثالث الثانوي", "section": "1",
            "rows": [noor_row(
                "1012345678", "أحمد محمد", grade="الثالث الثانوي",
                guardian="محمد أحمد", mobile="966512345678",
            )],
        }]
    )
    job = client.post(IMPORTS_URL, {"file": upload_file}).json()
    mapping = {**job["suggested_mapping"], "guardian_mobile": 2}

    assert job["import_format"] == "NOOR_OFFICIAL_MULTI_SHEET"
    assert job["headers"][2] == "رقم جوال الطالب"
    assert process(client, job["id"], mapping).status_code == 202
    assert commit_and_refresh(client, job["id"]).json()["summary"]["created"] == 1
    assert Student.objects.get(school=school).guardian_mobile == "+966512345678"


@pytest.mark.django_db
def test_noor_report_discovers_header_row_and_imports_data(import_manager):
    client, school, year = import_manager
    rows = [
        noor_row("1012345678", "أحمد محمد", "الأول الثانوي", "1", "S-1001"),
        noor_row("1012345679", "خالد سعد", "الأول الثانوي", "2", "S-1002"),
    ]
    response = client.post(IMPORTS_URL, {"file": build_noor_report_upload(rows)})

    assert response.status_code == 201
    job = response.json()
    assert job["header_row"] == 12
    assert job["suggested_mapping"] == {
        "national_id": 7,
        "full_name": 5,
        "grade": 1,
        "section": 3,
        "department": None,
        "student_number": 9,
        "guardian_name": 11,
        "guardian_mobile": 13,
    }

    assert process(client, job["id"]).status_code == 202
    preview = client.get(f"{IMPORTS_URL}{job['id']}/preview/").json()["results"]
    assert [row["row_number"] for row in preview] == [13, 14]

    committed = commit_and_refresh(client, job["id"])
    assert committed.status_code == 200
    assert Student.objects.filter(school=school).count() == 2
    assert StudentEnrollment.objects.filter(
        school=school, academic_year=year, status=EnrollmentStatus.ACTIVE
    ).count() == 2


@pytest.mark.django_db
def test_official_noor_report_combines_all_sheets_and_extracts_page_grade(import_manager):
    client, school, year = import_manager
    upload_file = build_official_noor_upload(
        [
            {
                "grade": "الأول الثانوي",
                "section": "1",
                "rows": [
                    noor_row("1012345678", "طالب أول", section="1", guardian="ولي أول"),
                    noor_row("1012345679", "طالب ثان", section="1", guardian="ولي ثان"),
                ],
            },
            {
                "grade": "الأول الثانوي",
                "section": "1",
                "rows": [noor_row("1012345680", "طالب ثالث", section="1")],
            },
            {
                "grade": "الثاني الثانوي",
                "section": "2",
                "section_metadata": False,
                "department": "المسار العام",
                "rows": [noor_row("2012345678", "طالب رابع", section="2")],
            },
        ]
    )
    response = client.post(IMPORTS_URL, {"file": upload_file})

    assert response.status_code == 201
    job = response.json()
    assert job["import_format"] == "NOOR_OFFICIAL_MULTI_SHEET"
    assert job["source_sheet_count"] == 3
    assert job["detected_rows"] == 4
    assert job["header_row"] == 21
    assert job["suggested_mapping"]["national_id"] == 20
    assert job["suggested_mapping"]["full_name"] == 28
    assert job["suggested_mapping"]["section"] == 18
    assert job["suggested_mapping"]["guardian_name"] == 16
    assert job["suggested_mapping"]["grade"] == 30
    assert job["suggested_mapping"]["department"] == 31
    assert job["suggested_mapping"]["guardian_mobile"] is None

    assert process(client, job["id"]).status_code == 202
    status_body = client.get(f"{IMPORTS_URL}{job['id']}/").json()
    assert status_body["status"] == "READY_FOR_REVIEW"
    assert status_body["total_rows"] == 4
    assert status_body["summary"]["new"] == 4
    assert set(status_body["summary"]["will_create_grades"]) == {
        "الأول الثانوي",
        "الثاني الثانوي",
    }

    preview = client.get(f"{IMPORTS_URL}{job['id']}/preview/").json()["results"]
    assert [row["row_number"] for row in preview] == [22, 23, 24, 25]
    assert [row["data"]["source_row"] for row in preview] == [22, 23, 21, 21]
    assert [row["data"]["source_sheet"] for row in preview] == [
        job["source_sheet_names"][index] for index in (0, 0, 1, 2)
    ]
    assert {row["data"]["grade_name"] for row in preview} == {
        "الأول الثانوي",
        "الثاني الثانوي",
    }
    assert {row["data"]["department"] for row in preview} == {"السنة المشتركة", "المسار العام"}

    committed = commit_and_refresh(client, job["id"])
    assert committed.status_code == 200
    committed_job = committed.json()
    assert committed_job["import_format"] == "NOOR_OFFICIAL_MULTI_SHEET"
    assert committed_job["source_sheet_count"] == 3
    assert committed_job["detected_rows"] == 4
    assert Student.objects.filter(school=school).count() == 4
    assert StudentEnrollment.objects.filter(
        school=school, academic_year=year, status=EnrollmentStatus.ACTIVE
    ).count() == 4
    assert (
        StudentEnrollment.objects.get(student__full_name="طالب رابع").section.department
        == "المسار العام"
    )


@pytest.mark.django_db
def test_department_error_can_be_corrected_at_its_original_row(import_manager):
    client, _, _ = import_manager
    job = client.post(
        IMPORTS_URL,
        {"file": build_xlsx_upload(
            [["1012345678", "طالب مراجعة القسم", "الأول الثانوي", "1", "أ" * 101]],
            headers=["رقم الهوية", "اسم الطالب", "الصف", "الفصل", "القسم"],
        )},
    ).json()
    assert process(client, job["id"]).status_code == 202
    row = client.get(f"{IMPORTS_URL}{job['id']}/preview/").json()["results"][0]
    assert row["data"]["source_row"] == 2
    assert row["error_codes"] == ["INVALID_DEPARTMENT"]
    corrected = client.patch(
        f"{IMPORTS_URL}{job['id']}/rows/2/",
        {"department": "مسار عام"},
        content_type="application/json",
    )
    assert corrected.status_code == 200
    assert corrected.json()["summary"]["errors"] == 0
    assert commit_and_refresh(client, job["id"]).status_code == 200
    enrollment = StudentEnrollment.objects.get(student__full_name="طالب مراجعة القسم")
    assert enrollment.section.department == "مسار عام"


@pytest.mark.django_db
def test_headers_without_student_rows_do_not_create_a_successful_import(import_manager):
    client, _, _ = import_manager
    job = client.post(IMPORTS_URL, {"file": build_xlsx_upload([])}).json()
    assert process(client, job["id"]).status_code == 202
    failed = client.get(f"{IMPORTS_URL}{job['id']}/").json()
    assert failed["status"] == "FAILED"
    assert failed["error_code"] == "IMPORT_EMPTY_FILE"
    assert client.post(f"{IMPORTS_URL}{job['id']}/commit/").status_code == 409


@pytest.mark.django_db
def test_official_noor_keeps_same_numbered_sections_separate_by_department(import_manager):
    client, school, year = import_manager
    pages = [
        {"grade": "الثالث الثانوي", "section": "٥", "department": "المسار العام",
         "rows": [noor_row("1012345678", "طالب المسار العام", section="٥")]},
        {"grade": "الثالث الثانوي", "section": "٥", "department": "مسار الصحة والحياة",
         "rows": [noor_row("1012345679", "طالب مسار الصحة", section="٥")]},
    ]
    job = client.post(IMPORTS_URL, {"file": build_official_noor_upload(pages)}).json()
    assert process(client, job["id"]).status_code == 202
    preview = client.get(f"{IMPORTS_URL}{job['id']}/preview/").json()["results"]
    assert {row["data"]["department"] for row in preview} == {"المسار العام", "مسار الصحة والحياة"}
    assert commit_and_refresh(client, job["id"]).status_code == 200
    enrollments = StudentEnrollment.objects.filter(
        school=school, academic_year=year
    ).select_related("section")
    assert {entry.section.department for entry in enrollments} == {
        "المسار العام", "مسار الصحة والحياة"
    }
    assert len({entry.section_id for entry in enrollments}) == 2

    changed = client.post(IMPORTS_URL, {
        "file": build_official_noor_upload([{
            "grade": "الثالث الثانوي", "section": "٥", "department": "مسار الصحة والحياة",
            "rows": [noor_row("1012345678", "طالب المسار العام", section="٥")],
        }]),
    }).json()
    assert process(client, changed["id"]).status_code == 202
    assert client.get(f"{IMPORTS_URL}{changed['id']}/").json()["summary"]["section_changed"] == 1
    assert commit_and_refresh(client, changed["id"]).status_code == 200
    active = StudentEnrollment.objects.get(
        student__full_name="طالب المسار العام", status=EnrollmentStatus.ACTIVE
    )
    assert active.section.department == "مسار الصحة والحياة"
    assert StudentEnrollment.objects.filter(
        student=active.student, status=EnrollmentStatus.TRANSFERRED
    ).count() == 1


@pytest.mark.django_db
def test_tabular_import_maps_optional_department_and_allows_missing_value(import_manager):
    client, school, year = import_manager
    rows = [
        ["1012345678", "طالب بمسار", "الثالث الثانوي", "5", "المسار العام"],
        ["1012345679", "طالب بلا مسار", "الثالث الثانوي", "6", ""],
    ]
    job = upload(
        client, rows, headers=["رقم الهوية", "اسم الطالب", "الصف", "الفصل", "القسم"]
    ).json()
    assert job["suggested_mapping"]["department"] == 4
    assert process(client, job["id"]).status_code == 202
    assert commit_and_refresh(client, job["id"]).status_code == 200
    assert (
        StudentEnrollment.objects.get(student__full_name="طالب بمسار").section.department
        == "المسار العام"
    )
    assert (
        StudentEnrollment.objects.get(student__full_name="طالب بلا مسار").section.department
        == ""
    )


@pytest.mark.django_db
def test_reimport_without_department_preserves_existing_section(import_manager):
    client, school, year = import_manager
    with_department = [["1012345678", "طالب بمسار", "الثالث الثانوي", "5", "المسار العام"]]
    first = upload(
        client, with_department,
        headers=["رقم الهوية", "اسم الطالب", "الصف", "الفصل", "القسم"],
    ).json()
    assert process(client, first["id"]).status_code == 202
    assert commit_and_refresh(client, first["id"]).status_code == 200

    without_department = [["1012345678", "طالب بمسار", "الثالث الثانوي", "5"]]
    second = upload(
        client, without_department,
        headers=["رقم الهوية", "اسم الطالب", "الصف", "الفصل"],
    ).json()
    assert process(client, second["id"]).status_code == 202
    preview = client.get(f"{IMPORTS_URL}{second['id']}/").json()
    assert preview["summary"]["unchanged"] == 1
    assert preview["summary"]["section_changed"] == 0
    assert commit_and_refresh(client, second["id"]).status_code == 200
    active = StudentEnrollment.objects.get(school=school, academic_year=year)
    assert active.section.department == "المسار العام"


@pytest.mark.django_db
def test_large_official_noor_report_commits_825_students(import_manager):
    client, school, year = import_manager
    grades = ["الأول الثانوي", "الثاني الثانوي", "الثالث الثانوي"]
    pages = []
    for index in range(18):
        grade = grades[index % len(grades)]
        section = str((index % 7) + 1)
        start = index * 46
        end = min(start + 46, 825)
        rows = [
            noor_row(f"1{student_index:09d}", f"طالب نور {student_index}", grade, section)
            for student_index in range(start, end)
        ]
        if rows:
            pages.append({"grade": grade, "section": section, "rows": rows})

    response = client.post(IMPORTS_URL, {"file": build_official_noor_upload(pages)})
    assert response.status_code == 201
    job = response.json()
    assert job["import_format"] == "NOOR_OFFICIAL_MULTI_SHEET"
    assert job["detected_rows"] == 825

    assert process(client, job["id"]).status_code == 202
    status_body = client.get(f"{IMPORTS_URL}{job['id']}/").json()
    assert status_body["status"] == "READY_FOR_REVIEW"
    assert status_body["summary"]["new"] == 825

    committed = commit_and_refresh(client, job["id"])
    assert committed.status_code == 200
    assert committed.json()["summary"]["created"] == 825
    assert Student.objects.filter(school=school).count() == 825
    assert StudentEnrollment.objects.filter(
        school=school, academic_year=year, status=EnrollmentStatus.ACTIVE
    ).count() == 825


@pytest.mark.django_db
def test_upload_requires_active_academic_year(role_client):
    client, _, _ = role_client(["SCHOOL_MANAGER"])  # بلا عام نشط
    response = upload(client, [noor_row("1012345678", "أحمد")])
    assert response.status_code == 409
    assert response.json()["code"] == "ACTIVE_ACADEMIC_YEAR_REQUIRED"


@pytest.mark.django_db
def test_full_import_creates_students_and_enrollments(import_manager):
    client, school, year = import_manager
    rows = [
        noor_row("1012345678", "أحمد محمد", "الأول الثانوي", "1"),
        noor_row("1012345679", "خالد سعد", "الأول الثانوي", "2"),
        noor_row("2098765432", "فهد العتيبي", "الثاني الثانوي", "1"),
    ]
    job = upload(client, rows).json()
    processed = process(client, job["id"])
    assert processed.status_code == 202

    status_body = client.get(f"{IMPORTS_URL}{job['id']}/").json()
    assert status_body["status"] == "READY_FOR_REVIEW"
    assert status_body["summary"]["new"] == 3
    assert "الأول الثانوي" in status_body["summary"]["will_create_grades"]

    commit = commit_and_refresh(client, job["id"])
    assert commit.status_code == 200
    summary = commit.json()["summary"]
    assert summary["created"] == 3

    assert Student.objects.filter(school=school).count() == 3
    assert StudentEnrollment.objects.filter(
        school=school, academic_year=year, status=EnrollmentStatus.ACTIVE
    ).count() == 3
    # الهوية غير مخزنة plaintext
    student = Student.objects.get(full_name="أحمد محمد")
    assert "1012345678" not in student.national_id_encrypted
    assert student.national_id_masked == "******5678"


@pytest.mark.django_db
def test_commit_endpoint_queues_background_import(import_manager):
    client, school, _ = import_manager
    job = upload(client, [noor_row("1012345678", "أحمد محمد")]).json()
    process(client, job["id"])

    queued = client.post(f"{IMPORTS_URL}{job['id']}/commit/")
    assert queued.status_code == 202
    assert queued.json()["status"] == "IMPORTING"

    commit_student_import_job(job["id"])
    final = client.get(f"{IMPORTS_URL}{job['id']}/").json()
    assert final["status"] == "COMPLETED"
    assert final["summary"]["created"] == 1
    assert Student.objects.filter(school=school).count() == 1


@pytest.mark.django_db
def test_identical_reimport_is_all_unchanged(import_manager):
    client, school, year = import_manager
    rows = [noor_row("1012345678", "أحمد محمد", "الأول الثانوي", "1")]
    run_import(client, rows)
    enrollment_id = StudentEnrollment.objects.get(school=school).id

    second = run_import(client, rows)
    assert second.status_code == 200
    summary = second.json()["summary"]
    assert summary["unchanged"] == 1
    assert summary["created"] == 0
    assert summary["enrollment_changes"] == 0
    # لا Enrollment جديد لاستيراد مطابق
    assert StudentEnrollment.objects.filter(school=school).count() == 1
    assert StudentEnrollment.objects.get(school=school).id == enrollment_id


@pytest.mark.django_db
def test_section_change_creates_history_not_edit(import_manager):
    client, school, year = import_manager
    run_import(client, [noor_row("1012345678", "أحمد محمد", "الأول الثانوي", "1")])

    second = run_import(client, [noor_row("1012345678", "أحمد محمد", "الأول الثانوي", "3")])
    assert second.json()["summary"]["enrollment_changes"] == 1

    enrollments = StudentEnrollment.objects.filter(school=school).order_by("id")
    assert enrollments.count() == 2
    old, new = enrollments
    assert old.status == EnrollmentStatus.TRANSFERRED
    assert old.ended_at is not None
    assert old.section.code == "1"
    assert new.status == EnrollmentStatus.ACTIVE
    assert new.section.code == "3"


@pytest.mark.django_db
def test_missing_students_are_reported_not_deleted(import_manager):
    client, school, _ = import_manager
    run_import(client, [
        noor_row("1012345678", "أحمد محمد"),
        noor_row("1012345679", "خالد سعد"),
    ])
    # الملف الجديد بلا خالد
    job = upload(client, [noor_row("1012345678", "أحمد محمد")]).json()
    process(client, job["id"])
    preview = client.get(f"{IMPORTS_URL}{job['id']}/").json()
    assert preview["summary"]["missing_from_file"] == 1
    assert preview["summary"]["missing_names"][0]["name"] == "خالد سعد"

    commit_and_refresh(client, job["id"])
    # خالد لم يحذف ولم يتغير
    khaled = Student.objects.get(full_name="خالد سعد")
    assert khaled.status == "ACTIVE"
    assert khaled.enrollments.filter(status=EnrollmentStatus.ACTIVE).exists()


@pytest.mark.django_db
def test_name_change_detected_and_applied_with_audit(import_manager):
    from audit.models import AuditLog

    client, school, _ = import_manager
    run_import(client, [noor_row("1012345678", "أحمد محمد")])
    job = upload(client, [noor_row("1012345678", "أحمد محمد العتيبي")]).json()
    process(client, job["id"])
    preview = client.get(f"{IMPORTS_URL}{job['id']}/").json()
    assert preview["summary"]["updated"] == 1

    rows = client.get(
        f"{IMPORTS_URL}{job['id']}/preview/?category=EXISTING_UPDATED"
    ).json()["results"]
    assert rows[0]["data"]["changes"]["full_name"] == {
        "from": "أحمد محمد", "to": "أحمد محمد العتيبي"
    }

    commit_and_refresh(client, job["id"])
    assert Student.objects.get(school=school).full_name == "أحمد محمد العتيبي"
    log = AuditLog.objects.get(action="STUDENT_UPDATED")
    assert log.metadata["changed_fields"] == ["full_name"]


@pytest.mark.django_db
def test_row_errors_and_duplicates_categorized(import_manager):
    client, _, _ = import_manager
    rows = [
        noor_row("1012345678", "صالح"),
        noor_row("123", "هوية خاطئة"),            # INVALID_NATIONAL_ID
        noor_row("1012345679", ""),                # MISSING_NAME
        noor_row("1012345680", "مكرر أول"),
        noor_row("١٠١٢٣٤٥٦٨٠", "مكرر ثاني"),      # نفس الهوية بأرقام عربية
    ]
    job = upload(client, rows).json()
    process(client, job["id"])
    body = client.get(f"{IMPORTS_URL}{job['id']}/").json()
    assert body["summary"]["errors"] == 2
    assert body["summary"]["duplicates"] == 2
    assert body["summary"]["new"] == 1

    errors = client.get(f"{IMPORTS_URL}{job['id']}/preview/?category=ERROR").json()["results"]
    codes = {r["error_codes"][0] for r in errors}
    assert codes == {"INVALID_NATIONAL_ID", "MISSING_NAME"}
    # رسالة عربية مع رقم الصف
    assert all(r["error_message"] for r in errors)
    # لا plaintext في بيانات المعاينة
    assert "1012345680" not in str(body)


@pytest.mark.django_db
def test_commit_is_blocked_until_every_import_row_is_resolved(import_manager):
    client, school, _ = import_manager
    job = upload(client, [noor_row("123", "طالب يحتاج تصحيح")]).json()
    process(client, job["id"])

    blocked = client.post(f"{IMPORTS_URL}{job['id']}/commit/")

    assert blocked.status_code == 409
    assert blocked.json()["code"] == "IMPORT_ROWS_REQUIRE_REVIEW"
    stored = StudentImportJob.objects.get(id=job["id"])
    assert stored.status == ImportJobStatus.READY_FOR_REVIEW
    assert stored.file
    assert stored.rows.count() == 1
    assert not Student.objects.filter(school=school).exists()


@pytest.mark.django_db
def test_manager_corrects_identity_and_missing_section_before_commit(import_manager):
    client, school, year = import_manager
    rows = [
        noor_row("123", "طالب الهوية", "الأول الثانوي", "1"),
        noor_row("1012345679", "طالب الفصل", "الأول الثانوي", ""),
        noor_row("1012345680", "طالب مرجعي", "الأول الثانوي", "2"),
        noor_row("1012345681", "طالب بلا صف", "", ""),
    ]
    job = upload(client, rows).json()
    process(client, job["id"])
    preview = client.get(f"{IMPORTS_URL}{job['id']}/").json()
    assert preview["summary"]["errors"] == 3
    candidate = next(
        item for item in preview["summary"]["section_candidates"] if item["section_code"] == "2"
    )

    identity_fix = client.patch(
        f"{IMPORTS_URL}{job['id']}/rows/2/",
        {"national_id": "1012-345-678"},
        content_type="application/json",
    )
    assert identity_fix.status_code == 200
    assert identity_fix.json()["summary"]["errors"] == 2

    section_fix = client.patch(
        f"{IMPORTS_URL}{job['id']}/rows/3/",
        {"section_code": "2"},
        content_type="application/json",
    )
    assert section_fix.status_code == 200
    assert section_fix.json()["summary"]["errors"] == 1
    grade_fix = client.patch(
        f"{IMPORTS_URL}{job['id']}/rows/5/",
        {"section_code": "2", "grade_code": candidate["grade_code"]},
        content_type="application/json",
    )
    assert grade_fix.status_code == 200
    assert grade_fix.json()["summary"]["errors"] == 0
    assert grade_fix.json()["summary"]["duplicates"] == 0

    committed = commit_and_refresh(client, job["id"])
    assert committed.status_code == 200
    assert committed.json()["summary"]["created"] == 4
    assert Student.objects.filter(school=school).count() == 4
    assert StudentEnrollment.objects.filter(
        school=school, academic_year=year, section__code="2"
    ).count() == 3


@pytest.mark.django_db
def test_exact_duplicate_rows_are_resolved_automatically_without_duplicate_student(
    import_manager,
):
    client, school, _ = import_manager
    duplicate = noor_row("1012345678", "طالب مطابق", "الأول الثانوي", "1")
    job = upload(client, [duplicate, duplicate]).json()
    process(client, job["id"])

    preview = client.get(f"{IMPORTS_URL}{job['id']}/").json()
    assert preview["summary"]["duplicates"] == 0
    assert preview["summary"]["auto_resolved_duplicates"] == 1
    resolved_rows = client.get(
        f"{IMPORTS_URL}{job['id']}/preview/?category=AUTO_RESOLVED_DUPLICATE"
    ).json()["results"]
    assert len(resolved_rows) == 1

    committed = commit_and_refresh(client, job["id"])
    assert committed.status_code == 200
    assert committed.json()["summary"]["created"] == 1
    assert Student.objects.filter(school=school).count() == 1


@pytest.mark.django_db
def test_existing_student_can_be_matched_by_student_number_when_identity_is_blank(
    import_manager,
):
    client, school, _ = import_manager
    run_import(
        client,
        [noor_row("1012345678", "طالب برقم مدرسي", "الأول الثانوي", "1", "S-1001")],
    )
    job = upload(
        client,
        [noor_row("", "طالب برقم مدرسي", "الأول الثانوي", "1", "S-1001")],
    ).json()
    process(client, job["id"])

    preview = client.get(f"{IMPORTS_URL}{job['id']}/").json()
    assert preview["summary"]["errors"] == 0
    assert preview["summary"]["unchanged"] == 1

    committed = commit_and_refresh(client, job["id"])
    assert committed.status_code == 200
    assert Student.objects.filter(school=school).count() == 1


@pytest.mark.django_db
def test_commit_twice_is_idempotent(import_manager):
    client, school, _ = import_manager
    rows = [noor_row("1012345678", "أحمد محمد")]
    job = upload(client, rows).json()
    process(client, job["id"])
    first = commit_and_refresh(client, job["id"])
    assert first.status_code == 200
    second = client.post(f"{IMPORTS_URL}{job['id']}/commit/")
    assert second.status_code == 409
    assert second.json()["code"] == "IMPORT_ALREADY_COMMITTED"
    assert Student.objects.filter(school=school).count() == 1
    assert StudentEnrollment.objects.filter(school=school).count() == 1


@pytest.mark.django_db
def test_stale_preview_detected_on_commit(import_manager):
    """معاينة قديمة: تغيرت البيانات بين المعاينة والاعتماد → IMPORT_PREVIEW_STALE."""
    client, school, year = import_manager
    run_import(client, [noor_row("1012345678", "أحمد محمد", "الأول الثانوي", "1")])

    # ملف جديد يعيد نفس الطالب في فصله (سيصنف: بلا تغيير)
    job = upload(client, [noor_row("1012345678", "أحمد محمد", "الأول الثانوي", "1")]).json()
    process(client, job["id"])
    assert client.get(f"{IMPORTS_URL}{job['id']}/").json()["summary"]["unchanged"] == 1

    # يتغير الواقع قبل الاعتماد: استيراد آخر ينقل الطالب لفصل 2
    other_job = run_import(client, [noor_row("1012345678", "أحمد محمد", "الأول الثانوي", "2")])
    assert other_job.status_code == 200

    # الاعتماد بالمعاينة القديمة يبدأ في الخلفية ثم يضع التعارض على المهمة نفسها
    commit = client.post(f"{IMPORTS_URL}{job['id']}/commit/")
    assert commit.status_code == 202
    commit_student_import_job(job["id"])
    refreshed = client.get(f"{IMPORTS_URL}{job['id']}/").json()
    assert refreshed["status"] == "READY_FOR_REVIEW"
    assert refreshed["error_code"] == "IMPORT_PREVIEW_STALE"
    assert refreshed["error_message"]
    assert refreshed["summary"]["section_changed"] == 1  # المعاينة حدثت

    # الاعتماد بعد المراجعة يعمل - ويعيد الطالب لفصل 1
    final = commit_and_refresh(client, job["id"])
    assert final.status_code == 200
    active = StudentEnrollment.objects.get(school=school, status=EnrollmentStatus.ACTIVE)
    assert active.section.code == "1"


@pytest.mark.django_db
def test_academic_year_change_invalidates_job(import_manager):
    client, school, year = import_manager
    job = upload(client, [noor_row("1012345678", "أحمد")]).json()
    process(client, job["id"])

    # يغلق العام النشط قبل الاعتماد
    year.status = AcademicYearStatus.CLOSED
    year.save(update_fields=["status"])

    commit = client.post(f"{IMPORTS_URL}{job['id']}/commit/")
    assert commit.status_code == 202
    commit_student_import_job(job["id"])
    refreshed = client.get(f"{IMPORTS_URL}{job['id']}/").json()
    assert refreshed["status"] == "FAILED"
    assert refreshed["error_code"] == "ACTIVE_ACADEMIC_YEAR_REQUIRED"
    assert refreshed["error_message"]
    assert Student.objects.filter(school=school).count() == 0


@pytest.mark.django_db
def test_mapping_ui_flow_with_custom_headers(import_manager):
    """رؤوس غير معروفة → اقتراح ناقص → المستخدم يمرر mapping يدويًا."""
    client, school, _ = import_manager
    headers = ["العمود أ", "العمود ب", "العمود ج", "العمود د"]
    rows = [["1012345678", "أحمد محمد", "الأول الثانوي", "1"]]
    job = upload(client, rows, headers=headers).json()
    assert job["suggested_mapping"]["national_id"] is None

    # بلا mapping → رفض واضح
    missing = process(client, job["id"])
    assert missing.status_code == 400
    assert missing.json()["code"] == "IMPORT_MISSING_REQUIRED_COLUMN"

    manual = {"national_id": 0, "full_name": 1, "grade": 2, "section": 3}
    assert process(client, job["id"], mapping=manual).status_code == 202
    assert client.get(f"{IMPORTS_URL}{job['id']}/").json()["summary"]["new"] == 1


@pytest.mark.django_db
def test_passport_student_reimport_updates_existing_without_duplicate(import_manager):
    client, school, _ = import_manager
    first = run_import(client, [noor_row("n-123 45678", "طالب قديم", number="A-100")])
    assert first.status_code == 200
    original = Student.objects.get(school=school)

    job = upload(client, [noor_row("N12345678", "طالب محدث", number="A-101")]).json()
    assert process(client, job["id"]).status_code == 202
    preview = client.get(f"{IMPORTS_URL}{job['id']}/").json()
    assert preview["summary"]["new"] == 0
    assert preview["summary"]["updated"] == 1
    row = client.get(f"{IMPORTS_URL}{job['id']}/preview/").json()["results"][0]
    assert row["data"]["changes"]["student_number"] == {"changed": True}

    assert commit_and_refresh(client, job["id"]).status_code == 200
    original.refresh_from_db()
    assert Student.objects.filter(school=school).count() == 1
    assert original.full_name == "طالب محدث"
    assert original.student_number == "A-101"

    again = upload(client, [noor_row("N12345678", "طالب محدث", number="A-101")]).json()
    assert process(client, again["id"]).status_code == 202
    assert client.get(f"{IMPORTS_URL}{again['id']}/").json()["summary"]["unchanged"] == 1


@pytest.mark.django_db
def test_only_student_number_column_is_used_as_document_identifier(import_manager):
    client, school, _ = import_manager
    headers = ["رقم الطالب", "اسم الطالب", "الصف", "الفصل"]
    job = upload(client, [["N76543210", "طالب جواز", "الأول الثانوي", "1"]], headers=headers).json()
    assert job["suggested_mapping"]["national_id"] == 0
    assert job["suggested_mapping"]["student_number"] is None
    assert process(client, job["id"]).status_code == 202
    assert client.get(f"{IMPORTS_URL}{job['id']}/").json()["summary"]["new"] == 1
    assert commit_and_refresh(client, job["id"]).status_code == 200
    assert Student.objects.filter(school=school).count() == 1


@pytest.mark.django_db
def test_conflicting_document_and_academic_number_cannot_merge_students(import_manager):
    client, school, _ = import_manager
    original = run_import(client, [noor_row("1012345678", "طالب أصلي", number="A-100")])
    assert original.status_code == 200
    job = upload(client, [noor_row("N12345678", "طالب آخر", number="A-100")]).json()
    assert process(client, job["id"]).status_code == 202
    preview = client.get(f"{IMPORTS_URL}{job['id']}/").json()
    assert preview["summary"]["errors"] == 1
    row = client.get(f"{IMPORTS_URL}{job['id']}/preview/").json()["results"][0]
    assert "IDENTITY_CONFLICT" in row["error_codes"]
    assert client.post(f"{IMPORTS_URL}{job['id']}/commit/").status_code == 409
    assert Student.objects.filter(school=school).count() == 1


@pytest.mark.django_db
def test_import_rejects_identifier_of_an_archived_merged_alias(import_manager):
    client, school, _ = import_manager
    assert (
        run_import(
            client,
            [
                noor_row("N12345678", "طالب معتمد"),
                noor_row("P87654321", "سجل قديم"),
            ],
        ).status_code
        == 200
    )
    target = Student.objects.get(school=school, full_name="طالب معتمد")
    alias = Student.objects.get(school=school, full_name="سجل قديم")
    alias.merged_into = target
    alias.status = "ARCHIVED"
    alias.save(update_fields=["merged_into", "status", "updated_at"])

    job = upload(client, [noor_row("P87654321", "سجل قديم")]).json()
    assert process(client, job["id"]).status_code == 202
    preview = client.get(f"{IMPORTS_URL}{job['id']}/").json()
    assert preview["summary"]["errors"] == 1
    row = client.get(f"{IMPORTS_URL}{job['id']}/preview/").json()["results"][0]
    assert row["error_codes"] == ["MERGED_IDENTIFIER"]


@pytest.mark.django_db
@pytest.mark.parametrize("guardian", ["", "ولي الطالب"])
def test_new_document_with_same_name_and_section_requires_duplicate_review(
    import_manager, guardian
):
    client, school, _ = import_manager
    assert run_import(
        client, [noor_row("N12345678", "طالب بالاسم نفسه", guardian=guardian)]
    ).status_code == 200

    job = upload(
        client, [noor_row("P87654321", "طالب بالاسم نفسه", guardian=guardian)]
    ).json()
    assert process(client, job["id"]).status_code == 202
    preview = client.get(f"{IMPORTS_URL}{job['id']}/").json()
    assert preview["summary"]["new"] == 0
    assert preview["summary"]["errors"] == 1
    row = client.get(f"{IMPORTS_URL}{job['id']}/preview/").json()["results"][0]
    assert row["error_codes"] == ["POSSIBLE_DUPLICATE"]
    assert row["data"]["possible_duplicate_masks"] == ["******5678"]
    assert client.post(f"{IMPORTS_URL}{job['id']}/commit/").status_code == 409
    assert Student.objects.filter(school=school).count() == 1


@pytest.mark.django_db
def test_same_name_with_distinct_guardian_is_not_assumed_duplicate(import_manager):
    client, school, _ = import_manager
    assert run_import(
        client, [noor_row("N12345678", "اسم مشترك", guardian="ولي أول")]
    ).status_code == 200
    job = upload(
        client, [noor_row("P87654321", "اسم مشترك", guardian="ولي ثان")]
    ).json()
    assert process(client, job["id"]).status_code == 202
    preview = client.get(f"{IMPORTS_URL}{job['id']}/").json()
    assert preview["summary"]["new"] == 1
    assert preview["summary"]["errors"] == 0
    assert commit_and_refresh(client, job["id"]).status_code == 200
    assert Student.objects.filter(school=school).count() == 2


@pytest.mark.django_db
def test_repeated_academic_number_with_different_documents_is_blocked(import_manager):
    client, school, _ = import_manager
    job = upload(client, [
        noor_row("1012345678", "طالب أول", number="A-100"),
        noor_row("N12345678", "طالب ثان", number="A-100"),
    ]).json()
    assert process(client, job["id"]).status_code == 202
    preview = client.get(f"{IMPORTS_URL}{job['id']}/").json()
    assert preview["summary"]["duplicates"] == 2
    assert preview["summary"]["new"] == 0
    assert client.post(f"{IMPORTS_URL}{job['id']}/commit/").status_code == 409
    assert Student.objects.filter(school=school).count() == 0
