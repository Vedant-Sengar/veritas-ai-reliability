import os
from pathlib import Path
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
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

SYSTEM_PROMPT = (
    "You are the AI assistant inside VERITAS, an enterprise AI reliability and verification platform. "
    "Provide clear, objective, well-structured, and concise answers. "
    "Avoid filler introductions, overly casual analogies, or unnecessary fluff. "
    "Use short paragraphs and clean bullet points when helpful, and state factual claims directly so they can be easily verified."
)


class ChatRequest(BaseModel):
    prompt: str


@app.get("/")
def health_check():
    return {"status": "ok", "service": "VERITAS Backend"}


@app.post("/api/chat")
def generate_response(request: ChatRequest):
    if not request.prompt.strip():
        raise HTTPException(status_code=400, detail="Prompt cannot be empty.")

    try:
        response = client.models.generate_content(
            model="gemini-3.5-flash-lite",
            contents=request.prompt,
            config=types.GenerateContentConfig(
                system_instruction=SYSTEM_PROMPT,
                temperature=0.4,
            ),
        )
        return {
            "prompt": request.prompt,
            "response": response.text,
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))