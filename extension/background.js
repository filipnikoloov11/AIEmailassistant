const API_BASE = "https://team69--ajhak.reporun.finki.net.mk";

async function proxyJson(path, payload) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (res.status === 401) {
    return { ok: false, status: 401, error: "Потребна е најава на RepoRun (HTTP 401)" };
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { ok: false, status: res.status, error: data.detail || `HTTP ${res.status}` };
  }
  return { ok: true, status: res.status, data };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type) return false;
  if (msg.type === "BATCH_SCORE") {
    proxyJson("/api/emails/batch-score", { items: msg.items || [] })
      .then(sendResponse)
      .catch(err => sendResponse({ ok: false, error: err.message }));
    return true;
  }
  if (msg.type === "QUICK_CHECK") {
    proxyJson("/api/emails/quick-check", msg.email || {})
      .then(sendResponse)
      .catch(err => sendResponse({ ok: false, error: err.message }));
    return true;
  }
  if (msg.type === "SUBMIT_FEEDBACK") {
    proxyJson("/api/feedback", msg.feedback || {})
      .then(sendResponse)
      .catch(err => sendResponse({ ok: false, error: err.message }));
    return true;
  }
  if (msg.type === "QUARANTINE_EMAIL" && msg.emailId) {
    proxyJson(`/api/emails/${encodeURIComponent(msg.emailId)}/quarantine`, {
      actor: "Mail Guard Always-On",
      reason: "Пријавен фишинг директно од мејлот",
    })
      .then(sendResponse)
      .catch(err => sendResponse({ ok: false, error: err.message }));
    return true;
  }
  return false;
});
