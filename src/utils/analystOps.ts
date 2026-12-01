/**
 * Deterministic analyst operations. Gemini only chooses WHICH of these to run (the plan) and
 * then writes prose around the results. Every number shown to the buyer comes from here.
 */
import type {
  AnalystChartData,
  AnalystContext,
  AnalystOpParams,
  AnalystOpResult,
  AnalystPlan,
  AnalystPlanOp,
  NumberCheck,
} from '../types/analyst';
import type { QuestionnaireAnswerDoc, RfxLineItem, VendorTermsDoc } from '../types/rfx';
import {
  canonicalCurrency,
  cellKey,
  isCellEligible,
  isQualityCleared,
  lastYearPriceForLine,
  normalizeAll,
  type AwardFilters,
  type NormalizationResult,
  type NormalizeInput,
  type NormalizedCell,
  type VendorSummary,
} from './normalize';

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const inr = (n: number | null | undefined, dp = 2) =>
  n === null || n === undefined || !Number.isFinite(n)
    ? '—'
    : `₹${n.toLocaleString('en-IN', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
export const cr = (n: number | null | undefined) =>
  n === null || n === undefined || !Number.isFinite(n) ? '—' : `₹${(n / 1e7).toFixed(3)} Cr`;
export const lakh = (n: number | null | undefined) =>
  n === null || n === undefined || !Number.isFinite(n) ? '—' : `₹${(n / 1e5).toFixed(1)} lakh`;

function short(name: string) {
  return name.split(/\s+/).slice(0, 2).join(' ');
}

// ---------------------------------------------------------------------------
// Context sent to Gemini for planning (no prices — it plans, it doesn't calculate)
// ---------------------------------------------------------------------------

export function buildAnalystContext(n: NormalizationResult, rfxId: string, category: string): AnalystContext {
  const currencies = new Set<string>();
  for (const c of n.cells.values()) {
    if (c.qv?.rawCurrency) currencies.add(canonicalCurrency(c.qv.rawCurrency));
  }
  return {
    rfxId,
    category,
    vendors: n.vendors.map((v) => ({
      vendorId: v.vendorId,
      name: v.name,
      gate: v.gate?.status ?? null,
      hasResponse: v.hasResponse,
    })),
    lines: n.lineItems.map((l) => ({
      line: l.line,
      description: l.description,
      ply: l.ply,
      print: l.printDesc,
      uom: l.uom,
      annualQty: l.annualQty,
    })),
    currenciesQuoted: Array.from(currencies),
  };
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

export interface ExecuteEnv {
  baseInput: NormalizeInput;
  base: NormalizationResult;
  vendorTerms: VendorTermsDoc[];
  questionnaireAnswers: QuestionnaireAnswerDoc[];
}

function scenarioKey(p: AnalystOpParams) {
  return `${p.fxUsdInr ?? ''}|${p.assumedFreightPercentForUnknown ?? ''}`;
}

function normFor(env: ExecuteEnv, p: AnalystOpParams, cache: Map<string, NormalizationResult>): NormalizationResult {
  if (p.fxUsdInr === undefined && p.assumedFreightPercentForUnknown === undefined) return env.base;
  const key = scenarioKey(p);
  const hit = cache.get(key);
  if (hit) return hit;
  const n = normalizeAll({
    ...env.baseInput,
    scenario: {
      ...(p.fxUsdInr !== undefined ? { fxOverrides: { USD: p.fxUsdInr } } : {}),
      ...(p.assumedFreightPercentForUnknown !== undefined ? { unknownFreightPercent: p.assumedFreightPercentForUnknown } : {}),
    },
  });
  cache.set(key, n);
  return n;
}

function selectLines(n: NormalizationResult, p: AnalystOpParams): RfxLineItem[] {
  let lines = n.lineItems;
  if (p.lines && p.lines.length) lines = lines.filter((l) => p.lines!.includes(l.line));
  if (p.ply) lines = lines.filter((l) => String(l.ply).includes(String(p.ply)));
  if (p.keyword) {
    const k = p.keyword.toLowerCase();
    lines = lines.filter((l) => `${l.description} ${l.itemCode}`.toLowerCase().includes(k));
  }
  if (p.printed === true) lines = lines.filter((l) => Number(l.colours) > 0);
  if (p.printed === false) lines = lines.filter((l) => Number(l.colours) === 0);
  return lines;
}

function filtersFrom(p: AnalystOpParams, n: NormalizationResult): AwardFilters {
  const exclude = new Set(p.excludeVendorIds || []);
  if (p.vendorIds && p.vendorIds.length) {
    for (const v of n.vendors) if (!p.vendorIds.includes(v.vendorId)) exclude.add(v.vendorId);
  }
  return {
    qualityClearedOnly: Boolean(p.qualityClearedOnly),
    excludeSpecDeviations: Boolean(p.excludeSpecDeviations),
    excludeUnconfirmed: Boolean(p.excludeUnconfirmed),
    excludeVendors: Array.from(exclude),
  };
}

function filtersText(f: AwardFilters, p: AnalystOpParams, n: NormalizationResult, lines: RfxLineItem[]): string {
  const parts: string[] = [];
  parts.push(f.qualityClearedOnly ? 'quality-cleared vendors only' : 'all vendors regardless of quality gate');
  if (f.excludeSpecDeviations) parts.push('spec deviations excluded');
  if (f.excludeUnconfirmed) parts.push('values needing review excluded');
  if (f.excludeVendors?.length) {
    parts.push(`excluding ${f.excludeVendors.map((id) => n.vendors.find((v) => v.vendorId === id)?.name || id).join(', ')}`);
  }
  if (p.maxVendors) parts.push(`at most ${p.maxVendors} vendor(s)`);
  if (p.fxUsdInr !== undefined) parts.push(`what-if USD = ₹${p.fxUsdInr}`);
  if (p.assumedFreightPercentForUnknown !== undefined) parts.push(`what-if ${p.assumedFreightPercentForUnknown}% freight where unknown`);
  if (lines.length !== n.lineItems.length) parts.push(`${lines.length} selected line(s)`);
  return parts.join('; ');
}

/** Why each vendor can or can't win lines under these filters. */
function eligibilityNotes(n: NormalizationResult, f: AwardFilters): string[] {
  const notes: string[] = [];
  for (const v of n.vendors) {
    if (!v.hasResponse) {
      notes.push(`${v.name}: no response — excluded.`);
      continue;
    }
    if (f.excludeVendors?.includes(v.vendorId)) continue;
    if (f.qualityClearedOnly && !isQualityCleared(v)) {
      notes.push(`${v.name}: excluded — quality gate ${v.gate?.status ?? 'UNVERIFIED'}${v.gate?.reasons?.length ? ` (${v.gate.reasons.slice(0, 2).join('; ')})` : ''}.`);
      continue;
    }
    if (v.landedLinesCount === 0 && v.linesPriced > 0) {
      notes.push(`${v.name}: has prices but no landed cost (${v.freightText}) — cannot win any line.`);
    }
  }
  return notes;
}

function vendorContextNotes(n: NormalizationResult, vendorIds: Set<string>): string[] {
  const notes: string[] = [];
  for (const v of n.vendors) {
    if (!vendorIds.has(v.vendorId)) continue;
    if (v.fxText) notes.push(`${v.name}: ${v.fxText}.`);
    notes.push(`${v.name} freight: ${v.freightText}.`);
    if (v.usesPreviousContract) notes.push(`${v.name}: some prices derived from last year's contract ("same as last year").`);
  }
  return notes;
}

interface AwardComputation {
  winners: Map<number, NormalizedCell | null>;
  total: number;
  uncovered: number[];
  vendorSet: string[] | null;
}

function cheapest(n: NormalizationResult, lines: RfxLineItem[], f: AwardFilters, allowed?: Set<string>): AwardComputation {
  const vmap = new Map(n.vendors.map((v) => [v.vendorId, v]));
  const winners = new Map<number, NormalizedCell | null>();
  let total = 0;
  const uncovered: number[] = [];
  for (const li of lines) {
    let best: NormalizedCell | null = null;
    for (const v of n.vendors) {
      if (allowed && !allowed.has(v.vendorId)) continue;
      const c = n.cells.get(cellKey(v.vendorId, li.line));
      if (!isCellEligible(c, vmap.get(v.vendorId), f)) continue;
      if (!best || (c!.landed as number) < (best.landed as number)) best = c!;
    }
    winners.set(li.line, best);
    if (best) total += best.annualValue || 0;
    else uncovered.push(li.line);
  }
  return { winners, total, uncovered, vendorSet: allowed ? Array.from(allowed) : null };
}

function bestWithMaxVendors(n: NormalizationResult, lines: RfxLineItem[], f: AwardFilters, k: number): AwardComputation {
  const candidates = n.vendors.filter((v) => v.hasResponse && !f.excludeVendors?.includes(v.vendorId)).map((v) => v.vendorId);
  let best: AwardComputation | null = null;
  const combos = (arr: string[], size: number, start = 0, acc: string[] = [], out: string[][] = []) => {
    if (acc.length === size) {
      out.push([...acc]);
      return out;
    }
    for (let i = start; i < arr.length; i++) {
      acc.push(arr[i]);
      combos(arr, size, i + 1, acc, out);
      acc.pop();
    }
    return out;
  };
  for (let size = 1; size <= Math.min(k, candidates.length); size++) {
    for (const set of combos(candidates, size)) {
      const r = cheapest(n, lines, f, new Set(set));
      if (
        !best ||
        r.uncovered.length < best.uncovered.length ||
        (r.uncovered.length === best.uncovered.length && r.total < best.total)
      ) {
        best = r;
      }
    }
  }
  return best || cheapest(n, lines, f);
}

function awardResult(
  id: string,
  label: string,
  op: AnalystPlanOp['op'],
  p: AnalystOpParams,
  n: NormalizationResult,
  lines: RfxLineItem[],
  f: AwardFilters,
  a: AwardComputation
): AnalystOpResult {
  const vname = (vid: string) => n.vendors.find((v) => v.vendorId === vid)?.name || vid;
  const byVendor = new Map<string, { lines: number; value: number }>();
  const rows: Array<Array<string | number | null>> = [];
  const unconfirmed: string[] = [];
  const inferred: string[] = [];
  for (const li of lines) {
    const w = a.winners.get(li.line) || null;
    if (w) {
      const agg = byVendor.get(w.vendorId) || { lines: 0, value: 0 };
      agg.lines += 1;
      agg.value += w.annualValue || 0;
      byVendor.set(w.vendorId, agg);
      if (w.status === 'needs_review') unconfirmed.push(`L${li.line} (${short(vname(w.vendorId))})`);
      if (w.status === 'inferred') inferred.push(`L${li.line}`);
    }
    rows.push([
      li.line,
      li.description,
      li.annualQty,
      w ? vname(w.vendorId) : 'No eligible price',
      w ? r2(w.landed as number) : null,
      w ? Math.round(w.annualValue || 0) : null,
      w ? w.status : null,
      w ? w.flags.join('; ') : '',
    ]);
  }
  const summary: AnalystOpResult['summary'] = {
    total_annual_landed_inr: Math.round(a.total),
    total_crore: Math.round(a.total / 1e4) / 1e3,
    lines_covered: lines.length - a.uncovered.length,
    lines_total: lines.length,
    vendors_used: byVendor.size,
  };
  for (const [vid, agg] of byVendor) {
    summary[`value_${short(vname(vid))}`] = Math.round(agg.value);
    summary[`lines_${short(vname(vid))}`] = agg.lines;
  }
  const assumptions = [
    `Basis: landed cost (₹ per unit excl. GST + freight) × annual quantity; cheapest eligible vendor per line; ${filtersText(f, p, n, lines)}.`,
    ...eligibilityNotes(n, f),
    ...vendorContextNotes(n, new Set(byVendor.keys())),
  ];
  if (a.vendorSet) assumptions.push(`Best vendor combination found: ${a.vendorSet.map(vname).join(' + ')} (all combinations checked).`);
  const outliersSkipped = lines
    .flatMap((li) => n.vendors.map((v) => n.cells.get(cellKey(v.vendorId, li.line))))
    .filter((c): c is NormalizedCell => Boolean(c && c.isOutlier && c.status !== 'confirmed'));
  if (outliersSkipped.length) {
    assumptions.push(
      `Suspected errors excluded from winning until confirmed: ${outliersSkipped.map((c) => `${short(vname(c.vendorId))} L${c.line} (${inr(c.unitPrice)})`).join(', ')}.`
    );
  }
  if (inferred.length) assumptions.push(`${inferred.length} winning value(s) are inferred from rules/last year's contract: ${inferred.join(', ')}.`);
  const warnings: string[] = [];
  if (a.uncovered.length) warnings.push(`No eligible price for line(s) ${a.uncovered.join(', ')} — the total excludes them.`);
  if (p.fxUsdInr !== undefined) {
    const reconverted = lines
      .flatMap((li) => n.vendors.map((v) => n.cells.get(cellKey(v.vendorId, li.line))))
      .filter((c): c is NormalizedCell => Boolean(c && c.steps.some((s) => /what-if scenario/.test(s))));
    if (reconverted.length) {
      assumptions.push(`What-if: ${reconverted.length} USD-quoted value(s) re-converted at ₹${p.fxUsdInr} per USD.`);
    } else {
      warnings.push(`What-if exchange rate ₹${p.fxUsdInr} had no effect: no USD-quoted prices were found to re-convert.`);
    }
  }
  if (unconfirmed.length) {
    warnings.push(
      `${unconfirmed.length} winning value(s) still need buyer review: ${unconfirmed.join(', ')}. Treat this award as provisional until they are confirmed.`
    );
  }
  const chart: AnalystChartData = {
    title: 'Annual landed value by vendor',
    categories: Array.from(byVendor.keys()).map((vid) => short(vname(vid))),
    series: [{ name: 'Annual landed value (₹ Cr)', values: Array.from(byVendor.values()).map((x) => r2(x.value / 1e7)) }],
    unit: '₹ Cr',
  };
  return {
    id,
    op,
    label,
    params: p,
    summary,
    table: {
      columns: ['Line', 'Item', 'Qty/yr', 'Awarded to', 'Landed ₹/unit', 'Annual ₹', 'Status', 'Flags'],
      rows,
    },
    assumptions,
    warnings,
    chart,
    award: {
      lines: lines.map((li) => {
        const w = a.winners.get(li.line) || null;
        return {
          line: li.line,
          vendorId: w?.vendorId ?? null,
          landed: w?.landed ?? null,
          annualValue: w?.annualValue ?? null,
          status: w?.status ?? null,
        };
      }),
      total: a.total,
      filtersText: filtersText(f, p, n, lines),
    },
  };
}

function toNumSafe(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const m = String(v ?? '').replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

function findVendor(n: NormalizationResult, idOrName: string | undefined): VendorSummary | undefined {
  if (!idOrName) return undefined;
  const t = idOrName.toLowerCase();
  return (
    n.vendors.find((v) => v.vendorId.toLowerCase() === t) ||
    n.vendors.find((v) => v.name.toLowerCase().includes(t)) ||
    n.vendors.find((v) => t.includes(v.name.split(/\s+/)[0].toLowerCase()))
  );
}

export function executePlan(plan: AnalystPlan, env: ExecuteEnv): AnalystOpResult[] {
  const cache = new Map<string, NormalizationResult>();
  const results: AnalystOpResult[] = [];
  const byId = new Map<string, AnalystOpResult>();

  for (const op of plan.operations.slice(0, 8)) {
    const p = op.params || {};
    let res: AnalystOpResult;
    try {
      res = runOp(op, p, env, cache, byId);
    } catch (e) {
      res = {
        id: op.id,
        op: op.op,
        label: op.label,
        params: p,
        summary: {},
        table: null,
        assumptions: [],
        warnings: [],
        error: e instanceof Error ? e.message : String(e),
      };
    }
    results.push(res);
    byId.set(op.id, res);
  }
  return results;
}

function runOp(
  op: AnalystPlanOp,
  p: AnalystOpParams,
  env: ExecuteEnv,
  cache: Map<string, NormalizationResult>,
  byId: Map<string, AnalystOpResult>
): AnalystOpResult {
  const n = normFor(env, p, cache);
  const lines = selectLines(n, p);
  const vname = (vid: string) => n.vendors.find((v) => v.vendorId === vid)?.name || vid;

  switch (op.op) {
    case 'split_award': {
      const f = filtersFrom(p, n);
      const a = p.maxVendors ? bestWithMaxVendors(n, lines, f, p.maxVendors) : cheapest(n, lines, f);
      return awardResult(op.id, op.label, op.op, p, n, lines, f, a);
    }

    case 'single_vendor_award': {
      const v = findVendor(n, p.vendorId || p.vendorIds?.[0]);
      if (!v) throw new Error(`Unknown vendor "${p.vendorId}"`);
      const f: AwardFilters = { qualityClearedOnly: false, excludeSpecDeviations: Boolean(p.excludeSpecDeviations), excludeUnconfirmed: Boolean(p.excludeUnconfirmed) };
      const a = cheapest(n, lines, f, new Set([v.vendorId]));
      const res = awardResult(op.id, op.label, op.op, p, n, lines, f, a);
      const missing = a.uncovered.map((l) => {
        const c = n.cells.get(cellKey(v.vendorId, l));
        return `L${l}: ${c?.status === 'not_quoted' ? 'not quoted' : c?.reviewReasons[0] || (c?.landed === null ? 'no landed cost' : c?.status || '—')}`;
      });
      if (missing.length) {
        // One clear warning instead of two overlapping ones
        res.warnings = res.warnings.filter((w) => !/^No eligible price for line/.test(w));
        res.warnings.unshift(
          `${v.name} can supply only ${lines.length - a.uncovered.length} of ${lines.length} lines; the total excludes: ${missing.join(' · ')}.`
        );
      }
      res.summary.vendor = v.name;
      res.summary.quality_gate = v.gate?.status ?? 'UNVERIFIED';
      return res;
    }

    case 'compare': {
      const L = byId.get(p.leftOpId || '');
      const R = byId.get(p.rightOpId || '');
      if (!L || !R) throw new Error('compare needs two earlier operations (leftOpId, rightOpId)');
      const lt = Number(L.summary.total_annual_landed_inr ?? NaN);
      const rt = Number(R.summary.total_annual_landed_inr ?? NaN);
      const summary: AnalystOpResult['summary'] = {
        left_total_inr: Math.round(lt),
        right_total_inr: Math.round(rt),
        left_total_crore: Math.round(lt / 1e4) / 1e3,
        right_total_crore: Math.round(rt / 1e4) / 1e3,
        difference_inr: Math.round(rt - lt),
        difference_lakh: Math.round((rt - lt) / 1e4) / 10,
        difference_pct: lt ? r2(((rt - lt) / lt) * 100) : null,
      };
      const warnings: string[] = [];
      const assumptions: string[] = [`Left: ${L.label}. Right: ${R.label}.`];
      const rows: Array<Array<string | number | null>> = [];
      if (L.award && R.award) {
        const lmap = new Map(L.award.lines.map((x) => [x.line, x]));
        const rmap = new Map(R.award.lines.map((x) => [x.line, x]));
        const common = L.award.lines.filter((x) => x.annualValue !== null && rmap.get(x.line)?.annualValue != null).map((x) => x.line);
        const lc = common.reduce((s, l) => s + (lmap.get(l)!.annualValue || 0), 0);
        const rc = common.reduce((s, l) => s + (rmap.get(l)!.annualValue || 0), 0);
        const lCov = L.award.lines.filter((x) => x.annualValue !== null).length;
        const rCov = R.award.lines.filter((x) => x.annualValue !== null).length;
        if (lCov !== rCov) {
          warnings.push(
            `Not like-for-like: "${L.label}" covers ${lCov} lines, "${R.label}" covers ${rCov}. On the ${common.length} lines both cover, the difference is ${inr(rc - lc, 0)} (${lc ? r2(((rc - lc) / lc) * 100) : 0}%).`
          );
          summary.common_lines = common.length;
          summary.left_common_inr = Math.round(lc);
          summary.right_common_inr = Math.round(rc);
          summary.difference_common_inr = Math.round(rc - lc);
          summary.difference_common_pct = lc ? r2(((rc - lc) / lc) * 100) : null;
        }
        for (const x of L.award.lines) {
          const y = rmap.get(x.line);
          if (x.vendorId !== y?.vendorId || (x.annualValue ?? 0) !== (y?.annualValue ?? 0)) {
            rows.push([
              x.line,
              x.vendorId ? short(vname(x.vendorId)) : '—',
              x.annualValue !== null ? Math.round(x.annualValue) : null,
              y?.vendorId ? short(vname(y.vendorId)) : '—',
              y?.annualValue != null ? Math.round(y.annualValue) : null,
              x.annualValue !== null && y?.annualValue != null ? Math.round(y.annualValue - x.annualValue) : null,
            ]);
          }
        }
      }
      return {
        id: op.id,
        op: op.op,
        label: op.label,
        params: p,
        summary,
        table: rows.length
          ? { columns: ['Line', `Left: vendor`, 'Left annual ₹', 'Right: vendor', 'Right annual ₹', 'Change ₹'], rows }
          : null,
        assumptions,
        warnings,
        chart: {
          title: 'Total annual landed value',
          categories: [L.label, R.label],
          series: [{ name: '₹ Cr', values: [r2(lt / 1e7), r2(rt / 1e7)] }],
          unit: '₹ Cr',
        },
      };
    }

    case 'vendor_summary': {
      const vs = n.vendors.filter((v) => !p.vendorIds?.length || p.vendorIds.includes(v.vendorId));
      return {
        id: op.id,
        op: op.op,
        label: op.label,
        params: p,
        summary: {
          vendors_passing_cleanly: vs.filter((v) => v.gate?.status === 'PASS').length,
          vendors_passing_with_warnings: vs.filter((v) => v.gate?.status === 'PASS WITH WARNINGS').length,
          vendors_failing: vs.filter((v) => v.gate?.status === 'FAIL').length,
          vendors_unverified: vs.filter((v) => v.hasResponse && (!v.gate || v.gate.status === 'UNVERIFIED')).length,
          eligible_for_award: vs.filter((v) => isQualityCleared(v)).map((v) => v.name).join(', ') || 'none',
          ...Object.fromEntries(vs.map((v) => [`gate_${short(v.name)}`, v.gate?.status ?? (v.hasResponse ? 'UNVERIFIED' : 'NO RESPONSE')])),
        },
        table: {
          columns: ['Vendor', 'Quality gate', 'Gate reasons', 'Lines priced', 'Annual landed ₹ (priced lines)', 'Values needing review', 'Key flags'],
          rows: vs.map((v) => [
            v.name,
            v.gate?.status ?? (v.hasResponse ? 'UNVERIFIED' : 'NO RESPONSE'),
            (v.gate?.reasons || []).join('; '),
            v.linesPriced,
            v.landedLinesCount ? Math.round(v.landedTotal) : null,
            v.unconfirmedCount,
            v.flags.filter((f) => f.severity !== 'info').map((f) => f.label).join('; '),
          ]),
        },
        assumptions: [
          'Mandatory gate: valid ISO 9001 on award date, in-house BCT/ECT lab, rejections < 5,000 ppm (from the RFx).',
          'Vendor totals cover only the lines each vendor priced, so they are not directly comparable.',
        ],
        warnings: [],
        chart: {
          title: 'Annual landed value of priced lines (₹ Cr)',
          categories: vs.filter((v) => v.landedLinesCount).map((v) => short(v.name)),
          series: [{ name: '₹ Cr', values: vs.filter((v) => v.landedLinesCount).map((v) => r2(v.landedTotal / 1e7)) }],
          unit: '₹ Cr',
        },
      };
    }

    case 'line_comparison': {
      const metric = p.metric || 'landed';
      const vs = n.vendors.filter((v) => v.hasResponse && (!p.vendorIds?.length || p.vendorIds.includes(v.vendorId)));
      const val = (c: NormalizedCell | undefined) =>
        !c ? null : metric === 'unit' ? c.unitPrice : metric === 'annual' ? (c.annualValue !== null ? Math.round(c.annualValue) : null) : c.landed;
      const rows = lines.map((li) => {
        const cellsRow = vs.map((v) => n.cells.get(cellKey(v.vendorId, li.line)));
        const vals = cellsRow.map(val);
        const present = vals.map((x, i) => ({ x, i })).filter((o) => o.x !== null) as Array<{ x: number; i: number }>;
        const low = present.sort((a, b) => a.x - b.x)[0];
        return [li.line, li.description, ...vals.map((x) => (x === null ? null : r2(x))), low ? short(vs[low.i].name) : '—'];
      });
      const metricLabel = metric === 'unit' ? 'Unit ₹ excl. freight' : metric === 'annual' ? 'Annual ₹' : 'Landed ₹/unit';
      return {
        id: op.id,
        op: op.op,
        label: op.label,
        params: p,
        summary: { lines: lines.length, vendors: vs.length, metric: metricLabel },
        table: { columns: ['Line', 'Item', ...vs.map((v) => short(v.name)), 'Lowest'], rows },
        assumptions: [
          `${metricLabel}, excl. GST. Vendors without a landed cost show blank in landed view.`,
          ...vendorContextNotes(n, new Set(vs.map((v) => v.vendorId))),
        ],
        warnings: lines.length === 0 ? ['No lines matched the filter.'] : [],
        chart: {
          title: `${metricLabel} by line`,
          categories: lines.map((li) => `L${li.line}`),
          series: vs.map((v) => ({
            name: short(v.name),
            values: lines.map((li) => {
              const x = val(n.cells.get(cellKey(v.vendorId, li.line)));
              return x === null ? null : r2(x);
            }),
          })),
          unit: metric === 'annual' ? '₹' : '₹/unit',
        },
      };
    }

    case 'uncertain_values': {
      const vs = new Set(
        n.vendors.filter((v) => (!p.vendorIds?.length || p.vendorIds.includes(v.vendorId)) && (!p.vendorId || findVendor(n, p.vendorId)?.vendorId === v.vendorId)).map((v) => v.vendorId)
      );
      const items: Array<{ c: NormalizedCell; li: RfxLineItem; impact: number }> = [];
      for (const li of lines) {
        for (const vid of vs) {
          const c = n.cells.get(cellKey(vid, li.line));
          if (!c) continue;
          const attention = c.status === 'needs_review' || c.status === 'inferred' || c.isOutlier || c.flags.some((f) => /handwritten|stain|blur|correction|spec deviation/i.test(f));
          if (!attention || c.status === 'confirmed') continue;
          items.push({ c, li, impact: (c.unitPrice || 0) * li.annualQty });
        }
      }
      items.sort((a, b) => (a.c.status === 'needs_review' ? 0 : 1) - (b.c.status === 'needs_review' ? 0 : 1) || b.impact - a.impact);
      const counts: Record<string, number> = {};
      for (const it of items) if (it.c.status === 'needs_review') counts[`needs_review_${short(vname(it.c.vendorId))}`] = (counts[`needs_review_${short(vname(it.c.vendorId))}`] || 0) + 1;
      return {
        id: op.id,
        op: op.op,
        label: op.label,
        params: p,
        summary: {
          needs_review_total: items.filter((i) => i.c.status === 'needs_review').length,
          inferred_total: items.filter((i) => i.c.status === 'inferred').length,
          ...counts,
        },
        table: {
          columns: ['Vendor', 'Line', 'Item', 'Status', 'Value ₹/unit', 'Why'],
          rows: items.slice(0, 60).map((it) => [
            vname(it.c.vendorId),
            it.li.line,
            it.li.description,
            it.c.status,
            it.c.unitPrice !== null ? r2(it.c.unitPrice) : null,
            [...it.c.reviewReasons, ...it.c.flags].join(' | ').slice(0, 300),
          ]),
        },
        assumptions: ['"Needs review" = low confidence, outlier, missing data or needs vendor clarification. "Inferred" = derived from a vendor rule or last year\'s contract.'],
        warnings: [],
      };
    }

    case 'source_lookup': {
      const v = findVendor(n, p.vendorId || p.vendorIds?.[0]);
      if (!v) throw new Error(`Unknown vendor "${p.vendorId}"`);
      const vt = env.vendorTerms.find((t) => t.vendorId === v.vendorId);
      const rows: Array<Array<string | number | null>> = [];
      const topic = (p.topic || '').toLowerCase();
      if (p.lines?.length) {
        for (const l of p.lines) {
          const c = n.cells.get(cellKey(v.vendorId, l));
          if (!c) continue;
          rows.push([`Line ${l} source`, c.sourceSnippet || '—', c.sourceLocation || '—']);
          c.steps.forEach((s, i) => rows.push([`Line ${l} step ${i + 1}`, s, '']));
        }
      }
      const add = (label: string, value: string | null | undefined, snippet?: string | null) => {
        if (value || snippet) rows.push([label, value || '—', snippet || '']);
      };
      const want = (k: string) => !topic || topic.includes(k);
      if (vt) {
        if (want('discount')) (vt.discounts || []).forEach((d) => add(`Discount ${d.percent}%${d.conditional ? ' (conditional)' : ''}`, `${d.description}${d.condition ? ` — condition: ${d.condition}` : ''}; ${d.conditional ? 'NOT applied' : 'applied'}`, d.sourceSnippet));
        if (want('freight')) add('Freight', vt.freight ? `${vt.freight.basis}${vt.freight.value !== null ? ` ${vt.freight.value}` : ''}` : null, vt.freight?.sourceSnippet);
        if (want('gst') || want('tax')) add('GST basis', vt.gstBasis?.value, vt.gstBasis?.sourceSnippet);
        if (want('fx') || want('currency') || want('exchange')) add('Exchange rate', vt.fxRateUsed ? `₹${vt.fxRateUsed.rate} (${vt.fxRateUsed.date})` : null, vt.fxRateUsed?.sourceSnippet);
        if (want('payment')) add('Payment terms', vt.paymentTerms?.value, vt.paymentTerms?.sourceSnippet);
        if (want('valid')) add('Validity', vt.validityUntil?.value, vt.validityUntil?.sourceSnippet);
        if (want('moq')) add('MOQ', vt.moq?.value, vt.moq?.sourceSnippet);
        if (want('charge') || want('tool') || want('die') || want('plate')) (vt.oneTimeCharges || []).forEach((o) => add('One-time charge', `${o.description}: ₹${o.amount}`, o.sourceSnippet));
        if (want('spec') || want('deviation')) (vt.specDeviations || []).forEach((s) => add(`Spec deviation${s.rfxLine ? ` L${s.rfxLine}` : ''}`, s.description, s.sourceSnippet));
        if (want('price variation') || want('variation')) add('Price variation', vt.priceVariationClause?.value, vt.priceVariationClause?.sourceSnippet);
        if (want('rule') || want('last year') || want('kg')) (vt.rateRules || []).forEach((r) => add(`Rate rule: ${r.appliesTo}`, `${r.rate ?? ''} ${r.basis}`, r.source));
      }
      return {
        id: op.id,
        op: op.op,
        label: op.label,
        params: p,
        summary: { vendor: v.name, items_found: rows.length },
        table: { columns: ['What', 'Value', 'Exact source text'], rows },
        assumptions: ['Source text is exactly as extracted from the vendor document; click the cell in Comparison to see the original file.'],
        warnings: rows.length === 0 ? ['Nothing found for that topic in this vendor\'s response.'] : [],
      };
    }

    case 'questionnaire': {
      const vs = n.vendors.filter((v) => v.hasResponse && (!p.vendorIds?.length || p.vendorIds.includes(v.vendorId)));
      const qids = Array.from(new Set(env.questionnaireAnswers.map((a) => a.questionId.toUpperCase()))).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
      const pick = (vid: string, q: string) => {
        const list = env.questionnaireAnswers.filter((a) => a.vendorId === vid && a.questionId.toUpperCase() === q);
        return list.find((a) => a.responseId) || list[0];
      };
      return {
        id: op.id,
        op: op.op,
        label: op.label,
        params: p,
        summary: Object.fromEntries(vs.map((v) => [`gate_${short(v.name)}`, v.gate?.status ?? 'UNVERIFIED'])),
        table: {
          columns: ['Question', ...vs.map((v) => short(v.name))],
          rows: [
            ['Quality gate', ...vs.map((v) => `${v.gate?.status ?? 'UNVERIFIED'}${v.gate?.reasons?.length ? ` — ${v.gate.reasons.join('; ')}` : ''}`)],
            ...qids.map((q) => [
              q,
              ...vs.map((v) => {
                const a = pick(v.vendorId, q);
                return a ? `${a.result.toUpperCase()}: ${a.answerText}${a.source === "previous year's records" ? ' (from last year)' : ''}` : '—';
              }),
            ]),
          ],
        },
        assumptions: ['Gate results are computed by code from the answers and certificates, not by AI.'],
        warnings: [],
      };
    }

    case 'savings_vs_last_year': {
      const f = filtersFrom(p, n);
      const a = cheapest(n, lines, f);
      const hist = env.baseInput.historical;
      const rows: Array<Array<string | number | null>> = [];
      let ly = 0;
      let now = 0;
      let compared = 0;
      const noHistory: number[] = [];
      const increases: number[] = [];
      for (const li of lines) {
        const w = a.winners.get(li.line);
        const last = lastYearPriceForLine(hist, li);
        if (!w || last.landed === null) {
          if (last.landed === null) noHistory.push(li.line);
          rows.push([li.line, li.description, last.landed, w?.landed ?? null, w ? short(vname(w.vendorId)) : '—', null, null]);
          continue;
        }
        compared += 1;
        const lyA = last.landed * li.annualQty;
        const nowA = (w.landed as number) * li.annualQty;
        ly += lyA;
        now += nowA;
        if (nowA > lyA) increases.push(li.line);
        rows.push([li.line, li.description, last.landed, w.landed, short(vname(w.vendorId)), r2((last.landed - (w.landed as number))), Math.round(lyA - nowA)]);
      }
      return {
        id: op.id,
        op: op.op,
        label: op.label,
        params: p,
        summary: {
          lines_compared: compared,
          last_year_annual_inr: Math.round(ly),
          new_award_annual_inr: Math.round(now),
          saving_inr: Math.round(ly - now),
          saving_pct: ly ? r2(((ly - now) / ly) * 100) : null,
          lines_without_history: noHistory.length,
          lines_with_increase: increases.length,
        },
        table: { columns: ['Line', 'Item', 'Last year landed ₹', 'New landed ₹', 'Awarded to', 'Saving ₹/unit', 'Annual saving ₹'], rows },
        assumptions: [
          "Last year = incumbent's CY2026 rate contract (board ₹/kg × spec weight + printing adder, or fixed per-piece rate) + last year's freight per kg.",
          `New = cheapest eligible landed price per line; ${filtersText(f, p, n, lines)}.`,
          'Both at CY2027 annual quantities.',
        ],
        warnings: [
          ...(noHistory.length ? [`No last-year price for line(s) ${noHistory.join(', ')} (new items or not covered) — excluded from the savings figure.`] : []),
          ...(increases.length ? [`Price went up vs last year on line(s) ${increases.join(', ')}.`] : []),
        ],
        chart: {
          title: 'Annual saving vs last year by line (₹ lakh)',
          categories: rows.filter((r) => r[6] !== null).map((r) => `L${r[0]}`),
          series: [{ name: 'Saving ₹ lakh', values: rows.filter((r) => r[6] !== null).map((r) => r2((r[6] as number) / 1e5)) }],
          unit: '₹ lakh',
        },
      };
    }

    case 'clarification_items': {
      const vs = n.vendors.filter((v) => v.hasResponse && (!p.vendorIds?.length || p.vendorIds.includes(v.vendorId)) && (!p.vendorId || findVendor(n, p.vendorId)?.vendorId === v.vendorId));
      const rows: Array<Array<string | number | null>> = [];
      const rfxPay = n.lineItems.length ? env.baseInput.rfx?.terms?.payment || '' : '';
      for (const v of vs) {
        const devLines: number[] = [];
        for (const li of n.lineItems) {
          const c = n.cells.get(cellKey(v.vendorId, li.line));
          if (!c) continue;
          const item = `Line ${li.line} (${li.itemCode} ${li.description})`;
          if (c.isSpecDeviation) devLines.push(li.line);
          if (c.status === 'not_quoted') {
            rows.push([v.name, item, 'Not quoted — please quote a price, or confirm you will not supply this item.', 'Not quoted']);
            continue;
          }
          if (c.status !== 'needs_review') continue;
          const why = c.reviewReasons.join(' ');
          const quoted = c.qv?.rawPriceText && c.qv.rawPriceText !== '—' ? c.qv.rawPriceText : null;
          let ask: string;
          if (c.isOutlier) {
            ask = `Your quoted price${quoted ? ` (${quoted})` : ''} looks very different from the market for this item. Please confirm the correct price.`;
          } else if (/new item|not in last year/i.test(why)) {
            ask = `This item was not covered by last year's rates. Please quote a price${Number(li.colours) > 0 ? ` including ${li.colours}-colour printing` : ''}.`;
          } else if (/printing/i.test(why)) {
            ask = `Please confirm the price including ${li.colours}-colour printing.`;
          } else if (c.flags.some((f) => /handwritten|correction/i.test(f))) {
            ask = `Your document shows a handwritten correction for this price${quoted ? ` (${quoted})` : ''}. Please confirm the final price in writing.`;
          } else if (c.flags.some((f) => /stain|blur|obscur|illegible/i.test(f)) || /obscur|stain|blur|unclear|illegible|partly/i.test(why)) {
            ask = `We could not read this price clearly in your document${quoted ? ` (it appears to be ${quoted})` : ''}. Please confirm it.`;
          } else if (/slab|tier/i.test(why)) {
            ask = 'Please confirm which quantity slab applies at our monthly release volume.';
          } else if (/more than one price/i.test(why)) {
            ask = 'We found more than one price for this item in your quotation. Please confirm which one applies.';
          } else {
            ask = `Please confirm the price for this item${quoted ? ` (we read ${quoted})` : ''}.`;
          }
          rows.push([v.name, item, ask, why.slice(0, 200)]);
        }
        const vtv = env.vendorTerms.find((t) => t.vendorId === v.vendorId);
        for (const sd of vtv?.specDeviations || []) {
          const ln = sd.rfxLine !== null && sd.rfxLine !== undefined ? Number(sd.rfxLine) : null;
          if (ln !== null && devLines.includes(ln)) continue;
          if (/(?:as per|same as|conforms? to)\s+(?:the\s+)?(?:rfq|rfx|spec)/i.test(sd.description || '') || !sd.description) continue;
          if (ln !== null) {
            devLines.push(ln);
          } else {
            rows.push([
              v.name,
              'Specification',
              `Your offer notes: "${sd.description.slice(0, 160)}". Please confirm whether you can supply exactly as specified in our RFx, and at what price.`,
              'Spec deviation (no line number)',
            ]);
          }
        }
        devLines.sort((a, b) => a - b);
        if (devLines.length) {
          rows.push([
            v.name,
            `Specification on line${devLines.length > 1 ? 's' : ''} ${devLines.join(', ')}`,
            'Your offer differs from the specification in our RFx. Please confirm whether you can supply exactly as specified, and at what price.',
            'Spec deviation',
          ]);
        }
        // Ask for the vendor's own freight figure whenever their terms don't give one — even if the buyer has
        // entered an assumption in Settings (an assumption is not a quote).
        const fr = vtv?.freight;
        const frText = `${fr?.sourceSnippet || ''}`;
        const vendorGaveFreightFigure =
          !!fr &&
          (fr.basis === 'included' ||
            ((fr.basis === 'percent_estimate' || fr.basis === 'per_kg') && toNumSafe(fr.value) !== null) ||
            /\d+(?:\.\d+)?\s*%|(?:rs\.?|₹|inr)\s*\d+(?:\.\d+)?\s*(?:\/|per)\s*kg/i.test(frText));
        if (!vendorGaveFreightFigure && !v.usesPreviousContract) {
          rows.push([v.name, 'Freight', 'Please give us a freight estimate for delivery to our Chakan plant (₹ per kg, or % of order value).', fr ? `Vendor terms: ${fr.basis}` : 'No freight terms']);
        }
        for (const f of v.flags) {
          const L = f.label;
          if (/freight unknown/i.test(L)) continue;
          else if (/missing document/i.test(L)) rows.push([v.name, 'Missing attachment', `Your email mentions "${f.detail.split(' — ')[0]}" but it was not attached. Please send it.`, f.detail]);
          else if (/validity expired/i.test(L)) rows.push([v.name, 'Quote validity', 'The validity of your quotation has lapsed. Please confirm your prices remain valid for at least 90 days.', f.detail]);
          else if (/^payment/i.test(L)) rows.push([v.name, 'Payment terms', `Our RFx asks for ${rfxPay || 'the stated payment terms'}. Please confirm whether you can accept these terms.`, f.detail]);
          else if (/last year/i.test(L) && !/freight/i.test(L)) rows.push([v.name, 'Pricing basis', 'You referred to last year\'s rates for some items. Please confirm those rates still apply for the full contract period.', f.detail]);
        }
        for (const reason of v.gate && v.gate.status !== 'PASS' ? v.gate.reasons : []) {
          const r = reason.replace(/^Q\d+:\s*/i, '');
          let ask: string | null = null;
          if (/no questionnaire|not provided any|no .*supporting certificates/i.test(r) && !/^Q\d/i.test(reason)) {
            rows.push([v.name, 'Quality documents', 'Please complete and return the supplier quality questionnaire from our RFx.', reason]);
            rows.push([v.name, 'Quality documents', 'Please send a copy of your current ISO 9001 certificate.', reason]);
            rows.push([v.name, 'Quality documents', 'Please confirm whether you have an in-house BCT/ECT/burst testing lab.', reason]);
            rows.push([v.name, 'Quality documents', 'Please share your customer rejection rate for the last 12 months (in ppm).', reason]);
            continue;
          }
          if (/^Q1/i.test(reason)) {
            if (/expired (?:on|before)|has expired|already expired/i.test(r) || (/expired/i.test(r) && !/expires|expiring|valid on contract start/i.test(r))) {
              ask = 'Your ISO 9001 certificate appears to have expired. Please send your renewed certificate.';
            } else if (/expires|expiring|mid-contract|during (?:the )?contract|before (?:the )?contract end/i.test(r)) {
              ask = 'Your ISO 9001 certificate expires during the contract period. Please share your renewal plan or the renewed certificate when available.';
            } else {
              ask = 'Please send a copy of your current ISO 9001 certificate.';
            }
          } else if (/^Q2/i.test(reason)) {
            ask = /fail|no in-house/i.test(r)
              ? 'Our RFx requires an in-house BCT/ECT testing lab. Please confirm your testing arrangements.'
              : 'Please confirm whether you have an in-house BCT/ECT/burst testing lab.';
          } else if (/^Q3/i.test(reason)) {
            ask = /exceed|fail/i.test(r)
              ? 'Your stated rejection rate is above our 5,000 ppm limit. Please share your current figure and improvement plan.'
              : 'Please share your customer rejection rate for the last 12 months (in ppm).';
          } else if (/^Q(?:[4-9]|1[01])/i.test(reason) && !/stale|last year/i.test(r)) {
            ask = null;
          } else if (/stale|last year/i.test(r)) {
            ask = 'Please send an updated quality questionnaire for this RFx (we only have last year\'s answers).';
          }
          if (ask) rows.push([v.name, 'Quality documents', ask, reason]);
        }
      }
      // de-duplicate identical asks per vendor
      const seen = new Set<string>();
      const deduped = rows.filter((row) => {
        const k = `${row[0]}|${row[1]}|${row[2]}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      return {
        id: op.id,
        op: op.op,
        label: op.label,
        params: p,
        summary: Object.fromEntries(vs.map((v) => [`issues_${short(v.name)}`, deduped.filter((r) => r[0] === v.name).length])),
        table: { columns: ['Vendor', 'Item', 'Question for the vendor', 'Internal note'], rows: deduped },
        assumptions: ['Questions come from the review queue, vendor flags and quality-gate reasons. Internal notes (e.g. late submission, MSME status) are not sent to vendors.'],
        warnings: [],
      };
    }

    default:
      throw new Error(`Unknown operation "${(op as AnalystPlanOp).op}"`);
  }
}

// ---------------------------------------------------------------------------
// Number verification: every figure in the narrative must trace to a computed result
// ---------------------------------------------------------------------------

function collectKnownNumbers(results: AnalystOpResult[]): number[] {
  const out: number[] = [];
  const pushText = (t: string) => {
    for (const m of t.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
      const n = Number(m[0].replace(/,/g, ''));
      if (Number.isFinite(n)) out.push(n);
    }
  };
  for (const r of results) {
    for (const v of Object.values(r.summary)) {
      if (typeof v === 'number') out.push(v);
      else if (typeof v === 'string') pushText(v);
    }
    for (const row of r.table?.rows || []) {
      for (const v of row) {
        if (typeof v === 'number') out.push(v);
        else if (typeof v === 'string') pushText(v);
      }
    }
    r.assumptions.forEach(pushText);
    r.warnings.forEach(pushText);
    for (const s of r.chart?.series || []) for (const v of s.values) if (typeof v === 'number') out.push(v);
    if (r.award) out.push(r.award.total);
  }
  return out;
}

export function verifyNumbers(text: string, results: AnalystOpResult[]): NumberCheck {
  const known = collectKnownNumbers(results);
  const tokens = Array.from(
    text.matchAll(/(₹\s*)?(\d[\d,]*(?:\.\d+)?)\s*(crores?|cr\b|lakhs?|lacs?|%|percent)?/gi)
  );
  let total = 0;
  let verified = 0;
  const unverified: string[] = [];
  for (const t of tokens) {
    const raw = t[2];
    const value = Number(raw.replace(/,/g, ''));
    if (!Number.isFinite(value)) continue;
    const unit = (t[3] || '').toLowerCase();
    // Ignore years, dates and tiny counting numbers that aren't figures
    if (!t[1] && !unit && (value >= 1900 && value <= 2100)) continue;
    if (!t[1] && !unit && Number.isInteger(value) && value <= 31) continue;
    total += 1;
    const dp = raw.includes('.') ? raw.split('.')[1].length : 0;
    const mult = /^cr/.test(unit) ? 1e7 : /^(lakh|lac)/.test(unit) ? 1e5 : 1;
    const target = value * mult;
    const tol = Math.max(0.5 * Math.pow(10, -dp) * mult, Math.abs(target) * 0.0005);
    const ok = known.some(
      (k) =>
        Math.abs(k - target) <= tol ||
        Math.abs(Math.abs(k) - Math.abs(target)) <= tol || // sign-agnostic (savings vs increase)
        (unit === '' && t[1] && Math.abs(k / 1e7 - value) <= 0.5 * Math.pow(10, -dp)) // "₹3.86" meaning crores
    );
    if (ok) verified += 1;
    else unverified.push(t[0].trim());
  }
  return { total, verified, unverified: Array.from(new Set(unverified)) };
}

/** Compact results for the narration call (keeps the prompt small). */
export function compactResultsForNarration(results: AnalystOpResult[]) {
  return results.map((r) => ({
    id: r.id,
    op: r.op,
    label: r.label,
    error: r.error,
    summary: r.summary,
    assumptions: r.assumptions,
    warnings: r.warnings,
    table: r.table
      ? {
          columns: r.table.columns,
          rows: r.table.rows.slice(0, 40),
          truncated: r.table.rows.length > 40 ? r.table.rows.length - 40 : 0,
        }
      : null,
  }));
}

/** Build chart data for the plan's chart request. */
export function chartFor(plan: AnalystPlan, results: AnalystOpResult[]): AnalystChartData | null {
  if (!plan.chart || plan.chart.type === 'none') return null;
  const r = results.find((x) => x.id === plan.chart!.fromOpId) || results.find((x) => x.chart);
  if (!r?.chart) return null;
  return { ...r.chart, title: plan.chart.title || r.chart.title };
}

// ---------------------------------------------------------------------------
// Instant summary written by code (shown immediately; the AI write-up replaces it if it arrives in time)
// ---------------------------------------------------------------------------

const crS = (n: unknown) => (typeof n === 'number' ? `₹${(n / 1e7).toFixed(3)} Cr` : '—');
const inrS = (n: unknown) => (typeof n === 'number' ? `₹${Math.round(n).toLocaleString('en-IN')}` : '—');

export function quickSummary(results: AnalystOpResult[]): { answer: string; keyNumbers: Array<{ label: string; value: string }> } {
  const parts: string[] = [];
  const keys: Array<{ label: string; value: string }> = [];
  for (const r of results) {
    if (r.error) {
      parts.push(`- ${r.label}: could not be calculated (${r.error}).`);
      continue;
    }
    const s = r.summary;
    switch (r.op) {
      case 'split_award':
      case 'single_vendor_award': {
        const vendors = Object.keys(s)
          .filter((k) => k.startsWith('value_'))
          .map((k) => `${k.slice(6)} ${s[`lines_${k.slice(6)}`]} lines (${crS(s[k])})`);
        parts.push(
          `**${r.label}:** ${crS(s.total_annual_landed_inr)} per year, ${s.lines_covered} of ${s.lines_total} lines covered${vendors.length ? ` — ${vendors.join(', ')}` : ''}.`
        );
        if (keys.length < 4) keys.push({ label: r.label, value: crS(s.total_annual_landed_inr) });
        break;
      }
      case 'compare': {
        const d = Number(s.difference_inr);
        const dc = Number(s.difference_common_inr);
        parts.push(
          `**${r.label}:** ${crS(s.left_total_inr)} vs ${crS(s.right_total_inr)} — the second is ${inrS(Math.abs(d))} (${Math.abs(Number(s.difference_pct))}%) ${d >= 0 ? 'higher' : 'lower'}.${
            s.common_lines !== undefined
              ? ` But this is not like-for-like: on the ${s.common_lines} lines both cover, the second is ${inrS(Math.abs(dc))} (${Math.abs(Number(s.difference_common_pct))}%) ${dc >= 0 ? 'higher' : 'lower'}.`
              : ''
          }`
        );
        keys.push({
          label: s.common_lines !== undefined ? 'Difference (like-for-like lines)' : 'Difference',
          value: `${inrS(Math.abs(s.common_lines !== undefined ? dc : d))} ${(s.common_lines !== undefined ? dc : d) >= 0 ? 'higher' : 'lower'}`,
        });
        break;
      }
      case 'vendor_summary': {
        parts.push(`**Quality gate** (eligible for award: ${s.eligible_for_award}):`);
        for (const row of r.table?.rows || []) {
          const reasons = String(row[2] || '').split('; ').filter(Boolean).slice(0, 2).join('; ');
          parts.push(`- **${row[0]}**: ${row[1]}${reasons ? ` — ${reasons}` : ''}`);
        }
        keys.push(
          { label: 'Passing cleanly', value: String(s.vendors_passing_cleanly ?? '—') },
          { label: 'Passing with warnings', value: String(s.vendors_passing_with_warnings ?? '—') },
          { label: 'Failing', value: String(s.vendors_failing ?? '—') },
          { label: 'Unverified', value: String(s.vendors_unverified ?? '—') }
        );
        break;
      }
      case 'uncertain_values': {
        parts.push(`**${s.needs_review_total} value(s) need review** and ${s.inferred_total} are inferred. Most important:`);
        for (const row of (r.table?.rows || []).slice(0, 6)) {
          parts.push(`- ${row[0]} line ${row[1]} (${row[3]}): ${String(row[5] || '').slice(0, 160)}`);
        }
        keys.push({ label: 'Need review', value: String(s.needs_review_total) });
        break;
      }
      case 'source_lookup': {
        parts.push(`**${s.vendor}** — from their own documents:`);
        for (const row of (r.table?.rows || []).slice(0, 8)) {
          parts.push(`- ${row[0]}: ${row[1]}${row[2] ? ` — "${String(row[2]).slice(0, 160)}"` : ''}`);
        }
        break;
      }
      case 'savings_vs_last_year': {
        const sv = Number(s.saving_inr);
        parts.push(
          `**Versus last year** (${s.lines_compared} comparable lines): ${crS(s.last_year_annual_inr)} last year vs ${crS(s.new_award_annual_inr)} now — ${sv >= 0 ? 'saving' : 'increase of'} ${inrS(Math.abs(sv))} (${Math.abs(Number(s.saving_pct))}%).`
        );
        keys.push({ label: sv >= 0 ? 'Saving' : 'Increase', value: inrS(Math.abs(sv)) });
        break;
      }
      case 'clarification_items': {
        const byVendor = new Map<string, number>();
        for (const row of r.table?.rows || []) byVendor.set(String(row[0]), (byVendor.get(String(row[0])) || 0) + 1);
        parts.push(`**Open questions per vendor:** ${Array.from(byVendor).map(([v, n]) => `${v} (${n})`).join(', ')}. Full list in the table below.`);
        break;
      }
      case 'line_comparison':
        parts.push(`**${r.label}:** ${s.lines} line(s) × ${s.vendors} vendor(s), ${s.metric}. See the table and chart below.`);
        break;
      case 'questionnaire':
        parts.push(`**Questionnaire answers** for each vendor are in the table below (pass / fail / warning per question).`);
        break;
    }
  }
  for (const r of results) for (const w of r.warnings.slice(0, 2)) parts.push(`- ⚠ ${w}`);
  return { answer: parts.join('\n'), keyNumbers: keys.slice(0, 4) };
}

/**
 * Clarification emails built by code from the complete issue list (never summarised away by AI).
 * Grouped into prices to confirm, lines not quoted, and documents / compliance.
 */
export function quickEmails(results: AnalystOpResult[], rfxId: string, buyerName: string, replyBy: string) {
  const r = results.find((x) => x.op === 'clarification_items');
  if (!r?.table) return [];
  const byVendor = new Map<string, { prices: string[]; notQuoted: string[]; other: string[] }>();
  for (const row of r.table.rows) {
    const vendor = String(row[0]);
    const item = String(row[1] || '');
    const ask = String(row[2] || '');
    const g = byVendor.get(vendor) || { prices: [], notQuoted: [], other: [] };
    if (/^line \d+/i.test(item) && /^not quoted/i.test(ask)) g.notQuoted.push(item);
    else if (/^line \d+/i.test(item)) g.prices.push(`${item}: ${ask}`);
    else g.other.push(`${item}: ${ask}`);
    byVendor.set(vendor, g);
  }
  const section = (title: string, items: string[], start: number) =>
    items.length ? `${title}\n${items.map((it, i) => `${start + i}. ${it}`).join('\n')}\n` : '';
  return Array.from(byVendor).map(([vendorName, g]) => {
    let n = 1;
    const a = section('Prices to confirm', g.prices, n);
    n += g.prices.length;
    const b = section('Items not quoted (please quote, or confirm you will not supply)', g.notQuoted, n);
    n += g.notQuoted.length;
    const c = section('Terms and documents', g.other, n);
    return {
      vendorName,
      subject: `Clarifications needed — ${rfxId}`,
      body: `Dear ${vendorName} team,\n\nThank you for your quotation against ${rfxId}. Before we can complete our evaluation, please help us with the following:\n\n${[a, b, c]
        .filter(Boolean)
        .join('\n')}\nWe would appreciate your reply by ${replyBy}. Please reply to this email with any documents attached.\n\nRegards,\n${buyerName || 'Category Buyer'}`,
    };
  });
}
