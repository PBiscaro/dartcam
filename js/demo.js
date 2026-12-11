// Mode démo (?demo dans l'URL) : une fausse caméra qui filme une cible dessinée,
// pour tester la détection sans vraie cible ni téléphone.

import { CALIB_TARGETS, R, SECTORS } from './board.js?v=3';

const W = 640, H = 480;
// légère perspective "affine" pour vérifier que la calibration fonctionne
const T = { a: 1.15, b: 0.06, c: 0.12, d: 0.98, e: 320, f: 245 };

export function startDemo(video) {
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext('2d');
  const darts = [];

  function drawBoard() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#3a3f45';
    ctx.fillRect(0, 0, W, H);
    ctx.setTransform(T.a, T.b, T.c, T.d, T.e, T.f);
    ctx.fillStyle = '#111';
    ctx.beginPath(); ctx.arc(0, 0, 225, 0, Math.PI * 2); ctx.fill();
    const ring = (r0, r1, colA, colB) => {
      for (let i = 0; i < 20; i++) {
        const a0 = ((i * 18 - 9 - 90) * Math.PI) / 180, a1 = a0 + (18 * Math.PI) / 180;
        ctx.fillStyle = i % 2 ? colB : colA;
        ctx.beginPath(); ctx.arc(0, 0, r1, a0, a1); ctx.arc(0, 0, r0, a1, a0, true); ctx.fill();
      }
    };
    ring(R.bullOut, R.doubleOut, '#1c1c1c', '#efe3c4');
    ring(R.tripleIn, R.tripleOut, '#c8322c', '#1f8a4c');
    ring(R.doubleIn, R.doubleOut, '#c8322c', '#1f8a4c');
    ctx.fillStyle = '#1f8a4c'; ctx.beginPath(); ctx.arc(0, 0, R.bullOut, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#c8322c'; ctx.beginPath(); ctx.arc(0, 0, R.bullIn, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ddd';
    ctx.font = 'bold 22px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    SECTORS.forEach((n, i) => {
      const a = (i * 18 * Math.PI) / 180;
      ctx.fillText(n, 197 * Math.sin(a), -197 * Math.cos(a));
    });
  }

  function drawDart({ x, y }) {
    // la fléchette part de la pointe (x,y) vers le haut à droite
    const dx = 0.45, dy = -0.89;
    const px = -dy, py = dx;
    const at = (t, s) => [x + dx * t + px * s, y + dy * t + py * s];
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#c9c9c9'; ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.moveTo(...at(0, 0)); ctx.lineTo(...at(12, 0)); ctx.stroke();
    ctx.strokeStyle = '#8a8f96'; ctx.lineWidth = 6;
    ctx.beginPath(); ctx.moveTo(...at(12, 0)); ctx.lineTo(...at(40, 0)); ctx.stroke();
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(...at(40, 0)); ctx.lineTo(...at(62, 0)); ctx.stroke();
    ctx.fillStyle = '#2f7de1';
    ctx.beginPath(); ctx.moveTo(...at(58, 0)); ctx.lineTo(...at(80, -15)); ctx.lineTo(...at(88, -15));
    ctx.lineTo(...at(88, 15)); ctx.lineTo(...at(80, 15)); ctx.closePath(); ctx.fill();
  }

  function frame() {
    drawBoard();
    darts.forEach(drawDart);
    // un peu de bruit de capteur
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = `rgba(${Math.random() * 20 | 0},${Math.random() * 20 | 0},${Math.random() * 20 | 0},0.03)`;
    ctx.fillRect(0, 0, W, H);
  }
  frame();
  setInterval(frame, 50);
  video.srcObject = cv.captureStream(20);

  const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) * 0.9;
  return {
    darts,
    throwAt(x, y) { darts.push({ x, y }); },
    throwRandom() {
      if (darts.length >= 3) { darts.length = 0; return 'removed'; }
      // vise le T20 avec une dispersion
      darts.push({ x: gauss() * 30, y: -103 + gauss() * 30 });
      return 'thrown';
    },
    clear() { darts.length = 0; },
    calibPoints() {
      return CALIB_TARGETS.map(({ x, y }) => ({ x: (T.a * x + T.c * y + T.e) / W, y: (T.b * x + T.d * y + T.f) / H }));
    },
  };
}
