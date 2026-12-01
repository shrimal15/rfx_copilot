import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Loader2,
  Mail,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  AttachmentDoc,
  DocumentRecordDoc,
  QuestionnaireAnswerDoc,
  QuoteValueDoc,
  ResponseDoc,
  RfxDoc,
  VendorDoc,
  VendorTermsDoc,
} from '../types/rfx';
import {
  formatIstDateTime,
  formatIstDateTimeClean,
  formatLateBadgeText,
  formatSubmissionTiming,
} from '../utils/formatters';
import {
  clearAllWorkspaceAttachments,
  clearResponseAttachments,
  clearSingleAttachment,
  deleteSingleResponse,
  saveVendorEmailResponse,
  updateResponseReceivedAt,
} from '../services/firestoreService';
import { AddEmailModal } from './AddEmailModal';
import { AttachmentPreview } from './AttachmentPreview';
import { QualityGateBadge } from './QualityGateBadge';
import { ResponseExtractionPanel } from './ResponseExtractionPanel';

interface InboxPageProps {
  ownerUid: string;
  rfx: RfxDoc | null;
  vendors: VendorDoc[];
  responses: ResponseDoc[];
  attachments: AttachmentDoc[];
  quoteValues: QuoteValueDoc[];
  vendorTerms: VendorTermsDoc[];
  questionnaireAnswers: QuestionnaireAnswerDoc[];
  documents: DocumentRecordDoc[];
}

export function InboxPage({
  ownerUid,
  rfx,
  vendors,
  responses,
  attachments,
  quoteValues,
  vendorTerms,
  questionnaireAnswers,
  documents,
}: InboxPageProps) {
  const [selectedVendorId, setSelectedVendorId] = useState<string | null>(null);
  const [selectedResponseId, setSelectedResponseId] = useState<string | null>(
    null
  );
  const [modalVendor, setModalVendor] = useState<VendorDoc | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [confirmClearResponse, setConfirmClearResponse] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [startingResponseId, setStartingResponseId] = useState<string | null>(
    null
  );
  const [statusNotice, setStatusNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [editingReceivedResponseId, setEditingReceivedResponseId] = useState<string | null>(null);
  const [editingReceivedValue, setEditingReceivedValue] = useState('');
  const [savingReceived, setSavingReceived] = useState(false);

  const responsesByVendor = useMemo(() => {
    const map = new Map<string, ResponseDoc[]>();
    for (const r of responses) {
      const list = map.get(r.vendorId) || [];
      list.push(r);
      map.set(r.vendorId, list);
    }
    return map;
  }, [responses]);

  const attachmentsByResponse = useMemo(() => {
    const map = new Map<string, AttachmentDoc[]>();
    for (const a of attachments) {
      const list = map.get(a.responseId) || [];
      list.push(a);
      map.set(a.responseId, list);
    }
    return map;
  }, [attachments]);

  const termsByVendor = useMemo(() => {
    const map = new Map<string, VendorTermsDoc>();
    for (const t of vendorTerms) {
      map.set(t.vendorId, t);
    }
    return map;
  }, [vendorTerms]);

  const activeVendor = useMemo(() => {
    if (vendors.length === 0) return null;
    return (
      vendors.find((v) => v.vendorId === selectedVendorId) || vendors[0]
    );
  }, [vendors, selectedVendorId]);

  const activeVendorResponses = useMemo(() => {
    if (!activeVendor) return [];
    return responsesByVendor.get(activeVendor.vendorId) || [];
  }, [activeVendor, responsesByVendor]);

  const activeResponse = useMemo(() => {
    if (activeVendorResponses.length === 0) return null;
    return (
      activeVendorResponses.find((r) => r.responseId === selectedResponseId) ||
      activeVendorResponses[0]
    );
  }, [activeVendorResponses, selectedResponseId]);

  const activeAttachments = useMemo(() => {
    if (!activeResponse) return [];
    return attachmentsByResponse.get(activeResponse.responseId) || [];
  }, [activeResponse, attachmentsByResponse]);

  const activeVendorTerms = activeVendor
    ? termsByVendor.get(activeVendor.vendorId)
    : undefined;

  if (!rfx) {
    return (
      <div className="bg-white border border-slate-200 rounded-md p-8 text-center">
        <h2 className="text-sm font-semibold text-slate-900">
          Import an RFx first
        </h2>
        <p className="text-xs text-slate-500 mt-1">
          The vendor inbox populates automatically from the invited vendors in your active RFx.
        </p>
      </div>
    );
  }

  const handleSaveReceivedAt = async (
    targetResponse: ResponseDoc,
    newValue: string
  ) => {
    if (!rfx) return;
    setSavingReceived(true);
    setStatusNotice(null);
    try {
      const result = await updateResponseReceivedAt(
        ownerUid,
        targetResponse,
        newValue,
        rfx.deadline
      );
      setStatusNotice({
        type: 'success',
        text: `Updated received time to "${result.receivedAtIso ? formatIstDateTimeClean(result.receivedAtIso) : 'Unknown'}" (${result.isLate ? 'LATE' : 'On time'}).`,
      });
      setEditingReceivedResponseId(null);
      setEditingReceivedValue('');
    } catch (err) {
      setStatusNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to update received time.',
      });
    } finally {
      setSavingReceived(false);
    }
  };

  const handleProcessWithAi = async (
    targetResponse: ResponseDoc,
    targetVendor: VendorDoc
  ) => {
    const respId = targetResponse.responseId;
    setStartingResponseId(respId);
    setStatusNotice(null);

    try {
      const res = await fetch('/api/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ responseId: respId }),
      });

      const contentType = res.headers.get('content-type') || '';
      const rawText = await res.text();

      if (!contentType.toLowerCase().includes('application/json')) {
        throw new Error(
          `Server error ${res.status}: ${rawText.slice(0, 300) || '(empty response)'}`
        );
      }

      let data: {
        ok?: boolean;
        alreadyRunning?: boolean;
        filesTotal?: number;
        error?: string;
        message?: string;
        step?: string;
      };
      try {
        data = JSON.parse(rawText);
      } catch {
        throw new Error(
          `Server error ${res.status}: invalid JSON (${rawText.slice(0, 300)})`
        );
      }

      if (!res.ok || data.error || data.ok === false) {
        const baseMsg =
          data.error || data.message || `Server error ${res.status}`;
        throw new Error(data.step ? `${baseMsg} (${data.step})` : baseMsg);
      }

      setStatusNotice({
        type: 'success',
        text: data.alreadyRunning
          ? `AI extraction is already running for ${targetVendor.name}. Live progress is shown below.`
          : `Started background AI extraction for ${targetVendor.name} (${
              data.filesTotal ?? 0
            } item${data.filesTotal === 1 ? '' : 's'}). Live progress updates below.`,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Failed to start AI extraction.';
      setStatusNotice({
        type: 'error',
        text: `Extraction failed to start for ${targetVendor.name}: ${msg}`,
      });
    } finally {
      setStartingResponseId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">
            Vendor Inbox
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Log vendor quotation emails and attachments for {rfx.rfxId} · Deadline{' '}
            <span className="font-mono">{formatIstDateTime(rfx.deadline)}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="text-xs text-slate-600 font-mono tabular-nums">
            {responses.length} response{responses.length === 1 ? '' : 's'} ·{' '}
            {attachments.length} attachment{attachments.length === 1 ? '' : 's'}
          </div>

          {attachments.length > 0 && !confirmClearAll && (
            <button
              type="button"
              onClick={() => setConfirmClearAll(true)}
              disabled={busyAction !== null}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear all attached files
            </button>
          )}

          {attachments.length > 0 && confirmClearAll && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={async () => {
                  setBusyAction('all');
                  setStatusNotice(null);
                  try {
                    const count = await clearAllWorkspaceAttachments(ownerUid);
                    setStatusNotice({
                      type: 'success',
                      text: `Cleared ${count} attached file${count === 1 ? '' : 's'} across all inbox responses.`,
                    });
                    setConfirmClearAll(false);
                    setConfirmClearResponse(false);
                  } catch (err) {
                    setStatusNotice({
                      type: 'error',
                      text:
                        err instanceof Error
                          ? err.message
                          : 'Failed to clear attached files.',
                    });
                  } finally {
                    setBusyAction(null);
                  }
                }}
                className="px-2.5 py-1 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                {busyAction === 'all'
                  ? 'Clearing...'
                  : `Confirm clear (${attachments.length})`}
              </button>
              <button
                type="button"
                onClick={() => setConfirmClearAll(false)}
                disabled={busyAction !== null}
                className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      {statusNotice && (
        <div
          className={`px-4 py-2.5 text-xs rounded border ${
            statusNotice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          {statusNotice.text}
        </div>
      )}

      {/* Vendor Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
        {vendors.map((v) => {
          const vResponses = responsesByVendor.get(v.vendorId) || [];
          const latest = vResponses[0] || null;
          const totalAtts = vResponses.reduce(
            (sum, r) => sum + (r.attachmentIds?.length || 0),
            0
          );
          const vTerms = termsByVendor.get(v.vendorId);
          const hasMissing = (vTerms?.missingAttachments?.length || 0) > 0;
          const isSelected = activeVendor?.vendorId === v.vendorId;

          return (
            <div
              key={v.vendorId}
              onClick={() => {
                setSelectedVendorId(v.vendorId);
                setSelectedResponseId(vResponses[0]?.responseId ?? null);
                setConfirmClearResponse(false);
              }}
              className={`bg-white border rounded-md p-3.5 cursor-pointer transition-colors ${
                isSelected
                  ? 'border-blue-700 ring-1 ring-blue-700/20'
                  : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <h3 className="text-sm font-semibold text-slate-900 break-words">
                    {v.name}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5 truncate">
                    {v.vendorId} · {v.city || 'City N/A'}
                  </p>
                </div>
                <span
                  className={`px-2 py-0.5 text-[11px] font-medium rounded whitespace-nowrap shrink-0 ${
                    latest?.status === 'Failed'
                      ? 'bg-red-100 text-red-800'
                      : latest?.status === 'Processing'
                        ? 'bg-blue-100 text-blue-800'
                        : v.status === 'Processed'
                          ? 'bg-blue-50 text-blue-800'
                          : v.status === 'Received'
                            ? 'bg-emerald-50 text-emerald-800'
                            : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {latest?.status === 'Failed'
                    ? 'Failed'
                    : latest?.status === 'Processing'
                      ? 'Processing'
                      : v.status}
                </span>
              </div>

              {(() => {
                const timing = latest
                  ? formatSubmissionTiming(latest.receivedAt, rfx.deadline)
                  : null;
                const showLate = Boolean(
                  timing?.status === 'late' || (latest?.isLate && timing?.status !== 'on_time')
                );
                const isTimeUnknown = latest && !latest.receivedAt;
                const gate = vTerms?.questionnaireGate ?? null;
                const isProcessed =
                  v.status === 'Processed' ||
                  latest?.status === 'Processed' ||
                  Boolean(gate);

                const hasBadges = showLate || isTimeUnknown || isProcessed || hasMissing;
                if (!hasBadges) return null;

                return (
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    {showLate && (
                      <span className="inline-block max-w-full px-2 py-0.5 text-[11px] font-semibold bg-red-100 text-red-800 rounded break-words">
                        {timing?.badgeText || 'LATE'}
                      </span>
                    )}
                    {isTimeUnknown && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold bg-amber-100 text-amber-800 rounded whitespace-nowrap">
                        <AlertTriangle className="w-3 h-3 text-amber-700 shrink-0" />
                        Time unknown
                      </span>
                    )}
                    {isProcessed && (
                      <QualityGateBadge
                        status={gate?.status ?? 'UNVERIFIED'}
                        reasons={
                          gate?.reasons && gate.reasons.length > 0
                            ? gate.reasons
                            : ['No questionnaire responses or supporting certificates provided']
                        }
                        size="sm"
                      />
                    )}
                    {hasMissing && (
                      <span
                        className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium bg-amber-50 text-amber-800 border border-amber-200 rounded max-w-full"
                        title={vTerms?.missingAttachments.join('\n')}
                      >
                        <AlertTriangle className="w-3 h-3 text-amber-700 shrink-0" />
                        <span className="truncate max-w-[200px]">
                          {vTerms?.missingAttachments[0]}
                        </span>
                        {(vTerms?.missingAttachments.length || 0) > 1 && (
                          <span className="text-[10px] text-amber-700 font-bold shrink-0">
                            +{ (vTerms?.missingAttachments.length || 0) - 1 }
                          </span>
                        )}
                      </span>
                    )}
                  </div>
                );
              })()}

              <div className="mt-3 pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="text-slate-500 font-mono tabular-nums min-w-0">
                  {latest ? (
                    <span>
                      {latest.receivedAt ? formatIstDateTime(latest.receivedAt) : <span className="text-amber-700">Time unknown</span>} · {totalAtts}{' '}
                      <Paperclip className="inline w-3 h-3 -mt-0.5" />
                    </span>
                  ) : (
                    <span>No email logged</span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setModalVendor(v);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded whitespace-nowrap shrink-0 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add received email
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Selected Vendor Response Detail */}
      {activeVendor && (
        <section className="bg-white border border-slate-200 rounded-md overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-slate-50">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                {activeVendor.name}
              </h2>
              <p className="text-xs text-slate-500">
                {activeVendor.vendorId} · {activeVendor.city || 'Location N/A'} ·{' '}
                {activeVendorResponses.length} logged response
                {activeVendorResponses.length === 1 ? '' : 's'}
              </p>
            </div>

            <div className="flex items-center gap-2">
              {activeResponse && (
                <button
                  type="button"
                  disabled={
                    startingResponseId !== null ||
                    activeResponse.status === 'Processing'
                  }
                  onClick={() =>
                    handleProcessWithAi(activeResponse, activeVendor)
                  }
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap shrink-0 transition-colors disabled:opacity-60 ${
                    activeResponse.status === 'Failed'
                      ? 'bg-red-700 hover:bg-red-800 text-white'
                      : activeResponse.status === 'Processed'
                        ? 'bg-white border border-slate-300 text-slate-800 hover:bg-slate-50'
                        : 'bg-blue-700 hover:bg-blue-800 text-white'
                  }`}
                >
                  {startingResponseId === activeResponse.responseId ||
                  activeResponse.status === 'Processing' ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      {typeof activeResponse.filesTotal === 'number' &&
                      activeResponse.filesTotal > 0
                        ? `Processing (${activeResponse.filesDone ?? 0}/${activeResponse.filesTotal})...`
                        : 'Processing...'}
                    </>
                  ) : activeResponse.status === 'Processed' ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5" />
                      Re-process with AI
                    </>
                  ) : activeResponse.status === 'Failed' ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5" />
                      Retry AI extraction
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5" />
                      Process with AI
                    </>
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={() => setModalVendor(activeVendor)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                Add received email
              </button>
            </div>
          </div>

          {activeVendorTerms &&
            activeVendorTerms.missingAttachments.length > 0 && (
              <div className="px-4 py-3 bg-amber-50 border-b border-amber-200 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div className="text-xs text-amber-900">
                  <p className="font-semibold">
                    Missing attachment flagged in vendor terms
                  </p>
                  <ul className="mt-1 list-disc list-inside space-y-0.5">
                    {activeVendorTerms.missingAttachments.map((msg, i) => (
                      <li key={i}>{msg}</li>
                    ))}
                  </ul>
                </div>
              </div>
            )}

          {activeVendorResponses.length > 1 && (
            <div className="px-4 py-2 border-b border-slate-200 flex items-center gap-2 overflow-x-auto bg-white">
              {activeVendorResponses.map((r, idx) => (
                <button
                  key={r.responseId}
                  type="button"
                  onClick={() => {
                    setSelectedResponseId(r.responseId);
                    setConfirmClearResponse(false);
                  }}
                  className={`px-3 py-1 text-xs font-medium rounded border whitespace-nowrap shrink-0 ${
                    activeResponse?.responseId === r.responseId
                      ? 'bg-blue-700 text-white border-blue-700'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  Email #{activeVendorResponses.length - idx} ·{' '}
                  {r.receivedAt ? formatIstDateTime(r.receivedAt) : 'Time unknown'}
                </button>
              ))}
            </div>
          )}

          {!activeResponse ? (
            <div className="p-8 text-center">
              <Mail className="w-6 h-6 text-slate-400 mx-auto" />
              <p className="text-sm font-medium text-slate-800 mt-2">
                No email received yet from {activeVendor.name}
              </p>
              <p className="text-xs text-slate-500 mt-1">
                Click &ldquo;Add received email&rdquo; to paste a vendor email and upload their quotation files.
              </p>
            </div>
          ) : (
            <div className="p-4 space-y-4">
              {/* Submission Timing & Deadline Banner */}
              {(() => {
                const timing = formatSubmissionTiming(
                  activeResponse.receivedAt,
                  rfx.deadline
                );
                const isEditing =
                  editingReceivedResponseId === activeResponse.responseId;

                return (
                  <div
                    className={`rounded-md border p-3 text-xs ${
                      timing.status === 'unknown'
                        ? 'bg-amber-50 border-amber-200 text-amber-900'
                        : timing.status === 'late'
                          ? 'bg-red-50 border-red-200 text-red-900'
                          : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    }`}
                  >
                    {isEditing ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">
                          Set received date & time (IST):
                        </span>
                        <input
                          type="text"
                          value={editingReceivedValue}
                          onChange={(e) => setEditingReceivedValue(e.target.value)}
                          placeholder="e.g. Tue, 10 Nov 2026 16:42 +0530 or YYYY-MM-DDTHH:mm"
                          className="px-2.5 py-1 text-xs font-mono bg-white border border-slate-300 rounded focus:outline-none focus:ring-1 focus:ring-blue-600 min-w-[280px]"
                        />
                        <button
                          type="button"
                          disabled={savingReceived}
                          onClick={() =>
                            handleSaveReceivedAt(
                              activeResponse,
                              editingReceivedValue
                            )
                          }
                          className="inline-flex items-center gap-1 px-3 py-1 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded disabled:opacity-50"
                        >
                          {savingReceived ? 'Saving...' : 'Save'}
                        </button>
                        <button
                          type="button"
                          disabled={savingReceived}
                          onClick={() => {
                            setEditingReceivedResponseId(null);
                            setEditingReceivedValue('');
                          }}
                          className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          {timing.status === 'unknown' ? (
                            <span className="inline-flex items-center gap-1.5 font-medium">
                              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                              <span>
                                <strong>Received time unknown — please set</strong> · Deadline:{' '}
                                {timing.deadlineText}
                              </span>
                            </span>
                          ) : (
                            <span className="font-medium">
                              {timing.fullDetailText}
                            </span>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            setEditingReceivedResponseId(activeResponse.responseId);
                            setEditingReceivedValue(
                              activeResponse.receivedAt
                                ? formatIstDateTimeClean(activeResponse.receivedAt)
                                : ''
                            );
                          }}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 hover:text-blue-900 bg-white/90 hover:bg-white border border-slate-300 px-2 py-0.5 rounded shadow-xs"
                          title="Edit received date & time"
                        >
                          <Pencil className="w-3 h-3" />
                          {timing.status === 'unknown'
                            ? 'Set date & time'
                            : 'Edit'}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Email Headers */}
              <div className="border border-slate-200 rounded p-3.5 bg-slate-50/70">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <dl className="space-y-1.5 text-xs">
                    <div className="flex items-center gap-2">
                      <dt className="w-16 text-slate-500 shrink-0">From</dt>
                      <dd className="font-mono text-slate-900">
                        {activeResponse.fromAddress}
                      </dd>
                    </div>
                    <div className="flex items-center gap-2">
                      <dt className="w-16 text-slate-500 shrink-0">Date</dt>
                      <dd className="font-mono text-slate-900 flex flex-wrap items-center gap-2">
                        {activeResponse.receivedAt ? (
                          formatIstDateTime(activeResponse.receivedAt)
                        ) : (
                          <span className="text-amber-700 font-sans font-semibold">
                            Received time unknown
                          </span>
                        )}
                        {(() => {
                          const timing = formatSubmissionTiming(
                            activeResponse.receivedAt,
                            rfx.deadline
                          );
                          if (timing.status === 'late') {
                            return (
                              <span className="px-1.5 py-0.5 text-[11px] font-semibold font-sans bg-red-100 text-red-800 rounded whitespace-nowrap">
                                {timing.badgeText || 'LATE'}
                              </span>
                            );
                          }
                          if (timing.status === 'on_time') {
                            return (
                              <span className="px-1.5 py-0.5 text-[11px] font-semibold font-sans bg-emerald-100 text-emerald-800 rounded whitespace-nowrap">
                                {timing.badgeText}
                              </span>
                            );
                          }
                          return null;
                        })()}
                      </dd>
                    </div>
                    <div className="flex items-center gap-2">
                      <dt className="w-16 text-slate-500 shrink-0">Subject</dt>
                      <dd className="font-semibold text-slate-900">
                        {activeResponse.subject}
                      </dd>
                    </div>
                  </dl>

                  <button
                    type="button"
                    onClick={() => deleteSingleResponse(ownerUid, activeResponse)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-slate-600 hover:text-red-700 border border-slate-200 rounded bg-white hover:bg-red-50 transition-colors"
                    title="Delete this logged response"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete
                  </button>
                </div>

                <div className="mt-3 pt-3 border-t border-slate-200">
                  <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-800">
                    {activeResponse.emailBody}
                  </pre>
                </div>
              </div>

              {/* Attachment Previews */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-slate-700 uppercase tracking-wider">
                    Attachments ({activeAttachments.length})
                  </h3>
                  {activeAttachments.length > 0 && !confirmClearResponse && (
                    <button
                      type="button"
                      onClick={() => setConfirmClearResponse(true)}
                      disabled={busyAction !== null}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded whitespace-nowrap shrink-0 disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Clear attached files
                    </button>
                  )}
                  {activeAttachments.length > 0 && confirmClearResponse && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={async () => {
                          setBusyAction('response');
                          setStatusNotice(null);
                          try {
                            const count = await clearResponseAttachments(
                              ownerUid,
                              activeResponse
                            );
                            setStatusNotice({
                              type: 'success',
                              text: `Cleared ${count} attached file${count === 1 ? '' : 's'} from this email response.`,
                            });
                            setConfirmClearResponse(false);
                          } catch (err) {
                            setStatusNotice({
                              type: 'error',
                              text:
                                err instanceof Error
                                  ? err.message
                                  : 'Failed to clear attached files.',
                            });
                          } finally {
                            setBusyAction(null);
                          }
                        }}
                        className="px-2.5 py-1 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded whitespace-nowrap shrink-0 disabled:opacity-50"
                      >
                        {busyAction === 'response'
                          ? 'Clearing...'
                          : `Confirm clear (${activeAttachments.length})`}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearResponse(false)}
                        disabled={busyAction !== null}
                        className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded whitespace-nowrap shrink-0"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
                {activeAttachments.length === 0 ? (
                  <p className="text-xs text-slate-500 border border-dashed border-slate-300 rounded px-3.5 py-3">
                    No attachments uploaded with this email.
                  </p>
                ) : (
                  <div className="space-y-4">
                    {activeAttachments.map((att) => (
                      <AttachmentPreview
                        key={att.attachmentId}
                        attachment={att}
                        removing={busyAction === att.attachmentId}
                        onRemove={async () => {
                          setBusyAction(att.attachmentId);
                          setStatusNotice(null);
                          try {
                            await clearSingleAttachment(
                              ownerUid,
                              activeResponse,
                              att
                            );
                            setStatusNotice({
                              type: 'success',
                              text: `Removed attachment "${att.fileName}".`,
                            });
                          } catch (err) {
                            setStatusNotice({
                              type: 'error',
                              text:
                                err instanceof Error
                                  ? err.message
                                  : 'Failed to remove attachment.',
                            });
                          } finally {
                            setBusyAction(null);
                          }
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>

              {/* AI Extraction Results, Progress, Terms & Compliance Gate */}
              <ResponseExtractionPanel
                rfx={rfx}
                response={activeResponse}
                attachments={activeAttachments}
                quoteValues={quoteValues}
                vendorTerms={activeVendorTerms}
                questionnaireAnswers={questionnaireAnswers}
                documents={documents}
                isRunning={startingResponseId === activeResponse.responseId}
                onRetry={() =>
                  handleProcessWithAi(activeResponse, activeVendor)
                }
              />
            </div>
          )}
        </section>
      )}

      {modalVendor && (
        <AddEmailModal
          vendor={modalVendor}
          rfx={rfx}
          onClose={() => setModalVendor(null)}
          onSave={async (payload) => {
            const respId = await saveVendorEmailResponse({
              ownerUid,
              rfxId: rfx.rfxId,
              rfxDeadline: rfx.deadline,
              vendor: modalVendor,
              ...payload,
            });
            setSelectedVendorId(modalVendor.vendorId);
            setSelectedResponseId(respId);
          }}
        />
      )}
    </div>
  );
}
