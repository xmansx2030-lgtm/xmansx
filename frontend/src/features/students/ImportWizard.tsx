import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Check, CircleAlert, FileSpreadsheet, Pencil, ShieldCheck, UploadCloud } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { ApiError } from "@/api/client";
import { activeJobPollingInterval } from "@/app/polling";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import { Modal } from "@/components/Modal";
import { PageHeader } from "@/components/PageHeader";
import { Pagination } from "@/components/Pagination";
import { Spinner } from "@/components/Spinner";
import { ImportCell, ImportFileDetails, ImportHistory, importJobStep, ImportPreviewError, importRowClass, ImportTable, useImportJobSelection } from "@/features/imports/ImportReview";
import { useMinistryCalendarQuery, useYearsQuery } from "@/features/settings/hooks";
import { schoolScopedKey } from "@/features/auth/useMe";
import { useActiveSchoolId, useActiveSchoolType } from "@/features/settings/hooks";
import {
  CATEGORY_LABELS,
  commitImportJob,
  correctImportRow,
  getImportJob,
  getImportHistory,
  getImportPreview,
  getSections,
  MAPPING_LABELS,
  processImportJob,
  uploadImportFile,
  type ImportJob,
  type ImportRowCorrection,
  type MappingField,
  type PreviewRow,
  type SectionItem,
} from "@/features/students/api";
import { studentCountLabel, studentLabel, studentPluralLabel } from "@/utils/roles";

const STEPS = ["رفع الملف", "مطابقة الأعمدة", "المعاينة", "التأكيد", "النتيجة"] as const;

/** معالج استيراد نور — الخطوات: رفع → مطابقة → معاينة → تأكيد → نتيجة.
 *  المفاتيح كلها tenant-aware؛ تبديل المدرسة يفرغ الـ cache (سياسة المرحلة 2)
 *  فيسقط سياق الـ Wizard القديم تلقائيًا. */
export function ImportWizard() {
  const schoolId = useActiveSchoolId();
  const schoolType = useActiveSchoolType();
  const studentsLabel = studentPluralLabel(schoolType);
  const queryClient = useQueryClient();
  const ministry = useMinistryCalendarQuery();
  const years = useYearsQuery(ministry.data?.profile === "NATIONAL");
  const [targetYearId, setTargetYearId] = useState("");
  const { jobId, selectJob } = useImportJobSelection();
  const [view, setView] = useState<{ id: number; step: 1 | 3 } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const jobKey = schoolScopedKey(schoolId, "import-job", jobId ?? 0);

  function fail(e: unknown, fallback: string) {
    setError(e instanceof ApiError || e instanceof Error ? e.message : fallback);
  }

  // Polling أثناء المعالجة في الـ Worker
  const jobQuery = useQuery({
    queryKey: jobKey,
    queryFn: ({ signal }) => getImportJob(jobId!, signal),
    enabled: jobId !== null,
    refetchInterval: activeJobPollingInterval(["PROCESSING", "IMPORTING"]),
    refetchIntervalInBackground: false,
  });
  const job = jobQuery.data;
  const step = importJobStep(job?.status, view?.id === job?.id ? view?.step : undefined);

  useEffect(() => {
    if (job?.status !== "COMPLETED") return;
    for (const resource of ["students", "grades", "sections"]) {
      void queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, resource) });
    }
    void queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "import-history", "students") });
  }, [job?.id, job?.status, queryClient, schoolId]);

  function openJob(id: number | null) {
    selectJob(id);
    setView(null);
    setError(null);
  }

  function updateJob(updated: ImportJob) {
    queryClient.setQueryData(schoolScopedKey(schoolId, "import-job", updated.id), updated);
    void queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "import-history", "students") });
    setView(null);
    setError(null);
  }

  const uploadMutation = useMutation({
    mutationFn: (file: File) => uploadImportFile(file, targetYearId ? Number(targetYearId) : undefined),
    onSuccess: (created) => {
      updateJob(created);
      openJob(created.id);
    },
    onError: (e) => fail(e, "تعذر رفع الملف."),
  });

  const processMutation = useMutation({
    mutationFn: (mapping: Partial<Record<MappingField, number>>) =>
      processImportJob(job!.id, mapping),
    onSuccess: (updated) => {
      updateJob(updated);
      void queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "import-preview", updated.id) });
    },
    onError: (e) => fail(e, "تعذرت معالجة الملف."),
  });

  const commitMutation = useMutation({
    mutationFn: () => commitImportJob(job!.id),
    onSuccess: (updated) => {
      updateJob(updated);
      if (updated.status === "IMPORTING") {
        void jobQuery.refetch();
      }
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === "IMPORT_PREVIEW_STALE") {
        setView(null);
        void queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "import-preview", jobId) });
        void jobQuery.refetch();
      }
      fail(e, "تعذر اعتماد الاستيراد.");
    },
  });

  return (
    <div className="ds-page mx-auto max-w-5xl">
      <PageHeader
        icon={FileSpreadsheet}
        eyebrow="تحديث جماعي موثوق"
        title={<>استيراد {studentsLabel} من نور</>}
        description="ارفع ملف نور، راجع مطابقة الأعمدة والتغييرات المقترحة، ثم اعتمدها بعد التحقق النهائي."
        tone="operational"
        actions={<Link to="/students"><Button variant="headerGhost"><ArrowRight aria-hidden size={16} /> العودة إلى {studentsLabel}</Button></Link>}
      />

      {/* مؤشر الخطوات */}
      <ol className="grid grid-cols-2 gap-2 rounded-2xl border border-slate-200 bg-white p-3 text-xs shadow-sm sm:grid-cols-5" aria-label="خطوات الاستيراد">
        {STEPS.map((label, index) => (
          <li
            key={label}
            aria-current={index === step ? "step" : undefined}
            className={`flex items-center gap-2 rounded-xl px-3 py-2.5 font-bold ${
              index === step
                ? "bg-blue-600 text-white shadow-sm"
                : index < step
                  ? "bg-emerald-50 text-emerald-800"
                  : "bg-slate-100 text-slate-500"
            }`}
          >
            <span className={`grid size-5 shrink-0 place-items-center rounded-full text-[10px] ${index === step ? "bg-white/20" : "bg-white"}`}>{index < step ? <Check aria-hidden size={12} /> : index + 1}</span><span>الخطوة: {label}</span>
          </li>
        ))}
      </ol>

      {error && <Alert tone="danger" title="تعذر إكمال خطوة الاستيراد">{error}</Alert>}
      {jobId !== null && jobQuery.isPending && <Spinner label="جارٍ فتح عملية الاستيراد" />}
      {jobId !== null && jobQuery.isError && (
        <Alert tone="danger" title="تعذر تحميل حالة العملية"
          actions={<Button variant="secondary" onClick={() => void jobQuery.refetch()}>إعادة التحميل</Button>}>
          <Button variant="ghost" onClick={() => openJob(null)}>العودة إلى سجل الاستيراد</Button>
        </Alert>
      )}
      {job && <ImportFileDetails job={job} />}

      {step === 0 && (jobId === null || job?.status === "CANCELLED") && <>
        {job?.status === "CANCELLED" && <Alert title="أُلغيت هذه العملية" />}
        {ministry.data?.profile === "NATIONAL" && <section className="rounded-2xl border border-teal-200 bg-teal-50 p-4">
          <label className="block text-sm font-bold text-teal-950">قيد {studentsLabel} للعام الدراسي
            <select className="mt-2 min-h-11 w-full rounded-xl border border-teal-200 bg-white px-3" value={targetYearId} onChange={(event) => setTargetYearId(event.target.value)} disabled={uploadMutation.isPending}>
              <option value="">العام الدراسي النشط</option>
              {years.data?.filter((year) => year.status === "UPCOMING" && Boolean(year.ministry_snapshot)).map((year) => <option key={year.id} value={year.id}>{year.name} — تجهيز قيد العام القادم</option>)}
            </select>
          </label>
          <p className="mt-2 text-xs leading-5 text-teal-800">يُفعّل العام الرسمي تلقائيًا عند حلول موعده واكتمال قيود {studentsLabel}. اختيار العام القادم يحفظ قيد العام الحالي وسجلاته.</p>
        </section>}
        <UploadStep pending={uploadMutation.isPending} onUpload={uploadMutation.mutate} />
        <ImportHistory schoolId={schoolId} kind="students" load={getImportHistory} onSelect={openJob} />
      </>}
      {step === 1 && job && !jobQuery.isError && (
        <><MappingStep
          job={job}
          pending={processMutation.isPending}
          onConfirm={(mapping) => processMutation.mutate(mapping)}
        />
        <Button className="w-fit" variant="secondary" disabled={processMutation.isPending} onClick={() => openJob(null)}>اختيار ملف آخر</Button></>
      )}
      {step === 2 && job && !jobQuery.isError && (
        <PreviewStep key={`${job.id}:${job.status}`}
          job={job}
          onJobUpdate={(updated) => {
            updateJob(updated);
          }}
          onNext={() => setView({ id: job.id, step: 3 })}
          onBack={() => { setError(null); setView({ id: job.id, step: 1 }); }}
          onReplace={() => openJob(null)}
          onRefresh={() => void jobQuery.refetch()}
        />
      )}
      {step === 3 && job && !jobQuery.isError && (
        <ConfirmStep
          job={job}
          pending={commitMutation.isPending || job.status === "IMPORTING"}
          onCommit={() => commitMutation.mutate()}
          onBack={() => setView(null)}
        />
      )}
      {step === 4 && job && <ResultStep job={job} onReplace={() => openJob(null)} />}
    </div>
  );
}

function UploadStep({
  pending,
  onUpload,
}: {
  pending: boolean;
  onUpload: (file: File) => void;
}) {
  const schoolType = useActiveSchoolType();
  const inputRef = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);

  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
      <div
        role="button"
        tabIndex={0}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => e.key === "Enter" && inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          const file = e.dataTransfer.files[0];
          if (file) setSelected(file);
        }}
        className={`mb-4 flex min-h-52 cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-6 text-center transition-all ${
          dragOver ? "border-blue-500 bg-blue-50 shadow-inner" : "border-slate-300 bg-slate-50/60 hover:border-blue-400 hover:bg-blue-50/50"
        }`}
      >
        <span className="mb-4 grid size-14 place-items-center rounded-2xl bg-blue-100 text-blue-700"><UploadCloud aria-hidden size={27} /></span>
        <p className="mb-1 font-medium text-slate-700">
          اسحب ملف نور هنا أو اضغط للاختيار
        </p>
        <p className="max-w-xl text-sm leading-6 text-slate-500">
          ارفع تقرير {studentPluralLabel(schoolType)} بصيغته المصدرة من نور؛ سيتعرف النظام تلقائيًا على صف
          العناوين وترتيب الأعمدة حتى عند وجود بيانات المدرسة قبله. ملف ‎.xlsx بحد أقصى 10MB.
        </p>
        <input
          ref={inputRef}
          type="file"
          aria-label={`اختيار ملف استيراد ${studentPluralLabel(schoolType)}`}
          accept=".xlsx"
          className="hidden"
          data-testid="import-file-input"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) setSelected(file);
          }}
        />
      </div>

      {selected && (
        <p className="mb-4 text-sm text-slate-600">
          الملف: <span className="font-medium">{selected.name}</span> (
          {(selected.size / 1024).toFixed(0)} KB)
        </p>
      )}

      <Button disabled={!selected || pending} onClick={() => selected && onUpload(selected)}>
        {pending ? "جارٍ الرفع..." : "رفع الملف"}
      </Button>
    </section>
  );
}

function MappingStep({
  job,
  pending,
  onConfirm,
}: {
  job: ImportJob;
  pending: boolean;
  onConfirm: (mapping: Partial<Record<MappingField, number>>) => void;
}) {
  const schoolType = useActiveSchoolType();
  const student = studentLabel(schoolType, true);
  const labels = {
    ...MAPPING_LABELS,
    full_name: `اسم ${student}`,
    national_id: `رقم ${student} (هوية/إقامة/جواز)`,
  };
  const [mapping, setMapping] = useState<Partial<Record<MappingField, number | "">>>(() => {
    const initial: Partial<Record<MappingField, number | "">> = {};
    const suggested = Object.keys(job.column_mapping ?? {}).length
      ? job.column_mapping : job.suggested_mapping ?? {};
    (Object.keys(MAPPING_LABELS) as MappingField[]).forEach((field) => {
      const value = suggested[field];
      initial[field] = value === null || value === undefined ? "" : value;
    });
    return initial;
  });

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      <h3 className="mb-1 font-bold">مطابقة الأعمدة</h3>
      <p className="mb-4 text-sm text-slate-500">
        تحقق من ربط أعمدة الملف بحقول النظام — الحقول: اسم {student} والصف والفصل مطلوبة،
        ورقم {student} (هوية أو إقامة أو جواز) مطلوب للمطابقة الموثوقة.
        الحقول الاختيارية تُترك غير مرتبطة عند غياب عمودها. رقم جوال {student} ليس
        رقمًا أكاديميًا؛ إذا كان يحمل جوال ولي الأمر في تقريرك، فاربطه بحقل جوال ولي الأمر.
      </p>

      {job.import_format === "NOOR_OFFICIAL_MULTI_SHEET" ? (
        <div
          className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950"
          role="status"
        >
          <p className="font-bold">تم التعرف على تقرير نور الرسمي بنجاح</p>
          <p className="mt-1 leading-6">
            جُمعت {job.source_sheet_count ?? 1} ورقة، واكتُشف {job.detected_rows ?? 0} {studentCountLabel(schoolType)}.
            سيُستخرج الصف والفصل والقسم إن وجد من رأس كل صفحة تلقائيًا، وتظهر السجلات التي تحتاج
            مراجعة في خطوة المعاينة.
          </p>
        </div>
      ) : job.header_row != null && job.header_row > 1 ? (
        <div
          className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900"
          role="status"
        >
          تم التعرف تلقائيًا على عناوين تقرير نور في الصف {job.header_row}. راجع
          المطابقة ثم ابدأ التحليل.
        </div>
      ) : null}

      <div className="mb-4 space-y-3">
        {(Object.keys(MAPPING_LABELS) as MappingField[]).map((field) => (
          <div key={field} className="flex flex-wrap items-center gap-3">
            <span className="w-36 text-sm font-medium text-slate-700">
              {labels[field]}
            </span>
            <select
              aria-label={`عمود ${labels[field]}`}
              value={mapping[field] ?? ""}
              onChange={(e) =>
                setMapping((prev) => ({
                  ...prev,
                  [field]: e.target.value === "" ? "" : Number(e.target.value),
                }))
              }
              className="min-w-0 max-w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
            >
              <option value="">— غير مرتبط —</option>
              {job.headers.map((header, index) => (
                <option key={index} value={index}>
                  {header || `عمود ${index + 1}`}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>

      <Button
        disabled={pending}
        onClick={() => {
          const clean: Partial<Record<MappingField, number>> = {};
          (Object.entries(mapping) as [MappingField, number | ""][]).forEach(([k, v]) => {
            if (v !== "") clean[k] = v;
          });
          onConfirm(clean);
        }}
      >
        {pending ? "جارٍ البدء..." : "بدء التحليل"}
      </Button>
    </section>
  );
}

function PreviewStep({
  job,
  onJobUpdate,
  onNext,
  onBack,
  onReplace,
  onRefresh,
}: {
  job: ImportJob;
  onJobUpdate: (job: ImportJob) => void;
  onNext: () => void;
  onBack: () => void;
  onReplace: () => void;
  onRefresh: () => void;
}) {
  const schoolId = useActiveSchoolId();
  const schoolType = useActiveSchoolType();
  const studentNumber = `رقم ${studentLabel(schoolType, true)}`;
  const students = studentPluralLabel(schoolType);
  const [category, setCategory] = useState(() =>
    (job.summary.errors ?? 0) > 0
      ? "ERROR"
      : (job.summary.duplicates ?? 0) > 0
        ? "DUPLICATE_IN_FILE"
        : "",
  );
  const [page, setPage] = useState(1);
  const [editingRow, setEditingRow] = useState<PreviewRow | null>(null);
  const queryClient = useQueryClient();

  const rowsQuery = useQuery({
    queryKey: schoolScopedKey(schoolId, "import-preview", job.id, category, page),
    queryFn: () => getImportPreview(job.id, category, page),
    enabled: job.status === "READY_FOR_REVIEW",
  });
  const sectionsQuery = useQuery({
    queryKey: schoolScopedKey(schoolId, "sections", "import-review"),
    queryFn: ({ signal }) => getSections(signal),
    enabled: editingRow !== null,
  });
  const correctionMutation = useMutation({
    mutationFn: (correction: ImportRowCorrection) =>
      correctImportRow(job.id, editingRow!.row_number, correction),
    onSuccess: async (updated) => {
      onJobUpdate(updated);
      setEditingRow(null);
      setPage(1);
      if (category === "ERROR" && (updated.summary.errors ?? 0) === 0) {
        setCategory(
          (updated.summary.duplicates ?? 0) > 0 ? "DUPLICATE_IN_FILE" : "",
        );
      } else if (
        category === "DUPLICATE_IN_FILE" &&
        (updated.summary.duplicates ?? 0) === 0
      ) {
        setCategory((updated.summary.errors ?? 0) > 0 ? "ERROR" : "");
      }
      await queryClient.invalidateQueries({
        queryKey: schoolScopedKey(schoolId, "import-preview", job.id),
      });
    },
  });

  if (job.status === "PROCESSING") {
    return (
      <section className="rounded-xl border border-slate-200 bg-white p-10 text-center shadow-sm">
        <Spinner label="جارٍ تحليل الملف والتحقق من البيانات..." />
      </section>
    );
  }
  if (job.status === "FAILED") {
    return (
      <Alert tone="danger" title="تعذرت معالجة الملف" actions={
        <>
          <Button variant="secondary" onClick={onBack}>مراجعة مطابقة الأعمدة</Button>
          <Button onClick={onReplace}>رفع ملف مصحح</Button>
        </>
      }>{job.error_message || "راجع صيغة ملف نور والأعمدة المطلوبة، أو ارفع نسخة مصححة."}</Alert>
    );
  }

  const summary = job.summary;
  const counts: Record<string, number> = {
    "": job.total_rows,
    NEW: summary.new ?? 0,
    EXISTING_UNCHANGED: summary.unchanged ?? 0,
    EXISTING_UPDATED: summary.updated ?? 0,
    SECTION_CHANGED: summary.section_changed ?? 0,
    GRADE_CHANGED: summary.grade_changed ?? 0,
    ERROR: summary.errors ?? 0,
    DUPLICATE_IN_FILE: summary.duplicates ?? 0,
    AUTO_RESOLVED_DUPLICATE: summary.auto_resolved_duplicates ?? 0,
  };
  const hasBlockingIssues = (summary.errors ?? 0) + (summary.duplicates ?? 0) > 0;
  const overCapacity = summary.student_capacity?.over_limit ?? false;
  const canContinue = job.status === "READY_FOR_REVIEW" && job.total_rows > 0 &&
    !hasBlockingIssues && !overCapacity && rowsQuery.isSuccess && !rowsQuery.isFetching;

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
      <h2 className="mb-3 font-bold">المعاينة والتحقق</h2>
      <p className="mb-4 text-sm leading-6 text-slate-600" data-testid="import-update-explanation">
        يُطابق النظام {studentNumber} أولًا. يُحدَّث السجل عند تغيّر الاسم أو بيانات ولي الأمر أو الرقم الأكاديمي،
        ويُحفظ انتقال الصف أو الفصل في السجل. الخانات الاختيارية الفارغة لا تمحو البيانات الحالية،
        والسجلات التي لا تتطابق أرقامها مع الملف لا تُحذف تلقائيًا.
      </p>

      {(summary.missing_from_file ?? 0) > 0 && (
        <p className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
          {summary.missing_from_file} سجلًا في النظام لم تتطابق أرقامها مع الملف الجديد. قد تتكرر
          أسماء أصحابها في الملف بأرقام مختلفة؛ لن تتغير السجلات تلقائيًا، وراجع رقم كل سجل قبل تصنيفه.
        </p>
      )}

      {summary.student_capacity?.over_limit && (
        <Alert tone="danger" className="mb-3" title="يتجاوز الاستيراد حد الباقة" actions={
          <Button variant="secondary" onClick={onRefresh}>إعادة التحقق من حد الباقة</Button>
        }>
          سيصل العدد إلى {summary.student_capacity.projected} / {summary.student_capacity.limit} {studentCountLabel(schoolType)}.
          بعد ترقية الباقة، يمكنك المتابعة من هذه العملية.
        </Alert>
      )}
      {job.status === "READY_FOR_REVIEW" && job.error_message && job.error_code !== "STUDENT_LIMIT_EXCEEDED" && (
        <Alert tone="warning" className="mb-3" title="تحتاج المعاينة إلى مراجعة">{job.error_message}</Alert>
      )}
      {job.total_rows === 0 && (
        <Alert tone="warning" className="mb-3" title="لا توجد صفوف بيانات في الملف"
          actions={<Button variant="secondary" onClick={onReplace}>رفع ملف مصحح</Button>} />
      )}

      {hasBlockingIssues ? (
        <div className="mb-5 rounded-2xl border border-amber-200 bg-gradient-to-l from-amber-50 to-white p-4 shadow-sm" role="alert">
          <div className="flex items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-amber-100 text-amber-700"><CircleAlert aria-hidden size={20} /></span>
            <div>
              <p className="font-black text-amber-950">تحتاج بعض الصفوف إلى تصحيح</p>
              <p className="mt-1 text-sm leading-6 text-amber-900">
                اختر «تصحيح الصف» بجانب الحالة لتعديلها من المعاينة. يتاح الاعتماد بعد تصحيح {summary.errors ?? 0} من الأخطاء و{summary.duplicates ?? 0} من التكرارات المتعارضة.
              </p>
            </div>
          </div>
        </div>
      ) : canContinue && (
        <div className="mb-5 flex items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900" role="status">
          <ShieldCheck aria-hidden size={22} className="shrink-0" />
          <p className="text-sm font-bold">اكتملت المراجعة. تُحفظ التغييرات في سجلات {students} بعد الاعتماد.</p>
        </div>
      )}

      {(summary.auto_resolved_duplicates ?? 0) > 0 && (
        <p className="mb-4 rounded-xl border border-blue-100 bg-blue-50 p-3 text-sm text-blue-900">
          عالجت المنصة تلقائيًا {summary.auto_resolved_duplicates} من الصفوف المتطابقة تمامًا، وستُنشئ سجلًا واحدًا فقط لكل رقم مطابق.
        </p>
      )}

      <div className="mb-4 flex flex-wrap gap-2" role="tablist" aria-label="فئات المعاينة">
        {Object.entries(CATEGORY_LABELS).filter(([key]) => !key || (counts[key] ?? 0) > 0 || category === key).map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={category === key}
            onClick={() => {
              setCategory(key);
              setPage(1);
            }}
            className={`rounded-full px-3 py-1 text-sm ${
              category === key
                ? "bg-blue-600 text-white"
                : "bg-slate-100 text-slate-600 hover:bg-slate-200"
            }`}
          >
            {key === "NEW" && schoolType === "GIRLS" ? "طالبات جديدات" : label} ({counts[key] ?? 0})
          </button>
        ))}
      </div>

      {rowsQuery.isPending && <Spinner label="جارٍ تحميل صفوف المعاينة" />}
      {rowsQuery.isError && <ImportPreviewError retry={() => void rowsQuery.refetch()} />}
      {rowsQuery.isSuccess && rowsQuery.data.results.length === 0 && <p className="mb-4 text-sm text-slate-600">لا توجد صفوف في هذه الفئة.</p>}
      {rowsQuery.isSuccess && rowsQuery.data.results.length > 0 && (
        <div className="mb-4">
          <ImportTable headings={["الصف في الملف", "الاسم", studentNumber, "الصف والفصل", "الحالة", "المعالجة"]}>
              {rowsQuery.data.results.map((row) => (
                <tr key={row.row_number} role="row" className={importRowClass}>
                  <ImportCell label="الصف في الملف">
                    {row.data.source_sheet && <span className="block text-xs text-slate-600">{row.data.source_sheet}</span>}
                    {row.data.source_row ?? row.row_number}
                  </ImportCell>
                  <ImportCell label="الاسم">
                    {row.data.full_name || "—"}
                    {row.data.changes?.full_name && (
                      <span className="block text-xs text-amber-700">
                        كان: {row.data.changes.full_name.from}
                      </span>
                    )}
                    {row.data.changes && Object.keys(row.data.changes).some((key) => key !== "full_name") && (
                      <span className="block text-xs text-amber-700">
                        تحديث: {[
                          row.data.changes.student_number && "الرقم الأكاديمي",
                          row.data.changes.guardian_name && "اسم ولي الأمر",
                          row.data.changes.guardian_mobile && "جوال ولي الأمر",
                        ].filter(Boolean).join("، ")}
                      </span>
                    )}
                  </ImportCell>
                  <ImportCell label={studentNumber}>
                    <bdi dir="ltr">{row.data.national_id_masked || "—"}</bdi>
                  </ImportCell>
                  <ImportCell label="الصف والفصل">
                    {row.data.grade_name} / {row.data.section_name}{row.data.department ? ` / ${row.data.department}` : ""}
                    {row.data.previous_section && (
                      <span className="block text-xs text-amber-700">من: {row.data.previous_section}</span>
                    )}
                  </ImportCell>
                  <ImportCell label="الحالة">
                    {row.error_message ? (
                      <span className="text-red-700">
                        ❌ {row.error_message}
                        {row.data.possible_duplicate_masks?.length ? (
                          <span className="block text-xs" dir="ltr">
                            {row.data.possible_duplicate_masks.join("، ")}
                          </span>
                        ) : null}
                      </span>
                    ) : (
                      (CATEGORY_LABELS[row.status] ?? row.status)
                    )}
                  </ImportCell>
                  <ImportCell label="المعالجة">
                    {(row.status === "ERROR" || row.status === "DUPLICATE_IN_FILE") ? (
                      <Button
                        variant="secondary"
                        className="whitespace-nowrap"
                        onClick={() => {
                          correctionMutation.reset();
                          setEditingRow(row);
                        }}
                        aria-label={`تصحيح الصف ${row.data.source_row ?? row.row_number}${row.data.source_sheet ? ` في ${row.data.source_sheet}` : ""}`}
                      >
                        <Pencil aria-hidden size={15} /> تصحيح الصف
                      </Button>
                    ) : row.status === "AUTO_RESOLVED_DUPLICATE" ? (
                      <span className="inline-flex items-center gap-1 text-xs font-bold text-blue-700"><Check aria-hidden size={14} /> عولج تلقائيًا</span>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </ImportCell>
                </tr>
              ))}
          </ImportTable>
        </div>
      )}

      {rowsQuery.isSuccess && <Pagination className="mb-4" page={page} onChange={setPage}
        totalPages={Math.ceil(rowsQuery.data.count / 25)}
        hasNext={!!rowsQuery.data.next} hasPrevious={!!rowsQuery.data.previous} />}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={onBack}>
          تعديل المطابقة
        </Button>
        <Button onClick={onNext} disabled={!canContinue}>
          {hasBlockingIssues ? "عالج الحالات أولًا" : "متابعة إلى التأكيد"}
        </Button>
      </div>

      {editingRow && (
        <ImportRowCorrectionModal
          row={editingRow}
          sections={sectionsQuery.data ?? []}
          sectionCandidates={job.summary.section_candidates ?? []}
          sectionsLoading={sectionsQuery.isPending}
          pending={correctionMutation.isPending}
          error={correctionMutation.error}
          onClose={() => {
            if (!correctionMutation.isPending) setEditingRow(null);
          }}
          onSubmit={(correction) => correctionMutation.mutate(correction)}
          onReplace={onReplace}
        />
      )}
    </section>
  );
}

function ImportRowCorrectionModal({
  row,
  sections,
  sectionCandidates,
  sectionsLoading,
  pending,
  error,
  onClose,
  onSubmit,
  onReplace,
}: {
  row: PreviewRow;
  sections: SectionItem[];
  sectionCandidates: NonNullable<ImportJob["summary"]["section_candidates"]>;
  sectionsLoading: boolean;
  pending: boolean;
  error: unknown;
  onClose: () => void;
  onSubmit: (correction: ImportRowCorrection) => void;
  onReplace: () => void;
}) {
  const schoolType = useActiveSchoolType();
  const student = studentLabel(schoolType, true);
  const numberLabel = `رقم ${student} الصحيح`;
  const nameLabel = `اسم ${student} الصحيح`;
  const requiresDocument = row.error_codes.some((code) =>
    ["INVALID_NATIONAL_ID", "MISSING_NATIONAL_ID", "MERGED_IDENTIFIER", "POSSIBLE_DUPLICATE"].includes(code));
  const needsStudentNumber = row.error_codes.includes("MISSING_IDENTITY") ||
    row.error_codes.includes("IDENTITY_CONFLICT") || row.status === "DUPLICATE_IN_FILE";
  const needsIdentity = requiresDocument || needsStudentNumber;
  const needsName = row.error_codes.includes("MISSING_NAME");
  const needsSection = row.error_codes.some((code) => code === "MISSING_GRADE" || code === "MISSING_SECTION");
  const needsDepartment = !needsSection && row.error_codes.includes("INVALID_DEPARTMENT");
  const [nationalId, setNationalId] = useState("");
  const [studentNumber, setStudentNumber] = useState(row.data.student_number ?? "");
  const [fullName, setFullName] = useState(row.data.full_name ?? "");
  const [sectionId, setSectionId] = useState("");
  const [department, setDepartment] = useState(row.data.department ?? "");
  const gradeSections = sections.filter((section) =>
    !row.data.grade_name || section.grade.name === row.data.grade_name,
  );
  const visibleSections = gradeSections.length > 0 ? gradeSections : sections;
  const fileSections = sectionCandidates.filter((candidate) =>
    !row.data.grade_name || candidate.grade_name === row.data.grade_name,
  );
  const hasCorrectionField = needsIdentity || needsName || needsSection || needsDepartment;
  const studentNumberChanged = studentNumber.trim() !== (row.data.student_number ?? "");
  const canSubmit = hasCorrectionField &&
    (!requiresDocument || nationalId.trim().length > 0) &&
    (!needsName || fullName.trim().length >= 2) &&
    (!needsSection || sectionId !== "") &&
    (!needsDepartment || (department.trim().length <= 100 && department !== (row.data.department ?? ""))) &&
    (!needsIdentity || nationalId.trim().length > 0 || (!requiresDocument && studentNumberChanged));
  const sourceRow = row.data.source_row ?? row.row_number;
  const errorMessage = error instanceof Error
    ? error.message
    : error
      ? "تحقق من البيانات وحاول مرة أخرى."
      : null;

  return (
    <Modal
      title={`تصحيح الصف ${sourceRow}`}
      description={row.data.source_sheet ? `الورقة ${row.data.source_sheet} · ${row.data.full_name || student}` : row.data.full_name}
      onClose={onClose}
    >
      <div className="space-y-4">
        {row.error_message && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{row.error_message}</p>}
        {!hasCorrectionField && (
          <p className="text-sm text-slate-700">صحّح البيانات في الصف المحدد من Excel، ثم ارفع الملف المصحح لإعادة الفحص.</p>
        )}
        {row.error_codes.includes("POSSIBLE_DUPLICATE") && (
          <p className="text-sm leading-6 text-slate-700">
            قارن رقم {student} مع السجل في قائمة {studentPluralLabel(schoolType)}. أدخل الرقم الصحيح بعد التحقق من الهوية.
          </p>
        )}
        {needsIdentity && (
          <label className="block text-sm font-bold text-slate-700">
            {numberLabel} {requiresDocument ? "*" : "(إن وجد)"}
            <input
              aria-label={numberLabel}
              value={nationalId}
              onChange={(event) => setNationalId(event.target.value)}
              dir="ltr"
              autoComplete="off"
              placeholder="هوية أو إقامة أو جواز سفر"
              className="mt-2 h-11 w-full rounded-xl border border-slate-300 px-3 font-mono tracking-wider focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
            <span className="mt-1.5 block text-xs font-normal leading-5 text-slate-500">لا تخمّن المنصة الرقم من الاسم؛ يُطابق الرقم نفسه بعد إزالة فواصل العرض.</span>
          </label>
        )}
        {needsStudentNumber && (
          <label className="block text-sm font-bold text-slate-700">
            الرقم الأكاديمي (إن وجد)
            <input
              aria-label="تصحيح الرقم الأكاديمي"
              value={studentNumber}
              onChange={(event) => setStudentNumber(event.target.value)}
              dir="ltr"
              autoComplete="off"
              className="mt-2 h-11 w-full rounded-xl border border-slate-300 px-3"
            />
            <span className="mt-1.5 block text-xs font-normal text-slate-500">يمكن تصحيحه أو إزالته إذا تكرر في سجل آخر.</span>
          </label>
        )}
        {needsName && (
          <label className="block text-sm font-bold text-slate-700">
            {nameLabel} *
            <input
              aria-label={nameLabel}
              value={fullName}
              onChange={(event) => setFullName(event.target.value)}
              className="mt-2 h-11 w-full rounded-xl border border-slate-300 px-3 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
          </label>
        )}
        {needsDepartment && (
          <label className="block text-sm font-bold text-slate-700">
            اسم القسم الصحيح
            <input value={department} onChange={(event) => setDepartment(event.target.value)} maxLength={100}
              className="mt-2 h-11 w-full rounded-xl border border-slate-300 px-3" />
            <span className="mt-1.5 block text-xs font-normal text-slate-500">حتى 100 حرف. اتركه فارغًا إذا كان الصف دون قسم.</span>
          </label>
        )}
        {needsSection && (
          <label className="block text-sm font-bold text-slate-700">
            {row.error_codes.includes("MISSING_GRADE") ? "الصف والفصل الصحيحان *" : "الفصل الصحيح *"}
            <select
              aria-label="الفصل الصحيح"
              value={sectionId}
              onChange={(event) => setSectionId(event.target.value)}
              disabled={sectionsLoading}
              className="mt-2 h-11 w-full rounded-xl border border-slate-300 bg-white px-3 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
            >
              <option value="">{sectionsLoading ? "جارٍ تحميل الفصول..." : "اختر الفصل"}</option>
              {visibleSections.filter((section) => section.is_active && section.grade.is_active).map((section) => (
                <option key={`existing-${section.id}`} value={`existing:${section.id}`}>{section.grade.name} / {section.name}{section.department ? ` / ${section.department}` : ""} — موجود</option>
              ))}
              {fileSections
                .map((candidate, index) => ({ candidate, index }))
                .filter(({ candidate }) => !visibleSections.some((section) =>
                  section.grade.name === candidate.grade_name && section.code === candidate.section_code && section.department === candidate.department,
                ))
                .map(({ candidate, index }) => (
                  <option key={`file-${candidate.grade_code}-${candidate.section_code}-${candidate.department}`} value={`file:${index}`}>
                    {candidate.grade_name} / {candidate.section_name}{candidate.department ? ` / ${candidate.department}` : ""} — من الملف
                  </option>
                ))}
            </select>
            <span className="mt-1.5 block text-xs font-normal text-slate-500">اختيار الفصل يثبت الصف والفصل معًا من هيكل المدرسة المعتمد.</span>
          </label>
        )}
        {errorMessage && (
          <Alert tone="danger" title="لم يُحفظ التصحيح">
            {errorMessage}
          </Alert>
        )}
        <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4">
          <Button variant="secondary" onClick={onClose} disabled={pending}>إلغاء</Button>
          {hasCorrectionField ? <Button
            disabled={!canSubmit || pending}
            loading={pending}
            loadingLabel="جارٍ إعادة الفحص..."
            onClick={() => {
              const correction: ImportRowCorrection = {};
              if (nationalId.trim()) correction.national_id = nationalId;
              if (studentNumberChanged) correction.student_number = studentNumber;
              if (needsName) correction.full_name = fullName;
              if (needsDepartment) correction.department = department;
              if (needsSection && sectionId.startsWith("existing:")) {
                correction.section_id = Number(sectionId.slice("existing:".length));
              }
              if (needsSection && sectionId.startsWith("file:")) {
                const candidate = fileSections[Number(sectionId.slice("file:".length))];
                if (candidate) {
                  correction.section_code = candidate.section_code;
                  correction.grade_code = candidate.grade_code;
                  correction.department = candidate.department;
                }
              }
              onSubmit(correction);
            }}
          >
            حفظ وإعادة الفحص
          </Button> : <Button onClick={onReplace}>رفع ملف مصحح</Button>}
        </div>
      </div>
    </Modal>
  );
}

function ConfirmStep({
  job,
  pending,
  onCommit,
  onBack,
}: {
  job: ImportJob;
  pending: boolean;
  onCommit: () => void;
  onBack: () => void;
}) {
  const summary = job.summary;
  const schoolType = useActiveSchoolType();
  const countLabel = studentCountLabel(schoolType);
  if (job.status === "IMPORTING") {
    return (
      <section className="rounded-xl border border-slate-200 bg-white p-10 text-center shadow-sm">
        <Spinner label="جارٍ تثبيت بيانات الاستيراد..." />
      </section>
    );
  }
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      <h3 className="mb-3 font-bold">ملخص التغييرات</h3>
      <ul className="mb-4 space-y-1 text-sm" data-testid="confirm-summary">
        <li>سيتم إنشاء {summary.new ?? 0} {countLabel} {schoolType === "GIRLS" ? "جديدة" : "جديدًا"}.</li>
        <li>سيتم تحديث بيانات {summary.updated ?? 0} {countLabel}.</li>
        <li>
          سيتم نقل {(summary.section_changed ?? 0) + (summary.grade_changed ?? 0)} {countLabel} إلى
          فصول/صفوف جديدة.
        </li>
        <li>{summary.unchanged ?? 0} {countLabel} بلا تغيير.</li>
        {(summary.will_create_grades?.length ?? 0) > 0 && (
          <li>سيتم إنشاء الصفوف: {summary.will_create_grades!.join("، ")}</li>
        )}
        {(summary.will_create_sections?.length ?? 0) > 0 && (
          <li>سيتم إنشاء الفصول: {summary.will_create_sections!.join("، ")}</li>
        )}
        {(summary.missing_from_file ?? 0) > 0 && (
          <li className="text-amber-700">
            {summary.missing_from_file} سجلًا لم تتطابق أرقامها مع الملف — لن تتغير تلقائيًا؛
            راجع المعرّفات قبل تصنيفها بعد الاعتماد.
          </li>
        )}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={onBack} disabled={pending}>
          رجوع
        </Button>
        <Button onClick={onCommit} disabled={pending || job.status !== "READY_FOR_REVIEW" || !job.total_rows || !!job.invalid_rows || !!job.duplicate_rows || !!summary.student_capacity?.over_limit}>
          {pending ? "جارٍ الاستيراد..." : "اعتماد الاستيراد"}
        </Button>
      </div>
    </section>
  );
}

function ResultStep({ job, onReplace }: { job: ImportJob; onReplace: () => void }) {
  const summary = job.summary;
  const schoolType = useActiveSchoolType();
  const studentsLabel = studentPluralLabel(schoolType);
  const missingCount = summary.missing_from_file ?? 0;
  return (
    <section className="rounded-xl border border-emerald-200 bg-emerald-50 p-6 shadow-sm">
      <h3 className="mb-3 font-bold text-emerald-800">تم استيراد البيانات بنجاح</h3>
      <ul className="mb-4 space-y-1 text-sm text-emerald-900" data-testid="import-result">
        <li>{schoolType === "GIRLS" ? "طالبات جديدات" : "طلاب جدد"}: {summary.created ?? 0}</li>
        <li>{schoolType === "GIRLS" ? "طالبات محدثات" : "طلاب محدثون"}: {summary.updated ?? 0}</li>
        <li>تغييرات فصول: {summary.enrollment_changes ?? 0}</li>
        <li>بدون تغيير: {summary.unchanged ?? 0}</li>
        {!!summary.auto_resolved_duplicates && <li>صفوف متطابقة لم تُكرر: {summary.auto_resolved_duplicates}</li>}
      </ul>
      {missingCount > 0 && (
        <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-950">
          <p className="font-bold">راجع {missingCount} سجلًا لم تتطابق أرقامها مع الملف</p>
          <p className="mt-1 text-sm">
            قد يوجد الاسم نفسه في الملف بمعرّف مختلف. قارن الأرقام المقنّعة وسجل {studentLabel(schoolType, true)}
            قبل تغيير الحالة. عدم تطابق الرقم وحده لا يثبت مغادرة المدرسة.
          </p>
          <Link to={`/students/inactive?filter=missing&import_job_id=${job.id}`} className="mt-3 inline-block">
            <Button variant="secondary">مراجعة السجلات غير المطابقة</Button>
          </Link>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Link to="/students"><Button>عرض جميع {studentsLabel}</Button></Link>
        <Button variant="secondary" onClick={onReplace}>استيراد ملف آخر</Button>
      </div>
    </section>
  );
}
