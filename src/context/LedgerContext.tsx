import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import {
  User,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
} from 'firebase/auth';
import {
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
} from 'firebase/firestore';
import {
  AllowedUsername,
  BudgetConfig,
  CategoryBreakdownRow,
  DEFAULT_BUDGET_CONFIG,
  DEFAULT_NOTIFICATION_SETTINGS,
  FinancialSummary,
  InventoryItem,
  InventorySummary,
  NotificationDeliveryLog,
  NotificationEventType,
  NotificationRecord,
  NotificationSettings,
  PaymentMethod,
  PushSubscriptionRecord,
  SCHEMA_LIMITS,
  TransactionRecord,
  TransactionType,
  UserNotificationPrefs,
  UserProfile,
} from '../types/accounting';
import { auth, db, handleFirestoreError, OperationType, testFirestoreConnection } from '../lib/firebase';
import {
  computeCategoryBreakdown,
  computeFinancialSummary,
  computeInventorySummary,
  formatCurrency,
  generateDocId,
} from '../lib/accounting';
import {
  clearBrowserPushSubscription,
  dispatchNotificationApi,
  getOrCreateDeviceId,
  obtainPushDeviceTokens,
  registerPushServiceWorker,
} from '../lib/pushNotifications';

const ACCOUNT_MAP: Record<AllowedUsername, { email: string; password: string; displayName: string; role: 'admin' | 'user' }> = {
  admin: {
    email: 'admin@ledgerflow.local',
    password: 'arlo1234',
    displayName: 'Arlo Admin',
    role: 'admin',
  },
  user: {
    email: 'user@ledgerflow.local',
    password: 'user1234',
    displayName: 'Standard User',
    role: 'user',
  },
};

export interface TransactionInput {
  type: TransactionType;
  title: string;
  category: string;
  amount: number;
  costAmount?: number;
  quantity?: number;
  inventoryItemId?: string;
  paymentMethod: PaymentMethod;
  notes?: string;
  transactionDate: string;
}

export interface InventoryInput {
  sku: string;
  name: string;
  category: string;
  totalStockLevel: number;
  stockRemaining: number;
  reorderLevel: number;
  unitCost: number;
  unitPrice: number;
  unitLabel: string;
  paymentMethod?: PaymentMethod;
  purchaseDate?: string;
}

interface LedgerContextValue {
  authReady: boolean;
  firebaseUser: User | null;
  userProfile: UserProfile | null;
  isAdmin: boolean;
  dataLoading: boolean;
  authError: string | null;
  providerSetupRequired: boolean;
  offlineWarning: boolean;
  transactions: TransactionRecord[];
  inventory: InventoryItem[];
  budgetConfig: BudgetConfig;
  financialSummary: FinancialSummary;
  inventorySummary: InventorySummary;
  categoryBreakdown: CategoryBreakdownRow[];
  notifications: NotificationRecord[];
  unreadNotificationCount: number;
  notificationSettings: NotificationSettings;
  userNotificationPrefs: UserNotificationPrefs | null;
  pushSubscriptions: PushSubscriptionRecord[];
  notificationLogs: NotificationDeliveryLog[];
  workspaceUsers: UserProfile[];
  currentDeviceId: string;
  loginWithCredentials: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  clearAuthError: () => void;
  addTransaction: (input: TransactionInput) => Promise<void>;
  updateTransaction: (id: string, updates: Partial<TransactionInput>) => Promise<void>;
  deleteTransaction: (id: string) => Promise<void>;
  addInventoryItem: (input: InventoryInput) => Promise<void>;
  updateInventoryItem: (id: string, updates: Partial<InventoryInput>) => Promise<void>;
  deleteInventoryItem: (id: string) => Promise<void>;
  updateBudgetConfig: (
    updates: Pick<
      BudgetConfig,
      | 'advertisingPct'
      | 'brandingPct'
      | 'reinvestmentPct'
      | 'savingsPct'
      | 'pettyCashOpeningFloat'
      | 'openingFundBalance'
      | 'currencySymbol'
    >
  ) => Promise<void>;
  clearAllRecords: () => Promise<void>;
  enableDevicePush: () => Promise<PushSubscriptionRecord>;
  disableDevicePush: (subscriptionId?: string) => Promise<void>;
  syncDevicePushIfGranted: () => Promise<void>;
  updateUserNotificationPrefs: (
    updates: Partial<Pick<UserNotificationPrefs, 'pushEnabled' | 'soundEnabled'>>
  ) => Promise<void>;
  updateNotificationSettings: (
    updates: Pick<NotificationSettings, 'enabled' | 'soundEnabled' | 'triggers' | 'templates'>
  ) => Promise<void>;
  markNotificationRead: (id: string, isRead: boolean) => Promise<void>;
  markAllNotificationsRead: () => Promise<void>;
  sendTestNotification: (opts?: {
    audience?: 'all' | 'admins' | 'users' | 'specific_user';
    targetUserId?: string;
    title?: string;
    message?: string;
  }) => Promise<{ sentCount?: number; notificationsCreated?: number }>;
  sendCustomNotification: (opts: {
    title: string;
    message: string;
    link?: string;
    audience?: 'all' | 'admins' | 'users' | 'specific_user';
    targetUserId?: string;
  }) => Promise<{ sentCount?: number; notificationsCreated?: number }>;
  pingCurrentDevice: (subscriptionId?: string) => Promise<{ delivered: number; failed: number }>;
}

const LedgerContext = createContext<LedgerContextValue | null>(null);

function resolveAccountByEmail(email: string | null | undefined): AllowedUsername | null {
  if (!email) return null;
  const normalized = email.trim().toLowerCase();
  if (normalized === ACCOUNT_MAP.admin.email) return 'admin';
  if (normalized === ACCOUNT_MAP.user.email) return 'user';
  return null;
}

async function purgeAllWorkspaceCollections(): Promise<void> {
  const txSnap = await getDocs(
    query(collection(db, 'transactions'), where('workspaceId', '==', 'primary_ledger'))
  );
  const invSnap = await getDocs(
    query(collection(db, 'inventory'), where('workspaceId', '==', 'primary_ledger'))
  );

  const refs = [...txSnap.docs.map((d) => d.ref), ...invSnap.docs.map((d) => d.ref)];
  for (let i = 0; i < refs.length; i += 400) {
    const batch = writeBatch(db);
    for (const ref of refs.slice(i, i + 400)) {
      batch.delete(ref);
    }
    await batch.commit();
  }
}

function getTransactionTimestampMs(tx: TransactionRecord): number {
  const ts = tx.createdAt;
  if (ts && typeof ts === 'object') {
    const maybeToMillis = (ts as { toMillis?: () => number }).toMillis;
    if (typeof maybeToMillis === 'function') {
      return maybeToMillis.call(ts);
    }
    const seconds = (ts as { seconds?: number; nanoseconds?: number }).seconds;
    if (typeof seconds === 'number') {
      const nanos = (ts as { nanoseconds?: number }).nanoseconds || 0;
      return seconds * 1000 + Math.floor(nanos / 1_000_000);
    }
  }
  const match = /^tx_(\d+)_/.exec(tx.id);
  if (match) {
    return Number(match[1]);
  }
  return 0;
}

const TRANSACTION_TYPE_LABELS: Record<TransactionType, string> = {
  sale: 'Sale Revenue',
  purchase: 'Inventory Purchase',
  petty_cash_expense: 'Petty Cash Expense',
  operating_expense: 'Operating Expense',
  capital_expenditure: 'Capital Expenditure',
  petty_cash_topup: 'Petty Cash Top-Up',
  fund_deposit: 'Fund Deposit',
};

function mapTransactionToTrigger(txType: TransactionType): NotificationEventType {
  switch (txType) {
    case 'sale':
      return 'sale_recorded';
    case 'purchase':
      return 'purchase_recorded';
    case 'fund_deposit':
    case 'petty_cash_topup':
      return 'payment_recorded';
    case 'petty_cash_expense':
    case 'operating_expense':
    case 'capital_expenditure':
      return 'expense_recorded';
    default:
      return 'new_transaction';
  }
}

function getIsoMs(iso?: string, ts?: unknown): number {
  if (iso) {
    const parsed = Date.parse(iso);
    if (!Number.isNaN(parsed)) return parsed;
  }
  if (ts && typeof ts === 'object') {
    const maybeToMillis = (ts as { toMillis?: () => number }).toMillis;
    if (typeof maybeToMillis === 'function') {
      return maybeToMillis.call(ts);
    }
    const seconds = (ts as { seconds?: number; nanoseconds?: number }).seconds;
    if (typeof seconds === 'number') {
      const nanos = (ts as { nanoseconds?: number }).nanoseconds || 0;
      return seconds * 1000 + Math.floor(nanos / 1_000_000);
    }
  }
  return 0;
}

export function LedgerProvider({ children }: { children: React.ReactNode }) {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [dataLoading, setDataLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [providerSetupRequired, setProviderSetupRequired] = useState(false);
  const [offlineWarning, setOfflineWarning] = useState(false);

  const [transactions, setTransactions] = useState<TransactionRecord[]>([]);
  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [budgetConfig, setBudgetConfig] = useState<BudgetConfig>({
    ...DEFAULT_BUDGET_CONFIG,
    updatedByUid: 'system',
  });

  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [notificationSettings, setNotificationSettings] = useState<NotificationSettings>({
    ...DEFAULT_NOTIFICATION_SETTINGS,
    updatedByUid: 'system',
  });
  const [userNotificationPrefs, setUserNotificationPrefs] =
    useState<UserNotificationPrefs | null>(null);
  const [pushSubscriptions, setPushSubscriptions] = useState<PushSubscriptionRecord[]>([]);
  const [notificationLogs, setNotificationLogs] = useState<NotificationDeliveryLog[]>([]);
  const [workspaceUsers, setWorkspaceUsers] = useState<UserProfile[]>([]);
  const currentDeviceId = useMemo(() => getOrCreateDeviceId(), []);

  useEffect(() => {
    testFirestoreConnection().then((ok) => {
      if (!ok) setOfflineWarning(true);
    });
    registerPushServiceWorker().catch(() => {
      // Service worker registration deferred if unsupported or blocked
    });
  }, []);

  useEffect(() => {
    let unsubTx: (() => void) | null = null;
    let unsubInv: (() => void) | null = null;
    let unsubBudget: (() => void) | null = null;
    let unsubNotifs: (() => void) | null = null;
    let unsubNotifSettings: (() => void) | null = null;
    let unsubUserPrefs: (() => void) | null = null;
    let unsubPushSubs: (() => void) | null = null;
    let unsubNotifLogs: (() => void) | null = null;
    let unsubUsers: (() => void) | null = null;

    const cleanupListeners = () => {
      if (unsubTx) unsubTx();
      if (unsubInv) unsubInv();
      if (unsubBudget) unsubBudget();
      if (unsubNotifs) unsubNotifs();
      if (unsubNotifSettings) unsubNotifSettings();
      if (unsubUserPrefs) unsubUserPrefs();
      if (unsubPushSubs) unsubPushSubs();
      if (unsubNotifLogs) unsubNotifLogs();
      if (unsubUsers) unsubUsers();
      unsubTx = null;
      unsubInv = null;
      unsubBudget = null;
      unsubNotifs = null;
      unsubNotifSettings = null;
      unsubUserPrefs = null;
      unsubPushSubs = null;
      unsubNotifLogs = null;
      unsubUsers = null;
    };

    const unsubAuth = onAuthStateChanged(auth, async (user) => {
      cleanupListeners();

      if (!user) {
        setFirebaseUser(null);
        setUserProfile(null);
        setTransactions([]);
        setInventory([]);
        setBudgetConfig({
          ...DEFAULT_BUDGET_CONFIG,
          updatedByUid: 'system',
        });
        setNotifications([]);
        setNotificationSettings({
          ...DEFAULT_NOTIFICATION_SETTINGS,
          updatedByUid: 'system',
        });
        setUserNotificationPrefs(null);
        setPushSubscriptions([]);
        setNotificationLogs([]);
        setWorkspaceUsers([]);
        setDataLoading(false);
        setAuthReady(true);
        return;
      }

      const username = resolveAccountByEmail(user.email);
      if (!username) {
        await signOut(auth);
        setFirebaseUser(null);
        setUserProfile(null);
        setAuthError('Access is restricted strictly to authorized accounts.');
        setAuthReady(true);
        return;
      }

      setFirebaseUser(user);
      setDataLoading(true);

      const accountMeta = ACCOUNT_MAP[username];
      const userDocRef = doc(db, 'users', user.uid);

      try {
        if (username === 'admin') {
          const adminDocRef = doc(db, 'admins', user.uid);
          const adminSnap = await getDoc(adminDocRef);
          if (!adminSnap.exists()) {
            await setDoc(adminDocRef, {
              username: 'admin',
              createdAt: serverTimestamp(),
            });
          }
        }

        let newlyRegisteredUser = false;
        const userSnap = await getDoc(userDocRef);
        if (!userSnap.exists()) {
          const newProfile: UserProfile = {
            uid: user.uid,
            username,
            displayName: accountMeta.displayName,
            role: accountMeta.role,
            status: 'active',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          await setDoc(userDocRef, newProfile);
          setUserProfile({ ...newProfile, role: accountMeta.role });
          newlyRegisteredUser = true;
        } else {
          setUserProfile(userSnap.data() as UserProfile);
        }

        // Ensure per-user notification preferences doc exists
        const prefsRef = doc(db, 'user_notification_prefs', user.uid);
        const prefsSnap = await getDoc(prefsRef);
        if (!prefsSnap.exists()) {
          await setDoc(prefsRef, {
            userId: user.uid,
            workspaceId: 'primary_ledger',
            pushEnabled: true,
            soundEnabled: true,
            updatedAt: serverTimestamp(),
          });
        }

        // Only admin writes/migrates budget_config, notification_settings & executes one-time v2 purge
        if (username === 'admin') {
          const budgetDocRef = doc(db, 'budget_config', 'default');
          const budgetSnap = await getDoc(budgetDocRef);
          if (!budgetSnap.exists()) {
            await setDoc(budgetDocRef, {
              ...DEFAULT_BUDGET_CONFIG,
              updatedByUid: user.uid,
              updatedAt: serverTimestamp(),
            });
          } else {
            const existingBudget = budgetSnap.data() as BudgetConfig;
            if ((existingBudget.resetVersion ?? 1) < 2) {
              await purgeAllWorkspaceCollections();
              await setDoc(budgetDocRef, {
                workspaceId: 'primary_ledger',
                advertisingPct: existingBudget.advertisingPct ?? 10,
                brandingPct: existingBudget.brandingPct ?? 5,
                reinvestmentPct: existingBudget.reinvestmentPct ?? 50,
                savingsPct: existingBudget.savingsPct ?? 35,
                pettyCashOpeningFloat: existingBudget.pettyCashOpeningFloat ?? 1500,
                openingFundBalance: existingBudget.openingFundBalance ?? 0,
                currencySymbol: 'Rs ',
                resetVersion: 2,
                updatedByUid: user.uid,
                updatedAt: serverTimestamp(),
              });
            } else if (existingBudget.openingFundBalance === undefined) {
              await setDoc(budgetDocRef, {
                workspaceId: 'primary_ledger',
                advertisingPct: existingBudget.advertisingPct ?? 10,
                brandingPct: existingBudget.brandingPct ?? 5,
                reinvestmentPct: existingBudget.reinvestmentPct ?? 50,
                savingsPct: existingBudget.savingsPct ?? 35,
                pettyCashOpeningFloat: existingBudget.pettyCashOpeningFloat ?? 1500,
                openingFundBalance: 0,
                currencySymbol: existingBudget.currencySymbol || 'Rs ',
                resetVersion: 2,
                updatedByUid: user.uid,
                updatedAt: serverTimestamp(),
              });
            }
          }

          const notifSettingsRef = doc(db, 'notification_settings', 'default');
          const notifSettingsSnap = await getDoc(notifSettingsRef);
          if (!notifSettingsSnap.exists()) {
            await setDoc(notifSettingsRef, {
              ...DEFAULT_NOTIFICATION_SETTINGS,
              updatedByUid: user.uid,
              updatedAt: serverTimestamp(),
            });
          }
        }

        if (newlyRegisteredUser) {
          user.getIdToken()
            .then((token) =>
              dispatchNotificationApi(token, {
                eventId: `evt_reg_${user.uid}`,
                eventType: 'user_registered',
                relatedRecordId: user.uid,
                link: '/?tab=notifications',
                variables: {
                  title: accountMeta.displayName,
                  actor: username,
                  date: new Date().toISOString().slice(0, 10),
                },
                audience: 'admins',
              })
            )
            .catch(() => {
              // Non-blocking
            });
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `users/${user.uid}`);
      }

      let txLoaded = false;
      let invLoaded = false;
      let budgetLoaded = false;

      const checkReady = () => {
        if (txLoaded && invLoaded && budgetLoaded) {
          setDataLoading(false);
        }
      };

      const txQuery = query(
        collection(db, 'transactions'),
        where('workspaceId', '==', 'primary_ledger')
      );
      unsubTx = onSnapshot(
        txQuery,
        (snapshot) => {
          const rows = snapshot.docs.map((d) => d.data() as TransactionRecord);
          rows.sort((a, b) => {
            const dateDiff = b.transactionDate.localeCompare(a.transactionDate);
            if (dateDiff !== 0) return dateDiff;
            const timeDiff = getTransactionTimestampMs(b) - getTransactionTimestampMs(a);
            if (timeDiff !== 0) return timeDiff;
            return b.id.localeCompare(a.id);
          });
          setTransactions(rows);
          txLoaded = true;
          checkReady();
        },
        (error) => handleFirestoreError(error, OperationType.LIST, 'transactions')
      );

      const invQuery = query(
        collection(db, 'inventory'),
        where('workspaceId', '==', 'primary_ledger')
      );
      unsubInv = onSnapshot(
        invQuery,
        (snapshot) => {
          const rows = snapshot.docs.map((d) => d.data() as InventoryItem);
          rows.sort((a, b) => a.sku.localeCompare(b.sku));
          setInventory(rows);
          invLoaded = true;
          checkReady();
        },
        (error) => handleFirestoreError(error, OperationType.LIST, 'inventory')
      );

      const budgetQuery = query(
        collection(db, 'budget_config'),
        where('workspaceId', '==', 'primary_ledger')
      );
      unsubBudget = onSnapshot(
        budgetQuery,
        (snapshot) => {
          if (!snapshot.empty) {
            const loaded = snapshot.docs[0].data() as BudgetConfig;
            setBudgetConfig({
              ...loaded,
              openingFundBalance: loaded.openingFundBalance ?? 0,
              currencySymbol:
                (loaded.resetVersion ?? 1) < 2 && loaded.currencySymbol === '$'
                  ? 'Rs '
                  : loaded.currencySymbol || 'Rs ',
            });
          }
          budgetLoaded = true;
          checkReady();
        },
        (error) => handleFirestoreError(error, OperationType.LIST, 'budget_config')
      );

      const notifQuery =
        username === 'admin'
          ? query(collection(db, 'notifications'), where('workspaceId', '==', 'primary_ledger'))
          : query(collection(db, 'notifications'), where('recipientUserId', '==', user.uid));

      unsubNotifs = onSnapshot(
        notifQuery,
        (snapshot) => {
          const rows = snapshot.docs.map((d) => d.data() as NotificationRecord);
          rows.sort(
            (a, b) =>
              getIsoMs(b.createdAtIso, b.createdAt) - getIsoMs(a.createdAtIso, a.createdAt)
          );
          setNotifications(rows);
        },
        (error) => handleFirestoreError(error, OperationType.LIST, 'notifications')
      );

      unsubNotifSettings = onSnapshot(
        query(collection(db, 'notification_settings'), where('workspaceId', '==', 'primary_ledger')),
        (snapshot) => {
          if (!snapshot.empty) {
            setNotificationSettings(snapshot.docs[0].data() as NotificationSettings);
          }
        },
        (error) => handleFirestoreError(error, OperationType.LIST, 'notification_settings')
      );

      unsubUserPrefs = onSnapshot(
        doc(db, 'user_notification_prefs', user.uid),
        (snapshot) => {
          if (snapshot.exists()) {
            setUserNotificationPrefs(snapshot.data() as UserNotificationPrefs);
          }
        },
        (error) =>
          handleFirestoreError(error, OperationType.GET, `user_notification_prefs/${user.uid}`)
      );

      const subQuery =
        username === 'admin'
          ? query(collection(db, 'push_subscriptions'), where('workspaceId', '==', 'primary_ledger'))
          : query(collection(db, 'push_subscriptions'), where('userId', '==', user.uid));

      unsubPushSubs = onSnapshot(
        subQuery,
        (snapshot) => {
          const rows = snapshot.docs.map((d) => d.data() as PushSubscriptionRecord);
          rows.sort((a, b) => getIsoMs(undefined, b.updatedAt) - getIsoMs(undefined, a.updatedAt));
          setPushSubscriptions(rows);
        },
        (error) => handleFirestoreError(error, OperationType.LIST, 'push_subscriptions')
      );

      if (username === 'admin') {
        unsubNotifLogs = onSnapshot(
          query(collection(db, 'notification_logs'), where('workspaceId', '==', 'primary_ledger')),
          (snapshot) => {
            const rows = snapshot.docs.map((d) => d.data() as NotificationDeliveryLog);
            rows.sort(
              (a, b) =>
                getIsoMs(b.createdAtIso, b.createdAt) - getIsoMs(a.createdAtIso, a.createdAt)
            );
            setNotificationLogs(rows.slice(0, 100));
          },
          (error) => handleFirestoreError(error, OperationType.LIST, 'notification_logs')
        );

        unsubUsers = onSnapshot(
          query(collection(db, 'users'), where('status', '==', 'active')),
          (snapshot) => {
            setWorkspaceUsers(snapshot.docs.map((d) => d.data() as UserProfile));
          },
          (error) => handleFirestoreError(error, OperationType.LIST, 'users')
        );
      }

      setAuthReady(true);
    });

    return () => {
      cleanupListeners();
      unsubAuth();
    };
  }, []);

  const loginWithCredentials = async (rawUsername: string, rawPassword: string) => {
    setAuthError(null);
    setProviderSetupRequired(false);

    const normalizedUser = rawUsername.trim().toLowerCase() as AllowedUsername;
    const expected = ACCOUNT_MAP[normalizedUser];

    if (!expected || rawPassword !== expected.password) {
      setAuthError('Invalid username or password. Only authorized admin or user credentials are accepted.');
      return;
    }

    try {
      await signInWithEmailAndPassword(auth, expected.email, rawPassword);
    } catch (error: unknown) {
      const code = (error as { code?: string })?.code || '';
      if (code === 'auth/operation-not-allowed' || code === 'auth/admin-restricted-operation') {
        setProviderSetupRequired(true);
        setAuthError(
          'Email/Password sign-in provider must be enabled in your Firebase Authentication console.'
        );
        return;
      }

      if (code === 'auth/user-not-found' || code === 'auth/invalid-credential') {
        try {
          await createUserWithEmailAndPassword(auth, expected.email, rawPassword);
          return;
        } catch (createError: unknown) {
          const createCode = (createError as { code?: string })?.code || '';
          if (createCode === 'auth/operation-not-allowed') {
            setProviderSetupRequired(true);
            setAuthError(
              'Email/Password sign-in provider must be enabled in your Firebase Authentication console.'
            );
            return;
          }
          if (createCode === 'auth/email-already-in-use') {
            setAuthError('Account exists in Firebase Auth with a different password. Please reset it in Firebase Console.');
            return;
          }
          setAuthError(createError instanceof Error ? createError.message : 'Unable to create Firebase account.');
          return;
        }
      }

      setAuthError(error instanceof Error ? error.message : 'Authentication failed.');
    }
  };

  const logout = async () => {
    setAuthError(null);
    await signOut(auth);
  };

  const clearAuthError = () => {
    setAuthError(null);
    setProviderSetupRequired(false);
  };

  const addTransaction = async (input: TransactionInput) => {
    if (!firebaseUser || !userProfile || userProfile.role !== 'admin') {
      throw new Error('Only admin can record transactions.');
    }

    const txId = generateDocId('tx');
    const cleanTitle = input.title.trim().slice(0, SCHEMA_LIMITS.TITLE_MAX);
    const cleanCategory = input.category.trim().slice(0, SCHEMA_LIMITS.CATEGORY_MAX);
    const cleanNotes = (input.notes || '').trim().slice(0, SCHEMA_LIMITS.NOTES_MAX);
    const cleanItemId = (input.inventoryItemId || '').trim().slice(0, SCHEMA_LIMITS.ID_MAX);
    const qty = Math.max(0, Number(input.quantity || 0));
    const amount = Math.max(0.01, Number(input.amount));

    let costAmount = Math.max(0, Number(input.costAmount || 0));
    const linkedItem = cleanItemId ? inventory.find((item) => item.id === cleanItemId) : undefined;

    if (input.type === 'sale' && linkedItem && qty > 0 && costAmount === 0) {
      costAmount = Number((linkedItem.unitCost * qty).toFixed(2));
    }

    const batch = writeBatch(db);
    const txRef = doc(db, 'transactions', txId);

    batch.set(txRef, {
      id: txId,
      workspaceId: 'primary_ledger',
      type: input.type,
      title: cleanTitle,
      category: cleanCategory,
      amount: Number(amount.toFixed(2)),
      costAmount: Number(costAmount.toFixed(2)),
      quantity: qty,
      inventoryItemId: linkedItem ? linkedItem.id : '',
      paymentMethod: input.paymentMethod,
      notes: cleanNotes,
      transactionDate: input.transactionDate,
      createdByUid: firebaseUser.uid,
      createdByUsername: 'admin',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    if (linkedItem && qty > 0) {
      const invRef = doc(db, 'inventory', linkedItem.id);
      if (input.type === 'sale') {
        const nextRemaining = Math.max(0, linkedItem.stockRemaining - qty);
        batch.update(invRef, {
          stockRemaining: nextRemaining,
          updatedAt: serverTimestamp(),
        });
      } else if (input.type === 'purchase') {
        batch.update(invRef, {
          totalStockLevel: linkedItem.totalStockLevel + qty,
          stockRemaining: linkedItem.stockRemaining + qty,
          updatedAt: serverTimestamp(),
        });
      }
    }

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `transactions/${txId}`);
    }

    // Automatic post-commit notification dispatch (non-blocking; never reverses committed transaction)
    const currency = budgetConfig.currencySymbol || 'Rs ';
    const txEventType = mapTransactionToTrigger(input.type);
    const amountFormatted = formatCurrency(Number(amount.toFixed(2)), currency);

    void firebaseUser
      .getIdToken()
      .then(async (token) => {
        await dispatchNotificationApi(token, {
          eventId: `evt_tx_${txId}`,
          eventType: txEventType,
          relatedRecordId: txId,
          relatedTransactionId: txId,
          link: `/?tab=transactions&txId=${encodeURIComponent(txId)}`,
          variables: {
            title: cleanTitle,
            amount: amountFormatted,
            category: cleanCategory,
            date: input.transactionDate,
            actor: 'admin',
            typeLabel: TRANSACTION_TYPE_LABELS[input.type],
          },
          audience: 'all',
        });

        if (input.type === 'sale' && linkedItem && qty > 0) {
          const nextRemaining = Math.max(0, linkedItem.stockRemaining - qty);
          if (nextRemaining <= linkedItem.reorderLevel) {
            await dispatchNotificationApi(token, {
              eventId: `evt_low_${linkedItem.id}_${nextRemaining}_${txId}`,
              eventType: 'low_stock_alert',
              relatedRecordId: linkedItem.id,
              relatedTransactionId: txId,
              link: `/?tab=inventory&itemId=${encodeURIComponent(linkedItem.id)}`,
              variables: {
                title: linkedItem.name,
                sku: linkedItem.sku,
                category: linkedItem.category,
                date: input.transactionDate,
                actor: 'admin',
                amount: `${nextRemaining} ${linkedItem.unitLabel}`,
              },
              audience: 'all',
            });
          }
        }
      })
      .catch(() => {
        // Delivery failure logged on server; never cancels committed DB transaction
      });
  };

  const updateTransaction = async (id: string, updates: Partial<TransactionInput>) => {
    if (!firebaseUser || !userProfile || userProfile.role !== 'admin') {
      throw new Error('Only admin can edit transactions.');
    }
    const txRef = doc(db, 'transactions', id);

    try {
      const payload: Record<string, unknown> = {
        updatedAt: serverTimestamp(),
      };
      if (updates.type !== undefined) payload.type = updates.type;
      if (updates.title !== undefined) payload.title = updates.title.trim().slice(0, SCHEMA_LIMITS.TITLE_MAX);
      if (updates.category !== undefined) payload.category = updates.category.trim().slice(0, SCHEMA_LIMITS.CATEGORY_MAX);
      if (updates.amount !== undefined) payload.amount = Math.max(0.01, Number(updates.amount));
      if (updates.costAmount !== undefined) payload.costAmount = Math.max(0, Number(updates.costAmount));
      if (updates.quantity !== undefined) payload.quantity = Math.max(0, Number(updates.quantity));
      if (updates.inventoryItemId !== undefined) payload.inventoryItemId = updates.inventoryItemId.trim();
      if (updates.paymentMethod !== undefined) payload.paymentMethod = updates.paymentMethod;
      if (updates.notes !== undefined) payload.notes = updates.notes.trim().slice(0, SCHEMA_LIMITS.NOTES_MAX);
      if (updates.transactionDate !== undefined) payload.transactionDate = updates.transactionDate;
      await updateDoc(txRef, payload);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `transactions/${id}`);
    }
  };

  const deleteTransaction = async (id: string) => {
    if (!userProfile || userProfile.role !== 'admin') {
      throw new Error('Only admin can delete transactions.');
    }
    try {
      await deleteDoc(doc(db, 'transactions', id));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `transactions/${id}`);
    }
  };

  const addInventoryItem = async (input: InventoryInput) => {
    if (!firebaseUser || !userProfile || userProfile.role !== 'admin') {
      throw new Error('Only admin can add inventory items.');
    }

    const itemId = generateDocId('inv');
    const cleanSku = input.sku.trim().slice(0, SCHEMA_LIMITS.SKU_MAX);
    const cleanName = input.name.trim().slice(0, SCHEMA_LIMITS.ITEM_NAME_MAX);
    const cleanCategory =
      input.category.trim().slice(0, SCHEMA_LIMITS.CATEGORY_MAX) || 'General';
    const cleanUnitLabel =
      input.unitLabel.trim().slice(0, SCHEMA_LIMITS.UNIT_LABEL_MAX) || 'pcs';
    const stockRem = Math.max(0, Number(input.stockRemaining));
    const totalStock = Math.max(Math.max(0, Number(input.totalStockLevel)), stockRem);
    const reorderLvl = Math.max(0, Number(input.reorderLevel));
    const unitCost = Math.max(0, Number(input.unitCost));
    const unitPrice = Math.max(0, Number(input.unitPrice));
    const totalPurchaseAmount = Number((totalStock * unitCost).toFixed(2));
    const paymentMethod: PaymentMethod = input.paymentMethod || 'bank';

    const batch = writeBatch(db);
    const invRef = doc(db, 'inventory', itemId);

    batch.set(invRef, {
      id: itemId,
      workspaceId: 'primary_ledger',
      sku: cleanSku,
      name: cleanName,
      category: cleanCategory,
      totalStockLevel: totalStock,
      stockRemaining: stockRem,
      reorderLevel: reorderLvl,
      unitCost,
      unitPrice,
      unitLabel: cleanUnitLabel,
      createdByUid: firebaseUser.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    if (totalPurchaseAmount > 0) {
      const txId = generateDocId('tx');
      const txRef = doc(db, 'transactions', txId);
      const txTitle = `Stock Purchase: ${cleanName} (${totalStock} ${cleanUnitLabel})`.slice(
        0,
        SCHEMA_LIMITS.TITLE_MAX
      );
      const txDate =
        input.purchaseDate && SCHEMA_LIMITS.DATE_REGEX.test(input.purchaseDate)
          ? input.purchaseDate
          : new Date().toISOString().slice(0, 10);

      batch.set(txRef, {
        id: txId,
        workspaceId: 'primary_ledger',
        type: 'purchase',
        title: txTitle,
        category: cleanCategory,
        amount: totalPurchaseAmount,
        costAmount: 0,
        quantity: totalStock,
        inventoryItemId: itemId,
        paymentMethod,
        notes: `Auto-deducted from funds for SKU ${cleanSku}`.slice(0, SCHEMA_LIMITS.NOTES_MAX),
        transactionDate: txDate,
        createdByUid: firebaseUser.uid,
        createdByUsername: 'admin',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `inventory/${itemId}`);
    }

    // Automatic post-commit notification for new SKU & auto-deducted purchase
    const currency = budgetConfig.currencySymbol || 'Rs ';
    const txDate =
      input.purchaseDate && SCHEMA_LIMITS.DATE_REGEX.test(input.purchaseDate)
        ? input.purchaseDate
        : new Date().toISOString().slice(0, 10);

    void firebaseUser
      .getIdToken()
      .then(async (token) => {
        await dispatchNotificationApi(token, {
          eventId: `evt_inv_${itemId}`,
          eventType: 'new_inventory_item',
          relatedRecordId: itemId,
          link: `/?tab=inventory&itemId=${encodeURIComponent(itemId)}`,
          variables: {
            title: cleanName,
            sku: cleanSku,
            category: cleanCategory,
            amount: formatCurrency(totalPurchaseAmount, currency),
            date: txDate,
            actor: 'admin',
            typeLabel: 'New Inventory Item',
          },
          audience: 'all',
        });

        if (stockRem <= reorderLvl) {
          await dispatchNotificationApi(token, {
            eventId: `evt_inv_low_${itemId}_${stockRem}`,
            eventType: 'low_stock_alert',
            relatedRecordId: itemId,
            link: `/?tab=inventory&itemId=${encodeURIComponent(itemId)}`,
            variables: {
              title: cleanName,
              sku: cleanSku,
              category: cleanCategory,
              date: txDate,
              actor: 'admin',
              amount: `${stockRem} ${cleanUnitLabel}`,
            },
            audience: 'all',
          });
        }
      })
      .catch(() => {
        // Non-blocking
      });
  };

  const updateInventoryItem = async (id: string, updates: Partial<InventoryInput>) => {
    if (!userProfile || userProfile.role !== 'admin') {
      throw new Error('Only admin can edit inventory details.');
    }

    const payload: Record<string, unknown> = {
      updatedAt: serverTimestamp(),
    };
    if (updates.sku !== undefined) payload.sku = updates.sku.trim().slice(0, SCHEMA_LIMITS.SKU_MAX);
    if (updates.name !== undefined) payload.name = updates.name.trim().slice(0, SCHEMA_LIMITS.ITEM_NAME_MAX);
    if (updates.category !== undefined) payload.category = updates.category.trim().slice(0, SCHEMA_LIMITS.CATEGORY_MAX);
    if (updates.totalStockLevel !== undefined) payload.totalStockLevel = Math.max(0, Number(updates.totalStockLevel));
    if (updates.stockRemaining !== undefined) payload.stockRemaining = Math.max(0, Number(updates.stockRemaining));
    if (updates.reorderLevel !== undefined) payload.reorderLevel = Math.max(0, Number(updates.reorderLevel));
    if (updates.unitCost !== undefined) payload.unitCost = Math.max(0, Number(updates.unitCost));
    if (updates.unitPrice !== undefined) payload.unitPrice = Math.max(0, Number(updates.unitPrice));
    if (updates.unitLabel !== undefined) payload.unitLabel = updates.unitLabel.trim().slice(0, SCHEMA_LIMITS.UNIT_LABEL_MAX);

    try {
      await updateDoc(doc(db, 'inventory', id), payload);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `inventory/${id}`);
    }

    const updatedItem = inventory.find((it) => it.id === id);
    const nextStock =
      updates.stockRemaining !== undefined
        ? Math.max(0, Number(updates.stockRemaining))
        : updatedItem?.stockRemaining;
    const nextReorder =
      updates.reorderLevel !== undefined
        ? Math.max(0, Number(updates.reorderLevel))
        : updatedItem?.reorderLevel ?? 0;

    if (
      firebaseUser &&
      updatedItem &&
      updates.stockRemaining !== undefined &&
      nextStock !== undefined &&
      nextStock <= nextReorder
    ) {
      void firebaseUser
        .getIdToken()
        .then((token) =>
          dispatchNotificationApi(token, {
            eventId: `evt_low_edit_${id}_${nextStock}_${Date.now()}`,
            eventType: 'low_stock_alert',
            relatedRecordId: id,
            link: `/?tab=inventory&itemId=${encodeURIComponent(id)}`,
            variables: {
              title: (updates.name || updatedItem.name).trim(),
              sku: (updates.sku || updatedItem.sku).trim(),
              category: (updates.category || updatedItem.category).trim(),
              date: new Date().toISOString().slice(0, 10),
              actor: 'admin',
              amount: `${nextStock} ${updatedItem.unitLabel}`,
            },
            audience: 'all',
          })
        )
        .catch(() => {
          // Non-blocking
        });
    }
  };

  const deleteInventoryItem = async (id: string) => {
    if (!userProfile || userProfile.role !== 'admin') {
      throw new Error('Only admin can delete inventory items.');
    }
    try {
      await deleteDoc(doc(db, 'inventory', id));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `inventory/${id}`);
    }
  };

  const updateBudgetConfig = async (
    updates: Pick<
      BudgetConfig,
      | 'advertisingPct'
      | 'brandingPct'
      | 'reinvestmentPct'
      | 'savingsPct'
      | 'pettyCashOpeningFloat'
      | 'openingFundBalance'
      | 'currencySymbol'
    >
  ) => {
    if (!firebaseUser || !userProfile || userProfile.role !== 'admin') {
      throw new Error('Only admin can update budget allocation rules.');
    }
    const sum =
      Number(updates.advertisingPct) +
      Number(updates.brandingPct) +
      Number(updates.reinvestmentPct) +
      Number(updates.savingsPct);

    if (Math.round(sum) !== 100) {
      throw new Error('Allocation percentages must total exactly 100%.');
    }

    try {
      await setDoc(doc(db, 'budget_config', 'default'), {
        workspaceId: 'primary_ledger',
        advertisingPct: Number(updates.advertisingPct),
        brandingPct: Number(updates.brandingPct),
        reinvestmentPct: Number(updates.reinvestmentPct),
        savingsPct: Number(updates.savingsPct),
        pettyCashOpeningFloat: Math.max(0, Number(updates.pettyCashOpeningFloat)),
        openingFundBalance: Math.max(0, Number(updates.openingFundBalance)),
        currencySymbol: updates.currencySymbol.trim() || 'Rs ',
        resetVersion: 2,
        updatedByUid: firebaseUser.uid,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, 'budget_config/default');
    }

    void firebaseUser
      .getIdToken()
      .then((token) =>
        dispatchNotificationApi(token, {
          eventId: `evt_budget_${Date.now()}`,
          eventType: 'budget_updated',
          relatedRecordId: 'default',
          link: '/?tab=budget',
          variables: {
            title: 'Budget Allocation Rules',
            date: new Date().toISOString().slice(0, 10),
            actor: 'admin',
            amount: formatCurrency(Math.max(0, Number(updates.openingFundBalance)), updates.currencySymbol.trim() || 'Rs '),
          },
          audience: 'all',
        })
      )
      .catch(() => {
        // Non-blocking
      });
  };

  const clearAllRecords = async () => {
    if (!firebaseUser || !userProfile || userProfile.role !== 'admin') {
      throw new Error('Only admin can delete all records and transactions.');
    }
    try {
      await purgeAllWorkspaceCollections();
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, 'workspace_records');
    }
  };

  const persistDeviceTokens = async (requestPermission: boolean): Promise<PushSubscriptionRecord> => {
    if (!firebaseUser || !userProfile) {
      throw new Error('You must be signed in to subscribe a device.');
    }

    const tokens = await obtainPushDeviceTokens(requestPermission);
    const subRef = doc(db, 'push_subscriptions', tokens.deviceId);
    const existingSnap = await getDoc(subRef);

    if (existingSnap.exists() && existingSnap.data()?.userId === firebaseUser.uid) {
      await updateDoc(subRef, {
        deviceLabel: tokens.deviceLabel,
        platform: tokens.platform,
        provider: tokens.provider,
        fcmToken: tokens.fcmToken,
        endpoint: tokens.endpoint,
        p256dh: tokens.p256dh,
        auth: tokens.auth,
        active: true,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(subRef, {
        id: tokens.deviceId,
        workspaceId: 'primary_ledger',
        userId: firebaseUser.uid,
        username: userProfile.username,
        role: userProfile.role,
        deviceLabel: tokens.deviceLabel,
        platform: tokens.platform,
        provider: tokens.provider,
        fcmToken: tokens.fcmToken,
        endpoint: tokens.endpoint,
        p256dh: tokens.p256dh,
        auth: tokens.auth,
        active: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    return {
      id: tokens.deviceId,
      workspaceId: 'primary_ledger',
      userId: firebaseUser.uid,
      username: userProfile.username,
      role: userProfile.role,
      deviceLabel: tokens.deviceLabel,
      platform: tokens.platform,
      provider: tokens.provider,
      fcmToken: tokens.fcmToken,
      endpoint: tokens.endpoint,
      p256dh: tokens.p256dh,
      auth: tokens.auth,
      active: true,
    };
  };

  const enableDevicePush = async (): Promise<PushSubscriptionRecord> => {
    if (!firebaseUser) {
      throw new Error('Sign in required.');
    }
    const saved = await persistDeviceTokens(true);

    // Ensure user preference pushEnabled is turned back on when user explicitly clicks Enable Notifications
    const prefsRef = doc(db, 'user_notification_prefs', firebaseUser.uid);
    const prefsSnap = await getDoc(prefsRef);
    if (prefsSnap.exists()) {
      await updateDoc(prefsRef, {
        pushEnabled: true,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(prefsRef, {
        userId: firebaseUser.uid,
        workspaceId: 'primary_ledger',
        pushEnabled: true,
        soundEnabled: true,
        updatedAt: serverTimestamp(),
      });
    }

    return saved;
  };

  const disableDevicePush = async (subscriptionId?: string): Promise<void> => {
    if (!firebaseUser) return;
    const targetId = subscriptionId || currentDeviceId;

    if (targetId === currentDeviceId) {
      await clearBrowserPushSubscription();
    }

    const subRef = doc(db, 'push_subscriptions', targetId);
    const subSnap = await getDoc(subRef);
    if (subSnap.exists()) {
      await updateDoc(subRef, {
        active: false,
        updatedAt: serverTimestamp(),
      });
    }
  };

  const syncDevicePushIfGranted = async (): Promise<void> => {
    if (!firebaseUser || !userProfile) return;
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (Notification.permission !== 'granted') return;

    const currentSub = pushSubscriptions.find((s) => s.id === currentDeviceId);
    if (currentSub && currentSub.active === false) {
      // Respect user explicitly unsubscribing this device
      return;
    }

    await persistDeviceTokens(false).catch(() => {
      // Silent background refresh
    });
  };

  // Auto-sync push subscription on permission-granted devices & listen to SW rotation events
  useEffect(() => {
    if (!firebaseUser || !userProfile) return;
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      const existingCurrent = pushSubscriptions.find(
        (s) => s.id === currentDeviceId && s.userId === firebaseUser.uid
      );
      if (!existingCurrent || existingCurrent.active) {
        void persistDeviceTokens(false).catch(() => {});
      }
    }

    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const handleSwMessage = (event: MessageEvent) => {
      if (event.data?.type === 'PUSH_SUBSCRIPTION_CHANGED') {
        void persistDeviceTokens(false).catch(() => {});
      }
    };
    navigator.serviceWorker.addEventListener('message', handleSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', handleSwMessage);
    };
  }, [firebaseUser?.uid, userProfile?.username]);

  const updateUserNotificationPrefs = async (
    updates: Partial<Pick<UserNotificationPrefs, 'pushEnabled' | 'soundEnabled'>>
  ): Promise<void> => {
    if (!firebaseUser) return;
    const prefsRef = doc(db, 'user_notification_prefs', firebaseUser.uid);
    const snap = await getDoc(prefsRef);
    if (snap.exists()) {
      await updateDoc(prefsRef, {
        ...updates,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(prefsRef, {
        userId: firebaseUser.uid,
        workspaceId: 'primary_ledger',
        pushEnabled: updates.pushEnabled ?? true,
        soundEnabled: updates.soundEnabled ?? true,
        updatedAt: serverTimestamp(),
      });
    }
  };

  const updateNotificationSettings = async (
    updates: Pick<NotificationSettings, 'enabled' | 'soundEnabled' | 'triggers' | 'templates'>
  ): Promise<void> => {
    if (!firebaseUser || !userProfile || userProfile.role !== 'admin') {
      throw new Error('Only administrators can update workspace notification settings.');
    }
    const settingsRef = doc(db, 'notification_settings', 'default');
    const snap = await getDoc(settingsRef);
    if (snap.exists()) {
      await updateDoc(settingsRef, {
        enabled: updates.enabled,
        soundEnabled: updates.soundEnabled,
        triggers: updates.triggers,
        templates: updates.templates,
        updatedByUid: firebaseUser.uid,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(settingsRef, {
        workspaceId: 'primary_ledger',
        enabled: updates.enabled,
        soundEnabled: updates.soundEnabled,
        triggers: updates.triggers,
        templates: updates.templates,
        updatedByUid: firebaseUser.uid,
        updatedAt: serverTimestamp(),
      });
    }
  };

  const markNotificationRead = async (id: string, isRead: boolean): Promise<void> => {
    if (!firebaseUser) return;
    try {
      await updateDoc(doc(db, 'notifications', id), {
        isRead,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `notifications/${id}`);
    }
  };

  const markAllNotificationsRead = async (): Promise<void> => {
    if (!firebaseUser) return;
    const unread = notifications.filter(
      (n) => n.recipientUserId === firebaseUser.uid && !n.isRead
    );
    if (unread.length === 0) return;

    for (let i = 0; i < unread.length; i += 400) {
      const batch = writeBatch(db);
      for (const item of unread.slice(i, i + 400)) {
        batch.update(doc(db, 'notifications', item.id), {
          isRead: true,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
  };

  const sendTestNotification = async (opts?: {
    audience?: 'all' | 'admins' | 'users' | 'specific_user';
    targetUserId?: string;
    title?: string;
    message?: string;
  }) => {
    if (!firebaseUser || userProfile?.role !== 'admin') {
      throw new Error('Only administrators can send test notifications.');
    }
    const token = await firebaseUser.getIdToken();
    const resp = await fetch('/api/notifications/test', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(opts || { audience: 'admins' }),
    });
    const body = (await resp.json()) as {
      error?: string;
      sentCount?: number;
      notificationsCreated?: number;
    };
    if (!resp.ok) {
      throw new Error(body.error || 'Failed to dispatch test notification.');
    }
    return body;
  };

  const sendCustomNotification = async (opts: {
    title: string;
    message: string;
    link?: string;
    audience?: 'all' | 'admins' | 'users' | 'specific_user';
    targetUserId?: string;
  }) => {
    if (!firebaseUser || userProfile?.role !== 'admin') {
      throw new Error('Only administrators can send custom notifications.');
    }
    const token = await firebaseUser.getIdToken();
    const resp = await fetch('/api/notifications/custom', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(opts),
    });
    const body = (await resp.json()) as {
      error?: string;
      sentCount?: number;
      notificationsCreated?: number;
    };
    if (!resp.ok) {
      throw new Error(body.error || 'Failed to send custom notification.');
    }
    return body;
  };

  const pingCurrentDevice = async (subscriptionId?: string) => {
    if (!firebaseUser) {
      throw new Error('Sign in required.');
    }
    const token = await firebaseUser.getIdToken();
    const resp = await fetch('/api/notifications/device/ping', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ subscriptionId: subscriptionId || currentDeviceId }),
    });
    const body = (await resp.json()) as {
      error?: string;
      delivered: number;
      failed: number;
    };
    if (!resp.ok) {
      throw new Error(body.error || 'Device push verification failed.');
    }
    return body;
  };

  const financialSummary = useMemo(
    () => computeFinancialSummary(transactions, budgetConfig),
    [transactions, budgetConfig]
  );

  const inventorySummary = useMemo(() => computeInventorySummary(inventory), [inventory]);

  const categoryBreakdown = useMemo(
    () => computeCategoryBreakdown(inventory, transactions),
    [inventory, transactions]
  );

  const unreadNotificationCount = useMemo(() => {
    if (!firebaseUser) return 0;
    return notifications.filter(
      (n) => n.recipientUserId === firebaseUser.uid && !n.isRead
    ).length;
  }, [notifications, firebaseUser]);

  const value: LedgerContextValue = {
    authReady,
    firebaseUser,
    userProfile,
    isAdmin: userProfile?.role === 'admin',
    dataLoading,
    authError,
    providerSetupRequired,
    offlineWarning,
    transactions,
    inventory,
    budgetConfig,
    financialSummary,
    inventorySummary,
    categoryBreakdown,
    notifications,
    unreadNotificationCount,
    notificationSettings,
    userNotificationPrefs,
    pushSubscriptions,
    notificationLogs,
    workspaceUsers,
    currentDeviceId,
    loginWithCredentials,
    logout,
    clearAuthError,
    addTransaction,
    updateTransaction,
    deleteTransaction,
    addInventoryItem,
    updateInventoryItem,
    deleteInventoryItem,
    updateBudgetConfig,
    clearAllRecords,
    enableDevicePush,
    disableDevicePush,
    syncDevicePushIfGranted,
    updateUserNotificationPrefs,
    updateNotificationSettings,
    markNotificationRead,
    markAllNotificationsRead,
    sendTestNotification,
    sendCustomNotification,
    pingCurrentDevice,
  };

  return <LedgerContext.Provider value={value}>{children}</LedgerContext.Provider>;
}

export function useLedger() {
  const ctx = useContext(LedgerContext);
  if (!ctx) throw new Error('useLedger must be used inside LedgerProvider');
  return ctx;
}
