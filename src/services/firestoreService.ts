import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type {
  AttachmentDoc,
  AuditActor,
  AuditLogEntryDoc,
  DocumentRecordDoc,
  FirestoreDateValue,
  FreightAssumptionSetting,
  FxRateSetting,
  HistoricalContractEntryDoc,
  QuestionnaireAnswerDoc,
  QuoteValueDoc,
  ResponseDoc,
  RfxDoc,
  SettingsDoc,
  VendorDoc,
  VendorTermsDoc,
} from '../types/rfx';
import {
  formatIstDateTime,
  parseDateFlexible,
  sanitizeFirestoreId,
} from '../utils/formatters';
import { detectMissingAttachments } from '../utils/missingAttachments';
import { isEmailLate } from '../utils/parsers';

export const MAX_ATTACHMENT_BYTES = 700 * 1024; // 716,800 bytes (700 KB)

function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return sanitizeFirestoreId(`${prefix}_${Date.now()}_${rand}`);
}

export async function appendAuditLog(params: {
  ownerUid: string;
  actor: AuditActor;
  action: string;
  entityType: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
  note?: string | null;
}): Promise<void> {
  const auditId = makeId('aud');
  const docRef = doc(db, 'auditLog', auditId);
  const entry: AuditLogEntryDoc = {
    auditId,
    timestamp: new Date().toISOString(),
    actor: params.actor,
    action: params.action,
    entityType: params.entityType,
    entityId: params.entityId,
    before:
      params.before === undefined || params.before === null
        ? null
        : JSON.stringify(params.before).slice(0, 19000),
    after:
      params.after === undefined || params.after === null
        ? null
        : JSON.stringify(params.after).slice(0, 19000),
    note: params.note ?? null,
    ownerUid: params.ownerUid,
    createdAt: serverTimestamp(),
  };
  try {
    await setDoc(docRef, entry);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `auditLog/${auditId}`);
  }
}

export async function saveRfxAndVendors(
  ownerUid: string,
  rfx: RfxDoc,
  vendors: VendorDoc[]
): Promise<void> {
  const rfxDocId = sanitizeFirestoreId(rfx.rfxId);
  const rfxRef = doc(db, 'rfx', rfxDocId);

  let existingSnap;
  try {
    existingSnap = await getDoc(rfxRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `rfx/${rfxDocId}`);
  }

  try {
    if (existingSnap.exists()) {
      await updateDoc(rfxRef, {
        buyer: rfx.buyer,
        category: rfx.category,
        scope: rfx.scope,
        issuedDate: rfx.issuedDate,
        deadline: rfx.deadline,
        contractPeriod: rfx.contractPeriod,
        terms: rfx.terms,
        questionnaire: rfx.questionnaire,
        lineItems: rfx.lineItems,
        invitedVendors: rfx.invitedVendors,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(rfxRef, {
        ...rfx,
        ownerUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `rfx/${rfxDocId}`);
  }

  for (const v of vendors) {
    const vDocId = sanitizeFirestoreId(`${rfx.rfxId}_${v.vendorId}`);
    const vRef = doc(db, 'vendors', vDocId);
    try {
      const vSnap = await getDoc(vRef);
      if (vSnap.exists()) {
        const currentStatus = (vSnap.data() as VendorDoc).status;
        await updateDoc(vRef, {
          name: v.name,
          city: v.city,
          contactEmail: v.contactEmail,
          rfxId: v.rfxId,
          status: currentStatus || v.status,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(vRef, {
          ...v,
          ownerUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `vendors/${vDocId}`);
    }
  }

  await recomputeResponsesLateness(ownerUid, rfx.rfxId, rfx.deadline);

  await appendAuditLog({
    ownerUid,
    actor: 'buyer',
    action: existingSnap.exists() ? 'UPDATE_RFX' : 'IMPORT_RFX',
    entityType: 'rfx',
    entityId: rfx.rfxId,
    after: {
      rfxId: rfx.rfxId,
      deadline: formatIstDateTime(rfx.deadline),
      lineItemsCount: rfx.lineItems.length,
      vendorsCount: vendors.length,
    },
    note: `Imported RFx ${rfx.rfxId} (${rfx.category}) with ${rfx.lineItems.length} line items and ${vendors.length} vendors.`,
  });
}

export async function recomputeResponsesLateness(
  _ownerUid: string,
  rfxId: string,
  deadlineValue: unknown
): Promise<{ total: number; updated: number }> {
  let respSnap;
  try {
    respSnap = await getDocs(collection(db, 'responses'));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'responses');
  }

  const matching = respSnap.docs.filter(
    (d) => (d.data() as ResponseDoc).rfxId === rfxId
  );
  const total = matching.length;
  let updated = 0;

  for (const d of matching) {
    const resp = d.data() as ResponseDoc;
    const recomputed = isEmailLate(resp.receivedAt, deadlineValue);
    if (resp.isLate === recomputed) continue;

    try {
      await updateDoc(doc(db, 'responses', d.id), {
        isLate: recomputed,
        updatedAt: serverTimestamp(),
      });
      updated += 1;
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `responses/${d.id}`);
    }
  }

  return { total, updated };
}

export async function updateResponseReceivedAt(
  ownerUid: string,
  response: ResponseDoc,
  newReceivedInput: string,
  rfxDeadline: unknown
): Promise<{ receivedAtIso: string; isLate: boolean }> {
  let receivedAtIso = '';
  if (newReceivedInput.trim()) {
    const d = parseDateFlexible(newReceivedInput.trim());
    if (d) {
      receivedAtIso = d.toISOString();
    }
  }

  const isLate = receivedAtIso ? isEmailLate(receivedAtIso, rfxDeadline) : false;

  try {
    await updateDoc(doc(db, 'responses', response.responseId), {
      receivedAt: receivedAtIso,
      isLate,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `responses/${response.responseId}`);
  }

  await appendAuditLog({
    ownerUid,
    actor: 'buyer',
    action: 'UPDATE_RESPONSE_RECEIVED_AT',
    entityType: 'response',
    entityId: response.responseId,
    before: { receivedAt: response.receivedAt, isLate: response.isLate },
    after: { receivedAt: receivedAtIso, isLate },
    note: `Updated received time for response "${response.subject}" to "${receivedAtIso ? formatIstDateTime(receivedAtIso) : 'Unknown'}" (${isLate ? 'LATE' : 'On time'}).`,
  });

  return { receivedAtIso, isLate };
}

export async function updateRfxDeadline(
  ownerUid: string,
  rfx: RfxDoc,
  newDeadlineDate: Date
): Promise<{ total: number; updated: number }> {
  const rfxDocId = sanitizeFirestoreId(rfx.rfxId);
  const rfxRef = doc(db, 'rfx', rfxDocId);
  const deadlineTimestamp = Timestamp.fromDate(newDeadlineDate);

  try {
    await updateDoc(rfxRef, {
      deadline: deadlineTimestamp,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `rfx/${rfxDocId}`);
  }

  const recomputeStats = await recomputeResponsesLateness(
    ownerUid,
    rfx.rfxId,
    deadlineTimestamp
  );

  const beforeFormatted = rfx.deadline ? formatIstDateTime(rfx.deadline) : 'Not set';
  const afterFormatted = formatIstDateTime(deadlineTimestamp);

  await appendAuditLog({
    ownerUid,
    actor: 'buyer',
    action: 'UPDATE_DEADLINE',
    entityType: 'rfx',
    entityId: rfx.rfxId,
    before: { deadline: beforeFormatted },
    after: {
      deadline: afterFormatted,
      responsesChecked: recomputeStats.total,
      responsesUpdated: recomputeStats.updated,
    },
    note: `Updated submission deadline for ${rfx.rfxId} from ${beforeFormatted} to ${afterFormatted} (recomputed ${recomputeStats.total} response${recomputeStats.total === 1 ? '' : 's'}).`,
  });

  return recomputeStats;
}

export async function saveHistoricalContract(
  ownerUid: string,
  termsEntry: HistoricalContractEntryDoc,
  rowEntries: HistoricalContractEntryDoc[]
): Promise<void> {
  // Remove previous historical contract docs in demo workspace
  try {
    const snap = await getDocs(collection(db, 'historicalContract'));
    const docs = snap.docs;
    for (let i = 0; i < docs.length; i += 400) {
      const batch = writeBatch(db);
      docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'historicalContract');
  }

  const allEntries = [termsEntry, ...rowEntries];
  try {
    for (let i = 0; i < allEntries.length; i += 400) {
      const batch = writeBatch(db);
      allEntries.slice(i, i + 400).forEach((entry) => {
        const ref = doc(db, 'historicalContract', entry.entryId);
        batch.set(ref, {
          ...entry,
          ownerUid,
          createdAt: serverTimestamp(),
        });
      });
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'historicalContract');
  }

  await appendAuditLog({
    ownerUid,
    actor: 'buyer',
    action: 'IMPORT_HISTORICAL_CONTRACT',
    entityType: 'historicalContract',
    entityId: termsEntry.fileName,
    after: {
      fileName: termsEntry.fileName,
      rowsCount: rowEntries.length,
      detectedTermsCount: termsEntry.terms?.detectedTerms.length ?? 0,
    },
    note: `Imported historical contract ${termsEntry.fileName} (${rowEntries.length} rows across ${termsEntry.terms?.sheetNames.length ?? 0} sheets).`,
  });
}

export async function saveHistoricalQuestionnaire(
  ownerUid: string,
  fileName: string,
  answers: QuestionnaireAnswerDoc[]
): Promise<void> {
  const importedVendorIds = new Set(answers.map((a) => a.vendorId));
  const importedVendorNames = new Set(
    answers
      .map((a) => (a.vendorName || '').trim().toLowerCase())
      .filter(Boolean)
  );

  try {
    const snap = await getDocs(collection(db, 'questionnaireAnswers'));
    const priorDocs = snap.docs.filter((d) => {
      const data = d.data() as QuestionnaireAnswerDoc;
      if (data.source !== "previous year's records") return false;
      const vNameLower = (data.vendorName || '').trim().toLowerCase();
      return (
        importedVendorIds.has(data.vendorId) ||
        (vNameLower !== '' && importedVendorNames.has(vNameLower)) ||
        data.fileName === fileName
      );
    });
    for (let i = 0; i < priorDocs.length; i += 400) {
      const batch = writeBatch(db);
      priorDocs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'questionnaireAnswers');
  }

  // Deduplicate by answerId before writing
  const uniqueAnswers = Array.from(
    new Map(answers.map((a) => [a.answerId, a])).values()
  );

  try {
    for (let i = 0; i < uniqueAnswers.length; i += 400) {
      const batch = writeBatch(db);
      uniqueAnswers.slice(i, i + 400).forEach((ans) => {
        const ref = doc(db, 'questionnaireAnswers', ans.answerId);
        batch.set(ref, {
          ...ans,
          ownerUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'questionnaireAnswers');
  }

  await appendAuditLog({
    ownerUid,
    actor: 'buyer',
    action: 'IMPORT_HISTORICAL_QUESTIONNAIRE',
    entityType: 'questionnaireAnswers',
    entityId: sanitizeFirestoreId(fileName),
    after: { fileName, answersImported: answers.length },
    note: `Imported ${answers.length} historical questionnaire answers from ${fileName}.`,
  });
}

export interface NewAttachmentInput {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  kind: AttachmentDoc['kind'];
  dataBase64: string;
}

export async function saveVendorEmailResponse(params: {
  ownerUid: string;
  rfxId: string;
  rfxDeadline?: FirestoreDateValue | null;
  vendor: VendorDoc;
  fromAddress: string;
  subject: string;
  receivedAt: string;
  isLate: boolean;
  emailBody: string;
  attachments: NewAttachmentInput[];
  missingAttachments: string[];
}): Promise<string> {
  const {
    ownerUid,
    rfxId,
    rfxDeadline,
    vendor,
    fromAddress,
    subject,
    receivedAt,
    isLate,
    emailBody,
    attachments,
    missingAttachments,
  } = params;

  const computedIsLate = rfxDeadline
    ? isEmailLate(receivedAt, rfxDeadline)
    : isLate;

  for (const att of attachments) {
    if (att.sizeBytes > MAX_ATTACHMENT_BYTES) {
      throw new Error(
        `Attachment "${att.fileName}" exceeds the 700 KB limit (${Math.round(att.sizeBytes / 1024)} KB).`
      );
    }
  }

  const responseId = makeId('resp');
  const attachmentDocs: AttachmentDoc[] = attachments.map((att, idx) => ({
    attachmentId: sanitizeFirestoreId(`${responseId}_att_${idx + 1}`),
    responseId,
    rfxId,
    vendorId: vendor.vendorId,
    fileName: att.fileName,
    mimeType: att.mimeType || 'application/octet-stream',
    sizeBytes: att.sizeBytes,
    kind: att.kind,
    dataBase64: att.dataBase64,
    ownerUid,
  }));

  const responseDoc: ResponseDoc = {
    responseId,
    rfxId,
    vendorId: vendor.vendorId,
    fromAddress,
    subject,
    receivedAt,
    isLate: computedIsLate,
    emailBody,
    attachmentIds: attachmentDocs.map((a) => a.attachmentId),
    status: 'Received',
    processingError: null,
    ownerUid,
  };

  for (const att of attachmentDocs) {
    try {
      await setDoc(doc(db, 'attachments', att.attachmentId), {
        ...att,
        createdAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(
        error,
        OperationType.CREATE,
        `attachments/${att.attachmentId}`
      );
    }
  }

  try {
    await setDoc(doc(db, 'responses', responseId), {
      ...responseDoc,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.CREATE,
      `responses/${responseId}`
    );
  }

  const termsDocId = sanitizeFirestoreId(`${rfxId}_${vendor.vendorId}`);
  const termsRef = doc(db, 'vendorTerms', termsDocId);
  try {
    const termsSnap = await getDoc(termsRef);
    if (termsSnap.exists()) {
      await updateDoc(termsRef, {
        missingAttachments,
        updatedAt: serverTimestamp(),
      });
    } else {
      const newTerms: VendorTermsDoc = {
        vendorId: vendor.vendorId,
        rfxId,
        missingAttachments,
        ownerUid,
      };
      await setDoc(termsRef, {
        ...newTerms,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.WRITE,
      `vendorTerms/${termsDocId}`
    );
  }

  const vendorDocId = sanitizeFirestoreId(`${rfxId}_${vendor.vendorId}`);
  const vendorRef = doc(db, 'vendors', vendorDocId);
  try {
    const vendorSnap = await getDoc(vendorRef);
    if (vendorSnap.exists()) {
      await updateDoc(vendorRef, {
        status: 'Received',
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.UPDATE,
      `vendors/${vendorDocId}`
    );
  }

  await appendAuditLog({
    ownerUid,
    actor: 'buyer',
    action: 'RECEIVE_EMAIL',
    entityType: 'response',
    entityId: responseId,
    after: {
      vendorId: vendor.vendorId,
      vendorName: vendor.name,
      subject,
      receivedAt,
      isLate: computedIsLate,
      attachmentCount: attachmentDocs.length,
      missingAttachments,
    },
    note: `Logged email response from ${vendor.name} (${attachmentDocs.length} attachment${attachmentDocs.length === 1 ? '' : 's'}${computedIsLate ? ', LATE' : ''}${missingAttachments.length > 0 ? ', missing attachment flagged' : ''}).`,
  });

  return responseId;
}

export async function saveWorkspaceSettings(
  ownerUid: string,
  fxRates: FxRateSetting[],
  freightAssumptions: FreightAssumptionSetting[]
): Promise<void> {
  let settingsDocId = sanitizeFirestoreId(ownerUid);
  let beforeData: SettingsDoc | null = null;

  try {
    const existingSnap = await getDocs(collection(db, 'settings'));
    if (!existingSnap.empty) {
      const firstDoc = existingSnap.docs[0];
      settingsDocId = firstDoc.id;
      beforeData = firstDoc.data() as SettingsDoc;
      await updateDoc(firstDoc.ref, {
        fxRates,
        freightAssumptions,
        updatedAt: serverTimestamp(),
      });
    } else {
      const ref = doc(db, 'settings', settingsDocId);
      await setDoc(ref, {
        fxRates,
        freightAssumptions,
        ownerUid,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `settings/${settingsDocId}`);
  }

  await appendAuditLog({
    ownerUid,
    actor: 'buyer',
    action: 'UPDATE_SETTINGS',
    entityType: 'settings',
    entityId: settingsDocId,
    before: beforeData ? { fxRates: beforeData.fxRates, freightAssumptions: beforeData.freightAssumptions } : null,
    after: { fxRates, freightAssumptions },
    note: 'Updated FX rates and freight assumptions in Settings.',
  });
}

export async function resetDemoData(_ownerUid: string): Promise<{ deletedCount: number }> {
  let deletedCount = 0;

  const collectionsToWipe = [
    'responses',
    'attachments',
    'quoteValues',
    'vendorTerms',
    'documents',
    'auditLog',
  ];

  for (const colName of collectionsToWipe) {
    try {
      const snap = await getDocs(collection(db, colName));
      for (let i = 0; i < snap.docs.length; i += 400) {
        const batch = writeBatch(db);
        snap.docs.slice(i, i + 400).forEach((d) => {
          batch.delete(d.ref);
          deletedCount += 1;
        });
        await batch.commit();
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, colName);
    }
  }

  // Delete response-derived questionnaireAnswers while preserving "previous year's records"
  try {
    const qaSnap = await getDocs(collection(db, 'questionnaireAnswers'));
    const toDelete = qaSnap.docs.filter(
      (d) => (d.data() as QuestionnaireAnswerDoc).source !== "previous year's records"
    );
    for (let i = 0; i < toDelete.length; i += 400) {
      const batch = writeBatch(db);
      toDelete.slice(i, i + 400).forEach((d) => {
        batch.delete(d.ref);
        deletedCount += 1;
      });
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'questionnaireAnswers');
  }

  // Reset all vendors back to "Invited"
  let vSnap;
  try {
    vSnap = await getDocs(collection(db, 'vendors'));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'vendors');
  }
  for (const d of vSnap.docs) {
    try {
      await updateDoc(doc(db, 'vendors', d.id), {
        status: 'Invited',
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `vendors/${d.id}`);
    }
  }

  return { deletedCount };
}

export async function deleteSingleResponse(
  ownerUid: string,
  response: ResponseDoc
): Promise<void> {
  try {
    for (const attId of response.attachmentIds) {
      await deleteDoc(doc(db, 'attachments', attId));
    }

    // Clean up any extraction docs belonging to this response
    for (const colName of ['quoteValues', 'documents', 'questionnaireAnswers'] as const) {
      const qExt = query(
        collection(db, colName),
        where('responseId', '==', response.responseId)
      );
      const snapExt = await getDocs(qExt);
      for (let i = 0; i < snapExt.docs.length; i += 400) {
        const batch = writeBatch(db);
        snapExt.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
    }

    await deleteDoc(doc(db, 'responses', response.responseId));

    // Re-check if vendor still has other responses
    const q = query(
      collection(db, 'responses'),
      where('vendorId', '==', response.vendorId)
    );
    const remaining = await getDocs(q);
    if (remaining.empty) {
      const vDocId = sanitizeFirestoreId(`${response.rfxId}_${response.vendorId}`);
      const vRef = doc(db, 'vendors', vDocId);
      const vSnap = await getDoc(vRef);
      if (vSnap.exists()) {
        await updateDoc(vRef, {
          status: 'Invited',
          updatedAt: serverTimestamp(),
        });
      }
      const termsId = sanitizeFirestoreId(`${response.rfxId}_${response.vendorId}`);
      const termsRef = doc(db, 'vendorTerms', termsId);
      const termsSnap = await getDoc(termsRef);
      if (termsSnap.exists()) {
        await deleteDoc(termsRef);
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `responses/${response.responseId}`);
  }

  await appendAuditLog({
    ownerUid,
    actor: 'buyer',
    action: 'DELETE_RESPONSE',
    entityType: 'response',
    entityId: response.responseId,
    before: { vendorId: response.vendorId, subject: response.subject },
    note: `Deleted response "${response.subject}" for vendor ${response.vendorId}.`,
  });
}

export async function setResponseProcessingState(
  responseId: string,
  status: 'Processing' | 'Failed',
  processingError: string | null = null
): Promise<void> {
  try {
    await updateDoc(doc(db, 'responses', responseId), {
      status,
      processingError,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `responses/${responseId}`);
  }
}

export async function recordAiExtractionFailure(params: {
  ownerUid: string;
  response: ResponseDoc;
  vendorName: string;
  errorMessage: string;
  filesAttempted: string[];
  modelUsed: string;
}): Promise<void> {
  await setResponseProcessingState(
    params.response.responseId,
    'Failed',
    params.errorMessage.slice(0, 1900)
  );

  await appendAuditLog({
    ownerUid: params.ownerUid,
    actor: 'system',
    action: 'AI_EXTRACT_FAILED',
    entityType: 'response',
    entityId: params.response.responseId,
    after: {
      vendorId: params.response.vendorId,
      vendorName: params.vendorName,
      modelUsed: params.modelUsed,
      filesAttempted: params.filesAttempted,
      error: params.errorMessage.slice(0, 1000),
    },
    note: `AI extraction failed for ${params.vendorName}: ${params.errorMessage.slice(0, 300)}`,
  });
}

export async function saveAiExtractionResults(params: {
  ownerUid: string;
  rfx: RfxDoc;
  vendor: VendorDoc;
  response: ResponseDoc;
  quoteValues: QuoteValueDoc[];
  documents: DocumentRecordDoc[];
  questionnaireAnswers: QuestionnaireAnswerDoc[];
  vendorTerms: VendorTermsDoc;
  filesProcessed: string[];
  modelUsed: string;
  stats: {
    priceItemsCount: number;
    matchedLinesCount: number;
    unmatchedCount: number;
    pendingRuleCount: number;
    notQuotedCount: number;
    documentsCount: number;
    gateStatus: string;
  };
}): Promise<void> {
  const {
    ownerUid,
    rfx,
    vendor,
    response,
    quoteValues,
    documents,
    questionnaireAnswers,
    vendorTerms,
    filesProcessed,
    modelUsed,
    stats,
  } = params;

  // 1. Delete previous extraction results for this responseId (preserve historical QA rows)
  try {
    const qvSnap = await getDocs(
      query(
        collection(db, 'quoteValues'),
        where('responseId', '==', response.responseId)
      )
    );
    for (let i = 0; i < qvSnap.docs.length; i += 400) {
      const batch = writeBatch(db);
      qvSnap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'quoteValues');
  }

  try {
    const docSnap = await getDocs(
      query(
        collection(db, 'documents'),
        where('responseId', '==', response.responseId)
      )
    );
    for (let i = 0; i < docSnap.docs.length; i += 400) {
      const batch = writeBatch(db);
      docSnap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'documents');
  }

  try {
    const qaSnap = await getDocs(
      query(
        collection(db, 'questionnaireAnswers'),
        where('responseId', '==', response.responseId)
      )
    );
    const toDelete = qaSnap.docs.filter(
      (d) => (d.data() as QuestionnaireAnswerDoc).source !== "previous year's records" ||
        (d.data() as QuestionnaireAnswerDoc).responseId === response.responseId
    );
    for (let i = 0; i < toDelete.length; i += 400) {
      const batch = writeBatch(db);
      toDelete.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'questionnaireAnswers');
  }

  // 2. Write new quoteValues
  try {
    for (let i = 0; i < quoteValues.length; i += 400) {
      const batch = writeBatch(db);
      quoteValues.slice(i, i + 400).forEach((qv) => {
        batch.set(doc(db, 'quoteValues', qv.quoteValueId), {
          ...qv,
          ownerUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'quoteValues');
  }

  // 3. Write new documents
  try {
    for (let i = 0; i < documents.length; i += 400) {
      const batch = writeBatch(db);
      documents.slice(i, i + 400).forEach((d) => {
        batch.set(doc(db, 'documents', d.documentId), {
          ...d,
          ownerUid,
          createdAt: serverTimestamp(),
        });
      });
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'documents');
  }

  // 4. Write new questionnaireAnswers
  try {
    for (let i = 0; i < questionnaireAnswers.length; i += 400) {
      const batch = writeBatch(db);
      questionnaireAnswers.slice(i, i + 400).forEach((qa) => {
        batch.set(doc(db, 'questionnaireAnswers', qa.answerId), {
          ...qa,
          ownerUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'questionnaireAnswers');
  }

  // 5. Save/update vendorTerms
  const termsDocId = sanitizeFirestoreId(`${rfx.rfxId}_${vendor.vendorId}`);
  try {
    const termsRef = doc(db, 'vendorTerms', termsDocId);
    const termsSnap = await getDoc(termsRef);
    await setDoc(termsRef, {
      ...vendorTerms,
      ownerUid,
      createdAt: termsSnap.exists()
        ? (termsSnap.data() as VendorTermsDoc).createdAt || serverTimestamp()
        : serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `vendorTerms/${termsDocId}`);
  }

  // 6. Mark response & vendor as Processed
  try {
    await updateDoc(doc(db, 'responses', response.responseId), {
      status: 'Processed',
      processingError: null,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.UPDATE,
      `responses/${response.responseId}`
    );
  }

  const vendorDocId = sanitizeFirestoreId(`${rfx.rfxId}_${vendor.vendorId}`);
  try {
    const vRef = doc(db, 'vendors', vendorDocId);
    const vSnap = await getDoc(vRef);
    if (vSnap.exists()) {
      await updateDoc(vRef, {
        status: 'Processed',
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `vendors/${vendorDocId}`);
  }

  // 7. Audit log
  await appendAuditLog({
    ownerUid,
    actor: 'system',
    action: 'AI_EXTRACT_RESPONSE',
    entityType: 'response',
    entityId: response.responseId,
    after: {
      vendorId: vendor.vendorId,
      vendorName: vendor.name,
      modelUsed,
      filesProcessed,
      ...stats,
    },
    note: `AI extraction (${modelUsed}) completed for ${vendor.name}: ${filesProcessed.length} source(s), ${stats.priceItemsCount} price item(s), ${stats.pendingRuleCount} rule-based, ${stats.notQuotedCount} not quoted, ${stats.documentsCount} certificate(s), Questionnaire gate: ${stats.gateStatus}.`,
  });
}

export async function clearSingleAttachment(
  ownerUid: string,
  response: ResponseDoc,
  attachment: AttachmentDoc
): Promise<void> {
  try {
    await deleteDoc(doc(db, 'attachments', attachment.attachmentId));
    const remainingIds = (response.attachmentIds || []).filter(
      (id) => id !== attachment.attachmentId
    );
    await updateDoc(doc(db, 'responses', response.responseId), {
      attachmentIds: remainingIds,
      updatedAt: serverTimestamp(),
    });

    // Recompute missing attachments for this response
    const attQuery = query(
      collection(db, 'attachments'),
      where('responseId', '==', response.responseId)
    );
    const snap = await getDocs(attQuery);
    const remainingAtts = snap.docs
      .filter((d) => d.id !== attachment.attachmentId)
      .map((d) => d.data() as AttachmentDoc);

    const docQuery = query(
      collection(db, 'documents'),
      where('responseId', '==', response.responseId)
    );
    const docSnap = await getDocs(docQuery);
    const remainingDocs = docSnap.docs.map((d) => d.data() as DocumentRecordDoc);

    const qaQuery = query(
      collection(db, 'questionnaireAnswers'),
      where('responseId', '==', response.responseId)
    );
    const qaSnap = await getDocs(qaQuery);

    const qvQuery = query(
      collection(db, 'quoteValues'),
      where('responseId', '==', response.responseId)
    );
    const qvSnap = await getDocs(qvQuery);

    const recomputedMissing = detectMissingAttachments(
      response.emailBody,
      response.subject,
      remainingAtts.map((a) => ({ fileName: a.fileName, kind: a.kind })),
      {
        documents: remainingDocs,
        hasExtractedQuestionnaire: !qaSnap.empty,
        hasExtractedQuotes: !qvSnap.empty,
      }
    );

    const termsDocId = sanitizeFirestoreId(`${response.rfxId}_${response.vendorId}`);
    const termsRef = doc(db, 'vendorTerms', termsDocId);
    const termsSnap = await getDoc(termsRef);
    if (termsSnap.exists()) {
      await updateDoc(termsRef, {
        missingAttachments: recomputedMissing,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.DELETE,
      `attachments/${attachment.attachmentId}`
    );
  }

  await appendAuditLog({
    ownerUid,
    actor: 'buyer',
    action: 'CLEAR_ATTACHMENT',
    entityType: 'attachment',
    entityId: attachment.attachmentId,
    before: {
      responseId: response.responseId,
      vendorId: response.vendorId,
      fileName: attachment.fileName,
    },
    note: `Removed attachment "${attachment.fileName}" from response ${response.responseId}.`,
  });
}

export async function clearResponseAttachments(
  ownerUid: string,
  response: ResponseDoc
): Promise<number> {
  let clearedCount = 0;

  try {
    const attQuery = query(
      collection(db, 'attachments'),
      where('responseId', '==', response.responseId)
    );
    const snap = await getDocs(attQuery);
    const seenIds = new Set<string>();
    const refsToDelete = [...snap.docs.map((d) => {
      seenIds.add(d.id);
      return d.ref;
    })];

    for (const attId of response.attachmentIds || []) {
      if (!seenIds.has(attId)) {
        refsToDelete.push(doc(db, 'attachments', attId));
      }
    }

    for (let i = 0; i < refsToDelete.length; i += 400) {
      const batch = writeBatch(db);
      refsToDelete.slice(i, i + 400).forEach((ref) => {
        batch.delete(ref);
        clearedCount += 1;
      });
      await batch.commit();
    }

    await updateDoc(doc(db, 'responses', response.responseId), {
      attachmentIds: [],
      updatedAt: serverTimestamp(),
    });

    const recomputedMissing = detectMissingAttachments(
      response.emailBody,
      response.subject,
      [],
      { documents: [] }
    );
    const termsDocId = sanitizeFirestoreId(`${response.rfxId}_${response.vendorId}`);
    const termsRef = doc(db, 'vendorTerms', termsDocId);
    const termsSnap = await getDoc(termsRef);
    if (termsSnap.exists()) {
      await updateDoc(termsRef, {
        missingAttachments: recomputedMissing,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.DELETE,
      `responses/${response.responseId}/attachments`
    );
  }

  await appendAuditLog({
    ownerUid,
    actor: 'buyer',
    action: 'CLEAR_RESPONSE_ATTACHMENTS',
    entityType: 'response',
    entityId: response.responseId,
    before: {
      vendorId: response.vendorId,
      subject: response.subject,
      attachmentIds: response.attachmentIds,
    },
    after: { attachmentIds: [] },
    note: `Cleared ${clearedCount} attached file${clearedCount === 1 ? '' : 's'} from response "${response.subject}".`,
  });

  return clearedCount;
}

export async function clearAllWorkspaceAttachments(
  ownerUid: string
): Promise<number> {
  let clearedCount = 0;

  let attSnap;
  try {
    attSnap = await getDocs(collection(db, 'attachments'));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'attachments');
  }
  try {
    for (let i = 0; i < attSnap.docs.length; i += 400) {
      const batch = writeBatch(db);
      attSnap.docs.slice(i, i + 400).forEach((d) => {
        batch.delete(d.ref);
        clearedCount += 1;
      });
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'attachments');
  }

  let respSnap;
  try {
    respSnap = await getDocs(collection(db, 'responses'));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'responses');
  }
  const withAtts = respSnap.docs.filter((d) => {
    const data = d.data() as ResponseDoc;
    return Array.isArray(data.attachmentIds) && data.attachmentIds.length > 0;
  });
  for (const d of withAtts) {
    try {
      await updateDoc(doc(db, 'responses', d.id), {
        attachmentIds: [],
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `responses/${d.id}`);
    }
  }

  // Recompute missingAttachments for all responses
  for (const d of respSnap.docs) {
    const resp = d.data() as ResponseDoc;
    const recomputed = detectMissingAttachments(
      resp.emailBody || '',
      resp.subject || '',
      [],
      { documents: [] }
    );
    const termsDocId = sanitizeFirestoreId(`${resp.rfxId}_${resp.vendorId}`);
    const termsRef = doc(db, 'vendorTerms', termsDocId);
    try {
      const termsSnap = await getDoc(termsRef);
      if (termsSnap.exists()) {
        await updateDoc(termsRef, {
          missingAttachments: recomputed,
          updatedAt: serverTimestamp(),
        });
      }
    } catch {
      // ignore
    }
  }

  await appendAuditLog({
    ownerUid,
    actor: 'buyer',
    action: 'CLEAR_ALL_ATTACHMENTS',
    entityType: 'attachments',
    entityId: sanitizeFirestoreId(`all_${ownerUid}`),
    after: { clearedCount },
    note: `Cleared all ${clearedCount} attached file${clearedCount === 1 ? '' : 's'} across all inbox responses.`,
  });

  return clearedCount;
}

export async function clearHistoricalContract(ownerUid: string): Promise<number> {
  let deletedCount = 0;
  try {
    const snap = await getDocs(collection(db, 'historicalContract'));
    for (let i = 0; i < snap.docs.length; i += 400) {
      const batch = writeBatch(db);
      snap.docs.slice(i, i + 400).forEach((d) => {
        batch.delete(d.ref);
        deletedCount += 1;
      });
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'historicalContract');
  }

  await appendAuditLog({
    ownerUid,
    actor: 'buyer',
    action: 'CLEAR_HISTORICAL_CONTRACT',
    entityType: 'historicalContract',
    entityId: sanitizeFirestoreId(`hist_contract_${ownerUid}`),
    after: { deletedCount },
    note: `Cleared imported last year's rate contract (${deletedCount} records).`,
  });

  return deletedCount;
}

export async function clearHistoricalQuestionnaire(
  ownerUid: string
): Promise<number> {
  let deletedCount = 0;
  try {
    const snap = await getDocs(collection(db, 'questionnaireAnswers'));
    const priorDocs = snap.docs.filter(
      (d) => (d.data() as QuestionnaireAnswerDoc).source === "previous year's records"
    );
    for (let i = 0; i < priorDocs.length; i += 400) {
      const batch = writeBatch(db);
      priorDocs.slice(i, i + 400).forEach((d) => {
        batch.delete(d.ref);
        deletedCount += 1;
      });
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'questionnaireAnswers');
  }

  await appendAuditLog({
    ownerUid,
    actor: 'buyer',
    action: 'CLEAR_HISTORICAL_QUESTIONNAIRE',
    entityType: 'questionnaireAnswers',
    entityId: sanitizeFirestoreId(`hist_qa_${ownerUid}`),
    after: { deletedCount },
    note: `Cleared imported last year's supplier questionnaire (${deletedCount} answers).`,
  });

  return deletedCount;
}

export interface WorkspaceCallbacks {
  onRfx: (items: RfxDoc[]) => void;
  onVendors: (items: VendorDoc[]) => void;
  onResponses: (items: ResponseDoc[]) => void;
  onAttachments: (items: AttachmentDoc[]) => void;
  onQuoteValues: (items: QuoteValueDoc[]) => void;
  onVendorTerms: (items: VendorTermsDoc[]) => void;
  onQuestionnaireAnswers: (items: QuestionnaireAnswerDoc[]) => void;
  onDocuments: (items: DocumentRecordDoc[]) => void;
  onHistoricalContract: (items: HistoricalContractEntryDoc[]) => void;
  onSettings: (settings: SettingsDoc | null) => void;
  onAuditLog: (items: AuditLogEntryDoc[]) => void;
}

export function subscribeWorkspace(
  _ownerUid: string,
  cb: WorkspaceCallbacks
): () => void {
  const unsubs: Unsubscribe[] = [];

  const sub = <T>(
    colName: string,
    handler: (docs: T[]) => void
  ) => {
    const u = onSnapshot(
      collection(db, colName),
      (snap) => {
        handler(snap.docs.map((d) => d.data() as T));
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, colName);
      }
    );
    unsubs.push(u);
  };

  sub<RfxDoc>('rfx', cb.onRfx);
  sub<VendorDoc>('vendors', cb.onVendors);
  sub<ResponseDoc>('responses', (items) => {
    items.sort((a, b) => (b.receivedAt || '').localeCompare(a.receivedAt || ''));
    cb.onResponses(items);
  });
  sub<AttachmentDoc>('attachments', cb.onAttachments);
  sub<QuoteValueDoc>('quoteValues', cb.onQuoteValues);
  sub<VendorTermsDoc>('vendorTerms', cb.onVendorTerms);
  sub<QuestionnaireAnswerDoc>('questionnaireAnswers', cb.onQuestionnaireAnswers);
  sub<DocumentRecordDoc>('documents', cb.onDocuments);
  sub<HistoricalContractEntryDoc>('historicalContract', (items) => {
    items.sort((a, b) => (a.rowIndex ?? 0) - (b.rowIndex ?? 0));
    cb.onHistoricalContract(items);
  });
  sub<SettingsDoc>('settings', (items) => {
    cb.onSettings(items[0] ?? null);
  });
  sub<AuditLogEntryDoc>('auditLog', (items) => {
    items.sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
    cb.onAuditLog(items);
  });

  return () => {
    unsubs.forEach((u) => u());
  };
}

// ---------------------------------------------------------------------------
// Buyer review actions on a quote value (Review Queue / Comparison side panel)
// ---------------------------------------------------------------------------

export type QuoteReviewAction = 'confirm' | 'override' | 'unusable' | 'reset';

export async function applyQuoteReviewAction(params: {
  ownerUid: string;
  quoteValue: QuoteValueDoc;
  action: QuoteReviewAction;
  /** Required for 'override': final INR per RFx UoM, excl. GST and freight */
  overrideValue?: number | null;
  note?: string | null;
  vendorName?: string;
  /** What the system had calculated before the action (for the audit trail) */
  calculatedValue?: number | null;
}): Promise<void> {
  const { ownerUid, quoteValue, action, overrideValue, note, vendorName, calculatedValue } = params;
  const ref = doc(db, 'quoteValues', quoteValue.quoteValueId);

  let update: Partial<QuoteValueDoc> & { updatedAt: unknown };
  if (action === 'confirm') {
    update = {
      buyerConfirmed: true,
      buyerNote: note ?? quoteValue.buyerNote ?? null,
      updatedAt: serverTimestamp(),
    };
  } else if (action === 'override') {
    if (overrideValue === null || overrideValue === undefined || !Number.isFinite(overrideValue)) {
      throw new Error('Enter a valid override value.');
    }
    if (!note || !note.trim()) {
      throw new Error('A note is required when overriding a value.');
    }
    update = {
      buyerConfirmed: true,
      buyerOverrideValue: overrideValue,
      buyerNote: note.trim(),
      updatedAt: serverTimestamp(),
    };
  } else if (action === 'unusable') {
    update = {
      status: 'failed',
      buyerConfirmed: false,
      buyerOverrideValue: null,
      buyerNote: `Unusable: ${note?.trim() || 'marked by buyer'}`,
      updatedAt: serverTimestamp(),
    };
  } else {
    // reset: undo buyer decisions, restore extraction status
    const restored: QuoteValueDoc['status'] =
      quoteValue.status === 'failed'
        ? quoteValue.ruleReference
          ? 'pending_rule'
          : quoteValue.rawPrice === null
            ? 'not_quoted'
            : 'needs_review'
        : quoteValue.status;
    update = {
      status: restored,
      buyerConfirmed: false,
      buyerOverrideValue: null,
      buyerNote: null,
      updatedAt: serverTimestamp(),
    };
  }

  try {
    await updateDoc(ref, update);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `quoteValues/${quoteValue.quoteValueId}`);
  }

  const lineLabel = quoteValue.rfxLine !== null ? `line ${quoteValue.rfxLine}` : 'unmatched item';
  await appendAuditLog({
    ownerUid,
    actor: 'buyer',
    action: `REVIEW_${action.toUpperCase()}`,
    entityType: 'quoteValue',
    entityId: quoteValue.quoteValueId,
    before: {
      status: quoteValue.status,
      buyerConfirmed: quoteValue.buyerConfirmed,
      buyerOverrideValue: quoteValue.buyerOverrideValue,
      calculatedValue: calculatedValue ?? null,
    },
    after: update.updatedAt ? { ...update, updatedAt: undefined } : update,
    note:
      action === 'confirm'
        ? `Buyer confirmed ${vendorName || quoteValue.vendorId} ${lineLabel}${calculatedValue != null ? ` at ₹${calculatedValue.toFixed(2)}` : ''}${note ? ` — "${note}"` : ''}.`
        : action === 'override'
          ? `Buyer overrode ${vendorName || quoteValue.vendorId} ${lineLabel}: ₹${calculatedValue != null ? calculatedValue.toFixed(2) : '—'} → ₹${Number(overrideValue).toFixed(2)} — "${note}".`
          : action === 'unusable'
            ? `Buyer marked ${vendorName || quoteValue.vendorId} ${lineLabel} unusable${note ? ` — "${note}"` : ''}.`
            : `Buyer reset review decision on ${vendorName || quoteValue.vendorId} ${lineLabel}.`,
  });
}
