import * as XLSX from 'xlsx';
import type { AnalystOpResult, AnalystTable } from '../types/analyst';
import type { AuditLogEntryDoc, RfxDoc } from '../types/rfx';
import { cellKey, normalizeAll, type NormalizeInput, type NormalizationResult } from './normalize';

function safeName(s: string) {
  return s.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_').slice(0, 60) || 'export';
}

function autoWidth(ws: XLSX.WorkSheet, rows: Array<Array<unknown>>) {
  const widths: number[] = [];
  for (const r of rows) {
    r.forEach((c, i) => {
      const len = Math.min(80, String(c ?? '').length + 2);
      widths[i] = Math.max(widths[i] || 8, len);
    });
  }
  ws['!cols'] = widths.map((w) => ({ wch: w }));
}

function sheet(rows: Array<Array<unknown>>): XLSX.WorkSheet {
  const ws = XLSX.utils.aoa_to_sheet(rows);
  autoWidth(ws, rows);
  return ws;
}

export function exportTableToExcel(title: string, table: AnalystTable, notes: string[] = []) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet([table.columns, ...table.rows]), 'Data');
  if (notes.length) XLSX.utils.book_append_sheet(wb, sheet([['Assumptions & warnings'], ...notes.map((n) => [n])]), 'Notes');
  XLSX.writeFile(wb, `${safeName(title)}.xlsx`);
}

/**
 * Award recommendation workbook: the decision, every line with its source and calculation steps,
 * vendor flags, and the buyer's review decisions from the audit log — a defensible record.
 */
export function exportAwardRecommendation(params: {
  rfx: RfxDoc;
  result: AnalystOpResult;
  baseInput: NormalizeInput;
  base: NormalizationResult;
  auditLog: AuditLogEntryDoc[];
  question: string;
  answer: string;
}) {
  const { rfx, result, baseInput, base, auditLog, question, answer } = params;
  if (!result.award) return;
  const p = result.params || {};
  // Re-run the same scenario so the steps match the numbers in the award
  const n =
    p.fxUsdInr !== undefined || p.assumedFreightPercentForUnknown !== undefined
      ? normalizeAll({
          ...baseInput,
          scenario: {
            ...(p.fxUsdInr !== undefined ? { fxOverrides: { USD: p.fxUsdInr } } : {}),
            ...(p.assumedFreightPercentForUnknown !== undefined ? { unknownFreightPercent: p.assumedFreightPercentForUnknown } : {}),
          },
        })
      : base;
  const vname = (id: string | null) => (id ? n.vendors.find((v) => v.vendorId === id)?.name || id : 'No eligible price');

  const wb = XLSX.utils.book_new();
  const unconfirmed = result.award.lines.filter((l) => l.status === 'needs_review').length;

  XLSX.utils.book_append_sheet(
    wb,
    sheet([
      ['Award recommendation'],
      ['RFx', rfx.rfxId],
      ['Category', rfx.category],
      ['Buyer', `${rfx.buyer?.buyerName || ''} — ${rfx.buyer?.company || ''}`],
      ['Generated', new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST'],
      ['Question', question],
      ['Basis', result.award.filtersText],
      ['Total annual landed value (₹, excl. GST)', Math.round(result.award.total)],
      ['Lines covered', `${result.award.lines.filter((l) => l.vendorId).length} of ${result.award.lines.length}`],
      ['Values still needing buyer review', unconfirmed],
      ['Status', unconfirmed > 0 ? 'PROVISIONAL — confirm the flagged values before award' : 'All winning values extracted, converted, inferred or confirmed'],
      [],
      ['Analyst summary'],
      [answer],
      [],
      ['Assumptions'],
      ...result.assumptions.map((a) => [a]),
      [],
      ['Warnings'],
      ...(result.warnings.length ? result.warnings.map((w) => [w]) : [['None']]),
    ]),
    'Summary'
  );

  const lineRows: Array<Array<unknown>> = [
    ['Line', 'Item code', 'Description', 'Annual qty', 'UoM', 'Awarded to', 'Unit ₹ excl. GST', 'Freight ₹/unit', 'Landed ₹/unit', 'Annual ₹', 'Status', 'Flags', 'Source location', 'Vendor source text'],
  ];
  const stepRows: Array<Array<unknown>> = [['Vendor', 'Line', 'Step', 'Calculation']];
  for (const al of result.award.lines) {
    const li = n.lineItems.find((l) => l.line === al.line)!;
    const c = al.vendorId ? n.cells.get(cellKey(al.vendorId, al.line)) : undefined;
    lineRows.push([
      al.line,
      li?.itemCode,
      li?.description,
      li?.annualQty,
      li?.uom,
      vname(al.vendorId),
      c?.unitPrice ?? null,
      c?.freight ?? null,
      c?.landed ?? null,
      al.annualValue !== null ? Math.round(al.annualValue) : null,
      al.status,
      c?.flags.join('; ') || '',
      c?.sourceLocation || '',
      (c?.sourceSnippet || '').slice(0, 500),
    ]);
    c?.steps.forEach((s, i) => stepRows.push([vname(al.vendorId), al.line, i + 1, s]));
  }
  lineRows.push([], ['', '', 'TOTAL', '', '', '', '', '', '', Math.round(result.award.total)]);
  XLSX.utils.book_append_sheet(wb, sheet(lineRows), 'Award by line');
  XLSX.utils.book_append_sheet(wb, sheet(stepRows), 'Calculation steps');

  const flagRows: Array<Array<unknown>> = [['Vendor', 'Quality gate', 'Gate reasons', 'Flag', 'Detail']];
  for (const v of n.vendors.filter((x) => x.hasResponse)) {
    const reasons = (v.gate?.reasons || []).join('; ');
    if (v.flags.length === 0) flagRows.push([v.name, v.gate?.status ?? 'UNVERIFIED', reasons, '', '']);
    for (const f of v.flags) flagRows.push([v.name, v.gate?.status ?? 'UNVERIFIED', reasons, f.label, f.detail]);
  }
  XLSX.utils.book_append_sheet(wb, sheet(flagRows), 'Vendor flags');

  const audit = auditLog
    .filter((a) => a.actor === 'buyer' || /REVIEW_|SETTINGS|AI_EXTRACT/.test(a.action))
    .slice(0, 500);
  XLSX.utils.book_append_sheet(
    wb,
    sheet([['Timestamp', 'Actor', 'Action', 'Note'], ...audit.map((a) => [a.timestamp, a.actor, a.action, a.note || ''])]),
    'Audit trail'
  );

  XLSX.writeFile(wb, `Award_${safeName(rfx.rfxId)}_${new Date().toISOString().slice(0, 10)}.xlsx`);
}
