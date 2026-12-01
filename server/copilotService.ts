/**
 * RFx co-pilot: one Gemini call per buyer message. It updates a structured draft RFx and asks the
 * clarifying questions that prevent unusable vendor quotes later (units, spec weight, GST, freight...).
 * It never invents quantities or prices; any spec weight it suggests is marked "ai_suggested".
 */
import { Type, type Schema } from '@google/genai';
import type { CopilotResponse, CopilotTurn, RfxDraft } from '../src/types/copilot.ts';
import { callJson, PLAN_MODELS } from './analystService.ts';

const lineSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    line: { type: Type.INTEGER },
    itemCode: { type: Type.STRING },
    description: { type: Type.STRING },
    size: { type: Type.STRING },
    ply: { type: Type.STRING },
    construction: { type: Type.STRING },
    printDesc: { type: Type.STRING },
    weightKg: { type: Type.NUMBER, nullable: true },
    weightSource: { type: Type.STRING, enum: ['buyer', 'ai_suggested', 'missing'] },
    annualQty: { type: Type.INTEGER, nullable: true },
    uom: { type: Type.STRING },
    notes: { type: Type.STRING },
  },
  required: ['line', 'itemCode', 'description', 'size', 'ply', 'construction', 'printDesc', 'weightKg', 'weightSource', 'annualQty', 'uom', 'notes'],
};

const draftSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    rfxTitle: { type: Type.STRING },
    category: { type: Type.STRING },
    scope: { type: Type.STRING },
    buyerCompany: { type: Type.STRING },
    plant: { type: Type.STRING },
    buyerName: { type: Type.STRING },
    deadline: { type: Type.STRING },
    contractPeriod: { type: Type.STRING },
    terms: {
      type: Type.OBJECT,
      properties: {
        currency: { type: Type.STRING },
        priceBasis: { type: Type.STRING },
        gstBasis: { type: Type.STRING },
        freightBasis: { type: Type.STRING },
        payment: { type: Type.STRING },
        validity: { type: Type.STRING },
        releases: { type: Type.STRING },
        quality: { type: Type.STRING },
        evaluation: { type: Type.STRING },
      },
      required: ['currency', 'priceBasis', 'gstBasis', 'freightBasis', 'payment', 'validity', 'releases', 'quality', 'evaluation'],
    },
    lineItems: { type: Type.ARRAY, items: lineSchema },
    questionnaire: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING },
          question: { type: Type.STRING },
          rule: { type: Type.STRING },
          type: { type: Type.STRING, enum: ['mandatory', 'scored', 'info', 'optional', 'commercial'] },
        },
        required: ['id', 'question', 'rule', 'type'],
      },
    },
    vendorInstructions: { type: Type.STRING },
    invitedVendors: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: { name: { type: Type.STRING }, email: { type: Type.STRING } },
        required: ['name', 'email'],
      },
    },
  },
  required: ['rfxTitle', 'category', 'scope', 'buyerCompany', 'plant', 'buyerName', 'deadline', 'contractPeriod', 'terms', 'lineItems', 'questionnaire', 'vendorInstructions', 'invitedVendors'],
};

const responseSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    reply: { type: Type.STRING },
    clarifyingQuestions: { type: Type.ARRAY, items: { type: Type.STRING } },
    draft: draftSchema,
  },
  required: ['reply', 'clarifyingQuestions', 'draft'],
};

export async function copilotTurn(params: {
  messages: CopilotTurn[];
  draft: RfxDraft | null;
  readinessIssues: string[];
}): Promise<{ result: CopilotResponse; model: string }> {
  const { messages, draft, readinessIssues } = params;
  const today = new Date().toISOString().slice(0, 10);
  const prompt = `You are an RFx co-pilot for a category buyer in an Indian manufacturing company. Today is ${today}.
You help the buyer turn a plain-language need into a precise RFx that vendors cannot misread.

YOUR JOB EACH TURN
1. Update the draft RFx with everything the buyer has said (keep everything already in the draft unless the buyer changes it).
2. Ask at most 3 short clarifying questions — only the ones that matter most right now. Prioritise what causes unusable quotes later:
   unit of measure per line, annual quantity, size and board/ply spec, spec weight (needed to convert ₹/kg quotes),
   printing (plain / number of colours), currency (one currency only), GST basis (prices excl. GST), freight basis
   (delivered to plant preferred), payment terms, quote validity, release pattern (e.g. monthly = annual ÷ 12), deadline.
3. reply: 1-3 friendly sentences saying what you changed and what is still needed.

RULES
- NEVER invent quantities, prices, vendors, emails or deadlines. Leave unknown fields empty ("" or null) and ask.
- Spec weight: use the buyer's value (weightSource "buyer"). You MAY estimate a corrugated box weight from size + board
  construction only if the buyer asks you to or agrees; then set weightSource "ai_suggested" and say it must be confirmed.
  Otherwise weightKg null and weightSource "missing".
- Line numbers start at 1 and are sequential. itemCode: keep the buyer's codes; if none, leave "".
- Sensible defaults you MAY propose (and say so in reply): currency "INR only"; priceBasis "Per UoM, excluding GST,
  delivered to plant"; gstBasis "Exclusive — GST extra as applicable"; validity "Minimum 90 days"; evaluation "Technical
  qualification (questionnaire) then L1 landed cost; split award possible".
- Questionnaire: propose a standard supplier questionnaire for the category with measurable rules, e.g.
  Q1 ISO 9001 certificate valid on award date (mandatory, attach copy); Q2 in-house testing lab (mandatory, Y/N);
  Q3 customer rejection rate last 12 months < 5,000 ppm (mandatory); Q4 on-time delivery >= 95% (scored);
  Q5 monthly capacity (scored); Q6 plant distance (info); Q7 FSC/recycled content (optional); Q8 accept payment terms
  (commercial); Q9 lead time (scored); Q10 backup plant (scored); Q11 MSME status (info: Micro/Small must be paid within 45 days).
- vendorInstructions: short instructions telling vendors to quote in the attached template, one price per line per UoM,
  in the stated currency, excluding GST, stating any deviation from spec explicitly, and attaching certificates.
- Keep line items in the order the buyer gives them. If the buyer pastes a table, parse every row.

READINESS CHECK (done by code on the current draft — use it to decide what to ask next):
${readinessIssues.length ? readinessIssues.map((i) => `- ${i}`).join('\n') : '- (no issues)'}

CURRENT DRAFT (JSON):
${draft ? JSON.stringify(draft).slice(0, 40000) : '(empty — start a new draft)'}

CONVERSATION:
${messages.slice(-12).map((m) => `${m.role.toUpperCase()}: ${m.text.slice(0, 4000)}`).join('\n')}`;

  const { data, model } = await callJson<CopilotResponse>(prompt, responseSchema, {
    models: PLAN_MODELS,
    lowThinking: true,
    budgetMs: 60000,
  });
  const d = data.draft;
  d.lineItems = (d.lineItems || []).map((l, i) => ({
    ...l,
    line: i + 1,
    weightKg: typeof l.weightKg === 'number' && l.weightKg > 0 ? l.weightKg : null,
    weightSource: typeof l.weightKg === 'number' && l.weightKg > 0 ? l.weightSource || 'buyer' : 'missing',
  }));
  return {
    result: {
      reply: data.reply || '',
      clarifyingQuestions: (data.clarifyingQuestions || []).slice(0, 3),
      draft: d,
    },
    model,
  };
}
