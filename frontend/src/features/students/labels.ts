import type { SchoolType } from "@/types/auth";

const lifecycle: Record<string, [string, string]> = {
  ACTIVE: ["نشط", "نشطة"],
  GRADUATED: ["متخرج", "متخرجة"],
  TRANSFERRED: ["منتقل", "منتقلة"],
  WITHDRAWN: ["منسحب", "منسحبة"],
  INACTIVE: ["غير نشط", "غير نشطة"],
  ARCHIVED: ["مؤرشف", "مؤرشفة"],
};

const dayLabels: Record<string, [string, string]> = {
  FULL: ["غائب يومًا كاملًا", "غائبة يومًا كاملًا"],
  PARTIAL: ["حاضر — لديه غياب جزئي", "حاضرة — لديها غياب جزئي"],
  NONE: ["حاضر", "حاضرة"],
  UNDETERMINED: ["لم يعتمد تحضير", "لم يعتمد تحضير"],
};

export function studentLifecycleLabel(status: string, schoolType: SchoolType) {
  return lifecycle[status]?.[schoolType === "GIRLS" ? 1 : 0] ?? status;
}

export function studentDayLabel(status: string, schoolType: SchoolType) {
  return dayLabels[status]?.[schoolType === "GIRLS" ? 1 : 0] ?? status;
}

export function studentMarkLabel(status: string, schoolType: SchoolType, fallback = status) {
  if (status === "PRESENT") return schoolType === "GIRLS" ? "حاضرة" : "حاضر";
  if (status === "ABSENT") return schoolType === "GIRLS" ? "غائبة" : "غائب";
  if (status === "NOT_RECORDED") return "لم يعتمد تحضير الحصة";
  return fallback;
}
