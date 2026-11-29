import {
  BarChart3, BellRing, BookOpenCheck, CalendarDays, ClipboardList, CreditCard, DoorOpen,
  FileSpreadsheet, Fingerprint, GraduationCap, HeartHandshake, LayoutDashboard,
  MessageSquareMore, QrCode, RefreshCw, Send, Settings, Sunrise, UsersRound, type LucideIcon,
} from "lucide-react";

import type { SchoolCapability, SchoolRole, SchoolType } from "@/types/auth";
import { studentPluralLabel } from "@/utils/roles";

type Role = SchoolRole;
export type NavigationGroup = "overview" | "students" | "operations" | "management";

export interface NavigationItem {
  to: string;
  label: string;
  roles: Role[];
  capabilities?: SchoolCapability[];
  icon: LucideIcon;
  group: NavigationGroup;
}

const MANAGER_VP: Role[] = ["SCHOOL_MANAGER", "VICE_PRINCIPAL"];
const MANAGER_VP_COUNSELOR: Role[] = [...MANAGER_VP, "COUNSELOR"];
export const MANAGER_TASKS_PATH = "/school/tasks";

const NAVIGATION: NavigationItem[] = [
  { to: "/dashboard", label: "لوحة الإدارة", roles: MANAGER_VP, icon: LayoutDashboard, group: "overview" },
  { to: MANAGER_TASKS_PATH, label: "مهام المدرسة", roles: ["SCHOOL_MANAGER"], icon: ClipboardList, group: "overview" },
  { to: "/deputy/tasks", label: "مهام الوكيل", roles: ["VICE_PRINCIPAL"], icon: ClipboardList, group: "overview" },
  { to: "/reports", label: "التقارير", roles: MANAGER_VP_COUNSELOR, icon: FileSpreadsheet, group: "overview" },
  { to: "/workspace", label: "التحضير", roles: ["TEACHER"], icon: BookOpenCheck, group: "overview" },
  { to: "/students", label: "الطلاب", roles: MANAGER_VP_COUNSELOR, icon: GraduationCap, group: "students" },
  { to: "/parent-management", label: "إدارة أولياء الأمور", roles: MANAGER_VP_COUNSELOR, icon: HeartHandshake, group: "students" },
  { to: "/warnings", label: "الإنذارات", roles: MANAGER_VP, icon: BellRing, group: "students" },
  { to: "/excuses", label: "الأعذار", roles: MANAGER_VP_COUNSELOR, icon: BookOpenCheck, group: "students" },
  { to: "/referrals", label: "الإحالات", roles: MANAGER_VP_COUNSELOR, icon: Send, group: "students" },
  { to: "/counselor", label: "الإرشاد", roles: MANAGER_VP_COUNSELOR, icon: HeartHandshake, group: "students" },
  { to: "/teacher/follow-ups", label: "طلبات المتابعة", roles: ["TEACHER"], icon: MessageSquareMore, group: "students" },
  { to: "/referrals/mine", label: "التحويلات", roles: ["TEACHER"], icon: Send, group: "students" },
  { to: "/attendance/monitoring", label: "متابعة التحضير", roles: MANAGER_VP, icon: BookOpenCheck, group: "operations" },
  { to: "/attendance/analytics", label: "الغياب والحضور", roles: MANAGER_VP, icon: BarChart3, group: "operations" },
  { to: "/attendance/absence-messages", label: "رسائل الغياب", roles: MANAGER_VP, icon: MessageSquareMore, group: "operations" },
  { to: "/morning", label: "التأخر الصباحي", roles: MANAGER_VP, capabilities: ["MORNING_ATTENDANCE"], icon: Sunrise, group: "operations" },
  { to: "/student-leaves", label: "الاستئذانات", roles: MANAGER_VP, icon: DoorOpen, group: "operations" },
  { to: "/gate", label: "بوابة المدرسة", roles: [...MANAGER_VP, "GATE_GUARD"], icon: DoorOpen, group: "operations" },
  { to: "/attendance/qr", label: "رموز QR", roles: ["SCHOOL_MANAGER"], icon: QrCode, group: "operations" },
  { to: "/devices", label: "أجهزة الحضور", roles: ["SCHOOL_MANAGER"], icon: Fingerprint, group: "operations" },
  { to: "/devices/roster-sync", label: "مزامنة أجهزة الطلاب", roles: ["SCHOOL_MANAGER"], icon: RefreshCw, group: "operations" },
  { to: "/staff", label: "الموظفون", roles: MANAGER_VP, icon: UsersRound, group: "management" },
  { to: "/academic-calendar", label: "التقويم الدراسي", roles: MANAGER_VP_COUNSELOR, icon: CalendarDays, group: "management" },
  { to: "/subscription", label: "الاشتراك", roles: ["SCHOOL_MANAGER"], icon: CreditCard, group: "management" },
  { to: "/settings", label: "الإعدادات", roles: ["SCHOOL_MANAGER"], icon: Settings, group: "management" },
  { to: "/students/inactive", label: "سجل غير النشطين", roles: MANAGER_VP, icon: GraduationCap, group: "students" },
];

export function schoolNavigationLabel(item: NavigationItem, schoolType?: SchoolType) {
  if (item.to === "/students") return studentPluralLabel(schoolType);
  if (item.to === "/students/inactive" && schoolType === "GIRLS") return "سجل غير النشطات";
  if (item.to === "/devices/roster-sync") return `مزامنة أجهزة ${studentPluralLabel(schoolType)}`;
  return item.label;
}

export function schoolNavigation(roles: SchoolRole[], capabilities: SchoolCapability[], parentPortalEnabled: boolean) {
  const deputy = roles.includes("VICE_PRINCIPAL") && !roles.includes("SCHOOL_MANAGER");
  return NAVIGATION.filter((item) => {
    if (item.to === "/parent-management" && !parentPortalEnabled) return false;
    if (item.to === "/deputy/tasks") return deputy;
    return item.roles.some((role) => roles.includes(role)) ||
      (item.capabilities ?? []).some((capability) => capabilities.includes(capability));
  });
}
