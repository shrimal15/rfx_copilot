import {
  AlertTriangle,
  HelpCircle,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { QuestionnaireGateStatus } from '../types/rfx';

interface QualityGateBadgeProps {
  status: QuestionnaireGateStatus;
  reasons?: string[];
  size?: 'sm' | 'md';
}

export function QualityGateBadge({
  status,
  reasons,
  size = 'md',
}: QualityGateBadgeProps) {
  const tooltip =
    reasons && reasons.length > 0 ? reasons.join('\n') : status;
  const sizeCls =
    size === 'sm'
      ? 'px-2 py-0.5 text-[11px] gap-1'
      : 'px-2.5 py-1 text-xs gap-1.5';
  const iconCls = size === 'sm' ? 'w-3 h-3 shrink-0' : 'w-3.5 h-3.5 shrink-0';

  if (status === 'PASS') {
    return (
      <span
        title={tooltip}
        className={`inline-flex items-center font-semibold bg-emerald-100 text-emerald-900 border border-emerald-200 rounded whitespace-nowrap ${sizeCls}`}
      >
        <ShieldCheck className={iconCls} />
        PASS
      </span>
    );
  }

  if (status === 'PASS WITH WARNINGS') {
    return (
      <span
        title={tooltip}
        className={`inline-flex items-center font-semibold bg-amber-100 text-amber-900 border border-amber-200 rounded whitespace-nowrap ${sizeCls}`}
      >
        <AlertTriangle className={iconCls} />
        PASS WITH WARNINGS
      </span>
    );
  }

  if (status === 'FAIL') {
    return (
      <span
        title={tooltip}
        className={`inline-flex items-center font-semibold bg-red-100 text-red-900 border border-red-200 rounded whitespace-nowrap ${sizeCls}`}
      >
        <ShieldAlert className={iconCls} />
        FAIL
      </span>
    );
  }

  return (
    <span
      title={tooltip}
      className={`inline-flex items-center font-semibold bg-slate-100 text-slate-700 border border-slate-300 rounded whitespace-nowrap ${sizeCls}`}
    >
      <HelpCircle className={iconCls} />
      UNVERIFIED
    </span>
  );
}
