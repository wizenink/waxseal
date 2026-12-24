// One-tap copy of a copy's ID, for pasting into a note or a message to the recipient.

import { h } from './dom';
import { icon } from './icons';
import { toast } from './toast';

export function copyIdButton(id: string, cls = 'icon-btn'): HTMLButtonElement {
  const label = `Copiar el ID ${id}`;
  const btn = h('button', { type: 'button', class: cls, 'aria-label': label, title: 'Copiar el ID', 'data-copy-id': id }, icon('copy'));
  let timer: ReturnType<typeof setTimeout> | undefined;
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(id);
    } catch {
      toast('No se ha podido copiar. Selecciona el ID y cópialo a mano.', 'error');
      return;
    }
    btn.replaceChildren(icon('check'));
    btn.setAttribute('aria-label', 'ID copiado');
    clearTimeout(timer);
    timer = setTimeout(() => {
      btn.replaceChildren(icon('copy'));
      btn.setAttribute('aria-label', label);
    }, 1500);
    toast('ID copiado.');
  });
  return btn;
}
