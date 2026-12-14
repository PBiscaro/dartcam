import { CALIB_TARGETS, R, SECTORS, applyH, computeHomography, invert3, makeHit, scoreAt } from './board.js?v=5';
import { DartVision } from './vision.js?v=5';
import { CRICKET_NUMS, MODES, checkout, createGame } from './games.js?v=5';
import { startDemo } from './demo.js?v=5';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem('dartcam.' + k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem('dartcam.' + k, JSON.stringify(v)),
};
const DEMO = new URLSearchParams(location.search).has('demo');

// ---------------- État global ----------------
let game = null;
let setup = store.get('setup', { mode: 'x01', start: 501, doubleOut: true, doubleIn: false, noScore: false, players: ['Joueur 1', 'Joueur 2'] });
let settings = { threshold: 30, minArea: 20, tipMode: 'auto', tipOffset: 0, auto: true, debug: false, voice: false, ...store.get('settings', {}) };
// v2 : nouvelle détection de la pointe, l'ancien prolongement n'a plus de sens
if (settings.v !== 2) { settings.tipOffset = 0; settings.v = 2; store.set('settings', settings); }
const visionSettings = () => ({ threshold: settings.threshold, minArea: settings.minArea, tipMode: settings.tipMode, tipOffset: settings.tipOffset });
let calib = { active: false, points: [], aspect: 0, H: null, Hinv: null, drag: -1, ...store.get('calib2', {}) };
const aspect = () => video.videoWidth / video.videoHeight;
let padMult = 1;
let padEditIdx = -1;
let demo = null;

const video = document.createElement('video');
video.playsInline = true;
video.muted = true;
const vision = new DartVision(video);
Object.assign(vision.settings, visionSettings());

// ---------------- Écran de configuration ----------------
function renderSetup() {
  $$('#modeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === setup.mode));
  $$('#startSeg button').forEach((b) => b.classList.toggle('on', +b.dataset.v === setup.start));
  $('#x01Opts').hidden = setup.mode !== 'x01';
  $('#cricketOpts').hidden = setup.mode !== 'cricket';
  $('#doubleOut').checked = setup.doubleOut;
  $('#doubleIn').checked = setup.doubleIn;
  $('#noScore').checked = setup.noScore;
  const list = $('#playerList');
  list.innerHTML = '';
  setup.players.forEach((name, i) => {
    const row = document.createElement('div');
    row.className = 'playerRow';
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.value = name;
    inp.oninput = () => { setup.players[i] = inp.value; store.set('setup', setup); };
    const del = document.createElement('button');
    del.textContent = '✕';
    del.disabled = setup.players.length <= 1;
    del.onclick = () => { setup.players.splice(i, 1); store.set('setup', setup); renderSetup(); };
    row.append(inp, del);
    list.append(row);
  });
}
$('#modeSeg').onclick = (e) => { const m = e.target.dataset.mode; if (m) { setup.mode = m; store.set('setup', setup); renderSetup(); } };
$('#startSeg').onclick = (e) => { const v = +e.target.dataset.v; if (v) { setup.start = v; store.set('setup', setup); renderSetup(); } };
['doubleOut', 'doubleIn', 'noScore'].forEach((id) => ($('#' + id).onchange = (e) => { setup[id] = e.target.checked; store.set('setup', setup); }));
$('#addPlayer').onclick = () => { setup.players.push('Joueur ' + (setup.players.length + 1)); store.set('setup', setup); renderSetup(); };

$('#startGame').onclick = async () => {
  const players = setup.players.map((p, i) => p.trim() || 'Joueur ' + (i + 1));
  game = createGame(setup.mode, players, { start: setup.start, doubleOut: setup.doubleOut, doubleIn: setup.doubleIn, noScore: setup.noScore });
  $('#modeTitle').textContent = setup.mode === 'x01' ? `${setup.start}${setup.doubleOut ? ' · double out' : ''}` : MODES[setup.mode].name;
  showScreen('game');
  renderGame();
  await startCamera();
  if (game) requestWakeLock();
};

function showScreen(id) {
  $$('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
}

$('#quit').onclick = () => {
  if (game && game.state.winner === null && !confirm('Quitter la partie en cours ?')) return;
  endGame();
};

/** Retour à l'accueil : on libère la caméra et l'écran. */
function endGame() {
  game = null;
  stopCamera();
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  $$('.sheet').forEach((s) => (s.hidden = true));
  showScreen('setup');
}

// ---------------- Caméra ----------------
function stopCamera() {
  video.srcObject?.getTracks().forEach((t) => t.stop());
  video.srcObject = null;
  demo?.stop();
  demo = null;
}

async function startCamera() {
  if (video.srcObject) return;
  const msg = $('#camMsg');
  if (DEMO) {
    demo = startDemo(video);
    msg.textContent = '';
    if (!$('#demoBtn')) addDemoButton();
  } else {
    try {
      msg.textContent = 'Ouverture de la caméra…';
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      if (!game) return stream.getTracks().forEach((t) => t.stop()); // partie quittée entre-temps
      video.srcObject = stream;
      msg.textContent = '';
    } catch (err) {
      msg.textContent = (window.isSecureContext ? 'Caméra indisponible : ' + err.message : 'La caméra demande une connexion HTTPS.') + ' — vous pouvez saisir les coups à la main.';
      return;
    }
  }
  await video.play().catch(() => {});
  await new Promise((r) => (video.readyState >= 2 ? r() : (video.onloadeddata = r)));
  // les premières images sont noires ou mal exposées : elles ne doivent pas servir de référence
  await new Promise((r) => setTimeout(r, 1000));
  if (!game) return stopCamera();
  if (DEMO) { calib.points = demo.calibPoints(); calib.aspect = aspect(); }
  if (calib.points.length === 4 && Math.abs(calib.aspect - aspect()) < 0.02) {
    calib.active = false;
    applyCalibration(true);
    warnAngle();
  } else startCalibration();
}

function addDemoButton() {
  const b = document.createElement('button');
  b.id = 'demoBtn';
  b.textContent = '🎯 Lancer (démo)';
  b.onclick = () => demo?.throwRandom();
  $('.camTools').prepend(b);
}

$('#toggleCam').onclick = () => $('#camWrap').classList.toggle('hidden');

// ---------------- Calibration ----------------
// téléphone tourné ou autre caméra : la calibration ne correspond plus à l'image
video.addEventListener('resize', () => {
  if (game && calib.H && !calib.active && Math.abs(calib.aspect - aspect()) > 0.02) startCalibration();
});

function startCalibration() {
  calib.active = true;
  calib.points = [];
  calib.H = null;
  calib.Hinv = null;
  vision.H = null;
  view.style.touchAction = 'none';
  $('#calibBtn').classList.add('on');
  $('#calibBtn').textContent = 'Terminer';
}

function finishCalibration() {
  if (calib.points.length < 4) {
    toast('Touchez les 4 repères', 1200);
    return;
  }
  if (!validQuad(calib.points)) {
    toast('Repères incohérents : recommencez dans l\'ordre 20, 6, 3, 11', 2500);
    startCalibration();
    return;
  }
  calib.aspect = aspect();
  calib.active = false;
  view.style.touchAction = '';
  $('#calibBtn').classList.remove('on');
  $('#calibBtn').textContent = 'Calibrer';
  applyCalibration();
  if (!warnAngle()) toast('Calibration OK', 900);
}

/** De face, les ailettes cachent la pointe : on demande de décaler le téléphone. */
function warnAngle() {
  if (!(vision.pose?.angle < 20)) return false;
  toast('Téléphone trop de face : décalez-le sur le côté (30 à 45°) puis recalibrez', 5000);
  return true;
}

/** Les 4 repères doivent former un quadrilatère convexe, dans le bon ordre. */
function validQuad(p) {
  return p.every((a, i) => {
    const b = p[(i + 1) % 4], c = p[(i + 2) % 4];
    return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) > 0.002;
  });
}

function applyCalibration(keepReference = false) {
  calib.H = computeHomography(CALIB_TARGETS, calib.points);
  calib.Hinv = calib.H && invert3(calib.H);
  if (!calib.H) return;
  if (calib.active) return;
  if (!DEMO) store.set('calib2', { points: calib.points, aspect: calib.aspect });
  vision.setCalibration(calib.H, keepReference);
}

$('#calibBtn').onclick = () => (calib.active ? finishCalibration() : startCalibration());
$('#resetRefBtn').onclick = () => { vision.resetReference(); toast('Référence mise à jour', 900); };

const view = $('#view');
function toNorm(e) {
  const r = view.getBoundingClientRect();
  return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
}
view.addEventListener('pointerdown', (e) => {
  calib.tapped = calib.active; // le clic qui suit appartient à la calibration
  const p = toNorm(e);
  if (calib.active) {
    const r = view.getBoundingClientRect();
    const near = calib.points.findIndex((q) => Math.hypot((q.x - p.x) * r.width, (q.y - p.y) * r.height) < 30);
    if (near >= 0) {
      calib.drag = near;
      view.setPointerCapture(e.pointerId);
    } else if (calib.points.length < 4) {
      calib.points.push(p);
      if (calib.points.length === 4) applyCalibration();
    }
  }
});
// hors calibration : toucher l'image place une fléchette à cet endroit
// (« click » et non « pointerdown », pour pouvoir faire défiler la page avec le doigt)
view.addEventListener('click', (e) => {
  const p = toNorm(e);
  if (!calib.active && !calib.tapped && calib.Hinv && game) {
    const b = applyH(calib.Hinv, p.x, p.y);
    addHit({ ...scoreAt(b.x, b.y), pos: b, auto: false });
  }
});
view.addEventListener('pointermove', (e) => {
  if (calib.drag < 0) return;
  calib.points[calib.drag] = toNorm(e);
  applyCalibration();
});
['pointerup', 'pointercancel'].forEach((t) => view.addEventListener(t, () => (calib.drag = -1)));

// ---------------- Détection automatique ----------------
vision.onDart = (b, info) => {
  if (!game) return;
  addHit({ ...scoreAt(b.x, b.y), pos: b, auto: true, unsure: info.hidden });
};
vision.onEmpty = () => {
  if (game && game.state.turn.length > 0 && game.state.winner === null) nextPlayer();
};
vision.onStatus = (s) => ($('#status').textContent = s);

setInterval(() => {
  if (!game || !settings.auto || calib.active || !vision.H) return;
  vision.acceptDarts = !game.state.turnOver && game.state.winner === null;
  vision.tick();
}, 120);

// ---------------- Actions de jeu ----------------
function addHit(hit) {
  if (game.state.turnOver || game.state.winner !== null) {
    toast('Tour terminé : joueur suivant', 1200);
    return;
  }
  const msg = game.addDart(hit);
  if (msg) toast(msg, 1500);
  else toast(hit.label, 700);
  renderGame();
  if (game.state.turnOver) announceTurn();
}

function nextPlayer() {
  game.nextPlayer();
  renderGame();
  speak(game.player.name, true);
}

$('#nextBtn').onclick = () => {
  if (!game) return;
  if (game.state.winner !== null) return endGame();
  if (!game.state.turnOver && game.state.turn.length < 3) announceTurn();
  nextPlayer();
  vision.startTurn(); // s'il reste des fléchettes plantées, la détection attend leur retrait
};
$('#undoBtn').onclick = () => { if (game && game.undo()) renderGame(); };
$('#padBtn').onclick = () => openPad(-1);

function announceTurn() {
  const s = game.state;
  if (s.winner !== null) return speak(`${game.player.name} gagne la partie !`);
  if (s.bust) return speak('Bust');
  if (s.mode === 'x01') speak(String(game.turnTotal()));
}

// ---------------- Pavé manuel ----------------
function buildPad() {
  const g = $('#padGrid');
  g.innerHTML = '';
  for (let n = 1; n <= 20; n++) {
    const b = document.createElement('button');
    b.textContent = n;
    b.onclick = () => padHit(makeHit(n, padMult));
    g.append(b);
  }
  const mk = (label, hit, cls) => {
    const b = document.createElement('button');
    b.textContent = label;
    if (cls) b.className = cls;
    b.onclick = () => padHit(hit());
    g.append(b);
  };
  mk('25', () => makeHit(25, 1));
  mk('Bull', () => makeHit(25, 2));
  mk('Raté', () => makeHit(0, 0), 'wide');
  mk('Effacer', () => null, 'del');
}
function openPad(idx) {
  padEditIdx = idx;
  padMult = 1;
  $$('#multSeg button').forEach((b) => b.classList.toggle('on', b.dataset.m === '1'));
  $('#padTitle').textContent = idx >= 0 ? `Corriger la fléchette ${idx + 1}` : 'Saisir un coup';
  $('#padGrid .del').hidden = idx < 0; // rien à effacer pour un nouveau coup
  $('#pad').hidden = false;
}
function padHit(hit) {
  $('#pad').hidden = true;
  if (!game) return;
  if (padEditIdx >= 0) {
    if (!hit) {
      // supprime la fléchette : on rejoue le tour sans elle
      const darts = game.state.turn.filter((_, i) => i !== padEditIdx);
      const n = game.state.turn.length;
      for (let i = 0; i < n; i++) game.undo();
      darts.forEach((d) => game.addDart(d));
    } else game.replaceDart(padEditIdx, { ...hit, auto: false });
    renderGame();
  } else if (hit) addHit({ ...hit, auto: false });
}
$('#multSeg').onclick = (e) => {
  const m = +e.target.dataset.m;
  if (!m) return;
  padMult = m;
  $$('#multSeg button').forEach((b) => b.classList.toggle('on', +b.dataset.m === m));
};
$$('[data-close]').forEach((b) => (b.onclick = () => (b.closest('.sheet').hidden = true)));

// ---------------- Réglages ----------------
function initSettings() {
  $('#thr').value = settings.threshold;
  $('#area').value = settings.minArea;
  $('#autoDetect').checked = settings.auto;
  $('#showDebug').checked = settings.debug;
  $('#voice').checked = settings.voice;
  const upd = () => {
    $('#thrOut').textContent = settings.threshold;
    $('#areaOut').textContent = settings.minArea;
    $('#offOut').textContent = settings.tipOffset;
    $$('#tipSeg button').forEach((b) => b.classList.toggle('on', b.dataset.t === settings.tipMode));
    Object.assign(vision.settings, visionSettings());
    store.set('settings', settings);
  };
  $('#thr').oninput = (e) => { settings.threshold = +e.target.value; upd(); };
  $('#area').oninput = (e) => { settings.minArea = +e.target.value; upd(); };
  $('#tipOff').value = settings.tipOffset;
  $('#tipOff').oninput = (e) => { settings.tipOffset = +e.target.value; upd(); };
  $('#autoDetect').onchange = (e) => { settings.auto = e.target.checked; upd(); if (settings.auto) vision.startTurn(); };
  $('#showDebug').onchange = (e) => { settings.debug = e.target.checked; upd(); };
  $('#voice').onchange = (e) => { settings.voice = e.target.checked; upd(); };
  $('#tipSeg').onclick = (e) => { if (e.target.dataset.t) { settings.tipMode = e.target.dataset.t; upd(); } };
  upd();
}
$('#settingsBtn').onclick = () => ($('#settings').hidden = false);

// ---------------- Rendu du jeu ----------------
function renderGame() {
  if (!game) return;
  const s = game.state;
  const p = game.player;
  $('#curName').textContent = s.winner !== null ? '🏆 ' + s.players[s.winner].name : p.name;
  $('#turnTotal').textContent = s.mode === 'x01' ? (s.bust ? 'BUST' : game.turnTotal()) : '';

  const td = $('#turnDarts');
  td.innerHTML = '';
  for (let i = 0; i < 3; i++) {
    const d = s.turn[i];
    const el = document.createElement('div');
    el.className = 'dart' + (d ? (d.auto ? ' auto' : '') + (d.unsure ? ' unsure' : '') : ' empty');
    el.textContent = d ? d.label + (d.unsure ? ' ?' : '') : '–';
    if (d) el.onclick = () => openPad(i);
    td.append(el);
  }

  let hint = '';
  if (s.winner !== null) hint = `${s.players[s.winner].name} remporte la partie !`;
  else if (s.turnOver) hint = settings.auto && vision.H ? 'Retirez les fléchettes (ou touchez « Joueur suivant »)' : 'Touchez « Joueur suivant »';
  else if (s.mode === 'x01' && s.opts.doubleOut && p.opened) {
    const co = checkout(p.score, 3 - s.turn.length);
    if (co) hint = 'Finish : ' + co.map((d) => d.label).join(' · ');
  } else if (s.mode === 'clock') hint = 'Cible : ' + (p.target === 25 ? 'Bull' : p.target);
  // pointe cachée par une autre fléchette : le score est une estimation
  if (s.turn.some((d) => d.unsure)) hint = 'Pointe cachée : vérifiez la fléchette « ? » (touchez-la pour la corriger). ' + hint;
  $('#hint').textContent = hint;
  $('#nextBtn').textContent = s.winner !== null ? 'Nouvelle partie' : 'Joueur suivant ▶';

  const sb = $('#scoreboard');
  if (s.mode === 'cricket') sb.innerHTML = renderCricket(s);
  else {
    sb.innerHTML = s.players.map((pl, i) => {
      const cls = 'pcard' + (i === s.current && s.winner === null ? ' cur' : '') + (i === s.winner ? ' win' : '');
      const big = s.mode === 'x01' ? pl.score : pl.target === 25 ? 'Bull' : pl.target;
      const avg = pl.darts ? ((pl.points / pl.darts) * 3).toFixed(1) : '–';
      const meta = s.mode === 'x01' ? `Moy. ${avg} / 3 fl. · ${pl.darts} fléchettes${pl.opened ? '' : ' · pas encore ouvert'}` : `${pl.darts} fléchettes`;
      return `<div class="${cls}"><div><div>${esc(pl.name)}</div><div class="meta">${meta}</div></div><div class="big">${big}</div></div>`;
    }).join('');
  }
}

function renderCricket(s) {
  const mark = (n) => (n <= 0 ? '' : n === 1 ? '<span class="mk">/</span>' : n === 2 ? '<span class="mk">✕</span>' : '<span class="mk mk3">ⓧ</span>');
  const head = s.players.map((p, i) => `<th class="${i === s.current ? 'cur' : ''}">${esc(p.name)}</th>`).join('');
  const rows = CRICKET_NUMS.map((n) => {
    const closedAll = s.players.every((p) => p.marks[n] >= 3);
    const cells = s.players.map((p) => `<td class="${closedAll ? 'closed-all' : ''}">${mark(p.marks[n])}</td>`).join('');
    return `<tr><td class="num">${n === 25 ? 'Bull' : n}</td>${cells}</tr>`;
  }).join('');
  const pts = s.players.map((p) => `<td><strong>${p.score}</strong></td>`).join('');
  return `<table class="cricket"><tr><th></th>${head}</tr>${rows}<tr><td class="num">Pts</td>${pts}</tr></table>`;
}

const esc = (t) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// ---------------- Dessin de la vidéo + superposition ----------------
const vctx = view.getContext('2d');
function draw() {
  requestAnimationFrame(draw);
  if (!game || video.readyState < 2) return;
  const dpr = window.devicePixelRatio || 1;
  const W = Math.round(view.clientWidth * dpr);
  const H = Math.round((W * video.videoHeight) / video.videoWidth);
  if (view.width !== W || view.height !== H) { view.width = W; view.height = H; }
  vctx.drawImage(video, 0, 0, W, H);
  const px = (p) => ({ x: p.x * W, y: p.y * H });
  const proj = (x, y) => px(applyH(calib.H, x, y));

  if (calib.H) {
    vctx.strokeStyle = calib.active ? 'rgba(240,180,41,0.9)' : 'rgba(47,179,107,0.55)';
    vctx.lineWidth = 1.5 * dpr;
    for (const r of [R.bullIn, R.bullOut, R.tripleIn, R.tripleOut, R.doubleIn, R.doubleOut]) {
      vctx.beginPath();
      for (let k = 0; k <= 72; k++) {
        const a = (k / 72) * Math.PI * 2;
        const q = proj(r * Math.sin(a), -r * Math.cos(a));
        k ? vctx.lineTo(q.x, q.y) : vctx.moveTo(q.x, q.y);
      }
      vctx.stroke();
    }
    for (let i = 0; i < 20; i++) {
      const a = ((i * 18 - 9) * Math.PI) / 180;
      const p1 = proj(R.bullOut * Math.sin(a), -R.bullOut * Math.cos(a));
      const p2 = proj(R.doubleOut * Math.sin(a), -R.doubleOut * Math.cos(a));
      vctx.beginPath(); vctx.moveTo(p1.x, p1.y); vctx.lineTo(p2.x, p2.y); vctx.stroke();
    }
    if (calib.active) {
      vctx.fillStyle = '#f0b429';
      vctx.font = `${12 * dpr}px system-ui`;
      vctx.textAlign = 'center';
      SECTORS.forEach((n, i) => {
        const a = (i * 18 * Math.PI) / 180;
        const q = proj(190 * Math.sin(a), -190 * Math.cos(a));
        vctx.fillText(n, q.x, q.y + 4 * dpr);
      });
    }
  }

  if (calib.active) {
    calib.points.forEach((p, i) => {
      const q = px(p);
      vctx.fillStyle = '#e5483b';
      vctx.beginPath(); vctx.arc(q.x, q.y, 7 * dpr, 0, Math.PI * 2); vctx.fill();
      vctx.fillStyle = '#fff';
      vctx.font = `bold ${11 * dpr}px system-ui`;
      vctx.textAlign = 'center';
      vctx.fillText(i + 1, q.x, q.y + 4 * dpr);
    });
    $('#camMsg').textContent = calib.points.length < 4
      ? `Calibration ${calib.points.length + 1}/4 : touchez le ${CALIB_TARGETS[calib.points.length].label} (bord extérieur)`
      : 'Ajustez les points en les faisant glisser, puis « Terminer »';
  } else if ($('#camMsg').textContent.startsWith('Calibration') || $('#camMsg').textContent.startsWith('Ajustez')) {
    $('#camMsg').textContent = '';
  }

  // zone détectée (debug)
  if (settings.debug && vision.debug) {
    const { blob, w, tip, crop } = vision.debug;
    vctx.fillStyle = 'rgba(229,72,59,0.5)';
    const k = 1 / crop.scale, sx = (W / video.videoWidth) * k, sy = (H / video.videoHeight) * k;
    const bx = (crop.x / video.videoWidth) * W, by = (crop.y / video.videoHeight) * H;
    for (const i of blob) vctx.fillRect(bx + (i % w) * sx, by + ((i / w) | 0) * sy, sx, sy);
    vctx.strokeStyle = '#fff';
    vctx.beginPath(); vctx.arc(bx + tip.x * sx, by + tip.y * sy, 6 * dpr, 0, Math.PI * 2); vctx.stroke();
  }

  // fléchettes du tour en cours
  if (calib.H && game) {
    game.state.turn.forEach((d, i) => {
      if (!d.pos) return;
      const q = proj(d.pos.x, d.pos.y);
      vctx.fillStyle = '#f0b429';
      vctx.strokeStyle = '#000';
      vctx.lineWidth = 2 * dpr;
      vctx.beginPath(); vctx.arc(q.x, q.y, 5 * dpr, 0, Math.PI * 2); vctx.fill(); vctx.stroke();
      vctx.font = `bold ${13 * dpr}px system-ui`;
      vctx.textAlign = 'left';
      vctx.strokeText(d.label, q.x + 8 * dpr, q.y - 6 * dpr);
      vctx.fillText(d.label, q.x + 8 * dpr, q.y - 6 * dpr);
    });
  }
}

// ---------------- Divers ----------------
let toastTimer;
function toast(text, ms = 1000) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

function speak(text, after = false) {
  if (!settings.voice || !window.speechSynthesis) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'fr-FR';
  if (!after) speechSynthesis.cancel(); // sinon on laisse finir l'annonce du score
  speechSynthesis.speak(u);
}

let wakeLock = null;
async function requestWakeLock() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* non supporté */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && game) requestWakeLock(); });

buildPad();
initSettings();
renderSetup();
draw();
navigator.serviceWorker?.register('sw.js').catch(() => {}); // fonctionne hors ligne
window.__dartcam = { get game() { return game; }, vision, calib, get demo() { return demo; } };
