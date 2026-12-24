// Encrypted local vault: export ledger, the identity-derivation secret, and optional
// source images. Everything except the KDF parameters is AES-GCM sealed.

import type { Side } from '../engine/protocol';
import { deriveKey, open, openJson, PBKDF2_ITERATIONS, randomBytes, seal, sealJson, type Sealed } from './crypto';
import { idb, wipeDatabase } from './idb';

export const HEADER_KEY = 'vault';
export const CHECK_PLAINTEXT = 'waxseal-vault-v1';
export const MIN_PASSPHRASE = 10;
/** Upper bound on stored KDF cost, so a tampered header can't hang the tab. */
const MAX_ITERATIONS = 10_000_000;

/** The rule both the UI and the vault enforce: measured after normalization, not all blank. */
export function passphraseProblem(passphrase: string): 'short' | 'blank' | null {
  const p = passphrase.normalize('NFKC');
  if (p.trim().length === 0) return 'blank';
  if ([...p].length < MIN_PASSPHRASE) return 'short';
  return null;
}

export function validHeader(h: VaultHeader | undefined): h is VaultHeader {
  return (
    !!h &&
    h.v === 1 &&
    h.kdf?.name === 'PBKDF2' &&
    h.kdf.hash === 'SHA-256' &&
    Number.isInteger(h.kdf.iterations) &&
    h.kdf.iterations >= 100_000 &&
    h.kdf.iterations <= MAX_ITERATIONS &&
    h.kdf.salt instanceof Uint8Array &&
    h.kdf.salt.byteLength >= 16
  );
}

export interface VaultHeader {
  v: 1;
  kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: number; salt: Uint8Array<ArrayBuffer> };
  /** Known plaintext: decrypting it proves the passphrase before touching any record. */
  check: Sealed;
  /** 32-byte HMAC salt for derive_identity. Stable per vault so IDs stay verifiable. */
  secret: Sealed;
}

export interface LedgerImage {
  side: Side;
  phashHex: string;
  dhashHex: string;
  width: number;
  height: number;
}

export interface LedgerEntry {
  id: string;
  entity: string;
  /** YYYY-MM-DD as printed in the watermark. */
  date: string;
  createdAt: number;
  shortId: string;
  seedHex: string;
  payloadHex: string;
  format: string;
  images: LedgerImage[];
}

export interface SealedRecord {
  id: string;
  sealed: Sealed;
}

export class WrongPassphraseError extends Error {
  constructor() {
    super('wrong passphrase');
  }
}

export class Vault {
  private constructor(
    private key: CryptoKey | null,
    readonly secretSalt: Uint8Array,
  ) {}

  static async exists(): Promise<boolean> {
    return (await idb.get<VaultHeader>('meta', HEADER_KEY)) !== undefined;
  }

  /** Unlocks the existing vault, or creates one if none exists. */
  static async openOrCreate(passphrase: string): Promise<Vault> {
    return (await Vault.exists()) ? Vault.unlock(passphrase) : Vault.create(passphrase);
  }

  static async create(passphrase: string): Promise<Vault> {
    if (passphraseProblem(passphrase)) throw new Error(`passphrase must have at least ${MIN_PASSPHRASE} characters and not be blank`);
    if (await Vault.exists()) throw new Error('a vault already exists on this device');
    const kdfSalt = randomBytes(16);
    const key = await deriveKey(passphrase, kdfSalt, PBKDF2_ITERATIONS);
    const secret = randomBytes(32);
    const header: VaultHeader = {
      v: 1,
      kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: PBKDF2_ITERATIONS, salt: kdfSalt },
      check: await sealJson(key, CHECK_PLAINTEXT, 'meta:check'),
      secret: await seal(key, secret, 'meta:secret'),
    };
    await idb.put('meta', header, HEADER_KEY);
    return new Vault(key, secret);
  }

  static async unlock(passphrase: string): Promise<Vault> {
    const header = await idb.get<VaultHeader>('meta', HEADER_KEY);
    if (!header) throw new Error('no vault on this device');
    if (!validHeader(header)) throw new Error('the records on this device are damaged or from an unknown version');
    const key = await deriveKey(passphrase, header.kdf.salt, header.kdf.iterations);
    let check: string;
    try {
      check = await openJson<string>(key, header.check, 'meta:check');
    } catch (err) {
      // AES-GCM reports a failed authentication tag as OperationError: that is the wrong
      // passphrase. Anything else (storage, malformed data) is a real error and surfaces as such.
      if (err instanceof DOMException && err.name === 'OperationError') throw new WrongPassphraseError();
      throw err;
    }
    if (check !== CHECK_PLAINTEXT) throw new WrongPassphraseError();
    return new Vault(key, new Uint8Array(await open(key, header.secret, 'meta:secret')));
  }

  /** Erases the database: vault header, ledger and stored images. */
  static async destroy(): Promise<void> {
    await wipeDatabase();
  }

  get unlocked(): boolean {
    return this.key !== null;
  }

  /** Drops the key reference and overwrites the in-memory secret. */
  lock(): void {
    this.key = null;
    this.secretSalt.fill(0);
  }

  private requireKey(): CryptoKey {
    if (!this.key) throw new Error('vault is locked');
    return this.key;
  }

  async addEntry(entry: LedgerEntry): Promise<void> {
    const sealed = await sealJson(this.requireKey(), entry, `ledger:${entry.id}`);
    await idb.put('ledger', { id: entry.id, sealed } satisfies SealedRecord);
  }

  /** Readable entries, newest first. A damaged record is counted, not fatal to the rest. */
  async entries(): Promise<LedgerEntry[]> {
    return (await this.readEntries()).entries;
  }

  async readEntries(): Promise<{ entries: LedgerEntry[]; damaged: number }> {
    const key = this.requireKey();
    const records = await idb.getAll<SealedRecord>('ledger');
    const results = await Promise.allSettled(records.map((r) => openJson<LedgerEntry>(key, r.sealed, `ledger:${r.id}`)));
    const entries: LedgerEntry[] = [];
    for (const r of results) if (r.status === 'fulfilled' && isEntry(r.value)) entries.push(r.value);
    return { entries: entries.sort((a, b) => b.createdAt - a.createdAt), damaged: records.length - entries.length };
  }

  async deleteEntry(id: string): Promise<void> {
    await idb.delete('ledger', id);
  }

  /**
   * Stores a source photo plus arbitrary `meta` (framing, cover boxes). The MIME type and
   * meta travel inside the ciphertext: nothing about the image is stored in clear.
   */
  async putSourceImage(side: Side, file: Blob, meta: unknown = null): Promise<void> {
    const key = this.requireKey();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const header = new TextEncoder().encode(JSON.stringify({ type: file.type, meta }) + '\n');
    const plain = new Uint8Array(header.byteLength + bytes.byteLength);
    plain.set(header, 0);
    plain.set(bytes, header.byteLength);
    bytes.fill(0);
    const sealed = await seal(key, plain, `image:${side}`);
    plain.fill(0);
    await idb.put('images', { id: side, sealed } satisfies SealedRecord);
  }

  async getSourceImage(side: Side): Promise<{ blob: Blob; meta: unknown } | null> {
    const rec = await idb.get<SealedRecord>('images', side);
    if (!rec) return null;
    const plain = new Uint8Array(await open(this.requireKey(), rec.sealed, `image:${side}`));
    try {
      const nl = plain.indexOf(0x0a);
      if (nl < 0) throw new Error('saved card is damaged');
      const { type, meta } = JSON.parse(new TextDecoder().decode(plain.subarray(0, nl))) as { type: string; meta: unknown };
      return { blob: new Blob([plain.slice(nl + 1)], { type }), meta };
    } finally {
      plain.fill(0);
    }
  }

  /** Whether a card is saved. Readable while locked: it reveals existence, not content. */
  static async hasSavedCard(): Promise<boolean> {
    return (await idb.get('images', 'front')) !== undefined;
  }

  /** Replaces the saved card as a whole, so a side missing from the new card isn't left behind. */
  async replaceSourceImages(sides: { side: Side; file: Blob; meta: unknown }[]): Promise<void> {
    await this.clearSourceImages();
    for (const s of sides) await this.putSourceImage(s.side, s.file, s.meta);
  }

  async clearSourceImages(): Promise<void> {
    await idb.clear('images');
  }
}

export function isEntry(v: unknown): v is LedgerEntry {
  const e = v as LedgerEntry;
  return !!e && typeof e.id === 'string' && typeof e.entity === 'string' && typeof e.payloadHex === 'string' && Array.isArray(e.images);
}
