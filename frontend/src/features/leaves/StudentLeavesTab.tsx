import { useQuery } from "@tanstack/react-query";
import { CalendarDays, Clock3, DoorOpen } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { Pagination } from "@/components/Pagination";
import { Spinner } from "@/components/Spinner";
import { schoolScopedKey } from "@/features/auth/useMe";
import { getStudentLeaves } from "@/features/leaves/api";
import { LeaveExitReceipt, LeaveStatus } from "@/features/leaves/LeaveStatus";
import { formatGateTimestamp, formatLeaveTime, getLeaveStage } from "@/features/leaves/presentation";
import { useActiveSchoolId } from "@/features/settings/hooks";

export function StudentLeavesTab({ studentId }: { studentId: number }) {
  const schoolId = useActiveSchoolId();
  const [page, setPage] = useState(1);
  const leaves = useQuery({
    queryKey: schoolScopedKey(schoolId, "student-leaves", "student", studentId, page),
    queryFn: ({ signal }) => getStudentLeaves({ student: studentId, page }, signal),
    enabled: schoolId > 0,
  });

  if (leaves.isPending) return <Spinner label="جارٍ تحميل سجل الاستئذانات..." />;
  if (leaves.isError) return <div className="space-y-2"><ErrorState error={leaves.error} /><Button variant="secondary" onClick={() => void leaves.refetch()}>إعادة تحميل السجل</Button></div>;
  if (leaves.data.count === 0) return <EmptyState icon={DoorOpen} title="لا توجد استئذانات مسجلة" description="تظهر الاستئذانات المعتمدة وتأكيدات الخروج في هذا السجل." />;

  return (
    <div className="space-y-3" data-testid="student-leaves-tab">
      <ul className="space-y-3" aria-label="سجل الاستئذانات">
        {leaves.data.results.map((leave) => (
          <li key={leave.id} className="ds-surface space-y-3 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm text-slate-700">
                <span className="inline-flex items-center gap-1.5"><CalendarDays aria-hidden size={15} />{leave.weekday_label} <time dir="ltr" dateTime={leave.leave_date}>{leave.leave_date}</time></span>
                <span className="inline-flex items-center gap-1.5"><Clock3 aria-hidden size={15} />الوقت المصرّح به <time dateTime={leave.leave_time}>{formatLeaveTime(leave.leave_time)}</time></span>
              </div>
              <LeaveStatus stage={getLeaveStage(leave)} />
            </div>
            <p className="break-words text-sm leading-6 text-slate-800">{leave.reason}</p>
            <p className="break-words text-xs text-slate-600">اعتمده {leave.recorded_by_name ?? "إدارة المدرسة"}</p>
            {leave.gate_release && <LeaveExitReceipt release={leave.gate_release} />}
            {leave.cancellation_reason && <div className="space-y-1 rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-900">
              <p className="break-words font-bold">سبب الإلغاء {leave.cancellation_reason}</p>
              {leave.cancelled_at && <p>{leave.cancelled_by_name ?? "إدارة المدرسة"} · <time dateTime={leave.cancelled_at}>{formatGateTimestamp(leave.cancelled_at)}</time></p>}
            </div>}
          </li>
        ))}
      </ul>
      <Pagination page={page} hasPrevious={Boolean(leaves.data.previous)} hasNext={Boolean(leaves.data.next)} onChange={setPage} />
    </div>
  );
}
