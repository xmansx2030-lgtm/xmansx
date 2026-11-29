import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BarChart3,
  Download,
  Eye,
  FileSpreadsheet,
  Filter,
  Printer,
  RotateCcw,
  Search,
  Trash2,
} from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Link } from "react-router-dom";

import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { SelectField } from "@/components/FormField";
import { MetricCard } from "@/components/MetricCard";
import { PageHeader } from "@/components/PageHeader";
import { Pagination } from "@/components/Pagination";
import { Spinner } from "@/components/Spinner";
import { TableShell as DataTableShell } from "@/components/TableShell";
import { Tabs } from "@/components/Tabs";
import { TextField } from "@/components/TextField";
import { getAttendanceSections } from "@/features/attendance/api";
import { schoolScopedKey, useMe } from "@/features/auth/useMe";
import {
  getCounselors,
  getReferralReportOptions,
  type ReferralRow,
} from "@/features/referrals/api";
import {
  getAbsenceReport,
  downloadAbsenceReportExcel,
  downloadLatenessReportExcel,
  downloadReferralsReportExcel,
  downloadReportPdf,
  getLatenessReport,
  getReferralsReport,
  type AbsenceRow,
  type CommonReportFilters,
  type LatenessRow,
  type ReferralReportSummary,
  type ReportPreset,
  type ReportResponse,
} from "@/features/reports/api";
import { getSections, getStudents, type StudentRow } from "@/features/students/api";
import { usePrintShortcut } from "@/hooks/usePrintShortcut";
import type { SchoolType } from "@/types/auth";
import { roleLabel, studentLabel, studentPluralLabel } from "@/utils/roles";

type Tab = "absence" | "lateness" | "referrals";

type CsvColumn<TRow> = {
  header: string;
  value: (row: TRow) => string | number | null | undefined;
};

const PRESETS: [ReportPreset, string][] = [
  ["TODAY", "اليوم"],
  ["THIS_WEEK", "هذا الأسبوع"],
  ["LAST_7_DAYS", "آخر ٧ أيام"],
  ["LAST_30_DAYS", "آخر ٣٠ يومًا"],
  ["THIS_MONTH", "هذا الشهر"],
  ["CURRENT_SEMESTER", "الفصل الدراسي الحالي"],
  ["CUSTOM", "فترة مخصصة"],
];

const INITIAL_FILTERS: CommonReportFilters = { preset: "LAST_30_DAYS", page: 1 };
const ABSENCE_TYPE_LABELS: Record<string, string> = { ALL: "الكل", FULL: "يوم كامل", PARTIAL: "جزئي" };
const EXCUSE_TYPE_LABELS: Record<string, string> = { ALL: "الكل", UNEXCUSED: "دون عذر", EXCUSED: "بعذر فقط", MIXED: "مختلط" };

const REPORT_TITLES: Record<Tab, string> = {
  absence: "تقرير الغياب",
  lateness: "تقرير التأخر الصباحي",
  referrals: "تقرير الإحالات للمرشد",
};

function todayIso(offsetDays = 0) {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function customDateError({ preset, fromDate, toDate }: CommonReportFilters) {
  if (preset !== "CUSTOM") return;
  if (!fromDate || !toDate) return "حدّد تاريخ البداية والنهاية.";
  if (fromDate > toDate) return "تاريخ البداية بعد تاريخ النهاية.";
}

function formatDate(value?: string) {
  if (!value) return "—";
  return new Date(`${value}T00:00:00`).toLocaleDateString("ar-SA");
}

function formatDateTime(value: Date) {
  return value.toLocaleString("ar-SA", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function formatRange(context?: ReportResponse<unknown, unknown>["context"]) {
  if (!context) return "لم يتم تحميل الفترة بعد";
  return `${formatDate(context.range.from_date)} - ${formatDate(context.range.to_date)}`;
}

function formatScope(schoolType: SchoolType, context?: ReportResponse<unknown, unknown>["context"]) {
  if (!context) return "نطاق المدرسة الحالية";
  if (context.scope.counselor_membership_id) {
    const filterScope = context.scope.section_id ? " · فصل محدد" : context.scope.grade_id ? " · صف محدد" : "";
    return `الإحالات الخاصة ${schoolType === "GIRLS" ? "بالمرشدة" : "بالمرشد"}${filterScope}`;
  }
  if (context.scope.section_id) return "فصل محدد حسب الفلتر";
  if (context.scope.grade_id) return "صف محدد حسب الفلتر";
  return "كل المدرسة";
}

function csvCell(value: string | number | null | undefined) {
  const text = value == null ? "" : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

function downloadCsv<TRow>(filename: string, rows: TRow[], columns: CsvColumn<TRow>[]) {
  const lines = [
    columns.map((column) => csvCell(column.header)).join(","),
    ...rows.map((row) => columns.map((column) => csvCell(column.value(row))).join(",")),
  ];
  const blob = new Blob([`\uFEFF${lines.join("\n")}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function fileDate(context?: ReportResponse<unknown, unknown>["context"]) {
  return context?.range.to_date ?? todayIso();
}

export function ReportsPage() {
  const queryClient = useQueryClient();
  const me = useMe();
  const schoolId = me.data?.active_school?.id ?? 0;
  const schoolName = me.data?.active_school?.name ?? "المدرسة الحالية";
  const schoolType = me.data?.active_school?.school_type ?? "BOYS";
  const isCounselorReport = me.data?.roles.includes("COUNSELOR") === true
    && !me.data.roles.some((role) => role === "SCHOOL_MANAGER" || role === "VICE_PRINCIPAL");
  const [selectedTab, setTab] = useState<Tab>("absence");
  const tab = isCounselorReport ? "referrals" : selectedTab;
  const [draft, setDraft] = useState<CommonReportFilters>({
    ...INITIAL_FILTERS,
    fromDate: todayIso(-29),
    toDate: todayIso(),
  });
  const [selectedStudent, setSelectedStudent] = useState<StudentRow | null>(null);
  const [filterReset, setFilterReset] = useState(0);
  const [isPrinting, setIsPrinting] = useState(false);
  const [clearedReports, setClearedReports] = useState<Record<Tab, boolean>>({
    absence: false,
    lateness: false,
    referrals: false,
  });

  const sectionsQuery = useQuery({
    queryKey: schoolScopedKey(schoolId, "reports", "sections", isCounselorReport),
    queryFn: async ({ signal }) => isCounselorReport
      ? (await getSections(signal)).map((section) => ({
        id: section.id, name: section.name, department: section.department,
        grade_id: section.grade.id, grade_name: section.grade.name, students_count: 0,
      }))
      : getAttendanceSections(signal),
    enabled: schoolId > 0,
  });
  const grades = useMemo(() => {
    const values = new Map<number, string>();
    for (const section of sectionsQuery.data ?? []) {
      if (section.grade_id != null) values.set(section.grade_id, section.grade_name);
    }
    return [...values.entries()];
  }, [sectionsQuery.data]);
  const sections = (sectionsQuery.data ?? []).filter(
    (section) => !draft.grade || section.grade_id === draft.grade,
  );
  const selectedSection = sectionsQuery.data?.find((section) => section.id === draft.section);
  const dateError = customDateError(draft);
  const filterLabels = [
    ...(draft.grade ? [`الصف: ${grades.find(([id]) => id === draft.grade)?.[1] ?? "صف محدد"}`] : []),
    ...(selectedSection ? [`الفصل: ${selectedSection.grade_name} / ${selectedSection.name}${selectedSection.department ? ` / ${selectedSection.department}` : ""}`] : []),
    ...(selectedStudent ? [`${studentLabel(schoolType, true)}: ${selectedStudent.full_name}`] : []),
  ];

  const updateFilters = (next: React.SetStateAction<CommonReportFilters>) => {
    setDraft((current) => {
      const resolved = typeof next === "function" ? next(current) : next;
      return { ...resolved, page: 1 };
    });
    setClearedReports((current) => ({ ...current, [tab]: false }));
  };
  const reset = () => {
    const clean = { ...INITIAL_FILTERS, fromDate: todayIso(-29), toDate: todayIso() };
    setDraft(clean);
    setSelectedStudent(null);
    setFilterReset((current) => current + 1);
    setClearedReports({ absence: false, lateness: false, referrals: false });
  };
  const onReportFilterChange = () => updateFilters((current) => current);
  const clearCurrentReport = () => setClearedReports((current) => ({ ...current, [tab]: true }));
  const restoreCurrentReport = () => setClearedReports((current) => ({ ...current, [tab]: false }));
  const refreshCurrentReport = () => {
    setDraft((current) => ({ ...current, page: 1 }));
    void queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "reports", tab) });
  };

  return (
    <div className="ds-page" data-testid="reports-page">
      <PageHeader
        icon={BarChart3}
        eyebrow="التحليل والتوثيق"
        title="مركز التقارير"
        description={isCounselorReport ? "تقارير الإحالات المحوّلة إليك مع الفلاتر والطباعة والتصدير." : `تقارير الغياب والتأخر والإحالات المخصصة ${schoolType === "GIRLS" ? "لمديرة المدرسة والوكيلة" : "لمدير المدرسة والوكيل"}.`}
        tone={isCounselorReport ? "counselor" : "executive"}
        badge={isCounselorReport ? "إحالاتي فقط" : "نطاق المدرسة الحالية"}
        actions={<Button variant="secondary" type="submit" form="active-report-print" disabled={clearedReports[tab] || schoolId <= 0 || !!dateError} loading={isPrinting} loadingLabel="جارٍ إعداد جميع النتائج للطباعة..."><Printer aria-hidden size={17} /> طباعة التقرير النشط</Button>}
      />

      <Tabs
        value={tab}
        onChange={(nextTab) => {
          if (nextTab === tab) return;
          setTab(nextTab);
          setDraft((current) => ({ ...current, page: 1 }));
        }}
        label="أنواع التقارير"
        className="print:hidden"
        items={isCounselorReport ? [{ value: "referrals", label: "إحالاتي" }] : [
          { value: "absence", label: "الغياب" },
          { value: "lateness", label: "التأخر" },
          { value: "referrals", label: schoolType === "GIRLS" ? "الإحالات للمرشدة" : "الإحالات للمرشد" },
        ]}
      />

      <ReportFilters
        key={`common-${filterReset}`}
        schoolId={schoolId}
        draft={draft}
        dateError={dateError}
        setDraft={updateFilters}
        selectedStudent={selectedStudent}
        setSelectedStudent={(student) => {
          setSelectedStudent(student);
          setDraft((current) => ({ ...current, student: student?.id ?? null, page: 1 }));
          setClearedReports((current) => ({ ...current, [tab]: false }));
        }}
        grades={grades}
        sections={sections}
        onReset={reset}
        onRefresh={refreshCurrentReport}
        schoolType={schoolType}
      />

      {tab === "absence" && (
        <AbsenceReport
          key={`absence-${filterReset}`}
          schoolId={schoolId}
          filters={draft}
          onPage={(page) => setDraft((current) => ({ ...current, page }))}
          onFilterChange={onReportFilterChange}
          dateError={dateError}
          schoolType={schoolType}
          schoolName={schoolName}
          isCleared={clearedReports.absence}
          onClear={clearCurrentReport}
          onRestore={restoreCurrentReport}
          isPrinting={isPrinting}
          onPrintingChange={setIsPrinting}
          filterLabels={filterLabels}
        />
      )}
      {tab === "lateness" && (
        <LatenessReport
          key={`lateness-${filterReset}`}
          schoolId={schoolId}
          filters={draft}
          onPage={(page) => setDraft((current) => ({ ...current, page }))}
          onFilterChange={onReportFilterChange}
          dateError={dateError}
          schoolType={schoolType}
          schoolName={schoolName}
          isCleared={clearedReports.lateness}
          onClear={clearCurrentReport}
          onRestore={restoreCurrentReport}
          isPrinting={isPrinting}
          onPrintingChange={setIsPrinting}
          filterLabels={filterLabels}
        />
      )}
      {tab === "referrals" && (
        <ReferralsReport
          key={`referrals-${filterReset}`}
          isCounselorReport={isCounselorReport}
          schoolId={schoolId}
          filters={draft}
          onPage={(page) => setDraft((current) => ({ ...current, page }))}
          onFilterChange={onReportFilterChange}
          dateError={dateError}
          schoolType={schoolType}
          schoolName={schoolName}
          isCleared={clearedReports.referrals}
          onClear={clearCurrentReport}
          onRestore={restoreCurrentReport}
          isPrinting={isPrinting}
          onPrintingChange={setIsPrinting}
          filterLabels={filterLabels}
        />
      )}
    </div>
  );
}

function ReportFilters({ schoolId, draft, dateError, setDraft, selectedStudent, setSelectedStudent, grades, sections, onReset, onRefresh, schoolType }: {
  schoolId: number;
  draft: CommonReportFilters;
  dateError?: string;
  setDraft: React.Dispatch<React.SetStateAction<CommonReportFilters>>;
  selectedStudent: StudentRow | null;
  setSelectedStudent: (student: StudentRow | null) => void;
  grades: [number, string][];
  sections: Awaited<ReturnType<typeof getAttendanceSections>>;
  onReset: () => void;
  onRefresh: () => void;
  schoolType: "BOYS" | "GIRLS";
}) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm print:hidden">
      <div className="mb-4 flex items-center gap-2"><Filter aria-hidden size={18} className="text-slate-500" /><h2 className="font-black text-slate-900">فلاتر التقرير</h2></div>
      <div className="grid min-w-0 gap-3 min-[380px]:grid-cols-2 lg:grid-cols-4">
        <Select label="الفترة" value={draft.preset} onChange={(value) => setDraft((current) => ({ ...current, preset: value as ReportPreset }))} options={PRESETS} />
        {draft.preset === "CUSTOM" && <>
          <TextField label="من" type="date" value={draft.fromDate} onChange={(event) => setDraft((current) => ({ ...current, fromDate: event.target.value }))} />
          <TextField label="إلى" type="date" value={draft.toDate} onChange={(event) => setDraft((current) => ({ ...current, toDate: event.target.value }))} error={dateError} />
        </>}
        <Select label="الصف" value={String(draft.grade ?? "")} onChange={(value) => {
          setSelectedStudent(null);
          setDraft((current) => ({ ...current, grade: value ? Number(value) : "", section: "", student: null }));
        }} options={[["", "كل الصفوف"], ...grades.map(([id, name]): [string, string] => [String(id), name])]} />
        <Select label="الفصل" value={String(draft.section ?? "")} onChange={(value) => {
          setSelectedStudent(null);
          setDraft((current) => ({ ...current, section: value ? Number(value) : "", student: null }));
        }} options={[["", "كل الفصول"], ...sections.map((section): [string, string] => [
          String(section.id), `${draft.grade ? "" : `${section.grade_name} / `}${section.name}${section.department ? ` / ${section.department}` : ""}`,
        ])]} />
        <ReportStudentFilter
          key={`${draft.grade ?? ""}/${draft.section ?? ""}`}
          schoolId={schoolId}
          grade={draft.grade}
          section={draft.section}
          schoolType={schoolType}
          selectedStudent={selectedStudent}
          onSelect={setSelectedStudent}
        />
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button onClick={onRefresh} disabled={!!dateError}><Filter aria-hidden size={16} /> تحديث النتائج</Button>
        <Button variant="secondary" onClick={onReset}><RotateCcw aria-hidden size={16} /> إعادة ضبط</Button>
        {selectedStudent && <Button variant="ghost" onClick={() => setSelectedStudent(null)}>إزالة تحديد {studentLabel(schoolType, true)}</Button>}
      </div>
    </section>
  );
}

function ReportStudentFilter({ schoolId, grade, section, schoolType, selectedStudent, onSelect }: {
  schoolId: number;
  grade: CommonReportFilters["grade"];
  section: CommonReportFilters["section"];
  schoolType: SchoolType;
  selectedStudent: StudentRow | null;
  onSelect: (student: StudentRow | null) => void;
}) {
  const label = studentLabel(schoolType, true);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const deferredSearch = useDeferredValue(search.trim());
  const isSearching = search.trim().length >= 2 && !selectedStudent;
  const searchReady = deferredSearch === search.trim();
  const candidates = useQuery({
    queryKey: schoolScopedKey(schoolId, "reports", "students", deferredSearch, grade, section, page),
    queryFn: ({ signal }) => getStudents({ search: deferredSearch, grade, section, page, status: "ACTIVE" }, signal),
    enabled: schoolId > 0 && searchReady && isSearching,
    placeholderData: keepPreviousData,
  });
  const results = searchReady && !candidates.isPlaceholderData && !candidates.isError ? candidates.data : undefined;
  return (
    <div className="min-w-0 min-[380px]:col-span-2">
      <div className="relative">
        <TextField
          label={`البحث عن ${label}`}
          type="search"
          value={selectedStudent ? selectedStudent.full_name : search}
          onChange={(event) => {
            if (selectedStudent) onSelect(null);
            setSearch(event.target.value);
            setPage(1);
          }}
          placeholder={`اكتب حرفين من اسم ${label}`}
          className="[&_input]:pe-10"
        />
        <Search aria-hidden size={16} className="pointer-events-none absolute bottom-3.5 end-3 text-slate-400" />
      </div>
      {isSearching && (
        <div className="mt-2 rounded-xl border border-slate-200 bg-white p-2">
          {!results && <p role="status" className="p-2 text-sm text-slate-600">{candidates.isError ? "تعذر البحث. غيّر عبارة البحث أو أعد المحاولة." : "جارٍ البحث..."}</p>}
          {results?.results.length === 0 && <p role="status" className="p-2 text-sm text-slate-600">لا توجد نتائج مطابقة للبحث.</p>}
          {!!results?.results.length && (
            <ul className="max-h-56 overflow-y-auto" key={page}>
              {results.results.map((student) => <li key={student.id}>
                <button type="button" onClick={() => { onSelect(student); setSearch(""); setPage(1); }} className="w-full rounded-lg p-2 text-start text-sm wrap-anywhere hover:bg-slate-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal-700">
                  <b className="block text-slate-900">{student.full_name}</b>
                  <span className="text-xs text-slate-600">{student.grade?.name ?? "—"} / {student.section?.name ?? "—"}{student.section?.department ? ` / ${student.section.department}` : ""}</span>
                </button>
              </li>)}
            </ul>
          )}
          {(candidates.data?.next || page > 1) && (
            <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2">
              <Button size="sm" variant="secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>{schoolType === "GIRLS" ? "الطالبات السابقات" : "الطلاب السابقون"}</Button>
              <span className="text-xs text-slate-600">{results ? `${results.count} نتيجة بحث` : ""}</span>
              <Button size="sm" variant="secondary" disabled={!results?.next} onClick={() => setPage(page + 1)}>{schoolType === "GIRLS" ? "الطالبات التاليات" : "الطلاب التاليون"}</Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function AbsenceReport({ schoolId, filters, onPage, onFilterChange, dateError, schoolType, schoolName, isCleared, onClear, onRestore, isPrinting, onPrintingChange, filterLabels }: ReportProps) {
  const [absenceType, setAbsenceType] = useState("ALL");
  const [excuseType, setExcuseType] = useState("ALL");
  const [excelLoading, setExcelLoading] = useState(false);
  const report = useQuery({
    queryKey: schoolScopedKey(schoolId, "reports", "absence", filters, absenceType, excuseType),
    queryFn: ({ signal }) => getAbsenceReport(filters, { absenceType, excuseType }, signal),
    enabled: schoolId > 0 && !isCleared && !dateError,
  });
  return (
    <ReportFrame
      title={REPORT_TITLES.absence}
      description={`تُجمع نتائج الغياب لكل ${studentLabel(schoolType)}. الغياب الكامل يشمل جميع الحصص المعتمدة، والغياب الجزئي يشمل يومًا سُجّل فيه حضور حصة أخرى.`}
      fileSlug="absence-report"
      dateError={dateError}
      schoolName={schoolName}
      schoolType={schoolType}
      scopeLabel={filters.student ? `سجل ${studentLabel(schoolType, true)} ${schoolType === "GIRLS" ? "المحددة" : "المحدد"} بالفلتر` : undefined}
      query={report}
      rows={report.data?.results ?? []}
      columns={absenceColumns(schoolType)}
      controls={<><Select label="نوع الغياب" value={absenceType} onChange={(value) => { setAbsenceType(value); onFilterChange(); }} options={[["ALL", "الكل"], ["FULL", "يوم كامل"], ["PARTIAL", "جزئي"]]} /><Select label="حالة العذر" value={excuseType} onChange={(value) => { setExcuseType(value); onFilterChange(); }} options={[["ALL", "الكل"], ["UNEXCUSED", "دون عذر"], ["EXCUSED", "بعذر فقط"], ["MIXED", "مختلط"]]} /></>}
      summary={(data) => <div className="max-w-sm"><MetricCard label={studentPluralLabel(schoolType)} value={data.summary.students} /></div>}
      table={(data, isPrint) => <AbsenceTable rows={data.results} showDetails={!isPrint} schoolType={schoolType} />}
      loadPrintReport={(signal) => getAbsenceReport(printFilters(filters, report.data!.context), { absenceType, excuseType }, signal)}
      onExportPdf={(signal) => downloadReportPdf("absence", filters, { absence_type: absenceType, excuse_type: excuseType }, signal)}
      printScope={JSON.stringify([schoolId, filters, absenceType, excuseType])}
      isPrinting={isPrinting}
      onPrintingChange={onPrintingChange}
      filterLabels={[...filterLabels, `نوع الغياب: ${ABSENCE_TYPE_LABELS[absenceType]}`, `حالة العذر: ${EXCUSE_TYPE_LABELS[excuseType]}`]}
      footer={report.data && <Pagination page={report.data.page} totalPages={Math.max(Math.ceil(report.data.count / report.data.page_size), 1)} onChange={onPage} />}
      excelLoading={excelLoading}
      onExportExcel={async () => {
        setExcelLoading(true);
        try {
          await downloadAbsenceReportExcel(filters, { absenceType, excuseType });
        } catch (error) {
          window.alert(error instanceof Error ? error.message : "تعذر تصدير ملف Excel.");
        } finally {
          setExcelLoading(false);
        }
      }}
      isCleared={isCleared}
      onClear={onClear}
      onRestore={onRestore}
    />
  );
}

function LatenessReport({ schoolId, filters, onPage, onFilterChange, dateError, schoolType, schoolName, isCleared, onClear, onRestore, isPrinting, onPrintingChange, filterLabels }: ReportProps) {
  const [minOccurrences, setMinOccurrences] = useState(0);
  const [minMinutes, setMinMinutes] = useState(0);
  const [excelLoading, setExcelLoading] = useState(false);
  const report = useQuery({
    queryKey: schoolScopedKey(schoolId, "reports", "lateness", filters, minOccurrences, minMinutes),
    queryFn: ({ signal }) => getLatenessReport(filters, { minOccurrences, minMinutes }, signal),
    enabled: schoolId > 0 && !isCleared && !dateError,
  });
  return (
    <ReportFrame
      title={REPORT_TITLES.lateness}
      description="نتائج التأخر الصباحي من سجلات الحضور الصباحي فقط."
      fileSlug="lateness-report"
      dateError={dateError}
      schoolName={schoolName}
      schoolType={schoolType}
      scopeLabel={filters.student ? `سجل ${studentLabel(schoolType, true)} ${schoolType === "GIRLS" ? "المحددة" : "المحدد"} بالفلتر` : undefined}
      query={report}
      rows={report.data?.results ?? []}
      columns={latenessColumns(schoolType)}
      controls={<><NumberFilter label="الحد الأدنى للمرات" value={minOccurrences} onChange={(value) => { setMinOccurrences(value); onFilterChange(); }} /><NumberFilter label="الحد الأدنى للدقائق" value={minMinutes} onChange={(value) => { setMinMinutes(value); onFilterChange(); }} /></>}
      summary={(data) => <div className="max-w-sm"><MetricCard label={studentPluralLabel(schoolType)} value={data.summary.students} /></div>}
      table={(data, isPrint) => <LatenessTable rows={data.results} range={data.context.range} showDetails={!isPrint} schoolType={schoolType} />}
      loadPrintReport={(signal) => getLatenessReport(printFilters(filters, report.data!.context), { minOccurrences, minMinutes }, signal)}
      onExportPdf={(signal) => downloadReportPdf("lateness", filters, { min_occurrences: minOccurrences || undefined, min_minutes: minMinutes || undefined }, signal)}
      printScope={JSON.stringify([schoolId, filters, minOccurrences, minMinutes])}
      isPrinting={isPrinting}
      onPrintingChange={onPrintingChange}
      filterLabels={[...filterLabels, ...(minOccurrences ? [`الحد الأدنى للمرات: ${minOccurrences}`] : []), ...(minMinutes ? [`الحد الأدنى للدقائق: ${minMinutes}`] : [])]}
      footer={report.data && <Pagination page={report.data.page} totalPages={Math.max(Math.ceil(report.data.count / report.data.page_size), 1)} onChange={onPage} />}
      excelLoading={excelLoading}
      onExportExcel={async () => {
        setExcelLoading(true);
        try {
          await downloadLatenessReportExcel(filters, { minOccurrences, minMinutes });
        } catch (error) {
          window.alert(error instanceof Error ? error.message : "تعذر تصدير ملف Excel.");
        } finally {
          setExcelLoading(false);
        }
      }}
      isCleared={isCleared}
      onClear={onClear}
      onRestore={onRestore}
    />
  );
}

function ReferralsReport({ schoolId, filters, onPage, onFilterChange, dateError, schoolType, schoolName, isCleared, onClear, onRestore, isCounselorReport, isPrinting, onPrintingChange, filterLabels }: ReportProps & { isCounselorReport: boolean }) {
  const girls = schoolType === "GIRLS";
  const counselorLabel = girls ? "المرشدة" : "المرشد";
  const referrerLabel = girls ? "المُحيلة" : "المُحيل";
  const unassignedLabel = girls ? "غير معيّنة" : "غير معيّن";
  const statusLabels = {
    OPEN: "المفتوحة",
    PENDING_VICE: `بانتظار ${roleLabel("VICE_PRINCIPAL", schoolType)}`,
    UNDER_VICE_REVIEW: `قيد معالجة ${roleLabel("VICE_PRINCIPAL", schoolType)}`,
    REFERRED: girls ? "محوّلة للمرشدة" : "محوّلة للمرشد",
    ACKNOWLEDGED: `قيد متابعة ${counselorLabel}`,
    CLOSED: "مغلقة",
    CANCELLED: "ملغاة",
  };
  const [status, setStatus] = useState<keyof typeof statusLabels | "">("");
  const [category, setCategory] = useState("");
  const [reason, setReason] = useState("");
  const [source, setSource] = useState("");
  const [counselor, setCounselor] = useState("");
  const [priority, setPriority] = useState("");
  const [excelLoading, setExcelLoading] = useState(false);
  const options = useQuery({ queryKey: schoolScopedKey(schoolId, "referral-report-options"), queryFn: ({ signal }) => getReferralReportOptions(signal), enabled: schoolId > 0 });
  const counselors = useQuery({ queryKey: schoolScopedKey(schoolId, "referral-counselors"), queryFn: ({ signal }) => getCounselors(signal), enabled: schoolId > 0 && !isCounselorReport });
  const reasons = options.data?.categories.find((item) => item.value === category)?.reasons ?? [];
  const extra = { status, category, reason_code: reason, source_type: source, counselor: isCounselorReport ? "" : counselor, priority };
  const report = useQuery({
    queryKey: schoolScopedKey(schoolId, "reports", "referrals", filters, extra),
    queryFn: ({ signal }) => getReferralsReport(filters, extra, signal),
    enabled: schoolId > 0 && !isCleared && !dateError,
  });
  return (
    <ReportFrame<ReferralRow, ReferralReportSummary>
      title={isCounselorReport ? "تقرير إحالاتي" : girls ? "تقرير الإحالات للمرشدة" : REPORT_TITLES.referrals}
      description={isCounselorReport ? "الإحالات المحوّلة إليك فقط، حسب الفترة والفلاتر المحددة." : "تظهر الإحالات وفق نطاق الرؤية والصلاحيات الحالية."}
      fileSlug="referrals-report"
      dateError={dateError}
      schoolName={schoolName}
      schoolType={schoolType}
      scopeLabel={filters.student ? `سجل ${studentLabel(schoolType, true)} ${schoolType === "GIRLS" ? "المحددة" : "المحدد"} بالفلتر` : undefined}
      query={report}
      rows={report.data?.results ?? []}
      columns={referralColumns(schoolType)}
      controls={<>
        <Select label="الحالة" value={status} onChange={(value) => { setStatus(value as typeof status); onFilterChange(); }} options={[
          ["", "الكل"], ["OPEN", statusLabels.OPEN],
          ...(!isCounselorReport ? [["PENDING_VICE", statusLabels.PENDING_VICE], ["UNDER_VICE_REVIEW", statusLabels.UNDER_VICE_REVIEW]] as [string, string][] : []),
          ["REFERRED", statusLabels.REFERRED], ["ACKNOWLEDGED", statusLabels.ACKNOWLEDGED], ["CLOSED", statusLabels.CLOSED], ["CANCELLED", statusLabels.CANCELLED],
        ]} />
        <Select label="الأولوية" value={priority} onChange={(value) => { setPriority(value); onFilterChange(); }} options={[["", "الكل"], ["HIGH", "عاجلة"], ["NORMAL", "عادية"]]} />
        <Select label="الفئة" value={category} onChange={(value) => { setCategory(value); setReason(""); onFilterChange(); }} options={[["", "الكل"], ...(options.data?.categories.map((item) => [item.value, item.label] as [string, string]) ?? [])]} />
        <Select label="السبب" value={reason} onChange={(value) => { setReason(value); onFilterChange(); }} disabled={!reasons.length} options={[["", "الكل"], ...reasons.map((item) => [item.value, item.label] as [string, string])]} />
        <Select label={referrerLabel} value={source} onChange={(value) => { setSource(value); onFilterChange(); }} options={[["", "الكل"], ["TEACHER", roleLabel("TEACHER", schoolType)], ["VICE_PRINCIPAL", roleLabel("VICE_PRINCIPAL", schoolType)], ["SCHOOL_MANAGER", roleLabel("SCHOOL_MANAGER", schoolType)]]} />
        {!isCounselorReport && <Select label={counselorLabel} value={counselor} onChange={(value) => { setCounselor(value); onFilterChange(); }} options={[["", "الكل"], ["UNASSIGNED", unassignedLabel], ...(counselors.data?.counselors.map((item) => [String(item.id), item.name] as [string, string]) ?? [])]} />}
      </>}
      summary={(data) => <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <MetricCard label="إجمالي الإحالات" value={data.summary.total} />
        {isCounselorReport ? <>
          <MetricCard label={statusLabels.ACKNOWLEDGED} value={data.summary.acknowledged} tone="amber" />
          <MetricCard label="مغلقة" value={data.summary.closed} tone="teal" />
        </> : <>
          <MetricCard label={statusLabels.PENDING_VICE} value={data.summary.new} tone="amber" />
          <MetricCard label={girls ? "تحتاج تعيين وكيلة" : "تحتاج تعيين وكيل"} value={data.summary.unassigned} tone="red" />
        </>}
        <MetricCard label={statusLabels.REFERRED} value={data.summary.referred} tone="blue" />
      </div>}
      table={(data) => <ReferralsTable rows={data.results} schoolType={schoolType} />}
      loadPrintReport={(signal) => getReferralsReport(printFilters(filters, report.data!.context), extra, signal)}
      onExportPdf={(signal) => downloadReportPdf("referrals", filters, extra, signal)}
      printScope={JSON.stringify([schoolId, filters, extra])}
      isPrinting={isPrinting}
      onPrintingChange={onPrintingChange}
      filterLabels={[
        ...filterLabels,
        ...(status ? [`الحالة: ${statusLabels[status]}`] : []),
        ...(priority ? [`الأولوية: ${priority === "HIGH" ? "عاجلة" : "عادية"}`] : []),
        ...(category ? [`الفئة: ${options.data?.categories.find((item) => item.value === category)?.label ?? category}`] : []),
        ...(reason ? [`السبب: ${reasons.find((item) => item.value === reason)?.label ?? reason}`] : []),
        ...(source ? [`${referrerLabel}: ${roleLabel(source as "TEACHER" | "VICE_PRINCIPAL" | "SCHOOL_MANAGER", schoolType)}`] : []),
        ...(!isCounselorReport && counselor ? [`${counselorLabel}: ${counselor === "UNASSIGNED" ? unassignedLabel : counselors.data?.counselors.find((item) => String(item.id) === counselor)?.name ?? "حسب الفلتر"}`] : []),
      ]}
      footer={report.data && <Pagination page={report.data.page} totalPages={Math.max(Math.ceil(report.data.count / report.data.page_size), 1)} onChange={onPage} />}
      excelLoading={excelLoading}
      onExportExcel={async () => {
        setExcelLoading(true);
        try {
          await downloadReferralsReportExcel(filters, extra);
        } catch (error) {
          window.alert(error instanceof Error ? error.message : "تعذر تصدير ملف Excel.");
        } finally {
          setExcelLoading(false);
        }
      }}
      isCleared={isCleared}
      onClear={onClear}
      onRestore={onRestore}
    />
  );
}

interface ReportProps {
  schoolId: number;
  filters: CommonReportFilters;
  onPage: (page: number) => void;
  onFilterChange: () => void;
  dateError?: string;
  schoolType: "BOYS" | "GIRLS";
  schoolName: string;
  isCleared: boolean;
  onClear: () => void;
  onRestore: () => void;
  isPrinting: boolean;
  onPrintingChange: (printing: boolean) => void;
  filterLabels: string[];
}

function printFilters(filters: CommonReportFilters, context: ReportResponse<unknown, unknown>["context"]): CommonReportFilters {
  // Freeze the displayed dates, including presets that could cross midnight during preparation.
  return { ...filters, preset: "CUSTOM", fromDate: context.range.from_date, toDate: context.range.to_date, page: 1, allResults: true };
}

function ReportFrame<TRow, TSummary = unknown>({
  title,
  description,
  fileSlug,
  dateError,
  schoolName,
  schoolType,
  scopeLabel,
  controls,
  query,
  rows,
  columns,
  summary,
  table,
  footer,
  excelLoading,
  onExportExcel,
  onExportPdf,
  isCleared,
  onClear,
  onRestore,
  loadPrintReport,
  printScope,
  isPrinting,
  onPrintingChange,
  filterLabels,
}: {
  title: string;
  description: string;
  fileSlug: string;
  dateError?: string;
  schoolName: string;
  schoolType: SchoolType;
  scopeLabel?: string;
  controls: React.ReactNode;
  query: {
    isPending: boolean;
    isError: boolean;
    error: unknown;
    data?: ReportResponse<TSummary, TRow>;
  };
  rows: TRow[];
  columns: CsvColumn<TRow>[];
  summary: (data: ReportResponse<TSummary, TRow>) => React.ReactNode;
  table: (data: ReportResponse<TSummary, TRow>, isPrint?: boolean) => React.ReactNode;
  footer?: React.ReactNode;
  excelLoading: boolean;
  onExportExcel: () => Promise<void>;
  onExportPdf: (signal: AbortSignal) => Promise<void>;
  isCleared: boolean;
  onClear: () => void;
  onRestore: () => void;
  loadPrintReport: (signal: AbortSignal) => Promise<ReportResponse<TSummary, TRow>>;
  printScope: string;
  isPrinting: boolean;
  onPrintingChange: (printing: boolean) => void;
  filterLabels: string[];
}) {
  const [printData, setPrintData] = useState<ReportResponse<TSummary, TRow> | null>(null);
  const [printError, setPrintError] = useState<{ scope: string; message: string } | null>(null);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [pdfError, setPdfError] = useState<{ scope: string; message: string } | null>(null);
  const printController = useRef<AbortController | null>(null);
  const pdfController = useRef<AbortController | null>(null);
  useEffect(() => () => {
    printController.current?.abort();
    pdfController.current?.abort();
  }, [printScope, isCleared]);

  const downloadPdf = async () => {
    if (!query.data || query.isError || isCleared || dateError || pdfController.current) return;
    const controller = new AbortController();
    pdfController.current = controller;
    setPdfError(null);
    setPdfLoading(true);
    try {
      await onExportPdf(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) {
        setPdfError({ scope: printScope, message: error instanceof Error ? error.message : "تعذر تنزيل التقرير بصيغة PDF." });
      }
    } finally {
      pdfController.current = null;
      setPdfLoading(false);
    }
  };

  const printReport = async () => {
    if (!query.data || query.isError || isCleared || dateError || isPrinting || printController.current) return;
    const controller = new AbortController();
    printController.current = controller;
    setPrintError(null);
    onPrintingChange(true);
    try {
      // The same protected report endpoint returns a single complete snapshot, without a page-size cap.
      const data = await loadPrintReport(controller.signal);
      controller.signal.throwIfAborted();
      if (data.results.length !== data.count) throw new Error("لم يتم تحميل جميع النتائج.");
      await document.fonts?.ready;
      controller.signal.throwIfAborted();
      flushSync(() => setPrintData(data));
      window.print();
    } catch (error) {
      if (!controller.signal.aborted) {
        setPrintError({ scope: printScope, message: `تعذر إعداد جميع النتائج للطباعة. ${error instanceof Error ? error.message : "أعد المحاولة."}` });
      }
    } finally {
      setPrintData(null);
      printController.current = null;
      onPrintingChange(false);
    }
  };
  usePrintShortcut(() => { void printReport(); });
  const displayedData = printData ?? query.data;
  const count = query.data?.count ?? rows.length;
  const canUseResults = rows.length > 0 && !isCleared;
  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm print:hidden">
        <h2 className="mb-4 font-black text-slate-900">فلاتر {title}</h2>
        <div className="grid min-w-0 gap-3 min-[380px]:grid-cols-2 lg:grid-cols-4">{controls}</div>
      </section>

      {isCleared ? (
        <section className="rounded-2xl border border-dashed border-slate-300 bg-white p-5 text-center shadow-sm print:hidden">
          <h2 className="text-lg font-black text-slate-900">تم مسح النتائج المعروضة</h2>
          <p className="mx-auto mt-2 max-w-2xl text-sm leading-6 text-slate-500">
            هذا الإجراء يخفي نتائج التقرير من الشاشة فقط ولا يحذف سجلات {studentPluralLabel(schoolType)} أو الحضور أو الإحالات.
          </p>
          <Button className="mt-4" variant="secondary" onClick={onRestore}><Eye aria-hidden size={16} /> إظهار النتائج مرة أخرى</Button>
        </section>
      ) : (
        <section className={`report-print-root ${fileSlug} rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5`} data-testid="report-results">
          <header className="report-print-heading flex flex-col justify-between gap-4 border-b border-slate-100 pb-4 lg:flex-row lg:items-start">
            <div className="min-w-0">
              <p className="text-xs font-bold text-slate-500">تقرير مدرسي رسمي</p>
              <h2 className="mt-1 text-xl font-black text-slate-950">{title}</h2>
              <p className="mt-1 text-sm leading-6 text-slate-500">{description}</p>
              {filterLabels.length > 0 && <p className="mt-2 text-xs leading-6 text-slate-600 wrap-anywhere" data-testid="report-filter-summary">{filterLabels.join(" · ")}</p>}
            </div>
            <dl className="grid min-w-0 gap-1 text-xs text-slate-600 wrap-anywhere sm:grid-cols-2 lg:w-96 lg:shrink-0">
              <div><dt className="font-bold text-slate-500">المدرسة</dt><dd className="font-semibold text-slate-900">{schoolName}</dd></div>
              <div><dt className="font-bold text-slate-500">الفترة</dt><dd className="font-semibold text-slate-900">{formatRange(displayedData?.context)}</dd></div>
              <div><dt className="font-bold text-slate-500">النطاق</dt><dd className="font-semibold text-slate-900">{scopeLabel ?? formatScope(schoolType, displayedData?.context)}</dd></div>
              <div><dt className="font-bold text-slate-500">وقت الإعداد</dt><dd className="font-semibold text-slate-900">{formatDateTime(new Date())}</dd></div>
            </dl>
          </header>

          <div className="report-screen-only mt-4 flex flex-col justify-between gap-3 rounded-xl bg-slate-50 p-3 sm:flex-row sm:items-center">
            <p className="text-sm font-bold text-slate-700">
              {query.data && (count > 0 ? `عدد النتائج المطابقة: ${count}` : "لا توجد نتائج مطابقة للفلاتر الحالية")}
            </p>
            <form id="active-report-print" onSubmit={(event) => { event.preventDefault(); void printReport(); }} className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={!query.data || excelLoading}
                loading={excelLoading}
                loadingLabel="جارٍ تصدير Excel..."
                onClick={onExportExcel}
              >
                <FileSpreadsheet aria-hidden size={15} /> تصدير Excel
              </Button>
              <Button variant="secondary" size="sm" type="button" disabled={!query.data || query.isError || !!dateError} loading={pdfLoading} loadingLabel="جارٍ إعداد ملف PDF..." onClick={downloadPdf}>
                <Download aria-hidden size={15} /> تنزيل PDF
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={!canUseResults}
                onClick={() => downloadCsv(`${fileSlug}-${fileDate(query.data?.context)}.csv`, rows, columns)}
              >
                <Download aria-hidden size={15} /> تصدير المعروض CSV
              </Button>
              <Button variant="secondary" size="sm" type="submit" disabled={!query.data || query.isError || !!dateError} loading={isPrinting} loadingLabel="جارٍ إعداد جميع النتائج للطباعة..."><Printer aria-hidden size={15} /> طباعة واضحة</Button>
              <Button variant="danger" size="sm" disabled={!query.data} onClick={onClear}><Trash2 aria-hidden size={15} /> مسح النتائج المعروضة</Button>
            </form>
          </div>

          {query.isPending && !dateError && <Spinner label="جارٍ إعداد التقرير..." />}
          {query.isError && <ErrorState error={query.error} />}
          {pdfError?.scope === printScope && <p role="alert" className="report-screen-only mt-4 text-sm font-bold text-red-700">{pdfError.message}</p>}
          {printError?.scope === printScope && <p role="alert" className="report-screen-only mt-4 text-sm font-bold text-red-700">{printError.message}</p>}
          {displayedData && <div className={`mt-4 ${printData ? "" : "report-screen-only"}`}>{summary(displayedData)}</div>}
          {query.data && <div className="report-screen-only mt-4">{table(query.data)}</div>}
          {!printData && <p className="hidden print:block mt-4">للطباعة بجميع النتائج المطابقة للفلاتر، استخدم «طباعة واضحة» أو «طباعة التقرير النشط» أو Ctrl+P داخل صفحة التقرير، وانتظر اكتمال إعداد النتائج.</p>}
          {printData && <div className="hidden print:block" data-testid="report-print-table"><p className="my-3 text-sm font-bold">عدد النتائج المطبوعة: {printData.count}</p>{table(printData, true)}</div>}
          {footer && <div className="report-screen-only mt-4">{footer}</div>}
        </section>
      )}
    </div>
  );
}

function Select({ label, value, onChange, options, disabled }: { label: string; value: string; onChange: (value: string) => void; options: [string, string][]; disabled?: boolean }) {
  const selectedLabel = value ? options.find(([option]) => option === value)?.[1] : undefined;
  return <SelectField label={label} value={value} title={selectedLabel} onChange={(event) => onChange(event.target.value)} disabled={disabled} className="[&_select]:min-h-11">
    {options.map(([option, text]) => <option key={option} value={option}>{text}</option>)}
  </SelectField>;
}
function NumberFilter({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return <TextField label={label} type="number" min={0} value={value} onChange={(event) => onChange(Math.max(Math.trunc(event.target.valueAsNumber || 0), 0))} />;
}
function TableShell({ children, empty }: { children: React.ReactNode; empty: boolean }) { return <DataTableShell>{empty ? <EmptyState title="لا توجد نتائج" description="غيّر الفلاتر أو الفترة ثم أعد المحاولة." compact /> : <table className="w-full min-w-[760px] text-sm">{children}</table>}</DataTableShell>; }
function AbsenceTable({ rows, showDetails, schoolType }: { rows: AbsenceRow[]; showDetails: boolean; schoolType: SchoolType }) {
  return <TableShell empty={rows.length === 0}>
    <thead><tr className="border-b bg-slate-50 text-slate-500">
      <Th>{studentLabel(schoolType, true)}</Th><Th>جوال ولي الأمر</Th><Th>الصف/الفصل</Th><Th>كامل</Th><Th>جزئي</Th><Th>حصص غياب</Th><Th>بعذر</Th><Th>دون عذر</Th>{showDetails && <Th />}
    </tr></thead>
    <tbody>{rows.map((row) => <tr key={`${row.student_id}-${row.section_id ?? `${row.grade_name}/${row.section_name}`}`} className="border-b last:border-0">
      <Td strong>{row.full_name}</Td>
      <Td><span dir="ltr">{row.guardian_mobile || "—"}</span></Td>
      <Td>{row.grade_name} / {row.section_name}{row.section_department ? ` / ${row.section_department}` : ""}</Td>
      <Td>{row.full_absence_days}</Td>
      <Td>{row.partial_absence_days}</Td>
      <Td>{row.absent_periods}</Td>
      <Td>{row.excused_absent_periods}</Td>
      <Td>{row.unexcused_absent_periods}</Td>
      {showDetails && <Td><Link to={`/students/${row.student_id}/attendance`} className="font-bold text-blue-700">التفاصيل</Link></Td>}
    </tr>)}</tbody>
  </TableShell>;
}
function LatenessTable({ rows, range, showDetails, schoolType }: {
  rows: LatenessRow[];
  range: ReportResponse<unknown, unknown>["context"]["range"];
  showDetails: boolean;
  schoolType: SchoolType;
}) {
  return <TableShell empty={rows.length === 0}>
    <thead><tr className="border-b bg-slate-50 text-slate-500"><Th>{studentLabel(schoolType, true)}</Th><Th>الصف/الفصل</Th><Th>مرات التأخر الصباحي</Th><Th>الدقائق المحتسبة</Th>{showDetails && <Th />}</tr></thead>
    <tbody>{rows.map((row) => <tr key={row.student_id} className="border-b last:border-0">
      <Td strong>{row.full_name}</Td>
      <Td>{row.grade_name ?? "—"} / {row.section_name ?? "—"}</Td>
      <Td>{row.morning_occurrences}</Td>
      <Td>{row.morning_minutes}</Td>
      {showDetails && <Td><Link to={`/students/${row.student_id}/attendance?from_date=${range.from_date}&to_date=${range.to_date}&tab=morning`} className="font-bold text-blue-700">التفاصيل</Link></Td>}
    </tr>)}</tbody>
  </TableShell>;
}
function ReferralsTable({ rows, schoolType }: { rows: ReferralRow[]; schoolType: SchoolType }) { return <TableShell empty={rows.length === 0}><thead><tr className="border-b bg-slate-50 text-slate-500"><Th>{studentLabel(schoolType, true)}</Th><Th>الفئة/السبب</Th><Th>{schoolType === "GIRLS" ? "المُحيلة" : "المُحيل"}</Th><Th>{schoolType === "GIRLS" ? "الوكيلة المسؤولة" : "الوكيل المسؤول"}</Th><Th>{schoolType === "GIRLS" ? "المرشدة" : "المرشد"}</Th><Th>الأولوية</Th><Th>الحالة</Th><Th>التاريخ</Th></tr></thead><tbody>{rows.map((row) => <tr key={row.id} className="border-b last:border-0"><Td strong>{row.student.full_name}</Td><Td>{row.category_label}<span className="block text-xs text-slate-500">{row.reason_label}</span></Td><Td>{row.created_by_name ?? "—"}</Td><Td>{row.assigned_vice_principal_name ?? (schoolType === "GIRLS" ? "غير معيّنة" : "غير معيّن")}</Td><Td>{row.assigned_counselor_name ?? "لم تُحوّل"}</Td><Td><Badge tone={row.priority === "HIGH" ? "danger" : "neutral"}>{row.priority_label}</Badge></Td><Td><Badge tone={row.status === "CLOSED" ? "success" : row.status === "CANCELLED" ? "danger" : "brand"} dot>{row.status_label}</Badge></Td><Td>{new Date(row.created_at).toLocaleDateString("ar-SA")}</Td></tr>)}</tbody></TableShell>; }
function Th({ children }: { children?: React.ReactNode }) { return <th className="p-3 text-start font-bold">{children}</th>; }
function Td({ children, strong = false }: { children: React.ReactNode; strong?: boolean }) { return <td className={`p-3 ${strong ? "font-black text-slate-900" : "text-slate-700"}`}>{children}</td>; }

const absenceColumns = (schoolType: SchoolType): CsvColumn<AbsenceRow>[] => [
  { header: studentLabel(schoolType, true), value: (row) => row.full_name },
  { header: "جوال ولي الأمر", value: (row) => row.guardian_mobile || "—" },
  { header: "الصف", value: (row) => row.grade_name },
  { header: "الفصل", value: (row) => row.section_name },
  { header: "أيام غياب كامل", value: (row) => row.full_absence_days },
  { header: "أيام غياب جزئي", value: (row) => row.partial_absence_days },
  { header: "حصص غياب", value: (row) => row.absent_periods },
  { header: "حصص بعذر", value: (row) => row.excused_absent_periods },
  { header: "حصص دون عذر", value: (row) => row.unexcused_absent_periods },
];

const latenessColumns = (schoolType: SchoolType): CsvColumn<LatenessRow>[] => [
  { header: studentLabel(schoolType, true), value: (row) => row.full_name },
  { header: "الصف", value: (row) => row.grade_name },
  { header: "الفصل", value: (row) => row.section_name },
  { header: "مرات التأخر الصباحي", value: (row) => row.morning_occurrences },
  { header: "الدقائق المحتسبة", value: (row) => row.morning_minutes },
];

const referralColumns = (schoolType: SchoolType): CsvColumn<ReferralRow>[] => [
  { header: studentLabel(schoolType, true), value: (row) => row.student.full_name },
  { header: "الصف", value: (row) => row.student.grade_name },
  { header: "الفصل", value: (row) => row.student.section_name },
  { header: "الفئة", value: (row) => row.category_label },
  { header: "السبب", value: (row) => row.reason_label },
  { header: schoolType === "GIRLS" ? "المحيلة" : "المحيل", value: (row) => row.created_by_name },
  { header: schoolType === "GIRLS" ? "الوكيلة المسؤولة" : "الوكيل المسؤول", value: (row) => row.assigned_vice_principal_name ?? (schoolType === "GIRLS" ? "غير معيّنة" : "غير معيّن") },
  { header: schoolType === "GIRLS" ? "المرشدة" : "المرشد", value: (row) => row.assigned_counselor_name ?? (schoolType === "GIRLS" ? "غير معيّنة" : "غير معيّن") },
  { header: "الأولوية", value: (row) => row.priority_label },
  { header: "الحالة", value: (row) => row.status_label },
  { header: "التاريخ", value: (row) => new Date(row.created_at).toLocaleDateString("ar-SA") },
];
