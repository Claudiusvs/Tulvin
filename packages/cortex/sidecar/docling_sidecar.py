#!/usr/bin/env python3
"""
Cortex Docling parsing sidecar.

A long-running process that reads line-delimited JSON requests on stdin and
writes line-delimited JSON responses on stdout. It wraps DoclingParser (in
docling_parser.py next to this file) so the TypeScript side never has to
re-implement Docling, which has no TypeScript equivalent. The parser is built
once, lazily, on the first parse, so the model load is paid only once.

Protocol, one JSON object per line:
  request   {"id": "<str>", "op": "ping"}
            {"id": "<str>", "op": "parse", "pdf_path": "<abs path>"}
            {"id": "<str>", "op": "shutdown"}
  response  {"id": "<str>", "ok": true,  "result": <any>}
            {"id": "<str>", "ok": false, "error": "<msg>"}

On startup the sidecar emits {"id": "__ready__", "ok": true} so the bridge
knows the interpreter is up. Diagnostic output goes to stderr; stdout carries
protocol messages only.

Install the Python dependencies with requirements.txt (see the package README).
"""

import sys
import os
import json

# Make docling_parser.py importable however the script is launched.
_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)


def _emit(obj):
    """Write one protocol message to stdout."""
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def main():
    parser = None  # lazily constructed on first parse (model load is slow)

    def get_parser():
        nonlocal parser
        if parser is None:
            from docling_parser import DoclingParser
            # bge-m3 tokenizer matches the Connectome embedding model.
            parser = DoclingParser(tokenizer="BAAI/bge-m3", max_tokens=512)
        return parser

    _emit({"id": "__ready__", "ok": True})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception as e:  # noqa: BLE001
            _emit({"id": None, "ok": False, "error": f"bad request json: {e}"})
            continue

        rid = req.get("id")
        op = req.get("op")
        try:
            if op == "ping":
                _emit({"id": rid, "ok": True, "result": "pong"})
            elif op == "parse":
                pdf_path = req["pdf_path"]
                if not os.path.isfile(pdf_path):
                    raise FileNotFoundError(pdf_path)
                result = get_parser().parse_pdf(pdf_path)
                _emit({"id": rid, "ok": True, "result": result})
            elif op == "shutdown":
                _emit({"id": rid, "ok": True, "result": "bye"})
                break
            else:
                _emit({"id": rid, "ok": False, "error": f"unknown op: {op}"})
        except Exception as e:  # noqa: BLE001
            _emit({"id": rid, "ok": False, "error": f"{type(e).__name__}: {e}"})


if __name__ == "__main__":
    main()
