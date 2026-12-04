// main.js — 编辑器装配：加载资源与世界、指针事件→拾取→工具、键盘、UI、运行模式。
import { BlockAtlas } from "./atlas.js";
import * as THREE from "../vendor/three/three.module.js";
import { VoxelWorld } from "./world.js";
import { VoxelRenderer } from "./renderer.js";
import { sunDirFromPhase } from "./sun.js";
import { History } from "./history.js";
import { TOOLS, readSelection, eraseSelection, pasteVoxels } from "./tools.js";
import { mirror, rotate90, flip } from "./ops.js";
import * as io from "./io.js";
import { buildUI } from "./ui.js";
import { initFeatures, moveSelectedModel, importProject, migratePlayerMeta, placeHeldModel, moveHeldModelTo, rotateHeldModel, dropHeldModel, ensureHeldFromSelection, refreshModelList, refreshScriptFiles, createWorld } from "./features.js";
import * as bootUi from "./boot-ui.js";
import * as auth from "./auth.js";
import { normalizeModelPivot, sanitizeModelGeometry } from "./gapi.js";

const worldId = (location.pathname.match(/\/edit\/([a-zA-Z0-9_-]+)/) || [])[1] || "216d665d3ca92bd1b9a2";

const atlas = new BlockAtlas();
const canvas = document.getElementById("viewport");
const renderer = new VoxelRenderer(canvas, atlas);
let world = new VoxelWorld([64, 64, 64]);

const state = {
  tool: "place",
  currentBlock: 127, // grass
  selection: null,
  clipboard: null,
  terrain: { skyTop: 0x43688f, skyBottom: 0xe4ddd0, fogDensity: 0.006, sunIntensity: 2.4, ambient: 0.22, hemi: 0.65, shadows: true, grid: true, glow: 0.9, dayNight: 0.35, exposure: 1.12, weather: "clear", weatherLevels: { rain: 0, snow: 0, thunder: 0, cloud: 0, wind: 0 }, weatherCycleSeconds: 60 },
  dirty: false,
  meta: { name: "新建世界" },
  scripts: [],
  entities: [],
  assets: { audio: {}, meshes: {}, meshNames: [] },
  models: [],
};
let game = null; // GameRuntime 实例
let gameRuntimeClass = null, gameLogError = null, startingPlay = false;
const meshAssetPending = new Map();
const meshAssetQueue = [];
let meshAssetActive = 0;
const MESH_ASSET_CONCURRENCY = 3;

const history = new History(world, (touched) => {
  for (const k of touched) { const [x, y, z] = k.split(",").map(Number); renderer.markDirty(x, y, z); }
  markDirty(); updateStatus();
});

/* 编辑期方块音效：与官方 ambientSound 配置同名素材（破坏 / 放置），批量操作只响一次 */
const EDIT_SFX = { break: "break_block.mp3", boxBreak: "break_block.mp3" };
let _sfxAt = 0, _sfxEl = null;
function playEditSfx(label) {
  const now = performance.now();
  if (now - _sfxAt < 90) return;
  _sfxAt = now;
  const file = EDIT_SFX[label] || "place_block.mp3";
  try {
    if (!_sfxEl) { _sfxEl = new Audio(); _sfxEl.preload = "auto"; }
    const url = "/data/assets/audio/" + encodeURIComponent(file);
    if (_sfxEl.src !== url) _sfxEl.src = url;
    _sfxEl.volume = 0.45;
    _sfxEl.currentTime = 0;
    _sfxEl.play().catch(() => {});
  } catch {}
}
{
  const origCommit = history.commit.bind(history);
  history.commit = (changes, label) => {
    const n = changes ? changes.length : 0;
    const out = origCommit(changes, label);
    if (n) playEditSfx(label || "edit");
    return out;
  };
}

function markDirty() { state.dirty = true; const el = document.getElementById("saveState"); if (el) el.textContent = "● 未保存"; }
function markSaved() { state.dirty = false; const el = document.getElementById("saveState"); if (el) el.textContent = "已保存"; }

// ---- 工具上下文 ----
const ctx = {
  world, atlas, history, renderer, mode: "build",
  get currentBlock() { return state.currentBlock; },
  pick: null,
  modifiers: { shift: false, ctrl: false, alt: false },
  selection: null,
  onPickBlock(id) { state.currentBlock = id; ui.onBlockPicked(id); },
  setSelection(min, max) { state.selection = { min, max }; renderer.setSelectionBox([min.x, min.y, min.z], [max.x, max.y, max.z]); ctx.selection = state.selection; ui.onSelection(state.selection); },
  previewMove(sel, dx, dy, dz) { const mn = { x: sel.min.x + dx, y: sel.min.y + dy, z: sel.min.z + dz }, mx = { x: sel.max.x + dx, y: sel.max.y + dy, z: sel.max.z + dz }; renderer.setSelectionBox([mn.x, mn.y, mn.z], [mx.x, mx.y, mx.z]); },
  commitMove(sel, dx, dy, dz, cs) {
    const vox = readSelection(world, sel);
    for (const v of vox) cs.remove(v.x, v.y, v.z);
    for (const v of vox) { const x = v.x + dx, y = v.y + dy, z = v.z + dz; if (world.inBounds(x, y, z)) cs.set(x, y, z, v.id, v.rot); }
    history.commit(cs.changes(), "move");
    state.selection = { min: { x: sel.min.x + dx, y: sel.min.y + dy, z: sel.min.z + dz }, max: { x: sel.max.x + dx, y: sel.max.y + dy, z: sel.max.z + dz } };
    ctx.selection = state.selection;
  },
};

/* ==================== 运行模式（玩家出生在地图中心，脚本全量运行） ==================== */
async function enterPlay() {
  if (startingPlay || game?.running) return;
  startingPlay = true;
  try {
  if (!gameRuntimeClass) {
    const runtime = await import("./game.js");
    gameRuntimeClass = runtime.GameRuntime;
    gameLogError = runtime.logGameError;
  }
  if (renderer.fpMode) setFirstPerson(false);
  // 全屏子界面（脚本 / UI / 商城）会盖住运行画面，先收起
  let closedFs = false;
  for (const id of ["scriptScreen", "uiScreen", "storeScreen", "blockScreen"]) {
    const el = document.getElementById(id);
    if (el && el.classList.contains("show")) { el.classList.remove("show"); closedFs = true; }
  }
  if (window.__musicStudio) { try { window.__musicStudio.close(); closedFs = true; } catch { } }
  // 玩家设置、地图尺寸这类浮层同样是 .modal.show，不关掉就会糊在运行画面上
  for (const el of document.querySelectorAll(".modal.show")) { el.classList.remove("show"); closedFs = true; }
  if (closedFs) {
    document.getElementById("libCard").style.display = "block";
    ctx.mode = "build";
    document.querySelectorAll(".mtab").forEach((x) => x.classList.remove("active"));
    document.querySelector('.mtab[data-menu="build"]')?.classList.add("active");
  }
  if (!game) game = new gameRuntimeClass(window.__editor);
  window.__game = game;
  // 运行要用当前内存里的编辑结果：先把场景模型同步回 meta.entities
  state.meta.entities = collectEntities();
  const assets = {
    audio: state.assets.audio || {}, audioBase: state.meta.audioRoot || "/data/assets/audio/",
    audioNames: state.assets.audioNames || [], meshes: { ...(state.assets.meshes || {}) },
    ensureMesh: ensureMeshAsset,
    pictureNames: state.assets.pictureNames || state.meta.pictureNames || [],
    lutNames: state.assets.lutNames || [], partNames: state.assets.partNames || [],
  };
  game.spawnPoint = state.meta.spawnPoint || game.spawnPoint;
  renderer.clearModelBatches(true);
  if (state.terrain.weatherLevels) {
    state.meta.worldSettings = Object.assign({}, state.meta.worldSettings, {
      rainDensity: state.terrain.weatherLevels.rain || 0,
      snowDensity: state.terrain.weatherLevels.snow || 0,
      initialWeather: state.terrain.weather || "clear",
    });
    game.thunderDensity = state.terrain.weatherLevels.thunder || 0;
    game.weatherCycleTicks = (state.terrain.weatherCycleSeconds || 60) * 60;
  }
  game.gameRules = Object.assign({}, game.gameRules, state.meta.gameRules || {});
  await game.start({ scripts: state.scripts || [], assets, player: migratePlayerMeta(state.meta.player) });
  try { window.__musicPlayback?.dispose(); } catch { }
  if (state.meta.music && state.meta.music.bgm) {
    import("./music-synth.js").then((m) => {
      window.__musicPlayback = m.createMusicPlayer(state.meta.music);
      window.__musicPlayback.play();
    }).catch(() => { });
  }
  const hint = document.getElementById("gameHint");
  if (hint) {
    import("./playshell.js").then((m) => { hint.textContent = m.hintText(); });
    hint.classList.add("show"); clearTimeout(hint._t); hint._t = setTimeout(() => hint.classList.remove("show"), 6000);
  }
  // 全局错误 → 游戏控制台（异步报错同样要"报错"）
  if (!game._errFlush) game._errFlush = setInterval(() => {
    while (game.running && window.__errs && window.__errs.length) gameLogError(window.__errs.shift());
  }, 400);
  } catch (err) {
    console.error("进入运行模式失败", err);
    toast("进入运行模式失败：" + (err && err.message || err), true);
  } finally {
    startingPlay = false;
  }
}
function stopPlay() {
  try { window.__musicPlayback?.dispose(); } catch { }
  window.__musicPlayback = null;
  if (!game) return;
  if (game._errFlush) { clearInterval(game._errFlush); game._errFlush = null; }
  game.stop();
  if (game.spawnPoint) state.meta.spawnPoint = game.spawnPoint;
  // 运行期改的东西不落盘（官方口径：运行是预览）；以前这里把运行时默认 gameRules 反写进 meta，
  // 导致「跑一次自动化测试」就把默认值固化进地图存档。
  // 下面两行同样违反该口径，已删：sun.intensity 是**被夜景衰减过**的值（setTerrain 里
  // *(1 - night*0.85)），夜里跑一次再退出就把编辑器的日照强度永久写暗；
  // 而 renderer.getDayNight 全项目根本没有定义，第二行是条永远走 fallback 的死分支。
  applyTerrain();
  // 运行模式会改场景对象的 visible：脚本 destroy() 掉检查点时是"游玩期间隐藏"
  // （外部模型不能真摘走，见 game.js _dispose），meshInvisible 也走同一条路。
  // 退出必须把编辑器自己的可见性重新贴回去，否则作者回到编辑器会发现
  // 5 个检查点凭空消失了。
  for (const m of state.models || []) if (m.object) m.object.visible = !m.hidden;
  renderer.buildModelBatches(state.models);
  document.getElementById("gameHint")?.classList.remove("show");
  document.activeElement && document.activeElement.blur && document.activeElement.blur();
}
window.__play = enterPlay;
window.__stopPlay = stopPlay;
window.__loadZip = (file) => importProject(file); // 测试钩子：导入项目包

/* ==================== 第一人称编辑模式 ==================== */
const FP_HINT = "角色视角：WASD 移动 · 鼠标转身 · Space 上升 / Ctrl 下降 · K 起飞或降落 · 左键用当前工具建造 · Esc 回全局";
function setFirstPerson(on) {
  if (on) {
    const p = ctx.pick;
    const c = renderer.camera.position;
    const spawn = p ? [p.x, p.y + 2, p.z] : [c.x, c.y + 2, c.z];
    renderer.setFirstPerson(true, spawn);
    toast(FP_HINT);
  } else {
    renderer.setFirstPerson(false);
  }
  ui && ui.syncEditSeg && ui.syncEditSeg();
}
function toggleRoleFlight() {
  const fly = !renderer.fpControls.flyMode;
  renderer.fpControls.setFlyMode(fly);
  toast(fly ? "角色视角：已起飞（Space 上升 · Ctrl 下降 · Shift 加速）" : "角色视角：已降落（WASD 行走 · Space 跳跃）");
}
window.__fpToggle = () => setFirstPerson(!renderer.fpMode);
window.__fpOn = setFirstPerson;
window.__fpFly = (on) => { renderer.fpControls.setFlyMode(on); };
document.addEventListener("keydown", (e) => {
  if (game && game.running) return;
  if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
  const k = e.key.toLowerCase();
  if (e.ctrlKey && k === "k") { e.preventDefault(); window.__fpFly && window.__fpFly(!renderer.fpControls.flyMode); toast(renderer.fpControls.flyMode ? "编辑器飞行：开" : "编辑器行走：开"); return; }
  if (renderer.fpMode) {
    if (k === "k") { e.preventDefault(); toggleRoleFlight(); }
    if (k === "escape") setFirstPerson(false);
    return; // FP 模式下其余快捷键由控制组件处理
  }
  if ((e.ctrlKey || e.metaKey) && k === "z") { e.preventDefault(); e.shiftKey ? history.redo() : history.undo(); return; }
  if ((e.ctrlKey || e.metaKey) && k === "y") { e.preventDefault(); history.redo(); return; }
  if ((e.ctrlKey || e.metaKey) && k === "s") { e.preventDefault(); save(); return; }
  if ((e.ctrlKey || e.metaKey) && k === "c") { copySel(); return; }
  if ((e.ctrlKey || e.metaKey) && k === "v") { paste(); return; }
  if ((e.ctrlKey || e.metaKey) && k === "d") { e.preventDefault(); duplicateSel(); return; }
  if (k === "delete" || k === "backspace") { deleteSel(); return; }
  if (k === "escape") { if (dropHeldModel()) { toast("已放下模型"); return; } clearSel(); return; }
  // Shift+F 聚焦选中。F 本身已经被「油漆桶填充」占了，这里不抢它——
  // 改一个用了很久的键位，代价比多按一个 Shift 大。
  if (k === "f" && e.shiftKey) { e.preventDefault(); window.__editor?.frameSelected?.(); return; }
  const toolKeys = { b: "place", e: "break", g: "paint", f: "fill", m: "eyedropper", l: "line", r: "box", x: "boxBreak", t: "extrude", s: "select" };
  if (toolKeys[k] && !e.ctrlKey && !e.metaKey) { ui.setTool(toolKeys[k]); return; }
  // Y：旋转（官方 placeVoxel 的 rot 语义，90° 步进）；手持模型优先
  if (k === "y") {
    if (rotateHeldModel()) { toast("模型旋转 90°"); return; }
    ctx.blockRot = ((ctx.blockRot || 0) + 1) % 4; toast("方块旋转 90° × " + ctx.blockRot); return;
  }
  if (k === "q") history.undo();
  if (k === "o") renderer.setOrtho(!renderer._ortho), ui.syncOrtho();
  if (k === " ") { e.preventDefault(); }
});

function selectionStats() {
  const s = state.selection;
  if (!s) return toast("先框选一段区域", true);
  const counts = new Map(); let solid = 0;
  for (let z = s.min.z; z <= s.max.z; z++) for (let y = s.min.y; y <= s.max.y; y++) for (let x = s.min.x; x <= s.max.x; x++) {
    const id = world.get(x, y, z);
    if (id) { solid++; counts.set(id, (counts.get(id) || 0) + 1); }
  }
  const volume = (s.max.x - s.min.x + 1) * (s.max.y - s.min.y + 1) * (s.max.z - s.min.z + 1);
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([id, n]) => `${atlas.byId(id)?.zh || atlas.byId(id)?.name || id} ${n}`).join("、");
  const msg = `选区 ${volume.toLocaleString()} 格 · 实体 ${solid.toLocaleString()} · 空气 ${(volume - solid).toLocaleString()}${top ? " · " + top : ""}`;
  toast(msg, true, 5000); return msg;
}
function copySel() { if (!state.selection) return; state.clipboard = readSelection(world, state.selection); toast(`已复制 ${state.clipboard.length} 个体素`); }
function paste() { if (!state.clipboard) return; history.commit(pasteVoxels(world, state.clipboard, 0, 0, 0), "paste"); toast("已粘贴"); }
function duplicateSel() { if (!state.selection) return; const v = readSelection(world, state.selection); history.commit(pasteVoxels(world, v, 1, 0, 1), "duplicate"); toast("已复制副本"); }
function deleteSel() { if (!state.selection) return; history.commit(eraseSelection(world, state.selection), "delete"); clearSel(); }
function clearSel() { state.selection = null; ctx.selection = null; renderer.setSelectionBox(null); ui.onSelection(null); }
function updateStatus() { const el = document.getElementById("blockCount"); if (el) el.textContent = world.size().toLocaleString(); }
// 拾取坐标读数（工具悬停 / FP 中心拾取共用）
function updateCoords(pick) {
  const el = document.getElementById("coords"); if (!el) return;
  el.textContent = pick ? (pick.ground ? `X ${pick.x}  Z ${pick.z}` : `X ${pick.x}  Y ${pick.y}  Z ${pick.z}`) : "—";
}

/* ---- 保存 / 加载 ---- */
// 官方只有一张实体表：场景模型与玩法实体统一按 entitiesTree 扁平 schema 写出
function collectEntities() {
  const placed = (state.models || []).filter((m) => m.object);
  const out = placed.map((m) => {
    const o = m.object, q = o.quaternion, s = o.scale;
    m.pos = [o.position.x, o.position.y, o.position.z];
    return {
      id: m.id, name: m.name, parentId: m.parentId || "ROOT_ID",
      tags: m.tags || [], mesh: m.meshName || null, meshId: m.meshId ?? null,
      position: m.pos, orientation: [q.x, q.y, q.z, q.w], scale: [s.x, s.y, s.z],
      bounds: m.bounds || [0, 0, 0],
      collision: !!m.collision, fixed: !!m.fixed, gravity: !!m.gravity,
      mass: m.mass ?? 1, friction: m.friction ?? 1, restitution: m.restitution ?? 0,
      emissive: m.emissive ?? 0, metalness: m.metalness ?? 0, shininess: m.shininess ?? 0,
      tint: m.tint || [255, 255, 255, 255], damage: m.damage || null,
      particle: m.particle || null, sound: m.sound || null, defaultMotionId: m.defaultMotionId || "",
      meshInvisible: m.hidden === true,
      anchorOffset: m.anchorOffset ? [m.anchorOffset.x, m.anchorOffset.y, m.anchorOffset.z] : null,
    };
  });
  // 带 mesh 的实体正常会变成上面的场景模型；但只要资产没取到（未授权、404、解析失败）
  // 它就落不进 state.models。按"!d.mesh"过滤会让这批实体在保存时被静默清零——
  // 素材读不到不该变成地图数据丢失。所以改成"没被任何已放置模型代表"就原样留回来。
  const covered = new Set();
  for (const m of placed) {
    if (m.name) covered.add("n:" + m.name);
    if (m.id) covered.add("i:" + m.id);
  }
  const has = (d) => (d.name && covered.has("n:" + d.name)) || (d.id && covered.has("i:" + d.id));
  return out.concat((state.entities || []).filter((d) => !has(d)));
}
async function save() {
  const entities = collectEntities();
  const payload = world.toPayload({ ...state.meta, terrain: state.terrain, scripts: state.scripts, entities, models: [], meshNames: state.assets && state.assets.meshNames });
  const res = await io.apiSaveWorld(worldId, payload);
  if (res.ok) { markSaved(); toast("已保存"); captureCover();
    // 脚本标签页的脏点以"世界保存成功"为准清掉
    if (window.__editor && typeof window.__editor.__scriptSaved === "function") window.__editor.__scriptSaved();
  } else toast("保存失败: " + (res.error || ""));
}
// 工作台要的封面：保存成功后抓一张视口缩略图存进该项目资产目录
let _coverAt = 0;
function captureCover() {
  if (!worldId || /^boot/.test(String(worldId))) return;
  const now = performance.now();
  if (now - _coverAt < 20000) return;
  _coverAt = now;
  try {
    // 不再抓编辑器视口：那出来的是"作者此刻看到的半张图 + 黑底"。
    // coverShot 会自己找一台相机把内容包围盒框满、把昼夜拨回白天打一把主光。
    const c = renderer.coverShot(640, 360);
    if (!c) return;
    c.toBlob((b) => {
      if (!b) return;
      fetch(`/api/world/${encodeURIComponent(worldId)}/asset?path=${encodeURIComponent("cover.png")}`, { method: "POST", body: b }).catch(() => {});
    }, "image/png");
  } catch {}
}
// 从 meta.entities（官方 entitiesTree 扁平化）重建场景模型；无 mesh 的纯玩法实体留在 state.entities
let _restoreChain = Promise.resolve();
function restoreSceneModels(meta) {
  _restoreChain = _restoreChain.then(() => applySceneModels(meta)).catch((err) => console.warn("[models] 恢复失败", err));
  // 导入方要在摆完之后才报得出"几个实体没拿到网格"——网格是异步 ensure 的，
  // 不等这一步，toast 只能拿实体数瞎猜（赤碧城 19 个文件撑 34 个实体，就被说成全部缺失）。
  window.__editor && (window.__editor.modelsReady = _restoreChain);
  return _restoreChain;
}
async function applySceneModels(meta) {
  const ents = (meta && meta.entities) || [];
  const legacy = (meta && meta.models) || [];
  const withMesh = ents.filter((d) => d.mesh);
  const { addPlacedModel, addEntityMarker, suspendModelList, refreshModelList } = await import("./features.js");
  if (renderer._modelStreamCleanup) renderer._modelStreamCleanup();
  suspendModelList(true);
  for (const m of state.models || []) { if (m.object && m.object.parent) m.object.parent.remove(m.object); }
  state.models = [];
  state.selectedModel = null;
  const placed = new Set(), byMesh = new Map();
  for (const d of withMesh) {
    if (!byMesh.has(d.mesh)) byMesh.set(d.mesh, []);
    byMesh.get(d.mesh).push(d);
  }
  const queue = [...byMesh.keys()];
  let cursor = 0, noAsset = 0;
  const worker = async () => {
    while (cursor < queue.length) {
      const base = queue[cursor++];
      let asset = state.assets.meshes[base];
      if (!asset || !asset.object) asset = await ensureMeshAsset(base).catch(() => null);
      if (!asset || !asset.object) { noAsset += byMesh.get(base).length; continue; }
      for (const d of byMesh.get(base)) {
        addPlacedModel({
          id: d.id, name: d.name, meshName: d.mesh, meshId: d.meshId, parentId: d.parentId,
          pos: d.position, orientation: d.orientation, scaleVec: d.scale, scale: Array.isArray(d.scale) ? d.scale[0] : d.scale,
          bounds: d.bounds, tags: d.tags, collision: d.collision, fixed: d.fixed, gravity: d.gravity,
          mass: d.mass, friction: d.friction, restitution: d.restitution, emissive: d.emissive,
          metalness: d.metalness, shininess: d.shininess, tint: d.tint, damage: d.damage,
          particle: d.particle, sound: d.sound, defaultMotionId: d.defaultMotionId, meshInvisible: d.meshInvisible, anchorOffset: d.anchorOffset, source: asset.object,
        });
        placed.add(d);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(4, Math.min(8, navigator.hardwareConcurrency || 4)), queue.length) }, worker));
  for (const d of legacy) {
    const a = await ensureMeshAsset(d.meshName).catch(() => null);
    if (!a || !a.object) { noAsset++; continue; }
    addPlacedModel({ name: d.name, meshName: d.meshName, pos: d.pos, scale: d.scale, rotY: d.rotY || 0, source: a.object });
  }
  state.entities = ents.filter((d) => !placed.has(d));
  for (const d of state.entities) {
    addEntityMarker({ id: d.id, tags: d.tags || [], pos: d.pos || d.position || [4, 4, 4],
      bounds: d.bounds || [1.5, 1.5, 1.5], collides: d.collides ?? d.collision, phys: d.phys, mesh: d.mesh });
  }
  if (noAsset) {
    const why = state.meta && state.meta.assetRoot ? "对应的 .gltf 不在这个目录里" : "这张图没有记录素材目录（导入时没带模型字节）";
    toast(`${noAsset} 个实体引用的模型加载不出来（${why}）`, true, 6000);
    console.warn(`[models] ${noAsset} 个实体的模型没加载：${why}`);
  } else if (!ents.length && (state.assets.meshNames || []).length) {
    toast(`${state.assets.meshNames.length} 个模型资产已加载；源工程没有静态实体摆放，模型由脚本在运行时生成`, true, 8000);
  }
  renderer._modelStreamCleanup = null;
  suspendModelList(false);
  sanitizeModelGeometry(renderer.scene);
  renderer.buildModelBatches(state.models);
  refreshModelList();
  ui && ui.refreshTree && ui.refreshTree();
}
// 从世界 meta 声明的资产目录加载模型（如赛车模板的 models/*.gltf、VOXA 导出的 .glb），注册进 state.assets.meshes
let _seedAssetsLoaded = false;
async function loadSeedAssets(meta) {
  state.assets = state.assets || { audio: {}, meshes: {}, meshNames: [] };
  state.assets.audioNames = meta?.audioNames || state.assets.audioNames || [];
  state.assets.lutNames = meta?.lutNames || state.assets.lutNames || [];
  state.assets.partNames = meta?.partNames || state.assets.partNames || [];
  state.assets.pictureNames = meta?.pictureNames || state.assets.pictureNames || [];
  const names = meta && meta.meshNames;
  if (!names || !names.length) return;
  state.assets.meshNames = names;
  const root = meta && meta.assetRoot;
  if (!root) {
    console.warn("[assets] 这张图声明了 " + names.length + " 个网格，但没记录资产目录（包里没有网格文件），跳过拉取");
    return;
  }
  // 大包的模型只登记名字，点开时再解析。一次并发解析上千个 glTF 会把主线程和内存压垮。
  for (const name of names) if (!state.assets.meshes[name] || !state.assets.meshes[name].object) state.assets.meshes[name] = { lazy: true, scale: 1 };
}

/** 按需加载单个模型（.gltf/.glb/.vox/.vb），并归一到「XZ 居中、底面为原点」。
 *  同一模型被几十个实体引用时只解析一次，且全图同时最多解析 3 个，避免进游玩瞬间几十个 glTF 一起阻塞主线程。 */
function ensureMeshAsset(base) {
  const hit = state.assets && state.assets.meshes && state.assets.meshes[base];
  if (hit && hit.object) return Promise.resolve(hit);
  const root = state.meta && state.meta.assetRoot;
  if (!root) return Promise.resolve(null);
  if (meshAssetPending.has(base)) return meshAssetPending.get(base);
  const p = new Promise((resolve) => {
    meshAssetQueue.push({ base, root, resolve });
    pumpMeshAssetQueue();
  });
  meshAssetPending.set(base, p);
  return p;
}
function pumpMeshAssetQueue() {
  while (meshAssetActive < MESH_ASSET_CONCURRENCY && meshAssetQueue.length) {
    const job = meshAssetQueue.shift();
    meshAssetActive++;
    loadMeshAsset(job.base, job.root)
      .catch(() => null)
      .then((asset) => {
        meshAssetActive--;
        meshAssetPending.delete(job.base);
        job.resolve(asset);
        pumpMeshAssetQueue();
      });
  }
}
async function loadMeshAsset(base, root) {
  const set = (object) => { state.assets.meshes[base] = { object, scale: 1 }; return state.assets.meshes[base]; };
  await new Promise((resolve) => setTimeout(resolve, 0));
  const { GLTFLoader } = await import("../vendor/three/GLTFLoader.js");
  let meta = null;
  const loadMeta = async () => {
    if (meta) return meta;
    try { const r = await fetch(root + encodeURIComponent(base) + ".json"); meta = r.ok ? await r.json() : {}; }
    catch { meta = {}; }
    return meta;
  };
  for (const ext of [".gltf", ".glb"]) {
    try {
      const r = await fetch(root + encodeURIComponent(base) + ext);
      if (!r.ok) continue;
      const buf = await r.arrayBuffer();
      const gltf = await new Promise((res, rej) => new GLTFLoader().parse(buf, "", res, rej));
      sanitizeModelGeometry(gltf.scene);
      return set(normalizeModelPivot(gltf.scene));
    } catch { }
  }
  try {
    const r = await fetch(root + encodeURIComponent(base) + ".bin");
    if (r.ok) {
      const { buildBoxModel } = await import("./box-model.js");
      const object = buildBoxModel(new Uint8Array(await r.arrayBuffer()));
      sanitizeModelGeometry(object);
      const info = await loadMeta();
      return set(normalizeModelPivot(object, { bounds: info.bounds, renderBoxOffset: info.renderBoxOffset }));
    }
  } catch { }
  const { voxListToModel } = await import("./features.js");
  try {
    const r = await fetch(root + encodeURIComponent(base) + ".vox");
    if (r.ok) {
      const { decodeVox } = await import("./world.js");
      return set(voxListToModel(decodeVox(new Uint8Array(await r.arrayBuffer())), atlas));
    }
  } catch { }
  try {
    const r = await fetch(root + encodeURIComponent(base) + ".vb");
    if (!r.ok) return null;
    const { vbToVoxList } = await import("./vb.js");
    const list = vbToVoxList(JSON.parse(new TextDecoder().decode(await r.arrayBuffer())), atlas.list());
    if (!list || !list.voxels.length) return null;
    return set(voxListToModel(list.voxels, atlas));
  } catch { return null; }
}

async function recoverOfficialEntities(meta) {
  if (!meta || (meta.entities && meta.entities.length) || !meta.officialVersionControl) return false;
  try {
    // 官方实体链通常要取两次静态块；冷缓存下 6 秒会截断，启动宁等多一点也不能缺实体。
    const signal = typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined;
    const got = await io.fetchOfficialEntities({ versionControl: meta.officialVersionControl, entitiesTree: meta.officialEntitiesTree }, meta.branchKey || "", { signal });
    if (!got || !got.entities.length) return false;
    meta.entities = got.entities;
    meta.groups = got.groups || [];
    state.entities = got.entities;
    markDirty();
    return true;
  } catch (err) {
    console.warn("[entities] 自动补回官方实体失败", err);
    return false;
  }
}
async function loadWorld(id) {
  const w = await io.apiLoadWorldFast(id);
  if (!w) { toast("世界不存在，使用空世界"); return; }
  state.meta = w.meta || { name: "世界" };
  if (state.meta.terrain) Object.assign(state.terrain, state.meta.terrain);
  if (state.meta.scripts && state.meta.scripts.length) state.scripts = state.meta.scripts;
  if (state.meta.entities) state.entities = state.meta.entities;
  await recoverOfficialEntities(state.meta);
  if (!_seedAssetsLoaded) { _seedAssetsLoaded = true; await loadSeedAssets(state.meta); }
  replaceWorld(w);
  ui.setWorldName(state.meta.name);
  markSaved();
}
function replaceWorld(w) {
  world = w; ctx.world = w; history.world = w; history.clear();
  w.meta = state.meta;
  state.selection = null; ctx.selection = null;
  renderer.setSelectionBox(null); renderer.setHighlight(null); renderer.setGhost(null);
  if (game) game.stop();
  // 换世界必须把上一张图的场景模型/实体标记从场景图里摘掉。createWorld 只把
  // state.models 置空，Object3D 还挂在 renderer.models 上，于是新建世界后旧赛车图
  // 的 199 个检查点、车、灯柱全都留在画面里（实测：新地形直接浮在旧赛道上面）。
  // 只 remove 不 dispose：这些几何体在 state.assets.meshes 里被跨放置共享。
  renderer.clearModelBatches(true);
  while (renderer.models.children.length) renderer.models.remove(renderer.models.children[0]);
  renderer.setWorld(w, state.meta.player && state.meta.player.initialPosition);
  renderer.fpControls.setWorld(world);
  applyTerrain();
  updateStatus();
  ui && ui.setWorldName && ui.setWorldName(state.meta.name);
  window.__editor && (window.__editor.world = w);
  ui && ui.refreshTree && ui.refreshTree();
  restoreSceneModels(state.meta);   // 标记框也由它一并负责，见 applySceneModels 末尾
}
window.__replaceWorld = replaceWorld;

function applyTerrain() {
  const t = state.terrain;
  renderer.setTerrain({
    skyTop: t.skyTop, skyBottom: t.skyBottom, fogDensity: t.fogDensity,
    sunIntensity: t.sunIntensity, ambient: t.ambient, hemi: t.hemi,
    shadows: t.shadows, grid: t.grid, glow: t.glow, exposure: t.exposure,
    sunDir: sunDirFromPhase(0.25),
  });
  renderer.setClearEditor();
}

let toastTimer;
function toast(msg) { const el = document.getElementById("toast"); if (!el) return; el.textContent = msg; el.classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("show"), 2600); }
ctx.notify = toast;

/* ---- 启动 ---- */
async function boot() {
  const bootParams = new URLSearchParams(location.search);
  const directPlay = bootParams.get("play") === "1";
  try { localStorage.setItem("dao3_last_world", worldId); } catch {}
  bootUi.adoptOld();
  // 运行时的角色外观与昵称取自社区账号；没登录就是默认人偶 + "玩家"。
  const meReady = auth.mountAuth().then((u) => { window.__me = u || null; return window.__me; }).catch(() => { window.__me = null; return null; });
  bootUi.stage(6, "正在装载方块图集…");
  await atlas.load("/data");
  for (const m of [renderer.opaqueMat, renderer.transparentMat, renderer.waterMat, renderer.glowMat, renderer.barrierMat]) { m.map = atlas.texture; m.needsUpdate = true; }
  // 接缝线/序列帧动画按图集瓦片边界计算
  renderer.setAtlasParams(atlas);
  state.currentBlock = atlas.get("grass")?.id || 127;
  bootUi.stage(24, "正在读取世界存档…");
  const seed = await io.apiLoadWorldFast(worldId, (progress) => {
    bootUi.stage(24 + progress * 22, `正在解码体素 ${Math.round(progress * 100)}%`);
  });
  if (seed) { world = seed; ctx.world = world; history.world = world; state.meta = seed.meta || state.meta; if (state.meta.terrain) Object.assign(state.terrain, state.meta.terrain); if (state.meta.scripts && state.meta.scripts.length) state.scripts = state.meta.scripts; if (state.meta.entities) state.entities = state.meta.entities; if (!_seedAssetsLoaded) { _seedAssetsLoaded = true; await loadSeedAssets(state.meta); } }
  bootUi.stage(46, "正在生成首屏区块…");
  renderer.setWorld(world, state.meta.player && state.meta.player.initialPosition);
  applyTerrain();
  bootUi.title(state.meta.name || worldId);
  if (!directPlay && world.size() > 2000 && Math.max(world.shape[0], world.shape[2]) > 256) {
    await renderer.waitForVisibleChunks((progress) => {
      bootUi.stage(46 + progress * 16, `正在生成可见区块 ${Math.round(progress * 100)}%`);
    });
  } else bootUi.stage(50, "正在搭建工作区…");
  // 工具指针调度（非 FP + FP 模式统一通过指针事件驱动 TOOLS；模型模式下拖放/放置模型）
  const viewport = document.getElementById("viewport");
  if (viewport) {
    let fpDown = false;
    // 事件坐标 → NDC（renderer.pick 期望 NDC，之前直接传像素 offsetX 是错的）
    const ndcFromEvent = (e) => {
      const r = viewport.getBoundingClientRect();
      return { x: ((e.clientX - r.left) / r.width) * 2 - 1, y: -((e.clientY - r.top) / r.height) * 2 + 1 };
    };
    // 射线求交场景里的模型（state.models 项），返回 { m, dist }；手持预览（ghost）不参与拾取
    const _boxPt = new THREE.Vector3();
    const modelBox = (m) => {
      const v = m.object.matrixWorld ? m.object.matrixWorld.version : 0;
      if (!m._pickBox || m._pickBoxV !== v) {
        m.object.updateWorldMatrix(true, true);
        m._pickBox = new THREE.Box3().setFromObject(m.object);
        m._pickBoxV = v;
      }
      return m._pickBox;
    };
    const pickModel = (e) => {
      const r = renderer;
      r.raycaster.setFromCamera(ndcFromEvent(e), r.activeCam || r.camera);
      const hits = r.raycaster.intersectObjects(r.models.children, true);
      for (const h of hits) {
        if (h.object.isInstancedMesh) {
          const slot = h.object.userData.slots?.[h.instanceId];
          if (slot?.model && !slot.model._destroyed) return { m: slot.model, dist: h.distance };
        }
        let o = h.object;
        while (o.parent && o.parent !== r.models) o = o.parent;
        if (!o || o.userData?.ghost) continue;
        const m = (state.models || []).find((x) => x.object === o);
        if (m) return { m, dist: h.distance };
      }
      // 网格射不中（单面材质朝后、被裁掉、或已隐藏）时退化到包围盒，保证任何模型都点得到、都设得了
      let best = null;
      for (const m of state.models || []) {
        if (!m.object || m.object.userData?.ghost) continue;
        const box = modelBox(m);
        if (!box || !isFinite(box.min.x)) continue;
        if (!r.raycaster.ray.intersectBox(box, _boxPt)) continue;
        const d = _boxPt.distanceTo(r.raycaster.ray.origin);
        if (!best || d < best.dist) best = { m, dist: d, viaBox: true };
      }
      return best;
    };
    const groundHit = (e, planeY) => {
      const r = renderer;
      r.raycaster.setFromCamera(ndcFromEvent(e), r.activeCam || r.camera);
      const pt = new THREE.Vector3();
      const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -planeY);
      return r.raycaster.ray.intersectPlane(plane, pt) ? pt : null;
    };
    let drag = null; // { m, startPos, startHit, planeY }
    // 点中模型 → 选中并弹出独立的「实体属性」卡（不切页签、不改当前模式，任何模式都能设）
    const selectModel = (m) => {
      if (!m) return false;
      state.selectedModel = m;
      state.propsHidden = false;
      refreshModelList();
      ui && ui.refreshTree && ui.refreshTree();
      renderer.setHighlight(null);
      toast(`已选中「${m.name || m.meshName}」· 可设置碰撞 / 推动 / 显示`);
      return true;
    };
    const toolDispatch = (e, fn) => {
      if (game && game.running) return; // 运行模式下鼠标属于游戏（ACTION0/1），不触发建造工具
      // 按住平移手柄的这一段指针事件归手柄，不再走工具与拾取：
      // 否则拖一次箭头会同时放下一排方块，一次操作改两个地方，最难查。
      if (window.__editor?.gizmo?.handlePointer(e, fn)) return;
      // 按下与松开看 button，拖动看 buttons。Chrome 在 pointermove 上把 e.button 报成 -1
      // （哪怕左键正按着），所以原来这句 `if (e.button !== 0) return;` 让所有工具的 onMove
      // 静默失效：盒/线/平整一次都建不出来、拖拆一格都拆不掉，而 pointerup 的 button 是 0
      // 能正常到达，于是表现成"按下、拖动、松手，画面什么都没发生"。
      if (fn === "onMove" ? !(e.buttons & 1) : e.button !== 0) return;
      ctx.shift = e.shiftKey;
      if (renderer.fpMode) {
        if (fn === "onDown") fpDown = true;
        if (fn === "onUp") fpDown = false;
        ctx.pick = renderer.pick(0, 0);
      } else if (ctx.mode === "model") {
        // 模型模式：点已有模型 = 选中并拖动；点地形 = 摆放手持模型（与放方块一致）
        if (fn === "onDown") {
          const picked = pickModel(e);
          if (picked && !picked.viaBox) {
            const m = picked.m;
            selectModel(m);
            const planeY = m.object.position.y;
            const hit = groundHit(e, planeY);
            drag = { m, startPos: m.object.position.clone(), startHit: hit || m.object.position.clone(), planeY };
          } else {
            ctx.pick = renderer.pick(ndcFromEvent(e).x, ndcFromEvent(e).y);
            ensureHeldFromSelection();
            moveHeldModelTo(ctx.pick);
            if (placeHeldModel()) { markDirty(); toast("已摆放模型"); }
          }
        } else if (fn === "onMove") {
          if (drag) {
            const hit = groundHit(e, drag.planeY);
            if (hit) {
              const dx = hit.x - drag.startHit.x, dy = hit.y - drag.startHit.y, dz = hit.z - drag.startHit.z;
              drag.m.object.position.set(drag.startPos.x + dx, drag.startPos.y + dy, drag.startPos.z + dz);
              const by = drag.m.entityBounds ? drag.m.entityBounds[1] : 0;
              drag.m.pos = [drag.startPos.x + dx - 0.5, drag.startPos.y + dy - by, drag.startPos.z + dz - 0.5];
            }
          } else {
            ctx.pick = renderer.pick(ndcFromEvent(e).x, ndcFromEvent(e).y);
            ensureHeldFromSelection();
            moveHeldModelTo(ctx.pick);
          }
        } else if (fn === "onUp" && drag) {
          drag = null;
          markDirty();
        }
        return;
      } else {
        ctx.pick = renderer.pick(ndcFromEvent(e).x, ndcFromEvent(e).y);
        // 搭建模式下点到「比方块更靠前」的模型 → 视为选中该模型并弹出属性面板。
        // 这里要留半个方块的余量：赛道围栏这类网格就是紧贴着墙装的，实测它比方块面
        // 只靠前 0.3 格——按严格比较的话每一次点击都被判给围栏，症状是"拆不掉方块"，
        // 而用户看到的是同一个屏幕上的同一格。差得明显（车挡在墙前）才归模型。
        if (fn === "onDown") {
          const picked = pickModel(e);
          if (picked && (!ctx.pick || ctx.pick.ground || picked.dist < ctx.pick.dist - 0.6)) {
            selectModel(picked.m);
            return;
          }
        }
      }
      updateCoords(ctx.pick);
      const t = TOOLS[state.tool];
      if (!t || !t[fn]) return;
      if (renderer.fpMode) {
        if (fn === "onMove" && !fpDown) return;
        if (fn === "onUp" && !fpDown) return;
      }
      t[fn](ctx);
    };
    viewport.addEventListener("pointerdown", (e) => toolDispatch(e, "onDown"));
    viewport.addEventListener("pointermove", (e) => toolDispatch(e, "onMove"));
    viewport.addEventListener("pointerup", (e) => toolDispatch(e, "onUp"));
    viewport.addEventListener("contextmenu", (e) => e.preventDefault());
  }
  ui = buildUI({ state, atlas, world, renderer, history, ctx, save, loadWorld, toast, applyTerrain, clearSel, copySel, paste, deleteSel, markDirty, updateStatus, enterPlay, stopPlay, setFirstPerson, importProject });
  bootUi.stage(74, "正在接线编辑器…");
  // selOps 单独一组：命令面板要能调到剪贴板这几个动作。它们原本只有键盘快捷键，
  // 而快捷键藏在按钮之外的动作，正是面板最容易漏掉的一类（漏了就等于"面板不全"）。
  window.__editor = { state, atlas, world, renderer, history, ctx, ui, applyTerrain, updateStatus, toast, markDirty, save, worldId, enterPlay, stopPlay, collectEntities, refreshScriptFiles, refreshModelList, ensureMeshAsset, selOps: { copySel, paste, duplicateSel, deleteSel, clearSel, statsSel: selectionStats } };
  // 协作要改 history.commit、读 state.scripts，所以必须等 __editor 赋完再挂：
  // 挂早一行就是 mountCollab(undefined)，异常被 catch 咽掉，按钮点了没反应。
  import("./collab.js").then(({ mountCollab }) => {
    const collab = mountCollab(window.__editor);
    window.__editor.collab = collab;
  }).catch((err) => console.warn("协作模块加载失败:", err));
  // 代码包面板按 CID 取回并建模一个网格后要重摆场景：引用它的实体得从标记框换成真模型。
  // 没有这个钩子，"取回"就只改了磁盘上的字节，画面上什么都不会变。
  window.__editor.replaceSceneModels = () => applySceneModels(state.meta);
  initFeatures(window.__editor);
  applyTerrain();
  import("./update-ui.js").then((m) => m.initUpdateUi()).catch(() => {});
  bootUi.stage(82, "正在准备模型队列…");
  // 第一人称中心拾取预览（幽灵方块跟随屏幕中心）
  ui.setFPRenderer && ui.setFPRenderer(null);
  const uiRender = renderer.onRender;
  let perfOn = false, perfFrames = 0, perfLast = performance.now();
  const perfBtn = document.getElementById("sbPerf"), perfStat = document.getElementById("perfStat");
  if (perfBtn && perfStat) {
    perfBtn.onclick = () => {
      perfOn = !perfOn; perfBtn.classList.toggle("active", perfOn); perfStat.hidden = !perfOn;
      if (!perfOn) perfStat.textContent = "";
    };
  }
  renderer.onRender = (d) => {
    if (uiRender) uiRender(d);
    if (perfOn && perfStat) {
      perfFrames++;
      const now = performance.now();
      if (now - perfLast >= 500) {
        const fps = Math.round(perfFrames * 1000 / (now - perfLast));
        const info = renderer.renderer.info.render;
        perfStat.textContent = `${fps} FPS · ${info.calls} calls · ${(info.triangles / 1000).toFixed(0)}k △ · ${renderer.chunkMeshes.size} 区块 · ${state.models.length} 模型`;
        perfFrames = 0; perfLast = now;
      }
    }
    if (renderer.fpMode && !(game && game.running)) {
      ctx.pick = renderer.pick(0, 0);
      updateCoords(ctx.pick);
      const p = ctx.pick;
      if (p && state.tool === "place") renderer.setGhost(p.ax, p.ay, p.az, 0xf0bd5e);
      else { renderer.setGhost(null); }
    }
  };
  // 首帧会编译 WebGL 着色器；先让遮罩退出，再异步启动，避免把 UI 一起冻住。
  // 启动参数：工作台用 /edit/<新id>?new=1&mode=&X=&Y=&Z=&T=&name= 建图，?play=1 直接进运行模式
  const q = bootParams;
  // 从社区详情页进来时带上 pub/title/author，游玩外壳与菜单要知道自己在玩谁的哪张图
  if (q.get("pub")) window.__playMeta = { pubId: q.get("pub"), title: q.get("title") || "", author: q.get("author") || "", from: q.get("from") || "" };
  if (q.get("new") === "1") {
    const num = (k, d, a, b) => Math.max(a, Math.min(b, Number(q.get(k)) || d));
    createWorld(q.get("mode") || "flat", num("X", 100, 8, 256), num("Y", 32, 8, 128), num("Z", 100, 8, 256), num("T", 5, 1, 64), (q.get("name") || "").trim() || null);
    updateStatus();
    save();
  } else if (seed && seed.map.size > 2000) {
    updateStatus();
  } else {
    if (window.__openSizeModal) window.__openSizeModal(); // 进入即选择大小并生成
    updateStatus();
  }
  let renderStarted = false;
  const startRenderer = () => { if (renderStarted) return; renderStarted = true; renderer.start(); };
  bootUi.stage(88, "正在准备界面…");
  requestAnimationFrame(() => {
    bootUi.done();
    const sceneReady = restoreSceneModels(state.meta).then(() => applyTerrain());
    let playReady = sceneReady;
    const needOfficialEntities = !(state.meta.entities && state.meta.entities.length) && state.meta.officialVersionControl;
    if (needOfficialEntities) {
      const recovered = recoverOfficialEntities(state.meta).then(async (got) => {
        if (!got) return false;
        await restoreSceneModels(state.meta);
        applyTerrain();
        ui && ui.refreshTree && ui.refreshTree();
        updateStatus();
        toast(`已从官方补齐 ${state.meta.entities.length} 个实体`);
        return true;
      }).catch(() => false);
      if (directPlay) playReady = recovered;
    }
    if (q.get("play") === "1") {
      // 昵称和皮肤最多等 2.5 秒；场景模型必须等齐，否则运行时会边加载边生成实体。
      Promise.race([meReady, new Promise((r) => setTimeout(r, 2500))])
        .then(() => playReady)
        .then(() => setTimeout(() => { if (!game || !game.running) enterPlay(); }, 0));
    }
    setTimeout(() => renderer.prepareFirstFrame().then(startRenderer).catch(startRenderer), 0);
    setTimeout(startRenderer, 1500);
  });
  if (q.get("export") === "1") {
    io.exportProjectZip({ world, state, name: state.meta.name || worldId, download: true })
      .then(() => toast("已导出项目包"))
      .catch((err) => toast("导出失败: " + (err && err.message || err)));
  }
  // 自动保存（禁用标记供测试/演示标签页使用，避免覆盖磁盘上的种子世界）。
  // 只看 window 不够：测试中途 page.goto/reload 会把全局变量冲掉，而 30 秒的存档周期
  // 不会——于是"跑一次 e2e 就把出厂默认地图换成测试地形"。sessionStorage 活过刷新、
  // 随标签页关闭而消失，正好是这个开关该有的生命周期。
  const noAutosave = () => window.__noAutosave || sessionStorage.getItem("dao3_no_autosave") === "1";
  setInterval(() => { if (state.dirty && !noAutosave() && !(game && game.running)) { save(); document.getElementById("saveState").textContent = "自动保存 " + new Date().toLocaleTimeString(); } }, 30000);
  // 顶部 ▶ 运行按钮
  document.getElementById("btnPublish").onclick = () => { if (game && game.running) { stopPlay(); toast("已返回编辑器"); } else { markDirty(); enterPlay(); } };
}
let ui;
boot();