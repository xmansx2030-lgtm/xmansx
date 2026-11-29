import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, CalendarDays, Download, FileText, Filter, LoaderCircle, Printer, RotateCcw, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { Button } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { MetricCard } from "@/components/MetricCard";
import { PageHeader } from "@/components/PageHeader";
import { Spinner } from "@/components/Spinner";
import { schoolScopedKey, useMe } from "@/features/auth/useMe";
import {
  documentDownloadUrl,
  documentPrintUrl,
  generateDocument,
  retryDocument,
  WARNING_LEVEL_DOCUMENT,
  type DocumentRow,
} from "@/features/documents/api";
import { getGrades } from "@/features/students/api";
import { WarningHistory } from "@/features/warnings/StudentWarningsTab";
import type {
  EligibilityRow,
  WarningLevel,
  WarningRow,
  WarningType,
} from "@/features/warnings/api";
import { roleLabel, studentPluralLabel } from "@/utils/roles";
import {
  LEVEL_LABELS,
  WARNING_TYPE_LABELS,
  WARNING_TYPE_UNITS,
  getEligibility,
  issueWarning,
} from "@/features/warnings/api";

const TYPES: WarningType[] = ["UNEXCUSED_FULL_DAY_ABSENCE", "MORNING_LATE_OCCURRENCES"];
const filterSelectClass = "mt-1 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900";
type IssuedWarning = EligibilityRow["issued_warnings"][number];

/** «يحتاج متابعة» — الاكتشاف تلقائي والإصدار قرار صريح من الوكيل/المدير. */
export function WarningsDashboardPage() {
  const me = useMe();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedStudent = Number(searchParams.get("student"));
  const student = Number.isSafeInteger(requestedStudent) && requestedStudent > 0 ? requestedStudent : undefined;
  const showHistory = searchParams.get("view") === "history";
  const linkedType = TYPES.find((value) => value === searchParams.get("warning_type"));
  const viewPath = (history: boolean) => {
    const params = new URLSearchParams(searchParams);
    if (history) params.set("view", "history");
    else params.delete("view");
    return { search: params.toString() };
  };

  return (
    <div className="ds-page">
      <PageHeader
        icon={BellRing}
        eyebrow="المواظبة الطلابية"
        title="الإنذارات"
        description="راجع استحقاق إنذارات الغياب والتأخر، وتابع الإنذارات الصادرة والملغاة."
        tone="operational"
        badge={roleLabel(me.data?.roles.includes("SCHOOL_MANAGER") ? "SCHOOL_MANAGER" : "VICE_PRINCIPAL", me.data?.active_school?.school_type)}
        testId="warnings-workspace-header"
      />
      <nav aria-label="أقسام الإنذارات" className="grid grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-white p-1 sm:w-fit sm:min-w-80">
        {[false, true].map((history) => (
          <Link
            key={String(history)}
            to={viewPath(history)}
            aria-current={showHistory === history ? "page" : undefined}
            className={`rounded-lg px-4 py-2.5 text-center text-sm font-bold focus-visible:outline-teal-700 ${showHistory === history ? "bg-teal-700 text-white" : "text-slate-700 hover:bg-teal-50"}`}
          >
            {history ? "سجل الإنذارات" : "الإنذارات المستحقة"}
          </Link>
        ))}
      </nav>
      {student !== undefined && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-200 bg-teal-50 px-4 py-2 text-sm text-teal-900">
          <p>تُعرض نتائج {me.data?.active_school?.school_type === "GIRLS" ? "الطالبة المحددة" : "الطالب المحدد"}.</p>
          <Button variant="secondary" size="sm" onClick={() => setSearchParams(showHistory ? { view: "history" } : {}, { replace: true })}>عرض جميع {studentPluralLabel(me.data?.active_school?.school_type)}</Button>
        </div>
      )}
      {showHistory ? (
        <WarningHistory key={`${me.data?.active_school?.id}-${student}`} studentId={student} schoolHistory />
      ) : (
        <WarningEligibility key={`${me.data?.active_school?.id}-${student}-${linkedType}`} student={student} linkedType={linkedType} />
      )}
    </div>
  );
}

function WarningEligibility({ student, linkedType }: { student?: number; linkedType?: WarningType }) {
  const me = useMe();
  const queryClient = useQueryClient();
  const schoolId = me.data?.active_school?.id ?? 0;
  const schoolType = me.data?.active_school?.school_type ?? "BOYS";
  const [type, setType] = useState<WarningType | "">(linkedType ?? "");
  const [grade, setGrade] = useState<number | "">("");
  const [status, setStatus] = useState<"due" | "issued" | "all">("due");
  const [page, setPage] = useState(1);
  const [pending, setPending] = useState(false);
  const [documentPending, setDocumentPending] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [issuedResult, setIssuedResult] = useState<{
    warning: WarningRow;
    document: DocumentRow | null;
  } | null>(null);

  const eligibility = useQuery({
    queryKey: schoolScopedKey(schoolId, "warnings", "eligibility", type, grade, status, page, student),
    queryFn: ({ signal }) =>
      getEligibility({ warning_type: type, grade, status, page, student }, signal),
    enabled: schoolId > 0,
  });

  const grades = useQuery({
    queryKey: schoolScopedKey(schoolId, "grades"),
    queryFn: ({ signal }) => getGrades(signal),
    enabled: schoolId > 0,
  });

  const refreshWarnings = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "warnings") }),
    queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "dashboard", "attention") }),
    queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "documents") }),
  ]);

  const issue = (row: EligibilityRow, level: WarningLevel) => {
    setPending(true);
    setError(null);
    setIssuedResult(null);
    void (async () => {
      try {
        const warning = await issueWarning({
          student_id: row.student_id,
          warning_type: row.warning_type,
          level,
        });
        setIssuedResult({ warning, document: null });

        // الإصدار الإداري وقالب الطباعة عمليتان مستقلتان؛ يبقى الإنذار صادرًا
        // حتى لو تعذر محرك PDF، وتظهر حينها إعادة التجهيز بوضوح.
        try {
          const document = await generateDocument({
            student_id: warning.student_id,
            document_type: WARNING_LEVEL_DOCUMENT[warning.level],
            warning_id: warning.id,
          });
          setIssuedResult({ warning, document });
        } catch (documentError) {
          setError(documentError);
        }
        await refreshWarnings();
      } catch (issueError) {
        setError(issueError);
      } finally {
        setPending(false);
      }
    })();
  };

  const prepareDocument = (studentId: number, warning: IssuedWarning) => {
    setDocumentPending(warning.id);
    setError(null);
    const request =
      warning.document?.status === "FAILED"
        ? retryDocument(warning.document.id)
        : generateDocument({
            student_id: studentId,
            document_type: WARNING_LEVEL_DOCUMENT[warning.level],
            warning_id: warning.id,
          });
    void request
      .then(async (document) => {
        if (issuedResult?.warning.id === warning.id) {
          setIssuedResult({ warning: issuedResult.warning, document });
        }
        await refreshWarnings();
      })
      .catch(setError)
      .finally(() => setDocumentPending(null));
  };

  const data = eligibility.data;
  const totalPages = data ? Math.ceil(data.count / data.page_size) : 0;

  return (
    <div className="space-y-4">
      {data && (
        <p className="inline-flex items-center gap-2 text-sm text-slate-600"><CalendarDays aria-hidden size={16} /> العام الدراسي {data.academic_year.name}</p>
      )}

      {data && <section className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="warning-kpis">
        {TYPES.map((current) => (
          <MetricCard
            key={current}
            testId={`kpi-${current}`}
            label={current === "UNEXCUSED_FULL_DAY_ABSENCE" ? "استحقاق إنذار الغياب" : "استحقاق إنذار التأخر"}
            value={data.summary[current]?.due_students ?? 0}
            hint={`صدرت لهم إنذارات: ${data.summary[current]?.issued_students ?? 0}`}
            icon={current === "UNEXCUSED_FULL_DAY_ABSENCE" ? ShieldAlert : BellRing}
            tone={current === "UNEXCUSED_FULL_DAY_ABSENCE" ? "red" : "amber"}
          />
        ))}
      </section>}

      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="mb-3 flex items-center gap-2"><Filter aria-hidden size={18} className="text-slate-500" /><h2 className="font-black text-slate-900">تصفية الاستحقاق</h2></div>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="text-sm font-medium text-slate-700">
            نوع الإنذار
            <select
              value={type}
              onChange={(e) => { setType(e.target.value as typeof type); setPage(1); }}
              className={filterSelectClass}
              data-testid="type-filter"
            >
              <option value="">كل الأنواع</option>
              {TYPES.map((current) => <option key={current} value={current}>{WARNING_TYPE_LABELS[current]}</option>)}
            </select>
          </label>
          <label className="text-sm font-medium text-slate-700">
            الصف
            <select
              value={grade}
              onChange={(e) => { setGrade(e.target.value ? Number(e.target.value) : ""); setPage(1); }}
              className={filterSelectClass}
              data-testid="grade-filter"
            >
              <option value="">كل الصفوف</option>
              {grades.data?.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <label className="text-sm font-medium text-slate-700">
            الحالة
            <select
              value={status}
              onChange={(e) => { setStatus(e.target.value as typeof status); setPage(1); }}
              className={filterSelectClass}
              data-testid="status-filter"
            >
              <option value="due">مستحق</option>
              <option value="issued">صدر له إنذار</option>
              <option value="all">الكل</option>
            </select>
          </label>
        </div>
      </section>

      {eligibility.isPending && <Spinner label="جارٍ حساب الاستحقاق…" />}
      {eligibility.isError && <ErrorState error={eligibility.error} />}
      {error != null && <ErrorState error={error} />}
      {issuedResult && (
        <section
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950 shadow-sm"
          data-testid="issue-result"
          role="status"
        >
          <div className="flex items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-emerald-100 text-emerald-700">
              <FileText aria-hidden size={20} />
            </span>
            <div>
              <p className="font-bold">
                صدر {issuedResult.warning.level_label} {schoolType === "GIRLS" ? "للطالبة" : "للطالب"} {issuedResult.warning.student_name}
              </p>
              <p className="mt-0.5 text-xs text-emerald-800">
                عند {issuedResult.warning.metric_value_at_issue} — النسخة الرسمية محفوظة من بيانات لحظة الإصدار.
              </p>
            </div>
          </div>
          {issuedResult.document?.status === "READY" && (
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={documentPrintUrl(issuedResult.document.id)}
                target="_blank"
                rel="noreferrer"
                data-testid="issued-warning-print"
                className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-emerald-700 px-4 py-2.5 font-bold text-white shadow-sm transition hover:bg-emerald-800"
              >
                <Printer aria-hidden size={18} /> عرض وطباعة الإنذار
              </a>
              <a className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-emerald-200 bg-white px-4 py-2 text-sm font-bold text-emerald-800" href={documentDownloadUrl(issuedResult.document.id)}>
                <Download aria-hidden size={17} /> تنزيل PDF
              </a>
            </div>
          )}
          {issuedResult.document === null && pending && (
            <span className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-emerald-200 bg-white px-4 py-2.5 font-bold text-emerald-800">
              <LoaderCircle aria-hidden size={17} className="animate-spin" /> جارٍ تجهيز نسخة الطباعة…
            </span>
          )}
          {issuedResult.document === null && !pending && (
            <Button
              variant="secondary"
              onClick={() =>
                prepareDocument(issuedResult.warning.student_id, {
                  id: issuedResult.warning.id,
                  level: issuedResult.warning.level,
                  document: null,
                })
              }
              disabled={documentPending === issuedResult.warning.id}
            >
              <RotateCcw aria-hidden size={17} /> إعادة تجهيز نسخة الطباعة
            </Button>
          )}
          {issuedResult.document?.status === "FAILED" && (
            <Button
              variant="secondary"
              onClick={() =>
                prepareDocument(issuedResult.warning.student_id, {
                  id: issuedResult.warning.id,
                  level: issuedResult.warning.level,
                  document: { id: issuedResult.document!.id, status: "FAILED" },
                })
              }
              disabled={documentPending === issuedResult.warning.id}
            >
              <RotateCcw aria-hidden size={17} /> إعادة تجهيز نسخة الطباعة
            </Button>
          )}
        </section>
      )}

      {data && <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        {data.results.length === 0 ? (
          <div className="p-4"><EmptyState title="لا توجد إنذارات ضمن هذا الفلتر" description="يمكنك تغيير الفلاتر أو مراجعة سجل الإنذارات." testId="no-due-students" compact /></div>
        ) : (
          <ul className="divide-y divide-slate-100" data-testid="eligibility-list">
            {data.results.map((row) => {
              const key = `${row.student_id}-${row.warning_type}`;
              return (
                <li key={key} className="space-y-2 p-3" data-testid={`row-${key}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-medium text-slate-800">{row.full_name}</p>
                      <p className="text-xs text-slate-500">
                        {row.grade_name} / {row.section_name}
                      </p>
                    </div>
                    <p className="text-sm text-slate-700">
                      {WARNING_TYPE_LABELS[row.warning_type]}:{" "}
                      <span className="font-bold">{row.current_value}</span>{" "}
                      {WARNING_TYPE_UNITS[row.warning_type]}
                    </p>
                    <p className="text-sm text-slate-600">
                      وصل:{" "}
                      {row.highest_reached_level
                        ? LEVEL_LABELS[row.highest_reached_level]
                        : "—"}
                      {row.issued_levels.length > 0 && (
                        <span className="ms-2">
                          صدر: {row.issued_levels.map((l) => LEVEL_LABELS[l]).join("، ")}
                        </span>
                      )}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {(row.issued_warnings ?? []).map((warning) => {
                      const document = warning.document;
                      const isPreparing = documentPending === warning.id;
                      return (
                        <div
                          key={warning.id}
                          className="flex flex-wrap items-center gap-2 rounded-xl border border-sky-100 bg-sky-50 px-3 py-2"
                          data-testid={`warning-print-${warning.id}`}
                        >
                          <span className="text-xs font-bold text-sky-950">
                            {LEVEL_LABELS[warning.level]}
                          </span>
                          {document?.status === "READY" ? (
                            <>
                              <a
                                href={documentPrintUrl(document.id)}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex min-h-10 items-center gap-1.5 text-xs font-bold text-sky-800 underline decoration-sky-300 underline-offset-4"
                                data-testid={`print-warning-${warning.id}`}
                              >
                                <Printer aria-hidden size={15} /> عرض وطباعة
                              </a>
                              <a className="inline-flex min-h-10 items-center gap-1.5 text-xs font-bold text-sky-800 underline decoration-sky-300 underline-offset-4" href={documentDownloadUrl(document.id)}>
                                <Download aria-hidden size={15} /> تنزيل PDF
                              </a>
                            </>
                          ) : document?.status === "PENDING" || isPreparing ? (
                            <span className="inline-flex items-center gap-1.5 text-xs text-sky-700">
                              <LoaderCircle aria-hidden size={14} className="animate-spin" /> جارٍ تجهيز النسخة…
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => prepareDocument(row.student_id, warning)}
                              className="inline-flex items-center gap-1.5 text-xs font-bold text-sky-800 underline decoration-sky-300 underline-offset-4"
                              data-testid={`prepare-warning-${warning.id}`}
                            >
                              {document?.status === "FAILED" ? (
                                <RotateCcw aria-hidden size={15} />
                              ) : (
                                <FileText aria-hidden size={15} />
                              )}
                              {document?.status === "FAILED" ? "إعادة تجهيز النسخة" : "تجهيز نسخة الطباعة"}
                            </button>
                          )}
                        </div>
                      );
                    })}
                    {(Object.entries(row.levels) as [WarningLevel, { threshold: number; state: string }][])
                      .filter(([, info]) => info.state === "DUE")
                      .map(([level, info]) => (
                        <Button
                          key={level}
                          disabled={!row.is_enabled || pending}
                          onClick={() => issue(row, level)}
                          data-testid={`issue-${key}-${level}`}
                        >
                          إصدار {LEVEL_LABELS[level]} (الحد {info.threshold})
                        </Button>
                      ))}
                    {!row.is_enabled && (
                      <span className="text-xs text-amber-700">
                        هذا النوع غير مفعّل في الإعدادات.
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>}

      {(page > 1 || totalPages > 1) && (
        <div className="flex items-center justify-center gap-3 text-sm">
          <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            السابق
          </Button>
          <span>
            {page <= totalPages ? `صفحة ${page} من ${totalPages}` : "تغيّر عدد النتائج"}
          </span>
          <Button
            variant="secondary"
            disabled={page >= totalPages}
            onClick={() => setPage(page + 1)}
          >
            التالي
          </Button>
        </div>
      )}
    </div>
  );
}
