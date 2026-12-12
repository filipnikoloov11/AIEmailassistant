// Content script: extracts open email fields from Gmail, Outlook Web, or generic webmail pages.
function extractOpenEmail() {
  const host = window.location.hostname;
  let sender_name = "";
  let sender_email = "";
  let subject = "";
  let body = "";

  if (host.includes("mail.google.com")) {
    // Gmail DOM selectors
    const subjEl = document.querySelector("h2.hP");
    const senderEl = document.querySelector("span.gD");
    const bodyEl = document.querySelector("div.a3s.aiL");
    subject = subjEl ? subjEl.innerText.trim() : "";
    if (senderEl) {
      sender_name = senderEl.getAttribute("name") || senderEl.innerText.trim();
      sender_email = senderEl.getAttribute("email") || "";
    }
    body = bodyEl ? bodyEl.innerText.trim() : "";
  } else if (host.includes("outlook.")) {
    // Outlook Web DOM selectors
    const subjEl = document.querySelector('[role="heading"][aria-level="2"], .allowTextSelection');
    const bodyEl = document.querySelector('[aria-label="Message body"], .UniqueMessageBody');
    subject = subjEl ? subjEl.innerText.trim() : "";
    body = bodyEl ? bodyEl.innerText.trim() : "";
    const mailto = document.querySelector('a[href^="mailto:"]');
    if (mailto) {
      sender_email = mailto.getAttribute("href").replace(/^mailto:/i, "").trim();
      sender_name = mailto.innerText.trim();
    }
  } else {
    // Test-mail / generic page with explicit data attributes or fallback
    const elName = document.getElementById("vezilka-sender-name");
    const elEmail = document.getElementById("vezilka-sender-email");
    const elSubj = document.getElementById("vezilka-subject");
    const elBody = document.getElementById("vezilka-body");
    if (elEmail || elSubj || elBody) {
      sender_name = elName ? elName.innerText.trim() : "";
      sender_email = elEmail ? elEmail.innerText.trim() : "";
      subject = elSubj ? elSubj.innerText.trim() : document.title;
      body = elBody ? elBody.innerText.trim() : "";
    } else {
      const sel = window.getSelection ? window.getSelection().toString().trim() : "";
      subject = document.title || "";
      body = sel || (document.body ? document.body.innerText.slice(0, 1500) : "");
    }
  }

  return { sender_name, sender_email, subject, body, url: window.location.href };
}

if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "EXTRACT_EMAIL") {
      sendResponse(extractOpenEmail());
    }
    return true;
  });
}
