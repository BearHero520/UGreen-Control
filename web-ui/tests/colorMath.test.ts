import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hexToHsv, hexToRgbTuple, hsvToHex, hsvToRgb, rgbToHsv, rgbTupleToHex } from '../src/lib/colorMath.ts';

test('HSV <-> RGB <-> HEX round-trips primary, Element Blue, white, and black cleanly', () => {
  const samples = ['#409eff', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#22d3ee', '#ffffff', '#000000'];
  for (const hex of samples) {
    const hsv = hexToHsv(hex);
    const out = hsvToHex(hsv);
    assert.equal(out, hex);
  }
});

test('rgbToHsv and hsvToRgb handle hue wrap and boundary clamping', () => {
  const red = rgbToHsv(255, 0, 0);
  assert.equal(red.h, 0);
  assert.equal(red.s, 1);
  assert.equal(red.v, 1);

  assert.deepEqual(hsvToRgb(360, 1, 1), [255, 0, 0]);
  assert.deepEqual(hsvToRgb(-60, 1, 1), [255, 0, 255]);
  assert.equal(rgbTupleToHex(300, -5, 128), '#ff0080');
  assert.deepEqual(hexToRgbTuple('#409EFF'), [64, 158, 255]);
  assert.equal(hexToRgbTuple('invalid'), null);
});
