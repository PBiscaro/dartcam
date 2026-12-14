// Suite de tests : règles, géométrie, détection sur le simulateur 3D.
import { CALIB_TARGETS, SECTORS, applyH, computeHomography, invert3, makeHit, scoreAt } from '../js/board.js?v=5';
import { DartVision } from '../js/vision.js?v=5';
import { CRICKET_NUMS, checkout, createGame } from '../js/games.js?v=5';
import { Scene, rng } from '../js/scene.js?v=5';

const SEED = +(new URLSearchParams(location.search).get('seed') ?? 0);
const results = [];
let group = '';
const check = (name, ok, detail = '') => results.push({ group, name, ok: !!ok, detail: String(detail) });
const eq = (name, got, exp) => check(name, JSON.stringify(got) === JSON.stringify(exp), `obtenu ${JSON.stringify(got)}, attendu ${JSON.stringify(exp)}`);
const pause = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });
const h = makeHit;

// ---------------- Géométrie ----------------
function testBoard() {
  group = 'Géométrie';
  let bad = [];
  SECTORS.forEach((n, i) => {
    const a = (i * Math.PI) / 10;
    for (const [r, m] of [[50, 1], [103, 3], [135, 1], [166, 2]]) {
      const g = scoreAt(r * Math.sin(a), -r * Math.cos(a));
      if (g.seg !== n || g.mult !== m) bad.push(`${n}x${m}→${g.label}`);
    }
  });
  check('80 zones (20 secteurs × simple int./triple/simple ext./double)', !bad.length, bad);
  eq('Centre = Bull 50', scoreAt(0, 0).value, 50);
  eq('Anneau extérieur du bull = 25', scoreAt(10, 0).value, 25);
  eq('Hors cible = 0', scoreAt(0, -175).value, 0);
  bad = 0;
  for (let i = 0; i < 20; i++) {
    const a = ((i * 18 + 8.9) * Math.PI) / 180, b = ((i * 18 + 9.1) * Math.PI) / 180;
    if (scoreAt(60 * Math.sin(a), -60 * Math.cos(a)).seg !== SECTORS[i]) bad++;
    if (scoreAt(60 * Math.sin(b), -60 * Math.cos(b)).seg !== SECTORS[(i + 1) % 20]) bad++;
  }
  eq('Frontières entre secteurs', bad, 0);
  let max = 0;
  for (const [side, up] of [[0, 0], [45, 0], [-50, 0], [0, 45], [0, -45], [35, -30]]) {
    const sc = new Scene({ W: 640, H: 360, side, up, noise: 0 });
    const Hi = invert3(computeHomography(CALIB_TARGETS, sc.calibPoints()));
    for (let k = 0; k < 50; k++) {
      const x = (Math.sin(k * 7) * 160), y = Math.cos(k * 3) * 160;
      const q = sc.project([x, y, 0]);
      const p = applyH(Hi, q[0] / sc.W, q[1] / sc.H);
      max = Math.max(max, Math.hypot(p.x - x, p.y - y));
    }
  }
  check('Calibration exacte en vraie perspective (jusqu\'à 50°)', max < 0.01, `erreur max ${max.toExponential(1)} mm`);
}

// ---------------- Règles ----------------
function testGames() {
  group = 'X01';
  for (const start of [301, 501, 701]) eq(`Départ ${start}`, createGame('x01', ['A'], { start }).player.score, start);
  const x = (score, opts = {}) => {
    const g = createGame('x01', ['A', 'B'], { start: score, doubleOut: true, ...opts });
    return g;
  };
  let g = x(501); [h(20, 3), h(20, 3), h(20, 3)].forEach((d) => g.addDart(d));
  eq('180 → 321 et fin du tour', [g.state.players[0].score, g.state.turnOver], [321, true]);
  g.addDart(h(20, 1)); eq('4e fléchette refusée', g.state.players[0].score, 321);
  g = x(40); g.addDart(h(20, 2)); eq('Fin sur double', [g.state.players[0].score, g.state.winner], [0, 0]);
  g = x(50); g.addDart(h(25, 2)); eq('Fin sur Bull', g.state.winner, 0);
  g = x(20); g.addDart(h(20, 1)); eq('0 sans double = bust', [g.state.players[0].score, g.state.bust, g.state.winner], [20, true, null]);
  g = x(22); g.addDart(h(1, 1)); g.addDart(h(20, 1)); eq('Reste 1 = bust, retour au début du tour', [g.state.players[0].score, g.state.bust], [22, true]);
  g = x(30); g.addDart(h(20, 2)); eq('Score négatif = bust', g.state.players[0].score, 30);
  g = x(20, { doubleOut: false }); g.addDart(h(20, 1)); eq('Sans double out : fin sur simple', g.state.winner, 0);
  g = x(301, { doubleIn: true }); g.addDart(h(20, 3)); g.addDart(h(10, 2)); g.addDart(h(5, 1));
  eq('Double in : ne compte qu\'à partir du double', g.state.players[0].score, 276);
  g = x(60); g.addDart(h(20, 1)); g.addDart(h(20, 3)); eq('Moyenne après bust : 0 point compté', g.state.players[0].points, 0);
  g = x(501); g.addDart(h(20, 3)); g.nextPlayer(); g.addDart(h(19, 1)); g.undo(); g.undo();
  eq('Annuler revient au joueur précédent', [g.state.current, g.state.turn.length, g.state.players[0].score], [0, 1, 441]);
  g = x(40); g.addDart(h(20, 2)); g.replaceDart(0, h(20, 1));
  eq('Corriger la fléchette gagnante annule la victoire', [g.state.winner, g.state.players[0].score], [null, 20]);
  g = x(501); g.addDart(h(5, 1)); g.addDart(h(1, 1)); g.replaceDart(0, h(20, 3)); g.undo();
  eq('Corriger puis annuler', [g.state.turn.map((d) => d.label), g.state.players[0].score], [['T20'], 441]);

  group = 'Finishs';
  const bogey = [];
  const impossible = [169, 168, 166, 165, 163, 162, 159];
  for (let s = 2; s <= 170; s++) {
    const c = checkout(s);
    if (impossible.includes(s)) { if (c) bogey.push(s); continue; }
    if (!c || c.reduce((a, d) => a + d.value, 0) !== s || c.at(-1).mult !== 2 || c.length > 3) bogey.push(s);
  }
  check('Tous les finishs de 2 à 170 sont valides (7 impossibles reconnus)', !bogey.length, bogey);
  check('Pas de finish à 1 fléchette pour 41', checkout(41, 1) === null);
  check('Finish à 2 fléchettes pour 100', checkout(100, 2)?.length === 2);

  group = 'Cricket';
  const c = () => createGame('cricket', ['A', 'B'], {});
  g = c(); g.addDart(h(20, 2)); g.addDart(h(20, 3)); eq('2 + 3 marques = fermé + 40 points', [g.player.marks[20], g.player.score], [3, 40]);
  g = c(); g.addDart(h(14, 3)); eq('14 ne compte pas', g.player.score, 0);
  g = c(); g.state.players.forEach((p) => (p.marks[20] = 3)); g.addDart(h(20, 3)); eq('Numéro fermé par tous : 0 point', g.player.score, 0);
  g = c(); CRICKET_NUMS.forEach((n) => (g.state.players[0].marks[n] = 3)); g.state.players[0].marks[25] = 2; g.state.players[1].score = 10;
  g.addDart(h(25, 1)); eq('Tout fermé mais mené : pas de victoire', g.state.winner, null);
  g.addDart(h(20, 1)); eq('Puis il repasse devant : victoire', g.state.winner, 0);
  g = createGame('cricket', ['A', 'B'], { noScore: true }); g.addDart(h(20, 3)); g.addDart(h(20, 3)); eq('Variante sans points', g.player.score, 0);

  group = "Tour d'horloge";
  g = createGame('clock', ['A'], {});
  for (let n = 1; n <= 20; n++) { if (g.state.turnOver) g.nextPlayer(); g.addDart(h(n, (n % 3) + 1)); }
  eq('1 → 20 puis Bull', g.player.target, 25);
  if (g.state.turnOver) g.nextPlayer(); g.addDart(h(25, 1)); eq('Victoire sur le Bull', g.state.winner, 0);
}

// ---------------- Détection ----------------
function setupVision(sc, tap = 0) {
  const v = new DartVision(sc.canvas);
  // tap : imprécision du doigt à la calibration (pixels vidéo)
  const pts = sc.calibPoints().map((p, i) => ({ x: p.x + (tap * [1, -1, 0.5, -0.5][i]) / sc.W, y: p.y + (tap * [-0.5, 1, -1, 0.5][i]) / sc.H }));
  v.setCalibration(computeHomography(CALIB_TARGETS, pts));
  v.hits = []; v.empties = 0;
  v.infos = [];
  v.onDart = (p, i) => { v.hits.push(p); v.infos.push(i); };
  v.onEmpty = () => v.empties++;
  return v;
}
const ticks = (sc, v, n = 5) => { for (let i = 0; i < n; i++) { sc.frame(); v.tick(); } };

async function accuracy(name, opt, { turns = 8, minOk = 0.85, each, tap = 0 } = {}) {
  const sc = new Scene({ seed: 42 + SEED, ...opt });
  const v = setupVision(sc, tap);
  const rnd = rng(7 + SEED);
  let n = 0, seen = 0, ok = 0, extra = 0, empt = 0, line = 0;
  const errs = [], wrong = [];
  for (let t = 0; t < turns; t++) {
    for (let k = 0; k < 3; k++) {
      // moitié au hasard, moitié sur les triples/doubles (le plus difficile)
      const a = rnd() * Math.PI * 2;
      const r = rnd() < 0.5 ? Math.sqrt(rnd()) * 165 : (rnd() < 0.6 ? 103 : 166) + (rnd() - 0.5) * 12;
      const x = r * Math.sin(a), y = -r * Math.cos(a);
      const before = v.hits.length;
      if (each) each(sc, rnd);
      sc.throwAt(x, y);
      ticks(sc, v);
      const got = v.hits.slice(before);
      n++;
      if (got.length) {
        seen++;
        extra += got.length - 1;
        const e = Math.hypot(got[0].x - x, got[0].y - y);
        errs.push(e);
        const A = scoreAt(x, y).label, B = scoreAt(got[0].x, got[0].y).label;
        if (A === B) ok++;
        else { if (e < 1.2) line++; wrong.push(`${A}→${B} ${e.toFixed(0)}mm`); }
      } else wrong.push(scoreAt(x, y).label + '→rien');
      await pause();
    }
    const e0 = v.empties;
    v.acceptDarts = false; sc.clear(); ticks(sc, v); v.acceptDarts = true;
    if (v.empties === e0 + 1) empt++;
  }
  errs.sort((a, b) => a - b);
  const q = (p) => (errs[Math.min(errs.length - 1, Math.floor(errs.length * p))] ?? NaN).toFixed(1);
  check(name, (ok + line) / n >= minOk && extra === 0 && empt === turns,
    `${ok}/${n} scores justes (+ ${line} à moins d'1,2 mm d'une ligne), ${seen}/${n} vues, ${extra} en trop, erreur médiane ${q(0.5)} mm, 90 % < ${q(0.9)} mm, retrait vu ${empt}/${turns}`);
  results.at(-1).wrong = wrong;
}

async function testVision() {
  group = 'Précision selon la position de la caméra';
  // De face, les ailettes cachent la pointe : limite physique, l'app doit avertir
  for (const [a, warn] of [[0, true], [10, true], [25, false], [45, false]]) {
    const ang = setupVision(new Scene({ side: a })).pose.angle;
    check(`Angle de la caméra ${a}° : ${warn ? 'avertissement' : 'accepté'}`, (ang < 20) === warn, `mesuré ${ang.toFixed(1)}°`);
  }
  await accuracy('De face (0°) : limite connue, 50 % exigés', {}, { minOk: 0.5 });
  await accuracy('Côté droit 25°', { side: 25 });
  await accuracy('Côté droit 45°', { side: 45 });
  await accuracy('Côté gauche 45°', { side: -45 });
  await accuracy('Au-dessus 40°', { up: 40 });
  await accuracy('En dessous 40°', { up: -40 });
  await accuracy('Côté 45°, téléphone vertical', { side: 45, W: 720, H: 1280 });
  await accuracy('Côté 45°, cible petite dans l\'image', { side: 45, fill: 0.5 });

  group = 'Conditions difficiles (côté 45°)';
  await accuracy('Ombres marquées', { side: 45, shadow: 0.45 });
  await accuracy('Image bruitée (peu de lumière)', { side: 45, noise: 7 });
  await accuracy('Exposition auto qui varie de ±12 %', { side: 45 }, { each: (sc, rnd) => { sc.gain = 0.88 + rnd() * 0.24; } });

  await accuracy('Repères touchés à 2 pixels près', { side: 45 }, { tap: 2, minOk: 0.75 });
  await accuracy('Ombres + bruit + exposition variable', { side: 40, up: -15, shadow: 0.4, noise: 5 }, { each: (sc, rnd) => { sc.gain = 0.9 + rnd() * 0.2; } });

  group = 'Fléchettes groupées dans le T20';
  {
    let n = 0, ok = 0, flagged = 0, silent = 0;
    for (let k = 0; k < 3; k++) {
      const s = new Scene({ side: 35, up: -10, seed: k + 1 + SEED, shadow: 0.25 }), w = setupVision(s), r = rng(k + 6 + SEED);
      const g = () => (r() + r() + r() - 1.5) * 13;
      for (let t = 0; t < 8; t++) {
        for (let j = 0; j < 3; j++) {
          const x = g(), y = -103 + g(), b = w.hits.length;
          s.throwAt(x, y); ticks(s, w); n++;
          const p = w.hits[b], info = w.infos[b];
          if (p && scoreAt(p.x, p.y).label === scoreAt(x, y).label) ok++;
          if (info?.hidden) flagged++;
          else if (!p || Math.hypot(p.x - x, p.y - y) > 6) silent++;
        }
        w.acceptDarts = false; s.clear(); ticks(s, w); w.acceptDarts = true;
        await pause();
      }
    }
    check('Score juste dans au moins 75 % des cas', ok / n >= 0.75, `${ok}/${n}, dont ${flagged} marquées « à vérifier »`);
    check('Erreurs de plus de 6 mm sans avertissement : 3 % au maximum', silent <= n * 0.03, `${silent}/${n}`);
  }

  group = 'Enchaînement';
  const aim = [[0, -60], [60, 40], [-70, 30]];
  let sc = new Scene({ side: 45, seed: 5 }), v = setupVision(sc);
  ticks(sc, v, 30); eq('Cible immobile : aucune détection', v.hits.length, 0);

  sc = new Scene({ side: 45, seed: 5 }); v = setupVision(sc);
  aim.forEach(([x, y]) => { sc.throwAt(x, y); ticks(sc, v); });
  eq('3 fléchettes vues', v.hits.length, 3);
  v.hits.length = 0;
  for (let i = 0; i < 2; i++) { sc.remove(0); ticks(sc, v); }
  eq('Retirer les fléchettes une par une ne crée pas de coup', v.hits.length, 0);
  await pause();

  sc = new Scene({ side: 45, seed: 5 }); v = setupVision(sc);
  sc.throwAt(0, -60); ticks(sc, v); v.hits.length = 0;
  for (let i = 0; i < 5; i++) { sc.hand = { x: -150 + i * 60, y: 60 }; sc.render(); ticks(sc, v, 1); }
  sc.hand = { x: 60, y: 60 }; sc.render(); ticks(sc, v, 6); sc.hand = false; sc.render(); ticks(sc, v);
  eq('Main devant la cible, même immobile : aucun coup', v.hits.length, 0);
  sc.throwAt(60, 40); ticks(sc, v); eq('Fléchette suivante vue après la main', v.hits.length, 1);
  await pause();

  // L'éclairage change franchement, puis on continue
  sc = new Scene({ side: 45, seed: 5 }); v = setupVision(sc);
  sc.gain = 0.7; ticks(sc, v); sc.throwAt(0, -60); ticks(sc, v);
  eq('Lumière baissée de 30 % : la fléchette suivante est vue', v.hits.length, 1);
  sc.clear(); ticks(sc, v); check('… et le retrait aussi', v.empties >= 1, `${v.empties} retrait(s)`);
  await pause();

  // « Joueur suivant » touché alors que les fléchettes sont encore plantées
  sc = new Scene({ side: 45, seed: 5 }); v = setupVision(sc);
  aim.forEach(([x, y]) => { sc.throwAt(x, y); ticks(sc, v); });
  v.hits.length = 0;
  if (v.startTurn) v.startTurn(); else v.resetReference();
  sc.remove(0); ticks(sc, v); sc.clear(); ticks(sc, v);
  eq('« Joueur suivant » avant de retirer : pas de faux coup', v.hits.length, 0);
  sc.throwAt(0, -60); ticks(sc, v); eq('… puis le coup suivant est compté', v.hits.length, 1);
  await pause();

  group = 'Performance';
  for (const [n, W, H] of [['horizontal', 1280, 720], ['vertical', 720, 1280]]) {
    sc = new Scene({ side: 30, W, H }); v = setupVision(sc);
    const ts = [];
    for (let i = 0; i < 15; i++) { const t0 = performance.now(); v.tick(); ts.push(performance.now() - t0); }
    ts.sort((a, b) => a - b);
    check(`Analyse d'une image, téléphone ${n}`, ts[7] < 20, `${ts[7].toFixed(1)} ms sur ce PC`);
  }
}

export async function run() {
  results.length = 0;
  testBoard();
  testGames();
  await testVision();
  return results;
}
