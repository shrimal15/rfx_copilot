import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import type {
  AttachmentDoc,
  ExtractionFileProgress,
  QuestionnaireAnswerDoc,
  ResponseDoc,
  RfxDoc,
  VendorDoc,
  VendorTermsDoc,
} from '../src/types/rfx.ts';
import type {
  ExtractApiResponse,
  ExtractRequestPayload,
} from '../src/types/extraction.ts';
import { formatIstDateTime, sanitizeFirestoreId } from '../src/utils/formatters.ts';
import { buildExtractionSaveBundle } from '../src/utils/extractionEvaluator.ts';
import { detectMissingAttachments } from '../src/utils/missingAttachments.ts';
import { extractAttachmentWithGemini } from './extractService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface FirebaseConfigFile {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId?: string;
  storageBucket?: string;
  messagingSenderId?: string;
}

let cachedDb: Firestore | null = null;
const activeResponseJobs = new Set<string>();

export class StepError extends Error {
  status: number;
  step: string;

  constructor(message: string, step: string, status = 500) {
    super(message);
    this.step = step;
    this.status = status;
  }
}

export function getServerFirestore(): Firestore {
  if (cachedDb) return cachedDb;
  const configPath = path.resolve(__dirname, '../firebase-applet-config.json');
  const raw = fs.readFileSync(configPath, 'utf8');
  const config = JSON.parse(raw) as FirebaseConfigFile;
  const app = getApps().length ? getApp() : initializeApp(config);
  cachedDb = config.firestoreDatabaseId
    ? getFirestore(app, config.firestoreDatabaseId)
    : getFirestore(app);
  return cachedDb;
}

function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return value;
}

function makeAuditId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return sanitizeFirestoreId(`aud_${Date.now()}_${rand}`);
}

async function appendServerAuditLog(
  db: Firestore,
  params: {
    ownerUid: string;
    actor: 'system' | 'buyer';
    action: string;
    entityType: string;
    entityId: string;
    after?: unknown;
    note?: string | null;
  }
): Promise<void> {
  const auditId = makeAuditId();
  await setDoc(doc(db, 'auditLog', auditId), {
    auditId,
    timestamp: new Date().toISOString(),
    actor: params.actor,
    action: params.action,
    entityType: params.entityType,
    entityId: params.entityId,
    before: null,
    after:
      params.after === undefined || params.after === null
        ? null
        : JSON.stringify(params.after).slice(0, 19000),
    note: params.note ?? null,
    ownerUid: params.ownerUid,
    createdAt: serverTimestamp(),
  });
}

async function loadAttachmentWithChunks(
  db: Firestore,
  att: AttachmentDoc
): Promise<AttachmentDoc> {
  const chunksSnap = await getDocs(
    collection(db, 'attachments', att.attachmentId, 'chunks')
  );
  if (chunksSnap.empty) {
    return att;
  }

  const chunkEntries = chunksSnap.docs.map((d) => {
    const data = d.data() as {
      index?: number;
      chunkIndex?: number;
      seq?: number;
      data?: string;
      chunk?: string;
      dataBase64?: string;
    };
    const numericSuffix = Number(d.id.match(/(\d+)$/)?.[1] ?? 0);
    const order =
      typeof data.chunkIndex === 'number'
        ? data.chunkIndex
        : typeof data.index === 'number'
          ? data.index
          : typeof data.seq === 'number'
            ? data.seq
            : numericSuffix;
    const content = data.dataBase64 ?? data.data ?? data.chunk ?? '';
    return { order, content };
  });

  chunkEntries.sort((a, b) => a.order - b.order);
  const joined = chunkEntries.map((c) => c.content).join('');

  return {
    ...att,
    dataBase64: joined || att.dataBase64 || '',
  };
}

async function loadResponseContext(db: Firestore, responseId: string) {
  // 1. Load response
  let respSnap;
  try {
    respSnap = await getDoc(doc(db, 'responses', responseId));
  } catch (err) {
    throw new StepError(
      err instanceof Error ? err.message : 'Failed to read response from Firestore.',
      'load_response',
      500
    );
  }
  if (!respSnap.exists()) {
    throw new StepError(
      `Response "${responseId}" not found in Firestore.`,
      'load_response',
      404
    );
  }
  const response = respSnap.data() as ResponseDoc;
  const ownerUid = response.ownerUid || 'demo_workspace';

  // 2. Load RFx
  let rfx: RfxDoc | null = null;
  try {
    const rfxDocSnap = await getDoc(
      doc(db, 'rfx', sanitizeFirestoreId(response.rfxId))
    );
    if (rfxDocSnap.exists()) {
      rfx = rfxDocSnap.data() as RfxDoc;
    } else {
      const rfxQuerySnap = await getDocs(
        query(collection(db, 'rfx'), where('rfxId', '==', response.rfxId))
      );
      if (!rfxQuerySnap.empty) {
        rfx = rfxQuerySnap.docs[0].data() as RfxDoc;
      }
    }
  } catch (err) {
    throw new StepError(
      err instanceof Error ? err.message : 'Failed to read RFx from Firestore.',
      'load_rfx',
      500
    );
  }
  if (!rfx) {
    throw new StepError(
      `Active RFx "${response.rfxId}" not found in Firestore.`,
      'load_rfx',
      404
    );
  }

  // 3. Load Vendor
  let vendor: VendorDoc | null = null;
  try {
    const vDocSnap = await getDoc(
      doc(db, 'vendors', sanitizeFirestoreId(`${response.rfxId}_${response.vendorId}`))
    );
    if (vDocSnap.exists()) {
      vendor = vDocSnap.data() as VendorDoc;
    } else {
      const vQuerySnap = await getDocs(
        query(collection(db, 'vendors'), where('vendorId', '==', response.vendorId))
      );
      if (!vQuerySnap.empty) {
        vendor = vQuerySnap.docs[0].data() as VendorDoc;
      }
    }
  } catch (err) {
    throw new StepError(
      err instanceof Error ? err.message : 'Failed to read vendor from Firestore.',
      'load_vendor',
      500
    );
  }

  if (!vendor) {
    const invited = rfx.invitedVendors.find((iv) => iv.vendorId === response.vendorId);
    vendor = {
      vendorId: response.vendorId,
      rfxId: rfx.rfxId,
      name: invited?.name || response.vendorId,
      city: invited?.city || '',
      contactEmail: invited?.contactEmail || response.fromAddress,
      status: 'Received',
      ownerUid,
    };
  }

  // 4. Load Attachments (including chunks subcollection)
  let attachments: AttachmentDoc[] = [];
  try {
    const attQuerySnap = await getDocs(
      query(collection(db, 'attachments'), where('responseId', '==', responseId))
    );
    const attById = new Map<string, AttachmentDoc>();
    for (const d of attQuerySnap.docs) {
      const att = d.data() as AttachmentDoc;
      attById.set(att.attachmentId || d.id, att);
    }

    for (const attId of response.attachmentIds || []) {
      if (!attById.has(attId)) {
        const s = await getDoc(doc(db, 'attachments', attId));
        if (s.exists()) {
          const att = s.data() as AttachmentDoc;
          attById.set(att.attachmentId || s.id, att);
        }
      }
    }

    const orderedAtts: AttachmentDoc[] = [];
    for (const attId of response.attachmentIds || []) {
      const found = attById.get(attId);
      if (found) {
        orderedAtts.push(found);
        attById.delete(attId);
      }
    }
    for (const leftover of attById.values()) {
      orderedAtts.push(leftover);
    }

    attachments = await Promise.all(
      orderedAtts.map((att) => loadAttachmentWithChunks(db, att))
    );
  } catch (err) {
    throw new StepError(
      err instanceof Error
        ? err.message
        : 'Failed to load attachments from Firestore.',
      'load_attachments',
      500
    );
  }

  // 5. Load existing vendorTerms and historical questionnaire answers
  let existingVendorTerms: VendorTermsDoc | null = null;
  let historicalAnswers: QuestionnaireAnswerDoc[] = [];
  try {
    const termsSnap = await getDoc(
      doc(db, 'vendorTerms', sanitizeFirestoreId(`${rfx.rfxId}_${vendor.vendorId}`))
    );
    if (termsSnap.exists()) {
      existingVendorTerms = termsSnap.data() as VendorTermsDoc;
    }
    const qaSnap = await getDocs(
      query(
        collection(db, 'questionnaireAnswers'),
        where('source', '==', "previous year's records")
      )
    );
    historicalAnswers = qaSnap.docs.map((d) => d.data() as QuestionnaireAnswerDoc);
  } catch (err) {
    throw new StepError(
      err instanceof Error
        ? err.message
        : 'Failed to load vendor terms or historical questionnaire data.',
      'load_context',
      500
    );
  }

  return {
    ownerUid,
    response,
    rfx,
    vendor,
    attachments,
    existingVendorTerms,
    historicalAnswers,
  };
}

async function runBackgroundExtraction(params: {
  db: Firestore;
  ownerUid: string;
  response: ResponseDoc;
  rfx: RfxDoc;
  vendor: VendorDoc;
  attachments: AttachmentDoc[];
  existingVendorTerms: VendorTermsDoc | null;
  historicalAnswers: QuestionnaireAnswerDoc[];
  queue: Array<{ id: string; fileName: string; attachment: AttachmentDoc | null }>;
  progress: ExtractionFileProgress[];
}): Promise<void> {
  const {
    db,
    ownerUid,
    response,
    rfx,
    vendor,
    attachments,
    existingVendorTerms,
    historicalAnswers,
    queue,
    progress,
  } = params;

  const respRef = doc(db, 'responses', response.responseId);
  const fileResults: ExtractApiResponse[] = [];
  let modelUsed = 'gemini-4-hydrogen';

  try {
    const rfxPayload: ExtractRequestPayload['rfx'] = {
      rfxId: rfx.rfxId,
      category: rfx.category,
      scope: rfx.scope,
      contractPeriod: rfx.contractPeriod,
      deadline: rfx.deadline ? formatIstDateTime(rfx.deadline) : null,
      terms: rfx.terms,
      questionnaire: rfx.questionnaire,
      lineItems: rfx.lineItems,
    };

    for (let i = 0; i < queue.length; i++) {
      const task = queue[i];
      progress[i] = {
        ...progress[i],
        state: 'processing',
        detail: 'Extracting with Gemini...',
      };
      await updateDoc(respRef, {
        status: 'Processing',
        filesDone: i,
        filesTotal: queue.length,
        currentFile: task.fileName,
        fileProgress: progress,
        updatedAt: serverTimestamp(),
      });

      const payload: ExtractRequestPayload = {
        rfx: rfxPayload,
        vendor: {
          vendorId: vendor.vendorId,
          name: vendor.name,
        },
        email: {
          responseId: response.responseId,
          fromAddress: response.fromAddress,
          subject: response.subject,
          receivedAt: response.receivedAt,
          emailBody: response.emailBody,
        },
        attachment: task.attachment
          ? {
              attachmentId: task.attachment.attachmentId,
              fileName: task.attachment.fileName,
              mimeType: task.attachment.mimeType,
              kind: task.attachment.kind,
              dataBase64: task.attachment.dataBase64,
            }
          : null,
      };

      try {
        const res = await extractAttachmentWithGemini(payload);
        modelUsed = res.modelUsed;
        fileResults.push(res);

        progress[i] = {
          ...progress[i],
          state: 'done',
          detail: `${res.extraction.priceItems.length} item(s)${
            res.retryCount > 0 ? ` · ${res.retryCount} retry` : ''
          }`,
        };

        await updateDoc(respRef, {
          status: 'Processing',
          filesDone: i + 1,
          filesTotal: queue.length,
          currentFile: queue[i + 1]?.fileName ?? null,
          fileProgress: progress,
          updatedAt: serverTimestamp(),
        });
      } catch (fileErr) {
        const errMsg =
          fileErr instanceof Error
            ? fileErr.message
            : `Gemini extraction failed on ${task.fileName}`;
        progress[i] = {
          ...progress[i],
          state: 'error',
          detail: errMsg.slice(0, 120),
        };
        throw new Error(`[${task.fileName}] ${errMsg}`);
      }
    }

    const bundle = buildExtractionSaveBundle({
      ownerUid,
      rfx,
      vendor,
      responseId: response.responseId,
      responseEmail: {
        emailBody: response.emailBody,
        subject: response.subject,
      },
      uploadedAttachments: attachments.map((a) => ({
        fileName: a.fileName,
        kind: a.kind,
      })),
      fileResults,
      existingVendorTerms,
      historicalAnswers,
    });

    // Delete prior extraction records for this responseId
    const qvSnap = await getDocs(
      query(collection(db, 'quoteValues'), where('responseId', '==', response.responseId))
    );
    for (let i = 0; i < qvSnap.docs.length; i += 400) {
      const batch = writeBatch(db);
      qvSnap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }

    const docSnap = await getDocs(
      query(collection(db, 'documents'), where('responseId', '==', response.responseId))
    );
    for (let i = 0; i < docSnap.docs.length; i += 400) {
      const batch = writeBatch(db);
      docSnap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }

    const qaSnap = await getDocs(
      query(
        collection(db, 'questionnaireAnswers'),
        where('responseId', '==', response.responseId)
      )
    );
    for (let i = 0; i < qaSnap.docs.length; i += 400) {
      const batch = writeBatch(db);
      qaSnap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }

    // Write new quoteValues
    for (let i = 0; i < bundle.quoteValues.length; i += 400) {
      const batch = writeBatch(db);
      bundle.quoteValues.slice(i, i + 400).forEach((qv) => {
        batch.set(
          doc(db, 'quoteValues', qv.quoteValueId),
          stripUndefined({
            ...qv,
            ownerUid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
      });
      await batch.commit();
    }

    // Write new documents
    for (let i = 0; i < bundle.documents.length; i += 400) {
      const batch = writeBatch(db);
      bundle.documents.slice(i, i + 400).forEach((d) => {
        batch.set(
          doc(db, 'documents', d.documentId),
          stripUndefined({
            ...d,
            ownerUid,
            createdAt: serverTimestamp(),
          })
        );
      });
      await batch.commit();
    }

    // Write new questionnaireAnswers
    for (let i = 0; i < bundle.questionnaireAnswers.length; i += 400) {
      const batch = writeBatch(db);
      bundle.questionnaireAnswers.slice(i, i + 400).forEach((qa) => {
        batch.set(
          doc(db, 'questionnaireAnswers', qa.answerId),
          stripUndefined({
            ...qa,
            ownerUid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
      });
      await batch.commit();
    }

    // Save vendorTerms
    const termsDocId = sanitizeFirestoreId(`${rfx.rfxId}_${vendor.vendorId}`);
    const termsRef = doc(db, 'vendorTerms', termsDocId);
    const termsSnap = await getDoc(termsRef);
    await setDoc(
      termsRef,
      stripUndefined({
        ...bundle.vendorTerms,
        ownerUid,
        createdAt: termsSnap.exists()
          ? (termsSnap.data() as VendorTermsDoc).createdAt || serverTimestamp()
          : serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // Update vendor status
    const vendorDocId = sanitizeFirestoreId(`${rfx.rfxId}_${vendor.vendorId}`);
    const vRef = doc(db, 'vendors', vendorDocId);
    const vSnap = await getDoc(vRef);
    if (vSnap.exists()) {
      await updateDoc(vRef, {
        status: 'Processed',
        updatedAt: serverTimestamp(),
      });
    }

    // Finalize response status
    await updateDoc(respRef, {
      status: 'Processed',
      processingError: null,
      filesDone: queue.length,
      filesTotal: queue.length,
      currentFile: null,
      fileProgress: progress,
      updatedAt: serverTimestamp(),
    });

    await appendServerAuditLog(db, {
      ownerUid,
      actor: 'system',
      action: 'AI_EXTRACT_RESPONSE',
      entityType: 'response',
      entityId: response.responseId,
      after: {
        vendorId: vendor.vendorId,
        vendorName: vendor.name,
        modelUsed,
        filesProcessed: queue.map((q) => q.fileName),
        ...bundle.stats,
      },
      note: `AI extraction (${modelUsed}) completed for ${vendor.name}: ${queue.length} source(s), ${bundle.stats.priceItemsCount} price item(s), ${bundle.stats.pendingRuleCount} rule-based, ${bundle.stats.notQuotedCount} not quoted, ${bundle.stats.documentsCount} certificate(s), Questionnaire gate: ${bundle.stats.gateStatus}.`,
    });
  } catch (err) {
    const errMsg =
      err instanceof Error
        ? err.message
        : 'Unexpected error during background AI extraction.';

    await updateDoc(respRef, {
      status: 'Failed',
      processingError: errMsg.slice(0, 1900),
      currentFile: null,
      fileProgress: progress,
      updatedAt: serverTimestamp(),
    }).catch(() => {});

    await appendServerAuditLog(db, {
      ownerUid,
      actor: 'system',
      action: 'AI_EXTRACT_FAILED',
      entityType: 'response',
      entityId: response.responseId,
      after: {
        vendorId: vendor.vendorId,
        vendorName: vendor.name,
        modelUsed,
        filesAttempted: queue.map((q) => q.fileName),
        error: errMsg.slice(0, 1000),
      },
      note: `AI extraction failed for ${vendor.name}: ${errMsg.slice(0, 300)}`,
    }).catch(() => {});
  } finally {
    activeResponseJobs.delete(response.responseId);
  }
}

export async function startResponseExtractionJob(responseId: string): Promise<{
  ok: true;
  responseId: string;
  status: 'Processing';
  alreadyRunning: boolean;
  filesDone: number;
  filesTotal: number;
}> {
  if (!process.env.GEMINI_API_KEY) {
    throw new StepError(
      'GEMINI_API_KEY is not configured on the server.',
      'check_gemini',
      500
    );
  }

  const db = getServerFirestore();

  if (activeResponseJobs.has(responseId)) {
    const snap = await getDoc(doc(db, 'responses', responseId));
    const current = snap.exists() ? (snap.data() as ResponseDoc) : null;
    return {
      ok: true,
      responseId,
      status: 'Processing',
      alreadyRunning: true,
      filesDone: current?.filesDone ?? 0,
      filesTotal: current?.filesTotal ?? 0,
    };
  }

  const ctx = await loadResponseContext(db, responseId);

  const queue: Array<{
    id: string;
    fileName: string;
    attachment: AttachmentDoc | null;
  }> =
    ctx.attachments.length > 0
      ? ctx.attachments.map((att) => ({
          id: att.attachmentId,
          fileName: att.fileName,
          attachment: att,
        }))
      : [
          {
            id: 'email_body',
            fileName: 'Email body (no attachments)',
            attachment: null,
          },
        ];

  const initialProgress: ExtractionFileProgress[] = queue.map((q) => ({
    id: q.id,
    fileName: q.fileName,
    state: 'queued',
    detail: 'Queued',
  }));

  try {
    await updateDoc(doc(db, 'responses', responseId), {
      status: 'Processing',
      processingError: null,
      filesDone: 0,
      filesTotal: queue.length,
      currentFile: queue[0]?.fileName ?? null,
      fileProgress: initialProgress,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    throw new StepError(
      err instanceof Error
        ? err.message
        : 'Failed to initialize response processing progress in Firestore.',
      'init_progress',
      500
    );
  }

  activeResponseJobs.add(responseId);
  void runBackgroundExtraction({
    db,
    ownerUid: ctx.ownerUid,
    response: ctx.response,
    rfx: ctx.rfx,
    vendor: ctx.vendor,
    attachments: ctx.attachments,
    existingVendorTerms: ctx.existingVendorTerms,
    historicalAnswers: ctx.historicalAnswers,
    queue,
    progress: initialProgress,
  });

  return {
    ok: true,
    responseId,
    status: 'Processing',
    alreadyRunning: false,
    filesDone: 0,
    filesTotal: queue.length,
  };
}

export async function getResponseExtractionStatus(responseId: string) {
  const db = getServerFirestore();
  const snap = await getDoc(doc(db, 'responses', responseId));
  if (!snap.exists()) {
    throw new StepError(
      `Response "${responseId}" not found.`,
      'status_lookup',
      404
    );
  }
  const r = snap.data() as ResponseDoc;
  return {
    ok: true,
    responseId: r.responseId,
    status: r.status,
    processingError: r.processingError ?? null,
    filesDone: r.filesDone ?? 0,
    filesTotal: r.filesTotal ?? 0,
    currentFile: r.currentFile ?? null,
    fileProgress: r.fileProgress ?? [],
  };
}
