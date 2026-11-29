import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { queryClient } from "@/app/queryClient";
import { buildMe, membership, mockApi } from "@/test/mockApi";
import { renderApp } from "@/test/renderApp";
import type { SchoolRole } from "@/types/auth";

const me = buildMe({
  name: "سعد الوكيل",
  active_school: {
    id: 10,
    name: "ثانوية الأندلس",
    slug: "andalus",
    school_type: "BOYS",
  },
  roles: ["VICE_PRINCIPAL"],
  memberships: [membership(1, 10, "ثانوية الأندلس", ["VICE_PRINCIPAL"])],
});

const range = {
  range: { from_date: "2026-08-01", to_date: "2026-08-30", days: 30, preset: "LAST_30_DAYS" },
  scope: { grade_id: null, section_id: null },
};

describe("school reports", () => {
  beforeEach(() => queryClient.clear());

  it.each<SchoolRole[]>([["COUNSELOR"], ["COUNSELOR", "TEACHER"]])("يعرض إحالات المرشد مع أدوات التقرير للأدوار %j", async (...roles) => {
    const { calls } = mockApi({
      "/auth/me/": { body: buildMe({
        ...me, roles, name: "أحمد المرشد",
        memberships: [membership(2, 10, "ثانوية الأندلس", roles)],
      }) },
      "/sections/": { body: [{ id: 20, name: "أ", department: "المسار العام", grade: { id: 2, name: "الأول" } }] },
      "/referrals/options/": { body: { categories: [] } },
      "/reports/referrals/": { body: {
        context: { ...range, scope: { ...range.scope, counselor_membership_id: 2 } },
        summary: { total: 1, new: 0, under_vice_review: 0, referred: 1, acknowledged: 0, closed: 0, unassigned: 0, high_priority: 1 },
        results: [{
          id: 9, student: { id: 7, full_name: "طالب إحالاتي" },
          category_label: "المواظبة", reason_label: "غياب متكرر",
          created_by_name: "معلم الطالب", assigned_counselor_name: "أحمد المرشد",
          status: "REFERRED", status_label: "محوّلة للمرشد",
          priority: "HIGH", priority_label: "عاجلة", created_at: "2026-08-25T08:00:00Z",
        }], count: 1, page: 1, page_size: 25,
      } },
    });
    renderApp("/reports");

    expect(await screen.findByRole("heading", { name: "تقرير إحالاتي" }, { timeout: 15_000 })).toBeInTheDocument();
    expect(await screen.findByText("طالب إحالاتي")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "التقارير" })).toHaveAttribute("href", "/reports");
    expect(screen.getByRole("tab", { name: "إحالاتي" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("tab", { name: "الغياب" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "التأخر" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("المرشد")).not.toBeInTheDocument();
    expect(screen.getByText("الإحالات الخاصة بالمرشد")).toBeInTheDocument();
    expect(await screen.findByRole("option", { name: "الأول / أ / المسار العام" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "تصدير Excel" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "تصدير المعروض CSV" })).toBeEnabled();

    const print = vi.spyOn(window, "print").mockImplementation(() => undefined);
    await userEvent.click(screen.getByRole("button", { name: "طباعة واضحة" }));
    expect(print).toHaveBeenCalledOnce();
    print.mockRestore();
    await userEvent.selectOptions(screen.getByLabelText("الأولوية"), "HIGH");
    await waitFor(() => expect(calls.some((call) => call.url.includes("/reports/referrals/") && call.url.includes("priority=HIGH"))).toBe(true));
    expect(calls.some((call) => /\/reports\/(absence|lateness)\/|\/attendance\/sections\/|\/referrals\/counselors\//.test(call.url))).toBe(false);

    await userEvent.click(screen.getByRole("button", { name: "فتح قائمة التنقل" }));
    expect(screen.getAllByRole("link", { name: "التقارير" })).toHaveLength(2);
  });

  it("يعرض للوكيل تقارير الغياب والتأخر والإحالات دون المخالفات", async () => {
    mockApi({
      "/auth/me/": { body: me },
      "/attendance/sections/": {
        body: [{ id: 20, name: "أ", grade_id: 2, grade_name: "الأول", department: "المسار العام", students_count: 30 }],
      },
      "/reports/absence/": {
        body: {
          context: range,
          summary: {
            students: 1,
            student_days: 2,
            full_absence_days: 2,
            partial_absence_days: 0,
            excused_absent_periods: 1,
            unexcused_absent_periods: 13,
            incomplete_days: 0,
          },
          results: [{
            student_id: 7,
            full_name: "محمد أحمد",
            guardian_mobile: "0550000001",
            grade_name: "الأول",
            section_name: "أ",
            full_absence_days: 2,
            partial_absence_days: 0,
            absent_periods: 14,
            excused_absent_periods: 1,
            unexcused_absent_periods: 13,
            incomplete_days: 0,
          }],
          count: 1,
          page: 1,
          page_size: 25,
        },
      },
      "/reports/lateness/": {
        body: {
          context: range,
          summary: { students: 1, morning_occurrences: 3, morning_minutes: 22 },
          results: [], count: 0, page: 1, page_size: 25,
        },
      },
    });
    renderApp("/reports");

    expect(await screen.findByRole("heading", { name: "مركز التقارير" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "التقارير" })).toBeInTheDocument();
    expect(await screen.findByText("محمد أحمد")).toBeInTheDocument();
    expect(screen.getByText("0550000001")).toBeInTheDocument();
    expect(screen.getByText("تقرير مدرسي رسمي")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /تصدير Excel/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /تصدير المعروض CSV/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /طباعة واضحة/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /مسح النتائج المعروضة/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "الأول / أ / المسار العام" })).toBeInTheDocument();
    expect(screen.queryByText("أيام غياب كامل")).not.toBeInTheDocument();
    expect(screen.queryByText("أيام غياب جزئي")).not.toBeInTheDocument();
    expect(screen.queryByText("حصص دون عذر")).not.toBeInTheDocument();
    expect(screen.queryByText("المخالفات")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /مسح النتائج المعروضة/ }));
    expect(screen.getByText("تم مسح النتائج المعروضة")).toBeInTheDocument();
    expect(screen.getByText(/لا يحذف سجلات الطلاب/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /إظهار النتائج مرة أخرى/ }));
    expect(await screen.findByText("محمد أحمد")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: "التأخر" }));
    expect(await screen.findByRole("heading", { name: "تقرير التأخر الصباحي" })).toBeInTheDocument();
    expect(screen.queryByText("مرات التأخر الصباحي")).not.toBeInTheDocument();
    expect(screen.queryByText("دقائق التأخر الصباحي")).not.toBeInTheDocument();
  });

  it("يعيد جلب النتائج مباشرة بالقيم الظاهرة في فلاتر النطاق", async () => {
    const { calls } = mockApi({
      "/auth/me/": { body: me },
      "/attendance/sections/": {
        body: [{ id: 20, name: "أ", grade_id: 2, grade_name: "الأول", students_count: 30 }],
      },
      "/reports/absence/": {
        body: {
          context: range,
          summary: {
            students: 0,
            student_days: 0,
            full_absence_days: 0,
            partial_absence_days: 0,
            excused_absent_periods: 0,
            unexcused_absent_periods: 0,
            incomplete_days: 0,
          },
          results: [],
          count: 0,
          page: 1,
          page_size: 25,
        },
      },
    });
    renderApp("/reports");
    const user = userEvent.setup();

    await screen.findByRole("heading", { name: "مركز التقارير" });
    await screen.findByRole("option", { name: "الأول" });
    expect(screen.getByRole("option", { name: "الأول / أ" })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("الصف"), "2");

    await waitFor(() => {
      expect(
        calls.some(
          (call) => call.url.includes("/reports/absence/") && call.url.includes("grade=2"),
        ),
      ).toBe(true);
    });
  });

  it("يفتح تفاصيل التأخر على نفس فترة التقرير الفعلية", async () => {
    const { calls } = mockApi({
      "/auth/me/": { body: me },
      "/attendance/sections/": { body: [] },
      "/reports/lateness/": {
        body: {
          context: range,
          summary: { students: 1, morning_occurrences: 1, morning_minutes: 447 },
          results: [{
            student_id: 7,
            full_name: "محمد أحمد",
            grade_name: "الأول",
            section_name: "أ",
            morning_occurrences: 1,
            morning_minutes: 447,
          }],
          count: 1,
          page: 1,
          page_size: 25,
        },
      },
    });
    renderApp("/reports");
    await userEvent.click(await screen.findByRole("tab", { name: "التأخر" }));

    expect(await screen.findByText("447")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "التفاصيل" })).toHaveAttribute(
      "href",
      "/students/7/attendance?from_date=2026-08-01&to_date=2026-08-30&tab=morning",
    );

    const reportRequests = () => calls.filter((call) => call.url.includes("/reports/lateness/")).length;
    const beforeRefresh = reportRequests();
    await userEvent.click(screen.getByRole("button", { name: "تحديث النتائج" }));
    await waitFor(() => expect(reportRequests()).toBeGreaterThan(beforeRefresh));
  });
});
