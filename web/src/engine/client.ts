// UI-side handle on the engine worker: promise-based, typed RPC.

import type { Method, Methods, RpcRequest, RpcResponse } from './protocol';
// Inlined and started from a blob: URL. A blob worker inherits the page's CSP, so the
// worker that sees the photos is bound by connect-src 'none' on any host, not only on
// hosts that send the policy as a response header for /assets/*.
import EngineWorker from './worker?worker&inline';

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

export class EngineClient {
  private worker: Worker | null = null;
  private seq = 0;
  private readonly pending = new Map<number, Pending>();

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
      this.failAll(new Error(ev.message || 'engine worker crashed'));
      this.worker = null;
    };
    this.worker = w;
    return w;
  }

  call<M extends Method>(method: M, params: Methods[M][0], transfer: Transferable[] = []): Promise<Methods[M][1]> {
    const worker = this.ensure();
    const id = ++this.seq;
    const req: RpcRequest<M> = { id, method, params };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      worker.postMessage(req, transfer);
    });
  }

  /**
   * Terminates the worker, discarding its entire heap, including the WASM linear
   * memory that held decoded pixels. The next call starts a fresh worker.
   */
  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.failAll(new Error('engine disposed'));
  }

  private failAll(err: Error): void {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }
}
