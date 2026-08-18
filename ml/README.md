# SahaYak Intent Classifier (your own model)

A small, self-hosted text classifier that decides whether an incoming message is a
**LEAD**, a **REPORT**, or **GENERAL** — so the backend can route it into the right
section (Leads / Reports / Tickets) **without any API key or rate limit**.

Tech: scikit-learn (TF-IDF + Logistic Regression) + Flask. Runs on CPU, trains in seconds.

## Setup (one time)

```bash
cd ml
pip install -r requirements.txt
python train.py
```

`train.py` prints an accuracy report and saves `model/intent_model.joblib`.

## Run the classifier service

```bash
python serve.py
```

Starts on `http://localhost:8001`. Keep this running (a 3rd terminal, next to
backend and frontend). The backend calls it automatically for every incoming
mail / WhatsApp message. (Port 8000 is reserved for AILYSIS; override with
`CLASSIFIER_PORT` if needed.)

Quick test:

```bash
curl -X POST http://localhost:8001/classify -H "Content-Type: application/json" \
  -d "{\"subject\":\"Pricing\",\"body\":\"We want to buy your product, share plans\"}"
# -> {"intent":"LEAD","confidence":0.7}
```

## Make it smarter with your real data

Every ticket in your DB already has a `type` label. Export them to
`data/tickets_export.jsonl` (one JSON per line: `{"text": "...", "label": "LEAD|REPORT|GENERAL"}`)
and re-run `python train.py` — they get merged with the seed data automatically.

## How the backend uses it

`aiService.classifyIntent()` calls this service first. If it's down, it falls back to
Gemini, and finally to GENERAL — so a message is never lost.
Configure the URL with `CLASSIFIER_URL` in `backend/.env` (default `http://localhost:8001`).
