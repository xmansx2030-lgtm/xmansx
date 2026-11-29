import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, HeartHandshake, RefreshCw, Search } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ApiError } from "@/api/client";
import { adaptivePollingInterval } from "@/app/polling";
import { CounselorFamilyCases } from "@/features/parent/CounselorFamilyCases";
import { PublicationEditor } from "@/features/parent/PublicationEditor";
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
import { useActiveSchoolType } from "@/features/settings/hooks";
import { studentLabel } from "@/utils/roles";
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
  getStaffRequests,
  getStaffRequest,
  getStaffAcknowledgements,
  reissueActivation,
  requestGlobalMobileChange,
  resolveContactReview,
  resolveRecipientBlock,
  staffAttachmentDownloadUrl,
  updateParentContact,
  updateGuardianPermissions,
  type CustodyReview,
  type GuardianAccess,
  type FamilyRequest,
  type ActivationDeliveryChannel,
  type Registration,
  type RegistrationActivationStage,
  type RegistrationDetail,
  type RelationStatus,
  type StaffRelation,
  type StaffRequestStage,
} from "@/features/parent/api";
import {
  ActivationDeliveryHistory,
  ActivationDeliveryResult,
} from "@/features/parent/ActivationDelivery";
import { ParentSettingsTab } from "@/features/parent/ParentSettingsTab";
import { FamilyInvitationsTab } from "@/features/parent/FamilyInvitationsTab";
import {
  dateTime,
  displayDate,
  fieldGrid,
  RELATION_LABELS,
  REQUEST_LABELS,
  surface,
} from "@/features/parent/shared";

type Tab =
  | "families"
  | "registrations"
  | "relations"
  | "custody"
  | "requests"
  | "contacts"
  | "acknowledgements"
  | "publications"
  | "settings";
const tabLabels: Record<Tab, string> = {
  families: "الأسر والدعوات",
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
  const administrator =
    me.data?.roles.some((role) =>
      ["SCHOOL_MANAGER", "VICE_PRINCIPAL"].includes(role),
    ) ?? false;
  const [params, setParams] = useSearchParams();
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
  if (!me.data?.school_parent_portal_enabled) {
    return <Alert title="بوابة ولي الأمر غير مفعّلة في باقة المدرسة" />;
  }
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
      {tab === "registrations" && <Registrations key={me.data?.active_school?.id} />}
      {tab === "families" && <FamilyInvitationsTab />}
      {tab === "relations" && <Relations canManagePermissions={me.data?.roles.includes("SCHOOL_MANAGER") === true} />}
      {tab === "custody" && <CustodyReviews />}
      {tab === "requests" && <StaffRequests key={me.data?.active_school?.id} defaultStage={deputy ? "PENDING" : "ALL"} />}
      {tab === "contacts" && <Contacts />}
      {tab === "acknowledgements" && <Acknowledgements />}
      {tab === "publications" && (
        <>
          {!administrator && <CounselorFamilyCases />}
          <PublicationEditor counselorOnly={!administrator} canPublish={administrator} />
        </>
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
  const student = studentLabel(me.data?.active_school?.school_type, true);
  const custodyPermissions = {
    is_custodian: "صفة الحاضن",
    can_view: `الاطلاع على بيانات ${student}`,
    can_submit: "تقديم الطلبات",
    receive_notifications: "تنبيهات البوابة",
    receive_absence_sms: "رسائل الغياب النصية",
    pickup_allowed: `استلام ${student}`,
    formal_restriction: "تطبيق القيد الرسمي فورًا",
  } as const;
  const schoolId = me.data?.active_school?.id ?? 0;
  const independent = !!me.data && review.proposed_by_id !== me.data.id;
  const [note, setNote] = useState("");
  const queryClient = useQueryClient();
  const action = useMutation({
    gcTime: 0,
    mutationFn: (approve: boolean) => decideCustodyReview(review.id, approve, note.trim()),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: schoolScopedKey(schoolId, "parents") }),
  });
  return (
    <Modal title={`مراجعة حضانة ${review.student_name}`} description={review.guardian_name}
      onClose={() => { if (!action.isPending) onClose(); }}>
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
            {action.data.activation_url && (
              <ActivationLink url={action.data.activation_url} whatsappMobile={action.data.activation_recipient_mobile} />
            )}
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
  const student = studentLabel(useActiveSchoolType(), true);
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
                    {student}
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
const registrationQueues = {
  REVIEW: "تحتاج قرار المدرسة",
  NEEDS_INFO: "بانتظار ولي الأمر",
  APPROVED: "طلبات معتمدة",
  CUSTODY: "بانتظار الاعتماد الثاني",
  ACTIVATED: "تم التفعيل",
  "": "جميع الطلبات",
};

const applicantRelationships: Record<string, string> = {
  FATHER: "الأب",
  MOTHER: "الأم",
  GUARDIAN: "ولي شرعي",
  OTHER: "صلة أخرى",
};

const deliveryGuidance: Record<RegistrationActivationStage, { label: string; next: string }> = {
  PENDING: { label: "جارٍ إرسال التفعيل", next: "حدّث حالة الطلب للتحقق من نتيجة الإرسال." },
  SENT: { label: "أُرسلت رسالة التفعيل", next: "يفتح ولي الأمر الرابط من الرسالة. تابع اكتمال التفعيل من هذا الطلب." },
  MANUAL: { label: "جاهز للتسليم الموثّق", next: "سلّم رابط التفعيل شخصيًا بعد التحقق. إذا أغلقت الرابط، يمكنك إصدار رابط جديد من الطلب." },
  WHATSAPP: { label: "مجهّز للتسليم عبر واتساب", next: "أرسل الرسالة من محادثة واتساب الخاصة. إذا أغلقت الرابط، يمكنك إصدار رابط جديد من الطلب." },
  FAILED: { label: "تعذّر إرسال التفعيل", next: "راجع رقم الجوال، ثم اختر إعادة التسليم من الطلب." },
  UNKNOWN: { label: "الإرسال غير مؤكد", next: "تحقق مع ولي الأمر من وصول الرسالة قبل إصدار رابط جديد." },
  EXPIRED: { label: "انتهت صلاحية الرابط", next: "أصدر رابطًا جديدًا بعد التحقق من صاحب الطلب." },
  UNAVAILABLE: { label: "رابط التفعيل غير متاح", next: "راجع الطلب قبل إصدار رابط جديد." },
};

function registrationStage(item: Registration, student: string) {
  if (item.awaiting_custody_review) {
    return { label: "بانتظار الاعتماد الثاني", next: "يتابع موظف آخر الحالة من تبويب مراجعة الحضانة.", tone: "violet" } as const;
  }
  if (item.needs_reapproval) {
    return { label: "يلزم إعادة الاعتماد", next: `راجع بيانات ${student} والتغييرات قبل اعتماد الطلب مجددًا.`, tone: "warning" } as const;
  }
  switch (item.status) {
    case "PENDING":
      return { label: "يحتاج قرار المدرسة", next: `تحقق من بيانات ${student} وصفة مقدم الطلب ثم اختر قرار المدرسة.`, tone: "warning" } as const;
    case "NEEDS_INFO":
      return { label: "بانتظار استكمال ولي الأمر", next: "يرسل ولي الأمر المعلومات من رابط متابعة طلبه.", tone: "info" } as const;
    case "APPROVED": {
      const delivery = item.activation_delivery;
      const status = delivery ? deliveryGuidance[delivery] : { label: "بانتظار التفعيل", next: "راجع طريقة تسليم رابط التفعيل من الطلب." };
      return { ...status, tone: (delivery === "SENT" || delivery === "MANUAL" || delivery === "WHATSAPP" || delivery === "PENDING") ? "info" : "warning" } as const;
    }
    case "ACTIVATED":
      return { label: "تم تفعيل الحساب", next: `اكتمل ربط ${student} بحساب ولي الأمر.`, tone: "success" } as const;
    default:
      return { label: REQUEST_LABELS[item.status] ?? item.status, next: item.decision_reason ?? "", tone: "neutral" } as const;
  }
}

function ActivationLink({ url, whatsappMobile }: { url: string; whatsappMobile?: string }) {
  const student = studentLabel(useActiveSchoolType(), true);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const phone = whatsappMobile ? toCanonicalMobile(whatsappMobile) : null;
  const message = `السلام عليكم. وافقت المدرسة على طلب ربط ${student} بحسابك في منصة المواظبة. افتح هذا الرابط الشخصي لإكمال التفعيل:\n${url}`;
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setCopyError(false);
    } catch {
      setCopyError(true);
    }
  }
  return (
    <Alert tone="warning" title="رابط التفعيل الشخصي يظهر مرة واحدة">
      <TextField label="رابط التفعيل" value={url} readOnly dir="ltr"
        onFocus={(event) => event.currentTarget.select()} />
      {phone ? (
        <p className="mt-2">الوجهة <bdi dir="ltr">{phone}</bdi>. راجع الرقم واضغط «إرسال» داخل واتساب.</p>
      ) : (
        <p className="mt-2">انسخ الرابط قبل الإغلاق، وسلّمه فقط لصاحب الطلب بعد التحقق من هويته وصفته.</p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {phone && (
          <a href={`https://wa.me/${phone.slice(1)}?text=${encodeURIComponent(message)}`}
            target="_blank" rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center rounded-xl bg-teal-700 px-4 py-2 text-sm font-bold text-white">
            فتح واتساب لإرسال رابط التفعيل
          </a>
        )}
        <Button variant="secondary" onClick={() => void copyLink()}>نسخ رابط التفعيل</Button>
      </div>
      {copied && <p role="status" className="mt-2 font-bold">تم نسخ رابط التفعيل.</p>}
      {copyError && <p role="status" className="mt-2 font-bold">حدّد الرابط في الحقل وانسخه يدويًا.</p>}
    </Alert>
  );
}

function ActivationChannelSelect({ label, value, onChange, allowWhatsApp }: {
  label: string;
  value: ActivationDeliveryChannel;
  onChange: (value: ActivationDeliveryChannel) => void;
  allowWhatsApp: boolean;
}) {
  return (
    <SelectField label={label} value={value}
      description={allowWhatsApp ? undefined : "يتاح واتساب عند ربط الطلب برقم التواصل المطابق للسجل المدرسي."}
      onChange={(event) => onChange(event.target.value as ActivationDeliveryChannel)}>
      <option value="EMAIL">البريد الإلكتروني — التفعيل وتوثيق البريد</option>
      <option value="SMS">رسالة نصية إلى جوال الطلب</option>
      <option value="WHATSAPP" disabled={!allowWhatsApp}>واتساب إلى رقم التواصل المدرسي</option>
      <option value="MANUAL">تسليم موثّق بعد التحقق الحضوري</option>
    </SelectField>
  );
}
function Registrations() {
  const student = studentLabel(useActiveSchoolType(), true);
  const key = useStaffKey("registrations");
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("REVIEW");
  const [review, setReview] = useState<number | null>(null);
  const registrations = useQuery({
    queryKey: [...key, page, status],
    queryFn: ({ signal }) => getRegistrations(signal, page, status),
  });
  return (
    <>
      <div className={surface + " space-y-4"}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-black text-slate-900">طلبات تسجيل أولياء الأمور</h2>
            <p className="mt-1 text-sm text-slate-600">راجع الطلبات وتابع تسليم رابط التفعيل بعد الموافقة.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link to="?tab=settings" className="inline-flex min-h-11 items-center rounded-xl border border-slate-300 px-4 text-sm font-bold text-teal-800">
              رابط تسجيل المدرسة
            </Link>
            <Button variant="secondary" loading={registrations.isFetching} onClick={() => void registrations.refetch()}>
              <RefreshCw aria-hidden size={16} /> تحديث الطلبات
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="حالة طلبات التسجيل">
          {Object.entries(registrationQueues).map(([value, label]) => (
            <Button key={value} size="sm" aria-pressed={value === status}
              variant={value === status ? "primary" : "secondary"}
              onClick={() => { setStatus(value); setPage(1); }}>
              {label}{value === status && registrations.data ? ` (${registrations.data.count})` : ""}
            </Button>
          ))}
        </div>
      </div>
      {registrations.isPending && <PageSkeleton />}
      {registrations.isError && <ErrorState error={registrations.error} />}
      {registrations.isSuccess &&
        (registrations.data.results.length ? (
          <div className="space-y-3">
            {registrations.data.results.map((item) => {
              const stage = registrationStage(item, student);
              const actionLabel = item.awaiting_custody_review
                ? "عرض الطلب"
                : item.needs_reapproval || item.status === "PENDING"
                  ? "مراجعة الطلب"
                  : item.status === "APPROVED" ? "متابعة التفعيل" : "عرض الطلب";
              return (
                <article className={surface + " grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"} key={item.id}>
                  <div className="min-w-0 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="break-words font-black text-slate-900">{item.name}</h3>
                      <Badge tone={stage.tone} dot>{stage.label}</Badge>
                    </div>
                    <p className="text-xs text-slate-500">
                      <bdi dir="ltr">{item.mobile_masked}</bdi> · {dateTime(item.created_at)}
                    </p>
                    <p className="text-sm leading-6 text-slate-700">{stage.next}</p>
                  </div>
                  <Button variant={actionLabel === "عرض الطلب" ? "secondary" : "primary"} onClick={() => setReview(item.id)}>
                    {actionLabel} #{item.id}
                  </Button>
                </article>
              );
            })}
          </div>
        ) : (
          <EmptyState
            title={status === "REVIEW" ? "لا توجد طلبات تحتاج قرارًا" : "لا توجد طلبات في هذه الحالة"}
            description="يمكنك تغيير الحالة لعرض الطلبات الأخرى."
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
  const girls = me.data?.active_school?.school_type === "GIRLS";
  const matchingStudent = girls ? "الطالبة المطابقة" : "الطالب المطابق";
  const studentLabelText = studentLabel(me.data?.active_school?.school_type, true);
  const custodyKey = useStaffKey("custody-reviews");
  const queryClient = useQueryClient();
  const [decision, setDecision] = useState("APPROVE");
  const [student, setStudent] = useState("");
  const [verification, setVerification] = useState("");
  const [reason, setReason] = useState("");
  const [bound, setBound] = useState(true);
  const [access, setAccess] = useState<GuardianAccess>(defaultGuardianAccess);
  const [delivery, setDelivery] = useState<ActivationDeliveryChannel>("EMAIL");
  const [proof, setProof] = useState("");
  const [reissueDelivery, setReissueDelivery] = useState<ActivationDeliveryChannel>("EMAIL");
  const [error, setError] = useState("");
  const detailKey = [...key, id];
  const detail = useQuery({
    queryKey: detailKey,
    queryFn: ({ signal }) => getRegistrationDetail(id, signal),
    retry: false,
  });
  const request = detail.data?.request;
  const whatsappApprovalAvailable = bound && detail.data?.student_match?.contact_matches === true;
  const whatsappReissueAvailable = request?.whatsapp_available === true;
  const selectedDecision = request?.needs_reapproval ? "APPROVE" : decision;
  const action = useMutation({
    gcTime: 0,
    mutationFn: () =>
      decideRegistration(id, {
        decision: selectedDecision,
        ...(student ? { student_id: Number(student) } : {}),
        verification_note: verification.trim(),
        decision_reason: selectedDecision === "APPROVE" ? "" : reason.trim(),
        contact_bound: bound,
        delivery,
        ...(selectedDecision === "APPROVE" && canManagePermissions ? { access_policy: access } : {}),
      }),
    onSuccess: (result) => {
      queryClient.setQueryData<RegistrationDetail>(detailKey, (current) => current && ({
        ...current,
        request: {
          ...current.request,
          ...result.request,
          awaiting_custody_review: !!result.custody_review_id,
        },
      }));
      void queryClient.invalidateQueries({ queryKey: key });
      if (result.custody_review_id) void queryClient.invalidateQueries({ queryKey: custodyKey });
    },
  });
  const reissue = useMutation({
    gcTime: 0,
    mutationFn: () => reissueActivation(id, reissueDelivery, proof.trim()),
    onSuccess: () => {
      setProof("");
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (selectedDecision === "APPROVE" && (!student || verification.trim().length < 10)) {
      setError(`اختر ${matchingStudent} ووثّق التحقق من الهوية والصفة في 10 أحرف على الأقل.`);
      return;
    }
    if (selectedDecision === "APPROVE" && delivery === "WHATSAPP" && !whatsappApprovalAvailable) {
      setError("اختر طريقة تسليم متاحة أو اربط الطلب برقم التواصل المطابق للسجل المدرسي.");
      return;
    }
    if (selectedDecision === "APPROVE" && bound && detail.data?.student_match?.contact_matches === false) {
      setError("رقم الطلب يختلف عن السجل المدرسي. وثّق التحقق المستقل قبل فك ربط الطلب برقم التواصل المدرسي.");
      return;
    }
    if (selectedDecision !== "APPROVE" && reason.trim().length < 3) {
      setError("اكتب لولي الأمر المطلوب استكماله أو سبب الرفض.");
      return;
    }
    action.mutate();
  }
  const stage = request ? registrationStage(request, studentLabelText) : undefined;
  const reviewable = request && !request.awaiting_custody_review
    && (request.status === "PENDING" || request.status === "NEEDS_INFO" || request.needs_reapproval);
  const canReissue = request?.status === "APPROVED" && !request.needs_reapproval && !request.awaiting_custody_review;
  const deliveryResult = reissue.data ?? action.data;
  const pending = action.isPending || reissue.isPending;
  return (
    <Modal title={`طلب التسجيل #${id}`} onClose={() => { if (!pending) onClose(); }}>
      {detail.isPending && <PageSkeleton />}
      {detail.isError && <ErrorState error={detail.error} />}
      {detail.data && request && stage && (
        <div className="space-y-4">
          <section className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="break-words font-black">{request.name}</h3>
              <Badge tone={stage.tone} dot>{stage.label}</Badge>
              {request.status === "APPROVED" && (
                <Button size="sm" variant="ghost" className="sm:ms-auto"
                  loading={detail.isFetching} disabled={pending}
                  onClick={() => void queryClient.invalidateQueries({ queryKey: key })}>تحديث الحالة</Button>
              )}
            </div>
            <dl className="grid gap-2 text-sm text-slate-600 sm:grid-cols-2">
              <div>
                <dt>جوال مقدم الطلب</dt>
                <dd className="font-bold"><bdi dir="ltr">{request.mobile}</bdi></dd>
              </div>
              <div>
                <dt>صلة القرابة في الطلب</dt>
                <dd className="break-words font-bold">{applicantRelationships[request.relationship_type] ?? request.relationship_type}</dd>
              </div>
            </dl>
            <p className="text-sm leading-6 text-slate-700">{stage.next}</p>
          </section>
          {request.applicant_note && (
            <Alert title="استكمال مقدم الطلب">
              {request.applicant_note}
            </Alert>
          )}
          {request.status === "NEEDS_INFO" && request.decision_reason && (
            <Alert title="المطلوب من ولي الأمر">{request.decision_reason}</Alert>
          )}
          {reviewable && !action.isSuccess && (
            <form onSubmit={submit} className="space-y-4">
              <SelectField label="قرار المدرسة" value={selectedDecision} onChange={(event) => {
                setDecision(event.target.value);
                setError("");
                action.reset();
              }} disabled={pending}>
                <option value="APPROVE">{request.needs_reapproval ? "إعادة الاعتماد" : "الموافقة"}</option>
                {!request.needs_reapproval && <>
                  <option value="NEEDS_INFO">طلب استكمال</option>
                  <option value="REJECT">الرفض</option>
                </>}
              </SelectField>
              {selectedDecision === "APPROVE" ? (
                <>
                  <SelectField label={girls ? "الطالبة التي تعتمد علاقتها" : "الطالب الذي تعتمد علاقته"} value={student}
                    onChange={(event) => setStudent(event.target.value)} required>
                    <option value="">اختر {matchingStudent}</option>
                    {detail.data.student_match && (
                      <option value={detail.data.student_match.id}>{detail.data.student_match.full_name}</option>
                    )}
                  </SelectField>
                  {detail.data.student_match ? (
                    <p className="text-sm text-slate-600">معرّف {studentLabelText} <bdi dir="ltr">{detail.data.student_match.national_id_masked || "—"}</bdi></p>
                  ) : (
                    <Alert tone="warning" title={`تعذّر مطابقة معرّف ${studentLabelText}`}>
                      أرسل طلب استكمال لولي الأمر للتحقق من المعرّف قبل الموافقة.
                    </Alert>
                  )}
                  {detail.data.existing_relations.length > 0 && (
                    <Alert title="توجد علاقات سابقة">تحقق من الصفة والصلاحيات قبل الاعتماد.</Alert>
                  )}
                  <TextareaField label="توثيق التحقق من الهوية والصفة" required
                    value={verification} onChange={(event) => setVerification(event.target.value)} maxLength={600} />
                  <label className="flex min-h-11 items-center gap-2 text-sm">
                    <input type="checkbox" checked={bound} onChange={(event) => setBound(event.target.checked)} />
                    ربط العلاقة برقم التواصل المدرسي الحالي
                  </label>
                  {detail.data.student_match?.contact_matches === false && (
                    <Alert tone="warning" title="جوال الطلب يختلف عن السجل المدرسي">
                      تحقّق من الهوية والصفة بشكل مستقل قبل اختيار المتابعة دون ربط العلاقة برقم التواصل المدرسي.
                    </Alert>
                  )}
                  <ActivationChannelSelect label="تسليم التفعيل" value={delivery}
                    onChange={setDelivery} allowWhatsApp={whatsappApprovalAvailable} />
                  {canManagePermissions && (
                    <details className="rounded-xl border border-slate-200 p-3">
                      <summary className="cursor-pointer font-bold">صلاحيات ولي الأمر والحضانة</summary>
                      <div className="mt-3"><GuardianAccessFields value={access} onChange={setAccess} /></div>
                    </details>
                  )}
                </>
              ) : (
                <TextareaField label={selectedDecision === "NEEDS_INFO" ? "المعلومات المطلوبة من ولي الأمر" : "سبب الرفض الذي سيظهر لولي الأمر"}
                  required value={reason} onChange={(event) => setReason(event.target.value)}
                  maxLength={300} description="تظهر هذه الرسالة في رابط متابعة الطلب." />
              )}
              {error && <Alert tone="danger" title={error} />}
              {action.isError && <ErrorState error={action.error} />}
              <Button type="submit" fullWidth loading={action.isPending}
                disabled={selectedDecision === "APPROVE" && !detail.data.student_match}>
                {selectedDecision === "APPROVE" ? "اعتماد الطلب وتسليم التفعيل" : selectedDecision === "NEEDS_INFO" ? "إرسال طلب الاستكمال" : "رفض الطلب"}
              </Button>
            </form>
          )}
          {action.isSuccess && (
            <Alert tone="success" title={action.data.custody_review_id ? "أُحيل الطلب للاعتماد الثاني" : "تم حفظ قرار المدرسة"} live />
          )}
          {request.status === "APPROVED" && <ActivationDeliveryResult status={deliveryResult?.delivery_status} />}
          {canReissue && deliveryResult?.activation_url && (
            <ActivationLink key={deliveryResult.activation_url} url={deliveryResult.activation_url}
              whatsappMobile={deliveryResult.activation_recipient_mobile} />
          )}
          {canReissue && (
            <details className="rounded-xl border border-slate-200 p-4">
              <summary className="cursor-pointer font-bold">إعادة تسليم رابط التفعيل</summary>
              <form onSubmit={(event) => {
                event.preventDefault();
                if (proof.trim().length >= 10 && (reissueDelivery !== "WHATSAPP" || whatsappReissueAvailable)) {
                  reissue.mutate();
                }
              }} className="mt-3 space-y-3">
                <p className="text-sm text-slate-600">إصدار رابط جديد لهذا الطلب يلغي الرابط السابق.</p>
                <ActivationChannelSelect label="طريقة إعادة تسليم التفعيل" value={reissueDelivery}
                  onChange={setReissueDelivery} allowWhatsApp={whatsappReissueAvailable} />
                <TextareaField label="توثيق التحقق الحديث من صاحب الصفة" value={proof}
                  onChange={(event) => setProof(event.target.value)} required maxLength={600}
                  description="دوّن في 10 أحرف على الأقل كيف تحققت من صاحب الطلب." />
                {reissue.isError && <ErrorState error={reissue.error} />}
                <Button type="submit" loading={reissue.isPending}
                  disabled={proof.trim().length < 10 || (reissueDelivery === "WHATSAPP" && !whatsappReissueAvailable)}>
                  إصدار وتسليم تفعيل جديد
                </Button>
              </form>
            </details>
          )}
          {!!detail.data.activations?.length && (
            <details className="rounded-xl border border-slate-200 p-3">
              <summary className="cursor-pointer font-bold">عرض سجل تسليم التفعيل</summary>
              <div className="mt-3"><ActivationDeliveryHistory records={detail.data.activations} /></div>
            </details>
          )}
        </div>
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
  const studentLabelText = studentLabel(useActiveSchoolType(), true);
  return (
    <fieldset className="space-y-2 rounded-xl border border-slate-200 p-3">
      <legend className="px-1 text-sm font-bold">الصفة وصلاحيات البوابة</legend>
      <PermissionCheck label="الحضانة مثبتة لهذا الشخص" checked={value.is_custodian} onChange={(is_custodian) => onChange({ ...value, is_custodian })} />
      <PermissionCheck label={`الاطلاع على بيانات ${studentLabelText}`} checked={value.can_view} onChange={(can_view) => onChange({ ...value, can_view, can_submit: can_view && value.can_submit, receive_notifications: can_view && value.receive_notifications })} />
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
  const student = studentLabel(useActiveSchoolType(), true);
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
        <TextField label={`بحث باسم ${student}`} type="search" value={search} maxLength={150} onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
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
  const student = studentLabel(me.data?.active_school?.school_type, true);
  const forStudent = me.data?.active_school?.school_type === "GIRLS" ? "لهذه الطالبة" : "لهذا الطالب";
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
        <PermissionCheck label={me.data?.active_school?.school_type === "GIRLS" ? "تطبيق قيد رسمي على هذه الطالبة فورًا" : "تطبيق قيد رسمي على هذا الطالب فورًا"} checked={formalRestriction} onChange={setFormalRestriction} />
        {formalRestriction && <p className="text-xs text-slate-600">تُمنع الصلاحيات المحددة فورًا. يحتاج منح الصلاحيات أو رفع القيد إلى اعتماد موظف آخر.</p>}
        <fieldset className="space-y-2 rounded-xl border border-slate-200 p-3">
          <legend className="px-1 text-sm font-bold">الرسائل والاستلام</legend>
          <PermissionCheck label="تعيين هذا الحساب مستلمًا لرسائل الغياب النصية" checked={sms} disabled={relation.status !== "ACTIVE" && !sms} onChange={setSms} />
          <p className="text-xs text-slate-600">اختيار هذا الحساب ينقل رسائل الغياب النصية إليه من المستلم السابق.</p>
          <PermissionCheck label={`حصر الرسائل النصية بمستلم معتمد ${forStudent}`} checked={manageSms || sms} disabled={relation.sms_managed || sms} onChange={setManageSms} />
          <PermissionCheck label={`تخويل هذا الشخص باستلام ${student}`} checked={pickup} disabled={relation.status !== "ACTIVE" && !pickup} onChange={setPickup} />
          <PermissionCheck label={`حصر الاستلام بالمخوّلين ${forStudent}`} checked={managePickup || pickup} disabled={relation.pickup_managed || pickup} onChange={setManagePickup} />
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
  const student = studentLabel(useActiveSchoolType(), true);
  const key = useStaffKey("requests");
  const [stage, setStage] = useState(defaultStage);
  const [type, setType] = useState<FamilyRequest["type"] | "">("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [params, setParams] = useSearchParams();
  const requestType = params.get("type");
  const id = params.get("request") ?? "";
  const selected: Pick<FamilyRequest, "type" | "id"> | null = (requestType === "EXCUSE" || requestType === "CORRECTION") && /^[1-9]\d*$/.test(id)
    && Number.isSafeInteger(Number(id)) ? { type: requestType, id: Number(id) } : null;
  function closeDecision() {
    const next = new URLSearchParams(params);
    next.delete("type");
    next.delete("request");
    setParams(next, { replace: true });
  }
  const requests = useQuery({
    queryKey: [...key, "list", page, stage, type, search],
    queryFn: ({ signal }) => getStaffRequests(signal, page, { stage, type, search }),
    refetchInterval: familyRequestPollInterval,
    refetchOnWindowFocus: "always",
  });
  const items = requests.data?.items ?? [];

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
          <TextField label="البحث في الطلبات" type="search" placeholder={`اسم ${student} أو الرقم الأكاديمي أو رقم الطلب`}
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
                    onClick={() => setParams({ tab: "requests", type: request.type, request: String(request.id) })}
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
            ? `جرّب البحث باسم ${student} أو رقم الطلب، أو اختر نوعًا آخر.`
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
        <FamilyDecision key={`${selected.type}:${selected.id}`}
          selected={selected}
          onClose={closeDecision} />
      )}
    </>
  );
}

function canDecideFamilyRequest(request: FamilyRequest) {
  return ["PENDING", "NEEDS_INFO"].includes(request.status)
    && !request.is_own_request
    && !(request.type === "EXCUSE" && request.attachment_pending);
}

function FamilyDecision({ selected, onClose }: {
  selected: Pick<FamilyRequest, "type" | "id">;
  onClose: () => void;
}) {
  const key = useStaffKey("requests");
  const detail = useQuery({
    queryKey: [...key, "detail", selected.type, selected.id],
    queryFn: ({ signal }) => getStaffRequest(selected.type, selected.id, signal),
    refetchInterval: familyRequestPollInterval,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: "always",
    retry: false,
  });
  const [reviewVersion, setReviewVersion] = useState(0);
  async function refreshSelected() {
    const { isSuccess } = await detail.refetch();
    if (isSuccess) setReviewVersion((version) => version + 1);
  }

  const decisionPending = useIsMutating({ mutationKey: [...key, "decision", selected.type, selected.id] }) > 0;
  return (
    <Modal title={`طلب الأسرة #${selected.id}`} onClose={() => { if (!decisionPending) onClose(); }}>
      {detail.data ? (
        <FamilyDecisionForm key={reviewVersion} latestRequest={detail.data}
          detailError={detail.isError ? detail.error : null} refreshing={detail.isFetching}
          onRefresh={() => void refreshSelected()} onClose={onClose} />
      ) : detail.isError ? <ErrorState error={detail.error} />
        : <PageSkeleton label="جارٍ تحميل معلومات الطلب الحالية" />}
    </Modal>
  );
}

function FamilyDecisionForm({ latestRequest, detailError, refreshing, onRefresh, onClose }: {
  latestRequest: FamilyRequest;
  detailError: Error | null;
  refreshing: boolean;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const [request] = useState(latestRequest);
  const changed = latestRequest.updated_at !== request.updated_at || (
    latestRequest.type === "CORRECTION" && request.type === "CORRECTION" &&
    latestRequest.session_updated_at !== request.session_updated_at
  );
  const key = useStaffKey("requests");
  const me = useMe();
  const student = studentLabel(useActiveSchoolType(), true);
  const queryClient = useQueryClient();
  const [decision, setDecision] = useState("");
  const [note, setNote] = useState("");
  const action = useMutation({
    mutationKey: [...key, "decision", request.type, request.id],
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
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: key });
      void queryClient.invalidateQueries({ queryKey: schoolScopedKey(me.data?.active_school?.id ?? 0, "dashboard") });
    },
  });
  const refreshRequired = changed || detailError !== null || (action.error instanceof ApiError && [
    "PARENT_EXCUSE_REQUEST_CHANGED", "PARENT_EXCUSE_ATTACHMENT_PENDING",
    "PARENT_REQUEST_ALREADY_DECIDED", "ATTENDANCE_SESSION_CHANGED",
  ].includes(action.error.code));
  const canDecide = canDecideFamilyRequest(request) && !refreshRequired;
  const latest = action.data ?? request;
  return (
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (canDecide && decision && note.trim() && !action.isPending && !action.isSuccess) action.mutate();
        }}
      >
        <dl className="grid gap-3 rounded-xl bg-slate-50 p-3 text-sm sm:grid-cols-2">
          <div><dt className="text-slate-600">{student}</dt><dd className="font-bold">{request.student_name ?? "—"}</dd></div>
          <div><dt className="text-slate-600">الحالة</dt><dd>{REQUEST_LABELS[latest.status]}</dd></div>
          <div><dt className="text-slate-600">مقدم الطلب</dt><dd>{request.requester_name || "—"}</dd></div>
          <div><dt className="text-slate-600">وقت تقديم الطلب</dt><dd>{dateTime(request.created_at)}</dd></div>
          {latest.reviewed_at && <div><dt className="text-slate-600">آخر مراجعة</dt><dd>{dateTime(latest.reviewed_at)}</dd></div>}
          {latest.reviewer_name && <div><dt className="text-slate-600">صاحب القرار السابق</dt><dd>{latest.reviewer_name}</dd></div>}
          {request.type === "EXCUSE" && <>
            <div><dt className="text-slate-600">نوع العذر</dt><dd>{REASON_LABELS[request.reason_type]}</dd></div>
            <div className="sm:col-span-2"><dt className="text-slate-600">تاريخ الغياب ونطاق العذر</dt>
              <dd><ul className="mt-1 space-y-1">{request.targets.map((target) => (
                <li key={`${target.attendance_date}:${target.period_sequence}`}>
                  <time dateTime={target.attendance_date}>{displayDate(target.attendance_date, true)}</time> · {target.period_sequence ? `الحصة ${target.period_sequence}` : "اليوم الدراسي كاملاً"}
                </li>
              ))}</ul></dd>
            </div>
          </>}
          {request.type === "CORRECTION" && (
            <div><dt className="text-slate-600">الحصة المطلوب تصحيحها</dt>
              <dd><time dateTime={request.attendance_date}>{displayDate(request.attendance_date, true)}</time> · الحصة {request.period_sequence}</dd>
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
        {["APPROVED", "REJECTED", "CANCELLED"].includes(request.status) && !action.isSuccess && (
          <Alert title="طلب منتهٍ — للاطلاع فقط">لا يمكن إصدار قرار جديد لهذا الطلب.</Alert>
        )}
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
            : "الموافقة تصحح الغياب إلى حاضر في الحصة المحددة فقط، إذا بقي الغياب قائماً في تحضير معتمد. يسجل النظام الموظف والسبب والتاريخ في سجل التغيير."}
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
  );
}
function Contacts() {
  const student = studentLabel(useActiveSchoolType(), true);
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
        إنهاء المراجعة لا يعيد صلاحية متابعة {student} تلقائياً. أعد اعتماد العلاقة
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
              {block.student_name ?? `${student} #${block.student_id}`}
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
  const schoolType = useActiveSchoolType();
  const studentLabelText = studentLabel(schoolType, true);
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
      setError(`حدّد ${studentLabelText} وأدخل رقم الجوال الصحيح وسبب الإجراء وتوثيق التحقق.`);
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
          <option value="BLOCK">حظر رقم ثبت تعارض موثوقيته {schoolType === "GIRLS" ? "لهذه الطالبة" : "لهذا الطالب"}</option>
          <option value="GLOBAL">طلب مراجعة تغيير جوال الدخول العالمي</option>
        </SelectField>
        <div className={fieldGrid}>
          <TextField
            label={`رقم سجل ${studentLabelText}`}
            type="number"
            min="1"
            required
            value={student}
            onChange={(event) => setStudent(event.target.value)}
          />
          {kind === "GLOBAL" && (
            <TextField
              label={`رقم علاقة الحساب ب${studentLabelText}`}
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
