"""Idle expiry for the family portal and for accounts signed in only as guardians."""

from datetime import timedelta

from django.conf import settings
from django.utils import timezone

from common.errors import ApiError

PARENT_DEADLINE_KEY = "_parent_session_deadline"
PARENT_ONLY_KEY = "_parent_session_only"


def renew_parent_session(session) -> int:
    timeout = settings.PARENT_SESSION_IDLE_TIMEOUT_SECONDS
    deadline = timezone.now() + timedelta(seconds=timeout)
    session[PARENT_DEADLINE_KEY] = deadline.timestamp()
    if session.get(PARENT_ONLY_KEY):
        session.set_expiry(deadline)
    return timeout * 1000


def reset_parent_session_after_login(session, account: dict) -> None:
    if PARENT_DEADLINE_KEY in session:
        session.cycle_key()
        session.pop(PARENT_DEADLINE_KEY, None)
    if session.pop(PARENT_ONLY_KEY, False):
        session.set_expiry(None)
    if (
        account["has_parent_portal"]
        and not account["memberships"]
        and not account["invitations"]
        and not account["is_platform_admin"]
    ):
        session[PARENT_ONLY_KEY] = True
        renew_parent_session(session)


def check_parent_session(request) -> int:
    session = request.session
    deadline = session.get(PARENT_DEADLINE_KEY)
    if deadline is None:
        from memberships.models import MembershipStatus, SchoolMembership
        from parents.models import GuardianStudentRelation
        from platform_team.access import get_platform_access

        user = request.user
        household_only = (
            not SchoolMembership.objects.filter(
                user=user, status__in=(MembershipStatus.ACTIVE, MembershipStatus.INVITED)
            ).exists()
            and not get_platform_access(user)["is_platform_user"]
            and GuardianStudentRelation.objects.filter(user=user).exists()
        )
        if household_only:
            session[PARENT_ONLY_KEY] = True
        return renew_parent_session(session)

    remaining = int((deadline - timezone.now().timestamp()) * 1000)
    if remaining <= 0:
        raise ApiError(
            "PARENT_SESSION_IDLE",
            "انتهت جلسة ولي الأمر بسبب الخمول. سجّل الدخول مجددًا.",
            status_code=401,
        )
    return remaining
