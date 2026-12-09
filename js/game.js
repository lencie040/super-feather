// 判定・コンボ・チャージ・きょりのルール。画面や音には触らない（node でも動く）。

export const JUDGES = [
  { name: 'PERFECT+', win: 25, cls: 'pp' },
  { name: 'PERFECT', win: 40, cls: 'p' },
  { name: 'GREAT', win: 80, cls: 'gr' },
  { name: 'GOOD', win: 100, cls: 'gd' },
];
export const MISS = { name: 'MISS', cls: 'ms' };
export const WINDOW = 100;
export const CHARGE = { 'PERFECT+': 10, PERFECT: 8, GREAT: 5, GOOD: 2, MISS: 0 };
export const FLAP_MULT = { 'PERFECT+': 1, PERFECT: 1, GREAT: 0.85, GOOD: 0.6 };
export const SCORE_W = { 'PERFECT+': 1, PERFECT: 0.95, GREAT: 0.7, GOOD: 0.35, MISS: 0 };
export const COMBO_OK = new Set(['PERFECT+', 'PERFECT', 'GREAT']);
export const CLEAR_RATE = 0.6;
export const LONG_RELEASE_GRACE = 120; // 終点のこれだけ前なら離してもOK
export const DIFFS = ['easy', 'normal', 'hard', 'expert'];
export const NOTE_TYPES = ['tap', 'drag', 'long', 'flap'];

export function judgeOf(delta) {
  const a = Math.abs(delta);
  for (const j of JUDGES) if (a <= j.win) return j.name;
  return null;
}

// 譜面JSONを検証して内部形式にする
export function readChart(json) {
  if (!json || !Array.isArray(json.notes)) throw new Error('notes がありません');
  const notes = [];
  for (const raw of json.notes) {
    const type = raw.type, lane = raw.lane | 0, t = +raw.t;
    if (!NOTE_TYPES.includes(type) || !isFinite(t)) continue;
    if (type === 'flap' ? (lane !== 4 && lane !== 5) : (lane < 0 || lane > 3)) continue;
    const n = { t, type, lane };
    if (type === 'long') { n.end = +raw.end; if (!(n.end > t + 50)) { n.type = 'tap'; delete n.end; } }
    notes.push(n);
  }
  notes.sort((a, b) => a.t - b.t || a.lane - b.lane);
  notes.forEach((n, i) => { n.id = i; });
  return notes;
}

// 全部 PERFECT+ のときに進めるきょり
export function maxDistance(notes) {
  const events = notes.map(n => ({ t: n.type === 'long' ? n.end : n.t, flap: n.type === 'flap' }));
  events.sort((a, b) => a.t - b.t || a.flap - b.flap);
  let charge = 0, dist = 0;
  for (const e of events) {
    charge += CHARGE['PERFECT+'];
    if (e.flap) { dist += charge * FLAP_MULT['PERFECT+']; charge = 0; }
  }
  return dist;
}

export function rankOf(score) {
  return score >= 990000 ? 'SSS' : score >= 970000 ? 'SS' : score >= 940000 ? 'S' : score >= 900000 ? 'AA'
    : score >= 850000 ? 'A' : score >= 750000 ? 'B' : score >= 600000 ? 'C' : 'D';
}

export class Play {
  constructor(notes, hooks = {}) {
    this.notes = notes.map(n => ({ ...n, done: false, holding: false, head: null }));
    this.hooks = hooks;
    this.auto = !!hooks.auto;
    this.byLane = [[], [], [], [], [], []];
    for (const n of this.notes) this.byLane[n.lane].push(n);
    this.ptr = [0, 0, 0, 0, 0, 0];
    this.held = [false, false, false, false, false, false];
    this.counts = { 'PERFECT+': 0, PERFECT: 0, GREAT: 0, GOOD: 0, MISS: 0 };
    this.combo = 0; this.maxCombo = 0;
    this.charge = 0; this.distance = 0;
    this.fast = 0; this.slow = 0;
    this.weight = 0;
    this.total = this.notes.length;
    this.maxDist = maxDistance(notes);
    this.lastTime = notes.reduce((m, n) => Math.max(m, n.end || n.t), 0);
  }

  get score() { return this.total ? Math.floor(this.weight / this.total * 1000000) : 0; }
  get judgedCount() { let s = 0; for (const k in this.counts) s += this.counts[k]; return s; }
  get cleared() { return this.maxDist > 0 && this.distance >= this.maxDist * CLEAR_RATE - 1e-6; }

  // ノーツ1つ分の結果を確定する
  finish(n, name, delta) {
    n.done = true; n.holding = false; n.result = name;
    this.counts[name]++;
    this.weight += SCORE_W[name];
    if (COMBO_OK.has(name)) { this.combo++; this.maxCombo = Math.max(this.maxCombo, this.combo); } else this.combo = 0;
    if (delta != null && name !== 'PERFECT+' && name !== 'MISS') { if (delta < 0) this.fast++; else this.slow++; }
    if (n.type === 'flap') {
      this.charge += CHARGE[name];
      if (name === 'MISS') { this.charge = Math.floor(this.charge * 0.5); this.hooks.onFlap?.(n, name, 0); }
      else { const gain = this.charge * FLAP_MULT[name]; this.distance += gain; this.hooks.onFlap?.(n, name, gain); this.charge = 0; }
    } else this.charge += CHARGE[name];
    this.hooks.onJudge?.(n, name, delta);
  }

  advance(lane) {
    const arr = this.byLane[lane];
    while (this.ptr[lane] < arr.length && arr[this.ptr[lane]].done) this.ptr[lane]++;
  }

  keyDown(lane, t) {
    if (this.held[lane]) return null;
    this.held[lane] = true;
    const arr = this.byLane[lane];
    for (let i = this.ptr[lane]; i < arr.length; i++) {
      const n = arr[i];
      if (n.done || n.holding) continue;
      if (n.t - t > WINDOW) break;
      if (n.type === 'drag') {
        // ドラッグは押していれば PERFECT+（遅れて押しても判定内ならOK）
        if (t >= n.t - WINDOW && t - n.t <= WINDOW) { if (t >= n.t) { this.finish(n, 'PERFECT+', null); this.advance(lane); return n; } }
        continue;
      }
      const delta = t - n.t;
      const name = judgeOf(delta);
      if (!name) continue;
      if (n.type === 'long') {
        n.holding = true; n.head = name; n.headDelta = delta;
        this.hooks.onHead?.(n, name, delta);
        return n;
      }
      this.finish(n, name, delta);
      this.advance(lane);
      return n;
    }
    return null;
  }

  keyUp(lane, t) {
    this.held[lane] = false;
    const arr = this.byLane[lane];
    for (let i = this.ptr[lane]; i < arr.length; i++) {
      const n = arr[i];
      if (n.holding) {
        if (t >= n.end - LONG_RELEASE_GRACE) this.finish(n, n.head, n.headDelta);
        else { this.finish(n, 'MISS', null); this.hooks.onLongBreak?.(n); }
        this.advance(lane);
        return n;
      }
      if (n.t > t + WINDOW) break;
    }
    return null;
  }

  update(now) {
    for (let lane = 0; lane < 6; lane++) {
      const arr = this.byLane[lane];
      for (let i = this.ptr[lane]; i < arr.length; i++) {
        const n = arr[i];
        if (n.done) continue;
        if (n.t > now + WINDOW) break;
        if (this.auto) {
          if (n.t <= now) {
            if (n.type === 'long') {
              if (!n.holding) { n.holding = true; n.head = 'PERFECT+'; n.headDelta = 0; this.hooks.onHead?.(n, 'PERFECT+', 0); this.hooks.onAutoKey?.(lane, true); }
              else if (now >= n.end) { this.finish(n, 'PERFECT+', 0); this.hooks.onAutoKey?.(lane, false); }
            } else { this.finish(n, 'PERFECT+', 0); this.hooks.onAutoKey?.(lane, 'tap'); }
          }
          continue;
        }
        if (n.holding) { if (now >= n.end) this.finish(n, n.head, n.headDelta); continue; }
        if (n.type === 'drag' && this.held[lane] && now >= n.t) { this.finish(n, 'PERFECT+', null); continue; }
        if (now - n.t > WINDOW) this.finish(n, 'MISS', null);
      }
      this.advance(lane);
    }
  }

  get finished() { return this.notes.every(n => n.done); }
}
