import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, CheckCircle2, Clock3, FileCheck2, Filter, Plus, XCircle } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";

import { Button } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { MetricCard } from "@/components/MetricCard";
import { PageHeader } from "@/components/PageHeader";
import { Spinner } from "@/components/Spinner";
import { TableShell } from "@/components/TableShell";
import { schoolScopedKey, useMe } from "@/features/auth/useMe";
import {
  type ExcuseFilters,
  REASON_LABELS,
  getExcuseKpis,
  getExcuses,
} from "@/features/excuses/api";
import { ExcuseCreateCard } from "@/features/excuses/ExcuseCreateCard";
import { ExcuseDetailCard } from "@/features/excuses/ExcuseDetailCard";
import { useActiveSchoolId, useActiveSchoolType } from "@/features/settings/hooks";
import { studentLabel, studentPluralLabel } from "@/utils/roles";

const READ_ROLES = ["SCHOOL_MANAGER", "VICE_PRINCIPAL", "COUNSELOR"];
const MANAGE_ROLES = ["SCHOOL_MANAGER", "VICE_PRINCIPAL"];

export function formatDate(value: string) {
  return new Intl.DateTimeFormat("ar-SA", { dateStyle: "medium" }).format(
    new Date(`${value}T12:00:00`),
  );
}

export function ExcusesPage() {
  const me = useMe();
  const schoolId = useActiveSchoolId();
  const schoolType = useActiveSchoolType();
  const queryClient = useQueryClient();
  const [filters, setFilters] = useState<ExcuseFilters>({ page: 1 });
  const [creating, setCreating] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedExcuse = Number(searchParams.get("excuse"));
  const selected = Number.isSafeInteger(requestedExcuse) && requestedExcuse > 0 ? requestedExcuse : null;
  const setSelected = (id: number | null) => setSearchParams((previous) => {
    if (id === null) previous.delete("excuse");
    else previous.set("excuse", String(id));
    return previous;
  }, { replace: true });

  const canRead = me.data?.roles.some((role) => READ_ROLES.includes(role)) ?? true;
  const canManage = me.data?.roles.some((role) => MANAGE_ROLES.includes(role)) ?? false;

  const kpis = useQuery({
    queryKey: schoolScopedKey(schoolId, "excuse-kpis"),
    queryFn: ({ signal }) => getExcuseKpis(signal),
    enabled: schoolId > 0 && canRead,
  });
  const list = useQuery({
    queryKey: schoolScopedKey(schoolId, "excuses", JSON.stringify(filters)),
    queryFn: ({ signal }) => getExcuses(filters, signal),
    enabled: schoolId > 0 && canRead,
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "excuses") });
    queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "excuse-kpis") });
    for (const key of ["student-profile-summary", "dashboard", "reports", "warnings", "documents", "student-actions"]) {
      queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, key) });
    }
  };

  if (me.isSuccess && !canRead) {
    return (
      <section className="rounded-xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <h2 className="mb-2 text-lg font-bold">لا تملك صلاحية عرض الأعذار</h2>
        <p className="text-slate-600">إدارة الأعذار متاحة {me.data.active_school?.school_type === "GIRLS" ? "لمديرة المدرسة والوكيلة" : "لمدير المدرسة والوكيل"}.</p>
      </section>
    );
  }
  if (list.isError) return <ErrorState error={list.error} />;

  const setFilter = (key: keyof ExcuseFilters, value: string) =>
    setFilters((current) => ({ ...current, [key]: value || undefined, page: 1 }));

  const totalPages = Math.max(1, Math.ceil((list.data?.count ?? 0) / 25));
  const page = filters.page ?? 1;

  return (
    <div className="ds-page">
      <PageHeader
        icon={FileCheck2}
        eyebrow="السجل الإداري"
        title="الأعذار"
        description={`تسجيل أعذار ${studentPluralLabel(schoolType)} واعتمادها فورًا، مع تغطية الغياب المسجل في أيامها تلقائيًا.`}
        tone="operational"
        badge={canManage ? "اعتماد تلقائي عند الحفظ" : "عرض السجل"}
        actions={canManage ? <Button variant="header" onClick={() => setCreating((value) => !value)} data-testid="new-excuse"><Plus aria-hidden size={18} />{creating ? "إغلاق النموذج" : "إضافة عذر"}</Button> : undefined}
      />

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="excuse-kpis">
        <MetricCard label="أعذار سابقة بانتظار الاعتماد" value={kpis.data?.pending_count ?? 0} icon={Clock3} tone="amber" />
        <MetricCard label="معتمدة اليوم" value={kpis.data?.approved_today_count ?? 0} icon={CheckCircle2} tone="teal" />
        <MetricCard label="مرفوضة" value={kpis.data?.rejected_count ?? 0} icon={XCircle} tone="red" />
        <MetricCard label="ملغاة" value={kpis.data?.cancelled_count ?? 0} icon={Ban} tone="neutral" />
      </div>

      {creating && canManage && (
        <ExcuseCreateCard
          onCreated={(id) => {
            setCreating(false);
            setSelected(id);
            refresh();
          }}
          onCancel={() => setCreating(false)}
        />
      )}

      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="mb-3 flex items-center gap-2"><Filter aria-hidden size={18} className="text-slate-500" /><h2 className="font-black text-slate-900">تصفية سجل الأعذار</h2></div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="flex flex-col gap-1 text-sm">
          الحالة
          <select
            data-testid="filter-status"
            onChange={(event) => setFilter("status", event.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2"
          >
            <option value="">الكل</option>
            <option value="PENDING">أعذار سابقة بانتظار الاعتماد</option>
            <option value="APPROVED">معتمد</option>
            <option value="REJECTED">مرفوض</option>
            <option value="CANCELLED">ملغى</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          نوع العذر
          <select
            data-testid="filter-reason"
            onChange={(event) => setFilter("reason_type", event.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2"
          >
            <option value="">الكل</option>
            {Object.entries(REASON_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          من تاريخ
          <input
            type="date"
            data-testid="filter-from"
            onChange={(event) => setFilter("from_date", event.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          إلى تاريخ
          <input
            type="date"
            data-testid="filter-to"
            onChange={(event) => setFilter("to_date", event.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2"
          />
        </label>
        </div>
      </section>

      {list.isPending ? (
        <Spinner />
      ) : (
        <div className="rounded-xl border border-slate-200 bg-white">
          <TableShell
            title="سجل الأعذار"
            description="على الشاشات الصغيرة تظهر السجلات كبطاقات؛ في الشاشات الأوسع يمكن تمرير الجدول أفقيًا."
            className="rounded-none border-0 shadow-none"
          >
          <table className="block w-full text-sm md:table md:min-w-[760px]">
            <caption className="sr-only">سجل الأعذار: الطالب والفترة والنوع والحالة والتغطية والمسجل والتفاصيل</caption>
            <thead className="hidden md:table-header-group">
              <tr className="border-b text-slate-500">
                <th className="p-3 text-start">{studentLabel(schoolType, true)}</th>
                <th className="p-3 text-start">الفترة</th>
                <th className="p-3 text-start">نوع العذر</th>
                <th className="p-3 text-start">الحالة</th>
                <th className="p-3 text-start">الحصص المغطاة</th>
                <th className="p-3 text-start">المسجل</th>
                <th className="p-3 text-start"></th>
              </tr>
            </thead>
            <tbody className="grid gap-3 p-3 md:table-row-group md:p-0" data-testid="excuses-rows">
              {(list.data?.results ?? []).map((row) => (
                <tr key={row.id} className="grid grid-cols-2 gap-3 rounded-2xl border border-slate-200 p-4 md:table-row md:border-x-0 md:border-t-0 md:p-0" data-testid={`excuse-row-${row.id}`}>
                  <td className="col-span-2 p-0 md:table-cell md:p-3">
                    <span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">{studentLabel(schoolType, true)}</span>
                    <strong>{row.student.full_name}</strong>
                    <span className="block text-xs text-slate-500">
                      {row.student.grade_name ?? "—"} / {row.student.section_name ?? "—"}
                    </span>
                  </td>
                  <td className="col-span-2 p-0 md:table-cell md:p-3">
                    <span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">الفترة</span>
                    {row.date_from
                      ? row.date_from === row.date_to
                        ? formatDate(row.date_from)
                        : `${formatDate(row.date_from)} — ${formatDate(row.date_to!)}`
                      : "—"}
                  </td>
                  <td className="p-0 md:table-cell md:p-3"><span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">نوع العذر</span>{row.reason_type_label}</td>
                  <td className="p-0 md:table-cell md:p-3">
                    <span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">الحالة</span>
                    <StatusBadge status={row.status} label={row.status_label} />
                  </td>
                  <td className="p-0 md:table-cell md:p-3"><span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">الحصص المغطاة</span>{row.active_coverage_count} حصة</td>
                  <td className="p-0 md:table-cell md:p-3"><span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">المسجل</span>{row.recorded_by_name ?? "—"}</td>
                  <td className="col-span-2 p-0 md:table-cell md:p-3">
                    <button
                      type="button"
                      className="min-h-10 w-full rounded-xl bg-blue-50 px-3 font-bold text-blue-700 md:w-auto md:bg-transparent md:underline"
                      data-testid={`open-excuse-${row.id}`}
                      onClick={() => setSelected(selected === row.id ? null : row.id)}
                    >
                      التفاصيل
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </TableShell>
          {(list.data?.results.length ?? 0) === 0 && <div className="p-4"><EmptyState title="لا توجد أعذار مطابقة" description={`غيّر معايير البحث أو أضف عذرًا جديدًا ${schoolType === "GIRLS" ? "للطالبة" : "للطالب"} عند توفر المستند المؤيد.`} testId="no-excuses" compact /></div>}
          <div className="flex flex-col gap-3 border-t border-slate-100 p-3 text-sm sm:flex-row sm:items-center sm:justify-between">
            <span className="text-slate-500">
              صفحة {page} من {totalPages}
            </span>
            <div className="grid grid-cols-2 gap-2 sm:flex">
              <Button
                variant="secondary"
                disabled={page <= 1}
                onClick={() => setFilters((f) => ({ ...f, page: page - 1 }))}
              >
                السابق
              </Button>
              <Button
                variant="secondary"
                disabled={page >= totalPages}
                onClick={() => setFilters((f) => ({ ...f, page: page + 1 }))}
              >
                التالي
              </Button>
            </div>
          </div>
        </div>
      )}

      {selected !== null && (
        <ExcuseDetailCard
          key={`${schoolId}-${selected}`}
          excuseId={selected}
          canManage={canManage}
          onChanged={refresh}
          onClose={() => {
            document.querySelector<HTMLButtonElement>(`[data-testid="open-excuse-${selected}"]`)?.focus();
            setSelected(null);
          }}
        />
      )}
    </div>
  );
}

export function StatusBadge({ status, label }: { status: string; label: string }) {
  const tone =
    status === "APPROVED"
      ? "bg-emerald-100 text-emerald-800"
      : status === "REJECTED"
        ? "bg-red-100 text-red-800"
        : status === "CANCELLED"
          ? "bg-slate-200 text-slate-700"
          : "bg-amber-100 text-amber-900";
  return <span className={`rounded-full px-2 py-1 text-xs ${tone}`}>{label}</span>;
}

export function useExcuseMutation<TArgs extends unknown[], TResult>(
  fn: (...args: TArgs) => Promise<TResult>,
  onDone: () => void,
) {
  return useMutation({ mutationFn: (args: TArgs) => fn(...args), onSuccess: onDone });
}
