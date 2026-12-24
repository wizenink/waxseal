// Stroke icons on a 24px grid, drawn for this app. Styled by `.icon` in CSS.

const PATHS = {
  upload: '<path d="M12 15V4M7.5 8.5 12 4l4.5 4.5"/><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  camera: '<path d="M4 8h3l1.5-2h7L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  rotateLeft: '<path d="M4 4v5h5"/><path d="M5 9a7.5 7.5 0 1 1 1.3 8"/>',
  rotateRight: '<path d="M20 4v5h-5"/><path d="M19 9a7.5 7.5 0 1 0-1.3 8"/>',
  zoomIn: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4M8.5 11h5M11 8.5v5"/>',
  zoomOut: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4M8.5 11h5"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="1.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  unlock: '<rect x="5" y="11" width="14" height="9" rx="1.5"/><path d="M8 11V8a4 4 0 0 1 7.6-1.8"/>',
  check: '<path d="M5 12.5 10 17 19 7"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  download: '<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5"/><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  share: '<path d="M12 14V3.5M8 7.5l4-4 4 4"/><path d="M8 10.5H6.5a1.5 1.5 0 0 0-1.5 1.5v7a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-7a1.5 1.5 0 0 0-1.5-1.5H16"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/>',
  arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  arrowLeft: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  trash: '<path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13"/>',
  card: '<rect x="3" y="5.5" width="18" height="13" rx="2"/><circle cx="8.5" cy="11" r="2"/><path d="M6 15.5h5M14 10h4M14 13h4"/>',
  sheet: '<path d="M6 2.5h12v19H6z"/><rect x="8.5" y="5" width="7" height="4.5" rx=".6"/><rect x="8.5" y="11.5" width="7" height="4.5" rx=".6"/>',
  image: '<rect x="3.5" y="5" width="17" height="14" rx="1.5"/><circle cx="9" cy="10" r="1.6"/><path d="m4 17 5-4.5 4 3.5 3-2.5 4 3.5"/>',
  device: '<rect x="6.5" y="2.5" width="11" height="19" rx="2"/><path d="M10.5 18.5h3"/>',
  noNetwork: '<path d="M3 3l18 18"/><path d="M8.6 16a5 5 0 0 1 6.2-.6M5.2 12.6a10 10 0 0 1 4.3-2.4M18.8 12.6a10 10 0 0 0-2-1.4M2 9a15 15 0 0 1 4.2-2.6M22 9a15 15 0 0 0-10.6-4"/><path d="M12 19.5h.01"/>',
  offline: '<path d="M4 14.5a4 4 0 0 1 1.7-7.6 6 6 0 0 1 11.4 1.6A3.5 3.5 0 0 1 19 15"/><path d="M12 11v9M8.5 16.5 12 20l3.5-3.5"/>',
  warning: '<path d="M12 4 2.8 20h18.4z"/><path d="M12 10v4.5M12 17.5v.01"/>',
  flash: '<path d="M13 3 6 13.5h5.5L10.5 21 18 10.5h-5.5z"/>',
  switchCamera: '<path d="M4 8h3l1.5-2h7L17 8h3v11H4z"/><path d="M9 13.5a3 3 0 0 0 5.2 2M15 12.5a3 3 0 0 0-5.2-2"/><path d="M14.5 17.2v-1.9h-1.9M9.5 8.8v1.9h1.9"/>',
  code: '<path d="m8.5 7-5 5 5 5M15.5 7l5 5-5 5"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="1.5"/><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.8v.01"/>',
} as const;

export type IconName = keyof typeof PATHS;
const NS = 'http://www.w3.org/2000/svg';

export function icon(name: IconName, cls = 'icon'): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = PATHS[name];
  return svg;
}

/** The waxseal mark: an irregular wax disc with an impressed ring and "w". */
export function sealMark(cls = 'seal'): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = SEAL_SVG;
  return svg;
}

// Generated once (see assets/icon.svg); the disc outline is a sum of low-frequency sines
// so it reads as poured wax rather than a perfect circle.
export const SEAL_SVG =
  '<path class="seal-wax" d="M60.14 32.00 L60.35 33.49 L60.19 34.96 L59.67 36.38 L58.89 37.72 L58.02 38.97 L57.19 40.18 L56.49 41.40 L55.93 42.65 L55.43 43.94 L54.88 45.21 L54.19 46.41 L53.32 47.49 L52.29 48.43 L51.18 49.27 L50.06 50.06 L48.99 50.87 L47.99 51.74 L47.00 52.65 L46.00 53.56 L44.94 54.41 L43.81 55.18 L42.64 55.89 L41.44 56.58 L40.23 57.33 L39.01 58.16 L37.75 59.04 L36.41 59.84 L34.99 60.43 L33.50 60.67 L32.00 60.48 L30.54 59.88 L29.16 59.00 L27.88 58.01 L26.67 57.07 L25.49 56.29 L24.30 55.69 L23.08 55.24 L21.83 54.83 L20.59 54.40 L19.35 53.91 L18.13 53.36 L16.90 52.79 L15.62 52.22 L14.30 51.66 L12.96 51.04 L11.68 50.30 L10.54 49.38 L9.61 48.27 L8.92 46.99 L8.41 45.62 L8.00 44.23 L7.56 42.88 L7.03 41.59 L6.41 40.32 L5.77 39.03 L5.24 37.69 L4.96 36.28 L4.98 34.84 L5.29 33.40 L5.81 32.00 L6.40 30.66 L6.93 29.36 L7.34 28.09 L7.63 26.82 L7.84 25.53 L8.05 24.22 L8.31 22.91 L8.61 21.59 L8.92 20.24 L9.21 18.84 L9.48 17.37 L9.76 15.84 L10.15 14.31 L10.75 12.87 L11.65 11.65 L12.84 10.73 L14.29 10.12 L15.86 9.79 L17.45 9.60 L18.97 9.42 L20.36 9.15 L21.64 8.74 L22.87 8.22 L24.10 7.69 L25.36 7.23 L26.66 6.89 L27.99 6.67 L29.32 6.51 L30.66 6.35 L32.00 6.15 L33.37 5.93 L34.76 5.75 L36.17 5.68 L37.57 5.80 L38.94 6.11 L40.27 6.56 L41.57 7.06 L42.90 7.51 L44.28 7.90 L45.72 8.24 L47.17 8.65 L48.54 9.23 L49.75 10.08 L50.70 11.23 L51.38 12.62 L51.83 14.15 L52.15 15.68 L52.47 17.13 L52.87 18.45 L53.40 19.65 L54.03 20.78 L54.71 21.89 L55.39 23.02 L56.05 24.19 L56.70 25.38 L57.39 26.60 L58.13 27.86 L58.90 29.17 L59.61 30.55Z"/>' +
  '<circle class="seal-ring" cx="32" cy="32" r="18.5"/>' +
  '<path class="seal-w" d="M21.5 25.5 25 38.5 32 29.5 39 38.5 42.5 25.5"/>';

// Schematic thumbnails for the DNI model picker: just enough layout to tell them apart
// (where the photo, chip and flag sit), not a reproduction of the card.
const MODEL_ART = {
  dni4:
    '<rect x="1" y="1" width="46" height="29" rx="3"/><rect class="fill" x="4" y="4" width="6" height="4" rx=".5"/>' +
    '<rect x="4" y="10" width="13" height="17" rx="1"/><path d="M21 6h16M21 12h12M21 16h9M21 20h14M21 25h10"/>',
  dni3:
    '<rect x="1" y="1" width="46" height="29" rx="3"/><path d="M4 5h12"/>' +
    '<rect x="4" y="8" width="13" height="15" rx="1"/><path d="M4 26.5h13M21 10h12M21 14h9M21 18h14M23 24h10"/>',
  dnie:
    '<rect x="1" y="1" width="46" height="29" rx="3"/><rect class="fill" x="5" y="12" width="8" height="7" rx="1.2"/>' +
    '<rect x="31" y="6" width="13" height="17" rx="1"/><path d="M16 7h12M16 11h10M16 15h12M16 20h9M5 26.5h13"/>',
} as const;

export function modelArt(model: keyof typeof MODEL_ART): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 48 31');
  svg.setAttribute('class', 'model-art');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = MODEL_ART[model];
  return svg;
}
