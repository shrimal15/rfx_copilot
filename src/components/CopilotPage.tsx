import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Copy,
  FileJson,
  FileSpreadsheet,
  Info,
  Loader2,
  Plus,
  RotateCcw,
  Send,
  Trash2,
  Wand2,
} from 'lucide-react';
import type { CopilotResponse, CopilotTurn, DraftLineItem, ReadinessIssue, RfxDraft } from '../types/copilot';
import type { RfxDoc } from '../types/rfx';
import { checkReadiness } from '../utils/rfxReadiness';
import { draftRfxId, draftVendorEmail, exportDraftJson, exportQuoteTemplate } from '../utils/draftExport';
import { formatIstDateTime } from '../utils/formatters';

interface CopilotPageProps {
  activeRfx: RfxDoc | null;
}

const DRAFT_KEY = 'rfx-copilot-draft-v1';
const CHAT_KEY = 'rfx-copilot-draft-chat-v1';
const SENT_KEY = 'rfx-copilot-draft-sent-v1';

const EMPTY_DRAFT: RfxDraft = {
  rfxTitle: '',
  category: '',
  scope: '',
  buyerCompany: '',
  plant: '',
  buyerName: '',
  deadline: '',
  contractPeriod: '',
  terms: { currency: '', priceBasis: '', gstBasis: '', freightBasis: '', payment: '', validity: '', releases: '', quality: '', evaluation: '' },
  lineItems: [],
  questionnaire: [],
  vendorInstructions: '',
  invitedVendors: [],
};

const STARTERS = [
  'We need corrugated boxes for our new air fryer line at the Chakan plant: 320x320x350 mm 5-ply 2-colour about 40,000 a year, 400x300x250 3-ply plain 25,000, and end-cap inserts for the 320 box. Quotes by next Friday from Shree Ganesh, Rathi and Westcoast.',
  'Annual rate contract for packaging at our Chakan plant — I will paste the item list next. Use our usual commercial terms.',
];

function load<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function save(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* in-memory only */
  }
}

/** Convert the active RFx into a draft (no AI) — useful to check an existing RFx or reuse it as a template. */
function draftFromRfx(r: RfxDoc): RfxDraft {
  return {
    rfxTitle: `${r.category} — ${r.rfxId}`,
    category: r.category,
    scope: r.scope,
    buyerCompany: r.buyer?.company || '',
    plant: r.buyer?.plant || '',
    buyerName: r.buyer?.buyerName || '',
    deadline: '',
    contractPeriod: r.contractPeriod || '',
    terms: {
      currency: r.terms?.currency || '',
      priceBasis: r.terms?.priceBasis || '',
      gstBasis: /gst/i.test(r.terms?.priceBasis || '') ? 'Exclusive — GST extra as applicable' : '',
      freightBasis: /for|deliver/i.test(r.terms?.priceBasis || '') ? 'Delivered (FOR plant)' : '',
      payment: r.terms?.payment || '',
      validity: r.terms?.validity || '',
      releases: r.terms?.releases || '',
      quality: r.terms?.quality || '',
      evaluation: r.terms?.evaluation || '',
    },
    lineItems: r.lineItems.map((l) => ({
      line: l.line,
      itemCode: l.itemCode,
      description: l.description,
      size: l.size,
      ply: String(l.ply ?? ''),
      construction: l.construction,
      printDesc: l.printDesc,
      weightKg: l.weightKg || null,
      weightSource: l.weightKg ? 'buyer' : 'missing',
      annualQty: l.annualQty || null,
      uom: l.uom,
      notes: '',
    })),
    // Older imports keep "Mandatory:/Scored:" in the rule text — carry that into the type
    questionnaire: r.questionnaire.map((q) => ({
      ...q,
      type: /^\s*mandatory\b/i.test(q.rule || '')
        ? 'mandatory'
        : /^\s*scored\b/i.test(q.rule || '')
          ? 'scored'
          : /^\s*optional\b/i.test(q.rule || '')
            ? 'optional'
            : /^\s*commercial\b/i.test(q.rule || '')
              ? 'commercial'
              : q.type,
    })),
    vendorInstructions:
      'Quote in the attached template only: one price per line per UoM, in INR, excluding GST, delivered to our plant. State any deviation from specification explicitly. Attach your ISO 9001 certificate and questionnaire.',
    invitedVendors: (r.invitedVendors || []).map((v) => ({ name: v.name, email: v.contactEmail || '' })),
  };
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) throw new Error(`Server error ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error || `Server error ${res.status}`);
  return data as T;
}

const SEV = {
  blocker: { cls: 'bg-red-50 border-red-200 text-red-900', icon: AlertOctagon, label: 'Blocker' },
  warning: { cls: 'bg-amber-50 border-amber-200 text-amber-900', icon: AlertTriangle, label: 'Warning' },
  info: { cls: 'bg-slate-50 border-slate-200 text-slate-700', icon: Info, label: 'Tip' },
} as const;

type Tab = 'readiness' | 'lines' | 'terms' | 'questionnaire' | 'send';

export function CopilotPage({ activeRfx }: CopilotPageProps) {
  const [draft, setDraft] = useState<RfxDraft>(() => load(DRAFT_KEY, EMPTY_DRAFT));
  const [messages, setMessages] = useState<Array<CopilotTurn & { questions?: string[]; error?: boolean }>>(() => load(CHAT_KEY, []));
  const [sent, setSent] = useState<Array<{ at: string; rfxId: string; vendors: string[] }>>(() => load(SENT_KEY, []));
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<Tab>('readiness');
  const [copied, setCopied] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => save(DRAFT_KEY, draft), [draft]);
  useEffect(() => {
    save(CHAT_KEY, messages.slice(-40));
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages]);
  useEffect(() => save(SENT_KEY, sent), [sent]);

  const readiness = useMemo(() => checkReadiness(draft), [draft]);
  const issueLines = useMemo(() => new Set(readiness.issues.flatMap((i) => i.lines || [])), [readiness]);

  const ask = async (text: string) => {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true);
    setInput('');
    const next = [...messages.filter((m) => !m.error), { role: 'user' as const, text: t }];
    setMessages((prev) => [...prev, { role: 'user', text: t }]);
    try {
      const { result } = await postJson<{ result: CopilotResponse; model: string }>('/api/copilot/turn', {
        messages: next.map((m) => ({ role: m.role, text: m.text })),
        draft,
        readinessIssues: readiness.issues.map((i) => `${i.severity.toUpperCase()}: ${i.message}`),
      });
      setDraft({ ...EMPTY_DRAFT, ...result.draft, terms: { ...EMPTY_DRAFT.terms, ...(result.draft.terms || {}) } });
      setMessages((prev) => [...prev, { role: 'assistant', text: result.reply, questions: result.clarifyingQuestions }]);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          error: true,
          text: /busy|high demand|503|429/i.test(msg)
            ? 'Gemini is busy right now (temporary, on Google\'s side). Your draft is unchanged — you can keep editing it directly, or try again in a minute.'
            : `Something went wrong: ${msg}`,
        },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const setLine = (idx: number, patch: Partial<DraftLineItem>) =>
    setDraft((d) => ({ ...d, lineItems: d.lineItems.map((l, i) => (i === idx ? { ...l, ...patch } : l)) }));
  const setTerm = (k: keyof RfxDraft['terms'], v: string) => setDraft((d) => ({ ...d, terms: { ...d.terms, [k]: v } }));

  const blockers = readiness.issues.filter((i) => i.severity === 'blocker').length;
  const warnings = readiness.issues.filter((i) => i.severity === 'warning').length;

  return (
    <div className="grid xl:grid-cols-[minmax(340px,420px)_1fr] gap-4 h-[calc(100vh-7.5rem)]">
      {/* Chat */}
      <div className="flex flex-col bg-white border border-slate-200 rounded-md min-h-0">
        <div className="px-3 py-2.5 border-b border-slate-200 flex items-center justify-between gap-2">
          <div>
            <div className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
              <Wand2 className="w-4 h-4 text-blue-700" /> RFx Co-pilot
            </div>
            <div className="text-[11px] text-slate-500">Describe what you need. I draft the RFx and ask what vendors would otherwise guess.</div>
          </div>
          <button
            type="button"
            onClick={() => {
              setMessages([]);
              setDraft(EMPTY_DRAFT);
            }}
            className="p-1.5 text-slate-400 hover:text-slate-800"
            title="Start a new draft"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-3 space-y-3 text-[13px]">
          {messages.length === 0 && (
            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-600">Start with a plain-language brief</div>
              {STARTERS.map((s) => (
                <button key={s} type="button" onClick={() => ask(s)} className="w-full text-left px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded hover:border-blue-300">
                  {s}
                </button>
              ))}
              {activeRfx && (
                <button
                  type="button"
                  onClick={() => {
                    setDraft(draftFromRfx(activeRfx));
                    setTab('readiness');
                    setMessages([
                      {
                        role: 'assistant',
                        text: `I loaded ${activeRfx.rfxId} (${activeRfx.lineItems.length} lines) as a draft so you can check it or reuse it. The readiness check on the right shows what vendors could still misread. Set a new deadline and vendors to send it again.`,
                      },
                    ]);
                  }}
                  className="w-full text-left px-3 py-2 text-xs bg-blue-50 border border-blue-200 rounded hover:bg-blue-100"
                >
                  Use the current RFx ({activeRfx.rfxId}) as a starting point
                </button>
              )}
            </div>
          )}
          {messages.map((m, i) =>
            m.role === 'user' ? (
              <div key={i} className="flex justify-end">
                <div className="max-w-[85%] px-3 py-2 bg-blue-700 text-white rounded-lg rounded-br-sm whitespace-pre-wrap">{m.text}</div>
              </div>
            ) : (
              <div key={i} className={`px-3 py-2 rounded-lg border ${m.error ? 'bg-red-50 border-red-200 text-red-900' : 'bg-slate-50 border-slate-200 text-slate-800'}`}>
                <div className="whitespace-pre-wrap">{m.text}</div>
                {m.questions && m.questions.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {m.questions.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => setInput((prev) => (prev ? `${prev}\n` : '') + `${q} → `)}
                        className="block w-full text-left px-2 py-1 text-xs bg-white border border-blue-200 text-blue-900 rounded hover:bg-blue-50"
                        title="Click to answer"
                      >
                        ❓ {q}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )
          )}
          {busy && (
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin" /> Updating the draft…
            </div>
          )}
          <div ref={bottomRef} />
        </div>
        <form
          className="p-2.5 border-t border-slate-200 flex gap-2"
          onSubmit={(e: { preventDefault: () => void }) => {
            e.preventDefault();
            ask(input);
          }}
        >
          <textarea
            value={input}
            rows={2}
            onChange={(e: { target: { value: string } }) => setInput(e.target.value)}
            onKeyDown={(e: { key: string; shiftKey: boolean; preventDefault: () => void }) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                ask(input);
              }
            }}
            placeholder="Describe the need, answer questions, or paste an item list…"
            className="flex-1 px-2.5 py-1.5 text-sm border border-slate-300 rounded resize-none"
            disabled={busy}
          />
          <button type="submit" disabled={busy || !input.trim()} className="px-3 text-white bg-blue-700 hover:bg-blue-800 rounded disabled:opacity-40">
            <Send className="w-4 h-4" />
          </button>
        </form>
      </div>

      {/* Draft */}
      <div className="flex flex-col bg-white border border-slate-200 rounded-md min-h-0">
        <div className="px-4 py-2.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <input
              value={draft.rfxTitle}
              onChange={(e: { target: { value: string } }) => setDraft((d) => ({ ...d, rfxTitle: e.target.value }))}
              placeholder="Untitled RFx draft"
              className="text-sm font-semibold text-slate-900 bg-transparent border-b border-transparent hover:border-slate-200 focus:border-blue-300 focus:outline-none w-[420px] max-w-full"
            />
            <div className="text-[11px] text-slate-500 font-mono">
              {draftRfxId(draft)} · draft — separate from the active RFx
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded border ${
                readiness.ready ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-800'
              }`}
            >
              {readiness.ready ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertOctagon className="w-3.5 h-3.5" />}
              {readiness.ready ? 'Ready to send' : `${blockers} blocker${blockers === 1 ? '' : 's'}`} · {warnings} warning{warnings === 1 ? '' : 's'} · score {readiness.score}
            </span>
          </div>
        </div>
        <div className="px-4 pt-2 flex gap-1 border-b border-slate-200 text-xs">
          {(
            [
              ['readiness', `Readiness (${readiness.issues.length})`],
              ['lines', `Line items (${draft.lineItems.length})`],
              ['terms', 'Terms'],
              ['questionnaire', `Questionnaire (${draft.questionnaire.length})`],
              ['send', 'Send'],
            ] as Array<[Tab, string]>
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className={`px-3 py-1.5 rounded-t border-b-2 ${tab === k ? 'border-blue-700 text-blue-800 font-semibold' : 'border-transparent text-slate-600 hover:text-slate-900'}`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-auto p-4 text-xs">
          {tab === 'readiness' && (
            <div className="space-y-2">
              <p className="text-slate-500">
                Checked by code, not AI. Each item is something that would otherwise come back as an unusable quote — vendors
                picking their own units, GST-inclusive prices, freight "at actuals", per-kg prices nobody can convert.
              </p>
              {readiness.issues.length === 0 && (
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded text-emerald-900">No issues — this RFx is ready to send.</div>
              )}
              {readiness.issues.map((i: ReadinessIssue, idx) => {
                const S = SEV[i.severity];
                const Icon = S.icon;
                return (
                  <div key={idx} className={`p-2.5 border rounded ${S.cls}`}>
                    <div className="flex items-start gap-2">
                      <Icon className="w-4 h-4 shrink-0 mt-px" />
                      <div>
                        <div className="font-semibold">
                          {S.label} · {i.area}: <span className="font-normal">{i.message}</span>
                        </div>
                        <div className="opacity-80 mt-0.5">Why it matters: {i.why}</div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {tab === 'lines' && (
            <div className="space-y-2">
              <div className="overflow-x-auto">
                <table className="min-w-full border-collapse">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      {['#', 'Item code', 'Description', 'Size', 'Ply', 'Printing', 'Spec wt (kg)', 'Annual qty', 'UoM', ''].map((h) => (
                        <th key={h} className="px-1.5 py-1.5 text-left font-semibold whitespace-nowrap">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {draft.lineItems.map((l, idx) => (
                      <tr key={idx} className={`border-b border-slate-100 ${issueLines.has(l.line) ? 'bg-amber-50/60' : ''}`}>
                        <td className="px-1.5 py-1 font-mono text-slate-500">{l.line}</td>
                        {(['itemCode', 'description', 'size', 'ply', 'printDesc'] as const).map((k) => (
                          <td key={k} className="px-1 py-1">
                            <input
                              value={String(l[k] ?? '')}
                              onChange={(e: { target: { value: string } }) => setLine(idx, { [k]: e.target.value } as Partial<DraftLineItem>)}
                              className={`w-full px-1.5 py-0.5 border rounded ${String(l[k] ?? '').trim() ? 'border-slate-200' : 'border-amber-300 bg-amber-50'} ${k === 'description' ? 'min-w-[180px]' : 'min-w-[70px]'}`}
                            />
                          </td>
                        ))}
                        <td className="px-1 py-1">
                          <input
                            type="number"
                            step="0.001"
                            value={l.weightKg ?? ''}
                            onChange={(e: { target: { value: string } }) =>
                              setLine(idx, {
                                weightKg: e.target.value === '' ? null : Number(e.target.value),
                                weightSource: e.target.value === '' ? 'missing' : 'buyer',
                              })
                            }
                            className={`w-20 px-1.5 py-0.5 border rounded font-mono ${
                              l.weightSource === 'ai_suggested' ? 'border-violet-300 bg-violet-50' : l.weightKg ? 'border-slate-200' : 'border-amber-300 bg-amber-50'
                            }`}
                            title={l.weightSource === 'ai_suggested' ? 'Estimated by AI — confirm or edit' : ''}
                          />
                          {l.weightSource === 'ai_suggested' && <div className="text-[9px] text-violet-700">AI estimate</div>}
                        </td>
                        <td className="px-1 py-1">
                          <input
                            type="number"
                            value={l.annualQty ?? ''}
                            onChange={(e: { target: { value: string } }) => setLine(idx, { annualQty: e.target.value === '' ? null : Number(e.target.value) })}
                            className={`w-24 px-1.5 py-0.5 border rounded font-mono ${l.annualQty ? 'border-slate-200' : 'border-amber-300 bg-amber-50'}`}
                          />
                        </td>
                        <td className="px-1 py-1">
                          <input
                            value={l.uom}
                            onChange={(e: { target: { value: string } }) => setLine(idx, { uom: e.target.value })}
                            className={`w-16 px-1.5 py-0.5 border rounded ${l.uom?.trim() ? 'border-slate-200' : 'border-amber-300 bg-amber-50'}`}
                          />
                        </td>
                        <td className="px-1 py-1">
                          <button
                            type="button"
                            onClick={() =>
                              setDraft((d) => ({ ...d, lineItems: d.lineItems.filter((_, i) => i !== idx).map((x, i) => ({ ...x, line: i + 1 })) }))
                            }
                            className="p-1 text-slate-400 hover:text-red-700"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button
                type="button"
                onClick={() =>
                  setDraft((d) => ({
                    ...d,
                    lineItems: [
                      ...d.lineItems,
                      { line: d.lineItems.length + 1, itemCode: '', description: '', size: '', ply: '', construction: '', printDesc: '', weightKg: null, weightSource: 'missing', annualQty: null, uom: 'Nos', notes: '' },
                    ],
                  }))
                }
                className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 rounded hover:bg-slate-50"
              >
                <Plus className="w-3.5 h-3.5" /> Add line
              </button>
            </div>
          )}

          {tab === 'terms' && (
            <div className="grid md:grid-cols-2 gap-3 max-w-4xl">
              {(
                [
                  ['Category', draft.category, (v: string) => setDraft((d) => ({ ...d, category: v }))],
                  ['Buyer company', draft.buyerCompany, (v: string) => setDraft((d) => ({ ...d, buyerCompany: v }))],
                  ['Plant / delivery location', draft.plant, (v: string) => setDraft((d) => ({ ...d, plant: v }))],
                  ['Buyer name', draft.buyerName, (v: string) => setDraft((d) => ({ ...d, buyerName: v }))],
                  ['Submission deadline (e.g. 2026-12-12 17:00 IST)', draft.deadline, (v: string) => setDraft((d) => ({ ...d, deadline: v }))],
                  ['Contract period', draft.contractPeriod, (v: string) => setDraft((d) => ({ ...d, contractPeriod: v }))],
                ] as Array<[string, string, (v: string) => void]>
              ).map(([label, value, set]) => (
                <label key={label} className="block">
                  <span className="text-slate-600">{label}</span>
                  <input value={value} onChange={(e: { target: { value: string } }) => set(e.target.value)} className="mt-0.5 w-full px-2 py-1 border border-slate-300 rounded" />
                </label>
              ))}
              {(
                [
                  ['currency', 'Currency (one only)'],
                  ['priceBasis', 'Price basis'],
                  ['gstBasis', 'GST basis'],
                  ['freightBasis', 'Freight basis'],
                  ['payment', 'Payment terms'],
                  ['validity', 'Quote validity'],
                  ['releases', 'Release pattern'],
                  ['quality', 'Quality requirements'],
                  ['evaluation', 'Evaluation method'],
                ] as Array<[keyof RfxDraft['terms'], string]>
              ).map(([k, label]) => (
                <label key={k} className="block">
                  <span className="text-slate-600">{label}</span>
                  <input
                    value={draft.terms[k]}
                    onChange={(e: { target: { value: string } }) => setTerm(k, e.target.value)}
                    className={`mt-0.5 w-full px-2 py-1 border rounded ${draft.terms[k]?.trim() ? 'border-slate-300' : 'border-amber-300 bg-amber-50'}`}
                  />
                </label>
              ))}
              <label className="block md:col-span-2">
                <span className="text-slate-600">Scope</span>
                <textarea value={draft.scope} rows={2} onChange={(e: { target: { value: string } }) => setDraft((d) => ({ ...d, scope: e.target.value }))} className="mt-0.5 w-full px-2 py-1 border border-slate-300 rounded" />
              </label>
              <label className="block md:col-span-2">
                <span className="text-slate-600">Instructions to vendors</span>
                <textarea
                  value={draft.vendorInstructions}
                  rows={3}
                  onChange={(e: { target: { value: string } }) => setDraft((d) => ({ ...d, vendorInstructions: e.target.value }))}
                  className="mt-0.5 w-full px-2 py-1 border border-slate-300 rounded"
                />
              </label>
            </div>
          )}

          {tab === 'questionnaire' && (
            <table className="min-w-full border-collapse">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  {['ID', 'Question', 'Rule (measurable)', 'Type', ''].map((h) => (
                    <th key={h} className="px-1.5 py-1.5 text-left font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {draft.questionnaire.map((q, idx) => (
                  <tr key={idx} className="border-b border-slate-100">
                    <td className="px-1.5 py-1 font-mono">{q.id}</td>
                    <td className="px-1 py-1">
                      <input
                        value={q.question}
                        onChange={(e: { target: { value: string } }) =>
                          setDraft((d) => ({ ...d, questionnaire: d.questionnaire.map((x, i) => (i === idx ? { ...x, question: e.target.value } : x)) }))
                        }
                        className="w-full min-w-[220px] px-1.5 py-0.5 border border-slate-200 rounded"
                      />
                    </td>
                    <td className="px-1 py-1">
                      <input
                        value={q.rule}
                        onChange={(e: { target: { value: string } }) =>
                          setDraft((d) => ({ ...d, questionnaire: d.questionnaire.map((x, i) => (i === idx ? { ...x, rule: e.target.value } : x)) }))
                        }
                        className="w-full min-w-[200px] px-1.5 py-0.5 border border-slate-200 rounded"
                      />
                    </td>
                    <td className="px-1 py-1">
                      <select
                        value={q.type}
                        onChange={(e: { target: { value: string } }) =>
                          setDraft((d) => ({
                            ...d,
                            questionnaire: d.questionnaire.map((x, i) => (i === idx ? { ...x, type: e.target.value as typeof q.type } : x)),
                          }))
                        }
                        className="px-1 py-0.5 border border-slate-200 rounded bg-white"
                      >
                        {['mandatory', 'scored', 'info', 'optional', 'commercial'].map((t) => (
                          <option key={t}>{t}</option>
                        ))}
                      </select>
                    </td>
                    <td className="px-1 py-1">
                      <button
                        type="button"
                        onClick={() => setDraft((d) => ({ ...d, questionnaire: d.questionnaire.filter((_, i) => i !== idx) }))}
                        className="p-1 text-slate-400 hover:text-red-700"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {tab === 'send' && (
            <div className="space-y-3 max-w-4xl">
              <div className="space-y-1.5">
                <div className="font-semibold text-slate-700">Invited vendors</div>
                {draft.invitedVendors.map((v, idx) => (
                  <div key={idx} className="flex gap-2">
                    <input
                      value={v.name}
                      placeholder="Vendor name"
                      onChange={(e: { target: { value: string } }) =>
                        setDraft((d) => ({ ...d, invitedVendors: d.invitedVendors.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)) }))
                      }
                      className="flex-1 px-2 py-1 border border-slate-300 rounded"
                    />
                    <input
                      value={v.email}
                      placeholder="email@vendor.com"
                      onChange={(e: { target: { value: string } }) =>
                        setDraft((d) => ({ ...d, invitedVendors: d.invitedVendors.map((x, i) => (i === idx ? { ...x, email: e.target.value } : x)) }))
                      }
                      className={`flex-1 px-2 py-1 border rounded ${/@/.test(v.email) ? 'border-slate-300' : 'border-amber-300 bg-amber-50'}`}
                    />
                    <button
                      type="button"
                      onClick={() => setDraft((d) => ({ ...d, invitedVendors: d.invitedVendors.filter((_, i) => i !== idx) }))}
                      className="p-1 text-slate-400 hover:text-red-700"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => setDraft((d) => ({ ...d, invitedVendors: [...d.invitedVendors, { name: '', email: '' }] }))}
                  className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded hover:bg-slate-50"
                >
                  <Plus className="w-3.5 h-3.5" /> Add vendor
                </button>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => exportQuoteTemplate(draft)}
                  disabled={draft.lineItems.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-40"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" /> Download vendor quote template (Excel)
                </button>
                <button
                  type="button"
                  onClick={() => exportDraftJson(draft)}
                  disabled={draft.lineItems.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-40"
                  title="Same format as the RFx page import — import it there to make this draft the active RFx"
                >
                  <FileJson className="w-3.5 h-3.5" /> Download RFx (JSON for import)
                </button>
                <button
                  type="button"
                  disabled={!readiness.ready || draft.invitedVendors.length === 0}
                  onClick={() => setSent((s) => [{ at: new Date().toISOString(), rfxId: draftRfxId(draft), vendors: draft.invitedVendors.map((v) => v.name) }, ...s])}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium text-white bg-blue-700 hover:bg-blue-800 rounded disabled:opacity-40"
                  title={readiness.ready ? 'Simulated send (no email leaves the app)' : 'Resolve the blockers in Readiness first'}
                >
                  <Send className="w-3.5 h-3.5" /> Send to {draft.invitedVendors.length} vendor(s) (demo)
                </button>
              </div>
              {!readiness.ready && (
                <div className="p-2 bg-red-50 border border-red-200 rounded text-red-900">
                  Sending is blocked until the {blockers} blocker(s) in Readiness are fixed — that is the point: an RFx vendors can
                  misread produces the quote spreadsheet we are trying to kill.
                </div>
              )}
              {sent.length > 0 && (
                <div className="p-2 bg-emerald-50 border border-emerald-200 rounded text-emerald-900 space-y-0.5">
                  {sent.slice(0, 5).map((x) => (
                    <div key={x.at}>
                      ✓ {x.rfxId} sent (simulated) to {x.vendors.join(', ')} · {formatIstDateTime(x.at)}
                    </div>
                  ))}
                </div>
              )}

              <div className="space-y-2">
                <div className="font-semibold text-slate-700">Email preview</div>
                {draft.invitedVendors.length === 0 && <div className="text-slate-400">Add vendors to preview their emails.</div>}
                {draft.invitedVendors.map((v) => {
                  const e = draftVendorEmail(draft, v.name || 'Vendor');
                  return (
                    <div key={v.name + v.email} className="border border-slate-200 rounded p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="font-semibold">{v.name || 'Vendor'}</div>
                          <div className="text-slate-500">
                            To: {v.email || '—'} · Subject: {e.subject}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            navigator.clipboard?.writeText(`To: ${v.email}\nSubject: ${e.subject}\n\n${e.body}`).then(() => setCopied(v.name)).catch(() => undefined)
                          }
                          className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded hover:bg-slate-50"
                        >
                          <Copy className="w-3 h-3" /> {copied === v.name ? 'Copied' : 'Copy'}
                        </button>
                      </div>
                      <pre className="mt-2 whitespace-pre-wrap font-sans text-slate-800">{e.body}</pre>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
