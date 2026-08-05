"""
Train the SahaYak intent classifier (LEAD / REPORT / GENERAL).

This is your OWN model — it runs locally, needs no API key, and has no rate limits.
It learns from labeled examples in data/intents.jsonl. If you also export your real
tickets to data/tickets_export.jsonl (same format), they are merged in automatically,
so the model gets smarter the more your helpdesk is used.

Run:  python train.py
"""

import json
from pathlib import Path

from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import Pipeline
from sklearn.model_selection import train_test_split
from sklearn.metrics import classification_report
import joblib

HERE = Path(__file__).parent
DATA_FILES = [HERE / "data" / "intents.jsonl", HERE / "data" / "tickets_export.jsonl"]
MODEL_PATH = HERE / "model" / "intent_model.joblib"
LABELS = ["LEAD", "REPORT", "GENERAL"]


def load_rows():
    rows = []
    for path in DATA_FILES:
        if not path.exists():
            continue
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            obj = json.loads(line)
            text = (obj.get("text") or "").strip()
            label = (obj.get("label") or "").strip().upper()
            if text and label in LABELS:
                rows.append((text, label))
    return rows


def main():
    rows = load_rows()
    if len(rows) < 10:
        raise SystemExit("Not enough training data. Add examples to data/intents.jsonl")

    texts = [t for t, _ in rows]
    labels = [l for _, l in rows]
    print(f"Loaded {len(rows)} labeled examples "
          f"(LEAD={labels.count('LEAD')}, REPORT={labels.count('REPORT')}, GENERAL={labels.count('GENERAL')})")

    pipeline = Pipeline([
        ("tfidf", TfidfVectorizer(ngram_range=(1, 2), min_df=1, lowercase=True, sublinear_tf=True)),
        ("clf", LogisticRegression(max_iter=1000, class_weight="balanced")),
    ])

    # Quick held-out evaluation so you can see how good the model is
    X_train, X_test, y_train, y_test = train_test_split(
        texts, labels, test_size=0.2, random_state=42, stratify=labels
    )
    pipeline.fit(X_train, y_train)
    print("\n=== Evaluation on held-out 20% ===")
    print(classification_report(y_test, pipeline.predict(X_test), labels=LABELS, zero_division=0))

    # Retrain on ALL data for the final saved model
    pipeline.fit(texts, labels)
    MODEL_PATH.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump(pipeline, MODEL_PATH)
    print(f"Saved model -> {MODEL_PATH}")


if __name__ == "__main__":
    main()
