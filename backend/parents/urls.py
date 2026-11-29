from django.urls import include, path

from parents import api
from parents import family_invitation_api as family

urlpatterns = [
    path("staff/parents/families/", family.StaffFamiliesView.as_view()),
    path("parent/family-invitation/check/", family.FamilyInvitationCheckView.as_view()),
    path("parent/family-invitation/activate/", family.FamilyInvitationActivationView.as_view()),
    path("parent/registration/<uuid:token>/", api.RegistrationView.as_view()),
    path("parent/registration/status/", api.ReceiptView.as_view()),
    path("parent/registrations/", api.OwnRegistrationsView.as_view()),
    path("parent/activation/check/", api.ActivationCheckView.as_view()),
    path("parent/activation/", api.ActivationView.as_view()),
    path("parent/account/password/", api.ParentPasswordView.as_view()),
    path("parent/session/", api.ParentSessionView.as_view()),
    path("parent/children/", api.ChildrenView.as_view()),
    path("parent/children/<int:relation_id>/", api.ChildView.as_view()),
    path("parent/children/<int:relation_id>/history/", api.HistoryView.as_view()),
    path("staff/parents/settings/", api.ParentSettingsView.as_view()),
    path("staff/parents/registrations/", api.StaffRegistrationListView.as_view()),
    path("staff/parents/registrations/<int:request_id>/", api.StaffRegistrationView.as_view()),
    path(
        "staff/parents/registrations/<int:request_id>/decision/",
        api.StaffRegistrationDecisionView.as_view(),
    ),
    path(
        "staff/parents/registrations/<int:request_id>/activation/",
        api.StaffActivationReissueView.as_view(),
    ),
    path("staff/parents/relations/", api.StaffRelationsView.as_view()),
    path("staff/parents/custody-reviews/", api.StaffCustodyReviewsView.as_view()),
    path(
        "staff/parents/custody-reviews/<int:review_id>/decision/",
        api.StaffCustodyDecisionView.as_view(),
    ),
    path(
        "staff/parents/relations/<int:relation_id>/permissions/",
        api.StaffGuardianPermissionsView.as_view(),
    ),
    path(
        "staff/parents/relations/<int:relation_id>/decision/",
        api.StaffRelationDecisionView.as_view(),
    ),
    path("staff/parents/", include("parents.contact_urls")),
    path("", include("parents.request_urls")),
]
