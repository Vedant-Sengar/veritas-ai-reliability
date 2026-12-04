import { useState } from "react";
import ReactMarkdown from "react-markdown";
import "./App.css";

function App() {
  const [prompt, setPrompt] = useState("");
  const [activeTab, setActiveTab] = useState("Overview");
  const [messages, setMessages] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");

  const navigation = [
    { name: "Overview", icon: "⌂" },
    { name: "AI Chat", icon: "◈" },
    { name: "Battle Arena", icon: "⚔" },
    { name: "X-Ray Vision", icon: "◎" },
    { name: "History", icon: "◷" },
  ];

  async function handleSubmit(e) {
    e.preventDefault();
    if (!prompt.trim() || isLoading) return;

    const currentPrompt = prompt.trim();
    setPrompt("");
    setError("");
    setIsLoading(true);

    // Immediately show the user's question in the chat window
    setMessages((prev) => [...prev, { role: "user", text: currentPrompt }]);

    try {
      const res = await fetch("http://127.0.0.1:8000/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: currentPrompt }),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.detail || "Failed to fetch response from backend.");
      }

      setMessages((prev) => [...prev, { role: "ai", text: data.response }]);
    } catch (err) {
      setError(err.message || "Could not connect to FastAPI backend.");
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon">V</div>
          <span>VERITAS<span className="brand-dot">.</span></span>
        </div>

        <div className="workspace-label">WORKSPACE</div>

        <nav>
          {navigation.map((item) => (
            <button
              key={item.name}
              className={`nav-item ${activeTab === item.name ? "active" : ""}`}
              onClick={() => setActiveTab(item.name)}
            >
              <span className="nav-icon">{item.icon}</span>
              {item.name}
              {item.name === "AI Chat" && <span className="new-tag">NEW</span>}
            </button>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <div className="plan-card">
            <div className="plan-title">Your workspace</div>
            <p>Your AI reliability command center.</p>
            <div className="plan-status"><span /> Prototype mode</div>
          </div>
          <div className="profile">
            <div className="avatar">U</div>
            <div>
              <strong>My Account</strong>
              <small>Free workspace</small>
            </div>
            <span className="profile-menu">•••</span>
          </div>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div className="breadcrumb">Workspace <span>/</span> {activeTab}</div>
          <div className="topbar-right">
            <span className="system-status"><i /> All systems ready</span>
            <button className="icon-button">⚙</button>
          </div>
        </header>

        <div className="content">
          <section className="welcome">
            <div>
              <div className="eyebrow"><span /> AI TRUST INTELLIGENCE</div>
              <h1>Don't just trust AI.<br /><span>Verify it.</span></h1>
              <p>Your command center for evaluating AI-generated information.</p>
            </div>
            <div className="welcome-mark">V<span>.</span></div>
          </section>

          <section className="stats-grid">
            <div className="stat-card">
              <div className="stat-label">RESPONSES ANALYZED</div>
              <div className="stat-value">
                {messages.filter((m) => m.role === "ai").length || "--"}
              </div>
              <div className="stat-note">Your analysis activity</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">AVERAGE RELIABILITY</div>
              <div className="stat-value">--<small>/100</small></div>
              <div className="stat-note">Based on evaluated responses</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">ISSUES DETECTED</div>
              <div className="stat-value">--</div>
              <div className="stat-note">Potential reliability concerns</div>
            </div>
          </section>

          <section className="workspace-grid">
            <div className="chat-panel">
              <div className="panel-heading">
                <div>
                  <div className="section-kicker">YOUR AI WORKSPACE</div>
                  <h2>Ask anything.</h2>
                </div>
                <span className="model-label"><i /> Gemini 3.5 Flash-Lite connected</span>
              </div>

              {messages.length === 0 ? (
                <div className="chat-empty">
                  <div className="chat-symbol">✳</div>
                  <h3>Start a conversation</h3>
                  <p>Ask an AI a question. We'll evaluate its response for reliability.</p>
                  <div className="suggestions">
                    <button type="button" onClick={() => setPrompt("Explain how artificial intelligence works.")}>
                      Explain artificial intelligence
                    </button>
                    <button type="button" onClick={() => setPrompt("What are the latest developments in space exploration?")}>
                      Explore space discoveries
                    </button>
                  </div>
                </div>
              ) : (
                <div className="chat-messages">
                  {messages.map((msg, index) => (
                    <div key={index} className={`chat-bubble ${msg.role}`}>
                      <div className="bubble-role">
                        {msg.role === "user" ? "You" : "VERITAS AI"}
                      </div>
                      <div className="bubble-text">
                        {msg.role === "ai" ? <ReactMarkdown>{msg.text}</ReactMarkdown> : msg.text}
                      </div>
                    </div>
                  ))}
                  {isLoading && (
                    <div className="chat-bubble ai loading">
                      <div className="bubble-role">VERITAS AI</div>
                      <div className="bubble-text">Generating response...</div>
                    </div>
                  )}
                </div>
              )}

              {error && <div className="chat-error">Error: {error}</div>}

              <form className="prompt-box" onSubmit={handleSubmit}>
                <textarea
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="Ask your question here..."
                  rows="2"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      handleSubmit(e);
                    }
                  }}
                />
                <div className="prompt-footer">
                  <span>Phase 1 active · Evaluation engine coming next</span>
                  <button type="submit" disabled={!prompt.trim() || isLoading}>
                    {isLoading ? "…" : "↑"}
                  </button>
                </div>
              </form>
              <div className="disclaimer">Connected to FastAPI backend · Always verify critical facts</div>
            </div>

            <div className="reliability-panel">
              <div className="section-kicker">INTELLIGENCE REPORT</div>
              <h2>Reliability overview</h2>
              <p className="report-description">Your response analysis will appear here.</p>

              <div className="score-placeholder">
                <div className="score-ring">
                  <div className="score-inner">
                    <span>--</span>
                    <small>/ 100</small>
                  </div>
                </div>
                <strong>Awaiting analysis</strong>
                <small>Evaluation engine will activate in Phase 2.</small>
              </div>

              <div className="checks">
                <div className="check-row"><span>◈</span> Factual accuracy <small>Pending</small></div>
                <div className="check-row"><span>◇</span> Hallucination detection <small>Pending</small></div>
                <div className="check-row"><span>◉</span> Bias analysis <small>Pending</small></div>
                <div className="check-row"><span>⌁</span> Evidence verification <small>Pending</small></div>
              </div>
            </div>
          </section>

          <footer className="footer">
            <span>VERITAS © 2026</span>
            <span>DON'T JUST TRUST AI. VERIFY IT.</span>
          </footer>
        </div>
      </main>
    </div>
  );
}

export default App;