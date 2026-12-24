// Primera visita: qué hace (demo en vivo), por qué es privado y si quieres llevar registro.

import { coverFrame, ID1_ASPECT } from '../engine/frame';
import { NOT_LOADED } from '../engine/protocol';
import { clear, errorMessage, h, reducedMotion } from './dom';
import { icon, sealMark, type IconName } from './icons';
import { LatestOnly } from './scheduler';
import { DNI_MODELS, flatten } from '../presets';
import { canvasBlob, specimenCanvas } from './specimen';
import { engine, markText, state, STRENGTH, today } from './state';
import { setupForm } from './vault-ui';

const SEEN_KEY = 'waxseal.intro.v1';
const DEMO_KEY = 'onboarding-demo';
const DEMO = DNI_MODELS.dni4;
const DEMO_COVERS = flatten(DEMO.regions.filter((r) => r.side === 'front' && r.on).map((r) => r.rect));
const DEMO_ANCHORS = flatten(DEMO.anchors.front);

export function introSeen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

function markSeen(): void {
  try {
    localStorage.setItem(SEEN_KEY, '1');
  } catch {
    /* Private mode: the intro will show again next time, which is harmless. */
  }
}

export interface IntroOptions {
  install: (() => Promise<void>) | null;
  onDone: () => void;
}

export function openIntro(opts: IntroOptions): void {
  const app = document.getElementById('app');
  app?.setAttribute('inert', '');
  let index = 0;
  let keepRecords = !state.vaultExists;
  let setup: ReturnType<typeof setupForm> | null = null;

  // ───────────── demo ─────────────
  // Sized to the card now; the specimen is drawn in once it has decoded.
  const demo = h('canvas', { class: 'demo-canvas', width: '1000', height: String(Math.round(1000 / ID1_ASPECT)), role: 'img', 'aria-label': 'El DNI de ejemplo con la marca de agua aplicada' });
  const dctx = demo.getContext('2d');
  let specimen: HTMLCanvasElement | null = null;
  let specimenBlob: Blob | null = null;
  let marked: ImageBitmap | null = null;
  let demoReady = false;
  const runner = new LatestOnly((busy) => demo.parentElement?.toggleAttribute('data-busy', busy));

  const recipient = h('input', { class: 'input input-lg', value: 'Inmobiliaria Sol', maxlength: '60', spellcheck: 'false', 'aria-label': '¿A quién se lo enviarías?' });

  function renderDemo(): void {
    if (!demoReady || !state.previewId || !specimen) return;
    const id = state.previewId;
    const src = specimen;
    runner.request(async () => {
      const render = () => engine.call('preview', {
        key: DEMO_KEY,
        frame: coverFrame(src.width, src.height),
        text: markText(recipient.value.trim() || 'Destinatario', today(), id.shortId),
        seedHex: id.seedHex,
        payloadHex: id.payloadHex,
        redactions: DEMO_COVERS,
        anchors: DEMO_ANCHORS,
        settings: { grayscale: false, normalize: true, intensity: STRENGTH.standard, textScale: 1, microLines: true, grain: true, embedPayload: false },
        maxSide: 1000,
      });
      let bmp: ImageBitmap;
      try {
        bmp = await render().catch(async (err: unknown) => {
          // The engine frees its memory when the page is hidden; load the specimen again.
          if (errorMessage(err) !== NOT_LOADED || !specimenBlob) throw err;
          (await engine.call('load', { key: DEMO_KEY, file: specimenBlob, displayMax: 64 })).display.close();
          return render();
        });
      } catch {
        return; // the demo is decoration: leave the plain specimen on screen
      }
      marked?.close();
      marked = bmp;
      if (!holding) dctx?.drawImage(bmp, 0, 0, demo.width, demo.height);
    }, 80);
  }
  recipient.addEventListener('input', renderDemo);
  recipient.addEventListener('keydown', (e) => e.key === 'Enter' && go(1));

  // Press and hold to compare with the original.
  let holding = false;
  const compare = h('button', { type: 'button', class: 'btn btn-quiet btn-sm compare' }, 'Mantén pulsado para ver el original');
  const showOriginal = (on: boolean) => {
    holding = on;
    if (on && specimen) dctx?.drawImage(specimen, 0, 0, demo.width, demo.height);
    else if (marked) dctx?.drawImage(marked, 0, 0, demo.width, demo.height);
  };
  compare.addEventListener('pointerdown', () => showOriginal(true));
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel'] as const) compare.addEventListener(ev, () => showOriginal(false));
  compare.addEventListener('keydown', (e) => e.key === ' ' && showOriginal(true));
  compare.addEventListener('keyup', (e) => e.key === ' ' && showOriginal(false));

  void specimenCanvas('front', demo.width)
    .then((c) => {
      specimen = c;
      // Stretch to the canvas: the specimen's aspect is within 0.5 % of a real card.
      if (!marked) dctx?.drawImage(c, 0, 0, demo.width, demo.height);
      return canvasBlob(c);
    })
    .then((blob) => {
      specimenBlob = blob;
      return engine.call('load', { key: DEMO_KEY, file: blob, displayMax: 64 });
    })
    .then((r) => {
      r.display.close();
      demoReady = true;
      // Let the plain card register for a beat before the mark appears.
      setTimeout(renderDemo, reducedMotion() ? 0 : 450);
    })
    .catch(() => {});

  // ───────────── panels ─────────────
  const fact = (name: IconName, title: string, text: string) =>
    h('li', { class: 'fact' }, h('span', { class: 'fact-icon' }, icon(name)), h('div', null, h('p', { class: 'fact-title' }, title), h('p', { class: 'fact-text' }, text)));

  function panelWhat(): HTMLElement {
    return h(
      'div',
      { class: 'intro-grid' },
      h('div', { class: 'intro-visual' }, h('div', { class: 'demo' }, demo, h('div', { class: 'stage-busy' })), compare),
      h(
        'div',
        { class: 'intro-copy' },
        h('h1', { class: 'intro-title', id: 'intro-title', tabindex: '-1' }, 'Cada copia de tu DNI, marcada para quien la recibe.'),
        h('p', { class: 'lede' }, 'Si una copia aparece donde no debe, sabrás cuál fue y a quién se la diste.'),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Pruébalo. ¿A quién se lo enviarías?'), recipient),
        h('p', { class: 'hint' }, 'El trazado cambia en cada copia. La firma, el número de soporte y el CAN se tapan solos.'),
      ),
    );
  }

  function panelPrivate(): HTMLElement {
    const install = opts.install
      ? h('button', { type: 'button', class: 'btn', onclick: () => void opts.install?.() }, icon('download'), 'Instalar como app')
      : null;
    return h(
      'div',
      { class: 'intro-single' },
      h('h1', { class: 'intro-title', id: 'intro-title', tabindex: '-1' }, 'Tu DNI no sale de este dispositivo.'),
      h(
        'ul',
        { class: 'facts' },
        fact('noNetwork', 'Sin subidas, por diseño', 'La política de seguridad de la página prohíbe las conexiones de red, así que no se puede enviar nada a ningún sitio, ni siquiera por error.'),
        fact('device', 'Todo en tu navegador', 'Leer la foto, ponerle la marca de agua y generar el PDF ocurre en este dispositivo.'),
        fact('offline', 'Funciona sin conexión', 'Una vez cargada, sigue funcionando con el wifi apagado.'),
      ),
      h('p', { class: 'muted small' }, 'Puedes comprobarlo tú: abre las herramientas para desarrolladores del navegador, ve a la pestaña Red y usa la app.'),
      install,
    );
  }

  function panelRecords(): HTMLElement {
    if (state.vaultExists) {
      return h(
        'div',
        { class: 'intro-single' },
        h('h1', { class: 'intro-title', id: 'intro-title', tabindex: '-1' }, 'El registro ya está activado en este dispositivo.'),
        h('p', { class: 'lede' }, 'Desbloquéalo desde la barra superior cuando lo necesites.'),
      );
    }
    setup = setupForm(undefined, '');
    const option = (value: boolean, title: string, desc: string) => {
      const input = h('input', { type: 'radio', name: 'records', class: 'sr-only', checked: keepRecords === value });
      input.addEventListener('change', () => {
        keepRecords = value;
        form.hidden = !value;
        renderNav();
      });
      return h('label', { class: 'option' }, input, h('span', { class: 'option-text' }, h('span', { class: 'option-title' }, title), h('span', { class: 'option-desc' }, desc)));
    };
    const form = h('div', { class: 'intro-form' }, setup.el);
    form.hidden = !keepRecords;
    return h(
      'div',
      { class: 'intro-single' },
      h('h1', { class: 'intro-title', id: 'intro-title', tabindex: '-1' }, '¿Quieres anotar a quién das cada copia?'),
      h('p', { class: 'lede' }, 'Para rastrear una filtración, waxseal tiene que recordar qué copia fue a dónde. El registro se queda en este dispositivo, cerrado con una contraseña.'),
      h(
        'fieldset',
        { class: 'options' },
        h('legend', { class: 'sr-only' }, 'Registro'),
        option(true, 'Llevar un registro cifrado', 'Recomendado. Te permite saber quién recibió una copia filtrada.'),
        option(false, 'Ahora no', 'No se guarda nada. Las copias llevan igualmente la marca de agua. Puedes activarlo más adelante.'),
      ),
      form,
    );
  }

  const panels = [panelWhat, panelPrivate, panelRecords];

  // ───────────── shell ─────────────
  const progress = h('div', { class: 'intro-progress', 'aria-hidden': 'true' });
  const body = h('div', { class: 'intro-body' });
  const nav = h('div', { class: 'intro-nav' });
  // A modal <dialog>: the page behind is inert, Tab stays inside, and Escape skips.
  const overlay = h(
    'dialog',
    { class: 'intro', 'aria-labelledby': 'intro-title' },
    h(
      'div',
      { class: 'intro-top' },
      h('span', { class: 'brand' }, sealMark('seal brand-seal'), h('span', { class: 'brand-name' }, 'waxseal')),
      progress,
      h('button', { type: 'button', class: 'btn btn-quiet btn-sm', onclick: () => void finish(false) }, 'Saltar'),
    ),
    body,
    nav,
  );

  function renderNav(): void {
    const last = index === panels.length - 1;
    const primary = last ? (keepRecords && !state.vaultExists ? 'Activar el registro y empezar' : 'Empezar') : 'Siguiente';
    const next = h('button', { type: 'button', class: 'btn btn-primary btn-lg', onclick: () => void (last ? finish(true) : go(index + 1)) }, primary, last ? null : icon('arrowRight'));
    clear(
      nav,
      index > 0 ? h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => go(index - 1) }, icon('arrowLeft'), 'Atrás') : h('span'),
      next,
    );
    clear(progress, panels.map((_, i) => h('i', { class: i <= index ? 'on' : '' })));
  }

  function go(i: number): void {
    index = Math.max(0, Math.min(panels.length - 1, i));
    const panel = panels[index]!();
    panel.classList.add('intro-panel');
    clear(body, panel);
    renderNav();
    if (index === 0) {
      if (marked && dctx) dctx.drawImage(marked, 0, 0, demo.width, demo.height);
      queueMicrotask(() => recipient.focus({ preventScroll: true }));
    } else {
      body.querySelector<HTMLElement>('h1')?.focus();
    }
  }

  let finished = false;

  async function finish(fromStart: boolean): Promise<void> {
    if (finished) return;
    if (fromStart && index === panels.length - 1 && keepRecords && !state.vaultExists && setup) {
      const btn = nav.querySelector<HTMLButtonElement>('.btn-primary');
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Preparando…';
      }
      const ok = await setup.submit();
      if (!ok) {
        renderNav();
        return;
      }
    }
    if (finished) return;
    finished = true;
    markSeen();
    runner.cancel();
    marked?.close();
    engine.call('unload', { key: DEMO_KEY }).catch(() => {});
    if (overlay.open) overlay.close();
    overlay.classList.add('leaving');
    setTimeout(() => overlay.remove(), reducedMotion() ? 0 : 180);
    app?.removeAttribute('inert');
    opts.onDone();
  }

  overlay.addEventListener('cancel', (e) => {
    e.preventDefault();
    void finish(false);
  });
  document.body.append(overlay);
  overlay.showModal();
  go(0);
}
