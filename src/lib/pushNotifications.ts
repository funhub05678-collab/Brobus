import { getToken, deleteToken, getMessaging, isSupported as isFcmSupported } from 'firebase/messaging';
import { firebaseApp } from './firebase';

export interface PublicPushConfig {
  vapidPublicKey: string;
  vapidSource: string;
  firebaseVapidKey: string;
  fcmConfigured: boolean;
  webPushConfigured: boolean;
  projectId: string;
}

export interface BrowserPushCapabilities {
  notificationSupported: boolean;
  serviceWorkerSupported: boolean;
  pushManagerSupported: boolean;
  permission: NotificationPermission | 'unsupported';
  isIOS: boolean;
  isAndroid: boolean;
  isStandalonePWA: boolean;
  iosHomeScreenRequired: boolean;
  isInIframe: boolean;
  isSecureContext: boolean;
  directAppUrl: string;
}

const DEVICE_ID_STORAGE_KEY = 'ledger_book_push_device_id';

export function getOrCreateDeviceId(): string {
  if (typeof window === 'undefined') return `dev_${Date.now()}`;
  const existing = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY);
  if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) {
    return existing;
  }
  const next = `dev_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, next);
  return next;
}

export function detectBrowserEnvironment(): BrowserPushCapabilities {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      notificationSupported: false,
      serviceWorkerSupported: false,
      pushManagerSupported: false,
      permission: 'unsupported',
      isIOS: false,
      isAndroid: false,
      isStandalonePWA: false,
      iosHomeScreenRequired: false,
      isInIframe: false,
      isSecureContext: true,
      directAppUrl: '',
    };
  }

  const ua = navigator.userAgent || '';
  const isIOS = /iphone|ipad|ipod/i.test(ua);
  const isAndroid = /android/i.test(ua);
  const isStandalonePWA =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true;

  let isInIframe = false;
  try {
    isInIframe = window.self !== window.top;
  } catch {
    isInIframe = true;
  }

  const notificationSupported = 'Notification' in window;
  const serviceWorkerSupported = 'serviceWorker' in navigator;
  const pushManagerSupported = 'PushManager' in window;
  const permission: NotificationPermission | 'unsupported' = notificationSupported
    ? Notification.permission
    : 'unsupported';

  return {
    notificationSupported,
    serviceWorkerSupported,
    pushManagerSupported,
    permission,
    isIOS,
    isAndroid,
    isStandalonePWA,
    iosHomeScreenRequired: isIOS && !isStandalonePWA,
    isInIframe,
    isSecureContext: Boolean(window.isSecureContext),
    directAppUrl: `${window.location.origin}${window.location.pathname}`,
  };
}

export function describeCurrentDevice(): { deviceLabel: string; platform: string } {
  if (typeof navigator === 'undefined') {
    return { deviceLabel: 'Unknown Device', platform: 'Web' };
  }
  const ua = navigator.userAgent || '';
  let os = 'Desktop';
  if (/android/i.test(ua)) os = 'Android';
  else if (/iphone/i.test(ua)) os = 'iPhone';
  else if (/ipad/i.test(ua)) os = 'iPad';
  else if (/macintosh|mac os x/i.test(ua)) os = 'macOS';
  else if (/windows/i.test(ua)) os = 'Windows';
  else if (/linux/i.test(ua)) os = 'Linux';

  let browser = 'Browser';
  if (/edg\//i.test(ua)) browser = 'Edge';
  else if (/chrome|crios/i.test(ua)) browser = 'Chrome';
  else if (/firefox|fxios/i.test(ua)) browser = 'Firefox';
  else if (/safari/i.test(ua)) browser = 'Safari';

  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true;

  return {
    deviceLabel: `${os} · ${browser}${isStandalone ? ' (App)' : ''}`.slice(0, 100),
    platform: os.slice(0, 64),
  };
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function arrayBufferToBase64Url(buffer: ArrayBuffer | null): string {
  if (!buffer) return '';
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window
    .btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export async function fetchPublicPushConfig(): Promise<PublicPushConfig> {
  const resp = await fetch('/api/push/public-config');
  if (!resp.ok) {
    throw new Error('Failed to load push notification server configuration.');
  }
  return (await resp.json()) as PublicPushConfig;
}

export async function registerPushServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  const registration = await navigator.serviceWorker.register('/firebase-messaging-sw.js', {
    scope: '/',
  });
  await navigator.serviceWorker.ready;
  return registration;
}

export interface ObtainedDeviceTokens {
  deviceId: string;
  deviceLabel: string;
  platform: string;
  provider: 'fcm' | 'webpush' | 'dual';
  fcmToken: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export async function obtainPushDeviceTokens(
  requestPermissionIfDefault: boolean
): Promise<ObtainedDeviceTokens> {
  const caps = detectBrowserEnvironment();
  if (!caps.notificationSupported || !caps.serviceWorkerSupported) {
    throw new Error(
      caps.iosHomeScreenRequired
        ? 'On iPhone/iPad, tap Share -> Add to Home Screen first, then open the installed app to enable notifications.'
        : 'Push notifications are not supported on this browser.'
    );
  }

  if (!caps.isSecureContext) {
    throw new Error('Web Push requires a secure HTTPS connection.');
  }

  let permission = Notification.permission;
  if (permission === 'default' && requestPermissionIfDefault) {
    permission = await Promise.resolve(Notification.requestPermission());
  }

  if (permission === 'denied') {
    if (caps.isInIframe) {
      throw new Error(
        'Browser security blocks notification permissions inside an embedded preview frame. Open this app directly in a full browser tab or on your mobile phone, then tap Enable Notifications.'
      );
    }
    throw new Error(
      'Notification permission is blocked in your browser for this site. Click the lock/tune icon next to the address bar, set Notifications to Allow, then tap Check Permission & Retry.'
    );
  }
  if (permission !== 'granted') {
    if (caps.isInIframe) {
      throw new Error(
        'Notification prompts require a top-level browser tab. Use Open in New Tab to enable push notifications.'
      );
    }
    throw new Error('Notification permission was not granted.');
  }

  const registration = await registerPushServiceWorker();
  if (!registration) {
    throw new Error('Service Worker registration failed.');
  }

  const config = await fetchPublicPushConfig();
  let endpoint = '';
  let p256dh = '';
  let authKey = '';
  let fcmToken = '';

  // 1. Standard W3C Web Push Subscription (works on Chrome, Android, Firefox, Edge, iOS PWA)
  if ('pushManager' in registration && config.vapidPublicKey) {
    const appServerKey = urlBase64ToUint8Array(config.vapidPublicKey);
    let existingSub = await registration.pushManager.getSubscription();

    // Verify existing subscription matches current server VAPID key
    if (existingSub && existingSub.options?.applicationServerKey) {
      const existingKeyB64 = arrayBufferToBase64Url(existingSub.options.applicationServerKey);
      if (existingKeyB64 && existingKeyB64 !== config.vapidPublicKey) {
        try {
          await existingSub.unsubscribe();
          existingSub = null;
        } catch {
          // Ignore unsubscribe error
        }
      }
    }

    const pushSub =
      existingSub ||
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: appServerKey as BufferSource,
      }));

    const json = pushSub.toJSON();
    endpoint = pushSub.endpoint || '';
    p256dh = json.keys?.p256dh || '';
    authKey = json.keys?.auth || '';
  }

  // 2. Firebase Cloud Messaging Token (when VITE_FIREBASE_VAPID_KEY is configured)
  const fcmVapidKey =
    config.firebaseVapidKey ||
    (import.meta.env.VITE_FIREBASE_VAPID_KEY as string | undefined) ||
    '';

  if (fcmVapidKey && (await isFcmSupported())) {
    try {
      const messaging = getMessaging(firebaseApp);
      const token = await getToken(messaging, {
        vapidKey: fcmVapidKey,
        serviceWorkerRegistration: registration,
      });
      if (token) fcmToken = token;
    } catch (fcmErr) {
      // If Web Push subscription succeeded, do not block registration when FCM key isn't active
      if (!endpoint) {
        throw fcmErr;
      }
    }
  }

  if (!fcmToken && (!endpoint || !p256dh || !authKey)) {
    throw new Error('Browser did not return an active push subscription endpoint or FCM token.');
  }

  const provider: 'fcm' | 'webpush' | 'dual' =
    fcmToken && endpoint ? 'dual' : fcmToken ? 'fcm' : 'webpush';
  const { deviceLabel, platform } = describeCurrentDevice();

  return {
    deviceId: getOrCreateDeviceId(),
    deviceLabel,
    platform,
    provider,
    fcmToken,
    endpoint,
    p256dh,
    auth: authKey,
  };
}

export async function clearBrowserPushSubscription(): Promise<void> {
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.getRegistration('/');
      if (reg && 'pushManager' in reg) {
        const sub = await reg.pushManager.getSubscription();
        if (sub) {
          await sub.unsubscribe();
        }
      }
    } catch {
      // Ignore cleanup errors
    }
  }
  try {
    if (await isFcmSupported()) {
      const messaging = getMessaging(firebaseApp);
      await deleteToken(messaging).catch(() => {});
    }
  } catch {
    // Ignore FCM cleanup errors
  }
}

export async function dispatchNotificationApi(
  idToken: string,
  payload: Record<string, unknown>
): Promise<void> {
  const resp = await fetch('/api/notifications/dispatch', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) {
    const errBody = await resp.json().catch(() => ({}));
    throw new Error(
      (errBody as { error?: string }).error || `Dispatch failed (${resp.status})`
    );
  }
}
