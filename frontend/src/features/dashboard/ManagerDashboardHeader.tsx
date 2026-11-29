import { Activity, ArrowLeft, CalendarDays, ClipboardList, LayoutDashboard, RefreshCw, Send, UsersRound } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import { MANAGER_TASKS_PATH } from "@/app/schoolNavigation";

const QUICK_ACTIONS = [
  { to: "/attendance/monitoring", label: "متابعة التحضير", icon: Activity, inMobileNavigation: true },
  { to: MANAGER_TASKS_PATH, label: "مهام المدرسة", icon: ClipboardList, inMobileNavigation: true },
  { to: "/referrals", label: "متابعة الإحالات", icon: Send, inMobileNavigation: false },
  { to: "/staff", label: "فريق المدرسة", icon: UsersRound, inMobileNavigation: false },
] as const;

interface ManagerDashboardHeaderProps {
  schoolName?: string;
  roleLabel: string;
  dateLabel?: string;
  academicContext?: string;
  attentionCount?: number;
  status: ReactNode;
  ready: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}

export function ManagerDashboardHeader({
  schoolName,
  roleLabel,
  dateLabel,
  academicContext,
  attentionCount = 0,
  status,
  ready,
  refreshing,
  onRefresh,
}: ManagerDashboardHeaderProps) {
  return (
    <header className="manager-dashboard-heading">
      <div className="manager-dashboard-heading-main">
        <div className="manager-dashboard-heading-identity">
          <span aria-hidden className="manager-dashboard-mark"><LayoutDashboard size={23} /></span>
          <div className="min-w-0">
            <div className="manager-dashboard-role-row">
              <p className="manager-dashboard-role">{roleLabel}</p>
              {ready && attentionCount > 0 && (
                <a className="manager-dashboard-priority-link" href="#manager-dashboard-priorities">
                  {attentionCount.toLocaleString("ar-SA")} للمتابعة <ArrowLeft aria-hidden size={13} />
                </a>
              )}
            </div>
            <h1>{schoolName || "لوحة إدارة المدرسة"}</h1>
            {(dateLabel || academicContext) && (
              <p className="manager-dashboard-context" data-testid="dashboard-context">
                <CalendarDays aria-hidden size={15} />
                <span>{[dateLabel, academicContext].filter(Boolean).join(" · ")}</span>
              </p>
            )}
          </div>
        </div>
        <div className="manager-dashboard-refresh">
          <button type="button" onClick={onRefresh} disabled={refreshing}>
            <RefreshCw aria-hidden size={16} className={refreshing ? "motion-safe:animate-spin" : ""} />
            تحديث الآن
          </button>
          {status}
        </div>
      </div>
      {ready && (
        <nav className="manager-dashboard-shortcuts" aria-label="إجراءات سريعة">
          {QUICK_ACTIONS.map(({ to, label, icon: Icon, inMobileNavigation }) => (
            <Link key={to} to={to} data-mobile-shortcut={inMobileNavigation || undefined}>
              <Icon aria-hidden size={17} className="shrink-0" />
              <span>{label}</span>
              <ArrowLeft aria-hidden size={14} className="manager-dashboard-shortcut-arrow" />
            </Link>
          ))}
        </nav>
      )}
    </header>
  );
}
