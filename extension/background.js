const API_URL = "http://127.0.0.1:8000/api/evaluate";

// Create right-click context menu on highlighted text
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "veritas-audit-selection",
      title: "Audit with VERITAS",
      contexts: ["selection"]
    });
  });
});

// Ensure content.js is injected even on tabs that were already open before reload
async function ensureContentScript(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: "PING_VERITAS" });
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content.js"]
    });
  }
}

// Clicking the VERITAS toolbar icon opens/toggles the movable floating window on the page
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab?.id || tab.url?.startsWith("chrome://")) return;
  await ensureContentScript(tab.id);
  chrome.tabs.sendMessage(tab.id, { type: "TOGGLE_FLOATING_WINDOW" });
});

async function runAudit(prompt, responseText, saveToHistory = true) {
  const res = await fetch(API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt: prompt || "Page AI Audit",
      response_text: responseText,
      save_to_history: saveToHistory
    })
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.detail || "Backend evaluation error");
  }
  return data.evaluation;
}

// Right-Click -> "Audit with VERITAS"
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "veritas-audit-selection" || !info.selectionText || !tab?.id) return;

  await ensureContentScript(tab.id);
  const selectedText = info.selectionText.trim();
  const prompt = `Highlighted text from ${tab.title || "webpage"}`;

  chrome.tabs.sendMessage(tab.id, {
    type: "AUDIT_THIS_TEXT",
    prompt,
    response_text: selectedText,
    source: "Highlighted Selection"
  });
});

// Handle API calls from content.js (bypasses webpage CORS restrictions cleanly)
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "RUN_VERITAS_AUDIT") {
    (async () => {
      try {
        const settings = await chrome.storage.local.get({ saveToDashboard: true });
        const evaluation = await runAudit(
          msg.prompt,
          msg.response_text,
          msg.saveToHistory ?? settings.saveToDashboard
        );
        sendResponse({ ok: true, evaluation });
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }
});