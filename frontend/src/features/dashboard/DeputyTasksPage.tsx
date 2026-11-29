import { ArrowLeft, ClipboardList, Search } from "lucide-react";
import { useState } from "react";
import { Link, Navigate } from "react-router-dom";

import { schoolNavigation, type NavigationGroup } from "@/app/schoolNavigation";
import { Button } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { useMe } from "@/features/auth/useMe";
import { roleLabel, studentPluralLabel } from "@/utils/roles";

const TASK_GROUPS: { groups: NavigationGroup[]; title: string }[] = [
  { groups: ["operations"], title: "الحضور والتشغيل" },
  { groups: ["students"], title: "الطلاب والمتابعة" },
  { groups: ["overview", "management"], title: "السجلات والتقارير" },
];

const TASKS: Record<string, { description: string; readOnly?: boolean }> = {
  "/attendance/monitoring": { description: "تابع تحضير الفصول وابدأ التحضير أو استكمله عند الحاجة." },
  "/attendance/analytics": { description: "راجع حالة الحضور حسب الحصة واليوم، وعالج الملخصات التي تحتاج تصحيحًا." },
  "/morning": { description: "سجّل الوصول الصباحي وراجع التأخيرات أو صحّح وقت الوصول." },
  "/student-leaves": { description: "سجّل الاستئذان وبيانات المستلم، وتابع حالة الخروج أو ألغِ الطلب قبل الخروج." },
  "/gate": { description: "تحقق من بيانات المستلم وسجّل وقت الخروج الفعلي من المدرسة." },
  "/attendance/absence-messages": { description: "راجع حالات الغياب والأرقام الجاهزة وجدول الإرسال بعد التحقق." },
  "/students": { description: "ابحث في السجل وافتح ملف الحضور والإنذارات والإجراءات." },
  "/students/inactive": { description: "راجع سجلات الخريجين والمنتقلين وبقية الحالات غير النشطة.", readOnly: true },
  "/parent-management": { description: "تابع التسجيلات والطلبات والروابط مع أولياء الأمور." },
  "/warnings": { description: "راجع الاستحقاق وأصدر الإنذار واحصل على نسخة الطباعة." },
  "/excuses": { description: "سجّل الأعذار وتحقق من أثرها على الغياب وراجع الأعذار السابقة." },
  "/referrals": { description: "راجع الإحالات المسندة إليك وعالجها أو حوّلها إلى المرشد." },
  "/counselor": { description: "تابع حالة ملفات الإرشاد وإجراءاتها.", readOnly: true },
  "/reports": { description: "اعرض تقارير المواظبة حسب الفترة وصدّر النتائج أو اطبعها.", readOnly: true },
  "/staff": { description: "استعرض الموظفين وأدوارهم في المدرسة.", readOnly: true },
  "/academic-calendar": { description: "راجع الفصول الدراسية والإجازات ومواعيد التقويم.", readOnly: true },
};

function searchableText(value: string) {
  return value.trim().toLocaleLowerCase("ar").replace(/[أإآ]/g, "ا").replace(/\p{M}|\u0640/gu, "");
}

export function DeputyTasksPage() {
  const { data: me } = useMe();
  const [search, setSearch] = useState("");
  if (me?.roles.includes("SCHOOL_MANAGER")) return <Navigate to="/dashboard" replace />;
  const schoolType = me?.active_school?.school_type;
  const schoolStudents = studentPluralLabel(schoolType);
  const role = roleLabel("VICE_PRINCIPAL", schoolType);
  const term = searchableText(search);
  const items = schoolNavigation(me?.roles ?? [], me?.capabilities ?? [], me?.school_parent_portal_enabled === true).flatMap((item) => {
    const task = TASKS[item.to];
    if (!task) return [];
    const label = item.to === "/students" ? `سجل ${schoolStudents}` : item.label;
    const canEditCounseling = item.to === "/counselor" && me?.roles.includes("COUNSELOR");
    const readOnly = task.readOnly && !canEditCounseling;
    return searchableText(`${label} ${task.description}`).includes(term)
      ? [{ ...item, ...task, label, readOnly }]
      : [];
  });

  return (
    <div className="ds-page" data-testid="deputy-tasks-page">
      <PageHeader
        icon={ClipboardList}
        eyebrow="دليل العمل"
        title={`مهام ${role}`}
        description="افتح الإجراء المطلوب من مهام الحضور والمتابعة والتقارير."
        badge={me?.active_school?.name}
        tone="executive"
        actions={<Link to="/dashboard" className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-white px-4 py-2 text-sm font-bold text-teal-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">لوحة المتابعة <ArrowLeft aria-hidden size={16} /></Link>}
      />
      <section className="flex flex-wrap items-end gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm" aria-label="البحث في المهام">
        <label className="min-w-0 grow text-sm font-bold text-slate-700">
          ابحث عن مهمة
          <span className="relative mt-1 block">
            <Search size={17} aria-hidden className="pointer-events-none absolute inset-s-3 top-3.5 text-slate-500" />
            <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="مثل التحضير أو الاستئذانات" className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 pe-3 ps-10 font-normal text-slate-950 focus-visible:outline-teal-700" />
          </span>
        </label>
        {term && <Button variant="secondary" onClick={() => setSearch("")}>مسح البحث</Button>}
      </section>
      {items.length === 0 && <EmptyState title="لا توجد مهام مطابقة" description="جرّب اسم المهمة أو ابحث عن الإجراء الذي تريد تنفيذه." />}
      {TASK_GROUPS.map(({ groups, title }) => {
        const id = `deputy-tasks-${groups[0]}`;
        const tasks = items.filter((item) => groups.includes(item.group));
        if (tasks.length === 0) return null;
        return (
          <section key={id} aria-labelledby={id} className="space-y-3">
            <h2 id={id} className="text-lg font-bold text-slate-900">{title}</h2>
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {tasks.map(({ to, label, description, icon: Icon, readOnly }) => (
                <li key={to} className="min-w-0">
                  <Link to={to} className="group flex h-full items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition-[border-color,background-color] hover:border-teal-300 hover:bg-teal-50/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700">
                    <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-teal-50 text-teal-800"><Icon size={19} aria-hidden /></span>
                    <span className="min-w-0 grow">
                      <strong className="block text-sm text-slate-900">{label}</strong>
                      <span className="mt-1 block text-sm leading-6 text-slate-600">{description}</span>
                      {readOnly && <span className="mt-2 inline-block rounded-lg bg-slate-100 px-2 py-1 text-xs font-bold text-slate-700">عرض فقط</span>}
                    </span>
                    <ArrowLeft aria-hidden size={16} className="mt-1 shrink-0 text-slate-500 group-hover:text-teal-800" />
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
