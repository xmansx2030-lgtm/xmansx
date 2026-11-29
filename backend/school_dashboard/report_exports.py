"""Columns and display values shared by school report exports."""

from typing import Any

from schools.role_labels import school_student_label

REPORT_DEFINITIONS: dict[str, dict[str, Any]] = {
    "absence": {
        "title": "تقرير الغياب",
        "sheet": "الغياب",
        "filename": "absence-report.xlsx",
        "columns": [
            ("الطالب", "full_name", 24),
            ("جوال ولي الأمر", "guardian_mobile", 18),
            ("الصف", "grade_name", 14),
            ("الفصل", "section_name", 12),
            ("أيام غياب كامل", "full_absence_days", 16),
            ("أيام غياب جزئي", "partial_absence_days", 16),
            ("حصص غياب", "absent_periods", 14),
            ("حصص بعذر", "excused_absent_periods", 14),
            ("حصص دون عذر", "unexcused_absent_periods", 16),
            ("أيام غير مكتملة", "incomplete_days", 16),
        ],
    },
    "lateness": {
        "title": "تقرير التأخر الصباحي",
        "sheet": "التأخر",
        "filename": "lateness-report.xlsx",
        "columns": [
            ("الطالب", "full_name", 24),
            ("الصف", "grade_name", 14),
            ("الفصل", "section_name", 12),
            ("مرات التأخر الصباحي", "morning_occurrences", 20),
            ("الدقائق المحتسبة", "morning_minutes", 18),
        ],
    },
    "referrals": {
        "title": "تقرير مسار الإحالات",
        "sheet": "الإحالات",
        "filename": "referrals-report.xlsx",
        "columns": [
            ("الطالب", "student.full_name", 24),
            ("الصف", "student.grade_name", 14),
            ("الفصل", "student.section_name", 12),
            ("الفئة", "category_label", 16),
            ("السبب", "reason_label", 22),
            ("المحيل", "created_by_name", 20),
            ("الوكيل المسؤول", "assigned_vice_principal_name", 20),
            ("المرشد", "assigned_counselor_name", 20),
            ("الأولوية", "priority_label", 12),
            ("الحالة", "status_label", 14),
            ("التاريخ", "created_at", 18),
        ],
    },
}


def report_columns(report_type: str, school_type: str) -> list[tuple[str, str, int]]:
    student = school_student_label(school_type, definite=True)
    labels = {"full_name": student, "student.full_name": student}
    if school_type == "GIRLS":
        labels.update({
            "created_by_name": "المحيلة",
            "assigned_vice_principal_name": "الوكيلة المسؤولة",
            "assigned_counselor_name": "المرشدة",
        })
    return [
        (labels.get(key, label), key, width)
        for label, key, width in REPORT_DEFINITIONS[report_type]["columns"]
    ]


def report_cell(row: dict, key: str) -> Any:
    value: Any = row
    for part in key.split("."):
        if not isinstance(value, dict):
            return ""
        value = value.get(part)
    if key == "created_at" and value:
        return value.split("T", 1)[0]
    return value if value is not None else ""


def report_scope_label(scope: dict, school_type: str) -> str:
    scope_label = "كل المدرسة"
    if scope.get("student_filtered"):
        student = school_student_label(school_type, definite=True)
        selected = "المحددة" if school_type == "GIRLS" else "المحدد"
        scope_label = f"سجل {student} {selected} بالفلتر"
    elif scope.get("section_id"):
        scope_label = "فصل محدد حسب الفلتر"
    elif scope.get("grade_id"):
        scope_label = "صف محدد حسب الفلتر"
    if scope.get("counselor_membership_id"):
        counselor = "المرشدة" if school_type == "GIRLS" else "المرشد"
        scope_label = f"الإحالات الخاصة ب{counselor}" + (
            f" - {scope_label}" if scope_label != "كل المدرسة" else ""
        )

    return scope_label
