import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_ROOT = ROOT;
const DEFAULT_PLAY = path.join(ROOT, "play");
const BUILTIN_CLI = path.join(ROOT, "vendor", "boxplay-cli", "boxplay.cjs");
const NODE_MAJOR = Number(String(process.versions.node || "0").split(".")[0]) || 0;
let BUILTIN_VERSION = "";
try { BUILTIN_VERSION = JSON.parse(fs.readFileSync(path.join(path.dirname(BUILTIN_CLI), "package.json"), "utf8")).version || ""; } catch { /* 内置副本被移除 */ }

function cliExec(args) {
  if (process.env.LAOYOU_BOXPLAY_SYSTEM_CLI !== "1" && fs.existsSync(BUILTIN_CLI) && NODE_MAJOR >= 22) {
    return { command: process.execPath, args: [BUILTIN_CLI, ...args], source: "builtin", version: BUILTIN_VERSION };
  }
  return { command: "boxplay", args, source: "system", version: "" };
}

const safeId = (id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(id);
const stamp = () => new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
const clean = (v, max = 120) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function rewriteAssetRefs(value, worldId) {
  if (typeof value === "string") {
    return value
      .replace(new RegExp(`https?://dao3\\.fun/assets/worlds/${worldId}/`, "gi"), "./assets/")
      .replace(new RegExp(`/assets/worlds/${worldId}/`, "gi"), "./assets/")
      .replace(/\/assets\/worlds\/[^/]+\//gi, "./assets/")
      .replace(/\/assets\/racing\/models\//gi, "./assets/models/")
      .replace(/\/assets\/racing\/audio\//gi, "./assets/audio/");
  }
  if (Array.isArray(value)) return value.map((v) => rewriteAssetRefs(v, worldId));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = rewriteAssetRefs(v, worldId);
    return out;
  }
  return value;
}

function parseCliJson(text) {
  const s = String(text || "").trim();
  if (!s) return null;
  try { return JSON.parse(s); } catch { /* CLI 有时先写一行本地化提示 */ }
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a >= 0 && b > a) {
    try { return JSON.parse(s.slice(a, b + 1)); } catch { /* 不是 JSON */ }
  }
  return null;
}

function runCli(args, cwd, { label = "boxplay", timeout = 5 * 60 * 1000 } = {}) {
  return new Promise((resolve) => {
    let out = "", err = "";
    const cli = cliExec(args);
    const child = spawn(cli.command, cli.args, { cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    const take = (chunk, which) => {
      const text = String(chunk);
      if (which === "out") { if (out.length < 1024 * 1024) out += text; }
      else if (err.length < 1024 * 1024) err += text;
    };
    child.stdout.on("data", (c) => take(c, "out"));
    child.stderr.on("data", (c) => take(c, "err"));
    const timer = setTimeout(() => {
      try { child.kill("SIGTERM"); } catch { /* 已退出 */ }
      err += `\n${label} 超时（${Math.round(timeout / 1000)} 秒）`;
    }, timeout);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: 127, stdout: out, stderr: err + "\n" + (e && e.message || e), result: null, args, source: cli.source, version: cli.version });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout: out, stderr: err, result: parseCliJson(out), args, source: cli.source, version: cli.version });
    });
  });
}

function copyDir(src, dst, skip = new Set()) {
  if (!fs.existsSync(src)) return 0;
  fs.mkdirSync(dst, { recursive: true });
  let n = 0;
  for (const e of fs.readdirSync(src, { withTypes: false })) {
    if (skip.has(e)) continue;
    const from = path.join(src, e), to = path.join(dst, e);
    const st = fs.statSync(from);
    if (st.isDirectory()) n += copyDir(from, to, skip);
    else { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); n++; }
  }
  return n;
}

function walk(root, base = root, out = []) {
  if (!fs.existsSync(root)) return out;
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    const p = path.join(root, e.name);
    if (e.isDirectory()) walk(p, base, out);
    else if (e.isFile()) out.push({ abs: p, rel: path.relative(base, p).split(path.sep).join("/") });
  }
  return out;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function writeZip(files) {
  const parts = [], central = [];
  const now = new Date();
  const time = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
  const date = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;
  let offset = 0;
  for (const f of files) {
    const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.data), "utf8");
    const name = Buffer.from(f.name, "utf8");
    const zipped = zlib.deflateRawSync(raw, { level: 6 });
    const body = zipped.length < raw.length ? zipped : raw;
    const method = body === zipped && zipped.length < raw.length ? 8 : 0;
    const crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(method, 8); lh.writeUInt16LE(time, 10); lh.writeUInt16LE(date, 12);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    parts.push(lh, name, body);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(method, 10); ch.writeUInt16LE(time, 12); ch.writeUInt16LE(date, 14);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += lh.length + name.length + body.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, eocd]);
}

export function createBoxPlay({
  root = DEFAULT_ROOT,
  playDir = DEFAULT_PLAY,
  dataRoot,
  worldPath,
  readWorld,
  writeWorld = () => {},
  assetDirs = [],
} = {}) {
  if (!dataRoot || typeof worldPath !== "function" || typeof readWorld !== "function") {
    throw new Error("createBoxPlay 需要 dataRoot / worldPath / readWorld");
  }
  const stageRoot = path.join(dataRoot, "boxplay");
  const exportRoot = path.join(stageRoot, "exports");
  fs.mkdirSync(exportRoot, { recursive: true });
  let playBuild = null;

  const RUNTIME_SOURCES = [
    path.join(root, "play-src"),
    path.join(root, "public", "js"),
    path.join(root, "public", "vendor", "three"),
    path.join(root, "scripts", "build-play.mjs"),
  ];
  function newestSourceMtime() {
    let newest = 0;
    for (const src of RUNTIME_SOURCES) {
      if (!fs.existsSync(src)) continue;
      const st = fs.statSync(src);
      if (st.isFile()) newest = Math.max(newest, st.mtimeMs);
      else for (const f of walk(src)) newest = Math.max(newest, fs.statSync(f.abs).mtimeMs);
    }
    return newest;
  }
  async function ensurePlayBundle() {
    const built = path.join(playDir, "index.html");
    if (fs.existsSync(built) && fs.statSync(built).mtimeMs >= newestSourceMtime()) return;
    if (!playBuild) {
      playBuild = new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [path.join(root, "scripts", "build-play.mjs")], {
          cwd: root, env: process.env, stdio: ["ignore", "pipe", "pipe"],
        });
        let err = "";
        child.stderr.on("data", (c) => { err += String(c); });
        child.on("error", (e) => reject(new Error("无法构建网页运行时：" + (e && e.message || e))));
        child.on("close", (code) => {
          if (code === 0 && fs.existsSync(path.join(playDir, "index.html"))) resolve();
          else reject(new Error("构建网页运行时失败：" + clean(err, 600)));
        });
      }).finally(() => { playBuild = null; });
    }
    return playBuild;
  }

  const unsupportedAsset = /\.(vox|vb|part|lut|fbx|obj|blend|zip|gz)$/i;
  const MODEL_BUDGET = 48 * 1024 * 1024;
  const DATA_URI = /^data:([^;,]*)?;base64,([\s\S]+)$/i;
  const MIME_EXT = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "application/octet-stream": "bin" };

  function externalizeGltf(file) {
    if (!fs.existsSync(file)) return false;
    let json;
    try { json = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return false; }
    let changed = false;
    const dir = path.dirname(file), stem = path.basename(file).replace(/\.gltf$/i, "");
    const bufferBytes = [];
    (json.buffers || []).forEach((buf, i) => {
      const m = DATA_URI.exec(String(buf.uri || ""));
      if (m) {
        const name = `${stem}${json.buffers.length > 1 ? "-" + i : ""}.glb.bin`;
        const bytes = Buffer.from(m[2].replace(/\s/g, ""), "base64");
        fs.writeFileSync(path.join(dir, name), bytes);
        buf.uri = name;
        changed = true;
        bufferBytes[i] = bytes;
      } else if (buf.uri && !/^https?:/i.test(buf.uri)) {
        const p = path.join(dir, path.basename(String(buf.uri)));
        if (fs.existsSync(p)) bufferBytes[i] = fs.readFileSync(p);
      }
    });
    (json.images || []).forEach((img, i) => {
      let bytes = null;
      let ext = MIME_EXT[String(img.mimeType || "").toLowerCase()] || "png";
      const m = DATA_URI.exec(String(img.uri || ""));
      if (m) {
        bytes = Buffer.from(m[2].replace(/\s/g, ""), "base64");
        ext = MIME_EXT[String(m[1] || "").toLowerCase()] || ext;
      } else if (img.bufferView != null) {
        const view = (json.bufferViews || [])[img.bufferView];
        const source = bufferBytes[view?.buffer ?? 0];
        if (view && source) bytes = source.subarray(view.byteOffset || 0, (view.byteOffset || 0) + view.byteLength);
      }
      if (!bytes) return;
      const name = `${stem}-image-${i}.${ext}`;
      fs.writeFileSync(path.join(dir, name), bytes);
      img.uri = name;
      delete img.bufferView;
      changed = true;
    });
    if (changed) fs.writeFileSync(file, JSON.stringify(json));
    return changed;
  }
  const ASSET_EXT = /\.(gltf|glb|bin|json|vox|vb|fbx|obj|blend)$/i;
  const baseName = (v) => path.basename(String(v || "")).replace(ASSET_EXT, "");
  const escapeRe = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  function referencedAssets(meta) {
    const models = new Set((meta.meshNames || []).map(baseName));
    for (const e of meta.entities || []) {
      for (const k of ["mesh", "meshName"]) if (e && e[k]) models.add(baseName(e[k]));
    }
    const list = (key) => new Set((meta[key] || []).map((v) => path.basename(String(v))));
    return { models, audio: list("audioNames"), picture: list("pictureNames"), lut: list("lutNames"), part: list("partNames") };
  }

  function copyWorldAssets(worldId, buildDir, meta, forceCompact = false) {
    const refs = referencedAssets(meta);
    const copied = { models: [], audio: [], picture: [], lut: [], part: [], misc: [], compact: false, skipped: 0, missingModels: [] };
    const seen = new Set();
    const allModelFiles = new Map();
    for (const base of assetDirs) {
      for (const f of walk(path.join(base, worldId, "models"))) {
        const rel = f.rel.replace(/\\/g, "/");
        const stem = baseName(rel);
        const byName = allModelFiles.get(stem) || {};
        byName[path.extname(rel).toLowerCase()] = f;
        allModelFiles.set(stem, byName);
      }
    }
    let gltfBytes = 0;
    for (const stem of refs.models) {
      const files = allModelFiles.get(stem);
      if (!files) continue;
      for (const ext of [".gltf", ".glb"]) if (files[ext]) gltfBytes += fs.statSync(files[ext].abs).size;
    }
    copied.compact = forceCompact || gltfBytes > MODEL_BUDGET;
    // 紧凑模式 .bin 总量远低于预算：整目录复制，脚本动态拼出的模型名也能找到资产。
    const modelFiles = copied.compact ? allModelFiles
      : new Map([...allModelFiles].filter(([stem]) => refs.models.has(stem)));
    const put = (f, kind, file) => {
      if (!f || seen.has(f.abs)) return;
      const dst = path.join(buildDir, "assets", kind, file);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(f.abs, dst);
      copied[kind].push(file);
      seen.add(f.abs);
    };
    for (const [stem, files] of modelFiles) {
      const hasGltf = files[".gltf"] || files[".glb"];
      if (copied.compact || !hasGltf) {
        put(files[".bin"], "models", stem + ".bin");
        put(files[".json"], "models", stem + ".json");
        if (!files[".bin"]) for (const ext of [".gltf", ".glb"]) put(files[ext], "models", stem + ext);
      } else {
        for (const ext of [".gltf", ".glb"]) put(files[ext], "models", stem + ext);
      }
      if (!hasGltf && !files[".bin"]) copied.missingModels.push(stem);
    }
    for (const stem of refs.models) if (!allModelFiles.has(stem)) copied.missingModels.push(stem);
    copied.missingModels = [...new Set(copied.missingModels)].sort();
    for (const name of copied.models) if (/\.gltf$/i.test(name)) externalizeGltf(path.join(buildDir, "assets", "models", name));
    for (const base of assetDirs) {
      for (const f of walk(path.join(base, worldId))) {
        const rel = f.rel.replace(/\\/g, "/");
        if (unsupportedAsset.test(rel) || rel.startsWith("models/")) continue;
        const file = path.basename(rel);
        const first = rel.split("/")[0].toLowerCase();
        const want = first === "audio" || (refs[first] && refs[first].has(path.basename(rel)));
        if (!file || !want) { copied.skipped++; continue; }
        put(f, first, file);
      }
    }
    if (copied.audio.length) {
      const idx = path.join(buildDir, "assets", "audio", "index.json");
      let names = [];
      try { names = JSON.parse(fs.readFileSync(idx, "utf8")); } catch { /* 旧包可能没有索引 */ }
      names = [...new Set([...(Array.isArray(names) ? names.filter((n) => typeof n === "string" && n.length < 200) : []), ...copied.audio])];
      fs.writeFileSync(idx, JSON.stringify(names, null, 2));
    }
    return copied;
  }

  function asciiRenameAssets(buildDir) {
    const assetRoot = path.join(buildDir, "assets");
    if (!fs.existsSync(assetRoot)) return { renamed: 0, map: {} };
    const files = walk(assetRoot).filter((f) => !/index\.json$/i.test(f.rel));
    const groups = new Map();
    for (const f of files) {
      const kind = f.rel.split("/")[0] || "misc";
      const base = path.basename(f.rel);
      const stem = baseName(base);
      const root = stem.replace(/-image-\d+$/i, "").replace(/\.glb$/i, "");
      const key = kind + "/" + root;
      const group = groups.get(key) || { kind, root, files: [] };
      group.files.push(f);
      groups.set(key, group);
    }
    const prefixes = { models: "m", audio: "a", picture: "p", lut: "l", part: "t", misc: "x" };
    const counters = { models: 0, audio: 0, picture: 0, lut: 0, part: 0, misc: 0 };
    const rename = new Map();
    const alias = new Map();
    let renamed = 0;
    for (const group of groups.values()) {
      const ascii = /^[\x20-\x7e]+$/.test(group.root);
      const newStem = ascii ? group.root : `${prefixes[group.kind] || "x"}${String(++counters[group.kind]).padStart(4, "0")}`;
      for (const f of group.files) {
        const base = path.basename(f.rel), ext = path.extname(base), stem = baseName(base);
        let target = base;
        if (!ascii) {
          const image = stem.match(/(-image-\d+)$/i);
          target = image ? newStem + image[1] + ext : stem.endsWith(".glb") ? newStem + ".glb" + ext : newStem + ext;
          fs.renameSync(f.abs, path.join(path.dirname(f.abs), target));
          renamed++;
        }
        rename.set(base, target);
        if (stem !== target && !rename.has(stem)) rename.set(stem, baseName(target));
        if (group.kind === "models" && /\.glb$/i.test(stem)) {
          const gltfTarget = group.files.find((x) => new RegExp(`^${escapeRe(newStem)}\\.gltf$`, "i").test(path.basename(x.rel)));
          if (gltfTarget) alias.set(stem + ".glb", baseName(path.basename(gltfTarget.rel)));
        }
      }
    }
    const apply = (text) => {
      let out = text;
      const entries = [...rename.entries()].sort((a, b) => b[0].length - a[0].length);
      for (const [from, to] of entries) out = out.split(from).join(to);
      for (const [from, to] of alias.entries()) out = out.split(from).join(to);
      return out;
    };
    const worldFile = path.join(buildDir, "world.json");
    if (fs.existsSync(worldFile)) fs.writeFileSync(worldFile, apply(fs.readFileSync(worldFile, "utf8")));
    for (const f of walk(assetRoot)) {
      if (!/\.(gltf|json)$/i.test(f.rel)) continue;
      const text = fs.readFileSync(f.abs, "utf8");
      const next = apply(text);
      if (next !== text) fs.writeFileSync(f.abs, next);
    }
    return { renamed, map: Object.fromEntries(rename), alias: Object.fromEntries(alias) };
  }

  async function buildProject({ id, title, description, notes, workId, publish = false, compact = false } = {}) {
    if (!safeId(id)) throw new Error("世界 ID 不合法");
    const source = worldPath(id);
    if (!fs.existsSync(source)) throw new Error("世界不存在");
    const payload = readWorld(id);
    if (!payload) throw new Error("世界存档读取失败");
    await ensurePlayBundle();

    const meta = payload.meta || {};
    const name = clean(title || meta.displayName || meta.name || id, 80) || id;
    let desc = clean(description || meta.description || "", 500);
    if (desc.length < 20) desc = (desc ? desc + " · " : "") + "体素世界、脚本与实体在浏览器里真实运行。";
    const projectDir = path.join(stageRoot, id);
    const buildDir = path.join(projectDir, "dist");
    fs.rmSync(buildDir, { recursive: true, force: true });
    fs.mkdirSync(buildDir, { recursive: true });
    copyDir(playDir, buildDir, new Set(["world.json.gz", ".nojekyll"]));
    for (const f of walk(buildDir)) {
      const ext = path.extname(f.rel).toLowerCase();
      if (!ext || [".md", ".vox", ".vb", ".part", ".lut", ".fbx", ".obj", ".blend"].includes(ext)) fs.unlinkSync(f.abs);
    }
    // BoxPlay 的静态产物不接受 .gz；play.js 本来就按首字节判断是否需要解压，
    // 所以导出时改成未压缩 JSON，并把入口常量一起改写。
    const exportedPayload = rewriteAssetRefs(JSON.parse(zlib.gunzipSync(fs.readFileSync(source)).toString("utf8")), id);
    exportedPayload.meta = exportedPayload.meta || {};
    exportedPayload.meta.assetRoot = "./assets/models/";
    exportedPayload.meta.pictureRoot = "./assets/";
    exportedPayload.meta.audioRoot = "./assets/audio/";
    fs.writeFileSync(path.join(buildDir, "world.json"), JSON.stringify(exportedPayload));
    const playJs = path.join(buildDir, "js", "play.js");
    if (fs.existsSync(playJs)) {
      const code = fs.readFileSync(playJs, "utf8");
      let next = code.replace(/(const\s+WORLD_URL\s*=\s*["'])\.\/world\.json\.gz(["'])/, "$1./world.json$2");
      if (next === code) throw new Error("网页运行时入口没有找到 WORLD_URL，无法改写为 BoxPlay 静态资源");
      next = next
        .replace(/const\s+mapName\s*=\s*state\.meta\.name\s*\|\|\s*["']赛车模板["'];/, 'const mapName = state.meta.displayName || state.meta.name || "BoxPlay 作品";')
        .replace(/\$\("bbMap"\)\.textContent\s*=\s*mapName\s*\+\s*["'] · 在线体验["'];/, '$("bbMap").textContent = mapName + " · BoxPlay";')
        .replace(/document\.title\s*=\s*mapName\s*\+\s*["'] · 在线体验版 · 老攸元宇宙["'];/, 'document.title = mapName + " · BoxPlay";')
        .replace(/loader\.parse\(buf,\s*["'][^"']*["']/, 'loader.parse(buf, MODEL_BASE');
      fs.writeFileSync(playJs, next);
    }

    const noticesPath = path.join(root, "THIRD_PARTY_NOTICES.md");
    const noticesText = [
      `${name} · BoxPlay 网页项目 版权与来源声明`,
      "",
      "本导出项目由老攸元宇宙（dao3复刻）生成。运行时代码按 Apache-2.0 随项目提供；",
      "内置 BoxPlay CLI 的许可状态见下方原文件（UNLICENSED），使用它受 BoxPlay 服务条款约束。",
      "地图中来自官方公开素材包的模型、音效与地图数据著作权归 box3lab / 神岛实验室所有，",
      "需要使用者自行确认有权获取与使用，本项目不主张其著作权。",
      "",
      "----------------------------------------------------------------",
      "",
      fs.existsSync(noticesPath) ? fs.readFileSync(noticesPath, "utf8") : "",
    ].join("\n");
    fs.writeFileSync(path.join(buildDir, "THIRD_PARTY_NOTICES.txt"), noticesText);
    fs.writeFileSync(path.join(projectDir, "THIRD_PARTY_NOTICES.txt"), noticesText);

    const index = path.join(buildDir, "index.html");
    if (fs.existsSync(index)) {
      let html = fs.readFileSync(index, "utf8")
        .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(name)} · BoxPlay</title>`)
        .replace(/<meta name="description"[^>]*>/i, `<meta name="description" content="${escapeHtml(name)}：体素世界、脚本与实体在浏览器里真实运行。"/>`)
        .replace(/赛车模板/g, escapeHtml(name))
        .replace(/在线体验版/g, "BoxPlay")
        .replace(/(<a[^>]+>源码仓库<\/a>)/, '$1<a href="./THIRD_PARTY_NOTICES.txt" target="_blank" rel="noopener">版权声明</a>');
      fs.writeFileSync(index, html);
    }
    const assets = copyWorldAssets(id, buildDir, meta, compact);
    const compactMode = assets.compact || !!compact;
    for (const f of walk(path.join(buildDir, "assets", "models"))) {
      if (/\.gltf$/i.test(f.rel)) externalizeGltf(f.abs);
    }
    const modelDir = path.join(buildDir, "assets", "models");
    const modelFiles = walk(modelDir).map((f) => f.rel);
    const bufferFiles = new Set();
    for (const f of modelFiles.filter((name) => /\.gltf$/i.test(name))) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(modelDir, f), "utf8"));
        for (const b of j.buffers || []) if (b.uri && !b.uri.startsWith("data:")) bufferFiles.add(path.basename(String(b.uri)));
      } catch { /* 索引只用于避免无用请求 */ }
    }
    fs.writeFileSync(path.join(modelDir, "index.json"), JSON.stringify({
      gltf: [...new Set(modelFiles.filter((f) => /\.gltf$/i.test(f)).map((f) => baseName(f)))].sort(),
      bin: [...new Set(modelFiles.filter((f) => /\.bin$/i.test(f) && !bufferFiles.has(path.basename(f))).map((f) => baseName(f)))].sort(),
    }));
    if (compactMode) {
      if (!fs.existsSync(playJs) || !fs.readFileSync(playJs, "utf8").includes("box-model.js")) {
        throw new Error("紧凑模型模式需要最新版网页运行时；请先运行 npm run build:play");
      }
      const decoder = path.join(buildDir, "vendor", "box-model-decoder.js");
      fs.mkdirSync(path.dirname(decoder), { recursive: true });
      fs.copyFileSync(path.join(root, "public", "vendor", "box-model-decoder.js"), decoder);
    }
    const renamedAssets = asciiRenameAssets(buildDir);

    let cfg = {};
    const cfgPath = path.join(projectDir, "boxplay.json");
    try { cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8")); } catch { /* 新工程 */ }
    const linkedWork = clean(workId || meta.boxplayWorkId || cfg.workId, 80);
    const next = {
      ...cfg,
      $schema: cfg.$schema || "./node_modules/@boxplay/sdk/schema.json",
      schemaVersion: 1,
      outputDir: "dist",
      entry: "index.html",
      capabilities: { ...(cfg.capabilities || {}), storage: true },
      metadata: {
        ...(cfg.metadata || {}),
        title: name,
        description: desc || (cfg.metadata && cfg.metadata.description) || "老攸元宇宙地图：体素、脚本与实体在浏览器里真实运行。",
        tags: (cfg.metadata && cfg.metadata.tags) || ["voxel", "metaverse", "dao3", "box3"],
      },
    };
    if (linkedWork) next.workId = linkedWork;
    else delete next.workId;
    if (clean(notes)) next.releaseNotes = clean(notes, 500);
    fs.writeFileSync(cfgPath, JSON.stringify(next, null, 2) + "\n");

    const pkg = {
      name: "laoyou-boxplay-" + id.toLowerCase(),
      version: "1.0.0",
      private: true,
      type: "module",
      description: "老攸元宇宙导出的 BoxPlay 网页项目",
      scripts: {
        build: "node -e \"console.log('静态网页项目已就绪')\"",
        dev: "boxplay dev dist",
        check: "boxplay check dist",
        upload: "boxplay upload dist",
      },
    };
    fs.writeFileSync(path.join(projectDir, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
    fs.writeFileSync(path.join(projectDir, "README.txt"), [
      "BoxPlay 网页项目",
      "",
      "目录说明：",
      "  boxplay.json  BoxPlay 工程配置与作品绑定",
      "  dist/         可直接上传的浏览器产物",
      "  dist/world.json     当前世界的体素、实体、脚本与元数据",
      "",
      "本机命令：",
      "  boxplay check dist",
      "  boxplay dev dist",
      "  boxplay upload dist",
      "",
      "首次上传会创建私有作品并要求网页确认；首次发布请在 BoxPlay 作品页完成。",
      "已有公开作品可在编辑器的“发布到 BoxPlay”里勾选发布更新。",
      "",
    ].join("\n"));

    const diagnostics = [];
    if (compactMode) diagnostics.push({ code: "COMPACT_MODE", message: "模型总量超过 BoxPlay 预算，已使用 .bin + .json 紧凑格式" });
    if (assets.missingModels.length) diagnostics.push({ code: "MISSING_MODELS", message: `${assets.missingModels.length} 个引用模型没有找到资产：${assets.missingModels.slice(0, 8).join("、")}`, models: assets.missingModels });
    if (renamedAssets.renamed) diagnostics.push({ code: "ASCII_ASSETS", message: `${renamedAssets.renamed} 个资源改为 ASCII 安全名，已同步改写全部引用` });
    return { projectDir, buildDir, workId: linkedWork || "", title: name, assets, compact: compactMode, diagnostics, bytes: fs.statSync(path.join(buildDir, "world.json")).size };
  }

  function checkProject(projectDir, notes) {
    const args = ["check", "./dist"];
    if (clean(notes)) args.push("--notes", clean(notes, 500));
    return runCli(args, projectDir, { label: "boxplay check" });
  }

  function uploadProject(projectDir, { notes, publish = false, workId } = {}) {
    const linked = clean(workId, 80);
    const args = ["upload", "./dist"];
    if (linked) args.push("--project", linked);
    if (publish && linked) args.push("--publish");
    if (clean(notes)) args.push("--notes", clean(notes, 500));
    return runCli(args, projectDir, { label: "boxplay upload", timeout: 8 * 60 * 1000 });
  }

  async function status() {
    const r = await runCli(["status"], root, { label: "boxplay status", timeout: 30000 });
    return { ...r, cliSource: r.source, cliVersion: r.version || BUILTIN_VERSION, nodeMajor: NODE_MAJOR };
  }

  const loginSessions = new Map();
  function loginSnapshot(id) {
    const s = loginSessions.get(id);
    if (!s) return null;
    return { id: s.id, url: s.url, code: s.code, lines: s.lines.slice(-12), done: s.done, ok: s.ok, startedAt: s.startedAt };
  }
  function startLogin({ site = "" } = {}) {
    for (const [id, s] of loginSessions) if (Date.now() - s.startedAt > 30 * 60 * 1000) loginSessions.delete(id);
    const id = crypto.randomUUID();
    const args = ["login", ...(site ? ["--site", site] : [])];
    const cli = cliExec(args);
    const child = spawn(cli.command, cli.args, {
      cwd: root, env: { ...process.env, BOXPLAY_NO_OPEN: "1" }, stdio: ["ignore", "pipe", "pipe"],
    });
    const session = { id, child, lines: [], url: "", code: "", done: false, ok: false, startedAt: Date.now() };
    loginSessions.set(id, session);
    const scan = (chunk) => {
      const text = String(chunk);
      for (const line of text.split(/\r?\n/).filter(Boolean)) {
        session.lines.push(clean(line, 500));
        if (!session.url) {
          const url = line.match(/https?:\/\/[^\s，,]+/);
          if (url) session.url = url[0].replace(/[.。]+$/, "");
        }
        if (!session.code) {
          const code = line.match(/(?:验证码|verification code)[^\d]{0,12}(\d{6})/i);
          if (code) session.code = code[1];
        }
      }
    };
    child.stdout.on("data", scan);
    child.stderr.on("data", scan);
    child.on("error", (e) => { session.lines.push("启动失败：" + (e && e.message || e)); session.done = true; });
    child.on("close", (code) => {
      session.done = true;
      session.ok = code === 0;
      session.lines.push(session.ok ? "BoxPlay CLI 已登录。" : `登录进程退出（${code}）`);
    });
    return { id, url: session.url, code: session.code };
  }
  function cancelLogin(id) {
    const s = loginSessions.get(id);
    if (!s) return false;
    try { s.child.kill("SIGTERM"); } catch { /* 已退出 */ }
    s.done = true;
    return true;
  }
  function logout() {
    return runCli(["logout"], root, { label: "boxplay logout", timeout: 60000 });
  }
  function linkWork(projectDir, workId) {
    return runCli(["link", clean(workId, 80)], projectDir, { label: "boxplay link", timeout: 60000 });
  }
  async function generateCover(projectDir, { title, description } = {}) {
    const args = ["cover", clean(title || "BoxPlay 作品", 80), "--out", "dist/cover.webp"];
    if (clean(description)) args.push("--description", clean(description, 500));
    const r = await runCli(args, projectDir, { label: "boxplay cover", timeout: 180000 });
    if (r.code === 0) {
      const cover = path.join(projectDir, "dist", "cover.webp");
      if (fs.existsSync(cover)) {
        const cfgPath = path.join(projectDir, "boxplay.json");
        try {
          const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
          cfg.metadata = cfg.metadata || {};
          cfg.metadata.cover = "cover.webp";
          fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n");
        } catch { /* CLI 已生成封面，配置更新失败也要把文件交给用户 */ }
      }
    }
    return r;
  }

  function exportZip({ projectDir, id, title }) {
    const files = walk(projectDir).map((f) => ({ name: `boxplay-${id}/${f.rel}`, data: fs.readFileSync(f.abs) }));
    const target = path.join(exportRoot, `boxplay-${id}-${stamp()}.zip`);
    fs.writeFileSync(target, writeZip(files));
    const old = fs.readdirSync(exportRoot).filter((n) => /^boxplay-.*\.zip$/.test(n)).sort();
    for (const n of old.slice(0, Math.max(0, old.length - 8))) {
      try { fs.unlinkSync(path.join(exportRoot, n)); } catch { /* 只清自己生成的包 */ }
    }
    return { file: target, name: path.basename(target), bytes: fs.statSync(target).size, files: files.length, title };
  }

  async function exportBundle({ ids = [], title = "BoxPlay 项目集" }) {
    const files = [];
    const built = [];
    for (const id of ids.slice(0, 24)) {
      if (!safeId(id)) continue;
      const b = await buildProject({ id, title });
      built.push({ id, title: b.title, workId: b.workId });
      for (const f of walk(b.projectDir)) files.push({ name: `boxplay-suite/${id}/${f.rel}`, data: fs.readFileSync(f.abs) });
    }
    const target = path.join(exportRoot, `boxplay-suite-${stamp()}.zip`);
    fs.writeFileSync(target, writeZip(files));
    return { file: target, name: path.basename(target), bytes: fs.statSync(target).size, files: files.length, projects: built };
  }

  const COMMAND_CATALOG = [
    { id: "status", group: "账号", label: "登录状态", path: "status", cwd: "root", hint: "显示登录状态、站点与工程关联", args: [] },
    { id: "login", group: "账号", label: "设备登录", path: "login", cwd: "root", hint: "用设备码授权本机 CLI；账号面板里有轮询界面", args: [{ key: "site", label: "站点 URL", type: "text" }] },
    { id: "logout", group: "账号", label: "退出登录", path: "logout", cwd: "root", hint: "撤销本机设备授权并删除本地凭据", args: [] },
    { id: "link", group: "账号", label: "关联作品", path: "link", cwd: "project", hint: "把当前工程绑定到已有 BoxPlay 作品", args: [{ key: "workId", label: "作品 ID", type: "flag" }] },
    { id: "inspect", group: "项目", label: "识别工程", path: "inspect", cwd: "project", hint: "检测框架、构建目录、元数据与素材预算", args: [{ key: "target", label: "目标（目录或 ZIP）", type: "path", default: "./dist" }] },
    { id: "check", group: "项目", label: "检查构建", path: "check", cwd: "project", hint: "检查入口、资源、封面、平台能力；--online 需要登录", args: [{ key: "target", label: "目标", type: "path", default: "./dist" }, { key: "online", label: "联网检查权限", type: "bool" }, { key: "project", label: "作品 ID", type: "flag" }, { key: "notes", label: "说明", type: "flag" }] },
    { id: "sdk", group: "项目", label: "安装 / 更新 SDK", path: "sdk", cwd: "project", hint: "写入 @boxplay/sdk 与 schema 配置", args: [{ key: "box3", label: "同时安装 Box3 场景库", type: "bool" }, { key: "site", label: "站点 URL", type: "text" }] },
    { id: "dev", group: "项目", label: "CLI 本地预览", path: "dev", cwd: "project", long: true, hint: "启动带侧栏的预览服务，可停止", args: [{ key: "target", label: "目标", type: "path", default: "./dist" }, { key: "scene", label: "场景 ID", type: "text" }, { key: "with", label: "平台能力", type: "csv" }, { key: "players", label: "测试玩家数 1-8", type: "number" }, { key: "noInspector", label: "隐藏侧栏", type: "bool" }, { key: "project", label: "作品 ID", type: "text" }] },
    { id: "upload", group: "项目", label: "上传构建", path: "upload", cwd: "project", hint: "首次上传建私有作品；勾选发布更新才加 --publish", args: [{ key: "target", label: "目标", type: "path", default: "./dist" }, { key: "project", label: "作品 ID", type: "flag" }, { key: "ci", label: "CI 平台（github/gitee）", type: "flag" }, { key: "publish", label: "发布公开更新", type: "bool" }, { key: "notes", label: "更新说明", type: "flag" }] },
    { id: "cover", group: "项目", label: "生成封面", path: "cover", cwd: "project", hint: "CLI 在线生成 768×1024 WebP，消耗账号每日额度", args: [{ key: "title", label: "标题", type: "text" }, { key: "description", label: "简介", type: "text" }, { key: "dimension", label: "维度", type: "enum", options: ["", "2d", "3d"] }, { key: "out", label: "输出路径", type: "path", default: "dist/cover.webp" }] },
    { id: "doctor", group: "工具", label: "工具链体检", path: "doctor", cwd: "root", hint: "对比 CLI、SDK、预览协议与 Skills 版本", args: [{ key: "online", label: "同时比对线上版本", type: "bool" }, { key: "site", label: "站点 URL", type: "text" }] },
    { id: "check-update", group: "工具", label: "检查 CLI 更新", path: "check-update", cwd: "root", hint: "只报告线上最新版与更新命令，不自动改文件", args: [{ key: "site", label: "站点 URL", type: "text" }] },
    { id: "setup", group: "工具", label: "安装 CLI / Skills / MCP", path: "setup", cwd: "root", hint: "会把共享 Skills、MCP 配置与全局 boxplay 命令写到用户目录", args: [] },
    { id: "delivery", group: "自动化", label: "CI 交付配置", path: "delivery", cwd: "project", hint: "读取 boxplay.json 的 delivery 并同步仓库工作流", args: [{ key: "action", label: "动作", type: "enum", options: ["", "rotate", "revoke"] }, { key: "project", label: "作品 ID", type: "text" }] },
    { id: "mcp", group: "自动化", label: "启动 MCP 服务", path: "mcp", cwd: "root", long: true, hint: "给 AI 助手提供项目检查、预览、封面与素材工具", args: [{ key: "site", label: "站点 URL", type: "text" }] },
    { id: "assets-search", group: "素材", label: "搜索素材", path: "assets search", cwd: "project", hint: "搜索画廊或个人素材库", args: [{ key: "keywords", label: "关键词", type: "text" }, { key: "scope", label: "范围", type: "enum", options: ["", "gallery", "mine"] }, { key: "category", label: "分类 ID", type: "text" }, { key: "limit", label: "数量 1-18", type: "number" }, { key: "cursor", label: "游标", type: "text" }] },
    { id: "assets-add", group: "素材", label: "添加素材", path: "assets add", cwd: "project", hint: "按 ID 取回 GLB 并记录作者与校验和", args: [{ key: "id", label: "素材 ID", type: "text" }, { key: "out", label: "输出 GLB", type: "path", default: "assets/model.glb" }] },
    { id: "assets-download", group: "素材", label: "下载素材", path: "assets download", cwd: "project", hint: "只下载 GLB，不写项目清单", args: [{ key: "id", label: "素材 ID", type: "text" }, { key: "out", label: "输出 GLB", type: "path", default: "assets/model.glb" }] },
    { id: "voxa-build", group: "Voxa", label: "构建模型", path: "voxa build", cwd: "project", hint: "从 model.json 生成可编辑 voxaproject", args: [{ key: "name", label: "模型名", type: "text" }, { key: "model", label: "model.json 路径", type: "path", default: "model.json" }] },
    { id: "voxa-inspect", group: "Voxa", label: "查看模型", path: "voxa inspect", cwd: "project", hint: "读取本地 Voxa 工程信息", args: [{ key: "name", label: "模型名", type: "text" }] },
    { id: "voxa-preview", group: "Voxa", label: "预览模型", path: "voxa preview", cwd: "project", hint: "首次运行会安装并缓存图像处理工具", args: [{ key: "name", label: "模型名", type: "text" }, { key: "motion", label: "动作 ID", type: "text" }, { key: "time", label: "时间点（秒）", type: "number" }] },
    { id: "voxa-export", group: "Voxa", label: "导出模型", path: "voxa export", cwd: "project", hint: "导出 .voxaproject 与/或 GLB", args: [{ key: "name", label: "模型名", type: "text" }, { key: "out", label: "voxaproject 路径", type: "path" }, { key: "glb", label: "GLB 路径", type: "path" }] },
    { id: "voxa-upload", group: "Voxa", label: "上传模型", path: "voxa upload", cwd: "project", hint: "公开/私有上传或更新已有模型", args: [{ key: "name", label: "模型名", type: "text" }, { key: "visibility", label: "可见性", type: "enum", options: ["", "public", "private"] }, { key: "update", label: "更新模型 ID", type: "text" }, { key: "category", label: "分类", type: "enum", options: ["", "character", "prop", "vehicle", "building", "scene", "other"] }] },
  ];
  const commandCatalog = () => COMMAND_CATALOG.map(({ path: _path, cwd: _cwd, long: _long, args, ...rest }) => ({ ...rest, args: args.map((a) => ({ ...a })), long: !!_long }));

  const safeText = (v, max = 500) => clean(v, max);
  function safePath(v, fallback = "") {
    const s = safeText(v || fallback, 300);
    if (!s || s.includes("..") || s.includes("\\") || /[<>:"|?*\u0000-\u001f]/.test(s)) throw new Error("路径不合法：" + s);
    return s;
  }
  function commandArgs(cmd, values = {}) {
    const args = cmd.path.split(" ").filter(Boolean);
    for (const def of cmd.args) {
      const raw = values[def.key];
      if (def.type === "bool") { if (raw) args.push("--" + def.key.replace(/([A-Z])/g, "-$1").toLowerCase()); continue; }
      if (def.type === "flag") continue;
      const v = raw === undefined || raw === "" ? def.default : raw;
      if (v === undefined || v === null || v === "") continue;
      if (def.type === "path") args.push(safePath(v, def.default));
      else if (def.type === "number") {
        const n = Math.max(Number(def.key === "players" ? 1 : 1), Math.min(Number(def.key === "limit" ? 18 : 9999), Number(v) || 0));
        args.push(String(n));
      } else if (def.type === "enum") {
        if (!def.options.includes(String(v))) throw new Error(def.label + " 取值不合法");
        if (v) args.push(String(v));
      } else if (def.type === "csv") {
        const list = String(v).split(/[,，]/).map((x) => x.trim()).filter((x) => /^(user|storage|leaderboards|multiplayer)$/.test(x));
        if (list.length) args.push("--with", list.join(","));
      } else args.push(safeText(v, def.key === "notes" ? 500 : 200));
    }
    if (cmd.id === "check") {
      if (safeText(values.project, 80)) args.push("--project", safeText(values.project, 80));
      if (safeText(values.notes, 500)) args.push("--notes", safeText(values.notes, 500));
    }
    if (cmd.id === "upload") {
      if (safeText(values.project, 80)) args.push("--project", safeText(values.project, 80));
      if (safeText(values.ci, 10)) args.push("--ci", safeText(values.ci, 10));
      if (safeText(values.notes, 500)) args.push("--notes", safeText(values.notes, 500));
    }
    return args;
  }
  function commandCwd(cmd, worldId) {
    if (cmd.cwd === "root") return root;
    return path.join(stageRoot, safeId(worldId) ? worldId : "_console");
  }

  const processSessions = new Map();
  function processSnapshot(id) {
    const s = processSessions.get(id);
    if (!s) return null;
    return { id: s.id, kind: s.kind, lines: s.lines.slice(-40), url: s.url, done: s.done, ok: s.ok, startedAt: s.startedAt };
  }
  function startProcessSession(kind, args, cwd, envExtra = {}) {
    for (const [id, s] of processSessions) if (Date.now() - s.startedAt > 60 * 60 * 1000) processSessions.delete(id);
    const id = crypto.randomUUID();
    const cli = cliExec(args);
    const child = spawn(cli.command, cli.args, { cwd, env: { ...process.env, BOXPLAY_NO_OPEN: "1", ...envExtra }, stdio: ["ignore", "pipe", "pipe"] });
    const s = { id, kind, child, lines: [], url: "", done: false, ok: false, startedAt: Date.now() };
    processSessions.set(id, s);
    const scan = (chunk) => {
      for (const line of String(chunk).split(/\r?\n/).filter(Boolean)) {
        s.lines.push(clean(line, 500));
        if (!s.url) {
          const url = line.match(/https?:\/\/[^\s，,]+/);
          if (url) s.url = url[0].replace(/[.。]+$/, "");
        }
      }
    };
    child.stdout.on("data", scan);
    child.stderr.on("data", scan);
    child.on("error", (e) => { s.lines.push("启动失败：" + (e && e.message || e)); s.done = true; });
    child.on("close", (code) => { s.done = true; s.ok = code === 0; s.lines.push(s.ok ? "命令结束（成功）" : `命令退出（${code}）`); });
    return { id, kind, url: s.url };
  }
  function stopProcessSession(id) {
    const s = processSessions.get(id);
    if (!s) return false;
    try { s.child.kill("SIGTERM"); } catch { /* 已退出 */ }
    s.done = true;
    return true;
  }

  async function runCommand({ command, values = {}, worldId = "" } = {}) {
    const cmd = COMMAND_CATALOG.find((c) => c.id === command);
    if (!cmd) throw new Error("未知 BoxPlay 命令：" + command);
    if (cmd.id === "status") return status();
    if (cmd.id === "logout") return logout();
    if (cmd.id === "login") return startLogin({ site: safeText(values.site, 300) });
    if (cmd.id === "link") {
      const workId = safeText(values.workId, 80);
      if (!safeId(worldId) || !/^[a-f0-9-]{36}$/i.test(workId)) throw new Error("世界 ID 或作品 ID 不合法");
      const built = await buildProject({ id: worldId });
      const r = await linkWork(built.projectDir, workId);
      if (r.code === 0) {
        const fresh = readWorld(worldId) || {};
        fresh.meta = fresh.meta || {};
        fresh.meta.boxplayWorkId = workId;
        writeWorld(worldId, fresh);
      }
      return r;
    }
    let cwd = commandCwd(cmd, worldId);
    if (cmd.cwd === "project") {
      if (!safeId(worldId)) throw new Error("这个命令需要一个本地世界");
      const built = await buildProject({ id: worldId });
      cwd = built.projectDir;
    }
    if (cmd.id === "cover") {
      const r = await generateCover(cwd, { title: values.title || clean(readWorld(worldId)?.meta?.displayName || "", 80), description: values.description });
      return { ...r, coverUrl: fs.existsSync(path.join(cwd, "dist", "cover.webp")) ? `/boxplay/preview/${worldId}/cover.webp` : "" };
    }
    const args = commandArgs(cmd, values);
    if (cmd.long) return startProcessSession(cmd.id, args, cwd);
    return runCli(args, cwd, { label: "boxplay " + cmd.path, timeout: cmd.id === "setup" ? 5 * 60 * 1000 : 4 * 60 * 1000 });
  }

  function importBoxProjectFile({ name, bytes, values = {} }) {
    const base = path.basename(String(name || "upload.boxproject"));
    if (!/\.boxproject$/i.test(base) || base.length > 200) throw new Error("只接受 .boxproject 文件");
    const importDir = path.join(stageRoot, "imports");
    fs.mkdirSync(importDir, { recursive: true });
    const file = path.join(importDir, base.replace(/[^\w.\-()[\]\u4e00-\u9fa5]/g, "_"));
    fs.writeFileSync(file, Buffer.from(bytes));
    const out = path.join(importDir, path.basename(file, ".boxproject") + "-" + stamp());
    const args = ["import", file, "--out", out];
    if (values.listMaps) args.push("--list-maps");
    if (Array.isArray(values.maps)) for (const m of values.maps.slice(0, 12)) if (/^[\w-]{1,64}$/.test(String(m))) args.push("--map", String(m));
    if (safeText(values.entryMap, 64)) args.push("--entry-map", safeText(values.entryMap, 64));
    if (safeText(values.blockSchema, 20)) args.push("--block-schema", safeText(values.blockSchema, 20));
    if (values.allowMissingTerrain) args.push("--allow-missing-terrain");
    if (safeText(values.site, 300)) args.push("--site", safeText(values.site, 300));
    const r = runCli(args, root, { label: "boxplay import", timeout: 10 * 60 * 1000 });
    return { result: r, outDir: out, files: walk(out).slice(0, 500).map((f) => f.rel) };
  }

  return {
    stageRoot, exportRoot, buildProject, checkProject, uploadProject, status, exportZip, exportBundle,
    startLogin, loginSnapshot, cancelLogin, logout, linkWork, generateCover,
    commandCatalog, runCommand, processSnapshot, stopProcessSession, importBoxProjectFile,
    cliInfo: () => cliExec([]),
    readWorkId(projectDir) {
      try { return clean(JSON.parse(fs.readFileSync(path.join(projectDir, "boxplay.json"), "utf8")).workId, 80); }
      catch { return ""; }
    },
  };
}
