const API_URL = "http://127.0.0.1:8000/api/evaluate";

const sourcePill = document.getElementById("sourcePill");
const promptInput = document.getElementById("promptInput");
const responseInput = document.getElementById("responseInput");
const auditBtn = document.getElementById("auditBtn");
const errorBox = document.getElementById("errorBox");
const reportBox = document.getElementById("reportBox");

let activeTabId = null;

// Automatically pull the latest AI response from the active tab when popup opens
document.addEventListener("DOMContentLoaded", async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return;
    activeTabId = tab.id;

    chrome.tabs.sendMessage(tab.id, { type: "GET_PAGE_AI_RESPONSE" }, (res) => {
      if (chrome.runtime.lastError || !res) {
        sourcePill.textContent = "Manual Mode";
        return;
      }
      sourcePill.textContent = res.source || "Detected";
      if (res.prompt) promptInput.value = res.prompt;
      if (res.response_text) responseInput.value = res.response_text;
    });
  } catch {
    sourcePill.textContent = "Manual Mode";
  }
});

function getScoreColor(score) {
  if (score >= 90) return "#22C55E";
  if (score >= 70) return "#EAB308";
  if (score >= 40) return "#F97316";
  return "#EF4444";
}

function getClaimColor(status) {
  if (status === "Supported") return "#22C55E";
  if (status === "Contradicted") return "#EF4444";
  return "#EAB308";
}

auditBtn.addEventListener("click", async () => {
  const prompt = promptInput.value.trim() || "External AI Response Audit";
  const responseText = responseInput.value.trim();

  errorBox.style.display = "none";
  if (!responseText) {
    errorBox.textContent = "No AI response detected. Paste text above or highlight text on the page.";
    errorBox.style.display = "block";
    return;
  }

  auditBtn.disabled = true;
  auditBtn.textContent = "Auditing Claims...";

  try {
    const res = await fetch(API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt, response_text: responseText }),
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || "Backend evaluation error");
    }

    const ev = data.evaluation;
    const color = getScoreColor(ev.reliability_score);

    const scoreCircle = document.getElementById("scoreCircle");
    scoreCircle.textContent = ev.reliability_score;
    scoreCircle.style.borderColor = color;
    scoreCircle.style.color = color;

    document.getElementById("verdictText").textContent = ev.verdict;
    document.getElementById("summaryText").textContent = ev.summary;

    document.getElementById("mAccuracy").textContent = ev.checks.factual_accuracy;
    document.getElementById("mHallucination").textContent = ev.checks.hallucination_risk;
    document.getElementById("mBias").textContent = ev.checks.bias_level;
    document.getElementById("mEvidence").textContent = ev.checks.evidence_status;

    const claimsList = document.getElementById("claimsList");
    claimsList.innerHTML = "";
    (ev.claims || []).forEach((c) => {
      const item = document.createElement("div");
      item.className = "claim-item";
      item.innerHTML = `
        <div class="claim-status" style="color:${getClaimColor(c.status)}">${c.status}</div>
        <div style="color:#F3F4F6;margin-bottom:2px;">${c.claim}</div>
        <div style="color:#9CA3AF;">${c.explanation}</div>
      `;
      claimsList.appendChild(item);
    });

    reportBox.style.display = "block";

    // Also inject the floating trust badge onto the active tab if supported
    if (activeTabId) {
      chrome.tabs.sendMessage(activeTabId, {
        type: "SHOW_VERITAS_BADGE",
        evaluation: ev,
      });
    }
  } catch (err) {
    errorBox.textContent = `Error: ${err.message}. Ensure FastAPI is running on port 8000.`;
    errorBox.style.display = "block";
  } finally {
    auditBtn.disabled = false;
    auditBtn.textContent = "Verify Response Reliability";
  }
});