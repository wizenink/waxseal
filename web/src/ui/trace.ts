// Trace a leak: read the hidden ID from a found copy and look it up in the records.

import type { AnalyzeResult } from '../engine/protocol';
import type { LedgerEntry } from '../storage/vault';
import { assess, MIN_PAYLOAD_CONFIDENCE, type Assessment, type Match } from '../verify';
import { clear, errorMessage, explain, h, pickFile, revokeUrl } from './dom';
import { icon } from './icons';
import { engine, formatDate, on, state } from './state';
import { openVaultDialog } from './vault-ui';

const isPdf = (f: File) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);

export function createTrace(): { el: HTMLElement; show(): void } {
  const result = h('div', { class: 'trace-result', 'aria-live': 'polite' });
  const preview = h('img', { class: 'trace-thumb', alt: 'La imagen que se está comprobando', hidden: true });
  let previewUrl: string | null = null;
  let last: { file: File; list: AnalyzeResult[]; pdf: boolean; keyed: boolean } | null = null;

  const choose = h('button', { type: 'button', class: 'btn btn-primary', onclick: async () => {
    const f = await pickFile('image/*,application/pdf');
    if (f) void analyze(f);
  } }, icon('upload'), 'Elegir archivo');
  const drop = h(
    'div',
    { class: 'drop drop-inline' },
    h('p', { class: 'drop-title' }, 'Suelta aquí la copia que has encontrado'),
    h('p', { class: 'drop-hint' }, 'El PDF o la imagen tal cual te llegó. Si solo tienes una captura, recórtala para que se vea una sola cara del DNI.'),
    h('div', { class: 'drop-actions' }, choose),
  );

  const el = h(
    'section',
    { class: 'page' },
    h('h1', { class: 'page-title' }, 'Rastrear una filtración'),
    h('p', { class: 'lede page-lede' }, '¿Has encontrado una copia de tu DNI donde no debería estar? waxseal lee su código oculto y lo compara con tu registro. La imagen solo se lee, nunca se guarda.'),
    h('div', { class: 'trace-grid' }, drop, h('div', { class: 'trace-out' }, preview, result)),
  );

  drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.stopPropagation();
    drop.classList.add('over');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    drop.classList.remove('over');
    const f = e.dataTransfer?.files[0];
    if (f) void analyze(f);
  });
  document.addEventListener('paste', (e) => {
    if (state.view !== 'trace') return;
    const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith('image/') || isPdf(x));
    if (f) {
      e.preventDefault();
      void analyze(f);
    }
  });

  function dropPreview(): void {
    if (previewUrl) revokeUrl(previewUrl);
    previewUrl = null;
  }
  // The <img> keeps its decoded pixels; the URL itself is only needed until then.
  preview.addEventListener('load', dropPreview);
  preview.addEventListener('error', dropPreview);

  async function analyze(file: File, quiet = false): Promise<void> {
    if (!quiet) showPreview(file);
    const pdf = isPdf(file);
    if (!quiet) clear(result, h('p', { class: 'muted' }, pdf ? 'Leyendo el PDF…' : 'Leyendo la imagen…'));
    const session = state.session;
    // Copies made with a vault hide their code in that vault's secret layout.
    const salt = state.vault?.secretSalt;
    try {
      const list = await engine.call('analyze', { file, pdf, salt });
      if (session !== state.session) return;
      last = { file, list, pdf, keyed: !!salt };
      await render();
    } catch (err) {
      if (session === state.session) clear(result, h('p', { class: 'form-error' }, `No se ha podido leer ${pdf ? 'el PDF' : 'la imagen'}: ${explain(err)}`));
    }
  }

  function showPreview(file: File): void {
    dropPreview();
    const pdf = isPdf(file);
    if (pdf) {
      preview.removeAttribute('src');
      preview.hidden = true;
    } else {
      previewUrl = URL.createObjectURL(file);
      preview.src = previewUrl;
      preview.hidden = false;
    }
  }

  function evidence(m: Match, a: AnalyzeResult): HTMLElement {
    const items: string[] = [];
    if (m.payload !== null) items.push(`Código oculto leído con un ${Math.round(a.payloadConfidence * 100)} % de confianza; difieren ${m.payload} de 64 bits.`);
    items.push(`Huella visual: difieren ${m.phash} de 64 bits respecto al ${m.side === 'front' ? 'anverso' : 'reverso'} que exportaste.`);
    return h('ul', { class: 'evidence' }, items.map((t) => h('li', null, t)));
  }

  function verdict(kind: 'match' | 'maybe' | 'none' | 'info', title: string, ...rest: (HTMLElement | string | null)[]): HTMLElement {
    return h('div', { class: `verdict verdict-${kind}` }, h('p', { class: 'verdict-title' }, title), ...rest);
  }

  const ORDER: Record<Assessment['kind'], number> = { id: 0, one: 1, ambiguous: 2, none: 3 };

  /** A PDF can hold several images (both sides): judge each, keep the most conclusive. */
  function judge(list: AnalyzeResult[], entries: LedgerEntry[]): { a: AnalyzeResult; v: Assessment } | null {
    let pick: { a: AnalyzeResult; v: Assessment } | null = null;
    for (const a of list) {
      const v = assess(a, entries);
      if (!pick || ORDER[v.kind] < ORDER[pick.v.kind] || (v.kind === pick.v.kind && a.payloadConfidence > pick.a.payloadConfidence)) pick = { a, v };
    }
    return pick;
  }

  async function render(): Promise<void> {
    if (!last) return;
    const entries: LedgerEntry[] = state.vault ? await state.vault.entries() : [];
    const pick = judge(last.list, entries);
    if (!pick) {
      clear(result, verdict('none', 'No se ha encontrado ninguna imagen.', h('p', null, 'Este PDF no contiene imágenes que se puedan analizar. Prueba con una captura de la tarjeta.')));
      return;
    }
    const { a, v } = pick;
    const found = a.payloadConfidence >= MIN_PAYLOAD_CONFIDENCE;
    const source = last.pdf ? h('p', { class: 'muted small' }, `PDF: ${last.list.length === 1 ? 'se ha analizado su imagen' : `se han analizado sus ${last.list.length} imágenes`}.`) : null;

    if (v.kind === 'id') {
      clear(
        result,
        verdict(
          'match',
          `Es la copia que hiciste para ${v.match.entry.entity}.`,
          h('p', { class: 'verdict-sub' }, `${formatDate(v.match.entry.date)} · ID de la copia `, h('code', null, v.match.entry.shortId)),
          evidence(v.match, a),
          source,
        ),
      );
      return;
    }
    if (found && !state.vault) {
      clear(
        result,
        verdict(
          'info',
          `Parece llevar el código ${a.payloadShortId}`,
          h('p', null, state.vaultExists ? 'Desbloquea el registro para ver quién recibió esta copia.' : 'En este dispositivo no hay registro, así que no hay dónde buscarlo. El ID también aparece impreso en la marca de agua visible.'),
          h('p', { class: 'muted small' }, 'Sin el registro no se puede confirmar que esta copia la hicieras tú: solo se ha leído un código.'),
          state.vaultExists ? h('button', { type: 'button', class: 'btn', onclick: openVaultDialog }, icon('unlock'), 'Desbloquear el registro') : null,
        ),
      );
      return;
    }
    if (found) {
      clear(result, verdict('info', `Parece llevar el código ${a.payloadShortId}`, h('p', null, 'No está en tu registro. Puede que se hiciera en otro dispositivo, que se borrara su entrada o que sea una lectura errónea.'), source));
      return;
    }
    if (!state.vault && state.vaultExists) {
      clear(
        result,
        verdict(
          'info',
          'Desbloquea el registro para leer el código oculto.',
          h('p', null, 'Las copias hechas con el registro esconden su código de una forma que solo tu registro sabe leer. Así nadie puede localizarlo para borrarlo o cambiarlo por el de otra copia.'),
          h('button', { type: 'button', class: 'btn', onclick: openVaultDialog }, icon('unlock'), 'Desbloquear el registro'),
          source,
        ),
      );
      return;
    }
    const noId = 'No se ha podido leer el código oculto, normalmente porque la imagen está recortada, girada o fotografiada de una pantalla.';
    if (v.kind === 'one') {
      const m = v.match;
      clear(
        result,
        verdict(
          'maybe',
          m.verdict === 'strong' ? `Probablemente es la copia que hiciste para ${m.entry.entity}.` : `Podría ser la copia que hiciste para ${m.entry.entity}.`,
          h('p', null, `${noId} La coincidencia se basa en el parecido visual, y no tienes otras copias anotadas de esta misma foto con las que confundirla.`),
          evidence(m, a),
          source,
        ),
      );
      return;
    }
    if (v.kind === 'ambiguous') {
      clear(
        result,
        verdict(
          'maybe',
          'Es una copia de tu DNI, pero no se puede saber de cuál.',
          h('p', null, `${noId} Sin él, todas las copias hechas con la misma foto se parecen demasiado entre sí. Estas son las que encajan:`),
          h('ul', { class: 'evidence' }, v.candidates.map((m) => h('li', null, `${m.entry.entity}, ${formatDate(m.entry.date)} · `, h('code', null, m.entry.shortId)))),
          h('p', { class: 'muted small' }, 'Busca el ID de la copia en la marca de agua visible: es lo que las distingue.'),
          source,
        ),
      );
      return;
    }
    clear(
      result,
      verdict(
        'none',
        'Sin coincidencias.',
        h('p', null, state.vault ? 'No tiene código oculto y nada de tu registro se le parece.' : 'No se ha encontrado ningún código oculto.'),
        h('p', { class: 'muted' }, 'Si la imagen está muy recortada o fotografiada de una pantalla, el código oculto no se puede leer. Busca el ID de la copia en la marca de agua visible.'),
        source,
      ),
    );
  }

  on('vault', () => {
    if (!last) return;
    // Unlocking makes the vault's secret layout readable: read the file again with it.
    if (state.vault && !last.keyed) void analyze(last.file, true);
    else render().catch((err) => clear(result, h('p', { class: 'form-error' }, errorMessage(err))));
  });
  on('wipe', () => {
    dropPreview();
    preview.removeAttribute('src');
    preview.hidden = true;
    last = null;
    clear(result);
  });
  return { el, show: () => {} };
}
