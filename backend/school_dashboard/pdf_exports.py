"""Printable PDF exports for the same filtered school reports as Excel."""

from django.http import HttpResponse
from django.template.loader import render_to_string

from common.errors import ApiError
from documents.pdf import MIME_PDF, PdfEngineUnavailable, render_pdf
from documents.render_slots import pdf_render_slot
from school_dashboard.report_exports import (
    REPORT_DEFINITIONS,
    report_cell,
    report_columns,
    report_scope_label,
)


def report_pdf_response(*, report_type: str, school, payload: dict) -> HttpResponse:
    definition = REPORT_DEFINITIONS[report_type]
    columns = report_columns(report_type, school.school_type)
    width = sum(column[2] for column in columns)
    context = payload["context"]
    with pdf_render_slot():
        html = render_to_string("school_dashboard/report_pdf.html", {
            "title": definition["title"],
            "school_name": school.name,
            "date_range": context["range"],
            "scope_label": report_scope_label(context["scope"], school.school_type),
            "count": payload["count"],
            "landscape": report_type != "lateness",
            "columns": [
                {"label": label, "width": f"{weight / width:.4%}"} for label, _, weight in columns
            ],
            "rows": (
                [report_cell(row, key) for _, key, _ in columns] for row in payload["results"]
            ),
        })
        try:
            content = render_pdf(html)
        except PdfEngineUnavailable as error:
            raise ApiError(
                "PDF_ENGINE_UNAVAILABLE",
                "توليد PDF غير متاح حاليًا. حاول مرة أخرى لاحقًا.",
                status_code=503,
            ) from error

    filename = definition["filename"].removesuffix(".xlsx") + ".pdf"
    response = HttpResponse(content, content_type=MIME_PDF)
    response["Content-Disposition"] = f'attachment; filename="{filename}"'
    response["Cache-Control"] = "private, no-store"
    return response
