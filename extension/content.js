// Vezilka Mail Guard — Always-On auto-tagger & Shadow DOM inline AI security panel.
(() => {
  if (window.__vzContentLoaded) return;
  window.__vzContentLoaded = true;

  let alwaysOn = false;
  let observer = null;
  let debounceTimer = null;
  let lastInboxSig = "";
  let lastEmailSig = "";
  let inFlight = false;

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
    if (n <= 3) return "Критичен ризик — можен фишинг";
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

  function removeInlinePanel() {
    const host = document.getElementById("vz-inline-panel-host");
    if (host) host.remove();
  }

  function removeBadges() {
    document.querySelectorAll(".vz-injected-badge").forEach(b => b.remove());
  }

  function scanPage() {
    const host = window.location.hostname;

    // 1. Test-mail inbox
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

    // 2. Gmail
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
            anchor: bodyEl,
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

    // 3. Outlook Web
    if (host.includes("outlook.")) {
      const bodyEl = Array.from(document.querySelectorAll('[aria-label="Message body"], .UniqueMessageBody')).find(isVisible);
      if (bodyEl && bodyEl.innerText.trim().length > 20) {
        const subjEl = Array.from(document.querySelectorAll('[role="heading"][aria-level="2"], .allowTextSelection')).find(isVisible);
        const mailto = Array.from(document.querySelectorAll('a[href^="mailto:"]')).find(isVisible);
        return {
          mode: "single",
          anchor: bodyEl,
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

    // 4. Test-mail open detail
    const elBody = document.getElementById("vezilka-body");
    if (isVisible(elBody)) {
      const elName = document.getElementById("vezilka-sender-name");
      const elEmail = document.getElementById("vezilka-sender-email");
      const elSubj = document.getElementById("vezilka-subject");
      return {
        mode: "single",
        anchor: elBody,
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
      // Vezilka AI palette: Crimson (#D7263D), Gold (#DCAE10), Forest (#046C4E) — NO z-index so sticky header stays on top!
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

  function mountInlinePanel(anchor, state) {
    removeInlinePanel();
    if (!anchor || !anchor.parentNode) return;

    const host = document.createElement("div");
    host.id = "vz-inline-panel-host";
    host.style.cssText = "display:block; margin:0 0 14px 0;";
    anchor.parentNode.insertBefore(host, anchor);

    const shadow = host.attachShadow({ mode: "open" });

    const css = `
      <style>
        :host { all: initial; font-family: "IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
        * { box-sizing: border-box; }
        .card {
          background: #ffffff;
          border: 1px solid #ece3d3;
          border-top: 3px solid #d7263d;
          border-radius: 8px;
          color: #181414;
          font-size: 13px;
          line-height: 1.48;
          overflow: hidden;
          max-width: 780px;
          box-shadow: 0 1px 3px rgba(24, 20, 20, 0.06);
        }
        .head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 10px 14px;
          border-bottom: 1px solid #ece3d3;
          background: #fbf6ee;
        }
        .head-crit { background: #fdf1f2; color: #b61e32; border-bottom-color: #f5c2c9; }
        .head-warn { background: #fef9e7; color: #8c6500; border-bottom-color: #ecd482; }
        .head-safe { background: #eef9f3; color: #046c4e; border-bottom-color: #b5e4cc; }
        .head-left { display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: 13px; }
        .score-wrap { display: flex; align-items: center; gap: 8px; }
        .meter { display: inline-flex; gap: 2px; }
        .seg { width: 4px; height: 12px; border-radius: 1.5px; background: rgba(24,20,20,0.12); }
        .seg.on-crit { background: #d7263d; }
        .seg.on-warn { background: #dcae10; }
        .seg.on-safe { background: #059669; }
        .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums; font-weight: 700; font-size: 12.5px; }
        .body { padding: 12px 14px; background: #ffffff; }
        .summary { margin: 0 0 8px; color: #181414; font-size: 13px; }
        .flags { margin: 0 0 10px; padding-left: 18px; color: #4a423c; font-size: 12.5px; }
        .flags li { margin-bottom: 3px; }
        .foot {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 8px;
          padding-top: 10px;
          border-top: 1px solid #ece3d3;
        }
        .fb-group { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
        .fb-lbl { font-size: 11.5px; color: #7a7067; font-weight: 500; margin-right: 4px; }
        button {
          font-family: inherit;
          font-size: 11.5px;
          font-weight: 600;
          padding: 5px 10px;
          border-radius: 5px;
          border: 1px solid #dfd3c0;
          background: #fbf6ee;
          color: #181414;
          cursor: pointer;
        }
        button:hover:not(:disabled) { border-color: #181414; background: #ffffff; }
        button:disabled { opacity: 0.55; cursor: not-allowed; }
        button.picked { background: #181414; color: #ffffff; border-color: #181414; }
        button.danger { color: #b61e32; border-color: #f5c2c9; background: #fdf1f2; }
        button.danger:hover:not(:disabled) { background: #d7263d; color: #ffffff; border-color: #d7263d; }
      </style>
    `;

    if (state.loading) {
      shadow.innerHTML = `${css}<div class="card"><div class="head"><div class="head-left">Везилка Mail Guard анализира пораката...</div><span class="mono">clef + qwen4</span></div></div>`;
      return;
    }

    if (state.error) {
      shadow.innerHTML = `${css}<div class="card"><div class="head head-crit"><div class="head-left">Везилка Mail Guard</div></div><div class="body"><p class="summary">${esc(state.error)}</p></div></div>`;
      return;
    }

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
      <div class="card">
        <div class="head head-${tier}">
          <div class="head-left">
            <span>Везилка Mail Guard</span>
            <span style="font-weight:500;">— ${verdictText(s)}</span>
          </div>
          <div class="score-wrap">
            <span class="meter">${segs}</span>
            <span class="mono">${s}/10</span>
          </div>
        </div>
        <div class="body">
          <p class="summary">${esc(summary)}</p>
          ${flagsHtml}
          <div class="foot">
            <div class="fb-group">
              <span class="fb-lbl" id="fbMsg">Оцени ја анализата:</span>
              <button type="button" data-lbl="correct">Точно</button>
              <button type="button" data-lbl="false_positive">Лажен аларм</button>
              <button type="button" data-lbl="false_negative">Пропуштен фишинг</button>
            </div>
            ${e.id ? `<button type="button" class="danger" id="btnBlock">Блокирај испраќач</button>` : ""}
          </div>
        </div>
      </div>
    `;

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
            reviewer: "always-on-inline",
          },
        });
        if (res.ok) {
          btn.classList.add("picked");
          if (fbMsg) fbMsg.textContent = "Зачувано за тренинг";
        } else {
          shadow.querySelectorAll("button[data-lbl]").forEach(b => (b.disabled = false));
          if (fbMsg) fbMsg.textContent = "Грешка при зачувување";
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
  }

  async function runAlwaysOnScan() {
    if (!alwaysOn || inFlight) return;
    const scan = scanPage();
    if (scan.mode === "none") return;

    if (scan.mode === "inbox") {
      removeInlinePanel();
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
        }
      } finally {
        inFlight = false;
      }
      return;
    }

    if (scan.mode === "single" && scan.email) {
      const sig = `${scan.email.sender_email}|${scan.email.subject}|${scan.email.body.slice(0, 120)}`;
      if (sig === lastEmailSig && document.getElementById("vz-inline-panel-host")) return;

      lastEmailSig = sig;
      mountInlinePanel(scan.anchor, { loading: true });
      inFlight = true;
      try {
        const res = await sendBg({ type: "QUICK_CHECK", email: scan.email });
        if (!alwaysOn) { removeInlinePanel(); return; }
        if (res.ok && res.data && res.data.email) {
          mountInlinePanel(scan.anchor, { email: res.data.email });
        } else {
          mountInlinePanel(scan.anchor, { error: res.error || "Грешка при анализа" });
        }
      } finally {
        inFlight = false;
      }
    }
  }

  function scheduleScan() {
    if (!alwaysOn) return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(runAlwaysOnScan, 700);
  }

  function startObserver() {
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
    removeInlinePanel();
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
