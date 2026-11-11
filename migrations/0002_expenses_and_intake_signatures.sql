CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  description TEXT NOT NULL,
  category TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount >= 0),
  incurred_at TEXT NOT NULL DEFAULT '',
  job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_expenses_incurred_at ON expenses(incurred_at);
CREATE INDEX IF NOT EXISTS idx_expenses_job_id ON expenses(job_id);

CREATE TABLE IF NOT EXISTS job_intake_signatures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  signer_name TEXT NOT NULL,
  signature_json TEXT NOT NULL,
  condition_notes TEXT NOT NULL DEFAULT '',
  signed_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_job_intake_signatures_job_id ON job_intake_signatures(job_id, id);
