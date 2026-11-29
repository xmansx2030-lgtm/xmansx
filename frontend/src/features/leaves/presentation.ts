import type { LeaveStage, StudentLeaveRow } from "@/features/leaves/api";
import { schoolLocalDate } from "@/utils/dates";

export const leaveStageLabels: Record<LeaveStage, string> = {
  pending: "بانتظار الخروج",
  released: "خرج من البوابة",
  unconfirmed: "لم يُسجّل الخروج",
  cancelled: "ملغى",
};

const schoolClock = new Intl.DateTimeFormat("ar-SA", {
  timeZone: "Asia/Riyadh",
  hour: "numeric",
  minute: "2-digit",
});

const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";

export function normalizeLastFourInput(value: string) {
  return value.replace(/[٠-٩]/g, (digit) => String(ARABIC_DIGITS.indexOf(digit)))
    .replace(/\D/g, "")
    .slice(0, 4);
}

export function formatLeaveTime(value: string) {
  return formatGateTimestamp(`2000-01-01T${value.slice(0, 5)}:00+03:00`);
}

export function formatGateTimestamp(value: string | number) {
  return schoolClock.format(new Date(value));
}

export function getLeaveStage(
  leave: Pick<StudentLeaveRow, "status" | "gate_release" | "leave_date">,
  today = schoolLocalDate(),
): LeaveStage {
  if (leave.status === "CANCELLED") return "cancelled";
  if (leave.gate_release) return "released";
  return leave.leave_date < today ? "unconfirmed" : "pending";
}
