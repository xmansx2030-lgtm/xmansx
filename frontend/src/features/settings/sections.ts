import { BellRing, CalendarDays, CalendarRange, CheckCircle2, Clock3, HeartHandshake, LayoutGrid, School, Send } from "lucide-react";

export const SCHOOL_SETTINGS_SECTIONS = [
  { key: "info", label: "بيانات المدرسة", description: "الهوية والشعار والبيانات الرسمية", icon: School },
  { key: "calendar", label: "العام الدراسي", description: "الأعوام والفصول الدراسية", icon: CalendarRange },
  { key: "structure", label: "الصفوف والفصول", description: "الهيكل الدراسي وخيارات التسجيل", icon: LayoutGrid },
  { key: "week-days", label: "أيام الدراسة", description: "أيام العمل والجدول المطبق", icon: CalendarDays },
  { key: "bell-schedules", label: "أوقات الحصص", description: "الجداول والحصص اليومية", icon: Clock3 },
  { key: "attendance", label: "سياسات الحضور", description: "التأخر الصباحي والتحضير", icon: CheckCircle2 },
  { key: "warnings", label: "قواعد الإنذارات", description: "حدود إنذارات الغياب والتأخر", icon: BellRing },
  { key: "parents", label: "تسجيل أولياء الأمور", description: "رابط التسجيل ورمز QR ومؤشرات البوابة", icon: HeartHandshake },
  { key: "sms", label: "الرسائل النصية", description: "ربط دريمز أو مسجات للمدرسة", icon: Send },
] as const;

export type SchoolSettingsSection = (typeof SCHOOL_SETTINGS_SECTIONS)[number]["key"];
