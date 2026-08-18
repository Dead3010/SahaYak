"""
Serve the SahaYak intent classifier as a tiny local HTTP API.

The Node backend calls this instead of Gemini to route tickets into
Leads / Reports / Tickets — no API key, no rate limit, instant.

Run:  python serve.py     (starts on http://localhost:8001)
      Override the port with CLASSIFIER_PORT, e.g. CLASSIFIER_PORT=8002 python serve.py

Endpoints:
  GET  /health              -> {"status": "ok"}
  POST /classify            -> body {"subject": "...", "body": "..."}
                               returns {"intent": "LEAD|REPORT|GENERAL", "confidence": 0.0-1.0}
"""

import os
from pathlib import Path

import joblib
from flask import Flask, request, jsonify

HERE = Path(__file__).parent
MODEL_PATH = HERE / "model" / "intent_model.joblib"

# If the top class is less confident than this, we return GENERAL (send to Tickets).
CONFIDENCE_THRESHOLD = 0.45

if not MODEL_PATH.exists():
    raise SystemExit("Model not found. Run `python train.py` first.")

model = joblib.load(MODEL_PATH)
app = Flask(__name__)


@app.get("/health")
def health():
    return jsonify(status="ok")


@app.post("/classify")
def classify():
    data = request.get_json(silent=True) or {}
    text = f"{data.get('subject', '')} {data.get('body', '')}".strip()
    if not text:
        return jsonify(intent="GENERAL", confidence=0.0)

    probs = model.predict_proba([text])[0]
    classes = list(model.classes_)
    top_idx = max(range(len(probs)), key=lambda i: probs[i])
    intent = classes[top_idx]
    confidence = float(probs[top_idx])

    # Low confidence -> treat as GENERAL so nothing is mis-routed
    if confidence < CONFIDENCE_THRESHOLD:
        intent = "GENERAL"

    return jsonify(intent=intent, confidence=round(confidence, 3))


if __name__ == "__main__":
    # Default 8001 so we don't collide with AILYSIS (which runs on 8000).
    port = int(os.environ.get("CLASSIFIER_PORT", "8001"))
    app.run(host="127.0.0.1", port=port)
