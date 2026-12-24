// Records: the encrypted list of copies made on this device.

import { exportBackup, lastBackupAt } from '../storage/backup';
import type { LedgerEntry } from '../storage/vault';
import { clear, download, errorMessage, h, nextId } from './dom';
import { icon } from './icons';
import { formatDate, on, state } from './state';
import { copyIdButton } from './copy';
import { toast } from './toast';
import { openVaultDialog, startRestore, unlockForm } from './vault-ui';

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
      h('span', { class: 'record-idbox' }, h('code', { class: 'record-id' }, e.shortId), copyIdButton(e.shortId)),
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
        h(
          'div',
          { class: 'blank' },
          h('p', { class: 'lede' }, 'El registro está desactivado.'),
          h('p', { class: 'muted' }, 'Actívalo para guardar una lista cifrada de quién recibió cada copia y poder rastrear una filtración.'),
          h(
            'div',
            { class: 'row-wrap' },
            h('button', { type: 'button', class: 'btn btn-primary', onclick: openVaultDialog }, 'Activar el registro'),
            h('button', { type: 'button', class: 'btn', onclick: () => void startRestore() }, 'Restaurar una copia de seguridad'),
          ),
        ),
      );
      return;
    }
    if (!state.vault) {
      clear(
        body,
        h(
          'div',
          { class: 'blank narrow' },
          h('p', { class: 'lede' }, 'Desbloquéalo para ver adónde fue cada copia.'),
          unlockForm(),
          h('p', { class: 'muted small' }, '¿Vienes de otro dispositivo o navegador? ', h('button', { type: 'button', class: 'link', onclick: () => void startRestore() }, 'Restaurar una copia de seguridad')),
        ),
      );
      return;
    }
    let damaged = 0;
    let lastBackup: number | null = null;
    try {
      ({ entries, damaged } = await state.vault.readEntries());
      lastBackup = await lastBackupAt();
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
    // Copies made since the last backup exist only here: a lost phone or a cleared browser
    // takes them with it.
    const unbacked = entries.filter((e) => lastBackup === null || e.createdAt > lastBackup).length;
    const backupNow = (cls: string) => h('button', { type: 'button', class: cls, onclick: () => void backup() }, icon('download'), 'Descargar copia de seguridad');
    const reminder = unbacked
      ? h(
          'div',
          { class: 'note note-record', 'data-unbacked': String(unbacked) },
          icon('warning'),
          h(
            'div',
            { class: 'note-body' },
            h(
              'span',
              null,
              h('strong', null, unbacked === 1 ? 'Una copia anotada no está en ninguna copia de seguridad. ' : `${unbacked} copias anotadas no están en ninguna copia de seguridad. `),
              `Si pierdes este dispositivo o se borran los datos del navegador, no podrás saber quién ${unbacked === 1 ? 'la recibió' : 'las recibió'}.`,
            ),
            backupNow('btn btn-sm'),
          ),
        )
      : null;
    const titleId = nextId('backup');
    const backupCard = h(
      'section',
      { class: 'backup', 'aria-labelledby': titleId },
      h('h2', { class: 'backup-title', id: titleId }, 'Copia de seguridad'),
      h('p', { 'data-last-backup': lastBackup ? 'yes' : 'never' }, lastBackup ? `Última copia de seguridad: ${formatDate(new Date(lastBackup).toISOString().slice(0, 10))}.` : 'Todavía no has hecho ninguna copia de seguridad.'),
      h(
        'p',
        { class: 'muted small' },
        'Para no perder el registro si cambias de móvil o de navegador. El archivo va cifrado con la contraseña del registro: sin ella no se puede leer. Guárdalo fuera de este dispositivo, por ejemplo en tu nube o tu correo. No incluye el DNI guardado.',
      ),
      h('div', { class: 'row-wrap' }, backupNow('btn'), h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => void startRestore() }, 'Restaurar desde un archivo')),
    );
    clear(body, warning, reminder, entries.length > 4 ? h('div', { class: 'search' }, icon('search'), search) : null, countEl, listEl, backupCard);
    renderList();
  }

  async function backup(): Promise<void> {
    const vault = state.vault;
    if (!vault) return;
    try {
      const { blob, name } = await exportBackup(vault);
      download(blob, name);
      toast('Copia de seguridad descargada. Guárdala fuera de este dispositivo.');
      await show();
    } catch (err) {
      toast(`No se ha podido hacer la copia de seguridad: ${errorMessage(err)}.`, 'error');
    }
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
