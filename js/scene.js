// Simulateur 3D simple : une caméra (sténopé) filme une cible avec des fléchettes en relief.
// Repère en mm : origine au centre, x à droite, y en bas, z vers le joueur.
import { CALIB_TARGETS, R, SECTORS } from './board.js?v=5';

/** Générateur pseudo-aléatoire reproductible. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };

export class Scene {
  /** side/up : angles de la caméra en degrés (side>0 = à droite, up>0 = au-dessus). */
  constructor({ W = 1280, H = 720, side = 0, up = 0, dist = 1200, fill = 0.85, noise = 2, shadow = 0, seed = 1 } = {}) {
    Object.assign(this, { W, H, noise, shadow, dist });
    this.rand = rng(seed);
    this.gain = 1;
    this.darts = [];
    this.hand = false;
    const s = (side * Math.PI) / 180, u = (up * Math.PI) / 180;
    this.C = [dist * Math.sin(s) * Math.cos(u), -dist * Math.sin(u), dist * Math.cos(s) * Math.cos(u)];
    this.fwd = norm(sub([0, 0, 0], this.C));
    this.right = norm(cross(this.fwd, [0, 1, 0]));
    this.down = cross(this.right, this.fwd).map((v) => -v);
    if (this.down[1] < 0) this.down = this.down.map((v) => -v);
    this.f = (fill * Math.min(W, H) * dist) / 450;
    this.canvas = document.createElement('canvas');
    this.canvas.width = W;
    this.canvas.height = H;
    // l'objet imite un élément <video> pour DartVision
    this.canvas.videoWidth = W;
    this.canvas.videoHeight = H;
    this.canvas.readyState = 4;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.noiseField = new Int8Array(W * H + 7919);
    for (let i = 0; i < this.noiseField.length; i++) {
      this.noiseField[i] = Math.round((this.rand() + this.rand() + this.rand() + this.rand() - 2) * 1.73 * noise);
    }
    this.renderBoard();
    this.render();
  }

  project(P) {
    const v = sub(P, this.C);
    const z = dot(v, this.fwd);
    return [this.W / 2 + (this.f * dot(v, this.right)) / z, this.H / 2 + (this.f * dot(v, this.down)) / z, z];
  }

  calibPoints() {
    return CALIB_TARGETS.map(({ x, y }) => {
      const p = this.project([x, y, 0]);
      return { x: p[0] / this.W, y: p[1] / this.H };
    });
  }

  poly(ctx, pts, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    pts.forEach((P, i) => { const q = this.project(P); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); });
    ctx.closePath();
    ctx.fill();
  }

  sector(ctx, r0, r1, a0, a1, color) {
    const pts = [];
    const n = Math.max(3, Math.ceil((a1 - a0) / 0.06));
    for (let i = 0; i <= n; i++) { const a = a0 + ((a1 - a0) * i) / n; pts.push([r1 * Math.sin(a), -r1 * Math.cos(a), 0]); }
    for (let i = n; i >= 0; i--) { const a = a0 + ((a1 - a0) * i) / n; pts.push([r0 * Math.sin(a), -r0 * Math.cos(a), 0]); }
    this.poly(ctx, pts, color);
  }

  renderBoard() {
    const cv = document.createElement('canvas');
    cv.width = this.W; cv.height = this.H;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#8d8578';
    ctx.fillRect(0, 0, this.W, this.H);
    const T = Math.PI * 2;
    this.sector(ctx, 0, 225, 0, T, '#151515');
    for (let i = 0; i < 20; i++) {
      const a0 = ((i * 18 - 9) * Math.PI) / 180, a1 = a0 + Math.PI / 10;
      const even = i % 2 === 0;
      this.sector(ctx, R.bullOut, R.doubleOut, a0, a1, even ? '#1d1d1b' : '#e2d3ae');
      this.sector(ctx, R.tripleIn, R.tripleOut, a0, a1, even ? '#b8312b' : '#23784a');
      this.sector(ctx, R.doubleIn, R.doubleOut, a0, a1, even ? '#b8312b' : '#23784a');
    }
    this.sector(ctx, 0, R.bullOut, 0, T, '#23784a');
    this.sector(ctx, 0, R.bullIn, 0, T, '#b8312b');
    ctx.fillStyle = '#ccc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    SECTORS.forEach((n, i) => {
      const a = (i * Math.PI) / 10;
      const q = this.project([197 * Math.sin(a), -197 * Math.cos(a), 0]);
      ctx.font = `bold ${(26 * this.f) / q[2]}px sans-serif`;
      ctx.fillText(n, q[0], q[1]);
    });
    this.board = cv;
  }

  /** Ajoute une fléchette dont la pointe touche la cible en (x,y). */
  throwAt(x, y, opt = {}) {
    const r = this.rand;
    const tiltX = opt.tiltX ?? (r() - 0.5) * 0.3;
    const tiltY = opt.tiltY ?? -0.05 - r() * 0.3; // l'arrière est un peu plus haut que la pointe
    this.darts.push({
      tip: [x, y, 0],
      d: norm([tiltX, tiltY, 1]),
      roll: r() * Math.PI,
      flight: opt.flight ?? ['#2f6fd0', '#d8d8d8', '#202020', '#d0342c', '#e8b820'][Math.floor(r() * 5)],
      shaft: opt.shaft ?? ['#111', '#eee', '#555'][Math.floor(r() * 3)],
    });
    this.render();
  }

  remove(i) { this.darts.splice(i, 1); this.render(); }
  clear() { this.darts.length = 0; this.render(); }

  drawDart(ctx, D) {
    const at = (t) => add(D.tip, D.d, t);
    const seg = (t0, t1, dia, color) => {
      const a = this.project(at(t0)), b = this.project(at(t1));
      ctx.strokeStyle = color;
      ctx.lineCap = 'butt';
      ctx.lineWidth = (dia * this.f) / ((a[2] + b[2]) / 2);
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    };
    seg(0, 26, 2.3, '#a9a9a9');
    seg(26, 76, 7, '#77797c');
    seg(76, 118, 4.5, D.shaft);
    const u0 = norm(cross(D.d, [0, 1, 0.01])), v0 = cross(D.d, u0);
    for (const k of [0, 1]) {
      const c = Math.cos(D.roll + (k * Math.PI) / 2), s = Math.sin(D.roll + (k * Math.PI) / 2);
      const n = add(u0.map((v) => v * c), v0, s);
      this.poly(ctx, [at(108), add(at(122), n, 19), add(at(148), n, 19), at(148), add(at(148), n, -19), add(at(122), n, -19)], D.flight);
    }
  }

  drawShadow(ctx, D) {
    // lumière venant du haut à gauche
    const L = norm([0.35, 0.6, -1]);
    const sh = (P) => add(P, L, -P[2] / L[2]);
    const at = (t) => sh(add(D.tip, D.d, t));
    ctx.save();
    ctx.globalAlpha = this.shadow;
    const line = (t0, t1, dia) => {
      const a = this.project(at(t0)), b = this.project(at(t1));
      ctx.strokeStyle = '#000';
      ctx.lineWidth = (dia * this.f) / a[2];
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    };
    line(0, 26, 2.3); line(26, 76, 7); line(76, 110, 4.5); line(110, 148, 26);
    ctx.restore();
  }

  render() {
    const { ctx, W, H } = this;
    ctx.drawImage(this.board, 0, 0);
    if (this.shadow) this.darts.forEach((D) => this.drawShadow(ctx, D));
    // les plus éloignées d'abord
    [...this.darts].sort((a, b) => this.project(b.tip)[2] - this.project(a.tip)[2]).forEach((D) => this.drawDart(ctx, D));
    if (this.hand) {
      const q = this.project([this.hand.x, this.hand.y, 150]);
      ctx.fillStyle = '#c99a7c';
      ctx.beginPath(); ctx.ellipse(q[0], q[1], W * 0.14, H * 0.22, 0.4, 0, Math.PI * 2); ctx.fill();
      ctx.fillRect(q[0] - W * 0.05, q[1], W * 0.1, H);
    }
    this.clean = ctx.getImageData(0, 0, W, H);
    this.frame();
  }

  /** Nouvelle image : même scène, nouveau bruit de capteur. */
  frame() {
    const src = this.clean.data;
    const out = this.ctx.createImageData(this.W, this.H);
    const o = out.data;
    const off = Math.floor(this.rand() * 7919);
    const g = this.gain, nf = this.noiseField;
    for (let i = 0, j = 0; j < src.length; i++, j += 4) {
      const n = nf[i + off];
      o[j] = src[j] * g + n; o[j + 1] = src[j + 1] * g + n; o[j + 2] = src[j + 2] * g + n; o[j + 3] = 255;
    }
    this.ctx.putImageData(out, 0, 0);
  }
}
