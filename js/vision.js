// Détection des fléchettes par différence d'images.
// Principe : on garde une image "de référence" de la cible. Quand l'image redevient
// stable après un mouvement, on compare à la référence : la nouvelle zone qui a changé
// est la fléchette. Sa pointe est retrouvée grâce à la position de la caméra, déduite de
// la calibration : on sait donc dans quelle direction une fléchette "sort" de la cible.

import { applyH, invert3 } from './board.js?v=5';

const MAX_SIDE = 640; // taille max de l'image analysée (recadrée sur la cible)
const MASK_R = 230; // rayon analysé (mm)
const DART_LEN = 148; // longueur typique d'une fléchette (mm)
const BASE_PPM = 0.575; // px/mm pour lequel les réglages (minArea…) sont exprimés

export class DartVision {
  constructor(video) {
    this.video = video;
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.H = null; // cible (mm) -> pixels de travail
    this.Hinv = null;
    this.pose = null;
    this.crop = null; // zone de la vidéo analysée
    this.mask = null;
    this.maskCount = 0;
    this.ref = null; // image de référence (avec les fléchettes déjà plantées)
    this.empty = null; // image de la cible vide
    this.prev = null;
    this.stable = 0;
    this.handled = true;
    this.awaitClear = false; // nouveau tour, mais des fléchettes sont encore plantées
    this.acceptDarts = true;
    this.settings = { threshold: 30, minArea: 20, tipMode: 'auto', tipOffset: 0 };
    this.ratios = []; // longueurs apparentes mesurées
    this.debug = null; // dernière tache détectée (pour l'affichage)
    this.onDart = () => {};
    this.onEmpty = () => {};
    this.onStatus = () => {};
  }

  /** Hnorm : homographie cible(mm) -> coordonnées vidéo normalisées (0..1). */
  setCalibration(Hnorm, keepReference = false) {
    const vw = this.video.videoWidth, vh = this.video.videoHeight;
    if (!vw || !vh || !Hnorm) return false;
    const Hv = mul3([vw, 0, 0, 0, vh, 0, 0, 0, 1], Hnorm); // mm -> pixels vidéo

    // on n'analyse que le rectangle qui contient la cible
    let x0 = vw, y0 = vh, x1 = 0, y1 = 0;
    for (let k = 0; k < 72; k++) {
      const a = (k / 72) * Math.PI * 2;
      const p = applyH(Hv, MASK_R * Math.cos(a), MASK_R * Math.sin(a));
      x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
      y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
    }
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(vw, Math.ceil(x1)); y1 = Math.min(vh, Math.ceil(y1));
    if (x1 - x0 < 40 || y1 - y0 < 40) return false;
    const scale = Math.min(1, MAX_SIDE / Math.max(x1 - x0, y1 - y0));
    const w = Math.round((x1 - x0) * scale), h = Math.round((y1 - y0) * scale);
    this.crop = { x: x0, y: y0, w: x1 - x0, h: y1 - y0, scale };
    this.canvas.width = w;
    this.canvas.height = h;
    const V2W = [scale, 0, -x0 * scale, 0, scale, -y0 * scale, 0, 0, 1];
    this.H = mul3(V2W, Hv);
    this.Hinv = invert3(this.H);
    this.pose = estimatePose(Hv, vw, vh, V2W);

    this.mask = new Uint8Array(w * h);
    this.maskCount = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = applyH(this.Hinv, x + 0.5, y + 0.5);
        if (Math.hypot(p.x, p.y) < MASK_R) {
          this.mask[y * w + x] = 1;
          this.maskCount++;
        }
      }
    }
    // densité moyenne : les réglages restent valables quelle que soit la taille de la cible
    this.ppm = Math.sqrt(this.maskCount / (Math.PI * MASK_R * MASK_R));
    this.minA = () => this.settings.minArea * (this.ppm / BASE_PPM) ** 2;
    const key = [vw, vh, ...Hnorm].map((v) => (+v).toPrecision(9)).join();
    if (keepReference && this.empty && this.key === key) this.startTurn();
    else this.resetReference();
    this.key = key;
    return true;
  }

  /** Capture deux plans flous : luminosité (y) et couleur rouge-bleu (c). */
  grab(normalize = true) {
    const { width: w, height: h } = this.canvas;
    const r = this.crop;
    this.ctx.drawImage(this.video, r.x, r.y, r.w, r.h, 0, 0, w, h);
    const d = this.ctx.getImageData(0, 0, w, h).data;
    const y = new Uint8Array(w * h), c = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < y.length; i++, j += 4) {
      y[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
      c[i] = ((d[j] - d[j + 2]) >> 1) + 128;
    }
    const f = { y: blur(y, w, h), c: blur(c, w, h) };
    if (normalize && this.empty) this.matchLight(f);
    return f;
  }

  /** Compense les variations globales de lumière (exposition automatique du téléphone). */
  matchLight(f) {
    const hist = new Uint32Array(512);
    const e = this.empty.y, m = this.mask;
    let n = 0;
    for (let i = 0; i < e.length; i += 7) {
      if (!m[i] || e[i] < 40 || f.y[i] < 20 || f.y[i] > 245) continue;
      hist[Math.min(511, Math.round((e[i] / f.y[i]) * 128))]++;
      n++;
    }
    if (n < 100) return;
    let k = 0;
    for (let acc = 0; k < 511; k++) { acc += hist[k]; if (acc >= n / 2) break; }
    const gain = k / 128;
    if (Math.abs(gain - 1) < 0.01) return;
    const ly = new Uint8ClampedArray(256), lc = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i++) { ly[i] = i * gain; lc[i] = 128 + (i - 128) * gain; }
    for (let i = 0; i < f.y.length; i++) { f.y[i] = ly[f.y[i]]; f.c[i] = lc[f.c[i]]; }
  }

  /** La cible est vide maintenant : on repart de zéro. */
  resetReference() {
    if (!this.H) return;
    const g = this.grab(false);
    this.ref = this.empty = this.prev = g;
    this.stable = 0;
    this.handled = true;
    this.awaitClear = false;
    this.debug = null;
  }

  /** Nouveau tour demandé à la main : s'il reste des fléchettes, on attend leur retrait. */
  startTurn() {
    if (!this.H || !this.empty) return;
    this.debug = null;
    const cur = this.grab();
    if (this.isEmpty(cur)) {
      this.ref = this.empty = this.prev = cur;
      this.awaitClear = false;
    } else {
      this.awaitClear = true;
      this.stable = 0;
      this.handled = false; // à réexaminer dès que l'image est stable
      this.onStatus('retirez les fléchettes (ou touchez « Cible vide »)');
    }
  }

  countDiff(a, b, out) {
    const t = this.settings.threshold, m = this.mask;
    const ay = a.y, by = b.y, ac = a.c, bc = b.c;
    let n = 0;
    for (let i = 0; i < ay.length; i++) {
      const on = m[i] && (Math.abs(ay[i] - by[i]) > t || Math.abs(ac[i] - bc[i]) > t) ? 1 : 0;
      if (out) out[i] = on;
      n += on;
    }
    return n;
  }

  isEmpty(cur) {
    const { width: w, height: h } = this.canvas;
    const changed = new Uint8Array(w * h);
    if (this.countDiff(cur, this.empty, changed) < this.minA() * 0.5) return true;
    // on ignore les traits fins (cible qui a bougé d'un rien quand on tire les fléchettes)
    return erodedCount(changed, w, h) < this.minA() * 0.4;
  }

  tick() {
    if (!this.H || this.video.readyState < 2) return;
    const cur = this.grab();
    const minA = this.minA();
    const motion = this.countDiff(cur, this.prev);
    this.prev = cur;

    if (motion > minA * 0.6) {
      this.stable = 0;
      this.handled = false;
      this.onStatus('mouvement');
      return;
    }
    this.stable++;
    if (this.handled || this.stable < 3) return;
    this.handled = true;

    // La cible est-elle revenue à l'état "vide" ? => fléchettes retirées
    const hadDarts = this.ref !== this.empty || this.awaitClear;
    if (hadDarts && this.isEmpty(cur)) {
      this.ref = this.empty = cur;
      this.debug = null;
      const silent = this.awaitClear;
      this.awaitClear = false;
      this.onStatus('cible vide');
      if (!silent) this.onEmpty();
      return;
    }
    // Tour terminé : on attend seulement que les fléchettes soient retirées
    if (this.awaitClear || !this.acceptDarts) {
      this.onStatus('retirez les fléchettes (ou touchez « Cible vide »)');
      return;
    }

    const { width: w, height: h } = this.canvas;
    const changed = new Uint8Array(w * h);
    const area = this.countDiff(cur, this.ref, changed);
    if (area < minA) {
      // petite dérive (lumière…) : on met à jour la référence
      if (hadDarts) this.ref = cur;
      else this.ref = this.empty = cur;
      this.onStatus('stable');
      return;
    }
    if (area > this.maskCount * 0.1) {
      this.onStatus('trop de changement (main devant la cible ? caméra bougée ?)');
      return;
    }

    // Fléchette retirée (et non ajoutée) : la zone est redevenue comme la cible vide
    if (hadDarts) {
      const t = this.settings.threshold, e = this.empty;
      let back = 0;
      for (let i = 0; i < changed.length; i++) {
        if (changed[i] && Math.abs(cur.y[i] - e.y[i]) <= t && Math.abs(cur.c[i] - e.c[i]) <= t) back++;
      }
      if (back > area * 0.6) {
        this.ref = cur;
        this.onStatus('fléchette retirée');
        return;
      }
    }

    // on écarte l'ombre de la fléchette, sauf s'il ne reste presque rien
    const solid = changed.slice();
    let left = 0;
    for (let i = 0; i < solid.length; i++) {
      if (solid[i] && isShadow(cur, this.ref, i)) solid[i] = 0;
      left += solid[i];
    }
    const blob = largestBlob(denoise(left > minA * 0.7 ? solid : changed, w, h), w, h, 38 * this.ppm);
    const before = this.ref;
    this.ref = cur;
    if (!blob || blob.length < minA * 0.5) {
      this.onStatus('stable');
      return;
    }
    const tip = this.findTip(blob, w, h, cur, before);
    this.debug = { blob, w, h, tip, crop: this.crop };
    this.onStatus('fléchette détectée');
    this.onDart(applyH(this.Hinv, tip.x, tip.y), { hidden: tip.hidden, ratio: tip.ratio, span: tip.span });
  }

  /** Directions (en degrés, dans l'image) où peut pointer l'arrière d'une fléchette
   *  plantée en (bx, by), avec la longueur visible attendue. */
  tailAngles(bx, by) {
    const len = new Float32Array(360);
    const o = this.pose(bx, by, 0);
    for (let tx = -0.3; tx <= 0.301; tx += 0.05) {
      for (let ty = -0.5; ty <= 0.151; ty += 0.05) {
        const q = this.pose(bx + DART_LEN * tx, by + DART_LEN * ty, DART_LEN);
        const l = Math.hypot(q.x - o.x, q.y - o.y);
        if (l < 10 * this.ppm) continue;
        const a = Math.round((Math.atan2(q.y - o.y, q.x - o.x) * 180) / Math.PI + 360);
        for (let k = -4; k <= 4; k++) len[(a + k + 360) % 360] = Math.max(len[(a + k + 360) % 360], l);
      }
    }
    return len;
  }

  /** Estime la pointe : on cherche la ligne la mieux couverte par la zone modifiée parmi
   *  les directions possibles, puis on suit cette ligne jusqu'au bout de la pointe. */
  findTip(blob, w, h, cur, before) {
    const n = blob.length, ppm = this.ppm;
    const xs = new Float32Array(n), ys = new Float32Array(n);
    let mx = 0, my = 0;
    for (let i = 0; i < n; i++) {
      xs[i] = (blob[i] % w) + 0.5;
      ys[i] = ((blob[i] / w) | 0) + 0.5;
      mx += xs[i]; my += ys[i];
    }
    mx /= n; my /= n;
    let rad = 0;
    for (let i = 0; i < n; i++) rad = Math.max(rad, Math.hypot(xs[i] - mx, ys[i] - my));
    const c = applyH(this.Hinv, mx, my);
    const lens = this.tailAngles(c.x, c.y);

    const S = 2; // largeur d'une bande (px)
    const T = Math.ceil(rad) + 2, NT = 2 * T + 1, NS = Math.ceil((2 * rad) / S) + 3;
    const grid = new Uint8Array(NT * NS);
    let best = null;
    const test = (deg) => {
      const ux = Math.cos((deg * Math.PI) / 180), uy = Math.sin((deg * Math.PI) / 180);
      grid.fill(0);
      for (let i = 0; i < n; i++) {
        const dx = xs[i] - mx, dy = ys[i] - my;
        grid[Math.round((dy * ux - dx * uy + rad) / S) * NT + Math.round(dx * ux + dy * uy) + T] = 1;
      }
      const maxLen = (lens[((Math.round(deg) % 360) + 360) % 360] || 0) * 1.25 + 8;
      for (let s = 0; s < NS; s++) {
        // sous-suite la mieux couverte (petits trous tolérés)
        let sum = 0, start = 0;
        for (let t = 0; t < NT; t++) {
          if (sum <= 0) { sum = 0; start = t; }
          sum += grid[s * NT + t] ? 1 : -0.3;
          const score = sum - Math.max(0, t - start - maxLen) * 1.5;
          if (!best || score > best.score) best = { score, deg, ux, uy, s: s * S - rad, t0: start - T, t1: t - T };
        }
      }
    };
    let feasible = 0;
    for (let a = 0; a < 360; a += 4) if (lens[a]) { feasible++; test(a); }
    if (!feasible) for (let a = 0; a < 360; a += 4) test(a);
    const coarse = best.deg;
    for (let a = coarse - 3; a <= coarse + 3; a++) if (a !== coarse) test(a);

    // Affinage de l'axe sur le corps de la fléchette (sans les ailettes)
    let { ux, uy } = best;
    let ox = mx - uy * best.s, oy = my + ux * best.s; // point de l'axe à t = 0
    const len = best.t1 - best.t0;
    const widthAt = (f0, f1) => {
      let m = 0;
      for (let i = 0; i < n; i++) {
        const dx = xs[i] - ox, dy = ys[i] - oy;
        const t = (dx * ux + dy * uy - best.t0) / len;
        if (t >= f0 && t <= f1) m = Math.max(m, Math.min(25 * ppm, Math.abs(dy * ux - dx * uy)));
      }
      return m;
    };
    // sens de la fléchette : donné par la caméra, sinon les ailettes sont au bout le plus large
    const opp = lens[(Math.round(best.deg) + 180 + 720) % 360] > 0 || !feasible;
    let flip = opp && widthAt(0, 0.3) > widthAt(0.7, 1) * 1.2;
    if (this.settings.tipMode === 'bas') flip = uy > 0;
    if (this.settings.tipMode === 'haut') flip = uy < 0;
    let t0 = best.t0;
    if (flip) { ux = -ux; uy = -uy; t0 = -best.t1; }

    for (let it = 0; it < 2; it++) {
      let k = 0, st = 0, ss = 0, stt = 0, sts = 0;
      for (let i = 0; i < n; i++) {
        const dx = xs[i] - ox, dy = ys[i] - oy;
        const t = dx * ux + dy * uy, s = dy * ux - dx * uy;
        if (Math.abs(s) > 4.5 * ppm || t < t0 - 2 || t > t0 + len * 0.65) continue;
        k++; st += t; ss += s; stt += t * t; sts += t * s;
      }
      const den = k * stt - st * st;
      if (k < 12 || den < 1e-3) break;
      const slope = (k * sts - st * ss) / den;
      if (Math.abs(slope) > 0.12) break;
      const icpt = (ss - slope * st) / k;
      ox -= uy * icpt; oy += ux * icpt;
      const l = Math.hypot(1, slope);
      [ux, uy] = [(ux - uy * slope) / l, (uy + ux * slope) / l];
    }

    // La pointe métallique est fine et peu contrastée : on suit l'axe avec un seuil plus bas
    const low = this.settings.threshold * 0.35;
    const diffAt = (x, y) => {
      let m = 0;
      for (let k = -1; k <= 1; k++) {
        const px = Math.floor(x + uy * k), py = Math.floor(y - ux * k);
        if (px < 0 || py < 0 || px >= w || py >= h) continue;
        const i = py * w + px;
        if (isShadow(cur, before, i)) continue;
        m = Math.max(m, Math.abs(cur.y[i] - before.y[i]), Math.abs(cur.c[i] - before.c[i]));
      }
      return m;
    };
    let tip = t0, miss = 0;
    for (let t = t0; t > t0 - 45 * ppm; t -= 0.5) {
      if (diffAt(ox + ux * t, oy + uy * t) > low) { tip = t; miss = 0; }
      else if (++miss > 5 * ppm) break;
    }
    // Pointe cachée derrière une fléchette déjà plantée ? On l'estime avec la longueur
    // habituelle des fléchettes, sans dépasser la zone cachée.
    const full = lens[((Math.round((Math.atan2(uy, ux) * 180) / Math.PI) % 360) + 360) % 360];
    const tail = t0 + len;
    const tip0 = tip;
    let behind = tip, gap = 0;
    for (let t = tip - 1; t > tip - 80 * ppm; t -= 0.5) {
      const x = ox + ux * t, y = oy + uy * t, m = 3 * ppm;
      if ([0, m, -m].some((k) => this.occupied(before, x - uy * k, y + ux * k, w, h))) { behind = t; gap = 0; }
      else if (++gap > 8 * ppm) break;
    }
    let hidden = false;
    const ratio = full ? (tail - tip) / full : 1, usual = this.lengthRatio();
    if (tip - behind > 3 * ppm) {
      hidden = ratio < usual * 1.1;
      const want = tail - full * usual;
      if (full && want < tip - 3 * ppm) tip = Math.max(want, behind);
    } else if (ratio < usual * 0.75) {
      hidden = true; // fléchette anormalement courte : une partie n'a pas été vue
    } else if (full) {
      this.ratios.push(ratio);
      if (this.ratios.length > 30) this.ratios.shift();
    }
    tip += 0.5; // le flou étale la pointe
    tip -= (this.settings.tipOffset || 0) * (ppm / BASE_PPM);
    return { x: ox + ux * tip, y: oy + uy * tip, hidden, ratio: ratio / usual, span: (tip0 - behind) / ppm };
  }

  /** Longueur visible habituelle des fléchettes, apprise sur celles qui sont bien visibles. */
  lengthRatio() {
    const r = [...this.ratios].sort((a, b) => a - b);
    return r.length < 3 ? 0.85 : r[r.length >> 1];
  }

  /** Y avait-il déjà une fléchette à cet endroit ? */
  occupied(before, x, y, w, h) {
    const px = Math.floor(x), py = Math.floor(y);
    if (px < 0 || py < 0 || px >= w || py >= h) return false;
    const i = py * w + px, e = this.empty, t = this.settings.threshold * 0.6;
    return (Math.abs(before.y[i] - e.y[i]) > t || Math.abs(before.c[i] - e.c[i]) > t) && !isShadow(before, e, i);
  }
}

/** Retrouve la position de la caméra à partir de l'homographie (mm -> pixels vidéo).
 *  Renvoie une fonction (x, y, z) -> pixel de travail, avec .angle (0° = de face). */
export function estimatePose(Hv, vw, vh, V2W = [1, 0, 0, 0, 1, 0, 0, 0, 1]) {
  const h = mul3([1, 0, -vw / 2, 0, 1, -vh / 2, 0, 0, 1], Hv);
  const a = [h[0], h[3], h[6]], b = [h[1], h[4], h[7]], c = [h[2], h[5], h[8]];
  // focale : les deux axes de la cible doivent être perpendiculaires et de même longueur
  const A1 = a[0] * b[0] + a[1] * b[1], B1 = a[2] * b[2];
  const A2 = a[0] ** 2 + a[1] ** 2 - b[0] ** 2 - b[1] ** 2, B2 = a[2] ** 2 - b[2] ** 2;
  const big = Math.max(vw, vh);
  const s = -(A1 * B1 + A2 * B2) / (A1 * A1 + A2 * A2 || 1);
  let f = s > 0 ? 1 / Math.sqrt(s) : big;
  if (!(f > 0.6 * big && f < 1.8 * big)) f = Math.min(1.8 * big, Math.max(0.6 * big, f || big));
  const k = (v) => [v[0] / f, v[1] / f, v[2]];
  let r1 = k(a), r2 = k(b), t = k(c);
  const l = (Math.hypot(...r1) + Math.hypot(...r2)) / 2 || 1;
  const sg = t[2] < 0 ? -1 : 1;
  r1 = r1.map((v) => (v * sg) / l); r2 = r2.map((v) => (v * sg) / l); t = t.map((v) => (v * sg) / l);
  let r3 = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
  const l3 = Math.hypot(...r3) || 1;
  r3 = r3.map((v) => v / l3);
  const dt = r3[0] * t[0] + r3[1] * t[1] + r3[2] * t[2];
  if (dt > 0) r3 = r3.map((v) => -v); // z sort de la cible vers la caméra
  const proj = (x, y, z) => {
    const p = [0, 1, 2].map((i) => r1[i] * x + r2[i] * y + r3[i] * z + t[i]);
    return applyH(V2W, (f * p[0]) / p[2] + vw / 2, (f * p[1]) / p[2] + vh / 2);
  };
  proj.angle = (Math.acos(Math.min(1, Math.abs(dt) / Math.hypot(...t))) * 180) / Math.PI;
  return proj;
}

/** Une ombre assombrit la cible en gardant sa teinte ; une fléchette change la teinte. */
function isShadow(cur, before, i) {
  const b = before.y[i];
  if (b < 60) return false;
  const r = cur.y[i] / b;
  if (r < 0.3 || r > 0.95) return false;
  const tint = (before.c[i] - 128) * r;
  return Math.abs(tint) > 5 && Math.abs(cur.c[i] - 128 - tint) < Math.abs(tint) * 0.4 + 1.5;
}

function mul3(A, B) {
  const C = new Array(9).fill(0);
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++)
      for (let k = 0; k < 3; k++) C[r * 3 + c] += A[r * 3 + k] * B[k * 3 + c];
  return C;
}

/** Flou 3x3 (en deux passes) pour réduire le bruit du capteur. */
function blur(g, w, h) {
  const tmp = new Uint16Array(g.length), o = new Uint8Array(g.length);
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 0; x < w; x++) {
      const i = r + x;
      tmp[i] = g[x ? i - 1 : i] + g[i] + g[x < w - 1 ? i + 1 : i];
    }
  }
  for (let y = 0; y < h; y++) {
    const r = y * w, up = y ? r - w : r, dn = y < h - 1 ? r + w : r;
    for (let x = 0; x < w; x++) o[r + x] = (tmp[up + x] + tmp[r + x] + tmp[dn + x] + 4) / 9;
  }
  return o;
}

function denoise(m, w, h) {
  const o = new Uint8Array(m.length);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!m[i]) continue;
      const n = m[i - 1] + m[i + 1] + m[i - w] + m[i + w] + m[i - w - 1] + m[i - w + 1] + m[i + w - 1] + m[i + w + 1];
      if (n >= 2) o[i] = 1;
    }
  }
  return o;
}

/** Nombre de pixels dont tout le voisinage 3x3 a changé (ignore les traits fins). */
function erodedCount(m, w, h) {
  let c = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (m[i] && m[i - 1] && m[i + 1] && m[i - w] && m[i + w] && m[i - w - 1] && m[i - w + 1] && m[i + w - 1] && m[i + w + 1]) c++;
    }
  }
  return c;
}

/** Plus grande tache + les morceaux proches (le fût peut "disparaître" sur une zone
 *  de même couleur et couper la fléchette en plusieurs morceaux). */
function largestBlob(m, w, h, gap) {
  const comps = components(m, w, h);
  if (!comps.length) return null;
  comps.sort((a, b) => b.px.length - a.px.length);
  const box = { ...comps[0].box };
  const px = [comps[0].px];
  const used = new Set([0]);
  let grew = true;
  while (grew) {
    grew = false;
    comps.forEach((c, i) => {
      if (used.has(i) || c.px.length < 6) return;
      const dx = Math.max(0, box.x0 - c.box.x1, c.box.x0 - box.x1);
      const dy = Math.max(0, box.y0 - c.box.y1, c.box.y0 - box.y1);
      if (Math.hypot(dx, dy) > gap) return;
      used.add(i);
      px.push(c.px);
      box.x0 = Math.min(box.x0, c.box.x0); box.x1 = Math.max(box.x1, c.box.x1);
      box.y0 = Math.min(box.y0, c.box.y0); box.y1 = Math.max(box.y1, c.box.y1);
      grew = true;
    });
  }
  return px.flat();
}

function components(m, w, h) {
  const seen = new Uint8Array(m.length);
  const out = [];
  const stack = [];
  for (let i = 0; i < m.length; i++) {
    if (!m[i] || seen[i]) continue;
    const comp = [];
    const box = { x0: w, y0: h, x1: 0, y1: 0 };
    stack.push(i);
    seen[i] = 1;
    while (stack.length) {
      const p = stack.pop();
      comp.push(p);
      const x = p % w, y = (p / w) | 0;
      if (x < box.x0) box.x0 = x;
      if (x > box.x1) box.x1 = x;
      if (y < box.y0) box.y0 = y;
      if (y > box.y1) box.y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const q = yy * w + xx;
          if (m[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
        }
      }
    }
    out.push({ px: comp, box });
  }
  return out;
}
