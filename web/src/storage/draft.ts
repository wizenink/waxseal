// Work in progress that survives a reload of this tab.
//
// On phones, opening the camera sends the browser to the background, and Android (and
// sometimes iOS) frees memory by killing background tabs. When the user comes back the
// page reloads from scratch, and the front of the card they had just added would be gone.
//
// So while photos are loaded, an encrypted copy sits in IndexedDB. The AES-GCM key lives
// in sessionStorage: it belongs to this tab alone and survives reloads, but not closing
// the tab. The draft is deleted when the session is wiped (finishing, locking the records,
// erasing), and any draft older than DRAFT_TTL_MS is deleted at the next start.

import { open, randomBytes, seal, type Sealed } from './crypto';
import { draftDb } from './idb';

export const DRAFT_TTL_MS = 30 * 60_000;
const SLOT = 'waxseal.draft.v1';

interface Slot {
  id: string;
  key: CryptoKey;
}

interface DraftRecord {
  id: string;
  savedAt: number;
  info: Sealed;
  images: Record<string, Sealed>;
}

export interface Draft<T> {
  info: T;
  images: Record<string, Blob>;
  savedAt: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function b64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}
function unb64(s: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

let slotPromise: Promise<Slot | null> | null = null;

/** This tab's draft id and key. `create`: make them if missing. Null without sessionStorage. */
function slot(create: boolean): Promise<Slot | null> {
  if (slotPromise) return slotPromise;
  const p = (async (): Promise<Slot | null> => {
    let raw: { id: string; key: string } | null = null;
    try {
      raw = JSON.parse(sessionStorage.getItem(SLOT) ?? 'null') as typeof raw;
      if (!raw && create) {
        raw = { id: crypto.randomUUID(), key: b64(randomBytes(32)) };
        sessionStorage.setItem(SLOT, JSON.stringify(raw));
      }
    } catch {
      return null; // storage disabled: no drafts, the app still works
    }
    if (!raw || typeof raw.id !== 'string' || typeof raw.key !== 'string') return null;
    const bytes = unb64(raw.key);
    const key = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
    bytes.fill(0);
    return { id: raw.id, key };
  })();
  slotPromise = p;
  // A miss is not cached when we may create one later.
  void p.then((s) => {
    if (!s && slotPromise === p) slotPromise = null;
  });
  return p;
}

/** Ciphertext per blob, so re-saving after a framing change doesn't re-encrypt the photos. */
const sealedImages = new WeakMap<Blob, Map<string, Promise<Sealed>>>();

function sealImage(s: Slot, name: string, blob: Blob): Promise<Sealed> {
  let byName = sealedImages.get(blob);
  if (!byName) sealedImages.set(blob, (byName = new Map()));
  let p = byName.get(name);
  if (!p) {
    p = (async () => {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const header = encoder.encode(JSON.stringify({ type: blob.type }) + '\n');
      const plain = new Uint8Array(header.byteLength + bytes.byteLength);
      plain.set(header, 0);
      plain.set(bytes, header.byteLength);
      bytes.fill(0);
      try {
        return await seal(s.key, plain, `draft:${s.id}:image:${name}`);
      } finally {
        plain.fill(0);
      }
    })();
    byName.set(name, p);
    p.catch(() => byName.delete(name));
  }
  return p;
}

async function openImage(s: Slot, name: string, sealed: Sealed): Promise<Blob> {
  const plain = new Uint8Array(await open(s.key, sealed, `draft:${s.id}:image:${name}`));
  try {
    const nl = plain.indexOf(0x0a);
    if (nl < 0) throw new Error('damaged draft image');
    const { type } = JSON.parse(decoder.decode(plain.subarray(0, nl))) as { type: string };
    return new Blob([plain.slice(nl + 1)], { type });
  } finally {
    plain.fill(0);
  }
}

// Saves and clears run one at a time, in order, so a clear can't be overtaken by a save
// that started before it.
let queue: Promise<unknown> = Promise.resolve();
let generation = 0;
function serial<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => {});
  return run;
}

/** Replaces this tab's draft. */
export function saveDraft<T>(info: T, images: Record<string, Blob>): Promise<void> {
  const gen = generation;
  return serial(async () => {
    if (gen !== generation) return; // cleared after this save was requested
    const s = await slot(true);
    if (!s) return;
    const sealed: Record<string, Sealed> = {};
    for (const [name, blob] of Object.entries(images)) sealed[name] = await sealImage(s, name, blob);
    const record: DraftRecord = {
      id: s.id,
      savedAt: Date.now(),
      info: await seal(s.key, encoder.encode(JSON.stringify(info)), `draft:${s.id}:info`),
      images: sealed,
    };
    if (gen !== generation) return;
    await draftDb.put('drafts', record);
  });
}

/** This tab's draft, if it has one younger than DRAFT_TTL_MS. */
export function loadDraft<T>(): Promise<Draft<T> | null> {
  return serial(async () => {
    const s = await slot(false);
    if (!s) return null;
    const rec = await draftDb.get<DraftRecord>('drafts', s.id);
    if (!rec) return null;
    if (!(Date.now() - rec.savedAt < DRAFT_TTL_MS)) {
      await draftDb.delete('drafts', s.id);
      return null;
    }
    try {
      const info = JSON.parse(decoder.decode(await open(s.key, rec.info, `draft:${s.id}:info`))) as T;
      const images: Record<string, Blob> = {};
      for (const [name, sealed] of Object.entries(rec.images)) images[name] = await openImage(s, name, sealed);
      return { info, images, savedAt: rec.savedAt };
    } catch {
      await draftDb.delete('drafts', s.id);
      return null;
    }
  });
}

/** Deletes this tab's draft and forgets its key, so nothing left on disk is readable. */
export function clearDraft(): Promise<void> {
  generation++;
  return serial(async () => {
    const s = await slot(false);
    try {
      sessionStorage.removeItem(SLOT);
    } catch {
      /* storage disabled */
    }
    slotPromise = null;
    if (s) await draftDb.delete('drafts', s.id);
  });
}

/** Deletes drafts of any tab that are older than DRAFT_TTL_MS (tabs closed mid-way). */
export function purgeExpiredDrafts(now = Date.now()): Promise<void> {
  return serial(async () => {
    for (const rec of await draftDb.getAll<DraftRecord>('drafts')) {
      if (!(now - rec.savedAt < DRAFT_TTL_MS)) await draftDb.delete('drafts', rec.id);
    }
  });
}

/** Deletes every draft of every tab. */
export function wipeDrafts(): Promise<void> {
  generation++;
  return serial(() => draftDb.wipe());
}
