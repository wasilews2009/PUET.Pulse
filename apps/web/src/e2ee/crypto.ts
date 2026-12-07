import type { PulseCrypto as PulseCryptoType } from '@puet/e2ee';
import { api, API_BASE } from '../api/client';

/**
 * This browser's E2EE device. vodozemac (via the official matrix-sdk-crypto
 * WebAssembly build) is loaded lazily, only when the user opens an encrypted
 * chat, and keeps its private keys in IndexedDB. The server only ever sees
 * public keys, signatures and ciphertext (CLAUDE.md §1.2).
 */
let current: { userId: string; crypto: Promise<PulseCryptoType> } | null = null;
/** Devices of the pseudonyms this person writes anonymous appeals as (one per appeal). */
const personas = new Map<string, Promise<PulseCryptoType>>();

/** The request header that makes the API act as one of this person's pseudonyms. */
export const personaHeaders = (pseudonymId: string | null): Record<string, string> => (pseudonymId ? { 'x-pulse-persona': pseudonymId } : {});

const deviceKey = (userId: string) => `pulse.e2ee.device.${userId}`;
const storeKey = (userId: string) => `pulse.e2ee.store.${userId}`;

function randomSecret(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b));
}

function deviceLabel(): string {
  const ua = navigator.userAgent;
  const browser = /Firefox\//.test(ua) ? 'Firefox' : /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return `PUET.Pulse Web · ${browser}`;
}

const storeName = (userId: string) => `pulse-e2ee-${userId}`;

/**
 * The local store cannot be used with the registered device: it belongs to an
 * older device id (the account in IndexedDB differs), or it was wiped while the
 * device id stayed, so the server refuses new identity keys for that id.
 */
export const isUnusableStore = (e: unknown): boolean =>
  e instanceof Error && /doesn't match the account|Device keys cannot change|keys\/upload failed with 400/.test(e.message);

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve) => {
    const r = indexedDB.deleteDatabase(name);
    r.onsuccess = r.onerror = r.onblocked = () => resolve();
  });
}

/**
 * Forgets this browser's E2EE device: retires it on the server, deletes its
 * IndexedDB store and local ids. The next start registers a new device, which
 * then restores history from the key backup. Keys held only by the old store are lost.
 */
async function forgetDevice(userId: string, persona: string | null): Promise<void> {
  const headers = personaHeaders(persona);
  const old = localStorage.getItem(deviceKey(userId));
  if (old) await api(`/e2ee/devices/${encodeURIComponent(old)}`, { method: 'DELETE', headers }).catch(() => undefined);
  for (const suffix of ['::matrix-sdk-crypto', '::matrix-sdk-crypto-meta']) await deleteDatabase(`${storeName(userId)}${suffix}`);
  localStorage.removeItem(deviceKey(userId));
  localStorage.removeItem(storeKey(userId));
}

async function create(userId: string, persona: string | null = null, retried = false): Promise<PulseCryptoType> {
  try {
    return await start(userId, persona);
  } catch (e) {
    if (retried || !isUnusableStore(e)) throw e;
    // The old store is unreadable for this device anyway: start over with a new device.
    await forgetDevice(userId, persona);
    return create(userId, persona, true);
  }
}

/** Manual "reset encryption on this device" from the settings. */
export async function resetCrypto(userId: string): Promise<void> {
  const p = current?.userId === userId ? current.crypto : null;
  current = null;
  if (p) await p.then((c) => c.close()).catch(() => undefined);
  await forgetDevice(userId, null);
}

async function start(userId: string, persona: string | null): Promise<PulseCryptoType> {
  const { PulseCrypto, HttpTransport } = await import('@puet/e2ee');
  const headers = personaHeaders(persona);
  const who = await api<{ userId: string }>('/e2ee/whoami', { headers });
  const serverName = who.userId.split(':').slice(1).join(':');

  let deviceId = localStorage.getItem(deviceKey(userId));
  if (deviceId) {
    const devices = await api<{ id: string }[]>('/e2ee/devices', { headers });
    if (!devices.some((d) => d.id === deviceId)) deviceId = null;
  }
  if (!deviceId) {
    // A pseudonym's device carries a generic label: nothing that hints at the person.
    const label = persona ? 'PUET.Pulse' : deviceLabel();
    deviceId = (await api<{ deviceId: string }>('/e2ee/devices', { method: 'POST', body: { label }, headers })).deviceId;
    localStorage.setItem(deviceKey(userId), deviceId);
  }
  // Random per-device secret that encrypts the IndexedDB store at rest.
  let storePassphrase = localStorage.getItem(storeKey(userId));
  if (!storePassphrase) {
    storePassphrase = randomSecret();
    localStorage.setItem(storeKey(userId), storePassphrase);
  }
  return PulseCrypto.create({
    userId,
    serverName,
    deviceId,
    transport: new HttpTransport(API_BASE, deviceId, undefined, () => headers),
    storeName: storeName(userId),
    storePassphrase,
  });
}

export function getCrypto(userId: string): Promise<PulseCryptoType> {
  if (current?.userId !== userId) {
    const p = create(userId);
    current = { userId, crypto: p };
    p.catch(() => {
      if (current?.crypto === p) current = null;
    });
  }
  return current.crypto;
}

/** The E2EE device of a pseudonym (anonymous appeal), kept apart from the person's own device. */
export function getPersonaCrypto(pseudonymId: string): Promise<PulseCryptoType> {
  let p = personas.get(pseudonymId);
  if (!p) {
    p = create(pseudonymId, pseudonymId);
    personas.set(pseudonymId, p);
    p.catch(() => personas.delete(pseudonymId));
  }
  return p;
}

/** Started pseudonym devices, to sync when the server signals new to-device messages. */
export const startedPersonas = () => [...personas.values()];

export const cryptoStarted = (userId: string) => current?.userId === userId;

export function currentDeviceId(userId: string): string | null {
  try {
    return localStorage.getItem(deviceKey(userId));
  } catch {
    return null;
  }
}
