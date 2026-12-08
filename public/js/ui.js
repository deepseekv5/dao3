// ui.js — 构建并接线官方同款 UI：顶部菜单、左上浮动方块库、中央浮动工具条、右侧导览+属性。
import { mirror, rotate90, flip } from "./ops.js";
import * as io from "./io.js";
import { moveSelectedModel, refreshModelList } from "./features.js";
import { sunDirFromPhase } from "./sun.js";

// 内联 SVG 图标集（不用 emoji，保证任意平台呈现一致）
const I = window.__icons = {
  all: '<svg viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="6.5" y="6.5" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>',
  nature: '<svg viewBox="0 0 24 24"><path d="M12 3c3.2 3.6 5 6.6 5 9.5a5 5 0 0 1-10 0c0-2.9 1.8-5.9 5-9.5z" fill="currentColor" opacity=".85"/><path d="M12 13v8M7 21h10" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  structure: '<svg viewBox="0 0 24 24"><path d="M4 20V10l8-6 8 6v10h-6v-6h-4v6H4z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
  light: '<svg viewBox="0 0 24 24"><circle cx="12" cy="14" r="4.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M12 2.5v3M12 22.5v-1.6M2.5 14H5M19 14h2.5M5.4 5.4l1.8 1.8M16.8 16.8l1.8 1.8M18.6 5.4l-1.8 1.8M7.2 16.8l-1.8 1.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  color: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3.5 12h17" stroke="currentColor" stroke-width="1.6" opacity=".55"/></svg>',
  element: '<svg viewBox="0 0 24 24"><path d="M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9L12 3z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M12 10.2l7.2-1v-1.5L12 8.7 4.8 7.7v1.5L12 10.2zm0 3.6l7.2-1v-1.5L12 12.3l-7.2-1v1.5l7.2 1zm0 3.6l7.2-1v-1.5L12 15.9l-7.2-1v1.5l7.2 1z" fill="currentColor"/></svg>',
  letter: '<svg viewBox="0 0 24 24"><text x="5" y="18" font-size="15" font-weight="700" fill="currentColor" font-family="Arial">A</text></svg>',
  number: '<svg viewBox="0 0 24 24"><text x="3.5" y="18" font-size="15" font-weight="700" fill="currentColor" font-family="Arial">1·2</text></svg>',
  symbol: '<svg viewBox="0 0 24 24"><text x="3" y="18" font-size="16" font-weight="700" fill="currentColor" font-family="Arial">+−</text></svg>',
  food: '<svg viewBox="0 0 24 24"><path d="M7 3v6a2.5 2.5 0 0 1-5 0V3M4.5 9v12M16 3c0 3 1.6 4.5 2 5.5V21M12 3v18M15 21H9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  recent: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M12 7.5V12l3 2.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  history: '<svg viewBox="0 0 24 24"><path d="M3.6 11.2a8.4 8.4 0 1 1 2.1 6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M3.4 5.4v5.6h5.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><path d="M12 8.2V12l3 1.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M15.2 15.2L20 20" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  settings: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M12 3.5l1 2.2 2.4-.5 1 2.1 2.3.8-.3 2.4 1.8 1.6-1.8 1.6.3 2.4-2.3.8-1 2.1-2.4-.5-1 2.2-1-2.2-2.4.5-1-2.1-2.3-.8.3-2.4L3.8 12l1.8-1.6-.3-2.4 2.3-.8 1-2.1 2.4.5 1-2.2z" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
  home: '<svg viewBox="0 0 24 24"><path d="M4 10.5V20h5.5v-5.5h5V20H20v-9.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M2.8 11L12 3.5 21.2 11" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M7 4.5l12 7.5-12 7.5v-15z" fill="currentColor"/></svg>',
  stop: '<svg viewBox="0 0 24 24"><rect x="5.5" y="5.5" width="13" height="13" fill="currentColor"/></svg>',
  cube: '<svg viewBox="0 0 24 24"><path d="M12 3.5l7.2 4.2v8.6L12 20.5l-7.2-4.2V7.7L12 3.5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
  break: '<svg viewBox="0 0 24 24"><path d="M6 18L18 6M9.5 6.5l8 8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  paint: '<svg viewBox="0 0 24 24"><path d="M15.5 3.5l5 5-9.8 9.8-5.7 1.2 1.2-5.7 9.3-10.3z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
  fill: '<svg viewBox="0 0 24 24"><path d="M12 4.5L6.5 15H17.5L12 4.5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M12 4.5v10.5" stroke="currentColor" stroke-width="1.4"/></svg>',
  pick: '<svg viewBox="0 0 24 24"><path d="M13 4l7 16-4.6-4.6L10.4 20 12 6.5 13 4z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
  line: '<svg viewBox="0 0 24 24"><path d="M4 20L20 4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-dasharray="1 2.4"/></svg>',
  box: '<svg viewBox="0 0 24 24"><rect x="4.5" y="4.5" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  boxBreak: '<svg viewBox="0 0 24 24"><rect x="4.5" y="4.5" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" opacity=".55"/><path d="M5 19L19 5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  extrude: '<svg viewBox="0 0 24 24"><path d="M5 12h14M12 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  select: '<svg viewBox="0 0 24 24"><path d="M5 5h14v14H5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="3 2.4"/></svg>',
  move: '<svg viewBox="0 0 24 24"><path d="M12 3v18M3 12h18M12 3l-2.6 2.6L12 8l2.6-2.4L12 3zm0 18l-2.6-2.6L12 16l2.6 2.4L12 21zM3 12l2.6-2.6L8 12l-2.4 2.6L3 12zm18 0l-2.6-2.6L16 12l2.4 2.6L21 12z" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>',
  ortho: '<svg viewBox="0 0 24 24"><path d="M4 4h16v16H4z" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M4 4l16 16" stroke="currentColor" stroke-width="1.6" opacity=".4"/></svg>',
  edges: '<svg viewBox="0 0 24 24"><path d="M12 4.5l6.5 3.8v7.4L12 19.5l-6.5-3.8V8.3L12 4.5z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>',
  grid: '<svg viewBox="0 0 24 24"><path d="M4 5h16M4 12h16M4 19h16M5 4v16M12 4v16M19 4v16" stroke="currentColor" stroke-width="1.2" opacity=".8"/></svg>',
  home: '<svg viewBox="0 0 24 24"><path d="M4 11.5L12 4l8 7.5V20h-6v-6h-4v6H4v-8.5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
  fp: '<svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="5.5" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="10.5" cy="10.5" r="1" fill="currentColor"/><path d="M4 4l5 2.6M20 4l-5 2.6M4 20l5-2.6M20 20l-5-2.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
  tree: '<svg viewBox="0 0 24 24"><path d="M6 4v10M12 4v10M18 4v10M3 14h18M6 20h5M15 20h6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  manual: '<svg viewBox="0 0 24 24"><path d="M12 5.2C10.3 3.9 8 3.5 4.5 3.9v14.2c3.5-.4 5.8 0 7.5 1.3 1.7-1.3 4-1.7 7.5-1.3V3.9C16 3.5 13.7 3.9 12 5.2z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M12 5.2v14.2" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>',
  doc: '<svg viewBox="0 0 24 24"><path d="M6 3.5h8l4 4V20.5H6v-17z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M14 3.5V8h4" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>',
  publish: '<svg viewBox="0 0 24 24"><path d="M4 14.5V20h16v-5.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M12 15.5V4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M7.6 8.4L12 4l4.4 4.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  fx: '<svg viewBox="0 0 24 24"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M18.5 16l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z" fill="currentColor" opacity=".8"/></svg>',
  sound: '<svg viewBox="0 0 24 24"><path d="M4 9.5v5h4l5 4v-13l-5 4H4z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M17 9a5 5 0 0 1 0 6M19.5 6.5a9 9 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  spin: '<svg viewBox="0 0 24 24"><path d="M19.5 8.5a8 8 0 1 0 .5 6.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M19.5 3v5.5H14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  caret: '<svg viewBox="0 0 12 12" class="caret-svg"><path d="M2.5 4.5l3.5 3.5 3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  treeArrow: '<svg viewBox="0 0 10 10" class="tw-svg"><path d="M2.5 1.5v7l5.5-3.5-5.5-3.5z" fill="currentColor"/></svg>',
  treeArrowOpen: '<svg viewBox="0 0 10 10" class="tw-svg"><path d="M1.5 2.5h7l-3.5 5.5-3.5-5.5z" fill="currentColor"/></svg>',
  people: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.1" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3.6 19c0-3 2.4-5 5.4-5s5.4 2 5.4 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="17" cy="9" r="2.4" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M15.6 14.3c2.5.3 4.6 2 4.6 4.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  cubeDot: '<svg viewBox="0 0 14 14"><rect x="2.5" y="2.5" width="9" height="9" fill="none" stroke="currentColor" stroke-width="1.6" transform="rotate(20 7 7)"/></svg>',
  warn: '<svg viewBox="0 0 24 24"><path d="M12 3.5L22 20H2L12 3.5z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M12 10v4.2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><circle cx="12" cy="16.6" r=".9" fill="currentColor"/></svg>',
  split: '<svg viewBox="0 0 24 24"><rect x="3.5" y="4" width="17" height="16" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M12 4v16" stroke="currentColor" stroke-width="1.4"/></svg>',
};
// 静态按钮直接由 data-ico 填充
document.querySelectorAll("[data-ico]").forEach((b) => {
  const s = I[b.dataset.ico]; if (s) { b.innerHTML = s; b.classList.add("has-ico"); }
});

// 实体名可被用户改名，插入 innerHTML 前必须转义
const escHtml = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// 分类图标栏（对应图集 category）
const RAIL = [
  ["all", "all", "全部"], ["nature", "nature", "自然"], ["structure", "structure", "结构"],
  ["light", "light", "光源"], ["color", "color", "颜色"], ["element", "element", "元素"],
  ["letter", "letter", "字母"], ["number", "number", "数字"], ["symbol", "symbol", "符号"],
  ["food", "food", "食物"], ["recent", "recent", "最近"],
];
// 分类中文名取自官方 blockworld-ui.zh-CN.json 的 categories
const CAT_ZH = { nature: "自然", structure: "结构", light: "光源", color: "颜色", element: "元素", letter: "字母", number: "数字", symbol: "符号", food: "食物", misc: "杂项", building: "建筑", glass: "玻璃", other: "杂项" };

export function buildUI({ state, atlas, world, renderer, history, ctx, save, loadWorld, toast, applyTerrain, clearSel, copySel, paste, deleteSel, markDirty, updateStatus, enterPlay, stopPlay, setFirstPerson, importProject }) {
  const api = {};
  // 面板重建注册表。每个右侧面板都是初始化时**一次性**把 state.meta 读进 DOM 的，
  // 而导入项目包会整块换掉 meta。不重建的后果不只是"看到的数字是上一张图的"：
  // 世界参数滑杆闭包里握着的是那个已经被丢弃的旧 ws 对象，用户拖它等于改空气。
  const reloaders = [];
  api.onReload = (fn) => { reloaders.push(fn); return fn; };
  api.reloadPanels = () => { for (const f of reloaders) { try { f(); } catch (err) { console.error(err); } } };
  const $ = (id) => document.getElementById(id);
  const recent = [];

  // ---------- 左上：分类图标栏 + 方块网格 ----------
  const catRail = $("catRail"), lib = $("blockLib"), search = $("blockSearch");
  // buildUI 是按值收下 world 的，而 replaceWorld / 导入项目包会换掉 main.js 里那个
  // 变量——闭包里这份就永远停在上一张图。表现不是报错，是"镜像/旋转/导出 .vox
  // 操作的是你已经看不见的那张世界"，属于会悄悄毁数据的那一类。
  const liveWorld = () => (window.__editor && window.__editor.world) || world;
  let activeCat = "nature";
  function renderRail() {
    catRail.innerHTML = "";
    for (const [id, ico, name] of RAIL) {
      const b = document.createElement("button");
      b.innerHTML = I[ico] || ico; b.title = name; b.className = activeCat === id ? "active" : "";
      b.onclick = () => { activeCat = id; renderRail(); renderBlocks(); };
      catRail.appendChild(b);
    }
  }
  function renderBlocks() {
    lib.innerHTML = "";
    const q = (search.value || "").trim().toLowerCase();
    let blocks = activeCat === "recent" ? recent.map((id) => atlas.byId(id)).filter(Boolean)
      : activeCat === "all" ? atlas.list() : atlas.listByCategory(activeCat);
    if (q) blocks = blocks.filter((b) => b.name.includes(q) || (b.zh || "").toLowerCase().includes(q));
    blocks = blocks.slice(0, 300);
    for (const b of blocks) {
      const cell = document.createElement("button");
      cell.className = "block" + (state.currentBlock === b.id ? " active" : "");
      cell.title = `${b.zh || b.name} · ${b.name} (id ${b.id})`;
      const rot = b.rotates ? '<span class="rot">' + I.spin + "</span>" : "";
      cell.innerHTML = `${rot}<img src="/data/thumbnails/${b.name}.png" alt="${b.name}" loading="lazy"/><span class="nm">${b.zh || b.name}</span>`;
      cell.onclick = () => { state.currentBlock = b.id; pushRecent(b.id); renderBlocks(); updateProp(); };
      lib.appendChild(cell);
    }
    applyZoom();
  }
  function pushRecent(id) { const i = recent.indexOf(id); if (i >= 0) recent.splice(i, 1); recent.unshift(id); if (recent.length > 24) recent.pop(); }
  search.oninput = renderBlocks;
  renderRail(); renderBlocks();

  // ---------- 地形/场景 tab 切换 ----------
  document.querySelectorAll(".lc-tab").forEach((t) => {
    t.onclick = () => {
      document.querySelectorAll(".lc-tab").forEach((x) => x.classList.remove("active"));
      t.classList.add("active");
      const scene = t.dataset.lc === "scene";
      $("globalToolbar").classList.toggle("show", scene);
      $("lcAdd").closest(".lc-add").style.display = scene ? "none" : "flex";
      $("blockSearch").closest(".lc-search").style.display = scene ? "none" : "flex";
      $("blockLib").closest(".lc-body").style.display = scene ? "none" : "flex";
    };
  });

  // ---------- 全局变换（场景 tab）----------
  const gt = $("globalToolbar");
  gt.innerHTML = '<div class="panel-title">全局变换</div>';
  const wrap = document.createElement("div"); wrap.className = "global-toolbar"; gt.appendChild(wrap);
  const gbtn = (label, title, fn) => { const b = document.createElement("button"); b.textContent = label; b.title = title; b.onclick = () => { fn(); toast(title); }; wrap.appendChild(b); };
  for (const ax of ["x", "y", "z"]) gbtn("镜" + ax.toUpperCase(), `沿 ${ax.toUpperCase()} 轴镜像`, () => commitOp(mirror(liveWorld(), ax, state.selection)));
  for (const ax of ["x", "y", "z"]) gbtn("转" + ax.toUpperCase(), `绕 ${ax.toUpperCase()} 轴旋转90°`, () => commitOp(rotate90(liveWorld(), ax, 1, state.selection)));
  for (const ax of ["x", "y", "z"]) gbtn("翻" + ax.toUpperCase(), `沿 ${ax.toUpperCase()} 轴翻转`, () => commitOp(flip(liveWorld(), ax, state.selection)));
  function commitOp(changes) { if (changes && changes.length) history.commit(changes, "op"); }

  // ---------- 中央浮动工具条 ----------
  // 工具条原来一次摊 24 个图标，第一次打开的人分不清哪些是"我马上要用"的。
  // 折叠不是删：11 个几何/批量工具收进「更多」，一个功能都没少，只是不再要求
  // 用户在 24 个图标里找。展开状态记在本地，因为"我要不要常用阵列"是人的属性，
  // 不该每次开编辑器都重新问一遍。
  const MORE_KEY = "ly.toolsMore";
  const toolbar = document.getElementById("editToolbar");
  const moreBtn = $("toolMore"), moreN = $("toolMoreN");
  const extraCount = () => toolbar.querySelectorAll(".ft-extra").length;
  let moreOn = false;
  try { moreOn = localStorage.getItem(MORE_KEY) === "1"; } catch { /* 隐私模式下读不到，按折叠走 */ }
  function applyMore() {
    toolbar.classList.toggle("more-on", moreOn);
    moreBtn.classList.toggle("on", moreOn);
    moreBtn.textContent = "";
    moreBtn.append(document.createTextNode(moreOn ? "收起" : "更多"));
    if (!moreOn) { moreN.textContent = String(extraCount()); moreBtn.append(moreN); }
    else moreN.textContent = "";
    moreBtn.title = moreOn ? "收起批量与几何工具" : `展开 ${extraCount()} 个批量与几何工具（线/盒/球/圆柱/阵列…）`;
  }
  moreBtn.onclick = () => {
    moreOn = !moreOn; applyMore();
    try { localStorage.setItem(MORE_KEY, moreOn ? "1" : "0"); } catch { /* 存不下就算了 */ }
  };
  function renderTools() {
    document.querySelectorAll("#editToolbar .ft[data-tool]").forEach((b) => b.classList.toggle("active", b.dataset.tool === state.tool));
    // 当前工具是被折叠的那一个时必须自动展开：否则用 L/R/T 快捷键切过去之后，
    // 工具条上一个亮着的都没有，看起来像"快捷键坏了"。
    if (!moreOn && toolbar.querySelector(".ft-extra.active")) { moreOn = true; applyMore(); }
  }
  document.querySelectorAll("#editToolbar .ft[data-tool]").forEach((b) => { b.onclick = () => api.setTool(b.dataset.tool); });
  api.setTool = (id) => { state.tool = id; renderTools(); };
  applyMore();
  renderTools();

  // ---------- 辅助开关 ----------
  $("undo").onclick = () => history.undo();
  $("redo").onclick = () => history.redo();
  $("ortho").onclick = () => { renderer.setOrtho(!renderer._ortho); api.syncOrtho(); };
  $("edges").onclick = (e) => {
    const on = !renderer.showEdges;
    renderer.setEdges(on);
    e.currentTarget.classList.toggle("active", on);
    toast("方块接缝线：" + (on ? "开" : "关"));
  };
  $("grid").onclick = (e) => { state.terrain.grid = !state.terrain.grid; applyTerrain(); e.currentTarget.classList.toggle("active", state.terrain.grid); };
  $("resetView").onclick = () => { renderer.camera.position.set(60, 55, 70); renderer.controls.target.set(24, 10, 24); renderer.controls.update(); };
  $("fpEdit").onclick = (e) => { const on = !renderer.fpMode; setFirstPerson(on); e.currentTarget.classList.toggle("active", on); };
  // 编辑视角分段：全局轨道 / 角色（可飞行）
  $("modeGlobal").onclick = () => { if (renderer.fpMode) setFirstPerson(false); };
  $("modeRole").onclick = () => { if (!renderer.fpMode) setFirstPerson(true); };
  api.syncEditSeg = () => {
    const role = !!renderer.fpMode;
    $("modeGlobal").classList.toggle("active", !role);
    $("modeRole").classList.toggle("active", role);
    $("fpEdit").classList.toggle("active", role);
  };
  api.syncOrtho = () => $("ortho")?.classList.toggle("active", !!renderer._ortho);
  api.syncFP = () => $("fpEdit")?.classList.toggle("active", !!renderer.fpMode);

  // ---------- 方块库缩放（真的改变缩略图尺寸，并被记住） ----------
  // 缩略图不能按 1x 就小成一粒：官方方块库里立方体是要占满格子的，
  // 名字读得出来。原来 1x 只有 44px 格 / 26px 图，看着像一墙马赛克。
  function applyZoom() {
    const z = state.blockZoom || 1;
    lib.style.gridTemplateColumns = `repeat(auto-fill, minmax(${66 + 14 * z}px, 1fr))`;
    const side = 40 + 10 * z;
    lib.querySelectorAll(".block img").forEach((i) => { i.style.width = side + "px"; i.style.height = side + "px"; });
  }
  $("zoomSlider").oninput = (e) => {
    const z = Number(e.target.value) || 1;
    $("zoomVal").textContent = z + "x";
    state.blockZoom = z;
    applyZoom();
    try { localStorage.setItem("dao3_block_zoom", String(z)); } catch {}
  };
  try {
    const saved = Number(localStorage.getItem("dao3_block_zoom"));
    if (saved >= 1 && saved <= 4) { $("zoomSlider").value = saved; $("zoomVal").textContent = saved + "x"; state.blockZoom = saved; }
  } catch {}

  // ---------- 右侧：导览树 ----------
  const tree = $("hierarchy");
  function renderTree() {
    tree.innerHTML = "";
    renderEntityTree();
    const present = new Map(liveWorld().blockHistogram());
    if (!present.size) {
      const empty = document.createElement("div");
      empty.className = "muted";
      empty.style.cssText = "padding:10px;font-size:12px;line-height:1.8;color:var(--font-black-minor)";
      empty.textContent = "暂无内容 · 在左侧方块库选择方块开始搭建";
      tree.appendChild(empty);
      return;
    }
    const cats = new Map();
    for (const [id, n] of present) { const b = atlas.byId(id); if (!b) continue; if (!cats.has(b.category)) cats.set(b.category, []); cats.get(b.category).push({ b, n }); }
    let gi = 0;
    for (const [cat, items] of cats) {
      const grp = document.createElement("div");
      grp.className = "tnode"; grp.innerHTML = `<span class="tw is-closed"></span><span>组-${++gi} · ${catName(cat)}</span>`;
      const kids = document.createElement("div"); kids.style.display = "none";
      items.sort((a, b) => b.n - a.n).slice(0, 8).forEach(({ b, n }) => {
        const it = document.createElement("div");
        it.className = "tnode child"; it.innerHTML = `<span class="cube">${I.cubeDot}</span><span>${b.zh || b.name}</span><span style="margin-left:auto;color:var(--font-black-minor)">${n}</span>`;
        it.onclick = () => { state.currentBlock = b.id; pushRecent(b.id); renderBlocks(); updateProp(); document.querySelectorAll(".tnode").forEach(x=>x.classList.remove("active")); it.classList.add("active"); };
        kids.appendChild(it);
      });
      grp.onclick = (e) => { e.stopPropagation(); kids.style.display = kids.style.display === "none" ? "block" : "none"; grp.querySelector(".tw").classList.toggle("is-closed", kids.style.display === "none"); };
      grp.oncontextmenu = (e) => showCtx(e);
      tree.appendChild(grp); tree.appendChild(kids);
    }
  }
  renderTree();
  // 官方导览：场景实体按 entitiesTree 的组层级展示（组-1 / 组-2 / 根）
  function renderEntityTree() {
    const models = state.models || [];
    if (!models.length) return;
    const groups = (state.meta && state.meta.groups) || [];
    const byId = new Map(models.map((m) => [String(m.id), m]));
    const sec = document.createElement("div");
    sec.className = "tnode sec-head"; sec.innerHTML = `<span class="tw"></span><span>场景 · ${models.length}</span>`;
    const body = document.createElement("div");
    const row = (m, depth) => {
      const it = document.createElement("div");
      it.className = "tnode child"; it.style.paddingLeft = 10 + depth * 12 + "px";
      const tag = m.tags && m.tags.length ? ` ·${escHtml(m.tags.join(","))}` : "";
      it.innerHTML = `<span class="cube">${I.cubeDot}</span><span>${escHtml(m.name || m.meshName || "未命名")}</span><span style="margin-left:auto;color:var(--font-black-minor)">${tag}</span>`;
      it.onclick = (ev) => {
        ev.stopPropagation();
        state.selectedModel = m;
        document.querySelectorAll(".tnode").forEach((x) => x.classList.remove("active"));
        it.classList.add("active");
        const p = m.object ? m.object.position : { x: 0, y: 0, z: 0 };
        renderer.controls.target.set(p.x, p.y, p.z); renderer.controls.update();
        refreshModelList(); renderFxSound();
      };
      body.appendChild(it);
    };
    const kids = (ids, depth) => ids.map((id) => byId.get(String(id))).filter(Boolean).slice(0, 120).forEach((m) => row(m, depth));
    if (groups.length) {
      for (const g of groups) {
        const gn = document.createElement("div");
        gn.className = "tnode"; gn.innerHTML = `<span class="tw is-closed"></span><span>${escHtml(g.name)} · ${g.childrenIds.length}</span>`;
        const gb = document.createElement("div"); gb.style.display = "none";
        g.childrenIds.map((id) => byId.get(String(id))).filter(Boolean).slice(0, 120).forEach((m) => {
          const it = document.createElement("div");
          it.className = "tnode child"; it.style.paddingLeft = "22px";
          it.innerHTML = `<span class="cube">${I.cubeDot}</span><span>${escHtml(m.name)}</span>`;
          it.onclick = (ev) => { ev.stopPropagation(); state.selectedModel = m; renderer.controls.target.set(m.object.position.x, m.object.position.y, m.object.position.z); renderer.controls.update(); refreshModelList(); renderFxSound(); };
          gb.appendChild(it);
        });
        gn.onclick = (ev) => { ev.stopPropagation(); gb.style.display = gb.style.display === "none" ? "block" : "none"; gn.querySelector(".tw").classList.toggle("is-closed", gb.style.display === "none"); };
        body.appendChild(gn); body.appendChild(gb);
      }
      const rootKids = models.filter((m) => !m.parentId || m.parentId === "ROOT_ID");
      if (rootKids.length) { const h = document.createElement("div"); h.className = "tnode child"; h.style.opacity = ".7"; h.textContent = `根节点 · ${rootKids.length}`; body.appendChild(h); kids(rootKids.map((m) => String(m.id)), 1); }
    } else {
      models.slice(0, 120).forEach((m) => row(m, 1));
    }
    sec.onclick = (e) => { e.stopPropagation(); body.style.display = body.style.display === "none" ? "block" : "none"; sec.querySelector(".tw").classList.toggle("is-closed", body.style.display === "none"); };
    body.style.display = "none";
    tree.appendChild(sec); tree.appendChild(body);
  }
  const ctxEl = $("ctxmenu");
  function showCtx(e) { e.preventDefault(); ctxEl.style.left = e.clientX + "px"; ctxEl.style.top = e.clientY + "px"; ctxEl.classList.add("show"); }
  document.addEventListener("click", () => ctxEl.classList.remove("show"));
  ctxEl.querySelectorAll("button").forEach((b) => {
    b.onclick = () => {
      const c = b.dataset.c;
      if (c === "copy") copySel();
      else if (c === "delete") deleteSel();
      else if (c === "rename") {
        const m = state.selectedModel;
        if (!m) { toast("先选中一个模型再重命名"); return; }
        const n = prompt("模型名称（#id 或 .tag 会成为运行模式实体）", m.name);
        if (n) { m.name = n; api.refreshTree && api.refreshTree(); if (E_renderModelList()) E_renderModelList(); markDirty(); }
      }
    };
  });
  function E_renderModelList() { return window.__editor && window.__editor.renderModelList; }

  // ---------- 右侧：属性 ----------
  const posWrap = $("posSliders");
  const posCols = ["X", "Y", "Z"].map((ax, i) => {
    const col = document.createElement("div"); col.className = "poscol";
    col.innerHTML = `<input class="vslider" type="range" min="0" max="256" step="0.5" value="0"><input class="posnum" value="0"><span class="poslbl">${ax}</span>`;
    posWrap.appendChild(col);
    const slider = col.querySelector(".vslider"), num = col.querySelector(".posnum");
    const sync = () => { if (ctx.mode === "model" && state.selectedModel) { const p = posCols.map((c) => parseFloat(c.slider.value)); moveSelectedModel(p[0], p[1], p[2]); } };
    slider.oninput = () => { num.value = slider.value; sync(); };
    num.onchange = () => { slider.value = num.value; sync(); };
    return { slider, num };
  });
  function updateProp() {
    const b = atlas.byId(state.currentBlock);
    $("propBlock").textContent = b ? `${b.zh || b.name}` : "—";
    $("propBlock").title = b ? b.name : "";
    $("propId").textContent = b ? b.id : "—";
    $("propGlow").textContent = b && (b.emissive[0] + b.emissive[1] + b.emissive[2]) > 0.05 ? "是" : "否";
  }
  updateProp();
  api.onSelection = () => { syncPosSliders(); };
  // 滑杆只表示"选中模型的坐标"这一件事。
  // 以前每帧还把鼠标拾取到的体素写进去（光标扫到哪，X/Y/Z 就自己跳到哪），
  // 于是"在预览区拖一下，旁边的拖动框跟着变"。两个问题叠在一起：
  // 它看起来能拖，实际每帧被覆盖，拖了也白拖；而光标坐标 HUD 上的 #coords 已经在报了。
  // 初值必须是 null 而不是 false：false 会让第一次 on === posLinked 直接 return，
  // "没选中模型就禁用滑杆"这条从此 never 生效（实测 disabled 三个都是 false）。
  let posLinked = null;
  function syncPosSliders() {
    const on = ctx.mode === "model" && !!state.selectedModel;
    if (on === posLinked) return;
    posLinked = on;
    for (const c of posCols) {
      c.slider.disabled = !on; c.num.disabled = !on;
      c.slider.title = on ? "" : "选中一个模型后才能填坐标";
      if (!on) { c.slider.value = 0; c.num.value = 0; }
    }
  }
  // renderer.onRender 是一个"只有一个位置"的槽（ui / gizmo / main / game 都会写它），
  // 谁直接赋值就会把前面挂上去的整条链抹掉，而且症状只是"某块面板不再每帧刷新"，
  // 很难想到是被谁覆盖的。所以每一处都自己把旧值接下来再包一层。
  const prevOnRender = renderer.onRender;
  renderer.onRender = (d) => {
    if (prevOnRender) prevOnRender(d);
    syncPosSliders();
    if (!posLinked) return;
    const p = state.selectedModel.pos;
    ["X", "Y", "Z"].forEach((_, i) => { const c = posCols[i]; if (c && document.activeElement !== c.slider && document.activeElement !== c.num) { c.slider.value = p[i]; c.num.value = p[i]; } });
  };
  api.onBlockPicked = (id) => { state.currentBlock = id; pushRecent(id); renderBlocks(); updateProp(); toast("取色: " + (atlas.byId(id)?.name || id)); };

  // ---------- 特效 / 音效（官方实体 particle / sound 记录）----------
  const FX_DEFAULT = () => ({
    rate: 0, rateSpread: 0, limit: 0, lifetime: 1, lifetimeSpread: 0, damping: 0,
    noiseAmpl: 0, noiseFreq: 1, size0: 1, size1: 1, size2: 1, size3: 1, size4: 1, sizeSpread: 0,
    velocity: { x: 0, y: 0, z: 0 }, velocitySpread: { x: 0, y: 0, z: 0 }, acceleration: { x: 0, y: 1, z: 0 },
    color0: { r: 1000, g: 1000, b: 1000 }, color1: { r: 0, g: 0, b: 0 }, color2: { r: 0, g: 0, b: 0 },
    color3: { r: 0, g: 0, b: 0 }, color4: { r: 0, g: 0, b: 0 },
  });
  const SND_DEFAULT = () => ({ gain: 1, gainRange: 0, pitch: 1, pitchRange: 0, radius: 32, sample: "" });
  const paneRow = (pane, label, val, cb, type = "number") => {
    const r = document.createElement("label");
    r.className = "trow"; r.style.cssText = "display:flex;align-items:center;gap:8px;padding:3px 10px;font-size:11px";
    const lb = document.createElement("span"); lb.textContent = label; lb.style.cssText = "width:78px;color:var(--font-black-minor)";
    const i = document.createElement("input"); i.type = type; i.value = val;
    i.style.cssText = "flex:1;min-width:0";
    i.onchange = () => cb(type === "number" ? (parseFloat(i.value) || 0) : i.value);
    r.appendChild(lb); r.appendChild(i); pane.appendChild(r);
    return i;
  };
  function renderFxSound() {
    const fx = $("fxPane"), snd = $("sndPane");
    if (!fx || !snd) return;
    const m = state.selectedModel;
    const qv = $("quatVal");
    if (qv) {
      const q = m && m.object ? m.object.quaternion.toArray() : [0, 0, 0, 1];
      qv.textContent = q.map((n) => n.toFixed(3)).join(", ");
    }
    fx.innerHTML = ""; snd.innerHTML = "";
    const note = (pane, text) => { const d = document.createElement("div"); d.className = "muted"; d.style.padding = "10px"; d.style.fontSize = "12px"; d.textContent = text; pane.appendChild(d); };
    if (!m) { note(fx, "在导览或模型列表选中实体后编辑其粒子特效"); note(snd, "选中实体后编辑其音效"); return; }
    const p = m.particle || (m.particle = FX_DEFAULT());
    const head = (pane, t) => { const h = document.createElement("div"); h.className = "panel-title"; h.textContent = t; h.style.padding = "6px 10px"; pane.appendChild(h); };
    head(fx, (m.name || "实体") + " · 特效");
    for (const [k, zh] of [["rate", "发射率"], ["rateSpread", "发射率浮动"], ["limit", "数量上限"], ["lifetime", "存活秒"], ["lifetimeSpread", "存活浮动"], ["damping", "阻尼"], ["noiseAmpl", "噪声强度"], ["noiseFreq", "噪声频率"], ["sizeSpread", "尺寸浮动"]]) {
      paneRow(fx, zh, p[k] ?? 0, (v) => { p[k] = v; markDirty(); });
    }
    for (const ax of ["size0", "size1", "size2", "size3", "size4"]) paneRow(fx, "尺寸" + (+ax.slice(4) + 1), p[ax] ?? 1, (v) => { p[ax] = v; markDirty(); });
    for (const [k, zh] of [["velocity", "初速度"], ["velocitySpread", "速度浮动"], ["acceleration", "加速度"]]) {
      const v = p[k] || (p[k] = { x: 0, y: 0, z: 0 });
      for (const ax of ["x", "y", "z"]) paneRow(fx, zh + " " + ax.toUpperCase(), v[ax] ?? 0, (n) => { v[ax] = n; markDirty(); });
    }
    for (let i = 0; i < 5; i++) {
      const c = p["color" + i] || (p["color" + i] = { r: 0, g: 0, b: 0 });
      paneRow(fx, "颜色" + (i + 1) + " R", c.r ?? 0, (v) => { c.r = v; markDirty(); });
      paneRow(fx, "　 颜色" + (i + 1) + " G", c.g ?? 0, (v) => { c.g = v; markDirty(); });
      paneRow(fx, "　 颜色" + (i + 1) + " B", c.b ?? 0, (v) => { c.b = v; markDirty(); });
    }
    const tip = document.createElement("div"); tip.className = "muted"; tip.style.cssText = "padding:6px 10px;font-size:10px;line-height:1.6";
    tip.textContent = "发射率 > 0 时运行模式会持续发射粒子；颜色通道 0–1000 为官方 HDR 口径。";
    fx.appendChild(tip);
    const s = m.sound || (m.sound = { chat: SND_DEFAULT(), die: SND_DEFAULT(), hurt: SND_DEFAULT(), interact: SND_DEFAULT() });
    head(snd, (m.name || "实体") + " · 音效");
    for (const [k, zh] of [["interact", "交互"], ["chat", "聊天"], ["hurt", "受伤"], ["die", "死亡"]]) {
      const slot = s[k] || (s[k] = SND_DEFAULT());
      paneRow(snd, zh + " 音频", slot.sample || "", (v) => { slot.sample = v; markDirty(); }, "text");
      paneRow(snd, "　 音量", slot.gain ?? 1, (v) => { slot.gain = v; markDirty(); });
      paneRow(snd, "　 音调", slot.pitch ?? 1, (v) => { slot.pitch = v; markDirty(); });
      paneRow(snd, "　 半径", slot.radius ?? 32, (v) => { slot.radius = v; markDirty(); });
    }
    const tip2 = document.createElement("div"); tip2.className = "muted"; tip2.style.cssText = "padding:6px 10px;font-size:10px;line-height:1.6";
    tip2.textContent = "路径写 audio/xxx.mp3（resources.ls('audio/') 可列出全部官方音效）。";
    snd.appendChild(tip2);
  }
  renderFxSound();
  api.refreshFxSound = renderFxSound;

  // ---------- 属性 tab 切换 ----------
  document.querySelectorAll(".pp-ico").forEach((b) => {
    b.onclick = () => {
      if (b.dataset.tab !== "world") api.stopAmbientPreview?.();
      document.querySelectorAll(".pp-ico").forEach((x) => x.classList.remove("active")); b.classList.add("active");
      document.querySelectorAll(".pp-tab").forEach((t) => t.classList.toggle("hidden", t.dataset.tab !== b.dataset.tab));
    };
  });

  // ---------- 地形/外观（look tab）----------
  const terr = $("terrain");
  const slider = (label, min, max, step, val, on) => {
    const row = document.createElement("label"); row.className = "trow";
    row.innerHTML = `<span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}" value="${val}"><em>${val}</em>`;
    const inp = row.querySelector("input"), em = row.querySelector("em");
    inp.oninput = () => { em.textContent = inp.value; on(parseFloat(inp.value)); };
    terr.appendChild(row);
  };
  const color = (label, val, on) => {
    const row = document.createElement("label"); row.className = "trow";
    row.innerHTML = `<span>${label}</span><input type="color" value="${val}"><em></em>`;
    row.querySelector("input").oninput = (e) => on(parseInt(e.target.value.slice(1), 16));
    terr.appendChild(row);
  };
  color("天空顶", hex(state.terrain.skyTop), (v) => { state.terrain.skyTop = v; applyTerrain(); markDirty(); });
  color("天空底", hex(state.terrain.skyBottom), (v) => { state.terrain.skyBottom = v; applyTerrain(); markDirty(); });
  slider("日照", 0, 4, 0.05, state.terrain.sunIntensity, (v) => { state.terrain.sunIntensity = v; applyTerrain(); markDirty(); });
  slider("环境光", 0, 1, 0.01, state.terrain.ambient, (v) => { state.terrain.ambient = v; applyTerrain(); markDirty(); });
  slider("半球光", 0, 2, 0.05, state.terrain.hemi, (v) => { state.terrain.hemi = v; applyTerrain(); markDirty(); });
  slider("昼夜", 0, 1, 0.01, state.terrain.dayNight, (v) => { state.terrain.dayNight = v; applyTerrain(); markDirty(); });
  slider("曝光", 0.4, 2, 0.02, state.terrain.exposure ?? 1.12, (v) => { state.terrain.exposure = v; applyTerrain(); markDirty(); });
  slider("雾", 0, 0.02, 0.0002, state.terrain.fogDensity, (v) => { state.terrain.fogDensity = v; applyTerrain(); markDirty(); });
  slider("发光", 0, 1.5, 0.05, state.terrain.glow, (v) => { state.terrain.glow = v; applyTerrain(); markDirty(); });
  const shadowRow = document.createElement("label"); shadowRow.className = "trow";
  shadowRow.innerHTML = `<span>阴影</span><input type="checkbox" ${state.terrain.shadows ? "checked" : ""}><em></em>`;
  shadowRow.querySelector("input").onchange = (e) => { state.terrain.shadows = e.target.checked; applyTerrain(); markDirty(); };
  terr.appendChild(shadowRow);

  // ---------- 天气：预设 + 独立强度，编辑预览与运行时共用同一份状态 ----------
  const wrow = document.createElement("div"); wrow.className = "weather-row";
  wrow.innerHTML = `<span class="wlabel">天气</span>`;
  const wpresets = [["晴", "clear"], ["雨", "rain"], ["雪", "snow"], ["雷暴", "thunder"]];
  const levels = () => state.terrain.weatherLevels || (state.terrain.weatherLevels = { rain: 0, snow: 0, thunder: 0, cloud: 0, wind: 0 });
  for (const [label, key] of wpresets) {
    const b = document.createElement("button");
    b.textContent = label;
    b.classList.toggle("active", state.terrain.weather === key);
    b.onclick = () => {
      wrow.querySelectorAll("button").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      const w = { rain: 0, snow: 0, thunder: 0, cloud: key === "clear" ? 0 : .35, wind: 0 };
      if (key === "rain") w.rain = 0.75;
      else if (key === "snow") w.snow = 0.7;
      else if (key === "thunder") { w.rain = 0.9; w.thunder = 0.6; }
      state.terrain.weather = key;
      state.terrain.weatherLevels = w;
      applyTerrain(); markDirty();
      toast("天气：" + label + " · 已同步到运行模式");
    };
    wrow.appendChild(b);
  }
  terr.appendChild(wrow);
  for (const [key, label] of [["rain", "雨量"], ["snow", "雪量"], ["thunder", "雷电"], ["cloud", "云量"], ["wind", "风力"]]) {
    slider(label, key === "wind" ? -1 : 0, 1, 0.01, levels()[key] || 0, (v) => {
      levels()[key] = v;
      if (key === "rain" || key === "snow" || key === "thunder") state.terrain.weather = v > 0 ? (key === "thunder" ? "thunder" : key) : "clear";
      applyTerrain(); markDirty();
    });
  }
  const cycleRow = document.createElement("label"); cycleRow.className = "trow";
  cycleRow.innerHTML = `<span>天气轮转</span><input type="checkbox" ${state.meta.gameRules?.doWeatherCycle !== false ? "checked" : ""}><em></em>`;
  cycleRow.querySelector("input").onchange = (e) => { state.meta.gameRules = Object.assign({}, state.meta.gameRules, { doWeatherCycle: e.target.checked }); markDirty(); toast("天气轮转：" + (e.target.checked ? "开" : "关")); };
  terr.appendChild(cycleRow);
  slider("天气周期", 10, 300, 5, state.terrain.weatherCycleSeconds || 60, (v) => { state.terrain.weatherCycleSeconds = v; markDirty(); });

  // ---------- 世界设置（world tab）----------
  const worldTab = $("worldTab"); if (worldTab) {
    const wslider = (label, min, max, step, val, on) => {
      const row = document.createElement("label"); row.className = "trow";
      row.innerHTML = `<span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}" value="${val}"><em>${val}</em>`;
      const inp = row.querySelector("input"), em = row.querySelector("em");
      inp.oninput = () => { em.textContent = inp.value; on(parseFloat(inp.value)); };
      worldTab.appendChild(row);
      return row;
    };
    const wtoggle = (label, val, on) => {
      const row = document.createElement("label"); row.className = "trow";
      row.innerHTML = `<span>${label}</span><input type="checkbox" ${val?"checked":""}><em></em>`;
      row.querySelector("input").onchange = (e) => on(e.target.checked);
      worldTab.appendChild(row);
      return row;
    };
    const wrow2 = (label) => { const r = document.createElement("div"); r.className = "trow"; r.innerHTML = `<span>${label}</span>`; worldTab.appendChild(r); return r; };
    const wbtn = (label, title, fn) => { const b = document.createElement("button"); b.textContent = label; b.title = title; b.className = "wrowbtn"; b.onclick = fn; return b; };

    // 整个 tab 从 state.meta 现读现建，所以它必须能被重新调用一次。
    const buildWorldTab = () => {
    worldTab.innerHTML = "";
    const meta = state.meta || {};
    // 基本信息
    const basic = document.createElement("div"); basic.className = "pp-sub"; basic.textContent = "基本信息"; worldTab.appendChild(basic);
    const nameRow = document.createElement("div"); nameRow.className = "frow"; nameRow.innerHTML = `<label>名字</label><input id="worldName2" class="finput" value="${meta.name || "世界"}" spellcheck="false"/>`;
    worldTab.appendChild(nameRow); const nameInput = nameRow.querySelector("input");
    const descRow = document.createElement("div"); descRow.className = "frow"; descRow.innerHTML = `<label>描述</label><input id="worldDesc" class="finput" value="${meta.description || ""}" spellcheck="false"/>`;
    worldTab.appendChild(descRow); const descInput = descRow.querySelector("input");
    const tagRow = document.createElement("div"); tagRow.className = "frow"; tagRow.innerHTML = `<label>标签</label><input id="worldTags" class="finput" value="${(meta.tags || []).join(", ")}" placeholder="用逗号分隔"/>`;
    worldTab.appendChild(tagRow); const tagInput = tagRow.querySelector("input");

    // 出生点
    const spawnTitle = document.createElement("div"); spawnTitle.className = "pp-sub"; spawnTitle.textContent = "出生点"; worldTab.appendChild(spawnTitle);
    const spawnRow = document.createElement("div"); spawnRow.className = "frow"; spawnRow.innerHTML = `<span class="fval" id="spawnText">未设置</span>`;
    worldTab.appendChild(spawnRow);
    const spawnBtns = document.createElement("div"); spawnBtns.className = "wrowbtn-row"; spawnBtns.appendChild(wbtn("设为当前点为出生点", "spawn", () => {
      const setIt = () => { const p = ctx.pick || renderer.camera.position; state.meta.spawnPoint = [p.x || p.ax, p.y || p.ay, p.z || p.az]; updateSpawnText(); markDirty(); toast("出生点已设置"); };
      // 官方 confirmResetSpawnPoint：已有出生点时先确认覆盖
      if (state.meta.spawnPoint) { if (confirm("已存在出生点，确认覆盖？")) setIt(); } else setIt();
    }));
    spawnBtns.appendChild(wbtn("使用世界中心最高点", "center", () => { const w = liveWorld(); const sx = Math.floor(w.shape[0]/2), sz = Math.floor(w.shape[2]/2); for (let y=w.shape[1]-1;y>=0;y--) if (w.get(sx,y,sz)) { state.meta.spawnPoint = [sx,y+1,sz]; break; } updateSpawnText(); markDirty(); toast("出生点已设为中心最高点"); }));
    spawnBtns.appendChild(wbtn("清除出生点", "clear", () => { if (!state.meta.spawnPoint) { toast("尚未设置出生点"); return; } state.meta.spawnPoint = null; updateSpawnText(); markDirty(); toast("出生点已清除"); }));
    spawnBtns.appendChild(wbtn("安全检查出生点", "检查越界、脚部和头部方块并自动抬升", () => {
      const w = liveWorld(); let p = state.meta.spawnPoint && state.meta.spawnPoint.slice();
      if (!p) { const x = Math.floor(w.shape[0] / 2), z = Math.floor(w.shape[2] / 2); p = [x, 0, z]; }
      if (p[0] < 0 || p[2] < 0 || p[0] >= w.shape[0] || p[2] >= w.shape[2]) { toast("出生点 X/Z 越界，已拉回世界中心", true); p[0] = Math.floor(w.shape[0] / 2); p[2] = Math.floor(w.shape[2] / 2); }
      p[1] = Math.max(0, Math.min(w.shape[1] - 2, Math.round(p[1])));
      let lifted = 0;
      while (p[1] < w.shape[1] - 2 && (w.get(p[0], p[1], p[2]) || w.get(p[0], p[1] + 1, p[2]))) { p[1]++; lifted++; }
      state.meta.spawnPoint = p; updateSpawnText(); markDirty(); toast(lifted ? `出生点已安全抬升 ${lifted} 格` : "出生点安全");
    }));
    worldTab.appendChild(spawnBtns);

    // 时间（官方 arena 用 sunPhase 表达昼夜；这里同时写 terrain.dayNight 以便运行模式沿用）
    const timeTitle = document.createElement("div"); timeTitle.className = "pp-sub"; timeTitle.textContent = "时间"; worldTab.appendChild(timeTitle);
    const setTimeOfDay = (v, fromSlider) => {
      state.meta.time = v;
      state.terrain.dayNight = v / 24000;
      // 相位→方向用 renderer 里的唯一一份实现：以前这里是手抄的第二份副本，
      // 两份一漂移，编辑器预览和实际游玩的天空就对不上了
      renderer.setTerrain({ sunDir: sunDirFromPhase(state.terrain.dayNight) });
      if (!fromSlider) {
        const s = timeRow && timeRow.querySelector("input");
        if (s) { s.value = v; timeRow.querySelector("em").textContent = v; }
      }
      markDirty();
    };
    const timeRow = wslider("时间", 0, 24000, 100, meta.time ?? 6000, (v) => setTimeOfDay(v, true));
    const timeBtns = document.createElement("div"); timeBtns.className = "wrowbtn-row";
    [["黎明", 0], ["正午", 6000], ["黄昏", 12000], ["午夜", 18000]].forEach(([lb, v]) => timeBtns.appendChild(wbtn(lb, "preset", () => { setTimeOfDay(v); toast("时间：" + lb); })));
    worldTab.appendChild(timeBtns);

    // 官方 GameWorld 运行参数（world.gravity / airFriction / useOBB / lightMode / sunFrequency / 雾 / 初始天气）
    const wsTitle = document.createElement("div"); wsTitle.className = "pp-sub"; wsTitle.textContent = "世界运行参数（官方 GameWorld）"; worldTab.appendChild(wsTitle);
    const ws = Object.assign({
      gravity: -0.1, airFriction: 0.001, useOBB: false, lightMode: "natural", sunFrequency: 0.0002,
      fogUniformDensity: 0.004, fogStartDistance: 80, fogHeightOffset: 0, fogHeightFalloff: 1, maxFog: 1,
      rainDensity: 0, snowDensity: 0, drawDistance: 1024, initialWeather: "clear",
    }, state.meta.worldSettings || {});
    state.meta.worldSettings = ws;
    const worldPresets = {
      "官方赛车默认": { gravity: -0.1, airFriction: 0.01, useOBB: false, lightMode: "natural", sunFrequency: 0, sunPhase: 0.67, fogUniformDensity: 0, fogStartDistance: 0, fogHeightOffset: -10, fogHeightFalloff: 0, maxFog: 0, rainDensity: 0, snowDensity: 0, drawDistance: 1024, initialWeather: "clear", globalLight: 0.29, gamma: 2.2 },
      "春日学院": { gravity: -0.1, airFriction: 0.01, fogUniformDensity: 0.002, fogStartDistance: 60, fogHeightOffset: 0, fogHeightFalloff: 1, maxFog: 0.35, rainDensity: 0, snowDensity: 0, sunPhase: 0.25, globalLight: 0.45, initialWeather: "clear", drawDistance: 1024 },
      "雨夜小镇": { gravity: -0.1, airFriction: 0.01, fogUniformDensity: 0.008, fogStartDistance: 30, fogHeightOffset: 0, fogHeightFalloff: 1.4, maxFog: 0.7, rainDensity: 0.65, rainSpeed: 20, snowDensity: 0, sunPhase: 0.75, globalLight: 0.18, initialWeather: "rain", drawDistance: 768 },
      "低重力": { gravity: -0.035, airFriction: 0.003, fogUniformDensity: 0.001, maxFog: 0.25, rainDensity: 0, snowDensity: 0, sunPhase: 0.25, initialWeather: "clear" },
      "无雾远景": { fogUniformDensity: 0, maxFog: 0, fogStartDistance: 0, drawDistance: 2048, rainDensity: 0, snowDensity: 0, initialWeather: "clear" },
    };
    const presetTitle = document.createElement("div"); presetTitle.className = "pp-sub"; presetTitle.textContent = "官方/常用预设"; worldTab.appendChild(presetTitle);
    const presetRow = document.createElement("div"); presetRow.className = "wrowbtn-row";
    for (const [name, p] of Object.entries(worldPresets)) {
      const b = wbtn(name, "应用世界设定预设", () => {
        Object.assign(ws, p);
        state.terrain.dayNight = p.sunPhase ?? state.terrain.dayNight;
        state.terrain.weather = p.initialWeather || "clear";
        const w = { rain: +p.rainDensity || 0, snow: +p.snowDensity || 0, thunder: 0 };
        if (p.initialWeather === "thunder") { w.rain = .9; w.thunder = .6; }
        renderer.setWeather(w); applyTerrain(); markDirty(); buildWorldTab(); toast("已应用预设：" + name);
      });
      presetRow.appendChild(b);
    }
    worldTab.appendChild(presetRow);
    const settingsActions = document.createElement("div"); settingsActions.className = "wrowbtn-row";
    settingsActions.appendChild(wbtn("试玩当前设置", "直接进入运行模式", () => enterPlay()));
    settingsActions.appendChild(wbtn("恢复官方默认", "恢复 GameWorld 默认值", () => {
      Object.assign(ws, worldPresets["官方赛车默认"]); markDirty(); buildWorldTab(); toast("已恢复官方默认世界设定");
    }));
    settingsActions.appendChild(wbtn("导出设置", "下载 world-settings.json", () => {
      const blob = new Blob([JSON.stringify({ worldSettings: ws, ambientSound: amb, zones: state.meta.zones || [] }, null, 2)], { type: "application/json" });
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = (state.meta.name || "world") + ".world-settings.json"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    }));
    settingsActions.appendChild(wbtn("导入设置", "从 world-settings.json 恢复", () => pickFile(".json", async (f) => {
      try {
        const j = JSON.parse(await f.text());
        if (j.worldSettings && typeof j.worldSettings === "object") {
          const ranges = { gravity: [-.5, .2], airFriction: [0, .02], fogUniformDensity: [0, .02], fogStartDistance: [0, 512], fogHeightOffset: [-64, 64], fogHeightFalloff: [0, 4], maxFog: [0, 1], rainDensity: [0, 1], snowDensity: [0, 1], drawDistance: [64, 2048], sunFrequency: [0, .002], sunPhase: [0, 1], globalLight: [0, 1], gamma: [1, 3] };
          for (const [k, [a, b]] of Object.entries(ranges)) if (Number.isFinite(+j.worldSettings[k])) j.worldSettings[k] = Math.max(a, Math.min(b, +j.worldSettings[k]));
          if (!["natural", "manual"].includes(j.worldSettings.lightMode)) delete j.worldSettings.lightMode;
          if (!["clear", "rain", "snow", "thunder"].includes(j.worldSettings.initialWeather)) delete j.worldSettings.initialWeather;
          Object.assign(ws, j.worldSettings);
        }
        if (j.ambientSound && typeof j.ambientSound === "object") state.meta.ambientSound = j.ambientSound;
        if (Array.isArray(j.zones)) state.meta.zones = j.zones.filter((z) => z && z.bounds && Array.isArray(z.bounds.min) && Array.isArray(z.bounds.max) && z.bounds.min.length === 3 && z.bounds.max.length === 3 && z.bounds.min.every((v, i) => Number.isFinite(+v) && +v <= +z.bounds.max[i])).map((z) => ({ ...z, id: z.id || "z" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5) }));
        markDirty(); buildWorldTab(); toast("世界设定已导入");
      } catch (e) { toast("设置导入失败：" + e.message, true); }
    })));
    worldTab.appendChild(settingsActions);
    let previewTimer = 0;
    const previewWorldSettings = () => {
      const c = ws.fogColor || { red: .75, green: .82, blue: .9 };
      const fogHex = "#" + [c.red, c.green, c.blue].map((v) => Math.round(Math.max(0, Math.min(1, +v || 0)) * 255).toString(16).padStart(2, "0")).join("");
      renderer.setTerrain({ fogColor: fogHex, fogDensity: +ws.fogUniformDensity || 0, fogStartDistance: +ws.fogStartDistance || 0, maxFog: +ws.maxFog || 0, fogHeightOffset: +ws.fogHeightOffset || 0, fogHeightFalloff: +ws.fogHeightFalloff || 0, ambient: ws.globalLight != null ? +ws.globalLight : undefined });
      renderer.setWeather({ rain: +ws.rainDensity || 0, snow: +ws.snowDensity || 0, thunder: ws.initialWeather === "thunder" ? .6 : 0, cloud: Math.max(+ws.rainDensity || 0, +ws.snowDensity || 0) * .6 });
      if (ws.drawDistance) { renderer.camera.far = Math.max(512, +ws.drawDistance * 2); renderer.camera.updateProjectionMatrix(); }
    };
    const scheduleWorldPreview = () => { clearTimeout(previewTimer); previewTimer = setTimeout(previewWorldSettings, 80); };
    const wnum = (label, min, max, step, key, fmt) => {
      const row = document.createElement("label"); row.className = "trow";
      row.innerHTML = `<span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}" value="${ws[key]}"><em>${fmt ? fmt(ws[key]) : ws[key]}</em>`;
      const inp = row.querySelector("input"), em = row.querySelector("em");
      inp.oninput = () => {
        ws[key] = parseFloat(inp.value); em.textContent = fmt ? fmt(ws[key]) : inp.value;
        if (key === "rainDensity" || key === "snowDensity") {
          const levels = state.terrain.weatherLevels || (state.terrain.weatherLevels = { rain: 0, snow: 0, thunder: 0, cloud: 0, wind: 0 });
          levels[key === "rainDensity" ? "rain" : "snow"] = ws[key];
          state.terrain.weather = ws[key] > 0 ? (key === "rainDensity" ? "rain" : "snow") : "clear";
        }
        markDirty(); scheduleWorldPreview();
      };
      worldTab.appendChild(row);
    };
    wnum("重力 gravity", -0.5, 0.2, 0.005, "gravity");
    wnum("空气摩擦 airFriction", 0, 0.02, 0.0005, "airFriction");
    wnum("雾密度 fogUniformDensity", 0, 0.02, 0.0002, "fogUniformDensity");
    wnum("雾起始距离 fogStartDistance", 0, 512, 1, "fogStartDistance");
    wnum("最大雾 maxFog", 0, 1, 0.01, "maxFog");
    wnum("雾高度偏移 fogHeightOffset", -64, 64, 1, "fogHeightOffset");
    wnum("雾高度衰减 fogHeightFalloff", 0, 4, 0.05, "fogHeightFalloff");
    wnum("雨密度 rainDensity", 0, 1, 0.01, "rainDensity");
    wnum("雪密度 snowDensity", 0, 1, 0.01, "snowDensity");
    wnum("绘制距离 drawDistance", 64, 2048, 16, "drawDistance");
    wnum("太阳频率 sunFrequency", 0, 0.002, 0.00002, "sunFrequency", (v) => v.toFixed(5));
    wnum("太阳相位 sunPhase", 0, 1, 0.01, "sunPhase");
    wnum("环境亮度 globalLight", 0, 1, 0.01, "globalLight");
    wnum("伽马 gamma", 1, 3, 0.05, "gamma");
    wnum("雨速 rainSpeed", 1, 48, 1, "rainSpeed");
    wnum("雨滴最小 rainSizeLo", 0, 0.5, 0.01, "rainSizeLo");
    wnum("雨滴最大 rainSizeHi", 0, 0.8, 0.01, "rainSizeHi");
    wnum("雨扰动 rainInterference", 0, 0.2, 0.01, "rainInterference");
    wnum("雪速 snowFallSpeed", 0.2, 8, 0.2, "snowFallSpeed");
    wnum("雪旋 snowSpinSpeed", 0, 4, 0.1, "snowSpinSpeed");
    wnum("雪滴最小 snowSizeLo", 0, 0.5, 0.01, "snowSizeLo");
    wnum("雪滴最大 snowSizeHi", 0, 0.8, 0.01, "snowSizeHi");
    const fogColor = ws.fogColor || { red: 0.75, green: 0.82, blue: 0.9 };
    ws.fogColor = fogColor;
    const fcRow = document.createElement("label"); fcRow.className = "trow";
    const fcHex = "#" + [fogColor.red, fogColor.green, fogColor.blue].map((v) => Math.round(Math.max(0, Math.min(1, +v || 0)) * 255).toString(16).padStart(2, "0")).join("");
    fcRow.innerHTML = `<span>雾颜色 fogColor</span><input type="color" value="${fcHex}"><em></em>`;
    fcRow.querySelector("input").oninput = (e) => {
      const n = parseInt(e.target.value.slice(1), 16);
      ws.fogColor = { red: ((n >> 16) & 255) / 255, green: ((n >> 8) & 255) / 255, blue: (n & 255) / 255 };
      markDirty();
    };
    worldTab.appendChild(fcRow);
    const sunVec = Array.isArray(ws.sunDirection) ? ws.sunDirection : [ws.sunDirection?.x || 0, ws.sunDirection?.y || 1, ws.sunDirection?.z || 0];
    ws.sunDirection = sunVec;
    const svRow = document.createElement("div"); svRow.className = "ztriple";
    ["X", "Y", "Z"].forEach((ax, i) => {
      const em = document.createElement("em"); em.textContent = "日向" + ax; svRow.appendChild(em);
      const inp = document.createElement("input"); inp.type = "number"; inp.step = "0.1"; inp.value = sunVec[i];
      inp.onchange = () => { ws.sunDirection[i] = parseFloat(inp.value) || 0; markDirty(); };
      svRow.appendChild(inp);
    });
    worldTab.appendChild(svRow);
    const obbRow = document.createElement("label"); obbRow.className = "trow";
    obbRow.innerHTML = `<span>useOBB（旋转碰撞盒）</span><input type="checkbox" ${ws.useOBB ? "checked" : ""}><em></em>`;
    obbRow.querySelector("input").onchange = (e) => { ws.useOBB = e.target.checked; markDirty(); };
    worldTab.appendChild(obbRow);
    const lmRow = document.createElement("div"); lmRow.className = "frow";
    lmRow.innerHTML = `<label>光照</label><select id="wsLightMode" class="finput">
      <option value="natural">natural（自动昼夜）</option><option value="manual">manual（固定）</option></select>`;
    worldTab.appendChild(lmRow);
    lmRow.querySelector("select").value = ws.lightMode;
    lmRow.querySelector("select").onchange = (e) => { ws.lightMode = e.target.value; markDirty(); };
    const weatherTitle = document.createElement("div"); weatherTitle.className = "pp-sub"; weatherTitle.textContent = "初始天气（运行模式生效）"; worldTab.appendChild(weatherTitle);
    const weatherRow = document.createElement("div"); weatherRow.className = "wrowbtn-row";
    [["晴", "clear"], ["雨", "rain"], ["雪", "snow"], ["雷暴", "thunder"]].forEach(([lb, k]) => {
      const b = wbtn(lb, k, () => {
        ws.initialWeather = k;
        weatherRow.querySelectorAll("button").forEach((x) => x.classList.remove("active"));
        b.classList.add("active");
        state.terrain.weather = k;
        const w = { rain: 0, snow: 0, thunder: 0 };
        if (k === "rain") { if (!(ws.rainDensity > 0)) ws.rainDensity = .75; w.rain = ws.rainDensity; }
        else if (k === "snow") { if (!(ws.snowDensity > 0)) ws.snowDensity = .7; w.snow = ws.snowDensity; }
        else if (k === "thunder") { if (!(ws.rainDensity > 0)) ws.rainDensity = .9; w.rain = ws.rainDensity; w.thunder = .6; }
        state.terrain.weatherLevels = Object.assign(state.terrain.weatherLevels || {}, w);
        renderer.setWeather(w);
        markDirty(); scheduleWorldPreview();
        toast("初始天气：" + lb + "（运行游戏时应用）");
      });
      if (ws.initialWeather === k) b.classList.add("active");
      weatherRow.appendChild(b);
    });
    worldTab.appendChild(weatherRow);
    const wsTip = document.createElement("div"); wsTip.className = "muted";
    wsTip.style.cssText = "padding:6px 10px;font-size:11px;line-height:1.7";
    wsTip.textContent = "以上字段与官方 GameWorld 一一对应，运行模式启动时会写入 world.gravity / world.airFriction / world.useOBB / world.lightMode / world.sunFrequency / world.fogUniformDensity，脚本仍可覆盖。";
    worldTab.appendChild(wsTip);

    // ---------- 背景音乐（官方 world.ambientSound） ----------
    const ambTitle = document.createElement("div"); ambTitle.className = "pp-sub"; ambTitle.textContent = "背景音乐（代码包音频）"; worldTab.appendChild(ambTitle);
    const amb = state.meta.ambientSound || (state.meta.ambientSound = {});
    const ambient = amb.ambient || (amb.ambient = { gain: 1, pitch: 1, radius: 32, sample: "" });
    const audioFiles = [...new Set([
      ...(state.assets.audioNames || []), ...Object.keys(state.assets.audio || {}),
      String(ambient.sample || "").replace(/^audio\//, ""),
    ].map((n) => String(n || "").replace(/^audio\//, "").trim()).filter((n) => n && n !== ".mp3"))];
    const ambRow = document.createElement("div"); ambRow.className = "frow";
    const ambLab = document.createElement("label"); ambLab.textContent = "音频";
    const ambSel = document.createElement("select"); ambSel.className = "finput";
    const noneOpt = document.createElement("option"); noneOpt.value = ""; noneOpt.textContent = "无背景音乐"; ambSel.appendChild(noneOpt);
    for (const file of audioFiles) { const o = document.createElement("option"); o.value = file; o.textContent = file; ambSel.appendChild(o); }
    ambSel.value = String(ambient.sample || "").replace(/^audio\//, "");
    if (ambSel.value && !audioFiles.includes(ambSel.value)) { const o = document.createElement("option"); o.value = ambSel.value; o.textContent = ambSel.value + "（当前）"; ambSel.appendChild(o); ambSel.value = o.value; }
    ambSel.onchange = () => { ambient.sample = ambSel.value ? "audio/" + ambSel.value : ""; markDirty(); };
    ambRow.appendChild(ambLab); ambRow.appendChild(ambSel); worldTab.appendChild(ambRow);
    const arow = (label, key, min, max, step) => {
      const r = document.createElement("label"); r.className = "trow";
      r.innerHTML = `<span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}" value="${ambient[key] ?? 1}"><em>${ambient[key] ?? 1}</em>`;
      const inp = r.querySelector("input"), em = r.querySelector("em");
      inp.oninput = () => { ambient[key] = parseFloat(inp.value); em.textContent = inp.value; markDirty(); };
      worldTab.appendChild(r);
    };
    arow("音量 gain", "gain", 0, 2, 0.05);
    arow("音高 pitch", "pitch", 0.5, 2, 0.05);
    let ambientPreview = null;
    const stopAmbientPreview = () => { if (ambientPreview) { try { ambientPreview.pause(); } catch {} ambientPreview = null; } };
    const ambBtns = document.createElement("div"); ambBtns.className = "wrowbtn-row";
    const previewBtn = wbtn("试听", "ambient-preview", () => {
      stopAmbientPreview();
      const file = ambSel.value; if (!file) return toast("先选一段代码包音频", true);
      const stem = file.replace(/\.[a-z0-9]+$/i, "");
      const aud = state.assets.audio || {};
      const bytes = aud[file] || aud[stem] || aud["audio/" + file] || aud["audio/" + stem];
      let url = "";
      if (bytes) url = URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }));
      else if (state.meta.audioRoot) url = state.meta.audioRoot + encodeURIComponent(file);
      else url = "/data/assets/audio/" + encodeURIComponent(file);
      if (!url) return toast("这段音频没有随代码包落盘，先在代码包里导入音频", true);
      ambientPreview = new Audio(url); ambientPreview.volume = Math.max(0, Math.min(1, +ambient.gain || 1));
      ambientPreview.play().catch(() => toast("浏览器没有允许播放音频", true));
    });
    const stopBtn = wbtn("停止", "ambient-stop", stopAmbientPreview);
    const scanBtn = wbtn("扫描代码包音频", "从当前世界资产目录重新读取音频文件", async () => {
      const id = (location.pathname.match(/\/edit\/([a-zA-Z0-9_-]+)/) || [])[1];
      if (!id) return toast("当前世界没有可用 id", true);
      try {
        const r = await fetch(`/api/world/${encodeURIComponent(id)}/asset`);
        if (!r.ok) throw new Error("HTTP " + r.status);
        const j = await r.json();
        const names = (j.files || []).filter((f) => /^audio\//i.test(f.path)).map((f) => f.path.replace(/^audio\//i, ""));
        state.assets.audioNames = [...new Set([...(state.assets.audioNames || []), ...names])];
        if (names.length && !state.meta.audioRoot) state.meta.audioRoot = `/assets/worlds/${id}/audio/`;
        markDirty(); buildWorldTab(); toast(`已扫描到 ${names.length} 个代码包音频`);
      } catch (e) { toast("音频扫描失败：" + e.message, true); }
    });
    ambBtns.appendChild(previewBtn); ambBtns.appendChild(stopBtn); ambBtns.appendChild(scanBtn); worldTab.appendChild(ambBtns);
    const ambTip = document.createElement("div"); ambTip.className = "muted";
    ambTip.style.cssText = "padding:6px 10px;font-size:11px;line-height:1.7";
    ambTip.textContent = "对应官方 world.ambientSound.sample，进入运行模式后自动循环。脚本仍可在运行时覆盖。";
    worldTab.appendChild(ambTip);
    api.stopAmbientPreview = stopAmbientPreview;

    // ---------- 区域触发器（官方 world.addZone）----------
    const zTitle = document.createElement("div"); zTitle.className = "pp-sub"; zTitle.textContent = "区域触发器"; worldTab.appendChild(zTitle);
    if (!Array.isArray(state.meta.zones)) state.meta.zones = [];
    const zoneList = document.createElement("div"); zoneList.className = "zonelist"; worldTab.appendChild(zoneList);
    const zoneBtns = document.createElement("div"); zoneBtns.className = "wrowbtn-row"; worldTab.appendChild(zoneBtns);
    const clampSel = (sel) => {
      if (sel && sel.min && sel.max) return { min: [sel.min.x, sel.min.y, sel.min.z], max: [sel.max.x + 1, sel.max.y + 1, sel.max.z + 1] };
      return null;
    };
    zoneBtns.appendChild(wbtn("用当前选区新建", "zone-from-sel", () => {
      const b = clampSel(state.selection);
      if (!b) { toast("先用选区工具框一块区域"); return; }
      state.meta.zones.push({ id: "z" + Date.now().toString(36), name: "区域-" + (state.meta.zones.length + 1), selector: "player", bounds: { min: b.min, max: b.max }, force: [0, 0, 0], massScale: 1, enabled: true });
      renderZones(); markDirty(); toast("已新建区域");
    }));
    zoneBtns.appendChild(wbtn("在指针处新建", "zone-at-pick", () => {
      const p = ctx.pick; if (!p) { toast("先把指针移到世界里"); return; }
      state.meta.zones.push({ id: "z" + Date.now().toString(36), name: "区域-" + (state.meta.zones.length + 1), selector: "player", bounds: { min: [p.x, p.y, p.z], max: [p.x + 4, p.y + 4, p.z + 4] }, force: [0, 0, 0], massScale: 1, enabled: true });
      renderZones(); markDirty(); toast("已新建 4×4×4 区域");
    }));
    function zrow(label, val, step, cb) {
      const r = document.createElement("label"); r.className = "zrow";
      const s = document.createElement("span"); s.textContent = label;
      const i = document.createElement("input"); i.type = "number"; i.step = step || "0.05"; i.value = val;
      i.onchange = () => cb(parseFloat(i.value) || 0);
      r.appendChild(s); r.appendChild(i); return r;
    }
    /** 门的目标：本机能玩到的两类来源——本地世界 + 广场上的地图发布。
     *  只拉一次并缓存：区域列表每改一个数字就整体重绘，不缓存就是每改一个字段打两次接口。 */
    let gotoOpts = null;
    async function loadGotoOpts() {
      if (gotoOpts) return gotoOpts;
      const out = [];
      try {
        const ws = (((await (await fetch("/api/worlds")).json()).worlds) || []);
        for (const w of ws) out.push({ v: w.id, label: "本地 · " + (w.name || w.id) });
      } catch { /* 世界列表读不到，至少还有广场那半 */ }
      try {
        const f = await (await fetch("/api/community/feed?sort=new&kind=map&limit=100")).json();
        for (const p of (f.rows || [])) out.push({ v: p.id, label: "广场 · " + p.title + "（" + ((p.author && p.author.name) || "匿名") + "）" });
      } catch { /* 社区没起来 */ }
      gotoOpts = out;
      return out;
    }
    function gotoRow(z, markDirty, rerender) {
      const row = document.createElement("div"); row.className = "zrow";
      const lab = document.createElement("span"); lab.textContent = "通往";
      const sel = document.createElement("select");
      sel.innerHTML = '<option value="">不传送</option>';
      row.appendChild(lab); row.appendChild(sel);
      const cur = String(z.goto || "");
      loadGotoOpts().then((opts) => {
        for (const o of opts) {
          const e = document.createElement("option");
          e.value = o.v; e.textContent = o.label;
          if (o.v === cur) e.selected = true;
          sel.appendChild(e);
        }
        // 目标被下架/删掉了要看得出来，否则作者会以为门设好了
        if (cur && !opts.some((o) => o.v === cur)) {
          const e = document.createElement("option");
          e.value = cur; e.textContent = "目标已不存在 · " + cur; e.selected = true;
          sel.appendChild(e);
        }
      }, () => { /* 读不到列表就只留"不传送"，别把面板卡住 */ });
      sel.onchange = () => { const v = sel.value.trim(); if (v) z.goto = v; else delete z.goto; markDirty(); rerender(); };
      return row;
    }
    function renderZones() {
      zoneList.innerHTML = "";
      const zs = state.meta.zones;
      if (!zs.length) {
        const e = document.createElement("div"); e.className = "muted"; e.style.cssText = "padding:6px 10px;font-size:11.5px";
        e.textContent = "还没有区域。框一段选区或把指针移到世界里，再点上面的按钮新建。"; zoneList.appendChild(e);
      }
      zs.forEach((z, i) => {
        const box = document.createElement("div"); box.className = "zitem";
        const head = document.createElement("div"); head.className = "zhead";
        const nm = document.createElement("input"); nm.type = "text"; nm.value = z.name || ("区域-" + (i + 1)); nm.className = "zname";
        nm.onchange = () => { z.name = nm.value; markDirty(); };
        const on = document.createElement("input"); on.type = "checkbox"; on.checked = z.enabled !== false;
        on.onchange = () => { z.enabled = on.checked; renderZones(); markDirty(); };
        const loc = document.createElement("button"); loc.textContent = "定位"; loc.title = "镜头移到该区域";
        loc.onclick = () => { const bb = z.bounds || z; const c = [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, (bb.min[2] + bb.max[2]) / 2]; const span = Math.max(4, bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]); renderer.controls.target.set(...c); renderer.camera.position.set(c[0] + span * 1.2, c[1] + span, c[2] + span * 1.4); renderer.controls.update(); };
        const dup = document.createElement("button"); dup.textContent = "复制"; dup.title = "复制区域及其环境覆盖";
        dup.onclick = () => { const copy = JSON.parse(JSON.stringify(z)); copy.id = "z" + Date.now().toString(36); copy.name = (z.name || "区域") + " 副本"; zs.splice(i + 1, 0, copy); renderZones(); markDirty(); toast("已复制区域"); };
        const del = document.createElement("button"); del.textContent = "删除"; del.className = "zdel";
        del.onclick = () => { zs.splice(i, 1); renderZones(); markDirty(); toast("已删除区域"); };
        head.appendChild(on); head.appendChild(nm); head.appendChild(loc); head.appendChild(dup); head.appendChild(del);
        box.appendChild(head);
        const sel = document.createElement("label"); sel.className = "zrow";
        const slab = document.createElement("span"); slab.textContent = "选择器";
        const sin = document.createElement("input"); sin.type = "text"; sin.value = z.selector || "player"; sin.title = "官方 selector：player / #名字 / .标签 / entity";
        sin.onchange = () => { z.selector = sin.value.trim() || "player"; markDirty(); };
        sel.appendChild(slab); sel.appendChild(sin); box.appendChild(sel);
        ["min", "max"].forEach((k) => {
          const row = document.createElement("div"); row.className = "ztriple";
          const b = z.bounds || { min: z.min, max: z.max };
          ["X", "Y", "Z"].forEach((ax, ai) => {
            const i2 = document.createElement("input"); i2.type = "number"; i2.step = "1"; i2.value = b[k][ai];
            i2.title = k + " " + ax;
            i2.onchange = () => {
              // 官方形状是 bounds:{min,max}；写入时迁成该形状，旧的扁平 min/max 一并清掉
              const cur = z.bounds || { min: (z.min || [0, 0, 0]).slice(), max: (z.max || [4, 4, 4]).slice() };
              cur[k] = cur[k].slice(); cur[k][ai] = Math.round(parseFloat(i2.value) || 0);
              z.bounds = cur; delete z.min; delete z.max;
              renderZones(); markDirty();
            };
            const lab = document.createElement("em"); lab.textContent = ax;
            row.appendChild(lab); row.appendChild(i2);
          });
          box.appendChild(row);
        });
        const f = z.force || [0, 0, 0];
        ["X", "Y", "Z"].forEach((ax, ai) => box.appendChild(zrow("力 " + ax, f[ai], "0.01", (v) => { z.force[ai] = v; markDirty(); })));
        box.appendChild(zrow("massScale", z.massScale ?? 1, "0.1", (v) => { z.massScale = v; markDirty(); }));
        // 门：走进这个区域就换图。目标给的是下拉而不是文本框——本机的世界 id 与发布 id
        // 都是 20 位十六进制，逼作者手抄 id 的门基本不会有人摆。
        box.appendChild(gotoRow(z, markDirty, renderZones));
        // 官方区域可覆盖环境（fog* / rain* / snow* / sky*），运行时按前缀透传后生效
        const zkey = (label, key, step, kind) => {
          kind = kind || "num";
          const row = document.createElement("div"); row.className = "zrow";
          const lab = document.createElement("span"); lab.textContent = label; row.appendChild(lab);
          if (kind === "bool") {
            const i2 = document.createElement("input"); i2.type = "checkbox"; i2.checked = z[key] !== false;
            i2.onchange = () => { z[key] = i2.checked; markDirty(); };
            row.appendChild(i2);
          } else if (kind === "mode") {
            const s = document.createElement("select");
            [["natural", "自然"], ["manual", "手动"]].forEach(([v, t]) => { const o = document.createElement("option"); o.value = v; o.textContent = t; if ((z[key] || "natural") === v) o.selected = true; s.appendChild(o); });
            s.onchange = () => { z[key] = s.value; markDirty(); };
            row.appendChild(s);
          } else if (kind === "num" || kind === "text") {
            const i2 = document.createElement("input");
            if (kind === "num") { i2.type = "number"; i2.step = step; i2.value = +z[key] || 0; }
            else { i2.type = "text"; i2.value = z[key] || ""; }
            i2.onchange = () => { z[key] = kind === "num" ? (parseFloat(i2.value) || 0) : i2.value; markDirty(); };
            row.appendChild(i2);
          } else {
            const wrap = document.createElement("div"); wrap.className = "ztriple"; wrap.style.margin = "0";
            const names = kind === "color" ? ["r", "g", "b"] : kind === "colora" ? ["r", "g", "b", "a"] : ["x", "y", "z"];
            const cur = kind === "vec" ? (z[key] || [0, 0, 0]) : Object.assign({ r: 0, g: 0, b: 0, a: 1 }, z[key] || {});
            names.forEach((nm, ni) => {
              const i2 = document.createElement("input"); i2.type = "number"; i2.step = step;
              i2.value = kind === "vec" ? (cur[ni] || 0) : (cur[nm] || 0);
              const em = document.createElement("em"); em.textContent = nm;
              i2.onchange = () => {
                const v = parseFloat(i2.value) || 0;
                if (kind === "vec") { const a = (z[key] || [0, 0, 0]).slice(); a[ni] = v; z[key] = a; }
                else { const o = Object.assign({ r: 0, g: 0, b: 0, a: 1 }, z[key] || {}); o[nm] = v; z[key] = o; }
                markDirty();
              };
              wrap.appendChild(em); wrap.appendChild(i2);
            });
            row.appendChild(wrap);
          }
          return row;
        };
        const group = (title, entries) => {
          const d = document.createElement("details"); d.className = "zgroup";
          const s = document.createElement("summary"); s.textContent = title; d.appendChild(s);
          for (const e of entries) { const r = zkey(e[0], e[1], e[2], e[3]); if (r) d.appendChild(r); }
          box.appendChild(d);
        };
        group("雾覆盖（fog*）", [["启用", "fogEnabled", "", "bool"], ["雾色", "fogColor", "0.05", "color"], ["起始距离", "fogStartDistance", "1"], ["高度偏移", "fogHeightOffset", "1"], ["高度衰减", "fogHeightFalloff", "0.05"], ["密度", "fogDensity", "0.001"], ["最大雾", "fogMax", "0.05"]]);
        group("雨覆盖（rain*）", [["启用", "rainEnabled", "", "bool"], ["密度", "rainDensity", "0.05"], ["速度", "rainSpeed", "0.5"], ["尺寸小", "rainSizeLo", "0.01"], ["尺寸大", "rainSizeHi", "0.01"], ["干扰", "rainInterference", "0.01"], ["颜色", "rainColor", "0.05", "colora"], ["方向", "rainDirection", "0.05", "vec"]]);
        group("雪覆盖（snow*）", [["启用", "snowEnabled", "", "bool"], ["密度", "snowDensity", "0.05"], ["尺寸小", "snowSizeLo", "0.01"], ["尺寸大", "snowSizeHi", "0.01"], ["下落速度", "snowFallSpeed", "0.1"], ["旋转速度", "snowSpinSpeed", "0.1"], ["颜色", "snowColor", "0.05", "colora"], ["纹理", "snowTexture", "", "text"]]);
        group("天光覆盖（sky*）", [["启用", "skyEnabled", "", "bool"], ["模式", "skyMode", "", "mode"], ["太阳相位", "skySunPhase", "0.01"], ["日轮频率", "skySunFrequency", "0.0001"], ["月相", "skyLunarPhase", "0.01"], ["太阳方向", "skySunDirection", "0.05", "vec"], ["日光", "skySunLight", "0.05", "color"], ["天顶光", "skyTopLight", "0.05", "color"], ["天底光", "skyBottomLight", "0.05", "color"], ["左侧光", "skyLeftLight", "0.05", "color"], ["右侧光", "skyRightLight", "0.05", "color"], ["前侧光", "skyFrontLight", "0.05", "color"], ["后侧光", "skyBackLight", "0.05", "color"]]);
        const inherit = document.createElement("button"); inherit.textContent = "继承世界环境"; inherit.title = "把当前世界设定复制为该区域的环境覆盖";
        inherit.onclick = () => {
          const map = { fogUniformDensity: "fogDensity", fogStartDistance: "fogStartDistance", fogHeightOffset: "fogHeightOffset", fogHeightFalloff: "fogHeightFalloff", maxFog: "fogMax", fogColor: "fogColor", rainDensity: "rainDensity", rainSpeed: "rainSpeed", rainSizeLo: "rainSizeLo", rainSizeHi: "rainSizeHi", rainInterference: "rainInterference", rainColor: "rainColor", rainDirection: "rainDirection", snowDensity: "snowDensity", snowFallSpeed: "snowFallSpeed", snowSpinSpeed: "snowSpinSpeed", snowSizeLo: "snowSizeLo", snowSizeHi: "snowSizeHi", snowColor: "snowColor", snowTexture: "snowTexture", lightMode: "skyMode", sunPhase: "skySunPhase", sunFrequency: "skySunFrequency", sunDirection: "skySunDirection", sunLight: "skySunLight", skyLeftLight: "skyLeftLight", skyRightLight: "skyRightLight", skyBottomLight: "skyBottomLight", skyTopLight: "skyTopLight", skyFrontLight: "skyFrontLight", skyBackLight: "skyBackLight" };
          for (const [from, to] of Object.entries(map)) if (ws[from] != null) z[to] = typeof ws[from] === "object" ? JSON.parse(JSON.stringify(ws[from])) : ws[from];
          z.fogEnabled = z.rainEnabled = z.snowEnabled = z.skyEnabled = true;
          markDirty(); renderZones(); toast("区域已继承世界环境");
        };
        box.appendChild(inherit);
        const tip = document.createElement("div"); tip.className = "zhint";
        tip.textContent = "massScale=0 像重力（与质量无关），1 像风（力除以质量）。";
        box.appendChild(tip);
        zoneList.appendChild(box);
      });
      renderer.setZones && renderer.setZones(zs.filter((z) => z.enabled !== false));
    }
    renderZones();
    api.renderZones = renderZones;

    function updateSpawnText() {
      const s = state.meta.spawnPoint; document.getElementById("spawnText").textContent = s ? `X ${s[0]}  Y ${s[1]}  Z ${s[2]}` : "未设置";
    }
    updateSpawnText();
    // 输入同步
    ["worldName2","worldDesc","worldTags"].forEach((id) => { const el = document.getElementById(id); if (el) el.onchange = () => markDirty(); });
    nameInput.onchange = (e) => { state.meta.name = e.target.value; document.getElementById("worldName").value = e.target.value; markDirty(); };
    descInput.onchange = (e) => { state.meta.description = e.target.value; markDirty(); };
    tagInput.onchange = (e) => { state.meta.tags = e.target.value.split(/[,，]/).map((s)=>s.trim()).filter(Boolean); markDirty(); };

    // 游戏规则（官方 gameRules）
    const grTitle = document.createElement("div"); grTitle.className = "pp-sub"; grTitle.textContent = "游戏规则（gameRules）"; worldTab.appendChild(grTitle);
    const gr = () => (state.meta.gameRules = state.meta.gameRules || {});
    const grRow = (label, key, val) => wtoggle(label, val, (v) => { gr()[key] = v; markDirty(); toast(label + "：" + (v ? "开" : "关")); });
    grRow("昼夜更替", "doDaylightCycle", gr().doDaylightCycle !== false);
    grRow("天气轮转", "doWeatherCycle", gr().doWeatherCycle !== false);
    grRow("死亡立即重生", "doImmediateRespawn", gr().doImmediateRespawn !== false);
    const grNote = document.createElement("div");
    grNote.style.cssText = "padding:6px 10px 10px;font-size:11px;line-height:1.7;color:var(--font-black-minor)";
    grNote.textContent = "keepInventory / doMobSpawning 本地没有背包与生物系统，仅作为脚本可读的开关保留；脚本可用 world.setGameRule(name, value) 运行时修改。";
    worldTab.appendChild(grNote);
    };
    buildWorldTab();
    api.rebuildWorldTab = buildWorldTab;
    api.onReload(buildWorldTab);
  }

  // ---------- logo 文件菜单 ----------
  const fileMenu = document.createElement("div");
  fileMenu.className = "worldlist"; fileMenu.style.right = "auto"; fileMenu.style.left = "0"; fileMenu.style.top = "44px";
  [["返回主界面", () => $("btnHome").click()],
   ["新建世界", () => window.__openSizeModal && window.__openSizeModal()], ["保存 (Ctrl+S)", save],
   ["导入项目包 (.zip / .boxproject)", () => pickFile(".zip,.boxproject", async (f) => { await importProject(f); })],
   ["导入 BoxPlay 网页项目 (.zip)", () => pickFile(".zip", async (f) => { await importProject(f); })],
   ["导出项目包 (.zip) 全部内容", () => io.exportProjectZip({ world: liveWorld(), state }).then((r) => toast(`已导出 ${r.entries} 个文件 · ${(r.bytes / 1048576).toFixed(1)} MB`))],
   ["导出 BoxPlay 网页项目 (.zip)", async () => {
     if (state.dirty) await save();
     const { exportProject } = await import("./boxplay.js");
     const r = await exportProject({ worldId: window.__editor.worldId, title: state.meta.displayName || state.meta.name, description: state.meta.description });
     toast(`已导出 BoxPlay 网页项目 · ${(r.bytes / 1048576).toFixed(1)} MB`);
   }],
   ["发布到 BoxPlay…", () => publishBoxPlay().catch((e) => toast("发布失败：" + (e.message || e), true))],
   ["BoxPlay 账号…", () => openBoxPlayAccount().catch((e) => toast("账号面板失败：" + (e.message || e), true))],
   ["BoxPlay 控制台…", () => openBoxPlayConsole().catch((e) => toast("控制台失败：" + (e.message || e), true))],
   ["生成地形…（只换方块）", () => window.__openTerrainModal && window.__openTerrainModal()],
   ["导入 .gz 地图", () => pickFile(".gz,.json", async (f) => replace(await io.importGz(f, atlas)))],
   ["导入 .vox", () => pickFile(".vox", async (f) => replace(await io.importVox(f, atlas)))], ["导出 .gz", () => io.exportGz(liveWorld(), { ...state.meta, terrain: state.terrain })],
   ["导出 .vox", () => io.exportVox(liveWorld(), atlas)], ["导出 .glb", () => io.exportGlb(renderer, state.meta)],
   ["游玩手册（键位与玩法）", () => window.open("/manual", "_blank", "noopener")],
   ["免责声明", () => (window.__showDisclaimer ? window.__showDisclaimer() : null)]].forEach(([label, fn]) => {
    const b = document.createElement("button"); b.className = "witem"; b.style.textAlign = "left"; b.innerHTML = `<b>${label}</b>`; b.onclick = () => { fileMenu.classList.remove("show"); fn(); };
    fileMenu.appendChild(b);
  });
  $("topbar").querySelector(".tb-left").appendChild(fileMenu);
  $("menuLogo").onclick = (e) => { e.stopPropagation(); fileMenu.classList.toggle("show"); };
  document.addEventListener("click", () => fileMenu.classList.remove("show"));
  function replace(w) { if (window.__replaceWorld) window.__replaceWorld(w); toast("已载入"); }

  // ---------- 返回主界面 ----------
  // 编辑器是 /edit/<id> 深链接，浏览器"后退"会退回工作台列表项之前的状态，
  // 而且未保存的改动会直接丢——所以先补存档再走。
  $("btnHome").onclick = async () => {
    if (window.__game && window.__game.running && stopPlay) stopPlay();
    if (state.dirty) { await save(); }
    location.href = "/";
  };

  // ---------- 发布到社区 ----------
  // 作者做完就该能当场发出去。以前只有工作台有发布，等于逼人在编辑完之后
  // 回列表再找到那一行点进去——而且没先落盘的话，发出去的快照是上一次自动存档的样子。
  const bs = $("btnShare");
  async function publishHere() {
    if (window.__game && window.__game.running && stopPlay) stopPlay();
    if (state.dirty) await save();
    const { openPublishDialog } = await import("./pubs.js");
    const [x, y, z] = liveWorld().shape;
    openPublishDialog({ id: window.__editor.worldId, name: state.meta.name || window.__editor.worldId, shape: [x, y, z] });
  }
  if (bs) { bs.onclick = () => publishHere().catch((e) => toast("发布失败：" + (e.message || e), true)); }

  async function publishBoxPlay() {
    if (window.__game && window.__game.running && stopPlay) stopPlay();
    if (state.dirty) await save();
    const { openBoxPlayDialog } = await import("./boxplay.js");
    const dialog = openBoxPlayDialog({
      worldId: window.__editor.worldId,
      name: state.meta.displayName || state.meta.name || window.__editor.worldId,
      workId: state.meta.boxplayWorkId || "",
      history: state.meta.boxplayHistory || [],
    });
    dialog.addEventListener("boxplay-published", (e) => {
      if (!e.detail) return;
      if (e.detail.workId) state.meta.boxplayWorkId = e.detail.workId;
      state.meta.boxplayHistory = [{
        at: Date.now(), title: e.detail.title, workId: e.detail.workId, published: e.detail.published,
        playUrl: e.detail.playUrl, approvalUrl: e.detail.approvalUrl,
      }, ...(state.meta.boxplayHistory || [])].slice(0, 10);
    });
    dialog.addEventListener("boxplay-unlinked", () => {
      delete state.meta.boxplayWorkId;
    });
  }
  async function openBoxPlayAccount() {
    const { openBoxPlayAccountDialog } = await import("./boxplay.js");
    openBoxPlayAccountDialog({ worldId: window.__editor.worldId, name: state.meta.displayName || state.meta.name || "" });
  }
  async function openBoxPlayConsole() {
    const { openBoxPlayConsole: show } = await import("./boxplay.js");
    await show({ worldId: window.__editor.worldId, name: state.meta.displayName || state.meta.name || "" });
  }
  const bb = $("btnBoxPlay");
  if (bb) bb.onclick = () => publishBoxPlay().catch((e) => toast("发布失败：" + (e.message || e), true));
  const ba = $("btnBoxPlayAccount");
  if (ba) ba.onclick = () => openBoxPlayAccount().catch((e) => toast("账号面板失败：" + (e.message || e), true));
  const bc = $("btnBoxPlayConsole");
  if (bc) bc.onclick = () => openBoxPlayConsole().catch((e) => toast("控制台失败：" + (e.message || e), true));

  const shareItem = document.createElement("button");
  shareItem.className = "witem"; shareItem.style.textAlign = "left"; shareItem.innerHTML = "<b>发布到社区…</b>";
  shareItem.onclick = () => { fileMenu.classList.remove("show"); publishHere().catch((e) => toast("发布失败：" + (e.message || e), true)); };
  fileMenu.insertBefore(shareItem, fileMenu.children[2] || null);

  // ---------- 游玩手册 ----------
  // 新标签页打开：编辑器里有未保存改动，跳走会打断手上的活
  const bm = $("btnManual");
  if (bm) bm.onclick = () => window.open("/manual", "_blank", "noopener");

  // ---------- 世界库 ----------
  $("btnWorlds").onclick = async (e) => {
    e.stopPropagation();
    const ws = await io.apiListWorlds(); const list = $("worldList"); list.innerHTML = ""; list.classList.toggle("show");
    for (const w of ws) {
      const it = document.createElement("button"); it.className = "witem";
      it.innerHTML = `<b>${w.name}</b><span>${w.blockCount} 体素 · ${new Date(w.mtime).toLocaleDateString()}</span><span class="wdel" title="删除该世界">×</span>`;
      it.onclick = () => { location.href = "/edit/" + w.id; };
      it.querySelector(".wdel").onclick = async (ev) => {
        ev.stopPropagation();
        if (!confirm(`确定删除「${w.name}」？此操作不可恢复。`)) return;
        if (await io.apiDeleteWorld(w.id)) { it.remove(); toast("已删除世界"); }
        else toast("删除失败");
      };
      list.appendChild(it);
    }
  };
  // 顶部 ▶ 由 main.js 绑定为「运行游戏」；这里只负责世界名输入与保存状态
  $("worldName").onchange = (e) => { state.meta.name = e.target.value; $("saveState").textContent = "● 未保存"; };
  api.setWorldName = (n) => { $("worldName").value = n; };
  // 「基本」tab 的添加标签 → 真的写入 meta.tags
  const ftag = document.querySelector(".ftag");
  if (ftag) ftag.onclick = () => {
    const v = prompt("世界标签（逗号分隔）", (state.meta.tags || []).join(", "));
    if (v === null) return;
    state.meta.tags = v.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    ftag.textContent = state.meta.tags.length ? state.meta.tags.join(" / ") : "添加标签";
    markDirty();
  };
  if (state.meta && state.meta.tags && state.meta.tags.length && ftag) ftag.textContent = state.meta.tags.join(" / ");

  /* ---------- 全局按钮接线（消灭无响应按钮） ---------- */
  // 设置 → 定位到右侧「属性 → 世界」
  const st = $("btnSettings");
  if (st) st.onclick = () => {
    document.querySelector('.pp-ico[data-tab="world"]')?.click();
    toast("世界设定：右侧 属性 → 世界设定（区域/背景音乐/天气/雾/重力）");
  };
  // 左上「＋ 添加」→ 聚焦搜索
  const lcAddBtn = $("lcAdd");
  if (lcAddBtn) lcAddBtn.onclick = () => { search.focus(); toast("点击下方方块即可选中建造"); };
  // 右侧导览：模型 / 界面 tab + 搜索过滤
  const hierarchy = $("hierarchy");
  const rpTabs = document.querySelectorAll("#rightPanel .rp-tabs button");
  const treeSearch = $("treeSearch");
  function renderUiTab() {
    hierarchy.innerHTML = "";
    const note = document.createElement("div");
    note.className = "muted"; note.style.cssText = "padding:10px;line-height:1.7;font-size:12px";
    note.innerHTML = "界面编辑器完整复刻规划中。<br>运行模式下可先用脚本控制界面：<br><code>world.say('文本')</code> · <code>player.title({...})</code> · <code>player.dialog({...})</code>";
    hierarchy.appendChild(note);
  }
  if (rpTabs.length >= 2) {
    rpTabs.forEach((t) => {
      t.onclick = () => {
        rpTabs.forEach((x) => x.classList.remove("active"));
        t.classList.add("active");
        if (t.dataset.rp === "ui") renderUiTab();
        else { renderTree(); }
      };
    });
  }
  if (treeSearch) treeSearch.oninput = () => {
    // 确保在模型 tab 下搜索
    const q = (treeSearch.value || "").trim().toLowerCase();
    if (rpTabs.length >= 2 && rpTabs[0].dataset.rp === "model" && !rpTabs[0].classList.contains("active")) rpTabs[0].click();
    hierarchy.querySelectorAll(".tnode.child").forEach((it) => {
      it.style.display = !q || it.textContent.toLowerCase().includes(q) ? "" : "none";
    });
  };
  api.refreshTree = renderTree;
  api.onReload(() => renderTree());
  api.showWorldSettings = () => {
    document.querySelector('.pp-ico[data-tab="world"]')?.click();
    toast("世界设定：区域 / 背景音乐 / 天气 / 雾 / 重力");
  };
  return api;
}

function hex(n) { return "#" + (n >>> 0).toString(16).padStart(6, "0").slice(-6); }
function catName(c) { return CAT_ZH[c] || c; }
function pickFile(accept, cb) { const inp = document.createElement("input"); inp.type = "file"; inp.accept = accept; inp.onchange = () => { if (inp.files[0]) cb(inp.files[0]); }; inp.click(); }
