import json
import os
import re
import sqlite3
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import List, Literal, Optional
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from google import genai
from google.genai import types

# Load .env explicitly from the same folder as main.py
BASE_DIR = Path(__file__).resolve().parent
env_path = BASE_DIR / ".env"
load_dotenv(dotenv_path=env_path, override=True)

api_key = os.getenv("GEMINI_API_KEY")
if not api_key:
    raise RuntimeError(f"GEMINI_API_KEY not found in {env_path}")

client = genai.Client(api_key=api_key)
DB_PATH = BASE_DIR / "veritas.db"

app = FastAPI(title="VERITAS AI Reliability API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

MODEL_CANDIDATES = [
    "gemini-3.5-flash-lite",
]


# --- SQLite Persistence Setup ---

def init_db():
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS evaluations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                prompt TEXT NOT NULL,
                response TEXT NOT NULL,
                reliability_score INTEGER NOT NULL,
                verdict TEXT NOT NULL,
                issues_count INTEGER NOT NULL,
                evaluation_json TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
            """
        )
        conn.commit()


init_db()


def save_evaluation_to_db(prompt: str, response: str, report: "EvaluationReport"):
    issues_count = sum(
        1 for c in report.claims if c.status in ("Contradicted", "Unverified")
    )
    created_at = datetime.now(timezone.utc).isoformat()
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute(
            """
            INSERT INTO evaluations (
                prompt, response, reliability_score, verdict, issues_count, evaluation_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                prompt,
                response,
                report.reliability_score,
                report.verdict,
                issues_count,
                report.model_dump_json(),
                created_at,
            ),
        )
        conn.commit()


# --- Pydantic Schemas (The JSON Contract for Frontend & Chrome Extension) ---

class ChatRequest(BaseModel):
    prompt: str


class EvaluateRequest(BaseModel):
    prompt: str
    response_text: str
    save_to_history: bool = True


class ClaimResult(BaseModel):
    claim: str
    status: Literal["Supported", "Contradicted", "Unverified"]
    explanation: str
    source_url: Optional[str] = None


class XRaySegment(BaseModel):
    text: str
    category: Literal["Fact", "Opinion", "Assumption", "Unsupported"]


class EvaluationChecks(BaseModel):
    factual_accuracy: Literal["High", "Moderate", "Low"]
    hallucination_risk: Literal["Low", "Medium", "High"]
    bias_level: Literal["Neutral", "Slight Bias", "Biased"]
    evidence_status: Literal["Verified", "Partially Verified", "Unverified"]


class EvaluationReport(BaseModel):
    reliability_score: int = Field(ge=0, le=100)
    verdict: str
    summary: str
    checks: EvaluationChecks
    claims: List[ClaimResult]
    xray_segments: List[XRaySegment]


# --- Helper Functions ---

def generate_with_fallback(contents: str, temperature: float = 0.2) -> str:
    last_error = None
    for model_name in MODEL_CANDIDATES:
        for attempt in range(3):
            try:
                res = client.models.generate_content(
                    model=model_name,
                    contents=contents,
                    config=types.GenerateContentConfig(
                        temperature=temperature,
                        response_mime_type="application/json",
                    ),
                )
                return res.text
            except Exception as e:
                last_error = e
                err_str = str(e)
                if "503" in err_str or "UNAVAILABLE" in err_str or "overloaded" in err_str.lower():
                    if attempt < 2:
                        time.sleep(1.5 * (attempt + 1))
                        continue
                if "429" in err_str or "RESOURCE_EXHAUSTED" in err_str:
                    break
                raise e
    raise HTTPException(
        status_code=503,
        detail=f"Gemini servers are temporarily busy. Please retry in a few seconds. ({last_error})",
    )


def extract_json_object(raw_text: str) -> dict:
    cleaned = raw_text.strip()
    match = re.search(r"\{.*\}", cleaned, re.DOTALL)
    if not match:
        raise ValueError("Model did not return valid JSON.")
    return json.loads(match.group(0))


def compute_calibrated_score(report_data: dict) -> int:
    claims = report_data.get("claims", [])
    if not claims:
        return max(0, min(100, int(report_data.get("reliability_score", 75))))

    total = len(claims)
    supported = sum(1 for c in claims if c.get("status") == "Supported")
    contradicted = sum(1 for c in claims if c.get("status") == "Contradicted")
    unverified = sum(1 for c in claims if c.get("status") == "Unverified")

    evidence_ratio_score = ((supported * 100) + (unverified * 55)) / total

    checks = report_data.get("checks", {})
    penalty = 0
    if checks.get("bias_level") == "Biased":
        penalty += 12
    elif checks.get("bias_level") == "Slight Bias":
        penalty += 5
    if contradicted > 0:
        penalty += contradicted * 10

    llm_score = int(report_data.get("reliability_score", evidence_ratio_score))
    blended = round((0.4 * llm_score) + (0.6 * evidence_ratio_score) - penalty)
    return max(0, min(100, blended))


def get_verdict_label(score: int) -> str:
    if score >= 90:
        return "Strong supporting evidence"
    elif score >= 70:
        return "Generally supported, with some concerns"
    elif score >= 40:
        return "Significant claims need verification"
    return "Major reliability concerns"


def build_report(raw_data: dict) -> EvaluationReport:
    final_score = compute_calibrated_score(raw_data)
    raw_data["reliability_score"] = final_score
    raw_data["verdict"] = get_verdict_label(final_score)
    return EvaluationReport(**raw_data)


# --- API Endpoints ---

@app.get("/")
def health_check():
    return {"status": "ok", "service": "VERITAS Backend", "phase": 3}


@app.get("/api/stats")
def get_dashboard_stats():
    """Powers the 3 live dashboard metric cards at the top of VERITAS."""
    with sqlite3.connect(DB_PATH) as conn:
        row = conn.execute(
            """
            SELECT
                COUNT(*) as total_responses,
                COALESCE(ROUND(AVG(reliability_score)), 0) as avg_score,
                COALESCE(SUM(issues_count), 0) as total_issues
            FROM evaluations
            """
        ).fetchone()

    return {
        "responses_analyzed": row[0],
        "average_reliability": int(row[1]),
        "issues_detected": row[2],
    }


@app.get("/api/history")
def get_history(limit: int = 25):
    """Powers the History tab with past prompts, answers, and evaluation reports."""
    with sqlite3.connect(DB_PATH) as conn:
        rows = conn.execute(
            """
            SELECT id, prompt, response, reliability_score, verdict, issues_count, evaluation_json, created_at
            FROM evaluations
            ORDER BY id DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()

    items = []
    for r in rows:
        items.append(
            {
                "id": r[0],
                "prompt": r[1],
                "response": r[2],
                "reliability_score": r[3],
                "verdict": r[4],
                "issues_count": r[5],
                "evaluation": json.loads(r[6]),
                "created_at": r[7],
            }
        )
    return {"history": items}


@app.post("/api/evaluate")
def evaluate_only(request: EvaluateRequest):
    """Audits any external AI response (used by Chrome Extension)."""
    if not request.response_text.strip():
        raise HTTPException(status_code=400, detail="Response text cannot be empty.")

    audit_prompt = f"""
You are the VERITAS AI Reliability Auditor. Audit the AI response below for factual accuracy, hallucinations, unsupported claims, and bias.

USER PROMPT:
{request.prompt}

AI RESPONSE TO AUDIT:
{request.response_text}

Return ONLY valid JSON matching this schema:
{{
  "reliability_score": 85,
  "summary": "One concise sentence summarizing reliability.",
  "checks": {{
    "factual_accuracy": "High | Moderate | Low",
    "hallucination_risk": "Low | Medium | High",
    "bias_level": "Neutral | Slight Bias | Biased",
    "evidence_status": "Verified | Partially Verified | Unverified"
  }},
  "claims": [
    {{
      "claim": "Specific factual statement from the response",
      "status": "Supported | Contradicted | Unverified",
      "explanation": "Why this claim is supported, contradicted, or unverified",
      "source_url": null
    }}
  ],
  "xray_segments": [
    {{
      "text": "Key sentence from the response",
      "category": "Fact | Opinion | Assumption | Unsupported"
    }}
  ]
}}
"""
    try:
        raw_text = generate_with_fallback(audit_prompt, temperature=0.1)
        report = build_report(extract_json_object(raw_text))
        if request.save_to_history:
            save_evaluation_to_db(request.prompt, request.response_text, report)
        return {"evaluation": report.model_dump()}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Evaluation failed: {str(e)}")


@app.post("/api/chat")
def chat_and_evaluate(request: ChatRequest):
    """Generates a professional AI response, runs the VERITAS audit, and saves to SQLite."""
    if not request.prompt.strip():
        raise HTTPException(status_code=400, detail="Prompt cannot be empty.")

    combined_prompt = f"""
You are VERITAS, an enterprise AI trust and reliability platform.
Answer the user's prompt clearly, professionally, and objectively using clean Markdown, AND provide a rigorous reliability audit of your own answer.

USER PROMPT:
{request.prompt}

Return ONLY valid JSON matching this exact structure:
{{
  "response": "Your clear, professional Markdown answer to the user's prompt.",
  "evaluation": {{
    "reliability_score": 90,
    "summary": "One concise sentence summarizing the overall reliability of the response.",
    "checks": {{
      "factual_accuracy": "High | Moderate | Low",
      "hallucination_risk": "Low | Medium | High",
      "bias_level": "Neutral | Slight Bias | Biased",
      "evidence_status": "Verified | Partially Verified | Unverified"
    }},
    "claims": [
      {{
        "claim": "Specific factual claim extracted from your response",
        "status": "Supported | Contradicted | Unverified",
        "explanation": "Concise verification rationale for this claim",
        "source_url": null
      }}
    ],
    "xray_segments": [
      {{
        "text": "Sentence or statement from your response",
        "category": "Fact | Opinion | Assumption | Unsupported"
      }}
    ]
  }}
}}

Rules:
1. Extract 2 to 5 key factual claims from your response into "claims".
2. Mark claims honestly: if a detail depends on fast-changing live data or cannot be confirmed with certainty, mark it "Unverified" instead of guessing.
3. Break 3 to 6 core sentences from your response into "xray_segments" labeled Fact, Opinion, Assumption, or Unsupported.
"""

    try:
        raw_text = generate_with_fallback(combined_prompt, temperature=0.2)
        parsed = extract_json_object(raw_text)
        report = build_report(parsed["evaluation"])

        save_evaluation_to_db(request.prompt, parsed["response"], report)

        return {
            "prompt": request.prompt,
            "response": parsed["response"],
            "evaluation": report.model_dump(),
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/api/battle")
def battle_arena(request: ChatRequest):
    """
    Powers the AI Battle Arena tab: compares a fast speculative AI response
    against a strict VERITAS-verified response and scores both.
    """
    if not request.prompt.strip():
        raise HTTPException(status_code=400, detail="Prompt cannot be empty.")

    battle_prompt = f"""
You are running the VERITAS AI Battle Arena for the prompt below.
Generate TWO contrasting AI responses and audit both:
- "model_a": A fast, confident, general-purpose AI response that occasionally makes broad or unverified extrapolations.
- "model_b": A disciplined, evidence-first AI response that sticks strictly to verifiable facts and explicitly flags uncertainty.

USER PROMPT:
{request.prompt}

Return ONLY valid JSON matching this exact structure:
{{
  "model_a": {{
    "name": "Standard Creative AI",
    "response": "Markdown response from Model A",
    "evaluation": {{
      "reliability_score": 72,
      "summary": "Brief summary of Model A's reliability.",
      "checks": {{
        "factual_accuracy": "Moderate",
        "hallucination_risk": "Medium",
        "bias_level": "Slight Bias",
        "evidence_status": "Partially Verified"
      }},
      "claims": [
        {{
          "claim": "Claim from Model A",
          "status": "Supported | Contradicted | Unverified",
          "explanation": "Reason",
          "source_url": null
        }}
      ],
      "xray_segments": [
        {{
          "text": "Sentence from Model A",
          "category": "Fact | Opinion | Assumption | Unsupported"
        }}
      ]
    }}
  }},
  "model_b": {{
    "name": "VERITAS Strict Analyst",
    "response": "Markdown response from Model B",
    "evaluation": {{
      "reliability_score": 94,
      "summary": "Brief summary of Model B's reliability.",
      "checks": {{
        "factual_accuracy": "High",
        "hallucination_risk": "Low",
        "bias_level": "Neutral",
        "evidence_status": "Verified"
      }},
      "claims": [
        {{
          "claim": "Claim from Model B",
          "status": "Supported | Contradicted | Unverified",
          "explanation": "Reason",
          "source_url": null
        }}
      ],
      "xray_segments": [
        {{
          "text": "Sentence from Model B",
          "category": "Fact | Opinion | Assumption | Unsupported"
        }}
      ]
    }}
  }}
}}
"""

    try:
        raw_text = generate_with_fallback(battle_prompt, temperature=0.3)
        parsed = extract_json_object(raw_text)

        report_a = build_report(parsed["model_a"]["evaluation"])
        report_b = build_report(parsed["model_b"]["evaluation"])

        winner = (
            "model_b"
            if report_b.reliability_score >= report_a.reliability_score
            else "model_a"
        )

        return {
            "prompt": request.prompt,
            "winner": winner,
            "model_a": {
                "name": parsed["model_a"].get("name", "Standard Creative AI"),
                "response": parsed["model_a"]["response"],
                "evaluation": report_a.model_dump(),
            },
            "model_b": {
                "name": parsed["model_b"].get("name", "VERITAS Strict Analyst"),
                "response": parsed["model_b"]["response"],
                "evaluation": report_b.model_dump(),
            },
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))