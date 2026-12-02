"""تسجيل رسائل الغياب في دورة الحذف النهائي للطالب."""

from school_sms.models import AbsenceSmsNotice

_LABEL = "رسائل الغياب النصية"


def register_purge_steps() -> None:
    from students.services import purge

    if _LABEL not in {label for label, _ in purge.PURGE_STEPS}:
        purge.PURGE_STEPS.insert(
            0,
            (_LABEL, lambda ids: AbsenceSmsNotice.objects.filter(student_id__in=ids)),
        )
