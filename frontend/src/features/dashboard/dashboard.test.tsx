import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { queryClient } from "@/app/queryClient";
import { buildMe, membership, mockApi } from "@/test/mockApi";
import { renderApp } from "@/test/renderApp";

function roleMe(roles: string[]) {
  return buildMe({
    active_school: { id: 10, name: "ثانوية الأندلس", slug: "andalus" },
    roles: roles as never,
    memberships: [membership(1, 10, "ثانوية الأندلس", roles as never)],
  });
}

const OVERVIEW = {
  context: {
    academic_year: { id: 1, name: "1447/1448" },
    semester: { id: 2, name: "الفصل الأول" },
    timezone: "Asia/Riyadh",
    today: "2026-08-19",
    range: { from_date: "2026-08-13", to_date: "2026-08-19", days: 7, preset: "LAST_7_DAYS" },
    previous_range: {
      from_date: "2026-08-06",
      to_date: "2026-08-12",
      days: 7,
      preset: "LAST_7_DAYS",
    },
    scope: { grade_id: null, section_id: null },
  },
  today_operations: {
    school_time: "09:15",
    date: "2026-08-19",
    period: { sequence: 3, name: "الحصة الثالثة", start_time: "09:00", end_time: "09:45" },
    alert: null,
    summary: { total: 12, submitted: 9, in_progress: 1, not_started: 2, overdue_total: 2 },
    submission_completion_pct: 75,
    has_active_period: true,
    live_attendance: {
      status: "AVAILABLE",
      total_students: 320,
      covered_students: 280,
      pending_students: 40,
      present_students: 250,
      absent_students: 18,
      leave_students: 5,
      morning_late_students: 7,
      daily_absent_students: 9,
      daily_covered_students: 260,
      daily_pending_sections: 3,
      covered_sections: 10,
      pending_sections: 2,
      current_period_sequence: 3,
    },
    daily_attendance: {
      total_students: 320,
      present_students: 297,
      absent_students: 23,
      partial_absence_students: 14,
      unrecorded_students: 0,
    },
  },
  attendance: {
    unit: "STUDENT_DAYS",
    student_days: 400,
    distinct_students: 80,
    full_absence_days: 30,
    partial_absence_days: 12,
    no_absence_days: 340,
    undetermined_days: 18,
    unexcused_full_absence_days: 21,
    excused_full_absence_days: 8,
    mixed_full_absence_days: 1,
    absent_periods: 260,
    unexcused_absent_periods: 200,
    excused_absent_periods: 60,
    morning_late_occurrences: 25,
    morning_late_minutes: 180,
    morning_arrivals: 350,
    completeness: {
      complete_student_days: 382,
      incomplete_student_days: 18,
      incomplete_pct: 4.5,
      is_significant: false,
    },
  },
  comparison: {
    unexcused_full_absence_days: {
      current: 21,
      previous: 14,
      delta: 7,
      change_pct: 50,
      is_new: false,
    },
    full_absence_days: { current: 30, previous: 30, delta: 0, change_pct: 0, is_new: false },
    partial_absence_days: {
      current: 12,
      previous: 0,
      delta: 12,
      change_pct: null,
      is_new: true,
    },
    morning_late_occurrences: {
      current: 25,
      previous: 40,
      delta: -15,
      change_pct: -37.5,
      is_new: false,
    },
    absent_periods: { current: 260, previous: 250, delta: 10, change_pct: 4, is_new: false },
  },
  warnings: {
    academic_year: { id: 1, name: "1447/1448" },
    due_is_point_in_time: true,
    due_students_by_type: {
      UNEXCUSED_FULL_DAY_ABSENCE: 4,
      MORNING_LATE_OCCURRENCES: 2,
    },
    issued_students_by_type: { UNEXCUSED_FULL_DAY_ABSENCE: 3, MORNING_LATE_OCCURRENCES: 1 },
    issued_in_range: {
      total: 5,
      level_1: 3,
      level_2: 2,
      level_3: 0,
      by_type: { UNEXCUSED_FULL_DAY_ABSENCE: 4, MORNING_LATE_OCCURRENCES: 1 },
    },
  },
  actions: { total: 9, by_type: { GUARDIAN_CALL: 6, GUARDIAN_SUMMON: 3 } },
  documents: { ready: 6, pending: 1, failed: 0, by_type: { WARNING_NOTICE: 6 } },
  referrals: {
    created_in_range: { total: 4, new: 2, acknowledged: 1, closed: 1, cancelled: 0 },
    by_category: { ATTENDANCE: 3, ACADEMIC: 1 },
    by_source: { TEACHER: 3, VICE_PRINCIPAL: 1 },
    open_now: 3,
    unassigned_now: 1,
  },
  counseling: {
    available: true,
    reason: null,
    open_cases: 7,
    waiting_teacher_responses: 2,
    overdue_activities: 1,
  },
};

const TREND = {
  unit: "STUDENT_DAYS",
  granularity: "DAY",
  context: { range: OVERVIEW.context.range, scope: OVERVIEW.context.scope },
  points: [
    {
      date: "2026-08-17",
      full_absence: 10,
      partial_absence: 4,
      unexcused_full_absence: 7,
      undetermined: 6,
      morning_late: 9,
    },
    {
      date: "2026-08-18",
      full_absence: 12,
      partial_absence: 5,
      unexcused_full_absence: 8,
      undetermined: 6,
      morning_late: 8,
    },
    {
      date: "2026-08-19",
      full_absence: 8,
      partial_absence: 3,
      unexcused_full_absence: 6,
      undetermined: 6,
      morning_late: 8,
    },
  ],
};

const SECTIONS = {
  unit: "STUDENT_DAYS",
  context: { range: OVERVIEW.context.range, scope: OVERVIEW.context.scope },
  sections: [
    {
      section_id: 3,
      section_name: "2",
      grade_name: "الأول الثانوي",
      students: 28,
      student_days: 140,
      full_absence_days: 18,
      partial_absence_days: 7,
      unexcused_full_absence_days: 13,
      morning_late_occurrences: 11,
    },
  ],
};

const ATTENTION = {
  total: 2,
  item_cap_per_kind: 10,
  counts: {
    attendance_overdue: 1,
    warning_due: 1,
    excuse_pending: 0,
    referral_unassigned: 0,
    counseling: 0,
  },
  items: [
    {
      kind: "ATTENDANCE_OVERDUE",
      entity_type: "SECTION",
      entity_id: 3,
      reason_code: "SECTION_NOT_SUBMITTED",
      display_text: "الأول الثانوي / 2 — متأخر 14 دقيقة",
      priority: "HIGH",
      target_url: "/attendance/monitoring",
      occurred_at: null,
    },
    {
      kind: "WARNING_DUE",
      entity_type: "STUDENT",
      entity_id: 5,
      reason_code: "WARNING_THRESHOLD_REACHED",
      display_text: "محمد أحمد — بلغ عتبة LEVEL_1 (5)",
      priority: "HIGH",
      target_url: "/warnings",
      occurred_at: null,
    },
  ],
};

const SETUP_STEPS = [
  {
    key: "academic_year",
    label: "تفعيل العام الدراسي",
    description: "أنشئ عامًا دراسيًا ثم فعّله.",
    complete: true,
    href: "/settings?section=calendar",
    actionable: false,
    blocked_reason: null,
  },
  {
    key: "semester",
    label: "تفعيل الفصل الدراسي",
    description: "أنشئ الفصل الدراسي الحالي وفعّله.",
    complete: true,
    href: "/settings?section=calendar",
    actionable: false,
    blocked_reason: null,
  },
  {
    key: "structure",
    label: "إعداد الصفوف والفصول",
    description: "أضف صفًا وفصلًا واحدًا على الأقل.",
    complete: true,
    href: "/settings?section=structure",
    actionable: false,
    blocked_reason: null,
  },
  {
    key: "schedule",
    label: "ربط جدول الحصص بأيام الدراسة",
    description: "أنشئ جدول حصص واربطه بيوم دراسي واحد على الأقل.",
    complete: true,
    href: "/settings?section=bell-schedules",
    actionable: false,
    blocked_reason: null,
  },
  {
    key: "students",
    label: "إضافة الطلاب",
    description: "استورد بيانات الطلاب من ملف نور.",
    complete: true,
    href: "/students/import",
    actionable: false,
    blocked_reason: null,
  },
  {
    key: "teachers",
    label: "إضافة المعلمين",
    description: "استورد بيانات المعلمين من ملف نور.",
    complete: true,
    href: "/staff/import",
    actionable: false,
    blocked_reason: null,
  },
];

const SETUP_READY = {
  ready: true,
  completed_steps: SETUP_STEPS.length,
  total_steps: SETUP_STEPS.length,
  steps: SETUP_STEPS,
};

function incompleteSetup({
  complete = [],
  actionable = [],
  blockedReason = "أكمل العام الدراسي أولًا.",
}: {
  complete?: string[];
  actionable?: string[];
  blockedReason?: string;
} = {}) {
  const steps = SETUP_STEPS.map((step) => ({
    ...step,
    complete: complete.includes(step.key),
    actionable: actionable.includes(step.key),
    blocked_reason:
      complete.includes(step.key) || actionable.includes(step.key) ? null : blockedReason,
  }));
  return {
    ready: false,
    completed_steps: steps.filter((step) => step.complete).length,
    total_steps: steps.length,
    steps,
  };
}

function mockDashboard(overrides: Record<string, unknown> = {}) {
  return mockApi({
    "/auth/me/": { body: roleMe(["SCHOOL_MANAGER"]) },
    "/attendance/sections/": {
      body: [
        { id: 3, name: "2", grade_id: 1, grade_name: "الأول الثانوي", students_count: 28 },
        { id: 4, name: "1", grade_id: 2, grade_name: "الثاني الثانوي", students_count: 25 },
      ],
    },
    "/dashboard/today/": { body: OVERVIEW.today_operations },
    "/dashboard/overview/": { body: OVERVIEW },
    "/dashboard/attendance-trend/": { body: TREND },
    "/dashboard/sections/": { body: SECTIONS },
    "/dashboard/attention/": { body: ATTENTION },
    "/dashboard/setup-readiness/": { body: SETUP_READY },
    "/staff/": { body: { count: 4, next: null, previous: null, results: [] } },
    ...overrides,
  });
}

async function openAnalytics() {
  const panel = await screen.findByTestId("manager-analytics");
  await userEvent.click(within(panel).getByText("التحليلات والتقارير"));
}

describe("لوحة إدارة المدرسة", () => {
  beforeEach(() => {
    queryClient.clear();
  });

  it("تعرض المؤشرات بوحدتها والمقارنة كما حسبها الخادم", async () => {
    mockDashboard();
    renderApp("/dashboard");
    await openAnalytics();

    expect(await screen.findByTestId("kpi-unexcused-full")).toHaveTextContent("21");
    expect(screen.getByTestId("kpi-excused-full")).toHaveTextContent("8");
    expect(screen.getByTestId("kpi-undetermined")).toHaveTextContent("18");
    expect(screen.getByTestId("unit-note")).toHaveTextContent("أيام-طالب");

    // التأخر المدرسي مصدره الحضور الصباحي وحده.
    expect(screen.getByTestId("kpi-morning-late")).toHaveTextContent("25");

    expect(
      within(screen.getByTestId("kpi-unexcused-full")).getByTestId("comparison-pct"),
    ).toHaveTextContent("50%");
  });

  it.each(["SCHOOL_MANAGER", "VICE_PRINCIPAL"])("%s sees family actions linked to the exact request", async (role) => {
    mockDashboard({
      "/auth/me/": { body: roleMe([role as "SCHOOL_MANAGER" | "VICE_PRINCIPAL"]) },
      "/dashboard/attention/": { body: { total: 2, counts: { parent_excuse_pending: 1, parent_correction_pending: 1 }, items: [
        { kind: "PARENT_EXCUSE_PENDING", entity_id: 901, priority: "NORMAL", display_text: "عذر ولي أمر بانتظار المراجعة", target_url: "/parent-management?tab=requests&type=EXCUSE&request=901" },
        { kind: "PARENT_CORRECTION_PENDING", entity_id: 902, priority: "NORMAL", display_text: "طلب تصحيح حضور بانتظار المراجعة", target_url: "/parent-management?tab=requests&type=CORRECTION&request=902" },
      ] } },
    });
    renderApp("/dashboard");
    expect(await screen.findByRole("link", { name: "مراجعة عذر ولي الأمر" })).toHaveAttribute("href", "/parent-management?tab=requests&type=EXCUSE&request=901");
    expect(screen.getByRole("link", { name: "مراجعة تصحيح الحضور" })).toHaveAttribute("href", "/parent-management?tab=requests&type=CORRECTION&request=902");
  });

  it("أساس صفري يظهر «جديد» لا نسبة لا نهائية", async () => {
    mockDashboard();
    renderApp("/dashboard");
    await openAnalytics();

    const partial = await screen.findByTestId("kpi-partial");
    expect(within(partial).getByTestId("comparison-new")).toHaveTextContent("جديد");
    expect(within(partial).queryByTestId("comparison-pct")).toBeNull();
  });

  it("تعلن الفترة المقارَن بها صراحةً بطولها", async () => {
    mockDashboard();
    renderApp("/dashboard");
    await openAnalytics();

    const range = await screen.findByTestId("dashboard-range");
    expect(range).toHaveTextContent("2026-08-13");
    expect(range).toHaveTextContent("2026-08-06");
    expect(range).toHaveTextContent("7 يومًا");
  });

  it("تحذر من نقص البيانات حين يكون النقص جوهريًا", async () => {
    mockDashboard();
    const view = renderApp("/dashboard");
    await openAnalytics();
    await screen.findByTestId("kpi-unexcused-full");
    expect(screen.queryByTestId("completeness-warning")).toBeNull();

    view.unmount();
    queryClient.clear();
    mockDashboard({
      "/dashboard/overview/": {
        body: {
          ...OVERVIEW,
          attendance: {
            ...OVERVIEW.attendance,
            completeness: {
              complete_student_days: 200,
              incomplete_student_days: 200,
              incomplete_pct: 50,
              is_significant: true,
            },
          },
        },
      },
    });
    renderApp("/dashboard");
    await openAnalytics();
    expect(await screen.findByTestId("completeness-warning")).toHaveTextContent("50%");
  });

  it("تفصل «المستحق» عن «الصادر» ولا تجمعهما", async () => {
    mockDashboard();
    renderApp("/dashboard");
    await openAnalytics();

    const card = await screen.findByTestId("card-warnings");
    expect(within(card).getByTestId("warnings-issued")).toHaveTextContent("5");
    expect(within(card).getByTestId("warnings-due")).toHaveTextContent("6");
    expect(card).toHaveTextContent("لحظية");
    expect(card).toHaveTextContent("لا إصدار تلقائي");
  });

  it("تعرض أعداد الحالات الإرشادية بعد دمج م14 وبلا أي نص إرشادي", async () => {
    mockDashboard();
    renderApp("/dashboard");
    await openAnalytics();

    const card = await screen.findByTestId("card-counseling");
    expect(within(card).getByTestId("counseling-open")).toHaveTextContent("7");
    // الإحالة ≠ الحالة: العددان مستقلان في اللوحة
    const referrals = await screen.findByTestId("card-referrals");
    expect(within(referrals).getByTestId("referrals-open")).toHaveTextContent("3");
  });

  it("تعلن غياب وحدة الإرشاد بدل رقم بديل", async () => {
    mockDashboard({
      "/dashboard/overview/": {
        body: {
          ...OVERVIEW,
          counseling: {
            available: false,
            reason: "COUNSELING_MODULE_NOT_INSTALLED",
            open_cases: null,
            waiting_teacher_responses: null,
            overdue_activities: null,
          },
        },
      },
    });
    renderApp("/dashboard");
    await openAnalytics();
    expect(await screen.findByTestId("counseling-unavailable")).toHaveTextContent(
      "غير مفعّلة",
    );
  });

  it("تعرض الإحالات كأعداد بلا أي نص وصف", async () => {
    mockDashboard();
    renderApp("/dashboard");
    await openAnalytics();

    const card = await screen.findByTestId("card-referrals");
    expect(within(card).getByTestId("referrals-created")).toHaveTextContent("4");
    expect(within(card).getByTestId("referrals-open")).toHaveTextContent("3");
    expect(card).toHaveTextContent("لا تُعرض في لوحة الإدارة");
  });

  it("تعرض طابور المتابعة بروابط الانتقال المباشر", async () => {
    mockDashboard();
    renderApp("/dashboard");

    const section = await screen.findByTestId("attention-section");
    expect(section).toHaveTextContent("افتح المهمة مباشرة من القائمة");
    // ترويسة القسم تظهر قبل وصول البيانات — ننتظر العدّاد نفسه
    expect(await screen.findByTestId("attention-count-attendance_overdue")).toHaveTextContent(
      "1",
    );
    const row = screen.getByTestId("attention-item-ATTENDANCE_OVERDUE-3");
    expect(row).toHaveTextContent("أولوية عالية");
    expect(within(row).getByRole("link", { name: "متابعة التحضير" })).toHaveAttribute(
      "href",
      "/attendance/monitoring",
    );
  });

  it("يعرض عودة استحقاق الإنذار مع رابط الطالب بعد إلغاء العذر", async () => {
    const target = "/warnings?student=5&warning_type=UNEXCUSED_FULL_DAY_ABSENCE";
    mockDashboard({
      "/dashboard/attention/": { body: {
        ...ATTENTION,
        items: [ATTENTION.items[0], {
          ...ATTENTION.items[1],
          reason_code: "WARNING_RESTORED_AFTER_EXCUSE_CANCELLATION",
          display_text: "محمد أحمد — عاد استحقاق LEVEL_1 بعد إلغاء العذر",
          target_url: target,
        }],
      } },
    });
    renderApp("/dashboard");
    const row = await screen.findByTestId("attention-item-WARNING_DUE-5");
    expect(row).toHaveTextContent("عاد استحقاق الإنذار الأول بعد إلغاء العذر");
    expect(within(row).getByRole("link", { name: "فتح استحقاق الطالب" })).toHaveAttribute("href", target);
  });

  it("تعرض حالة المدرسة والحصة بتغطية واضحة بدل دمج الطلاب غير المحضّرين", async () => {
    mockDashboard();
    renderApp("/dashboard");

    await screen.findByTestId("school-today-status-card");
    expect(screen.getByTestId("school-daily-present")).toHaveTextContent("297");
    expect(screen.getByTestId("school-daily-absent")).toHaveTextContent("23");
    expect(screen.queryByTestId("school-partial-absence")).not.toBeInTheDocument();
    expect(screen.getByTestId("school-current-leave")).toHaveTextContent("5");
    expect(screen.getByTestId("school-current-period-line")).toHaveTextContent("250 حاضرًا");
    expect(screen.getByTestId("school-current-period-line")).toHaveTextContent("18 غائبًا عن الحصة");
    expect(screen.getByTestId("school-current-period-line")).toHaveTextContent("بانتظار تحضير 2 فصل");
    expect(screen.getByTestId("school-population-line")).toHaveTextContent("ضمن نطاق تحضير اليوم: 320");
    expect(screen.getByTestId("school-coverage-line")).toHaveTextContent("صُنّف جميع من يشملهم تحضير اليوم");
  });

  it("تعرض الفصول بلا سجل تحضير منذ بداية اليوم داخل ملخص الحضور", async () => {
    mockDashboard({
      "/dashboard/today/": { body: {
        ...OVERVIEW.today_operations,
        daily_preparation: { status: "AVAILABLE", sections_without_records: [
          { section_id: 7, grade_name: "الثاني الثانوي", section_name: "ب", department: "المسار العام" },
        ] },
      } },
    });
    renderApp("/dashboard");

    const summary = await screen.findByTestId("school-today-status-card");
    expect(Array.from(within(summary).getByTestId("vice-day-summary").children, (card) => card.getAttribute("data-testid"))).toEqual([
      "school-daily-present", "school-daily-absent", "school-current-leave",
    ]);
    const preparation = await within(summary).findByRole("region", { name: "الفصول بلا سجل تحضير اليوم" });
    expect(within(preparation).getByLabelText("عدد الفصول 1")).toBeInTheDocument();
    expect(within(preparation).getByRole("link", { name: "الثاني الثانوي / فصل ب / المسار العام" })).toHaveAttribute(
      "href",
      `/attendance/monitoring?date=${OVERVIEW.today_operations.date}&section=7`,
    );
  });

  it("توضح فرق السجل والقيود المعطلة والملخص المفقود للمدير", async () => {
    const scenario = {
      ...OVERVIEW.today_operations,
      daily_attendance: {
        roster_students: 970,
        total_students: 966,
        present_students: 810,
        absent_students: 155,
        partial_absence_students: 11,
        unrecorded_students: 1,
        awaiting_preparation_students: 0,
        missing_summary_students: 1,
        excluded_students: 4,
        inactive_assignment_students: 4,
      },
    };
    mockDashboard({
      "/dashboard/today/": { body: scenario },
      "/dashboard/overview/": { body: { ...OVERVIEW, today_operations: scenario } },
    });
    renderApp("/dashboard");

    expect(await screen.findByTestId("school-population-line")).toHaveTextContent("970");
    expect(screen.getByTestId("school-population-line")).toHaveTextContent("966");
    expect(screen.getByTestId("school-excluded-students")).toHaveTextContent("4");
    expect(screen.getByTestId("school-missing-summary")).toHaveTextContent("ملخص الحضور اليومي مفقود: 1");
    expect(screen.queryByTestId("school-awaiting-preparation")).not.toBeInTheDocument();
    expect(screen.getByTestId("school-unrecorded-link")).toHaveAttribute(
      "href", "/attendance/analytics?tab=daily&status=UNDETERMINED&date=2026-08-19",
    );
  });

  it("تعرض الغائب الكامل من التحاضير المعتمدة من دون بطاقة غياب جزئي للمدير", async () => {
    mockDashboard();
    renderApp("/dashboard");

    const card = await screen.findByTestId("school-today-status-card");
    expect(screen.getByTestId("school-daily-absent")).toHaveTextContent("23");
    expect(screen.queryByTestId("school-partial-absence")).not.toBeInTheDocument();
    expect(card).toHaveTextContent("حضور واحد في أي حصة يجعل الطالب حاضرًا");
  });

  it("لا تبقي الاعتماد المتأخر كمهمة مفتوحة بعد اكتمال كل الفصول", async () => {
    const completedLate = {
      ...OVERVIEW.today_operations,
      operational_state: "ON_TRACK",
      headline: "اكتمل تحضير جميع فصول الحصة الثالثة (اعتمد 1 فصل متأخرًا).",
      submission_completion_pct: 100,
      summary: {
        total: 12,
        submitted: 12,
        in_progress: 0,
        not_started: 0,
        overdue_total: 1,
        overdue_submitted: 1,
        overdue_in_progress: 0,
        overdue_not_started: 0,
      },
    };
    mockDashboard({
      "/dashboard/today/": { body: completedLate },
      "/dashboard/overview/": { body: { ...OVERVIEW, today_operations: completedLate } },
      "/dashboard/attention/": {
        body: {
          total: 0,
          counts: { attendance_overdue: 0, warning_due: 0, excuse_pending: 0, referral_unassigned: 0, counseling: 0 },
          items: [],
          item_cap_per_kind: 10,
        },
      },
    });
    renderApp("/dashboard");

    expect(await screen.findByTestId("today-card")).toHaveAttribute("data-state", "ON_TRACK");
    expect(screen.getByTestId("overdue-total")).toHaveTextContent("0");
    expect(screen.getByText(/اعتمد متأخرًا: 1 فصل/)).toBeInTheDocument();
    expect(screen.getByText("التشغيل مكتمل")).toBeInTheDocument();
  });

  it("تعطي الوكيل محطة تشغيل مختلفة مع نفس التحليلات والتقارير", async () => {
    mockDashboard();
    const managerView = renderApp("/dashboard");
    expect(await within(managerView.container).findByTestId("school-today-status-card")).toBeInTheDocument();
    expect(screen.queryByTestId("role-workspace")).not.toBeInTheDocument();
    const managerQuickActions = screen.getByRole("navigation", { name: "إجراءات سريعة" });
    expect(within(managerQuickActions).getAllByRole("link")).toHaveLength(4);
    expect(within(managerQuickActions).getByRole("link", { name: "متابعة التحضير" })).toBeInTheDocument();
    expect(within(managerQuickActions).getByRole("link", { name: "مهام المدرسة" })).toHaveAttribute("href", "/school/tasks");
    expect(within(managerQuickActions).getByRole("link", { name: "فريق المدرسة" })).toBeInTheDocument();
    expect(within(managerQuickActions).getByRole("link", { name: "متابعة الإحالات" })).toHaveAttribute("href", "/referrals");
    expect(screen.getByTestId("manager-analytics")).not.toHaveAttribute("open");
    expect(screen.getByTestId("additional-navigation")).not.toHaveAttribute("open");
    managerView.unmount();

    queryClient.clear();
    const { calls } = mockDashboard({ "/auth/me/": { body: roleMe(["VICE_PRINCIPAL"]) } });
    renderApp("/dashboard");
    await screen.findByTestId("school-today-status-card");
    const vicePrincipalWorkspace = await screen.findByTestId("role-workspace");
    expect(vicePrincipalWorkspace).toHaveAttribute("data-role", "VICE_PRINCIPAL");
    expect(vicePrincipalWorkspace).toHaveTextContent("محطة عمل الوكيل");
    expect(within(vicePrincipalWorkspace).getByRole("link", { name: /معالجة التحضير المتأخر/ })).toHaveAttribute("href", "/attendance/monitoring?status=OVERDUE_OPEN");
    expect(within(vicePrincipalWorkspace).getByRole("link", { name: "مراجعة الأعذار" })).toHaveAttribute("href", "/excuses");
    expect(within(vicePrincipalWorkspace).getByRole("link", { name: "طلبات أولياء الأمور" })).toHaveAttribute("href", "/parent-management?tab=requests");
    expect(within(vicePrincipalWorkspace).getByRole("link", { name: "استئذان طالب" })).toHaveAttribute("href", "/student-leaves");

    const additionalNavigation = screen.getByTestId("additional-navigation");
    expect(additionalNavigation).not.toHaveAttribute("open");
    await userEvent.click(within(additionalNavigation).getByText("أدوات إضافية"));
    expect(within(additionalNavigation).getByRole("link", { name: "الموظفون" })).toHaveAttribute("href", "/staff");

    expect(screen.queryByRole("navigation", { name: "إجراءات سريعة" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("role-workspace-metric")).not.toBeInTheDocument();
    expect(screen.queryByTestId("daily-attendance-card")).not.toBeInTheDocument();
    expect(screen.queryByTestId("live-school-attendance")).not.toBeInTheDocument();
    expect(screen.getByTestId("manager-analytics")).not.toHaveAttribute("open");
    expect(screen.queryByTestId("dashboard-preset")).not.toBeInTheDocument();
    expect(calls.some((call) => call.url.includes("/dashboard/overview/"))).toBe(false);
    await userEvent.click(within(screen.getByTestId("manager-analytics")).getByText("التحليلات والتقارير"));
    expect(await screen.findByTestId("dashboard-preset")).toBeInTheDocument();
    expect(screen.getByText("اتجاه الغياب")).toBeInTheDocument();
    expect(screen.getByText("الفصول الأكثر احتياجًا للمتابعة")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "ما يحتاج تدخلك" })).toBeInTheDocument();
    expect(screen.queryByTestId("attention-count-excuse_pending")).not.toBeInTheDocument();
    expect(calls.some((call) => call.url.includes("/dashboard/overview/"))).toBe(true);
    expect(calls.some((call) => call.url.includes("/dashboard/attendance-trend/"))).toBe(true);
    expect(calls.some((call) => call.url.includes("/dashboard/sections/"))).toBe(true);
    expect(calls.some((call) => call.url.includes("/staff/"))).toBe(false);
  });

  it("shows an actionable retry when the deputy attendance feed fails", async () => {
    mockDashboard({
      "/auth/me/": { body: roleMe(["VICE_PRINCIPAL"]) },
      "/dashboard/today/": { status: 500, body: { code: "OPERATION_ERROR", message: "تعذر تحميل الحضور", details: {} } },
    });
    renderApp("/dashboard");
    const workspace = await screen.findByTestId("role-workspace");
    expect(await within(workspace).findByRole("button", { name: "إعادة محاولة تحديث الحضور" })).toBeEnabled();
    expect(within(workspace).queryByRole("progressbar")).not.toBeInTheDocument();
    expect(await screen.findByTestId("attention-items")).toBeInTheDocument();
  });

  it("تبدأ رحلة الإعداد بالعام الدراسي وتعطّل الخطوات التابعة مع سبب واضح", async () => {
    const { calls } = mockDashboard({
      "/dashboard/setup-readiness/": {
        body: incompleteSetup({ actionable: ["academic_year", "teachers"] }),
      },
    });
    renderApp("/dashboard");

    const progress = await screen.findByTestId("school-setup-progress");
    expect(progress).toHaveTextContent("إعداد المدرسة غير مكتمل");
    expect(within(progress).getByTestId("setup-progress-count")).toHaveTextContent("أُنجز 0 من 6");
    expect(within(progress).getByRole("progressbar", { name: "تقدم إعداد المدرسة" })).toHaveAttribute("aria-valuenow", "0");

    const steps = within(progress).getAllByRole("listitem");
    expect(steps.map((step) => step.getAttribute("data-testid"))).toEqual([
      "setup-step-academic_year",
      "setup-step-semester",
      "setup-step-structure",
      "setup-step-schedule",
      "setup-step-students",
      "setup-step-teachers",
    ]);
    expect(within(progress).getByRole("link", { name: /إنشاء العام أو تفعيله/ })).toHaveAttribute(
      "href",
      "/settings?section=calendar",
    );
    const students = within(progress).getByTestId("setup-step-students");
    expect(within(students).queryByRole("link")).toBeNull();
    expect(within(students).getByTestId("setup-step-students-reason")).toHaveTextContent(
      "أكمل العام الدراسي أولًا",
    );
    expect(within(students).getByText("أكمل المتطلب السابق")).toHaveAttribute("aria-disabled", "true");
    expect(within(progress).getByRole("link", { name: /إضافة المعلمين/ })).toHaveAttribute(
      "href",
      "/staff/import",
    );

    expect(screen.queryByTestId("school-today-status-card")).not.toBeInTheDocument();
    expect(screen.queryByTestId("today-card")).not.toBeInTheDocument();
    expect(screen.queryByTestId("attention-section")).not.toBeInTheDocument();
    expect(screen.queryByText("الوضع مستقر")).not.toBeInTheDocument();
    expect(screen.queryByText(/الحصة التالية/)).not.toBeInTheDocument();
    expect(screen.getByTestId("dashboard-setup-status")).toHaveTextContent("الإعداد غير مكتمل");
    expect(calls.some((call) => call.url.includes("/dashboard/today/"))).toBe(false);
    expect(calls.some((call) => call.url.includes("/dashboard/attention/"))).toBe(false);
  });

  it("تُبقي استيراد الطلاب متاحًا بعد تفعيل العام حتى لو لم تكتمل البنية", async () => {
    mockDashboard({
      "/dashboard/setup-readiness/": {
        body: incompleteSetup({
          complete: ["academic_year"],
          actionable: ["semester", "structure", "schedule", "students", "teachers"],
        }),
      },
    });
    renderApp("/dashboard");

    const progress = await screen.findByTestId("school-setup-progress");
    expect(within(progress).getByTestId("setup-progress-count")).toHaveTextContent("أُنجز 1 من 6");
    expect(within(progress).getByTestId("setup-step-academic_year")).toHaveAttribute("data-complete", "true");
    expect(within(progress).getByRole("link", { name: "إضافة الطلاب" })).toHaveAttribute(
      "href",
      "/students/import",
    );
    expect(within(progress).getByRole("link", { name: "إعداد جدول الحصص" })).toHaveAttribute(
      "href",
      "/settings?section=bell-schedules",
    );
    expect(screen.queryByTestId("today-card")).not.toBeInTheDocument();
  });

  it("تخفي رحلة الإعداد وتعرض التشغيل بعد اكتمال الجاهزية", async () => {
    mockDashboard();
    renderApp("/dashboard");

    await screen.findByTestId("school-today-status-card");
    expect(screen.queryByTestId("school-setup-progress")).not.toBeInTheDocument();
    expect(screen.getByTestId("today-card")).toBeInTheDocument();
  });

  it("يبدأ المدير بالحضور والأولويات ويحمّل تحضير الحصص عند فتح التفاصيل", async () => {
    const { calls } = mockDashboard({
      "/attendance/preparation/today/": { body: { date: "2026-09-12", is_school_day: false, periods: [] } },
    });
    renderApp("/dashboard");

    const layout = await screen.findByTestId("manager-operational-layout");
    await within(layout).findByTestId("school-today-status-card");
    expect(within(layout).getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual([
      "ملخص الحضور اليوم",
      "ما يحتاج تدخلك",
      "التشغيل المباشر",
    ]);
    expect(await screen.findByRole("link", { name: /للمتابعة/ })).toHaveAttribute("href", "#manager-dashboard-priorities");
    expect(await within(layout).findByText(/بلغ عتبة الإنذار الأول/)).toBeVisible();
    expect(calls.some(({ url }) => url.includes("/attendance/preparation/today/"))).toBe(false);
    expect(screen.getByTestId("manager-analytics")).not.toHaveAttribute("open");

    await userEvent.click(screen.getByText("تحضير الحصص اليوم"));
    expect(await screen.findByText("لا توجد حصص تحضير مجدولة لهذا اليوم.")).toBeVisible();
    await userEvent.click(screen.getByText("تحضير الحصص اليوم"));
    await waitFor(() => expect(screen.queryByTestId("preparation-today-card")).not.toBeInTheDocument());
  });

  it("تعرض للمدير والوكيل الحضور والغياب الكامل والجزئي بالدلالة نفسها", async () => {
    const scenario = {
      ...OVERVIEW.today_operations,
      summary: { total: 10, submitted: 10, in_progress: 0, not_started: 0, overdue_total: 0 },
      submission_completion_pct: 100,
      daily_attendance: {
        total_students: 800,
        present_students: 500,
        absent_students: 300,
        partial_absence_students: 80,
        unrecorded_students: 0,
      },
      live_attendance: {
        ...OVERVIEW.today_operations.live_attendance,
        total_students: 800,
        covered_students: 800,
        pending_students: 0,
        present_students: 420,
        absent_students: 330,
        leave_students: 50,
        daily_absent_students: 300,
        daily_covered_students: 800,
        daily_pending_sections: 0,
        covered_sections: 10,
        pending_sections: 0,
      },
    };
    for (const role of ["SCHOOL_MANAGER", "VICE_PRINCIPAL"] as const) {
      mockDashboard({
        "/auth/me/": { body: roleMe([role]) },
        "/dashboard/today/": { body: scenario },
        "/dashboard/overview/": { body: { ...OVERVIEW, today_operations: scenario } },
      });
      const view = renderApp("/dashboard");

      const card = await screen.findByTestId("school-today-status-card");
      expect(within(card).getByTestId("school-daily-present")).toHaveTextContent("500");
      expect(within(card).getByTestId("school-daily-absent")).toHaveTextContent("300");
      if (role === "VICE_PRINCIPAL") {
        expect(within(card).getByTestId("school-partial-absence")).toHaveTextContent("80");
      } else {
        expect(within(card).queryByTestId("school-partial-absence")).not.toBeInTheDocument();
      }
      expect(within(card).getByTestId("school-current-leave")).toHaveTextContent("50");
      expect(within(card).getByTestId("school-current-period-line")).toHaveTextContent("420 حاضرًا");
      expect(within(card).getByTestId("school-current-period-line")).toHaveTextContent("330 غائبًا عن الحصة");
      expect(within(card).getByTestId("school-current-period-line")).toHaveTextContent("50 مستأذنًا");
      expect(within(card).getByTestId("school-population-line")).toHaveTextContent("ضمن نطاق تحضير اليوم: 800");
      view.unmount();
      queryClient.clear();
    }
  });

  it("ترسم الاتجاه بنقطة لكل يوم مع جدول مكافئ", async () => {
    mockDashboard();
    renderApp("/dashboard");
    await openAnalytics();

    const chart = await screen.findByTestId("trend-chart");
    expect(chart).toHaveAttribute("data-points", "3");
    expect(chart).toHaveAttribute("data-granularity", "DAY");
    const table = screen.getByTestId("trend-table");
    expect(within(table).getByText("2026-08-18")).toBeInTheDocument();
  });

  it("يؤجل التحليلات المغلقة ويحدّث الرسم والجدول عند طلب التحديث", async () => {
    const { calls } = mockDashboard();
    renderApp("/dashboard");
    await screen.findByTestId("school-today-status-card");
    const requests = (endpoint: string) => calls.filter(({ url }) => url.includes(endpoint)).length;
    expect(requests("/dashboard/attendance-trend/")).toBe(0);
    expect(requests("/dashboard/sections/")).toBe(0);
    await openAnalytics();
    await screen.findByTestId("trend-chart");
    await screen.findByTestId("sections-table");
    const trendCount = requests("/dashboard/attendance-trend/");
    const sectionsCount = requests("/dashboard/sections/");
    const refresh = screen.getByRole("button", { name: "تحديث الآن" });
    await waitFor(() => expect(refresh).toBeEnabled());
    await userEvent.click(refresh);
    await waitFor(() => {
      expect(requests("/dashboard/attendance-trend/")).toBeGreaterThan(trendCount);
      expect(requests("/dashboard/sections/")).toBeGreaterThan(sectionsCount);
    });
  });

  it("تخفي سلسلة عند إطفائها من المفتاح", async () => {
    mockDashboard();
    renderApp("/dashboard");
    await openAnalytics();
    await screen.findByTestId("trend-chart");

    expect(screen.getByTestId("trend-series-morning_late")).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("trend-toggle-morning_late"));
    expect(screen.queryByTestId("trend-series-morning_late")).toBeNull();
  });

  it("تنبّه إلى التجميع الأسبوعي في الفترات الطويلة", async () => {
    mockDashboard({
      "/dashboard/attendance-trend/": { body: { ...TREND, granularity: "WEEK" } },
    });
    renderApp("/dashboard");
    await openAnalytics();
    expect(await screen.findByTestId("trend-aggregated")).toHaveTextContent("أسبوعيًا");
  });

  it("تمرر فلاتر الفترة والفصل إلى الخادم ولا تحسبها محليًا", async () => {
    const { calls } = mockDashboard();
    renderApp("/dashboard");
    await openAnalytics();
    await within(screen.getByTestId("dashboard-section")).findByRole("option", { name: /الأول الثانوي/ });

    await userEvent.selectOptions(screen.getByTestId("dashboard-preset"), "THIS_MONTH");
    await userEvent.selectOptions(screen.getByTestId("dashboard-section"), "3");

    const overviewCalls = calls.filter((c) => c.url.includes("/dashboard/overview/"));
    const last = overviewCalls[overviewCalls.length - 1]?.url ?? "";
    expect(last).toContain("preset=THIS_MONTH");
    expect(last).toContain("section=3");
  });

  it("اختيار صف يصفّر الفصل حتى لا يُرسل فصل من صف آخر", async () => {
    mockDashboard();
    renderApp("/dashboard");
    await openAnalytics();
    await within(screen.getByTestId("dashboard-section")).findByRole("option", { name: /الأول الثانوي/ });

    await userEvent.selectOptions(screen.getByTestId("dashboard-section"), "3");
    expect(screen.getByTestId("dashboard-section")).toHaveValue("3");

    await userEvent.selectOptions(screen.getByTestId("dashboard-grade"), "2");
    expect(screen.getByTestId("dashboard-section")).toHaveValue("");
    // وقائمة الفصول تنحصر في الصف المختار
    expect(within(screen.getByTestId("dashboard-section")).queryByText(/الأول الثانوي/)).toBeNull();
  });

  it("تعرض جدول الفصول بترتيب وصفي مع تنويه عدم عدالة المقارنة المباشرة", async () => {
    mockDashboard();
    renderApp("/dashboard");
    await openAnalytics();

    const table = await screen.findByTestId("sections-table");
    expect(within(table).getByTestId("section-row-3")).toHaveTextContent("13");
    expect(screen.getByText(/لا يقيس أداء معلم/)).toBeInTheDocument();
  });

  it("تُظهر خطأ الخادم بدل أرقام فارغة", async () => {
    mockDashboard({
      "/dashboard/overview/": {
        status: 400,
        body: {
          code: "DASHBOARD_INVALID_DATE_RANGE",
          message: "تاريخ البداية بعد تاريخ النهاية.",
          details: {},
        },
      },
    });
    renderApp("/dashboard");
    await openAnalytics();
    expect(await screen.findByText("تاريخ البداية بعد تاريخ النهاية.")).toBeInTheDocument();
    expect(screen.queryByTestId("dashboard-kpis")).toBeNull();
  });

  it("تحجب التشغيل احترازيًا عندما يتعذر التحقق من الجاهزية", async () => {
    const { calls } = mockDashboard({
      "/dashboard/setup-readiness/": {
        status: 503,
        body: { code: "SERVICE_UNAVAILABLE", message: "تعذر فحص الجاهزية.", details: {} },
      },
    });

    renderApp("/dashboard");
    const error = await screen.findByTestId("setup-readiness-error");
    expect(error).toHaveTextContent("تعذر فحص الجاهزية");
    expect(within(error).getByRole("button", { name: /إعادة فحص الجاهزية/ })).toBeInTheDocument();
    expect(screen.getByTestId("dashboard-setup-failed-status")).toHaveTextContent("غير مؤكدة");
    expect(screen.queryByRole("navigation", { name: "إجراءات سريعة" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("academic-setup-required")).not.toBeInTheDocument();
    expect(screen.queryByTestId("school-today-status-card")).not.toBeInTheDocument();
    expect(screen.queryByTestId("attention-section")).not.toBeInTheDocument();
    expect(calls.some((call) => call.url.includes("/dashboard/today/"))).toBe(false);

    const checksBeforeRetry = calls.filter((call) => call.url.includes("/dashboard/setup-readiness/")).length;
    await userEvent.click(within(error).getByRole("button", { name: /إعادة فحص الجاهزية/ }));
    await waitFor(() => {
      expect(calls.filter((call) => call.url.includes("/dashboard/setup-readiness/")).length).toBeGreaterThan(checksBeforeRetry);
    });
  });

  it("تجمع غياب العام الدراسي للوكيل في رسالة واحدة دون عرض أرقام ناقصة", async () => {
    const noActiveYear = {
      status: 409,
      body: {
        code: "ACTIVE_ACADEMIC_YEAR_REQUIRED",
        message: "لم يتم العثور على عام دراسي نشط لهذه المدرسة.",
        details: {},
      },
    };
    mockDashboard({
      "/auth/me/": { body: roleMe(["VICE_PRINCIPAL"]) },
      "/dashboard/overview/": noActiveYear,
      "/dashboard/today/": noActiveYear,
      "/dashboard/attendance-trend/": noActiveYear,
      "/dashboard/sections/": noActiveYear,
      "/dashboard/attention/": noActiveYear,
    });

    renderApp("/dashboard");
    const setup = await screen.findByTestId("academic-setup-required");
    expect(setup).toHaveTextContent("يلزم تفعيل عام دراسي");
    expect(setup).toHaveTextContent("يحتاج التفعيل إلى مدير المدرسة");
    expect(within(setup).queryByRole("link", { name: "إعداد العام الدراسي" })).toBeNull();
    expect(screen.queryByText("اتجاه الغياب")).toBeNull();
    expect(screen.queryByTestId("attention-section")).toBeNull();
  });

  it("لا حصة جارية: حالة مفهومة لا خطأ", async () => {
    const noActivePeriod = {
      ...OVERVIEW.today_operations,
      period: null,
      summary: null,
      submission_completion_pct: null,
      has_active_period: false,
      operational_state: "IDLE",
      headline: "لا توجد حصة جارية الآن",
    };
    mockDashboard({
      "/dashboard/today/": { body: noActivePeriod },
      "/dashboard/overview/": {
        body: {
          ...OVERVIEW,
          today_operations: noActivePeriod,
        },
      },
    });
    renderApp("/dashboard");
    expect(await screen.findByTestId("no-active-period")).toHaveTextContent("لا توجد حصة جارية");
  });

  it("رابط اللوحة يظهر للمدير ويختفي عن المعلم والمرشد", async () => {
    mockDashboard();
    renderApp("/");
    expect(await screen.findByRole("link", { name: "لوحة الإدارة" })).toBeInTheDocument();

    for (const role of ["TEACHER", "COUNSELOR"]) {
      queryClient.clear();
      mockDashboard({ "/auth/me/": { body: roleMe([role]) } });
      const view = renderApp("/");
      await within(view.container).findByTestId("active-school-name");
      expect(within(view.container).queryByRole("link", { name: "لوحة الإدارة" })).toBeNull();
      view.unmount();
    }
  });
});
