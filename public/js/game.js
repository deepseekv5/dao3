// game.js — 官方 GameAPI 运行时（DAO3 / box3 arena 口径）。
// 值类型/枚举/通道在 gapi.js；本文件是引擎本体：tick 时钟、角色控制器、相机、
// 方块玩法、区域触发、实体/玩家 API、脚本沙箱与运行 HUD。
import * as THREE from "../vendor/three/three.module.js";
import {
  TICK_MS, ROT_SCALE, EYE_HEIGHT, ENTITY_QUOTA, PLAYER_DEFAULTS, WORLD_DEFAULTS, STEP_UP,
  GameVector3, GameBounds3, GameRGBColor, GameRGBAColor, GameQuaternion,
  GameCameraMode, GameCameraFreezedAxis, GameInputDirection, GamePlayerMoveState, GamePlayerWalkState,
  GameButtonType, GameDialogType, GameEasing, GameAnimationPlaybackState, GameAnimationDirection,
  GameAssetType, GameLogLevel, GameBodyPart, SocialType, PointerEventBehavior, ImageDisplayMode, UITextFontFamily,
  sleep, randomPick, getEntityBounds, clamp, clamp01, toVec3, packId, baseId, rotOf, rotateVecByTurn,
  luma, rgbHex, pickEnv, sampleRamp, sampleRampNum, newParticle, matchSelector, keyCodeOf, rayHitsBox, rgbaOf, colorTriple,
  attachChannels, makeChannel, consoleDiv, esc, fmt, Sound, GameAnimation, makeMotionController,
  sanitizeModelGeometry, makeDatabase,
  noteError,
} from "./gapi.js";
import { createClientApi, createAudioClass } from "./clientui.js";
import { sunDirFromPhase, nightFromElev } from "./sun.js";
import { makeAvatar, blobShadowMesh } from "./avatar.js";
import * as backend from "./backend.js";

export class GameEntity {
  async dlgMsg(title, content, hasArrow) { return this.player?.dialog({ type: GameDialogType.TEXT, title, content, hasArrow }); }
  async dlgInput(title, content) { return this.player?.dialog({ type: GameDialogType.INPUT, title, content }); }
  async dlgSel(title, content, options) { return (await this.player?.dialog({ type: GameDialogType.SELECT, title, content, options })) || ""; }
  update(position) { const v = toVec3(position); this.position.copy(v); if (this._obj) this._obj.position.set(v.x, v.y, v.z); }
  setVelocity(velocity) { this.velocity.copy(toVec3(velocity)); }
}

/**
 * 地图级持久化数据的键名，只在这里定义一次。
 * 编辑器的存储面板与 AI Agent 的 storage.* 动作都必须走它：复制一份字符串模板，
 * 改了这边就会让 Agent 写到脚本读不到的地方——写进去、读不出来、还不报错，
 * 是最难查的那类 bug。
 *
 * 作用域按官方 `api/GameDataStorage/getSpace.md` 的三条隔离规则来：
 *   · getDataStorage 是【单地图】——"其他地图（如副图）无法访问此空间"，
 *     所以 map 作用域的键**必须带 worldId**。早先这里没有 worldId，
 *     于是两张图用同名存储会读写同一份数据，把官方规则整个反过来：
 *     在 A 图 `update("lv3", n=>n+1)` 再切到 B 图加一次，官方得到 1 和 1，我们得到 2。
 *   · getGroupStorage 是【主副图共同维护】——刻意不带 worldId。
 *     本地没有"地图组"这个实体（官方那套是服务端 + PostgreSQL 的概念），
 *     所以它退化成"这台设备上的所有图共享"，是近似而不是等价，见下面的注释。
 */
export const dataStoragePrefix = (ns, scope, name, worldId) =>
  (scope === "map" ? `dao3_${ns}:map:${worldId || "local"}:${name}:` : `dao3_${ns}:group:${name}:`);
export const dataStorageKey = (ns, scope, name, key, worldId) => dataStoragePrefix(ns, scope, name, worldId) + key;

export * from "./gapi.js";

/* 官方 jumpPower 是 0.5～1.1 的调参量，不是统一的物理单位：恒光学院写 0.58、
   赛车模板写 0，若直接当速度用，前者只能跳 0.47 格。这里映射成目标高度：
   任意正数都能越过 1 格，0.96 约 1.5 格；二段固定再加约 1.2 格。 */

/* 实体位姿不是每 tick 都查一遍：脏格 flush 每 tick 都会走，但场景里被脚本同时驱动的
   实体通常一秒才变几回。16 tick（约 1 秒）比一次，改动立刻可见，包又不会把房间压满。 */
const NET_ENT_EVERY = 16;

/* ============================ 名牌 / 头顶文字层 ============================ */
class TagLayer {
  constructor(host) {
    this.host = host;
    this.items = new Map(); // tag 对象 -> {el, text, until}
  }
  ensure(tag) {
    let it = this.items.get(tag);
    if (it) return it;
    const el = document.createElement("div");
    el.className = "ntag";
    el.innerHTML = '<i class="ntag-hp"></i><span class="ntag-name"></span>';
    this.host.appendChild(el);
    it = { el, name: el.querySelector(".ntag-name"), hp: el.querySelector(".ntag-hp"), float: null };
    this.items.set(tag, it);
    return it;
  }
  remove(tag) {
    const it = this.items.get(tag);
    if (!it) return;
    it.el.remove();
    this.items.delete(tag);
  }
  float(tag, text, dur) {
    const it = this.ensure(tag);
    if (!it.float) {
      const f = document.createElement("div");
      f.className = "ntag-float";
      it.el.appendChild(f);
      it.float = { el: f, until: 0 };
    }
    it.float.el.textContent = text;
    it.float.until = performance.now() + (dur || 2000);
  }
  update(camera, ent, tag, opts) {
    const it = this.items.get(tag);
    if (!it) return;
    const showName = opts.name && !opts.hidden;
    const showFloat = it.float && it.float.until > performance.now();
    if (!showName && !showFloat) { it.el.style.display = "none"; return; }
    const v = new THREE.Vector3(ent.position.x, ent.position.y + (opts.height || 2.0), ent.position.z).project(camera);
    if (v.z > 1 || Math.abs(v.x) > 1.2 || Math.abs(v.y) > 1.2) { it.el.style.display = "none"; return; }
    const px = (v.x * 0.5 + 0.5) * innerWidth, py = (-v.y * 0.5 + 0.5) * innerHeight;
    it.el.style.display = "block";
    it.el.style.transform = `translate(-50%,-100%) translate(${px}px,${py}px)`;
    const dist = camera.position.distanceTo(new THREE.Vector3(ent.position.x, ent.position.y, ent.position.z));
    it.el.style.opacity = String(clamp(1 - dist / (opts.radius || 28), 0.25, 1));
    it.name.style.display = showName ? "block" : "none";
    if (showName) {
      it.name.textContent = opts.nameText || "";
      it.name.style.color = opts.nameColor || "#fff";
    }
    it.hp.style.display = opts.health ? "block" : "none";
    if (opts.health) it.hp.style.width = clamp01(opts.hp / (opts.maxHp || 1)) * 100 + "%";
    if (it.float) it.float.el.style.display = showFloat ? "block" : "none";
  }
  clear() { for (const tag of [...this.items.keys()]) this.remove(tag); }
}

/* ============================ 默认角色外观 ============================ */
// 人偶本体在 avatar.js：主页皮肤卡、皮肤面板预览和图里跑的是同一份几何。
// 以前这三处各自画一版，比例与暗部各调各的，于是"主页上看到的"和"进图之后的"
// 不像同一个人——抽成一份之后，预览不可能再和运行时漂移。
// 六个命名部件（head/body/armL/armR/legL/legR）仍是对外契约：PART_SLOT 的 18 个官方
// 挂点归并到它们，addWearable 拿它们当锚点，player.skin 按它们分部位染色，
// _updateAvatar 按它们摆臂摆腿。

/** 第三人称出生俯角（弧度）。0 度会让地平线卡在画面正中、人物像浮在半空。 */
const DEFAULT_PITCH = -0.2;


// 官方 GameBodyPart 有 18 个槽位，本地人偶是 6 块盒体，按下表归并到挂点
const PART_SLOT = {
  head: "head", neck: "head", torso: "body", hips: "body",
  leftShoulder: "armL", leftUpperArm: "armL", leftLowerArm: "armL", leftHand: "armL",
  rightShoulder: "armR", rightUpperArm: "armR", rightLowerArm: "armR", rightHand: "armR",
  leftUpperLeg: "legL", leftLowerLeg: "legL", leftFoot: "legL",
  rightUpperLeg: "legR", rightLowerLeg: "legR", rightFoot: "legR",
};
const BODY_PARTS = Object.values(GameBodyPart);
// meta.gamepadLayout 的按钮 id → 运行模式触屏按钮的 DOM id。
// 这份对应关系由 panels/gamepad.js 定义，运行时照着它摆，两边不能各写一套。
const GAMEPAD_DOM_ID = {
  joystick: "joyBase", jump: "tJump", crouch: "tCrouch", run: "tRun",
  actionA: "tActionA", actionB: "tActionB", flyButton: "tFly",
};
// 皮肤值官方是任意字符串（皮肤资源名）；本地只认颜色字面量，其余按名字记录不改动外观
function skinColorOf(v) {
  const s = typeof v === "string" ? v.trim() : "";
  if (!/^(#[0-9a-f]{3,8}|0x[0-9a-f]{3,8})$/i.test(s)) return null;
  const c = new THREE.Color();
  try { c.set(s.startsWith("0x") ? "#" + s.slice(2) : s); } catch { return null; }
  return c;
}
// 官方颜色是 {red,green,blue}（0~1）；这里也接受数组与 #rrggbb 写法
function rgbOf(v) {
  if (!v) return null;
  if (typeof v === "string") { const c = skinColorOf(v); return c && { red: c.r, green: c.g, blue: c.b }; }
  if (Array.isArray(v)) return { red: +v[0] || 0, green: +v[1] || 0, blue: +v[2] || 0 };
  if (typeof v === "object") {
    if (v.red != null) return { red: +v.red || 0, green: +v.green || 0, blue: +v.blue || 0 };
    if (v.r != null) return { red: +v.r || 0, green: +v.g || 0, blue: +v.b || 0 };
  }
  return null;
}

/** 流体染色：0..1 的浮点三元组 → 0xRRGGBB，并保证黑得不至于什么都看不见。
    咖啡/酱油那几格的 fluidColor 接近 [0,0,0]，照原样用就等于把玩家眼睛蒙上；
    水下应该是"浑浊但有光"，不是纯黑。抬亮度而不是改色相，颜色仍然是那格流体自己的。 */
function liftTint(c) {
  const f = (v) => Math.max(0, Math.min(1, +v || 0));
  let r = f(c[0]), g = f(c[1]), b = f(c[2]);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const MIN = 0.16;
  if (lum < MIN) {
    const k = (MIN - lum) / (1 - lum || 1);
    r += (1 - r) * k; g += (1 - g) * k; b += (1 - b) * k;
  }
  return (Math.round(r * 255) << 16) | (Math.round(g * 255) << 8) | Math.round(b * 255);
}

// 官方文档规定录音产物是 audio/wav，而 MediaRecorder 给的是 webm/ogg，这里解码后重封装成 16 位 PCM WAV
async function toWavBlob(blob) {
  try {
    const raw = new Uint8Array(await blob.arrayBuffer());
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC();
    const audio = await ctx.decodeAudioData(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
    ctx.close();
    const ch = audio.numberOfChannels, n = audio.length, rate = audio.sampleRate;
    const total = 44 + n * ch * 2;
    const dv = new DataView(new ArrayBuffer(total));
    const at = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    at(0, "RIFF"); dv.setUint32(4, total - 8, true); at(8, "WAVEfmt ");
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, ch, true);
    dv.setUint32(24, rate, true); dv.setUint32(28, rate * ch * 2, true);
    dv.setUint16(32, ch * 2, true); dv.setUint16(34, 16, true);
    at(36, "data"); dv.setUint32(40, n * ch * 2, true);
    const chans = [];
    for (let c = 0; c < ch; c++) chans.push(audio.getChannelData(c));
    let o = 44;
    for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) {
      const v = clamp(chans[c][i], -1, 1);
      dv.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      o += 2;
    }
    return new Blob([dv.buffer], { type: "audio/wav" });
  } catch { return blob; }
}
/* ============================ GameRuntime ============================ */
export class GameRuntime {
  constructor(editor) {
    this.e = editor;
    this.running = false;
    this.paused = false;
    this.currentTick = 0;
    this.entities = [];
    this.zones = [];
    this.animations = [];
    this.assets = { meshes: {}, audio: {} };
    this._sounds = new Set();
    this._timers = new Map();
    this._timerId = 1;
    this._collisions = [];
    this._warned = new Set();
    this.chatHistory = [];
    this.tagLayer = null;
    Object.assign(this, {
      gravity: WORLD_DEFAULTS.gravity, airFriction: WORLD_DEFAULTS.airFriction, useOBB: WORLD_DEFAULTS.useOBB,
      lightMode: "natural", sunPhase: 0.25, sunFrequency: 0.0002, lunarPhase: 0.75,
      sunDirection: new GameVector3(0, 1, 0), sunLight: new GameRGBColor(1, 0.95, 0.87),
      skyLeftLight: new GameRGBColor(0.6, 0.62, 0.7), skyRightLight: new GameRGBColor(0.6, 0.62, 0.7),
      skyBottomLight: new GameRGBColor(0.4, 0.42, 0.5), skyTopLight: new GameRGBColor(0.4, 0.55, 0.8),
      skyFrontLight: new GameRGBColor(0.6, 0.62, 0.7), skyBackLight: new GameRGBColor(0.6, 0.62, 0.7),
      fogColor: new GameRGBColor(0.75, 0.82, 0.9), fogStartDistance: 80, fogHeightOffset: 0,
      fogHeightFalloff: 1, fogUniformDensity: 0.004, maxFog: 1,
      snowDensity: 0, snowSizeLo: 0.08, snowSizeHi: 0.2, snowFallSpeed: 2, snowSpinSpeed: 1,
      snowColor: new GameRGBAColor(1, 1, 1, 0.9), snowTexture: "",
      rainDensity: 0, rainDirection: new GameVector3(0, -1, 0), rainSpeed: 24, rainSizeLo: 0.02,
      rainSizeHi: 0.06, rainInterference: 0, rainColor: new GameRGBAColor(0.7, 0.8, 1, 0.7),
      globalLight: 0.29, drawDistance: 1024, gamma: 2.2, skyType: 0,
      breakVoxelSound: null, placeVoxelSound: null, playerJoinSound: null, playerLeaveSound: null, ambientSound: null,
    });
    this.time = 6000; this.timeScale = 1; this.thunderDensity = 0;
    this.gameRules = { doDaylightCycle: true, doWeatherCycle: true, keepInventory: true, doMobSpawning: true, doImmediateRespawn: true };
    this._tempChats = new Map();
    this._voxelDirty = new Map();
    this._tempChatSeq = 0;
    this.spawnPoint = null;
    this.soundMuted = false;
    try { this.soundMuted = localStorage.getItem("dao3_muted") === "1"; } catch {}
    this._keys = { w: false, a: false, s: false, d: false, shift: false, ctrl: false, space: false };
    this._joy = { x: 0, y: 0 };
    this._channels = attachChannels({}, ["Tick", "PlayerJoin", "PlayerLeave", "Chat", "Interact", "Click", "Press",
      "Release", "Respawn", "TakeDamage", "Die", "EntityCreate", "EntityDestroy", "EntityContact", "EntitySeparate",
      "VoxelContact", "VoxelSeparate", "FluidEnter", "FluidLeave", "ButtonPressed", "PlayerPurchaseSuccess"]);
    this.world = this._buildWorld();
    this.voxels = this._buildVoxels();
    this.clientWorld = { rendering3d: true };
  }

  /* ---------------- 启动 / 停止 ---------------- */
  async start({ scripts = [], assets = {}, spawnIndex = null, player = null } = {}) {
    if (this.running) return;
    this.running = true;
    this.ready = false;
    this._playerJoined = false;
    this._firingPlayerJoin = false;
    const yieldToUi = () => new Promise((resolve) => setTimeout(resolve, 0));
    this.paused = false;      // 上一次运行留下的暂停态不能带进这一次
    const e = this.e, r = e.renderer;
    this.assets = {
      meshes: (assets && assets.meshes) || {}, audio: (assets && assets.audio) || {},
      audioBase: (assets && assets.audioBase) || "", audioNames: (assets && assets.audioNames) || [],
      pictureNames: (assets && assets.pictureNames) || [], lutNames: (assets && assets.lutNames) || [],
      partNames: (assets && assets.partNames) || [], ensureMesh: (assets && assets.ensureMesh) || null,
    };
    // 「世界」面板里的官方 GameWorld 参数在脚本执行前生效，脚本仍可覆盖
    const meta = e.state.meta || {};
    const ws = meta.worldSettings || {};
    const worldKeys = ["gravity", "airFriction", "useOBB", "lightMode", "sunFrequency", "sunPhase",
      "fogColor", "fogStartDistance", "fogHeightOffset", "fogHeightFalloff", "fogUniformDensity", "maxFog",
      "rainDensity", "rainDirection", "rainSpeed", "rainInterference", "rainSizeLo", "rainSizeHi", "rainColor",
      "snowDensity", "snowSizeLo", "snowSizeHi", "snowFallSpeed", "snowSpinSpeed", "snowColor", "snowTexture",
      "drawDistance", "gamma", "globalLight", "skyType", "sunDirection", "sunLight", "lunarPhase",
      "skyLeftLight", "skyRightLight", "skyBottomLight", "skyTopLight", "skyFrontLight", "skyBackLight"];
    const vectorKeys = new Set(["sunDirection", "rainDirection"]);
    const rgbaKeys = new Set(["rainColor", "snowColor"]);
    const colorKeys = new Set(["fogColor", "sunLight", "skyLeftLight", "skyRightLight", "skyBottomLight", "skyTopLight", "skyFrontLight", "skyBackLight"]);
    for (const k of worldKeys) {
      const v = ws[k];
      if (v === undefined || v === null) continue;
      if (vectorKeys.has(k)) {
        const a = Array.isArray(v) ? v : [v.x, v.y, v.z];
        this[k] = new GameVector3(+a[0] || 0, +a[1] || 0, +a[2] || 0);
      } else if (rgbaKeys.has(k)) {
        this[k] = new GameRGBAColor(+(v.red ?? v.r) || 0, +(v.green ?? v.g) || 0, +(v.blue ?? v.b) || 0, +(v.alpha ?? v.a ?? 1));
      } else if (colorKeys.has(k)) {
        this[k] = new GameRGBColor(+(v.red ?? v.r) || 0, +(v.green ?? v.g) || 0, +(v.blue ?? v.b) || 0);
      } else this[k] = v;
    }
    if (meta.time != null) this.sunPhase = clamp(Number(meta.time) || 0, 0, 24000) / 24000;
    const amb = meta.ambientSound || {};
    // 官方这 5 个槽都是 GameSoundEffect 对象：半径/增益/音高必须留着，否则衰减与音量参数全丢
    const keep = (slot, cur) => {
      const s = GameRuntime.soundSpecOf(slot);
      if (s) return s;
      return slot && typeof slot === "object" ? { ...slot, sample: String(slot.sample || "") } : cur;
    };
    this.breakVoxelSound = keep(amb.breakVoxel, this.breakVoxelSound);
    this.placeVoxelSound = keep(amb.placeVoxel, this.placeVoxelSound);
    this.playerJoinSound = keep(amb.playerJoin, this.playerJoinSound);
    this.playerLeaveSound = keep(amb.playerLeave, this.playerLeaveSound);
    this.ambientSound = keep(amb.ambient, this.ambientSound);
    const weather = ws.initialWeather || meta.initialWeather;
    if (weather === "rain" && !(this.rainDensity > 0)) this.rainDensity = 0.75;
    else if (weather === "snow" && !(this.snowDensity > 0)) this.snowDensity = 0.7;
    else if (weather === "thunder") { if (!(this.rainDensity > 0)) this.rainDensity = 0.9; this.thunderDensity = 0.6; }
    this._camSaved = { pos: r.camera.position.clone(), quat: r.camera.quaternion.clone(), target: r.controls.target.clone(), fov: r.camera.fov };
    this.currentTick = 0;
    this._acc = 0;
    this._last = performance.now();
    r.setFirstPerson(false);
    r.controls.enabled = false;
    r.setBarriersVisible && r.setBarriersVisible(false);
    r.setMarkersVisible && r.setMarkersVisible(false);   // 编辑器的标记盒不进运行模式，见 stop()
    r.pushEnvironmentState && r.pushEnvironmentState();   // 退出时要还回去，见 renderer 里那段注释
    await this._buildRegistry();
    sanitizeModelGeometry(r.scene);
    await yieldToUi();
    this._client().attach();
    // 编辑器里摆好的触发区域：脚本执行前先注册，world.zones() 立刻能查到
    for (const z of (meta.zones || [])) {
      if (!z || z.enabled === false) continue;
      const b = z.bounds || (z.min && z.max ? { min: z.min, max: z.max } : null); // 官方是 bounds:{min,max}
      if (!b) continue;
      // 环境覆盖键（fog*/rain*/snow*/sky*）必须一起带上，否则区域环境永远不生效
      this._addZone(Object.assign({}, z, { bounds: b, min: b.min, max: b.max }));
    }
    if (r._zoneGroup) r._zoneGroup.visible = false;
    const sx = spawnIndex || [Math.floor(e.world.shape[0] / 2), 0, Math.floor(e.world.shape[2] / 2)];
    const spawn = this.spawnPoint ? this.spawnPoint.slice() : this._topAt(sx[0], sx[2]);
    this._createPlayer(spawn);
    if (player) this._applyPlayerMeta(player);
    this._setupHud();
    this._bindInput();
    document.body.classList.add("playing");
    const allScripts = scripts || [];
    const seenScripts = new Set(), uniqueScripts = [];
    for (const f of allScripts) {
      const key = f.path || f.name || "index.js";
      if (seenScripts.has(key)) continue;
      seenScripts.add(key);
      uniqueScripts.push(f);
    }
    this._scriptTable = uniqueScripts.map((f) => ({ name: f.name || "index.js", code: f.code || "", entry: f }));
    this._modules = new Map();
    this._moduleLoading = new Set();
    this._scriptClient = new Map();
    this._scriptJobs = new Set();
    this._remoteApi = null;
    consoleDiv(this.hud.console, "已载入 " + uniqueScripts.length + " 个脚本文件"
      + (allScripts.length > uniqueScripts.length ? "，忽略 " + (allScripts.length - uniqueScripts.length) + " 个重名副本" : ""), "info");
    // 出生点被纠正过一定要说：静默把人从天上挪到地面，作者会以为自己的坐标没生效
    if (this._spawnNotice) consoleDiv(this.hud.console, this._spawnNotice, "warn");
    // 官方包通过 scriptAssets.type 区分服务端/客户端，并且只有 index.js/clientIndex.js 是入口；
    // 其它文件由 require/import 按需加载。旧存档没有 entry 标记时按官方入口名推断，
    // 再退化为“全部执行”，避免把模块文件当入口重复跑。
    const hasEntryFlag = uniqueScripts.some((f) => f.entry);
    const canonicalEntry = (f) => /^(client)?index\.js$/i.test(f.name || "");
    const entryScripts = hasEntryFlag
      ? uniqueScripts.filter((f) => f.entry)
      : uniqueScripts.some(canonicalEntry) ? uniqueScripts.filter(canonicalEntry)
      : uniqueScripts;
    for (const f of entryScripts) {
      try {
        await Promise.race([
          this.runScript(f.name || "index.js", f.code || "", f),
          new Promise((resolve) => setTimeout(resolve, 8000)),
        ]);
      } catch { /* 单个脚本失败不应阻止整张图进入运行 */ }
      await yieldToUi();
    }
    await this._drainScriptJobs();
    this._firingPlayerJoin = true;
    try { this._channels.PlayerJoin.fire({ tick: 0, entity: this.playerEntity }); }
    finally {
      this._firingPlayerJoin = false;
      this._playerJoined = true;
    }
    if (this.playerJoinSound) this._playAt(this.playerJoinSound, this.playerEntity.position);
    this._syncAmbient();
    this._initNet();
    this._preloadShell(false);   // 菜单要在按下 Esc 的那一刻就在，不能现去加载
    this._channels.Tick.fire(this._tickEvent(0, false));
    this._oldOnRender = r.onRender;
    r.onRender = () => this._frame();
    if (r.prepareFirstFrame) await r.prepareFirstFrame();
    this.ready = true;
  }

  /** 进入运行时就预加载游玩菜单模块。
   *  @param {boolean} alsoOpen 加载完顺手把菜单打开——第一次按 Esc 时模块还没到就靠它。 */
  _preloadShell(alsoOpen) {
    if (this._shell) { if (alsoOpen) this._shell.toggle(this); return Promise.resolve(this._shell); }
    return import("./playshell.js").then((m) => {
      this._shell = m;
      if (alsoOpen && this.running) m.toggle(this);
      return m;
    }).catch(() => null);
  }

  /* ---------------- 联机：同一张图里的其他人 ---------------- */
  // 只有从社区详情页进来的那一路才联机。编辑器里的「运行」是作者自己的预览，
  // 开一条房间通道只会让人误以为别人看得见自己。
  _initNet() {
    const meta = window.__playMeta;
    this._netPeers = new Map();
    this._netEntTick = 0; this._netWorldSeq = 0;
    this._netEntOut = new Map(); this._netEntSeen = new Set();
    if (!meta || !meta.pubId || !window.__me) return;
    import("./net.js").then(({ connect }) => {
      if (!this.running) return;
      const count = () => {
        this._netN = this._netPeers.size + 1;
        window.__online = this._netN;
        const el = document.getElementById("hudOnline");
        if (el) el.textContent = this._netN > 1 ? this._netN + " 人在线" : "";
      };
      this._net = connect({
        pubId: meta.pubId,
        on: {
          welcome: (m) => {
            // 世界时间对齐：房间创建那一刻就是这张图的 tick 0。不种的话每个人
            // 都从 0 自己数，凡按 world.currentTick 计时的脚本（整点事件、昼夜、
            // 按 tick 刷新的道具）就会在两个人屏幕上错开——同一张图，两种玩法。
            // 两边机器时钟不一定同步，所以先用 now 估一次偏差，再按 t0 推起点。
            if (Number.isFinite(m.t0) && Number.isFinite(m.now)) {
              const skew = Date.now() - m.now;
              const elapsed = Date.now() - skew - m.t0;
              const tick = Math.floor(elapsed / TICK_MS);
              if (tick >= 0 && tick < 1e9) { this.currentTick = tick; this._acc = elapsed % TICK_MS; }
            }
            for (const p of m.peers || []) this._netSpawn(p);
            // 后进来的人要看到"已经被别人改过的世界"，而不是发布时的初始状态。
            if (m.world) { this._netWorldSeq = m.world.seq || 0; this._netApplyWorld(m.world); }
            count();
          },
          join: (m) => { this._netSpawn(m.peer); count(); this._chatLine(`${m.peer.name} 进来了`, "#9fd6a0", "sys"); },
          leave: (m) => { this._netDespawn(m.id); count(); },
          state: (m) => {
            const p = this._netPeers.get(m.id);
            if (p) {
              p.tx = m.p; p.ry = m.r;
              if (typeof m.a === "string" && m.a) { p.anim = m.a; p.ent._netAnim = m.a; }
              const mesh = typeof m.m === "string" ? m.m : "";
              const sc = Number(m.s); const hid = !!m.h;
              if (mesh !== p.mesh || sc !== p.meshScale || hid !== p.hidden) {
                p.mesh = mesh; p.meshScale = Number.isFinite(sc) ? sc : 1; p.hidden = hid;
                this._netApplyLook(p);
              }
            }
          },
          world: (m) => this._netApplyWorld(m),
          chat: (m) => this._netChat(m),
          throttle: (m) => this._chatLine(`说太快了，${m.wait} 秒后再发`, "#e0b968", "sys"),
          rejected: (m) => this._chatLine(`这条没发出去：${m.reason}`, "#ffb3b3", "sys"),
          status: (s) => {
            if (s.connected) {
              count();
              // 连上就先报一次坐标：否则别人在那 16ms 的间隔里看到的是你站在世界原点。
              const me = this.playerEntity;
              if (me) { const lk = this._lookCode(); this._net.state([me.position.x, me.position.y, me.position.z], me._obj.rotation.y, lk.a, lk); }
            } else if (s.closed && this._netPeers.size) this._chatLine("与房间的连接断了，正在重连…", "#e0b968", "sys");
          },
        },
      });
      count();
    }).catch(() => { this._net = null; });
  }

  _netSpawn(p) {
    if (!p || !p.id || this._netPeers.has(p.id) || !this.playerEntity) return;
    const here = this.playerEntity.position;
    // 刚进来的人还没来得及报坐标，服务端给的就是 [0,0,0]。真把分身摆到世界原点，
    // 他会正好长在相机里——先摆在出生点附近，等第一条 state 来了再插值过去。
    const raw = Array.isArray(p.p) ? p.p.map(Number) : [];
    const at = (raw.length === 3 && raw.every((v) => Number.isFinite(v)) && raw.some((v) => v !== 0))
      ? raw : [here.x, here.y, here.z];
    // 标签用 netplayer 而不是 player：地图脚本普遍拿 "player" 查玩家，
    // 把别人的分身也标成 player 会让每个脚本都以为场上全是玩家，玩法直接错掉。
    const ent = this._makeEntity({ id: "net:" + p.id, tags: ["netplayer"], position: at, bounds: [0.3, 0.9, 0.3], collides: false });
    ent.fixed = true; ent.gravity = false;
    ent.showEntityName = true; ent.customName = String(p.name || "玩家").slice(0, 20);
    const avatar = makeAvatar(p.skin);
    avatar.rotation.y = Math.PI;
    avatar.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    ent._obj.add(avatar);
    // 必须挂到 ent._avatar：_updateAvatar 是按这个字段找骨架的。以前只 add 进 _obj
    // 就完事，于是别人的分身从头到尾一根手指都没动过——联机时"我走路他站着"就是这么来的。
    ent._avatar = avatar;
    // 别人穿的是骨骼皮肤时同样要换下来：联机传的是账号皮肤整份记录，
    // 只认经典人偶的话，机甲只有作者自己看得见，队友看到的还是默认小人。
    if (p.skin && p.skin.kind === "rig" && p.skin.model) this._mountRig(ent, p.skin, avatar);
    ent._netAnim = typeof p.a === "string" && p.a ? p.a : "idle";
    ent._obj.rotation.y = Number(p.r) || 0;
    const peer = { ent, tx: at.slice(), ry: 0, anim: ent._netAnim,
      mesh: typeof p.m === "string" ? p.m : "", meshScale: Number(p.s) || 1, hidden: !!p.h };
    this._netPeers.set(p.id, peer);
    // 同伴可能一进来就在开车（后加入的人）：外观要照抄，不能先给他一具人偶再等下一条包
    if (peer.mesh || peer.hidden) this._netApplyLook(peer);
  }

  _netDespawn(id) {
    const p = this._netPeers && this._netPeers.get(id);
    if (!p) return;
    this._netPeers.delete(id);
    p.ent.destroy();
  }

  /** 我这会儿在做什么动作：联机时跟坐标一起报出去。
   *  值直接用官方那两个枚举的字符串（walk / run / crouch / fly / swim / jump /
   *  jump2 / fall），最长 5 个字符，服务端那 12 字符的截断够用，也不另造一套词表。
   *  不报就等于让别人看见一个"在平移但四肢不动"的假人。 */
  _animCode() {
    const p = this.player;
    if (!p) return "idle";
    if (p.moveState === GamePlayerMoveState.FLYING || p.moveState === GamePlayerMoveState.SWIM) return p.moveState;
    return (this._grounded ? p.walkState : p.moveState) || "idle";
  }
  /** 我这会儿长什么样：动作码 + 当前网格 + 网格缩放 + 本体是否隐藏。
   *  赛车模板会把 entity.mesh 换成汽车、player.invisible 设成 true、meshScale 调到 1/16。
   *  这三样全是本地状态，不报出去的话同伴看到的不是你的车，而是一具悬在车位置上的
   *  裸人偶——"两个人进赛车图就崩坏"崩的是这个，不是物理。 */
  _lookCode() {
    const ent = this.playerEntity, p = this.player;
    if (!ent || !p) return { a: "idle", m: "", s: 1, h: false };
    const mesh = String(ent._meshName || "").replace(/^.*[\\/]/, "").replace(/\.(vb|vox|glb|gltf|fbx|obj)$/i, "");
    const raw = ent._meshScaleV ? Number(ent._meshScaleV.x) : 1;
    return {
      a: this._animCode(),
      m: mesh.slice(0, 48),
      s: Number.isFinite(raw) ? Math.round(Math.min(20, Math.max(0.01, raw)) * 1000) / 1000 : 1,
      h: !!p.invisible,
    };
  }
  /** 把同伴报来的外观套到他那个分身上。只在真的变了时才重建网格：
   *  每条状态包（约 80ms 一条）都 clone 一次车壳会把主线程吃光。 */
  _netApplyLook(peer) {
    const ent = peer.ent;
    if (!ent || !ent._obj) return;
    const want = peer.mesh || "";
    if (ent._netLook !== want) {
      ent._netLook = want;
      this._setMesh(ent, want ? "mesh/" + want + ".vb" : "");
    }
    const sc = peer.meshScale || 1;
    if (!ent._meshScaleV || Math.abs(ent._meshScaleV.x - sc) > 1e-4) {
      ent._meshScaleV = new GameVector3(sc, sc, sc);
      this._applyMeshTransform(ent);
    }
    const hide = !!peer.hidden;
    if (ent._netHide !== hide) {
      // 本体隐藏只看 player.invisible：赛车那种"上车即隐身"就是要让人偶消失、只剩车壳。
      // 之前写成 !hide || !!mesh，等于"有载具就偏要把人偶也摆出来"，正好反了。
      ent._netHide = hide;
      if (ent._avatar) ent._avatar.visible = !hide;
    }
  }
  _netStep(dt) {
    if (!this._net) return;
    const k = Math.min(1, dt * 12);
    for (const peer of this._netPeers.values()) {
      if (!peer.tx) continue;
      const e = peer.ent;
      e.position.x += (peer.tx[0] - e.position.x) * k;
      e.position.y += (peer.tx[1] - e.position.y) * k;
      e.position.z += (peer.tx[2] - e.position.z) * k;
      // 角度归一化不能用 while 减 2π：peer.ry 来自网线，一旦是 Infinity（或本地
      // rotation.y 被某步算成 Infinity），d 永远大于 π，这一帧就把主线程锁死到永远——
      // 表现是"联机进图后整个页面再也不响应"。atan2 是 O(1) 且对任何有限值都收敛。
      const cur = e._obj.rotation.y;
      const raw = peer.ry - (Number.isFinite(cur) ? cur : 0);
      e._obj.rotation.y = Number.isFinite(raw) ? e._obj.rotation.y + Math.atan2(Math.sin(raw), Math.cos(raw)) * k : cur;
    }
    // 一个人的时候也要报坐标：新进来的人看的是服务端记着的"你刚才在哪"，
    // 不报就等于让所有人第一次看见你都站在世界原点。
    // 客户端自己先按 80ms 掐一次：服务端也会掐，但没必要把 60Hz 的包白送上去。
    const me = this.playerEntity;
    if (me && performance.now() - (this._netSentAt || 0) > 80) {
      this._netSentAt = performance.now();
      const look = this._lookCode();
      this._net.state([me.position.x, me.position.y, me.position.z], me._obj.rotation.y, look.a, look);
    }
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.ready = false;
    this.paused = false;
    const e = this.e, r = e.renderer;
    this._stopWorldIngress();
    if (this._net) { this._net.close(); this._net = null; }
    // 从菜单里点"退出"时菜单还开着；不关掉的话下一次进运行，
    // 屏幕上杵着一个上一层留下的菜单，而且它会吃掉所有点击。
    if (this._shell) this._shell.close();
    for (const id of [...this._netPeers.keys()]) this._netDespawn(id);
    this._channels.PlayerLeave.fire({ tick: this.currentTick, entity: this.playerEntity });
    r.onRender = this._oldOnRender || null;
    if (this._camSaved) {
      r.camera.position.copy(this._camSaved.pos);
      r.camera.quaternion.copy(this._camSaved.quat);
      r.camera.fov = this._camSaved.fov;
      r.camera.updateProjectionMatrix();
      r.controls.target.copy(this._camSaved.target);
      r.controls.update();
      this._camSaved = null;
    }
    this._unbindInput();
    for (const ent of this.entities) ent._dispose && ent._dispose();
    for (const [object, visible] of this._hidExternals || []) object.visible = visible;
    this._hidExternals = new Map();
    for (const [object, visible] of this._extHiddenChildren || []) object.visible = visible;
    this._extHiddenChildren = new Map();
    this.entities = [];
    this.zones = [];
    this.animations.length = 0;
    this._timers.clear();
    for (const s of this._sounds) { try { s._audio && s._audio.pause(); } catch {} }
    this._sounds.clear();
    this.player = null;
    this.playerEntity = null;
    this._collisions.length = 0;
    document.exitPointerLock && document.exitPointerLock();
    document.body.classList.remove("playing");
    r.controls.enabled = true;
    r.setBarriersVisible && r.setBarriersVisible(true);
    r.setMarkersVisible && r.setMarkersVisible(true);
    r.setUnderwater && r.setUnderwater(false);
    this._stopAmbient();
    if (r._zoneGroup) r._zoneGroup.visible = true;
    this._teardownHud();
    if (this._cliApi) { this._cliApi.teardown(); this._cliApi = null; } // 脚本建的 UI 不跨次运行残留
    r.setWeather({ rain: 0, snow: 0, thunder: 0 });
    r.setColorLUT("");
    this._appliedLut = "";
    r.popEnvironmentState && r.popEnvironmentState();   // 先把雾还回编辑器的状态，再让它按原值重算
    e.applyTerrain();
  }

  /* ---------------- 实体注册 ---------------- */
  async _buildRegistry() {
    const e = this.e;
    for (const ent of this.entities) ent._dispose && ent._dispose();
    this.entities = [];
    // 官方 entitiesTree：场景模型即实体。id 用实体名（脚本以 #名称 选择、并从名字里取序号），
    // bounds 是「半径」= 树里的完整包围盒 × scale ÷ 2。
    const mk = (d, obj) => {
      const sv = Array.isArray(d.scaleVec || d.scale) ? (d.scaleVec || d.scale) : [d.scale ?? 1, d.scale ?? 1, d.scale ?? 1];
      const b = d.bounds || [0, 0, 0];
      const ent = this._makeEntity({
        id: d.name || d.id, tags: d.tags, position: d.position || d.pos,
        bounds: [Math.max(0.05, (b[0] * sv[0]) / 2), Math.max(0.05, (b[1] * sv[1]) / 2), Math.max(0.05, (b[2] * sv[2]) / 2)],
        collides: !!d.collision, obj,
        mass: d.mass, friction: d.friction, restitution: d.restitution,
      });
      ent._editorModel = obj && d.object === obj ? d : null;
      ent._editorHidden0 = !!(d.hidden || d.meshInvisible);
      ent.gravity = !!d.gravity; ent.fixed = !!d.fixed;
      const seedOrientation = Array.isArray(d.orientation) ? d.orientation : [0, 0, 0, 1];
      ent._seedScale = new GameVector3(sv[0], sv[1], sv[2]);
      ent._seedOrientation = new GameQuaternion(seedOrientation[3] ?? 1, seedOrientation[0] || 0, seedOrientation[1] || 0, seedOrientation[2] || 0);
      // 编辑器场景模型的根节点已经带着实体 scale/orientation；运行时网格层不能再乘一遍。
      if (obj) { ent.meshScale.set(1, 1, 1); ent.meshOrientation.set(1, 0, 0, 0); }
      // 开了碰撞就用真实网格包围盒当物理盒（资产枢轴已归一，量出来的就是看到的），
      // 否则树里的 bounds 与网格尺寸不一致，视觉上会「穿过方块」
      if (Array.isArray(d.anchorOffset)) {
        ent.anchorOffset.set(d.anchorOffset[0], d.anchorOffset[1], d.anchorOffset[2]);
      } else if (obj && obj.isObject3D && !(Array.isArray(d.bounds) && d.bounds.some((v) => +v > 0))) {
        try {
          obj.updateWorldMatrix(true, true);
          const box = new THREE.Box3().setFromObject(obj);
          const c = box.getCenter(new THREE.Vector3()), sz = box.getSize(new THREE.Vector3());
          if (isFinite(sz.x) && sz.x > 0) {
            ent.bounds.set(Math.max(0.05, sz.x / 2), Math.max(0.05, sz.y / 2), Math.max(0.05, sz.z / 2));
            ent.anchorOffset.set(c.x - ent.position.x, sz.y / 2, c.z - ent.position.z);
          } else if (d.collision) {
            ent.anchorOffset.set(0, ent.bounds.y, 0);
          }
        } catch { if (d.collision) ent.anchorOffset.set(0, ent.bounds.y, 0); }
      }
      ent.meshInvisible = d.meshInvisible === true;
      ent.meshEmissive = d.emissive ?? 0; ent.meshMetalness = d.metalness ?? 0; ent.meshShininess = d.shininess ?? 0;
      if (Array.isArray(d.tint)) ent.meshColor = new GameRGBAColor(d.tint[0] / 255, d.tint[1] / 255, d.tint[2] / 255, (d.tint[3] ?? 255) / 255);
      if (d.damage && d.damage.enabled) {
        ent.enableDamage = true; ent.hp = d.damage.hp ?? 100; ent.maxHp = d.damage.maxHp ?? 100;
        ent.showHealthBar = d.damage.showHealth !== false;
        ent.showDamage = d.damage.showDamage !== false;
      }
      if (d.sound) {
        for (const [slot, field] of [["chat", "chatSound"], ["hurt", "hurtSound"], ["die", "dieSound"], ["interact", "interactSound"]]) {
          const sp = GameRuntime.soundSpecOf(d.sound[slot]);
          if (sp) ent[field] = sp;
        }
      }
      const ps = GameRuntime.particleFrom(d.particle);
      if (ps) {
        ent.particleRate = ps.rate; ent.particleRateSpread = ps.rateSpread;
        ent.particleLimit = ps.limit; ent.particleLifetime = ps.lifetime;
        ent.particleLifetimeSpread = ps.lifetimeSpread; ent.particleDamping = ps.damping;
        ent.particleAcceleration = toVec3(ps.acceleration); ent.particleNoise = ps.noise;
        ent.particleNoiseFrequency = ps.noiseFrequency;
        ent.particleVelocity = toVec3(ps.velocity); ent.particleVelocitySpread = toVec3(ps.velocitySpread);
        ent.particleSizeSpread = ps.sizeSpread;
        if (ps.color.length) ent.particleColor = ps.color;
        if (ps.size.length) ent.particleSize = ps.size;
      }
      ent.mesh = d.meshName || d.mesh || "";
      ent._defaultMotionId = d.defaultMotionId || "";
      return ent;
    };
    const models = (e.state.models || []).filter((m) => m.meshName || m.tags?.length || m.entId);
    for (let i = 0; i < models.length; i += 8) {
      for (const m of models.slice(i, i + 8)) {
        mk({ ...m, position: m.object ? [m.object.position.x, m.object.position.y, m.object.position.z] : m.pos }, m.object || null);
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const modelNames = new Set(models.map((m) => m.name || m.entId));
    const markers = (e.state.entities || []).filter((d) => !modelNames.has(d.name || d.id));
    for (let i = 0; i < markers.length; i += 16) {
      for (const d of markers.slice(i, i + 16)) mk(d, null);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  _makeEntity(cfg = {}) {
    const rt = this, r = this.e.renderer;
    const pos = toVec3(cfg.position || cfg.pos, new GameVector3(...rt._topAt(8, 8)));
    if (![pos.x, pos.y, pos.z].every(Number.isFinite)) {
      const top = rt._topAt(8, 8);
      pos.set(top[0] + 0.5, top[1] + 0.02, top[2] + 0.5);
    }
    const ent = {
      id: cfg.id != null ? String(cfg.id) : "ent" + rt.entities.length,
      position: pos,
      velocity: toVec3(cfg.velocity, new GameVector3()),
      bounds: toVec3(cfg.bounds, new GameVector3(1, 1, 1)),
      mass: cfg.mass ?? 1, friction: cfg.friction ?? 0, restitution: cfg.restitution ?? 0,
      collides: cfg.collides !== false, gravity: cfg.gravity !== false, fixed: cfg.fixed === true,
      contactForce: new GameVector3(),
      meshInvisible: false, meshColor: new GameRGBAColor(1, 1, 1, 1), meshMetalness: 0,
      meshEmissive: 0, meshShininess: 0, anchorOffset: new GameVector3(),
      meshScale: new GameVector3(1 / 64, 1 / 64, 1 / 64),
      meshOrientation: new GameQuaternion(), meshOffset: new GameVector3(),
      enableDamage: false, showHealthBar: true, showDamage: true, hp: cfg.hp ?? 100, maxHp: cfg.maxHp ?? 100,
      enableInteract: !!cfg.enableInteract, interactColor: new GameRGBColor(0, 1, 0),
      interactHint: cfg.interactHint || "", interactRadius: cfg.interactRadius ?? 16,
      showEntityName: !!cfg.showEntityName, customName: cfg.customName || "",
      nameRadius: cfg.nameRadius ?? 24, nameColor: new GameRGBColor(1, 1, 1),
      chatSound: null, hurtSound: null, dieSound: null, interactSound: null,
      particleRate: 0, particleRateSpread: 0, particleLimit: 100,
      particleColor: [new GameRGBColor(1, 1, 1), new GameRGBColor(1, 1, 1), new GameRGBColor(1, 1, 1), new GameRGBColor(1, 1, 1), new GameRGBColor(1, 1, 1)],
      particleSize: [1, 1, 1, 1, 1], particleSizeSpread: 0, particleLifetime: 10, particleLifetimeSpread: 0,
      particleVelocity: new GameVector3(), particleVelocitySpread: new GameVector3(),
      particleDamping: 0, particleAcceleration: new GameVector3(), particleNoise: 0,
      particleNoiseFrequency: 1, particleTarget: null, particleTargetWeight: 0,
      destroyed: false, isPlayer: false, player: undefined,
      _netIndex: this._entNetIndex = (this._entNetIndex || 0) + 1,
      _tags: new Set(cfg.tags || []), _obj: cfg.obj || null, _external: !!cfg.obj,
      _entityContacts: [], _voxelContacts: [], _fluidContacts: [],
      _prevVoxelContacts: [], _prevFluidContacts: [],
    };
    Object.setPrototypeOf(ent, GameEntity.prototype);
    if (!ent._obj) {
      const g = new THREE.Group();
      g.visible = false;
      r.scene.add(g);
      ent._obj = g;
    }
    ent._channels = attachChannels(ent, ["Destroy", "TakeDamage", "Die", "Click", "EntityContact", "EntitySeparate",
      "VoxelContact", "VoxelSeparate", "FluidEnter", "FluidLeave", "Interact"]);
    ent.tags = () => [...ent._tags];
    ent.addTag = (t) => ent._tags.add(t);
    ent.removeTag = (t) => ent._tags.delete(t);
    ent.hasTag = (t) => ent._tags.has(t);
    ent.destroy = () => {
      if (ent.destroyed) return;
      ent.destroyed = true;
      ent._dispose();
      rt.entities = rt.entities.filter((x) => x !== ent);
      rt._channels.EntityDestroy.fire({ tick: rt.currentTick, entity: ent });
      ent._channels.Destroy.fire({ tick: rt.currentTick, entity: ent });
    };
    ent._dispose = () => {
      if (ent._points) { r.scene.remove(ent._points); ent._points.geometry.dispose(); ent._points.material.dispose(); ent._points = null; }
      rt.tags && rt.tags.remove(ent);
      if (!ent._obj) return;
      if (ent._external) {
        if (!rt.running) {
          if (ent._meshHolder && !ent._meshDirect) {
            ent._meshHolder.removeFromParent();
            ent._meshHolder = null; ent._meshOffsetNode = null;
          }
          if (ent._editorModel) ent._editorModel.hidden = ent._editorHidden0;
          const batched = ent._obj.userData && ent._obj.userData.batched;
          ent._obj.visible = batched ? false : !(ent._obj.userData && ent._obj.userData.marker) && !ent._editorHidden0;
          return;
        }
        // 编辑器合批里的模型由 batch slot 隐藏；运行期销毁只隐藏当前这一份。
        if (ent._editorModel && ent._obj.userData && ent._obj.userData.batched) {
          ent._editorModel.hidden = this.running ? true : ent._editorHidden0;
          return;
        }
        // 外部对象属于编辑器场景，运行期 destroy 只隐藏，退出时按原可见性恢复。
        rt._hidExternals = rt._hidExternals || new Map();
        if (!rt._hidExternals.has(ent._obj)) rt._hidExternals.set(ent._obj, ent._obj.visible);
        ent._obj.visible = false;
        return;
      }
      if (ent._obj.parent) ent._obj.parent.remove(ent._obj);
    };
    ent.hurt = (amount, options) => {
      if (!ent.enableDamage) return;   // 官方：未开伤害的实体不受伤害
      ent.hp = Math.max(0, ent.hp - (amount || 0));
      const ev = {
        tick: rt.currentTick, entity: ent, damage: amount,
        attacker: (options && options.attacker) || null, damageType: (options && options.damageType) || "",
      };
      ent._channels.TakeDamage.fire(ev);
      rt._channels.TakeDamage.fire(ev);
      if (ent.showDamage && amount > 0 && rt.tags) rt.tags.float(ent, "-" + Math.round(amount), 900);
      rt._playAt(ent.hurtSound, ent.position);
      if (ent.hp <= 0) {
        if (ent.player) ent.player.dead = true;
        const dev = { tick: rt.currentTick, entity: ent, attacker: ev.attacker, damageType: ev.damageType };
        ent._channels.Die.fire(dev);
        rt._channels.Die.fire(dev);
        rt._playAt(ent.dieSound, ent.position);
        // 官方 doImmediateRespawn：开了就直接在出生点复活，不再停在死亡遮罩
        if (ent.player && rt.gameRules.doImmediateRespawn !== false) rt._respawn("死亡");
      }
    };
    ent.heal = (amount) => { ent.hp = Math.min(ent.maxHp, ent.hp + (amount || 0)); };
    ent.lookAt = (target, axis = "Y", up) => {
      const t = toVec3(target);
      const dir = new THREE.Vector3(t.x - ent.position.x, axis === "Y" ? 0 : t.y - ent.position.y, t.z - ent.position.z);
      if (dir.lengthSq() < 1e-8) return;
      ent._obj.rotation.set(0, Math.atan2(dir.x, dir.z), 0);
      ent._lookYaw = Math.atan2(dir.x, dir.z);
    };
    ent.rotateLocal = (local, axis, rad) => {
      const v = toVec3(local);
      const tv = new THREE.Vector3(v.x, v.y, v.z).applyAxisAngle(
        new THREE.Vector3(axis === "X" ? 1 : 0, axis === "Y" ? 1 : 0, axis === "Z" ? 1 : 0), rad);
      ent.position.set(tv.x, tv.y, tv.z);
    };
    ent.scaleLocal = (local, vec) => {
      const v = toVec3(local), s = toVec3(vec);
      ent.position.set(v.x * s.x, v.y * s.y, v.z * s.z);
    };
    ent.sound = (spec) => rt._makeSound(spec, ent);
    ent.say = (message, options) => rt._floatSay(ent, message, options);
    ent.animate = (keyframes, playback) => rt._animate(ent, keyframes, playback, "entity");
    ent.getAnimations = () => rt.animations.filter((a) => a.target === ent);
    ent.motion = makeMotionController(ent, rt);
    if (rt.entities.length >= ENTITY_QUOTA) return ent;
    // mesh* 外观属性必须有 setter：官方语义是「赋值即时反映到画面」，
    // 光靠换 mesh / 改 scale 时才顺带刷一次材质，脚本里 entity.meshColor = ... 就不会生效。
    ent._meshColorV = ent.meshColor;
    ent._meshScaleV = ent.meshScale;
    ent._meshOriQ = ent.meshOrientation;
    ent._meshOffV = ent.meshOffset;
    for (const k of ["meshMetalness", "meshEmissive", "meshShininess"]) ent["_mm_" + k] = ent[k];
    for (const k of ["mesh", "meshInvisible", "meshScale", "meshOrientation", "meshOffset",
      "meshColor", "meshMetalness", "meshEmissive", "meshShininess"]) {
      Object.defineProperty(ent, k, propFor(k, ent, rt));
    }
    // 官方只读接触数组：entityContacts / voxelContacts / fluidContacts
    Object.defineProperty(ent, "entityContacts", { get: () => ent._entityContacts, configurable: true });
    Object.defineProperty(ent, "voxelContacts", { get: () => ent._voxelContacts, configurable: true });
    Object.defineProperty(ent, "fluidContacts", { get: () => ent._fluidContacts, configurable: true });
    rt._initParticles(ent);
    rt.tags && rt.tags.ensure(ent);
    rt.entities.push(ent);
    rt._channels.EntityCreate.fire({ tick: rt.currentTick, entity: ent });
    if (cfg.mesh) ent.mesh = cfg.mesh;
    return ent;
  }

  /* ---------------- 玩家 ---------------- */
  _createPlayer(spawn) {
    const rt = this, e = this.e;
    const ent = this._makeEntity({
      id: "player", tags: ["player"],
      position: [spawn[0] + 0.5, spawn[1] + 0.02, spawn[2] + 0.5],
      bounds: [0.3, 0.9, 0.3], collides: true,
    });
    ent.isPlayer = true;
    ent.fixed = true;
    const saved = (e.state.meta && e.state.meta.player) || {};
    const p = {
      // 昵称优先用社区账号的名字：玩家在广场、评论、头顶看到的必须是同一个称呼。
      name: (window.__me && window.__me.name) || saved.name || "玩家",
      nameFromAccount: !!(window.__me && window.__me.name),
      userId: (window.__me && window.__me.id) || "local-player",
      userKey: (window.__me && window.__me.id) || "local-player", boxId: "0",
      avatar: (window.__me && window.__me.avatar) || "",
      url: new URL(location.href),
      spawnPoint: new GameVector3(spawn[0] + 0.5, spawn[1], spawn[2] + 0.5),
      movementBounds: new GameBounds3(new GameVector3(-50, -50, -50),
        new GameVector3(e.world.shape[0] + 50, e.world.shape[1] + 50, e.world.shape[2] + 50)),
      facingDirection: new GameVector3(0, 0, -1),
      scale: 1, color: new GameRGBColor(0.95, 0.76, 0.49), metalness: 0, emissive: 0, shininess: 0,
      invisible: false, showName: true, showIndicator: false, colorLUT: "",
      dead: false,
      canFly: false, flying: false, spectator: false,
      enableJump: true, enableDoubleJump: true, enableCrouch: true, enable3DCursor: false,
      enableAction0: true, enableAction1: true,
      walkSpeed: PLAYER_DEFAULTS.walkSpeed, walkAcceleration: PLAYER_DEFAULTS.walkAcceleration,
      runSpeed: PLAYER_DEFAULTS.runSpeed, runAcceleration: PLAYER_DEFAULTS.runAcceleration,
      crouchSpeed: PLAYER_DEFAULTS.crouchSpeed, crouchAcceleration: PLAYER_DEFAULTS.crouchAcceleration,
      flySpeed: PLAYER_DEFAULTS.flySpeed, flyAcceleration: PLAYER_DEFAULTS.flyAcceleration,
      swimSpeed: PLAYER_DEFAULTS.swimSpeed, swimAcceleration: PLAYER_DEFAULTS.swimAcceleration,
      jumpPower: PLAYER_DEFAULTS.jumpPower, jumpSpeedFactor: PLAYER_DEFAULTS.jumpSpeedFactor,
      jumpAccelerationFactor: PLAYER_DEFAULTS.jumpAccelerationFactor, doubleJumpPower: PLAYER_DEFAULTS.doubleJumpPower,
      moveState: GamePlayerMoveState.FALL, walkState: GamePlayerWalkState.NONE,
      swapInputDirection: false, reverseInputDirection: GameInputDirection.NONE, disableInputDirection: GameInputDirection.NONE,
      walkButton: false, runButton: false, crouchButton: false, jumpButton: false, doubleJumpButton: false, flyButton: false,
      action0Button: false, action1Button: false,
      cameraMode: GameCameraMode.FOLLOW, cameraEntity: ent, cameraTarget: new GameVector3(),
      cameraUp: new GameVector3(0, 1, 0), cameraPosition: new GameVector3(),
      cameraFreezedAxis: GameCameraFreezedAxis.NONE,
      cameraFovY: PLAYER_DEFAULTS.cameraFovY, cameraDistance: PLAYER_DEFAULTS.cameraDistance,
      cameraFrameSubject: true,
      cameraYaw: 0, cameraPitch: 0, freezedForwardDirection: null,
      muted: false, music: { _sample: "", get sample() { return this._sample; }, set sample(v) { this._sample = v; rt._setMusic(v); } },
      gamepad: {
        joystickBackground: "", joystickController: "", flyButton: "", flyingBackground: "",
        flyingController: "", jump: "", crouch: "", actionA: "", actionB: "",
      },
      jumpSound: null, doubleJumpSound: null, landSound: null, crouchSound: null, stepSound: null,
      swimSound: null, action0Sound: null, action1Sound: null, enterWaterSound: null, leaveWaterSound: null,
      startFlySound: null, stopFlySound: null, spawnSound: null,
      skin: {}, skinInvisible: Object.fromEntries(Object.values(GameBodyPart).map((p) => [p, false])),
      _entity: ent,
    };
    p.isPlayer = true;
    p._channels = attachChannels(p, ["Chat", "Press", "Release", "Respawn", "KeyDown", "KeyUp"]);
    p.directMessage = (message) => rt._chatLine("我 " + message, "#fff7d6");
    p.dialog = (params) => rt._dialog(params || {});
    p.cancelDialogs = () => rt._closeDialog();
    p.forceRespawn = () => rt._respawn("手动");
    p.sound = (spec) => rt._makeSound(spec, ent);
    p.playSound = (spec) => rt._makeSound(typeof spec === "string" ? { sample: spec } : spec, ent);
    p.say = (message, options) => rt._floatSay(ent, message, options);
    p.setCameraYaw = (v) => { rt._tYaw = +v || 0; };
    p.setCameraPitch = (v) => { rt._tPitch = clamp(+v || 0, -1.52, 1.52); };
    p.teleport = (pos) => { const v = toVec3(pos); ent.position.set(v.x, v.y, v.z); rt._vy = 0; rt._prevP = null; };
    p.setRespawnPoint = (pos) => { p.spawnPoint = toVec3(pos).clone(); };
    p.animate = (keyframes, playback) => rt._animate(p, keyframes, playback, "player");
    p.getAnimations = () => rt.animations.filter((a) => a.target === p);
    p.kick = () => rt.toast("本地单人运行，无法移出玩家");
    p.link = () => {};
    p.share = (c) => rt.toast("分享内容：" + String(c).slice(0, 40));
    p.openMarketplace = () => {};
    p.getMiaoShells = () => Promise.resolve(0);
    p.openUserProfileDialog = () => {};
    p.querySocial = () => Promise.resolve([]);
    p.querySocialStatistic = () => Promise.resolve({});
    // —— 可穿戴物品：官方 GameWearable 挂在人偶部位挂点上，跟着角色一起动 ——
    p._wearables = [];
    p.skin = Object.fromEntries(BODY_PARTS.map((k) => [k, null]));
    p.wearables = (bodyPart) => p._wearables.filter((w) => !bodyPart || w.bodyPart === bodyPart);
    p.addWearable = (spec) => {
      const s = spec || {};
      const part = BODY_PARTS.includes(s.bodyPart) ? s.bodyPart : GameBodyPart.TORSO;
      const parts = ent._avatar && ent._avatar.userData.parts;
      const anchor = parts && parts[PART_SLOT[part]];
      if (!anchor) return null;
      const holder = new THREE.Group();
      const base = String(s.mesh || "").replace(/^.*[\\/]/, "").replace(/\.(vb|gltf|glb)$/i, "");
      const asset = base && this.assets.meshes ? this.assets.meshes[base] : null;
      if (asset && asset.object) holder.add(asset.object.clone(true));
      else holder.add(new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.22, 0.22), new THREE.MeshLambertMaterial({ color: 0xffffff })));
      // 官方可穿戴缩放以 1/16 格为单位，和实体 meshScale 的 1/64 不是同一口径。
      const sc = toVec3(s.scale, new GameVector3(1, 1, 1));
      holder.scale.set(sc.x / 16, sc.y / 16, sc.z / 16);
      const off = toVec3(s.offset);
      holder.position.set(off.x, off.y, off.z);
      const o = s.orientation;
      if (o) holder.quaternion.set(o.x || 0, o.y || 0, o.z || 0, o.w == null ? 1 : o.w);
      const col = s.color == null ? null : rgbOf(s.color);
      holder.traverse((m) => {
        if (!m.isMesh || !m.material) return;
        m.castShadow = true;
        m.material = m.material.clone();
        if (col) m.material.color.setRGB(clamp01(col.red), clamp01(col.green), clamp01(col.blue));
        if (typeof s.emissive === "number" && m.material.emissive) m.material.emissive.setScalar(clamp01(s.emissive));
        if (typeof s.metalness === "number" && "metalness" in m.material) m.material.metalness = clamp01(s.metalness);
        if (typeof s.shininess === "number" && "shininess" in m.material) m.material.shininess = clamp01(s.shininess) * 100;
      });
      anchor.add(holder);
      const w = {
        player: p, bodyPart: part, mesh: s.mesh || "", color: s.color || null, emissive: s.emissive ?? 0,
        metalness: s.metalness ?? 0, shininess: s.shininess ?? 0, orientation: o || null,
        scale: s.scale || null, offset: s.offset || null, _obj: holder, _anchor: anchor,
      };
      w._color = rgbaOf(s.color, new GameRGBAColor(1, 1, 1, 1));
      Object.defineProperty(w, "color", {
        get: () => w._color,
        set: (v) => {
          w._color = rgbaOf(v, w._color);
          holder.traverse((m) => { if (m.isMesh && m.material && m.material.color) m.material.color.setRGB(w._color.red, w._color.green, w._color.blue); });
        },
        configurable: true, enumerable: true,
      });
      w._scale = toVec3(s.scale, new GameVector3(1, 1, 1));
      Object.defineProperty(w, "scale", {
        get: () => w._scale,
        set: (v) => { w._scale = toVec3(v, w._scale); holder.scale.set(w._scale.x / 16, w._scale.y / 16, w._scale.z / 16); },
        configurable: true, enumerable: true,
      });
      w.remove = () => p.removeWearable(w);
      p._wearables.push(w);
      return w;
    };
    p.removeWearable = (w) => {
      const i = p._wearables.indexOf(w);
      if (i < 0) return;
      p._wearables.splice(i, 1);
      if (w && w._obj && w._obj.parent) w._obj.parent.remove(w._obj);
    };
    p.setSkinByName = (name) => {
      const v = name == null ? null : String(name);
      for (const k of BODY_PARTS) p.skin[k] = v;
      rt._applySkinLook(p, ent);
    };
    p.resetToDefaultSkin = () => {
      for (const k of BODY_PARTS) p.skin[k] = null;
      rt._applySkinLook(p, ent);
    };
    p.clearSkin = () => {
      for (const k of BODY_PARTS) p.skin[k] = null;
      for (const k of BODY_PARTS) p.skinInvisible[k] = false;
      rt._applySkinLook(p, ent);
    };
    // 官方 PlayerNavigator 是脚本侧事件总线（事件类型 "message"）
    const navL = new Map();
    p.navigator = {
      addEventListener: (type, fn) => { const a = navL.get(type) || []; a.push(fn); navL.set(type, a); },
      emitEvent: (type, value) => {
        for (const fn of (navL.get(type) || []).slice()) rt._guard("navigator", () => fn({ data: value }));
      },
      dispatchEvent: (type, value) => p.navigator.emitEvent(type, value),
    };
    p.runCommand = (cmd) => rt._runCommand(cmd);
    ent.player = p;
    this.player = p;
    this.playerEntity = ent;
    // 默认角色外观（官方第三人称下玩家以可见角色呈现）。
    // 地图那套要读存档里的 saved.skin：p.skin 此刻还是刚清空的 18 个槽，
    // 「设为本图默认」的皮肤要到 _applyPlayerMeta 才落到 p.skin 上。
    this._mountAvatar(ent, this._skinLook(saved.skin));
    ent._obj.position.set(ent.position.x, ent.position.y, ent.position.z);
    this._meshForPlayer = null;
    this._yaw = 0; this._pitch = DEFAULT_PITCH; this._tYaw = 0; this._tPitch = DEFAULT_PITCH;
    this._vy = 0; this._grounded = false; this._coyote = 0; this._jumpBuf = 0;
    this._doubleJumpUsed = false; this._jumpPhase = false; this._bob = 0; this._landShake = 0;
    this._jumpBaseY = null; this._flipT = 0;
    this._stepAccum = 0;
    this._prevP = null; this._camDist = null; this._camLift = null; this._camFrameLift = null;
    this._frameScaleCache = null;
    return ent;
  }

  /** 角色外观的来源：账号皮肤跟着人走，地图的默认皮肤（编辑器「设为本图默认」）
   *  在这张图里生效。MC 贴图优先账号的，账号没有才用地图的。 */
  _skinLook(mapSkin) {
    const acc = (window.__me && window.__me.skin) || null;
    const map = mapSkin || (this.player && this.player.skin) || null;
    const look = Object.assign({}, map || {}, acc || {});
    if (!look.texture && map && map.texture) look.texture = map.texture;
    return look;
  }

  /** 装角色：贴图、纯色、骨骼（机甲那类）是三套几何，换皮肤时整个换掉而不是改材质。 */
  _mountAvatar(ent, look) {
    if (ent._avatar) {
      if (!ent._avatar.userData.rigSkin) {
        ent._avatar.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
      }
      ent._obj.remove(ent._avatar);
    }
    const avatar = makeAvatar(look);
    // 模型的正脸建在 +Z 上，而旋转 0 度的前向是 -Z：不转这一下的话
    // 第三人称永远看到角色的正面。整组转 180°，让"背对镜头"成为默认。
    avatar.rotation.y = Math.PI;
    // three.js 的 castShadow 不沿 Group 继承，必须逐个网格开——
    // 之前只在组上置了 true，所以角色脚下从来没有影子。
    avatar.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    ent._obj.add(avatar);
    ent._avatar = avatar;
    ent._skinTexture = String((look && look.texture) || "");
    this._frameScaleCache = null;   // 身形换了，之前量的包围盒作废
    // 骨骼皮肤要异步取模型：先让经典人偶站着，加载完再换下来。
    // 反过来（先空着等模型）的话，网络一慢角色就凭空消失几秒，看着像游戏坏了。
    if (look && look.kind === "rig" && look.model) this._mountRig(ent, look, avatar);
    return avatar;
  }
  async _mountRig(ent, look, placeholder) {
    const R = await import("./skin-rig.js").catch(() => null);
    if (!R) return;
    let av = null;
    try { av = await R.buildRigAvatar(look); } catch (e) { console.warn("[skin] 骨骼皮肤加载失败", e && e.message); return; }
    if (!av || ent._avatar !== placeholder) return;   // 期间又换了一次皮肤或重生了，这一份作废
    ent._obj.remove(placeholder);
    placeholder.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
    av.rotation.y = Math.PI;                          // 与经典人偶同一套"背对镜头"约定
    ent._obj.add(av);
    ent._avatar = av;
    this._frameScaleCache = null;
  }

  // 「玩家」面板存的是官方字段名与单位；须在脚本执行前套用，让脚本拥有最终覆盖权
  _applyPlayerMeta(raw) {
    const keys = ["name", "walkSpeed", "walkAcceleration", "runSpeed", "runAcceleration", "crouchSpeed",
      "crouchAcceleration", "flySpeed", "swimSpeed", "jumpPower", "doubleJumpPower",
      "cameraDistance", "cameraFovY", "canFly", "invisible", "spectator", "enableJump", "enableDoubleJump",
      "allowFlight", "allowJump", "allowDoubleJump", "allowCrouch", "allowMove", "allowAction0", "allowAction1",
      "mass", "friction", "restitution", "initialYaw"];
    for (const k of keys) {
      if (raw[k] === undefined || raw[k] === null) continue;
      // 「玩家」面板出厂就带 name:"玩家"，无条件套回去会把刚出生的社区昵称冲掉。
      // 登录状态下称呼属于账号，不属于某张图；没登录时作者设的名字照旧生效。
      if (k === "name" && this.player.nameFromAccount) continue;
      this.player[k] = raw[k];
    }
    if (Object.values(GameCameraMode).includes(raw.cameraMode)) this.player.cameraMode = raw.cameraMode;
    // 官方 project.json 把音效存成 { jump: {sample, gain, gainRange, pitch, pitchRange, radius}, ... }，
    // 运行时用扁平字段名挂载；整份对象要保留，否则 40 个官方音效既听不见也没有衰减
    const pick = (slot) => GameRuntime.soundSpecOf(slot);
    const PS = raw.playerSounds || {}, ES = raw.sounds || {};
    const map = [
      ["jumpSound", PS.jump], ["doubleJumpSound", PS.doubleJump], ["landSound", PS.land],
      ["crouchSound", PS.crouch], ["stepSound", PS.step], ["swimSound", PS.swim],
      ["enterWaterSound", PS.enterWater], ["leaveWaterSound", PS.leaveWater],
      ["startFlySound", PS.startFly], ["stopFlySound", PS.endFly], ["spawnSound", PS.spawn],
      ["action0Sound", PS.action0], ["action1Sound", PS.action1],
      ["hurtSound", ES.hurt], ["dieSound", ES.die], ["chatSound", ES.chat], ["interactSound", ES.interact],
    ];
    for (const [field, slot] of map) { const v = pick(slot); if (v) this.player[field] = v; }
    const music = pick(PS.music);
    if (music) this.player.music.sample = music;
    if (raw.damage && raw.damage.enabled) {
      this.player.enableDamage = true;
      this.playerEntity.enableDamage = true;
      this.playerEntity.hp = raw.damage.hp ?? 100;
      this.playerEntity.maxHp = raw.damage.maxHp ?? 100;
      this.playerEntity.showHealthBar = raw.damage.showHealth !== false;
      this.playerEntity.showDamage = raw.damage.showDamage !== false;
    }
    if (raw.movementBounds) {
      const lo = toVec3(raw.movementBounds.lo), hi = toVec3(raw.movementBounds.hi);
      const mb = new GameBounds3(lo, hi);          // 官方是 GameBounds3，_stepPlayer 会调 .contains()
      this.player.movementBounds = mb;
      this._moveBounds = mb;
    }
    if (raw.initialPosition) {
      const ip = raw.initialPosition;
      // 出生点在世界之外：导入官方包时最常见——源图的世界比我们的体素世界上限高，
      // 于是 y=153 落在一个只有 128 高的世界里。玩家一进去就是几十格自由落体，
      // 相机从天上直冲地面，看起来就是"视角极其离谱"。这种坐标不是玩法设计，是坏值。
      const H = this.e.world.shape[1];
      let y = Number(ip.y);
      if (!Number.isFinite(y) || y < 0 || y >= H) {
        const top = this._topAt(Number(ip.x) || 0, Number(ip.z) || 0);
        this._spawnNotice = `出生点 y=${Number.isFinite(y) ? y : ip.y} 不在世界高度 0..${H} 之内，已放到该列最高面 y=${top[1]}`;
        y = top[1];
      }
      this.player.spawnPoint = new GameVector3(ip.x, y, ip.z);
      this.spawnPoint = [ip.x, y, ip.z];
      if (this.playerEntity) this.playerEntity.position.set(ip.x, y, ip.z);
      if (raw.initialYaw != null) { this._yaw = Number(raw.initialYaw) || 0; this.player.cameraYaw = this._yaw; }
    }
    // 官方 project.json 用 noClip 表示穿墙，运行期 API 叫 spectator；颜色是 0..1 的 [r,g,b] 数组
    if (raw.noClip !== undefined) this.player.spectator = !!raw.noClip;
    if (Array.isArray(raw.color)) this.player.color = new GameRGBColor(raw.color[0] ?? 1, raw.color[1] ?? 1, raw.color[2] ?? 1);
    if (typeof raw.scale === "number" && raw.scale > 0) this.player.scale = raw.scale;
    for (const k of ["metalness", "emissive", "shininess"]) if (typeof raw[k] === "number") this.player[k] = raw[k];
    for (const k of ["showName", "showIndicator", "invisible"]) if (typeof raw[k] === "boolean") this.player[k] = raw[k];
    if (typeof raw.colorLUT === "string" && raw.colorLUT) this.player.colorLUT = raw.colorLUT;
    if (raw.skin && typeof raw.skin === "object") this.player.skin = raw.skin;
    if (raw.skinInvisible && typeof raw.skinInvisible === "object") this.player.skinInvisible = raw.skinInvisible;
    // 地图皮肤是在这里才落到 player.skin 上的，而人偶已经按出生时的外观建好了。
    // 贴图换的是几何不是颜色，所以来源一变必须重挂一次——不然「设为本图默认」
    // 的 MC 皮肤永远只存在于存档里，进图看到的还是默认人偶。
    const wantTex = String(this._skinLook(this.player.skin).texture || "");
    if (wantTex !== String(this.playerEntity._skinTexture || "")) this._mountAvatar(this.playerEntity, this._skinLook(this.player.skin));
    if (raw.gamepad && typeof raw.gamepad === "object") this.player.gamepad = Object.assign({}, this.player.gamepad, raw.gamepad);
    this._applySkinLook(this.player, this.playerEntity);
    this._applyGamepad();
  }
  // 官方 Gamepad 图槽：非空就把触屏按钮换成项目内图片（picture/… 走 _assetUrl）
  _applyGamepad() {
    const gp = (this.player && this.player.gamepad) || {};
    const slots = {
      joystickBackground: "joyBase", joystickController: "joyKnob",
      jump: "tJump", crouch: "tCrouch", actionA: "tActionA", actionB: "tActionB",
      flyButton: "tFly", flyingController: "tFly",
    };
    for (const [key, id] of Object.entries(slots)) {
      const el = document.getElementById(id);
      if (!el) continue;
      const v = String(gp[key] || "");
      if (!v) { el.style.removeProperty("background-image"); el.classList.remove("has-icon"); continue; }
      el.style.backgroundImage = `url("${this._assetUrl(v) || v}")`;
      el.classList.add("has-icon");
    }
  }

  /* ---------------- 输入 ---------------- */
  _bindInput() {
    const rt = this;
    // 键盘按键 → 官方 GameButtonType。触屏那套早就在 fire Press，键盘却只改了
    // 内部 _jumpBuf，导致 player.onPress 在桌面端永远收不到 JUMP/CROUCH/FLY。
    // 官方赛车模板的加速道具正是 `if (button == GameButtonType.JUMP && entity.canAccelerate)`
    // —— 于是键盘玩家吃了道具也按不出来，只有手机能玩。
    const KEY_BUTTON = { space: GameButtonType.JUMP, controlleft: GameButtonType.CROUCH,
      controlright: GameButtonType.CROUCH, keyf: GameButtonType.FLY };
    const heldButtons = new Set();
    this._onKeyDown = (ev) => {
      if (!rt.running || !rt.player) return;
      const tag = (ev.target && ev.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      const c = String(ev.code || "").toLowerCase();
      rt._setKey(c, true);
      rt.player._channels.KeyDown.fire({ tick: rt.currentTick, keyCode: keyCodeOf(ev) });
      if (c === "space" || c.startsWith("arrow")) ev.preventDefault();
      if ((ev.ctrlKey || ev.metaKey) && c === "keys") { ev.preventDefault(); rt.saveGame(); return; }
      if (c === "keye") rt._tryInteract();
      if (c === "bracketleft" || c === "bracketright") { ev.preventDefault(); rt._cycleInteract(c === "bracketright" ? 1 : -1); return; }
      if (c === "keyt" || c === "enter") { ev.preventDefault(); rt.openChat(); return; }
      if (c === "space" && !ev.repeat) {
        rt._jumpBuf = 0.14;
        if (!rt._grounded && rt.player.enableDoubleJump) { rt._doubleJumpButton = true; rt.player.doubleJumpButton = true; }
      }
      if (c === "keyf" && rt.player.canFly) rt._toggleFly();
      // ev.repeat：长按会连发 keydown，Press 只该在真正按下那一刻响一次
      const btn = KEY_BUTTON[c];
      if (btn && !ev.repeat && !heldButtons.has(btn)) { heldButtons.add(btn); rt._firePress(btn, true); }
      if (c === "keyv") {
        rt.player.cameraMode = rt.player.cameraMode === GameCameraMode.FPS ? GameCameraMode.FOLLOW : GameCameraMode.FPS;
        rt.toast(rt.player.cameraMode === GameCameraMode.FPS ? "第一人称 (fps)" : "第三人称 (follow)");
      }
      if (c === "keyr" && !ev.repeat) {
        rt._tYaw = rt.playerEntity._faceYaw || 0; rt._tPitch = -0.12; rt._camDist = null;
        rt.toast("视角已回正");
      }
      if (c === "backquote") rt._toggleConsole();
      if (c === "keyh") { const s = document.getElementById("gameHudSettings"); s && s.classList.toggle("show"); }
      // P 暂停 / 继续，Shift+P 在暂停态下只走一个 tick。
      // ev.repeat 必须挡：长按 P 会以每秒几十次的频率翻暂停态，画面看着就是抽搐。
      if (c === "keyp" && !ev.repeat) {
        if (ev.shiftKey) { if (!rt.paused) rt._togglePause(true); else rt._stepFrame(); }
        else rt._togglePause();
        return;
      }
      if (c === "escape" && rt._dialogResolve) { rt._closeDialog(true); return; }
      if (c === "escape" && rt._storeOpen) { rt._toggleStore(false); return; }
      // 面板开着时 Esc 先关面板，不会一路穿到游戏菜单
      if (c === "escape" && rt.hud && rt.hud.chatPanel && rt.hud.chatPanel.classList.contains("show")) { rt.setChatPanel(false); return; }
      if (c === "escape" && rt.hud && rt.hud.qualityPanel && rt.hud.qualityPanel.classList.contains("show")) { rt.hud.qualityPanel.classList.remove("show"); return; }
      // Esc 开的是游戏内菜单。以前这里直接 stopPlay()，玩家一按退出就被丢回编辑器界面，
      // 对"点开一张图玩"的人来说等于被踢出产品；世界继续跑，出口在菜单里。
      // 菜单模块在进入运行时时就预加载好了（见 _preloadShell）：按下去才开始 import，
      // 第一次按键就必然像"没反应"，而玩家以为根本没有退出方式。
      if (c === "escape") { rt._shell ? rt._shell.toggle(rt) : rt._preloadShell(true); return; }
    };
    this._onKeyUp = (ev) => {
      if (!rt.running || !rt.player) return;
      const c = String(ev.code || "").toLowerCase();
      rt._setKey(c, false);
      rt.player._channels.KeyUp.fire({ tick: rt.currentTick, keyCode: keyCodeOf(ev) });
      const btn = KEY_BUTTON[c];
      if (btn && heldButtons.has(btn)) { heldButtons.delete(btn); rt._firePress(btn, false); }
    };
    this._onMouseMove = (ev) => {
      if (!rt.running || !rt.player) return;
      const el = rt.e.renderer.renderer.domElement;
      const locked = document.pointerLockElement === el;
      // 指针锁定失败（Esc 解锁冷却、iframe、浏览器策略）时退化为按住拖拽转视角
      if (!locked && !rt._dragLook) return;
      if (rt.player.freezedForwardDirection) { rt._tPitch = clamp(rt._tPitch - clamp(ev.movementY || 0, -80, 80) * 0.0022, -1.52, 1.52); return; }
      const axis = String(rt.player.cameraFreezedAxis || "");
      // 官方是「冻结哪些轴」的集合：含 y 不能绕行、含 x 不能俯仰，组合值必须逐个命中
      if (!axis.includes("y")) rt._tYaw -= clamp(ev.movementX || 0, -80, 80) * 0.0022;
      if (!axis.includes("x")) rt._tPitch = clamp(rt._tPitch - clamp(ev.movementY || 0, -80, 80) * 0.0022, -1.52, 1.52);
    };
    // 点 HUD / 脚本创建的 UI 不能同时被当成 ACTION0 或抢指针锁（官方不变式）。
    // 判据是"目标不是画布本身、且落在 UI 容器里"，而不是逐个列 HUD 的 class：
    // 列清单必然漏掉后来加的那一块，而漏掉的表征是"那个按钮第一次点没反应、
    // 第二次才生效"——因为第一次点击被拿去过指针锁了。运行态所有浮块都在
    // #playEntry 底下，所以列它一个就够（.hud-tools 是它的子孙）。
    const inUi = (ev) => { const t = ev && ev.target; return !!(t && t.closest && t.closest("#playEntry, #clientUiRoot, .uiw-host, #gameStore, #gameHudSettings, #gameUIWidgets")); };
    this._onMouseDown = (ev) => {
      if (!rt.running || inUi(ev)) return;
      const el = rt.e.renderer.renderer.domElement;
      if (document.pointerLockElement !== el) {
        rt._dragLook = true;
        rt._lockRequested = true;
        try {
          const p = el.requestPointerLock && el.requestPointerLock();
          if (p && p.catch) p.catch(() => {});
        } catch {}
        rt._syncLockHint();
        return;
      }
      if (ev.button === 2 && !rt.player.enableAction1) return;
      if (ev.button === 0 && !rt.player.enableAction0) return;
      rt._firePress(ev.button === 2 ? GameButtonType.ACTION1 : GameButtonType.ACTION0, true);
    };
    this._onMouseUp = (ev) => {
      if (!rt.running || inUi(ev)) return;
      if (rt._dragLook) { rt._dragLook = false; return; }
      rt._firePress(ev.button === 2 ? GameButtonType.ACTION1 : GameButtonType.ACTION0, false);
    };
    this._onLockChange = () => {
      if (!rt.running) return;
      rt._locked = document.pointerLockElement === rt.e.renderer.renderer.domElement;
      rt._syncLockHint();
    };
    window.addEventListener("keydown", this._onKeyDown);
    window.addEventListener("keyup", this._onKeyUp);
    window.addEventListener("mousemove", this._onMouseMove);
    window.addEventListener("mousedown", this._onMouseDown);
    window.addEventListener("mouseup", this._onMouseUp);
    document.addEventListener("pointerlockchange", this._onLockChange);
    this._onLockError = () => { rt._locked = false; rt._syncLockHint(); };
    document.addEventListener("pointerlockerror", this._onLockError);
    this._onCtx = (ev) => { if (rt.running) ev.preventDefault(); };
    document.addEventListener("contextmenu", this._onCtx);
    try {
      const pr = this.e.renderer.renderer.domElement.requestPointerLock && this.e.renderer.renderer.domElement.requestPointerLock();
      if (pr && pr.catch) pr.catch(() => {});
    } catch {}
    this._bindTouch();
  }
  _unbindInput() {
    window.removeEventListener("keydown", this._onKeyDown);
    window.removeEventListener("keyup", this._onKeyUp);
    window.removeEventListener("mousemove", this._onMouseMove);
    window.removeEventListener("mousedown", this._onMouseDown);
    window.removeEventListener("mouseup", this._onMouseUp);
    document.removeEventListener("pointerlockchange", this._onLockChange);
    document.removeEventListener("pointerlockerror", this._onLockError);
    document.removeEventListener("contextmenu", this._onCtx);
    this._unbindTouch();
    for (const k in this._keys) this._keys[k] = false;
    if (this.player) {
      for (const k of ["walkButton", "runButton", "crouchButton", "jumpButton", "doubleJumpButton", "flyButton", "action0Button", "action1Button"])
        this.player[k] = false;
    }
  }
  _setKey(code, down) {
    const k = this._keys;
    if (code === "keyw" || code === "arrowup") k.w = down;
    else if (code === "keys" || code === "arrowdown") k.s = down;
    else if (code === "keya" || code === "arrowleft") k.a = down;
    else if (code === "keyd" || code === "arrowright") k.d = down;
    else if (code === "shiftleft" || code === "shiftright") k.shift = down;
    else if (code === "controlleft" || code === "controlright") k.ctrl = down;
    else if (code === "space") k.space = down;
    if (!this.player) return;
    const joy = this._joy || {};
    this.player.walkButton = !!(k.w || k.a || k.s || k.d || Math.hypot(joy.x || 0, joy.y || 0) > 0.12);
    this.player.runButton = !!k.shift;
    this.player.crouchButton = !!(k.shift || k.ctrl);
    this.player.jumpButton = !!k.space;
    if (code === "keyf") this.player.flyButton = !!down;
  }
  _syncLockHint() {
    const el = document.getElementById("gameLockHint");
    if (!el) return;
    const locked = document.pointerLockElement === this.e.renderer.renderer.domElement;
    el.classList.toggle("show", !!this.running && !locked && !this._isTouch);
  }
  /* ---------------- 悬浮操作层 ----------------
   * 原来这套按键只在 (pointer:coarse) 下出现，而且只监听 touch 事件，于是
   *   1) 桌面用户永远看不到屏幕按键；2) 用鼠标点它没有任何反应（没有 mouse 监听）。
   * 现在按 Pointer Events 统一处理（鼠标/触屏/手写笔一套代码），并且桌面也能开：
   * 开关与摆放位置存在 localStorage，属于"这台设备的操作习惯"，不属于地图数据。 */
  _floatPref() {
    try {
      const v = localStorage.getItem("dao3.floatControls");
      if (v === "1") return true;
      if (v === "0") return false;
    } catch {}
    return this._isTouch;   // 没表过态就按设备给默认：触屏开、桌面关
  }
  _applyFloatClass() {
    document.body.classList.toggle("touch", this._isTouch);
    document.body.classList.toggle("float-ui", !!this._floatOn && !!this.running);
    document.body.classList.toggle("float-edit", !!this._floatEdit);
    // 面板上的开关文案与"摆放/复位"两个按钮的可见性必须跟着状态走；
    // 只在面板初始化时同步一次的话，重进运行模式后按钮会一直停在 hidden。
    if (this._syncFloatBtns) this._syncFloatBtns();
  }
  _bindTouch() {
    const rt = this;
    this._isTouch = (window.matchMedia && matchMedia("(pointer: coarse)").matches) || "ontouchstart" in window;
    this._floatOn = this._floatPref();
    // 顺序有讲究：先按作者在这张图上摆的布局铺一遍，再让设备自己的拖动盖上去。
    // 反过来的话 _restoreFloatLayout 设的 left/top 会被布局冲掉，玩家调好的位置白丢。
    this._applyGamepadLayout();
    this._restoreFloatLayout();
    this._applyFloatClass();
    if (!this._floatOn) return;
    const base = document.getElementById("joyBase"), knob = document.getElementById("joyKnob");
    const R = 46;
    let joyId = null;
    const setKnob = (dx, dy) => { if (knob) knob.style.transform = `translate(-50%,-50%) translate(${dx}px,${dy}px)`; };
    const move = (t) => {
      if (!base) return;
      const b = base.getBoundingClientRect();
      let dx = t.clientX - (b.left + b.width / 2), dy = t.clientY - (b.top + b.height / 2);
      const len = Math.hypot(dx, dy) || 1;
      if (len > R) { dx = dx / len * R; dy = dy / len * R; }
      setKnob(dx, dy);
      rt._joy = { x: dx / R, y: dy / R };
      if (rt.player) rt.player.walkButton = Math.hypot(dx, dy) > R * 0.12;
    };
    this._ts = (ev) => {
      if (rt._floatEdit) return;
      ev.preventDefault();
      if (joyId !== null) return;
      joyId = ev.pointerId;
      try { base.setPointerCapture(joyId); } catch {}
      move(ev);
    };
    this._tm = (ev) => { if (!rt._floatEdit && ev.pointerId === joyId) { ev.preventDefault(); move(ev); } };
    this._te = (ev) => {
      if (ev.pointerId !== joyId) return;
      joyId = null; rt._joy = { x: 0, y: 0 }; setKnob(0, 0);
      if (rt.player) rt.player.walkButton = false;
    };
    this._floatGrabs = [];
    for (const id of ["joyBase", "tbtns"]) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.style.touchAction = "none";
      const grab = (ev) => { if (rt._floatEdit) rt._floatDragStart(ev); };
      el.addEventListener("pointerdown", grab);
      rt._floatGrabs.push([el, grab]);
    }
    if (base) {
      base.style.touchAction = "none";
      base.addEventListener("pointerdown", this._ts);
      base.addEventListener("pointermove", this._tm);
      base.addEventListener("pointerup", this._te);
      base.addEventListener("pointercancel", this._te);
    }
    this._touchBtns = [];
    const hold = (id, down, up) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.style.touchAction = "none";
      const dn = (ev) => { if (rt._floatEdit) return; ev.preventDefault(); down(); };
      const uf = (ev) => { if (rt._floatEdit) return; ev.preventDefault(); up && up(); };
      el.addEventListener("pointerdown", dn);
      el.addEventListener("pointerup", uf);
      el.addEventListener("pointercancel", uf);
      // 鼠标点完别再触发一次 click（否则会被当成画布上的 ACTION0）
      const cl = (ev) => { if (rt._floatEdit) return; ev.preventDefault(); ev.stopPropagation(); };
      el.addEventListener("click", cl, true);
      rt._touchBtns.push([el, dn, uf, cl]);
    };
    hold("tJump", () => { rt._touchJump = true; rt._jumpBuf = 0.14; if (!rt._grounded && rt.player.enableDoubleJump) { rt._doubleJumpButton = true; rt.player.doubleJumpButton = true; } rt._firePress(GameButtonType.JUMP, true); },
      () => { rt._touchJump = false; rt._firePress(GameButtonType.JUMP, false); });
    hold("tCrouch", () => { rt._keys.ctrl = true; rt._firePress(GameButtonType.CROUCH, true); },
      () => { rt._keys.ctrl = false; rt._firePress(GameButtonType.CROUCH, false); });
    hold("tRun", () => { rt._keys.shift = true; rt._firePress(GameButtonType.RUN, true); },
      () => { rt._keys.shift = false; rt._firePress(GameButtonType.RUN, false); });
    hold("tFly", () => { rt.player.flyButton = true; rt._toggleFly(); }, () => { rt.player.flyButton = false; });
    hold("tInteract", () => rt._tryInteract());
    hold("tActionA", () => rt._firePress(GameButtonType.ACTION0, true), () => rt._firePress(GameButtonType.ACTION0, false));
    hold("tActionB", () => rt._firePress(GameButtonType.ACTION1, true), () => rt._firePress(GameButtonType.ACTION1, false));
    const cv = this.e.renderer.renderer.domElement;
    let camId = null, lx = 0, ly = 0;
    this._cts = (ev) => { const t = ev.changedTouches[0]; if (t.clientX > innerWidth * 0.3) { camId = t.identifier; lx = t.clientX; ly = t.clientY; } };
    this._ctm = (ev) => {
      for (const t of ev.changedTouches) if (t.identifier === camId) {
        rt._tYaw -= (t.clientX - lx) * 0.006;
        rt._tPitch = clamp(rt._tPitch - (t.clientY - ly) * 0.006, -1.52, 1.52);
        lx = t.clientX; ly = t.clientY;
      }
    };
    this._cte = () => { camId = null; };
    cv.addEventListener("touchstart", this._cts, { passive: true });
    cv.addEventListener("touchmove", this._ctm, { passive: true });
    cv.addEventListener("touchend", this._cte);
    // 摆放模式下松手要能收尾：拖拽监听挂在 window 上
    this._tmove = (ev) => rt._floatDragMove(ev);
    this._tup = (ev) => rt._floatDragEnd(ev);
    window.addEventListener("pointermove", this._tmove);
    window.addEventListener("pointerup", this._tup);
  }
  /** 摆放模式：把摇杆底盘 / 按键组拖到任意位置，存 localStorage */
  _floatDragStart(ev) {
    const host = ev.currentTarget;
    if (!host) return;
    ev.preventDefault();
    try { host.setPointerCapture(ev.pointerId); } catch {}
    const r = host.getBoundingClientRect();
    this._floatDrag = { host, dx: ev.clientX - r.left, dy: ev.clientY - r.top, w: r.width, h: r.height };
  }
  _floatDragMove(ev) {
    const d = this._floatDrag;
    if (!d) return;
    const x = clamp(ev.clientX - d.dx, 0, innerWidth - d.w);
    const y = clamp(ev.clientY - d.dy, 0, innerHeight - d.h);
    d.host.style.left = x + "px";
    d.host.style.top = y + "px";
    d.host.style.right = "auto";
    d.host.style.bottom = "auto";
  }
  _floatDragEnd(ev) {
    const d = this._floatDrag;
    if (!d) return;
    this._floatDrag = null;
    this._saveFloatLayout();
  }
  /**
   * 作者在这张图上摆的虚拟按键布局（meta.gamepadLayout，编辑器「玩家 → 虚拟按键」写的那份）
   * 落到真实画面上。没有这一步，编辑器里拖来拖去改的是一个**没有任何读者**的字段——
   * 面板做得再像官方，运行时也还是老三颗按钮，等于假开关。
   *
   * 布局里的 x/y 是「预览区左上角百分比」、size 是「预览宽百分比」；预览区按 16:9 算，
   * 所以这里也套一个视口内最大的 16:9 参考框，两边同一套坐标，作者看到的即玩家得到的。
   */
  _applyGamepadLayout() {
    const layout = (this.e && this.e.state && this.e.state.meta || {}).gamepadLayout;
    const list = layout && layout[this.player && this.player.flying ? "fly" : "walk"];
    // 先清一遍：不点布局就退回 CSS 里的默认排布。
    // 退出运行模式再进另一张图时若不清，上一张图的坐标会留在行内样式里。
    this._clearGamepadLayout();
    if (!Array.isArray(list) || !list.length) return;
    const stage = Math.min(innerWidth, innerHeight * 16 / 9);
    const stageH = stage * 9 / 16, ox = (innerWidth - stage) / 2, oy = (innerHeight - stageH) / 2;
    // 位置按整个参考框算，直径却按 760px 封顶的参考框算。
    // 760 是编辑器预览区的典型宽度——布局里的 size% 就是照它标的，
    // 用同一个基准才能让"作者看到的按钮多大"和"玩家拿到的多大"对上；
    // 直接按整个视口算，1280 的桌面会把摇杆放大到 300 多 px，手指跨不过去。
    const sizeRef = Math.min(stage, 760);
    const host = document.getElementById("tbtns");
    if (host) host.classList.add("gp-placed");
    for (const item of list) {
      if (!item || !item.id) continue;
      const el = document.getElementById(GAMEPAD_DOM_ID[item.id]);
      if (!el) continue;
      const d = Math.round(Math.min(sizeRef, Math.max(52, sizeRef * (Number(item.size) || 9) / 100)));
      el.style.display = "";
      el.style.position = "fixed";
      el.style.width = el.style.height = d + "px";
      el.style.left = Math.round(ox + stage * (Number(item.x) || 0) / 100) + "px";
      el.style.top = Math.round(oy + stageH * (Number(item.y) || 0) / 100) + "px";
      el.style.right = el.style.bottom = "auto";
      el.style.fontSize = Math.max(12, Math.round(d * 0.3)) + "px";
      delete el.dataset.gpHiddenByLayout;
    }
    // 布局没点名的按钮要藏起来：#tbtns 已经退化成零尺寸的定位层，
    // 留在流里的按钮会全部叠在左上角，等于凭空多出一坨挡视线的东西
    const named = new Set(list.map((i) => i && GAMEPAD_DOM_ID[i.id]).filter(Boolean));
    for (const id of ["tJump", "tCrouch", "tRun", "tFly", "tActionA", "tActionB", "tInteract"]) {
      if (named.has(id)) continue;
      const el = document.getElementById(id);
      if (el && !el.dataset.gpHiddenByLayout) { el.style.display = "none"; el.dataset.gpHiddenByLayout = "1"; }
    }
  }
  /** 撤掉本图布局留下的行内样式，让触屏按钮回到 CSS 默认排布 */
  _clearGamepadLayout() {
    const host = document.getElementById("tbtns");
    if (host) host.classList.remove("gp-placed");
    for (const id of ["joyBase", "tJump", "tCrouch", "tRun", "tFly", "tActionA", "tActionB", "tInteract"]) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.style.removeProperty("position"); el.style.removeProperty("left"); el.style.removeProperty("top");
      el.style.removeProperty("width"); el.style.removeProperty("height"); el.style.removeProperty("font-size");
      el.style.removeProperty("display");
      delete el.dataset.gpHiddenByLayout;
    }
  }
  _floatLayout() {
    const out = {};
    for (const id of ["joyBase", "tbtns"]) {
      const el = document.getElementById(id);
      if (!el || !el.style.left) continue;
      out[id] = { left: el.style.left, top: el.style.top };
    }
    return out;
  }
  _saveFloatLayout() {
    try { localStorage.setItem("dao3.floatLayout", JSON.stringify(this._floatLayout())); } catch {}
  }
  _restoreFloatLayout() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem("dao3.floatLayout") || "null"); } catch {}
    if (!saved) return;
    for (const [id, pos] of Object.entries(saved)) {
      const el = document.getElementById(id);
      if (!el || !pos || !pos.left) continue;
      el.style.left = pos.left; el.style.top = pos.top;
      el.style.right = "auto"; el.style.bottom = "auto";
    }
  }
  _resetFloatLayout() {
    for (const id of ["joyBase", "tbtns"]) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.style.left = el.style.top = el.style.right = el.style.bottom = "";
    }
    try { localStorage.removeItem("dao3.floatLayout"); } catch {}
    this.toast("悬浮按键已回到默认位置");
  }
  /** 开关悬浮层：改偏好 → 重新绑定 → 同步 body 类 */
  _setFloatOn(on) {
    this._floatOn = !!on;
    try { localStorage.setItem("dao3.floatControls", on ? "1" : "0"); } catch {}
    this._unbindTouch();
    // _bindTouch 会重读偏好（_setFloatOn 已经先落盘），所以这里直接复用它，
    // 免得"绑定"逻辑出现第二份实现而和 _bindTouch 漂移
    this._bindTouch();
    this._applyFloatClass();
  }
  _setFloatEdit(on) {
    this._floatEdit = !!on;
    // 只在"进入摆放"时顺带把悬浮层打开；退出摆放绝不能反过来关掉它，
    // 否则开关按钮里 _setFloatEdit(false) 会把 _floatOn 改掉，紧接着的
    // _setFloatOn(!rt._floatOn) 就取反成"关"，点一下等于没点。
    if (on && !this._floatOn) this._setFloatOn(true);
    this._applyFloatClass();
    this.toast(on ? "摆放模式：拖动摇杆与按键组到顺手的位置，再点「完成摆放」" : "摆放完成");
  }
  _unbindTouch() {
    if (!this._floatOn) return;
    for (const [el, grab] of this._floatGrabs || []) el.removeEventListener("pointerdown", grab);
    this._floatGrabs = [];
    const base = document.getElementById("joyBase");
    if (base && this._ts) {
      base.removeEventListener("pointerdown", this._ts);
      base.removeEventListener("pointermove", this._tm);
      base.removeEventListener("pointerup", this._te);
      base.removeEventListener("pointercancel", this._te);
    }
    for (const [el, dn, uf, cl] of this._touchBtns || []) {
      el.removeEventListener("pointerdown", dn);
      el.removeEventListener("pointerup", uf);
      el.removeEventListener("pointercancel", uf);
      el.removeEventListener("click", cl, true);
    }
    const cv = this.e.renderer.renderer.domElement;
    cv.removeEventListener("touchstart", this._cts);
    cv.removeEventListener("touchmove", this._ctm);
    cv.removeEventListener("touchend", this._cte);
    if (this._tmove) window.removeEventListener("pointermove", this._tmove);
    if (this._tup) window.removeEventListener("pointerup", this._tup);
    this._touchBtns = [];
    this._floatDrag = null;
    document.body.classList.remove("float-ui", "float-edit");
    // 布局样式是写在 DOM 上的，DOM 又是跨运行模式复用的同一批节点：
    // 不清的话退出再进另一张图，上一张图的坐标会先闪一下
    this._clearGamepadLayout();
  }
  _toggleFly() {
    const p = this.player;
    if (!p.canFly) return;
    p.flying = !p.flying;
    // 步行/飞行是两套布局，切换时必须重铺一次，否则飞行键还停在步行的位置上
    this._applyGamepadLayout();
    this._restoreFloatLayout();
    this._doubleJumpUsed = false;
    this._playAt(p.flying ? p.startFlySound : p.stopFlySound, this.playerEntity.position);
  }
  _firePress(button, pressed) {
    const rt = this, p = this.player, ent = this.playerEntity;
    if (!p) return;
    const buttonState = {
      [GameButtonType.WALK]: "walkButton", [GameButtonType.RUN]: "runButton",
      [GameButtonType.CROUCH]: "crouchButton", [GameButtonType.JUMP]: "jumpButton",
      [GameButtonType.DOUBLE_JUMP]: "doubleJumpButton", [GameButtonType.FLY]: "flyButton",
      [GameButtonType.ACTION0]: "action0Button", [GameButtonType.ACTION1]: "action1Button",
    }[button];
    if (buttonState) p[buttonState] = !!pressed;
    const wantRay = button === GameButtonType.ACTION0 || button === GameButtonType.ACTION1;
    const ray = wantRay ? rt.raycastFromEyes(8) : rt._emptyRay();
    const data = { tick: rt.currentTick, entity: ent, position: ent.position.clone(), button, pressed, raycast: ray };
    if (pressed) {
      p._channels.Press.fire(data);
      rt._channels.Press.fire(data);
      rt._channels.ButtonPressed.fire({ tick: rt.currentTick, entity: ent, button });
      if (wantRay && ray.hit && ray.hitEntity) {
        const click = {
          tick: rt.currentTick, entity: ray.hitEntity, clicker: ent, button, distance: ray.distance,
          clickerPosition: ent.position.clone(), raycast: ray,
        };
        ray.hitEntity._channels.Click.fire(click);
        rt._channels.Click.fire(click);
        if (ray.hitEntity.enableInteract) rt._interactWith(ray.hitEntity);
      }
      if (button === GameButtonType.JUMP) this._playAt(p.jumpSound, ent.position);
      if (button === GameButtonType.ACTION0) this._playAt(p.action0Sound, ent.position);
      if (button === GameButtonType.ACTION1) this._playAt(p.action1Sound, ent.position);
    } else {
      p._channels.Release.fire(data);
      rt._channels.Release.fire(data);
    }
  }
  _fireButtonEvent(button) { this._channels.ButtonPressed.fire({ tick: this.currentTick, entity: this.playerEntity, button }); }

  /* ---------------- 帧循环：定步 tick + 渲染态 ---------------- */
  _frame() {
    if (!this.running) return;
    const now = performance.now();
    let real = now - this._last;
    this._last = now;
    if (real > 1000) real = TICK_MS;
    // 暂停：不喂时间，但照常出帧。画面还能转、镜头还能看，只有模拟停了——
    // 这是 Unity 暂停的语义，也是唯一有用的那种（冻成一屏像素没法定位问题）。
    // 累加器一起清零，否则按继续的那一帧会补跑暂停期间的全部时间。
    if (this.paused) { real = 0; this._acc = 0; }
    this._acc += real;
    let skip = false;
    const backlog = TICK_MS * 5;
    if (this._acc > backlog) { skip = true; this._acc = backlog; }
    while (this._acc >= TICK_MS) {
      this._acc -= TICK_MS;
      this._tickOnce(skip);
      skip = false;
    }
    this._syncRenderPos();
    const dt = clamp(real / 1000, 0, 0.05);
    this._updateCamera(dt);
    this._updateEntitiesVisual(dt);
    this._netStep(dt);
    this._updateZonesVisual();
    if (this._oldOnRender) this._oldOnRender(dt);
    this._applyEnvironment();
    this._updateHud(dt);
  }
  /** 一个 tick 的全部副作用。单帧步进和主循环共用这一份——
   *  两处各写一遍的话，"步进跑的和正常跑的不一样"是最难查的那类 bug。 */
  _tickOnce(skip) {
    const prev = this.currentTick;
    this.currentTick++;
    // 接触集按帧重算：先清空， simulate 内重新登记，随后据此判定「脱离接触」事件
    for (const e2 of this.entities) { if (e2._voxelContacts && e2._voxelContacts.length) e2._voxelContacts.length = 0; }
    this._guard("物理", () => this._simulate());
    this._guard("方块脱离", () => this._settleVoxelSeparate());
    this._guard("方块脏区", () => this._flushVoxelDirty());
    this._guard("区域", () => this._stepZones());
    this._guard("环境", () => this._stepEnvironment());
    this._guard("定时器", () => this._stepTimers());
    this._guard("onTick", () => this._channels.Tick.fire(this._tickEvent(prev, skip)));
  }
  /** 只走一个 tick（暂停时用）。 */
  _stepFrame() {
    if (!this.running) return false;
    if (!this.paused) { this.toast("先暂停，再单帧步进", true); return false; }
    this._acc = 0;
    this._tickOnce(false);
    // _syncRenderPos 是按累加器余量插值的，_acc=0 会画回这一 tick 的**起点**——
    // 步进了却看不见动，正是要避免的那种"没反应"。把累加器顶满再同步，
    // 拿到的就是这一 tick 的终点；随后清零，暂停期间它本来也不该涨。
    this._acc = TICK_MS;
    const dt = TICK_MS / 1000;
    this._syncRenderPos();
    this._acc = 0;
    this._updateCamera(dt);
    this._updateEntitiesVisual(dt);
    this._updateZonesVisual();
    if (this._oldOnRender) this._oldOnRender(dt);
    this._applyEnvironment();
    this._updateHud(dt);
    return true;
  }
  _togglePause(on) {
    this.paused = on == null ? !this.paused : !!on;
    if (this.hud) this._syncPauseHud();
    if (this.paused) this.toast("已暂停：按 P 继续，Shift+P 走一格");
    return this.paused;
  }
  _tickEvent(prevTick, skip) {
    // elapsedTimeMS 官方口径是「帧之间的时间间隔」（GameAPI.d.ts:21469），不是从启动算起。
    // 之前给的是 currentTick * TICK_MS（累计值），于是任何按官方文档写的
    // `if (e.elapsedTimeMS > 1000) 放一次技能` 第一次 tick 就满足、每 tick 都满足；
    // 绝对时间请读 tick 本身。掉帧时补报的时间差不做：那段时间根本没被模拟，
    // 报大了反而让脚本以为"时间过去了"。
    return { tick: this.currentTick, prevTick, skip: !!skip, elapsedTimeMS: TICK_MS };
  }
  /** 本帧玩家该画在哪：在"上一个 tick 的起点"和"当前终点"之间按累加器余量插值。
   *  物理 15.6Hz、渲染 60Hz，不做这层插值，镜头与角色就按 64ms 一格地跳。 */
  _syncRenderPos() {
    const ent = this.playerEntity;
    const pr = this._prevP;
    if (!ent) { this._rp = null; return; }
    const a = clamp(this._acc / TICK_MS, 0, 1);
    if (!pr || a >= 1) { this._rp = ent.position; return; }
    const dx = ent.position.x - pr.x, dy = ent.position.y - pr.y, dz = ent.position.z - pr.z;
    // 单步跨过 2 格判为瞬移（teleport / 击飞 / 掉出世界重生），插值会把镜头拖着一路平移过去
    this._rp = (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) > 2)
      ? ent.position : { x: pr.x + dx * a, y: pr.y + dy * a, z: pr.z + dz * a };
  }
  // 供渲染层取用：玩家的显示位置（插值后），其它实体用物理位置。
  _visualPos(e2) {
    return (e2.isPlayer && this._rp) ? this._rp : e2.position;
  }
  _guard(label, fn) {
    try { fn(); } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      if (!this._guardWarned) this._guardWarned = new Set();
      consoleDiv(this.hud && this.hud.console, `${label} 出错: ${msg}`, "err");
      if (!this._guardWarned.has(msg)) { this._guardWarned.add(msg); console.error(`[GameAPI] ${label}`, err); }
    }
  }

  /* ---------------- 物理（官方逐 tick 单位制） ---------------- */
  _simulate() {
    const p = this.player, ent = this.playerEntity;
    this._rebuildSolids();
    if (p && ent && !ent.destroyed) this._stepPlayer(p, ent);
    for (const e2 of [...this.entities]) {
      if (e2.destroyed || e2.isPlayer || e2.fixed) continue;
      this._stepBody(e2);
    }
    this._syncEntityContacts();
  }
  // 参与碰撞的实体是实心盒：玩家会被挡住、能站上去，非 fixed 的可被推动。
  // 官方场景模型即实体（本图 199 个），所以每帧只缓存一次 AABB。
  _rebuildSolids() {
    const out = [];
    for (const e2 of this.entities) {
      if (e2.destroyed || e2.isPlayer || !e2.collides) continue;
      const b = e2.bounds;
      if (!b || !b.x || !b.y || !b.z) continue;
      const o = e2.anchorOffset;
      const x = e2.position.x + (o ? o.x : 0), y = e2.position.y + (o ? o.y : 0), z = e2.position.z + (o ? o.z : 0);
      const bx = Math.abs(b.x), by = Math.abs(b.y), bz = Math.abs(b.z);
      if (![x, y, z, bx, by, bz].every(Number.isFinite)) continue;
      out.push({ ent: e2, x, y, z, bx, by, bz });
    }
    this._solids = out;
  }
  // 玩家盒：position 是脚底，半宽 half、高 height；实体盒 position 是中心
  // 官方碰撞过滤器：命中的实体对不再互相碰撞。以前只写进数组没人读，属于「看起来已实现的假接口」
  _collisionFiltered(a, b) {
    const list = this._collisions || [];
    if (!list.length || !a || !b) return false;
    for (const [sa, sb] of list) {
      if ((matchSelector(sa, a) && matchSelector(sb, b)) || (matchSelector(sa, b) && matchSelector(sb, a))) return true;
    }
    return false;
  }
  _solidsNear(x, y, z, half, height, exclude) {
    const out = [];
    for (const s of this._solids || []) {
      if (s.ent === exclude) continue;
      if (![s.x, s.y, s.z, s.bx, s.by, s.bz].every(Number.isFinite)) continue;
      if (Math.abs(s.x - x) > s.bx + half) continue;
      if (Math.abs(s.z - z) > s.bz + half) continue;
      if (y + height <= s.y - s.by || y >= s.y + s.by) continue;
      if (exclude && this._collisionFiltered(exclude, s.ent)) continue;
      out.push(s);
    }
    return out;
  }
  // 推动：把实体沿同一轴挪一步；它自己被方块挡住就推不动
  _pushSolid(s, axis, amt) {
    if (s.ent.fixed || !(s.ent.mass > 0)) return false;
    const e2 = s.ent, p = e2.position;
    const nx = axis === "x" ? p.x + amt : p.x;
    const ny = axis === "y" ? p.y + amt : p.y;
    const nz = axis === "z" ? p.z + amt : p.z;
    if (this._boxHitsVoxel(nx, ny - s.by, nz, s.bx, s.by * 2)) return false;
    p.set(nx, ny, nz);
    e2._driven = true;
    return true;
  }
  // 官方 GameEntityContact{other,force,axis} + onEntityContact/onEntitySeparate（世界与实体两级）
  _syncEntityContacts() {
    const list = this.entities.filter((e2) => !e2.destroyed
      && [e2.position.x, e2.position.y, e2.position.z, e2.bounds.x, e2.bounds.y, e2.bounds.z].every(Number.isFinite));
    if (list.length < 2) return;
    const now = new Map(list.map((a) => [a, new Set()]));
    const ZERO = new GameVector3();
    const trackAll = this._channels.EntityContact.handlers.length > 0 || this._channels.EntitySeparate.handlers.length > 0;
    const active = trackAll ? null : new Set(list.filter((e) => e.isPlayer || e._driven
      || (!e.fixed && (e.gravity || e.velocity.x * e.velocity.x + e.velocity.y * e.velocity.y + e.velocity.z * e.velocity.z > 1e-10))
      || e._channels.EntityContact.handlers.length > 0 || e._channels.EntitySeparate.handlers.length > 0));
    // 大盒不能铺满整个网格；小盒进空间哈希，大盒只和候选列表逐个核对。
    const CELL = 8, OFF = 4096, SPAN = 8192, MAX_CELLS = 64;
    const cellKey = (x, y, z) => (x + OFF) * SPAN * SPAN + (y + OFF) * SPAN + z + OFF;
    const cells = new Map(), large = [], seenPairs = new Set();
    const box = list.map((a) => {
      const o = a.anchorOffset;
      const px = a.position.x + (o ? o.x : 0), py = a.position.y + (o ? o.y : 0), pz = a.position.z + (o ? o.z : 0);
      const b = { a, minX: px - a.bounds.x, maxX: px + a.bounds.x,
        minY: py - a.bounds.y, maxY: py + a.bounds.y, minZ: pz - a.bounds.z, maxZ: pz + a.bounds.z,
        x0: Math.floor((px - a.bounds.x) / CELL), x1: Math.floor((px + a.bounds.x) / CELL),
        y0: Math.floor((py - a.bounds.y) / CELL), y1: Math.floor((py + a.bounds.y) / CELL),
        z0: Math.floor((pz - a.bounds.z) / CELL), z1: Math.floor((pz + a.bounds.z) / CELL) };
      b.cellCount = (b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1) * (b.z1 - b.z0 + 1);
      if (b.cellCount <= MAX_CELLS) {
        for (let x = b.x0; x <= b.x1; x++) for (let y = b.y0; y <= b.y1; y++) for (let z = b.z0; z <= b.z1; z++) {
          const key = cellKey(x, y, z);
          let bucket = cells.get(key);
          if (!bucket) cells.set(key, bucket = []);
          bucket.push(b);
        }
      } else large.push(b);
      return b;
    });
    const consider = (a, b) => {
      if (a === b) return;
      const ai = a.a._netIndex, bi = b.a._netIndex;
      const key = Math.min(ai, bi) * 1e6 + Math.max(ai, bi);
      if (seenPairs.has(key)) return;
      seenPairs.add(key);
      if (b.minX > a.maxX || b.maxX < a.minX) return;
      if (b.minY > a.maxY || b.maxY < a.minY) return;
      if (b.minZ > a.maxZ || b.maxZ < a.minZ) return;
      now.get(a.a).add(b.a); now.get(b.a).add(a.a);
    };
    for (const a of box) {
      if (active && !active.has(a.a)) continue;
      if (a.cellCount > MAX_CELLS) {
        for (const b of box) consider(a, b);
        continue;
      }
      for (let x = a.x0; x <= a.x1; x++) for (let y = a.y0; y <= a.y1; y++) for (let z = a.z0; z <= a.z1; z++) {
        for (const b of cells.get(cellKey(x, y, z)) || []) consider(a, b);
      }
      for (const b of large) consider(a, b);
    }
    for (const a of list) {
      const prev = a._prevEntContacts || new Set();
      const cur = now.get(a);
      const axis = a.velocity.mag() > 0 ? a.velocity.clone().normalize() : ZERO;
      for (const b of cur) if (!prev.has(b)) {
        const force = new GameVector3(Math.abs(b.mass || 1) * Math.abs(a.velocity.x || 0), 0, Math.abs(b.mass || 1) * Math.abs(a.velocity.z || 0));
        a._entityContacts.push({ other: b, force, axis });
        const ev = { tick: this.currentTick, entity: a, other: b, axis, force };
        a._channels.EntityContact.fire(ev);
        this._channels.EntityContact.fire(ev);
      }
      for (const b of prev) if (!cur.has(b)) {
        a._entityContacts = a._entityContacts.filter((c) => c.other !== b);
        const ev = { tick: this.currentTick, entity: a, other: b, axis, force: ZERO };
        a._channels.EntitySeparate.fire(ev);
        this._channels.EntitySeparate.fire(ev);
      }
      a._prevEntContacts = cur;
    }
  }
  _wishVector(p, yaw) {
    const k = this._keys, joy = this._joy || { x: 0, y: 0 };
    const fwd = { x: -Math.sin(yaw), z: -Math.cos(yaw) };
    const right = { x: -fwd.z, z: fwd.x };
    let vf = (k.w ? 1 : 0) - (k.s ? 1 : 0) + (-joy.y);
    let vr = (k.d ? 1 : 0) - (k.a ? 1 : 0) + joy.x;
    if (p.swapInputDirection) { const t = vf; vf = vr; vr = -t; }
    const rev = p.reverseInputDirection;
    if (rev === GameInputDirection.VERTICAL || rev === GameInputDirection.BOTH) vf = -vf;
    if (rev === GameInputDirection.HORIZONTAL || rev === GameInputDirection.BOTH) vr = -vr;
    const dis = p.disableInputDirection;
    if (dis === GameInputDirection.BOTH || dis === GameInputDirection.VERTICAL) vf = 0;
    if (dis === GameInputDirection.BOTH || dis === GameInputDirection.HORIZONTAL) vr = 0;
    let x = fwd.x * vf + right.x * vr, z = fwd.z * vf + right.z * vr;
    const len = Math.hypot(x, z);
    if (len > 1) { x /= len; z /= len; }
    return { x, z, moving: len > 1e-6 };
  }
  _stepPlayer(p, ent) {
    if (![ent.position.x, ent.position.y, ent.position.z].every(Number.isFinite)) {
      this._respawn("坐标异常");
      return;
    }
    // 物理是 15.6Hz 的定步 tick，渲染是 rAF 的 ~60Hz。镜头若直接盯 tick 之后的
    // ent.position，就会以 64ms 为步长一格一格地蹦（跑 0.4 格/tick、跳 0.5 格/tick），
    // 这正是"走路跑步跳跃都在晃"的主因。这里记下本 tick 的起点，渲染层按
    // 累加器余量在起点与终点之间插值，画面就跟得上时间而不是节拍。
    this._prevP = { x: ent.position.x, y: ent.position.y, z: ent.position.z };
    const wish = this._wishVector(p, this._yaw);
    const swimming = this._inFluid(ent, p.scale);
    const flying = p.spectator || (!!p.flying && p.canFly && !swimming);
    const sprint = this._keys.shift && !this._keys.ctrl && p.runButton !== false;
    const crouch = this._keys.ctrl && p.enableCrouch && !flying && !swimming;
    const speed = flying ? p.flySpeed : swimming ? p.swimSpeed : crouch ? p.crouchSpeed : sprint ? p.runSpeed : p.walkSpeed;
    const accel = flying ? p.flyAcceleration : swimming ? p.swimAcceleration : crouch ? p.crouchAcceleration
      : sprint ? p.runAcceleration : p.walkAcceleration;
    let vy = this._vy;
    if (flying) {
      const wantY = (this._keys.space ? 1 : 0) - (this._keys.ctrl ? 1 : 0);
      vy += (wantY * speed - vy) * clamp(p.flyAcceleration * 0.25, 0, 1);
    } else if (swimming) {
      // 水下手感照 Minecraft：按住空格上浮、松手缓沉、头露出水面就漂平。
      // 这里用"往目标速度收敛"而不是"给一个冲量再靠阻力衰减"：后者松手后会带着
      // 残余上速继续飘将近一秒，看着像不受控，实测也确实飘过头。
      // 官方只给了 swimSpeed(0.4)/swimAcceleration(0.1) 两个默认值，没有浮力常数，
      // 所以比例系数是按手感定的；单位仍是 格/tick，不要当秒用。
      const headUnder = this._headInFluid(ent, p.scale);
      const wantVy = this._keys.space ? p.swimSpeed * 0.7
        : headUnder ? -p.swimSpeed * 0.3 : 0;
      // 0.3/tick 是"水的竖直阻力"，约 3 帧收敛到目标速度。
      // 挂在 swimAcceleration 上会太软：松手后带着残余上速还要往上飘半秒多，
      // 看着像不受控，实测确实会飘过头。
      vy += (wantVy - vy) * 0.3;
    } else {
      // 重力全程恒定，不对上升段/下落段做区分；跳跃手感只由起跳初速（JUMP_V_SCALE）
      // 和下面的"松手收速"两处控制。
      vy += this.gravity;
      vy *= 1 - this.airFriction;
    }
    if (vy < -3) vy = -3; // 终端速度
    const blend = clamp(accel, 0, 1);
    // 腾空后的水平目标按 jumpSpeedFactor(0.85) 略收，而不是在起跳那一 tick 把现有
    // 速度一刀砍掉 15%——后者会让跑跳在离地瞬间明显一顿。
    const airborne = !this._grounded && !flying && !swimming;
    const tgtSpeed = airborne && p.jumpSpeedFactor ? speed * p.jumpSpeedFactor : speed;
    if (wish.moving) {
      ent.velocity.x += (wish.x * tgtSpeed - ent.velocity.x) * blend;
      ent.velocity.z += (wish.z * tgtSpeed - ent.velocity.z) * blend;
    } else {
      const damp = flying ? 0.85 : swimming ? 0.85 : crouch ? 0.55 : 0.6;
      ent.velocity.x *= damp;
      ent.velocity.z *= damp;
      if (Math.abs(ent.velocity.x) < 1e-4) ent.velocity.x = 0;
      if (Math.abs(ent.velocity.z) < 1e-4) ent.velocity.z = 0;
    }
    // 跳跃 / 二段跳
    this._coyote = this._grounded ? 0.12 : Math.max(0, this._coyote - TICK_MS / 1000);
    this._jumpBuf = Math.max(0, this._jumpBuf - TICK_MS / 1000);
    // 空格在水里是"上浮"，不该同时被当成跳跃/二段跳。二段跳那一支以前没判 swimming，
    // 而它写的 vy = doubleJumpPower(0.9) 发生在上面那段游泳钳制**之后**，
    // 于是游着游着按空格会突然弹射出去，完全绕开了 swimSpeed 上限。
    if (this._jumpBuf > 0 && !flying && !swimming && p.enableJump) {
      if ((this._grounded || this._coyote > 0) && p.jumpPower > 0) {
        // 官方 d.ts 把 jumpPower(0.96) 标成起跳瞬时 vy、gravity(-0.1) 全程恒定，
        // 照字面用就是 4.6 格跳高 + 1.2 秒滞空（见文件头 JUMP_V_SCALE）。
        // jumpAccelerationFactor 这个字段曾误用为上升段减重力（实测跳到 8 格）
        // 和加到初速（过不了 2 格墙），两条路径都已删掉。
        vy = Math.sqrt(2 * (Math.abs(this.gravity) || 0.1) * GameRuntime.jumpRise(p.jumpPower));
        this._jumpPhase = true;
        this._jumpBaseY = ent.position.y;
        this._jumpBuf = 0;
        this._coyote = 0;
        this._doubleJumpUsed = false;
        this._fireButtonEvent(GameButtonType.JUMP);
      } else if (this._doubleJumpButton && p.enableDoubleJump && !this._doubleJumpUsed && p.doubleJumpPower > 0) {
        const gMag = Math.abs(this.gravity) || 0.1;
        const singlePeak = GameRuntime.jumpRise(p.jumpPower);
        const extraPeak = GameRuntime.doubleJumpRise(p.doubleJumpPower);
        const baseY = Number.isFinite(this._jumpBaseY) ? this._jumpBaseY : ent.position.y;
        const targetPeak = Number.isFinite(this._jumpBaseY) ? singlePeak + extraPeak : extraPeak;
        const remain = Math.max(0.2, targetPeak - Math.max(0, ent.position.y - baseY));
        vy = Math.max(vy, Math.sqrt(2 * gMag * remain));
        this._doubleJumpUsed = true;
        this._flipT = 0.42;
        ent._flipT = 0.42;
        this._fireButtonEvent(GameButtonType.DOUBLE_JUMP);
        this._playAt(p.doubleJumpSound, ent.position);
      } else if ((this._grounded || this._coyote > 0) && p.jumpPower <= 0) {
        // 地图脚本把 jumpPower 设成 0 是合法的官方玩法（赛车模板就用跳跃键吃加速道具）。
        // 但按下去毫无反应会被当成"游戏坏了"，所以说明一句是谁关的、为什么。节流 4 秒。
        this._jumpBuf = 0;
        const now = performance.now();
        if (!this._jumpBlockedAt || now - this._jumpBlockedAt > 4000) {
          this._jumpBlockedAt = now;
          this.toast("这张地图的脚本关掉了跳跃（player.jumpPower = 0）");
        }
      }
    }
    this._doubleJumpButton = false;
    if (p.doubleJumpButton) p.doubleJumpButton = false;
    if (vy <= 0) this._jumpPhase = false;
    this._vy = vy;
    ent.velocity.y = vy;
    const half = 0.3 * (p.scale || 1), height = 1.8 * (p.scale || 1);
    const wasGrounded = this._grounded, prevVy = vy;
    const res = this._moveEntity(ent, ent.velocity.x, ent.velocity.y, ent.velocity.z, half, height, p.spectator, p);
    this._grounded = res.grounded;
    if (this._grounded) { this._jumpBaseY = null; this._flipT = 0; ent._flipT = 0; }
    if (res.blockedX) ent.velocity.x = 0;
    if (res.blockedZ) ent.velocity.z = 0;
    if (res.blockedY) this._vy = 0;
    // 弹跳垫 / 传送带（须在 blockedY 归零之后应用，否则落地会把弹速清掉）
    const fx = res.footFx;
    if (fx && !p.spectator) {
      if (fx.y) { this._vy = Math.max(this._vy, fx.y); this._jumpPhase = false; this._grounded = false; }
      if (fx.x || fx.z) { ent.position.x += fx.x; ent.position.z += fx.z; }
    }
    ent.velocity.y = this._vy;
    if (this._grounded && !wasGrounded && prevVy < -0.5) {
      this._landShake = Math.min(0.05, Math.abs(prevVy) * 0.035);
      this._landT = 0;
      this._playAt(p.landSound, ent.position);
    }
    if (flying) p.moveState = GamePlayerMoveState.FLYING;
    else if (swimming) p.moveState = GamePlayerMoveState.SWIM;
    else if (this._grounded) p.moveState = GamePlayerMoveState.GROUND;
    else if (vy > 0) p.moveState = this._doubleJumpUsed ? GamePlayerMoveState.DOUBLE_JUMP : GamePlayerMoveState.JUMP;
    else p.moveState = GamePlayerMoveState.FALL;
    p.walkState = !wish.moving ? (crouch ? GamePlayerWalkState.CROUCH : GamePlayerWalkState.NONE)
      : crouch ? GamePlayerWalkState.CROUCH : sprint ? GamePlayerWalkState.RUN : GamePlayerWalkState.WALK;
    if (wish.moving && this._grounded && !swimming) {
      this._stepAccum += Math.hypot(ent.velocity.x, ent.velocity.z);
      if (this._stepAccum > 0.55) { this._stepAccum = 0; this._playAt(p.stepSound, ent.position); }
    }
    // yaw=0 时面向 -Z（three.js 与相机前向的口径）。旧写法给的是 +Z，
    // 于是角色永远正对着第三人称镜头——玩家看到的是自己角色的脸，
    // 而镜头里的"前方"其实是角色的背后。默认值本来就是 (0,0,-1)，这里跟它对齐。
    p.facingDirection = new GameVector3(-Math.sin(this._yaw), 0, -Math.cos(this._yaw));
    // 官方表现：角色朝实际移动方向转身，没有横向速度时才跟镜头同向。
    // RELATIVE 是「镜头相对身体固定」：身体刚性对齐镜头，否则侧移之后身体与镜头会错开。
    if (ent._lookYaw != null) ent._obj.rotation.y = ent._lookYaw;
    else {
      const vx = ent.velocity.x, vz = ent.velocity.z;
      if (p.cameraMode === GameCameraMode.RELATIVE) ent._faceYaw = this._yaw;
      else if (vx * vx + vz * vz > 1e-4) {
        // 部件组朝 +Z 是"脸"，而旋转 θ 之后本地 -Z 才落在 (-sinθ, -cosθ) 上；
        // 角色网格又整体被转过 180°（让默认第三人称看到的是背），所以这里必须取反。
        // 少取反一次的后果是：人往前挪、脸朝后走，看着就是"行走方向不对"。
        const want = Math.atan2(-vx, -vz);
        const cur = ent._faceYaw == null ? want : ent._faceYaw;
        let d = want - cur;
        while (d > Math.PI) d -= Math.PI * 2;
        while (d < -Math.PI) d += Math.PI * 2;
        ent._faceYaw = cur + d * 0.28;
      } else if (ent._faceYaw == null) ent._faceYaw = this._yaw;
      ent._obj.rotation.y = ent._faceYaw;
    }
    if (p.movementBounds) {
      // 官方语义是「移动边界」：越界应当被夹回界内并清掉朝外速度，而不是把人扔回出生点
      const mb = p.movementBounds, q = ent.position;
      let clamped = false;
      for (const ax of ["x", "y", "z"]) {
        if (q[ax] < mb.lo[ax]) { q[ax] = mb.lo[ax]; clamped = true; }
        else if (q[ax] > mb.hi[ax]) { q[ax] = mb.hi[ax]; clamped = true; }
      }
      if (clamped) { ent.velocity.set(0, 0, 0); this._vy = 0; }
    }
    // 掉出世界（y<0，世界底就是 0）立刻回到出生点，与 movementBounds 是两回事
    if (ent.position.y < 0) this._respawn();
    else if (ent.position.y > this.e.world.shape[1] + 12) this._respawn("飞出世界上限");
    else if (![ent.position.x, ent.position.y, ent.position.z].every(Number.isFinite)) this._respawn("坐标异常");
  }
  _stepBody(e2) {
    if (![e2.position.x, e2.position.y, e2.position.z].every(Number.isFinite)) {
      e2.velocity.set(0, 0, 0);
      return;
    }
    const foot = this._footFx(e2);
    const b = e2.bounds;
    const by = Math.abs(b.y), yOff = -by;
    const speedSq = e2.velocity.x * e2.velocity.x + e2.velocity.y * e2.velocity.y + e2.velocity.z * e2.velocity.z;
    // 官方场景模型多数只是 fixed=false，并无重力也无速度；让它们休眠，避免每 tick 对全场景做无效碰撞扫描。
    if (!e2.gravity && speedSq < 1e-10 && !foot) {
      if (speedSq) e2.velocity.set(0, 0, 0);
      const fluidCells = (Math.abs(b.x) * 2 + 1) * (by * 2 + 1) * (Math.abs(b.z) * 2 + 1);
      if (fluidCells <= 64) this._syncFluidContacts(e2, this._fluidOverlap(e2, Math.abs(b.x), by * 2, yOff), null);
      return;
    }
    if (e2.gravity) e2.velocity.y += this.gravity;
    e2.velocity.x *= 1 - this.airFriction;
    e2.velocity.z *= 1 - this.airFriction;
    const res = this._moveEntity(e2, e2.velocity.x, e2.velocity.y, e2.velocity.z, Math.abs(b.x), by * 2, !e2.collides, null, yOff);
    const rest = e2.restitution || 0;
    if (res.blockedY) {
      e2.velocity.y = Math.abs(e2.velocity.y) * rest * 0.5 > 0.02 ? -e2.velocity.y * rest : 0;
      e2._groundedVox = true;
    }
    if (res.blockedX) e2.velocity.x = -e2.velocity.x * rest;
    if (res.blockedZ) e2.velocity.z = -e2.velocity.z * rest;
    if (foot) {
      e2.velocity.x += foot.x;
      e2.velocity.y += foot.y;
      e2.velocity.z += foot.z;
    }
  }
  // yOff：碰撞盒底相对 ent.position 的偏移。玩家 position 就是脚底（0），
  // 实体 position 是盒心（-半高），漏掉这个偏移会让实体盒整体上移一格、该挡的不挡。
  _moveEntity(ent, dx, dy, dz, half, height, ghost, player, yOff = 0) {
    const out = { grounded: false, blockedX: false, blockedY: false, blockedZ: false, remX: 0, remZ: 0 };
    if (ghost) {
      ent.position.x += dx; ent.position.y += dy; ent.position.z += dz;
      return out;
    }
    const base = (y) => y + yOff;
    const apply = (axis, amt) => {
      const p = ent.position;
      const nx = axis === "x" ? p.x + amt : p.x;
      const ny = axis === "y" ? p.y + amt : p.y;
      const nz = axis === "z" ? p.z + amt : p.z;
      const hit = this._boxHitsVoxel(nx, base(ny), nz, half, height);
      if (hit) {
        if (player) this._emitVoxelContact(ent, hit, axis, amt);
        return true;
      }
      const solids = this._solidsNear(nx, base(ny), nz, half, height, ent);
      if (solids.length) {
        if (axis !== "y") for (const s of solids) this._pushSolid(s, axis, amt);
        const left = this._solidsNear(nx, base(ny), nz, half, height, ent);
        if (left.length) {
          if (axis === "y" && amt < 0) {
            let top = -Infinity;
            for (const s of left) if (Number.isFinite(s.y) && Number.isFinite(s.by)) top = Math.max(top, s.y + s.by);
            if (Number.isFinite(top)) p.y = top - yOff;
          }
          return true;
        }
      }
      p.set(nx, ny, nz); return false;
    };
    // 子步推进：返回是否被挡住，并把没走完的余量记进 out，供踏步时续走（而不是重发整段）
    const travel = (axis, amt) => {
      const rem = axis === "x" ? "remX" : axis === "z" ? "remZ" : null; // Y 没有余量语义，别串台
      if (!amt) return false;
      let left = Math.abs(amt);
      const dir = Math.sign(amt);
      while (left > 1e-6) {
        const s = Math.min(left, 0.15);
        if (apply(axis, dir * s)) { if (rem) out[rem] = dir * left; return true; }
        left -= s;
      }
      if (rem) out[rem] = 0;
      return false;
    };
    out.blockedY = travel("y", dy);
    out.grounded = out.blockedY ? dy < 0 : this._groundProbe(ent, half, height, yOff);
    out.blockedX = travel("x", dx);
    out.blockedZ = travel("z", dz);
    if (out.grounded && (out.blockedX || out.blockedZ)) {
      // 自动踏步：抬升同样走子步，撞不到东西才继续；过不去就原样退回，绝不白送高度
      const y0 = ent.position.y, yTop = y0 + STEP_UP;
      let wall = false;
      while (ent.position.y < yTop - 1e-6) {
        if (apply("y", Math.min(0.15, yTop - ent.position.y))) { wall = true; break; }
      }
      if (wall) apply("y", -(ent.position.y - y0));
      else {
        const bx = travel("x", out.remX), bz = travel("z", out.remZ);
        if (bx && bz) apply("y", -(ent.position.y - y0));
        else {
          out.blockedX = bx; out.blockedZ = bz;
          let down = ent.position.y - y0;
          while (down > 1e-6) { if (apply("y", -Math.min(0.1, down))) break; down -= 0.1; }
          out.grounded = this._groundProbe(ent, half, height, yOff);
          if (player && out.grounded) this._vy = Math.max(0, this._vy);
        }
      }
    }
    out.footFx = this._footFx(ent);
    const fluids = this._fluidOverlap(ent, half, height, yOff);
    if (player) this._syncFluidContacts(ent, fluids, player);
    else this._syncFluidContacts(ent, fluids, null);
    return out;
  }
  // 脚下格子的玩法效果：官方 block-spec 的 velocity（弹跳垫 [0,1.25,0]、传送带 [-0.25,0,0]），
  // 方向按方块旋转码绕 Y 旋转；站立接触有 ±0.26 格的容差。
  _footFx(ent) {
    const w = this.e.world;
    const x = Math.floor(ent.position.x), z = Math.floor(ent.position.z);
    for (const d of [0.02, 0.14, 0.26]) {
      const y = Math.floor(ent.position.y - d);
      if (!w.inBounds(x, y, z)) continue;
      const id = w.get(x, y, z);
      if (!id) continue;
      const b = this._block(id);
      if (b && b.velocity) {
        const v = rotateVecByTurn(b.velocity, w.getRot(x, y, z));
        return { x: v[0], y: v[1], z: v[2] };
      }
      return null;
    }
    return null;
  }
  _boxHitsVoxel(x, y, z, half, height) {
    const w = this.e.world;
    const x0 = Math.floor(x - half), x1 = Math.floor(x + half);
    const y0 = Math.floor(y + 0.001), y1 = Math.floor(y + height - 0.001);
    const z0 = Math.floor(z - half), z1 = Math.floor(z + half);
    for (let bx = x0; bx <= x1; bx++) for (let by = y0; by <= y1; by++) for (let bz = z0; bz <= z1; bz++) {
      const id = this._solidAt(bx, by, bz);
      if (id) return { x: bx, y: by, z: bz, id };
    }
    return null;
  }
  _solidAt(x, y, z) {
    const w = this.e.world;
    if (x < 0 || y < 0 || z < 0 || x >= w.shape[0] || y >= w.shape[1] || z >= w.shape[2]) return 0;
    const id = w.get(x, y, z);
    if (!id) return 0;
    const b = this._block(id);
    if (!b) return id;
    return b.fluid ? 0 : id; // 官方 block-spec：glass/ice/barrier 都是 transparent 却挡人，只有 fluid（含 air）不挡
  }
  _fluidAt(x, y, z) {
    const w = this.e.world;
    if (x < 0 || y < 0 || z < 0 || x >= w.shape[0] || y >= w.shape[1] || z >= w.shape[2]) return 0;
    const id = w.get(x, y, z);
    if (!id) return 0;
    const b = this._block(id);
    return b && b.fluid ? id : 0;
  }
  _fluidOverlap(ent, half, height, yOff = 0) {
    const out = [], seen = new Set();
    const fy = ent.position.y + yOff;
    const x0 = Math.floor(ent.position.x - half), x1 = Math.floor(ent.position.x + half);
    const y0 = Math.floor(fy), y1 = Math.floor(fy + height);
    const z0 = Math.floor(ent.position.z - half), z1 = Math.floor(ent.position.z + half);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
      const id = this._fluidAt(x, y, z);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({ x, y, z, voxel: id, volume: 1 });
    }
    return out;
  }
  /** 只采"胸口那一格"的话，水只到腰、或者人正浮在水面那一档，全部判定成"不在水里"——
      于是浅水区走起来跟岸上一样，跳进去也沉到底。脚 / 身 / 头三处任意一处命中液体就算，
      这跟 _fluidOverlap 给脚本看的接触列表是同一个口径。 */
  _inFluid(ent, scale) {
    const s = scale || 1;
    const x = Math.floor(ent.position.x), z = Math.floor(ent.position.z);
    const fy = Math.floor(ent.position.y);
    for (const dy of [0, 0.5 * s, 0.9 * s, 1.5 * s]) if (this._fluidAt(x, fy + Math.floor(dy), z)) return true;
    return false;
  }
  /** 头是否埋进液体：决定相机染色。跟 _inFluid 分开，因为第三人称镜头经常还在水面之上。 */
  _headInFluid(ent, scale) {
    const s = scale || 1;
    return this._fluidAt(Math.floor(ent.position.x), Math.floor(ent.position.y + 1.5 * s), Math.floor(ent.position.z));
  }
  _syncFluidContacts(ent, fluids, player) {
    const prevIds = new Set(ent._prevFluidContacts.map((c) => c.voxel));
    const nowIds = new Set(fluids.map((c) => c.voxel));
    for (const c of fluids) if (!prevIds.has(c.voxel)) {
      const ev = { tick: this.currentTick, entity: ent, voxel: c.voxel };
      ent._channels.FluidEnter.fire(ev);
      this._channels.FluidEnter.fire(ev);
      if (player) this._playAt(player.enterWaterSound, ent.position);
    }
    for (const c of ent._prevFluidContacts) if (!nowIds.has(c.voxel)) {
      const ev = { tick: this.currentTick, entity: ent, voxel: c.voxel };
      ent._channels.FluidLeave.fire(ev);
      this._channels.FluidLeave.fire(ev);
      if (player) this._playAt(player.leaveWaterSound, ent.position);
    }
    ent._fluidContacts = fluids;
    ent._prevFluidContacts = fluids;
  }
  _emitVoxelContact(ent, hit, axis, amt) {
    const a = { x: 0, y: 0, z: 0 };
    a[axis] = -Math.sign(amt);
    const key = `${hit.x},${hit.y},${hit.z}`;
    if (!ent._voxelContacts.some((v) => `${v.x},${v.y},${v.z}` === key)) {
      const c = { x: hit.x, y: hit.y, z: hit.z, voxel: hit.id, force: new GameVector3(0, Math.abs(amt) * (ent.mass || 1), 0), axis: new GameVector3(a.x, a.y, a.z) };
      ent._voxelContacts.push(c);
      const ev = { tick: this.currentTick, entity: ent, ...c };
      ent._channels.VoxelContact.fire(ev);
      this._channels.VoxelContact.fire(ev);
    }
    ent._voxelContacts = ent._voxelContacts.slice(-16);
    ent._voxelSeen = ent._voxelSeen || new Set();
    ent._voxelSeen.add(key);
  }
  // 官方 onVoxelSeparate：曾经接触过的方块这一帧不再接触才算脱离；不做追踪就是条死通道
  _settleVoxelSeparate() {
    for (const ent of this.entities) {
      if (!ent._voxelSeen || !ent._voxelSeen.size) continue;
      const live = new Set(ent._voxelContacts.map((c) => `${c.x},${c.y},${c.z}`));
      for (const key of [...ent._voxelSeen]) {
        if (live.has(key)) continue;
        ent._voxelSeen.delete(key);
        const [x, y, z] = key.split(",").map(Number);
        const ev = { tick: this.currentTick, entity: ent, x, y, z, voxel: this.e.world.get(x, y, z) };
        ent._channels.VoxelSeparate.fire(ev);
        this._channels.VoxelSeparate.fire(ev);
      }
    }
  }
  _groundProbe(ent, half, height, yOff = 0) {
    const y = ent.position.y + yOff;
    if (this._boxHitsVoxel(ent.position.x, y - 0.02, ent.position.z, half, height)) return true;
    return this._solidsNear(ent.position.x, y - 0.02, ent.position.z, half, height, ent).length > 0;
  }
  _block(id) { return this.e.atlas.byId(baseId(id)); }
  _respawn(reason) {
    const p = this.player, ent = this.playerEntity;
    const sp = p.spawnPoint;
    const top = this._topAt(sp.x, sp.z);
    ent.position.set(sp.x || top[0] + 0.5, sp.y || top[1] + 0.02, sp.z || top[2] + 0.5);
    this._vy = 0;
    this._grounded = false;
    this._prevP = null;
    this._jumpBaseY = null;
    this._flipT = 0;
    if (ent) ent._flipT = 0;
    ent.velocity.set(0, 0, 0);
    ent.hp = ent.maxHp;
    p.dead = false;
    this._playAt(p.spawnSound, ent.position);
    this._chatLine(reason === "死亡" ? "你倒下了，已回到出生点"
      : reason === "手动" ? "已回到出生点"
      : reason === "坐标异常" ? "检测到异常坐标，已回到出生点"
      : "掉出世界，已回到出生点", "#e0b968", "sys");
    const ev = { tick: this.currentTick, entity: ent };
    p._channels.Respawn.fire(ev);
    this._channels.Respawn.fire(ev);
  }

  /* ---------------- 相机 ---------------- */
  _updateCamera(dt) {
    const r = this.e.renderer, p = this.player, ent = this.playerEntity;
    if (!p || !ent) return;
    if (![ent.position.x, ent.position.y, ent.position.z].every(Number.isFinite)) return;
    const k = clamp(dt * 22, 0, 1);
    this._yaw += (this._tYaw - this._yaw) * k;
    this._pitch += (this._tPitch - this._pitch) * k;
    const euler = new THREE.Euler(this._pitch, this._yaw, 0, "YXZ");
    r.camera.quaternion.setFromEuler(euler);
    p.cameraYaw = this._yaw;
    p.cameraPitch = this._pitch;
    const eye = EYE_HEIGHT * (p.scale || 1);
    const rp = this._rp || ent.position;
    let cx = rp.x, cy = rp.y + eye, cz = rp.z;
    // 起伏按"走过的距离"而不是按时间推进：物理是 15.6Hz，用 dt 累加出来的频率和
    // 步频不同源，看着就是镜头在原地抖。这里一格算一步，2.4 rad/格 ≈ 跑 2.4Hz、走 1.3Hz。
    const gait = this._grounded ? Math.hypot(ent.velocity.x, ent.velocity.z) : 0;
    if (gait > 0.01 && p.walkState !== GamePlayerWalkState.NONE && p.walkState !== GamePlayerWalkState.CROUCH) {
      const run = p.walkState === GamePlayerWalkState.RUN;
      this._bob += gait * 1000 / TICK_MS * dt * 2.4;
      cy += Math.sin(this._bob) * (run ? 0.018 : 0.01);
    }
    if (this._landShake > 0.0005) {
      // 落地震屏用衰减正弦，不用每帧随机数：随机数在 60Hz 下就是白噪声，
      // 连着跳几下叠起来正是玩家说的"视角极其晃动"。
      this._landT = (this._landT || 0) + dt;
      cy += Math.sin(this._landT * 24) * this._landShake;
      this._landShake *= Math.pow(0.002, dt);
    }
    const mode = p.cameraMode;
    if (mode === GameCameraMode.FOLLOW || mode === GameCameraMode.RELATIVE) {
      const ease = (cur, want, rate) => (cur == null ? want : cur + (want - cur) * (1 - Math.exp(-dt * rate)));
      const dir = new THREE.Vector3(0, 0, -1).applyEuler(euler);
      // 上一条以前取的是 camera.getWorldDirection()：本帧末尾那次为「过肩」而做的
      // lookAt 会把镜头俯角改写进四元数，下一帧的反向射线于是带着这个俯角，
      // 命中点变→lift 变→lookAt 变——贴墙和上下车时这条闭环自己就能振荡起来。
      // 直接用平滑后的 yaw/pitch 取前向，相机摆位就不再回头读自己。
      const tgt = (p.cameraEntity && p.cameraEntity !== ent && p.cameraEntity.position)
        ? p.cameraEntity.position : new GameVector3(cx, cy, cz);
      const frame = this._frameScale(ent);
      let want = p.cameraDistance * frame.k;
      // 必须忽略玩家自己的实体：官方赛车模板上车后会 entity.mesh = 汽车，
      // 于是这条从眼位往回打的射线第一个命中的就是自己那个盒子（实测 distance 0），
      // dist 被夹到 0.22 的贴身下限，结果 1.3 格长的车壳糊满整屏、什么都看不见。
      // 第三人称相机本来就不该被它正在跟随的那个实体挡住。
      const back = this._raycast(tgt, { x: -dir.x, y: -dir.y, z: -dir.z },
        { maxDistance: want + 0.6, ignoreFluid: true, ignoreEntities: [ent] });
      // 贴墙时把镜头收到墙外：0.8 的硬下限会让镜头留在几何体里（穿模），只保留一个很小的贴身下限。
      // 收得越紧就越往上抬成「过肩」，否则人物会顶满画面、看不见前面的路。
      if (back.hit) want = Math.min(want, Math.max(0.22, back.distance - 0.24));
      // 拉近必须当帧到位（否则一整帧穿模），拉远缓手；射线命中点逐帧抖动时，
      // 只有缓动能让镜头不跟着抽搐。
      this._camDist = (back.hit && this._camDist != null && want < this._camDist) ? want : ease(this._camDist, want, 7);
      const wantLift = back.hit ? clamp((2.4 - this._camDist) * 0.34, 0, 0.85) : 0;
      this._camLift = ease(this._camLift, wantLift, 9);
      this._camFrameLift = ease(this._camFrameLift, frame.lift || 0, 6);
      const dist = this._camDist, lift = this._camLift;
      r.camera.position.set(tgt.x - dir.x * dist, tgt.y - dir.y * dist + lift, tgt.z - dir.z * dist);
      if (lift > 0.02) r.camera.lookAt(tgt.x, tgt.y + lift * 0.55, tgt.z);
      else if (this._camFrameLift > 0.02) r.camera.lookAt(tgt.x, tgt.y + this._camFrameLift, tgt.z);
    } else if (mode === GameCameraMode.FPS) {
      r.camera.position.set(cx, cy, cz);
    } else if (mode === GameCameraMode.FIXED) {
      const cp = toVec3(p.cameraPosition), ct = toVec3(p.cameraTarget), up = toVec3(p.cameraUp, new GameVector3(0, 1, 0));
      r.camera.position.set(cp.x, cp.y, cp.z);
      r.camera.up.set(up.x, up.y, up.z);
      r.camera.lookAt(ct.x, ct.y, ct.z);
    }
    if (mode !== GameCameraMode.FIXED) {
      r.camera.position.y = clamp(r.camera.position.y, 0.35, this.e.world.shape[1] + 8);
      // cameraFovY 官方默认 0.25（垂直视场角），按半圈比例换算为度：0.25 → 45°
      const deg = clamp((p.cameraFovY || PLAYER_DEFAULTS.cameraFovY) * 180, 20, 150);
      if (Math.abs(r.camera.fov - deg) > 0.02) { r.camera.fov = deg; r.camera.updateProjectionMatrix(); }
    }
    const headId = this._fluidAt(Math.floor(r.camera.position.x), Math.floor(r.camera.position.y), Math.floor(r.camera.position.z));
    this._underWater = !!headId;
    // 官方表现：镜头浸到哪种流体就用哪种颜色染色（岩浆红、水蓝、牛奶白…）
    // 图集里的 fluidColor 是 0..1 的浮点三元组，不是 0-255 字节。
    // 以前这里写的是 `c[0] << 16 | c[1] << 8 | c[2]`：位移会先把浮点截成整数，
    // 于是水的 [0.1,0.8,1] 算出 0x000001——近乎纯黑，而且它是个"真值"，
    // 后面那个兜底色永远不会生效。水下全黑就是这么来的。
    const fb = headId ? this._block(baseId(headId)) : null;
    const raw = fb && fb.fluidColor ? fb.fluidColor : null;
    r.setUnderwater && r.setUnderwater(this._underWater, raw ? liftTint(raw) : 0x2b6f78);
  }
  raycastFromEyes(maxDist) {
    const r = this.e.renderer;
    const dir = new THREE.Vector3();
    r.camera.getWorldDirection(dir);
    const o = r.camera.position;
    return this._raycast({ x: o.x, y: o.y, z: o.z }, { x: dir.x, y: dir.y, z: dir.z }, { maxDistance: maxDist || 6 });
  }
  _updateEntitiesVisual(dt) {
    for (const e2 of this.entities) {
      if (e2.destroyed || !e2._obj) continue;
      // 编辑器里的场景模型由编辑器摆位；一旦被运行时驱动（重力/被推动）就跟随实体位置
      if (!e2._external || e2._driven || e2._obj.position.distanceToSquared(e2.position) > 1e-8) {
        const vp = this._visualPos(e2); e2._obj.position.set(vp.x, vp.y, vp.z);
      }
      if (e2._mixer) e2._mixer.update(dt);
      else if (e2._motionPlaying && !e2._external) e2._obj.rotation.y += dt * 1.2;
      this._steerVehicleMesh(e2, dt);
      this._stepParticles(e2, dt);
      this._syncEntityVisibility(e2);
      this._updateAvatar(e2, dt);
      this._updateBlobShadow(e2);
    }
  }
  /** 脚下那点暗：只给玩家、联机分身和真正会动的实体。
   *  一张图里 170 个静态场景件全挂就是 170 个额外 draw call，不值。 */
  _updateBlobShadow(e2) {
    const isMe = e2 === this.playerEntity;
    const moving = e2.gravity && !e2.fixed;
    const isPeer = !isMe && !e2.player && e2._netAnim != null;
    if (!isMe && !isPeer && !moving) return;
    if (!e2._blob) { e2._blob = blobShadowMesh(); e2._obj.add(e2._blob); }
    const b = e2._blob;
    const p = this.player;
    const hide = isMe && (p.invisible || p.spectator
      || p.cameraMode === GameCameraMode.FPS || (e2._meshHolder && e2._meshHolder.children.length));
    if (hide) { b.visible = false; return; }
    const vp = this._visualPos(e2);
    const hit = this._raycast({ x: vp.x, y: vp.y + 0.12, z: vp.z }, { x: 0, y: -1, z: 0 },
      { maxDistance: 3.4, ignoreFluid: true, ignoreEntities: [e2] });
    if (!hit || !hit.hit) { b.visible = false; return; }      // 悬空/跳起来了：没有落脚面就别硬画
    const gap = Math.max(0, Math.min(3.4, vp.y - hit.hitPosition.y));
    const fade = 1 - gap / 3.4;
    const foot = Math.max(0.3, Math.max(e2.bounds?.[0] || .5, e2.bounds?.[2] || .5));
    const size = (isMe ? 1.15 : foot * 2.3) * (1 + gap * 0.16);
    b.visible = fade > 0.06;
    b.position.set(0, hit.hitPosition.y - e2.position.y + 0.02, 0);
    b.scale.set(size, size, 1);
    b.material.opacity = 0.9 * fade * fade;
  }

  /** 车辆网格跟着行进方向转。
   *
   * 官方 .vb → glTF 的转换没有保留动画轨道，而官方恰恰是靠 motion 轨道驱动车头朝向的——
   * 轨道一丢，网格就永远停在导出时那个朝向。实测 汽车模板-1 的车头在 −X
   * （前轮 x≈1.4、后轮 x≈93、尾翼 x≈132.6），行进方向却是 +Z，于是车"横着开"。
   *
   * 轴向不写死在代码里，按几何量：水平方向上的长轴＝车长，靠近模型枢轴的那一端算车头
   * （官方导出把枢轴放在车头，所以包围盒中心相对 holder 原点偏哪边，车头就朝反边）。
   * 中心几乎与枢轴重合时判不出方向，宁可不转也不要瞎转。 */
  /** 脚下那点暗：只给玩家、联机分身和真正会动的实体。
   *  一张图里 170 个静态场景件全挂就是 170 个额外 draw call，不值。 */
  _updateBlobShadow(e2) {
    const isMe = e2 === this.playerEntity;
    const moving = e2.gravity && !e2.fixed;
    const isPeer = !isMe && !e2.player && e2._netAnim != null;
    if (!isMe && !isPeer && !moving) return;
    if (!e2._blob) { e2._blob = blobShadowMesh(); e2._obj.add(e2._blob); }
    const b = e2._blob;
    const p = this.player;
    const hide = isMe && (p.invisible || p.spectator
      || p.cameraMode === GameCameraMode.FPS || (e2._meshHolder && e2._meshHolder.children.length));
    if (hide) { b.visible = false; return; }
    const vp = this._visualPos(e2);
    const hit = this._raycast({ x: vp.x, y: vp.y + 0.12, z: vp.z }, { x: 0, y: -1, z: 0 },
      { maxDistance: 3.4, ignoreFluid: true, ignoreEntities: [e2] });
    if (!hit || !hit.hit) { b.visible = false; return; }      // 悬空/跳起来了：没有落脚面就别硬画
    const gap = Math.max(0, Math.min(3.4, vp.y - hit.hitPosition.y));
    const fade = 1 - gap / 3.4;
    const foot = Math.max(0.3, Math.max(e2.bounds?.[0] || .5, e2.bounds?.[2] || .5));
    const size = (isMe ? 1.15 : foot * 2.3) * (1 + gap * 0.16);
    b.visible = fade > 0.06;
    b.position.set(0, hit.hitPosition.y - e2.position.y + 0.02, 0);
    b.scale.set(size, size, 1);
    b.material.opacity = 0.9 * fade * fade;
  }

  /** 车辆网格跟着行进方向转。
   *
   * 官方 .vb → glTF 的转换没有保留动画轨道，而官方恰恰是靠 motion 轨道驱动车头朝向的——
   * 轨道一丢，网格就永远停在导出时那个朝向。实测 汽车模板-1 的前轮在 x≈1.4、
   * 后轮 x≈93、尾翼 x≈132.6（车头在 −X），而行进方向是 +Z，于是车"横着开"。
   *
   * 做法不靠推算角度：每帧直接量"车尾→车头"在世界里的方向，转一个最短角把它对齐到速度方向。
   * 车头方向由模型自己的**部件命名**给出（前轮 / 后轮 / 尾翼…），中英都收，
   * 因为 VOXA 建模与官方模板可能出现任一种。这样符号不可能算反——
   * 前几版用"枢轴在车头"和解析式推角度，先后错成横着开、倒着开。
   * 认不出部件名的网格（纯场景件）返回 null，一律不转，绝不把作者摆好的朝向改坏。 */
  _carParts(ent) {
    const holder = ent._meshHolder;
    if (!holder) return null;
    if (holder._parts) return holder._parts;
    const FRONT = /前|头|front|nose|steer/i, REAR = /后|尾|翼|排|喷|rear|tail|wing|exhaust|jet/i;
    const f = [], r = [];
    holder.traverse((o) => {
      if (!o.name || !o.isObject3D) return;
      if (FRONT.test(o.name)) f.push(o);
      else if (REAR.test(o.name)) r.push(o);
    });
    const parts = (f.length && r.length) ? { f, r } : null;
    holder._parts = parts;
    return parts;
  }
  _steerVehicleMesh(ent, dt) {
    if (!ent.isPlayer || !ent._meshHolder || !ent._meshHolder.children.length) return;
    const holder = ent._meshHolder;
    const sp = Math.hypot(ent.velocity.x, ent.velocity.z);
    if (sp < 0.05) return;                       // 太慢时方向没意义，保持原朝向
    const parts = this._carParts(ent);
    if (!parts) return;
    const avg = (list) => {
      const v = new THREE.Vector3();
      for (const o of list) v.add(o.getWorldPosition(new THREE.Vector3()));
      return v.divideScalar(list.length);
    };
    const axis = avg(parts.f).sub(avg(parts.r));  // 车尾 → 车头
    axis.y = 0;
    if (axis.lengthSq() < 1e-6) return;
    const cur = Math.atan2(axis.x, axis.z);
    const want = Math.atan2(ent.velocity.x, ent.velocity.z);
    let d = want - cur;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    if (Math.abs(d) > Math.PI * 0.62) d *= 0.25;  // 掉头（倒车/撞回来）时慢一点转，别瞬间翻面
    else d *= clamp(dt * 7, 0, 1);
    const base = holder._steerBase;
    holder.quaternion.setFromEuler(new THREE.Euler(0, holder._steerYaw = (holder._steerYaw || 0) + d, 0, "YXZ"));
    if (base) holder.quaternion.multiply(base);
  }
  /** 第三人称相机要框住主体。官方 cameraDistance 是绝对值（默认 8.5 格），
   *  而赛车模板把 player.scale 设成 0.13、车只有 0.6 格高——按 8.5 格看过去，
   *  车在画面里只占约 18%，像个玩具。这里按"主体高度相对未缩放玩家(1.8 格)的比例"
   *  收镜头距离并抬高注视点，使主体在画面里的大小与正常人物相当；
   *  未缩放的玩家比例正好是 1，所以默认观感不变。 */
  _frameScale(ent) {
    if (this.player.cameraFrameSubject === false) return { k: 1, lift: 0 };
    // 每帧重算包围盒会把角色迈步时抬腿的摆动也量进去：h 随步频变，k 跟着变，
    // 镜头距离于是以步频推拉——这就是"走路跑步镜头晃"里最难发现的那一条。
    // 0.4 秒才量一次，量到的值再由相机那边缓使用完。
    const c = this._frameScaleCache;
    const now = performance.now();
    if (c && c.ent === ent && now - c.t < 400) return c;
    let h = 1.8;
    try {
      const src = (ent._meshHolder && ent._meshHolder.children.length) ? ent._meshHolder
        : (ent._avatar || ent._obj);
      if (src) {
        const box = new THREE.Box3().setFromObject(src);
        const size = box.getSize(new THREE.Vector3());
        if (size.y > 0.02) {
          h = size.y;
          const ctr = box.getCenter(new THREE.Vector3());
          const out = { k: clamp(h / 1.8, 0.2, 1), lift: clamp(ctr.y - ent.position.y - h * 0.45, 0, 1.2) };
          this._frameScaleCache = Object.assign({ ent, t: now }, out);
          return this._frameScaleCache;
        }
      }
    } catch { /* 量不到就按原样 */ }
    this._frameScaleCache = { ent, t: now, k: 1, lift: 0 };
    return this._frameScaleCache;
  }
  _updateAvatar(ent, dt) {
    const av = ent._avatar;
    if (!av) return;
    const parts = av.userData.parts;
    const rig = av.userData.rig || {};
    const base = rig.base || {};
    const p = ent.player;
    // 本地看自己的 walkState/moveState，别人的分身看网线带过来的动作码（_netAnim）。
    // 节拍必须挂在每个角色自己身上：以前共用 this._animT，两个人并排走时腿是同一个
    // 相位，看着像照镜子，不像两个独立的人。
    const st = p ? this._animCode() : (ent._netAnim || "idle");
    const run = st === GamePlayerWalkState.RUN;
    const walk = st === GamePlayerWalkState.WALK;
    const crouch = st === GamePlayerWalkState.CROUCH;
    const swim = st === GamePlayerMoveState.SWIM;
    const flying = st === GamePlayerMoveState.FLYING;
    const air = st === GamePlayerMoveState.JUMP || st === GamePlayerMoveState.DOUBLE_JUMP
      || st === GamePlayerMoveState.FALL;
    if (typeof ent._animT !== "number") ent._animT = p ? 0 : Math.random() * 6;
    ent._animT += dt * (run ? 11 : (walk || swim) ? 7 : crouch ? 4.5 : 0);
    const amp = run ? 0.78 : walk ? 0.52 : swim ? 0.42 : crouch ? 0.3 : 0;
    const t = ent._animT;
    const s = Math.sin(t) * amp;
    if (air) {
      // 腾空那一档不能当成"站着"：腿分开放下、手抬起来，否则在别人眼里
      // 跳一下就是一具假人贴着地面平移过去。
      parts.legL.rotation.x = -0.3;
      parts.legR.rotation.x = 0.18;
      parts.armL.rotation.x = -0.75;
      parts.armR.rotation.x = -0.75;
    } else if (swim) {
      parts.legL.rotation.x = s * 0.5;
      parts.legR.rotation.x = -s * 0.5;
      parts.armL.rotation.x = -1.25 + s * 0.35;
      parts.armR.rotation.x = -1.25 - s * 0.35;
    } else {
      parts.legL.rotation.x = s;
      parts.legR.rotation.x = -s;
      parts.armL.rotation.x = -s * 0.85;
      parts.armR.rotation.x = s * 0.85;
    }
    // 膝盖只在腿往后蹬的那半拍里弯，往前摆时基本伸直。
    // 有髋无膝是"人偶在滑冰"这种廉价感的第二来源（第一是直角盒子）。
    if (rig.kneeL) rig.kneeL.rotation.x = air ? 0.55 : Math.max(0, parts.legL.rotation.x) * 0.95;
    if (rig.kneeR) rig.kneeR.rotation.x = air ? 0.2 : Math.max(0, -parts.legR.rotation.x) * 0.95;
    // 肘永远带一点弯（直挺挺垂着的手臂像两根棍），摆到身前时更弯。
    // 绕 +x 是往后，所以手臂角度取负才是"往前"。
    const elbowOf = (a) => -(0.2 + 0.5 * Math.max(0, -a));
    if (rig.elbowL) rig.elbowL.rotation.x = elbowOf(parts.armL.rotation.x);
    if (rig.elbowR) rig.elbowR.rotation.x = elbowOf(parts.armR.rotation.x);
    parts.armL.rotation.z = flying ? -1.35 : -0.05;
    parts.armR.rotation.z = flying ? 1.35 : 0.05;
    // 躯干前倾 + 上半身起伏（脚仍踏着地）：让重量落在动作里，
    // 否则整个角色是一块在平移的积木。待机时起伏退化成呼吸。
    const lean = amp * 0.1;
    parts.body.rotation.x = lean;
    parts.head.rotation.x = -lean * 0.5;
    const bob = amp > 0 ? Math.abs(Math.sin(t)) * 0.026 * amp : Math.sin(t * 0.5) * 0.007;
    for (const k of ["head", "body", "armL", "armR"]) {
      if (base[k] != null) parts[k].position.y = base[k] + bob;
    }
    if (ent._flipT > 0) {
      ent._flipT = Math.max(0, ent._flipT - dt);
      av.rotation.x = (1 - ent._flipT / 0.42) * Math.PI * 2;
    } else if (av.rotation.x) av.rotation.x = 0;
    // 官方把 color/metalness/emissive/shininess 归到「显示」类：脚本里赋值就要立刻看到
    if (p && !av.userData.textured) {
      // 贴图人偶不跟着 player.color 染色：MC 皮肤本身就是配色，再乘一层
      // 玩家色会把脸和衣服一起糊成同一种色调。
      const cc = p.color ? colorTriple(p.color) : [1, 1, 1];
      const key = `${cc[0]},${cc[1]},${cc[2]}|${p.metalness || 0}|${p.emissive || 0}|${p.shininess || 0}`;
      if (av.userData._lookKey !== key) { av.userData._lookKey = key; this._applySkinLook(p, ent); }
    }
  }
  _syncEntityVisibility(ent) {
    if (!ent._obj) return;
    if (ent.isPlayer) {
      const p = this.player;
      // 第一/固定镜头看不见自己的身体；player.invisible 只隐藏人物本体，
      // 换成载具 mesh 之后载具仍要可见 —— 否则「上车」就变成凭空消失
      const camHides = p.cameraMode === GameCameraMode.FPS || p.cameraMode === GameCameraMode.FIXED;
      const hasMesh = !!(ent._meshName && ent._meshHolder && ent._meshHolder.children.length);
      if (ent._avatar) {
        ent._avatar.visible = !p.invisible && !camHides && !hasMesh;
        // player.scale 只作用于人物本体；载具 mesh 用 meshScale 独立控制，不能被二次缩放
        const ps = p.scale || 1;
        if (Math.abs(ent._avatar.scale.x - ps) > 1e-4) ent._avatar.scale.setScalar(ps);
      }
      if (ent._meshHolder) ent._meshHolder.visible = !ent.meshInvisible && !camHides;
      const av = ent._avatar ? ent._avatar.visible : false;
      const mh = ent._meshHolder ? ent._meshHolder.visible : false;
      ent._obj.visible = av || mh;
      const vp = this._visualPos(ent);
      ent._obj.position.set(vp.x, vp.y, vp.z);
      return;
    }
    // 编辑器的实体标记盒在运行模式里没有意义，start() 里已经关掉了。
    // 这一句是它复活的地方：标记盒的 group 就是外部实体的 _obj，
    // 无条件 ent._obj.visible = !ent.meshInvisible 等于每帧把关掉的框全部打开。
    if (ent._meshDirect && ent._editorModel && ent._obj.userData && ent._obj.userData.batched) {
      ent._editorModel.hidden = ent.meshInvisible || ent.destroyed;
      return;
    }
    ent._obj.visible = ent._obj.userData && ent._obj.userData.marker ? false : !ent.meshInvisible;
    if (!ent._external) ent._obj.position.set(ent.position.x, ent.position.y, ent.position.z);
    if (ent._obj.visible && !ent._external && ent._lookYaw != null) ent._obj.rotation.y = ent._lookYaw;
  }

  /* ---------------- 区域 ---------------- */
  _addZone(cfg) {
    const rt = this;
    const z = {
      bounds: cfg.bounds instanceof GameBounds3 ? cfg.bounds : new GameBounds3(toVec3(cfg.min || cfg.lo), toVec3(cfg.max || cfg.hi)),
      selector: cfg.selector || "player",
      massScale: cfg.massScale ?? 1,
      force: toVec3(cfg.force, new GameVector3()),
      _occupants: new Set(),
      _removed: false,
    };
    // 官方 GameZoneConfig 的环境覆盖键很多且会增补，按前缀通配带上，避免白名单漏键
    for (const k of Object.keys(cfg)) if (/^(fog|rain|snow|sky)[A-Z]/.test(k)) z[k] = cfg[k];
    if (cfg.name != null) z.name = cfg.name;
    if (cfg.id != null) z.id = cfg.id;
    // 区域当门用：编辑器里填一个目标（世界 id / 发布 id / 名字），走进去就换图。
    // 官方没有"门"这个物件，图与图之间靠 world.teleport，而绝大多数作者写不出那段脚本，
    // 所以同一个字段在面板上也开给不写代码的人填。
    if (cfg.goto != null && String(cfg.goto).trim()) z.goto = String(cfg.goto).trim();
    z._channels = attachChannels(z, ["Enter", "Leave"]);
    z.entities = () => [...z._occupants];
    z.remove = () => {
      if (z._removed) return;
      z._removed = true;
      rt.zones = rt.zones.filter((x) => x !== z);
    };
    rt.zones.push(z);
    return z;
  }

  /* ---------------- 世界之门 ---------------- */
  /** 传送目标 → {kind:"world"|"pub", id, title, author}，认不出来就 null。
   *  取用全在 backend.js：体验版那份没有服务端，换掉之后这里只会拿到 null，
   *  于是门给出"找不到要去的那张图"，而不是一串 404。 */
  async _resolveGoto(target) {
    return (await backend.findWorld(target)) || (await backend.findPub(target));
  }

  /** 真的走一趟：先把未保存的编辑落盘，再记下从哪来，最后换页。
   *  作者预览时丢掉未保存的改动，比"传送没成功"严重得多，所以落盘这步不能省。 */
  async _goto(target) {
    if (this._going) throw Object.assign(new Error("已经在传送了"), { status: "UNKNOWN" });
    const dest = await this._resolveGoto(target);
    if (!dest) throw Object.assign(new Error("找不到要去的那张图"), { status: "UNKNOWN" });
    if (dest.kind === "world" && dest.id === String(this.e.worldId || "")) {
      throw Object.assign(new Error("已经在这张图里了"), { status: "UNKNOWN" });
    }
    this._going = true;
    try {
      if (this.e.state && this.e.state.dirty && this.e.save) await this.e.save();
      const from = { id: String(this.e.worldId || ""), title: (this.e.state && this.e.state.meta && this.e.state.meta.name) || "上一张图", at: Date.now() };
      try { sessionStorage.setItem("ly.cameFrom", JSON.stringify(from)); } catch { /* 隐私模式下记不住就算了，不值得为此打断传送 */ }
      if (dest.kind === "world") {
        backend.gotoWorld(dest.id, from.title);
      } else {
        await backend.gotoPub(dest, from.title);
      }
      return { serverId: "local" };
    } catch (e) { this._going = false; throw e; }
  }
  _stepZones() {    if (!this.zones.length) return;
    const tick = this.currentTick;
    for (const z of this.zones) {
      if (z._removed) continue;
      const list = this._query(z.selector);
      const inside = new Set();
      for (const e2 of list) {
        if (!z.bounds.intersects(getEntityBounds(e2))) continue;
        inside.add(e2);
        if (!z._occupants.has(e2)) {
          z._occupants.add(e2);
          z._channels.Enter.fire({ tick, entity: e2 });
          // 门只对"这张屏幕前的玩家"生效：联机分身是别人客户端投过来的影子，
          // 替他换图会让他自己那边对不上，所以 isPlayer 之外一概不动。
          if (z.goto && e2.isPlayer && !this._going) {
            const me = this;
            me._goto(z.goto).catch((err) => {
              me.toast(err && err.message ? "这道门：" + err.message : "这道门不通", true);
              z.goto = null;   // 失败一次就把门拆了：站在门里的人不该被同一句提示刷屏
            });
          }
        }
        const f = z.force;
        if (f && (f.x || f.y || f.z)) {
          // massScale=0 像重力（与质量无关），1 像风（力除以质量）
          const m = z.massScale === 0 ? 1 : Math.max(0.05, (e2.mass || 1) * (z.massScale ?? 1));
          if (e2.isPlayer) {
            if (f.y) this._vy = (this._vy || 0) + f.y / m;
            e2.velocity.x += f.x / m;
            e2.velocity.z += f.z / m;
          } else {
            e2.velocity.x += f.x / m;
            e2.velocity.y += f.y / m;
            e2.velocity.z += f.z / m;
          }
        }
      }
      for (const e2 of [...z._occupants]) if (!inside.has(e2)) {
        z._occupants.delete(e2);
        z._channels.Leave.fire({ tick, entity: e2 });
      }
      z._inside = inside;
    }
  }
  _updateZonesVisual() {
    let env = null;
    for (const z of this.zones) if (z._inside && z._inside.size) env = pickEnv(z) || env;
    this._zoneEnv = env;
  }

  // call/callAsync 的本地落点：没有平台桥接时记一次并回传 undefined，保持官方返回形状
  _bridgeCall(key, value) {
    this._calls = this._calls || [];
    this._calls.push({ key: String(key), value, tick: this.currentTick });
    return undefined;
  }
  static isClientScript(name, entry) {
    if (entry && typeof entry === "object") {
      if (entry.client === true) return true;
      if (entry.type === 7 || entry.type === "client") return true;
      if (entry.type === 1 || entry.type === "server") return false;
    }
    return /client/i.test(String(name));
  }
  // API 批量写方块（官方示例里有 127×127 的循环）不能每格重建一次网格、每格响一次放置音
  _flushVoxelDirty() {
    const cells = this._voxelDirty && this._voxelDirty.size ? [...this._voxelDirty.values()] : [];
    if (this._voxelDirty) this._voxelDirty.clear();
    for (const c of cells) this.e.renderer.markDirty(c[0], c[1], c[2]);
    if (!this._net || this._netApplying) { this._netEntTick = 0; return; }
    // 世界改动不是直转给某一个人，而是交给服务端叠加后再发给所有人（包括自己）：
    // 两个人同时挖同一格时，落地顺序由服务端定序，各端才会收敛到同一个世界。
    if (cells.length || ++this._netEntTick >= NET_ENT_EVERY) {
      this._netEntTick = 0;   // 发完就归零：不归零的话计数会一直大于阈值，每 tick 都发一次空包
      this._net.op(cells, this._netEntityDelta());
    }
  }
  /** 与上一次发出去的位姿比一遍，只报真的动了的实体。
   *  键用「实体名#创建序号」：官方语义里 entity.id 就是名字，而名字在一张图里
   *  可以重复（场景模型普遍叫"草地4-10"），只按名字当键会把两个模型的位置互相覆盖。
   *  创建序号在各端一致的前提是"大家跑的是同一份快照、同一套脚本"——这个前提
   *  成立（房间就是按发布快照开的），但它确实是前提，不是被证明的事实。 */
  _netEntityDelta() {
    const out = [];
    const seen = this._netEntSeen || (this._netEntSeen = new Set());
    seen.clear();
    for (const ent of this.entities) {
      if (!ent || ent.isPlayer || (ent._tags && ent._tags.has("netplayer")) || !ent.position) continue;
      const key = ent._netKey || (ent._netKey = `${ent.id || "e"}#${ent._netIndex}`);
      seen.add(key);
      const p = ent.position;
      const ry = ent._lookYaw != null ? ent._lookYaw : (ent._obj ? ent._obj.rotation.y : 0);
      const sc = ent.scale != null ? ent.scale : 1;
      const cur = [Math.round(p.x * 1000) / 1000, Math.round(p.y * 1000) / 1000, Math.round(p.z * 1000) / 1000,
        Math.round(ry * 1000) / 1000, sc];
      const last = this._netEntOut && this._netEntOut.get(key);
      if (last && last.every((v, i) => Math.abs(v - cur[i]) < 1e-4)) continue;
      (this._netEntOut || (this._netEntOut = new Map())).set(key, cur);
      out.push([key, ...cur]);
      if (out.length >= 120) break; // 一条包不摊平整个场景：剩下的下一轮再报
    }
    return out;
  }
  /** 把服务端定序后发来的世界改动落到本地。_netApplying 防回声：落地时产生的脏格
   *  不能再发回去，否则一次编辑会在房间里来回放大成无限循环。 */
  _netApplyWorld(msg) {
    if (!msg || (msg.seq != null && msg.seq <= (this._netWorldSeq || 0))) return;
    if (msg.seq != null) this._netWorldSeq = msg.seq;
    this._netApplying = true;
    try {
      for (const c of (msg.v || [])) {
        const [x, y, z, id, rot] = c.map(Number);
        if (![x, y, z, id, rot].every(Number.isFinite)) continue;
        if (id === 0) this.e.world.set(x | 0, y | 0, z | 0, 0, 0);
        else this.e.world.set(x | 0, y | 0, z | 0, id | 0, rot & 3);
        this.e.renderer.markDirty(x | 0, y | 0, z | 0);
      }
      for (const e of (msg.e || [])) {
        const key = e[0]; const ent = this._entityByKey(key);
        if (!ent) continue;
        ent.position.set(Number(e[1]), Number(e[2]), Number(e[3]));
        const ry = Number(e[4]); if (Number.isFinite(ry)) { ent._lookYaw = ry; if (ent._obj) ent._obj.rotation.y = ry; }
        const sc = Number(e[5]);
        if (Number.isFinite(sc) && sc > 0) { ent.scale = sc; if (ent._obj) ent._obj.scale.setScalar(sc); }
        // 把"上一次发出去的值"对齐成刚收到的值，否则本地 diff 会立刻把它原样回发一次
        (this._netEntOut || (this._netEntOut = new Map())).set(key, [e[1], e[2], e[3], e[4], e[5]]);
      }
    } finally { this._netApplying = false; }
  }
  _entityByKey(key) {
    const hash = String(key).lastIndexOf("#");
    const name = hash > 0 ? String(key).slice(0, hash) : String(key);
    const idx = hash > 0 ? Number(String(key).slice(hash + 1)) : 0;
    let n = 0;
    for (const ent of this.entities) {
      if (!ent || ent.isPlayer || String(ent.id) !== name) continue;
      if (n === idx) return ent;
      n++;
    }
    return null;
  }
  // 引擎托管计时器：随运行结束统一回收，避免脚本回调打到已销毁实体
  _addTimer(fn, ms, repeat) {
    if (typeof fn !== "function") return 0;
    const id = this._timerId++;
    this._timers.set(id, { fn, at: performance.now() + (+ms || 0), repeat: +repeat || 0 });
    return id;
  }
  /* ---------------- 环境 ---------------- */
  // 官方 sunPhase 是 0..1 归一量（0=06:00、0.25=12:00、0.5=18:00、0.75=子夜），
  // 官方推进公式 timeOfDay = (sunPhase + sunFrequency * tick) % 1；太阳方向由相位派生，不用弧度存
  _stepEnvironment() {
    if (this.lightMode === "natural" && this.gameRules.doDaylightCycle !== false) {
      this.sunPhase = ((this.sunPhase + this.sunFrequency * (this.timeScale || 1)) % 1 + 1) % 1;
      this.lunarPhase = (this.sunPhase + 0.5) % 1;
      this.time = ((this.sunPhase + 0.25) * 24000) % 24000;
    }
    if (!this._sunDirFixed) {
      // 相位→方向用 renderer 里的唯一一份实现，编辑器预览与运行时不可能再漂移
      const d = sunDirFromPhase(this.sunPhase);
      this.sunDirection = new GameVector3(d[0], d[1], d[2]);
    }
    if (this.gameRules.doWeatherCycle !== false) this._stepWeather();
  }
  // doWeatherCycle：每约 60 秒换一次天气目标，雨/雪/雷的密度线性过渡
  _stepWeather() {
    const WX = { clear: [0, 0, 0], rain: [0.8, 0, 0], snow: [0, 0.7, 0], thunder: [0.9, 0, 0.6] };
    if (!this._wx) {
      this._wx = { kind: this.rainDensity > 0.4 ? (this.thunderDensity > 0.2 ? "thunder" : "rain") : this.snowDensity > 0.4 ? "snow" : "clear", next: this.currentTick + (this.weatherCycleTicks || 3600) };
    }
    const want = WX[this._wx.kind] || WX.clear;
    this.rainDensity += (want[0] - this.rainDensity) * 0.004;
    this.snowDensity += (want[1] - this.snowDensity) * 0.004;
    this.thunderDensity += (want[2] - this.thunderDensity) * 0.004;
    if (this.currentTick < this._wx.next) return;
    const pool = ["clear", "rain", "snow", "thunder"];
    let k = this._wx.kind;
    while (k === this._wx.kind) k = pool[(Math.random() * pool.length) | 0];
    this._wx.kind = k;
    this._wx.next = this.currentTick + (this.weatherCycleTicks || 3600);
    this.say({ clear: "天气放晴", rain: "开始下雨了", snow: "开始下雪了", thunder: "雷阵雨来了" }[k]);
  }
  _applyEnvironment() {
    const r = this.e.renderer;
    const env = this._zoneEnv || {};
    // 夜晚度用 sun.js 里那一条曲线，和编辑器/天空着色器完全一致。
    // 原来这里是 clamp(1 - max(0,y)*2.4, 0, 1)：太阳一落到地平线就直接算"全黑"，
    // 于是运行时黎明/黄昏的 night=1，而编辑器同一时刻是 0.5 —— 晨昏蒙影在两边不是一回事。
    const night = nightFromElev(this.sunDirection.y);
    // 自然天空保留夜空蓝色：午夜不再把六个天空通道同时压到原来的 1/4 变成灰黑。
    const skyNight = this.lightMode === "natural" ? Math.min(night, 0.55) : night;
    r.setTerrain({
      // 不能把 y 夹成 Math.max(0.05, y)：renderer 是从 sunDir.y 反推 night 的，
      // 而这个向量还要按长度归一，z 分量 0.3 会把夹出来的 0.05 稀释成 0.164 ——
      // 于是**午夜的天空比黎明还亮**（实测 night：午夜 0.000 / 黎明 0.148）。
      // 太阳该落下去就让它落下去，夜晚度改用下面显式传进去的同一个 night。
      sunDir: [this.sunDirection.x, this.sunDirection.y, this.sunDirection.z],
      night: this.lightMode === "natural" ? skyNight : night,
      // 亮度必须夹到 0..1：官方 blob 的 sky.sunColor 实测是**千分制**（赤碧城存 1000），
      // 六面天光走 rgbHex 时已被 clamp01 救回，只有这一条是直接把颜色当亮度乘出去的，
      // 于是老存档即使不重新导入也不会把画面糊成一片白。
      sunIntensity: Math.min(1, luma(this.sunLight)) * (1 - night * 0.9) * 2.6,
      ambient: Number.isFinite(+this.globalLight) ? Math.max(0, Math.min(1, +this.globalLight)) : 0.1 + (1 - night) * 0.18,
      skyTop: rgbHex(this.skyTopLight, skyNight),
      skyBottom: rgbHex(this.skyBottomLight, skyNight),
      skyLeft: rgbHex(this.skyLeftLight, skyNight), skyRight: rgbHex(this.skyRightLight, skyNight),
      skyFront: rgbHex(this.skyFrontLight, skyNight), skyBack: rgbHex(this.skyBackLight, skyNight),
      globalLight: this.globalLight,
      fogColor: this.lightMode === "natural" ? rgbHex(this.skyTopLight, skyNight) : rgbHex(this.fogColor, night),
      fogDensity: env.fogEnabled ? (env.fogUniformDensity ?? env.fogDensity ?? this.fogUniformDensity) : this.fogUniformDensity,
      fogStartDistance: env.fogEnabled ? (env.fogStartDistance ?? this.fogStartDistance) : this.fogStartDistance,
      maxFog: env.fogEnabled ? (env.fogMax ?? this.maxFog) : this.maxFog,
      fogHeightOffset: this.fogHeightOffset, fogHeightFalloff: this.fogHeightFalloff,
      glow: 0.9 + night * 0.5,
    });
    const snowTexture = env.snowTexture ?? this.snowTexture;
    r.setWeather({
      rain: env.rainEnabled ? env.rainDensity : this.rainDensity,
      snow: env.snowEnabled ? env.snowDensity : this.snowDensity,
      thunder: this.thunderDensity,
      cloud: Math.max(this.e.state.terrain?.weatherLevels?.cloud || 0, Math.max(this.rainDensity, this.snowDensity) * .6),
      wind: this.e.state.terrain?.weatherLevels?.wind ?? 0,
      // 官方雨雪的尺寸/颜色/速度/方向都得进画面，不能只剩密度一个旋钮
      rainColor: env.rainEnabled ? env.rainColor : this.rainColor,
      rainSizeLo: env.rainSizeLo ?? this.rainSizeLo, rainSizeHi: env.rainSizeHi ?? this.rainSizeHi,
      rainSpeed: env.rainSpeed ?? this.rainSpeed, rainDirection: env.rainDirection ?? this.rainDirection,
      rainInterference: env.rainInterference ?? this.rainInterference,
      snowColor: env.snowEnabled ? env.snowColor : this.snowColor,
      snowSizeLo: env.snowSizeLo ?? this.snowSizeLo, snowSizeHi: env.snowSizeHi ?? this.snowSizeHi,
      snowFallSpeed: env.snowFallSpeed ?? this.snowFallSpeed, snowSpinSpeed: env.snowSpinSpeed ?? this.snowSpinSpeed,
      snowTexture: snowTexture ? this._assetUrl(snowTexture) : "",
    });
    const lut = this.player?.colorLUT || "";
    if (lut !== this._appliedLut) {
      this._appliedLut = lut;
      r.setColorLUT(lut ? this._assetUrl(lut) : "");
    }
    this._syncAmbient();
    for (const s of this._sounds) s._applyVolume();
  }

  // 把 skin / skinInvisible 两份官方状态真正落到人偶的 6 块挂点上
  _applySkinLook(p, ent) {
    const av = ent && ent._avatar;
    // 骨骼皮肤（机甲）不参与分部位染色：它的颜色是模型自己的材质，
    // 而 parts 里放的是姿态代理、不是 Object3D，往下走会在 node.traverse 上抛错。
    if (av && av.userData.rigSkin) return;
    const parts = av && av.userData && av.userData.parts;
    if (!parts) return;
    const cc = p && p.color ? colorTriple(p.color) : null;
    const tint = cc ? new THREE.Color(cc[0], cc[1], cc[2]) : null;
    const mm = (p && p.metalness) || 0, em = (p && p.emissive) || 0, sh = (p && p.shininess) || 0;
    const state = {};
    for (const part of BODY_PARTS) {
      const slot = PART_SLOT[part];
      if (!slot || !parts[slot]) continue;
      const st = (state[slot] = state[slot] || { hidden: false, color: null });
      if (p.skinInvisible && p.skinInvisible[part]) st.hidden = true;
      const c = skinColorOf(p.skin && p.skin[part]);
      if (c) st.color = c;
    }
    for (const [slot, node] of Object.entries(parts)) {
      const st = state[slot] || {};
      node.visible = !st.hidden;
      // 部件是 Group：染色要落到里面标了 tint 的子网格上。
      // 头发、眼睛、腰带、鞋不带 tint，永远保持自己的颜色——否则 player.color 会把五官涂成一片。
      // 优先级：官方 skin 分部位配色 > player.color（人偶本体色，只作用于上衣）> 材质自带色
      node.traverse((mesh) => {
        if (!mesh.isMesh || !mesh.material) return;
        const mt = mesh.material;
        const kind = mesh.userData.tint;
        // skin[part] 是**具名换肤**，按官方语义整块替换；
        // player.color 是「人偶本体色」，官方默认 [1,1,1]＝不染色，所以只能**叠乘**到
        // 布料底色上。旧写法直接 copy(tint)，于是默认值白色把蓝衬衫冲成灰白——
        // 也就是说这个参数从来没起过它该起的作用，只是悄悄毁掉了原色。
        const base = mesh.userData.baseColor != null ? new THREE.Color(mesh.userData.baseColor) : null;
        let col = null;
        if (st.color && kind) col = st.color.clone();
        else if (slot === "body" && kind === "cloth" && tint && base) col = base.clone().multiply(tint);
        else if (base) col = base;
        if (col) mt.color.copy(col);
        if (!mt.isMeshStandardMaterial) return;
        mt.metalness = mm;
        mt.roughness = clamp01(1 - sh);
        if (mt.emissive) {
          // 材质本身没有自发光色时，只改 emissiveIntensity 是看不见的，得先把颜色点亮
          if (mt.userData._baseEmissive === undefined) mt.userData._baseEmissive = (mt.emissive.r + mt.emissive.g + mt.emissive.b) > 0.001;
          if (!mt.userData._baseEmissive) mt.emissive.setScalar(em > 0 ? 1 : 0);
          mt.emissiveIntensity = em > 0 ? em : 1;
        }
      });
    }
  }

  /* ---------------- 粒子 ---------------- */
  // 官方 particleSize / particleColor 都是「把存活期五等分」的阶段取值（文档默认 [1,1,1,1,1]
  // 与 5×GameRGBColor(1,1,1)），所以尺寸/颜色要按每个粒子自己的生命比例插值。
  // PointsMaterial 只有一个全局 size 做不到，故自带一个极简点精灵 shader（尺寸单位＝屏幕像素）。
  _initParticles(ent) {
    if (ent._points) {
      ent._points.removeFromParent();
      ent._points.geometry.dispose();
      ent._points.material.dispose();
      ent._points = null;
    }
    ent._pbuf = [];
    ent._pAcc = 0;
    ent._pCapacity = 0;
    ent._pRate = 0;
    ent._pRateAt = 0;
  }
  _ensureParticlePoints(ent) {
    if (ent._points) return ent._points;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(0), 3));
    const mat = new THREE.ShaderMaterial({
      uniforms: { uRatio: { value: Math.max(1, window.devicePixelRatio || 1) }, uScale: { value: 360 } },
      vertexShader: `
attribute vec3 aCol;
attribute float aSize;
uniform float uRatio;
uniform float uScale;
varying vec3 vCol;
void main() {
  vCol = aCol;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(aSize * uRatio * uScale / max(1.0, -mv.z), 0.0, 256.0);
  gl_Position = projectionMatrix * mv;
}`,
      fragmentShader: `
varying vec3 vCol;
void main() {
  float a = smoothstep(0.5, 0.28, length(gl_PointCoord - vec2(0.5)));
  if (a < 0.02) discard;
  gl_FragColor = vec4(vCol, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
      transparent: true, depthWrite: false, blending: THREE.NormalBlending,
    });
    const pts = new THREE.Points(g, mat);
    pts.visible = false;
    pts.frustumCulled = false;
    this.e.renderer.scene.add(pts);
    ent._points = pts;
    return pts;
  }
  _stepParticles(ent, dt) {
    dt = Math.min(0.1, Math.max(0, dt || 0));
    const buf = ent._pbuf || (ent._pbuf = []);
    const rate = Number.isFinite(+ent.particleRate) ? Math.max(0, +ent.particleRate) : 0;
    if (rate <= 0 && !buf.length) {
      if (ent._points && ent._points.visible) ent._points.visible = false;
      return;
    }
    const spread = Number.isFinite(+ent.particleRateSpread) ? Math.max(0, +ent.particleRateSpread) : 0;
    const limit = Math.max(1, Math.min(5000, Math.floor(ent.particleLimit || 100)));
    const now = performance.now();
    if (rate > 0 && now - (ent._pRateAt || 0) >= 1000) {
      ent._pRate = rate + Math.random() * spread;
      ent._pRateAt = now;
    }
    if (rate > 0) {
      ent._pAcc = (ent._pAcc || 0) + (ent._pRate || rate) * dt;
      let make = Math.floor(ent._pAcc);
      ent._pAcc -= make;
      while (make-- > 0 && buf.length < limit) buf.push(newParticle(ent));
      if (buf.length > limit) buf.splice(0, buf.length - limit);
    }
    const acc = toVec3(ent.particleAcceleration);
    const damp = Number.isFinite(+ent.particleDamping) ? +ent.particleDamping : 0;
    const noise = Number.isFinite(+ent.particleNoise) ? Math.max(0, +ent.particleNoise) : 0;
    const nf = Number.isFinite(+ent.particleNoiseFrequency) ? Math.abs(+ent.particleNoiseFrequency) : 60;
    const target = ent.particleTarget, tw = Number.isFinite(+ent.particleTargetWeight) ? +ent.particleTargetWeight : 0;
    const targetPos = target && (target.position || target);
    for (let i = buf.length - 1; i >= 0; i--) {
      const pr = buf[i];
      pr.t += dt;
      if (pr.t >= pr.life) { buf[i] = buf[buf.length - 1]; buf.pop(); continue; }
      const k = pr.t / pr.life;
      pr.vx += acc.x * dt; pr.vy += acc.y * dt; pr.vz += acc.z * dt;
      if (noise) {
        const s = noise * dt;
        pr.vx += (Math.random() - 0.5) * s; pr.vy += (Math.random() - 0.5) * s; pr.vz += (Math.random() - 0.5) * s;
      }
      if (tw && targetPos) {
        pr.vx += (targetPos.x - pr.x) * tw * dt;
        pr.vy += (targetPos.y - pr.y) * tw * dt;
        pr.vz += (targetPos.z - pr.z) * tw * dt;
      }
      const d = damp < 0 ? 1 + Math.min(1, -damp * dt) * (1 - k) : Math.max(0, 1 - damp * dt);
      pr.vx *= d; pr.vy *= d; pr.vz *= d;
      pr.x += pr.vx * dt; pr.y += pr.vy * dt; pr.z += pr.vz * dt;
      if (![pr.x, pr.y, pr.z, pr.vx, pr.vy, pr.vz].every(Number.isFinite)) { buf[i] = buf[buf.length - 1]; buf.pop(); }
    }
    const n = buf.length;
    if (!n) {
      if (ent._points) ent._points.visible = false;
      return;
    }
    const pts = this._ensureParticlePoints(ent);
    pts.visible = true;
    const g = pts.geometry;
    if (!g.attributes.position || ent._pCapacity < n) {
      const cap = Math.max(n, Math.min(limit, 64));
      ent._pCapacity = cap;
      g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage));
      g.setAttribute("aCol", new THREE.BufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage));
      g.setAttribute("aSize", new THREE.BufferAttribute(new Float32Array(cap), 1).setUsage(THREE.DynamicDrawUsage));
    }
    const pos = g.attributes.position.array, col = g.attributes.aCol.array, siz = g.attributes.aSize.array;
    const colors = Array.isArray(ent.particleColor) ? ent.particleColor : [ent.particleColor];
    const sizes = Array.isArray(ent.particleSize) ? ent.particleSize : [ent.particleSize];
    for (let i = 0; i < n; i++) {
      const pr = buf[i], k = pr.t / pr.life;
      pos[i * 3] = pr.x; pos[i * 3 + 1] = pr.y; pos[i * 3 + 2] = pr.z;
      const c = sampleRamp(colors, k) || [1, 1, 1];
      col[i * 3] = c[0]; col[i * 3 + 1] = c[1]; col[i * 3 + 2] = c[2];
      const sz = sampleRampNum(sizes, k);
      siz[i] = Math.max(0, (sz == null ? 1 : sz) + (pr.sizeAdd || 0));
    }
    g.attributes.position.needsUpdate = true;
    g.attributes.aCol.needsUpdate = true;
    g.attributes.aSize.needsUpdate = true;
    g.setDrawRange(0, n);
    pts.material.uniforms.uScale.value = Math.max(1, (this.e.renderer.renderer.domElement.clientHeight || 700) * 0.5);
  }

  /* ---------------- 网格 / 外观 ---------------- */
  _hideExternalSource(ent) {
    if (!ent._external || !ent._obj) return;
    this._extHiddenChildren = this._extHiddenChildren || new Map();
    for (const child of ent._obj.children) {
      if (child === ent._meshHolder) continue;
      if (!this._extHiddenChildren.has(child)) {
        this._extHiddenChildren.set(child, child.visible);
        child.visible = false;
      }
    }
  }
  _ensureMeshNodes(ent) {
    if (ent._meshHolder) return;
    ent._meshHolder = new THREE.Group();
    ent._meshOffsetNode = new THREE.Group();
    ent._meshHolder.add(ent._meshOffsetNode);
    ent._obj.add(ent._meshHolder);
  }
  _convertDirectMesh(ent) {
    const source = ent._obj;
    const clone = source.clone(true);
    clone.visible = true;
    clone.position.set(0, 0, 0); clone.quaternion.identity(); clone.scale.set(1, 1, 1);
    clone.traverse((m) => {
      if (!m.material) return;
      m.material = Array.isArray(m.material) ? m.material.map((mt) => mt.clone()) : m.material.clone();
    });
    ent._meshDirect = false;
    if (ent._editorModel) ent._editorModel.hidden = true;
    ent._meshHolder = null; ent._meshOffsetNode = null;
    this._ensureMeshNodes(ent);
    this._hideExternalSource(ent);
    source.visible = true;
    ent._meshOffsetNode.add(clone);
  }
  _setMesh(ent, name) {
    ent._meshName = name || "";
    if (!ent._obj) return;
    const base = String(name || "").replace(/.*[\\/]/, "").replace(/\.(vb|vox|glb|gltf|fbx|obj)$/i, "");
    // 编辑器已加载的场景模型直接复用；只有脚本换网格或改外观时才克隆。
    if (ent._external && !ent._meshDirect && !ent._meshHolder && ent._obj.userData && ent._obj.userData.officialPivot) {
      ent._meshDirect = true; ent._meshDirectBase = base; ent._meshHolder = ent._obj;
      this._syncEntityVisibility(ent);
      return;
    }
    if (ent._meshDirect && base === ent._meshDirectBase) { this._syncEntityVisibility(ent); return; }
    if (ent._meshDirect) this._convertDirectMesh(ent);
    this._ensureMeshNodes(ent);
    while (ent._meshOffsetNode.children.length) ent._meshOffsetNode.remove(ent._meshOffsetNode.children[0]);
    ent._mixer = null;
    ent._clips = null;
    if (!name) { this._syncEntityVisibility(ent); return; }
    const asset = (this.assets.meshes || {})[base];
    const attach = (object) => {
      const clone = object.clone(true);
      clone.traverse((m) => {
        if (!m.material) return;
        m.material = Array.isArray(m.material) ? m.material.map((mt) => mt.clone()) : m.material.clone();
      });
      ent._meshOffsetNode.add(clone);
      this._hideExternalSource(ent);
      if (clone.animations && clone.animations.length) {
        ent._clips = clone.animations;
        ent._mixer = new THREE.AnimationMixer(clone);
      }
      this._applyMeshTransform(ent);
      this._syncEntityVisibility(ent);
    };
    if (asset && asset.object) { attach(asset.object); return; }
    if (this.assets.ensureMesh && !asset?.object) {
      if (ent._meshLoadingBase !== base) {
        ent._meshLoadingBase = base;
        Promise.resolve(this.assets.ensureMesh(base)).then((loaded) => {
          ent._meshLoadingBase = "";
          const current = String(ent._meshName || "").replace(/.*[\\/]/, "").replace(/\.(vb|vox|glb|gltf|fbx|obj)$/i, "");
          if (loaded?.object && !ent.destroyed && current === base) attach(loaded.object);
        }).catch(() => { ent._meshLoadingBase = ""; });
      }
      return;
    }
    // 取不到资产就什么都不画。以前这里塞一个青色线框占位盒：一张图里几十个
    // 没导入的模型就是一堆额外绘制与包围盒，实体一多相机那条回拉射线就被拖住，
    // 表现为"视角卡"。而且运行模式里玩家要看到的是"这里没有东西"，不是作者的调试框。
    if (!this._warned.has("mesh:" + base)) {
      this._warned.add("mesh:" + base);
      consoleDiv(this.hud && this.hud.console, "未找到资产 mesh/" + base + ".vb，这个实体在运行模式里不可见（需先导入项目包或上传模型）", "warn");
    }
    this._syncEntityVisibility(ent);
  }
  _applyMeshTransform(ent) {
    if (ent._meshDirect) {
      const ds = toVec3(ent.meshScale, new GameVector3(1, 1, 1));
      const dq = ent.meshOrientation, dc = ent.meshColor, doff = toVec3(ent.meshOffset);
      const changed = Math.abs(ds.x - 1) > 1e-6 || Math.abs(ds.y - 1) > 1e-6 || Math.abs(ds.z - 1) > 1e-6
        || Math.abs(doff.x) > 1e-6 || Math.abs(doff.y) > 1e-6 || Math.abs(doff.z) > 1e-6
        || (dq && (Math.abs(dq.x) > 1e-6 || Math.abs(dq.y) > 1e-6 || Math.abs(dq.z) > 1e-6 || Math.abs(dq.w - 1) > 1e-6))
        || (dc && (Math.abs(dc.red - 1) > 1e-6 || Math.abs(dc.green - 1) > 1e-6 || Math.abs(dc.blue - 1) > 1e-6 || Math.abs(dc.alpha - 1) > 1e-6))
        || !!ent.meshMetalness || !!ent.meshEmissive || !!ent.meshShininess;
      if (!changed) return;
      this._convertDirectMesh(ent);
    }
    const holder = ent._meshHolder;
    if (!holder || !holder.children.length) return;
    const s = toVec3(ent.meshScale, new GameVector3(1 / 64, 1 / 64, 1 / 64));
    holder.scale.set(s.x, s.y, s.z);
    const o = toVec3(ent.meshOffset);
    // 官方先把 meshOffset 加在归一后的模型坐标里，再做缩放和旋转。
    holder.position.set(0, 0, 0);
    ent._meshOffsetNode.position.set(o.x, o.y, o.z);
    const q = ent.meshOrientation;
    if (q && q.w != null) holder.quaternion.set(q.x || 0, q.y || 0, q.z || 0, q.w);
    holder._steerBase = holder.quaternion.clone();
    holder._steerYaw = null;
    holder._parts = undefined;      // 换了网格要重认部件（车头朝向按命名找）
    const col = ent.meshColor;
    holder.traverse((m) => {
      if (!m.isMesh || !m.material) return;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mt of mats) {
        if (mt.color && col && col.red !== undefined) mt.color.setRGB(clamp01(col.red), clamp01(col.green), clamp01(col.blue));
        const alpha = clamp01(col?.alpha ?? 1);
        const transparent = alpha < 0.999;
        if (mt.opacity !== alpha) mt.opacity = alpha;
        if (mt.transparent !== transparent || mt.depthWrite === transparent) {
          mt.transparent = transparent; mt.depthWrite = !transparent; mt.needsUpdate = true;
        }
        if (mt.isMeshStandardMaterial) {
          mt.metalness = ent.meshMetalness || 0;
          mt.roughness = clamp01(1 - (ent.meshShininess || 0));
          if (mt.emissive) {
            // 材质自带全黑 emissive 时，只调 emissiveIntensity 是看不见的，得先把颜色点亮
            if (mt.userData._baseEmissive === undefined) {
              const be = mt.emissive.getHex();
              mt.userData._baseEmissive = (mt.emissive.r + mt.emissive.g + mt.emissive.b) > 0.001 ? be : null;
            }
            const em = ent.meshEmissive || 0;
            if (mt.userData._baseEmissive == null) mt.emissive.setScalar(em > 0 ? 1 : 0);
            mt.emissiveIntensity = em > 0 ? em : 1;
          }
        }
      }
    });
  }

  /* ---------------- 脚本沙箱与跨文件模块 ---------------- */

  /** 把 import 说明符解析到本地图的脚本名。只认相对路径与裸文件名：
   *  没有 node_modules、没有 URL，脚本能碰到的就只有这张表。 */
  _resolveModule(from, spec) {
    const s = String(spec || "").trim();
    if (!s) return null;
    const table = this._scriptTable || [];
    const base = String(from || "index.js").replace(/[^/]*$/, "");
    const rel = (s.startsWith("./") || s.startsWith("../")) ? s : s.replace(/^\//, "");
    const parts = [];
    for (const seg of (base + rel).split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") parts.pop();
      else parts.push(seg);
    }
    const key = parts.join("/");
    const cands = [key, key + ".js", /\.js$/.test(key) ? key : key + ".js"];
    for (const c of cands) {
      const hit = table.find((f) => f.name === c);
      if (hit) return hit.name;
    }
    return null;
  }

  /**
   * CommonJS 风格的 require()。官方 Arena 服务端脚本规范就是 CommonJS
   * （module.exports / require，见 box3 文档 api/notice/exportAndImport.md），
   * 而我们原先把每个脚本当独立函数体跑、连 require 这个全局都不存在，
   * 所以官方写法会直接抛 "require is not defined"。
   *
   * 循环依赖按 Node 语义返回**部分导出**而不是死锁——地图脚本里
   * "A 用 B、B 又回调 A" 是常见写法；但仍要 warn 一句，
   * 否则调一个 undefined 属性时完全看不出是环造成的。
   */
  _builtinModule(spec) {
    const s = String(spec || "").replace(/\\/g, "/");
    if (/\/(?:_server_bundle|server_bundle)\.js$/i.test(s) || /^_server_bundle\.js$/i.test(s)) {
      const hash = (v) => {
        const text = String(v || ""); let h = 2166136261;
        for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
        return (h >>> 0).toString(36).toUpperCase().padStart(7, "0");
      };
      return {
        jcode: hash,
        getInviteCode: (entity, id, mode) => {
          this._inviteCodes = this._inviteCodes || new Map();
          const who = entity?.player?.userKey || entity?.player?.userId || entity?.id || "player";
          const key = who + ":" + id, code = hash(key);
          if (mode === "set") this._inviteCodes.set(key, code);
          return this._inviteCodes.get(key) || code;
        },
      };
    }
    if (/\/competition\.js$/i.test(s) || /^competition\.js$/i.test(s)) {
      return { main: async (entity) => {
        if (!entity?.player) return;
        const r = await entity.player.dialog({ type: GameDialogType.SELECT, title: "赛事控制", options: ["创建积分赛", "加入当前赛事", "退出赛事", "查看状态"] });
        if (!r) return;
        if (r.index === 0) { this._competition = { name: "本地赛事", players: [entity.id], tick: this.currentTick }; entity.player.directMessage("赛事已创建"); }
        else if (r.index === 1) { this._competition = this._competition || { name: "本地赛事", players: [], tick: this.currentTick }; if (!this._competition.players.includes(entity.id)) this._competition.players.push(entity.id); entity.player.directMessage("已加入赛事"); }
        else if (r.index === 2) { if (this._competition) this._competition.players = this._competition.players.filter((id) => id !== entity.id); entity.player.directMessage("已退出赛事"); }
        else entity.player.directMessage(this._competition ? `当前赛事：${this._competition.name}，${this._competition.players.length} 人` : "当前没有赛事");
      } };
    }
    if (/\/skin\.js$/i.test(s) || /^skin\.js$/i.test(s)) {
      const colors = [[1,.7,.4],[.4,.8,1],[.8,.4,1],[.5,1,.7],[1,.5,.6],[.9,.9,.5],[.5,.7,1],[1,.6,.3],[.6,1,1],[.9,.6,.8],[.7,.9,.6],[.6,.8,.9],[.9,.7,.7],[.8,.8,1],[.7,1,.8]];
      const names = ["琥珀","冰蓝","星紫","森绿","绯红","鎏金","苍穹","焰橙","青瓷","樱粉","苔原","深蓝","玫瑰","银翼","薄荷"];
      return Object.fromEntries(names.map((name, i) => [String(i), {
        name, type: i % 2, style: [], skinname: "",
        effect: (entity) => { const c = colors[i]; if (entity?.player?.color?.set) entity.player.color.set(c[0], c[1], c[2], 1); },
        defaulteffect: (entity) => { if (entity?.player?.color?.set) entity.player.color.set(1, 1, 1, 1); },
      }]));
    }
    if (/\/_server_宠物v2\.js$/i.test(s)) {
      if (!this._petV2Stub) {
        const species = ["年兽", "白猫", "黑猫", "虎皮猫", "灰猫", "橘猫", "蓝猫", "狸花猫", "奶牛猫", "暹罗猫"];
        this._petV2Stub = {
          PetSpecies: Object.fromEntries(species.map((name) => [name, name])),
          PetSitType: { None: 0, StandBy: 1, BeHugged: 2, Sleep: 3 },
          storage: { getPetsByOwner: async () => [] },
          mgr: { getFollowingPetsByOwner: () => [], get: () => null, setPet: () => null, newPet: () => null },
          i18n: (_entity, key) => String(key),
        };
        consoleDiv(this.hud && this.hud.console, "宠物v2 模块未随地图导出，已启用兼容占位；旧宠物系统不受影响", "warn");
      }
      return this._petV2Stub;
    }
    return null;
  }
  _require(from, spec) {
    const resolved = this._resolveModule(from, spec);
    if (!resolved) {
      const builtin = this._builtinModule(spec);
      if (builtin) {
        const key = "\0builtin:" + spec;
        if (!this._modules.has(key)) this._modules.set(key, { exports: builtin });
        return this._modules.get(key).exports;
      }
      const have = (this._scriptTable || []).map((f) => f.name).join("、") || "（这张图没有别的脚本）";
      throw new Error(`require("${spec}") 找不到模块。本图的脚本只有：${have}。`
        + `路径要带相对前缀和扩展名，例如 require("./utils.js")。`);
    }
    if (this._modules.has(resolved)) return this._modules.get(resolved).exports;
    if (this._moduleLoading.has(resolved)) {
      consoleDiv(this.hud && this.hud.console, `循环依赖：${from} → ${resolved}，拿到的是部分导出`, "warn");
      const half = this._modules.get(resolved);
      return half ? half.exports : {};
    }
    const rec = { exports: {} };
    this._modules.set(resolved, rec);
    this._moduleLoading.add(resolved);
    try {
      const f = (this._scriptTable || []).find((x) => x.name === resolved);
      const client = this._scriptClient ? !!this._scriptClient.get(from) : false;
      this._evalScript(resolved, f ? f.code : "", f ? f.entry : null, rec, client);
      // 旧官方包把管理员表写成 Admin / ADMIN 两种大小写，模块间按自由变量读取。
      if (!this._scriptGlobal.Admin && this._scriptGlobal.ADMIN) this._scriptGlobal.Admin = this._scriptGlobal.ADMIN;
    } finally {
      this._moduleLoading.delete(resolved);
    }
    return rec.exports;
  }

  /**
   * 我们这边脚本是编译进函数体执行的，ES module 语法会变成一句看不出所以然的
   * "Unexpected token"。宁可给一句能照着改的话：本实现只支持 CommonJS，
   * 而官方 Arena 服务端规范也正是 CommonJS。
   */
  _compatScriptPatch(name, source) {
    if (name === "公告.js") {
      return source.replace(
        "const itemcontent = Object.values(tabsContent)[tabsSelected];",
        "const itemcontent = Object.values(tabsContent)[tabsSelected]; if (!itemcontent) return;"
      );
    }
    return source;
  }
  _hoistTopLevelFunctions(code) {
    const names = [];
    for (const m of String(code || "").matchAll(/^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/gm)) names.push(m[1]);
    return names.map((name) => `try { globalThis[${JSON.stringify(name)}] = ${name}; } catch {}`).join("\n");
  }
  /** 官方客户端脚本使用 ES module；浏览器里没有 vm.SourceTextModule，
   *  将项目内 import/export 转成同一套 CommonJS require，保持沙箱边界不变。 */
  _transformEsm(code) {
    let s = String(code || ""), exported = [];
    s = s.replace(/import\s+\{([\s\S]*?)\}\s+from\s+["']([^"']+)["'];?/g, (_, list, spec) => {
      const names = list.split(",").map((x) => x.trim()).filter(Boolean).map((x) => {
        const m = /^([\w$]+)\s+as\s+([\w$]+)$/.exec(x);
        return m ? `${m[1]}: ${m[2]}` : x;
      });
      return `const { ${names.join(", ")} } = require(${JSON.stringify(spec)});`;
    });
    s = s.replace(/import\s+\*\s+as\s+([\w$]+)\s+from\s+["']([^"']+)["'];?/g, (_, name, spec) => `const ${name} = require(${JSON.stringify(spec)});`);
    s = s.replace(/import\s+([\w$]+)\s+from\s+["']([^"']+)["'];?/g, (_, name, spec) => `const __esm_${name} = require(${JSON.stringify(spec)}); const ${name} = __esm_${name}.default || __esm_${name};`);
    s = s.replace(/import\s*["']([^"']+)["'];?/g, (_, spec) => `require(${JSON.stringify(spec)});`);
    s = s.replace(/export\s*\{([^}]+)\};?/g, (_, list) => {
      for (const x of list.split(",").map((v) => v.trim()).filter(Boolean)) {
        const m = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(x);
        if (m) exported.push(m[2] ? `${m[2]}: ${m[1]}` : m[1]);
      }
      return "";
    });
    s = s.replace(/export\s+(async\s+)?function\s+([\w$]+)/g, (_, asyncPart, name) => { exported.push(name); return `${asyncPart || ""}function ${name}`; });
    s = s.replace(/export\s+(const|let|var)\s+([\w$]+)/g, (_, kind, name) => { exported.push(name); return `${kind} ${name}`; });
    s = s.replace(/export\s+default\s+([\w$]+)\s*;?/g, (_, name) => { exported.push(`default: ${name}`); return ""; });
    // 官方客户端总派发器也会收到聊天/按键等字符串事件；未知 id 应忽略而不是调用 undefined。
    s = s.replace(/\bDealRequest\[e\.id\]\(e\)/g, "(typeof DealRequest[e.id] === 'function' ? DealRequest[e.id](e) : undefined)");
    if (exported.length) s += `\nmodule.exports = Object.assign(module.exports || {}, { ${exported.join(", ")} });\n`;
    return s;
  }

  /** CSP 禁用 eval 时的执行通道：内联 script 仍被 script-src 'unsafe-inline' 允许。 */
  _evalInlineScript(name, hoisted, source, scope, fail) {
    const seq = (this._inlineScriptSeq = (this._inlineScriptSeq || 0) + 1);
    const scopeKey = "__boxplay_scope_" + seq, doneKey = "__boxplay_script_done_" + seq;
    window[scopeKey] = scope;
    let resolveDone, rejectDone;
    const done = new Promise((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });
    let script = null;
    const finish = (err) => {
      if (script && script.parentNode) script.remove();
      delete window[scopeKey]; delete window[doneKey];
      if (err) { const e = err instanceof Error ? err : new Error(String(err)); fail(e); rejectDone(e); }
      else resolveDone();
    };
    window[doneKey] = { ok: () => finish(), error: (msg) => finish(msg) };
    script = document.createElement("script");
    script.textContent = `(async function(){\ntry{\nwith (window[${JSON.stringify(scopeKey)}]) {\nawait (async function(){\n${hoisted}\n${source}\n}).call(globalThis);\n}\nwindow[${JSON.stringify(doneKey)}].ok();\n}catch(e){window[${JSON.stringify(doneKey)}].error(e && e.stack || e);}\n})();\n//# sourceURL=${encodeURIComponent(name)}.js`;
    document.head.appendChild(script);
    return done;
  }

  /** 编译并执行一个脚本；给了 mod 就按 CommonJS 模块跑（注入 module/exports/require）。 */
  _evalScript(name, code, entry, mod, forceClient) {
    const rt = this;
    const client = forceClient != null ? !!forceClient : GameRuntime.isClientScript(name, entry || code);
    if (this._scriptClient) this._scriptClient.set(name, client);
    const g = this._globals(client);
    g.require = (spec) => rt._require(name, spec);
    if (mod) { g.module = mod; g.exports = mod.exports; }
    const keys = Object.keys(g);
    const vals = keys.map((k) => g[k]);
    const fail = (err) => {
      const msg = err && err.message ? err.message : String(err);
      let where = "";
      if (err && err.stack) {
        const m = String(err.stack).match(/(index|clientIndex|[\w.-]+)\.js:(\d+):(\d+)/);
        if (m) where = ` @ ${m[1]}.js:${m[2]}`;
      }
      consoleDiv(this.hud.console, `[${name}] ${msg}${where}`, "err");
      noteError(`[${name}] ${msg}`);
    };
    try {
      // 官方脚本大量在文件顶层直接写 await（`const r = await http.fetch(…)`），
      // 用同步 Function 编译会在第一行 await 就抛 SyntaxError、整个脚本一个字都不执行。
      // 所以按 async 函数体编译；顶层 return 也因此顺带可用。
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
      const source = this._compatScriptPatch(name, this._transformEsm(code));
      const hoisted = client ? "" : this._hoistTopLevelFunctions(source);
      const shared = rt._scriptGlobal || (rt._scriptGlobal = {});
      const scope = new Proxy(g, {
        has(target, key) { return key !== Symbol.unscopables && (Reflect.has(target, key) || Reflect.has(shared, key)); },
        get(target, key) { return Reflect.has(target, key) ? target[key] : shared[key]; },
        set(target, key, value) { if (Reflect.has(target, key)) target[key] = value; else shared[key] = value; return true; },
      });
      let fn;
      try {
        fn = new AsyncFunction(...keys, "__scope", `with (__scope) { return await (async function () {\n${hoisted}\n${source}\n}).call(__scope.globalThis); }\n//# sourceURL=${encodeURIComponent(name)}`);
      } catch (evalErr) {
        // BoxPlay 的 script-src 没有 unsafe-eval；内联 script 是允许的动态执行通道。
        if (/unsafe-eval|eval is disabled|Refused to evaluate/i.test(String(evalErr && evalErr.message || evalErr))) {
          return this._evalInlineScript(name, hoisted, source, scope, fail);
        }
        throw evalErr;
      }
      const p = fn(...vals, scope);
      const run = Promise.resolve(p).then(
        () => consoleDiv(this.hud.console, "脚本 " + name + " 运行成功", "ok"),
        fail
      );
      if (this._scriptJobs) {
        this._scriptJobs.add(run);
        run.finally(() => this._scriptJobs.delete(run));
      }
      return run;
    } catch (err) {
      fail(err);
      return Promise.reject(err);
    }
  }

  runScript(name, code, entry) {
    return this._evalScript(name, code, entry, null);
  }
  async _drainScriptJobs(ms = 8000) {
    const end = Date.now() + ms;
    while (this._scriptJobs && this._scriptJobs.size && Date.now() < end) {
      await Promise.race([
        Promise.allSettled([...this._scriptJobs]),
        new Promise((resolve) => setTimeout(resolve, 50)),
      ]);
    }
  }
  // 客户端脚本沙箱（ui 节点树 / input / screen / Audio / 向量），DOM 承载，随运行启停挂载
  _client() {
    if (this._cliApi) return this._cliApi;
    const rt = this;
    const api = createClientApi({
      getCanvas: () => rt.e.renderer.renderer.domElement,
      lockPointer: () => { try { rt.e.renderer.renderer.domElement.requestPointerLock(); } catch {} },
      unlockPointer: () => document.exitPointerLock && document.exitPointerLock(),
      render3dChanged: (on) => { rt._render3d = on; rt.e.renderer.setRender3d(on); },
      resolveSrc: (s) => rt._assetUrl(s),
    });
    api.Audio = createAudioClass();
    if (rt.e.state.meta && rt.e.state.meta.uiTree) api.loadTree(rt.e.state.meta.uiTree);
    this._cliApi = api;
    return api;
  }
  _globals(isClient) {
    const rt = this;
    const cli = this._client();
    const g = Object.assign({
      world: isClient ? cli.world : this.world, voxels: this.voxels,
      GameVector3, GameBounds3, GameRGBColor, GameRGBAColor, GameQuaternion,
      GameCameraMode, GameCameraFreezedAxis, GameInputDirection, GamePlayerMoveState, GamePlayerWalkState,
      GameButtonType, GameDialogType, GameEasing, GameAnimationPlaybackState, GameAnimationDirection,
      GameEntity, GameAnimation,
      GameAssetType, GameLogLevel, GameBodyPart, SocialType, PointerEventBehavior, ImageDisplayMode, UITextFontFamily,
      sleep, randomPick, getEntityBounds,
      resources: this._resources(), storage: this._storage("storage"), db: this._database(),
      http: { fetch: (u, o) => fetch(u, o) },
      remoteChannel: this._remoteChannel(),
      rtc: this._rtc(),
      analytics: this._analytics(),
      gui: this._gui(),
      process: { env: {}, platform: "browser", version: "dao3-clone" },
      global: rt._scriptGlobal || (rt._scriptGlobal = {}),
      globalThis: rt._scriptGlobal || (rt._scriptGlobal = {}),
      __dirname: "/",
      console: {
        clear: () => { const c = rt.hud.console; if (c) c.innerHTML = ""; },
        log: (...a) => consoleDiv(rt.hud.console, a.map(fmt).join(" ")),
        info: (...a) => consoleDiv(rt.hud.console, a.map(fmt).join(" "), "info"),
        warn: (...a) => consoleDiv(rt.hud.console, a.map(fmt).join(" "), "warn"),
        error: (...a) => consoleDiv(rt.hud.console, a.map(fmt).join(" "), "err"),
        debug: (...a) => consoleDiv(rt.hud.console, a.map(fmt).join(" "), "info"),
      },
      screen: cli.screen,
      input: cli.input,
      media: {
        // 官方契约：playAudio({blob,gain}) / stopPlayAudio() / startRecording() / stopRecording()→audio/wav Blob
        playAudio: (spec) => rt._playBlob(spec),
        stopPlayAudio: () => rt._stopBlobAudio(),
        startRecording: () => rt._startRecording(),
        stopRecording: () => rt._stopRecording(),
      },
      navigator: { userAgent: navigator.userAgent, language: navigator.language, getDeviceInfo: () => ({ deviceType: rt._isTouch ? "Mobile" : "Desktop", screen: { width: innerWidth, height: innerHeight } }) },
      ui: cli.ui,
      UiBox: cli.UiBox, UiText: cli.UiText, UiInput: cli.UiInput, UiImage: cli.UiImage,
      UiScrollBox: cli.UiScrollBox, UiScreen: cli.UiScreen, UiScale: cli.UiScale,
      Vec2: cli.Vec2, Vec3: cli.Vec3, Coord2: cli.Coord2, Audio: cli.Audio,
      EventEmitter: cli.EventEmitter, MediaError: cli.MediaError, MediaErrorCode: cli.MediaErrorCode,
      // 官方客户端全局计时器由引擎托管（停止运行即回收）；无平台桥时 call/callAsync 按未命中返回
      setTimeout: (fn, ms) => rt._addTimer(fn, ms, 0), clearTimeout: (id) => rt._timers.delete(id),
      setInterval: (fn, ms) => rt._addTimer(fn, ms, +ms || 50), clearInterval: (id) => rt._timers.delete(id),
      call: (key, value, cb) => { const r = rt._bridgeCall(key, value); if (typeof cb === "function") cb(r); return r; },
      callAsync: (key, value) => Promise.resolve(rt._bridgeCall(key, value)),
      screenWidth: innerWidth, screenHeight: innerHeight,
    }, {
      Math, JSON, Date, Number, String, Boolean, Array, Object, Promise, Set, Map, WeakMap, WeakSet, RegExp, Symbol,
      BigInt, Error, TypeError, RangeError, Infinity, NaN, undefined, parseInt, parseFloat, isNaN, isFinite,
      encodeURIComponent, decodeURIComponent, encodeURI, decodeURI, ArrayBuffer, DataView,
      Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array,
      Proxy, Reflect,
    });
    // 两端全局面按官方 d.ts 裁剪：服务端脚本不该看到 ui/input/media/Ui*，客户端不该看到 voxels/storage/Game*
    const allow = new Set(isClient ? GameRuntime.CLIENT_GLOBALS : GameRuntime.SERVER_GLOBALS);
    for (const k of Object.keys(g)) if (!allow.has(k)) delete g[k];
    return g;
  }
  _resources() {
    const rt = this;
    const list = (dir, names, type) => [...new Set(names || [])].map((n) => ({ path: n.includes("/") ? n : dir + "/" + n, type }));
    return {
      ls: (p) => {
        const key = String(p || "").replace(/\/+$/, "");
        if (!key || key === "mesh") return Object.keys(rt.assets.meshes || {}).map((n) => ({ path: "mesh/" + n + ".vb", type: GameAssetType.VOXEL_MESH }));
        if (key === "audio" || key === "sound") return list("audio", [...Object.keys(rt.assets.audio || {}), ...(rt.assets.audioNames || [])], GameAssetType.SOUND);
        if (key === "picture" || key === "image") return list("picture", rt.assets.pictureNames, GameAssetType.PICTURE);
        if (key === "lut") return list("lut", rt.assets.lutNames, GameAssetType.COLOR_LUT);
        if (key === "snow" || key === "part") return list("snow", rt.assets.partNames, GameAssetType.PARTICLE_TEXTURE);
        if (key === "js" || key === "script") return (rt.e.state.scripts || []).map((s) => ({ path: "script/" + s.name, type: GameAssetType.JS_SCRIPT }));
        return [{ path: key, type: GameAssetType.DIRECTORY }];
      },
    };
  }
  // 项目内相对路径 → 可加载 URL。官方脚本里 UiImage.image / colorLUT 写 "picture/xxx.png"，
  // 本地资产落在 /assets/worlds/<id>/ 下；音频仍走 _audioUrl（随包 URL 或内联字节）。
  _assetUrl(src) {
    const s = String(src == null ? "" : src).trim();
    if (!s) return "";
    if (/^(https?:|data:|blob:)/i.test(s)) return s;
    if (/^(https?:|data:|blob:|\/)/i.test(s)) return s;
    const rel = s.replace(/^\.\//, "").replace(/^snow\//i, "part/");
    const pics = this.assets.pictureNames || [];
    const auds = this.assets.audioNames || [];
    if (/^audio\//i.test(rel) || pics.length === 0 && auds.includes(rel.replace(/^.*[\\/]/, ""))) {
      const au = this._audioUrl(rel);
      if (au) return au;
    }
    const meta = this.e.state.meta || {};
    const root = meta.pictureRoot || (String(meta.assetRoot || "").endsWith("models/")
      ? String(meta.assetRoot).slice(0, -"models/".length) : meta.assetRoot) || "";
    if (pics.includes(rel)) return root + rel;
    if (pics.includes("picture/" + rel)) return root + "picture/" + rel;
    // 名单里没有时：带目录的按原样用，光板文件名按官方惯例落在 picture/ 下
    return root + (rel.includes("/") ? rel : "picture/" + rel);
  }
  /** 官方 db 是 GameDatabase，唯一成员是 sql(标准 SQL)。
   *  以前这里直接给的是键值存储的别名（db.get/db.set），所以脚本按 d.ts 写
   *  db.sql("select …") 会拿到 undefined。官方把 db 标了 @deprecated（让用
   *  GameDataStorage），但"官方建议别用"和"我们给了个 undefined"是两件事：
   *  键值那套方法原样留着（存量脚本在用），再把 sql 补成真能跑的。 */
  _database() {
    const rt = this;
    return Object.assign(this._storage("db"), makeDatabase((sql, params) => rt._runSql(sql, params)));
  }
  async _runSql(sql, params) {
    const id = (this.e && this.e.worldId) || "local";
    return backend.runSql(id, sql, params);
  }
  async _cloudStorage() {
    const sdk = typeof window !== "undefined" ? window.BoxPlay : null;
    if (!sdk || !sdk.storage || !sdk.ready) return null;
    try {
      if (!this._cloudStoragePromise) {
        this._cloudStoragePromise = Promise.resolve(sdk.ready)
          .then((session) => (session && (session.capabilities?.storage || session.capabilities == null) ? sdk : null))
          .catch(() => null);
      }
      return await this._cloudStoragePromise;
    } catch { return null; }
  }

  async saveGame(slot = "auto") {
    const p = this.playerEntity;
    const snap = {
      tick: this.currentTick, savedAt: Date.now(),
      position: p ? [p.position.x, p.position.y, p.position.z] : null,
      yaw: p ? (p._faceYaw || 0) : 0,
      gameRules: { ...this.gameRules },
    };
    await this._storage("save").set(String(slot || "auto").slice(0, 40), snap);
    this.toast("已存档");
    return snap;
  }

  async loadGame(slot = "auto") {
    const snap = await this._storage("save").get(String(slot || "auto").slice(0, 40));
    if (!snap) { this.toast("没有找到存档"); return null; }
    const p = this.playerEntity;
    if (p && Array.isArray(snap.position) && snap.position.length === 3) p.position.set(snap.position[0], snap.position[1], snap.position[2]);
    if (Number.isFinite(snap.yaw)) { this._tYaw = snap.yaw; if (p) p._faceYaw = snap.yaw; }
    if (snap.gameRules) Object.assign(this.gameRules, snap.gameRules);
    this.toast("已读取存档");
    return snap;
  }

  _storage(ns) {
    const rt = this;
    const key = (k) => `dao3_${ns}:${(rt.e.worldId) || "local"}:${k}`;
    const all = async () => {
      const cloud = await rt._cloudStorage();
      if (cloud) {
        try {
          const records = await cloud.storage.list();
          const pre = `dao3_${ns}:`;
          return (records || []).filter((r) => String(r.key || "").startsWith(pre))
            .map((r) => ({ key: String(r.key).split(":").slice(2).join(":"), value: r.value }));
        } catch { /* 云存档失败就退回本机 */ }
      }
      const out = [];
      try {
        const pre = `dao3_${ns}:`;
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith(pre)) out.push({ key: k.split(":").slice(2).join(":"), value: localStorage.getItem(k) });
        }
      } catch {}
      return out;
    };
    return {
      get: async (k) => {
        const cloud = await rt._cloudStorage();
        if (cloud) { try { const v = await cloud.storage.get(key(k)); return v == null ? null : v; } catch {} }
        try { const v = localStorage.getItem(key(k)); return v == null ? null : JSON.parse(v); } catch { return null; }
      },
      set: async (k, v) => {
        const cloud = await rt._cloudStorage();
        if (cloud) { try { await cloud.storage.set(key(k), v); return true; } catch {} }
        try { localStorage.setItem(key(k), JSON.stringify(v)); return true; } catch { return false; }
      },
      remove: async (k) => {
        const cloud = await rt._cloudStorage();
        if (cloud) { try { await cloud.storage.delete(key(k)); } catch {} }
        try { localStorage.removeItem(key(k)); } catch {}
        return true;
      },
      has: async (k) => {
        const cloud = await rt._cloudStorage();
        if (cloud) { try { return (await cloud.storage.get(key(k))) != null; } catch {} }
        try { return localStorage.getItem(key(k)) != null; } catch { return false; }
      },
      page: async (o) => {
        const offset = (o && o.offset) || 0, limit = (o && o.limit) || 100;
        return (await all()).slice(offset, offset + limit);
      },
      // 官方 GameStorage 只有 getDataStorage / getGroupStorage 两个口子（api/GameDataStorage/index.md）。
      // 上面那套扁平 get/set/has/page 是**我们自己的扩展**，官方没有，别当成对等实现。
      // getGroupStorage 官方作用域是"一个地图组内的主图+副图"；本地没有地图组这个实体，
      // 这里退化成"这台设备上所有图共享一份"。是近似不是等价——跨图共享的范围我们放大到了全设备。
      getDataStorage: (name) => rt._dataStorage(ns, "map", name),
      getGroupStorage: (name) => rt._dataStorage(ns, "group", name),
    };
  }
  /** 官方 GameDataStorage：一块命名空间下的键值库，list 返回可翻页的 QueryList */
  _dataStorage(ns, scope, name) {
    const rt = this;
    // 官方对存储名有硬约束：1~50 个字符、只允许字母数字下划线（storageTools 里校验）。
    // 不校验的后果不是报错而是错位——名字里带冒号或空格时，两块存储的键前缀会互相
    // 套进对方（前缀匹配是 startsWith），A 空间读到 B 空间的数据，而且一声不响。
    const sname = String(name == null ? "" : name);
    if (!/^[a-zA-Z0-9_]{1,50}$/.test(sname)) {
      throw new Error(`${scope === "map" ? "getDataStorage" : "getGroupStorage"}：存储名要是 1~50 个字母、数字或下划线，收到 ${JSON.stringify(name)}`);
    }
    // worldId 只作用到 map 作用域（见 dataStoragePrefix 上的三条官方隔离规则）
    const wid = () => (scope === "map" ? ((rt.e && rt.e.worldId) || "local") : undefined);
    const k = (x) => dataStorageKey(ns, scope, sname, x, wid());
    const read = async (x) => {
      const cloud = await rt._cloudStorage();
      if (cloud) { try { const v = await cloud.storage.get(k(x)); return v == null ? null : v; } catch {} }
      try { const v = localStorage.getItem(k(x)); return v == null ? null : JSON.parse(v); } catch { return null; }
    };
    const write = async (x, v) => {
      const cloud = await rt._cloudStorage();
      if (cloud) { try { await cloud.storage.set(k(x), v); } catch {} }
      try { localStorage.setItem(k(x), JSON.stringify(v)); } catch {}
    };
    const keys = async () => {
      const pre = dataStoragePrefix(ns, scope, sname, wid());
      const cloud = await rt._cloudStorage();
      if (cloud) {
        try {
          const records = await cloud.storage.list();
          const out = [];
          for (const r of records || []) if (String(r.key || "").startsWith(pre)) out.push(String(r.key).slice(pre.length));
          if (out.length) return out;
        } catch {}
      }
      const out = [];
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const kk = localStorage.key(i);
          if (kk && kk.startsWith(pre)) out.push(kk.slice(pre.length));
        }
      } catch {}
      return out;
    };
    const storage = {
      key: sname,
      get: async (x) => { const v = await read(x); return v == null ? null : { key: String(x), value: v }; },
      set: async (x, v) => { await write(x, v); },
      update: async (x, fn) => { const cur = await read(x); const next = await fn(cur); await write(x, next); return next; },
      increment: async (x, by = 1) => { const n = (Number(await read(x)) || 0) + by; await write(x, n); return n; },
      remove: async (x) => { const old = await read(x); const cloud = await rt._cloudStorage(); if (cloud) { try { await cloud.storage.delete(k(x)); } catch {} } try { localStorage.removeItem(k(x)); } catch {} return old; },
      has: async (x) => { const v = await read(x); return v != null; },
      destroy: async () => { for (const x of await keys()) { const cloud = await rt._cloudStorage(); if (cloud) { try { await cloud.storage.delete(k(x)); } catch {} } try { localStorage.removeItem(k(x)); } catch {} } },
      /**
       * 官方签名是 list({ cursor, pageSize })：`cursor` **必选**、是"分页起点页码"，
       * `pageSize` 可选、默认 100 且范围 [0,100]（api/GameDataStorage/help.md:351-352）。
       * 原先这里根本不读 cursor、默认 20 —— 于是官方写法 `list({cursor:1})`
       * 会永远返回第 0 页，翻页循环卡死且没有任何报错。
       */
      list: async (opt) => {
        const raw = Number(opt && (opt.cursor ?? opt.page ?? opt.offset));
        const cursor = Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0;
        const size = Number(opt && opt.pageSize);
        const pageSize = Math.min(100, Math.max(1, Number.isFinite(size) && size > 0 ? Math.floor(size) : 100));
        const rows = await Promise.all((await keys()).map(async (x) => ({ key: x, value: await read(x) })));
        return this._queryList(rows, pageSize, cursor);
      },
    };
    return storage;
  }
  /** 官方 QueryList：一次取一页，nextPage() 前进，isLastPage 只读 */
  _queryList(rows, pageSize, startPage = 0) {
    let page = Math.max(0, Math.floor(startPage));
    const pages = Math.max(1, Math.ceil(rows.length / pageSize));
    return {
      getCurrentPage: () => rows.slice(page * pageSize, (page + 1) * pageSize),
      nextPage: async () => { if (page < pages - 1) page++; },
      get isLastPage() { return page >= pages - 1; },
      get length() { return rows.length; },
    };
  }
  /** 官方 GameRTC：本地没有语音服务器，但频道模型是真的——成员集合、每人音量、
   *  麦克风授权状态都可查可改，并且真的作用在该玩家的音效增益上。
   *  publishMicrophone 会真的去要一次 getUserMedia（脚本主动调用才会触发）。 */
  _rtc() {
    const rt = this;
    const channels = new Map();
    const makeChannelObj = (id) => {
      const members = new Set(), vol = new Map(), mic = new Map();
      const gainOf = (ent) => ent && ent.player ? ent.player : null;
      return {
        id,
        add: async (ent) => { if (ent) members.add(ent); },
        remove: async (ent) => { members.delete(ent); },
        getPlayers: async () => [...members],
        publishMicrophone: async (ent) => {
          if (!ent) return;
          try {
            const st = await navigator.mediaDevices.getUserMedia({ audio: true });
            for (const t of st.getTracks()) t.stop();   // 本地没有对端，拿到就立刻释放
            mic.set(ent, true);
          } catch { mic.set(ent, false); }
        },
        unpublish: async (ent) => { mic.delete(ent); },
        getVolume: async (ent) => (vol.has(ent) ? vol.get(ent) : 1),
        setVolume: async (ent, v) => {
          const n = clamp(Number(v), 0, 10);
          vol.set(ent, n);
          const p = gainOf(ent);
          if (p) p.voiceVolume = n;   // 脚本可读回去；运行时按这个值缩放该玩家的声音
        },
        getMicrophonePermission: async (ent) => !!mic.get(ent),
        destroy: async () => { channels.delete(id); members.clear(); vol.clear(); mic.clear(); },
      };
    };
    return {
      createChannel: async (channelId) => {
        const id = String(channelId || "default");
        if (!channels.has(id)) channels.set(id, makeChannelObj(id));
        return channels.get(id);
      },
      // 兼容早期形态的两个名字，别让老脚本直接炸
      createPeer: () => null,
      joinRoom: () => Promise.resolve(),
    };
  }
  /** 官方 GameGUI：较老的一套界面桥（官方注释自己就写着"请在客户端使用 GameUI"）。
   *  这里按声明式面板实现——init 收下面板定义，show 把它并进 HUD 的 widget 层，
   *  setAttribute 改单个属性，onMessage 收按钮回传。老接口，但老地图还在调。 */
  _gui() {
    const rt = this;
    rt._guiPanels = rt._guiPanels || new Map();
    rt._guiWidgets = rt._guiWidgets || [];
    const msg = makeChannel();
    const flat = (cfg) => {
      const out = [];
      const walk = (items, box) => {
        for (const it of items || []) {
          const w = Object.assign({}, it);
          w.id = String(w.id || w.name || "");
          w.x = box.x + (Number(w.x) || 0) * box.w;
          w.y = box.y + (Number(w.y) || 0) * box.h;
          w.w = (Number(w.w) ?? 1) * box.w;
          w.h = (Number(w.h) ?? 0.08) * box.h;
          w.type = w.type === "btn" ? "button" : (w.type || "text");
          out.push(w);
          if (it.children) walk(it.children, { x: w.x, y: w.y, w: w.w, h: w.h });
        }
      };
      walk(cfg.items || cfg.children || [], { x: Number(cfg.x) || 30, y: Number(cfg.y) || 30, w: Number(cfg.w) || 40, h: Number(cfg.h) || 30 });
      return out;
    };
    const repaint = () => { if (rt.running) rt._renderWidgets(); };
    return {
      init: async (entity, config) => {
        const name = String((config && (config.name || config.id)) || "default");
        rt._guiPanels.set(name, { name, config, items: flat(config || {}) });
      },
      show: async (entity, name, allowMultiple) => {
        const panel = rt._guiPanels.get(String(name));
        if (!panel) return;
        if (!allowMultiple) rt._guiWidgets = rt._guiWidgets.filter((w) => w._panel !== panel.name);
        for (const it of panel.items) {
          const w = Object.assign({}, it, { _panel: panel.name });
          if (w.type === "button") {
            const id = w.id;
            rt._uiPress = rt._uiPress || new Map();
            const prev = rt._uiPress.get(id);
            rt._uiPress.set(id, (ev) => {
              msg.fire({ tick: rt.currentTick, entity: rt.playerEntity, name: panel.name, id, value: ev && ev.value });
              if (prev) prev(ev);
            });
          }
          rt._guiWidgets.push(w);
        }
        repaint();
      },
      remove: async (entity, selector) => {
        rt._guiWidgets = rt._guiWidgets.filter((w) => w.id !== selector && w._panel !== selector);
        repaint();
      },
      getAttribute: async (entity, selector, name) => {
        const w = rt._guiWidgets.find((x) => x.id === selector);
        return w ? (w[name] ?? null) : null;
      },
      setAttribute: async (entity, selector, name, value) => {
        const w = rt._guiWidgets.find((x) => x.id === selector);
        if (w) w[name] = value;
        repaint();
      },
      onMessage: (listener) => msg.on(listener),
      ui: null,
      toast: (m) => rt.toast(m),
    };
  }
  /** 官方 GameAnalytics.sensor：神策埋点。本地实现记录在内存里、可在控制台看到，
   *  不发往任何网络——这是这套离线实现的边界，不是漏写。 */
  _analytics() {
    const rt = this;
    const events = [];
    let cfg = null;
    return {
      sensor: {
        init: (url, timeout) => { cfg = { url: String(url || ""), timeout: Number(timeout) || 30000 }; },
        track: (distinctId, eventName, properties) => {
          const rec = { at: Date.now(), distinctId: String(distinctId || ""), eventName: String(eventName || ""), properties: properties || null };
          events.push(rec);
          if (events.length > 500) events.shift();
          consoleDiv(rt.hud && rt.hud.console, `analytics track ${rec.eventName} @${rec.distinctId}`, "info");
          return rec;
        },
      },
      // 本地观测口（官方没有，纯给排查用；不在 d.ts 里，因此不影响兼容性判定）
      events: () => [...events],
      config: () => cfg && { ...cfg },
      log: (k, v) => consoleDiv(rt.hud && rt.hud.console, "analytics " + k, "info"),
    };
  }
  _remoteChannel() {
    if (this._remoteApi) return this._remoteApi;
    const rt = this;
    const srv = makeChannel(), cli = makeChannel();
    const api = {
      sendClientEvent: (entities, clientEvent) => {
        const payload = clientEvent && typeof clientEvent === "object" ? clientEvent : {};
        cli.fire(Object.assign({ tick: rt.currentTick, entity: Array.isArray(entities) ? entities[0] : entities, args: clientEvent }, payload));
        return true;
      },
      broadcastClientEvent: (clientEvent) => {
        const payload = clientEvent && typeof clientEvent === "object" ? clientEvent : {};
        cli.fire(Object.assign({ tick: rt.currentTick, entity: rt.playerEntity, args: clientEvent }, payload));
        return true;
      },
      onClientEvent: cli.on,
      sendServerEvent: (serverEvent) => {
        const payload = serverEvent && typeof serverEvent === "object" ? serverEvent : {};
        srv.fire(Object.assign({ tick: rt.currentTick, entity: rt.playerEntity, args: serverEvent }, payload));
        return true;
      },
      onServerEvent: srv.on,
      events: {
        on: (name, h) => cli.on(h),
        sub: (name, h) => cli.on(h),
        emit: (payload) => { const data = payload && typeof payload === "object" ? payload : {}; cli.fire(Object.assign({ tick: rt.currentTick, entity: rt.playerEntity, args: payload }, data)); return true; },
        off: (h) => { const rec = cli.handlers.find((x) => x.h === h); if (rec) rec.active = false; },
      },
    };
    this._remoteApi = api;
    return api;
  }

  /* ---------------- GameWorld ---------------- */
  _buildWorld() {
    const rt = this;
    const w = {
      url: new URL(location.href),
      serverId: "local-dev",
      projectName: (this.e.state.meta && this.e.state.meta.name) || "世界",
      useOBB: false,
      entityQuota: () => Math.max(0, ENTITY_QUOTA - rt.entities.length),
      entities: () => rt.entities.filter((e2) => !e2.destroyed && !e2.isPlayer),
      createEntity: (cfg) => {
        if (rt.entities.length >= ENTITY_QUOTA) return null;
        // 官方支持「复制一个现有实体」：传实体时深拷贝其可复制属性并弃用原 id，否则会把两个实体绑成同一个名字
        const src = rt.entities.includes(cfg) ? cfg : null;
        const c = src ? {
          tags: [...(src._tags || [])], position: [src.position.x, src.position.y, src.position.z],
          bounds: [src.bounds.x, src.bounds.y, src.bounds.z], velocity: [src.velocity.x, src.velocity.y, src.velocity.z],
          collides: src.collides, mass: src.mass, friction: src.friction, restitution: src.restitution,
          gravity: src.gravity, fixed: src.fixed, mesh: src._meshName || src.mesh,
          enableInteract: src.enableInteract, interactHint: src.interactHint, interactRadius: src.interactRadius,
          hp: src.hp, maxHp: src.maxHp,
          meshColor: src.meshColor, meshMetalness: src.meshMetalness, meshEmissive: src.meshEmissive,
          meshShininess: src.meshShininess, meshScale: src._external ? src._seedScale : src.meshScale,
          meshOrientation: src._external ? src._seedOrientation : src.meshOrientation,
          meshOffset: src.meshOffset, anchorOffset: src.anchorOffset, showEntityName: src.showEntityName,
          customName: src.customName, nameColor: src.nameColor, nameRadius: src.nameRadius,
          showHealthBar: src.showHealthBar, showDamage: src.showDamage, enableDamage: src.enableDamage,
          ...GameRuntime.particleConfigOf(src), interactColor: src.interactColor,
        } : (cfg || {});
        const ent = rt._makeEntity({
          id: src ? undefined : c.id, tags: c.tags, position: c.position, bounds: c.bounds, velocity: c.velocity,
          collides: c.collides, mass: c.mass, friction: c.friction, restitution: c.restitution,
          gravity: c.gravity, fixed: c.fixed, mesh: c.mesh, enableInteract: c.enableInteract,
          interactHint: c.interactHint, interactRadius: c.interactRadius, hp: c.hp, maxHp: c.maxHp,
        });
        for (const k of ["meshInvisible", "meshColor", "meshMetalness", "meshEmissive", "meshShininess", "meshScale", "meshOrientation",
          "meshOffset", "anchorOffset", "showEntityName", "customName", "nameColor", "nameRadius", "showHealthBar",
          "showDamage", "enableDamage", "interactColor"]) if (c[k] !== undefined) ent[k] = c[k];
        Object.assign(ent, GameRuntime.particleConfigOf(c));
        return ent;
      },
      querySelector: (sel) => rt._query(sel)[0] || null,
      querySelectorAll: (sel) => rt._query(sel),
      testSelector: (sel, ent) => rt._query(sel).includes(ent),
      addCollisionFilter: (a, b) => { rt._collisions.push([String(a), String(b)]); },
      removeCollisionFilter: (a, b) => {
        const i = rt._collisions.findIndex((c) => c[0] === String(a) && c[1] === String(b));
        if (i >= 0) rt._collisions.splice(i, 1);
      },
      clearCollisionFilters: () => { rt._collisions.length = 0; },
      collisionFilters: () => rt._collisions.map((c) => [...c]),
      raycast: (o, d, options) => rt._raycast(o, d, options),
      // 官方 searchBox：只返回盒子被「完全包含」的实体（GameBounds3.contains 收点，故量两角）
      searchBox: (bounds) => rt.entities.filter((e2) => {
        if (e2.destroyed) return false;
        const gb = getEntityBounds(e2);
        return bounds.contains(gb.lo) && bounds.contains(gb.hi);
      }),
      entitiesInArea: (a, b) => rt.entities.filter((e2) => getEntityBounds(e2).intersects(new GameBounds3(toVec3(a), toVec3(b)))),
      entitiesInRadius: (a, b, c) => {
        const pos = (a && typeof a === "object") ? toVec3(a) : new GameVector3(a, b, c);
        const rad = (a && typeof a === "object") ? b : (c ?? b);
        return rt.entities.filter((e2) => e2.position.distance(pos) <= rad);
      },
      zones: () => rt.zones.filter((z) => !z._removed),
      addZone: (cfg) => rt._addZone(cfg || {}),
      removeZone: (z) => z && z.remove && z.remove(),
      // 官方 world.say 是全服广播，不是玩家发言：绝不能 fire Chat，
      // 否则「onChat → say」这类回声脚本会自我触发直至栈溢出
      say: (message) => {
        const text = String(message);
        rt._chatLine(text, "#fff7d6");
        return true;
      },
      createTempChat: (userIds) => {
        const id = "chat" + (++rt._tempChatSeq);
        rt._tempChats.set(id, new Set((userIds || []).map(String)));
        return Promise.resolve(id);
      },
      destroyTempChat: (ids) => {
        const one = Array.isArray(ids) ? ids : [ids];
        const done = [];
        for (const id of one) if (rt._tempChats.delete(id)) done.push(String(id));
        return Promise.resolve(done);
      },
      addTempChatPlayer: (id, userIds) => {
        const c = rt._tempChats.get(String(id));
        const added = [];
        for (const u of (userIds || [])) { const k = String(u); if (c && !c.has(k)) { c.add(k); added.push(k); } }
        return Promise.resolve(added);
      },
      removeTempChatPlayer: (id, userIds) => {
        const c = rt._tempChats.get(String(id));
        const gone = [];
        for (const u of (userIds || [])) { const k = String(u); if (c && c.delete(k)) gone.push(k); }
        return Promise.resolve(gone);
      },
      getTempChats: () => Promise.resolve([...rt._tempChats.keys()]),
      getTempChatUsers: (id) => Promise.resolve(id == null ? [...rt._tempChats.keys()].map((k) => [...rt._tempChats.get(k)]) : [...(rt._tempChats.get(String(id)) || [])]),
      sound: (spec) => rt._makeSound(spec, null),
      // 官方签名 (mapId, players, serverId?) => Promise<{serverId}>，错误状态是
      // PLAYER_OFFLINE / ACCESS_DENIED / UNKNOWN 三种。本机一台客户端只驱动得了自己这个玩家，
      // 所以列表里没有本人就按 ACCESS_DENIED 拒绝，而不是偷偷把人送走。
      teleport: (mapId, players, serverId) => {
        const list = players == null ? [] : (Array.isArray(players) ? players : [players]);
        if (list.length && !list.some((p) => p === rt.playerEntity || (p && p.isPlayer))) {
          rt.toast("这一趟送不走他们：本机只能移动自己这个玩家", true);
          return Promise.reject(Object.assign(new Error("teleport: ACCESS_DENIED"), { status: "ACCESS_DENIED" }));
        }
        return rt._goto(mapId).then((r) => ({ serverId: serverId || r.serverId }));
      },
      animate: (kf, playback) => rt._animate(rt.world, kf, playback, "world"),
      getAnimations: () => rt.animations.filter((a) => a.target === rt.world),
      getEntityAnimations: () => rt.animations.filter((a) => a.kind === "entity"),
      getPlayerAnimations: () => rt.animations.filter((a) => a.kind === "player"),
      setTimeout: (fn, ms) => rt._addTimer(fn, ms, 0),
      setInterval: (fn, ms) => rt._addTimer(fn, ms, +ms || 50),
      clearTimeout: (id) => rt._timers.delete(id),
      clearInterval: (id) => rt._timers.delete(id),
      setWorldSpawn: (pos) => { const v = toVec3(pos); rt.spawnPoint = [v.x, v.y, v.z]; },
      products: () => (((rt.e.state.meta || {}).products) || []).filter((x) => x && x.enabled !== false).map((x) => Object.assign({}, x)),
      // 本地没有平台结算，purchase() 用于手动触发一次「购买成功」，方便验证 onPlayerPurchaseSuccess
      purchase: (productId, target) => rt._purchase(productId, target),
      runCommand: (cmd) => rt._runCommand(cmd),
      getGameRule: (n) => (n in rt.gameRules ? rt.gameRules[n] : null),
      setGameRule: (n, v) => { rt.gameRules[n] = v; },
      saveGame: (slot) => rt.saveGame(slot),
      loadGame: (slot) => rt.loadGame(slot),
      onUIPress: (id, h) => { rt._uiPress = rt._uiPress || new Map(); rt._uiPress.set(id, h); return { cancel: () => rt._uiPress.delete(id), resume: () => {}, active: () => true }; },
      onUIInput: (id, h) => { rt._uiInput = rt._uiInput || new Map(); rt._uiInput.set(id, h); return { cancel: () => rt._uiInput.delete(id), resume: () => {}, active: () => true }; },
      setWidgetText: (id, text) => {
        const el = document.querySelector(`#gameUIWidgets [data-wid="${id}"]`);
        if (el) el.textContent = text;
      },
    };
    for (const n of ["Tick", "PlayerJoin", "PlayerLeave", "Chat", "Click", "Press", "Release", "Respawn", "TakeDamage",
      "Die", "EntityCreate", "EntityDestroy", "EntityContact", "EntitySeparate", "VoxelContact", "VoxelSeparate",
      "FluidEnter", "FluidLeave", "Interact", "PlayerPurchaseSuccess"]) {
      w["on" + n] = (h) => rt._channels[n].on(h);
      w["next" + n] = (f) => rt._channels[n].next(f);
    }
    w.onPlayerJoin = (h) => {
      const tok = rt._channels.PlayerJoin.on(h);
      if (rt._playerJoined && rt.playerEntity && !rt._firingPlayerJoin) {
        queueMicrotask(() => { if (rt.running && rt._playerJoined) h({ tick: rt.currentTick, entity: rt.playerEntity }); });
      }
      return tok;
    };
    const scalars = ["currentTick", "gravity", "airFriction", "useOBB", "lightMode", "sunPhase", "sunFrequency",
      "lunarPhase", "sunDirection", "sunLight", "skyLeftLight", "skyRightLight", "skyBottomLight", "skyTopLight",
      "skyFrontLight", "skyBackLight", "fogColor", "fogStartDistance", "fogHeightOffset", "fogHeightFalloff",
      "fogUniformDensity", "maxFog", "snowDensity", "snowSizeLo", "snowSizeHi", "snowFallSpeed", "snowSpinSpeed",
      "snowColor", "snowTexture", "rainDensity", "rainDirection", "rainSpeed", "rainSizeLo", "rainSizeHi",
      "rainInterference", "rainColor", "breakVoxelSound", "placeVoxelSound", "playerJoinSound", "playerLeaveSound",
      "ambientSound", "time", "timeScale", "thunderDensity", "globalLight", "drawDistance", "gamma", "skyType"];
    for (const k of scalars) {
      Object.defineProperty(w, k, {
        get: () => (k === "currentTick" ? rt.currentTick : rt[k]),
        // 脚本显式给 sunDirection 赋值后就要以它为准（以前每帧又被相位覆盖，manual 模式形同虚设）
        set: (v) => { rt[k] = v; if (k === "sunDirection") rt._sunDirFixed = true; },
        configurable: true, enumerable: true,
      });
    }
    Object.defineProperty(w, "spawnPoint", {
      get: () => {
        const s = rt.spawnPoint || rt._topAt(Math.floor(rt.e.world.shape[0] / 2), Math.floor(rt.e.world.shape[2] / 2));
        return new GameVector3(s[0], s[1], s[2]);
      },
      set: (v) => { const p = toVec3(v); rt.spawnPoint = [p.x, p.y, p.z]; },
      configurable: true, enumerable: true,
    });
    return w;
  }

  /* ---------------- 全局 voxels ---------------- */
  _buildVoxels() {
    const rt = this, w = this.e.world, at = this.e.atlas;
    return {
      get shape() { return new GameVector3(w.shape[0], w.shape[1], w.shape[2]); },
      get VoxelTypes() { return at.list().map((b) => b.name); },
      id: (name) => { const b = at.get(name); return b ? b.id : 0; },
      name: (id) => { const b = at.byId(baseId(id)); return b ? b.name : ""; },
      getVoxel: (x, y, z) => w.get(Math.floor(x), Math.floor(y), Math.floor(z)) | 0,
      getVoxelId: (x, y, z) => {
        x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
        return packId(w.get(x, y, z) | 0, w.getRot(x, y, z));
      },
      getVoxelRotation: (x, y, z) => w.getRot(Math.floor(x), Math.floor(y), Math.floor(z)) | 0,
      getVoxelName: (x, y, z) => { const b = at.byId(w.get(Math.floor(x), Math.floor(y), Math.floor(z))); return b ? b.name : ""; },
      setVoxelId: (x, y, z, v) => rt._setVox(x, y, z, v, typeof v === "number" && v >= ROT_SCALE ? rotOf(v) : 0),
      setVoxel: (x, y, z, v, rot) => rt._setVox(x, y, z, v, rot === undefined ? null : rot),
      fillVoxel: (a, b, v) => {
        const p1 = toVec3(a), p2 = toVec3(b);
        const lo = p1.min(p2), hi = p1.max(p2);
        for (let x = Math.floor(lo.x); x <= Math.floor(hi.x); x++)
          for (let y = Math.floor(lo.y); y <= Math.floor(hi.y); y++)
            for (let z = Math.floor(lo.z); z <= Math.floor(hi.z); z++) rt._setVox(x, y, z, v, null);
        rt.e.renderer.rebuildAll();
      },
      countVoxel: (id) => {
        const base = baseId(Number(id));
        let n = 0;
        for (const c of w.map.values()) if ((c & 0xffff) === base) n++;
        return n;
      },
    };
  }
  _setVox(x, y, z, v, rot) {
    const w = this.e.world;
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
    if (!w.inBounds(x, y, z)) return 0;
    // 官方：voxel 里带的旋转码无效，朝向只由 rotation 参数决定（未传即 0）
    const r = rot == null ? 0 : (rot & 3);
    let id = 0;
    if (typeof v === "string") {
      if (v === "air" || !v) { this._clearVox(x, y, z); return 0; }
      const b = this.e.atlas.get(v);
      if (!b) return 0;
      id = b.id;
    } else if (typeof v === "number") {
      id = v >= ROT_SCALE ? baseId(v) : v | 0;
    } else return 0;
    if (!id) { this._clearVox(x, y, z); return 0; }
    w.set(x, y, z, id, r);
    // 脏格里必须带上"变成了什么"：只记坐标的话，同伴无从知道这格是多了块石头
    // 还是被换成了木头，联机同步就只能靠重发整张图。
    this._voxelDirty.set(`${x},${y},${z}`, [x, y, z, id, r]);
    return packId(id, r);
  }
  _clearVox(x, y, z) {
    this.e.world.set(x, y, z, 0, 0);
    // 删除以前绕过脏格直接 markDirty，于是联机时"我挖掉一块"这件事根本进不了同步队列。
    this._voxelDirty.set(`${x},${y},${z}`, [x, y, z, 0, 0]);
    this.e.renderer.markDirty(x, y, z);
    this._playAt(this.breakVoxelSound, new GameVector3(x + 0.5, y + 0.5, z + 0.5));
  }

  /* ---------------- 查询 / 射线 ---------------- */
  _query(sel) {
    const s = String(sel == null ? "*" : sel).trim();
    return this.entities.filter((e2) => !e2.destroyed && matchSelector(s, e2, this));
  }
  _emptyRay() {
    return {
      hit: false, hitEntity: null, hitVoxel: 0, origin: new GameVector3(), direction: new GameVector3(0, 0, -1),
      distance: 0, hitPosition: new GameVector3(), normal: new GameVector3(), voxelIndex: new GameVector3(),
    };
  }
  _raycast(origin, direction, options) {
    const o = toVec3(origin), d = toVec3(direction);
    const opts = typeof options === "number" ? { maxDistance: options } : (options || {});
    const maxDist = opts.maxDistance ?? 5;
    const len = Math.hypot(d.x, d.y, d.z) || 1;
    const dir = new THREE.Vector3(d.x / len, d.y / len, d.z / len);
    const w = this.e.world;
    let x = Math.floor(o.x), y = Math.floor(o.y), z = Math.floor(o.z);
    const step = [dir.x > 0 ? 1 : -1, dir.y > 0 ? 1 : -1, dir.z > 0 ? 1 : -1];
    const tDelta = [Math.abs(1 / (dir.x || 1e-9)), Math.abs(1 / (dir.y || 1e-9)), Math.abs(1 / (dir.z || 1e-9))];
    const tMax = [
      Math.abs(((x + (step[0] > 0 ? 1 : 0)) - o.x) / (dir.x || 1e-9)),
      Math.abs(((y + (step[1] > 0 ? 1 : 0)) - o.y) / (dir.y || 1e-9)),
      Math.abs(((z + (step[2] > 0 ? 1 : 0)) - o.z) / (dir.z || 1e-9)),
    ];
    const ignoreFluid = opts.ignoreFluid !== false;
    const ignoreVoxel = !!opts.ignoreVoxel;
    // 官方 ignoreEntities 是 boolean（整体跳过实体），同时容忍数组形式（只忽略列表内实体）
    const ignAll = opts.ignoreEntities === true;
    const ignList = Array.isArray(opts.ignoreEntities) ? opts.ignoreEntities : null;
    const cand = this._rayCand || (this._rayCand = []);
    cand.length = 0;
    if (!ignAll) {
      for (const e2 of this.entities) {
        if (e2.destroyed) continue;
        if (ignList && ignList.includes(e2)) continue;
        if (opts.ignoreSelector && matchSelector(opts.ignoreSelector, e2, this)) continue;
        cand.push(e2);
      }
    }
    const mk = (t, ent, hit, normalV, cell) => ({
      hit: true, hitEntity: ent || null, hitVoxel: hit || 0,
      origin: new GameVector3(o.x, o.y, o.z), direction: new GameVector3(dir.x, dir.y, dir.z),
      distance: t, hitPosition: new GameVector3(o.x + dir.x * t, o.y + dir.y * t, o.z + dir.z * t),
      normal: normalV || new GameVector3(), voxelIndex: cell || new GameVector3(),
    });
    // 实体命中整条射线只量一遍。原来这段写在 DDA 循环里：每往前一格就把所有实体
    // 重测一次并新建一个临时数组，170 个实体的图就是上万次 entityBoxOf + 分配，
    // 而相机每帧都要打一条回拉射线——实体一多就表现为"卡视角"。
    let entT = Infinity, entHit = null;
    for (const e2 of cand) {
      const t2 = rayHitsBox(e2, o, dir, maxDist);
      if (t2 >= 0 && t2 < entT) { entT = t2; entHit = e2; }
    }
    let axis = 0, t = 0;
    for (let i = 0; i < 512; i++) {
      if (entHit && entT <= t) {
        // 命中距离用射线与盒子的入射点，而不是盒心投影（否则半透明的近盒会被算到更远处）
        return mk(entT, entHit, 0, new GameVector3(-dir.x, -dir.y, -dir.z));
      }
      if (!ignoreVoxel) {
        const id = w.get(x, y, z);
        if (id) {
          const b = this._block(id);
          const solidHit = b ? !b.fluid : true; // 与 _solidAt 同判据：只有 fluid（含 air）射线可穿过
          if (solidHit && !(b && b.fluid && ignoreFluid)) {
            return mk(t, null, packId(id, w.getRot(x, y, z)),
              new GameVector3(axis === 0 ? -step[0] : 0, axis === 1 ? -step[1] : 0, axis === 2 ? -step[2] : 0),
              new GameVector3(x, y, z));
          }
        }
      }
      axis = tMax[0] <= tMax[1] && tMax[0] <= tMax[2] ? 0 : tMax[1] <= tMax[2] ? 1 : 2;
      t = tMax[axis];
      if (t > maxDist) break;
      tMax[axis] += tDelta[axis];
      if (axis === 0) x += step[0]; else if (axis === 1) y += step[1]; else z += step[2];
      if (x < 0 || y < 0 || z < 0 || x >= w.shape[0] || y >= w.shape[1] || z >= w.shape[2]) break;
    }
    return this._emptyRay();
  }
  _topAt(x, z) {
    const w = this.e.world;
    x = clamp(Math.floor(x), 0, w.shape[0] - 1);
    z = clamp(Math.floor(z), 0, w.shape[2] - 1);
    for (let y = w.shape[1] - 1; y >= 0; y--) {
      const id = w.get(x, y, z);
      if (!id) continue;
      const b = this._block(id);
      if (b && b.name === "barrier") continue; // 隐形空气墙不该把出生点顶到墙上方
      return [x, y + 1, z];
    }
    return [x, 1, z];
  }

  /* ---------------- 交互 / 弹窗 / 文字 ---------------- */
  _tryInteract() {
    const t = this._interactTarget();
    if (t) this._interactWith(t);
  }
  _interactCandidates() {
    const P = this.playerEntity.position;
    const hinted = [], fallback = [];
    for (const e2 of this.entities) {
      if (e2.destroyed || !e2.enableInteract || e2.isPlayer) continue;
      const d = e2.position.distance(P);
      if (d > (e2.interactRadius || 2)) continue;
      (String(e2.interactHint || "").trim() ? hinted : fallback).push({ e2, d });
    }
    return (hinted.length ? hinted : fallback).sort((a, b) => a.d - b.d).map((x) => x.e2);
  }
  _interactTarget() {
    const P = this.playerEntity.position;
    const selected = this._interactSelEnt;
    if (selected && !selected.destroyed && selected.enableInteract && !selected.isPlayer
      && selected.position.distance(P) <= (selected.interactRadius || 2)) return selected;
    let best = null, bestD = 1e9, fallback = null, fallbackD = 1e9;
    for (const e2 of this.entities) {
      if (e2.destroyed || !e2.enableInteract || e2.isPlayer) continue;
      const d = e2.position.distance(P);
      if (d > (e2.interactRadius || 2)) continue;
      if (String(e2.interactHint || "").trim()) {
        if (d < bestD) { best = e2; bestD = d; }
      } else if (d < fallbackD) { fallback = e2; fallbackD = d; }
    }
    this._interactSelEnt = best || fallback;
    this._interactList = null;
    this._interactPick = 1;
    return this._interactSelEnt;
  }
  _cycleInteract(dir) {
    const list = this._interactCandidates();
    this._interactList = list;
    if (!list.length) { this._interactSelEnt = null; return; }
    const cur = list.indexOf(this._interactSelEnt);
    const next = (cur < 0 ? 0 : cur + dir + list.length) % list.length;
    this._interactSelEnt = list[next];
    this._interactPick = next + 1;
  }
  _nearestInteractable() { return this._interactTarget(); }
  _interactWith(ent) {
    const now = performance.now();
    if (now - (this._lastInteractAt || 0) < 220) return;
    this._lastInteractAt = now;
    const ev = { tick: this.currentTick, entity: this.playerEntity, targetEntity: ent };
    ent._channels.Interact.fire(ev);
    this._channels.Interact.fire(ev);
    this._playAt(ent.interactSound, ent.position);
  }
  _dialog(params = {}) {
    const el = this.hud && this.hud.dialog;
    if (!el) return Promise.resolve(null);
    const type = params.type || GameDialogType.TEXT;
    const sig = [type, params.title || "", params.content || "", JSON.stringify(params.options || []),
      params.placeholder || "", params.confirmText || ""].join("\u0001");
    this._dialogPending = this._dialogPending || new Map();
    const existing = this._dialogPending.get(sig);
    if (existing) return existing.promise;
    const entry = { params, sig };
    entry.promise = new Promise((resolve) => { entry.resolve = resolve; });
    this._dialogPending.set(sig, entry);
    this._dialogQueue = this._dialogQueue || [];
    this._dialogQueue.push(entry);
    while (this._dialogQueue.length > 32) {
      const drop = this._dialogQueue.shift();
      this._dialogPending.delete(drop.sig);
      drop.resolve(null);
    }
    this._showNextDialog();
    return entry.promise;
  }
  _showNextDialog() {
    const el = this.hud && this.hud.dialog;
    if (!el || this._dialogActive) return;
    while (this._dialogQueue && this._dialogQueue.length) {
      const entry = this._dialogQueue.shift();
      if (performance.now() - (this._dialogCloseAt || 0) < 600) {
        this._dialogPending && this._dialogPending.delete(entry.sig);
        entry.resolve(null);
        continue;
      }
      this._dialogActive = entry;
      const params = entry.params || {};
      const type = params.type || GameDialogType.TEXT;
      el.classList.add("show");
      const title = params.title ? `<div class="d-title">${esc(params.title)}</div>` : "";
      el.innerHTML = `<button class="d-close" type="button" aria-label="关闭">×</button><div class="d-box">${title}<div class="d-content">${esc(params.content || "")}</div></div>`;
      const box = el.querySelector(".d-box");
      const finish = (v, explicit) => {
        if (this._dialogActive !== entry) return;
        this._dialogActive = null;
        if (explicit) this._dialogCloseAt = performance.now();
        el.classList.remove("show");
        el.innerHTML = "";
        this._dialogResolve = null;
        this._dialogPending && this._dialogPending.delete(entry.sig);
        entry.resolve(v);
        queueMicrotask(() => this._showNextDialog());
      };
      this._dialogResolve = finish;
      el.querySelector(".d-close").onclick = () => finish(null, true);
      if (type === GameDialogType.SELECT) {
        const opts = document.createElement("div");
        opts.className = "d-options";
        (params.options || []).forEach((label, index) => {
          const b = document.createElement("button");
          b.className = "playbtn";
          b.textContent = label;
          b.onclick = () => finish({ index, value: String(label) }, false);
          opts.appendChild(b);
        });
        box.appendChild(opts);
      } else if (type === GameDialogType.INPUT) {
        const inp = document.createElement("input");
        inp.className = "d-input";
        inp.placeholder = params.placeholder || "";
        const b = document.createElement("button");
        b.className = "playbtn";
        b.textContent = params.confirmText || "确认";
        b.onclick = () => finish(inp.value || null, false);
        box.appendChild(inp);
        box.appendChild(b);
        setTimeout(() => inp.focus(), 80);
      } else {
        const b = document.createElement("button");
        b.className = "playbtn";
        b.textContent = params.confirmText || "好的";
        b.onclick = () => finish(params.content != null ? String(params.content) : null, false);
        box.appendChild(b);
      }
      return;
    }
  }
  _closeDialog(user = false) {
    if (this._dialogActive && this._dialogResolve) { this._dialogResolve(null, !!user); return; }
    if (user) this._dialogCloseAt = performance.now();
    for (const entry of (this._dialogQueue || []).splice(0)) {
      this._dialogPending && this._dialogPending.delete(entry.sig);
      entry.resolve(null);
    }
  }
  _floatSay(ent, message, options) {
    const o = options || {};
    this.tags && this.tags.float(ent, String(message), o.duration ?? 2000);
    if (!o.hideFloat) this._chatLine((ent.player ? ent.player.name : ent.id) + ": " + message, "#ffffff");
    this._playAt(ent.chatSound, ent.position);
  }
  openChat() {
    const box = this.hud && this.hud.chatBox;
    if (!box) return;
    this.setChatPanel(true);
    this._chatOpen = true;
    setTimeout(() => box.focus(), 0);
  }
  closeChat() {
    const box = this.hud && this.hud.chatBox;
    if (box) { box.value = ""; box.blur(); }
    this._chatOpen = false;
    this.setChatPanel(false);
  }
  // 官方聊天链路：本地发送 → player.onChat + world.onChat → 屏幕回显 → 房间里广播
  async sendChat(text) {
    const msg = String(text).slice(0, 200);
    const ev = { tick: this.currentTick, entity: this.playerEntity, message: msg };
    if (this.player) this.player._channels.Chat.fire(ev);
    this._channels.Chat.fire(ev);
    if (this._chatCh === "world") {
      // 世界频道走社区那套 HTTP：它要落盘、要限流、要让没在这张图里的人也看得见。
      // 房间 socket 只负责"同一张图"这一件事，硬塞进去等于再造一套聊天。
      // 回显用服务端返回的那一条并把 id 记进去：HTTP 发送没有"排除自己"这条通道，
      // 自己再画一遍就是屏幕上两行一样的话。
      try {
        const r = await backend.chatSend("world", msg);
        if (r && r.msg) { if (!this._chatSeen) this._chatSeen = new Set(); this._chatSeen.add(r.msg.id); this._netChat(r.msg); }
        else this._chatLine(`${this.player ? this.player.name : "玩家"}: ${msg}`, "#ffffff");
      } catch (e) { this._chatLine("世界频道没发出去：" + e.message, "#ffb3b3", "sys"); }
      return;
    }
    this._chatLine(`${this.player ? this.player.name : "玩家"}: ${msg}`, "#ffffff");
    // 本地回显先出来，房间那条由服务端审查后再发回给别人；自己不该看到两条。
    if (this._net && this._net.live) this._net.chat(msg);
    else this._chatLine("这张图里现在只有你：想让别人听见，切到上面那格「世界」。", "#e0b968", "sys");
  }
  /** 聊天频道：地图（同图的人，走房间 socket）与世界（所有人，走 HTTP）。
   *  私聊不进这个面板——那是一对一的，混进公共流里等于把别人的对话念出来。 */
  setChatChannel(ch) {
    this._chatCh = ch === "world" ? "world" : "map";
    for (const b of document.querySelectorAll("#chatChips [data-ch]")) b.classList.toggle("on", b.dataset.ch === this._chatCh);
    const box = this.hud && this.hud.chatBox;
    if (box) box.placeholder = this._chatCh === "world" ? "说给所有在线的人听…" : "说点什么…";
    // 切过去先补一次，别等下一个轮询周期才看到刚才错过的话
    if (this._chatCh === "world") this._pullWorld();
  }
  /** 世界频道必须一直收得到。
   *  以前这条轮询挂在「切到世界这一格」上，于是**没开过聊天面板的人永远收不到世界消息**——
   *  而世界频道的意思就是"所有在线的人"，不是"所有恰好点开面板的人"。
   *  进运行就开，退出就停；面板开着时它同时是历史补漏。 */
  _startWorldIngress() {
    if (!backend.serverBacked || this._worldPoll) return;
    this._pullWorld();
    this._worldPoll = setInterval(() => this._pullWorld(), 5000);
  }
  _stopWorldIngress() {
    clearInterval(this._worldPoll);
    this._worldPoll = null;
  }
  async _pullWorld() {
    // 没登录就一次都不该拉：世界频道要鉴权，未登录的每次请求都是一个 401，
    // 而 `import("./social.js")` 会把整层社交解析进主线程——
    // 单机跑图的人既没有账号，也不该为它付这笔钱。
    if (!window.__me) return;
    try {
      const rows = await backend.chatPull("world", this._worldAfter || 0, 40);
      for (const m of rows) {
        this._worldAfter = Math.max(this._worldAfter || 0, m.ts);
        this._netChat(m);
      }
    } catch { /* 没登录或网断了：世界频道暂时看不见，不该把游戏一起拖住 */ }
  }
  /** 一条从 socket 或轮询进来的聊天。两条路可能送到同一条，所以按 id 去重。 */
  _netChat(m) {
    if (!m || !m.text) return;
    if (!this._chatSeen) this._chatSeen = new Set();
    if (m.id) {
      if (this._chatSeen.has(m.id)) return;
      this._chatSeen.add(m.id);
      if (this._chatSeen.size > 400) this._chatSeen.clear();
    }
    const world = m.ch === "world";
    this._chatLine(world ? `【世界】${m.name}: ${m.text}` : `${m.name}: ${m.text}`, world ? "#ffd7a8" : "#e8d9bd");
  }
  /** 一条消息同时进两个地方：左下角的窄条（最近三条，会自己淡掉）
      和聊天面板里的完整历史（能往上翻，不自动清）。
      以前只有那三条、还 15 秒清空——联机时别人一说话就把你的顶掉了，
      想回头看谁说过什么根本做不到。 */
  _chatLine(text, color, kind) {
    const el = this.hud && this.hud.chat;
    const sys = kind === "sys";
    if (el) {
      const d = document.createElement("div");
      if (color) d.style.color = color;
      d.textContent = text;
      el.appendChild(d);
      while (el.children.length > 3) el.removeChild(el.firstChild);
      clearTimeout(this._chatFade);
      this._chatFade = setTimeout(() => { if (el) el.innerHTML = ""; }, 15000);
    }
    const log = this.hud && this.hud.chatLog;
    if (log) {
      const wasBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
      const hint = log.querySelector(".cp-empty");
      if (hint) hint.remove();
      const d = document.createElement("div");
      d.className = "cp-line" + (sys ? " sys" : "");
      const i = text.indexOf(": ");
      if (!sys && i > 0 && i < 40) {
        const n = document.createElement("span");
        n.className = "cp-n"; n.style.color = color || "#fff"; n.textContent = text.slice(0, i);
        d.appendChild(n);
        d.appendChild(document.createTextNode(text.slice(i + 2)));
      } else {
        if (color && !sys) d.style.color = color;
        d.textContent = text;
      }
      log.appendChild(d);
      while (log.children.length > 200) log.removeChild(log.firstChild);
      if (wasBottom) log.scrollTop = log.scrollHeight;
      const open = this.hud.chatPanel && this.hud.chatPanel.classList.contains("show");
      if (!open && !sys) {
        this._unread = (this._unread || 0) + 1;
        if (this.hud.chatBadge) this.hud.chatBadge.hidden = false;
      }
      if (this.hud.chatWho) this.hud.chatWho.textContent = log.children.length + " 条";
    }
  }
  say(message) { this.world.say(message); }
  toast(msg) { this.e.toast && this.e.toast(msg); }

  /* ---------------- 音效 ---------------- */
  _makeSound(spec, owner) {
    if (!spec) return null;
    const s = typeof spec === "string" ? { sample: spec } : Object.assign({}, spec);
    if (!s.sample) return null;
    const origin = s.position ? { position: toVec3(s.position) } : (owner && owner.position ? owner : null);
    const snd = new Sound(this, s, origin);
    this._sounds.add(snd);
    return snd;
  }
  _purchase(productId, target) {
    const list = (this.e.state.meta && this.e.state.meta.products) || [];
    const p = list.find((x) => String(x.productId) === String(productId));
    if (!p) { consoleDiv(this.hud && this.hud.console, "未找到商品 " + productId, "warn"); return false; }
    const ent = (target && target._entity) || target || this.playerEntity;
    const counts = this._purchases = this._purchases || {};
    const key = String(p.productId);
    const cap = Math.floor(Number(p.limited) || 0);
    const used = counts[key] || 0;
    if (cap > 0 && used >= cap) {
      if (ent && ent.player) ent.player.directMessage(`「${p.name}」限购 ${cap} 件，已购满`);
      this._renderStore();
      return false;
    }
    counts[key] = used + 1;
    this._orderSeq = (this._orderSeq || 0) + 1;
    this._channels.PlayerPurchaseSuccess.fire({
      tick: this.currentTick, entity: ent, productId: p.productId,
      productName: p.name, price: p.price, currency: p.currency,
      userId: ent && ent.player ? ent.player.userId || ent.player.name : "",
      orderId: this._orderSeq,
    });
    if (ent && ent.player) ent.player.directMessage(`已购买「${p.name}」`);
    this._renderStore();
    return true;
  }
  /* ------- 运行模式商店：world.products() 的可视化购买入口 ------- */
  _storeList() {
    return ((((this.e.state.meta || {}).products) || []).filter((x) => x && x.enabled !== false));
  }
  _toggleStore(on) {
    const panel = this.hud && this.hud.store;
    if (!panel) return;
    const want = on === undefined ? !this._storeOpen : !!on;
    this._storeOpen = want;
    const p = this.player;
    if (want) {
      this._storePrevInput = p ? p.disableInputDirection : null;
      if (p) p.disableInputDirection = GameInputDirection.BOTH;
      document.exitPointerLock && document.exitPointerLock();
    } else if (p) {
      p.disableInputDirection = this._storePrevInput || GameInputDirection.NONE;
    }
    this._renderStore();
  }
  _renderStore() {
    const btn = this.hud && this.hud.storeBtn, panel = this.hud && this.hud.store;
    if (!btn || !panel) return;
    const items = this._storeList();
    btn.hidden = items.length === 0;
    if (!this._storeWired) {
      this._storeWired = true;
      // HUD 浮层里的点击不能被 window 上的游戏输入监听当成动作键
      const swallow = (ev) => ev.stopPropagation();
      for (const el of [btn, panel]) for (const t of ["mousedown", "mouseup", "pointerdown", "pointerup"]) el.addEventListener(t, swallow);
      btn.onclick = () => this._toggleStore();
    }
    btn.textContent = "商店";
    panel.classList.toggle("show", this._storeOpen && items.length > 0);
    if (!this._storeOpen) { panel.innerHTML = ""; return; }
    panel.innerHTML = "";
    const counts = this._purchases = this._purchases || {};
    for (const p of items) {
      const key = String(p.productId);
      const cap = Math.floor(Number(p.limited) || 0);
      const used = counts[key] || 0;
      const soldOut = cap > 0 && used >= cap;
      const item = document.createElement("div"); item.className = "gs-item";
      if (p.icon) {
        const im = document.createElement("img"); im.className = "gs-ico"; im.alt = "";
        im.onerror = () => im.remove();
        im.src = /^(https?:|\/|\.)/.test(p.icon) ? p.icon : this._assetUrl(p.icon) || p.icon;
        item.appendChild(im);
      }
      const body = document.createElement("div"); body.className = "gs-body";
      const nm = document.createElement("div"); nm.className = "gs-name";
      nm.textContent = p.name || "未命名商品";
      body.appendChild(nm);
      const desc = document.createElement("div"); desc.className = "gs-desc";
      desc.textContent = [p.describe, cap > 0 ? `限购 ${cap}（已购 ${used}）` : ""].filter(Boolean).join(" · ");
      body.appendChild(desc);
      item.appendChild(body);
      const buy = document.createElement("button"); buy.className = "gs-buy";
      buy.textContent = soldOut ? "已购满" : `${p.price == null ? 0 : p.price} ${p.currency || ""}`.trim();
      buy.disabled = soldOut;
      buy.onclick = () => { if (this._purchase(p.productId)) this.say(`购买成功：${p.name || key}`); };
      item.appendChild(buy);
      panel.appendChild(item);
    }
  }
  _syncAmbient() {
    const sample = String(this.ambientSound?.sample || "");
    if (sample === this._ambientSample) return;
    this._stopAmbient();
    this._ambientSample = sample;
    this._startAmbient();
  }
  _startAmbient() {
    if (this._ambientAudio) return;
    this._ambientAudio = this._openAudio(this.ambientSound, { loop: true, volume: 0.35 });
  }
  _stopAmbient() {
    if (this._ambientAudio) { try { this._ambientAudio.pause(); } catch {} this._ambientAudio = null; }
  }
  _playAt(spec, pos) {
    // 占位与形状判定只在 soundSpecOf 一处收口，避免字符串/对象两条路各说各话
    const s = GameRuntime.soundSpecOf(spec);
    if (!s) return null;
    const snd = new Sound(this, Object.assign({}, s, { position: pos }), { position: toVec3(pos) });
    this._sounds.add(snd);
    return snd;
  }
  // 保留官方声音对象（含衰减半径与增益），只在 sample 为空/占位时视为未设置
  // 两端全局面按官方 d.ts 划分（GameAPI.d.ts 有 voxels/Game* 而 ClientAPI.d.ts 有 ui/input/Vec*/ImageDisplayMode）。
  // 混着注入会让脚本用到另一端其实不存在的全局，本地跑得通、上官方就跑不通。
  static BUILTIN_GLOBALS = ["Math", "JSON", "Date", "Number", "String", "Boolean", "Array", "Object", "Promise",
    "Set", "Map", "WeakMap", "WeakSet", "RegExp", "Symbol", "BigInt", "Error", "TypeError", "RangeError",
    "Infinity", "NaN", "undefined", "parseInt", "parseFloat", "isNaN", "isFinite",
    "encodeURIComponent", "decodeURIComponent", "encodeURI", "decodeURI", "ArrayBuffer", "DataView",
    "Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array",
    "Float32Array", "Float64Array", "Proxy", "Reflect",
    "console", "process", "global", "globalThis", "__dirname", "http", "remoteChannel", "sleep",
    "setTimeout", "clearTimeout", "setInterval", "clearInterval"];
  static SERVER_GLOBALS = [...GameRuntime.BUILTIN_GLOBALS,
    "world", "voxels", "resources", "storage", "db", "rtc", "analytics", "gui", "randomPick", "getEntityBounds",
    "GameVector3", "GameBounds3", "GameRGBColor", "GameRGBAColor", "GameQuaternion", "GameCameraMode",
    "GameCameraFreezedAxis", "GameInputDirection", "GamePlayerMoveState", "GamePlayerWalkState", "GameButtonType",
    "GameDialogType", "GameEasing", "GameAnimationPlaybackState", "GameAnimationDirection", "GameEntity", "GameAnimation", "GameAssetType",
    "GameLogLevel", "GameBodyPart", "SocialType"];
  static CLIENT_GLOBALS = [...GameRuntime.BUILTIN_GLOBALS,
    "world", "navigator", "screenWidth", "screenHeight", "ui", "input", "screen", "media", "call", "callAsync",
    "UiBox", "UiText", "UiInput", "UiImage", "UiScrollBox", "UiScreen", "UiScale",
    "Vec2", "Vec3", "Coord2", "Audio", "EventEmitter", "MediaError", "MediaErrorCode",
    "PointerEventBehavior", "ImageDisplayMode", "UITextFontFamily"];
  static jumpRise(power) {
    const n = Number(power);
    return Number.isFinite(n) && n > 0 ? 0.9 + 0.65 * n : 0;
  }
  static doubleJumpRise(power) {
    const n = Number(power);
    return Number.isFinite(n) && n > 0 ? 0.7 + 0.55 * n : 0;
  }
  static soundSpecOf(v) {    if (!v) return null;
    const s = typeof v === "string" ? { sample: v } : v;
    const sample = typeof s.sample === "string" ? s.sample : "";
    if (!sample || /\/\.\w+$/.test(sample) || /^\.mp3$/.test(sample.split("/").pop() || "")) return null;
    return Object.assign({ gain: 1, gainRange: 0, pitch: 1, pitchRange: 0, radius: 32 }, s, { sample });
  }
  // 官方 entitiesTree 的 particle 持久块 → GameEntity 的 particle* 属性。
  // color0..4 / size0..4 是「把存活期五等分」的阶段取值；颜色是 ×1000 的定点数
  // （官方默认白色 = {r:1000,g:1000,b:1000} → GameRGBColor(1,1,1)），尺寸本身就是 1。
  // 未使用的阶段官方写全 0，若照单收成 5 档，粒子会按 白→黑 渐变掉，所以只收有值的档。
  static particleConfigOf(c = {}) {
    const out = {};
    for (const k of ["particleRate", "particleRateSpread", "particleLimit", "particleLifetime", "particleLifetimeSpread",
      "particleSizeSpread", "particleDamping", "particleNoise", "particleNoiseFrequency", "particleTarget", "particleTargetWeight"]) {
      if (c[k] !== undefined) out[k] = c[k];
    }
    if (c.particleColor !== undefined) out.particleColor = Array.isArray(c.particleColor) ? c.particleColor : [c.particleColor];
    if (c.particleSize !== undefined) out.particleSize = Array.isArray(c.particleSize) ? c.particleSize : [c.particleSize];
    for (const k of ["particleVelocity", "particleVelocitySpread", "particleAcceleration"]) {
      if (c[k] !== undefined) out[k] = toVec3(c[k]);
    }
    return out;
  }
  static particleFrom(p) {
    if (!p || (!p.rate && !p.rateSpread)) return null;
    const raw = [0, 1, 2, 3, 4].map((i) => {
      const c = p["color" + i] || {};
      return [Number(c.r) || 0, Number(c.g) || 0, Number(c.b) || 0];
    });
    const max = Math.max(...raw.flat().map(Math.abs));
    const scale = max > 100 ? 1000 : max > 1 ? max : 1;
    const colors = raw.map((c) => new GameRGBColor(c[0] / scale, c[1] / scale, c[2] / scale));
    const sizes = [0, 1, 2, 3, 4].map((i) => Number(p["size" + i]) || 0);
    return {
      rate: p.rate || 0, rateSpread: p.rateSpread || 0, limit: p.limit ?? 100,
      lifetime: p.lifetime ?? 10, lifetimeSpread: p.lifetimeSpread || 0, damping: p.damping || 0,
      acceleration: p.acceleration, noise: p.noiseAmpl || 0, noiseFrequency: p.noiseFreq || 1,
      velocity: p.velocity, velocitySpread: p.velocitySpread,
      color: colors, size: sizes, sizeSpread: p.sizeSpread || 0,
      target: p.target || null, targetWeight: p.targetWeight || 0,
    };
  }
  /* ---------------- 录音与录音回放（官方 client.media） ---------------- */
  async _playBlob(spec) {
    const s = spec || {};
    if (!s.blob) return;
    this._stopBlobAudio();
    const url = URL.createObjectURL(s.blob);
    const a = new Audio(url);
    a.volume = clamp(s.gain == null ? 1 : s.gain, 0, 1);
    this._blobAudio = a;
    a.onended = () => { URL.revokeObjectURL(url); if (this._blobAudio === a) this._blobAudio = null; };
    try { await a.play(); } catch {}
  }
  _stopBlobAudio() {
    const a = this._blobAudio;
    if (!a) return;
    this._blobAudio = null;
    try { a.pause(); URL.revokeObjectURL(a.src); } catch {}
  }
  async _startRecording() {
    if (this._recorder) return;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const chunks = [];
    const rec = new MediaRecorder(stream);
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    rec.start();
    this._recorder = rec;
    this._recChunks = chunks;
  }
  async _stopRecording() {
    const rec = this._recorder;
    if (!rec) return null;
    this._recorder = null;
    const blob = await new Promise((res) => {
      rec.onstop = () => res(new Blob(this._recChunks || [], { type: rec.mimeType || "audio/webm" }));
      try { rec.stop(); } catch { res(null); }
    });
    try { rec.stream.getTracks().forEach((t) => t.stop()); } catch {}
    this._recChunks = [];
    return blob ? await toWavBlob(blob) : null;
  }
  _openAudio(sample, opts = {}) {
    if (this.soundMuted || !sample) return null;
    const url = this._audioUrl(sample);
    if (!url) return null;
    try {
      const a = new Audio(url);
      a.loop = !!opts.loop;
      a.volume = clamp(opts.volume ?? 1, 0, 1);
      if (opts.rate) { try { a.playbackRate = opts.rate; } catch {} }
      a.play().catch(() => {});
      return a;
    } catch { return null; }
  }
  // 音频专用解析：内联字节 → blob URL，否则随包 URL 流式取用（避免为 40 个音效预读字节）
  _audioUrl(path) {
    const stripped = String(path).replace(/\.[a-z0-9]+$/i, "");
    const base = stripped.replace(/.*[\\/]/, "");
    const a = this.assets && this.assets.audio;
    const u8 = a && (a[base] || a[stripped] || a[String(path)]);
    if (u8) return URL.createObjectURL(new Blob([u8], { type: "audio/mpeg" }));
    const root = this.assets && this.assets.audioBase;
    const file = String(path).replace(/.*[\\/]/, "");
    if (root && file) return root + encodeURIComponent(file);
    return null;
  }
  _setMusic(sample) {
    if (this._music) { try { this._music.pause(); } catch {} this._music = null; }
    if (!sample) return;
    this._music = this._openAudio(sample, { loop: true, volume: 0.5 });
  }
  setMuted(m) {
    this.soundMuted = !!m;
    try { localStorage.setItem("dao3_muted", m ? "1" : "0"); } catch {}
    if (m) for (const s of this._sounds) s.pause();
    else for (const s of this._sounds) s.resume();
  }

  /* ---------------- 动画 / 定时器 ---------------- */
  _animate(target, keyframes, playback, kind) {
    if (!Array.isArray(keyframes) || keyframes.length < 2) return null;
    const a = new GameAnimation(this, target, keyframes, playback || {}, kind);
    this.animations.push(a);
    return a;
  }
  _stepTimers() {
    const now = performance.now();
    for (const [id, t] of [...this._timers]) {
      if (now >= t.at) {
        try { t.fn(); } catch (err) { consoleDiv(this.hud.console, "定时器错误: " + (err.stack || err.message || err), "err"); }
        if (t.repeat) t.at = now + t.repeat;
        else this._timers.delete(id);
      }
    }
    for (const a of [...this.animations]) a._update();
  }

  /* ---------------- 兼容命令（非官方 arena） ---------------- */
  _runCommand(cmd) {
    const m = String(cmd || "").match(/(\w+)\s+([\w\s:.-]*)/);
    if (!m) return;
    const key = m[1], val = (m[2] || "").trim();
    if (key === "time") {
      const frac = val.includes("sunrise") ? 0.0 : val.includes("day") ? 0.25 : val.includes("noon") ? 0.5
        : val.includes("sunset") ? 0.75 : val.includes("night") ? 0.9 : null;
      if (frac != null) this.sunPhase = clamp(+frac || 0, 0, 1);
      else { const t = parseFloat(val); if (!isNaN(t)) this.sunPhase = clamp(t / 24000, 0, 1); }
    } else if (key === "weather") {
      this.rainDensity = val.includes("rain") ? 0.8 : 0;
      this.snowDensity = val.includes("snow") ? 0.7 : 0;
      this.thunderDensity = val.includes("thunder") ? 0.6 : 0;
      if (val.includes("thunder")) this.rainDensity = 0.9;
    } else if (key === "say") this._chatLine(val, "#fff7d6");
    else if (key === "give") this.toast("本地运行无背包系统");
    else consoleDiv(this.hud.console, "命令 /" + key + " 未实现", "warn");
  }
  get gameRulesObj() { return this.gameRules; }

  /* ---------------- HUD ---------------- */
  /** 控制台与坐标读数一起开关：那串 X/Y/Z·moveState·tick 是给作者看的遥测，
      不该在玩家面前常驻。反引号一键同时出、一起收。 */
  _toggleConsole(on) {
    const cn = this.hud && this.hud.console;
    if (!cn) return;
    const next = on == null ? !cn.classList.contains("show") : !!on;
    cn.classList.toggle("show", next);
    document.body.classList.toggle("hud-debug", next);
  }
  /** 暂停态在界面上的三处体现：按钮文字、单帧能不能点、整块描边转警告色。
   *  只写一处就会出现"按钮写着暂停、其实已经是继续"这种自相矛盾。 */
  _syncPauseHud() {
    const h = this.hud;
    if (!h || !h.pauseBtn) return;
    h.pauseBtn.textContent = this.paused ? "继续" : "暂停";
    h.pauseBtn.title = this.paused ? "继续（P）" : "暂停（P）";
    if (h.stepBtn) h.stepBtn.disabled = !this.paused;
    if (h.playBar) h.playBar.classList.toggle("paused", this.paused);
  }
  _setupHud() {
    const $ = (id) => document.getElementById(id);
    this.hud = {
      entry: $("playEntry"), cross: $("gameCross"), chat: $("gameChat"), interact: $("gameInteract"),
      dialog: $("gameDialog"), console: $("gameConsole"), title: $("gameTitle"), stop: $("gameStop"),
      coords: $("gameCoords"), tags: $("gameNameTags"), state: $("gameState"), widgets: $("gameUIWidgets"),
      vitals: $("gameVitals"), vitName: $("vitName"), vitHp: $("vitHp"), vitState: $("vitState"),
      chatBox: $("chatBox"), chatInput: $("gameChatInput"), dead: $("gameDead"), respawn: $("btnRespawn"),
      storeBtn: $("gameStoreBtn"), store: $("gameStore"), lockHint: $("gameLockHint"),
      chatPanel: $("chatPanel"), chatLog: $("chatLog"), chatWho: $("chatWho"), chatBadge: $("chatBadge"),
      chatChips: $("chatChips"), chatSocial: $("chatSocial"),
      chatBtn: $("chatToggle"), qualityBtn: $("qualityToggle"), qualityPanel: $("qualityPanel"),
      qualityList: $("qualityList"), qualityLabel: $("qualityLabel"),
      pauseBtn: $("pePause"), stepBtn: $("peStep"), tickEl: $("peTick"), playBar: document.querySelector(".hud-play"),
    };
    this._storeOpen = false;
    this._purchases = {};
    this._dialogQueue = [];
    this._dialogPending = new Map();
    this._dialogActive = null;
    this._dialogResolve = null;
    this._dialogCloseAt = 0;
    if (this.hud.respawn) this.hud.respawn.onclick = () => { this.player.forceRespawn(); this.hud.dead.classList.remove("show"); };
    if (this.hud.chatBox) {
      this.hud.chatBox.onkeydown = (ev) => {
        ev.stopPropagation();
        if (ev.key === "Enter") { const v = this.hud.chatBox.value.trim(); this.closeChat(); if (v) this.sendChat(v); }
        else if (ev.key === "Escape") this.closeChat();
      };
    }
    if (this.hud.chatBtn) this.hud.chatBtn.onclick = () => this.toggleChatPanel();
    if (this.hud.chatPanel) {
      const x = this.hud.chatPanel.querySelector("#chatClose");
      if (x) x.onclick = () => this.setChatPanel(false);
    }
    // 频道那一格默认停在「地图」：进来先跟同图的人说话，才是联机该有的样子
    for (const b of document.querySelectorAll("#chatChips [data-ch]")) b.onclick = () => this.setChatChannel(b.dataset.ch);
    // 世界频道是社区后端的能力。体验版（纯静态）里它必然发不出去，
    // 所以那一格直接不给——留着一个点了报错的按钮比没有按钮更糟。
    for (const b of document.querySelectorAll('#chatChips [data-ch="world"]')) b.hidden = !backend.serverBacked;
    this.setChatChannel("map");
    this._startWorldIngress();
    if (this.hud.chatSocial) {
      this.hud.chatSocial.hidden = !backend.serverBacked;
      this.hud.chatSocial.onclick = () => backend.openMessages();
    }
    if (this.hud.qualityBtn) this.hud.qualityBtn.onclick = () => this.toggleQualityPanel();
    if (this.hud.qualityPanel) {
      const x = this.hud.qualityPanel.querySelector("#qualityClose");
      if (x) x.onclick = () => this.hud.qualityPanel.classList.remove("show");
    }
    this._bindQuality();
    if (this.hud.pauseBtn) this.hud.pauseBtn.onclick = () => this._togglePause();
    if (this.hud.stepBtn) this.hud.stepBtn.onclick = () => this._stepFrame();
    this._syncPauseHud();
    if (this.hud.entry) this.hud.entry.classList.add("show");
    if (this.hud.cross) this.hud.cross.classList.add("show");
    if (this.hud.console) { this.hud.console.innerHTML = ""; this.hud.console.classList.remove("show"); }
    if (this.hud.title) this.hud.title.textContent = (this.e.state.meta && this.e.state.meta.name) || "运行中";
    if (this.hud.tags) this.hud.tags.innerHTML = "";
    this.tags = new TagLayer(this.hud.tags || document.createElement("div"));
    for (const ent of this.entities) this.tags.ensure(ent);
    this._renderWidgets();
    this._renderStore();
    this._bindHudControls();
  }
  /** 画质档位：一个按钮 + 五档，不解释原理。选中的档位记在设备上，不写进地图数据——
      它是玩家这台机器的偏好，跟着图走会让别人玩你的图时被你替他们做的决定绑住。 */
  _bindQuality() {
    const R = this.e.renderer;
    if (!R || !R.constructor.QUALITY || !this.hud.qualityList) return;
    let saved = null;
    try { saved = localStorage.getItem("ly.quality"); } catch { /* BoxPlay 沙箱可能禁用 localStorage */ }
    const heavyMap = R._largeWorld || (this.e.state.meta?.entities?.length || 0) > 800;
    const initialQuality = saved || (this.e.state.terrain?.shadows === false ? "large" : heavyMap ? "fast" : "balanced");
    R.setQuality(initialQuality);
    this.hud.qualityList.innerHTML = "";
    R.constructor.QUALITY_ORDER.forEach((key, i) => {
      const q = R.constructor.QUALITY[key];
      const b = document.createElement("button");
      b.dataset.q = key;
      b.className = key === initialQuality ? "on" : "";
      // 档位右边是格数而不是倍率：屏幕本身是 1× 时"2×/3×"是骗人的，
      // 而两个档位都写着 2× 看起来更像坏了。
      b.innerHTML = `<span>${q.label}</span><i class="q-bars">${"<s></s>".repeat(i + 1)}</i>`;
      b.onclick = () => {
        R.setQuality(key);
        try { localStorage.setItem("ly.quality", key); } catch { /* 沙箱里只保留本次会话选择 */ }
        for (const x of this.hud.qualityList.children) x.classList.toggle("on", x.dataset.q === key);
        if (this.hud.qualityLabel) this.hud.qualityLabel.textContent = q.label;
        // 阴影贴图尺寸变了要重烘焙一次，否则这一档看起来没生效
        if (R.sun) R.sun.shadow.needsUpdate = true;
        this.setEdges && this.setEdges(R.quality === "ultra" ? true : this._edges);
      };
      this.hud.qualityList.appendChild(b);
    });
    const lab = R.constructor.QUALITY[R.quality];
    if (this.hud.qualityLabel && lab) this.hud.qualityLabel.textContent = lab.label;
  }
  toggleQualityPanel() {
    const p = this.hud.qualityPanel;
    if (!p) return;
    const on = !p.classList.contains("show");
    p.classList.toggle("show", on);
    if (this.hud.qualityBtn) this.hud.qualityBtn.classList.toggle("on", on);
  }
  setChatPanel(on) {
    const p = this.hud.chatPanel;
    if (!p) return;
    p.classList.toggle("show", !!on);
    document.body.classList.toggle("chat-open", !!on);
    if (this.hud.chatBtn) this.hud.chatBtn.classList.toggle("on", !!on);
    if (this.hud.chatBadge) this.hud.chatBadge.hidden = true;
    this._unread = 0;
    if (on && this.hud.chatLog) {
      const log = this.hud.chatLog;
      // 空面板看着像坏了：给一行占位，第一句话进来时 _chatLine 会把它撤掉
      if (!log.children.length) {
        const p = document.createElement("p");
        p.className = "cp-empty"; p.textContent = "还没有人说话。";
        log.appendChild(p);
      }
      log.scrollTop = log.scrollHeight;
      const box = this.hud.chatBox;
      if (box) setTimeout(() => { if (this.hud.chatPanel && this.hud.chatPanel.classList.contains("show")) box.focus(); }, 0);
    }
  }
  toggleChatPanel() { this.setChatPanel(!(this.hud.chatPanel && this.hud.chatPanel.classList.contains("show"))); }
  _teardownHud() {
    const h = this.hud || {};
    if (h.entry) h.entry.classList.remove("show");
    if (h.cross) h.cross.classList.remove("show");
    if (h.chat) h.chat.innerHTML = "";
    if (h.interact) h.interact.textContent = "";
    if (h.dialog) { h.dialog.classList.remove("show"); h.dialog.innerHTML = ""; }
    if (h.tags) h.tags.innerHTML = "";
    if (h.widgets) { h.widgets.innerHTML = ""; h.widgets.classList.remove("show"); }
    if (h.vitals) h.vitals.classList.remove("show");
    if (h.dead) h.dead.classList.remove("show");
    this._storeOpen = false;
    if (h.store) { h.store.classList.remove("show"); h.store.innerHTML = ""; }
    if (h.storeBtn) h.storeBtn.hidden = true;
    // 聊天输入框现在住在面板里，面板自己管显隐；历史也要一起收掉，
    // 否则下一局开局就看到上一局别人说的话。
    if (h.chatPanel) { h.chatPanel.classList.remove("show"); h.chatLog && (h.chatLog.innerHTML = ""); }
    if (h.qualityPanel) h.qualityPanel.classList.remove("show");
    if (h.chatBtn) h.chatBtn.classList.remove("on");
    if (h.qualityBtn) h.qualityBtn.classList.remove("on");
    if (h.chatBadge) h.chatBadge.hidden = true;
    if (h.lockHint) h.lockHint.classList.remove("show");
    this._unread = 0;
    document.body.classList.remove("chat-open");
    this.tags && this.tags.clear();
    document.body.classList.remove("hud-debug");
    const s = document.getElementById("gameHudSettings");
    if (s) s.classList.remove("show");
  }
  _bindHudControls() {
    const h = this.hud, rt = this;
    if (h.stop) h.stop.onclick = () => { const m = rt._shell; if (m) m.leave(rt); else rt._preloadShell(false).then((mm) => mm && mm.leave(rt)); };
    const settings = document.getElementById("gameHudSettings");
    if (!settings) return;
    // HUD 右上角那个"设置"和 H 键是同一个开关；面板现在浮在 HUD 之外，两处必须同步
    const toggleBtn = document.getElementById("ghToggle");
    if (toggleBtn) toggleBtn.onclick = () => settings.classList.toggle("show");
    const bind = (id, get, set) => {
      const el = document.getElementById(id);
      if (!el) return;
      const out = el.nextElementSibling;
      const sync = () => { el.value = get(); if (out) out.textContent = el.value; };
      el.oninput = () => { set(parseFloat(el.value)); sync(); };
      sync();
    };
    bind("ghSun", () => rt.e.renderer.sun.intensity.toFixed(2), (v) => rt.e.renderer.setTerrain({ sunIntensity: v }));
    bind("ghAmbient", () => rt.e.renderer.ambient.intensity.toFixed(2), (v) => rt.e.renderer.setTerrain({ ambient: v }));
    bind("ghExposure", () => rt.e.renderer.renderer.toneMappingExposure, (v) => rt.e.renderer.setTerrain({ exposure: v }));
    bind("ghFov", () => rt.player.cameraFovY.toFixed(2), (v) => { rt.player.cameraFovY = v; });
    bind("ghDist", () => rt.player.cameraDistance, (v) => { rt.player.cameraDistance = v; });
    const spawn = document.getElementById("ghSpawn");
    if (spawn) spawn.onclick = () => {
      const p = rt.playerEntity.position;
      rt.player.spawnPoint = new GameVector3(p.x, p.y, p.z);
      rt.say("出生点已设为当前位置");
    };
    const syncFloat = () => {
      const b = document.getElementById("ghFloat");
      if (b) b.textContent = "悬浮按键:" + (rt._floatOn ? "开" : "关");
      for (const id of ["ghFloatEdit", "ghFloatReset"]) {
        const el = document.getElementById(id);
        if (el) el.hidden = !rt._floatOn;
      }
      const ed = document.getElementById("ghFloatEdit");
      if (ed) ed.textContent = rt._floatEdit ? "完成摆放" : "摆放按键";
    };
    const fl = document.getElementById("ghFloat");
    if (fl) fl.onclick = () => { rt._setFloatEdit(false); rt._setFloatOn(!rt._floatOn); syncFloat(); };
    const fle = document.getElementById("ghFloatEdit");
    if (fle) fle.onclick = () => { rt._setFloatEdit(!rt._floatEdit); syncFloat(); };
    const flr = document.getElementById("ghFloatReset");
    if (flr) flr.onclick = () => { rt._resetFloatLayout(); };
    syncFloat();
    this._syncFloatBtns = syncFloat;
    const respawn = document.getElementById("ghRespawn");
    if (respawn) respawn.onclick = () => { rt.player.forceRespawn(); rt.hud.dead && rt.hud.dead.classList.remove("show"); };
    const day = document.getElementById("ghDay");
    if (day) day.onclick = () => { rt.sunPhase = 0.25; };
    const night = document.getElementById("ghNight");
    if (night) night.onclick = () => { rt.sunPhase = 0.75; };
    const reset = document.getElementById("ghReset");
    if (reset) reset.onclick = () => { rt.e.applyTerrain(); rt.say("已恢复世界设置"); };
    const snd = document.getElementById("ghSound");
    if (snd) {
      const sync = () => { snd.textContent = "声音:" + (rt.soundMuted ? "关" : "开"); };
      snd.onclick = () => { rt.setMuted(!rt.soundMuted); sync(); };
      sync();
    }
    const dbg = document.getElementById("ghConsole");
    if (dbg) dbg.onclick = () => rt._toggleConsole();
  }
  _renderWidgets() {
    const host = this.hud.widgets;
    if (!host) return;
    host.innerHTML = "";
    const widgets = ((this.e.state.meta && this.e.state.meta.ui) || []).concat(this._guiWidgets || []);
    for (const w of widgets) {
      if (w.type === "image") {
        const im = document.createElement("img");
        im.dataset.wid = w.id;
        im.className = "uiw uiw-image";
        im.src = this._assetUrl(w.image || w.text || "");
        im.style.cssText = `left:${w.x}%;top:${w.y}%;width:${w.w}%;height:${w.h}%`;
        host.appendChild(im);
        continue;
      }
      if (w.type === "input") {
        const ip = document.createElement("input");
        ip.dataset.wid = w.id;
        ip.className = "uiw uiw-input";
        ip.placeholder = w.placeholder || "";
        ip.value = w.text || "";
        ip.style.cssText = `left:${w.x}%;top:${w.y}%;width:${w.w}%;font-size:${w.size || 14}px;color:${w.color || "#fff"}`;
        ip.onchange = () => {
          const h = this._uiInput && this._uiInput.get(w.id);
          if (h) { try { h({ id: w.id, value: ip.value, player: this.playerEntity && this.playerEntity.player }); } catch (err) { consoleDiv(this.hud.console, "onUIInput: " + err.message, "err"); } }
        };
        host.appendChild(ip);
        continue;
      }
      const el = document.createElement(w.type === "button" ? "button" : "div");
      el.dataset.wid = w.id;
      el.className = "uiw uiw-" + (w.type || "text");
      el.textContent = w.text || (w.type === "button" ? "按钮" : "");
      el.style.cssText = `left:${w.x}%;top:${w.y}%;width:${w.w}%;height:${w.h}%;font-size:${w.size || 14}px;color:${w.color || "#fff"};${w.bg ? "background:" + w.bg + ";" : ""}`;
      if (w.type === "scroll") el.style.overflow = "auto";
      if (w.type === "button") {
        el.onclick = () => {
          const h = this._uiPress && this._uiPress.get(w.id);
          if (h) { try { h({ id: w.id, player: this.playerEntity && this.playerEntity.player }); } catch (err) { consoleDiv(this.hud.console, "onUIPress: " + err.message, "err"); } }
        };
      }
      host.appendChild(el);
    }
    host.classList.toggle("show", widgets.length > 0);
    this._widgetCount = widgets.length;
  }
  _syncHudSettings() {
    const cam = document.getElementById("plCam");
    if (cam) cam.value = this.player.cameraMode;
  }
  _updateHud(dt) {
    // tick 读数放在最前面：暂停与步进时它必须继续动，那正是它的用途。
    const tk = this.hud && this.hud.tickEl;
    if (tk && tk._t !== this.currentTick) { tk._t = this.currentTick; tk.textContent = String(this.currentTick); }
    const p = this.player, ent = this.playerEntity;
    if (!p || !ent) return;
    const t = this._interactTarget();
    if (this.hud.interact) {
      const count = this._interactList ? this._interactList.length : 0;
      this.hud.interact.textContent = t ? "[E] " + (t.interactHint || t.id)
        + (count > 1 ? ` · ${this._interactPick || 1}/${count} · [ ]` : "") : "";
      if (t && t.interactColor) {
        const c = t.interactColor;
        this.hud.interact.style.color = `rgb(${Math.round(clamp01(c.red) * 255)},${Math.round(clamp01(c.green) * 255)},${Math.round(clamp01(c.blue) * 255)})`;
      }
    }
    if (this.hud.coords) {
      const pos = ent.position;
      this.hud.coords.textContent = `X ${pos.x.toFixed(1)}  Y ${pos.y.toFixed(1)}  Z ${pos.z.toFixed(1)}`;
    }
    if (this.hud.state) {
      this.hud.state.textContent = `${p.moveState} · ${p.walkState || "IDLE"} · tick ${this.currentTick}`;
    }
    // 血量 / 状态角标 / 死亡遮罩（官方 enableDamage、showHealthBar、dead、forceRespawn）
    const showVit = ent.enableDamage || ent.showHealthBar || p.dead || ent.hp < ent.maxHp;
    if (this.hud.vitals) this.hud.vitals.classList.toggle("show", !!showVit);
    if (showVit) {
      if (this.hud.vitName) this.hud.vitName.textContent = p.name;
      if (this.hud.vitHp) this.hud.vitHp.style.width = clamp(p.dead ? 0 : ent.hp / (ent.maxHp || 1), 0, 1) * 100 + "%";
      if (this.hud.vitState) {
        const chips = [];
        if (p.flying) chips.push("飞行");
        if (p.walkState === GamePlayerWalkState.RUN) chips.push("奔跑");
        if (p.walkState === GamePlayerWalkState.CROUCH) chips.push("蹲行");
        if (p.moveState === GamePlayerMoveState.SWIM) chips.push("游泳");
        if (p.spectator) chips.push("幽灵");
        this.hud.vitState.textContent = chips.join(" · ");
      }
    }
    if (this.hud.dead) this.hud.dead.classList.toggle("show", !!p.dead);
    const cam = this.e.renderer.camera;
    for (const e2 of this.entities) {
      if (e2.destroyed || !this.tags) continue;
      const firstPerson = p.cameraMode === GameCameraMode.FPS;
      const isSelf = e2 === ent;
      const nameOpt = e2.isPlayer ? (p.showName && !isSelf ? p.name : "") : (e2.showEntityName ? (e2.customName || e2.id) : "");
      this.tags.update(cam, e2, e2, {
        name: nameOpt,
        nameText: nameOpt,
        nameColor: e2.isPlayer ? "#fff" : rgbHex(e2.nameColor, 0),
        hidden: isSelf || firstPerson || e2.meshInvisible || (e2.isPlayer && p.invisible),
        health: e2.showHealthBar,
        hp: e2.hp, maxHp: e2.maxHp,
        height: Math.abs(e2.bounds.y) * 2 + 0.3,
        radius: e2.nameRadius,
      });
    }
    this._renderWidgetsIfChanged();
  }
  _renderWidgetsIfChanged() {
    const n = ((this.e.state.meta && this.e.state.meta.ui) || []).length;
    if (n !== this._widgetCount) { this._widgetCount = n; this._renderWidgets(); }
  }
}

/* ---------------- prop 工厂（mesh* 系列） ---------------- */
function propFor(key, ent, rt) {
  if (key === "color") key = "meshColor";
  if (key === "scale") key = "meshScale";
  if (key === "mesh") {
    return {
      get: () => ent._meshName || "",
      set: (v) => rt._setMesh(ent, v),
      configurable: true, enumerable: true,
    };
  }
  if (key === "meshInvisible") {
    return {
      get: () => !!ent._meshHidden,
      set: (v) => { ent._meshHidden = !!v; if (ent._meshHolder) ent._meshHolder.visible = !v; rt._syncEntityVisibility(ent); },
      configurable: true, enumerable: true,
    };
  }
  if (key === "meshScale") {
    return {
      get: () => ent._meshScaleV || (ent._meshScaleV = new GameVector3(1 / 64, 1 / 64, 1 / 64)),
      set: (v) => { ent._meshScaleV = toVec3(v); rt._applyMeshTransform(ent); },
      configurable: true, enumerable: true,
    };
  }
  if (key === "meshOrientation") {
    return {
      get: () => ent._meshOriQ || (ent._meshOriQ = new GameQuaternion()),
      set: (v) => { ent._meshOriQ = v; rt._applyMeshTransform(ent); },
      configurable: true, enumerable: true,
    };
  }
  if (key === "anchorOffset") {
    // 官方语义是「几何中心相对锚点的偏移」，影响实心盒而非网格摆放，别和 meshOffset 混掉
    return {
      get: () => ent.anchorOffset,
      set: (v) => { const t = toVec3(v); ent.anchorOffset.set(t.x, t.y, t.z); },
      configurable: true, enumerable: true,
    };
  }
  if (key === "meshColor") {
    return {
      get: () => ent._meshColorV || (ent._meshColorV = new GameRGBAColor(1, 1, 1, 1)),
      set: (v) => { ent._meshColorV = rgbaOf(v, ent._meshColorV); rt._applyMeshTransform(ent); },
      configurable: true, enumerable: true,
    };
  }
  if (key === "meshMetalness" || key === "meshEmissive" || key === "meshShininess") {
    const bk = "_mm_" + key;
    return {
      get: () => ent[bk] || 0,
      set: (v) => { ent[bk] = Number(v) || 0; rt._applyMeshTransform(ent); },
      configurable: true, enumerable: true,
    };
  }
  return {
    get: () => ent._meshOffV || (ent._meshOffV = new GameVector3()),
    set: (v) => { ent._meshOffV = toVec3(v); rt._applyMeshTransform(ent); },
    configurable: true, enumerable: true,
  };
}

/* ---------------- 全局错误转发 ---------------- */
export function logGameError(msg) {
  const el = document.getElementById("gameConsole");
  if (el) consoleDiv(el, String(msg), "err");
}
