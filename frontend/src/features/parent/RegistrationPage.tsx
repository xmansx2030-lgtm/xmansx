import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { HeartHandshake } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";

import { ensureCsrfCookie } from "@/api/auth";
import { Alert } from "@/components/Alert";
import { Button } from "@/components/Button";
import { ErrorState } from "@/components/ErrorState";
import { SelectField } from "@/components/FormField";
import { TextField } from "@/components/TextField";
import { PageSkeleton } from "@/components/Skeleton";
import { toCanonicalMobile, toLatinDigits } from "@/features/auth/mobile";
import { withReturnTo } from "@/features/auth/returnTo";
import { normalizeRecoveryEmail, recoveryEmailError, RECOVERY_EMAIL_DESCRIPTION } from "@/features/parent/recoveryEmail";
import { useMe } from "@/features/auth/useMe";
import {
  getRegistration,
  parentKey,
  registerParent,
} from "@/features/parent/api";
import { CopyTrackingLink, registrationTrackingPath } from "@/features/parent/RegistrationTrackingPage";

export function RegistrationPage() {
  const me = useMe();
  const queryClient = useQueryClient();
  const { schoolToken = "" } = useParams();
  const school = useQuery({
    queryKey: ["parent-public-school", schoolToken],
    queryFn: ({ signal }) => getRegistration(schoolToken, signal),
    retry: false,
  });
  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState("");
  const [identifier, setIdentifier] = useState("");
  const [relationship, setRelationship] = useState("FATHER");
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState("");
  const submittedMobile = me.data?.mobile ?? mobile;
  const request = useMutation({
    mutationFn: async () => {
      await ensureCsrfCookie();
      return registerParent(schoolToken, {
        name: name.trim(),
        mobile: toCanonicalMobile(submittedMobile) ?? "",
        email: normalizeRecoveryEmail(email),
        student_identifier: toLatinDigits(identifier.trim()),
        relationship_type: relationship,
      });
    },
    onSuccess: (result) => {
      setReceipt(result.receipt_token);
      setName("");
      setMobile("");
      setEmail("");
      setIdentifier("");
      if (me.data) void queryClient.invalidateQueries({ queryKey: parentKey(me.data.id, "registrations") });
    },
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    const invalidEmail = recoveryEmailError(email);
    setEmailError(invalidEmail);
    if (invalidEmail) return;
    if (!name.trim() || !identifier.trim() || !toCanonicalMobile(submittedMobile)) {
      setError("أكمل الاسم ورقم هوية الطالب وأدخل رقم جوال سعودي صحيحاً.");
      return;
    }
    request.mutate();
  }
  return (
    <main className="auth-shell min-h-dvh overflow-x-hidden px-4 py-8 sm:py-12">
      <div className="auth-card mx-auto max-w-xl rounded-3xl p-5 sm:p-9">
        <span className="mb-4 grid size-12 place-items-center rounded-2xl bg-teal-50 text-teal-800">
          <HeartHandshake aria-hidden />
        </span>
        <h1 className="text-2xl font-black">بوابة أولياء الأمور</h1>
        {school.isPending && <PageSkeleton label="جارٍ تحميل بيانات المدرسة" />}
        {school.isError && <ErrorState error={school.error} />}
        {school.isSuccess && (
          <>
            <p className="mt-2 font-bold text-teal-800">
              {school.data.school_name}
            </p>
            <p className="my-4 text-sm leading-7 text-slate-600">
              قدّم طلب متابعة ابنك. تتحقق المدرسة من صفتك قبل اعتماد العلاقة
              وإرسال رابط التفعيل وتوثيق البريد إلى بريدك الإلكتروني.
            </p>
            {!school.data.enabled && (
              <Alert tone="warning" title="التسجيل غير متاح حالياً">
                تواصل مع إدارة المدرسة.
              </Alert>
            )}
            {request.isSuccess ? (
              <div className="space-y-4">
                <Alert
                  tone="success"
                  title="تم استلام طلبك، وستقوم المدرسة بمراجعته."
                  live
                />
                <p className="text-sm leading-6 text-slate-600">
                  احفظ رابط المتابعة الخاص بك. ستجد فيه قرار المدرسة وطريقة استلام التفعيل بعد الموافقة.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Link to={registrationTrackingPath(receipt)}
                    className="inline-flex min-h-11 items-center justify-center rounded-xl bg-teal-700 px-4 py-2 font-bold text-white">
                    متابعة طلبي
                  </Link>
                  <CopyTrackingLink receipt={receipt} />
                </div>
                <details className="space-y-2 rounded-xl border border-slate-200 px-3 py-2">
                  <summary className="cursor-pointer text-sm font-bold text-slate-700">عرض رمز المتابعة</summary>
                  <TextField label="رمز متابعة الطلب" value={receipt} readOnly dir="ltr"
                    onFocus={(event) => event.currentTarget.select()} autoComplete="off" />
                </details>
                <Button variant="ghost" onClick={() => request.reset()}>
                  تقديم طلب آخر
                </Button>
                {me.data && <Link className="parent-link" to="/parent/account?section=add">متابعة طلبات الربط</Link>}
              </div>
            ) : (
              <form onSubmit={submit} className="space-y-4" noValidate>
                <TextField
                  label="اسم ولي الأمر"
                  autoComplete="name"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={150}
                />
                <TextField
                  label="رقم الجوال"
                  type="tel"
                  inputMode="tel"
                  dir="ltr"
                  autoComplete="tel"
                  required
                  value={submittedMobile}
                  readOnly={Boolean(me.data)}
                  onChange={(e) => setMobile(toLatinDigits(e.target.value))}
                  maxLength={20}
                  description={me.data ? "يُربط الطلب بجوال حسابك الحالي." : "تُقبل الأرقام العربية والصيغ 05 أو +966."}
                />
                <TextField
                  label="البريد الإلكتروني"
                  type="email"
                  inputMode="email"
                  dir="ltr"
                  autoComplete="email"
                  required
                  maxLength={254}
                  value={email}
                  error={emailError}
                  description={RECOVERY_EMAIL_DESCRIPTION}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    if (emailError) setEmailError(recoveryEmailError(event.target.value));
                  }}
                />
                <TextField
                  label="رقم هوية الطالب المسجّل لدى المدرسة"
                  required
                  autoComplete="off"
                  value={identifier}
                  onChange={(e) => setIdentifier(toLatinDigits(e.target.value))}
                  maxLength={30}
                  description="الهوية الوطنية أو الإقامة أو الجواز وفق السجل المدرسي."
                />
                <SelectField
                  label="صلة القرابة"
                  value={relationship}
                  onChange={(e) => setRelationship(e.target.value)}
                >
                  <option value="FATHER">الأب</option>
                  <option value="MOTHER">الأم</option>
                  <option value="GUARDIAN">ولي شرعي</option>
                  <option value="OTHER">أخرى</option>
                </SelectField>
                {error && <Alert tone="danger" title={error} />}
                {request.isError && <ErrorState error={request.error} />}
                <Button
                  type="submit"
                  fullWidth
                  loading={request.isPending}
                  disabled={!school.data.enabled}
                >
                  تقديم طلب تسجيل
                </Button>
              </form>
            )}
            {!me.data && <Link
              className="mt-5 inline-flex min-h-11 items-center font-bold text-teal-800"
              to={withReturnTo("/login", `/parent/register/${schoolToken}`)}
            >
              لدي حساب بالفعل
            </Link>}
          </>
        )}
        <section className="mt-6 border-t border-slate-200 pt-5">
          <Link to="/parent/track" className="inline-flex min-h-11 items-center font-bold text-teal-800">
            متابعة طلب سابق
          </Link>
        </section>
      </div>
    </main>
  );
}
