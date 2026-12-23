// Tiny DOM builder. No inline `style` attributes anywhere (CSP style-src 'self');
// dynamic geometry goes through the CSSOM (`el.style.x = …`), which CSP allows.

import { isMemoryError } from '../engine/errors';

export type Child = Node | string | number | null | undefined | false | Child[];
type Attrs = Record<string, unknown>;

export function append(parent: Node, children: Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(parent, c);
    else parent.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/**
 * `h('button', { class: 'btn', onclick: fn, disabled: true }, 'Label')`.
 * `on*` function attrs become listeners; `value`/`checked` are set as properties;
 * `false`/`null`/`undefined` attrs are omitted.
 */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs | null = null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = String(v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      else if (k === 'value' || k === 'checked') (el as unknown as Record<string, unknown>)[k] = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  append(el, children);
  return el;
}

export function clear(el: Element, ...children: Child[]): void {
  el.replaceChildren();
  append(el, children);
}

let uid = 0;
export function nextId(prefix = 'id'): string {
  return `${prefix}-${++uid}`;
}

export const coarsePointer = (): boolean => matchMedia('(pointer: coarse)').matches;
export const reducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Opens a native file picker and resolves with the chosen file (or null). */
export function pickFile(accept: string, capture?: 'environment'): Promise<File | null> {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept, capture });
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null), { once: true });
    input.addEventListener('cancel', () => resolve(null), { once: true });
    input.click();
  });
}

const liveUrls = new Set<string>();

/**
 * Saves a blob. The object URL is revoked once the browser has had time to start the
 * download (a few seconds is enough everywhere, including Safari), or earlier on a wipe.
 */
export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  liveUrls.add(url);
  h('a', { href: url, download: name }).click();
  setTimeout(() => revokeUrl(url), 10_000);
}

export function revokeUrl(url: string): void {
  URL.revokeObjectURL(url);
  liveUrls.delete(url);
}

export function revokeAllUrls(): void {
  for (const url of [...liveUrls]) revokeUrl(url);
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** An error as the user should read it, lower-case, to follow "No se ha podido …: ". */
export function explain(err: unknown): string {
  return isMemoryError(err) ? 'el dispositivo se ha quedado sin memoria. Cierra otras apps o pestañas y vuelve a intentarlo' : errorMessage(err);
}
