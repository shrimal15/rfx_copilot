import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileCheck2,
  HelpCircle,
  Loader2,
  RefreshCw,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AttachmentDoc,
  ConfidenceLevel,
  DocumentRecordDoc,
  ExtractionFileProgress,
  QuestionnaireAnswerDoc,
  QuoteStatus,
  QuoteValueDoc,
  ResponseDoc,
  RfxDoc,
  VendorTermsDoc,
} from '../types/rfx';
import { AttachmentPreview } from './AttachmentPreview';
import { QualityGateBadge } from './QualityGateBadge';

export type FileProgressItem = ExtractionFileProgress;

interface ResponseExtractionPanelProps {
  rfx: RfxDoc;
  response: ResponseDoc;
  attachments: AttachmentDoc[];
  quoteValues: QuoteValueDoc[];
  vendorTerms?: VendorTermsDoc;
  questionnaireAnswers: QuestionnaireAnswerDoc[];
  documents: DocumentRecordDoc[];
  isRunning: boolean;
  fileProgress?: FileProgressItem[];
  onRetry: () => void;
}

function ConfidenceBadge({
  label,
  level,
}: {
  label: string;
  level: ConfidenceLevel;
}) {
  const cls =
    level === 'high'
      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
      : level === 'medium'
        ? 'bg-amber-50 text-amber-800 border-amber-200'
        : 'bg-red-50 text-red-800 border-red-200';
  return (
    <span
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-mono border rounded whitespace-nowrap ${cls}`}
    >
      {label}: {level}
    </span>
  );
}

function QuoteStatusChip({ status }: { status: QuoteStatus }) {
  const map: Record<QuoteStatus, { text: string; cls: string }> = {
    extracted: {
      text: 'extracted',
      cls: 'bg-emerald-100 text-emerald-900 border-emerald-200',
    },
    confirmed: {
      text: 'confirmed',
      cls: 'bg-emerald-100 text-emerald-900 border-emerald-200',
    },
    needs_review: {
      text: 'needs_review',
      cls: 'bg-amber-100 text-amber-900 border-amber-200',
    },
    pending_rule: {
      text: 'pending_rule',
      cls: 'bg-blue-100 text-blue-900 border-blue-200',
    },
    inferred: {
      text: 'inferred',
      cls: 'bg-indigo-100 text-indigo-900 border-indigo-200',
    },
    converted: {
      text: 'converted',
      cls: 'bg-slate-100 text-slate-800 border-slate-200',
    },
    not_quoted: {
      text: 'not_quoted',
      cls: 'bg-slate-100 text-slate-600 border-slate-200',
    },
    failed: {
      text: 'failed',
      cls: 'bg-red-100 text-red-900 border-red-200',
    },
  };
  const cfg = map[status] || map.needs_review;
  return (
    <span
      className={`inline-block px-2 py-0.5 text-[11px] font-mono font-semibold border rounded whitespace-nowrap ${cfg.cls}`}
    >
      {cfg.text}
    </span>
  );
}



function AnswerResultChip({
  result,
  source,
}: {
  result: QuestionnaireAnswerDoc['result'];
  source: QuestionnaireAnswerDoc['source'];
}) {
  if (result === 'pass') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono font-semibold bg-emerald-100 text-emerald-900 rounded whitespace-nowrap">
        <CheckCircle2 className="w-3 h-3" />
        pass
      </span>
    );
  }
  if (result === 'fail') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono font-semibold bg-red-100 text-red-900 rounded whitespace-nowrap">
        <XCircle className="w-3 h-3" />
        fail
      </span>
    );
  }
  if (result === 'warning') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono font-semibold bg-amber-100 text-amber-900 rounded whitespace-nowrap">
        <AlertTriangle className="w-3 h-3" />
        {source === "previous year's records" ? 'warning: stale' : 'warning'}
      </span>
    );
  }
  if (result === 'n/a') {
    return (
      <span className="inline-flex items-center px-2 py-0.5 text-[11px] font-mono bg-slate-100 text-slate-600 rounded whitespace-nowrap">
        n/a
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono font-semibold bg-slate-100 text-slate-700 rounded whitespace-nowrap">
      <HelpCircle className="w-3 h-3" />
      unverified
    </span>
  );
}

export function ResponseExtractionPanel({
  rfx,
  response,
  attachments,
  quoteValues,
  vendorTerms,
  questionnaireAnswers,
  documents,
  isRunning,
  fileProgress = [],
  onRetry,
}: ResponseExtractionPanelProps) {
  const [selectedQuoteId, setSelectedQuoteId] = useState<string | null>(null);

  const effectiveFileProgress = useMemo<ExtractionFileProgress[]>(() => {
    if (response.fileProgress && response.fileProgress.length > 0) {
      return response.fileProgress;
    }
    return fileProgress;
  }, [response.fileProgress, fileProgress]);

  const isProcessingActive = isRunning || response.status === 'Processing';
  const filesTotal =
    typeof response.filesTotal === 'number'
      ? response.filesTotal
      : effectiveFileProgress.length;
  const filesDone =
    typeof response.filesDone === 'number'
      ? response.filesDone
      : effectiveFileProgress.filter((f) => f.state === 'done').length;

  const rfxLineMap = useMemo(() => {
    const m = new Map(rfx.lineItems.map((li) => [li.line, li]));
    return m;
  }, [rfx.lineItems]);

  const rfxQuestionMap = useMemo(() => {
    const m = new Map(
      rfx.questionnaire.map((q) => [q.id.trim().toUpperCase(), q])
    );
    return m;
  }, [rfx.questionnaire]);

  const attachmentMap = useMemo(() => {
    return new Map(attachments.map((a) => [a.attachmentId, a]));
  }, [attachments]);

  const responseQuotes = useMemo(() => {
    return quoteValues
      .filter((q) => q.responseId === response.responseId)
      .sort((a, b) => {
        const aLine = a.rfxLine ?? 9999;
        const bLine = b.rfxLine ?? 9999;
        if (aLine !== bLine) return aLine - bLine;
        return Number(Boolean(a.isSuperseded)) - Number(Boolean(b.isSuperseded));
      });
  }, [quoteValues, response.responseId]);

  const matchedItems = useMemo(
    () =>
      responseQuotes.filter(
        (q) => q.rfxLine !== null && q.status !== 'not_quoted'
      ),
    [responseQuotes]
  );

  const unmatchedItems = useMemo(
    () =>
      responseQuotes.filter(
        (q) => q.rfxLine === null && q.status !== 'not_quoted'
      ),
    [responseQuotes]
  );

  const notQuotedItems = useMemo(
    () => responseQuotes.filter((q) => q.status === 'not_quoted'),
    [responseQuotes]
  );

  const responseDocuments = useMemo(
    () => documents.filter((d) => d.responseId === response.responseId),
    [documents, response.responseId]
  );

  const responseQuestions = useMemo(() => {
    const order = new Map(
      rfx.questionnaire.map((q, idx) => [q.id.trim().toUpperCase(), idx])
    );
    return questionnaireAnswers
      .filter((qa) => qa.responseId === response.responseId)
      .sort((a, b) => {
        const ia = order.get(a.questionId.trim().toUpperCase()) ?? 999;
        const ib = order.get(b.questionId.trim().toUpperCase()) ?? 999;
        return ia - ib;
      });
  }, [questionnaireAnswers, response.responseId, rfx.questionnaire]);

  const selectedQuote = useMemo(
    () =>
      selectedQuoteId
        ? responseQuotes.find((q) => q.quoteValueId === selectedQuoteId) || null
        : null,
    [responseQuotes, selectedQuoteId]
  );

  const selectedAttachment = useMemo(() => {
    if (!selectedQuote?.attachmentId) return null;
    return attachmentMap.get(selectedQuote.attachmentId) || null;
  }, [attachmentMap, selectedQuote]);

  const hasExtractedData =
    responseQuotes.length > 0 ||
    responseQuestions.length > 0 ||
    responseDocuments.length > 0 ||
    Boolean(vendorTerms?.questionnaireGate) ||
    response.status === 'Processed';

  const displayQuestions = useMemo(() => {
    const byId = new Map<string, QuestionnaireAnswerDoc>();
    for (const qa of responseQuestions) {
      byId.set(qa.questionId.trim().toUpperCase(), qa);
    }
    const ordered = rfx.questionnaire.map((qDef) => {
      const qId = qDef.id.trim().toUpperCase();
      const existing = byId.get(qId);
      if (existing) {
        return { qId, qDef, qa: existing };
      }
      return {
        qId,
        qDef,
        qa: {
          answerId: `fallback_${response.responseId}_${qId}`,
          rfxId: rfx.rfxId,
          vendorId: response.vendorId,
          responseId: response.responseId,
          questionId: qId,
          answerText: '—',
          normalizedValue: '',
          source: 'not provided' as const,
          sourceSnippet: '',
          confidence: 'low' as const,
          result: 'unverified' as const,
          reason: 'Not provided in this response',
          ownerUid: response.ownerUid,
        },
      };
    });
    const seen = new Set(ordered.map((o) => o.qId));
    for (const qa of responseQuestions) {
      const qId = qa.questionId.trim().toUpperCase();
      if (!seen.has(qId)) {
        ordered.push({ qId, qDef: rfxQuestionMap.get(qId)!, qa });
      }
    }
    return ordered;
  }, [rfx.questionnaire, rfx.rfxId, responseQuestions, response, rfxQuestionMap]);

  const effectiveGate = useMemo(() => {
    if (vendorTerms?.questionnaireGate) {
      return vendorTerms.questionnaireGate;
    }
    return {
      status: 'UNVERIFIED' as const,
      reasons: ['No questionnaire responses or supporting certificates provided'],
    };
  }, [vendorTerms]);

  const renderQuoteRow = (q: QuoteValueDoc) => {
    const rfxLineItem = q.rfxLine !== null ? rfxLineMap.get(q.rfxLine) : undefined;
    const isSelected = selectedQuote?.quoteValueId === q.quoteValueId;
    const att = q.attachmentId ? attachmentMap.get(q.attachmentId) : undefined;

    return (
      <tr
        key={q.quoteValueId}
        onClick={() =>
          setSelectedQuoteId(isSelected ? null : q.quoteValueId)
        }
        className={`cursor-pointer border-b border-slate-100 last:border-b-0 transition-colors ${
          isSelected
            ? 'bg-blue-50/70'
            : q.isSuperseded
              ? 'bg-slate-50/70 hover:bg-slate-100/70 opacity-75'
              : 'hover:bg-slate-50'
        }`}
      >
        <td className="px-3 py-2.5 align-top">
          {q.rfxLine !== null ? (
            <div>
              <span className="font-mono text-xs font-semibold text-slate-900">
                Line {q.rfxLine}
              </span>
              {rfxLineItem && (
                <div className="text-[11px] text-slate-500 mt-0.5 max-w-[200px] truncate">
                  {rfxLineItem.itemCode} · {rfxLineItem.size}
                </div>
              )}
            </div>
          ) : (
            <span className="text-xs font-mono text-slate-400">Unmatched</span>
          )}
        </td>

        <td className="px-3 py-2.5 align-top">
          <div
            className={`text-xs font-medium text-slate-900 ${
              q.isSuperseded ? 'line-through text-slate-500' : ''
            }`}
          >
            {q.vendorItemText}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[11px] text-slate-500">
            {q.vendorSerialNo && (
              <span className="font-mono">S.No {q.vendorSerialNo}</span>
            )}
            {q.vendorSize && (
              <span className="font-mono">
                Size: {q.vendorSize} ({q.sizeUnit || 'unknown'})
              </span>
            )}
            {att && (
              <span className="text-slate-400 truncate max-w-[160px]">
                · {att.fileName}
              </span>
            )}
          </div>
          {q.priceTiers && q.priceTiers.length > 0 && (
            <div className="mt-1 text-[11px] text-indigo-700 font-mono">
              Slabs:{' '}
              {q.priceTiers
                .map((tier) => `${tier.condition}: ${tier.price}`)
                .join(' | ')}
            </div>
          )}
        </td>

        <td className="px-3 py-2.5 align-top whitespace-nowrap">
          <div
            className={`text-xs font-mono font-semibold text-slate-900 tabular-nums ${
              q.isSuperseded ? 'line-through text-slate-500' : ''
            }`}
          >
            {q.rawPriceText || (q.rawPrice !== null ? String(q.rawPrice) : '—')}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 font-mono">
            {q.rawCurrency} · {q.rawUnitBasis}
            {q.gstIncluded === true
              ? ' · incl. GST'
              : q.gstIncluded === false
                ? ' · excl. GST'
                : ''}
          </div>
        </td>

        <td className="px-3 py-2.5 align-top">
          <QuoteStatusChip status={q.status} />
        </td>

        <td className="px-3 py-2.5 align-top">
          <div className="flex flex-col gap-1">
            <ConfidenceBadge label="Ext" level={q.extractionConfidence} />
            {q.rfxLine !== null && (
              <ConfidenceBadge label="Match" level={q.matchConfidence} />
            )}
          </div>
        </td>

        <td className="px-3 py-2.5 align-top">
          <div className="flex flex-wrap gap-1 max-w-[220px]">
            {q.flags.length === 0 ? (
              <span className="text-[11px] text-slate-400">—</span>
            ) : (
              q.flags.map((f, idx) => (
                <span
                  key={idx}
                  className={`px-1.5 py-0.5 text-[10px] rounded border ${
                    f.toLowerCase().includes('superseded')
                      ? 'bg-slate-100 text-slate-600 border-slate-200'
                      : f.toLowerCase().includes('rule')
                        ? 'bg-blue-50 text-blue-800 border-blue-200'
                        : 'bg-amber-50 text-amber-800 border-amber-200'
                  }`}
                >
                  {f}
                </span>
              ))
            )}
          </div>
        </td>
      </tr>
    );
  };

  return (
    <div className="space-y-5 pt-4 border-t border-slate-200">
      {/* Live Per-File Progress */}
      {(isProcessingActive || effectiveFileProgress.length > 0) && (
        <div className="border border-blue-200 bg-blue-50/50 rounded-md p-3.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-blue-900">
              {isProcessingActive ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-700" />
              ) : (
                <FileCheck2 className="w-3.5 h-3.5 text-blue-700" />
              )}
              <span>
                {isProcessingActive
                  ? response.currentFile
                    ? `Extracting with Gemini Flash: ${response.currentFile}`
                    : 'Extracting quotation data sequentially with Gemini Flash...'
                  : 'Extraction run summary'}
              </span>
            </div>
            <span className="text-[11px] font-mono text-blue-700 tabular-nums">
              {filesDone} / {filesTotal} completed
            </span>
          </div>
          {effectiveFileProgress.length > 0 && (
            <div className="space-y-1.5">
              {effectiveFileProgress.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 px-2.5 py-1.5 bg-white border border-slate-200 rounded text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {item.state === 'processing' && (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-700 shrink-0" />
                    )}
                    {item.state === 'queued' && (
                      <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    )}
                    {item.state === 'done' && (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                    )}
                    {item.state === 'error' && (
                      <XCircle className="w-3.5 h-3.5 text-red-700 shrink-0" />
                    )}
                    <span className="font-medium text-slate-800 truncate">
                      {item.fileName}
                    </span>
                  </div>
                  <span className="text-[11px] font-mono text-slate-500 shrink-0">
                    {item.detail || item.state}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Failure Banner */}
      {response.status === 'Failed' && !isProcessingActive && (
        <div className="p-3.5 bg-red-50 border border-red-200 rounded-md flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-red-900 min-w-0 flex-1">
            <XCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="font-semibold">AI extraction failed</p>
              <p className="mt-0.5 text-red-800 break-words">
                {response.processingError ||
                  'An unexpected error occurred while processing this response.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry extraction
          </button>
        </div>
      )}

      {hasExtractedData && (
        <>
          {/* 1. Quality Gate (Top Section above Extracted Items) */}
          <div className="border border-slate-200 rounded-md overflow-hidden">
            <div
              className={`px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 ${
                effectiveGate.status === 'FAIL'
                  ? 'bg-red-50/80'
                  : effectiveGate.status === 'PASS WITH WARNINGS'
                    ? 'bg-amber-50/80'
                    : effectiveGate.status === 'PASS'
                      ? 'bg-emerald-50/70'
                      : 'bg-slate-50'
              }`}
            >
              <div>
                <h3 className="text-xs font-semibold text-slate-800 uppercase tracking-wider">
                  Quality Gate
                </h3>
                <p className="text-[11px] text-slate-600 mt-0.5">
                  Deterministic compliance check across mandatory rules, certificates, and Q1–Q{displayQuestions.length || 11}
                </p>
              </div>
              <QualityGateBadge
                status={effectiveGate.status}
                reasons={effectiveGate.reasons}
              />
            </div>

            {effectiveGate.reasons.length > 0 && (
              <div className="px-4 py-2.5 bg-white border-b border-slate-200 text-xs text-slate-700">
                <ul className="list-disc list-inside space-y-0.5">
                  {effectiveGate.reasons.map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
              </div>
            )}

            {responseDocuments.length > 0 && (
              <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/40">
                <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-2">
                  Extracted Certificates &amp; Reports ({responseDocuments.length})
                </div>
                <div className="flex flex-wrap gap-2">
                  {responseDocuments.map((d) => (
                    <div
                      key={d.documentId}
                      className="px-2.5 py-1.5 border border-slate-200 rounded bg-white text-xs"
                    >
                      <div className="font-semibold text-slate-900">
                        {d.docType}
                        {d.standard ? ` · ${d.standard}` : ''}
                      </div>
                      <div className="text-[11px] text-slate-600 font-mono mt-0.5">
                        {d.certificateNo ? `#${d.certificateNo} · ` : ''}
                        Valid until: {d.validUntil || 'Not stated'}
                        {d.companyName ? ` · Holder: ${d.companyName}` : ''}
                      </div>
                      {d.notes && (
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {d.notes}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {displayQuestions.length === 0 ? (
              <p className="p-4 text-xs text-slate-500">
                No questionnaire items configured for this RFx.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full border-collapse text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600 uppercase tracking-wider">
                    <tr>
                      <th className="px-3 py-2">Q#</th>
                      <th className="px-3 py-2">Question</th>
                      <th className="px-3 py-2">Rule (RFx)</th>
                      <th className="px-3 py-2">Vendor Answer</th>
                      <th className="px-3 py-2">Normalized Value</th>
                      <th className="px-3 py-2">Source &amp; Snippet</th>
                      <th className="px-3 py-2">Result &amp; Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {displayQuestions.map(({ qId, qDef, qa }) => {
                      const isMandatory =
                        qDef?.type === 'mandatory' ||
                        /^mandatory\b/i.test((qDef?.rule || '').trim()) ||
                        qId === 'Q1' ||
                        qId === 'Q2' ||
                        qId === 'Q3';
                      return (
                        <tr key={qa.answerId} className="hover:bg-slate-50/70">
                          <td className="px-3 py-2.5 align-top font-mono font-semibold text-slate-900 whitespace-nowrap">
                            {qId}
                            {isMandatory && (
                              <span className="block text-[10px] font-normal text-red-700">
                                mandatory
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 align-top text-slate-800 max-w-[210px]">
                            {qDef?.question || qId}
                          </td>
                          <td className="px-3 py-2.5 align-top text-slate-600 max-w-[190px]">
                            {qDef?.rule || '—'}
                          </td>
                          <td className="px-3 py-2.5 align-top text-slate-900 max-w-[200px]">
                            {qa.answerText || '—'}
                          </td>
                          <td className="px-3 py-2.5 align-top font-mono text-slate-800 whitespace-nowrap">
                            {qa.normalizedValue || '—'}
                          </td>
                          <td className="px-3 py-2.5 align-top max-w-[230px]">
                            <div className="text-[11px] font-medium text-slate-700 whitespace-nowrap">
                              {qa.source}
                            </div>
                            {qa.sourceSnippet && (
                              <div className="text-[11px] text-slate-500 font-mono mt-0.5 break-words">
                                &ldquo;{qa.sourceSnippet}&rdquo;
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2.5 align-top">
                            <AnswerResultChip
                              result={qa.result}
                              source={qa.source}
                            />
                            {qa.reason && (
                              <div className="text-[11px] text-slate-600 mt-1 max-w-[230px]">
                                {qa.reason}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* 2. Extracted Line Items Table */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-700 uppercase tracking-wider">
                Extracted Items ({matchedItems.length})
              </h3>
              <span className="text-[11px] text-slate-500">
                Click any row to inspect exact source snippet &amp; attachment proof
              </span>
            </div>

            {matchedItems.length === 0 ? (
              <p className="text-xs text-slate-500 border border-dashed border-slate-300 rounded px-3.5 py-3">
                No price items matched to RFx lines. Check Unmatched items or Terms below.
              </p>
            ) : (
              <div className="overflow-x-auto border border-slate-200 rounded-md">
                <table className="min-w-full border-collapse text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600 uppercase tracking-wider">
                    <tr>
                      <th className="px-3 py-2">RFx Line</th>
                      <th className="px-3 py-2">Vendor Text</th>
                      <th className="px-3 py-2">Raw Price</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2">Confidence</th>
                      <th className="px-3 py-2">Flags</th>
                    </tr>
                  </thead>
                  <tbody>{matchedItems.map(renderQuoteRow)}</tbody>
                </table>
              </div>
            )}
          </div>

          {/* 2. Unmatched Items */}
          {unmatchedItems.length > 0 && (
            <div className="space-y-2.5">
              <h3 className="text-xs font-semibold text-slate-700 uppercase tracking-wider">
                Unmatched Items ({unmatchedItems.length})
              </h3>
              <div className="overflow-x-auto border border-amber-200 rounded-md">
                <table className="min-w-full border-collapse text-left">
                  <thead className="bg-amber-50/70 border-b border-amber-200 text-[11px] font-semibold text-amber-900 uppercase tracking-wider">
                    <tr>
                      <th className="px-3 py-2">RFx Line</th>
                      <th className="px-3 py-2">Vendor Text</th>
                      <th className="px-3 py-2">Raw Price</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2">Confidence</th>
                      <th className="px-3 py-2">Flags</th>
                    </tr>
                  </thead>
                  <tbody>{unmatchedItems.map(renderQuoteRow)}</tbody>
                </table>
              </div>
            </div>
          )}

          {/* Row Source Proof Drawer (+ side-by-side Image/PDF viewer) */}
          {selectedQuote && (
            <div className="border border-blue-200 bg-blue-50/30 rounded-md overflow-hidden">
              <div className="px-4 py-2.5 bg-blue-50 border-b border-blue-200 flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-blue-950">
                  Source Proof — {selectedQuote.vendorItemText}
                  {selectedQuote.rfxLine !== null
                    ? ` (RFx Line ${selectedQuote.rfxLine})`
                    : ' (Unmatched)'}
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedQuoteId(null)}
                  className="p-1 text-slate-500 hover:text-slate-900 rounded"
                  aria-label="Close source proof"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <div
                className={`p-4 grid gap-4 ${
                  selectedAttachment &&
                  (selectedAttachment.kind === 'pdf' ||
                    selectedAttachment.kind === 'image')
                    ? 'grid-cols-1 lg:grid-cols-2'
                    : 'grid-cols-1'
                }`}
              >
                <div className="space-y-3 text-xs">
                  <div>
                    <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                      Source Location
                    </div>
                    <div className="font-mono text-slate-900 mt-0.5">
                      {selectedQuote.sourceLocation || '—'}
                    </div>
                  </div>

                  <div>
                    <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                      Exact Source Snippet
                    </div>
                    <pre className="mt-1 p-2.5 bg-white border border-slate-200 rounded font-mono text-[11px] whitespace-pre-wrap text-slate-800">
                      {selectedQuote.sourceSnippet || '—'}
                    </pre>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="p-2.5 bg-white border border-slate-200 rounded">
                      <div className="text-[11px] font-semibold text-slate-500">
                        Extraction ({selectedQuote.extractionConfidence})
                      </div>
                      <p className="text-slate-700 mt-0.5">
                        {selectedQuote.extractionReason || '—'}
                      </p>
                    </div>
                    <div className="p-2.5 bg-white border border-slate-200 rounded">
                      <div className="text-[11px] font-semibold text-slate-500">
                        Line Match ({selectedQuote.matchConfidence})
                      </div>
                      <p className="text-slate-700 mt-0.5">
                        {selectedQuote.matchReason || '—'}
                      </p>
                    </div>
                  </div>

                  {(selectedQuote.visualIssues ||
                    selectedQuote.offeredSpec ||
                    selectedQuote.supersedesNote) && (
                    <div className="p-2.5 bg-amber-50 border border-amber-200 rounded space-y-1 text-amber-950">
                      {selectedQuote.visualIssues && (
                        <div>
                          <span className="font-semibold">Visual issue:</span>{' '}
                          {selectedQuote.visualIssues}
                        </div>
                      )}
                      {selectedQuote.offeredSpec && (
                        <div>
                          <span className="font-semibold">Offered spec:</span>{' '}
                          {selectedQuote.offeredSpec}
                        </div>
                      )}
                      {selectedQuote.supersedesNote && (
                        <div>
                          <span className="font-semibold">Revision note:</span>{' '}
                          {selectedQuote.supersedesNote}
                        </div>
                      )}
                    </div>
                  )}

                  {selectedQuote.ruleReference && (
                    <div className="p-2.5 bg-blue-50 border border-blue-200 rounded text-blue-950">
                      <span className="font-semibold">Rate rule:</span>{' '}
                      {selectedQuote.ruleReference.appliesTo} —{' '}
                      {selectedQuote.ruleReference.currency}{' '}
                      {selectedQuote.ruleReference.rate ?? 'N/A'}{' '}
                      ({selectedQuote.ruleReference.basis})
                    </div>
                  )}
                </div>

                {selectedAttachment &&
                  (selectedAttachment.kind === 'pdf' ||
                    selectedAttachment.kind === 'image') && (
                    <div className="min-w-0">
                      <AttachmentPreview
                        attachment={selectedAttachment}
                        compact
                      />
                    </div>
                  )}
              </div>
            </div>
          )}

          {/* 3. RFx Lines Not Quoted */}
          {notQuotedItems.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-700 uppercase tracking-wider">
                RFx Lines Not Quoted ({notQuotedItems.length})
              </h3>
              <div className="border border-slate-200 rounded-md divide-y divide-slate-100 bg-slate-50/50">
                {notQuotedItems.map((nq) => {
                  const li =
                    nq.rfxLine !== null ? rfxLineMap.get(nq.rfxLine) : undefined;
                  return (
                    <div
                      key={nq.quoteValueId}
                      className="px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div>
                        <span className="font-mono font-semibold text-slate-800">
                          Line {nq.rfxLine}
                        </span>
                        {li && (
                          <span className="text-slate-600 ml-2">
                            {li.itemCode} · {li.description} ({li.size})
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] text-slate-500 italic">
                        {nq.sourceSnippet}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 4. Commercial Terms Card */}
          {vendorTerms && (
            <div className="border border-slate-200 rounded-md overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-800 uppercase tracking-wider">
                  Extracted Commercial Terms
                </h3>
                {vendorTerms.currency?.value && (
                  <span className="font-mono text-xs font-semibold text-slate-700">
                    Currency: {vendorTerms.currency.value}
                  </span>
                )}
              </div>

              <div className="p-4 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                {[
                  { label: 'Currency', field: vendorTerms.currency },
                  { label: 'GST Basis', field: vendorTerms.gstBasis },
                  { label: 'Payment Terms', field: vendorTerms.paymentTerms },
                  { label: 'Validity', field: vendorTerms.validityUntil },
                  { label: 'Lead Time', field: vendorTerms.leadTime },
                  { label: 'Quotation Date', field: vendorTerms.quotationDate },
                  { label: 'MOQ', field: vendorTerms.moq },
                  {
                    label: 'Price Variation',
                    field: vendorTerms.priceVariationClause,
                  },
                ]
                  .filter((item) => item.field && item.field.value)
                  .map((item) => (
                    <div
                      key={item.label}
                      className="p-2.5 border border-slate-200 rounded bg-white"
                    >
                      <div className="text-[11px] font-semibold text-slate-500">
                        {item.label}
                      </div>
                      <div className="font-medium text-slate-900 mt-0.5">
                        {item.field?.value}
                      </div>
                      {item.field?.sourceSnippet && (
                        <div className="text-[11px] text-slate-500 font-mono mt-1 border-t border-slate-100 pt-1">
                          &ldquo;{item.field.sourceSnippet}&rdquo;
                        </div>
                      )}
                    </div>
                  ))}

                {vendorTerms.freight && (
                  <div className="p-2.5 border border-slate-200 rounded bg-white">
                    <div className="text-[11px] font-semibold text-slate-500">
                      Freight
                    </div>
                    <div className="font-medium text-slate-900 mt-0.5">
                      {vendorTerms.freight.basis.replace(/_/g, ' ')}
                      {vendorTerms.freight.value !== null
                        ? ` (${vendorTerms.freight.value})`
                        : ''}
                    </div>
                    {vendorTerms.freight.sourceSnippet && (
                      <div className="text-[11px] text-slate-500 font-mono mt-1 border-t border-slate-100 pt-1">
                        &ldquo;{vendorTerms.freight.sourceSnippet}&rdquo;
                      </div>
                    )}
                  </div>
                )}

                {vendorTerms.fxRateUsed && vendorTerms.fxRateUsed.rate !== null && (
                  <div className="p-2.5 border border-slate-200 rounded bg-white">
                    <div className="text-[11px] font-semibold text-slate-500">
                      Stated FX Rate
                    </div>
                    <div className="font-medium text-slate-900 mt-0.5 font-mono">
                      {vendorTerms.fxRateUsed.rate}
                      {vendorTerms.fxRateUsed.date
                        ? ` (${vendorTerms.fxRateUsed.date})`
                        : ''}
                    </div>
                    {vendorTerms.fxRateUsed.sourceSnippet && (
                      <div className="text-[11px] text-slate-500 font-mono mt-1 border-t border-slate-100 pt-1">
                        &ldquo;{vendorTerms.fxRateUsed.sourceSnippet}&rdquo;
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Discounts, One-time charges, Rate rules, Spec deviations */}
              {((vendorTerms.discounts?.length || 0) > 0 ||
                (vendorTerms.oneTimeCharges?.length || 0) > 0 ||
                (vendorTerms.rateRules?.length || 0) > 0 ||
                (vendorTerms.specDeviations?.length || 0) > 0 ||
                vendorTerms.otherNotes?.value) && (
                <div className="px-4 pb-4 space-y-2.5 text-xs">
                  {vendorTerms.discounts && vendorTerms.discounts.length > 0 && (
                    <div className="p-2.5 bg-slate-50 border border-slate-200 rounded">
                      <div className="font-semibold text-slate-700 mb-1">
                        Discounts
                      </div>
                      <ul className="space-y-1">
                        {vendorTerms.discounts.map((d, i) => (
                          <li key={i} className="text-slate-800">
                            <span className="font-mono font-semibold">
                              {d.percent}%
                            </span>{' '}
                            — {d.description}
                            {d.conditional && d.condition
                              ? ` (Condition: ${d.condition})`
                              : ''}
                            {d.sourceSnippet && (
                              <span className="text-slate-500 font-mono ml-1.5">
                                [{d.sourceSnippet}]
                              </span>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {vendorTerms.oneTimeCharges &&
                    vendorTerms.oneTimeCharges.length > 0 && (
                      <div className="p-2.5 bg-slate-50 border border-slate-200 rounded">
                        <div className="font-semibold text-slate-700 mb-1">
                          One-Time Charges (Plates / Dies / Tooling)
                        </div>
                        <ul className="space-y-1">
                          {vendorTerms.oneTimeCharges.map((c, i) => (
                            <li key={i} className="text-slate-800">
                              <span className="font-mono font-semibold">
                                {c.amount}
                              </span>{' '}
                              — {c.description}
                              {c.rfxLines?.length > 0
                                ? ` (Lines: ${c.rfxLines.join(', ')})`
                                : ''}
                              {c.sourceSnippet && (
                                <span className="text-slate-500 font-mono ml-1.5">
                                  [{c.sourceSnippet}]
                                </span>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                  {vendorTerms.rateRules && vendorTerms.rateRules.length > 0 && (
                    <div className="p-2.5 bg-blue-50/70 border border-blue-200 rounded">
                      <div className="font-semibold text-blue-900 mb-1">
                        Pricing Rules Detected
                      </div>
                      <ul className="space-y-1">
                        {vendorTerms.rateRules.map((rr, i) => (
                          <li key={i} className="text-blue-950">
                            <span className="font-medium">{rr.appliesTo}:</span>{' '}
                            {rr.rate !== null
                              ? `${rr.currency} ${rr.rate} ${rr.basis}`
                              : rr.basis}{' '}
                            <span className="text-blue-700 font-mono">
                              [{rr.source}]
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {vendorTerms.specDeviations &&
                    vendorTerms.specDeviations.length > 0 && (
                      <div className="p-2.5 bg-amber-50 border border-amber-200 rounded">
                        <div className="font-semibold text-amber-900 mb-1">
                          Specification Deviations
                        </div>
                        <ul className="space-y-1">
                          {vendorTerms.specDeviations.map((sd, i) => (
                            <li key={i} className="text-amber-950">
                              {sd.rfxLine !== null
                                ? `Line ${sd.rfxLine}: `
                                : ''}
                              {sd.description}
                              {sd.sourceSnippet && (
                                <span className="text-amber-700 font-mono ml-1.5">
                                  [{sd.sourceSnippet}]
                                </span>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                  {vendorTerms.otherNotes?.value && (
                    <div className="p-2.5 bg-slate-50 border border-slate-200 rounded text-slate-700">
                      <span className="font-semibold">Other notes:</span>{' '}
                      {vendorTerms.otherNotes.value}
                      {vendorTerms.otherNotes.sourceSnippet && (
                        <span className="text-slate-500 font-mono ml-1.5">
                          [{vendorTerms.otherNotes.sourceSnippet}]
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

        </>
      )}
    </div>
  );
}
