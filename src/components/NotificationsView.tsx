import React, { useEffect, useMemo, useState } from 'react';
import {
  Bell,
  BellOff,
  Check,
  CheckCheck,
  ChevronRight,
  Copy,
  ExternalLink,
  MailOpen,
  RefreshCw,
  Send,
  Settings,
  ShieldCheck,
  Smartphone,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useLedger } from '../context/LedgerContext';
import { detectBrowserEnvironment } from '../lib/pushNotifications';
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  NotificationDeliveryStatus,
  NotificationRecord,
  NotificationSettings,
  NotificationTriggerKey,
  TRIGGER_METADATA,
} from '../types/accounting';

interface NotificationsViewProps {
  onNavigateLink: (link: string, notificationId?: string) => void;
}

interface ServerStatusInfo {
  adminSdkReady: boolean;
  fcmReady: boolean;
  webPushReady: boolean;
  vapidSource: string;
  firestoreMode: string;
  activeDevicesTotal: number;
  adminDevices: number;
  userDevices: number;
}

type InboxFilter = 'inbox' | 'unread' | 'all_sent';
type AdminSubTab = 'triggers' | 'compose' | 'logs';

function formatDateTime(iso?: string): string {
  if (!iso) return 'Just now';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function deliveryStatusLabel(status: NotificationDeliveryStatus): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'delivered':
      return { label: 'Delivered', className: 'text-emerald-700 bg-emerald-50 border-emerald-200' };
    case 'partial':
      return { label: 'Partial Delivery', className: 'text-amber-700 bg-amber-50 border-amber-200' };
    case 'failed':
      return { label: 'Failed', className: 'text-red-700 bg-red-50 border-red-200' };
    case 'no_devices':
      return { label: 'No Devices', className: 'text-slate-600 bg-slate-100 border-slate-200' };
    case 'muted':
      return { label: 'Muted', className: 'text-slate-500 bg-slate-100 border-slate-200' };
    default:
      return { label: 'Pending', className: 'text-slate-600 bg-slate-100 border-slate-200' };
  }
}

export function NotificationsView({ onNavigateLink }: NotificationsViewProps) {
  const {
    firebaseUser,
    userProfile,
    isAdmin,
    notifications,
    unreadNotificationCount,
    notificationSettings,
    userNotificationPrefs,
    pushSubscriptions,
    notificationLogs,
    workspaceUsers,
    currentDeviceId,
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
  } = useLedger();

  const [browserCaps, setBrowserCaps] = useState(() => detectBrowserEnvironment());
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [deviceBusy, setDeviceBusy] = useState(false);
  const [deviceFeedback, setDeviceFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Inbox filters
  const [inboxFilter, setInboxFilter] = useState<InboxFilter>('inbox');

  // Admin management state
  const [adminTab, setAdminTab] = useState<AdminSubTab>('triggers');
  const [draftSettings, setDraftSettings] = useState<
    Pick<NotificationSettings, 'enabled' | 'soundEnabled' | 'triggers' | 'templates'>
  >(() => ({
    enabled: notificationSettings.enabled,
    soundEnabled: notificationSettings.soundEnabled,
    triggers: { ...DEFAULT_NOTIFICATION_SETTINGS.triggers, ...notificationSettings.triggers },
    templates: { ...DEFAULT_NOTIFICATION_SETTINGS.templates, ...notificationSettings.templates },
  }));
  const [selectedTemplateKey, setSelectedTemplateKey] =
    useState<NotificationTriggerKey>('sale_recorded');
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsSavedMsg, setSettingsSavedMsg] = useState<string | null>(null);

  // Compose & test state
  const [customTitle, setCustomTitle] = useState('');
  const [customMessage, setCustomMessage] = useState('');
  const [customAudience, setCustomAudience] = useState<
    'all' | 'admins' | 'users' | 'specific_user'
  >('all');
  const [customTargetUserId, setCustomTargetUserId] = useState('');
  const [customLink, setCustomLink] = useState('/?tab=notifications');
  const [sendingPush, setSendingPush] = useState(false);
  const [composeFeedback, setComposeFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Server capability status
  const [serverStatus, setServerStatus] = useState<ServerStatusInfo | null>(null);

  useEffect(() => {
    setDraftSettings({
      enabled: notificationSettings.enabled,
      soundEnabled: notificationSettings.soundEnabled,
      triggers: { ...DEFAULT_NOTIFICATION_SETTINGS.triggers, ...notificationSettings.triggers },
      templates: { ...DEFAULT_NOTIFICATION_SETTINGS.templates, ...notificationSettings.templates },
    });
  }, [notificationSettings]);

  const loadServerStatus = async () => {
    if (!firebaseUser) return;
    try {
      const token = await firebaseUser.getIdToken();
      const resp = await fetch('/api/notifications/status', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (resp.ok) {
        setServerStatus((await resp.json()) as ServerStatusInfo);
      }
    } catch {
      // Ignore transient status fetch issues
    }
  };

  useEffect(() => {
    void loadServerStatus();
  }, [firebaseUser?.uid, pushSubscriptions.length]);

  useEffect(() => {
    const refreshCaps = () => {
      setBrowserCaps(detectBrowserEnvironment());
    };
    window.addEventListener('focus', refreshCaps);
    document.addEventListener('visibilitychange', refreshCaps);

    let permStatus: PermissionStatus | null = null;
    if ('permissions' in navigator && typeof navigator.permissions.query === 'function') {
      navigator.permissions
        .query({ name: 'notifications' as PermissionName })
        .then((status) => {
          permStatus = status;
          status.onchange = refreshCaps;
        })
        .catch(() => {});
    }

    return () => {
      window.removeEventListener('focus', refreshCaps);
      document.removeEventListener('visibilitychange', refreshCaps);
      if (permStatus) permStatus.onchange = null;
    };
  }, []);

  const handleCopyAppUrl = async () => {
    if (!browserCaps.directAppUrl || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(browserCaps.directAppUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2500);
    } catch {
      // Clipboard write unavailable
    }
  };

  const myDevices = useMemo(() => {
    if (!firebaseUser) return [];
    return pushSubscriptions.filter((s) => s.userId === firebaseUser.uid);
  }, [pushSubscriptions, firebaseUser]);

  const currentDeviceSub = useMemo(() => {
    return myDevices.find((d) => d.id === currentDeviceId);
  }, [myDevices, currentDeviceId]);

  const isThisDeviceSubscribed = Boolean(
    currentDeviceSub?.active && browserCaps.permission === 'granted'
  );

  const visibleNotifications = useMemo(() => {
    if (!firebaseUser) return [];
    if (inboxFilter === 'all_sent' && isAdmin) {
      return notifications;
    }
    const mine = notifications.filter((n) => n.recipientUserId === firebaseUser.uid);
    if (inboxFilter === 'unread') {
      return mine.filter((n) => !n.isRead);
    }
    return mine;
  }, [notifications, firebaseUser, inboxFilter, isAdmin]);

  const handleEnableNotifications = async () => {
    setDeviceBusy(true);
    setDeviceFeedback(null);
    try {
      const saved = await enableDevicePush();
      setBrowserCaps(detectBrowserEnvironment());
      setDeviceFeedback({
        type: 'success',
        text: `Notifications enabled on ${saved.deviceLabel}. Background & locked-screen delivery is active.`,
      });
      await loadServerStatus();
    } catch (err) {
      setBrowserCaps(detectBrowserEnvironment());
      setDeviceFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to enable push notifications.',
      });
    } finally {
      setDeviceBusy(false);
    }
  };

  const handleDisableDevice = async (subscriptionId?: string) => {
    setDeviceBusy(true);
    setDeviceFeedback(null);
    try {
      await disableDevicePush(subscriptionId);
      setBrowserCaps(detectBrowserEnvironment());
      setDeviceFeedback({
        type: 'success',
        text: subscriptionId && subscriptionId !== currentDeviceId
          ? 'Selected device subscription has been deactivated.'
          : 'Push notifications disabled for this device.',
      });
      await loadServerStatus();
    } catch (err) {
      setDeviceFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to unsubscribe device.',
      });
    } finally {
      setDeviceBusy(false);
    }
  };

  const handlePingDevice = async (subscriptionId?: string) => {
    setDeviceBusy(true);
    setDeviceFeedback(null);
    try {
      await syncDevicePushIfGranted();
      const res = await pingCurrentDevice(subscriptionId);
      if (res.delivered > 0) {
        setDeviceFeedback({
          type: 'success',
          text: `Test push sent to ${res.delivered} device${res.delivered > 1 ? 's' : ''}. Lock your screen or minimize the browser to verify background delivery & sound.`,
        });
      } else {
        setDeviceFeedback({
          type: 'error',
          text: 'Push delivery reported 0 successful deliveries. Try clicking Enable Notifications again.',
        });
      }
    } catch (err) {
      setDeviceFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to ping device.',
      });
    } finally {
      setDeviceBusy(false);
    }
  };

  const handleSaveAdminSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setSettingsSavedMsg(null);
    try {
      await updateNotificationSettings(draftSettings);
      setSettingsSavedMsg('Notification triggers and templates saved.');
    } catch (err) {
      setSettingsSavedMsg(
        err instanceof Error ? err.message : 'Failed to save notification settings.'
      );
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSendTest = async (audience: 'admins' | 'all') => {
    setSendingPush(true);
    setComposeFeedback(null);
    try {
      const res = await sendTestNotification({ audience });
      setComposeFeedback({
        type: 'success',
        text: `Test notification queued for ${res.notificationsCreated ?? 0} recipient(s) across ${res.sentCount ?? 0} active device(s).`,
      });
    } catch (err) {
      setComposeFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to send test notification.',
      });
    } finally {
      setSendingPush(false);
    }
  };

  const handleSendCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customTitle.trim() || !customMessage.trim()) {
      setComposeFeedback({
        type: 'error',
        text: 'Please enter both a notification title and message.',
      });
      return;
    }
    if (customAudience === 'specific_user' && !customTargetUserId) {
      setComposeFeedback({
        type: 'error',
        text: 'Please select a target user account.',
      });
      return;
    }

    setSendingPush(true);
    setComposeFeedback(null);
    try {
      const res = await sendCustomNotification({
        title: customTitle.trim(),
        message: customMessage.trim(),
        link: customLink,
        audience: customAudience,
        targetUserId: customAudience === 'specific_user' ? customTargetUserId : undefined,
      });
      setComposeFeedback({
        type: 'success',
        text: `Custom notification delivered to ${res.sentCount ?? 0} active device(s) (${res.notificationsCreated ?? 0} inbox item(s) created).`,
      });
      setCustomTitle('');
      setCustomMessage('');
    } catch (err) {
      setComposeFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Custom broadcast failed.',
      });
    } finally {
      setSendingPush(false);
    }
  };

  const handleOpenNotification = async (notif: NotificationRecord) => {
    if (!notif.isRead && (notif.recipientUserId === firebaseUser?.uid || isAdmin)) {
      await markNotificationRead(notif.id, true).catch(() => {});
    }
    onNavigateLink(notif.link || '/?tab=notifications', notif.id);
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
            Notifications &amp; Push Alerts
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            {isAdmin
              ? 'Manage mobile push subscriptions, automatic ledger triggers, templates, custom alerts, and delivery logs.'
              : 'Enable real-time mobile push alerts for new transactions and inspect your account notification inbox.'}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isThisDeviceSubscribed ? (
            <button
              type="button"
              disabled={deviceBusy}
              onClick={() => handlePingDevice()}
              className="h-11 px-4 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-2 whitespace-nowrap"
            >
              <Bell className="w-4 h-4 text-teal-600" />
              Test This Device
            </button>
          ) : (
            <button
              type="button"
              disabled={deviceBusy}
              onClick={handleEnableNotifications}
              className="h-11 px-4 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-lg inline-flex items-center gap-2 whitespace-nowrap"
            >
              <Bell className="w-4 h-4" />
              {deviceBusy ? 'Enabling...' : 'Enable Notifications'}
            </button>
          )}
        </div>
      </div>

      {/* User & Device Notification Settings Card */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-teal-600" />
              <h2 className="text-base font-bold text-slate-900">
                Your Device &amp; Account Notification Settings
              </h2>
            </div>
            <p className="text-xs text-slate-500 max-w-2xl leading-relaxed">
              Push notifications deliver directly to this browser and mobile phone even when Ledger Book is closed or your phone screen is locked.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold border ${
                isThisDeviceSubscribed
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : browserCaps.permission === 'denied'
                    ? 'bg-red-50 text-red-700 border-red-200'
                    : 'bg-amber-50 text-amber-800 border-amber-200'
              }`}
            >
              {isThisDeviceSubscribed
                ? 'Active on This Device'
                : browserCaps.permission === 'denied'
                  ? 'Permission Blocked'
                  : 'Push Not Enabled'}
            </span>
          </div>
        </div>

        {browserCaps.isInIframe && browserCaps.permission !== 'granted' && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 text-xs text-amber-950 space-y-3">
            <div className="leading-relaxed">
              <strong className="font-semibold">Embedded Preview Detected:</strong> Browsers automatically block push notification prompts inside an embedded preview frame. To allow real mobile &amp; desktop push notifications, open Ledger Book directly in its own browser tab or on your phone.
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {browserCaps.directAppUrl && (
                <a
                  href={browserCaps.directAppUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="h-9 px-3.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg inline-flex items-center gap-1.5"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Open App in New Tab
                </a>
              )}
              <button
                type="button"
                onClick={() => void handleCopyAppUrl()}
                className="h-9 px-3.5 text-xs font-semibold text-slate-800 bg-white border border-amber-300 hover:bg-amber-100/60 rounded-lg inline-flex items-center gap-1.5"
              >
                <Copy className="w-3.5 h-3.5" />
                {copiedUrl ? 'Copied Link!' : 'Copy App URL for Phone'}
              </button>
            </div>
          </div>
        )}

        {browserCaps.iosHomeScreenRequired && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-3.5 text-xs text-amber-900 leading-relaxed">
            <strong className="font-semibold">iPhone / iPad Notice:</strong> Apple iOS requires installing this website to your Home Screen before Web Push can wake a locked screen. Tap the Safari{' '}
            <strong className="font-semibold">Share</strong> button, choose{' '}
            <strong className="font-semibold">Add to Home Screen</strong>, open the installed{' '}
            <strong className="font-semibold">Ledger Book</strong> app, and then tap{' '}
            <strong className="font-semibold">Enable Notifications</strong>.
          </div>
        )}

        {!browserCaps.isInIframe && browserCaps.permission === 'denied' && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-4 text-xs text-red-900 space-y-2.5">
            <div className="font-semibold">Notification permission is currently blocked in this browser.</div>
            <ol className="list-decimal list-inside space-y-1 text-red-800 leading-relaxed">
              <li>
                Tap the <strong className="font-semibold">Lock / Tune</strong> icon on the left side of your browser address bar.
              </li>
              <li>
                Open <strong className="font-semibold">Permissions</strong> (or <strong className="font-semibold">Site settings</strong>) and change <strong className="font-semibold">Notifications</strong> from Block to <strong className="font-semibold">Allow</strong>.
              </li>
              <li>
                Return here and click <strong className="font-semibold">Check Permission &amp; Enable</strong> below.
              </li>
            </ol>
            <div className="pt-1">
              <button
                type="button"
                disabled={deviceBusy}
                onClick={handleEnableNotifications}
                className="h-9 px-3.5 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 rounded-lg inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Check Permission &amp; Enable
              </button>
            </div>
          </div>
        )}

        {deviceFeedback && (
          <div
            className={`rounded-lg p-3 text-xs border ${
              deviceFeedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-red-50 border-red-200 text-red-800'
            }`}
          >
            {deviceFeedback.text}
          </div>
        )}

        {/* Controls Grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-1">
          {/* Action Box */}
          <div className="border border-slate-200 rounded-lg p-4 bg-slate-50/70 space-y-3">
            <div className="text-xs font-semibold text-slate-700">This Device Subscription</div>
            <div className="flex flex-wrap gap-2">
              {!isThisDeviceSubscribed ? (
                <button
                  type="button"
                  disabled={deviceBusy}
                  onClick={handleEnableNotifications}
                  className="h-10 px-4 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-lg inline-flex items-center gap-2"
                >
                  <Bell className="w-3.5 h-3.5" />
                  {deviceBusy ? 'Registering...' : 'Enable Notifications'}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={deviceBusy}
                    onClick={() => handleDisableDevice(currentDeviceId)}
                    className="h-10 px-3.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5"
                  >
                    <BellOff className="w-3.5 h-3.5" />
                    Disable Notifications
                  </button>
                  <button
                    type="button"
                    disabled={deviceBusy}
                    onClick={() => handlePingDevice(currentDeviceId)}
                    className="h-10 px-3.5 text-xs font-semibold text-teal-700 bg-white border border-teal-300 hover:bg-teal-50 rounded-lg inline-flex items-center gap-1.5"
                  >
                    <Send className="w-3.5 h-3.5" />
                    Send Test Alert
                  </button>
                </>
              )}
            </div>
            <p className="text-xs text-slate-500">
              Account: <span className="font-semibold text-slate-700">{userProfile?.username}</span>
            </p>
          </div>

          {/* Account Opt-in Toggle */}
          <div className="border border-slate-200 rounded-lg p-4 flex items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="text-xs font-semibold text-slate-900">Account Push Alerts</div>
              <p className="text-xs text-slate-500">
                Receive alerts across all your signed-in devices.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={userNotificationPrefs?.pushEnabled ?? true}
              onClick={() =>
                void updateUserNotificationPrefs({
                  pushEnabled: !(userNotificationPrefs?.pushEnabled ?? true),
                })
              }
              className={`h-8 px-3 rounded-lg text-xs font-semibold border transition-colors shrink-0 ${
                userNotificationPrefs?.pushEnabled ?? true
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-white text-slate-600 border-slate-300'
              }`}
            >
              {(userNotificationPrefs?.pushEnabled ?? true) ? 'Enabled' : 'Paused'}
            </button>
          </div>

          {/* Audible Sound Toggle */}
          <div className="border border-slate-200 rounded-lg p-4 flex items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                {(userNotificationPrefs?.soundEnabled ?? true) ? (
                  <Volume2 className="w-3.5 h-3.5 text-teal-600" />
                ) : (
                  <VolumeX className="w-3.5 h-3.5 text-slate-400" />
                )}
                Alert Sound Preference
              </div>
              <p className="text-xs text-slate-500">
                Uses native OS sound / alert chime (respects phone silent mode).
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={userNotificationPrefs?.soundEnabled ?? true}
              onClick={() =>
                void updateUserNotificationPrefs({
                  soundEnabled: !(userNotificationPrefs?.soundEnabled ?? true),
                })
              }
              className={`h-8 px-3 rounded-lg text-xs font-semibold border transition-colors shrink-0 ${
                userNotificationPrefs?.soundEnabled ?? true
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-600 border-slate-300'
              }`}
            >
              {(userNotificationPrefs?.soundEnabled ?? true) ? 'Sound On' : 'Silent'}
            </button>
          </div>
        </div>

        {/* Multi-device Subscribed List */}
        <div className="pt-2 border-t border-slate-100 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-700">
              My Subscribed Devices ({myDevices.filter((d) => d.active).length} active)
            </h3>
            <button
              type="button"
              onClick={() => void syncDevicePushIfGranted()}
              className="text-xs font-medium text-teal-700 hover:text-teal-800 inline-flex items-center gap-1"
            >
              <RefreshCw className="w-3 h-3" />
              Refresh Token
            </button>
          </div>

          {myDevices.length === 0 ? (
            <p className="text-xs text-slate-500">
              No devices registered for this account yet. Open Ledger Book on your Android phone, iPhone Home Screen app, or desktop browser and click Enable Notifications.
            </p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {myDevices.map((dev) => {
                const isCurrent = dev.id === currentDeviceId;
                return (
                  <div
                    key={dev.id}
                    className="border border-slate-200 rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-3 bg-white"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 truncate flex items-center gap-1.5">
                        <span>{dev.deviceLabel}</span>
                        {isCurrent && (
                          <span className="text-[11px] font-medium text-teal-700 bg-teal-50 px-1.5 py-0.5 rounded">
                            This Device
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        Transport: {dev.provider.toUpperCase()} ·{' '}
                        <span className={dev.active ? 'text-emerald-700 font-medium' : 'text-slate-400'}>
                          {dev.active ? 'Active' : 'Unsubscribed'}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {dev.active ? (
                        <button
                          type="button"
                          disabled={deviceBusy}
                          onClick={() => handleDisableDevice(dev.id)}
                          className="h-8 px-2.5 text-xs font-medium text-red-700 border border-red-200 rounded-md hover:bg-red-50"
                        >
                          Remove
                        </button>
                      ) : (
                        isCurrent && (
                          <button
                            type="button"
                            disabled={deviceBusy}
                            onClick={handleEnableNotifications}
                            className="h-8 px-2.5 text-xs font-medium text-slate-800 border border-slate-300 rounded-md hover:bg-slate-50"
                          >
                            Re-enable
                          </button>
                        )
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Notification Inbox & History */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-center gap-3">
            <h2 className="text-base font-bold text-slate-900">Notification History</h2>
            {unreadNotificationCount > 0 && (
              <span className="text-xs font-semibold text-teal-700 bg-teal-50 border border-teal-200 px-2 py-0.5 rounded-md tabular-nums">
                {unreadNotificationCount} unread
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setInboxFilter('inbox')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md ${
                  inboxFilter === 'inbox'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                My Inbox
              </button>
              <button
                type="button"
                onClick={() => setInboxFilter('unread')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md ${
                  inboxFilter === 'unread'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Unread
              </button>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setInboxFilter('all_sent')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md ${
                    inboxFilter === 'all_sent'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  All Sent ({notifications.length})
                </button>
              )}
            </div>

            {unreadNotificationCount > 0 && (
              <button
                type="button"
                onClick={() => void markAllNotificationsRead()}
                className="h-9 px-3 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1.5"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                Mark All Read
              </button>
            )}
          </div>
        </div>

        {visibleNotifications.length === 0 ? (
          <div className="p-10 text-center space-y-1.5">
            <p className="text-sm font-medium text-slate-700">No notifications to display</p>
            <p className="text-xs text-slate-500">
              Notifications appear here automatically whenever sales, purchases, expenses, inventory items, or alerts are recorded.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {visibleNotifications.map((notif) => {
              const badge = deliveryStatusLabel(notif.deliveryStatus);
              const canToggleRead = notif.recipientUserId === firebaseUser?.uid || isAdmin;
              return (
                <div
                  key={notif.id}
                  className={`p-4 sm:px-5 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 transition-colors ${
                    notif.isRead ? 'bg-white' : 'bg-teal-50/35'
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {!notif.isRead && (
                        <span
                          className="w-2 h-2 rounded-full bg-teal-600 shrink-0"
                          aria-label="Unread"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => void handleOpenNotification(notif)}
                        className="text-sm font-bold text-slate-900 hover:text-teal-700 text-left inline-flex items-center gap-1"
                      >
                        <span>{notif.title}</span>
                        <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                      </button>
                      <span
                        className={`text-[11px] font-medium px-2 py-0.5 rounded border ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                      {inboxFilter === 'all_sent' && (
                        <span className="text-[11px] font-medium text-slate-600 bg-slate-100 px-2 py-0.5 rounded">
                          Recipient: {notif.recipientRole}
                        </span>
                      )}
                    </div>

                    <p className="text-xs text-slate-600 leading-relaxed">{notif.message}</p>

                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 pt-0.5">
                      <span>{formatDateTime(notif.createdAtIso)}</span>
                      <span className="capitalize">
                        {notif.notificationType.replace(/_/g, ' ')}
                      </span>
                      {(notif.deliveredCount > 0 || notif.failedCount > 0) && (
                        <span className="tabular-nums">
                          {notif.deliveredCount} delivered · {notif.failedCount} failed
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleOpenNotification(notif)}
                      className="h-9 px-3 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      View Record
                    </button>
                    {canToggleRead && (
                      <button
                        type="button"
                        onClick={() => void markNotificationRead(notif.id, !notif.isRead)}
                        className="h-9 px-3 text-xs font-medium text-slate-600 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1.5"
                        title={notif.isRead ? 'Mark as unread' : 'Mark as read'}
                      >
                        {notif.isRead ? (
                          <>
                            <MailOpen className="w-3.5 h-3.5" />
                            Mark Unread
                          </>
                        ) : (
                          <>
                            <Check className="w-3.5 h-3.5" />
                            Mark Read
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Admin Notification Management Panel */}
      {isAdmin && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-slate-50/70">
            <div className="flex items-center gap-2">
              <Settings className="w-4 h-4 text-slate-700" />
              <h2 className="text-base font-bold text-slate-900">
                Admin Notification Management
              </h2>
            </div>

            <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
              <button
                type="button"
                onClick={() => setAdminTab('triggers')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md ${
                  adminTab === 'triggers'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Triggers &amp; Templates
              </button>
              <button
                type="button"
                onClick={() => setAdminTab('compose')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md ${
                  adminTab === 'compose'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Send Test / Custom
              </button>
              <button
                type="button"
                onClick={() => setAdminTab('logs')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md ${
                  adminTab === 'logs'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Delivery &amp; Setup ({notificationLogs.length})
              </button>
            </div>
          </div>

          {adminTab === 'triggers' && (
            <form onSubmit={handleSaveAdminSettings} className="p-5 sm:p-6 space-y-6">
              {/* Master Workspace Switches */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="border border-slate-200 rounded-lg p-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-semibold text-slate-900">
                      Automatic Workspace Notifications
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5">
                      Master switch for all automatic post-commit triggers across Admin and Users.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setDraftSettings((prev) => ({ ...prev, enabled: !prev.enabled }))
                    }
                    className={`h-9 px-3.5 rounded-lg text-xs font-semibold border shrink-0 ${
                      draftSettings.enabled
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-white text-slate-600 border-slate-300'
                    }`}
                  >
                    {draftSettings.enabled ? 'Enabled' : 'Disabled'}
                  </button>
                </div>

                <div className="border border-slate-200 rounded-lg p-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-semibold text-slate-900">
                      Default Alert Sound Chime
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5">
                      Play native OS alert / chime unless device is in silent mode.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setDraftSettings((prev) => ({
                        ...prev,
                        soundEnabled: !prev.soundEnabled,
                      }))
                    }
                    className={`h-9 px-3.5 rounded-lg text-xs font-semibold border shrink-0 ${
                      draftSettings.soundEnabled
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-600 border-slate-300'
                    }`}
                  >
                    {draftSettings.soundEnabled ? 'Sound On' : 'Muted'}
                  </button>
                </div>
              </div>

              {/* Per-activity Trigger Toggles */}
              <div className="space-y-3">
                <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                  Activity Notification Triggers
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {TRIGGER_METADATA.map((item) => {
                    const active = draftSettings.triggers[item.key];
                    return (
                      <div
                        key={item.key}
                        className="border border-slate-200 rounded-lg p-3.5 flex items-start justify-between gap-3"
                      >
                        <div className="space-y-1">
                          <div className="text-xs font-semibold text-slate-900">{item.label}</div>
                          <div className="text-[11px] text-slate-500 leading-relaxed">
                            {item.description}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setDraftSettings((prev) => ({
                              ...prev,
                              triggers: {
                                ...prev.triggers,
                                [item.key]: !prev.triggers[item.key],
                              },
                            }))
                          }
                          className={`h-8 px-2.5 rounded-md text-xs font-semibold border shrink-0 ${
                            active
                              ? 'bg-teal-700 text-white border-teal-700'
                              : 'bg-white text-slate-500 border-slate-300'
                          }`}
                        >
                          {active ? 'On' : 'Off'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Title & Message Template Editor */}
              <div className="border-t border-slate-200 pt-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div>
                    <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                      Title &amp; Message Templates
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Placeholders: <code className="font-mono text-slate-700">{'{title}'}</code>,{' '}
                      <code className="font-mono text-slate-700">{'{amount}'}</code>,{' '}
                      <code className="font-mono text-slate-700">{'{category}'}</code>,{' '}
                      <code className="font-mono text-slate-700">{'{date}'}</code>,{' '}
                      <code className="font-mono text-slate-700">{'{actor}'}</code>,{' '}
                      <code className="font-mono text-slate-700">{'{sku}'}</code>,{' '}
                      <code className="font-mono text-slate-700">{'{typeLabel}'}</code>
                    </p>
                  </div>

                  <select
                    value={selectedTemplateKey}
                    onChange={(e) =>
                      setSelectedTemplateKey(e.target.value as NotificationTriggerKey)
                    }
                    className="h-10 px-3 text-xs font-medium bg-white border border-slate-300 rounded-lg text-slate-900"
                  >
                    {TRIGGER_METADATA.map((item) => (
                      <option key={item.key} value={item.key}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-1 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Notification Title Template
                    </label>
                    <input
                      type="text"
                      maxLength={140}
                      value={draftSettings.templates[selectedTemplateKey]?.titleTemplate || ''}
                      onChange={(e) =>
                        setDraftSettings((prev) => ({
                          ...prev,
                          templates: {
                            ...prev.templates,
                            [selectedTemplateKey]: {
                              ...prev.templates[selectedTemplateKey],
                              titleTemplate: e.target.value,
                            },
                          },
                        }))
                      }
                      className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-teal-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Notification Message Template
                    </label>
                    <textarea
                      rows={2}
                      maxLength={500}
                      value={draftSettings.templates[selectedTemplateKey]?.messageTemplate || ''}
                      onChange={(e) =>
                        setDraftSettings((prev) => ({
                          ...prev,
                          templates: {
                            ...prev.templates,
                            [selectedTemplateKey]: {
                              ...prev.templates[selectedTemplateKey],
                              messageTemplate: e.target.value,
                            },
                          },
                        }))
                      }
                      className="w-full p-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-teal-600"
                    />
                  </div>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-2">
                <div className="text-xs text-emerald-700 font-medium">{settingsSavedMsg}</div>
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="h-11 px-5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-lg"
                >
                  {savingSettings ? 'Saving Settings...' : 'Save Notification Settings'}
                </button>
              </div>
            </form>
          )}

          {adminTab === 'compose' && (
            <div className="p-5 sm:p-6 space-y-6">
              {composeFeedback && (
                <div
                  className={`rounded-lg p-3 text-xs border ${
                    composeFeedback.type === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-red-50 border-red-200 text-red-800'
                  }`}
                >
                  {composeFeedback.text}
                </div>
              )}

              {/* Quick Test Notifications */}
              <div className="border border-slate-200 rounded-lg p-4 bg-slate-50/60 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Instant Test Push</h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Verify live mobile push delivery, alert chime, and click deep-linking across subscribed devices.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={sendingPush}
                    onClick={() => void handleSendTest('admins')}
                    className="h-10 px-3.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                  >
                    Test Admin Devices
                  </button>
                  <button
                    type="button"
                    disabled={sendingPush}
                    onClick={() => void handleSendTest('all')}
                    className="h-10 px-3.5 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
                  >
                    Test All Devices
                  </button>
                </div>
              </div>

              {/* Custom Notification Broadcast */}
              <form onSubmit={handleSendCustom} className="space-y-4">
                <h3 className="text-sm font-bold text-slate-900">Send Custom Notification</h3>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Target Recipients
                    </label>
                    <select
                      value={customAudience}
                      onChange={(e) =>
                        setCustomAudience(
                          e.target.value as 'all' | 'admins' | 'users' | 'specific_user'
                        )
                      }
                      className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900"
                    >
                      <option value="all">All Users &amp; Admins</option>
                      <option value="admins">Admins Only</option>
                      <option value="users">Standard Users Only</option>
                      <option value="specific_user">Specific User Account</option>
                    </select>
                  </div>

                  {customAudience === 'specific_user' ? (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Select User
                      </label>
                      <select
                        value={customTargetUserId}
                        onChange={(e) => setCustomTargetUserId(e.target.value)}
                        className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900"
                      >
                        <option value="">Choose recipient...</option>
                        {workspaceUsers.map((u) => (
                          <option key={u.uid} value={u.uid}>
                            {u.displayName} ({u.username} · {u.role})
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Click Destination Link
                      </label>
                      <select
                        value={customLink}
                        onChange={(e) => setCustomLink(e.target.value)}
                        className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900"
                      >
                        <option value="/?tab=notifications">Notifications Center</option>
                        <option value="/?tab=transactions">Transactions Ledger</option>
                        <option value="/?tab=inventory">Inventory Stock</option>
                        <option value="/?tab=budget">Budget Allocations</option>
                        <option value="/?tab=home">Overview Dashboard</option>
                      </select>
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Notification Title
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={140}
                    value={customTitle}
                    onChange={(e) => setCustomTitle(e.target.value)}
                    placeholder="e.g., Monthly Inventory Audit Reminder"
                    className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-teal-600"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Notification Message
                  </label>
                  <textarea
                    required
                    rows={3}
                    maxLength={500}
                    value={customMessage}
                    onChange={(e) => setCustomMessage(e.target.value)}
                    placeholder="Write the message to send to recipients' mobile phones and inboxes..."
                    className="w-full p-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-teal-600"
                  />
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={sendingPush}
                    className="h-11 px-5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-lg inline-flex items-center gap-2"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {sendingPush ? 'Sending...' : 'Send Notification'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {adminTab === 'logs' && (
            <div className="p-5 sm:p-6 space-y-6">
              {/* Server & Firebase Transport Diagnostics */}
              <div className="border border-slate-200 rounded-lg p-4 bg-slate-50/70 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-teal-600" />
                    <h3 className="text-sm font-bold text-slate-900">
                      Push Server &amp; Device Pool Status
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadServerStatus()}
                    className="text-xs font-medium text-teal-700 hover:text-teal-800 inline-flex items-center gap-1"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Refresh
                  </button>
                </div>

                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                  <div className="bg-white border border-slate-200 rounded-lg p-3">
                    <div className="text-slate-500">W3C Web Push (VAPID)</div>
                    <div className="font-semibold text-emerald-700 mt-1">
                      {serverStatus?.webPushReady ? 'Ready' : 'Initializing'}
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-lg p-3">
                    <div className="text-slate-500">Firebase Admin SDK</div>
                    <div
                      className={`font-semibold mt-1 ${
                        serverStatus?.adminSdkReady ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {serverStatus?.adminSdkReady ? 'Connected' : 'REST Fallback Mode'}
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-lg p-3">
                    <div className="text-slate-500">FCM Token Transport</div>
                    <div
                      className={`font-semibold mt-1 ${
                        serverStatus?.fcmReady ? 'text-emerald-700' : 'text-slate-700'
                      }`}
                    >
                      {serverStatus?.fcmReady ? 'Active' : 'Web Push Active'}
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-lg p-3">
                    <div className="text-slate-500">Active Registered Devices</div>
                    <div className="font-bold font-mono text-slate-900 mt-1 tabular-nums">
                      {serverStatus?.activeDevicesTotal ??
                        pushSubscriptions.filter((s) => s.active).length}{' '}
                      ({serverStatus?.adminDevices ?? 0} admin · {serverStatus?.userDevices ?? 0}{' '}
                      user)
                    </div>
                  </div>
                </div>

                {!serverStatus?.adminSdkReady && (
                  <p className="text-xs text-slate-600 leading-relaxed">
                    W3C Web Push (VAPID) is active for background &amp; lock-screen alerts. To enable Firebase Admin SDK cross-user fan-out and persistent FCM messaging even when a non-admin triggers an event, configure{' '}
                    <code className="font-mono text-slate-800">FIREBASE_SERVICE_ACCOUNT_JSON</code>,{' '}
                    <code className="font-mono text-slate-800">VITE_FIREBASE_VAPID_KEY</code>, and{' '}
                    <code className="font-mono text-slate-800">VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY</code>{' '}
                    in your environment Secrets.
                  </p>
                )}
              </div>

              {/* Delivery Attempt Logs Table */}
              <div className="space-y-2">
                <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                  Recent Delivery Attempts &amp; Retry Logs
                </h3>
                {notificationLogs.length === 0 ? (
                  <p className="text-xs text-slate-500 py-4">
                    No push delivery logs recorded yet. Send a test notification or add a transaction to inspect live logs.
                  </p>
                ) : (
                  <div className="overflow-x-auto border border-slate-200 rounded-lg">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                          <th className="py-2.5 px-3">Time</th>
                          <th className="py-2.5 px-3">Provider</th>
                          <th className="py-2.5 px-3">Status</th>
                          <th className="py-2.5 px-3">Attempts</th>
                          <th className="py-2.5 px-3">Device / Notes</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {notificationLogs.map((log) => (
                          <tr key={log.id}>
                            <td className="py-2.5 px-3 font-mono text-slate-600 whitespace-nowrap">
                              {formatDateTime(log.createdAtIso)}
                            </td>
                            <td className="py-2.5 px-3 uppercase font-semibold text-slate-700">
                              {log.provider}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              <span
                                className={`font-semibold ${
                                  log.status === 'delivered'
                                    ? 'text-emerald-700'
                                    : log.status === 'expired_removed'
                                      ? 'text-amber-700'
                                      : log.status === 'skipped'
                                        ? 'text-slate-500'
                                        : 'text-red-700'
                                }`}
                              >
                                {log.status.replace('_', ' ')}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 font-mono tabular-nums text-slate-700">
                              {log.attemptCount}
                            </td>
                            <td className="py-2.5 px-3 text-slate-600 max-w-xs truncate">
                              {log.errorMessage || log.subscriptionId || 'OK'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
