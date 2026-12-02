import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { queryClient } from "@/app/queryClient";
import type { ClassRegister } from "@/features/attendance/api";
import { mockBrowserStorage } from "@/test/browserStorage";
import { buildMe, membership, mockApi } from "@/test/mockApi";
import { renderApp } from "@/test/renderApp";

const DATE = "2026-12-01";
const VERSION = "2026-12-01T08:45:00.123456+03:00";
const URL = "/attendance/register/sections/3/";
const SCHOOL = { id: 10, name: "مدرسة التجربة", slug: "qa" };
const SECTION = { id: 3, name: "ب", grade_name: "الثاني المتوسط", department: "" };
const classRoster = [
  { id: 11, full_name: "أحمد محمد", absences: { "1": "ABSENT" as const } },
  { id: 12, full_name: "خالد علي", absences: { "2": "EXCUSED" as const } },
  { id: 13, full_name: "عمر سعد", absences: {} },
];
const register: ClassRegister = {
  date: DATE, today: DATE, school_name: SCHOOL.name, section: SECTION, schedule_status: "SCHEDULED",
  periods: [
    { sequence: 1, name: "الحصة الأولى", start_time: "07:00", end_time: "07:45", status: "SUBMITTED", session_id: 42, session_updated_at: VERSION, can_prepare: false },
    { sequence: 2, name: "الحصة الثانية", start_time: "08:00", end_time: "08:45", status: "SUBMITTED", session_id: 43, session_updated_at: VERSION, can_prepare: false },
    { sequence: 3, name: "الحصة الثالثة", start_time: "09:00", end_time: "09:45", status: "IN_PROGRESS", session_id: null, session_updated_at: null, can_prepare: true },
    { sequence: 4, name: "الحصة الرابعة", start_time: "10:00", end_time: "10:45", status: "UPCOMING", session_id: null, session_updated_at: null, can_prepare: false },
  ],
  students: classRoster,
};

const commonMocks = {
  "/auth/me/": { body: buildMe({ active_school: SCHOOL, roles: ["SCHOOL_MANAGER"], memberships: [membership(1, 10, SCHOOL.name, ["SCHOOL_MANAGER"])] }) },
  "/sections/?include_inactive=1": { body: [{ id: 3, name: "ب", code: "b", department: "", is_active: true, grade: { id: 1, name: SECTION.grade_name, is_active: true } }] },
};

describe("class attendance register", () => {
  beforeEach(() => {
    queryClient.clear();
    mockBrowserStorage();
    document.cookie = "csrftoken=test-token";
  });

  it("filters student rows and periods, and prints the full class unless selected periods are requested", async () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    mockApi({ ...commonMocks, [URL]: { body: register } });
    renderApp(`/attendance/register?section=3&date=${DATE}`);
    const table = await screen.findByRole("table");
    expect(within(table).getByText("غياب بعذر")).toBeInTheDocument();
    expect(within(table).getByRole("link", { name: "استكمال التحضير" })).toHaveAttribute("href", `/attendance/section/3?date=${DATE}&period=3`);
    expect(within(table).queryByRole("button", { name: /الحصة الرابعة/ })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "الحصة الأولى" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "عرض الغياب فقط" }));
    expect(within(table).getByText("أحمد محمد")).toBeInTheDocument();
    expect(within(table).queryByText("خالد علي")).not.toBeInTheDocument();
    expect(within(table).queryByRole("columnheader", { name: /الحصة الثانية/ })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "معاينة الطباعة" }));
    const printable = screen.getByRole("article");
    expect(within(printable).getByText("التحضير غير مكتمل")).toBeInTheDocument();
    expect(within(printable).getByText("خالد علي")).toBeInTheDocument();
    expect(within(printable).getByRole("columnheader", { name: /الحصة الثانية/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: "طباعة الحصص المحددة فقط" }));
    expect(within(printable).queryByRole("columnheader", { name: /الحصة الثانية/ })).not.toBeInTheDocument();
    expect(within(printable).getByText("خالد علي")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "طباعة سجل الفصل" }));
    expect(print).toHaveBeenCalledOnce();
    print.mockRestore();
  });

  it("corrects a saved cell in place with reason and concurrency version", async () => {
    let corrected = false;
    mockApi({
      ...commonMocks,
      [URL]: () => ({ body: { ...register, students: corrected ? [{ ...classRoster[0], absences: {} }, ...classRoster.slice(1)] : classRoster } }),
      "/attendance/sessions/42/students/11/": (init) => {
        expect(init?.method).toBe("PATCH");
        expect(JSON.parse(String(init?.body))).toEqual({ status: "PRESENT", reason: "مراجعة السجل", expected_updated_at: VERSION });
        corrected = true;
        return { body: { student_id: 11, session_id: 42, status: "PRESENT" } };
      },
    });
    renderApp(`/attendance/register?section=3&date=${DATE}`);
    await userEvent.click(await screen.findByRole("button", { name: "تصحيح حضور أحمد محمد، الحصة الأولى، غائب" }));
    const dialog = screen.getByRole("dialog", { name: "تصحيح حضور الحصة" });
    expect(within(dialog).getByRole("button", { name: "حفظ التصحيح" })).toBeDisabled();
    await userEvent.type(within(dialog).getByRole("textbox", { name: "سبب التصحيح (مطلوب)" }), "مراجعة السجل");
    await userEvent.click(within(dialog).getByRole("button", { name: "حفظ التصحيح" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "تصحيح حضور أحمد محمد، الحصة الأولى، حاضر" })).toBeInTheDocument();
    expect(screen.getByText("تم حفظ تصحيح حضور أحمد محمد في الحصة الأولى.")).toBeInTheDocument();
  });
});
