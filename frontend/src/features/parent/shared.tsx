import { Badge } from "@/components/Badge";
import type { Child, ParentDay } from "@/features/parent/api";

export const RELATION_LABELS: Record<string, string> = {
  ACTIVE: "علاقة معتمدة",
  PENDING: "بانتظار الاعتماد",
  SUSPENDED_CONTACT_REVIEW: "معلقة لمراجعة التواصل",
  REVOKED: "سُحبت الصلاحية",
  REJECTED: "لم تعتمد العلاقة",
  UNAVAILABLE: "المدرسة غير متاحة",
};
export const REQUEST_LABELS: Record<string, string> = {
  PENDING: "بانتظار مراجعة المدرسة",
  NEEDS_INFO: "يحتاج استكمالاً",
  APPROVED: "معتمد",
  ACTIVATED: "تم التفعيل",
  REJECTED: "مرفوض",
  CANCELLED: "ملغى",
};
export function timeOnly(value: string): string {
  return value.includes("T")
    ? new Intl.DateTimeFormat("ar-SA", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Asia/Riyadh",
      }).format(new Date(value))
    : value;
}
export function dateTime(value: string | null | undefined): string {
  return value
    ? new Intl.DateTimeFormat("ar-SA", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Riyadh",
        calendar: "gregory",
      }).format(new Date(value))
    : "لم يسجل بعد";
}
export function todayDate(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}
const dateOptions = {
  day: "numeric",
  month: "long",
  year: "numeric",
  calendar: "gregory",
  timeZone: "UTC",
} as const;
const dateFormat = new Intl.DateTimeFormat("ar-SA", dateOptions);
const weekdayDateFormat = new Intl.DateTimeFormat("ar-SA", { ...dateOptions, weekday: "long" });
export function displayDate(value: string, withWeekday = false): string {
  return (withWeekday ? weekdayDateFormat : dateFormat).format(new Date(`${value}T00:00:00Z`));
}
export function studentClass(student: Child["student"]): string {
  if (!student) return "";
  return [student.grade_name, student.section_name && `الفصل ${student.section_name}`, student.department]
    .filter(Boolean)
    .join(" · ");
}
export function hasNoApprovedAttendance(day: ParentDay): boolean {
  // Timetable coverage does not determine the official daily attendance state.
  return day.submitted_periods === 0 || day.absence_status === "UNDETERMINED";
}
const dayStatuses = {
  FULL: { label: "غائب", tone: "danger" },
  PARTIAL: { label: "حضر بعض الحصص وغاب عن بعضها", tone: "warning" },
  NONE: { label: "حاضر", tone: "success" },
  UNDETERMINED: { label: "لم يُعتمد سجل الحضور لأي حصة بعد", tone: "warning" },
  NO_DATA: { label: "لا توجد بيانات حضور", tone: "neutral" },
} as const;

export function DayBadge({ day }: { day: ParentDay | null }) {
  const status = day && !hasNoApprovedAttendance(day)
    ? day.absence_status
    : day && day.expected_periods > 0 ? "UNDETERMINED" : "NO_DATA";
  const { label, tone } = dayStatuses[status];
  return <Badge tone={tone}>{label}</Badge>;
}

export function AttendanceCounts({ day }: { day: ParentDay }) {
  if (hasNoApprovedAttendance(day)) return null;
  const pending = day.expected_periods - day.submitted_periods;
  return (
    <div className="flex flex-wrap gap-2">
      <Badge tone={day.present_periods > 0 ? "success" : "neutral"}>حصص الحضور {day.present_periods}</Badge>
      <Badge tone={day.absent_periods > 0 ? "danger" : "neutral"}>حصص الغياب {day.absent_periods}</Badge>
      {pending > 0 && <Badge>حصص لم تُعتمد بعد {pending}</Badge>}
    </div>
  );
}

export const fieldGrid = "grid gap-4 sm:grid-cols-2";
export const surface =
  "rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6";
