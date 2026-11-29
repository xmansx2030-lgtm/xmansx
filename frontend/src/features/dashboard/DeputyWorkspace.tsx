import { Activity, ArrowLeft, CalendarClock, ClipboardCheck, ClipboardList, DoorOpen, FileCheck2, HeartHandshake, Send } from "lucide-react";
import { Link } from "react-router-dom";

import { Button } from "@/components/Button";
import { ErrorState } from "@/components/ErrorState";
import { Spinner } from "@/components/Spinner";
import type { TodayOperations } from "@/features/dashboard/api";
import type { SchoolType } from "@/types/auth";

export function actionableOverdue(summary: TodayOperations["summary"] | undefined): number {
  if (!summary) return 0;
  if (summary.overdue_not_started !== undefined || summary.overdue_in_progress !== undefined) {
    return (summary.overdue_not_started ?? 0) + (summary.overdue_in_progress ?? 0);
  }
  return Math.max(0, summary.overdue_total - (summary.overdue_submitted ?? 0));
}

interface DeputyWorkspaceProps {
  schoolType: SchoolType;
  parentPortalEnabled: boolean;
  today?: TodayOperations;
  loading: boolean;
  refreshing: boolean;
  error?: unknown;
  onRetry: () => void;
}

export function DeputyWorkspace({ schoolType, parentPortalEnabled, today, loading, refreshing, error, onRetry }: DeputyWorkspaceProps) {
  const period = today?.has_active_period ? today.period : null;
  const summary = period ? today?.summary : null;
  const overdue = actionableOverdue(summary);
  const href = overdue > 0 ? "/attendance/monitoring?status=OVERDUE_OPEN" : "/attendance/monitoring";
  const title = overdue > 0 ? "التحضير يحتاج تدخلاً الآن" : period ? "متابعة الحصة الحالية" : "تحضير اليوم";
  const shortcuts = [
    { to: "/referrals", label: "فتح الإحالات", icon: Send },
    ...(parentPortalEnabled ? [{ to: "/parent-management?tab=requests", label: "طلبات أولياء الأمور", icon: HeartHandshake }] : []),
    { to: "/excuses", label: "مراجعة الأعذار", icon: FileCheck2 },
    { to: "/student-leaves", label: schoolType === "GIRLS" ? "استئذان طالبة" : "استئذان طالب", icon: DoorOpen },
    { to: "/deputy/tasks", label: "دليل المهام", icon: ClipboardList },
  ] as const;

  return (
    <section className="deputy-panel" aria-labelledby="deputy-workspace-title" data-testid="role-workspace" data-role="VICE_PRINCIPAL">
      <div className="deputy-section-heading">
        <span className="deputy-icon"><Activity aria-hidden size={20} /></span>
        <div>
          <p className="deputy-kicker">محطة عمل {schoolType === "GIRLS" ? "الوكيلة" : "الوكيل"}</p>
          <h2 id="deputy-workspace-title">{title}</h2>
        </div>
      </div>
      <div className="deputy-panel-body">
        {error != null && (
          <div className="space-y-2">
            {today ? <p className="deputy-state" role="status">تعذر التحديث. تُعرض آخر بيانات متاحة.</p> : <ErrorState error={error} />}
            <Button variant="secondary" size="sm" onClick={onRetry} disabled={refreshing}>إعادة محاولة تحديث الحضور</Button>
          </div>
        )}
        {loading && <Spinner label="جارٍ تحميل متابعة التحضير..." />}
        {today && (
          <>
            {period ? (
              <div className="deputy-period">
                <p><CalendarClock aria-hidden size={16} /><strong>{period.name}</strong></p>
                <bdi dir="ltr">{period.start_time} – {period.end_time}</bdi>
              </div>
            ) : <p className="deputy-state">لا توجد حصة جارية الآن.</p>}
            {summary && (summary.total > 0 ? (
              <div className="deputy-preparation-progress">
                <p><strong>اعتماد التحضير</strong><span>{summary.submitted} من {summary.total} فصلًا</span></p>
                <progress aria-label="اعتماد تحضير فصول الحصة" max={summary.total} value={summary.submitted} />
                <p><span>{summary.in_progress} قيد التحضير</span><strong data-overdue={overdue > 0}>{overdue} لم تُعتمد في الموعد</strong></p>
              </div>
            ) : <p className="deputy-state">لا توجد فصول مطلوبة لهذه الحصة.</p>)}
          </>
        )}
        <Link to={href} className="deputy-primary-link">
          <ClipboardCheck aria-hidden size={18} />
          {overdue > 0 ? "معالجة التحضير المتأخر" : "فتح متابعة التحضير"}
          <ArrowLeft aria-hidden size={16} className="ms-auto" />
        </Link>
      </div>
      <nav className="deputy-shortcuts" aria-label="مهام الوكيل">
        {shortcuts.map(({ to, label, icon: Icon }) => (
          <Link to={to} key={to}><Icon aria-hidden size={17} /><span>{label}</span><ArrowLeft aria-hidden size={14} /></Link>
        ))}
      </nav>
    </section>
  );
}
