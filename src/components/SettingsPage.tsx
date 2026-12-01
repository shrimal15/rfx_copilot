import { useEffect, useState } from 'react';
import { Plus, RotateCcw, Save, Trash2 } from 'lucide-react';
import type {
  FreightAssumptionSetting,
  FreightBasis,
  FxRateSetting,
  SettingsDoc,
  VendorDoc,
} from '../types/rfx';
import { formatInr } from '../utils/formatters';
import {
  resetDemoData,
  saveWorkspaceSettings,
} from '../services/firestoreService';

interface SettingsPageProps {
  ownerUid: string;
  settings: SettingsDoc | null;
  vendors: VendorDoc[];
}

const DEFAULT_FX: FxRateSetting[] = [
  {
    currency: 'USD',
    rateToInr: 84.5,
    asOfDate: new Date().toISOString().slice(0, 10),
    source: 'RBI reference rate',
  },
];

export function SettingsPage({
  ownerUid,
  settings,
  vendors,
}: SettingsPageProps) {
  const [fxRates, setFxRates] = useState<FxRateSetting[]>(
    settings?.fxRates?.length ? settings.fxRates : DEFAULT_FX
  );
  const [freightAssumptions, setFreightAssumptions] = useState<
    FreightAssumptionSetting[]
  >(settings?.freightAssumptions || []);

  const [saving, setSaving] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [banner, setBanner] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    if (settings) {
      setFxRates(settings.fxRates.length ? settings.fxRates : DEFAULT_FX);
      setFreightAssumptions(settings.freightAssumptions || []);
    }
  }, [settings]);

  // Ensure every invited vendor has an editable row in freightAssumptions
  useEffect(() => {
    if (vendors.length === 0) return;
    setFreightAssumptions((prev) => {
      const byVendor = new Map(prev.map((p) => [p.vendorId, p]));
      let changed = false;
      for (const v of vendors) {
        if (!byVendor.has(v.vendorId)) {
          byVendor.set(v.vendorId, {
            vendorId: v.vendorId,
            basis: 'included',
            value: 0,
            note: '',
          });
          changed = true;
        }
      }
      return changed ? Array.from(byVendor.values()) : prev;
    });
  }, [vendors]);

  const handleSave = async () => {
    setSaving(true);
    setBanner(null);
    try {
      await saveWorkspaceSettings(ownerUid, fxRates, freightAssumptions);
      setBanner({
        type: 'success',
        text: 'Settings saved to Firestore.',
      });
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to save settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleResetDemo = async () => {
    setResetting(true);
    setBanner(null);
    try {
      const res = await resetDemoData(ownerUid);
      setConfirmReset(false);
      setBanner({
        type: 'success',
        text: `Demo data reset complete (${res.deletedCount} records deleted). RFx, historical contract, and settings were preserved.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to reset demo data.',
      });
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">
            Workspace Settings
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Configure FX conversion rates, vendor freight assumptions, and workspace maintenance.
          </p>
        </div>

        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <Save className="w-3.5 h-3.5" />
          {saving ? 'Saving...' : 'Save settings'}
        </button>
      </div>

      {banner && (
        <div
          className={`px-4 py-2.5 text-xs rounded border ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* FX Rates */}
      <section className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Foreign Exchange Rates (to INR)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Used when normalizing non-INR vendor quotes into landed INR per UOM.
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              setFxRates((prev) => [
                ...prev,
                {
                  currency: 'EUR',
                  rateToInr: 90.0,
                  asOfDate: new Date().toISOString().slice(0, 10),
                  source: 'Manual entry',
                },
              ])
            }
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50"
          >
            <Plus className="w-3.5 h-3.5" />
            Add currency
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="px-3 py-2 text-left font-semibold">Currency</th>
                <th className="px-3 py-2 text-left font-semibold">
                  Rate to INR
                </th>
                <th className="px-3 py-2 text-left font-semibold">As of Date</th>
                <th className="px-3 py-2 text-left font-semibold">Source</th>
                <th className="w-12 px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {fxRates.map((fx, idx) => (
                <tr key={idx}>
                  <td className="px-3 py-2">
                    <input
                      type="text"
                      value={fx.currency}
                      onChange={(e) =>
                        setFxRates((prev) =>
                          prev.map((item, i) =>
                            i === idx
                              ? { ...item, currency: e.target.value.toUpperCase() }
                              : item
                          )
                        )
                      }
                      className="w-20 px-2 py-1 font-mono border border-slate-300 rounded"
                    />
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        step="0.01"
                        value={fx.rateToInr}
                        onChange={(e) =>
                          setFxRates((prev) =>
                            prev.map((item, i) =>
                              i === idx
                                ? { ...item, rateToInr: Number(e.target.value) || 0 }
                                : item
                            )
                          )
                        }
                        className="w-28 px-2 py-1 font-mono tabular-nums border border-slate-300 rounded"
                      />
                      <span className="font-mono text-slate-500 tabular-nums">
                        ({formatInr(fx.rateToInr)})
                      </span>
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <input
                      type="date"
                      value={fx.asOfDate}
                      onChange={(e) =>
                        setFxRates((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, asOfDate: e.target.value } : item
                          )
                        )
                      }
                      className="px-2 py-1 font-mono border border-slate-300 rounded"
                    />
                  </td>
                  <td className="px-3 py-2">
                    <input
                      type="text"
                      value={fx.source}
                      onChange={(e) =>
                        setFxRates((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, source: e.target.value } : item
                          )
                        )
                      }
                      className="w-full px-2 py-1 border border-slate-300 rounded"
                    />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      onClick={() =>
                        setFxRates((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="p-1 text-slate-400 hover:text-red-700"
                      aria-label="Delete currency"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Freight Assumptions */}
      <section className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-900">
            Vendor Freight Assumptions
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Buyer-editable freight overrides applied when calculating landed INR costs.
          </p>
        </div>

        {freightAssumptions.length === 0 ? (
          <p className="p-4 text-xs text-slate-500">
            Import an RFx first to configure freight assumptions per invited vendor.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-3 py-2 text-left font-semibold">Vendor</th>
                  <th className="px-3 py-2 text-left font-semibold">Basis</th>
                  <th className="px-3 py-2 text-left font-semibold">Value</th>
                  <th className="px-3 py-2 text-left font-semibold">Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {freightAssumptions.map((fa, idx) => {
                  const vendorName =
                    vendors.find((v) => v.vendorId === fa.vendorId)?.name ||
                    fa.vendorId;
                  return (
                    <tr key={fa.vendorId}>
                      <td className="px-3 py-2 font-medium text-slate-900">
                        <div>{vendorName}</div>
                        <div className="font-mono text-[11px] text-slate-400">
                          {fa.vendorId}
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <select
                          value={fa.basis}
                          onChange={(e) =>
                            setFreightAssumptions((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? {
                                      ...item,
                                      basis: e.target.value as FreightBasis,
                                    }
                                  : item
                              )
                            )
                          }
                          className="px-2 py-1 border border-slate-300 rounded bg-white"
                        >
                          <option value="included">Included in price</option>
                          <option value="per_kg">INR per kg</option>
                          <option value="percent_estimate">
                            Percent estimate (%)
                          </option>
                          <option value="at_actuals_no_estimate">
                            At actuals (no estimate)
                          </option>
                        </select>
                      </td>
                      <td className="px-3 py-2">
                        <input
                          type="number"
                          step="0.01"
                          value={fa.value}
                          onChange={(e) =>
                            setFreightAssumptions((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? { ...item, value: Number(e.target.value) || 0 }
                                  : item
                              )
                            )
                          }
                          className="w-24 px-2 py-1 font-mono tabular-nums border border-slate-300 rounded"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <input
                          type="text"
                          value={fa.note}
                          onChange={(e) =>
                            setFreightAssumptions((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, note: e.target.value } : item
                              )
                            )
                          }
                          placeholder="e.g. Chakan lane estimate"
                          className="w-full px-2 py-1 border border-slate-300 rounded"
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Reset Demo Data */}
      <section className="bg-white border border-red-200 rounded-md p-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Reset demo data
            </h2>
            <p className="text-xs text-slate-600 mt-1">
              Deletes all vendor responses, attachments, extracted values, vendor terms, documents, and audit entries while keeping your RFx, historical contract, and settings intact.
            </p>
          </div>

          {!confirmReset ? (
            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset demo data
            </button>
          ) : (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                disabled={resetting}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleResetDemo}
                disabled={resetting}
                className="px-3 py-1.5 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded disabled:opacity-50"
              >
                {resetting ? 'Resetting...' : 'Confirm reset'}
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
