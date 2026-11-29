import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  BellRing,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  Clock3,
  FileCheck2,
  Filter,
  GraduationCap,
  HeartHandshake,
  Settings,
  RefreshCw,
  Send,
  ShieldAlert,
  UsersRound,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { ApiError } from "@/api/client";
import { adaptivePollingInterval, POLLING } from "@/app/polling";
import { Button } from "@/components/Button";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { Spinner } from "@/components/Spinner";
import { getAttendanceSections } from "@/features/attendance/api";
import { sectionLabel } from "@/features/attendance/sectionLabel";
import { PreparationTodayCard, preparationKey } from "@/features/attendance/PreparationTodayCard";
import { schoolScopedKey, useMe } from "@/features/auth/useMe";
import type {
  AttentionItem,
  Comparison,
  DashboardFilters,
  DashboardPreset,
  OverviewResponse,
  SectionsResponse,
  SetupReadinessResponse,
  SetupReadinessStep,
  TodayOperations,
} from "@/features/dashboard/api";
import {
  getAttention,
  getOverview,
  getSections,
  getSetupReadiness,
  getToday,
  getTrend,
} from "@/features/dashboard/api";
import { ManagerDashboardHeader } from "@/features/dashboard/ManagerDashboardHeader";
import { TrendChart } from "@/features/dashboard/TrendChart";
import { actionableOverdue, DeputyWorkspace } from "@/features/dashboard/DeputyWorkspace";
import { LEVEL_LABELS, type WarningLevel } from "@/features/warnings/api";
import type { SchoolType } from "@/types/auth";
import { roleLabel as schoolRoleLabel, studentCountLabel, studentLabel, studentPluralLabel } from "@/utils/roles";
import "./managerDashboard.css";
import "./deputyDashboard.css";

/** تحديث متدرج ومتباعد بين التبويبات لمنع موجة طلبات متزامنة عند بداية الحصة. */
const livePollInterval = adaptivePollingInterval(POLLING.dashboardLive);
const attentionPollInterval = adaptivePollingInterval(POLLING.dashboardAttention);
const overviewPollInterval = adaptivePollingInterval(POLLING.dashboardOverview);
const analyticsPollInterval = adaptivePollingInterval(POLLING.dashboardAnalytics);

const PRESETS: [DashboardPreset, string][] = [
  ["TODAY", "اليوم"],
  ["THIS_WEEK", "هذا الأسبوع"],
  ["LAST_7_DAYS", "آخر ٧ أيام"],
  ["LAST_30_DAYS", "آخر ٣٠ يومًا"],
  ["THIS_MONTH", "هذا الشهر"],
  ["CURRENT_SEMESTER", "الفصل الحالي"],
  ["CUSTOM", "فترة مخصصة"],
];

function localIsoDate(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const dashboardDateFormat = new Intl.DateTimeFormat("ar-SA-u-ca-gregory", {
  weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Riyadh",
});

/**
 * لوحة إدارة المدرسة (م15) — طبقة قراءة فوق أنظمة قائمة.
 *
 * كل رقم هنا مصدره الخادم، بما فيه المقارنة مع الفترة السابقة: الواجهة لا تحسب
 * نسبًا ولا تجمع مؤشرات، وإلا اختلف رقم اللوحة عن رقم التقرير المتخصص.
 */
export function DashboardPage() {
  const me = useMe();
  return <DashboardWorkspace key={me.data?.active_school?.id ?? 0} me={me} />;
}

function DashboardWorkspace({ me }: { me: ReturnType<typeof useMe> }) {
  const queryClient = useQueryClient();
  const activeSchoolId = me.data?.active_school?.id ?? 0;

  const [preset, setPreset] = useState<DashboardPreset>("LAST_7_DAYS");
  const [fromDate, setFromDate] = useState(localIsoDate(-6));
  const [toDate, setToDate] = useState(localIsoDate());
  const [gradeId, setGradeId] = useState<number | "">("");
  const [sectionId, setSectionId] = useState<number | "">("");
  const [preparationOpen, setPreparationOpen] = useState(false);
  const [analyticsOpen, setAnalyticsOpen] = useState(false);

  const filters: DashboardFilters = { preset, fromDate, toDate, gradeId, sectionId };
  const filterKey = [preset, fromDate, toDate, gradeId, sectionId];
  const enabled = activeSchoolId > 0;
  const canManageCalendar = me.data?.roles.includes("SCHOOL_MANAGER") ?? false;
  const setupReadinessQuery = useQuery({
    queryKey: schoolScopedKey(activeSchoolId, "dashboard", "setup-readiness"),
    queryFn: ({ signal }) => getSetupReadiness(signal),
    enabled: enabled && canManageCalendar,
    staleTime: 0,
    refetchOnMount: "always",
  });
  const setupIncomplete =
    canManageCalendar && setupReadinessQuery.isSuccess && !setupReadinessQuery.data.ready;
  const setupReady =
    canManageCalendar && setupReadinessQuery.isSuccess && setupReadinessQuery.data.ready;
  const setupChecking = canManageCalendar && setupReadinessQuery.isPending;
  const setupFailed = canManageCalendar && setupReadinessQuery.isError;
  // المدير يبدأ في وضع آمن: لا تشغيل ولا أرقام قبل إثبات اكتمال جميع المتطلبات.
  const operationalEnabled =
    enabled &&
    (!canManageCalendar || setupReady);
  const analyticsVisible = operationalEnabled && analyticsOpen;
  const invalidRange = preset === "CUSTOM" && (!fromDate || !toDate || fromDate > toDate);
  const analyticsEnabled = analyticsVisible && !invalidRange;
  const overviewEnabled = operationalEnabled && (canManageCalendar || analyticsOpen) && !invalidRange;

  const sectionsListQuery = useQuery({
    queryKey: schoolScopedKey(activeSchoolId, "attendance", "sections"),
    queryFn: ({ signal }) => getAttendanceSections(signal),
    enabled: analyticsVisible,
  });
  const overviewQuery = useQuery({
    queryKey: schoolScopedKey(activeSchoolId, "dashboard", "overview", ...filterKey),
    queryFn: ({ signal }) => getOverview(filters, signal),
    enabled: overviewEnabled,
    refetchInterval: overviewPollInterval,
    refetchIntervalInBackground: false,
  });
  const todayQuery = useQuery({
    queryKey: schoolScopedKey(activeSchoolId, "dashboard", "today"),
    queryFn: ({ signal }) => getToday(signal),
    enabled: operationalEnabled,
    refetchInterval: livePollInterval,
    // تبقى الشاشة الظاهرة لحظية، لكن لا تستمر PWA في polling بالخلفية.
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: "always",
  });
  const trendQuery = useQuery({
    queryKey: schoolScopedKey(activeSchoolId, "dashboard", "trend", ...filterKey),
    queryFn: ({ signal }) => getTrend(filters, signal),
    enabled: analyticsEnabled,
    refetchInterval: analyticsPollInterval,
    refetchIntervalInBackground: false,
  });
  const sectionsQuery = useQuery({
    queryKey: schoolScopedKey(activeSchoolId, "dashboard", "sections", ...filterKey),
    queryFn: ({ signal }) => getSections(filters, signal),
    enabled: analyticsEnabled,
    refetchInterval: analyticsPollInterval,
    refetchIntervalInBackground: false,
  });
  const attentionQuery = useQuery({
    queryKey: schoolScopedKey(activeSchoolId, "dashboard", "attention"),
    queryFn: ({ signal }) => getAttention(signal),
    enabled: operationalEnabled,
    refetchInterval: attentionPollInterval,
    refetchIntervalInBackground: false,
  });

  const academicSetupRequired =
    !canManageCalendar &&
    [
      overviewQuery.error,
      todayQuery.error,
      trendQuery.error,
      sectionsQuery.error,
      attentionQuery.error,
    ].some(
      (error) =>
        error instanceof ApiError && error.code === "ACTIVE_ACADEMIC_YEAR_REQUIRED",
    );
  const schoolType = me.data?.active_school?.school_type ?? "BOYS";
  const workspaceRoleLabel = schoolRoleLabel(
    canManageCalendar ? "SCHOOL_MANAGER" : "VICE_PRINCIPAL",
    schoolType,
  );
  const liveToday = todayQuery.data ?? (canManageCalendar ? overviewQuery.data?.today_operations : undefined);
  const lastUpdatedAt = todayQuery.data
    ? todayQuery.dataUpdatedAt
    : liveToday ? overviewQuery.dataUpdatedAt : 0;
  const dashboardContext = overviewQuery.data?.context;
  const reportDate = liveToday?.date ?? dashboardContext?.today;
  const academicContext = [dashboardContext?.academic_year?.name, dashboardContext?.semester?.name]
    .filter(Boolean).join(" · ");
  const isRefreshing =
    setupReadinessQuery.isFetching || todayQuery.isFetching || attentionQuery.isFetching || overviewQuery.isFetching
    || (analyticsEnabled && (trendQuery.isFetching || sectionsQuery.isFetching));
  const grades = useMemo(() => {
    const map = new Map<number, string>();
    for (const s of sectionsListQuery.data ?? []) {
      if (s.grade_id != null) map.set(s.grade_id, s.grade_name);
    }
    return [...map.entries()];
  }, [sectionsListQuery.data]);
  const sectionOptions = (sectionsListQuery.data ?? []).filter(
    (s) => gradeId === "" || s.grade_id === gradeId,
  );

  function refreshOperationalData() {
    const refreshes: Promise<unknown>[] = [];
    if (canManageCalendar) refreshes.push(setupReadinessQuery.refetch());
    if (operationalEnabled) {
      refreshes.push(todayQuery.refetch(), attentionQuery.refetch());
      refreshes.push(queryClient.refetchQueries({ queryKey: preparationKey(activeSchoolId), type: "active" }));
      if (overviewEnabled) refreshes.push(overviewQuery.refetch());
      if (analyticsEnabled) refreshes.push(trendQuery.refetch(), sectionsQuery.refetch());
    }
    void Promise.all(refreshes);
  }

  const headerStatus = setupChecking ? (
    <p className="text-xs text-amber-100" data-testid="dashboard-setup-checking">جارٍ التحقق من جاهزية المدرسة</p>
  ) : setupIncomplete ? (
    <p className="text-xs text-amber-100" data-testid="dashboard-setup-status">الإعداد غير مكتمل</p>
  ) : setupFailed ? (
    <p className="text-xs text-rose-200" data-testid="dashboard-setup-failed-status">حالة الجاهزية غير مؤكدة</p>
  ) : (
    <p className="text-xs text-white/75" data-testid="dashboard-last-updated">
      {lastUpdatedAt > 0
        ? `آخر تحديث للحضور ${new Date(lastUpdatedAt).toLocaleTimeString("ar-SA", { hour: "2-digit", minute: "2-digit" })}`
        : "يتحدّث الحضور تلقائيًا"}
    </p>
  );

  return (
    <div className={canManageCalendar ? "ds-page manager-dashboard" : "ds-page deputy-dashboard"} data-testid="dashboard-page">
      {canManageCalendar ? (
        <ManagerDashboardHeader
          schoolName={me.data?.active_school?.name}
          roleLabel={workspaceRoleLabel}
          dateLabel={reportDate ? dashboardDateFormat.format(new Date(`${reportDate}T12:00:00+03:00`)) : undefined}
          academicContext={academicContext}
          attentionCount={attentionQuery.data?.total}
          status={headerStatus}
          ready={setupReady}
          refreshing={isRefreshing}
          onRefresh={refreshOperationalData}
        />
      ) : <PageHeader
        icon={ClipboardCheck}
        eyebrow={workspaceRoleLabel}
        title="لوحة المتابعة"
        description={me.data?.active_school?.name}
        tone="executive"
        meta={reportDate || academicContext ? (
          <span className="flex flex-wrap items-center gap-2" data-testid="dashboard-context">
            <CalendarDays aria-hidden size={14} />
            {reportDate && <time dateTime={reportDate}>{dashboardDateFormat.format(new Date(`${reportDate}T12:00:00+03:00`))}</time>}
            {academicContext && <span>{academicContext}</span>}
          </span>
        ) : undefined}
        actions={(
          <div className="deputy-header-refresh">
            <Button variant="headerGhost" onClick={refreshOperationalData} disabled={isRefreshing}>
              <RefreshCw aria-hidden size={16} className={isRefreshing ? "motion-safe:animate-spin" : ""} /> تحديث الآن
            </Button>
            {todayQuery.isError
              ? <p className="text-xs text-amber-100">تعذر تحديث الحضور</p>
              : headerStatus}
          </div>
        )}
      />}

      {setupChecking && (
        <div className="grid min-h-40 place-items-center rounded-3xl border border-slate-200 bg-white shadow-sm" data-testid="setup-readiness-loading">
          <Spinner label="جارٍ فحص جاهزية المدرسة..." />
        </div>
      )}

      {setupIncomplete && <SchoolSetupProgress data={setupReadinessQuery.data} />}

      {setupFailed && (
        <section className="rounded-3xl border border-red-200 bg-white p-5 shadow-sm sm:p-6" data-testid="setup-readiness-error">
          <ErrorState error={setupReadinessQuery.error} />
          <Button className="mt-4" onClick={() => void setupReadinessQuery.refetch()} disabled={setupReadinessQuery.isFetching}>
            <RefreshCw aria-hidden size={16} className={setupReadinessQuery.isFetching ? "animate-spin" : ""} />
            إعادة فحص الجاهزية
          </Button>
        </section>
      )}

      {academicSetupRequired ? (
        <section className="rounded-3xl border border-amber-200 bg-amber-50 p-6 shadow-sm" role="status" data-testid="academic-setup-required">
          <div className="flex items-start gap-4">
            <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-amber-100 text-amber-800"><AlertTriangle aria-hidden size={22} /></span>
            <div>
              <h2 className="text-lg font-black text-amber-950">يلزم تفعيل عام دراسي لبدء التشغيل</h2>
              <p className="mt-2 max-w-3xl text-sm leading-6 text-amber-900">تعتمد مؤشرات الحضور والتنبيهات والفصول على عام دراسي نشط. لن تعرض اللوحة أرقامًا ناقصة أو مضللة قبل اكتمال الإعداد.</p>
              <p className="mt-2 text-sm text-amber-800">{canManageCalendar ? "أنشئ عامًا دراسيًا أو فعّل العام القادم، ثم ارجع إلى هذه اللوحة." : `يمكنك مراجعة التقويم، ويحتاج التفعيل إلى ${schoolRoleLabel("SCHOOL_MANAGER", schoolType)}.`}</p>
              {canManageCalendar && (
                <Link to="/settings?section=calendar" className="mt-4 inline-flex rounded-xl bg-amber-900 px-4 py-2.5 text-sm font-bold text-white hover:bg-amber-950">
                  إعداد العام الدراسي
                </Link>
              )}
              {!canManageCalendar && <Link to="/academic-calendar" className="mt-3 inline-flex min-h-11 items-center font-bold text-amber-900 underline underline-offset-4">فتح التقويم الدراسي</Link>}
            </div>
          </div>
        </section>
      ) : setupIncomplete || setupChecking || setupFailed ? null : (
        <>
          {canManageCalendar ? (
            <>
              <div className="manager-dashboard-grid" data-testid="manager-operational-layout">
                <div className="manager-dashboard-daily">
                  {todayQuery.isError && (
                    <div className="manager-dashboard-card p-4">
                      {liveToday ? <p role="status" className="text-sm font-bold text-amber-900">تعذر تحديث الحضور. تُعرض آخر بيانات متاحة.</p> : <ErrorState error={todayQuery.error} />}
                      <Button className="mt-3" size="sm" variant="secondary" onClick={() => void todayQuery.refetch()} disabled={todayQuery.isFetching}>
                        إعادة محاولة تحديث الحضور
                      </Button>
                    </div>
                  )}
                  {liveToday ? (
                    <SchoolTodayStatusCard data={liveToday} schoolType={schoolType} isManager />
                  ) : todayQuery.isPending && (
                    <div className="manager-dashboard-card grid min-h-48 place-items-center"><Spinner label="جارٍ تحميل ملخص الحضور..." /></div>
                  )}
                </div>
                <div id="manager-dashboard-priorities" className="manager-dashboard-priorities"><AttentionSection query={attentionQuery} schoolType={schoolType} compact /></div>
                {liveToday && <div className="manager-dashboard-operating"><TodayCard data={liveToday} /></div>}
              </div>
              <details className="manager-dashboard-disclosure group" onToggle={(event) => setPreparationOpen(event.currentTarget.open)}>
                <summary>
                  <span className="manager-dashboard-disclosure-icon"><ClipboardCheck aria-hidden size={21} /></span>
                  <span className="min-w-0"><strong>تحضير الحصص اليوم</strong><small>الاعتماد والفصول غير المكتملة لكل حصة.</small></span>
                  <ChevronDown aria-hidden size={19} className="manager-dashboard-disclosure-chevron" />
                </summary>
                {preparationOpen && <PreparationTodayCard schoolId={activeSchoolId} embedded />}
              </details>
            </>
          ) : (
            <>
              <div className="deputy-operational-grid">
                <AttentionSection query={attentionQuery} schoolType={schoolType} compact deputy />
                <DeputyWorkspace
                  parentPortalEnabled={me.data?.school_parent_portal_enabled === true}
                  schoolType={schoolType}
                  today={liveToday}
                  loading={todayQuery.isPending}
                  refreshing={todayQuery.isFetching}
                  error={todayQuery.error}
                  onRetry={() => void todayQuery.refetch()}
                />
              </div>
              {liveToday && <SchoolTodayStatusCard data={liveToday} schoolType={schoolType} />}
              <details className="deputy-disclosure group" onToggle={(event) => setPreparationOpen(event.currentTarget.open)}>
                <summary>
                  <span className="deputy-icon"><ClipboardCheck aria-hidden size={21} /></span>
                  <span><strong>تحضير الحصص اليوم</strong><small>التحاضير المعتمدة والفصول غير المكتملة لكل حصة.</small></span>
                  <ChevronDown aria-hidden size={19} className="deputy-disclosure-chevron" />
                </summary>
                {preparationOpen && <PreparationTodayCard schoolId={activeSchoolId} embedded />}
              </details>
            </>
          )}

          {operationalEnabled && <details className={canManageCalendar ? "manager-dashboard-disclosure manager-dashboard-analytics group" : "deputy-disclosure group"} data-testid="manager-analytics" onToggle={(event) => setAnalyticsOpen(event.currentTarget.open)}>
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 p-5 transition hover:bg-slate-50 sm:p-6">
            <span className="flex items-start gap-3">
              <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-violet-50 text-violet-700"><BarChart3 aria-hidden size={21} /></span>
              <span><strong className="block text-lg font-black text-slate-900">التحليلات والتقارير</strong><span className="mt-1 block text-xs leading-5 text-slate-500">الفترات والمقارنات واتجاه الغياب وترتيب الفصول.</span></span>
            </span>
            <span className="inline-flex items-center gap-2 text-xs font-bold text-slate-600">
              <span className="group-open:hidden">عرض التفاصيل</span>
              <span className="hidden group-open:inline">طيّ التفاصيل</span>
              <ChevronDown aria-hidden size={18} className="shrink-0 transition-transform group-open:rotate-180" />
            </span>
          </summary>
          {analyticsVisible && (
          <div className="space-y-5 border-t border-slate-100 bg-slate-50/40 p-4 sm:p-5">
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-slate-100 text-slate-600"><Filter aria-hidden size={18} /></span>
                <div><h2 className="font-black text-slate-900">نطاق التحليل</h2><p className="mt-1 text-xs text-slate-500">خصص الفترة أو الصف أو الفصل. التشغيل المباشر أعلاه يبقى لليوم الحالي.</p></div>
              </div>
              {overviewQuery.isSuccess && <p className="text-xs text-slate-500" data-testid="dashboard-range">الفترة {overviewQuery.data.context.range.from_date} إلى {overviewQuery.data.context.range.to_date} ({overviewQuery.data.context.range.days} يومًا) · تُقارن بـ {overviewQuery.data.context.previous_range.from_date} إلى {overviewQuery.data.context.previous_range.to_date} ({overviewQuery.data.context.previous_range.days} يومًا)</p>}
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="text-xs font-bold text-slate-600">الفترة
                <select value={preset} onChange={(event) => setPreset(event.target.value as DashboardPreset)} className="mt-1 h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium" data-testid="dashboard-preset">
                  {PRESETS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              {preset === "CUSTOM" ? (
                <div className="grid grid-cols-2 gap-2 sm:col-span-2">
                  <label className="text-xs font-bold text-slate-600">من<input type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} className="mt-1 h-10 w-full rounded-xl border border-slate-300 px-2 text-sm" data-testid="dashboard-from" /></label>
                  <label className="text-xs font-bold text-slate-600">إلى<input type="date" value={toDate} onChange={(event) => setToDate(event.target.value)} className="mt-1 h-10 w-full rounded-xl border border-slate-300 px-2 text-sm" data-testid="dashboard-to" /></label>
                </div>
              ) : null}
              <label className="text-xs font-bold text-slate-600">الصف
                <select value={gradeId} onChange={(event) => { setGradeId(event.target.value === "" ? "" : Number(event.target.value)); setSectionId(""); }} className="mt-1 h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium" data-testid="dashboard-grade">
                  <option value="">كل الصفوف</option>
                  {grades.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </select>
              </label>
              <label className="text-xs font-bold text-slate-600">الفصل
                <select value={sectionId} onChange={(event) => setSectionId(event.target.value === "" ? "" : Number(event.target.value))} className="mt-1 h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium" data-testid="dashboard-section">
                  <option value="">كل الفصول</option>
                  {sectionOptions.map((section) => <option key={section.id} value={section.id}>{sectionLabel(section.grade_name, section.name, section.department)}</option>)}
                </select>
              </label>
            </div>
          </section>

          {invalidRange ? <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm font-bold text-amber-900" role="status">حدد تاريخَي البداية والنهاية، على أن يكون تاريخ النهاية بعد البداية أو مساويًا لها.</p> : <>
          {overviewQuery.isPending && <div className="grid min-h-40 place-items-center rounded-2xl border border-slate-200 bg-white"><Spinner label="جارٍ تحميل مؤشرات المدرسة..." /></div>}
          {overviewQuery.isError && <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><ErrorState error={overviewQuery.error} /></section>}
          {overviewQuery.isSuccess && <OverviewBody data={overviewQuery.data} schoolType={schoolType} />}

          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
            <div className="mb-4 flex items-start gap-3"><span className="grid size-10 shrink-0 place-items-center rounded-xl bg-violet-50 text-violet-700"><BarChart3 aria-hidden size={19} /></span><div><h2 className="font-black text-slate-900">اتجاه الغياب</h2><p className="mt-1 text-xs text-slate-500">تغير مؤشرات المواظبة داخل الفترة المحددة.</p></div></div>
            {trendQuery.isPending && <Spinner />}
            {trendQuery.isError && <ErrorState error={trendQuery.error} />}
            {trendQuery.isSuccess && <>{trendQuery.data.granularity === "WEEK" && <p className="mb-3 rounded-xl bg-amber-50 p-3 text-xs text-amber-800" data-testid="trend-aggregated">الفترة طويلة — النقاط مجمّعة أسبوعيًا.</p>}<TrendChart points={trendQuery.data.points} granularity={trendQuery.data.granularity} schoolType={schoolType} /></>}
          </section>

          <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="flex items-start gap-3 border-b border-slate-100 p-4 sm:p-5"><span className="grid size-10 shrink-0 place-items-center rounded-xl bg-blue-50 text-blue-700"><GraduationCap aria-hidden size={19} /></span><div><h2 className="font-black text-slate-900">الفصول الأكثر احتياجًا للمتابعة</h2><p className="mt-1 text-xs text-slate-500">مرتبة وصفيًا حسب الغياب بدون عذر في الفترة المحددة.</p></div></div>
            {sectionsQuery.isPending && <div className="p-5"><Spinner /></div>}
            {sectionsQuery.isError && <div className="p-5"><ErrorState error={sectionsQuery.error} /></div>}
            {sectionsQuery.isSuccess && <SectionsTable data={sectionsQuery.data} schoolType={schoolType} />}
          </section>
          </>}
          </div>
          )}
          </details>}
        </>
      )}
    </div>
  );
}

function OverviewBody({ data, schoolType }: { data: OverviewResponse; schoolType: SchoolType }) {
  const a = data.attendance;
  return (
    <>
      {a.completeness.is_significant && (
        <p
          className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
          data-testid="completeness-warning"
        >
          ⚠️ {a.completeness.incomplete_pct}% من أيام-{schoolType === "GIRLS" ? "الطالبات" : "الطلاب"} في هذه الفترة لم يكتمل تحضيرها،
          فالأرقام أدناه أقل من الواقع بالضرورة.
        </p>
      )}

      <section>
        <div className="mb-3 flex items-start gap-3"><span className="grid size-10 shrink-0 place-items-center rounded-xl bg-teal-50 text-teal-700"><BarChart3 aria-hidden size={19} /></span><div><h2 className="font-black text-slate-900">مؤشرات الفترة</h2><p className="mt-1 text-xs text-slate-500">ملخص مواظبة المدرسة مع المقارنة بالفترة السابقة.</p></div></div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="dashboard-kpis">
        <Kpi
          testId="kpi-unexcused-full"
          label="غياب يوم كامل بدون عذر"
          value={a.unexcused_full_absence_days}
          comparison={data.comparison.unexcused_full_absence_days}
        />
        <Kpi
          testId="kpi-excused-full"
          label="غياب يوم كامل بعذر"
          value={a.excused_full_absence_days}
        />
        <Kpi
          testId="kpi-partial"
          label="غياب جزئي"
          value={a.partial_absence_days}
          comparison={data.comparison.partial_absence_days}
        />
        <Kpi
          testId="kpi-morning-late"
          label="تأخر صباحي (مرات)"
          value={a.morning_late_occurrences}
          comparison={data.comparison.morning_late_occurrences}
        />
        <Kpi testId="kpi-absent-periods" label="حصص غياب" value={a.absent_periods} />
        <Kpi
          testId="kpi-undetermined"
          label="أيام غير مكتملة البيانات"
          value={a.undetermined_days}
        />
        <Kpi testId="kpi-student-days" label={`أيام-${studentLabel(schoolType)} مشمولة`} value={a.student_days} />
        </div>
      </section>
      <p className="rounded-xl bg-slate-100 px-3 py-2 text-xs text-slate-500" data-testid="unit-note">
        الوحدة: أيام-{studentLabel(schoolType)} (لا عدد {studentPluralLabel(schoolType)} متفردين) · {a.distinct_students} {studentCountLabel(schoolType)} ضمن الفترة ·
        مصدر التأخر: سجل الوصول الصباحي.
      </p>

      <div className="grid gap-3 md:grid-cols-2">
        <FollowUpCard title="الإنذارات" testId="card-warnings">
          <p className="text-sm text-slate-700">
            صادرة في الفترة:{" "}
            <b data-testid="warnings-issued">{data.warnings.issued_in_range.total}</b>{" "}
            (أول {data.warnings.issued_in_range.level_1} · ثانٍ{" "}
            {data.warnings.issued_in_range.level_2} · ثالث{" "}
            {data.warnings.issued_in_range.level_3})
          </p>
          <p className="mt-1 text-sm text-slate-700" data-testid="warnings-due">
            مستحقة ولم تصدر:{" "}
            <b>
              {Object.values(data.warnings.due_students_by_type).reduce((a2, b) => a2 + b, 0)}
            </b>{" "}
            {studentCountLabel(schoolType)}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            «مستحق» حالة لحظية لا تتبع الفترة المحددة، ولا يُجمع مع «الصادر». الإصدار قرار
            إداري يدوي — لا إصدار تلقائي.
          </p>
          <Link to="/warnings" className="mt-2 inline-flex min-h-11 items-center rounded-lg text-xs font-bold text-blue-700">
            فتح الإنذارات ←
          </Link>
        </FollowUpCard>

        <FollowUpCard title="الإحالات" testId="card-referrals">
          <p className="text-sm text-slate-700">
            أُنشئت في الفترة:{" "}
            <b data-testid="referrals-created">{data.referrals.created_in_range.total}</b>
          </p>
          <p className="mt-1 text-sm text-slate-700">
            مفتوحة الآن: <b data-testid="referrals-open">{data.referrals.open_now}</b> · تحتاج
            تعيين وكيل: <b>{data.referrals.unassigned_now}</b>
          </p>
          <p className="mt-1 text-xs text-slate-500">
            أعداد فقط — وصف الإحالة وملاحظات المرشد لا تُعرض في لوحة الإدارة.
          </p>
          <Link to="/referrals" className="mt-2 inline-flex min-h-11 items-center rounded-lg text-xs font-bold text-blue-700">
            فتح الإحالات ←
          </Link>
        </FollowUpCard>

        <FollowUpCard title="الإجراءات والمستندات" testId="card-actions">
          <p className="text-sm text-slate-700">
            إجراءات منفذة: <b data-testid="actions-total">{data.actions.total}</b>
          </p>
          <p className="mt-1 text-sm text-slate-700">
            مستندات جاهزة: <b data-testid="documents-ready">{data.documents.ready}</b> · قيد
            الإنشاء {data.documents.pending} · فاشلة{" "}
            <span className={data.documents.failed > 0 ? "text-red-700" : ""}>
              {data.documents.failed}
            </span>
          </p>
          <p className="mt-1 text-xs text-slate-500">
            عدد الإجراءات نشاط إداري لا مقياس نجاح.
          </p>
        </FollowUpCard>

        <FollowUpCard title="الحالات الإرشادية" testId="card-counseling">
          {data.counseling.available ? (
            <p className="text-sm text-slate-700">
              حالات مفتوحة: <b data-testid="counseling-open">{data.counseling.open_cases}</b> ·
              بانتظار رد {schoolRoleLabel("TEACHER", schoolType)}: {data.counseling.waiting_teacher_responses} · أنشطة متأخرة:{" "}
              {data.counseling.overdue_activities}
            </p>
          ) : (
            <p className="text-sm text-slate-600" data-testid="counseling-unavailable">
              وحدة الإرشاد غير مفعّلة في هذا الإصدار — لا تُعرض أرقام تقديرية بديلة.
            </p>
          )}
        </FollowUpCard>
      </div>
    </>
  );
}

function SchoolSetupProgress({ data }: { data: SetupReadinessResponse }) {
  const progress = data.total_steps > 0
    ? Math.round((data.completed_steps / data.total_steps) * 100)
    : 0;

  return (
    <section
      className="manager-dashboard-card overflow-hidden rounded-3xl border border-amber-200 bg-white shadow-sm"
      aria-labelledby="school-setup-progress-title"
      data-testid="school-setup-progress"
    >
      <div className="manager-dashboard-setup-heading p-5 sm:p-6">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
          <div className="flex items-start gap-3">
            <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-amber-100 text-amber-800">
              <AlertTriangle aria-hidden size={21} />
            </span>
            <div>
              <h2 id="school-setup-progress-title" className="text-lg font-black text-slate-900">
                إعداد المدرسة غير مكتمل
              </h2>
              <p className="mt-1 text-sm leading-6 text-slate-600">أكمل المتطلبات المتبقية لتظهر لوحة الحضور والمتابعة اليومية.</p>
            </div>
          </div>
          <p className="shrink-0 rounded-xl border border-amber-200 bg-white px-3 py-2 text-sm font-black text-amber-950" data-testid="setup-progress-count">
            أُنجز {data.completed_steps} من {data.total_steps}
          </p>
        </div>

        <div
          className="mt-5 h-2 overflow-hidden rounded-full bg-amber-100"
          role="progressbar"
          aria-label="تقدم إعداد المدرسة"
          aria-valuemin={0}
          aria-valuemax={data.total_steps}
          aria-valuenow={data.completed_steps}
        >
          <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${progress}%` }} />
        </div>
      </div>

      <ol className="manager-dashboard-setup-steps grid gap-3 border-t border-slate-100 p-4 sm:p-5 lg:grid-cols-2">
        {data.steps.map((step, index) => (
          <SetupProgressStep key={step.key} step={step} index={index + 1} />
        ))}
      </ol>
    </section>
  );
}

const SETUP_STEP_META: Record<string, { icon: LucideIcon; action: string }> = {
  academic_year: { icon: CalendarDays, action: "إنشاء العام أو تفعيله" },
  semester: { icon: CalendarDays, action: "إعداد الفصل الدراسي" },
  structure: { icon: GraduationCap, action: "إعداد الصفوف والفصول" },
  schedule: { icon: Clock3, action: "إعداد جدول الحصص" },
  students: { icon: GraduationCap, action: "استيراد الطلاب" },
  teachers: { icon: UsersRound, action: "استيراد المعلمين" },
};

function SetupProgressStep({ step, index }: { step: SetupReadinessStep; index: number }) {
  const meta = SETUP_STEP_META[step.key] ?? { icon: Settings, action: "فتح الإعداد" };
  const Icon = meta.icon;
  const actionLabel =
    step.key === "schedule" && step.href?.includes("section=week-days")
      ? "ربط الجدول بأيام الدوام"
      : step.key === "students" || step.key === "teachers"
        ? step.label
        : meta.action;

  return (
    <li
      className={`rounded-2xl border p-4 ${step.complete ? "border-emerald-200 bg-emerald-50/35" : step.actionable ? "border-amber-200 bg-amber-50/30" : "border-slate-200 bg-white"}`}
      data-testid={`setup-step-${step.key}`}
      data-complete={step.complete ? "true" : "false"}
    >
      <div className="flex items-start gap-3">
        <span className={`grid size-10 shrink-0 place-items-center rounded-xl ${step.complete ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"}`}>
          {step.complete ? <CheckCircle2 aria-hidden size={20} /> : <Icon aria-hidden size={19} />}
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-black text-slate-400">الخطوة {index}</span>
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-black ${step.complete ? "bg-emerald-50 text-emerald-700" : step.actionable ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-500"}`}>
              {step.complete ? "مكتملة" : step.actionable ? "جاهزة للتنفيذ" : "بانتظار خطوة سابقة"}
            </span>
          </div>
          <h3 className="mt-1 font-black leading-6 text-slate-900">{step.label}</h3>
          <p className="mt-1 text-xs leading-5 text-slate-600">{step.description}</p>
          {!step.complete && step.blocked_reason && (
            <p className="mt-2 text-xs font-bold leading-5 text-amber-800" data-testid={`setup-step-${step.key}-reason`}>
              {step.blocked_reason}
            </p>
          )}
          {!step.complete && step.actionable && step.href ? (
            <Link
              to={step.href}
              className="manager-dashboard-setup-link mt-3 inline-flex min-h-11 items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-bold transition"
            >
              {actionLabel} <ArrowLeft aria-hidden size={15} />
            </Link>
          ) : !step.complete ? (
            <span
              className="mt-3 inline-flex min-h-10 cursor-not-allowed items-center rounded-xl bg-slate-100 px-3.5 py-2 text-sm font-bold text-slate-400"
              aria-disabled="true"
            >
              أكمل المتطلب السابق
            </span>
          ) : null}
        </div>
      </div>
    </li>
  );
}

function TodayCard({ data: today }: { data: TodayOperations }) {
  const openOverdue = actionableOverdue(today.summary);
  const state = today.operational_state ?? (
    !today.has_active_period
      ? "IDLE"
      : openOverdue > 0
        ? "ACTION_REQUIRED"
        : today.submission_completion_pct === 100
          ? "ON_TRACK"
          : "IN_PROGRESS"
  );
  const presentation = {
    ACTION_REQUIRED: { label: "يلزم إجراء", icon: ShieldAlert, shell: "border-red-200 bg-gradient-to-l from-red-50 to-white", iconClass: "bg-red-100 text-red-700", badge: "bg-red-100 text-red-800 ring-red-200" },
    ON_TRACK: { label: "التشغيل مكتمل", icon: CheckCircle2, shell: "border-emerald-200 bg-gradient-to-l from-emerald-50 to-white", iconClass: "bg-emerald-100 text-emerald-700", badge: "bg-emerald-100 text-emerald-800 ring-emerald-200" },
    IN_PROGRESS: { label: "تشغيل مباشر", icon: Activity, shell: "border-blue-200 bg-gradient-to-l from-blue-50 to-white", iconClass: "bg-blue-100 text-blue-700", badge: "bg-blue-100 text-blue-800 ring-blue-200" },
    IDLE: { label: "لا توجد حصة", icon: Clock3, shell: "border-slate-200 bg-white", iconClass: "bg-slate-100 text-slate-600", badge: "bg-slate-100 text-slate-700 ring-slate-200" },
  }[state];
  const StateIcon = presentation.icon;
  const summary = today.summary;

  return (
    <section
      className={`manager-dashboard-card manager-dashboard-live overflow-hidden rounded-3xl border p-5 shadow-sm sm:p-6 ${presentation.shell}`}
      data-testid="today-card"
      data-state={state}
      id="live-operations"
    >
      <div className="flex flex-col justify-between gap-5 lg:flex-row lg:items-center">
        <div className="flex min-w-0 items-start gap-4">
          <span className={`grid size-12 shrink-0 place-items-center rounded-2xl ${presentation.iconClass}`}><StateIcon aria-hidden size={24} /></span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-black text-slate-900">التشغيل المباشر</h2>
              <span className={`rounded-full px-2.5 py-1 text-[11px] font-bold ring-1 ${presentation.badge}`}>{presentation.label}</span>
            </div>
            <p className="mt-2 text-sm font-bold leading-6 text-slate-800" data-testid={!today.has_active_period ? "no-active-period" : undefined}>
              {today.headline ?? (!today.has_active_period ? "لا توجد حصة جارية الآن." : `${today.period?.name ?? "الحصة الحالية"} قيد التشغيل.`)}
            </p>
            <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-500"><Clock3 aria-hidden size={13} />{today.date} · <span dir="ltr">{formatSchoolTime(today.school_time)}</span></p>
          </div>
        </div>
        <Link to="/attendance/monitoring" className="inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-sm font-bold text-white shadow-sm hover:bg-slate-800">
          عرض تفاصيل الفصول <ArrowLeft aria-hidden size={15} />
        </Link>
      </div>
      {today.has_active_period && summary && (
        <div className="mt-5" data-testid="monitoring-summary-card">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-bold text-slate-800" data-testid="active-period">{today.period?.name} <span dir="ltr" className="font-medium text-slate-500">{today.period?.start_time}–{today.period?.end_time}</span></p>
            <p className="text-xs font-bold text-slate-600" data-testid="submission-pct">نسبة الاعتماد: {today.submission_completion_pct ?? 0}%</p>
          </div>
          <progress aria-label="نسبة اعتماد تحضير الفصول" max={100} value={today.submission_completion_pct ?? 0} className={`block h-2 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-slate-200 ${openOverdue > 0 ? "[&::-webkit-progress-value]:bg-amber-600 [&::-moz-progress-bar]:bg-amber-600" : "[&::-webkit-progress-value]:bg-teal-700 [&::-moz-progress-bar]:bg-teal-700"}`} />
          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="monitoring-summary-line">
            <p className="sr-only">{summary.total} فصلًا: {summary.submitted} مكتمل، {summary.in_progress} قيد التحضير، {summary.not_started} لم يبدأ، {openOverdue} يحتاج متابعة الآن.</p>
            <LiveMetric label="إجمالي الفصول" value={summary.total} tone="slate" />
            <LiveMetric label="تم الاعتماد" value={summary.submitted} tone="green" />
            <LiveMetric label="قيد التحضير" value={summary.in_progress} tone="blue" />
            <LiveMetric label="يحتاج متابعة الآن" value={openOverdue} tone={openOverdue > 0 ? "red" : "slate"} testId="overdue-total" />
          </div>
          {(summary.overdue_submitted ?? 0) > 0 && <p className="mt-3 text-xs font-medium text-amber-800">اعتمد متأخرًا: {summary.overdue_submitted} فصل — معلومة متابعة تاريخية وليست مهمة مفتوحة.</p>}
        </div>
      )}
    </section>
  );
}

function SchoolTodayStatusCard({ data: today, schoolType, isManager = false }: {
  data: TodayOperations;
  schoolType: SchoolType;
  isManager?: boolean;
}) {
  const daily = today.daily_attendance;
  const awaitingPreparation = daily?.awaiting_preparation_students ?? daily?.unrecorded_students ?? 0;
  const missingSummary = daily?.missing_summary_students ?? 0;
  const excluded = daily?.excluded_students ?? 0;
  const inactiveAssignments = daily?.inactive_assignment_students ?? 0;
  const live = today.live_attendance?.status === "AVAILABLE" ? today.live_attendance : undefined;
  const periodLabel = today.period?.name ?? "لا توجد حصة جارية";
  const studentWord = studentLabel(schoolType);

  return (
    <section className="manager-dashboard-card overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm" data-testid="school-today-status-card">
      <div className="manager-dashboard-section-heading flex flex-col justify-between gap-4 border-b border-slate-100 bg-gradient-to-l from-blue-50 via-white to-white p-5 sm:flex-row sm:items-start sm:p-6">
        <div className="flex items-start gap-3">
          <span className="manager-dashboard-section-icon grid size-11 shrink-0 place-items-center rounded-2xl bg-blue-100 text-blue-800"><UsersRound aria-hidden size={21} /></span>
          <div>
            <h2 className="text-lg font-bold text-slate-900">ملخص الحضور اليوم</h2>
            <p className="mt-1 text-sm leading-6 text-slate-600">{schoolType === "GIRLS"
              ? "الأرقام من التحاضير المعتمدة. حضور واحد في أي حصة يجعل الطالبة حاضرة."
              : "الأرقام من التحاضير المعتمدة. حضور واحد في أي حصة يجعل الطالب حاضرًا."}</p>
          </div>
        </div>
      </div>

      <div className="manager-dashboard-metrics grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-4 sm:p-5" data-testid="vice-day-summary">
        <SchoolDayMetric testId="school-daily-present" label="حاضر اليوم" value={daily?.present_students ?? "—"} detail={`يشمل كل ${studentWord} حضر في تحضير معتمد`} tone="green" />
        <SchoolDayMetric testId="school-daily-absent" label="غائب اليوم" value={daily?.absent_students ?? "—"} detail="غياب في كل التحاضير المعتمدة" tone="red" />
        {!isManager && <SchoolDayMetric testId="school-partial-absence" label="غياب جزئي" value={daily?.partial_absence_students ?? "—"} detail="يُحسب ضمن الحضور اليومي" tone="amber" />}
        <SchoolDayMetric testId="school-current-leave" label="مستأذن الآن" value={live?.leave_students ?? "—"} detail="قد يكون ضمن الحضور اليومي إذا حضر قبل خروجه" tone="blue" />
      </div>

      {isManager && today.daily_preparation && <SectionsWithoutPreparation date={today.date} preparation={today.daily_preparation} />}

      <div className="manager-dashboard-coverage space-y-2 border-t border-slate-100 bg-slate-50/70 px-4 py-4 text-xs leading-5 text-slate-700 sm:px-5">
        {!daily && <p className="font-bold text-slate-600">ملخص الحضور اليومي غير متاح.</p>}
        {live ? (
          <p data-testid="school-current-period-line">
            <strong>{periodLabel} الآن:</strong> {live.present_students} حاضرًا · {live.absent_students} غائبًا عن الحصة · {live.leave_students} مستأذنًا.
            {live.pending_students > 0 ? ` التغطية ${live.covered_students} من ${live.total_students}؛ بانتظار تحضير ${live.pending_sections} فصل.` : ""}
          </p>
        ) : today.has_active_period ? (
          <p><strong>{periodLabel}:</strong> بيانات حضور الحصة اللحظية غير متاحة.</p>
        ) : (
          <p data-testid="school-no-active-period"><strong>لا توجد حصة جارية الآن.</strong> يبقى «حضر اليوم» محفوظًا ولا يُصفّر بانتقال الوقت.</p>
        )}
        {daily && (
          <div className="space-y-1" data-testid="school-coverage-line">
            <p data-testid="school-population-line">
              {studentPluralLabel(schoolType)} النشطون في السجل: {daily.roster_students ?? daily.total_students} · ضمن نطاق تحضير اليوم: {daily.total_students}.
            </p>
            {excluded > 0 && (
              <p className="text-amber-800" data-testid="school-excluded-students">
                خارج نطاق تحضير اليوم: {excluded}؛ منهم {inactiveAssignments} مرتبطون بصفوف أو فصول غير فعالة. راجع قيودهم في سجل {studentPluralLabel(schoolType)}.
              </p>
            )}
            {awaitingPreparation > 0 && (
              <p className="text-amber-800" data-testid="school-awaiting-preparation">
                بلا تحضير معتمد في فصولهم: {awaitingPreparation}. لا يدخلون في الحضور أو الغياب بعد.
              </p>
            )}
            {missingSummary > 0 && (
              <p className="text-red-800" data-testid="school-missing-summary">
                تحضير الفصل معتمد لكن ملخص الحضور اليومي مفقود: {missingSummary}. يحتاج السجل إلى مراجعة، ولا يُحسبون حضورًا أو غيابًا حتى يُصحح.
              </p>
            )}
            {(excluded > 0 || daily.unrecorded_students > 0) && (
              <Link to={`/attendance/analytics?tab=daily&status=UNDETERMINED&date=${today.date}`} className="inline-flex min-h-11 items-center rounded-lg font-bold text-blue-800 underline underline-offset-2" data-testid="school-unrecorded-link">
                عرض الطلاب وأسباب عدم التصنيف
              </Link>
            )}
            {daily.unrecorded_students === 0 && <p className="text-emerald-800">صُنّف جميع من يشملهم تحضير اليوم.</p>}
          </div>
        )}
      </div>
    </section>
  );
}

function SectionsWithoutPreparation({ date, preparation }: {
  date: string;
  preparation: NonNullable<TodayOperations["daily_preparation"]>;
}) {
  const sections = preparation.sections_without_records;
  const messages = {
    AVAILABLE: "لا توجد فصول بلا سجل تحضير اليوم.",
    BEFORE_FIRST_PERIOD: "تظهر القائمة عند بدء أول حصة تحضير.",
    NO_SCHEDULE: "لا توجد حصص تحضير مجدولة اليوم.",
  };
  return (
    <section className="border-t border-slate-100 px-4 py-3.5 sm:px-5" aria-labelledby="daily-preparation-title">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h3 id="daily-preparation-title" className="text-sm font-bold text-slate-900">الفصول بلا سجل تحضير اليوم</h3>
        {preparation.status === "AVAILABLE" && (
          <span className={`rounded-lg px-2.5 py-1 text-xs font-bold tabular-nums ${sections.length ? "bg-amber-50 text-amber-900" : "bg-emerald-50 text-emerald-800"}`}
            aria-label={`عدد الفصول ${sections.length}`}>
            {sections.length.toLocaleString("ar-SA")}
          </span>
        )}
      </div>
      {sections.length > 0 ? (
        <ul className="mt-2 grid max-h-40 gap-1.5 overflow-y-auto overscroll-contain sm:grid-cols-2"
          aria-label="الفصول التي لم يبدأ تحضيرها اليوم" tabIndex={sections.length > 3 ? 0 : undefined}>
          {sections.map((section) => (
            <li key={section.section_id}>
              <Link
                to={`/attendance/monitoring?date=${date}&section=${section.section_id}`}
                className="flex min-h-11 items-center justify-between gap-2 rounded-lg border border-amber-100 bg-amber-50/60 px-2.5 py-1.5 text-xs font-bold leading-5 text-amber-950 transition hover:bg-amber-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-amber-700"
              >
                <span className="min-w-0 break-words underline underline-offset-2">{sectionLabel(section.grade_name, section.section_name, section.department)}</span>
                <ArrowLeft aria-hidden size={14} className="shrink-0" />
              </Link>
            </li>
          ))}
        </ul>
      ) : <p className="mt-1.5 text-xs leading-5 text-slate-600">{messages[preparation.status]}</p>}
    </section>
  );
}

function SchoolDayMetric({ testId, label, value, detail, tone }: { testId: string; label: string; value: number | string; detail: string; tone: "green" | "red" | "amber" | "blue" }) {
  const tones = {
    green: "border-emerald-200 bg-emerald-50 text-emerald-900",
    red: "border-red-200 bg-red-50 text-red-900",
    amber: "border-amber-200 bg-amber-50 text-amber-900",
    blue: "border-blue-200 bg-blue-50 text-blue-900",
  };
  return (
    <div className={`manager-dashboard-metric rounded-2xl border p-4 ${tones[tone]}`} data-testid={testId} data-tone={tone}>
      <p className="text-3xl font-black tabular-nums">{value}</p>
      <p className="mt-1 text-sm font-black">{label}</p>
      <p className="mt-2 border-t border-current/10 pt-2 text-[11px] font-bold leading-5 opacity-75">{detail}</p>
    </div>
  );
}

function formatSchoolTime(value: string): string {
  const time = value.includes("T") ? value.split("T")[1] : value;
  return time?.slice(0, 5) ?? value;
}

function LiveMetric({ label, value, tone, testId }: { label: string; value: number; tone: "slate" | "green" | "blue" | "red"; testId?: string }) {
  const tones = { slate: "border-slate-200 bg-white/70 text-slate-800", green: "border-emerald-200 bg-emerald-50 text-emerald-800", blue: "border-blue-200 bg-blue-50 text-blue-800", red: "border-red-200 bg-red-50 text-red-800" };
  return <div className={`rounded-2xl border p-3 ${tones[tone]}`} data-testid={testId}><p className="text-2xl font-black">{value}</p><p className="mt-1 text-[11px] font-bold opacity-80">{label}</p></div>;
}

function Kpi({
  testId,
  label,
  value,
  comparison,
}: {
  testId: string;
  label: string;
  value: number;
  comparison?: Comparison;
}) {
  return (
    <div
      className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md"
      data-testid={testId}
    >
      <p className="text-2xl font-black text-slate-900 sm:text-3xl">{value}</p>
      <p className="mt-1 text-xs font-bold leading-5 text-slate-500">{label}</p>
      {comparison && <ComparisonNote comparison={comparison} />}
    </div>
  );
}

/** المقارنة كما حسبها الخادم — «جديد» بدل نسبة لا نهائية عند أساس صفري. */
function ComparisonNote({ comparison }: { comparison: Comparison }) {
  if (comparison.change_pct === null) {
    return (
      <p className="mt-1 text-[11px] text-slate-500" data-testid="comparison-new">
        {comparison.is_new ? "جديد — لا نظير في الفترة السابقة" : "لا تغيّر"}
      </p>
    );
  }
  const up = comparison.delta > 0;
  return (
    <p
      className={`mt-1 text-[11px] ${up ? "text-red-700" : "text-green-700"}`}
      data-testid="comparison-pct"
    >
      {up ? "▲" : "▼"} {Math.abs(comparison.change_pct)}% مقارنة بالفترة السابقة (
      {comparison.previous})
    </p>
  );
}

function FollowUpCard({
  title,
  testId,
  children,
}: {
  title: string;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <section
      className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
      data-testid={testId}
    >
      <h3 className="mb-3 font-black text-slate-900">{title}</h3>
      {children}
    </section>
  );
}

const ATTENTION_GROUPS: { key: string; label: string; icon: LucideIcon }[] = [
  { key: "attendance_overdue", label: "تحضير متأخر", icon: Activity },
  { key: "warning_due", label: "إنذارات مستحقة", icon: BellRing },
  { key: "excuse_pending", label: "أعذار معلقة", icon: FileCheck2 },
  { key: "referral_unassigned", label: "إحالات تحتاج وكيلًا", icon: Send },
  { key: "referral_assigned", label: "إحالات مسندة إليك", icon: Send },
  { key: "counseling", label: "متابعة إرشادية", icon: UsersRound },
];

function AttentionSection({
  query,
  schoolType,
  compact = false,
  deputy = false,
}: {
  query: ReturnType<typeof useQuery<import("@/features/dashboard/api").AttentionResponse>>;
  schoolType: SchoolType;
  compact?: boolean;
  deputy?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const groups = compact && query.data
    ? ATTENTION_GROUPS.filter(({ key }) => (query.data.counts[key] ?? 0) > 0)
    : ATTENTION_GROUPS;
  const compactItems = query.data ? representativeAttentionItems(query.data.items, deputy ? 4 : 5) : [];
  if (deputy) compactItems.sort((first, second) => Number(second.priority === "HIGH") - Number(first.priority === "HIGH"));
  const visibleItems = compact && !expanded ? compactItems : (query.data?.items ?? []);
  const hasHiddenItems = compact && query.data ? query.data.items.length > compactItems.length : false;
  const viceScope = deputy ? query.data?.vice_scope : undefined;

  return (
    <section
      className="manager-dashboard-card manager-dashboard-attention overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm"
      data-testid="attention-section"
      aria-busy={query.isPending}
    >
      <div className={`manager-dashboard-attention-heading border-b p-5 sm:p-6 ${query.data && query.data.total > 0 ? "border-red-100 bg-gradient-to-l from-red-50 to-white" : "border-emerald-100 bg-gradient-to-l from-emerald-50 to-white"}`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className={`grid size-11 shrink-0 place-items-center rounded-2xl ${query.data && query.data.total > 0 ? "bg-red-100 text-red-700" : "bg-emerald-100 text-emerald-700"}`}>
              {query.data && query.data.total > 0 ? <ShieldAlert aria-hidden size={22} /> : <CheckCircle2 aria-hidden size={22} />}
            </span>
            <div>
              <h2 className="text-lg font-black text-slate-900">{compact ? "ما يحتاج تدخلك" : "تنبيهات وإجراءات مطلوبة"}</h2>
              <p className="mt-1 text-xs leading-5 text-slate-500">
                {deputy
                  ? "التحضير والمواظبة على مستوى المدرسة، والإحالات المسندة إليك."
                  : compact
                  ? "افتح المهمة مباشرة من القائمة."
                  : <>قائمة عمل إداري لحظية — ليست تصنيفًا {schoolType === "GIRLS" ? "للطالبات" : "للطلاب"} ولا تقييمًا لأحد، ولا يترتب عليها أي إجراء تلقائي.</>}
              </p>
              {viceScope && (
                <p className="mt-2 text-xs font-bold leading-5 text-teal-900" data-testid="deputy-referral-scope">
                  {viceScope.grades + viceScope.sections > 0
                    ? <>نطاق الإحالات الجديدة · <span className="whitespace-nowrap">الصفوف {viceScope.grades}</span> · <span className="whitespace-nowrap">الفصول المحددة {viceScope.sections}</span></>
                    : "لا يوجد نطاق لتوجيه إحالات جديدة إليك. يُضبط النطاق من إدارة المدرسة."}
                </p>
              )}
            </div>
          </div>
          {query.isSuccess && (
            <span className={`rounded-full px-3 py-1.5 text-xs font-black ring-1 ${query.data.total > 0 ? "bg-red-100 text-red-800 ring-red-200" : "bg-emerald-100 text-emerald-800 ring-emerald-200"}`}>
              {query.data.total > 0 ? `${query.data.total} ${deputy ? "مهمة معروضة" : "تحتاج متابعة"}` : "الوضع مستقر"}
            </span>
          )}
        </div>
      </div>
      {query.isPending && (
        <div className="p-4">
          <Spinner />
        </div>
      )}
      {query.isError && (
        <div className="space-y-3 p-4">
          {query.data ? <p role="status" className="text-sm font-bold text-amber-900">تعذر تحديث الأولويات. تُعرض آخر قائمة متاحة.</p> : <ErrorState error={query.error} />}
          <Button variant="secondary" size="sm" onClick={() => void query.refetch()} disabled={query.isFetching}>إعادة تحميل الأولويات</Button>
        </div>
      )}
      {query.data && (
        <>
          {groups.length > 0 && <div className={`manager-dashboard-attention-counts grid grid-cols-2 gap-2 p-4 sm:p-5 ${compact ? "sm:grid-cols-3 lg:grid-cols-4" : "sm:grid-cols-3 lg:grid-cols-5"}`}>
            {groups.map(({ key, label, icon: Icon }) => {
              const count = query.data.counts[key] ?? 0;
              return (
                <div key={key} className={`rounded-2xl border p-3 ${count > 0 ? "border-amber-200 bg-amber-50" : "border-slate-200 bg-slate-50"}`} data-testid={`attention-count-${key}`}>
                  <div className="flex items-center justify-between gap-2"><Icon aria-hidden size={16} className={count > 0 ? "text-amber-700" : "text-slate-400"} /><strong className={`text-lg font-black ${count > 0 ? "text-amber-900" : "text-slate-500"}`}>{count}</strong></div>
                  <p className="mt-2 text-[11px] font-bold text-slate-600">{label}</p>
                </div>
              );
            })}
          </div>}
          {query.data.items.length === 0 && !query.isError ? (
            <div className="manager-dashboard-attention-empty px-5 pb-6 text-center" data-testid="attention-empty"><p className="text-sm font-bold text-emerald-800">لا يوجد ما يحتاج متابعة الآن.</p></div>
          ) : visibleItems.length > 0 ? (
            <ul className="manager-dashboard-attention-list space-y-2 border-t border-slate-100 bg-slate-50/60 p-4 sm:p-5" data-testid="attention-items">
              {visibleItems.map((item) => (
                <AttentionRow key={`${item.kind}-${item.entity_id}-${item.target_url}`} item={item} />
              ))}
              {hasHiddenItems && (
                <li className="pt-2 text-center">
                  <button type="button" aria-expanded={expanded} className="min-h-11 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:border-teal-300 hover:text-teal-800" onClick={() => setExpanded((value) => !value)}>
                    {expanded ? "عرض القائمة المختصرة" : `عرض بقية المهام (${query.data.items.length - compactItems.length})`}
                  </button>
                </li>
              )}
            </ul>
          ) : null}
        </>
      )}
    </section>
  );
}

/** يضمن أن الملخص لا تمتلئ أسطره بنوع واحد بينما تختفي أنواع أخرى مهمة. */
function representativeAttentionItems(items: AttentionItem[], limit: number): AttentionItem[] {
  const selected: AttentionItem[] = [];
  const representedKinds = new Set<string>();

  for (const item of items) {
    if (!representedKinds.has(item.kind)) {
      selected.push(item);
      representedKinds.add(item.kind);
    }
    if (selected.length === limit) return selected;
  }
  for (const item of items) {
    if (!selected.includes(item)) selected.push(item);
    if (selected.length === limit) break;
  }
  return selected;
}

function AttentionRow({ item }: { item: AttentionItem }) {
  const presentation: Record<string, { icon: LucideIcon; action: string }> = {
    ATTENDANCE_OVERDUE: { icon: Activity, action: "متابعة التحضير" },
    WARNING_DUE: { icon: BellRing, action: "مراجعة الإنذار" },
    EXCUSE_PENDING: { icon: FileCheck2, action: "مراجعة العذر" },
    PARENT_EXCUSE_PENDING: { icon: HeartHandshake, action: "مراجعة عذر ولي الأمر" },
    PARENT_CORRECTION_PENDING: { icon: FileCheck2, action: "مراجعة تصحيح الحضور" },
    REFERRAL_UNASSIGNED: { icon: Send, action: "تعيين وكيل" },
    REFERRAL_ASSIGNED: { icon: Send, action: "فتح الإحالة" },
    TEACHER_FOLLOW_UP_OVERDUE: { icon: UsersRound, action: "مراجعة طلب المتابعة" },
    CASE_NO_RECENT_ACTIVITY: { icon: UsersRound, action: "فتح ملف الحالة" },
  };
  const meta = presentation[item.kind] ?? { icon: AlertTriangle, action: "فتح المتابعة" };
  const Icon = meta.icon;
  const high = item.priority === "HIGH";
  const action = item.reason_code === "WARNING_RESTORED_AFTER_EXCUSE_CANCELLATION" ? "فتح استحقاق الطالب" : meta.action;
  const text = item.kind === "WARNING_DUE"
    ? item.display_text.replace(/\bLEVEL_[123]\b/g, (level) => LEVEL_LABELS[level as WarningLevel])
    : item.display_text;
  return (
    <li
      className={`manager-dashboard-attention-item flex flex-col justify-between gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center ${high ? "border-red-200 bg-white shadow-sm shadow-red-100/40" : "border-amber-200 bg-white"}`}
      data-testid={`attention-item-${item.kind}-${item.entity_id}`}
      data-priority={item.priority}
    >
      <div className="flex min-w-0 items-start gap-3">
        <span className={`grid size-9 shrink-0 place-items-center rounded-xl ${high ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-700"}`}><Icon aria-hidden size={17} /></span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2"><span className={`rounded-full px-2 py-0.5 text-[10px] font-black ${high ? "bg-red-100 text-red-800" : "bg-amber-100 text-amber-800"}`} aria-label={high ? "أولوية عالية" : "أولوية عادية"}>{high ? "أولوية عالية" : "متابعة"}</span></div>
          <p className="mt-1.5 text-sm font-bold leading-6 text-slate-800">{text}</p>
        </div>
      </div>
      <Link to={item.target_url} className={`inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold ${high ? "bg-red-600 text-white hover:bg-red-700" : "bg-amber-100 text-amber-900 hover:bg-amber-200"}`}>
        {action} <ArrowLeft aria-hidden size={14} />
      </Link>
    </li>
  );
}

function SectionsTable({ data, schoolType }: { data: SectionsResponse; schoolType: SchoolType }) {
  if (data.sections.length === 0) {
    return (
      <p className="p-6 text-sm text-slate-600" data-testid="sections-empty">
        لا توجد بيانات فصول في هذه الفترة.
      </p>
    );
  }
  return (
    <div>
      <table className="block w-full text-sm md:table" data-testid="sections-table">
        <thead className="hidden bg-slate-50 text-slate-600 md:table-header-group">
          <tr>
            <th className="p-2 text-start">الفصل</th>
            <th className="p-2 text-start">{schoolType === "GIRLS" ? "طالبات" : "طلاب"}</th>
            <th className="p-2 text-start">غياب كامل بدون عذر</th>
            <th className="p-2 text-start">غياب كامل (الكل)</th>
            <th className="p-2 text-start">غياب جزئي</th>
            <th className="p-2 text-start">تأخر صباحي</th>
          </tr>
        </thead>
        <tbody className="grid gap-3 p-3 md:table-row-group md:p-0">
          {data.sections.map((row) => (
            <tr
              key={row.section_id}
              className="grid grid-cols-2 gap-3 rounded-2xl border border-slate-200 p-4 md:table-row md:border-x-0 md:border-b-0 md:p-0"
              data-testid={`section-row-${row.section_id}`}
            >
              <td className="col-span-2 p-0 font-bold text-slate-800 md:table-cell md:p-2 md:font-normal">
                <span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">الفصل</span>
                {sectionLabel(row.grade_name, row.section_name, row.department)}
              </td>
              <td className="p-0 text-slate-600 md:table-cell md:p-2"><span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">{schoolType === "GIRLS" ? "طالبات" : "طلاب"}</span>{row.students}</td>
              <td className="p-0 font-medium text-slate-800 md:table-cell md:p-2">
                <span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">غياب بلا عذر</span>
                {row.unexcused_full_absence_days}
              </td>
              <td className="p-0 text-slate-600 md:table-cell md:p-2"><span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">الغياب الكامل</span>{row.full_absence_days}</td>
              <td className="p-0 text-slate-600 md:table-cell md:p-2"><span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">الغياب الجزئي</span>{row.partial_absence_days}</td>
              <td className="p-0 text-slate-600 md:table-cell md:p-2"><span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">التأخر الصباحي</span>{row.morning_late_occurrences}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="p-3 text-xs text-slate-500">
        الترتيب وصفي بأعداد أيام-{studentLabel(schoolType)} داخل الفترة — لا يقيس أداء معلم ولا يصنف فصلًا
        «الأسوأ»، وأعداد {studentPluralLabel(schoolType)} المختلفة بين الفصول تجعل المقارنة المباشرة غير عادلة.
      </p>
    </div>
  );
}
