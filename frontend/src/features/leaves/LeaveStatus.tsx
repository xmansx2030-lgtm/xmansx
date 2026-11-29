import { CheckCircle2, Clock3, MinusCircle, XCircle } from "lucide-react";

import { Badge } from "@/components/Badge";
import type { GateRelease } from "@/features/gate/api";
import type { LeaveStage } from "@/features/leaves/api";
import { formatGateTimestamp, leaveStageLabels } from "@/features/leaves/presentation";

const appearances = {
  pending: { Icon: Clock3, tone: "warning" },
  released: { Icon: CheckCircle2, tone: "success" },
  unconfirmed: { Icon: MinusCircle, tone: "neutral" },
  cancelled: { Icon: XCircle, tone: "danger" },
} as const;

export function LeaveStatus({ stage }: { stage: LeaveStage }) {
  const { Icon, tone } = appearances[stage];
  return (
    <Badge tone={tone} className="w-fit leading-5">
      <Icon aria-hidden size={14} className="shrink-0" />
      {leaveStageLabels[stage]}
    </Badge>
  );
}

export function LeaveQueueFilter({ stage, label, count, active, onClick }: {
  stage: LeaveStage;
  label?: string;
  count?: number;
  active: boolean;
  onClick: () => void;
}) {
  const { Icon } = appearances[stage];
  return (
    <button type="button" aria-pressed={active} onClick={onClick}
      className={`flex min-h-20 min-w-0 flex-col items-start justify-between gap-2 rounded-xl border px-3 py-2.5 text-start focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 sm:flex-row sm:items-center sm:px-4 ${active ? "border-teal-600 bg-teal-50 text-teal-950 ring-1 ring-teal-600" : "border-slate-200 bg-white text-slate-700 hover:border-teal-300 hover:bg-teal-50/50"}`}>
      <span className="inline-flex items-center gap-1.5 text-xs font-bold leading-5 sm:text-sm">
        <Icon aria-hidden size={17} className="shrink-0" />{label ?? leaveStageLabels[stage]}
      </span>
      <span aria-hidden className="text-2xl font-bold leading-none tabular-nums text-slate-950">{count ?? "—"}</span>
      {count !== undefined && <span className="sr-only">، {count} سجلات</span>}
    </button>
  );
}

export function LeaveExitReceipt({ release }: { release: GateRelease }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-xl bg-teal-50 px-3 py-2 text-sm text-teal-950">
      <p className="font-bold">سُجّل الخروج <time dateTime={release.released_at}>{formatGateTimestamp(release.released_at)}</time></p>
      <p className="text-xs text-teal-900">بواسطة {release.released_by_name ?? "حارس البوابة"}</p>
    </div>
  );
}
