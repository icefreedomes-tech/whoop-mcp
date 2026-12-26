CREATE TABLE IF NOT EXISTS oauth_connection (
  owner TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL DEFAULT 'none',
  ciphertext TEXT,
  lease TEXT,
  locked_until INTEGER NOT NULL DEFAULT 0
);
