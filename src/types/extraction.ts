import type {
  AttachmentKind,
  CertificateDocType,
  ConfidenceLevel,
  FreightBasis,
  PriceTier,
  RateRuleReference,
  RawUnitBasis,
  RfxLineItem,
  RfxQuestion,
  RfxTerms,
} from './rfx';

export interface ExtractAttachmentInput {
  attachmentId: string;
  fileName: string;
  mimeType: string;
  kind: AttachmentKind;
  dataBase64: string;
}

export interface ExtractRequestPayload {
  rfx: {
    rfxId: string;
    category: string;
    scope: string;
    contractPeriod: string;
    deadline: string | null;
    terms: RfxTerms;
    questionnaire: RfxQuestion[];
    lineItems: RfxLineItem[];
  };
  vendor: {
    vendorId: string;
    name: string;
  };
  email: {
    responseId: string;
    fromAddress: string;
    subject: string;
    receivedAt: string;
    emailBody: string;
  };
  attachment: ExtractAttachmentInput | null;
}

export interface ExtractedPriceItem {
  vendorItemText: string;
  vendorSerialNo: string | null;
  vendorSize: string | null;
  sizeUnit: 'mm' | 'cm' | 'inch' | 'unknown';
  rawPriceText: string;
  rawPrice: number | null;
  priceBasis: RawUnitBasis;
  currency: string;
  gstIncluded: boolean | null;
  priceTiers: PriceTier[];
  isRevision: boolean;
  isSuperseded: boolean;
  supersedesNote: string | null;
  visualIssues: string | null;
  offeredSpec: string | null;
  matchedRfxLine: number | null;
  matchConfidence: ConfidenceLevel;
  matchReason: string;
  sourceSnippet: string;
  sourceLocation: string;
  extractionConfidence: ConfidenceLevel;
  extractionReason: string;
}

export interface ExtractedRateRule extends RateRuleReference {
  matchedRfxLines: number[];
  confidence: ConfidenceLevel;
}

export interface ExtractedSourcedString {
  value: string | null;
  sourceSnippet: string;
  confidence: ConfidenceLevel;
}

export interface ExtractedDiscount {
  description: string;
  percent: number;
  conditional: boolean;
  condition: string;
  sourceSnippet: string;
  confidence: ConfidenceLevel;
}

export interface ExtractedFreight {
  basis: FreightBasis;
  value: number | null;
  sourceSnippet: string;
  confidence: ConfidenceLevel;
}

export interface ExtractedOneTimeCharge {
  description: string;
  amount: number;
  rfxLines: number[];
  sourceSnippet: string;
  confidence: ConfidenceLevel;
}

export interface ExtractedSpecDeviation {
  rfxLine: number | null;
  description: string;
  sourceSnippet: string;
  confidence: ConfidenceLevel;
}

export interface ExtractedFxRate {
  rate: number | null;
  date: string;
  sourceSnippet: string;
  confidence: ConfidenceLevel;
}

export interface ExtractedTermsBlock {
  currency: ExtractedSourcedString | null;
  fxRate: ExtractedFxRate | null;
  discounts: ExtractedDiscount[];
  freight: ExtractedFreight | null;
  gstBasis: ExtractedSourcedString | null;
  paymentTerms: ExtractedSourcedString | null;
  validityWritten: ExtractedSourcedString | null;
  validityComputedDate: string | null;
  moq: ExtractedSourcedString | null;
  oneTimeCharges: ExtractedOneTimeCharge[];
  priceVariationClause: ExtractedSourcedString | null;
  leadTime: ExtractedSourcedString | null;
  quotationDate: ExtractedSourcedString | null;
  specDeviations: ExtractedSpecDeviation[];
  otherNotes: ExtractedSourcedString | null;
}

export interface ExtractedQuestionnaireItem {
  questionId: string;
  answerText: string;
  normalizedValue: string;
  source: 'this response' | "previous year's records" | 'certificate' | 'not provided';
  sourceSnippet: string;
  confidence: ConfidenceLevel;
  reason: string;
}

export interface ExtractedDocumentRecord {
  docType: CertificateDocType;
  companyName: string | null;
  certificateNo: string | null;
  standard: string | null;
  validUntil: string | null;
  remarks: string;
}

export interface GeminiExtractionOutput {
  priceItems: ExtractedPriceItem[];
  rateRules: ExtractedRateRule[];
  terms: ExtractedTermsBlock;
  questionnaire: ExtractedQuestionnaireItem[];
  documents: ExtractedDocumentRecord[];
  mentionedButMissing: string[];
}

export interface ExtractApiResponse {
  ok: true;
  modelUsed: string;
  retryCount: number;
  attachmentId: string | null;
  fileName: string;
  preparedMode: 'excel_table' | 'word_paragraphs' | 'pdf_inline' | 'image_inline' | 'text' | 'email_only';
  extraction: GeminiExtractionOutput;
}
