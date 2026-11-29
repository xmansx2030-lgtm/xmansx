import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardList } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";

import { ensureCsrfCookie } from "@/api/auth";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import { ErrorState } from "@/components/ErrorState";
import { TextareaField } from "@/components/FormField";
import { PageSkeleton } from "@/components/Skeleton";
import { TextField } from "@/components/TextField";
import {
  getRegistrationStatus,
  type RegistrationTrackingStatus,
} from "@/features/parent/api";

const TRACKING_PATH = "/parent/track";
const RECEIPT_PATTERN = /^[A-Za-z0-9_-]{40,128}$/;

export function registrationTrackingPath(receipt: string) {
  return `${TRACKING_PATH}#receipt=${encodeURIComponent(receipt)}`;
}

export function CopyTrackingLink({ receipt }: { receipt: string }) {
  const [copied, setCopied] = useState(false);
  const [showLink, setShowLink] = useState(false);
  const link = new URL(registrationTrackingPath(receipt), window.location.origin).href;
  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setShowLink(true);
    }
  }

  return (
    <>
      <Button variant="secondary" onClick={() => void copy()}>نسخ رابط المتابعة</Button>
      {copied && <p role="status" className="w-full text-sm font-bold text-teal-800">تم نسخ الرابط.</p>}
      {showLink && (
        <TextField className="w-full" label="رابط المتابعة الخاص بك" value={link}
          readOnly dir="ltr" onFocus={(event) => event.currentTarget.select()} />
      )}
    </>
  );
}

export function RegistrationTrackingPage() {
  const { hash } = useLocation();
  const receipt = new URLSearchParams(hash.slice(1)).get("receipt") ?? "";
  return (
    <main className="auth-shell min-h-dvh overflow-x-hidden px-4 py-8 sm:py-12">
      <div className="auth-card mx-auto max-w-xl space-y-5 rounded-3xl p-5 sm:p-9">
        <header>
          <span className="mb-4 grid size-12 place-items-center rounded-2xl bg-teal-50 text-teal-800">
            <ClipboardList aria-hidden />
          </span>
          <h1 className="text-2xl font-black">متابعة طلب تسجيل ولي الأمر</h1>
        </header>
        {RECEIPT_PATTERN.test(receipt)
          ? <TrackingRequest key={receipt} receipt={receipt} />
          : <FindRequest invalidLink={!!hash} />}
      </div>
    </main>
  );
}

function FindRequest({ invalidLink }: { invalidLink: boolean }) {
  const navigate = useNavigate();
  const [receipt, setReceipt] = useState("");
  const [invalid, setInvalid] = useState(false);

  function openRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = receipt.trim();
    if (!RECEIPT_PATTERN.test(code)) {
      setInvalid(true);
      return;
    }
    navigate(registrationTrackingPath(code), { replace: true });
  }

  return (
    <form className="space-y-4" onSubmit={openRequest}>
      {invalidLink && <Alert tone="warning" title="رابط المتابعة غير مكتمل">افتح الرابط الأصلي أو أدخل رمز المتابعة المحفوظ.</Alert>}
      <TextField label="رمز المتابعة" value={receipt} required dir="ltr" autoComplete="off"
        maxLength={128} onChange={(event) => { setReceipt(event.target.value); setInvalid(false); }}
        error={invalid ? "تحقق من رمز المتابعة وأعد المحاولة." : undefined}
        description="تجده في صفحة تأكيد تقديم الطلب." />
      <Button type="submit" fullWidth>عرض حالة الطلب</Button>
    </form>
  );
}

function TrackingRequest({ receipt }: { receipt: string }) {
  const instance = useId();
  const queryClient = useQueryClient();
  const statusKey = ["parent-registration-tracking", instance];
  const [note, setNote] = useState("");
  const status = useQuery({
    queryKey: statusKey,
    queryFn: async ({ signal }) => {
      await ensureCsrfCookie();
      return getRegistrationStatus(receipt, undefined, signal);
    },
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const respond = useMutation({
    mutationFn: async () => {
      await ensureCsrfCookie();
      return getRegistrationStatus(receipt, note.trim());
    },
    onSuccess: async (updated) => {
      setNote("");
      await queryClient.cancelQueries({ queryKey: statusKey });
      queryClient.setQueryData(statusKey, updated);
    },
  });
  const request = status.data;
  const presentation = request ? presentStatus(request) : undefined;

  return (
    <>
      {status.isPending && <PageSkeleton label="جارٍ تحميل حالة الطلب" />}
      {status.isError && <ErrorState error={status.error} />}
      {presentation && (
        <Alert tone={presentation.tone} title={presentation.title} live>{presentation.next}</Alert>
      )}
      {request?.status === "PENDING" && respond.isSuccess && (
        <p role="status" className="text-sm font-bold text-teal-800">أُرسل الاستكمال إلى المدرسة.</p>
      )}
      {request?.status === "NEEDS_INFO" && (
        <form className="space-y-3" onSubmit={(event) => {
          event.preventDefault();
          if (note.trim()) respond.mutate();
        }}>
          <TextareaField label="المعلومات المطلوبة" value={note} required maxLength={600}
            onChange={(event) => setNote(event.target.value)} />
          {respond.isError && <ErrorState error={respond.error} />}
          <Button type="submit" disabled={!note.trim()} loading={respond.isPending} fullWidth>
            إرسال الاستكمال إلى المدرسة
          </Button>
        </form>
      )}
      {request?.status === "ACTIVATED" ? (
        <Link to="/parent" className="inline-flex min-h-11 w-full items-center justify-center rounded-xl bg-teal-700 px-4 py-2 font-bold text-white">
          فتح بوابة ولي الأمر
        </Link>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {!status.isPending && <Button variant="secondary" onClick={() => void status.refetch()}
            loading={status.isFetching} disabled={respond.isPending}>تحديث الحالة</Button>}
          <CopyTrackingLink receipt={receipt} />
        </div>
      )}
    </>
  );
}

function presentStatus(request: RegistrationTrackingStatus): {
  title: string;
  next: string;
  tone: "info" | "success" | "warning";
} {
  switch (request.status) {
    case "NEEDS_INFO":
      return { title: "المدرسة تطلب استكمال الطلب", next: request.message, tone: "warning" };
    case "APPROVED":
      return { title: "وافقت المدرسة على الطلب", next: activationInstructions(request), tone: "success" };
    case "ACTIVATED":
      return { title: "تم تفعيل حسابك وربط الطالب", next: "افتح بوابة ولي الأمر لمتابعة الطالب.", tone: "success" };
    case "REJECTED":
      return { title: "تعذّر اعتماد الطلب", next: request.message, tone: "warning" };
    case "CANCELLED":
      return { title: "أُلغي الطلب", next: "تواصل مع إدارة المدرسة إذا كنت ترغب في استكمال التسجيل.", tone: "warning" };
    default:
      return { title: "طلبك قيد المراجعة", next: "راجع هذه الصفحة لمعرفة قرار المدرسة. إذا طال الانتظار، تواصل مع إدارة المدرسة.", tone: "info" };
  }
}

function activationInstructions(request: RegistrationTrackingStatus): string {
  const phone = request.mobile_last4 ? ` المنتهي بـ ${request.mobile_last4}` : "";
  switch (request.activation_delivery) {
    case "SENT":
      return `أُرسلت رسالة التفعيل إلى جوالك${phone}. افتح الرابط الموجود في الرسالة. إذا لم تصلك، تواصل مع المدرسة.`;
    case "PENDING":
      return "رسالة التفعيل قيد الإرسال. افتح الرابط من صندوق الرسائل عند وصولها، أو حدّث الحالة هنا.";
    case "MANUAL":
      return "تواصل مع إدارة المدرسة لاستلام رابط التفعيل الشخصي بعد التحقق من هويتك.";
    case "WHATSAPP":
      return `تسلّمك المدرسة رابط التفعيل في محادثة خاصة على واتساب على جوالك${phone}. إذا لم يصلك الرابط، تواصل مع المدرسة.`;
    case "FAILED":
      return "تعذّر إرسال رسالة التفعيل. تواصل مع إدارة المدرسة لإعادة تسليم الرابط.";
    case "UNKNOWN":
      return `لم يتأكد إرسال رسالة التفعيل. تحقق من رسائل جوالك${phone}، وتواصل مع المدرسة إذا لم تجدها.`;
    case "EXPIRED":
      return "انتهت صلاحية رابط التفعيل. اطلب رابطًا جديدًا من إدارة المدرسة.";
    default:
      return "رابط التفعيل غير متاح حاليًا. تواصل مع إدارة المدرسة لمعرفة طريقة استلامه.";
  }
}
