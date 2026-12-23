// Spanish DNI models: which areas to cover and where the watermark concentrates.
//
// Rectangles are normalized [x, y, w, h] on a tightly cropped, landscape card. They were
// measured from the Policía Nacional's published specimens (dnielectronico.es) and padded,
// so they tolerate a few percent of framing error. The 2006 model is only known from a
// schematic drawing, so its boxes are larger and the UI asks the user to check them.
//
// What gets covered by default, and why:
// - Support number (número de soporte / IDESP): together with the DNI number it is what
//   online services ask to verify that a card is valid and in your hands. It is printed
//   twice on the front of the 3.0 and 4.0 (field and laser window) and again in the first
//   line of the MRZ on the back, so all three are covered.
// - CAN: the six-digit key that unlocks the chip over NFC.
// - Signature.
// Address, birthplace and parents' names are offered but off: many recipients need them.

import type { Side } from './engine/protocol';

export type Rect = readonly [number, number, number, number];
export type DniModel = 'dni4' | 'dni3' | 'dnie';

export interface Region {
  key: string;
  label: string;
  side: Side;
  rect: Rect;
  /** Covered unless the user turns it off. */
  on: boolean;
}

export interface DniPreset {
  id: DniModel;
  name: string;
  years: string;
  /** How to recognise it at a glance. */
  tell: string;
  /** Positions come from a drawing rather than a photo of a real card. */
  approximate: boolean;
  regions: Region[];
  /** Areas the micro-lines concentrate on: face, personal data, MRZ. */
  anchors: Record<Side, Rect[]>;
}

// The MRZ is standardised (ICAO 9303, TD1), so it sits in the same place on every model.
// Line 1 is "IDESP" + support number (9) + check digit + DNI number.
const MRZ_SUPPORT: Rect = [0.18, 0.68, 0.335, 0.075];
const MRZ_ALL: Rect = [0.03, 0.665, 0.95, 0.31];

const back = (address: Rect, birthplace: Rect, parents: Rect, mrzSupport: Region): Region[] => [
  mrzSupport,
  { key: 'address', label: 'Domicilio', side: 'back', rect: address, on: false },
  { key: 'birthplace', label: 'Lugar de nacimiento', side: 'back', rect: birthplace, on: false },
  { key: 'parents', label: 'Nombre de los padres', side: 'back', rect: parents, on: false },
  { key: 'mrz', label: 'Zona MRZ completa', side: 'back', rect: MRZ_ALL, on: false },
];

export const DNI_MODELS: Record<DniModel, DniPreset> = {
  dni4: {
    id: 'dni4',
    name: 'DNI 4.0',
    years: 'Desde 2021',
    tell: 'Bandera europea con «ES» arriba a la izquierda.',
    approximate: false,
    regions: [
      { key: 'signature', label: 'Firma', side: 'front', rect: [0.43, 0.78, 0.34, 0.135], on: true },
      { key: 'support', label: 'Nº de soporte', side: 'front', rect: [0.38, 0.695, 0.22, 0.085], on: true },
      { key: 'supportWindow', label: 'Nº de soporte (ventana)', side: 'front', rect: [0.775, 0.125, 0.145, 0.105], on: true },
      { key: 'can', label: 'CAN', side: 'front', rect: [0.775, 0.83, 0.21, 0.095], on: true },
      ...back([0.27, 0.035, 0.4, 0.19], [0.27, 0.31, 0.3, 0.14], [0.27, 0.49, 0.32, 0.1], {
        key: 'mrzSupport',
        label: 'Nº de soporte (MRZ)',
        side: 'back',
        rect: MRZ_SUPPORT,
        on: true,
      }),
    ],
    anchors: {
      front: [
        [0.015, 0.25, 0.37, 0.72],
        [0.39, 0.27, 0.6, 0.42],
      ],
      back: [
        [0.27, 0.03, 0.4, 0.58],
        MRZ_ALL,
      ],
    },
  },
  dni3: {
    id: 'dni3',
    name: 'DNI 3.0',
    years: '2015 a 2021',
    tell: 'Pone «ESPAÑA» arriba a la izquierda y el número del DNI va bajo la foto.',
    approximate: false,
    regions: [
      { key: 'signature', label: 'Firma', side: 'front', rect: [0.42, 0.755, 0.37, 0.19], on: true },
      { key: 'support', label: 'Nº de soporte', side: 'front', rect: [0.38, 0.625, 0.19, 0.125], on: true },
      { key: 'supportWindow', label: 'Nº de soporte (ventana)', side: 'front', rect: [0.745, 0.1, 0.13, 0.13], on: true },
      { key: 'can', label: 'CAN', side: 'front', rect: [0.825, 0.75, 0.165, 0.16], on: true },
      ...back([0.03, 0.02, 0.36, 0.24], [0.33, 0.31, 0.2, 0.18], [0.34, 0.49, 0.28, 0.14], {
        key: 'mrzSupport',
        label: 'Nº de soporte (MRZ)',
        side: 'back',
        rect: MRZ_SUPPORT,
        on: true,
      }),
    ],
    anchors: {
      front: [
        [0.03, 0.15, 0.34, 0.72],
        [0.38, 0.15, 0.42, 0.5],
      ],
      back: [
        [0.03, 0.02, 0.6, 0.6],
        MRZ_ALL,
      ],
    },
  },
  dnie: {
    id: 'dnie',
    name: 'DNIe',
    years: '2006 a 2015',
    tell: 'Chip dorado en el anverso y la foto a la derecha.',
    approximate: true,
    regions: [
      { key: 'signature', label: 'Firma', side: 'front', rect: [0.44, 0.55, 0.26, 0.27], on: true },
      { key: 'support', label: 'Nº de soporte', side: 'front', rect: [0.22, 0.58, 0.25, 0.18], on: true },
      ...back([0.03, 0.36, 0.5, 0.22], [0.03, 0.04, 0.5, 0.17], [0.03, 0.2, 0.5, 0.17], {
        key: 'mrzSupport',
        label: 'Línea 1 de la MRZ',
        side: 'back',
        rect: [0.03, 0.665, 0.95, 0.105],
        on: true,
      }),
    ],
    anchors: {
      front: [
        [0.64, 0.18, 0.33, 0.64],
        [0.22, 0.18, 0.42, 0.42],
      ],
      back: [
        [0.03, 0.04, 0.55, 0.56],
        MRZ_ALL,
      ],
    },
  },
};

export const MODEL_ORDER: readonly DniModel[] = ['dni4', 'dni3', 'dnie'];

export function flatten(rects: readonly Rect[]): number[] {
  return rects.flatMap((r) => [...r]);
}
