import * as XLSX from 'xlsx';
import type { RfxDraft } from '../types/copilot';

function safe(s: string) {
  return (s || 'RFx').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_').slice(0, 60);
}

function sheet(rows: Array<Array<unknown>>) {
  const ws = XLSX.utils.aoa_to_sheet(rows);
  const widths: number[] = [];
  rows.forEach((r) => r.forEach((c, i) => (widths[i] = Math.max(widths[i] || 8, Math.min(70, String(c ?? '').length + 2)))));
  ws['!cols'] = widths.map((w) => ({ wch: w }));
  return ws;
}

export function draftRfxId(d: RfxDraft): string {
  const y = new Date().getFullYear();
  const slug = (d.category || d.rfxTitle || 'RFX').replace(/[^A-Za-z]/g, '').slice(0, 4).toUpperCase() || 'RFX';
  return `DRAFT/${slug}/${y}/${String(Math.abs(hash(d.rfxTitle + d.scope)) % 1000).padStart(3, '0')}`;
}

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}

/** Vendor quote template: one row per line, fixed columns, plus instructions and questionnaire. */
export function exportQuoteTemplate(d: RfxDraft) {
  const id = draftRfxId(d);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    sheet([
      [`${d.rfxTitle || 'Request for Quotation'} — ${id}`],
      ['Buyer', `${d.buyerName || ''} — ${d.buyerCompany || ''}${d.plant ? `, ${d.plant}` : ''}`],
      ['Submission deadline', d.deadline],
      ['Contract period', d.contractPeriod],
      ['Currency', d.terms.currency],
      ['Price basis', d.terms.priceBasis],
      ['GST', d.terms.gstBasis],
      ['Freight', d.terms.freightBasis],
      ['Payment', d.terms.payment],
      ['Validity', d.terms.validity],
      ['Releases', d.terms.releases],
      [],
      ['How to quote'],
      [d.vendorInstructions || 'Quote one price per line per unit of measure, in the stated currency, excluding GST. Do not change the columns. State any deviation from specification in the Deviations column.'],
    ]),
    'Instructions'
  );
  XLSX.utils.book_append_sheet(
    wb,
    sheet([
      [`PRICE BID — ${id} (please do not change columns)`],
      ['Line', 'Item code', 'Description', 'Size', 'Ply', 'Construction', 'Printing', 'Spec weight (kg)', 'Annual qty', 'UoM', `Unit price (${d.terms.currency || 'INR'}, excl. GST, per UoM)`, 'Lead time (days)', 'Deviations from spec (if any)', 'Remarks'],
      ...d.lineItems.map((l) => [l.line, l.itemCode, l.description, l.size, l.ply, l.construction, l.printDesc, l.weightKg ?? '', l.annualQty ?? '', l.uom, '', '', '', '']),
    ]),
    'Price Bid'
  );
  XLSX.utils.book_append_sheet(
    wb,
    sheet([
      ['Q#', 'Question', 'Evaluation rule', 'Your answer', 'Attachment reference'],
      ...d.questionnaire.map((q) => [q.id, q.question, `${q.type === 'mandatory' ? 'Mandatory: ' : q.type === 'scored' ? 'Scored: ' : ''}${q.rule}`, '', '']),
    ]),
    'Questionnaire'
  );
  XLSX.writeFile(wb, `Quote_Template_${safe(id)}.xlsx`);
}

/** RFx JSON in the same format the RFx page imports — lets the buyer make the draft active deliberately. */
export function exportDraftJson(d: RfxDraft) {
  const id = draftRfxId(d);
  const json = {
    rfx_id: id,
    buyer: {
      company: d.buyerCompany,
      plant: d.plant,
      buyer_name: d.buyerName,
      issued: new Date().toISOString().slice(0, 10),
      deadline: d.deadline,
      contract_period: d.contractPeriod,
    },
    category: d.category,
    scope: d.scope,
    line_items: d.lineItems.map((l) => ({
      line: l.line,
      item_code: l.itemCode,
      description: l.description,
      size: l.size,
      ply: Number(l.ply) || l.ply,
      construction: l.construction,
      print_desc: l.printDesc,
      weight_kg: l.weightKg ?? 0,
      annual_qty: l.annualQty ?? 0,
      uom: l.uom,
    })),
    questionnaire: d.questionnaire,
    terms: { ...d.terms, deadline: d.deadline },
    invited_vendors: d.invitedVendors.map((v, i) => ({ id: `V${i + 1}`, name: v.name, contact_email: v.email, city: '' })),
  };
  const blob = new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safe(id)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function draftVendorEmail(d: RfxDraft, vendorName: string) {
  const id = draftRfxId(d);
  return {
    subject: `RFQ ${id} — ${d.rfxTitle || d.category}`,
    body: [
      `Dear ${vendorName} team,`,
      '',
      `${d.buyerCompany || 'We'} invite your quotation for ${d.rfxTitle || d.category}${d.plant ? ` for our ${d.plant}` : ''}.`,
      '',
      `Scope: ${d.scope || d.category} — ${d.lineItems.length} line item(s); contract period ${d.contractPeriod || 'as stated'}.`,
      `Please quote in ${d.terms.currency || 'INR'}, ${d.terms.priceBasis || 'per unit of measure, excluding GST'}.`,
      `Freight: ${d.terms.freightBasis || 'please quote delivered to our plant'} · Payment: ${d.terms.payment || 'as stated'} · Validity: ${d.terms.validity || 'minimum 90 days'}.`,
      '',
      'How to quote:',
      d.vendorInstructions || 'Use the attached template; one price per line per unit of measure; state any deviation from specification.',
      '',
      `Submission deadline: ${d.deadline || '(to be confirmed)'}`,
      '',
      'Attachments: RFx document, quote template (Excel), supplier questionnaire.',
      '',
      'Regards,',
      d.buyerName || 'Category Buyer',
      d.buyerCompany || '',
    ].join('\n'),
  };
}
