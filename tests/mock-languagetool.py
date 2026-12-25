#!/usr/bin/env python3
"""A stand-in LanguageTool server for the grammar checks in features-check.js.

    mock-languagetool.py PORT LOGFILE

Answers POST /v2/check like LanguageTool: it flags "This are" (English) and
"un prueba" (Spanish), and appends each request to LOGFILE as a JSON line
({"language", "text"}). As in the real server, the text checked is the prose
with each piece of markup replaced by its interpretAs, but a match's offset
and length are for the original, markup included.
scripts/check.sh starts it for the features suite.
"""
import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs

PORT, LOG = int(sys.argv[1]), sys.argv[2]

ISSUES = [
    ("This are", "Did you mean “This is” or “These are”?", ["This is", "These are"]),
    ("un prueba", "Possible agreement error (un prueba).", ["una prueba"]),
]


class Handler(BaseHTTPRequestHandler):
    def reply(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.reply(200, []) if self.path.startswith("/v2/languages") else self.reply(404, {})

    def do_POST(self):
        if not self.path.startswith("/v2/check"):
            return self.reply(404, {})
        body = self.rfile.read(int(self.headers.get("Content-Length", 0))).decode()
        form = {k: v[0] for k, v in parse_qs(body).items()}
        pieces = json.loads(form.get("data", '{"annotation": []}'))["annotation"]
        # Each character of the text checked, with where it came from.
        text, spans, pos = "", [], 0
        for p in pieces:
            if "text" in p:
                spans += [(pos + i, pos + i + 1) for i in range(len(p["text"]))]
                text += p["text"]
                pos += len(p["text"])
            else:
                end = pos + len(p["markup"])
                spans += [(pos, end)] * len(p.get("interpretAs", ""))
                text += p.get("interpretAs", "")
                pos = end
        with open(LOG, "a") as f:
            f.write(json.dumps({"language": form.get("language"), "text": text}) + "\n")
        matches = []
        for phrase, message, fixes in ISSUES:
            at = text.find(phrase)
            while at >= 0:
                start, end = spans[at][0], spans[at + len(phrase) - 1][1]
                matches.append({
                    "offset": start,
                    "length": end - start,
                    "message": message,
                    "shortMessage": "",
                    "replacements": [{"value": v} for v in fixes],
                    "rule": {"id": "MOCK_AGREEMENT", "issueType": "grammar", "category": {"id": "GRAMMAR"}},
                })
                at = text.find(phrase, at + len(phrase))
        self.reply(200, {"matches": matches})

    def log_message(self, *args):
        pass


ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
