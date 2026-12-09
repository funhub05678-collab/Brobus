import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import express, { type NextFunction, type Request, type Response } from 'express';
import type * as WebPushType from 'web-push';

const require = createRequire(import.meta.url);
const webpush = require('web-push') as typeof WebPushType;
import { cert, getApps, initializeApp, type App as AdminApp } from 'firebase-admin/app';
import { getAuth, type Auth as AdminAuth } from 'firebase-admin/auth';
import {
  FieldValue,
  getFirestore,
  type Firestore as AdminFirestore,
} from 'firebase-admin/firestore';
import { getMessaging, type Messaging as AdminMessaging } from 'firebase-admin/messaging';

interface FirebaseAppletConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId: string;
  storageBucket: string;
  messagingSenderId: string;
}

interface VerifiedCaller {
  uid: string;
  email: string;
  username: 'admin' | 'user';
  role: 'admin' | 'user';
  idToken: string;
}

interface AuthedRequest extends Request {
  caller?: VerifiedCaller;
}

type TriggerKey =
  | 'new_transaction'
  | 'sale_recorded'
  | 'purchase_recorded'
  | 'payment_recorded'
  | 'expense_recorded'
  | 'new_inventory_item'
  | 'low_stock_alert'
  | 'user_registered'
  | 'budget_updated';

type EventType = TriggerKey | 'custom_broadcast' | 'test_notification';

interface PushSubscriptionDoc {
  id: string;
  workspaceId: 'primary_ledger';
  userId: string;
  username: 'admin' | 'user';
  role: 'admin' | 'user';
  deviceLabel: string;
  platform: string;
  provider: 'fcm' | 'webpush' | 'dual';
  fcmToken: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  active: boolean;
}

interface UserProfileDoc {
  uid: string;
  username: 'admin' | 'user';
  displayName: string;
  role: 'admin' | 'user';
  status: 'active';
}

interface NotificationSettingsDoc {
  workspaceId: 'primary_ledger';
  enabled: boolean;
  soundEnabled: boolean;
  triggers: Record<TriggerKey, boolean>;
  templates: Record<TriggerKey, { titleTemplate: string; messageTemplate: string }>;
}

interface UserNotificationPrefsDoc {
  userId: string;
  workspaceId: 'primary_ledger';
  pushEnabled: boolean;
  soundEnabled: boolean;
}

interface DispatchRequestBody {
  eventId?: string;
  eventType?: EventType;
  relatedRecordId?: string;
  relatedTransactionId?: string;
  link?: string;
  variables?: Record<string, string>;
  fallbackTitle?: string;
  fallbackMessage?: string;
  audience?: 'all' | 'admins' | 'users' | 'specific_user';
  targetUserId?: string;
}

const PORT = Number(process.env.PORT || 3000);
const WORKSPACE_ID = 'primary_ledger' as const;
const ALLOWED_EMAILS: Record<string, { username: 'admin' | 'user'; role: 'admin' | 'user' }> = {
  'admin@ledgerflow.local': { username: 'admin', role: 'admin' },
  'user@ledgerflow.local': { username: 'user', role: 'user' },
};

const DEFAULT_SETTINGS: NotificationSettingsDoc = {
  workspaceId: WORKSPACE_ID,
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
      messageTemplate: 'User account "{actor}" initialized access on {date}.',
    },
    budget_updated: {
      titleTemplate: 'Budget Allocation Rules Updated',
      messageTemplate:
        'Net income allocation settings updated by {actor} on {date}. Click to review.',
    },
  },
};

function loadFirebaseConfig(): FirebaseAppletConfig {
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  const raw = fs.readFileSync(configPath, 'utf8');
  return JSON.parse(raw) as FirebaseAppletConfig;
}

const firebaseConfig = loadFirebaseConfig();
const FIRESTORE_REST_BASE = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents`;

let adminApp: AdminApp | null = null;
let adminAuth: AdminAuth | null = null;
let adminDb: AdminFirestore | null = null;
let adminMessaging: AdminMessaging | null = null;
let adminHasExplicitCredentials = false;
let adminDbVerified: boolean | null = null;

function initFirebaseAdmin(): void {
  try {
    if (getApps().length > 0) {
      adminApp = getApps()[0];
    } else {
      const saRaw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
      if (saRaw) {
        const decoded = saRaw.startsWith('{')
          ? saRaw
          : Buffer.from(saRaw, 'base64').toString('utf8');
        const serviceAccount = JSON.parse(decoded);
        adminApp = initializeApp({
          credential: cert(serviceAccount),
          projectId: firebaseConfig.projectId,
        });
        adminHasExplicitCredentials = true;
      } else {
        adminApp = initializeApp({
          projectId: firebaseConfig.projectId,
        });
      }
    }
    adminAuth = getAuth(adminApp);
    adminDb = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);
    adminMessaging = getMessaging(adminApp);
  } catch (err) {
    console.warn('Firebase Admin SDK initialization deferred:', err instanceof Error ? err.message : err);
  }
}

initFirebaseAdmin();

// --- Google SecureToken X.509 Certificate Verifier (works even without service account key) ---
let cachedCerts: Record<string, string> = {};
let certsExpiresAt = 0;

async function fetchGooglePublicCerts(): Promise<Record<string, string>> {
  if (Date.now() < certsExpiresAt && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }
  const resp = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com'
  );
  if (!resp.ok) {
    throw new Error(`Failed to fetch Firebase Auth public certificates (${resp.status})`);
  }
  const cc = resp.headers.get('cache-control') || '';
  const maxAgeMatch = /max-age=(\d+)/i.exec(cc);
  const ttlSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  cachedCerts = (await resp.json()) as Record<string, string>;
  certsExpiresAt = Date.now() + Math.max(60, ttlSec) * 1000;
  return cachedCerts;
}

function decodeBase64UrlJson<T>(segment: string): T {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');
  return JSON.parse(Buffer.from(padded, 'base64').toString('utf8')) as T;
}

async function verifyFirebaseIdToken(idToken: string): Promise<{ uid: string; email: string }> {
  // Prefer Admin SDK verifyIdToken if available
  if (adminAuth) {
    try {
      const decoded = await adminAuth.verifyIdToken(idToken);
      const email = String(decoded.email || '').trim().toLowerCase();
      if (!decoded.uid || !email) {
        throw new Error('Token missing UID or email.');
      }
      return { uid: decoded.uid, email };
    } catch (adminErr) {
      const msg = adminErr instanceof Error ? adminErr.message : String(adminErr);
      if (msg.includes('expired') || msg.includes('revoked') || msg.includes('signature')) {
        throw adminErr;
      }
      // Fall through to pure X.509 JWKS verification if Admin SDK threw environment error
    }
  }

  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token.');
  }

  const header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(parts[0]);
  const payload = decodeBase64UrlJson<{
    iss?: string;
    aud?: string;
    exp?: number;
    iat?: number;
    sub?: string;
    email?: string;
  }>(parts[1]);

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Invalid token algorithm or key ID.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= nowSec) {
    throw new Error('Firebase ID token expired.');
  }
  if (!payload.iat || payload.iat > nowSec + 300) {
    throw new Error('Invalid token issued-at timestamp.');
  }
  if (payload.aud !== firebaseConfig.projectId) {
    throw new Error('Token audience mismatch.');
  }
  if (payload.iss !== `https://securetoken.google.com/${firebaseConfig.projectId}`) {
    throw new Error('Token issuer mismatch.');
  }
  if (!payload.sub || !payload.email) {
    throw new Error('Token subject or email missing.');
  }

  const certs = await fetchGooglePublicCerts();
  const certPem = certs[header.kid];
  if (!certPem) {
    throw new Error('Signing certificate not found for token.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${parts[0]}.${parts[1]}`);
  verifier.end();

  const sigNorm = parts[2].replace(/-/g, '+').replace(/_/g, '/');
  const sigPad = sigNorm.padEnd(sigNorm.length + ((4 - (sigNorm.length % 4)) % 4), '=');
  const valid = verifier.verify(certPem, Buffer.from(sigPad, 'base64'));
  if (!valid) {
    throw new Error('Invalid Firebase ID token signature.');
  }

  return {
    uid: payload.sub,
    email: String(payload.email).trim().toLowerCase(),
  };
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing Authorization Bearer token.' });
    return;
  }
  const idToken = authHeader.slice(7).trim();
  if (!idToken) {
    res.status(401).json({ error: 'Empty Bearer token.' });
    return;
  }

  try {
    const verified = await verifyFirebaseIdToken(idToken);
    const meta = ALLOWED_EMAILS[verified.email];
    if (!meta) {
      res.status(403).json({ error: 'Account is not authorized for this workspace.' });
      return;
    }
    req.caller = {
      uid: verified.uid,
      email: verified.email,
      username: meta.username,
      role: meta.role,
      idToken,
    };
    next();
  } catch (err) {
    res.status(401).json({
      error: err instanceof Error ? err.message : 'Unauthorized caller token.',
    });
  }
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.caller || req.caller.role !== 'admin') {
    res.status(403).json({ error: 'Administrator privileges required.' });
    return;
  }
  next();
}

// --- Firestore Value Encoding/Decoding for REST Fallback ---
function toFirestoreValue(val: unknown): Record<string, unknown> {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (val instanceof Date) return { timestampValue: val.toISOString() };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => toFirestoreValue(item)) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function fromFirestoreValue(v: Record<string, unknown>): unknown {
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('timestampValue' in v) return v.timestampValue;
  if ('nullValue' in v) return null;
  if ('arrayValue' in v) {
    const arr = (v.arrayValue as { values?: Record<string, unknown>[] })?.values || [];
    return arr.map((item) => fromFirestoreValue(item));
  }
  if ('mapValue' in v) {
    const fields = (v.mapValue as { fields?: Record<string, Record<string, unknown>> })?.fields || {};
    const out: Record<string, unknown> = {};
    for (const [k, fv] of Object.entries(fields)) {
      out[k] = fromFirestoreValue(fv);
    }
    return out;
  }
  return null;
}

function decodeFirestoreDoc<T>(docJson: { fields?: Record<string, Record<string, unknown>> }): T {
  const out: Record<string, unknown> = {};
  const fields = docJson.fields || {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = fromFirestoreValue(v);
  }
  return out as T;
}

async function canUseAdminDb(): Promise<boolean> {
  if (!adminDb) return false;
  if (adminDbVerified !== null) return adminDbVerified;
  if (!adminHasExplicitCredentials && process.env.K_SERVICE === undefined) {
    // Running locally without explicit service account or Cloud Run runtime
    try {
      await adminDb.collection('notification_settings').doc('default').get();
      adminDbVerified = true;
    } catch {
      adminDbVerified = false;
    }
    return adminDbVerified;
  }
  try {
    await adminDb.collection('notification_settings').doc('default').get();
    adminDbVerified = true;
  } catch {
    adminDbVerified = false;
  }
  return adminDbVerified;
}

// --- Hybrid Server Firestore Access (Admin SDK primary, Verified REST fallback) ---
async function dbGetDoc<T>(
  collectionName: string,
  docId: string,
  callerToken: string
): Promise<T | null> {
  if (await canUseAdminDb()) {
    const snap = await adminDb!.collection(collectionName).doc(docId).get();
    return snap.exists ? (snap.data() as T) : null;
  }
  const resp = await fetch(`${FIRESTORE_REST_BASE}/${collectionName}/${docId}`, {
    headers: { Authorization: `Bearer ${callerToken}` },
  });
  if (resp.status === 404) return null;
  if (!resp.ok) {
    throw new Error(`Firestore GET ${collectionName}/${docId} failed (${resp.status})`);
  }
  const json = (await resp.json()) as { fields?: Record<string, Record<string, unknown>> };
  return decodeFirestoreDoc<T>(json);
}

async function dbQueryCollection<T>(
  collectionName: string,
  filters: { field: string; value: unknown }[],
  callerToken: string
): Promise<T[]> {
  if (await canUseAdminDb()) {
    let q: FirebaseFirestore.Query = adminDb!.collection(collectionName);
    for (const f of filters) {
      q = q.where(f.field, '==', f.value);
    }
    const snap = await q.get();
    return snap.docs.map((d) => d.data() as T);
  }

  const structuredFilters = filters.map((f) => ({
    fieldFilter: {
      field: { fieldPath: f.field },
      op: 'EQUAL',
      value: toFirestoreValue(f.value),
    },
  }));

  const whereClause =
    structuredFilters.length === 1
      ? structuredFilters[0]
      : structuredFilters.length > 1
        ? { compositeFilter: { op: 'AND', filters: structuredFilters } }
        : undefined;

  const resp = await fetch(`${FIRESTORE_REST_BASE}:runQuery`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${callerToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: collectionName }],
        ...(whereClause ? { where: whereClause } : {}),
      },
    }),
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`Firestore runQuery ${collectionName} failed (${resp.status}): ${text}`);
  }
  const rows = (await resp.json()) as Array<{
    document?: { fields?: Record<string, Record<string, unknown>> };
  }>;
  return rows
    .filter((r) => Boolean(r.document))
    .map((r) => decodeFirestoreDoc<T>(r.document!));
}

async function dbSetDocWithServerTimestamps(
  collectionName: string,
  docId: string,
  data: Record<string, unknown>,
  timestampFields: string[],
  callerToken: string
): Promise<void> {
  if (await canUseAdminDb()) {
    const payload: Record<string, unknown> = { ...data };
    for (const tf of timestampFields) {
      payload[tf] = FieldValue.serverTimestamp();
    }
    await adminDb!.collection(collectionName).doc(docId).set(payload);
    return;
  }

  const fields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (!timestampFields.includes(k)) {
      fields[k] = toFirestoreValue(v);
    }
  }

  const fieldTransforms = timestampFields.map((tf) => ({
    fieldPath: tf,
    setToServerValue: 'REQUEST_TIME',
  }));

  const resp = await fetch(`${FIRESTORE_REST_BASE}:commit`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${callerToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: `projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents/${collectionName}/${docId}`,
            fields,
          },
          updateTransforms: fieldTransforms,
        },
      ],
    }),
  });

  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`Firestore commit ${collectionName}/${docId} failed (${resp.status}): ${text}`);
  }
}

async function dbPatchDocWithUpdatedAt(
  collectionName: string,
  docId: string,
  updates: Record<string, unknown>,
  callerToken: string
): Promise<void> {
  if (await canUseAdminDb()) {
    await adminDb!
      .collection(collectionName)
      .doc(docId)
      .update({
        ...updates,
        updatedAt: FieldValue.serverTimestamp(),
      });
    return;
  }

  const fields: Record<string, unknown> = {};
  const fieldPaths: string[] = [];
  for (const [k, v] of Object.entries(updates)) {
    fields[k] = toFirestoreValue(v);
    fieldPaths.push(k);
  }

  const resp = await fetch(`${FIRESTORE_REST_BASE}:commit`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${callerToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: `projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents/${collectionName}/${docId}`,
            fields,
          },
          updateMask: { fieldPaths },
          updateTransforms: [
            {
              fieldPath: 'updatedAt',
              setToServerValue: 'REQUEST_TIME',
            },
          ],
        },
      ],
    }),
  });

  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`Firestore patch ${collectionName}/${docId} failed (${resp.status}): ${text}`);
  }
}

// --- VAPID Key Management ---
let activeVapidKeys: {
  publicKey: string;
  privateKey: string;
  subject: string;
  source: 'env' | 'firestore_secret' | 'ephemeral';
} | null = null;

async function ensureVapidKeys() {
  if (activeVapidKeys) return activeVapidKeys;

  const envPub = process.env.VAPID_PUBLIC_KEY?.trim() || '';
  const envPriv = process.env.VAPID_PRIVATE_KEY?.trim() || '';
  const envSubject = process.env.VAPID_SUBJECT?.trim() || 'mailto:alerts@trendlinewholesale.local';

  if (envPub && envPriv) {
    webpush.setVapidDetails(envSubject, envPub, envPriv);
    activeVapidKeys = {
      publicKey: envPub,
      privateKey: envPriv,
      subject: envSubject,
      source: 'env',
    };
    return activeVapidKeys;
  }

  if (await canUseAdminDb()) {
    try {
      const secretDoc = await adminDb!.collection('system_secrets').doc('webpush_vapid').get();
      if (secretDoc.exists) {
        const d = secretDoc.data() as { publicKey: string; privateKey: string; subject?: string };
        if (d.publicKey && d.privateKey) {
          const subject = d.subject || envSubject;
          webpush.setVapidDetails(subject, d.publicKey, d.privateKey);
          activeVapidKeys = {
            publicKey: d.publicKey,
            privateKey: d.privateKey,
            subject,
            source: 'firestore_secret',
          };
          return activeVapidKeys;
        }
      }
      const generated = webpush.generateVAPIDKeys();
      await adminDb!.collection('system_secrets').doc('webpush_vapid').set({
        publicKey: generated.publicKey,
        privateKey: generated.privateKey,
        subject: envSubject,
        createdAt: FieldValue.serverTimestamp(),
      });
      webpush.setVapidDetails(envSubject, generated.publicKey, generated.privateKey);
      activeVapidKeys = {
        publicKey: generated.publicKey,
        privateKey: generated.privateKey,
        subject: envSubject,
        source: 'firestore_secret',
      };
      return activeVapidKeys;
    } catch {
      // Fall through to in-memory keypair if Admin SDK write isn't permitted
    }
  }

  const generated = webpush.generateVAPIDKeys();
  webpush.setVapidDetails(envSubject, generated.publicKey, generated.privateKey);
  activeVapidKeys = {
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
    subject: envSubject,
    source: 'ephemeral',
  };
  return activeVapidKeys;
}

// --- Template Rendering & Retry Utilities ---
function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  return cleaned || `id_${Date.now()}`;
}

function interpolateTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, key: string) => {
    return vars[key] !== undefined ? vars[key] : '';
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPermanentTokenError(errMsg: string, statusCode?: number): boolean {
  if (statusCode === 404 || statusCode === 410) return true;
  const lower = errMsg.toLowerCase();
  return (
    lower.includes('registration-token-not-registered') ||
    lower.includes('invalid-registration-token') ||
    lower.includes('unregistered') ||
    lower.includes('notregistered') ||
    lower.includes('expired')
  );
}

function isRetryableError(errMsg: string, statusCode?: number): boolean {
  if (statusCode === 429 || (statusCode !== undefined && statusCode >= 500)) return true;
  const lower = errMsg.toLowerCase();
  return (
    lower.includes('etimedout') ||
    lower.includes('econnreset') ||
    lower.includes('enotfound') ||
    lower.includes('network') ||
    lower.includes('internal') ||
    lower.includes('unavailable')
  );
}

interface PushSendPayload {
  eventId: string;
  notificationId: string;
  title: string;
  message: string;
  notificationType: string;
  relatedTransactionId: string;
  relatedRecordId: string;
  link: string;
  createdAtIso: string;
  soundEnabled: boolean;
}

async function sendToDeviceWithRetry(
  sub: PushSubscriptionDoc,
  payload: PushSendPayload,
  vapidKeysReady: boolean
): Promise<{
  ok: boolean;
  provider: 'fcm' | 'webpush' | 'system';
  attemptCount: number;
  expired: boolean;
  errorMessage: string;
}> {
  const canUseFcm = Boolean(sub.fcmToken && adminMessaging && (adminHasExplicitCredentials || adminDbVerified));
  const canUseWebPush = Boolean(sub.endpoint && sub.p256dh && sub.auth && vapidKeysReady);

  if (!canUseFcm && !canUseWebPush) {
    return {
      ok: false,
      provider: 'system',
      attemptCount: 0,
      expired: false,
      errorMessage: 'No active push transport available for this subscription.',
    };
  }

  const maxAttempts = 3;
  let lastError = '';
  let expired = false;
  const provider: 'fcm' | 'webpush' = canUseFcm ? 'fcm' : 'webpush';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      if (provider === 'fcm' && adminMessaging) {
        // Send data-only high-priority payload so Service Worker has unified control over sound, tag dedupe & click deep-link
        await adminMessaging.send({
          token: sub.fcmToken,
          data: {
            eventId: payload.eventId,
            notificationId: payload.notificationId,
            title: payload.title,
            message: payload.message,
            notificationType: payload.notificationType,
            relatedTransactionId: payload.relatedTransactionId,
            relatedRecordId: payload.relatedRecordId,
            link: payload.link,
            createdAtIso: payload.createdAtIso,
            soundUrl: payload.soundEnabled ? '/sounds/notify.wav' : '',
          },
          android: {
            priority: 'high',
            ttl: 86400 * 1000,
          },
          webpush: {
            headers: {
              Urgency: 'high',
              TTL: '86400',
            },
            fcmOptions: {
              link: payload.link,
            },
          },
        });
      } else {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: {
              p256dh: sub.p256dh,
              auth: sub.auth,
            },
          },
          JSON.stringify({
            eventId: payload.eventId,
            notificationId: payload.notificationId,
            title: payload.title,
            message: payload.message,
            notificationType: payload.notificationType,
            relatedTransactionId: payload.relatedTransactionId,
            relatedRecordId: payload.relatedRecordId,
            link: payload.link,
            createdAtIso: payload.createdAtIso,
            soundUrl: payload.soundEnabled ? '/sounds/notify.wav' : '',
          }),
          {
            TTL: 86400,
            urgency: 'high',
            topic: payload.eventId.slice(0, 32),
          }
        );
      }

      return {
        ok: true,
        provider,
        attemptCount: attempt,
        expired: false,
        errorMessage: '',
      };
    } catch (err: unknown) {
      const statusCode = (err as { statusCode?: number })?.statusCode;
      const code = (err as { code?: string })?.code || '';
      const msg = err instanceof Error ? err.message : String(err);
      lastError = `${code ? `[${code}] ` : ''}${msg}`.slice(0, 480);

      if (isPermanentTokenError(lastError, statusCode)) {
        expired = true;
        return {
          ok: false,
          provider,
          attemptCount: attempt,
          expired: true,
          errorMessage: lastError,
        };
      }

      if (attempt < maxAttempts && isRetryableError(lastError, statusCode)) {
        await sleep(attempt * 350);
        continue;
      }
      return {
        ok: false,
        provider,
        attemptCount: attempt,
        expired: false,
        errorMessage: lastError,
      };
    }
  }

  return {
    ok: false,
    provider,
    attemptCount: maxAttempts,
    expired,
    errorMessage: lastError,
  };
}

// --- Core Notification Dispatch Pipeline ---
async function executeNotificationDispatch(
  caller: VerifiedCaller,
  body: DispatchRequestBody
) {
  const eventType: EventType = body.eventType || 'new_transaction';
  const eventId = sanitizeId(body.eventId || `ev_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`);
  const isManualOrTest = eventType === 'custom_broadcast' || eventType === 'test_notification';

  // 1. Idempotency check (duplicate prevention)
  try {
    const existingEvent = await dbGetDoc('notification_events', eventId, caller.idToken);
    if (existingEvent) {
      return {
        status: 'duplicate_skipped',
        eventId,
        sentCount: 0,
        failedCount: 0,
        notificationsCreated: 0,
      };
    }
  } catch {
    // Proceed cleanly; write check below still records event
  }

  // 2. Load admin-configured notification settings
  let settings: NotificationSettingsDoc = DEFAULT_SETTINGS;
  try {
    const loaded = await dbGetDoc<NotificationSettingsDoc>(
      'notification_settings',
      'default',
      caller.idToken
    );
    if (loaded) {
      settings = {
        ...DEFAULT_SETTINGS,
        ...loaded,
        triggers: { ...DEFAULT_SETTINGS.triggers, ...(loaded.triggers || {}) },
        templates: { ...DEFAULT_SETTINGS.templates, ...(loaded.templates || {}) },
      };
    }
  } catch {
    // Use DEFAULT_SETTINGS if document doesn't exist yet
  }

  if (!isManualOrTest) {
    if (!settings.enabled) {
      return {
        status: 'disabled_globally',
        eventId,
        sentCount: 0,
        failedCount: 0,
        notificationsCreated: 0,
      };
    }
    const triggerEnabled = settings.triggers[eventType as TriggerKey];
    if (triggerEnabled === false) {
      return {
        status: 'disabled_by_trigger',
        eventId,
        sentCount: 0,
        failedCount: 0,
        notificationsCreated: 0,
      };
    }
  }

  // Record idempotency lock before fan-out
  try {
    await dbSetDocWithServerTimestamps(
      'notification_events',
      eventId,
      {
        eventId,
        workspaceId: WORKSPACE_ID,
        notificationType: eventType,
        triggeredByUid: caller.uid,
      },
      ['createdAt'],
      caller.idToken
    );
  } catch (err) {
    console.warn('Idempotency registry note:', err instanceof Error ? err.message : err);
  }

  // 3. Render Title & Message from configurable templates
  const nowIso = new Date().toISOString();
  const vars: Record<string, string> = {
    title: 'Ledger Entry',
    amount: '',
    category: 'General',
    date: nowIso.slice(0, 10),
    time: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }),
    actor: caller.username,
    sku: '',
    typeLabel: 'Activity',
    ...(body.variables || {}),
  };

  let finalTitle = (body.fallbackTitle || 'Ledger Book Update').trim().slice(0, 160);
  let finalMessage = (body.fallbackMessage || 'New activity recorded in Ledger Book.').trim().slice(0, 600);

  if (!isManualOrTest) {
    const tpl = settings.templates[eventType as TriggerKey];
    if (tpl) {
      const renderedTitle = interpolateTemplate(tpl.titleTemplate, vars).trim();
      const renderedMsg = interpolateTemplate(tpl.messageTemplate, vars).trim();
      if (renderedTitle) finalTitle = renderedTitle.slice(0, 160);
      if (renderedMsg) finalMessage = renderedMsg.slice(0, 600);
    }
  }

  const link = (body.link || '/?tab=notifications').slice(0, 256);
  const relatedRecordId = (body.relatedRecordId || '').slice(0, 128);
  const relatedTransactionId = (body.relatedTransactionId || '').slice(0, 128);

  // 4. Resolve active recipients (Admin + Users)
  let users: UserProfileDoc[] = [];
  try {
    users = await dbQueryCollection<UserProfileDoc>(
      'users',
      [{ field: 'status', value: 'active' }],
      caller.idToken
    );
  } catch {
    // Fallback to caller if non-admin caller cannot list all users (e.g. REST mode without adminDb)
    users = [
      {
        uid: caller.uid,
        username: caller.username,
        displayName: caller.username,
        role: caller.role,
        status: 'active',
      },
    ];
  }

  const audience = body.audience || 'all';
  const targetUsers = users.filter((u) => {
    if (audience === 'admins') return u.role === 'admin';
    if (audience === 'users') return u.role === 'user';
    if (audience === 'specific_user') return u.uid === body.targetUserId;
    return true;
  });

  // Ensure caller is included if audience allows
  if (
    targetUsers.length === 0 &&
    (audience === 'all' ||
      (audience === 'admins' && caller.role === 'admin') ||
      (audience === 'users' && caller.role === 'user'))
  ) {
    targetUsers.push({
      uid: caller.uid,
      username: caller.username,
      displayName: caller.username,
      role: caller.role,
      status: 'active',
    });
  }

  // 5. Load user notification prefs and active subscriptions
  const prefsByUser = new Map<string, UserNotificationPrefsDoc>();
  try {
    const allPrefs = await dbQueryCollection<UserNotificationPrefsDoc>(
      'user_notification_prefs',
      [{ field: 'workspaceId', value: WORKSPACE_ID }],
      caller.idToken
    );
    for (const p of allPrefs) {
      prefsByUser.set(p.userId, p);
    }
  } catch {
    // Default to enabled when prefs missing or restricted
  }

  let allSubs: PushSubscriptionDoc[] = [];
  try {
    allSubs = await dbQueryCollection<PushSubscriptionDoc>(
      'push_subscriptions',
      [
        { field: 'workspaceId', value: WORKSPACE_ID },
        { field: 'active', value: true },
      ],
      caller.idToken
    );
  } catch {
    // Fallback: query caller's own subscriptions
    try {
      allSubs = await dbQueryCollection<PushSubscriptionDoc>(
        'push_subscriptions',
        [{ field: 'userId', value: caller.uid }],
        caller.idToken
      );
      allSubs = allSubs.filter((s) => s.active);
    } catch {
      allSubs = [];
    }
  }

  const vapidKeys = await ensureVapidKeys();
  const vapidReady = Boolean(vapidKeys?.publicKey && vapidKeys?.privateKey);

  let totalDelivered = 0;
  let totalFailed = 0;
  let totalExpiredRemoved = 0;
  let notificationsCreated = 0;

  // 6. Fan out per recipient independently
  for (const recipient of targetUsers) {
    const notifId = sanitizeId(`notif_${eventId}_${recipient.uid.slice(0, 12)}`);
    const userPrefs = prefsByUser.get(recipient.uid);
    const userMuted = userPrefs ? !userPrefs.pushEnabled : false;
    const recipientSound =
      settings.soundEnabled && (userPrefs ? userPrefs.soundEnabled : true);

    const recipientSubs = allSubs.filter((s) => s.userId === recipient.uid && s.active);

    let deliveredCount = 0;
    let failedCount = 0;

    if (!userMuted && recipientSubs.length > 0) {
      const results = await Promise.all(
        recipientSubs.map(async (sub) => {
          const outcome = await sendToDeviceWithRetry(
            sub,
            {
              eventId,
              notificationId: notifId,
              title: finalTitle,
              message: finalMessage,
              notificationType: eventType,
              relatedTransactionId,
              relatedRecordId,
              link,
              createdAtIso: nowIso,
              soundEnabled: recipientSound,
            },
            vapidReady
          );

          if (outcome.ok) {
            deliveredCount += 1;
          } else {
            failedCount += 1;
          }

          if (outcome.expired) {
            totalExpiredRemoved += 1;
            try {
              await dbPatchDocWithUpdatedAt(
                'push_subscriptions',
                sub.id,
                { active: false },
                caller.idToken
              );
            } catch {
              // Ignore cleanup failure
            }
          }

          // Record audit log entry
          const logId = sanitizeId(
            `log_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`
          );
          try {
            await dbSetDocWithServerTimestamps(
              'notification_logs',
              logId,
              {
                id: logId,
                workspaceId: WORKSPACE_ID,
                eventId,
                notificationId: notifId,
                subscriptionId: sub.id,
                recipientUserId: recipient.uid,
                provider: outcome.provider,
                status: outcome.ok
                  ? 'delivered'
                  : outcome.expired
                    ? 'expired_removed'
                    : 'failed',
                attemptCount: outcome.attemptCount,
                errorMessage: outcome.errorMessage,
                createdAtIso: nowIso,
              },
              ['createdAt'],
              caller.idToken
            );
          } catch {
            // Non-fatal
          }

          return outcome;
        })
      );
      void results;
    }

    totalDelivered += deliveredCount;
    totalFailed += failedCount;

    const deliveryStatus = userMuted
      ? 'muted'
      : recipientSubs.length === 0
        ? 'no_devices'
        : deliveredCount > 0 && failedCount === 0
          ? 'delivered'
          : deliveredCount > 0
            ? 'partial'
            : 'failed';

    try {
      await dbSetDocWithServerTimestamps(
        'notifications',
        notifId,
        {
          id: notifId,
          eventId,
          workspaceId: WORKSPACE_ID,
          recipientUserId: recipient.uid,
          recipientRole: recipient.role,
          title: finalTitle,
          message: finalMessage,
          notificationType: eventType,
          relatedRecordId,
          relatedTransactionId,
          link,
          actorUsername: caller.username,
          isRead: false,
          deliveryStatus,
          deliveredCount,
          failedCount,
          createdAtIso: nowIso,
        },
        ['createdAt', 'updatedAt'],
        caller.idToken
      );
      notificationsCreated += 1;
    } catch (err) {
      console.warn('Notification inbox save note:', err instanceof Error ? err.message : err);
    }
  }

  return {
    status: 'processed',
    eventId,
    title: finalTitle,
    message: finalMessage,
    notificationsCreated,
    sentCount: totalDelivered,
    failedCount: totalFailed,
    expiredRemovedCount: totalExpiredRemoved,
  };
}

// --- Express App Setup ---
async function startServer() {
  await ensureVapidKeys();

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  // Ensure Service Worker always loads fresh with root scope permission
  app.use((req, res, next) => {
    if (req.path === '/firebase-messaging-sw.js') {
      res.setHeader('Service-Worker-Allowed', '/');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    }
    next();
  });

  // Public Web Push & FCM Client Configuration (NO secrets exposed)
  app.get('/api/push/public-config', async (_req: Request, res: Response) => {
    try {
      const vapid = await ensureVapidKeys();
      const firebaseVapidKey = process.env.VITE_FIREBASE_VAPID_KEY?.trim() || '';
      res.json({
        vapidPublicKey: vapid.publicKey,
        vapidSource: vapid.source,
        firebaseVapidKey,
        fcmConfigured: Boolean(firebaseVapidKey && adminMessaging),
        webPushConfigured: Boolean(vapid.publicKey),
        projectId: firebaseConfig.projectId,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to load push configuration.',
      });
    }
  });

  // Authenticated Server Push Capability & Subscription Status
  app.get('/api/notifications/status', requireAuth, async (req: AuthedRequest, res: Response) => {
    const caller = req.caller!;
    const adminReady = await canUseAdminDb();
    const vapid = await ensureVapidKeys();

    let activeDevicesTotal = 0;
    let adminDevices = 0;
    let userDevices = 0;

    if (caller.role === 'admin') {
      try {
        const subs = await dbQueryCollection<PushSubscriptionDoc>(
          'push_subscriptions',
          [
            { field: 'workspaceId', value: WORKSPACE_ID },
            { field: 'active', value: true },
          ],
          caller.idToken
        );
        activeDevicesTotal = subs.length;
        adminDevices = subs.filter((s) => s.role === 'admin').length;
        userDevices = subs.filter((s) => s.role === 'user').length;
      } catch {
        // Ignore if query unavailable
      }
    }

    res.json({
      adminSdkReady: adminReady,
      fcmReady: Boolean(
        process.env.VITE_FIREBASE_VAPID_KEY?.trim() &&
          adminMessaging &&
          (adminHasExplicitCredentials || adminReady)
      ),
      webPushReady: Boolean(vapid.publicKey && vapid.privateKey),
      vapidSource: vapid.source,
      firestoreMode: adminReady ? 'admin_sdk' : 'verified_rest',
      activeDevicesTotal,
      adminDevices,
      userDevices,
    });
  });

  // Automatic Event Dispatch (called right after Firestore DB writes succeed)
  app.post('/api/notifications/dispatch', requireAuth, async (req: AuthedRequest, res: Response) => {
    const caller = req.caller!;
    const body = (req.body || {}) as DispatchRequestBody;

    // Standard users can only trigger user_registered on their own login
    if (caller.role !== 'admin' && body.eventType !== 'user_registered') {
      res.status(403).json({ error: 'Only administrators can dispatch ledger notifications.' });
      return;
    }

    try {
      const result = await executeNotificationDispatch(caller, body);
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to dispatch notification.',
      });
    }
  });

  // Admin: Send Test Notification
  app.post(
    '/api/notifications/test',
    requireAuth,
    requireAdmin,
    async (req: AuthedRequest, res: Response) => {
      const caller = req.caller!;
      const body = (req.body || {}) as {
        audience?: 'all' | 'admins' | 'users' | 'specific_user';
        targetUserId?: string;
        title?: string;
        message?: string;
      };

      try {
        const result = await executeNotificationDispatch(caller, {
          eventId: `test_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
          eventType: 'test_notification',
          fallbackTitle: body.title?.trim() || 'Test Alert — Ledger Book Push System',
          fallbackMessage:
            body.message?.trim() ||
            `Live push delivery verification sent at ${new Date().toLocaleTimeString('en-US', {
              hour: '2-digit',
              minute: '2-digit',
            })}. Tap to open notifications.`,
          link: '/?tab=notifications',
          audience: body.audience || 'admins',
          targetUserId: body.targetUserId,
        });
        res.json(result);
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Test push failed.',
        });
      }
    }
  );

  // Admin: Send Custom Notification Broadcast or Targeted Alert
  app.post(
    '/api/notifications/custom',
    requireAuth,
    requireAdmin,
    async (req: AuthedRequest, res: Response) => {
      const caller = req.caller!;
      const body = (req.body || {}) as {
        title?: string;
        message?: string;
        link?: string;
        audience?: 'all' | 'admins' | 'users' | 'specific_user';
        targetUserId?: string;
      };

      if (!body.title?.trim() || !body.message?.trim()) {
        res.status(400).json({ error: 'Notification title and message are required.' });
        return;
      }

      try {
        const result = await executeNotificationDispatch(caller, {
          eventId: `custom_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
          eventType: 'custom_broadcast',
          fallbackTitle: body.title.trim(),
          fallbackMessage: body.message.trim(),
          link: body.link?.trim() || '/?tab=notifications',
          audience: body.audience || 'all',
          targetUserId: body.targetUserId,
        });
        res.json(result);
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Custom notification failed.',
        });
      }
    }
  );

  // Self-Test Device Push (for Admin or User to verify their own phone receives sound + banner)
  app.post('/api/notifications/device/ping', requireAuth, async (req: AuthedRequest, res: Response) => {
    const caller = req.caller!;
    const body = (req.body || {}) as { subscriptionId?: string };

    try {
      const vapid = await ensureVapidKeys();
      const vapidReady = Boolean(vapid.publicKey && vapid.privateKey);
      const mySubs = await dbQueryCollection<PushSubscriptionDoc>(
        'push_subscriptions',
        [{ field: 'userId', value: caller.uid }],
        caller.idToken
      );

      const targets = mySubs.filter(
        (s) => s.active && (!body.subscriptionId || s.id === body.subscriptionId)
      );

      if (targets.length === 0) {
        res.status(404).json({
          error: 'No active push subscription found for this device. Click Enable Notifications first.',
        });
        return;
      }

      const nowIso = new Date().toISOString();
      const eventId = sanitizeId(`ping_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`);

      const results = await Promise.all(
        targets.map((sub) =>
          sendToDeviceWithRetry(
            sub,
            {
              eventId,
              notificationId: '',
              title: 'Device Push Verified!',
              message: `Mobile push & sound test for ${sub.deviceLabel} (${caller.username}) succeeded.`,
              notificationType: 'test_notification',
              relatedTransactionId: '',
              relatedRecordId: '',
              link: '/?tab=notifications',
              createdAtIso: nowIso,
              soundEnabled: true,
            },
            vapidReady
          )
        )
      );

      const delivered = results.filter((r) => r.ok).length;
      const failed = results.filter((r) => !r.ok).length;

      res.json({
        delivered,
        failed,
        details: results,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Device verification push failed.',
      });
    }
  });

  // Frontend Hosting (Vite dev middleware or built dist/)
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Ledger Book server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
