import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Page, type TestInfo } from "@playwright/test";

const PASSWORD = process.env.E2E_SEED_PASSWORD ?? "E2e-Dev-2026!pass";
const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), "fixtures");

test.describe.configure({ mode: "serial", timeout: 180_000 });

interface Meta {
  phase17_section: string;
  phase17_students: string[];
}

interface AttentionResponse {
  total: number;
  counts: Record<string, number>;
  items: unknown[];
}

function meta(): Meta {
  return JSON.parse(readFileSync(resolve(FIXTURES, "meta.json"), "utf-8")) as Meta;
}

async function api<T>(page: Page, path: string, body?: unknown) {
  return page.evaluate(async ({ path, body }) => {
    const csrf = document.cookie.split("; ").find((cookie) => cookie.startsWith("csrftoken="))?.split("=")[1];
    const response = await fetch(`/api/v1${path}`, {
      method: body === undefined ? "GET" : "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", "X-CSRFToken": csrf ?? "" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as T };
  }, { path, body });
}

async function login(page: Page, mobile: string, school?: string) {
  await page.goto("/login");
  await page.getByLabel("رقم الجوال").fill(mobile);
  await page.getByLabel("كلمة المرور", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "تسجيل الدخول" }).click();
  if (school) {
    const chooser = page.locator("li", { hasText: school }).getByRole("button", { name: "دخول" });
    await chooser.click({ timeout: 5000 }).catch(() => undefined);
    await expect(page.getByTestId("active-school-name")).toHaveText(school);
  } else {
    await expect(page).not.toHaveURL(/\/login$/);
  }
}

async function logout(page: Page) {
  const desktop = page.getByRole("button", { name: "تسجيل الخروج" });
  const mobileMenu = page.getByRole("button", { name: "فتح قائمة التنقل" });
  await expect(desktop.or(mobileMenu)).toBeVisible({ timeout: 10_000 });
  if (await desktop.isVisible()) {
    await desktop.click();
  } else {
    await mobileMenu.click();
    await page.getByRole("button", { name: "خروج" }).click();
  }
  await expect(page.getByRole("button", { name: "تسجيل الدخول" })).toBeVisible();
}

async function assertNoPageOverflow(page: Page) {
  const dimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    content: document.documentElement.scrollWidth,
  }));
  expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport + 1);
}

async function screenshot(page: Page, testInfo: TestInfo, name: string) {
  await page.screenshot({ path: testInfo.outputPath(name), fullPage: true });
}

async function sectionId(page: Page, sectionName: string): Promise<number> {
  const id = await page.evaluate(async (name) => {
    const response = await fetch("/api/v1/attendance/sections/", { credentials: "include" });
    const sections = (await response.json()) as { id: number; name: string }[];
    return sections.find((section) => section.name === name)?.id ?? 0;
  }, sectionName);
  expect(id).toBeGreaterThan(0);
  return id;
}

test("production PWA manifest, headers, service worker, and SPA fallbacks", async ({ page, request }) => {
  const manifestResponse = await request.get("/manifest.webmanifest");
  expect(manifestResponse.status()).toBe(200);
  expect(manifestResponse.headers()["content-type"]).toContain("application/manifest+json");
  const manifest = (await manifestResponse.json()) as {
    name: string;
    lang: string;
    dir: string;
    display: string;
    icons: { sizes: string; purpose?: string }[];
  };
  expect(manifest.name).toBe("منصة المواظبة والمتابعة الطلابية");
  expect(manifest).toMatchObject({ lang: "ar", dir: "rtl", display: "standalone" });
  expect(manifest.icons.some((icon) => icon.sizes === "192x192")).toBe(true);
  expect(manifest.icons.some((icon) => icon.sizes === "512x512")).toBe(true);
  expect(manifest.icons.some((icon) => icon.purpose === "maskable")).toBe(true);

  for (const path of ["/dashboard", "/students/123/attendance", "/counselor", "/platform", "/subscription"]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expect(response.headers()["content-security-policy"]).toContain("script-src 'self'");
    expect(response.headers()["permissions-policy"]).toContain("camera=(self)");
  }

  await page.goto("/");
  const registration = await page.evaluate(async () => {
    const ready = await navigator.serviceWorker.ready;
    return { scope: ready.scope, active: Boolean(ready.active) };
  });
  expect(registration.active).toBe(true);
  expect(registration.scope).toMatch(/\/$/);
});

test("teacher mobile attendance is responsive and logout cannot reopen cached data offline", async ({
  page,
  context,
}, testInfo) => {
  const m = meta();
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });

  await login(page, "0550000002", "ثانوية الأندلس");
  await page.goto("/students/import");
  await page.getByTestId("import-file-input").setInputFiles(resolve(FIXTURES, "noor-17.xlsx"));
  await page.getByRole("button", { name: "رفع الملف" }).click();
  await page.getByRole("button", { name: "بدء التحليل" }).click();
  await expect(page.getByRole("tab", { name: /جدد/ })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "متابعة إلى التأكيد" }).click();
  await page.getByRole("button", { name: "اعتماد الاستيراد" }).click();
  await expect(page.getByTestId("import-result")).toBeVisible({ timeout: 30_000 });
  await logout(page);

  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "0550000001", "ثانوية الأندلس");
  consoleErrors.length = 0;
  const id = await sectionId(page, m.phase17_section);
  await page.goto(`/attendance/section/${id}`);
  await page.getByTestId("start-attendance").click();
  const rows = page.locator('[data-testid^="roster-student-"]');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0).getByRole("button", { name: "حاضر" })).toBeVisible();
  await expect(rows.nth(0).getByRole("button", { name: "غائب" })).toBeVisible();
  await expect(rows.nth(0).getByRole("button", { name: "متأخر" })).toHaveCount(0);
  await rows.nth(0).getByRole("button", { name: "غائب" }).click();
  await page.getByTestId("submit-attendance").click();
  await expect(page.getByTestId("submitted-banner")).toBeVisible({ timeout: 20_000 });
  await assertNoPageOverflow(page);
  await screenshot(page, testInfo, "teacher-mobile.png");

  const cachedUrls = await page.evaluate(async () => {
    const urls: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      urls.push(...(await cache.keys()).map((request) => request.url));
    }
    return urls;
  });
  expect(cachedUrls.some((url) => new URL(url).pathname.startsWith("/api/"))).toBe(false);
  expect(consoleErrors).toEqual([]);

  await logout(page);
  await context.setOffline(true);
  await page.goto(`/attendance/section/${id}`);
  for (const student of m.phase17_students) {
    await expect(page.getByText(student)).not.toBeVisible();
  }
  await expect(page.getByText(/تعذر الاتصال|حدث خطأ/)).toBeVisible();
  await context.setOffline(false);
});

test("rapid school switching has no stale tenant flash", async ({ page }) => {
  const m = meta();
  await login(page, "0550000001", "ثانوية الأندلس");
  await page.goto("/");
  await page.getByRole("button", { name: /ثانوية الأندلس/ }).click();
  await page.getByRole("button", { name: /مدارس الرواد/ }).click();
  await expect(page.getByTestId("active-school-name")).toHaveText("مدارس الرواد");
  for (const student of m.phase17_students) await expect(page.getByText(student)).not.toBeVisible();

  await page.getByRole("button", { name: /مدارس الرواد/ }).click();
  await page.getByRole("button", { name: /ثانوية الأندلس/ }).click();
  await expect(page.getByTestId("active-school-name")).toHaveText("ثانوية الأندلس");
});

test("primary shell has no horizontal overflow at release viewports", async ({ page }, testInfo) => {
  await login(page, "0550000002", "ثانوية الأندلس");

  for (const viewport of [
    { width: 360, height: 800 },
    { width: 1024, height: 768 },
    { width: 1366, height: 768 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto("/dashboard");
    await expect(page.getByTestId("dashboard-page")).toBeVisible();
    await assertNoPageOverflow(page);
    await screenshot(page, testInfo, `dashboard-${viewport.width}x${viewport.height}.png`);
  }
});

test("manager workspaces stay contained and readable on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "0550000002", "ثانوية الأندلس");

  const managerRoutes = [
    "/dashboard",
    "/students",
    "/students/inactive",
    "/warnings",
    "/excuses",
    "/referrals",
    "/counselor",
    "/attendance/monitoring",
    "/attendance/analytics",
    "/morning",
    "/student-leaves",
    "/gate",
    "/attendance/qr",
    "/devices",
    "/devices/roster-sync",
    "/subscription",
    "/staff",
    "/settings",
  ];

  for (const path of managerRoutes) {
    await page.goto(path);
    await expect(page.locator("main h1").first()).toBeVisible();
    await assertNoPageOverflow(page);
  }

  await page.goto("/students");
  const firstStudent = page.getByTestId("students-table-body").locator("tr").first();
  await expect(firstStudent).toBeVisible();
  await expect(firstStudent).toHaveCSS("display", "grid");

  await page.goto("/settings");
  await expect(page.getByTestId("settings-page")).toBeVisible();
  await assertNoPageOverflow(page);
});

test("vice principal workspaces and detail views stay usable on a phone", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "0550000003", "ثانوية الأندلس");

  const vicePrincipalRoutes = [
    "/dashboard",
    "/students",
    "/students/inactive",
    "/warnings",
    "/excuses",
    "/referrals",
    "/counselor",
    "/attendance/monitoring",
    "/attendance/analytics",
    "/morning",
    "/student-leaves",
    "/gate",
    "/staff",
  ];

  for (const viewport of [
    { width: 360, height: 800 },
    { width: 390, height: 844 },
  ]) {
    // Full reloads across every workspace are an artificial request burst.
    // Space the two synthetic visits across the real account-limit window;
    // retain production throttles and exercise every route in both viewports.
    if (viewport.width === 390) await page.waitForTimeout(60_000);
    await page.setViewportSize(viewport);
    for (const path of vicePrincipalRoutes) {
      await page.goto(path);
      await expect(page.locator("main h1").first(), path).toBeVisible({ timeout: 20_000 });
      await assertNoPageOverflow(page);
    }
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/dashboard");
  await expect(page.getByText("محطة عمل الوكيل")).toBeVisible();
  await expect(page.getByTestId("school-today-status-card")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("attention-section")).toBeVisible();
  // The compact VP panel omits zero categories. Validate every displayed count
  // against the real scoped API, including the legitimately empty seed state.
  const attention = await page.evaluate(async () => {
    const response = await fetch("/api/v1/dashboard/attention/", { credentials: "include" });
    if (!response.ok) throw new Error(`Attention request failed: ${response.status}`);
    return await response.json() as AttentionResponse;
  });
  const positiveCounts = Object.entries(attention.counts).filter(([, count]) => count > 0);
  await expect(page.locator('[data-testid^="attention-count-"]')).toHaveCount(positiveCounts.length);
  for (const [key, count] of positiveCounts) {
    await expect(page.getByTestId(`attention-count-${key}`).locator("strong")).toHaveText(String(count));
  }
  if (attention.total === 0) {
    expect(attention.items).toEqual([]);
    await expect(page.getByTestId("attention-empty")).toContainText("لا يوجد ما يحتاج متابعة الآن.");
  } else {
    await expect(page.getByTestId("attention-items")).toBeVisible();
  }
  await screenshot(page, testInfo, "vice-principal-phone-dashboard-responsive.png");

  await page.goto("/students");
  const firstStudentLink = page.getByTestId("students-table-body").getByRole("link").first();
  await expect(firstStudentLink).toBeVisible();
  await firstStudentLink.click();
  await expect(page.getByTestId("student-profile-header")).toBeVisible();
  const studentId = Number(new URL(page.url()).pathname.match(/\/students\/(\d+)/)?.[1]);
  expect(studentId).toBeGreaterThan(0);
  await assertNoPageOverflow(page);
  await screenshot(page, testInfo, "vice-principal-phone-student-profile-responsive.png");
  const profileSections = page.getByRole("group", { name: "أقسام ملف الطالب" });
  await profileSections.getByRole("button", { name: "الأعذار", exact: true }).click();
  await expect(page.getByTestId("profile-excuses-list")).toHaveCSS("display", "grid");
  await assertNoPageOverflow(page);
  await screenshot(page, testInfo, "vice-principal-phone-student-excuses-responsive.png");

  // A fresh shard has no case left behind by counseling.spec.ts. Build its own
  // case through authorized referral/acknowledgement/open APIs and real users.
  const counselors = await api<{ counselors: { id: number }[] }>(page, "/referrals/counselors/");
  expect(counselors.status).toBe(200);
  const referral = await api<{ id: number }>(page, "/referrals/", {
    student_id: studentId, category: "OTHER", reason_code: "OTHER_GENERAL",
    description: "حالة صناعية مستقلة لفحص عرض الوكيل على الهاتف.",
    assigned_counselor_id: counselors.body.counselors[0].id,
  });
  expect(referral.status).toBe(201);
  await logout(page);
  await login(page, "0550000005", "ثانوية الأندلس");
  const acknowledged = await api(page, `/referrals/${referral.body.id}/acknowledge/`, {});
  expect(acknowledged.status).toBe(200);
  const opened = await api<{ id: number }>(page, `/referrals/${referral.body.id}/open-case/`, {});
  expect(opened.status).toBe(201);
  await logout(page);
  await login(page, "0550000003", "ثانوية الأندلس");
  await page.goto("/counselor");
  const firstCaseLink = page.getByTestId(`open-case-mobile-${opened.body.id}`);
  await expect(firstCaseLink).toBeVisible();
  await firstCaseLink.click();
  await expect(page.getByTestId("case-detail")).toBeVisible();
  await assertNoPageOverflow(page);
  await expect(page.getByTestId("case-metrics")).toHaveCSS("display", "grid");
  await expect(page.getByTestId("case-metrics").locator("tr").first()).toHaveCSS("display", "grid");
  await screenshot(page, testInfo, "vice-principal-phone-case-detail-responsive.png");

  await page.getByRole("button", { name: "فتح قائمة التنقل" }).click();
  await expect(page.getByTestId("user-roles-mobile")).toHaveText("الوكيل");
  await expect(page.locator("#mobile-navigation").getByTestId("additional-navigation")).toBeVisible();
  await assertNoPageOverflow(page);
});

test("platform admin workspaces and subscription flow remain usable on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "0550000016");
  await expect(page).toHaveURL(/\/platform$/);

  await expect(page.getByTestId("platform-dashboard")).toBeVisible();
  await assertNoPageOverflow(page);

  await page.getByRole("tab", { name: "المدارس", exact: true }).click();
  await expect(page.getByRole("heading", { name: "إضافة مدرسة واشتراكها" })).toBeVisible();
  await page.getByRole("button", { name: "إضافة مدرسة جديدة" }).click();
  await expect(page.getByLabel("باقة الاشتراك عند الإنشاء")).toBeVisible();
  await assertNoPageOverflow(page);
  await page.getByRole("button", { name: "إغلاق النموذج" }).click();

  const firstSchool = page.locator('button[aria-pressed="false"]').first();
  await expect(firstSchool).toBeVisible();
  await firstSchool.click();
  await expect(page.getByRole("heading", { name: "إدارة الاشتراك" })).toBeVisible();
  await expect(page.getByLabel("إجراء الاشتراك", { exact: true })).toBeVisible();
  await assertNoPageOverflow(page);

  await page.getByRole("tab", { name: "الباقات", exact: true }).click();
  await page.getByRole("button", { name: "إضافة باقة", exact: true }).click();
  await expect(page.getByRole("heading", { name: "إنشاء باقة جديدة" })).toBeVisible();
  await expect(page.getByLabel("اسم الباقة")).toBeVisible();
  await assertNoPageOverflow(page);
});

test("VP tablet, counselor tablet, manager desktop, and platform admin remain usable", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await login(page, "0550000003", "ثانوية الأندلس");
  await page.goto("/dashboard");
  await expect(page.getByTestId("dashboard-page")).toBeVisible();
  await assertNoPageOverflow(page);
  await screenshot(page, testInfo, "vice-principal-tablet.png");
  await logout(page);

  await login(page, "0550000005", "ثانوية الأندلس");
  await page.goto("/counselor");
  await expect(page.getByTestId("counselor-kpis")).toBeVisible();
  await assertNoPageOverflow(page);
  await screenshot(page, testInfo, "counselor-tablet.png");
  await logout(page);

  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page, "0550000002", "ثانوية الأندلس");
  await page.goto("/subscription");
  await expect(page.getByRole("heading", { name: "اشتراك المدرسة" })).toBeVisible();
  await screenshot(page, testInfo, "manager-desktop.png");
  await page.goto("/platform");
  await expect(page).not.toHaveURL(/\/platform$/);
  await logout(page);

  await login(page, "0550000016");
  await page.goto("/");
  await expect(page).toHaveURL(/\/platform$/);
  await expect(page.getByRole("heading", { name: "إدارة المنصة" })).toBeVisible();
  await assertNoPageOverflow(page);
  await screenshot(page, testInfo, "platform-admin-desktop.png");
  await page.getByRole("tab", { name: /^المدارس/ }).click();
  await page.getByRole("button", { name: /ثانوية الأندلس/ }).click();
  await expect(page.getByRole("heading", { name: "بيانات المدرسة والدخول" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "حساب مدير المدرسة" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "إدارة الاشتراك" })).toBeVisible();
  await assertNoPageOverflow(page);
  await screenshot(page, testInfo, "platform-school-account-management.png");
});
