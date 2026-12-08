"""Local CPU service for Chinese semantic search."""
import json
from http.server import BaseHTTPRequestHandler, HTTPServer

from sentence_transformers import SentenceTransformer

MODEL = "BAAI/bge-small-zh-v1.5"


class EmbeddingHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.path != "/embed":
            self.send_error(404)
            return
        if self.headers.get("Origin"):
            self.send_error(403)
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 64_000:
                raise ValueError("invalid size")
            texts = json.loads(self.rfile.read(size))["texts"]
            if not isinstance(texts, list) or not 0 < len(texts) <= 16:
                raise ValueError("invalid batch")
            if not all(isinstance(text, str) and 0 < len(text) <= 600 for text in texts):
                raise ValueError("invalid text")
        except (ValueError, TypeError, KeyError):
            self.send_error(400)
            return
        vectors = self.server.encoder.encode(texts, normalize_embeddings=True)
        result = json.dumps({"model": MODEL, "embeddings": vectors.tolist()}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(result)))
        self.end_headers()
        self.wfile.write(result)


if __name__ == "__main__":
    server = HTTPServer(("127.0.0.1", 8765), EmbeddingHandler)
    server.encoder = SentenceTransformer(MODEL, device="cpu")
    print("Embedding service: http://127.0.0.1:8765", flush=True)
    server.serve_forever()
