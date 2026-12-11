// Géométrie d'une cible de fléchettes standard (dimensions en mm, origine au centre,
// x vers la droite, y vers le bas) + homographie pour passer image <-> cible.

export const SECTORS = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];

export const R = {
  bullIn: 6.35,
  bullOut: 15.9,
  tripleIn: 99,
  tripleOut: 107,
  doubleIn: 162,
  doubleOut: 170,
};

// Points de calibration : extérieur du double, au milieu des secteurs 20 (haut), 6 (droite), 3 (bas), 11 (gauche)
export const CALIB_TARGETS = [
  { label: 'haut du double 20', x: 0, y: -R.doubleOut },
  { label: 'droite du double 6', x: R.doubleOut, y: 0 },
  { label: 'bas du double 3', x: 0, y: R.doubleOut },
  { label: 'gauche du double 11', x: -R.doubleOut, y: 0 },
];

/** Renvoie le coup {seg, mult, value, label} pour un point (mm) de la cible. */
export function scoreAt(x, y) {
  const r = Math.hypot(x, y);
  if (r <= R.bullIn) return makeHit(25, 2);
  if (r <= R.bullOut) return makeHit(25, 1);
  if (r > R.doubleOut) return makeHit(0, 0);
  let a = (Math.atan2(x, -y) * 180) / Math.PI; // 0° = haut, sens horaire
  a = (a + 360 + 9) % 360;
  const seg = SECTORS[Math.floor(a / 18)];
  let mult = 1;
  if (r >= R.tripleIn && r <= R.tripleOut) mult = 3;
  else if (r >= R.doubleIn) mult = 2;
  return makeHit(seg, mult);
}

export function makeHit(seg, mult) {
  if (!seg || !mult) return { seg: 0, mult: 0, value: 0, label: 'Raté' };
  if (seg === 25) {
    return mult === 2
      ? { seg: 25, mult: 2, value: 50, label: 'Bull' }
      : { seg: 25, mult: 1, value: 25, label: '25' };
  }
  const prefix = mult === 3 ? 'T' : mult === 2 ? 'D' : '';
  return { seg, mult, value: seg * mult, label: prefix + seg };
}

// ---------- Homographie ----------

/** Résout A·x = b (Gauss avec pivot partiel). */
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/** Homographie 3x3 (tableau de 9) qui envoie src[i] -> dst[i] (4 points {x,y}). */
export function computeHomography(src, dst) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i];
    const { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = solve(A, b);
  return h ? [...h, 1] : null;
}

export function invert3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  const inv = [
    A, -(b * i - c * h), b * f - c * e,
    B, a * i - c * g, -(a * f - c * d),
    C, -(a * h - b * g), a * e - b * d,
  ];
  return inv.map((v) => v / det);
}

export function applyH(m, x, y) {
  const w = m[6] * x + m[7] * y + m[8];
  return { x: (m[0] * x + m[1] * y + m[2]) / w, y: (m[3] * x + m[4] * y + m[5]) / w };
}
