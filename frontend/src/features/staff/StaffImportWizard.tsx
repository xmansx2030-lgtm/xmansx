import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Check, FileSpreadsheet, UploadCloud } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";

import { ApiError } from "@/api/client";
import { activeJobPollingInterval } from "@/app/polling";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import { Modal } from "@/components/Modal";
import { Pagination } from "@/components/Pagination";
import { PageHeader } from "@/components/PageHeader";
import { Spinner } from "@/components/Spinner";
import { TextField } from "@/components/TextField";
import { schoolScopedKey } from "@/features/auth/useMe";
import { ImportCell, ImportFileDetails, ImportHistory, importJobStep, ImportPreviewError, importRowClass, ImportTable, useImportJobSelection } from "@/features/imports/ImportReview";
import { useActiveSchoolId, useActiveSchoolType } from "@/features/settings/hooks";
import {
  commitStaffImportJob,
  correctStaffImportRow,
  getStaffImportJob,
  getStaffImportHistory,
  getStaffImportPreview,
  processStaffImportJob,
  STAFF_CATEGORY_LABELS,
  STAFF_MAPPING_LABELS,
  uploadStaffImportFile,
  type StaffImportJob,
  type StaffPreviewRow,
  type StaffRowCorrection,
  type StaffRowCorrectionResult,
} from "@/features/staff/api";
import type { SchoolType } from "@/types/auth";

const STEPS = ["رفع الملف", "مطابقة الأعمدة", "المعاينة", "التأكيد", "النتيجة"] as const;

function mappingLabel(field: string, fallback: string, schoolType: SchoolType): string {
  return field === "full_name" && schoolType === "GIRLS" ? "اسم المعلمة" : fallback;
}

function categoryLabel(key: string, fallback: string, schoolType: SchoolType): string {
  if (schoolType !== "GIRLS") return fallback;
  if (key === "NEW") return "معلمات جديدات";
  if (key === "ADD_TEACHER_ROLE") return "إضافة دور معلمة";
  return fallback;
}

/** معالج استيراد المعلمين — النتيجة تعرض بيانات الحسابات الجديدة مرة واحدة فقط. */
export function StaffImportWizard() {
  const schoolId = useActiveSchoolId();
  const queryClient = useQueryClient();
  const { jobId, selectJob } = useImportJobSelection();
  const [view, setView] = useState<{ id: number; step: 1 | 3 } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [credentials, setCredentials] = useState<{ id: number; items: StaffImportJob["new_credentials"] } | null>(null);
  const jobKey = schoolScopedKey(schoolId, "staff-import-job", jobId ?? 0);

  function fail(e: unknown, fallback: string) {
    setError(e instanceof ApiError || e instanceof Error ? e.message : fallback);
  }

  const jobQuery = useQuery({
    queryKey: jobKey,
    queryFn: ({ signal }) => getStaffImportJob(jobId!, signal),
    enabled: jobId !== null,
    refetchInterval: activeJobPollingInterval(["PROCESSING", "IMPORTING"]),
    refetchIntervalInBackground: false,
  });
  const job = jobQuery.data;
  const step = importJobStep(job?.status, view?.id === job?.id ? view?.step : undefined);

  function openJob(id: number | null) {
    selectJob(id);
    setView(null);
    setCredentials(null);
    setError(null);
  }

  function updateJob(updated: StaffImportJob) {
    queryClient.setQueryData(schoolScopedKey(schoolId, "staff-import-job", updated.id), updated);
    void queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "import-history", "staff") });
    setView(null);
    setError(null);
  }

  async function updateAfterCorrection({ job: updated, source }: StaffRowCorrectionResult) {
    updateJob(updated);
    if (source) updateJob(source);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "staff-import-preview", updated.id) }),
      ...(source ? [queryClient.invalidateQueries({
        queryKey: schoolScopedKey(schoolId, "staff-import-report", source.id),
      })] : []),
    ]);
  }

  const uploadMutation = useMutation({
    mutationFn: (file: File) => uploadStaffImportFile(file),
    onSuccess: (created) => {
      updateJob(created);
      openJob(created.id);
    },
    onError: (e) => fail(e, "تعذر رفع الملف."),
  });

  const processMutation = useMutation({
    mutationFn: (mapping: Partial<Record<string, number>>) =>
      processStaffImportJob(job!.id, mapping),
    onSuccess: (updated) => {
      updateJob(updated);
      void queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "staff-import-preview", updated.id) });
    },
    onError: (e) => fail(e, "تعذرت معالجة الملف."),
  });

  const commitMutation = useMutation({
    mutationFn: () => commitStaffImportJob(job!.id, job!.preview_revision ?? 0),
    onSuccess: ({ new_credentials, ...completed }) => {
      updateJob(completed);
      setCredentials({ id: completed.id, items: new_credentials });
      void queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "staff") });
      if (completed.source_import_id) {
        void queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "staff-import-job", completed.source_import_id) });
        void queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "staff-import-report", completed.source_import_id) });
      }
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === "STAFF_IMPORT_PREVIEW_STALE") {
        void queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "staff-import-preview", jobId) });
      }
      setView(null);
      void jobQuery.refetch();
      fail(e, "تعذر اعتماد الاستيراد.");
    },
  });

  return (
    <div className="ds-page mx-auto max-w-5xl">
      <PageHeader
        icon={FileSpreadsheet}
        eyebrow="إضافة جماعية"
        title="استيراد الموظفين"
        description="ارفع ملف المعلمين وراجع الحسابات والدعوات قبل الاعتماد. يمنح الاستيراد دور معلم."
        tone="operational"
        actions={<Link to="/staff"><Button variant="headerGhost"><ArrowRight aria-hidden size={16} /> العودة إلى الموظفين</Button></Link>}
      />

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

      {step === 0 && (jobId === null || job?.status === "CANCELLED") && (
        <>
          {job?.status === "CANCELLED" && <Alert title="أُلغيت هذه العملية" />}
          <UploadStep pending={uploadMutation.isPending} onUpload={uploadMutation.mutate} />
          <ImportHistory schoolId={schoolId} kind="staff" load={getStaffImportHistory} onSelect={openJob} />
        </>
      )}
      {step === 1 && job && !jobQuery.isError && (
        <><MappingStep
          job={job}
          pending={processMutation.isPending}
          onConfirm={(mapping) => processMutation.mutate(mapping)}
        />
        <Button className="w-fit" variant="secondary" disabled={processMutation.isPending} onClick={() => openJob(null)}>اختيار ملف آخر</Button></>
      )}
      {step === 2 && job && !jobQuery.isError && (
        <PreviewStep key={job.id} job={job}
          onNext={() => setView({ id: job.id, step: 3 })}
          onBack={() => { setError(null); setView({ id: job.id, step: 1 }); }}
          onReplace={() => openJob(null)}
          onOpenJob={openJob}
          onCorrected={updateAfterCorrection} />
      )}
      {step === 3 && job && !jobQuery.isError && (
        <ConfirmStep
          job={job}
          pending={commitMutation.isPending || job.status === "IMPORTING"}
          onCommit={() => commitMutation.mutate()}
          onBack={() => setView(null)}
        />
      )}
      {step === 4 && job && (
        <ResultStep key={job.id} job={job}
          credentials={credentials?.id === job.id ? credentials.items : undefined}
          onReplace={() => openJob(null)} onOpenJob={openJob} onCorrected={updateAfterCorrection} />
      )}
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
  const inputRef = useRef<HTMLInputElement>(null);
  const schoolType = useActiveSchoolType();
  const [selected, setSelected] = useState<File | null>(null);

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
      <div className="mb-5"><h2 className="text-lg font-black text-slate-900">اختر ملف الموظفين</h2><p className="mt-1 text-sm text-slate-500">يدعم ملفات XLSX البسيطة وتقارير {schoolType === "GIRLS" ? "معلمات" : "معلمي"} المدرسة المصدّرة من وزارة التعليم، مع اكتشاف صف الترويسات تلقائيًا.</p></div>
      <div
        role="button"
        tabIndex={0}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => e.key === "Enter" && inputRef.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const file = e.dataTransfer.files[0];
          if (file) setSelected(file);
        }}
        className="mb-4 flex min-h-52 cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50/60 p-6 text-center transition hover:border-blue-400 hover:bg-blue-50/40 focus-visible:outline-2 focus-visible:outline-blue-500"
      >
        <span className="mb-4 grid size-12 place-items-center rounded-2xl bg-white text-blue-700 shadow-sm ring-1 ring-slate-200"><UploadCloud aria-hidden size={23} /></span>
        <p className="mb-1 font-bold text-slate-800">
          اسحب ملف {schoolType === "GIRLS" ? "المعلمات" : "المعلمين"} هنا أو اضغط للاختيار
        </p>
        <p className="text-sm text-slate-500">يلزم اسم {schoolType === "GIRLS" ? "المعلمة" : "المعلم"} ورقم الجوال. اختر ملف XLSX حتى 10 ميجابايت. تُقرأ الورقة النشطة.</p>
        <input
          ref={inputRef}
          type="file"
          aria-label="اختيار ملف استيراد الموظفين"
          accept=".xlsx"
          className="hidden"
          data-testid="staff-file-input"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) setSelected(file);
          }}
        />
      </div>
      {selected && (
        <div className="mb-4 flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900"><FileSpreadsheet aria-hidden size={19} /><div className="min-w-0"><p className="font-bold">الملف جاهز للرفع</p><p className="truncate text-xs text-emerald-700">{selected.name}</p></div></div>
      )}
      <Button className="w-full sm:w-auto" disabled={!selected || pending} onClick={() => selected && onUpload(selected)}>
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
  job: StaffImportJob;
  pending: boolean;
  onConfirm: (mapping: Partial<Record<string, number>>) => void;
}) {
  const schoolType = useActiveSchoolType();
  const [mapping, setMapping] = useState<Partial<Record<string, number | "">>>(() => {
    const initial: Partial<Record<string, number | "">> = {};
    const suggested = Object.keys(job.column_mapping ?? {}).length
      ? job.column_mapping! : job.suggested_mapping ?? {};
    Object.keys(STAFF_MAPPING_LABELS).forEach((field) => {
      const value = suggested[field];
      initial[field] = value === null || value === undefined ? "" : value;
    });
    return initial;
  });

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      <h3 className="mb-4 font-bold">مطابقة الأعمدة</h3>
      {job.header_row != null && job.header_row > 1 && (
        <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900" role="status">
          تم التعرف تلقائيًا على ترويسات تقرير الموظفين في الصف {job.header_row}. راجع المطابقة ثم ابدأ التحليل.
        </div>
      )}
      <div className="mb-4 space-y-3">
        {Object.entries(STAFF_MAPPING_LABELS).map(([field, label]) => (
          <div key={field} className="flex flex-wrap items-center gap-3">
            <span className="w-36 text-sm font-medium text-slate-700">{mappingLabel(field, label, schoolType)}</span>
            <select
              aria-label={`عمود ${mappingLabel(field, label, schoolType)}`}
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
          const clean: Partial<Record<string, number>> = {};
          Object.entries(mapping).forEach(([k, v]) => {
            if (v !== "" && v !== undefined) clean[k] = v as number;
          });
          onConfirm(clean);
        }}
      >
        {pending ? "جارٍ البدء..." : "بدء التحليل"}
      </Button>
    </section>
  );
}

function reviewCounts(job: StaffImportJob) {
  const summary = job.summary;
  const skipped = (summary.errors ?? 0) + (summary.duplicates ?? 0) + (summary.manual ?? 0);
  const applicable = (summary.new ?? 0) + (summary.invite ?? 0) + (summary.add_role ?? 0) + (summary.profile_update ?? 0);
  return { skipped, applicable };
}

function staffRowAction(row: StaffPreviewRow): string {
  if (row.error_codes.includes("EMPLOYEE_NUMBER_IN_USE")) return "تحقق من الرقم الوظيفي في دليل الموظفين وأدخل الرقم الصحيح لهذا الصف.";
  if (row.error_codes.includes("DUPLICATE_EMPLOYEE_NUMBER")) return "راجع الرقم الوظيفي وأدخل الرقم الصحيح لكل موظف.";
  if (row.status === "DUPLICATE_IN_FILE") return "تحقق من رقم الجوال وأدخل الرقم الصحيح لصاحب هذا الصف.";
  if (row.status === "NEEDS_MANUAL_ACTION") {
    if (row.data.membership_status === "SUSPENDED") return "العضوية موقوفة. افتح سجل الموظف في دليل الموظفين واختر إعادة التفعيل بعد المراجعة.";
    if (row.data.membership_status === "DECLINED") return "رُفضت الدعوة السابقة. افتح سجل الموظف واختر إعادة إرسال الدعوة عند الحاجة.";
    if (row.data.membership_status === "LEFT") return "العضوية منتهية. راجع سجل العضوية مع مسؤول المدرسة قبل محاولة ربط الحساب مجددًا.";
    return "راجع حالة العضوية في دليل الموظفين لتحديد الإجراء المناسب.";
  }
  if (row.status === "INVITATION_PENDING") return "الدعوة قائمة داخل المنصة وبانتظار قبول المعلم.";
  return "";
}

function StaffRows({ rows, schoolType, report = false, editDraft = false, onCorrect, onReviewDraft }: {
  rows: StaffPreviewRow[];
  schoolType: SchoolType;
  report?: boolean;
  editDraft?: boolean;
  onCorrect?: (row: StaffPreviewRow) => void;
  onReviewDraft?: () => void;
}) {
  const headings = report ? ["الصف في الملف", "السبب والإجراء"] : ["الصف في الملف", "الاسم", "الجوال", "الحالة والإجراء"];
  return (
    <ImportTable headings={headings}>
      {rows.map((row) => {
        const action = staffRowAction(row);
        const label = categoryLabel(row.status, STAFF_CATEGORY_LABELS[row.status] ?? row.status, schoolType);
        const editable = onCorrect && (
          row.status === "ERROR" || row.status === "DUPLICATE_IN_FILE"
          || (editDraft && row.status !== "NEEDS_MANUAL_ACTION")
        );
        return (
          <tr key={row.row_number} role="row" className={importRowClass}>
            <ImportCell label={headings[0]!}>{row.row_number}</ImportCell>
            {!report && <>
              <ImportCell label="الاسم">{row.data.full_name || "—"}</ImportCell>
              <ImportCell label="الجوال"><bdi dir="ltr">{row.data.mobile_masked || "—"}</bdi></ImportCell>
            </>}
            <ImportCell label={report ? "السبب والإجراء" : "الحالة والإجراء"}>
              {row.data.corrected ? (
                <p className="font-bold text-emerald-800">استُكمل الصف لاحقًا</p>
              ) : row.data.in_correction_draft ? (
                <>
                  <p className="font-bold">أُضيف الصف إلى مسودة التصحيحات</p>
                  {onReviewDraft && <Button className="mt-2" variant="secondary" onClick={onReviewDraft}>فتح المسودة</Button>}
                </>
              ) : (
                <>
                  <p className={row.error_message ? "font-bold text-red-800" : "font-bold"}>{row.error_message || label}</p>
                  {action && <p className="mt-1 leading-6 text-slate-600">{action}</p>}
                  {editable && <Button className="mt-2" variant="secondary" onClick={() => onCorrect(row)}>
                    {report ? `استكمال الصف ${row.row_number}` : `تصحيح الصف ${row.row_number}`}
                  </Button>}
                  {row.status === "NEEDS_MANUAL_ACTION" && <Link to="/staff" className="mt-2 inline-block font-bold text-blue-800 underline">فتح دليل الموظفين</Link>}
                </>
              )}
            </ImportCell>
          </tr>
        );
      })}
    </ImportTable>
  );
}

function StaffCorrectionForm({ job, row, schoolType, onClose, onSaved }: {
  job: StaffImportJob;
  row: StaffPreviewRow;
  schoolType: SchoolType;
  onClose: () => void;
  onSaved: (result: StaffRowCorrectionResult) => Promise<void>;
}) {
  const report = job.status === "COMPLETED";
  const [validation, setValidation] = useState("");
  const savedFields = useRef<StaffRowCorrection>({
    full_name: row.data.full_name ?? "",
    employee_number: row.data.employee_number ?? "",
    job_title: row.data.job_title ?? "",
  });
  const save = useMutation({
    mutationFn: (correction: StaffRowCorrection) => correctStaffImportRow(job.id, row.row_number, correction),
    onSuccess: async (result, correction) => {
      Object.assign(savedFields.current, correction);
      await onSaved(result);
      if (result.row.error_message) {
        setValidation(result.row.error_message);
      } else {
        onClose();
      }
    },
    onError: (error) => setValidation(error instanceof Error ? error.message : "تعذر حفظ التصحيح."),
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const values = {
      full_name: String(data.get("full_name") ?? "").trim(),
      mobile: String(data.get("mobile") ?? "").trim(),
      employee_number: String(data.get("employee_number") ?? "").trim(),
      job_title: String(data.get("job_title") ?? "").trim(),
    };
    if (!values.full_name || ((report || !row.data.mobile_masked) && !values.mobile)) {
      setValidation("أدخل الاسم ورقم الجوال.");
      return;
    }
    const correction: StaffRowCorrection = {};
    if (report || values.full_name !== savedFields.current.full_name) correction.full_name = values.full_name;
    if (values.mobile) correction.mobile = values.mobile;
    if (report || values.employee_number !== savedFields.current.employee_number) correction.employee_number = values.employee_number;
    if (report || values.job_title !== savedFields.current.job_title) correction.job_title = values.job_title;
    if (!Object.keys(correction).length) {
      setValidation("عدّل الحقل المطلوب قبل الحفظ.");
      return;
    }
    setValidation("");
    save.mutate(correction);
  }
  const close = () => { if (!save.isPending) onClose(); };
  return (
    <Modal title={report ? `استكمال الصف ${row.row_number}` : `تصحيح الصف ${row.row_number}`}
      description={report ? "يحتفظ التقرير برقم الصف وسبب تجاوزه. أدخل بيانات المعلم ثم راجع المسودة قبل اعتمادها." : "عدّل الحقل المطلوب وسنعيد التحقق من المعاينة."}
      onClose={close}>
      <form className="space-y-4" onSubmit={submit}>
        {row.error_message && !validation && <Alert tone="warning" title={row.error_message} />}
        {validation && <Alert tone="danger" title={validation} />}
        <fieldset disabled={save.isPending} className="grid min-w-0 gap-3 sm:grid-cols-2">
          <TextField label={mappingLabel("full_name", "اسم المعلم", schoolType)} name="full_name" required
            maxLength={200} defaultValue={row.data.full_name ?? ""} />
          <TextField label="رقم الجوال" name="mobile" type="tel" dir="ltr" autoComplete="off"
            required={report || !row.data.mobile_masked} maxLength={32} placeholder="05xxxxxxxx"
            description={row.data.mobile_masked ? `الجوال الحالي ${row.data.mobile_masked}. اترك الحقل فارغًا للإبقاء عليه.` : undefined} />
          <TextField label="الرقم الوظيفي" name="employee_number" maxLength={30}
            defaultValue={row.data.employee_number ?? ""} />
          <TextField label="المسمى الوظيفي" name="job_title" maxLength={100}
            defaultValue={row.data.job_title ?? ""} />
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? "جارٍ التحقق…" : report ? "حفظ في مسودة التصحيحات" : "حفظ وإعادة التحقق"}
          </Button>
          <Button type="button" variant="secondary" disabled={save.isPending} onClick={close}>إلغاء</Button>
        </div>
      </form>
    </Modal>
  );
}

function PreviewStep({ job, onNext, onBack, onReplace, onOpenJob, onCorrected }: {
  job: StaffImportJob;
  onNext: () => void;
  onBack: () => void;
  onReplace: () => void;
  onOpenJob: (id: number) => void;
  onCorrected: (result: StaffRowCorrectionResult) => Promise<void>;
}) {
  const schoolId = useActiveSchoolId();
  const schoolType = useActiveSchoolType();
  const [selected, setSelected] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<StaffPreviewRow | null>(null);
  const [notice, setNotice] = useState("");
  const { skipped, applicable } = reviewCounts(job);
  const category = selected ?? (skipped > 0 ? "NOT_APPLIED" : "");
  const rowsQuery = useQuery({
    queryKey: schoolScopedKey(schoolId, "staff-import-preview", job.id, category, page),
    queryFn: () => getStaffImportPreview(job.id, category, page),
    enabled: job.status === "READY_FOR_REVIEW",
  });

  if (job.status === "PROCESSING") {
    return <section className="rounded-xl bg-white p-8 text-center"><Spinner label="جارٍ تحليل الملف..." /></section>;
  }
  if (job.status === "FAILED") {
    return <Alert tone="danger" title="فشل تحليل الملف" actions={
      <>
        <Button variant="secondary" onClick={onBack}>مراجعة مطابقة الأعمدة</Button>
        <Button onClick={onReplace}>رفع ملف مصحح</Button>
      </>
    }>{job.error_message || "راجع صيغة الملف والورقة النشطة، أو ارفع نسخة مصححة."}</Alert>;
  }

  const summary = job.summary;
  const counts: Record<string, number> = {
    "": job.total_rows,
    NOT_APPLIED: skipped,
    NEW: summary.new ?? 0,
    EXISTING_USER_INVITE: summary.invite ?? 0,
    ADD_TEACHER_ROLE: summary.add_role ?? 0,
    PROFILE_UPDATE: summary.profile_update ?? 0,
    EXISTING_UNCHANGED: summary.unchanged ?? 0,
    INVITATION_PENDING: summary.invitation_pending ?? 0,
    NEEDS_MANUAL_ACTION: summary.manual ?? 0,
    ERROR: summary.errors ?? 0,
    DUPLICATE_IN_FILE: summary.duplicates ?? 0,
  };
  const categories = { NOT_APPLIED: "تحتاج معالجة", ...STAFF_CATEGORY_LABELS };
  const loaded = rowsQuery.isSuccess && !rowsQuery.isFetching;
  const canContinue = job.status === "READY_FOR_REVIEW" && loaded && job.total_rows > 0 && (applicable > 0 || skipped === 0);

  return (
    <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
      <h2 className="font-bold">{job.source_import_id ? "معاينة مسودة التصحيحات" : "المعاينة والتحقق"}</h2>
      {job.source_import_id && <p className="text-sm text-slate-600">تضم المسودة الصفوف التي اخترت استكمالها من التقرير الأصلي. راجعها ثم اعتمدها.</p>}
      {notice && <Alert tone="success" title={notice} />}
      {skipped > 0 && (
        <Alert tone="warning" title={applicable > 0 ? `سيُستورد ${applicable} من ${job.total_rows} صفًا، وتتطلب ${skipped} صفوف معالجة` : "تحتاج الصفوف إلى معالجة قبل الاستيراد"}>
          اختر «تصحيح الصف» لتعديل بياناته هنا. تظهر الصفوف المتجاوزة وأسبابها في تقرير النتيجة.
        </Alert>
      )}
      {job.total_rows === 0 && <Alert tone="warning" title="لا توجد صفوف بيانات في الورقة المقروءة" />}
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="فئات معاينة المعلمين">
        {Object.entries(categories).filter(([key]) => !key || (counts[key] ?? 0) > 0 || category === key).map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={category === key}
            onClick={() => { setSelected(key); setPage(1); }}
            className={`rounded-xl px-3 py-2 text-sm ${category === key ? "bg-teal-800 text-white" : "bg-slate-100 text-slate-700"}`}>
            {categoryLabel(key, label, schoolType)} ({counts[key] ?? 0})
          </button>
        ))}
      </div>
      {rowsQuery.isPending && <Spinner label="جارٍ تحميل صفوف المعاينة" />}
      {rowsQuery.isError && <ImportPreviewError retry={() => void rowsQuery.refetch()} />}
      {rowsQuery.isSuccess && (
        rowsQuery.data.results.length ? <StaffRows rows={rowsQuery.data.results} schoolType={schoolType}
          editDraft={!!job.source_import_id} onCorrect={setEditing} /> :
          <p className="text-sm text-slate-600">لا توجد صفوف في هذه الفئة.</p>
      )}
      {rowsQuery.isSuccess && <Pagination page={page} onChange={setPage}
        totalPages={Math.ceil(rowsQuery.data.count / 25)}
        hasNext={!!rowsQuery.data.next} hasPrevious={!!rowsQuery.data.previous} />}
      <div className="flex flex-wrap gap-2">
        {job.source_import_id
          ? <Button variant="secondary" onClick={() => onOpenJob(job.source_import_id!)}>العودة إلى التقرير الأصلي</Button>
          : <Button variant="secondary" onClick={onBack}>تعديل المطابقة</Button>}
        <Button onClick={onNext} disabled={!canContinue}>متابعة إلى التأكيد</Button>
      </div>
      {editing && <StaffCorrectionForm job={job} row={editing} schoolType={schoolType} onClose={() => setEditing(null)}
        onSaved={async (result) => {
          setPage(1);
          setNotice(result.row.error_message ? "" : `أُعيد فحص الصف ${editing.row_number} وتحديث المعاينة.`);
          await onCorrected(result);
        }} />}
    </section>
  );
}

function ConfirmStep({ job, pending, onCommit, onBack }: {
  job: StaffImportJob;
  pending: boolean;
  onCommit: () => void;
  onBack: () => void;
}) {
  const schoolType = useActiveSchoolType();
  const { summary } = job;
  const { skipped, applicable } = reviewCounts(job);
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
      <h2 className="mb-3 font-bold">ملخص التغييرات</h2>
      <ul className="mb-4 space-y-1 text-sm" data-testid="staff-confirm-summary">
        <li className="font-bold">سيُستورد {applicable} من {job.total_rows} صفًا.</li>
        <li>حسابات {schoolType === "GIRLS" ? "معلمات جديدة" : "معلمين جدد"}: {summary.new ?? 0}</li>
        <li>حسابات موجودة ستدعى للانضمام: {summary.invite ?? 0}</li>
        <li>أعضاء سيضاف لهم دور {schoolType === "GIRLS" ? "معلمة" : "معلم"}: {summary.add_role ?? 0}</li>
        <li>تحديث بيانات: {summary.profile_update ?? 0}</li>
        <li>بلا تغيير: {summary.unchanged ?? 0}</li>
        <li>دعوات قائمة: {summary.invitation_pending ?? 0}</li>
        {skipped > 0 && <li className="font-bold text-amber-900">صفوف ستُتجاوز: {skipped} (أخطاء {summary.errors ?? 0}، تكرارات {summary.duplicates ?? 0}، عضويات تحتاج إجراء {summary.manual ?? 0}).</li>}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={onBack} disabled={pending}>رجوع</Button>
        <Button onClick={onCommit} disabled={pending || job.status !== "READY_FOR_REVIEW" || !job.total_rows || (skipped > 0 && applicable === 0)}>
          {pending ? "جارٍ الاستيراد..." : skipped > 0 ? "اعتماد الصفوف الصالحة" : "اعتماد الاستيراد"}
        </Button>
      </div>
    </section>
  );
}

function ResultStep({ job, credentials = [], onReplace, onOpenJob, onCorrected }: {
  job: StaffImportJob;
  credentials?: StaffImportJob["new_credentials"];
  onReplace: () => void;
  onOpenJob: (id: number) => void;
  onCorrected: (result: StaffRowCorrectionResult) => Promise<void>;
}) {
  const schoolType = useActiveSchoolType();
  const schoolId = useActiveSchoolId();
  const [reportOpen, setReportOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<StaffPreviewRow | null>(null);
  const [notice, setNotice] = useState("");
  const { summary } = job;
  const { applicable, skipped } = reviewCounts(job);
  const applied = summary.applied_rows ?? applicable;
  const report = useQuery({
    queryKey: schoolScopedKey(schoolId, "staff-import-report", job.id, page),
    queryFn: () => getStaffImportPreview(job.id, "NOT_APPLIED", page),
    enabled: reportOpen && !!job.has_review_report,
  });
  const openDraft = job.correction_job_id ? () => onOpenJob(job.correction_job_id!) : undefined;

  return (
    <div className="space-y-4">
      <section className={`rounded-xl border p-4 shadow-sm sm:p-6 ${skipped > 0 ? "border-amber-200 bg-amber-50" : "border-emerald-200 bg-emerald-50"}`}>
        <h2 className="mb-3 font-bold">{applied > 0 ? `استُورد ${applied} من ${job.total_rows} صفًا` : "انتهت المعالجة دون تغييرات جديدة"}</h2>
        <ul className="space-y-1 text-sm" data-testid="staff-import-result">
          <li>حسابات جديدة: {summary.created ?? 0}</li>
          <li>دعوات أُنشئت داخل المنصة: {summary.invited ?? 0}</li>
          <li>أدوار {schoolType === "GIRLS" ? "معلمة" : "معلم"} أضيفت: {summary.roles_added ?? 0}</li>
          <li>بيانات محدثة: {summary.profiles_updated ?? 0}</li>
          <li>صفوف بلا تغيير: {summary.unchanged ?? 0}</li>
          <li>دعوات كانت قائمة: {summary.invitation_pending ?? 0}</li>
          {skipped > 0 && <li className="font-bold text-amber-900">صفوف لم تُستورد{job.corrected_count ? " في الاعتماد الأول" : ""}: {skipped} (أخطاء {summary.errors ?? 0}، تكرارات {summary.duplicates ?? 0}، عضويات تحتاج إجراء {summary.manual ?? 0}).</li>}
          {!!job.corrected_count && <li className="font-bold text-emerald-800">صفوف استُكملت لاحقًا: {job.corrected_count}</li>}
        </ul>
        {skipped > 0 && (job.has_review_report
          ? <Button variant="secondary" className="mt-3" aria-expanded={reportOpen} onClick={() => setReportOpen(!reportOpen)}>عرض الصفوف التي لم تُستورد</Button>
          : <p className="mt-3 text-sm">تفاصيل الصفوف غير متاحة لهذه العملية السابقة. أرقام الإجمالي معروضة أعلاه.</p>)
        }
        {openDraft && !reportOpen && <Button className="mt-3 mx-2" onClick={openDraft}>مراجعة مسودة التصحيحات</Button>}
      </section>
      {reportOpen && (
        <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 sm:p-6">
          <h2 className="font-bold">الصفوف التي لم تُستورد</h2>
          <p className="text-sm text-slate-600">{job.source_import_id
            ? "يمكنك استكمال الصفوف المتبقية من التقرير الأصلي."
            : "حدّد الصف برقمه في Excel، ثم اختر «استكمال الصف» لإدخال بياناته وحفظها للمراجعة."}</p>
          {notice && <Alert tone="success" title={notice} />}
          {openDraft && <Button onClick={openDraft}>مراجعة مسودة التصحيحات</Button>}
          {report.isPending && <Spinner label="جارٍ تحميل التقرير" />}
          {report.isError && <Alert tone="danger" title="تعذر تحميل التقرير" actions={
            <Button variant="secondary" onClick={() => void report.refetch()}>إعادة تحميل التقرير</Button>
          } />}
          {report.isSuccess && <>
            <StaffRows rows={report.data.results} schoolType={schoolType} report
              onCorrect={job.source_import_id ? undefined : setEditing} onReviewDraft={openDraft} />
            <Pagination page={page} onChange={setPage} hasNext={!!report.data.next} hasPrevious={!!report.data.previous} />
          </>}
        </section>
      )}
      {credentials.length > 0 && (
        <section className="rounded-xl border border-amber-300 bg-amber-50 p-4 shadow-sm sm:p-6" data-testid="new-credentials">
          <h2 className="mb-1 font-bold text-amber-900">الحسابات الجديدة وبيانات الدخول</h2>
          <p className="mb-3 text-sm leading-6 text-amber-900">
            تظهر كلمات المرور المؤقتة مرة واحدة فقط. تحقق من صاحب الحساب باستخدام الاسم وآخر أرقام الجوال، وسلّمه الكلمة عبر قناة تواصل معتمدة. سيُطلب منه تغييرها عند أول دخول.
          </p>
          <ul className="space-y-2">
            {credentials.map((item, index) => (
              <li key={item.row_number ?? index} className="rounded-lg border border-amber-200 bg-white p-3 text-sm">
                <p className="font-bold">{item.name}</p>
                <p className="text-slate-600">{item.row_number && `الصف ${item.row_number} · `}الجوال <bdi dir="ltr">{item.mobile_masked}</bdi></p>
                <p className="text-slate-600">كلمة المرور المؤقتة{" "}
                  <code dir="ltr" className="break-all rounded bg-slate-100 px-1.5 font-mono" data-testid={`temp-password-${index}`}>{item.temporary_password}</code>
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Link to="/staff"><Button>عرض الموظفين</Button></Link>
        {job.source_import_id
          ? <Button variant="secondary" onClick={() => onOpenJob(job.source_import_id!)}>العودة إلى التقرير الأصلي</Button>
          : <Button variant="secondary" onClick={onReplace}>استيراد ملف آخر</Button>}
      </div>
      {editing && <StaffCorrectionForm job={job} row={editing} schoolType={schoolType} onClose={() => setEditing(null)}
        onSaved={async (result) => {
          setNotice(result.row.error_message ? "" : `حُفظ الصف ${editing.row_number} في مسودة التصحيحات. افتح المسودة للمراجعة والاعتماد.`);
          await onCorrected(result);
        }} />}
    </div>
  );
}
