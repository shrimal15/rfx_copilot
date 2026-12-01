import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileSpreadsheet,
  Loader2,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  AnalystChartData,
  AnalystNarration,
  AnalystOpResult,
  AnalystPlan,
  NumberCheck,
} from '../types/analyst';
import type { AuditLogEntryDoc, QuestionnaireAnswerDoc, RfxDoc, VendorTermsDoc } from '../types/rfx';
import type { NormalizationResult, NormalizeInput } from '../utils/normalize';
import {
  buildAnalystContext,
  chartFor,
  compactResultsForNarration,
  executePlan,
  quickEmails,
  quickSummary,
  verifyNumbers,
} from '../utils/analystOps';
import { exportAwardRecommendation, exportTableToExcel } from '../utils/exportExcel';
import { BarChart } from './BarChart';

interface AnalystPageProps {
  rfx: RfxDoc | null;
  normalization: NormalizationResult;
  normalizeInput: NormalizeInput;
  vendorTerms: VendorTermsDoc[];
  questionnaireAnswers: QuestionnaireAnswerDoc[];
  auditLog: AuditLogEntryDoc[];
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  status?: 'planning' | 'calculating' | 'writing' | 'done' | 'error';
  plan?: AnalystPlan;
  results?: AnalystOpResult[];
  narration?: AnalystNarration;
  check?: NumberCheck;
  chart?: AnalystChartData | null;
  models?: string[];
  error?: string;
  startedAt?: number;
  summaryByCode?: boolean;
  timings?: { plan?: number; calc?: number; write?: number };
}

const SUGGESTED = [
  'Which vendors cleared the quality questionnaire, and why did the others fail?',
  "Split it: cheapest per line, only among vendors who cleared the quality questionnaire. What's the total, and versus awarding everything to Rathi?",
  'Which numbers on this screen are you least sure about?',
  "Show me where Westcoast's discount came from.",
  'What changes if the rupee moves to 92?',
  'Exclude any line where the vendor deviated from spec. Does the award change?',
  'Chart landed cost by vendor for the 7-ply boxes.',
  'Limit the award to 2 vendors. What does that cost us?',
  'Draft clarification emails for everything that is missing or ambiguous.',
];

const STORAGE_KEY = 'rfx-copilot-analyst-chat-v1';

/**
 * Safety net: if the buyer asked an exchange-rate what-if ("rupee moves to 92") but the plan forgot the
 * rate, add it deterministically — base award + scenario award + comparison — and say so.
 */
function repairFxPlan(plan: AnalystPlan, question: string) {
  if (!/rupee|usd|dollar|exchange|\bfx\b|\binr\b/i.test(question)) return;
  if (plan.operations.some((o) => o.params?.fxUsdInr !== undefined)) return;
  const m = question.match(/(\d{2,3}(?:\.\d+)?)/);
  const rate = m ? Number(m[1]) : NaN;
  if (!(rate >= 40 && rate <= 200)) return;
  const splits = plan.operations.filter((o) => o.op === 'split_award');
  if (splits.length >= 2) {
    splits[splits.length - 1].params = { ...splits[splits.length - 1].params, fxUsdInr: rate };
  } else {
    const baseParams = splits[0]?.params || { qualityClearedOnly: true };
    const used = new Set(plan.operations.map((o) => o.id));
    const id = (p: string) => {
      let i = 1;
      while (used.has(`${p}${i}`)) i++;
      used.add(`${p}${i}`);
      return `${p}${i}`;
    };
    const baseId = splits[0]?.id || id('fxbase');
    if (!splits[0]) plan.operations.push({ id: baseId, op: 'split_award', label: 'Split award (current rate)', params: baseParams });
    const scenId = id('fx');
    plan.operations.push({ id: scenId, op: 'split_award', label: `Split award at ₹${rate}/USD`, params: { ...baseParams, fxUsdInr: rate } });
    plan.operations.push({ id: id('cmp'), op: 'compare', label: `Current rate vs ₹${rate}/USD`, params: { leftOpId: baseId, rightOpId: scenId } });
  }
  plan.intent = `${plan.intent} [exchange-rate scenario ₹${rate}/USD added by the app]`;
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) {
    const text = await res.text();
    throw new Error(`Server error ${res.status}: ${text.slice(0, 300)}`);
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error || `Server error ${res.status}`);
  return data as T;
}

/** Tiny renderer for the narration: paragraphs, "- " bullets and **bold**. */
function RichText({ text }: { text: string }) {
  // AI sometimes writes bullets inline ("… • A • B"); put each on its own line
  const normalized = text.replace(/\s+•\s+/g, '\n- ').replace(/^•\s+/, '- ');
  const inline = (s: string) =>
    s.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
      part.startsWith('**') && part.endsWith('**') ? <strong key={i}>{part.slice(2, -2)}</strong> : <span key={i}>{part}</span>
    );
  // Group consecutive bullet lines into lists; everything else becomes paragraphs
  const groups: Array<{ list: boolean; lines: string[] }> = [];
  for (const raw of normalized.split('\n')) {
    const line = raw.trim();
    if (!line) {
      groups.push({ list: false, lines: [] });
      continue;
    }
    const isBullet = /^([-•*]|\d+\.)\s+/.test(line);
    const last = groups[groups.length - 1];
    if (last && last.list === isBullet && last.lines.length > 0) last.lines.push(line);
    else groups.push({ list: isBullet, lines: [line] });
  }
  return (
    <div className="space-y-2 text-[13px] leading-relaxed text-slate-800">
      {groups
        .filter((g) => g.lines.length > 0)
        .map((g, gi) =>
          g.list ? (
            <ul key={gi} className="list-disc pl-5 space-y-1">
              {g.lines.map((l, li) => (
                <li key={li}>{inline(l.replace(/^([-•*]|\d+\.)\s+/, ''))}</li>
              ))}
            </ul>
          ) : (
            <p key={gi}>
              {g.lines.map((l, li) => (
                <span key={li}>
                  {inline(l)}
                  {li < g.lines.length - 1 && <br />}
                </span>
              ))}
            </p>
          )
        )}
    </div>
  );
}

function cellText(v: string | number | null): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'number') return Math.abs(v) >= 1000 ? v.toLocaleString('en-IN', { maximumFractionDigits: 0 }) : String(v);
  return v;
}

function ResultBlock({ r, defaultOpen = false }: { r: AnalystOpResult; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border border-slate-200 rounded">
      <button type="button" onClick={() => setOpen((o) => !o)} className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs bg-slate-50 hover:bg-slate-100">
        <span className="flex items-center gap-1.5 font-medium text-slate-800">
          {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          {r.label}
          <span className="font-mono text-[10px] text-slate-400">{r.op}</span>
        </span>
        {r.table && (
          <span
            role="button"
            tabIndex={0}
            onClick={(e: { stopPropagation: () => void }) => {
              e.stopPropagation();
              exportTableToExcel(r.label, r.table!, [...r.assumptions, ...r.warnings]);
            }}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] text-slate-700 border border-slate-300 rounded bg-white hover:bg-slate-50"
          >
            <FileSpreadsheet className="w-3 h-3" /> Excel
          </span>
        )}
      </button>
      {open && (
        <div className="p-2.5 space-y-2 text-xs">
          {r.error && <div className="text-red-700">Could not calculate: {r.error}</div>}
          {r.table && (
            <div className="overflow-auto max-h-80 border border-slate-100 rounded">
              <table className="min-w-full border-collapse text-[11px]">
                <thead className="sticky top-0 bg-white">
                  <tr>
                    {r.table.columns.map((c) => (
                      <th key={c} className="px-2 py-1 text-left font-semibold text-slate-600 border-b border-slate-200 whitespace-nowrap">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {r.table.rows.slice(0, 100).map((row, i) => (
                    <tr key={i} className="border-b border-slate-50">
                      {row.map((v, j) => (
                        <td key={j} className={`px-2 py-1 align-top ${typeof v === 'number' ? 'font-mono tabular-nums text-right' : ''} max-w-[340px]`}>
                          {cellText(v)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="text-[11px] text-slate-500">
            <div className="font-semibold text-slate-600">Parameters</div>
            <code className="break-all">{JSON.stringify(r.params)}</code>
          </div>
        </div>
      )}
    </div>
  );
}

export function AnalystPage({ rfx, normalization, normalizeInput, vendorTerms, questionnaireAnswers, auditLog }: AnalystPageProps) {
  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      const saved = raw ? (JSON.parse(raw) as ChatMessage[]) : [];
      // A reload mid-answer must not leave a spinner forever
      return saved.map((m) =>
        m.role === 'assistant' && m.status && !['done', 'error'].includes(m.status)
          ? { ...m, status: 'error' as const, error: 'Interrupted by a page reload — ask again.' }
          : m
      );
    } catch {
      return [];
    }
  });
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(messages.slice(-30)));
    } catch {
      /* storage may be unavailable; chat still works in memory */
    }
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages]);

  const context = useMemo(
    () => (rfx ? buildAnalystContext(normalization, rfx.rfxId, rfx.category) : null),
    [normalization, rfx]
  );
  const entityOrder = useMemo(() => normalization.vendors.map((v) => v.name.split(/\s+/).slice(0, 2).join(' ')), [normalization]);

  const update = (id: string, patch: Partial<ChatMessage>) =>
    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, ...patch } : m)));

  const ask = async (question: string) => {
    const q = question.trim();
    if (!q || busy || !rfx || !context) return;
    setBusy(true);
    setInput('');
    const userMsg: ChatMessage = { id: `u_${Date.now()}`, role: 'user', text: q };
    const aId = `a_${Date.now()}`;
    const history = messages
      .filter((m) => m.status !== 'error')
      .map((m) => ({ role: m.role, text: m.role === 'assistant' ? m.narration?.answer || m.text : m.text }));
    const t0 = Date.now();
    setMessages((prev) => [...prev, userMsg, { id: aId, role: 'assistant', text: '', status: 'planning', startedAt: t0 }]);

    try {
      // 1) Plan (AI chooses operations — no numbers)
      const planRes = await postJson<{ plan: AnalystPlan; model: string }>('/api/analyst/plan', { question: q, history, context });
      const plan = planRes.plan;
      if (plan.clarifyingQuestion && plan.operations.length === 0) {
        update(aId, { status: 'done', text: plan.clarifyingQuestion, plan, models: [planRes.model] });
        return;
      }
      const tPlan = Date.now();
      repairFxPlan(plan, q);
      update(aId, { status: 'calculating', plan });

      // 2) Execute (deterministic code — all the maths)
      const results = executePlan(plan, {
        baseInput: normalizeInput,
        base: normalization,
        vendorTerms,
        questionnaireAnswers,
      });
      const chart = chartFor(plan, results);
      const tCalc = Date.now();
      // Instant answer written by code — shown immediately and kept if the AI write-up is slow or unavailable
      const quick = quickSummary(results);
      const replyBy = (() => {
        const d = new Date();
        let n = 0;
        while (n < 3) {
          d.setDate(d.getDate() + 1);
          if (d.getDay() !== 0 && d.getDay() !== 6) n++;
        }
        return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-');
      })();
      const quickNarration: AnalystNarration = {
        answer: quick.answer,
        keyNumbers: quick.keyNumbers,
        followUps: [],
        clarificationEmails: quickEmails(results, rfx.rfxId, rfx.buyer?.buyerName || '', replyBy),
      };
      update(aId, {
        status: 'writing',
        results,
        chart,
        narration: quickNarration,
        check: verifyNumbers(`${quick.answer}\n${quick.keyNumbers.map((k) => k.value).join('\n')}`, results),
        timings: { plan: tPlan - t0, calc: tCalc - tPlan },
      });

      // 3) Narrate (AI writes around the computed results), then 4) verify every figure
      try {
        const narr = await postJson<{ narration: AnalystNarration; model: string }>('/api/analyst/narrate', {
          question: q,
          results: compactResultsForNarration(results),
          rfxId: rfx.rfxId,
          buyerName: rfx.buyer?.buyerName || '',
        });
        const checkText = `${narr.narration.answer}\n${narr.narration.keyNumbers.map((k) => k.value).join('\n')}`;
        const check = verifyNumbers(checkText, results);
        update(aId, {
          status: 'done',
          // Emails always come from the complete issue list (code), not the AI's shortened version
          narration: { ...narr.narration, clarificationEmails: quickNarration.clarificationEmails },
          check,
          models: [planRes.model, narr.model],
          timings: { plan: tPlan - t0, calc: tCalc - tPlan, write: Date.now() - tCalc },
        });
      } catch {
        // Keep the instant summary written by code
        update(aId, { status: 'done', models: [planRes.model], summaryByCode: true });
      }
    } catch (e) {
      update(aId, { status: 'error', error: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  if (!rfx) return <div className="text-sm text-slate-500">Import an RFx first.</div>;

  return (
    <div className="flex flex-col h-[calc(100vh-7.5rem)] max-w-5xl">
      <div className="flex flex-wrap items-end justify-between gap-3 pb-3 border-b border-slate-200">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-blue-700" /> Analyst
          </h1>
          <p className="text-xs text-slate-500 mt-1 max-w-3xl">
            Ask in plain English. The AI picks which calculations to run; the numbers come from the same deterministic engine as the
            Comparison page; every figure in the answer is checked against those results before you see it.
          </p>
        </div>
        {messages.length > 0 && (
          <button
            type="button"
            onClick={() => setMessages([])}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs text-slate-600 border border-slate-300 rounded hover:bg-slate-50"
          >
            <Trash2 className="w-3.5 h-3.5" /> Clear chat
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto py-4 space-y-4">
        {messages.length === 0 && (
          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-600">Try one of these</div>
            <div className="grid md:grid-cols-2 gap-2">
              {SUGGESTED.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => ask(s)}
                  className="text-left px-3 py-2 text-xs text-slate-800 bg-white border border-slate-200 rounded hover:border-blue-300 hover:bg-blue-50/40"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="flex justify-end">
              <div className="max-w-[80%] px-3 py-2 text-[13px] bg-blue-700 text-white rounded-lg rounded-br-sm">{m.text}</div>
            </div>
          ) : (
            <AssistantMessage
              key={m.id}
              m={m}
              entityOrder={entityOrder}
              onFollowUp={ask}
              onRetry={() => {
                const idx = messages.findIndex((x) => x.id === m.id);
                const q = messages[idx - 1]?.text;
                if (q) {
                  setMessages((prev) => prev.filter((x) => x.id !== m.id && x.id !== messages[idx - 1].id));
                  ask(q);
                }
              }}
              onExportAward={(r) =>
                exportAwardRecommendation({
                  rfx,
                  result: r,
                  baseInput: normalizeInput,
                  base: normalization,
                  auditLog,
                  question: messages[messages.findIndex((x) => x.id === m.id) - 1]?.text || '',
                  answer: m.narration?.answer || m.text,
                })
              }
            />
          )
        )}
        <div ref={bottomRef} />
      </div>

      <form
        className="pt-3 border-t border-slate-200 flex gap-2"
        onSubmit={(e: { preventDefault: () => void }) => {
          e.preventDefault();
          ask(input);
        }}
      >
        <input
          value={input}
          onChange={(e: { target: { value: string } }) => setInput(e.target.value)}
          placeholder='e.g. "What if we only award to quality-cleared vendors and exclude spec deviations?"'
          className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-200"
          disabled={busy}
        />
        <button
          type="submit"
          disabled={busy || !input.trim()}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded disabled:opacity-40"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Ask
        </button>
      </form>
    </div>
  );
}

function AssistantMessage({
  m,
  entityOrder,
  onFollowUp,
  onExportAward,
  onRetry,
}: {
  m: ChatMessage;
  entityOrder: string[];
  onFollowUp: (q: string) => void;
  onExportAward: (r: AnalystOpResult) => void;
  onRetry?: () => void;
}) {
  const [copied, setCopied] = useState<number | null>(null);
  const awardResult = m.results?.find((r) => r.award && (r.op === 'split_award' || r.op === 'single_vendor_award'));
  const assumptions = Array.from(new Set((m.results || []).flatMap((r) => r.assumptions)));
  const warnings = Array.from(new Set((m.results || []).flatMap((r) => r.warnings)));

  if (m.status === 'planning' || m.status === 'calculating') {
    return (
      <div className="flex items-center gap-2 text-xs text-slate-500">
        <Loader2 className="w-4 h-4 animate-spin" />
        {m.status === 'planning' ? 'Choosing which calculations to run…' : 'Calculating…'}
        <Elapsed since={m.startedAt} />
      </div>
    );
  }
  if (m.status === 'error') {
    return (
      <div className="px-3 py-2 text-xs bg-red-50 border border-red-200 text-red-800 rounded flex flex-wrap items-center justify-between gap-2">
        <span>
          {/busy|high demand|unavailable|503|429/i.test(m.error || '')
            ? "Gemini is busy right now (Google-side, temporary). Nothing is wrong with your data — wait a moment and retry."
            : `Something went wrong: ${m.error}`}
        </span>
        {onRetry && (
          <button type="button" onClick={onRetry} className="px-2.5 py-1 font-medium text-red-800 bg-white border border-red-300 rounded hover:bg-red-100">
            Retry
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-3.5 space-y-3">
      {m.status === 'writing' && (
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin" /> Summary below written by code from the results · AI write-up on its way… <Elapsed since={m.startedAt} />
        </div>
      )}
      {m.narration ? <RichText text={m.narration.answer} /> : m.text ? <RichText text={m.text} /> : null}

      {m.narration && m.narration.keyNumbers.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {m.narration.keyNumbers.map((k) => (
            <div key={k.label} className="px-2.5 py-1.5 border border-slate-200 rounded bg-slate-50">
              <div className="text-[10px] text-slate-500">{k.label}</div>
              <div className="text-sm font-semibold font-mono tabular-nums text-slate-900">{k.value}</div>
            </div>
          ))}
        </div>
      )}

      {m.check && m.check.total > 0 && (
        <div
          className={`inline-flex items-center gap-1.5 px-2 py-1 text-[11px] rounded border ${
            m.check.unverified.length === 0 ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-amber-50 border-amber-300 text-amber-900'
          }`}
        >
          {m.check.unverified.length === 0 ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertTriangle className="w-3.5 h-3.5" />}
          {m.check.unverified.length === 0
            ? `All ${m.check.total} figures traced to calculated results`
            : `${m.check.verified}/${m.check.total} figures traced — not found in results: ${m.check.unverified.join(', ')} (check the tables below)`}
        </div>
      )}

      {m.chart && (
        <div className="border border-slate-200 rounded p-2.5">
          <BarChart data={m.chart} entityOrder={entityOrder} />
        </div>
      )}

      {warnings.length > 0 && (
        <div className="border border-amber-300 bg-amber-50 rounded p-2.5 text-xs text-amber-900 space-y-1">
          <div className="font-semibold flex items-center gap-1">
            <AlertTriangle className="w-3.5 h-3.5" /> Watch out
          </div>
          {warnings.map((w) => (
            <div key={w}>• {w}</div>
          ))}
        </div>
      )}

      {assumptions.length > 0 && (
        <details className="border border-slate-200 rounded p-2.5 text-xs text-slate-700">
          <summary className="font-semibold cursor-pointer">Assumptions ({assumptions.length})</summary>
          <ul className="mt-1.5 space-y-1">
            {assumptions.map((a) => (
              <li key={a}>• {a}</li>
            ))}
          </ul>
        </details>
      )}

      {m.narration && m.narration.clarificationEmails.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-700">Draft clarification emails</div>
          {m.narration.clarificationEmails.map((e, i) => (
            <div key={i} className="border border-slate-200 rounded p-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-slate-900">{e.vendorName}</div>
                  <div className="text-slate-600">Subject: {e.subject}</div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(`Subject: ${e.subject}\n\n${e.body}`).then(() => setCopied(i)).catch(() => undefined);
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] border border-slate-300 rounded hover:bg-slate-50"
                >
                  <Copy className="w-3 h-3" /> {copied === i ? 'Copied' : 'Copy'}
                </button>
              </div>
              <pre className="mt-2 whitespace-pre-wrap font-sans text-slate-800">{e.body}</pre>
            </div>
          ))}
        </div>
      )}

      {m.results && m.results.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold text-slate-500">How this was worked out (click to see the exact tables)</div>
          {m.results.map((r, i) => (
            <ResultBlock key={r.id} r={r} defaultOpen={i === 0 && (r.op === 'vendor_summary' || r.op === 'uncertain_values' || r.op === 'source_lookup')} />
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {awardResult && (
          <button
            type="button"
            onClick={() => onExportAward(awardResult)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded"
          >
            <Download className="w-3.5 h-3.5" /> Export award recommendation (Excel)
          </button>
        )}
        {m.narration?.followUps.map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => onFollowUp(f)}
            className="px-2.5 py-1 text-[11px] text-blue-800 bg-blue-50 border border-blue-200 rounded-full hover:bg-blue-100"
          >
            {f}
          </button>
        ))}
      </div>

      {m.summaryByCode && (
        <div className="text-[10px] text-slate-500">Summary written by code (AI write-up unavailable or slow right now) — every figure comes straight from the calculation.</div>
      )}
      {m.models && (
        <div className="text-[10px] text-slate-400">
          AI: {Array.from(new Set(m.models)).join(' → ')} · maths: deterministic code
          {m.timings && (
            <>
              {' '}· plan {((m.timings.plan || 0) / 1000).toFixed(1)}s · calculate {((m.timings.calc || 0) / 1000).toFixed(2)}s
              {m.timings.write !== undefined ? ` · write ${(m.timings.write / 1000).toFixed(1)}s` : ''}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Elapsed({ since }: { since?: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  if (!since) return null;
  return <span className="font-mono tabular-nums text-slate-400">{((now - since) / 1000).toFixed(0)}s</span>;
}
