from django.apps import AppConfig


class SchoolSmsConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "school_sms"
    verbose_name = "رسائل المدارس النصية"

    def ready(self):
        from school_sms.purge_integration import register_purge_steps

        register_purge_steps()
