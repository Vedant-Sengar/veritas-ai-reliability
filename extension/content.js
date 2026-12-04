if (!window.__VERITAS_INITIALIZED__) {
  window.__VERITAS_INITIALIZED__ = true;

  let lastAutoScannedHash = "";
  let autoScanDebounceTimer = null;
  let currentAuditState = {
    prompt: "",
    response_text: "",
    source: "Ready",
    evaluation: null
  };

  function el(tag, styles = {}, text = "") {
    const node = document.createElement(tag);
    Object.assign(node.style, styles);
    if (text) node.textContent = text;
    return node;
  }

  function hashText(str) {
    let h = 0;
    for (let i = 0; i < str.length; i++) {
      h = (Math.imul(31, h) + str.charCodeAt(i)) | 0;
    }
    return String(h);
  }

  function extractLatestConversation(preferSelection = true) {
    if (preferSelection) {
      const selection = window.getSelection()?.toString().trim();
      if (selection && selection.length > 12) {
        return {
          source: "Highlighted Text",
          prompt: `Highlighted selection on ${window.location.hostname}`,
          response_text: selection
        };
      }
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

    // 3. Claude / Perplexity / Any Webpage Main Content Fallback
    const blocks = document.querySelectorAll(
      "article, main, [class*='prose'], [class*='markdown'], [data-testid*='answer']"
    );
    for (let i = blocks.length - 1; i >= 0; i--) {
      const txt = blocks[i].innerText.trim();
      if (txt.length > 60) {
        return {
          source: host,
          prompt: document.title || `Content from ${host}`,
          response_text: txt.slice(0, 3500)
        };
      }
    }

    // 4. Last-resort body paragraphs fallback
    const paragraphs = Array.from(document.querySelectorAll("p"))
      .map((p) => p.innerText.trim())
      .filter((t) => t.length > 40)
      .slice(0, 8)
      .join("\n\n");

    if (paragraphs.length > 60) {
      return {
        source: host,
        prompt: document.title || `Page content on ${host}`,
        response_text: paragraphs.slice(0, 3500)
      };
    }

    return { source: host, prompt: "", response_text: "" };
  }

  function getScoreColor(score) {
    if (score >= 90) return "#22C55E";
    if (score >= 70) return "#EAB308";
    if (score >= 40) return "#F97316";
    return "#EF4444";
  }

  function getXrayStyle(category) {
    switch (category) {
      case "Fact":
        return { bg: "rgba(34, 197, 94, 0.16)", color: "#4ADE80" };
      case "Opinion":
        return { bg: "rgba(99, 102, 241, 0.18)", color: "#A5B4FC" };
      case "Assumption":
        return { bg: "rgba(234, 179, 8, 0.16)", color: "#FACC15" };
      default:
        return { bg: "rgba(239, 68, 68, 0.16)", color: "#F87171" };
    }
  }

  async function createOrGetFloatingWindow() {
    let hostEl = document.getElementById("veritas-floating-host");
    if (hostEl && hostEl._uiRefs) {
      hostEl.style.display = "block";
      return hostEl._uiRefs;
    }

    if (hostEl) hostEl.remove();

    hostEl = document.createElement("div");
    hostEl.id = "veritas-floating-host";
    Object.assign(hostEl.style, {
      position: "fixed",
      zIndex: "2147483647",
      width: "390px",
      top: "24px",
      right: "24px",
      fontFamily: "Inter, system-ui, -apple-system, sans-serif"
    });

    const saved = await chrome.storage.local.get({
      floatingPos: null,
      autoScanEnabled: false,
      saveToDashboard: true
    });

    if (saved.floatingPos?.left && saved.floatingPos?.top) {
      hostEl.style.right = "auto";
      hostEl.style.left = saved.floatingPos.left;
      hostEl.style.top = saved.floatingPos.top;
    }

    const shadow = hostEl.attachShadow({ mode: "open" });

    const win = el("div", {
      background: "rgba(9, 14, 26, 0.97)",
      backdropFilter: "blur(14px)",
      color: "#F3F4F6",
      border: "1px solid #1E293B",
      borderRadius: "14px",
      boxShadow: "0 22px 50px rgba(0, 0, 0, 0.65)",
      overflow: "hidden",
      fontFamily: "Inter, system-ui, -apple-system, sans-serif"
    });

    // Header (Drag Handle)
    const header = el("div", {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      padding: "10px 14px",
      background: "linear-gradient(90deg, #0F172A, #172033)",
      borderBottom: "1px solid #1E293B",
      cursor: "grab",
      userSelect: "none"
    });

    const brand = el("div", {
      display: "flex",
      alignItems: "center",
      gap: "8px",
      fontSize: "12px",
      fontWeight: "800",
      letterSpacing: "0.06em"
    });
    const orb = el("span", {
      width: "10px",
      height: "10px",
      borderRadius: "50%",
      background: "linear-gradient(135deg, #2563EB, #7C3AED)",
      boxShadow: "0 0 10px rgba(99, 102, 241, 0.8)"
    });
    const titleSpan = el("span", {}, "VERITAS");
    const dragHint = el("span", { fontSize: "10px", color: "#64748B", fontWeight: "500" }, ":: move");
    brand.append(orb, titleSpan, dragHint);

    const controls = el("div", { display: "flex", alignItems: "center", gap: "6px" });
    const sourcePill = el("span", {
      fontSize: "10px",
      background: "#1E293B",
      color: "#93C5FD",
      padding: "2px 8px",
      borderRadius: "999px",
      fontWeight: "600",
      maxWidth: "120px",
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap"
    }, "Ready");

    const btnStyle = {
      background: "#1E293B",
      border: "none",
      color: "#CBD5E1",
      borderRadius: "6px",
      width: "24px",
      height: "22px",
      fontSize: "11px",
      cursor: "pointer"
    };
    const minBtn = el("button", btnStyle, "—");
    const closeBtn = el("button", btnStyle, "✕");
    controls.append(sourcePill, minBtn, closeBtn);
    header.append(brand, controls);

    // Body
    const body = el("div", {
      padding: "13px 14px",
      maxHeight: "78vh",
      overflowY: "auto"
    });

    // Toggles Row
    const toggles = el("div", { display: "flex", gap: "8px", marginBottom: "10px" });
    function makeToggle(labelStr, checked) {
      const lbl = el("label", {
        flex: "1",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        background: "#0F172A",
        border: "1px solid #1E293B",
        borderRadius: "8px",
        padding: "6px 9px",
        fontSize: "11px",
        color: "#CBD5E1",
        cursor: "pointer"
      });
      const txt = el("span", {}, labelStr);
      const chk = document.createElement("input");
      chk.type = "checkbox";
      chk.checked = checked;
      chk.style.accentColor = "#2563EB";
      lbl.append(txt, chk);
      return { lbl, chk };
    }
    const autoToggle = makeToggle("Auto-Scan", saved.autoScanEnabled);
    const saveToggle = makeToggle("Save to App", saved.saveToDashboard);
    toggles.append(autoToggle.lbl, saveToggle.lbl);

    // Primary Scan Button
    const primaryBtnStyle = {
      width: "100%",
      background: "linear-gradient(135deg, #2563EB, #4F46E5)",
      color: "#fff",
      border: "none",
      borderRadius: "9px",
      padding: "9px 12px",
      fontSize: "12px",
      fontWeight: "600",
      cursor: "pointer",
      marginBottom: "10px"
    };
    const scanPageBtn = el("button", primaryBtnStyle, "Scan Content on This Page");

    // Error Banner
    const errorBox = el("div", {
      display: "none",
      background: "rgba(239, 68, 68, 0.14)",
      border: "1px solid rgba(239, 68, 68, 0.45)",
      color: "#FCA5A5",
      borderRadius: "8px",
      padding: "8px 10px",
      fontSize: "11px",
      marginBottom: "10px",
      lineHeight: "1.4"
    });

    // Score Card
    const scoreCard = el("div", {
      background: "#0F172A",
      border: "1px solid #1E293B",
      borderRadius: "11px",
      padding: "11px",
      display: "flex",
      alignItems: "center",
      gap: "12px",
      marginBottom: "10px"
    });
    const scoreBadge = el("div", {
      width: "54px",
      height: "54px",
      borderRadius: "50%",
      border: "3px solid #6366F1",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      fontSize: "16px",
      fontWeight: "800",
      flexShrink: "0",
      color: "#F8FAFC"
    }, "--");
    const verdictWrap = el("div");
    const verdictText = el("div", { fontSize: "12.5px", fontWeight: "700", color: "#F8FAFC", marginBottom: "3px" }, "Floating Trust Layer Active");
    const summaryText = el("div", { fontSize: "11px", color: "#94A3B8", lineHeight: "1.35" }, "Drag this window anywhere. Click Scan or highlight text on any site.");
    verdictWrap.append(verdictText, summaryText);
    scoreCard.append(scoreBadge, verdictWrap);

    // Metrics 2x2 Grid
    const metricsGrid = el("div", {
      display: "grid",
      gridTemplateColumns: "1fr 1fr",
      gap: "6px",
      marginBottom: "10px"
    });
    function makeMetric(labelStr) {
      const box = el("div", {
        background: "#0F172A",
        border: "1px solid #1E293B",
        borderRadius: "8px",
        padding: "6px 9px"
      });
      const sp = el("span", { display: "block", fontSize: "9.5px", color: "#94A3B8" }, labelStr);
      const st = el("strong", { fontSize: "11.5px", color: "#F1F5F9" }, "-");
      box.append(sp, st);
      return { box, st };
    }
    const mAcc = makeMetric("Factual Accuracy");
    const mHal = makeMetric("Hallucination Risk");
    const mBias = makeMetric("Bias Level");
    const mEvi = makeMetric("Evidence Status");
    metricsGrid.append(mAcc.box, mHal.box, mBias.box, mEvi.box);

    // Tabs Bar
    const tabsBar = el("div", {
      display: "flex",
      background: "#0F172A",
      border: "1px solid #1E293B",
      borderRadius: "8px",
      padding: "3px",
      marginBottom: "9px"
    });
    const tabNames = [
      { id: "claims", label: "Claims" },
      { id: "xray", label: "X-Ray Vision" },
      { id: "manual", label: "Input / Edit" }
    ];
    const tabBtns = {};
    tabNames.forEach((t, idx) => {
      const b = el("button", {
        flex: "1",
        background: idx === 0 ? "#1E293B" : "transparent",
        border: "none",
        color: idx === 0 ? "#F8FAFC" : "#94A3B8",
        fontSize: "11px",
        fontWeight: "600",
        padding: "5px",
        borderRadius: "6px",
        cursor: "pointer"
      }, t.label);
      tabBtns[t.id] = b;
      tabsBar.appendChild(b);
    });

    // Panes
    const claimsPane = el("div", { display: "block" });
    const claimsList = el("div", { fontSize: "11px", color: "#94A3B8" }, "No claims scanned yet.");
    claimsPane.appendChild(claimsList);

    const xrayPane = el("div", { display: "none" });
    const xrayList = el("div", { fontSize: "11px", color: "#94A3B8" }, "Run a scan to inspect sentence-level Fact, Opinion, and Assumption tags.");
    xrayPane.appendChild(xrayList);

    const manualPane = el("div", { display: "none" });
    const pLbl = el("div", { fontSize: "10px", fontWeight: "600", color: "#94A3B8", marginBottom: "3px" }, "PROMPT / CONTEXT");
    const promptInput = document.createElement("textarea");
    promptInput.rows = 2;
    promptInput.placeholder = "Detected prompt...";
    Object.assign(promptInput.style, {
      width: "100%", background: "#0F172A", border: "1px solid #1E293B", borderRadius: "7px",
      color: "#F3F4F6", padding: "7px", fontSize: "11px", marginBottom: "7px", boxSizing: "border-box"
    });
    const rLbl = el("div", { fontSize: "10px", fontWeight: "600", color: "#94A3B8", marginBottom: "3px" }, "TEXT TO VERIFY");
    const responseInput = document.createElement("textarea");
    responseInput.rows = 4;
    responseInput.placeholder = "Paste any AI response or article text here...";
    Object.assign(responseInput.style, {
      width: "100%", background: "#0F172A", border: "1px solid #1E293B", borderRadius: "7px",
      color: "#F3F4F6", padding: "7px", fontSize: "11px", marginBottom: "7px", boxSizing: "border-box"
    });
    const manualRunBtn = el("button", { ...primaryBtnStyle, marginBottom: "0" }, "Verify Custom Text");
    manualPane.append(pLbl, promptInput, rLbl, responseInput, manualRunBtn);

    body.append(toggles, scanPageBtn, errorBox, scoreCard, metricsGrid, tabsBar, claimsPane, xrayPane, manualPane);
    win.append(header, body);
    shadow.appendChild(win);
    document.documentElement.appendChild(hostEl);

    // Tab Switching Logic
    const panes = { claims: claimsPane, xray: xrayPane, manual: manualPane };
    Object.entries(tabBtns).forEach(([key, btn]) => {
      btn.addEventListener("click", () => {
        Object.entries(tabBtns).forEach(([k, b]) => {
          b.style.background = k === key ? "#1E293B" : "transparent";
          b.style.color = k === key ? "#F8FAFC" : "#94A3B8";
          panes[k].style.display = k === key ? "block" : "none";
        });
      });
    });

    // Dragging Logic
    let dragging = false;
    let offsetX = 0;
    let offsetY = 0;

    header.addEventListener("mousedown", (e) => {
      if (e.target.tagName === "BUTTON") return;
      dragging = true;
      const rect = hostEl.getBoundingClientRect();
      offsetX = e.clientX - rect.left;
      offsetY = e.clientY - rect.top;
      hostEl.style.right = "auto";
      hostEl.style.left = `${rect.left}px`;
      hostEl.style.top = `${rect.top}px`;
      e.preventDefault();
    });

    document.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      const maxX = window.innerWidth - hostEl.offsetWidth - 8;
      const maxY = window.innerHeight - 48;
      hostEl.style.left = `${Math.max(8, Math.min(maxX, e.clientX - offsetX))}px`;
      hostEl.style.top = `${Math.max(8, Math.min(maxY, e.clientY - offsetY))}px`;
    });

    document.addEventListener("mouseup", () => {
      if (!dragging) return;
      dragging = false;
      chrome.storage.local.set({
        floatingPos: { left: hostEl.style.left, top: hostEl.style.top }
      });
    });

    // Minimize / Close
    minBtn.addEventListener("click", () => {
      const hidden = body.style.display === "none";
      body.style.display = hidden ? "block" : "none";
      minBtn.textContent = hidden ? "—" : "+";
    });
    closeBtn.addEventListener("click", () => {
      hostEl.style.display = "none";
    });

    // Toggles
    autoToggle.chk.addEventListener("change", () => {
      chrome.storage.local.set({ autoScanEnabled: autoToggle.chk.checked });
    });
    saveToggle.chk.addEventListener("change", () => {
      chrome.storage.local.set({ saveToDashboard: saveToggle.chk.checked });
    });

    const refs = {
      sourcePill, scanPageBtn, manualRunBtn, errorBox, scoreBadge,
      verdictText, summaryText, mAcc: mAcc.st, mHal: mHal.st, mBias: mBias.st, mEvi: mEvi.st,
      claimsList, xrayList, promptInput, responseInput, saveChk: saveToggle.chk
    };
    hostEl._uiRefs = refs;

    // Scan Button
    scanPageBtn.addEventListener("click", () => {
      const extracted = extractLatestConversation(true);
      if (!extracted.response_text) {
        errorBox.textContent = "No readable text auto-detected. Highlight any sentence or use Input / Edit.";
        errorBox.style.display = "block";
        return;
      }
      executeAuditInFloatingWindow(extracted.prompt, extracted.response_text, extracted.source);
    });

    // Manual Verify Button
    manualRunBtn.addEventListener("click", () => {
      const r = responseInput.value.trim();
      if (!r) {
        errorBox.textContent = "Paste or type some text in the box first.";
        errorBox.style.display = "block";
        return;
      }
      executeAuditInFloatingWindow(promptInput.value.trim() || "Custom Text Audit", r, "Custom Text");
    });

    return refs;
  }

  function updateFloatingUI(refs, ev, source) {
    const score = ev.reliability_score;
    const color = getScoreColor(score);

    refs.sourcePill.textContent = source;
    refs.scoreBadge.textContent = String(score);
    refs.scoreBadge.style.borderColor = color;
    refs.scoreBadge.style.color = color;

    refs.verdictText.textContent = ev.verdict;
    refs.summaryText.textContent = ev.summary;

    refs.mAcc.textContent = ev.checks.factual_accuracy;
    refs.mHal.textContent = ev.checks.hallucination_risk;
    refs.mBias.textContent = ev.checks.bias_level;
    refs.mEvi.textContent = ev.checks.evidence_status;

    refs.claimsList.textContent = "";
    (ev.claims || []).forEach((c) => {
      const cColor =
        c.status === "Supported" ? "#22C55E" : c.status === "Contradicted" ? "#EF4444" : "#EAB308";
      const card = el("div", {
        background: "#0F172A", border: "1px solid #1E293B", borderRadius: "8px",
        padding: "8px 10px", marginBottom: "7px", fontSize: "11px"
      });
      const tag = el("span", {
        display: "inline-block", fontSize: "9.5px", fontWeight: "700", padding: "2px 6px",
        borderRadius: "4px", textTransform: "uppercase", marginBottom: "4px",
        background: "rgba(255,255,255,0.06)", color: cColor
      }, c.status);
      const claimTxt = el("div", { color: "#F1F5F9", fontWeight: "600", marginBottom: "3px" }, c.claim);
      const expTxt = el("div", { color: "#94A3B8", lineHeight: "1.35" }, c.explanation);
      card.append(tag, claimTxt, expTxt);
      refs.claimsList.appendChild(card);
    });

    refs.xrayList.textContent = "";
    (ev.xray_segments || []).forEach((seg) => {
      const st = getXrayStyle(seg.category);
      const card = el("div", {
        background: "#0F172A", border: "1px solid #1E293B", borderRadius: "8px",
        padding: "8px 10px", marginBottom: "7px", fontSize: "11px"
      });
      const tag = el("span", {
        display: "inline-block", fontSize: "9.5px", fontWeight: "700", padding: "2px 6px",
        borderRadius: "4px", textTransform: "uppercase", marginBottom: "4px",
        background: st.bg, color: st.color
      }, seg.category);
      const segTxt = el("div", { color: "#E2E8F0", lineHeight: "1.35" }, seg.text);
      card.append(tag, segTxt);
      refs.xrayList.appendChild(card);
    });
  }

  async function executeAuditInFloatingWindow(prompt, responseText, source) {
    const refs = await createOrGetFloatingWindow();
    refs.errorBox.style.display = "none";
    refs.scanPageBtn.disabled = true;
    refs.manualRunBtn.disabled = true;
    refs.scanPageBtn.textContent = "Auditing Claims...";
    refs.sourcePill.textContent = source;
    refs.promptInput.value = prompt || "";
    refs.responseInput.value = responseText || "";

    chrome.runtime.sendMessage(
      {
        type: "RUN_VERITAS_AUDIT",
        prompt,
        response_text: responseText,
        saveToHistory: refs.saveChk.checked
      },
      (res) => {
        refs.scanPageBtn.disabled = false;
        refs.manualRunBtn.disabled = false;
        refs.scanPageBtn.textContent = "Scan Content on This Page";

        if (chrome.runtime.lastError || !res?.ok) {
          refs.errorBox.textContent = `Audit failed: ${res?.error || chrome.runtime.lastError?.message || "Check that FastAPI is running on port 8000."}`;
          refs.errorBox.style.display = "block";
          return;
        }

        currentAuditState = { prompt, response_text: responseText, source, evaluation: res.evaluation };
        updateFloatingUI(refs, res.evaluation, source);
      }
    );
  }

  // Auto-Scan Observer for AI Chat Platforms
  function setupAutoScan() {
    const host = window.location.hostname;
    const isAiSite =
      host.includes("chatgpt.com") ||
      host.includes("openai.com") ||
      host.includes("gemini.google.com") ||
      host.includes("claude.ai") ||
      host.includes("perplexity.ai");

    if (!isAiSite) return;

    const observer = new MutationObserver(() => {
      clearTimeout(autoScanDebounceTimer);
      autoScanDebounceTimer = setTimeout(async () => {
        const { autoScanEnabled } = await chrome.storage.local.get({ autoScanEnabled: false });
        if (!autoScanEnabled) return;

        const extracted = extractLatestConversation(false);
        if (!extracted.response_text || extracted.response_text.length < 40) return;

        const currentHash = hashText(extracted.response_text);
        if (currentHash === lastAutoScannedHash) return;
        lastAutoScannedHash = currentHash;

        executeAuditInFloatingWindow(extracted.prompt, extracted.response_text, extracted.source);
      }, 2200);
    });

    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  setupAutoScan();

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === "PING_VERITAS") {
      sendResponse({ ok: true });
    } else if (msg.type === "TOGGLE_FLOATING_WINDOW") {
      (async () => {
        const existing = document.getElementById("veritas-floating-host");
        if (existing && existing.style.display !== "none") {
          existing.style.display = "none";
        } else {
          const refs = await createOrGetFloatingWindow();
          const detected = extractLatestConversation(true);
          if (detected.response_text && !currentAuditState.evaluation) {
            refs.sourcePill.textContent = detected.source;
            refs.promptInput.value = detected.prompt;
            refs.responseInput.value = detected.response_text;
          }
        }
        sendResponse({ ok: true });
      })();
      return true;
    } else if (msg.type === "AUDIT_THIS_TEXT") {
      executeAuditInFloatingWindow(msg.prompt, msg.response_text, msg.source);
      sendResponse({ ok: true });
    }
  });
}