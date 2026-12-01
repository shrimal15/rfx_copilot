import type { CellStatus } from '../utils/normalize';

export const CELL_STATUS_META: Record<
  CellStatus,
  { label: string; cell: string; chip: string; description: string }
> = {
  extracted: {
    label: 'Extracted',
    cell: 'bg-white',
    chip: 'bg-slate-100 text-slate-700 border-slate-200',
    description: 'Read directly from the vendor document with high confidence; no conversion needed.',
  },
  converted: {
    label: 'Converted',
    cell: 'bg-sky-50',
    chip: 'bg-sky-50 text-sky-800 border-sky-200',
    description: 'Read with high confidence, then converted by code (unit, GST, currency, discount, slab).',
  },
  inferred: {
    label: 'Inferred',
    cell: 'bg-violet-50',
    chip: 'bg-violet-50 text-violet-800 border-violet-200',
    description: "Derived from a vendor pricing rule or last year's contract (e.g. ₹/kg × spec weight).",
  },
  needs_review: {
    label: 'Needs review',
    cell: 'bg-amber-50',
    chip: 'bg-amber-50 text-amber-800 border-amber-300',
    description: 'Something is uncertain or missing. Check the source before relying on it.',
  },
  confirmed: {
    label: 'Confirmed',
    cell: 'bg-emerald-50',
    chip: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    description: 'Confirmed or overridden by the buyer.',
  },
  not_quoted: {
    label: 'Not quoted',
    cell: 'bg-slate-50',
    chip: 'bg-slate-100 text-slate-500 border-slate-200',
    description: 'The vendor did not quote this line.',
  },
  failed: {
    label: 'Unusable',
    cell: 'bg-red-50',
    chip: 'bg-red-50 text-red-800 border-red-200',
    description: 'Marked unusable by the buyer, or extraction failed.',
  },
  no_response: {
    label: 'No response',
    cell: 'bg-slate-50',
    chip: 'bg-slate-100 text-slate-400 border-slate-200',
    description: 'No response from this vendor yet.',
  },
};

export const fmtInr = (n: number | null | undefined, dp = 2): string =>
  n === null || n === undefined || !Number.isFinite(n)
    ? '—'
    : `₹${n.toLocaleString('en-IN', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;

export const fmtCr = (n: number | null | undefined): string =>
  n === null || n === undefined || !Number.isFinite(n) ? '—' : `₹${(n / 1e7).toFixed(3)} Cr`;

export const fmtLakh = (n: number | null | undefined): string =>
  n === null || n === undefined || !Number.isFinite(n) ? '—' : `₹${(n / 1e5).toFixed(1)} lakh`;
