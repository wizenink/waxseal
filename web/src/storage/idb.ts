// Minimal promise wrapper over IndexedDB. Two databases:
//
//   waxseal        the records (vault)
//     meta   - out-of-line keys (vault header, time of the last backup)
//     ledger - { id, sealed }   encrypted export records
//     images - { id, sealed }   encrypted source images (opt-in)
//
//   waxseal-draft  the photos being worked on, so a tab the browser reloads (Android
//                  does this to free memory while the camera app is open) gets them back
//     drafts - { id, savedAt, sealed… }   encrypted with a key that lives in sessionStorage

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('IndexedDB request failed'));
  });
}

class Database<S extends string> {
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(
    private readonly name: string,
    private readonly version: number,
    private readonly stores: Record<S, string | null>,
  ) {}

  private open(): Promise<IDBDatabase> {
    this.dbPromise ??= new Promise((resolve, reject) => {
      const r = indexedDB.open(this.name, this.version);
      r.onupgradeneeded = () => {
        const db = r.result;
        for (const [store, keyPath] of Object.entries(this.stores) as [S, string | null][]) {
          if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, keyPath ? { keyPath } : undefined);
        }
      };
      r.onsuccess = () => {
        r.result.onversionchange = () => {
          r.result.close();
          this.dbPromise = null;
        };
        resolve(r.result);
      };
      r.onerror = () => {
        this.dbPromise = null;
        reject(r.error ?? new Error('cannot open IndexedDB'));
      };
    });
    return this.dbPromise;
  }

  /** Runs `fn` in a transaction and resolves when the transaction commits, not merely when the request succeeds. */
  private async tx<T>(store: S, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, mode);
      let result: T;
      request(fn(t.objectStore(store))).then((v) => (result = v), reject);
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error ?? new Error('IndexedDB transaction failed'));
      t.onabort = () => reject(t.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  get = <T>(store: S, key: IDBValidKey) => this.tx(store, 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>);
  getAll = <T>(store: S) => this.tx(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>);
  put = (store: S, value: unknown, key?: IDBValidKey) => this.tx(store, 'readwrite', (s) => s.put(value, key));
  delete = (store: S, key: IDBValidKey) => this.tx(store, 'readwrite', (s) => s.delete(key));
  clear = (store: S) => this.tx(store, 'readwrite', (s) => s.clear());

  /** Runs several writes across stores in one transaction: all of them happen, or none. */
  async batch(stores: S[], fn: (t: IDBTransaction) => void): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const t = db.transaction(stores, 'readwrite');
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error ?? new Error('IndexedDB transaction failed'));
      t.onabort = () => reject(t.error ?? new Error('IndexedDB transaction aborted'));
      try {
        fn(t);
      } catch (err) {
        t.abort();
        reject(err);
      }
    });
  }

  /** Deletes the whole database. */
  async wipe(): Promise<void> {
    if (this.dbPromise) (await this.dbPromise.catch(() => null))?.close();
    this.dbPromise = null;
    await new Promise<void>((resolve, reject) => {
      const r = indexedDB.deleteDatabase(this.name);
      r.onsuccess = () => resolve();
      r.onerror = () => reject(r.error ?? new Error('cannot delete IndexedDB'));
      r.onblocked = () => reject(new Error('cierra las demás pestañas de waxseal y vuelve a intentarlo'));
    });
  }
}

export type StoreName = 'meta' | 'ledger' | 'images';
export const idb = new Database<StoreName>('waxseal', 1, { meta: null, ledger: 'id', images: 'id' });
export const draftDb = new Database<'drafts'>('waxseal-draft', 1, { drafts: 'id' });

/** Deletes the records database. */
export function wipeDatabase(): Promise<void> {
  return idb.wipe();
}
