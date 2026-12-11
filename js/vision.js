// Détection des fléchettes par différence d'images.
// Principe : on garde une image "de référence" de la cible. Quand l'image redevient
// stable après un mouvement, on compare à la référence : la nouvelle zone qui a changé
// est la fléchette. On cherche ensuite sa pointe (extrémité la plus fine de la tache).

import { applyH, invert3 } from './board.js?v=3';

const WORK_W = 640;
// les réglages sont exprimés en pixels d'une image de 320 px de large
const K = WORK_W / 320;

export class DartVision {
  constructor(video) {
    this.video = video;
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.H = null; // cible (mm) -> pixels de travail
    this.Hinv = null;
    this.mask = null;
    this.maskCount = 0;
    this.ref = null; // image de référence (avec les fléchettes déjà plantées)
    this.empty = null; // image de la cible vide (début du tour)
    this.prev = null;
    this.stable = 0;
    this.handled = true;
    this.paused = false;
    this.acceptDarts = true;
    this.settings = { threshold: 30, minArea: 20, tipMode: 'auto', tipOffset: 0 };
    this.debug = null; // dernière tache détectée (pour l'affichage)
    this.onDart = () => {};
    this.onEmpty = () => {};
    this.onStatus = () => {};
  }

  get ready() {
    return !!(this.H && this.ref);
  }

  /** Hnorm : homographie cible(mm) -> coordonnées vidéo normalisées (0..1). */
  setCalibration(Hnorm) {
    const vw = this.video.videoWidth, vh = this.video.videoHeight;
    if (!vw || !vh || !Hnorm) return false;
    const w = WORK_W;
    const h = Math.round((WORK_W * vh) / vw);
    this.canvas.width = w;
    this.canvas.height = h;
    // mise à l'échelle : normalisé -> pixels de travail
    const S = [w, 0, 0, 0, h, 0, 0, 0, 1];
    this.H = mul3(S, Hnorm);
    this.Hinv = invert3(this.H);
    // masque : pixels dont le point correspondant est sur la cible (un peu de marge)
    this.mask = new Uint8Array(w * h);
    this.maskCount = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = applyH(this.Hinv, x + 0.5, y + 0.5);
        if (Math.hypot(p.x, p.y) < 230) {
          this.mask[y * w + x] = 1;
          this.maskCount++;
        }
      }
    }
    this.resetReference();
    return true;
  }

  grab() {
    const { width: w, height: h } = this.canvas;
    this.ctx.drawImage(this.video, 0, 0, w, h);
    const d = this.ctx.getImageData(0, 0, w, h).data;
    const g = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < g.length; i++, j += 4) {
      g[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
    }
    return blur(g, w, h);
  }

  /** À appeler quand la cible est vide (début de tour, après retrait des fléchettes). */
  resetReference() {
    if (!this.H) return;
    const g = this.grab();
    this.ref = g;
    this.empty = g;
    this.prev = g;
    this.stable = 0;
    this.handled = true;
    this.debug = null;
  }

  countDiff(a, b, out) {
    const t = this.settings.threshold;
    const m = this.mask;
    let n = 0;
    for (let i = 0; i < a.length; i++) {
      const on = m[i] && Math.abs(a[i] - b[i]) > t ? 1 : 0;
      if (out) out[i] = on;
      n += on;
    }
    return n;
  }

  tick() {
    if (!this.H || this.paused || this.video.readyState < 2) return;
    const cur = this.grab();
    const motion = this.countDiff(cur, this.prev);
    this.prev = cur;
    const minA = this.settings.minArea * K * K;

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
    const vsEmpty = this.countDiff(cur, this.empty);
    if (vsEmpty < minA * 1.5) {
      this.ref = cur;
      this.empty = cur;
      this.debug = null;
      this.onEmpty();
      this.onStatus('cible vide');
      return;
    }

    // Tour terminé : on attend seulement que les fléchettes soient retirées
    if (!this.acceptDarts) {
      this.onStatus('retirez les fléchettes');
      return;
    }

    const { width: w, height: h } = this.canvas;
    const changed = new Uint8Array(w * h);
    const area = this.countDiff(cur, this.ref, changed);
    if (area < minA) {
      // petite dérive (lumière…) : on met à jour la référence
      this.ref = cur;
      this.onStatus('stable');
      return;
    }
    if (area > this.maskCount * 0.2) {
      this.onStatus('trop de changement (main devant la cible ? caméra bougée ?)');
      return;
    }

    const blob = largestBlob(denoise(changed, w, h), w, h, 22 * K);
    const before = this.ref;
    this.ref = cur;
    if (!blob || blob.length < minA * 0.5) {
      this.onStatus('stable');
      return;
    }
    const tip = this.findTip(blob, w, h, cur, before);
    const board = applyH(this.Hinv, tip.x, tip.y);
    this.debug = { blob, w, h, tip, cw: w, ch: h };
    this.onDart(board, { area: blob.length });
    this.onStatus('fléchette détectée');
  }

  /** Estime la pointe : analyse en composantes principales de la tache,
   *  puis on garde l'extrémité la plus fine (les ailettes sont larges). */
  findTip(blob, w, h, cur, before) {
    let sx = 0, sy = 0;
    const n = blob.length;
    const xs = new Float32Array(n), ys = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      xs[i] = blob[i] % w;
      ys[i] = (blob[i] / w) | 0;
      sx += xs[i];
      sy += ys[i];
    }
    const mx = sx / n, my = sy / n;
    let cxx = 0, cyy = 0, cxy = 0;
    for (let i = 0; i < n; i++) {
      const dx = xs[i] - mx, dy = ys[i] - my;
      cxx += dx * dx; cyy += dy * dy; cxy += dx * dy;
    }
    cxx /= n; cyy /= n; cxy /= n;
    const tr = cxx + cyy, det = cxx * cyy - cxy * cxy;
    const l1 = tr / 2 + Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
    const l2 = Math.max(1e-6, tr - l1);
    let ax = cxy, ay = l1 - cxx;
    if (Math.abs(ax) + Math.abs(ay) < 1e-6) { ax = 1; ay = 0; }
    const al = Math.hypot(ax, ay);
    ax /= al; ay /= al;

    // tache peu allongée : on prend le centre
    if (l1 / l2 < 2.5) return { x: mx + 0.5, y: my + 0.5 };

    let tmin = Infinity, tmax = -Infinity;
    const t = new Float32Array(n), s = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const dx = xs[i] - mx, dy = ys[i] - my;
      t[i] = dx * ax + dy * ay;
      s[i] = -dx * ay + dy * ax;
      if (t[i] < tmin) tmin = t[i];
      if (t[i] > tmax) tmax = t[i];
    }
    const len = tmax - tmin;
    const endStats = (fromMin) => {
      let cnt = 0, ss = 0, ss2 = 0, px = 0, py = 0, tipCnt = 0;
      for (let i = 0; i < n; i++) {
        const d = fromMin ? t[i] - tmin : tmax - t[i];
        if (d < len * 0.2) { cnt++; ss += s[i]; ss2 += s[i] * s[i]; }
        if (d < Math.max(1.5 * K, len * 0.04)) { px += xs[i]; py += ys[i]; tipCnt++; }
      }
      const mean = ss / (cnt || 1);
      return { width: Math.sqrt(Math.max(0, ss2 / (cnt || 1) - mean * mean)), x: px / tipCnt + 0.5, y: py / tipCnt + 0.5 };
    };
    const a = endStats(true), b = endStats(false);
    const mode = this.settings.tipMode;
    let tip;
    if (mode === 'bas') tip = a.y > b.y ? a : b;
    else if (mode === 'haut') tip = a.y < b.y ? a : b;
    else tip = a.width < b.width ? a : b;
    // la pointe métallique, très fine, est souvent invisible : on prolonge l'axe
    const sign = tip === a ? -1 : 1;
    const dx = sign * ax, dy = sign * ay;
    // La pointe métallique est fine et peu contrastée : on suit l'axe de la fléchette
    // avec un seuil plus bas tant qu'on voit encore un léger changement.
    let ex = tip.x, ey = tip.y;
    if (cur && before) {
      const low = this.settings.threshold * 0.35;
      const diffAt = (x, y) => {
        let best = 0;
        for (let k = -1; k <= 1; k++) {
          const px = Math.round(x - dy * k - 0.5), py = Math.round(y + dx * k - 0.5);
          if (px < 0 || py < 0 || px >= w || py >= h) continue;
          const i = py * w + px;
          if (!this.mask[i]) continue;
          best = Math.max(best, Math.abs(cur[i] - before[i]));
        }
        return best;
      };
      let miss = 0;
      for (let s = 0.5; s <= 25 * K; s += 0.5) {
        const x = tip.x + dx * s, y = tip.y + dy * s;
        if (diffAt(x, y) > low) { ex = x; ey = y; miss = 0; }
        else if (++miss > 3 * K) break; // tolère un petit trou de 1,5 px
      }
      // le flou 3x3 "étale" la pointe d'environ 1 px
      if (ex !== tip.x || ey !== tip.y) { ex -= dx * 0.5; ey -= dy * 0.5; }
    }
    const off = (this.settings.tipOffset || 0) * K;
    return { x: ex + dx * off, y: ey + dy * off };
  }
}

function mul3(A, B) {
  const C = new Array(9).fill(0);
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++)
      for (let k = 0; k < 3; k++) C[r * 3 + c] += A[r * 3 + k] * B[k * 3 + c];
  return C;
}

function blur(g, w, h) {
  // flou 3x3 pour réduire le bruit du capteur
  const o = new Uint8Array(g.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          s += g[yy * w + xx]; c++;
        }
      }
      o[y * w + x] = s / c;
    }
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

/** Plus grande tache + les morceaux proches (le fût peut "disparaître" sur une zone
 *  de même couleur et couper la fléchette en plusieurs morceaux). */
function largestBlob(m, w, h, gap = 22) {
  const comps = components(m, w, h);
  if (!comps.length) return null;
  comps.sort((a, b) => b.px.length - a.px.length);
  const main = comps[0];
  const box = { ...main.box };
  let px = main.px;
  let grew = true;
  const used = new Set([0]);
  while (grew) {
    grew = false;
    comps.forEach((c, i) => {
      if (used.has(i) || c.px.length < 3) return;
      const dx = Math.max(0, box.x0 - c.box.x1, c.box.x0 - box.x1);
      const dy = Math.max(0, box.y0 - c.box.y1, c.box.y0 - box.y1);
      if (Math.hypot(dx, dy) > gap) return;
      used.add(i);
      px = px.concat(c.px);
      box.x0 = Math.min(box.x0, c.box.x0); box.x1 = Math.max(box.x1, c.box.x1);
      box.y0 = Math.min(box.y0, c.box.y0); box.y1 = Math.max(box.y1, c.box.y1);
      grew = true;
    });
  }
  return px;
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
      if (x < box.x0) box.x0 = x; if (x > box.x1) box.x1 = x;
      if (y < box.y0) box.y0 = y; if (y > box.y1) box.y1 = y;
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
