// 3D表示（three.js）。ゲームの判定ロジックは持たず、渡された状態を描くだけ。
import * as THREE from 'three';

export const LANE_KEYS = ['D', 'F', 'J', 'K', 'G', 'H'];
// レーン 0=左上 1=左下 2=右下 3=右上 4=左はばたき 5=右はばたき
const RECEPTOR = [
  new THREE.Vector3(-3.85, 1.3, 0.75),
  new THREE.Vector3(-2.55, -1.45, 0.75),
  new THREE.Vector3(2.55, -1.45, 0.75),
  new THREE.Vector3(3.85, 1.3, 0.75),
  new THREE.Vector3(-2.45, 2.95, 0.7),
  new THREE.Vector3(2.45, 2.95, 0.7),
];
// ノーツが飛んでくる向き（判定位置から見た方向）
const DIR_TOP = [[-0.55, 1, 0.22], [-1, 0.5, 0.22], [1, 0.5, 0.22], [0.55, 1, 0.22]].map(v => new THREE.Vector3(...v).normalize());
const DIR_BOTTOM = [[-1, -0.35, 0.22], [-0.55, -1, 0.22], [0.55, -1, 0.22], [1, -0.35, 0.22]].map(v => new THREE.Vector3(...v).normalize());
const DIR_FLAP = new THREE.Vector3(0, 1, 0.05).normalize();
export const FLAP_SPEED = 0.6; // はばたきノーツは他より遅く落ちてくる

const COLORS = {
  tap: 0x9fd6ff, drag: 0xffcf9e, long: 0xffb6d5, flap: 0xa9f0e8,
  judge: { 'PERFECT+': 0xffffff, PERFECT: 0xffd24d, GREAT: 0xff9aa6, GOOD: 0x8fcaff, MISS: 0xc6c6d0 },
};

function toonGradient() {
  const data = new Uint8Array([150, 150, 150, 255, 215, 215, 215, 255, 255, 255, 255, 255]);
  const tex = new THREE.DataTexture(data, 3, 1, THREE.RGBAFormat);
  tex.minFilter = tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}
const GRAD = toonGradient();
const toon = (color, extra = {}) => new THREE.MeshToonMaterial({ color, gradientMap: GRAD, ...extra });

function canvasTex(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

function keyLabel(text, color) {
  const tex = canvasTex(128, 128, (g, w, h) => {
    g.fillStyle = 'rgba(255,255,255,0.92)'; g.beginPath(); g.arc(64, 64, 40, 0, Math.PI * 2); g.fill();
    g.lineWidth = 6; g.strokeStyle = color; g.stroke();
    g.fillStyle = '#6b5a7b'; g.font = '700 50px Fredoka, "M PLUS Rounded 1c", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 64, 67);
  });
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false, transparent: true }));
  s.scale.set(0.62, 0.62, 1);
  return s;
}

const featherTex = canvasTex(64, 64, (g) => {
  g.translate(32, 32); g.rotate(-0.6);
  g.fillStyle = '#fff'; g.beginPath(); g.ellipse(0, 0, 10, 26, 0, 0, Math.PI * 2); g.fill();
  g.strokeStyle = 'rgba(200,190,220,0.9)'; g.lineWidth = 2; g.beginPath(); g.moveTo(0, 28); g.lineTo(0, -24); g.stroke();
});
const sparkTex = canvasTex(64, 64, (g) => {
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 30);
  grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.35, 'rgba(255,255,255,0.7)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd; g.beginPath();
  for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4, r = i % 2 ? 9 : 30; g.lineTo(32 + Math.cos(a) * r, 32 + Math.sin(a) * r); }
  g.fill();
});

// 羽ばたきの弧（モックの水色の線）
function flapCurve(sign) {
  return new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.85 * sign, -0.75, 0), new THREE.Vector3(-1.7 * sign, -0.05, 0),
    new THREE.Vector3(-2.85 * sign, 0.3, 0), new THREE.Vector3(-3.95 * sign, 0.05, 0),
  ]);
}

// 1枚の羽根（肩から -x 方向へ伸びる、先の丸い細長い形）
function featherShape(L, W) {
  const s = new THREE.Shape();
  const w0 = W * 0.4;
  s.moveTo(0, -w0);
  s.bezierCurveTo(-L * 0.35, -W, -L * 0.72, -W, -L * 0.9, -W * 0.6);
  s.quadraticCurveTo(-L * 1.04, 0, -L * 0.9, W * 0.6);
  s.bezierCurveTo(-L * 0.72, W, -L * 0.35, W, 0, w0);
  s.lineTo(0, -w0);
  return s;
}

const WING_FEATHERS = [
  // 角度(度, 上が正), 長さ, 幅, 色  上の羽根ほど空色、下の羽根ほど桃色
  [50, 3.6, 0.5, 0xe2f3ff], [36, 4.35, 0.56, 0xeaf6ff], [22, 4.6, 0.58, 0xf4faff], [8, 4.3, 0.56, 0xffffff],
  [-8, 3.7, 0.54, 0xffffff], [-24, 3.25, 0.52, 0xfff4f9], [-40, 2.95, 0.5, 0xffebf4], [-56, 2.55, 0.46, 0xffe3ef],
];
let wingParts = null;
function buildWing() {
  if (!wingParts) {
    const edge = new THREE.LineBasicMaterial({ color: 0xd2c2e6 });
    wingParts = {
      edge,
      feathers: WING_FEATHERS.map(([deg, L, W, color]) => {
        const shape = featherShape(L, W);
        const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.05, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.05, bevelSegments: 3, curveSegments: 20 });
        const line = new THREE.BufferGeometry().setFromPoints(shape.getPoints(30).map(p => new THREE.Vector3(p.x, p.y, 0.11)));
        // 羽軸（まんなかの線）
        const shaft = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-0.2, 0, 0.115), new THREE.Vector3(-L * 0.85, 0, 0.115)]);
        return { deg, geo, line, shaft, mat: toon(color) };
      }),
      covert: (() => {
        const s = new THREE.Shape();
        s.absellipse(-1.15, 0.2, 1.55, 1.2, 0, Math.PI * 2, false, -0.25);
        return new THREE.ExtrudeGeometry(s, { depth: 0.08, bevelEnabled: true, bevelThickness: 0.08, bevelSize: 0.08, bevelSegments: 4, curveSegments: 32 });
      })(),
      covertMat: toon(0xfffbfd),
      scallop: new THREE.CircleGeometry(0.36, 24),
      scallopMat: toon(0xfff6fa),
      spotMat: new THREE.MeshBasicMaterial({ color: 0xe7dbf7, side: THREE.DoubleSide }),
      spot: new THREE.CircleGeometry(1, 28),
    };
  }
  const P = wingParts;
  const g = new THREE.Group();
  P.feathers.forEach((f, i) => {
    const holder = new THREE.Group();
    holder.rotation.z = -THREE.MathUtils.degToRad(f.deg);
    holder.position.z = i * 0.014;
    const m = new THREE.Mesh(f.geo, f.mat);
    m.position.x = -0.25;
    m.add(new THREE.LineLoop(f.line, P.edge), new THREE.Line(f.shaft, P.edge));
    holder.add(m);
    g.add(holder);
  });
  // 肩の雨おおい羽（丸いふくらみ）と、ふちのうろこ模様
  const covert = new THREE.Mesh(P.covert, P.covertMat);
  covert.position.z = 0.16;
  g.add(covert);
  for (let k = 0; k < 6; k++) {
    const a = THREE.MathUtils.degToRad(70 - k * 34);
    const sc = new THREE.Mesh(P.scallop, P.scallopMat);
    sc.position.set(-1.15 - Math.cos(a) * 1.35, 0.2 + Math.sin(a) * 1.0, 0.33);
    g.add(sc);
  }
  // 模様（左右とも同じ位置に出る）
  for (const [x, y, r] of [[-1.35, 0.55, 0.3], [-0.75, -0.2, 0.18], [-1.75, -0.15, 0.13]]) {
    const d = new THREE.Mesh(P.spot, P.spotMat);
    d.scale.setScalar(r); d.position.set(x, y, 0.34);
    g.add(d);
  }
  return g;
}

export class Stage {
  constructor(canvas) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0xe9f2ff, 40, 150);
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 400);
    this.camera.position.set(0, 1.0, 12.5);
    this.camLook = new THREE.Vector3(0, 0.55, 0);
    this.time = 0;
    this.worldSpeed = 4;
    this.boost = 0;
    this.flapAnim = 0;
    this.missShake = 0;
    this.playing = false;
    this.pressed = [0, 0, 0, 0, 0, 0];

    this.buildSky();
    this.buildLights();
    this.buildGround();
    this.buildClouds();
    this.buildBird();
    this.buildReceptors();
    this.buildNotePools();
    this.buildParticles();
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // 画面が縦長でも両翼が入るよう距離を調整
    const need = 6.4 / Math.tan(THREE.MathUtils.degToRad(25)) / Math.max(0.8, this.camera.aspect);
    this.camera.position.z = Math.max(12.5, need);
    this.camera.updateProjectionMatrix();
  }

  buildSky() {
    const geo = new THREE.SphereGeometry(300, 32, 16);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { top: { value: new THREE.Color(0x9fd2ff) }, mid: { value: new THREE.Color(0xffe4f2) }, bot: { value: new THREE.Color(0xfff3dc) } },
      vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: 'uniform vec3 top; uniform vec3 mid; uniform vec3 bot; varying vec3 vP; void main(){ float h = vP.y; vec3 c = h > 0.0 ? mix(mid, top, smoothstep(0.0, 0.55, h)) : mix(mid, bot, smoothstep(0.0, -0.3, h)); gl_FragColor = vec4(c, 1.0);\n#include <colorspace_fragment>\n}',
    });
    this.scene.add(new THREE.Mesh(geo, mat));
  }

  buildLights() {
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xf3d9ff, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(3, 8, 10);
    this.scene.add(sun);
  }

  buildGround() {
    const tex = canvasTex(256, 256, (g, w, h) => {
      g.fillStyle = '#c9f0d2'; g.fillRect(0, 0, w, h);
      const dots = [['#ffd6e8', 18], ['#fff4b8', 14], ['#d7e8ff', 12], ['#b6e8c4', 30]];
      let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      for (const [c, n] of dots) { g.fillStyle = c; for (let i = 0; i < n; i++) { g.beginPath(); g.arc(rnd() * w, rnd() * h, 4 + rnd() * 9, 0, Math.PI * 2); g.fill(); } }
    });
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(30, 30);
    this.groundTex = tex;
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(600, 600), new THREE.MeshLambertMaterial({ map: tex }));
    ground.rotation.x = -Math.PI / 2; ground.position.y = -26;
    this.scene.add(ground);
  }

  makeCloud(scale) {
    const g = new THREE.Group();
    const mat = toon(0xffffff, { emissive: 0xf4ecff, emissiveIntensity: 0.25 });
    const geo = new THREE.SphereGeometry(1, 16, 12);
    const parts = [[0, 0, 0, 1.6], [1.5, -0.2, 0.2, 1.15], [-1.5, -0.25, 0, 1.2], [0.6, 0.7, -0.2, 1.1], [-0.7, 0.5, 0.3, 1.0]];
    for (const [x, y, z, r] of parts) { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.scale.setScalar(r); g.add(m); }
    g.scale.setScalar(scale);
    return g;
  }

  buildClouds() {
    this.clouds = [];
    let seed = 3; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 34; i++) {
      const c = this.makeCloud(0.8 + rnd() * 1.6);
      const side = rnd() < 0.5 ? -1 : 1;
      c.position.set(side * (9 + rnd() * 30), -14 + rnd() * 26, 20 - rnd() * 170);
      if (rnd() < 0.25) c.position.y = -16 - rnd() * 4;
      c.userData.spin = (rnd() - 0.5) * 0.1;
      this.scene.add(c); this.clouds.push(c);
    }
  }

  buildBird() {
    const bird = new THREE.Group();
    this.bird = bird;
    const body = new THREE.Mesh(new THREE.SphereGeometry(1.15, 40, 28), toon(0xfff8fb));
    body.scale.set(1, 0.97, 0.92);
    bird.add(body);
    const belly = new THREE.Mesh(new THREE.SphereGeometry(0.8, 32, 20), toon(0xfff1d8));
    belly.position.set(0, -0.38, 0.55); belly.scale.set(1, 0.85, 0.6);
    bird.add(belly);
    // 目
    const eyeGeo = new THREE.SphereGeometry(0.16, 20, 14), eyeMat = new THREE.MeshPhongMaterial({ color: 0x3a2f45, shininess: 80 });
    const hiGeo = new THREE.SphereGeometry(0.055, 10, 8), hiMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.eyes = [];
    for (const s of [-1, 1]) {
      const e = new THREE.Group();
      const ball = new THREE.Mesh(eyeGeo, eyeMat); ball.scale.set(0.85, 1.1, 0.6); e.add(ball);
      const hi = new THREE.Mesh(hiGeo, hiMat); hi.position.set(0.05, 0.07, 0.09); e.add(hi);
      const hi2 = new THREE.Mesh(hiGeo, hiMat); hi2.scale.setScalar(0.5); hi2.position.set(-0.04, -0.06, 0.09); e.add(hi2);
      e.position.set(0.38 * s, 0.22, 0.98);
      e.lookAt(e.position.clone().multiplyScalar(2));
      bird.add(e); this.eyes.push(e);
    }
    // ほっぺ（体の表面に沿った平たい楕円。体にめり込んで欠けないよう少し外に出す）
    const cheekMat = new THREE.MeshBasicMaterial({ color: 0xffb3c9 });
    for (const sd of [-1, 1]) {
      const c = new THREE.Mesh(new THREE.SphereGeometry(0.16, 20, 12), cheekMat);
      const n = new THREE.Vector3(0.6 * sd, -0.06, 0.83).normalize();
      // 体は半径1.15の球を (1, 0.97, 0.92) に縮めたもの → 表面の点
      const surf = new THREE.Vector3(n.x * 1.15, n.y * 1.115, n.z * 1.058);
      c.position.copy(surf).addScaledVector(n, 0.015);
      c.lookAt(surf.clone().addScaledVector(n, 2));
      c.scale.set(1.35, 0.85, 0.3);
      bird.add(c);
    }
    // くちばし
    const beak = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.26, 16), toon(0xffb85c));
    beak.rotation.x = Math.PI / 2; beak.position.set(0, 0.02, 1.12); beak.scale.set(1.2, 1, 0.8);
    bird.add(beak);
    // あたまの羽
    const tuftMat = toon(0xc9f3ff);
    for (const [x, rz, s] of [[-0.12, 0.45, 0.8], [0.02, 0.05, 1], [0.16, -0.4, 0.75]]) {
      const t = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 12), tuftMat);
      t.scale.set(0.6 * s, 1.6 * s, 0.6 * s); t.position.set(x, 1.15, 0.1); t.rotation.z = rz;
      bird.add(t);
    }
    // しっぽ・あし
    const tail = new THREE.Mesh(new THREE.SphereGeometry(0.3, 16, 10), toon(0xffe0ef));
    tail.scale.set(1.4, 0.5, 0.9); tail.position.set(0, -0.6, -0.95); bird.add(tail);
    for (const s of [-1, 1]) {
      const f = new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 8), toon(0xffb85c));
      f.scale.set(1, 0.5, 1.4); f.position.set(0.3 * s, -1.12, 0.35); bird.add(f);
    }
    // 翼：肩から羽根を扇状に重ねた鳥の翼。左翼を作り、右翼は鏡に映して同じ模様にする
    this.wings = [];
    for (const sd of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.set(0.72 * sd, 0.05, -0.15);
      const wing = buildWing();
      if (sd > 0) wing.scale.x = -1;
      pivot.add(wing);
      pivot.userData.side = sd;
      bird.add(pivot); this.wings.push(pivot);
    }
    this.scene.add(bird);
  }

  buildReceptors() {
    this.receptors = [];
    const ringGeo = new THREE.TorusGeometry(0.5, 0.07, 12, 40);
    const glowGeo = new THREE.CircleGeometry(0.55, 32);
    this.guides = new THREE.Group();
    const guideMat = new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 0.25, gapSize: 0.25, transparent: true, opacity: 0.55 });
    for (let lane = 0; lane < 4; lane++) {
      const g = new THREE.Group();
      g.position.copy(RECEPTOR[lane]);
      const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xffffff }));
      const glow = new THREE.Mesh(glowGeo, new THREE.MeshBasicMaterial({ color: 0xffd1e6, transparent: true, opacity: 0 }));
      glow.position.z = -0.02;
      const label = keyLabel(LANE_KEYS[lane], '#f6b3cf');
      label.position.set(0, 0, 0.05); label.scale.set(0.5, 0.5, 1);
      g.add(glow, ring, label);
      g.userData = { ring, glow, label };
      this.scene.add(g); this.receptors.push(g);
      for (const dir of [DIR_TOP[lane], DIR_BOTTOM[lane]]) {
        const pts = [RECEPTOR[lane].clone().addScaledVector(dir, 0.6), RECEPTOR[lane].clone().addScaledVector(dir, 15)];
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), guideMat);
        line.computeLineDistances(); this.guides.add(line);
      }
    }
    for (const lane of [4, 5]) {
      const sign = lane === 4 ? 1 : -1;
      const curve = flapCurve(sign);
      const g = new THREE.Group();
      g.position.copy(RECEPTOR[lane]); g.position.x = 0;
      const arc = new THREE.Mesh(new THREE.TubeGeometry(curve, 40, 0.09, 10), new THREE.MeshBasicMaterial({ color: 0xffffff }));
      const glow = new THREE.Mesh(new THREE.TubeGeometry(curve, 40, 0.28, 10), new THREE.MeshBasicMaterial({ color: 0xa9f0e8, transparent: true, opacity: 0 }));
      const label = keyLabel(LANE_KEYS[lane], '#7fd8cf');
      const mid = curve.getPoint(0.5);
      label.position.set(mid.x, mid.y + 0.42, 0.1); label.scale.set(0.5, 0.5, 1);
      g.add(glow, arc, label);
      g.userData = { ring: arc, glow, label, curve };
      this.scene.add(g); this.receptors.push(g);
      const pts = [new THREE.Vector3(mid.x, g.position.y + mid.y + 0.6, g.position.z), new THREE.Vector3(mid.x, g.position.y + mid.y + 15, g.position.z + 0.75)];
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), guideMat);
      line.computeLineDistances(); this.guides.add(line);
    }
    this.scene.add(this.guides);
    this.setGameplayVisible(false);
  }

  setGameplayVisible(v) {
    for (const r of this.receptors) r.visible = v;
    this.guides.visible = v;
  }

  buildNotePools() {
    const mk = {
      tap: () => {
        const g = new THREE.Group();
        const core = new THREE.Mesh(new THREE.SphereGeometry(0.33, 24, 16), toon(COLORS.tap));
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.06, 10, 32), new THREE.MeshBasicMaterial({ color: 0xffffff }));
        const shine = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), new THREE.MeshBasicMaterial({ color: 0xffffff }));
        shine.position.set(0.12, 0.13, 0.25);
        g.add(core, ring, shine); return g;
      },
      drag: () => {
        const g = new THREE.Group();
        const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.3, 0), toon(COLORS.drag));
        core.scale.set(1, 1.15, 0.7);
        g.add(core); g.userData.core = core; return g;
      },
      long: () => {
        const g = new THREE.Group();
        const head = new THREE.Mesh(new THREE.SphereGeometry(0.35, 24, 16), toon(COLORS.long));
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.44, 0.06, 10, 32), new THREE.MeshBasicMaterial({ color: 0xffffff }));
        const body = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 1, 16, 1, true), new THREE.MeshBasicMaterial({ color: COLORS.long, transparent: true, opacity: 0.6 }));
        const tail = new THREE.Mesh(new THREE.SphereGeometry(0.22, 16, 12), toon(0xffd3e6));
        g.add(head, ring); g.userData = { head, ring, body, tail };
        this.scene.add(body, tail);
        return g;
      },
      flap: () => {
        const g = new THREE.Group();
        g.userData.arcs = [1, -1].map(sign => {
          const m = new THREE.Mesh(new THREE.TubeGeometry(flapCurve(sign), 40, 0.17, 10), new THREE.MeshPhongMaterial({ color: COLORS.flap, emissive: 0x6fd8cf, emissiveIntensity: 0.35, transparent: true, opacity: 0.95 }));
          g.add(m); return m;
        });
        return g;
      },
    };
    this.pools = {};
    for (const type of Object.keys(mk)) this.pools[type] = { make: mk[type], items: [], used: 0 };
  }

  acquire(type) {
    const pool = this.pools[type];
    if (pool.used >= pool.items.length) {
      const obj = pool.make(); this.scene.add(obj); pool.items.push(obj);
    }
    const obj = pool.items[pool.used++];
    obj.visible = true;
    if (obj.userData.body) { obj.userData.body.visible = true; obj.userData.tail.visible = true; }
    return obj;
  }

  // notes: [{type, lane, t, end, holding, judged}]
  renderNotes(now, notes, speed) {
    for (const p of Object.values(this.pools)) {
      for (let i = 0; i < p.items.length; i++) {
        const o = p.items[i]; o.visible = false;
        if (o.userData.body) { o.userData.body.visible = false; o.userData.tail.visible = false; }
      }
      p.used = 0;
    }
    const MAXD = 15.5;
    const tmp = new THREE.Vector3();
    for (const n of notes) {
      let d = (n.t - now) * speed;
      if (n.type === 'long') {
        const dEnd = (n.end - now) * speed;
        if (d > MAXD || dEnd < -0.5) continue;
        const o = this.acquire('long');
        const dir = DIR_TOP[n.lane], base = RECEPTOR[n.lane];
        const dh = n.holding ? 0 : d;
        o.position.copy(base).addScaledVector(dir, dh);
        o.lookAt(this.camera.position);
        const a = Math.max(dh, 0), b = Math.min(Math.max(dEnd, 0), MAXD);
        const { body, tail } = o.userData;
        if (b > a + 0.01) {
          body.position.copy(base).addScaledVector(dir, (a + b) / 2);
          body.scale.set(1, b - a, 1);
          body.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
          body.material.opacity = n.holding ? 0.85 : 0.55;
        } else body.visible = false;
        if (dEnd <= MAXD) tail.position.copy(base).addScaledVector(dir, Math.max(dEnd, 0)); else tail.visible = false;
        const pulse = n.holding ? 1 + Math.sin(this.time * 30) * 0.08 : 1;
        o.scale.setScalar(pulse);
        continue;
      }
      if (n.type === 'flap') d *= FLAP_SPEED;
      if (d > MAXD || d < -2.5) continue;
      if (n.type === 'flap') {
        const o = this.acquire('flap');
        const lane = n.lane;
        o.position.set(0, RECEPTOR[lane].y, RECEPTOR[lane].z).addScaledVector(DIR_FLAP, d);
        o.userData.arcs[0].visible = lane === 4;
        o.userData.arcs[1].visible = lane === 5;
        const s = 1 + Math.max(0, d) * 0.03;
        o.scale.set(1, s, 1);
        continue;
      }
      const o = this.acquire(n.type);
      const dir = n.type === 'drag' ? DIR_BOTTOM[n.lane] : DIR_TOP[n.lane];
      o.position.copy(RECEPTOR[n.lane]).addScaledVector(dir, d);
      if (n.type === 'drag') {
        o.userData.core.rotation.y = this.time * 4 + n.t;
        o.scale.setScalar(1);
      } else {
        o.lookAt(tmp.copy(this.camera.position));
        o.scale.setScalar(1);
      }
    }
  }

  buildParticles() {
    this.particles = [];
    for (let i = 0; i < 220; i++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: i % 3 === 0 ? featherTex : sparkTex, transparent: true, depthWrite: false }));
      sp.visible = false; sp.userData = { life: 0, v: new THREE.Vector3(), spin: 0 };
      this.scene.add(sp); this.particles.push(sp);
    }
    this.pIndex = 0;
    this.rings = [];
    for (let i = 0; i < 16; i++) {
      const m = new THREE.Mesh(new THREE.RingGeometry(0.45, 0.58, 40), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
      m.visible = false; m.userData.life = 0;
      this.scene.add(m); this.rings.push(m);
    }
    this.rIndex = 0;
  }

  burst(pos, color, count, power = 1, rainbow = false) {
    for (let i = 0; i < count; i++) {
      const p = this.particles[this.pIndex++ % this.particles.length];
      p.visible = true; p.position.copy(pos);
      const a = Math.random() * Math.PI * 2, sp = (1.5 + Math.random() * 3) * power;
      p.userData.v.set(Math.cos(a) * sp, Math.sin(a) * sp + 1.2, (Math.random() - 0.3) * 1.5);
      p.userData.life = 1; p.userData.maxLife = 0.45 + Math.random() * 0.4;
      p.userData.spin = (Math.random() - 0.5) * 8;
      const c = rainbow ? new THREE.Color().setHSL(Math.random(), 0.9, 0.78) : new THREE.Color(color);
      p.material.color.copy(c); p.material.opacity = 1;
      const s = 0.18 + Math.random() * 0.22; p.scale.set(s, s, 1);
    }
  }

  ring(pos, color) {
    const r = this.rings[this.rIndex++ % this.rings.length];
    r.visible = true; r.position.copy(pos); r.lookAt(this.camera.position);
    r.material.color.set(color); r.userData.life = 1; r.scale.setScalar(1);
  }

  press(lane, on) {
    this.pressed[lane] = on ? 1 : this.pressed[lane];
    if (!on) this.pressed[lane] = Math.min(this.pressed[lane], 0.99);
  }

  hit(lane, judge, type) {
    const pos = lane >= 4 ? new THREE.Vector3(lane === 4 ? -2.4 : 2.4, RECEPTOR[lane].y + 0.3, 0.6) : RECEPTOR[lane].clone();
    const rainbow = judge === 'PERFECT+';
    const color = COLORS.judge[judge];
    if (judge === 'MISS') { this.missShake = 0.25; return; }
    this.burst(pos, color, type === 'drag' ? 4 : rainbow ? 12 : 8, type === 'drag' ? 0.6 : 1, rainbow);
    if (type !== 'drag') this.ring(pos, rainbow ? 0xffe9f6 : color);
  }

  flap(power, lane) {
    this.flapAnim = 1;
    this.flapSide = lane;
    this.boost = Math.min(60, this.boost + 6 + power * 0.25);
    const c = new THREE.Vector3(0, 0.4, 0.4);
    this.burst(c, 0xffffff, 10 + Math.min(20, Math.floor(power / 8)), 1.6, true);
  }

  reset() {
    this.boost = 0; this.flapAnim = 0; this.missShake = 0;
    this.pressed.fill(0);
  }

  update(dt) {
    this.time += dt;
    const t = this.time;
    // 世界の流れ（鳥は手前へ飛ぶ → 雲は奥へ流れる）
    this.boost *= Math.pow(0.35, dt);
    const speed = (this.playing ? 7 : 4) + this.boost;
    for (const c of this.clouds) {
      c.position.z -= speed * dt;
      if (c.position.z < -170) c.position.z += 195;
      c.rotation.y += c.userData.spin * dt;
    }
    this.groundTex.offset.y += speed * dt / 20;

    // 鳥
    this.flapAnim = Math.max(0, this.flapAnim - dt * 2.2);
    const fa = this.flapAnim;
    const idle = Math.sin(t * 2.4);
    this.bird.position.y = idle * 0.08 + Math.sin(fa * Math.PI) * 0.35;
    this.bird.rotation.z = Math.sin(t * 1.3) * 0.03;
    this.bird.rotation.x = -0.05 + Math.sin(fa * Math.PI) * -0.12;
    for (const w of this.wings) {
      const s = w.userData.side;
      const strong = fa > 0 && (this.flapSide == null || (this.flapSide === 4 ? s < 0 : s > 0)) ? 1 : 0.55;
      const flapAngle = Math.sin(fa * Math.PI * 2) * 0.55 * (fa > 0 ? strong : 0);
      w.rotation.z = s * (idle * 0.05 + flapAngle);
      w.rotation.y = s * 0.12;
    }
    // まばたき
    const blink = (t % 4.2) < 0.12 ? 0.15 : 1;
    for (const e of this.eyes) e.scale.y = blink;

    // 受け
    for (let i = 0; i < this.receptors.length; i++) {
      const r = this.receptors[i];
      const p = this.pressed[i];
      if (p < 1) this.pressed[i] = Math.max(0, p - dt * 6);
      const v = this.pressed[i];
      r.userData.glow.material.opacity = v * 0.75;
      r.scale.setScalar(1 + v * 0.12);
    }

    // パーティクル
    for (const p of this.particles) {
      if (!p.visible) continue;
      const u = p.userData;
      u.life -= dt / u.maxLife;
      if (u.life <= 0) { p.visible = false; continue; }
      p.position.addScaledVector(u.v, dt);
      u.v.y -= 3 * dt; u.v.multiplyScalar(Math.pow(0.3, dt));
      p.material.rotation += u.spin * dt;
      p.material.opacity = Math.min(1, u.life * 2);
    }
    for (const r of this.rings) {
      if (!r.visible) continue;
      r.userData.life -= dt * 3.2;
      if (r.userData.life <= 0) { r.visible = false; continue; }
      r.scale.setScalar(1 + (1 - r.userData.life) * 1.4);
      r.material.opacity = r.userData.life;
    }

    // カメラ
    this.missShake = Math.max(0, this.missShake - dt);
    const sh = this.missShake * 0.25;
    this.camera.position.x = Math.sin(t * 0.35) * (this.playing ? 0.15 : 0.8) + (Math.random() - 0.5) * sh;
    this.camera.position.y = 1.0 + Math.sin(t * 0.5) * 0.1 + (Math.random() - 0.5) * sh;
    this.camera.lookAt(this.camLook);
    this.renderer.render(this.scene, this.camera);
  }
}
