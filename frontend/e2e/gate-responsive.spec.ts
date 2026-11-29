import { expect, test, type Page, type Route, type TestInfo } from "@playwright/test";

// Each page uses its own API mocks for its signed-in role.
test.use({ serviceWorkers: "block" });

const TODAY = "2026-09-10";
const GUARD_ME = {
  id: 70,
  mobile: "+966550000007",
  name: "ناصر حارس البوابة",
  is_platform_admin: false,
  must_change_password: false,
  active_school: { id: 10, name: "ثانوية الأندلس", slug: "school-a", school_type: "BOYS" },
  roles: ["GATE_GUARD"],
  memberships: [{
    id: 70,
    school: { id: 10, name: "ثانوية الأندلس", slug: "school-a", school_type: "BOYS" },
    roles: ["GATE_GUARD"],
    status: "ACTIVE",
  }],
  invitations: [],
};

const PENDING = {
  id: 981,
  student: {
    id: 501,
    full_name: "عبدالرحمن محمد عبدالله القحطاني",
    student_number: "GATE-2026-100045",
  },
  leave_date: TODAY,
  leave_time: "10:35",
  grade_name: "الأول الثانوي - المسار العام",
  section_name: "2",
  recorded_by_name: "سعد الوكيل",
  recipient_name: "أحمد عبدالله القحطاني",
  recipient_relationship: "والد الطالب",
  recipient_id_last4: "4321",
  gate_release: null,
};

async function fulfillJson(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

async function installGuardApi(page: Page, state = { authorized: true, released: false }) {
  await page.clock.setFixedTime(new Date(`${TODAY}T10:37:00+03:00`));
  let releaseRequests = 0;
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.endsWith("/auth/me/")) {
      await fulfillJson(route, GUARD_ME);
      return;
    }
    if (path.endsWith("/gate/student-leaves/981/release/") && route.request().method() === "POST") {
      releaseRequests += 1;
      state.released = true;
      await fulfillJson(route, {
        ...PENDING,
        gate_release: { released_at: `${TODAY}T10:37:00+03:00`, released_by_name: GUARD_ME.name },
      }, 201);
      return;
    }
    if (path.endsWith("/gate/student-leaves/")) {
      await fulfillJson(route, {
        date: TODAY,
        summary: { total: Number(state.authorized), pending: state.authorized && !state.released ? 1 : 0, released: Number(state.released) },
        results: state.authorized ? [{
          ...PENDING,
          gate_release: state.released
            ? { released_at: `${TODAY}T10:37:00+03:00`, released_by_name: GUARD_ME.name }
            : null,
        }] : [],
      });
      return;
    }
    await fulfillJson(route, {
      code: "NOT_FOUND",
      message: "المورد المطلوب غير موجود.",
      details: {},
    }, 404);
  });
  return {
    releaseFromAnotherGate: () => { state.released = true; },
    releaseRequests: () => releaseRequests,
  };
}

async function assertNoPageOverflow(page: Page) {
  const dimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    content: document.documentElement.scrollWidth,
  }));
  expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport + 1);
}

async function screenshot(page: Page, testInfo: TestInfo, name: string, fullPage = true) {
  await page.screenshot({ path: testInfo.outputPath(name), fullPage });
}

test("gate guard phone workspace is focused, responsive, and safe", async ({ page, context }, testInfo) => {
  await installGuardApi(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/gate");

  await expect(page.getByRole("heading", { name: "خروج الطلاب" })).toBeVisible();
  await expect(page.getByTestId("gate-last-updated")).toContainText("آخر مزامنة");
  const card = page.getByTestId("gate-leave-981");
  await expect(card).toContainText(PENDING.student.full_name);
  await expect(card).toContainText(PENDING.student.student_number);
  await expect(card.getByTestId("gate-release-facts")).toContainText("سعد الوكيل");
  await assertNoPageOverflow(page);
  await screenshot(page, testInfo, "gate-guard-phone-queue.png");
  for (const width of [375, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    await assertNoPageOverflow(page);
  }

  await page.setViewportSize({ width: 360, height: 800 });
  await assertNoPageOverflow(page);
  await context.setOffline(true);
  await expect(page.getByText("غير متصل — التأكيد متوقف")).toBeVisible();
  await expect(card.getByRole("button", { name: "مراجعة بيانات الخروج" })).toBeDisabled();
  await context.setOffline(false);
  await expect(page.getByText("متصل", { exact: true })).toBeVisible();

  await card.getByRole("button", { name: "مراجعة بيانات الخروج" }).click();
  const dialog = page.getByRole("dialog", { name: `تأكيد خروج ${PENDING.student.full_name}` });
  await expect(dialog.getByTestId("gate-release-facts")).toContainText("سعد الوكيل");
  await expect(dialog).toContainText("4321");
  await expect(dialog).not.toContainText("سبب الاستئذان");
  await assertNoPageOverflow(page);
  await screenshot(page, testInfo, "gate-guard-phone-confirmation.png", false);
  await context.setOffline(true);
  await expect(dialog.getByText("توقف تسجيل الخروج")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "تم التحقق والسماح بالخروج" })).toBeDisabled();
  await context.setOffline(false);
  await dialog.getByRole("button", { name: "تم التحقق والسماح بالخروج" }).click();

  await page.getByRole("button", { name: "خرج اليوم" }).click();
  await expect(page.getByText(/سُجّل الخروج/)).toBeVisible();
  await expect(page.getByText(`بواسطة ${GUARD_ME.name}`)).toBeVisible();

  await page.getByRole("button", { name: "فتح قائمة التنقل" }).click();
  const navigation = page.locator("#mobile-navigation");
  await expect(navigation.getByRole("link", { name: "بوابة المدرسة" })).toBeVisible();
  await expect(navigation.getByRole("link")).toHaveCount(2);
  const accountLink = navigation.getByRole("link", { name: "إدارة الحساب", exact: true });
  await expect(accountLink).toBeVisible();
  await expect(accountLink).toHaveAttribute("href", "/account");
  await expect(page.getByTestId("user-roles-mobile")).toHaveText("حارس البوابة");
  await assertNoPageOverflow(page);

  await accountLink.click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByRole("heading", { name: "إدارة الحساب", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "تغيير كلمة المرور", exact: true })).toBeVisible();
  await expect(navigation).toHaveCount(0);
  await assertNoPageOverflow(page);

  await page.goto("/student-leaves");
  await expect(page).toHaveURL(/\/gate$/);
  await expect(page.getByTestId("gate-page")).toBeVisible();
});

test("gate revalidates a cached approval before enabling confirmation", async ({ page }) => {
  const api = await installGuardApi(page);
  await page.goto("/gate");
  const action = page.getByTestId("gate-leave-981").getByRole("button", { name: "مراجعة بيانات الخروج" });
  await expect(action).toBeEnabled();
  api.releaseFromAnotherGate();
  await action.click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/سُجّل الخروج/)).toBeVisible();
  await expect(dialog.getByRole("button", { name: "تم التحقق والسماح بالخروج" })).toHaveCount(0);
  expect(api.releaseRequests()).toBe(0);
});

test("the vice principal hands off to the guard and the manager sees the release", async ({ page, context }, testInfo) => {
  const state = { authorized: false, released: false };
  const reason = "موعد طبي لدى المستشفى";
  const guard = await context.newPage();
  const manager = await context.newPage();
  await installGuardApi(guard, state);

  for (const [admin, role] of [[page, "VICE_PRINCIPAL"], [manager, "SCHOOL_MANAGER"]] as const) {
    await admin.clock.setFixedTime(new Date(`${TODAY}T10:35:00+03:00`));
    const roles = [role];
    await admin.route("**/api/v1/**", async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      if (path.endsWith("/auth/me/")) {
        await fulfillJson(route, { ...GUARD_ME, roles, memberships: [{ ...GUARD_ME.memberships[0], roles }] });
        return;
      }
      if (path.endsWith("/students/")) {
        await fulfillJson(route, { count: 1, results: [{ ...PENDING.student, grade: { name: PENDING.grade_name }, section: { name: PENDING.section_name } }] });
        return;
      }
      if (path.endsWith("/student-leaves/")) {
        const row = {
          ...PENDING, weekday_label: "الخميس", status: "ACTIVE", status_label: "ساري", reason,
          gate_release: state.released ? { released_at: `${TODAY}T10:37:00+03:00`, released_by_name: GUARD_ME.name } : null,
        };
        if (route.request().method() === "POST") {
          expect(route.request().postDataJSON()).toMatchObject({ student_id: PENDING.student.id, leave_date: TODAY, reason });
          state.authorized = true;
          await fulfillJson(route, row, 201);
          return;
        }
        const pending = state.authorized && !state.released ? 1 : 0;
        const released = Number(state.released);
        const workflow = url.searchParams.get("workflow");
        const results = state.authorized && (workflow === null || workflow === (state.released ? "released" : "pending")) ? [row] : [];
        await fulfillJson(route, {
          count: results.length, next: null, previous: null, results,
          summary: { total: Number(state.authorized), active: Number(state.authorized), cancelled: 0 },
          workflow_summary: { pending, released, unconfirmed: 0, cancelled: 0 },
        });
        return;
      }
      await fulfillJson(route, { code: "NOT_FOUND", message: "المورد المطلوب غير موجود.", details: {} }, 404);
    });
  }

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/student-leaves");
  await page.getByRole("button", { name: "تسجيل استئذان" }).click();
  const form = page.getByRole("dialog");
  const studentSearch = form.getByRole("searchbox", { name: "بحث عن الطالب" });
  await expect(studentSearch).toBeFocused();
  await studentSearch.fill("عبدالرحمن");
  await form.getByTestId(`leave-pick-student-${PENDING.student.id}`).click();
  await expect(form.getByLabel("تاريخ الاستئذان")).toBeFocused();
  await form.getByLabel("سبب الاستئذان").fill(reason);
  await assertNoPageOverflow(page);
  await screenshot(page, testInfo, "leave-approval-phone.png", false);
  await form.getByRole("button", { name: "اعتماد الاستئذان" }).click();
  await expect(page.getByText("أُضيف الاستئذان إلى قائمة البوابة.", { exact: false })).toBeVisible();
  await expect(page.getByTestId(`student-leave-${PENDING.id}`)).toContainText("بانتظار الخروج");

  await guard.goto("/gate");
  await guard.getByTestId(`gate-leave-${PENDING.id}`).getByRole("button", { name: "مراجعة بيانات الخروج" }).click();
  const confirm = guard.getByRole("dialog");
  await expect(confirm).not.toContainText(reason);
  await confirm.getByRole("button", { name: "تم التحقق والسماح بالخروج" }).click();
  await expect(guard.getByText(`تم تسجيل خروج ${PENDING.student.full_name}`)).toBeVisible();

  await manager.goto("/student-leaves");
  await manager.getByRole("button", { name: /خرج من البوابة/ }).click();
  const receipt = manager.getByTestId(`student-leave-${PENDING.id}`);
  await expect(receipt).toContainText(`بواسطة ${GUARD_ME.name}`);
  await expect(receipt.getByRole("button", { name: "إلغاء الاستئذان" })).toHaveCount(0);
  for (const width of [375, 768, 1024, 1280, 1440]) {
    await manager.setViewportSize({ width, height: 850 });
    await assertNoPageOverflow(manager);
  }
  await screenshot(manager, testInfo, "leave-release-manager.png");
});
