// .feather ファイル（曲パッケージ）の読み書き・曲一覧・ブラウザ保存。
// .feather は ZIP で、中身は次のとおり:
//   song.json          曲の情報（タイトル・作曲者・音源名・ジャケット・試聴位置・BPM・各難易度）
//   audio.mp3 など     音源
//   cover.png など     ジャケット（任意）
//   charts/<難易度>.json  譜面
// JSZip は index.html / editor.html で読み込んだグローバルを使う。

export const FORMAT = 'super-feather';
export const DIFFS = ['easy', 'normal', 'hard', 'expert'];
export const EXT = '.feather';

const lower = (s) => String(s || '').normalize('NFC').replace(/\\/g, '/').toLowerCase();

export async function readPackage(data) {
  const zip = await JSZip.loadAsync(data instanceof Blob ? await data.arrayBuffer() : data);
  const files = {};
  zip.forEach((p, f) => { if (!f.dir) files[lower(p)] = f; });
  const get = (name) => files[lower(name)];
  const songFile = get('song.json');
  if (!songFile) throw new Error('song.json がありません（.feather ファイルではないようです）');
  const meta = JSON.parse(await songFile.async('string'));
  if (meta.format !== FORMAT) throw new Error('対応していない形式です');
  const audioFile = get(meta.audio || '');
  if (!audioFile) throw new Error('音源が見つかりません: ' + meta.audio);
  const audioBlob = new Blob([await audioFile.async('arraybuffer')], { type: mimeOf(meta.audio) });
  let coverBlob = null;
  if (meta.cover && get(meta.cover)) coverBlob = new Blob([await get(meta.cover).async('arraybuffer')], { type: mimeOf(meta.cover) });
  const charts = {};
  for (const d of DIFFS) {
    const c = meta.charts?.[d];
    if (!c) continue;
    const f = get(c.file || `charts/${d}.json`);
    if (!f) continue;
    charts[d] = JSON.parse(await f.async('string'));
  }
  return { meta, audioBlob, coverBlob, charts };
}

export async function writePackage({ meta, audioBlob, audioName, coverBlob, coverName, charts }) {
  const zip = new JSZip();
  const m = { ...meta, format: FORMAT, version: 1, charts: {} };
  const aExt = extOf(audioName || meta.audio || 'audio.mp3') || '.mp3';
  m.audio = 'audio' + aExt;
  zip.file(m.audio, audioBlob);
  if (coverBlob) {
    m.cover = 'cover' + (extOf(coverName || meta.cover || 'cover.png') || '.png');
    zip.file(m.cover, coverBlob);
  } else m.cover = null;
  for (const d of DIFFS) {
    const c = charts[d];
    if (!c || !c.notes || !c.notes.length) continue;
    const file = `charts/${d}.json`;
    zip.file(file, JSON.stringify({ format: 'super-feather-chart', version: 1, difficulty: d, ...c }));
    m.charts[d] = { file, level: c.level, notes: c.notes.length, designer: c.designer || '' };
  }
  zip.file('song.json', JSON.stringify(m, null, 1));
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } }, null);
}

export function extOf(name) { const m = /\.[a-z0-9]+$/i.exec(name || ''); return m ? m[0].toLowerCase() : ''; }
export function mimeOf(name) {
  return { '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[extOf(name)] || 'application/octet-stream';
}
export function safeFileName(title) {
  return (String(title || 'song').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'song') + EXT;
}
export function newId() {
  return 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// ---------- 公開中の曲一覧 ----------
// GitHub Pages ではビルド時に作る songs/manifest.json を読む。
// 手元のサーバー（python -m http.server など）ではフォルダ一覧から .feather を探す。
export async function listPublished() {
  try {
    const r = await fetch('songs/manifest.json', { cache: 'no-cache' });
    if (r.ok) { const j = await r.json(); return j.songs.map(s => ({ ...s, source: 'published' })); }
  } catch (e) { /* 一覧ファイルなし */ }
  const paths = await crawl('songs/', 0);
  const out = [];
  for (const path of paths) {
    try {
      const pkg = await readPackage(await (await fetch(encodePath(path))).arrayBuffer());
      out.push({ ...summary(pkg.meta), path, source: 'published', pkgCache: pkg });
    } catch (e) { console.warn('読み込めない曲', path, e); }
  }
  return out;
}

async function crawl(dir, depth) {
  const r = await fetch(dir, { cache: 'no-cache' });
  if (!r.ok) return [];
  const html = await r.text();
  const links = [...html.matchAll(/href="([^"?#]+)"/g)].map(m => decodeURIComponent(m[1]));
  const out = [];
  for (const l of links) {
    if (l.startsWith('/') || l.startsWith('..') || /^[a-z]+:/i.test(l)) continue;
    if (l.toLowerCase().endsWith(EXT)) out.push(dir + l);
    else if (l.endsWith('/') && depth < 3) out.push(...await crawl(dir + l, depth + 1));
  }
  return out;
}

export function encodePath(p) { return p.split('/').map(encodeURIComponent).join('/'); }

export function summary(meta) {
  const charts = {};
  for (const d of DIFFS) if (meta.charts?.[d]) charts[d] = { level: meta.charts[d].level, notes: meta.charts[d].notes, designer: meta.charts[d].designer || '' };
  return { id: meta.id, title: meta.title, artist: meta.artist || '', bpm: meta.bpm, preview: meta.preview || 0, charts };
}

// ---------- ブラウザ保存（IndexedDB） ----------
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const q = indexedDB.open('super-feather', 1);
    q.onupgradeneeded = () => { q.result.createObjectStore('kv'); };
    q.onsuccess = () => res(q.result);
    q.onerror = () => rej(q.error);
  });
  return dbp;
}
function tx(mode, fn) {
  return db().then(d => new Promise((res, rej) => {
    const t = d.transaction('kv', mode); const s = t.objectStore('kv');
    const r = fn(s);
    t.oncomplete = () => res(r && 'result' in r ? r.result : undefined);
    t.onerror = () => rej(t.error);
  }));
}
export const idb = {
  get: (k) => tx('readonly', s => s.get(k)),
  set: (k, v) => tx('readwrite', s => s.put(v, k)),
  del: (k) => tx('readwrite', s => s.delete(k)),
  keys: () => tx('readonly', s => s.getAllKeys()),
};

// 読み込んだ .feather をブラウザに保存しておく（マイ譜面）
export async function saveLocalPackage(blob) {
  const pkg = await readPackage(blob);
  await idb.set('pkg:' + pkg.meta.id, { blob, summary: summary(pkg.meta), saved: Date.now() });
  return pkg;
}
export async function listLocalPackages() {
  const keys = (await idb.keys()).filter(k => String(k).startsWith('pkg:'));
  const out = [];
  for (const k of keys) { const v = await idb.get(k); if (v) out.push({ ...v.summary, source: 'local', key: k }); }
  return out;
}
export async function loadLocalPackage(key) {
  const v = await idb.get(key);
  return v ? readPackage(v.blob) : null;
}
export const removeLocalPackage = (key) => idb.del(key);

// ---------- レベルの目安 ----------
export function estimateLevel(notes) {
  if (!notes || !notes.length) return 1;
  const w = { tap: 1.0, flap: 1.15, long: 1.3, drag: 0.35 };
  const sorted = [...notes].sort((a, b) => a.t - b.t);
  const dur = Math.max(1, (sorted[sorted.length - 1].t - sorted[0].t) / 1000);
  const avg = sorted.reduce((s, n) => s + (w[n.type] || 1), 0) / dur;
  let peak = 0, j = 0, sum = 0;
  for (let i = 0; i < sorted.length; i++) {
    sum += w[sorted[i].type] || 1;
    while (sorted[i].t - sorted[j].t > 2000) { sum -= w[sorted[j].type] || 1; j++; }
    peak = Math.max(peak, sum / 2);
  }
  const metric = avg * 0.55 + peak * 0.45;
  return Math.max(1, Math.min(20, Math.round(0.8 + metric * 1.25)));
}
