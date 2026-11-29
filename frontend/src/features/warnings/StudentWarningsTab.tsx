import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, FileSpreadsheet, Printer } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

import { Button } from "@/components/Button";
import { ErrorState } from "@/components/ErrorState";
import { Spinner } from "@/components/Spinner";
import { schoolScopedKey, useMe } from "@/features/auth/useMe";
import { documentDownloadUrl, documentPrintUrl } from "@/features/documents/api";
import { getYears } from "@/features/settings/api";
import {
  WARNING_TYPE_LABELS,
  WARNING_TYPE_UNITS,
  downloadWarningHistory,
  getWarningDetail,
  getWarningHistory,
  voidWarning,
  type WarningRow,
  type WarningType,
} from "@/features/warnings/api";

const warningDate = new Intl.DateTimeFormat("ar-SA", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Riyadh",
});
const filterClass = "mt-1 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900";

export function WarningHistory({ studentId, schoolHistory = false }: { studentId?: number; schoolHistory?: boolean }) {
  const me = useMe();
  const queryClient = useQueryClient();
  const schoolId = me.data?.active_school?.id ?? 0;
  const schoolType = me.data?.active_school?.school_type ?? "BOYS";
  const canVoid = me.data?.roles.includes("SCHOOL_MANAGER") ?? false;
  const [openId, setOpenId] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [type, setType] = useState<WarningType | "">("");
  const [status, setStatus] = useState<WarningRow["status"] | "">("");
  const [year, setYear] = useState("");
  const [voidReason, setVoidReason] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [voiding, setVoiding] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const filters = { student: studentId, warning_type: type, status, academic_year: year };

  const years = useQuery({
    queryKey: schoolScopedKey(schoolId, "academic-years"),
    queryFn: ({ signal }) => getYears(signal),
    enabled: schoolHistory && schoolId > 0,
  });

  const list = useQuery({
    queryKey: schoolScopedKey(schoolId, "warnings", "history", filters, page),
    queryFn: ({ signal }) => getWarningHistory(filters, page, signal),
    enabled: schoolId > 0,
  });

  const detail = useQuery({
    queryKey: schoolScopedKey(schoolId, "warnings", "detail", openId),
    queryFn: ({ signal }) => getWarningDetail(openId as number, signal),
    enabled: schoolId > 0 && openId !== null,
  });

  const rows = list.data?.results ?? [];
  const counts = list.data?.issued_counts ?? {};
  const count = (type: WarningType) => counts[type] ?? rows.filter(
    (row) => row.warning_type === type && row.status === "ISSUED",
  ).length;
  const changePage = (next: number) => {
    setOpenId(null);
    setVoidReason("");
    setError(null);
    setPage(next);
  };
  const exportHistory = async () => {
    setExportError("");
    setExporting(true);
    try {
      await downloadWarningHistory(filters);
    } catch (error) {
      setExportError(error instanceof Error && error.name === "Error" ? error.message : "تعذّر تنزيل سجل الإنذارات.");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-3" data-testid={schoolHistory ? "warning-history" : "student-warnings-tab"}>
      {schoolHistory ? (
        <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-slate-700" role="status">
              {list.data ? `عدد النتائج ${list.data.count}` : "الإنذارات الصادرة والملغاة"}
            </p>
            <Button variant="secondary" loading={exporting} loadingLabel="جارٍ تجهيز السجل…" disabled={!list.data?.count} onClick={() => void exportHistory()}>
              <FileSpreadsheet aria-hidden size={17} /> تصدير Excel
            </Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-sm font-medium text-slate-700">
              نوع الإنذار
              <select className={filterClass} value={type} onChange={(e) => { setType(e.target.value as typeof type); changePage(1); }}>
                <option value="">كل الأنواع</option>
                {Object.entries(WARNING_TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="text-sm font-medium text-slate-700">
              حالة الإنذار
              <select className={filterClass} value={status} onChange={(e) => { setStatus(e.target.value as typeof status); changePage(1); }}>
                <option value="">كل الحالات</option>
                <option value="ISSUED">صادر</option>
                <option value="VOIDED">ملغى</option>
              </select>
            </label>
            <label className="text-sm font-medium text-slate-700">
              العام الدراسي
              <select className={filterClass} value={year} onChange={(e) => { setYear(e.target.value); changePage(1); }}>
                <option value="">كل الأعوام</option>
                {years.data?.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>
          </div>
          {years.isError && <p className="text-sm text-amber-800">تعذّر تحميل الأعوام الدراسية.</p>}
          {exportError && <p className="text-sm text-red-800" role="alert">{exportError}</p>}
        </section>
      ) : list.data && (
        <p className="text-sm text-slate-700" data-testid="warnings-summary">
          إنذارات الغياب: {count("UNEXCUSED_FULL_DAY_ABSENCE")} · إنذارات التأخر: {count("MORNING_LATE_OCCURRENCES")}
        </p>
      )}
      {error != null && <ErrorState error={error} />}

      {list.isPending ? <Spinner label="جارٍ تحميل سجل الإنذارات…" /> : list.isError ? (
        <><ErrorState error={list.error} />{page > 1 && <Button variant="secondary" onClick={() => changePage(1)}>العودة إلى الصفحة الأولى</Button>}</>
      ) : rows.length === 0 ? (
        <p className="rounded-xl border border-slate-200 bg-white p-6 text-slate-600 shadow-sm">
          {schoolHistory ? "لا توجد إنذارات مطابقة للفلاتر." : `لا توجد إنذارات مسجّلة ${schoolType === "GIRLS" ? "لهذه الطالبة" : "لهذا الطالب"}.`}
        </p>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white shadow-sm">
          {rows.map((row) => (
            <li key={row.id} className="p-3" data-testid={`warning-${row.id}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  {schoolHistory && (
                    <Link className="font-bold text-teal-800 underline decoration-teal-300 underline-offset-4" to={`/students/${row.student_id}/attendance?tab=warnings`}>
                      {row.student_name}
                    </Link>
                  )}
                  <p className="font-medium text-slate-800">
                    {row.level_label} — {row.warning_type_label}
                  </p>
                  <p className="text-xs text-slate-500">
                    {warningDate.format(new Date(row.issued_at))} · صدر عند{" "}
                    {row.metric_value_at_issue}{" "}
                    {WARNING_TYPE_UNITS[row.warning_type]} (الحد {row.threshold_at_issue})
                    {row.issued_by && ` · بواسطة ${row.issued_by}`}
                  </p>
                  {schoolHistory && <p className="mt-1 text-xs text-slate-600">{[row.grade_name, row.section_name, row.academic_year].filter(Boolean).join(" · ")}</p>}
                </div>
                <span
                  className={`rounded-full px-3 py-1 text-sm ${
                    row.status === "ISSUED"
                      ? "bg-green-100 text-green-800"
                      : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {row.status === "ISSUED" ? "صادر" : "ملغى"}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {row.status === "ISSUED" && row.document_id && (
                    <>
                      <a href={documentPrintUrl(row.document_id)} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1.5 px-2 text-sm font-bold text-teal-800"><Printer aria-hidden size={16} /> عرض وطباعة</a>
                      <a href={documentDownloadUrl(row.document_id)} className="inline-flex min-h-11 items-center gap-1.5 px-2 text-sm font-bold text-teal-800"><Download aria-hidden size={16} /> تنزيل PDF</a>
                    </>
                  )}
                  <Button
                    variant="secondary"
                    aria-expanded={openId === row.id}
                    onClick={() => { setOpenId(openId === row.id ? null : row.id); setVoidReason(""); setError(null); }}
                    data-testid={`details-${row.id}`}
                  >
                    {openId === row.id ? "إخفاء التفاصيل" : "التفاصيل"}
                  </Button>
                </div>
              </div>

              {openId === row.id && detail.isPending && <Spinner label="جارٍ تحميل تفاصيل الإنذار…" />}
              {openId === row.id && detail.isError && <ErrorState error={detail.error} />}
              {openId === row.id && detail.isSuccess && (
                <div
                  className="mt-3 space-y-2 rounded-lg bg-slate-50 p-3 text-sm"
                  data-testid={`detail-${row.id}`}
                >
                  <p>
                    عند الإصدار:{" "}
                    <span className="font-bold">{detail.data.metric_value_at_issue}</span>{" "}
                    {WARNING_TYPE_UNITS[row.warning_type]} · حاليًا:{" "}
                    <span className="font-bold">{detail.data.current_metric_value}</span>{" "}
                    {WARNING_TYPE_UNITS[row.warning_type]}
                  </p>
                  {detail.data.metric_drifted && detail.data.status === "ISSUED" && (
                    <p className="text-amber-800" data-testid={`drift-${row.id}`}>
                      تغيّر المقياس بعد إصدار الإنذار.
                    </p>
                  )}
                  <p className="text-slate-600">
                    الصف/الفصل وقت الإصدار: {row.grade_name} / {row.section_name} · العام:{" "}
                    {detail.data.academic_year}
                  </p>
                  {row.notes && <p className="text-slate-600">ملاحظات: {row.notes}</p>}
                  {!!detail.data.detail_rows?.length && (
                    <details className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                      <summary className="cursor-pointer py-1 font-bold text-slate-800">
                        {row.warning_type === "UNEXCUSED_FULL_DAY_ABSENCE" ? "أيام الغياب المحتسبة وقت الإصدار" : "حالات التأخر المحتسبة وقت الإصدار"}
                      </summary>
                      <ul className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {detail.data.detail_rows.map((entry) => (
                          <li className="rounded-lg bg-slate-50 p-2 text-slate-700" key={entry.date}>
                            {entry.weekday} <time dir="ltr" dateTime={entry.date}>{entry.date}</time>
                            {entry.arrival_time && <span className="block text-xs">الوصول <bdi>{entry.arrival_time}</bdi> · {entry.late_minutes} دقيقة تأخر</span>}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  {detail.data.status === "VOIDED" && (
                    <p className="text-slate-600">
                      ألغي{detail.data.voided_at && ` في ${warningDate.format(new Date(detail.data.voided_at))}`}
                      {detail.data.voided_by && ` بواسطة ${detail.data.voided_by}`}
                      {detail.data.void_reason && ` — ${detail.data.void_reason}`}
                    </p>
                  )}
                  {canVoid && detail.data.status === "ISSUED" && (
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        value={voidReason}
                        maxLength={300}
                        onChange={(e) => setVoidReason(e.target.value)}
                        placeholder="سبب الإلغاء"
                        aria-label="سبب الإلغاء"
                        className="rounded-lg border border-slate-300 px-2 py-1 text-sm"
                        data-testid={`void-reason-${row.id}`}
                      />
                      <Button
                        variant="danger"
                        loading={voiding}
                        disabled={!voidReason.trim()}
                        onClick={() => {
                          setError(null);
                          setVoiding(true);
                          void voidWarning(row.id, voidReason.trim())
                            .then(async () => {
                              setVoidReason("");
                              if (status === "ISSUED" && rows.length === 1 && page > 1) changePage(page - 1);
                              await Promise.all(["warnings", "dashboard", "documents", "student-actions"].map((key) =>
                                queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, key) }),
                              ));
                            })
                            .catch(setError)
                            .finally(() => setVoiding(false));
                        }}
                        data-testid={`void-${row.id}`}
                      >
                        إلغاء الإنذار
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {list.data && (list.data.previous || list.data.next) && (
        <nav aria-label="صفحات سجل الإنذارات" className="flex items-center justify-center gap-3 text-sm">
          <Button variant="secondary" disabled={!list.data.previous} onClick={() => changePage(page - 1)}>السابق</Button>
          <span>صفحة {page}</span>
          <Button variant="secondary" disabled={!list.data.next} onClick={() => changePage(page + 1)}>التالي</Button>
        </nav>
      )}
    </div>
  );
}

export function StudentWarningsTab({ studentId }: { studentId: number }) {
  return <WarningHistory key={studentId} studentId={studentId} />;
}
