import {
  Bell,
  BookOpenCheck,
  HeartHandshake,
  Home,
  LogOut,
  NotebookPen,
  UserRound,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { Navigate, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { ApiError } from "@/api/client";
import { purgeSensitiveBrowserCaches } from "@/app/cacheSafety";
import { Button } from "@/components/Button";
import { ErrorState } from "@/components/ErrorState";
import { PageSkeleton } from "@/components/Skeleton";
import { useLogout, useMe } from "@/features/auth/useMe";
import { parentKey } from "@/features/parent/api";
import { recoveryEmailKey, useRecoveryEmailStatus } from "@/features/parent/recoveryEmail";
import { SpaceSwitchButton } from "@/features/parent/SpaceSwitchButton";
import { PARENT_IDLE_LOGIN_PATH, useParentIdleSession } from "@/features/parent/useParentIdleSession";
import "./parentPortal.css";

const links = [
  { to: "/parent", label: "أبنائي", Icon: Home },
  { to: "/parent/attendance", label: "المواظبة", Icon: BookOpenCheck },
  { to: "/parent/requests", label: "طلباتي", Icon: NotebookPen },
  { to: "/parent/notifications", label: "التنبيهات", Icon: Bell },
  { to: "/parent/account", label: "حسابي", Icon: UserRound },
];
export function ParentShell() {
  const me = useMe();
  const logout = useLogout();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [idleExpired, setIdleExpired] = useState(false);
  const hasStaffAccess = Boolean(
    me.data?.memberships.length || me.data?.invitations.length || me.data?.is_platform_admin,
  );
  const onSessionExpired = useCallback(() => {
    setIdleExpired(true);
    void (async () => {
      await queryClient.cancelQueries();
      queryClient.clear();
      await purgeSensitiveBrowserCaches({ preserveAttendanceDrafts: hasStaffAccess }).catch(() => undefined);
      navigate(PARENT_IDLE_LOGIN_PATH, { replace: true });
    })();
  }, [navigate, queryClient, hasStaffAccess]);
  const sessionReady = useParentIdleSession(idleExpired ? undefined : me.data?.id, onSessionExpired);
  useEffect(() => {
    if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: "instant" });
  }, [pathname]);
  const recovery = useRecoveryEmailStatus();
  const withheld = recovery.isError || (recovery.isSuccess && !recovery.data.verified);
  useEffect(() => {
    if (withheld) {
      void queryClient.cancelQueries({ queryKey: parentKey(me.data?.id) }).then(() => {
        queryClient.removeQueries({ queryKey: parentKey(me.data?.id) });
      });
      void purgeSensitiveBrowserCaches({ preserveAttendanceDrafts: true });
    }
  }, [withheld, me.data?.id, queryClient]);
  useEffect(() => {
    let redirecting = false;
    return queryClient.getQueryCache().subscribe(({ query }) => {
      if (redirecting || query.queryKey[0] !== "parent" || query.queryKey[1] !== me.data?.id) return;
      const error = query.state.error;
      if (error instanceof ApiError && error.code === "EMAIL_VERIFICATION_REQUIRED") {
        redirecting = true;
        void queryClient.cancelQueries({ queryKey: parentKey(me.data?.id) }).then(() => {
          queryClient.removeQueries({ queryKey: parentKey(me.data?.id) });
        });
        queryClient.removeQueries({ queryKey: recoveryEmailKey(me.data?.id) });
        void purgeSensitiveBrowserCaches({ preserveAttendanceDrafts: true });
        navigate("/parent/recovery-email", { replace: true });
      }
    });
  }, [me.data?.id, navigate, queryClient]);
  if (recovery.isPending || (recovery.data?.verified && !sessionReady)) return <div className="p-5"><PageSkeleton label="جارٍ التحقق من متطلبات بوابة ولي الأمر" /></div>;
  if (recovery.isError) {
    if (recovery.error instanceof ApiError && recovery.error.code === "EMAIL_VERIFICATION_REQUIRED") {
      return <Navigate to="/parent/recovery-email" replace />;
    }
    return <main className="mx-auto max-w-lg space-y-4 p-5"><ErrorState error={recovery.error} /><Button variant="secondary" onClick={() => void recovery.refetch()}>إعادة المحاولة</Button><Button variant="ghost" onClick={() => void logout().then(() => navigate("/login", { replace: true }))}>تسجيل الخروج</Button></main>;
  }
  if (!recovery.data.verified) return <Navigate to="/parent/recovery-email" replace />;
  return (
    <div className="parent-portal" data-testid="parent-shell">
      <a href="#parent-content" className="skip-link">
        الانتقال إلى المحتوى
      </a>
      <header className="parent-topbar">
        <div className="parent-wrap parent-topbar-inner">
          <span className="parent-brand-icon">
            <HeartHandshake aria-hidden size={22} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-black sm:text-base">بوابة ولي الأمر</p>
            <p className="truncate text-xs text-slate-600">{me.data?.name}</p>
          </div>
          {(me.data?.memberships.length ?? 0) > 0 && (
            <SpaceSwitchButton
              destination={
                me.data?.active_school ? "/workspace" : "/select-school"
              }
            >
              مساحة العمل
            </SpaceSwitchButton>
          )}
          <Button
            variant="ghost"
            size="icon"
            aria-label="تسجيل الخروج"
            onClick={() =>
              void logout().then(() => navigate("/login", { replace: true }))
            }
          >
            <LogOut aria-hidden size={19} />
          </Button>
        </div>
      </header>
      <nav
        aria-label="تنقل بوابة ولي الأمر"
        className="parent-nav"
      >
        <div className="parent-wrap parent-nav-inner">
          {links.map(({ to, label, Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === "/parent"}
              className="parent-nav-link"
              data-section-active={to === "/parent" && pathname.startsWith("/parent/children/") ? "" : undefined}
            >
              <Icon aria-hidden size={19} />
              {label}
            </NavLink>
          ))}
        </div>
      </nav>
      <main
        id="parent-content"
        className="parent-wrap parent-main"
        tabIndex={-1}
      >
        <Outlet />
      </main>
    </div>
  );
}
