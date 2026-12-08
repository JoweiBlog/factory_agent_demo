CREATE TABLE IF NOT EXISTS semantic_sources (
  id INTEGER PRIMARY KEY,
  source_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  record_id TEXT NOT NULL,
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  model TEXT NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS semantic_vectors USING vec0(embedding float[512] distance_metric=cosine);
