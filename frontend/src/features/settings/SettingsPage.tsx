import { Settings2, ShieldCheck } from "lucide-react";
import type { KeyboardEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { FeatureSubscriptionNotice, useSchoolFeatures } from "@/features/platform/schoolFeatures";

import { PageHeader } from "@/components/PageHeader";
import { useMe } from "@/features/auth/useMe";
import { SCHOOL_SETTINGS_SECTIONS, type SchoolSettingsSection } from "@/features/settings/sections";
import { AttendanceSettingsTab } from "@/features/settings/tabs/AttendanceSettingsTab";
import { BellSchedulesTab } from "@/features/settings/tabs/BellSchedulesTab";
import { CalendarTab } from "@/features/settings/tabs/CalendarTab";
import { SchoolInfoTab } from "@/features/settings/tabs/SchoolInfoTab";
import { SmsIntegrationTab } from "@/features/settings/tabs/SmsIntegrationTab";
import { StructureTab } from "@/features/settings/tabs/StructureTab";
import { WarningRulesTab } from "@/features/settings/tabs/WarningRulesTab";
import { WeekDaysTab } from "@/features/settings/tabs/WeekDaysTab";
import { ParentSettingsTab } from "@/features/parent/ParentSettingsTab";

/** مساحة إعدادات منظمة مع رابط مباشر لكل قسم وصلاحيات واضحة للمستخدم. */
export function SettingsPage() {
  const me = useMe();
  const features = useSchoolFeatures();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get("section");
  const activeTab = SCHOOL_SETTINGS_SECTIONS.find((item) => item.key === requestedTab) ?? SCHOOL_SETTINGS_SECTIONS[0];
  const tab = activeTab.key;

  const roles = me.data?.roles ?? [];
  const canManage = roles.includes("SCHOOL_MANAGER");
  const selectTab = (key: SchoolSettingsSection) => {
    setSearchParams(key === "info" ? {} : { section: key }, { replace: true });
  };

  const moveTab = (event: KeyboardEvent<HTMLElement>, index: number) => {
    const count = SCHOOL_SETTINGS_SECTIONS.length;
    const nextIndices: Partial<Record<string, number>> = {
      ArrowLeft: (index + 1) % count,
      ArrowDown: (index + 1) % count,
      ArrowRight: (index + count - 1) % count,
      ArrowUp: (index + count - 1) % count,
      Home: 0,
      End: count - 1,
    };
    const nextIndex = nextIndices[event.key];
    if (nextIndex === undefined) return;
    const item = SCHOOL_SETTINGS_SECTIONS[nextIndex];
    if (!item) return;
    event.preventDefault();
    document.getElementById(`settings-tab-${item.key}`)?.focus();
    selectTab(item.key);
  };

  if (me.isSuccess && !canManage) {
    return (
      <section className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <span className="mx-auto mb-4 grid size-12 place-items-center rounded-2xl bg-slate-100 text-slate-500"><ShieldCheck aria-hidden size={23} /></span>
        <h2 className="mb-2 text-lg font-bold">لا تملك صلاحية عرض الإعدادات</h2>
        <p className="text-slate-600">إعدادات المدرسة متاحة {me.data.active_school?.school_type === "GIRLS" ? "لمديرة المدرسة" : "لمدير المدرسة"} فقط.</p>
      </section>
    );
  }

  return (
    <div className="ds-page min-w-0" data-testid="settings-page">
      <PageHeader
        icon={Settings2}
        eyebrow="لوحة التحكم"
        title="إعدادات المدرسة"
        description="اضبط بيانات المدرسة والتقويم والحصص وسياسات المتابعة من مكان واحد."
        tone="executive"
        badge={<span className="inline-flex items-center gap-1.5"><ShieldCheck aria-hidden size={14} /> يمكنك التعديل والحفظ</span>}
      />

      <div className="grid min-w-0 items-start gap-6 lg:grid-cols-[17rem_minmax(0,1fr)]">
        <aside className="min-w-0 lg:sticky lg:top-24">
          <nav className="grid grid-cols-2 gap-1.5 rounded-2xl border border-[#dce7dd] bg-white p-2 shadow-sm sm:grid-cols-3 lg:grid-cols-1" role="tablist" aria-label="أقسام إعدادات المدرسة">
              {SCHOOL_SETTINGS_SECTIONS.map((item, index) => {
                const Icon = item.icon;
                const selected = tab === item.key;
                const locked = (item.key === "parents" && features?.PARENT_PORTAL === false) || (item.key === "sms" && features?.ABSENCE_SMS === false);
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="tab"
                    id={`settings-tab-${item.key}`}
                    aria-label={item.label}
                    aria-selected={selected}
                    aria-disabled={locked || undefined}
                    aria-controls={selected ? `settings-panel-${item.key}` : undefined}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => selectTab(item.key)}
                    onKeyDown={(event) => moveTab(event, index)}
                    className={`group flex min-h-12 min-w-0 items-center gap-2 rounded-xl px-2 py-1.5 text-start transition-colors focus-visible:outline-2 focus-visible:outline-teal-700 lg:gap-3 lg:px-3 lg:py-2.5 ${selected ? "bg-[#e7f2e9] text-[#184835] ring-1 ring-[#cbe0d0]" : "text-slate-700 hover:bg-slate-50"}`}
                  >
                    <span className={`grid size-7 shrink-0 place-items-center rounded-lg lg:size-9 ${selected ? "bg-[#245740] text-white" : "bg-slate-100 text-slate-600"}`}><Icon aria-hidden size={16} /></span>
                    <span className="min-w-0">
                      <strong className="block text-xs leading-5 lg:text-sm">{item.label}</strong>
                      <span className="mt-0.5 hidden text-[11px] font-normal text-slate-600 lg:block">{item.description}</span>
                    </span>
                  </button>
                );
              })}
          </nav>
        </aside>

        <section
          id={`settings-panel-${tab}`}
          role="tabpanel"
          aria-labelledby={`settings-tab-${tab}`}
          className="min-w-0"
        >
          <div className="mb-5 flex items-start gap-3 border-b border-slate-200 pb-4">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-[#e7f2e9] text-[#245740]"><activeTab.icon aria-hidden size={20} /></span>
            <div>
              <h2 className="text-xl font-black text-slate-900">{activeTab.label}</h2>
              <p className="mt-1 text-sm text-slate-500">{activeTab.description}</p>
            </div>
          </div>

          {tab === "info" && <SchoolInfoTab canWrite={canManage} />}
          {tab === "calendar" && <CalendarTab canWrite={canManage} />}
          {tab === "structure" && <StructureTab canWrite={canManage} />}
          {tab === "week-days" && <WeekDaysTab canWrite={canManage} />}
          {tab === "bell-schedules" && <BellSchedulesTab canWrite={canManage} />}
          {tab === "attendance" && <AttendanceSettingsTab canWrite={canManage} />}
          {tab === "warnings" && <WarningRulesTab />}
          {tab === "sms" && (features?.ABSENCE_SMS === false ? <FeatureSubscriptionNotice feature="ABSENCE_SMS" /> : <SmsIntegrationTab />)}
          {tab === "parents" && (features?.PARENT_PORTAL === false ? <FeatureSubscriptionNotice feature="PARENT_PORTAL" /> : <ParentSettingsTab />)}
        </section>
      </div>
    </div>
  );
}
