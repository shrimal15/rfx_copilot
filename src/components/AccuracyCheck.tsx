import { useMemo, useState } from 'react';
import { Target, Upload } from 'lucide-react';
import { cellKey, type NormalizationResult } from '../utils/normalize';

interface AccuracyCheckProps {
  normalization: NormalizationResult;
}

interface TruthRow {
  vendorId: string;
  line: number;
  unit: number | null;
  landed: number | null;
}

type Verdict = 'match' | 'caught' | 'silent' | 'both_blank';

/** Minimal CSV parser that handles quoted fields with commas and escaped quotes. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') inQuotes = false;
      else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

const near = (a: number | null, b: number | null) =>
  (a === null && b === null) || (a !== null && b !== null && Math.abs(a - b) <= Math.max(0.011, Math.abs(b) * 0.01));

export function AccuracyCheck({ normalization }: AccuracyCheckProps) {
  const [truth, setTruth] = useState<TruthRow[] | null>(null);
  const [fileName, setFileName] = useState('');
  const [error, setError] = useState<string | null>(null);

  const handleFile = async (file: File) => {
    setError(null);
    try {
      const rows = parseCsv(await file.text());
      const header = rows[0].map((h) => h.trim().toLowerCase());
      const idx = (name: string) => header.indexOf(name);
      const iV = idx('vendor_id');
      const iL = idx('line');
      const iU = idx('unit_price_inr');
      const iLd = idx('landed_inr_per_unit');
      if (iV < 0 || iL < 0 || iU < 0) {
        throw new Error('CSV must have columns vendor_id, line, unit_price_inr (and optionally landed_inr_per_unit).');
      }
      const toN = (s: string | undefined) => (s === undefined || s.trim() === '' ? null : Number(s));
      // Map vendor IDs: direct match first, otherwise V1..Vn by invitation order
      const ids = new Set(normalization.vendors.map((v) => v.vendorId));
      const ordered = normalization.vendors.map((v) => v.vendorId);
      const mapId = (raw: string) => {
        const t = raw.trim();
        if (ids.has(t)) return t;
        const m = t.match(/^v(\d+)$/i);
        return m ? ordered[Number(m[1]) - 1] || t : t;
      };
      setTruth(
        rows.slice(1).map((r) => ({
          vendorId: mapId(r[iV] || ''),
          line: Number(r[iL]),
          unit: toN(r[iU]),
          landed: iLd >= 0 ? toN(r[iLd]) : null,
        }))
      );
      setFileName(file.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setTruth(null);
    }
  };

  const result = useMemo(() => {
    if (!truth) return null;
    const checks = truth.map((t) => {
      const c = normalization.cells.get(cellKey(t.vendorId, t.line));
      const ours = { unit: c?.unitPrice ?? null, landed: c?.landed ?? null };
      const unitOk = near(ours.unit, t.unit);
      // The answer key may leave landed blank (e.g. vendor gave no freight). Then only the unit price is compared,
      // so a buyer freight assumption doesn't count as an error.
      const landedOk = t.landed === null ? true : near(ours.landed, t.landed);
      let verdict: Verdict;
      if (t.unit === null && ours.unit === null) verdict = 'both_blank';
      else if (unitOk && landedOk) verdict = 'match';
      else
        verdict =
          c &&
          (c.status === 'needs_review' ||
            c.status === 'inferred' ||
            // landed cost blank because freight is unknown: shown as a vendor-level "Freight unknown" flag
            (unitOk && ours.landed === null && c.flags.includes('Freight unknown')))
            ? 'caught'
            : 'silent';
      return { t, c, ours, verdict };
    });
    const valued = checks.filter((x) => x.verdict !== 'both_blank');
    const errors = checks.filter((x) => x.verdict === 'caught' || x.verdict === 'silent');
    return {
      checks,
      total: checks.length,
      correct: checks.filter((x) => x.verdict === 'match' || x.verdict === 'both_blank').length,
      valued: valued.length,
      errors,
      caught: errors.filter((x) => x.verdict === 'caught').length,
    };
  }, [truth, normalization]);

  const vendors = normalization.vendors;
  const lines = normalization.lineItems;

  return (
    <section className="bg-white border border-slate-200 rounded-md overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
            <Target className="w-4 h-4" /> Accuracy check
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Upload a ground-truth CSV (vendor_id, line, unit_price_inr, landed_inr_per_unit). Compares our normalized values
            (match = within 1%) and shows whether every error was caught by the review queue.
          </p>
        </div>
        <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50 cursor-pointer">
          <Upload className="w-3.5 h-3.5" /> Upload CSV
          <input
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleFile(f);
              e.target.value = '';
            }}
          />
        </label>
      </div>

      {error && <div className="px-4 py-2 text-xs text-red-700">{error}</div>}

      {result && (
        <div className="p-4 space-y-3">
          <div className="flex flex-wrap gap-3">
            <div className="border border-slate-200 rounded p-3">
              <div className="text-[11px] text-slate-500">Values correct</div>
              <div className="text-lg font-semibold font-mono tabular-nums">
                {result.correct}/{result.total}{' '}
                <span className="text-sm text-slate-500">({((result.correct / Math.max(1, result.total)) * 100).toFixed(1)}%)</span>
              </div>
            </div>
            <div className={`border rounded p-3 ${result.errors.length === result.caught ? 'border-emerald-200 bg-emerald-50' : 'border-red-200 bg-red-50'}`}>
              <div className="text-[11px] text-slate-600">Errors flagged for review</div>
              <div className="text-lg font-semibold font-mono tabular-nums">
                {result.caught}/{result.errors.length}
              </div>
            </div>
            <div className="text-xs text-slate-700 self-center max-w-md">
              <strong>
                {result.correct} of {result.total} values correct; {result.caught} of {result.errors.length} errors were flagged
                for review
              </strong>
              {result.errors.length - result.caught > 0
                ? ` — ${result.errors.length - result.caught} silent error(s) need attention.`
                : result.errors.length > 0
                  ? ' — no silent errors.'
                  : '.'}
              <div className="text-[11px] text-slate-400 mt-0.5">Source: {fileName}</div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="border-collapse text-[10px]">
              <thead>
                <tr>
                  <th className="px-1 py-1 text-left text-slate-500">Line</th>
                  {vendors.map((v) => (
                    <th key={v.vendorId} className="px-1 py-1 text-slate-600 font-mono">
                      {v.vendorId}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {lines.map((li) => (
                  <tr key={li.line}>
                    <td className="px-1 py-px font-mono text-slate-500">{li.line}</td>
                    {vendors.map((v) => {
                      const x = result.checks.find((c) => c.t.vendorId === v.vendorId && c.t.line === li.line);
                      const cls = !x
                        ? 'bg-white'
                        : x.verdict === 'match'
                          ? 'bg-emerald-400'
                          : x.verdict === 'both_blank'
                            ? 'bg-slate-200'
                            : x.verdict === 'caught'
                              ? 'bg-amber-400'
                              : 'bg-red-500';
                      return (
                        <td key={v.vendorId} className="px-px py-px">
                          <div
                            className={`w-8 h-4 rounded-sm ${cls}`}
                            title={
                              x
                                ? `${x.verdict}: ours ${x.ours.unit ?? '—'} / landed ${x.ours.landed ?? '—'} · truth ${x.t.unit ?? '—'} / ${x.t.landed ?? '—'}`
                                : 'not in CSV'
                            }
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex gap-3 mt-2 text-[10px] text-slate-600">
              <span><span className="inline-block w-3 h-3 bg-emerald-400 rounded-sm align-middle" /> match</span>
              <span><span className="inline-block w-3 h-3 bg-slate-200 rounded-sm align-middle" /> both blank</span>
              <span><span className="inline-block w-3 h-3 bg-amber-400 rounded-sm align-middle" /> mismatch, flagged for review</span>
              <span><span className="inline-block w-3 h-3 bg-red-500 rounded-sm align-middle" /> silent error</span>
            </div>
          </div>

          {result.errors.length > 0 && (
            <ul className="text-[11px] space-y-0.5 font-mono">
              {result.errors.map((x) => (
                <li key={`${x.t.vendorId}-${x.t.line}`} className={x.verdict === 'silent' ? 'text-red-700' : 'text-amber-800'}>
                  {x.t.vendorId} L{x.t.line}: ours {x.ours.unit ?? '—'} (landed {x.ours.landed ?? '—'}) vs truth {x.t.unit ?? '—'} (landed{' '}
                  {x.t.landed ?? '—'}) — {x.verdict === 'caught' ? 'flagged for review' : 'NOT flagged'}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
