// Vezilka Mail Guard — Persistent Always-On auto-tagger & pinned Shadow DOM security panel.
(() => {
  if (window.__vzContentLoaded) return;
  window.__vzContentLoaded = true;

  let alwaysOn = false;
  let observer = null;
  let debounceTimer = null;
  let lastInboxSig = "";
  let lastEmailSig = "";
  let inFlight = false;
  let minimized = false;
  let currentState = { mode: "idle" };

  const isVisible = el => el && el.offsetParent !== null && el.getBoundingClientRect().height > 0;

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, c => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }

  function scoreTier(s) {
    const n = Number(s || 5);
    if (n <= 3) return "crit";
    if (n <= 6) return "warn";
    return "safe";
  }

  function verdictText(s) {
    const n = Number(s || 5);
    if (n <= 3) return "Критичен ризик — фишинг";
    if (n <= 6) return "Потребна проверка";
    return "Потврдено безбеден";
  }

  function sendBg(msg) {
    return new Promise(resolve => {
      try {
        chrome.runtime.sendMessage(msg, resp => {
          if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
          else resolve(resp || { ok: false, error: "No response" });
        });
      } catch (err) {
        resolve({ ok: false, error: err.message });
      }
    });
  }

  function removeDock() {
    const host = document.getElementById("vz-persistent-dock");
    if (host) host.remove();
  }

  function removeBadges() {
    document.querySelectorAll(".vz-injected-badge").forEach(b => b.remove());
  }

  function ensureDock() {
    let host = document.getElementById("vz-persistent-dock");
    if (!host) {
      host = document.createElement("div");
      host.id = "vz-persistent-dock";
      // Mounted on documentElement so Gmail/Outlook SPA navigation NEVER removes it
      host.style.cssText = "position:fixed; top:12px; right:18px; z-index:2147483640; pointer-events:auto;";
      document.documentElement.appendChild(host);
      host.attachShadow({ mode: "open" });
    }
    return host.shadowRoot;
  }

  function renderDock(state) {
    if (!alwaysOn) { removeDock(); return; }
    currentState = state;
    const shadow = ensureDock();

    const css = `
      <style>
        :host { all: initial; font-family: "IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
        * { box-sizing: border-box; }
        .dock {
          width: 372px;
          max-width: calc(100vw - 32px);
          background: #ffffff;
          border: 1px solid #ece3d3;
          border-top: 3px solid #d7263d;
          border-radius: 9px;
          color: #181414;
          font-size: 12.5px;
          line-height: 1.48;
          box-shadow: 0 8px 24px rgba(24, 20, 20, 0.14);
          overflow: hidden;
        }
        .dock.mini { width: auto; }
        .bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding: 9px 12px;
          background: #fbf6ee;
          border-bottom: 1px solid #ece3d3;
        }
        .dock.mini .bar { border-bottom: none; }
        .bar-crit { background: #fdf1f2; color: #b61e32; border-bottom-color: #f5c2c9; }
        .bar-warn { background: #fef9e7; color: #8c6500; border-bottom-color: #ecd482; }
        .bar-safe { background: #eef9f3; color: #046c4e; border-bottom-color: #b5e4cc; }
        .left { display: flex; align-items: center; gap: 7px; font-weight: 700; font-size: 12.5px; min-width: 0; }
        .mark {
          width: 18px; height: 18px; border-radius: 4px; background: #d7263d; color: #fff;
          display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
        }
        .right { display: flex; align-items: center; gap: 7px; flex-shrink: 0; }
        .meter { display: inline-flex; gap: 2px; }
        .seg { width: 3.5px; height: 11px; border-radius: 1px; background: rgba(24,20,20,0.12); }
        .seg.on-crit { background: #d7263d; }
        .seg.on-warn { background: #dcae10; }
        .seg.on-safe { background: #059669; }
        .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums; font-weight: 700; font-size: 12px; }
        .min-btn {
          background: transparent; border: 1px solid rgba(24,20,20,0.18); color: inherit;
          width: 22px; height: 22px; border-radius: 4px; cursor: pointer; font-weight: 700;
          display: inline-flex; align-items: center; justify-content: center; padding: 0; line-height: 1;
        }
        .min-btn:hover { background: rgba(24,20,20,0.08); }
        .body { padding: 11px 12px; background: #ffffff; max-height: 62vh; overflow-y: auto; }
        .summary { margin: 0 0 8px; color: #181414; font-size: 12.5px; }
        .flags { margin: 0 0 9px; padding-left: 16px; color: #4a423c; font-size: 12px; }
        .flags li { margin-bottom: 3px; }
        .kpi { display: flex; gap: 10px; font-size: 11.5px; color: #4a423c; padding: 8px 12px; background: #ffffff; }
        .kpi strong { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
        .foot {
          display: flex; flex-direction: column; gap: 7px;
          padding-top: 9px; border-top: 1px solid #ece3d3;
        }
        .fb-row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 5px; }
        .fb-lbl { font-size: 11px; color: #7a7067; display: flex; justify-content: space-between; }
        button.act {
          font-family: inherit; font-size: 11px; font-weight: 600;
          padding: 5px 6px; border-radius: 5px;
          border: 1px solid #dfd3c0; background: #fbf6ee; color: #181414; cursor: pointer;
        }
        button.act:hover:not(:disabled) { border-color: #181414; background: #ffffff; }
        button.act:disabled { opacity: 0.55; cursor: not-allowed; }
        button.act.picked { background: #181414; color: #ffffff; border-color: #181414; }
        button.danger { color: #b61e32; border-color: #f5c2c9; background: #fdf1f2; width: 100%; }
        button.danger:hover:not(:disabled) { background: #d7263d; color: #ffffff; border-color: #d7263d; }
        .spin {
          width: 14px; height: 14px; border-radius: 50%;
          border: 2px solid #dfd3c0; border-top-color: #d7263d;
          flex-shrink: 0; animation: vzspin 0.75s linear infinite;
        }
        .load-bar { position: relative; overflow: hidden; }
        .load-bar::after {
          content: ""; position: absolute; left: 0; bottom: 0; height: 2.5px; width: 38%;
          background: linear-gradient(90deg, transparent, #d7263d, #dcae10, transparent);
          animation: vzslide 1.2s ease-in-out infinite;
        }
        @keyframes vzspin { to { transform: rotate(360deg); } }
        @keyframes vzslide { 0% { transform: translateX(-120%); } 100% { transform: translateX(320%); } }
        @media (prefers-reduced-motion: reduce) { .spin, .load-bar::after { animation: none; } }
      </style>
    `;

    const shieldSvg = `<span class="mark"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg></span>`;

    if (minimized) {
      const scoreBadge = state.email ? `<span class="mono">${Number(state.email.safety_score)}/10</span>` : `<span class="mono">Always On</span>`;
      const tier = state.email ? `bar-${scoreTier(state.email.safety_score)}` : "";
      shadow.innerHTML = `${css}<div class="dock mini"><div class="bar ${tier}"><div class="left">${shieldSvg}<span>Везилка</span></div><div class="right">${scoreBadge}<button class="min-btn" id="btnToggleMin" title="Прошири">+</button></div></div></div>`;
      shadow.getElementById("btnToggleMin").addEventListener("click", () => { minimized = false; renderDock(currentState); });
      return;
    }

    if (state.mode === "inbox") {
      shadow.innerHTML = `${css}
        <div class="dock">
          <div class="bar">
            <div class="left">${shieldSvg}<span>Везилка Mail Guard · Always On</span></div>
            <div class="right"><button class="min-btn" id="btnToggleMin" title="Скриј">–</button></div>
          </div>
          <div class="kpi">
            <span style="color:#b61e32;">Критични: <strong>${state.crit || 0}</strong></span>
            <span style="color:#8c6500;">Сомнителни: <strong>${state.warn || 0}</strong></span>
            <span style="color:#046c4e;">Сигурни: <strong>${state.safe || 0}</strong></span>
          </div>
        </div>`;
      shadow.getElementById("btnToggleMin").addEventListener("click", () => { minimized = true; renderDock(currentState); });
      return;
    }

    if (state.mode === "loading") {
      shadow.innerHTML = `${css}
        <div class="dock">
          <div class="bar load-bar">
            <div class="left"><span class="spin" aria-hidden="true"></span><span>Везилка анализира...</span></div>
            <div class="right"><span class="mono">clef + qwen4</span><button class="min-btn" id="btnToggleMin">–</button></div>
          </div>
        </div>`;
      shadow.getElementById("btnToggleMin").addEventListener("click", () => { minimized = true; renderDock(currentState); });
      return;
    }

    if (state.mode === "error") {
      shadow.innerHTML = `${css}
        <div class="dock">
          <div class="bar bar-crit">
            <div class="left">${shieldSvg}<span>Везилка Mail Guard</span></div>
            <div class="right"><button class="min-btn" id="btnToggleMin">–</button></div>
          </div>
          <div class="body"><p class="summary">${esc(state.error)}</p></div>
        </div>`;
      shadow.getElementById("btnToggleMin").addEventListener("click", () => { minimized = true; renderDock(currentState); });
      return;
    }

    if (state.mode === "single" && state.email) {
      const e = state.email;
      const s = Number(e.safety_score || 5);
      const tier = scoreTier(s);
      const ex = e.extracted || {};
      const summary = ex.summary || (e.flags && e.flags[0]) || "Нема детектирани фишинг индикатори.";
      const flagsHtml = (e.flags || []).length
        ? `<ul class="flags">${e.flags.slice(0, 4).map(f => `<li>${esc(f)}</li>`).join("")}</ul>`
        : "";
      let segs = "";
      for (let i = 1; i <= 10; i++) segs += `<span class="seg ${i <= s ? `on-${tier}` : ""}"></span>`;

      shadow.innerHTML = `${css}
        <div class="dock">
          <div class="bar bar-${tier}">
            <div class="left">${shieldSvg}<span>${verdictText(s)}</span></div>
            <div class="right">
              <span class="meter">${segs}</span>
              <span class="mono">${s}/10</span>
              <button class="min-btn" id="btnToggleMin" title="Смали">–</button>
            </div>
          </div>
          <div class="body">
            <p class="summary">${esc(summary)}</p>
            ${flagsHtml}
            <div class="foot">
              <div class="fb-lbl"><span>Оцени го AI одговорот (за тренинг)</span><span id="fbMsg" style="color:#046c4e;font-weight:600;"></span></div>
              <div class="fb-row">
                <button class="act" type="button" data-lbl="correct">Точно</button>
                <button class="act" type="button" data-lbl="false_positive">Лажен аларм</button>
                <button class="act" type="button" data-lbl="false_negative">Пропуштен фишинг</button>
              </div>
              ${e.id ? `<button class="act danger" type="button" id="btnBlock">Блокирај испраќач</button>` : ""}
            </div>
          </div>
        </div>`;

      shadow.getElementById("btnToggleMin").addEventListener("click", () => { minimized = true; renderDock(currentState); });

      const fbMsg = shadow.getElementById("fbMsg");
      shadow.querySelectorAll("button[data-lbl]").forEach(btn => {
        btn.addEventListener("click", async () => {
          const label = btn.getAttribute("data-lbl");
          shadow.querySelectorAll("button[data-lbl]").forEach(b => (b.disabled = true));
          const res = await sendBg({
            type: "SUBMIT_FEEDBACK",
            feedback: {
              email_id: e.id || null,
              sender_name: e.sender_name || "",
              sender_email: e.sender_email || "",
              subject: e.subject || "",
              body: e.body || "",
              ai_score: s,
              ai_verdict: e.safety_verdict || "",
              ai_flags: e.flags || [],
              user_label: label,
              reviewer: "always-on-dock",
            },
          });
          if (res.ok) {
            btn.classList.add("picked");
            if (fbMsg) fbMsg.textContent = "Зачувано";
          } else {
            shadow.querySelectorAll("button[data-lbl]").forEach(b => (b.disabled = false));
            if (fbMsg) fbMsg.textContent = "Грешка";
          }
        });
      });

      const blockBtn = shadow.getElementById("btnBlock");
      if (blockBtn && e.id) {
        blockBtn.addEventListener("click", async () => {
          blockBtn.disabled = true;
          const res = await sendBg({ type: "QUARANTINE_EMAIL", emailId: e.id });
          blockBtn.textContent = res.ok ? "Блокирано" : "Обиди се пак";
          if (!res.ok) blockBtn.disabled = false;
        });
      }
      return;
    }

    // Idle state (Always On active, waiting for inbox/email)
    shadow.innerHTML = `${css}
      <div class="dock mini">
        <div class="bar">
          <div class="left">${shieldSvg}<span>Везилка Always On</span></div>
          <div class="right"><button class="min-btn" id="btnToggleMin">–</button></div>
        </div>
      </div>`;
    shadow.getElementById("btnToggleMin").addEventListener("click", () => { minimized = true; renderDock(currentState); });
  }

  function scanPage() {
    const host = window.location.hostname;

    const testRows = Array.from(document.querySelectorAll('[data-vezilka-row="1"]')).filter(isVisible);
    if (testRows.length > 0) {
      return {
        mode: "inbox",
        rows: testRows.slice(0, 100).map((el, idx) => ({
          el,
          idx,
          sender_name: el.getAttribute("data-sender-name") || "",
          sender_email: el.getAttribute("data-sender-email") || "",
          subject: el.getAttribute("data-subject") || "",
          snippet: el.getAttribute("data-snippet") || "",
        })),
      };
    }

    if (host.includes("mail.google.com")) {
      const openSubj = Array.from(document.querySelectorAll("h2.hP")).find(isVisible);
      if (openSubj) {
        const visibleSenders = Array.from(document.querySelectorAll("span.gD")).filter(isVisible);
        const visibleBodies = Array.from(document.querySelectorAll("div.a3s.aiL")).filter(isVisible);
        const senderEl = visibleSenders[visibleSenders.length - 1] || document.querySelector("span.gD");
        const bodyEl = visibleBodies[visibleBodies.length - 1] || document.querySelector("div.a3s.aiL");
        if (bodyEl) {
          return {
            mode: "single",
            email: {
              sender_name: senderEl ? (senderEl.getAttribute("name") || senderEl.innerText.trim()) : "",
              sender_email: senderEl ? (senderEl.getAttribute("email") || "") : "",
              subject: openSubj.innerText.trim(),
              body: bodyEl.innerText.trim(),
            },
          };
        }
      }
      const root = document.querySelector('div[role="main"]') || document;
      const gmailRows = Array.from(root.querySelectorAll("tr.zA")).filter(isVisible).slice(0, 100);
      if (gmailRows.length > 0) {
        return {
          mode: "inbox",
          rows: gmailRows.map((tr, idx) => {
            const sEl = Array.from(tr.querySelectorAll(".yW span[email], .zF, .yP")).find(isVisible) || tr.querySelector(".yW span[email], .zF, .yP");
            const subjEl = Array.from(tr.querySelectorAll(".bog, .bqe")).find(isVisible) || tr.querySelector(".bog, .bqe");
            const snipEl = Array.from(tr.querySelectorAll(".y2")).find(isVisible) || tr.querySelector(".y2");
            return {
              el: tr,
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
          rows: outRows.map((row, idx) => {
            const txt = row.innerText || row.getAttribute("aria-label") || "";
            const lines = txt.split("\n").map(s => s.trim()).filter(Boolean);
            const emailMatch = txt.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
            return {
              el: row,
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

    const elBody = document.getElementById("vezilka-body");
    if (isVisible(elBody)) {
      const elName = document.getElementById("vezilka-sender-name");
      const elEmail = document.getElementById("vezilka-sender-email");
      const elSubj = document.getElementById("vezilka-subject");
      return {
        mode: "single",
        email: {
          sender_name: elName ? elName.innerText.trim() : "",
          sender_email: elEmail ? elEmail.innerText.trim() : "",
          subject: elSubj ? elSubj.innerText.trim() : document.title,
          body: elBody.innerText.trim(),
        },
      };
    }

    return { mode: "none" };
  }

  function injectInboxBadges(rows, results) {
    rows.forEach((r, i) => {
      const item = results[i];
      if (!item || !r.el) return;
      r.el.setAttribute("data-vz-idx", String(r.idx));
      r.el.querySelectorAll(".vz-injected-badge").forEach(b => b.remove());

      const s = Number(item.score || 5);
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

      const slot = Array.from(r.el.querySelectorAll('[data-vezilka-badge-slot="1"], .yW, .bog, .bqe')).find(isVisible) || r.el;
      slot.prepend(badge);
    });
  }

  async function runAlwaysOnScan() {
    if (!alwaysOn || inFlight) return;
    const scan = scanPage();
    if (scan.mode === "none") return;

    if (scan.mode === "inbox") {
      lastEmailSig = "";
      const sig = scan.rows.map(r => `${r.sender_email}|${r.subject}`).join(";;");
      const missingBadges = scan.rows.some(r => !r.el.querySelector(".vz-injected-badge"));
      if (sig === lastInboxSig && !missingBadges) return;

      inFlight = true;
      try {
        const items = scan.rows.map(({ sender_name, sender_email, subject, snippet }) => ({
          sender_name, sender_email, subject, snippet,
        }));
        const res = await sendBg({ type: "BATCH_SCORE", items });
        if (res.ok && res.data && Array.isArray(res.data.results)) {
          lastInboxSig = sig;
          injectInboxBadges(scan.rows, res.data.results);
          const list = res.data.results;
          renderDock({
            mode: "inbox",
            crit: list.filter(x => Number(x.score) <= 3).length,
            warn: list.filter(x => Number(x.score) >= 4 && Number(x.score) <= 6).length,
            safe: list.filter(x => Number(x.score) >= 7).length,
          });
        }
      } finally {
        inFlight = false;
      }
      return;
    }

    if (scan.mode === "single" && scan.email) {
      const sig = `${scan.email.sender_email}|${scan.email.subject}|${scan.email.body.slice(0, 120)}`;
      if (sig === lastEmailSig && currentState.mode === "single") return;

      lastEmailSig = sig;
      renderDock({ mode: "loading" });
      inFlight = true;
      try {
        const res = await sendBg({ type: "QUICK_CHECK", email: scan.email });
        if (!alwaysOn) { removeDock(); return; }
        if (res.ok && res.data && res.data.email) {
          renderDock({ mode: "single", email: res.data.email });
        } else {
          renderDock({ mode: "error", error: res.error || "Грешка при анализа" });
        }
      } finally {
        inFlight = false;
      }
    }
  }

  function scheduleScan() {
    if (!alwaysOn) return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(runAlwaysOnScan, 250);
  }

  function startObserver() {
    renderDock({ mode: "idle" });
    if (observer) return;
    observer = new MutationObserver(() => scheduleScan());
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("hashchange", scheduleScan);
    scheduleScan();
  }

  function stopObserver() {
    clearTimeout(debounceTimer);
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    window.removeEventListener("hashchange", scheduleScan);
    lastInboxSig = "";
    lastEmailSig = "";
    removeDock();
    removeBadges();
  }

  function applyMode(enabled) {
    alwaysOn = !!enabled;
    if (alwaysOn) startObserver();
    else stopObserver();
  }

  chrome.storage.local.get(["alwaysOn"], res => {
    applyMode(res && res.alwaysOn === true);
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.alwaysOn) {
      applyMode(changes.alwaysOn.newValue === true);
    }
  });
})();
