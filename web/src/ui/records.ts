// Records: the encrypted list of copies made on this device.

import type { LedgerEntry } from '../storage/vault';
import { clear, errorMessage, h } from './dom';
import { icon } from './icons';
import { formatDate, on, state } from './state';
import { toast } from './toast';
import { openVaultDialog, unlockForm } from './vault-ui';

const FORMAT_NAME: Record<string, string> = { 'pdf-a4': 'PDF A4', 'pdf-card': 'PDF tarjeta', jpeg: 'Imágenes' };

export function createRecords(): { el: HTMLElement; show(): void } {
  const body = h('div', { class: 'page-body' });
  const el = h('section', { class: 'page' }, h('h1', { class: 'page-title' }, 'Registro'), body);
  let entries: LedgerEntry[] = [];
  let query = '';

  function row(e: LedgerEntry): HTMLElement {
    const del = h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Borrar la entrada de ${e.entity}`, title: 'Borrar entrada' }, icon('trash'));
    let armed: ReturnType<typeof setTimeout> | undefined;
    del.addEventListener('click', async () => {
      // Two-step delete: the first click arms, the second (within 4 s) deletes.
      if (!del.classList.contains('armed')) {
        del.classList.add('armed');
        del.replaceChildren('¿Borrar?');
        armed = setTimeout(() => {
          del.classList.remove('armed');
          del.replaceChildren(icon('trash'));
        }, 4000);
        return;
      }
      clearTimeout(armed);
      try {
        await state.vault?.deleteEntry(e.id);
        entries = entries.filter((x) => x !== e);
        renderList();
      } catch (err) {
        toast(errorMessage(err), 'error');
      }
    });
    const sides = e.images.map((i) => (i.side === 'front' ? 'anverso' : 'reverso')).join(' y ');
    return h(
      'li',
      { class: 'record' },
      h('div', { class: 'record-main' }, h('span', { class: 'record-entity' }, e.entity), h('span', { class: 'record-meta' }, `${formatDate(e.date)} · ${FORMAT_NAME[e.format] ?? e.format} · ${sides}`)),
      h('code', { class: 'record-id' }, e.shortId),
      del,
    );
  }

  const listEl = h('ul', { class: 'records' });
  const countEl = h('p', { class: 'muted' });

  function renderList(): void {
    const q = query.trim().toLowerCase();
    const shown = q ? entries.filter((e) => `${e.entity} ${e.shortId} ${e.date}`.toLowerCase().includes(q)) : entries;
    countEl.textContent =
      entries.length === 0 ? '' : q ? `${shown.length} de ${entries.length} copias` : `${entries.length} ${entries.length === 1 ? 'copia' : 'copias'}`;
    if (entries.length === 0) {
      clear(listEl, h('li', { class: 'empty' }, h('p', null, 'Todavía no hay copias anotadas.'), h('a', { class: 'btn', href: '#new' }, 'Hacer tu primera copia')));
    } else if (shown.length === 0) {
      clear(listEl, h('li', { class: 'empty' }, h('p', null, `Nada coincide con «${query}».`)));
    } else {
      clear(listEl, shown.map(row));
    }
  }

  async function show(): Promise<void> {
    if (!state.vaultExists) {
      clear(
        body,
        h('div', { class: 'blank' }, h('p', { class: 'lede' }, 'El registro está desactivado.'), h('p', { class: 'muted' }, 'Actívalo para guardar una lista cifrada de quién recibió cada copia y poder rastrear una filtración.'), h('button', { type: 'button', class: 'btn btn-primary', onclick: openVaultDialog }, 'Activar el registro')),
      );
      return;
    }
    if (!state.vault) {
      clear(body, h('div', { class: 'blank narrow' }, h('p', { class: 'lede' }, 'Desbloquéalo para ver adónde fue cada copia.'), unlockForm()));
      return;
    }
    let damaged = 0;
    try {
      ({ entries, damaged } = await state.vault.readEntries());
    } catch (err) {
      clear(body, h('p', { class: 'form-error' }, `No se ha podido leer el registro: ${errorMessage(err)}`));
      return;
    }
    const search = h('input', { type: 'search', class: 'input', placeholder: 'Buscar por destinatario, ID o fecha', 'aria-label': 'Buscar en el registro', value: query });
    search.addEventListener('input', () => {
      query = search.value;
      renderList();
    });
    const warning = damaged
      ? h('p', { class: 'note' }, icon('warning'), h('span', null, damaged === 1 ? 'Una entrada está dañada y no se puede leer. El resto sí.' : `${damaged} entradas están dañadas y no se pueden leer. El resto sí.`))
      : null;
    clear(body, warning, entries.length > 4 ? h('div', { class: 'search' }, icon('search'), search) : null, countEl, listEl);
    renderList();
  }

  // Decrypted entries never outlive the unlock: drop them and their DOM on every lock,
  // whichever view is showing.
  const forget = () => {
    entries = [];
    query = '';
    clear(listEl);
    clear(body);
  };
  on('wipe', forget);
  on('vault', () => {
    if (!state.vault) forget();
    if (state.view === 'records') void show();
  });
  return { el, show: () => void show() };
}
