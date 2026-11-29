import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CalendarDays, Clock3, DoorOpen, RefreshCw, Search, UserRoundCheck, Wifi, WifiOff } from "lucide-react";
import { useDeferredValue, useEffect, useRef, useState, type Ref } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { ApiError } from "@/api/client";
import { adaptivePollingInterval, POLLING } from "@/app/polling";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { Modal } from "@/components/Modal";
import { PageHeader } from "@/components/PageHeader";
import { Spinner } from "@/components/Spinner";
import { schoolScopedKey, useMe } from "@/features/auth/useMe";
import {
  confirmGateRelease,
  getGateStudentLeaves,
  markGateLeaveNotificationRead,
  type GateStudentLeave,
  type GateStudentLeaveList,
} from "@/features/gate/api";
import { LeaveExitReceipt, LeaveQueueFilter, LeaveStatus } from "@/features/leaves/LeaveStatus";
import { formatGateTimestamp, formatLeaveTime, normalizeLastFourInput } from "@/features/leaves/presentation";
import { useActiveSchoolId, useActiveSchoolType } from "@/features/settings/hooks";
import { schoolLocalDate } from "@/utils/dates";
import { studentLabel, studentPluralLabel } from "@/utils/roles";

type GateTab = "pending" | "released";
type GateReview = { leave: GateStudentLeave; afterUpdate: number };

const gatePollInterval = adaptivePollingInterval(POLLING.gate);
const gateQueueKey = (schoolId: number, search: string) =>
  schoolScopedKey(schoolId, "gate-student-leaves", search);

function dateLabel(value: string) {
  return new Date(`${value}T12:00:00`).toLocaleDateString("ar-SA", {
    weekday: "long", day: "numeric", month: "long",
  });
}

export function GatePage() {
  const schoolId = useActiveSchoolId();
  return <GateWorkspace key={schoolId} schoolId={schoolId} />;
}

function GateWorkspace({ schoolId }: { schoolId: number }) {
  const { data: me } = useMe();
  const canManageLeaves = me?.roles.some((role) => role === "SCHOOL_MANAGER" || role === "VICE_PRINCIPAL");
  const schoolType = useActiveSchoolType();
  const student = studentLabel(schoolType, true);
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const requestedLeave = Number(params.get("leave"));
  const linkedId = Number.isSafeInteger(requestedLeave) && requestedLeave > 0 ? requestedLeave : null;
  const [online, setOnline] = useState(() => navigator.onLine);
  const [tabOverride, setTab] = useState<GateTab | null>(null);
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search.trim());
  const [review, setReview] = useState<GateReview | null>(null);
  const [recipientProof, setRecipientProof] = useState("");
  const [completed, setCompleted] = useState<GateStudentLeave | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const queueHeadingRef = useRef<HTMLHeadingElement>(null);
  const linkedCardRef = useRef<HTMLLIElement>(null);
  const focusedLinkedId = useRef<number | null>(null);

  const queryKey = gateQueueKey(schoolId, deferredSearch);
  const leaves = useQuery({
    queryKey,
    queryFn: ({ signal }) => getGateStudentLeaves(deferredSearch, signal),
    enabled: schoolId > 0,
    refetchInterval: gatePollInterval,
    refetchIntervalInBackground: false,
    refetchOnReconnect: "always",
    refetchOnWindowFocus: "always",
  });

  const notificationRead = useMutation({
    mutationFn: markGateLeaveNotificationRead,
    onSuccess: async () => {
      const gateKey = schoolScopedKey(schoolId, "gate-student-leaves");
      await queryClient.cancelQueries({ queryKey: gateKey });
      await queryClient.invalidateQueries({ queryKey: gateKey });
    },
  });

  useEffect(() => {
    const update = () => {
      setOnline(navigator.onLine);
      const afterUpdate = queryClient.getQueryState(gateQueueKey(schoolId, deferredSearch))?.dataUpdateCount ?? 0;
      setReview((selected) => selected ? { ...selected, afterUpdate } : null);
    };
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, [deferredSearch, queryClient, schoolId]);

  const release = useMutation({
    networkMode: "always",
    mutationFn: ({ leaveId, proof }: { leaveId: number; proof?: string }) => confirmGateRelease(leaveId, proof),
    onSuccess: async (confirmed) => {
      const gateKey = schoolScopedKey(schoolId, "gate-student-leaves");
      // A read started before the confirmation can still contain the old queue.
      await queryClient.cancelQueries({ queryKey: gateKey });
      queryClient.setQueriesData<GateStudentLeaveList>({ queryKey: gateKey }, (queue) => {
        if (!queue?.results.some((row) => row.id === confirmed.id && !row.gate_release)) return queue;
        return {
          ...queue,
          summary: { ...queue.summary, pending: queue.summary.pending - 1, released: queue.summary.released + 1 },
          results: queue.results.map((row) => row.id === confirmed.id ? confirmed : row),
        };
      });
      setReview(null);
      setRecipientProof("");
      setCompleted(confirmed);
      requestAnimationFrame(() => queueHeadingRef.current?.focus());
      void Promise.all(["gate-student-leaves", "student-leaves", "dashboard", "student-profile-summary"].map(
        (key) => queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, key) }),
      ));
    },
    onError: () => {
      const afterUpdate = queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0;
      setReview((selected) => selected ? { ...selected, afterUpdate } : null);
      if (navigator.onLine) void leaves.refetch();
    },
  });

  const queue = leaves.data;
  const notifications = queue?.unread_notifications ?? [];
  const today = queue?.date ?? schoolLocalDate();
  const selectedRow = queue?.results.find((row) => row.id === review?.leave.id);
  const rowToReview = selectedRow ?? review?.leave;
  const verified = review != null
    && (queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0) > review.afterUpdate;
  const canReview = online && Boolean(queue) && !leaves.isError && search.trim() === deferredSearch;
  const canConfirm = canReview && verified && leaves.fetchStatus === "idle" && selectedRow?.gate_release === null;
  const pickupBlocked = selectedRow?.pickup_available === false;
  const needsPickupProof = selectedRow?.pickup_verification_required === true;
  const readyToRelease = canConfirm && !pickupBlocked && (!needsPickupProof || recipientProof.length === 4);
  const pickupMismatch = release.error instanceof ApiError && release.error.code === "PICKUP_ID_MISMATCH";
  const linkedLeave = queue?.results.find((row) => row.id === linkedId);
  const tab = tabOverride ?? (linkedLeave?.gate_release ? "released" : "pending");
  const rows = queue?.results.filter((row) => tab === "pending" ? !row.gate_release : row.gate_release) ?? [];
  if (tab === "released") {
    rows.sort((a, b) => Date.parse(b.gate_release!.released_at) - Date.parse(a.gate_release!.released_at));
  }
  const updatedAt = leaves.dataUpdatedAt ? formatGateTimestamp(leaves.dataUpdatedAt) : null;
  const connectionLabel = !online ? "غير متصل — التأكيد متوقف" : leaves.isError ? "تعذّرت المزامنة" : "متصل";
  const searchActive = deferredSearch !== "";
  const visibleCompletion = completed?.leave_date === today ? completed : null;

  useEffect(() => {
    if (!linkedLeave || !linkedCardRef.current || focusedLinkedId.current === linkedLeave.id) return;
    focusedLinkedId.current = linkedLeave.id;
    linkedCardRef.current.focus({ preventScroll: true });
    linkedCardRef.current.scrollIntoView?.({ block: "nearest" });
  }, [linkedLeave, tab]);

  function openReview(row: GateStudentLeave) {
    release.reset();
    setRecipientProof("");
    setCompleted(null);
    setReview({ leave: row, afterUpdate: queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0 });
    void leaves.refetch({ cancelRefetch: false });
  }

  function showReleaseHistory() {
    setReview(null);
    setRecipientProof("");
    setTab("released");
    setCompleted(null);
    requestAnimationFrame(() => queueHeadingRef.current?.focus());
  }

  function closeReview() {
    if (release.isPending) return;
    setReview(null);
    setRecipientProof("");
    if (!selectedRow || selectedRow.gate_release) requestAnimationFrame(() => queueHeadingRef.current?.focus());
  }

  function clearRequestedLeave() {
    setParams((previous) => {
      previous.delete("leave");
      return previous;
    }, { replace: true });
  }

  function openNotifiedLeave(leaveId: number) {
    setSearch("");
    setTab(null);
    focusedLinkedId.current = null;
    setParams((previous) => {
      previous.set("leave", String(leaveId));
      return previous;
    }, { replace: true });
    notificationRead.mutate(leaveId);
  }

  return (
    <div className="ds-page" data-testid="gate-page">
      <PageHeader
        icon={DoorOpen}
        eyebrow={canManageLeaves ? "الاستئذانات والبوابة" : "قائمة البوابة"}
        title={`خروج ${studentPluralLabel(schoolType)}`}
        description={`اعرض الاستئذانات المعتمدة لليوم وطابق بيانات ${student} والمستلم قبل تسجيل المغادرة.`}
        actions={canManageLeaves ? <Link to="/student-leaves" className="inline-flex min-h-11 items-center rounded-xl bg-white px-4 py-2 text-sm font-bold text-teal-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">سجل الاستئذانات</Link> : undefined}
        meta={<><CalendarDays aria-hidden size={15} /> <time dateTime={today}>{dateLabel(today)}</time></>}
        badge={<span className="inline-flex items-center gap-1.5">{online ? <Wifi aria-hidden size={15} /> : <WifiOff aria-hidden size={15} />}{connectionLabel}</span>}
      />

      {!online && <Alert tone="warning" title="توقف تسجيل الخروج" live>ستتحدّث القائمة فور عودة الاتصال بالخادم.</Alert>}

      {notifications.length > 0 && (
        <Alert title={notifications.length === 1 ? "استئذان جديد معتمد" : "استئذانات جديدة معتمدة"} live>
          <ul className="flex flex-wrap gap-2">
            {notifications.map(({ leave_id, student_name }) => (
              <li key={leave_id}>
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label={`عرض استئذان ${student_name}`}
                  disabled={!online || notificationRead.isPending}
                  onClick={() => openNotifiedLeave(leave_id)}
                >
                  {student_name}<ArrowLeft aria-hidden size={15} />
                </Button>
              </li>
            ))}
          </ul>
          {notificationRead.isError && <p role="alert" className="mt-2">تعذّر تسجيل الاطلاع. افتح الاستئذان مجددًا للمحاولة.</p>}
        </Alert>
      )}

      {visibleCompletion?.gate_release && (
        <Alert tone="success" title={`تم تسجيل خروج ${visibleCompletion.student.full_name}`} live actions={
          <Button variant="secondary" size="sm" onClick={showReleaseHistory}>عرض سجل الخروج</Button>
        }>
          <time dateTime={visibleCompletion.gate_release.released_at}>{formatGateTimestamp(visibleCompletion.gate_release.released_at)}</time> · يظهر التأكيد في سجل الإدارة.
        </Alert>
      )}

      <section className="ds-surface space-y-4 p-4 sm:p-6" aria-labelledby="gate-queue-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="gate-queue-heading" ref={queueHeadingRef} tabIndex={-1} className="text-lg font-bold text-slate-900">{searchActive ? "نتائج البحث" : "قائمة اليوم"}</h2>
          <p className="text-xs font-medium text-slate-600" data-testid="gate-last-updated">
            {updatedAt ? `آخر مزامنة ${updatedAt}` : leaves.isFetching ? "جارٍ مزامنة القائمة..." : "بانتظار أول مزامنة"}
          </p>
        </div>
        <div className="flex items-end gap-2">
          <label className="min-w-0 flex-1 text-sm font-bold text-slate-700">بحث عن {student}
            <span className="relative mt-1 block">
              <Search aria-hidden size={18} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input ref={searchRef} type="search" maxLength={200} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="الاسم أو الرقم الطلابي" className="h-12 w-full min-w-0 rounded-xl border border-slate-300 bg-white ps-10 pe-3 text-base font-normal focus-visible:outline-2 focus-visible:outline-teal-700" />
            </span>
          </label>
          <Button size="icon" variant="secondary" className="size-12" aria-label="تحديث القائمة" title="تحديث القائمة" disabled={leaves.isFetching || !online} onClick={() => void leaves.refetch()}>
            <RefreshCw aria-hidden size={19} className={leaves.isFetching ? "motion-safe:animate-spin" : ""} />
          </Button>
        </div>
        {search && <Button size="sm" variant="ghost" onClick={() => { setSearch(""); searchRef.current?.focus(); }}>مسح البحث</Button>}
        <div className="grid grid-cols-2 gap-3 border-t border-slate-100 pt-4" role="group" aria-label="حالة الخروج">
          <LeaveQueueFilter stage="pending" count={queue?.summary.pending} active={tab === "pending"} onClick={() => setTab("pending")} />
          <LeaveQueueFilter stage="released" label="خرج اليوم" count={queue?.summary.released} active={tab === "released"} onClick={() => setTab("released")} />
        </div>
      </section>

      {linkedId !== null && !searchActive && leaves.isSuccess && !linkedLeave && (
        <Alert tone="info" title="الاستئذان غير موجود في قائمة اليوم"
          actions={<Button variant="secondary" size="sm" onClick={clearRequestedLeave}>عرض قائمة اليوم</Button>}>
          {canManageLeaves ? "تحقّق من التاريخ والحالة في سجل الاستئذانات." : "راجع إدارة المدرسة بشأن الاستئذان المطلوب."}
        </Alert>
      )}

      {leaves.isPending ? (
        online && <div className="grid min-h-36 place-items-center"><Spinner label="جارٍ تحميل استئذانات اليوم..." /></div>
      ) : leaves.isError && online ? (
        <section className="ds-surface space-y-3 p-4">
          <ErrorState error={leaves.error} />
          <Button variant="secondary" disabled={leaves.isFetching} onClick={() => void leaves.refetch()}>إعادة تحميل قائمة البوابة</Button>
        </section>
      ) : !queue ? null : rows.length === 0 ? (
        <EmptyState icon={DoorOpen}
          title={searchActive ? "لا توجد نتائج في هذه القائمة" : tab === "pending" ? "لا توجد استئذانات بانتظار الخروج" : "لا توجد مغادرات مسجلة اليوم"}
          description={searchActive ? "جرّب بحثًا آخر أو اختر حالة خروج مختلفة." : tab === "pending" ? "تظهر الاستئذانات المعتمدة لهذا اليوم تلقائيًا." : "يظهر سجل الخروج هنا بعد تأكيده عند البوابة."}
        />
      ) : (
        <ul className="grid items-start gap-3 xl:grid-cols-2" aria-label={tab === "pending" ? "الاستئذانات بانتظار الخروج" : "المغادرات المسجلة"}>
          {rows.map((row) => <GateLeaveCard key={row.id} leave={row} canReview={canReview} linked={row.id === linkedId} cardRef={row.id === linkedId ? linkedCardRef : undefined} onReview={() => openReview(row)} />)}
        </ul>
      )}

      {rowToReview && (
        <Modal title={`تأكيد خروج ${rowToReview.student.full_name}`} description={`طابق بيانات ${student} والمستلم قبل تسجيل الخروج الفعلي.`} onClose={closeReview}>
          <div className="space-y-3">
            <StudentIdentity leave={rowToReview} />
            <ReleaseFacts leave={rowToReview} />
            {verified && selectedRow?.gate_release === null && !pickupBlocked && <RecipientDetails leave={selectedRow} />}
            {canConfirm && pickupBlocked && <Alert tone="warning" title="تخويل الاستلام غير متاح">راجع الإدارة قبل تسليم الطالب.</Alert>}
            {selectedRow?.gate_release === null && needsPickupProof && !pickupBlocked && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <label htmlFor="gate-recipient-proof" className="block text-sm font-bold text-slate-900">آخر أربعة أرقام من هوية المستلم الحاضر</label>
                <input id="gate-recipient-proof" className="mt-2 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-center font-mono tracking-widest focus-visible:outline-2 focus-visible:outline-teal-700 sm:w-32" type="text" dir="ltr"
                  inputMode="numeric" maxLength={4} autoComplete="off" value={recipientProof}
                  readOnly={!canConfirm || release.isPending}
                  aria-invalid={pickupMismatch || undefined}
                  aria-describedby={pickupMismatch ? "gate-recipient-proof-help gate-recipient-proof-error" : "gate-recipient-proof-help"}
                  onChange={(event) => {
                    setRecipientProof(normalizeLastFourInput(event.target.value));
                    if (pickupMismatch) release.reset();
                  }} />
                <p id="gate-recipient-proof-help" className="mt-2 text-xs text-slate-600">أدخل الأرقام من هوية المستلم ليطابقها النظام.</p>
                {pickupMismatch && <p id="gate-recipient-proof-error" role="alert" className="mt-2 text-sm font-bold text-rose-800">تعذرت مطابقة هوية المستلم المخوّل.</p>}
              </div>
            )}
            {selectedRow?.gate_release ? (
              <LeaveExitReceipt release={selectedRow.gate_release} />
            ) : !online ? (
              <Alert tone="warning" title="توقف تسجيل الخروج">سيصبح التأكيد متاحًا بعد عودة الاتصال ومزامنة القائمة.</Alert>
            ) : leaves.isFetching && !release.isPending ? (
              <p role="status" className="text-sm text-slate-600">جارٍ التحقق من حالة الاستئذان...</p>
            ) : !canConfirm && !release.isPending ? (
              <Alert tone="warning" title={leaves.isError ? "تعذر التحقق من الاستئذان" : "لم يعد الاستئذان متاحًا للتأكيد"}
                actions={leaves.isError ? <Button variant="secondary" size="sm" onClick={() => void leaves.refetch()}>إعادة التحقق</Button> : undefined} />
            ) : null}
            {release.isError && !pickupMismatch && !selectedRow?.gate_release && <ErrorState error={release.error} />}
            {readyToRelease && <p className="text-sm leading-6 text-slate-600">يُحفظ التأكيد باسمك وبتوقيت الخادم.</p>}
          </div>
          <div className="mt-5 grid gap-2 border-t border-slate-100 pt-4 sm:flex sm:justify-end">
            <Button data-dialog-initial-focus variant="secondary" disabled={release.isPending} onClick={closeReview}>العودة للقائمة</Button>
            {selectedRow?.gate_release ? (
              <Button onClick={showReleaseHistory}>عرض سجل الخروج</Button>
            ) : (
              <Button size="lg" disabled={!readyToRelease} loading={release.isPending} loadingLabel="جارٍ تسجيل الخروج..." onClick={() => {
                if (navigator.onLine && readyToRelease && selectedRow) release.mutate({ leaveId: selectedRow.id, proof: needsPickupProof ? recipientProof : undefined });
              }}><UserRoundCheck aria-hidden size={20} />تم التحقق والسماح بالخروج</Button>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}

function GateLeaveCard({ leave, canReview, linked, cardRef, onReview }: {
  leave: GateStudentLeave;
  canReview: boolean;
  linked: boolean;
  cardRef?: Ref<HTMLLIElement>;
  onReview: () => void;
}) {
  return (
    <li ref={cardRef} tabIndex={linked ? -1 : undefined} className={`ds-surface scroll-mt-28 space-y-3 border-s-4 p-4 sm:p-5 ${leave.gate_release ? "border-s-teal-500" : "border-s-amber-400"} ${linked ? "ring-2 ring-teal-600" : ""}`} data-testid={`gate-leave-${leave.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <StudentIdentity leave={leave} />
        <LeaveStatus stage={leave.gate_release ? "released" : "pending"} />
      </div>
      <ReleaseFacts leave={leave} />
      {leave.gate_release ? <LeaveExitReceipt release={leave.gate_release} /> : (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="min-w-0 break-words text-sm text-slate-700">{leave.recipient_name ? <><span className="text-slate-600">المستلم </span><bdi className="font-bold">{leave.recipient_name}</bdi></> : "اسم المستلم غير مسجل"}</p>
          <Button size="lg" className="shrink-0" disabled={!canReview} onClick={onReview}>مراجعة بيانات الخروج <ArrowLeft aria-hidden size={18} /></Button>
        </div>
      )}
    </li>
  );
}

function StudentIdentity({ leave }: { leave: GateStudentLeave }) {
  return (
    <div className="min-w-0 max-w-full">
      <p className="break-words text-lg font-bold text-slate-950">{leave.student.full_name}</p>
      <p className="mt-0.5 break-words text-sm text-slate-600">{leave.grade_name || "الصف غير محدد"} · فصل {leave.section_name || "—"}</p>
      <p className="mt-1 break-words text-xs text-slate-600">الرقم الطلابي <bdi className="font-mono font-bold text-teal-900">{leave.student.student_number || "—"}</bdi></p>
    </div>
  );
}

function ReleaseFacts({ leave }: { leave: GateStudentLeave }) {
  return (
    <dl className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 px-3 py-2.5" data-testid="gate-release-facts">
      <div className="min-w-0">
        <dt className="flex items-center gap-1 text-xs font-bold text-slate-600"><Clock3 aria-hidden size={15} className="shrink-0" />الوقت المصرّح به</dt>
        <dd className="mt-1 text-base font-bold text-slate-950"><time dateTime={leave.leave_time}>{formatLeaveTime(leave.leave_time)}</time></dd>
      </div>
      <div className="min-w-0 border-s border-slate-200 ps-3">
        <dt className="text-xs font-bold text-slate-600">اعتمده</dt>
        <dd className="mt-1 break-words text-sm text-slate-800">{leave.recorded_by_name ?? "إدارة المدرسة"}</dd>
      </div>
    </dl>
  );
}

function RecipientDetails({ leave }: { leave: GateStudentLeave }) {
  const hasDetails = leave.recipient_name || leave.recipient_relationship || leave.recipient_id_last4;
  return (
    <section className="rounded-xl border border-teal-200 bg-teal-50 p-3" aria-labelledby="gate-recipient-heading">
      <h3 id="gate-recipient-heading" className="flex items-center gap-2 text-sm font-bold text-teal-950"><UserRoundCheck aria-hidden size={17} />بيانات المستلم</h3>
      {hasDetails ? (
        <dl className={`mt-2 grid gap-2 text-sm text-teal-950 ${leave.pickup_verification_required ? "sm:grid-cols-2" : "sm:grid-cols-3"}`}>
          <div className="min-w-0"><dt className="text-xs text-teal-900">الاسم</dt><dd className="break-words font-bold">{leave.recipient_name || "غير محدد"}</dd></div>
          <div className="min-w-0"><dt className="text-xs text-teal-900">الصفة</dt><dd className="break-words font-bold">{leave.recipient_relationship || "غير محددة"}</dd></div>
          {!leave.pickup_verification_required && <div><dt className="text-xs text-teal-900">آخر 4 أرقام من الهوية</dt><dd>{leave.recipient_id_last4 ? <bdi className="font-mono font-bold tracking-widest">{leave.recipient_id_last4}</bdi> : "غير مسجلة"}</dd></div>}
        </dl>
      ) : <p className="mt-2 text-sm text-teal-950">لا توجد بيانات مستلم مسجلة لهذا الاستئذان.</p>}
    </section>
  );
}
