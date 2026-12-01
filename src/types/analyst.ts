/**
 * Analyst types shared by the browser and the server.
 *
 * Flow: question → Gemini writes a PLAN (which deterministic operations to run, with parameters)
 *       → the app EXECUTES the plan with the normalization engine (all maths in code)
 *       → Gemini NARRATES the computed results → the app VERIFIES every figure in the narrative.
 */

export type AnalystOpName =
  | 'split_award'
  | 'single_vendor_award'
  | 'compare'
  | 'vendor_summary'
  | 'line_comparison'
  | 'uncertain_values'
  | 'source_lookup'
  | 'questionnaire'
  | 'savings_vs_last_year'
  | 'clarification_items';

export interface AnalystOpParams {
  /** Vendor IDs to include (empty/omitted = all) */
  vendorIds?: string[];
  /** Vendor IDs to leave out */
  excludeVendorIds?: string[];
  /** Single vendor (single_vendor_award, source_lookup) */
  vendorId?: string;
  /** Specific RFx lines */
  lines?: number[];
  /** Filter lines by ply (3, 5, 7) */
  ply?: number;
  /** Filter lines whose description contains this text (e.g. "OTG", "tray") */
  keyword?: string;
  /** Only printed / only plain lines */
  printed?: boolean;
  qualityClearedOnly?: boolean;
  excludeSpecDeviations?: boolean;
  excludeUnconfirmed?: boolean;
  /** Limit a split award to at most N vendors */
  maxVendors?: number;
  /** What-if exchange rate, ₹ per USD */
  fxUsdInr?: number;
  /** What-if freight assumption: percent of price for vendors with no freight estimate */
  assumedFreightPercentForUnknown?: number;
  /** line_comparison metric */
  metric?: 'landed' | 'unit' | 'annual';
  /** source_lookup topic, e.g. "discount", "freight", "gst", "validity", "payment" */
  topic?: string;
  /** compare: the two operation ids to compare */
  leftOpId?: string;
  rightOpId?: string;
}

export interface AnalystPlanOp {
  id: string;
  op: AnalystOpName;
  label: string;
  params: AnalystOpParams;
}

export interface AnalystChartSpec {
  type: 'bar' | 'grouped_bar' | 'none';
  fromOpId: string;
  title: string;
}

export interface AnalystPlan {
  intent: string;
  /** Set when the question is too ambiguous to answer; the UI shows it instead of running anything */
  clarifyingQuestion: string | null;
  operations: AnalystPlanOp[];
  chart: AnalystChartSpec | null;
  offerAwardExport: boolean;
}

export interface AnalystTable {
  columns: string[];
  rows: Array<Array<string | number | null>>;
}

export interface AnalystChartData {
  title: string;
  categories: string[];
  series: Array<{ name: string; values: Array<number | null> }>;
  unit: string;
}

export interface AnalystOpResult {
  id: string;
  op: AnalystOpName;
  label: string;
  params: AnalystOpParams;
  /** Key numbers (₹ values are raw rupees, not crores) */
  summary: Record<string, number | string | null>;
  table: AnalystTable | null;
  assumptions: string[];
  warnings: string[];
  chart?: AnalystChartData | null;
  /** For split_award: per-line winners, used by the award export */
  award?: {
    lines: Array<{ line: number; vendorId: string | null; landed: number | null; annualValue: number | null; status: string | null }>;
    total: number;
    filtersText: string;
  };
  error?: string;
}

export interface AnalystNarration {
  answer: string;
  keyNumbers: Array<{ label: string; value: string }>;
  followUps: string[];
  clarificationEmails: Array<{ vendorName: string; subject: string; body: string }>;
}

export interface NumberCheck {
  total: number;
  verified: number;
  unverified: string[];
}

export interface AnalystContextVendor {
  vendorId: string;
  name: string;
  gate: string | null;
  hasResponse: boolean;
}

export interface AnalystContext {
  rfxId: string;
  category: string;
  vendors: AnalystContextVendor[];
  lines: Array<{ line: number; description: string; ply: string | number; print: string; uom: string; annualQty: number }>;
  currenciesQuoted: string[];
}
