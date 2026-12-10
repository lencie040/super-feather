// 音まわり。曲の再生位置は AudioContext を基準にし、performance.now() の時刻と対応づける。
export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.buffers = new Map();
    this.music = null;
    this.preview = null;
    this.bgmVol = 0.8;
    this.seVol = 0.6;
  }

  ensure() {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
      this.musicGain = this.ctx.createGain(); this.musicGain.connect(this.ctx.destination);
      this.seGain = this.ctx.createGain(); this.seGain.connect(this.ctx.destination);
      this.applyVolume();
      this.noise = this.ctx.createBuffer(1, this.ctx.sampleRate * 0.4, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }

  applyVolume() {
    if (!this.ctx) return;
    this.musicGain.gain.value = this.bgmVol;
    this.seGain.gain.value = this.seVol * 0.7;
  }

  async load(url, fileBlob) {
    const key = url || fileBlob;
    if (this.buffers.has(key)) return this.buffers.get(key);
    this.ensure();
    const data = fileBlob ? await fileBlob.arrayBuffer() : await (await fetch(url)).arrayBuffer();
    const buf = await this.ctx.decodeAudioData(data);
    this.buffers.set(key, buf);
    return buf;
  }

  // ---------- 試聴 ----------
  playPreview(buf, from) {
    this.stopPreview();
    const ctx = this.ensure();
    const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
    const start = Math.max(0, Math.min(from / 1000, buf.duration - 1));
    src.loopStart = start; src.loopEnd = Math.min(buf.duration, start + 15);
    if (src.loopEnd - src.loopStart < 4) { src.loopStart = 0; src.loopEnd = buf.duration; }
    const g = ctx.createGain(); g.gain.value = 0;
    g.gain.linearRampToValueAtTime(0.9, ctx.currentTime + 0.6);
    src.connect(g); g.connect(this.musicGain);
    src.start(0, start);
    this.preview = { src, g };
  }
  stopPreview() {
    if (!this.preview) return;
    const { src, g } = this.preview; this.preview = null;
    try { g.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08); src.stop(this.ctx.currentTime + 0.4); } catch (e) { /* 停止済み */ }
  }

  // ---------- 本番の再生 ----------
  // leadMs 後に曲の 0ms が鳴るように予約する
  // fromMs を指定すると曲の途中から（譜面メーカーのテストプレイ用）
  startMusic(buf, leadMs, fromMs = 0) {
    this.stopMusic();
    const ctx = this.ensure();
    const src = ctx.createBufferSource(); src.buffer = buf; src.connect(this.musicGain);
    const start = ctx.currentTime + leadMs / 1000;
    src.start(start, Math.max(0, fromMs / 1000));
    // when は「曲の 0ms が鳴るはずの時刻」
    this.music = { src, when: start - fromMs / 1000 };
    this.syncClock(true);
    return src;
  }
  stopMusic() {
    if (this.music) { try { this.music.src.stop(); } catch (e) { /* 停止済み */ } this.music = null; }
  }

  // 曲の 0ms にあたる performance.now() の値を求める（出力遅延込み）
  syncClock(force) {
    if (!this.music) return;
    const ctx = this.ctx;
    let ctxTime, perf;
    if (ctx.getOutputTimestamp) {
      const ts = ctx.getOutputTimestamp();
      ctxTime = ts.contextTime; perf = ts.performanceTime;
    }
    if (!perf || !isFinite(perf)) { ctxTime = ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0); perf = performance.now(); }
    const zero = perf + (this.music.when - ctxTime) * 1000;
    if (force || this.zeroPerf == null || Math.abs(zero - this.zeroPerf) > 20) this.zeroPerf = zero;
    else this.zeroPerf += (zero - this.zeroPerf) * 0.05;
  }
  songTime(perfNow = performance.now()) {
    return this.zeroPerf == null ? 0 : perfNow - this.zeroPerf;
  }
  async pause() { if (this.ctx) await this.ctx.suspend(); }
  async resume() { if (this.ctx) { await this.ctx.resume(); this.syncClock(true); } }

  // ---------- 効果音（合成） ----------
  se(kind) {
    if (!this.ctx || this.seVol <= 0) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const env = (g, a, peak, decay) => { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + decay); };
    if (kind === 'tap' || kind === 'ghost') {
      const o = ctx.createOscillator(), o2 = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(1050, t); o.frequency.exponentialRampToValueAtTime(620, t + 0.08);
      o2.type = 'triangle'; o2.frequency.setValueAtTime(2100, t);
      env(g, 0.003, kind === 'ghost' ? 0.12 : 0.35, 0.11);
      o.connect(g); o2.connect(g); g.connect(this.seGain);
      o.start(t); o2.start(t); o.stop(t + 0.13); o2.stop(t + 0.13);
    } else if (kind === 'drag') {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(1600, t);
      env(g, 0.002, 0.12, 0.05);
      o.connect(g); g.connect(this.seGain); o.start(t); o.stop(t + 0.06);
    } else if (kind === 'flap') {
      const n = ctx.createBufferSource(); n.buffer = this.noise;
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1.2;
      f.frequency.setValueAtTime(600, t); f.frequency.exponentialRampToValueAtTime(2600, t + 0.18);
      const g = ctx.createGain(); env(g, 0.02, 0.5, 0.26);
      n.connect(f); f.connect(g); g.connect(this.seGain); n.start(t); n.stop(t + 0.3);
      for (const [fr, dl] of [[1318, 0.02], [1976, 0.07]]) {
        const o = ctx.createOscillator(), og = ctx.createGain();
        o.type = 'sine'; o.frequency.value = fr;
        og.gain.setValueAtTime(0.0001, t + dl); og.gain.exponentialRampToValueAtTime(0.16, t + dl + 0.01); og.gain.exponentialRampToValueAtTime(0.0001, t + dl + 0.3);
        o.connect(og); og.connect(this.seGain); o.start(t + dl); o.stop(t + dl + 0.32);
      }
    } else if (kind === 'release') {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(1500, t); o.frequency.exponentialRampToValueAtTime(2200, t + 0.08);
      env(g, 0.004, 0.18, 0.14);
      o.connect(g); g.connect(this.seGain); o.start(t); o.stop(t + 0.15);
    } else if (kind === 'select') {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'triangle'; o.frequency.setValueAtTime(880, t); o.frequency.setValueAtTime(1320, t + 0.05);
      env(g, 0.004, 0.18, 0.14);
      o.connect(g); g.connect(this.seGain); o.start(t); o.stop(t + 0.16);
    }
  }
}
