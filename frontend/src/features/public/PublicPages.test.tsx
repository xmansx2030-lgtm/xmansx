import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { queryClient } from "@/app/queryClient";
import { renderApp } from "@/test/renderApp";
import { buildMe, membership, mockApi, UNAUTHENTICATED } from "@/test/mockApi";

const PLAN = {
  id: 7,
  code: "launch",
  name: "باقة الانطلاقة",
  description: "تشغيل متكامل للمدارس",
  billing_period: "ANNUAL",
  price_amount: "990.00",
  currency: "SAR",
  duration_value: 3,
  duration_unit: "MONTHS" as const,
  trial_days: 21,
  can_self_register: true,
  one_time_per_school: false,
  entitlements: { MAX_STUDENTS: 500, MAX_STAFF: 50, MAX_DEVICES: 2 },
};

const FREE_PLAN = {
  ...PLAN,
  id: 8,
  name: "الباقة المجانية",
  price_amount: "0.00",
  trial_days: 0,
  one_time_per_school: true,
};

const CONTACT_PLAN = {
  ...PLAN,
  id: 9,
  code: "enterprise",
  name: "باقة المؤسسات",
  price_amount: "2490.00",
  trial_days: 0,
  can_self_register: false,
};

describe("Public landing and school registration", () => {
  beforeEach(() => {
    queryClient.clear();
    document.cookie = "csrftoken=test-token";
  });

  it("shows the right starting point for each visitor and renders published plans", async () => {
    mockApi({
      "/auth/me/": UNAUTHENTICATED,
      "/auth/registration/plans/": { body: [PLAN] },
    });
    renderApp("/");

    expect(await screen.findByRole("heading", { name: /كل يوم دراسي/ })).toBeInTheDocument();
    expect(await screen.findByText("باقة الانطلاقة")).toBeInTheDocument();
    expect(screen.getByText("مدة الباقة: ٣ أشهر")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "ابدأ التجربة" })).toHaveAttribute("href", "/register?plan=7");

    const audience = within(screen.getByRole("navigation", { name: "ابدأ حسب دورك" }));
    expect(audience.getByRole("link", { name: /لإدارة المدرسة/ })).toHaveAttribute("href", "/register");
    expect(audience.getByRole("link", { name: /للمعلمين والموظفين/ })).toHaveAttribute("href", "/login");
    expect(audience.getByRole("link", { name: /لأولياء الأمور/ })).toHaveAttribute("href", "#families");
    expect(screen.getByRole("link", { name: "دخول ولي الأمر" })).toHaveAttribute("href", "/login?returnTo=%2Fparent");
    expect(screen.getByRole("heading", { name: "الاستئذان وبوابة الخروج" })).toBeInTheDocument();
  });

  it("lets visitors open the parent registration guidance without needing an account", async () => {
    mockApi({
      "/auth/me/": UNAUTHENTICATED,
      "/auth/registration/plans/": { body: [] },
    });
    renderApp("/");
    const user = userEvent.setup();
    const question = await screen.findByText("كيف أنشئ حساب ولي أمر لأول مرة؟");
    await user.click(question);
    expect(question.closest("details")).toHaveAttribute("open");
    expect(screen.getByText(/اطلب رابط تسجيل ولي الأمر من مدرسة ابنك/)).toBeVisible();
    expect(screen.getByText("لا توجد باقات معلنة حاليًا.")).toBeInTheDocument();
  });

  it("presents a zero-price plan as permanently free instead of a trial", async () => {
    mockApi({
      "/auth/me/": UNAUTHENTICATED,
      "/auth/registration/plans/": { body: [FREE_PLAN] },
    });

    renderApp("/register?plan=8");

    expect(await screen.findByText("الباقة المجانية")).toBeInTheDocument();
    expect(screen.getByText("مدة الباقة: ٣ أشهر")).toBeInTheDocument();
    expect(screen.getByText("استخدام مجاني طوال مدة الباقة")).toBeInTheDocument();
    expect(screen.getByText("مرة واحدة فقط لكل مدرسة")).toBeInTheDocument();
    expect(screen.getByText("مجانية")).toBeInTheDocument();
  });

  it("shows paid plans without trials on the landing page with a contact action", async () => {
    mockApi({
      "/auth/me/": UNAUTHENTICATED,
      "/auth/registration/plans/": { body: [PLAN, CONTACT_PLAN] },
    });

    renderApp("/");

    expect(await screen.findByText("باقة المؤسسات")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /اطلب هذه الباقة/ })).toHaveAttribute(
      "href",
      expect.stringContaining("https://wa.me/966537720207?text="),
    );
    const supportLink = screen.getByRole("link", { name: /اطلب هذه الباقة/ });
    const message = new URL(supportLink.getAttribute("href") ?? "").searchParams.get("text");
    expect(message).toContain("فريق منصة المواظبة");
    expect(message).toContain("سبب التواصل: طلب الاشتراك في إحدى باقات المنصة.");
    expect(message).toContain("الباقة المطلوبة: باقة المؤسسات");
    expect(message).not.toMatch(/xmansx/i);
  });

  it("keeps paid plans without trials out of the self-registration choices", async () => {
    mockApi({
      "/auth/me/": UNAUTHENTICATED,
      "/auth/registration/plans/": { body: [PLAN, CONTACT_PLAN] },
    });

    renderApp("/register");

    expect(await screen.findByText("باقة الانطلاقة")).toBeInTheDocument();
    expect(screen.queryByText("باقة المؤسسات")).not.toBeInTheDocument();
  });

  it("creates a school through the two-step flow and enters its workspace", async () => {
    const registered = buildMe({
      id: 88,
      name: "ريم القحطاني",
      mobile: "+966551234567",
      active_school: { id: 44, name: "ثانوية الإتقان التجريبية", slug: "school-44", school_type: "GIRLS" },
      roles: ["SCHOOL_MANAGER"],
      memberships: [membership(90, 44, "ثانوية الإتقان التجريبية", ["SCHOOL_MANAGER"])],
    });
    const { calls } = mockApi({
      "/auth/me/": UNAUTHENTICATED,
      "/auth/registration/plans/": { body: [PLAN] },
      "/auth/register-school/": { status: 201, body: registered },
    });
    renderApp("/register?plan=7");
    const user = userEvent.setup();
    expect(await screen.findByRole("progressbar", { name: "تقدم التسجيل" })).toHaveAttribute("aria-valuenow", "1");

    await user.type(await screen.findByLabelText("اسم المدرسة"), "ثانوية الإتقان التجريبية");
    await user.click(screen.getByRole("radio", { name: "بنات" }));
    await user.click(screen.getByRole("button", { name: /متابعة إلى حساب المدير/ }));
    expect(screen.getByRole("progressbar", { name: "تقدم التسجيل" })).toHaveAttribute("aria-valuetext", "الخطوة 2 من 2");

    await user.type(screen.getByLabelText("اسم مدير المدرسة"), "ريم القحطاني");
    await user.type(screen.getByLabelText("رقم الجوال"), "0551234567");
    await user.type(screen.getByLabelText("كلمة المرور"), "Safe-School-2026!");
    await user.type(screen.getByLabelText("تأكيد كلمة المرور"), "Safe-School-2026!");
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: /إنشاء المدرسة وبدء التجربة/ }));

    expect(await screen.findByRole("alert")).toHaveTextContent("أدخل بريدًا إلكترونيًا صحيحًا");
    expect(calls.some(({ url }) => url.includes("/auth/register-school/"))).toBe(false);
    await user.type(screen.getByLabelText("البريد الإلكتروني للمدير"), "manager@example.invalid");
    await user.click(screen.getByRole("button", { name: /إنشاء المدرسة وبدء التجربة/ }));

    await waitFor(() => expect(calls.some(({ url }) => url.includes("/auth/register-school/"))).toBe(true));
    expect(await screen.findByTestId("active-school-name")).toHaveTextContent("ثانوية الإتقان التجريبية");

    const registrationCall = calls.find(({ url }) => url.includes("/auth/register-school/"));
    expect(JSON.parse(String(registrationCall?.init?.body))).toMatchObject({
      school_name: "ثانوية الإتقان التجريبية",
      school_type: "GIRLS",
      manager_mobile: "+966551234567",
      manager_email: "manager@example.invalid",
      plan_id: 7,
      terms_accepted: true,
    });
  });
});
