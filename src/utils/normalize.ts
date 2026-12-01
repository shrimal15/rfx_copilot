/**
 * NORMALIZATION ENGINE — pure, deterministic code. No AI calls.
 *
 * Turns extracted quote values (whatever unit, currency, GST basis or pricing
 * rule the vendor used) into INR per RFx UoM, excluding GST, then adds freight
 * to get a landed cost. Every step is recorded in plain English so the buyer
 * can audit exactly how a number was produced.
 *
 * Design rules:
 *  - Never invent a number. If something needed for a price is missing, the
 *    price stays null and the cell goes to the review queue with the reason.
 *  - Never "correct" a vendor's value. Suspicious values are flagged, not fixed.
 *  - Results are computed live from Firestore data, so they always reflect the
 *    latest extraction, buyer review actions and Settings.
 */
import type {
  FreightAssumptionSetting,
  FxRateSetting,
  QuestionnaireAnswerDoc,
  QuestionnaireGateSummary,
  QuoteValueDoc,
  RateRuleReference,
  ResponseDoc,
  RfxDoc,
  RfxLineItem,
  SettingsDoc,
  VendorDoc,
  VendorTermsDoc,
  HistoricalContractTerms,
} from '../types/rfx';
import { parseDateFlexible } from './formatters';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type CellStatus =
  | 'extracted'
  | 'converted'
  | 'inferred'
  | 'needs_review'
  | 'not_quoted'
  | 'failed'
  | 'confirmed'
  | 'no_response';

export interface NormalizedCell {
  key: string;
  vendorId: string;
  line: number;
  qv: QuoteValueDoc | null;
  alternates: QuoteValueDoc[];
  status: CellStatus;
  /** INR per RFx UoM, excluding GST and freight */
  unitPrice: number | null;
  freight: number | null;
  landed: number | null;
  annualValue: number | null;
  steps: string[];
  flags: string[];
  reviewReasons: string[];
  isSpecDeviation: boolean;
  isOutlier: boolean;
  derivedFrom: 'quote' | 'rule' | 'previous_contract' | 'buyer_override' | null;
  sourceSnippet: string;
  sourceLocation: string;
  attachmentId: string | null;
  confidence: 'high' | 'medium' | 'low' | null;
}

export type VendorFlagSeverity = 'high' | 'medium' | 'info';

export interface VendorFlag {
  label: string;
  detail: string;
  severity: VendorFlagSeverity;
}

export interface VendorSummary {
  vendorId: string;
  name: string;
  hasResponse: boolean;
  gate: QuestionnaireGateSummary | null;
  linesPriced: number;
  linesTotal: number;
  landedTotal: number;
  landedLinesCount: number;
  unconfirmedCount: number;
  unmatchedCount: number;
  flags: VendorFlag[];
  fxText: string | null;
  freightText: string;
  usesPreviousContract: boolean;
}

export interface NormalizationResult {
  cells: Map<string, NormalizedCell>;
  vendors: VendorSummary[];
  lineItems: RfxLineItem[];
  generatedAt: string;
}

/** A row from last year's contract, already parsed (see extractContractItemRows). */
export interface ContractItemInput {
  itemCode: string;
  description: string;
  ply: string;
  specWeight: string;
  pricingBasis: string;
  perPieceRate: string;
}

export interface HistoricalContractInput {
  terms: HistoricalContractTerms | null;
  items: ContractItemInput[];
  /** File name + raw text, used to work out which vendor the contract was with. */
  sourceText: string;
}

export interface NormalizeInput {
  rfx: RfxDoc | null;
  vendors: VendorDoc[];
  responses: ResponseDoc[];
  quoteValues: QuoteValueDoc[];
  vendorTerms: VendorTermsDoc[];
  questionnaireAnswers: QuestionnaireAnswerDoc[];
  settings: SettingsDoc | null;
  historical: HistoricalContractInput | null;
  /** Optional what-if overrides (used by scenario analysis). */
  scenario?: {
    fxOverrides?: Record<string, number>;
    /** What-if: freight % applied to vendors whose freight is otherwise unknown */
    unknownFreightPercent?: number;
  };
  now?: Date;
}

export const cellKey = (vendorId: string, line: number) => `${vendorId}::${line}`;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

export function toNum(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v === null || v === undefined) return null;
  const m = String(v).replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

const inr = (n: number, dp = 2) =>
  `₹${n.toLocaleString('en-IN', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;

const fmt = (n: number, dp = 4) => {
  const s = n.toFixed(dp);
  return s.replace(/\.?0+$/, '') || '0';
};

function plyDigit(ply: string | number | null | undefined): string | null {
  const m = String(ply ?? '').match(/\d+/);
  return m ? m[0] : null;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const CONF_RANK: Record<string, number> = { high: 3, medium: 2, low: 1 };

const PREVIOUS_CONTRACT_RE =
  /(same as last year|last year|previous (?:year|contract)|existing contract|prior contract|as per (?:our )?(?:last|previous|existing)|old rate|current contract|rate contract)/i;

function isPreviousContractRule(r: RateRuleReference | null | undefined): boolean {
  if (!r) return false;
  return PREVIOUS_CONTRACT_RE.test(`${r.appliesTo} ${r.basis} ${r.source}`);
}

function vendorUsesPrevious(
  _vendorId: string,
  rules: RateRuleReference[],
  vt: VendorTermsDoc | undefined,
  qvs: QuoteValueDoc[],
  responses: ResponseDoc[]
): boolean {
  if (rules.some(isPreviousContractRule)) return true;
  const text = [
    ...responses.map((r) => `${r.subject || ''} ${r.emailBody || ''}`),
    ...qvs.map((q) => `${q.sourceSnippet || ''} ${q.extractionReason || ''}`),
    vt?.otherNotes?.value || '',
    vt?.otherNotes?.sourceSnippet || '',
  ].join(' ');
  return /(same as last year|rest (?:same|as) (?:last|previous)|as per (?:last|previous) year|last year'?s (?:rate|price)|previous year'?s (?:rate|price)|same as (?:previous|existing) (?:contract|rates?))/i.test(text);
}

/** The number exactly as the vendor wrote it: "Rs. 6,792/-" → 6792, "₹1,23,456.50" → 123456.5 (Indian/Western commas). */
function writtenNumber(rawText: string | null | undefined): number | null {
  const m = String(rawText || '').match(/\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0].replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

/** Look at the words right after the price in the vendor's text for an explicit unit like "per thousand". */
function statedUnitBasisNearPrice(
  snippet: string | null | undefined,
  rawPriceText: string | null | undefined,
  price: number
): 'per 1000' | 'per 100' | null {
  const text = String(snippet || '');
  if (!text) return null;
  const candidates = new Set<string>();
  const raw = String(rawPriceText || '').match(/\d[\d,]*(?:\.\d+)?/);
  if (raw) candidates.add(raw[0]);
  candidates.add(price.toLocaleString('en-IN'));
  candidates.add(price.toLocaleString('en-US'));
  candidates.add(String(price));
  for (const c of candidates) {
    let idx = text.indexOf(c);
    while (idx >= 0) {
      const after = text.slice(idx + c.length, idx + c.length + 40).toLowerCase();
      if (/^[\s/-]*(?:\/-)?\s*(?:per|\/|for every)\s*(?:thousand|1,?000|'000|mille)\b/.test(after)) return 'per 1000';
      if (/^[\s/-]*(?:\/-)?\s*(?:per|\/)\s*(?:hundred|100)\b/.test(after)) return 'per 100';
      idx = text.indexOf(c, idx + 1);
    }
  }
  return null;
}

function ruleAppliesToPly(r: RateRuleReference, ply: string | null): boolean {
  if (!ply) return false;
  const m = String(r.appliesTo || '').match(/(\d)\s*-?\s*ply/i);
  return Boolean(m && m[1] === ply);
}

/** Does the vendor's spec text actually describe a deviation? ("as per RFQ" is not one.) */
function isRealDeviation(text: string | null | undefined): boolean {
  const t = String(text || '').trim();
  if (!t) return false;
  if (/(?:as per|same as|conforms? to|matches)\s+(?:the\s+)?(?:rfq|rfx|spec|specification|requirement|tender|enquiry)/i.test(t)) return false;
  if (/^(?:n\/?a|none|-|—|no deviation|as specified|conforms?)$/i.test(t)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Tier (quantity slab) parsing
// ---------------------------------------------------------------------------

export function parseTierCondition(condition: string): { min: number | null; max: number | null } | null {
  // Drop slab labels like "Slab 1:", "Tier 2", "Level 3 -" so their numbers aren't read as quantities
  const c = String(condition || '')
    .toLowerCase()
    .replace(/,/g, '')
    .replace(/\b(?:slab|tier|level|band|bracket|range)\s*#?\s*[a-z0-9]{1,2}\b\s*[:\-–)]?/g, ' ');
  const nums = (c.match(/\d+(?:\.\d+)?/g) || []).map(Number);
  if (nums.length === 0) return null;
  // ranges: "1000-4999", "1000 to 4999", "between 1000 and 4999"
  const range = c.match(/(\d+(?:\.\d+)?)\s*(?:-|–|to|and)\s*(\d+(?:\.\d+)?)/);
  if (range && !/(above|more|over|upto|up to|below|less)/.test(c.replace(range[0], ''))) {
    return { min: Number(range[1]), max: Number(range[2]) };
  }
  if (/(up\s*to|upto|below|less than|under|<|max(?:imum)?|not exceeding|till)/.test(c)) {
    const n = nums[0];
    const exclusive = /(below|less than|under|<(?!=))/.test(c);
    return { min: null, max: exclusive ? n - 1e-9 : n };
  }
  if (/(above|more|over|>|\+|min(?:imum)?|onwards|and beyond|or higher|& above)/.test(c)) {
    const n = nums[0];
    const exclusive = /(more than|over|>(?!=))/.test(c) && !/(and above|& above|or more)/.test(c);
    return { min: exclusive ? n + 1e-9 : n, max: null };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Historical contract helpers
// ---------------------------------------------------------------------------

interface ContractView {
  boardRate: (ply: string | null) => number | null;
  printAdder: number | null;
  printAdderMaxColours: number;
  printAdderText: string;
  freightPerKg: number | null;
  item: (li: RfxLineItem) => ContractItemInput | null;
  belongsTo: (vendorName: string) => boolean;
}

function buildContractView(h: HistoricalContractInput | null): ContractView | null {
  if (!h || (!h.terms && h.items.length === 0)) return null;
  const terms = h.terms;
  const adderRow = (terms?.detectedTerms || []).find((d) => /print/i.test(d.label));
  const adderText = terms?.printingAdder || (adderRow ? `${adderRow.value} ${adderRow.unit} ${adderRow.rawRow}` : '');
  const adderMatch = adderText.match(/(\d)\s*(?:-|–|to)\s*(\d)\s*colou?r/i);
  const upToMatch = adderText.match(/up\s*to\s*(\d)\s*colou?r/i);
  const maxColours = adderMatch
    ? Number(adderMatch[2])
    : upToMatch
      ? Number(upToMatch[1])
      : Number.POSITIVE_INFINITY;
  const sourceLower = h.sourceText.toLowerCase().replace(/[_-]/g, ' ');
  const sourceCompact = sourceLower.replace(/\s+/g, '');
  return {
    boardRate: (ply) => {
      if (!ply || !terms) return null;
      const entry = terms.boardRatesByPly?.[`${ply}-ply`];
      return entry ? toNum(entry.rate) : null;
    },
    printAdder: toNum(adderText),
    printAdderMaxColours: maxColours,
    printAdderText: adderText,
    freightPerKg: terms?.freightPerKg
      ? toNum(terms.freightPerKg)
      : toNum((terms?.detectedTerms || []).find((d) => /freight/i.test(d.label))?.value),
    item: (li) => {
      const code = li.itemCode.trim().toLowerCase();
      return (
        h.items.find((r) => r.itemCode.trim().toLowerCase() === code) ||
        h.items.find(
          (r) => r.description && r.description.trim().toLowerCase() === li.description.trim().toLowerCase()
        ) ||
        null
      );
    },
    belongsTo: (vendorName) => {
      const generic = new Set([
        'packaging', 'pvt', 'ltd', 'private', 'limited', 'industries', 'corrugated', 'corrugators',
        'boxes', 'cartons', 'solutions', 'the', 'and', 'co', 'company',
      ]);
      const tokens = vendorName
        .toLowerCase()
        .replace(/[^a-z0-9 ]/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 4 && !generic.has(t));
      return tokens.some((t) => sourceLower.includes(t) || sourceCompact.includes(t));
    },
  };
}

// ---------------------------------------------------------------------------
// FX + freight
// ---------------------------------------------------------------------------

interface FxResolution {
  rate: number | null;
  text: string;
  fromBuyer: boolean;
}

/** "US$", "usd", "$", "US Dollars" → "USD"; "Rs.", "₹", "INR" → "INR" */
export function canonicalCurrency(raw: string | null | undefined): string {
  const t = String(raw || '').trim().toUpperCase();
  if (!t) return 'INR';
  if (/^(INR|RS\.?|RUPEES?|₹|INDIAN RUPEES?)$/.test(t) || t.includes('INR') || t.includes('₹') || /RUPEE/.test(t)) return 'INR';
  if (/USD|US\s*\$|^\$$|DOLLAR/.test(t)) return 'USD';
  if (/EUR|€|EURO/.test(t)) return 'EUR';
  if (/GBP|£|POUND/.test(t)) return 'GBP';
  return t.replace(/[^A-Z]/g, '').slice(0, 3) || t;
}

function resolveFx(
  currency: string,
  vt: VendorTermsDoc | undefined,
  settings: SettingsDoc | null,
  scenario?: NormalizeInput['scenario']
): FxResolution {
  const cur = canonicalCurrency(currency);
  if (cur === 'INR') return { rate: 1, text: 'INR', fromBuyer: false };
  const scen =
    scenario?.fxOverrides?.[cur] ??
    Object.entries(scenario?.fxOverrides || {}).find(([k]) => canonicalCurrency(k) === cur)?.[1];
  if (scen) return { rate: scen, text: `${cur} at ₹${fmt(scen)} (what-if scenario)`, fromBuyer: true };
  const buyer = (settings?.fxRates || []).find(
    (r: FxRateSetting) => canonicalCurrency(r.currency) === cur && r.buyerSet === true && r.rateToInr > 0
  );
  if (buyer) {
    return {
      rate: buyer.rateToInr,
      text: `${cur} at ₹${fmt(buyer.rateToInr)} (buyer setting${buyer.asOfDate ? `, ${buyer.asOfDate}` : ''})`,
      fromBuyer: true,
    };
  }
  const vendorRate = vt?.fxRateUsed?.rate;
  if (vendorRate && vendorRate > 0) {
    return {
      rate: vendorRate,
      text: `${cur} at ₹${fmt(vendorRate)} (vendor's indicative rate${vt?.fxRateUsed?.date ? `, ${vt.fxRateUsed.date}` : ''})`,
      fromBuyer: false,
    };
  }
  return { rate: null, text: `${cur}: no exchange rate available — set one in Settings`, fromBuyer: false };
}

interface FreightResolution {
  kind: 'included' | 'percent' | 'per_kg' | 'unknown';
  value: number;
  text: string;
  inferred: boolean;
}

function resolveFreight(
  vendorId: string,
  vt: VendorTermsDoc | undefined,
  settings: SettingsDoc | null,
  usesPrevious: boolean,
  contract: ContractView | null,
  scenario?: NormalizeInput['scenario']
): FreightResolution {
  const r = resolveFreightBase(vendorId, vt, settings, usesPrevious, contract);
  if (r.kind === 'unknown' && scenario?.unknownFreightPercent !== undefined && scenario.unknownFreightPercent >= 0) {
    const pct = scenario.unknownFreightPercent / 100;
    return { kind: 'percent', value: pct, text: `${fmt(pct * 100, 2)}% what-if freight assumption`, inferred: true };
  }
  return r;
}

function resolveFreightBase(
  vendorId: string,
  vt: VendorTermsDoc | undefined,
  settings: SettingsDoc | null,
  usesPrevious: boolean,
  contract: ContractView | null
): FreightResolution {
  const override: FreightAssumptionSetting | undefined = (settings?.freightAssumptions || []).find(
    (f: FreightAssumptionSetting) => f.vendorId === vendorId && f.basis !== 'from_vendor'
  );
  // Legacy default rows (included / 0 / no note) are treated as "use vendor terms".
  const isLegacyDefault = override && override.basis === 'included' && !override.value && !override.note;
  const src = override && !isLegacyDefault
    ? { basis: override.basis, value: override.value, label: `buyer assumption${override.note ? ` (${override.note})` : ''}` }
    : vt?.freight
      ? { basis: vt.freight.basis as string, value: vt.freight.value, label: `vendor terms: "${(vt.freight.sourceSnippet || '').slice(0, 80)}"` }
      : null;

  const prevFreight = () =>
    usesPrevious && contract?.freightPerKg
      ? {
          kind: 'per_kg' as const,
          value: contract.freightPerKg,
          text: `₹${fmt(contract.freightPerKg)}/kg from last year's contract (vendor said "rest same as last year")`,
          inferred: true,
        }
      : null;

  // Vendors often write "extra at actuals — estimate approx. 3%" or "Rs 1.10/kg". If the extracted basis lost
  // the number, recover it deterministically from the vendor's own words (flagged as an estimate).
  const fromNote = (): FreightResolution | null => {
    const note = `${vt?.freight?.sourceSnippet || ''} ${vt?.otherNotes?.value || ''} ${vt?.otherNotes?.sourceSnippet || ''}`;
    if (!/freight|transport|delivery|cartage/i.test(note)) return null;
    const pct = note.match(/(\d+(?:\.\d+)?)\s*%/);
    if (pct) {
      const v = Number(pct[1]) / 100;
      return { kind: 'percent', value: v, text: `~${fmt(v * 100, 2)}% estimate from vendor's note: "${note.trim().slice(0, 90)}"`, inferred: true };
    }
    const kg = note.match(/(?:rs\.?|₹|inr)\s*(\d+(?:\.\d+)?)\s*(?:\/|per)\s*kg/i);
    if (kg) {
      const v = Number(kg[1]);
      return { kind: 'per_kg', value: v, text: `₹${fmt(v)}/kg from vendor's note: "${note.trim().slice(0, 90)}"`, inferred: true };
    }
    return null;
  };

  if (!src) {
    return prevFreight() || fromNote() || { kind: 'unknown', value: 0, text: 'Freight not stated — add an assumption in Settings', inferred: false };
  }
  switch (src.basis) {
    case 'included':
      return { kind: 'included', value: 0, text: `Included (${src.label})`, inferred: false };
    case 'percent_estimate': {
      const v = toNum(src.value);
      if (v === null) return fromNote() || { kind: 'unknown', value: 0, text: 'Freight % not given — add an assumption in Settings', inferred: false };
      const pct = v > 1 ? v / 100 : v;
      return { kind: 'percent', value: pct, text: `${fmt(pct * 100, 2)}% estimate (${src.label})`, inferred: false };
    }
    case 'per_kg': {
      const v = toNum(src.value);
      if (v === null) return prevFreight() || fromNote() || { kind: 'unknown', value: 0, text: 'Freight per kg not given', inferred: false };
      return { kind: 'per_kg', value: v, text: `₹${fmt(v)}/kg (${src.label})`, inferred: false };
    }
    default:
      return (
        prevFreight() || fromNote() || {
          kind: 'unknown',
          value: 0,
          text: 'Freight "at actuals" with no estimate — add an assumption in Settings',
          inferred: false,
        }
      );
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

export function normalizeAll(input: NormalizeInput): NormalizationResult {
  const { rfx, settings, scenario } = input;
  const now = input.now ?? new Date();
  const cells = new Map<string, NormalizedCell>();
  const lineItems = rfx?.lineItems ?? [];

  if (!rfx) {
    return { cells, vendors: [], lineItems, generatedAt: now.toISOString() };
  }

  const vendors = [...input.vendors]
    .filter((v) => !v.rfxId || v.rfxId === rfx.rfxId)
    .sort((a, b) => a.vendorId.localeCompare(b.vendorId, undefined, { numeric: true }));
  const contract = buildContractView(input.historical);
  const termsByVendor = new Map(input.vendorTerms.filter((t) => t.rfxId === rfx.rfxId).map((t) => [t.vendorId, t]));
  const qvRfx = input.quoteValues.filter((q) => q.rfxId === rfx.rfxId);
  const responsesByVendor = new Map<string, ResponseDoc[]>();
  for (const r of input.responses.filter((r) => r.rfxId === rfx.rfxId)) {
    const list = responsesByVendor.get(r.vendorId) || [];
    list.push(r);
    responsesByVendor.set(r.vendorId, list);
  }

  for (const vendor of vendors) {
    const vt = termsByVendor.get(vendor.vendorId);
    const vQvs = qvRfx.filter((q) => q.vendorId === vendor.vendorId);
    const hasResponse = (responsesByVendor.get(vendor.vendorId) || []).length > 0 || vQvs.length > 0;

    const rules: RateRuleReference[] = [
      ...(vt?.rateRules || []),
      ...vQvs.map((q) => q.ruleReference).filter((r): r is RateRuleReference => Boolean(r)),
    ];
    const usesPrevious = vendorUsesPrevious(vendor.vendorId, rules, vt, vQvs, responsesByVendor.get(vendor.vendorId) || []);
    const contractForVendor = usesPrevious && contract ? contract : null;
    const contractVendorMismatch = Boolean(usesPrevious && contract && !contract.belongsTo(vendor.name));

    const freight = resolveFreight(vendor.vendorId, vt, settings, usesPrevious, contractForVendor, scenario);
    const gstTermText = `${vt?.gstBasis?.value || ''} ${vt?.gstBasis?.sourceSnippet || ''}`;
    const gstInclusiveTerm = /incl(?:usive|uding|\.)?\s*(?:of\s*)?(?:gst|tax)|gst\s*incl/i.test(gstTermText) &&
      !/(?:extra|exclusive|excl\.?|plus|additional)/i.test(vt?.gstBasis?.value || '');
    const gstRateMatch = gstTermText.match(/(\d+(?:\.\d+)?)\s*%/);
    const gstRate = gstRateMatch ? Number(gstRateMatch[1]) : 18;
    const unconditionalDiscounts = (vt?.discounts || []).filter((d) => !d.conditional && toNum(d.percent) && toNum(d.percent)! > 0);
    const conditionalDiscounts = (vt?.discounts || []).filter((d) => d.conditional && toNum(d.percent));
    const specDevLines = new Map<number, string>();
    for (const s of vt?.specDeviations || []) {
      if (s.rfxLine !== null && s.rfxLine !== undefined && isRealDeviation(s.description)) {
        specDevLines.set(Number(s.rfxLine), s.description);
      }
    }

    for (const li of lineItems) {
      const key = cellKey(vendor.vendorId, li.line);
      const lineQvs = vQvs.filter((q) => q.rfxLine === li.line);
      const active = lineQvs.filter((q) => !q.isSuperseded);
      const superseded = lineQvs.filter((q) => q.isSuperseded);

      const base: NormalizedCell = {
        key,
        vendorId: vendor.vendorId,
        line: li.line,
        qv: null,
        alternates: superseded,
        status: hasResponse ? 'not_quoted' : 'no_response',
        unitPrice: null,
        freight: null,
        landed: null,
        annualValue: null,
        steps: [],
        flags: [],
        reviewReasons: [],
        isSpecDeviation: false,
        isOutlier: false,
        derivedFrom: null,
        sourceSnippet: '',
        sourceLocation: '',
        attachmentId: null,
        confidence: null,
      };

      if (!hasResponse) {
        cells.set(key, base);
        continue;
      }

      // Pick the primary quote value for this vendor × line
      const ranked = [...active].sort((a, b) => {
        const score = (q: QuoteValueDoc) =>
          (q.buyerOverrideValue !== null && q.buyerOverrideValue !== undefined ? 100 : 0) +
          (q.buyerConfirmed ? 50 : 0) +
          (q.status === 'not_quoted' ? -40 : 0) +
          (q.status === 'pending_rule' ? -5 : 0) +
          (q.rawPrice !== null ? 10 : 0) +
          (CONF_RANK[q.extractionConfidence] || 0) +
          (CONF_RANK[q.matchConfidence] || 0);
        return score(b) - score(a);
      });
      const primary = ranked[0] || null;
      const cell: NormalizedCell = {
        ...base,
        qv: primary,
        alternates: [...ranked.slice(1), ...superseded],
        sourceSnippet: primary?.sourceSnippet || '',
        sourceLocation: primary?.sourceLocation || '',
        attachmentId: primary?.attachmentId || null,
        confidence: primary ? (primary.extractionConfidence as NormalizedCell['confidence']) : null,
      };

      if (!primary) {
        cell.status = 'not_quoted';
        cell.steps.push('No price or pricing rule found for this line in the vendor response.');
        cells.set(key, cell);
        continue;
      }

      // Buyer marked the value unusable
      if (primary.status === 'failed' && primary.buyerNote && /unusable/i.test(primary.buyerNote)) {
        cell.status = 'failed';
        cell.steps.push(`Marked unusable by buyer: ${primary.buyerNote}`);
        cells.set(key, cell);
        continue;
      }

      // Superseded revision note
      if (superseded.length > 0) {
        cell.flags.push('Revised price used');
        for (const s of superseded) {
          cell.steps.push(`Superseded row ignored: ${s.rawPriceText}${s.supersedesNote ? ` (${s.supersedesNote})` : ''}`);
        }
      }

      // Conflicting duplicates
      const otherPrices = ranked
        .slice(1)
        .filter((q) => q.rawPrice !== null && primary.rawPrice !== null && Math.abs(q.rawPrice - primary.rawPrice) > 1e-9 && q.status !== 'not_quoted');
      if (otherPrices.length > 0 && !(primary.priceTiers && primary.priceTiers.length > 0)) {
        cell.reviewReasons.push(
          `More than one price found for this line (${[primary, ...otherPrices].map((q) => q.rawPriceText).join(' / ')}) — confirm which applies`
        );
      }

      // Spec deviation
      if (isRealDeviation(primary.offeredSpec) || specDevLines.has(li.line)) {
        cell.isSpecDeviation = true;
        cell.flags.push(`Spec deviation: ${primary.offeredSpec && isRealDeviation(primary.offeredSpec) ? primary.offeredSpec : specDevLines.get(li.line)}`);
      }
      if (primary.visualIssues) cell.flags.push(primary.visualIssues);

      let unit: number | null = null;
      let converted = false;

      if (primary.buyerOverrideValue !== null && primary.buyerOverrideValue !== undefined) {
        unit = primary.buyerOverrideValue;
        cell.derivedFrom = 'buyer_override';
        cell.steps.push(`Buyer override: ${inr(unit)} per ${li.uom}${primary.buyerNote ? ` — "${primary.buyerNote}"` : ''}`);
      } else if (primary.status === 'not_quoted') {
        cell.status = 'not_quoted';
        cell.steps.push(primary.sourceSnippet ? `Not quoted: ${primary.sourceSnippet}` : 'Not quoted.');
        cells.set(key, cell);
        continue;
      } else if (primary.status === 'pending_rule' || primary.ruleReference) {
        // ----- Rule-based pricing (e.g. "₹42/kg for 5-ply", "rest same as last year")
        const ply = plyDigit(li.ply);
        const plyRule = rules.find(
          (r) => r.rate !== null && r.rate !== undefined && /kg/i.test(r.basis) && ruleAppliesToPly(r, ply)
        );
        const cItem = contractForVendor ? contractForVendor.item(li) : null;
        const cFixed = cItem && toNum(cItem.perPieceRate) !== null && !/board|kg/i.test(cItem.pricingBasis)
          ? toNum(cItem.perPieceRate)
          : null;
        const cBoardBased = Boolean(cItem && /board|kg/i.test(cItem.pricingBasis));

        const addPrinting = (boardCost: number, rateLabel: string): number | null => {
          const colours = Number(li.colours) || 0;
          cell.steps.push(`${rateLabel} × ${fmt(li.weightKg)} kg spec weight = ${inr(boardCost)}`);
          if (colours === 0) return boardCost;
          if (contractForVendor && contractForVendor.printAdder !== null) {
            if (colours <= contractForVendor.printAdderMaxColours) {
              const add = colours * contractForVendor.printAdder;
              cell.steps.push(
                `+ printing ${colours} colour × ₹${fmt(contractForVendor.printAdder)} (last year's adder) = ${inr(boardCost + add)}`
              );
              return boardCost + add;
            }
            cell.reviewReasons.push(
              `Needs clarification: line needs ${colours}-colour printing, but last year's printing adder (₹${fmt(contractForVendor.printAdder)}/colour) only covers up to ${contractForVendor.printAdderMaxColours} colours. Board cost alone is ${inr(boardCost)}; not extrapolating.`
            );
            return null;
          }
          cell.reviewReasons.push(
            `Needs clarification: ${colours}-colour printing cost is not stated by the vendor. Board cost alone is ${inr(boardCost)}.`
          );
          return null;
        };

        if (cFixed !== null && (!plyRule || !cBoardBased)) {
          unit = cFixed;
          cell.derivedFrom = 'previous_contract';
          cell.steps.push(`Last year's contract per-piece rate ${inr(cFixed)} (vendor: "rest same as last year")`);
          if (plyRule) {
            cell.flags.push(`Per-kg ${ply}-ply rate not applied — fixed per-piece item last year`);
          }
        } else if (plyRule && plyRule.rate !== null && contractForVendor && !cItem) {
          // Vendor framed the quote as "rest same as last year" and this item was not in last year's
          // contract: do not assume the per-kg box rate covers it — ask.
          const provisional = plyRule.rate * li.weightKg;
          cell.steps.push(
            `Provisional only: vendor rule ₹${fmt(plyRule.rate)}/kg (${plyRule.appliesTo}) × ${fmt(li.weightKg)} kg = ${inr(provisional)}`
          );
          cell.reviewReasons.push(
            `Needs clarification: ${li.itemCode} is a new item (not in last year's contract) and the vendor quoted "rest same as last year". Confirm whether the ₹${fmt(plyRule.rate)}/kg rate applies${Number(li.colours) > 0 ? ` and the ${li.colours}-colour printing cost` : ''}.`
          );
          cell.derivedFrom = 'rule';
        } else if (plyRule && plyRule.rate !== null) {
          cell.derivedFrom = 'rule';
          unit = addPrinting(plyRule.rate * li.weightKg, `Vendor rule ₹${fmt(plyRule.rate)}/kg (${plyRule.appliesTo})`);
          cell.sourceSnippet = plyRule.source || cell.sourceSnippet;
        } else if (contractForVendor) {
          if (!cItem) {
            cell.reviewReasons.push(
              `Needs clarification: vendor said "same as last year", but this item (${li.itemCode}) is not in last year's contract — no reference price.`
            );
          } else if (cBoardBased) {
            const br = contractForVendor.boardRate(ply);
            if (br !== null) {
              cell.derivedFrom = 'previous_contract';
              unit = addPrinting(br * li.weightKg, `Last year's ${ply}-ply board rate ₹${fmt(br)}/kg`);
            } else {
              cell.reviewReasons.push(`Last year's contract has no ${ply}-ply board rate.`);
            }
          } else {
            cell.reviewReasons.push(`Could not read a usable rate for ${li.itemCode} in last year's contract.`);
          }
        } else if (usesPrevious && !contract) {
          cell.reviewReasons.push('Vendor refers to last year\'s prices, but no historical contract has been imported.');
        } else {
          const anyRule = primary.ruleReference;
          if (anyRule && anyRule.rate !== null) {
            unit = anyRule.rate;
            cell.derivedFrom = 'rule';
            cell.steps.push(`Rule rate ${anyRule.rate} (${anyRule.basis}) — unit basis could not be confirmed`);
            cell.reviewReasons.push(`Rate rule "${anyRule.appliesTo}" could not be mapped to this line's unit with certainty.`);
          } else {
            cell.reviewReasons.push('Covered by a pricing rule that has no usable rate.');
          }
        }
        if (contractVendorMismatch && cell.derivedFrom === 'previous_contract') {
          cell.flags.push('Imported contract may belong to a different vendor — check Historical Data');
          cell.reviewReasons.push('The imported historical contract does not name this vendor.');
        }
        if (unit !== null) converted = true;
      } else {
        // ----- Direct quote
        let price = primary.rawPrice;
        if (primary.priceTiers && primary.priceTiers.length > 0) {
          const monthly = li.annualQty / 12;
          const parsed = primary.priceTiers.map((t) => ({ t, r: parseTierCondition(t.condition) }));
          const hit = parsed.find(
            (p) => p.r && (p.r.min === null || monthly >= p.r.min) && (p.r.max === null || monthly <= p.r.max)
          );
          if (hit) {
            price = hit.t.price;
            cell.steps.push(
              `Quantity slabs: monthly release ${Math.round(monthly).toLocaleString('en-IN')} (${li.annualQty.toLocaleString('en-IN')} ÷ 12) → "${hit.t.condition}" at ${fmt(hit.t.price)}`
            );
            cell.flags.push('Tiered price');
            converted = true;
          } else {
            cell.reviewReasons.push(
              `Could not decide which quantity slab applies (${primary.priceTiers.map((t) => `${t.condition}: ${t.price}`).join('; ')})`
            );
          }
        }

        // Cross-check the extracted number against the digits as written (e.g. "Rs. 6,792" read as 6.792)
        if (price !== null && price !== undefined && !(primary.priceTiers && primary.priceTiers.length > 0)) {
          const written = writtenNumber(primary.rawPriceText);
          if (written !== null && written !== price && price > 0) {
            const ratio = written / price;
            if ([10, 100, 1000].some((k) => Math.abs(ratio - k) < 1e-6 * k)) {
              cell.steps.push(
                `Extracted value ${price} does not match the text "${primary.rawPriceText}" — using ${written} as written`
              );
              cell.flags.push('Number re-read from vendor text');
              price = written;
            }
          }
        }

        if (price === null || price === undefined) {
          cell.reviewReasons.push(`Price could not be read: "${primary.rawPriceText}"`);
        } else {
          let v = price;
          // If extraction labelled the unit "per piece" but the vendor's own words right after the price say
          // "per thousand" / "per 100", trust the vendor's words (deterministic text check, shown in the steps).
          let basis = primary.rawUnitBasis;
          const statedBasis = statedUnitBasisNearPrice(primary.sourceSnippet, primary.rawPriceText, price);
          if (statedBasis && statedBasis !== basis && (basis === 'per piece' || basis === 'per set' || basis === 'other')) {
            cell.steps.push(`Unit corrected from "${basis}" to "${statedBasis}" — the vendor's text says so next to the price`);
            cell.flags.push('Unit read from vendor text');
            basis = statedBasis;
          }
          cell.steps.push(`Quoted: ${primary.rawPriceText} (${basis}, ${primary.rawCurrency || 'INR'})`);
          switch (basis) {
            case 'per 100':
              v = v / 100;
              cell.steps.push(`÷ 100 (rate per 100) = ${fmt(v)}`);
              converted = true;
              break;
            case 'per 1000':
              v = v / 1000;
              cell.steps.push(`÷ 1,000 (rate per thousand) = ${fmt(v)}`);
              converted = true;
              break;
            case 'per kg':
              v = v * li.weightKg;
              cell.steps.push(`× ${fmt(li.weightKg)} kg spec weight (rate per kg) = ${fmt(v)}`);
              converted = true;
              break;
            case 'per piece':
            case 'per set':
            case 'per pair':
            case 'per roll':
              break;
            default:
              cell.reviewReasons.push(`Unit basis "${primary.rawUnitBasis}" not recognised — cannot convert to per ${li.uom}`);
          }

          const gstIncl = primary.gstIncluded === true || (primary.gstIncluded === null && gstInclusiveTerm);
          if (gstIncl) {
            v = v / (1 + gstRate / 100);
            cell.steps.push(`÷ ${fmt(1 + gstRate / 100)} (price included ${fmt(gstRate)}% GST) = ${fmt(v)}`);
            cell.flags.push('GST-inclusive price');
            converted = true;
          }

          const fx = resolveFx(primary.rawCurrency || vt?.currency?.value || 'INR', vt, settings, scenario);
          if (fx.rate === null) {
            cell.reviewReasons.push(fx.text);
            v = NaN;
          } else if (fx.rate !== 1) {
            v = v * fx.rate;
            cell.steps.push(`× ${fmt(fx.rate)} (${fx.text}) = ${inr(v)}`);
            cell.flags.push('FX converted');
            converted = true;
          }

          if (Number.isFinite(v)) {
            for (const d of unconditionalDiscounts) {
              const p = toNum(d.percent)!;
              const pct = p > 0 && p < 1 ? p * 100 : p;
              v = v * (1 - pct / 100);
              cell.steps.push(`less ${fmt(pct)}% ${d.description || 'discount'} = ${inr(v)}`);
              converted = true;
            }
            for (const d of conditionalDiscounts) {
              const p = toNum(d.percent)!;
              const pct = p > 0 && p < 1 ? p * 100 : p;
              cell.steps.push(`${fmt(pct)}% ${d.description || 'discount'} available but NOT applied (condition: ${d.condition || 'conditional'})`);
            }
            unit = v;
          }
        }
        cell.derivedFrom = 'quote';
        if (primary.status === 'needs_review') {
          cell.reviewReasons.push(
            primary.extractionReason || primary.matchReason || 'Extraction or line match was not high-confidence'
          );
        }
      }

      if (unit !== null && Number.isFinite(unit)) {
        unit = round2(unit); // prices are invoiced in paise
        cell.unitPrice = unit;
        if (cell.derivedFrom !== 'buyer_override') cell.steps.push(`= ${inr(unit)} per ${li.uom}, excl. GST`);
        // Freight
        if (freight.kind === 'included') {
          cell.freight = 0;
          cell.steps.push(`Freight: ${freight.text} → ₹0`);
        } else if (freight.kind === 'percent') {
          cell.freight = round2(unit * freight.value);
          cell.steps.push(`Freight: ${freight.text} → ${inr(cell.freight)}`);
        } else if (freight.kind === 'per_kg') {
          cell.freight = round2(freight.value * li.weightKg);
          cell.steps.push(`Freight: ${freight.text} × ${fmt(li.weightKg)} kg → ${inr(cell.freight)}`);
        } else {
          cell.freight = null;
          cell.steps.push(`Freight: ${freight.text}. Landed cost not calculated.`);
          cell.flags.push('Freight unknown');
        }
        if (freight.inferred) cell.flags.push(/last year/i.test(freight.text) ? 'Freight from last year' : 'Freight estimated');
        if (cell.freight !== null) {
          cell.landed = round2(unit + cell.freight);
          cell.annualValue = cell.landed * li.annualQty;
          cell.steps.push(`Landed ${inr(cell.landed)} × ${li.annualQty.toLocaleString('en-IN')} ${li.uom}/yr = ${inr(cell.annualValue, 0)}`);
        }
      }

      // Provisional status (outlier pass may still downgrade)
      if (primary.buyerOverrideValue !== null && primary.buyerOverrideValue !== undefined) {
        cell.status = 'confirmed';
      } else if (cell.reviewReasons.length > 0 || cell.unitPrice === null) {
        if (cell.unitPrice === null && cell.reviewReasons.length === 0) cell.reviewReasons.push('No usable price could be calculated.');
        cell.status = 'needs_review';
      } else if (cell.derivedFrom === 'rule' || cell.derivedFrom === 'previous_contract') {
        cell.status = 'inferred';
      } else {
        cell.status = converted ? 'converted' : 'extracted';
      }
      if (primary.buyerConfirmed && cell.status !== 'confirmed' && cell.unitPrice !== null) {
        cell.status = 'confirmed';
        cell.steps.push(`Confirmed by buyer${primary.buyerNote ? `: "${primary.buyerNote}"` : ''}`);
      }
      cells.set(key, cell);
    }
  }

  // ----- Outlier pass: compare each price with the median of the other vendors on that line
  for (const li of lineItems) {
    const lineCells = vendors
      .map((v) => cells.get(cellKey(v.vendorId, li.line)))
      .filter((c): c is NormalizedCell => Boolean(c && c.unitPrice !== null && c.status !== 'failed'));
    for (const c of lineCells) {
      const others = lineCells.filter((o) => o !== c).map((o) => o.unitPrice as number);
      if (others.length < 2) continue;
      const med = median(others);
      if (!med || med <= 0) continue;
      const ratio = (c.unitPrice as number) / med;
      if (ratio < 0.3 || ratio > 3) {
        c.isOutlier = true;
        const msg = `Probable error (e.g. decimal slip): ${inr(c.unitPrice as number)} is ${ratio < 1 ? `${fmt(1 / ratio, 1)}× lower` : `${fmt(ratio, 1)}× higher`} than other vendors (median ${inr(med)}). Value NOT changed — confirm with vendor.`;
        c.flags.push('Outlier');
        if (c.status !== 'confirmed') {
          c.reviewReasons.push(msg);
          c.status = 'needs_review';
        } else {
          c.steps.push(`Note: ${msg}`);
        }
      }
    }
  }

  // ----- Vendor summaries
  const vendorSummaries: VendorSummary[] = vendors.map((vendor) => {
    const vt = termsByVendor.get(vendor.vendorId);
    const vCells = lineItems.map((li) => cells.get(cellKey(vendor.vendorId, li.line))!).filter(Boolean);
    const vQvs = qvRfx.filter((q) => q.vendorId === vendor.vendorId);
    const responses = responsesByVendor.get(vendor.vendorId) || [];
    const hasResponse = responses.length > 0 || vQvs.length > 0;
    const rules: RateRuleReference[] = [
      ...(vt?.rateRules || []),
      ...vQvs.map((q) => q.ruleReference).filter((r): r is RateRuleReference => Boolean(r)),
    ];
    const usesPrevious = vendorUsesPrevious(vendor.vendorId, rules, vt, vQvs, responses);
    const freight = resolveFreight(vendor.vendorId, vt, settings, usesPrevious, usesPrevious ? contract : null, scenario);
    const flags: VendorFlag[] = [];

    // Late
    const deadline = parseDateFlexible(rfx.deadline);
    for (const r of responses) {
      const rec = parseDateFlexible(r.receivedAt);
      if (deadline && rec && rec.getTime() > deadline.getTime()) {
        const mins = Math.round((rec.getTime() - deadline.getTime()) / 60000);
        flags.push({
          label: 'Late submission',
          detail: `Received ${Math.floor(mins / 60)}h ${mins % 60}m after the deadline — buyer's call whether to accept.`,
          severity: 'high',
        });
        break;
      }
    }

    // Currency / FX
    const nonInr = vQvs.find((q) => q.rawCurrency && canonicalCurrency(q.rawCurrency) !== 'INR');
    let fxText: string | null = null;
    if (nonInr) {
      const fx = resolveFx(nonInr.rawCurrency, vt, settings, scenario);
      fxText = fx.text;
      flags.push({
        label: `Quoted in ${canonicalCurrency(nonInr.rawCurrency)}`,
        detail: `${fx.text}. FX risk: final invoice rate may differ.`,
        severity: 'medium',
      });
    }

    // Freight
    if (hasResponse && freight.kind === 'unknown') {
      flags.push({ label: 'Freight unknown', detail: freight.text, severity: 'high' });
    } else if (freight.inferred) {
      flags.push({
        label: /last year/i.test(freight.text) ? 'Freight from last year' : 'Freight estimated',
        detail: freight.text,
        severity: 'medium',
      });
    }

    // Validity
    const validityText = `${vt?.validityUntil?.value || ''}`;
    const vDate = (() => {
      const iso = validityText.match(/\d{4}-\d{2}-\d{2}/);
      if (iso) return parseDateFlexible(iso[0]);
      const named = validityText.match(/\d{1,2}[\s-][A-Za-z]{3,9}[\s-]\d{4}/);
      if (named) return parseDateFlexible(named[0]);
      const dmy = validityText.match(/\d{1,2}[/-]\d{1,2}[/-]\d{4}/);
      if (dmy) return parseDateFlexible(dmy[0]);
      return null;
    })();
    if (vDate && vDate.getTime() < now.getTime()) {
      flags.push({
        label: 'Quote validity expired',
        detail: `Valid until ${vDate.toISOString().slice(0, 10)} — re-validate prices before award.`,
        severity: 'high',
      });
    }

    // Payment terms vs RFx
    const rfxPayDays = toNum(rfx.terms?.payment);
    const vPayText = vt?.paymentTerms?.value || '';
    const vPayDays = toNum(vPayText);
    if (rfxPayDays && vPayDays && rfxPayDays !== vPayDays) {
      flags.push({
        label: `Payment ${vPayDays} days`,
        detail: `Vendor: "${vPayText}" vs RFx ${rfxPayDays} days — working-capital impact.`,
        severity: 'medium',
      });
    }

    // MSME
    const q11 = input.questionnaireAnswers
      .filter((a) => a.vendorId === vendor.vendorId && /^q\s*11$/i.test(a.questionId))
      .sort((a, b) => (a.source === 'this response' ? -1 : 1) - (b.source === 'this response' ? -1 : 1))[0];
    const msmeText = `${q11?.answerText || ''} ${q11?.normalizedValue || ''}`;
    if (q11 && !/^\s*no\b/i.test(q11.answerText || '') && /\b(micro|small)\b/i.test(msmeText)) {
      const cat = /micro/i.test(msmeText) ? 'Micro' : 'Small';
      flags.push({
        label: `MSME ${cat}`,
        detail: `${cat} enterprise — must be paid within 45 days by law (MSMED Act / Sec 43B(h))${rfxPayDays && rfxPayDays > 45 ? `, but the RFx asks for ${rfxPayDays} days` : ''}.`,
        severity: rfxPayDays && rfxPayDays > 45 ? 'high' : 'info',
      });
    }

    if (vt?.moq?.value) flags.push({ label: 'MOQ', detail: vt.moq.value, severity: 'info' });
    const oneTime = (vt?.oneTimeCharges || []).reduce((s, o) => s + (toNum(o.amount) || 0), 0);
    if (oneTime > 0) {
      flags.push({
        label: `One-time charges ${inr(oneTime, 0)}`,
        detail: (vt?.oneTimeCharges || []).map((o) => `${o.description}: ${inr(toNum(o.amount) || 0, 0)}`).join('; ') + ' (not included in unit prices)',
        severity: 'info',
      });
    }
    if (vt?.priceVariationClause?.value) {
      flags.push({ label: 'Price-variation clause', detail: vt.priceVariationClause.value, severity: 'medium' });
    }
    const devCount = vCells.filter((c) => c.isSpecDeviation).length;
    if (devCount > 0) {
      flags.push({
        label: `${devCount} spec deviation${devCount > 1 ? 's' : ''}`,
        detail: vCells.filter((c) => c.isSpecDeviation).map((c) => `Line ${c.line}`).join(', ') + ' — not like-for-like.',
        severity: 'high',
      });
    }
    for (const m of vt?.missingAttachments || []) {
      flags.push({ label: 'Missing document', detail: m, severity: 'medium' });
    }
    if (usesPrevious) {
      flags.push({
        label: "Relies on last year's prices",
        detail: "Vendor said \"same as last year\" — derived values are marked inferred.",
        severity: 'medium',
      });
    }

    const priced = vCells.filter((c) => c.unitPrice !== null && c.status !== 'failed');
    const landedCells = vCells.filter((c) => c.landed !== null && c.status !== 'failed');
    const notQuoted = vCells.filter((c) => c.status === 'not_quoted').length;
    if (hasResponse && notQuoted > 0) {
      flags.push({
        label: `${notQuoted} line${notQuoted > 1 ? 's' : ''} not quoted`,
        detail: vCells.filter((c) => c.status === 'not_quoted').map((c) => `Line ${c.line}`).join(', '),
        severity: 'medium',
      });
    }

    return {
      vendorId: vendor.vendorId,
      name: vendor.name,
      hasResponse,
      gate: vt?.questionnaireGate ?? null,
      linesPriced: priced.length,
      linesTotal: lineItems.length,
      landedTotal: landedCells.reduce((s, c) => s + (c.annualValue || 0), 0),
      landedLinesCount: landedCells.length,
      unconfirmedCount: vCells.filter((c) => c.status === 'needs_review').length,
      unmatchedCount: vQvs.filter((q) => q.rfxLine === null && !q.isSuperseded).length,
      flags,
      fxText,
      freightText: freight.text,
      usesPreviousContract: usesPrevious,
    };
  });

  return { cells, vendors: vendorSummaries, lineItems, generatedAt: now.toISOString() };
}

// ---------------------------------------------------------------------------
// Award helpers (used by Comparison, Review Queue and later the Analyst)
// ---------------------------------------------------------------------------

export interface AwardFilters {
  qualityClearedOnly: boolean;
  excludeSpecDeviations: boolean;
  excludeUnconfirmed: boolean;
  /** Vendor IDs to leave out entirely */
  excludeVendors?: string[];
}

export function isQualityCleared(v: VendorSummary): boolean {
  return v.gate?.status === 'PASS' || v.gate?.status === 'PASS WITH WARNINGS';
}

export function isCellEligible(c: NormalizedCell | undefined, v: VendorSummary | undefined, f: AwardFilters): boolean {
  if (!c || !v) return false;
  if (c.landed === null || c.status === 'failed' || c.status === 'not_quoted' || c.status === 'no_response') return false;
  if (f.excludeVendors?.includes(v.vendorId)) return false;
  if (f.qualityClearedOnly && !isQualityCleared(v)) return false;
  if (f.excludeSpecDeviations && c.isSpecDeviation) return false;
  if (f.excludeUnconfirmed && c.status === 'needs_review') return false;
  // A suspected error (e.g. decimal slip) can never win a line until the buyer confirms or overrides it
  if (c.isOutlier && c.status !== 'confirmed') return false;
  return true;
}

export interface SplitAwardLine {
  line: number;
  winner: NormalizedCell | null;
  candidates: number;
}

export function computeSplitAward(result: NormalizationResult, f: AwardFilters): {
  lines: SplitAwardLine[];
  total: number;
  uncovered: number[];
} {
  const vmap = new Map(result.vendors.map((v) => [v.vendorId, v]));
  const lines: SplitAwardLine[] = [];
  let total = 0;
  const uncovered: number[] = [];
  for (const li of result.lineItems) {
    const cands = result.vendors
      .map((v) => result.cells.get(cellKey(v.vendorId, li.line)))
      .filter((c): c is NormalizedCell => isCellEligible(c, c ? vmap.get(c.vendorId) : undefined, f));
    const winner = cands.sort((a, b) => (a.landed as number) - (b.landed as number))[0] || null;
    if (winner) total += winner.annualValue || 0;
    else uncovered.push(li.line);
    lines.push({ line: li.line, winner, candidates: cands.length });
  }
  return { lines, total, uncovered };
}


// ---------------------------------------------------------------------------
// Last year's prices (for savings analysis)
// ---------------------------------------------------------------------------

export interface LastYearPrice {
  unit: number | null;
  freight: number | null;
  landed: number | null;
  basis: string;
}

/** Last year's contract price for an RFx line, or null if the item was not in the contract. */
export function lastYearPriceForLine(h: HistoricalContractInput | null, li: RfxLineItem): LastYearPrice {
  const c = buildContractView(h);
  if (!c) return { unit: null, freight: null, landed: null, basis: 'No historical contract imported' };
  const item = c.item(li);
  if (!item) return { unit: null, freight: null, landed: null, basis: 'Not in last year\'s contract' };
  let unit: number | null = null;
  let basis = '';
  const fixed = toNum(item.perPieceRate);
  if (fixed !== null && !/board|kg/i.test(item.pricingBasis)) {
    unit = fixed;
    basis = `Fixed ₹${fmt(fixed)}/pc`;
  } else {
    const ply = plyDigit(li.ply);
    const br = c.boardRate(ply);
    const colours = Number(li.colours) || 0;
    if (br !== null) {
      if (colours === 0) {
        unit = br * li.weightKg;
        basis = `₹${fmt(br)}/kg × ${fmt(li.weightKg)} kg`;
      } else if (c.printAdder !== null && colours <= c.printAdderMaxColours) {
        unit = br * li.weightKg + colours * c.printAdder;
        basis = `₹${fmt(br)}/kg × ${fmt(li.weightKg)} kg + ${colours} × ₹${fmt(c.printAdder)} print`;
      } else {
        basis = `Printing for ${colours} colours not covered by last year's adder`;
      }
    } else {
      basis = `No ${ply}-ply board rate last year`;
    }
  }
  if (unit === null) return { unit: null, freight: null, landed: null, basis };
  unit = round2(unit);
  const freight = c.freightPerKg !== null ? round2(c.freightPerKg * li.weightKg) : null;
  return { unit, freight, landed: freight !== null ? round2(unit + freight) : null, basis };
}
