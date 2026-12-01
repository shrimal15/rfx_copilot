import type {
  ExtractApiResponse,
  ExtractedDiscount,
  ExtractedFreight,
  ExtractedOneTimeCharge,
  ExtractedPriceItem,
  ExtractedQuestionnaireItem,
  ExtractedRateRule,
  ExtractedSourcedString,
  ExtractedSpecDeviation,
} from '../types/extraction.ts';
import type {
  ConfidenceLevel,
  DocumentRecordDoc,
  QuestionnaireAnswerDoc,
  QuestionnaireGateSummary,
  QuoteStatus,
  QuoteValueDoc,
  RateRuleReference,
  RawUnitBasis,
  RfxDoc,
  RfxLineItem,
  RfxQuestion,
  SourcedField,
  VendorDoc,
  VendorTermsDoc,
} from '../types/rfx.ts';
import { formatIstDate, parseDateFlexible, sanitizeFirestoreId } from './formatters.ts';
import { detectMissingAttachments } from './missingAttachments.ts';

const CONFIDENCE_RANK: Record<ConfidenceLevel, number> = {
  high: 3,
  medium: 2,
  low: 1,
};

function normalizeQId(rawId: string): string {
  const m = String(rawId || '').trim().match(/^q[\s_-]*(\d+)$/i);
  return m ? `Q${m[1]}` : String(rawId || '').trim().toUpperCase();
}

function mapRuleBasisToRawUnitBasis(basis: string): RawUnitBasis {
  const b = basis.toLowerCase();
  if (b.includes('1000')) return 'per 1000';
  if (b.includes('100')) return 'per 100';
  if (b.includes('kg')) return 'per kg';
  if (b.includes('roll')) return 'per roll';
  if (b.includes('set')) return 'per set';
  if (b.includes('pair')) return 'per pair';
  if (b.includes('piece') || b.includes('pc') || b.includes('nos') || b.includes('each')) {
    return 'per piece';
  }
  return 'other';
}

function matchesRateRuleToLine(
  rule: ExtractedRateRule,
  line: RfxLineItem
): boolean {
  if (Array.isArray(rule.matchedRfxLines) && rule.matchedRfxLines.includes(line.line)) {
    return true;
  }
  const applies = (rule.appliesTo || '').toLowerCase();
  const plyStr = String(line.ply || '').toLowerCase();

  // Check ply filter (e.g. "5-ply", "all 5-ply lines")
  const plyMatch = applies.match(/\b([357])\s*-?\s*ply\b/);
  if (plyMatch) {
    const rulePlyDigit = plyMatch[1];
    if (!plyStr.includes(rulePlyDigit)) return false;
    if (applies.includes('plain') && line.colours > 0) return false;
    if (applies.includes('print') && line.colours === 0) return false;
    return true;
  }

  return false;
}

function isCatchAllRule(rule: ExtractedRateRule): boolean {
  const applies = (rule.appliesTo || '').toLowerCase();
  const basis = (rule.basis || '').toLowerCase();
  return (
    applies.includes('all other') ||
    applies.includes('remaining') ||
    applies.includes('rest') ||
    applies.includes('other line') ||
    applies.includes('all line') ||
    basis.includes('previous contract')
  );
}

function pickBestSourcedField(
  existing: SourcedField<string> | null | undefined,
  incoming: ExtractedSourcedString | null | undefined
): SourcedField<string> | undefined {
  if (!incoming || (!incoming.value && !incoming.sourceSnippet)) {
    return existing ?? undefined;
  }
  if (!existing || (!existing.value && !existing.sourceSnippet)) {
    return {
      value: incoming.value,
      sourceSnippet: incoming.sourceSnippet,
      confidence: incoming.confidence,
    };
  }
  const existingHasVal = Boolean(existing.value && existing.value.trim());
  const incomingHasVal = Boolean(incoming.value && incoming.value.trim());
  if (!existingHasVal && incomingHasVal) {
    return {
      value: incoming.value,
      sourceSnippet: incoming.sourceSnippet,
      confidence: incoming.confidence,
    };
  }
  if (
    incomingHasVal &&
    CONFIDENCE_RANK[incoming.confidence] > CONFIDENCE_RANK[existing.confidence]
  ) {
    return {
      value: incoming.value,
      sourceSnippet: incoming.sourceSnippet,
      confidence: incoming.confidence,
    };
  }
  return existing;
}

function parseContractDates(rfx: RfxDoc): {
  startDate: Date | null;
  endDate: Date | null;
} {
  const period = (rfx.contractPeriod || '').trim();
  if (period) {
    const parts = period.split(/\s+(?:to|until|through|–|—)\s+|\s+-\s+/i);
    if (parts.length === 2) {
      const startDate = parseDateFlexible(parts[0]);
      const endDate = parseDateFlexible(parts[1]);
      return { startDate, endDate };
    }
    const single = parseDateFlexible(period);
    if (single) return { startDate: single, endDate: null };
  }
  return {
    startDate: parseDateFlexible(rfx.deadline),
    endDate: null,
  };
}

function parsePpmWithExplicitUnit(text: string): number | null {
  const cleaned = text.replace(/,/g, '').trim();
  if (!cleaned) return null;

  const pctMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*%/);
  if (pctMatch) {
    const pct = Number(pctMatch[1]);
    if (!Number.isNaN(pct)) return pct * 10000;
  }

  const ppmMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*ppm\b/i);
  if (ppmMatch) {
    const ppm = Number(ppmMatch[1]);
    if (!Number.isNaN(ppm)) return ppm;
  }

  return null;
}

function parseBareNumber(text: string): number | null {
  const cleaned = text.replace(/,/g, '').trim();
  if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
    const num = Number(cleaned);
    if (!Number.isNaN(num)) return num;
  }
  return null;
}

function parseInHouseLabBoolean(
  normalizedValue: string,
  answerText: string
): boolean | null {
  const norm = normalizedValue.trim().toLowerCase();
  const ans = answerText.trim().toLowerCase();

  if (norm === 'true' || norm === 'yes') return true;
  if (norm === 'false' || norm === 'no') return false;

  if (
    /\b(?:outside|external|third[\s-]*party|3rd[\s-]*party|outsourced)\b/i.test(
      `${norm} ${ans}`
    ) ||
    /\bno\s+in[\s-]*house\b/i.test(`${norm} ${ans}`) ||
    /^(?:no|false)\b/i.test(ans)
  ) {
    return false;
  }

  if (
    /\b(?:in[\s-]*house|own\s+lab|nabl|internal\s+lab)\b/i.test(`${norm} ${ans}`) ||
    /^(?:yes|true)\b/i.test(ans)
  ) {
    return true;
  }

  return null;
}

function isPreviousYearReference(item: ExtractedQuestionnaireItem): boolean {
  if (item.source === "previous year's records") return true;
  const combined = `${item.answerText} ${item.normalizedValue} ${item.sourceSnippet}`.toLowerCase();
  return (
    combined.includes('last year') ||
    combined.includes('previous year') ||
    combined.includes('same as prior') ||
    combined.includes('unchanged from 202')
  );
}

function isMandatoryQuestion(q: RfxQuestion, normalizedQId: string): boolean {
  if (q.type === 'mandatory') return true;
  if (/^mandatory\b/i.test((q.rule || '').trim())) return true;
  if (normalizedQId === 'Q1' || normalizedQId === 'Q2' || normalizedQId === 'Q3') {
    return true;
  }
  return false;
}

function selectBestIsoCertificate(
  documents: DocumentRecordDoc[]
): DocumentRecordDoc | undefined {
  const candidates = documents.filter(
    (d) =>
      d.docType === 'ISO 9001' ||
      Boolean(d.standard && /9001|iso/i.test(d.standard))
  );
  if (candidates.length === 0) return undefined;

  const score = (d: DocumentRecordDoc): number => {
    let s = 0;
    if (d.validUntil && parseDateFlexible(d.validUntil)) s += 8;
    if (d.certificateNo && d.certificateNo.trim()) s += 4;
    if (!/^attached as\b/i.test((d.notes || '').trim())) s += 2;
    if (d.docType === 'ISO 9001') s += 1;
    return s;
  };

  return [...candidates].sort((a, b) => score(b) - score(a))[0];
}

export function evaluateQuestionnaireAndGate(params: {
  ownerUid: string;
  rfx: RfxDoc;
  vendor: VendorDoc;
  responseId: string;
  documents: DocumentRecordDoc[];
  extractedQByQId: Map<string, ExtractedQuestionnaireItem[]>;
  historicalAnswers: QuestionnaireAnswerDoc[];
}): {
  questionnaireAnswers: QuestionnaireAnswerDoc[];
  questionnaireGate: QuestionnaireGateSummary;
} {
  const {
    ownerUid,
    rfx,
    vendor,
    responseId,
    documents,
    extractedQByQId,
    historicalAnswers,
  } = params;

  const { startDate: contractStartDate, endDate: contractEndDate } =
    parseContractDates(rfx);

  const historicalByQId = new Map<string, QuestionnaireAnswerDoc>();
  const vNameLower = vendor.name.trim().toLowerCase();
  for (const ha of historicalAnswers) {
    if (ha.source !== "previous year's records") continue;
    const generic = /^(pvt|ltd|private|limited|packaging|industries|corrugated|corrugators|boxes|cartons|solutions|and|co|the)$/;
    const tokens = (x: string) =>
      x.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((t) => t.length >= 4 && !generic.test(t));
    const haName = `${ha.vendorName || ''} ${ha.fileName || ''}`.toLowerCase().replace(/[_-]/g, ' ');
    const matchVendor =
      ha.vendorId === vendor.vendorId ||
      (ha.vendorName && ha.vendorName.trim().toLowerCase() === vNameLower) ||
      tokens(vendor.name).some((t) => haName.includes(t));
    if (!matchVendor) continue;
    historicalByQId.set(normalizeQId(ha.questionId), ha);
  }

  const isoCert = selectBestIsoCertificate(documents);

  const questionnaireAnswers: QuestionnaireAnswerDoc[] = [];
  const gateFailReasons: string[] = [];
  const gateWarningReasons: string[] = [];
  const gateUnverifiedReasons: string[] = [];

  for (const q of rfx.questionnaire) {
    const qId = normalizeQId(q.id);
    const mandatory = isMandatoryQuestion(q, qId);
    const candidates = (extractedQByQId.get(qId) || []).filter(
      (c) =>
        c.source !== 'not provided' &&
        (c.answerText.trim() || c.normalizedValue.trim())
    );
    candidates.sort((a, b) => {
      const aCert = a.source === 'certificate' ? 1 : 0;
      const bCert = b.source === 'certificate' ? 1 : 0;
      if (bCert !== aCert) return bCert - aCert;
      return CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence];
    });

    const bestCurrent = candidates[0] || null;
    const hist = historicalByQId.get(qId) || null;
    const isStaleRef = bestCurrent ? isPreviousYearReference(bestCurrent) : false;

    let answerText = bestCurrent?.answerText || '';
    let normalizedValue = bestCurrent?.normalizedValue || '';
    let source: QuestionnaireAnswerDoc['source'] =
      bestCurrent?.source || 'not provided';
    let sourceSnippet = bestCurrent?.sourceSnippet || '';
    let confidence: ConfidenceLevel = bestCurrent?.confidence || 'low';

    if ((!bestCurrent || isStaleRef) && hist) {
      answerText = bestCurrent?.answerText
        ? `${bestCurrent.answerText} (Prior year: ${hist.answerText})`
        : hist.answerText;
      normalizedValue = hist.normalizedValue || bestCurrent?.normalizedValue || '';
      source = "previous year's records";
      sourceSnippet =
        bestCurrent?.sourceSnippet || hist.sourceSnippet || 'Historical questionnaire';
      confidence = bestCurrent?.confidence || hist.confidence || 'medium';
    } else if (isStaleRef) {
      source = "previous year's records";
    }

    let result: QuestionnaireAnswerDoc['result'] = 'unverified';
    let reason = '';

    // Deterministic mandatory checks
    if (qId === 'Q1') {
      const histIsoDate =
        !isoCert && source === "previous year's records"
          ? (() => {
              const m = `${answerText} ${normalizedValue}`.match(
                /\d{1,2}[\s-][A-Za-z]{3,9}[\s-]\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{4}/
              );
              return m ? parseDateFlexible(m[0]) : null;
            })()
          : null;
      if (!isoCert && histIsoDate) {
        // Vendor said "same as last year": use last year's stated validity, but never as a clean pass
        if (contractStartDate && histIsoDate.getTime() < contractStartDate.getTime()) {
          result = 'fail';
          reason = `Per last year's questionnaire, ISO 9001 valid only until ${formatIstDate(histIsoDate)} — before contract start; no current certificate submitted`;
        } else if (contractEndDate && histIsoDate.getTime() <= contractEndDate.getTime()) {
          result = 'warning';
          reason = `Per last year's questionnaire (stale), ISO 9001 valid until ${formatIstDate(histIsoDate)} — expires during the contract; no current certificate submitted`;
        } else {
          result = 'warning';
          reason = `Per last year's questionnaire (stale), ISO 9001 valid until ${formatIstDate(histIsoDate)}; no current certificate submitted`;
        }
      } else if (!isoCert) {
        result = 'unverified';
        if (source === "previous year's records") {
          reason =
            'No ISO 9001 certificate attached in this response (referenced previous year only)';
        } else if (source === 'this response' && answerText.trim()) {
          reason =
            'ISO 9001 claimed in response, but no certificate attached to verify validity';
        } else {
          reason = 'No ISO 9001 certificate attached in this response';
        }
      } else {
        const expiryDate = isoCert.validUntil
          ? parseDateFlexible(isoCert.validUntil)
          : null;
        const vendorMismatchNote =
          isoCert.companyName &&
          !isoCert.companyName.toLowerCase().includes(vNameLower.split(' ')[0]) &&
          !vNameLower.includes(isoCert.companyName.toLowerCase().split(' ')[0])
            ? ` (Note: certificate holder "${isoCert.companyName}")`
            : '';

        if (!expiryDate) {
          result = 'unverified';
          reason = `ISO 9001 certificate attached (${isoCert.certificateNo || 'no cert #'}) but validity date could not be parsed${vendorMismatchNote}`;
        } else if (
          contractStartDate &&
          expiryDate.getTime() < contractStartDate.getTime()
        ) {
          result = 'fail';
          reason = `ISO 9001 certificate expired on ${isoCert.validUntil} before contract start (${formatIstDate(contractStartDate)})${vendorMismatchNote}`;
        } else if (
          contractEndDate &&
          expiryDate.getTime() <= contractEndDate.getTime()
        ) {
          result = 'warning';
          reason = `ISO 9001 certificate valid on contract start but expires during contract period on ${isoCert.validUntil}${vendorMismatchNote}`;
        } else {
          result = 'pass';
          reason = `ISO 9001 certificate (${isoCert.certificateNo || 'attached'}) valid until ${isoCert.validUntil}${vendorMismatchNote}`;
        }

        const certSummary = `ISO 9001 certificate ${isoCert.certificateNo || ''} valid until ${isoCert.validUntil || 'unknown'}`.trim();
        if (!answerText) {
          answerText = certSummary;
        }
        normalizedValue = isoCert.validUntil || normalizedValue || 'attached';
        source = 'certificate';
        if (!sourceSnippet) {
          sourceSnippet = isoCert.notes || certSummary;
        }
        confidence = 'high';
      }
    } else if (qId === 'Q2') {
      const inHouse = parseInHouseLabBoolean(normalizedValue, answerText);
      if (source === 'not provided' || inHouse === null) {
        result = 'unverified';
        reason =
          source === 'not provided'
            ? 'In-house testing lab capability not mentioned'
            : 'In-house lab status ambiguous';
      } else if (inHouse === false) {
        result = 'fail';
        normalizedValue = 'false';
        reason = 'Mandatory requirement failed: no in-house testing lab';
      } else if (source === "previous year's records") {
        result = 'warning';
        normalizedValue = 'true';
        reason = "stale — from last year's questionnaire";
      } else {
        result = 'pass';
        normalizedValue = 'true';
        reason = 'In-house testing lab confirmed';
      }
    } else if (qId === 'Q3') {
      const ppm =
        parsePpmWithExplicitUnit(answerText) ??
        parsePpmWithExplicitUnit(normalizedValue) ??
        parseBareNumber(normalizedValue) ??
        parseBareNumber(answerText);
      if (source === 'not provided' || ppm === null) {
        result = 'unverified';
        reason =
          source === 'not provided'
            ? 'Customer rejection / defect rate (PPM) not provided'
            : `Could not parse numeric PPM value from "${answerText}"`;
      } else {
        const roundedPpm = Math.round(ppm);
        normalizedValue = `${roundedPpm.toLocaleString('en-US')} ppm`;
        if (ppm >= 5000) {
          result = 'fail';
          reason = `Mandatory limit exceeded: ${normalizedValue} (must be < 5,000 ppm)`;
        } else if (source === "previous year's records") {
          result = 'warning';
          reason = `stale — from last year's questionnaire (${normalizedValue})`;
        } else {
          result = 'pass';
          reason = `${normalizedValue} (< 5,000 ppm limit)`;
        }
      }
    } else {
      // Q4..Q11
      if (
        source === 'not provided' ||
        (!answerText.trim() && !normalizedValue.trim())
      ) {
        result = 'unverified';
        reason = 'Not provided in this response';
      } else if (source === "previous year's records") {
        result = 'warning';
        reason = "stale — from last year's questionnaire";
      } else {
        result = 'pass';
        reason = bestCurrent?.reason || 'Provided in current response';
      }
    }

    if (result === 'fail' && mandatory) {
      gateFailReasons.push(`${qId}: ${reason}`);
    } else if (result === 'fail') {
      gateWarningReasons.push(`${qId}: ${reason}`);
    } else if (result === 'warning') {
      gateWarningReasons.push(`${qId}: ${reason}`);
    } else if (result === 'unverified' && mandatory) {
      gateUnverifiedReasons.push(`${qId}: ${reason}`);
    }

    questionnaireAnswers.push({
      answerId: sanitizeFirestoreId(`qa_${responseId}_${qId}`),
      rfxId: rfx.rfxId,
      vendorId: vendor.vendorId,
      responseId,
      vendorName: vendor.name,
      questionId: qId,
      answerText: answerText || '—',
      normalizedValue: normalizedValue || '',
      source,
      sourceSnippet,
      confidence,
      result,
      reason,
      ownerUid,
    });
  }

  const allUnverifiedOrEmpty =
    questionnaireAnswers.length === 0 ||
    questionnaireAnswers.every(
      (a) => a.result === 'unverified' || a.result === 'n/a'
    );

  let gateStatus: QuestionnaireGateSummary['status'];
  let gateReasons: string[];

  if (gateFailReasons.length > 0) {
    gateStatus = 'FAIL';
    gateReasons = [
      ...gateFailReasons,
      ...gateWarningReasons,
      ...gateUnverifiedReasons,
    ];
  } else if (allUnverifiedOrEmpty) {
    gateStatus = 'UNVERIFIED';
    gateReasons =
      gateUnverifiedReasons.length > 0
        ? gateUnverifiedReasons
        : ['No questionnaire responses or supporting certificates provided'];
  } else if (gateWarningReasons.length > 0 || gateUnverifiedReasons.length > 0) {
    gateStatus = 'PASS WITH WARNINGS';
    gateReasons = [...gateWarningReasons, ...gateUnverifiedReasons];
  } else {
    gateStatus = 'PASS';
    gateReasons = [
      'All mandatory compliance checks passed with current response evidence',
    ];
  }

  return {
    questionnaireAnswers,
    questionnaireGate: {
      status: gateStatus,
      reasons: gateReasons,
    },
  };
}

export function buildExtractionSaveBundle(params: {
  ownerUid: string;
  rfx: RfxDoc;
  vendor: VendorDoc;
  responseId: string;
  responseEmail?: { emailBody: string; subject: string };
  uploadedAttachments?: Array<{ fileName: string; kind?: string }>;
  fileResults: ExtractApiResponse[];
  existingVendorTerms?: VendorTermsDoc | null;
  emailMissingAttachments?: string[];
  historicalAnswers: QuestionnaireAnswerDoc[];
}): {
  quoteValues: QuoteValueDoc[];
  documents: DocumentRecordDoc[];
  questionnaireAnswers: QuestionnaireAnswerDoc[];
  vendorTerms: VendorTermsDoc;
  stats: {
    priceItemsCount: number;
    matchedLinesCount: number;
    unmatchedCount: number;
    pendingRuleCount: number;
    notQuotedCount: number;
    documentsCount: number;
    gateStatus: QuestionnaireGateSummary['status'];
  };
} {
  const {
    ownerUid,
    rfx,
    vendor,
    responseId,
    responseEmail,
    uploadedAttachments,
    fileResults,
    existingVendorTerms,
    emailMissingAttachments,
    historicalAnswers,
  } = params;

  const { startDate: contractStartDate } = parseContractDates(rfx);

  const quoteValues: QuoteValueDoc[] = [];
  const allRateRules: ExtractedRateRule[] = [];
  const documents: DocumentRecordDoc[] = [];

  let mergedCurrency: SourcedField<string> | undefined;
  let mergedFxRate: VendorTermsDoc['fxRateUsed'] = null;
  let mergedFreight: VendorTermsDoc['freight'] = null;
  let mergedGstBasis: SourcedField<string> | undefined;
  let mergedPayment: SourcedField<string> | undefined;
  let mergedValidity: SourcedField<string> | undefined;
  let mergedMoq: SourcedField<string> | undefined;
  let mergedLeadTime: SourcedField<string> | undefined;
  let mergedQuotationDate: SourcedField<string> | undefined;
  let mergedPvc: SourcedField<string> | undefined;
  let mergedOtherNotes: SourcedField<string> | undefined;

  const discountsList: ExtractedDiscount[] = [];
  const oneTimeList: ExtractedOneTimeCharge[] = [];
  const specDevList: ExtractedSpecDeviation[] = [];

  const extractedQByQId = new Map<string, ExtractedQuestionnaireItem[]>();

  let quoteIdx = 0;
  let docIdx = 0;

  for (const res of fileResults) {
    const ext = res.extraction;

    // 1. Price items
    for (const item of ext.priceItems) {
      quoteIdx += 1;
      const flags: string[] = [];
      if (item.isRevision && item.isSuperseded) {
        flags.push('Superseded revision');
      } else if (item.isRevision && !item.isSuperseded) {
        flags.push('Active revision');
      }
      if (item.visualIssues) {
        flags.push(item.visualIssues);
      }
      if (item.offeredSpec) {
        flags.push(`Spec deviation: ${item.offeredSpec}`);
      }
      if (item.priceTiers && item.priceTiers.length > 0) {
        flags.push(`Tiered pricing (${item.priceTiers.length} slabs)`);
      }
      if (item.matchedRfxLine === null) {
        flags.push('Unmatched to RFx line');
      }
      if (item.extractionConfidence !== 'high') {
        flags.push(`Extraction confidence: ${item.extractionConfidence}`);
      }
      if (item.matchedRfxLine !== null && item.matchConfidence !== 'high') {
        flags.push(`Match confidence: ${item.matchConfidence}`);
      }

      const isHighConfidenceActive =
        item.extractionConfidence === 'high' &&
        item.matchConfidence === 'high' &&
        !item.isSuperseded &&
        !item.visualIssues &&
        item.rawPrice !== null &&
        item.matchedRfxLine !== null;

      const status: QuoteStatus = isHighConfidenceActive
        ? 'extracted'
        : 'needs_review';

      quoteValues.push({
        quoteValueId: sanitizeFirestoreId(
          `qv_${responseId}_${quoteIdx}_${item.matchedRfxLine ?? 'unmatched'}`
        ),
        rfxId: rfx.rfxId,
        vendorId: vendor.vendorId,
        responseId,
        attachmentId: res.attachmentId,
        rfxLine: item.matchedRfxLine ?? null,
        vendorItemText: item.vendorItemText || '—',
        vendorSerialNo: item.vendorSerialNo ?? null,
        vendorSize: item.vendorSize ?? null,
        sizeUnit: item.sizeUnit || 'unknown',
        rawPrice: item.rawPrice ?? null,
        rawPriceText: item.rawPriceText || '—',
        rawUnitBasis: item.priceBasis || 'other',
        rawCurrency: item.currency || 'INR',
        gstIncluded:
          typeof item.gstIncluded === 'boolean' ? item.gstIncluded : null,
        priceTiers: Array.isArray(item.priceTiers) ? item.priceTiers : [],
        isRevision: Boolean(item.isRevision),
        isSuperseded: Boolean(item.isSuperseded),
        supersedesNote: item.supersedesNote ?? null,
        visualIssues: item.visualIssues ?? null,
        offeredSpec: item.offeredSpec ?? null,
        ruleReference: null,
        sourceSnippet: item.sourceSnippet || '',
        sourceLocation: item.sourceLocation || res.fileName,
        extractionConfidence: item.extractionConfidence || 'low',
        extractionReason: item.extractionReason || '',
        matchConfidence: item.matchConfidence || 'low',
        matchReason: item.matchReason || '',
        normalizedInrPerUom: null,
        freightInrPerUom: null,
        landedInrPerUom: null,
        conversionSteps: [],
        status,
        flags: Array.from(new Set(flags)),
        buyerConfirmed: false,
        buyerOverrideValue: null,
        buyerNote: null,
        ownerUid,
      });
    }

    // 2. Rate rules
    for (const rule of ext.rateRules) {
      allRateRules.push(rule);
    }

    // 3. Terms merging
    const t = ext.terms;
    if (t) {
      mergedCurrency = pickBestSourcedField(mergedCurrency, t.currency);
      mergedGstBasis = pickBestSourcedField(mergedGstBasis, t.gstBasis);
      mergedPayment = pickBestSourcedField(mergedPayment, t.paymentTerms);
      mergedMoq = pickBestSourcedField(mergedMoq, t.moq);
      mergedLeadTime = pickBestSourcedField(mergedLeadTime, t.leadTime);
      mergedQuotationDate = pickBestSourcedField(mergedQuotationDate, t.quotationDate);
      mergedPvc = pickBestSourcedField(mergedPvc, t.priceVariationClause);
      mergedOtherNotes = pickBestSourcedField(mergedOtherNotes, t.otherNotes);

      // Validity (preserve written + computed date if provided)
      if (t.validityWritten && (t.validityWritten.value || t.validityComputedDate)) {
        const formattedValidity = t.validityComputedDate
          ? `${t.validityWritten.value || 'Valid until'} (${t.validityComputedDate})`
          : t.validityWritten.value;
        mergedValidity = pickBestSourcedField(mergedValidity, {
          value: formattedValidity,
          sourceSnippet: t.validityWritten.sourceSnippet,
          confidence: t.validityWritten.confidence,
        });
      }

      if (t.fxRate && t.fxRate.rate !== null) {
        if (
          !mergedFxRate ||
          CONFIDENCE_RANK[t.fxRate.confidence] >
            CONFIDENCE_RANK[mergedFxRate.confidence || 'low']
        ) {
          mergedFxRate = {
            rate: t.fxRate.rate,
            date: t.fxRate.date || '',
            source: res.fileName,
            sourceSnippet: t.fxRate.sourceSnippet,
            confidence: t.fxRate.confidence,
          };
        }
      }

      if (t.freight) {
        const incomingFreight: NonNullable<VendorTermsDoc['freight']> = {
          basis: t.freight.basis,
          value: t.freight.value,
          sourceSnippet: t.freight.sourceSnippet,
          confidence: t.freight.confidence,
        };
        if (
          !mergedFreight ||
          CONFIDENCE_RANK[incomingFreight.confidence] >
            CONFIDENCE_RANK[mergedFreight.confidence]
        ) {
          mergedFreight = incomingFreight;
        }
      }

      discountsList.push(...(t.discounts || []));
      oneTimeList.push(...(t.oneTimeCharges || []));
      specDevList.push(...(t.specDeviations || []));
    }

    // 4. Documents
    for (const d of ext.documents) {
      docIdx += 1;
      const parsedExpiry = d.validUntil ? parseDateFlexible(d.validUntil) : null;
      const isValidOnAward = Boolean(
        parsedExpiry &&
          (!contractStartDate || parsedExpiry.getTime() >= contractStartDate.getTime())
      );

      documents.push({
        documentId: sanitizeFirestoreId(`doc_${responseId}_${docIdx}`),
        rfxId: rfx.rfxId,
        vendorId: vendor.vendorId,
        responseId,
        attachmentId: res.attachmentId || 'email_body',
        docType: d.docType || 'other',
        companyName: d.companyName ?? null,
        certificateNo: d.certificateNo ?? null,
        standard: d.standard ?? null,
        validUntil: d.validUntil ?? null,
        isValidOnAwardDate: isValidOnAward,
        notes: d.remarks || '',
        ownerUid,
      });
    }

    // 5. Questionnaire items grouped by normalized Q ID
    for (const qa of ext.questionnaire) {
      const qId = normalizeQId(qa.questionId);
      const list = extractedQByQId.get(qId) || [];
      list.push({ ...qa, questionId: qId });
      extractedQByQId.set(qId, list);
    }
  }

  // Apply rate rules and not_quoted for RFx lines without active direct quotes
  const coveredLines = new Set<number>(
    quoteValues
      .filter((q) => q.rfxLine !== null && !q.isSuperseded)
      .map((q) => q.rfxLine as number)
  );

  const specificRules = allRateRules.filter((r) => !isCatchAllRule(r));
  const catchAllRules = allRateRules.filter((r) => isCatchAllRule(r));

  let pendingRuleCount = 0;
  let notQuotedCount = 0;

  for (const li of rfx.lineItems) {
    if (coveredLines.has(li.line)) continue;

    const matchingRule =
      specificRules.find((r) => matchesRateRuleToLine(r, li)) ||
      catchAllRules.find(
        (r) =>
          (Array.isArray(r.matchedRfxLines) && r.matchedRfxLines.includes(li.line)) ||
          isCatchAllRule(r)
      );

    quoteIdx += 1;

    if (matchingRule) {
      pendingRuleCount += 1;
      const ruleRef: RateRuleReference = {
        appliesTo: matchingRule.appliesTo,
        basis: matchingRule.basis,
        rate: matchingRule.rate,
        currency: matchingRule.currency || 'INR',
        source: matchingRule.source,
      };
      quoteValues.push({
        quoteValueId: sanitizeFirestoreId(
          `qv_${responseId}_${quoteIdx}_rule_${li.line}`
        ),
        rfxId: rfx.rfxId,
        vendorId: vendor.vendorId,
        responseId,
        attachmentId: null,
        rfxLine: li.line,
        vendorItemText: `${li.itemCode} — ${li.description}`,
        vendorSerialNo: null,
        vendorSize: li.size,
        sizeUnit: 'mm',
        rawPrice: matchingRule.rate,
        rawPriceText:
          matchingRule.rate !== null
            ? `${matchingRule.currency || 'INR'} ${matchingRule.rate} (${matchingRule.basis})`
            : matchingRule.basis,
        rawUnitBasis: mapRuleBasisToRawUnitBasis(matchingRule.basis),
        rawCurrency: matchingRule.currency || 'INR',
        gstIncluded: null,
        priceTiers: [],
        isRevision: false,
        isSuperseded: false,
        supersedesNote: null,
        visualIssues: null,
        offeredSpec: null,
        ruleReference: ruleRef,
        sourceSnippet: matchingRule.source,
        sourceLocation: 'Rate rule extraction',
        extractionConfidence: matchingRule.confidence || 'medium',
        extractionReason: `Covered by rate rule: ${matchingRule.appliesTo}`,
        matchConfidence: 'medium',
        matchReason: `Matched RFx line ${li.line} via rate rule (${matchingRule.appliesTo})`,
        normalizedInrPerUom: null,
        freightInrPerUom: null,
        landedInrPerUom: null,
        conversionSteps: [],
        status: 'pending_rule',
        flags: [`Rate rule: ${matchingRule.appliesTo}`],
        buyerConfirmed: false,
        buyerOverrideValue: null,
        buyerNote: null,
        ownerUid,
      });
    } else {
      notQuotedCount += 1;
      const explicitNotSupplied =
        mergedOtherNotes?.value &&
        /not\s+(?:suppl|quot|manufactur|bid|offer)/i.test(mergedOtherNotes.value)
          ? mergedOtherNotes.sourceSnippet || mergedOtherNotes.value
          : '';
      quoteValues.push({
        quoteValueId: sanitizeFirestoreId(
          `qv_${responseId}_${quoteIdx}_nq_${li.line}`
        ),
        rfxId: rfx.rfxId,
        vendorId: vendor.vendorId,
        responseId,
        attachmentId: null,
        rfxLine: li.line,
        vendorItemText: `${li.itemCode} — ${li.description}`,
        vendorSerialNo: null,
        vendorSize: li.size,
        sizeUnit: 'mm',
        rawPrice: null,
        rawPriceText: 'Not quoted',
        rawUnitBasis: 'other',
        rawCurrency: mergedCurrency?.value || 'INR',
        gstIncluded: null,
        priceTiers: [],
        isRevision: false,
        isSuperseded: false,
        supersedesNote: null,
        visualIssues: null,
        offeredSpec: null,
        ruleReference: null,
        sourceSnippet:
          explicitNotSupplied ||
          'No item price or applicable rate rule found in this response',
        sourceLocation: 'RFx coverage check',
        extractionConfidence: 'high',
        extractionReason: 'Item not quoted in submitted response',
        matchConfidence: 'high',
        matchReason: `RFx line ${li.line} had no matching quote or rate rule`,
        normalizedInrPerUom: null,
        freightInrPerUom: null,
        landedInrPerUom: null,
        conversionSteps: [],
        status: 'not_quoted',
        flags: ['Not quoted'],
        buyerConfirmed: false,
        buyerOverrideValue: null,
        buyerNote: null,
        ownerUid,
      });
    }
  }

  // Evaluate deterministic questionnaire results (Q1..Q11) & quality gate
  const { questionnaireAnswers, questionnaireGate } =
    evaluateQuestionnaireAndGate({
      ownerUid,
      rfx,
      vendor,
      responseId,
      documents,
      extractedQByQId,
      historicalAnswers,
    });
  const gateStatus = questionnaireGate.status;

  // Deduplicate array fields on terms
  const uniqueDiscounts = discountsList
    .filter((d) => d.description || d.percent)
    .map((d) => ({
      description: d.description,
      percent: d.percent,
      conditional: d.conditional,
      condition: d.condition,
      applied: false,
      sourceSnippet: d.sourceSnippet,
      confidence: d.confidence,
    }));

  const uniqueOneTime = oneTimeList.filter((o) => o.description || o.amount);
  const uniqueSpecDev = specDevList.filter((s) => s.description);

  // Deterministic missing attachment evaluation
  const effectiveUploadedAttachments =
    uploadedAttachments && uploadedAttachments.length > 0
      ? uploadedAttachments
      : fileResults
          .filter((f) => f.attachmentId)
          .map((f) => ({ fileName: f.fileName, kind: f.preparedMode }));

  const computedMissing = detectMissingAttachments(
    responseEmail?.emailBody || '',
    responseEmail?.subject || '',
    effectiveUploadedAttachments,
    {
      documents,
      hasExtractedQuestionnaire: questionnaireAnswers.length > 0,
      hasExtractedQuotes: quoteValues.some((q) => q.status === 'extracted'),
    }
  );

  const finalMissingAttachments =
    responseEmail && (responseEmail.emailBody || responseEmail.subject)
      ? computedMissing
      : (emailMissingAttachments ?? computedMissing);

  const vendorTerms: VendorTermsDoc = {
    vendorId: vendor.vendorId,
    rfxId: rfx.rfxId,
    ...(mergedCurrency ? { currency: mergedCurrency } : {}),
    fxRateUsed: mergedFxRate ?? existingVendorTerms?.fxRateUsed ?? null,
    discounts: uniqueDiscounts,
    freight: mergedFreight ?? null,
    ...(mergedGstBasis ? { gstBasis: mergedGstBasis } : {}),
    ...(mergedPayment ? { paymentTerms: mergedPayment } : {}),
    ...(mergedValidity ? { validityUntil: mergedValidity } : {}),
    ...(mergedMoq ? { moq: mergedMoq } : {}),
    leadTime: mergedLeadTime ?? null,
    quotationDate: mergedQuotationDate ?? null,
    oneTimeCharges: uniqueOneTime,
    ...(mergedPvc ? { priceVariationClause: mergedPvc } : {}),
    specDeviations: uniqueSpecDev,
    missingAttachments: finalMissingAttachments,
    rateRules: allRateRules.map((r) => ({
      appliesTo: r.appliesTo,
      basis: r.basis,
      rate: r.rate,
      currency: r.currency,
      source: r.source,
    })),
    questionnaireGate,
    ...(mergedOtherNotes ? { otherNotes: mergedOtherNotes } : {}),
    ownerUid,
  };

  const priceItemsCount = quoteValues.filter(
    (q) => q.status !== 'not_quoted' && q.status !== 'pending_rule'
  ).length;
  const matchedLinesCount = quoteValues.filter(
    (q) => q.rfxLine !== null && q.status !== 'not_quoted'
  ).length;
  const unmatchedCount = quoteValues.filter(
    (q) => q.rfxLine === null && q.status !== 'not_quoted'
  ).length;

  return {
    quoteValues,
    documents,
    questionnaireAnswers,
    vendorTerms,
    stats: {
      priceItemsCount,
      matchedLinesCount,
      unmatchedCount,
      pendingRuleCount,
      notQuotedCount,
      documentsCount: documents.length,
      gateStatus,
    },
  };
}
