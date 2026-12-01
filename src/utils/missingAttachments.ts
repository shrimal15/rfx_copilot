import type { AttachmentKind } from '../types/rfx.ts';

export interface MissingAttachmentOptions {
  documents?: Array<{
    docType: string;
    standard?: string | null;
    notes?: string | null;
  }>;
  hasExtractedQuestionnaire?: boolean;
  hasExtractedQuotes?: boolean;
}

interface DocumentDefinition {
  key: string;
  label: string;
  mentionRegex: RegExp;
  keywords: string[];
  docTypes: string[];
}

const DOCUMENT_DEFINITIONS: DocumentDefinition[] = [
  {
    key: 'gst',
    label: 'GST certificate',
    mentionRegex: /\b(?:gst\s*cert(?:ificate)?|gst\s*reg(?:istration)?|gst)\b/i,
    keywords: ['gst'],
    docTypes: ['GST'],
  },
  {
    key: 'iso',
    label: 'ISO certificate',
    mentionRegex: /\b(?:iso\s*9001(?::2015)?|iso9001|iso\s*cert(?:ificate)?|iso)\b/i,
    keywords: ['iso', '9001'],
    docTypes: ['ISO 9001'],
  },
  {
    key: 'fsc',
    label: 'FSC certificate',
    mentionRegex: /\b(?:fsc\s*cert(?:ificate)?s?|fsc)\b/i,
    keywords: ['fsc'],
    docTypes: ['FSC'],
  },
  {
    key: 'test_report',
    label: 'Test report',
    mentionRegex:
      /\b(?:(?:bct|ect|bursting|lab|sample\s*bct)\s*test\s*report|(?:bct|ect|bursting)\s*report|test\s*report)\b/i,
    keywords: ['test', 'bct', 'ect', 'report', 'lab', 'burst'],
    docTypes: ['test report'],
  },
  {
    key: 'quotation',
    label: 'Quotation / Commercial offer',
    mentionRegex:
      /\b(?:commercial\s*offer|quotation|quote|rate\s*list|rate\s*sheet|price\s*sheet|price\s*list|boq|offer)\b/i,
    keywords: ['quot', 'quote', 'offer', 'commercial', 'rate', 'price', 'boq', 'rfq'],
    docTypes: [],
  },
  {
    key: 'annexure',
    label: 'Annexure / Questionnaire',
    mentionRegex:
      /\b(?:annexure(?:\s+[a-z0-9]+)?(?:\s*\([^)]*\))?|supplier\s*questionnaire|compliance\s*sheet|questionnaire)\b/i,
    keywords: ['annexure', 'questionnaire', 'compliance'],
    docTypes: [],
  },
  {
    key: 'msme',
    label: 'MSME certificate',
    mentionRegex:
      /\b(?:msme(?:\s*cert(?:ificate)?)?|udyam(?:\s*cert(?:ificate)?)?)\b/i,
    keywords: ['msme', 'udyam'],
    docTypes: ['other'],
  },
  {
    key: 'pan',
    label: 'PAN card',
    mentionRegex: /\b(?:pan\s*card|pan\s*copy|pan)\b/i,
    keywords: ['pan'],
    docTypes: ['other'],
  },
];

export function normalizeAlphaOnly(str: string): string {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
}

export function parseEmailAttachmentsSection(emailBody: string): string[] {
  const match = String(emailBody || '').match(/attachments\s*:\s*([\s\S]*)$/i);
  if (!match) return [];
  const lines = match[1].split(/\r?\n/);
  const files: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const cleaned = trimmed.replace(/^[-*•\d.)\s]+/, '').trim();
    if (/\.[a-zA-Z0-9]{2,5}$/.test(cleaned)) {
      files.push(cleaned);
    } else if (
      cleaned.length > 2 &&
      !/^(?:regards|thanks|from|to|date|subject)/i.test(cleaned)
    ) {
      files.push(cleaned);
    }
  }
  return files;
}

function extractTriggerClauses(
  combined: string
): Array<{ full: string; snippet: string }> {
  const triggers: RegExp[] = [
    /\b(?:please\s+find\s+(?:attached|enclosed)|pls\s+find\s+(?:attached|enclosed)|pfa|attached\s+herewith|enclosed\s+herewith|find\s+attached|find\s+enclosed|attached\s+please\s+find|enclosed\s+please\s+find)\b[:\s,-]*([^\n;.!?]+)/gi,
    /\b(?:attached|enclosed|attaching|enclosing)\b[:\s,-]+([^\n;.!?]+)/gi,
    /\b([a-zA-Z0-9_.\s-]+?)\s+(?:attached|enclosed|herewith)\b/gi,
  ];
  const clauses: Array<{ full: string; snippet: string }> = [];
  for (const re of triggers) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(combined)) !== null) {
      clauses.push({ full: m[0], snippet: m[0].trim() });
    }
  }
  return clauses;
}

export function detectMissingAttachments(
  emailBody: string,
  subject: string,
  uploadedFiles: Array<{ fileName: string; kind?: AttachmentKind | string }>,
  options?: MissingAttachmentOptions
): string[] {
  const combined = `${subject || ''}\n${emailBody || ''}`;
  const missing: string[] = [];

  const alphaUploaded = (uploadedFiles || []).map((f) => ({
    raw: f.fileName,
    alpha: normalizeAlphaOnly(f.fileName),
    kind: f.kind,
  }));

  const emailAttachmentList = parseEmailAttachmentsSection(emailBody);
  const alphaEmailList = emailAttachmentList.map((name) => ({
    raw: name,
    alpha: normalizeAlphaOnly(name),
  }));

  const documents = options?.documents || [];
  const hasExtractedQuestionnaire = Boolean(options?.hasExtractedQuestionnaire);
  const hasExtractedQuotes = Boolean(options?.hasExtractedQuotes);

  const isDocumentCategoryPresent = (docDef: DocumentDefinition): boolean => {
    // 1. Check attachment file names (case-insensitive, ignoring underscores, spaces, numbers)
    for (const up of alphaUploaded) {
      if (docDef.keywords.some((kw) => up.alpha.includes(normalizeAlphaOnly(kw)))) {
        return true;
      }
    }

    // 2. Check Attachments: list inside the email body if present
    for (const em of alphaEmailList) {
      if (docDef.keywords.some((kw) => em.alpha.includes(normalizeAlphaOnly(kw)))) {
        // If listed under attachments and matched or any file is uploaded
        const matchUploaded = alphaUploaded.some(
          (up) => up.alpha.includes(em.alpha) || em.alpha.includes(up.alpha)
        );
        if (matchUploaded || alphaUploaded.length > 0) return true;
      }
    }

    // 3. Check documents collection docType after AI processing
    for (const doc of documents) {
      if (docDef.docTypes.includes(doc.docType)) return true;
      if (
        docDef.key === 'iso' &&
        (doc.standard?.toLowerCase().includes('iso') ||
          doc.standard?.includes('9001') ||
          doc.docType === 'ISO 9001')
      ) {
        return true;
      }
      if (
        docDef.key === 'fsc' &&
        (doc.standard?.toLowerCase().includes('fsc') || doc.docType === 'FSC')
      ) {
        return true;
      }
      if (
        docDef.key === 'test_report' &&
        (doc.notes?.toLowerCase().includes('bct') ||
          doc.notes?.toLowerCase().includes('test') ||
          doc.docType === 'test report')
      ) {
        return true;
      }
    }

    // 4. Documents found INSIDE another file
    if (docDef.key === 'annexure') {
      if (hasExtractedQuestionnaire) return true;
      if (
        /inside\s+(?:the\s+same|this|our)\s+file|along\s+with\s+annexure|annexure\s+inside/i.test(
          combined
        )
      ) {
        if (alphaUploaded.length > 0) return true;
      }
    }

    if (docDef.key === 'quotation') {
      if (hasExtractedQuotes) return true;
      if (
        alphaUploaded.some(
          (up) =>
            up.raw.toLowerCase().endsWith('.xlsx') ||
            up.raw.toLowerCase().endsWith('.xls') ||
            up.raw.toLowerCase().endsWith('.docx') ||
            up.raw.toLowerCase().endsWith('.doc') ||
            up.raw.toLowerCase().endsWith('.pdf') ||
            up.raw.toLowerCase().endsWith('.jpg') ||
            up.raw.toLowerCase().endsWith('.png')
        )
      ) {
        return true;
      }
    }

    return false;
  };

  const clauses = extractTriggerClauses(combined);
  const handledCategories = new Set<string>();

  for (const clause of clauses) {
    for (const def of DOCUMENT_DEFINITIONS) {
      if (handledCategories.has(def.key)) continue;
      if (def.mentionRegex.test(clause.full)) {
        handledCategories.add(def.key);
        if (!isDocumentCategoryPresent(def)) {
          const displaySnippet =
            clause.snippet.length > 55
              ? `${clause.snippet.slice(0, 52)}...`
              : clause.snippet;
          missing.push(
            `${def.label} — mentioned in email ('${displaySnippet}'), no matching file or document found`
          );
        }
      }
    }
  }

  // Check if any explicitly named file in email's Attachments: block is missing from uploadedFiles
  for (const emailFile of emailAttachmentList) {
    const alpha = normalizeAlphaOnly(emailFile);
    const found = alphaUploaded.some(
      (up) => up.alpha.includes(alpha) || alpha.includes(up.alpha)
    );
    if (!found) {
      const belongsToHandled = Array.from(handledCategories).some((k) => {
        const def = DOCUMENT_DEFINITIONS.find((d) => d.key === k);
        return def && def.keywords.some((kw) => alpha.includes(normalizeAlphaOnly(kw)));
      });
      if (!belongsToHandled) {
        missing.push(
          `${emailFile} — listed in email attachments, no matching file or document found`
        );
      }
    }
  }

  // Fallback: generic PFA / attached with zero files uploaded and no specific clause found
  if (
    alphaUploaded.length === 0 &&
    missing.length === 0 &&
    /\b(?:pfa|attached|attaching|enclosed|enclosing|please\s+find)\b/i.test(
      combined
    )
  ) {
    const firstClause = clauses[0]?.snippet || 'PFA';
    missing.push(
      `Attachment — referenced in email ('${firstClause}'), no matching file or document found`
    );
  }

  return Array.from(new Set(missing));
}
