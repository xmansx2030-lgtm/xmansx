import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Bell, CalendarDays, ClipboardList, GraduationCap, UserRoundPlus } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { adaptivePollingInterval } from "@/app/polling";
import { Badge } from "@/components/Badge";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { Pagination } from "@/components/Pagination";
import { PageSkeleton } from "@/components/Skeleton";
import { useMe } from "@/features/auth/useMe";
import { getChildren, parentKey, type Child } from "@/features/parent/api";
import { AttendanceCounts, dateTime, DayBadge, displayDate, RELATION_LABELS, studentClass, todayDate } from "@/features/parent/shared";

export function ParentHomePage() {
  return <ChildrenOverview />;
}

export function ParentAttendancePage() {
  return <ChildrenOverview attendance />;
}

function ChildrenOverview({ attendance = false }: { attendance?: boolean }) {
  const me = useMe();
  const [page, setPage] = useState(1);
  const children = useQuery({
    queryKey: parentKey(me.data?.id, "children", page),
    queryFn: ({ signal }) => getChildren(signal, page),
    enabled: me.isSuccess,
    refetchInterval: adaptivePollingInterval(30_000),
    refetchIntervalInBackground: false,
    refetchOnMount: "always",
  });
  const date = todayDate();

  return (
    <div className="parent-page">
      <header className={attendance ? "parent-page-heading" : "parent-welcome"}>
        <div>
          {!attendance && (
            <time dateTime={date} className="parent-welcome-date">
              <CalendarDays aria-hidden size={17} />
              {displayDate(date, true)}
            </time>
          )}
          <h1>{attendance ? "المواظبة" : "أبنائي"}</h1>
          <p>{attendance ? "اختر الطالب لعرض سجل الحضور والغياب حسب الفترة." : "حالة الحضور اليوم وآخر التنبيهات لكل طالب."}</p>
        </div>
        {!attendance && (
          <Link to="/parent/account?section=add" className="parent-link parent-link-on-dark">
            <UserRoundPlus aria-hidden size={18} /> إضافة ابن
          </Link>
        )}
      </header>
      {children.isPending && <PageSkeleton label="جارٍ تحميل الأبناء" />}
      {children.isError && <ErrorState error={children.error} />}
      {children.isSuccess && (
        children.data.results.length === 0 ? (
          <EmptyState
            icon={GraduationCap}
            title="لا يوجد طلاب مرتبطون بالحساب"
            description="اطلب رابط التسجيل من المدرسة لإضافة طالب إلى حسابك."
          />
        ) : (
          <div className={attendance ? "parent-attendance-list" : "parent-children-grid"}>
            {children.data.results.map((child) => (
              <ChildCard key={child.relation_id} child={child} attendance={attendance} />
            ))}
          </div>
        )
      )}
      <Pagination page={page} onChange={setPage} hasNext={!!children.data?.next} hasPrevious={!!children.data?.previous} />
    </div>
  );
}

function ChildCard({ child, attendance }: { child: Child; attendance: boolean }) {
  const student = child.status === "ACTIVE" ? child.student : null;
  const path = `/parent/children/${child.relation_id}`;
  const newNotifications = child.new_notifications ?? 0;
  const requiredActions = child.required_actions ?? 0;

  return (
    <article
      className={`parent-card parent-student${attendance ? " parent-student-row" : ""}`}
      data-testid={`parent-child-${child.relation_id}`}
      aria-labelledby={`parent-student-name-${child.relation_id}`}
    >
      <div className="parent-student-identity">
        <span className="parent-student-icon"><GraduationCap aria-hidden size={23} /></span>
        <div className="min-w-0">
          <h2 id={`parent-student-name-${child.relation_id}`}>{student?.full_name ?? "ربط الطالب"}</h2>
          <p>{[child.school.name, studentClass(student)].filter(Boolean).join(" · ")}</p>
        </div>
      </div>
      {!student ? (
        <div className="parent-student-unavailable">
          <Badge tone="warning">{RELATION_LABELS[child.status]}</Badge>
          <p>تواصل مع المدرسة لمعرفة حالة ربط الطالب بحسابك.</p>
        </div>
      ) : attendance ? (
        <Link to={`${path}?tab=history`} className="parent-link parent-link-secondary">
          عرض سجل المواظبة <ArrowLeft aria-hidden size={17} />
        </Link>
      ) : (
        <>
          <div className="parent-student-status">
            <div className="parent-student-status-title">
              <p className="font-bold">الحضور اليوم</p>
              <DayBadge day={child.today} />
            </div>
            {child.today && <AttendanceCounts day={child.today} />}
            {child.today?.updated_at && <p className="parent-meta">آخر تحديث {dateTime(child.today.updated_at)}</p>}
          </div>
          {child.receive_notifications !== false && <Link
            to={`/parent/notifications?relation_id=${child.relation_id}`}
            className={`parent-student-notice${requiredActions > 0 ? " parent-student-notice-action" : ""}`}
            aria-label={`تنبيهات وإجراءات ${student.full_name}`}
          >
            <Bell aria-hidden size={18} />
            <span className="flex flex-wrap gap-x-4 gap-y-1">
              {newNotifications === 0 && requiredActions === 0 ? "التنبيهات" : (
                <>
                  {newNotifications > 0 && <span>تنبيهات جديدة <strong>{newNotifications}</strong></span>}
                  {requiredActions > 0 && <span>إجراءات مطلوبة <strong>{requiredActions}</strong></span>}
                </>
              )}
            </span>
            <ArrowLeft aria-hidden size={16} className="ms-auto shrink-0" />
          </Link>}
          <div className="parent-card-actions">
            <Link to={path} className="parent-link parent-link-primary">
              متابعة المواظبة <ArrowLeft aria-hidden size={17} />
            </Link>
            {child.can_submit !== false && <Link to={`${path}?tab=requests`} className="parent-link parent-link-secondary">
              <ClipboardList aria-hidden size={17} /> تقديم طلب
            </Link>}
          </div>
        </>
      )}
    </article>
  );
}
