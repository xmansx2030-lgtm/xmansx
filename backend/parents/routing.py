from django.db.models import F, Q

from parents.models import GuardianStudentRelation, RelationStatus


def current_guardians(*, school_id):
    return GuardianStudentRelation.objects.filter(
        school_id=school_id,
        student__school_id=school_id,
        student__merged_into__isnull=True,
        status=RelationStatus.ACTIVE,
        user__is_active=True,
    ).filter(Q(contact_bound=False) | Q(contact_revision=F("student__guardian_contact_revision")))


def absence_sms_mobiles(*, school_id, students):
    """Resolve the approved recipient for each student without querying per row."""
    mobiles = {}
    managed_ids = []
    for student in students:
        if student.guardian_sms_managed:
            mobiles[student.id] = ""
            managed_ids.append(student.id)
        else:
            mobiles[student.id] = student.guardian_mobile
    if managed_ids:
        mobiles.update(
            current_guardians(school_id=school_id)
            .filter(
                student_id__in=managed_ids,
                receive_absence_sms=True,
            )
            .values_list("student_id", "user__mobile")
        )
    return mobiles


def pickup_guardians(student):
    return current_guardians(school_id=student.school_id).filter(
        student=student,
        pickup_allowed=True,
        pickup_id_last4__regex=r"^[0-9]{4}$",
    )


def pickup_is_current(student, relation):
    return bool(
        relation
        and relation.student_id == student.id
        and relation.school_id == student.school_id
        and not student.merged_into_id
        and relation.status == RelationStatus.ACTIVE
        and relation.user.is_active
        and relation.pickup_allowed
        and relation.pickup_id_last4
        and (
            not relation.contact_bound
            or relation.contact_revision == student.guardian_contact_revision
        )
    )
