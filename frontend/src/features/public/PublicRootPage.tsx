import { Navigate } from "react-router-dom";

import { useMe } from "@/features/auth/useMe";
import { authenticatedDestination } from "@/features/auth/destination";
import { LandingPage } from "@/features/public/LandingPage";

/** الصفحة العامة تبقى متاحة للزائر، والمسجل يُعاد إلى مساحة عمله بلا وميض تسجيل. */
export function PublicRootPage() {
  const me = useMe();

  if (me.isPending) {
    return (
      <div role="status" aria-label="جارٍ التحقق من الحساب" className="grid min-h-dvh place-items-center bg-[#f7f6ef] px-6 text-[#142e27]">
        <p className="text-sm font-bold">منصة المواظبة</p>
      </div>
    );
  }
  if (me.isSuccess) {
    return <Navigate to={authenticatedDestination(me.data)} replace />;
  }
  return <LandingPage />;
}
