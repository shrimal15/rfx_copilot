import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { AuditLogEntryDoc } from '../types/rfx';
import { formatIstDateTime } from '../utils/formatters';

interface AuditLogPageProps {
  entries: AuditLogEntryDoc[];
}

export function AuditLogPage({ entries }: AuditLogPageProps) {
  const [search, setSearch] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (e) =>
        e.action.toLowerCase().includes(q) ||
        e.entityType.toLowerCase().includes(q) ||
        e.entityId.toLowerCase().includes(q) ||
        (e.note || '').toLowerCase().includes(q)
    );
  }, [entries, search]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">
            Audit Log
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Chronological record of imports, vendor responses, and workspace configuration changes (newest first).
          </p>
        </div>

        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search action, entity, note..."
          className="px-3 py-1.5 text-xs border border-slate-300 rounded w-64 bg-white focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
        />
      </div>

      <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-xs">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th className="w-8 px-2 py-2.5" />
                <th className="px-3 py-2.5 text-left font-semibold whitespace-nowrap">
                  Timestamp (IST)
                </th>
                <th className="px-3 py-2.5 text-left font-semibold whitespace-nowrap">
                  Actor
                </th>
                <th className="px-3 py-2.5 text-left font-semibold whitespace-nowrap">
                  Action
                </th>
                <th className="px-3 py-2.5 text-left font-semibold whitespace-nowrap">
                  Entity
                </th>
                <th className="px-3 py-2.5 text-left font-semibold">Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((entry) => {
                const isExpanded = expandedId === entry.auditId;
                const hasDiff = Boolean(entry.before || entry.after);
                return (
                  <tr
                    key={entry.auditId}
                    onClick={() =>
                      hasDiff &&
                      setExpandedId(isExpanded ? null : entry.auditId)
                    }
                    className={`${
                      hasDiff ? 'cursor-pointer hover:bg-slate-50' : ''
                    }`}
                  >
                    <td className="px-2 py-2 text-slate-400 align-top">
                      {hasDiff ? (
                        isExpanded ? (
                          <ChevronDown className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" />
                        )
                      ) : null}
                    </td>
                    <td className="px-3 py-2 font-mono tabular-nums text-slate-600 whitespace-nowrap align-top">
                      {formatIstDateTime(entry.timestamp)}
                    </td>
                    <td className="px-3 py-2 capitalize text-slate-700 whitespace-nowrap align-top">
                      {entry.actor}
                    </td>
                    <td className="px-3 py-2 font-mono font-medium text-slate-900 whitespace-nowrap align-top">
                      {entry.action}
                    </td>
                    <td className="px-3 py-2 font-mono text-slate-700 whitespace-nowrap align-top">
                      {entry.entityType} · {entry.entityId}
                    </td>
                    <td className="px-3 py-2 text-slate-700 align-top">
                      <div>{entry.note || '—'}</div>
                      {isExpanded && hasDiff && (
                        <div className="mt-2 grid grid-cols-1 md:grid-cols-2 gap-2">
                          {entry.before && (
                            <pre className="p-2 bg-slate-50 border border-slate-200 rounded font-mono text-[11px] overflow-x-auto">
                              Before: {entry.before}
                            </pre>
                          )}
                          {entry.after && (
                            <pre className="p-2 bg-slate-50 border border-slate-200 rounded font-mono text-[11px] overflow-x-auto">
                              After: {entry.after}
                            </pre>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-8 text-center text-slate-500"
                  >
                    No audit log entries recorded yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
