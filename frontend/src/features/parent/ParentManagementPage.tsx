import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, HeartHandshake, RefreshCw, Search } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { ApiError } from "@/api/client";
import { adaptivePollingInterval } from "@/app/polling";
import { Alert } from "@/components/Alert";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { SelectField, TextareaField } from "@/components/FormField";
import { Modal } from "@/components/Modal";
import { PageHeader } from "@/components/PageHeader";
import { Pagination } from "@/components/Pagination";
import { PageSkeleton } from "@/components/Skeleton";
import { TextField } from "@/components/TextField";
import { schoolScopedKey, useMe } from "@/features/auth/useMe";
import { toCanonicalMobile, toLatinDigits } from "@/features/auth/mobile";
import { REASON_LABELS } from "@/features/excuses/api";
import {
  blockRecipient,
  decideCustodyReview,
  decideFamilyRequest,
  decideRegistration,
  decideRelation,
  getContactReviews,
  getCustodyReviews,
  getGlobalMobileChanges,
  getRecipientBlocks,
  getRegistrationDetail,
  getRegistrations,
  getStaffRelations,
  getStaffRequest,
  getStaffRequests,
  getStaffPublications,
  getStaffAcknowledgements,
  publishFamilyContent,
  reissueActivation,
  requestGlobalMobileChange,
  resolveContactReview,
  resolveRecipientBlock,
  revokeFamilyPublication,
  staffAttachmentDownloadUrl,
  updateParentContact,
  updateGuardianPermissions,
  type CustodyReview,
  type GuardianAccess,
  type FamilyRequest,
  type RelationStatus,
  type StaffRelation,
  type StaffRequestStage,
} from "@/features/parent/api";
import {
  ActivationDeliveryHistory,
  ActivationDeliveryResult,
} from "@/features/parent/ActivationDelivery";
import { ParentSettingsTab } from "@/features/parent/ParentSettingsTab";
import {
  dateTime,
  displayDate,
  fieldGrid,
  RELATION_LABELS,
  REQUEST_LABELS,
  surface,
} from "@/features/parent/shared";

type Tab =
  | "registrations"
  | "relations"
  | "custody"
  | "requests"
  | "contacts"
  | "acknowledgements"
  | "publications"
  | "settings";
const tabLabels: Record<Tab, string> = {
  registrations: "طلبات التسجيل",
  relations: "العلاقات",
  custody: "مراجعة الحضانة",
  requests: "طلبات الأسرة",
  contacts: "مراجعة التواصل",
  acknowledgements: "تأكيدات الاطلاع",
  publications: "المحتوى المنشور",
  settings: "التسجيل والإحصائيات",
};
export function ParentManagementPage() {
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const administrator =
    me.data?.roles.some((role) =>
      ["SCHOOL_MANAGER", "VICE_PRINCIPAL"].includes(role),
    ) ?? false;
  const deputy = me.data?.roles.includes("VICE_PRINCIPAL") && !me.data.roles.includes("SCHOOL_MANAGER");
  const selected = params.get("tab");
  const defaultTab = deputy ? "requests" : "registrations";
  const tabs = Object.keys(tabLabels) as Tab[];
  const available: Tab[] = administrator
    ? [defaultTab, ...tabs.filter((item) => item !== defaultTab)]
    : ["publications"];
  const tab = administrator
    ? (available.find((item) => item === selected) ?? defaultTab)
    : "publications";
  return (
    <div className="ds-page">
      <PageHeader
        icon={HeartHandshake}
        eyebrow="إدارة المدرسة"
        title="إدارة أولياء الأمور"
        description={
          administrator
            ? "مراجعة العلاقات وطلبات الأسرة وبيانات التواصل، ضمن نطاق المدرسة الحالية."
            : "نشر توصيات محددة للأسرة من حالاتك المسندة بعد مراجعة المحتوى."
        }
      />
      <nav
        className="flex overflow-x-auto rounded-2xl border border-slate-200 bg-white p-2"
        aria-label="أقسام إدارة أولياء الأمور"
      >
        {available.map((item) => (
          <Button
            key={item}
            variant={tab === item ? "primary" : "ghost"}
            className="shrink-0"
            aria-pressed={tab === item}
            onClick={() => setParams({ tab: item })}
          >
            {tabLabels[item]}
          </Button>
        ))}
      </nav>
      {tab === "registrations" && <Registrations />}
      {tab === "relations" && <Relations canManagePermissions={me.data?.roles.includes("SCHOOL_MANAGER") === true} />}
      {tab === "custody" && <CustodyReviews />}
      {tab === "requests" && <StaffRequests key={me.data?.active_school?.id} defaultStage={deputy ? "PENDING" : "ALL"} />}
      {tab === "contacts" && <Contacts />}
      {tab === "acknowledgements" && <Acknowledgements />}
      {tab === "publications" && (
        <PublicationEditor counselorOnly={!administrator} />
      )}
      {tab === "settings" && <ParentSettingsTab />}
    </div>
  );
}
function useStaffKey(part: string) {
  const me = useMe();
  return schoolScopedKey(me.data?.active_school?.id ?? 0, "parents", part);
}
const custodyStatuses: Record<CustodyReview["status"], string> = {
  PENDING: "بانتظار الاعتماد الثاني",
  APPROVED: "معتمدة",
  REJECTED: "مغلقة دون اعتماد",
};
const custodyKinds: Record<CustodyReview["kind"], string> = {
  REGISTRATION: "ربط حساب ولي الأمر",
  PERMISSIONS: "تعديل صلاحيات ولي الأمر",
  RELATION: "إعادة اعتماد العلاقة",
};
const custodyPermissions = {
  is_custodian: "صفة الحاضن",
  can_view: "الاطلاع على بيانات الطالب",
  can_submit: "تقديم الطلبات",
  receive_notifications: "تنبيهات البوابة",
  receive_absence_sms: "رسائل الغياب النصية",
  pickup_allowed: "استلام الطالب",
  formal_restriction: "تطبيق القيد الرسمي فورًا",
} as const;

function CustodyReviews() {
  const key = useStaffKey("custody-reviews");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<CustodyReview | null>(null);
  const reviews = useQuery({
    queryKey: [...key, page],
    queryFn: ({ signal }) => getCustodyReviews(page, signal),
  });
  return (
    <>
      {reviews.isPending && <PageSkeleton />}
      {reviews.isError && <ErrorState error={reviews.error} />}
      {reviews.isSuccess && (reviews.data.results.length === 0 ? (
        <EmptyState title="لا توجد مراجعات حضانة" description="تظهر هنا قرارات الربط والصلاحيات التي تتطلب اعتماد موظف ثانٍ." />
      ) : reviews.data.results.map((item) => (
        <article key={item.id} className={`${surface} flex flex-wrap items-center justify-between gap-3`}>
          <div>
            <h2 className="font-black">{item.student_name}</h2>
            <p className="text-sm text-slate-600">{item.guardian_name} · {custodyKinds[item.kind]}</p>
          </div>
          <Badge tone={item.status === "PENDING" ? "warning" : "neutral"}>{custodyStatuses[item.status]}</Badge>
          <Button variant="secondary" onClick={() => setSelected(item)}>عرض مراجعة الحضانة</Button>
        </article>
      )))}
      <Pagination page={page} onChange={setPage} hasNext={!!reviews.data?.next} hasPrevious={!!reviews.data?.previous} />
      {selected && <CustodyReviewDialog review={selected} onClose={() => setSelected(null)} />}
    </>
  );
}

function CustodyReviewDialog({ review, onClose }: { review: CustodyReview; onClose: () => void }) {
  const me = useMe();
  const schoolId = me.data?.active_school?.id ?? 0;
  const independent = !!me.data && review.proposed_by_id !== me.data.id;
  const [note, setNote] = useState("");
  const queryClient = useQueryClient();
  const action = useMutation({
    mutationFn: (approve: boolean) => decideCustodyReview(review.id, approve, note.trim()),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "parents") }),
  });
  return (
    <Modal title={`مراجعة حضانة ${review.student_name}`} description={review.guardian_name} onClose={onClose}>
      <div className="space-y-3">
        <p className="text-sm">{custodyKinds[review.kind]} · اقترحها {review.proposed_by || "موظف المدرسة"}</p>
        {review.verification_note && <p className="whitespace-pre-wrap text-sm">{review.verification_note}</p>}
        {review.policy.authority_reference && <p className="text-sm">مرجع التحقق · {review.policy.authority_reference}</p>}
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          {(Object.keys(custodyPermissions) as Array<keyof typeof custodyPermissions>).map((field) => (
            typeof review.policy[field] === "boolean" && <div key={field} className="rounded-lg bg-slate-50 p-2">
              <dt>{custodyPermissions[field]}</dt>
              <dd className="font-bold">{review.policy[field] ? "نعم" : "لا"}</dd>
            </div>
          ))}
        </dl>
        {review.reviewed_at && <p className="text-sm">{review.reviewed_by} · {dateTime(review.reviewed_at)}</p>}
        {review.review_note && <p className="whitespace-pre-wrap text-sm">{review.review_note}</p>}
        {action.isError && <ErrorState error={action.error} />}
        {action.isSuccess ? (
          <>
            <Alert tone="success" title={custodyStatuses[action.data.status]} live />
            <ActivationDeliveryResult status={action.data.delivery_status} />
            {action.data.activation_url && <Alert tone="warning" title="رابط تفعيل شخصي يظهر مرة واحدة">
              <TextField label="رابط التفعيل" value={action.data.activation_url} readOnly dir="ltr" />
              <p className="mt-2">سلّم الرابط لصاحب الصفة الذي جرى التحقق منه.</p>
              <Button className="mt-2" variant="secondary" onClick={() => void navigator.clipboard?.writeText(action.data.activation_url ?? "")}>
                نسخ رابط التفعيل
              </Button>
            </Alert>}
          </>
        ) : review.status === "PENDING" && (
          <>
            {!independent && <Alert tone="info" title="يتولى الاعتماد موظف آخر من المدرسة" />}
            <TextareaField label="نتيجة المراجعة أو سبب إغلاقها" value={note} minLength={10} maxLength={600} onChange={(event) => setNote(event.target.value)} />
            <div className="flex flex-wrap gap-2">
              {independent && <Button disabled={note.trim().length < 10 || action.isPending} onClick={() => action.mutate(true)}>
                اعتماد الحضانة والصلاحيات
              </Button>}
              <Button variant="secondary" disabled={note.trim().length < 10 || action.isPending} onClick={() => action.mutate(false)}>
                إغلاق دون اعتماد
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

function Acknowledgements() {
  const key = useStaffKey("acknowledgements");
  const [page, setPage] = useState(1);
  const records = useQuery({
    queryKey: [...key, page],
    queryFn: ({ signal }) => getStaffAcknowledgements(signal, page),
  });
  return (
    <section className={`${surface} space-y-4`}>
      <h2 className="text-lg font-black">تأكيدات اطلاع الأسرة</h2>
      <p className="text-sm leading-7 text-slate-600">
        تأكيد صريح للاطلاع على إنذار أو رسالة منشورة؛ لا يعني قبول محتوى الإنذار
        أو تنفيذ الإجراء المطلوب.
      </p>
      {records.isPending && <PageSkeleton />}
      {records.isError && <ErrorState error={records.error} />}
      {records.isSuccess &&
        (records.data.items.length ? (
          <div className="max-w-full overflow-x-auto">
            <table className="w-full min-w-[560px] text-right text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th scope="col" className="p-3">
                    الطالب
                  </th>
                  <th scope="col" className="p-3">
                    ولي الأمر
                  </th>
                  <th scope="col" className="p-3">
                    المحتوى
                  </th>
                  <th scope="col" className="p-3">
                    وقت التأكيد
                  </th>
                </tr>
              </thead>
              <tbody>
                {records.data.items.map((item) => (
                  <tr
                    key={`${item.type}-${item.id}`}
                    className="border-b border-slate-100"
                  >
                    <td className="p-3 font-bold">{item.student_name}</td>
                    <td className="p-3">{item.parent_name}</td>
                    <td className="p-3">
                      {item.type === "WARNING" ? "إنذار" : "رسالة المدرسة"} #
                      {item.target_id}
                    </td>
                    <td className="p-3">{dateTime(item.acknowledged_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            title="لا توجد تأكيدات اطلاع مسجلة"
            description="تظهر التأكيدات بعد إجراء ولي الأمر الصريح داخل بوابة الأسرة."
          />
        ))}
      <Pagination
        page={page}
        onChange={setPage}
        hasNext={!!records.data?.next}
        hasPrevious={!!records.data?.previous}
      />
    </section>
  );
}
function ActivationReissue() {
  const [id, setId] = useState("");
  const [proof, setProof] = useState("");
  const [delivery, setDelivery] = useState<"SMS" | "MANUAL">("SMS");
  const action = useMutation({
    mutationFn: () => reissueActivation(Number(id), delivery, proof.trim()),
  });
  return (
    <details className={surface}>
      <summary className="min-h-11 cursor-pointer font-bold">
        إعادة تسليم التفعيل لطلب معتمد
      </summary>
      <form
        className="mt-4 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (Number(id) > 0 && proof.trim()) action.mutate();
        }}
      >
        <TextField
          label="رقم طلب التسجيل المعتمد"
          type="number"
          min="1"
          required
          value={id}
          onChange={(event) => {
            setId(event.target.value);
            action.reset();
          }}
        />
        <SelectField
          label="طريقة إعادة تسليم التفعيل"
          value={delivery}
          onChange={(event) =>
            setDelivery(event.target.value as "SMS" | "MANUAL")
          }
        >
          <option value="SMS">SMS عبر تكامل المدرسة</option>
          <option value="MANUAL">تسليم موثق بعد التحقق الحضوري</option>
        </SelectField>
        <TextareaField
          label="توثيق التحقق الحديث من صاحب الصفة"
          required
          value={proof}
          onChange={(event) => setProof(event.target.value)}
          maxLength={600}
        />
        {action.isError && <ErrorState error={action.error} />}
        {action.isSuccess && (
          <>
            <Alert tone="success" title="تم إصدار تفعيل جديد" />
            <ActivationDeliveryResult status={action.data.delivery_status} />
            {action.data.activation_url && (
              <TextField
                label="رابط التفعيل الجديد (يظهر مرة واحدة)"
                dir="ltr"
                readOnly
                value={action.data.activation_url}
              />
            )}
          </>
        )}
        <Button type="submit" loading={action.isPending}>
          إصدار وتسليم تفعيل جديد
        </Button>
      </form>
    </details>
  );
}
function Registrations() {
  const key = useStaffKey("registrations");
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [review, setReview] = useState<number | null>(null);
  const registrations = useQuery({
    queryKey: [...key, page, status],
    queryFn: ({ signal }) => getRegistrations(signal, page, status),
  });
  return (
    <>
      <div className={surface}>
        <SelectField
          label="حالة طلبات التسجيل"
          value={status}
          onChange={(event) => {
            setStatus(event.target.value);
            setPage(1);
          }}
        >
          <option value="">جميع الحالات</option>
          {Object.entries(REQUEST_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </SelectField>
      </div>
      <ActivationReissue />
      {registrations.isPending && <PageSkeleton />}
      {registrations.isError && <ErrorState error={registrations.error} />}
      {registrations.isSuccess &&
        (registrations.data.results.length ? (
          <div className="space-y-3">
            {registrations.data.results.map((item) => (
              <article className={surface} key={item.id}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-black">{item.name}</h2>
                    <p dir="ltr" className="mt-1 text-sm text-slate-500">
                      {item.mobile_masked ?? item.mobile}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {dateTime(item.created_at)}
                    </p>
                  </div>
                  <Badge tone="neutral">
                    {item.needs_reapproval ? "يلزم إعادة الاعتماد" : (REQUEST_LABELS[item.status] ?? item.status)}
                  </Badge>
                  <Button
                    variant="secondary"
                    onClick={() => setReview(item.id)}
                  >
                    مراجعة الطلب #{item.id}
                  </Button>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <EmptyState
            title="لا توجد طلبات تسجيل"
            description="شارك رابط التسجيل بعد تفعيل استقبال الطلبات."
          />
        ))}
      <Pagination
        page={page}
        onChange={setPage}
        hasNext={!!registrations.data?.next}
        hasPrevious={!!registrations.data?.previous}
      />
      {review !== null && (
        <RegistrationReview id={review} onClose={() => setReview(null)} />
      )}
    </>
  );
}
function RegistrationReview({
  id,
  onClose,
}: {
  id: number;
  onClose: () => void;
}) {
  const me = useMe();
  const canManagePermissions = me.data?.roles.includes("SCHOOL_MANAGER") === true;
  const key = useStaffKey("registrations");
  const custodyKey = useStaffKey("custody-reviews");
  const queryClient = useQueryClient();
  const [decision, setDecision] = useState("APPROVE");
  const [student, setStudent] = useState("");
  const [verification, setVerification] = useState("");
  const [reason, setReason] = useState("");
  const [bound, setBound] = useState(true);
  const [access, setAccess] = useState<GuardianAccess>(defaultGuardianAccess);
  const [delivery, setDelivery] = useState<"SMS" | "MANUAL">("SMS");
  const [error, setError] = useState("");
  const detail = useQuery({
    queryKey: [...key, id],
    queryFn: ({ signal }) => getRegistrationDetail(id, signal),
    retry: false,
  });
  const action = useMutation({
    mutationFn: () =>
      decideRegistration(id, {
        decision,
        ...(student ? { student_id: Number(student) } : {}),
        verification_note: verification.trim(),
        decision_reason: reason.trim(),
        contact_bound: bound,
        delivery,
        ...(decision === "APPROVE" && canManagePermissions ? { access_policy: access } : {}),
      }),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: key });
      if (result.custody_review_id) void queryClient.invalidateQueries({ queryKey: custodyKey });
    },
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (decision === "APPROVE" && (!student || !verification.trim())) {
      setError("اختر الطالب المحدد وسجل التحقق من هوية مقدم الطلب وصفته.");
      return;
    }
    if (decision !== "APPROVE" && !reason.trim()) {
      setError("سجل سبب القرار.");
      return;
    }
    action.mutate();
  }
  return (
    <Modal title={`مراجعة طلب التسجيل #${id}`} onClose={onClose}>
      {detail.isPending && <PageSkeleton />}
      {detail.isError && <ErrorState error={detail.error} />}
      {detail.isSuccess && (
        <form onSubmit={submit} className="space-y-4">
          <p className="font-bold">{detail.data.request.name}</p>
          <p dir="ltr">{detail.data.request.mobile}</p>
          <p className="text-sm text-slate-500">
            {detail.data.student_match?.national_id_masked ??
              "راجع معرف الطالب مع مقدم الطلب"}
          </p>
          {detail.data.request.applicant_note && (
            <Alert title="استكمال مقدم الطلب">
              {detail.data.request.applicant_note}
            </Alert>
          )}
          <ActivationDeliveryHistory records={detail.data.activations ?? []} />
          <SelectField
            label="الطالب الذي تعتمد علاقته"
            value={student}
            onChange={(event) => setStudent(event.target.value)}
          >
            <option value="">اختر طالباً واحداً بصورة صريحة</option>
            {[detail.data.student_match, ...detail.data.sibling_candidates]
              .filter(
                (item, index, all) =>
                  item &&
                  all.findIndex((candidate) => candidate?.id === item.id) ===
                    index,
              )
              .map(
                (item) =>
                  item && (
                    <option value={item.id} key={item.id}>
                      {item.full_name} · {item.grade_name} · {item.section_name}
                    </option>
                  ),
              )}
          </SelectField>
          {!detail.data.student_match && (
            <Alert tone="warning" title="لا يوجد تطابق مؤكد">
              راجع معرف الطالب مع مقدم الطلب قبل الاعتماد.
            </Alert>
          )}
          {detail.data.existing_relations.length > 0 && (
            <Alert title="توجد علاقات سابقة">
              {detail.data.existing_relations.length} علاقة مسجلة؛ راجع عدم
              تعارض الصفة.
            </Alert>
          )}
          <SelectField
            label="قرار المدرسة"
            value={decision}
            onChange={(event) => setDecision(event.target.value)}
          >
            <option value="APPROVE">الموافقة</option>
            <option value="NEEDS_INFO">طلب استكمال</option>
            <option value="REJECT">الرفض</option>
          </SelectField>
          <TextareaField
            label="توثيق التحقق من الهوية والصفة"
            required={decision === "APPROVE"}
            value={verification}
            onChange={(event) => setVerification(event.target.value)}
            maxLength={600}
          />
          <TextareaField
            label="سبب القرار أو المطلوب استكماله"
            required={decision !== "APPROVE"}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={300}
          />
          {decision === "APPROVE" && (
            <>
              {canManagePermissions && <GuardianAccessFields value={access} onChange={setAccess} />}
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={bound}
                  onChange={(event) => setBound(event.target.checked)}
                />
                العلاقة تعتمد رقم التواصل المدرسي الحالي
              </label>
              <SelectField
                label="تسليم التفعيل"
                value={delivery}
                onChange={(event) =>
                  setDelivery(event.target.value as "SMS" | "MANUAL")
                }
              >
                <option value="SMS">SMS عبر تكامل المدرسة</option>
                <option value="MANUAL">تسليم موثق بعد التحقق الحضوري</option>
              </SelectField>
            </>
          )}
          {error && <Alert tone="danger" title={error} />}
          {action.isError && <ErrorState error={action.error} />}
          {action.isSuccess ? (
            <>
              <Alert tone="success" title={action.data.custody_review_id ? "أُحيل الطلب إلى تبويب مراجعة الحضانة للاعتماد الثاني" : "تم حفظ قرار المدرسة"} live />
              <ActivationDeliveryResult status={action.data.delivery_status} />
              {action.data.activation_url && (
                <Alert tone="warning" title="رابط تفعيل شخصي يظهر مرة واحدة">
                  <TextField
                    label="رابط التفعيل"
                    value={action.data.activation_url}
                    readOnly
                    dir="ltr"
                  />
                  <p className="mt-2">
                    سلمه فقط لصاحب الصفة الذي جرى التحقق منه. الحساب الموجود
                    يتطلب دخوله بكلمة مروره.
                  </p>
                  <Button
                    className="mt-2"
                    variant="secondary"
                    onClick={() =>
                      void navigator.clipboard?.writeText(
                        action.data.activation_url ?? "",
                      )
                    }
                  >
                    نسخ رابط التفعيل
                  </Button>
                </Alert>
              )}
            </>
          ) : (
            <Button type="submit" fullWidth loading={action.isPending}>
              حفظ القرار
            </Button>
          )}
        </form>
      )}
    </Modal>
  );
}
const defaultGuardianAccess: GuardianAccess = {
  is_custodian: false,
  can_view: true,
  can_submit: true,
  receive_notifications: true,
  authority_reference: "",
};

function GuardianAccessFields({ value, onChange, requireReference }: {
  value: GuardianAccess;
  onChange: (value: GuardianAccess) => void;
  requireReference?: boolean;
}) {
  return (
    <fieldset className="space-y-2 rounded-xl border border-slate-200 p-3">
      <legend className="px-1 text-sm font-bold">الصفة وصلاحيات البوابة</legend>
      <PermissionCheck label="الحضانة مثبتة لهذا الشخص" checked={value.is_custodian} onChange={(is_custodian) => onChange({ ...value, is_custodian })} />
      <PermissionCheck label="الاطلاع على بيانات الطالب" checked={value.can_view} onChange={(can_view) => onChange({ ...value, can_view, can_submit: can_view && value.can_submit, receive_notifications: can_view && value.receive_notifications })} />
      <PermissionCheck label="تقديم الطلبات وتأكيد الاطلاع" checked={value.can_submit} disabled={!value.can_view} onChange={(can_submit) => onChange({ ...value, can_submit })} />
      <PermissionCheck label="استقبال تنبيهات البوابة" checked={value.receive_notifications} disabled={!value.can_view} onChange={(receive_notifications) => onChange({ ...value, receive_notifications })} />
      <TextField label="مرجع إثبات الصفة أو التخويل" maxLength={150} required={value.is_custodian || requireReference}
        value={value.authority_reference} onChange={(event) => onChange({ ...value, authority_reference: event.target.value })} />
    </fieldset>
  );
}

function PermissionCheck({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }) {
  return <label className="flex min-h-9 items-center gap-2 text-sm"><input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} /> {label}</label>;
}

function Relations({ canManagePermissions }: { canManagePermissions: boolean }) {
  const key = useStaffKey("relations");
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<StaffRelation | null>(null);
  const [permissions, setPermissions] = useState<StaffRelation | null>(null);
  const relations = useQuery({
    queryKey: [...key, page, status, search.trim()],
    queryFn: ({ signal }) => getStaffRelations(signal, page, status, search.trim()),
  });
  return (
    <>
      <div className={`${surface} grid gap-3 sm:grid-cols-2`}>
        <TextField label="بحث باسم الطالب" type="search" value={search} maxLength={150} onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
        <SelectField
          label="حالة العلاقات"
          value={status}
          onChange={(event) => {
            setStatus(event.target.value);
            setPage(1);
          }}
        >
          <option value="">جميع الحالات</option>
          {Object.entries(RELATION_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </SelectField>
      </div>
      {relations.isPending && <PageSkeleton />}
      {relations.isError && <ErrorState error={relations.error} />}
      {relations.isSuccess &&
        (relations.data.results.length ? (
          <div className="space-y-3">
            {relations.data.results.map((relation) => (
              <article key={relation.id} className={surface}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-black">{relation.student_name}</h2>
                    <p className="mt-1 text-sm text-slate-600">
                      {relation.parent_name ?? relation.user_name}{relation.relationship_type ? ` · ${relation.relationship_type}` : ""}{relation.is_custodian ? " · حاضن موثّق" : ""}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      إصدار الاعتماد: {relation.approval_revision}
                    </p>
                    <p className="mt-1 text-xs text-slate-600">
                      {relation.can_view === false ? "عرض البوابة محجوب" : relation.can_submit === false ? "متابعة فقط" : "متابعة وطلبات"}
                      {relation.receive_absence_sms ? " · رسائل الغياب" : ""}{relation.pickup_allowed ? " · مخوّل بالاستلام" : ""}
                    </p>
                  </div>
                  <Badge
                    tone={relation.status === "ACTIVE" ? "success" : "warning"}
                  >
                    {RELATION_LABELS[relation.status]}
                  </Badge>
                  {canManagePermissions && <Button variant="secondary" onClick={() => setPermissions(relation)}>تعديل الصلاحيات</Button>}
                  <Button
                    variant="secondary"
                    onClick={() => setSelected(relation)}
                  >
                    مراجعة العلاقة
                  </Button>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <EmptyState
            title="لا توجد علاقات"
            description="تعتمد العلاقات بعد مراجعة طلبات التسجيل والتفعيل."
          />
        ))}
      <Pagination
        page={page}
        onChange={setPage}
        hasNext={!!relations.data?.next}
        hasPrevious={!!relations.data?.previous}
      />
      {selected && (
        <RelationDecision
          relation={selected}
          onClose={() => setSelected(null)}
        />
      )}
      {permissions && <GuardianPermissionsDialog relation={permissions} onClose={() => setPermissions(null)} />}
    </>
  );
}

function GuardianPermissionsDialog({ relation, onClose }: { relation: StaffRelation; onClose: () => void }) {
  const me = useMe();
  const schoolId = me.data?.active_school?.id ?? 0;
  const key = schoolScopedKey(schoolId, "parents", "relations");
  const queryClient = useQueryClient();
  const [access, setAccess] = useState<GuardianAccess>({
    is_custodian: relation.is_custodian ?? false,
    can_view: relation.can_view ?? true,
    can_submit: relation.can_submit ?? true,
    receive_notifications: relation.receive_notifications ?? true,
    authority_reference: relation.authority_reference ?? "",
  });
  const [sms, setSms] = useState(relation.receive_absence_sms ?? false);
  const [pickup, setPickup] = useState(relation.pickup_allowed ?? false);
  const [manageSms, setManageSms] = useState(relation.sms_managed ?? false);
  const [managePickup, setManagePickup] = useState(relation.pickup_managed ?? false);
  const [formalRestriction, setFormalRestriction] = useState(false);
  const [lastFour, setLastFour] = useState(relation.pickup_id_last4 ?? "");
  const [note, setNote] = useState("");
  const action = useMutation({
    mutationFn: () => updateGuardianPermissions(relation.id, {
      ...access, receive_absence_sms: sms, pickup_allowed: pickup,
      pickup_id_last4: pickup ? lastFour : "", manage_sms: manageSms, manage_pickup: managePickup,
      formal_restriction: formalRestriction,
      verification_note: note.trim(), expected_revision: relation.approval_revision,
    }),
    onSuccess: async (result) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: key }),
        queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "parents", "custody-reviews") }),
        queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "sms", "preview") }),
        queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "gate-student-leaves") }),
        queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "student-leave-pickup", relation.student_id) }),
      ]);
      if (!result.custody_review_id) onClose();
    },
  });
  return (
    <Modal title={`صلاحيات ${relation.parent_name ?? relation.user_name}`} description={relation.student_name} onClose={onClose}>
      {action.data?.custody_review_id ? (
        <Alert tone="success" title="أُحيل التعديل إلى تبويب مراجعة الحضانة للاعتماد الثاني" live />
      ) : (
      <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); action.mutate(); }}>
        <GuardianAccessFields value={access} onChange={setAccess} requireReference={pickup || formalRestriction} />
        <PermissionCheck label="تطبيق قيد رسمي على هذا الطالب فورًا" checked={formalRestriction} onChange={setFormalRestriction} />
        {formalRestriction && <p className="text-xs text-slate-600">تُمنع الصلاحيات المحددة فورًا. يحتاج منح الصلاحيات أو رفع القيد إلى اعتماد موظف آخر.</p>}
        <fieldset className="space-y-2 rounded-xl border border-slate-200 p-3">
          <legend className="px-1 text-sm font-bold">الرسائل والاستلام</legend>
          <PermissionCheck label="تعيين هذا الحساب مستلمًا لرسائل الغياب النصية" checked={sms} disabled={relation.status !== "ACTIVE" && !sms} onChange={setSms} />
          <p className="text-xs text-slate-600">اختيار هذا الحساب ينقل رسائل الغياب النصية إليه من المستلم السابق.</p>
          <PermissionCheck label="حصر الرسائل النصية بمستلم معتمد لهذا الطالب" checked={manageSms || sms} disabled={relation.sms_managed || sms} onChange={setManageSms} />
          <PermissionCheck label="تخويل هذا الشخص باستلام الطالب" checked={pickup} disabled={relation.status !== "ACTIVE" && !pickup} onChange={setPickup} />
          <PermissionCheck label="حصر الاستلام بالمخوّلين لهذا الطالب" checked={managePickup || pickup} disabled={relation.pickup_managed || pickup} onChange={setManagePickup} />
          {pickup && <TextField label="آخر أربعة أرقام من هوية المستلم" required dir="ltr" inputMode="numeric" pattern="[0-9]{4}" maxLength={4}
            value={lastFour} onChange={(event) => setLastFour(toLatinDigits(event.target.value).replace(/\D/g, "").slice(0, 4))} />}
        </fieldset>
        <TextareaField label="نتيجة التحقق وسبب التعديل" value={note} onChange={(event) => setNote(event.target.value)} minLength={10} maxLength={600} required />
        {action.isError && <ErrorState error={action.error} />}
        <Button type="submit" loading={action.isPending}>حفظ الصلاحيات</Button>
      </form>
      )}
    </Modal>
  );
}
function RelationDecision({
  relation,
  onClose,
}: {
  relation: StaffRelation;
  onClose: () => void;
}) {
  const key = useStaffKey("relations");
  const custodyKey = useStaffKey("custody-reviews");
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<RelationStatus>(
    relation.status === "ACTIVE" ? "SUSPENDED_CONTACT_REVIEW" : "ACTIVE",
  );
  const [reason, setReason] = useState("");
  const [proof, setProof] = useState("");
  const action = useMutation({
    mutationFn: () =>
      decideRelation(relation.id, status, reason.trim(), proof.trim()),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: key });
      if (result.custody_review_id) void queryClient.invalidateQueries({ queryKey: custodyKey });
    },
  });
  return (
    <Modal title={`مراجعة علاقة ${relation.student_name}`} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (reason.trim() && (status !== "ACTIVE" || proof.trim()))
            action.mutate();
        }}
      >
        <SelectField
          label="حالة العلاقة الجديدة"
          value={status}
          onChange={(event) => setStatus(event.target.value as RelationStatus)}
        >
          <option value="ACTIVE">إعادة الاعتماد بعد التحقق</option>
          <option value="SUSPENDED_CONTACT_REVIEW">تعليق للمراجعة</option>
          <option value="REVOKED">سحب العلاقة</option>
        </SelectField>
        <TextareaField
          label="سبب القرار"
          required
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
        <TextareaField
          label="توثيق التحقق وإعادة الاعتماد"
          required={status === "ACTIVE"}
          value={proof}
          onChange={(event) => setProof(event.target.value)}
        />
        {action.isError && <ErrorState error={action.error} />}
        {action.isSuccess ? (
          <Alert tone="success" title={action.data.custody_review_id ? "أُحيل القرار إلى تبويب مراجعة الحضانة للاعتماد الثاني" : "تم تحديث العلاقة"} />
        ) : (
          <Button type="submit" loading={action.isPending}>
            حفظ قرار العلاقة
          </Button>
        )}
      </form>
    </Modal>
  );
}
const familyRequestPollInterval = adaptivePollingInterval(30_000);
const requestStages = [
  { value: "PENDING", label: "بانتظار المراجعة", count: "pending" },
  { value: "FOLLOW_UP", label: "بانتظار الاستكمال", count: "follow_up" },
  { value: "CLOSED", label: "الطلبات المنتهية", count: "closed" },
  { value: "ALL", label: "جميع الطلبات", count: "total" },
] as const;
const staffRequestStatusTone = {
  PENDING: "warning",
  NEEDS_INFO: "info",
  APPROVED: "success",
  REJECTED: "danger",
  CANCELLED: "neutral",
} as const;

function StaffRequests({ defaultStage }: { defaultStage: StaffRequestStage }) {
  const key = useStaffKey("requests");
  const [stage, setStage] = useState(defaultStage);
  const [type, setType] = useState<FamilyRequest["type"] | "">("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<FamilyRequest | null>(null);
  const requests = useQuery({
    queryKey: [...key, "list", page, stage, type, search],
    queryFn: ({ signal }) => getStaffRequests(signal, page, { stage, type, search }),
    refetchInterval: familyRequestPollInterval,
    refetchOnWindowFocus: "always",
  });
  const detail = useQuery({
    queryKey: [...key, "detail", selected?.type, selected?.id],
    queryFn: selected ? ({ signal }) => getStaffRequest(selected.type, selected.id, signal) : skipToken,
    refetchInterval: familyRequestPollInterval,
  });
  const items = requests.data?.items ?? [];
  const current = detail.data;
  const changed = Boolean(current && selected && (
    current.updated_at !== selected.updated_at || (
      current.type === "CORRECTION" && selected.type === "CORRECTION"
      && current.session_updated_at !== selected.session_updated_at
    )
  ));

  async function refreshSelected() {
    const { data: latest, isSuccess } = await detail.refetch();
    if (isSuccess && latest) {
      setSelected((open) => open?.type === latest.type && open.id === latest.id ? latest : open);
    }
  }

  const emptyTitle = search || type ? "لا توجد طلبات أسرة مطابقة"
    : stage === "PENDING" ? "لا توجد طلبات بانتظار المراجعة"
    : stage === "FOLLOW_UP" ? "لا توجد طلبات بانتظار الاستكمال"
    : stage === "CLOSED" ? "لا توجد طلبات منتهية" : "لا توجد طلبات أسرة";

  return (
    <>
      <section className={`${surface} space-y-4`} aria-labelledby="staff-family-requests">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="staff-family-requests" className="text-lg font-black text-slate-900">متابعة طلبات الأسرة</h2>
          <Button variant="secondary" size="sm" loading={requests.isFetching}
            loadingLabel="جارٍ تحديث الطلبات…" onClick={() => void requests.refetch()}>
            <RefreshCw aria-hidden size={16} /> تحديث الطلبات
          </Button>
        </div>
        <div role="group" aria-label="مرحلة الطلب" className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          {requestStages.map(({ value, label, count }) => (
            <Button key={value} variant={stage === value ? "primary" : "secondary"}
              className="min-w-0 flex-wrap" aria-pressed={stage === value}
              onClick={() => { setStage(value); setPage(1); }}>
              {label}
              {requests.data?.summary && (
                <bdi className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-800">
                  {requests.data.summary[count].toLocaleString("ar-SA")}
                </bdi>
              )}
            </Button>
          ))}
        </div>
        <form className="grid items-end gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto]"
          onSubmit={(event) => {
            event.preventDefault();
            setSearch(toLatinDigits(searchInput.trim()));
            setPage(1);
          }}>
          <TextField label="البحث في الطلبات" type="search" placeholder="اسم الطالب أو رقمه أو رقم الطلب"
            maxLength={100} value={searchInput} onChange={(event) => setSearchInput(event.target.value)} />
          <SelectField label="نوع الطلب" value={type} onChange={(event) => {
            const value = event.target.value;
            setType(value === "EXCUSE" || value === "CORRECTION" ? value : "");
            setPage(1);
          }}>
            <option value="">جميع الأنواع</option>
            <option value="EXCUSE">أعذار الغياب</option>
            <option value="CORRECTION">مراجعة الحضور</option>
          </SelectField>
          <Button type="submit" variant="secondary"><Search aria-hidden size={16} /> بحث</Button>
        </form>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {typeof requests.data?.count === "number" && (
            <p role="status" className="text-sm text-slate-600">الطلبات المطابقة <strong>{requests.data.count.toLocaleString("ar-SA")}</strong></p>
          )}
          {(search || searchInput || type) && (
            <Button variant="ghost" size="sm" onClick={() => { setSearchInput(""); setSearch(""); setType(""); setPage(1); }}>
              مسح البحث والتصفية
            </Button>
          )}
        </div>
      </section>
      {requests.isPending && <PageSkeleton />}
      {requests.isError && <ErrorState error={requests.error} />}
      {requests.isSuccess &&
        (items.length ? (
          <div className="space-y-3">
            {items.map((request) => (
              <article
                className={surface}
                key={`${request.type}-${request.id}`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <h3 className="break-words text-base font-black text-slate-950">
                      {request.type === "EXCUSE" ? "عذر" : "مراجعة حضور"} <bdi>#{request.id}</bdi>
                      {request.student_name && ` · ${request.student_name}`}
                    </h3>
                    <p className="text-xs text-slate-600">قُدِّم <time dateTime={request.created_at}>{dateTime(request.created_at)}</time></p>
                    <div className="flex flex-wrap gap-1.5">
                      {request.type === "EXCUSE" && request.attachment_pending
                        ? <Badge tone="info">بانتظار المرفق</Badge>
                        : <Badge tone={staffRequestStatusTone[request.status]}>{REQUEST_LABELS[request.status]}</Badge>}
                      {request.is_own_request && request.status === "PENDING" && (
                        <Badge tone="warning">يحتاج مراجعًا آخر</Badge>
                      )}
                    </div>
                  </div>
                  <Button
                    variant="secondary"
                    onClick={() => setSelected(request)}
                  >
                    {canDecideFamilyRequest(request) ? "مراجعة طلب الأسرة" : "عرض طلب الأسرة"}
                    <ArrowLeft aria-hidden size={16} />
                  </Button>
                </div>
                <p className="mt-3 text-sm text-slate-700">
                  {request.type === "EXCUSE"
                    ? `${REASON_LABELS[request.reason_type]} · ${request.targets.map((target) => displayDate(target.attendance_date)).join("، ")}`
                    : `${displayDate(request.attendance_date)} · الحصة ${request.period_sequence}`}
                </p>
                <p className="mt-1 line-clamp-2 whitespace-pre-wrap break-words text-sm leading-7">
                  {request.type === "EXCUSE" ? request.notes : request.reason}
                </p>
                {request.reviewed_at && (
                  <p className="mt-2 text-xs text-slate-600">
                    آخر مراجعة <time dateTime={request.reviewed_at}>{dateTime(request.reviewed_at)}</time>
                  </p>
                )}
              </article>
            ))}
          </div>
        ) : (
          <EmptyState title={emptyTitle} description={search || type
            ? "جرّب البحث باسم الطالب أو رقم الطلب، أو اختر نوعًا آخر."
            : stage === "PENDING" ? "يمكنك متابعة الطلبات التي تنتظر مرفقًا أو ردًا في «بانتظار الاستكمال»."
            : undefined} />
        ))}
      <Pagination
        page={page}
        onChange={setPage}
        hasNext={!!requests.data?.next}
        hasPrevious={page > 1}
      />
      {selected && (
        <FamilyDecision key={`${selected.type}:${selected.id}:${selected.updated_at}`}
          request={selected}
          changed={changed}
          detailError={detail.isError ? detail.error : null}
          refreshing={detail.isFetching}
          onRefresh={() => void refreshSelected()}
          onClose={() => setSelected(null)} />
      )}
    </>
  );
}

function canDecideFamilyRequest(request: FamilyRequest) {
  return ["PENDING", "NEEDS_INFO"].includes(request.status)
    && !request.is_own_request
    && !(request.type === "EXCUSE" && request.attachment_pending);
}

function FamilyDecision({
  request,
  changed,
  detailError,
  refreshing,
  onRefresh,
  onClose,
}: {
  request: FamilyRequest;
  changed: boolean;
  detailError: Error | null;
  refreshing: boolean;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const key = useStaffKey("requests");
  const queryClient = useQueryClient();
  const [decision, setDecision] = useState("");
  const [note, setNote] = useState("");
  const action = useMutation({
    mutationFn: () =>
      decideFamilyRequest(
        request.type,
        request.id,
        decision,
        note.trim(),
        request.type === "EXCUSE"
          ? { expected_request_updated_at: request.updated_at }
          : { expected_updated_at: request.session_updated_at ?? undefined },
      ),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: key }),
  });
  const refreshRequired = changed || detailError !== null || (action.error instanceof ApiError && [
    "PARENT_EXCUSE_REQUEST_CHANGED", "PARENT_EXCUSE_ATTACHMENT_PENDING",
    "PARENT_REQUEST_ALREADY_DECIDED", "ATTENDANCE_SESSION_CHANGED",
  ].includes(action.error.code));
  const canDecide = canDecideFamilyRequest(request) && !refreshRequired;
  const latest = action.data ?? request;
  return (
    <Modal title={`طلب ${request.type === "EXCUSE" ? "العذر" : "مراجعة الحضور"} #${request.id}`} onClose={() => { if (!action.isPending) onClose(); }}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (canDecide && decision && note.trim() && !action.isPending && !action.isSuccess) action.mutate();
        }}
      >
        <dl className="grid gap-3 rounded-xl bg-slate-50 p-3 text-sm sm:grid-cols-2">
          <div><dt className="text-slate-600">الطالب</dt><dd className="font-bold">{request.student_name ?? "—"}</dd></div>
          <div><dt className="text-slate-600">الحالة</dt><dd>{REQUEST_LABELS[latest.status]}</dd></div>
          <div><dt className="text-slate-600">مقدم الطلب</dt><dd>{request.requester_name || "—"}</dd></div>
          <div><dt className="text-slate-600">وقت تقديم الطلب</dt><dd>{dateTime(request.created_at)}</dd></div>
          {latest.reviewed_at && <div><dt className="text-slate-600">آخر مراجعة</dt><dd>{dateTime(latest.reviewed_at)}</dd></div>}
          {request.type === "EXCUSE" && <>
            <div><dt className="text-slate-600">نوع العذر</dt><dd>{REASON_LABELS[request.reason_type]}</dd></div>
            <div className="sm:col-span-2"><dt className="text-slate-600">تاريخ الغياب ونطاق العذر</dt>
              <dd><ul className="mt-1 space-y-1">{request.targets.map((target) => (
                <li key={`${target.attendance_date}:${target.period_sequence}`}>
                  <time dateTime={target.attendance_date}>{displayDate(target.attendance_date, true)}</time> · {target.period_sequence ? `الحصة ${target.period_sequence}` : "اليوم كاملاً"}
                </li>
              ))}</ul></dd>
            </div>
          </>}
          {request.type === "CORRECTION" && (
            <div><dt className="text-slate-600">الحصة المطلوب تصحيحها</dt>
              <dd>{displayDate(request.attendance_date, true)} · الحصة {request.period_sequence}</dd>
            </div>
          )}
        </dl>
        <p className="whitespace-pre-wrap text-sm leading-7">
          {request.type === "EXCUSE" ? request.notes : request.reason}
        </p>
        {request.type === "EXCUSE" && <div className="space-y-2">
          <p className="text-sm font-bold">المرفقات</p>
          {request.attachments.length ? (
            <ul>{request.attachments.map((attachment) => <li key={attachment.id}>
              <a href={staffAttachmentDownloadUrl(request.id, attachment.id)} className="inline-flex min-h-11 items-center break-all font-bold text-teal-800 underline">{attachment.filename}</a>
            </li>)}</ul>
          ) : <p className="text-sm text-slate-600">{request.attachment_pending ? "يتبقى رفع المرفق." : "لا توجد مرفقات."}</p>}
        </div>}
        {latest.decision_note && <Alert title="آخر رد للمدرسة">{latest.decision_note}</Alert>}
        {request.is_own_request && <Alert tone="warning" title={request.type === "EXCUSE" ? "يحتاج العذر إلى مراجع آخر من المدرسة" : "يحتاج طلب المراجعة إلى موظف آخر من المدرسة"} />}
        {request.type === "EXCUSE" && request.attachment_pending && !refreshRequired && (
          <Alert tone="warning" title="الطلب بانتظار اكتمال رفع المرفق" actions={
            <Button variant="secondary" loading={refreshing} onClick={onRefresh}>تحديث حالة المرفق</Button>
          } />
        )}
        {refreshRequired && !action.isSuccess && (
          <Alert tone="warning" title={detailError ? "تعذّر تحديث الطلب" : "تغيّرت حالة الطلب"} actions={
            <Button variant="secondary" loading={refreshing} onClick={onRefresh}>إعادة تحميل الطلب</Button>
          }>{detailError ? "أعد تحميل الطلب للتحقق من حالته." : "راجع النسخة المحدّثة قبل اتخاذ القرار."}</Alert>
        )}
        {action.isSuccess && <Alert tone="success" title="تم حفظ القرار" actions={
          <Button variant="secondary" onClick={onClose}>العودة إلى الطلبات</Button>
        } />}
        {action.isError && !refreshRequired && <ErrorState error={action.error} />}
        {canDecide && !action.isSuccess && <>
        <Alert
          title={
            request.type === "EXCUSE"
              ? "اعتماد العذر يطبق التغطية الإدارية"
              : "قبول التصحيح يستخدم خدمة الحضور الرسمية"
          }
        >
          {request.type === "EXCUSE"
            ? "يبقى الغياب الفعلي محفوظاً."
            : "يسجل النظام الموظف والسبب والتاريخ في سجل التغيير."}
        </Alert>
        <SelectField
          label="قرار الطلب"
          required
          disabled={action.isPending}
          value={decision}
          onChange={(event) => setDecision(event.target.value)}
        >
          <option value="" disabled>اختر القرار</option>
          <option value="APPROVED">الموافقة</option>
          <option value="REJECTED">الرفض</option>
          {request.type === "EXCUSE" && (
            <option value="NEEDS_INFO">طلب استكمال</option>
          )}
        </SelectField>
        <TextareaField
          label="سبب القرار ورد المدرسة"
          required
          disabled={action.isPending}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          maxLength={500}
        />
          <Button type="submit" loading={action.isPending} disabled={!decision || !note.trim()}>
            حفظ قرار الطلب
          </Button>
        </>}
      </form>
    </Modal>
  );
}
function Contacts() {
  const key = useStaffKey("contacts");
  const queryClient = useQueryClient();
  const [reviewPage, setReviewPage] = useState(1);
  const [blockPage, setBlockPage] = useState(1);
  const [changePage, setChangePage] = useState(1);
  const reviews = useQuery({
    queryKey: [...key, "reviews", reviewPage],
    queryFn: ({ signal }) => getContactReviews(signal, reviewPage),
  });
  const blocks = useQuery({
    queryKey: [...key, "blocks", blockPage],
    queryFn: ({ signal }) => getRecipientBlocks(signal, blockPage),
  });
  const changes = useQuery({
    queryKey: [...key, "mobile", changePage],
    queryFn: ({ signal }) => getGlobalMobileChanges(signal, changePage),
  });
  const [selected, setSelected] = useState<{
    kind: "REVIEW" | "BLOCK";
    id: number;
  } | null>(null);
  const [reason, setReason] = useState("");
  const [proof, setProof] = useState("");
  const [verified, setVerified] = useState(false);
  const resolve = useMutation({
    mutationFn: () =>
      selected?.kind === "REVIEW"
        ? resolveContactReview(selected.id, reason.trim(), proof.trim())
        : resolveRecipientBlock(selected?.id ?? 0, reason.trim(), proof.trim()),
    onSuccess: () => {
      setSelected(null);
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
  return (
    <div className="space-y-4">
      <Alert title="مراجعة التواصل مستقلة عن اعتماد العلاقة">
        إنهاء المراجعة لا يعيد صلاحية متابعة الطالب تلقائياً. أعد اعتماد العلاقة
        بعد التحقق من صفة صاحب الحساب.
      </Alert>
      <section className={surface}>
        <h2 className="text-lg font-black">تغييرات نور والتعديلات اليدوية</h2>
        {reviews.isPending && <PageSkeleton />}
        {reviews.isError && <ErrorState error={reviews.error} />}
        {reviews.isSuccess &&
          (reviews.data.results.length ? (
            <ul className="mt-4 space-y-3">
              {reviews.data.results.map((review) => (
                <li
                  key={review.id}
                  className="rounded-xl border border-slate-200 p-4"
                >
                  <h3 className="font-bold">{review.student_name}</h3>
                  <p className="mt-2 text-sm">
                    إصدار التواصل: {review.previous_revision} ←{" "}
                    {review.current_revision}
                  </p>
                  <p className="mt-2 text-sm text-slate-600">{review.reason}</p>
                  <p className="mt-2 text-xs text-slate-500">
                    {dateTime(review.created_at)} · {review.actor_name}
                  </p>
                  {!review.resolved_at && (
                    <Button
                      className="mt-3"
                      variant="secondary"
                      onClick={() => {
                        setSelected({ kind: "REVIEW", id: review.id });
                        setReason("");
                        setProof("");
                        setVerified(false);
                      }}
                    >
                      إنهاء المراجعة بعد التحقق
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm text-slate-500">
              لا توجد تغييرات تحتاج مراجعة.
            </p>
          ))}
        <Pagination
          page={reviewPage}
          onChange={setReviewPage}
          hasNext={!!reviews.data?.next}
          hasPrevious={!!reviews.data?.previous}
        />
      </section>
      <ContactEditor
        onSaved={() => void queryClient.invalidateQueries({ queryKey: key })}
      />
      <section className={surface}>
        <h2 className="text-lg font-black">
          الأرقام المحظورة لتعارض موثوقية المستلم
        </h2>
        {blocks.isError && <ErrorState error={blocks.error} />}
        {blocks.data?.results.map((block) => (
          <article
            className="mt-3 rounded-xl border border-slate-200 p-4"
            key={block.id}
          >
            <p className="font-bold">
              {block.student_name ?? `الطالب #${block.student_id}`}
            </p>
            <p dir="ltr" className="mt-1 text-sm">
              {block.mobile_masked}
            </p>
            <p className="mt-1 text-sm text-slate-600">{block.reason}</p>
            {!block.resolved_at && (
              <Button
                className="mt-3"
                variant="secondary"
                onClick={() => {
                  setSelected({ kind: "BLOCK", id: block.id });
                  setReason("");
                  setProof("");
                  setVerified(false);
                }}
              >
                إنهاء تعارض الرقم
              </Button>
            )}
          </article>
        ))}
        <Pagination
          page={blockPage}
          onChange={setBlockPage}
          hasNext={!!blocks.data?.next}
          hasPrevious={!!blocks.data?.previous}
        />
      </section>
      <section className={surface}>
        <h2 className="text-lg font-black">طلبات تغيير جوال الدخول العالمي</h2>
        <p className="mt-2 text-sm leading-7 text-slate-600">
          هذه طلبات مراجعة موثقة؛ لا تغير رقم الحساب العالمي آلياً.
        </p>
        {changes.isError && <ErrorState error={changes.error} />}
        {changes.data?.results.map((change) => (
          <article
            key={change.id}
            className="mt-3 rounded-xl border border-slate-200 p-4"
          >
            <p className="font-bold">طلب #{change.id} · قيد المراجعة</p>
            <p dir="ltr" className="mt-1">
              {change.new_mobile_masked}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {dateTime(change.created_at)}
            </p>
          </article>
        ))}
        <Pagination
          page={changePage}
          onChange={setChangePage}
          hasNext={!!changes.data?.next}
          hasPrevious={!!changes.data?.previous}
        />
      </section>
      {selected && (
        <Modal title="إغلاق مراجعة التواصل" onClose={() => setSelected(null)}>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (verified && reason.trim() && proof.trim()) resolve.mutate();
            }}
          >
            <TextareaField
              label="سبب إغلاق المراجعة"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              required
            />
            <TextareaField
              label="توثيق التحقق من الهوية والصفة"
              value={proof}
              onChange={(event) => setProof(event.target.value)}
              required
            />
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={verified}
                onChange={(event) => setVerified(event.target.checked)}
                required
              />
              تحققت من صاحب الصفة والرقم المتأثر
            </label>
            {resolve.isError && <ErrorState error={resolve.error} />}
            <Button
              type="submit"
              loading={resolve.isPending}
              disabled={!verified}
            >
              حفظ إنهاء المراجعة
            </Button>
          </form>
        </Modal>
      )}
    </div>
  );
}
function ContactEditor({ onSaved }: { onSaved: () => void }) {
  const [kind, setKind] = useState("CONTACT");
  const [student, setStudent] = useState("");
  const [relation, setRelation] = useState("");
  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  const [reason, setReason] = useState("");
  const [proof, setProof] = useState("");
  const [verified, setVerified] = useState(false);
  const [error, setError] = useState("");
  const action = useMutation({
    mutationFn: () =>
      kind === "CONTACT"
        ? updateParentContact(
            Number(student),
            mobile.trim() ? (toCanonicalMobile(mobile) ?? "") : "",
            name.trim(),
            reason.trim(),
            proof.trim(),
          )
        : kind === "BLOCK"
          ? blockRecipient(
              Number(student),
              toCanonicalMobile(mobile) ?? "",
              reason.trim(),
              proof.trim(),
            )
          : requestGlobalMobileChange(
              Number(student),
              Number(relation),
              toCanonicalMobile(mobile) ?? "",
              reason.trim(),
              proof.trim(),
            ),
    onSuccess: onSaved,
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (
      Number(student) < 1 ||
      !reason.trim() ||
      !proof.trim() ||
      !verified ||
      (mobile.trim() && !toCanonicalMobile(mobile)) ||
      (kind !== "CONTACT" && !mobile.trim()) ||
      (kind === "GLOBAL" && Number(relation) < 1)
    ) {
      setError("أكمل الطالب والجوال الصحيح وسبب الإجراء وتوثيق التحقق.");
      return;
    }
    action.mutate();
  }
  return (
    <details className={surface}>
      <summary className="min-h-11 cursor-pointer font-black">
        تحديث التواصل أو تسجيل إجراء موثق
      </summary>
      <form className="mt-4 space-y-4" onSubmit={submit} noValidate>
        <SelectField
          label="نوع إجراء التواصل"
          value={kind}
          onChange={(event) => {
            setKind(event.target.value);
            action.reset();
          }}
        >
          <option value="CONTACT">تحديث رقم التواصل المدرسي</option>
          <option value="BLOCK">حظر رقم ثبت تعارض موثوقيته لهذا الطالب</option>
          <option value="GLOBAL">طلب مراجعة تغيير جوال الدخول العالمي</option>
        </SelectField>
        <div className={fieldGrid}>
          <TextField
            label="رقم سجل الطالب"
            type="number"
            min="1"
            required
            value={student}
            onChange={(event) => setStudent(event.target.value)}
          />
          {kind === "GLOBAL" && (
            <TextField
              label="رقم علاقة الحساب بالطالب"
              type="number"
              min="1"
              required
              value={relation}
              onChange={(event) => setRelation(event.target.value)}
            />
          )}
          {kind === "CONTACT" && (
            <TextField
              label="اسم ولي الأمر في سجل التواصل"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </div>
        <TextField
          label={
            kind === "GLOBAL" ? "جوال الدخول الجديد المطلوب" : "رقم التواصل"
          }
          type="tel"
          dir="ltr"
          required={kind !== "CONTACT"}
          description={
            kind === "CONTACT"
              ? "ترك الرقم فارغاً يعني طلب مسح رقم التواصل الحالي صراحة."
              : undefined
          }
          value={mobile}
          onChange={(event) => setMobile(event.target.value)}
        />
        <TextareaField
          label="سبب إجراء التواصل"
          required
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
        <TextareaField
          label="توثيق التحقق"
          required
          value={proof}
          onChange={(event) => setProof(event.target.value)}
        />
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={verified}
            onChange={(event) => setVerified(event.target.checked)}
          />
          تحققت من الهوية والصفة حضوريّاً وفق إجراء المدرسة
        </label>
        {error && <Alert tone="danger" title={error} />}
        {action.isError && <ErrorState error={action.error} />}
        {action.isSuccess && (
          <Alert
            tone="success"
            title={
              kind === "GLOBAL"
                ? "تم حفظ طلب المراجعة دون تغيير الحساب"
                : "تم حفظ الإجراء"
            }
          />
        )}
        <Button type="submit" loading={action.isPending}>
          حفظ إجراء التواصل
        </Button>
      </form>
    </details>
  );
}
function PublicationEditor({ counselorOnly }: { counselorOnly: boolean }) {
  const key = useStaffKey("publications");
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [student, setStudent] = useState("");
  const [caseId, setCaseId] = useState("");
  const [document, setDocument] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [required, setRequired] = useState("");
  const [due, setDue] = useState("");
  const [error, setError] = useState("");
  const [revokeId, setRevokeId] = useState<number | null>(null);
  const [revokeReason, setRevokeReason] = useState("");
  const publications = useQuery({
    queryKey: [...key, page],
    queryFn: ({ signal }) => getStaffPublications(signal, page),
  });
  const publish = useMutation({
    mutationFn: () =>
      publishFamilyContent({
        student_id: Number(student),
        title: title.trim(),
        body: body.trim(),
        required_action: required.trim(),
        ...(caseId ? { case_id: Number(caseId) } : {}),
        ...(document ? { document_id: Number(document) } : {}),
        ...(due ? { due_at: `${due}T23:59:00+03:00` } : {}),
      }),
    onSuccess: () => {
      setTitle("");
      setBody("");
      setRequired("");
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
  const revoke = useMutation({
    mutationFn: () =>
      revokeFamilyPublication(revokeId ?? 0, revokeReason.trim()),
    onSuccess: () => {
      setRevokeId(null);
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (
      Number(student) < 1 ||
      !title.trim() ||
      !body.trim() ||
      (counselorOnly && Number(caseId) < 1)
    ) {
      setError(
        "حدد الطالب واكتب المحتوى المصرح للأسرة، وحدد حالتك المسندة عند النشر بصفة المرشد.",
      );
      return;
    }
    publish.mutate();
  }
  return (
    <div className="space-y-4">
      <section className={surface}>
        <h2 className="text-lg font-black">نشر محتوى محدد للأسرة</h2>
        <p className="mt-2 text-sm leading-7 text-slate-600">
          اكتب ملخصاً مصرحاً بمشاركته. راجع النص دون نسخ الملاحظات الداخلية أو
          بيانات طلاب آخرين.
        </p>
        <form className="mt-5 space-y-4" onSubmit={submit} noValidate>
          <div className={fieldGrid}>
            <TextField
              label="رقم سجل الطالب للنشر"
              type="number"
              min="1"
              required
              value={student}
              onChange={(event) => setStudent(event.target.value)}
            />
            <TextField
              label="رقم الحالة الإرشادية المسندة"
              type="number"
              min="1"
              required={counselorOnly}
              value={caseId}
              onChange={(event) => setCaseId(event.target.value)}
            />
          </div>
          <TextField
            label="عنوان الرسالة للأسرة"
            required
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={180}
          />
          <TextareaField
            label="المحتوى المصرح بنشره"
            required
            value={body}
            onChange={(event) => setBody(event.target.value)}
            maxLength={4000}
          />
          <TextareaField
            label="الإجراء المطلوب من الأسرة (اختياري)"
            value={required}
            onChange={(event) => setRequired(event.target.value)}
            maxLength={500}
          />
          <div className={fieldGrid}>
            <TextField
              label="موعد المتابعة المطلوب (اختياري)"
              type="date"
              value={due}
              onChange={(event) => setDue(event.target.value)}
            />
            <TextField
              label="رقم المستند المصرح (اختياري)"
              type="number"
              min="1"
              value={document}
              onChange={(event) => setDocument(event.target.value)}
            />
          </div>
          {error && <Alert tone="danger" title={error} />}
          {publish.isError && <ErrorState error={publish.error} />}
          {publish.isSuccess && (
            <Alert tone="success" title="تم نشر المحتوى داخل بوابة الأسرة" />
          )}
          <Button type="submit" loading={publish.isPending}>
            نشر المحتوى للأسرة
          </Button>
        </form>
      </section>
      <section className={surface}>
        <h2 className="text-lg font-black">المحتوى الذي يمكنك إدارته</h2>
        {publications.isPending && <PageSkeleton />}
        {publications.isError && <ErrorState error={publications.error} />}
        {publications.data?.items.map((item) => (
          <article
            key={item.id}
            className="mt-4 rounded-xl border border-slate-200 p-4"
          >
            <h3 className="font-bold">{item.title}</h3>
            <p className="mt-2 whitespace-pre-wrap text-sm leading-7">
              {item.body}
            </p>
            <p className="mt-2 text-xs text-slate-500">
              {dateTime(item.published_at)}
            </p>
            <details className="mt-3 rounded-xl bg-slate-50 p-3">
              <summary className="min-h-11 cursor-pointer text-sm font-bold">
                تأكيدات الاطلاع: {item.ack_count ?? 0}
              </summary>
              {!!item.acknowledgements?.length && (
                <ul className="mt-2 space-y-2 text-xs">
                  {item.acknowledgements.map((ack) => (
                    <li key={`${ack.relation_id}-${ack.acknowledged_at}`}>
                      {ack.parent_name} · {dateTime(ack.acknowledged_at)}
                    </li>
                  ))}
                </ul>
              )}
            </details>
            <Button
              className="mt-3"
              variant="secondary"
              onClick={() => {
                setRevokeId(item.id);
                setRevokeReason("");
              }}
            >
              سحب المحتوى المنشور
            </Button>
          </article>
        ))}
        <Pagination
          page={page}
          onChange={setPage}
          hasNext={!!publications.data?.next}
          hasPrevious={!!publications.data?.previous}
        />
      </section>
      {revokeId && (
        <Modal title="سحب محتوى منشور" onClose={() => setRevokeId(null)}>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (revokeReason.trim()) revoke.mutate();
            }}
          >
            <TextareaField
              label="سبب سحب المحتوى"
              required
              value={revokeReason}
              onChange={(event) => setRevokeReason(event.target.value)}
            />
            {revoke.isError && <ErrorState error={revoke.error} />}
            <Button type="submit" variant="danger" loading={revoke.isPending}>
              سحب المحتوى
            </Button>
          </form>
        </Modal>
      )}
    </div>
  );
}
