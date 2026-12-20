/**
 * Where the camera is and where the ticket labels sit. Kept apart from the
 * WebGL code so it can be tested.
 */

// [p, camera position, point looked at]. Position only ever pulls back (z up),
// rises (y up) and drifts left (x down), so the shot never doubles back.
const KEYS = [
  [0.00, [0, 1.8, 10.2], [0, 5.2, 0]],
  [0.15, [0, 1.9, 10.4], [0, 4.6, 0]],
  [0.32, [0, 2.4, 11.5], [0, 1.0, 0]],
  [0.42, [0, 9, 21],     [0, 0.4, 0]],
  [0.52, [0, 23, 38],    [0, -1.2, 0]],
  [0.76, [-1.5, 32, 48], [0, -2.2, 0]],
  [1.00, [-6, 35, 52],   [0, -2.2, 0]],
];

// Fritsch-Carlson slopes: a smooth curve through the keys that cannot overshoot them.
function slopes(xs, ys) {
  const n = xs.length, d = [], m = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  m[0] = d[0];
  m[n - 1] = d[n - 2] * 0.3;
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) { m[i] = 0; continue; }
    const w1 = 2 * (xs[i + 1] - xs[i]) + (xs[i] - xs[i - 1]);
    const w2 = (xs[i + 1] - xs[i]) + 2 * (xs[i] - xs[i - 1]);
    m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
  }
  return m;
}

const XS = KEYS.map((k) => k[0]);
const CURVES = [1, 2].map((part) => [0, 1, 2].map((c) => {
  const ys = KEYS.map((k) => k[part][c]);
  return { ys, m: slopes(XS, ys) };
}));

function sample({ ys, m }, p) {
  let i = 0;
  while (i < XS.length - 2 && p > XS[i + 1]) i++;
  const h = XS[i + 1] - XS[i], u = (p - XS[i]) / h, u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * ys[i] + (u3 - 2 * u2 + u) * h * m[i]
    + (3 * u2 - 2 * u3) * ys[i + 1] + (u3 - u2) * h * m[i + 1];
}

export function cameraAt(p) {
  p = Math.min(1, Math.max(0, p));
  const [position, target] = CURVES.map((axes) => axes.map((curve) => sample(curve, p)));
  return { position, target };
}

/**
 * A slot for each of n labels: which side of the frame, how far down it
 * (0 to 1), and the angle on the water that its ticket surfaces at.
 */
export function layoutPins(n) {
  const columns = [Math.ceil(n / 2), Math.floor(n / 2)];
  return Array.from({ length: n }, (_, i) => {
    const right = i % 2 === 1, row = Math.floor(i / 2), rows = columns[right ? 1 : 0];
    const f = rows === 1 ? 0.5 : row / (rows - 1);
    return {
      right,
      top: (right ? 0.20 : 0.14) + f * (right ? 0.42 : 0.50),
      angle: right ? -35 + f * 75 : 215 - f * 75,
    };
  });
}
