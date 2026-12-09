import React, { useCallback, useEffect, useState } from 'react';
import {
  LayoutDashboard,
  ReceiptText,
  Boxes,
  PieChart,
  Bell,
  Scale,
  ArrowLeftRight,
  FileSpreadsheet,
  LogOut,
  Menu,
  X,
  Plus,
  Download,
} from 'lucide-react';
import { useLedger } from '../context/LedgerContext';
import { DashboardHome } from './DashboardHome';
import { TransactionsView } from './TransactionsView';
import { InventoryView } from './InventoryView';
import { BudgetAllocationView } from './BudgetAllocationView';
import { FinancialStatementsView } from './FinancialStatementsView';
import { NotificationsView } from './NotificationsView';
import { TransactionModal } from './TransactionModal';
import { InventoryModal } from './InventoryModal';
import {
  InventoryItem,
  TransactionRecord,
  TransactionType,
} from '../types/accounting';

type NavTab =
  | 'home'
  | 'transactions'
  | 'inventory'
  | 'budget'
  | 'notifications'
  | 'balance_sheet'
  | 'cash_flow'
  | 'profit_loss';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface NavItem {
  id: NavTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'home', label: 'Overview', icon: LayoutDashboard },
  { id: 'transactions', label: 'Transactions', icon: ReceiptText },
  { id: 'inventory', label: 'Inventory', icon: Boxes },
  { id: 'budget', label: 'Budget Allocations', icon: PieChart },
  { id: 'notifications', label: 'Notifications', icon: Bell },
];

const STATEMENT_NAV_ITEMS: NavItem[] = [
  { id: 'balance_sheet', label: 'Balance Sheet', icon: Scale },
  { id: 'cash_flow', label: 'Cash Flow Statement', icon: ArrowLeftRight },
  { id: 'profit_loss', label: 'Profit & Loss', icon: FileSpreadsheet },
];

const TAB_TITLES: Record<NavTab, string> = {
  home: 'Overview',
  transactions: 'Transactions & Petty Cash',
  inventory: 'Inventory Management',
  budget: 'Budget Allocations',
  notifications: 'Notifications & Push Alerts',
  balance_sheet: 'Balance Sheet',
  cash_flow: 'Cash Flow Statement',
  profit_loss: 'Profit & Loss Statement',
};

const VALID_TABS: NavTab[] = [
  'home',
  'transactions',
  'inventory',
  'budget',
  'notifications',
  'balance_sheet',
  'cash_flow',
  'profit_loss',
];

export function WorkspaceShell() {
  const {
    userProfile,
    isAdmin,
    offlineWarning,
    inventory,
    budgetConfig,
    financialSummary,
    unreadNotificationCount,
    logout,
    addTransaction,
    updateTransaction,
    addInventoryItem,
    updateInventoryItem,
    markNotificationRead,
  } = useLedger();

  const [activeTab, setActiveTab] = useState<NavTab>('home');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [highlightedTxId, setHighlightedTxId] = useState<string | null>(null);
  const [highlightedItemId, setHighlightedItemId] = useState<string | null>(null);
  const [installPromptEvent, setInstallPromptEvent] =
    useState<BeforeInstallPromptEvent | null>(null);

  // Transaction modal state
  const [txModalOpen, setTxModalOpen] = useState(false);
  const [txInitialType, setTxInitialType] = useState<TransactionType>('sale');
  const [editingTx, setEditingTx] = useState<TransactionRecord | null>(null);

  // Inventory modal state
  const [invModalOpen, setInvModalOpen] = useState(false);
  const [editingInv, setEditingInv] = useState<InventoryItem | null>(null);

  const navigateFromLink = useCallback(
    (rawLink: string, notificationId?: string) => {
      try {
        const parsed = new URL(rawLink, window.location.origin);
        const tabParam = parsed.searchParams.get('tab') as NavTab | null;
        const txId = parsed.searchParams.get('txId');
        const itemId = parsed.searchParams.get('itemId');
        const notifId = notificationId || parsed.searchParams.get('notifId');

        if (notifId) {
          void markNotificationRead(notifId, true).catch(() => {});
        }
        if (txId) {
          setHighlightedTxId(txId);
          setActiveTab('transactions');
        } else if (itemId) {
          setHighlightedItemId(itemId);
          setActiveTab('inventory');
        } else if (tabParam && VALID_TABS.includes(tabParam)) {
          setActiveTab(tabParam);
        } else {
          setActiveTab('notifications');
        }
        setMobileMenuOpen(false);
      } catch {
        setActiveTab('notifications');
      }
    },
    [markNotificationRead]
  );

  // Read initial deep-link params (when opened from a locked-screen or closed-app push notification)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.location.search) {
      navigateFromLink(window.location.href);
      window.history.replaceState({}, '', '/');
    }
  }, [navigateFromLink]);

  // Listen for Service Worker deep-link navigation when app is already running
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const handleMessage = (event: MessageEvent) => {
      if (event.data?.type === 'NAVIGATE_NOTIFICATION' && event.data?.link) {
        navigateFromLink(String(event.data.link), event.data.notificationId);
      }
    };
    navigator.serviceWorker.addEventListener('message', handleMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', handleMessage);
    };
  }, [navigateFromLink]);

  // Capture Android/Desktop Chrome PWA install prompt for mobile lock-screen notifications
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPromptEvent(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstallPromptEvent(null);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const handleInstallApp = async () => {
    if (!installPromptEvent) return;
    await installPromptEvent.prompt();
    await installPromptEvent.userChoice.catch(() => {});
    setInstallPromptEvent(null);
  };

  const openNewTransaction = (type: TransactionType = 'sale') => {
    setEditingTx(null);
    setTxInitialType(type);
    setTxModalOpen(true);
  };

  const openEditTransaction = (tx: TransactionRecord) => {
    setEditingTx(tx);
    setTxInitialType(tx.type);
    setTxModalOpen(true);
  };

  const openNewInventory = () => {
    setEditingInv(null);
    setInvModalOpen(true);
  };

  const openEditInventory = (item: InventoryItem) => {
    setEditingInv(item);
    setInvModalOpen(true);
  };

  const handleNavClick = (tab: NavTab) => {
    setActiveTab(tab);
    setMobileMenuOpen(false);
    if (tab !== 'transactions') setHighlightedTxId(null);
    if (tab !== 'inventory') setHighlightedItemId(null);
  };

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 bg-white border-r border-slate-200 print:hidden">
        <div className="h-14 px-5 flex items-center border-b border-slate-200">
          <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            Ledger Book
          </span>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            const showUnread = item.id === 'notifications' && unreadNotificationCount > 0;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavClick(item.id)}
                className={`w-full h-11 px-3.5 rounded-lg text-sm font-medium flex items-center justify-between gap-2 transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </span>
                {showUnread && (
                  <span
                    className={`px-1.5 py-0.5 text-[11px] font-bold rounded tabular-nums ${
                      isActive
                        ? 'bg-white text-slate-900'
                        : 'bg-teal-600 text-white'
                    }`}
                  >
                    {unreadNotificationCount > 99 ? '99+' : unreadNotificationCount}
                  </span>
                )}
              </button>
            );
          })}

          <div className="pt-4 pb-1 px-3.5 text-xs font-semibold text-slate-400">
            Financial Statements
          </div>
          {STATEMENT_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavClick(item.id)}
                className={`w-full h-11 px-3.5 rounded-lg text-sm font-medium flex items-center gap-3 transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-3">
          <div className="text-xs">
            <div className="font-semibold text-slate-900 truncate">
              {userProfile?.displayName || userProfile?.username}
            </div>
            <div className="text-slate-500 mt-0.5">
              {userProfile?.username} · {isAdmin ? 'Administrator' : 'Standard User'}
            </div>
          </div>
          <button
            type="button"
            onClick={logout}
            className="w-full h-10 px-3 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 flex items-center justify-center gap-2"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex print:hidden">
          <div
            className="fixed inset-0 bg-slate-900/50"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-72 max-w-[85vw] bg-white h-full flex flex-col border-r border-slate-200 z-50">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200">
              <span className="text-base font-bold text-slate-900">
                Ledger Book
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="w-10 h-10 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <nav className="flex-1 p-3 space-y-1 overflow-y-auto" aria-label="Mobile navigation">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                const showUnread = item.id === 'notifications' && unreadNotificationCount > 0;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavClick(item.id)}
                    className={`w-full h-11 px-3.5 rounded-lg text-sm font-medium flex items-center justify-between gap-2 transition-colors whitespace-nowrap ${
                      isActive
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    <span className="flex items-center gap-3">
                      <Icon className="w-4 h-4 shrink-0" />
                      <span>{item.label}</span>
                    </span>
                    {showUnread && (
                      <span
                        className={`px-1.5 py-0.5 text-[11px] font-bold rounded tabular-nums ${
                          isActive
                            ? 'bg-white text-slate-900'
                            : 'bg-teal-600 text-white'
                        }`}
                      >
                        {unreadNotificationCount > 99 ? '99+' : unreadNotificationCount}
                      </span>
                    )}
                  </button>
                );
              })}

              <div className="pt-4 pb-1 px-3.5 text-xs font-semibold text-slate-400">
                Financial Statements
              </div>
              {STATEMENT_NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavClick(item.id)}
                    className={`w-full h-11 px-3.5 rounded-lg text-sm font-medium flex items-center gap-3 transition-colors whitespace-nowrap ${
                      isActive
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>

            <div className="p-4 border-t border-slate-200 space-y-3">
              <div className="text-xs">
                <div className="font-semibold text-slate-900">
                  {userProfile?.displayName || userProfile?.username}
                </div>
                <div className="text-slate-500 mt-0.5">
                  {userProfile?.username} · {isAdmin ? 'Administrator' : 'Standard User'}
                </div>
              </div>
              <button
                type="button"
                onClick={logout}
                className="w-full h-11 px-3 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 flex items-center justify-center gap-2"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 print:pl-0 flex flex-col min-w-0">
        <header className="sticky top-0 z-30 h-14 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 print:hidden">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden w-10 h-10 -ml-2 flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm text-slate-500 truncate flex items-center gap-2">
              <span className="hidden sm:inline font-medium text-slate-700">
                Ledger Book
              </span>
              <span className="hidden sm:inline text-slate-400">/</span>
              <span className="font-semibold text-slate-900 truncate">
                {TAB_TITLES[activeTab]}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {installPromptEvent && (
              <button
                type="button"
                onClick={handleInstallApp}
                className="h-9 px-3 text-xs font-semibold text-teal-700 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Install App</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => handleNavClick('notifications')}
              aria-label="Open notifications"
              className="relative w-9 h-9 flex items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 shrink-0"
            >
              <Bell className="w-4 h-4" />
              {unreadNotificationCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-teal-600 text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                  {unreadNotificationCount > 99 ? '99+' : unreadNotificationCount}
                </span>
              )}
            </button>

            {isAdmin ? (
              <button
                type="button"
                onClick={() => openNewTransaction('sale')}
                className="h-9 px-3.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>New Entry</span>
              </button>
            ) : (
              <span className="hidden sm:inline text-xs font-medium text-slate-500 whitespace-nowrap">
                View-only access
              </span>
            )}
          </div>
        </header>

        {offlineWarning && (
          <div className="bg-amber-50 border-b border-amber-200 px-4 sm:px-6 py-2.5 text-xs text-amber-900">
            Firestore appears offline. Changes will sync automatically once your connection is restored.
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
          {activeTab === 'home' && (
            <DashboardHome
              onNavigate={setActiveTab}
              onOpenNewTransaction={openNewTransaction}
            />
          )}
          {activeTab === 'transactions' && (
            <TransactionsView
              highlightedTxId={highlightedTxId}
              onOpenNewTransaction={openNewTransaction}
              onEditTransaction={openEditTransaction}
            />
          )}
          {activeTab === 'inventory' && (
            <InventoryView
              highlightedItemId={highlightedItemId}
              onOpenNewItem={openNewInventory}
              onEditItem={openEditInventory}
              onRestockItem={() => openNewTransaction('purchase')}
            />
          )}
          {activeTab === 'budget' && <BudgetAllocationView />}
          {activeTab === 'notifications' && (
            <NotificationsView onNavigateLink={navigateFromLink} />
          )}
          {(activeTab === 'balance_sheet' ||
            activeTab === 'cash_flow' ||
            activeTab === 'profit_loss') && (
            <FinancialStatementsView statementType={activeTab} />
          )}
        </main>
      </div>

      {/* Modals (Admin only) */}
      {isAdmin && (
        <>
          <TransactionModal
            isOpen={txModalOpen}
            onClose={() => setTxModalOpen(false)}
            inventory={inventory}
            currencySymbol={budgetConfig.currencySymbol || 'Rs '}
            totalFundsAvailable={financialSummary.totalFundsAvailable}
            initialType={txInitialType}
            editingTransaction={editingTx}
            isAdmin={isAdmin}
            onSave={async (input, editId) => {
              if (editId) {
                await updateTransaction(editId, input);
              } else {
                await addTransaction(input);
              }
            }}
          />

          <InventoryModal
            isOpen={invModalOpen}
            onClose={() => setInvModalOpen(false)}
            editingItem={editingInv}
            currencySymbol={budgetConfig.currencySymbol || 'Rs '}
            totalFundsAvailable={financialSummary.totalFundsAvailable}
            onSave={async (input, editId) => {
              if (editId) {
                await updateInventoryItem(editId, input);
              } else {
                await addInventoryItem(input);
              }
            }}
          />
        </>
      )}
    </div>
  );
}
