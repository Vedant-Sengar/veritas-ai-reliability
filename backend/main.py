import json
import os
import re
from pathlib import Path
from typing import List, Literal, Optional
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from google import genai
from google.genai import types

# Load .env explicitly from the same folder as main.py
env_path = Path(__file__).resolve().parent / ".env"
load_dotenv(dotenv_path=env_path, override=True)

api_key = os.getenv("GEMINI_API_KEY")
if not api_key:
    raise RuntimeError(f"GEMINI_API_KEY not found in {env_path}")

client = genai.Client(api_key=api_key)

app = FastAPI(title="VERITAS AI Reliability API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Fallback model list so a 429 on one model automatically tries the next free-tier model
MODEL_CANDIDATES = [
    "gemini-3.5-flash-lite",
]


# --- Pydantic Schemas (The JSON Contract for Frontend & Chrome Extension) ---

class ChatRequest(BaseModel):
    prompt: str


class EvaluateRequest(BaseModel):
    prompt: str
    response_text: str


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
    """Tries each free-tier model in order if a 429 quota error occurs."""
    last_error = None
    for model_name in MODEL_CANDIDATES:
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
            if "429" in str(e) or "RESOURCE_EXHAUSTED" in str(e):
                continue
            raise e
    raise HTTPException(
        status_code=429,
        detail=f"All free-tier models hit rate limits. Wait 60 seconds and retry. ({last_error})",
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
    return {"status": "ok", "service": "VERITAS Backend", "phase": 2}


@app.post("/api/evaluate")
def evaluate_only(request: EvaluateRequest):
    """Audits any external AI response (used by Chrome Extension or Battle Arena)."""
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
        return {"evaluation": report.model_dump()}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Evaluation failed: {str(e)}")


@app.post("/api/chat")
def chat_and_evaluate(request: ChatRequest):
    """Generates a professional AI response AND its full VERITAS reliability audit in 1 API call."""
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

        return {
            "prompt": request.prompt,
            "response": parsed["response"],
            "evaluation": report.model_dump(),
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))