"""Share the configured PDF concurrency limit across documents and report exports."""

from contextlib import contextmanager

from django.conf import settings
from django.db import connection

from common.errors import ApiError

PDF_RENDER_LOCK_NAMESPACE = 1_901_202_600


@contextmanager
def pdf_render_slot():
    if connection.vendor != "postgresql":
        yield
        return

    slot = None
    with connection.cursor() as cursor:
        for candidate in range(settings.PDF_RENDER_CONCURRENCY):
            cursor.execute(
                "SELECT pg_try_advisory_lock(%s)", [PDF_RENDER_LOCK_NAMESPACE + candidate],
            )
            if cursor.fetchone()[0]:
                slot = candidate
                break
    if slot is None:
        raise ApiError(
            "PDF_GENERATION_BUSY",
            "خدمة إنشاء ملفات PDF مشغولة حاليًا. حاول مرة أخرى بعد قليل.",
            status_code=429,
        )
    try:
        yield
    finally:
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_advisory_unlock(%s)", [PDF_RENDER_LOCK_NAMESPACE + slot])
