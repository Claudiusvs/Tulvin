#!/usr/bin/env python3
"""
Cortex reranker sidecar.

A long-running Python process that loads the bge-reranker-v2-m3 cross-encoder
once and re-scores (query, document) pairs on demand. Speaks the same
line-delimited-JSON protocol as docling_sidecar.py — one JSON object per line
on stdin, one JSON response per line on stdout — so the TS RerankerBridge is a
near-clone of the Docling bridge.

bge-reranker-v2-m3 is the BAAI cross-encoder paired with the bge-m3 embedding
model Connectome uses: retrieval and reranking share one embedding family.

Protocol:
  -> {"id": "...", "op": "ping"}
  <- {"id": "...", "ok": true, "result": "pong"}
  -> {"id": "...", "op": "rerank", "query": "...", "documents": ["...", ...]}
  <- {"id": "...", "ok": true, "result": [score, score, ...]}
  -> {"id": "...", "op": "shutdown"}
On start, once the model has loaded: {"id": "__ready__", "ok": true}
"""

import json
import os
import sys

MODEL_NAME = "BAAI/bge-reranker-v2-m3"

# Maximum (query + document) sequence length fed to the cross-encoder.
#
# Left unset, it inherits the model's own default of 8192 tokens. A
# cross-encoder's cost grows sharply with sequence length (attention is
# quadratic in it), and 512 is the length bge-reranker is normally evaluated
# at: roughly the first 380 words of a passage, far more than a relevance
# judgement needs. On CPU, capping it keeps one long passage from dominating
# the time of a whole rerank batch.
MAX_SEQ_LENGTH = int(os.environ.get("CORTEX_RERANK_MAX_SEQ_LENGTH", "512"))


def _emit(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def main():
    try:
        from sentence_transformers import CrossEncoder

        model = CrossEncoder(MODEL_NAME)
        # Set after construction rather than as a constructor kwarg: newer
        # sentence-transformers renamed the property to `max_seq_length` and
        # deprecates reading `max_length`, so set whichever this version has
        # and never fail the whole sidecar over a tuning knob.
        for attr in ("max_seq_length", "max_length"):
            if hasattr(model, attr):
                try:
                    setattr(model, attr, MAX_SEQ_LENGTH)
                    break
                except Exception:  # noqa: BLE001 — tuning must never block startup
                    pass
    except Exception as e:  # noqa: BLE001 — surface any load failure to the bridge
        _emit({"id": "__ready__", "ok": False, "error": f"reranker model load failed: {e}"})
        return

    _emit({"id": "__ready__", "ok": True})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:  # noqa: BLE001 — ignore non-protocol noise
            continue

        rid = req.get("id")
        op = req.get("op")

        if op == "shutdown":
            break
        if op == "ping":
            _emit({"id": rid, "ok": True, "result": "pong"})
            continue
        if op == "rerank":
            try:
                query = req["query"]
                documents = req["documents"]
                if not documents:
                    _emit({"id": rid, "ok": True, "result": []})
                    continue
                scores = model.predict([(query, doc) for doc in documents])
                _emit({"id": rid, "ok": True, "result": [float(s) for s in scores]})
            except Exception as e:  # noqa: BLE001
                _emit({"id": rid, "ok": False, "error": str(e)})
            continue

        _emit({"id": rid, "ok": False, "error": f"unknown op: {op}"})


if __name__ == "__main__":
    main()
