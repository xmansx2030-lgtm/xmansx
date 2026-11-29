import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { queryClient } from "@/app/queryClient";
import { buildMe, membership, mockApi } from "@/test/mockApi";
import { renderApp } from "@/test/renderApp";
import type { SchoolRole } from "@/types/auth";

function schoolUser(role: SchoolRole) {
  return buildMe({
    active_school: { id: 10, name: "ثانوية الأندلس", slug: "andalus" },
    roles: [role],
    memberships: [membership(1, 10, "ثانوية الأندلس", [role])],
  });
}

describe("مهام المدرسة", () => {
  beforeEach(() => queryClient.clear());

  it("يبحث المدير عن مهمة ويفتح قسم الإعدادات المطلوب مباشرة", async () => {
    mockApi({ "/auth/me/": { body: schoolUser("SCHOOL_MANAGER") }, "/school/bell-schedules/": { body: [] } });
    renderApp("/school/tasks");
    const tasks = await screen.findByTestId("manager-tasks-page");
    expect(within(tasks).getByRole("link", { name: /استيراد الطلاب من نور/ })).toHaveAttribute("href", "/students/import");
    expect(within(tasks).getByRole("link", { name: /سجل غير النشطين/ })).toHaveAttribute("href", "/students/inactive");
    const user = userEvent.setup();
    await user.type(within(tasks).getByRole("searchbox"), "اوقات الحصص");
    expect(within(tasks).queryByRole("link", { name: /استيراد الطلاب من نور/ })).not.toBeInTheDocument();
    await user.click(within(tasks).getByRole("link", { name: /أوقات الحصص/ }));
    expect(await screen.findByRole("tab", { name: "أوقات الحصص", selected: true })).toBeInTheDocument();
  });

  it("يحجب دليل المدير عن الوكيل حتى عند فتح الرابط مباشرة", async () => {
    mockApi({ "/auth/me/": { body: schoolUser("VICE_PRINCIPAL") } });
    renderApp("/school/tasks");
    const navigation = await screen.findByRole("navigation", { name: "التنقل الرئيسي" });
    expect(within(navigation).queryByRole("link", { name: "مهام المدرسة" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("manager-tasks-page")).not.toBeInTheDocument();
  });

  it("يستعيد البحث والمجال من رابط دليل المهام", async () => {
    mockApi({ "/auth/me/": { body: schoolUser("SCHOOL_MANAGER") } });
    renderApp(`/school/tasks?group=students&q=${encodeURIComponent("المرشد المسؤول")}`);
    const tasks = within(await screen.findByTestId("manager-tasks-page"));
    const group = tasks.getByRole("group", { name: "مجالات المهام" });
    expect(tasks.getByRole("searchbox")).toHaveValue("المرشد المسؤول");
    expect(within(group).getByRole("button", { name: "السجل الطلابي والمتابعة" })).toHaveAttribute("aria-pressed", "true");
    expect(tasks.getByRole("link", { name: /مراجعة الحالات وخطط المتابعة/ })).toHaveAttribute("href", "/counselor");
    expect(tasks.queryByRole("link", { name: /استيراد الموظفين/ })).not.toBeInTheDocument();
  });
});
