const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const safeUrl = (u) => {
  try { const x = new URL(String(u || ""), location.href); return x.protocol === "http:" || x.protocol === "https:" ? x.href : ""; }
  catch { return ""; }
};

async function request(path, body) {
  const r = await fetch(path, body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  } : {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(j.error || ("请求失败 HTTP " + r.status));
  return j;
}

export async function status() {
  return request("/api/boxplay/status");
}

export async function exportProject({ worldId, title, description }) {
  const j = await request(`/api/boxplay/${encodeURIComponent(worldId)}/export`, { title, description });
  const a = document.createElement("a");
  a.href = j.url; a.download = j.name || "BoxPlay-web-project.zip";
  document.body.appendChild(a); a.click();
  setTimeout(() => a.remove(), 1000);
  return j;
}

export async function batchExportWorlds({ ids, title }) {
  const j = await request("/api/boxplay/batch", { ids, title });
  const a = document.createElement("a");
  a.href = j.url; a.download = j.name || "BoxPlay-projects.zip";
  document.body.appendChild(a); a.click();
  setTimeout(() => a.remove(), 1000);
  return j;
}

export async function checkProject({ worldId, title, description, notes }) {
  return request(`/api/boxplay/${encodeURIComponent(worldId)}/check`, { title, description, notes });
}

export async function publishProject({ worldId, title, description, notes, publish, workId }, onProgress = () => {}) {
  onProgress("正在生成 BoxPlay 网页项目…");
  const j = await request(`/api/boxplay/${encodeURIComponent(worldId)}/upload`, { title, description, notes, publish, workId });
  onProgress(j.firstUpload ? "私有版本已上传，请在 BoxPlay 页面完成首次发布" : (j.published ? "公开版本已发布" : "私有版本已上传"));
  return j;
}

export async function unlinkWork(worldId) {
  const r = await fetch(`/api/world/${encodeURIComponent(worldId)}/meta`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ boxplayWorkId: "" }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(j.error || "解除关联失败");
  return j;
}

export function previewUrl(worldId) {
  return `/boxplay/preview/${encodeURIComponent(worldId)}/`;
}

function historyHtml(history, workId) {
  const rows = (history || []).slice(0, 5).map((h) => {
    const when = new Date(h.at || 0).toLocaleString("zh-CN", { hour12: false });
    const link = safeUrl(h.playUrl || h.approvalUrl);
    const title = esc(h.title || workId || "作品");
    const label = h.published ? "公开更新" : "私有版本";
    return `<div class="bp-hrow"><span>${esc(when)} · ${label}</span> ${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${title}</a>` : title}</div>`;
  }).join("");
  return rows || '<div class="bp-hrow dim">还没有发布记录</div>';
}

export function openBoxPlayDialog({ worldId, name, workId = "", history = [] } = {}) {
  let linked = workId;
  const wrap = document.createElement("div");
  wrap.className = "modal show";
  wrap.innerHTML = `<div class="modal-box bp-dialog">
    <div class="modal-title">发布到 BoxPlay</div>
    <p class="bp-hint">当前世界会打包成静态网页项目，内置 CLI 检查后上传。首次上传只创建私有作品；已有作品可勾选发布更新。所有上传都由这一颗按钮触发。</p>
    <label>作品标题<input id="bpTitle" maxlength="80" value="${esc(name || worldId)}"/></label>
    <label>简介<textarea id="bpDesc" maxlength="500" placeholder="简短说明这张图玩什么"></textarea></label>
    <label>更新说明<input id="bpNotes" maxlength="500" placeholder="这次改了什么（可选）"/></label>
    <label class="bp-check"><input id="bpPublish" type="checkbox"${linked ? " checked" : ""}/> 已关联公开作品时，直接发布更新</label>
    <div id="bpStatus" class="bp-status">正在读取 BoxPlay 状态…</div>
    <div class="bp-tools">
      <button id="bpCheck">仅检查</button><button id="bpExport">导出 ZIP</button>
      <button id="bpPreview">本地预览</button><button id="bpUnlink">解除关联</button>
    </div>
    <label class="bp-cmd">命令行等价操作<input id="bpCmd" readonly value="boxplay upload ./dist"/></label>
    <button id="bpCopy" class="bp-copy">复制命令</button>
    <div class="bp-sub">发布记录（本机最近 5 次）</div>
    <div id="bpHistory" class="bp-history">${historyHtml(history, linked)}</div>
    <div id="bpResult" class="bp-result" hidden></div>
    <div class="modal-actions"><button id="bpCancel">取消</button><button id="bpOk" class="primary">生成并上传</button></div>
  </div>`;
  document.body.appendChild(wrap);
  const $ = (id) => wrap.querySelector("#" + id);
  const close = () => wrap.remove();
  const setStatus = (text) => { $("bpStatus").textContent = text; };
  const fields = () => ({
    worldId, title: $("bpTitle").value.trim(), description: $("bpDesc").value.trim(),
    notes: $("bpNotes").value.trim(), publish: $("bpPublish").checked, workId: linked,
  });
  $("bpCancel").onclick = close;
  wrap.addEventListener("click", (e) => { if (e.target === wrap) close(); });

  status().then((j) => {
    const s = j.result || {};
    const source = j.cliSource === "builtin" ? `内置 CLI ${j.cliVersion || ""}` : `系统 CLI ${j.cliVersion || ""}`;
    if (!j.ok) return setStatus(`${source} 尚未登录；点“生成并上传”后会按 CLI 提示完成设备授权。`);
    setStatus(`${source} · ${s.authenticated ? "已登录" : "未登录，上传时会提示授权"}${linked ? " · 已关联作品 " + linked : ""}`);
    $("bpCmd").value = j.cliSource === "builtin"
      ? "node vendor/boxplay-cli/boxplay.cjs upload ./dist"
      : "boxplay upload ./dist";
  }).catch((e) => setStatus("无法读取 BoxPlay 状态：" + (e.message || e)));

  $("bpCheck").onclick = async () => {
    setStatus("正在检查网页项目…");
    try {
      const j = await checkProject(fields());
      setStatus(`检查通过 · ${j.result.files} 个文件 · ${(j.result.bytes / 1048576).toFixed(1)} MB`);
    } catch (e) { setStatus("检查失败：" + (e.message || e)); }
  };
  $("bpExport").onclick = async () => {
    setStatus("正在导出网页项目 ZIP…");
    try { const j = await exportProject(fields()); setStatus(`已导出 ${(j.bytes / 1048576).toFixed(1)} MB`); }
    catch (e) { setStatus("导出失败：" + (e.message || e)); }
  };
  $("bpPreview").onclick = async () => {
    setStatus("正在生成本地预览…");
    try {
      await checkProject(fields());
      window.open(previewUrl(worldId), "_blank", "noopener");
      setStatus("预览已在新标签页打开（纯本地，不会上传）");
    } catch (e) { setStatus("预览失败：" + (e.message || e)); }
  };
  $("bpUnlink").onclick = async () => {
    try {
      await unlinkWork(worldId);
      linked = ""; $("bpPublish").checked = false;
      setStatus("已清除本机的作品关联；下次上传会创建新作品。");
      wrap.dispatchEvent(new CustomEvent("boxplay-unlinked", { detail: { worldId }, bubbles: true }));
    } catch (e) { setStatus("解除关联失败：" + (e.message || e)); }
  };
  $("bpCopy").onclick = async () => {
    const text = $("bpCmd").value;
    try { await navigator.clipboard.writeText(text); setStatus("命令已复制"); }
    catch {
      $("bpCmd").select();
      setStatus("已选中命令，请手动复制");
    }
  };

  $("bpOk").onclick = async () => {
    const btn = $("bpOk");
    btn.disabled = true;
    try {
      const j = await publishProject(fields(), setStatus);
      linked = j.workId || linked;
      const box = $("bpResult");
      box.hidden = false;
      const lines = [`<b>${esc(j.published ? "已发布公开版本" : "已上传私有版本")}</b>`];
      if (j.workId) lines.push(`作品 ID：${esc(j.workId)}`);
      const play = safeUrl(j.playUrl), approval = safeUrl(j.approvalUrl);
      if (play) lines.push(`<a href="${esc(play)}" target="_blank" rel="noopener">打开作品</a>`);
      else if (approval) lines.push(`<a href="${esc(approval)}" target="_blank" rel="noopener">打开审核页</a>`);
      else lines.push("请到 BoxPlay 作品页完成首次发布。");
      box.innerHTML = lines.join("<br>");
      $("bpHistory").innerHTML = historyHtml([{
        at: Date.now(), title: j.title, workId: j.workId, published: j.published,
        playUrl: j.playUrl, approvalUrl: j.approvalUrl,
      }, ...(history || [])], linked);
      btn.textContent = "完成";
      btn.onclick = close;
      wrap.dispatchEvent(new CustomEvent("boxplay-published", { detail: j, bubbles: true }));
    } catch (e) {
      setStatus("发布失败：" + (e.message || e));
    } finally {
      btn.disabled = false;
    }
  };
  return wrap;
}

if (typeof window !== "undefined") {
  window.__boxplay = { status, exportProject, batchExportWorlds, checkProject, publishProject, unlinkWork, previewUrl, openBoxPlayDialog };
}
