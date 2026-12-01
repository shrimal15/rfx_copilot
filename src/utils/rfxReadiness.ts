/**
 * RFx readiness check — deterministic code, no AI.
 * Every issue here is one that later turns into the "quote spreadsheet" mess: vendors choosing their own
 * units, GST-inclusive prices, freight "at actuals", per-kg quotes nobody can convert, and so on.
 */
import type { ReadinessIssue, RfxDraft } from '../types/copilot';
import { parseDateFlexible } from './formatters';

const VAGUE_UOM = /^(lot|lots|job|set of|as required|misc|-|na|n\/a)$/i;

export function checkReadiness(d: RfxDraft, now: Date = new Date()): { issues: ReadinessIssue[]; ready: boolean; score: number } {
  const issues: ReadinessIssue[] = [];
  const add = (i: ReadinessIssue) => issues.push(i);
  const li = d.lineItems || [];

  // ---------------- Line items
  if (li.length === 0) {
    add({ severity: 'blocker', area: 'Line items', message: 'No line items yet.', why: 'Vendors have nothing to quote against.' });
  }
  const noUom = li.filter((l) => !l.uom?.trim()).map((l) => l.line);
  if (noUom.length) {
    add({
      severity: 'blocker',
      area: 'Line items',
      message: `No unit of measure on line${noUom.length > 1 ? 's' : ''} ${noUom.join(', ')}.`,
      why: 'Vendors will pick their own unit (per box, per 100, per kg) — the #1 cause of unusable comparisons.',
      lines: noUom,
    });
  }
  const vagueUom = li.filter((l) => l.uom && VAGUE_UOM.test(l.uom.trim())).map((l) => l.line);
  if (vagueUom.length) {
    add({ severity: 'warning', area: 'Line items', message: `Vague unit ("lot"/"job") on line ${vagueUom.join(', ')}.`, why: 'A "lot" means something different to every vendor.', lines: vagueUom });
  }
  const noQty = li.filter((l) => !l.annualQty || l.annualQty <= 0).map((l) => l.line);
  if (noQty.length) {
    add({
      severity: 'blocker',
      area: 'Line items',
      message: `No annual quantity on line ${noQty.join(', ')}.`,
      why: 'Without volumes you cannot pick quantity slabs or compare annual value.',
      lines: noQty,
    });
  }
  const noSize = li.filter((l) => !l.size?.trim()).map((l) => l.line);
  if (noSize.length) {
    add({ severity: 'blocker', area: 'Line items', message: `No size on line ${noSize.join(', ')}.`, why: 'Vendors match items by size — without it, quotes cannot be matched to lines.', lines: noSize });
  }
  const noWeight = li.filter((l) => l.weightKg === null || l.weightKg === undefined || l.weightKg <= 0).map((l) => l.line);
  if (noWeight.length) {
    add({
      severity: 'warning',
      area: 'Line items',
      message: `No spec weight on line ${noWeight.join(', ')}.`,
      why: 'Vendors often quote ₹/kg; without a spec weight those quotes cannot be converted to a per-piece price.',
      lines: noWeight,
    });
  }
  const aiWeight = li.filter((l) => l.weightSource === 'ai_suggested' && l.weightKg).map((l) => l.line);
  if (aiWeight.length) {
    add({
      severity: 'warning',
      area: 'Line items',
      message: `Spec weight on line ${aiWeight.join(', ')} was estimated by AI from size and board grade.`,
      why: 'Confirm with your packaging spec before sending — every ₹/kg quote will be converted using these weights.',
      lines: aiWeight,
    });
  }
  const noSpec = li.filter((l) => !l.ply?.toString().trim() && !l.construction?.trim()).map((l) => l.line);
  if (noSpec.length) {
    add({ severity: 'warning', area: 'Line items', message: `No ply / board construction on line ${noSpec.join(', ')}.`, why: 'Vendors will offer their own board grade, so prices are not like-for-like.', lines: noSpec });
  }
  const noPrint = li.filter((l) => !l.printDesc?.trim()).map((l) => l.line);
  if (noPrint.length) {
    add({ severity: 'warning', area: 'Line items', message: `Printing not specified on line ${noPrint.join(', ')} (plain or number of colours).`, why: 'Printing adders and plate charges get quoted inconsistently.', lines: noPrint });
  }
  const codes = new Map<string, number[]>();
  li.forEach((l) => {
    const k = l.itemCode?.trim().toLowerCase();
    if (k) codes.set(k, [...(codes.get(k) || []), l.line]);
  });
  const dupes = Array.from(codes.values()).filter((v) => v.length > 1).flat();
  if (dupes.length) {
    add({ severity: 'warning', area: 'Line items', message: `Duplicate item codes on line ${dupes.join(', ')}.`, why: 'Duplicate codes make vendor replies ambiguous.', lines: dupes });
  }

  // ---------------- Commercial terms
  const t = d.terms || ({} as RfxDraft['terms']);
  const cur = (t.currency || '').trim();
  if (!cur || /\b(or|any|\/|either|multiple)\b/i.test(cur)) {
    add({ severity: 'blocker', area: 'Commercial terms', message: 'Quote currency is not fixed to one currency.', why: 'Mixed currencies add FX risk and need an exchange-rate assumption to compare.' });
  }
  if (!/gst|tax/i.test(`${t.priceBasis} ${t.gstBasis}`) || !/excl|exclusive|extra|inclusive|incl/i.test(`${t.priceBasis} ${t.gstBasis}`)) {
    add({ severity: 'warning', area: 'Commercial terms', message: 'GST basis not stated (inclusive or exclusive).', why: 'One GST-inclusive quote looks 18% more expensive than it is.' });
  }
  if (!t.freightBasis?.trim() || /at actuals|extra|tbd|as applicable/i.test(t.freightBasis)) {
    add({
      severity: 'warning',
      area: 'Commercial terms',
      message: 'Freight basis is open ("extra"/"at actuals" or blank).',
      why: 'Ask for delivered (FOR plant) prices, or a freight figure — otherwise landed cost cannot be compared.',
    });
  }
  if (!t.payment?.trim()) add({ severity: 'warning', area: 'Commercial terms', message: 'Payment terms not stated.', why: 'Vendors price in their own credit terms; working-capital impact differs.' });
  if (!t.validity?.trim()) add({ severity: 'warning', area: 'Commercial terms', message: 'Quote validity not stated.', why: 'Short validity can lapse before award, forcing a re-quote.' });
  if (!t.releases?.trim()) add({ severity: 'info', area: 'Commercial terms', message: 'Release pattern (e.g. monthly, annual ÷ 12) not stated.', why: 'Vendors quote quantity slabs per lot; the release size decides which slab applies.' });

  // ---------------- Logistics
  const dl = parseDateFlexible(d.deadline);
  if (!dl) {
    add({ severity: 'blocker', area: 'Logistics', message: 'No submission deadline.', why: 'Late submissions cannot be identified fairly.' });
  } else if (dl.getTime() < now.getTime()) {
    add({ severity: 'blocker', area: 'Logistics', message: 'Submission deadline is in the past.', why: 'Set a future deadline before sending.' });
  }
  if ((d.invitedVendors || []).length < 3) {
    add({ severity: 'warning', area: 'Logistics', message: `Only ${(d.invitedVendors || []).length} vendor(s) invited.`, why: 'Fewer than 3 bids weakens price discovery.' });
  }
  const noEmail = (d.invitedVendors || []).filter((v) => !/@/.test(v.email || '')).map((v) => v.name);
  if (noEmail.length) add({ severity: 'warning', area: 'Logistics', message: `No email for: ${noEmail.join(', ')}.`, why: 'They cannot be sent the RFx.' });

  // ---------------- Questionnaire
  const q = d.questionnaire || [];
  if (q.length === 0) {
    add({ severity: 'warning', area: 'Questionnaire', message: 'No supplier questionnaire.', why: 'Quality cannot be compared or gated.' });
  } else {
    const isMandatory = (x: { type: string; rule: string }) => x.type === 'mandatory' || /^\s*mandatory\b/i.test(x.rule || '');
    const isScored = (x: { type: string; rule: string }) => x.type === 'scored' || /^\s*scored\b/i.test(x.rule || '');
    if (!q.some(isMandatory)) {
      add({ severity: 'warning', area: 'Questionnaire', message: 'No mandatory (pass/fail) criteria.', why: 'Without a gate, the cheapest vendor wins even if they fail on quality.' });
    }
    const unmeasurable = q.filter((x) => (isMandatory(x) || isScored(x)) && !/\d|yes|y\/n|valid|attach/i.test(`${x.rule} ${x.question}`));
    if (unmeasurable.length) {
      add({
        severity: 'info',
        area: 'Questionnaire',
        message: `Criteria without a measurable threshold: ${unmeasurable.map((x) => x.id).join(', ')}.`,
        why: 'e.g. "rejections < 5,000 ppm" can be checked automatically; "good quality" cannot.',
      });
    }
  }

  const blockers = issues.filter((i) => i.severity === 'blocker').length;
  const warnings = issues.filter((i) => i.severity === 'warning').length;
  const score = Math.max(0, 100 - blockers * 20 - warnings * 6 - issues.filter((i) => i.severity === 'info').length * 2);
  return { issues, ready: blockers === 0, score };
}
