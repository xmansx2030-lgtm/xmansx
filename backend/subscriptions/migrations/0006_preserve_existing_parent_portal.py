from django.db import migrations

from common.tenant_rls import tenant_context


def preserve_existing_parent_portal(apps, schema_editor):
    School = apps.get_model("schools", "School")
    RegistrationConfig = apps.get_model("parents", "ParentRegistrationConfig")
    GuardianRelation = apps.get_model("parents", "GuardianStudentRelation")
    Subscription = apps.get_model("subscriptions", "SchoolSubscription")
    PlanEntitlement = apps.get_model("subscriptions", "PlanEntitlement")
    SubscriptionEntitlement = apps.get_model("subscriptions", "SubscriptionEntitlement")
    alias = schema_editor.connection.alias
    feature = "PARENT_PORTAL"

    with tenant_context(bypass=True):
        existing = RegistrationConfig.objects.using(alias).filter(enabled=True).order_by().values_list(
            "school_id", flat=True
        )
        active = GuardianRelation.objects.using(alias).filter(status="ACTIVE").order_by().values_list(
            "school_id", flat=True
        )
        schools = School.objects.using(alias).filter(id__in=existing.union(active))
        for school in schools.iterator():
            if feature in school.feature_access:
                continue
            contract = (
                Subscription.objects.using(alias).filter(school_id=school.pk)
                .order_by("-starts_at", "-id").only("plan_id").first()
            )
            if contract is None or PlanEntitlement.objects.using(alias).filter(
                plan_id=contract.plan_id, key=feature,
            ).exists():
                continue
            if SubscriptionEntitlement.objects.using(alias).filter(
                subscription_id=contract.pk, key=feature, is_enabled=False,
            ).exists():
                continue
            school.feature_access = {**school.feature_access, feature: True}
            school.save(using=alias, update_fields=["feature_access"])


class Migration(migrations.Migration):
    dependencies = [
        ("subscriptions", "0005_alter_planentitlement_key_and_more"),
        ("schools", "0007_school_feature_access"),
        ("parents", "0011_merge_custody_and_family_invitations"),
    ]

    operations = [
        migrations.RunPython(preserve_existing_parent_portal, migrations.RunPython.noop),
    ]
