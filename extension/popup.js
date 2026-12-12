let API_BASE = "http://127.0.0.1:8000";

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function scoreClass(score) {
  if (score <= 3) return "crit";
  if (score <= 6) return "warn";
  return "safe";
}

function verdictHeadline(score) {
  if (score <= 3) return "🛑 НЕ Е СИГУРЕН (Критичен ризик)";
  if (score <= 6) return "⚠️ ПОТРЕБНА ПРОВЕРКА";
  return "✅ СИГУРЕН МЕЈЛ";
}

function fetchOpts(extra = {}) {
  const needsCreds = API_BASE.includes("reporun.finki.net.mk");
  return {
    ...extra,
    ...(needsCreds ? { credentials: "include" } : {}),
  };
}

function loadConfig() {
  return new Promise(resolve => {
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      chrome.storage.local.get(["apiBase"], res => {
        if (res && res.apiBase) API_BASE = res.apiBase;
        document.getElementById("apiBaseInput").value = API_BASE;
        resolve();
      });
    } else {
      const saved = localStorage.getItem("vezilka_api_base");
      if (saved) API_BASE = saved;
      document.getElementById("apiBaseInput").value = API_BASE;
      resolve();
    }
  });
}

function saveConfig(val) {
  API_BASE = val.replace(/\/+$/, "");
  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
    chrome.storage.local.set({ apiBase: API_BASE });
  } else {
    localStorage.setItem("vezilka_api_base", API_BASE);
  }
}

async function checkHealth() {
  const dot = document.getElementById("statusDot");
  const txt = document.getElementById("statusText");
  try {
    const res = await fetch(`${API_BASE}/health`, fetchOpts());
    const data = await res.json();
    dot.classList.remove("off");
    txt.textContent = `${data.qwen_model} · OK`;
  } catch {
    dot.classList.add("off");
    txt.textContent = "Офлајн";
  }
}

function switchTab(name) {
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("active", t.dataset.tab === name));
  document.getElementById("panelScan").classList.toggle("hidden", name !== "scan");
  document.getElementById("panelInbox").classList.toggle("hidden", name !== "inbox");
  document.getElementById("panelSettings").classList.toggle("hidden", name !== "settings");
  if (name === "inbox") loadRecent();
}

async function loadRecent() {
  const box = document.getElementById("recentList");
  box.textContent = "Вчитување...";
  try {
    const res = await fetch(`${API_BASE}/api/emails?status=inbox`, fetchOpts());
    const data = await res.json();
    const list = (data.emails || []).slice(0, 8);
    if (!list.length) {
      box.textContent = "Нема пораки во приемното сандаче.";
      return;
    }
    box.innerHTML = list.map(e => {
      const cls = scoreClass(e.safety_score);
      return `
        <div class="inbox-item" data-id="${e.id}">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
            <strong style="font-size:12.5px;">${esc(e.sender_name)}</strong>
            <span class="badge res-${cls}">${e.safety_score}/10 · ${esc(e.safety_verdict)}</span>
          </div>
          <div style="font-size:12px; color:#334155; margin-top:3px;">${esc(e.subject)}</div>
          <div style="font-size:11px; color:#64748b; margin-top:3px;">
            ${esc(e.extracted?.invoice_number || "")} · ${Number(e.extracted?.total_amount || 0).toLocaleString()} ${esc(e.extracted?.currency || "MKD")}
          </div>
        </div>`;
    }).join("");
    box.querySelectorAll(".inbox-item").forEach(el => {
      el.addEventListener("click", () => openUrl(API_BASE));
    });
  } catch (err) {
    box.textContent = "Не можам да се поврзам со серверот: " + err.message;
  }
}

function openUrl(url) {
  if (typeof chrome !== "undefined" && chrome.tabs) {
    chrome.tabs.create({ url });
  } else {
    window.open(url, "_blank");
  }
}

// Injected into the email provider tab: detects BOTH inbox list rows AND open single email
function pageScanFn() {
  const host = window.location.hostname;

  // 1. Check for inbox list rows first (Test-Mail, Gmail, Outlook Web)
  const testRows = Array.from(document.querySelectorAll('[data-vezilka-row="1"]')).filter(
    el => el.offsetParent !== null
  );
  if (testRows.length > 0) {
    return {
      mode: "inbox",
      provider: "test-mail",
      rows: testRows.map((el, idx) => {
        el.setAttribute("data-vz-idx", String(idx));
        return {
          idx,
          sender_name: el.getAttribute("data-sender-name") || "",
          sender_email: el.getAttribute("data-sender-email") || "",
          subject: el.getAttribute("data-subject") || "",
          snippet: el.getAttribute("data-snippet") || "",
        };
      }),
    };
  }

  if (host.includes("mail.google.com")) {
    const openSubj = document.querySelector("h2.hP");
    if (openSubj && openSubj.offsetParent !== null) {
      const senderEl = document.querySelector("span.gD");
      const bodyEl = document.querySelector("div.a3s.aiL");
      return {
        mode: "single",
        email: {
          sender_name: senderEl ? (senderEl.getAttribute("name") || senderEl.innerText.trim()) : "",
          sender_email: senderEl ? (senderEl.getAttribute("email") || "") : "",
          subject: openSubj.innerText.trim(),
          body: bodyEl ? bodyEl.innerText.trim() : "",
        },
      };
    }
    const gmailRows = Array.from(document.querySelectorAll("tr.zA")).slice(0, 25);
    if (gmailRows.length > 0) {
      return {
        mode: "inbox",
        provider: "gmail",
        rows: gmailRows.map((tr, idx) => {
          tr.setAttribute("data-vz-idx", String(idx));
          const sEl = tr.querySelector(".yW span[email], .zF, .yP");
          const subjEl = tr.querySelector(".bog, .bqe");
          const snipEl = tr.querySelector(".y2");
          return {
            idx,
            sender_name: sEl ? (sEl.getAttribute("name") || sEl.innerText.trim()) : "",
            sender_email: sEl ? (sEl.getAttribute("email") || "") : "",
            subject: subjEl ? subjEl.innerText.trim() : "",
            snippet: snipEl ? snipEl.innerText.trim() : "",
          };
        }),
      };
    }
  }

  if (host.includes("outlook.")) {
    const outRows = Array.from(document.querySelectorAll('[role="option"][aria-label]')).slice(0, 25);
    if (outRows.length > 0) {
      return {
        mode: "inbox",
        provider: "outlook",
        rows: outRows.map((row, idx) => {
          row.setAttribute("data-vz-idx", String(idx));
          const txt = row.innerText || row.getAttribute("aria-label") || "";
          const lines = txt.split("\n").map(s => s.trim()).filter(Boolean);
          return {
            idx,
            sender_name: lines[0] || "",
            sender_email: "",
            subject: lines[1] || txt.slice(0, 80),
            snippet: lines.slice(2).join(" ").slice(0, 120),
          };
        }),
      };
    }
  }

  // 2. Fallback: open single email on test-mail or generic page
  const elName = document.getElementById("vezilka-sender-name");
  const elEmail = document.getElementById("vezilka-sender-email");
  const elSubj = document.getElementById("vezilka-subject");
  const elBody = document.getElementById("vezilka-body");
  if ((elEmail && elEmail.offsetParent !== null) || (elSubj && elSubj.offsetParent !== null)) {
    return {
      mode: "single",
      email: {
        sender_name: elName ? elName.innerText.trim() : "",
        sender_email: elEmail ? elEmail.innerText.trim() : "",
        subject: elSubj ? elSubj.innerText.trim() : document.title,
        body: elBody ? elBody.innerText.trim() : "",
      },
    };
  }

  return { mode: "none" };
}

// Injected into the email provider tab: stamps colored 1/10 .. 9/10 badges right onto each email row!
function pageInjectBadgesFn(scoredRows) {
  document.querySelectorAll(".vz-injected-badge").forEach(b => b.remove());

  for (const item of scoredRows) {
    const row = document.querySelector(`[data-vz-idx="${item.idx}"]`);
    if (!row) continue;

    const s = item.score;
    const bg = s <= 3 ? "#fef2f2" : s <= 6 ? "#fffbeb" : "#ecfdf5";
    const fg = s <= 3 ? "#b91c1c" : s <= 6 ? "#b45309" : "#047857";
    const bd = s <= 3 ? "#fca5a5" : s <= 6 ? "#fcd34d" : "#6ee7b7";

    const badge = document.createElement("span");
    badge.className = "vz-injected-badge";
    badge.textContent = `${s}/10`;
    badge.title = `Везилка AI (${s}/10 · ${item.verdict}): ${item.reason}`;
    badge.style.cssText = [
      `display:inline-flex`,
      `align-items:center`,
      `justify-content:center`,
      `padding:2px 8px`,
      `margin-left:8px`,
      `border-radius:999px`,
      `font-size:11.5px`,
      `font-weight:800`,
      `font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif`,
      `background:${bg}`,
      `color:${fg}`,
      `border:1px solid ${bd}`,
      `white-space:nowrap`,
      `vertical-align:middle`,
      `z-index:9999`,
    ].join(";");

    const slot =
      row.querySelector('[data-vezilka-badge-slot="1"]') ||
      row.querySelector(".yW") ||
      row.querySelector(".bog") ||
      row;
    slot.prepend(badge);
  }
}

function renderSingleResult(e, cached = false) {
  const cls = scoreClass(e.safety_score);
  const ex = e.extracted || {};
  const flagsHtml = (e.flags || []).length
    ? `<ul class="flags">${e.flags.slice(0, 5).map(f => `<li>${esc(f)}</li>`).join("")}</ul>`
    : `<div style="margin-top:8px; font-size:12.5px; font-weight:600;">✓ Доверлив добавувач · Нема детектирани измами или математички грешки.</div>`;

  document.getElementById("resultContainer").innerHTML = `
    <div class="result-card res-${cls}">
      <div class="verdict-title">
        <span>${verdictHeadline(e.safety_score)}</span>
        <span>${e.safety_score}/10</span>
      </div>
      <div class="verdict-sub">
        ${esc(e.sender_name)} &lt;${esc(e.sender_email)}&gt; ${cached ? "· инстант" : "· live Qwen4"}
      </div>
      <div class="kv">
        <strong>Добавувач:</strong> ${esc(ex.supplier_name || "-")}<br/>
        <strong>ЕДБ:</strong> <code>${esc(ex.supplier_edb || "-")}</code> · <strong>IBAN:</strong> <code>${esc(ex.supplier_iban || "-")}</code><br/>
        <strong>Фактура:</strong> ${esc(ex.invoice_number || "-")} · <strong>Износ:</strong> ${Number(ex.total_amount || 0).toLocaleString()} ${esc(ex.currency || "MKD")}
      </div>
      ${flagsHtml}
      <div style="display:flex; gap:6px; margin-top:12px;">
        <button class="btn-danger btn-sm" id="btnQuarantineRes">Карантин (Блокирај)</button>
        <button class="btn-secondary btn-sm" style="flex:1;" id="btnOpenSign">Отвори ПП30 и Потпис ↗</button>
      </div>
    </div>`;

  document.getElementById("btnQuarantineRes").addEventListener("click", async () => {
    await fetch(`${API_BASE}/api/emails/${e.id}/quarantine`, fetchOpts({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actor: "Browser Extension", reason: "Ставено во карантин преку browser екстензија" }),
    }));
    document.getElementById("btnQuarantineRes").textContent = "Во карантин ✓";
    document.getElementById("btnQuarantineRes").disabled = true;
  });
  document.getElementById("btnOpenSign").addEventListener("click", () => openUrl(API_BASE));
}

function renderInboxSummary(scoredRows) {
  const crit = scoredRows.filter(r => r.score <= 3).length;
  const warn = scoredRows.filter(r => r.score >= 4 && r.score <= 6).length;
  const safe = scoredRows.filter(r => r.score >= 7).length;

  const listHtml = scoredRows.slice(0, 8).map(r => {
    const cls = scoreClass(r.score);
    return `
      <div class="inbox-item" style="cursor:default;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
          <strong style="font-size:12px;">${esc(r.sender_name || r.sender_email || "Непознат")}</strong>
          <span class="badge res-${cls}">${r.score}/10</span>
        </div>
        <div style="font-size:11.5px; color:#334155; margin-top:2px;">${esc(r.subject)}</div>
        <div style="font-size:11px; color:#64748b; margin-top:2px;">${esc(r.reason)}</div>
      </div>`;
  }).join("");

  document.getElementById("resultContainer").innerHTML = `
    <div style="background:#ecfdf5; border:1px solid #6ee7b7; color:#065f46; border-radius:8px; padding:10px 12px; margin-bottom:10px; font-size:12.5px;">
      <strong>✓ Означени ${scoredRows.length} мејлови директно на страницата!</strong><br/>
      🛑 Критични: <strong>${crit}</strong> · ⚠️ Предупредувања: <strong>${warn}</strong> · ✅ Сигурни: <strong>${safe}</strong>
    </div>
    ${listHtml}
  `;
}

async function autoScanCurrentTab() {
  const box = document.getElementById("resultContainer");
  box.innerHTML = `<div class="scanning-box">⏳ Скенирам мејлови на страницата...</div>`;

  if (typeof chrome === "undefined" || !chrome.tabs) {
    box.innerHTML = `<div class="scanning-box">Отвори го преку Firefox/Chrome екстензијата.</div>`;
    return;
  }

  try {
    const tabs = await new Promise(resolve =>
      chrome.tabs.query({ active: true, currentWindow: true }, resolve)
    );
    if (!tabs || !tabs[0]) throw new Error("Нема активен таб");
    const tabId = tabs[0].id;

    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: pageScanFn,
    });
    const scan = results && results[0] ? results[0].result : null;

    if (!scan || scan.mode === "none") {
      box.innerHTML = `<div class="scanning-box" style="background:#f8fafc; color:#475569; border-color:#cbd5e1;">
        Отвори <strong>Gmail</strong>, <strong>Outlook</strong> или <code>127.0.0.1:8000/test-mail</code> за автоматско означување со оценки (1/10 – 9/10).
      </div>`;
      return;
    }

    if (scan.mode === "inbox" && scan.rows.length > 0) {
      const apiRes = await fetch(`${API_BASE}/api/emails/batch-score`, fetchOpts({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: scan.rows }),
      }));
      const data = await apiRes.json();
      if (!apiRes.ok) throw new Error(data.detail || `HTTP ${apiRes.status}`);

      const scoredRows = scan.rows.map((r, i) => ({
        ...r,
        ...(data.results[i] || { score: 5, verdict: "Review Warning", reason: "" }),
      }));

      // Inject colored 1/10 .. 9/10 badges directly into the email provider DOM!
      await chrome.scripting.executeScript({
        target: { tabId },
        func: pageInjectBadgesFn,
        args: [scoredRows],
      });

      renderInboxSummary(scoredRows);
      return;
    }

    if (scan.mode === "single" && scan.email) {
      const resp = scan.email;
      document.getElementById("sender_name").value = resp.sender_name || "";
      document.getElementById("sender_email").value = resp.sender_email || "";
      document.getElementById("subject").value = resp.subject || "";
      document.getElementById("body").value = resp.body || "";

      box.innerHTML = `<div class="scanning-box">🔍 Везилка AI проверува: <strong>${esc(resp.sender_email || resp.subject)}</strong>...</div>`;
      const apiRes = await fetch(`${API_BASE}/api/emails/quick-check`, fetchOpts({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(resp),
      }));
      const data = await apiRes.json();
      if (!apiRes.ok) throw new Error(data.detail || `HTTP ${apiRes.status}`);
      renderSingleResult(data.email, data.cached);
    }
  } catch (err) {
    box.innerHTML = `<div class="result-card res-crit">Грешка при скенирање: ${esc(err.message)}</div>`;
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  await loadConfig();
  await checkHealth();
  await autoScanCurrentTab();

  document.querySelectorAll(".tab").forEach(t =>
    t.addEventListener("click", () => switchTab(t.dataset.tab))
  );

  document.getElementById("btnAutoFill").addEventListener("click", () => autoScanCurrentTab());
  document.getElementById("openFullApp").addEventListener("click", ev => {
    ev.preventDefault();
    openUrl(API_BASE);
  });

  document.getElementById("btnPresetLocal").addEventListener("click", () => {
    document.getElementById("apiBaseInput").value = "http://127.0.0.1:8000";
  });
  document.getElementById("btnPresetRepoRun").addEventListener("click", () => {
    document.getElementById("apiBaseInput").value = "https://team69--ajhak.reporun.finki.net.mk";
  });
  document.getElementById("btnSaveSettings").addEventListener("click", async () => {
    saveConfig(document.getElementById("apiBaseInput").value.trim());
    await checkHealth();
  });

  document.getElementById("scanForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    const btn = document.getElementById("btnAnalyze");
    btn.disabled = true;
    btn.textContent = "Анализирам (OCR + Qwen4)...";
    try {
      const fd = new FormData();
      fd.append("sender_name", document.getElementById("sender_name").value);
      fd.append("sender_email", document.getElementById("sender_email").value);
      fd.append("subject", document.getElementById("subject").value);
      fd.append("body", document.getElementById("body").value);
      const fileInput = document.getElementById("invoice_file");
      if (fileInput.files && fileInput.files[0]) {
        fd.append("file", fileInput.files[0]);
      }
      const res = await fetch(`${API_BASE}/api/emails/ingest`, fetchOpts({
        method: "POST",
        body: fd,
      }));
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
      document.getElementById("manualDetails").open = false;
      renderSingleResult(data.email, false);
    } catch (err) {
      document.getElementById("resultContainer").innerHTML =
        `<div class="result-card res-crit">Грешка: ${esc(err.message)}</div>`;
    } finally {
      btn.disabled = false;
      btn.textContent = "Анализирај со OCR + Qwen4";
    }
  });
});
