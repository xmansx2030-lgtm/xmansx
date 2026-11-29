import {
  Bell,
  BookOpenCheck,
  HeartHandshake,
  Home,
  LogOut,
  NotebookPen,
  UserRound,
} from "lucide-react";
import { useEffect } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { Button } from "@/components/Button";
import { useLogout, useMe } from "@/features/auth/useMe";
import { SpaceSwitchButton } from "@/features/parent/SpaceSwitchButton";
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
  const navigate = useNavigate();
  const { pathname } = useLocation();
  useEffect(() => {
    if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: "instant" });
  }, [pathname]);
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
