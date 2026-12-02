import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArrowRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { ApiError } from "@/api/client";
import { activeJobPollingInterval } from "@/app/polling";
import { Button } from "@/components/Button";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { Pagination } from "@/components/Pagination";
import { Spinner } from "@/components/Spinner";
import { schoolScopedKey, useMe } from "@/features/auth/useMe";
import { useActiveSchoolId } from "@/features/settings/hooks";
import {
  bulkSetStatus,
  createPurge,
  getInactiveStudents,
  getPurgeJob,
  purgePreview,
  type PurgeJob,
  type PurgePreview,
} from "@/features/students/api";
import { studentCountLabel, studentLabel, studentPluralLabel } from "@/utils/roles";
import { studentLifecycleLabel } from "@/features/students/labels";

const FILTERS = [
  { key: "", label: "الكل", girlsLabel: "الكل" },
  { key: "GRADUATED", label: "الخريجون", girlsLabel: "الخريجات" },
  { key: "TRANSFERRED", label: "المنتقلون", girlsLabel: "المنتقلات" },
  { key: "WITHDRAWN", label: "المنسحبون", girlsLabel: "المنسحبات" },
  { key: "INACTIVE", label: "غير النشطين", girlsLabel: "غير النشطات" },
  { key: "missing", label: "سجلات لم تطابق آخر ملف نور", girlsLabel: "سجلات لم تطابق آخر ملف نور" },
] as const;

/** الطلاب غير النشطين: تصنيف، تحديد جماعي، حذف نهائي (مدير فقط). */
export function InactiveStudentsPage() {
  const me = useMe();
  const schoolId = useActiveSchoolId();
  const schoolType = me.data?.active_school?.school_type ?? "BOYS";
  const student = studentLabel(schoolType, true);
  const girls = schoolType === "GIRLS";
  const studentNumber = `رقم ${student}`;
  const studentsLabel = studentPluralLabel(schoolType);
  const queryClient = useQueryClient();
  const isManager = me.data?.roles.includes("SCHOOL_MANAGER") ?? false;
  const [searchParams, setSearchParams] = useSearchParams();

  const [filter, setFilter] = useState<string>(() =>
    searchParams.get("filter") === "missing" ? "missing" : "",
  );
  const jobParam = Number(searchParams.get("import_job_id"));
  const importJobId = filter === "missing" && Number.isSafeInteger(jobParam) && jobParam > 0 ? jobParam : undefined;
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [preview, setPreview] = useState<PurgePreview | null>(null);
  const [confirmText, setConfirmText] = useState("");
  const [activeJobId, setActiveJobId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [purgeNotice, setPurgeNotice] = useState<string | null>(null);
  const previewInFlight = useRef(false);
  const confirmationInFlight = useRef(false);

  const students = useQuery({
    queryKey: schoolScopedKey(schoolId, "inactive-students", { filter, page, search, importJobId }),
    queryFn: ({ signal }) =>
      getInactiveStudents(
        {
          page,
          status: filter && filter !== "missing" ? filter : undefined,
          missing_last_import: filter === "missing",
          import_job_id: importJobId,
          search,
        },
        signal,
      ),
    enabled: schoolId > 0,
  });

  const purgeJob = useQuery({
    queryKey: schoolScopedKey(schoolId, "purge-job", activeJobId ?? 0),
    queryFn: ({ signal }) => getPurgeJob(activeJobId!, signal),
    enabled: activeJobId !== null,
    refetchInterval: activeJobPollingInterval(["PENDING", "RUNNING"]),
    refetchIntervalInBackground: false,
  });

  function fail(e: unknown, fallback: string) {
    setError(e instanceof ApiError ? e.message : fallback);
  }

  const refresh = () => {
    setSelected(new Set());
    void queryClient.invalidateQueries({
      queryKey: schoolScopedKey(schoolId, "inactive-students"),
    });
    void queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "students") });
  };

  function handlePurgeError(e: unknown, fallback: string) {
    if (e instanceof ApiError) {
      if (["PURGE_SELECTION_GONE", "PURGE_PREVIEW_STALE", "STUDENT_NOT_FOUND"].includes(e.code)) {
        setPage(1);
        refresh();
      }
      if (e.code === "PURGE_SELECTION_GONE") {
        setError(null);
        setPurgeNotice(e.message);
        return;
      }
    }
    fail(e, fallback);
  }

  const statusMutation = useMutation({
    mutationFn: ({ ids, status }: { ids: number[]; status: string }) =>
      bulkSetStatus(ids, status),
    onSuccess: () => {
      setError(null);
      refresh();
    },
    onError: (e) => fail(e, "تعذر تغيير الحالة."),
  });

  const previewMutation = useMutation({
    mutationFn: (ids: number[]) => purgePreview(ids),
    onSuccess: (data, ids) => {
      if (data.summary.students !== ids.length) {
        setError("تعذر مطابقة معاينة الحذف مع التحديد. أعد تحديد السجلات.");
        refresh();
        return;
      }
      setError(null);
      setPreview(data);
      setConfirmText("");
    },
    onError: (e) => handlePurgeError(e, "تعذرت معاينة الحذف."),
    onSettled: () => { previewInFlight.current = false; },
  });

  const purgeMutation = useMutation({
    mutationFn: (token: string) => createPurge(token, filter || "MANUAL_SELECTION"),
    retry: (count, e) => count < 1 && e instanceof ApiError && (e.status === 0 || e.status >= 500),
    onSuccess: (job: PurgeJob) => {
      setError(null);
      setPreview(null);
      queryClient.setQueryData(schoolScopedKey(schoolId, "purge-job", job.id), job);
      setActiveJobId(job.id);
      setSelected(new Set());
      setPage(1);
    },
    onError: (e) => {
      setPreview(null);
      handlePurgeError(e, "تعذر بدء الحذف.");
    },
    onSettled: () => { confirmationInFlight.current = false; },
  });

  const rows = students.data?.results ?? [];
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const selectedRows = rows.filter((row) => selected.has(row.id));
  const selectedArePurgeable =
    selected.size > 0 &&
    selectedRows.length === selected.size &&
    selectedRows.every((row) => row.status !== "ACTIVE");
  const selectedHavePossibleMatches =
    filter === "missing" && selectedRows.some((row) => row.same_name_other_masks?.length);
  const expectedConfirm = preview ? `حذف ${preview.summary.students} ${studentCountLabel(schoolType)}` : "";
  const jobData = purgeJob.data;
  const finishedJobId = jobData && ["COMPLETED", "PARTIALLY_FAILED", "FAILED"].includes(jobData.status)
    ? jobData.id
    : null;
  const jobDone = finishedJobId !== null;

  function requestPurgePreview(ids: number[]) {
    if (ids.length === 0 || preview || previewInFlight.current || confirmationInFlight.current) return;
    previewInFlight.current = true;
    setPurgeNotice(null);
    previewMutation.mutate(ids);
  }

  function confirmPurge() {
    if (!preview || confirmText.trim() !== expectedConfirm || confirmationInFlight.current) return;
    confirmationInFlight.current = true;
    purgeMutation.mutate(preview.confirmation_token);
  }

  useEffect(() => {
    if (finishedJobId !== null) {
      void queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "inactive-students") });
      void queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "students") });
    }
  }, [finishedJobId, queryClient, schoolId]);

  return (
    <div className="ds-page">
      <PageHeader
        icon={Archive}
        eyebrow="السجل الأكاديمي"
        title={filter === "missing" ? importJobId ? "مراجعة السجلات غير المطابقة لهذه العملية" : "مراجعة سجلات لم تطابق آخر ملف نور" : `${studentsLabel} ${schoolType === "GIRLS" ? "غير النشطات" : "غير النشطين"}`}
        description={filter === "missing"
          ? `تعتمد المطابقة على رقم ${student}. قد يرد الاسم نفسه في الملف برقم مختلف. راجع كل سجل قبل تغيير حالته.`
          : isManager
            ? "راجع سجلات التخرج والانتقال والانسحاب قبل اتخاذ إجراء جماعي."
            : `اطّلع على حالات ${studentsLabel} خارج القيد النشط وسجل الانتقال أو التخرج.`}
        tone="operational"
        badge={isManager ? "إدارة السجل" : "عرض فقط"}
        meta={<span>{students.data ? `${students.data.count} سجلًا` : "جارٍ تحميل السجلات"}</span>}
        actions={(
          <Link
            to="/students"
            className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-white/10 px-4 text-sm font-bold text-white ring-1 ring-white/15 transition hover:bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            <ArrowRight aria-hidden size={17} />
            {studentsLabel} {schoolType === "GIRLS" ? "النشطات" : "النشطون"}
          </Link>
        )}
        testId="inactive-students-header"
      />

      <div className="flex flex-col gap-1 sm:block">
        <label htmlFor="inactive-search" className="sm:me-2 text-sm font-medium text-slate-700">
          بحث بالاسم
        </label>
        <input
          id="inactive-search"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
            setSelected(new Set());
          }}
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:w-auto"
        />
      </div>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="فلاتر الحالة">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            role="tab"
            aria-selected={filter === f.key}
            onClick={() => {
              setFilter(f.key);
              setSearchParams(f.key === "missing" && importJobId
                ? { filter: f.key, import_job_id: String(importJobId) }
                : f.key ? { filter: f.key } : {});
              setPage(1);
              setSelected(new Set());
            }}
            className={`rounded-full px-3 py-1 text-sm ${
              filter === f.key
                ? "bg-blue-600 text-white"
                : "bg-slate-100 text-slate-600 hover:bg-slate-200"
            }`}
          >
            {f.key === "missing" && importJobId ? "السجلات غير المطابقة لهذه العملية" : girls ? f.girlsLabel : f.label}
          </button>
        ))}
      </div>

      {filter === "missing" && (
        <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
          <p className="font-bold">{importJobId
            ? "هذه سجلات لم تطابق ملف العملية المحددة، وقد تتكرر أسماؤها فيه."
            : "هذه أرقام سجلات لم تطابق آخر ملف معتمد، وقد تتكرر أسماؤها فيه."}</p>
          <p className="mt-1">
            قارن رقم {student} المقنّع وسجل الحضور قبل أي تصنيف أو حذف؛ وجود الاسم في الملف
            لا يثبت تطابق المعرّف، وقد يحتوي السجل القديم على بيانات يجب الحفاظ عليها.
          </p>
        </div>
      )}

      {error && (
        <p role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">
          {error}
        </p>
      )}
      {purgeNotice && (
        <p role="status" className="mb-3 rounded-lg bg-slate-100 p-3 text-sm text-slate-700">
          {purgeNotice}
        </p>
      )}

      {/* شريط تقدم الحذف الجاري */}
      {activeJobId !== null && jobData && (
        <section
          className={`mb-4 rounded-xl border p-4 shadow-sm ${
            jobDone
              ? jobData.status === "COMPLETED"
                ? "border-emerald-200 bg-emerald-50"
                : "border-amber-300 bg-amber-50"
              : "border-blue-200 bg-blue-50"
          }`}
          data-testid="purge-progress"
        >
          <p className="mb-1 font-bold">
            {jobData.status === "RUNNING" || jobData.status === "PENDING"
              ? `جارٍ حذف بيانات ${studentsLabel}...`
              : jobData.status === "COMPLETED"
                ? "اكتمل الحذف النهائي"
                : jobData.status === "PARTIALLY_FAILED"
                  ? "اكتمل الحذف جزئيًا — ملفات بحاجة لتنظيف لاحق"
                  : "فشل الحذف"}
          </p>
          <p className="text-sm text-slate-700">
            {jobData.processed_students} / {jobData.total_students}
            {jobDone && <> — سجلات محذوفة: {jobData.db_records_deleted}</>}
          </p>
          {jobDone && (
            <Button variant="secondary" className="mt-2" onClick={() => setActiveJobId(null)}>
              إغلاق
            </Button>
          )}
        </section>
      )}

      {/* إجراءات جماعية للمدير */}
      {isManager && (
        <div className="mb-4 flex flex-col items-stretch gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:flex-row sm:flex-wrap sm:items-center">
          <span className="text-sm text-slate-600">المحددون: {selected.size}</span>
          <Button
            variant="secondary"
            className="md:hidden"
            disabled={rows.length === 0}
            onClick={() => setSelected(allSelected ? new Set() : new Set(rows.map((row) => row.id)))}
          >
            {allSelected ? "إلغاء تحديد المعروض" : "تحديد المعروض"}
          </Button>
          {filter === "missing" && (
            <>
              <Button
                variant="secondary"
                disabled={selected.size === 0 || selectedHavePossibleMatches || statusMutation.isPending}
                onClick={() =>
                  statusMutation.mutate({ ids: [...selected], status: "TRANSFERRED" })
                }
              >
                {girls ? "تعيين كمنتقلات" : "تعيين كمنتقلين"}
              </Button>
              <Button
                variant="secondary"
                disabled={selected.size === 0 || selectedHavePossibleMatches || statusMutation.isPending}
                onClick={() =>
                  statusMutation.mutate({ ids: [...selected], status: "GRADUATED" })
                }
              >
                {girls ? "تعيين كخريجات" : "تعيين كخريجين"}
              </Button>
              <Button
                variant="danger"
                disabled={!selectedArePurgeable || selectedHavePossibleMatches || previewMutation.isPending}
                onClick={() => requestPurgePreview([...selected])}
                title={
                  selected.size > 0 && !selectedArePurgeable
                    ? `صنّف ${studentsLabel} ${schoolType === "GIRLS" ? "كمنتقلات أو خريجات" : "كمنتقلين أو متخرجين"} أولًا`
                    : undefined
                }
              >
                {girls ? "حذف المحددات نهائيًا" : "حذف المحددين نهائيًا"}
              </Button>
              {selected.size > 0 && !selectedArePurgeable && (
                <span className="text-xs text-amber-800">
                  الحذف النهائي يتاح بعد تصنيف {student} وإغلاق القيد النشط.
                </span>
              )}
              {selectedHavePossibleMatches && (
                <span className="text-xs text-amber-800">
                  يوجد اسم مطابق برقم آخر ضمن التحديد؛ راجع السجلات المرتبطة قبل تغيير الحالة أو الحذف.
                </span>
              )}
            </>
          )}
          {filter !== "missing" && (
            <Button
              variant="danger"
              disabled={selected.size === 0 || previewMutation.isPending}
              onClick={() => requestPurgePreview([...selected])}
            >
              {girls ? "حذف المحددات نهائيًا" : "حذف المحددين نهائيًا"}
            </Button>
          )}
          {(filter === "GRADUATED" || filter === "TRANSFERRED") && rows.length > 0 && (
            <Button
              variant="danger"
              disabled={previewMutation.isPending}
              onClick={() => requestPurgePreview(rows.map((r) => r.id))}
            >
              {filter === "GRADUATED"
                ? `حذف جميع ${girls ? "الخريجات المعروضات" : "الخريجين المعروضين"} (${rows.length})`
                : `حذف جميع ${girls ? "المنتقلات المعروضات" : "المنتقلين المعروضين"} (${rows.length})`}
            </Button>
          )}
        </div>
      )}

      {students.isPending && <Spinner />}
      {students.isError && <ErrorState error={students.error} />}

      {students.data && (
        <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="md:overflow-x-auto">
            <table className="block w-full text-sm md:table md:min-w-150">
              <thead className="hidden md:table-header-group">
                <tr className="border-b border-slate-200 text-slate-500">
                  {isManager && (
                    <th className="p-3">
                      <input
                        type="checkbox"
                        aria-label="تحديد الكل"
                        checked={allSelected}
                        onChange={(e) =>
                          setSelected(
                            e.target.checked ? new Set(rows.map((r) => r.id)) : new Set(),
                          )
                        }
                        className="size-4"
                      />
                    </th>
                  )}
                  <th className="p-3 text-start">الاسم</th>
                  <th className="p-3 text-start">{studentNumber}</th>
                  <th className="p-3 text-start">آخر صف/فصل</th>
                  <th className="p-3 text-start">الحالة</th>
                  <th className="p-3 text-start">تاريخ الخروج</th>
                </tr>
              </thead>
              <tbody className="grid gap-3 p-3 md:table-row-group md:p-0" data-testid="inactive-table-body">
                {rows.map((student) => (
                  <tr key={student.id} className="grid grid-cols-2 gap-3 rounded-2xl border border-slate-200 p-4 md:table-row md:border-x-0 md:border-t-0 md:p-0">
                    {isManager && (
                      <td className="col-span-2 flex items-center gap-2 p-0 md:table-cell md:p-3">
                        <input
                          type="checkbox"
                          aria-label={`تحديد ${student.full_name} ${student.national_id_masked}`}
                          checked={selected.has(student.id)}
                          onChange={(e) => {
                            const next = new Set(selected);
                            if (e.target.checked) next.add(student.id);
                            else next.delete(student.id);
                            setSelected(next);
                          }}
                          className="size-4"
                        />
                        <span className="text-xs font-bold text-slate-500 md:hidden">تحديد السجل</span>
                      </td>
                    )}
                    <td className="col-span-2 p-0 font-medium md:table-cell md:p-3">
                      <span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">الاسم</span>
                      {student.full_name}
                      {filter === "missing" && student.same_name_other_masks?.length ? (
                        <span className="mt-1 block text-xs font-normal text-amber-800">
                          الاسم نفسه في سجل آخر: <span dir="ltr">{student.same_name_other_masks.join("، ")}</span>
                        </span>
                      ) : null}
                    </td>
                    <td className="p-0 md:table-cell md:p-3" dir="ltr"><span className="mb-1 block text-xs font-bold text-slate-500 md:hidden" dir="rtl">{studentNumber}</span>{student.national_id_masked}</td>
                    <td className="p-0 md:table-cell md:p-3">
                      <span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">آخر صف/فصل</span>
                      {student.grade ? `${student.grade.name} / ${student.section?.name}${student.section?.department ? ` / ${student.section.department}` : ""}` : "—"}
                    </td>
                    <td className="p-0 md:table-cell md:p-3">
                      <span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">الحالة</span>
                      {studentLifecycleLabel(student.status, schoolType)}
                    </td>
                    <td className="col-span-2 p-0 md:table-cell md:p-3"><span className="mb-1 block text-xs font-bold text-slate-500 md:hidden">تاريخ الخروج</span>{student.exit_date ?? "—"}</td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr className="block">
                    <td colSpan={isManager ? 6 : 5} className="block p-6 text-center text-slate-400">
                      {schoolType === "GIRLS"
                        ? (schoolType === "GIRLS" ? "لا توجد طالبات مطابقات." : "لا يوجد طلاب مطابقون.")
                        : "لا يوجد طلاب مطابقون."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="border-t border-slate-100 p-3 text-sm text-slate-500">
            الإجمالي: {students.data.count}
          </div>
        </div>
      )}

      <Pagination
        page={page}
        hasPrevious={page > 1}
        hasNext={Boolean(students.data?.next)}
        onChange={(nextPage) => {
          setPage(nextPage);
          setSelected(new Set());
        }}
      />

      {/* حوار تأكيد الحذف النهائي */}
      {preview && (
        <div
          className="fixed inset-0 z-20 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="تأكيد الحذف النهائي"
        >
          {/* الملخص ينمو بنمو خطوات الحذف — بلا تمرير داخلي يخرج زر التأكيد من الشاشة */}
          <div className="max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto rounded-lg bg-white p-6 shadow-xl">
            <h3 className="mb-2 text-lg font-bold text-red-700">حذف نهائي</h3>
            <p className="mb-3 text-sm text-slate-700">
              سيتم حذف بيانات {preview.summary.students} {studentCountLabel(schoolType)} نهائيًا.
            </p>
            <ul className="mb-3 space-y-1 text-sm text-slate-600" data-testid="purge-summary">
              {Object.entries(preview.summary)
                .filter(([key]) => !["students", "database_records"].includes(key))
                .map(([key, value]) => (
                  <li key={key}>
                    {key}: {value}
                  </li>
                ))}
              <li>إجمالي سجلات قاعدة البيانات: {preview.summary.database_records}</li>
            </ul>
            <p className="mb-3 rounded-lg bg-red-50 p-2 text-sm font-medium text-red-700">
              لن يمكن استعادة هذه البيانات من المنصة بعد إتمام العملية.
            </p>
            <label className="mb-1 block text-sm font-medium text-slate-700">
              اكتب: {expectedConfirm}
            </label>
            <input
              dir="rtl"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              className="mb-4 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              data-testid="purge-confirm-input"
            />
            <div className="flex gap-2">
              <Button
                variant="danger"
                disabled={confirmText.trim() !== expectedConfirm || purgeMutation.isPending}
                onClick={confirmPurge}
              >
                {purgeMutation.isPending ? "جارٍ البدء..." : "حذف نهائي"}
              </Button>
              <Button variant="secondary" onClick={() => setPreview(null)}>
                إلغاء
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
