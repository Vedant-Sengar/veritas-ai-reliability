function extractLatestConversation() {
  const selection = window.getSelection()?.toString().trim();
  if (selection && selection.length > 20) {
    return {
      source: "Highlighted Text",
      prompt: "User-selected text on " + window.location.hostname,
      response_text: selection
    };
  }

  const host = window.location.hostname;

  // 1. ChatGPT (chatgpt.com / chat.openai.com)
  if (host.includes("chatgpt.com") || host.includes("openai.com")) {
    const assistantMsgs = document.querySelectorAll('[data-message-author-role="assistant"]');
    const userMsgs = document.querySelectorAll('[data-message-author-role="user"]');
    const latestReply = assistantMsgs.length
      ? assistantMsgs[assistantMsgs.length - 1].innerText.trim()
      : "";
    const latestPrompt = userMsgs.length
      ? userMsgs[userMsgs.length - 1].innerText.trim()
      : "ChatGPT Conversation";

    if (latestReply) {
      return { source: "ChatGPT", prompt: latestPrompt, response_text: latestReply };
    }
  }

  // 2. Google Gemini (gemini.google.com)
  if (host.includes("gemini.google.com")) {
    const responses = document.querySelectorAll("model-response, .model-response-text, message-content");
    const queries = document.querySelectorAll("user-query, .query-text");
    const latestReply = responses.length
      ? responses[responses.length - 1].innerText.trim()
      : "";
    const latestPrompt = queries.length
      ? queries[queries.length - 1].innerText.trim()
      : "Gemini Conversation";

    if (latestReply) {
      return { source: "Google Gemini", prompt: latestPrompt, response_text: latestReply };
    }
  }

  // 3. Claude / Perplexity / Generic fallback
  const articles = document.querySelectorAll("article, [class*='prose'], [class*='markdown']");
  if (articles.length) {
    const latestReply = articles[articles.length - 1].innerText.trim();
    if (latestReply.length > 30) {
      return {
        source: host,
        prompt: "AI Response on " + host,
        response_text: latestReply
      };
    }
  }

  return {
    source: host,
    prompt: "",
    response_text: ""
  };
}

function injectVeritasBadge(evaluation) {
  const existing = document.getElementById("veritas-floating-badge");
  if (existing) existing.remove();

  const score = evaluation.reliability_score;
  let accent = "#22C55E";
  if (score < 40) accent = "#EF4444";
  else if (score < 70) accent = "#F97316";
  else if (score < 90) accent = "#EAB308";

  const badge = document.createElement("div");
  badge.id = "veritas-floating-badge";
  badge.style.cssText = `
    position: fixed;
    bottom: 20px;
    right: 20px;
    z-index: 999999;
    background: #111827;
    color: #F3F4F6;
    border: 1px solid #1F2937;
    border-left: 4px solid ${accent};
    border-radius: 10px;
    padding: 12px 16px;
    font-family: Inter, system-ui, -apple-system, sans-serif;
    box-shadow: 0 12px 30px rgba(0, 0, 0, 0.45);
    max-width: 310px;
    cursor: pointer;
  `;

  badge.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:4px;">
      <span style="font-size:11px;font-weight:700;letter-spacing:0.08em;color:#9CA3AF;">VERITAS TRUST LAYER</span>
      <span style="font-size:13px;font-weight:700;color:${accent};">${score} / 100</span>
    </div>
    <div style="font-size:13px;font-weight:600;color:#F3F4F6;margin-bottom:4px;">${evaluation.verdict}</div>
    <div style="font-size:11px;color:#9CA3AF;line-height:1.4;">${evaluation.summary}</div>
    <div style="font-size:10px;color:#6B7280;margin-top:6px;">Click badge to dismiss</div>
  `;

  badge.addEventListener("click", () => badge.remove());
  document.body.appendChild(badge);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "GET_PAGE_AI_RESPONSE") {
    sendResponse(extractLatestConversation());
  } else if (msg.type === "SHOW_VERITAS_BADGE") {
    injectVeritasBadge(msg.evaluation);
    sendResponse({ ok: true });
  }
  return true;
});