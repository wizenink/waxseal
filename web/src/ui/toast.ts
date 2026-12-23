// Transient status messages. One live region, newest message replaces the previous.

import { h } from './dom';
import { icon } from './icons';

let host: HTMLElement | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

export function mountToasts(): HTMLElement {
  host = h('div', { class: 'toast-host', role: 'status', 'aria-live': 'polite' });
  return host;
}

export function toast(message: string, kind: 'info' | 'error' = 'info', ms = 4200): void {
  if (!host) return;
  clearTimeout(timer);
  const el = h('div', { class: `toast toast-${kind}` }, icon(kind === 'error' ? 'warning' : 'info'), h('span', null, message));
  host.replaceChildren(el);
  timer = setTimeout(() => {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 200);
  }, ms);
}
