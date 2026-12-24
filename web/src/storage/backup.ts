// Backup and restore of the registro. The file holds the records exactly as stored: the
// vault header (KDF parameters, the sealed passphrase check and the sealed identity secret)
// and every sealed ledger entry. Nothing is decrypted or re-encrypted to make it, so the
// file is as safe as the IndexedDB copy: unreadable without the passphrase. The saved card
// (DNI photo) is not included; it can be taken again, the records can't.
//
// Two registros can't be merged: each copy's ID and hidden-code layout come from its own
// registro's secret, so its entries only make sense next to that secret. Restoring onto a
// device with the same registro adds the missing entries; with another one, it replaces it.

import { deriveKey, open, openJson, type Sealed } from './crypto';
import { idb } from './idb';
import { CHECK_PLAINTEXT, HEADER_KEY, validHeader, WrongPassphraseError, type SealedRecord, type Vault, type VaultHeader } from './vault';

export const BACKUP_FORMAT = 'waxseal-registro';
const BACKUP_KEY = 'backup';
/** Far above any real registro (an entry is ~1 KB), low enough to refuse a hostile file early. */
const MAX_FILE_BYTES = 64 << 20;
const MAX_RECORDS = 100_000;

/** A file that can't be a waxseal backup. The message is shown as is. */
export class BackupFileError extends Error {}

interface SealedJson {
  v: 1;
  iv: string;
  ct: string;
}

interface BackupJson {
  format: typeof BACKUP_FORMAT;
  v: 1;
  exportedAt: number;
  header: { v: 1; kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: number; salt: string }; check: SealedJson; secret: SealedJson };
  ledger: { id: string; sealed: SealedJson }[];
}

export interface Backup {
  exportedAt: number;
  header: VaultHeader;
  ledger: SealedRecord[];
}

/** How a backup relates to the registro on this device. */
export type Relation = 'none' | 'same' | 'other';

export interface RestoreResult {
  relation: Relation;
  /** Entries written to this device. */
  added: number;
  /** Entries in the file that failed to decrypt (damaged or tampered with) and were skipped. */
  damaged: number;
}

// ───────────── encoding ─────────────

function toB64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function fromB64(s: unknown): Uint8Array<ArrayBuffer> {
  if (typeof s !== 'string' || s.length > MAX_FILE_BYTES) throw new BackupFileError('el archivo está dañado');
  let bin: string;
  try {
    bin = atob(s);
  } catch {
    throw new BackupFileError('el archivo está dañado');
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const sealedToJson = (s: Sealed): SealedJson => ({ v: 1, iv: toB64(s.iv), ct: toB64(new Uint8Array(s.ct)) });

function sealedFromJson(j: unknown): Sealed {
  const s = j as SealedJson;
  if (!s || s.v !== 1) throw new BackupFileError('el archivo está dañado');
  const iv = fromB64(s.iv);
  if (iv.byteLength !== 12) throw new BackupFileError('el archivo está dañado');
  return { v: 1, iv, ct: fromB64(s.ct).buffer };
}

const equalBytes = (a: Uint8Array, b: Uint8Array) => a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);

// ───────────── export ─────────────

/** The backup file for the unlocked registro. Remembers when it was made. */
export async function exportBackup(vault: Vault): Promise<{ blob: Blob; name: string; count: number }> {
  if (!vault.unlocked) throw new Error('el registro está bloqueado');
  const header = await idb.get<VaultHeader>('meta', HEADER_KEY);
  if (!validHeader(header)) throw new Error('el registro de este dispositivo está dañado');
  const ledger = await idb.getAll<SealedRecord>('ledger');
  const exportedAt = Date.now();
  const file: BackupJson = {
    format: BACKUP_FORMAT,
    v: 1,
    exportedAt,
    header: {
      v: 1,
      kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: header.kdf.iterations, salt: toB64(header.kdf.salt) },
      check: sealedToJson(header.check),
      secret: sealedToJson(header.secret),
    },
    ledger: ledger.map((r) => ({ id: r.id, sealed: sealedToJson(r.sealed) })),
  };
  await idb.put('meta', { at: exportedAt }, BACKUP_KEY);
  // Local date and time, so two backups on the same day don't end up as "(1)".
  const d = new Date(exportedAt);
  const two = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`;
  return { blob: new Blob([JSON.stringify(file)], { type: 'application/json' }), name: `waxseal-registro-${stamp}.json`, count: ledger.length };
}

/** When the last backup was made on this device, if ever. */
export async function lastBackupAt(): Promise<number | null> {
  const rec = await idb.get<{ at: number }>('meta', BACKUP_KEY);
  return typeof rec?.at === 'number' ? rec.at : null;
}

// ───────────── import ─────────────

/** Reads and checks a backup file's structure. Says nothing about the passphrase yet. */
export async function readBackup(file: Blob): Promise<Backup> {
  if (file.size > MAX_FILE_BYTES) throw new BackupFileError('el archivo es demasiado grande para ser una copia de seguridad de waxseal');
  let json: BackupJson;
  try {
    json = JSON.parse(await file.text()) as BackupJson;
  } catch {
    throw new BackupFileError('ese archivo no es una copia de seguridad de waxseal');
  }
  if (!json || json.format !== BACKUP_FORMAT) throw new BackupFileError('ese archivo no es una copia de seguridad de waxseal');
  if (json.v !== 1) throw new BackupFileError('esta copia de seguridad es de una versión más reciente de waxseal');
  if (!Array.isArray(json.ledger) || json.ledger.length > MAX_RECORDS) throw new BackupFileError('el archivo está dañado');
  const h = json.header;
  const header = {
    v: h?.v,
    kdf: { name: h?.kdf?.name, hash: h?.kdf?.hash, iterations: h?.kdf?.iterations, salt: fromB64(h?.kdf?.salt) },
    check: sealedFromJson(h?.check),
    secret: sealedFromJson(h?.secret),
  } as VaultHeader;
  if (!validHeader(header)) throw new BackupFileError('el archivo está dañado');
  const seen = new Set<string>();
  const ledger = json.ledger.map((r) => {
    if (typeof r?.id !== 'string' || !r.id || r.id.length > 100 || seen.has(r.id)) throw new BackupFileError('el archivo está dañado');
    seen.add(r.id);
    return { id: r.id, sealed: sealedFromJson(r.sealed) };
  });
  return { exportedAt: Number(json.exportedAt) || 0, header, ledger };
}

/**
 * Whether this device has no registro, the same one as the backup (same origin: its header
 * is never rewritten, so the same KDF salt and sealed secret), or a different one.
 */
export async function relationTo(backup: Backup): Promise<{ relation: Relation; deviceEntries: number }> {
  const device = await idb.get<VaultHeader>('meta', HEADER_KEY);
  if (!device) return { relation: 'none', deviceEntries: 0 };
  const deviceEntries = (await idb.getAll<SealedRecord>('ledger')).length;
  const same =
    validHeader(device) &&
    equalBytes(device.kdf.salt, backup.header.kdf.salt) &&
    equalBytes(device.secret.iv, backup.header.secret.iv) &&
    equalBytes(new Uint8Array(device.secret.ct), new Uint8Array(backup.header.secret.ct));
  return { relation: same ? 'same' : 'other', deviceEntries };
}

/**
 * Restores a backup with its passphrase. Checks the passphrase and every entry before
 * writing anything, then writes in one transaction: with no registro here, the backup
 * becomes it; with the same one, missing entries are added; with another one, it is
 * replaced (its entries and saved card are deleted) only if `replace` is set.
 */
export async function restoreBackup(backup: Backup, passphrase: string, opts: { replace?: boolean } = {}): Promise<RestoreResult> {
  const { header } = backup;
  const key = await deriveKey(passphrase, header.kdf.salt, header.kdf.iterations);
  try {
    if ((await openJson<string>(key, header.check, 'meta:check')) !== CHECK_PLAINTEXT) throw new WrongPassphraseError();
  } catch (err) {
    if (err instanceof WrongPassphraseError || (err instanceof DOMException && err.name === 'OperationError')) throw new WrongPassphraseError();
    throw err;
  }
  await open(key, header.secret, 'meta:secret');

  const results = await Promise.allSettled(backup.ledger.map((r) => open(key, r.sealed, `ledger:${r.id}`)));
  const good = backup.ledger.filter((_, i) => results[i]!.status === 'fulfilled');
  const damaged = backup.ledger.length - good.length;

  const { relation } = await relationTo(backup);
  if (relation === 'other' && !opts.replace) throw new Error('este dispositivo ya tiene otro registro');
  const existing = relation === 'same' ? new Set((await idb.getAll<SealedRecord>('ledger')).map((r) => r.id)) : new Set<string>();
  const toWrite = good.filter((r) => !existing.has(r.id));

  await idb.batch(['meta', 'ledger', 'images'], (t) => {
    const meta = t.objectStore('meta');
    const ledger = t.objectStore('ledger');
    if (relation === 'other') {
      ledger.clear();
      t.objectStore('images').clear();
      meta.delete(BACKUP_KEY);
    }
    for (const r of toWrite) ledger.put({ id: r.id, sealed: r.sealed } satisfies SealedRecord);
    if (relation !== 'same') meta.put(header, HEADER_KEY);
    // What was restored is, by definition, in a backup.
    if (relation !== 'same') meta.put({ at: backup.exportedAt }, BACKUP_KEY);
  });
  return { relation, added: toWrite.length, damaged };
}
