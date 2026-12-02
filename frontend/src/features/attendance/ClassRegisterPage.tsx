import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight, CalendarDays, Check, ClipboardList, Clock3, Pencil,
  Printer, Search, Users, X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { ApiError } from "@/api/client";
import { Button } from "@/components/Button";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { Spinner } from "@/components/Spinner";
import { schoolScopedKey, useMe } from "@/features/auth/useMe";
import { correctStudentAttendance, getSections } from "@/features/students/api";
import { studentMarkLabel } from "@/features/students/labels";
import { useDialogA11y } from "@/hooks/useDialogA11y";
import { usePrintShortcut } from "@/hooks/usePrintShortcut";
import type { SchoolType } from "@/types/auth";
import { schoolLocalDate } from "@/utils/dates";
import { studentLabel, studentPluralLabel } from "@/utils/roles";

import { getClassRegister } from "./api";
import type { ClassRegister, RegisterPeriod, RegisterStudent } from "./api";
import { sectionLabel } from "./sectionLabel";
import "./classRegister.css";

const dateFormatter = new Intl.DateTimeFormat("ar-SA-u-ca-gregory", {
  dateStyle: "full", timeZone: "UTC",
});
const numberFormatter = new Intl.NumberFormat("ar-SA");
const periodLabels: Record<RegisterPeriod["status"], string> = {
  SUBMITTED: "معتمدة",
  IN_PROGRESS: "قيد التحضير",
  NOT_RECORDED: "لم تُعتمد",
  UPCOMING: "لم تبدأ",
};
const backLink = "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2";

type Mark = "PRESENT" | "ABSENT";
type Correction = { student: RegisterStudent; period: RegisterPeriod; previous: Mark };

function normalizeName(value: string) {
  return value.normalize("NFKC").replace(/[\u064B-\u065F\u0670\u0640]/gu, "")
    .replace(/[أإآٱ]/gu, "ا").replace(/ى/gu, "ي").replace(/\s+/gu, " ").trim().toLowerCase();
}

function statusFor(student: RegisterStudent, period: RegisterPeriod) {
  return period.status === "SUBMITTED" ? student.absences[period.sequence] ?? "PRESENT" : period.status;
}

function statusLabel(status: ReturnType<typeof statusFor>, schoolType: SchoolType) {
  if (status === "EXCUSED") return "غياب بعذر";
  if (status === "PRESENT" || status === "ABSENT") return studentMarkLabel(status, schoolType);
  return periodLabels[status];
}

function absenceCount(student: RegisterStudent, periods: RegisterPeriod[]) {
  return periods.filter((period) => period.status === "SUBMITTED" && student.absences[period.sequence]).length;
}

export function ClassRegisterPage() {
  const me = useMe();
  const schoolId = me.data?.active_school?.id ?? 0;
  // Remounting clears selections and any open correction if the active school changes.
  return <RegisterSelection key={schoolId} schoolId={schoolId} schoolType={me.data?.active_school?.school_type ?? "BOYS"} />;
}

function RegisterSelection({ schoolId, schoolType }: { schoolId: number; schoolType: SchoolType }) {
  const [params, setParams] = useSearchParams();
  const requestedSection = Number(params.get("section"));
  const sectionId = Number.isSafeInteger(requestedSection) && requestedSection > 0 ? requestedSection : 0;
  const date = params.get("date") ?? "";
  const sections = useQuery({
    queryKey: schoolScopedKey(schoolId, "register-sections"),
    queryFn: ({ signal }) => getSections(signal, true),
    enabled: schoolId > 0,
  });
  const register = useQuery({
    queryKey: schoolScopedKey(schoolId, "class-register", sectionId, date),
    queryFn: ({ signal }) => getClassRegister(sectionId, date, signal),
    enabled: schoolId > 0 && Number.isSafeInteger(sectionId) && sectionId > 0,
    refetchInterval: (query) => query.state.data && query.state.data.date === query.state.data.today ? 60_000 : false,
  });
  const today = register.data?.today ?? schoolLocalDate();
  const change = (key: "section" | "date", value: string) => {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    });
  };
  const hasSelection = sectionId > 0;

  return (
    <div className="ds-page class-register">
      <div className="register-screen-only">
        <PageHeader
          icon={ClipboardList}
          eyebrow="متابعة التحضير"
          title="سجل حضور الفصل اليومي"
          description="راجع حضور الحصص، صحّح الحالة من خانة الطالب، واطبع سجل اليوم."
          actions={<Link to="/attendance/monitoring" className={`${backLink} bg-white/10 text-white ring-1 ring-white/20 hover:bg-white/20`}><ArrowRight aria-hidden size={18} /> متابعة التحضير</Link>}
        />
        <section className="register-selectors mt-4" aria-label="اختيار الفصل واليوم">
          <label>
            <span><Users aria-hidden size={17} /> الفصل الدراسي</span>
            <select value={sectionId || ""} onChange={(event) => change("section", event.target.value)} disabled={sections.isPending}>
              <option value="">اختر الفصل</option>
              {sections.data?.map((section) => (
                <option key={section.id} value={section.id}>
                  {sectionLabel(section.grade.name, section.name, section.department)}{!section.is_active ? " (مؤرشف)" : ""}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span><CalendarDays aria-hidden size={17} /> تاريخ التحضير</span>
            <input type="date" value={date || today} max={today} onChange={(event) => change("date", event.target.value)} />
          </label>
          <Button variant="secondary" onClick={() => change("date", "")} disabled={!date || date === today}>اليوم</Button>
        </section>
      </div>

      {sections.isError && <div className="register-screen-only"><ErrorState error={sections.error} /><Button variant="secondary" onClick={() => void sections.refetch()}>إعادة تحميل الفصول</Button></div>}
      {!hasSelection && !sections.isError && <div className="register-empty register-screen-only"><ClipboardList aria-hidden size={26} /><h2>اختر فصلًا لعرض سجل حضوره</h2><p>يمكنك اختيار يوم سابق من حقل التاريخ.</p></div>}
      {hasSelection && register.isPending && <div className="register-screen-only"><Spinner label="جارٍ تحميل سجل الفصل..." /></div>}
      {hasSelection && register.isError && <div className="register-screen-only"><ErrorState error={register.error} /><Button variant="secondary" onClick={() => void register.refetch()}>إعادة تحميل السجل</Button></div>}
      {hasSelection && register.data && !register.isError && <RegisterWorkspace
        key={`${register.data.section.id}:${register.data.date}`}
        data={register.data}
        schoolId={schoolId}
        schoolType={schoolType}
      />}
    </div>
  );
}

function RegisterWorkspace({ data, schoolId, schoolType }: { data: ClassRegister; schoolId: number; schoolType: SchoolType }) {
  const [search, setSearch] = useState("");
  const [selection, setSelection] = useState<number[]>([]);
  const [onlyAbsent, setOnlyAbsent] = useState(false);
  const [preview, setPreview] = useState(false);
  const [printSelection, setPrintSelection] = useState(false);
  const [correction, setCorrection] = useState<Correction | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const previewTitle = useRef<HTMLHeadingElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  const matchingPeriods = data.periods.filter((period) => selection.includes(period.sequence));
  const visiblePeriods = matchingPeriods.length ? matchingPeriods : data.periods;
  const query = normalizeName(search);
  const visibleStudents = data.students.filter((student) =>
    (!query || normalizeName(student.full_name).includes(query))
    && (!onlyAbsent || absenceCount(student, visiblePeriods) > 0),
  );
  const submitted = data.periods.filter((period) => period.status === "SUBMITTED").length;
  const unapproved = data.periods.length - submitted;
  const canPrint = data.periods.length > 0 && !correction;
  const dateLabel = dateFormatter.format(new Date(`${data.date}T00:00:00Z`));
  const classLabel = sectionLabel(data.section.grade_name, data.section.name, data.section.department);
  const scopePeriods = preview && printSelection ? visiblePeriods : data.periods;
  const subject = studentLabel(schoolType, true);
  const studentGroup = studentPluralLabel(schoolType);
  const partialHistory = data.schedule_status === "UNKNOWN";

  useEffect(() => {
    if (preview) previewTitle.current?.focus();
  }, [preview]);

  function openPreview() {
    setPrintSelection(false);
    setPreview(true);
  }

  function closePreview() {
    setPreview(false);
    requestAnimationFrame(() => previewButton.current?.focus());
  }

  usePrintShortcut(() => {
    if (!canPrint) return;
    if (preview) window.print();
    else openPreview();
  });

  function togglePeriod(sequence: number) {
    setSelection((current) => current.includes(sequence)
      ? current.filter((item) => item !== sequence)
      : [...current, sequence]);
  }

  return (
    <>
      <div className="register-screen-only" hidden={preview}>
        <section className="register-panel" aria-label="نتائج سجل الفصل">
          <div className="register-heading">
            <div>
              <p className="register-date"><CalendarDays aria-hidden size={16} /> {dateLabel}</p>
              <h2>{classLabel}</h2>
            </div>
            <Button ref={previewButton} onClick={openPreview} disabled={!canPrint}><Printer aria-hidden size={18} /> معاينة الطباعة</Button>
          </div>
          <dl className="register-metrics">
            <div><Users aria-hidden size={19} /><div><dt>{studentGroup}</dt><dd>{numberFormatter.format(data.students.length)}</dd></div></div>
            <div><Check aria-hidden size={19} /><div><dt>حصص معتمدة</dt><dd>{numberFormatter.format(submitted)} <small>من {numberFormatter.format(data.periods.length)}</small></dd></div></div>
            <div><Clock3 aria-hidden size={19} /><div><dt>حصص لم تُعتمد بعد</dt><dd>{numberFormatter.format(unapproved)}</dd></div></div>
          </dl>
          {partialHistory && <p className="register-notice">جدول الحصص لهذا التاريخ غير محفوظ. يعرض السجل الحصص التي توجد لها جلسات محفوظة.</p>}
          {!data.periods.length ? <div className="register-empty">
            <CalendarDays aria-hidden size={24} />
            <h3>{data.schedule_status === "NON_SCHOOL_DAY" ? "هذا التاريخ خارج أيام الدوام" : "لا توجد حصص قابلة للعرض في هذا التاريخ"}</h3>
          </div> : (
            <>
              <div className="register-tools">
                <label className="register-search">
                  <Search size={17} aria-hidden />
                  <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} aria-label={`البحث باسم ${subject}`} placeholder={`ابحث باسم ${subject}`} />
                </label>
                <label className="register-checkbox"><input type="checkbox" checked={onlyAbsent} onChange={(event) => setOnlyAbsent(event.target.checked)} /> عرض الغياب فقط</label>
              </div>
              <div className="register-periods" role="group" aria-label="الحصص المعروضة">
                <button type="button" aria-pressed={!matchingPeriods.length} onClick={() => setSelection([])}>كل الحصص</button>
                {data.periods.map((period) => <button type="button" key={period.sequence} aria-pressed={selection.includes(period.sequence)} onClick={() => togglePeriod(period.sequence)}>{period.name}</button>)}
              </div>
              <div className="register-table-scroll" role="region" aria-label="جدول حضور الحصص" tabIndex={0}>
                <RegisterTable
                  students={visibleStudents} periods={visiblePeriods} schoolType={schoolType}
                  date={data.date} sectionId={data.section.id}
                  onCorrect={(nextCorrection) => { setAnnouncement(""); setCorrection(nextCorrection); }}
                />
              </div>
              <div className="register-footer">
                <span>عرض {numberFormatter.format(visibleStudents.length)} من {numberFormatter.format(data.students.length)}</span>
                <span><Pencil size={14} aria-hidden /> اضغط على الحالة في حصة معتمدة لتصحيحها.</span>
              </div>
            </>
          )}
        </section>
        <div role="status">{announcement && <p className="register-success">{announcement}</p>}</div>
      </div>

      {preview && <section className="register-preview-bar register-screen-only" aria-label="إعدادات الطباعة">
        <div>
          <Button variant="ghost" onClick={closePreview}><ArrowRight aria-hidden size={17} /> العودة للسجل</Button>
          <h2 ref={previewTitle} tabIndex={-1}>معاينة سجل الفصل</h2>
          <p>مقاس A4 أفقي · {numberFormatter.format(data.students.length)} في كشف الفصل</p>
        </div>
        <div className="register-preview-actions">
          {matchingPeriods.length > 0 && matchingPeriods.length < data.periods.length && (
            <label className="register-checkbox"><input type="checkbox" checked={printSelection} onChange={(event) => setPrintSelection(event.target.checked)} /> طباعة الحصص المحددة فقط</label>
          )}
          <Button onClick={() => window.print()}><Printer aria-hidden size={18} /> طباعة سجل الفصل</Button>
        </div>
      </section>}

      {data.periods.length > 0 && <article className={`register-sheet${preview ? " register-sheet-preview" : ""}`} aria-hidden={!preview}>
        <header className="register-sheet-header">
          <div>
            <p>{data.school_name}</p>
            <h2>سجل حضور الفصل اليومي</h2>
            <span>{classLabel}</span>
          </div>
          <div className="register-sheet-date">
            <strong>{dateLabel}</strong>
            <span>{numberFormatter.format(submitted)} من {numberFormatter.format(data.periods.length)} حصص معتمدة</span>
            {(unapproved > 0 || partialHistory) && <strong className="register-sheet-alert">{partialHistory ? "الجدول التاريخي غير مكتمل" : "التحضير غير مكتمل"}</strong>}
          </div>
        </header>
        <p className="register-sheet-scope">{scopePeriods.length < data.periods.length ? `الحصص المطبوعة · ${scopePeriods.map((period) => period.name).join("، ")}` : "جميع حصص اليوم"} <span>·</span> {numberFormatter.format(data.students.length)} في كشف الفصل</p>
        <RegisterTable students={data.students} periods={scopePeriods} schoolType={schoolType} date={data.date} sectionId={data.section.id} />
      </article>}

      {correction && <CorrectionDialog correction={correction} schoolId={schoolId} schoolType={schoolType} onClose={() => setCorrection(null)} onSaved={() => {
        setAnnouncement(`تم حفظ تصحيح حضور ${correction.student.full_name} في ${correction.period.name}.`);
        setCorrection(null);
      }} />}
    </>
  );
}

function RegisterTable({ students, periods, schoolType, date, sectionId, onCorrect }: {
  students: RegisterStudent[];
  periods: RegisterPeriod[];
  schoolType: SchoolType;
  date: string;
  sectionId: number;
  onCorrect?: (correction: Correction) => void;
}) {
  const hasApprovedPeriod = periods.some((period) => period.status === "SUBMITTED");
  return (
    <table className="register-table">
      <thead><tr>
        <th scope="col" className="register-student-name">{studentLabel(schoolType, true)}</th>
        {periods.map((period) => <th scope="col" key={period.sequence}>
          <strong>{period.name}</strong>
          {period.start_time && period.end_time && <bdi dir="ltr">{period.start_time} – {period.end_time}</bdi>}
          <small data-period-status={period.status}>{periodLabels[period.status]}</small>
          {onCorrect && period.can_prepare && (
            <Link className="register-prepare" to={`/attendance/section/${sectionId}?date=${date}&period=${period.sequence}`} state={{ returnToRegister: true }}>
              {period.status === "IN_PROGRESS" ? "استكمال التحضير" : "فتح التحضير"}
            </Link>
          )}
        </th>)}
        <th scope="col" className="register-total">حصص الغياب</th>
      </tr></thead>
      <tbody>
        {students.map((student) => <tr key={student.id}>
          <th scope="row" className="register-student-name">{student.full_name}</th>
          {periods.map((period) => {
            const status = statusFor(student, period);
            const label = statusLabel(status, schoolType);
            const badge = <span className="register-mark" data-mark={status} title={label}>
              <span className="register-mark-dot" aria-hidden />{label}
            </span>;
            return <td key={period.sequence}>{onCorrect && period.session_id && period.session_updated_at ? (
              <button type="button" className="register-cell-button" aria-label={`تصحيح حضور ${student.full_name}، ${period.name}، ${label}`}
                onClick={() => onCorrect({ student, period, previous: status === "PRESENT" ? "PRESENT" : "ABSENT" })}>{badge}<Pencil className="register-cell-pencil" aria-hidden size={13} /></button>
            ) : badge}</td>;
          })}
          <td className="register-total">{hasApprovedPeriod ? numberFormatter.format(absenceCount(student, periods)) : "—"}</td>
        </tr>)}
        {students.length === 0 && <tr><td className="register-no-rows" colSpan={periods.length + 2}>{onCorrect ? "لا توجد أسماء مطابقة في كشف الفصل." : "لا يوجد طلاب مقيدون في الفصل لهذا التاريخ."}</td></tr>}
      </tbody>
    </table>
  );
}

function CorrectionDialog({ correction, schoolId, schoolType, onClose, onSaved }: {
  correction: Correction;
  schoolId: number;
  schoolType: SchoolType;
  onClose: () => void;
  onSaved: () => void;
}) {
  const client = useQueryClient();
  const [nextStatus, setNextStatus] = useState<Mark>(correction.previous === "PRESENT" ? "ABSENT" : "PRESENT");
  const [reason, setReason] = useState("");
  const mutation = useMutation({
    mutationFn: () => correctStudentAttendance(
      correction.student.id, correction.period.session_id!, nextStatus, reason.trim(), correction.period.session_updated_at!,
    ),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: schoolScopedKey(schoolId) });
      onSaved();
    },
    onError: async (error) => {
      if (isStaleCorrection(error)) await client.invalidateQueries({ queryKey: schoolScopedKey(schoolId) });
    },
  });
  const close = () => { if (!mutation.isPending) onClose(); };
  const dialog = useDialogA11y<HTMLDivElement>(true, close);
  const conflict = isStaleCorrection(mutation.error);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!mutation.isPending && !conflict && reason.trim() && nextStatus !== correction.previous) {
      mutation.mutate();
    }
  };
  const rawStatus = statusFor(correction.student, correction.period);

  return (
    <div className="register-dialog-backdrop register-screen-only">
      <div className="register-dialog" ref={dialog} role="dialog" aria-modal="true" aria-labelledby="register-correction-title" tabIndex={-1}>
        <div className="register-dialog-heading">
          <div><h2 id="register-correction-title">تصحيح حضور الحصة</h2><p>{correction.student.full_name} · {correction.period.name}</p></div>
          <Button variant="ghost" size="icon" aria-label="إغلاق تصحيح الحضور" disabled={mutation.isPending} onClick={close}><X aria-hidden size={20} /></Button>
        </div>
        <p className="register-current-status">الحالة الحالية <strong>{statusLabel(rawStatus, schoolType)}</strong></p>
        <form onSubmit={submit}>
          <fieldset disabled={mutation.isPending || conflict}>
            <legend>الحالة بعد التصحيح</legend>
            <div className="register-correction-options">{(["PRESENT", "ABSENT"] as const).map((status) => (
              <label key={status}><input type="radio" name="register-correction-status" value={status} checked={nextStatus === status} onChange={() => setNextStatus(status)} /> {studentMarkLabel(status, schoolType)}</label>
            ))}</div>
            <label className="register-reason">
              <span>سبب التصحيح (مطلوب)</span>
              <textarea required maxLength={300} rows={3} data-dialog-initial-focus value={reason} onChange={(event) => setReason(event.target.value)} placeholder="مثال: جرت مراجعة التحضير مع معلم الحصة" />
            </label>
          </fieldset>
          {conflict && <p role="alert" className="register-notice">تغيّر سجل الحصة أثناء التعديل. أغلق النافذة وافتح الخانة من جديد لمراجعة الحالة المحدثة.</p>}
          {mutation.error && !conflict && <ErrorState error={mutation.error} />}
          <div className="register-dialog-actions">
            <Button variant="secondary" onClick={close} disabled={mutation.isPending}>{conflict ? "إغلاق" : "إلغاء"}</Button>
            <Button type="submit" loading={mutation.isPending} loadingLabel="جارٍ حفظ التصحيح..." disabled={conflict || !reason.trim() || nextStatus === correction.previous}><Check aria-hidden size={18} /> حفظ التصحيح</Button>
          </div>
        </form>
      </div>
    </div>
  );
}

function isStaleCorrection(error: unknown) {
  return error instanceof ApiError && ["ATTENDANCE_SESSION_CHANGED", "ATTENDANCE_STATUS_UNCHANGED"].includes(error.code);
}
