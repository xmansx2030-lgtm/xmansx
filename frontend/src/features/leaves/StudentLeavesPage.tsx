import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CalendarDays,
  ChevronDown,
  Clock3,
  DoorOpen,
  Plus,
  Search,
  UserRoundCheck,
} from "lucide-react";
import { useDeferredValue, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";

import { ApiError } from "@/api/client";
import { adaptivePollingInterval, POLLING } from "@/app/polling";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { Modal } from "@/components/Modal";
import { PageHeader } from "@/components/PageHeader";
import { Pagination } from "@/components/Pagination";
import { Spinner } from "@/components/Spinner";
import { schoolScopedKey, useMe } from "@/features/auth/useMe";
import {
  cancelStudentLeave,
  createStudentLeave,
  getStudentLeaves,
  getPickupOptions,
  type LeaveStage,
  type StudentLeaveRow,
} from "@/features/leaves/api";
import { LeaveExitReceipt, LeaveQueueFilter, LeaveStatus } from "@/features/leaves/LeaveStatus";
import { formatGateTimestamp, formatLeaveTime, getLeaveStage, leaveStageLabels, normalizeLastFourInput } from "@/features/leaves/presentation";
import { useActiveSchoolId, useActiveSchoolType } from "@/features/settings/hooks";
import { getStudents, type StudentRow } from "@/features/students/api";
import { schoolLocalDate, schoolLocalTime } from "@/utils/dates";
import { roleLabel, studentLabel, studentPluralLabel } from "@/utils/roles";

const leavePollInterval = adaptivePollingInterval(POLLING.gate);
const leaveStages = Object.keys(leaveStageLabels) as LeaveStage[];
const inputClass = "mt-1 min-h-11 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 font-normal focus-visible:outline-2 focus-visible:outline-teal-700";

function dateLabel(value: string) {
  if (!value) return "جميع التواريخ";
  return new Intl.DateTimeFormat("ar-SA", { dateStyle: "medium" }).format(
    new Date(`${value}T12:00:00`),
  );
}

function weekdayLabel(value: string) {
  if (!value) return "جميع الأيام";
  return new Intl.DateTimeFormat("ar-SA", { weekday: "long" }).format(
    new Date(`${value}T12:00:00`),
  );
}

export function StudentLeavesPage() {
  const schoolId = useActiveSchoolId();
  return <StudentLeavesWorkspace key={schoolId} schoolId={schoolId} />;
}

function StudentLeavesWorkspace({ schoolId }: { schoolId: number }) {
  const me = useMe();
  const schoolType = useActiveSchoolType();
  const student = studentLabel(schoolType, true);
  const students = studentPluralLabel(schoolType);
  const queryClient = useQueryClient();
  const today = schoolLocalDate();
  const canManage = me.data?.roles.some(
    (role) => role === "SCHOOL_MANAGER" || role === "VICE_PRINCIPAL",
  ) ?? false;
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const date = selectedDate ?? today;
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search.trim());
  const [workflow, setWorkflow] = useState<LeaveStage | "">("");
  const [page, setPage] = useState(1);
  const [formOpen, setFormOpen] = useState(false);
  const [notice, setNotice] = useState<{ kind: "created" | "cancelled"; leave: StudentLeaveRow } | null>(null);

  const leaves = useQuery({
    queryKey: schoolScopedKey(schoolId, "student-leaves", { date, search: deferredSearch, workflow, page }),
    queryFn: ({ signal }) => getStudentLeaves({ date, search: deferredSearch, workflow, page }, signal),
    enabled: schoolId > 0 && canManage,
    refetchInterval: date === today ? leavePollInterval : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: date === today ? "always" : true,
  });

  const refresh = () => Promise.all([
    queryClient.invalidateQueries({
      queryKey: schoolScopedKey(schoolId, "student-leaves"),
    }),
    queryClient.invalidateQueries({
      queryKey: schoolScopedKey(schoolId, "dashboard"),
    }),
    queryClient.invalidateQueries({
      queryKey: schoolScopedKey(schoolId, "gate-student-leaves"),
    }),
    queryClient.invalidateQueries({
      queryKey: schoolScopedKey(schoolId, "student-profile-summary"),
    }),
  ]);

  if (me.isSuccess && !canManage) return null;

  const summary = leaves.data?.workflow_summary;
  const hiddenStage = date === today ? "unconfirmed" : date ? "pending" : null;
  const stages = leaveStages.filter((stage) => stage !== hiddenStage);
  const created = notice?.kind === "created" ? notice.leave : null;
  const hasFilters = date !== today || search.trim() !== "" || workflow !== "";
  function resetFilters(nextDate = today) {
    setSelectedDate(nextDate === today ? null : nextDate);
    setSearch("");
    setWorkflow("");
    setPage(1);
  }

  function changeWorkflow(nextWorkflow: LeaveStage | "") {
    setWorkflow(nextWorkflow);
    setPage(1);
  }

  function openForm() {
    setNotice(null);
    setFormOpen(true);
  }

  return (
    <div className="ds-page" data-testid="student-leaves-page">
      <PageHeader
        icon={DoorOpen}
        eyebrow="إدارة الخروج المدرسي"
        title={`استئذانات ${students}`}
        description="اعتمد الاستئذان وتابع حالته حتى تسجيل الخروج الفعلي."
        tone="executive"
        badge={me.data?.roles.includes("VICE_PRINCIPAL") ? `مساحة ${roleLabel("VICE_PRINCIPAL", me.data.active_school?.school_type)}` : "إشراف الإدارة"}
        actions={(
          <Button variant="header" onClick={openForm}>
            <Plus aria-hidden size={18} /> تسجيل استئذان
          </Button>
        )}
      />

      {created && (
        <Alert tone="success" title={`تم تسجيل استئذان ${created.student.full_name}`} live
          actions={(
            <>
              {created.leave_date === today && <Link className="inline-flex min-h-11 items-center rounded-xl bg-teal-700 px-3 font-bold text-white hover:bg-teal-800" to={`/gate?leave=${created.id}`}>متابعة حالة الخروج</Link>}
              <Link className="inline-flex min-h-11 items-center rounded-xl px-3 font-bold text-teal-900 underline underline-offset-4" to={`/students/${created.student.id}/attendance?tab=leaves`}>استئذانات {student}</Link>
            </>
          )}>
          {created.leave_date === today ? "أُضيف الاستئذان إلى قائمة البوابة. تُحدّث الحالة هنا عند تسجيل الخروج." : `حُفظ الاستئذان في سجل التاريخ المحدد وفي ملف ${student}.`}
        </Alert>
      )}
      {notice?.kind === "cancelled" && <Alert tone="success" title={`أُلغي استئذان ${notice.leave.student.full_name}`} live>حُفظ سبب الإلغاء في السجل.</Alert>}

      <section className="ds-surface space-y-4 p-4 sm:p-5" aria-labelledby="leave-filters-heading">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <h2 id="leave-filters-heading" className="text-lg font-bold text-slate-900">متابعة الاستئذانات</h2>
          <Link to="/gate" className="inline-flex min-h-11 items-center gap-2 rounded-xl px-2 text-sm font-bold text-teal-800 hover:bg-teal-50 focus-visible:outline-2 focus-visible:outline-teal-700"><DoorOpen aria-hidden size={17} /> قائمة البوابة اليوم</Link>
        </div>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,13rem)]">
          <label className="min-w-0 text-sm font-bold text-slate-700">بحث في السجل
            <input type="search" maxLength={200} value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} placeholder="الاسم أو الرقم الطلابي" className={inputClass} />
          </label>
          <label className="min-w-0 text-sm font-bold text-slate-700">التاريخ
            <input type="date" value={date} max={today} onChange={(event) => {
              const value = event.target.value;
              setSelectedDate(value === today ? null : value);
              if ((value === today && workflow === "unconfirmed") || (value && value < today && workflow === "pending")) setWorkflow("");
              setPage(1);
            }} className={inputClass} />
          </label>
        </div>
        <div className={`grid grid-cols-2 gap-2.5 ${date ? "md:grid-cols-3" : "lg:grid-cols-4"}`} role="group" aria-label="تصفية حسب حالة الخروج">
          {stages.map((stage) => <LeaveQueueFilter key={stage} stage={stage} count={summary?.[stage]} active={workflow === stage} onClick={() => changeWorkflow(workflow === stage ? "" : stage)} />)}
        </div>
        {hasFilters && <div className="flex flex-wrap gap-1 border-t border-slate-100 pt-1">
          {workflow && <Button variant="ghost" onClick={() => changeWorkflow("")}>جميع الحالات</Button>}
          {(date !== today || search.trim()) && <Button variant="ghost" onClick={() => resetFilters()}>العودة إلى سجل اليوم</Button>}
        </div>}
      </section>

      {leaves.isPending && <div className="grid min-h-48 place-items-center"><Spinner /></div>}
      {leaves.isError && <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4"><ErrorState error={leaves.error} /><Button variant="secondary" onClick={() => void leaves.refetch()}>إعادة تحميل الاستئذانات</Button></section>}
      {leaves.data && !leaves.isError && (
        <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm" aria-label="سجل الاستئذانات">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-teal-50/40 px-5 py-4">
            <div><h2 className="font-bold text-slate-900">{date === today ? "سجل اليوم" : date ? `سجل ${dateLabel(date)}` : "سجل جميع التواريخ"}</h2><p className="mt-1 text-xs text-slate-600">{date && `${weekdayLabel(date)} · `}{workflow && `${leaveStageLabels[workflow]} · `}{leaves.data.count} سجل مطابق</p></div>
            {leaves.isFetching && <span className="text-xs text-blue-700">جارٍ التحديث...</span>}
          </div>
          {leaves.data.results.length === 0 ? (
            <div className="p-4"><EmptyState icon={DoorOpen} title={hasFilters ? "لا توجد استئذانات مطابقة" : "لا توجد استئذانات اليوم"} description={hasFilters ? "جرّب تغيير التاريخ أو البحث أو الحالة." : "يظهر الاستئذان هنا وفي قائمة البوابة فور اعتماده."} /></div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {leaves.data.results.map((leave) => <LeaveRow key={leave.id} leave={leave} today={today} onCancelled={(cancelled) => {
                setNotice({ kind: "cancelled", leave: cancelled });
                return refresh();
              }} />)}
            </ul>
          )}
          <Pagination page={page} hasPrevious={Boolean(leaves.data.previous)} hasNext={Boolean(leaves.data.next)} onChange={setPage} className="border-t border-slate-100 p-4" />
        </section>
      )}

      {formOpen && (
        <LeaveForm
          today={today}
          schoolType={schoolType}
          onClose={() => setFormOpen(false)}
          onCreated={(leave) => { setNotice({ kind: "created", leave }); setFormOpen(false); resetFilters(leave.leave_date); void refresh(); }}
        />
      )}
    </div>
  );
}

function LeaveForm({ today, schoolType, onClose, onCreated }: { today: string; schoolType: "BOYS" | "GIRLS"; onClose: () => void; onCreated: (leave: StudentLeaveRow) => void }) {
  const schoolId = useActiveSchoolId();
  const [student, setStudent] = useState<StudentRow | null>(null);
  const [pickupId, setPickupId] = useState("");
  const [checkPickup, setCheckPickup] = useState(false);
  const [custodyAcknowledgement, setCustodyAcknowledgement] = useState<number | undefined>();
  const [leaveDate, setLeaveDate] = useState(today);
  const [leaveTime, setLeaveTime] = useState(schoolLocalTime);
  const [reason, setReason] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [recipientRelationship, setRecipientRelationship] = useState("");
  const [recipientIdLast4, setRecipientIdLast4] = useState("");
  const recipientDetails = useRef<HTMLDetailsElement>(null);
  const dateInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const pickup = useQuery({
    queryKey: schoolScopedKey(schoolId, "student-leave-pickup", student?.id),
    queryFn: ({ signal }) => getPickupOptions(student!.id, signal),
    enabled: Boolean(student && (student.guardian_pickup_managed || student.custody_review_required || checkPickup)),
    staleTime: 0,
    retry: false,
  });
  const managedPickup = Boolean(student?.guardian_pickup_managed || checkPickup || pickup.data?.managed);
  const custodyRevision = pickup.data?.custody_revision ?? 0;
  const custodyRequired = Boolean(student?.custody_review_required || custodyRevision);
  const custodyReady = !custodyRequired || (
    custodyRevision > 0 && custodyAcknowledgement === custodyRevision && !pickup.isFetching && !pickup.isError
  );
  const create = useMutation({
    mutationFn: () => createStudentLeave({
      student_id: student!.id,
      leave_date: leaveDate,
      leave_time: leaveTime,
      reason: reason.trim(),
      ...(custodyRequired ? { custody_ack_revision: custodyAcknowledgement } : {}),
      ...(managedPickup ? { pickup_relation_id: Number(pickupId) } : {
        recipient_name: recipientName.trim(),
        recipient_relationship: recipientRelationship.trim(),
        recipient_id_last4: recipientIdLast4.trim(),
      }),
    }),
    onSuccess: onCreated,
    onError: (value) => {
      setError(value instanceof ApiError ? value.message : "تعذر تسجيل الاستئذان.");
      if (value instanceof ApiError && ["PICKUP_NOT_AUTHORIZED", "CUSTODY_LEAVE_REVIEW_REQUIRED"].includes(value.code)) {
        setPickupId("");
        setCustodyAcknowledgement(undefined);
        if (managedPickup) void pickup.refetch();
        else setCheckPickup(true);
      }
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (create.isPending) return;
    if (!student) { setError(`اختر ${studentLabel(schoolType, true)} أولًا.`); return; }
    if (!leaveDate || !leaveTime) { setError("أكمل تاريخ الاستئذان والوقت المصرّح به."); return; }
    if (reason.trim().length < 3) { setError("اكتب سببًا من ثلاثة أحرف على الأقل."); return; }
    if (leaveDate > today) { setError("اختر تاريخ اليوم أو تاريخًا سابقًا."); return; }
    if (!custodyReady) { setError("أكد مراجعة تعليمات الحضانة والاستلام."); return; }
    if (managedPickup && !pickup.data?.options.some((option) => String(option.id) === pickupId)) {
      setError(`اختر مستلمًا مخوّلًا ${schoolType === "GIRLS" ? "لهذه الطالبة" : "لهذا الطالب"}.`);
      return;
    }
    if (!managedPickup && recipientIdLast4 && !/^\d{4}$/.test(recipientIdLast4)) {
      if (recipientDetails.current) recipientDetails.current.open = true;
      setError("أدخل آخر أربعة أرقام من هوية المستلم.");
      return;
    }
    setError(null);
    create.mutate();
  }

  return (
    <Modal title={`تسجيل استئذان ${studentLabel(schoolType)}`} description={`حدّد ${studentLabel(schoolType, true)} ووقت الخروج المصرّح به قبل الاعتماد.`} onClose={() => { if (!create.isPending) onClose(); }}>
      <form onSubmit={submit} className="space-y-5" noValidate>
        <StudentSearch schoolType={schoolType} selected={student} onSelect={(row) => {
          setStudent(row);
          setPickupId("");
          setCheckPickup(false);
          setCustodyAcknowledgement(undefined);
          dateInput.current?.focus();
        }} onClear={() => { setStudent(null); setPickupId(""); setCheckPickup(false); setCustodyAcknowledgement(undefined); }} />
        {custodyRequired && <Alert tone="warning" title="مراجعة الحضانة قبل الاستئذان">
          راجع تعليمات المدرسة المعتمدة واختر المستلم المخوّل {schoolType === "GIRLS" ? "لهذه الطالبة" : "لهذا الطالب"}.
          <label className="mt-2 flex min-h-10 items-center gap-2">
            <input type="checkbox" disabled={!custodyRevision || !pickupId || pickup.isFetching || pickup.isError}
              checked={custodyRevision > 0 && custodyAcknowledgement === custodyRevision}
              onChange={(event) => setCustodyAcknowledgement(event.target.checked ? custodyRevision : undefined)} />
            راجعت تعليمات الحضانة وتحققت من تخويل المستلم
          </label>
        </Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="min-w-0 text-sm font-bold text-slate-700">تاريخ الاستئذان *
            <input ref={dateInput} aria-label="تاريخ الاستئذان" type="date" required max={today} value={leaveDate} onChange={(event) => setLeaveDate(event.target.value)} className={inputClass} />
            {leaveDate && <span className="mt-1 block text-xs font-medium text-slate-600">{weekdayLabel(leaveDate)}</span>}
          </label>
          <label className="min-w-0 text-sm font-bold text-slate-700">الوقت المصرّح به *
            <input aria-label="الوقت المصرّح به" type="time" required value={leaveTime} onChange={(event) => setLeaveTime(event.target.value)} className={inputClass} />
          </label>
        </div>
        <label className="block text-sm font-bold text-slate-700">سبب الاستئذان *
          <textarea aria-label="سبب الاستئذان" aria-describedby="leave-reason-help" required value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} rows={3} className={`${inputClass} py-2 leading-6`} />
          <span id="leave-reason-help" className="flex justify-between gap-2 text-xs font-normal text-slate-600"><span>يظهر في السجل الإداري فقط.</span><bdi>{reason.length}/500</bdi></span>
        </label>
        {managedPickup ? <div className="space-y-2">
          {pickup.isError ? <><ErrorState error={pickup.error} /><Button variant="secondary" onClick={() => void pickup.refetch()}>تحديث قائمة المستلمين</Button></> : (
            <label className="block text-sm font-bold text-slate-700">المستلم المخوّل
              <select className={inputClass} value={pickupId} onChange={(event) => { setPickupId(event.target.value); setCustodyAcknowledgement(undefined); }} disabled={!pickup.data?.options.length}>
                <option value="">{pickup.isPending ? "جارٍ تحميل المخوّلين..." : "اختر المستلم"}</option>
                {pickup.data?.options.map((option) => <option key={option.id} value={option.id}>{option.name} · {option.relationship}</option>)}
              </select>
            </label>
          )}
          {pickup.isSuccess && !pickup.data.options.length && <Alert tone="warning" title={`لا يوجد مستلم مخوّل ${schoolType === "GIRLS" ? "لهذه الطالبة" : "لهذا الطالب"}`}>تراجع إدارة المدرسة صلاحيات الاستلام.</Alert>}
        </div> : <details ref={recipientDetails} className="group rounded-xl border border-slate-200 bg-slate-50">
          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 rounded-xl px-3 text-sm font-bold text-slate-800 focus-visible:outline-2 focus-visible:outline-teal-700 [&::-webkit-details-marker]:hidden">
            <span className="inline-flex flex-wrap items-center gap-2"><UserRoundCheck aria-hidden size={17} /> بيانات المستلم <span className="font-normal text-slate-600">اختيارية</span></span>
            <ChevronDown aria-hidden size={17} className="shrink-0 group-open:rotate-180" />
          </summary>
          <div className="space-y-3 border-t border-slate-200 p-3">
            <p className="text-xs leading-5 text-slate-600">تساعد هذه البيانات حارس البوابة على التحقق من المستلم.</p>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="min-w-0 text-sm font-bold text-slate-700">اسم المستلم
                <input value={recipientName} onChange={(event) => setRecipientName(event.target.value)} maxLength={150} className={inputClass} />
              </label>
              <label className="min-w-0 text-sm font-bold text-slate-700">صفة المستلم
                <input value={recipientRelationship} onChange={(event) => setRecipientRelationship(event.target.value)} maxLength={60} placeholder="والد، أخ، سائق" className={inputClass} />
              </label>
              <label className="min-w-0 text-sm font-bold text-slate-700">آخر أربعة أرقام من هوية المستلم
                <input dir="ltr" inputMode="numeric" pattern="[0-9]{4}" value={recipientIdLast4} onChange={(event) => setRecipientIdLast4(normalizeLastFourInput(event.target.value))} maxLength={4} className={`${inputClass} text-center font-mono tracking-[0.25em]`} />
              </label>
            </div>
          </div>
        </details>}
        {leaveDate && <p className="rounded-xl bg-teal-50 px-3 py-2 text-sm leading-6 text-teal-950">
          {leaveDate === today ? "بعد الاعتماد، يظهر الاستئذان في قائمة البوابة لتسجيل الخروج الفعلي." : `الاستئذان بتاريخ سابق يُحفظ في السجل الإداري وملف ${studentLabel(schoolType, true)} فقط.`}
        </p>}
        {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-2 border-t border-slate-100 pt-4 sm:flex sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={create.isPending}>رجوع</Button>
          <Button type="submit" disabled={!custodyReady || (managedPickup && (pickup.isFetching || !pickupId || pickup.isError))} loading={create.isPending} loadingLabel="جارٍ التسجيل..."><DoorOpen aria-hidden size={17} /> اعتماد الاستئذان</Button>
        </div>
      </form>
    </Modal>
  );
}
function StudentSearch({ schoolType, selected, onSelect, onClear }: {
  schoolType: "BOYS" | "GIRLS";
  selected: StudentRow | null;
  onSelect: (student: StudentRow) => void;
  onClear: () => void;
}) {
  const schoolId = useActiveSchoolId();
  const [term, setTerm] = useState("");
  const search = useDeferredValue(term.trim());
  const students = useQuery({
    queryKey: schoolScopedKey(schoolId, "leave-student-search", search),
    queryFn: ({ signal }) => getStudents({ search, status: "ACTIVE" }, signal),
    enabled: schoolId > 0 && !selected && search.length >= 2,
  });
  const student = studentLabel(schoolType, true);
  const searchRef = useRef<HTMLInputElement>(null);

  if (selected) return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-200 bg-teal-50 p-3">
      <div className="min-w-0">
        <p className="break-words font-bold text-slate-900">{selected.full_name}</p>
        <p className="mt-1 text-xs text-teal-900">{selected.grade?.name ?? "—"} · {selected.section?.name ?? "—"}{selected.student_number && <> · <bdi>{selected.student_number}</bdi></>}</p>
      </div>
      <Button variant="secondary" size="sm" onClick={() => { onClear(); requestAnimationFrame(() => searchRef.current?.focus()); }}>تغيير {student}</Button>
    </div>
  );

  return (
    <div>
      <label className="text-sm font-bold text-slate-700">{student} *
        <span className="relative block">
          <Search aria-hidden size={17} className="pointer-events-none absolute start-3 top-1/2 mt-0.5 -translate-y-1/2 text-slate-500" />
          <input ref={searchRef} data-dialog-initial-focus aria-label={`بحث عن ${student}`} aria-describedby={term.trim().length < 2 ? "leave-student-search-help" : undefined} value={term} onChange={(event) => setTerm(event.target.value)} type="search" maxLength={100} placeholder="الاسم أو الرقم الطلابي" className={`${inputClass} ps-9`} />
        </span>
      </label>
      {term.trim().length < 2 && <p id="leave-student-search-help" className="mt-1 text-xs text-slate-600">أدخل حرفين أو رقمين على الأقل.</p>}
      {students.isFetching && <p role="status" className="mt-2 text-xs text-slate-600">جارٍ البحث...</p>}
      {students.isError && <div className="mt-2 space-y-2"><ErrorState error={students.error} /><Button variant="secondary" size="sm" onClick={() => void students.refetch()}>إعادة البحث</Button></div>}
      {students.data && !students.isError && search === term.trim() && (students.data.results.length ? (
        <ul className="mt-2 max-h-48 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200">
          {students.data.results.map((row) => (
            <li key={row.id}>
              <button type="button" data-testid={`leave-pick-student-${row.id}`} onClick={() => onSelect(row)} className="flex min-h-11 w-full items-center justify-between gap-3 p-3 text-start hover:bg-teal-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal-700">
                <span className="min-w-0"><strong className="block break-words text-sm text-slate-900">{row.full_name}</strong><span className="mt-1 block text-xs text-slate-600">{row.grade?.name ?? "—"} · {row.section?.name ?? "—"}</span></span>
                <bdi className="break-all text-xs text-slate-600">{row.student_number ?? row.national_id_masked}</bdi>
              </button>
            </li>
          ))}
        </ul>
      ) : <p className="mt-2 rounded-lg bg-slate-50 p-3 text-sm text-slate-600">لا توجد نتائج مطابقة.</p>)}
    </div>
  );
}

function LeaveRow({ leave, today, onCancelled }: { leave: StudentLeaveRow; today: string; onCancelled: (leave: StudentLeaveRow) => Promise<unknown> }) {
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");
  const stage = getLeaveStage(leave, today);
  const canCancel = leave.status === "ACTIVE" && leave.gate_release === null;
  const hasRecipient = leave.recipient_name || leave.recipient_relationship || leave.recipient_id_last4;
  const cancel = useMutation({
    mutationFn: () => cancelStudentLeave(leave.id, reason.trim()),
    onSuccess: async (cancelled) => { setCancelOpen(false); setReason(""); await onCancelled(cancelled); },
  });

  return (
    <li className="p-4 sm:p-5" data-testid={`student-leave-${leave.id}`}>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1.6fr)_auto]">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Link to={`/students/${leave.student.id}/attendance?tab=leaves`} className="break-words font-bold text-slate-950 hover:text-teal-800 hover:underline">{leave.student.full_name}</Link>
            <LeaveStatus stage={stage} />
          </div>
          <p className="break-words text-xs leading-5 text-slate-600">{leave.grade_name || "—"} · {leave.section_name || "—"}{leave.student.student_number && <> · <bdi>{leave.student.student_number}</bdi></>}</p>
          <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1"><CalendarDays aria-hidden size={14} />{leave.weekday_label}، {dateLabel(leave.leave_date)}</span>
            <span className="inline-flex items-center gap-1 font-bold text-slate-800"><Clock3 aria-hidden size={14} />الوقت المصرّح به <time dateTime={leave.leave_time}>{formatLeaveTime(leave.leave_time)}</time></span>
          </p>
        </div>
        <div className="min-w-0 space-y-2">
          <p className="break-words text-sm leading-6 text-slate-800">{leave.reason}</p>
          <p className="break-words text-xs text-slate-600">اعتمده {leave.recorded_by_name ?? "إدارة المدرسة"}</p>
          {hasRecipient && <p className="break-words text-xs leading-5 text-slate-600">المستلم {leave.recipient_name || "غير محدد"}{leave.recipient_relationship ? ` · ${leave.recipient_relationship}` : ""}{leave.recipient_id_last4 && <> · الهوية تنتهي بـ <bdi>{leave.recipient_id_last4}</bdi></>}</p>}
          {leave.gate_release && <LeaveExitReceipt release={leave.gate_release} />}
          {leave.status === "CANCELLED" && <div className="space-y-1 rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-900">
            <p className="break-words font-bold">سبب الإلغاء {leave.cancellation_reason || "—"}</p>
            {leave.cancelled_at && <p>{leave.cancelled_by_name ?? "إدارة المدرسة"} · <time dateTime={leave.cancelled_at}>{formatGateTimestamp(leave.cancelled_at)}</time></p>}
          </div>}
        </div>
        {canCancel && (
          <div className="flex items-start justify-end">
            <Button variant="ghost" className="text-rose-800" onClick={() => { setReason(""); cancel.reset(); setCancelOpen(true); }}>إلغاء الاستئذان</Button>
          </div>
        )}
      </div>
      {cancelOpen && (
        <Modal title={`إلغاء استئذان ${leave.student.full_name}`}
          description={stage === "pending" ? "سيُزال الاستئذان من قائمة البوابة، ويُحفظ سبب الإلغاء في السجل." : "سيبقى الاستئذان محفوظًا في السجل مع سبب الإلغاء."}
          onClose={() => { if (!cancel.isPending) setCancelOpen(false); }}>
          <label className="block text-sm font-bold text-slate-700">سبب الإلغاء *
            <textarea aria-label="سبب إلغاء الاستئذان" data-dialog-initial-focus required value={reason} onChange={(event) => setReason(event.target.value)} rows={3} maxLength={300} className={`${inputClass} py-2`} />
          </label>
          {!canCancel && <Alert tone="warning" title="تغيّرت حالة الاستئذان">راجع سجل الخروج قبل اتخاذ إجراء آخر.</Alert>}
          {cancel.isError && <ErrorState error={cancel.error} />}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button variant="secondary" disabled={cancel.isPending} onClick={() => setCancelOpen(false)}>تراجع</Button>
            <Button variant="danger" disabled={!canCancel || reason.trim().length < 3} loading={cancel.isPending} loadingLabel="جارٍ الإلغاء..." onClick={() => cancel.mutate()}>تأكيد الإلغاء</Button>
          </div>
        </Modal>
      )}
    </li>
  );
}
