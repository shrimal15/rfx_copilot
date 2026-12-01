/** RFx co-pilot: a draft RFx built in conversation with the buyer (kept separate from the active RFx). */

export type DraftValueSource = 'buyer' | 'ai_suggested' | 'missing';

export interface DraftLineItem {
  line: number;
  itemCode: string;
  description: string;
  size: string;
  ply: string;
  construction: string;
  printDesc: string;
  weightKg: number | null;
  /** Where the spec weight came from — AI suggestions must be confirmed before the RFx goes out */
  weightSource: DraftValueSource;
  annualQty: number | null;
  uom: string;
  notes: string;
}

export interface DraftQuestion {
  id: string;
  question: string;
  rule: string;
  type: 'mandatory' | 'scored' | 'info' | 'optional' | 'commercial';
}

export interface DraftTerms {
  currency: string;
  priceBasis: string;
  gstBasis: string;
  freightBasis: string;
  payment: string;
  validity: string;
  releases: string;
  quality: string;
  evaluation: string;
}

export interface RfxDraft {
  rfxTitle: string;
  category: string;
  scope: string;
  buyerCompany: string;
  plant: string;
  buyerName: string;
  deadline: string;
  contractPeriod: string;
  terms: DraftTerms;
  lineItems: DraftLineItem[];
  questionnaire: DraftQuestion[];
  vendorInstructions: string;
  invitedVendors: Array<{ name: string; email: string }>;
}

export interface CopilotTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface CopilotResponse {
  reply: string;
  clarifyingQuestions: string[];
  draft: RfxDraft;
}

export interface ReadinessIssue {
  severity: 'blocker' | 'warning' | 'info';
  area: 'Line items' | 'Commercial terms' | 'Questionnaire' | 'Logistics';
  message: string;
  /** Why it matters later (ties back to comparison problems) */
  why: string;
  lines?: number[];
}
