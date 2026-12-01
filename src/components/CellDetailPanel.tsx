import { useState } from 'react';
import { AlertTriangle, CheckCircle2, FileSearch, RotateCcw, X, XCircle } from 'lucide-react';
import type { AttachmentDoc, RfxLineItem } from '../types/rfx';
import type { NormalizedCell, VendorSummary } from '../utils/normalize';
import { applyQuoteReviewAction, type QuoteReviewAction } from '../services/firestoreService';
import { AttachmentPreview } from './AttachmentPreview';
import { CELL_STATUS_META, fmtInr } from './cellStatus';

interface CellDetailPanelProps {
  ownerUid: string;
  cell: NormalizedCell;
  lineItem: RfxLineItem | undefined;
  vendor: VendorSummary | undefined;
  attachments: AttachmentDoc[];
  onClose: () => void;
  /** Render inline (Review Queue) instead of as a slide-over drawer */
  inline?: boolean;
}

export function CellDetailPanel({
  ownerUid,
  cell,
  lineItem,
  vendor,
  attachments,
  onClose,
  inline = false,
}: CellDetailPanelProps) {
  const [mode, setMode] = useState<'idle' | 'override' | 'unusable'>('idle');
  const [overrideInput, setOverrideInput] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showFile, setShowFile] = useState(!inline);

  const meta = CELL_STATUS_META[cell.status];
  const attachment = cell.attachmentId ? attachments.find((a) => a.attachmentId === cell.attachmentId) : undefined;
  const qv = cell.qv;

  const run = async (action: QuoteReviewAction) => {
    if (!qv) return;
    setBusy(true);
    setError(null);
    try {
      await applyQuoteReviewAction({
        ownerUid,
        quoteValue: qv,
        action,
        overrideValue: action === 'override' ? Number(overrideInput) : null,
        note: note || null,
        vendorName: vendor?.name,
        calculatedValue: cell.unitPrice,
      });
      setMode('idle');
      setNote('');
      setOverrideInput('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const body = (
    <div className="flex flex-col gap-4 text-xs">
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[11px] text-slate-500 font-mono">
            {vendor?.name || cell.vendorId} · Line {cell.line}
            {lineItem ? ` · ${lineItem.itemCode}` : ''}
          </div>
          <div className="text-sm font-semibold text-slate-900 truncate">{lineItem?.description || '—'}</div>
          {lineItem && (
            <div className="text-[11px] text-slate-500 mt-0.5">
              {lineItem.size} · {lineItem.ply}-ply · {lineItem.printDesc} · {lineItem.weightKg} kg ·{' '}
              {lineItem.annualQty.toLocaleString('en-IN')} {lineItem.uom}/yr
            </div>
          )}
        </div>
        {!inline && (
          <button type="button" onClick={onClose} className="p-1 text-slate-400 hover:text-slate-800" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Numbers */}
      <div className="grid grid-cols-3 gap-2">
        <div className="border border-slate-200 rounded p-2">
          <div className="text-[10px] uppercase tracking-wide text-slate-500">Unit price</div>
          <div className="font-mono text-sm font-semibold tabular-nums">{fmtInr(cell.unitPrice)}</div>
          <div className="text-[10px] text-slate-400">excl. GST & freight</div>
        </div>
        <div className="border border-slate-200 rounded p-2">
          <div className="text-[10px] uppercase tracking-wide text-slate-500">Freight</div>
          <div className="font-mono text-sm font-semibold tabular-nums">
            {cell.freight === null && cell.unitPrice !== null ? 'Unknown' : fmtInr(cell.freight)}
          </div>
        </div>
        <div className="border border-slate-200 rounded p-2">
          <div className="text-[10px] uppercase tracking-wide text-slate-500">Landed</div>
          <div className="font-mono text-sm font-semibold tabular-nums">{fmtInr(cell.landed)}</div>
          <div className="text-[10px] text-slate-400">{cell.annualValue !== null ? `${fmtInr(cell.annualValue, 0)}/yr` : ''}</div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className={`px-2 py-0.5 text-[11px] font-semibold border rounded ${meta.chip}`} title={meta.description}>
          {meta.label}
        </span>
        {cell.confidence && (
          <span className="px-2 py-0.5 text-[11px] border rounded bg-white text-slate-600 border-slate-200">
            Extraction: {cell.confidence}
          </span>
        )}
        {qv?.matchConfidence && cell.derivedFrom === 'quote' && (
          <span className="px-2 py-0.5 text-[11px] border rounded bg-white text-slate-600 border-slate-200">
            Line match: {qv.matchConfidence}
          </span>
        )}
        {cell.flags.map((f) => (
          <span key={f} className="px-2 py-0.5 text-[11px] border rounded bg-slate-50 text-slate-700 border-slate-200">
            {f}
          </span>
        ))}
      </div>

      {/* Why unsure */}
      {cell.reviewReasons.length > 0 && (
        <div className="border border-amber-300 bg-amber-50 rounded p-2.5 space-y-1">
          <div className="flex items-center gap-1.5 font-semibold text-amber-900">
            <AlertTriangle className="w-3.5 h-3.5" /> Why this needs review
          </div>
          {cell.reviewReasons.map((r, i) => (
            <div key={i} className="text-amber-900">• {r}</div>
          ))}
        </div>
      )}

      {/* Source */}
      <div className="border border-slate-200 rounded">
        <div className="px-2.5 py-1.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
          <span className="font-semibold text-slate-700">Source</span>
          <span className="font-mono text-[10px] text-slate-500 truncate max-w-[60%]">
            {attachment?.fileName || (cell.qv?.attachmentId ? cell.qv.attachmentId : 'Email / rule')} · {cell.sourceLocation || '—'}
          </span>
        </div>
        <div className="p-2.5 font-mono text-[11px] whitespace-pre-wrap text-slate-800 bg-yellow-50/40">
          {cell.sourceSnippet || '—'}
        </div>
        {qv && cell.derivedFrom === 'quote' && (
          <div className="px-2.5 pb-2 text-[11px] text-slate-500">
            Vendor item: {qv.vendorItemText}
            {qv.vendorSize ? ` · size ${qv.vendorSize}` : ''}
            {qv.matchReason ? ` · match: ${qv.matchReason}` : ''}
          </div>
        )}
      </div>

      {/* Steps */}
      <div className="border border-slate-200 rounded">
        <div className="px-2.5 py-1.5 border-b border-slate-200 bg-slate-50 font-semibold text-slate-700">
          How this number was calculated <span className="font-normal text-slate-400">(deterministic code, no AI)</span>
        </div>
        <ol className="p-2.5 space-y-1 font-mono text-[11px] text-slate-800 list-decimal list-inside">
          {cell.steps.length === 0 ? <li className="list-none text-slate-400">No calculation steps.</li> : null}
          {cell.steps.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ol>
      </div>

      {cell.alternates.length > 0 && (
        <div className="border border-slate-200 rounded">
          <div className="px-2.5 py-1.5 border-b border-slate-200 bg-slate-50 font-semibold text-slate-700">
            Other values found for this line
          </div>
          <ul className="p-2.5 space-y-1 text-[11px]">
            {cell.alternates.map((a) => (
              <li key={a.quoteValueId} className="font-mono">
                {a.rawPriceText} ({a.rawUnitBasis}) {a.isSuperseded ? '· superseded' : ''} — {a.sourceLocation}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Actions */}
      {qv && (
        <div className="border border-slate-200 rounded p-2.5 space-y-2">
          <div className="font-semibold text-slate-700">Buyer decision</div>
          {mode === 'idle' && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy || cell.unitPrice === null}
                onClick={() => run('confirm')}
                title={cell.unitPrice === null ? 'Nothing to confirm — use Override to enter the value' : ''}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded disabled:opacity-40"
              >
                <CheckCircle2 className="w-3.5 h-3.5" /> Confirm
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setMode('override');
                  setOverrideInput(cell.unitPrice !== null ? String(cell.unitPrice) : '');
                }}
                className="px-2.5 py-1.5 font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded"
              >
                Override value…
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setMode('unusable')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded"
              >
                <XCircle className="w-3.5 h-3.5" /> Mark unusable
              </button>
              {(qv.buyerConfirmed || qv.buyerOverrideValue !== null || cell.status === 'failed') && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => run('reset')}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 rounded"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> Undo decision
                </button>
              )}
            </div>
          )}
          {mode === 'override' && (
            <div className="space-y-2">
              <label className="block text-[11px] text-slate-600">
                Final unit price (₹ per {lineItem?.uom || 'unit'}, excl. GST and freight)
                <input
                  type="number"
                  step="0.01"
                  value={overrideInput}
                  onChange={(e) => setOverrideInput(e.target.value)}
                  className="mt-1 w-40 px-2 py-1 font-mono border border-slate-300 rounded block"
                />
              </label>
              <label className="block text-[11px] text-slate-600">
                Note (required) — e.g. "Vendor confirmed by phone, 12-Nov"
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  className="mt-1 w-full px-2 py-1 border border-slate-300 rounded block"
                />
              </label>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => run('override')}
                  className="px-2.5 py-1.5 font-medium text-white bg-blue-700 hover:bg-blue-800 rounded disabled:opacity-40"
                >
                  Save override
                </button>
                <button type="button" onClick={() => setMode('idle')} className="px-2.5 py-1.5 text-slate-600">
                  Cancel
                </button>
              </div>
            </div>
          )}
          {mode === 'unusable' && (
            <div className="space-y-2">
              <input
                type="text"
                placeholder="Reason (e.g. vendor withdrew this item)"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="w-full px-2 py-1 border border-slate-300 rounded"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => run('unusable')}
                  className="px-2.5 py-1.5 font-medium text-white bg-red-700 hover:bg-red-800 rounded disabled:opacity-40"
                >
                  Mark unusable
                </button>
                <button type="button" onClick={() => setMode('idle')} className="px-2.5 py-1.5 text-slate-600">
                  Cancel
                </button>
              </div>
            </div>
          )}
          {error && <div className="text-red-700">{error}</div>}
          <div className="text-[10px] text-slate-400">Every decision is written to the Audit Log.</div>
        </div>
      )}

      {/* Original file */}
      {attachment && (
        <div className="border border-slate-200 rounded">
          <button
            type="button"
            onClick={() => setShowFile((s) => !s)}
            className="w-full px-2.5 py-1.5 border-b border-slate-200 bg-slate-50 flex items-center gap-1.5 font-semibold text-slate-700"
          >
            <FileSearch className="w-3.5 h-3.5" />
            {showFile ? 'Hide' : 'Show'} original file — {attachment.fileName}
          </button>
          {showFile && (
            <div className="p-2 max-h-[520px] overflow-auto">
              <AttachmentPreview attachment={attachment} compact />
            </div>
          )}
        </div>
      )}
    </div>
  );

  if (inline) return body;

  return (
    <div className="fixed inset-0 z-40 flex justify-end" role="dialog" aria-modal="true">
      <button type="button" className="absolute inset-0 bg-slate-900/20" onClick={onClose} aria-label="Close panel" />
      <aside className="relative w-full max-w-[560px] h-full bg-white border-l border-slate-200 shadow-xl overflow-y-auto p-4">
        {body}
      </aside>
    </div>
  );
}
