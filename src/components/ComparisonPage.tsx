import { useMemo, useState } from 'react';
import { AlertTriangle, Info, Trophy } from 'lucide-react';
import type {
  AttachmentDoc,
  DocumentRecordDoc,
  QuestionnaireAnswerDoc,
  RfxDoc,
} from '../types/rfx';
import {
  cellKey,
  computeSplitAward,
  isCellEligible,
  type AwardFilters,
  type NormalizationResult,
  type NormalizedCell,
} from '../utils/normalize';
import { QualityGateBadge } from './QualityGateBadge';
import { CellDetailPanel } from './CellDetailPanel';
import { CELL_STATUS_META, fmtCr, fmtInr, fmtLakh } from './cellStatus';
import { formatIstDate } from '../utils/formatters';

interface ComparisonPageProps {
  ownerUid: string;
  rfx: RfxDoc | null;
  normalization: NormalizationResult;
  questionnaireAnswers: QuestionnaireAnswerDoc[];
  documents: DocumentRecordDoc[];
  attachments: AttachmentDoc[];
}

const SEVERITY_CLS = {
  high: 'bg-red-50 text-red-800 border-red-200',
  medium: 'bg-amber-50 text-amber-800 border-amber-200',
  info: 'bg-slate-50 text-slate-700 border-slate-200',
} as const;

function shortName(name: string): string {
  return name.split(/\s+/).slice(0, 2).join(' ');
}

export function ComparisonPage({
  ownerUid,
  rfx,
  normalization,
  questionnaireAnswers,
  documents,
  attachments,
}: ComparisonPageProps) {
  const [filters, setFilters] = useState<AwardFilters>({
    qualityClearedOnly: false,
    excludeSpecDeviations: false,
    excludeUnconfirmed: false,
  });
  const [view, setView] = useState<'landed' | 'unit'>('landed');
  const [selected, setSelected] = useState<string | null>(null);

  const { vendors, lineItems, cells } = normalization;
  const vendorById = useMemo(() => new Map(vendors.map((v) => [v.vendorId, v])), [vendors]);
  const split = useMemo(() => computeSplitAward(normalization, filters), [normalization, filters]);
  const winnerByLine = useMemo(
    () => new Map(split.lines.map((l) => [l.line, l.winner?.vendorId ?? null])),
    [split]
  );

  const vendorTotals = useMemo(() => {
    const m = new Map<string, { total: number; lines: number }>();
    for (const v of vendors) {
      let total = 0;
      let lines = 0;
      for (const li of lineItems) {
        const c = cells.get(cellKey(v.vendorId, li.line));
        if (isCellEligible(c, v, { ...filters, qualityClearedOnly: false })) {
          total += c!.annualValue || 0;
          lines += 1;
        }
      }
      m.set(v.vendorId, { total, lines });
    }
    return m;
  }, [vendors, lineItems, cells, filters]);

  const selectedCell = selected ? cells.get(selected) : undefined;

  if (!rfx) {
    return <div className="text-sm text-slate-500">Import an RFx first.</div>;
  }
  if (vendors.every((v) => !v.hasResponse)) {
    return (
      <div className="text-sm text-slate-500">
        No vendor responses processed yet. Add emails in the Inbox and click "Process with AI".
      </div>
    );
  }

  const toggle = (k: keyof AwardFilters) => setFilters((f) => ({ ...f, [k]: !f[k] }));

  const answersFor = (vendorId: string, qId: string) => {
    const list = questionnaireAnswers.filter(
      (a) => a.vendorId === vendorId && a.questionId.toUpperCase() === qId.toUpperCase()
    );
    return list.find((a) => a.responseId) || list[0];
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4 pb-3 border-b border-slate-200">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">Comparison</h1>
          <p className="text-xs text-slate-500 mt-1">
            All vendors on the same basis: ₹ per RFx UoM, excl. GST. Calculated live by deterministic code from the
            extracted values. Click any cell to see its source and every calculation step.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          {(['extracted', 'converted', 'inferred', 'needs_review', 'confirmed', 'not_quoted'] as const).map((s) => (
            <span key={s} title={CELL_STATUS_META[s].description} className={`px-2 py-0.5 border rounded ${CELL_STATUS_META[s].chip}`}>
              {CELL_STATUS_META[s].label}
            </span>
          ))}
        </div>
      </div>

      {/* Controls + headline */}
      <div className="flex flex-wrap items-stretch gap-3">
        <div className="bg-white border border-slate-200 rounded-md p-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={filters.qualityClearedOnly} onChange={() => toggle('qualityClearedOnly')} />
            Quality-cleared vendors only
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={filters.excludeSpecDeviations} onChange={() => toggle('excludeSpecDeviations')} />
            Exclude spec deviations
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={filters.excludeUnconfirmed} onChange={() => toggle('excludeUnconfirmed')} />
            Exclude values needing review
          </label>
          <div className="flex items-center rounded border border-slate-300 overflow-hidden">
            <button
              type="button"
              onClick={() => setView('landed')}
              className={`px-2.5 py-1 ${view === 'landed' ? 'bg-slate-800 text-white' : 'bg-white text-slate-700'}`}
            >
              Landed
            </button>
            <button
              type="button"
              onClick={() => setView('unit')}
              className={`px-2.5 py-1 ${view === 'unit' ? 'bg-slate-800 text-white' : 'bg-white text-slate-700'}`}
            >
              Unit price (excl. freight)
            </button>
          </div>
        </div>
        <div className="bg-white border border-emerald-200 rounded-md p-3 text-xs flex items-center gap-3">
          <Trophy className="w-5 h-5 text-emerald-700" />
          <div>
            <div className="text-slate-500">Split award — cheapest landed per line</div>
            <div className="font-mono text-base font-semibold text-slate-900 tabular-nums">{fmtCr(split.total)}/yr</div>
            <div className="text-[11px] text-slate-500">
              {lineItems.length - split.uncovered.length}/{lineItems.length} lines covered
              {split.uncovered.length > 0 ? ` · no eligible price for line ${split.uncovered.join(', ')}` : ''}
            </div>
          </div>
        </div>
        {vendors.some((v) => v.hasResponse && v.flags.some((f) => f.label === 'Freight unknown')) && (
          <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-[11px] text-amber-900 max-w-sm flex gap-2">
            <Info className="w-4 h-4 shrink-0" />
            <span>
              Some vendors have no freight estimate, so they have no landed cost and can't win a line. Add a freight
              assumption in Settings to include them.
            </span>
          </div>
        )}
      </div>

      {/* Grid */}
      <div className="bg-white border border-slate-200 rounded-md overflow-auto max-h-[70vh]">
        <table className="border-collapse text-xs min-w-full">
          <thead className="sticky top-0 z-10 bg-white">
            <tr className="border-b border-slate-200 align-top">
              <th className="sticky left-0 bg-white z-20 px-2 py-2 text-left font-semibold text-slate-600 w-10">#</th>
              <th className="sticky left-10 bg-white z-20 px-2 py-2 text-left font-semibold text-slate-600 min-w-[220px]">
                Item
              </th>
              <th className="px-2 py-2 text-right font-semibold text-slate-600">Qty/yr</th>
              {vendors.map((v) => {
                const t = vendorTotals.get(v.vendorId);
                const highFlags = v.flags.filter((f) => f.severity !== 'info');
                return (
                  <th key={v.vendorId} className="px-2 py-2 text-left font-normal min-w-[150px] border-l border-slate-100">
                    <div className="font-semibold text-slate-900 text-[12px]" title={v.name}>
                      {shortName(v.name)} <span className="font-mono text-[10px] text-slate-400">{v.vendorId}</span>
                    </div>
                    <div className="mt-1">
                      {v.hasResponse ? (
                        <QualityGateBadge status={v.gate?.status ?? 'UNVERIFIED'} reasons={v.gate?.reasons} size="sm" />
                      ) : (
                        <span className="text-[10px] text-slate-400">No response</span>
                      )}
                    </div>
                    {v.hasResponse && (
                      <div className="mt-1 text-[10px] text-slate-500 font-mono tabular-nums">
                        {v.linesPriced}/{v.linesTotal} priced · {fmtCr(t?.total)}
                        {t && t.lines < v.linesPriced ? ` (${t.lines} lines)` : ''}
                      </div>
                    )}
                    {highFlags.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1" title={v.flags.map((f) => `${f.label}: ${f.detail}`).join('\n')}>
                        {highFlags.slice(0, 3).map((f) => (
                          <span key={f.label} className={`px-1 py-px text-[9px] border rounded ${SEVERITY_CLS[f.severity]}`}>
                            {f.label}
                          </span>
                        ))}
                        {highFlags.length > 3 && <span className="text-[9px] text-slate-500">+{highFlags.length - 3}</span>}
                      </div>
                    )}
                  </th>
                );
              })}
              <th className="px-2 py-2 text-left font-semibold text-slate-600 border-l border-slate-200 min-w-[130px]">
                L1 (filters applied)
              </th>
            </tr>
          </thead>
          <tbody>
            {lineItems.map((li) => {
              const winnerId = winnerByLine.get(li.line);
              const winnerCell = winnerId ? cells.get(cellKey(winnerId, li.line)) : undefined;
              return (
                <tr key={li.line} className="border-b border-slate-100 hover:bg-slate-50/40">
                  <td className="sticky left-0 bg-white px-2 py-1.5 font-mono text-slate-500">{li.line}</td>
                  <td className="sticky left-10 bg-white px-2 py-1.5">
                    <div className="text-slate-900 truncate max-w-[260px]" title={li.description}>
                      {li.description}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {li.ply}-ply · {li.printDesc} · {li.uom}
                    </div>
                  </td>
                  <td className="px-2 py-1.5 text-right font-mono tabular-nums text-slate-600">
                    {li.annualQty.toLocaleString('en-IN')}
                  </td>
                  {vendors.map((v) => {
                    const c = cells.get(cellKey(v.vendorId, li.line));
                    return (
                      <GridCell
                        key={v.vendorId}
                        cell={c}
                        view={view}
                        isWinner={winnerId === v.vendorId}
                        eligible={isCellEligible(c, v, filters)}
                        onClick={() => c && setSelected(c.key)}
                      />
                    );
                  })}
                  <td className="px-2 py-1.5 border-l border-slate-200 text-[11px]">
                    {winnerCell ? (
                      <>
                        <div className="font-medium text-emerald-800">{shortName(vendorById.get(winnerId!)?.name || '')}</div>
                        <div className="font-mono tabular-nums text-slate-500">{fmtInr(winnerCell.landed)}</div>
                      </>
                    ) : (
                      <span className="text-slate-400">No eligible price</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot className="sticky bottom-0 bg-slate-50 border-t-2 border-slate-300">
            <tr className="font-semibold">
              <td className="sticky left-0 bg-slate-50" />
              <td className="sticky left-10 bg-slate-50 px-2 py-2 text-slate-700">Annual landed value</td>
              <td />
              {vendors.map((v) => {
                const t = vendorTotals.get(v.vendorId);
                return (
                  <td key={v.vendorId} className="px-2 py-2 border-l border-slate-100 font-mono tabular-nums text-slate-800">
                    {t && t.lines > 0 ? fmtCr(t.total) : '—'}
                    {t && t.lines > 0 && t.lines < lineItems.length && (
                      <div className="text-[10px] font-normal text-amber-700">{t.lines} of {lineItems.length} lines only</div>
                    )}
                  </td>
                );
              })}
              <td className="px-2 py-2 border-l border-slate-200 font-mono tabular-nums text-emerald-800">{fmtCr(split.total)}</td>
            </tr>
          </tfoot>
        </table>
      </div>

      {/* Vendor flags */}
      <section className="bg-white border border-slate-200 rounded-md">
        <div className="px-4 py-2.5 border-b border-slate-200 text-sm font-semibold text-slate-900">Commercial & compliance flags</div>
        <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-3 p-3">
          {vendors.filter((v) => v.hasResponse).map((v) => (
            <div key={v.vendorId} className="border border-slate-200 rounded p-2.5 text-xs">
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <span className="font-semibold text-slate-900">{v.name}</span>
                <QualityGateBadge status={v.gate?.status ?? 'UNVERIFIED'} reasons={v.gate?.reasons} size="sm" />
              </div>
              <div className="text-[11px] text-slate-500 mb-1.5">Freight: {v.freightText}{v.fxText ? ` · ${v.fxText}` : ''}</div>
              {v.flags.length === 0 ? (
                <div className="text-slate-400">No flags.</div>
              ) : (
                <ul className="space-y-1">
                  {v.flags.map((f) => (
                    <li key={f.label + f.detail} className="flex gap-1.5">
                      <span className={`shrink-0 px-1.5 py-px text-[10px] border rounded h-fit ${SEVERITY_CLS[f.severity]}`}>{f.label}</span>
                      <span className="text-slate-600">{f.detail}</span>
                    </li>
                  ))}
                </ul>
              )}
              {v.unmatchedCount > 0 && (
                <div className="mt-1.5 text-[11px] text-amber-800 flex items-center gap-1">
                  <AlertTriangle className="w-3 h-3" /> {v.unmatchedCount} extracted item(s) not matched to any RFx line — see Inbox.
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Questionnaire */}
      <section className="bg-white border border-slate-200 rounded-md overflow-x-auto">
        <div className="px-4 py-2.5 border-b border-slate-200 text-sm font-semibold text-slate-900">Questionnaire</div>
        <table className="w-full border-collapse text-xs">
          <thead className="bg-slate-50 text-slate-600">
            <tr>
              <th className="px-2 py-1.5 text-left">Q</th>
              <th className="px-2 py-1.5 text-left">Question / rule</th>
              {vendors.map((v) => (
                <th key={v.vendorId} className="px-2 py-1.5 text-left">{shortName(v.name)}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {(rfx.questionnaire || []).map((q) => (
              <tr key={q.id}>
                <td className="px-2 py-1.5 font-mono text-slate-500">{q.id}</td>
                <td className="px-2 py-1.5">
                  <div className="text-slate-800">{q.question}</div>
                  <div className="text-[10px] text-slate-400">{q.rule}</div>
                </td>
                {vendors.map((v) => {
                  const a = answersFor(v.vendorId, q.id);
                  const cls =
                    a?.result === 'pass'
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : a?.result === 'fail'
                        ? 'bg-red-50 text-red-800 border-red-200'
                        : a?.result === 'warning'
                          ? 'bg-amber-50 text-amber-800 border-amber-200'
                          : 'bg-slate-50 text-slate-500 border-slate-200';
                  return (
                    <td key={v.vendorId} className="px-2 py-1.5 align-top" title={a ? `${a.answerText}\n${a.reason}\nSource: ${a.source}` : 'No answer'}>
                      {a ? (
                        <>
                          <span className={`inline-block px-1.5 py-px text-[10px] border rounded ${cls}`}>{a.result}</span>
                          <div className="text-[10px] text-slate-600 mt-0.5 line-clamp-2 max-w-[180px]">{a.answerText || '—'}</div>
                          {a.source === "previous year's records" && <div className="text-[9px] text-amber-700">from last year</div>}
                        </>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {/* Documents */}
      <section className="bg-white border border-slate-200 rounded-md">
        <div className="px-4 py-2.5 border-b border-slate-200 text-sm font-semibold text-slate-900">Certificates & documents</div>
        <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-3 p-3 text-xs">
          {vendors.filter((v) => v.hasResponse).map((v) => {
            const docs = documents.filter((d) => d.vendorId === v.vendorId);
            return (
              <div key={v.vendorId} className="border border-slate-200 rounded p-2.5">
                <div className="font-semibold text-slate-900 mb-1">{v.name}</div>
                {docs.length === 0 ? (
                  <div className="text-slate-400">No certificates found.</div>
                ) : (
                  <ul className="space-y-1">
                    {docs.map((d) => (
                      <li key={d.documentId} className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium">{d.docType}</span>
                        {d.certificateNo && <span className="font-mono text-[10px] text-slate-500">{d.certificateNo}</span>}
                        <span
                          className={`px-1.5 py-px text-[10px] border rounded ${
                            d.isValidOnAwardDate ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : 'bg-red-50 text-red-800 border-red-200'
                          }`}
                        >
                          {d.validUntil ? `valid to ${formatIstDate(d.validUntil)}` : 'no expiry found'}
                        </span>
                        {d.notes && <span className="text-[10px] text-slate-500 w-full">{d.notes}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <p className="text-[11px] text-slate-400">
        Split-award difference from filters is shown live; e.g. toggling "Quality-cleared vendors only" shows the cost of the
        quality gate ({fmtLakh(Math.abs(computeSplitAward(normalization, { ...filters, qualityClearedOnly: true }).total - computeSplitAward(normalization, { ...filters, qualityClearedOnly: false }).total))}/yr with current filters).
      </p>

      {selectedCell && (
        <CellDetailPanel
          ownerUid={ownerUid}
          cell={selectedCell}
          lineItem={lineItems.find((l) => l.line === selectedCell.line)}
          vendor={vendorById.get(selectedCell.vendorId)}
          attachments={attachments}
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  );
}

function GridCell({
  cell,
  view,
  isWinner,
  eligible,
  onClick,
}: {
  cell: NormalizedCell | undefined;
  view: 'landed' | 'unit';
  isWinner: boolean;
  eligible: boolean;
  onClick: () => void;
}) {
  if (!cell) return <td className="px-2 py-1.5 border-l border-slate-100" />;
  const meta = CELL_STATUS_META[cell.status];
  const value = view === 'landed' ? cell.landed : cell.unitPrice;
  const showDash = cell.status === 'not_quoted' || cell.status === 'no_response';
  return (
    <td
      onClick={onClick}
      className={`px-2 py-1.5 border-l border-slate-100 cursor-pointer ${meta.cell} ${
        isWinner ? 'outline outline-2 -outline-offset-2 outline-emerald-500' : ''
      } ${!eligible && !showDash ? 'opacity-60' : ''}`}
      title={`${meta.label}${cell.reviewReasons.length ? ` — ${cell.reviewReasons[0]}` : ''}${cell.flags.length ? `\n${cell.flags.join(' · ')}` : ''}`}
    >
      <div className="flex items-center justify-between gap-1">
        <span className={`font-mono tabular-nums ${isWinner ? 'font-semibold text-emerald-900' : 'text-slate-800'}`}>
          {showDash
            ? '—'
            : value !== null
              ? fmtInr(value)
              : view === 'landed' && cell.unitPrice !== null
                ? <span className="text-slate-500" title="Freight unknown">{fmtInr(cell.unitPrice)}*</span>
                : <span className="text-amber-700">?</span>}
        </span>
        <span className="flex gap-0.5">
          {cell.isSpecDeviation && <span className="px-1 text-[9px] font-bold bg-red-100 text-red-800 rounded" title="Spec deviation">SD</span>}
          {cell.isOutlier && <span className="px-1 text-[9px] font-bold bg-red-100 text-red-800 rounded" title="Outlier">!</span>}
          {cell.status === 'needs_review' && !cell.isOutlier && <span className="text-[10px] text-amber-700" title="Needs review">●</span>}
          {cell.status === 'confirmed' && <span className="text-[10px] text-emerald-700" title="Confirmed by buyer">✓</span>}
        </span>
      </div>
    </td>
  );
}
