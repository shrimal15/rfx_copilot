import React, { useMemo, useState } from 'react';
import { AlertTriangle, Check, Pencil, Upload, X } from 'lucide-react';
import type {
  QuestionnaireAnswerDoc,
  RfxDoc,
} from '../types/rfx';
import {
  formatIndianNumber,
  formatIstDate,
  formatIstDateTime,
  parseDateFlexible,
  toIstEditableString,
} from '../utils/formatters';
import { parseRfxJson } from '../utils/parsers';
import {
  saveRfxAndVendors,
  updateRfxDeadline,
} from '../services/firestoreService';

interface RfxPageProps {
  ownerUid: string;
  rfx: RfxDoc | null;
  questionnaireAnswers: QuestionnaireAnswerDoc[];
}

export function RfxPage({
  ownerUid,
  rfx,
  questionnaireAnswers,
}: RfxPageProps) {
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [lineSearch, setLineSearch] = useState('');
  const [editingDeadline, setEditingDeadline] = useState(false);
  const [deadlineDraft, setDeadlineDraft] = useState('');

  const totalAnnualQty = useMemo(() => {
    if (!rfx) return 0;
    return rfx.lineItems.reduce((sum, li) => sum + (li.annualQty || 0), 0);
  }, [rfx]);

  const totalAnnualWeightKg = useMemo(() => {
    if (!rfx) return 0;
    return rfx.lineItems.reduce(
      (sum, li) => sum + (li.annualQty || 0) * (li.weightKg || 0),
      0
    );
  }, [rfx]);

  const filteredLineItems = useMemo(() => {
    if (!rfx) return [];
    const q = lineSearch.trim().toLowerCase();
    if (!q) return rfx.lineItems;
    return rfx.lineItems.filter(
      (li) =>
        li.itemCode.toLowerCase().includes(q) ||
        li.description.toLowerCase().includes(q) ||
        li.printDesc.toLowerCase().includes(q) ||
        String(li.line).includes(q)
    );
  }, [rfx, lineSearch]);

  const priorQuestionnaireCount = useMemo(
    () =>
      questionnaireAnswers.filter(
        (a) => a.source === "previous year's records"
      ).length,
    [questionnaireAnswers]
  );

  const handleImportRfx = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setBusyAction('rfx');
    setStatusMessage(null);
    try {
      const text = await file.text();
      const json = JSON.parse(text);
      const { rfx: parsedRfx, vendors: parsedVendors } = parseRfxJson(
        json,
        ownerUid
      );
      await saveRfxAndVendors(ownerUid, parsedRfx, parsedVendors);
      setStatusMessage({
        type: 'success',
        text: `Imported RFx ${parsedRfx.rfxId} (${parsedRfx.lineItems.length} line items, ${parsedVendors.length} invited vendors).`,
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to import RFx JSON.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const openDeadlineEditor = () => {
    if (!rfx) return;
    setDeadlineDraft(
      toIstEditableString(rfx.deadline) || '2026-11-11 17:00 IST'
    );
    setEditingDeadline(true);
  };

  const handleSaveDeadline = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rfx) return;
    const parsed = parseDateFlexible(deadlineDraft);
    if (!parsed) {
      setStatusMessage({
        type: 'error',
        text: 'Could not parse deadline. Enter format like "2026-11-11 17:00 IST" or "11-Nov-2026 17:00 IST".',
      });
      return;
    }

    setBusyAction('deadline');
    setStatusMessage(null);
    try {
      const stats = await updateRfxDeadline(ownerUid, rfx, parsed);
      setEditingDeadline(false);
      setStatusMessage({
        type: 'success',
        text: `Updated submission deadline to ${formatIstDateTime(parsed)}. Recomputed late status across ${stats.total} existing response${stats.total === 1 ? '' : 's'}${stats.updated > 0 ? ` (${stats.updated} updated)` : ''}.`,
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text:
          err instanceof Error ? err.message : 'Failed to update deadline.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">
            Active RFx Specification
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Import the active RFx tender JSON and review buyer terms, line items, and supplier questionnaire rules.
          </p>
        </div>

        <label className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded cursor-pointer whitespace-nowrap shrink-0 transition-colors">
          <Upload className="w-3.5 h-3.5" />
          {busyAction === 'rfx' ? 'Importing...' : 'Import RFx'}
          <input
            type="file"
            accept=".json,application/json"
            onChange={handleImportRfx}
            disabled={busyAction !== null}
            className="hidden"
          />
        </label>
      </div>

      {statusMessage && (
        <div
          className={`px-4 py-2.5 text-xs rounded border ${
            statusMessage.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          {statusMessage.text}
        </div>
      )}

      {!rfx ? (
        <div className="bg-white border border-slate-200 rounded-md p-8 text-center">
          <h2 className="text-sm font-semibold text-slate-900">
            No RFx loaded yet
          </h2>
          <p className="text-xs text-slate-500 mt-1.5 max-w-md mx-auto">
            Upload your RFx JSON specification to populate buyer terms, line items, compliance questionnaire rules, and invited vendors.
          </p>
        </div>
      ) : (
        <>
          {(!rfx.deadline || !parseDateFlexible(rfx.deadline)) && (
            <div className="px-4 py-3 bg-amber-50 border border-amber-200 rounded-md flex items-start gap-2.5 text-xs text-amber-900">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">
                  No submission deadline found in RFx JSON
                </p>
                <p className="mt-0.5 text-amber-800">
                  Checked <span className="font-mono">buyer.deadline</span>, <span className="font-mono">terms.deadline</span>, and top-level <span className="font-mono">deadline</span>. Re-import an RFx JSON with a valid deadline (e.g. &ldquo;2026-11-11 17:00 IST&rdquo;) or click the edit icon below to set it manually.
                </p>
              </div>
            </div>
          )}

          {/* RFx Header & Terms */}
          <section className="bg-white border border-slate-200 rounded-md">
            <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm">
                <span className="font-mono font-semibold text-slate-900">
                  {rfx.rfxId}
                </span>
                <span className="text-slate-300">·</span>
                <span className="font-medium text-slate-800">{rfx.category}</span>
                <span className="text-slate-300">·</span>
                <span className="text-slate-500">
                  {rfx.invitedVendors.length} invited vendors
                </span>
              </div>
              <div className="text-xs text-slate-600 font-mono tabular-nums flex flex-wrap items-center gap-2">
                {rfx.issuedDate && (
                  <>
                    <span>Issued {formatIstDate(rfx.issuedDate)}</span>
                    <span className="text-slate-300">·</span>
                  </>
                )}
                {!editingDeadline ? (
                  <div className="inline-flex items-center gap-1.5">
                    <span
                      className={
                        rfx.deadline && parseDateFlexible(rfx.deadline)
                          ? 'font-semibold text-slate-900'
                          : 'font-semibold text-amber-700'
                      }
                    >
                      Submission deadline:{' '}
                      {rfx.deadline && parseDateFlexible(rfx.deadline)
                        ? formatIstDateTime(rfx.deadline)
                        : 'Not set'}
                    </span>
                    <button
                      type="button"
                      onClick={openDeadlineEditor}
                      disabled={busyAction !== null}
                      title="Edit submission deadline"
                      aria-label="Edit submission deadline"
                      className="p-1 text-slate-400 hover:text-blue-700 hover:bg-slate-100 rounded transition-colors shrink-0"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <form
                    onSubmit={handleSaveDeadline}
                    className="inline-flex flex-wrap items-center gap-1.5 font-sans"
                  >
                    <label
                      htmlFor="rfx-deadline-input"
                      className="text-slate-600 font-medium whitespace-nowrap"
                    >
                      Deadline:
                    </label>
                    <input
                      id="rfx-deadline-input"
                      type="text"
                      value={deadlineDraft}
                      onChange={(e) => setDeadlineDraft(e.target.value)}
                      placeholder="2026-11-11 17:00 IST"
                      disabled={busyAction === 'deadline'}
                      className="px-2 py-1 text-xs font-mono border border-slate-300 rounded w-48 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                    />
                    <button
                      type="submit"
                      disabled={busyAction === 'deadline'}
                      title="Save deadline"
                      className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded whitespace-nowrap shrink-0"
                    >
                      <Check className="w-3 h-3" />
                      {busyAction === 'deadline' ? 'Saving...' : 'Save'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingDeadline(false)}
                      disabled={busyAction === 'deadline'}
                      title="Cancel"
                      aria-label="Cancel deadline edit"
                      className="inline-flex items-center p-1 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </form>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
              <div className="p-4 space-y-3">
                <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  Buyer &amp; Scope
                </h3>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs">
                  <div>
                    <dt className="text-slate-500">Company</dt>
                    <dd className="font-medium text-slate-900 mt-0.5">
                      {rfx.buyer.company || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Plant / Location</dt>
                    <dd className="font-medium text-slate-900 mt-0.5">
                      {rfx.buyer.plant || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Category Buyer</dt>
                    <dd className="font-medium text-slate-900 mt-0.5">
                      {rfx.buyer.buyerName || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Buyer Email</dt>
                    <dd className="font-mono text-slate-700 mt-0.5 truncate">
                      {rfx.buyer.buyerEmail || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Contract Period</dt>
                    <dd className="font-medium text-slate-900 mt-0.5">
                      {rfx.contractPeriod || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Total Annual Volume</dt>
                    <dd className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                      {formatIndianNumber(totalAnnualQty)}{' '}
                      {rfx.lineItems[0]?.uom || 'Nos'}
                      {totalAnnualWeightKg > 0 && (
                        <span className="font-normal text-slate-500">
                          {' '}
                          ({formatIndianNumber(totalAnnualWeightKg, 1)} kg)
                        </span>
                      )}
                    </dd>
                  </div>
                </dl>
                {rfx.scope && (
                  <div className="pt-2 border-t border-slate-100 text-xs text-slate-700 leading-relaxed">
                    <span className="font-medium text-slate-900">Scope: </span>
                    {rfx.scope}
                  </div>
                )}
              </div>

              <div className="p-4 space-y-3">
                <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  Commercial &amp; Evaluation Terms
                </h3>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs">
                  <div>
                    <dt className="text-slate-500">Currency</dt>
                    <dd className="font-mono font-medium text-slate-900 mt-0.5">
                      {rfx.terms.currency || 'INR'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Price Basis</dt>
                    <dd className="font-medium text-slate-900 mt-0.5">
                      {rfx.terms.priceBasis || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Payment</dt>
                    <dd className="font-medium text-slate-900 mt-0.5">
                      {rfx.terms.payment || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Validity</dt>
                    <dd className="font-medium text-slate-900 mt-0.5">
                      {rfx.terms.validity || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Releases / Call-offs</dt>
                    <dd className="font-medium text-slate-900 mt-0.5">
                      {rfx.terms.releases || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Quality Requirement</dt>
                    <dd className="font-medium text-slate-900 mt-0.5">
                      {rfx.terms.quality || '—'}
                    </dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-slate-500">Evaluation Criteria</dt>
                    <dd className="font-medium text-slate-900 mt-0.5">
                      {rfx.terms.evaluation || '—'}
                    </dd>
                  </div>
                </dl>
              </div>
            </div>
          </section>

          {/* Line Items Table */}
          <section className="bg-white border border-slate-200 rounded-md overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 text-sm">
                <h2 className="font-semibold text-slate-900">
                  Line Items ({rfx.lineItems.length})
                </h2>
                <span className="text-xs text-slate-500 font-mono tabular-nums">
                  · Total annual qty: {formatIndianNumber(totalAnnualQty)}
                </span>
              </div>
              <input
                type="search"
                value={lineSearch}
                onChange={(e) => setLineSearch(e.target.value)}
                placeholder="Filter by code, description, print..."
                className="px-3 py-1.5 text-xs border border-slate-300 rounded w-64 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
              />
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2.5 text-left font-semibold whitespace-nowrap">
                      Line
                    </th>
                    <th className="px-3 py-2.5 text-left font-semibold whitespace-nowrap">
                      Item Code
                    </th>
                    <th className="px-3 py-2.5 text-left font-semibold">
                      Description
                    </th>
                    <th className="px-3 py-2.5 text-left font-semibold whitespace-nowrap">
                      Size
                    </th>
                    <th className="px-3 py-2.5 text-left font-semibold whitespace-nowrap">
                      Ply / Flute
                    </th>
                    <th className="px-3 py-2.5 text-left font-semibold whitespace-nowrap">
                      Print
                    </th>
                    <th className="px-3 py-2.5 text-right font-semibold whitespace-nowrap">
                      Weight (kg)
                    </th>
                    <th className="px-3 py-2.5 text-right font-semibold whitespace-nowrap">
                      Annual Qty
                    </th>
                    <th className="px-3 py-2.5 text-left font-semibold whitespace-nowrap">
                      UOM
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredLineItems.map((li) => (
                    <tr key={li.line} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-mono tabular-nums text-slate-500">
                        {li.line}
                      </td>
                      <td className="px-3 py-2 font-mono font-medium text-slate-900 whitespace-nowrap">
                        {li.itemCode}
                      </td>
                      <td className="px-3 py-2 text-slate-800">
                        <div className="font-medium">{li.description}</div>
                        {li.construction && (
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {li.construction}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono text-slate-700 whitespace-nowrap">
                        {li.size || '—'}
                      </td>
                      <td className="px-3 py-2 text-slate-700 whitespace-nowrap">
                        {li.ply || '—'}
                        {li.flute ? ` · ${li.flute}` : ''}
                      </td>
                      <td className="px-3 py-2 text-slate-700 whitespace-nowrap">
                        {li.printDesc}{' '}
                        <span className="font-mono text-slate-400">
                          ({li.colours}C)
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-800">
                        {li.weightKg ? li.weightKg.toFixed(3) : '—'}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums font-medium text-slate-900">
                        {formatIndianNumber(li.annualQty)}
                      </td>
                      <td className="px-3 py-2 text-slate-600 whitespace-nowrap">
                        {li.uom}
                      </td>
                    </tr>
                  ))}
                  {filteredLineItems.length === 0 && (
                    <tr>
                      <td
                        colSpan={9}
                        className="px-4 py-6 text-center text-slate-500"
                      >
                        No line items match your filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Supplier Questionnaire — directly below Line Items */}
          <section className="bg-white border border-slate-200 rounded-md overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">
                Supplier Questionnaire ({rfx.questionnaire.length})
              </h2>
              {priorQuestionnaireCount > 0 && (
                <span className="text-xs text-slate-500">
                  {priorQuestionnaireCount} historical answers loaded in Historical Data
                </span>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2 text-left font-semibold w-20">
                      ID
                    </th>
                    <th className="px-3 py-2 text-left font-semibold w-28">
                      Type
                    </th>
                    <th className="px-3 py-2 text-left font-semibold">
                      Question
                    </th>
                    <th className="px-3 py-2 text-left font-semibold">
                      Evaluation Rule
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rfx.questionnaire.map((q) => (
                    <tr key={q.id} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-mono font-medium text-slate-900">
                        {q.id}
                      </td>
                      <td className="px-3 py-2 text-slate-700 capitalize">
                        {q.type}
                      </td>
                      <td className="px-3 py-2 text-slate-900">{q.question}</td>
                      <td className="px-3 py-2 text-slate-600">{q.rule || '—'}</td>
                    </tr>
                  ))}
                  {rfx.questionnaire.length === 0 && (
                    <tr>
                      <td
                        colSpan={4}
                        className="px-4 py-6 text-center text-slate-500"
                      >
                        No questionnaire items defined in this RFx.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
