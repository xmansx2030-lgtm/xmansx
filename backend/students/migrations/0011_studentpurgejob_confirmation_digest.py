from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("students", "0010_student_custody_revision")]

    operations = [
        migrations.AddField(
            model_name="studentpurgejob",
            name="confirmation_digest",
            field=models.CharField(blank=True, db_default="", default="", editable=False, max_length=64),
        ),
        migrations.AddConstraint(
            model_name="studentpurgejob",
            constraint=models.UniqueConstraint(
                fields=("confirmation_digest",),
                condition=~models.Q(confirmation_digest=""),
                name="uniq_purge_confirmation_digest",
            ),
        ),
    ]
