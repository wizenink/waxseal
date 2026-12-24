// Records (vault) lifecycle: setup, unlock, lock, erase. Plus the dialog and the
// inline forms reused by onboarding and the Records view.

import { wipeDrafts } from '../storage/draft';
import { Vault, WrongPassphraseError } from '../storage/vault';
import { forgetCamera } from './camera';
import { clear, errorMessage, h } from './dom';
import { icon } from './icons';
import { passphraseField } from './passphrase';
import { emit, state, wipeSession } from './state';
import { toast } from './toast';

const IDLE_LOCK_MS = 15 * 60_000;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function armIdleLock(): void {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (!state.vault) return;
    // Never pull the key out from under an export that is writing its record.
    if (state.busy) return armIdleLock();
    lockVault();
    toast('Registro bloqueado tras 15 minutos sin actividad. Las fotos abiertas se han borrado de la memoria.');
  }, IDLE_LOCK_MS);
}
for (const ev of ['pointerdown', 'keydown'] as const) {
  addEventListener(ev, () => state.vault && armIdleLock(), { passive: true });
}

export async function refreshVaultFlags(): Promise<void> {
  state.vaultExists = await Vault.exists();
  state.savedCard = await Vault.hasSavedCard();
}

export async function createVault(passphrase: string): Promise<void> {
  state.vault = await Vault.create(passphrase);
  state.vaultExists = true;
  armIdleLock();
  emit('vault');
}

export async function unlockVault(passphrase: string): Promise<void> {
  state.vault = await Vault.unlock(passphrase);
  armIdleLock();
  emit('vault');
}

/** Locks the records and clears every photo and decrypted entry from this tab. */
export function lockVault(): void {
  state.vault?.lock();
  state.vault = null;
  clearTimeout(idleTimer);
  wipeSession();
  emit('vault');
}

export async function eraseEverything(): Promise<void> {
  lockVault();
  await Vault.destroy();
  await wipeDrafts();
  forgetCamera();
  state.vaultExists = false;
  state.savedCard = false;
  emit('vault');
}

/** A button that shows a pending label while `task` runs and re-enables afterwards. */
function busyButton(label: string, pendingLabel: string, cls: string, task: () => Promise<void>): HTMLButtonElement {
  const btn = h('button', { type: 'submit', class: cls }, label);
  btn.dataset.label = label;
  btn.dataset.pending = pendingLabel;
  btn.addEventListener('click', async (e) => {
    e.preventDefault();
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = pendingLabel;
    try {
      await task();
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  });
  return btn;
}

export function unlockForm(onDone?: () => void): HTMLElement {
  const pass = passphraseField({ confirm: false, autocomplete: 'current-password' });
  const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const submit = busyButton('Desbloquear', 'Desbloqueando…', 'btn btn-primary', async () => {
    error.hidden = true;
    try {
      await unlockVault(pass.value());
      onDone?.();
    } catch (err) {
      error.textContent = err instanceof WrongPassphraseError ? 'Esa contraseña no es correcta.' : errorMessage(err);
      error.hidden = false;
      pass.input.select();
    }
  });
  queueMicrotask(() => pass.input.focus());
  return h('form', { class: 'stack' }, h('input', { type: 'text', autocomplete: 'username', value: 'waxseal', hidden: true, 'aria-hidden': 'true' }), pass.el, error, h('div', { class: 'row-end' }, submit));
}

export function setupForm(onDone?: () => void, submitLabel = 'Activar el registro'): { el: HTMLElement; submit: () => Promise<boolean> } {
  const pass = passphraseField({ confirm: true, autocomplete: 'new-password', label: 'Elige una contraseña' });
  const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const run = async (): Promise<boolean> => {
    const problem = pass.validate();
    if (problem) {
      error.textContent = problem;
      error.hidden = false;
      return false;
    }
    error.hidden = true;
    try {
      await createVault(pass.value());
      onDone?.();
      return true;
    } catch (err) {
      error.textContent = errorMessage(err);
      error.hidden = false;
      return false;
    }
  };
  const el = h(
    'form',
    { class: 'stack' },
    h('input', { type: 'text', autocomplete: 'username', value: 'waxseal', hidden: true, 'aria-hidden': 'true' }),
    pass.el,
    h('p', { class: 'note' }, icon('warning'), h('span', null, 'Guárdala en un lugar seguro. No se puede recuperar y sin ella no podrás abrir el registro.')),
    error,
  );
  if (submitLabel) {
    el.append(h('div', { class: 'row-end' }, busyButton(submitLabel, 'Preparando…', 'btn btn-primary', async () => void (await run()))));
  }
  return { el, submit: run };
}

// ───────────── dialog ─────────────

let dialog: HTMLDialogElement | null = null;

function dialogShell(title: string, ...body: HTMLElement[]): HTMLElement {
  return h(
    'div',
    { class: 'sheet-inner' },
    h(
      'div',
      { class: 'sheet-head' },
      h('h2', { class: 'sheet-title', id: 'sheet-title' }, title),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Cerrar', onclick: () => dialog?.close() }, icon('x')),
    ),
    ...body,
  );
}

function confirmErase(): void {
  if (!dialog) return;
  clear(
    dialog,
    dialogShell(
      '¿Borrarlo todo?',
      h('p', null, 'Se borrarán de este navegador el registro y el DNI guardado, si lo hay.'),
      h('p', { class: 'muted' }, 'Las copias que ya enviaste conservan su marca de agua, pero no podrás consultar quién las recibió.'),
      h(
        'div',
        { class: 'row-end' },
        h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => openVaultDialog() }, 'Cancelar'),
        busyButton('Borrarlo todo', 'Borrando…', 'btn btn-danger', async () => {
          try {
            await eraseEverything();
            dialog?.close();
            toast('Se ha borrado todo lo que waxseal guardaba en este dispositivo.');
          } catch (err) {
            toast(errorMessage(err), 'error');
          }
        }),
      ),
    ),
  );
}

/**
 * Opens the registro dialog for its current state: set up, unlock, or manage. `onReady`
 * runs once the registro is set up or unlocked from this dialog (not if it is closed).
 * Also used directly as a click handler, so anything but a function is ignored.
 */
export function openVaultDialog(onReady?: unknown): void {
  const ready = typeof onReady === 'function' ? (onReady as () => void) : undefined;
  if (!dialog) {
    dialog = h('dialog', { class: 'sheet', 'aria-labelledby': 'sheet-title' });
    document.body.append(dialog);
  }
  const close = () => dialog?.close();
  let content: HTMLElement;
  if (!state.vaultExists) {
    content = dialogShell(
      'Activar el registro',
      h('p', null, 'waxseal guardará una lista de las copias que hagas (para quién, cuándo y su ID) para que puedas averiguar de dónde salió una filtración.'),
      h('p', { class: 'muted' }, 'La lista se queda en este navegador, cifrada con tu contraseña.'),
      setupForm(() => {
        close();
        toast('Registro activado.');
        ready?.();
      }).el,
    );
  } else if (!state.vault) {
    content = dialogShell(
      'Desbloquear el registro',
      unlockForm(() => {
        close();
        ready?.();
      }),
      h('p', { class: 'muted small' }, '¿La has olvidado? ', h('button', { type: 'button', class: 'link', onclick: confirmErase }, 'Borrar el registro y empezar de cero')),
    );
  } else {
    content = dialogShell(
      'Registro desbloqueado',
      h('p', null, 'Se vuelve a bloquear al cerrar esta pestaña o tras 15 minutos sin actividad. Al bloquearse, las fotos abiertas se borran de la memoria.'),
      state.savedCard
        ? h(
            'div',
            { class: 'note note-quiet' },
            icon('card'),
            h(
              'span',
              null,
              'Tienes un DNI guardado, cifrado, en este dispositivo. ',
              h(
                'button',
                {
                  type: 'button',
                  class: 'link',
                  onclick: async () => {
                    try {
                      await state.vault?.clearSourceImages();
                      state.savedCard = false;
                      emit('vault');
                      toast('DNI guardado eliminado. El registro de copias sigue intacto.');
                      openVaultDialog();
                    } catch (err) {
                      toast(errorMessage(err), 'error');
                    }
                  },
                },
                'Olvidar el DNI guardado',
              ),
            ),
          )
        : h('span'),
      h(
        'div',
        { class: 'row-between' },
        h('button', { type: 'button', class: 'btn btn-quiet btn-danger-text', onclick: confirmErase }, 'Borrarlo todo'),
        h('button', { type: 'button', class: 'btn', onclick: () => (lockVault(), close()) }, icon('lock'), 'Bloquear ahora'),
      ),
    );
  }
  clear(dialog, content);
  if (!dialog.open) dialog.showModal();
}
