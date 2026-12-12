let API_BASE = "https://team69--ajhak.reporun.finki.net.mk";

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function scoreClass(score) {
  const n = Number(score || 5);
  if (n <= 3) return "crit";
  if (n <= 6) return "warn";
  return "safe";
}

function verdictHeadline(score) {
  const n = Number(score || 5);
  if (n <= 3) return "🛑 ФИШИНГ / ОПАСЕН";
  if (n <= 6) return "⚠️ СОМНИТЕЛЕН МЕЈЛ";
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
        if (res && res.apiBase && /^https?:\/\//i.test(res.apiBase)) API_BASE = res.apiBase;
        document.getElementById("apiBaseInput").value = API_BASE;
        resolve();
      });
    } else {
      const saved = localStorage.getItem("vezilka_api_base");
      if (saved && /^https?:\/\//i.test(saved)) API_BASE = saved;
      document.getElementById("apiBaseInput").value = API_BASE;
      resolve();
    }
  });
}

function saveConfig(val) {
  const clean = val.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/.+/i.test(clean)) return false;
  API_BASE = clean;
  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
    chrome.storage.local.set({ apiBase: API_BASE });
  } else {
    localStorage.setItem("vezilka_api_base", API_BASE);
  }
  return true;
}

async function checkHealth() {
  const dot = document.getElementById("statusDot");
  const txt = document.getElementById("statusText");
  try {
    const res = await fetch(`${API_BASE}/health`, fetchOpts());
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data || data.status !== "ok") throw new Error("Unhealthy");
    dot.classList.remove("off");
    txt.textContent = `${data.qwen_model || "AI"} · OK`;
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
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const list = (data.emails || []).slice(0, 8);
    if (!list.length) {
      box.textContent = "Нема проверени мејлови.";
      return;
    }
    box.innerHTML = list.map(e => {
      const s = Number(e.safety_score || 5);
      const cls = scoreClass(s);
      const cat = e.extracted?.category || e.safety_verdict || "";
      return `
        <div class="inbox-item">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
            <strong style="font-size:12.5px;">${esc(e.sender_name)}</strong>
            <span class="badge res-${cls}">${s}/10 · ${esc(cat)}</span>
          </div>
          <div style="font-size:12px; color:#334155; margin-top:3px;">${esc(e.subject)}</div>
          <div style="font-size:11px; color:#64748b; margin-top:2px;">${esc(e.sender_email)}</div>
        </div>`;
    }).join("");
    box.querySelectorAll(".inbox-item").forEach(el => {
      el.addEventListener("click", () => openUrl(API_BASE));
    });
  } catch (err) {
    box.textContent = "Грешка при поврзување: " + err.message;
  }
}

function openUrl(url) {
  if (!/^https?:\/\//i.test(url)) return;
  if (typeof chrome !== "undefined" && chrome.tabs) {
    chrome.tabs.create({ url });
  } else {
    window.open(url, "_blank");
  }
}

// Injected into any webmail tab: scans visible inbox rows OR open email
function pageScanFn() {
  document.querySelectorAll("[data-vz-idx]").forEach(el => el.removeAttribute("data-vz-idx"));
  const isVisible = el => el && el.offsetParent !== null && el.getBoundingClientRect().height > 0;
  const host = window.location.hostname;

  // 1. Test-mail inbox rows
  const testRows = Array.from(document.querySelectorAll('[data-vezilka-row="1"]')).filter(isVisible);
  if (testRows.length > 0) {
    return {
      mode: "inbox",
      provider: "test-mail",
      rows: testRows.slice(0, 100).map((el, idx) => {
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

  // 2. Gmail
  if (host.includes("mail.google.com")) {
    const openSubj = Array.from(document.querySelectorAll("h2.hP")).find(isVisible);
    if (openSubj) {
      const visibleSenders = Array.from(document.querySelectorAll("span.gD")).filter(isVisible);
      const visibleBodies = Array.from(document.querySelectorAll("div.a3s.aiL")).filter(isVisible);
      const senderEl = visibleSenders[visibleSenders.length - 1] || document.querySelector("span.gD");
      const bodyEl = visibleBodies[visibleBodies.length - 1] || document.querySelector("div.a3s.aiL");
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
    const root = document.querySelector('div[role="main"]') || document;
    const gmailRows = Array.from(root.querySelectorAll("tr.zA")).filter(isVisible).slice(0, 100);
    if (gmailRows.length > 0) {
      return {
        mode: "inbox",
        provider: "gmail",
        rows: gmailRows.map((tr, idx) => {
          tr.setAttribute("data-vz-idx", String(idx));
          const sEl =
            Array.from(tr.querySelectorAll(".yW span[email], .zF, .yP")).find(isVisible) ||
            tr.querySelector(".yW span[email], .zF, .yP");
          const subjEl = Array.from(tr.querySelectorAll(".bog, .bqe")).find(isVisible) || tr.querySelector(".bog, .bqe");
          const snipEl = Array.from(tr.querySelectorAll(".y2")).find(isVisible) || tr.querySelector(".y2");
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

  // 3. Outlook Web (single reading pane OR inbox list)
  if (host.includes("outlook.")) {
    const bodyEl = Array.from(document.querySelectorAll('[aria-label="Message body"], .UniqueMessageBody')).find(isVisible);
    if (bodyEl && bodyEl.innerText.trim().length > 20) {
      const subjEl = Array.from(document.querySelectorAll('[role="heading"][aria-level="2"], .allowTextSelection')).find(isVisible);
      const mailto = Array.from(document.querySelectorAll('a[href^="mailto:"]')).find(isVisible);
      return {
        mode: "single",
        email: {
          sender_name: mailto ? mailto.innerText.trim() : "",
          sender_email: mailto ? mailto.getAttribute("href").replace(/^mailto:/i, "").trim() : "",
          subject: subjEl ? subjEl.innerText.trim() : document.title,
          body: bodyEl.innerText.trim(),
        },
      };
    }
    const outRows = Array.from(document.querySelectorAll('[role="option"][aria-label]')).filter(isVisible).slice(0, 100);
    if (outRows.length > 0) {
      return {
        mode: "inbox",
        provider: "outlook",
        rows: outRows.map((row, idx) => {
          row.setAttribute("data-vz-idx", String(idx));
          const txt = row.innerText || row.getAttribute("aria-label") || "";
          const lines = txt.split("\n").map(s => s.trim()).filter(Boolean);
          const emailMatch = txt.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
          return {
            idx,
            sender_name: lines[0] || "",
            sender_email: emailMatch ? emailMatch[0] : "",
            subject: lines[1] || txt.slice(0, 80),
            snippet: lines.slice(2).join(" ").slice(0, 140),
          };
        }),
      };
    }
  }

  // 4. Other webmail providers (Yahoo, Roundcube, Proton, Zoho)
  const genericListSel = '[data-test-id="message-list-item"], tr.message, [data-testid="message-item"], .zmList';
  const otherRows = Array.from(document.querySelectorAll(genericListSel)).filter(isVisible).slice(0, 100);
  if (otherRows.length > 0) {
    return {
      mode: "inbox",
      provider: "webmail",
      rows: otherRows.map((row, idx) => {
        row.setAttribute("data-vz-idx", String(idx));
        const txt = (row.innerText || "").trim();
        const lines = txt.split("\n").map(s => s.trim()).filter(Boolean);
        const emailMatch = txt.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
        return {
          idx,
          sender_name: lines[0] || "",
          sender_email: emailMatch ? emailMatch[0] : "",
          subject: lines[1] || lines[0] || "",
          snippet: lines.slice(2).join(" ").slice(0, 140),
        };
      }),
    };
  }

  // 5. Open test-mail detail OR universal visible-text fallback on any site
  const elName = document.getElementById("vezilka-sender-name");
  const elEmail = document.getElementById("vezilka-sender-email");
  const elSubj = document.getElementById("vezilka-subject");
  const elBody = document.getElementById("vezilka-body");
  if (isVisible(elEmail) || isVisible(elSubj)) {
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

  const selText = window.getSelection ? window.getSelection().toString().trim() : "";
  const pageText = selText || (document.body ? document.body.innerText.trim().slice(0, 4000) : "");
  if (pageText.length > 40) {
    const emailMatch = pageText.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    return {
      mode: "single",
      email: {
        sender_name: host,
        sender_email: emailMatch ? emailMatch[0] : "",
        subject: document.title || host,
        body: pageText,
      },
    };
  }

  return { mode: "none" };
}

// Injected into the email provider tab: stamps colored 1/10 .. 10/10 badges into visible slots!
function pageInjectBadgesFn(scoredRows) {
  document.querySelectorAll(".vz-injected-badge").forEach(b => b.remove());
  const isVisible = el => el && el.offsetParent !== null && el.getBoundingClientRect().height > 0;

  for (const item of scoredRows) {
    const row = document.querySelector(`[data-vz-idx="${item.idx}"]`);
    if (!row || !isVisible(row)) continue;

    const s = Number(item.score || 5);
    const bg = s <= 3 ? "#fef2f2" : s <= 6 ? "#fffbeb" : "#ecfdf5";
    const fg = s <= 3 ? "#b91c1c" : s <= 6 ? "#b45309" : "#047857";
    const bd = s <= 3 ? "#fca5a5" : s <= 6 ? "#fcd34d" : "#6ee7b7";

    const badge = document.createElement("span");
    badge.className = "vz-injected-badge";
    badge.textContent = `${s}/10`;
    badge.title = `Везилка Mail Guard AI (${s}/10 · ${item.verdict}): ${item.reason}`;
    badge.style.cssText = [
      `display:inline-flex`,
      `align-items:center`,
      `justify-content:center`,
      `flex-shrink:0`,
      `padding:2px 7px`,
      `margin:0 6px 0 0`,
      `border-radius:999px`,
      `font-size:11px`,
      `font-weight:800`,
      `line-height:1.2`,
      `font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif`,
      `background:${bg}`,
      `color:${fg}`,
      `border:1px solid ${bd}`,
      `white-space:nowrap`,
      `vertical-align:middle`,
      `z-index:9999`,
    ].join(";");

    const slot =
      Array.from(row.querySelectorAll('[data-vezilka-badge-slot="1"], .yW, .bog, .bqe')).find(isVisible) || row;
    slot.prepend(badge);
  }
}

function renderSingleResult(e, cached = false) {
  const s = Number(e.safety_score || 5);
  const cls = scoreClass(s);
  const ex = e.extracted || {};
  const category = ex.category || e.safety_verdict || "Email";
  const summary = ex.summary || (e.flags && e.flags[0]) || "Нема детектирани фишинг индикатори.";
  const action = ex.recommended_action || (s <= 3 ? "Не кликајте линкови — Карантин" : "Безбеден за читање");

  const flagsHtml = (e.flags || []).length
    ? `<ul class="flags">${e.flags.slice(0, 5).map(f => `<li>${esc(f)}</li>`).join("")}</ul>`
    : `<div style="margin-top:8px; font-size:12px; font-weight:600;">✓ Нема детектирани фишинг или сомнителни сигнали.</div>`;

  document.getElementById("resultContainer").innerHTML = `
    <div class="result-card res-${cls}">
      <div class="verdict-title">
        <span>${verdictHeadline(s)}</span>
        <span>${s}/10</span>
      </div>
      <div class="verdict-sub">
        ${esc(e.sender_name)} &lt;${esc(e.sender_email)}&gt; · ${esc(category)} ${cached ? "(кеширано)" : "(live Qwen4)"}
      </div>
      <div class="kv">
        <strong>AI Оценка:</strong> ${esc(summary)}<br/>
        <strong>Препорака:</strong> ${esc(action)}
      </div>
      ${flagsHtml}
      <div style="display:flex; gap:6px; margin-top:12px;">
        ${e.id ? `<button class="btn-danger btn-sm" id="btnQuarantineRes">Блокирај / Карантин</button>` : ""}
        <button class="btn-secondary btn-sm" style="flex:1;" id="btnOpenDash">Отвори Dashboard ↗</button>
      </div>
    </div>`;

  const qBtn = document.getElementById("btnQuarantineRes");
  if (qBtn && e.id) {
    qBtn.addEventListener("click", async () => {
      qBtn.disabled = true;
      try {
        const res = await fetch(`${API_BASE}/api/emails/${encodeURIComponent(e.id)}/quarantine`, fetchOpts({
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ actor: "Mail Guard Extension", reason: "Означен како фишинг преку екстензија" }),
        }));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        qBtn.textContent = "Блокирано ✓";
      } catch {
        qBtn.disabled = false;
        qBtn.textContent = "Грешка — обиди се пак";
      }
    });
  }
  document.getElementById("btnOpenDash").addEventListener("click", () => openUrl(API_BASE));
}

function renderInboxSummary(scoredRows) {
  const crit = scoredRows.filter(r => Number(r.score) <= 3).length;
  const warn = scoredRows.filter(r => Number(r.score) >= 4 && Number(r.score) <= 6).length;
  const safe = scoredRows.filter(r => Number(r.score) >= 7).length;

  const listHtml = scoredRows.slice(0, 8).map(r => {
    const s = Number(r.score || 5);
    const cls = scoreClass(s);
    return `
      <div class="inbox-item" style="cursor:default;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
          <strong style="font-size:12px;">${esc(r.sender_name || r.sender_email || "Непознат")}</strong>
          <span class="badge res-${cls}">${s}/10</span>
        </div>
        <div style="font-size:11.5px; color:#334155; margin-top:2px;">${esc(r.subject)}</div>
        <div style="font-size:11px; color:#64748b; margin-top:2px;">${esc(r.reason)}</div>
      </div>`;
  }).join("");

  document.getElementById("resultContainer").innerHTML = `
    <div style="background:#ecfdf5; border:1px solid #6ee7b7; color:#065f46; border-radius:8px; padding:10px 12px; margin-bottom:10px; font-size:12.5px;">
      <strong>✓ Означени сите ${scoredRows.length} видливи мејлови!</strong><br/>
      🛑 Фишинг: <strong>${crit}</strong> · ⚠️ Сомнителни: <strong>${warn}</strong> · ✅ Сигурни: <strong>${safe}</strong>
    </div>
    ${listHtml}
  `;
}

async function autoScanCurrentTab() {
  const box = document.getElementById("resultContainer");
  box.innerHTML = `<div class="scanning-box">⏳ Скенирам мејлови на активниот таб...</div>`;

  if (typeof chrome === "undefined" || !chrome.tabs) {
    box.innerHTML = `<div class="scanning-box">Отвори преку Firefox/Brave екстензијата.</div>`;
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
        Отвори <strong>Gmail, Outlook, Yahoo, Roundcube, Proton</strong> или кој било мејл за инстант AI проверка (1/10 – 10/10).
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

      box.innerHTML = `<div class="scanning-box">🔍 Qwen4 AI проверува: <strong>${esc(resp.sender_email || resp.subject)}</strong>...</div>`;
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
    const msg = document.getElementById("settingsMsg");
    if (!saveConfig(document.getElementById("apiBaseInput").value)) {
      msg.textContent = "Внеси валиден http:// или https:// URL.";
      return;
    }
    msg.textContent = "Зачувано!";
    await checkHealth();
  });

  document.getElementById("scanForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    const btn = document.getElementById("btnAnalyze");
    btn.disabled = true;
    btn.textContent = "AI проверува (Qwen4)...";
    try {
      const payload = {
        sender_name: document.getElementById("sender_name").value,
        sender_email: document.getElementById("sender_email").value,
        subject: document.getElementById("subject").value,
        body: document.getElementById("body").value,
      };
      const res = await fetch(`${API_BASE}/api/emails/quick-check`, fetchOpts({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }));
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
      document.getElementById("manualDetails").open = false;
      renderSingleResult(data.email, data.cached);
    } catch (err) {
      document.getElementById("resultContainer").innerHTML =
        `<div class="result-card res-crit">Грешка: ${esc(err.message)}</div>`;
    } finally {
      btn.disabled = false;
      btn.textContent = "Провери со AI агент (Qwen4)";
    }
  });
});
