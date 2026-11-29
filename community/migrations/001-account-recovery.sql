-- 在已有数据库上可重复执行。不修改或回填原有账号。
CREATE TABLE IF NOT EXISTS recovery_emails (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS recovery_links (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('bind', 'reset')),
  email TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, purpose)
);

CREATE INDEX IF NOT EXISTS recovery_links_expires ON recovery_links(expires_at);

CREATE TRIGGER IF NOT EXISTS clear_recovery_links_on_password_change
AFTER UPDATE OF password_hash ON users
WHEN OLD.password_hash <> NEW.password_hash
BEGIN
  DELETE FROM recovery_links WHERE user_id = NEW.id;
END;
