#!/usr/bin/env node
// 从本地世界存档导出 BoxPlay 静态网页项目；可选先检查、再上传。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { createBoxPlay } from "../server/boxplay.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name, fallback = "") => {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : fallback;
};
const flag = (name) => process.argv.includes("--" + name);
const id = arg("world") || arg("id");
if (!id || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) {
  console.error("用法：node scripts/export-boxplay.mjs --world <id> [--out <zip|dir>] [--title 标题] [--description 简介] [--notes 说明] [--work-id ID] [--compact] [--publish] [--upload]");
  process.exit(2);
}

function dataRoot() {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  for (const p of [path.join(ROOT, "server", "data"), path.join(os.homedir(), ".dao3-editor")]) {
    try { fs.mkdirSync(p, { recursive: true }); fs.writeFileSync(path.join(p, ".write-test"), ""); fs.unlinkSync(path.join(p, ".write-test")); return p; }
    catch { /* 下一个候选 */ }
  }
  throw new Error("没有可写的数据目录");
}

const DATA_ROOT = dataRoot();
const WORLDS = path.join(DATA_ROOT, "worlds");
const worldPath = (w) => path.join(WORLDS, `${w}.json.gz`);
const readWorld = (w) => {
  const p = worldPath(w);
  return fs.existsSync(p) ? JSON.parse(zlib.gunzipSync(fs.readFileSync(p)).toString("utf8")) : null;
};
const boxplay = createBoxPlay({
  root: ROOT,
  dataRoot: DATA_ROOT,
  worldPath,
  readWorld,
  assetDirs: [path.join(DATA_ROOT, "assets"), path.join(ROOT, "public", "assets", "worlds")],
});

const built = await boxplay.buildProject({
  id,
  title: arg("title"),
  description: arg("description"),
  notes: arg("notes"),
  workId: arg("work-id"),
  publish: flag("publish"),
  compact: flag("compact"),
});
const check = await boxplay.checkProject(built.projectDir, arg("notes"));
if (check.code !== 0) {
  console.error(check.stderr || check.stdout || "boxplay check 失败");
  process.exit(1);
}
for (const d of built.diagnostics || []) console.error(`WARN ${d.code}: ${d.message}`);
console.log(JSON.stringify({ ok: true, projectDir: built.projectDir, buildDir: built.buildDir, workId: built.workId, diagnostics: built.diagnostics || [] }, null, 2));

let zip = null;
if (!flag("upload")) zip = boxplay.exportZip({ projectDir: built.projectDir, id, title: built.title });
const out = arg("out");
if (out && zip) {
  const target = fs.existsSync(out) && fs.statSync(out).isDirectory() ? path.join(out, path.basename(zip.file).replace(/^boxplay-/i, "BoxPlay-")) : out;
  fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
  fs.copyFileSync(zip.file, target);
  console.log("ZIP: " + path.resolve(target));
}
if (flag("upload")) {
  const up = await boxplay.uploadProject(built.projectDir, { notes: arg("notes"), publish: flag("publish"), workId: built.workId });
  console.log(up.stdout || up.stderr);
  process.exit(up.code === 0 ? 0 : 1);
}
