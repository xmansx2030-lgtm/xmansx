import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { queryClient } from "@/app/queryClient";
import { buildMe, membership, mockApi } from "@/test/mockApi";
import { renderApp } from "@/test/renderApp";

function meWithRoles(roles: ("SCHOOL_MANAGER" | "VICE_PRINCIPAL")[]) {
  return buildMe({
    active_school: { id: 10, name: "ثانوية الأندلس", slug: "andalus" },
    roles,
    memberships: [membership(1, 10, "ثانوية الأندلس", roles)],
  });
}

const INACTIVE_PAGE = {
  count: 2,
  next: null,
  previous: null,
  results: [
    {
      id: 1, full_name: "خريج أول", national_id_masked: "******0001",
      same_name_other_masks: ["******7777"],
      status: "GRADUATED", exit_date: "2026-06-25", exit_reason: "",
      grade: { name: "الثالث الثانوي" }, section: { name: "1" },
    },
    {
      id: 2, full_name: "خريج ثانٍ", national_id_masked: "******0002",
      status: "GRADUATED", exit_date: "2026-06-25", exit_reason: "",
      grade: { name: "الثالث الثانوي" }, section: { name: "2" },
    },
  ],
};

describe("InactiveStudentsPage", () => {
  beforeEach(() => {
    queryClient.clear();
    document.cookie = "csrftoken=test-token";
  });

  it("manager runs full purge flow: select all → preview → type-confirm → progress", async () => {
    let purgeCompleted = false;
    mockApi({
      "/auth/me/": { body: meWithRoles(["SCHOOL_MANAGER"]) },
      "/student-purges/preview/": {
        body: {
          confirmation_token: "tok-123",
          summary: {
            students: 2, "القيود الدراسية": 2, "الملفات المخزنة": 0,
            database_records: 4,
          },
          expires_in_seconds: 600,
        },
      },
      "/student-purges/7/": () => ({
        body: {
          id: 7, status: purgeCompleted ? "COMPLETED" : "RUNNING", reason: "GRADUATED",
          total_students: 2, processed_students: purgeCompleted ? 2 : 0,
          deleted_students: purgeCompleted ? 2 : 0,
          failed_students: 0, db_records_deleted: purgeCompleted ? 4 : 0,
          storage_objects_deleted: 0, storage_objects_failed: 0,
        },
      }),
      "/student-purges/": {
        status: 202,
        body: {
          id: 7, status: "PENDING", reason: "GRADUATED", total_students: 2,
          processed_students: 0, deleted_students: 0, failed_students: 0,
          db_records_deleted: 0, storage_objects_deleted: 0, storage_objects_failed: 0,
        },
      },
      "/students/inactive/": () => ({
        body: purgeCompleted ? { ...INACTIVE_PAGE, count: 0, results: [] } : INACTIVE_PAGE,
      }),
    });

    renderApp("/students/inactive");
    const user = userEvent.setup();

    // فلتر الخريجين ثم زر الحذف السريع
    await user.click(await screen.findByRole("tab", { name: "الخريجون" }));
    await screen.findByText("خريج أول");
    await user.click(
      screen.getByRole("button", { name: /حذف جميع الخريجين المعروضين/ }),
    );

    // حوار التأكيد: ملخص خادمي + كتابة إلزامية
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("سيتم حذف بيانات 2 طالبًا نهائيًا");
    expect(screen.getByTestId("purge-summary")).toHaveTextContent("القيود الدراسية: 2");
    const confirmButton = screen.getByRole("button", { name: "حذف نهائي" });
    expect(confirmButton).toBeDisabled();
    await user.type(screen.getByTestId("purge-confirm-input"), "حذف 2 طالبًا");
    expect(confirmButton).toBeEnabled();
    await user.click(confirmButton);

    expect(await screen.findByTestId("purge-progress")).toHaveTextContent("0 / 2");
    expect(screen.getByText("خريج أول")).toBeInTheDocument();

    purgeCompleted = true;
    await act(() =>
      queryClient.refetchQueries({ predicate: (query) => query.queryKey.includes("purge-job") }),
    );
    expect(await screen.findByText("اكتمل الحذف النهائي")).toBeInTheDocument();
    expect(await screen.findByText("لا يوجد طلاب مطابقون.")).toBeInTheDocument();
    expect(screen.queryByText("خريج أول")).not.toBeInTheDocument();
  });

  it("shows later pages without carrying over selections", async () => {
    mockApi({
      "/auth/me/": { body: meWithRoles(["SCHOOL_MANAGER"]) },
      "/students/inactive/?page=1": {
        body: { ...INACTIVE_PAGE, count: 26, next: "?page=2", results: [INACTIVE_PAGE.results[0]] },
      },
      "/students/inactive/?page=2": {
        body: { ...INACTIVE_PAGE, count: 26, previous: "?page=1", results: [INACTIVE_PAGE.results[1]] },
      },
    });
    renderApp("/students/inactive");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "تحديد خريج أول ******0001" }));
    await user.click(screen.getByRole("button", { name: "التالي" }));
    expect(await screen.findByRole("checkbox", { name: "تحديد خريج ثانٍ ******0002" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "حذف المحددين نهائيًا" })).toBeDisabled();
  });

  it("retries a lost confirmation with the same token and displays the completed receipt", async () => {
    const confirmations: unknown[] = [];
    let completed = false;
    mockApi({
      "/auth/me/": { body: meWithRoles(["SCHOOL_MANAGER"]) },
      "/student-purges/preview/": {
        body: {
          confirmation_token: "test-receipt",
          summary: { students: 1, database_records: 2 },
          expires_in_seconds: 600,
        },
      },
      "/student-purges/": (init) => {
        confirmations.push(JSON.parse(String(init?.body)));
        if (confirmations.length === 1) {
          return {
            status: 503,
            body: { code: "SERVICE_UNAVAILABLE", message: "تعذر الاتصال بالخادم." },
          };
        }
        completed = true;
        return {
          status: 202,
          body: {
            id: 7, status: "COMPLETED", reason: "MANUAL_SELECTION",
            total_students: 1, processed_students: 1, deleted_students: 1,
            failed_students: 0, db_records_deleted: 2,
            storage_objects_deleted: 0, storage_objects_failed: 0,
          },
        };
      },
      "/students/inactive/": () => ({
        body: completed ? { ...INACTIVE_PAGE, count: 1, results: INACTIVE_PAGE.results.slice(1) } : INACTIVE_PAGE,
      }),
    });

    renderApp("/students/inactive");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "تحديد خريج أول ******0001" }));
    await user.click(screen.getByRole("button", { name: "حذف المحددين نهائيًا" }));
    await user.type(await screen.findByTestId("purge-confirm-input"), "حذف 1 طالبًا");
    const confirm = screen.getByRole("button", { name: "حذف نهائي" });
    act(() => {
      fireEvent.click(confirm);
      fireEvent.click(confirm);
    });

    expect(await screen.findByText("اكتمل الحذف النهائي", {}, { timeout: 2500 }))
      .toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("خريج أول")).not.toBeInTheDocument());
    expect(screen.getByText("خريج ثانٍ")).toBeInTheDocument();
    expect(confirmations).toEqual([
      { confirmation_token: "test-receipt", reason: "MANUAL_SELECTION" },
      { confirmation_token: "test-receipt", reason: "MANUAL_SELECTION" },
    ]);
  });

  it("refreshes the list when a separate purge already removed the selection", async () => {
    let removed = false;
    const message = "السجلات المحددة لم تعد موجودة في المدرسة.";
    mockApi({
      "/auth/me/": { body: meWithRoles(["SCHOOL_MANAGER"]) },
      "/student-purges/preview/": {
        body: {
          confirmation_token: "overlapping-preview",
          summary: { students: 1, database_records: 2 },
          expires_in_seconds: 600,
        },
      },
      "/student-purges/": () => {
        removed = true;
        return { status: 409, body: { code: "PURGE_SELECTION_GONE", message } };
      },
      "/students/inactive/": () => ({
        body: removed ? { ...INACTIVE_PAGE, count: 1, results: INACTIVE_PAGE.results.slice(1) } : INACTIVE_PAGE,
      }),
    });

    renderApp("/students/inactive");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "تحديد خريج أول ******0001" }));
    await user.click(screen.getByRole("button", { name: "حذف المحددين نهائيًا" }));
    await user.type(await screen.findByTestId("purge-confirm-input"), "حذف 1 طالبًا");
    await user.click(screen.getByRole("button", { name: "حذف نهائي" }));

    expect(await screen.findByText(message)).toHaveAttribute("role", "status");
    await waitFor(() => expect(screen.queryByText("خريج أول")).not.toBeInTheDocument());
    expect(screen.getByText("خريج ثانٍ")).toBeInTheDocument();
    expect(screen.queryByTestId("purge-progress")).not.toBeInTheDocument();
  });

  it("vice principal sees list without purge controls", async () => {
    mockApi({
      "/auth/me/": { body: meWithRoles(["VICE_PRINCIPAL"]) },
      "/students/inactive/": { body: INACTIVE_PAGE },
    });
    renderApp("/students/inactive");
    expect(await screen.findByText("خريج أول")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /حذف/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("missing-from-noor filter offers classification actions", async () => {
    mockApi({
      "/auth/me/": { body: meWithRoles(["SCHOOL_MANAGER"]) },
      "/students/inactive/": { body: INACTIVE_PAGE },
    });
    renderApp("/students/inactive");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("tab", { name: "سجلات لم تطابق آخر ملف نور" }),
    );
    expect(
      await screen.findByRole("button", { name: "تعيين كمنتقلين" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "تعيين كخريجين" })).toBeInTheDocument();
    // يظهر مسار الحذف بوضوح، لكنه يبقى محميًا حتى تصنيف الطالب وإغلاق قيده.
    const deleteButton = screen.getByRole("button", { name: "حذف المحددين نهائيًا" });
    expect(deleteButton).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: "تحديد خريج أول ******0001" }));
    expect(deleteButton).toBeDisabled();
    expect(screen.getByText(/يوجد اسم مطابق برقم آخر ضمن التحديد/)).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "تحديد خريج أول ******0001" }));
    await user.click(screen.getByRole("checkbox", { name: "تحديد خريج ثانٍ ******0002" }));
    expect(deleteButton).toBeEnabled();
  });

  it("opens the missing students review directly from the import result link", async () => {
    mockApi({
      "/auth/me/": { body: meWithRoles(["SCHOOL_MANAGER"]) },
      "/students/inactive/": { body: INACTIVE_PAGE },
    });
    renderApp("/students/inactive?filter=missing");
    expect(
      await screen.findByRole("heading", {
        name: "مراجعة سجلات لم تطابق آخر ملف نور",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("tab", { name: "سجلات لم تطابق آخر ملف نور" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByText("******0001")).toBeInTheDocument();
    expect(screen.getByText(/الاسم نفسه في سجل آخر/)).toHaveTextContent("******7777");
  });
});

describe("StudentsPage bulk graduation", () => {
  beforeEach(() => {
    queryClient.clear();
    document.cookie = "csrftoken=test-token";
  });

  it("manager selects students and graduates them", async () => {
    let graduated: number[] = [];
    mockApi({
      "/auth/me/": { body: meWithRoles(["SCHOOL_MANAGER"]) },
      "/students/bulk-status/": (init) => {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as {
          student_ids: number[];
        };
        graduated = parsed.student_ids;
        return { body: { updated: parsed.student_ids.length, status: "GRADUATED" } };
      },
      "/students/": {
        body: {
          count: 2, next: null, previous: null,
          results: [
            { id: 11, full_name: "طالب أ", national_id_masked: "******0011",
              student_number: null, status: "ACTIVE", guardian_name: "",
              grade: { id: 1, name: "الثالث الثانوي" }, section: { id: 1, name: "1" } },
            { id: 12, full_name: "طالب ب", national_id_masked: "******0012",
              student_number: null, status: "ACTIVE", guardian_name: "",
              grade: { id: 1, name: "الثالث الثانوي" }, section: { id: 1, name: "1" } },
          ],
        },
      },
      "/grades/": { body: [] },
      "/sections/": { body: [] },
    });

    renderApp("/students");
    const user = userEvent.setup();
    await screen.findByText("طالب أ");
    await user.click(screen.getByRole("checkbox", { name: "تحديد الكل" }));
    await user.click(screen.getByRole("button", { name: "تعيين المحددين كخريجين" }));
    await waitFor(() => expect(graduated).toEqual([11, 12]));
  });
});
