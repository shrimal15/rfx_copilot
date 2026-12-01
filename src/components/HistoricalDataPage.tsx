import React, { useMemo, useState } from 'react';
import { FileSpreadsheet, FileUp, RefreshCw, Trash2 } from 'lucide-react';
import type {
  HistoricalContractEntryDoc,
  QuestionnaireAnswerDoc,
  RfxDoc,
  VendorDoc,
} from '../types/rfx';
import {
  formatIndianNumber,
  formatInr,
  formatIstDate,
  formatIstDateTime,
} from '../utils/formatters';
import {
  extractContractItemRows,
  parseHistoricalContractWorkbook,
  parseHistoricalQuestionnaireWorkbook,
} from '../utils/parsers';
import {
  clearHistoricalContract,
  clearHistoricalQuestionnaire,
  saveHistoricalContract,
  saveHistoricalQuestionnaire,
} from '../services/firestoreService';

interface HistoricalDataPageProps {
  ownerUid: string;
  rfx: RfxDoc | null;
  vendors: VendorDoc[];
  historicalEntries: HistoricalContractEntryDoc[];
  questionnaireAnswers: QuestionnaireAnswerDoc[];
}

function formatImportedTimestamp(
  iso?: string,
  firestoreTs?: unknown
): string {
  if (iso) return formatIstDateTime(iso);
  if (
    firestoreTs &&
    typeof firestoreTs === 'object' &&
    'toDate' in firestoreTs &&
    typeof (firestoreTs as { toDate: () => Date }).toDate === 'function'
  ) {
    return formatIstDateTime((firestoreTs as { toDate: () => Date }).toDate());
  }
  return 'recently';
}

function formatNumericOrText(
  raw: string,
  mode: 'inr' | 'number'
): string {
  if (!raw) return '—';
  const cleaned = raw.replace(/[₹,\s]/g, '');
  const parsed = Number(cleaned);
  if (!Number.isNaN(parsed) && cleaned !== '') {
    return mode === 'inr' ? formatInr(parsed) : formatIndianNumber(parsed);
  }
  return raw;
}

export function HistoricalDataPage({
  ownerUid,
  rfx,
  vendors,
  historicalEntries,
  questionnaireAnswers,
}: HistoricalDataPageProps) {
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [showRawSheets, setShowRawSheets] = useState(false);
  const [activeHistSheet, setActiveHistSheet] = useState<string>('');
  const [confirmClearContract, setConfirmClearContract] = useState(false);
  const [confirmClearQuestionnaire, setConfirmClearQuestionnaire] = useState(false);

  const historicalTermsEntry = useMemo(
    () => historicalEntries.find((e) => e.recordType === 'terms') ?? null,
    [historicalEntries]
  );

  const historicalRows = useMemo(
    () => historicalEntries.filter((e) => e.recordType === 'row'),
    [historicalEntries]
  );

  const contractItemRows = useMemo(
    () => extractContractItemRows(historicalRows),
    [historicalRows]
  );

  const historicalSheets = useMemo(() => {
    return Array.from(new Set(historicalRows.map((r) => r.sheetName)));
  }, [historicalRows]);

  const selectedSheet =
    activeHistSheet && historicalSheets.includes(activeHistSheet)
      ? activeHistSheet
      : historicalSheets[0] || '';

  const selectedSheetRows = useMemo(
    () => historicalRows.filter((r) => r.sheetName === selectedSheet),
    [historicalRows, selectedSheet]
  );

  const selectedSheetColumns = useMemo(() => {
    const cols = new Set<string>();
    selectedSheetRows.forEach((r) => {
      Object.keys(r.rowData || {})
        .filter((k) => !k.startsWith('_'))
        .forEach((k) => cols.add(k));
    });
    return Array.from(cols);
  }, [selectedSheetRows]);

  const priorQuestionnaireAnswers = useMemo(
    () =>
      questionnaireAnswers.filter(
        (a) => a.source === "previous year's records"
      ),
    [questionnaireAnswers]
  );

  const vendorNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const v of vendors) {
      map.set(v.vendorId, v.name);
    }
    return map;
  }, [vendors]);

  const contractImportedDateText = useMemo(() => {
    if (!historicalTermsEntry) return '';
    return formatImportedTimestamp(
      historicalTermsEntry.terms?.importedAt,
      historicalTermsEntry.createdAt
    );
  }, [historicalTermsEntry]);

  const questionnaireMeta = useMemo(() => {
    if (priorQuestionnaireAnswers.length === 0) return null;
    const first = priorQuestionnaireAnswers[0];
    return {
      fileName: first.fileName || 'Historical questionnaire workbook',
      importedDate: formatImportedTimestamp(first.importedAt, first.createdAt),
    };
  }, [priorQuestionnaireAnswers]);

  const plyRateEntries = useMemo(() => {
    const rates = historicalTermsEntry?.terms?.boardRatesByPly || {};
    return ['3-ply', '5-ply', '7-ply'].map((ply) => ({
      ply,
      entry: rates[ply] ?? null,
    }));
  }, [historicalTermsEntry]);

  const handleImportHistoricalContract = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setBusyAction('contract');
    setStatusMessage(null);
    try {
      const buffer = await file.arrayBuffer();
      const { termsEntry, rowEntries } = parseHistoricalContractWorkbook(
        file.name,
        buffer,
        ownerUid
      );
      await saveHistoricalContract(ownerUid, termsEntry, rowEntries);
      setActiveHistSheet(termsEntry.terms?.sheetNames[0] || '');
      setStatusMessage({
        type: 'success',
        text: `Imported ${file.name}: ${rowEntries.length} rows across ${termsEntry.terms?.sheetNames.length ?? 0} sheets.`,
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Failed to import historical contract workbook.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleImportHistoricalQuestionnaire = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setBusyAction('questionnaire');
    setStatusMessage(null);
    try {
      const buffer = await file.arrayBuffer();
      const answers = parseHistoricalQuestionnaireWorkbook(
        file.name,
        buffer,
        vendors,
        rfx,
        ownerUid
      );
      if (answers.length === 0) {
        throw new Error(
          'No vendor questionnaire rows could be extracted from that workbook.'
        );
      }
      await saveHistoricalQuestionnaire(ownerUid, file.name, answers);
      setStatusMessage({
        type: 'success',
        text: `Imported ${answers.length} historical questionnaire answers from ${file.name}.`,
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Failed to import historical questionnaire workbook.',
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
            Historical data (last year)
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Baseline rate contract rates, item schedule, and prior-year supplier questionnaire submissions.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-100 rounded cursor-pointer whitespace-nowrap shrink-0 transition-colors">
            <FileSpreadsheet className="w-3.5 h-3.5 text-blue-700" />
            {busyAction === 'contract'
              ? 'Importing...'
              : "Import last year's rate contract (.xlsx)"}
            <input
              type="file"
              accept=".xlsx,.xls"
              onChange={handleImportHistoricalContract}
              disabled={busyAction !== null}
              className="hidden"
            />
          </label>

          <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-100 rounded cursor-pointer whitespace-nowrap shrink-0 transition-colors">
            <FileUp className="w-3.5 h-3.5 text-blue-700" />
            {busyAction === 'questionnaire'
              ? 'Importing...'
              : "Import last year's supplier questionnaire (.xlsx)"}
            <input
              type="file"
              accept=".xlsx,.xls"
              onChange={handleImportHistoricalQuestionnaire}
              disabled={busyAction !== null}
              className="hidden"
            />
          </label>
        </div>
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

      {/* Rate Contract Block */}
      <section className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-slate-50">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Last year&apos;s rate contract
            </h2>
            {historicalTermsEntry ? (
              <p className="text-xs text-slate-500 mt-0.5 font-mono">
                Imported on {contractImportedDateText} from{' '}
                <span className="text-slate-800 font-medium">
                  {historicalTermsEntry.fileName}
                </span>
              </p>
            ) : (
              <p className="text-xs text-slate-500 mt-0.5">
                No historical rate contract imported yet.
              </p>
            )}
          </div>

          {historicalTermsEntry && (
            <div className="flex items-center gap-2 shrink-0">
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded cursor-pointer whitespace-nowrap shrink-0">
                <RefreshCw className="w-3.5 h-3.5" />
                {busyAction === 'contract' ? 'Importing...' : 'Re-import'}
                <input
                  type="file"
                  accept=".xlsx,.xls"
                  onChange={handleImportHistoricalContract}
                  disabled={busyAction !== null}
                  className="hidden"
                />
              </label>
              {!confirmClearContract ? (
                <button
                  type="button"
                  onClick={() => setConfirmClearContract(true)}
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded whitespace-nowrap shrink-0 disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={async () => {
                      setBusyAction('clear-contract');
                      setStatusMessage(null);
                      try {
                        await clearHistoricalContract(ownerUid);
                        setConfirmClearContract(false);
                        setShowRawSheets(false);
                        setStatusMessage({
                          type: 'success',
                          text: "Cleared imported last year's rate contract.",
                        });
                      } catch (err) {
                        setStatusMessage({
                          type: 'error',
                          text:
                            err instanceof Error
                              ? err.message
                              : 'Failed to clear historical rate contract.',
                        });
                      } finally {
                        setBusyAction(null);
                      }
                    }}
                    className="px-2.5 py-1.5 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    {busyAction === 'clear-contract' ? 'Clearing...' : 'Confirm'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearContract(false)}
                    disabled={busyAction !== null}
                    className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded whitespace-nowrap shrink-0"
                  >
                    Cancel
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        <div className="p-4 space-y-4">
          {!historicalTermsEntry ? (
            <div className="py-6 text-center text-xs text-slate-500">
              Upload an `.xlsx` rate contract workbook above to view detected board rates, freight per kg, printing adders, and contract item rows.
            </div>
          ) : (
            <>
              {/* Contract terms card */}
              <div className="bg-slate-50 border border-slate-200 rounded-md p-4">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-xs font-semibold text-slate-700 uppercase tracking-wider">
                    Contract terms
                  </h3>
                  <span className="text-xs text-slate-500">
                    {historicalTermsEntry.terms?.sheetNames.length ?? 0} sheet
                    {(historicalTermsEntry.terms?.sheetNames.length ?? 0) === 1
                      ? ''
                      : 's'}{' '}
                    · {historicalRows.length} rows parsed
                  </span>
                </div>

                <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  <div className="bg-white border border-slate-200 rounded p-3">
                    <dt className="text-slate-500">Contract number</dt>
                    <dd className="font-mono font-semibold text-slate-900 mt-1">
                      {historicalTermsEntry.terms?.contractNumber || '—'}
                    </dd>
                  </div>

                  <div className="bg-white border border-slate-200 rounded p-3">
                    <dt className="text-slate-500">Contract period</dt>
                    <dd className="font-medium text-slate-900 mt-1">
                      {historicalTermsEntry.terms?.contractPeriod || '—'}
                    </dd>
                  </div>

                  <div className="bg-white border border-slate-200 rounded p-3">
                    <dt className="text-slate-500">Payment terms</dt>
                    <dd className="font-medium text-slate-900 mt-1">
                      {historicalTermsEntry.terms?.payment || '—'}
                    </dd>
                  </div>

                  <div className="bg-white border border-slate-200 rounded p-3">
                    <dt className="text-slate-500">Freight per kg</dt>
                    <dd className="font-mono font-semibold text-slate-900 mt-1">
                      {historicalTermsEntry.terms?.freightPerKg || '—'}
                    </dd>
                  </div>

                  <div className="bg-white border border-slate-200 rounded p-3 sm:col-span-2 lg:col-span-3">
                    <dt className="text-slate-500 mb-1.5">
                      Board rates per kg by ply
                    </dt>
                    <dd className="grid grid-cols-3 gap-2.5">
                      {plyRateEntries.map(({ ply, entry }) => (
                        <div
                          key={ply}
                          className="border border-slate-100 bg-slate-50 rounded px-2.5 py-1.5"
                        >
                          <div className="text-[11px] text-slate-500 uppercase">
                            {ply}
                          </div>
                          <div className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                            {entry
                              ? `${entry.rate}${entry.unit ? ` ${entry.unit}` : ''}`
                              : '—'}
                          </div>
                        </div>
                      ))}
                    </dd>
                  </div>

                  <div className="bg-white border border-slate-200 rounded p-3">
                    <dt className="text-slate-500">
                      Printing adder per colour
                    </dt>
                    <dd className="font-mono font-semibold text-slate-900 mt-1">
                      {historicalTermsEntry.terms?.printingAdder || '—'}
                    </dd>
                  </div>
                </dl>
              </div>

              {/* Normalized Item Rows Table */}
              <div className="border border-slate-200 rounded-md overflow-hidden">
                <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-slate-800">
                    Contract item rows ({contractItemRows.length})
                  </h3>
                  {historicalRows.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowRawSheets((v) => !v)}
                      className="text-xs font-medium text-blue-700 hover:text-blue-800"
                    >
                      {showRawSheets ? 'Hide raw sheets' : 'Inspect raw sheets'}
                    </button>
                  )}
                </div>

                <div className="overflow-x-auto max-h-[380px]">
                  <table className="w-full border-collapse text-xs">
                    <thead className="bg-slate-50 sticky top-0 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">
                          Item code
                        </th>
                        <th className="px-3 py-2 text-left font-semibold">
                          Description
                        </th>
                        <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">
                          Size
                        </th>
                        <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">
                          Ply
                        </th>
                        <th className="px-3 py-2 text-right font-semibold whitespace-nowrap">
                          Spec weight
                        </th>
                        <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">
                          Pricing basis
                        </th>
                        <th className="px-3 py-2 text-right font-semibold whitespace-nowrap">
                          Per-piece rate
                        </th>
                        <th className="px-3 py-2 text-right font-semibold whitespace-nowrap">
                          Quantity
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {contractItemRows.map((item) => (
                        <tr key={item.entryId} className="hover:bg-slate-50">
                          <td className="px-3 py-2 font-mono font-medium text-slate-900 whitespace-nowrap">
                            {item.itemCode || '—'}
                          </td>
                          <td className="px-3 py-2 text-slate-800">
                            {item.description || '—'}
                          </td>
                          <td className="px-3 py-2 font-mono text-slate-700 whitespace-nowrap">
                            {item.size || '—'}
                          </td>
                          <td className="px-3 py-2 text-slate-700 whitespace-nowrap">
                            {item.ply || '—'}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                            {item.specWeight || '—'}
                          </td>
                          <td className="px-3 py-2 text-slate-700 whitespace-nowrap">
                            {item.pricingBasis || '—'}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums font-medium text-slate-900 whitespace-nowrap">
                            {formatNumericOrText(item.perPieceRate, 'inr')}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                            {formatNumericOrText(item.quantity, 'number')}
                          </td>
                        </tr>
                      ))}
                      {contractItemRows.length === 0 && (
                        <tr>
                          <td
                            colSpan={8}
                            className="px-4 py-6 text-center text-slate-500"
                          >
                            No structured item rows matched standard item columns. Use &ldquo;Inspect raw sheets&rdquo; above to view all parsed rows.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Optional Raw Sheets Inspector */}
              {showRawSheets && historicalSheets.length > 0 && (
                <div className="border border-slate-200 rounded-md p-3 bg-slate-50 space-y-2.5">
                  {historicalSheets.length > 1 && (
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                      {historicalSheets.map((s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => setActiveHistSheet(s)}
                          className={`px-3 py-1 text-xs font-medium rounded border whitespace-nowrap shrink-0 ${
                            selectedSheet === s
                              ? 'bg-blue-700 text-white border-blue-700'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          {s}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="overflow-x-auto bg-white border border-slate-200 rounded max-h-[340px]">
                    <table className="w-full border-collapse text-xs">
                      <thead className="bg-slate-50 sticky top-0 border-b border-slate-200">
                        <tr>
                          <th className="px-2.5 py-2 text-left font-mono text-slate-400 border-r border-slate-200">
                            Row
                          </th>
                          {selectedSheetColumns.map((col) => (
                            <th
                              key={col}
                              className="px-2.5 py-2 text-left font-semibold text-slate-700 whitespace-nowrap border-r border-slate-200 last:border-r-0"
                            >
                              {col}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {selectedSheetRows.map((entry) => (
                          <tr key={entry.entryId} className="hover:bg-slate-50">
                            <td className="px-2.5 py-1.5 font-mono text-slate-400 tabular-nums border-r border-slate-200">
                              {entry.rowIndex}
                            </td>
                            {selectedSheetColumns.map((col) => (
                              <td
                                key={col}
                                className="px-2.5 py-1.5 font-mono tabular-nums text-slate-800 whitespace-nowrap border-r border-slate-100 last:border-r-0"
                              >
                                {entry.rowData?.[col] !== undefined &&
                                entry.rowData?.[col] !== null
                                  ? String(entry.rowData[col])
                                  : ''}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </section>

      {/* Previous Supplier Questionnaire Answers Block */}
      <section className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-slate-50">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Last year&apos;s supplier questionnaire answers
            </h2>
            {questionnaireMeta ? (
              <p className="text-xs text-slate-500 mt-0.5 font-mono">
                Imported on {questionnaireMeta.importedDate} from{' '}
                <span className="text-slate-800 font-medium">
                  {questionnaireMeta.fileName}
                </span>
              </p>
            ) : (
              <p className="text-xs text-slate-500 mt-0.5">
                No prior-year supplier questionnaire imported yet.
              </p>
            )}
          </div>

          {questionnaireMeta && (
            <div className="flex items-center gap-2 shrink-0">
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded cursor-pointer whitespace-nowrap shrink-0">
                <RefreshCw className="w-3.5 h-3.5" />
                {busyAction === 'questionnaire' ? 'Importing...' : 'Re-import'}
                <input
                  type="file"
                  accept=".xlsx,.xls"
                  onChange={handleImportHistoricalQuestionnaire}
                  disabled={busyAction !== null}
                  className="hidden"
                />
              </label>
              {!confirmClearQuestionnaire ? (
                <button
                  type="button"
                  onClick={() => setConfirmClearQuestionnaire(true)}
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded whitespace-nowrap shrink-0 disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={async () => {
                      setBusyAction('clear-questionnaire');
                      setStatusMessage(null);
                      try {
                        await clearHistoricalQuestionnaire(ownerUid);
                        setConfirmClearQuestionnaire(false);
                        setStatusMessage({
                          type: 'success',
                          text: "Cleared imported last year's supplier questionnaire.",
                        });
                      } catch (err) {
                        setStatusMessage({
                          type: 'error',
                          text:
                            err instanceof Error
                              ? err.message
                              : 'Failed to clear historical questionnaire.',
                        });
                      } finally {
                        setBusyAction(null);
                      }
                    }}
                    className="px-2.5 py-1.5 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    {busyAction === 'clear-questionnaire' ? 'Clearing...' : 'Confirm'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearQuestionnaire(false)}
                    disabled={busyAction !== null}
                    className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded whitespace-nowrap shrink-0"
                  >
                    Cancel
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        <div className="p-4">
          {priorQuestionnaireAnswers.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-500">
              Upload an `.xlsx` supplier questionnaire workbook above to display prior-year vendor answers and submission dates.
            </div>
          ) : (
            <div className="border border-slate-200 rounded-md overflow-hidden">
              <div className="overflow-x-auto max-h-[380px]">
                <table className="w-full border-collapse text-xs">
                  <thead className="bg-slate-50 sticky top-0 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">
                        Vendor name
                      </th>
                      <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">
                        Submitted date
                      </th>
                      <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">
                        Question ID
                      </th>
                      <th className="px-3 py-2 text-left font-semibold">
                        Question / Context
                      </th>
                      <th className="px-3 py-2 text-left font-semibold">
                        Previous answer
                      </th>
                      <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">
                        Result
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {priorQuestionnaireAnswers.map((ans) => {
                      const displayVendorName =
                        ans.vendorName ||
                        vendorNameById.get(ans.vendorId) ||
                        ans.vendorId;
                      const displaySubmitted = ans.submittedDate
                        ? formatIstDate(ans.submittedDate)
                        : '—';
                      return (
                        <tr key={ans.answerId} className="hover:bg-slate-50">
                          <td className="px-3 py-2 font-medium text-slate-900 whitespace-nowrap">
                            {displayVendorName}
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                            {displaySubmitted}
                          </td>
                          <td className="px-3 py-2 font-mono text-slate-700 whitespace-nowrap">
                            {ans.questionId}
                          </td>
                          <td className="px-3 py-2 text-slate-600">
                            {ans.reason || '—'}
                          </td>
                          <td className="px-3 py-2 text-slate-900">
                            {ans.answerText}
                          </td>
                          <td className="px-3 py-2 capitalize font-medium text-slate-700 whitespace-nowrap">
                            {ans.result}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
