import { useMemo } from 'react';
import { Clock } from 'lucide-react';
import type {
  QuestionnaireAnswerDoc,
  ResponseDoc,
  RfxDoc,
  VendorDoc,
  VendorTermsDoc,
} from '../types/rfx';
import { QualityGateBadge } from './QualityGateBadge';

interface ComparisonPageProps {
  rfx: RfxDoc | null;
  vendors: VendorDoc[];
  responses: ResponseDoc[];
  vendorTerms: VendorTermsDoc[];
  questionnaireAnswers: QuestionnaireAnswerDoc[];
}

function MiniQuestionChip({
  label,
  answer,
}: {
  label: string;
  answer?: QuestionnaireAnswerDoc;
}) {
  if (!answer) {
    return (
      <span className="inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono bg-slate-100 text-slate-600 border border-slate-200 rounded whitespace-nowrap">
        {label}: —
      </span>
    );
  }
  const cls =
    answer.result === 'pass'
      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
      : answer.result === 'fail'
        ? 'bg-red-50 text-red-800 border-red-200'
        : answer.result === 'warning'
          ? 'bg-amber-50 text-amber-800 border-amber-200'
          : 'bg-slate-100 text-slate-700 border-slate-200';
  return (
    <span
      title={answer.reason || answer.answerText}
      className={`inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono border rounded whitespace-nowrap ${cls}`}
    >
      {label}: {answer.result}
    </span>
  );
}

export function ComparisonPage({
  rfx,
  vendors,
  responses,
  vendorTerms,
  questionnaireAnswers,
}: ComparisonPageProps) {
  const termsByVendor = useMemo(() => {
    const m = new Map<string, VendorTermsDoc>();
    for (const vt of vendorTerms) {
      m.set(vt.vendorId, vt);
    }
    return m;
  }, [vendorTerms]);

  const latestResponseByVendor = useMemo(() => {
    const m = new Map<string, ResponseDoc>();
    for (const r of responses) {
      if (!m.has(r.vendorId)) {
        m.set(r.vendorId, r);
      }
    }
    return m;
  }, [responses]);

  const answersByVendorQ = useMemo(() => {
    const m = new Map<string, Map<string, QuestionnaireAnswerDoc>>();
    for (const qa of questionnaireAnswers) {
      if (!qa.responseId) continue; // ignore historical rows without responseId
      let qMap = m.get(qa.vendorId);
      if (!qMap) {
        qMap = new Map<string, QuestionnaireAnswerDoc>();
        m.set(qa.vendorId, qMap);
      }
      qMap.set(qa.questionId.trim().toUpperCase(), qa);
    }
    return m;
  }, [questionnaireAnswers]);

  return (
    <div className="space-y-6">
      {/* Placeholder banner */}
      <div className="bg-white border border-slate-200 rounded-md p-6">
        <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
          <Clock className="w-3.5 h-3.5" />
          <span>Coming next</span>
        </div>
        <h1 className="text-lg font-semibold text-slate-900 mt-1.5">
          Quotation Comparison Matrix
        </h1>
        <p className="text-xs text-slate-600 mt-1 leading-relaxed max-w-2xl">
          Coming next — side-by-side landed INR/UOM comparison across all
          responding vendors, benchmarked against historical contract rates.
        </p>
      </div>

      {/* Quality Gate Summary Table */}
      <section className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold text-slate-800 uppercase tracking-wider">
              Quality Gate Summary
            </h2>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Mandatory compliance &amp; supplier questionnaire gate across all{' '}
              {vendors.length} invited vendor{vendors.length === 1 ? '' : 's'}
              {rfx ? ` for ${rfx.rfxId}` : ''}
            </p>
          </div>
        </div>

        {vendors.length === 0 ? (
          <p className="p-6 text-xs text-slate-500">
            No vendors loaded yet. Import an RFx first to see the quality gate summary.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full border-collapse text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600 uppercase tracking-wider">
                <tr>
                  <th className="px-4 py-2.5">Vendor</th>
                  <th className="px-4 py-2.5">Response</th>
                  <th className="px-4 py-2.5">Quality Gate</th>
                  <th className="px-4 py-2.5">Mandatory Checks</th>
                  <th className="px-4 py-2.5">Reasons</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {vendors.map((v) => {
                  const vTerms = termsByVendor.get(v.vendorId);
                  const latestResp = latestResponseByVendor.get(v.vendorId);
                  const qMap = answersByVendorQ.get(v.vendorId);
                  const gate = vTerms?.questionnaireGate;

                  const effectiveStatus = gate?.status ?? 'UNVERIFIED';
                  const effectiveReasons =
                    gate?.reasons && gate.reasons.length > 0
                      ? gate.reasons
                      : latestResp?.status === 'Processed'
                        ? ['No questionnaire responses or supporting certificates provided']
                        : latestResp
                          ? ['Response logged — awaiting AI processing']
                          : ['No response logged yet'];

                  return (
                    <tr key={v.vendorId} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 align-top">
                        <div className="font-semibold text-slate-900">
                          {v.name}
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                          {v.vendorId} · {v.city || 'City N/A'}
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top whitespace-nowrap">
                        <span
                          className={`inline-block px-2 py-0.5 text-[11px] font-medium rounded ${
                            latestResp?.status === 'Failed'
                              ? 'bg-red-100 text-red-800'
                              : latestResp?.status === 'Processing'
                                ? 'bg-blue-100 text-blue-800'
                                : v.status === 'Processed' ||
                                    latestResp?.status === 'Processed'
                                  ? 'bg-blue-50 text-blue-800'
                                  : v.status === 'Received'
                                    ? 'bg-emerald-50 text-emerald-800'
                                    : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {latestResp?.status || v.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 align-top whitespace-nowrap">
                        <QualityGateBadge
                          status={effectiveStatus}
                          reasons={effectiveReasons}
                          size="sm"
                        />
                      </td>
                      <td className="px-4 py-3 align-top">
                        <div className="flex flex-wrap gap-1">
                          <MiniQuestionChip
                            label="Q1 ISO"
                            answer={qMap?.get('Q1')}
                          />
                          <MiniQuestionChip
                            label="Q2 Lab"
                            answer={qMap?.get('Q2')}
                          />
                          <MiniQuestionChip
                            label="Q3 PPM"
                            answer={qMap?.get('Q3')}
                          />
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top text-slate-700 max-w-md">
                        <ul className="list-disc list-inside space-y-0.5 text-[11px]">
                          {effectiveReasons.map((reason, idx) => (
                            <li key={idx}>{reason}</li>
                          ))}
                        </ul>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
