import { GoogleGenAI, Type, type Part, type Schema } from '@google/genai';
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import type {
  ExtractApiResponse,
  ExtractAttachmentInput,
  ExtractRequestPayload,
  GeminiExtractionOutput,
} from '../src/types/extraction.ts';

const GEMINI_MODEL = 'gemini-4-hydrogen';
const GEMINI_FALLBACK_MODEL = 'gemini-3.1-flash-lite';
const MAX_RATE_LIMIT_RETRIES = 3;
const MAX_UNAVAILABLE_RETRIES = 1;
const GEMINI_REQUEST_TIMEOUT_MS = 40000;

function isRateLimitError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const anyErr = err as { status?: number; code?: number; message?: string };
  if (anyErr.status === 429 || anyErr.code === 429) return true;
  const msg = String(anyErr.message || err).toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('rate limit') ||
    msg.includes('too many requests') ||
    msg.includes('quota')
  );
}

function isUnavailableOrTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const anyErr = err as {
    name?: string;
    status?: number;
    code?: number;
    message?: string;
  };
  if (anyErr.status === 503 || anyErr.code === 503) return true;
  if (anyErr.name === 'TimeoutError' || anyErr.name === 'AbortError') return true;
  const msg = String(anyErr.message || err).toLowerCase();
  return (
    msg.includes('503') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('timeout') ||
    msg.includes('timed out')
  );
}

function getErrorStatus(err: unknown): number {
  if (err && typeof err === 'object') {
    const anyErr = err as { status?: number; code?: number };
    if (typeof anyErr.status === 'number' && anyErr.status >= 400) {
      return anyErr.status;
    }
    if (typeof anyErr.code === 'number' && anyErr.code >= 400) {
      return anyErr.code;
    }
  }
  if (isRateLimitError(err)) return 429;
  if (isUnavailableOrTimeoutError(err)) return 503;
  return 500;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatCellDisplay(cell: XLSX.CellObject | undefined): string {
  if (!cell || cell.v === undefined || cell.v === null) return '';
  if (cell.v instanceof Date && !Number.isNaN(cell.v.getTime())) {
    return cell.v.toISOString().slice(0, 10);
  }
  if (cell.t === 'd' && typeof cell.v === 'string') {
    return cell.v.slice(0, 10);
  }
  if (typeof cell.w === 'string' && cell.w.trim() !== '') {
    return cell.w.replace(/\s+/g, ' ').trim();
  }
  return String(cell.v).replace(/\s+/g, ' ').trim();
}

function isCellStruckThrough(cell: XLSX.CellObject | undefined): boolean {
  if (!cell) return false;
  const style = cell.s as
    | { font?: { strike?: boolean | number }; strike?: boolean | number }
    | undefined;
  if (style?.font?.strike || style?.strike) return true;
  if (typeof cell.h === 'string') {
    if (/<(?:s|strike|del)\b|text-decoration\s*:\s*line-through/i.test(cell.h)) {
      return true;
    }
  }
  return false;
}

interface InternalWorkbookExtras {
  Styles?: {
    Fonts?: Array<{ strike?: boolean | number }>;
    CellXf?: Array<{ fontId?: number | string }>;
  };
  files?: Record<string, { content?: Buffer | Uint8Array }>;
}

function getFileText(
  files: Record<string, { content?: Buffer | Uint8Array }> | undefined,
  filePath: string
): string {
  const entry = files?.[filePath];
  if (!entry?.content) return '';
  return Buffer.from(entry.content).toString('utf8');
}

function resolveSheetXmlMap(
  wb: XLSX.WorkBook & InternalWorkbookExtras
): Map<string, string> {
  const result = new Map<string, string>();
  const files = wb.files;
  if (!files) return result;

  const workbookXml = getFileText(files, 'xl/workbook.xml');
  const relsXml = getFileText(files, 'xl/_rels/workbook.xml.rels');

  const relTargetById = new Map<string, string>();
  const relRegex = /<Relationship\b[^>]*>/gi;
  let relMatch: RegExpExecArray | null;
  while ((relMatch = relRegex.exec(relsXml)) !== null) {
    const tag = relMatch[0];
    const idMatch = tag.match(/\bId="([^"]+)"/i);
    const targetMatch = tag.match(/\bTarget="([^"]+)"/i);
    if (idMatch && targetMatch) {
      let target = targetMatch[1].replace(/^\/+/, '');
      if (!target.startsWith('xl/')) {
        target = `xl/${target}`;
      }
      relTargetById.set(idMatch[1], target);
    }
  }

  const sheetTagRegex = /<sheet\b[^>]*>/gi;
  let sMatch: RegExpExecArray | null;
  while ((sMatch = sheetTagRegex.exec(workbookXml)) !== null) {
    const tag = sMatch[0];
    const nameMatch = tag.match(/\bname="([^"]+)"/i);
    const ridMatch = tag.match(/\br:id="([^"]+)"/i);
    if (nameMatch && ridMatch) {
      const target = relTargetById.get(ridMatch[1]);
      if (target) {
        result.set(nameMatch[1], target);
      }
    }
  }

  return result;
}

function collectStruckCellAddresses(
  wb: XLSX.WorkBook & InternalWorkbookExtras
): Map<string, Set<string>> {
  const perSheet = new Map<string, Set<string>>();
  const fonts = wb.Styles?.Fonts || [];
  const cellXf = wb.Styles?.CellXf || [];
  const files = wb.files;
  if (!files || fonts.length === 0 || cellXf.length === 0) return perSheet;

  const struckFontIds = new Set<number>();
  fonts.forEach((f, idx) => {
    if (f && f.strike) struckFontIds.add(idx);
  });
  if (struckFontIds.size === 0) return perSheet;

  const struckXfIds = new Set<number>();
  cellXf.forEach((xf, idx) => {
    if (xf && xf.fontId !== undefined && struckFontIds.has(Number(xf.fontId))) {
      struckXfIds.add(idx);
    }
  });
  if (struckXfIds.size === 0) return perSheet;

  const sheetXmlMap = resolveSheetXmlMap(wb);

  wb.SheetNames.forEach((sheetName, sheetIdx) => {
    const xmlPath =
      sheetXmlMap.get(sheetName) || `xl/worksheets/sheet${sheetIdx + 1}.xml`;
    const sheetXml = getFileText(files, xmlPath);
    if (!sheetXml) return;

    const struckAddrs = new Set<string>();
    const cellTagRegex = /<c\b([^>]*)>/gi;
    let cMatch: RegExpExecArray | null;
    while ((cMatch = cellTagRegex.exec(sheetXml)) !== null) {
      const attrs = cMatch[1];
      const rMatch = attrs.match(/\br="([A-Z]+\d+)"/i);
      const sMatch = attrs.match(/\bs="(\d+)"/i);
      if (rMatch && sMatch && struckXfIds.has(Number(sMatch[1]))) {
        struckAddrs.add(rMatch[1].toUpperCase());
      }
    }
    if (struckAddrs.size > 0) {
      perSheet.set(sheetName, struckAddrs);
    }
  });

  return perSheet;
}

export function prepareExcelForGemini(buffer: Buffer): string {
  const wb = XLSX.read(buffer, {
    type: 'buffer',
    cellStyles: true,
    cellDates: true,
    cellText: true,
    cellHTML: true,
    bookFiles: true,
  }) as XLSX.WorkBook & InternalWorkbookExtras;

  const struckBySheet = collectStruckCellAddresses(wb);
  const sections: string[] = [];

  for (const sheetName of wb.SheetNames) {
    const sheet = wb.Sheets[sheetName];
    if (!sheet || !sheet['!ref']) continue;

    const range = XLSX.utils.decode_range(sheet['!ref']);
    const merges = sheet['!merges'] || [];
    const sheetStruckAddrs = struckBySheet.get(sheetName);

    // Pre-index merges for fast lookup of horizontal/section merges
    const mergeMasterMap = new Map<
      string,
      { r1: number; c1: number; r2: number; c2: number }
    >();
    for (const m of merges) {
      for (let r = m.s.r; r <= m.e.r; r++) {
        for (let c = m.s.c; c <= m.e.c; c++) {
          mergeMasterMap.set(`${r}:${c}`, {
            r1: m.s.r,
            c1: m.s.c,
            r2: m.e.r,
            c2: m.e.c,
          });
        }
      }
    }

    const lines: string[] = [];

    for (let r = range.s.r; r <= range.e.r; r++) {
      const rowValues: string[] = [];
      let struckCells = 0;
      let populatedCells = 0;
      let hasHorizontalMergeHeader = false;

      for (let c = range.s.c; c <= range.e.c; c++) {
        const merge = mergeMasterMap.get(`${r}:${c}`);
        // If this cell is a non-origin slave of a merge on the same row, skip duplicate blank
        if (merge && (merge.r1 !== r || merge.c1 !== c)) {
          if (merge.r1 === r && merge.c2 > merge.c1) {
            hasHorizontalMergeHeader = true;
          }
          continue;
        }
        if (merge && merge.c2 - merge.c1 >= 2 && merge.r1 === r && merge.c1 === c) {
          hasHorizontalMergeHeader = true;
        }

        const addr = XLSX.utils.encode_cell({ r, c });
        const cell = sheet[addr] as XLSX.CellObject | undefined;
        const text = formatCellDisplay(cell);
        if (text !== '') {
          populatedCells += 1;
          const isStruck =
            isCellStruckThrough(cell) ||
            Boolean(sheetStruckAddrs?.has(addr.toUpperCase()));
          if (isStruck) {
            struckCells += 1;
            rowValues.push(`[STRUCK] ${text}`);
          } else {
            rowValues.push(text);
          }
        }
      }

      if (populatedCells === 0) continue;

      const rowNum = r + 1;
      const wholeRowStruck = struckCells > 0 && struckCells >= Math.ceil(populatedCells / 2);
      const mergeTag =
        hasHorizontalMergeHeader && populatedCells <= 2 ? '[SECTION] ' : '';
      const strikeTag = wholeRowStruck ? '[STRUCK THROUGH] ' : '';

      lines.push(`[${sheetName}] ${rowNum} | ${strikeTag}${mergeTag}${rowValues.join(' | ')}`);
    }

    if (lines.length > 0) {
      sections.push(`=== Excel Sheet: ${sheetName} ===\n${lines.join('\n')}`);
    }
  }

  return sections.join('\n\n') || '(Workbook contained no non-empty cells)';
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export async function prepareWordForGemini(buffer: Buffer): Promise<string> {
  // Prefer HTML conversion first so embedded tables preserve row | column structure
  try {
    const htmlRes = await mammoth.convertToHtml({ buffer });
    const html = htmlRes.value || '';
    if (html.trim()) {
      const blocks: string[] = [];
      let paraIndex = 0;

      // Normalize table rows into explicit blocks and paragraphs/headings/list items into blocks
      const formatted = html
        .replace(/<\/tr>/gi, '\n')
        .replace(/<\/(?:td|th)>/gi, ' | ')
        .replace(/<\/(?:p|h1|h2|h3|h4|h5|h6|li)>/gi, '\n')
        .replace(/<br\s*\/?>/gi, ' ')
        .replace(/<[^>]+>/g, '');

      for (const rawLine of formatted.split('\n')) {
        const cleaned = decodeHtmlEntities(
          rawLine.replace(/\|\s*$/g, '').replace(/^\s*\|\s*/g, '')
        );
        if (!cleaned) continue;
        paraIndex += 1;
        blocks.push(`[Para ${paraIndex}] ${cleaned}`);
      }

      if (blocks.length > 0) {
        return blocks.join('\n');
      }
    }
  } catch {
    // Fall back to extractRawText below
  }

  const rawRes = await mammoth.extractRawText({ buffer });
  const lines = (rawRes.value || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) return '(Empty Word document)';
  return lines.map((line, idx) => `[Para ${idx + 1}] ${line}`).join('\n');
}

function buildResponseSchema(): Schema {
  const confidenceSchema: Schema = {
    type: Type.STRING,
    enum: ['high', 'medium', 'low'],
  };

  const sourcedStringSchema: Schema = {
    type: Type.OBJECT,
    nullable: true,
    properties: {
      value: { type: Type.STRING, nullable: true },
      sourceSnippet: { type: Type.STRING },
      confidence: confidenceSchema,
    },
    required: ['value', 'sourceSnippet', 'confidence'],
  };

  return {
    type: Type.OBJECT,
    properties: {
      priceItems: {
        type: Type.ARRAY,
        description:
          'Every individual item price found in the document, including struck-through or revised versions as separate entries.',
        items: {
          type: Type.OBJECT,
          properties: {
            vendorItemText: { type: Type.STRING },
            vendorSerialNo: { type: Type.STRING, nullable: true },
            vendorSize: { type: Type.STRING, nullable: true },
            sizeUnit: {
              type: Type.STRING,
              enum: ['mm', 'cm', 'inch', 'unknown'],
            },
            rawPriceText: {
              type: Type.STRING,
              description: 'Exact characters of the price as written in the document.',
            },
            rawPrice: { type: Type.NUMBER, nullable: true },
            priceBasis: {
              type: Type.STRING,
              enum: [
                'per piece',
                'per 100',
                'per 1000',
                'per kg',
                'per roll',
                'per set',
                'per pair',
                'other',
              ],
            },
            currency: { type: Type.STRING },
            gstIncluded: { type: Type.BOOLEAN, nullable: true },
            priceTiers: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  condition: { type: Type.STRING },
                  price: { type: Type.NUMBER },
                },
                required: ['condition', 'price'],
              },
            },
            isRevision: { type: Type.BOOLEAN },
            isSuperseded: { type: Type.BOOLEAN },
            supersedesNote: { type: Type.STRING, nullable: true },
            visualIssues: { type: Type.STRING, nullable: true },
            offeredSpec: { type: Type.STRING, nullable: true },
            matchedRfxLine: { type: Type.INTEGER, nullable: true },
            matchConfidence: confidenceSchema,
            matchReason: { type: Type.STRING },
            sourceSnippet: { type: Type.STRING },
            sourceLocation: { type: Type.STRING },
            extractionConfidence: confidenceSchema,
            extractionReason: { type: Type.STRING },
          },
          required: [
            'vendorItemText',
            'vendorSerialNo',
            'vendorSize',
            'sizeUnit',
            'rawPriceText',
            'rawPrice',
            'priceBasis',
            'currency',
            'gstIncluded',
            'priceTiers',
            'isRevision',
            'isSuperseded',
            'supersedesNote',
            'visualIssues',
            'offeredSpec',
            'matchedRfxLine',
            'matchConfidence',
            'matchReason',
            'sourceSnippet',
            'sourceLocation',
            'extractionConfidence',
            'extractionReason',
          ],
        },
      },
      rateRules: {
        type: Type.ARRAY,
        description:
          'Pricing stated as rules instead of per-item prices, e.g. Rs 42/kg for 5-ply or rest same as last year.',
        items: {
          type: Type.OBJECT,
          properties: {
            appliesTo: { type: Type.STRING },
            rate: { type: Type.NUMBER, nullable: true },
            basis: { type: Type.STRING },
            currency: { type: Type.STRING },
            source: { type: Type.STRING },
            matchedRfxLines: {
              type: Type.ARRAY,
              items: { type: Type.INTEGER },
            },
            confidence: confidenceSchema,
          },
          required: [
            'appliesTo',
            'rate',
            'basis',
            'currency',
            'source',
            'matchedRfxLines',
            'confidence',
          ],
        },
      },
      terms: {
        type: Type.OBJECT,
        properties: {
          currency: sourcedStringSchema,
          fxRate: {
            type: Type.OBJECT,
            nullable: true,
            properties: {
              rate: { type: Type.NUMBER, nullable: true },
              date: { type: Type.STRING },
              sourceSnippet: { type: Type.STRING },
              confidence: confidenceSchema,
            },
            required: ['rate', 'date', 'sourceSnippet', 'confidence'],
          },
          discounts: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                description: { type: Type.STRING },
                percent: { type: Type.NUMBER },
                conditional: { type: Type.BOOLEAN },
                condition: { type: Type.STRING },
                sourceSnippet: { type: Type.STRING },
                confidence: confidenceSchema,
              },
              required: [
                'description',
                'percent',
                'conditional',
                'condition',
                'sourceSnippet',
                'confidence',
              ],
            },
          },
          freight: {
            type: Type.OBJECT,
            nullable: true,
            properties: {
              basis: {
                type: Type.STRING,
                enum: [
                  'included',
                  'percent_estimate',
                  'per_kg',
                  'at_actuals_no_estimate',
                ],
              },
              value: { type: Type.NUMBER, nullable: true },
              sourceSnippet: { type: Type.STRING },
              confidence: confidenceSchema,
            },
            required: ['basis', 'value', 'sourceSnippet', 'confidence'],
          },
          gstBasis: sourcedStringSchema,
          paymentTerms: sourcedStringSchema,
          validityWritten: sourcedStringSchema,
          validityComputedDate: { type: Type.STRING, nullable: true },
          moq: sourcedStringSchema,
          oneTimeCharges: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                description: { type: Type.STRING },
                amount: { type: Type.NUMBER },
                rfxLines: {
                  type: Type.ARRAY,
                  items: { type: Type.INTEGER },
                },
                sourceSnippet: { type: Type.STRING },
                confidence: confidenceSchema,
              },
              required: [
                'description',
                'amount',
                'rfxLines',
                'sourceSnippet',
                'confidence',
              ],
            },
          },
          priceVariationClause: sourcedStringSchema,
          leadTime: sourcedStringSchema,
          quotationDate: sourcedStringSchema,
          specDeviations: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                rfxLine: { type: Type.INTEGER, nullable: true },
                description: { type: Type.STRING },
                sourceSnippet: { type: Type.STRING },
                confidence: confidenceSchema,
              },
              required: ['rfxLine', 'description', 'sourceSnippet', 'confidence'],
            },
          },
          otherNotes: sourcedStringSchema,
        },
        required: [
          'currency',
          'fxRate',
          'discounts',
          'freight',
          'gstBasis',
          'paymentTerms',
          'validityWritten',
          'validityComputedDate',
          'moq',
          'oneTimeCharges',
          'priceVariationClause',
          'leadTime',
          'quotationDate',
          'specDeviations',
          'otherNotes',
        ],
      },
      questionnaire: {
        type: Type.ARRAY,
        description:
          'Answers for each RFx questionnaire question ID found in the email or this attachment.',
        items: {
          type: Type.OBJECT,
          properties: {
            questionId: { type: Type.STRING },
            answerText: { type: Type.STRING },
            normalizedValue: { type: Type.STRING },
            source: {
              type: Type.STRING,
              enum: [
                'this response',
                "previous year's records",
                'certificate',
                'not provided',
              ],
            },
            sourceSnippet: { type: Type.STRING },
            confidence: confidenceSchema,
            reason: { type: Type.STRING },
          },
          required: [
            'questionId',
            'answerText',
            'normalizedValue',
            'source',
            'sourceSnippet',
            'confidence',
            'reason',
          ],
        },
      },
      documents: {
        type: Type.ARRAY,
        description:
          'Certificates, quality registrations, test reports, or compliance documents detected in this attachment.',
        items: {
          type: Type.OBJECT,
          properties: {
            docType: {
              type: Type.STRING,
              enum: ['ISO 9001', 'FSC', 'test report', 'GST', 'other'],
            },
            companyName: { type: Type.STRING, nullable: true },
            certificateNo: { type: Type.STRING, nullable: true },
            standard: { type: Type.STRING, nullable: true },
            validUntil: { type: Type.STRING, nullable: true },
            remarks: { type: Type.STRING },
          },
          required: [
            'docType',
            'companyName',
            'certificateNo',
            'standard',
            'validUntil',
            'remarks',
          ],
        },
      },
      mentionedButMissing: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
    },
    required: [
      'priceItems',
      'rateRules',
      'terms',
      'questionnaire',
      'documents',
      'mentionedButMissing',
    ],
  };
}

function buildExtractionPrompt(
  payload: ExtractRequestPayload,
  attachment: ExtractAttachmentInput | null,
  preparedTextBody: string | null
): string {
  const lineItemsSummary = payload.rfx.lineItems.map((li) => ({
    line: li.line,
    itemCode: li.itemCode,
    description: li.description,
    sizeMm: li.size,
    ply: li.ply,
    flute: li.flute,
    construction: li.construction,
    printDesc: li.printDesc,
    colours: li.colours,
    uom: li.uom,
    weightKg: li.weightKg,
    annualQty: li.annualQty,
  }));

  return `You are a procurement quotation extraction engine.

CORE EXTRACTION RULE:
"Extract exactly what the document says. Never guess, never calculate, never correct a value you think is wrong. If a value is unreadable, obscured or ambiguous, return it with low confidence and explain why, or return null with the reason."

INSTRUCTIONS:
1. priceItems:
   - Extract EVERY price row/quote found in this source.
   - Preserve rawPriceText with the exact characters written (e.g. "Rs. 42.50", "3253", "$1.45/pc").
   - Set rawPrice to the numeric value only if clearly readable; otherwise null and explain in extractionReason.
   - Capture priceTiers if quantity slabs are specified for the same item (e.g. "> 50,000 pcs -> Rs 31.50").
   - If the same item appears multiple times (e.g. a row marked [STRUCK THROUGH] / struck out AND a "REVISED" row or handwritten correction), return BOTH entries, set isRevision=true, mark the superseded/struck entry isSuperseded=true and the active one isSuperseded=false with supersedesNote explaining which supersedes which.
   - Note any visual or legibility problems in visualIssues (e.g. "handwritten correction — printed value struck out", "stain over value", "blurred digit", "row struck through") and reflect uncertainty in extractionConfidence ("low" or "medium").
   - If the vendor quotes a different board/ply/flute/construction/spec than the RFx line, record it in offeredSpec (and also add to terms.specDeviations).
   - Match each item to matchedRfxLine using item code, size (convert cm or inches mentally to mm when comparing against RFx sizeMm, e.g. 45x35x25 cm = 450x350x250 mm), ply, print, and description. NEVER match by the vendor's serial number, because vendor serial numbers often differ from RFx line numbers. If no RFx line matches, set matchedRfxLine=null.
   - Look anywhere in the document (headers, footnotes, remarks) for GST inclusion statements (e.g. "rates inclusive of GST" -> gstIncluded=true, "GST 18% extra" -> gstIncluded=false, not stated -> null).
   - Provide exact sourceSnippet and exact sourceLocation (e.g. "[SheetName] Row 15", "Page 2 Row 4", "[Para 7]", "[Email body]").

2. rateRules:
   - Capture pricing stated as rules instead of per-item prices (e.g. "Rs 42/kg for 5-ply lines", "rest same as last year" -> appliesTo="all other lines", basis="previous contract"). Include matchedRfxLines when clearly identifiable.

3. terms:
   - Check headers, body, footnotes, and fine print carefully.
   - Currency and any stated exchange rate (fxRate).
   - Discounts (description, percent, conditional, condition).
   - Freight basis ("included" | "percent_estimate" | "per_kg" | "at_actuals_no_estimate") and numeric value if given.
   - GST basis, payment terms, MOQ, price variation clauses, lead time, quotation date.
   - Validity: put exact text in validityWritten; if relative (e.g. "15 days from quotation date") and quotationDate is known, compute YYYY-MM-DD in validityComputedDate; otherwise null.
   - One-time charges (plates, dies, cylinders, tooling) with amount and related rfxLines.
   - Spec deviations and other commercial notes.

4. questionnaire:
   - Inspect every RFx question ID (${payload.rfx.questionnaire.map((q) => q.id).join(', ')}).
   - Extract the vendor's answer even if written in prose or their own wording in the email or attachment.
   - Normalize values faithfully in normalizedValue:
     * Percentage defect/rejection rates like "0.8%" -> "8000 ppm" (and explain conversion from stated % to ppm in reason); "4000 ppm" -> "4000 ppm".
     * In-house / NABL-accredited testing lab -> "true"; external / third-party lab only -> "false".
     * If vendor writes "same as last year" / "unchanged from previous year" / "refer last year's submission", set source="previous year's records" and record what they wrote.
     * If substantiated by an attached certificate in this file, set source="certificate".
     * If not mentioned anywhere in the email or this attachment, either omit or return source="not provided" with empty answerText.

5. documents:
   - If this attachment is or contains a certificate or test report (ISO 9001, FSC, test report, GST, etc.), extract docType, companyName, certificateNo, standard, validUntil (normalize date to YYYY-MM-DD if clearly stated, else exact text), and remarks (e.g. scope, accredited body, or if company name differs from vendor name).

6. mentionedButMissing:
   - List any document explicitly mentioned as attached/enclosed in this document or email that is absent or appears missing from this response context.

--- RFx CONTEXT ---
RFx ID: ${payload.rfx.rfxId}
Category: ${payload.rfx.category}
Scope: ${payload.rfx.scope}
Contract Period: ${payload.rfx.contractPeriod}
Submission Deadline: ${payload.rfx.deadline || 'Not set'}
RFx Terms: ${JSON.stringify(payload.rfx.terms)}

RFx Line Items (sizes in mm):
${JSON.stringify(lineItemsSummary, null, 2)}

RFx Questionnaire Questions:
${JSON.stringify(payload.rfx.questionnaire, null, 2)}

--- VENDOR & EMAIL ---
Vendor: ${payload.vendor.name} (${payload.vendor.vendorId})
[Email body]
From: ${payload.email.fromAddress}
Subject: ${payload.email.subject}
Date: ${payload.email.receivedAt}

${payload.email.emailBody || '(Empty email body)'}

--- ATTACHMENT BEING ANALYZED ---
${
  attachment
    ? `File name: ${attachment.fileName} | Kind: ${attachment.kind} | MIME: ${attachment.mimeType}`
    : 'No file attachment for this call — analyze the Email body only.'
}
${preparedTextBody ? `\n${preparedTextBody}` : ''}`;
}

export async function extractAttachmentWithGemini(
  payload: ExtractRequestPayload
): Promise<ExtractApiResponse> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    const err = new Error(
      'GEMINI_API_KEY is not configured on the server environment.'
    ) as Error & { status?: number };
    err.status = 500;
    throw err;
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const attachment = payload.attachment;
  let preparedMode: ExtractApiResponse['preparedMode'] = 'email_only';
  let preparedTextBody: string | null = null;
  let inlinePart: Part | null = null;

  if (attachment) {
    const buffer = Buffer.from(attachment.dataBase64, 'base64');
    if (attachment.kind === 'excel') {
      preparedMode = 'excel_table';
      preparedTextBody = prepareExcelForGemini(buffer);
    } else if (attachment.kind === 'word') {
      preparedMode = 'word_paragraphs';
      preparedTextBody = await prepareWordForGemini(buffer);
    } else if (attachment.kind === 'pdf') {
      preparedMode = 'pdf_inline';
      inlinePart = {
        inlineData: {
          mimeType: 'application/pdf',
          data: attachment.dataBase64,
        },
      };
    } else if (attachment.kind === 'image') {
      preparedMode = 'image_inline';
      inlinePart = {
        inlineData: {
          mimeType: attachment.mimeType || 'image/png',
          data: attachment.dataBase64,
        },
      };
    } else {
      preparedMode = 'text';
      const lines = buffer.toString('utf8').split(/\r?\n/);
      preparedTextBody = lines
        .map((l, idx) => `[Line ${idx + 1}] ${l}`)
        .join('\n');
    }
  }

  const promptText = buildExtractionPrompt(payload, attachment, preparedTextBody);
  const parts: Part[] = inlinePart ? [{ text: promptText }, inlinePart] : [{ text: promptText }];

  const schema = buildResponseSchema();

  let lastError: unknown = null;
  let totalAttemptsUsed = 0;

  const tryModelWithRetries = async (modelName: string) => {
    let rateRetries = 0;
    let unavailRetries = 0;
    for (let attempt = 0; attempt <= MAX_RATE_LIMIT_RETRIES + 1; attempt++) {
      try {
        const response = await ai.models.generateContent({
          model: modelName,
          contents: [{ role: 'user', parts }],
          config: {
            abortSignal: AbortSignal.timeout(GEMINI_REQUEST_TIMEOUT_MS),
            responseMimeType: 'application/json',
            responseSchema: schema,
          },
        });

        const rawText = response.text;
        if (!rawText) {
          throw new Error('Gemini returned an empty extraction response.');
        }

        const parsed = JSON.parse(rawText) as GeminiExtractionOutput;
        return {
          ok: true as const,
          modelUsed: modelName,
          retryCount: totalAttemptsUsed + attempt,
          attachmentId: attachment?.attachmentId ?? null,
          fileName: attachment?.fileName ?? 'Email body',
          preparedMode,
          extraction: {
            priceItems: Array.isArray(parsed.priceItems) ? parsed.priceItems : [],
            rateRules: Array.isArray(parsed.rateRules) ? parsed.rateRules : [],
            terms: parsed.terms || {
              currency: null,
              fxRate: null,
              discounts: [],
              freight: null,
              gstBasis: null,
              paymentTerms: null,
              validityWritten: null,
              validityComputedDate: null,
              moq: null,
              oneTimeCharges: [],
              priceVariationClause: null,
              leadTime: null,
              quotationDate: null,
              specDeviations: [],
              otherNotes: null,
            },
            questionnaire: Array.isArray(parsed.questionnaire)
              ? parsed.questionnaire
              : [],
            documents: Array.isArray(parsed.documents) ? parsed.documents : [],
            mentionedButMissing: Array.isArray(parsed.mentionedButMissing)
              ? parsed.mentionedButMissing
              : [],
          },
        };
      } catch (err) {
        lastError = err;
        if (isRateLimitError(err) && rateRetries < MAX_RATE_LIMIT_RETRIES) {
          const backoffMs = 2000 * Math.pow(2, rateRetries);
          rateRetries++;
          await sleep(backoffMs);
          continue;
        }
        if (
          isUnavailableOrTimeoutError(err) &&
          unavailRetries < MAX_UNAVAILABLE_RETRIES
        ) {
          unavailRetries++;
          await sleep(1500);
          continue;
        }
        const status = getErrorStatus(err);
        const rawMessage =
          err instanceof Error ? err.message : String(err || 'Gemini extraction failed.');
        const wrapped = new Error(
          `Gemini (${modelName}) error: ${rawMessage}`
        ) as Error & { status?: number };
        wrapped.status = status;
        throw wrapped;
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error('Gemini extraction failed after retries.');
  };

  try {
    return await tryModelWithRetries(GEMINI_MODEL);
  } catch (primaryErr) {
    const primaryStatus = getErrorStatus(primaryErr);
    if (
      primaryStatus === 503 ||
      isUnavailableOrTimeoutError(primaryErr) ||
      isRateLimitError(primaryErr)
    ) {
      totalAttemptsUsed += 1;
      return await tryModelWithRetries(GEMINI_FALLBACK_MODEL);
    }
    throw primaryErr;
  }
}
