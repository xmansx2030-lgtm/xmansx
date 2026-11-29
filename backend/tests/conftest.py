from datetime import timedelta

import pytest
from django.utils import timezone

from accounts.models import User
from memberships.models import MembershipStatus, SchoolMembership, SchoolMembershipRole
from schools.models import School, SchoolStatus
from subscriptions.models import EntitlementKey, PlanEntitlement, SaaSPlan, SchoolSubscription

PASSWORD = "Str0ng-Pass-2026"


@pytest.fixture(autouse=True)
def _isolated_cache():
    """عدادات rate limit تعيش في Redis (db الاختبارات) — تنظف قبل كل اختبار
    حتى لا تتراكم محاولات الدخول من نفس IP عبر الاختبارات."""
    from django.core.cache import cache, caches

    cache.clear()
    caches["security"].clear()
    yield


@pytest.fixture(autouse=True)
def _isolated_media_root(settings, tmp_path):
    settings.MEDIA_ROOT = tmp_path / "media"


@pytest.fixture
def make_user(db):
    def _make(mobile: str, **kwargs) -> User:
        verified = kwargs.pop("recovery_email_verified", False)
        user = User.objects.create_user(mobile=mobile, password=PASSWORD, **kwargs)
        if verified:
            from tests.parent_email_helpers import provision_verified_recovery_email

            provision_verified_recovery_email(user)
        return user

    return _make


@pytest.fixture
def enable_parent_portal(db):
    def _enable(school):
        plan = SaaSPlan.objects.create(code=f"family-{school.pk}", name_ar="باقة بوابة ولي الأمر")
        PlanEntitlement.objects.create(plan=plan, key=EntitlementKey.PARENT_PORTAL, is_enabled=True)
        now = timezone.now()
        return SchoolSubscription.objects.create(
            school=school, plan=plan, status="ACTIVE",
            starts_at=now - timedelta(days=1), ends_at=now + timedelta(days=365),
        )

    return _enable


@pytest.fixture
def make_school(db, enable_parent_portal):
    counter = iter(range(1, 100))

    def _make(name: str = "", status: str = SchoolStatus.ACTIVE, *, parent_portal=False) -> School:
        n = next(counter)
        school = School.objects.create(
            name=name or f"مدرسة {n}", slug=f"school-{n}", status=status,
            feature_access={},  # Legacy-school fixtures retain their original contract.
        )
        if parent_portal:
            enable_parent_portal(school)
        return school

    return _make


@pytest.fixture
def make_membership(db):
    def _make(
        user: User,
        school: School,
        roles: list[str] | None = None,
        status: str = MembershipStatus.ACTIVE,
    ) -> SchoolMembership:
        membership = SchoolMembership.objects.create(user=user, school=school, status=status)
        for role in roles or []:
            SchoolMembershipRole.objects.create(membership=membership, role=role)
        return membership

    return _make


@pytest.fixture
def role_client(make_user, make_school, make_membership):
    """عميل مسجل الدخول بأدوار محددة في مدرسة (تُنشأ إن لم تمرر) — مدرسة واحدة = اختيار تلقائي."""
    from django.test import Client

    counter = iter(range(100, 200))

    def _make(roles: list[str], school=None):
        school = school or make_school()
        mobile = f"0550009{next(counter):03d}"
        user = make_user(mobile)
        make_membership(user, school, roles)
        client = Client()
        response = client.post(
            "/api/v1/auth/login/",
            {"mobile": mobile, "password": PASSWORD},
            content_type="application/json",
        )
        assert response.status_code == 200
        return client, school, user

    return _make


@pytest.fixture
def login_client(client):
    """عميل مسجل الدخول بجوال معين."""

    def _login(mobile: str, password: str = PASSWORD):
        response = client.post(
            "/api/v1/auth/login/",
            {"mobile": mobile, "password": password},
            content_type="application/json",
        )
        return client, response

    return _login
