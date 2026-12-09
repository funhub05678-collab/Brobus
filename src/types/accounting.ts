export type UserRole = 'admin' | 'user';
export type AllowedUsername = 'admin' | 'user';

export type TransactionType =
  | 'sale'
  | 'purchase'
  | 'petty_cash_expense'
  | 'operating_expense'
  | 'petty_cash_topup'
  | 'fund_deposit'
  | 'capital_expenditure';

export type PaymentMethod = 'petty_cash' | 'bank' | 'cash' | 'card';

export interface UserProfile {
  uid: string;
  username: AllowedUsername;
  displayName: string;
  role: UserRole;
  status: 'active';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface TransactionRecord {
  id: string;
  workspaceId: 'primary_ledger';
  type: TransactionType;
  title: string;
  category: string;
  amount: number;
  costAmount: number;
  quantity: number;
  inventoryItemId: string;
  paymentMethod: PaymentMethod;
  notes: string;
  transactionDate: string;
  createdByUid: string;
  createdByUsername: AllowedUsername;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface InventoryItem {
  id: string;
  workspaceId: 'primary_ledger';
  sku: string;
  name: string;
  category: string;
  totalStockLevel: number;
  stockRemaining: number;
  reorderLevel: number;
  unitCost: number;
  unitPrice: number;
  unitLabel: string;
  createdByUid: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface BudgetConfig {
  workspaceId: 'primary_ledger';
  advertisingPct: number;
  brandingPct: number;
  reinvestmentPct: number;
  savingsPct: number;
  pettyCashOpeningFloat: number;
  openingFundBalance: number;
  currencySymbol: string;
  resetVersion?: number;
  updatedByUid: string;
  updatedAt?: unknown;
}

export interface CategoryBreakdownRow {
  category: string;
  skuCount: number;
  totalStockLevel: number;
  stockRemaining: number;
  lowOrOutCount: number;
  totalSales: number;
  salesCount: number;
  unitsSold: number;
  costOfGoods: number;
  grossProfit: number;
  profitMarginPct: number;
}

export interface FinancialSummary {
  totalSales: number;
  salesCount: number;
  totalPurchases: number;
  totalCOGS: number;
  grossProfit: number;
  grossMarginPct: number;
  pettyCashExpenses: number;
  operatingExpenses: number;
  capitalExpenditures: number;
  totalExpenses: number;
  netProfit: number;
  netMarginPct: number;
  pettyCashTopups: number;
  pettyCashBalance: number;
  fundDeposits: number;
  totalFundsInflow: number;
  totalFundsOutflow: number;
  totalFundsAvailable: number;
}

export interface InventorySummary {
  totalSkus: number;
  totalStockLevels: number;
  stocksRemaining: number;
  stockUtilizationPct: number;
  lowStockCount: number;
  outOfStockCount: number;
  inventoryCostValue: number;
  potentialRetailValue: number;
}

export interface AllocationSlice {
  id: string;
  label: string;
  subtitle: string;
  percentage: number;
  amount: number;
  color: string;
}

export const SCHEMA_LIMITS = {
  ID_MAX: 128,
  ID_REGEX: /^[a-zA-Z0-9_-]+$/,
  DATE_REGEX: /^\d{4}-\d{2}-\d{2}$/,
  TITLE_MAX: 120,
  CATEGORY_MAX: 64,
  NOTES_MAX: 500,
  SKU_MAX: 32,
  ITEM_NAME_MAX: 100,
  UNIT_LABEL_MAX: 20,
  CURRENCY_MAX: 8,
} as const;

export const DEFAULT_BUDGET_CONFIG: Omit<BudgetConfig, 'updatedByUid' | 'updatedAt'> = {
  workspaceId: 'primary_ledger',
  advertisingPct: 10,
  brandingPct: 5,
  reinvestmentPct: 50,
  savingsPct: 35,
  pettyCashOpeningFloat: 1500,
  openingFundBalance: 0,
  currencySymbol: 'Rs ',
  resetVersion: 2,
};

export type NotificationEventType =
  | 'new_transaction'
  | 'sale_recorded'
  | 'purchase_recorded'
  | 'payment_recorded'
  | 'expense_recorded'
  | 'new_inventory_item'
  | 'low_stock_alert'
  | 'user_registered'
  | 'budget_updated'
  | 'custom_broadcast'
  | 'test_notification';

export type NotificationTriggerKey = Exclude<
  NotificationEventType,
  'custom_broadcast' | 'test_notification'
>;

export interface NotificationTemplate {
  titleTemplate: string;
  messageTemplate: string;
}

export interface NotificationSettings {
  workspaceId: 'primary_ledger';
  enabled: boolean;
  soundEnabled: boolean;
  triggers: Record<NotificationTriggerKey, boolean>;
  templates: Record<NotificationTriggerKey, NotificationTemplate>;
  updatedByUid: string;
  updatedAt?: unknown;
}

export interface UserNotificationPrefs {
  userId: string;
  workspaceId: 'primary_ledger';
  pushEnabled: boolean;
  soundEnabled: boolean;
  updatedAt?: unknown;
}

export interface PushSubscriptionRecord {
  id: string;
  workspaceId: 'primary_ledger';
  userId: string;
  username: AllowedUsername;
  role: UserRole;
  deviceLabel: string;
  platform: string;
  provider: 'fcm' | 'webpush' | 'dual';
  fcmToken: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  active: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type NotificationDeliveryStatus =
  | 'pending'
  | 'delivered'
  | 'partial'
  | 'failed'
  | 'no_devices'
  | 'muted';

export interface NotificationRecord {
  id: string;
  eventId: string;
  workspaceId: 'primary_ledger';
  recipientUserId: string;
  recipientRole: UserRole;
  title: string;
  message: string;
  notificationType: NotificationEventType;
  relatedRecordId: string;
  relatedTransactionId: string;
  link: string;
  actorUsername: string;
  isRead: boolean;
  deliveryStatus: NotificationDeliveryStatus;
  deliveredCount: number;
  failedCount: number;
  createdAtIso: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface NotificationDeliveryLog {
  id: string;
  workspaceId: 'primary_ledger';
  eventId: string;
  notificationId: string;
  subscriptionId: string;
  recipientUserId: string;
  provider: 'fcm' | 'webpush' | 'system';
  status: 'delivered' | 'failed' | 'expired_removed' | 'skipped';
  attemptCount: number;
  errorMessage: string;
  createdAtIso: string;
  createdAt?: unknown;
}

export const TRIGGER_METADATA: {
  key: NotificationTriggerKey;
  label: string;
  description: string;
}[] = [
  {
    key: 'sale_recorded',
    label: 'Sales & Orders Received',
    description: 'Notify when a sale revenue order or customer billing is recorded.',
  },
  {
    key: 'purchase_recorded',
    label: 'Inventory Purchases',
    description: 'Notify when stock purchases are drawn from funds.',
  },
  {
    key: 'payment_recorded',
    label: 'Payments & Fund Deposits',
    description: 'Notify when capital deposits or petty cash top-ups are recorded.',
  },
  {
    key: 'expense_recorded',
    label: 'Expenses & CapEx',
    description: 'Notify on petty cash expenses, operating expenses, or capital expenditures.',
  },
  {
    key: 'new_transaction',
    label: 'General Transactions Fallback',
    description: 'Cover all other transaction types added to the ledger.',
  },
  {
    key: 'new_inventory_item',
    label: 'New Inventory Items Added',
    description: 'Notify when a new SKU record is added to Inventory.',
  },
  {
    key: 'low_stock_alert',
    label: 'Low Stock Alerts',
    description: 'Alert when remaining units drop at or below reorder level.',
  },
  {
    key: 'user_registered',
    label: 'User Profile Registrations',
    description: 'Notify when an authorized user profile registers or initializes.',
  },
  {
    key: 'budget_updated',
    label: 'Budget Allocation Changes',
    description: 'Notify when net income allocation rules or opening balances change.',
  },
];

export const DEFAULT_NOTIFICATION_SETTINGS: Omit<
  NotificationSettings,
  'updatedByUid' | 'updatedAt'
> = {
  workspaceId: 'primary_ledger',
  enabled: true,
  soundEnabled: true,
  triggers: {
    new_transaction: true,
    sale_recorded: true,
    purchase_recorded: true,
    payment_recorded: true,
    expense_recorded: true,
    new_inventory_item: true,
    low_stock_alert: true,
    user_registered: true,
    budget_updated: true,
  },
  templates: {
    new_transaction: {
      titleTemplate: 'New Transaction Received!',
      messageTemplate:
        '{typeLabel}: {title} ({amount}) recorded by {actor} on {date}. Click to view transaction details.',
    },
    sale_recorded: {
      titleTemplate: 'New Sale Order Recorded!',
      messageTemplate:
        'Sale "{title}" for {amount} ({category}) recorded on {date}. Click to view transaction details.',
    },
    purchase_recorded: {
      titleTemplate: 'Stock Purchase Recorded',
      messageTemplate:
        'Purchase "{title}" for {amount} deducted from funds on {date}. Click to view details.',
    },
    payment_recorded: {
      titleTemplate: 'New Payment / Fund Deposit',
      messageTemplate:
        '{typeLabel} "{title}" of {amount} recorded on {date}. Click to view ledger details.',
    },
    expense_recorded: {
      titleTemplate: 'New Expense Entry Recorded',
      messageTemplate:
        '{typeLabel} "{title}" ({amount}) recorded under {category} on {date}. Click to view details.',
    },
    new_inventory_item: {
      titleTemplate: 'New Inventory SKU Added',
      messageTemplate:
        'Added "{title}" ({sku}) to {category}. Click to inspect inventory item.',
    },
    low_stock_alert: {
      titleTemplate: 'Low Stock Alert: {title}',
      messageTemplate:
        'Remaining stock for "{title}" ({sku}) reached reorder threshold. Click to review inventory.',
    },
    user_registered: {
      titleTemplate: 'New Workspace User Registered',
      messageTemplate:
        'User account "{actor}" initialized access on {date}.',
    },
    budget_updated: {
      titleTemplate: 'Budget Allocation Rules Updated',
      messageTemplate:
        'Net income allocation settings updated by {actor} on {date}. Click to review.',
    },
  },
};

