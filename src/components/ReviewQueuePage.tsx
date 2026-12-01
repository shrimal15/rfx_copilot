import { useMemo, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import type { AttachmentDoc, QuoteValueDoc, RfxDoc } from '../types/rfx';
import { cellKey, type NormalizationResult, type NormalizedCell } from '../utils/normalize';
import { CellDetailPanel } from './CellDetailPanel';
import { CELL_STATUS_META, fmtInr } from './cellStatus';

interface ReviewQueuePageProps {
  ownerUid: string;
  rfx: RfxDoc | null;
  normalization: NormalizationResult;
  attachments: AttachmentDoc[];
  quoteValues: QuoteValueDoc[];
}

const ATTENTION_FLAG = /spec deviation|outlier|handwritten|stain|blur|obscur|correction|freight unknown/i;

/** Items the buyer should look at, in priority order. */
export function buildReviewQueue(n: NormalizationResult): Array<{ cell: NormalizedCell; impact: number }> {
  const lineMedian = new Map<number, number>();
  for (const li of n.lineItems) {
    const vals = n.vendors
      .map((v) => n.cells.get(cellKey(v.vendorId, li.line))?.unitPrice)
      .filter((x): x is number => typeof x === 'number')
      .sort((a, b) => a - b);
    if (vals.length) lineMedian.set(li.line, vals[Math.floor(vals.length / 2)]);
  }
  const items: Array<{ cell: NormalizedCell; impact: number }> = [];
  for (const c of n.cells.values()) {
    if (c.status === 'confirmed' || c.status === 'no_response' || c.status === 'not_quoted' || c.status === 'failed') continue;
    const needs =
      c.status === 'needs_review' || c.status === 'inferred' || c.flags.some((f) => ATTENTION_FLAG.test(f));
    if (!needs) continue;
    const li = n.lineItems.find((l) => l.line === c.line);
    const price = c.unitPrice ?? lineMedian.get(c.line) ?? 0;
    items.push({ cell: c, impact: price * (li?.annualQty || 0) });
  }
  const rank = (c: NormalizedCell) => (c.status === 'needs_review' ? 0 : c.flags.some((f) => ATTENTION_FLAG.test(f)) ? 1 : 2);
  return items.sort((a, b) => rank(a.cell) - rank(b.cell) || b.impact - a.impact);
}

export function ReviewQueuePage({ ownerUid, rfx, normalization, attachments, quoteValues }: ReviewQueuePageProps) {
  const queue = useMemo(() => buildReviewQueue(normalization), [normalization]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [vendorFilter, setVendorFilter] = useState<string>('all');
  const vendorById = useMemo(() => new Map(normalization.vendors.map((v) => [v.vendorId, v])), [normalization]);

  const visible = queue.filter((q) => vendorFilter === 'all' || q.cell.vendorId === vendorFilter);
  const selected = (selectedKey && normalization.cells.get(selectedKey)) || visible[0]?.cell;
  const unmatched = quoteValues.filter((q) => q.rfxId === rfx?.rfxId && q.rfxLine === null && !q.isSuperseded);
  const needsReviewCount = queue.filter((q) => q.cell.status === 'needs_review').length;

  if (!rfx) return <div className="text-sm text-slate-500">Import an RFx first.</div>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3 pb-3 border-b border-slate-200">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">Review Queue</h1>
          <p className="text-xs text-slate-500 mt-1">
            {needsReviewCount} value{needsReviewCount === 1 ? '' : 's'} need a decision · {queue.length - needsReviewCount} inferred
            or flagged values to spot-check. Sorted by annual value at stake.
          </p>
        </div>
        <select
          value={vendorFilter}
          onChange={(e) => setVendorFilter(e.target.value)}
          className="px-2 py-1.5 text-xs border border-slate-300 rounded bg-white"
        >
          <option value="all">All vendors</option>
          {normalization.vendors.map((v) => (
            <option key={v.vendorId} value={v.vendorId}>
              {v.name}
            </option>
          ))}
        </select>
      </div>

      {visible.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-md p-8 text-center text-sm text-slate-600">
          <CheckCircle2 className="w-6 h-6 text-emerald-600 mx-auto mb-2" />
          Nothing waiting for review.
        </div>
      ) : (
        <div className="grid lg:grid-cols-[minmax(320px,420px)_1fr] gap-4 items-start">
          <div className="bg-white border border-slate-200 rounded-md divide-y divide-slate-100 max-h-[75vh] overflow-y-auto">
            {visible.map(({ cell, impact }) => {
              const li = normalization.lineItems.find((l) => l.line === cell.line);
              const meta = CELL_STATUS_META[cell.status];
              const active = selected?.key === cell.key;
              return (
                <button
                  key={cell.key}
                  type="button"
                  onClick={() => setSelectedKey(cell.key)}
                  className={`w-full text-left px-3 py-2.5 text-xs hover:bg-slate-50 ${active ? 'bg-blue-50/60' : ''}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 truncate">
                      {vendorById.get(cell.vendorId)?.name} · L{cell.line}
                    </span>
                    <span className={`shrink-0 px-1.5 py-px text-[10px] border rounded ${meta.chip}`}>{meta.label}</span>
                  </div>
                  <div className="text-slate-500 truncate">{li?.description}</div>
                  <div className="mt-1 text-[11px] text-slate-700 line-clamp-2">
                    {cell.reviewReasons[0] || cell.flags.join(' · ') || cell.steps[0]}
                  </div>
                  <div className="mt-1 flex justify-between font-mono text-[10px] text-slate-500 tabular-nums">
                    <span>{cell.unitPrice !== null ? `${fmtInr(cell.unitPrice)}/unit` : 'no usable price'}</span>
                    <span>~{fmtInr(impact, 0)}/yr at stake</span>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="bg-white border border-slate-200 rounded-md p-4">
            {selected ? (
              <CellDetailPanel
                key={selected.key}
                inline
                ownerUid={ownerUid}
                cell={selected}
                lineItem={normalization.lineItems.find((l) => l.line === selected.line)}
                vendor={vendorById.get(selected.vendorId)}
                attachments={attachments}
                onClose={() => setSelectedKey(null)}
              />
            ) : (
              <div className="text-xs text-slate-500">Select an item.</div>
            )}
          </div>
        </div>
      )}

      {unmatched.length > 0 && (
        <section className="bg-white border border-slate-200 rounded-md">
          <div className="px-4 py-2.5 border-b border-slate-200 text-sm font-semibold text-slate-900">
            Extracted items not matched to any RFx line ({unmatched.length})
          </div>
          <ul className="divide-y divide-slate-100 text-xs">
            {unmatched.map((q) => (
              <li key={q.quoteValueId} className="px-4 py-2 flex flex-wrap gap-x-4 gap-y-1">
                <span className="font-medium">{vendorById.get(q.vendorId)?.name || q.vendorId}</span>
                <span className="text-slate-700">{q.vendorItemText}</span>
                <span className="font-mono text-slate-500">{q.rawPriceText}</span>
                <span className="text-slate-400">{q.matchReason}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
