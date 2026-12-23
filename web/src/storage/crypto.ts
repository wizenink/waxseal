// Web Crypto helpers: PBKDF2-SHA-256 → AES-256-GCM, non-extractable keys.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** OWASP 2023 guidance for PBKDF2-HMAC-SHA256. */
export const PBKDF2_ITERATIONS = 600_000;

export function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(n));
}

/**
 * Derives a non-extractable AES-GCM key. The passphrase is NFKC-normalized so the same
 * passphrase typed on different keyboards/OSes yields the same key.
 */
export async function deriveKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, iterations = PBKDF2_ITERATIONS): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', encoder.encode(passphrase.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** AES-GCM ciphertext with its 96-bit nonce. Stored as-is in IndexedDB (structured clone). */
export interface Sealed {
  v: 1;
  iv: Uint8Array<ArrayBuffer>;
  ct: ArrayBuffer;
}

/**
 * Encrypts with a fresh random nonce. `aad` binds the ciphertext to its storage slot
 * (e.g. "ledger:<id>"), so records can't be swapped between keys undetected.
 */
export async function seal(key: CryptoKey, plaintext: BufferSource, aad: string): Promise<Sealed> {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(aad) }, key, plaintext);
  return { v: 1, iv, ct };
}

/** Decrypts and authenticates; throws on a wrong key, tampering or a mismatched `aad`. */
export async function open(key: CryptoKey, sealed: Sealed, aad: string): Promise<ArrayBuffer> {
  if (sealed.v !== 1) throw new Error(`unsupported sealed record version ${String(sealed.v)}`);
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.iv, additionalData: encoder.encode(aad) }, key, sealed.ct);
}

export async function sealJson(key: CryptoKey, value: unknown, aad: string): Promise<Sealed> {
  return seal(key, encoder.encode(JSON.stringify(value)), aad);
}

export async function openJson<T>(key: CryptoKey, sealed: Sealed, aad: string): Promise<T> {
  return JSON.parse(decoder.decode(await open(key, sealed, aad))) as T;
}
