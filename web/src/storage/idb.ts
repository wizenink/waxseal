// Minimal promise wrapper over IndexedDB. Three stores:
//   meta   - out-of-line keys (vault header)
//   ledger - { id, sealed }   encrypted export records
//   images - { id, sealed }   encrypted source images (opt-in)

const DB_NAME = 'waxseal';
const DB_VERSION = 1;
export type StoreName = 'meta' | 'ledger' | 'images';

let dbPromise: Promise<IDBDatabase> | null = null;

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('IndexedDB request failed'));
  });
}

export function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
      if (!db.objectStoreNames.contains('ledger')) db.createObjectStore('ledger', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('images')) db.createObjectStore('images', { keyPath: 'id' });
    };
    r.onsuccess = () => {
      r.result.onversionchange = () => r.result.close();
      resolve(r.result);
    };
    r.onerror = () => {
      dbPromise = null;
      reject(r.error ?? new Error('cannot open IndexedDB'));
    };
  });
  return dbPromise;
}

/** Runs `fn` in a transaction and resolves when the transaction commits, not merely when the request succeeds. */
async function tx<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    let result: T;
    request(fn(t.objectStore(store))).then((v) => (result = v), reject);
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error ?? new Error('IndexedDB transaction failed'));
    t.onabort = () => reject(t.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export const idb = {
  get: <T>(store: StoreName, key: IDBValidKey) => tx(store, 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>),
  getAll: <T>(store: StoreName) => tx(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>),
  put: (store: StoreName, value: unknown, key?: IDBValidKey) => tx(store, 'readwrite', (s) => s.put(value, key)),
  delete: (store: StoreName, key: IDBValidKey) => tx(store, 'readwrite', (s) => s.delete(key)),
  clear: (store: StoreName) => tx(store, 'readwrite', (s) => s.clear()),
};

/** Deletes the whole database. */
export async function wipeDatabase(): Promise<void> {
  if (dbPromise) (await dbPromise).close();
  dbPromise = null;
  await new Promise<void>((resolve, reject) => {
    const r = indexedDB.deleteDatabase(DB_NAME);
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error ?? new Error('cannot delete IndexedDB'));
    r.onblocked = () => reject(new Error('cierra las demás pestañas de waxseal y vuelve a intentarlo'));
  });
}
