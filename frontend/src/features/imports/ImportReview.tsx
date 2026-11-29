import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import { Spinner } from "@/components/Spinner";
import { schoolScopedKey } from "@/features/auth/useMe";

type ImportStatus = "UPLOADED" | "PROCESSING" | "READY_FOR_REVIEW" | "IMPORTING" | "COMPLETED" | "FAILED" | "CANCELLED";

const statusLabels: Record<ImportStatus, string> = {
  UPLOADED: "بانتظار مطابقة الأعمدة",
  PROCESSING: "جارٍ تحليل الملف",
  READY_FOR_REVIEW: "بانتظار المراجعة",
  IMPORTING: "جارٍ الاعتماد",
  COMPLETED: "تمت المعالجة",
  FAILED: "تعذرت المعالجة",
  CANCELLED: "أُلغيت العملية",
};

export function importJobStep(status: ImportStatus | undefined, selected?: 1 | 3): number {
  if (!status || status === "CANCELLED") return 0;
  if (status === "UPLOADED" || (status === "FAILED" && selected === 1)) return 1;
  if (status === "READY_FOR_REVIEW" && selected) return selected;
  if (status === "IMPORTING") return 3;
  if (status === "COMPLETED") return 4;
  return 2;
}

type ImportInfo = {
  id: number;
  status: ImportStatus;
  original_filename: string;
  created_at?: string;
  source_sheet_names?: string[];
  workbook_sheet_count?: number | null;
  academic_year?: { id: number; name?: string };
  source_import_id?: number | null;
};

export function useImportJobSelection() {
  const [params, setParams] = useSearchParams();
  const value = Number(params.get("job"));
  const jobId = Number.isSafeInteger(value) && value > 0 ? value : null;
  function selectJob(id: number | null) {
    const next = new URLSearchParams(params);
    if (id === null) next.delete("job");
    else next.set("job", String(id));
    setParams(next, { replace: true });
  }
  return { jobId, selectJob };
}

export function ImportHistory({
  schoolId, kind, load, onSelect,
}: {
  schoolId: number;
  kind: "students" | "staff";
  load: (signal?: AbortSignal) => Promise<ImportInfo[]>;
  onSelect: (id: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const history = useQuery({
    queryKey: schoolScopedKey(schoolId, "import-history", kind),
    queryFn: ({ signal }) => load(signal),
    enabled: open,
    refetchOnMount: "always",
  });

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4">
      <Button variant="secondary" aria-expanded={open} onClick={() => setOpen(!open)}>
        سجل عمليات الاستيراد
      </Button>
      {open && (
        <div className="mt-3">
          {history.isPending && <Spinner label="جارٍ تحميل العمليات" />}
          {history.isError && (
            <Alert tone="danger" title="تعذر تحميل سجل الاستيراد"
              actions={<Button variant="secondary" onClick={() => void history.refetch()}>إعادة التحميل</Button>} />
          )}
          {history.isSuccess && (
            history.data.length === 0 ? <p className="text-sm text-slate-600">لا توجد عمليات استيراد سابقة.</p> : (
              <ul className="space-y-2">
                {history.data.map((job) => (
                  <li key={job.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 p-3">
                    <div className="min-w-0 break-words">
                      <p className="font-bold">{job.original_filename}</p>
                      <p className="text-sm text-slate-600">
                        {job.source_import_id && "استكمال صفوف · "}{statusLabels[job.status]}
                        {job.created_at && ` · ${new Date(job.created_at).toLocaleDateString("ar-SA", {calendar: "gregory", timeZone: "Asia/Riyadh"})}`}
                      </p>
                    </div>
                    <Button variant="secondary" onClick={() => onSelect(job.id)}>
                      {job.status === "COMPLETED" ? "عرض النتيجة" : "فتح العملية"}
                    </Button>
                  </li>
                ))}
              </ul>
            )
          )}
        </div>
      )}
    </section>
  );
}

export function ImportFileDetails({ job }: { job: ImportInfo }) {
  const sheets = job.source_sheet_names ?? [];
  const unreadSheets = (job.workbook_sheet_count ?? sheets.length) - sheets.length;
  return (
    <section aria-label="مصدر الاستيراد" className="space-y-1 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm leading-6">
      <p className="break-words"><strong>الملف</strong> {job.original_filename}</p>
      {job.academic_year && <p><strong>العام الدراسي المستهدف</strong> {job.academic_year.name ?? job.academic_year.id}</p>}
      {sheets.length === 1 && <p><strong>الورقة المقروءة</strong> {sheets[0]}</p>}
      {sheets.length > 1 && (
        <details>
          <summary className="cursor-pointer font-bold">الأوراق المقروءة ({sheets.length})</summary>
          <p className="break-words">{sheets.join("، ")}</p>
        </details>
      )}
      {unreadSheets > 0 && (
        <p className="font-bold text-amber-900">
          لم تُقرأ {unreadSheets} من أوراق الملف. راجع الأوراق قبل الاعتماد. لاستيراد صفوف ورقة أخرى، اجعلها الورقة النشطة أو اجمع البيانات في الورقة المقروءة.
        </p>
      )}
    </section>
  );
}

export function ImportPreviewError({ retry }: { retry: () => void }) {
  return (
    <Alert tone="danger" title="تعذر تحميل صفوف المعاينة"
      actions={<Button variant="secondary" onClick={retry}>إعادة تحميل المعاينة</Button>}>
      يلزم تحميل الصفوف قبل المتابعة إلى التأكيد.
    </Alert>
  );
}

export function ImportTable({ headings, children }: { headings: string[]; children: ReactNode }) {
  return (
    <table role="table" className="block w-full min-w-0 text-sm lg:table lg:table-fixed">
      <thead className="sr-only lg:not-sr-only lg:table-header-group">
        <tr className="border-b border-slate-200 text-slate-600">
          {headings.map((heading, index) => (
            <th key={heading} scope="col" className={`p-2 text-start${index === 0 ? " lg:w-28" : ""}`}>
              {heading}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="grid gap-3 lg:table-row-group">{children}</tbody>
    </table>
  );
}

export const importRowClass = "grid min-w-0 gap-2 rounded-xl border border-slate-200 p-3 lg:table-row lg:rounded-none lg:border-x-0 lg:p-0";

export function ImportCell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <td role="cell" className="grid min-w-0 grid-cols-[minmax(4.5rem,1fr)_minmax(0,2fr)] gap-2 break-words lg:table-cell lg:p-2 lg:align-top">
      <span aria-hidden className="text-xs font-bold text-slate-600 lg:hidden">{label}</span>
      <div className="min-w-0">{children}</div>
    </td>
  );
}
