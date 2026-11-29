import {
  BadgeCheck,
  Building2,
  LockKeyhole,
  LogIn,
  QrCode,
  ShieldCheck,
  UserRoundX,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";

import { ApiError } from "@/api/client";
import { ErrorState } from "@/components/ErrorState";
import { Spinner } from "@/components/Spinner";
import { resolveQr } from "@/features/attendance/api";
import { safeReturnTo, withReturnTo } from "@/features/auth/returnTo";
import { useMe } from "@/features/auth/useMe";
import { roleLabel } from "@/utils/roles";

interface AccessCardProps {
  icon: ReactNode;
  eyebrow: string;
  title: string;
  description: string;
  action?: ReactNode;
}

function AccessCard({ icon, eyebrow, title, description, action }: AccessCardProps) {
  return (
    <main className="grid min-h-dvh place-items-center bg-[var(--color-canvas)] p-4 sm:p-8">
      <section
        className="teacher-panel w-full max-w-lg overflow-hidden"
        data-testid="qr-access-gate"
      >
        <div className="teacher-panel-heading flex items-center gap-3">
            <span className="teacher-heading-icon">
              <QrCode aria-hidden size={23} />
            </span>
            <div>
              <p className="font-bold text-slate-900">منصة المواظبة</p>
              <p className="text-xs text-slate-600">بوابة رمز الفصل</p>
            </div>
        </div>

        <div className="p-5 sm:p-7">
          <div className="mb-4 grid size-12 place-items-center rounded-xl bg-teal-100 text-teal-900">{icon}</div>
          <p className="text-sm font-bold text-teal-800">{eyebrow}</p>
          <h1 className="mt-1 text-2xl font-bold leading-snug text-slate-950">{title}</h1>
          <p className="mt-2 text-sm leading-7 text-slate-700">{description}</p>
          {action && <div className="mt-5">{action}</div>}
        </div>
      </section>
    </main>
  );
}

/**
 * بوابة QR عامة وآمنة: لا تحاول حل الرمز إلا بعد إثبات أن الجلسة لمعلم
 * في مدرسة نشطة. يبقى الخادم هو جهة الإنفاذ النهائية ولا يثق بهذه الواجهة.
 */
export function QrScanPage() {
  const { token = "" } = useParams();
  const navigate = useNavigate();
  const me = useMe();
  const [error, setError] = useState<unknown>(null);
  const requestedToken = useRef<string | null>(null);
  const returnTo = safeReturnTo(`/qr/${token}`);
  const isTeacher = me.isSuccess && me.data.roles.includes("TEACHER");
  const canResolve = Boolean(
    token &&
      me.isSuccess &&
      me.data.active_school &&
      isTeacher &&
      !me.data.must_change_password,
  );

  useEffect(() => {
    if (!canResolve || requestedToken.current === token) return;
    requestedToken.current = token;
    setError(null);
    resolveQr(token)
      .then((section) => {
        navigate(`/attendance/section/${section.id}`, {
          replace: true,
          state: { attendanceSource: "QR" },
        });
      })
      .catch((err: unknown) => setError(err));
  }, [canResolve, token, navigate]);

  if (me.isPending) {
    return (
      <AccessCard
        icon={<LockKeyhole aria-hidden size={30} />}
        eyebrow="تحقق آمن"
        title="جارٍ التحقق من صلاحية الوصول"
        description="لن يتم عرض أي بيانات قبل اكتمال التحقق من الحساب والدور والمدرسة."
        action={
          <div className="flex justify-center">
            <Spinner label="جارٍ التحقق..." />
          </div>
        }
      />
    );
  }

  if (me.isError) {
    const unauthenticated =
      me.error instanceof ApiError &&
      (me.error.status === 401 ||
        me.error.status === 403 ||
        me.error.code === "AUTHENTICATION_REQUIRED");
    if (unauthenticated) {
      return (
        <AccessCard
          icon={<LockKeyhole aria-hidden size={30} />}
          eyebrow="وصول داخلي مقيد"
          title="هذا الرمز مخصص للهيئة التعليمية المصرح لها"
          description="لم يتم عرض أي بيانات مدرسية. سجّل الدخول بحساب الموظف المعتمد، وسيُعاد التحقق من الرمز تلقائيًا."
          action={
            <Link
              to={withReturnTo("/login", returnTo)}
              className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-teal-700 px-5 py-3 text-sm font-black text-white shadow-lg shadow-teal-900/15 transition hover:-translate-y-0.5 hover:bg-teal-800"
            >
              <LogIn aria-hidden size={18} /> دخول الموظفين المصرح لهم
            </Link>
          }
        />
      );
    }
    return (
      <AccessCard
        icon={<ShieldCheck aria-hidden size={30} />}
        eyebrow="تعذر التحقق"
        title="لم نتمكن من التحقق من الصلاحية الآن"
        description="لم يتم عرض أي بيانات. تحقق من اتصالك ثم أعد فتح الرمز."
        action={
          <div className="rounded-xl border border-red-100 bg-red-50 p-3">
            <ErrorState error={me.error} />
          </div>
        }
      />
    );
  }

  if (me.data.must_change_password) {
    return <Navigate to="/change-password" replace />;
  }

  if (me.data.active_school === null) {
    const canChooseSchool = me.data.memberships.length > 0 || me.data.invitations.length > 0;
    return (
      <AccessCard
        icon={
          canChooseSchool ? (
            <Building2 aria-hidden size={30} />
          ) : (
            <UserRoundX aria-hidden size={30} />
          )
        }
        eyebrow="الوصول محمي"
        title={canChooseSchool ? "اختر مدرستك أولًا" : "هذا الحساب غير مرتبط بمدرسة"}
        description={
          canChooseSchool
            ? "اختر المدرسة التي تعمل بها، ثم سيُعاد فحص صلاحيتك للرمز دون كشف بياناته."
            : "لم يتم عرض أي بيانات، ولا يمكن استخدام رمز الفصل دون عضوية مدرسية فعالة."
        }
        action={
          canChooseSchool ? (
            <Link
              to={withReturnTo("/select-school", returnTo)}
              className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-teal-700 px-5 py-3 text-sm font-black text-white shadow-lg shadow-teal-900/15 transition hover:-translate-y-0.5 hover:bg-teal-800"
            >
              <Building2 aria-hidden size={18} /> اختيار المدرسة
            </Link>
          ) : undefined
        }
      />
    );
  }

  if (!isTeacher) {
    return (
      <AccessCard
        icon={<UserRoundX aria-hidden size={30} />}
        eyebrow="صلاحية غير متاحة"
        title="هذا الحساب غير مخول بفتح التحضير"
        description={`رموز الفصول مخصصة ${me.data.active_school.school_type === "GIRLS" ? "للمعلمة" : "للمعلم"} فقط. لم يتم إرسال الرمز للتحقق، ولم يتم عرض أي بيانات طلابية أو مدرسية.`}
        action={
          <Link
            to="/"
            className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-5 py-3 text-sm font-black text-slate-800 transition hover:bg-slate-50"
          >
            العودة إلى المنصة
          </Link>
        }
      />
    );
  }

  return (
    <AccessCard
      icon={
        error == null ? (
          <BadgeCheck aria-hidden size={30} />
        ) : (
          <ShieldCheck aria-hidden size={30} />
        )
      }
      eyebrow={error == null ? "حساب مصرح" : "تعذر فتح الرمز"}
      title={error == null ? "جارٍ فتح الفصل بأمان" : "لم يتم فتح بيانات الفصل"}
      description={
        error == null
          ? `تم التحقق من صفة ${roleLabel("TEACHER", me.data.active_school.school_type)}، ويجري الآن التحقق من الرمز داخل المدرسة النشطة.`
          : "بقيت بيانات الطلاب محمية. قد يكون الرمز قديمًا أو تابعًا لمدرسة أخرى."
      }
      action={
        error == null ? (
          <div className="flex justify-center">
            <Spinner label="جارٍ فتح التحضير..." />
          </div>
        ) : (
          <div className="space-y-3">
            <div className="rounded-xl border border-red-100 bg-red-50 p-3">
              <ErrorState error={error} />
            </div>
            <Link
              to="/workspace"
              className="inline-flex min-h-11 w-full items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-black text-slate-800 transition hover:bg-slate-50"
            >
              العودة للرئيسية واختيار الفصل يدويًا
            </Link>
          </div>
        )
      }
    />
  );
}
