import { useState } from 'react';
import { Check, Copy, Send } from 'lucide-react';
import type { RfxDoc, VendorDoc } from '../types/rfx';
import { formatIstDate, formatIstDateTime } from '../utils/formatters';

interface OutboxPageProps {
  rfx: RfxDoc | null;
  vendors: VendorDoc[];
}

export function OutboxPage({ rfx, vendors }: OutboxPageProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  if (!rfx) {
    return (
      <div className="bg-white border border-slate-200 rounded-md p-8 text-center">
        <h2 className="text-sm font-semibold text-slate-900">
          No active RFx
        </h2>
        <p className="text-xs text-slate-500 mt-1">
          Import an RFx JSON on the RFx tab to generate the vendor outbox invitations.
        </p>
      </div>
    );
  }

  const subject = `RFQ ${rfx.rfxId} – ${rfx.category}`;

  const buildBody = (vendor: VendorDoc) =>
    [
      `Dear ${vendor.name} Team,`,
      '',
      `${rfx.buyer.company || 'Our procurement team'} invites your quotation for RFQ ${rfx.rfxId} (${rfx.category})${rfx.buyer.plant ? ` for our ${rfx.buyer.plant} facility` : ''}.`,
      '',
      `Scope: ${rfx.scope || rfx.category} (${rfx.lineItems.length} line items, contract period: ${rfx.contractPeriod || 'Annual'}).`,
      `Commercial baseline: ${rfx.terms.currency || 'INR'} · ${rfx.terms.priceBasis || 'Delivered'} · Payment: ${rfx.terms.payment || 'Standard'}.`,
      `Submission deadline: ${formatIstDateTime(rfx.deadline)}.`,
      '',
      `Please reply with your itemised quotation and supporting compliance certificates.`,
      '',
      `Regards,`,
      `${rfx.buyer.buyerName || 'Category Buyer'}`,
      `${rfx.buyer.company}${rfx.buyer.buyerEmail ? ` · ${rfx.buyer.buyerEmail}` : ''}`,
    ].join('\n');

  const handleCopy = async (vendor: VendorDoc) => {
    const text = `To: ${vendor.contactEmail}\nSubject: ${subject}\n\n${buildBody(vendor)}`;
    await navigator.clipboard.writeText(text);
    setCopiedId(vendor.vendorId);
    setTimeout(() => setCopiedId(null), 1500);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">
            Outbox — RFx Invitations
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Generated RFx dispatch log for {rfx.rfxId} · Issued{' '}
            <span className="font-mono">{formatIstDate(rfx.issuedDate)}</span> (read-only simulation)
          </p>
        </div>
        <div className="text-xs text-slate-600 font-mono tabular-nums">
          {vendors.length} invitation{vendors.length === 1 ? '' : 's'}
        </div>
      </div>

      <div className="space-y-3">
        {vendors.map((vendor) => {
          const body = buildBody(vendor);
          return (
            <div
              key={vendor.vendorId}
              className="bg-white border border-slate-200 rounded-md overflow-hidden"
            >
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs min-w-0">
                  <Send className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  <span className="font-semibold text-slate-900">
                    {vendor.name}
                  </span>
                  <span className="text-slate-400">·</span>
                  <span className="font-mono text-slate-600 truncate">
                    {vendor.contactEmail}
                  </span>
                  <span className="text-slate-400">·</span>
                  <span className="text-slate-500">{vendor.city}</span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span className="px-2 py-0.5 text-[11px] font-medium bg-emerald-50 text-emerald-800 rounded">
                    Sent · {formatIstDate(rfx.issuedDate)}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopy(vendor)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50"
                  >
                    {copiedId === vendor.vendorId ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-700" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        Copy
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div className="p-4 text-xs space-y-2">
                <div>
                  <span className="text-slate-500 font-medium">Subject: </span>
                  <span className="font-semibold text-slate-900">{subject}</span>
                </div>
                <pre className="whitespace-pre-wrap font-sans text-slate-700 leading-relaxed pt-2 border-t border-slate-100">
                  {body}
                </pre>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
