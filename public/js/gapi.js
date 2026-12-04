// gapi.js — 官方 GameAPI 值类型、枚举、事件通道与工具函数。
// 权威依据：vendor/ArenaPro-CLI/server/types/GameAPI.d.ts 与
//          vendor/box3-product-document/api/**（逐字段默认值）。
import * as THREE from "../vendor/three/three.module.js";
import { pushConsole } from "./console.js";

export const TICK_MS = 64; // world.onTick 周期，见 api/GameWorld/mapInfo.md
export const ROT_SCALE = 16384; // 旋转码：每顺时针 90° 加 16384，见 api/GameVoxels/operate.md
export const EYE_HEIGHT = 1.62;
export const ENTITY_QUOTA = 4096;
// 自动踏步高度：低于一整格，所以走路能过台阶、但上 1 格墙必须起跳（官方即如此）
export const STEP_UP = 0.55;

export const PLAYER_DEFAULTS = {
  canFly: false, spectator: false, enableJump: true, enableDoubleJump: true, enableCrouch: true, enable3DCursor: false,
  walkSpeed: 0.22, walkAcceleration: 0.19,
  runSpeed: 0.4, runAcceleration: 0.35,
  crouchSpeed: 0.1, crouchAcceleration: 0.09,
  flySpeed: 2, flyAcceleration: 2,
  swimSpeed: 0.4, swimAcceleration: 0.1,
  jumpPower: 0.96, jumpSpeedFactor: 0.85, jumpAccelerationFactor: 0.55, doubleJumpPower: 0.9,
  cameraMode: "follow", cameraDistance: 8.5, cameraFovY: 0.25,
};
export const WORLD_DEFAULTS = { gravity: -0.1, airFriction: 0.001, useOBB: false };

/* ------------------------------ 值类型 ------------------------------ */
export class GameVector3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  clone() { return new GameVector3(this.x, this.y, this.z); }
  add(v) { return new GameVector3(this.x + v.x, this.y + v.y, this.z + v.z); }
  sub(v) { return new GameVector3(this.x - v.x, this.y - v.y, this.z - v.z); }
  mul(v) { return new GameVector3(this.x * v.x, this.y * v.y, this.z * v.z); }
  div(v) { return new GameVector3(this.x / v.x, this.y / v.y, this.z / v.z); }
  scale(n) { return new GameVector3(this.x * n, this.y * n, this.z * n); }
  addEq(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
  subEq(v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; return this; }
  mulEq(v) { this.x *= v.x; this.y *= v.y; this.z *= v.z; return this; }
  divEq(v) { this.x /= v.x; this.y /= v.y; this.z /= v.z; return this; }
  dot(v) { return this.x * v.x + this.y * v.y + this.z * v.z; }
  cross(v) {
    return new GameVector3(this.y * v.z - this.z * v.y, this.z * v.x - this.x * v.z, this.x * v.y - this.y * v.x);
  }
  mag() { return Math.hypot(this.x, this.y, this.z); }
  sqrMag() { return this.x * this.x + this.y * this.y + this.z * this.z; }
  normalize() { const m = this.mag(); if (m > 0) { this.x /= m; this.y /= m; this.z /= m; } return this; }
  distance(v) { return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z); }
  lerp(v, n) {
    return new GameVector3(this.x + (v.x - this.x) * n, this.y + (v.y - this.y) * n, this.z + (v.z - this.z) * n);
  }
  towards(v) { return v.sub(this).normalize(); }
  angle(v) { return Math.acos(clamp(this.dot(v) / (this.mag() * v.mag() || 1), -1, 1)); }
  max(v) { return new GameVector3(Math.max(this.x, v.x), Math.max(this.y, v.y), Math.max(this.z, v.z)); }
  min(v) { return new GameVector3(Math.min(this.x, v.x), Math.min(this.y, v.y), Math.min(this.z, v.z)); }
  equals(v) { return !!v && Math.abs(this.x - v.x) < 1e-6 && Math.abs(this.y - v.y) < 1e-6 && Math.abs(this.z - v.z) < 1e-6; }
  exactEquals(v) { return !!v && this.x === v.x && this.y === v.y && this.z === v.z; }
  toString() { return `(${this.x}, ${this.y}, ${this.z})`; }
  /** 官方签名 fromPolar(mag, phi, theta)（d.ts:22746、api/GameVector3/index.md:47）。
   *  我们原先是 (theta, phi, r)——第一个和第三个参数正好相反，
   *  于是照文档写的 fromPolar(5, 0.3, 1.2) 会把长度当角度用。 */
  static fromPolar(mag, phi, theta) {
    const s = Math.sin(phi);
    return new GameVector3(mag * s * Math.cos(theta), mag * Math.cos(phi), mag * s * Math.sin(theta));
  }
}

export class GameBounds3 {
  constructor(lo, hi) { this.lo = lo || new GameVector3(); this.hi = hi || new GameVector3(); }
  set(lo, hi) { this.lo = lo; this.hi = hi; return this; }
  copy(b) { this.lo = b.lo.clone(); this.hi = b.hi.clone(); return this; }
  intersects(o) {
    return this.lo.x <= o.hi.x && this.hi.x >= o.lo.x &&
      this.lo.y <= o.hi.y && this.hi.y >= o.lo.y &&
      this.lo.z <= o.hi.z && this.hi.z >= o.lo.z;
  }
  intersect(o) {
    const lo = this.lo.max(o.lo), hi = this.hi.min(o.hi);
    if (lo.x > hi.x || lo.y > hi.y || lo.z > hi.z) return null;
    return new GameBounds3(lo, hi);
  }
  contains(v) {
    return v.x >= this.lo.x && v.x <= this.hi.x && v.y >= this.lo.y && v.y <= this.hi.y && v.z >= this.lo.z && v.z <= this.hi.z;
  }
  containsBounds(b) { return this.contains(b.lo) && this.contains(b.hi); }
  toString() { return `${this.lo} ~ ${this.hi}`; }
  static fromPoints(pts) {
    let lo = null, hi = null;
    for (const p of pts) {
      const v = toVec3(p);
      if (!lo) { lo = v.clone(); hi = v.clone(); continue; }
      lo = lo.min(v); hi = hi.max(v);
    }
    return new GameBounds3(lo || new GameVector3(), hi || new GameVector3());
  }
}

export class GameRGBColor {
  constructor(r = 0, g = 0, b = 0) { this.red = r; this.green = g; this.blue = b; }
  // 官方契约里分量就叫 r/g/b（/a），不是 red/green/blue。脚本按官方写 color.r 时
  // 拿到 undefined 是静默失败——颜色会直接变成黑的，所以两组名字都得在。
  get r() { return this.red; }
  set r(v) { this.red = v; }
  get g() { return this.green; }
  set g(v) { this.green = v; }
  get b() { return this.blue; }
  set b(v) { this.blue = v; }
  get a() { return 1; }
  set(r, g, b) { this.red = r; this.green = g; this.blue = b; return this; }
  copy(o) { this.red = o.red ?? o.r; this.green = o.green ?? o.g; this.blue = o.blue ?? o.b; return this; }
  clone() { return new GameRGBColor(this.red, this.green, this.blue); }
  add(o) { return this.clone().addEq(o); }
  sub(o) { return this.clone().subEq(o); }
  mul(o) { return this.clone().mulEq(o); }
  div(o) { return this.clone().divEq(o); }
  addEq(o) { this.red += o.red; this.green += o.green; this.blue += o.blue; return this; }
  subEq(o) { this.red -= o.red; this.green -= o.green; this.blue -= o.blue; return this; }
  mulEq(o) { this.red *= o.red; this.green *= o.green; this.blue *= o.blue; return this; }
  divEq(o) { this.red /= o.red; this.green /= o.green; this.blue /= o.blue; return this; }
  lerp(o, n) {
    return new GameRGBColor(this.red + (o.red - this.red) * n, this.green + (o.green - this.green) * n, this.blue + (o.blue - this.blue) * n);
  }
  equals(o) { return !!o && this.red === o.red && this.green === o.green && this.blue === o.blue; }
  toRGBA() { return new GameRGBAColor(this.red, this.green, this.blue, 1); }
  toString() { return `rgb(${Math.round(this.red * 255)}, ${Math.round(this.green * 255)}, ${Math.round(this.blue * 255)})`; }
  static random() { return new GameRGBColor(Math.random(), Math.random(), Math.random()); }
}

export class GameRGBAColor extends GameRGBColor {
  constructor(r = 0, g = 0, b = 0, a = 1) { super(r, g, b); this.alpha = a; }
  get a() { return this.alpha; }
  set a(v) { this.alpha = v; }
  set(r, g, b, a) { super.set(r, g, b); if (a !== undefined) this.alpha = a; return this; }
  copy(o) { super.copy(o); const a = o.alpha ?? o.a; if (a !== undefined) this.alpha = a; return this; }
  clone() { return new GameRGBAColor(this.red, this.green, this.blue, this.alpha); }
  lerp(o, n) {
    const c = super.lerp(o, n);
    return new GameRGBAColor(c.red, c.green, c.blue, this.alpha + ((o.alpha ?? 1) - this.alpha) * n);
  }
  // 官方 blendEq：把自身当作目标色与给定 RGB 混合后就地写回，返回 GameRGBColor
  blendEq(o) {
    const a = this.alpha;
    this.red = this.red * a + (o.red ?? o.r) * (1 - a);
    this.green = this.green * a + (o.green ?? o.g) * (1 - a);
    this.blue = this.blue * a + (o.blue ?? o.b) * (1 - a);
    return this;
  }
  toString() {
    return `rgba(${Math.round(this.red * 255)}, ${Math.round(this.green * 255)}, ${Math.round(this.blue * 255)}, ${this.alpha})`;
  }
}

/**
 * 官方契约是 `new GameQuaternion(w, x, y, z)` 与 `set(w, x, y, z)`
 * （d.ts:22517/22535，api/GameQuaternion/index.md:13,82）。
 * 我们原先按 Three.js 的习惯建成 (x,y,z,w)——而 api-spec.json 里 advertise 给
 * AI 的签名是官方那个正确的，于是提示词和运行时互相打脸：模型照规范写
 * `new GameQuaternion(1, 0, 0, 0)`（意思是 w=1），拿到的却是 x=1，
 * 每一个它构造的四元数都是错的。
 *
 * 字段仍然叫 .x/.y/.z/.w（与 THREE.Quaternion 对齐，省掉一层转换），
 * 只有**构造与 set 的参数顺序**按官方。内部构造一律走下面那个 q()，
 * 免得十几处 new GameQuaternion(...) 在改顺序时漏一处——漏了不会报错，
 * 只会让某个旋转悄悄反向。
 */
const q = (w, x, y, z) => Object.assign(new GameQuaternion(), { w, x, y, z });

export class GameQuaternion {
  constructor(w = 1, x = 0, y = 0, z = 0) { this.w = w; this.x = x; this.y = y; this.z = z; }
  set(w, x, y, z) { this.w = w; this.x = x; this.y = y; this.z = z; return this; }
  copy(o) { this.w = o.w; this.x = o.x; this.y = o.y; this.z = o.z; return this; }
  clone() { return q(this.w, this.x, this.y, this.z); }
  equals(o) { return !!o && this.w === o.w && this.x === o.x && this.y === o.y && this.z === o.z; }
  mag() { return Math.hypot(this.w, this.x, this.y, this.z); }
  sqrMag() { return this.w ** 2 + this.x ** 2 + this.y ** 2 + this.z ** 2; }
  normalize() { const m = this.mag() || 1; this.w /= m; this.x /= m; this.y /= m; this.z /= m; return this; }
  dot(o) { return this.w * o.w + this.x * o.x + this.y * o.y + this.z * o.z; }
  mul(o) {
    const { w, x, y, z } = this;
    return q(
      w * o.w - x * o.x - y * o.y - z * o.z,
      w * o.x + x * o.w + y * o.z - z * o.y,
      w * o.y - x * o.z + y * o.w + z * o.x,
      w * o.z + x * o.y - y * o.x + z * o.w);
  }
  inv() { return q(this.w, -this.x, -this.y, -this.z); }
  add(o) { return q(this.w + o.w, this.x + o.x, this.y + o.y, this.z + o.z); }
  sub(o) { return q(this.w - o.w, this.x - o.x, this.y - o.y, this.z - o.z); }
  angle(o) { return 2 * Math.acos(clamp(Math.abs(this.dot(o)) / (this.mag() * o.mag() || 1), -1, 1)); }
  rotateX(rad) { return this.mul(GameQuaternion.fromAxisAngle(new GameVector3(1, 0, 0), rad)); }
  rotateY(rad) { return this.mul(GameQuaternion.fromAxisAngle(new GameVector3(0, 1, 0), rad)); }
  rotateZ(rad) { return this.mul(GameQuaternion.fromAxisAngle(new GameVector3(0, 0, 1), rad)); }
  getAxisAngle() {
    const s = Math.sqrt(Math.max(0, 1 - this.w * this.w));
    if (s < 1e-6) return { axis: new GameVector3(0, 1, 0), rad: 0 };
    return {
      axis: new GameVector3(this.x / s, this.y / s, this.z / s),
      rad: 2 * Math.acos(clamp(this.w, -1, 1)),
    };
  }
  slerp(o, t) {
    const r = new THREE.Quaternion(this.x, this.y, this.z, this.w);
    r.slerp(new THREE.Quaternion(o.x, o.y, o.z, o.w), t);
    return q(r.w, r.x, r.y, r.z);
  }
  toString() { return `(${this.w}, ${this.x}, ${this.y}, ${this.z})`; }
  /** 官方签名是 fromAxisAngle(axis: GameVector3, rad)（d.ts:22746 区段）。
   *  原先收的是四个数 (x,y,z,rad)——照文档写的两参数调用会把 rad 当成 z。 */
  static fromAxisAngle(axis, rad) {
    const a = axis && typeof axis === "object" ? axis : new GameVector3(...Array.isArray(axis) ? axis : [Number(axis) || 0, 0, 0]);
    const r = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(a.x, a.y, a.z).normalize(), rad);
    return q(r.w, r.x, r.y, r.z);
  }
  static fromEuler(x, y, z) {   // 官方欧拉序 YZX
    const r = new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, "YZX"));
    return q(r.w, r.x, r.y, r.z);
  }
  static rotationBetween(a, b) {
    const x = toVec3(a), y = toVec3(b);
    const rot = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(x.x, x.y, x.z).normalize(), new THREE.Vector3(y.x, y.y, y.z).normalize());
    return q(rot.w, rot.x, rot.y, rot.z);
  }
}

/* ------------------------------ 枚举（字符串值同 d.ts） ------------------------------ */
export const GameCameraMode = { FOLLOW: "follow", FPS: "fps", FIXED: "fixed", RELATIVE: "relative" };
export const GameCameraFreezedAxis = { NONE: "", X: "x", Y: "y", Z: "z", XY: "xy", XZ: "xz", YZ: "yz", XYZ: "xyz" };
export const GameInputDirection = { NONE: "none", VERTICAL: "vertical", HORIZONTAL: "horizontal", BOTH: "both" };
export const GamePlayerMoveState = { FLYING: "fly", GROUND: "ground", SWIM: "swim", FALL: "fall", JUMP: "jump", DOUBLE_JUMP: "jump2" };
export const GamePlayerWalkState = { NONE: "", CROUCH: "crouch", WALK: "walk", RUN: "run" };
export const GameButtonType = { WALK: "walk", RUN: "run", CROUCH: "crouch", JUMP: "jump", DOUBLE_JUMP: "jump2", FLY: "fly", ACTION0: "action0", ACTION1: "action1" };
export const GameDialogType = { TEXT: "text", SELECT: "select", INPUT: "input" };
export const GameEasing = { NONE: "none", LINEAR: "linear", QUADRATIC: "quadratic", SINE: "sine", EXP: "exp", BACK: "back", ELASTIC: "elastic", BOUNCE: "bounce", CIRCLE: "circle" };
export const GameAnimationPlaybackState = { PENDING: "pending", RUNNING: "running", FINISHED: "finished" };
export const GameAnimationDirection = { NORMAL: "normal", REVERSE: "reverse", WRAP: "wrap", WRAP_REVERSE: "wrap-reverse", ALTERNATE: "alternate", ALTERNATE_REVERSE: "alternate-reverse" };
export const GameAssetType = { VOXEL_MESH: "mesh", DIRECTORY: "directory", COLOR_LUT: "lut", JS_SCRIPT: "js", IMAGE: "image", PARTICLE_TEXTURE: "snow", SOUND: "sound", PICTURE: "picture" };
export const GameLogLevel = { ERROR: 0, WARN: 1, INFO: 2, DEBUG: 3 };
export const SocialType = { FOLLOWING: 0, FOLLOWERS: 1, FRIENDS: 2 };
export const GameBodyPart = {
  HIPS: "hips", TORSO: "torso", NECK: "neck", HEAD: "head",
  LEFT_SHOULDER: "leftShoulder", LEFT_UPPER_ARM: "leftUpperArm", LEFT_LOWER_ARM: "leftLowerArm", LEFT_HAND: "leftHand",
  LEFT_UPPER_LEG: "leftUpperLeg", LEFT_LOWER_LEG: "leftLowerLeg", LEFT_FOOT: "leftFoot",
  RIGHT_SHOULDER: "rightShoulder", RIGHT_UPPER_ARM: "rightUpperArm", RIGHT_LOWER_ARM: "rightLowerArm", RIGHT_HAND: "rightHand",
  RIGHT_UPPER_LEG: "rightUpperLeg", RIGHT_LOWER_LEG: "rightLowerLeg", RIGHT_FOOT: "rightFoot",
};
export const PointerEventBehavior = { DISABLE_AND_BLOCK_PASS_THROUGH: 0, DISABLE: 1, BLOCK_PASS_THROUGH: 2, ENABLE: 3 };
export const ImageDisplayMode = { Fill: 0, Contain: 1, Cover: 2, None: 3 };
export const UITextFontFamily = { Default: 0, BoldRound: 1, CodeNewRomanBold: 2, ENSerif: 3 };

/* ------------------------------ 工具 ------------------------------ */
export function sleep(ms) { return new Promise((r) => setTimeout(r, Math.max(0, +ms || 0))); }
export function randomPick(arr) { return (arr || [])[Math.floor(Math.random() * (arr || []).length)]; }
export function getEntityBounds(entity) {
  const { lo, hi } = entityBoxOf(entity);
  return new GameBounds3(new GameVector3(lo.x, lo.y, lo.z), new GameVector3(hi.x, hi.y, hi.z));
}
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const clamp01 = (v) => clamp(v, 0, 1);
export function toVec3(v, dflt) {
  if (v instanceof GameVector3) return v;
  if (Array.isArray(v)) return new GameVector3(v[0] || 0, v[1] || 0, v[2] || 0);
  if (v && typeof v === "object" && "x" in v) return new GameVector3(v.x || 0, v.y || 0, v.z || 0);
  return dflt || new GameVector3();
}
export const packId = (id, rot) => (id | 0) + ((rot & 3) | 0) * ROT_SCALE;
export const baseId = (id) => ((id | 0) % ROT_SCALE) | 0;
export const rotOf = (id) => Math.floor((id | 0) / ROT_SCALE) & 3;
// 方块 velocity 语义按旋转码绕 Y 顺时针旋转（north = -z）
export function rotateVecByTurn(v, turn) {
  let [x, y, z] = v;
  const t = ((turn | 0) % 4 + 4) % 4;
  for (let i = 0; i < t; i++) { const nx = -z, nz = x; x = nx; z = nz; }
  return [x, y, z];
}
export function luma(c) { return c ? clamp01((c.red + c.green + c.blue) / 3) : 1; }
export function rgbHex(c, night) {
  if (!c) return 0x000000;
  const k = 1 - (night || 0) * 0.75;
  const to = (v) => Math.round(clamp01(v * k) * 255);
  return (to(c.red) << 16) | (to(c.green) << 8) | to(c.blue);
}
export function pickEnv(z) {
  const out = {};
  let any = false;
  // 官方 GameZoneConfig 的环境覆盖键有 30+ 个（fog* / rain* / snow* / sky*），逐个列举必然漏；按前缀全量透传
  for (const k of Object.keys(z || {})) {
    if (/^(fog|rain|snow|sky)[A-Z]/.test(k)) { out[k] = z[k]; any = true; }
  }
  return any ? out : null;
}
export function colorTriple(c) {
  if (c instanceof GameRGBColor) {
    const vals = [c.red, c.green, c.blue].map((v) => Math.abs(Number(v) || 0));
    const max = Math.max(...vals);
    const scale = max > 100 ? 1000 : max > 1 ? max : 1;
    return vals.map((v) => clamp01(v / scale));
  }
  if (Array.isArray(c)) {
    const vals = c.map((v) => Math.abs(Number(v) || 0));
    const max = Math.max(...vals);
    const scale = max > 100 ? 1000 : max > 1 ? max : 1;
    return vals.map((v) => clamp01(v / scale));
  }
  return [1, 1, 1];
}
// 官方 meshColor 是 GameRGBAColor（0..1）。脚本侧可能写 {red,green,blue}、{r,g,b,a}、
// [r,g,b]、0xRRGGBB 或 "#rrggbb"，统一收成一个 GameRGBAColor，避免赋值后材质读到 undefined。
export function rgbaOf(v, cur) {
  const out = cur instanceof GameRGBAColor ? cur : new GameRGBAColor(1, 1, 1, 1);
  if (v == null) return out;
  let r = null, g = null, b = null, a = null;
  if (Array.isArray(v)) { r = v[0]; g = v[1]; b = v[2]; a = v.length > 3 ? v[3] : null; }
  else if (typeof v === "number") { r = ((v >> 16) & 255) / 255; g = ((v >> 8) & 255) / 255; b = (v & 255) / 255; }
  else if (typeof v === "string") { const c = new THREE.Color(v); r = c.r; g = c.g; b = c.b; }
  else {
    r = v.red !== undefined ? v.red : v.r;
    g = v.green !== undefined ? v.green : v.g;
    b = v.blue !== undefined ? v.blue : v.b;
    a = v.alpha !== undefined ? v.alpha : (v.a !== undefined ? v.a : null);
  }
  if (r != null) out.red = Number(r);
  if (g != null) out.green = Number(g);
  if (b != null) out.blue = Number(b);
  if (a != null) out.alpha = Number(a);
  return out;
}
// 官方 particleColor/particleSize 是随寿命衰减的坡道数组
export function sampleRamp(arr, k) {
  if (!arr || !arr.length) return null;
  if (arr.length === 1) return colorTriple(arr[0]);
  const i = clamp(k, 0, 0.999999) * (arr.length - 1);
  const a = Math.floor(i), b = Math.min(arr.length - 1, a + 1), f = i - a;
  const ca = colorTriple(arr[a]), cb = colorTriple(arr[b]);
  return [ca[0] + (cb[0] - ca[0]) * f, ca[1] + (cb[1] - ca[1]) * f, ca[2] + (cb[2] - ca[2]) * f];
}
export function sampleRampNum(arr, k) {
  if (!arr || !arr.length) return null;
  if (arr.length === 1) return arr[0];
  const i = clamp(k, 0, 0.999999) * (arr.length - 1);
  const a = Math.floor(i), b = Math.min(arr.length - 1, a + 1);
  return arr[a] + (arr[b] - arr[a]) * (i - a);
}
export function newParticle(ent) {
  const spread = (v) => Number.isFinite(+v) ? Math.max(0, +v) : 0;
  const pv = toVec3(ent.particleVelocity), pvs = toVec3(ent.particleVelocitySpread);
  const life = Math.max(0.01, (Number.isFinite(+ent.particleLifetime) ? +ent.particleLifetime : 10) + Math.random() * spread(ent.particleLifetimeSpread));
  const origin = ent.position || { x: 0, y: 0, z: 0 };
  return {
    t: 0, life,
    x: origin.x + (Math.random() - 0.5) * 0.4,
    y: origin.y + (Math.random() - 0.5) * 0.4,
    z: origin.z + (Math.random() - 0.5) * 0.4,
    vx: pv.x + (Math.random() - 0.5) * 2 * pvs.x,
    vy: pv.y + (Math.random() - 0.5) * 2 * pvs.y,
    vz: pv.z + (Math.random() - 0.5) * 2 * pvs.z,
    sizeAdd: Math.random() * spread(ent.particleSizeSpread),
    seed: Math.random() * 100,
  };
}
// 官方选择器：'*'、'.tag'、'#id'、'player'、组合 '.a .b'
export function matchSelector(sel, ent, rt) {
  const s = String(sel == null ? "*" : sel).trim();
  if (!s || s === "*") return true;
  for (const part of s.split(/\s+/).filter(Boolean)) {
    if (part === "player" || part === "players") { if (!ent.isPlayer) return false; continue; }
    if (part.startsWith("#")) { if (String(ent.id) !== part.slice(1)) return false; continue; }
    if (part.startsWith(".")) { if (!ent.hasTag(part.slice(1))) return false; continue; }
    if (part.includes("|")) { if (!part.split("|").some((t) => matchSelector(t, ent, rt))) return false; continue; }
    if (!ent.hasTag(part) && String(ent.id) !== part) return false;
  }
  return true;
}
const KEYCODE = {
  BACKSPACE: 8, TAB: 9, ENTER: 13, SHIFT: 16, CONTROL: 17, ALT: 18, ESCAPE: 27, SPACE: 32,
  PAGEUP: 33, PAGEDOWN: 34, END: 35, HOME: 36, LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40,
  INSERT: 45, DELETE: 46, MINUS: 189, EQUAL: 187, BRACKET_OPEN: 219, BACKSLASH: 220,
  BRACKET_CLOSE: 221, QUOTE: 222, COMMA: 188, PERIOD: 190, SLASH: 191, BACKTICK: 192,
};
export function keyCodeOf(ev) {
  if (ev.keyCode) return ev.keyCode;
  const c = String(ev.code || "");
  if (/^Key[A-Z]$/.test(c)) return c.charCodeAt(3); // A=65 … Z=90
  if (/^Digit[0-9]$/.test(c)) return c.charCodeAt(5); // 0=48 … 9=57
  if (/^F([1-9]|1[0-2])$/.test(c)) return 111 + Number(c.slice(1)); // F1=112 … F12=123
  return KEYCODE[c.replace(/^Key/, "").replace(/^Digit/, "")] || 0;
}
// 统一的实体盒口径：盒心 = position + anchorOffset（官方 anchorOffset 就是几何中心相对锚点的偏移），
// 半径 = |bounds|。以前射线按「position 为底面」、getEntityBounds 按「position 为盒心」两套算法，会差半个高。
export function entityBoxOf(ent) {
  const b = ent.bounds || { x: 0.5, y: 0.5, z: 0.5 };
  const c = ent.position;
  const a = ent.anchorOffset || { x: 0, y: 0, z: 0 };
  const cx = c.x + (a.x || 0), cy = c.y + (a.y || 0), cz = c.z + (a.z || 0);
  const rx = Math.abs(b.x), ry = Math.abs(b.y), rz = Math.abs(b.z);
  return { lo: { x: cx - rx, y: cy - ry, z: cz - rz }, hi: { x: cx + rx, y: cy + ry, z: cz + rz }, cx, cy, cz, rx, ry, rz };
}
// 命中返回真正的入射参数 t（>0），未命中返回 -1；out 可选，用于取回命中面法线
export function rayHitsBox(ent, o, dir, tMax, out) {
  const { lo, hi } = entityBoxOf(ent);
  let t0 = 0, t1 = tMax, hitAxis = -1;
  for (const ax of ["x", "y", "z"]) {
    const d = dir[ax];
    if (Math.abs(d) < 1e-9) { if (o[ax] < lo[ax] || o[ax] > hi[ax]) return -1; continue; }
    let ta = (lo[ax] - o[ax]) / d, tb = (hi[ax] - o[ax]) / d;
    if (ta > tb) { const s = ta; ta = tb; tb = s; }
    if (ta > t0) { t0 = ta; hitAxis = ax; }
    t1 = Math.min(t1, tb);
    if (t0 > t1) return -1;
  }
  if (t0 > tMax) return -1;
  if (out && hitAxis >= 0) {
    const inward = dir[hitAxis] > 0 ? -1 : 1;
    out.normal = { x: 0, y: 0, z: 0 };
    out.normal[hitAxis] = inward;
  }
  return t0;
}

/* ------------------------------ 事件通道 ------------------------------ */
// 官方：on*(handler) 返回 {cancel,resume,active} token；next*(filter?) 返回 Promise。
/**
 * 事件过滤器：官方两种写法都要认。
 *   await world.nextPlayerInput(({ input }) => input.jump)      谓词
 *   await world.nextPlayerInput({ entity, input: { jump: true } })  对象部分匹配
 * 第二种是官方 `api/notice/eventDiff.md` 里教的主用法，而我们原先只把参数
 * 当函数调用（`filter(ev)`）——于是照官方文档写的代码在我们这里直接
 * "filter is not a function"。这是真·1:1 破口，不是兼容性偏好。
 */
export function eventMatches(filter, ev) {
  if (filter == null) return true;
  if (typeof filter === "function") return !!filter(ev);
  if (typeof filter !== "object" || ev == null || typeof ev !== "object") return false;
  for (const [k, want] of Object.entries(filter)) {
    const got = ev[k];
    if (want && typeof want === "object" && !Array.isArray(want)
      && got && typeof got === "object") {
      if (!eventMatches(want, got)) return false;
    } else if (got !== want) {
      // 官方事件里的坐标/颜色是 Vec3 这类对象，调用方偶尔会拿数组来比；
      // 逐元素比一次，避免"看起来该匹配却判否"这种更难查的失败。
      if (!(Array.isArray(want) && Array.isArray(got) && want.length === got.length
        && want.every((v, i) => v === got[i]))) return false;
    }
  }
  return true;
}

// 官方渲染器先按原始外观框中心归一，再叠加 renderBoxOffset；实体缩放与朝向在其后应用。
export function normalizeModelPivot(root, { bounds = null, renderBoxOffset = null } = {}) {
  if (!root || root.userData?.officialPivot) return root;
  let cx, cy, cz;
  if (Array.isArray(bounds) && bounds.length >= 3 && bounds.slice(0, 3).every(Number.isFinite)) {
    [cx, cy, cz] = bounds.slice(0, 3).map((v) => v / 2);
  } else {
    root.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(root);
    if (box.isEmpty()) return root;
    const center = box.getCenter(new THREE.Vector3());
    if (![center.x, center.y, center.z].every(Number.isFinite)) return root;
    cx = center.x; cy = center.y; cz = center.z;
  }
  const off = Array.isArray(renderBoxOffset) && renderBoxOffset.length >= 3
    ? renderBoxOffset.slice(0, 3).map((v) => Number.isFinite(+v) ? +v : 0) : [0, 0, 0];
  const pivot = new THREE.Group();
  pivot.name = "official-model-pivot";
  pivot.position.set(-cx + off[0], -cy + off[1], -cz + off[2]);
  pivot.add(root);
  const model = new THREE.Group();
  model.name = "official-model";
  model.add(pivot);
  model.userData.officialPivot = { center: [cx, cy, cz], offset: off };
  return model;
}
export function sanitizeModelGeometry(root) {
  let fixed = 0;
  const fix = (attr) => {
    if (!attr || !attr.array) return false;
    let changed = false;
    for (let i = 0; i < attr.array.length; i++) {
      const v = attr.array[i];
      if (Number.isFinite(v)) continue;
      attr.array[i] = 0; changed = true; fixed++;
    }
    if (changed) attr.needsUpdate = true;
    return changed;
  };
  root.traverse((obj) => {
    const geo = obj.geometry;
    if (!geo) return;
    let changed = false;
    for (const attr of Object.values(geo.attributes || {})) changed = fix(attr) || changed;
    for (const list of Object.values(geo.morphAttributes || {})) for (const attr of list || []) changed = fix(attr) || changed;
    changed = fix(geo.index) || changed;
    if (changed) { geo.computeBoundingSphere(); geo.computeBoundingBox(); }
  });
  return fixed;
}

export function makeChannel() {
  const handlers = [];
  const on = (h) => {
    if (typeof h !== "function") return { cancel: () => {}, resume: () => {}, active: () => false };
    const rec = { h, active: true };
    handlers.push(rec);
    return { cancel: () => { rec.active = false; }, resume: () => { rec.active = true; }, active: () => rec.active };
  };
  const next = (filter) => new Promise((resolve) => {
    const tok = on((ev) => { if (eventMatches(filter, ev)) { tok.cancel(); resolve(ev); } });
  });
  return {
    on, next, handlers,
    fire: (ev) => {
      for (const rec of [...handlers]) {
        if (!rec.active) continue;
        try { rec.h(ev); } catch (err) { reportError(err); }
      }
    },
  };
}
export function attachChannels(target, names) {
  const chans = {};
  for (const n of names) {
    const c = makeChannel();
    chans[n] = c;
    target["on" + n] = c.on;
    target["next" + n] = c.next;
  }
  return chans;
}
export function reportError(err) {
  const msg = err && err.message ? err.message : String(err);
  const el = document.getElementById("gameConsole");
  if (el) consoleDiv(el, "事件错误: " + msg, "err");
  noteError(msg);
}
/**
 * 运行期错误的唯一入口。**两份**：__errs 是给游戏控制台消费的（logGameError 会 shift 走），
 * __errLog 是只进不出的环形账本。Agent 的 playtest 必须读后者——读前者的话，
 * 报错全被控制台吃掉了，它只会看到"没有异常"，把一个坏地图判成好的。
 */
export function noteError(msg) {
  const s = String(msg == null ? "" : msg);
  if (!s) return;
  try {
    // editor.html 里那份 __noteErr 是同一件事的实现（要早于模块加载就能收 window.onerror），
    // 有它就复用，免得两处各写一份环形截断逻辑而将来只改一处。
    if (typeof window.__noteErr === "function") return window.__noteErr(s);
    window.__errs && window.__errs.push && window.__errs.push(s);
    const log = window.__errLog || (window.__errLog = []);
    log.push(s);
    if (log.length > ERR_LOG_MAX) log.splice(0, log.length - ERR_LOG_MAX);
  } catch { /* 没有 window（Node 里直接 import gapi.js 的单测） */ }
}
const ERR_LOG_MAX = 300;
export function consoleDiv(el, text, kind) {
  // 先抄一份给编辑器那侧的脚本控制台，再写运行态的那块：
  // #gameConsole 在不运行时的确不存在，但作者关心的"刚才那一局崩在哪"
  // 恰恰是回到编辑器之后才要看的东西。
  pushConsole(kind === "err" ? "error" : (kind === "info" ? "log" : kind || "log"), text);
  const p = el || document.getElementById("gameConsole");
  if (!p) return;
  const d = document.createElement("div");
  d.className = "c-" + (kind || "log");
  d.textContent = String(text);
  p.appendChild(d);
  while (p.children.length > 200) p.removeChild(p.firstChild);
  p.scrollTop = p.scrollHeight;
}
export function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
export function fmt(v) {
  if (typeof v === "string") return v;
  try { return JSON.stringify(v); } catch { return String(v); }
}

/* ------------------------------ Sound ------------------------------ */
// 官方 Sound：创建即播放，提供 pause/resume/stop/setCurrentTime。
/** 官方玩家音效的默认档。
 *
 *  空白图和我们自己生成的图以前是彻底静音的：跑起来没脚步、下水没声音，
 *  而官方每张图都带这一套。作者明确设过的槽以图里的值为准，这里只补空槽。
 *  值写成 "audio/xxx.mp3"：与官方模板、编辑器下拉的口径完全一致，
 *  运行时再按 assets.audioBase（/data/assets/audio/，随包官方素材，
 *  需在应用内确认授权才放行）解析成 URL。
 *
 *  只给有对应文件的槽：包里既没有下蹲也没有飞行音，硬挑一个只会"听着不像"。
 *  enterWater/leaveWater 官方模板指的是 dive.mp3，而随包音频里没有这个文件，
 *  所以用水声 swim.mp3 顶——比沉默好，也比"缺文件"诚实。
 */
export const DEFAULT_PLAYER_SOUNDS = {
  step: "audio/step.mp3", jump: "audio/jump.mp3", doubleJump: "audio/double_jump.mp3",
  land: "audio/land.mp3", swim: "audio/swim.mp3", enterWater: "audio/swim.mp3",
  leaveWater: "audio/swim.mp3", spawn: "audio/spawn.mp3",
};
/** 世界级（受击/死亡/发言/交互）默认档，官方存在 player.sounds 里。 */
export const DEFAULT_WORLD_SOUNDS = {
  hurt: "audio/hurt.mp3", die: "audio/die.mp3", chat: "audio/chat.mp3", interact: "audio/punch.mp3",
};
/** 官方"空槽"的写法是 { sample: "audio/.mp3" }——文件名以点开头就是没设。 */
export function soundSlotEmpty(v) {
  const spec = typeof v === "string" ? { sample: v } : (v || {});
  const base = String(spec.sample || "").replace(/.*[\\/]/, "");
  return !base || base.startsWith(".");
}
/** 把默认档补进一份 player 配置的 playerSounds / sounds 两组官方槽。 */
export function applyDefaultPlayerSounds(p) {
  if (!p || typeof p !== "object") return p;
  const fill = (group, table) => {
    const g = (p[group] = p[group] || {});
    for (const [slot, sample] of Object.entries(table)) {
      if (!soundSlotEmpty(g[slot])) continue;
      g[slot] = { sample, gain: 1, gainRange: 0, pitch: 1, pitchRange: 0, radius: 32 };
    }
  };
  fill("playerSounds", DEFAULT_PLAYER_SOUNDS);
  fill("sounds", DEFAULT_WORLD_SOUNDS);
  return p;
}

export class Sound {
  constructor(runtime, spec, origin) {
    const s = typeof spec === "string" ? { sample: spec } : (spec || {});
    this.spec = s;
    this.sample = s.sample || "";
    this.radius = s.radius ?? 32;
    // 官方还有 gainRange / pitchRange：每次播放落在 ±range 内
    const gr = s.gainRange ?? 0, pr = s.pitchRange ?? 0;
    this.gain = Math.max(0, (s.gain ?? 1) * (1 + (Math.random() * 2 - 1) * gr));
    this.pitch = Math.max(0.05, (s.pitch ?? 1) * (1 + (Math.random() * 2 - 1) * pr));
    this.origin = origin || null;
    this.paused = false;
    this._rt = runtime;
    this._audio = runtime._openAudio(this.sample, { loop: !!s.loop, volume: this.gain, rate: this.pitch });
  }
  _applyVolume() {
    if (!this._audio || !this._rt.playerEntity) return;
    let v = this.gain;
    const op = this.origin && (this.origin.position || this.origin);
    if (op && this.radius > 0) {
      const d = this._rt.playerEntity.position.distance(toVec3(op));
      v *= clamp(1 - d / this.radius, 0, 1);
    }
    this._audio.volume = clamp(v, 0, 1);
  }
  pause() { this.paused = true; if (this._audio) this._audio.pause(); }
  resume(t) {
    this.paused = false;
    if (t !== undefined) this.setCurrentTime(t);
    if (this._audio) this._audio.play().catch(() => {});
  }
  stop() {
    if (this._audio) { try { this._audio.pause(); this._audio.currentTime = 0; } catch {} }
    this._rt._sounds.delete(this);
  }
  setCurrentTime(t) { if (this._audio) { try { this._audio.currentTime = +t || 0; } catch {} } }
  get currentTime() { return this._audio ? this._audio.currentTime : 0; }
}

/* ------------------------------ 关键帧动画 ------------------------------ */
// world/entity/player.animate(keyframes, playback)：keyframe 首项 duration/easeIn/easeOut。
const EASE = {
  none: (t) => t, linear: (t) => t, quadratic: (t) => t * t, sine: (t) => 0.5 - Math.cos(t * Math.PI) / 2,
  exp: (t) => t * t * t, back: (t) => t * t * (2.7 * t - 1.7), elastic: (t) => t * t * (3 * t - 2),
  bounce: (t) => 1 - Math.abs(1 - 2 * t) * 0.2, circle: (t) => 1 - Math.sqrt(Math.max(0, 1 - t * t)),
};
export class GameAnimation {
  constructor(rt, target, keyframes, playback, kind) {
    this._rt = rt;
    this.target = target;
    this.kind = kind || "entity";
    this._kf = keyframes;
    this.playback = Object.assign({ duration: 0, delay: 0, endDelay: 0, iterations: 1, direction: GameAnimationDirection.NORMAL, iterationStart: 0 }, playback || {});
    this.startTime = rt.currentTick + (this.playback.startTick ?? 0) + (this.playback.delay || 0) / TICK_MS;
    this.currentTime = 0;
    this.playState = GameAnimationPlaybackState.RUNNING;
    this.playbackRate = 1;
    this._ch = attachChannels(this, ["Ready", "Finish", "Cancel"]);
    this._ch.Ready.fire({ tick: rt.currentTick, target });
    this._weights = keyframes.map((k) => {
      const d = Number(k.duration);
      return Number.isFinite(d) && d > 0 ? d : 1;
    });
    this._weightTotal = this._weights.reduce((s, v) => s + v, 0) || 1;
    const cycle = Number(this.playback.duration);
    this._total = Number.isFinite(cycle) && cycle > 0 ? cycle : this._weightTotal;
    this._elapsed = 0;
    this._iter = 0;
    this.then = (res, rej) => this._ch.Finish.next().then(res, rej);
  }
  keyframes() { return this._kf; }
  play(playback) { if (playback) Object.assign(this.playback, playback); this.playState = GameAnimationPlaybackState.RUNNING; }
  cancel() {
    if (this.playState === GameAnimationPlaybackState.FINISHED) return;
    this.playState = GameAnimationPlaybackState.FINISHED;
    this._ch.Cancel.fire({ tick: this._rt.currentTick, target: this.target });
    this._rt.animations = this._rt.animations.filter((a) => a !== this);
  }
  _update() {
    if (this.playState !== GameAnimationPlaybackState.RUNNING) return;
    this._elapsed += Number.isFinite(this.playbackRate) ? this.playbackRate : 1;
    const seg = this._locate(this._elapsed);
    if (!seg) { this._finish(); return; }
    this._apply(seg.k0, seg.k1, seg.f);
    this.currentTime = this._elapsed * TICK_MS;
  }
  _locate(tick) {
    const per = this._total;
    const iters = Number.isFinite(this.playback.iterations) ? this.playback.iterations : Infinity;
    const it = Math.floor(tick / per);
    if (it >= iters) return null;
    let local = tick - it * per;
    if (this.playback.direction === GameAnimationDirection.REVERSE) local = per - 1 - local;
    const scaled = (local / per) * this._weightTotal;
    let acc = 0;
    for (let i = 0; i < this._kf.length - 1; i++) {
      const w = this._weights[i];
      if (scaled <= acc + w) {
        const f = w ? (scaled - acc) / w : 1;
        return { k0: this._kf[i], k1: this._kf[i + 1], f: Math.max(0, Math.min(1, f)) };
      }
      acc += w;
    }
    return { k0: this._kf[this._kf.length - 1], k1: this._kf[this._kf.length - 1], f: 1 };
  }
  _apply(k0, k1, f) {
    const t = this.target;
    const ease = (EASE[k0.easeOut || k0.easeIn || "linear"] || EASE.linear)(f);
    for (const key of Object.keys(k1)) {
      if (key === "duration" || key === "easeIn" || key === "easeOut") continue;
      const a = k0[key], b = k1[key];
      assignAnimValue(t, key, a === undefined ? b : lerpValue(a, b, ease));
    }
  }
  _finish() {
    this.playState = GameAnimationPlaybackState.FINISHED;
    this._ch.Finish.fire({ tick: this._rt.currentTick, target: this.target });
    this._rt.animations = this._rt.animations.filter((a) => a !== this);
  }
}
function numericVector(v) {
  if (Array.isArray(v)) return v;
  if (v instanceof GameVector3) return [v.x, v.y, v.z];
  if (v instanceof GameRGBAColor) return [v.red, v.green, v.blue, v.alpha];
  if (v instanceof GameRGBColor) return [v.red, v.green, v.blue];
  return null;
}
function lerpValue(a, b, f) {
  const av = numericVector(a), bv = numericVector(b);
  if (av && bv) return bv.map((v, i) => {
    const n = Number(v), p = Number(av[i]);
    return Number.isFinite(p) && Number.isFinite(n) ? p + (n - p) * f : (Number.isFinite(n) ? n : p);
  });
  if (typeof b === "number") return a + (b - a) * f;
  if (a instanceof GameVector3 && b && "x" in b) return a.lerp(toVec3(b), f);
  if (a instanceof GameRGBColor && b && "red" in b) return a.lerp(b, f);
  if (a instanceof GameQuaternion && b && "w" in b) return a.slerp(b, f);
  return f < 0.5 ? a : b;
}
function assignAnimValue(target, key, value) {
  if (!Array.isArray(value)) { target[key] = value; return; }
  const cur = target[key];
  if ((key === "position" || key === "velocity" || key === "anchorOffset") && cur && typeof cur.set === "function") {
    cur.set(value[0] ?? 0, value[1] ?? 0, value[2] ?? 0);
    return;
  }
  if (cur instanceof GameVector3) { target[key] = new GameVector3(value[0] ?? 0, value[1] ?? 0, value[2] ?? 0); return; }
  if (cur instanceof GameRGBAColor) { target[key] = new GameRGBAColor(value[0] ?? 0, value[1] ?? 0, value[2] ?? 0, value[3] ?? cur.alpha); return; }
  if (cur instanceof GameRGBColor) { target[key] = new GameRGBColor(value[0] ?? 0, value[1] ?? 0, value[2] ?? 0); return; }
  target[key] = value;
}

/* ------------------------------ 动作控制器 ------------------------------ */
// entity.motion.loadByName(config) -> GameMotionHandler{play,cancel,onFinish,nextFinish,target}
export function makeMotionController(ent, rt) {
  const ctrl = {
    loadByName: (config) => makeHandler(ent, rt, config),
    setDefaultMotionByName: (name) => { ent._defaultMotionName = name; },
  };
  return ctrl;
}
function makeHandler(ent, rt, config) {
  const cfg = typeof config === "string" ? { motions: [{ name: config, iterations: 1 }] } : (config || {});
  const motions = cfg.motions || (cfg.name ? [{ name: cfg.name, iterations: 1 }] : []);
  const outer = cfg.iterations ?? 1;
  const ch = attachChannels({}, ["Finish", "Cancel"]);
  const handler = {
    target: ent,
    playing: false,
    play: () => { handler.playing = true; start(0); return handler; },
    cancel: () => {
      handler.playing = false;
      ent._mixerAction = null;
      ch.Cancel.fire({ tick: rt.currentTick, target: ent, motionHandler: handler, cancelled: true });
    },
    pause: () => { if (ent._mixerAction) ent._mixerAction.paused = true; },
    resume: () => { if (ent._mixerAction) ent._mixerAction.paused = false; },
    onFinish: ch.Finish.on, nextFinish: ch.Finish.next, onCancel: ch.Cancel.on, nextCancel: ch.Cancel.next,
    get cancelled() { return !handler.playing; },
  };
  const names = motions.map((m) => m.name);
  function start(loop) {
    const name = names[0] || "run";
    if (ent._mixer && ent._clips && ent._clips.length) {
      const clip = ent._clips.find((c) => c.name && c.name.toLowerCase().includes(String(name).toLowerCase())) || ent._clips[0];
      const action = ent._mixer.clipAction(clip);
      action.reset();
      action.setLoop(outer === Infinity ? THREE.LoopPingPong : THREE.LoopOnce, outer === Infinity ? Infinity : 1);
      action.clampWhenFinished = true;
      action.play();
      ent._mixerAction = action;
      ent._motionPlaying = true;
      return;
    }
    ent._motionPlaying = true;
    ent._motionKind = name;
    // 官方 .vb→gltf 的转换没有保留动画轨道（实测 20 个模型 clips 全为 0），
    // 所以 loadByName 指定的动作根本不存在。这里不伪造动画，但必须说清楚：
    // 否则脚本作者以为动作在跑、只是"效果不明显"，会往错误的方向查半天。
    const key = "motion:" + (ent._meshName || ent.id) + ":" + name;
    if (name && rt._warned && !rt._warned.has(key)) {
      rt._warned.add(key);
      consoleDiv(rt.hud && rt.hud.console,
        `实体 ${ent.id} 的网格没有名为 "${name}" 的动画轨道（该模型不含任何动画数据），已跳过播放`, "warn");
    }
  }
  return handler;
}

/**
 * 官方 GameQueryResult：同一个对象既能 await（thenable，直接给整批 rows），
 * 也能 for await 逐行取。两种用法必须共用同一次执行——
 * 每次取行都重跑一遍语句的话，insert 会被执行两次，那是最难查的一类错。
 */
export class GameQueryResult {
  constructor(run) { this._run = run; this._p = null; this._i = 0; }
  _promise() { if (!this._p) this._p = Promise.resolve().then(() => this._run()); return this._p; }
  then(onOk, onErr) { return this._promise().then(onOk, onErr); }
  catch(onErr) { return this._promise().catch(onErr); }
  finally(fn) { return this._promise().finally(fn); }
  async next() {
    const rows = await this._promise();
    return this._i < rows.length ? { done: false, value: rows[this._i++] } : { done: true, value: undefined };
  }
  // 提前 break 出 for await：官方语义是"结束这一轮"，把游标推到末尾即可，
  // 不能再跑一遍语句。
  async return() { this._i = (await this._promise()).length; return { done: true, value: undefined }; }
  async throw(err) { await this._promise().catch(() => {}); throw err; }
  [Symbol.asyncIterator]() { this._i = 0; return this; }
}

/**
 * 官方 db（GameDatabase）只有一个成员 sql。run(sql, params) 由运行时提供，
 * 负责把它送到真正执行的地方（本地服务的 node:sqlite）。
 */
export function makeDatabase(run) {
  return {
    sql: (sql, ...params) => new GameQueryResult(() => run(sql, params)),
  };
}
