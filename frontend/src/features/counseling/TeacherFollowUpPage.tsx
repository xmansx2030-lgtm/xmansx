import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, CheckCircle2, ClipboardCheck, Clock3, MessageSquareReply, Send, UserRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { adaptivePollingInterval, POLLING } from "@/app/polling";
import { Button } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { Spinner } from "@/components/Spinner";
import { schoolScopedKey, useMe } from "@/features/auth/useMe";
import { IMPROVEMENT_LABELS, type TeacherImprovement, getMyFollowUpRequests, respondToFollowUp } from "@/features/counseling/api";
import { useActiveSchoolId } from "@/features/settings/hooks";
import { roleLabel } from "@/utils/roles";

const IMPROVEMENTS = Object.keys(IMPROVEMENT_LABELS) as TeacherImprovement[];
const teacherAttentionPollInterval = adaptivePollingInterval(POLLING.teacherAttention);
const dueDate = new Intl.DateTimeFormat("ar-SA-u-ca-gregory", { dateStyle: "medium", timeZone: "UTC" });
type RequestFilter = "all" | "pending" | "answered";

export function TeacherFollowUpPage() {
  const schoolId = useActiveSchoolId();
  const me = useMe();
  const schoolType = me.data?.active_school?.school_type ?? "BOYS";
  const queryClient = useQueryClient();
  const [openId, setOpenId] = useState<number | null>(null);
  const [observation, setObservation] = useState("");
  const [improvement, setImprovement] = useState<TeacherImprovement>("IMPROVED");
  const [sentId, setSentId] = useState<number | null>(null);
  const [filter, setFilter] = useState<RequestFilter>("all");
  const observationInput = useRef<HTMLTextAreaElement>(null);
  const queryKey = schoolScopedKey(schoolId, "my-follow-up-requests");

  const requests = useQuery({
    queryKey,
    queryFn: ({ signal }) => getMyFollowUpRequests(signal),
    enabled: schoolId > 0,
    refetchInterval: teacherAttentionPollInterval,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: "always",
  });

  const response = useMutation({
    mutationFn: (requestId: number) => respondToFollowUp(requestId, { observation, improvement_status: improvement }),
    onSuccess: async (_result, requestId) => {
      await queryClient.invalidateQueries({ queryKey });
      setOpenId(null);
      setObservation("");
      setSentId(requestId);
      document.getElementById(`follow-up-title-${requestId}`)?.focus();
    },
  });

  useEffect(() => {
    if (openId !== null) observationInput.current?.focus();
  }, [openId]);

  function openComposer(requestId: number) {
    setObservation("");
    setImprovement("IMPROVED");
    setSentId(null);
    response.reset();
    setOpenId(requestId);
  }

  function closeComposer(requestId: number) {
    setOpenId(null);
    response.reset();
    requestAnimationFrame(() => document.getElementById(`follow-up-trigger-${requestId}`)?.focus());
  }

  const rows = requests.data ?? [];
  const pending = rows.filter((row) => !row.response && row.status !== "CANCELLED");
  const answered = rows.filter((row) => row.response);
  const requestsByFilter = {
    all: [...pending, ...rows.filter((row) => row.response || row.status === "CANCELLED")],
    pending,
    answered,
  };
  const visibleRows = requestsByFilter[filter];
  const observationLength = [...observation.trim()].length;
  const canSendObservation = observationLength > 0 && observationLength <= 2000;
  const filters = [
    { id: "all", label: "كل الطلبات", icon: ClipboardCheck },
    { id: "pending", label: "بانتظار ردك", icon: Clock3 },
    { id: "answered", label: "تم الرد", icon: CheckCircle2 },
  ] as const;
  const counselor = roleLabel("COUNSELOR", schoolType);

  return (
    <div className="ds-page teacher-care" data-testid="teacher-follow-ups">
      <PageHeader icon={MessageSquareReply} eyebrow={`مساحة ${roleLabel("TEACHER", schoolType)}`} title="طلبات المتابعة" description={`راجع طلبات ${counselor} وأرسل ملاحظاتك إلى ملف المتابعة.`} tone="teacher" />
      <div className="teacher-care-live" role="status">{sentId !== null && <p className="teacher-care-success"><CheckCircle2 aria-hidden size={18} className="shrink-0" />أُرسلت ملاحظتك إلى ملف المتابعة.</p>}</div>
      {requests.isPending && <Spinner label="جارٍ تحميل طلبات المتابعة..." />}
      {requests.isError && <div className="teacher-panel space-y-3 p-4"><ErrorState error={requests.error} /><Button variant="secondary" onClick={() => void requests.refetch()}>إعادة المحاولة</Button></div>}
      {requests.isSuccess && rows.length === 0 && (
        <EmptyState title="لا توجد طلبات متابعة حاليًا" description="ستظهر هنا الطلبات المرسلة لك مع السؤال والموعد المحدد للرد." icon={ClipboardCheck} testId="no-requests" />
      )}
      {rows.length > 0 && <>
        <div className="teacher-queue-filters" role="group" aria-label="تصفية طلبات المتابعة">
          {filters.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              className="teacher-queue-filter"
              aria-pressed={filter === id}
              disabled={response.isPending}
              onClick={() => setFilter(id)}
            >
              <Icon aria-hidden size={17} />
              <span>{label}</span>
              <strong>{requestsByFilter[id].length}</strong>
            </button>
          ))}
        </div>
        {visibleRows.length === 0 && <EmptyState
          title={filter === "pending" ? "لا توجد طلبات بانتظار ردك" : "لا توجد طلبات تم الرد عليها"}
          description={filter === "pending" ? "تظهر الطلبات الجديدة هنا عند وصولها." : "تظهر الملاحظات هنا بعد إرسالها."}
          action={<Button variant="secondary" onClick={() => setFilter("all")}>عرض كل الطلبات</Button>}
          icon={ClipboardCheck}
          compact
        />}
        {visibleRows.length > 0 && <ul className="teacher-request-list" aria-label="طلبات المتابعة">
          {visibleRows.map((row) => (
            <li key={row.id} className="teacher-panel teacher-request-card" data-pending={!row.response && row.status !== "CANCELLED"} data-testid={`follow-up-${row.id}`}>
              <div className="teacher-care-section-heading flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="teacher-care-avatar"><UserRound aria-hidden size={19} /></span>
                  <div className="min-w-0">
                    <h2 id={`follow-up-title-${row.id}`} tabIndex={-1} className="break-words font-bold text-slate-900">{row.student_name}</h2>
                    <p className="mt-0.5 text-xs text-slate-600">طلب من {row.requested_by_name ?? counselor}</p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 text-xs">
                  <span className="teacher-status">{row.request_type_label}</span>
                  <span className={`teacher-request-state ${row.response ? "bg-emerald-100 text-emerald-800" : row.status === "CANCELLED" ? "bg-slate-200 text-slate-700" : "bg-amber-100 text-amber-900"}`}>{row.status_label}</span>
                </div>
              </div>
              <div className="teacher-care-panel-body space-y-4">
                <div className="teacher-request-question">
                  <div>
                    <p className="text-xs font-bold text-slate-600">المطلوب ملاحظته</p>
                    <p className="mt-1 break-words text-base leading-7 text-slate-900">{row.question}</p>
                  </div>
                  {row.due_date && <p className="teacher-request-date"><CalendarDays aria-hidden size={16} />موعد الرد <time dateTime={row.due_date}>{dueDate.format(new Date(row.due_date))}</time></p>}
                </div>
                {row.response ? (
                  <div className="teacher-request-response" data-testid={`my-response-${row.id}`}>
                    <p className="mb-1 flex items-center gap-2 text-xs font-bold text-emerald-800"><CheckCircle2 aria-hidden size={16} />ملاحظتك المرسلة</p>
                    <p className="break-words leading-6 text-slate-800">{row.response.observation}</p>
                    <p className="mt-2 text-sm font-bold text-slate-700">التقييم · {row.response.improvement_status_label}</p>
                  </div>
                ) : openId === row.id ? (
                  <form className="teacher-request-compose teacher-care-fields" onSubmit={(event) => {
                    event.preventDefault();
                    if (canSendObservation && !response.isPending) response.mutate(row.id);
                  }}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="text-sm font-bold text-slate-900" htmlFor={`observation-${row.id}`}>ملاحظتك المهنية</label>
                      <span className={`text-xs ${observationLength > 2000 ? "font-bold text-red-700" : "text-slate-600"}`} id={`observation-limit-${row.id}`}>
                        {observationLength > 2000 ? "الحد الأقصى 2000 حرف" : <bdi dir="ltr">{observationLength} / 2000</bdi>}
                      </span>
                    </div>
                    <textarea
                      id={`observation-${row.id}`}
                      ref={observationInput}
                      data-testid="response-observation"
                      value={observation}
                      onChange={(event) => setObservation(event.target.value)}
                      rows={4}
                      required
                      aria-describedby={`observation-limit-${row.id}`}
                      aria-invalid={observationLength > 2000 || undefined}
                      readOnly={response.isPending}
                      placeholder="مثال: شارك في النشاط الجماعي وأكمل المهمة المطلوبة"
                      className="w-full"
                    />
                    <div className="flex flex-wrap items-end justify-between gap-3">
                      <label className="grid w-full min-w-0 gap-1 text-sm font-bold text-slate-700 sm:w-48">
                        التقييم
                        <select data-testid="response-improvement" value={improvement} onChange={(event) => setImprovement(event.target.value as TeacherImprovement)} disabled={response.isPending}>
                          {IMPROVEMENTS.map((value) => <option key={value} value={value}>{IMPROVEMENT_LABELS[value]}</option>)}
                        </select>
                      </label>
                      <div className="teacher-request-actions">
                        <Button type="submit" data-testid="submit-response" disabled={!canSendObservation} loading={response.isPending} loadingLabel="جارٍ إرسال الملاحظة..."><Send aria-hidden size={16} />إرسال الملاحظة</Button>
                        <Button variant="ghost" onClick={() => closeComposer(row.id)} disabled={response.isPending} data-testid="cancel-response">إلغاء</Button>
                      </div>
                    </div>
                    {response.isError && <ErrorState error={response.error} />}
                  </form>
                ) : row.status !== "CANCELLED" && (
                  <Button id={`follow-up-trigger-${row.id}`} data-testid={`respond-${row.id}`} onClick={() => openComposer(row.id)} className="w-full sm:w-auto" disabled={response.isPending}>
                    <MessageSquareReply aria-hidden size={16} />إضافة ملاحظتي
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>}
      </>}
    </div>
  );
}
