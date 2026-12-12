let API_BASE = "https://team69--ajhak.reporun.finki.net.mk";

const ICONS = {
  crit: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>',
  warn: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
  safe: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>',
  scan: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>',
};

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

function verdictLabel(score) {
  const n = Number(score || 5);
  if (n <= 3) return "Критичен ризик / Фишинг";
  if (n <= 6) return "Потребна проверка";
  return "Потврдено безбеден";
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
    if (res.status === 401) {
      dot.classList.add("off");
      txt.textContent = "login 401";
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data || data.status !== "ok") throw new Error("Unhealthy");
    dot.classList.remove("off");
    txt.textContent = `${data.qwen_model || "qwen4"} · live`;
  } catch {
    dot.classList.add("off");
    txt.textContent = "offline";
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
      box.textContent = "Нема евидентирани проверки.";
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
            <span class="badge res-${cls}">${s}/10</span>
          </div>
          <div style="font-size:12px; color:#27272a; margin-top:2px;">${esc(e.subject)}</div>
          <div class="mono" style="font-size:10.5px; color:#71717a; margin-top:3px;">${esc(e.sender_email)} · ${esc(cat)}</div>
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

function pageScanFn() {
  document.querySelectorAll("[data-vz-idx]").forEach(el => el.removeAttribute("data-vz-idx"));
  const isVisible = el => el && el.offsetParent !== null && el.getBoundingClientRect().height > 0;
  const host = window.location.hostname;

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

function pageInjectBadgesFn(scoredRows) {
  document.querySelectorAll(".vz-injected-badge").forEach(b => b.remove());
  const isVisible = el => el && el.offsetParent !== null && el.getBoundingClientRect().height > 0;

  for (const item of scoredRows) {
    const row = document.querySelector(`[data-vz-idx="${item.idx}"]`);
    if (!row || !isVisible(row)) continue;

    const s = Number(item.score || 5);
    const bg = s <= 3 ? "#fef2f2" : s <= 6 ? "#fffbeb" : "#ecfdf5";
    const fg = s <= 3 ? "#dc2626" : s <= 6 ? "#b45309" : "#047857";
    const bd = s <= 3 ? "#fecaca" : s <= 6 ? "#fde68a" : "#a7f3d0";

    const badge = document.createElement("span");
    badge.className = "vz-injected-badge";
    badge.textContent = `${s}/10`;
    badge.title = `Vezilka Mail Guard (${s}/10 · ${item.verdict}): ${item.reason}`;
    badge.style.cssText = [
      `display:inline-flex`,
      `align-items:center`,
      `justify-content:center`,
      `flex-shrink:0`,
      `padding:1px 6px`,
      `margin:0 6px 0 0`,
      `border-radius:4px`,
      `font-size:11px`,
      `font-weight:700`,
      `font-variant-numeric:tabular-nums`,
      `line-height:1.3`,
      `font-family:ui-monospace,SFMono-Regular,Menlo,monospace`,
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
  const action = ex.recommended_action || (s <= 3 ? "Не кликајте линкови — преместете во карантин" : "Безбеден за читање");

  const flagsHtml = (e.flags || []).length
    ? `<ul class="flags">${e.flags.slice(0, 5).map(f => `<li>${esc(f)}</li>`).join("")}</ul>`
    : `<div style="margin-bottom:10px; font-size:12px; color:#52525b;">Нема детектирани индикатори за фишинг или лажно претставување.</div>`;

  document.getElementById("resultContainer").innerHTML = `
    <div class="verdict-card">
      <div class="verdict-strip strip-${cls}">
        <div class="verdict-left">
          ${ICONS[cls]}
          <span>${verdictLabel(s)}</span>
        </div>
        <span class="score-mono">${s} / 10</span>
      </div>
      <div class="verdict-body">
        <div class="meta-line">${esc(e.sender_email || e.sender_name)} · ${esc(category)} · ${cached ? "cached" : "qwen4"}</div>
        <p class="summary-text">${esc(summary)}</p>
        <div class="rec-bar"><strong>Препорака:</strong> ${esc(action)}</div>
        ${flagsHtml}
        <div class="card-actions">
          ${e.id ? `<button class="btn-danger btn-sm" id="btnQuarantineRes" type="button">Блокирај</button>` : ""}
          <button class="btn-secondary btn-sm" style="flex:1;" id="btnOpenDash" type="button">Отвори во Конзола</button>
        </div>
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
          body: JSON.stringify({ actor: "Mail Guard Extension", reason: "Пријавен фишинг преку екстензија" }),
        }));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        qBtn.textContent = "Блокирано";
      } catch {
        qBtn.disabled = false;
        qBtn.textContent = "Обиди се пак";
      }
    });
  }
  document.getElementById("btnOpenDash").addEventListener("click", () => openUrl(API_BASE));
}

function renderInboxSummary(scoredRows) {
  const crit = scoredRows.filter(r => Number(r.score) <= 3).length;
  const warn = scoredRows.filter(r => Number(r.score) >= 4 && Number(r.score) <= 6).length;
  const safe = scoredRows.filter(r => Number(r.score) >= 7).length;

  const listHtml = scoredRows.slice(0, 7).map(r => {
    const s = Number(r.score || 5);
    const cls = scoreClass(s);
    return `
      <div class="inbox-item" style="cursor:default;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
          <strong style="font-size:12px;">${esc(r.sender_name || r.sender_email || "Непознат")}</strong>
          <span class="badge res-${cls}">${s}/10</span>
        </div>
        <div style="font-size:11.5px; color:#27272a; margin-top:2px;">${esc(r.subject)}</div>
        <div style="font-size:11px; color:#71717a; margin-top:2px;">${esc(r.reason)}</div>
      </div>`;
  }).join("");

  document.getElementById("resultContainer").innerHTML = `
    <div class="kpi-strip">
      <div class="kpi-cell"><div class="kpi-label">Критични</div><div class="kpi-val kpi-crit">${crit}</div></div>
      <div class="kpi-cell"><div class="kpi-label">Сомнителни</div><div class="kpi-val kpi-warn">${warn}</div></div>
      <div class="kpi-cell"><div class="kpi-label">Сигурни</div><div class="kpi-val kpi-safe">${safe}</div></div>
    </div>
    ${listHtml}
  `;
}

async function autoScanCurrentTab() {
  const box = document.getElementById("resultContainer");
  box.innerHTML = `<div class="scanning-box">${ICONS.scan}<span>Скенирање на активниот таб...</span></div>`;

  if (typeof chrome === "undefined" || !chrome.tabs) {
    box.innerHTML = `<div class="scanning-box">Отвори преку инсталираната екстензија.</div>`;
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
      box.innerHTML = `<div class="scanning-box">Отвори Gmail, Outlook, Yahoo, Roundcube или Proton за автоматска инспекција.</div>`;
      return;
    }

    if (scan.mode === "inbox" && scan.rows.length > 0) {
      const apiRes = await fetch(`${API_BASE}/api/emails/batch-score`, fetchOpts({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: scan.rows }),
      }));
      if (apiRes.status === 401) throw new Error("Потребна е најава на RepoRun (HTTP 401)");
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

      box.innerHTML = `<div class="scanning-box">${ICONS.scan}<span>Qwen4 анализира: <strong class="mono">${esc(resp.sender_email || resp.subject)}</strong></span></div>`;
      const apiRes = await fetch(`${API_BASE}/api/emails/quick-check`, fetchOpts({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(resp),
      }));
      if (apiRes.status === 401) throw new Error("Потребна е најава на RepoRun (HTTP 401)");
      const data = await apiRes.json();
      if (!apiRes.ok) throw new Error(data.detail || `HTTP ${apiRes.status}`);
      renderSingleResult(data.email, data.cached);
    }
  } catch (err) {
    box.innerHTML = `
      <div class="verdict-card">
        <div class="verdict-strip strip-crit">
          <div class="verdict-left">${ICONS.crit}<span>Грешка при скенирање</span></div>
        </div>
        <div class="verdict-body">
          <p class="summary-text">${esc(err.message)}</p>
        </div>
      </div>`;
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
    msg.textContent = "Зачувано.";
    await checkHealth();
  });

  document.getElementById("scanForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    const btn = document.getElementById("btnAnalyze");
    btn.disabled = true;
    btn.textContent = "Анализирам...";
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
      if (res.status === 401) throw new Error("Потребна е најава на RepoRun (HTTP 401)");
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
      document.getElementById("manualDetails").open = false;
      renderSingleResult(data.email, data.cached);
    } catch (err) {
      document.getElementById("resultContainer").innerHTML = `
        <div class="verdict-card">
          <div class="verdict-strip strip-crit"><div class="verdict-left">${ICONS.crit}<span>Грешка</span></div></div>
          <div class="verdict-body"><p class="summary-text">${esc(err.message)}</p></div>
        </div>`;
    } finally {
      btn.disabled = false;
      btn.textContent = "Анализирај со Qwen4";
    }
  });
});
