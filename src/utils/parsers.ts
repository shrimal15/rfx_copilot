import * as XLSX from 'xlsx';
import { Timestamp } from 'firebase/firestore';
import type {
  AttachmentKind,
  DetectedRateRow,
  FirestoreDateValue,
  HistoricalContractEntryDoc,
  HistoricalContractTerms,
  QuestionType,
  QuestionnaireAnswerDoc,
  RfxDoc,
  RfxInvitedVendor,
  RfxLineItem,
  RfxQuestion,
  VendorDoc,
} from '../types/rfx';
import {
  deriveColoursFromPrintDesc,
  formatContractPeriod,
  parseDateFlexible,
  sanitizeFirestoreId,
} from './formatters';

function str(val: unknown, fallback = ''): string {
  if (val === null || val === undefined) return fallback;
  return String(val).trim();
}

function num(val: unknown, fallback = 0): number {
  if (typeof val === 'number' && !Number.isNaN(val)) return val;
  if (typeof val === 'string') {
    const cleaned = val.replace(/[₹,\s]/g, '');
    const parsed = Number(cleaned);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return fallback;
}

function parseToFirestoreTimestampOrEmpty(rawVal: unknown): FirestoreDateValue {
  if (rawVal === null || rawVal === undefined) return '';
  const parsed = parseDateFlexible(rawVal);
  if (parsed) return Timestamp.fromDate(parsed);
  return str(rawVal);
}

export function parseRfxJson(
  rawInput: unknown,
  ownerUid: string
): { rfx: RfxDoc; vendors: VendorDoc[] } {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    throw new Error('RFx JSON must be a top-level object.');
  }
  const raw = rawInput as Record<string, unknown>;
  const rfxId = str(raw.rfxId ?? raw.rfx_id);
  if (!rfxId) {
    throw new Error('Missing required "rfxId" or "rfx_id" in JSON.');
  }

  const rawBuyer = (raw.buyer ?? {}) as Record<string, unknown>;
  const buyer = {
    company: str(rawBuyer.company, 'Unknown Company'),
    plant: str(rawBuyer.plant),
    buyerName: str(rawBuyer.buyerName ?? rawBuyer.buyer_name),
    buyerEmail: str(rawBuyer.buyerEmail ?? rawBuyer.buyer_email),
  };

  const rawTerms = (raw.terms ?? {}) as Record<string, unknown>;
  const terms = {
    currency: str(rawTerms.currency, 'INR'),
    priceBasis: str(rawTerms.priceBasis ?? rawTerms.price_basis),
    payment: str(rawTerms.payment),
    validity: str(rawTerms.validity),
    releases: str(rawTerms.releases),
    quality: str(rawTerms.quality),
    evaluation: str(rawTerms.evaluation),
  };

  // Read deadline from buyer.deadline first, then terms.deadline, then top-level deadline
  const deadlineRaw =
    rawBuyer.deadline ??
    rawBuyer.submissionDeadline ??
    rawBuyer.submission_deadline ??
    rawTerms.deadline ??
    rawTerms.submissionDeadline ??
    rawTerms.submission_deadline ??
    raw.deadline ??
    raw.submissionDeadline ??
    raw.submission_deadline;

  const issuedRaw =
    rawBuyer.issued ??
    rawBuyer.issuedDate ??
    rawBuyer.issued_date ??
    rawTerms.issued ??
    rawTerms.issuedDate ??
    rawTerms.issued_date ??
    raw.issued ??
    raw.issuedDate ??
    raw.issued_date;

  const contractPeriodRaw =
    rawBuyer.contract_period ??
    rawBuyer.contractPeriod ??
    rawTerms.contract_period ??
    rawTerms.contractPeriod ??
    raw.contract_period ??
    raw.contractPeriod;

  const allowedQTypes: Set<string> = new Set([
    'mandatory',
    'scored',
    'info',
    'optional',
    'commercial',
  ]);
  const rawQuestionnaire = Array.isArray(raw.questionnaire) ? raw.questionnaire : [];
  const questionnaire: RfxQuestion[] = rawQuestionnaire.map((item, idx) => {
    const q = (item ?? {}) as Record<string, unknown>;
    const rawType = str(q.type, 'info').toLowerCase();
    const type: QuestionType = allowedQTypes.has(rawType)
      ? (rawType as QuestionType)
      : 'info';
    return {
      id: str(q.id, `Q${idx + 1}`),
      question: str(q.question),
      rule: str(q.rule),
      type,
    };
  });

  const rawLineItems = Array.isArray(raw.lineItems ?? raw.line_items)
    ? ((raw.lineItems ?? raw.line_items) as unknown[])
    : [];
  const lineItems: RfxLineItem[] = rawLineItems.map((item, idx) => {
    const li = (item ?? {}) as Record<string, unknown>;
    const printDesc = str(li.printDesc ?? li.print_desc, 'Plain');
    const explicitColours = li.colours;
    const colours =
      typeof explicitColours === 'number' && !Number.isNaN(explicitColours)
        ? explicitColours
        : deriveColoursFromPrintDesc(printDesc);

    return {
      line: num(li.line, idx + 1),
      itemCode: str(li.itemCode ?? li.item_code),
      description: str(li.description),
      size: str(li.size),
      ply: (li.ply as string | number) ?? '',
      flute: str(li.flute),
      construction: str(li.construction),
      printDesc,
      colours,
      weightKg: num(li.weightKg ?? li.weight_kg, 0),
      annualQty: num(li.annualQty ?? li.annual_qty, 0),
      uom: str(li.uom, 'Nos'),
    };
  });

  const rawVendors = Array.isArray(raw.invitedVendors ?? raw.invited_vendors)
    ? ((raw.invitedVendors ?? raw.invited_vendors) as unknown[])
    : [];

  const invitedVendors: RfxInvitedVendor[] = rawVendors.map((item, idx) => {
    const v = (item ?? {}) as Record<string, unknown>;
    const name = str(v.name, `Vendor ${idx + 1}`);
    const vendorId = str(
      v.vendorId ?? v.vendor_id,
      sanitizeFirestoreId(`V_${idx + 1}_${name}`)
    );
    const contactEmail = str(v.contactEmail ?? v.contact_email ?? v.email);
    return {
      vendorId,
      name,
      city: str(v.city),
      ...(contactEmail ? { contactEmail } : {}),
    };
  });

  const parsedDeadline = parseDateFlexible(deadlineRaw);
  const deadline: FirestoreDateValue = parsedDeadline
    ? Timestamp.fromDate(parsedDeadline)
    : '';

  const rfx: RfxDoc = {
    rfxId,
    buyer,
    category: str(raw.category, 'Packaging'),
    scope: str(raw.scope),
    issuedDate: parseToFirestoreTimestampOrEmpty(issuedRaw),
    deadline,
    contractPeriod: formatContractPeriod(contractPeriodRaw),
    terms,
    questionnaire,
    lineItems,
    invitedVendors,
    ownerUid,
  };

  const vendors: VendorDoc[] = invitedVendors.map((iv) => ({
    vendorId: iv.vendorId,
    rfxId,
    name: iv.name,
    city: iv.city,
    contactEmail:
      iv.contactEmail ||
      `sales@${iv.name.toLowerCase().replace(/[^a-z0-9]+/g, '')}.in`,
    status: 'Invited',
    ownerUid,
  }));

  return { rfx, vendors };
}

export interface ParsedEmailFields {
  fromAddress: string;
  subject: string;
  receivedAtIso: string;
  receivedAtRaw: string;
  body: string;
}

export function parseEmailRawText(rawText: string): ParsedEmailFields {
  const normalized = rawText.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');

  let fromAddress = '';
  let subject = '';
  let receivedAtRaw = '';
  let bodyStartIndex = 0;
  let foundAnyHeader = false;

  // Scan top header block until first blank line or non-header line
  for (let i = 0; i < Math.min(lines.length, 30); i++) {
    const line = lines[i];
    if (line.trim() === '') {
      if (foundAnyHeader) {
        bodyStartIndex = i + 1;
        break;
      }
      continue;
    }

    const fromMatch = line.match(/^From\s*:\s*(.+)$/i);
    if (fromMatch) {
      fromAddress = fromMatch[1].trim();
      foundAnyHeader = true;
      bodyStartIndex = i + 1;
      continue;
    }

    const dateMatch = line.match(/^(?:Date|Sent|Received)\s*:\s*(.+)$/i);
    if (dateMatch) {
      receivedAtRaw = dateMatch[1].trim();
      foundAnyHeader = true;
      bodyStartIndex = i + 1;
      continue;
    }

    const subjectMatch = line.match(/^Subject\s*:\s*(.+)$/i);
    if (subjectMatch) {
      subject = subjectMatch[1].trim();
      foundAnyHeader = true;
      bodyStartIndex = i + 1;
      continue;
    }

    if (/^(?:To|Cc|Bcc|Reply-To|Message-ID|MIME-Version|Content-Type)\s*:/i.test(line)) {
      foundAnyHeader = true;
      bodyStartIndex = i + 1;
      continue;
    }

    if (foundAnyHeader && /^\s+\S/.test(line)) {
      bodyStartIndex = i + 1;
      continue;
    }

    break;
  }

  if (!receivedAtRaw) {
    for (const l of lines) {
      const dm = l.match(/^(?:Date|Sent|Received)\s*:\s*(.+)$/i);
      if (dm) {
        receivedAtRaw = dm[1].trim();
        break;
      }
    }
  }

  const parsedDate = receivedAtRaw ? parseDateFlexible(receivedAtRaw) : null;
  const receivedAtIso = parsedDate ? parsedDate.toISOString() : '';

  const body = foundAnyHeader
    ? lines.slice(bodyStartIndex).join('\n').trimStart()
    : normalized;

  return {
    fromAddress,
    subject,
    receivedAtIso,
    receivedAtRaw,
    body: body || normalized,
  };
}

export function isEmailLate(
  receivedAtVal: unknown,
  rfxDeadlineVal: unknown
): boolean {
  if (!receivedAtVal || !rfxDeadlineVal) return false;
  const received = parseDateFlexible(receivedAtVal);
  const deadline = parseDateFlexible(rfxDeadlineVal);
  if (!received || !deadline) return false;
  return received.getTime() > deadline.getTime();
}

export function detectAttachmentKind(fileName: string, mimeType: string): AttachmentKind {
  const lower = fileName.toLowerCase();
  const mime = mimeType.toLowerCase();

  if (
    lower.endsWith('.xlsx') ||
    lower.endsWith('.xls') ||
    lower.endsWith('.xlsm') ||
    mime.includes('spreadsheet') ||
    mime.includes('excel')
  ) {
    return 'excel';
  }
  if (lower.endsWith('.pdf') || mime === 'application/pdf') {
    return 'pdf';
  }
  if (
    lower.endsWith('.docx') ||
    lower.endsWith('.doc') ||
    mime.includes('wordprocessingml') ||
    mime === 'application/msword'
  ) {
    return 'word';
  }
  if (
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.png') ||
    lower.endsWith('.webp') ||
    mime.startsWith('image/')
  ) {
    return 'image';
  }
  if (
    lower.endsWith('.txt') ||
    lower.endsWith('.csv') ||
    lower.endsWith('.log') ||
    mime.startsWith('text/')
  ) {
    return 'text';
  }
  return 'other';
}

export { detectMissingAttachments } from './missingAttachments';

function formatExcelCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.toISOString().slice(0, 10);
  }
  return String(val).trim();
}

function formatExcelDateValue(val: unknown): string {
  if (val === null || val === undefined || val === '') return '';
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.toISOString().slice(0, 10);
  }
  if (typeof val === 'number' && val > 25000 && val < 70000) {
    const parsed = XLSX.SSF.parse_date_code(val);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      const mm = String(parsed.m).padStart(2, '0');
      const dd = String(parsed.d).padStart(2, '0');
      return `${parsed.y}-${mm}-${dd}`;
    }
  }
  const text = String(val).trim();
  const parsed = parseDateFlexible(text);
  return parsed ? parsed.toISOString().slice(0, 10) : text;
}

const ITEM_HEADER_PATTERNS = [
  /item\s*code|part\s*(?:no|code)|sku|material\s*code|^code$/i,
  /desc|particular|specification|item\s*name/i,
  /size|dim|measurement/i,
  /^ply$|ply\s*\/?\s*flute/i,
  /weight|wt\b|spec\s*wt/i,
  /basis|pricing\s*basis|uom|unit/i,
  /per[\s_-]*pc|per[\s_-]*piece|piece\s*rate|unit\s*rate|rate|price/i,
  /qty|quantity|annual\s*qty|volume/i,
];

function scoreItemHeaderRow(cells: string[]): number {
  let score = 0;
  for (const pat of ITEM_HEADER_PATTERNS) {
    if (cells.some((c) => pat.test(c))) score += 1;
  }
  return score;
}

function normalizePlyKey(raw: string): string {
  const m = raw.match(/([357])\s*-?\s*ply/i);
  return m ? `${m[1]}-ply` : raw.toLowerCase();
}

export interface NormalizedContractItemRow {
  entryId: string;
  sheetName: string;
  rowIndex: number;
  itemCode: string;
  description: string;
  size: string;
  ply: string;
  specWeight: string;
  pricingBasis: string;
  perPieceRate: string;
  quantity: string;
}

export function extractContractItemRows(
  rowEntries: HistoricalContractEntryDoc[]
): NormalizedContractItemRow[] {
  const items: NormalizedContractItemRow[] = [];

  for (const entry of rowEntries) {
    const rd = entry.rowData || {};
    const keys = Object.keys(rd);
    if (keys.length === 0) continue;

    if (rd._isItemRow === false) continue;

    const findVal = (patterns: RegExp[]): string => {
      for (const pat of patterns) {
        const key = keys.find((k) => !k.startsWith('_') && pat.test(k));
        if (
          key &&
          rd[key] !== undefined &&
          rd[key] !== null &&
          String(rd[key]).trim() !== ''
        ) {
          return String(rd[key]).trim();
        }
      }
      return '';
    };

    const itemCode =
      str(rd._itemCode) ||
      findVal([
        /^item[\s_-]*code$/i,
        /item\s*code|sku|part\s*(?:no|code)|material\s*code|^code$/i,
      ]);
    const description =
      str(rd._description) ||
      findVal([/^description$/i, /desc|particular|specification|item\s*name/i]);
    const size =
      str(rd._size) || findVal([/^size$/i, /size|dim|measurement/i]);
    const ply = str(rd._ply) || findVal([/^ply$/i, /ply/i]);
    const specWeight =
      str(rd._specWeight) ||
      findVal([/^spec[\s_-]*weight$/i, /spec\s*w|weight|wt\b/i]);
    const pricingBasis =
      str(rd._pricingBasis) ||
      findVal([/^pricing[\s_-]*basis$/i, /pricing\s*basis|basis|uom|unit/i]);
    const perPieceRate =
      str(rd._perPieceRate) ||
      findVal([
        /^per[\s_-]*piece[\s_-]*rate$/i,
        /per[\s_-]*(?:pc|piece)|piece\s*rate|unit\s*rate|rate|price/i,
      ]);
    const quantity =
      str(rd._quantity) ||
      findVal([/^quantity$/i, /qty|quantity|annual|volume|offtake/i]);

    const populatedCount = [
      itemCode,
      description,
      size,
      ply,
      specWeight,
      pricingBasis,
      perPieceRate,
      quantity,
    ].filter(Boolean).length;

    const isTotalRow = /^(?:total|grand\s*total|sub\s*total)$/i.test(
      itemCode || description
    );

    if ((rd._isItemRow === true || populatedCount >= 3) && !isTotalRow) {
      items.push({
        entryId: entry.entryId,
        sheetName: entry.sheetName,
        rowIndex: entry.rowIndex ?? 0,
        itemCode,
        description,
        size,
        ply,
        specWeight,
        pricingBasis,
        perPieceRate,
        quantity,
      });
    }
  }

  return items;
}

export function parseHistoricalContractWorkbook(
  fileName: string,
  buffer: ArrayBuffer,
  ownerUid: string
): {
  termsEntry: HistoricalContractEntryDoc;
  rowEntries: HistoricalContractEntryDoc[];
} {
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: true });
  const sheetNames = workbook.SheetNames;

  const boardRatesByPly: Record<
    string,
    { rate: string; unit: string; raw: string }
  > = {};
  let printingAdder: string | null = null;
  let freightPerKg: string | null = null;
  let payment: string | null = null;
  let contractNumber: string | null = null;
  let contractPeriod: string | null = null;
  const detectedTerms: DetectedRateRow[] = [];
  const rowEntries: HistoricalContractEntryDoc[] = [];
  const rawSheetChunks: string[] = [];

  const contractId = sanitizeFirestoreId(fileName.replace(/\.[^.]+$/, ''));

  for (const sheetName of sheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;

    const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: '',
    });
    const csvText = XLSX.utils.sheet_to_csv(sheet);
    rawSheetChunks.push(`=== Sheet: ${sheetName} ===\n${csvText}`);

    // Prefer exact header row starting with "Item Code" (or containing "Item Code")
    let itemHeaderRowIdx = -1;
    for (let r = 0; r < matrix.length; r++) {
      const cells = (matrix[r] || []).map(formatExcelCell).filter(Boolean);
      if (cells.length >= 2 && /^item[\s_-]*code$/i.test(cells[0])) {
        itemHeaderRowIdx = r;
        break;
      }
    }

    if (itemHeaderRowIdx < 0) {
      let bestScore = 0;
      for (let r = 0; r < matrix.length; r++) {
        const cells = (matrix[r] || []).map(formatExcelCell).filter(Boolean);
        if (cells.length < 3) continue;
        const sc = scoreItemHeaderRow(cells);
        if (sc >= 3 && sc > bestScore) {
          bestScore = sc;
          itemHeaderRowIdx = r;
        }
      }
    }

    let fallbackHeaderIdx = 0;
    for (let r = 0; r < Math.min(matrix.length, 15); r++) {
      const nonEmpty = (matrix[r] || []).filter(
        (c) => formatExcelCell(c) !== ''
      );
      if (nonEmpty.length >= 2) {
        fallbackHeaderIdx = r;
        break;
      }
    }

    const activeHeaderIdx =
      itemHeaderRowIdx >= 0 ? itemHeaderRowIdx : fallbackHeaderIdx;
    const headerCells = (matrix[activeHeaderIdx] || []).map(
      (c, idx) => formatExcelCell(c) || `Column_${idx + 1}`
    );

    for (let r = 0; r < matrix.length; r++) {
      const row = matrix[r] || [];
      const nonEmptyCells = row.map(formatExcelCell).filter(Boolean);
      if (nonEmptyCells.length === 0) continue;

      const joinedPipe = nonEmptyCells.join(' | ');
      const lowerRow = joinedPipe.toLowerCase();

      // Detect contract number
      if (!contractNumber) {
        const cnMatch = joinedPipe.match(
          /(?:contract\s*(?:no\.?|number|#)|agreement\s*no\.?|rc\s*no\.?|rate\s*contract\s*no\.?|ref(?:erence)?\s*no\.?)\s*[:|\-]?\s*([A-Z0-9][A-Z0-9/_-]{2,})/i
        );
        if (cnMatch) {
          contractNumber = cnMatch[1].trim();
        } else if (
          nonEmptyCells.length >= 2 &&
          /^(?:contract\s*(?:no\.?|number|#)|agreement\s*no\.?|rc\s*no\.?)$/i.test(
            nonEmptyCells[0]
          )
        ) {
          contractNumber = nonEmptyCells[1];
        }
      }

      // Detect contract period / validity
      if (!contractPeriod) {
        const cpMatch = joinedPipe.match(
          /(?:contract\s*period|validity\s*period|valid\s*(?:from|period)|effective\s*period|period)\s*[:|\-]?\s*(.+)/i
        );
        if (
          nonEmptyCells.length >= 2 &&
          /^(?:contract\s*period|period|validity|duration|term)$/i.test(
            nonEmptyCells[0]
          )
        ) {
          contractPeriod = nonEmptyCells.slice(1).join(' – ');
        } else if (cpMatch && cpMatch[1] && !/period$/i.test(cpMatch[1].trim())) {
          contractPeriod = cpMatch[1].replace(/^\|+\s*/, '').trim();
        }
      }

      // Detect board rates per kg by ply (3-ply, 5-ply, 7-ply)
      const plyMatch = joinedPipe.match(/\b([357]\s*-?\s*ply)\b/i);
      if (
        plyMatch &&
        (/(?:inr|rs|₹|\/kg|rate|board|base)/i.test(lowerRow) ||
          itemHeaderRowIdx < 0 ||
          r < itemHeaderRowIdx)
      ) {
        const key = normalizePlyKey(plyMatch[1]);
        const numericCells = nonEmptyCells.filter((c) => /\d/.test(c));
        const rateCandidate =
          nonEmptyCells.find(
            (c, i) =>
              i > 0 &&
              /^\s*(?:₹|rs\.?|inr)?\s*\d+(?:\.\d+)?\s*(?:\/kg)?\s*$/i.test(c)
          ) ||
          nonEmptyCells[1] ||
          numericCells[numericCells.length - 1] ||
          '';
        const unitCandidate =
          nonEmptyCells.find(
            (c, i) => i > 0 && /(?:inr|rs|₹|kg|unit)/i.test(c) && !/^\d/.test(c)
          ) ||
          (lowerRow.includes('/kg') || lowerRow.includes('per kg')
            ? 'INR/kg'
            : 'INR/kg');
        if (rateCandidate && !boardRatesByPly[key]) {
          boardRatesByPly[key] = {
            rate: rateCandidate,
            unit: unitCandidate,
            raw: joinedPipe,
          };
          detectedTerms.push({
            label: `${key} board rate`,
            value: rateCandidate,
            unit: unitCandidate,
            sheetName,
            rawRow: joinedPipe,
          });
        }
      }

      // Detect printing adder per colour
      if (
        /printing\s*adder|print\s*adder|colour\s*adder|color\s*adder|printing\s*charge/i.test(
          lowerRow
        )
      ) {
        const val = nonEmptyCells.slice(1).join(' ');
        if (!printingAdder) printingAdder = val || joinedPipe;
        detectedTerms.push({
          label: 'Printing adder (per colour)',
          value: nonEmptyCells[1] || val,
          unit: nonEmptyCells[2] || '',
          sheetName,
          rawRow: joinedPipe,
        });
      }

      // Detect freight per kg
      if (
        /\bfreight\b/i.test(lowerRow) &&
        nonEmptyCells.length >= 2 &&
        (itemHeaderRowIdx < 0 || r < itemHeaderRowIdx)
      ) {
        const val = nonEmptyCells.slice(1).join(' ');
        if (!freightPerKg) freightPerKg = val || joinedPipe;
        detectedTerms.push({
          label: nonEmptyCells[0] || 'Freight',
          value: nonEmptyCells[1] || val,
          unit: nonEmptyCells[2] || '',
          sheetName,
          rawRow: joinedPipe,
        });
      }

      // Detect payment terms
      if (
        /\bpayment\b/i.test(lowerRow) &&
        nonEmptyCells.length >= 2 &&
        (itemHeaderRowIdx < 0 || r < itemHeaderRowIdx)
      ) {
        const val = nonEmptyCells.slice(1).join(' ');
        if (!payment) payment = val || joinedPipe;
        detectedTerms.push({
          label: 'Payment terms',
          value: val,
          unit: '',
          sheetName,
          rawRow: joinedPipe,
        });
      }

      // Skip rows before or equal to the item header row when an item table exists
      const isItemRow = itemHeaderRowIdx >= 0 && r > itemHeaderRowIdx;
      if (itemHeaderRowIdx >= 0 && r <= itemHeaderRowIdx) {
        continue;
      }
      if (
        itemHeaderRowIdx < 0 &&
        r <= activeHeaderIdx &&
        matrix.length > activeHeaderIdx + 1
      ) {
        continue;
      }

      const rowData: Record<string, string | number | boolean | null> = {
        _isItemRow: isItemRow,
      };
      for (let c = 0; c < Math.max(headerCells.length, row.length); c++) {
        const key = headerCells[c] || `Column_${c + 1}`;
        const cell = row[c];
        if (
          typeof cell === 'string' ||
          typeof cell === 'number' ||
          typeof cell === 'boolean' ||
          cell === null
        ) {
          rowData[key] = cell;
        } else if (cell instanceof Date) {
          rowData[key] = cell.toISOString().slice(0, 10);
        } else if (cell === undefined) {
          rowData[key] = '';
        } else {
          rowData[key] = String(cell);
        }
      }

      rowEntries.push({
        entryId: sanitizeFirestoreId(`hc_${contractId}_${sheetName}_r${r + 1}`),
        recordType: 'row',
        fileName,
        sheetName,
        rowIndex: r + 1,
        rowData,
        rawText: joinedPipe,
        ownerUid,
      });
    }
  }

  const terms: HistoricalContractTerms = {
    boardRatesByPly,
    printingAdder,
    freightPerKg,
    payment,
    contractNumber,
    contractPeriod,
    importedAt: new Date().toISOString(),
    detectedTerms,
    sheetNames,
  };

  const termsEntry: HistoricalContractEntryDoc = {
    entryId: 'active_contract_terms',
    recordType: 'terms',
    fileName,
    sheetName: sheetNames.join(', '),
    rawText: rawSheetChunks.join('\n\n').slice(0, 140000),
    terms,
    ownerUid,
  };

  return { termsEntry, rowEntries };
}

function normalizeQuestionId(rawId: string, fallbackIndex: number): string {
  const cleaned = rawId.trim().replace(/\.$/, '');
  if (!cleaned) return `Q${fallbackIndex}`;
  if (/^\d+$/.test(cleaned)) return `Q${cleaned}`;
  const qm = cleaned.match(/^q[\s_-]*(\d+)$/i);
  if (qm) return `Q${qm[1]}`;
  return cleaned.toUpperCase();
}

function extractTitleMetadata(
  titleRows: unknown[][],
  vendors: VendorDoc[],
  sheetName: string,
  fileName: string
): { vendorName: string; submittedDate: string } {
  let vendorName = '';
  let submittedDate = '';

  const findKnownVendorInText = (text: string): string => {
    const lower = text.toLowerCase();
    const hit = vendors.find(
      (v) =>
        lower.includes(v.name.toLowerCase()) ||
        lower.includes(v.vendorId.toLowerCase())
    );
    return hit?.name || '';
  };

  for (const row of titleRows) {
    const cells = row.map(formatExcelCell).filter(Boolean);
    if (cells.length === 0) continue;

    // Key-value metadata row e.g. ["Vendor", "Apex Cartons"] or ["Submitted", "02-Dec-2025"]
    if (
      !vendorName &&
      /^(?:vendor|supplier)(?:\s*name)?$/i.test(cells[0]) &&
      cells[1]
    ) {
      vendorName = cells[1];
    }
    if (
      !submittedDate &&
      /^(?:submitted|submitted\s*date|submission\s*date|response\s*date|date)$/i.test(
        cells[0]
      ) &&
      cells[1]
    ) {
      submittedDate = formatExcelDateValue(row[1]) || cells[1];
    }

    const joined = cells.join(' ');

    // Match "submitted 02-Dec-2025" / "submitted on 02-Dec-2025" inside title text
    if (!submittedDate) {
      const subMatch = joined.match(
        /submitted(?:\s+on|\s*:)?\s+(\d{1,2}[-\/\s][A-Za-z]{3,9}[-\/\s]\d{2,4}|\d{1,2}[-\/]\d{1,2}[-\/]\d{2,4}|\d{4}-\d{2}-\d{2})/i
      );
      if (subMatch) {
        const d = parseDateFlexible(subMatch[1]);
        submittedDate = d ? d.toISOString().slice(0, 10) : subMatch[1];
      }
    }

    // Extract vendor name from title banner text
    if (!vendorName) {
      const known = findKnownVendorInText(joined);
      if (known) {
        vendorName = known;
      } else if (/questionnaire|vendor|supplier|submitted/i.test(joined)) {
        const cleaned = joined
          .replace(/\(?\s*submitted[^)]*\)?/gi, '')
          .replace(
            /\b(?:last\s*year'?s?|historical|prior[\s-]*year)?\s*(?:supplier|vendor)?\s*questionnaire\b/gi,
            ''
          )
          .replace(/^[\s\-–—:|,()]+|[\s\-–—:|,()]+$/g, '')
          .trim();
        if (cleaned.length >= 2) {
          vendorName = cleaned;
        }
      }
    }
  }

  if (!vendorName) {
    vendorName =
      findKnownVendorInText(sheetName) ||
      findKnownVendorInText(fileName) ||
      '';
  }

  return { vendorName, submittedDate };
}

export function parseHistoricalQuestionnaireWorkbook(
  fileName: string,
  buffer: ArrayBuffer,
  vendors: VendorDoc[],
  rfx: RfxDoc | null,
  ownerUid: string
): QuestionnaireAnswerDoc[] {
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: true });
  const rfxId = rfx?.rfxId ?? 'unassigned';
  const importedAt = new Date().toISOString();

  const resolveVendor = (hint: string): VendorDoc | undefined => {
    const h = hint.trim().toLowerCase();
    if (!h) return undefined;
    return vendors.find(
      (v) =>
        v.vendorId.toLowerCase() === h ||
        v.name.toLowerCase() === h ||
        v.name.toLowerCase().includes(h) ||
        h.includes(v.name.toLowerCase())
    );
  };

  const resolveResult = (val: string): QuestionnaireAnswerDoc['result'] => {
    const l = val.toLowerCase().trim();
    if (!l) return 'unverified';
    if (l.includes('pass') || l === 'yes' || l === 'compliant' || l === 'y')
      return 'pass';
    if (l.includes('fail') || l === 'no' || l.includes('non-compliant'))
      return 'fail';
    if (l.includes('warn') || l.includes('expir') || l.includes('partial'))
      return 'warning';
    if (l === 'n/a' || l === 'na') return 'n/a';
    return 'unverified';
  };

  // Key: `${vendorId}::${questionId}` -> keeps exactly one entry per question ID, preferring non-empty response
  const dedupedMap = new Map<
    string,
    { doc: QuestionnaireAnswerDoc; hasResponse: boolean }
  >();

  const upsertAnswer = (
    doc: QuestionnaireAnswerDoc,
    hasResponse: boolean
  ) => {
    const key = `${doc.vendorId}::${doc.questionId}`;
    const existing = dedupedMap.get(key);
    if (!existing) {
      dedupedMap.set(key, { doc, hasResponse });
      return;
    }
    if (!existing.hasResponse && hasResponse) {
      dedupedMap.set(key, { doc, hasResponse });
    } else if (
      existing.hasResponse &&
      hasResponse &&
      doc.answerText.length > existing.doc.answerText.length
    ) {
      dedupedMap.set(key, { doc, hasResponse });
    }
  };

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;

    const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: '',
    });
    if (matrix.length === 0) continue;

    // 1. Find the true table header row:
    //    Look for cell "Q#" (preferred) or multi-cell row containing "Question"
    let headerRowIdx = -1;
    for (let r = 0; r < matrix.length; r++) {
      const cells = (matrix[r] || []).map(formatExcelCell).filter(Boolean);
      if (cells.length < 2) continue;
      const hasQHash = cells.some(
        (c) => /^q\s*#$/i.test(c) || /^q(?:uestion)?[\s_-]*(?:id|no\.?|#)$/i.test(c)
      );
      if (hasQHash) {
        headerRowIdx = r;
        break;
      }
    }
    if (headerRowIdx < 0) {
      for (let r = 0; r < matrix.length; r++) {
        const cells = (matrix[r] || []).map(formatExcelCell).filter(Boolean);
        if (cells.length < 2) continue;
        const hasQuestionCol = cells.some((c) => /^questions?(?:\s*text)?$/i.test(c));
        if (hasQuestionCol) {
          headerRowIdx = r;
          break;
        }
      }
    }
    if (headerRowIdx < 0) headerRowIdx = 0;

    // 2. Read title rows ABOVE headerRowIdx separately as metadata
    const titleRows = matrix.slice(0, headerRowIdx);
    const { vendorName: sheetVendorName, submittedDate: sheetSubmittedDate } =
      extractTitleMetadata(titleRows, vendors, sheetName, fileName);

    const headerCells = (matrix[headerRowIdx] || []).map((c, idx) =>
      formatExcelCell(c) || `Column_${idx + 1}`
    );

    const findColIdx = (predicate: (header: string) => boolean): number =>
      headerCells.findIndex((h) => predicate(h));

    const qIdIdx = findColIdx(
      (c) =>
        /^q\s*#$/i.test(c) ||
        /^q(?:uestion)?[\s_-]*(?:id|no\.?|#)$/i.test(c) ||
        /^#$/i.test(c) ||
        /^id$/i.test(c)
    );
    const qTextIdx = headerCells.findIndex(
      (c, idx) => idx !== qIdIdx && /question|criteria|item/i.test(c)
    );
    const ansIdx = findColIdx((c) =>
      /response|answer|reply|value/i.test(c)
    );
    const resIdx = findColIdx((c) => /result|status|compliance/i.test(c));
    const noteIdx = findColIdx((c) => /note|reason|remark|comment/i.test(c));
    const dateIdx = findColIdx((c) =>
      /submit|date|responded|received|timestamp/i.test(c)
    );
    const vendorIdIdx = findColIdx((c) => /(?:vendor|supplier)[\s_]*id/i.test(c));
    const vendorNameIdx = headerCells.findIndex(
      (c, idx) => idx !== vendorIdIdx && /vendor|supplier/i.test(c)
    );

    const dataRows = matrix.slice(headerRowIdx + 1);
    if (dataRows.length === 0) continue;

    // Detect if this is a multi-vendor matrix (columns are vendor names) vs row-based table
    const hasExplicitVendorCol = vendorIdIdx >= 0 || vendorNameIdx >= 0;
    const isSingleVendorTable =
      !hasExplicitVendorCol &&
      (Boolean(sheetVendorName) ||
        Boolean(resolveVendor(sheetName)) ||
        ansIdx >= 0);

    if (hasExplicitVendorCol || isSingleVendorTable) {
      let rowCounter = 0;
      for (let i = 0; i < dataRows.length; i++) {
        const row = dataRows[i] || [];
        const nonEmpty = row.map(formatExcelCell).filter(Boolean);
        if (nonEmpty.length === 0) continue;

        const rawVendorIdHint = vendorIdIdx >= 0 ? formatExcelCell(row[vendorIdIdx]) : '';
        const rawVendorNameHint =
          vendorNameIdx >= 0 ? formatExcelCell(row[vendorNameIdx]) : '';
        const matchedVendor =
          resolveVendor(rawVendorIdHint) ||
          resolveVendor(rawVendorNameHint) ||
          resolveVendor(sheetVendorName || sheetName);

        const vendorName =
          matchedVendor?.name ||
          rawVendorNameHint ||
          rawVendorIdHint ||
          sheetVendorName ||
          fileName.replace(/\.[^.]+$/, '');
        const vendorId =
          matchedVendor?.vendorId ||
          sanitizeFirestoreId(rawVendorIdHint || vendorName || 'vendor');

        const rawQId = qIdIdx >= 0 ? formatExcelCell(row[qIdIdx]) : '';
        const rawQText = qTextIdx >= 0 ? formatExcelCell(row[qTextIdx]) : '';
        const rawAnswer = ansIdx >= 0 ? formatExcelCell(row[ansIdx]) : '';
        const resultStr = resIdx >= 0 ? formatExcelCell(row[resIdx]) : '';
        const reasonNote = noteIdx >= 0 ? formatExcelCell(row[noteIdx]) : '';
        const rowDate = dateIdx >= 0 ? formatExcelDateValue(row[dateIdx]) : '';
        const submittedDate = rowDate || sheetSubmittedDate || '';

        if (!rawQId && !rawQText && !rawAnswer) continue;
        rowCounter += 1;

        let questionId = rawQId
          ? normalizeQuestionId(rawQId, rowCounter)
          : '';
        if (!questionId && rawQText && rfx) {
          const matchedQ = rfx.questionnaire.find(
            (q) =>
              q.question.toLowerCase().includes(rawQText.toLowerCase()) ||
              rawQText.toLowerCase().includes(q.question.toLowerCase())
          );
          if (matchedQ) questionId = normalizeQuestionId(matchedQ.id, rowCounter);
        }
        if (!questionId) questionId = `Q${rowCounter}`;

        const hasResponse = Boolean(rawAnswer.trim() || resultStr.trim());
        const effectiveAnswer = rawAnswer.trim() || resultStr.trim();

        upsertAnswer(
          {
            answerId: sanitizeFirestoreId(`hist_${rfxId}_${vendorId}_${questionId}`),
            rfxId,
            vendorId,
            vendorName,
            submittedDate,
            fileName,
            importedAt,
            questionId,
            answerText: effectiveAnswer || '—',
            normalizedValue: effectiveAnswer.slice(0, 200),
            source: "previous year's records",
            sourceSnippet: `${sheetName} row ${headerRowIdx + 2 + i}: ${nonEmpty.join(' | ').slice(0, 400)}`,
            confidence: 'medium',
            result: resultStr ? resolveResult(resultStr) : resolveResult(rawAnswer),
            reason:
              rawQText ||
              reasonNote ||
              `Imported from historical questionnaire (${sheetName})`,
            ownerUid,
          },
          hasResponse
        );
      }
    } else {
      // Matrix format: columns represent vendors
      const vendorColIndices = headerCells
        .map((h, idx) => ({ h, idx }))
        .filter(
          ({ h, idx }) =>
            idx !== qIdIdx &&
            idx !== qTextIdx &&
            idx !== dateIdx &&
            idx !== resIdx &&
            !/^column_\d+$/i.test(h)
        );

      const vendorSubmittedDates: Record<number, string> = {};
      for (const row of dataRows) {
        const label = formatExcelCell(
          row[qTextIdx >= 0 ? qTextIdx : qIdIdx >= 0 ? qIdIdx : 0]
        ).toLowerCase();
        if (/submitted|submission\s*date|^date$/i.test(label)) {
          for (const vc of vendorColIndices) {
            vendorSubmittedDates[vc.idx] = formatExcelDateValue(row[vc.idx]);
          }
        }
      }

      let rowCounter = 0;
      for (let i = 0; i < dataRows.length; i++) {
        const row = dataRows[i] || [];
        const qText = qTextIdx >= 0 ? formatExcelCell(row[qTextIdx]) : '';
        if (/^(?:submitted|submission\s*date|^date$)$/i.test(qText)) continue;

        const rawQId = qIdIdx >= 0 ? formatExcelCell(row[qIdIdx]) : '';
        if (!rawQId && !qText) continue;
        rowCounter += 1;
        const questionId = normalizeQuestionId(rawQId, rowCounter);
        const rowDate = dateIdx >= 0 ? formatExcelDateValue(row[dateIdx]) : '';

        for (const vc of vendorColIndices) {
          const ans = formatExcelCell(row[vc.idx]);
          const matchedVendor = resolveVendor(vc.h);
          const vendorName = matchedVendor?.name || vc.h;
          const vendorId = matchedVendor?.vendorId || sanitizeFirestoreId(vc.h);
          const submittedDate =
            vendorSubmittedDates[vc.idx] || rowDate || sheetSubmittedDate || '';

          const hasResponse = Boolean(ans.trim());
          upsertAnswer(
            {
              answerId: sanitizeFirestoreId(`hist_${rfxId}_${vendorId}_${questionId}`),
              rfxId,
              vendorId,
              vendorName,
              submittedDate,
              fileName,
              importedAt,
              questionId,
              answerText: ans || '—',
              normalizedValue: ans.slice(0, 200),
              source: "previous year's records",
              sourceSnippet: `${sheetName} (${vc.h}, row ${headerRowIdx + 2 + i}): ${ans}`,
              confidence: 'medium',
              result: resolveResult(ans),
              reason: qText || `Imported from historical questionnaire (${sheetName})`,
              ownerUid,
            },
            hasResponse
          );
        }
      }
    }
  }

  return Array.from(dedupedMap.values()).map((entry) => entry.doc);
}
