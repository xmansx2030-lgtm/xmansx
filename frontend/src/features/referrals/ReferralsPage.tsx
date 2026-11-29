import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleDot, Filter, Inbox, Send, ShieldCheck, UserRoundCheck } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";

import { Button } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { MetricCard } from "@/components/MetricCard";
import { PageHeader } from "@/components/PageHeader";
import { Pagination } from "@/components/Pagination";
import { Spinner } from "@/components/Spinner";
import { TableShell } from "@/components/TableShell";
import { schoolScopedKey, useMe } from "@/features/auth/useMe";
import {
  type ReferralFilters,
  type ReferralRow,
  getReferralKpis,
  getReferralFilterOptions,
  getReferrals,
} from "@/features/referrals/api";
import { ReferralDetailCard } from "@/features/referrals/ReferralDetailCard";
import { useActiveSchoolId } from "@/features/settings/hooks";
import { roleLabel, studentLabel } from "@/utils/roles";

const READ_ROLES = ["SCHOOL_MANAGER", "VICE_PRINCIPAL", "COUNSELOR"];

export function ReferralStatusBadge({
  status,
  label,
}: {
  status: string;
  label: string;
}) {
  const tone =
    status === "ACKNOWLEDGED"
      ? "bg-teal-100 text-teal-800"
      : status === "REFERRED"
        ? "bg-blue-100 text-blue-800"
        : status === "UNDER_VICE_REVIEW"
          ? "bg-violet-100 text-violet-800"
      : status === "CLOSED"
        ? "bg-emerald-100 text-emerald-800"
        : status === "CANCELLED"
          ? "bg-slate-200 text-slate-700"
          : "bg-amber-100 text-amber-900";
  return <span className={`rounded-full px-2 py-1 text-xs ${tone}`}>{label}</span>;
}

export function ReferralsTable({
  rows,
  onSelect,
  selectedId,
  emptyText,
  testId,
  studentTitle = "الطالب",
}: {
  rows: ReferralRow[];
  onSelect: (id: number) => void;
  selectedId?: number | null;
  emptyText: string;
  testId: string;
  studentTitle?: string;
}) {
  return (
    <TableShell
      title="سجل الإحالات"
      description="على الشاشات الصغيرة تظهر السجلات كبطاقات؛ في الشاشات الأوسع يمكن تمرير الجدول أفقيًا."
      className="rounded-2xl"
    >
      <table className="block w-full text-sm md:table md:min-w-[900px]">
        <caption className="sr-only">سجل الإحالات، {studentTitle} والصف والفريق المسؤول والحالة والتفاصيل</caption>
        <thead className="hidden md:table-header-group">
          <tr className="border-b border-slate-200 bg-slate-50/80 text-slate-500">
            <th className="p-3 text-start">{studentTitle}</th>
            <th className="p-3 text-start">الصف/الفصل</th>
            <th className="p-3 text-start">المصدر</th>
            <th className="p-3 text-start">السبب</th>
            <th className="p-3 text-start">المُحيل</th>
            <th className="p-3 text-start">الوكيل المسؤول</th>
            <th className="p-3 text-start">المرشد</th>
            <th className="p-3 text-start">الحالة</th>
            <th className="p-3 text-start"></th>
          </tr>
        </thead>
        <tbody className="grid gap-3 p-3 md:table-row-group md:p-0" data-testid={testId}>
          {rows.map((row) => (
            <tr key={row.id} className="grid grid-cols-2 gap-3 rounded-2xl border border-slate-200 p-4 transition-colors hover:bg-slate-50/70 md:table-row md:border-x-0 md:border-t-0 md:p-0" data-testid={`referral-row-${row.id}`}>
              <td className="col-span-2 p-0 font-bold text-slate-800 md:table-cell md:p-3"><span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">{studentTitle}</span>{row.student.full_name}</td>
              <td className="p-0 md:table-cell md:p-3">
                <span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">الصف/الفصل</span>
                {row.student.grade_name ?? "—"} / {row.student.section_name ?? "—"}
              </td>
              <td className="p-0 md:table-cell md:p-3"><span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">المصدر</span>{row.source_type_label}</td>
              <td className="col-span-2 p-0 md:table-cell md:p-3">
                <span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">السبب</span>
                {row.category_label}
                <span className="block text-xs text-slate-500">{row.reason_label}</span>
              </td>
              <td className="p-0 md:table-cell md:p-3"><span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">المُحيل</span>{row.created_by_name ?? "—"}</td>
              <td className="p-0 md:table-cell md:p-3"><span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">الوكيل المسؤول</span>{row.assigned_vice_principal_name ?? "بانتظار التوزيع"}</td>
              <td className="p-0 md:table-cell md:p-3"><span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">المرشد</span>{row.assigned_counselor_name ?? "غير معيّن"}</td>
              <td className="p-0 md:table-cell md:p-3">
                <span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">الحالة</span>
                <ReferralStatusBadge status={row.status} label={row.status_label} />
              </td>
              <td className="col-span-2 p-0 md:table-cell md:p-3">
                <button
                  type="button"
                  className="min-h-11 w-full rounded-xl bg-blue-50 px-3 font-bold text-blue-800 transition hover:bg-blue-100 md:w-auto"
                  onClick={() => onSelect(row.id)}
                  data-testid={`open-referral-${row.id}`}
                  aria-expanded={selectedId === row.id}
                  aria-controls="referral-details"
                >
                  التفاصيل
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 && (
        <div className="p-4"><EmptyState title="لا توجد إحالات" description={emptyText} testId="no-referrals" compact /></div>
      )}
    </TableShell>
  );
}

/** صندوق الإحالات المرحلي: وكيل النطاق أولًا، ثم المرشد المعيّن فقط. */
export function ReferralsPage() {
  const me = useMe();
  const schoolId = useActiveSchoolId();
  const schoolType = me.data?.active_school?.school_type ?? "BOYS";
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [otherFilters, setFilters] = useState<ReferralFilters>({ page: 1 });
  const filters = { ...otherFilters, status: searchParams.get("status") || undefined };
  const requestedReferral = Number(searchParams.get("referral"));
  const selected = Number.isSafeInteger(requestedReferral) && requestedReferral > 0 ? requestedReferral : null;
  const setSelected = (id: number | null) => setSearchParams((previous) => {
    if (id === null) previous.delete("referral");
    else previous.set("referral", String(id));
    return previous;
  }, { replace: true });

  const canRead = me.data?.roles.some((role) => READ_ROLES.includes(role)) ?? true;

  const kpis = useQuery({
    queryKey: schoolScopedKey(schoolId, "referral-kpis"),
    queryFn: ({ signal }) => getReferralKpis(signal),
    enabled: schoolId > 0 && canRead,
  });
  const options = useQuery({
    queryKey: schoolScopedKey(schoolId, "referral-filter-options"),
    queryFn: ({ signal }) => getReferralFilterOptions(signal),
    enabled: schoolId > 0 && canRead,
  });
  const list = useQuery({
    queryKey: schoolScopedKey(schoolId, "referrals", JSON.stringify(filters)),
    queryFn: ({ signal }) => getReferrals(filters, signal),
    enabled: schoolId > 0 && canRead,
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "referrals") });
    queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "referral-kpis") });
    queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "dashboard", "attention") });
    queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "counselor-dashboard") });
    queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "counselor-cases") });
  };

  if (me.isSuccess && !canRead) {
    return (
      <section className="rounded-xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <h2 className="mb-2 text-lg font-bold">لا تملك صلاحية عرض الإحالات</h2>
        <p className="text-slate-600">
          صندوق الإحالات متاح لكل من {roleLabel("COUNSELOR", schoolType)} و{roleLabel("SCHOOL_MANAGER", schoolType)} و{roleLabel("VICE_PRINCIPAL", schoolType)}. {roleLabel("TEACHER", schoolType)} يرى إحالاته من
          صفحة «إحالاتي».
        </p>
      </section>
    );
  }
  const setFilter = (key: keyof ReferralFilters, value: string) => {
    if (key === "status") {
      setSearchParams((previous) => {
        if (value) previous.set("status", value);
        else previous.delete("status");
        return previous;
      }, { replace: true });
    }
    setFilters((current) => ({ ...current, [key]: value || undefined, page: 1 }));
  };

  return (
    <div className="ds-page">
      <PageHeader
        icon={Send}
        eyebrow="مسار الإحالات المنظّم"
        title="الإحالات"
        description="إحالات المعلمين تصل إلى وكيل الصف أو الفصل أولًا؛ يعالجها أو يحولها إلى المرشد المناسب مع توثيق كامل للمسار."
        tone={me.data?.roles.includes("COUNSELOR") ? "counselor" : "operational"}
        badge={me.data?.roles.includes("COUNSELOR") ? roleLabel("COUNSELOR", schoolType) : "فريق الإدارة"}
      />

      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4" data-testid="referral-kpis">
        <MetricCard label="بانتظار الوكيل" value={kpis.data?.pending_vice_count ?? 0} icon={Inbox} tone="amber" />
        <MetricCard label="يعالجها الوكيل" value={kpis.data?.under_vice_review_count ?? 0} icon={ShieldCheck} tone="violet" />
        <MetricCard label="محوّلة للمرشد" value={kpis.data?.referred_count ?? 0} icon={CircleDot} tone="blue" />
        <MetricCard label="قيد متابعة المرشد" value={kpis.data?.acknowledged_count ?? 0} icon={UserRoundCheck} tone="teal" />
      </div>

      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="mb-3 flex items-center gap-2"><Filter aria-hidden size={18} className="text-slate-500" /><h2 className="font-black text-slate-900">تصفية صندوق الإحالات</h2></div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="flex flex-col gap-1 text-sm">
          الحالة
          <select
            data-testid="filter-status"
            value={filters.status ?? ""}
            onChange={(event) => setFilter("status", event.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2"
          >
            <option value="">الكل</option>
            <option value="OPEN">المفتوحة</option>
            <option value="PENDING_VICE">بانتظار الوكيل</option>
            <option value="UNDER_VICE_REVIEW">قيد معالجة الوكيل</option>
            <option value="REFERRED">محوّلة للمرشد</option>
            <option value="ACKNOWLEDGED">قيد متابعة المرشد</option>
            <option value="CLOSED">مغلقة</option>
            <option value="CANCELLED">ملغاة</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          الفئة
          <select
            data-testid="filter-category"
            value={filters.category ?? ""}
            onChange={(event) => setFilter("category", event.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2"
          >
            <option value="">الكل</option>
            {(options.data?.categories ?? []).map((category) => (
              <option key={category.value} value={category.value}>
                {category.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          المصدر
          <select
            data-testid="filter-source"
            value={filters.source_type ?? ""}
            onChange={(event) => setFilter("source_type", event.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2"
          >
            <option value="">الكل</option>
            <option value="TEACHER">{roleLabel("TEACHER", schoolType)}</option>
            <option value="VICE_PRINCIPAL">{roleLabel("VICE_PRINCIPAL", schoolType)}</option>
            <option value="SCHOOL_MANAGER">{roleLabel("SCHOOL_MANAGER", schoolType)}</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          التعيين
          <select
            data-testid="filter-counselor"
            value={filters.counselor ?? ""}
            onChange={(event) => setFilter("counselor", event.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2"
          >
            <option value="">الكل</option>
            <option value="UNASSIGNED">غير معينة</option>
          </select>
        </label>
        </div>
        {(filters.status || filters.category || filters.source_type || filters.counselor) && (
          <Button variant="ghost" className="mt-2" onClick={() => { setFilter("status", ""); setFilters({ page: 1 }); }}>مسح الفلاتر</Button>
        )}
      </section>

      {list.isPending ? (
        <Spinner />
      ) : list.isError ? (
        <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
          <ErrorState error={list.error} />
          <Button variant="secondary" onClick={() => void list.refetch()}>إعادة تحميل الإحالات</Button>
        </section>
      ) : (
        <>
          <ReferralsTable
            rows={list.data?.results ?? []}
            onSelect={(id) => setSelected(selected === id ? null : id)}
            selectedId={selected}
            emptyText="لا توجد إحالات مطابقة."
            testId="referrals-rows"
            studentTitle={studentLabel(schoolType, true)}
          />
          <Pagination
            page={filters.page ?? 1}
            hasNext={Boolean(list.data?.next)}
            hasPrevious={Boolean(list.data?.previous)}
            onChange={(page) => {
              setFilters((current) => ({ ...current, page }));
              if (selected !== null) setSelected(null);
            }}
          />
        </>
      )}

      {selected !== null && (
        <ReferralDetailCard
          key={`${schoolId}-${selected}`}
          referralId={selected}
          onChanged={refresh}
          onClose={() => {
            document.querySelector<HTMLButtonElement>(`[data-testid="open-referral-${selected}"]`)?.focus();
            setSelected(null);
          }}
        />
      )}
    </div>
  );
}
