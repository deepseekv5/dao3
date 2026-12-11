// BoxPlay 网页项目导出/发布的真链路回归：构建 → CLI check → ZIP → 编辑器入口 → 静态游玩。
// 不调用 upload：那会把测试作品发到账号，必须由用户在编辑器里明确点击。
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createBoxPlay } from "../server/boxplay.mjs";
import { buildBoxModel } from "../public/js/box-model.js";
import { freePort, launchChrome, Session } from "./cdp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ok = (name, cond, extra = "") => {
  console.log((cond ? "PASS  " : "FAIL  ") + name + (extra ? "  " + extra : ""));
  if (!cond) process.exitCode = 1;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ly-boxplay-"));
const WORLD_ID = "bptest0001";
const WORLDS = path.join(temp, "worlds");
fs.mkdirSync(WORLDS, { recursive: true });
const payload = {
  formatVersion: 1, shape: [16, 16, 16], dir: [1, 1, 1],
  indices: [], data: [], rot: [],
  meta: { name: "赛车模板", displayName: "BoxPlay 测试图", scripts: [], entities: [] },
};
fs.writeFileSync(path.join(WORLDS, WORLD_ID + ".json.gz"), zlib.gzipSync(Buffer.from(JSON.stringify(payload))));

const worldPath = (id) => path.join(WORLDS, id + ".json.gz");
const readWorld = (id) => JSON.parse(zlib.gunzipSync(fs.readFileSync(worldPath(id))).toString("utf8"));
const boxplay = createBoxPlay({
  root: ROOT, dataRoot: temp, worldPath, readWorld,
  assetDirs: [path.join(temp, "assets")],
});

const built = await boxplay.buildProject({ id: WORLD_ID, title: "BoxPlay 测试图", description: "真链路回归" });
const cfg = JSON.parse(fs.readFileSync(path.join(built.projectDir, "boxplay.json"), "utf8"));
ok("生成的是 BoxPlay 静态网页项目", cfg.schemaVersion === 1 && cfg.outputDir === "dist" && cfg.entry === "index.html");
ok("声明持久存档能力", cfg.capabilities && cfg.capabilities.storage === true);
ok("世界数据按 CLI 允许的格式写入", fs.existsSync(path.join(built.buildDir, "world.json")) && !fs.existsSync(path.join(built.buildDir, "world.json.gz")));
ok("运行时入口指向未压缩的世界文件", /world\.json["']/.test(fs.readFileSync(path.join(built.buildDir, "js", "play.js"), "utf8")));

const check = await boxplay.checkProject(built.projectDir, "回归测试");
ok("boxplay check 通过", check.code === 0, String(check.stderr || "").slice(-300));
const diagnostic = check.result && check.result.diagnostics || [];
ok("除封面外没有检查警告", diagnostic.every((d) => d.code === "COVER_MISSING"), diagnostic.map((d) => d.code).join(","));
const zip = boxplay.exportZip({ projectDir: built.projectDir, id: WORLD_ID, title: built.title });
const zipBytes = fs.readFileSync(zip.file);
ok("导出 ZIP 可下载且含工程配置", zipBytes.subarray(0, 2).toString() === "PK" && zip.bytes > 100000, zip.bytes + " bytes");
const exportedIndex = fs.readFileSync(path.join(built.buildDir, "index.html"), "utf8");
ok("导出的首页不再残留赛车模板", !exportedIndex.includes("赛车模板") && exportedIndex.includes("BoxPlay 测试图"), exportedIndex.match(/<title>([^<]*)<\/title>/)?.[1] || "");
ok("导出包带版权与来源声明", fs.existsSync(path.join(built.buildDir, "THIRD_PARTY_NOTICES.txt")) && fs.readFileSync(path.join(built.buildDir, "THIRD_PARTY_NOTICES.txt"), "utf8").includes("UNLICENSED"));

const COMPACT_ID = "compact0001";
const compactPayload = {
  ...payload, meta: { ...payload.meta, name: "紧凑模型验证", meshNames: ["ADS"] },
};
fs.writeFileSync(path.join(WORLDS, COMPACT_ID + ".json.gz"), zlib.gzipSync(Buffer.from(JSON.stringify(compactPayload))));
const compactDir = path.join(temp, "assets", COMPACT_ID, "models");
fs.mkdirSync(compactDir, { recursive: true });
for (const ext of ["bin", "json", "gltf"]) {
  fs.copyFileSync(path.join(ROOT, "server", "data", "assets", "wmx135wdjujie", "models", "ADS." + ext), path.join(compactDir, "ADS." + ext));
}
for (const ext of ["bin", "json"]) {
  fs.copyFileSync(path.join(compactDir, "ADS." + ext), path.join(compactDir, "动态拼接模型." + ext));
}
const compactBuilt = await boxplay.buildProject({ id: COMPACT_ID, title: "紧凑模型验证", compact: true });
const compactBin = path.join(compactBuilt.buildDir, "assets", "models", "ADS.bin");
ok("紧凑模式落盘 .bin/.json 而不占 glTF 预算", compactBuilt.compact === true && fs.existsSync(compactBin) && !fs.existsSync(path.join(compactBuilt.buildDir, "assets", "models", "ADS.gltf")));
const decoded = buildBoxModel(new Uint8Array(fs.readFileSync(compactBin)));
let compactVerts = 0;
decoded.traverse((o) => { if (o.isMesh) compactVerts += o.geometry.attributes.position.count; });
ok("紧凑模型能被官方解码器还原成真实几何", compactVerts > 0, compactVerts + " vertices");
ok("紧凑模式整目录复制，脚本动态拼出的模型也能取到", compactBuilt.diagnostics.some((d) => d.code === "ASCII_ASSETS") || fs.readdirSync(path.join(compactBuilt.buildDir, "assets/models")).some((f) => /^m\d+\.bin$/.test(f)));

const MIXED_ID = "mixed000001";
const mixedPayload = {
  ...payload, meta: { ...payload.meta, name: "混合模型验证", displayName: "混合模型验证", meshNames: ["ADS", "水杯.半水"] },
};
fs.writeFileSync(path.join(WORLDS, MIXED_ID + ".json.gz"), zlib.gzipSync(Buffer.from(JSON.stringify(mixedPayload))));
const mixedDir = path.join(temp, "assets", MIXED_ID, "models");
fs.mkdirSync(mixedDir, { recursive: true });
for (const ext of ["gltf", "bin", "json"]) fs.copyFileSync(path.join(compactDir, "ADS." + ext), path.join(mixedDir, "ADS." + ext));
fs.copyFileSync(path.join(compactDir, "ADS.bin"), path.join(mixedDir, "水杯.半水.bin"));
fs.copyFileSync(path.join(compactDir, "ADS.json"), path.join(mixedDir, "水杯.半水.json"));
const mixedBuilt = await boxplay.buildProject({ id: MIXED_ID, title: "混合模型验证" });
const mixedModelDir = path.join(mixedBuilt.buildDir, "assets/models");
ok("普通模式也补 .bin/.json 模型", mixedBuilt.compact === false
  && fs.existsSync(path.join(mixedModelDir, "ADS.gltf"))
  && fs.readdirSync(mixedModelDir).some((f) => /^m\d+\.bin$/.test(f)));
ok("带点的模型名不会被误判为扩展名", !(mixedBuilt.diagnostics || []).some((d) => d.code === "MISSING_MODELS"), JSON.stringify(mixedBuilt.diagnostics || []));
const exportedGltf = JSON.parse(fs.readFileSync(path.join(mixedBuilt.buildDir, "assets/models/ADS.gltf"), "utf8"));
const bufferUri = exportedGltf.buffers[0]?.uri || "";
ok("glTF 内嵌 buffer 改成相对文件，避开 data: 限制", !bufferUri.startsWith("data:") && fs.existsSync(path.join(mixedBuilt.buildDir, "assets/models", bufferUri)), bufferUri);
const imageRefs = (exportedGltf.images || []).map((im) => ({ uri: im.uri || "", bufferView: im.bufferView }));
ok("glTF 图片不再走 bufferView/blob", imageRefs.length === 0 || imageRefs.every((im) => im.uri && im.bufferView == null && fs.existsSync(path.join(mixedBuilt.buildDir, "assets/models", im.uri))), JSON.stringify(imageRefs));
const modelIndex = JSON.parse(fs.readFileSync(path.join(mixedBuilt.buildDir, "assets/models/index.json"), "utf8"));
ok("模型目录索引区分 glTF 与 bin", modelIndex.gltf.includes("ADS") && modelIndex.bin.length > 0 && modelIndex.bin.every((n) => /^[\x20-\x7e]+$/.test(n)), JSON.stringify(modelIndex));
const mixedWorldJson = JSON.parse(fs.readFileSync(path.join(mixedBuilt.buildDir, "world.json"), "utf8"));
const mixedHave = new Set([...modelIndex.gltf, ...modelIndex.bin]);
ok("世界引用的模型全部进入索引", (mixedWorldJson.meta.meshNames || []).every((n) => mixedHave.has(n)), JSON.stringify(mixedWorldJson.meta.meshNames));
const mainWorld = JSON.parse(fs.readFileSync(path.join(built.buildDir, "world.json"), "utf8"));
const mainModelIndex = JSON.parse(fs.readFileSync(path.join(built.buildDir, "assets/models/index.json"), "utf8"));
const mainMeshSet = new Set([...(mainModelIndex.gltf || []), ...(mainModelIndex.bin || [])]);
ok("导出的所有引用模型都有资产", (mainWorld.meta.meshNames || []).every((n) => mainMeshSet.has(n)), `${(mainWorld.meta.meshNames || []).length} refs`);
const audioIndex = JSON.parse(fs.readFileSync(path.join(built.buildDir, "assets/audio/index.json"), "utf8"));
ok("音频索引只包含字符串且覆盖世界引用", Array.isArray(audioIndex) && audioIndex.every((n) => typeof n === "string") && (mainWorld.meta.audioNames || []).every((n) => audioIndex.includes(n)), `${audioIndex.length} audio`);
ok("页面版权声明是覆盖全部内容的长版本", exportedIndex.includes("BoxPlay CLI") && exportedIndex.includes("Voxa") && exportedIndex.includes("完整、持续更新") && exportedIndex.includes("THIRD_PARTY_NOTICES.txt"));

const CSP_ID = "cspcheck001";
const cspPayload = {
  ...payload,
  meta: {
    ...payload.meta, name: "赛车模板", displayName: "CSP 验证图",
    scripts: [{ name: "index.js", code: `const e = world.querySelector("#测试实体"); if (e) { e.enableInteract = true; e.interactHint = "测试交互"; e.interactRadius = 999; e.onInteract(() => { window.__interacted = (window.__interacted || 0) + 1; }); window.__foundEntity = true; window.__mesh = e.mesh; } (async () => { await world.saveGame("probe"); window.__saveLoaded = !!(await world.loadGame("probe")); })();` }],
    entities: [{ id: "E1", name: "测试实体", mesh: "mesh/ADS.vb", position: [8, 1, 8], bounds: [2, 2, 2], collision: false, tags: [] }],
    meshNames: ["ADS"], pictureNames: ["picture/校徽.png"],
    assetRoot: `/assets/worlds/${CSP_ID}/models/`, pictureRoot: `/assets/worlds/${CSP_ID}/`, audioRoot: `/assets/worlds/${CSP_ID}/audio/`,
  },
};
fs.writeFileSync(path.join(WORLDS, CSP_ID + ".json.gz"), zlib.gzipSync(Buffer.from(JSON.stringify(cspPayload))));
const cspAssetRoot = path.join(temp, "assets", CSP_ID);
fs.mkdirSync(path.join(cspAssetRoot, "models"), { recursive: true });
fs.mkdirSync(path.join(cspAssetRoot, "picture"), { recursive: true });
for (const ext of ["gltf", "bin", "json"]) fs.copyFileSync(path.join(compactDir, "ADS." + ext), path.join(cspAssetRoot, "models", "ADS." + ext));
fs.copyFileSync(path.join(ROOT, "server", "data", "assets", "wmwyr02snjv2z", "picture", "校徽.png"), path.join(cspAssetRoot, "picture", "校徽.png"));
const cspBuilt = await boxplay.buildProject({ id: CSP_ID, title: "CSP 验证图" });
const cliEntry = path.join(ROOT, "vendor", "boxplay-cli", "boxplay.cjs");
const devChild = spawn(process.execPath, [cliEntry, "dev", "./dist", "--no-inspector"], {
  cwd: cspBuilt.projectDir, env: { ...process.env, BOXPLAY_NO_OPEN: "1" }, stdio: ["ignore", "pipe", "pipe"],
});
let devOut = "";
const devUrl = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("BoxPlay dev 启动超时：" + devOut)), 30000);
  devChild.stdout.on("data", (c) => { devOut += String(c); const m = devOut.match(/"url"\s*:\s*"([^"]+)"/); if (m) { clearTimeout(timer); resolve(m[1]); } });
  devChild.stderr.on("data", (c) => { devOut += String(c); });
  devChild.on("exit", (code) => { clearTimeout(timer); reject(new Error("BoxPlay dev 退出 " + code)); });
});
const { port: cspPort } = await launchChrome({});
const cspSession = await Session.open(cspPort, { isolated: true, width: 1000, height: 700 });
const cspProblems = [];
cspSession._on.add((msg) => {
  if (msg.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(msg.params.type)) {
    const text = msg.params.args.map((a) => a.value || a.description).join(" ").slice(0, 300);
    if (!/Permissions policy violation: focus-without-user-activation/.test(text)) cspProblems.push(text);
  }
  if (msg.method === "Runtime.exceptionThrown") cspProblems.push("EXC " + String(msg.params.exceptionDetails.text).slice(0, 300));
});
await cspSession.goto(devUrl, { settleMs: 3000 });
await sleep(2500);
const cspState = await cspSession.evaluate(`({ title: document.title, ready: !!window.__play, meshes: Object.keys(window.__editor.state.assets.meshes), fail: document.getElementById("bootFail").textContent.slice(0,120) })`, { timeout: 120000 });
ok("BoxPlay CLI 预览里标题与模型都正确", cspState.title === "CSP 验证图 · BoxPlay" && cspState.ready && cspState.meshes.includes("ADS"), JSON.stringify(cspState));
await cspSession.click("#bootStart");
await sleep(3500);
const cspRun = await cspSession.evaluate(`({ tick: window.__play.tick(), running: window.__play.running() })`, { timeout: 120000 });
ok("BoxPlay CLI 预览里能真正运行", cspRun.running === true && cspRun.tick > 0, JSON.stringify(cspRun));
await cspSession.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "e", code: "KeyE", windowsVirtualKeyCode: 69, nativeVirtualKeyCode: 69 });
await cspSession.send("Input.dispatchKeyEvent", { type: "keyUp", key: "e", code: "KeyE", windowsVirtualKeyCode: 69, nativeVirtualKeyCode: 69 });
await sleep(1200);
const interacted = await cspSession.evaluate(`({ found: !!window.__foundEntity, mesh: window.__mesh || "", count: window.__interacted || 0 })`, { timeout: 120000 });
ok("BoxPlay CLI 预览里模型脚本与按键交互可用", interacted.found === true && interacted.mesh === "mesh/ADS.vb" && interacted.count >= 1, JSON.stringify(interacted));
ok("存档可写入并再次读取", await cspSession.evaluate(`!!window.__saveLoaded`, { timeout: 120000 }) === true);
ok("BoxPlay CLI 预览没有 CORS/CSP/Shader/安全错误", cspProblems.length === 0, cspProblems.slice(0, 3).join(" | "));
try { await cspSession.send("Target.closeTarget", { targetId: cspSession.targetId }); } catch {}
devChild.kill("SIGTERM");

const port = await freePort(5260);
const server = spawn(process.execPath, [path.join(ROOT, "server.js")], {
  cwd: ROOT, env: { ...process.env, DATA_DIR: temp, LAOYOU_NO_UPDATE: "1", PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"],
});
const BASE = "http://127.0.0.1:" + port;
for (let i = 0; i < 100 && !(await fetch(BASE + "/api/whoami").then((r) => r.ok).catch(() => false)); i++) await sleep(100);

const exportRes = await fetch(BASE + `/api/boxplay/${WORLD_ID}/export`, {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ title: "BoxPlay 测试图", description: "真链路回归" }),
});
const exportJson = await exportRes.json();
ok("编辑器导出接口返回下载链接", exportRes.ok && exportJson.ok && /^\/api\/boxplay\/download\//.test(exportJson.url), JSON.stringify(exportJson).slice(0, 180));
if (exportJson.url) {
  const dl = await fetch(BASE + exportJson.url);
  const buf = Buffer.from(await dl.arrayBuffer());
  ok("下载到的是完整 ZIP", dl.ok && buf.subarray(0, 2).toString() === "PK" && buf.length > 100000);
}

const status = await fetch(BASE + "/api/boxplay/status").then((r) => r.json());
ok("本机 CLI 状态可查询", typeof status.ok === "boolean", JSON.stringify(status).slice(0, 160));
ok("默认使用内置 CLI 副本", status.cliSource === "builtin" && /^\d+\.\d+\.\d+$/.test(status.cliVersion), `${status.cliSource} ${status.cliVersion}`);

const noticesRes = await fetch(BASE + "/api/boxplay/notices");
const noticesText = await noticesRes.text();
ok("版权声明接口可读", noticesRes.ok && noticesText.includes("Apache-2.0"), noticesText.length + " chars");
const catalog = await fetch(BASE + "/api/boxplay/commands").then((r) => r.json());
const cmdIds = (catalog.commands || []).map((c) => c.id);
ok("CLI 命令目录覆盖全部命令面", cmdIds.length >= 20 && ["inspect", "check", "dev", "upload", "cover", "doctor", "delivery", "mcp", "assets-search", "voxa-upload", "setup"].every((id) => cmdIds.includes(id)), cmdIds.length + " commands");
const doctorRun = await fetch(BASE + "/api/boxplay/run", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ command: "doctor", values: {} }),
}).then((r) => r.json());
ok("控制台能运行 doctor 命令", doctorRun.ok === true && doctorRun.result.code === 0, String(doctorRun.result.stderr || "").slice(0, 120));
const inspectRun = await fetch(BASE + "/api/boxplay/run", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ command: "inspect", values: {}, worldId: WORLD_ID }),
}).then((r) => r.json());
ok("控制台能运行 inspect 命令", inspectRun.ok === true && inspectRun.result.code === 0, String(inspectRun.result.stderr || "").slice(0, 120));

const checkOnly = await fetch(BASE + `/api/boxplay/${WORLD_ID}/check`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "BoxPlay 测试图", notes: "仅检查" }),
}).then((r) => r.json());
ok("仅检查接口不上传也能跑", checkOnly.ok === true && checkOnly.result.files > 0, JSON.stringify(checkOnly).slice(0, 160));
const preview = await fetch(BASE + `/boxplay/preview/${WORLD_ID}/`);
const previewHtml = await preview.text();
ok("本地预览直接服务导出产物", preview.ok && /<html/i.test(previewHtml) && !previewHtml.includes("/api/"), preview.status + " " + previewHtml.length);
const batchRes = await fetch(BASE + "/api/boxplay/batch", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: [WORLD_ID] }),
});
const batchJson = await batchRes.json();
ok("批量导出把一个项目集打成一个 ZIP", batchRes.ok && batchJson.projects.length === 1 && batchJson.bytes > 100000, JSON.stringify(batchJson).slice(0, 180));

// 真上传会写到账号，测试只能用假 CLI 验证"按钮 → 服务端 → 回写 workId"这条链路。
const stubBin = path.join(temp, "bin");
fs.mkdirSync(stubBin, { recursive: true });
const stubCli = path.join(stubBin, "boxplay");
fs.writeFileSync(stubCli, `#!/usr/bin/env node
const fs = require('node:fs');
const cmd = process.argv[2];
if (cmd === 'status') { console.log(JSON.stringify({ authenticated: true, cli: 'stub' })); process.exit(0); }
if (cmd === 'check') { console.log(JSON.stringify({ ok: true, diagnostics: [] })); process.exit(0); }
if (cmd === 'upload') {
  const notes = process.argv[process.argv.indexOf('--notes') + 1] || '';
  if (notes.includes('unconfirmed')) {
    console.log(JSON.stringify({ ok: false, error: { code: 'BOXPLAY_ERROR', message: '版本 22222222-2222-4222-8222-222222222222 已上传，未收到发布成功确认。请在 https://dao3.fun/works?plugin=33333333-3333-4333-8333-333333333333 查看。\\n请先在 BoxPlay 网页提交首次发布。' } }));
    process.exit(1);
  }
  const cfg = JSON.parse(fs.readFileSync('boxplay.json', 'utf8'));
  cfg.workId = 'stub-work-123';
  fs.writeFileSync('boxplay.json', JSON.stringify(cfg, null, 2));
  console.log(JSON.stringify({ workId: 'stub-work-123', published: false, approvalUrl: 'https://example.invalid/approval' }));
  process.exit(0);
}
if (cmd === 'login') {
  console.error('请在浏览器完成授权：https://example.invalid/cli-auth');
  console.error('设备验证码：123456');
  process.exit(0);
}
if (cmd === 'logout') { console.log(JSON.stringify({ ok: true })); process.exit(0); }
if (cmd === 'link') { console.log(JSON.stringify({ ok: true })); process.exit(0); }
if (cmd === 'cover') {
  fs.writeFileSync('dist/cover.webp', Buffer.from('RIFF0000WEBPVP8 stub cover'));
  console.log(JSON.stringify({ ok: true, path: 'dist/cover.webp' }));
  process.exit(0);
}
process.exit(1);
`);
fs.chmodSync(stubCli, 0o755);
const stubPort = await freePort(5660);
const stubServer = spawn(process.execPath, [path.join(ROOT, "server.js")], {
  cwd: ROOT,
  env: { ...process.env, DATA_DIR: temp, LAOYOU_NO_UPDATE: "1", PORT: String(stubPort), LAOYOU_BOXPLAY_SYSTEM_CLI: "1", PATH: stubBin + path.delimiter + (process.env.PATH || "") },
  stdio: ["ignore", "pipe", "pipe"],
});
const STUB = "http://127.0.0.1:" + stubPort;
for (let i = 0; i < 100 && !(await fetch(STUB + "/api/whoami").then((r) => r.ok).catch(() => false)); i++) await sleep(100);
const uploadRes = await fetch(STUB + `/api/boxplay/${WORLD_ID}/upload`, {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ title: "BoxPlay 测试图", description: "真链路回归", notes: "测试上传" }),
});
const uploadJson = await uploadRes.json();
ok("发布接口走通 CLI 并返回作品 ID", uploadRes.ok && uploadJson.ok && uploadJson.workId === "stub-work-123", JSON.stringify(uploadJson).slice(0, 200));
ok("发布后把作品 ID 回写世界存档", readWorld(WORLD_ID).meta.boxplayWorkId === "stub-work-123");
const unconfirmedRes = await fetch(STUB + `/api/boxplay/${WORLD_ID}/upload`, {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ title: "BoxPlay 测试图", notes: "unconfirmed", publish: true }),
}).then((r) => r.json());
ok("首次公开未确认时按已上传私有版本处理", unconfirmedRes.ok === true && unconfirmedRes.needsFirstPublish === true && unconfirmedRes.published === false, JSON.stringify(unconfirmedRes).slice(0, 180));
ok("发布记录写进世界存档", (readWorld(WORLD_ID).meta.boxplayHistory || []).length >= 1);
const unlink = await fetch(STUB + `/api/world/${WORLD_ID}/meta`, {
  method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ boxplayWorkId: "" }),
}).then((r) => r.json());
ok("可以解除本机作品关联", unlink.ok === true && readWorld(WORLD_ID).meta.boxplayWorkId === "");
const loginStart = await fetch(STUB + "/api/boxplay/login", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}),
}).then((r) => r.json());
await sleep(400);
const loginSnap = await fetch(STUB + "/api/boxplay/login/" + loginStart.session.id).then((r) => r.json());
ok("应用内登录能拿到设备码与授权页", !!loginStart.session.id && loginSnap.session.code === "123456" && /example\.invalid/.test(loginSnap.session.url), JSON.stringify(loginSnap.session).slice(0, 180));
const logoutRes = await fetch(STUB + "/api/boxplay/logout", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).then((r) => r.json());
ok("应用内登出走 CLI", logoutRes.ok === true);
const linkRes = await fetch(STUB + "/api/boxplay/link", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ worldId: WORLD_ID, workId: "11111111-1111-4111-8111-111111111111" }),
}).then((r) => r.json());
ok("应用内关联作品会回写世界", linkRes.ok === true && readWorld(WORLD_ID).meta.boxplayWorkId === "11111111-1111-4111-8111-111111111111");
const coverRes = await fetch(STUB + `/api/boxplay/${WORLD_ID}/cover`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "BoxPlay 测试图" }),
}).then((r) => r.json());
ok("应用内生成封面并返回预览地址", coverRes.ok === true && /cover\.webp$/.test(coverRes.url), JSON.stringify(coverRes).slice(0, 160));
stubServer.kill("SIGTERM");

const { port: cdpPort } = await launchChrome({});
const s = await Session.open(cdpPort, { isolated: true, width: 1100, height: 760 });
await s.goto(BASE + "/edit/" + WORLD_ID, { settleMs: 2500 });
for (let i = 0; i < 60 && !(await s.evaluate(`!!window.__editor`, { timeout: 180000 })); i++) await sleep(500);
ok("编辑器加载了 BoxPlay 发布按钮", await s.evaluate(`!!document.getElementById("btnBoxPlay")`));
ok("编辑器加载了 BoxPlay 账号入口", await s.evaluate(`!!document.getElementById("btnBoxPlayAccount") && document.body.textContent.includes("BoxPlay 账号…")`));
const accountOk = await s.evaluate(`(async () => { const m = await import('/js/boxplay.js'); m.openBoxPlayAccountDialog({ worldId: '${WORLD_ID}' }); return !!document.querySelector('.bp-auth') || !!document.getElementById('bpLogin'); })()`);
ok("账号对话框能打开", accountOk === true);
ok("编辑器加载了 BoxPlay 控制台入口", await s.evaluate(`!!document.getElementById("btnBoxPlayConsole") && document.body.textContent.includes("BoxPlay 控制台…")`));
const consoleOk = await s.evaluate(`(async () => { const m = await import('/js/boxplay.js'); await m.openBoxPlayConsole({ worldId: '${WORLD_ID}' }); return document.querySelectorAll('.bp-cmdcard').length >= 20; })()`);
ok("控制台能渲染全部命令卡片", consoleOk === true);
ok("文件菜单里有导入/导出与发布入口", await s.evaluate(`document.body.textContent.includes("导入 BoxPlay 网页项目") && document.body.textContent.includes("导出 BoxPlay 网页项目") && document.body.textContent.includes("发布到 BoxPlay")`));
const dialogOk = await s.evaluate(`(async () => { const m = await import('/js/boxplay.js'); m.openBoxPlayDialog({ worldId: '${WORLD_ID}', name: 'BoxPlay 测试图' }); return !!document.querySelector('.bp-dialog'); })()`);
ok("发布对话框能打开", dialogOk === true);
ok("发布对话框有版权声明入口", await s.evaluate(`!!document.getElementById("bpNotices")`));

const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".gltf": "model/gltf+json", ".mp3": "audio/mpeg" };
const staticServer = http.createServer((req, res) => {
  const u = decodeURIComponent((req.url || "/").split("?")[0]);
  const abs = path.join(built.buildDir, u === "/" ? "index.html" : u.slice(1));
  if (!abs.startsWith(built.buildDir + path.sep)) { res.writeHead(400); return res.end("bad path"); }
  let body;
  try { body = fs.readFileSync(abs); } catch { res.writeHead(404); return res.end("not found"); }
  res.writeHead(200, { "content-type": mime[path.extname(abs)] || "application/octet-stream" });
  res.end(body);
});
await new Promise((r) => staticServer.listen(0, "127.0.0.1", r));
const staticUrl = "http://127.0.0.1:" + staticServer.address().port + "/";
const p = await Session.open(cdpPort, { isolated: true, width: 1100, height: 760 });
await p.goto(staticUrl, { settleMs: 2500 });
for (let i = 0; i < 60 && !(await p.evaluate(`!!window.__play`)); i++) await sleep(500);
ok("导出的网页项目在浏览器里完成启动", await p.evaluate(`!!window.__play`));
ok("页面标题跟随 displayName 而不是赛车模板", await p.evaluate(`document.title === "BoxPlay 测试图 · BoxPlay"`), await p.evaluate(`document.title`));
await p.click("#bootStart");
await sleep(2500);
const played = await p.evaluate(`({ tick: window.__play.tick(), running: window.__play.running() })`);
ok("导出的网页项目能进入运行态并推进 tick", played && played.running && played.tick > 0, JSON.stringify(played));

try { await s.send("Target.closeTarget", { targetId: s.targetId }); } catch {}
try { await p.send("Target.closeTarget", { targetId: p.targetId }); } catch {}
staticServer.close();
server.kill("SIGTERM");
fs.rmSync(temp, { recursive: true, force: true });
