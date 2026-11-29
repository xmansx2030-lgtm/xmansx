"""Export the filtered warning history without exposing student identifiers."""

from io import BytesIO

from django.http import HttpResponse
from django.utils import timezone
from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from schools.role_labels import school_student_label
from student_warnings.models import WarningRuleType, WarningStatus

XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
STATUS_LABELS = dict(WarningStatus.choices)
COLUMNS = (
    ("رقم الإنذار", "id", 14),
    ("اسم الطالب", "student_name", 28),
    ("الصف وقت الإصدار", "grade_name", 22),
    ("الفصل وقت الإصدار", "section_name", 22),
    ("العام الدراسي", "academic_year", 17),
    ("نوع الإنذار", "warning_type_label", 30),
    ("المستوى", "level_label", 18),
    ("الحالة", "status", 12),
    ("العدد وقت الإصدار", "metric_value_at_issue", 21),
    ("الحد وقت الإصدار", "threshold_at_issue", 21),
    ("الوحدة", "unit", 14),
    ("وقت الإصدار", "issued_at", 21),
    ("أصدره", "issued_by", 24),
    ("ملاحظات", "notes", 32),
    ("وقت الإلغاء", "voided_at", 21),
    ("ألغاه", "voided_by", 24),
    ("سبب الإلغاء", "void_reason", 44),
)


def warning_workbook_response(*, school_name, school_type, rows):
    workbook = Workbook(write_only=True)
    sheet = workbook.create_sheet("سجل الإنذارات")
    sheet.sheet_view.rightToLeft = True
    sheet.freeze_panes = "C4"
    for index, (_, _, width) in enumerate(COLUMNS, start=1):
        sheet.column_dimensions[get_column_letter(index)].width = width

    def cell(value):
        if isinstance(value, str):
            result = WriteOnlyCell(sheet, value=ILLEGAL_CHARACTERS_RE.sub("", value))
            result.data_type = "s"
            result.alignment = Alignment(vertical="top", wrap_text=True)
            return result
        return value

    sheet.append(["المدرسة", cell(school_name)])
    sheet.append([])
    student = school_student_label(school_type, definite=True)
    headers = [
        cell(f"اسم {student}" if key == "student_name" else label)
        for label, key, _ in COLUMNS
    ]
    for header in headers:
        header.font = Font(bold=True, color="FFFFFF")
        header.fill = PatternFill("solid", fgColor="0F766E")
    sheet.append(headers)

    for row in rows:
        values = dict(row, status=STATUS_LABELS[row["status"]])
        values["unit"] = (
            "أيام" if row["warning_type"] == WarningRuleType.UNEXCUSED_FULL_DAY_ABSENCE else "مرات"
        )
        for key in ("issued_at", "voided_at"):
            values[key] = (
                timezone.localtime(row[key]).strftime("%Y-%m-%d %H:%M") if row[key] else None
            )
        sheet.append([cell(values[key]) for _, key, _ in COLUMNS])

    buffer = BytesIO()
    workbook.save(buffer)
    response = HttpResponse(buffer.getvalue(), content_type=XLSX_TYPE)
    response["Content-Disposition"] = 'attachment; filename="student-warnings.xlsx"'
    response["Cache-Control"] = "private, no-store"
    return response
