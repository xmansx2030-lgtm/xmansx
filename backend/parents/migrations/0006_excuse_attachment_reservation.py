from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("parents", "0005_immutable_relation_identity")]

    operations = [
        migrations.AddField(
            model_name="parentexcuserequest",
            name="pending_attachment_token",
            field=models.UUIDField(editable=False, null=True),
        ),
        migrations.AddField(
            model_name="parentexcuseattachment",
            name="upload_token",
            field=models.UUIDField(editable=False, null=True),
        ),
        migrations.AddConstraint(
            model_name="parentexcuseattachment",
            constraint=models.UniqueConstraint(
                fields=("parent_request", "upload_token"), name="uniq_parent_attachment_upload"
            ),
        ),
    ]
