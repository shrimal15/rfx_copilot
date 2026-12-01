export type ConfidenceLevel = 'high' | 'medium' | 'low';

export interface RfxBuyer {
  company: string;
  plant: string;
  buyerName: string;
  buyerEmail: string;
}

export interface RfxTerms {
  currency: string;
  priceBasis: string;
  payment: string;
  validity: string;
  releases: string;
  quality: string;
  evaluation: string;
}

export type QuestionType = 'mandatory' | 'scored' | 'info' | 'optional' | 'commercial';

export interface RfxQuestion {
  id: string;
  question: string;
  rule: string;
  type: QuestionType;
}

export interface RfxLineItem {
  line: number;
  itemCode: string;
  description: string;
  size: string;
  ply: string | number;
  flute: string;
  construction: string;
  printDesc: string;
  colours: number;
  weightKg: number;
  annualQty: number;
  uom: string;
}

export interface RfxInvitedVendor {
  vendorId: string;
  name: string;
  city: string;
  contactEmail?: string;
}

export type FirestoreDateValue =
  | string
  | Date
  | { toDate: () => Date }
  | { seconds: number; nanoseconds?: number };

export interface RfxDoc {
  rfxId: string;
  buyer: RfxBuyer;
  category: string;
  scope: string;
  issuedDate: FirestoreDateValue;
  deadline: FirestoreDateValue | null;
  contractPeriod: string;
  terms: RfxTerms;
  questionnaire: RfxQuestion[];
  lineItems: RfxLineItem[];
  invitedVendors: RfxInvitedVendor[];
  ownerUid: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type VendorStatus = 'Invited' | 'Awaiting response' | 'Received' | 'Processed';

export interface VendorDoc {
  vendorId: string;
  rfxId: string;
  name: string;
  city: string;
  contactEmail: string;
  status: VendorStatus;
  ownerUid: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type ResponseStatus = 'Received' | 'Processing' | 'Processed' | 'Failed';

export interface ExtractionFileProgress {
  id: string;
  fileName: string;
  state: 'queued' | 'processing' | 'done' | 'error';
  detail?: string;
}

export interface ResponseDoc {
  responseId: string;
  rfxId: string;
  vendorId: string;
  fromAddress: string;
  subject: string;
  receivedAt: string;
  isLate: boolean;
  emailBody: string;
  attachmentIds: string[];
  status: ResponseStatus;
  processingError: string | null;
  filesDone?: number;
  filesTotal?: number;
  currentFile?: string | null;
  fileProgress?: ExtractionFileProgress[];
  ownerUid: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type AttachmentKind = 'excel' | 'pdf' | 'word' | 'image' | 'text' | 'other';

export interface AttachmentDoc {
  attachmentId: string;
  responseId: string;
  rfxId: string;
  vendorId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  kind: AttachmentKind;
  dataBase64: string;
  ownerUid: string;
  createdAt?: unknown;
}

export type RawUnitBasis =
  | 'per piece'
  | 'per 100'
  | 'per 1000'
  | 'per kg'
  | 'per roll'
  | 'per set'
  | 'per pair'
  | 'other';

export type QuoteStatus =
  | 'extracted'
  | 'pending_rule'
  | 'confirmed'
  | 'needs_review'
  | 'inferred'
  | 'converted'
  | 'not_quoted'
  | 'failed';

export interface PriceTier {
  condition: string;
  price: number;
}

export interface RateRuleReference {
  appliesTo: string;
  basis: string;
  rate: number | null;
  currency: string;
  source: string;
}

export interface QuoteValueDoc {
  quoteValueId: string;
  rfxId: string;
  vendorId: string;
  responseId: string;
  attachmentId: string | null;
  rfxLine: number | null;
  vendorItemText: string;
  vendorSerialNo?: string | null;
  vendorSize?: string | null;
  sizeUnit?: 'mm' | 'cm' | 'inch' | 'unknown';
  rawPrice: number | null;
  rawPriceText: string;
  rawUnitBasis: RawUnitBasis;
  rawCurrency: string;
  gstIncluded: boolean | null;
  priceTiers?: PriceTier[];
  isRevision?: boolean;
  isSuperseded?: boolean;
  supersedesNote?: string | null;
  visualIssues?: string | null;
  offeredSpec?: string | null;
  ruleReference?: RateRuleReference | null;
  sourceSnippet: string;
  sourceLocation: string;
  extractionConfidence: ConfidenceLevel;
  extractionReason: string;
  matchConfidence: ConfidenceLevel;
  matchReason: string;
  normalizedInrPerUom: number | null;
  freightInrPerUom: number | null;
  landedInrPerUom: number | null;
  conversionSteps: string[];
  status: QuoteStatus;
  flags: string[];
  buyerConfirmed: boolean;
  buyerOverrideValue: number | null;
  buyerNote: string | null;
  ownerUid: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface SourcedField<T = string> {
  value: T | null;
  sourceSnippet: string;
  confidence: ConfidenceLevel;
}

export interface FxRateUsed {
  rate: number;
  date: string;
  source: string;
  sourceSnippet?: string;
  confidence?: ConfidenceLevel;
}

export interface VendorDiscount {
  description: string;
  percent: number;
  conditional: boolean;
  condition: string;
  applied: boolean;
  sourceSnippet: string;
  confidence: ConfidenceLevel;
}

export type FreightBasis =
  | 'included'
  | 'percent_estimate'
  | 'per_kg'
  | 'at_actuals_no_estimate';

export interface VendorFreight {
  basis: FreightBasis;
  value: number | null;
  sourceSnippet: string;
  confidence: ConfidenceLevel;
}

export interface OneTimeCharge {
  description: string;
  amount: number;
  rfxLines: number[];
  sourceSnippet: string;
  confidence: ConfidenceLevel;
}

export interface SpecDeviation {
  rfxLine: number | null;
  description: string;
  sourceSnippet: string;
  confidence: ConfidenceLevel;
}

export type QuestionnaireGateStatus =
  | 'PASS'
  | 'PASS WITH WARNINGS'
  | 'FAIL'
  | 'UNVERIFIED';

export interface QuestionnaireGateSummary {
  status: QuestionnaireGateStatus;
  reasons: string[];
}

export interface VendorTermsDoc {
  vendorId: string;
  rfxId: string;
  currency?: SourcedField<string>;
  fxRateUsed?: FxRateUsed | null;
  discounts?: VendorDiscount[];
  freight?: VendorFreight | null;
  gstBasis?: SourcedField<string>;
  paymentTerms?: SourcedField<string>;
  validityUntil?: SourcedField<string>;
  moq?: SourcedField<string>;
  leadTime?: SourcedField<string> | null;
  quotationDate?: SourcedField<string> | null;
  oneTimeCharges?: OneTimeCharge[];
  priceVariationClause?: SourcedField<string>;
  specDeviations?: SpecDeviation[];
  missingAttachments: string[];
  rateRules?: RateRuleReference[];
  questionnaireGate?: QuestionnaireGateSummary | null;
  otherNotes?: SourcedField<string>;
  ownerUid: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type AnswerSource =
  | 'this response'
  | "previous year's records"
  | 'certificate'
  | 'not provided';

export type AnswerResult = 'pass' | 'fail' | 'warning' | 'unverified' | 'n/a';

export interface QuestionnaireAnswerDoc {
  answerId: string;
  rfxId: string;
  vendorId: string;
  responseId?: string | null;
  vendorName?: string;
  submittedDate?: string;
  fileName?: string;
  importedAt?: string;
  questionId: string;
  answerText: string;
  normalizedValue: string;
  source: AnswerSource;
  sourceSnippet: string;
  confidence: ConfidenceLevel;
  result: AnswerResult;
  reason: string;
  ownerUid: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type CertificateDocType = 'ISO 9001' | 'FSC' | 'test report' | 'GST' | 'other';

export interface DocumentRecordDoc {
  documentId: string;
  rfxId: string;
  vendorId: string;
  responseId?: string | null;
  attachmentId: string;
  docType: CertificateDocType;
  companyName?: string | null;
  certificateNo: string | null;
  standard?: string | null;
  validUntil: string | null;
  isValidOnAwardDate: boolean;
  notes: string;
  ownerUid: string;
  createdAt?: unknown;
}

export interface DetectedRateRow {
  label: string;
  value: string;
  unit: string;
  sheetName: string;
  rawRow: string;
}

export interface HistoricalContractTerms {
  boardRatesByPly: Record<string, { rate: string; unit: string; raw: string }>;
  printingAdder: string | null;
  freightPerKg: string | null;
  payment: string | null;
  contractNumber?: string | null;
  contractPeriod?: string | null;
  importedAt?: string;
  detectedTerms: DetectedRateRow[];
  sheetNames: string[];
}

export interface HistoricalContractEntryDoc {
  entryId: string;
  recordType: 'terms' | 'row';
  fileName: string;
  sheetName: string;
  rowIndex?: number;
  rowData?: Record<string, string | number | boolean | null>;
  rawText: string;
  terms?: HistoricalContractTerms;
  ownerUid: string;
  createdAt?: unknown;
}

export interface FxRateSetting {
  currency: string;
  rateToInr: number;
  asOfDate: string;
  source: string;
  /** true once the buyer has saved this rate in Settings (overrides vendor-stated rates) */
  buyerSet?: boolean;
}

export interface FreightAssumptionSetting {
  vendorId: string;
  /** 'from_vendor' = no override, use the vendor's own freight terms */
  basis: FreightBasis | 'from_vendor';
  value: number;
  note: string;
}

export interface SettingsDoc {
  fxRates: FxRateSetting[];
  freightAssumptions: FreightAssumptionSetting[];
  ownerUid: string;
  updatedAt?: unknown;
}

export type AuditActor = 'system' | 'buyer';

export interface AuditLogEntryDoc {
  auditId: string;
  timestamp: string;
  actor: AuditActor;
  action: string;
  entityType: string;
  entityId: string;
  before: string | null;
  after: string | null;
  note: string | null;
  ownerUid: string;
  createdAt?: unknown;
}

export type NavSection =
  | 'rfx'
  | 'rfx_copilot'
  | 'historical_data'
  | 'outbox'
  | 'inbox'
  | 'review_queue'
  | 'comparison'
  | 'analyst'
  | 'audit_log'
  | 'settings';
