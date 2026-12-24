// Which rear camera the in-page camera starts with (web/src/ui/lens.ts). Plain function
// tests, no browser: labels as Chrome on Android and Safari on iOS report them.

import { expect, test } from '@playwright/test';
import { rankCameras, type CameraInfo } from '../web/src/ui/lens';

test.skip(({ isMobile }) => isMobile, 'No browser involved: run once');

const cams = (...labels: string[]): CameraInfo[] => labels.map((label, i) => ({ deviceId: `id${i}`, label }));
const order = (list: CameraInfo[], preferred?: string) => rankCameras(list, preferred).map((c) => c.label);

test('Android: the lowest camera2 id facing back is the main lens', () => {
  // A Samsung-like list where the browser default could be the ultra-wide.
  const list = cams('camera2 1, facing front', 'camera2 2, facing back', 'camera2 0, facing back', 'camera2 3, facing back', 'camera2 4, facing front');
  expect(order(list)).toEqual(['camera2 0, facing back', 'camera2 2, facing back', 'camera2 3, facing back']);
});

test('iOS: "Back Camera" before the multi-lens and special ones', () => {
  const list = cams('Front Camera', 'Back Triple Camera', 'Back Dual Wide Camera', 'Back Ultra Wide Camera', 'Back Camera', 'Back Telephoto Camera');
  expect(order(list)[0]).toBe('Back Camera');
  expect(order(list)).not.toContain('Front Camera');
});

test('Spanish labels', () => {
  expect(order(cams('Cámara frontal', 'Cámara trasera', 'Cámara trasera gran angular'))).toEqual(['Cámara trasera', 'Cámara trasera gran angular']);
});

test('unlabelled or desktop lists keep every non-front camera, in order', () => {
  expect(order(cams('', ''))).toEqual(['', '']);
  expect(order(cams('Integrated Webcam', 'USB Camera'))).toEqual(['Integrated Webcam', 'USB Camera']);
  expect(order(cams('FaceTime HD Camera'))).toEqual(['FaceTime HD Camera']);
});

test('a camera picked before goes first while it exists', () => {
  const list = cams('camera2 0, facing back', 'camera2 2, facing back');
  expect(order(list, 'id1')[0]).toBe('camera2 2, facing back');
  expect(order(list, 'gone')[0]).toBe('camera2 0, facing back');
  expect(rankCameras([{ deviceId: '', label: 'x' }])).toEqual([]);
});
