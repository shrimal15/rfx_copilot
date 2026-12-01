import React, { useMemo, useState } from 'react';
import { AlertTriangle, Paperclip, Trash2, Upload, X } from 'lucide-react';
import type { RfxDoc, VendorDoc } from '../types/rfx';
import {
  formatFileSize,
  formatIstDateTime,
  formatLateBadgeText,
  formatSubmissionTiming,
  parseDateFlexible,
  toIstDatetimeLocalValue,
} from '../utils/formatters';
import {
  detectAttachmentKind,
  detectMissingAttachments,
  isEmailLate,
  parseEmailRawText,
} from '../utils/parsers';
import {
  MAX_ATTACHMENT_BYTES,
  type NewAttachmentInput,
} from '../services/firestoreService';

interface AddEmailModalProps {
  vendor: VendorDoc;
  rfx: RfxDoc;
  onClose: () => void;
  onSave: (payload: {
    fromAddress: string;
    subject: string;
    receivedAt: string;
    isLate: boolean;
    emailBody: string;
    attachments: NewAttachmentInput[];
    missingAttachments: string[];
  }) => Promise<void>;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function AddEmailModal({
  vendor,
  rfx,
  onClose,
  onSave,
}: AddEmailModalProps) {
  const [rawPaste, setRawPaste] = useState('');
  const [fromAddress, setFromAddress] = useState(vendor.contactEmail || '');
  const [subject, setSubject] = useState(`Re: RFQ ${rfx.rfxId} – ${rfx.category}`);
  const [receivedInput, setReceivedInput] = useState('');
  const [emailBody, setEmailBody] = useState('');
  const [attachments, setAttachments] = useState<NewAttachmentInput[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const handleRawTextChange = (text: string) => {
    setRawPaste(text);
    const parsed = parseEmailRawText(text);
    if (parsed.fromAddress) setFromAddress(parsed.fromAddress);
    if (parsed.subject) setSubject(parsed.subject);
    if (parsed.receivedAtIso) {
      const d = new Date(parsed.receivedAtIso);
      if (!Number.isNaN(d.getTime())) {
        setReceivedInput(toIstDatetimeLocalValue(d));
      }
    } else if (parsed.receivedAtRaw) {
      setReceivedInput(parsed.receivedAtRaw);
    }
    setEmailBody(parsed.body);
  };

  const handleEmailBodyChange = (text: string) => {
    setEmailBody(text);
    if (!receivedInput) {
      const parsed = parseEmailRawText(text);
      if (parsed.receivedAtIso) {
        const d = new Date(parsed.receivedAtIso);
        if (!Number.isNaN(d.getTime())) {
          setReceivedInput(toIstDatetimeLocalValue(d));
        }
      } else if (parsed.receivedAtRaw) {
        setReceivedInput(parsed.receivedAtRaw);
      }
    }
  };

  const receivedIso = useMemo(() => {
    if (!receivedInput.trim()) return '';
    const d = parseDateFlexible(receivedInput.trim());
    return d ? d.toISOString() : '';
  }, [receivedInput]);

  const lateFlag = useMemo(
    () => (receivedIso ? isEmailLate(receivedIso, rfx.deadline) : false),
    [receivedIso, rfx.deadline]
  );

  const timing = useMemo(
    () => formatSubmissionTiming(receivedIso, rfx.deadline),
    [receivedIso, rfx.deadline]
  );

  const missingWarnings = useMemo(
    () => detectMissingAttachments(emailBody, subject, attachments),
    [emailBody, subject, attachments]
  );

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setFileError(null);
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    const errors: string[] = [];
    const added: NewAttachmentInput[] = [];

    for (const file of files) {
      if (file.size > MAX_ATTACHMENT_BYTES) {
        errors.push(
          `"${file.name}" (${formatFileSize(file.size)}) exceeds the 700 KB limit for Firestore documents and was rejected.`
        );
        continue;
      }
      const buffer = await file.arrayBuffer();
      const dataBase64 = arrayBufferToBase64(buffer);
      const kind = detectAttachmentKind(file.name, file.type);
      added.push({
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        sizeBytes: file.size,
        kind,
        dataBase64,
      });
    }

    if (errors.length > 0) {
      setFileError(errors.join(' '));
    }
    if (added.length > 0) {
      setAttachments((prev) => [...prev, ...added]);
    }
    e.target.value = '';
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveError(null);
    if (!fromAddress.trim() || !subject.trim()) {
      setSaveError('From address and Subject are required.');
      return;
    }
    setSaving(true);
    try {
      await onSave({
        fromAddress: fromAddress.trim(),
        subject: subject.trim(),
        receivedAt: receivedIso,
        isLate: lateFlag,
        emailBody: emailBody.trim() || rawPaste.trim(),
        attachments,
        missingAttachments: missingWarnings,
      });
      onClose();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save email response.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white border border-slate-200 rounded-lg w-full max-w-3xl max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Log received email — {vendor.name}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {vendor.vendorId} · {vendor.city || 'Location N/A'} · RFx deadline{' '}
              <span className="font-mono">{formatIstDateTime(rfx.deadline)}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-100"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 overflow-y-auto">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Paste full raw email (auto-parses From, Date, Subject headers)
            </label>
            <textarea
              value={rawPaste}
              onChange={(e) => handleRawTextChange(e.target.value)}
              rows={5}
              placeholder={`From: Rajesh Mehta <rajesh@vendor.in>\nDate: Tue, 10 Nov 2026 16:42 +0530\nSubject: Quotation for ${rfx.rfxId}\n\nDear Buyer,\nPlease find attached our quotation...`}
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                From
              </label>
              <input
                type="text"
                value={fromAddress}
                onChange={(e) => setFromAddress(e.target.value)}
                required
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-semibold text-slate-700">
                  Received date & time (IST)
                </label>
                {timing.status === 'late' && (
                  <span className="px-1.5 py-0.5 text-[11px] font-semibold bg-red-100 text-red-800 rounded whitespace-nowrap">
                    {timing.badgeText || 'LATE'}
                  </span>
                )}
                {timing.status === 'on_time' && (
                  <span className="px-1.5 py-0.5 text-[11px] font-semibold bg-emerald-100 text-emerald-800 rounded whitespace-nowrap">
                    {timing.badgeText}
                  </span>
                )}
              </div>
              <input
                type="text"
                value={receivedInput}
                onChange={(e) => setReceivedInput(e.target.value)}
                placeholder="e.g. Tue, 10 Nov 2026 16:42 +0530 or YYYY-MM-DDTHH:mm"
                className="w-full px-3 py-1.5 text-sm font-mono border border-slate-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
              />
              {!receivedIso && (
                <div className="mt-1 flex items-center gap-1.5 text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                  <span>Received time unknown — please set (leave blank if unknown; will not be marked late)</span>
                </div>
              )}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Subject
            </label>
            <input
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              required
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Email body
            </label>
            <textarea
              value={emailBody}
              onChange={(e) => handleEmailBodyChange(e.target.value)}
              rows={5}
              placeholder="Email message body..."
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold text-slate-700">
                Attachments (xlsx, pdf, docx, jpg, png, txt · max 700 KB each)
              </label>
              <div className="flex items-center gap-2">
                {attachments.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setAttachments([]);
                      setFileError(null);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded whitespace-nowrap shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Clear all
                  </button>
                )}
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded cursor-pointer whitespace-nowrap shrink-0">
                  <Upload className="w-3.5 h-3.5" />
                  Select files
                  <input
                    type="file"
                    multiple
                    accept=".xlsx,.xls,.pdf,.docx,.doc,.jpg,.jpeg,.png,.txt,.csv"
                    onChange={handleFileSelect}
                    className="hidden"
                  />
                </label>
              </div>
            </div>

            {fileError && (
              <div className="mb-2 p-2.5 bg-red-50 border border-red-200 rounded text-xs text-red-800">
                {fileError}
              </div>
            )}

            {attachments.length > 0 ? (
              <div className="border border-slate-200 rounded divide-y divide-slate-200">
                {attachments.map((att, idx) => (
                  <div
                    key={`${att.fileName}-${idx}`}
                    className="flex items-center justify-between px-3 py-2 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Paperclip className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span className="font-medium text-slate-800 truncate">
                        {att.fileName}
                      </span>
                      <span className="text-slate-500 whitespace-nowrap shrink-0">
                        · {att.kind.toUpperCase()} · {formatFileSize(att.sizeBytes)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setAttachments((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="p-1 text-slate-400 hover:text-red-700"
                      aria-label={`Remove ${att.fileName}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-500 border border-dashed border-slate-300 rounded px-3 py-2.5">
                No files attached yet.
              </p>
            )}
          </div>

          {missingWarnings.length > 0 && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-900">
                <p className="font-semibold">
                  Possible missing attachment detected (will be flagged in vendor terms)
                </p>
                <ul className="mt-1 list-disc list-inside space-y-0.5">
                  {missingWarnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {saveError && (
            <div className="p-2.5 bg-red-50 border border-red-200 rounded text-xs text-red-800">
              {saveError}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded hover:bg-blue-800 disabled:opacity-50"
            >
              {saving ? 'Saving response...' : 'Save received email'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
