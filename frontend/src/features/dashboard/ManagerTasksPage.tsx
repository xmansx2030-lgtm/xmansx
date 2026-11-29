import { ArrowLeft, ClipboardList, Search, Settings } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";

import { MANAGER_TASKS_PATH, schoolNavigation, schoolNavigationLabel } from "@/app/schoolNavigation";
import type { NavigationGroup } from "@/app/schoolNavigation";
import { Button } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { useMe } from "@/features/auth/useMe";
import { SCHOOL_SETTINGS_SECTIONS } from "@/features/settings/sections";
import { studentPluralLabel } from "@/utils/roles";

type TaskGroup = NavigationGroup | "settings";
type Task = { to: string; label: string; description: string; icon: LucideIcon; group: TaskGroup };

const GROUPS: { id: TaskGroup; label: string }[] = [
  { id: "operations", label: "الحضور والتشغيل" },
  { id: "students", label: "السجل الطلابي والمتابعة" },
  { id: "overview", label: "التقارير والمؤشرات" },
  { id: "management", label: "إدارة المدرسة" },
  { id: "settings", label: "أقسام الإعدادات" },
];

const DESCRIPTIONS: Record<string, string> = {
  "/dashboard": "ملخص حضور اليوم والفصول بلا تحضير والأولويات.",
  "/reports": "تقارير المواظبة والغياب والتأخر مع التصدير والطباعة.",
  "/students": "إضافة سجل أو تعديله، وفتح ملف المواظبة والمستندات.",
  "/students/inactive": "مراجعة سجلات الخريجين والمنتقلين وإدارة السجلات غير النشطة.",
  "/parent-management": "مراجعة التسجيلات والطلبات وربط حسابات أولياء الأمور.",
  "/warnings": "مراجعة الاستحقاق وإصدار الإنذارات وطباعتها.",
  "/excuses": "تسجيل الأعذار ومراجعتها ومعرفة أثرها على الغياب.",
  "/referrals": "تعيين الوكيل المسؤول ومتابعة تحويل الإحالة واستلامها.",
  "/counselor": "مراجعة الحالات وخطط المتابعة وتغيير المرشد المسؤول.",
  "/attendance/monitoring": "متابعة تحضير الفصول وفتح التحضير أو استكماله.",
  "/attendance/analytics": "الغياب حسب اليوم والحصة ومراجعة حالات الحضور غير المصنّفة.",
  "/attendance/absence-messages": "معاينة المستلمين وجدولة رسائل الغياب.",
  "/morning": "متابعة المتأخرين وتسجيل الوصول أو تصحيحه.",
  "/student-leaves": "تسجيل الاستئذان ومتابعة حالته حتى الخروج.",
  "/gate": "التحقق من بيانات المستلم وتأكيد خروج الطالب.",
  "/attendance/qr": "إنشاء وطباعة بطاقات رمز الفصل للتحضير.",
  "/devices": "ربط أجهزة البصمة ومراجعة حالة اتصالها.",
  "/devices/roster-sync": "معاينة الفروقات ومتابعة إرسال سجلات الطلاب للأجهزة.",
  "/staff": "إضافة الموظفين وإدارة الأدوار وتوزيع الفصول.",
  "/academic-calendar": "عرض الفصول الدراسية والإجازات والتقويم الوزاري.",
  "/subscription": "عرض حالة الباقة وحدود الاستخدام وخيارات الاشتراك.",
};

function searchableText(value: string) {
  return value.toLocaleLowerCase("ar").replace(/[أإآٱ]/g, "ا").replace(/\u0640/g, "").replace(/[\u064b-\u065f]/gu, "");
}

export function ManagerTasksPage() {
  const { data: me } = useMe();
  const [params, setParams] = useSearchParams();
  const search = params.get("q") ?? "";
  const activeGroup = GROUPS.find(({ id }) => id === params.get("group"))?.id ?? "";
  const schoolType = me?.active_school?.school_type;
  const students = studentPluralLabel(schoolType);
  const navigation = schoolNavigation(
    me?.roles.filter((role) => role === "SCHOOL_MANAGER") ?? [],
    me?.capabilities ?? [],
    me?.school_parent_portal_enabled === true,
  );
  const tasks: Task[] = navigation.filter(({ to }) => to !== MANAGER_TASKS_PATH && to !== "/settings").map((item) => ({
    ...item,
    label: schoolNavigationLabel(item, schoolType),
    description: DESCRIPTIONS[item.to] ?? "",
  }));
  const studentDirectory = navigation.find(({ to }) => to === "/students");
  const staffDirectory = navigation.find(({ to }) => to === "/staff");
  if (studentDirectory) tasks.push({ ...studentDirectory, to: "/students/import", label: `استيراد ${students} من نور`, description: "رفع الملف ومراجعة البيانات قبل اعتماد الاستيراد." });
  if (staffDirectory) tasks.push({ ...staffDirectory, to: "/staff/import", label: "استيراد الموظفين", description: "رفع الملف ومطابقة الموظفين والأدوار قبل إرسال الدعوات." });
  if (navigation.some(({ to }) => to === "/settings")) {
    tasks.push(...SCHOOL_SETTINGS_SECTIONS.map((section) => ({ ...section, to: `/settings?section=${section.key}`, group: "settings" as const })));
  }

  const terms = searchableText(search).trim().split(/\s+/).filter(Boolean);
  const matching = tasks.filter(({ label, description, group }) => {
    const text = searchableText(`${label} ${description}`);
    return (!activeGroup || group === activeGroup) && terms.every((term) => text.includes(term));
  });
  const updateSearch = (value: string) => setParams((previous) => {
    if (value) previous.set("q", value);
    else previous.delete("q");
    return previous;
  }, { replace: true });
  const updateGroup = (group: TaskGroup | "") => setParams((previous) => {
    if (group) previous.set("group", group);
    else previous.delete("group");
    return previous;
  });

  return (
    <div className="ds-page" data-testid="manager-tasks-page">
      <PageHeader
        icon={ClipboardList}
        eyebrow="إدارة المدرسة"
        title="مهام المدرسة"
        description="أدوات متابعة الحضور والإحالات وإدارة المدرسة."
        badge={me?.active_school?.name}
        tone="executive"
        actions={<Link to="/dashboard" className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-[#f1dcad] px-4 text-sm font-bold text-[#183a2d] transition hover:bg-[#f8e8c7] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">لوحة الإدارة <ArrowLeft aria-hidden size={16} /></Link>}
      />
      <section aria-label="البحث عن مهمة" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-end gap-2.5">
          <label className="min-w-0 grow text-sm font-bold text-slate-800">
            ابحث عن مهمة
            <span className="relative mt-1.5 block">
              <Search aria-hidden size={18} className="pointer-events-none absolute inset-s-3 top-3.5 text-teal-800" />
              <input type="search" value={search} onChange={(event) => updateSearch(event.target.value)} placeholder="مثل الإحالات أو أوقات الحصص" className="min-h-11 w-full rounded-xl border border-slate-300 bg-white pe-3 ps-10 font-normal text-slate-950 focus-visible:outline-2 focus-visible:outline-teal-700" />
            </span>
          </label>
          {search && <Button variant="secondary" onClick={() => updateSearch("")}>مسح البحث</Button>}
        </div>
        <div role="group" aria-label="مجالات المهام" className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
          {[{ id: "" as const, label: "كل المهام" }, ...GROUPS].map(({ id, label }) => (
            <button key={id} type="button" aria-pressed={activeGroup === id} onClick={() => updateGroup(id)} className="min-h-11 rounded-xl border border-slate-200 px-3 text-xs font-bold text-slate-700 transition-colors hover:bg-teal-50 focus-visible:outline-2 focus-visible:outline-teal-700 aria-pressed:border-teal-700 aria-pressed:bg-teal-800 aria-pressed:text-white">{label}</button>
          ))}
        </div>
        <p role="status" className="mt-3 text-xs text-slate-600">عدد النتائج {matching.length.toLocaleString("ar-SA")}</p>
      </section>
      {matching.length === 0 && <EmptyState title="لا توجد مهام مطابقة" description="غيّر مجال المهام أو ابحث باسم الأداة والإجراء المطلوب." />}
      {GROUPS.map(({ id, label }) => {
        const groupTasks = matching.filter((task) => task.group === id);
        if (groupTasks.length === 0) return null;
        return (
          <section key={id} aria-labelledby={`manager-tasks-${id}`} className="rounded-2xl border border-[#dce7dd] bg-[#fffefa] shadow-[0_10px_24px_-23px_#10362970]">
            <div className="flex min-h-12 items-center justify-between gap-2 border-b border-[#e8eee7] px-4 sm:px-5">
              <h2 id={`manager-tasks-${id}`} className="text-base font-bold text-[#173f30]">{label}</h2>
              {id === "settings" && <Settings aria-hidden size={18} className="text-[#38604a]" />}
            </div>
            <ul className="grid gap-2 p-3 sm:grid-cols-2 xl:grid-cols-3">
              {groupTasks.map(({ to, label: taskLabel, description, icon: Icon }) => (
                <li key={to} className="min-w-0">
                  <Link to={to} className="group flex h-full min-h-16 items-center gap-2.5 rounded-xl border border-[#e6eae2] bg-white p-2.5 text-slate-800 transition-colors hover:border-[#81a890] hover:bg-[#f1f7f0] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 sm:p-3">
                    <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-[#e9f2e9] text-[#285a43]"><Icon aria-hidden size={18} /></span>
                    <span className="min-w-0 grow">
                      <strong className="block text-sm">{taskLabel}</strong>
                      {description && <span className="mt-0.5 block text-xs leading-5 text-slate-600">{description}</span>}
                    </span>
                    <ArrowLeft aria-hidden size={15} className="shrink-0 text-[#42634f]" />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
