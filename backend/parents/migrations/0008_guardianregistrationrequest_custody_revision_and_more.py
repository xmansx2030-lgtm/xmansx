# ruff: noqa: S608

import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


SCHOOL_SCOPE = (
    "current_setting('app.rls_bypass', true) = 'on' OR "
    "school_id = NULLIF(current_setting('app.current_school_id', true), '')::bigint"
)
RECEIPT_SCOPE = (
    f"{SCHOOL_SCOPE} OR receipt_hash = NULLIF(current_setting('app.parent_receipt_hash', true), '')"
)
OWNER_SCOPE = "requested_by_id = NULLIF(current_setting('app.current_user_id', true), '')::bigint"
TARGETS = (
    ("student_id", "students_student"),
    ("registration_id", "parents_guardianregistrationrequest"),
    ("relation_id", "parents_guardianstudentrelation"),
)


def apply_custody_guards(apps, schema_editor):
    schema_editor.execute("ALTER TABLE parents_custodyreview ENABLE ROW LEVEL SECURITY")
    schema_editor.execute("ALTER TABLE parents_custodyreview FORCE ROW LEVEL SECURITY")
    schema_editor.execute(
        f"CREATE POLICY custody_school ON parents_custodyreview USING ({SCHOOL_SCOPE}) "
        f"WITH CHECK ({SCHOOL_SCOPE})"
    )
    for field, table in TARGETS:
        schema_editor.execute(
            f"CREATE CONSTRAINT TRIGGER custody_school_{field} AFTER INSERT OR UPDATE ON parents_custodyreview "
            "DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW "
            f"EXECUTE FUNCTION public.xmansx_enforce_same_school_fk('public', '{table}', '{field}')"
        )
    schema_editor.execute(
        f"ALTER POLICY parent_select ON parents_guardianregistrationrequest USING ({RECEIPT_SCOPE} OR {OWNER_SCOPE})"
    )
    with schema_editor.connection.cursor() as cursor:
        cursor.execute("SELECT current_setting('app.rls_bypass', true)")
        old_scope = cursor.fetchone()[0] or ""
        cursor.execute("SELECT set_config('app.rls_bypass', 'on', true)")
        cursor.execute("""
            UPDATE students_student AS student SET custody_revision = 1, guardian_pickup_managed = true
            WHERE student.custody_revision = 0 AND EXISTS (
                SELECT 1 FROM parents_guardianstudentrelation AS relation
                WHERE relation.student_id = student.id AND relation.school_id = student.school_id
                  AND relation.is_custodian
            )
        """)
        cursor.execute("SELECT set_config('app.rls_bypass', %s, true)", [old_scope])


def remove_custody_guards(apps, schema_editor):
    schema_editor.execute(
        f"ALTER POLICY parent_select ON parents_guardianregistrationrequest USING ({RECEIPT_SCOPE})"
    )
    # The custody policies and triggers are dropped with their table.


class Migration(migrations.Migration):
    dependencies = [
        ("parents", "0007_guardianregistrationrequest_access_policy_and_more"),
        ("schools", "0006_schoolsettings_absence_sms_message_template"),
        ("students", "0010_student_custody_revision"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AddField(
            model_name="guardianregistrationrequest",
            name="custody_revision",
            field=models.PositiveIntegerField(db_default=0, default=0),
        ),
        migrations.CreateModel(
            name="CustodyReview",
            fields=[
                (
                    "id",
                    models.BigAutoField(
                        auto_created=True, primary_key=True, serialize=False, verbose_name="ID"
                    ),
                ),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                (
                    "kind",
                    models.CharField(
                        choices=[
                            ("REGISTRATION", "ربط حساب"),
                            ("PERMISSIONS", "صلاحيات العلاقة"),
                            ("RELATION", "إعادة اعتماد العلاقة"),
                        ],
                        max_length=16,
                    ),
                ),
                (
                    "status",
                    models.CharField(
                        choices=[
                            ("PENDING", "بانتظار المراجع الثاني"),
                            ("APPROVED", "معتمد"),
                            ("REJECTED", "مغلق دون اعتماد"),
                        ],
                        default="PENDING",
                        max_length=12,
                    ),
                ),
                ("revision", models.PositiveIntegerField()),
                ("payload", models.JSONField()),
                ("review_note", models.CharField(blank=True, default="", max_length=600)),
                (
                    "proposed_by",
                    models.ForeignKey(
                        null=True,
                        on_delete=django.db.models.deletion.SET_NULL,
                        related_name="+",
                        to=settings.AUTH_USER_MODEL,
                    ),
                ),
                (
                    "registration",
                    models.ForeignKey(
                        null=True,
                        on_delete=django.db.models.deletion.CASCADE,
                        to="parents.guardianregistrationrequest",
                    ),
                ),
                (
                    "relation",
                    models.ForeignKey(
                        null=True,
                        on_delete=django.db.models.deletion.CASCADE,
                        to="parents.guardianstudentrelation",
                    ),
                ),
                (
                    "reviewed_by",
                    models.ForeignKey(
                        null=True,
                        on_delete=django.db.models.deletion.SET_NULL,
                        related_name="+",
                        to=settings.AUTH_USER_MODEL,
                    ),
                ),
                (
                    "school",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE, to="schools.school"
                    ),
                ),
                (
                    "student",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE, to="students.student"
                    ),
                ),
            ],
            options={
                "constraints": [
                    models.UniqueConstraint(
                        condition=models.Q(("status", "PENDING")),
                        fields=("student",),
                        name="uniq_pending_student_custody_review",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(
                            models.Q(("proposed_by", models.F("reviewed_by")), _negated=True),
                            models.Q(("status", "APPROVED"), _negated=True),
                            _connector="OR",
                        ),
                        name="custody_distinct_approval",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(
                            models.Q(
                                ("kind", "REGISTRATION"),
                                ("registration__isnull", False),
                                ("relation__isnull", True),
                            ),
                            models.Q(
                                ("kind__in", ["PERMISSIONS", "RELATION"]),
                                ("registration__isnull", True),
                                ("relation__isnull", False),
                            ),
                            _connector="OR",
                        ),
                        name="custody_review_single_target",
                    ),
                ],
            },
        ),
        migrations.RunPython(apply_custody_guards, remove_custody_guards),
    ]
