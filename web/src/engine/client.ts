// UI-side handle on the engine worker: promise-based, typed RPC.

import { isMemoryError } from './errors';
import type { Method, Methods, RpcRequest, RpcResponse } from './protocol';
// Inlined and started from a blob: URL. A blob worker inherits the page's CSP, so the
// worker that sees the photos is bound by connect-src 'none' on any host, not only on
// hosts that send the policy as a response header for /assets/*.
import EngineWorker from './worker?worker&inline';

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

export { isMemoryError };

/** Rejection for calls cut short by `dispose()` (a wipe): never retried. */
export const DISPOSED = 'engine disposed';
/** Rejection for calls cut short by a restart after a memory error: retried. */
const RESTARTED = 'engine restarted';
const CRASHED = 'engine worker crashed';

function retryable(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return isMemoryError(err) || msg === RESTARTED || msg.startsWith(CRASHED);
}

export class EngineClient {
  private worker: Worker | null = null;
  private seq = 0;
  private readonly pending = new Map<number, Pending>();
  /** Fresh workers started to recover from a memory error or crash. For tests and diagnostics. */
  restarts = 0;

  private ensure(): Worker {
    if (this.worker) return this.worker;
    const w = new EngineWorker({ name: 'waxseal-engine' });
    w.onmessage = (ev: MessageEvent<RpcResponse>) => {
      const msg = ev.data;
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new Error(msg.error));
    };
    w.onerror = (ev) => {
      ev.preventDefault();
      if (this.worker !== w) return;
      w.terminate();
      this.worker = null;
      this.failAll(new Error(`${CRASHED}${ev.message ? `: ${ev.message}` : ''}`));
    };
    this.worker = w;
    return w;
  }

  /** True when no call is in flight, so the worker can be dropped without failing anything. */
  get idle(): boolean {
    return this.pending.size === 0;
  }

  /**
   * Calls the worker. If the call fails because the worker ran out of memory or crashed,
   * the worker is replaced by a fresh one (a new, empty WASM heap) and the call is tried
   * once more. The fresh worker has no sources loaded: callers that need one catch
   * NOT_LOADED and reload it (see withSource in compose.ts).
   */
  async call<M extends Method>(method: M, params: Methods[M][0], transfer: Transferable[] = []): Promise<Methods[M][1]> {
    try {
      return await this.send(method, params, transfer);
    } catch (err) {
      // Transferred objects are gone after the first attempt; such calls can't be resent.
      if (transfer.length || !retryable(err)) throw err;
      if (isMemoryError(err)) this.restart();
      return this.send(method, params, transfer);
    }
  }

  private send<M extends Method>(method: M, params: Methods[M][0], transfer: Transferable[]): Promise<Methods[M][1]> {
    const worker = this.ensure();
    const id = ++this.seq;
    const req: RpcRequest<M> = { id, method, params };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      try {
        worker.postMessage(req, transfer);
      } catch (err) {
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  /** Replaces the worker after a memory error. Calls in flight are retried by their callers. */
  private restart(): void {
    this.restarts++;
    this.worker?.terminate();
    this.worker = null;
    this.failAll(new Error(RESTARTED));
  }

  /**
   * Terminates the worker, discarding its entire heap, including the WASM linear
   * memory that held decoded pixels. The next call starts a fresh worker.
   */
  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.failAll(new Error(DISPOSED));
  }

  /**
   * Frees the worker's memory (decoded photos, WASM heap) if nothing is running. Used
   * before the camera or file picker opens and when the page is hidden: a phone is far
   * less likely to kill a background tab that holds little memory.
   */
  release(): boolean {
    if (!this.worker || !this.idle) return false;
    this.dispose();
    return true;
  }

  private failAll(err: Error): void {
    const all = [...this.pending.values()];
    this.pending.clear();
    for (const p of all) p.reject(err);
  }
}
