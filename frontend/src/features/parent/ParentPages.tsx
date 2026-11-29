import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Bell, ClipboardList, RefreshCw, UserRound } from "lucide-react";
import { useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Alert } from "@/components/Alert";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { Modal } from "@/components/Modal";
import { PageSkeleton } from "@/components/Skeleton";
import { TextField } from "@/components/TextField";
import { SelectField, TextareaField } from "@/components/FormField";
import { PasswordInput } from "@/components/PasswordInput";
import { Pagination } from "@/components/Pagination";
import { adaptivePollingInterval } from "@/app/polling";
import { useMe } from "@/features/auth/useMe";
import { safeReturnTo } from "@/features/auth/returnTo";
import {
  attachmentDownloadUrl,
  cancelCorrectionRequest,
  cancelExcuseRequest,
  changeParentPassword,
  correctionRequestLink,
  excuseRequestLink,
  getCorrectionRequest,
  getExcuseRequest,
  getNotifications,
  getOwnRegistrations,
  getRequests,
  notificationComplete,
  notificationRead,
  parentKey,
  resubmitExcuseRequest,
  uploadRequestAttachment,
  type FamilyRequest,
  type FamilyRequestFilters,
  type ParentNotification,
} from "@/features/parent/api";
import {
  dateTime,
  displayDate,
  REQUEST_LABELS,
} from "@/features/parent/shared";
import { REASON_LABELS } from "@/features/excuses/api";

export { ParentHomePage, ParentAttendancePage } from "./ParentOverview";

function RequestCard({ request, detail = false }: { request: FamilyRequest; detail?: boolean }) {
  const me = useMe();
  const queryClient = useQueryClient();
  const [notes, setNotes] = useState("");
  const relation = request.relation_id;
  const canSubmit = request.can_submit !== false;
  const isExcuse = request.type === "EXCUSE";
  const isOpen = request.status === "PENDING" || request.status === "NEEDS_INFO";
  const title = isExcuse ? "طلب عذر" : "طلب مراجعة الحضور";
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadToken = useRef<string | null>(null);
  const upload = useMutation({
    mutationFn: (attachment: File) => {
      const token = request.type === "EXCUSE" && request.attachment_upload_token
        ? request.attachment_upload_token
        : (uploadToken.current ??= crypto.randomUUID());
      return uploadRequestAttachment(relation ?? 0, request.id, attachment, token);
    },
    onSuccess: () => {
      uploadToken.current = null;
      setFile(null);
      if (fileInput.current) fileInput.current.value = "";
    },
    onSettled: () =>
      void queryClient.invalidateQueries({
        queryKey: parentKey(me.data?.id, "requests"),
      }),
  });
  const action = useMutation({
    mutationFn: (kind: "RESUBMIT" | "CANCEL"): Promise<FamilyRequest> => {
      if (kind === "RESUBMIT") return resubmitExcuseRequest(relation ?? 0, request.id, notes.trim());
      return isExcuse ? cancelExcuseRequest(relation ?? 0, request.id) : cancelCorrectionRequest(relation ?? 0, request.id);
    },
    onSuccess: () => {
      setNotes("");
      setConfirmCancel(false);
      for (const part of ["requests", "notifications", "children"]) {
        void queryClient.invalidateQueries({ queryKey: parentKey(me.data?.id, part) });
      }
    },
  });
  const tone = request.status === "APPROVED" ? "success"
    : request.status === "REJECTED" ? "danger"
      : request.status === "NEEDS_INFO" ? "warning" : "neutral";
  const awaitingFile = isExcuse && request.attachment_pending && isOpen;
  const statusMessage = awaitingFile ? "بانتظار المرفق"
    : REQUEST_LABELS[request.status];
  return (
    <article className={`parent-card${request.status === "NEEDS_INFO" ? " parent-inbox-action" : ""}`}>
      <div className="parent-section-heading">
        <h2 className="parent-card-heading">{detail ? "ملخص الطلب" : title}</h2>
        <Badge tone={awaitingFile ? "warning" : tone} dot>{statusMessage}</Badge>
      </div>
      {(request.student_name || request.school_name) && (
        <p className="mt-2 font-bold text-slate-700">
          {[request.student_name, request.school_name].filter(Boolean).join(" · ")}
        </p>
      )}
      <dl className="parent-request-facts">
        <div><dt>الطلب</dt><dd>{isExcuse ? REASON_LABELS[request.reason_type] : "مراجعة الحضور"} · <bdi>#{request.id}</bdi></dd></div>
        <div><dt>تاريخ الإرسال</dt><dd><time dateTime={request.created_at}>{dateTime(request.created_at)}</time></dd></div>
        <div className="parent-request-scope">
          <dt>الغياب المطلوب مراجعته</dt>
          <dd>
            {(isExcuse ? request.targets : [request]).map((target) => (
              <span key={`${target.attendance_date}:${target.period_sequence}`}>
                <time dateTime={target.attendance_date}>{displayDate(target.attendance_date)}</time>
                {target.period_sequence ? ` · الحصة ${target.period_sequence}` : " · اليوم كاملًا"}
              </span>
            ))}
          </dd>
        </div>
      </dl>
      <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-7">{isExcuse ? request.notes : request.reason}</p>
      {detail && request.status === "PENDING" && !awaitingFile && (
        <Alert className="mt-4" title="الطلب لدى المدرسة">
          تظهر نتيجة المراجعة هنا، ويمكنك الوصول إليها من التنبيهات عند وصول رد المدرسة.
        </Alert>
      )}
      {(request.decision_note || request.reviewed_at) && (
        <Alert className="mt-4" tone={tone === "neutral" ? "info" : tone} title="رد المدرسة" live={detail}>
          {request.decision_note && <p className="whitespace-pre-wrap break-words">{request.decision_note}</p>}
          {request.reviewed_at && <p className="mt-1 text-xs">آخر مراجعة <time dateTime={request.reviewed_at}>{dateTime(request.reviewed_at)}</time></p>}
        </Alert>
      )}
      {canSubmit && request.type === "EXCUSE" && request.attachment_pending && (
        <Alert className="mt-3" title="الطلب بانتظار المرفق">
          أكمل رفع المرفق حتى يصبح الطلب جاهزًا لمراجعة المدرسة.
        </Alert>
      )}
      {request.type === "EXCUSE" &&
        relation &&
        request.attachments.length > 0 && (
          <ul className="mt-3 space-y-2">
            {request.attachments.map((attachment) => (
              <li key={attachment.id}>
                <a
                  className="inline-flex min-h-11 items-center font-bold text-teal-800 underline"
                  href={attachmentDownloadUrl(
                    relation,
                    request.id,
                    attachment.id,
                  )}
                >
                  {attachment.filename}
                </a>
              </li>
            ))}
          </ul>
        )}
      {canSubmit && request.type === "EXCUSE" &&
        relation &&
        ["PENDING", "NEEDS_INFO"].includes(request.status) && (
          <form
            className="mt-4 space-y-3 rounded-xl border border-slate-200 p-4"
            onSubmit={(event) => {
              event.preventDefault();
              setFileError("");
              if (!file) {
                setFileError("اختر مرفقاً لاستكمال طلب العذر.");
                return;
              }
              if (
                file.size > 5 * 1024 * 1024 ||
                !["application/pdf", "image/jpeg", "image/png"].includes(
                  file.type,
                )
              ) {
                setFileError(
                  "المرفق يجب أن يكون PDF أو صورة JPG/PNG وألا يتجاوز 5 ميجابايت.",
                );
                return;
              }
              upload.mutate(file);
            }}
          >
            <label className="block text-sm font-bold">
              {`استكمال مرفق العذر #${request.id}`}
              <input
                ref={fileInput}
                className="mt-2 block w-full min-w-0 text-sm"
                type="file"
                accept=".pdf,.jpg,.jpeg,.png"
                disabled={upload.isPending || action.isPending}
                onChange={(event) => {
                  setFile(event.target.files?.[0] ?? null);
                  upload.reset();
                  setFileError("");
                }}
              />
            </label>
            <p className="text-xs text-slate-500">
              PDF أو JPG أو PNG، حتى 5 ميجابايت. يضاف المرفق إلى الطلب الحالي.
            </p>
            {fileError && <Alert tone="danger" title={fileError} />}
            {upload.isError && <ErrorState error={upload.error} />}
            {upload.isSuccess && (
              <Alert tone="success" title="تم استكمال مرفق العذر" />
            )}
            <Button
              type="submit"
              variant="secondary"
              loading={upload.isPending}
              disabled={action.isPending}
            >
              إضافة المرفق إلى الطلب
            </Button>
          </form>
        )}
      {canSubmit && request.type === "EXCUSE" &&
        relation &&
        request.status === "NEEDS_INFO" && (
          <form
            className="mt-4 space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (notes.trim()) action.mutate("RESUBMIT");
            }}
          >
            <TextareaField
              label="استكمال معلومات العذر"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              required
              maxLength={500}
            />
            <Button type="submit" loading={action.isPending} disabled={request.attachment_pending || upload.isPending}>
              إرسال الاستكمال
            </Button>
          </form>
        )}
      <div className="mt-3 flex flex-wrap gap-2 empty:hidden">
        {!detail && relation && (
          <Link to={isExcuse ? excuseRequestLink(relation, request.id) : correctionRequestLink(relation, request.id)} className="parent-link parent-link-secondary">
            تفاصيل الطلب <bdi>#{request.id}</bdi><ArrowLeft aria-hidden size={17} />
          </Link>
        )}
        {canSubmit && relation && isOpen && (
          <Button variant="ghost" disabled={action.isPending || upload.isPending} onClick={() => {
            action.reset();
            setConfirmCancel(true);
          }}>
            {isExcuse ? "إلغاء طلب العذر" : "إلغاء طلب المراجعة"}
          </Button>
        )}
      </div>
      {confirmCancel && (
        <Modal title="تأكيد إلغاء الطلب" description="بعد الإلغاء سيتوقف مسار مراجعة هذا الطلب لدى المدرسة."
          onClose={() => { if (!action.isPending) setConfirmCancel(false); }}>
          {action.isError && <ErrorState error={action.error} />}
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" disabled={action.isPending} onClick={() => setConfirmCancel(false)}>الاحتفاظ بالطلب</Button>
            <Button variant="danger" loading={action.isPending} disabled={!isOpen || !canSubmit} onClick={() => action.mutate("CANCEL")}>تأكيد الإلغاء</Button>
          </div>
        </Modal>
      )}
      {action.isError && action.variables === "RESUBMIT" && <ErrorState error={action.error} />}
    </article>
  );
}
export function ParentRequestsPage() {
  const [params] = useSearchParams();
  const relation = positiveInteger(params.get("relation_id"));
  const excuse = positiveInteger(params.get("excuse_id"));
  const id = excuse ?? positiveInteger(params.get("correction_id"));
  if (relation && id) {
    const type = excuse ? "EXCUSE" : "CORRECTION";
    return <LinkedFamilyRequest key={`${relation}:${type}:${id}`} relation={relation} id={id} type={type} />;
  }
  return <ParentRequestList />;
}

const requestPollInterval = adaptivePollingInterval(30_000);

function positiveInteger(value: string | null) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

function LinkedFamilyRequest({ relation, id, type }: { relation: number; id: number; type: FamilyRequest["type"] }) {
  const me = useMe();
  const title = type === "EXCUSE" ? "طلب العذر" : "طلب مراجعة الحضور";
  const request = useQuery({
    queryKey: parentKey(me.data?.id, "requests", type, relation, id),
    queryFn: ({ signal }): Promise<FamilyRequest> =>
      type === "EXCUSE" ? getExcuseRequest(relation, id, signal) : getCorrectionRequest(relation, id, signal),
    enabled: me.isSuccess,
    refetchInterval: requestPollInterval,
    refetchOnWindowFocus: "always",
    retry: false,
  });
  return (
    <div className="parent-page">
      <header className="parent-page-heading">
        <div><h1>{title} <bdi dir="ltr">#{id}</bdi></h1></div>
        <div className="flex flex-wrap gap-2">
          {!request.isPending && <Button variant="secondary" loading={request.isFetching} onClick={() => void request.refetch()}>
            <RefreshCw aria-hidden size={16} /> تحديث الحالة
          </Button>}
          <Link to={`/parent/requests?relation_id=${relation}`} className="parent-link parent-link-secondary">طلبات الابن</Link>
          <Link to="/parent/requests" className="parent-link parent-link-secondary">كل طلباتي</Link>
        </div>
      </header>
      {request.isPending && <PageSkeleton label={`جارٍ تحميل ${title}`} />}
      {request.isError && <ErrorState error={request.error} />}
      {request.isSuccess && <RequestCard request={request.data} detail />}
    </div>
  );
}

function ParentRequestList() {
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const page = positiveInteger(params.get("page")) ?? 1;
  const relation = positiveInteger(params.get("relation_id"));
  const school = positiveInteger(params.get("school_id"));
  const isFiltered = Boolean(relation || school);
  const requests = useQuery({
    queryKey: parentKey(me.data?.id, "requests", page, relation, school),
    queryFn: ({ signal }) => getRequests(signal, page, { relation_id: relation, school_id: school }),
    enabled: me.isSuccess,
    placeholderData: (previous, query) => query?.queryKey[1] === me.data?.id ? previous : undefined,
    refetchInterval: requestPollInterval,
    refetchOnWindowFocus: "always",
  });
  const options = requests.data?.filters;
  const visibleChildren = options?.children.filter((child) => !school || child.school_id === school);
  const updateFilters = (filters: FamilyRequestFilters, nextPage = 1) => {
    const next = new URLSearchParams();
    if (filters.relation_id) next.set("relation_id", String(filters.relation_id));
    if (filters.school_id) next.set("school_id", String(filters.school_id));
    if (nextPage > 1) next.set("page", String(nextPage));
    setParams(next);
  };
  return (
    <div className="parent-page">
      <header className="parent-page-heading">
        <div>
          <h1>طلباتي</h1>
          <p>تابع حالة الأعذار وطلبات مراجعة الحضور ورد المدرسة.</p>
        </div>
        <Link to="/parent" className="parent-link parent-link-secondary">
          <ClipboardList aria-hidden size={19} /> اختر طالبًا لتقديم طلب
        </Link>
      </header>
      {!!options?.children.length && (
        <div role="group" aria-label="تصفية طلباتي" className="parent-card flex flex-wrap items-end gap-3">
          <SelectField
            label="المدرسة"
            className="min-w-0 flex-1 basis-48"
            value={options.schools.some(({ id }) => id === school) ? school : ""}
            onChange={(event) => {
              const nextSchool = positiveInteger(event.target.value);
              const keepChild = !nextSchool || options.children.some(
                (child) => child.relation_id === relation && child.school_id === nextSchool,
              );
              updateFilters({ school_id: nextSchool, relation_id: keepChild ? relation : undefined });
            }}
          >
            <option value="">كل المدارس</option>
            {options.schools.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </SelectField>
          <SelectField
            label="الابن"
            className="min-w-0 flex-1 basis-48"
            value={visibleChildren?.some((child) => child.relation_id === relation) ? relation : ""}
            onChange={(event) => updateFilters({ school_id: school, relation_id: positiveInteger(event.target.value) })}
          >
            <option value="">كل الأبناء</option>
            {visibleChildren?.map((child) => (
              <option key={child.relation_id} value={child.relation_id}>
                {child.student_name} · {child.school_name}
              </option>
            ))}
          </SelectField>
          {isFiltered && <Button variant="secondary" onClick={() => updateFilters({})}>مسح التصفية</Button>}
        </div>
      )}
      {(requests.isPending || requests.isPlaceholderData) && <PageSkeleton />}
      {requests.isError && <ErrorState error={requests.error} />}
      {requests.isSuccess && !requests.isPlaceholderData &&
        (requests.data.items.length ? (
          <div className="parent-inbox">
            {requests.data.items.map((request) => (
              <RequestCard key={`${request.type}-${request.id}`} request={request} />
            ))}
          </div>
        ) : (
          <EmptyState
            title={isFiltered ? "لا توجد طلبات مطابقة" : "لا توجد طلبات"}
            description={isFiltered ? "غيّر المدرسة أو الابن لعرض طلبات أخرى." : "يمكنك تقديم عذر أو طلب مراجعة حضور من ملف الابن."}
          />
        ))}
      {requests.isSuccess && !requests.isPlaceholderData && (
        <Pagination
          page={page}
          onChange={(nextPage) => updateFilters({ relation_id: relation, school_id: school }, nextPage)}
          hasNext={!!requests.data.next}
          hasPrevious={!!requests.data.previous}
        />
      )}
    </div>
  );
}
export function ParentNotificationsPage() {
  const [params] = useSearchParams();
  const requestedRelation = Number(params.get("relation_id"));
  const relation =
    Number.isSafeInteger(requestedRelation) && requestedRelation > 0
      ? requestedRelation
      : undefined;
  return <NotificationList key={relation ?? "all"} relation={relation} />;
}

function RequestNotificationLink({ item }: { item: ParentNotification }) {
  if (item.kind !== "EXCUSE" && item.kind !== "CORRECTION") return null;

  let to = "/parent/requests";
  let label = "عرض طلباتي";
  if (item.kind === "EXCUSE" && item.excuse_request_id) {
    to = excuseRequestLink(item.relation_id, item.excuse_request_id);
    label = `عرض طلب العذر #${item.excuse_request_id}`;
  } else if (item.kind === "CORRECTION" && item.correction_request_id) {
    to = correctionRequestLink(item.relation_id, item.correction_request_id);
    label = `عرض طلب مراجعة الحضور #${item.correction_request_id}`;
  }
  return <Link to={to} className="parent-link parent-link-primary">{label}</Link>;
}

function NotificationList({ relation }: { relation: number | undefined }) {
  const me = useMe();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const notifications = useQuery({
    queryKey: parentKey(me.data?.id, "notifications", relation ?? null, page),
    queryFn: ({ signal }) => getNotifications(signal, page, relation),
    enabled: me.isSuccess,
    refetchInterval: adaptivePollingInterval(30_000),
    refetchIntervalInBackground: false,
  });
  const action = useMutation({
    mutationFn: ({ id, complete }: { id: number; complete: boolean }) =>
      complete ? notificationComplete(id) : notificationRead(id),
    onSuccess: () => {
      for (const part of ["notifications", "children"]) {
        void queryClient.invalidateQueries({ queryKey: parentKey(me.data?.id, part) });
      }
    },
  });
  return (
    <div className="parent-page">
      <header className="parent-page-heading">
        <div>
          <h1>التنبيهات</h1>
          <p>رسائل المدرسة وتحديثات الحضور والطلبات.</p>
        </div>
        {relation && (
          <Link to="/parent/notifications" className="parent-link parent-link-secondary">
            <Bell aria-hidden size={19} /> عرض جميع الأبناء
          </Link>
        )}
      </header>
      {notifications.isPending && <PageSkeleton />}
      {notifications.isError && <ErrorState error={notifications.error} />}
      {action.isError && <ErrorState error={action.error} />}
      {notifications.isSuccess &&
        (notifications.data.items.length ? (
          <div className="parent-inbox">
            {notifications.data.items.map((item) => (
              <article key={item.id} className={`parent-card${item.requires_action && !item.action_completed_at ? " parent-inbox-action" : ""}`}>
                {(item.student_name || item.school_name) && (
                  <p className="mb-3 text-xs font-bold text-teal-800">
                    {[item.student_name, item.school_name]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                )}
                <div className="flex flex-wrap justify-between gap-3">
                  <h2 className="font-black">{item.title}</h2>
                  <div className="flex flex-wrap gap-2">
                    {item.requires_action && !item.action_completed_at && <Badge tone="warning">يتطلب إجراء</Badge>}
                    <Badge tone={!item.read_at ? "brand" : "neutral"}>
                      {!item.read_at ? "جديد" : "مقروء"}
                    </Badge>
                  </div>
                </div>
                <p className="mt-3 whitespace-pre-wrap text-sm leading-7">
                  {item.body}
                </p>
                <p className="parent-meta mt-2">
                  {dateTime(item.created_at)}
                </p>
                <div className="mt-4 flex flex-wrap gap-2">
                  {item.kind === "WARNING" && !item.action_completed_at && (
                    <Link
                      className="parent-link parent-link-primary"
                      to={`/parent/children/${item.relation_id}?tab=warnings`}
                    >
                      مراجعة الإنذار وتأكيد الاطلاع
                    </Link>
                  )}
                  {item.kind === "FAMILY_PUBLICATION" && !item.action_completed_at && (
                    <Link
                      className="parent-link parent-link-primary"
                      to={`/parent/children/${item.relation_id}?tab=family`}
                    >
                      مراجعة رسالة المدرسة وتأكيد الاطلاع
                    </Link>
                  )}
                  <RequestNotificationLink item={item} />
                  {item.requires_action &&
                    !item.action_completed_at &&
                    item.kind !== "RELATION_STATUS" &&
                    item.kind !== "EXCUSE" &&
                    item.kind !== "WARNING" && (
                      <Button
                        variant="secondary"
                        disabled={action.isPending}
                        loading={action.isPending && action.variables.id === item.id && action.variables.complete}
                        onClick={() =>
                          action.mutate({ id: item.id, complete: true })
                        }
                      >
                        تأكيد تنفيذ الإجراء
                      </Button>
                    )}
                  {!item.read_at && (
                    <Button
                      variant="ghost"
                      disabled={action.isPending}
                      loading={action.isPending && action.variables.id === item.id && !action.variables.complete}
                      onClick={() => action.mutate({ id: item.id, complete: false })}
                    >
                      تعليم كمقروء
                    </Button>
                  )}
                </div>
                {item.kind === "FAMILY_PUBLICATION" &&
                  item.requires_action &&
                  !item.action_completed_at && (
                    <p className="mt-3 text-xs leading-6 text-slate-500">
                      أكد الاطلاع على رسالة المدرسة أولاً، ثم أكد تنفيذ الإجراء
                      المطلوب بعد إنجازه.
                    </p>
                  )}
                {item.requires_action && item.action_completed_at && (
                  <p className="mt-3 text-sm font-bold text-emerald-800">
                    تم تأكيد تنفيذ الإجراء
                  </p>
                )}
              </article>
            ))}
          </div>
        ) : (
          <EmptyState
            title="لا توجد تنبيهات"
            description="ستظهر هنا التنبيهات والقرارات المنشورة من مدارس أبنائك."
          />
        ))}
      <Pagination
        page={page}
        onChange={setPage}
        hasNext={!!notifications.data?.next}
        hasPrevious={!!notifications.data?.previous}
      />
    </div>
  );
}
export function ParentAccountPage() {
  const me = useMe();
  const [params] = useSearchParams();
  const addingChild = params.get("section") === "add";
  return (
    <div className="parent-page">
      <header className="parent-page-heading">
        <div>
          <h1>حسابي</h1>
          <p>إدارة بيانات الدخول وربط طالب جديد.</p>
        </div>
        <UserRound aria-hidden size={28} />
      </header>
      {addingChild && <AddChildForm />}
      <section className="parent-card">
        <h2 className="parent-card-heading">بيانات الحساب</h2>
        <dl className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <dt className="parent-meta">الاسم</dt>
            <dd className="font-bold">{me.data?.name}</dd>
          </div>
          <div>
            <dt className="parent-meta">جوال الدخول</dt>
            <dd className="font-bold"><bdi dir="ltr">{me.data?.mobile}</bdi></dd>
          </div>
        </dl>
        <p className="parent-meta mt-4">
          تواصل مع المدرسة إذا احتجت إلى تغيير رقم جوال الدخول.
        </p>
        <Link to="/parent/recovery-email" className="mt-3 inline-flex min-h-11 items-center font-bold text-teal-800">
          إدارة بريد استرداد كلمة المرور
        </Link>
      </section>
      {!addingChild && <AddChildForm />}
      <PasswordChange />
    </div>
  );
}

function AddChildForm() {
  const navigate = useNavigate();
  const me = useMe();
  const [schoolLink, setSchoolLink] = useState("");
  const [error, setError] = useState("");
  const [page, setPage] = useState(1);
  const registrations = useQuery({
    queryKey: parentKey(me.data?.id, "registrations", page),
    queryFn: ({ signal }) => getOwnRegistrations(page, signal),
    enabled: Boolean(me.data),
  });
  function openSchool() {
    setError("");
    try {
      const url = new URL(schoolLink, window.location.origin);
      const path = url.pathname.replace(/\/$/, "");
      if (url.origin !== window.location.origin || url.search || url.username || url.password) throw new Error();
      const registration = path.startsWith("/parent/register/") && safeReturnTo(path) && !url.hash;
      const invitation = path === "/parent/activate" && /^#token=[A-Za-z0-9_-]{40,128}$/.test(url.hash);
      if (!registration && !invitation) throw new Error();
      navigate(`${path}${url.hash}`);
    } catch {
      setError(
        "أدخل رابط تسجيل أو دعوة تفعيل صادرة من مدرسة على هذه المنصة.",
      );
    }
  }
  return (
    <section className="parent-card">
      <h2 className="parent-card-heading">إضافة ابن</h2>
      <p className="parent-meta my-3">
        افتح رابط التسجيل أو دعوة التفعيل التي أرسلتها المدرسة. يُربط كل طلب بحسابك الحالي.
      </p>
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          openSchool();
        }}
      >
        <TextField
          label="رابط التسجيل أو دعوة التفعيل"
          dir="ltr"
          inputMode="url"
          value={schoolLink}
          onChange={(event) => setSchoolLink(event.target.value)}
          required
        />
        {error && <Alert tone="danger" title={error} />}
        <Button type="submit">فتح الرابط</Button>
      </form>
      <div className="mt-5 space-y-2 border-t border-slate-200 pt-4">
        <h3 className="font-bold">طلبات الربط عبر المدارس</h3>
        {registrations.isPending && <PageSkeleton label="جارٍ تحميل طلبات الربط" />}
        {registrations.isError && <ErrorState error={registrations.error} />}
        {registrations.data && (registrations.data.results.length ? <ul className="divide-y divide-slate-100">
          {registrations.data.results.map((item) => <li key={item.id} className="space-y-1 py-2">
            <div className="flex flex-wrap justify-between gap-2"><strong>{item.school_name}</strong>
              <span>{({ PENDING: "قيد المراجعة", NEEDS_INFO: "تحتاج استكمالًا", APPROVED: "بانتظار التفعيل", ACTIVATED: "تم الربط", REJECTED: "مرفوض", CANCELLED: "ملغى" } as Record<string, string>)[item.status] ?? item.status}</span>
            </div>
            <p className="parent-meta">{dateTime(item.created_at)}</p>
            {item.decision_reason && <p className="text-sm">{item.decision_reason}</p>}
          </li>)}
        </ul> : <p className="parent-meta">تظهر هنا الطلبات المقدمة باستخدام حسابك.</p>)}
        <Pagination page={page} onChange={setPage} hasNext={Boolean(registrations.data?.next)} hasPrevious={Boolean(registrations.data?.previous)} />
      </div>
    </section>
  );
}
function PasswordChange() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const action = useMutation({
    mutationFn: () => changeParentPassword(current, next, confirm),
    onSuccess: () => {
      setCurrent("");
      setNext("");
      setConfirm("");
    },
  });
  return (
    <section className="parent-card">
      <h2 className="parent-card-heading">تغيير كلمة المرور</h2>
      <form
        className="mt-4 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          setError("");
          if (
            !current ||
            next.length < 8 ||
            next !== confirm ||
            /^[0-9٠-٩]+$/.test(next)
          ) {
            setError(
              "أدخل كلمة المرور الحالية واختر كلمة مرور آمنة وطابق التأكيد.",
            );
            return;
          }
          action.mutate();
        }}
      >
        <PasswordInput
          label="كلمة المرور الحالية للحساب"
          autoComplete="current-password"
          required
          value={current}
          onChange={(event) => setCurrent(event.target.value)}
        />
        <PasswordInput
          label="كلمة المرور الجديدة للحساب"
          autoComplete="new-password"
          required
          value={next}
          onChange={(event) => setNext(event.target.value)}
        />
        <PasswordInput
          label="تأكيد كلمة المرور الجديدة للحساب"
          autoComplete="new-password"
          required
          value={confirm}
          onChange={(event) => setConfirm(event.target.value)}
        />
        {error && <Alert tone="danger" title={error} />}
        {action.isError && <ErrorState error={action.error} />}
        {action.isSuccess && (
          <Alert tone="success" title={action.data.message} live />
        )}
        <Button type="submit" loading={action.isPending}>
          حفظ كلمة المرور
        </Button>
      </form>
    </section>
  );
}
