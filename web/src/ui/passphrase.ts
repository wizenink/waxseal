// Passphrase field with a strength meter and optional confirmation.

import { MIN_PASSPHRASE, passphraseProblem } from '../storage/vault';
import { h, nextId } from './dom';

interface Strength {
  score: 0 | 1 | 2 | 3;
  label: string;
}

/**
 * A deliberately simple estimate: character-pool entropy, with multi-word phrases
 * credited per word, and penalties for repeats and sequences. Good enough to steer
 * people away from "password123", not a security guarantee.
 */
export function estimate(p: string): Strength {
  if (passphraseProblem(p)) return { score: 0, label: `Al menos ${MIN_PASSPHRASE} caracteres` };
  p = p.normalize('NFKC');
  let pool = 0;
  if (/[a-z]/.test(p)) pool += 26;
  if (/[A-Z]/.test(p)) pool += 26;
  if (/\d/.test(p)) pool += 10;
  if (/[^a-zA-Z\d\s]/.test(p)) pool += 33;
  let bits = p.length * Math.log2(Math.max(pool, 10));
  const words = p.trim().split(/\s+/).filter((w) => w.length >= 3);
  if (words.length >= 3) bits = Math.max(bits * 0.6, words.length * 12);
  if (/(.)\1{2,}/.test(p)) bits -= 15;
  if (/(0123|1234|2345|abcd|qwer|asdf|password|contraseña)/i.test(p)) bits -= 25;
  if (bits < 45) return { score: 1, label: 'Fácil de adivinar' };
  if (bits < 65) return { score: 2, label: 'Aceptable' };
  return { score: 3, label: 'Segura' };
}

export interface PassphraseField {
  el: HTMLElement;
  input: HTMLInputElement;
  value(): string;
  /** Returns an error message, or null when acceptable. */
  validate(): string | null;
}

export function passphraseField(opts: { confirm: boolean; autocomplete: 'new-password' | 'current-password'; label?: string }): PassphraseField {
  const id = nextId('pass');
  const input = h('input', { id, type: 'password', class: 'input input-revealable', autocomplete: opts.autocomplete, spellcheck: 'false', autocapitalize: 'off' });
  let confirm: HTMLInputElement | null = null;
  // Typing a long passphrase twice on a phone keyboard, unseen, ends in mismatches. One
  // switch shows both fields.
  const reveal = h('button', { type: 'button', class: 'input-reveal', 'aria-pressed': 'false', 'aria-controls': id }, 'Mostrar');
  reveal.addEventListener('click', () => {
    const show = input.type === 'password';
    for (const el of [input, confirm]) if (el) el.type = show ? 'text' : 'password';
    reveal.setAttribute('aria-pressed', String(show));
    reveal.textContent = show ? 'Ocultar' : 'Mostrar';
  });
  const field = h('div', { class: 'field' }, h('label', { for: id }, opts.label ?? 'Contraseña'), h('div', { class: 'input-wrap' }, input, reveal));

  const meter = h('div', { class: 'meter', 'data-score': '0', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
  const meterLabel = h('span', { class: 'meter-label' }, `Al menos ${MIN_PASSPHRASE} caracteres`);

  if (opts.confirm) {
    const cid = nextId('pass');
    confirm = h('input', { id: cid, type: 'password', class: 'input', autocomplete: 'new-password', spellcheck: 'false', autocapitalize: 'off' });
    reveal.setAttribute('aria-controls', `${id} ${cid}`);
    field.append(h('div', { class: 'meter-row' }, meter, meterLabel));
    input.addEventListener('input', () => {
      const s = estimate(input.value);
      meter.dataset.score = String(s.score);
      meterLabel.textContent = s.label;
    });
  }

  const el = h('div', { class: 'stack-sm' }, field);
  if (confirm) {
    el.append(h('div', { class: 'field' }, h('label', { for: confirm.id }, 'Repítela'), confirm));
  }

  return {
    el,
    input,
    value: () => input.value,
    validate() {
      const problem = passphraseProblem(input.value);
      if (problem === 'blank') return 'La contraseña no puede ser solo espacios.';
      if (problem === 'short') return `Usa al menos ${MIN_PASSPHRASE} caracteres.`;
      if (confirm && confirm.value !== input.value) return 'Las dos contraseñas no coinciden.';
      return null;
    },
  };
}
