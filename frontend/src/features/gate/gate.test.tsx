import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { queryClient } from "@/app/queryClient";
import { buildMe, membership, mockApi } from "@/test/mockApi";
import { renderApp } from "@/test/renderApp";

const GUARD_ME = buildMe({
  name: "ناصر الحارس",
  active_school: { id: 10, name: "ثانوية الأندلس", slug: "andalus", school_type: "BOYS" },
  roles: ["GATE_GUARD"],
  memberships: [membership(1, 10, "ثانوية الأندلس", ["GATE_GUARD"])],
});

const DEPUTY_ME = buildMe({
  name: "سعد الوكيل",
  active_school: GUARD_ME.active_school,
  roles: ["VICE_PRINCIPAL"],
  memberships: [membership(2, 10, "ثانوية الأندلس", ["VICE_PRINCIPAL"])],
});

const PENDING = {
  id: 81,
  student: { id: 5, full_name: "محمد أحمد", student_number: "1001" },
  leave_date: "2026-09-09",
  leave_time: "10:35",
  grade_name: "الأول الثانوي",
  section_name: "2",
  recorded_by_name: "سعد الوكيل",
  recipient_name: "أحمد عبدالله",
  recipient_relationship: "والد",
  recipient_id_last4: "4321",
  gate_release: null,
};

describe("GatePage", () => {
  beforeEach(() => {
    queryClient.clear();
    document.cookie = "csrftoken=test-token";
  });

  it.each([
    { role: "gate guard", user: GUARD_ME, canManageLeaves: false },
    { role: "deputy", user: DEPUTY_ME, canManageLeaves: true },
  ])("shows the shared queue and confirms a release as $role", async ({ user: me, canManageLeaves }) => {
    const completed = {
      ...PENDING,
      gate_release: {
        released_at: "2026-09-09T10:37:00+03:00",
        released_by_name: me.name,
      },
    };
    let released = false;
    const api = mockApi({
      "/auth/me/": { body: me },
      "/gate/student-leaves/81/release/": () => {
        released = true;
        return { status: 201, body: completed };
      },
      "/gate/student-leaves/": () => ({
        body: {
          date: PENDING.leave_date,
          summary: { total: 1, pending: released ? 0 : 1, released: released ? 1 : 0 },
          results: [released ? completed : PENDING],
        },
      }),
    });
    renderApp("/gate");
    const user = userEvent.setup();

    expect(await screen.findByRole("heading", { name: "خروج الطلاب" })).toBeInTheDocument();
    const card = await screen.findByTestId("gate-leave-81");
    expect(card).toHaveTextContent("محمد أحمد");
    expect(card).toHaveTextContent("1001");
    expect(card).toHaveTextContent("الأول الثانوي · فصل 2");
    expect(card).toHaveTextContent("أحمد عبدالله");
    expect(card).not.toHaveTextContent("4321");
    expect(screen.queryByText("موعد طبي لدى المستشفى")).not.toBeInTheDocument();
    const administrativeLink = within(screen.getByTestId("gate-page")).queryByRole("link", { name: "سجل الاستئذانات" });
    if (canManageLeaves) {
      expect(administrativeLink).toHaveAttribute("href", "/student-leaves");
    } else {
      expect(administrativeLink).not.toBeInTheDocument();
    }

    await user.click(within(card).getByRole("button", { name: "مراجعة بيانات الخروج" }));
    const dialog = await screen.findByRole("dialog", { name: "تأكيد خروج محمد أحمد" });
    expect(within(dialog).getByTestId("gate-release-facts")).toHaveTextContent("١٠:٣٥ ص");
    expect(within(dialog).getByTestId("gate-release-facts")).toHaveTextContent("سعد الوكيل");
    expect(await within(dialog).findByText("أحمد عبدالله")).toBeInTheDocument();
    expect(within(dialog).getByText("4321")).toBeInTheDocument();
    const confirm = within(dialog).getByRole("button", { name: "تم التحقق والسماح بالخروج" });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);

    await screen.findByText("تم تسجيل خروج محمد أحمد");
    expect(api.calls.filter(
      (call) => call.url.includes("/gate/student-leaves/81/release/") && call.init?.method === "POST",
    )).toHaveLength(1);
    expect(screen.queryByTestId("gate-leave-81")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "عرض سجل الخروج" }));
    const releasedCard = await screen.findByTestId("gate-leave-81");
    expect(releasedCard).toHaveTextContent("خرج من البوابة");
    expect(releasedCard).toHaveTextContent(me.name);
  });

  it("requires the managed recipient's identity digits before confirming release", async () => {
    const managed = { ...PENDING, pickup_verification_required: true, pickup_available: true, recipient_id_last4: "" };
    const api = mockApi({
      "/auth/me/": { body: GUARD_ME },
      "/gate/student-leaves/81/release/": { status: 201, body: {
        ...managed, gate_release: { released_at: "2026-09-09T10:37:00+03:00", released_by_name: GUARD_ME.name },
      } },
      "/gate/student-leaves/": { body: { date: PENDING.leave_date, summary: { total: 1, pending: 1, released: 0 }, results: [managed] } },
    });
    renderApp("/gate");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "مراجعة بيانات الخروج" }));
    const dialog = await screen.findByRole("dialog");
    const input = await within(dialog).findByLabelText("آخر أربعة أرقام من هوية المستلم الحاضر");
    const confirm = within(dialog).getByRole("button", { name: "تم التحقق والسماح بالخروج" });
    expect(confirm).toBeDisabled();
    await user.type(input, "٤٣٢١");
    await user.click(confirm);
    await waitFor(() => expect(api.calls.find(({ url }) => url.includes("/release/"))?.init?.body).toBe(JSON.stringify({ recipient_id_last4: "4321" })));
  });

  it("announces an approved leave on refresh and opens it even while searching", async () => {
    let approved = false;
    let read = false;
    function queue(searching: boolean) {
      const rows = approved && !searching ? [PENDING] : [];
      return {
        body: {
          date: PENDING.leave_date,
          summary: { total: rows.length, pending: rows.length, released: 0 },
          results: rows,
          unread_notifications: approved && !read ? [{ leave_id: 81, student_name: "محمد أحمد" }] : [],
        },
      };
    }
    const api = mockApi({
      "/auth/me/": { body: GUARD_ME },
      "/gate/student-leaves/81/notification/read/": () => {
        read = true;
        return { status: 204, body: undefined };
      },
      "/gate/student-leaves/?search=": () => queue(true),
      "/gate/student-leaves/": () => queue(false),
    });
    renderApp("/gate");
    const user = userEvent.setup();
    const search = await screen.findByRole("searchbox");
    await user.type(search, "اسم آخر");
    await screen.findByText("لا توجد نتائج في هذه القائمة");
    expect(screen.queryByText("استئذان جديد معتمد")).not.toBeInTheDocument();

    approved = true;
    await user.click(screen.getByRole("button", { name: "تحديث القائمة" }));
    const notification = await screen.findByRole("button", { name: "عرض استئذان محمد أحمد" });
    expect(screen.getByText("استئذان جديد معتمد")).toBeInTheDocument();
    expect(screen.queryByTestId("gate-leave-81")).not.toBeInTheDocument();
    await user.click(notification);

    expect(search).toHaveValue("");
    await waitFor(() => expect(screen.getByTestId("gate-leave-81")).toHaveFocus());
    await waitFor(() => expect(screen.queryByText("استئذان جديد معتمد")).not.toBeInTheDocument());
    expect(api.calls.filter((call) => call.url.includes("/notification/read/") && call.init?.method === "POST")).toHaveLength(1);
  });

  it("redirects a guard away from the administrative leave screen", async () => {
    mockApi({
      "/auth/me/": { body: GUARD_ME },
      "/gate/student-leaves/": {
        body: {
          date: "2026-09-09",
          summary: { total: 0, pending: 0, released: 0 },
          results: [],
        },
      },
    });
    renderApp("/student-leaves");

    expect(await screen.findByTestId("gate-page")).toBeInTheDocument();
    expect(screen.queryByTestId("student-leaves-page")).not.toBeInTheDocument();
  });

  it("requires a fresh review and blocks a leave cancelled after the queue was loaded", async () => {
    let cancelled = false;
    const api = mockApi({
      "/auth/me/": { body: GUARD_ME },
      "/gate/student-leaves/": () => ({
        body: {
          date: PENDING.leave_date,
          summary: { total: cancelled ? 0 : 1, pending: cancelled ? 0 : 1, released: 0 },
          results: cancelled ? [] : [PENDING],
        },
      }),
    });
    renderApp("/gate");
    const review = await screen.findByRole("button", { name: "مراجعة بيانات الخروج" });
    cancelled = true;
    await userEvent.setup().click(review);

    const dialog = within(await screen.findByRole("dialog"));
    expect(await dialog.findByText("لم يعد الاستئذان متاحًا للتأكيد")).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "تم التحقق والسماح بالخروج" })).toBeDisabled();
    expect(dialog.queryByText("4321")).not.toBeInTheDocument();
    expect(api.calls.some((call) => call.init?.method === "POST")).toBe(false);
  });
});
