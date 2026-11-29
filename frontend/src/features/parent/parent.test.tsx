import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "@/app/queryClient";
import { buildMe, membership, mockApi as baseMockApi, UNAUTHENTICATED } from "@/test/mockApi";
import { renderApp } from "@/test/renderApp";
import {
  parentKey,
  type ChildDetail,
  type ParentDay,
  type ParentPeriod,
} from "@/features/parent/api";
import { displayDate, todayDate } from "@/features/parent/shared";

vi.mock("qrcode", () => ({
  default: { toCanvas: vi.fn().mockResolvedValue(undefined) },
}));
const DATE = todayDate();
// Existing child workflows exercise accounts whose recovery email is already verified.
// Pending enrollment and its access denial have separate focused tests.
function mockApi(routes: Parameters<typeof baseMockApi>[0]) {
  return baseMockApi({
    "/parent/recovery-email/": { body: { verified: true, verification_required: false, email_masked: "p***@example.invalid", pending_email_masked: "", delivery_status: null, enabled: true } },
    ...routes,
  });
}
const PARENT = buildMe({
  id: 201,
  name: "محمد ولي الأمر",
  has_parent_portal: true,
});
const STAFF_PARENT = buildMe({
  ...PARENT,
  active_school: { id: 10, name: "مدرسة النور", slug: "noor" },
  roles: ["TEACHER"],
  memberships: [membership(1, 10, "مدرسة النور", ["TEACHER"])],
});
const DAY = {
  date: DATE,
  absence_status: "FULL" as const,
  completeness_status: "INCOMPLETE",
  expected_periods: 5,
  submitted_periods: 1,
  present_periods: 0,
  absent_periods: 1,
  excused_absent_periods: 0,
  unexcused_absent_periods: 1,
  updated_at: `${DATE}T05:00:00Z`,
};
const CHILD = {
  relation_id: 11,
  school: { id: 10, name: "مدرسة النور" },
  student: {
    id: 5,
    full_name: "أحمد محمد",
    grade_name: "الأول الثانوي",
    section_name: "2",
    department: "علمي",
  },
  status: "ACTIVE" as const,
  today: DAY,
};
const DETAIL: ChildDetail = {
  child: CHILD,
  today: DAY,
  morning: {
    status: "NOT_RECORDED",
    arrival_time: null,
    counted_late_minutes: 0,
    updated_at: null,
  },
  periods: [
    {
      sequence: 1,
      period_sequence: 1,
      name: "الحصة الأولى",
      attendance_date: DATE,
      session_id: 55,
      start_time: "07:00",
      end_time: "07:45",
      status: "ABSENT",
      status_label: "غائب",
      updated_at: `${DATE}T05:00:00Z`,
    },
    {
      sequence: 2,
      period_sequence: 2,
      name: "الحصة الثانية",
      attendance_date: DATE,
      session_id: 56,
      start_time: "07:45",
      end_time: "08:30",
      status: "IN_PROGRESS",
      status_label: "بانتظار اعتماد التحضير",
      updated_at: null,
    },
    {
      sequence: 3,
      period_sequence: 3,
      name: "الحصة الثالثة",
      attendance_date: DATE,
      session_id: null,
      start_time: "09:00",
      end_time: "09:45",
      status: "NOT_STARTED",
      status_label: "لم تبدأ",
      updated_at: null,
    },
  ],
};
const EXCUSE = {
  id: 71,
  type: "EXCUSE",
  relation_id: 11,
  student_id: 5,
  status: "PENDING",
  reason_type: "MEDICAL_REPORT",
  notes: "تقرير طبي معتمد",
  targets: [{ attendance_date: DATE, period_sequence: null }],
  decision_note: "",
  administrative_excuse_id: null,
  created_at: `${DATE}T05:00:00Z`,
  updated_at: `${DATE}T05:00:00Z`,
  attachments: [],
};
const metadataPath =
  "/parent/registration/11111111-1111-4111-8111-111111111111/";
function detailApi(extra: Parameters<typeof mockApi>[0] = {}) {
  return mockApi({
    "/auth/me/": { body: PARENT },
    "/parent/children/11/": { body: DETAIL },
    ...extra,
  });
}
describe("parent portal isolation and family workflows", () => {
  beforeEach(() => {
    queryClient.clear();
    document.cookie = "csrftoken=test-token";
    window.history.replaceState({}, "", "/");
  });

  it("routes a global parent without employee membership to the parent portal", async () => {
    mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/children/": { body: { results: [CHILD] } },
    });
    renderApp("/");
    expect(await screen.findByTestId("parent-shell")).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { name: "أحمد محمد" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("اختر المدرسة")).not.toBeInTheDocument();
  });
  it("shows children at independent schools in one account", async () => {
    mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/children/": {
        body: {
          results: [
            CHILD,
            {
              ...CHILD,
              relation_id: 22,
              school: { id: 20, name: "مدرسة الأفق" },
              student: { ...CHILD.student, id: 6, full_name: "خالد محمد" },
            },
          ],
        },
      },
    });
    renderApp("/parent");
    expect(await screen.findByRole("article", { name: "خالد محمد" })).toHaveTextContent("مدرسة الأفق");
    expect(screen.getByRole("article", { name: "أحمد محمد" })).toHaveTextContent("مدرسة النور");
    expect(
      screen.getAllByRole("link", { name: "متابعة المواظبة" }),
    ).toHaveLength(2);
  });

  it("tracks each school's link request and opens another school's form with the current mobile", async () => {
    const parent = { ...PARENT, mobile: "+966551900003" };
    mockApi({
      "/auth/me/": { body: parent },
      "/parent/registrations/": { body: { results: [
        { id: 10, school_id: 10, school_name: "مدرسة النور", status: "ACTIVATED", created_at: DATE, decision_reason: "" },
        { id: 20, school_id: 20, school_name: "مدرسة الأفق", status: "PENDING", created_at: DATE, decision_reason: "" },
      ] } },
      [metadataPath]: { body: { school_name: "مدرسة الأفق", enabled: true } },
    });
    renderApp("/parent/account?section=add");
    const user = userEvent.setup();
    const firstSchool = await screen.findByText("مدرسة النور", { selector: "strong" });
    expect(within(firstSchool.closest("li")!).getByText("تم الربط")).toBeInTheDocument();
    expect(within(screen.getByText("مدرسة الأفق", { selector: "strong" }).closest("li")!).getByText("قيد المراجعة")).toBeInTheDocument();
    await user.type(screen.getByLabelText("رابط التسجيل أو دعوة التفعيل"), metadataPath.replace("registration/", "register/"));
    await user.click(screen.getByRole("button", { name: "فتح الرابط" }));
    const mobile = await screen.findByDisplayValue(parent.mobile);
    expect(mobile).toHaveAttribute("readonly");
  });

  it("opens a private activation invitation from add child", async () => {
    const token = "T".repeat(43);
    const { calls } = mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/registrations/": { body: { results: [] } },
      "/parent/activation/check/": { body: { status: "VALID", school_name: "مدرسة الأفق", account_exists: true, requires_login: false } },
    });
    renderApp("/parent/account?section=add");
    const user = userEvent.setup();
    const link = await screen.findByLabelText("رابط التسجيل أو دعوة التفعيل");
    await user.click(link);
    await user.paste(`/parent/activate#token=${token}`);
    await user.click(screen.getByRole("button", { name: "فتح الرابط" }));
    expect(await screen.findByText("مدرسة الأفق")).toBeInTheDocument();
    const check = calls.find(({ url }) => url.includes("/parent/activation/check/"));
    expect(JSON.parse(String(check?.init?.body))).toEqual({ token });
    expect(check?.url).not.toContain(token);
  });
  it("shows per-child new notifications and required actions with a scoped notification link", async () => {
    mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/children/": {
        body: {
          results: [{ ...CHILD, new_notifications: 3, required_actions: 2 }],
        },
      },
    });
    renderApp("/parent");
    const link = await screen.findByRole("link", {
      name: "تنبيهات وإجراءات أحمد محمد",
    });
    expect(link).toHaveAttribute(
      "href",
      "/parent/notifications?relation_id=11",
    );
    expect(link).toHaveTextContent("تنبيهات جديدة 3");
    expect(link).toHaveTextContent("إجراءات مطلوبة 2");
  });
  it("filters notifications server-side and identifies the permitted child and school", async () => {
    const { calls } = mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/notifications/": {
        body: {
          items: [
            {
              id: 8,
              relation_id: 11,
              student_name: "أحمد محمد",
              school_name: "مدرسة النور",
              kind: "ABSENCE",
              title: "غياب حصة",
              body: "الحصة الأولى",
              state: "NEW",
              requires_action: false,
              created_at: `${DATE}T05:00:00Z`,
              read_at: null,
              action_completed_at: null,
            },
          ],
        },
      },
    });
    renderApp("/parent/notifications?relation_id=11");
    expect(
      await screen.findByText("أحمد محمد · مدرسة النور"),
    ).toBeInTheDocument();
    expect(
      calls.some(
        (call) => call.url === "/api/v1/parent/notifications/?relation_id=11",
      ),
    ).toBe(true);
    expect(
      screen.getByRole("link", { name: "عرض جميع الأبناء" }),
    ).toHaveAttribute("href", "/parent/notifications");
  });
  it("offers all five parent sections and opens attendance through the child's history", async () => {
    mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/children/11/history/": { body: { results: [], summary: {} } },
      "/parent/children/11/": { body: DETAIL },
      "/parent/children/": { body: { results: [CHILD] } },
    });
    renderApp("/parent/attendance");
    const user = userEvent.setup();
    const navigation = await screen.findByRole("navigation", {
      name: "تنقل بوابة ولي الأمر",
    });
    expect(within(navigation).getAllByRole("link")).toHaveLength(5);
    const link = await screen.findByRole("link", { name: "عرض سجل المواظبة" });
    expect(link).toHaveAttribute("href", "/parent/children/11?tab=history");
    await user.click(link);
    expect(
      await screen.findByRole("tab", { name: "سجل المواظبة" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(
      await screen.findByRole("heading", { name: "ملخص الفترة" }),
    ).toBeInTheDocument();
  });
  it("keeps suspended relationship content hidden and other children accessible", async () => {
    mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/children/": {
        body: {
          results: [
            CHILD,
            {
              relation_id: 22,
              school: { id: 20, name: "مدرسة الأفق" },
              status: "SUSPENDED_CONTACT_REVIEW",
              student: null,
              today: null,
            },
          ],
        },
      },
    });
    renderApp("/parent");
    const suspended = await screen.findByTestId("parent-child-22");
    expect(suspended).toHaveTextContent("معلقة لمراجعة التواصل");
    expect(within(suspended).queryByRole("link")).toBeNull();
    expect(
      screen.getByRole("link", { name: "متابعة المواظبة" }),
    ).toHaveAttribute("href", "/parent/children/11");
  });
  it("never exposes staff leave or gate actions to a parent-only account", async () => {
    const { calls } = mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/children/": { body: { results: [CHILD] } },
    });
    renderApp("/gate");
    await screen.findByTestId("parent-shell");
    expect(screen.queryByText("الاستئذانات")).toBeNull();
    expect(screen.queryByText("طلب استئذان")).toBeNull();
    expect(calls.some((call) => /student-leaves|gate\//.test(call.url))).toBe(
      false,
    );
  });
  it("staff retain their work destination and switching space removes old cached data", async () => {
    queryClient.setQueryData(["school", 10, "private-sentinel"], {
      name: "private old pupil",
    });
    mockApi({
      "/auth/me/": { body: STAFF_PARENT },
      "/parent/children/": { body: { results: [CHILD] } },
    });
    renderApp("/");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "بوابة ولي الأمر" }),
    );
    await screen.findByTestId("parent-shell");
    expect(
      queryClient.getQueryData(["school", 10, "private-sentinel"]),
    ).toBeUndefined();
    expect(
      screen.getByRole("button", { name: "مساحة العمل" }),
    ).toBeInTheDocument();
  });
  it("shows absence from an approved period while draft and future periods stay uncounted", async () => {
    detailApi();
    renderApp("/parent/children/11");
    expect(
      await screen.findByText("بانتظار اعتماد الحضور"),
    ).toBeInTheDocument();
    expect(screen.getByText("لم تبدأ الحصة")).toBeInTheDocument();
    const header = screen
      .getByRole("heading", { name: "أحمد محمد" })
      .closest("header")!;
    expect(within(header).getByText("غائب", { exact: true })).toBeInTheDocument();
    expect(screen.queryByText("لم يُعتمد سجل الحضور لأي حصة بعد")).toBeNull();
    expect(screen.queryByText("بانتظار أول حصة معتمدة")).toBeNull();
    const second = screen
      .getByRole("heading", { name: "الحصة الثانية" })
      .closest("li");
    expect(second).toHaveTextContent("بانتظار اعتماد الحضور");
    expect(second).not.toHaveTextContent("غائب");
  });
  it.each([
    ["NONE", 1, 0, "INCOMPLETE", 5, "حاضر"],
    ["NONE", 2, 0, "INCOMPLETE", 5, "حاضر"],
    ["FULL", 0, 1, "INCOMPLETE", 5, "غائب"],
    ["FULL", 0, 2, "INCOMPLETE", 5, "غائب"],
    ["PARTIAL", 1, 1, "INCOMPLETE", 5, "حضر بعض الحصص وغاب عن بعضها"],
    ["NONE", 1, 0, "NO_TIMETABLE", 0, "حاضر"],
    ["UNDETERMINED", 0, 0, "INCOMPLETE", 5, "لم يُعتمد سجل الحضور لأي حصة بعد"],
    ["UNDETERMINED", 0, 0, "COMPLETE", 0, "لا توجد بيانات حضور"],
  ] as const)(
    "keeps the child card and profile consistent for %s with %i present and %i absent approved periods (%s, %i planned)",
    async (status, present, absent, completeness, expected, label) => {
      const day: ParentDay = {
        ...DAY,
        absence_status: status,
        completeness_status: completeness,
        expected_periods: expected,
        submitted_periods: present + absent,
        present_periods: present,
        absent_periods: absent,
        unexcused_absent_periods: absent,
      };
      const child = { ...CHILD, today: day };
      const selected = present + absent === 1 ? [3] : [1, 3];
      const submittedStates = [
        ...Array<"PRESENT">(present).fill("PRESENT"),
        ...Array<"ABSENT">(absent).fill("ABSENT"),
      ];
      const periodLabels = {
        PRESENT: "حاضر",
        ABSENT: "غائب",
        IN_PROGRESS: "بانتظار اعتماد التحضير",
        NOT_RECORDED: "لم يسجل تحضير",
      };
      const periods: ParentPeriod[] = Array.from({ length: 5 }, (_, index) => {
        const sequence = index + 1;
        const selectedIndex = selected.indexOf(sequence);
        const periodStatus = submittedStates[selectedIndex] ??
          (sequence === 2 ? "IN_PROGRESS" : "NOT_RECORDED");
        return {
          ...DETAIL.periods[0]!,
          sequence,
          period_sequence: sequence,
          name: `الحصة ${sequence}`,
          session_id: periodStatus === "NOT_RECORDED" ? null : 50 + sequence,
          status: periodStatus,
          status_label: periodLabels[periodStatus],
        };
      });
      mockApi({
        "/auth/me/": { body: PARENT },
        "/parent/children/11/": {
          body: { ...DETAIL, child, today: day, periods },
        },
        "/parent/children/": { body: { results: [child] } },
      });
      renderApp("/parent");
      const card = await screen.findByTestId("parent-child-11");
      expect(within(card).getByText(label, { exact: true })).toBeInTheDocument();
      if (present + absent > 0) {
        expect(within(card).getByText(`حصص الحضور ${present}`)).toBeVisible();
        expect(within(card).getByText(`حصص الغياب ${absent}`)).toBeVisible();
        if (expected > present + absent) {
          expect(within(card).getByText(`حصص لم تُعتمد بعد ${expected - present - absent}`)).toBeVisible();
        } else {
          expect(within(card).queryByText(/حصص لم تُعتمد بعد/)).not.toBeInTheDocument();
        }
      } else {
        expect(within(card).queryByText(/حصص الحضور|حصص الغياب/)).not.toBeInTheDocument();
      }
      const user = userEvent.setup();
      await user.click(
        within(card).getByRole("link", { name: "متابعة المواظبة" }),
      );
      const heading = await screen.findByRole("heading", {
        name: "أحمد محمد",
        level: 1,
      });
      expect(
        within(heading.closest("header")!).getByText(label, { exact: true }),
      ).toBeInTheDocument();
      expect(screen.getByText("بانتظار اعتماد الحضور")).toBeInTheDocument();
      expect(screen.getAllByText("لم يُسجّل حضور وغياب الحصة بعد").length).toBeGreaterThan(0);
      if (status === "UNDETERMINED" && expected > 0) {
        expect(screen.getByText("بانتظار أول حصة معتمدة")).toBeInTheDocument();
      } else {
        expect(screen.queryByText("بانتظار أول حصة معتمدة")).toBeNull();
      }
      if (expected === 0) expect(screen.queryByText("من 0")).toBeNull();
    },
  );
  it("shows approved attendance history and day totals without requiring every planned period", async () => {
    const days: ParentDay[] = [
      { ...DAY, date: "2026-09-01" },
      {
        ...DAY,
        date: "2026-09-02",
        absence_status: "NONE",
        present_periods: 1,
        absent_periods: 0,
        unexcused_absent_periods: 0,
      },
      {
        ...DAY,
        date: "2026-09-03",
        absence_status: "PARTIAL",
        submitted_periods: 2,
        present_periods: 1,
      },
      {
        ...DAY,
        date: "2026-09-04",
        absence_status: "UNDETERMINED",
        submitted_periods: 0,
        absent_periods: 0,
        unexcused_absent_periods: 0,
      },
    ];
    mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/children/11/history/": {
        body: {
          results: days,
          summary: {
            present_days: 2,
            full_absence_days: 1,
            partial_absence_days: 1,
            undetermined_days: 1,
            incomplete_days: 4,
            present_periods: 2,
            absent_periods: 2,
            excused_absent_periods: 0,
            unexcused_absent_periods: 2,
            morning_late_days: 0,
            counted_late_minutes: 0,
          },
        },
      },
      "/parent/children/11/": { body: DETAIL },
    });
    renderApp("/parent/children/11?tab=history");
    await screen.findByRole("heading", { name: "ملخص الفترة" });
    for (const [label, value] of [
      ["أيام الحضور", "2"],
      ["أيام الغياب الكامل", "1"],
      ["أيام غاب فيها عن بعض الحصص", "1"],
      ["أيام بلا حصص معتمدة", "1"],
    ] as const) {
      expect(
        screen.getByText(label, { exact: true }).parentElement?.querySelector("dd"),
      ).toHaveTextContent(new RegExp(`^${value}$`));
    }
    for (const [date, label] of [
      ["2026-09-01", "غائب"],
      ["2026-09-02", "حاضر"],
      ["2026-09-03", "حضر بعض الحصص وغاب عن بعضها"],
      ["2026-09-04", "لم يُعتمد سجل الحضور لأي حصة بعد"],
    ] as const) {
      const article = screen
        .getByRole("heading", { name: displayDate(date) })
        .closest("article")!;
      expect(within(article).getByText(label, { exact: true })).toBeInTheDocument();
    }
    expect(screen.queryByText("غياب كامل مكتمل")).toBeNull();
    expect(screen.queryByText("بيانات اليوم غير مكتملة")).toBeNull();
  });
  it("treats missing morning arrival as no record and not proof of absence", async () => {
    detailApi();
    renderApp("/parent/children/11");
    expect(await screen.findByText("لم تسجل بصمة وصول")).toBeInTheDocument();
    expect(
      screen.getByText("غياب بصمة الوصول لا يثبت الغياب عن المدرسة."),
    ).toBeInTheDocument();
  });
  it("supports RTL keyboard navigation with a linked active tab panel", async () => {
    detailApi();
    renderApp("/parent/children/11");
    const today = await screen.findByRole("tab", { name: "اليوم" });
    today.focus();
    fireEvent.keyDown(today, { key: "ArrowLeft" });
    const history = screen.getByRole("tab", { name: "سجل المواظبة" });
    expect(history).toHaveFocus();
    expect(history).toHaveAttribute("aria-selected", "true");
    expect(today).toHaveAttribute("tabindex", "-1");
    expect(screen.getByRole("tabpanel")).toHaveAttribute(
      "aria-labelledby",
      history.id,
    );
    fireEvent.keyDown(history, { key: "Home" });
    expect(today).toHaveFocus();
    expect(today).toHaveAttribute("aria-selected", "true");
  });
  it("uses counted morning minutes from the backend", async () => {
    mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/children/11/": {
        body: {
          ...DETAIL,
          morning: {
            status: "LATE",
            arrival_time: `${DATE}T04:18:00Z`,
            counted_late_minutes: 7,
            updated_at: null,
          },
        },
      },
    });
    renderApp("/parent/children/11");
    expect(
      await screen.findByText("تأخر صباحي محتسب: 7 دقيقة"),
    ).toBeInTheDocument();
  });
  it("submits a pending excuse intention without school/user or approval fields", async () => {
    const { calls } = mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/children/11/excuses/": { body: EXCUSE },
      "/parent/children/11/": { body: DETAIL },
    });
    renderApp("/parent/children/11");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "تقديم طلب" }));
    expect(screen.queryByRole("button", { name: "طلب مراجعة الحضور" })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("سبب العذر"), "تقرير طبي معتمد");
    await user.click(screen.getByRole("button", { name: "إرسال طلب العذر" }));
    expect(
      await screen.findByText("تم إرسال طلب العذر #71"),
    ).toBeInTheDocument();
    const body = JSON.parse(
      String(
        calls.find(
          (call) =>
            call.url.includes("/excuses/") && call.init?.method === "POST",
        )?.init?.body,
      ),
    ) as Record<string, unknown>;
    expect(body).toEqual({
      reason_type: "MEDICAL_REPORT",
      notes: "تقرير طبي معتمد",
      targets: [{ attendance_date: DATE, period_sequence: null }],
    });
  });
  it("correction sends an existing absent session and reason through the parent request API", async () => {
    const { calls } = mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/children/11/corrections/": { body: { id: 81 } },
      "/parent/children/11/": { body: DETAIL },
    });
    renderApp("/parent/children/11");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "تقديم طلب" }));
    await user.click(screen.getByRole("button", { name: "مراجعة تسجيل الحضور" }));
    expect(screen.queryByRole("button", { name: "إرسال طلب العذر" })).not.toBeInTheDocument();
    await user.selectOptions(
      screen.getByLabelText("حصة الغياب المطلوب مراجعتها"),
      "55",
    );
    await user.type(screen.getByLabelText("سبب الاعتراض"), "كان ابني حاضراً");
    await user.click(screen.getByRole("button", { name: "طلب مراجعة الحضور" }));
    expect(
      await screen.findByText("تم إرسال طلب المراجعة #81"),
    ).toBeInTheDocument();
    expect(
      JSON.parse(
        String(
          calls.find((call) => call.url.includes("/corrections/"))?.init?.body,
        ),
      ),
    ).toEqual({ session_id: 55, reason: "كان ابني حاضراً" });
    expect(
      screen.queryByRole("button", { name: /طلب استئذان|طلب خروج/ }),
    ).toBeNull();
  });
  it("blocks excuses for partial absence and keeps attendance correction available", async () => {
    const partial: ChildDetail = {
      ...DETAIL,
      today: { ...DAY, absence_status: "PARTIAL", submitted_periods: 2, present_periods: 1 },
      periods: [
        ...DETAIL.periods,
        { ...DETAIL.periods[0]!, sequence: 5, period_sequence: 5, session_id: 58, name: "الحصة الخامسة", status: "PRESENT", status_label: "حاضر" },
      ],
    };
    const { calls } = mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/children/11/corrections/": { body: { id: 81 } },
      "/parent/children/11/": { body: partial },
    });
    renderApp("/parent/children/11");
    const user = userEvent.setup();
    const requestsTab = await screen.findByRole("tab", { name: "تقديم طلب" });
    expect(screen.queryByRole("button", { name: /تقديم عذر/ })).not.toBeInTheDocument();
    await user.click(requestsTab);
    expect(screen.getByText("أعذار ولي الأمر متاحة للغياب الكامل")).toBeVisible();
    expect(screen.queryByLabelText("سبب العذر")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "إرسال طلب العذر" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "مراجعة تسجيل الحضور" }));
    await user.selectOptions(screen.getByLabelText("حصة الغياب المطلوب مراجعتها"), "55");
    await user.type(screen.getByLabelText("سبب الاعتراض"), "كان الطالب حاضراً في الحصة الأولى");
    await user.click(screen.getByRole("button", { name: "طلب مراجعة الحضور" }));
    expect(await screen.findByText("تم إرسال طلب المراجعة #81")).toBeVisible();
    expect(calls.some((call) => call.url.includes("/excuses/") && call.init?.method === "POST")).toBe(false);
  });
  it("uses the selected date's periods when requesting an excuse for an earlier day", async () => {
    const pastDate = "2026-09-01";
    const { calls } = mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/children/11/excuses/": { body: EXCUSE },
      [`/parent/children/11/?date=${pastDate}`]: {
        body: {
          ...DETAIL,
          today: { ...DAY, date: pastDate },
          periods: [{ ...DETAIL.periods[0], sequence: 4, period_sequence: 4, name: "الحصة الرابعة", attendance_date: pastDate }],
        },
      },
      "/parent/children/11/": { body: DETAIL },
    });
    renderApp("/parent/children/11?tab=requests");
    const user = userEvent.setup();
    const scope = await screen.findByLabelText("نطاق العذر");
    await user.selectOptions(scope, "1");
    await user.type(screen.getByLabelText("سبب العذر"), "تقرير طبي");
    fireEvent.change(screen.getByLabelText("تاريخ الغياب"), { target: { value: pastDate } });
    await screen.findByRole("option", { name: "الحصة الرابعة" });
    expect(scope).toHaveValue("");
    expect(within(scope).queryByRole("option", { name: "الحصة الأولى" })).not.toBeInTheDocument();
    await user.selectOptions(scope, "4");
    await user.click(screen.getByRole("button", { name: "إرسال طلب العذر" }));
    await screen.findByText("تم إرسال طلب العذر #71");
    const post = calls.find((call) => call.url.includes("/excuses/") && call.init?.method === "POST");
    expect(JSON.parse(String(post?.init?.body))).toMatchObject({
      notes: "تقرير طبي",
      targets: [{ attendance_date: pastDate, period_sequence: 4 }],
    });
  });
  it("adds a requested private attachment to the existing excuse without creating a duplicate", async () => {
    const { calls } = mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/children/11/excuses/71/attachments/": {
        body: {
          id: 2,
          filename: "تقرير طبي.pdf",
          mime_type: "application/pdf",
          size_bytes: 12,
        },
      },
      "/parent/requests/": {
        body: {
          items: [
            {
              ...EXCUSE,
              status: "NEEDS_INFO",
              decision_note: "أرفق التقرير الطبي",
            },
          ],
        },
      },
    });
    renderApp("/parent/requests");
    const user = userEvent.setup();
    await user.upload(
      await screen.findByLabelText("استكمال مرفق العذر #71"),
      new File(["private-file"], "تقرير طبي.pdf", { type: "application/pdf" }),
    );
    await user.click(
      screen.getByRole("button", { name: "إضافة المرفق إلى الطلب" }),
    );
    expect(
      await screen.findByText("تم استكمال مرفق العذر"),
    ).toBeInTheDocument();
    const posts = calls.filter((call) => call.init?.method === "POST");
    expect(posts).toHaveLength(2);
    expect(posts[0]?.url).toBe("/api/v1/parent/children/11/excuses/71/attachments/prepare/");
    const token = JSON.parse(String(posts[0]?.init?.body)).token;
    expect(token).toEqual(expect.any(String));
    expect(posts[1]?.url).toBe(
      "/api/v1/parent/children/11/excuses/71/attachments/",
    );
    expect(posts[1]?.init?.body).toBeInstanceOf(FormData);
    expect((posts[1]?.init?.body as FormData).get("file")).toBeInstanceOf(File);
    expect((posts[1]?.init?.body as FormData).get("token")).toBe(token);
  });
  it("opens the exact excuse from its notification and requires the real resubmission", async () => {
    const { calls } = mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/notifications/": { body: { items: [{
        id: 42, relation_id: 11, kind: "EXCUSE", excuse_request_id: 71,
        title: "طلبت المدرسة استكمال العذر", requires_action: true,
        body: "اكتب تفاصيل الموعد", created_at: EXCUSE.created_at,
      }] } },
      "/parent/children/11/excuses/71/resubmit/": { body: EXCUSE },
      "/parent/children/11/excuses/71/": { body: {
        ...EXCUSE, student_name: "أحمد محمد", school_name: "مدرسة النور", status: "NEEDS_INFO",
      } },
    });
    renderApp("/parent/notifications");
    const user = userEvent.setup();
    const link = await screen.findByRole("link", { name: "عرض طلب العذر #71" });
    expect(link).toHaveAttribute("href", "/parent/requests?relation_id=11&excuse_id=71");
    expect(screen.queryByRole("button", { name: "تأكيد تنفيذ الإجراء" })).not.toBeInTheDocument();
    await user.click(link);
    expect(await screen.findByRole("heading", { name: "طلب العذر #71" })).toBeVisible();
    await user.type(await screen.findByLabelText("استكمال معلومات العذر"), "أضفت تفاصيل الموعد");
    await user.click(screen.getByRole("button", { name: "إرسال الاستكمال" }));
    await waitFor(() => expect(calls.some((call) => call.url.endsWith("/excuses/71/resubmit/") && call.init?.method === "POST")).toBe(true));
  });

  it("filters requests by school and child and opens the exact correction from the notification", async () => {
    const other = { relation_id: 21, student_name: "يوسف محمد", school_id: 20, school_name: "مدرسة الأفق" };
    const correction = {
      id: 71, type: "CORRECTION", ...other, status: "REJECTED", reason: "كان يوسف حاضرًا",
      attendance_date: DATE, period_sequence: 1,
      decision_note: "راجعت المدرسة السجل", created_at: EXCUSE.created_at,
    };
    const filters = {
      schools: [CHILD.school, { id: other.school_id, name: other.school_name }],
      children: [
        { relation_id: CHILD.relation_id, student_name: CHILD.student.full_name, school_id: CHILD.school.id, school_name: CHILD.school.name },
        other,
      ],
    };
    const { calls } = mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/requests/?relation_id=11": { body: { filters, items: [EXCUSE] } },
      "/parent/requests/?school_id=20": { body: { filters, items: [correction] } },
      "/parent/requests/": { body: { filters, items: [EXCUSE, correction] } },
      "/parent/notifications/": { body: { items: [{
        id: 65, relation_id: other.relation_id, kind: "CORRECTION", correction_request_id: correction.id,
        title: "رد المدرسة على طلب المراجعة", body: correction.decision_note, created_at: EXCUSE.created_at,
      }] } },
      "/parent/children/21/corrections/71/": { body: correction },
    });
    renderApp("/parent/requests");
    const user = userEvent.setup();
    const child = await screen.findByLabelText("الابن");
    await user.selectOptions(child, "11");
    expect(await screen.findByText(EXCUSE.notes)).toBeVisible();
    expect(screen.queryByText(correction.reason)).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("المدرسة"), "20");
    expect(child).toHaveValue("");
    expect(await screen.findByText(`${other.student_name} · ${other.school_name}`, { selector: "p" })).toBeVisible();
    expect(screen.queryByText(EXCUSE.notes)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "مسح التصفية" }));
    expect(await screen.findByText(EXCUSE.notes)).toBeVisible();
    await user.click(screen.getByRole("link", { name: "التنبيهات" }));
    const link = await screen.findByRole("link", { name: `عرض طلب مراجعة الحضور #${correction.id}` });
    expect(link).toHaveAttribute("href", "/parent/requests?relation_id=21&correction_id=71");
    await user.click(link);
    expect(await screen.findByRole("heading", { name: "طلب مراجعة الحضور #71" })).toBeVisible();
    expect(await screen.findByText(correction.decision_note)).toBeVisible();
    expect(calls.some((call) => call.url.endsWith("/parent/children/21/corrections/71/"))).toBe(true);
  });

  it.each([
    { label: "الابن", selected: 11, param: "relation_id", matchingRelation: 11 },
    { label: "المدرسة", selected: 20, param: "school_id", matchingRelation: 21 },
  ])("returns to page one when the $label filter changes on page two", async ({ label, selected, param, matchingRelation }) => {
    const filters = {
      schools: [CHILD.school, { id: 20, name: "مدرسة الأفق" }],
      children: [
        { relation_id: CHILD.relation_id, student_name: CHILD.student.full_name, school_id: CHILD.school.id, school_name: CHILD.school.name },
        { relation_id: 21, student_name: "يوسف محمد", school_id: 20, school_name: "مدرسة الأفق" },
      ],
    };
    const firstPageRequest = { ...EXCUSE, notes: "طلب من الصفحة الأولى قبل التصفية" };
    const secondPageRequest = { ...EXCUSE, id: 72, notes: "طلب من الصفحة الثانية قبل التصفية" };
    const matching = { ...EXCUSE, id: 73, relation_id: matchingRelation, notes: "طلب من الصفحة الأولى بعد التصفية" };
    const requestsPath = "/parent/requests/";
    const filterPath = `${requestsPath}?${param}=${selected}`;
    const { calls } = mockApi({
      "/auth/me/": { body: PARENT },
      [filterPath]: { body: { filters, items: [matching], next: `${filterPath}&page=2`, previous: null } },
      [`${requestsPath}?page=2`]: { body: { filters, items: [secondPageRequest], next: null, previous: requestsPath } },
      [requestsPath]: { body: { filters, items: [firstPageRequest], next: `${requestsPath}?page=2`, previous: null } },
    });

    renderApp("/parent/requests");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "التالي" }));
    expect(await screen.findByText(secondPageRequest.notes)).toBeVisible();
    expect(screen.getByText("صفحة 2")).toBeVisible();

    await user.selectOptions(screen.getByLabelText(label), String(selected));
    expect(await screen.findByText(matching.notes)).toBeVisible();
    expect(screen.getByText("صفحة 1")).toBeVisible();
    expect(screen.getByRole("button", { name: "السابق" })).toBeDisabled();
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(calls.some(({ url }) => url.endsWith(filterPath))).toBe(true);
  });

  it("shows the filtered empty state for a child without requests and restores siblings' requests", async () => {
    const children = [
      { relation_id: CHILD.relation_id, student_name: CHILD.student.full_name },
      { relation_id: 21, student_name: "يوسف محمد" },
      { relation_id: 31, student_name: "عمر محمد" },
    ];
    const filters = {
      schools: [CHILD.school],
      children: children.map((child) => ({
        ...child, school_id: CHILD.school.id, school_name: CHILD.school.name,
      })),
    };
    const siblingRequest = { ...EXCUSE, id: 72, relation_id: 21, notes: "عذر يوسف" };
    const page = { filters, next: null, previous: null };
    mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/requests/?relation_id=31": { body: { ...page, count: 0, items: [] } },
      "/parent/requests/": { body: { ...page, count: 2, items: [EXCUSE, siblingRequest] } },
    });

    renderApp("/parent/requests");
    const user = userEvent.setup();
    const childFilter = await screen.findByLabelText("الابن");
    expect(screen.getAllByRole("article")).toHaveLength(2);
    expect(screen.getByText(EXCUSE.notes)).toBeVisible();
    expect(screen.getByText(siblingRequest.notes)).toBeVisible();

    await user.selectOptions(childFilter, "31");
    const emptyTitle = "لا توجد طلبات مطابقة";
    expect(await screen.findByRole("heading", { name: emptyTitle })).toBeVisible();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(childFilter).toHaveValue("31");

    await user.click(screen.getByRole("button", { name: "مسح التصفية" }));
    expect(await screen.findByText(EXCUSE.notes)).toBeVisible();
    expect(screen.getByText(siblingRequest.notes)).toBeVisible();
    expect(childFilter).toHaveValue("");
    expect(screen.queryByRole("heading", { name: emptyTitle })).not.toBeInTheDocument();
  });

  it("shows the unfiltered empty state on entry and after clearing filters when no child has requests", async () => {
    const filters = {
      schools: [CHILD.school],
      children: [
        { relation_id: CHILD.relation_id, student_name: CHILD.student.full_name },
        { relation_id: 21, student_name: "يوسف محمد" },
      ].map((child) => ({ ...child, school_id: CHILD.school.id, school_name: CHILD.school.name })),
    };
    mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/requests/": { body: { filters, count: 0, items: [], next: null, previous: null } },
    });

    renderApp("/parent/requests");
    const user = userEvent.setup();
    const emptyTitle = "لا توجد طلبات";
    const filteredTitle = "لا توجد طلبات مطابقة";
    expect(await screen.findByRole("heading", { name: emptyTitle })).toBeVisible();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();

    const schoolFilter = screen.getByLabelText("المدرسة");
    const childFilter = screen.getByLabelText("الابن");
    await user.selectOptions(schoolFilter, String(CHILD.school.id));
    await user.selectOptions(childFilter, "21");
    expect(await screen.findByRole("heading", { name: filteredTitle })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "مسح التصفية" }));
    expect(await screen.findByRole("heading", { name: emptyTitle })).toBeVisible();
    expect(screen.queryByRole("heading", { name: filteredTitle })).not.toBeInTheDocument();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(schoolFilter).toHaveValue("");
    expect(childFilter).toHaveValue("");
  });

  it("returns an idle guardian to the password form even if they also have a staff session", async () => {
    const account = buildMe({
      ...PARENT,
      active_school: { id: 10, name: "مدرسة النور", slug: "noor" },
      roles: ["TEACHER"],
      memberships: [membership(1, 10, "مدرسة النور", ["TEACHER"])],
    });
    let sessionChecks = 0;
    const { calls } = mockApi({
      "/auth/me/": { body: account },
      "/parent/session/": () => {
        sessionChecks += 1;
        return sessionChecks === 1
          ? { body: { remaining_ms: 300 } }
          : { status: 401, body: { code: "PARENT_SESSION_IDLE", message: "انتهت الجلسة", details: {} } };
      },
      "/parent/children/": { body: { count: 0, next: null, previous: null, results: [] } },
    });
    renderApp("/parent");
    const childSpace = await screen.findByRole("main");
    fireEvent.pointerDown(childSpace); // A scripted event cannot refresh the idle deadline.
    expect(await screen.findByText("انتهت جلسة ولي الأمر بسبب الخمول")).toBeVisible();
    expect(screen.getByLabelText("كلمة المرور")).toBeVisible();
    expect(screen.queryByTestId("parent-shell")).not.toBeInTheDocument();
    expect(calls.filter(({ url }) => url.endsWith("/parent/session/"))
      .map(({ init }) => init?.method)).toEqual(["GET", "GET"]);
  });

  it("keeps an excluded school's request queue and navigation unavailable to its deputy", async () => {
    const deputy = buildMe({
      active_school: { id: 10, name: "مدرسة النور", slug: "noor" },
      school_parent_portal_enabled: false,
      roles: ["VICE_PRINCIPAL"],
      memberships: [membership(1, 10, "مدرسة النور", ["VICE_PRINCIPAL"])],
    });
    const { calls } = mockApi({ "/auth/me/": { body: deputy } });
    renderApp("/parent-management?tab=requests");
    expect(await screen.findByText("بوابة ولي الأمر غير مفعّلة في باقة المدرسة")).toBeVisible();
    expect(screen.queryByRole("link", { name: "إدارة أولياء الأمور" })).not.toBeInTheDocument();
    expect(calls.some(({ url }) => url.includes("/staff/parents/"))).toBe(false);
  });

  it("opens the deputy's pending queue and submits school-wide stage, type and search filters", async () => {
    const deputy = buildMe({
      active_school: { id: 10, name: "مدرسة النور", slug: "noor" },
      roles: ["VICE_PRINCIPAL"],
      memberships: [membership(1, 10, "مدرسة النور", ["VICE_PRINCIPAL"])],
    });
    const summary = { pending: 16, follow_up: 2, closed: 11, total: 29 };
    const pending = { ...EXCUSE, student_name: "أحمد محمد" };
    const previous = { ...pending, id: 72, student_name: "يوسف محمد" };
    const closed = { ...pending, id: 83, status: "REJECTED", decision_note: "أُغلِق الطلب" };
    const { calls } = mockApi({
      "/auth/me/": { body: deputy },
      "/staff/parents/requests/?page=2&stage=PENDING": {
        body: { count: 16, next: null, previous: "page=1", items: [previous], summary },
      },
      "/staff/parents/requests/?stage=CLOSED&type=EXCUSE&search=%2383": {
        body: { count: 1, next: null, previous: null, items: [closed], summary: { pending: 0, follow_up: 0, closed: 1, total: 1 } },
      },
      "/staff/parents/requests/?stage=CLOSED": {
        body: { count: 11, next: null, previous: null, items: [closed], summary },
      },
      "/staff/parents/requests/?stage=PENDING": {
        body: { count: 16, next: "page=2", previous: null, items: [pending], summary },
      },
      "/staff/parents/requests/EXCUSE/83/": { body: closed },
    });
    renderApp("/parent-management");
    const user = userEvent.setup();
    expect(await screen.findByRole("heading", { name: "متابعة طلبات الأسرة" })).toBeVisible();
    expect(await screen.findByRole("button", { name: /بانتظار المراجعة/ })).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByRole("heading", { name: /أحمد محمد/ })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "التالي" }));
    expect(await screen.findByRole("heading", { name: /يوسف محمد/ })).toBeVisible();
    await user.click(screen.getByRole("button", { name: /الطلبات المنتهية/ }));
    await user.selectOptions(screen.getByLabelText("نوع الطلب"), "EXCUSE");
    await user.type(screen.getByRole("searchbox"), "#٨٣");
    await user.click(screen.getByRole("button", { name: "بحث" }));
    await waitFor(() => expect(calls.some(({ url }) =>
      url.endsWith("?stage=CLOSED&type=EXCUSE&search=%2383"),
    )).toBe(true));
    expect(await screen.findByRole("heading", { name: /عذر #83/ })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "عرض طلب الأسرة" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(await dialog.findByText("أُغلِق الطلب")).toBeVisible();
    expect(dialog.queryByRole("button", { name: "حفظ قرار الطلب" })).not.toBeInTheDocument();
  });

  it("renders the review evidence and requires reloading a changed excuse before decision", async () => {
    const manager = buildMe({
      active_school: { id: 10, name: "مدرسة النور", slug: "noor" },
      roles: ["SCHOOL_MANAGER"], memberships: [membership(1, 10, "مدرسة النور", ["SCHOOL_MANAGER"])],
    });
    const original = { ...EXCUSE, student_name: "أحمد محمد", requester_name: PARENT.name };
    const updatedAt = `${DATE}T07:00:00Z`;
    let changed = false;
    const { calls } = mockApi({
      "/auth/me/": { body: manager },
      "/staff/parents/registrations/": { body: { results: [] } },
      "/staff/parents/requests/EXCUSE/71/": () => ({
        body: changed ? { ...original, updated_at: updatedAt, notes: "استكمال ورد من ولي الأمر" } : original,
      }),
      "/staff/parents/requests/EXCUSE/81/": { body: { ...original, id: 81, attachment_pending: true } },
      "/staff/parents/requests/EXCUSE/91/": { body: { ...original, id: 91, is_own_request: true } },
      "/staff/parents/requests/": () => ({ body: { items: [
        ...(changed ? [] : [original]),
        { ...original, id: 81, attachment_pending: true },
        { ...original, id: 91, is_own_request: true },
      ] } }),
      "/staff/parents/excuses/71/decision/": () => {
        if (changed) return { body: { ...original, status: "APPROVED" } };
        changed = true;
        return { status: 409, body: { code: "PARENT_EXCUSE_REQUEST_CHANGED", message: "تغيّر الطلب", details: {} } };
      },
    });
    renderApp("/parent-management");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "طلبات الأسرة" }));
    for (const [id, title] of [[81, "الطلب بانتظار اكتمال رفع المرفق"], [91, "يحتاج العذر إلى مراجع آخر من المدرسة"]] as const) {
      const article = (await screen.findByRole("heading", { name: new RegExp(`عذر #${id}`) })).closest("article")!;
      await user.click(within(article).getByRole("button", { name: "عرض طلب الأسرة" }));
      const dialog = screen.getByRole("dialog");
      expect(within(dialog).getByText(title)).toBeVisible();
      expect(within(dialog).queryByRole("button", { name: "حفظ قرار الطلب" })).not.toBeInTheDocument();
      await user.keyboard("{Escape}");
    }
    await user.click(screen.getByRole("button", { name: "مراجعة طلب الأسرة" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("أحمد محمد", { exact: true })).toBeVisible();
    expect(dialog.getByText(PARENT.name, { exact: true })).toBeVisible();
    expect(dialog.getByText(displayDate(DATE, true), { exact: true })).toBeVisible();
    expect(dialog.getByLabelText("قرار الطلب")).toHaveValue("");
    await user.selectOptions(dialog.getByLabelText("قرار الطلب"), "APPROVED");
    await user.type(dialog.getByLabelText("سبب القرار ورد المدرسة"), "اعتماد العذر");
    await user.click(dialog.getByRole("button", { name: "حفظ قرار الطلب" }));
    expect(await dialog.findByText("تغيّرت حالة الطلب")).toBeVisible();
    expect(dialog.queryByRole("button", { name: "حفظ قرار الطلب" })).not.toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "إعادة تحميل الطلب" }));
    const refreshed = within(await screen.findByRole("dialog"));
    await refreshed.findByText("استكمال ورد من ولي الأمر");
    await user.selectOptions(refreshed.getByLabelText("قرار الطلب"), "APPROVED");
    await user.type(refreshed.getByLabelText("سبب القرار ورد المدرسة"), "راجعت الاستكمال");
    await user.click(refreshed.getByRole("button", { name: "حفظ قرار الطلب" }));
    await screen.findByText("تم حفظ القرار");
    const versions = calls.filter((call) => call.url.endsWith("/decision/"))
      .map((call) => JSON.parse(String(call.init?.body)).expected_request_updated_at);
    expect(versions).toEqual([EXCUSE.updated_at, updatedAt]);
  });
  it("supports historical day lookup without deriving attendance from the current timetable", async () => {
    const { calls } = detailApi();
    renderApp("/parent/children/11");
    const input = await screen.findByLabelText("يوم المتابعة");
    fireEvent.change(input, { target: { value: "2026-09-01" } });
    await waitFor(() =>
      expect(calls.some((call) => call.url.includes("?date=2026-09-01"))).toBe(
        true,
      ),
    );
  });
  it("removes displayed and cached child details immediately after relationship denial", async () => {
    let denied = false;
    mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/children/11/": () =>
        denied
          ? {
              status: 404,
              body: { code: "NOT_FOUND", message: "غير متاح", details: {} },
            }
          : { body: DETAIL },
    });
    renderApp("/parent/children/11");
    await screen.findByRole("heading", { name: "أحمد محمد" });
    denied = true;
    await queryClient.invalidateQueries({
      queryKey: parentKey(PARENT.id, "child", 11),
    });
    expect(
      await screen.findByText("تعذر عرض بيانات الابن"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "أحمد محمد" })).toBeNull();
    await waitFor(() =>
      expect(
        queryClient
          .getQueryCache()
          .findAll({ queryKey: parentKey(PARENT.id, "child", 11) })
          .every((query) => query.state.data === undefined),
      ).toBe(true),
    );
  });
  it("opening an issued warning does not acknowledge it until explicit confirmation", async () => {
    const { calls } = mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/children/11/warnings/": {
        body: {
          items: [
            {
              id: 91,
              warning_type: "UNEXCUSED_FULL_DAY_ABSENCE",
              level: "LEVEL_1",
              status: "ISSUED",
              issued_at: `${DATE}T05:00:00Z`,
              acknowledged_at: null,
              documents: [],
            },
          ],
        },
      },
      "/parent/children/11/": { body: DETAIL },
    });
    renderApp("/parent/children/11");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "الإنذارات" }));
    const button = await screen.findByRole("button", {
      name: "تأكيد الاطلاع على الإنذار",
    });
    expect(calls.some((call) => call.url.includes("/acknowledge/"))).toBe(
      false,
    );
    await user.click(button);
    await waitFor(() =>
      expect(
        calls.some((call) => call.url.includes("/warnings/91/acknowledge/")),
      ).toBe(true),
    );
  });
  it("rechecks the relationship and purges private cache after a denied publication action", async () => {
    let revoked = false;
    const privateRequest = new Request("https://app.example.test/api/v1/parent/children/11/publications/19/download/");
    const deleteCached = vi.fn().mockResolvedValue(true);
    vi.stubGlobal("caches", {
      keys: vi.fn().mockResolvedValue(["legacy-private-cache"]),
      open: vi.fn().mockResolvedValue({ keys: vi.fn().mockResolvedValue([privateRequest]), delete: deleteCached }),
    });
    const { calls } = mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/children/11/publications/19/acknowledge/": {
        status: 404,
        body: { code: "NOT_FOUND", message: "غير متاح", details: {} },
      },
      "/parent/children/11/publications/": { body: { items: [{ id: 19, title: "محتوى خاص للأسرة", body: "نص خاص", required_action: "", published_at: `${DATE}T05:00:00Z`, acknowledged_at: null, document: { id: 2 } }] } },
      "/parent/children/11/": () => revoked ? { status: 404, body: { code: "NOT_FOUND", message: "غير متاح", details: {} } } : { body: DETAIL },
    });
    renderApp("/parent/children/11?tab=family");
    await screen.findByRole("heading", { name: "محتوى خاص للأسرة" });
    revoked = true;
    await userEvent.setup().click(screen.getByRole("button", { name: "تأكيد الاطلاع على الرسالة" }));
    expect(await screen.findByText("تعذر عرض بيانات الابن")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "أحمد محمد" })).toBeNull();
    expect(screen.queryByText("نص خاص")).toBeNull();
    await waitFor(() => expect(deleteCached).toHaveBeenCalledWith(privateRequest));
    expect(calls.filter((call) => /children\/11\/\?date=/.test(call.url))).toHaveLength(2);
    vi.unstubAllGlobals();
  });
  it("refreshes a revoked publication without hiding a still-active child", async () => {
    let removed = false;
    mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/children/11/publications/19/acknowledge/": () => {
        removed = true;
        return { status: 404, body: { code: "NOT_FOUND", message: "غير متاح", details: {} } };
      },
      "/parent/children/11/publications/": () => ({ body: { items: removed ? [] : [{ id: 19, title: "رسالة مسحوبة", body: "نص مسحوب", required_action: "", published_at: `${DATE}T05:00:00Z`, acknowledged_at: null, document: null }] } }),
      "/parent/children/11/": { body: DETAIL },
    });
    renderApp("/parent/children/11?tab=family");
    await userEvent.setup().click(await screen.findByRole("button", { name: "تأكيد الاطلاع على الرسالة" }));
    expect(await screen.findByText("لا توجد رسائل منشورة للأسرة")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "أحمد محمد" })).toBeInTheDocument();
    expect(screen.queryByText("نص مسحوب")).toBeNull();
  });
  it("keeps active child data when a read-only subscription rejects an excuse", async () => {
    mockApi({
      "/parent/children/11/excuses/": { status: 403, body: { code: "SUBSCRIPTION_WRITE_BLOCKED", message: "الاشتراك لا يسمح بطلبات جديدة", details: {} } },
      "/auth/me/": { body: PARENT },
      "/parent/children/11/": { body: DETAIL },
    });
    renderApp("/parent/children/11?tab=requests");
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("سبب العذر"), "عذر موثق للغياب");
    await user.click(screen.getByRole("button", { name: "إرسال طلب العذر" }));
    expect(await screen.findByText("الاشتراك لا يسمح بطلبات جديدة")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "أحمد محمد" })).toBeInTheDocument();
    expect(screen.queryByText(/تم إرسال طلب العذر/)).toBeNull();
  });
  it("expires cached authentication after an excuse POST loses the session without false success", async () => {
    let expired = false;
    mockApi({
      "/auth/me/": () => expired ? UNAUTHENTICATED : { body: PARENT },
      "/parent/children/11/excuses/": () => { expired = true; return UNAUTHENTICATED; },
      "/parent/children/11/": { body: DETAIL },
    });
    renderApp("/parent/children/11?tab=requests");
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("سبب العذر"), "عذر موثق للغياب");
    await user.click(screen.getByRole("button", { name: "إرسال طلب العذر" }));
    expect(await screen.findByRole("heading", { name: "تسجيل الدخول" })).toBeInTheDocument();
    expect(screen.queryByText(/تم إرسال طلب العذر/)).toBeNull();
    expect(queryClient.getQueryData(["me"])).toBeUndefined();
    expect(queryClient.getQueryCache().findAll({ queryKey: parentKey(PARENT.id) })).toHaveLength(0);
  });
  it("notification read is separate from completing an action", async () => {
    const { calls } = mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/notifications/": {
        body: {
          items: [
            {
              id: 9,
              relation_id: 11,
              kind: "FAMILY_PUBLICATION",
              title: "موعد متابعة",
              body: "تواصل مع المدرسة",
              state: "NEEDS_ACTION",
              requires_action: true,
              created_at: `${DATE}T05:00:00Z`,
              read_at: null,
              action_completed_at: null,
            },
          ],
        },
      },
    });
    renderApp("/parent/notifications");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "تعليم كمقروء" }),
    );
    expect(
      screen.getByRole("link", { name: "مراجعة رسالة المدرسة وتأكيد الاطلاع" }),
    ).toHaveAttribute("href", "/parent/children/11?tab=family");
    expect(calls.some((call) => call.url.includes("/9/read/"))).toBe(true);
    expect(calls.some((call) => call.url.includes("/complete-action/"))).toBe(
      false,
    );
  });
  it("public registration accepts Arabic digits and responds without student matches", async () => {
    const { calls } = mockApi({
      "/auth/me/": UNAUTHENTICATED,
      [metadataPath]: (init) =>
        init?.method === "POST"
          ? { body: { message: "تم الاستلام", receipt_token: "r".repeat(48) } }
          : {
              body: {
                school_name: "مدرسة النور",
                school_id: 10,
                enabled: true,
              },
            },
    });
    renderApp("/parent/register/11111111-1111-4111-8111-111111111111");
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("اسم ولي الأمر"), "محمد الأب");
    await user.type(screen.getByLabelText("رقم الجوال"), "٠٥٥١٢٣٤٥٦٧");
    await user.type(screen.getByLabelText("البريد الإلكتروني"), "Parent@Example.invalid");
    await user.type(
      screen.getByLabelText("رقم هوية الطالب المسجّل لدى المدرسة"),
      "١٠١٢٣٤٥٦٧٨",
    );
    await user.click(screen.getByRole("button", { name: "تقديم طلب تسجيل" }));
    expect(
      await screen.findByText("تم استلام طلبك، وستقوم المدرسة بمراجعته."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "متابعة طلبي" })).toHaveAttribute(
      "href",
      `/parent/track#receipt=${"r".repeat(48)}`,
    );
    const body = JSON.parse(
      String(
        calls.find(
          (call) =>
            call.url.includes(metadataPath) && call.init?.method === "POST",
        )?.init?.body,
      ),
    );
    expect(body.mobile).toBe("+966551234567");
    expect(body.email).toBe("parent@example.invalid");
    expect(body.student_identifier).toBe("1012345678");
    expect(screen.queryByText("أحمد محمد")).toBeNull();
  });
  it("opens the private tracking link directly and explains SMS activation", async () => {
    const receipt = "r".repeat(43);
    const { calls } = mockApi({
      "/auth/me/": UNAUTHENTICATED,
      "/parent/registration/status/": {
        body: { status: "APPROVED", message: "", activation_delivery: "SENT", mobile_last4: "6789" },
      },
    });
    renderApp(`/parent/track#receipt=${receipt}`);
    expect(await screen.findByText("وافقت المدرسة على الطلب")).toBeInTheDocument();
    expect(screen.getByText(/المنتهي بـ 6789.*افتح الرابط الموجود في الرسالة/)).toBeInTheDocument();
    expect(screen.queryByLabelText("رمز المتابعة")).toBeNull();
    const statusCall = calls.find((call) => call.url.includes("/parent/registration/status/"));
    expect(statusCall?.url).not.toContain(receipt);
    expect(statusCall?.init?.method).toBe("POST");
    expect(JSON.parse(String(statusCall?.init?.body))).toEqual({ receipt_token: receipt });
  });

  it("checks fragment activation without consuming it or exposing token in URL or storage", async () => {
    const token = "t".repeat(48);
    window.history.replaceState({}, "", `/parent/activate#token=${token}`);
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const { calls } = mockApi({
      "/auth/me/": UNAUTHENTICATED,
      "/parent/activation/check/": {
        body: {
          status: "VALID",
          school_name: "مدرسة النور",
          requires_login: false,
          account_exists: false,
        },
      },
    });
    renderApp("/parent/activate");
    expect(
      await screen.findByLabelText("كلمة المرور الجديدة"),
    ).toBeInTheDocument();
    expect(window.location.hash).toBe("");
    expect(calls.some((call) => call.url.includes(token))).toBe(false);
    expect(calls.some((call) => call.url.endsWith("/parent/activation/"))).toBe(
      false,
    );
    expect(
      JSON.parse(
        String(
          calls.find((call) => call.url.includes("/activation/check/"))?.init
            ?.body,
        ),
      ),
    ).toEqual({ token });
    expect(setItem).not.toHaveBeenCalled();
    setItem.mockRestore();
  });
  it("existing account activation requests current login and never asks to reset password", async () => {
    window.history.replaceState(
      {},
      "",
      `/parent/activate#token=${"t".repeat(48)}`,
    );
    mockApi({
      "/auth/me/": UNAUTHENTICATED,
      "/parent/activation/check/": {
        body: {
          status: "VALID",
          school_name: "مدرسة النور",
          requires_login: true,
          account_exists: true,
        },
      },
    });
    renderApp("/parent/activate");
    expect(
      await screen.findByLabelText("كلمة المرور الحالية"),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("كلمة المرور الجديدة")).toBeNull();
    expect(screen.queryByLabelText("تأكيد كلمة المرور")).toBeNull();
  });
  it("asks for the owning account login even while another user is signed in", async () => {
    window.history.replaceState({}, "", `/parent/activate#token=${"t".repeat(48)}`);
    const { calls } = mockApi({
      "/auth/me/": { body: STAFF_PARENT },
      "/parent/activation/check/": { body: { status: "VALID", school_name: "مدرسة النور", requires_login: true, account_exists: true } },
    });
    renderApp("/parent/activate");
    expect(await screen.findByLabelText("كلمة المرور الحالية")).toBeInTheDocument();
    expect(screen.queryByLabelText("كلمة المرور الجديدة")).toBeNull();
    expect(screen.queryByRole("button", { name: "ربط الابن بحسابي" })).toBeNull();
    expect(calls.some((call) => call.url.endsWith("/parent/activation/"))).toBe(false);
  });
  it("counselor staff administration exposes only explicit family publication actions", async () => {
    mockApi({
      "/auth/me/": {
        body: buildMe({
          active_school: { id: 10, name: "مدرسة النور", slug: "noor" },
          roles: ["COUNSELOR"],
          memberships: [membership(1, 10, "مدرسة النور", ["COUNSELOR"])],
        }),
      },
      "/staff/parents/publications/": {
        body: {
          items: [
            {
              id: 6,
              title: "توصية الحالة المسندة",
              body: "محتوى مصرح للأسرة",
              required_action: "",
              due_at: null,
              document: null,
              published_at: `${DATE}T05:00:00Z`,
              acknowledged_at: null,
              ack_count: 1,
              acknowledgements: [
                {
                  relation_id: 11,
                  parent_name: "ولي الأمر ••••4567",
                  acknowledged_at: `${DATE}T06:00:00Z`,
                },
              ],
            },
          ],
        },
      },
      "/counselor/cases/": { body: { count: 1, next: null, previous: null, results: [{ id: 7, student_name: "أحمد محمد", status_label: "مفتوحة", grade_name: "الأول", section_name: "2" }] } },
    });
    renderApp("/parent-management");
    expect(
      await screen.findByLabelText("البحث باسم الطالب في حالاتي"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "طلبات التسجيل" })).toBeNull();
    expect(screen.queryByRole("button", { name: "مراجعة التواصل" })).toBeNull();
    expect(screen.queryByLabelText("رقم الحالة الإرشادية المسندة")).toBeNull();
    expect(screen.queryByLabelText("رقم المستند المصرح (اختياري)")).toBeNull();
    expect(await screen.findByRole("link", { name: /أحمد محمد.*فتح متابعة الأسرة/ })).toHaveAttribute("href", "/counselor/cases/7?tab=family");
    const user = userEvent.setup();
    await user.click(await screen.findByText("تأكيدات الاطلاع: 1"));
    expect(await screen.findByText(/ولي الأمر ••••4567/)).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "تأكيدات الاطلاع" }),
    ).toBeNull();
  });
  it("lets school administrators review paginated explicit acknowledgements without changing them", async () => {
    const manager = buildMe({
      active_school: { id: 10, name: "مدرسة النور", slug: "noor" },
      roles: ["SCHOOL_MANAGER"],
      memberships: [membership(1, 10, "مدرسة النور", ["SCHOOL_MANAGER"])],
    });
    const { calls } = mockApi({
      "/auth/me/": { body: manager },
      "/staff/parents/registrations/": { body: { results: [] } },
      "/staff/parents/acknowledgements/": {
        body: {
          items: [
            {
              id: 9,
              type: "WARNING",
              student_name: "أحمد محمد",
              parent_name: "ولي الأمر ••••4567",
              acknowledged_at: `${DATE}T06:00:00Z`,
              target_id: 4,
              relation_id: 11,
              student_id: 5,
            },
          ],
          count: 26,
          next: "https://untrusted.example?page=2",
          previous: null,
        },
      },
    });
    renderApp("/parent-management");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", {
        name: "تأكيدات الاطلاع",
      }),
    );
    expect(await screen.findByRole("table")).toHaveTextContent("أحمد محمد");
    expect(screen.getByRole("table")).toHaveTextContent("ولي الأمر ••••4567");
    expect(screen.getByRole("table")).toHaveTextContent("إنذار #4");
    await user.click(screen.getByRole("button", { name: "التالي" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.url === "/api/v1/staff/parents/acknowledgements/?page=2",
        ),
      ).toBe(true),
    );
    expect(calls.some((call) => call.init?.method === "POST")).toBe(false);
    expect(calls.some((call) => call.url.includes("untrusted.example"))).toBe(
      false,
    );
  });
  it("stages custody, notifications and pickup on one child's relationship for a second reviewer", async () => {
    const manager = buildMe({
      active_school: { id: 10, name: "مدرسة النور", slug: "noor" },
      roles: ["SCHOOL_MANAGER"],
      memberships: [membership(1, 10, "مدرسة النور", ["SCHOOL_MANAGER"])],
    });
    const { calls } = mockApi({
      "/auth/me/": { body: manager },
      "/staff/parents/registrations/": { body: { results: [] } },
      "/staff/parents/relations/72/permissions/": { status: 202, body: { id: 72, status: "ACTIVE", custody_review_id: 77 } },
      "/staff/parents/relations/": { body: { results: [{
        id: 72, parent_name: "الأم", student_id: 5, student_name: "أحمد محمد",
        status: "ACTIVE", approval_revision: 4, relationship_type: "الأم",
      }] } },
    });
    renderApp("/parent-management");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "العلاقات" }));
    await user.click(await screen.findByRole("button", { name: "تعديل الصلاحيات" }));
    await user.click(screen.getByLabelText("الحضانة مثبتة لهذا الشخص"));
    await user.click(screen.getByLabelText("تعيين هذا الحساب مستلمًا لرسائل الغياب النصية"));
    await user.click(screen.getByLabelText("تخويل هذا الشخص باستلام الطالب"));
    await user.type(screen.getByLabelText("مرجع إثبات الصفة أو التخويل"), "مرجع حضانة اختباري");
    await user.type(screen.getByLabelText("آخر أربعة أرقام من هوية المستلم"), "٤٣٢١");
    await user.type(screen.getByLabelText("نتيجة التحقق وسبب التعديل"), "تم التحقق من المرجع المعتمد");
    await user.click(screen.getByRole("button", { name: "حفظ الصلاحيات" }));
    expect(await screen.findByText("أُحيل التعديل إلى تبويب مراجعة الحضانة للاعتماد الثاني")).toBeInTheDocument();
    await waitFor(() => {
      const call = calls.find(({ url }) => url.includes("/relations/72/permissions/"));
      expect(call?.init?.method).toBe("PATCH");
      expect(JSON.parse(String(call?.init?.body))).toMatchObject({
        expected_revision: 4, is_custodian: true, receive_absence_sms: true,
        receive_notifications: true, pickup_allowed: true, pickup_id_last4: "4321",
      });
    });
  });

  it("lets a second staff member confirm the documented custody policy", async () => {
    const deputy = buildMe({
      id: 244,
      active_school: { id: 10, name: "مدرسة النور", slug: "noor" },
      roles: ["VICE_PRINCIPAL"],
      memberships: [membership(1, 10, "مدرسة النور", ["VICE_PRINCIPAL"])],
    });
    const { calls } = mockApi({
      "/auth/me/": { body: deputy },
      "/staff/parents/registrations/": { body: { results: [] } },
      "/staff/parents/custody-reviews/77/decision/": { body: { id: 77, status: "APPROVED" } },
      "/staff/parents/custody-reviews/": { body: { results: [{
        id: 77, student_name: "أحمد محمد", guardian_name: "الأم", kind: "REGISTRATION", status: "PENDING",
        proposed_by_id: 245, proposed_by: "مدير المدرسة", reviewed_by: "", reviewed_at: null,
        policy: { is_custodian: true, pickup_allowed: false, authority_reference: "مرجع الحضانة" },
        verification_note: "تم التحقق من مستند الحضانة", review_note: "",
      }] } },
    });
    renderApp("/parent-management");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "مراجعة الحضانة" }));
    await user.click(await screen.findByRole("button", { name: "عرض مراجعة الحضانة" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/مرجع الحضانة/)).toBeInTheDocument();
    const approve = within(dialog).getByRole("button", { name: "اعتماد الحضانة والصلاحيات" });
    expect(approve).toBeDisabled();
    const note = within(dialog).getByLabelText("نتيجة المراجعة أو سبب إغلاقها");
    await user.type(note, "تم التحقق المستقل من القرار");
    expect(note).toHaveValue("تم التحقق المستقل من القرار");
    expect(approve).toBeEnabled();
    await user.click(approve);
    expect(await within(dialog).findByText("معتمدة")).toBeInTheDocument();
    const call = calls.find(({ url }) => url.includes("/custody-reviews/77/decision/"));
    expect(JSON.parse(String(call?.init?.body))).toEqual({ approve: true, note: "تم التحقق المستقل من القرار" });
  });

  it("school settings present registration QR and the live backend statistics", async () => {
    mockApi({
      "/auth/me/": {
        body: buildMe({
          active_school: { id: 10, name: "مدرسة النور", slug: "noor" },
          roles: ["SCHOOL_MANAGER"],
          memberships: [membership(1, 10, "مدرسة النور", ["SCHOOL_MANAGER"])],
        }),
      },
      "/staff/parents/settings/": {
        body: {
          enabled: true,
          registration_url:
            "http://localhost/parent/register/11111111-1111-4111-8111-111111111111",
          stats: { registered_parents: 7, coverage_percent: 25 },
        },
      },
    });
    renderApp("/settings?section=parents");
    expect(await screen.findByLabelText("رابط التسجيل")).toHaveValue(
      "http://localhost/parent/register/11111111-1111-4111-8111-111111111111",
    );
    expect(
      screen.getByLabelText("رمز QR لتسجيل أولياء الأمور"),
    ).toBeInTheDocument();
    expect(screen.getByText("25%")).toBeInTheDocument();
  });
  it("shows failed SMS approval and safe activation history without assuming delivery", async () => {
    const registration = {
      id: 91,
      name: "محمد الأب",
      mobile: "+966551234567",
      relationship_type: "FATHER",
      status: "PENDING",
      created_at: `${DATE}T05:00:00Z`,
    };
    const manager = buildMe({
      active_school: { id: 10, name: "مدرسة النور", slug: "noor" },
      roles: ["SCHOOL_MANAGER"],
      memberships: [membership(1, 10, "مدرسة النور", ["SCHOOL_MANAGER"])],
    });
    const approved = { ...registration, status: "APPROVED", activation_delivery: "FAILED" };
    let decided = false;
    const { calls } = mockApi({
      "/auth/me/": { body: manager },
      "/staff/parents/registrations/91/decision/": () => {
        decided = true;
        return { body: { request: approved, delivery_status: "FAILED" } };
      },
      "/staff/parents/registrations/91/": () => ({
        body: {
          request: decided ? approved : registration,
          student_match: { id: 5, full_name: "أحمد محمد" },
          sibling_candidates: [],
          existing_relations: [],
          activations: [
            {
              id: 7,
              delivery_status: "UNKNOWN",
              failure_code: "NETWORK_TIMEOUT",
              created_at: `${DATE}T05:00:00Z`,
              expires_at: `${DATE}T06:00:00Z`,
              used_at: null,
              revoked_at: null,
            },
          ],
        },
      }),
      "/staff/parents/registrations/": {
        body: { results: [registration], count: 1, next: null, previous: null },
      },
    });
    renderApp("/parent-management");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "مراجعة الطلب #91" }),
    );
    await user.click(screen.getByText("عرض سجل تسليم التفعيل"));
    expect(
      await screen.findByRole("region", { name: "سجل تسليم التفعيل" }),
    ).toHaveTextContent("نتيجة إرسال التفعيل غير مؤكدة");
    await user.selectOptions(
      screen.getByLabelText("الطالب الذي تعتمد علاقته"),
      "5",
    );
    const proof = screen.getByLabelText("توثيق التحقق من الهوية والصفة");
    await user.type(proof, "تحقق");
    await user.selectOptions(screen.getByLabelText("تسليم التفعيل"), "SMS");
    await user.click(screen.getByRole("button", { name: "اعتماد الطلب وتسليم التفعيل" }));
    expect(await screen.findByText(/وثّق التحقق من الهوية والصفة في 10 أحرف على الأقل/)).toBeVisible();
    expect(calls.filter((call) => call.url.includes("/91/decision/"))).toHaveLength(0);
    expect(screen.getByRole("dialog", { name: "طلب التسجيل #91" })).toBeVisible();
    await user.clear(proof);
    await user.type(
      screen.getByLabelText("توثيق التحقق من الهوية والصفة"),
      "تحقق حضوري من الأب والهوية",
    );
    await user.click(screen.getByRole("button", { name: "اعتماد الطلب وتسليم التفعيل" }));
    expect(
      await screen.findByText("تعذر إرسال رسالة التفعيل"),
    ).toBeInTheDocument();
    expect(screen.getByText(/لا توجد إعادة إرسال تلقائية/)).toBeInTheDocument();
    expect(screen.queryByLabelText("رابط التفعيل")).toBeNull();
    expect(screen.queryByLabelText("قرار المدرسة")).toBeNull();
    expect(
      calls.filter((call) => call.url.includes("/91/decision/")).length,
    ).toBe(1);
  });
  it("shows unknown SMS reissue as an uncertain result and never retries automatically", async () => {
    const manager = buildMe({
      active_school: { id: 10, name: "مدرسة النور", slug: "noor" },
      roles: ["SCHOOL_MANAGER"],
      memberships: [membership(1, 10, "مدرسة النور", ["SCHOOL_MANAGER"])],
    });
    const registration = {
      id: 91,
      name: "محمد الأب",
      mobile: "+966551234567",
      mobile_masked: "+9665****4567",
      relationship_type: "FATHER",
      status: "APPROVED",
      activation_delivery: "FAILED",
      created_at: `${DATE}T05:00:00Z`,
    };
    const { calls } = mockApi({
      "/auth/me/": { body: manager },
      "/staff/parents/registrations/91/activation/": {
        body: { delivery_status: "UNKNOWN" },
      },
      "/staff/parents/registrations/91/": {
        body: { request: registration, student_match: null, existing_relations: [], activations: [] },
      },
      "/staff/parents/registrations/": {
        body: { results: [registration], count: 1, next: null, previous: null },
      },
    });
    renderApp("/parent-management");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "طلبات معتمدة" }));
    await user.click(await screen.findByRole("button", { name: "متابعة التفعيل #91" }));
    await user.click(await screen.findByText("إعادة تسليم رابط التفعيل"));
    expect(screen.queryByLabelText("رقم طلب التسجيل المعتمد")).toBeNull();
    await user.type(
      screen.getByLabelText("توثيق التحقق الحديث من صاحب الصفة"),
      "تحقق حديث حضوري",
    );
    await user.click(
      screen.getByRole("button", { name: "إصدار وتسليم تفعيل جديد" }),
    );
    expect(
      await screen.findByText("نتيجة إرسال التفعيل غير مؤكدة"),
    ).toBeInTheDocument();
    expect(screen.getByText(/لا توجد إعادة إرسال تلقائية/)).toBeInTheDocument();
    expect(
      calls.filter((call) => call.url.includes("/91/activation/")).length,
    ).toBe(1);
  });
  it("changes the global account password with current credentials and clears password fields", async () => {
    const { calls } = mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/account/password/": {
        body: { message: "تم تغيير كلمة المرور" },
      },
    });
    renderApp("/parent/account");
    const user = userEvent.setup();
    await user.type(
      await screen.findByLabelText("كلمة المرور الحالية للحساب"),
      "Current-Password!",
    );
    await user.type(
      screen.getByLabelText("كلمة المرور الجديدة للحساب"),
      "Next-Password-Safe!",
    );
    await user.type(
      screen.getByLabelText("تأكيد كلمة المرور الجديدة للحساب"),
      "Next-Password-Safe!",
    );
    await user.click(screen.getByRole("button", { name: "حفظ كلمة المرور" }));
    expect(await screen.findByText("تم تغيير كلمة المرور")).toBeInTheDocument();
    expect(screen.getByLabelText("كلمة المرور الحالية للحساب")).toHaveValue("");
    expect(screen.getByLabelText("كلمة المرور الجديدة للحساب")).toHaveValue("");
    expect(
      JSON.parse(
        String(
          calls.find((call) => call.url.includes("/account/password/"))?.init
            ?.body,
        ),
      ),
    ).toEqual({
      current_password: "Current-Password!",
      new_password: "Next-Password-Safe!",
      confirm_password: "Next-Password-Safe!",
    });
  });
  it("paginates children without following arbitrary server-provided absolute URLs", async () => {
    const { calls } = mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/children/": (init) => ({
        body: {
          results: [CHILD],
          count: 40,
          next: "https://untrusted.example/?page=2",
          previous: null,
          method: init?.method,
        },
      }),
    });
    renderApp("/parent");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "التالي" }));
    await waitFor(() =>
      expect(
        calls.some((call) => call.url === "/api/v1/parent/children/?page=2"),
      ).toBe(true),
    );
    expect(calls.some((call) => call.url.includes("untrusted.example"))).toBe(
      false,
    );
  });
  it("published content requires explicit acknowledgement and never calls staff counseling APIs", async () => {
    const { calls } = mockApi({
      "/auth/me/": { body: PARENT },
      "/parent/children/11/publications/": {
        body: {
          items: [
            {
              id: 19,
              title: "توجيه للأسرة",
              body: "محتوى مصرح محدد",
              required_action: "",
              due_at: null,
              published_at: `${DATE}T05:00:00Z`,
              acknowledged_at: null,
              document: null,
            },
          ],
        },
      },
      "/parent/children/11/": { body: DETAIL },
    });
    renderApp("/parent/children/11");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "رسائل المدرسة" }));
    await screen.findByRole("heading", { name: "توجيه للأسرة" });
    expect(calls.some((call) => call.url.includes("/acknowledge/"))).toBe(
      false,
    );
    expect(
      calls.some(
        (call) =>
          call.url.includes("/counselor/") || call.url.includes("/referrals/"),
      ),
    ).toBe(false);
    await user.click(
      screen.getByRole("button", { name: "تأكيد الاطلاع على الرسالة" }),
    );
    await waitFor(() =>
      expect(
        calls.some((call) =>
          call.url.includes("/publications/19/acknowledge/"),
        ),
      ).toBe(true),
    );
  });
  it("email activation requires an explicit action and reauthentication without resetting an existing account", async () => {
    window.history.replaceState({}, "", "/parent/activate#token=" + "e".repeat(48));
    const { calls } = mockApi({
      "/auth/me/": { body: STAFF_PARENT },
      "/parent/activation/check/": { body: {
        status: "VALID", school_name: "مدرسة البريد", account_exists: true,
        requires_login: false, verifies_email: true, requires_current_password: true,
      } },
      "/parent/activation/": { body: STAFF_PARENT },
      "/parent/children/": { body: { results: [CHILD], count: 1, next: null, previous: null } },
    });
    renderApp("/parent/activate");
    const user = userEvent.setup();
    const input = await screen.findByLabelText("كلمة المرور الحالية لتوثيق البريد");
    expect(screen.getByText("مدرسة البريد")).toBeInTheDocument();
    expect(screen.queryByLabelText("كلمة المرور الجديدة")).toBeNull();
    expect(calls.some(call => call.url.endsWith("/parent/activation/"))).toBe(false);
    await user.type(input, "Existing-Safe-Password!");
    await user.click(screen.getByRole("button", { name: "ربط الابن بحسابي" }));
    await waitFor(() => expect(calls.some(call => call.url.endsWith("/parent/activation/"))).toBe(true));
    const body = JSON.parse(String(calls.find(call => call.url.endsWith("/parent/activation/"))?.init?.body));
    expect(body.current_password).toBe("Existing-Safe-Password!");
    expect(body.new_password).toBeUndefined();
    expect(body.confirm_password).toBeUndefined();
  });
  it("school activation reissue defaults to email without exposing a bearer", async () => {
    const manager = buildMe({
      ...STAFF_PARENT,
      school_parent_portal_enabled: true,
      roles: ["SCHOOL_MANAGER"],
      memberships: [membership(1, 10, "مدرسة النور", ["SCHOOL_MANAGER"])],
    });
    const requestRow = {
      id: 91,
      name: "ولي أمر مسجل",
      relationship_type: "FATHER",
      status: "APPROVED",
      created_at: `${DATE}T05:00:00Z`,
    };
    const { calls } = mockApi({
      "/auth/me/": { body: manager },
      "/staff/parents/registrations/91/activation/": { body: { delivery_status: "PENDING" } },
      "/staff/parents/registrations/91/": {
        body: { request: requestRow, student_match: null, existing_relations: [], activations: [] },
      },
      "/staff/parents/registrations/": {
        body: { results: [requestRow], count: 1, next: null, previous: null },
      },
    });
    renderApp("/parent-management");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "طلبات معتمدة" }));
    await user.click(await screen.findByRole("button", { name: "متابعة التفعيل #91" }));
    await user.click(await screen.findByText("إعادة تسليم رابط التفعيل"));
    expect(screen.getByLabelText("طريقة إعادة تسليم التفعيل")).toHaveValue("EMAIL");
    await user.type(screen.getByLabelText("توثيق التحقق الحديث من صاحب الصفة"), "تحقق حضوري موثق حديث");
    await user.click(screen.getByRole("button", { name: "إصدار وتسليم تفعيل جديد" }));
    await screen.findByText("بانتظار التسليم");
    const request = calls.find(call => call.url.includes("/91/activation/"));
    expect(JSON.parse(String(request?.init?.body)).delivery).toBe("EMAIL");
    expect(screen.queryByLabelText("رابط التفعيل")).toBeNull();
  });

});
