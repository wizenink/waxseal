// App shell: header, views, footer, routing, first-run intro, offline support.

import './styles.css';
import { createCompose } from './ui/compose';
import { h } from './ui/dom';
import { icon, sealMark } from './ui/icons';
import { purgeExpiredDrafts } from './storage/draft';
import { introSeen, openIntro } from './ui/onboarding';
import { createRecords } from './ui/records';
import { emit, engine, on, state, type View } from './ui/state';
import { mountToasts } from './ui/toast';
import { createTrace } from './ui/trace';
import { openVaultDialog, refreshVaultFlags } from './ui/vault-ui';

/** Where the code lives, for anyone who wants to read or check it. */
const SOURCE_URL = 'https://github.com/wizenink/waxseal';

// ───────────── install prompt (Chromium) ─────────────
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
}
let installEvent: InstallPromptEvent | null = null;
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvent = e as InstallPromptEvent;
});
const install = () =>
  installEvent
    ? async () => {
        await installEvent?.prompt();
        installEvent = null;
      }
    : null;

// ───────────── shell ─────────────
const VIEWS: Record<View, string> = { new: 'Nueva copia', records: 'Registro', trace: 'Rastrear' };

function vaultPill(): HTMLButtonElement {
  const btn = h('button', { type: 'button', class: 'pill', onclick: openVaultDialog });
  const render = () => {
    const [name, text, mode] = state.vault
      ? (['unlock', 'Registro activo', 'on'] as const)
      : state.vaultExists
        ? (['lock', 'Registro bloqueado', 'locked'] as const)
        : (['lock', 'Sin registro', 'off'] as const);
    btn.dataset.state = mode;
    btn.replaceChildren(icon(name), h('span', null, text));
  };
  on('vault', render);
  render();
  return btn;
}

function navLink(view: View): HTMLAnchorElement {
  const a = h('a', { href: `#${view}`, class: 'nav-link' }, VIEWS[view]);
  const render = () => {
    if (state.view === view) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  };
  on('view', render);
  render();
  return a;
}

function startIntro(): void {
  openIntro({ install: install(), onDone: () => emit('vault') });
}

/**
 * A <meta> CSP can't set frame-ancestors, and not every static host sends headers, so refuse
 * to run inside someone else's frame (clickjacking over the redaction controls).
 */
function framed(): boolean {
  try {
    return window.top !== window.self;
  } catch {
    return true;
  }
}

async function boot(): Promise<void> {
  if (framed()) {
    document.body.append(h('p', { class: 'noscript' }, 'waxseal no funciona dentro de otra página. Ábrelo directamente en una pestaña.'));
    return;
  }
  await refreshVaultFlags().catch(() => {});
  // Drafts of tabs that were closed mid-way (see storage/draft.ts).
  void purgeExpiredDrafts().catch(() => {});
  try {
    state.previewId = await engine.call('identity', { entity: 'preview', timestampMs: 0, salt: state.sessionSalt });
  } catch {
    /* Previews will show without an ID; exports derive their own. */
  }

  const compose = createCompose();
  const records = createRecords();
  const trace = createTrace();
  const views: Record<View, HTMLElement> = { new: compose, records: records.el, trace: trace.el };

  const main = h('main', { class: 'main', id: 'main' }, Object.values(views));
  const app = h(
    'div',
    { class: 'app', id: 'app' },
    h('a', { class: 'skip', href: '#main' }, 'Saltar al contenido'),
    h(
      'header',
      { class: 'bar' },
      h(
        'div',
        { class: 'bar-inner' },
        h('a', { class: 'brand', href: '#new', 'aria-label': 'waxseal, nueva copia' }, sealMark('seal brand-seal'), h('span', { class: 'brand-name' }, 'waxseal')),
        h('nav', { class: 'nav', 'aria-label': 'Secciones' }, navLink('new'), navLink('records'), navLink('trace')),
        vaultPill(),
      ),
    ),
    main,
    h(
      'footer',
      { class: 'foot' },
      h(
        'div',
        { class: 'foot-inner' },
        h('p', { class: 'foot-claim' }, icon('noNetwork'), h('span', null, 'Funciona enteramente en el navegador. Esta página no tiene permiso para conectarse a la red.')),
        h(
          'div',
          { class: 'foot-links' },
          h('button', { type: 'button', class: 'link', onclick: startIntro }, 'Cómo funciona'),
          h('a', { class: 'link foot-source', href: SOURCE_URL, target: '_blank', rel: 'noopener noreferrer' }, icon('code'), 'Código fuente'),
        ),
      ),
    ),
  );
  document.body.append(app, mountToasts());

  const route = () => {
    const v = location.hash.slice(1) as View;
    state.view = v in VIEWS ? v : 'new';
    for (const [name, el] of Object.entries(views)) el.hidden = name !== state.view;
    document.title = state.view === 'new' ? 'waxseal' : `${VIEWS[state.view]} · waxseal`;
    if (state.view === 'records') records.show();
    if (state.view === 'trace') trace.show();
    emit('view');
  };
  addEventListener('hashchange', () => {
    route();
    scrollTo({ top: 0 });
  });
  route();

  if (!introSeen()) startIntro();
  // Test builds only (vite build --mode test): lets the browser tests inspect engine memory.
  if (import.meta.env.MODE === 'test') Object.assign(window, { __waxseal: { engine, state } });
}

void boot();

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('./sw.js').catch(() => {
    /* Offline support is optional; the app works without it. */
  });
}
