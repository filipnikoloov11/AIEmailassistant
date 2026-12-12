const API_BASE = "https://team69--ajhak.reporun.finki.net.mk";
let activeTabId = null;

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
    // Vezilka AI palette: Crimson (#D7263D), Gold (#DCAE10), Forest (#046C4E); NO z-index so sticky header stays above!
    const bg = s <= 3 ? "#fdf1f2" : s <= 6 ? "#fef9e7" : "#eef9f3";
    const fg = s <= 3 ? "#b61e32" : s <= 6 ? "#8c6500" : "#046c4e";
    const bd = s <= 3 ? "#f5c2c9" : s <= 6 ? "#ecd482" : "#b5e4cc";

    const badge = document.createElement("span");
    badge.className = "vz-injected-badge";
    badge.textContent = `${s}/10`;
    badge.title = `Везилка Mail Guard (${s}/10): ${item.reason || item.verdict}`;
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
    ].join(";");

    const slot =
      Array.from(row.querySelectorAll('[data-vezilka-badge-slot="1"], .yW, .bog, .bqe')).find(isVisible) || row;
    slot.prepend(badge);
  }
}

// Clicks the target email row inside Gmail / Outlook / webmail to open it directly in the browser
function pageOpenRowFn(idx) {
  const row = document.querySelector(`[data-vz-idx="${idx}"]`);
  if (!row) return false;
  row.scrollIntoView({ behavior: "instant", block: "center" });
  const target = row.querySelector(".bog, .bqe, td.xY, a") || row;
  target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
  target.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
  target.click();
  return true;
}

async function submitTrainingFeedback(e, userLabel, btnEl, statusEl) {
  const payload = {
    email_id: e.id || null,
    sender_name: e.sender_name || "",
    sender_email: e.sender_email || "",
    subject: e.subject || "",
    body: e.body || "",
    ai_score: Number(e.safety_score || 5),
    ai_verdict: e.safety_verdict || "",
    ai_flags: e.flags || [],
    user_label: userLabel,
    reviewer: "extension-user",
  };
  try {
    const res = await fetch(`${API_BASE}/api/feedback`, fetchOpts({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    document.querySelectorAll(".fb-btn").forEach(b => {
      b.classList.remove("picked");
      b.disabled = true;
    });
    btnEl.classList.add("picked");
    if (statusEl) statusEl.textContent = "Зачувано за тренинг";
  } catch (err) {
    if (statusEl) statusEl.textContent = "Грешка: " + err.message;
  }
}

function renderMeter(score) {
  const n = Math.max(1, Math.min(10, Number(score || 5)));
  const cls = scoreClass(n);
  let segs = "";
  for (let i = 1; i <= 10; i++) {
    segs += `<span class="meter-seg ${i <= n ? `on-${cls}` : ""}"></span>`;
  }
  return `<span class="meter" aria-hidden="true">${segs}</span>`;
}

function initialLetter(name, email) {
  const src = (name || email || "?").trim();
  return src ? src[0].toUpperCase() : "?";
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
        <div class="score-cluster">
          ${renderMeter(s)}
          <span class="score-mono">${s}/10</span>
        </div>
      </div>
      <div class="verdict-body">
        <div class="sender-chip">
          <div class="sender-left">
            <span class="avatar">${esc(initialLetter(e.sender_name, e.sender_email))}</span>
            <div style="min-width:0;">
              <div style="font-weight:600; font-size:12.5px; color:var(--ink);">${esc(e.sender_name || e.sender_email)}</div>
              <div class="meta-line">${esc(e.sender_email || "")}</div>
            </div>
          </div>
          <span class="cat-tag">${esc(category)}</span>
        </div>
        <p class="summary-text">${esc(summary)}</p>
        <div class="rec-bar"><strong>Препорака:</strong> ${esc(action)}</div>
        ${flagsHtml}
        ${e.id ? `<div class="card-actions"><button class="btn-danger btn-sm" style="width:100%;" id="btnQuarantineRes" type="button">Блокирај</button></div>` : ""}
        <div class="fb-box">
          <div class="fb-title">
            <span>Оцени го AI одговорот (за тренинг)</span>
            <span class="mono" id="fbStatus" style="color:var(--safe-fg);"></span>
          </div>
          <div class="fb-row">
            <button class="fb-btn" data-label="correct" type="button">Точно</button>
            <button class="fb-btn" data-label="false_positive" type="button">Лажен аларм</button>
            <button class="fb-btn" data-label="false_negative" type="button">Пропуштен фишинг</button>
          </div>
        </div>
      </div>
    </div>`;

  const statusEl = document.getElementById("fbStatus");
  document.querySelectorAll(".fb-btn").forEach(btn => {
    btn.addEventListener("click", () => submitTrainingFeedback(e, btn.dataset.label, btn, statusEl));
  });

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
}

function renderInboxSummary(scoredRows) {
  const crit = scoredRows.filter(r => Number(r.score) <= 3).length;
  const warn = scoredRows.filter(r => Number(r.score) >= 4 && Number(r.score) <= 6).length;
  const safe = scoredRows.filter(r => Number(r.score) >= 7).length;

  const listHtml = scoredRows.slice(0, 12).map(r => {
    const s = Number(r.score || 5);
    const cls = scoreClass(s);
    return `
      <div class="inbox-item" data-open-idx="${Number(r.idx)}" title="Кликни за да го отвориш мејлот во прелистувачот">
        <span class="avatar">${esc(initialLetter(r.sender_name, r.sender_email))}</span>
        <div class="inbox-item-main">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
            <strong style="font-size:12px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(r.sender_name || r.sender_email || "Непознат")}</strong>
            <span class="badge res-${cls}">${s}/10</span>
          </div>
          <div style="font-size:11.5px; color:var(--ink-2); margin-top:1px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(r.subject)}</div>
          <div style="font-size:11px; color:var(--muted); margin-top:1px;">${esc(r.reason)}</div>
        </div>
      </div>`;
  }).join("");

  document.getElementById("resultContainer").innerHTML = `
    <div class="kpi-strip">
      <div class="kpi-cell"><div class="kpi-label">Критични</div><div class="kpi-val kpi-crit">${crit}</div></div>
      <div class="kpi-cell"><div class="kpi-label">Сомнителни</div><div class="kpi-val kpi-warn">${warn}</div></div>
      <div class="kpi-cell"><div class="kpi-label">Сигурни</div><div class="kpi-val kpi-safe">${safe}</div></div>
    </div>
    <div style="font-size:11px; color:var(--muted); margin-bottom:6px;">Кликни на мејл за да се отвори директно во прелистувачот:</div>
    <div class="inbox-list-wrap">${listHtml}</div>
  `;

  document.querySelectorAll(".inbox-item[data-open-idx]").forEach(el => {
    el.addEventListener("click", async () => {
      if (activeTabId === null || !chrome.scripting) return;
      const idx = Number(el.getAttribute("data-open-idx"));
      try {
        await chrome.scripting.executeScript({
          target: { tabId: activeTabId },
          func: pageOpenRowFn,
          args: [idx],
        });
        window.close();
      } catch (_e) {}
    });
  });
}

async function autoScanCurrentTab() {
  const box = document.getElementById("resultContainer");
  box.innerHTML = `<div class="scanning-box"><span class="vz-spinner" aria-hidden="true"></span><span>Скенирање на активниот таб...</span></div>`;

  if (typeof chrome === "undefined" || !chrome.tabs) {
    box.innerHTML = `<div class="scanning-box">Отвори преку инсталираната екстензија.</div>`;
    return;
  }

  try {
    const tabs = await new Promise(resolve =>
      chrome.tabs.query({ active: true, currentWindow: true }, resolve)
    );
    if (!tabs || !tabs[0]) throw new Error("Нема активен таб");
    activeTabId = tabs[0].id;

    const results = await chrome.scripting.executeScript({
      target: { tabId: activeTabId },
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
        target: { tabId: activeTabId },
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

      box.innerHTML = `<div class="scanning-box"><span class="vz-spinner" aria-hidden="true"></span><span>Везилка анализира: <strong class="mono">${esc(resp.sender_email || resp.subject)}</strong></span></div>`;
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

function updateAlwaysOnUI(enabled) {
  const toggle = document.getElementById("alwaysOnToggle");
  const desc = document.getElementById("modeDesc");
  if (toggle) toggle.checked = !!enabled;
  if (desc) {
    desc.textContent = enabled
      ? "Активно — автоматски означува мејлови и прикажува AI панел при отворање."
      : "Рачен режим — проверува кога ќе кликнеш на екстензијата.";
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
    chrome.storage.local.get(["alwaysOn"], res => updateAlwaysOnUI(res && res.alwaysOn === true));
    const toggle = document.getElementById("alwaysOnToggle");
    if (toggle) {
      toggle.addEventListener("change", () => {
        const val = toggle.checked;
        chrome.storage.local.set({ alwaysOn: val });
        updateAlwaysOnUI(val);
      });
    }
  }
  await checkHealth();
  await autoScanCurrentTab();

  document.getElementById("btnAutoFill").addEventListener("click", () => autoScanCurrentTab());
  document.getElementById("openFullApp").addEventListener("click", ev => {
    ev.preventDefault();
    openUrl(API_BASE);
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
