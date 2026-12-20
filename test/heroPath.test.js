import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cameraAt, layoutPins } from '../static/hero/src/path.js';

const samples = Array.from({ length: 401 }, (_, i) => cameraAt(i / 400));

test('the camera only ever pulls back, rises and drifts one way', () => {
  for (let i = 1; i < samples.length; i++) {
    const [a, b] = [samples[i - 1].position, samples[i].position];
    assert.ok(b[2] >= a[2] - 1e-9, `z reversed at ${i / 400}`);
    assert.ok(b[1] >= a[1] - 1e-9, `y reversed at ${i / 400}`);
    assert.ok(b[0] <= a[0] + 1e-9, `x reversed at ${i / 400}`);
  }
});

test('the camera does not come to a stop between the splash and the last ring', () => {
  for (let i = 150; i < 320; i++) {
    const [a, b] = [samples[i - 1].position, samples[i].position];
    assert.ok(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) > 0.005, `stopped at ${i / 400}`);
  }
});

test('the camera has no jumps', () => {
  for (let i = 1; i < samples.length; i++) {
    for (const part of ['position', 'target']) {
      samples[i][part].forEach((v, c) => assert.ok(Math.abs(v - samples[i - 1][part][c]) < 0.6));
    }
  }
});

test('labels split into a left and a right column', () => {
  assert.deepEqual(layoutPins(5).map((s) => s.right), [false, true, false, true, false]);
});

test('labels in one column never share a slot, and stay inside the frame', () => {
  for (let n = 1; n <= 8; n++) {
    for (const right of [false, true]) {
      const tops = layoutPins(n).filter((s) => s.right === right).map((s) => s.top);
      assert.equal(new Set(tops).size, tops.length);
      for (const top of tops) assert.ok(top >= 0.1 && top <= 0.72);
    }
  }
});
