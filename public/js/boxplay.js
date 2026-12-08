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

export async function publishProject({ worldId, title, description, notes, publish, workId }, onProgress = () => {}) {
  onProgress("正在生成 BoxPlay 网页项目…");
  const j = await request(`/api/boxplay/${encodeURIComponent(worldId)}/upload`, { title, description, notes, publish, workId });
  onProgress(j.firstUpload ? "私有版本已上传，请在 BoxPlay 页面完成首次发布" : (j.published ? "公开版本已发布" : "私有版本已上传"));
  return j;
}

export function openBoxPlayDialog({ worldId, name, workId = "" } = {}) {
  const wrap = document.createElement("div");
  wrap.className = "modal show";
  wrap.innerHTML = `<div class="modal-box bp-dialog">
    <div class="modal-title">发布到 BoxPlay</div>
    <p class="bp-hint">把当前世界打包成纯静态网页项目，用本机 BoxPlay CLI 检查后上传。首次上传只创建私有作品，公开需要在 BoxPlay 作品页确认。</p>
    <label>作品标题<input id="bpTitle" maxlength="80" value="${esc(name || worldId)}"/></label>
    <label>简介<textarea id="bpDesc" maxlength="500" placeholder="简短说明这张图玩什么"></textarea></label>
    <label>更新说明<input id="bpNotes" maxlength="500" placeholder="这次改了什么（可选）"/></label>
    <label class="bp-check"><input id="bpPublish" type="checkbox"${workId ? " checked" : ""}/> 已关联公开作品时，直接发布更新</label>
    <div id="bpStatus" class="bp-status">正在读取本机 BoxPlay 状态…</div>
    <div id="bpResult" class="bp-result" hidden></div>
    <div class="modal-actions"><button id="bpCancel">取消</button><button id="bpOk" class="primary">生成并上传</button></div>
  </div>`;
  document.body.appendChild(wrap);
  const $ = (id) => wrap.querySelector("#" + id);
  const close = () => wrap.remove();
  $("bpCancel").onclick = close;
  wrap.addEventListener("click", (e) => { if (e.target === wrap) close(); });
  const setStatus = (text) => { $("bpStatus").textContent = text; };

  status().then((j) => {
    const s = j.result || {};
    if (!j.ok) return setStatus("本机 CLI 尚未登录；点“生成并上传”后会按 CLI 提示完成设备授权。");
    setStatus(`BoxPlay CLI ${s.cli || s.version || "已就绪"} · ${s.authenticated ? "已登录" : "未登录，上传时会提示授权"}${workId ? " · 已关联作品 " + workId : ""}`);
  }).catch((e) => setStatus("无法读取 BoxPlay 状态：" + (e.message || e)));

  $("bpOk").onclick = async () => {
    const btn = $("bpOk");
    btn.disabled = true;
    try {
      const j = await publishProject({
        worldId,
        title: $("bpTitle").value.trim(),
        description: $("bpDesc").value.trim(),
        notes: $("bpNotes").value.trim(),
        publish: $("bpPublish").checked,
        workId,
      }, setStatus);
      const box = $("bpResult");
      box.hidden = false;
      const lines = [`<b>${esc(j.published ? "已发布公开版本" : "已上传私有版本")}</b>`];
      if (j.workId) lines.push(`作品 ID：${esc(j.workId)}`);
      const play = safeUrl(j.playUrl), approval = safeUrl(j.approvalUrl);
      if (play) lines.push(`<a href="${esc(play)}" target="_blank" rel="noopener">打开作品</a>`);
      else if (approval) lines.push(`<a href="${esc(approval)}" target="_blank" rel="noopener">打开审核页</a>`);
      else lines.push("请到 BoxPlay 作品页完成首次发布。");
      box.innerHTML = lines.join("<br>");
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

if (typeof window !== "undefined") window.__boxplay = { status, exportProject, publishProject, openBoxPlayDialog };
