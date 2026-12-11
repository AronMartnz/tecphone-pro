CREATE TABLE IF NOT EXISTS maintenance_contracts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  company_name TEXT NOT NULL,
  contact_name TEXT NOT NULL DEFAULT '',
  contact_phone TEXT NOT NULL DEFAULT '',
  contact_email TEXT NOT NULL DEFAULT '',
  plan_name TEXT NOT NULL DEFAULT 'Plan Integral',
  monthly_fee INTEGER NOT NULL DEFAULT 0,
  start_date TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  cf_label TEXT NOT NULL DEFAULT '',
  cf_description TEXT NOT NULL DEFAULT '',
  cf_account_id TEXT NOT NULL DEFAULT '',
  cf_worker_name TEXT NOT NULL DEFAULT '',
  cf_d1_id TEXT NOT NULL DEFAULT '',
  cf_api_token TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS maintenance_interventions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contract_id INTEGER NOT NULL REFERENCES maintenance_contracts(id) ON DELETE CASCADE,
  work_date TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Soporte',
  description TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 60,
  backups_count INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS maintenance_charges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contract_id INTEGER NOT NULL REFERENCES maintenance_contracts(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  amount INTEGER NOT NULL DEFAULT 0,
  due_date TEXT NOT NULL,
  paid_amount INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'Pendiente',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(contract_id, period)
);

CREATE TABLE IF NOT EXISTS maintenance_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  charge_id INTEGER NOT NULL REFERENCES maintenance_charges(id) ON DELETE CASCADE,
  contract_id INTEGER NOT NULL REFERENCES maintenance_contracts(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL DEFAULT 0,
  method TEXT NOT NULL DEFAULT 'Transferencia',
  paid_at TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS maintenance_metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contract_id INTEGER NOT NULL REFERENCES maintenance_contracts(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  requests INTEGER NOT NULL DEFAULT 0,
  worker_errors INTEGER NOT NULL DEFAULT 0,
  d1_rows_read INTEGER NOT NULL DEFAULT 0,
  d1_rows_written INTEGER NOT NULL DEFAULT 0,
  d1_read_queries INTEGER NOT NULL DEFAULT 0,
  d1_write_queries INTEGER NOT NULL DEFAULT 0,
  d1_storage_mb REAL NOT NULL DEFAULT 0,
  days_collected INTEGER NOT NULL DEFAULT 0,
  days_expected INTEGER NOT NULL DEFAULT 0,
  last_measured_at TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  UNIQUE(contract_id, period)
);

CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  description TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Repuestos',
  amount INTEGER NOT NULL DEFAULT 0,
  expense_date TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'Transferencia',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS job_parts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  inventory_id INTEGER REFERENCES inventory(id) ON DELETE SET NULL,
  part_name TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1,
  unit_cost INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS job_intake (
  job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  device_model TEXT NOT NULL DEFAULT '',
  device_serial TEXT NOT NULL DEFAULT '',
  accessories TEXT NOT NULL DEFAULT '',
  checklist_json TEXT NOT NULL DEFAULT '[]',
  warranty_days INTEGER NOT NULL DEFAULT 30,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'Técnico',
  description TEXT NOT NULL DEFAULT '',
  amount INTEGER NOT NULL DEFAULT 0,
  valid_until TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Borrador',
  converted_target TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_maint_contracts_client_id ON maintenance_contracts(client_id);
CREATE INDEX IF NOT EXISTS idx_maint_interventions_contract_date ON maintenance_interventions(contract_id, work_date);
CREATE INDEX IF NOT EXISTS idx_maint_charges_contract_period ON maintenance_charges(contract_id, period);
CREATE INDEX IF NOT EXISTS idx_maint_payments_contract_id ON maintenance_payments(contract_id);
CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(expense_date);
CREATE INDEX IF NOT EXISTS idx_job_parts_job_id ON job_parts(job_id);
CREATE INDEX IF NOT EXISTS idx_quotes_client_id ON quotes(client_id);
CREATE INDEX IF NOT EXISTS idx_quotes_valid_until ON quotes(valid_until);
