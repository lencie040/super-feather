// 譜面メーカー
import { DIFFS, readPackage, writePackage, listPublished, encodePath, idb, estimateLevel, safeFileName, newId, extOf } from './package.js?v=3';
import { maxDistance, readChart } from './game.js?v=3';

const $ = (s) => document.querySelector(s);
const DIFF_LABEL = { easy: 'EASY', normal: 'NORMAL', hard: 'HARD', expert: 'EXPERT' };
const DIFF_COLOR = { easy: '#6fcf98', normal: '#6fb4ef', hard: '#f08db3', expert: '#a184e8' };
// 段（上から）とゲーム内レーンの対応。キーボードの並び D F G H J K
const ROW_LANE = [0, 1, 4, 5, 2, 3];
const LANE_ROW = { 0: 0, 1: 1, 4: 2, 5: 3, 2: 4, 3: 5 };
const ROW_KEY = ['D', 'F', 'G', 'H', 'J', 'K'];
const KEY_LANE = { KeyD: 0, KeyF: 1, KeyG: 4, KeyH: 5, KeyJ: 2, KeyK: 3 };
const MIRROR = { 0: 3, 1: 2, 2: 1, 3: 0, 4: 5, 5: 4 };
const SNAPS = [4, 8, 12, 16, 24, 32, 48, 64];
const COLORS = { tap: '#8fcfff', long: '#ffaed2', drag: '#ffc78f', flap: '#7fe3d7' };
const isFlapLane = (l) => l === 4 || l === 5;

// ---------- 状態 ----------
let proj = null;          // { id, title, artist, preview, timing, charts: {diff: {notes, levelMode, level, designer}}, audioName, coverName }
let audioBlob = null, coverBlob = null, coverUrl = null;
let diff = 'normal';
let tool = 'tap';
let snapDiv = 16;
let cursor = 0;           // ms
let selection = new Set();
let clipboard = [];
let undoStack = [], redoStack = [];
let nextId = 1;
let duration = 0;         // ms
let peaks = null;         // 波形（1ms単位ではなく PEAK_RATE ごと）
const PEAK_RATE = 200;    // 1秒あたりの波形の点数
const view = { start: -500, pxPerMs: 0.25 };
let selTiming = 0;

const settings = Object.assign({ zoom: 45, rate: 1, metro: false, hits: true, volMusic: 80, volSe: 70, snap: 16 },
  JSON.parse(localStorage.getItem('sf:editor') || '{}'));
const saveSettings = () => { try { localStorage.setItem('sf:editor', JSON.stringify(settings)); } catch (e) { /* 保存不可 */ } };

const chart = () => proj.charts[diff];
const notes = () => chart().notes;

// ---------- 音 ----------
const audioEl = new Audio();
audioEl.preservesPitch = true;
let actx = null, seGain = null;
function ensureCtx() {
  if (!actx) { actx = new AudioContext(); seGain = actx.createGain(); seGain.connect(actx.destination); }
  if (actx.state === 'suspended') actx.resume();
  seGain.gain.value = settings.volSe / 100 * 0.6;
  return actx;
}
function beep(freq, len = 0.05, vol = 0.4, type = 'sine') {
  if (!actx) return;
  const t = actx.currentTime, o = actx.createOscillator(), g = actx.createGain();
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  o.connect(g); g.connect(seGain); o.start(t); o.stop(t + len + 0.02);
}
const hitSound = (type) => type === 'flap' ? beep(1320, 0.12, 0.35, 'triangle') : type === 'drag' ? beep(1600, 0.03, 0.18) : beep(990, 0.07, 0.4);

let playing = false, playStamp = 0, playStampT = 0, lastTickT = 0;
function playTime() {
  if (!playing) return cursor;
  const a = audioEl.currentTime * 1000;
  // currentTime は粗く更新されるので、前回との差を performance.now() で補う
  if (Math.abs(a - playStampT) > 1) { playStampT = a; playStamp = performance.now(); }
  return playStampT + (performance.now() - playStamp) * audioEl.playbackRate;
}
function play() {
  if (!audioBlob) return;
  ensureCtx();
  if (cursor >= duration - 50) cursor = 0;
  audioEl.currentTime = Math.max(0, cursor / 1000);
  audioEl.playbackRate = settings.rate;
  audioEl.volume = settings.volMusic / 100;
  playStampT = cursor; playStamp = performance.now(); lastTickT = cursor;
  audioEl.play().then(() => { playing = true; $('#b-play').textContent = '❚❚'; }).catch(e => status('再生できません: ' + e.message));
}
function stop() {
  if (!playing) return;
  cursor = Math.max(0, playTime());
  audioEl.pause(); playing = false;
  $('#b-play').textContent = '▶';
  finishRecordHolds();
  draw();
}
audioEl.addEventListener('ended', () => { stop(); cursor = duration; draw(); });

// ---------- タイミング ----------
function segments() {
  const tps = [...proj.timing].sort((a, b) => a.t - b.t);
  return tps.map((tp, i) => ({ ...tp, bl: 60000 / tp.bpm, end: i + 1 < tps.length ? tps[i + 1].t : Infinity, idx: proj.timing.indexOf(tp) }));
}
function segAt(t) { const ss = segments(); let s = ss[0]; for (const x of ss) if (x.t <= t + 0.5) s = x; return s; }
function snapStep(t) { const s = segAt(t); return snapDiv ? s.bl * 4 / snapDiv : 1; }
function snap(t) {
  if (!snapDiv) return Math.round(t);
  const s = segAt(t), step = s.bl * 4 / snapDiv;
  const k = Math.round((t - s.t) / step);
  return Math.round((s.t + k * step) * 1000) / 1000;
}
function measureAt(t) {
  const ss = segments(); let m = 0;
  for (const s of ss) {
    const bar = s.bl * s.meter;
    if (t < s.end || s.end === Infinity) return m + Math.floor((t - s.t) / bar) + 1;
    m += Math.round((s.end - s.t) / bar);
  }
  return m + 1;
}

// ---------- プロジェクト ----------
function emptyChart() { return { notes: [], levelMode: 'auto', level: 1, designer: '' }; }
function newProject(blob, name) {
  proj = {
    id: newId(), title: name.replace(/\.[^.]+$/, ''), artist: '', preview: 0,
    timing: [{ t: 0, bpm: 120, meter: 4 }],
    charts: Object.fromEntries(DIFFS.map(d => [d, emptyChart()])),
    audioName: name, coverName: null,
  };
  audioBlob = blob; coverBlob = null;
}
function fromPackage(pkg) {
  const m = pkg.meta;
  proj = {
    id: m.id || newId(), title: m.title || '', artist: m.artist || '', preview: m.preview || 0,
    timing: (m.timing && m.timing.length ? m.timing : [{ t: 0, bpm: m.bpm || 120, meter: 4 }]).map(x => ({ t: +x.t, bpm: +x.bpm, meter: x.meter || 4 })),
    charts: {}, audioName: m.audio, coverName: m.cover,
  };
  for (const d of DIFFS) {
    const c = pkg.charts[d];
    if (!c) { proj.charts[d] = emptyChart(); continue; }
    const off = +c.offset || 0;
    const list = readChart(c).map(n => ({ ...n, t: n.t + off, end: n.end != null ? n.end + off : undefined }));
    proj.charts[d] = { notes: list, levelMode: 'manual', level: c.level || estimateLevel(list), designer: c.designer || '' };
  }
  audioBlob = pkg.audioBlob; coverBlob = pkg.coverBlob;
}
function reassignIds() {
  nextId = 1;
  for (const d of DIFFS) for (const n of proj.charts[d].notes) n.id = nextId++;
}

async function loadAudio() {
  if (audioEl.src) URL.revokeObjectURL(audioEl.src);
  audioEl.src = URL.createObjectURL(audioBlob);
  ensureCtx();
  setLoading(true, '波形を作っています…');
  try {
    const buf = await actx.decodeAudioData(await audioBlob.arrayBuffer());
    duration = buf.duration * 1000;
    const ch = buf.getChannelData(0), ch2 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
    const per = Math.max(1, Math.floor(buf.sampleRate / PEAK_RATE));
    const n = Math.ceil(ch.length / per);
    peaks = new Float32Array(n);
    let mx = 0;
    for (let i = 0; i < n; i++) {
      let p = 0;
      for (let j = i * per, e = Math.min(ch.length, j + per); j < e; j++) { const v = Math.abs(ch[j]) + (ch2 ? Math.abs(ch2[j]) : 0); if (v > p) p = v; }
      peaks[i] = p; if (p > mx) mx = p;
    }
    if (mx > 0) for (let i = 0; i < n; i++) peaks[i] /= mx;
  } catch (e) {
    status('音源を読めませんでした: ' + e.message);
    duration = 60000; peaks = null;
  }
  setLoading(false);
}

async function openProject(after) {
  reassignIds();
  undoStack = []; redoStack = []; selection.clear();
  if (!DIFFS.some(d => proj.charts[d].notes.length) ) diff = 'normal';
  else if (!proj.charts[diff].notes.length) diff = DIFFS.find(d => proj.charts[d].notes.length);
  await loadAudio();
  renderCover();
  syncFields();
  cursor = Math.min(cursor, duration);
  closeModals();
  changed(false);
  if (after) status(after);
}

// ---------- 保存（下書き・書き出し） ----------
let saveTimer = null;
function scheduleSave() { clearTimeout(saveTimer); saveTimer = setTimeout(saveDraft, 700); }
async function saveDraft() {
  if (!proj) return;
  try {
    await idb.set('draft', { proj: JSON.parse(JSON.stringify(proj)), audioBlob, coverBlob, diff, cursor, saved: Date.now() });
    status('下書きを保存しました（' + new Date().toLocaleTimeString() + '）');
  } catch (e) { status('下書きを保存できませんでした: ' + e.message); }
}
async function restoreDraft() {
  const d = await idb.get('draft');
  if (!d) return false;
  proj = d.proj; audioBlob = d.audioBlob; coverBlob = d.coverBlob || null;
  diff = d.diff || 'normal'; cursor = d.cursor || 0;
  for (const dd of DIFFS) if (!proj.charts[dd]) proj.charts[dd] = emptyChart();
  await openProject('下書きを開きました');
  followCursor(cursor); draw(); drawOverview();
  return true;
}

function levelOf(d) {
  const c = proj.charts[d];
  return c.levelMode === 'manual' ? Math.max(1, Math.min(20, c.level | 0)) : estimateLevel(c.notes);
}
async function buildPackage() {
  const charts = {};
  for (const d of DIFFS) {
    const c = proj.charts[d];
    if (!c.notes.length) continue;
    const list = [...c.notes].sort((a, b) => a.t - b.t || a.lane - b.lane).map(n => {
      const o = { t: Math.round(n.t), type: n.type, lane: n.lane };
      if (n.type === 'long') o.end = Math.round(n.end);
      return o;
    });
    charts[d] = { level: levelOf(d), designer: c.designer || '', offset: 0, notes: list };
  }
  if (!Object.keys(charts).length) throw new Error('ノーツが1つもありません');
  const meta = {
    id: proj.id, title: proj.title || '無題', artist: proj.artist || '', preview: Math.round(proj.preview || 0),
    bpm: Math.round(proj.timing[0].bpm * 10) / 10,
    timing: [...proj.timing].sort((a, b) => a.t - b.t).map(x => ({ t: Math.round(x.t * 100) / 100, bpm: x.bpm, meter: x.meter })),
  };
  return writePackage({ meta, audioBlob, audioName: proj.audioName, coverBlob, coverName: proj.coverName, charts });
}
async function exportFile() {
  try {
    setLoading(true, '書き出し中…');
    const blob = await buildPackage();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = safeFileName(proj.title);
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    status(`${a.download} を書き出しました（${(blob.size / 1024 / 1024).toFixed(2)} MB）`);
  } catch (e) { status('書き出せませんでした: ' + e.message); alert('書き出せませんでした: ' + e.message); }
  finally { setLoading(false); }
}
async function testPlay(fromCursor) {
  if (!chart().notes.length) { status('この難易度にノーツがありません'); return; }
  stop();
  try {
    setLoading(true, 'テストプレイの準備中…');
    const blob = await buildPackage();
    await saveDraft();
    const from = fromCursor ? Math.max(0, cursor - 1500) : 0;
    await idb.set('testplay', { blob, diff, from });
    location.href = 'index.html?test=1';
  } catch (e) { setLoading(false); status('テストプレイできません: ' + e.message); }
}

// ---------- 編集の記録 ----------
function snapshot() { return JSON.stringify({ charts: proj.charts, timing: proj.timing }); }
function begin() { undoStack.push(snapshot()); if (undoStack.length > 300) undoStack.shift(); redoStack = []; }
function restore(json) {
  const s = JSON.parse(json); proj.charts = s.charts; proj.timing = s.timing;
  const ids = new Set(); for (const d of DIFFS) for (const n of proj.charts[d].notes) ids.add(n.id);
  selection = new Set([...selection].filter(id => ids.has(id)));
  changed();
}
function undo() { if (!undoStack.length) return; redoStack.push(snapshot()); restore(undoStack.pop()); status('元に戻しました'); }
function redo() { if (!redoStack.length) return; undoStack.push(snapshot()); restore(redoStack.pop()); status('やり直しました'); }
function changed(save = true) {
  renderDiffs(); renderTiming(); renderStats(); draw(); drawOverview();
  $('#b-undo').disabled = !undoStack.length; $('#b-redo').disabled = !redoStack.length;
  if (save) scheduleSave();
}

// ---------- ノーツ操作 ----------
function findAt(t, lane, tol = 2) { return notes().find(n => n.lane === lane && Math.abs(n.t - t) <= tol); }
function addNote(t, lane, type, end) {
  t = Math.max(0, t);
  if (isFlapLane(lane)) { type = 'flap'; end = undefined; }
  else if (type === 'flap') type = 'tap';
  if (findAt(t, lane)) return null;
  const n = { id: nextId++, t, type, lane };
  if (type === 'long') n.end = end;
  notes().push(n);
  return n;
}
function removeIds(ids) {
  if (!ids.size) return;
  begin();
  chart().notes = notes().filter(n => !ids.has(n.id));
  selection = new Set([...selection].filter(id => !ids.has(id)));
  changed();
}
function copySel(cut) {
  const list = notes().filter(n => selection.has(n.id)).sort((a, b) => a.t - b.t);
  if (!list.length) return;
  const o = list[0].t;
  clipboard = list.map(n => ({ t: n.t - o, type: n.type, lane: n.lane, end: n.end != null ? n.end - o : undefined }));
  status(`${list.length} 個${cut ? '切り取り' : 'コピー'}しました`);
  if (cut) removeIds(new Set(list.map(n => n.id)));
}
function paste() {
  if (!clipboard.length) return;
  begin();
  const at = snap(cursor);
  const placed = [];
  for (const c of clipboard) { const n = addNote(at + c.t, c.lane, c.type, c.end != null ? at + c.end : undefined); if (n) placed.push(n); }
  selection = new Set(placed.map(n => n.id));
  changed(); status(`${placed.length} 個貼り付けました`);
}
function mirrorSel() {
  const list = notes().filter(n => selection.has(n.id));
  if (!list.length) { status('反転するノーツを選んでください'); return; }
  begin();
  for (const n of list) n.lane = MIRROR[n.lane];
  changed();
}

// ---------- 画面 ----------
const tl = $('#tl'), tctx = tl.getContext('2d');
const ov = $('#ov'), octx = ov.getContext('2d');
const LABEL_W = 46, RULER_H = 24;
let W = 0, H = 0;
function rowH() { return (H - RULER_H) / 6; }
const tx = (t) => LABEL_W + (t - view.start) * view.pxPerMs;
const xt = (x) => (x - LABEL_W) / view.pxPerMs + view.start;
const rowY = (r) => RULER_H + rowH() * (r + 0.5);
const rowAt = (y) => Math.max(0, Math.min(5, Math.floor((y - RULER_H) / rowH())));

function resize() {
  const dpr = window.devicePixelRatio || 1;
  const r = tl.getBoundingClientRect();
  W = r.width; H = r.height;
  tl.width = Math.round(W * dpr); tl.height = Math.round(H * dpr);
  tctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const o = ov.getBoundingClientRect();
  ov.width = Math.round(o.width * dpr); ov.height = Math.round(o.height * dpr);
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  draw(); drawOverview();
}

let drag = null;   // マウス操作中の状態
let hover = null;
let recHolds = {}; // リアルタイム入力のロング

function draw() {
  if (!proj || !W) return;
  const g = tctx, rh = rowH();
  const now = playTime();
  g.clearRect(0, 0, W, H);
  // 段の背景
  for (let r = 0; r < 6; r++) {
    const flap = isFlapLane(ROW_LANE[r]);
    g.fillStyle = flap ? '#effcfa' : r % 2 ? '#fdf9fe' : '#fff';
    g.fillRect(0, RULER_H + r * rh, W, rh);
  }
  // 波形
  if (peaks) {
    g.fillStyle = 'rgba(200, 180, 230, 0.35)';
    const mid = RULER_H + (H - RULER_H) / 2, amp = (H - RULER_H) * 0.45;
    for (let x = LABEL_W; x < W; x += 2) {
      const i = Math.floor(xt(x) / 1000 * PEAK_RATE);
      if (i < 0 || i >= peaks.length) continue;
      const i2 = Math.min(peaks.length - 1, Math.floor(xt(x + 2) / 1000 * PEAK_RATE));
      let p = 0; for (let k = i; k <= Math.max(i, i2); k++) p = Math.max(p, peaks[k]);
      g.fillRect(x, mid - p * amp, 2, p * amp * 2);
    }
  }
  // 拍の線
  const t0 = xt(LABEL_W), t1 = xt(W);
  g.font = '600 11px Fredoka, sans-serif'; g.textBaseline = 'middle';
  segments().forEach((s, si) => {
    // 最初のタイミング点より前も同じ間隔で線を引く
    const a = si === 0 ? t0 : Math.max(s.t, t0), b = Math.min(s.end, t1);
    if (a > b) return;
    const sub = snapDiv || 4, step = s.bl * 4 / sub;
    let k = Math.ceil((a - s.t) / step - 1e-6);
    const perBeat = sub / 4;
    for (let t = s.t + k * step; t <= b; k++, t = s.t + k * step) {
      const x = tx(t);
        const isBeat = Math.abs(k / perBeat - Math.round(k / perBeat)) < 1e-6;
      const beatIdx = Math.round(k / perBeat);
      const isBar = isBeat && ((beatIdx % s.meter) + s.meter) % s.meter === 0;
      g.fillStyle = isBar ? '#c9a9d9' : isBeat ? '#e2d3ec' : '#f1eaf6';
      g.fillRect(Math.round(x) - (isBar ? 1 : 0), RULER_H, isBar ? 2 : 1, H - RULER_H);
      if (isBar && t >= s.t - 1) { g.fillStyle = '#a58cb8'; g.fillText(String(measureAt(t + 1)), x + 4, RULER_H / 2); }
    }
  });
  // タイミング点
  for (const s of segments()) {
    const x = tx(s.t); if (x < LABEL_W - 40 || x > W) continue;
    g.fillStyle = s.idx === selTiming ? '#f48fb8' : '#e8a3c4';
    g.fillRect(x - 1, 0, 2, RULER_H);
    g.fillText(`♩${+s.bpm.toFixed(2)} ${s.meter}/4`, x + 4, RULER_H / 2 + 0.5 + (measureAt(s.t + 1) ? 0 : 0) + 0);
  }
  // ルーラー下線
  g.fillStyle = '#f0dcea'; g.fillRect(0, RULER_H - 1, W, 1);
  // 曲の終わり
  if (duration) { const x = tx(duration); if (x < W) { g.fillStyle = 'rgba(120,100,140,0.12)'; g.fillRect(x, RULER_H, W - x, H - RULER_H); } }
  // 試聴位置
  { const x = tx(proj.preview || 0); if (x >= LABEL_W && x <= W) { g.fillStyle = '#7fd3c9'; g.fillRect(x - 1, 0, 2, 8); } }

  // ノーツ
  const list = notes();
  const moving = drag && drag.kind === 'move' ? drag : null;
  const rad = Math.max(6, Math.min(13, rh * 0.32));
  const drawNote = (n, t, lane, end, ghost) => {
    const r = LANE_ROW[lane], y = rowY(r), x = tx(t);
    const sel = selection.has(n.id);
    g.globalAlpha = ghost ? 0.45 : 1;
    if (n.type === 'long') {
      const x2 = tx(end);
      g.fillStyle = 'rgba(255, 174, 210, 0.55)';
      g.fillRect(x, y - rad * 0.55, x2 - x, rad * 1.1);
      g.fillStyle = '#ffd3e6'; g.beginPath(); g.arc(x2, y, rad * 0.6, 0, Math.PI * 2); g.fill();
    }
    g.fillStyle = COLORS[n.type];
    g.beginPath();
    if (n.type === 'drag') { g.moveTo(x, y - rad * 0.85); g.lineTo(x + rad * 0.7, y); g.lineTo(x, y + rad * 0.85); g.lineTo(x - rad * 0.7, y); g.closePath(); }
    else if (n.type === 'flap') { g.roundRect(x - rad * 0.55, y - rad, rad * 1.1, rad * 2, rad * 0.5); }
    else g.arc(x, y, rad, 0, Math.PI * 2);
    g.fill();
    g.lineWidth = sel ? 3 : 1.5; g.strokeStyle = sel ? '#e0447f' : '#ffffff'; g.stroke();
    g.globalAlpha = 1;
  };
  for (const n of list) {
    const end = n.end ?? n.t;
    if (end < t0 - 200 || n.t > t1 + 200) continue;
    if (moving && selection.has(n.id)) { drawNote(n, n.t, n.lane, n.end, true); continue; }
    drawNote(n, n.t, n.lane, n.end, false);
  }
  if (moving && moving.ok) for (const n of list) if (selection.has(n.id)) drawNote(n, n.t + moving.dt, moving.laneMap(n.lane), n.end != null ? n.end + moving.dt : undefined, false);
  // 置いている途中
  if (drag && drag.kind === 'long') drawNote({ id: -1, type: 'long' }, drag.t, drag.lane, Math.max(drag.t, drag.end), true);
  if (drag && drag.kind === 'dragline') for (const t of dragLineTimes(drag)) drawNote({ id: -1, type: 'drag' }, t, drag.lane, null, true);
  for (const [lane, h] of Object.entries(recHolds)) drawNote({ id: -1, type: 'long' }, h.t, +lane, Math.max(h.t, snap(now)), true);
  // 置く場所のガイド
  if (hover && !drag && tool !== 'select' && tool !== 'erase' && !playing) {
    const lane = ROW_LANE[hover.row];
    drawNote({ id: -1, type: isFlapLane(lane) ? 'flap' : tool }, hover.t, lane, hover.t + snapStep(hover.t) * 2, true);
  }
  // 範囲選択
  if (drag && drag.kind === 'box') {
    g.fillStyle = 'rgba(244, 143, 184, 0.12)'; g.strokeStyle = '#f48fb8'; g.lineWidth = 1;
    const x = Math.min(drag.x0, drag.x1), y = Math.min(drag.y0, drag.y1);
    g.fillRect(x, y, Math.abs(drag.x1 - drag.x0), Math.abs(drag.y1 - drag.y0));
    g.strokeRect(x, y, Math.abs(drag.x1 - drag.x0), Math.abs(drag.y1 - drag.y0));
  }
  // 段のラベル
  for (let r = 0; r < 6; r++) {
    const lane = ROW_LANE[r];
    g.fillStyle = isFlapLane(lane) ? '#dff7f3' : '#fbf3f8';
    g.fillRect(0, RULER_H + r * rh, LABEL_W, rh);
    g.fillStyle = isFlapLane(lane) ? '#3fb3a5' : '#8f80a0';
    g.font = '700 15px Fredoka, sans-serif'; g.textAlign = 'center';
    g.fillText(ROW_KEY[r], LABEL_W / 2, rowY(r) - (rh > 40 ? 6 : 0));
    if (rh > 40) { g.font = '700 9px "M PLUS Rounded 1c", sans-serif'; g.fillText(['左上', '左下', 'はばたき', 'はばたき', '右下', '右上'][r], LABEL_W / 2, rowY(r) + 10); }
    g.textAlign = 'left';
  }
  g.fillStyle = '#fbf3f8'; g.fillRect(0, 0, LABEL_W, RULER_H);
  // カーソル
  const cx = tx(now);
  if (cx >= LABEL_W && cx <= W) {
    g.fillStyle = playing ? '#f05f95' : '#f48fb8';
    g.fillRect(cx - 1, 0, 2, H);
    g.beginPath(); g.moveTo(cx - 6, 0); g.lineTo(cx + 6, 0); g.lineTo(cx, 8); g.fill();
  }
  $('#time').textContent = fmt(now);
  $('#measure').textContent = measureAt(now + 1) + '小節';
}

function drawOverview() {
  if (!proj) return;
  const r = ov.getBoundingClientRect(), w = r.width, h = r.height, g = octx;
  g.clearRect(0, 0, w, h);
  const total = Math.max(duration, 1);
  if (peaks) {
    g.fillStyle = 'rgba(200, 180, 230, 0.6)';
    for (let x = 0; x < w; x++) {
      const i = Math.floor(x / w * total / 1000 * PEAK_RATE);
      const p = peaks[i] || 0; g.fillRect(x, h / 2 - p * h * 0.4, 1, p * h * 0.8);
    }
  }
  // ノーツの密度
  for (const n of notes()) {
    g.fillStyle = COLORS[n.type];
    const x = n.t / total * w, y = 3 + LANE_ROW[n.lane] * (h - 6) / 6;
    g.fillRect(x, y, 1.5, (h - 6) / 6);
  }
  // 表示中の範囲
  const a = xt(LABEL_W) / total * w, b = xt(W) / total * w;
  g.strokeStyle = '#f48fb8'; g.lineWidth = 2; g.strokeRect(a, 1, Math.max(4, b - a), h - 2);
  g.fillStyle = '#e0447f'; g.fillRect(playTime() / total * w - 1, 0, 2, h);
}

function fmt(ms) {
  const neg = ms < 0; ms = Math.abs(ms);
  const m = Math.floor(ms / 60000), s = Math.floor(ms / 1000) % 60, r = Math.floor(ms % 1000);
  return `${neg ? '-' : ''}${m}:${String(s).padStart(2, '0')}.${String(r).padStart(3, '0')}`;
}

// ---------- マウス ----------
function noteAt(x, y) {
  const r = rowAt(y), lane = ROW_LANE[r];
  if (y < RULER_H) return null;
  const rad = Math.max(8, Math.min(14, rowH() * 0.35));
  let best = null, bd = 1e9;
  for (const n of notes()) {
    if (n.lane !== lane) continue;
    const nx = tx(n.t);
    let d = Math.abs(nx - x);
    if (n.type === 'long') {
      const ex = tx(n.end);
      if (Math.abs(ex - x) < rad) return { note: n, part: 'end' };
      if (x > nx && x < ex) d = Math.min(d, rad * 0.5);
    }
    if (d < rad && d < bd) { bd = d; best = n; }
  }
  return best ? { note: best, part: 'head' } : null;
}
function dragLineTimes(d) {
  const a = Math.min(d.t, d.end), b = Math.max(d.t, d.end), out = [];
  const step = snapStep(a) || 50;
  for (let t = a; t <= b + 0.5 && out.length < 500; t = snap(t + step)) out.push(t);
  return out;
}

tl.addEventListener('contextmenu', (e) => e.preventDefault());
tl.addEventListener('mousedown', (e) => {
  if (!proj) return;
  ensureCtx();
  const x = e.offsetX, y = e.offsetY;
  if (y < RULER_H || x < LABEL_W) {
    // ルーラー：カーソル移動
    if (playing) { stop(); }
    cursor = Math.max(0, snap(xt(Math.max(x, LABEL_W))));
    drag = { kind: 'seek' }; draw(); drawOverview(); return;
  }
  const hit = noteAt(x, y);
  if (e.button === 2 || tool === 'erase') {
    if (hit) removeIds(new Set([hit.note.id]));
    drag = { kind: 'erase' }; return;
  }
  const t = snap(xt(x)), row = rowAt(y), lane = ROW_LANE[row];
  if (tool === 'select' || (hit && tool !== 'erase')) {
    if (hit) {
      if (hit.part === 'end' && hit.note.type === 'long') { begin(); drag = { kind: 'resize', note: hit.note, changed: false }; return; }
      if (e.shiftKey) { selection.has(hit.note.id) ? selection.delete(hit.note.id) : selection.add(hit.note.id); draw(); return; }
      if (!selection.has(hit.note.id)) selection = new Set([hit.note.id]);
      drag = { kind: 'move', anchor: hit.note, t0: xt(x), row0: row, dt: 0, dr: 0, ok: true, laneMap: (l) => l };
      draw(); return;
    }
    if (tool === 'select') {
      if (!e.shiftKey) selection.clear();
      drag = { kind: 'box', x0: x, y0: y, x1: x, y1: y, base: new Set(selection) };
      draw(); return;
    }
  }
  // 置く道具
  if (tool === 'long' && !isFlapLane(lane)) { drag = { kind: 'long', t, end: t, lane }; draw(); return; }
  if (tool === 'drag' && !isFlapLane(lane)) { drag = { kind: 'dragline', t, end: t, lane }; draw(); return; }
  begin();
  const n = addNote(t, lane, tool);
  if (n) { selection = new Set([n.id]); hitSound(n.type); changed(); } else undoStack.pop();
});
window.addEventListener('mousemove', (e) => {
  if (!proj) return;
  const r = tl.getBoundingClientRect();
  const x = e.clientX - r.left, y = e.clientY - r.top;
  const inside = x >= 0 && y >= 0 && x <= W && y <= H;
  hover = inside && y >= RULER_H && x >= LABEL_W ? { t: snap(xt(x)), row: rowAt(y) } : null;
  $('#hover-info').textContent = hover ? `${fmt(hover.t)}　${measureAt(hover.t + 1)}小節　${ROW_KEY[hover.row]}` : '';
  if (!drag) { if (inside) draw(); return; }
  if (drag.kind === 'seek') { cursor = Math.max(0, snap(xt(Math.max(x, LABEL_W)))); draw(); drawOverview(); }
  else if (drag.kind === 'erase') { const hit = noteAt(x, y); if (hit) removeIds(new Set([hit.note.id])); }
  else if (drag.kind === 'box') { drag.x1 = x; drag.y1 = y; draw(); }
  else if (drag.kind === 'long' || drag.kind === 'dragline') { drag.end = Math.max(0, snap(xt(x))); draw(); }
  else if (drag.kind === 'resize') { const n = drag.note; const e2 = Math.max(n.t + snapStep(n.t), snap(xt(x))); if (e2 !== n.end) { n.end = e2; drag.changed = true; draw(); } }
  else if (drag.kind === 'move') {
    const a = drag.anchor;
    drag.dt = snap(a.t + (xt(x) - drag.t0)) - a.t;
    const dr = rowAt(y) - drag.row0;
    const map = (l) => ROW_LANE[Math.max(0, Math.min(5, LANE_ROW[l] + dr))];
    const sel = notes().filter(n => selection.has(n.id));
    // 羽の段 ⇔ はばたきの段 をまたぐ移動はできない
    const okRow = sel.every(n => isFlapLane(map(n.lane)) === isFlapLane(n.lane) && LANE_ROW[n.lane] + dr >= 0 && LANE_ROW[n.lane] + dr <= 5);
    drag.laneMap = okRow ? map : (l) => l;
    drag.ok = sel.every(n => n.t + drag.dt >= 0);
    draw();
  }
});
window.addEventListener('mouseup', () => {
  if (!drag) return;
  const d = drag; drag = null;
  if (d.kind === 'box') {
    const xa = Math.min(d.x0, d.x1), xb = Math.max(d.x0, d.x1), ya = Math.min(d.y0, d.y1), yb = Math.max(d.y0, d.y1);
    const ta = xt(xa), tb = xt(xb), ra = rowAt(ya), rb = rowAt(yb);
    selection = new Set(d.base);
    for (const n of notes()) { const r = LANE_ROW[n.lane]; if (r >= ra && r <= rb && n.t >= ta && n.t <= tb) selection.add(n.id); }
    draw(); status(`${selection.size} 個選択中`);
  } else if (d.kind === 'long') {
    begin();
    const a = Math.min(d.t, d.end), b = Math.max(d.t, d.end);
    const n = b - a >= snapStep(a) * 0.9 ? addNote(a, d.lane, 'long', b) : addNote(a, d.lane, 'tap');
    if (n) { selection = new Set([n.id]); hitSound(n.type); changed(); } else { undoStack.pop(); draw(); }
  } else if (d.kind === 'dragline') {
    begin();
    const placed = dragLineTimes(d).map(t => addNote(t, d.lane, 'drag')).filter(Boolean);
    if (placed.length) { selection = new Set(placed.map(n => n.id)); hitSound('drag'); changed(); } else { undoStack.pop(); draw(); }
  } else if (d.kind === 'resize') {
    if (d.changed) changed(); else { undoStack.pop(); draw(); }
  } else if (d.kind === 'move') {
    const lanesChanged = notes().some(n => selection.has(n.id) && d.laneMap(n.lane) !== n.lane);
    if (d.ok && (d.dt || lanesChanged)) {
      begin();
      for (const n of notes()) if (selection.has(n.id)) { n.t += d.dt; if (n.end != null) n.end += d.dt; n.lane = d.laneMap(n.lane); }
      changed();
    } else draw();
  }
});
tl.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) {
    const t = xt(e.offsetX);
    setZoom(settings.zoom + (e.deltaY < 0 ? 4 : -4));
    view.start = t - (e.offsetX - LABEL_W) / view.pxPerMs;
  } else {
    const d = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY);
    view.start += d / view.pxPerMs * 0.8;
    view.start = Math.max(-2000, Math.min(view.start, duration));
  }
  draw(); drawOverview();
}, { passive: false });
tl.addEventListener('mouseleave', () => { hover = null; $('#hover-info').textContent = ''; draw(); });

let ovDrag = false;
function ovSeek(e) {
  const r = ov.getBoundingClientRect();
  const t = Math.max(0, Math.min(duration, (e.clientX - r.left) / r.width * duration));
  const wasPlaying = playing; if (playing) stop();
  cursor = t; view.start = t - (W - LABEL_W) * 0.3 / view.pxPerMs;
  if (wasPlaying) play();
  draw(); drawOverview();
}
ov.addEventListener('mousedown', (e) => { ovDrag = true; ovSeek(e); });
window.addEventListener('mousemove', (e) => { if (ovDrag) ovSeek(e); });
window.addEventListener('mouseup', () => { ovDrag = false; });

function setZoom(z) {
  settings.zoom = Math.max(0, Math.min(100, z)); saveSettings();
  $('#i-zoom').value = settings.zoom;
  view.pxPerMs = 0.03 * Math.pow(2, settings.zoom / 100 * 6.2); // 0.03〜約2.2 px/ms
}
function followCursor(t) {
  const vis = (W - LABEL_W) / view.pxPerMs;
  if (t < view.start || t > view.start + vis * 0.75) view.start = t - vis * 0.25;
}

// ---------- 再生中の処理 ----------
function frame() {
  if (playing) {
    const t = playTime();
    if (settings.metro || settings.hits) {
      if (settings.metro) for (const s of segments()) {
        const a = Math.max(lastTickT, s.t), b = Math.min(t, s.end);
        if (a >= b) continue;
        const k0 = Math.floor((a - s.t) / s.bl) + 1, k1 = Math.floor((b - s.t) / s.bl);
        for (let k = k0; k <= k1; k++) beep(k % s.meter === 0 ? 1760 : 1180, 0.04, 0.25);
      }
      if (settings.hits) for (const n of notes()) if (n.t > lastTickT && n.t <= t) hitSound(n.type);
    }
    lastTickT = t;
    followCursor(t);
    draw(); drawOverview();
  }
  requestAnimationFrame(frame);
}

// リアルタイム入力
function recordDown(lane) {
  const t = snap(playTime() - 0);
  if (isFlapLane(lane) || tool === 'tap' || tool === 'select' || tool === 'erase' || tool === 'drag') {
    begin();
    const n = addNote(t, lane, tool === 'drag' ? 'drag' : 'tap');
    if (n) { hitSound(n.type); changed(); } else undoStack.pop();
  } else if (tool === 'long') recHolds[lane] = { t };
}
function recordUp(lane) {
  const h = recHolds[lane]; if (!h) return;
  delete recHolds[lane];
  const end = snap(playTime());
  begin();
  const n = end - h.t >= snapStep(h.t) * 0.9 ? addNote(h.t, lane, 'long', end) : addNote(h.t, lane, 'tap');
  if (n) { hitSound(n.type); changed(); } else undoStack.pop();
}
function finishRecordHolds() { for (const l of Object.keys(recHolds)) recordUp(+l); }

// ---------- キー ----------
window.addEventListener('keydown', (e) => {
  if (!proj || document.querySelector('.modal.on')) { if (e.code === 'Escape') closeModals(); return; }
  if (e.target.closest('input, select, textarea')) {
    if (e.code === 'Escape' || (e.code === 'Enter' && e.target.tagName === 'INPUT')) e.target.blur();
    return;
  }
  const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
  if (settings.rec && playing && !mod && KEY_LANE[e.code] != null) { e.preventDefault(); if (!e.repeat) recordDown(KEY_LANE[e.code]); return; }
  let act = null;
  if (mod) {
    if (k === 'z') act = e.shiftKey ? redo : undo;
    else if (k === 'y') act = redo;
    else if (k === 'a') act = () => { selection = new Set(notes().map(n => n.id)); draw(); status(`${selection.size} 個選択中`); };
    else if (k === 'c') act = () => copySel(false);
    else if (k === 'x') act = () => copySel(true);
    else if (k === 'v') act = paste;
    else if (k === 's') act = saveDraft;
    else if (e.code === 'Enter') act = () => testPlay(true);
  } else if (e.code === 'Space') act = () => (playing ? stop() : play());
  else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') act = () => {
    const sign = e.code === 'ArrowLeft' ? -1 : 1;
    if (playing) stop();
    if (e.shiftKey) { const s = segAt(cursor); cursor = snap(cursor + sign * s.bl * s.meter); }
    else cursor = snap(cursor + sign * snapStep(cursor + (sign < 0 ? -1 : 0)));
    cursor = Math.max(0, Math.min(duration, cursor)); followCursor(cursor); draw(); drawOverview();
  };
  else if (e.code === 'Home') act = () => { stop(); cursor = 0; followCursor(0); draw(); drawOverview(); };
  else if (e.code === 'End') act = () => { stop(); cursor = duration; followCursor(duration); draw(); drawOverview(); };
  else if (e.code === 'Delete' || e.code === 'Backspace') act = () => removeIds(new Set(selection));
  else if (e.code === 'Escape') act = () => { selection.clear(); drag = null; draw(); };
  else if (e.code === 'KeyM') act = mirrorSel;
  else if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') act = () => { setZoom(settings.zoom + 6); draw(); drawOverview(); };
  else if (e.key === '-' || e.code === 'NumpadSubtract') act = () => { setZoom(settings.zoom - 6); draw(); drawOverview(); };
  else {
    const dg = /^Digit([1-8])$/.exec(e.code)?.[1];
    if (dg && e.shiftKey) act = () => setSnap(SNAPS[+dg - 1]);
    else if (dg && +dg <= 5) act = () => setTool(['select', 'tap', 'long', 'drag', 'erase'][+dg - 1]);
  }
  if (act) { e.preventDefault(); if (!e.repeat || e.code.startsWith('Arrow')) act(); }
});
window.addEventListener('keyup', (e) => {
  if (settings.rec && KEY_LANE[e.code] != null && recHolds[KEY_LANE[e.code]]) recordUp(KEY_LANE[e.code]);
});

function setTool(t) {
  tool = t;
  for (const b of document.querySelectorAll('#tools button')) b.classList.toggle('on', b.dataset.tool === t);
  tl.style.cursor = t === 'select' ? 'default' : t === 'erase' ? 'not-allowed' : 'crosshair';
  draw();
}
function setSnap(v) { snapDiv = v; settings.snap = v; saveSettings(); $('#i-snap').value = v; draw(); status(v ? `スナップ ${v}分` : 'スナップなし'); }

// ---------- サイドパネル ----------
function syncFields() {
  $('#i-title').value = proj.title; $('#i-artist').value = proj.artist;
  $('#audio-name').textContent = proj.audioName || '-';
  $('#song-id').textContent = proj.id;
  $('#preview-time').textContent = fmt(proj.preview || 0);
  const c = chart();
  $('#i-level-mode').value = c.levelMode; $('#i-level').value = levelOf(diff); $('#i-level').disabled = c.levelMode !== 'manual';
  $('#i-designer').value = c.designer || '';
  $('#i-copy-from').innerHTML = DIFFS.filter(d => d !== diff).map(d => `<option value="${d}">${DIFF_LABEL[d]}（${proj.charts[d].notes.length}）</option>`).join('');
  document.title = `${proj.title || '無題'} - 譜面メーカー`;
}
function renderDiffs() {
  const box = $('#diffs'); box.innerHTML = '';
  for (const d of DIFFS) {
    const b = document.createElement('button');
    const n = proj.charts[d].notes.length;
    b.className = d === diff ? 'on' : '';
    b.style.background = DIFF_COLOR[d]; b.style.color = DIFF_COLOR[d];
    b.innerHTML = `<span style="color:#fff">${DIFF_LABEL[d]} ${n ? levelOf(d) : '-'}<small>${n} ノーツ</small></span>`;
    b.addEventListener('click', () => { diff = d; selection.clear(); syncFields(); changed(false); });
    box.appendChild(b);
  }
}
function renderTiming() {
  const box = $('#timing-list'); box.innerHTML = '';
  if (selTiming >= proj.timing.length) selTiming = 0;
  segments().forEach((s) => {
    const row = document.createElement('div');
    row.className = s.idx === selTiming ? 'sel' : '';
    row.innerHTML = `<span>${Math.round(s.t)} ms</span><span>♩ ${+s.bpm.toFixed(3)}</span><span>${s.meter}/4</span>`;
    row.addEventListener('click', () => { selTiming = s.idx; renderTiming(); fillTiming(); cursor = s.t; followCursor(s.t); draw(); drawOverview(); });
    box.appendChild(row);
  });
  fillTiming();
}
function fillTiming() {
  const tp = proj.timing[selTiming];
  if (!tp || document.activeElement?.id?.startsWith('i-tp')) return;
  $('#i-tp-t').value = Math.round(tp.t * 100) / 100; $('#i-tp-bpm').value = tp.bpm; $('#i-tp-meter').value = tp.meter;
}
function renderStats() {
  const list = notes();
  const cnt = { tap: 0, long: 0, drag: 0, flap: 0 };
  for (const n of list) cnt[n.type]++;
  const sorted = [...list].sort((a, b) => a.t - b.t);
  const len = sorted.length ? (sorted[sorted.length - 1].end ?? sorted[sorted.length - 1].t) - sorted[0].t : 0;
  let peak = 0, j = 0;
  for (let i = 0; i < sorted.length; i++) { while (sorted[i].t - sorted[j].t > 1000) j++; peak = Math.max(peak, i - j + 1); }
  const dist = maxDistance(list.map(n => ({ ...n })));
  $('#stats').innerHTML = [
    ['ノーツ数', list.length], ['タップ', cnt.tap], ['ロング', cnt.long], ['ドラッグ', cnt.drag], ['はばたき', cnt.flap],
    ['推定レベル', list.length ? estimateLevel(list) : '-'], ['最大密度', `${peak} /秒`], ['譜面の長さ', fmt(len)],
    ['最大きょり', `${(dist / 10).toFixed(1)} m`],
  ].map(([a, b]) => `<span>${a}</span><b>${b}</b>`).join('');
  $('#level-est').textContent = list.length ? estimateLevel(list) : '-';
  if (chart().levelMode === 'auto') $('#i-level').value = levelOf(diff);
  // 注意
  const warns = [];
  if (list.length && !cnt.flap) warns.push('はばたきノーツがないので、きょりが進まずクリアできません');
  const lastFlap = sorted.filter(n => n.type === 'flap').pop();
  if (lastFlap) { const after = sorted.filter(n => n.t > lastFlap.t).length; if (after > 0) warns.push(`最後のはばたきの後に ${after} 個のノーツがあります（その分のチャージは使われません）`); }
  const byLane = {};
  let close = 0, inLong = 0, past = 0;
  for (const n of sorted) {
    const prev = byLane[n.lane];
    if (prev) {
      if (n.t - prev.t < 40) close++;
      if (prev.type === 'long' && n.t <= prev.end) inLong++;
    }
    byLane[n.lane] = n;
    if (duration && n.t > duration) past++;
  }
  if (close) warns.push(`同じ段で40ms未満に並んだノーツが ${close} か所あります`);
  if (inLong) warns.push(`ロングノーツの途中に同じ段のノーツが ${inLong} 個あります`);
  if (past) warns.push(`曲の終わりより後に ${past} 個のノーツがあります`);
  $('#warns').innerHTML = warns.map(w => `<li>${w}</li>`).join('');
}
function renderCover() {
  if (coverUrl) URL.revokeObjectURL(coverUrl);
  coverUrl = coverBlob ? URL.createObjectURL(coverBlob) : null;
  $('#cover').style.backgroundImage = coverUrl ? `url("${coverUrl}")` : '';
  $('#cover').classList.toggle('has', !!coverUrl);
}

function bindInput(id, fn) { $(id).addEventListener('change', fn); }
$('#i-title').addEventListener('input', () => { proj.title = $('#i-title').value; document.title = `${proj.title || '無題'} - 譜面メーカー`; scheduleSave(); });
$('#i-artist').addEventListener('input', () => { proj.artist = $('#i-artist').value; scheduleSave(); });
$('#i-designer').addEventListener('input', () => { chart().designer = $('#i-designer').value; scheduleSave(); });
bindInput('#i-level-mode', () => { const c = chart(); c.levelMode = $('#i-level-mode').value; if (c.levelMode === 'manual') c.level = estimateLevel(c.notes) || 1; syncFields(); changed(); });
bindInput('#i-level', () => { chart().level = Math.max(1, Math.min(20, +$('#i-level').value | 0)); changed(); });
$('#b-preview-here').addEventListener('click', () => { proj.preview = Math.round(cursor); syncFields(); changed(); status('試聴位置を ' + fmt(proj.preview) + ' にしました'); });
$('#b-copy-from').addEventListener('click', () => {
  const src = $('#i-copy-from').value;
  if (!confirm(`${DIFF_LABEL[diff]} の譜面を ${DIFF_LABEL[src]} の譜面で置き換えますか？`)) return;
  begin();
  chart().notes = proj.charts[src].notes.map(n => ({ ...n, id: nextId++ }));
  selection.clear(); changed(); status(`${DIFF_LABEL[src]} からコピーしました`);
});
$('#b-clear-chart').addEventListener('click', () => {
  if (!notes().length || !confirm(`${DIFF_LABEL[diff]} のノーツを全部消しますか？（元に戻すで戻せます）`)) return;
  begin(); chart().notes = []; selection.clear(); changed();
});
// タイミング
$('#b-tp-apply').addEventListener('click', () => {
  const tp = proj.timing[selTiming]; if (!tp) return;
  const t = +$('#i-tp-t').value, bpm = +$('#i-tp-bpm').value, meter = Math.max(1, Math.min(16, +$('#i-tp-meter').value | 0));
  if (!(bpm >= 10 && bpm <= 999) || !isFinite(t)) { status('BPM は 10〜999 で入力してください'); return; }
  begin(); Object.assign(tp, { t, bpm, meter }); changed(); status('タイミングを反映しました');
});
$('#b-tp-cursor').addEventListener('click', () => { $('#i-tp-t').value = Math.round(cursor * 100) / 100; });
$('#b-tp-add').addEventListener('click', () => {
  const s = segAt(cursor);
  if (proj.timing.some(x => Math.abs(x.t - cursor) < 1)) { status('ここにはもうタイミング点があります'); return; }
  begin(); proj.timing.push({ t: Math.round(cursor * 100) / 100, bpm: s.bpm, meter: s.meter });
  selTiming = proj.timing.length - 1; changed(); status('タイミング点を追加しました');
});
$('#b-tp-del').addEventListener('click', () => {
  if (proj.timing.length <= 1) { status('最後の1つは消せません'); return; }
  begin(); proj.timing.splice(selTiming, 1); selTiming = 0; changed();
});
let taps = [];
$('#b-tap').addEventListener('mousedown', () => {
  const now = performance.now();
  if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
  taps.push(now); if (taps.length > 24) taps.shift();
  if (taps.length >= 4) {
    const bpm = 60000 / ((taps[taps.length - 1] - taps[0]) / (taps.length - 1));
    $('#tap-result').textContent = `${bpm.toFixed(1)} BPM（${taps.length}回）`;
    $('#b-tap-apply').disabled = false; $('#b-tap-apply').dataset.bpm = Math.round(bpm * 10) / 10;
  } else $('#tap-result').textContent = `あと ${4 - taps.length} 回…`;
});
$('#b-tap-apply').addEventListener('click', () => { $('#i-tp-bpm').value = $('#b-tap-apply').dataset.bpm; $('#b-tp-apply').click(); });

// ツールバー
for (const b of document.querySelectorAll('#tools button')) b.addEventListener('click', () => setTool(b.dataset.tool));
bindInput('#i-snap', () => setSnap(+$('#i-snap').value));
$('#i-zoom').addEventListener('input', () => { const c = cursor; setZoom(+$('#i-zoom').value); followCursor(c); draw(); drawOverview(); });
bindInput('#i-rate', () => { settings.rate = +$('#i-rate').value; saveSettings(); audioEl.playbackRate = settings.rate; });
bindInput('#i-metro', () => { settings.metro = $('#i-metro').checked; saveSettings(); });
bindInput('#i-hits', () => { settings.hits = $('#i-hits').checked; saveSettings(); });
bindInput('#i-rec', () => { settings.rec = $('#i-rec').checked; status(settings.rec ? 'リアルタイム入力：再生中に D F G H J K でノーツを置けます' : 'リアルタイム入力をオフにしました'); });
$('#i-vol-music').addEventListener('input', () => { settings.volMusic = +$('#i-vol-music').value; audioEl.volume = settings.volMusic / 100; saveSettings(); });
$('#i-vol-se').addEventListener('input', () => { settings.volSe = +$('#i-vol-se').value; if (seGain) seGain.gain.value = settings.volSe / 100 * 0.6; saveSettings(); });
$('#b-undo').addEventListener('click', undo);
$('#b-redo').addEventListener('click', redo);
$('#b-mirror').addEventListener('click', mirrorSel);
$('#b-delete').addEventListener('click', () => removeIds(new Set(selection)));
$('#b-play').addEventListener('click', () => (playing ? stop() : play()));

// ファイル
async function openFeatherFile(file) {
  try {
    setLoading(true, '開いています…');
    const pkg = await readPackage(file);
    fromPackage(pkg);
    await openProject(`${file.name} を開きました`);
  } catch (e) { setLoading(false); alert('開けませんでした: ' + e.message); }
}
async function newFromAudio(file) {
  newProject(file, file.name);
  cursor = 0; view.start = -500;
  await openProject('新しい譜面を作りました。まずBPMと最初の拍の時刻（タイミング）を合わせましょう');
}
async function confirmDiscard() { return !proj || confirm('いまの譜面は下書きとして上書きされます。よろしいですか？（必要なら先に書き出してください）'); }
$('#f-open').addEventListener('change', async (e) => { const f = e.target.files[0]; e.target.value = ''; if (f && await confirmDiscard()) openFeatherFile(f); });
$('#f-open2').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) openFeatherFile(f); });
$('#f-new-audio').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) newFromAudio(f); });
$('#b-new').addEventListener('click', () => { $('#b-restore').hidden = true; openModal('m-start'); });
$('#f-audio').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  audioBlob = f; proj.audioName = f.name; await loadAudio(); syncFields(); changed(); status('音源を差し替えました');
});
$('#f-cover').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try { coverBlob = await shrinkImage(f, 512); proj.coverName = 'cover' + (coverBlob.type === 'image/png' ? '.png' : '.jpg'); renderCover(); scheduleSave(); }
  catch (err) { status('画像を読めませんでした'); }
});
$('#b-cover-remove').addEventListener('click', () => { coverBlob = null; proj.coverName = null; renderCover(); scheduleSave(); });
async function shrinkImage(file, max) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const type = extOf(file.name) === '.png' ? 'image/png' : 'image/jpeg';
  return new Promise(res => c.toBlob(res, type, 0.9));
}
async function openPublishedList() {
  openModal('m-pub');
  const ul = $('#pub-list'); ul.innerHTML = '<li>読み込み中…</li>';
  try {
    const list = await listPublished();
    ul.innerHTML = '';
    for (const s of list) {
      const li = document.createElement('li');
      li.innerHTML = `<span></span><small></small>`;
      li.firstChild.textContent = s.title;
      li.lastChild.textContent = DIFFS.filter(d => s.charts[d]).map(d => `${DIFF_LABEL[d][0]}${s.charts[d].level}`).join(' ');
      li.addEventListener('click', async () => {
        if (proj && !confirm('いまの譜面は下書きとして上書きされます。よろしいですか？')) return;
        setLoading(true, '開いています…');
        try {
          const pkg = s.pkgCache || await readPackage(await (await fetch(encodePath(s.path))).arrayBuffer());
          fromPackage(pkg);
          await openProject(`「${s.title}」を開きました。書き出した .feather で songs/ の同じファイルを置き換えると更新できます`);
        } catch (e) { setLoading(false); alert('開けませんでした: ' + e.message); }
      });
      ul.appendChild(li);
    }
    if (!list.length) ul.innerHTML = '<li>公開中の曲が見つかりません</li>';
  } catch (e) { ul.innerHTML = '<li>一覧を読み込めませんでした</li>'; }
}
$('#b-open-pub').addEventListener('click', openPublishedList);
$('#b-open-pub2').addEventListener('click', openPublishedList);
$('#b-restore').addEventListener('click', () => restoreDraft());
$('#b-export').addEventListener('click', exportFile);
$('#b-test-start').addEventListener('click', () => testPlay(false));
$('#b-test-cursor').addEventListener('click', () => testPlay(true));
$('#b-help').addEventListener('click', () => openModal('m-help'));
for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => { if (proj) closeModals(); });

function openModal(id) { $('#' + id).classList.add('on'); }
function closeModals() { if (!proj) return; for (const m of document.querySelectorAll('.modal.on')) m.classList.remove('on'); }
function status(msg) { $('#status').textContent = msg; }
function setLoading(on, msg) { $('#loading').hidden = !on; if (msg) $('#loading-msg').textContent = msg; }
window.addEventListener('beforeunload', () => { if (proj) { clearTimeout(saveTimer); saveDraft(); } });

// ---------- 起動 ----------
async function boot() {
  $('#i-snap').value = settings.snap; snapDiv = settings.snap;
  $('#i-rate').value = settings.rate; $('#i-metro').checked = settings.metro; $('#i-hits').checked = settings.hits;
  $('#i-vol-music').value = settings.volMusic; $('#i-vol-se').value = settings.volSe;
  settings.rec = false;
  setZoom(settings.zoom); setTool('tap');
  new ResizeObserver(resize).observe($('#tl-wrap'));
  new ResizeObserver(drawOverview).observe(ov);
  requestAnimationFrame(frame);
  const hasDraft = !!(await idb.get('draft').catch(() => null));
  if (hasDraft && new URLSearchParams(location.search).has('resume')) { await restoreDraft(); return; }
  $('#b-restore').hidden = !hasDraft;
  openModal('m-start');
  status('音源を選ぶか、.feather を開いてください');
}
boot();
