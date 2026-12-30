/* ───────────────────────── nienieBoom · 软体物理内核 ─────────────────────────
   从基线 game/index.html（online-squishy-model, MIT）抽取的软体求解器：
   表面质点 + 形状匹配 + 体积守恒 + 邻边耦合 + 可选塑性，手指为胶囊碰撞体。
   与基线保持同参数同轨迹（逻辑逐行对应 index.html:289-560 与 1093-1130）。
   不依赖 three.js，可在 node 下直接跑基准（test/feel-bench.mjs）。            */

/* ── 手感预设：全部用“弹簧常数”表达，与帧率无关 ──
   基线三只（参数原样保留） */
export const FEELS = {
  bouncy: { kShape: 600, damp: 15,  vol: 1.0,   spread: 0.24 },  // Q弹硅胶：回弹快、略带抖动、体积守恒会鼓包
  slow:   { kShape: 36,  damp: 250, vol: 0.003, spread: 0.21, recovery: 1.28, gravity: 0.6 },  // 奶油感：软糯、回弹很慢，坑会留一会儿
  water:  { kShape: 110, damp: 2.5, vol: 1.0,   spread: 0.50 },  // 水感：像灌了水的球，软塌、一按别处就鼓、松手晃好几下

  /* ── 新增手感（feel-physics） ── */
  memory: { kShape: 16,  damp: 150, vol: 0.06,  spread: 0.26, recovery: 0.82, gravity: 0.45 },  // 记忆棉慢回弹：按下去几乎没有反推力，松手后逐渐鼓回，3~4 秒才完全复原，不留坑但“拖泥带水”
  mochi:  { kShape: 240, damp: 30,  vol: 0.55,  spread: 0.42 },  // 麻薯：先软后韧——浅按像奶油，按深了一股嚼劲顶回来，回弹有两下小幅哆嗦，表面波纹范围大
  balloon:{ kShape: 950, damp: 5,   vol: 1.0,   spread: 0.12, gravity: 3 },  // 气球皮薄脆：膜张力极高、极轻，一按整个球猛地绷紧、别处立刻鼓包，松手“啪”地瞬间回弹还带高频微颤
};

// 松手后泡棉由黏弹松弛主导。按时间精确衰减到已经坐稳的初始外形，
// 防止低帧率下积分步长被截断，以及空闲时柔软材料不断受重力压扁。
export function recoverFoam(pos, prev, vel, home, rate, seconds) {
  const decay = Math.exp(-rate * seconds);
  let speed2 = 0;
  for (let i = 0; i < pos.length; i++) {
    const offset = (pos[i] - home[i]) * decay;
    prev[i] = pos[i];
    pos[i] = home[i] + offset;
    vel[i] = -rate * offset;
    speed2 += vel[i] * vel[i];
  }
  return Math.sqrt(3 * speed2 / pos.length);
}

/* ── 手势（工具）参数 ── */
export const TOOLS = {
  // rate = 按下去的速度（越小阻力感越强）；grip = 指尖对表皮的抓力（1 = 捏住后能拎着肉拉扯）
  poke:  { r: 0.17, maxDepth: 0.95, floor: 0.08, rate: 9,   grip: 0 },   // 单指，垂直于表面戳进去
  pinch: { r: 0.18, maxDepth: 1.00, floor: 0.06, rate: 4.5, grip: 1,     // 同一只手的两根手指呈 ∧ 形夹住一块肉
           spread: 0.66, sink: 0.52, hand: 1.9 },
  palm:  { r: 1.75, keep: 0.45, floor: 0, rate: 1.8, grip: 0, plate: true },   // 平板从上往下压，越压越吃力
};

const SUBSTEPS = 6, GRAVITY = 6, K_ANCHOR = 150, FINGER_SPEED = 9;

/* ── 建模：二十面球细分 ── */
export function icosphere(level) {
  const t = (1 + Math.sqrt(5)) / 2;
  let v = [-1,t,0, 1,t,0, -1,-t,0, 1,-t,0, 0,-1,t, 0,1,t, 0,-1,-t, 0,1,-t, t,0,-1, t,0,1, -t,0,-1, -t,0,1];
  let f = [0,11,5, 0,5,1, 0,1,7, 0,7,10, 0,10,11, 1,5,9, 5,11,4, 11,10,2, 10,7,6, 7,1,8,
           3,9,4, 3,4,2, 3,2,6, 3,6,8, 3,8,9, 4,9,5, 2,4,11, 6,2,10, 8,6,7, 9,8,1];
  for (let l = 0; l < level; l++) {
    const cache = new Map(), nf = [];
    const mid = (a, b) => {
      const k = a < b ? a * 1e6 + b : b * 1e6 + a;
      let m = cache.get(k);
      if (m === undefined) {
        m = v.length / 3;
        v.push((v[a*3]+v[b*3])/2, (v[a*3+1]+v[b*3+1])/2, (v[a*3+2]+v[b*3+2])/2);
        cache.set(k, m);
      }
      return m;
    };
    for (let i = 0; i < f.length; i += 3) {
      const a = f[i], b = f[i+1], c = f[i+2], ab = mid(a,b), bc = mid(b,c), ca = mid(c,a);
      nf.push(a,ab,ca, b,bc,ab, c,ca,bc, ab,bc,ca);
    }
    f = nf;
  }
  for (let i = 0; i < v.length; i += 3) {
    const l = Math.hypot(v[i], v[i+1], v[i+2]); v[i] /= l; v[i+1] /= l; v[i+2] /= l;
  }
  return { dirs: new Float32Array(v), tris: new Uint32Array(f) };
}

function sphereShape(x, y, z) { return [x, y, z]; }

/* 三维小工具（避免引入 three） */
const V = {
  sub: (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }),
  len: a => Math.hypot(a.x, a.y, a.z),
  norm(a) { const l = Math.hypot(a.x, a.y, a.z) || 1; return { x: a.x / l, y: a.y / l, z: a.z / l }; },
};

/* ───────────────────────── 软体工厂 ───────────────────────── */
export function createSquishy(opts = {}) {
  const level = opts.level ?? 4;                    // 移动端（coarse pointer）用 4 级，桌面可传 5
  const { dirs, tris } = icosphere(level);
  const N = dirs.length / 3, T = tris.length / 3;
  const pos = new Float32Array(N * 3), prev = new Float32Array(N * 3), vel = new Float32Array(N * 3);
  const home = new Float32Array(N * 3), restN = new Float32Array(N * 3);
  let restShape = null, restMinY = 0, restCY = 0;
  const q0 = new Float32Array(N * 3);
  const q = new Float32Array(N * 3), grad = new Float32Array(N * 3), nrm = new Float32Array(N * 3), press = new Float32Array(N);

  // 边表
  const edges = (() => {
    const set = new Set(), out = [];
    const add = (a, b) => { const k = a < b ? a * 1e6 + b : b * 1e6 + a; if (!set.has(k)) { set.add(k); out.push(a, b); } };
    for (let i = 0; i < tris.length; i += 3) { add(tris[i], tris[i+1]); add(tris[i+1], tris[i+2]); add(tris[i+2], tris[i]); }
    return new Uint32Array(out);
  })();
  const E = edges.length / 2;
  let meanEdge = 1;

  let feel = FEELS[opts.feel || 'bouncy'];
  let activity = 0, V0 = 0, volScale = 1;

  function setRest(shape) {          // 把静止形状换成某个捏捏的外形
    let minY = Infinity;
    for (let i = 0; i < N; i++) {
      const p = shape(dirs[i*3], dirs[i*3+1], dirs[i*3+2]);
      pos[i*3] = p[0]; pos[i*3+1] = p[1]; pos[i*3+2] = p[2];
      if (p[1] < minY) minY = p[1];
    }
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < N; i++) { pos[i*3+1] -= minY; cx += pos[i*3]; cy += pos[i*3+1]; cz += pos[i*3+2]; }
    cx /= N; cy /= N; cz /= N;
    for (let i = 0; i < N; i++) { q[i*3] = pos[i*3]-cx; q[i*3+1] = pos[i*3+1]-cy; q[i*3+2] = pos[i*3+2]-cz; }
    prev.set(pos); vel.fill(0); q0.set(q);
    meanEdge = 0;
    for (let e = 0; e < E; e++) {
      const i = edges[e*2]*3, j = edges[e*2+1]*3;
      meanEdge += Math.hypot(q[i]-q[j], q[i+1]-q[j+1], q[i+2]-q[j+2]);
    }
    meanEdge /= E;
    V0 = volumeAndGrad();
    home.set(pos); restShape = shape; restMinY = minY; restCY = cy;
    for (let i = 0; i < N * 3; i += 3) { const l = 1 / (Math.hypot(grad[i], grad[i+1], grad[i+2]) || 1); restN[i] = grad[i] * l; restN[i+1] = grad[i+1] * l; restN[i+2] = grad[i+2] * l; }
  }

  function volumeAndGrad() {
    grad.fill(0);
    let V = 0;
    for (let t = 0; t < T; t++) {
      const a = tris[t*3]*3, b = tris[t*3+1]*3, c = tris[t*3+2]*3;
      const ax = pos[a], ay = pos[a+1], az = pos[a+2];
      const bx = pos[b], by = pos[b+1], bz = pos[b+2];
      const cx = pos[c], cy = pos[c+1], cz = pos[c+2];
      const bcx = by*cz - bz*cy, bcy = bz*cx - bx*cz, bcz = bx*cy - by*cx;
      grad[a] += bcx; grad[a+1] += bcy; grad[a+2] += bcz;
      grad[b] += cy*az - cz*ay; grad[b+1] += cz*ax - cx*az; grad[b+2] += cx*ay - cy*ax;
      grad[c] += ay*bz - az*by; grad[c+1] += az*bx - ax*bz; grad[c+2] += ax*by - ay*bx;
      V += ax*bcx + ay*bcy + az*bcz;
    }
    return V;
  }

  /* ── 手指管理（胶囊碰撞体，纯数据，无 three 对象） ── */
  const fingers = [];   // { c:{x,y,z}, target:{x,y,z}, r, ax..az, ... }
  const touches = new Map();     // pointerId → { t0, anchor, home, reach, list, fixed }

  function makeFinger(touch, off, axis, cfg, maxDepth, pinch) {
    const f = { touch, off, r: cfg.r, floor: cfg.floor, plate: !!cfg.plate, depth: 0, maxDepth,
                rate: cfg.rate, grip: cfg.grip, held: null, pinch: pinch || null, bx: 0, by: 1, bz: 0, cfg,
                ax: axis.x, ay: axis.y, az: axis.z,
                c: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: 0 } };
    aim(f); f.c.x = f.target.x; f.c.y = f.target.y; f.c.z = f.target.z; aim(f);
    fingers.push(f); touch.list.push(f);
    return f;
  }

  function aim(f) {
    if (f.pinch) {
      // 先往肉里按（sink），同时两指尖向中间合拢；指身始终指向上方的“手”
      const { sg, s, n } = f.pinch, a = f.touch.anchor, c = f.cfg;
      const lat = sg * (c.spread - (c.spread - f.r - 0.035) * f.depth);
      const up = f.r - c.sink * Math.min(1, f.depth * 2.2);
      f.target.x = a.x + s.x * lat + n.x * up; f.target.y = a.y + s.y * lat + n.y * up; f.target.z = a.z + s.z * lat + n.z * up;
      if (f.target.y < f.r + f.floor) f.target.y = f.r + f.floor;
      const b = V.norm({ x: a.x + n.x * c.hand - f.c.x, y: a.y + n.y * c.hand - f.c.y, z: a.z + n.z * c.hand - f.c.z });
      f.bx = b.x; f.by = b.y; f.bz = b.z;
      return;
    }
    const t = f.touch, back = f.plate ? 0 : f.r, d = f.depth - back;
    f.target.x = t.anchor.x + f.off.x + f.ax * d;
    f.target.y = t.anchor.y + f.off.y + f.ay * d;
    f.target.z = t.anchor.z + f.off.z + f.az * d;
    if (f.plate) return;          // 平板的行程在按下时已经算好，不需要再限制高度
    const minY = f.r + f.floor;
    if (f.target.y < minY) f.target.y = minY;
  }

  /* ── 指针接入 ──
     applyPointer({ type:'down'|'move'|'up', pointerId,
                    origin:{x,y,z}, dir:{x,y,z},          // 射线（世界系）
                    screenUp?:{x,y,z} })                  // 捏手势用：屏幕“上”方向（相机 Y 列）；缺省用世界 Y
     down 时若没打中软体返回 false（调用方据此决定是否禁用相机旋转） */
  let toolName = 'poke';
  let toolScale = 1, pressK = 1;    // 小一号 / 更硬的捏捏：工具参数跟着缩

  function applyPointer(st) {
    if (st.type === 'down') {
      const hit = raycast(st.origin, st.dir);
      if (!hit) return false;
      let cfg = TOOLS[toolName];
      if (pressK !== 1) cfg = { ...cfg, rate: cfg.rate * pressK };      // 硬一点的捏捏：手指按进去更慢、更吃力
      if (toolScale !== 1) { cfg = { ...cfg }; for (const k of ['r', 'maxDepth', 'floor', 'spread', 'sink', 'hand']) if (cfg[k]) cfg[k] *= toolScale; }      // 小一号的捏捏：手指也跟着小一号
      const touch = { t0: hit.distance, anchor: { ...hit.point }, home: { ...hit.point }, reach: cfg.grip ? 0.9 : 99, list: [] };
      touches.set(st.pointerId, touch);
      const zero = { x: 0, y: 0, z: 0 };
      if (toolName === 'poke') {
        const n = hit.normal;
        makeFinger(touch, zero, { x: -n.x, y: -n.y, z: -n.z }, cfg, cfg.maxDepth);
      } else if (toolName === 'pinch') {
        const n = hit.normal;
        let s = st.screenUp || { x: 0, y: 1, z: 0 };      // 两指在屏幕上一上一下
        const sn = s.x*n.x + s.y*n.y + s.z*n.z;           // 去掉法线分量：s 始终贴着切平面
        s = V.sub(s, { x: n.x * sn, y: n.y * sn, z: n.z * sn });
        if (V.len(s) < 0.1) {      // 屏幕“上”几乎与法线平行：改用世界 X
          const wx = { x: 1, y: 0, z: 0 };
          const d = wx.x*n.x + wx.y*n.y + wx.z*n.z;
          s = V.sub(wx, { x: n.x * d, y: n.y * d, z: n.z * d });
        }
        s = V.norm(s);
        for (const sg of [1, -1]) makeFinger(touch, zero, { x: -s.x*sg, y: -s.y*sg, z: -s.z*sg }, cfg, cfg.maxDepth, { sg, s, n });
        touch.fixed = true;                    // 捏：只算“按下去、拿起来”这一下，按住时拖动不带着肉走
      } else {
        // 压：平板贴在按下的位置，朝着“按下点 → 底部中心”的方向压过去
        let mx = 0, mz = 0;
        for (let i = 0; i < N * 3; i += 3) { mx += pos[i]; mz += pos[i+2]; }
        const axis = V.norm({ x: mx / N - hit.point.x, y: 0, z: mz / N - hit.point.z });
        const dist = V.len({ x: mx / N - hit.point.x, y: 0, z: mz / N - hit.point.z });   // 按下点到底部中心的距离
        let lo = Infinity;                     // 沿压的方向最靠外的那个点：平板从那里开始接触
        for (let i = 0; i < N * 3; i += 3) { const d = pos[i]*axis.x + pos[i+1]*axis.y + pos[i+2]*axis.z; if (d < lo) lo = d; }
        const back = lo - (hit.point.x*axis.x + hit.point.y*axis.y + hit.point.z*axis.z);   // ≤ 0
        const travel = (dist - back) * (1 - cfg.keep);     // 最多压掉这么多，剩下 keep 比例的厚度
        touch.fixed = true;                    // 平板按下后不跟随拖动，避免被拖过头把捏捏压穿
        makeFinger(touch, { x: axis.x*back, y: axis.y*back, z: axis.z*back }, axis, cfg, travel);
      }
      return true;
    }
    if (st.type === 'move') {
      const touch = touches.get(st.pointerId);
      if (!touch || touch.fixed) return true;
      // 拖动时锚点跟着指针在同一深度上移动，手指方向保持不变
      touch.anchor.x = st.origin.x + st.dir.x * touch.t0;
      touch.anchor.y = st.origin.y + st.dir.y * touch.t0;
      touch.anchor.z = st.origin.z + st.dir.z * touch.t0;
      const pull = V.len(V.sub(touch.anchor, touch.home));        // 捏着拉扯时限制最远距离，免得拉成面条
      if (pull > touch.reach) {
        const k = 1 - touch.reach / pull;
        touch.anchor.x += (touch.home.x - touch.anchor.x) * k;
        touch.anchor.y += (touch.home.y - touch.anchor.y) * k;
        touch.anchor.z += (touch.home.z - touch.anchor.z) * k;
      }
      return true;
    }
    // up / cancel
    const touch = touches.get(st.pointerId);
    if (!touch) return true;
    for (const f of touch.list) fingers.splice(fingers.indexOf(f), 1);
    touches.delete(st.pointerId);
    return true;
  }

  /* ── 射线求交：射线 vs 当前形变表面（Möller–Trumbore） ── */
  function raycast(origin, dir) {
    let best = null;
    const maxD = opts.rayDist ?? 100;
    for (let t = 0; t < T; t++) {
      const a = tris[t*3]*3, b = tris[t*3+1]*3, c = tris[t*3+2]*3;
      const e1x = pos[b]-pos[a], e1y = pos[b+1]-pos[a+1], e1z = pos[b+2]-pos[a+2];
      const e2x = pos[c]-pos[a], e2y = pos[c+1]-pos[a+1], e2z = pos[c+2]-pos[a+2];
      const px = dir.y*e2z - dir.z*e2y, py = dir.z*e2x - dir.x*e2z, pz = dir.x*e2y - dir.y*e2x;
      const det = e1x*px + e1y*py + e1z*pz;
      if (det > -1e-9 && det < 1e-9) continue;
      const inv = 1 / det;
      const tx = origin.x-pos[a], ty = origin.y-pos[a+1], tz = origin.z-pos[a+2];
      const u = (tx*px + ty*py + tz*pz) * inv;
      if (u < 0 || u > 1) continue;
      const qx = ty*e1z - tz*e1y, qy = tz*e1x - tx*e1z, qz = tx*e1y - ty*e1x;
      const v = (dir.x*qx + dir.y*qy + dir.z*qz) * inv;
      if (v < 0 || u + v > 1) continue;
      const d = (e2x*qx + e2y*qy + e2z*qz) * inv;
      if (d < 0 || d > maxD || (best && d >= best.distance)) continue;
      // 法线 = 面法线（外向，与体积梯度同向）
      let nx = e1y*e2z - e1z*e2y, ny = e1z*e2x - e1x*e2z, nz = e1x*e2y - e1y*e2x;
      const nl = Math.hypot(nx, ny, nz) || 1;
      if (det > 0) { nx = -nx; ny = -ny; nz = -nz; }      // 射线从背面来，法线翻到迎着射线的一侧
      nx /= nl; ny /= nl; nz /= nl;
      best = { distance: d, point: { x: origin.x + dir.x*d, y: origin.y + dir.y*d, z: origin.z + dir.z*d },
               normal: { x: nx, y: ny, z: nz }, index: t };
    }
    return best;
  }

  /* ── 物理子步（与基线 substep 逐行对应） ── */
  function substep(h) {
    const h2 = h * h, n3 = N * 3;

    // 手指以限速靠近目标，防止穿透表面
    for (const f of fingers) {
      const dx = f.target.x - f.c.x, dy = f.target.y - f.c.y, dz = f.target.z - f.c.z;
      const d = Math.hypot(dx, dy, dz), m = FINGER_SPEED * h;
      const s = d > m ? m / d : 1;
      f.c.x += dx * s; f.c.y += dy * s; f.c.z += dz * s;
    }

    // 1) 积分
    let cx = 0, cy = 0, cz = 0;
    const gh = (feel.gravity ?? GRAVITY) * h;
    for (let i = 0; i < n3; i += 3) {
      vel[i+1] -= gh;
      prev[i] = pos[i]; prev[i+1] = pos[i+1]; prev[i+2] = pos[i+2];
      pos[i] += vel[i] * h; pos[i+1] += vel[i+1] * h; pos[i+2] += vel[i+2] * h;
      cx += pos[i]; cy += pos[i+1]; cz += pos[i+2];
    }
    cx /= N; cy /= N; cz /= N;

    // 2) 形状匹配 + 把整体轻轻拉回托盘中心
    if (feel.fixed) { cx = 0; cy = restCY; cz = 0; }   // 黏土坐在原地
    const a = Math.min(1, feel.kShape * h2), an = (feel.anchor ?? K_ANCHOR) * h2;
    const ax = -cx * an, az = -cz * an;
    for (let i = 0; i < n3; i += 3) {
      pos[i]   += a * (cx + q[i]   - pos[i])   + ax;
      pos[i+1] += a * (cy + q[i+1] - pos[i+1]);
      pos[i+2] += a * (cz + q[i+2] - pos[i+2]) + az;
    }

    // 3) 邻边耦合：让相邻粒子的相对位移趋于一致
    const sp = feel.spread / meanEdge, ke = feel.kShape * sp * sp;
    const s = 1 / (2 + 1 / (ke * h2));
    for (let e = 0; e < E; e++) {
      const i = edges[e*2]*3, j = edges[e*2+1]*3;
      const ex = (pos[i]   - pos[j]   - q[i]   + q[j])   * s;
      const ey = (pos[i+1] - pos[j+1] - q[i+1] + q[j+1]) * s;
      const ez = (pos[i+2] - pos[j+2] - q[i+2] + q[j+2]) * s;
      pos[i] -= ex; pos[i+1] -= ey; pos[i+2] -= ez;
      pos[j] += ex; pos[j+1] += ey; pos[j+2] += ez;
    }

    // 4) 体积守恒
    const V = volumeAndGrad();
    let g2 = 0;
    for (let i = 0; i < n3; i++) g2 += grad[i] * grad[i];
    if (feel.plastic) {
      // 黏土沿法线均匀鼓出（按面片分配会让局部越鼓越大）
      let gs = 0;
      for (let i = 0; i < n3; i += 3) gs += Math.sqrt(grad[i]*grad[i] + grad[i+1]*grad[i+1] + grad[i+2]*grad[i+2]);
      const lamU = Math.max(-0.004, Math.min(0.004, -feel.vol * (V - V0 * volScale) / (gs + 1e-9)));
      for (let i = 0; i < n3; i += 3) {
        const l = lamU / (Math.sqrt(grad[i]*grad[i] + grad[i+1]*grad[i+1] + grad[i+2]*grad[i+2]) || 1);
        pos[i] += grad[i] * l; pos[i+1] += grad[i+1] * l; pos[i+2] += grad[i+2] * l;
      }
    } else {
      const lam = -feel.vol * (V - V0 * volScale) / (g2 + 1e-9);
      for (let i = 0; i < n3; i++) pos[i] += lam * grad[i];
    }

    // 5) 碰撞：手指球 + 桌面（带粘滞摩擦）
    const nf = fingers.length, gf = feel.slip ? 1 : 0.3;       // 黏土在桌面上不粘
    for (let i = 0; i < n3; i += 3) {
      for (let k = 0; k < nf; k++) {
        // 手指是“胶囊”：球形指尖 + 向后无限延伸的指身
        const f = fingers[k], c = f.c, r = f.r;
        const dx = pos[i] - c.x, dy = pos[i+1] - c.y, dz = pos[i+2] - c.z;
        const along = dx * f.ax + dy * f.ay + dz * f.az;
        const px = dx - along * f.ax, py = dy - along * f.ay, pz = dz - along * f.az;
        const rho2 = px*px + py*py + pz*pz;
        if (f.pinch) {
          // 捏的手指：指身朝手掌方向 b，粒子沿“合拢方向” u 被指腹推出去
          const tb = dx * f.bx + dy * f.by + dz * f.bz;
          const qx = dx - tb * f.bx, qy = dy - tb * f.by, qz = dz - tb * f.bz;
          const r2 = r * r, d2 = dx*dx + dy*dy + dz*dz;
          if (tb >= 0 ? qx*qx + qy*qy + qz*qz >= r2 : d2 >= r2) continue;
          const ub = f.ax * f.bx + f.ay * f.by + f.az * f.bz;
          const vx = f.ax - ub * f.bx, vy = f.ay - ub * f.by, vz = f.az - ub * f.bz;
          const A = vx*vx + vy*vy + vz*vz, B = qx*vx + qy*vy + qz*vz, C = qx*qx + qy*qy + qz*qz - r2;
          let t = -1;
          if (A > 1e-8 && C < 0) { const tc = (-B + Math.sqrt(B*B - A*C)) / A; if (tb + tc * ub >= 0) t = tc; }
          if (t < 0) { const du = along, disc = du*du - (d2 - r2); t = disc > 0 ? -du + Math.sqrt(disc) : 0; }
          pos[i] += t * f.ax; pos[i+1] += t * f.ay; pos[i+2] += t * f.az;
          continue;
        }
        if (f.plate) {            // 平板：板面背后的粒子全部被推到板面上
          if (along < 0) { pos[i] -= along * f.ax; pos[i+1] -= along * f.ay; pos[i+2] -= along * f.az; }
          continue;
        }
        if (rho2 >= r * r) continue;
        const fwd = Math.sqrt(r * r - rho2) - along;
        if (fwd <= 0) continue;
        const rho = Math.sqrt(rho2);
        if (along >= 0 || fwd <= r - rho || rho < 1e-6) {
          pos[i] += fwd * f.ax; pos[i+1] += fwd * f.ay; pos[i+2] += fwd * f.az;
        } else {
          const m = (r - rho) / rho;
          pos[i] += px * m; pos[i+1] += py * m; pos[i+2] += pz * m;
        }
      }
      if (pos[i+1] < 0) {
        pos[i+1] = 0;
        pos[i]   = prev[i]   + (pos[i]   - prev[i])   * gf;
        pos[i+2] = prev[i+2] + (pos[i+2] - prev[i+2]) * gf;
      }
    }

    // 5.5) 抓握：捏紧后贴在指尖上的表皮跟着手指走（可以拎起来拉扯）
    for (let k = 0; k < nf; k++) {
      const f = fingers[k];
      if (!f.grip) continue;
      const c = f.c;
      if (!f.held && f.depth > f.maxDepth * 0.85) {
        const idx = [], off = [], rr = f.r * f.r * 0.8;
        for (let i = 0; i < n3; i += 3) {
          const dx = pos[i] - c.x, dy = pos[i+1] - c.y, dz = pos[i+2] - c.z;
          const along = dx * f.ax + dy * f.ay + dz * f.az;
          if (along < -0.02 || along > f.r + 0.06) continue;
          const px = dx - along * f.ax, py = dy - along * f.ay, pz = dz - along * f.az;
          if (px*px + py*py + pz*pz < rr) { idx.push(i); off.push(dx, dy, dz); }
        }
        f.held = { idx, off };
      }
      if (f.held) {
        const { idx, off } = f.held;
        for (let j = 0; j < idx.length; j++) {
          const i = idx[j];
          pos[i] = c.x + off[j*3]; pos[i+1] = Math.max(0, c.y + off[j*3+1]); pos[i+2] = c.z + off[j*3+2];
        }
      }
    }

    // 6) 速度 + 阻尼（相对质心，整体运动不受影响）
    let vx = 0, vy = 0, vz = 0;
    const ih = 1 / h;
    for (let i = 0; i < n3; i += 3) {
      vel[i] = (pos[i] - prev[i]) * ih; vel[i+1] = (pos[i+1] - prev[i+1]) * ih; vel[i+2] = (pos[i+2] - prev[i+2]) * ih;
      vx += vel[i]; vy += vel[i+1]; vz += vel[i+2];
    }
    vx /= N; vy /= N; vz /= N;
    const kd = Math.exp(-feel.damp * h), kg = Math.exp(-1.5 * h);
    let act = 0;
    for (let i = 0; i < n3; i += 3) {
      const rx = (vel[i] - vx) * kd, ry = (vel[i+1] - vy) * kd, rz = (vel[i+2] - vz) * kd;
      vel[i] = (vx + rx) * kg; vel[i+1] = (vy + ry) * kg; vel[i+2] = (vz + rz) * kg;
      act += rx*rx + ry*ry + rz*rz;
    }
    activity = Math.sqrt(act / N);

    // 7) 塑性（黏土）：超出屈服量的形变并入静止形状，并有 cap 限制离原形最多 0.6
    if (feel.plastic) {
      let mx = 0, my = 0, mz = 0;
      for (let i = 0; i < n3; i += 3) { mx += pos[i]; my += pos[i+1]; mz += pos[i+2]; }
      mx /= N; my /= N; mz /= N;
      if (feel.fixed) { mx = 0; my = restCY; mz = 0; }
      const kp = 1 - Math.exp(-feel.plastic * h), yl = feel.yield, cap = feel.cap || 0.6;
      for (let i = 0; i < n3; i += 3) {
        const dx = pos[i] - mx - q[i], dy = pos[i+1] - my - q[i+1], dz = pos[i+2] - mz - q[i+2];
        const d = Math.sqrt(dx*dx + dy*dy + dz*dz);
        if (d > yl) { const m = kp * (1 - yl / d); q[i] += dx * m; q[i+1] += dy * m; q[i+2] += dz * m; }
        const ex = q[i] - q0[i], ey = q[i+1] - q0[i+1], ez = q[i+2] - q0[i+2], e = Math.sqrt(ex*ex + ey*ey + ez*ez);
        if (e > cap) { const m = cap / e; q[i] = q0[i] + ex * m; q[i+1] = q0[i+1] + ey * m; q[i+2] = q0[i+2] + ez * m; }
      }
    }
  }

  /* ── 法线 + 按压程度（对应基线 syncMesh 的纯计算部分，供渲染层每帧调用） ── */
  function syncBuffers() {
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < N * 3; i += 3) { cx += pos[i]; cy += pos[i+1]; cz += pos[i+2]; }
    cx /= N; cy /= N; cz /= N;
    for (let i = 0, k = 0; i < N * 3; i += 3, k++) {       // 体积梯度 = 面积加权法线，直接复用
      const l = 1 / (Math.hypot(grad[i], grad[i+1], grad[i+2]) || 1);
      nrm[i] = grad[i] * l; nrm[i+1] = grad[i+1] * l; nrm[i+2] = grad[i+2] * l;
      // 沿法线向内的位移量 → 着色器里的“按压程度”
      const inward = (cx + q[i] - pos[i]) * nrm[i] + (cy + q[i+1] - pos[i+1]) * nrm[i+1] + (cz + q[i+2] - pos[i+2]) * nrm[i+2];
      press[k] = inward > 0 ? Math.min(1, inward * 2.2) : 0;
    }
  }

  /* ── 帧推进（对应基线 advance 的软体分支） ── */
  function step(dt) {
    if (dt <= 0) return { deepest: 0 };
    let deepest = 0;
    for (const f of fingers) {          // 按得越久陷得越深
      f.depth += (f.maxDepth - f.depth) * (1 - Math.exp(-f.rate * dt));
      aim(f);
      if (f.depth > deepest) deepest = f.depth;
    }
    if (!fingers.length && feel.recovery && !feel.plastic) {
      activity = recoverFoam(pos, prev, vel, home, feel.recovery, dt);
      volumeAndGrad();
    } else {
      const h = dt / SUBSTEPS;
      for (let s = 0; s < SUBSTEPS; s++) substep(h);
    }
    syncBuffers();
    return { deepest };
  }

  function releaseAll() {
    fingers.length = 0;
    touches.clear();
  }

  setRest(opts.shape || sphereShape);

  return {
    /* 配置 */
    setShape(shape) { releaseAll(); setRest(shape); },
    setFeel(name) { feel = FEELS[name] || name; },     // 传名字或参数对象
    setTool(name, o = {}) { toolName = name; toolScale = o.scale || 1; pressK = o.pressK || 1; },
    setVolScale(v) { volScale = v; },                  // 蜡壳/汽水/蛋黄等子系统写入的体积倍率
    /* 模拟 */
    step,
    applyPointer,
    raycast,
    releaseAll,
    syncBuffers,
    /* 数据引用（渲染层直接喂给 BufferAttribute） */
    pos, prev, vel, q, q0, grad, nrm, press, dirs, tris, edges,
    fingers, touches,
    /* 元信息 */
    N, T, E,
    get activity() { return activity; },
    get V0() { return V0; },
    get meanEdge() { return meanEdge; },
    get restCY() { return restCY; },
    get feel() { return feel; },
    get volScale() { return volScale; },
    volumeAndGrad,
    substep,
  };
}
