// toys.js · 捏捏外形注册表（visual-toys 所有，Lead 负责集成进 index.html）
// 每只捏捏 = {
//   id, title, tagline, hue,            // 首页卡片元信息（见 notes/visual-toys.md）
//   squeezeFeel,                         // 推荐手感：'bouncy' | 'slow' | 'water'（对应基线 FEELS 的键）
//   shape(dirx, diry, dirz) -> [x,y,z],  // 方向 → 静止形状位置（基线同款写法，无外部素材）
//   makeFace(squeezed) -> CanvasTexture, // 被捏脸/正常脸，等距方位投影，1024px（移动端上限）
//   look,                                // MeshPhysicalMaterial 增量参数（clearcoat+sheen，无 transmission，手机不发烫）
//   tint,                                // 按压凹陷的透光色 [r,g,b]
// }
import * as THREE from 'three';

const TEXTURE_SIZE = 1024;                 // 移动端硬性要求：贴图 ≤1024

/* ───────────────────────── 通用小工具 ───────────────────────── */

// 底部压平（像坐在桌面上），与基线 bearShape 同款 ease：t∈[0,1] 为抬高后的高度
function flattenBottom(y, lift) {
  const t = y + lift;
  return -lift + 0.625 * t + 0.375 * Math.sqrt(t * t + 0.015);
}

// 顶面局部鼓包：dir 与中心 d 的夹角 b < w 时，沿方向半径按半球剖面隆起 h
function bump(x, y, z, r, d, w, h) {
  const b = Math.acos(Math.min(1, Math.max(-1, x * d[0] + y * d[1] + z * d[2])));
  if (b >= w) return r;
  return r + h * Math.sqrt(1 - (b / w) ** 2);
}

// 方位角（经度方向）的点状鼓包，圆柱类侧面用：lat 纬度，lon 经度，w 角半径
function bumpLon(x, y, z, r, lat, lon, w, h) {
  const cl = Math.cos(lat);
  return bump(x, y, z, r, [cl * Math.sin(lon), Math.sin(lat), cl * Math.cos(lon)], w, h);
}

// 贴图公共画布工具：等距方位投影（与基线片元着色器一致，正面 +z 在画布中心），无接缝
function faceCanvas() {
  const S = TEXTURE_SIZE, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d'), K = S * 0.5 / Math.PI;      // K = 每弧度像素
  const P = (x, y, z, yShift = 0) => {
    const l3 = Math.hypot(x, y, z); x /= l3; y /= l3; z /= l3;
    const th = Math.acos(z), l = Math.hypot(x, y) || 1;
    return [(0.5 + x / l * th / Math.PI * 0.5) * S,
            (1 - (0.5 + (y + yShift) / l * th / Math.PI * 0.5)) * S];
  };
  const blob = (x, y, r, c0, c1) => {
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, c0); gr.addColorStop(1, c1);
    g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
  };
  return { S, g, K, P, blob, tex: () => {
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    return tex;
  } };
}

const INK = '#4a3228';   // 通用深咖描边/眼睛色，马卡龙配色上的稳重点缀

// 腮红一对：sx=±1，(ex,ey) 为脸坐标，r 为基础半径；被捏时更大更浓
function blush({ g, K, P, blob }, sx, ex, ey, ez, r, yShift = 0) {
  const [x, y] = P(sx * ex, ey, ez, yShift);
  blob(x, y, r * K, `rgba(255,120,150,${r > 0.18 ? .85 : .6})`, 'rgba(255,120,150,0)');
}

// 眼睛一对：被捏时压成 "><" 折线，平时是带双高光的椭圆豆眼
function drawEyes(f, sxArr, ex, ey, ez, rx, ry, squeezed, yShift = 0) {
  const { g, K, P } = f;
  for (const sx of sxArr) {
    const [x, y] = P(sx * ex, ey, ez, yShift);
    if (squeezed) {
      const a = ry * 1.05 * K;
      g.strokeStyle = INK; g.lineWidth = rx * 0.5 * K; g.lineCap = g.lineJoin = 'round';
      g.beginPath(); g.moveTo(x + sx * a, y - a); g.lineTo(x - sx * a * 0.7, y); g.lineTo(x + sx * a, y + a); g.stroke();
    } else {
      g.fillStyle = INK; g.beginPath(); g.ellipse(x, y, rx * K, ry * K, 0, 0, 7); g.fill();
      g.fillStyle = '#fff';
      g.beginPath(); g.arc(x - rx * 0.32 * K, y - ry * 0.42 * K, rx * 0.4 * K, 0, 7); g.fill();
      g.beginPath(); g.arc(x + rx * 0.38 * K, y + ry * 0.36 * K, rx * 0.18 * K, 0, 7); g.fill();
    }
  }
}

// 嘴：被捏时是小椭圆嘟嘴 "o"，平时是双弧线微笑
function drawMouth(f, mx, my, mz, squeezed, yShift = 0, color = '#6b4636') {
  const { g, K, P } = f;
  const [x, y] = P(mx, my, mz, yShift);
  if (squeezed) {
    g.fillStyle = '#d9707e';
    g.beginPath(); g.ellipse(x, y + 0.01 * K, 0.036 * K, 0.046 * K, 0, 0, 7); g.fill();
  } else {
    g.strokeStyle = color; g.lineWidth = 0.02 * K; g.lineCap = 'round';
    for (const sx of [-1, 1]) { g.beginPath(); g.arc(x + sx * 0.04 * K, y - 0.02 * K, 0.04 * K, 0, Math.PI); g.stroke(); }
  }
}

/* ───────────────────────── 基线迁移：小熊 / 蛋糕 / 小猫 ───────────────────────── */
// 与 index.html 300-740 行同款的形状与画法，仅贴图降到 1024 适配移动端。

const CAT_EARS = [[-0.66, 0.75, 0], [0.66, 0.75, 0]].map(e => { const l = Math.hypot(...e); return e.map(x => x / l); });
function catShape(x, y, z) {
  let r = 1;
  for (const e of CAT_EARS) {
    const ex = x - e[0], ey = y - e[1], ez = z - e[2];
    r += 0.5 * Math.max(0, 1 - Math.sqrt(ex * ex + ey * ey + ez * ez * 1.6) / 0.42);
  }
  return [x * r * 1.07, flattenBottom(y * r * 0.84, 0.5), z * r * 0.98];
}

// 圆耳、短手和肚皮都是同一张软体网格的一部分。
function bearShape(x, y, z) {
  let r = 1;
  for (const sx of [-1, 1]) {
    r = bumpLon(x, y, z, r, 0.84, sx * 1.42, 0.32, 0.41);
    r = bumpLon(x, y, z, r, -0.23, sx * 0.92, 0.24, 0.14);
  }
  x *= r * 1.07; y *= r * 0.84; z *= r * 0.98;
  y = flattenBottom(y, 0.5);
  return [x, y, z];
}

function makeBearFace(squeezed) {
  const f = faceCanvas(), { S, g, K, P } = f;
  g.fillStyle = '#efb583'; g.fillRect(0, 0, S, S);
  const oval = (x, y, w, h, color) => {
    g.fillStyle = color; g.beginPath(); g.ellipse(x, y, w * K, h * K, 0, 0, 7); g.fill();
  };
  for (const sx of [-1, 1]) {
    oval(...P(sx * 0.64, 0.74, 0.26), 0.16, 0.16, '#ffa9ad');
    blush(f, sx, 0.48, 0.12, 1, squeezed ? 0.23 : 0.16);
  }
  oval(...P(0, -0.5, 1), 0.48, 0.35, '#ffe3be');
  const [hx, hy] = P(0, -0.38, 1);
  g.save(); g.translate(hx, hy); g.scale(K, K);
  g.beginPath(); g.moveTo(0, 0.12);
  for (const s of [-1, 1]) {
    if (s === 1) g.moveTo(0, 0.12);
    g.bezierCurveTo(s * 0.26, -0.025, s * 0.10, -0.17, 0, -0.06);
  }
  g.fillStyle = '#ee8981'; g.fill();
  g.setLineDash([0.026, 0.018]); g.strokeStyle = '#b26257'; g.lineWidth = 0.012; g.stroke(); g.restore();
  drawEyes(f, [-1, 1], 0.29, 0.31, 1, 0.063, 0.081, squeezed);
  oval(...P(0, 0.14, 1), 0.18, 0.15, '#fff0d5');
  oval(...P(0, 0.19, 1), 0.069, 0.047, INK);
  drawMouth(f, 0, 0.11, 1, squeezed);
  return f.tex();
}

const CAKE = { R: 1.08, H: 0.52, P: 5, cherryW: 0.36, dollopW: 0.21,
  dollops: Array.from({ length: 6 }, (_, k) => {
    const a = (k + 0.5) / 6 * Math.PI * 2, v = [0.7 * Math.sin(a), 0.52, 0.7 * Math.cos(a)], l = Math.hypot(...v);
    return v.map(x => x / l);
  }) };
function cakeBody(x, y, z) {        // 方向 → 圆角圆柱表面的半径
  const rho = Math.hypot(x, z);
  return Math.pow(Math.pow(rho / CAKE.R, CAKE.P) + Math.pow(Math.abs(y) / CAKE.H, CAKE.P), -1 / CAKE.P);
}
function cakeShape(x, y, z) {
  let r = cakeBody(x, y, z);
  if (y > 0) {
    r = bump(x, y, z, r, [0, 1, 0], CAKE.cherryW, 0.3);                 // 樱桃
    for (const d of CAKE.dollops) r = bump(x, y, z, r, d, CAKE.dollopW, 0.2);   // 奶油球
  }
  return [x * r, y * r, z * r];
}

// 蛋糕底色：逐像素反算方向、按部位上色（海绵胚 / 奶油 / 粉奶油球 / 樱桃）
let _cakeBase = null;
function cakeBase() {
  if (_cakeBase) return _cakeBase;
  const S = TEXTURE_SIZE, cv = document.createElement('canvas'); cv.width = cv.height = S;
  const g = cv.getContext('2d'), img = g.createImageData(S, S), px = img.data;
  const SPONGE = [250, 217, 160], CREAM = [255, 249, 240], PINK = [255, 190, 205], CHERRY = [226, 60, 84];
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const sm = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
    const vx = ((i + 0.5) / S - 0.5) * 2, vy = (0.5 - (j + 0.5) / S) * 2, rc = Math.hypot(vx, vy) || 1e-6;
    const th = Math.min(rc, 1) * Math.PI, sn = Math.sin(th);
    const x = sn * vx / rc, y = sn * vy / rc, z = Math.cos(th);
    const r = cakeBody(x, y, z), yN = r * y / CAKE.H;                       // yN：-1 底 … 1 顶
    const phi = Math.atan2(x, z);
    const drip = 0.5 - 0.42 * Math.pow(0.5 + 0.5 * Math.cos(phi * 7 + Math.PI), 2);   // 奶油往下淌的波浪边
    let c = mix(SPONGE, CREAM, sm(drip - 0.03, drip + 0.03, yN));
    if (y > 0) {
      for (const d of CAKE.dollops) {
        const b = Math.acos(Math.min(1, x * d[0] + y * d[1] + z * d[2]));
        c = mix(c, PINK, 1 - sm(CAKE.dollopW + 0.015, CAKE.dollopW + 0.05, b));
      }
      c = mix(c, CHERRY, 1 - sm(CAKE.cherryW + 0.015, CAKE.cherryW + 0.05, Math.acos(Math.min(1, y))));
    }
    const o = (j * S + i) * 4;
    px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; px[o + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return (_cakeBase = cv);
}
function makeCakeFace(squeezed) {
  const f = faceCanvas();
  f.g.imageSmoothingQuality = 'high'; f.g.drawImage(cakeBase(), 0, 0, f.S, f.S);
  blush(f, -1, 0.5, -0.19, 1, squeezed ? 0.2 : 0.15);
  blush(f, 1, 0.5, -0.19, 1, squeezed ? 0.2 : 0.15);
  drawEyes(f, [-1, 1], 0.27, -0.06, 1, 0.062, 0.078, squeezed);
  drawMouth(f, 0, -0.18, 1, squeezed);
  return f.tex();
}
function makeCatFace(squeezed) {
  const f = faceCanvas(), { S, g, K, P } = f;
  g.fillStyle = '#ffeedb'; g.fillRect(0, 0, S, S);
  f.blob(S / 2, S * 0.56, S * 0.3, 'rgba(255,250,244,.9)', 'rgba(255,250,244,0)');   // 肚皮提亮
  for (const sx of [-1, 1]) {
    const [ix, iy] = P(sx * 0.66, 0.75, 0);                                          // 内耳粉三角
    g.save(); g.translate(ix, iy); g.rotate(Math.atan2(iy - S / 2, ix - S / 2));
    g.fillStyle = g.strokeStyle = '#f9a8b8'; g.lineWidth = 0.03 * K; g.lineJoin = 'round';
    g.beginPath(); g.moveTo(-0.09 * K, 0); g.lineTo(-0.27 * K, 0.21 * K); g.lineTo(-0.27 * K, -0.21 * K); g.closePath();
    g.fill(); g.stroke(); g.restore();
    blush(f, sx, 0.52, 0.1, 1, squeezed ? 0.22 : 0.17);
  }
  drawEyes(f, [-1, 1], 0.3, 0.36, 1, 0.07, 0.088, squeezed);
  const [nx, ny] = P(0, 0.2, 1);                                                     // 倒三角鼻
  g.fillStyle = '#ee8fa2'; g.strokeStyle = '#ee8fa2'; g.lineWidth = 0.016 * K; g.lineJoin = 'round';
  g.beginPath(); g.moveTo(nx - 0.042 * K, ny - 0.024 * K); g.lineTo(nx + 0.042 * K, ny - 0.024 * K); g.lineTo(nx, ny + 0.028 * K); g.closePath();
  g.fill(); g.stroke();
  if (squeezed) {
    g.fillStyle = '#d9707e'; g.beginPath(); g.ellipse(nx, ny + 0.115 * K, 0.04 * K, 0.052 * K, 0, 0, 7); g.fill();
  } else {
    g.strokeStyle = '#6b4636'; g.lineWidth = 0.02 * K; g.lineCap = 'round';
    for (const sx of [-1, 1]) { g.beginPath(); g.arc(nx + sx * 0.045 * K, ny + 0.045 * K, 0.045 * K, 0, Math.PI); g.stroke(); }
  }
  return f.tex();
}

/* ───────────────────────── 新捏捏 1：麻薯团子（三色丸子串） ───────────────────────── */
// 以静止方向采样底色。正常脸和受压脸共享同一张底图，避免逐像素调用 fillRect。
let lastBase;
function paintBase(f, key, sample) {
  const { g, S } = f;
  if (lastBase?.key === key) {
    g.putImageData(lastBase.image, 0, 0);
    lastBase = null;
    return;
  }
  const image = g.createImageData(S, S), px = image.data;
  lastBase = { key, image };
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
    const u = (i + 0.5) / S * 2 - 1, v = 1 - (j + 0.5) / S * 2;
    const r = Math.hypot(u, v), th = Math.PI * Math.min(1, r), k = Math.sin(th) / (r || 1);
    const c = sample(k * u, k * v, Math.cos(th)), o = (j * S + i) * 4;
    px[o] = c[0]; px[o+1] = c[1]; px[o+2] = c[2]; px[o+3] = 255;
  }
  g.putImageData(image, 0, 0);
}

function dangoShape(x, y, z) {
  // 从侧面和背面也能看到三颗丸子，接缝处保留连续的软体网格。
  const t = Math.abs(y), seam = Math.exp(-(((t - 0.31) / 0.105) ** 2));
  const r = (0.73 - 0.25 * seam) * Math.sqrt(1 - Math.max(0, (t - 0.62) / 0.38) ** 2);
  const scale = r / (Math.hypot(x, z) || 1);
  const stick = Math.min(1, Math.max(0, (y - 0.988) / 0.005));
  return [x * scale, flattenBottom(y * 1.16, 1.03) + 0.16 * stick, z * scale];
}
function makeDangoFace(squeezed) {
  const f = faceCanvas();
  const mint = [157, 215, 155], milk = [255, 246, 226], sakura = [255, 182, 202];
  paintBase(f, makeDangoFace, (x, y, z) => {
    if (y > 0.987) return [190, 137, 83];
    const c = y < -0.31 ? mint : y < 0.31 ? milk : sakura;
    const shade = 1 - 0.11 * Math.exp(-(((Math.abs(y) - 0.31) / 0.05) ** 2));
    return [c[0] * shade, c[1] * shade, c[2] * shade];
  });
  for (const sx of [-1, 1]) blush(f, sx, 0.5, -0.02, 1, squeezed ? 0.2 : 0.16);   // 腮红挂中间奶白丸
  drawEyes(f, [-1, 1], 0.27, 0.14, 1, 0.06, 0.076, squeezed);
  drawMouth(f, 0, -0.1, 1, squeezed);
  return f.tex();
}

/* ───────────────────────── 新捏捏 2：小鳄梨（半个牛油果） ───────────────────────── */
// 果核和切口共用纬度，避免果核色带与实际鼓包错位。
const PIT_EDGE = 0.84;
function avocadoShape(x, y, z) {
  const r = 0.96 - 0.18 * y;
  const pit = Math.sqrt(Math.max(0, (y - PIT_EDGE) / (1 - PIT_EDGE)));
  return [x * r, flattenBottom(y * 1.12, 0.72) + 0.38 * pit, z * r];
}
function makeAvocadoFace(squeezed) {
  const f = faceCanvas();
  paintBase(f, makeAvocadoFace, (x, y, z) => {
    if (y > PIT_EDGE) return [255, 207 + 32 * y, 143];
    const lip = 0.76 - 0.33 * Math.max(0, z - Math.abs(x) * 1.6);
    if (y > lip) return [198, 226, 123];
    const speck = 8 * Math.sin(73 * x + 17 * y) * Math.sin(83 * y + 27 * z);
    return [65 + 40 * y + speck, 126 + 37 * y + speck, 63 + speck];
  });
  for (const sx of [-1, 1]) blush(f, sx, 0.44, 0.02, 1, squeezed ? 0.19 : 0.145);
  drawEyes(f, [-1, 1], 0.24, 0.2, 1, 0.058, 0.073, squeezed);
  drawMouth(f, 0, -0.06, 1, squeezed);
  return f.tex();
}

/* ───────────────────────── 新捏捏 3：荷包蛋（水煎蛋） ───────────────────────── */
// 蛋黄中心偏向右前方。只在上表面隆起，贴图和顶点用相同的半径。
function yolkDistance(x, z) {
  return Math.hypot(x - 0.105, z - 0.17) / 0.44;
}
function eggShape(x, y, z) {
  const phi = Math.atan2(x, z);
  const wob = 0.12 * Math.sin(phi * 5 + 1.3) + 0.065 * Math.sin(phi * 9 + 0.4);
  const r = 1.18 * (1 + wob * (1 - y * y));
  const yolk = y > 0 ? 0.38 * Math.sqrt(Math.max(0, 1 - yolkDistance(x, z) ** 2)) : 0;
  return [x * r, y * 0.33 + yolk, z * r];
}
function makeEggFace(squeezed) {
  const f = faceCanvas();
  paintBase(f, makeEggFace, (x, y, z) => {
    const d = yolkDistance(x, z);
    if (y > 0 && d < 1) {
      const rim = d ** 5;
      return [255, 191 - 53 * rim, 63 - 36 * rim];
    }
    const toast = Math.sin(x * 61 + y * 10) * Math.sin(z * 72 - x * 5);
    return Math.abs(y) < 0.23 && toast > 0.72 ? [206, 143, 80] : [255, 253, 246];
  });
  // 面部靠近前侧上缘，从游戏斜俯视镜头也能看到。
  for (const sx of [-1, 1]) blush(f, sx, 0.56, 0.34, 1, squeezed ? 0.2 : 0.14);
  drawEyes(f, [-1, 1], 0.27, 0.55, 1, 0.06, 0.092, squeezed);
  drawMouth(f, 0, 0.32, 1, squeezed);
  return f.tex();
}

/* ───────────────────────── 新捏捏 4：汤圆（黑芝麻团子） ───────────────────────── */
// 白糯米圆子底部坐平，额头点一点红，软糯慢回弹
function tangyuanShape(x, y, z) {
  const r = 1 + 0.03 * Math.sin(Math.atan2(x, z) * 3 + 0.7);   // 手搓的不完美圆
  y = flattenBottom(y * r, 0.56);                              // 深压底，像放在勺子上
  return [x * r * 0.96, y, z * r * 0.96];
}
function makeTangyuanFace(squeezed) {
  const f = faceCanvas(), { S, g, K, P } = f;
  g.fillStyle = '#fffaf2'; g.fillRect(0, 0, S, S);
  f.blob(S / 2, S * 0.6, S * 0.32, 'rgba(255,240,230,.9)', 'rgba(255,240,230,0)');    // 下腹暖色
  const [dx, dy] = P(0, 0.72, 1);                              // 额头小红点（吉祥）
  g.fillStyle = '#e8607a'; g.beginPath(); g.arc(dx, dy, 0.045 * K, 0, 7); g.fill();
  for (const sx of [-1, 1]) blush(f, sx, 0.5, -0.05, 1, squeezed ? 0.21 : 0.16);
  drawEyes(f, [-1, 1], 0.26, 0.16, 1, 0.06, 0.075, squeezed);
  drawMouth(f, 0, -0.1, 1, squeezed);
  return f.tex();
}

/* ───────────────────────── 材质 LOOKS（移动端：无 transmission，走 clearcoat+sheen） ───────────────────────── */
const LOOKS = {
  bouncy: { roughness: 0.4,  clearcoat: 0.35, clearcoatRoughness: 0.4 },   // Q弹硅胶：微亮
  slow:   { roughness: 0.62, clearcoat: 0.05, clearcoatRoughness: 0.6, sheen: 0.9, sheenRoughness: 0.55 },   // 奶油/糯米：哑光+柔绒
  water:  { roughness: 0.12, clearcoat: 1.0,  clearcoatRoughness: 0.06 },   // 湿亮
};
const SHEEN_PINK = new THREE.Color(0xffd9e2);                 // 通用治愈粉绒 sheen（材质合并时作为 sheenColor）

/* ───────────────────────── 注册表 ───────────────────────── */
export const TOYS = {
  bear: {
    id: 'bear', title: '小熊', tagline: '经典硅胶小熊，圆耳会跟着弹', hue: 28,
    squeezeFeel: 'bouncy',
    shape: bearShape, makeFace: makeBearFace,
    look: { ...LOOKS.bouncy, sheenColor: SHEEN_PINK, sheenRoughness: 0.5 },
    tint: [0.93, 0.66, 0.68],
  },
  cake: {
    id: 'cake', title: '奶油蛋糕', tagline: '樱桃奶油顶，按下去会淌', hue: 345,
    squeezeFeel: 'bouncy',
    shape: cakeShape, makeFace: makeCakeFace,
    look: { ...LOOKS.bouncy, sheenColor: SHEEN_PINK, sheenRoughness: 0.5 },
    tint: [0.93, 0.66, 0.68],
  },
  cat: {
    id: 'cat', title: '奶油小猫', tagline: '三角耳粉内耳，喵系治愈', hue: 36,
    squeezeFeel: 'slow',
    shape: catShape, makeFace: makeCatFace,
    look: { ...LOOKS.bouncy, sheen: 0.7, sheenColor: SHEEN_PINK, sheenRoughness: 0.5 },
    tint: [0.93, 0.66, 0.68],
  },
  dango: {
    id: 'dango', title: '麻薯团子', tagline: '三色丸子一串捏，薄荷樱花奶香', hue: 150,
    squeezeFeel: 'slow',
    shape: dangoShape, makeFace: makeDangoFace,
    look: { roughness: 0.35, clearcoat: 0.5, clearcoatRoughness: 0.3, sheen: 0.25, sheenColor: new THREE.Color(0xdff5ea) },
    tint: [0.9, 0.8, 0.82],
  },
  avocado: {
    id: 'avocado', title: '小鳄梨', tagline: '胖果核鼓在头顶，一按晃三晃', hue: 95,
    squeezeFeel: 'water',
    shape: avocadoShape, makeFace: makeAvocadoFace, pitEdge: PIT_EDGE,
    look: { ...LOOKS.water, roughness: 0.6, sheen: 0.1, sheenColor: new THREE.Color(0xe4f2c8), sheenRoughness: 0.4 },
    tint: [0.88, 0.92, 0.72],
  },
  egg: {
    id: 'egg', title: '荷包蛋', tagline: '蛋黄会溜走的水煎蛋', hue: 45,
    squeezeFeel: 'water',
    shape: eggShape, makeFace: makeEggFace,
    look: { ...LOOKS.water, sheenColor: new THREE.Color(0xfff0c8), sheenRoughness: 0.35 },
    tint: [0.95, 0.88, 0.7],
  },
  tangyuan: {
    id: 'tangyuan', title: '汤圆', tagline: '软糯黑芝麻团子，慢慢回弹', hue: 20,
    squeezeFeel: 'slow',
    shape: tangyuanShape, makeFace: makeTangyuanFace,
    look: { ...LOOKS.slow, sheen: 0.5, sheenColor: new THREE.Color(0xffe8dd) },
    tint: [0.92, 0.82, 0.8],
  },
};

export const TOY_ORDER = ['bear', 'cake', 'cat', 'dango', 'avocado', 'egg', 'tangyuan'];
export const TEXTURE_MAX = TEXTURE_SIZE;

// 按基线 TOYS 表的口径取一条可直接挂载的记录（Lead 集成用）：
//   { shape, face: makeFace, look, tint, feel: FEELS[squeezeFeel] 由 index.html 补 }
export function toyEntry(id) {
  const t = TOYS[id];
  return t && { shape: t.shape, face: t.makeFace, look: t.look, tint: t.tint, pitEdge: t.pitEdge };
}
