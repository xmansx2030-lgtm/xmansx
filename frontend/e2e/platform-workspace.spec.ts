import { expect, test, type APIResponse, type Page, type TestInfo } from "@playwright/test";

const password = process.env.PLATFORM_E2E_PASSWORD;
const ownerMobile = "0550000016";

test.skip(!password, "Set PLATFORM_E2E_PASSWORD to the password used to seed the isolated development database.");

test.beforeEach(async ({ baseURL }) => {
  if (!baseURL || !["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseURL).hostname)) {
    throw new Error("Platform administration writes require an isolated localhost test instance.");
  }
});

function writeResponse(page: Page, path: string | RegExp, method = "POST") {
  return page.waitForResponse((response) => {
    const pathname = new URL(response.url()).pathname;
    return (typeof path === "string" ? pathname === path : path.test(pathname)) && response.request().method() === method;
  });
}

async function signIn(page: Page, mobile: string, credential = password!) {
  await page.goto("/login");
  await page.getByLabel("رقم الجوال", { exact: true }).fill(mobile);
  await page.getByLabel("كلمة المرور", { exact: true }).fill(credential);
  const login = writeResponse(page, "/api/v1/auth/login/");
  await page.getByRole("button", { name: "تسجيل الدخول", exact: true }).click();
  expect((await login).status()).toBe(200);
}

async function csrf(page: Page) {
  const token = (await page.context().cookies()).find((cookie) => cookie.name === "csrftoken")?.value;
  expect(token).toBeTruthy();
  return { "X-CSRFToken": token! };
}

async function expectPlatformDenied(response: APIResponse) {
  expect(response.status()).toBe(403);
  expect((await response.json()).code).toBe("PERMISSION_DENIED");
}

async function verifyLayout(page: Page, tabName: string, info: TestInfo) {
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  for (const width of [375, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.getByRole("tab", { name: tabName, exact: true })).toHaveAttribute("aria-selected", "true");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (width === 375 || width === 1440) {
      await info.attach(`${tabName} ${width}px`, { body: await page.screenshot(), contentType: "image/png" });
    }
  }
}

test("platform owner manages a school, a plan and the subscription lifecycle", async ({ page }, info) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const stamp = Date.now().toString();
  const planName = `باقة اختبار ${stamp.slice(-6)}`;
  const schoolName = `مدرسة إدارة المنصة ${stamp.slice(-6)}`;
  const updatedName = `${schoolName} المحدثة`;

  await signIn(page, ownerMobile);
  await expect(page).toHaveURL(/\/platform$/);
  await expect(page.getByTestId("platform-dashboard")).toBeVisible();
  const dashboardTab = page.getByRole("tab", { name: "لوحة المؤشرات", exact: true });
  await dashboardTab.focus();
  await page.keyboard.press("End");
  await expect(page.getByRole("tab", { name: "التقويم الرسمي", exact: true })).toBeFocused();
  await page.keyboard.press("Home");
  await expect(dashboardTab).toBeFocused();

  await page.getByRole("tab", { name: "الباقات", exact: true }).click();
  await page.getByRole("button", { name: "إضافة باقة", exact: true }).click();
  await page.getByLabel("رمز الباقة").fill(`QA${stamp}`);
  await page.getByLabel("اسم الباقة").fill(planName);
  await page.getByLabel(/^سعر الباقة/).fill("125.00");
  await page.getByLabel("قيمة مدة الباقة").fill("3");
  await page.getByLabel("وحدة مدة الباقة").selectOption("MONTHS");
  const planWrite = writeResponse(page, "/api/v1/platform/plans/");
  await page.getByRole("button", { name: "إنشاء باقة", exact: true }).click();
  const plan = await planWrite;
  expect(plan.status()).toBe(201);
  const { id: planId } = await plan.json();
  await expect(page.getByRole("heading", { name: planName })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("tab", { name: "الباقات", exact: true })).toHaveAttribute("aria-selected", "true");

  await page.getByRole("tab", { name: "المدارس", exact: true }).click();
  await page.getByRole("button", { name: "إضافة مدرسة جديدة" }).click();
  await page.getByLabel("اسم المدرسة", { exact: true }).fill(schoolName);
  await page.getByLabel("نوع المدرسة الجديدة").selectOption("GIRLS");
  await page.getByLabel("اسم المديرة", { exact: true }).fill("مديرة اختبار المنصة");
  await page.getByLabel("جوال المديرة", { exact: true }).fill(`05571${stamp.slice(-5)}`);
  await page.getByLabel("باقة الاشتراك عند الإنشاء").selectOption(String(planId));
  await page.getByLabel("نوع الاشتراك عند الإنشاء").selectOption("ACTIVE");
  const creation = writeResponse(page, "/api/v1/platform/schools/");
  await page.getByRole("button", { name: "إنشاء المدرسة والاشتراك", exact: true }).click();
  const school = await creation;
  expect(school.status()).toBe(201);
  const { id: schoolId } = await school.json();
  await expect(page.getByRole("heading", { name: schoolName, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "إخفاء", exact: true }).click();
  const subscription = page.getByTestId("platform-school-subscription");
  await expect(subscription.getByText(planName, { exact: true })).toBeVisible();
  await expect(subscription.getByText("نشط", { exact: true })).toBeVisible();
  await expect(page.getByText("مديرة اختبار المنصة", { exact: true }).last()).toBeVisible();
  await verifyLayout(page, "المدارس", info);

  await page.getByLabel("اسم المدرسة المسجلة").fill(updatedName);
  const update = writeResponse(page, `/api/v1/platform/schools/${schoolId}/`, "PATCH");
  await page.getByRole("button", { name: "حفظ بيانات المدرسة" }).click();
  expect((await update).status()).toBe(200);
  await expect(page.getByRole("heading", { name: updatedName, exact: true })).toBeVisible();

  const initialEndsAt = (await (await page.request.get(`/api/v1/platform/schools/${schoolId}/`)).json()).subscription.ends_at;
  await subscription.getByLabel("إجراء الاشتراك").selectOption("extend");
  await subscription.getByLabel("المدة", { exact: true }).fill("14");
  const extension = writeResponse(page, `/api/v1/platform/schools/${schoolId}/subscription/extend/`);
  await subscription.getByRole("button", { name: "تمديد الاشتراك", exact: true }).click();
  const extended = await extension;
  expect(extended.status()).toBe(200);
  expect(Date.parse((await extended.json()).ends_at)).toBeGreaterThan(Date.parse(initialEndsAt));
  await expect(subscription.getByText(/تم التمديد حتى/)).toBeVisible();

  await subscription.getByText("إجراءات متقدمة", { exact: true }).click();
  await subscription.getByRole("button", { name: "إيقاف", exact: true }).click();
  await expect(subscription.getByRole("button", { name: "تأكيد الإجراء" })).toBeDisabled();
  const reason = "توثيق إيقاف اشتراك المدرسة في بيئة الاختبار";
  await subscription.getByLabel("سبب إجراء الاشتراك").fill(reason);
  const suspension = writeResponse(page, `/api/v1/platform/schools/${schoolId}/subscription/suspend/`);
  await subscription.getByRole("button", { name: "تأكيد الإجراء" }).click();
  const suspended = await suspension;
  expect(suspended.status()).toBe(200);
  expect((await suspended.json()).subscription).toMatchObject({ status: "SUSPENDED", access_mode: "BLOCKED" });
  await expect(subscription.getByText("موقوف", { exact: true })).toBeVisible();
  await expect(page.getByText(reason, { exact: true })).toBeVisible();
  const reactivation = writeResponse(page, `/api/v1/platform/schools/${schoolId}/subscription/reactivate/`);
  await subscription.getByRole("button", { name: "إعادة تفعيل الاشتراك", exact: true }).click();
  expect((await reactivation).status()).toBe(200);
  await expect(subscription.getByText("نشط", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "العودة إلى المدارس" }).click();
  const search = page.getByRole("searchbox", { name: "بحث في المدارس" });
  await expect(search).toBeFocused();
  await search.fill(updatedName);
  await page.getByRole("button", { name: new RegExp(updatedName) }).click();
  await expect(page.getByRole("heading", { name: updatedName, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "العودة إلى المدارس" }).click();
  await page.getByRole("button", { name: "مسح البحث والفلاتر" }).click();
  await expect(search).toHaveValue("");
  expect(errors).toEqual([]);
});

test("platform roles control visible actions and enforce the same boundary on the server", async ({ page, browser, baseURL }, info) => {
  test.setTimeout(120_000);
  const stamp = Date.now().toString();
  const employeeName = `موظف صلاحيات تجريبي ${stamp.slice(-6)}`;
  const mobile = `05572${stamp.slice(-5)}`;
  await signIn(page, ownerMobile);
  await page.getByRole("tab", { name: "فريق المنصة", exact: true }).click();
  const ownerCard = page.getByRole("article").filter({ hasText: "حساب محمي" });
  await expect(ownerCard.getByRole("button", { name: "إيقاف الوصول" })).toHaveCount(0);
  await page.getByRole("button", { name: "إضافة موظف", exact: true }).click();
  await page.getByLabel("الاسم الكامل").fill(employeeName);
  await page.getByLabel("رقم الجوال", { exact: true }).fill(mobile);
  await page.getByLabel("الدور الوظيفي").selectOption("AUDITOR");
  const capabilityPreview = page.getByRole("region", { name: "صلاحيات الدور المحدد" });
  await expect(capabilityPreview.getByText("عرض المدارس", { exact: true })).toBeVisible();
  await expect(capabilityPreview.getByText("إدارة المدارس", { exact: true })).toHaveCount(0);
  const create = writeResponse(page, "/api/v1/platform/team/");
  await page.getByRole("button", { name: "إنشاء حساب الموظف" }).click();
  const response = await create;
  expect(response.status()).toBe(201);
  const created = await response.json();
  const temporaryPassword: string = created.temporary_password;
  expect(Boolean(temporaryPassword)).toBe(true);
  await page.getByRole("button", { name: "فهمت، إخفاء كلمة المرور" }).click();
  const employee = page.getByRole("article").filter({ has: page.getByRole("heading", { name: employeeName, exact: true }) });
  await expect(employee.getByText("مراجع", { exact: true })).toBeVisible();
  await page.getByRole("searchbox", { name: "بحث في فريق المنصة" }).fill(employeeName);
  await expect(employee).toBeVisible();
  await verifyLayout(page, "فريق المنصة", info);

  const staffContext = await browser.newContext({ baseURL });
  const staff = await staffContext.newPage();
  try {
    await signIn(staff, mobile, temporaryPassword);
    await expect(staff).toHaveURL(/\/change-password$/);
    const newPassword = "Platform-Auditor-QA!2026";
    await staff.getByLabel("كلمة المرور الحالية", { exact: true }).fill(temporaryPassword);
    await staff.getByLabel("كلمة المرور الجديدة", { exact: true }).fill(newPassword);
    await staff.getByLabel("تأكيد كلمة المرور", { exact: true }).fill(newPassword);
    await staff.locator('button[type="submit"]').click();
    await expect(staff).toHaveURL(/\/platform$/);
    await staff.getByRole("tab", { name: "المدارس", exact: true }).click();
    await expect(staff.getByRole("button", { name: "إضافة مدرسة جديدة" })).toHaveCount(0);
    const schoolResponse = await staff.request.get("/api/v1/platform/schools/");
    expect(schoolResponse.status()).toBe(200);
    const schoolId = (await schoolResponse.json()).results[0].id;
    const headers = await csrf(staff);
    await expectPlatformDenied(await staff.request.patch(`/api/v1/platform/schools/${schoolId}/`, { headers, data: { name: "طلب اختبار مرفوض" } }));
    await expectPlatformDenied(await staff.request.post(`/api/v1/platform/schools/${schoolId}/subscription/extend/`, { headers, data: { days: 3 } }));
    const teamResponse = await staff.request.get("/api/v1/platform/team/");
    expect(teamResponse.status()).toBe(200);
    const userId = (await teamResponse.json()).members.find((member: { name: string }) => member.name === employeeName).user_id;
    await expectPlatformDenied(await staff.request.patch(`/api/v1/platform/team/${userId}/`, { headers, data: { role: "BILLING" } }));

    await employee.getByRole("button", { name: "تعديل", exact: true }).click();
    await employee.getByRole("combobox", { name: "الدور", exact: true }).selectOption("BILLING");
    await expect(employee.getByRole("region", { name: "صلاحيات الدور المحدد" }).getByText("الاشتراكات", { exact: true })).toBeVisible();
    await employee.getByRole("button", { name: "حفظ التعديلات" }).click();
    await expect(employee.getByRole("button", { name: "تعديل", exact: true })).toBeVisible();
    await expect(employee.getByText("الاشتراكات والفوترة", { exact: true })).toBeVisible();
    await staff.reload();
    await expect(staff.getByRole("tab", { name: "فريق المنصة", exact: true })).toHaveCount(0);
    await staff.getByRole("tab", { name: "الباقات", exact: true }).click();
    await expect(staff.getByRole("button", { name: "إضافة باقة", exact: true })).toBeVisible();
    await expectPlatformDenied(await staff.request.get("/api/v1/platform/team/"));

    await employee.getByRole("button", { name: "إيقاف الوصول", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: new RegExp(employeeName) });
    await dialog.getByRole("button", { name: "تأكيد إيقاف الوصول" }).click();
    await expect(employee.getByText("تم إيقاف وصول الموظف.", { exact: true })).toBeVisible();
    await expectPlatformDenied(await staff.request.get("/api/v1/platform/schools/"));

    await employee.getByRole("button", { name: "إعادة التفعيل", exact: true }).click();
    await dialog.getByRole("button", { name: "تأكيد إعادة التفعيل" }).click();
    await expect(employee.getByText("تمت إعادة تفعيل وصول الموظف.", { exact: true })).toBeVisible();
    await staffContext.clearCookies();
    await signIn(staff, mobile, newPassword);
    await expect(staff).toHaveURL(/\/platform$/);
  } finally {
    await staffContext.close();
  }
});

test("platform navigation keeps filtered links and excludes school-only accounts", async ({ page, browser, baseURL }) => {
  await signIn(page, ownerMobile);
  await page.getByRole("button", { name: "عرض المدارس التي تنتهي اشتراكاتها قريبًا" }).click();
  await expect(page).toHaveURL(/tab=schools&expires=soon$/);
  await page.reload();
  await expect(page.getByRole("checkbox", { name: "تنتهي قريبًا" })).toBeChecked();
  await page.getByRole("button", { name: "مسح البحث والفلاتر" }).click();
  await expect(page).toHaveURL(/tab=schools$/);
  await page.reload();
  await expect(page.getByRole("checkbox", { name: "تنتهي قريبًا" })).not.toBeChecked();

  await page.getByRole("tab", { name: "التقويم الرسمي", exact: true }).click();
  await expect(page.getByRole("heading", { name: "مزامنة التقويم الرسمي" })).toBeVisible();
  await expect(page.getByRole("button", { name: "مزامنة من الوزارة الآن", exact: true })).toBeEnabled();
  await page.getByRole("tab", { name: "حسابي", exact: true }).click();
  const account = page.getByTestId("platform-account-panel");
  await expect(account.getByText("نطاق الوصول", { exact: true })).toBeVisible();
  await expect(account.getByRole("heading", { name: "الأمان وكلمة المرور" })).toBeVisible();

  const schoolContext = await browser.newContext({ baseURL });
  try {
    const schoolUser = await schoolContext.newPage();
    await signIn(schoolUser, "0550000002");
    await expectPlatformDenied(await schoolUser.request.get("/api/v1/platform/overview/"));
    await schoolUser.goto("/platform?tab=team");
    await expect(schoolUser).not.toHaveURL(/\/platform(?:\?|$)/);
    await expect(schoolUser.getByRole("heading", { name: "إدارة المنصة" })).toHaveCount(0);
  } finally {
    await schoolContext.close();
  }
});
