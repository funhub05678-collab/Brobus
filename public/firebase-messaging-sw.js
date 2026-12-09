/* eslint-disable no-restricted-globals */
// Unified Service Worker for Web Push (VAPID), Firebase Cloud Messaging, and Offline App Shell

const CACHE_NAME = 'ledger-book-shell-v1';
const SEEN_EVENT_IDS = new Set();

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache.addAll(['/', '/manifest.webmanifest', '/icon.svg', '/pwa-192x192.png', '/sounds/notify.wav']).catch(() => {})
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    Promise.all([
      self.clients.claim(),
      caches.keys().then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      ),
    ])
  );
});

// Network-first fetch strategy for navigation/assets; never intercept /api/*
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) {
    return;
  }

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req).then((cached) => cached || caches.match('/')))
  );
});

function parsePushPayload(event) {
  if (!event.data) {
    return {
      title: 'Ledger Book Update',
      message: 'A new activity has been recorded in Ledger Book.',
      link: '/?tab=notifications',
    };
  }

  try {
    const raw = event.data.json();
    const data = raw.data || raw;
    const notif = raw.notification || {};
    return {
      eventId: data.eventId || raw.messageId || `ev_${Date.now()}`,
      notificationId: data.notificationId || '',
      title: data.title || notif.title || 'Ledger Book Update',
      message: data.message || notif.body || 'New ledger activity recorded.',
      notificationType: data.notificationType || 'general',
      relatedTransactionId: data.relatedTransactionId || '',
      relatedRecordId: data.relatedRecordId || '',
      link: data.link || '/?tab=notifications',
      createdAtIso: data.createdAtIso || new Date().toISOString(),
      soundUrl: data.soundUrl || '/sounds/notify.wav',
    };
  } catch {
    const text = event.data.text();
    return {
      eventId: `ev_${Date.now()}`,
      title: 'Ledger Book Update',
      message: text || 'New ledger activity recorded.',
      link: '/?tab=notifications',
      soundUrl: '/sounds/notify.wav',
    };
  }
}

self.addEventListener('push', (event) => {
  const payload = parsePushPayload(event);
  const dedupeKey = payload.notificationId || payload.eventId;

  if (dedupeKey && SEEN_EVENT_IDS.has(dedupeKey)) {
    return;
  }
  if (dedupeKey) {
    SEEN_EVENT_IDS.add(dedupeKey);
    if (SEEN_EVENT_IDS.size > 200) {
      const oldest = SEEN_EVENT_IDS.values().next().value;
      SEEN_EVENT_IDS.delete(oldest);
    }
  }

  const options = {
    body: payload.message,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: dedupeKey || 'ledger-book-notification',
    renotify: true,
    silent: false,
    vibrate: [220, 100, 220, 100, 260],
    sound: payload.soundUrl || '/sounds/notify.wav',
    timestamp: Date.parse(payload.createdAtIso) || Date.now(),
    data: {
      url: payload.link || '/?tab=notifications',
      notificationId: payload.notificationId || '',
      relatedTransactionId: payload.relatedTransactionId || '',
      relatedRecordId: payload.relatedRecordId || '',
      notificationType: payload.notificationType || 'general',
    },
    actions: [
      {
        action: 'open',
        title: 'View Details',
      },
    ],
  };

  event.waitUntil(
    self.registration.showNotification(payload.title, options)
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const relativeUrl = data.url || '/?tab=notifications';
  const targetUrl = new URL(relativeUrl, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          client.postMessage({
            type: 'NAVIGATE_NOTIFICATION',
            url: relativeUrl,
            notificationId: data.notificationId || '',
            relatedTransactionId: data.relatedTransactionId || '',
            relatedRecordId: data.relatedRecordId || '',
          });
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        client.postMessage({ type: 'PUSH_SUBSCRIPTION_CHANGED' });
      }
    })
  );
});
