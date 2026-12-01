import { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  CheckSquare,
  Database,
  FileText,
  History,
  Inbox,
  Send,
  Settings,
  Sparkles,
} from 'lucide-react';
import { DEMO_WORKSPACE_ID, testConnection } from './firebase';
import { subscribeWorkspace } from './services/firestoreService';
import type {
  AttachmentDoc,
  AuditLogEntryDoc,
  DocumentRecordDoc,
  HistoricalContractEntryDoc,
  NavSection,
  QuestionnaireAnswerDoc,
  QuoteValueDoc,
  ResponseDoc,
  RfxDoc,
  SettingsDoc,
  VendorDoc,
  VendorTermsDoc,
} from './types/rfx';
import {
  computeDeadlineStatus,
  formatIstDateTime,
} from './utils/formatters';
import { ErrorBoundary } from './components/ErrorBoundary';
import { RfxPage } from './components/RfxPage';
import { HistoricalDataPage } from './components/HistoricalDataPage';
import { OutboxPage } from './components/OutboxPage';
import { InboxPage } from './components/InboxPage';
import { AuditLogPage } from './components/AuditLogPage';
import { ComparisonPage } from './components/ComparisonPage';
import { SettingsPage } from './components/SettingsPage';
import { ComingNextPage } from './components/ComingNextPage';

const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  icon: typeof FileText;
  comingNext?: boolean;
}> = [
  { id: 'rfx', label: 'RFx', icon: FileText },
  { id: 'historical_data', label: 'Historical Data', icon: Database },
  { id: 'outbox', label: 'Outbox', icon: Send },
  { id: 'inbox', label: 'Inbox', icon: Inbox },
  {
    id: 'review_queue',
    label: 'Review Queue',
    icon: CheckSquare,
    comingNext: true,
  },
  { id: 'comparison', label: 'Comparison', icon: BarChart3, comingNext: true },
  { id: 'analyst', label: 'Analyst', icon: Sparkles, comingNext: true },
  { id: 'audit_log', label: 'Audit Log', icon: History },
];

function WorkspaceShell() {
  const [activeNav, setActiveNav] = useState<NavSection>('rfx');
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [rfxList, setRfxList] = useState<RfxDoc[]>([]);
  const [vendors, setVendors] = useState<VendorDoc[]>([]);
  const [responses, setResponses] = useState<ResponseDoc[]>([]);
  const [attachments, setAttachments] = useState<AttachmentDoc[]>([]);
  const [quoteValues, setQuoteValues] = useState<QuoteValueDoc[]>([]);
  const [vendorTerms, setVendorTerms] = useState<VendorTermsDoc[]>([]);
  const [questionnaireAnswers, setQuestionnaireAnswers] = useState<
    QuestionnaireAnswerDoc[]
  >([]);
  const [documents, setDocuments] = useState<DocumentRecordDoc[]>([]);
  const [historicalContract, setHistoricalContract] = useState<
    HistoricalContractEntryDoc[]
  >([]);
  const [settings, setSettings] = useState<SettingsDoc | null>(null);
  const [auditLog, setAuditLog] = useState<AuditLogEntryDoc[]>([]);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    testConnection();
    const unsub = subscribeWorkspace(DEMO_WORKSPACE_ID, {
      onRfx: setRfxList,
      onVendors: setVendors,
      onResponses: setResponses,
      onAttachments: setAttachments,
      onQuoteValues: setQuoteValues,
      onVendorTerms: setVendorTerms,
      onQuestionnaireAnswers: setQuestionnaireAnswers,
      onDocuments: setDocuments,
      onHistoricalContract: setHistoricalContract,
      onSettings: setSettings,
      onAuditLog: setAuditLog,
    });
    return () => unsub();
  }, []);

  const activeRfx = useMemo(() => rfxList[0] ?? null, [rfxList]);

  const deadlineStatus = useMemo(() => {
    if (!activeRfx) return null;
    return computeDeadlineStatus(activeRfx.deadline, nowMs);
  }, [activeRfx, nowMs]);

  return (
    <div className="min-h-screen bg-slate-50 flex text-slate-900">
      {/* Left Sidebar (240px) */}
      <aside className="w-60 shrink-0 bg-white border-r border-slate-200 flex flex-col justify-between sticky top-0 h-screen">
        <div>
          <div className="h-14 px-4 flex items-center border-b border-slate-200">
            <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
              RFx Copilot
            </span>
          </div>

          <nav className="p-2.5 space-y-0.5" aria-label="Primary navigation">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeNav === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveNav(item.id)}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-blue-50 text-blue-800'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </span>
                  {item.id === 'inbox' && responses.length > 0 && (
                    <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                      {responses.length}
                    </span>
                  )}
                  {item.comingNext && (
                    <span className="text-[10px] text-slate-400">Soon</span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="p-2.5 border-t border-slate-200 space-y-1">
          <button
            type="button"
            onClick={() => setActiveNav('settings')}
            className={`w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded transition-colors whitespace-nowrap ${
              activeNav === 'settings'
                ? 'bg-blue-50 text-blue-800'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <Settings className="w-4 h-4 shrink-0" />
            <span>Settings</span>
          </button>

          <div className="px-3 py-2 border-t border-slate-100 pt-2.5">
            <div className="text-xs font-medium text-slate-900 truncate">
              Category Buyer
            </div>
            <div className="text-[11px] text-slate-500 truncate">
              Single-user demo
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar */}
        <header className="h-14 bg-white border-b border-slate-200 px-6 flex items-center justify-between gap-8 sticky top-0 z-20">
          <div className="flex items-center gap-3 text-xs min-w-0 truncate">
            {activeRfx ? (
              <>
                <span className="font-mono font-semibold text-slate-900 whitespace-nowrap shrink-0">
                  {activeRfx.rfxId}
                </span>
                <span className="text-slate-300" aria-hidden="true">
                  ·
                </span>
                <span className="text-slate-700 truncate">
                  {activeRfx.buyer.company}
                  {activeRfx.buyer.buyerName
                    ? ` · ${activeRfx.buyer.buyerName}`
                    : ''}
                </span>
              </>
            ) : (
              <span className="text-slate-500">No active RFx loaded</span>
            )}
          </div>

          <div className="flex items-center gap-3 text-xs shrink-0">
            {activeRfx && (
              <>
                <span className="text-slate-500 whitespace-nowrap">
                  Submission deadline:{' '}
                  <span className="font-mono text-slate-800 tabular-nums">
                    {deadlineStatus?.hasDeadline
                      ? formatIstDateTime(activeRfx.deadline)
                      : 'Not set'}
                  </span>
                </span>
                {deadlineStatus && (
                  <span
                    className={`px-2 py-0.5 text-[11px] font-semibold font-mono tabular-nums rounded whitespace-nowrap ${
                      deadlineStatus.urgency === 'closed'
                        ? 'bg-red-100 text-red-800'
                        : deadlineStatus.urgency === 'warning'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-emerald-50 text-emerald-800'
                    }`}
                  >
                    {deadlineStatus.label}
                  </span>
                )}
              </>
            )}
          </div>
        </header>

        {/* Page Viewport */}
        <main className="flex-1 p-6 max-w-[1320px] w-full">
          {activeNav === 'rfx' && (
            <RfxPage
              ownerUid={DEMO_WORKSPACE_ID}
              rfx={activeRfx}
              questionnaireAnswers={questionnaireAnswers}
            />
          )}

          {activeNav === 'historical_data' && (
            <HistoricalDataPage
              ownerUid={DEMO_WORKSPACE_ID}
              rfx={activeRfx}
              vendors={vendors}
              historicalEntries={historicalContract}
              questionnaireAnswers={questionnaireAnswers}
            />
          )}

          {activeNav === 'outbox' && (
            <OutboxPage rfx={activeRfx} vendors={vendors} />
          )}

          {activeNav === 'inbox' && (
            <InboxPage
              ownerUid={DEMO_WORKSPACE_ID}
              rfx={activeRfx}
              vendors={vendors}
              responses={responses}
              attachments={attachments}
              quoteValues={quoteValues}
              vendorTerms={vendorTerms}
              questionnaireAnswers={questionnaireAnswers}
              documents={documents}
            />
          )}

          {activeNav === 'review_queue' && (
            <ComingNextPage
              title="Review Queue"
              description="Coming next — AI-extracted line item prices, unit conversions, spec deviations, and low-confidence fields requiring buyer verification will appear here."
            />
          )}

          {activeNav === 'comparison' && (
            <ComparisonPage
              rfx={activeRfx}
              vendors={vendors}
              responses={responses}
              vendorTerms={vendorTerms}
              questionnaireAnswers={questionnaireAnswers}
            />
          )}

          {activeNav === 'analyst' && (
            <ComingNextPage
              title="Category Analyst"
              description="Coming next — server-side Gemini procurement analysis covering cost drivers, commercial terms deltas, and award recommendations."
            />
          )}

          {activeNav === 'audit_log' && <AuditLogPage entries={auditLog} />}

          {activeNav === 'settings' && (
            <SettingsPage
              ownerUid={DEMO_WORKSPACE_ID}
              settings={settings}
              vendors={vendors}
            />
          )}
        </main>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <WorkspaceShell />
    </ErrorBoundary>
  );
}
