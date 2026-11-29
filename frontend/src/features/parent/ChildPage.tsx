import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, BellRing, BookOpenCheck, CalendarDays, ClipboardList, FileText, GraduationCap, Sunrise } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ApiError } from "@/api/client";
import { purgeSensitiveBrowserCaches } from "@/app/cacheSafety";
import { adaptivePollingInterval } from "@/app/polling";
import { Alert } from "@/components/Alert";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { SelectField, TextareaField } from "@/components/FormField";
import { Pagination } from "@/components/Pagination";
import { PageSkeleton } from "@/components/Skeleton";
import { TextField } from "@/components/TextField";
import { Tabs } from "@/components/Tabs";
import { useMe } from "@/features/auth/useMe";
import { REASON_LABELS, type ReasonType } from "@/features/excuses/api";
import {
  acknowledgePublication,
  acknowledgeWarning,
  correctionRequestLink,
  createCorrectionRequest,
  createExcuseRequest,
  excuseRequestLink,
  getChild,
  getHistory,
  getPublications,
  getWarnings,
  parentKey,
  publicationDownloadUrl,
  uploadRequestAttachment,
  type ChildDetail,
  type ParentPeriod,
} from "@/features/parent/api";
import {
  AttendanceCounts,
  dateTime,
  DayBadge,
  displayDate,
  fieldGrid,
  hasNoApprovedAttendance,
  surface,
  studentClass,
  timeOnly,
  todayDate,
} from "@/features/parent/shared";
import { PARENT_IDLE_LOGIN_PATH } from "@/features/parent/useParentIdleSession";

const tabs = [
  { id: "today", label: "اليوم", Icon: Sunrise },
  { id: "history", label: "سجل المواظبة", Icon: BookOpenCheck },
  { id: "requests", label: "تقديم طلب", Icon: FileText },
  { id: "warnings", label: "الإنذارات", Icon: BellRing },
  { id: "family", label: "رسائل المدرسة", Icon: FileText },
] as const;
type Tab = (typeof tabs)[number]["id"];
const accessDenied = (error: unknown): error is ApiError =>
  error instanceof ApiError && [401, 403, 404].includes(error.status);
const interval = adaptivePollingInterval(30_000);
type AccessErrorHandler = (error: unknown, part?: string) => void;
function canExcusePeriod(period: ParentPeriod) {
  return period.status === "ABSENT" && period.session_id !== null && !period.excused;
}

export function ChildPage() {
  const { relationId } = useParams();
  const me = useMe();
  const userId = me.isSuccess ? me.data.id : undefined;
  return <ChildProfile key={`${userId}:${relationId}`} relation={Number(relationId)} userId={userId} />;
}

function ChildProfile({ relation, userId }: { relation: number; userId: number | undefined }) {
  const [params, setParams] = useSearchParams();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const requestedTab = tabs.find((item) => item.id === params.get("tab"))?.id ?? "today";
  const [revoked, setRevoked] = useState(false);
  const currentDate = todayDate();
  const [date, setDate] = useState(currentDate);
  const [historyRange, setHistoryRange] = useState({ from: `${currentDate.slice(0, 7)}-01`, to: currentDate });
  const validRelation = Number.isSafeInteger(relation) && relation > 0;
  const detail = useQuery({
    queryKey: parentKey(userId, "child", relation, "detail", date),
    queryFn: ({ signal }) => getChild(relation, signal, date),
    enabled: userId !== undefined && validRelation && !revoked,
    placeholderData: keepPreviousData,
    refetchInterval: (query) =>
      accessDenied(query.state.error) ? false : interval(query),
    refetchIntervalInBackground: false,
    refetchOnMount: "always",
    retry: false,
  });
  const refetchDetail = detail.refetch;
  const handleAccessError = useCallback<AccessErrorHandler>(
    (error, part) => {
      if (!accessDenied(error)) return;
      void (async () => {
        await purgeSensitiveBrowserCaches({ preserveAttendanceDrafts: error.code === "PARENT_SESSION_IDLE" });
        if (error.status === 401 || error.code === "AUTHENTICATION_REQUIRED") {
          await queryClient.cancelQueries();
          queryClient.clear();
          navigate(error.code === "PARENT_SESSION_IDLE" ? PARENT_IDLE_LOGIN_PATH : "/login", {
            replace: true,
          });
          return;
        }
        // A rejected write or revoked publication need not revoke the child grant.
        const verified = await refetchDetail();
        if (!verified.isError && part) {
          await queryClient.invalidateQueries({
            queryKey: parentKey(userId, "child", relation, part),
          });
        }
      })();
    },
    [refetchDetail, userId, navigate, queryClient, relation],
  );
  useEffect(() => {
    if (detail.isError && accessDenied(detail.error)) {
      if (detail.error.status === 401 || detail.error.code === "AUTHENTICATION_REQUIRED") {
        handleAccessError(detail.error);
        return;
      }
      void Promise.all([
        queryClient.cancelQueries({
          queryKey: parentKey(userId, "child", relation),
        }),
        purgeSensitiveBrowserCaches(),
      ]).then(() => {
        setRevoked(true);
        queryClient.removeQueries({
          queryKey: parentKey(userId, "child", relation),
        });
        // Aggregate pages can contain the same child's names, requests or documents.
        for (const part of ["children", "requests", "notifications"]) {
          queryClient.removeQueries({
            queryKey: parentKey(userId, part),
          });
        }
      });
    }
  }, [detail.isError, detail.error, handleAccessError, userId, queryClient, relation]);
  function selectTab(next: Tab) {
    const nextParams = new URLSearchParams(params);
    if (next === "today") nextParams.delete("tab");
    else nextParams.set("tab", next);
    setParams(nextParams);
  }
  function chooseDay(day: string) {
    setDate(day);
    selectTab("today");
  }
  if (!validRelation || revoked || (detail.isError && accessDenied(detail.error)))
    return (
      <div className="ds-page">
        <Link
          to="/parent"
          className="inline-flex min-h-11 items-center font-bold text-teal-800"
        >
          العودة إلى أبنائي
        </Link>
        <Alert tone="warning" title="تعذر عرض بيانات الابن">
          قد تحتاج العلاقة إلى مراجعة المدرسة. تواصل مع الإدارة لاستكمال التحقق.
        </Alert>
      </div>
    );
  const data = detail.data;
  if (!data) {
    if (detail.isPending) return <PageSkeleton label="جارٍ تحميل مواظبة الابن" />;
    return (
      <div className="parent-page">
        <ErrorState error={detail.error} />
        <Button className="w-fit" variant="secondary" onClick={() => void detail.refetch()}>
          إعادة المحاولة
        </Button>
        <Link to="/parent" className="parent-link w-fit">العودة إلى أبنائي</Link>
      </div>
    );
  }
  const fetchingDay = detail.isPlaceholderData;
  const canSubmit = data.child.can_submit !== false;
  const tab = !canSubmit && requestedTab === "requests" ? "today" : requestedTab;
  return (
    <div className="parent-page" data-testid="parent-child-detail">
      <Link to="/parent" className="parent-back-link">
        <ArrowRight aria-hidden size={17} /> العودة إلى أبنائي
      </Link>
      <header className="parent-profile">
        <span className="parent-student-icon"><GraduationCap aria-hidden size={25} /></span>
        <div className="min-w-0 flex-1">
          <p className="parent-profile-school">{data.child.school.name}</p>
          <h1>{data.child.student?.full_name ?? "مواظبة الابن"}</h1>
          <p className="parent-profile-class">{studentClass(data.child.student)}</p>
        </div>
        {tab === "today" && !fetchingDay && (
          <div className="parent-profile-badge"><DayBadge day={data.today} /></div>
        )}
      </header>
      <Tabs
        idPrefix="child"
        value={tab}
        onChange={selectTab}
        label="متابعة الابن"
        className="parent-child-tabs"
        items={tabs.filter(({ id }) => canSubmit || id !== "requests").map(({ id, label, Icon }) => ({
          value: id,
          label: (
            <span className="inline-flex items-center gap-2">
              <Icon aria-hidden size={16} />
              {id === "today" && date !== currentDate ? "يوم محدد" : label}
            </span>
          ),
        }))}
      />
      <section
        role="tabpanel"
        id={`child-panel-${tab}`}
        aria-labelledby={`child-tab-${tab}`}
        className="space-y-4"
      >
        {tab === "today" && (
          <>
            <div className="parent-card parent-day-toolbar">
              <div className="flex min-w-0 items-center gap-3">
                <CalendarDays aria-hidden size={22} className="shrink-0 text-teal-800" />
                <div>
                  <h2 className="font-bold">{date === currentDate ? "حضور اليوم" : "تفاصيل الحضور"}</h2>
                  <time dateTime={date} className="parent-meta">{displayDate(date)}</time>
                </div>
              </div>
              <TextField label="يوم المتابعة" type="date" value={date} max={currentDate}
                onChange={(event) => { if (event.target.value && event.target.validity.valid) setDate(event.target.value); }}
              />
              {date !== currentDate && (
                <Button variant="secondary" onClick={() => setDate(currentDate)}>العودة إلى اليوم</Button>
              )}
            </div>
            {fetchingDay ? <PageSkeleton label="جارٍ تحميل اليوم المحدد" /> : (
              <Today detail={data} onSubmitExcuse={canSubmit ? () => {
                selectTab("requests");
                document.getElementById("child-tab-requests")?.focus();
              } : undefined} />
            )}
          </>
        )}
        {tab === "history" && (
          <History
            relation={relation}
            range={historyRange}
            onRangeChange={setHistoryRange}
            onAccessError={handleAccessError}
            onSelectDay={chooseDay}
          />
        )}
        {tab === "requests" && (
          <RequestForms relation={relation} detail={data} date={date} onDateChange={setDate} fetchingDay={fetchingDay} onAccessError={handleAccessError} />
        )}
        {tab === "warnings" && <Warnings relation={relation} canSubmit={canSubmit} onAccessError={handleAccessError} />}
        {tab === "family" && <FamilyContent relation={relation} canSubmit={canSubmit} onAccessError={handleAccessError} />}
      </section>
    </div>
  );
}

const periodLabels: Record<string, string> = {
  NOT_STARTED: "لم تبدأ الحصة",
  NOT_RECORDED: "لم يُسجّل حضور وغياب الحصة بعد",
  IN_PROGRESS: "بانتظار اعتماد الحضور",
};

function Today({ detail, onSubmitExcuse }: { detail: ChildDetail; onSubmitExcuse?: () => void }) {
  const morning = detail.morning;
  const waitingForAttendance = hasNoApprovedAttendance(detail.today);
  const hasSchedule = detail.today.expected_periods > 0;
  const canSubmitExcuse = onSubmitExcuse && detail.today.absence_status !== "PARTIAL"
    && detail.periods.some(canExcusePeriod);
  return (
    <>
      {waitingForAttendance && hasSchedule && (
        <Alert tone="warning" title="بانتظار أول حصة معتمدة">
          ستظهر الأعداد بعد أن تعتمد المدرسة سجل الحضور والغياب لأول حصة.
        </Alert>
      )}
      <div className="parent-day-grid">
        <section className="parent-card">
          <h2 className="parent-card-heading"><Sunrise aria-hidden size={20} /> الوصول إلى المدرسة</h2>
          <p className="parent-metric-value">
            {morning.arrival_time
              ? `وقت الوصول: ${timeOnly(morning.arrival_time)}`
              : "لم تسجل بصمة وصول"}
          </p>
          {morning.arrival_time && (
            <p className="mt-2 text-sm">
              {morning.counted_late_minutes > 0
                ? `تأخر صباحي محتسب: ${morning.counted_late_minutes} دقيقة`
                : "لا يوجد تأخر صباحي محتسب"}
            </p>
          )}
          <p className="parent-meta mt-3">
            {!morning.arrival_time
              ? "غياب بصمة الوصول لا يثبت الغياب عن المدرسة."
              : `آخر تحديث: ${dateTime(morning.updated_at)}`}
          </p>
        </section>
        <section className="parent-card">
          <h2 className="parent-card-heading"><BookOpenCheck aria-hidden size={20} /> حضور الحصص</h2>
          {(hasSchedule || !waitingForAttendance) ? (
            <>
              <p className="parent-metric-value">
                {detail.today.submitted_periods}{" "}
                {hasSchedule && (
                  <span className="text-base font-medium text-slate-500">
                    من {detail.today.expected_periods}
                  </span>
                )}
              </p>
              <p className="parent-meta mt-1">حصص اعتمدت المدرسة سجل حضورها</p>
              {!waitingForAttendance && (
                <div className="mt-3"><AttendanceCounts day={detail.today} /></div>
              )}
            </>
          ) : (
            <p className="parent-meta mt-3">لا توجد حصص معتمدة لهذا التاريخ.</p>
          )}
          {detail.today.updated_at && <p className="parent-meta mt-3">آخر تحديث {dateTime(detail.today.updated_at)}</p>}
        </section>
      </div>
      <section className="parent-card">
        <div className="parent-section-heading">
          <h2 className="parent-card-heading">تفاصيل الحصص</h2>
          {canSubmitExcuse && (
            <Button variant="secondary" onClick={onSubmitExcuse}>
              <FileText aria-hidden size={17} /> تقديم عذر لهذا اليوم
            </Button>
          )}
        </div>
        {detail.periods.some((period) => period.status in periodLabels) && (
          <p className="parent-meta mt-2">تُحسب الحصص التي اعتمدتها المدرسة فقط ضمن أعداد الحضور والغياب.</p>
        )}
        {detail.periods.length === 0 ? (
          <EmptyState
            compact
            title="لا توجد حصص لهذا التاريخ"
            description="يمكنك اختيار يوم دراسي آخر من حقل يوم المتابعة."
          />
        ) : (
          <ul className="parent-period-list">
            {detail.periods.map((period) => (
              <li
                key={period.sequence}
                className="parent-period-row"
              >
                <div>
                  <h3 className="font-bold">
                    {period.name || `الحصة ${period.sequence}`}
                  </h3>
                  {period.start_time && period.end_time && (
                    <p className="parent-meta mt-1"><bdi>{period.start_time} – {period.end_time}</bdi></p>
                  )}
                </div>
                <Badge tone={period.status === "ABSENT" ? period.excused ? "warning" : "danger" : period.status === "PRESENT" ? "success" : "neutral"}>
                  {period.excused && period.status === "ABSENT"
                    ? "غائب بعذر"
                    : periodLabels[period.status] ?? period.status_label}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
type HistoryRange = { from: string; to: string };

function History({ relation, range, onRangeChange, onAccessError, onSelectDay }: {
  relation: number;
  range: HistoryRange;
  onRangeChange: (range: HistoryRange) => void;
  onAccessError: AccessErrorHandler;
  onSelectDay: (day: string) => void;
}) {
  const me = useMe();
  const current = todayDate();
  const { from, to } = range;
  const validRange = !!from && !!to && from <= to && to <= current;
  const history = useQuery({
    queryKey: parentKey(me.data?.id, "child", relation, "history", from, to),
    queryFn: ({ signal }) => getHistory(relation, from, to, signal),
    enabled: validRange,
    retry: false,
  });
  useEffect(() => {
    if (history.isError) onAccessError(history.error);
  }, [history.isError, history.error, onAccessError]);
  return (
    <div className="space-y-4">
      <div className={`parent-card parent-history-filter ${fieldGrid}`}>
        <TextField
          label="من تاريخ"
          type="date"
          value={from}
          max={to}
          onChange={(event) => onRangeChange({ ...range, from: event.target.value })}
        />
        <TextField
          label="إلى تاريخ"
          type="date"
          value={to}
          min={from}
          max={current}
          onChange={(event) => onRangeChange({ ...range, to: event.target.value })}
        />
      </div>
      {!validRange && <Alert tone="warning" title="اختر تاريخ بداية ونهاية صالحين لعرض السجل" />}
      {validRange && history.isPending && <PageSkeleton />}
      {history.isError && <ErrorState error={history.error} />}
      {history.isSuccess && (
        <>
          <section className="parent-card">
            <h2 className="parent-card-heading">ملخص الفترة</h2>
            <dl className="parent-history-metrics">
              {[
                ["أيام الحضور", history.data.summary.present_days],
                ["أيام الغياب الكامل", history.data.summary.full_absence_days],
                [
                  "أيام غاب فيها عن بعض الحصص",
                  history.data.summary.partial_absence_days,
                ],
                ["أيام التأخر الصباحي", history.data.summary.morning_late_days],
                [
                  "دقائق التأخر المحتسبة",
                  history.data.summary.counted_late_minutes,
                ],
                ["أيام بلا حصص معتمدة", history.data.summary.undetermined_days],
              ].map(([label, value]) => (
                <div key={String(label)}>
                  <dt className="text-xs text-slate-500">{label}</dt>
                  <dd className="mt-1 text-xl font-black">{value}</dd>
                </div>
              ))}
            </dl>
            <p className="parent-meta mt-3">
              تشمل أيام الحضور كل يوم سجّلت فيه المدرسة حضور حصة واحدة على الأقل.
            </p>
            <details className="parent-disclosure mt-3">
              <summary>إحصاءات الحصص</summary>
              <dl className="parent-history-metrics mb-3">
                {[
                  ["الحصص الحاضرة", history.data.summary.present_periods],
                  ["الحصص الغائبة", history.data.summary.absent_periods],
                  ["حصص بعذر", history.data.summary.excused_absent_periods],
                  ["حصص دون عذر", history.data.summary.unexcused_absent_periods],
                ].map(([label, value]) => (
                  <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
                ))}
              </dl>
            </details>
          </section>
          {history.data.results.length ? (
            <section className="parent-card">
              <h2 className="parent-card-heading">الأيام المسجلة</h2>
              {history.data.results.map((day) => (
                <article key={day.date} className="parent-history-row">
                  <div className="min-w-0">
                    <h3 className="mb-1 font-bold"><time dateTime={day.date}>{displayDate(day.date)}</time></h3>
                    {!hasNoApprovedAttendance(day) && (
                      <p className="parent-meta">
                        حصص الغياب {day.absent_periods}
                        {day.absent_periods > 0 && ` (بعذر ${day.excused_absent_periods})`}
                      </p>
                    )}
                    {!!day.morning?.counted_late_minutes && (
                      <p className="parent-meta">تأخر {day.morning.counted_late_minutes} دقيقة</p>
                    )}
                  </div>
                  <DayBadge day={day} />
                  <Button variant="ghost" onClick={() => onSelectDay(day.date)}
                    aria-label={`عرض يوم ${displayDate(day.date)}`}>
                    عرض اليوم
                  </Button>
                </article>
              ))}
            </section>
          ) : (
            <EmptyState
              title="لا توجد أيام مسجلة في الفترة"
              description="يمكنك اختيار فترة أخرى لعرض سجلات الحضور."
            />
          )}
        </>
      )}
    </div>
  );
}
function RequestForms({
  relation,
  detail,
  date,
  onDateChange,
  fetchingDay,
  onAccessError,
}: {
  relation: number;
  detail: ChildDetail;
  date: string;
  onDateChange: (date: string) => void;
  fetchingDay: boolean;
  onAccessError: AccessErrorHandler;
}) {
  const me = useMe();
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<"excuse" | "correction">("excuse");
  const [reason, setReason] = useState<ReasonType>("MEDICAL_REPORT");
  const [notes, setNotes] = useState("");
  const [scope, setScope] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [created, setCreated] = useState<number | null>(null);
  const [session, setSession] = useState("");
  const [objection, setObjection] = useState("");
  const excusablePeriods = detail.periods.filter(canExcusePeriod);
  const partialAbsence = detail.today.absence_status === "PARTIAL";
  const selectedScope = excusablePeriods.some((period) => String(period.period_sequence) === scope)
    ? scope : "";
  const upload = useMutation({
    mutationFn: ({
      request,
      attachment,
      token,
    }: {
      request: number;
      attachment: File;
      token: string;
    }) => uploadRequestAttachment(relation, request, attachment, token),
    onError: (error) => onAccessError(error),
    onSuccess: () =>
      void queryClient.invalidateQueries({
        queryKey: parentKey(me.data?.id, "requests"),
      }),
  });
  const excuse = useMutation({
    mutationFn: ({ periodSequence, attachment }: {
      periodSequence: number | null;
      attachment: { file: File; token: string } | null;
    }) =>
      createExcuseRequest(relation, {
        reason_type: reason,
        notes: notes.trim(),
        targets: [{ attendance_date: date, period_sequence: periodSequence }],
        ...(attachment ? { attachment_token: attachment.token } : {}),
      }),
    onError: (error) => onAccessError(error),
    onSuccess: (request, { attachment }) => {
      setCreated(request.id);
      if (attachment) upload.mutate({ request: request.id, attachment: attachment.file, token: attachment.token });
      void queryClient.invalidateQueries({
        queryKey: parentKey(me.data?.id, "requests"),
      });
    },
  });
  const correction = useMutation({
    mutationFn: () =>
      createCorrectionRequest(relation, Number(session), objection.trim()),
    onError: (error) => onAccessError(error),
    onSuccess: () =>
      void queryClient.invalidateQueries({
        queryKey: parentKey(me.data?.id, "requests"),
      }),
  });
  function submitExcuse(event: FormEvent) {
    event.preventDefault();
    if (fetchingDay || excuse.isPending || partialAbsence || !excusablePeriods.length) return;
    setError("");
    if (!date || !notes.trim()) {
      setError("اختر يوم الغياب واكتب سبب العذر.");
      return;
    }
    if (scope && !selectedScope) {
      setScope("");
      setError("اختر حصة غياب لتقديم العذر.");
      return;
    }
    if (
      file &&
      (file.size > 5 * 1024 * 1024 ||
        !["application/pdf", "image/jpeg", "image/png"].includes(file.type))
    ) {
      setError(
        "المرفق يجب أن يكون PDF أو صورة JPG/PNG وألا يتجاوز 5 ميجابايت.",
      );
      return;
    }
    excuse.mutate({
      periodSequence: selectedScope ? Number(selectedScope) : null,
      attachment: file ? { file, token: crypto.randomUUID() } : null,
    });
  }
  const absent = detail.periods.filter(
    (period) => period.status === "ABSENT" && period.session_id,
  );
  const selectedSession = absent.some((period) => String(period.session_id) === session) ? session : "";
  const busy = excuse.isPending || upload.isPending || correction.isPending;
  return (
    <div className="parent-card parent-request">
      <h2 className="parent-card-heading">ما نوع الطلب؟</h2>
      <div className="parent-request-options" role="group" aria-label="نوع الطلب">
        <button type="button" aria-pressed={kind === "excuse"} disabled={busy} onClick={() => setKind("excuse")}>
          <FileText aria-hidden size={20} /> تقديم عذر
        </button>
        <button type="button" aria-pressed={kind === "correction"} disabled={busy} onClick={() => setKind("correction")}>
          <ClipboardList aria-hidden size={20} /> مراجعة تسجيل الحضور
        </button>
      </div>
      {!(kind === "excuse" ? created : correction.isSuccess) && (
        <TextField
          label="تاريخ الغياب"
          type="date"
          required
          value={date}
          max={todayDate()}
          disabled={busy}
          onChange={(event) => {
            const input = event.target;
            if (!input.value || !input.validity.valid) return;
            onDateChange(input.value);
            setScope("");
            setSession("");
          }}
        />
      )}
      <section aria-label="تقديم عذر" hidden={kind !== "excuse"}>
        {created ? (
          <div className="parent-request-receipt">
            <Alert
              tone={excuse.variables?.attachment && !upload.isSuccess ? "info" : "success"}
              title={excuse.variables?.attachment && !upload.isSuccess
                ? `سُجّل طلب العذر #${created} وبانتظار المرفق`
                : `تم إرسال طلب العذر #${created}`}
              live
            >
              {(!excuse.variables?.attachment || upload.isSuccess) && "تراجع المدرسة العذر، ويمكنك متابعة النتيجة من تفاصيل الطلب."}
            </Alert>
            {!upload.isPending && (
              <Link to={excuseRequestLink(relation, created)} className="parent-link parent-link-primary">
                متابعة حالة الطلب <ArrowLeft aria-hidden size={17} />
              </Link>
            )}
            {upload.isPending && <p role="status">جارٍ رفع المرفق...</p>}
            {upload.isError && (
              <>
                <ErrorState error={upload.error} />
                <Button
                  variant="secondary"
                  onClick={() => {
                    if (upload.variables) upload.mutate(upload.variables);
                  }}
                >
                  إعادة رفع المرفق
                </Button>
              </>
            )}
            {upload.isSuccess && (
              <p className="text-sm text-emerald-800">تم رفع المرفق.</p>
            )}
          </div>
        ) : !fetchingDay && partialAbsence ? (
          <Alert tone="info" title="أعذار ولي الأمر متاحة للغياب الكامل">
            يمكنك اختيار تاريخ غياب كامل. إذا كان تسجيل إحدى الحصص غير صحيح، يمكنك طلب مراجعته.
          </Alert>
        ) : !fetchingDay && !excusablePeriods.length ? (
          <EmptyState compact title="لا توجد حصص غياب تحتاج إلى عذر" description="يمكنك اختيار تاريخ آخر للتحقق من حصص الغياب المعتمدة فيه." />
        ) : (
          <form className="space-y-4" onSubmit={submitExcuse} noValidate aria-busy={fetchingDay}>
            <SelectField
              label="نطاق العذر"
              value={fetchingDay ? "" : selectedScope}
              disabled={fetchingDay}
              onChange={(event) => setScope(event.target.value)}
            >
              <option value="">{fetchingDay ? "جارٍ تحميل الحصص…" : "اليوم كاملاً"}</option>
              {!fetchingDay && excusablePeriods.map((period) => (
                <option key={period.sequence} value={period.period_sequence}>
                  {period.name || `الحصة ${period.sequence}`}
                </option>
              ))}
            </SelectField>
            <SelectField
              label="نوع العذر"
              value={reason}
              onChange={(event) => setReason(event.target.value as ReasonType)}
            >
              {Object.entries(REASON_LABELS).map(([key, label]) => (
                <option value={key} key={key}>
                  {label}
                </option>
              ))}
            </SelectField>
            <TextareaField
              label="سبب العذر"
              required
              maxLength={500}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
            />
            <label className="block text-sm font-bold">
              مرفق العذر (اختياري)
              <input
                className="mt-2 block w-full min-w-0 text-sm"
                type="file"
                accept=".pdf,.jpg,.jpeg,.png"
                disabled={excuse.isPending}
                onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              />
            </label>
            <p className="text-xs text-slate-500">
              PDF أو JPG أو PNG، حتى 5 ميجابايت.
            </p>
            {error && <Alert tone="danger" title={error} />}
            {excuse.isError && <ErrorState error={excuse.error} />}
            <Button type="submit" fullWidth disabled={fetchingDay} loading={excuse.isPending}>
              إرسال طلب العذر
            </Button>
          </form>
        )}
      </section>
      <section aria-label="مراجعة تسجيل الحضور" hidden={kind !== "correction"}>
        {correction.isSuccess ? (
          <div className="parent-request-receipt">
            <Alert tone="success" title={`تم إرسال طلب المراجعة #${correction.data.id}`} live />
            <Link to={correctionRequestLink(relation, correction.data.id)} className="parent-link parent-link-primary">
              متابعة حالة الطلب <ArrowLeft aria-hidden size={17} />
            </Link>
          </div>
        ) : fetchingDay ? (
          <PageSkeleton label="جارٍ تحميل حصص اليوم المحدد" />
        ) : absent.length ? (
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!correction.isPending && selectedSession && objection.trim()) correction.mutate();
            }}
          >
            <SelectField
              label="حصة الغياب المطلوب مراجعتها"
              required
              value={selectedSession}
              onChange={(event) => setSession(event.target.value)}
            >
              <option value="">اختر الحصة</option>
              {absent.map((period) => (
                <option key={period.sequence} value={period.session_id ?? ""}>
                  {period.name || `الحصة ${period.sequence}`}
                </option>
              ))}
            </SelectField>
            <TextareaField
              label="سبب الاعتراض"
              required
              maxLength={500}
              value={objection}
              onChange={(event) => setObjection(event.target.value)}
            />
            {correction.isError && <ErrorState error={correction.error} />}
            <Button type="submit" fullWidth loading={correction.isPending}>
              طلب مراجعة الحضور
            </Button>
          </form>
        ) : (
          <EmptyState
            compact
            title="لا يوجد غياب معتمد في هذا التاريخ"
            description="اختر تاريخ الحصة التي تريد من المدرسة مراجعتها."
          />
        )}
      </section>
    </div>
  );
}
function Warnings({ relation, canSubmit, onAccessError }: { relation: number; canSubmit: boolean; onAccessError: AccessErrorHandler }) {
  const me = useMe();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const warnings = useQuery({
    queryKey: parentKey(me.data?.id, "child", relation, "warnings", page),
    queryFn: ({ signal }) => getWarnings(relation, signal, page),
    retry: false,
  });
  useEffect(() => {
    if (warnings.isError) onAccessError(warnings.error);
  }, [warnings.isError, warnings.error, onAccessError]);
  const ack = useMutation({
    mutationFn: (id: number) => acknowledgeWarning(relation, id),
    onError: (error) => onAccessError(error, "warnings"),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: parentKey(me.data?.id, "child", relation, "warnings"),
      });
      for (const part of ["notifications", "children"]) {
        void queryClient.invalidateQueries({ queryKey: parentKey(me.data?.id, part) });
      }
    },
  });
  return (
    <>
      {warnings.isPending && <PageSkeleton />}
      {warnings.isError && <ErrorState error={warnings.error} />}
      {ack.isError && <ErrorState error={ack.error} />}
      {warnings.isSuccess &&
        (warnings.data.items.length ? (
          warnings.data.items.map((warning) => (
            <article className={surface} key={warning.id}>
              <h2 className="font-black">
                {warning.warning_type === "MORNING_LATE_OCCURRENCES"
                  ? "إنذار التأخر الصباحي"
                  : "إنذار الغياب"}{" "}
                ·{" "}
                {(
                  {
                    LEVEL_1: "الأول",
                    LEVEL_2: "الثاني",
                    LEVEL_3: "الثالث",
                  } as Record<string, string>
                )[warning.level] ?? warning.level}
              </h2>
              <p className="mt-2 text-sm text-slate-500">
                {dateTime(warning.issued_at)}
              </p>
              {warning.status !== "ISSUED" ? (
                <Badge tone="neutral">ملغى</Badge>
              ) : (
                <>
                  <div className="mt-3 flex flex-wrap gap-3">
                    {warning.documents
                      .filter((document) => document.status === "READY")
                      .map((document) => (
                        <a
                          href={publicationDownloadUrl(
                            relation,
                            document.publication_id,
                          )}
                          className="inline-flex min-h-11 items-center font-bold text-teal-800 underline"
                          key={document.publication_id}
                        >
                          عرض مستند الإنذار
                        </a>
                      ))}
                  </div>
                  {warning.acknowledged_at ? (
                    <p className="mt-3 text-sm font-bold text-emerald-800">
                      تم تأكيد الاطلاع: {dateTime(warning.acknowledged_at)}
                    </p>
                  ) : canSubmit ? (
                    <>
                      <p className="my-3 text-xs text-slate-500">
                        تأكيد الاطلاع يسجل علمك بالإنذار ولا يعني الموافقة على
                        محتواه.
                      </p>
                      <Button
                        loading={ack.isPending}
                        onClick={() => ack.mutate(warning.id)}
                      >
                        تأكيد الاطلاع على الإنذار
                      </Button>
                    </>
                  ) : null}
                </>
              )}
            </article>
          ))
        ) : (
          <EmptyState
            title="لا توجد إنذارات صادرة"
            description="تظهر الإنذارات التي أصدرتها المدرسة فقط."
          />
        ))}
      <Pagination
        page={page}
        onChange={setPage}
        hasNext={!!warnings.data?.next}
        hasPrevious={!!warnings.data?.previous}
      />
    </>
  );
}
function FamilyContent({ relation, canSubmit, onAccessError }: { relation: number; canSubmit: boolean; onAccessError: AccessErrorHandler }) {
  const me = useMe();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const publications = useQuery({
    queryKey: parentKey(me.data?.id, "child", relation, "publications", page),
    queryFn: ({ signal }) => getPublications(relation, signal, page),
    retry: false,
  });
  useEffect(() => {
    if (publications.isError) onAccessError(publications.error);
  }, [publications.isError, publications.error, onAccessError]);
  const ack = useMutation({
    mutationFn: (id: number) => acknowledgePublication(relation, id),
    onError: (error) => onAccessError(error, "publications"),
    onSuccess: () =>
      void queryClient.invalidateQueries({
        queryKey: parentKey(me.data?.id, "child", relation, "publications"),
      }),
  });
  return (
    <>
      {publications.isPending && <PageSkeleton />}
      {publications.isError && <ErrorState error={publications.error} />}
      {ack.isError && <ErrorState error={ack.error} />}
      {publications.isSuccess &&
        (publications.data.items.length ? (
          publications.data.items.map((publication) => (
            <article key={publication.id} className={surface}>
              <h2 className="text-lg font-black">{publication.title}</h2>
              <p className="mt-3 whitespace-pre-wrap text-sm leading-8">
                {publication.body}
              </p>
              <p className="mt-3 text-xs text-slate-500">
                {dateTime(publication.published_at)}
              </p>
              {publication.required_action && (
                <Alert className="mt-4" title="المطلوب من الأسرة">
                  {publication.required_action}
                  {publication.due_at && (
                    <p>قبل: {dateTime(publication.due_at)}</p>
                  )}
                </Alert>
              )}
              {publication.document && (
                <a
                  className="mt-3 inline-flex min-h-11 items-center font-bold text-teal-800 underline"
                  href={publicationDownloadUrl(relation, publication.id)}
                >
                  عرض المستند المنشور
                </a>
              )}
              {!publication.acknowledged_at && canSubmit && (
                <Button
                  className="mt-3"
                  loading={ack.isPending}
                  onClick={() => ack.mutate(publication.id)}
                >
                  تأكيد الاطلاع على الرسالة
                </Button>
              )}
              {publication.acknowledged_at && (
                <p className="mt-3 text-sm font-bold text-emerald-800">
                  تم تأكيد الاطلاع
                </p>
              )}
            </article>
          ))
        ) : (
          <EmptyState
            title="لا توجد رسائل منشورة للأسرة"
            description="تظهر هنا التوجيهات التي تختار المدرسة مشاركتها مع الأسرة."
          />
        ))}
      <Pagination
        page={page}
        onChange={setPage}
        hasNext={!!publications.data?.next}
        hasPrevious={!!publications.data?.previous}
      />
    </>
  );
}
