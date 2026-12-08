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
  assetDirs = [],
} = {}) {
  if (!dataRoot || typeof worldPath !== "function" || typeof readWorld !== "function") {
    throw new Error("createBoxPlay 需要 dataRoot / worldPath / readWorld");
  }
  const stageRoot = path.join(dataRoot, "boxplay");
  const exportRoot = path.join(stageRoot, "exports");
  fs.mkdirSync(exportRoot, { recursive: true });
  let playBuild = null;

  async function ensurePlayBundle() {
    if (fs.existsSync(path.join(playDir, "index.html"))) return;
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
  const baseName = (v) => path.basename(String(v || "")).replace(/\.[^.]+$/, "");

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
    const copied = { models: [], audio: [], picture: [], lut: [], part: [], misc: [], compact: false, skipped: 0 };
    const seen = new Set();
    const modelFiles = new Map();
    for (const base of assetDirs) {
      for (const f of walk(path.join(base, worldId, "models"))) {
        const rel = f.rel.replace(/\\/g, "/");
        const stem = path.basename(rel).replace(/\.[^.]+$/, "");
        if (!refs.models.has(stem)) continue;
        const byName = modelFiles.get(stem) || {};
        byName[path.extname(rel).toLowerCase()] = f;
        modelFiles.set(stem, byName);
      }
    }
    let gltfBytes = 0;
    for (const files of modelFiles.values()) {
      for (const ext of [".gltf", ".glb"]) if (files[ext]) gltfBytes += fs.statSync(files[ext].abs).size;
    }
    copied.compact = forceCompact || gltfBytes > MODEL_BUDGET;
    const put = (f, kind, file) => {
      if (!f || seen.has(f.abs)) return;
      const dst = path.join(buildDir, "assets", kind, file);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(f.abs, dst);
      copied[kind].push(file);
      seen.add(f.abs);
    };
    for (const [stem, files] of modelFiles) {
      if (copied.compact) {
        put(files[".bin"], "models", stem + ".bin");
        put(files[".json"], "models", stem + ".json");
        if (!files[".bin"]) for (const ext of [".gltf", ".glb"]) put(files[ext], "models", stem + ext);
      } else {
        for (const ext of [".gltf", ".glb"]) put(files[ext], "models", stem + ext);
      }
    }
    for (const base of assetDirs) {
      for (const f of walk(path.join(base, worldId))) {
        const rel = f.rel.replace(/\\/g, "/");
        if (unsupportedAsset.test(rel) || rel.startsWith("models/")) continue;
        const file = path.basename(rel).replace(/[^\w.\-()[\]\u4e00-\u9fa5]/g, "_");
        const first = rel.split("/")[0].toLowerCase();
        const want = refs[first] && refs[first].has(path.basename(rel));
        if (!file || !want) { copied.skipped++; continue; }
        put(f, first, file);
      }
    }
    if (copied.audio.length) {
      const idx = path.join(buildDir, "assets", "audio", "index.json");
      let names = [];
      try { names = JSON.parse(fs.readFileSync(idx, "utf8")); } catch { /* 旧包可能没有索引 */ }
      names = [...new Set([...(Array.isArray(names) ? names : []), ...copied.audio])];
      fs.writeFileSync(idx, JSON.stringify(names, null, 2));
    }
    return copied;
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
    fs.writeFileSync(path.join(buildDir, "world.json"), zlib.gunzipSync(fs.readFileSync(source)));
    const playJs = path.join(buildDir, "js", "play.js");
    if (fs.existsSync(playJs)) {
      const code = fs.readFileSync(playJs, "utf8");
      const next = code.replace(/(const\s+WORLD_URL\s*=\s*["'])\.\/world\.json\.gz(["'])/, "$1./world.json$2");
      if (next === code) throw new Error("网页运行时入口没有找到 WORLD_URL，无法改写为 BoxPlay 静态资源");
      fs.writeFileSync(playJs, next);
    }

    const index = path.join(buildDir, "index.html");
    if (fs.existsSync(index)) {
      const html = fs.readFileSync(index, "utf8").replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(name)} · BoxPlay</title>`);
      fs.writeFileSync(index, html);
    }
    const assets = copyWorldAssets(id, buildDir, meta, compact);
    const compactMode = assets.compact || !!compact;
    if (compactMode) {
      if (!fs.existsSync(playJs) || !fs.readFileSync(playJs, "utf8").includes("box-model.js")) {
        throw new Error("紧凑模型模式需要最新版网页运行时；请先运行 npm run build:play");
      }
      const decoder = path.join(buildDir, "vendor", "box-model-decoder.js");
      fs.mkdirSync(path.dirname(decoder), { recursive: true });
      fs.copyFileSync(path.join(root, "public", "vendor", "box-model-decoder.js"), decoder);
    }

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

    return { projectDir, buildDir, workId: linkedWork || "", title: name, assets, compact: compactMode, bytes: fs.statSync(path.join(buildDir, "world.json")).size };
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

  return {
    stageRoot, exportRoot, buildProject, checkProject, uploadProject, status, exportZip, exportBundle,
    startLogin, loginSnapshot, cancelLogin, logout, linkWork, generateCover,
    cliInfo: () => cliExec([]),
    readWorkId(projectDir) {
      try { return clean(JSON.parse(fs.readFileSync(path.join(projectDir, "boxplay.json"), "utf8")).workId, 80); }
      catch { return ""; }
    },
  };
}
