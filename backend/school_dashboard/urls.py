from django.urls import path

from school_dashboard.api import views

urlpatterns = [
    path("dashboard/overview/", views.DashboardOverviewView.as_view()),
    path("dashboard/today/", views.DashboardTodayView.as_view()),
    path("dashboard/setup-readiness/", views.DashboardSetupReadinessView.as_view()),
    path("dashboard/attendance-trend/", views.DashboardTrendView.as_view()),
    path("dashboard/sections/", views.DashboardSectionsView.as_view()),
    path("dashboard/attention/", views.DashboardAttentionView.as_view()),
    path("reports/absence/export.xlsx", views.AttendanceReportView.as_view(export_format="xlsx")),
    path("reports/absence/export.pdf", views.AttendanceReportView.as_view(export_format="pdf")),
    path("reports/absence/", views.AttendanceReportView.as_view()),
    path("reports/lateness/export.xlsx", views.LatenessReportView.as_view(export_format="xlsx")),
    path("reports/lateness/export.pdf", views.LatenessReportView.as_view(export_format="pdf")),
    path("reports/lateness/", views.LatenessReportView.as_view()),
    path("reports/referrals/export.xlsx", views.ReferralsReportView.as_view(export_format="xlsx")),
    path("reports/referrals/export.pdf", views.ReferralsReportView.as_view(export_format="pdf")),
    path("reports/referrals/", views.ReferralsReportView.as_view()),
]
