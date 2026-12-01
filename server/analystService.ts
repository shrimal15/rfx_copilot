/**
 * Analyst — two small Gemini calls:
 *   1) PLAN:    question → which deterministic operations to run (no numbers, no maths)
 *   2) NARRATE: computed results → short answer that may only quote numbers from the results
 * All calculations happen in src/utils/analystOps.ts (deterministic code).
 */
import { GoogleGenAI, Type, type Schema } from '@google/genai';
import type { AnalystContext, AnalystNarration, AnalystPlan } from '../src/types/analyst.ts';

const MODEL = 'gemini-4-hydrogen';
const FAST_MODEL = 'gemini-3.1-flash-lite';
// Free-tier fallbacks tried in order when a model is busy (503/429). Unknown model IDs are skipped.
// Override with ANALYST_MODELS="model-a,model-b" if your account lists different names.
const EXTRA_MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash'];
const ENV_MODELS = (process.env.ANALYST_MODELS || '').split(',').map((m) => m.trim()).filter(Boolean);
export const PLAN_MODELS = ENV_MODELS.length ? ENV_MODELS : [MODEL, ...EXTRA_MODELS, FAST_MODEL];
const NARRATE_MODELS = ENV_MODELS.length ? ENV_MODELS : [FAST_MODEL, ...EXTRA_MODELS, MODEL];

function isModelMissing(err: unknown): boolean {
  const e = err as { status?: number; code?: number; message?: string };
  const msg = String(e?.message || err).toLowerCase();
  return e?.status === 404 || e?.code === 404 || /not found|is not supported|unknown model|does not exist|404/.test(msg);
}
const TIMEOUT_MS = 25000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function isRetryable(err: unknown): boolean {
  const e = err as { status?: number; code?: number; message?: string; name?: string };
  const msg = String(e?.message || err).toLowerCase();
  return (
    e?.status === 429 ||
    e?.code === 429 ||
    e?.status === 503 ||
    e?.code === 503 ||
    e?.name === 'TimeoutError' ||
    e?.name === 'AbortError' ||
    /429|resource_exhausted|rate limit|quota|503|unavailable|high demand|timeout|timed out/.test(msg)
  );
}

export async function callJson<T>(
  prompt: string,
  schema: Schema,
  opts: { models: string[]; lowThinking?: boolean; budgetMs?: number }
): Promise<{ data: T; model: string }> {
  const deadline = Date.now() + (opts.budgetMs ?? 45000);
  const remaining = () => deadline - Date.now();
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    const err = new Error('GEMINI_API_KEY is not configured on the server.') as Error & { status?: number };
    err.status = 500;
    throw err;
  }
  const ai = new GoogleGenAI({ apiKey, httpOptions: { headers: { 'User-Agent': 'aistudio-build' } } });

  let thinkingSupported = Boolean(opts.lowThinking);
  const attempt = async (model: string) => {
    let lastErr: unknown = null;
    for (let i = 0; i < 2; i++) {
      try {
        if (remaining() < 3000) throw Object.assign(new Error('time budget exhausted'), { status: 503 });
        const config: Record<string, unknown> = {
          abortSignal: AbortSignal.timeout(Math.min(TIMEOUT_MS, remaining())),
          responseMimeType: 'application/json',
          responseSchema: schema,
          temperature: 0.1,
        };
        // Planning is a simple routing task: ask for minimal thinking (faster). If the model
        // doesn't accept the setting, retry once without it.
        if (thinkingSupported) config.thinkingConfig = { thinkingLevel: 'low' };
        let response;
        try {
          response = await ai.models.generateContent({
            model,
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            config,
          });
        } catch (e) {
          const m = String((e as { message?: string })?.message || e).toLowerCase();
          if (thinkingSupported && /thinking|invalid argument|400/.test(m)) {
            thinkingSupported = false;
            delete config.thinkingConfig;
            response = await ai.models.generateContent({
              model,
              contents: [{ role: 'user', parts: [{ text: prompt }] }],
              config,
            });
          } else {
            throw e;
          }
        }
        const text = response.text;
        if (!text) throw new Error('Gemini returned an empty response.');
        return { data: JSON.parse(text) as T, model };
      } catch (err) {
        lastErr = err;
        if (isRetryable(err) && i < 1 && remaining() > 8000) {
          await sleep(2000);
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  };

  let lastErr: unknown = null;
  for (const model of opts.models) {
    if (remaining() < 3000) break;
    try {
      return await attempt(model);
    } catch (err) {
      lastErr = err;
      if (!isRetryable(err) && !isModelMissing(err)) throw err;
    }
  }
  const e = new Error(
    'Gemini is busy right now (high demand on all available models). This is temporary on Google\'s side — wait a minute and press Retry.'
  ) as Error & { status?: number };
  e.status = 503;
  console.error('Analyst: all models failed', lastErr);
  throw e;
}

// ---------------------------------------------------------------------------
// PLAN
// ---------------------------------------------------------------------------

const OP_NAMES = [
  'split_award',
  'single_vendor_award',
  'compare',
  'vendor_summary',
  'line_comparison',
  'uncertain_values',
  'source_lookup',
  'questionnaire',
  'savings_vs_last_year',
  'clarification_items',
];

const planSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    intent: { type: Type.STRING },
    clarifyingQuestion: { type: Type.STRING, nullable: true },
    operations: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING },
          op: { type: Type.STRING, enum: OP_NAMES },
          label: { type: Type.STRING },
          params: {
            type: Type.OBJECT,
            properties: {
              vendorIds: { type: Type.ARRAY, items: { type: Type.STRING } },
              excludeVendorIds: { type: Type.ARRAY, items: { type: Type.STRING } },
              vendorId: { type: Type.STRING },
              lines: { type: Type.ARRAY, items: { type: Type.INTEGER } },
              ply: { type: Type.INTEGER },
              keyword: { type: Type.STRING },
              printed: { type: Type.BOOLEAN },
              qualityClearedOnly: { type: Type.BOOLEAN },
              excludeSpecDeviations: { type: Type.BOOLEAN },
              excludeUnconfirmed: { type: Type.BOOLEAN },
              maxVendors: { type: Type.INTEGER },
              fxUsdInr: { type: Type.NUMBER },
              assumedFreightPercentForUnknown: { type: Type.NUMBER },
              metric: { type: Type.STRING, enum: ['landed', 'unit', 'annual'] },
              topic: { type: Type.STRING },
              leftOpId: { type: Type.STRING },
              rightOpId: { type: Type.STRING },
            },
          },
        },
        required: ['id', 'op', 'label', 'params'],
      },
    },
    chart: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        type: { type: Type.STRING, enum: ['bar', 'grouped_bar', 'none'] },
        fromOpId: { type: Type.STRING },
        title: { type: Type.STRING },
      },
      required: ['type', 'fromOpId', 'title'],
    },
    offerAwardExport: { type: Type.BOOLEAN },
  },
  required: ['intent', 'operations', 'offerAwardExport'],
};

export async function planAnalystQuestion(params: {
  question: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  context: AnalystContext;
}): Promise<{ plan: AnalystPlan; model: string }> {
  const { question, history, context } = params;
  const prompt = `You are the planning step of a procurement analyst tool. You DO NOT calculate anything and you NEVER state numbers.
You choose which deterministic operations the app should run to answer the buyer's question. The app runs them with exact code.

RFx: ${context.rfxId} (${context.category}). Currencies quoted: ${context.currenciesQuoted.join(', ') || 'INR'}.
Vendors (use these exact vendorId values):
${context.vendors.map((v) => `- ${v.vendorId} = ${v.name} | quality gate: ${v.gate ?? 'n/a'} | responded: ${v.hasResponse}`).join('\n')}
Lines (line:description, ply, print):
${context.lines.map((l) => `${l.line}:${l.description}, ${l.ply}p, ${l.print}`).join('; ')}

OPERATIONS (params in brackets; all optional unless stated):
- split_award: cheapest landed vendor per line. [qualityClearedOnly, excludeSpecDeviations, excludeUnconfirmed, excludeVendorIds, vendorIds, maxVendors, fxUsdInr, assumedFreightPercentForUnknown, lines, ply, keyword, printed]
- single_vendor_award: everything to one vendor. [vendorId (required), lines, ply, keyword, fxUsdInr]
- compare: difference between two earlier operations' totals; flags if not like-for-like. [leftOpId, rightOpId (required)]
- vendor_summary: quality gate result + reasons, lines priced, totals, key flags per vendor. [vendorIds]
- line_comparison: price table per line across vendors. [metric landed|unit|annual, lines, ply, keyword, printed, vendorIds, fxUsdInr]
- uncertain_values: values needing review or inferred, with reasons. [vendorId, vendorIds, lines]
- source_lookup: exact vendor source text for a topic or line (discount, freight, gst, exchange rate, payment, validity, moq, one-time charges, spec deviation, rate rules / last year). [vendorId (required), topic, lines]
- questionnaire: questionnaire answers and pass/fail per vendor. [vendorIds]
- savings_vs_last_year: new award vs last year's contract prices. [qualityClearedOnly, excludeSpecDeviations, lines, ply, keyword]
- clarification_items: everything to ask each vendor (missing lines, unclear values, missing documents, gate issues). [vendorIds, vendorId]

PLANNING RULES
- Use ids "op1", "op2", ... Max 6 operations. Labels are short and human-readable (e.g. "Split award, quality-cleared only").
- "Cost of the quality filter" / "what does quality cost us": split_award (qualityClearedOnly false) + split_award (qualityClearedOnly true) + compare.
- "versus awarding everything to X" / "vs single vendor": split_award + single_vendor_award + compare (left = split, right = single vendor).
- What-if exchange rate ("rupee moves to 92", "USD at 90"): split_award base + split_award with fxUsdInr + compare. Keep the other filters identical in both.
- "Limit to N vendors": split_award with maxVendors N (and a plain split_award + compare if they ask what it costs).
- "Exclude spec deviations": split_award with excludeSpecDeviations true (+ base and compare if they ask whether the award changes).
- Unless the buyer says otherwise, follow the RFx evaluation rule: award questions use qualityClearedOnly true. If they say "ignore quality" or "all vendors", use false.
- "Which vendors cleared/passed/qualified (quality, questionnaire, gate)" and "why did others fail": vendor_summary + questionnaire. Nothing else.
- Use ONLY the operations needed for the question. NEVER add clarification_items unless the buyer explicitly asks to draft emails, contact vendors, or what to ask / what is missing.
- "Which numbers are you least sure about": uncertain_values. "Where did X's discount come from": source_lookup with vendorId and topic.
- "Chart"/"graph"/"plot": set chart with type bar (one series) or grouped_bar (several vendors), fromOpId = the op with the data. Otherwise chart = null.
- "Draft clarification emails" / "what do we need to ask": clarification_items.
- "Export"/"recommendation"/"award" questions: offerAwardExport = true.
- For 7-ply questions use ply 7; for keywords like "OTG", "tray", "pallet" use keyword.
- Only set clarifyingQuestion (and return no operations) if the question truly cannot be mapped to the operations. Prefer a reasonable default and say so in the label.

CONVERSATION SO FAR (for follow-ups like "and without Westcoast?"):
${history.slice(-6).map((h) => `${h.role.toUpperCase()}: ${h.text.slice(0, 600)}`).join('\n') || '(none)'}

BUYER QUESTION: ${question}`;

  const { data, model } = await callJson<AnalystPlan>(prompt, planSchema, { models: PLAN_MODELS, lowThinking: true, budgetMs: 45000 });
  const plan: AnalystPlan = {
    intent: data.intent || '',
    clarifyingQuestion: data.clarifyingQuestion || null,
    operations: Array.isArray(data.operations) ? data.operations.slice(0, 6).map((o, i) => ({ ...o, id: o.id || `op${i + 1}`, params: o.params || {} })) : [],
    chart: data.chart && data.chart.type !== 'none' ? data.chart : null,
    offerAwardExport: Boolean(data.offerAwardExport),
  };
  return { plan, model };
}

// ---------------------------------------------------------------------------
// NARRATE
// ---------------------------------------------------------------------------

const narrationSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    answer: { type: Type.STRING },
    keyNumbers: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: { label: { type: Type.STRING }, value: { type: Type.STRING } },
        required: ['label', 'value'],
      },
    },
    followUps: { type: Type.ARRAY, items: { type: Type.STRING } },
    clarificationEmails: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          vendorName: { type: Type.STRING },
          subject: { type: Type.STRING },
          body: { type: Type.STRING },
        },
        required: ['vendorName', 'subject', 'body'],
      },
    },
  },
  required: ['answer', 'keyNumbers', 'followUps', 'clarificationEmails'],
};

function addWorkingDays(d: Date, n: number): Date {
  const x = new Date(d);
  let added = 0;
  while (added < n) {
    x.setDate(x.getDate() + 1);
    const day = x.getDay();
    if (day !== 0 && day !== 6) added += 1;
  }
  return x;
}

const fmtDate = (d: Date) =>
  d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).replace(/ /g, '-');

export async function narrateAnalystResults(params: {
  question: string;
  rfxId: string;
  buyerName: string;
  results: unknown;
}): Promise<{ narration: AnalystNarration; model: string }> {
  const { question, results, rfxId, buyerName } = params;
  const today = new Date();
  const replyBy = fmtDate(addWorkingDays(today, 3));
  const prompt = `Today is ${fmtDate(today)}. You are a senior procurement analyst writing for a category buyer. The app has ALREADY calculated everything with exact code.
Write a short, direct answer to the buyer's question using ONLY the results below.

STRICT RULES
1. Every number you write must appear in the results (summary values, table cells, assumptions or warnings). Copy it; do not recompute, round differently, add or subtract.
   Money: prefer the provided *_crore and *_lakh fields when they exist (write "₹3.863 Cr", "₹14.4 lakh"); otherwise write rupees exactly as given (e.g. "₹7,21,190").
2. If a result has warnings, mention the important ones plainly (e.g. not like-for-like, lines excluded, unconfirmed values, provisional award). Never hide them.
3. If winning values still need review, say the recommendation is provisional until they are confirmed. Do not recommend awarding on unconfirmed data.
4. Lead with the answer in one sentence. Then 2-5 short bullets. Max ~170 words. Plain language, no jargon. Use "**bold**" sparingly.
5. keyNumbers: 2-4 headline figures that answer THIS question, copied exactly from the results (label + value with ₹/Cr/lakh/% as appropriate). For quality-gate questions use the vendor counts / eligible vendors, not money. Return an empty list if no figure is relevant.
5b. If there is a vendor_summary or questionnaire result, name EVERY vendor with its gate result (PASS / PASS WITH WARNINGS / FAIL / UNVERIFIED) and its main reason in plain words.
6. followUps: 2-3 short, useful next questions the buyer could ask.
7. If there is a clarification_items result: write one email per vendor with issues in clarificationEmails — polite, specific, numbered list of what you need, ask for a reply by ${replyBy}, sign off as ${buyerName || 'the buyer'}, reference RFx ${rfxId}. Do not invent prices. Otherwise return an empty list.
8. If an operation has an "error", say briefly what could not be calculated.

BUYER QUESTION: ${question}

RESULTS (JSON):
${JSON.stringify(results).slice(0, 60000)}`;

  const { data, model } = await callJson<AnalystNarration>(prompt, narrationSchema, { models: NARRATE_MODELS, lowThinking: true, budgetMs: 30000 });
  return {
    narration: {
      answer: data.answer || '',
      keyNumbers: Array.isArray(data.keyNumbers) ? data.keyNumbers.slice(0, 4) : [],
      followUps: Array.isArray(data.followUps) ? data.followUps.slice(0, 3) : [],
      clarificationEmails: Array.isArray(data.clarificationEmails) ? data.clarificationEmails : [],
    },
    model,
  };
}
