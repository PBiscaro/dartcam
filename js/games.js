// Moteurs de jeu : X01 (301/501/701…), Cricket, Tour d'horloge.
// Chaque jeu garde un état sérialisable pour pouvoir annuler (undo).

import { makeHit } from './board.js?v=3';

export const MODES = {
  x01: { name: 'X01 (301 / 501 / 701)' },
  cricket: { name: 'Cricket' },
  clock: { name: "Tour d'horloge" },
};

export const CRICKET_NUMS = [20, 19, 18, 17, 16, 15, 25];

export function createGame(mode, players, opts = {}) {
  const base = {
    mode,
    opts,
    players: players.map((name) => ({ name, darts: 0, points: 0 })),
    current: 0,
    turn: [], // coups du tour en cours
    turnOver: false,
    bust: false,
    winner: null,
    round: 1,
    log: [], // résumé des tours
  };
  if (mode === 'x01') {
    base.players.forEach((p) => {
      p.score = opts.start || 501;
      p.opened = !opts.doubleIn;
      p.turnStart = p.score;
    });
  } else if (mode === 'cricket') {
    base.players.forEach((p) => {
      p.marks = Object.fromEntries(CRICKET_NUMS.map((n) => [n, 0]));
      p.score = 0;
    });
  } else if (mode === 'clock') {
    base.players.forEach((p) => (p.target = 1));
  }
  return new Game(base);
}

export class Game {
  constructor(state) {
    this.s = state;
    this.history = [];
  }

  get state() {
    return this.s;
  }
  get player() {
    return this.s.players[this.s.current];
  }

  save() {
    this.history.push(JSON.stringify(this.s));
    if (this.history.length > 200) this.history.shift();
  }

  undo() {
    const prev = this.history.pop();
    if (prev) this.s = JSON.parse(prev);
    return !!prev;
  }

  /** Ajoute un coup. Renvoie un petit message à afficher (ou null). */
  addDart(hit) {
    const s = this.s;
    if (s.winner !== null || s.turnOver) return null;
    this.save();
    const p = this.player;
    p.darts++;
    s.turn.push(hit);
    let msg = null;
    if (s.mode === 'x01') msg = this.x01(p, hit);
    else if (s.mode === 'cricket') msg = this.cricket(p, hit);
    else if (s.mode === 'clock') msg = this.clock(p, hit);
    if (s.turn.length >= 3) s.turnOver = true;
    return msg;
  }

  /** Remplace le coup n° idx du tour courant (correction manuelle). */
  replaceDart(idx, hit) {
    const s = this.s;
    if (idx < 0 || idx >= s.turn.length) return;
    const darts = s.turn.slice();
    darts[idx] = hit;
    // on revient au début du tour puis on rejoue les coups
    const n = s.turn.length;
    for (let i = 0; i < n; i++) this.undo();
    darts.forEach((d) => this.addDart(d));
  }

  nextPlayer() {
    const s = this.s;
    if (s.winner !== null) return;
    this.save();
    const p = this.player;
    // complète le tour avec des ratés si besoin (pour les stats)
    s.log.push({ player: s.current, darts: s.turn.map((d) => d.label), bust: s.bust });
    if (s.mode === 'x01') p.turnStart = p.score;
    s.turn = [];
    s.turnOver = false;
    s.bust = false;
    s.current = (s.current + 1) % s.players.length;
    if (s.current === 0) s.round++;
  }

  // ---------- X01 ----------
  x01(p, hit) {
    const s = this.s;
    const { doubleOut, doubleIn } = s.opts;
    const isDouble = hit.mult === 2;
    if (!p.opened) {
      if (doubleIn && isDouble) p.opened = true;
      else return null;
    }
    const rem = p.score - hit.value;
    if (rem < 0 || (doubleOut && rem === 1) || (rem === 0 && doubleOut && !isDouble)) {
      // bust : on revient au score du début du tour
      p.points -= p.turnStart - p.score;
      p.score = p.turnStart;
      s.bust = true;
      s.turnOver = true;
      return 'Bust !';
    }
    p.score = rem;
    p.points += hit.value;
    if (rem === 0) {
      s.winner = s.current;
      s.turnOver = true;
      return `${p.name} gagne !`;
    }
    return null;
  }

  // ---------- Cricket ----------
  cricket(p, hit) {
    const s = this.s;
    if (!CRICKET_NUMS.includes(hit.seg)) return null;
    const others = s.players.filter((o) => o !== p);
    for (let i = 0; i < hit.mult; i++) {
      if (p.marks[hit.seg] < 3) p.marks[hit.seg]++;
      else if (!s.opts.noScore && others.some((o) => o.marks[hit.seg] < 3)) {
        p.score += hit.seg;
        p.points += hit.seg;
      }
    }
    const allClosed = CRICKET_NUMS.every((n) => p.marks[n] >= 3);
    if (allClosed && others.every((o) => p.score >= o.score)) {
      s.winner = s.current;
      s.turnOver = true;
      return `${p.name} gagne !`;
    }
    return null;
  }

  // ---------- Tour d'horloge ----------
  clock(p, hit) {
    const s = this.s;
    if (hit.seg !== p.target) return null;
    p.points++;
    if (p.target === 25) {
      s.winner = s.current;
      s.turnOver = true;
      return `${p.name} gagne !`;
    }
    p.target = p.target === 20 ? 25 : p.target + 1;
    return null;
  }

  turnTotal() {
    return this.s.turn.reduce((a, d) => a + d.value, 0);
  }
}

// ---------- Suggestions de finish (X01, double out) ----------
// ordre de préférence : simples d'abord pour préparer, triples pour les gros scores
const ALL_DARTS = (() => {
  const l = [];
  for (let n = 20; n >= 1; n--) l.push(makeHit(n, 1));
  l.push(makeHit(25, 1));
  for (let n = 20; n >= 1; n--) l.push(makeHit(n, 3));
  l.push(makeHit(25, 2));
  for (let n = 20; n >= 1; n--) l.push(makeHit(n, 2));
  return l;
})();
// doubles préférés des joueurs (D20, D16, D8…)
const FINISHERS = [20, 16, 8, 10, 12, 18, 4, 6, 14, 2, 5, 3, 7, 9, 11, 13, 15, 17, 19, 1]
  .map((n) => makeHit(n, 2))
  .concat([makeHit(25, 2)]);
const cache = new Map();

export function checkout(score, dartsLeft = 3) {
  const key = score * 10 + dartsLeft;
  if (cache.has(key)) return cache.get(key);
  let res = null;
  if (score <= 170 && score > 1) {
    // pénalité de risque : double de préparation > bull > triple > simple
    const pen = (d) => (d.seg === 25 ? 4 : d.mult === 2 ? 6 : d.mult === 3 ? 1 : 0);
    const rank = (f) => FINISHERS.indexOf(f) * 0.5;
    let best = Infinity;
    const consider = (combo) => {
      const f = combo[combo.length - 1];
      const cost = rank(f) + combo.slice(0, -1).reduce((s, d) => s + pen(d), 0);
      if (cost < best) { best = cost; res = combo; }
    };
    const fin = (v) => FINISHERS.find((d) => d.value === v);
    if (fin(score)) consider([fin(score)]);
    if (!res && dartsLeft >= 2) {
      for (const a of ALL_DARTS) { const f = fin(score - a.value); if (f) consider([a, f]); }
    }
    if (!res && dartsLeft >= 3) {
      for (const a of ALL_DARTS) {
        for (const b of ALL_DARTS) {
          if (b.value > a.value) continue; // évite les doublons a/b inversés
          const f = fin(score - a.value - b.value);
          if (f) consider([a, b, f]);
        }
      }
    }
  }
  cache.set(key, res);
  return res;
}
