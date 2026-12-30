/* nienieBoom 互动特效模块（fx-interact）
   依赖：three（importmap 已配）。与 index.html 的集成钩子见 notes/fx-interact.md。

   导出：initFx({ scene, camera, renderer? }) → fx
         onSquish(strength, point, normal?)   捏/戳/压下去的那一下
         onRelease(strength, point?)          松手回弹
         onCelebrate(point?)                  彩带庆祝（连续捏满 10 下时由 onSquish 自动触发，也可手动调）
         setEnabled(bool) / update(dt) / dispose()

   三种特效：
   1. 星形/爱心粒子迸发 —— InstancedMesh 池化，捏下去时在触点迸出；
   2. 挤压波纹 —— 松手回弹时从触点向外扩散的圆环；
   3. 彩带庆祝 —— 连续捏满 10 下，从上方洒落的旋转彩带。

   另有移动端震感（navigator.vibrate：捏=轻、爆=重，iOS 不可用静默跳过）与
   页面可见性处理（后台停更新、回前台重置计时）。 */

import * as THREE from 'three';

/* ───────────────────────── 震感与可见性 ───────────────────────── */

const canVibrate = () => typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';

// 捏 = 轻震；爆（庆祝/碎裂） = 重震。iOS Safari 没有 navigator.vibrate，调用静默跳过。
function vibrate(pattern) {
  if (!canVibrate() || !_enabled) return;
  try { navigator.vibrate(pattern); } catch (e) { /* 部分浏览器会抛错，吞掉 */ }
}

let _enabled = true;

/* ───────────────────────── 几何：星形 / 爱心 ───────────────────────── */

// 五角星轮廓（外半径 1，内半径 0.45），挤出成薄片
function makeStarGeometry() {
  const shape = new THREE.Shape();
  const spikes = 5, outer = 1, inner = 0.45;
  for (let i = 0; i < spikes * 2; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (i / (spikes * 2)) * Math.PI * 2 - Math.PI / 2;
    const x = Math.cos(a) * r, y = Math.sin(a) * r;
    if (i === 0) shape.moveTo(x, y); else shape.lineTo(x, y);
  }
  shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, { depth: 0.25, bevelEnabled: false });
  g.center();
  return g;
}

// 爱心轮廓：两个半圆 + 下尖，用贝塞尔拼
function makeHeartGeometry() {
  const s = 0.09;
  const shape = new THREE.Shape();
  shape.moveTo(0, -s * 2.2);
  shape.bezierCurveTo(s * 2.2, -s * 0.6, s * 1.15, s * 1.9, 0, s * 1.15);   // 右半边下去再上来
  shape.bezierCurveTo(-s * 1.15, s * 1.9, -s * 2.2, -s * 0.6, 0, -s * 2.2); // 左半边
  const g = new THREE.ExtrudeGeometry(shape, { depth: 0.25, bevelEnabled: false, curveSegments: 10 });
  g.center();
  return g;
}

/* ───────────────────────── 粒子池（InstancedMesh） ───────────────────────── */

const MAX_PARTICLES = 240;          // 两池合计的硬上限（移动端 60fps 预算）
const PALETTE = [0xff6b9d, 0xffd93d, 0x6bcbff, 0xb388ff, 0x7dffb2, 0xffa56b]; // 星星爱心配色
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler();
const _s = new THREE.Vector3(), _c = new THREE.Color();

function makeParticlePool(scene, geometry, cap) {
  const mat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.95, depthWrite: false });
  const mesh = new THREE.InstancedMesh(geometry, mat, cap);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.renderOrder = 10;
  scene.add(mesh);
  const parts = [];
  for (let i = 0; i < cap; i++)
    parts.push({ alive: false, p: new THREE.Vector3(), v: new THREE.Vector3(), rot: new THREE.Euler(), rv: new THREE.Vector3(), life: 0, maxLife: 1, size: 1 });
  return { mesh, parts, cursor: 0 };
}

function spawnParticle(pool, origin, normal, strength, scale) {
  // 找死的槽位；池满了就抢最老的
  let slot = -1;
  for (let i = 0; i < pool.parts.length; i++) {
    const idx = (pool.cursor + i) % pool.parts.length;
    if (!pool.parts[idx].alive) { slot = idx; break; }
  }
  if (slot < 0) slot = pool.cursor % pool.parts.length;
  pool.cursor = slot + 1;
  const pt = pool.parts[slot];
  pt.alive = true;
  pt.life = pt.maxLife = 0.55 + Math.random() * 0.45;
  pt.p.copy(origin).addScaledVector(normal, 0.06);
  // 以法线为轴向外锥形迸发
  pt.v.set((Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2).normalize();
  pt.v.lerp(normal, 0.55).normalize().multiplyScalar((1.6 + 2.2 * strength) * (0.7 + Math.random() * 0.6));
  pt.rot.set(Math.random() * Math.PI * 2, Math.random() * Math.PI * 2, Math.random() * Math.PI * 2);
  pt.rv.set((Math.random() - 0.5) * 12, (Math.random() - 0.5) * 12, (Math.random() - 0.5) * 12);
  pt.size = scale * (0.7 + Math.random() * 0.7);
  _c.setHex(PALETTE[(Math.random() * PALETTE.length) | 0]);
  pool.mesh.setColorAt(slot, _c);
  return pt;
}

/* ───────────────────────── 挤压波纹（对象池的网格） ───────────────────────── */

const MAX_RIPPLES = 6;

function makeRipplePool(scene) {
  const geo = new THREE.RingGeometry(0.82, 1, 48);
  const pool = [];
  for (let i = 0; i < MAX_RIPPLES; i++) {
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.visible = false;
    mesh.renderOrder = 9;
    scene.add(mesh);
    pool.push({ mesh, alive: false, t: 0, dur: 1, maxScale: 1 });
  }
  return pool;
}

/* ───────────────────────── 彩带（InstancedMesh） ───────────────────────── */

const MAX_RIBBONS = 120;

function makeRibbonPool(scene) {
  const geo = new THREE.PlaneGeometry(0.07, 0.16);
  const mat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, opacity: 0.95 });
  const mesh = new THREE.InstancedMesh(geo, mat, MAX_RIBBONS);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.renderOrder = 11;
  scene.add(mesh);
  const parts = [];
  for (let i = 0; i < MAX_RIBBONS; i++)
    parts.push({ alive: false, p: new THREE.Vector3(), v: new THREE.Vector3(), rot: new THREE.Euler(), rv: new THREE.Vector3(), phase: 0, life: 0, maxLife: 1 });
  return { mesh, parts, cursor: 0 };
}

/* ───────────────────────── 主模块 ───────────────────────── */

export function initFx({ scene, camera } = {}) {
  if (!scene) throw new Error('initFx: 需要 scene');

  const starPool = makeParticlePool(scene, makeStarGeometry(), MAX_PARTICLES >> 1);
  const heartPool = makeParticlePool(scene, makeHeartGeometry(), MAX_PARTICLES - (MAX_PARTICLES >> 1));
  const ripplePool = makeRipplePool(scene);
  const ribbonPool = makeRibbonPool(scene);

  let celebrateCount = 0;        // 连续捏的计数（触发一次庆祝后清零）
  let celebrateCooldown = 0;     // 防止同一串连点反复触发
  let lastReleaseStrength = 0, strainCount = 0;
  let time = 0;
  const gravity = new THREE.Vector3(0, -4.5, 0);

  /* —— 三种特效的触发 —— */

  function burst(strength, point, normal) {
    if (!_enabled || !point) return;
    const n = normal || _up2;
    const count = Math.round(4 + 10 * Math.min(1, strength));
    for (let i = 0; i < count; i++)
      spawnParticle(i % 2 === 0 ? starPool : heartPool, point, n, strength, 0.12 + 0.1 * strength);
    starPool.mesh.instanceColor && (starPool.mesh.instanceColor.needsUpdate = true);
    heartPool.mesh.instanceColor && (heartPool.mesh.instanceColor.needsUpdate = true);
    vibrate(Math.round(8 + 14 * Math.min(1, strength)));   // 捏 = 轻震
  }

  function ripple(strength, point) {
    if (!_enabled || !point) return;
    const r = ripplePool.find(x => !x.alive) || ripplePool[0];
    r.alive = true;
    r.t = 0;
    r.dur = 0.45 + 0.25 * Math.min(1, strength);
    r.maxScale = (0.5 + 0.9 * Math.min(1.4, strength));
    r.mesh.position.copy(point);
    r.mesh.visible = true;
    r.mesh.material.color.setHex(PALETTE[(Math.random() * PALETTE.length) | 0]);
    // 圆环面向相机：用相机姿态，波纹才总看得清
    r.mesh.quaternion.copy(camera ? camera.quaternion : new THREE.Quaternion());
  }

  function celebrate(point) {
    if (!_enabled) return;
    celebrateCount = 0;
    celebrateCooldown = 1.2;
    const top = point ? point.clone().setY(point.y + 2.2) : new THREE.Vector3(0, 3.2, 0);
    for (let i = 0; i < MAX_RIBBONS; i++) {
      const pt = ribbonPool.parts[ribbonPool.cursor % MAX_RIBBONS];
      ribbonPool.cursor++;
      pt.alive = true;
      pt.life = pt.maxLife = 1.6 + Math.random() * 1.2;
      pt.p.set(top.x + (Math.random() - 0.5) * 2.4, top.y + Math.random() * 1.2, top.z + (Math.random() - 0.5) * 2.4);
      pt.v.set((Math.random() - 0.5) * 1.2, -(0.4 + Math.random() * 0.8), (Math.random() - 0.5) * 1.2);
      pt.rot.set(Math.random() * Math.PI * 2, Math.random() * Math.PI * 2, Math.random() * Math.PI * 2);
      pt.rv.set((Math.random() - 0.5) * 10, (Math.random() - 0.5) * 10, (Math.random() - 0.5) * 10);
      pt.phase = Math.random() * Math.PI * 2;
      _c.setHex(PALETTE[(Math.random() * PALETTE.length) | 0]);
      ribbonPool.mesh.setColorAt(i, _c);
    }
    ribbonPool.mesh.instanceColor && (ribbonPool.mesh.instanceColor.needsUpdate = true);
    vibrate([0, 30, 40, 30, 40, 60]);        // 爆 = 重震（一段节奏明显的 pattern）
  }

  /* —— 每帧推进 —— */

  function updatePool(pool, dt, isRibbon) {
    const mesh = pool.mesh, parts = pool.parts;
    let count = 0;
    for (let i = 0; i < parts.length; i++) {
      const pt = parts[i];
      if (!pt.alive) continue;
      pt.life -= dt;
      if (pt.life <= 0) { pt.alive = false; continue; }
      pt.v.addScaledVector(gravity, dt);
      pt.v.multiplyScalar(isRibbon ? 0.985 : 0.965);
      if (isRibbon) {   // 彩带左右飘
        pt.v.x += Math.sin(time * 5 + pt.phase) * dt * 1.4;
        pt.v.z += Math.cos(time * 4 + pt.phase) * dt * 0.9;
      }
      pt.p.addScaledVector(pt.v, dt);
      pt.rot.x += pt.rv.x * dt; pt.rot.y += pt.rv.y * dt; pt.rot.z += pt.rv.z * dt;
      const k = Math.min(1, pt.life / pt.maxLife);          // 生命末期缩小消失
      const size = (isRibbon ? 1 : pt.size) * (0.35 + 0.65 * k);
      _e.copy(pt.rot); _q.setFromEuler(_e); _s.set(size, size, size);
      _m.compose(pt.p, _q, _s);
      mesh.setMatrixAt(count, _m);
      count++;
    }
    mesh.count = count;
    if (count > 0) mesh.instanceMatrix.needsUpdate = true;
  }

  function update(dt) {
    if (!_enabled) return;
    time += dt;
    if (celebrateCooldown > 0) celebrateCooldown -= dt;
    updatePool(starPool, dt, false);
    updatePool(heartPool, dt, false);
    updatePool(ribbonPool, dt, true);
    for (const r of ripplePool) {
      if (!r.alive) continue;
      r.t += dt;
      const x = r.t / r.dur;
      if (x >= 1) { r.alive = false; r.mesh.visible = false; continue; }
      const s = 0.15 + r.maxScale * (x < 0.35 ? x / 0.35 : 1) * (0.9 + 0.25 * Math.sin(x * Math.PI)); // 先快后慢地胀开
      r.mesh.scale.setScalar(s);
      r.mesh.material.opacity = 0.85 * (1 - x) * (1 - x);
    }
  }

  const _up2 = new THREE.Vector3(0, 1, 0);

  /* —— 对外 API —— */

  function onSquish(strength = 0.5, point = null, normal = null) {
    if (!_enabled) return;
    burst(strength, point, normal);
    if (celebrateCooldown <= 0) {
      celebrateCount++;
      if (celebrateCount >= 10) celebrate(point);   // 连续捏满 10 下 → 彩带
    }
  }

  function onRelease(strength = 0.5, point = null) {
    if (!_enabled) return;
    lastReleaseStrength = strength;
    ripple(strength, point);
    celebrateCount = 0;          // 中途松手视为“断连”，重新计数
    vibrate(strength > 0.65 ? [8, 16, 10] : Math.round(4 + 7 * Math.min(1, strength)));   // 松手回弹：压得越深，震得越明显
  }

  // 按压持续加深时的细小应变星屑：由求解器真实 pressPeak 驱动，按得越深/越久越密集（上游限频）
  function onStrain(strength = 0.5, point = null) {
    if (!_enabled || !point) return;
    strainCount++;
    const s = Math.min(1, strength);
    const count = 1 + Math.round(3 * s);
    for (let i = 0; i < count; i++)
      spawnParticle(i % 2 === 0 ? starPool : heartPool, point, _up2, s * 0.42, 0.055 + 0.05 * s);
    starPool.mesh.instanceColor && (starPool.mesh.instanceColor.needsUpdate = true);
    heartPool.mesh.instanceColor && (heartPool.mesh.instanceColor.needsUpdate = true);
    if (strainCount % 5 === 0) vibrate(Math.round(2 + 4 * s));   // 很轻的脉冲，不盖过按下那一下
  }

  function reset() {
    lastReleaseStrength = strainCount = celebrateCount = celebrateCooldown = 0;
    for (const pool of [starPool, heartPool, ribbonPool]) {
      for (const pt of pool.parts) pt.alive = false;
      pool.mesh.count = 0;
    }
    for (const r of ripplePool) { r.alive = false; r.mesh.visible = false; }
  }

  function setEnabled(on) {
    _enabled = !!on;
    if (!_enabled) reset();
  }

  /* —— 页面可见性：后台停模拟、回前台重置节奏 —— */

  function onVisibility() {
    if (document.hidden) {
      celebrateCooldown = 1.2;       // 回前台时先静默一会儿，避免“回来就炸彩带”
    } else {
      celebrateCount = 0;
    }
  }
  document.addEventListener('visibilitychange', onVisibility);

  function dispose() {
    document.removeEventListener('visibilitychange', onVisibility);
    for (const pool of [starPool, heartPool, ribbonPool]) {
      scene.remove(pool.mesh);
      pool.mesh.geometry.dispose(); pool.mesh.material.dispose();
    }
    for (const r of ripplePool) { scene.remove(r.mesh); r.mesh.material.dispose(); }
    ripplePool[0].mesh.geometry.dispose();
  }

  return {
    onSquish, onRelease, onStrain, celebrate,
    setEnabled, update, reset, dispose,
    get enabled() { return _enabled; },
    get celebrateCount() { return celebrateCount; },
    get stats() { return { particles: starPool.mesh.count + heartPool.mesh.count, ribbons: ribbonPool.mesh.count, rings: ripplePool.filter(x => x.alive).length, lastReleaseStrength, strains: strainCount }; },
  };
}

export default initFx;
