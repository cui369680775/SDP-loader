const statusLabels = {
  valid: "有效",
  expired: "已过期",
  not_yet_valid: "未生效",
  invalid: "无效",
  revoked: "已撤销",
  unknown_key: "密钥不匹配",
};

const state = { records: [], status: null };

const $ = (selector) => document.querySelector(selector);

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch (_) {
    payload = null;
  }
  if (!response.ok) {
    throw new Error((payload && payload.error) || `请求失败 (${response.status})`);
  }
  return payload;
}

let toastTimer = null;
function toast(message, kind = "ok") {
  const node = $("#toast");
  node.textContent = message;
  node.className = `toast ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.add("hidden"), 4200);
}

function today() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function bindTabs() {
  document.querySelectorAll(".tab").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((item) => item.classList.remove("active"));
      document.querySelectorAll(".panel").forEach((item) => item.classList.remove("active"));
      button.classList.add("active");
      $(`#tab-${button.dataset.tab}`).classList.add("active");
    });
  });
}

function bindExpiryMode() {
  const sync = () => {
    const mode = document.querySelector('input[name="expiryMode"]:checked').value;
    $("#wrapDays").classList.toggle("hidden", mode !== "days");
    $("#wrapUntil").classList.toggle("hidden", mode !== "until");
  };
  document.querySelectorAll('input[name="expiryMode"]').forEach((radio) => {
    radio.addEventListener("change", sync);
  });
  sync();
}

function renderKeyBadge(status) {
  const badge = $("#keyBadge");
  if (!status || !status.key) {
    badge.textContent = "密钥状态未知";
    badge.className = "badge badge-muted";
    return;
  }
  const key = status.key;
  if (!key.exists) {
    badge.textContent = "缺少签名私钥";
    badge.className = "badge badge-bad";
  } else if (key.error) {
    badge.textContent = "私钥无法读取";
    badge.className = "badge badge-bad";
  } else if (!key.matches_embedded) {
    badge.textContent = "私钥与内嵌公钥不匹配";
    badge.className = "badge badge-warn";
  } else {
    badge.textContent = "签名密钥就绪";
    badge.className = "badge badge-ok";
  }
}

function renderKeyPage(status) {
  const key = status.key || {};
  const rows = [
    ["私钥路径", key.path || "-"],
    ["私钥是否存在", key.exists ? "是" : "否"],
    ["公钥 (base64)", key.public_key || "-"],
    ["密钥创建时间", key.created_at || "-"],
    ["与程序内嵌公钥一致", key.exists ? (key.matches_embedded ? "是（Manager/Agent 可直接接受）" : "否") : "-"],
    ["读取错误", key.error || "无"],
  ];
  $("#keyInfo").innerHTML = rows
    .map(([term, value]) => `<dt>${term}</dt><dd>${escapeHTML(String(value))}</dd>`)
    .join("");

  const runRows = [
    ["台账文件", status.store_path],
    ["签发目录", status.out_dir],
    ["台账记录数", String(status.record_count)],
    ["程序内嵌公钥", status.embedded_public_key || "未编译"],
    ["服务器时间", status.server_time],
  ];
  $("#runInfo").innerHTML = runRows
    .map(([term, value]) => `<dt>${term}</dt><dd>${escapeHTML(String(value || "-"))}</dd>`)
    .join("");
}

function escapeHTML(text) {
  return text.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

async function loadStatus() {
  try {
    const status = await api("/api/status");
    state.status = status;
    renderKeyBadge(status);
    renderKeyPage(status);
  } catch (error) {
    renderKeyBadge(null);
    toast(error.message, "err");
  }
}

async function submitIssue(event) {
  event.preventDefault();
  const mode = document.querySelector('input[name="expiryMode"]:checked').value;
  const body = {
    customer: $("#fCustomer").value.trim(),
    license_id: $("#fLicenseId").value.trim(),
    not_before: $("#fNotBefore").value,
    issued_at: $("#fIssuedAt").value,
    note: $("#fNote").value.trim(),
    skip_verify: $("#fSkipVerify").checked,
    days: mode === "days" ? Number($("#fDays").value || 0) : 0,
    not_after: mode === "until" ? $("#fUntil").value : "",
  };
  const button = $("#issueBtn");
  button.disabled = true;
  try {
    const response = await api("/api/issue", { method: "POST", body: JSON.stringify(body) });
    renderIssueResult(response);
    toast(`已签发 ${response.record.license_id}`);
    await Promise.all([loadRecords(), loadStatus()]);
  } catch (error) {
    toast(error.message, "err");
  } finally {
    button.disabled = false;
  }
}

function renderIssueResult(response) {
  const record = response.record;
  const box = $("#issueResult");
  box.classList.remove("hidden");
  const lines = [
    ["授权 ID", record.license_id],
    ["客户名称", record.customer],
    ["生效日期", record.not_before],
    ["到期日期", record.not_after],
    ["剩余天数", String(record.days_remaining)],
    ["状态", statusLabels[record.status] || record.status],
    ["内嵌公钥自校验", record.verified ? "通过" : "未通过"],
    ["密钥指纹", record.key_fingerprint],
    ["文件路径", record.file],
    ["备注", record.note || "-"],
  ];
  let html = `<div class="report-title ok">签发成功</div>`;
  html += lines
    .map(([term, value]) => `<div class="report-line"><span>${term}</span><span>${escapeHTML(String(value))}</span></div>`)
    .join("");
  if (response.warnings && response.warnings.length) {
    html += response.warnings.map((text) => `<div class="warning-box">${escapeHTML(text)}</div>`).join("");
  } else {
    html += `<div class="success-box">该授权可被 Manager / Agent 直接接受</div>`;
  }
  html += `<div class="actions"><button class="btn primary" id="downloadResultBtn">下载 license.dat</button></div>`;
  $("#issueResultBody").innerHTML = html;
  $("#issueResultBody").classList.remove("empty");
  $("#downloadResultBtn").addEventListener("click", () => downloadRecord(record.license_id));
}

async function loadRecords() {
  try {
    const payload = await api("/api/records");
    state.records = payload.records || [];
    renderRecords();
  } catch (error) {
    toast(error.message, "err");
  }
}

function renderRecords() {
  const keyword = $("#ledgerSearch").value.trim().toLowerCase();
  const rows = state.records.filter((record) => {
    if (!keyword) return true;
    return [record.license_id, record.customer, record.note]
      .join(" ")
      .toLowerCase()
      .includes(keyword);
  });
  $("#ledgerCount").textContent = `${state.records.length} 条`;
  const tbody = document.querySelector("#ledgerTable tbody");
  tbody.innerHTML = rows
    .map((record) => `
      <tr>
        <td>${escapeHTML(record.license_id)}</td>
        <td>${escapeHTML(record.customer)}</td>
        <td>${record.not_before}</td>
        <td>${record.not_after}</td>
        <td>${record.days_remaining}</td>
        <td><span class="pill ${record.status}">${statusLabels[record.status] || record.status}</span></td>
        <td>${record.created_at.replace("T", " ").slice(0, 19)}</td>
        <td class="note" title="${escapeHTML(record.note || "")}">${escapeHTML(record.note || "-")}</td>
        <td>
          <div class="row-actions">
            <button class="btn small" data-act="download" data-id="${record.license_id}">下载</button>
            <button class="btn small" data-act="verify" data-id="${record.license_id}">校验</button>
            <button class="btn small danger" data-act="revoke" data-id="${record.license_id}">撤销</button>
            <button class="btn small danger" data-act="delete" data-id="${record.license_id}">移除</button>
          </div>
        </td>
      </tr>`)
    .join("");
  $("#ledgerEmpty").classList.toggle("hidden", rows.length > 0);
  document.querySelector("#ledgerTable").classList.toggle("hidden", rows.length === 0);
}

function downloadRecord(id) {
  window.location.href = `/api/records/${encodeURIComponent(id)}`;
}

async function verifyRecord(id) {
  try {
    const response = await fetch(`/api/records/${encodeURIComponent(id)}`);
    if (!response.ok) throw new Error("读取授权文件失败");
    const blob = await response.blob();
    const text = await blob.text();
    $("#verifyInput").value = text.trim();
    document.querySelector('.tab[data-tab="verify"]').click();
    await runVerify();
  } catch (error) {
    toast(error.message, "err");
  }
}

async function handleLedgerAction(event) {
  const button = event.target.closest("button[data-act]");
  if (!button) return;
  const id = button.dataset.id;
  if (button.dataset.act === "download") return downloadRecord(id);
  if (button.dataset.act === "verify") return verifyRecord(id);
  if (button.dataset.act === "delete") {
    if (!confirm(`确认从台账移除 ${id}？磁盘上的授权文件会保留。`)) return;
    try {
      await api(`/api/records/${encodeURIComponent(id)}`, { method: "DELETE" });
      toast(`已移除 ${id}`);
      await Promise.all([loadRecords(), loadStatus()]);
    } catch (error) {
      toast(error.message, "err");
    }
  }
  if (button.dataset.act === "revoke") {
    if (!confirm(`确认撤销 ${id}？撤销只记录在本工具台账中，不会回收已发放的文件。`)) return;
    try {
      await api(`/api/records/${encodeURIComponent(id)}/revoke`, { method: "POST", body: "{}" });
      toast(`已撤销 ${id}`);
      await loadRecords();
    } catch (error) {
      toast(error.message, "err");
    }
  }
}

async function runVerify() {
  const content = $("#verifyInput").value.trim();
  const box = $("#verifyResult");
  if (!content) {
    toast("请先粘贴授权文件内容", "err");
    return;
  }
  try {
    const report = await api("/api/verify", { method: "POST", body: JSON.stringify({ content }) });
    if (!report.claims) {
      box.innerHTML = `<div class="report-title bad">校验失败</div><div class="report-error">${escapeHTML(report.error || "无法解析")}</div>`;
      return;
    }
    const claims = report.claims;
    const lines = [
      ["授权 ID", claims.license_id],
      ["客户名称", claims.customer],
      ["签发日期", claims.issued_at],
      ["生效日期", claims.not_before],
      ["到期日期", claims.not_after],
      ["剩余天数", String(report.days_remaining)],
      ["状态", statusLabels[report.status] || report.status],
      ["签名校验", report.signature_ok ? "通过" : "未通过"],
      ["校验用公钥", report.public_key || "-"],
      ["校验时间", report.checked_at],
    ];
    let html = `<div class="report-title ${report.ok ? "ok" : "bad"}">${report.ok ? "校验通过：授权可用" : "校验未通过"}</div>`;
    html += lines
      .map(([term, value]) => `<div class="report-line"><span>${term}</span><span>${escapeHTML(String(value))}</span></div>`)
      .join("");
    if (report.error) html += `<div class="report-error">${escapeHTML(report.error)}</div>`;
    box.innerHTML = html;
  } catch (error) {
    toast(error.message, "err");
  }
}

async function runKeygen() {
  const force = state.status && state.status.key && state.status.key.exists;
  const question = force
    ? "检测到已有签名私钥。强制生成会轮换密钥，所有已签发授权将立即失效，且需要重建全部程序。确认继续？"
    : "确认生成新的签名密钥对？";
  if (!confirm(question)) return;
  try {
    const payload = await api("/api/keygen", {
      method: "POST",
      body: JSON.stringify({ force }),
    });
    toast("密钥对已生成");
    if (payload.warnings) payload.warnings.forEach((text) => toast(text, "err"));
    await loadStatus();
  } catch (error) {
    toast(error.message, "err");
  }
}

function startClock() {
  const tick = () => {
    $("#clock").textContent = new Date().toLocaleString("zh-CN", { hour12: false });
  };
  tick();
  setInterval(tick, 1000);
}

function init() {
  bindTabs();
  bindExpiryMode();
  startClock();
  $("#fNotBefore").value = today();
  $("#fIssuedAt").value = today();
  $("#fUntil").value = today();
  $("#issueForm").addEventListener("submit", submitIssue);
  $("#refreshBtn").addEventListener("click", loadRecords);
  $("#exportBtn").addEventListener("click", () => { window.location.href = "/api/records/export"; });
  $("#ledgerSearch").addEventListener("input", renderRecords);
  document.querySelector("#ledgerTable").addEventListener("click", handleLedgerAction);
  $("#verifyBtn").addEventListener("click", runVerify);
  $("#verifyClearBtn").addEventListener("click", () => {
    $("#verifyInput").value = "";
    $("#verifyResult").textContent = "尚未校验";
    $("#verifyResult").className = "empty";
  });
  $("#keygenBtn").addEventListener("click", runKeygen);
  loadStatus();
  loadRecords();
}

init();
