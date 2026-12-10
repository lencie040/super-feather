import { Stage, FLAP_SPEED } from './scene.js?v=3';
import { AudioEngine } from './audio.js?v=3';
import { Play, readChart, rankOf, DIFFS, JUDGES, MISS, CLEAR_RATE } from './game.js?v=3';
import { listPublished, listLocalPackages, loadLocalPackage, saveLocalPackage, removeLocalPackage, readPackage, encodePath, summary, idb } from './package.js?v=3';

const $ = (s) => document.querySelector(s);
const KEYMAP = { KeyD: 0, KeyF: 1, KeyJ: 2, KeyK: 3, KeyG: 4, KeyH: 5 };
const DIFF_LABEL = { easy: 'EASY', normal: 'NORMAL', hard: 'HARD', expert: 'EXPERT' };
const DIFF_COLOR = { easy: '#8fdcb0', normal: '#8fc6f5', hard: '#f7a8c4', expert: '#b49af0' };
const LEAD_MS = 2200;

// ---------- 設定 ----------
const store = {
  get(k, d) { try { const v = localStorage.getItem('sf:' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('sf:' + k, JSON.stringify(v)); } catch (e) { /* 保存できない環境 */ } },
};
const settings = Object.assign({ speed: 5, offset: 0, bgm: 80, se: 60, auto: false }, store.get('settings', {}));

const stage = new Stage($('#stage'));
const audio = new AudioEngine();
audio.bgmVol = settings.bgm / 100; audio.seVol = settings.se / 100;

let songs = [];
let selSong = 0;
let selDiff = store.get('diff', 'normal');
let screen = 'title';
let game = null;
let lastFrame = performance.now();

function show(id) {
  for (const el of document.querySelectorAll('.screen')) el.classList.toggle('active', el.id === id);
  screen = id;
}
function openModal(id) { $('#' + id).classList.add('active'); }
function closeModal(id) { $('#' + id).classList.remove('active'); }
function modalOpen() { return document.querySelector('.modal.active'); }
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}
const loading = (on) => { $('#loading').hidden = !on; };

// ---------- 曲一覧 ----------
// 公開曲（songs/ の .feather）と、このブラウザに読み込んだ .feather（マイ譜面）を並べる
async function loadSongs() {
  const [pub, local] = await Promise.all([listPublished().catch(e => { console.warn(e); return []; }), listLocalPackages().catch(() => [])]);
  const avg = s => DIFFS.reduce((a, d) => a + (s.charts[d]?.level || 0), 0);
  pub.sort((a, b) => avg(a) - avg(b));
  local.sort((a, b) => a.title.localeCompare(b.title, 'ja'));
  songs = [...pub, ...local];
  const last = store.get('song', null);
  const i = songs.findIndex(s => s.id === last);
  selSong = i >= 0 ? i : 0;
}

// 曲のパッケージ（音源・譜面・ジャケット）を必要になったときに取ってくる
async function getPackage(s) {
  if (s.pkgCache) return s.pkgCache;
  if (!s.pkgPromise) {
    s.pkgPromise = (async () => {
      let pkg;
      if (s.source === 'local') pkg = await loadLocalPackage(s.key);
      else { const r = await fetch(encodePath(s.path)); if (!r.ok) throw new Error(r.status + ' ' + s.path); pkg = await readPackage(await r.arrayBuffer()); }
      s.pkgCache = pkg;
      return pkg;
    })();
    s.pkgPromise.catch(() => { s.pkgPromise = null; });
  }
  return s.pkgPromise;
}
function coverUrl(pkg) {
  if (!pkg?.coverBlob) return null;
  if (!pkg.coverUrl) pkg.coverUrl = URL.createObjectURL(pkg.coverBlob);
  return pkg.coverUrl;
}

function best(songId, diff) { return store.get(`best:${songId}:${diff}`, null); }

function markOf(b) {
  if (!b) return '';
  if (b.app) return '🌈'; if (b.ap) return '👑'; if (b.fc) return '💖'; if (b.clear) return '⭐'; return '';
}

function hueOf(id) { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }

function renderList() {
  const ul = $('#song-list');
  ul.innerHTML = '';
  songs.forEach((s, i) => {
    const li = document.createElement('li');
    li.className = 'song-item' + (i === selSong ? ' sel' : '');
    const lv = DIFFS.map(d => s.charts[d] ? `<i class="d-${d}">${s.charts[d].level}</i>` : '').join('');
    const m = markOf(best(s.id, selDiff));
    li.innerHTML = `<div class="t"></div><div class="a"></div><div class="lv">${lv}</div>${m ? `<span class="crown">${m}</span>` : ''}`;
    li.querySelector('.t').textContent = s.title;
    li.querySelector('.a').textContent = s.artist + (s.source === 'local' ? '　♡マイ譜面' : '');
    li.addEventListener('click', () => { if (selSong === i) startGame(); else selectSong(i); });
    ul.appendChild(li);
  });
  const cur = ul.children[selSong];
  if (cur) cur.scrollIntoView({ block: 'nearest' });
}

function renderDetail() {
  const s = songs[selSong];
  if (!s) return;
  if (!s.charts[selDiff]) selDiff = DIFFS.find(d => s.charts[d]) || 'normal';
  $('#d-title').textContent = s.title;
  $('#d-artist').textContent = s.artist;
  $('#d-bpm').textContent = 'BPM ' + s.bpm;
  const h = hueOf(s.id);
  $('#d-jacket').style.background = `linear-gradient(135deg, hsl(${h} 90% 84%), hsl(${(h + 60) % 360} 85% 82%))`;
  $('#d-jacket-ch').textContent = [...s.title][0];
  const cu = coverUrl(s.pkgCache);
  if (cu) $('#d-jacket').style.backgroundImage = `url("${cu}")`;
  $('#d-jacket').classList.toggle('has-cover', !!cu);
  $('#btn-remove-local').hidden = s.source !== 'local';
  const box = $('#d-diffs'); box.innerHTML = '';
  for (const d of DIFFS) {
    const c = s.charts[d];
    const el = document.createElement('div');
    el.className = 'diff' + (d === selDiff ? ' sel' : '');
    el.style.background = DIFF_COLOR[d];
    if (!c) { el.style.visibility = 'hidden'; box.appendChild(el); continue; }
    const m = markOf(best(s.id, d));
    el.innerHTML = `<div class="n">${DIFF_LABEL[d]}</div><div class="lvl">${c.level}</div>${m ? `<span class="mark">${m}</span>` : ''}`;
    el.addEventListener('click', () => { selDiff = d; store.set('diff', d); audio.se('select'); renderDetail(); renderList(); });
    box.appendChild(el);
  }
  const b = best(s.id, selDiff);
  $('#d-best').innerHTML = b
    ? `<span>BEST <b>${b.score.toLocaleString()}</b></span><span>${rankOf(b.score)}</span><span>${b.clear ? 'CLEAR' : 'FAILED'}</span><span>${(b.dist * 100).toFixed(1)}%</span>`
    : '<span>まだ記録がありません</span>';
}

let previewToken = 0;
async function playPreview() {
  const s = songs[selSong]; if (!s) return;
  const tok = ++previewToken;
  try {
    const pkg = await getPackage(s);
    if (tok !== previewToken) return;
    if (songs[selSong] === s) renderDetail();
    const buf = await audio.load(null, pkg.audioBlob);
    if (tok === previewToken && screen === 'select') audio.playPreview(buf, s.preview || 0);
  } catch (e) { console.warn(e); if (tok === previewToken) toast('曲を読み込めませんでした'); }
}

function selectSong(i) {
  selSong = (i + songs.length) % songs.length;
  store.set('song', songs[selSong].id);
  audio.se('select');
  renderList(); renderDetail();
  clearTimeout(selectSong.t);
  selectSong.t = setTimeout(playPreview, 250);
}

function enterSelect() {
  show('select');
  stage.playing = false; stage.setGameplayVisible(false);
  renderList(); renderDetail();
  playPreview();
}

// ---------- ゲーム ----------
async function startGame() {
  const s = songs[selSong];
  if (!s || !s.charts[selDiff]) return;
  audio.ensure();
  audio.stopPreview(); previewToken++;
  loading(true);
  let notes, buf;
  const from = s.source === 'test' ? (testPlay?.from || 0) : 0;
  try {
    const pkg = await getPackage(s);
    const chartJson = pkg.charts[selDiff];
    if (!chartJson) throw new Error('譜面がありません');
    notes = readChart(chartJson);
    if (chartJson.offset) notes.forEach(n => { n.t += chartJson.offset; if (n.end) n.end += chartJson.offset; });
    if (from > 0) notes = notes.filter(n => n.t >= from - 20).map((n, i) => ({ ...n, id: i }));
    buf = await audio.load(null, pkg.audioBlob);
  } catch (e) {
    loading(false); toast('読み込みに失敗しました: ' + e.message); return;
  }
  loading(false);
  closeModal('pause');
  const auto = !!settings.auto;
  const flaps = notes.filter(n => n.type === 'flap').length || 1;
  const g = {
    song: s, diff: selDiff, notes, buf, auto,
    speed: settings.speed * 0.0021,
    offset: settings.offset,
    endTime: Math.max(buf.duration * 1000, notes.reduce((m, n) => Math.max(m, n.end || n.t), 0) + 1500) + 400,
    paused: false, over: false, drawFrom: 0, from,
  };
  g.play = new Play(notes, {
    auto,
    onJudge: (n, name, delta) => onJudge(g, n, name, delta),
    onHead: (n, name, delta) => { showJudge(name, delta); stage.hit(n.lane, name, 'long'); },
    onFlap: (n, name, gain) => { if (name !== 'MISS') { stage.flap(gain, n.lane); audio.se('flap'); } },
    onLongBreak: () => {},
    onAutoKey: (lane, v) => {
      if (v === 'tap') { stage.press(lane, true); stage.press(lane, false); } else stage.press(lane, v);
      if (v === 'tap' || v === true) { const n = g.play.byLane[lane][g.play.ptr[lane]]; audio.se(lane >= 4 ? 'none' : n && n.type === 'drag' ? 'drag' : 'tap'); }
    },
  });
  g.avgFlap = g.play.maxDist / flaps;
  game = g;
  $('#h-title').textContent = s.title;
  const badge = $('#h-diff'); badge.textContent = `${DIFF_LABEL[selDiff]} ${s.charts[selDiff].level}`; badge.style.background = DIFF_COLOR[selDiff]; badge.style.color = '#fff';
  $('#auto-badge').hidden = !auto;
  $('#judge').className = 'judge'; $('#combo').innerHTML = '';
  show('hud');
  stage.reset(); stage.playing = true; stage.setGameplayVisible(true);
  audio.startMusic(buf, LEAD_MS, from);
  g.lastSync = performance.now();
  updateHud(g, true);
}

function onJudge(g, n, name, delta) {
  if (n.type === 'drag') { if (name !== 'MISS') audio.se('drag'); }
  else if (n.type === 'long' && name !== 'MISS') audio.se('release');
  stage.hit(n.lane, name, n.type);
  if (n.type !== 'drag' || name === 'MISS') showJudge(name, delta);
  else showJudge(name, null, true);
}

let judgeTimer = null;
function showJudge(name, delta, quiet) {
  const el = $('#judge');
  const cls = name === 'MISS' ? MISS.cls : JUDGES.find(j => j.name === name).cls;
  if (quiet && el.classList.contains('show') && el.dataset.name !== name) return;
  el.className = 'judge ' + cls;
  el.dataset.name = name;
  let fs = '';
  if (delta != null && (name === 'GREAT' || name === 'GOOD' || name === 'PERFECT')) fs = delta < 0 ? '<span class="fs fast">FAST</span>' : '<span class="fs slow">SLOW</span>';
  el.innerHTML = name + fs;
  void el.offsetWidth;
  el.classList.add('show');
  clearTimeout(judgeTimer);
}

function updateHud(g, force) {
  const p = g.play;
  const pct = p.maxDist ? p.distance / p.maxDist : 0;
  $('#h-dist').textContent = (p.distance / 10).toFixed(1);
  $('#h-dist-fill').style.width = Math.min(100, pct * 100) + '%';
  $('#h-dist-fill').classList.toggle('cleared', pct >= CLEAR_RATE);
  $('#h-dist-bird').style.left = Math.min(100, pct * 100) + '%';
  $('#h-score').textContent = p.score.toLocaleString();
  $('#h-charge').textContent = p.charge;
  const cf = Math.min(1, p.charge / Math.max(10, g.avgFlap * 1.1));
  $('#h-charge-fill').style.width = cf * 100 + '%';
  $('#h-charge-fill').classList.toggle('full', cf >= 1);
  const c = $('#combo');
  if (p.combo >= 2) { if (c.dataset.v !== String(p.combo)) { c.innerHTML = `${p.combo}<small>COMBO</small>`; c.dataset.v = p.combo; } }
  else if (c.innerHTML) { c.innerHTML = ''; c.dataset.v = ''; }
}

function visibleNotes(g, now) {
  const list = [];
  const ahead = 16 / (g.speed * FLAP_SPEED);
  const notes = g.play.notes;
  while (g.drawFrom < notes.length && notes[g.drawFrom].done && (notes[g.drawFrom].end || notes[g.drawFrom].t) < now - 500) g.drawFrom++;
  for (let i = g.drawFrom; i < notes.length; i++) {
    const n = notes[i];
    if (n.t > now + ahead) break;
    if (n.done) continue;
    if (n.type !== 'flap' && n.t > now + ahead * FLAP_SPEED) continue;
    list.push(n);
  }
  return list;
}

function frame(ts) {
  const dt = Math.min(0.05, (ts - lastFrame) / 1000);
  lastFrame = ts;
  const g = game;
  if (g && screen === 'hud' && !g.paused && !g.over) {
    if (ts - g.lastSync > 500) { audio.syncClock(false); g.lastSync = ts; }
    const now = audio.songTime(performance.now()) - g.offset;
    g.play.update(now);
    stage.renderNotes(now, visibleNotes(g, now), g.speed);
    updateHud(g);
    const cd = $('#countdown');
    const firstT = g.notes.length ? g.notes[0].t : 0;
    if (now < Math.min(g.from, firstT - 300)) cd.textContent = now < g.from - 1400 ? 'READY' : 'GO!';
    else if (cd.textContent) cd.textContent = '';
    if (now > g.endTime) finishGame(g);
  }
  stage.update(dt);
  requestAnimationFrame(frame);
}

function finishGame(g) {
  g.over = true;
  audio.stopMusic();
  stage.playing = false; stage.setGameplayVisible(false);
  stage.renderNotes(0, [], 1);
  const p = g.play;
  const score = p.score, clear = p.cleared;
  const fc = p.counts.GOOD === 0 && p.counts.MISS === 0;
  const ap = fc && p.counts.GREAT === 0;
  const app = ap && p.counts.PERFECT === 0;
  const dist = p.maxDist ? p.distance / p.maxDist : 0;
  $('#r-song').textContent = `${g.song.title} ／ ${DIFF_LABEL[g.diff]} ${g.song.charts[g.diff].level}`;
  const rc = $('#r-clear'); rc.textContent = clear ? 'CLEAR!' : 'FAILED…'; rc.classList.toggle('failed', !clear);
  $('#r-badge').textContent = app ? 'ALL PERFECT+' : ap ? 'ALL PERFECT' : fc ? 'FULL COMBO' : '';
  $('#r-rank').textContent = rankOf(score);
  $('#r-score').textContent = score.toLocaleString();
  $('#r-pp').textContent = p.counts['PERFECT+']; $('#r-p').textContent = p.counts.PERFECT;
  $('#r-gr').textContent = p.counts.GREAT; $('#r-gd').textContent = p.counts.GOOD; $('#r-ms').textContent = p.counts.MISS;
  $('#r-combo').textContent = p.maxCombo;
  $('#r-dist').textContent = `${(p.distance / 10).toFixed(1)} m（${(dist * 100).toFixed(1)}%）`;
  $('#r-fs').textContent = `${p.fast} / ${p.slow}`;
  let isNew = false;
  if (!g.auto && g.song.source !== 'test') {
    const key = `best:${g.song.id}:${g.diff}`;
    const old = store.get(key, null);
    isNew = !old || score > old.score;
    const rec = {
      score: Math.max(score, old?.score || 0), clear: clear || !!old?.clear, fc: fc || !!old?.fc,
      ap: ap || !!old?.ap, app: app || !!old?.app, dist: Math.max(dist, old?.dist || 0),
    };
    store.set(key, rec);
  }
  $('#r-new').hidden = !isNew;
  show('result');
  if (clear) stage.flap(200, null);
}

function backToEditor() { location.href = 'editor.html?resume=1'; }
function quitGame() {
  if (game) { game.over = true; }
  if (testPlay) { audio.stopMusic(); backToEditor(); return; }
  audio.stopMusic();
  audio.resume();
  closeModal('pause');
  stage.renderNotes(0, [], 1);
  enterSelect();
}

async function pauseGame() {
  if (!game || game.over || game.paused) return;
  game.paused = true;
  await audio.pause();
  openModal('pause');
}
async function resumeGame() {
  if (!game || !game.paused) return;
  closeModal('pause');
  await audio.resume();
  game.paused = false;
}

// ---------- 入力 ----------
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const lane = KEYMAP[e.code];
  if (screen === 'hud' && game && !game.paused && !game.over) {
    if (lane != null) {
      e.preventDefault();
      if (e.repeat) return;
      stage.press(lane, true);
      if (game.auto) return;
      const t = audio.songTime(e.timeStamp || performance.now()) - game.offset;
      const n = game.play.keyDown(lane, t);
      audio.se(lane >= 4 ? (n ? 'none' : 'ghost') : n ? (n.type === 'drag' ? 'drag' : 'tap') : 'ghost');
      return;
    }
    if (e.code === 'Escape' || e.code === 'Space') { e.preventDefault(); pauseGame(); }
    return;
  }
  if (e.repeat) return;
  const m = modalOpen();
  if (m) {
    if (m.id === 'pause') {
      if (e.code === 'Escape') resumeGame();
      else if (e.code === 'KeyR') { closeModal('pause'); startGame(); }
      else if (e.code === 'KeyQ') quitGame();
    } else if (e.code === 'Escape' || e.code === 'Enter') { closeModal(m.id); }
    return;
  }
  if (screen === 'title' && (e.code === 'Enter' || e.code === 'Space')) { e.preventDefault(); begin(); }
  else if (screen === 'select') {
    if (e.code === 'ArrowDown') { e.preventDefault(); selectSong(selSong + 1); }
    else if (e.code === 'ArrowUp') { e.preventDefault(); selectSong(selSong - 1); }
    else if (e.code === 'ArrowRight' || e.code === 'ArrowLeft') {
      e.preventDefault();
      const s = songs[selSong]; const avail = DIFFS.filter(d => s.charts[d]);
      const i = avail.indexOf(selDiff) + (e.code === 'ArrowRight' ? 1 : -1);
      if (i >= 0 && i < avail.length) { selDiff = avail[i]; store.set('diff', selDiff); audio.se('select'); renderDetail(); renderList(); }
    } else if (e.code === 'Enter') { e.preventDefault(); startGame(); }
    else if (e.code === 'Escape') { audio.stopPreview(); show('title'); }
  } else if (screen === 'result') {
    if (e.code === 'KeyR') startGame();
    else if (e.code === 'Enter' || e.code === 'Escape') { if (testPlay) backToEditor(); else enterSelect(); }
  }
});
window.addEventListener('keyup', (e) => {
  const lane = KEYMAP[e.code];
  if (lane == null) return;
  stage.press(lane, false);
  if (screen === 'hud' && game && !game.paused && !game.over && !game.auto) {
    const t = audio.songTime(e.timeStamp || performance.now()) - game.offset;
    game.play.keyUp(lane, t);
  }
});
// ウィンドウから離れたら押しっぱなし扱いを解除してポーズ
window.addEventListener('blur', () => {
  if (screen === 'hud' && game && !game.over && !game.paused) {
    const t = audio.songTime() - game.offset;
    for (let l = 0; l < 6; l++) if (game.play.held[l]) game.play.keyUp(l, t);
    pauseGame();
  }
});

// ---------- ボタン ----------
async function begin() {
  audio.ensure();
  if (isTest) { startTestPlay().catch(e => toast('テストプレイを開始できません: ' + e.message)); return; }
  audio.se('select');
  if (!songs.length) { loading(true); try { await loadSongs(); } catch (e) { toast('曲一覧を読み込めませんでした'); } loading(false); }
  enterSelect();
}
$('#btn-start').addEventListener('click', begin);
$('#btn-play').addEventListener('click', startGame);
$('#btn-title').addEventListener('click', () => { audio.stopPreview(); show('title'); });
$('#btn-howto').addEventListener('click', () => openModal('howto'));
$('#btn-settings').addEventListener('click', () => openModal('settings'));
$('#btn-retry').addEventListener('click', startGame);
$('#btn-back').addEventListener('click', () => testPlay ? backToEditor() : enterSelect());
for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => closeModal(b.closest('.modal').id));
for (const m of document.querySelectorAll('.modal')) m.addEventListener('click', (e) => { if (e.target === m && m.id !== 'pause') closeModal(m.id); });
for (const b of document.querySelectorAll('#pause [data-act]')) {
  b.addEventListener('click', () => {
    const a = b.dataset.act;
    if (a === 'resume') resumeGame(); else if (a === 'retry') { closeModal('pause'); startGame(); } else quitGame();
  });
}

function bindRange(id, key, fmt, apply) {
  const input = $('#s-' + id), out = $('#o-' + id);
  input.value = settings[key]; out.textContent = fmt(settings[key]);
  input.addEventListener('input', () => {
    settings[key] = +input.value; out.textContent = fmt(settings[key]);
    apply?.(); store.set('settings', settings);
  });
}
bindRange('speed', 'speed', v => v.toFixed(1));
bindRange('offset', 'offset', v => (v > 0 ? '+' : '') + v);
bindRange('bgm', 'bgm', v => v, () => { audio.bgmVol = settings.bgm / 100; audio.applyVolume(); });
bindRange('se', 'se', v => v, () => { audio.seVol = settings.se / 100; audio.applyVolume(); audio.se('tap'); });
$('#s-auto').checked = settings.auto;
$('#s-auto').addEventListener('change', () => { settings.auto = $('#s-auto').checked; store.set('settings', settings); });

// ---------- .feather の読み込み（マイ譜面としてブラウザに保存） ----------
$('#file-chart').addEventListener('change', async (e) => {
  const files = [...e.target.files]; e.target.value = '';
  if (!files.length) return;
  loading(true);
  let lastId = null, ok = 0;
  for (const f of files) {
    try { const pkg = await saveLocalPackage(f); lastId = pkg.meta.id; ok++; }
    catch (err) { toast(`${f.name} を読み込めませんでした: ${err.message}`); }
  }
  if (ok) {
    await reloadList(lastId, 'local');
    toast(`${ok} 曲をマイ譜面に追加しました`);
  }
  loading(false);
});
async function reloadList(id, source) {
  await loadSongs();
  const i = songs.findIndex(s => s.id === id && (!source || s.source === source));
  if (i >= 0) selSong = i;
  renderList(); renderDetail(); playPreview();
}
$('#btn-remove-local').addEventListener('click', async () => {
  const s = songs[selSong];
  if (!s || s.source !== 'local') return;
  if (!confirm(`「${s.title}」をこのブラウザのマイ譜面から削除しますか？（記録は残ります）`)) return;
  await removeLocalPackage(s.key);
  audio.stopPreview();
  await reloadList(null);
  toast('削除しました');
});

// ---------- 譜面メーカーからのテストプレイ ----------
let testPlay = null;
const isTest = new URLSearchParams(location.search).has('test');
async function startTestPlay() {
  const t = await idb.get('testplay');
  if (!t) { location.href = 'editor.html'; return; }
  const pkg = await readPackage(t.blob);
  testPlay = { from: t.from || 0 };
  const entry = { ...summary(pkg.meta), source: 'test', pkgCache: pkg };
  songs = [entry]; selSong = 0; selDiff = t.diff;
  await startGame();
}
if (isTest) {
  // ブラウザは操作があるまで音を鳴らせないので、クリックか Enter で始める
  $('#btn-start').textContent = 'テストプレイ開始（クリック / Enter）';
  $('#pc-note').textContent = 'Esc でポーズ →「譜面メーカーへ」で戻ります';
  $('[data-act="quit"]').innerHTML = '譜面メーカーへ <small>Q</small>';
  $('#btn-back').innerHTML = '譜面メーカーへ <small>Enter</small>';
}

if (matchMedia('(pointer: coarse)').matches && !matchMedia('(pointer: fine)').matches) {
  $('#pc-note').textContent = 'このゲームはPCブラウザ（キーボード）専用です。スマホでは正しく遊べません。';
}
document.fonts?.ready.then(() => { /* フォント読み込み後にラベルを描き直す必要はない（数字・英字のみ） */ });
requestAnimationFrame(frame);
