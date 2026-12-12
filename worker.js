import authPolicy from './auth-policy.cjs';
const {attemptSql,attemptArgs,securityHeaders}=authPolicy;
import backupContract from './backup-contract.cjs';
import paymentPolicy from './payment-policy.cjs';
import paymentReview from './payment-review.cjs';
const { reviewPayment, recoverPreference } = paymentReview;
const { reconcile } = paymentPolicy;
import validation from './validation.cjs';
const { validateWrite } = validation;

const resources = {
  clients: { fields: ['name','phone','email','address','notes'], required: ['name'], searchable: ['name','phone','email','address','notes'] },
  jobs: { fields: ['title','client_id','type','status','priority','description','amount','due_date'], required: ['title'], searchable: ['title','type','status','priority','description','due_date'] },
  projects: { fields: ['name','client_id','status','progress','budget','notes'], required: ['name'], searchable: ['name','status','notes'] },
  inventory: { fields: ['name','sku','quantity','min_quantity','unit_cost'], required: ['name'], searchable: ['name','sku'] },
  payments: { fields: ['job_id','client_id','description','amount','method','status','paid_at'], required: ['description','amount'], searchable: ['description','method','status','paid_at'] }
};

const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const error = (message, status = 400) => json({ error: message }, status);

async function verifyMercadoPagoSignature(request, dataId, secret) {
  if (!secret) return false;
  const signature = request.headers.get('x-signature') || '';
  const requestId = request.headers.get('x-request-id') || '';
  const parts = Object.fromEntries(signature.split(',').map(item => item.trim().split('=')));
  if (!parts.ts || !parts.v1 || !dataId || !requestId || !/^[0-9a-f]+$/i.test(parts.v1)) return false;
  const manifest = `id:${String(dataId).toLowerCase()};request-id:${requestId};ts:${parts.ts};`;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const signatureBytes = Uint8Array.from(parts.v1.match(/.{2}/g) || [], byte => parseInt(byte, 16));
  return crypto.subtle.verify('HMAC', key, signatureBytes, encoder.encode(manifest));
}

async function createCheckout(request, env, paymentId) {
  if (!env.MERCADOPAGO_ACCESS_TOKEN) return error('Configura el secreto MERCADOPAGO_ACCESS_TOKEN en Cloudflare.', 503);
  const payment = await env.DB.prepare(`SELECT payments.*, clients.name AS client_name, clients.email AS client_email, jobs.title AS job_title
    FROM payments LEFT JOIN clients ON clients.id=payments.client_id LEFT JOIN jobs ON jobs.id=payments.job_id WHERE payments.id=?`).bind(paymentId).first();
  if (!payment) return error('Pago no encontrado.', 404);
  if (payment.status === 'Pagado') return error('Este pago ya está marcado como pagado.', 409);
  if (payment.checkout_url) return json({ id: payment.id, checkout_url: payment.checkout_url, preference_id: payment.provider_preference_id });

  if (!Number.isSafeInteger(payment.amount) || payment.amount <= 0) return error('El importe debe ser un entero positivo en CLP.', 409);
  if (payment.provider_preference_id) return error('Hay una creación de enlace pendiente de revisión.', 409);
  const reservation = 'creating:' + crypto.randomUUID();
  const reference = payment.external_reference || 'servitec-payment:' + crypto.randomUUID();
  const reserved = await env.DB.prepare("UPDATE payments SET provider='Mercado Pago',provider_preference_id=?,external_reference=? WHERE id=? AND amount=? AND status=? AND provider_preference_id='' AND checkout_url=''").bind(reservation, reference, payment.id, payment.amount, payment.status).run();
  if (!reserved.meta.changes) return error('El pago cambió o ya se está generando su enlace. Vuelve a consultar.', 409);
  const origin = new URL(request.url).origin;
  const response = await fetch('https://api.mercadopago.com/checkout/preferences', {
    method: 'POST', headers: { Authorization: `Bearer ${env.MERCADOPAGO_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      items: [{ id: String(payment.id), title: payment.description, description: payment.job_title || 'Servicio técnico', quantity: 1, currency_id: 'CLP', unit_price: Number(payment.amount) }],
      payer: payment.client_email ? { email: payment.client_email } : undefined,
      external_reference: reference,
      notification_url: `${origin}/api/payments/webhook?source_news=webhooks`,
      back_urls: { success: `${origin}/?payment=success`, failure: `${origin}/?payment=failure`, pending: `${origin}/?payment=pending` },
      auto_return: 'approved', metadata: { tecphone_payment_id: payment.id }
    })
  });
  const preference = await response.json();
  if (!response.ok) {
    if (response.status >= 400 && response.status < 500) await env.DB.prepare('UPDATE payments SET provider=?,provider_preference_id=? WHERE id=? AND provider_preference_id=?').bind(payment.provider, '', payment.id, reservation).run();
    console.error('Mercado Pago preference error:', response.status);
    return error('Mercado Pago no pudo crear el link. Revisa las credenciales y los datos del pago.', 502);
  }
  if (!preference.id || typeof preference.init_point !== 'string' || !preference.init_point.startsWith('https://')) return error('Respuesta de enlace incompleta; requiere revisión antes de reintentar.', 502);
  await env.DB.prepare(`UPDATE payments SET provider='Mercado Pago', provider_preference_id=?, checkout_url=?, external_reference=?, method='Mercado Pago' WHERE id=? AND provider_preference_id=?`)
    .bind(String(preference.id), preference.init_point, reference, payment.id, reservation).run();
  return json({ id: payment.id, checkout_url: preference.init_point, preference_id: preference.id }, 201);
}

async function handleWebhook(request, env) {
  const url = new URL(request.url);
  let body = {};
  try { body = await request.json(); } catch {}
  const type = url.searchParams.get('type') || body.type;
  const dataId = url.searchParams.get('data.id') || body.data?.id;
  if (type !== 'payment' || !dataId) return new Response(null, { status: 200 });
  if (!await verifyMercadoPagoSignature(request, dataId, env.MERCADOPAGO_WEBHOOK_SECRET)) return error('Firma de notificación no válida.', 401);
  if (!env.MERCADOPAGO_ACCESS_TOKEN) return error('Falta configurar el Access Token.', 503);

  const response = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(dataId)}`, { headers: { Authorization: `Bearer ${env.MERCADOPAGO_ACCESS_TOKEN}` } });
  if (!response.ok) return new Response(null, { status: 502 });
  const detail = await response.json();
  if (String(detail.id) !== String(dataId)) return new Response(null, { status: 502 });
  const local = await env.DB.prepare("SELECT * FROM payments WHERE provider='Mercado Pago' AND external_reference=?").bind(String(detail.external_reference || '')).first();
  if (!local) return new Response(null, { status: 200 });
  const decision = reconcile(local, [detail]);
  if (decision) await applyProviderDecision(env, local, decision);
  return new Response(null, { status: 200 });
}

async function handleCollection(request, env, table, schema, id) {
  if (!id && request.method === 'GET') {
    if (table === 'jobs') await ensureWorkshopTables(env);
    const q = new URL(request.url).searchParams.get('q')?.trim();
    const joins = table === 'jobs'
      ? ' LEFT JOIN clients ON clients.id=jobs.client_id LEFT JOIN job_intake ON job_intake.job_id=jobs.id'
      : table === 'projects' ? ' LEFT JOIN clients ON clients.id=projects.client_id'
      : table === 'payments' ? ' LEFT JOIN clients ON clients.id=payments.client_id LEFT JOIN jobs ON jobs.id=payments.job_id' : '';
    const extra = table === 'jobs'
      ? ", clients.name AS client_name, clients.phone AS client_phone, clients.email AS client_email, clients.address AS client_address, COALESCE(job_intake.device_model,'') AS device_model, COALESCE(job_intake.device_serial,'') AS device_serial, COALESCE(job_intake.accessories,'') AS accessories, COALESCE(job_intake.checklist_json,'[]') AS checklist_json, COALESCE(job_intake.warranty_days,30) AS warranty_days, COALESCE((SELECT sum(jp.quantity*jp.unit_cost) FROM job_parts jp WHERE jp.job_id=jobs.id),0) AS parts_cost, COALESCE((SELECT sum(jp.quantity) FROM job_parts jp WHERE jp.job_id=jobs.id),0) AS parts_count"
      : table === 'projects' ? ', clients.name AS client_name'
      : table === 'payments' ? ', clients.name AS client_name, clients.phone AS client_phone, clients.email AS client_email, clients.address AS client_address, jobs.title AS job_title' : '';
    const where = q ? ` WHERE ${schema.searchable.map(field => `CAST(${table}.${field} AS TEXT) LIKE ?`).join(' OR ')}` : '';
    const values = q ? schema.searchable.map(() => `%${q}%`) : [];
    const orderBy = table === 'payments'
      ? "CASE WHEN COALESCE(payments.paid_at,'')<>'' THEN payments.paid_at ELSE substr(COALESCE(payments.created_at,''),1,10) END DESC, payments.id DESC"
      : `${table}.id DESC`;
    const rows = await env.DB.prepare(`SELECT ${table}.*${extra} FROM ${table}${joins}${where} ORDER BY ${orderBy}`).bind(...values).all();
    return json(rows.results);
  }

  if (!id && request.method === 'POST') {
    let body;
    try { body = await request.json(); } catch { return error('El cuerpo debe ser JSON válido.'); }
    const checked = validateWrite(table, body);
    if (checked.error) return error(checked.error, checked.status || 400);
    for (const reference of checked.references) if (!await env.DB.prepare(`SELECT id FROM ${reference.table} WHERE id=?`).bind(reference.id).first()) return error(`La asociación ${reference.field} no existe.`);
    const fields = Object.keys(checked.data);
    const values = fields.map(field => checked.data[field]);
    const insert=env.DB.prepare(`INSERT INTO ${table} (${fields.join(',')}) VALUES (${fields.map(() => '?').join(',')})`).bind(...values);
    const result = table==='projects' ? (await env.DB.batch([insert,env.DB.prepare("INSERT INTO payments(client_id,description,amount,method,status,external_reference) SELECT client_id,'Proyecto: '||name,budget,'Transferencia','Pendiente','servitec-project:'||id FROM projects WHERE id=last_insert_rowid()")]))[0] : await insert.run();
    const record = await env.DB.prepare(`SELECT * FROM ${table} WHERE id=?`).bind(result.meta.last_row_id).first();
    return json(record, 201);
  }

  if (id && request.method === 'PUT') {
    let body;
    try { body = await request.json(); } catch { return error('El cuerpo debe ser JSON válido.'); }
    const previous = await env.DB.prepare(`SELECT * FROM ${table} WHERE id=?`).bind(id).first();
    if (!previous) return error('Registro no encontrado.', 404);
    const checked = validateWrite(table, body, previous);
    if (checked.error) return error(checked.error, checked.status || 400);
    for (const reference of checked.references) if (!await env.DB.prepare(`SELECT id FROM ${reference.table} WHERE id=?`).bind(reference.id).first()) return error(`La asociación ${reference.field} no existe.`);
    const fields = Object.keys(checked.data);
    if (!fields.length) return json(previous);
    const update=env.DB.prepare(`UPDATE ${table} SET ${fields.map(field => `${field}=?`).join(',')} WHERE id=?${table === 'payments' && fields.some(field => ['amount','status','method','paid_at'].includes(field)) ? " AND provider='' AND checkout_url='' AND provider_preference_id=''" : ''}`).bind(...fields.map(field => checked.data[field]), id);
    const result = table==='projects' ? (await env.DB.batch([update,env.DB.prepare("UPDATE payments SET client_id=(SELECT client_id FROM projects WHERE id=?),description='Proyecto: '||(SELECT name FROM projects WHERE id=?),amount=(SELECT budget FROM projects WHERE id=?) WHERE external_reference=? AND status='Pendiente' AND provider='' AND checkout_url='' AND provider_preference_id=''").bind(id,id,id,'servitec-project:'+id)]))[0] : await update.run();
    if (!result.meta.changes) return error('El registro cambió durante la edición. Vuelve a consultar.', 409);
    const record = await env.DB.prepare(`SELECT * FROM ${table} WHERE id=?`).bind(id).first();
    return json(record);
  }

  if (id && request.method === 'DELETE') {
    if (table === 'payments') {
      const previous = await env.DB.prepare('SELECT provider FROM payments WHERE id=?').bind(id).first();
      if (previous?.provider === 'Mercado Pago') return error('Un pago asociado a Mercado Pago debe conservarse para conciliar sus notificaciones.', 409);
    }
    const result = await env.DB.prepare(`DELETE FROM ${table} WHERE id=?${table === 'payments' ? " AND provider='' AND checkout_url='' AND provider_preference_id=''" : ''}`).bind(id).run();
    return result.meta.changes ? new Response(null, { status: 204 }) : error('Registro no encontrado.', 404);
  }
  return error('Método no permitido.', 405);
}

function chileMonthKey(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit' }).formatToParts(value);
  return `${parts.find(part => part.type === 'year').value}-${parts.find(part => part.type === 'month').value}`;
}
function chileTodayKey(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(value);
  return `${parts.find(part => part.type === 'year').value}-${parts.find(part => part.type === 'month').value}-${parts.find(part => part.type === 'day').value}`;
}

async function incomeReport(env, request) {
  await ensureWorkshopTables(env);
  const month = new URL(request.url).searchParams.get('month') || 'all';
  if (month !== 'all' && !/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month)) return error('El mes seleccionado no es válido.');
  const filter = month === 'all' ? '' : " AND substr(COALESCE(p.paid_at,''),1,7)=?";
  const expFilter = month === 'all' ? '' : " WHERE substr(expense_date,1,7)=?";
  const params = month === 'all' ? [] : [month];
  const bindParams = stmt => (params.length ? stmt.bind(...params) : stmt);
  const [summary, expSummary, rows, expenseRows] = await Promise.all([
    bindParams(env.DB.prepare(`SELECT COALESCE(sum(p.amount),0) AS total, count(*) AS count FROM payments p WHERE p.status='Pagado'${filter}`)).first(),
    bindParams(env.DB.prepare(`SELECT COALESCE(sum(amount),0) AS total, count(*) AS count FROM expenses${expFilter}`)).first(),
    bindParams(env.DB.prepare(`SELECT p.*, clients.name AS client_name, jobs.title AS job_title
      FROM payments p LEFT JOIN clients ON clients.id=p.client_id LEFT JOIN jobs ON jobs.id=p.job_id
      WHERE p.status='Pagado'${filter}
      ORDER BY CASE WHEN p.paid_at='' THEN 1 ELSE 0 END, p.paid_at DESC, p.id DESC`)).all(),
    bindParams(env.DB.prepare(`SELECT * FROM expenses${expFilter} ORDER BY expense_date DESC, id DESC`)).all()
  ]);
  const total = Number(summary.total) || 0;
  const expensesTotal = Number(expSummary.total) || 0;
  return json({
    month,
    total,
    count: Number(summary.count) || 0,
    expensesTotal,
    expensesCount: Number(expSummary.count) || 0,
    netProfit: total - expensesTotal,
    payments: rows.results || [],
    expenses: expenseRows.results || []
  });
}

async function dashboard(env) {
  await ensureWorkshopTables(env);
  const month = chileMonthKey();
  const [clients, openJobs, activeProjects, lowStock, income, expenses, pendingQuotes, pendingPayments, recentJobs] = await Promise.all([
    env.DB.prepare('SELECT count(*) AS n FROM clients').first(),
    env.DB.prepare("SELECT count(*) AS n FROM jobs WHERE status NOT IN ('Completado','Cancelado')").first(),
    env.DB.prepare("SELECT count(*) AS n FROM projects WHERE status='Activo'").first(),
    env.DB.prepare('SELECT count(*) AS n FROM inventory WHERE quantity <= min_quantity').first(),
    env.DB.prepare("SELECT COALESCE(sum(amount),0) AS n FROM payments WHERE status='Pagado' AND substr(COALESCE(paid_at,''),1,7)=?").bind(month).first(),
    env.DB.prepare("SELECT COALESCE(sum(amount),0) AS n FROM expenses WHERE substr(expense_date,1,7)=?").bind(month).first(),
    env.DB.prepare("SELECT count(*) AS n FROM quotes WHERE status IN ('Borrador','Enviada','Aprobada')").first(),
    env.DB.prepare("SELECT COALESCE(sum(amount),0) AS n FROM payments WHERE status='Pendiente'").first(),
    env.DB.prepare('SELECT jobs.*, clients.name AS client_name FROM jobs LEFT JOIN clients ON clients.id=jobs.client_id ORDER BY jobs.id DESC LIMIT 5').all()
  ]);
  const incomeVal = Number(income.n) || 0;
  const expensesVal = Number(expenses.n) || 0;
  return json({
    clients: clients.n,
    openJobs: openJobs.n,
    activeProjects: activeProjects.n,
    lowStock: lowStock.n,
    income: incomeVal,
    expenses: expensesVal,
    netProfit: incomeVal - expensesVal,
    pendingQuotes: pendingQuotes.n,
    pendingPayments: pendingPayments.n,
    recentJobs: recentJobs.results
  });
}

const EXPENSE_CATEGORIES = ['Repuestos', 'Arriendo', 'Servicios', 'Herramientas', 'Traslado', 'Marketing', 'Otro'];
const EXPENSE_METHODS = ['Transferencia', 'Efectivo', 'Tarjeta', 'Otro'];
const QUOTE_TYPES = ['Técnico', 'Programación', 'Instalación', 'Mantención', 'Otro'];
const QUOTE_STATUSES = ['Borrador', 'Enviada', 'Aprobada', 'Rechazada', 'Convertida'];
const MAINT_CATEGORIES = ['Soporte', 'Mantención', 'Respaldo', 'Infraestructura', 'Otro'];
const MAINT_METHODS = ['Transferencia', 'Efectivo', 'Tarjeta', 'Otro'];

function validPeriod(value) {
  return typeof value === 'string' && /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(value);
}
function validIsoDate(value) {
  if (value === '' || value === null || value === undefined) return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const d = new Date(value + 'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
function prevPeriod(period) {
  const [y, m] = period.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}
function endOfMonthDate(period) {
  const [y, m] = period.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${period}-${String(lastDay).padStart(2, '0')}`;
}
const CF_SECRET_ENV_EXCLUDE = /(MERCADOPAGO|APP_SETUP|APP_SESSION|GEMINI|GITHUB|WEBHOOK|PASSWORD|JWT)/i;
function pickEnvValue(env, explicitKeys, regex) {
  if (!env || typeof env !== 'object') return '';
  for (const key of explicitKeys) {
    const val = typeof env[key] === 'string' ? env[key].trim() : '';
    if (val) return val;
  }
  for (const [key, raw] of Object.entries(env)) {
    if (CF_SECRET_ENV_EXCLUDE.test(key)) continue;
    if (regex.test(key) && typeof raw === 'string' && raw.trim()) return raw.trim();
  }
  return '';
}
function listCloudflareEnvKeys(env) {
  if (!env || typeof env !== 'object') return [];
  return Object.keys(env).filter(k =>
    !CF_SECRET_ENV_EXCLUDE.test(k) &&
    typeof env[k] === 'string' &&
    env[k].trim() &&
    /(CF|CLOUDFLARE|CORSSEN)/i.test(k)
  ).sort();
}
function resolveCloudflareEnv(env) {
  return {
    accountId: pickEnvValue(
      env,
      ['CF_ACCOUNT_ID', 'CLOUDFLARE_ACCOUNT_ID', 'CORSSEN_CF_ACCOUNT_ID', 'CORSSEN_ACCOUNT_ID', 'CLOUDFLARE_ACCOUNT', 'CF_ACCOUNT'],
      /^(CF|CLOUDFLARE|CORSSEN)[A-Z0-9_]*ACCOUNT/i
    ),
    apiToken: pickEnvValue(
      env,
      ['CF_API_TOKEN', 'CLOUDFLARE_API_TOKEN', 'CF_TOKEN', 'CLOUDFLARE_TOKEN', 'CF_ANALYTICS_TOKEN', 'CLOUDFLARE_ANALYTICS_TOKEN', 'CORSSEN_CF_TOKEN', 'CORSSEN_CF_API_TOKEN', 'CORSSEN_CLOUDFLARE_TOKEN', 'CORSSEN_API_TOKEN', 'CF_READ_TOKEN'],
      /^(CF|CLOUDFLARE|CORSSEN)[A-Z0-9_]*(TOKEN|API_KEY)/i
    ),
    workerName: pickEnvValue(
      env,
      ['CF_WORKER_NAME', 'CLOUDFLARE_WORKER_NAME', 'CORSSEN_WORKER_NAME', 'CF_SCRIPT_NAME', 'CLOUDFLARE_SCRIPT_NAME', 'CORSSEN_CF_WORKER'],
      /^(CF|CLOUDFLARE|CORSSEN)[A-Z0-9_]*(WORKER|SCRIPT)/i
    ),
    d1Id: pickEnvValue(
      env,
      ['CF_D1_ID', 'CLOUDFLARE_D1_ID', 'CF_DATABASE_ID', 'CLOUDFLARE_DATABASE_ID', 'CORSSEN_D1_ID', 'CORSSEN_CF_D1_ID'],
      /^(CF|CLOUDFLARE|CORSSEN)[A-Z0-9_]*(D1_ID|DATABASE_ID)/i
    ),
  };
}
const SENSITIVE_COLUMN_RE = /(token|secret|password|api_key|auth_key|private_key)/i;
function sanitizeRecordSecrets(row) {
  if (!row || typeof row !== 'object') return row;
  const safe = {};
  for (const [k, v] of Object.entries(row)) {
    if (!SENSITIVE_COLUMN_RE.test(k)) safe[k] = v;
  }
  return safe;
}
function sanitizeContract(row, env) {
  if (!row) return null;
  let hasRowToken = Boolean(typeof row.cf_api_token === 'string' && row.cf_api_token.trim());
  const safe = {};
  for (const [k, v] of Object.entries(row)) {
    if (SENSITIVE_COLUMN_RE.test(k)) {
      if (typeof v === 'string' && v.trim()) hasRowToken = true;
      continue;
    }
    safe[k] = v;
  }
  const envCfg = resolveCloudflareEnv(env);
  const hasRowAccount = Boolean(typeof safe.cf_account_id === 'string' && safe.cf_account_id.trim());
  const cfConfigured = hasRowToken || Boolean(envCfg.apiToken);
  const cfAccountConfigured = hasRowAccount || Boolean(envCfg.accountId);
  return {
    ...safe,
    cf_worker_name: String(safe.cf_worker_name || envCfg.workerName || '').trim(),
    cf_d1_id: String(safe.cf_d1_id || envCfg.d1Id || '').trim(),
    cf_configured: cfConfigured,
    cf_account_configured: cfAccountConfigured,
    cf_from_env: Boolean((!hasRowToken && envCfg.apiToken) || (!hasRowAccount && envCfg.accountId)),
  };
}
function normalizeCfWorkerName(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) {
    try {
      const sub = new URL(raw).hostname.split('.')[0];
      if (sub) return sub;
    } catch {}
  }
  return raw;
}
async function queryCloudflareGraphql(token, query, variables) {
  const resp = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const text = await resp.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
  if (!resp.ok) {
    return { ok: false, error: payload?.errors?.[0]?.message || payload?.messages?.[0]?.message || `Cloudflare respondió con estado ${resp.status}.` };
  }
  if (payload?.errors?.length) {
    return { ok: false, error: payload.errors[0]?.message || 'Cloudflare rechazó la consulta.' };
  }
  const accounts = payload?.data?.viewer?.accounts;
  if (!Array.isArray(accounts) || !accounts.length) {
    return { ok: false, error: 'Cloudflare no encontró la cuenta o el token no tiene acceso a ese Account ID.' };
  }
  return { ok: true, account: accounts[0] };
}

const workshopReadyDbs = new WeakSet();
const WORKSHOP_TABLES = [
  ['maintenance_contracts', `CREATE TABLE IF NOT EXISTS maintenance_contracts (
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
  )`],
  ['maintenance_interventions', `CREATE TABLE IF NOT EXISTS maintenance_interventions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contract_id INTEGER NOT NULL REFERENCES maintenance_contracts(id) ON DELETE CASCADE,
    work_date TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Soporte',
    description TEXT NOT NULL,
    duration_minutes INTEGER NOT NULL DEFAULT 60,
    backups_count INTEGER NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`],
  ['maintenance_charges', `CREATE TABLE IF NOT EXISTS maintenance_charges (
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
  )`],
  ['maintenance_payments', `CREATE TABLE IF NOT EXISTS maintenance_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    charge_id INTEGER NOT NULL REFERENCES maintenance_charges(id) ON DELETE CASCADE,
    contract_id INTEGER NOT NULL REFERENCES maintenance_contracts(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL DEFAULT 0,
    method TEXT NOT NULL DEFAULT 'Transferencia',
    paid_at TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`],
  ['maintenance_metrics', `CREATE TABLE IF NOT EXISTS maintenance_metrics (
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
  )`],
  ['expenses', `CREATE TABLE IF NOT EXISTS expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    description TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Repuestos',
    amount INTEGER NOT NULL DEFAULT 0,
    expense_date TEXT NOT NULL,
    method TEXT NOT NULL DEFAULT 'Transferencia',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`],
  ['job_parts', `CREATE TABLE IF NOT EXISTS job_parts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    inventory_id INTEGER REFERENCES inventory(id) ON DELETE SET NULL,
    part_name TEXT NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 1,
    unit_cost INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`],
  ['job_intake', `CREATE TABLE IF NOT EXISTS job_intake (
    job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
    device_model TEXT NOT NULL DEFAULT '',
    device_serial TEXT NOT NULL DEFAULT '',
    accessories TEXT NOT NULL DEFAULT '',
    checklist_json TEXT NOT NULL DEFAULT '[]',
    warranty_days INTEGER NOT NULL DEFAULT 30,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`],
  ['quotes', `CREATE TABLE IF NOT EXISTS quotes (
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
  )`],
];
const WORKSHOP_COLUMNS = {
  maintenance_contracts: [
    ['client_id', 'INTEGER REFERENCES clients(id) ON DELETE SET NULL'],
    ['company_name', "TEXT NOT NULL DEFAULT ''"],
    ['contact_name', "TEXT NOT NULL DEFAULT ''"],
    ['contact_phone', "TEXT NOT NULL DEFAULT ''"],
    ['contact_email', "TEXT NOT NULL DEFAULT ''"],
    ['plan_name', "TEXT NOT NULL DEFAULT 'Plan Integral'"],
    ['monthly_fee', 'INTEGER NOT NULL DEFAULT 0'],
    ['start_date', "TEXT NOT NULL DEFAULT ''"],
    ['notes', "TEXT NOT NULL DEFAULT ''"],
    ['cf_label', "TEXT NOT NULL DEFAULT ''"],
    ['cf_description', "TEXT NOT NULL DEFAULT ''"],
    ['cf_account_id', "TEXT NOT NULL DEFAULT ''"],
    ['cf_worker_name', "TEXT NOT NULL DEFAULT ''"],
    ['cf_d1_id', "TEXT NOT NULL DEFAULT ''"],
    ['cf_api_token', "TEXT NOT NULL DEFAULT ''"],
    ['created_at', "TEXT NOT NULL DEFAULT ''"],
  ],
  maintenance_interventions: [
    ['contract_id', 'INTEGER NOT NULL DEFAULT 0'],
    ['work_date', "TEXT NOT NULL DEFAULT ''"],
    ['category', "TEXT NOT NULL DEFAULT 'Soporte'"],
    ['description', "TEXT NOT NULL DEFAULT ''"],
    ['duration_minutes', 'INTEGER NOT NULL DEFAULT 60'],
    ['backups_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['notes', "TEXT NOT NULL DEFAULT ''"],
    ['created_at', "TEXT NOT NULL DEFAULT ''"],
  ],
  maintenance_charges: [
    ['contract_id', 'INTEGER NOT NULL DEFAULT 0'],
    ['period', "TEXT NOT NULL DEFAULT ''"],
    ['amount', 'INTEGER NOT NULL DEFAULT 0'],
    ['due_date', "TEXT NOT NULL DEFAULT ''"],
    ['paid_amount', 'INTEGER NOT NULL DEFAULT 0'],
    ['status', "TEXT NOT NULL DEFAULT 'Pendiente'"],
    ['notes', "TEXT NOT NULL DEFAULT ''"],
    ['created_at', "TEXT NOT NULL DEFAULT ''"],
  ],
  maintenance_payments: [
    ['charge_id', 'INTEGER NOT NULL DEFAULT 0'],
    ['contract_id', 'INTEGER NOT NULL DEFAULT 0'],
    ['amount', 'INTEGER NOT NULL DEFAULT 0'],
    ['method', "TEXT NOT NULL DEFAULT 'Transferencia'"],
    ['paid_at', "TEXT NOT NULL DEFAULT ''"],
    ['notes', "TEXT NOT NULL DEFAULT ''"],
    ['created_at', "TEXT NOT NULL DEFAULT ''"],
  ],
  maintenance_metrics: [
    ['contract_id', 'INTEGER NOT NULL DEFAULT 0'],
    ['period', "TEXT NOT NULL DEFAULT ''"],
    ['source', "TEXT NOT NULL DEFAULT 'manual'"],
    ['requests', 'INTEGER NOT NULL DEFAULT 0'],
    ['worker_errors', 'INTEGER NOT NULL DEFAULT 0'],
    ['d1_rows_read', 'INTEGER NOT NULL DEFAULT 0'],
    ['d1_rows_written', 'INTEGER NOT NULL DEFAULT 0'],
    ['d1_read_queries', 'INTEGER NOT NULL DEFAULT 0'],
    ['d1_write_queries', 'INTEGER NOT NULL DEFAULT 0'],
    ['d1_storage_mb', 'REAL NOT NULL DEFAULT 0'],
    ['days_collected', 'INTEGER NOT NULL DEFAULT 0'],
    ['days_expected', 'INTEGER NOT NULL DEFAULT 0'],
    ['last_measured_at', "TEXT NOT NULL DEFAULT ''"],
    ['note', "TEXT NOT NULL DEFAULT ''"],
  ],
  expenses: [
    ['description', "TEXT NOT NULL DEFAULT ''"],
    ['category', "TEXT NOT NULL DEFAULT 'Repuestos'"],
    ['amount', 'INTEGER NOT NULL DEFAULT 0'],
    ['expense_date', "TEXT NOT NULL DEFAULT ''"],
    ['method', "TEXT NOT NULL DEFAULT 'Transferencia'"],
    ['notes', "TEXT NOT NULL DEFAULT ''"],
    ['created_at', "TEXT NOT NULL DEFAULT ''"],
  ],
  job_parts: [
    ['job_id', 'INTEGER NOT NULL DEFAULT 0'],
    ['inventory_id', 'INTEGER REFERENCES inventory(id) ON DELETE SET NULL'],
    ['part_name', "TEXT NOT NULL DEFAULT ''"],
    ['quantity', 'INTEGER NOT NULL DEFAULT 1'],
    ['unit_cost', 'INTEGER NOT NULL DEFAULT 0'],
    ['created_at', "TEXT NOT NULL DEFAULT ''"],
  ],
  job_intake: [
    ['device_model', "TEXT NOT NULL DEFAULT ''"],
    ['device_serial', "TEXT NOT NULL DEFAULT ''"],
    ['accessories', "TEXT NOT NULL DEFAULT ''"],
    ['checklist_json', "TEXT NOT NULL DEFAULT '[]'"],
    ['warranty_days', 'INTEGER NOT NULL DEFAULT 30'],
    ['updated_at', "TEXT NOT NULL DEFAULT ''"],
  ],
  quotes: [
    ['client_id', 'INTEGER REFERENCES clients(id) ON DELETE SET NULL'],
    ['title', "TEXT NOT NULL DEFAULT ''"],
    ['type', "TEXT NOT NULL DEFAULT 'Técnico'"],
    ['description', "TEXT NOT NULL DEFAULT ''"],
    ['amount', 'INTEGER NOT NULL DEFAULT 0'],
    ['valid_until', "TEXT NOT NULL DEFAULT ''"],
    ['status', "TEXT NOT NULL DEFAULT 'Borrador'"],
    ['converted_target', "TEXT NOT NULL DEFAULT ''"],
    ['notes', "TEXT NOT NULL DEFAULT ''"],
    ['created_at', "TEXT NOT NULL DEFAULT ''"],
  ],
};
const SAFE_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const LEGACY_TEXT_COLUMNS = {
  maintenance_contracts: [
    ['company_name', ['client_name', 'company', 'customer_name', 'business_name', 'nombre_empresa', 'empresa', 'cliente', 'name', 'title', 'contract_name', 'label', 'cliente_nombre', 'nombre_cliente', 'empresa_nombre', 'razon_social', 'contrato', 'display_name', 'client', 'customer', 'nombre']],
    ['contact_name', ['contact', 'contact_person', 'person_name', 'responsable', 'contacto', 'encargado', 'client_contact', 'nombre_contacto', 'cliente_contacto', 'contacto_nombre', 'persona_contacto']],
    ['contact_phone', ['phone', 'whatsapp', 'telefono', 'celular', 'tel', 'mobile', 'client_phone', 'telefono_contacto', 'whatsapp_contacto']],
    ['contact_email', ['email', 'correo', 'mail', 'client_email', 'email_contacto', 'correo_contacto']],
    ['plan_name', ['plan', 'service_name', 'service_plan', 'plan_title', 'nombre_plan', 'plan_servicio', 'servicio', 'tipo_plan']],
    ['start_date', ['started_at', 'begin_date', 'fecha_inicio', 'since', 'date_start', 'fecha_contrato', 'inicio', 'created_date']],
    ['notes', ['service_notes', 'description', 'observaciones', 'detalle', 'comment']],
    ['cf_label', ['system_label', 'system_title', 'monitor_label', 'panel_title', 'cf_name', 'cf_title', 'cloudflare_label', 'titulo_sistema', 'system_name']],
    ['cf_description', ['system_description', 'monitor_description', 'cf_subtitle', 'cf_desc', 'cloudflare_description', 'descripcion_sistema']],
    ['cf_account_id', ['cloudflare_account_id', 'account_id', 'cf_account', 'account_tag', 'cf_acct_id', 'cloudflare_account']],
    ['cf_worker_name', ['cloudflare_worker_name', 'worker_name', 'script_name', 'cf_worker', 'cf_script', 'worker_script', 'cloudflare_worker']],
    ['cf_d1_id', ['cloudflare_d1_id', 'd1_id', 'database_id', 'd1_database_id', 'cf_database_id', 'cf_db_id', 'cloudflare_d1']],
    ['cf_api_token', ['cloudflare_api_token', 'cloudflare_token', 'cf_token', 'api_token', 'token', 'analytics_token', 'cf_key', 'cloudflare_key']],
  ],
  maintenance_interventions: [
    ['work_date', ['intervention_date', 'service_date', 'date', 'fecha', 'occurred_at', 'done_at', 'performed_at', 'event_date', 'created_date', 'fecha_trabajo', 'fecha_intervencion', 'performed_on', 'worked_at', 'activity_date', 'log_date', 'fecha_servicio', 'fecha_atencion', 'fecha_registro', 'dia', 'day', 'executed_at', 'completed_at', 'started_at', 'logged_at', 'recorded_at', 'timestamp']],
    ['category', ['type', 'kind', 'categoria', 'tipo', 'clase', 'service_type', 'work_type']],
    ['description', ['title', 'summary', 'detail', 'details', 'work', 'descripcion', 'detalle', 'tarea', 'actividad', 'trabajo', 'resumen', 'asunto', 'concepto', 'detalle_trabajo', 'descripcion_trabajo', 'trabajo_realizado', 'titulo', 'nombre', 'motivo', 'servicio']],
    ['notes', ['internal_notes', 'comment', 'comments', 'observaciones']],
  ],
  maintenance_charges: [
    ['period', ['month', 'billing_period', 'billing_month', 'periodo', 'mes', 'ym', 'billing_ym', 'anio_mes', 'mes_cobro']],
    ['due_date', ['vencimiento', 'fecha_vencimiento', 'due_at', 'limit_date', 'fecha_limite', 'fecha_cobro', 'vence']],
    ['status', ['state', 'estado']],
    ['notes', ['description', 'detalle', 'observaciones']],
  ],
  maintenance_payments: [
    ['method', ['payment_method', 'metodo', 'medio']],
    ['paid_at', ['payment_date', 'date', 'fecha_pago', 'fecha', 'paid_date', 'paid_on']],
    ['notes', ['reference', 'observaciones', 'detalle']],
  ],
  maintenance_metrics: [
    ['period', ['month', 'periodo', 'mes']],
    ['source', ['origin', 'origen', 'provider']],
    ['last_measured_at', ['measured_at', 'updated_at', 'last_sync_at', 'ultima_medicion']],
    ['note', ['notes', 'summary', 'message']],
  ],
};
const LEGACY_INT_COLUMNS = {
  maintenance_contracts: [
    ['monthly_fee', ['fee', 'monthly_amount', 'amount', 'monthly_price', 'price', 'monthly_clp', 'monthly_cost', 'fee_clp', 'retainer', 'mensualidad', 'monto_mensual', 'monto', 'valor', 'tarifa', 'rate', 'cost', 'monthly_rate', 'monthly_value', 'cuota', 'cuota_mensual', 'precio', 'precio_mensual', 'fee_amount', 'plan_fee', 'plan_price', 'valor_mensual', 'valor_plan']],
  ],
  maintenance_interventions: [
    ['contract_id', ['maintenance_contract_id', 'maintenance_id', 'service_id', 'contrato_id']],
    ['duration_minutes', ['minutes', 'duration', 'minutos', 'duracion', 'time_minutes', 'mins', 'duration_min', 'duration_mins', 'tiempo', 'tiempo_minutos', 'duracion_minutos', 'minutos_trabajados', 'duracion_min', 'tiempo_min', 'elapsed_minutes']],
    ['backups_count', ['backups', 'respaldos', 'backup_count', 'backups_done', 'respaldos_realizados', 'cant_respaldos', 'backups_cnt', 'respaldos_cnt', 'total_backups', 'total_respaldos']],
  ],
  maintenance_charges: [
    ['contract_id', ['maintenance_contract_id', 'maintenance_id', 'service_id', 'contrato_id']],
    ['amount', ['total', 'fee', 'monthly_fee', 'charge_amount', 'monto', 'valor', 'charge', 'cobro', 'monto_cobro', 'importe']],
    ['paid_amount', ['amount_paid', 'paid', 'pagado', 'monto_pagado', 'pagado_monto', 'abonado', 'total_paid']],
  ],
  maintenance_payments: [
    ['charge_id', ['billing_id', 'invoice_id', 'cobro_id']],
    ['contract_id', ['maintenance_contract_id', 'maintenance_id', 'service_id', 'contrato_id']],
    ['amount', ['paid_amount', 'monto', 'valor', 'pago', 'monto_pago', 'importe']],
  ],
  maintenance_metrics: [
    ['contract_id', ['maintenance_contract_id', 'maintenance_id', 'service_id', 'contrato_id']],
    ['requests', ['worker_requests', 'total_requests', 'solicitudes']],
    ['worker_errors', ['errors', 'errores']],
    ['d1_rows_read', ['rows_read', 'filas_leidas']],
    ['d1_rows_written', ['rows_written', 'filas_escritas']],
    ['d1_read_queries', ['read_queries', 'consultas_lectura']],
    ['d1_write_queries', ['write_queries', 'consultas_escritura']],
    ['days_collected', ['collected_days', 'dias_recopilados']],
    ['days_expected', ['expected_days', 'dias_esperados']],
  ],
};
const LEGACY_TABLE_ALIASES = {
  maintenance_contracts: ['contracts', 'maintenance_clients', 'service_contracts', 'contratos_mantenimiento'],
  maintenance_interventions: [
    'maintenance_logs', 'maintenance_records', 'maintenance_activities', 'maintenance_tasks',
    'maintenance_jobs', 'maintenance_work', 'maintenance_entries', 'maintenance_events',
    'maintenance_history', 'maintenance_items', 'maintenance_visits', 'maintenance_tickets',
    'maintenance_reports', 'maintenance_sessions', 'maintenance_hours', 'maintenance_support',
    'maintenance_details', 'service_logs', 'service_interventions', 'contract_interventions',
    'contract_logs', 'corssen_interventions', 'support_logs', 'work_logs', 'worklogs',
    'bitacora', 'mantenciones', 'mantencion_intervenciones', 'registro_intervenciones',
    'interventions', 'intervenciones',
  ],
  maintenance_charges: ['maintenance_bills', 'maintenance_invoices', 'maintenance_billing', 'maintenance_cobros', 'charges', 'cobros'],
  maintenance_payments: ['maintenance_receipts', 'maintenance_pagos', 'payments_maintenance'],
  maintenance_metrics: ['cloudflare_metrics', 'cf_metrics', 'system_metrics', 'maintenance_cf_metrics', 'worker_metrics'],
};
const CANONICAL_COPY_SPECS = {
  maintenance_contracts: {
    client_id: { type: 'intNullable' },
    company_name: { type: 'text', fallback: '' },
    contact_name: { type: 'text', fallback: '' },
    contact_phone: { type: 'text', fallback: '' },
    contact_email: { type: 'text', fallback: '' },
    plan_name: { type: 'text', fallback: 'Plan Integral' },
    monthly_fee: { type: 'int', fallback: 0 },
    start_date: { type: 'text', fallback: '' },
    notes: { type: 'text', fallback: '' },
    cf_label: { type: 'text', fallback: '' },
    cf_description: { type: 'text', fallback: '' },
    cf_account_id: { type: 'text', fallback: '' },
    cf_worker_name: { type: 'text', fallback: '' },
    cf_d1_id: { type: 'text', fallback: '' },
    cf_api_token: { type: 'text', fallback: '' },
    created_at: { type: 'text', fallback: '' },
  },
  maintenance_interventions: {
    contract_id: { type: 'int', fallback: 0 },
    work_date: { type: 'text', fallback: '' },
    category: { type: 'text', fallback: 'Soporte' },
    description: { type: 'text', fallback: '' },
    duration_minutes: { type: 'int', fallback: 60 },
    backups_count: { type: 'int', fallback: 0 },
    notes: { type: 'text', fallback: '' },
    created_at: { type: 'text', fallback: '' },
  },
  maintenance_charges: {
    contract_id: { type: 'int', fallback: 0 },
    period: { type: 'text', fallback: '' },
    amount: { type: 'int', fallback: 0 },
    due_date: { type: 'text', fallback: '' },
    paid_amount: { type: 'int', fallback: 0 },
    status: { type: 'text', fallback: 'Pendiente' },
    notes: { type: 'text', fallback: '' },
    created_at: { type: 'text', fallback: '' },
  },
  maintenance_payments: {
    charge_id: { type: 'int', fallback: 0 },
    contract_id: { type: 'int', fallback: 0 },
    amount: { type: 'int', fallback: 0 },
    method: { type: 'text', fallback: 'Transferencia' },
    paid_at: { type: 'text', fallback: '' },
    notes: { type: 'text', fallback: '' },
    created_at: { type: 'text', fallback: '' },
  },
  maintenance_metrics: {
    contract_id: { type: 'int', fallback: 0 },
    period: { type: 'text', fallback: '' },
    source: { type: 'text', fallback: 'manual' },
    requests: { type: 'int', fallback: 0 },
    worker_errors: { type: 'int', fallback: 0 },
    d1_rows_read: { type: 'int', fallback: 0 },
    d1_rows_written: { type: 'int', fallback: 0 },
    d1_read_queries: { type: 'int', fallback: 0 },
    d1_write_queries: { type: 'int', fallback: 0 },
    d1_storage_mb: { type: 'real', fallback: 0 },
    days_collected: { type: 'int', fallback: 0 },
    days_expected: { type: 'int', fallback: 0 },
    last_measured_at: { type: 'text', fallback: '' },
    note: { type: 'text', fallback: '' },
  },
};

async function tableColumns(env, tableName) {
  if (!SAFE_IDENT_RE.test(tableName)) return [];
  const info = await env.DB.prepare(`PRAGMA table_info("${tableName}")`).all();
  return info.results || [];
}

async function migrateLegacyMaintenanceData(env, allTables, addedColsByTable = new Map()) {
  const colCache = new Map();
  const getCols = async tbl => {
    if (!colCache.has(tbl)) {
      const rows = await tableColumns(env, tbl);
      colCache.set(tbl, new Set(rows.map(c => c.name).filter(n => SAFE_IDENT_RE.test(n))));
    }
    return colCache.get(tbl);
  };

  // 0. Copy rows from alternate legacy tables when a canonical table is still empty
  const tableLowerMap = new Map(allTables.filter(t => SAFE_IDENT_RE.test(t)).map(t => [t.toLowerCase(), t]));
  const canonicalSet = new Set(Object.keys(LEGACY_TABLE_ALIASES));
  for (const [targetTable, aliases] of Object.entries(LEGACY_TABLE_ALIASES)) {
    let srcTable = aliases.map(a => tableLowerMap.get(a.toLowerCase())).find(Boolean);
    if (!srcTable && targetTable === 'maintenance_interventions') {
      const dynamicMatch = allTables.find(t =>
        SAFE_IDENT_RE.test(t) &&
        !canonicalSet.has(t.toLowerCase()) &&
        /(interven|bitacora|support_log|work_log|mantencion)/i.test(t)
      );
      if (dynamicMatch) srcTable = dynamicMatch;
    }
    if (!srcTable) continue;
    const [existingCount, srcCount] = await Promise.all([
      env.DB.prepare(`SELECT count(*) AS n FROM "${targetTable}"`).first().catch(() => ({ n: 0 })),
      env.DB.prepare(`SELECT count(*) AS n FROM "${srcTable}"`).first().catch(() => ({ n: 0 })),
    ]);
    if (Number(existingCount?.n) > 0 || !Number(srcCount?.n)) continue;
    const srcCols = await getCols(srcTable);
    const specs = CANONICAL_COPY_SPECS[targetTable];
    const textAliasMap = new Map((LEGACY_TEXT_COLUMNS[targetTable] || []).map(([k, list]) => [k, list]));
    const intAliasMap = new Map((LEGACY_INT_COLUMNS[targetTable] || []).map(([k, list]) => [k, list]));
    const singleContractSub = `(SELECT id FROM maintenance_contracts ORDER BY id ASC LIMIT 1)`;
    const clientContractSub = srcCols.has('client_id')
      ? `(SELECT mc.id FROM maintenance_contracts mc WHERE mc.client_id = "${srcTable}".client_id ORDER BY mc.id ASC LIMIT 1)`
      : null;
    const contractFallbackExpr = clientContractSub ? `COALESCE(${clientContractSub}, ${singleContractSub})` : singleContractSub;
    const contractCandidates = ['contract_id', ...(intAliasMap.get('contract_id') || [])].filter(c => srcCols.has(c));
    const resolvedContractExpr = contractCandidates.length
      ? `COALESCE(${contractCandidates.map(c => `NULLIF(CAST(ROUND(CAST("${c}" AS REAL)) AS INTEGER), 0)`).join(', ')}, ${contractFallbackExpr})`
      : contractFallbackExpr;
    const destCols = [];
    const selectExprs = [];
    if (srcCols.has('id')) {
      destCols.push('"id"');
      selectExprs.push('"id"');
    }
    for (const [col, spec] of Object.entries(specs)) {
      destCols.push(`"${col}"`);
      if (col === 'contract_id') {
        selectExprs.push(resolvedContractExpr);
        continue;
      }
      if (col === 'charge_id' && targetTable === 'maintenance_payments') {
        const paidAtCandidates = ['paid_at', ...(textAliasMap.get('paid_at') || [])].filter(c => srcCols.has(c));
        const paidAtExpr = paidAtCandidates.length
          ? `COALESCE(${paidAtCandidates.map(c => `NULLIF(TRIM(CAST("${c}" AS TEXT)), '')`).join(', ')}, '')`
          : (srcCols.has('created_at') ? `substr(COALESCE(CAST("created_at" AS TEXT), ''), 1, 10)` : `''`);
        const periodCol = ['period', 'month', 'billing_period', 'billing_month', 'periodo', 'mes'].find(c => srcCols.has(c));
        const byPeriodSub = periodCol
          ? `(SELECT ch.id FROM maintenance_charges ch WHERE ch.contract_id = ${resolvedContractExpr} AND ch.period = TRIM(CAST("${periodCol}" AS TEXT)) LIMIT 1)`
          : `(SELECT ch.id FROM maintenance_charges ch WHERE ch.contract_id = ${resolvedContractExpr} AND ch.period = substr(${paidAtExpr}, 1, 7) LIMIT 1)`;
        const latestChargeSub = `(SELECT ch.id FROM maintenance_charges ch WHERE ch.contract_id = ${resolvedContractExpr} ORDER BY ch.id DESC LIMIT 1)`;
        const chargeCandidates = ['charge_id', ...(intAliasMap.get('charge_id') || [])].filter(c => srcCols.has(c));
        const lookupExpr = `COALESCE(${byPeriodSub}, ${latestChargeSub})`;
        selectExprs.push(chargeCandidates.length
          ? `COALESCE(${chargeCandidates.map(c => `NULLIF(CAST(ROUND(CAST("${c}" AS REAL)) AS INTEGER), 0)`).join(', ')}, ${lookupExpr})`
          : lookupExpr);
        continue;
      }
      if (spec.type === 'intNullable') {
        selectExprs.push(srcCols.has(col) ? `"${col}"` : 'NULL');
        continue;
      }
      if (spec.type === 'text') {
        const candidates = [col, ...(textAliasMap.get(col) || [])].filter(c => srcCols.has(c));
        const fallbackLit = `'${String(spec.fallback).replace(/'/g, "''")}'`;
        if (candidates.length) {
          const expr = candidates.map(c => `NULLIF(TRIM(CAST("${c}" AS TEXT)), '')`).join(', ');
          selectExprs.push(`COALESCE(${expr}, ${fallbackLit})`);
        } else if (col === 'work_date' && srcCols.has('created_at')) {
          selectExprs.push(`substr(COALESCE(CAST("created_at" AS TEXT), ''), 1, 10)`);
        } else if (col === 'paid_at' && srcCols.has('created_at')) {
          selectExprs.push(`substr(COALESCE(CAST("created_at" AS TEXT), ''), 1, 10)`);
        } else {
          selectExprs.push(fallbackLit);
        }
        continue;
      }
      if (spec.type === 'real') {
        const mbCol = [col, 'storage_mb', 'database_size_mb', 'db_size_mb'].find(c => srcCols.has(c));
        const bytesCol = ['database_size_bytes', 'd1_size_bytes', 'storage_bytes'].find(c => srcCols.has(c));
        if (mbCol) {
          selectExprs.push(`COALESCE(CAST("${mbCol}" AS REAL), ${spec.fallback})`);
        } else if (bytesCol) {
          selectExprs.push(`ROUND(COALESCE(CAST("${bytesCol}" AS REAL), 0) / 1048576.0, 2)`);
        } else {
          selectExprs.push(String(spec.fallback));
        }
        continue;
      }
      const candidates = [col, ...(intAliasMap.get(col) || [])].filter(c => srcCols.has(c));
      if (candidates.length) {
        const expr = candidates.map(c => `NULLIF(CAST(ROUND(CAST("${c}" AS REAL)) AS INTEGER), 0)`).join(', ');
        selectExprs.push(`COALESCE(${expr}, ${spec.fallback})`);
      } else if (col === 'duration_minutes') {
        const hourCol = ['hours', 'duration_hours', 'horas', 'horas_trabajadas', 'worked_hours', 'horas_trabajo'].find(c => srcCols.has(c));
        selectExprs.push(hourCol ? `CAST(ROUND(COALESCE(CAST("${hourCol}" AS REAL), 0) * 60) AS INTEGER)` : String(spec.fallback));
      } else {
        selectExprs.push(String(spec.fallback));
      }
    }
    const whereClause = Object.hasOwn(specs, 'contract_id') ? ` WHERE (${resolvedContractExpr}) IS NOT NULL` : '';
    try {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO "${targetTable}" (${destCols.join(', ')}) SELECT ${selectExprs.join(', ')} FROM "${srcTable}"${whereClause}`
      ).run();
    } catch (err) {
      console.error(`Alternate table copy failed (${srcTable} -> ${targetTable}):`, err);
    }
  }

  // 1. Backfill canonical columns from legacy column names within existing tables
  for (const [tableName, rules] of Object.entries(LEGACY_TEXT_COLUMNS)) {
    const cols = await getCols(tableName);
    const added = addedColsByTable.get(tableName) || new Set();
    for (const [target, candidates] of rules) {
      if (!cols.has(target)) continue;
      const available = candidates.filter(c => c !== target && cols.has(c));
      if (!available.length) continue;
      const expr = available.map(c => `NULLIF(TRIM(CAST("${c}" AS TEXT)), '')`).join(', ');
      if (added.has(target)) {
        await env.DB.prepare(
          `UPDATE "${tableName}" SET "${target}" = COALESCE(${expr}, "${target}") WHERE COALESCE(${expr}, NULL) IS NOT NULL`
        ).run();
      } else {
        await env.DB.prepare(
          `UPDATE "${tableName}" SET "${target}" = COALESCE(${expr}, '') WHERE TRIM(COALESCE(CAST("${target}" AS TEXT), '')) = ''`
        ).run();
      }
    }
  }
  for (const [tableName, rules] of Object.entries(LEGACY_INT_COLUMNS)) {
    const cols = await getCols(tableName);
    const added = addedColsByTable.get(tableName) || new Set();
    for (const [target, candidates] of rules) {
      if (!cols.has(target)) continue;
      const available = candidates.filter(c => c !== target && cols.has(c));
      if (!available.length) continue;
      const expr = available.map(c => `NULLIF(CAST(ROUND(CAST("${c}" AS REAL)) AS INTEGER), 0)`).join(', ');
      if (added.has(target)) {
        await env.DB.prepare(
          `UPDATE "${tableName}" SET "${target}" = COALESCE(${expr}, "${target}") WHERE COALESCE(${expr}, NULL) IS NOT NULL`
        ).run();
      } else {
        await env.DB.prepare(
          `UPDATE "${tableName}" SET "${target}" = COALESCE(${expr}, 0) WHERE COALESCE(CAST("${target}" AS INTEGER), 0) = 0`
        ).run();
      }
    }
  }

  // Convert legacy hours column to duration_minutes when duration_minutes is 0 or was just added by ALTER TABLE
  const intCols = await getCols('maintenance_interventions');
  const intAdded = addedColsByTable.get('maintenance_interventions') || new Set();
  for (const hourCol of ['hours', 'duration_hours', 'horas', 'horas_trabajadas', 'worked_hours', 'horas_trabajo']) {
    if (intCols.has(hourCol)) {
      const cond = intAdded.has('duration_minutes')
        ? `CAST(COALESCE("${hourCol}", 0) AS REAL) > 0`
        : `COALESCE(duration_minutes, 0) = 0 AND CAST(COALESCE("${hourCol}", 0) AS REAL) > 0`;
      await env.DB.prepare(
        `UPDATE maintenance_interventions SET duration_minutes = CAST(ROUND(CAST("${hourCol}" AS REAL) * 60) AS INTEGER) WHERE ${cond}`
      ).run();
    }
  }

  // Convert legacy storage bytes / KB if present on maintenance_metrics
  const metCols = await getCols('maintenance_metrics');
  for (const bytesCol of ['database_size_bytes', 'd1_size_bytes', 'storage_bytes']) {
    if (metCols.has(bytesCol)) {
      await env.DB.prepare(
        `UPDATE maintenance_metrics SET d1_storage_mb = ROUND(CAST("${bytesCol}" AS REAL) / 1048576.0, 2) WHERE COALESCE(d1_storage_mb, 0) = 0 AND CAST(COALESCE("${bytesCol}", 0) AS REAL) > 0`
      ).run();
    }
  }
  for (const mbCol of ['storage_mb', 'database_size_mb', 'db_size_mb']) {
    if (metCols.has(mbCol)) {
      await env.DB.prepare(
        `UPDATE maintenance_metrics SET d1_storage_mb = CAST("${mbCol}" AS REAL) WHERE COALESCE(d1_storage_mb, 0) = 0 AND CAST(COALESCE("${mbCol}", 0) AS REAL) > 0`
      ).run();
    }
  }

  // Backfill company_name from linked client when still blank
  await env.DB.prepare(
    `UPDATE maintenance_contracts SET company_name = COALESCE((SELECT name FROM clients WHERE clients.id = maintenance_contracts.client_id), '') WHERE TRIM(COALESCE(company_name, '')) = '' AND client_id IS NOT NULL`
  ).run();

  // Recover contract_id via client_id or single-contract fallback when legacy rows lack or have orphaned contract_id
  const contractCountRow = await env.DB.prepare('SELECT count(*) AS n, min(id) AS single_id FROM maintenance_contracts').first();
  const singleContractId = Number(contractCountRow?.n) === 1 ? Number(contractCountRow.single_id) : null;
  for (const childTable of ['maintenance_interventions', 'maintenance_charges', 'maintenance_payments', 'maintenance_metrics']) {
    const childCols = await getCols(childTable);
    if (childCols.has('client_id')) {
      await env.DB.prepare(
        `UPDATE "${childTable}" SET contract_id = COALESCE((SELECT mc.id FROM maintenance_contracts mc WHERE mc.client_id = "${childTable}".client_id ORDER BY mc.id ASC LIMIT 1), 0) WHERE COALESCE(contract_id, 0) = 0 AND client_id IS NOT NULL`
      ).run();
    }
    if (singleContractId) {
      await env.DB.prepare(
        `UPDATE "${childTable}" SET contract_id = ? WHERE COALESCE(contract_id, 0) = 0 OR contract_id NOT IN (SELECT id FROM maintenance_contracts)`
      ).bind(singleContractId).run();
    }
  }

  // Normalize non-ISO date strings (YYYY/MM/DD, DD/MM/YYYY, DD-MM-YYYY) -> YYYY-MM-DD
  await Promise.all([
    ['maintenance_interventions', 'work_date'],
    ['maintenance_charges', 'due_date'],
    ['maintenance_payments', 'paid_at'],
    ['maintenance_contracts', 'start_date'],
  ].flatMap(([tbl, col]) => [
    env.DB.prepare(
      `UPDATE "${tbl}" SET "${col}" = replace(substr(TRIM("${col}"), 1, 10), '/', '-') WHERE TRIM(COALESCE("${col}", '')) GLOB '[0-9][0-9][0-9][0-9]/[0-9][0-9]/[0-9][0-9]*'`
    ).run(),
    env.DB.prepare(
      `UPDATE "${tbl}" SET "${col}" = substr(TRIM("${col}"), 7, 4) || '-' || substr(TRIM("${col}"), 4, 2) || '-' || substr(TRIM("${col}"), 1, 2) WHERE TRIM(COALESCE("${col}", '')) GLOB '[0-9][0-9][-./][0-9][0-9][-./][0-9][0-9][0-9][0-9]*'`
    ).run(),
  ]));

  // Fallback date/period derivations when canonical date/period columns are still empty
  await Promise.all([
    env.DB.prepare(
      `UPDATE maintenance_interventions SET work_date = substr(created_at, 1, 10) WHERE TRIM(COALESCE(work_date, '')) = '' AND length(COALESCE(created_at, '')) >= 10 AND substr(created_at, 1, 4) GLOB '[0-9][0-9][0-9][0-9]'`
    ).run(),
    env.DB.prepare(
      `UPDATE maintenance_charges SET period = substr(due_date, 1, 7) WHERE TRIM(COALESCE(period, '')) = '' AND length(COALESCE(due_date, '')) >= 7 AND substr(due_date, 1, 4) GLOB '[0-9][0-9][0-9][0-9]'`
    ).run(),
    env.DB.prepare(
      `UPDATE maintenance_payments SET paid_at = substr(created_at, 1, 10) WHERE TRIM(COALESCE(paid_at, '')) = '' AND length(COALESCE(created_at, '')) >= 10 AND substr(created_at, 1, 4) GLOB '[0-9][0-9][0-9][0-9]'`
    ).run(),
    env.DB.prepare(
      `UPDATE maintenance_charges SET status = CASE WHEN paid_amount >= amount AND amount > 0 THEN 'Pagado' WHEN paid_amount > 0 THEN 'Parcial' ELSE status END WHERE status IN ('', 'Pendiente') AND paid_amount > 0`
    ).run(),
  ]);

  // Ensure maintenance_metrics has unique index if legacy table lacked UNIQUE(contract_id, period)
  try {
    await env.DB.prepare(
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_maintenance_metrics_contract_period ON maintenance_metrics(contract_id, period)'
    ).run();
  } catch {}

  // Recover charge_id on maintenance_payments when 0
  const payCols = await getCols('maintenance_payments');
  if (payCols.has('period')) {
    await env.DB.prepare(
      `UPDATE maintenance_payments SET charge_id = COALESCE((SELECT ch.id FROM maintenance_charges ch WHERE ch.contract_id = maintenance_payments.contract_id AND ch.period = maintenance_payments.period LIMIT 1), 0) WHERE COALESCE(charge_id, 0) = 0`
    ).run();
  }
  await env.DB.prepare(
    `UPDATE maintenance_payments SET charge_id = COALESCE((SELECT ch.id FROM maintenance_charges ch WHERE ch.contract_id = maintenance_payments.contract_id AND ch.period = substr(maintenance_payments.paid_at, 1, 7) LIMIT 1), 0) WHERE COALESCE(charge_id, 0) = 0 AND length(COALESCE(paid_at, '')) >= 7`
  ).run();

  // 2. Recover Cloudflare config/tokens from legacy auxiliary tables if present
  const configTables = allTables.filter(t =>
    t !== 'maintenance_contracts' &&
    SAFE_IDENT_RE.test(t) &&
    /^(cloudflare|cf|maintenance|corssen).*(config|setting|token|source|integration|account)|^(app_)?(settings|config)$/i.test(t)
  );
  for (const cfgTable of configTables) {
    try {
      const cfgCols = await getCols(cfgTable);
      // Case A: key-value table (e.g. key/name + value)
      const keyCol = ['key', 'name', 'setting_key', 'config_key'].find(k => cfgCols.has(k));
      const valCol = ['value', 'val', 'setting_value', 'config_value'].find(k => cfgCols.has(k));
      if (keyCol && valCol) {
        const kvRows = (await env.DB.prepare(`SELECT "${keyCol}" AS k, "${valCol}" AS v FROM "${cfgTable}"`).all()).results || [];
        const kv = {};
        for (const r of kvRows) {
          const k = String(r.k || '').trim().toLowerCase();
          const v = String(r.v || '').trim();
          if (k && v) kv[k] = v;
        }
        const kvAccount = kv.cf_account_id || kv.cloudflare_account_id || kv.account_id || '';
        const kvToken = kv.cf_api_token || kv.cloudflare_api_token || kv.cf_token || kv.cloudflare_token || kv.api_token || '';
        const kvWorker = kv.cf_worker_name || kv.cloudflare_worker_name || kv.worker_name || '';
        const kvD1 = kv.cf_d1_id || kv.cloudflare_d1_id || kv.d1_id || kv.database_id || '';
        const kvLabel = kv.cf_label || kv.cloudflare_label || '';
        if (kvAccount || kvToken || kvWorker || kvD1 || kvLabel) {
          await env.DB.prepare(`UPDATE maintenance_contracts SET
            cf_account_id = CASE WHEN TRIM(cf_account_id)='' AND ?<>'' THEN ? ELSE cf_account_id END,
            cf_api_token = CASE WHEN TRIM(cf_api_token)='' AND ?<>'' THEN ? ELSE cf_api_token END,
            cf_worker_name = CASE WHEN TRIM(cf_worker_name)='' AND ?<>'' THEN ? ELSE cf_worker_name END,
            cf_d1_id = CASE WHEN TRIM(cf_d1_id)='' AND ?<>'' THEN ? ELSE cf_d1_id END,
            cf_label = CASE WHEN TRIM(cf_label)='' AND ?<>'' THEN ? ELSE cf_label END`)
            .bind(kvAccount, kvAccount, kvToken, kvToken, kvWorker, kvWorker, kvD1, kvD1, kvLabel, kvLabel).run();
        }
      }
      // Case B: columnar table with cf_* / account_id / api_token columns
      const srcAcct = ['cf_account_id', 'cloudflare_account_id', 'account_id', 'cf_account'].find(k => cfgCols.has(k));
      const srcTok = ['cf_api_token', 'cloudflare_api_token', 'cf_token', 'cloudflare_token', 'api_token', 'token'].find(k => cfgCols.has(k));
      if (srcAcct || srcTok) {
        const srcWorker = ['cf_worker_name', 'cloudflare_worker_name', 'worker_name', 'script_name'].find(k => cfgCols.has(k));
        const srcD1 = ['cf_d1_id', 'cloudflare_d1_id', 'd1_id', 'database_id'].find(k => cfgCols.has(k));
        const srcFk = ['contract_id', 'maintenance_contract_id', 'maintenance_id'].find(k => cfgCols.has(k));
        const row = await env.DB.prepare(`SELECT * FROM "${cfgTable}" ORDER BY id DESC LIMIT 1`).first().catch(() => null);
        if (row) {
          const targetId = srcFk && Number(row[srcFk]) > 0 ? Number(row[srcFk]) : singleContractId;
          if (targetId) {
            const a = srcAcct ? String(row[srcAcct] || '').trim() : '';
            const t = srcTok ? String(row[srcTok] || '').trim() : '';
            const w = srcWorker ? String(row[srcWorker] || '').trim() : '';
            const d = srcD1 ? String(row[srcD1] || '').trim() : '';
            await env.DB.prepare(`UPDATE maintenance_contracts SET
              cf_account_id = CASE WHEN TRIM(cf_account_id)='' AND ?<>'' THEN ? ELSE cf_account_id END,
              cf_api_token = CASE WHEN TRIM(cf_api_token)='' AND ?<>'' THEN ? ELSE cf_api_token END,
              cf_worker_name = CASE WHEN TRIM(cf_worker_name)='' AND ?<>'' THEN ? ELSE cf_worker_name END,
              cf_d1_id = CASE WHEN TRIM(cf_d1_id)='' AND ?<>'' THEN ? ELSE cf_d1_id END
              WHERE id=?`).bind(a, a, t, t, w, w, d, d, targetId).run();
          }
        }
      }
    } catch (err) {
      console.error(`Config recovery failed for ${cfgTable}:`, err);
    }
  }
}

async function collectMaintenanceSchemaDiagnostics(env) {
  const tablesRes = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name"
  ).all();
  const tables = [];
  for (const row of (tablesRes.results || [])) {
    if (!SAFE_IDENT_RE.test(row.name)) continue;
    const [cols, countRow] = await Promise.all([
      tableColumns(env, row.name),
      env.DB.prepare(`SELECT count(*) AS n FROM "${row.name}"`).first().catch(() => ({ n: null })),
    ]);
    tables.push({
      name: row.name,
      rows: countRow?.n ?? null,
      columns: cols.map(c => ({ name: c.name, type: c.type })),
    });
  }
  return {
    tables,
    env_cf_keys: listCloudflareEnvKeys(env),
  };
}

async function ensureWorkshopTables(env) {
  if (workshopReadyDbs.has(env.DB)) return;
  let allTables = [];
  try {
    const res = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'"
    ).all();
    allTables = (res.results || []).map(row => row.name);
  } catch {
    allTables = [];
  }
  const existing = new Set(allTables);
  const addedColsByTable = new Map();
  const missingTables = WORKSHOP_TABLES.filter(([tableName]) => !existing.has(tableName));
  if (missingTables.length) {
    await Promise.all(missingTables.map(([, ddl]) => env.DB.prepare(ddl).run()));
  }
  const existingCheckTables = WORKSHOP_TABLES
    .map(([tableName]) => tableName)
    .filter(tableName => existing.has(tableName) && WORKSHOP_COLUMNS[tableName]);
  if (existingCheckTables.length) {
    const colLists = await Promise.all(existingCheckTables.map(t => tableColumns(env, t).catch(() => null)));
    await Promise.all(existingCheckTables.map(async (tableName, idx) => {
      const info = colLists[idx];
      if (!info) return;
      try {
        const cols = new Set(info.map(col => col.name));
        const added = new Set();
        for (const [colName, colDef] of WORKSHOP_COLUMNS[tableName]) {
          if (!cols.has(colName)) {
            await env.DB.prepare(`ALTER TABLE "${tableName}" ADD COLUMN ${colName} ${colDef}`).run();
            added.add(colName);
          }
        }
        addedColsByTable.set(tableName, added);
      } catch (err) {
        console.error(`Column check failed for ${tableName}:`, err);
      }
    }));
  }
  try {
    await migrateLegacyMaintenanceData(env, allTables, addedColsByTable);
  } catch (err) {
    console.error('Legacy maintenance data migration failed:', err);
  }
  workshopReadyDbs.add(env.DB);
}

async function parseJsonBody(request) {
  try { return await request.json(); } catch { return null; }
}

async function upsertMaintenanceMetric(env, payload) {
  const colsInfo = await tableColumns(env, 'maintenance_metrics');
  const monthPkOnly = colsInfo.some(c => c.name === 'month' && c.pk) && !colsInfo.some(c => c.name === 'contract_id' && c.pk);
  let existing = await env.DB.prepare('SELECT d1_storage_mb FROM maintenance_metrics WHERE contract_id=? AND period=? LIMIT 1')
    .bind(payload.contract_id, payload.period).first();
  let matchByMonthOnly = false;
  if (!existing && monthPkOnly) {
    existing = await env.DB.prepare('SELECT d1_storage_mb FROM maintenance_metrics WHERE month=? LIMIT 1')
      .bind(payload.period).first();
    if (existing) matchByMonthOnly = true;
  }
  const storageMb = payload.source === 'cloudflare' && !(payload.d1_storage_mb > 0) && existing
    ? Number(existing.d1_storage_mb || 0)
    : payload.d1_storage_mb;
  if (existing) {
    if (matchByMonthOnly) {
      await env.DB.prepare(`UPDATE maintenance_metrics SET
        contract_id=?, period=?, source=?, requests=?, worker_errors=?, d1_rows_read=?, d1_rows_written=?,
        d1_read_queries=?, d1_write_queries=?, d1_storage_mb=?, days_collected=?,
        days_expected=?, last_measured_at=?, note=? WHERE month=?`)
        .bind(
          payload.contract_id, payload.period, payload.source, payload.requests, payload.worker_errors,
          payload.d1_rows_read, payload.d1_rows_written, payload.d1_read_queries, payload.d1_write_queries,
          storageMb, payload.days_collected, payload.days_expected, payload.last_measured_at, payload.note,
          payload.period
        ).run();
    } else {
      await env.DB.prepare(`UPDATE maintenance_metrics SET
        source=?, requests=?, worker_errors=?, d1_rows_read=?, d1_rows_written=?,
        d1_read_queries=?, d1_write_queries=?, d1_storage_mb=?, days_collected=?,
        days_expected=?, last_measured_at=?, note=? WHERE contract_id=? AND period=?`)
        .bind(
          payload.source, payload.requests, payload.worker_errors, payload.d1_rows_read, payload.d1_rows_written,
          payload.d1_read_queries, payload.d1_write_queries, storageMb, payload.days_collected,
          payload.days_expected, payload.last_measured_at, payload.note, payload.contract_id, payload.period
        ).run();
    }
  } else {
    const insertCols = [
      'contract_id', 'period', 'source', 'requests', 'worker_errors', 'd1_rows_read', 'd1_rows_written',
      'd1_read_queries', 'd1_write_queries', 'd1_storage_mb', 'days_collected', 'days_expected', 'last_measured_at', 'note',
    ];
    const insertVals = [
      payload.contract_id, payload.period, payload.source, payload.requests, payload.worker_errors, payload.d1_rows_read,
      payload.d1_rows_written, payload.d1_read_queries, payload.d1_write_queries, storageMb, payload.days_collected,
      payload.days_expected, payload.last_measured_at, payload.note,
    ];
    const existingSet = new Set(insertCols);
    for (const col of colsInfo) {
      if (!SAFE_IDENT_RE.test(col.name) || existingSet.has(col.name)) continue;
      if (col.pk && col.name === 'id' && /INT/i.test(String(col.type || ''))) continue;
      const isMonthAlias = /^(month|billing_month|periodo|mes)$/i.test(col.name);
      if ((col.notnull && col.dflt_value === null) || col.pk || isMonthAlias) {
        insertCols.push(col.name);
        if (isMonthAlias) {
          insertVals.push(payload.period);
        } else if (/^(worker_requests|total_requests|solicitudes)$/i.test(col.name)) {
          insertVals.push(payload.requests);
        } else if (/^(errors|errores)$/i.test(col.name)) {
          insertVals.push(payload.worker_errors);
        } else if (/INT|REAL|NUM/i.test(String(col.type || ''))) {
          insertVals.push(0);
        } else {
          insertVals.push('');
        }
      }
    }
    const quotedCols = insertCols.map(c => `"${c}"`).join(',');
    const placeholders = insertCols.map(() => '?').join(',');
    await env.DB.prepare(`INSERT INTO maintenance_metrics (${quotedCols}) VALUES (${placeholders})`).bind(...insertVals).run();
  }
  return env.DB.prepare('SELECT * FROM maintenance_metrics WHERE contract_id=? AND period=? LIMIT 1')
    .bind(payload.contract_id, payload.period).first();
}

async function handleMaintenance(request, env, url) {
  await ensureWorkshopTables(env);
  const path = url.pathname;
  if (path === '/api/maintenance/schema' && request.method === 'GET') {
    return json(await collectMaintenanceSchemaDiagnostics(env));
  }
  if (path === '/api/maintenance' && request.method === 'GET') {
    const rawContracts = (await env.DB.prepare(`SELECT mc.*, c.name AS linked_client_name FROM maintenance_contracts mc LEFT JOIN clients c ON c.id = mc.client_id ORDER BY mc.company_name COLLATE NOCASE ASC, mc.id ASC`).all()).results || [];
    const contracts = rawContracts.map(row => sanitizeContract(row, env));
    const requestedId = Number(url.searchParams.get('contractId'));
    const active = (Number.isSafeInteger(requestedId) && contracts.find(c => c.id === requestedId)) || contracts[0] || null;
    const reqPeriod = url.searchParams.get('period');
    const period = validPeriod(reqPeriod) ? reqPeriod : chileMonthKey();
    if (!active) {
      return json({ contracts: [], activeContract: null, period, previousPeriod: prevPeriod(period), summary: null, interventions: [], categories: {}, charges: [], payments: [], metric: null, periods: [period] });
    }
    const previous = prevPeriod(period);
    const [interventionsRes, prevStats, chargesRes, paymentsRes, metric, distinctPeriodsRes] = await Promise.all([
      env.DB.prepare(`SELECT * FROM maintenance_interventions WHERE contract_id=? AND substr(work_date,1,7)=? ORDER BY work_date DESC, id DESC`).bind(active.id, period).all(),
      env.DB.prepare(`SELECT count(*) AS count, COALESCE(sum(duration_minutes),0) AS minutes, COALESCE(sum(backups_count),0) AS backups FROM maintenance_interventions WHERE contract_id=? AND substr(work_date,1,7)=?`).bind(active.id, previous).first(),
      env.DB.prepare(`SELECT * FROM maintenance_charges WHERE contract_id=? ORDER BY period DESC, id DESC`).bind(active.id).all(),
      env.DB.prepare(`SELECT mp.*, mc.period FROM maintenance_payments mp LEFT JOIN maintenance_charges mc ON mc.id = mp.charge_id WHERE mp.contract_id=? ORDER BY mp.paid_at DESC, mp.id DESC`).bind(active.id).all(),
      env.DB.prepare(`SELECT * FROM maintenance_metrics WHERE contract_id=? AND period=?`).bind(active.id, period).first(),
      env.DB.prepare(`SELECT DISTINCT substr(work_date,1,7) AS p FROM maintenance_interventions WHERE contract_id=?`).bind(active.id).all(),
    ]);
    const interventions = interventionsRes.results || [];
    const charges = chargesRes.results || [];
    const payments = paymentsRes.results || [];
    const curMinutes = interventions.reduce((sum, item) => sum + (Number(item.duration_minutes) || 0), 0);
    const curBackups = interventions.reduce((sum, item) => sum + (Number(item.backups_count) || 0), 0);
    const categories = {};
    for (const item of interventions) categories[item.category] = (categories[item.category] || 0) + 1;
    const periodCharge = charges.find(c => c.period === period) || null;
    const periodSet = new Set([chileMonthKey(), period, previous]);
    for (const r of (distinctPeriodsRes.results || [])) if (validPeriod(r.p)) periodSet.add(r.p);
    for (const ch of charges) if (validPeriod(ch.period)) periodSet.add(ch.period);
    const periods = [...periodSet].sort().reverse();
    return json({
      contracts,
      activeContract: active,
      period,
      previousPeriod: previous,
      periods,
      summary: {
        interventionsCount: interventions.length,
        interventionsDelta: interventions.length - (Number(prevStats?.count) || 0),
        minutesTotal: curMinutes,
        minutesDelta: curMinutes - (Number(prevStats?.minutes) || 0),
        backupsCount: curBackups,
        backupsDelta: curBackups - (Number(prevStats?.backups) || 0),
        chargeAmount: periodCharge ? periodCharge.amount : active.monthly_fee,
        chargeStatus: periodCharge ? periodCharge.status : 'Sin emitir',
        periodCharge,
      },
      interventions,
      categories,
      charges,
      payments,
      metric: metric || null,
    });
  }

  if (path === '/api/maintenance/contracts' && request.method === 'POST') {
    const b = await parseJsonBody(request);
    if (!b || typeof b !== 'object' || Array.isArray(b)) return error('El cuerpo debe ser JSON válido.');
    const company_name = typeof b.company_name === 'string' ? b.company_name.trim() : '';
    if (!company_name || company_name.length > 200) return error('El nombre de la empresa o cliente es obligatorio.');
    const monthly_fee = Number(b.monthly_fee ?? 0);
    if (!Number.isSafeInteger(monthly_fee) || monthly_fee < 0) return error('La mensualidad debe ser un entero positivo en CLP.');
    const start_date = typeof b.start_date === 'string' ? b.start_date.trim() : '';
    if (!validIsoDate(start_date)) return error('La fecha de inicio no es válida.');
    const client_id = b.client_id === null || b.client_id === '' || b.client_id === undefined ? null : Number(b.client_id);
    if (client_id !== null && (!Number.isSafeInteger(client_id) || client_id < 1 || !await env.DB.prepare('SELECT id FROM clients WHERE id=?').bind(client_id).first())) {
      return error('El cliente asociado no existe.');
    }
    const contact_email = typeof b.contact_email === 'string' ? b.contact_email.trim() : '';
    if (contact_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact_email)) return error('El correo de contacto no es válido.');
    const result = await env.DB.prepare(`INSERT INTO maintenance_contracts (client_id,company_name,contact_name,contact_phone,contact_email,plan_name,monthly_fee,start_date,notes,cf_label,cf_description,cf_account_id,cf_worker_name,cf_d1_id,cf_api_token)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      client_id,
      company_name,
      String(b.contact_name || '').trim().slice(0, 120),
      String(b.contact_phone || '').trim().slice(0, 40),
      contact_email.slice(0, 254),
      String(b.plan_name || 'Plan Integral').trim().slice(0, 120) || 'Plan Integral',
      monthly_fee,
      start_date,
      String(b.notes || '').slice(0, 2000),
      String(b.cf_label || '').trim().slice(0, 120),
      String(b.cf_description || '').trim().slice(0, 300),
      String(b.cf_account_id || '').trim().slice(0, 120),
      String(b.cf_worker_name || '').trim().slice(0, 120),
      String(b.cf_d1_id || '').trim().slice(0, 120),
      String(b.cf_api_token || '').trim().slice(0, 300)
    ).run();
    return json(sanitizeContract(await env.DB.prepare('SELECT * FROM maintenance_contracts WHERE id=?').bind(result.meta.last_row_id).first(), env), 201);
  }

  const contractMatch = path.match(/^\/api\/maintenance\/contracts\/(\d+)$/);
  if (contractMatch && request.method === 'PUT') {
    const id = Number(contractMatch[1]);
    const prev = await env.DB.prepare('SELECT * FROM maintenance_contracts WHERE id=?').bind(id).first();
    if (!prev) return error('Contrato no encontrado.', 404);
    const b = await parseJsonBody(request);
    if (!b || typeof b !== 'object' || Array.isArray(b)) return error('El cuerpo debe ser JSON válido.');
    const company_name = Object.hasOwn(b, 'company_name') ? String(b.company_name || '').trim() : prev.company_name;
    if (!company_name || company_name.length > 200) return error('El nombre de la empresa o cliente es obligatorio.');
    const monthly_fee = Object.hasOwn(b, 'monthly_fee') ? Number(b.monthly_fee) : prev.monthly_fee;
    if (!Number.isSafeInteger(monthly_fee) || monthly_fee < 0) return error('La mensualidad debe ser un entero positivo en CLP.');
    const start_date = Object.hasOwn(b, 'start_date') ? String(b.start_date || '').trim() : prev.start_date;
    if (!validIsoDate(start_date)) return error('La fecha de inicio no es válida.');
    const contact_email = Object.hasOwn(b, 'contact_email') ? String(b.contact_email || '').trim() : prev.contact_email;
    if (contact_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact_email)) return error('El correo de contacto no es válido.');
    const cf_api_token = Object.hasOwn(b, 'cf_api_token')
      ? (String(b.cf_api_token || '').trim() || (b.clear_cf_token ? '' : prev.cf_api_token))
      : prev.cf_api_token;
    await env.DB.prepare(`UPDATE maintenance_contracts SET company_name=?,contact_name=?,contact_phone=?,contact_email=?,plan_name=?,monthly_fee=?,start_date=?,notes=?,cf_label=?,cf_description=?,cf_account_id=?,cf_worker_name=?,cf_d1_id=?,cf_api_token=? WHERE id=?`).bind(
      company_name,
      Object.hasOwn(b, 'contact_name') ? String(b.contact_name || '').trim().slice(0, 120) : prev.contact_name,
      Object.hasOwn(b, 'contact_phone') ? String(b.contact_phone || '').trim().slice(0, 40) : prev.contact_phone,
      contact_email.slice(0, 254),
      Object.hasOwn(b, 'plan_name') ? (String(b.plan_name || '').trim().slice(0, 120) || 'Plan Integral') : prev.plan_name,
      monthly_fee,
      start_date,
      Object.hasOwn(b, 'notes') ? String(b.notes || '').slice(0, 2000) : prev.notes,
      Object.hasOwn(b, 'cf_label') ? String(b.cf_label || '').trim().slice(0, 120) : prev.cf_label,
      Object.hasOwn(b, 'cf_description') ? String(b.cf_description || '').trim().slice(0, 300) : prev.cf_description,
      Object.hasOwn(b, 'cf_account_id') ? String(b.cf_account_id || '').trim().slice(0, 120) : prev.cf_account_id,
      Object.hasOwn(b, 'cf_worker_name') ? String(b.cf_worker_name || '').trim().slice(0, 120) : prev.cf_worker_name,
      Object.hasOwn(b, 'cf_d1_id') ? String(b.cf_d1_id || '').trim().slice(0, 120) : prev.cf_d1_id,
      cf_api_token.slice(0, 300),
      id
    ).run();
    return json(sanitizeContract(await env.DB.prepare('SELECT * FROM maintenance_contracts WHERE id=?').bind(id).first(), env));
  }
  if (contractMatch && request.method === 'DELETE') {
    const r = await env.DB.prepare('DELETE FROM maintenance_contracts WHERE id=?').bind(Number(contractMatch[1])).run();
    return r.meta.changes ? new Response(null, { status: 204 }) : error('Contrato no encontrado.', 404);
  }

  if (path === '/api/maintenance/interventions' && request.method === 'POST') {
    const b = await parseJsonBody(request);
    if (!b || typeof b !== 'object' || Array.isArray(b)) return error('El cuerpo debe ser JSON válido.');
    const contract_id = Number(b.contract_id);
    if (!Number.isSafeInteger(contract_id) || !await env.DB.prepare('SELECT id FROM maintenance_contracts WHERE id=?').bind(contract_id).first()) {
      return error('Selecciona un contrato válido.');
    }
    const work_date = String(b.work_date || '').trim();
    if (!work_date || !validIsoDate(work_date)) return error('La fecha de intervención no es válida.');
    const category = String(b.category || 'Soporte').trim();
    if (!MAINT_CATEGORIES.includes(category)) return error('La categoría no es válida.');
    const description = String(b.description || '').trim();
    if (!description || description.length > 500) return error('Describe brevemente la intervención.');
    const duration_minutes = Number(b.duration_minutes ?? 60);
    if (!Number.isSafeInteger(duration_minutes) || duration_minutes < 0 || duration_minutes > 100000) {
      return error('La duración debe ser un entero positivo en minutos.');
    }
    const backups_count = Number(b.backups_count ?? (category === 'Respaldo' ? 1 : 0));
    if (!Number.isSafeInteger(backups_count) || backups_count < 0 || backups_count > 1000) {
      return error('Cantidad de respaldos no válida.');
    }
    const r = await env.DB.prepare('INSERT INTO maintenance_interventions (contract_id,work_date,category,description,duration_minutes,backups_count,notes) VALUES (?,?,?,?,?,?,?)')
      .bind(contract_id, work_date, category, description, duration_minutes, backups_count, String(b.notes || '').slice(0, 2000)).run();
    return json(await env.DB.prepare('SELECT * FROM maintenance_interventions WHERE id=?').bind(r.meta.last_row_id).first(), 201);
  }

  const intMatch = path.match(/^\/api\/maintenance\/interventions\/(\d+)$/);
  if (intMatch && request.method === 'PUT') {
    const id = Number(intMatch[1]);
    const prev = await env.DB.prepare('SELECT * FROM maintenance_interventions WHERE id=?').bind(id).first();
    if (!prev) return error('Intervención no encontrada.', 404);
    const b = await parseJsonBody(request);
    if (!b || typeof b !== 'object' || Array.isArray(b)) return error('El cuerpo debe ser JSON válido.');
    const work_date = Object.hasOwn(b, 'work_date') ? String(b.work_date || '').trim() : prev.work_date;
    if (!work_date || !validIsoDate(work_date)) return error('La fecha de intervención no es válida.');
    const category = Object.hasOwn(b, 'category') ? String(b.category || '').trim() : prev.category;
    if (!MAINT_CATEGORIES.includes(category)) return error('La categoría no es válida.');
    const description = Object.hasOwn(b, 'description') ? String(b.description || '').trim() : prev.description;
    if (!description || description.length > 500) return error('La descripción es obligatoria.');
    const duration_minutes = Object.hasOwn(b, 'duration_minutes') ? Number(b.duration_minutes) : prev.duration_minutes;
    if (!Number.isSafeInteger(duration_minutes) || duration_minutes < 0 || duration_minutes > 100000) return error('Duración no válida.');
    const backups_count = Object.hasOwn(b, 'backups_count') ? Number(b.backups_count) : prev.backups_count;
    if (!Number.isSafeInteger(backups_count) || backups_count < 0 || backups_count > 1000) return error('Respaldos no válidos.');
    await env.DB.prepare('UPDATE maintenance_interventions SET work_date=?,category=?,description=?,duration_minutes=?,backups_count=?,notes=? WHERE id=?')
      .bind(work_date, category, description, duration_minutes, backups_count, Object.hasOwn(b, 'notes') ? String(b.notes || '').slice(0, 2000) : prev.notes, id).run();
    return json(await env.DB.prepare('SELECT * FROM maintenance_interventions WHERE id=?').bind(id).first());
  }
  if (intMatch && request.method === 'DELETE') {
    const r = await env.DB.prepare('DELETE FROM maintenance_interventions WHERE id=?').bind(Number(intMatch[1])).run();
    return r.meta.changes ? new Response(null, { status: 204 }) : error('Intervención no encontrada.', 404);
  }

  if (path === '/api/maintenance/charges' && request.method === 'POST') {
    const b = await parseJsonBody(request);
    if (!b || typeof b !== 'object' || Array.isArray(b)) return error('El cuerpo debe ser JSON válido.');
    const contract_id = Number(b.contract_id);
    const contract = Number.isSafeInteger(contract_id) ? await env.DB.prepare('SELECT * FROM maintenance_contracts WHERE id=?').bind(contract_id).first() : null;
    if (!contract) return error('Contrato no encontrado.');
    const period = String(b.period || '').trim();
    if (!validPeriod(period)) return error('El período debe tener formato YYYY-MM.');
    const existing = await env.DB.prepare('SELECT id FROM maintenance_charges WHERE contract_id=? AND period=?').bind(contract_id, period).first();
    if (existing) return error(`Ya existe un cobro generado para ${period}.`, 409);
    const amount = Number(b.amount ?? contract.monthly_fee);
    if (!Number.isSafeInteger(amount) || amount < 0) return error('El monto debe ser un entero positivo en CLP.');
    const due_date = String(b.due_date || endOfMonthDate(period)).trim();
    if (!due_date || !validIsoDate(due_date)) return error('La fecha de vencimiento no es válida.');
    const r = await env.DB.prepare('INSERT INTO maintenance_charges (contract_id,period,amount,due_date,paid_amount,status,notes) VALUES (?,?,?,?,?,?,?)')
      .bind(contract_id, period, amount, due_date, 0, amount === 0 ? 'Pagado' : 'Pendiente', String(b.notes || '').slice(0, 500)).run();
    return json(await env.DB.prepare('SELECT * FROM maintenance_charges WHERE id=?').bind(r.meta.last_row_id).first(), 201);
  }

  const chargeMatch = path.match(/^\/api\/maintenance\/charges\/(\d+)$/);
  if (chargeMatch && request.method === 'DELETE') {
    const id = Number(chargeMatch[1]);
    const charge = await env.DB.prepare('SELECT * FROM maintenance_charges WHERE id=?').bind(id).first();
    if (!charge) return error('Cobro no encontrado.', 404);
    if (charge.paid_amount > 0) return error('No puedes eliminar un cobro que ya tiene pagos registrados.', 409);
    await env.DB.prepare('DELETE FROM maintenance_charges WHERE id=?').bind(id).run();
    return new Response(null, { status: 204 });
  }

  const chargePayMatch = path.match(/^\/api\/maintenance\/charges\/(\d+)\/payments$/);
  if (chargePayMatch && request.method === 'POST') {
    const chargeId = Number(chargePayMatch[1]);
    const charge = await env.DB.prepare('SELECT * FROM maintenance_charges WHERE id=?').bind(chargeId).first();
    if (!charge) return error('Cobro no encontrado.', 404);
    const b = await parseJsonBody(request);
    if (!b || typeof b !== 'object' || Array.isArray(b)) return error('El cuerpo debe ser JSON válido.');
    const remaining = Math.max(0, charge.amount - charge.paid_amount);
    const amount = Number(b.amount ?? remaining);
    if (!Number.isSafeInteger(amount) || amount < 1) return error('El monto pagado debe ser mayor a cero.');
    if (charge.paid_amount + amount > charge.amount) return error('El pago supera el saldo pendiente de este cobro.', 409);
    const method = String(b.method || 'Transferencia').trim();
    if (!MAINT_METHODS.includes(method)) return error('Método de pago no válido.');
    const paid_at = String(b.paid_at || new Date().toISOString().slice(0, 10)).trim();
    if (!paid_at || !validIsoDate(paid_at)) return error('La fecha de pago no es válida.');
    const batchRes = await env.DB.batch([
      env.DB.prepare("UPDATE maintenance_charges SET paid_amount = paid_amount + ?, status = CASE WHEN paid_amount + ? >= amount THEN 'Pagado' ELSE 'Parcial' END WHERE id=? AND paid_amount + ? <= amount")
        .bind(amount, amount, charge.id, amount),
      env.DB.prepare('INSERT INTO maintenance_payments (charge_id,contract_id,amount,method,paid_at,notes) SELECT id, contract_id, ?, ?, ?, ? FROM maintenance_charges WHERE id=? AND paid_amount <= amount')
        .bind(amount, method, paid_at, String(b.notes || '').slice(0, 500), charge.id),
    ]);
    if (!batchRes[0].meta.changes) return error('El cobro cambió durante el registro. Vuelve a intentar.', 409);
    return json(await env.DB.prepare('SELECT * FROM maintenance_payments WHERE id=?').bind(batchRes[1].meta.last_row_id).first(), 201);
  }

  if (path === '/api/maintenance/metrics' && request.method === 'PUT') {
    const b = await parseJsonBody(request);
    if (!b || typeof b !== 'object' || Array.isArray(b)) return error('El cuerpo debe ser JSON válido.');
    const contract_id = Number(b.contract_id);
    if (!Number.isSafeInteger(contract_id) || !await env.DB.prepare('SELECT id FROM maintenance_contracts WHERE id=?').bind(contract_id).first()) {
      return error('Contrato no válido.');
    }
    const period = String(b.period || '').trim();
    if (!validPeriod(period)) return error('Período no válido.');
    const intField = (val, max = 1e12) => {
      const n = Number(val ?? 0);
      return Number.isSafeInteger(n) && n >= 0 && n <= max ? n : null;
    };
    const requests = intField(b.requests);
    const worker_errors = intField(b.worker_errors);
    const d1_rows_read = intField(b.d1_rows_read);
    const d1_rows_written = intField(b.d1_rows_written);
    const d1_read_queries = intField(b.d1_read_queries);
    const d1_write_queries = intField(b.d1_write_queries);
    const days_collected = intField(b.days_collected, 31);
    const days_expected = intField(b.days_expected, 31);
    const d1_storage_mb = Number(b.d1_storage_mb ?? 0);
    if ([requests, worker_errors, d1_rows_read, d1_rows_written, d1_read_queries, d1_write_queries, days_collected, days_expected].includes(null) || !Number.isFinite(d1_storage_mb) || d1_storage_mb < 0) {
      return error('Revisa los valores numéricos de la medición.');
    }
    const last_measured_at = String(b.last_measured_at || new Date().toISOString().slice(0, 10)).trim();
    if (!validIsoDate(last_measured_at)) return error('La fecha de medición no es válida.');
    const savedMetric = await upsertMaintenanceMetric(env, {
      contract_id, period, source: 'manual', requests, worker_errors, d1_rows_read, d1_rows_written,
      d1_read_queries, d1_write_queries, d1_storage_mb, days_collected, days_expected, last_measured_at,
      note: String(b.note || '').slice(0, 500),
    });
    return json(savedMetric);
  }

  const metricsCheckMatch = path.match(/^\/api\/maintenance\/contracts\/(\d+)\/metrics\/check$/);
  if (metricsCheckMatch && request.method === 'POST') {
    const id = Number(metricsCheckMatch[1]);
    const contract = await env.DB.prepare('SELECT * FROM maintenance_contracts WHERE id=?').bind(id).first();
    if (!contract) return error('Contrato no encontrado.', 404);
    const b = (await parseJsonBody(request)) || {};
    const period = validPeriod(b.period) ? b.period : chileMonthKey();
    const envCfg = resolveCloudflareEnv(env);
    const cfAccountId = String(contract.cf_account_id || envCfg.accountId || '').replace(/[\r\n"']+/g, '').trim();
    const cfApiToken = String(contract.cf_api_token || envCfg.apiToken || '').replace(/[\r\n]+/g, '').replace(/^Bearer\s+/i, '').trim();
    if (!cfApiToken || !cfAccountId) {
      const existing = await env.DB.prepare('SELECT * FROM maintenance_metrics WHERE contract_id=? AND period=?').bind(id, period).first();
      if (existing) {
        return json({ source: existing.source, metric: existing, message: 'Mostrando la última medición guardada. Configura Account ID y Token en el contrato para consultar Cloudflare en vivo.' });
      }
      return error('Configura el Account ID y el Token de Cloudflare en el contrato o registra una medición manual.');
    }
    const cfWorkerName = normalizeCfWorkerName(contract.cf_worker_name || envCfg.workerName);
    const cfD1Id = String(contract.cf_d1_id || envCfg.d1Id || '').replace(/[\r\n"']+/g, '').trim();
    const startDate = `${period}-01`;
    const today = chileTodayKey();
    const endDate = period === chileMonthKey() ? today : endOfMonthDate(period);
    const startIso = `${startDate}T00:00:00Z`;
    const endIso = `${endDate}T23:59:59Z`;

    const workerQuery = cfWorkerName
      ? `query ($accountTag: String!, $start: Time!, $end: Time!, $scriptName: String!) {
          viewer { accounts(filter: { accountTag: $accountTag }) {
            workersInvocationsAdaptive(limit: 10000, filter: { datetime_geq: $start, datetime_leq: $end, scriptName: $scriptName }) { sum { requests errors } }
          } }
        }`
      : `query ($accountTag: String!, $start: Time!, $end: Time!) {
          viewer { accounts(filter: { accountTag: $accountTag }) {
            workersInvocationsAdaptive(limit: 10000, filter: { datetime_geq: $start, datetime_leq: $end }) { sum { requests errors } }
          } }
        }`;
    const d1Query = cfD1Id
      ? `query ($accountTag: String!, $dateStart: Date!, $dateEnd: Date!, $databaseId: String!) {
          viewer { accounts(filter: { accountTag: $accountTag }) {
            d1AnalyticsAdaptiveGroups(limit: 10000, filter: { date_geq: $dateStart, date_leq: $dateEnd, databaseId: $databaseId }) { sum { readQueries writeQueries rowsRead rowsWritten } }
          } }
        }`
      : `query ($accountTag: String!, $dateStart: Date!, $dateEnd: Date!) {
          viewer { accounts(filter: { accountTag: $accountTag }) {
            d1AnalyticsAdaptiveGroups(limit: 10000, filter: { date_geq: $dateStart, date_leq: $dateEnd }) { sum { readQueries writeQueries rowsRead rowsWritten } }
          } }
        }`;
    const storageQuery = cfD1Id
      ? `query ($accountTag: String!, $dateStart: Date!, $dateEnd: Date!, $databaseId: String!) {
          viewer { accounts(filter: { accountTag: $accountTag }) {
            d1StorageAdaptiveGroups(limit: 100, filter: { date_geq: $dateStart, date_leq: $dateEnd, databaseId: $databaseId }) { max { databaseSizeBytes } }
          } }
        }`
      : `query ($accountTag: String!, $dateStart: Date!, $dateEnd: Date!) {
          viewer { accounts(filter: { accountTag: $accountTag }) {
            d1StorageAdaptiveGroups(limit: 100, filter: { date_geq: $dateStart, date_leq: $dateEnd }) { max { databaseSizeBytes } }
          } }
        }`;

    let workerOutcome, d1Outcome, storageOutcome;
    try {
      [workerOutcome, d1Outcome, storageOutcome] = await Promise.all([
        queryCloudflareGraphql(cfApiToken, workerQuery, { accountTag: cfAccountId, start: startIso, end: endIso, ...(cfWorkerName ? { scriptName: cfWorkerName } : {}) }),
        queryCloudflareGraphql(cfApiToken, d1Query, { accountTag: cfAccountId, dateStart: startDate, dateEnd: endDate, ...(cfD1Id ? { databaseId: cfD1Id } : {}) }),
        queryCloudflareGraphql(cfApiToken, storageQuery, { accountTag: cfAccountId, dateStart: startDate, dateEnd: endDate, ...(cfD1Id ? { databaseId: cfD1Id } : {}) }).catch(() => ({ ok: false })),
      ]);
    } catch (cfErr) {
      const safeDetail = String(cfErr?.message || '').replaceAll(cfApiToken, '[redacted]').slice(0, 140);
      return error(`No se pudo conectar con Cloudflare${safeDetail ? ` (${safeDetail})` : '.'}`, 502);
    }

    if (!workerOutcome.ok && !d1Outcome.ok) {
      const rawErr = [workerOutcome.error, d1Outcome.error].filter((v, i, a) => v && a.indexOf(v) === i).join(' · ');
      const retentionHint = period !== chileMonthKey() && /time|date|range|retention|limit|days|window/i.test(rawErr)
        ? ` (Cloudflare Analytics solo conserva ~31 días hacia atrás; prueba consultar en ${chileMonthKey()}).`
        : '';
      return error((rawErr || 'Cloudflare rechazó la consulta. Verifica Account ID y permisos del token.') + retentionHint, 502);
    }

    const workerGroups = workerOutcome.ok ? (workerOutcome.account.workersInvocationsAdaptive || []) : [];
    const d1Groups = d1Outcome.ok ? (d1Outcome.account.d1AnalyticsAdaptiveGroups || []) : [];
    const storageGroups = storageOutcome.ok ? (storageOutcome.account.d1StorageAdaptiveGroups || []) : [];
    const requests = workerGroups.reduce((s, g) => s + (g.sum?.requests || 0), 0);
    const worker_errors = workerGroups.reduce((s, g) => s + (g.sum?.errors || 0), 0);
    const d1_read_queries = d1Groups.reduce((s, g) => s + (g.sum?.readQueries || 0), 0);
    const d1_write_queries = d1Groups.reduce((s, g) => s + (g.sum?.writeQueries || 0), 0);
    const d1_rows_read = d1Groups.reduce((s, g) => s + (g.sum?.rowsRead || 0), 0);
    const d1_rows_written = d1Groups.reduce((s, g) => s + (g.sum?.rowsWritten || 0), 0);
    const maxBytes = storageGroups.reduce((m, g) => Math.max(m, Number(g.max?.databaseSizeBytes) || 0), 0);
    const d1_storage_mb = maxBytes > 0 ? Math.round((maxBytes / (1024 * 1024)) * 100) / 100 : 0;
    const daysElapsed = Math.max(1, Number(endDate.slice(8, 10)));
    const note = (!workerOutcome.ok || !d1Outcome.ok)
      ? `Sincronización parcial desde Cloudflare (${!d1Outcome.ok ? 'D1 sin acceso o fuera de ventana de 31 días' : 'Worker sin acceso'}).`
      : 'Medición sincronizada desde Cloudflare.';

    try {
      const metric = await upsertMaintenanceMetric(env, {
        contract_id: id,
        period,
        source: 'cloudflare',
        requests,
        worker_errors,
        d1_rows_read,
        d1_rows_written,
        d1_read_queries,
        d1_write_queries,
        d1_storage_mb,
        days_collected: daysElapsed,
        days_expected: daysElapsed,
        last_measured_at: today,
        note,
      });
      const message = (!workerOutcome.ok || !d1Outcome.ok)
        ? `Métricas actualizadas parcialmente (${!d1Outcome.ok ? `D1: ${d1Outcome.error}` : `Worker: ${workerOutcome.error}`}).`
        : 'Métricas actualizadas desde Cloudflare.';
      return json({ source: 'cloudflare', metric, message });
    } catch (dbErr) {
      return error(`Cloudflare respondió, pero falló al guardar la medición en D1 (${String(dbErr?.message || 'error').slice(0, 140)}).`, 500);
    }
  }

  const exportMaintMatch = path.match(/^\/api\/maintenance\/contracts\/(\d+)\/export$/);
  if (exportMaintMatch && request.method === 'GET') {
    const id = Number(exportMaintMatch[1]);
    const contract = await env.DB.prepare('SELECT * FROM maintenance_contracts WHERE id=?').bind(id).first();
    if (!contract) return error('Contrato no encontrado.', 404);
    const [interventions, charges, payments, metrics, schema_diagnostics] = await Promise.all([
      env.DB.prepare('SELECT * FROM maintenance_interventions WHERE contract_id=? ORDER BY work_date DESC').bind(id).all(),
      env.DB.prepare('SELECT * FROM maintenance_charges WHERE contract_id=? ORDER BY period DESC').bind(id).all(),
      env.DB.prepare('SELECT * FROM maintenance_payments WHERE contract_id=? ORDER BY paid_at DESC').bind(id).all(),
      env.DB.prepare('SELECT * FROM maintenance_metrics WHERE contract_id=? ORDER BY period DESC').bind(id).all(),
      collectMaintenanceSchemaDiagnostics(env),
    ]);
    const payload = {
      exported_at: new Date().toISOString(),
      contract: sanitizeContract(contract, env),
      interventions: (interventions.results || []).map(sanitizeRecordSecrets),
      charges: (charges.results || []).map(sanitizeRecordSecrets),
      payments: (payments.results || []).map(sanitizeRecordSecrets),
      metrics: (metrics.results || []).map(sanitizeRecordSecrets),
      schema_diagnostics,
    };
    return new Response(JSON.stringify(payload, null, 2), {
      headers: {
        'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="Mantenimiento-${id}-${new Date().toISOString().slice(0, 10)}.json"`,
        'Cache-Control': 'no-store'
      }
    });
  }

  return null;
}

async function handleExpenses(request, env, url) {
  await ensureWorkshopTables(env);
  const path = url.pathname;
  if (path === '/api/expenses' && request.method === 'GET') {
    const q = (url.searchParams.get('q') || '').trim();
    const month = url.searchParams.get('month') || 'all';
    if (month !== 'all' && !validPeriod(month)) return error('El mes seleccionado no es válido.');
    const clauses = [];
    const params = [];
    if (q) {
      clauses.push('(description LIKE ? OR category LIKE ? OR method LIKE ? OR notes LIKE ?)');
      params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    }
    if (month !== 'all') {
      clauses.push('substr(expense_date,1,7)=?');
      params.push(month);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const stmt = env.DB.prepare(`SELECT * FROM expenses ${where} ORDER BY expense_date DESC, id DESC`);
    const rows = await (params.length ? stmt.bind(...params) : stmt).all();
    return json(rows.results || []);
  }
  if (path === '/api/expenses' && request.method === 'POST') {
    const b = await parseJsonBody(request);
    if (!b || typeof b !== 'object' || Array.isArray(b)) return error('El cuerpo debe ser JSON válido.');
    const description = typeof b.description === 'string' ? b.description.trim() : '';
    if (!description || description.length > 200) return error('La descripción del gasto es obligatoria.');
    const category = typeof b.category === 'string' ? b.category.trim() : 'Repuestos';
    if (!EXPENSE_CATEGORIES.includes(category)) return error('La categoría del gasto no es válida.');
    const amount = Number(b.amount);
    if (!Number.isSafeInteger(amount) || amount < 0) return error('El monto debe ser un número entero positivo en CLP.');
    const expense_date = String(b.expense_date || new Date().toISOString().slice(0, 10)).trim();
    if (!expense_date || !validIsoDate(expense_date)) return error('La fecha del gasto no es válida.');
    const method = typeof b.method === 'string' ? b.method.trim() : 'Transferencia';
    if (!EXPENSE_METHODS.includes(method)) return error('El método de pago no es válido.');
    const r = await env.DB.prepare('INSERT INTO expenses (description,category,amount,expense_date,method,notes) VALUES (?,?,?,?,?,?)')
      .bind(description, category, amount, expense_date, method, String(b.notes || '').slice(0, 2000)).run();
    return json(await env.DB.prepare('SELECT * FROM expenses WHERE id=?').bind(r.meta.last_row_id).first(), 201);
  }
  const expMatch = path.match(/^\/api\/expenses\/(\d+)$/);
  if (expMatch && request.method === 'PUT') {
    const id = Number(expMatch[1]);
    const prev = await env.DB.prepare('SELECT * FROM expenses WHERE id=?').bind(id).first();
    if (!prev) return error('Gasto no encontrado.', 404);
    const b = await parseJsonBody(request);
    if (!b || typeof b !== 'object' || Array.isArray(b)) return error('El cuerpo debe ser JSON válido.');
    const description = Object.hasOwn(b, 'description') ? String(b.description || '').trim() : prev.description;
    if (!description || description.length > 200) return error('La descripción del gasto es obligatoria.');
    const category = Object.hasOwn(b, 'category') ? String(b.category || '').trim() : prev.category;
    if (!EXPENSE_CATEGORIES.includes(category)) return error('Categoría no válida.');
    const amount = Object.hasOwn(b, 'amount') ? Number(b.amount) : prev.amount;
    if (!Number.isSafeInteger(amount) || amount < 0) return error('Monto no válido.');
    const expense_date = Object.hasOwn(b, 'expense_date') ? String(b.expense_date || '').trim() : prev.expense_date;
    if (!expense_date || !validIsoDate(expense_date)) return error('Fecha no válida.');
    const method = Object.hasOwn(b, 'method') ? String(b.method || '').trim() : prev.method;
    if (!EXPENSE_METHODS.includes(method)) return error('Método no válido.');
    await env.DB.prepare('UPDATE expenses SET description=?,category=?,amount=?,expense_date=?,method=?,notes=? WHERE id=?')
      .bind(description, category, amount, expense_date, method, Object.hasOwn(b, 'notes') ? String(b.notes || '').slice(0, 2000) : prev.notes, id).run();
    return json(await env.DB.prepare('SELECT * FROM expenses WHERE id=?').bind(id).first());
  }
  if (expMatch && request.method === 'DELETE') {
    const r = await env.DB.prepare('DELETE FROM expenses WHERE id=?').bind(Number(expMatch[1])).run();
    return r.meta.changes ? new Response(null, { status: 204 }) : error('Gasto no encontrado.', 404);
  }
  return null;
}

async function handleJobExtras(request, env, url) {
  await ensureWorkshopTables(env);
  const path = url.pathname;
  const partsMatch = path.match(/^\/api\/jobs\/(\d+)\/parts$/);
  if (partsMatch && request.method === 'GET') {
    const jobId = Number(partsMatch[1]);
    if (!await env.DB.prepare('SELECT id FROM jobs WHERE id=?').bind(jobId).first()) return error('Orden no encontrada.', 404);
    const parts = (await env.DB.prepare('SELECT * FROM job_parts WHERE job_id=? ORDER BY id DESC').bind(jobId).all()).results || [];
    const totalPartsCost = parts.reduce((sum, p) => sum + (Number(p.quantity) * Number(p.unit_cost)), 0);
    return json({ parts, totalPartsCost });
  }
  if (partsMatch && request.method === 'POST') {
    const jobId = Number(partsMatch[1]);
    if (!await env.DB.prepare('SELECT id FROM jobs WHERE id=?').bind(jobId).first()) return error('Orden no encontrada.', 404);
    const b = await parseJsonBody(request);
    if (!b || typeof b !== 'object' || Array.isArray(b)) return error('El cuerpo debe ser JSON válido.');
    const inventoryId = Number(b.inventory_id);
    const quantity = Number(b.quantity ?? 1);
    if (!Number.isSafeInteger(inventoryId) || inventoryId < 1) return error('Selecciona un artículo del inventario.');
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000) return error('La cantidad debe ser un entero entre 1 y 1000.');
    const item = await env.DB.prepare('SELECT * FROM inventory WHERE id=?').bind(inventoryId).first();
    if (!item) return error('El artículo no existe en inventario.', 404);
    if (item.quantity < quantity) return error(`Stock insuficiente para ${item.name} (disponible: ${item.quantity}).`, 409);
    const batchRes = await env.DB.batch([
      env.DB.prepare('INSERT INTO job_parts (job_id,inventory_id,part_name,quantity,unit_cost) SELECT ?, id, name, ?, CAST(ROUND(unit_cost) AS INTEGER) FROM inventory WHERE id=? AND quantity >= ?')
        .bind(jobId, quantity, item.id, quantity),
      env.DB.prepare('UPDATE inventory SET quantity = quantity - ? WHERE id=? AND quantity >= ?')
        .bind(quantity, item.id, quantity),
    ]);
    if (!batchRes[1].meta.changes) return error(`Stock insuficiente para ${item.name}.`, 409);
    return json(await env.DB.prepare('SELECT * FROM job_parts WHERE id=?').bind(batchRes[0].meta.last_row_id).first(), 201);
  }
  const partDeleteMatch = path.match(/^\/api\/jobs\/(\d+)\/parts\/(\d+)$/);
  if (partDeleteMatch && request.method === 'DELETE') {
    const jobId = Number(partDeleteMatch[1]);
    const partId = Number(partDeleteMatch[2]);
    const part = await env.DB.prepare('SELECT * FROM job_parts WHERE id=? AND job_id=?').bind(partId, jobId).first();
    if (!part) return error('Repuesto no encontrado en esta orden.', 404);
    const stmts = [env.DB.prepare('DELETE FROM job_parts WHERE id=? AND job_id=?').bind(part.id, jobId)];
    if (part.inventory_id) {
      stmts.push(env.DB.prepare('UPDATE inventory SET quantity = quantity + ? WHERE id=?').bind(part.quantity, part.inventory_id));
    }
    const batchRes = await env.DB.batch(stmts);
    return batchRes[0].meta.changes ? new Response(null, { status: 204 }) : error('Repuesto no encontrado en esta orden.', 404);
  }
  const intakeMatch = path.match(/^\/api\/jobs\/(\d+)\/intake$/);
  if (intakeMatch && request.method === 'PUT') {
    const jobId = Number(intakeMatch[1]);
    if (!await env.DB.prepare('SELECT id FROM jobs WHERE id=?').bind(jobId).first()) return error('Orden no encontrada.', 404);
    const b = await parseJsonBody(request);
    if (!b || typeof b !== 'object' || Array.isArray(b)) return error('El cuerpo debe ser JSON válido.');
    const device_model = String(b.device_model || '').trim().slice(0, 150);
    const device_serial = String(b.device_serial || '').trim().slice(0, 100);
    const accessories = String(b.accessories || '').trim().slice(0, 300);
    const warranty_days = Number(b.warranty_days ?? 30);
    if (!Number.isSafeInteger(warranty_days) || warranty_days < 0 || warranty_days > 3650) {
      return error('Los días de garantía deben estar entre 0 y 3650.');
    }
    const checklist = Array.isArray(b.checklist)
      ? b.checklist.map(x => String(x).trim().slice(0, 60)).filter(Boolean).slice(0, 15)
      : [];
    const checklist_json = JSON.stringify(checklist);
    await env.DB.prepare(`INSERT INTO job_intake (job_id,device_model,device_serial,accessories,checklist_json,warranty_days,updated_at)
      VALUES (?,?,?,?,?,?,CURRENT_TIMESTAMP)
      ON CONFLICT(job_id) DO UPDATE SET
        device_model=excluded.device_model, device_serial=excluded.device_serial,
        accessories=excluded.accessories, checklist_json=excluded.checklist_json,
        warranty_days=excluded.warranty_days, updated_at=CURRENT_TIMESTAMP`)
      .bind(jobId, device_model, device_serial, accessories, checklist_json, warranty_days).run();
    return json(await env.DB.prepare('SELECT * FROM job_intake WHERE job_id=?').bind(jobId).first());
  }
  return null;
}

async function handleQuotes(request, env, url) {
  await ensureWorkshopTables(env);
  const path = url.pathname;
  if (path === '/api/quotes' && request.method === 'GET') {
    const q = (url.searchParams.get('q') || '').trim();
    const where = q ? "WHERE (quotes.title LIKE ? OR quotes.description LIKE ? OR quotes.notes LIKE ? OR COALESCE(clients.name,'') LIKE ?)" : '';
    const params = q ? [`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`] : [];
    const stmt = env.DB.prepare(`SELECT quotes.*, clients.name AS client_name, clients.phone AS client_phone, clients.email AS client_email, clients.address AS client_address
      FROM quotes LEFT JOIN clients ON clients.id = quotes.client_id ${where} ORDER BY quotes.id DESC`);
    const rows = await (params.length ? stmt.bind(...params) : stmt).all();
    return json(rows.results || []);
  }
  if (path === '/api/quotes' && request.method === 'POST') {
    const b = await parseJsonBody(request);
    if (!b || typeof b !== 'object' || Array.isArray(b)) return error('El cuerpo debe ser JSON válido.');
    const title = typeof b.title === 'string' ? b.title.trim() : '';
    if (!title || title.length > 200) return error('El título de la cotización es obligatorio.');
    const client_id = b.client_id === null || b.client_id === '' || b.client_id === undefined ? null : Number(b.client_id);
    if (client_id !== null && (!Number.isSafeInteger(client_id) || !await env.DB.prepare('SELECT id FROM clients WHERE id=?').bind(client_id).first())) {
      return error('El cliente asociado no existe.');
    }
    const type = String(b.type || 'Técnico').trim();
    if (!QUOTE_TYPES.includes(type)) return error('El tipo de cotización no es válido.');
    const status = String(b.status || 'Borrador').trim();
    if (!QUOTE_STATUSES.includes(status)) return error('El estado no es válido.');
    const amount = Number(b.amount ?? 0);
    if (!Number.isSafeInteger(amount) || amount < 0) return error('El monto debe ser un entero positivo en CLP.');
    const valid_until = String(b.valid_until || '').trim();
    if (!validIsoDate(valid_until)) return error('La fecha de validez no es válida.');
    const r = await env.DB.prepare('INSERT INTO quotes (client_id,title,type,description,amount,valid_until,status,notes) VALUES (?,?,?,?,?,?,?,?)')
      .bind(client_id, title, type, String(b.description || '').slice(0, 5000), amount, valid_until, status, String(b.notes || '').slice(0, 2000)).run();
    return json(await env.DB.prepare('SELECT * FROM quotes WHERE id=?').bind(r.meta.last_row_id).first(), 201);
  }
  const quoteMatch = path.match(/^\/api\/quotes\/(\d+)$/);
  if (quoteMatch && request.method === 'PUT') {
    const id = Number(quoteMatch[1]);
    const prev = await env.DB.prepare('SELECT * FROM quotes WHERE id=?').bind(id).first();
    if (!prev) return error('Cotización no encontrada.', 404);
    const b = await parseJsonBody(request);
    if (!b || typeof b !== 'object' || Array.isArray(b)) return error('El cuerpo debe ser JSON válido.');
    const title = Object.hasOwn(b, 'title') ? String(b.title || '').trim() : prev.title;
    if (!title || title.length > 200) return error('El título es obligatorio.');
    const client_id = Object.hasOwn(b, 'client_id') ? (b.client_id === null || b.client_id === '' ? null : Number(b.client_id)) : prev.client_id;
    if (client_id !== null && (!Number.isSafeInteger(client_id) || !await env.DB.prepare('SELECT id FROM clients WHERE id=?').bind(client_id).first())) {
      return error('El cliente asociado no existe.');
    }
    const type = Object.hasOwn(b, 'type') ? String(b.type || '').trim() : prev.type;
    if (!QUOTE_TYPES.includes(type)) return error('Tipo no válido.');
    const status = Object.hasOwn(b, 'status') ? String(b.status || '').trim() : prev.status;
    if (!QUOTE_STATUSES.includes(status)) return error('Estado no válido.');
    const amount = Object.hasOwn(b, 'amount') ? Number(b.amount) : prev.amount;
    if (!Number.isSafeInteger(amount) || amount < 0) return error('Monto no válido.');
    const valid_until = Object.hasOwn(b, 'valid_until') ? String(b.valid_until || '').trim() : prev.valid_until;
    if (!validIsoDate(valid_until)) return error('Fecha de validez no válida.');
    await env.DB.prepare('UPDATE quotes SET client_id=?,title=?,type=?,description=?,amount=?,valid_until=?,status=?,notes=? WHERE id=?')
      .bind(client_id, title, type, Object.hasOwn(b, 'description') ? String(b.description || '').slice(0, 5000) : prev.description, amount, valid_until, status, Object.hasOwn(b, 'notes') ? String(b.notes || '').slice(0, 2000) : prev.notes, id).run();
    return json(await env.DB.prepare('SELECT * FROM quotes WHERE id=?').bind(id).first());
  }
  if (quoteMatch && request.method === 'DELETE') {
    const r = await env.DB.prepare('DELETE FROM quotes WHERE id=?').bind(Number(quoteMatch[1])).run();
    return r.meta.changes ? new Response(null, { status: 204 }) : error('Cotización no encontrada.', 404);
  }
  const convertMatch = path.match(/^\/api\/quotes\/(\d+)\/convert$/);
  if (convertMatch && request.method === 'POST') {
    const id = Number(convertMatch[1]);
    const quote = await env.DB.prepare('SELECT * FROM quotes WHERE id=?').bind(id).first();
    if (!quote) return error('Cotización no encontrada.', 404);
    if (quote.status === 'Convertida') return error('Esta cotización ya fue convertida.', 409);
    const b = (await parseJsonBody(request)) || {};
    const target = b.target === 'project' ? 'project' : 'job';
    const insertStmt = target === 'project'
      ? env.DB.prepare("INSERT INTO projects (name,client_id,status,progress,budget,notes) SELECT title,client_id,'Activo',0,amount,? FROM quotes WHERE id=? AND status<>'Convertida'")
          .bind([quote.description, quote.notes].filter(Boolean).join('\n\n'), quote.id)
      : env.DB.prepare("INSERT INTO jobs (title,client_id,type,status,priority,description,amount,due_date) SELECT title,client_id,?,'Pendiente','Normal',?,?,? FROM quotes WHERE id=? AND status<>'Convertida'")
          .bind(QUOTE_TYPES.includes(quote.type) ? quote.type : 'Técnico', quote.description || quote.notes, quote.amount, quote.valid_until || '', quote.id);
    const ins = await insertStmt.run();
    if (!ins.meta.changes) return error('Esta cotización ya fue convertida.', 409);
    const createdId = ins.meta.last_row_id;
    const marker = `${target}:${createdId}`;
    await env.DB.prepare("UPDATE quotes SET status='Convertida', converted_target=? WHERE id=?").bind(marker, quote.id).run();
    return json({ createdId, target, quote: await env.DB.prepare('SELECT * FROM quotes WHERE id=?').bind(quote.id).first() }, 201);
  }
  return null;
}

async function handleCalendar(request, env, url) {
  await ensureWorkshopTables(env);
  const from = String(url.searchParams.get('from') || '').trim();
  const to = String(url.searchParams.get('to') || '').trim();
  if (!validIsoDate(from) || !validIsoDate(to) || !from || !to) {
    return error('Indica un rango de fechas válido (from, to).');
  }
  const [jobsRes, chargesRes, intsRes, paymentsRes, quotesRes] = await Promise.all([
    env.DB.prepare(`SELECT jobs.id, jobs.title, jobs.status, jobs.priority, jobs.due_date, jobs.amount, clients.name AS client_name
      FROM jobs LEFT JOIN clients ON clients.id=jobs.client_id WHERE jobs.due_date BETWEEN ? AND ? ORDER BY jobs.due_date ASC`).bind(from, to).all(),
    env.DB.prepare(`SELECT mc.id, mc.contract_id, mc.period, mc.amount, mc.due_date, mc.status, c.company_name
      FROM maintenance_charges mc JOIN maintenance_contracts c ON c.id=mc.contract_id WHERE mc.due_date BETWEEN ? AND ? ORDER BY mc.due_date ASC`).bind(from, to).all(),
    env.DB.prepare(`SELECT mi.id, mi.contract_id, mi.work_date, mi.category, mi.description, c.company_name
      FROM maintenance_interventions mi JOIN maintenance_contracts c ON c.id=mi.contract_id WHERE mi.work_date BETWEEN ? AND ? ORDER BY mi.work_date ASC`).bind(from, to).all(),
    env.DB.prepare(`SELECT p.id, p.description, p.amount, p.status, COALESCE(NULLIF(p.paid_at,''), substr(p.created_at,1,10)) AS event_date, clients.name AS client_name
      FROM payments p LEFT JOIN clients ON clients.id=p.client_id
      WHERE COALESCE(NULLIF(p.paid_at,''), substr(p.created_at,1,10)) BETWEEN ? AND ? ORDER BY event_date ASC`).bind(from, to).all(),
    env.DB.prepare(`SELECT q.id, q.title, q.valid_until, q.status, q.amount, clients.name AS client_name
      FROM quotes q LEFT JOIN clients ON clients.id=q.client_id WHERE q.valid_until BETWEEN ? AND ? AND q.status NOT IN ('Convertida','Rechazada') ORDER BY q.valid_until ASC`).bind(from, to).all(),
  ]);
  const events = [];
  for (const j of (jobsRes.results || [])) {
    events.push({ kind: 'job', id: j.id, date: j.due_date, title: j.title, subtitle: j.client_name || 'Particular', status: j.status, priority: j.priority, amount: j.amount });
  }
  for (const ch of (chargesRes.results || [])) {
    events.push({ kind: 'maintenance', id: ch.contract_id, date: ch.due_date, title: `Cobro mantenimiento · ${ch.company_name}`, subtitle: `Período ${ch.period}`, status: ch.status, amount: ch.amount });
  }
  for (const mi of (intsRes.results || [])) {
    events.push({ kind: 'maintenance', id: mi.contract_id, date: mi.work_date, title: `${mi.category}: ${mi.description}`, subtitle: mi.company_name, status: 'Registrada', amount: 0 });
  }
  for (const p of (paymentsRes.results || [])) {
    events.push({ kind: 'payment', id: p.id, date: p.event_date, title: p.description, subtitle: p.client_name || 'Pago', status: p.status, amount: p.amount });
  }
  for (const q of (quotesRes.results || [])) {
    events.push({ kind: 'quote', id: q.id, date: q.valid_until, title: `Vence cotización: ${q.title}`, subtitle: q.client_name || 'Prospecto', status: q.status, amount: q.amount });
  }
  return json({ from, to, events });
}

const encoder = new TextEncoder();
const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const fromB64url = value => Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(value.length/4)*4,'=')), c=>c.charCodeAt(0));
const bytesToHex = bytes => [...new Uint8Array(bytes)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
const validUsername = value => typeof value==='string' && /^[A-Za-z0-9_.-]{3,30}$/.test(value);
function equalText(a,b) { const x=encoder.encode(String(a)), y=encoder.encode(String(b)); let diff=x.length^y.length; for(let i=0;i<Math.max(x.length,y.length);i++) diff|=(x[i]||0)^(y[i]||0); return diff===0; }
async function derivePassword(password,saltHex) {
  const salt=Uint8Array.from(saltHex.match(/.{2}/g)||[],part=>parseInt(part,16));
  const key=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits']);
      const bits=await crypto.subtle.deriveBits({name:'PBKDF2',salt,iterations:100000,hash:'SHA-256'},key,256);
  return bytesToHex(bits);
}
async function passwordRecord(password) {
  const salt=crypto.getRandomValues(new Uint8Array(16));
  const saltHex=bytesToHex(salt);
  return {salt:saltHex,hash:await derivePassword(password,saltHex)};
}
async function sessionToken(user,secret) {
  const payload=b64url(encoder.encode(JSON.stringify({id:user.id,version:user.session_version,exp:Date.now()+30*24*60*60*1000})));
  const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return `${payload}.${b64url(await crypto.subtle.sign('HMAC',key,encoder.encode(payload)))}`;
}
function getCapabilities(env) {
  return { income: true, backups: true, downloads: Boolean(env.DOWNLOADS), paymentRefresh: true, projectPayments: true };
}
async function verifySessionTokenData(request, env) {
  const secret=env.APP_SESSION_SECRET||''; if(secret.length<32)return null;
  const token=(request.headers.get('cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('tp_session='))?.slice('tp_session='.length);
  if(!token)return null;
  try {
    const [payload,signature]=decodeURIComponent(token).split('.');
    const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
    if(!await crypto.subtle.verify('HMAC',key,fromB64url(signature),encoder.encode(payload)))return null;
    const data=JSON.parse(new TextDecoder().decode(fromB64url(payload)));
    if(data.id!==1||!Number.isSafeInteger(data.version)||!Number.isFinite(data.exp)||data.exp<Date.now())return null;
    return data;
  } catch { return null; }
}
async function getSessionUser(request,env) {
  const data=await verifySessionTokenData(request,env);
  if(!data)return null;
  const user=await env.DB.prepare('SELECT id, username, avatar_data_url, session_version, must_change_password FROM app_users WHERE id=?').bind(data.id).first();
  return user&&user.session_version===data.version?user:null;
}
function sessionCookie(token,request) {
  const secure=new URL(request.url).protocol==='https:'?'; Secure':'';
  return `tp_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000${secure}`;
}
async function authStatus(request,env) {
  const [user, tokenData] = await Promise.all([
    env.DB.prepare('SELECT id, username, avatar_data_url, session_version, must_change_password FROM app_users WHERE id=1').first(),
    verifySessionTokenData(request, env),
  ]);
  const authenticated = user && tokenData && user.session_version === tokenData.version ? user : null;
  return json({
    setupRequired: !user,
    setupAvailable: Boolean(env.APP_SETUP_KEY && (env.APP_SESSION_SECRET || '').length >= 32),
    authenticated: Boolean(authenticated),
    user: authenticated ? { username: authenticated.username, avatar_data_url: authenticated.avatar_data_url, must_change_password: Boolean(authenticated.must_change_password) } : undefined,
    capabilities: getCapabilities(env),
  });
}
async function authSetup(request,env) {
  if(!env.APP_SETUP_KEY||(env.APP_SESSION_SECRET||'').length<32)return error('Configura los secretos APP_SETUP_KEY y APP_SESSION_SECRET en Cloudflare antes de crear la cuenta.',503);
  if(await env.DB.prepare('SELECT id FROM app_users LIMIT 1').first())return error('La cuenta inicial ya fue creada. Inicia sesión.',409);
  let body;try{body=await request.json();}catch{return error('El cuerpo debe ser JSON válido.');}
  const setupAttempt=await reserveAuthAttempt(request,env,'setup');
  if(!setupAttempt)return error('Demasiados intentos de instalación. Espera 15 minutos.',429);
  if(!body||typeof body!=='object')return error('Los datos de instalación no son válidos.');
  if(!equalText(body.setupKey||'',env.APP_SETUP_KEY))return error('Clave de instalación incorrecta.',401);
  if(!validUsername(body.username))return error('El nombre de usuario debe tener 3–30 caracteres: letras, números, punto, guion o guion bajo.');
  if(typeof body.password!=='string'||body.password.length<8||body.password.length>200)return error('La contraseña debe tener entre 8 y 200 caracteres.');
  const credentials=await passwordRecord(body.password);
  try {
    await env.DB.prepare('INSERT INTO app_users (id,username,password_salt,password_hash) VALUES (1,?,?,?)').bind(body.username,credentials.salt,credentials.hash).run();
    const user=await env.DB.prepare('SELECT id, username, avatar_data_url, session_version, must_change_password FROM app_users WHERE id=1').first();
    return new Response(JSON.stringify({ok:true}),{status:201,headers:{'Content-Type':'application/json','Cache-Control':'no-store','Set-Cookie':sessionCookie(await sessionToken(user,env.APP_SESSION_SECRET),request)}});
  } catch {return error('No se pudo crear la cuenta inicial.',409);}
}
async function reserveAuthAttempt(request,env,prefix='login') {
  const key=await crypto.subtle.importKey('raw',encoder.encode(env.APP_SESSION_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const attemptKey=prefix+':'+bytesToHex(await crypto.subtle.sign('HMAC',key,encoder.encode(request.headers.get('cf-connecting-ip')||'unknown')));
  const now=Date.now(),previous=await env.DB.prepare('SELECT locked_until FROM auth_attempts WHERE key=?').bind(attemptKey).first();
  if(previous?.locked_until>now)return null;
  await env.DB.prepare(attemptSql).bind(...attemptArgs(attemptKey,now)).run();
  const current=await env.DB.prepare('SELECT attempts FROM auth_attempts WHERE key=?').bind(attemptKey).first();
  return current.attempts<=5?attemptKey:null;
}
async function authLogin(request,env) {
  if((env.APP_SESSION_SECRET||'').length<32)return error('APP_SESSION_SECRET no está configurado correctamente.',503);
  const attemptKey=await reserveAuthAttempt(request,env);
  if(!attemptKey)return error('Demasiados intentos. Espera 15 minutos e inténtalo de nuevo.',429);
  let body;try{body=await request.json();}catch{return error('El cuerpo debe ser JSON válido.');}
  if(!body||typeof body!=='object'||typeof body.password!=='string'||body.password.length>200||typeof body.username!=='string'||body.username.length>30)return error('Los datos de acceso no son válidos.');
  const user=await env.DB.prepare('SELECT * FROM app_users WHERE id=1').first();
  if(!user||typeof body.username!=='string'||typeof body.password!=='string'||body.username.toLowerCase()!==user.username.toLowerCase()){return error('Usuario o contraseña incorrectos.',401);}
  const hash=await derivePassword(body.password,user.password_salt);
  if(!equalText(hash,user.password_hash)){return error('Usuario o contraseña incorrectos.',401);}
  await env.DB.prepare('DELETE FROM auth_attempts WHERE key=?').bind(attemptKey).run();
  return new Response(JSON.stringify({ok:true}),{headers:{'Content-Type':'application/json','Cache-Control':'no-store','Set-Cookie':sessionCookie(await sessionToken(user,env.APP_SESSION_SECRET),request)}});
}
async function profileUpdate(request,env,user) {
  let body;try{body=await request.json();}catch{return error('El cuerpo debe ser JSON válido.');}
  if(!validUsername(body.username))return error('El nombre de usuario debe tener 3–30 caracteres: letras, números, punto, guion o guion bajo.');
  const current=await env.DB.prepare('SELECT * FROM app_users WHERE id=1').first();
  if(typeof body.currentPassword!=='string'||body.currentPassword.length>200||!equalText(await derivePassword(body.currentPassword,current.password_salt),current.password_hash))return error('La contraseña actual no es correcta.',401);
  if(body.newPassword&&(typeof body.newPassword!=='string'||body.newPassword.length<8||body.newPassword.length>200))return error('La nueva contraseña debe tener entre 8 y 200 caracteres.');
  if(current.must_change_password&&!body.newPassword)return error('Debes elegir una contraseña nueva para completar el primer acceso.');
  if(body.avatarDataUrl&&(typeof body.avatarDataUrl!=='string'||body.avatarDataUrl.length>350000||!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(body.avatarDataUrl)))return error('La foto debe ser JPEG, PNG o WebP y no superar el tamaño permitido.');
  const duplicate=await env.DB.prepare('SELECT id FROM app_users WHERE lower(username)=lower(?) AND id<>1').bind(body.username).first();
  if(duplicate)return error('Ese nombre de usuario ya está en uso.',409);
  const credentials=body.newPassword?await passwordRecord(body.newPassword):{salt:current.password_salt,hash:current.password_hash};
  const avatar=body.removeAvatar?'':body.avatarDataUrl||current.avatar_data_url||'';
  await env.DB.prepare('UPDATE app_users SET username=?,password_salt=?,password_hash=?,avatar_data_url=?,must_change_password=CASE WHEN ?<>0 THEN 0 ELSE must_change_password END,session_version=session_version+1 WHERE id=1')
    .bind(body.username,credentials.salt,credentials.hash,avatar,body.newPassword?1:0).run();
  const updated=await env.DB.prepare('SELECT id, username, avatar_data_url, session_version, must_change_password FROM app_users WHERE id=1').first();
  return new Response(JSON.stringify({ok:true,user:{username:updated.username,avatar_data_url:updated.avatar_data_url,must_change_password:Boolean(updated.must_change_password)}}),{headers:{'Content-Type':'application/json','Cache-Control':'no-store','Set-Cookie':sessionCookie(await sessionToken(updated,env.APP_SESSION_SECRET),request)}});
}


const {schemas:backupSchemas,order:backupOrder,valid:validBackupData,snapshotSql}=backupContract;
async function ensureBackupsTable(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS app_backups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'manual',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    counts_json TEXT NOT NULL,
    snapshot_json TEXT NOT NULL
  )`).run();
}
async function captureAppData(env) {
  const row=await env.DB.prepare(snapshotSql).first();
  const snapshot=row.snapshot,data=JSON.parse(snapshot).tables;
  if(!validBackupData(JSON.parse(snapshot))){const cause=new Error('El respaldo no es restaurable: revisa datos, máximo 2.500 registros y 850.000 bytes. No se cambió ningún dato.');cause.status=413;throw cause;}
  return {snapshot,data,counts:Object.fromEntries(backupOrder.map(table=>[table,data[table].length]))};
}
async function listBackups(env) {
  await ensureBackupsTable(env);
  const result = await env.DB.prepare('SELECT id,label,kind,created_at,counts_json,length(snapshot_json) AS size_bytes FROM app_backups ORDER BY id DESC LIMIT 100').all();
  return json((result.results||[]).map(row => ({id:row.id,label:row.label,kind:row.kind,created_at:row.created_at,counts:JSON.parse(row.counts_json),size_bytes:row.size_bytes})));
}
async function createBackup(env, label='Copia manual', kind='manual') {
  await ensureBackupsTable(env);
  const captured = await captureAppData(env);
  const result = await env.DB.prepare('INSERT INTO app_backups (label,kind,counts_json,snapshot_json) VALUES (?,?,?,?)')
    .bind(label,kind,JSON.stringify(captured.counts),captured.snapshot).run();
  const saved = await env.DB.prepare('SELECT id,label,kind,created_at,counts_json,length(snapshot_json) AS size_bytes FROM app_backups WHERE id=?').bind(result.meta.last_row_id).first();
  return {id:saved.id,label:saved.label,kind:saved.kind,created_at:saved.created_at,counts:JSON.parse(saved.counts_json),size_bytes:saved.size_bytes};
}
async function restoreBackup(env, backupId) {
  await ensureBackupsTable(env);
  const selected=await env.DB.prepare('SELECT id,label,snapshot_json FROM app_backups WHERE id=?').bind(backupId).first();
  if(!selected)return error('No encontramos ese punto de recuperación.',404);
  let target;
  try { target=JSON.parse(selected.snapshot_json); } catch { return error('El punto de recuperación está dañado. No se modificó ningún dato.',409); }
  if(!validBackupData(target))return error('El punto de recuperación no es compatible o supera el límite seguro. No se modificó ningún dato.',409);

  let current;
  try { current=await captureAppData(env); } catch (cause) { return error(cause.message||'No se pudo guardar el estado actual. No se modificó ningún dato.',413); }
  const timestamp=new Date().toISOString();
  const safetyLabel=`Seguridad antes de restaurar · ${selected.label} · ${timestamp.slice(0,16).replace('T',' ')}`;
  const statements=[
    env.DB.prepare("INSERT INTO app_backups (label,kind,counts_json,snapshot_json,created_at) SELECT CASE WHEN snapshot=? THEN ? ELSE NULL END,'safety',?,snapshot,? FROM ("+snapshotSql+")").bind(current.snapshot,safetyLabel,JSON.stringify(current.counts),timestamp),
    env.DB.prepare('DELETE FROM payments'),
    env.DB.prepare('DELETE FROM jobs'),
    env.DB.prepare('DELETE FROM projects'),
    env.DB.prepare('DELETE FROM inventory'),
    env.DB.prepare('DELETE FROM clients')
  ];
  for(const table of backupOrder) {
    const rows=target.tables[table];
    const fields=backupSchemas[table];
    if(rows.length) statements.push(env.DB.prepare(`INSERT INTO ${table} (${fields.join(',')}) SELECT ${fields.map(field=>"json_extract(value,'$."+field+"')").join(',')} FROM json_each(?)`).bind(JSON.stringify(rows)));
  }
  // Restored provider states may be historical: never count them as confirmed without reconciliation.
  statements.push(env.DB.prepare("UPDATE payments SET status='Revisión requerida',paid_at='' WHERE provider='Mercado Pago'"));

  try {
    await env.DB.batch(statements);
    return json({ok:true,restoredId:selected.id,safetyLabel,message:'Se restauró el punto elegido. Se conservó el estado anterior. Los pagos de Mercado Pago requieren nueva conciliación.'});
  } catch (cause) {
    console.error('Backup restore failed:',cause);
    return error('No se pudo completar la restauración. La base de datos mantuvo su estado anterior.',409);
  }
}

const appWorker = {
  async fetch(request,env,ctx) {
    let response;
    if(['POST','PUT','PATCH'].includes(request.method)&&request.body){
      const reader=request.body.getReader(),chunks=[];let size=0;
      while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>1000000){await reader.cancel();response=error('La solicitud supera el tamaño permitido.',413);break;}chunks.push(value);}
      if(!response){const body=new Uint8Array(size);let offset=0;for(const chunk of chunks){body.set(chunk,offset);offset+=chunk.byteLength;}request=new Request(request,{body});}
    }
    if(!response)response=await appWorker.handleRequest(request,env,ctx);
    const headers=new Headers(response.headers);for(const [name,value]of Object.entries(securityHeaders))headers.set(name,value);
    return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
  },
  async scheduled(controller, env, ctx) {
    ctx.waitUntil((async () => {
      try {
        await ensureBackupsTable(env);
        const latest = await env.DB.prepare("SELECT created_at FROM app_backups WHERE kind='automatic' ORDER BY id DESC LIMIT 1").first();
        const sevenDays = 7 * 24 * 60 * 60 * 1000;
        const lastTime = latest ? Date.parse(latest.created_at) : NaN;
        if (Number.isFinite(lastTime) && Date.now() - lastTime < sevenDays) return;
        const backup = await createBackup(env, 'Copia automática semanal', 'automatic');
        console.log('Weekly backup saved:', backup.id);
      } catch (cause) {
        console.error('Weekly backup failed:', cause);
      }
    })());
  },
  async handleRequest(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/api/health' && request.method === 'GET') return json({ ok: true });
      if (url.pathname === '/api/capabilities' && request.method === 'GET') return json(getCapabilities(env));
      if (url.pathname === '/api/payments/webhook' && request.method === 'POST') return await handleWebhook(request, env);
      if (url.pathname === '/api/auth/status' && request.method === 'GET') return await authStatus(request,env);
      if (url.pathname === '/api/auth/setup' && request.method === 'POST') return await authSetup(request,env);
      if (url.pathname === '/api/auth/login' && request.method === 'POST') return await authLogin(request,env);
      if (url.pathname === '/api/auth/logout' && request.method === 'POST') {
        const user=await getSessionUser(request,env);
        if(user)await env.DB.prepare('UPDATE app_users SET session_version=session_version+1 WHERE id=? AND session_version=?').bind(user.id,user.session_version).run();
        return new Response(JSON.stringify({ok:true}),{headers:{'Content-Type':'application/json','Cache-Control':'no-store','Set-Cookie':'tp_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'+(url.protocol==='https:'?'; Secure':'')}});
      }
      const publicAuthRoutes=['/api/auth/status','/api/auth/setup','/api/auth/login','/api/auth/logout'];
      let authenticatedUser=null;
      if(url.pathname.startsWith('/api/')&&!publicAuthRoutes.includes(url.pathname)) {
        authenticatedUser=await getSessionUser(request,env);
        if(!authenticatedUser)return error((env.APP_SESSION_SECRET||'').length<32?'Configura APP_SESSION_SECRET en los secretos de Cloudflare.':'Inicia sesión para continuar.',(env.APP_SESSION_SECRET||'').length<32?503:401);
        if(authenticatedUser.must_change_password&&url.pathname!=='/api/auth/profile')return error('Cambia la contraseña temporal antes de continuar.',403);
      }
      const downloadMatch=url.pathname.match(/^\/api\/downloads\/(windows|macos|linux)$/);
      if(downloadMatch&&request.method==='GET'){
        const downloads={
          windows:{key:'servitec-pro-Windows (1).zip',filename:'ServiTec.Pro_Windows.zip'},
          macos:{key:'servitec-pro-macOS.zip',filename:'ServiTec.Pro_macOS.zip'},
          linux:{key:'servitec-pro-Linux (1).zip',filename:'ServiTec.Pro_Linux.zip'}
        };
        if(!env.DOWNLOADS)return error('El almacenamiento de descargas no está configurado.',503);
        const item=downloads[downloadMatch[1]];
        const object=await env.DOWNLOADS.get(item.key);
        if(!object)return error('El paquete solicitado no está disponible.',404);
        return new Response(object.body,{headers:{
          'Content-Type':'application/zip',
          'Content-Disposition':`attachment; filename="${item.filename}"`,
          'Content-Length':String(object.size),
          'Cache-Control':'private, no-store',
          'X-Content-Type-Options':'nosniff'
        }});
      }
      if(url.pathname==='/api/auth/profile'&&request.method==='GET')return json({username:authenticatedUser.username,avatar_data_url:authenticatedUser.avatar_data_url,must_change_password:Boolean(authenticatedUser.must_change_password)});
      if(url.pathname==='/api/auth/profile'&&request.method==='PUT')return await profileUpdate(request,env,authenticatedUser);
      const exportMatch=url.pathname.match(/^\/api\/backups\/(\d+)\/export$/);
      if(exportMatch&&request.method==='GET'){
        await ensureBackupsTable(env);const backup=await env.DB.prepare('SELECT snapshot_json FROM app_backups WHERE id=?').bind(Number(exportMatch[1])).first();
        if(!backup)return error('Copia no encontrada.',404);
        let data;try{data=JSON.parse(backup.snapshot_json);}catch{return error('Copia dañada.',409);}
        if(!validBackupData(data))return error('La copia no es restaurable.',409);
        return new Response(backup.snapshot_json,{headers:{'Content-Type':'application/json','Content-Disposition':'attachment; filename="ServiTec-respaldo-'+exportMatch[1]+'.json"','Cache-Control':'no-store'}});
      }
      if(url.pathname==='/api/backups/import'&&request.method==='POST'){
        let data;try{data=await request.json();}catch{return error('El archivo debe contener JSON válido.');}
        if(!validBackupData(data))return error('La copia no es válida o supera los límites seguros.',409);
        await ensureBackupsTable(env);const counts=Object.fromEntries(backupOrder.map(table=>[table,data.tables[table].length]));
        const result=await env.DB.prepare("INSERT INTO app_backups(label,kind,counts_json,snapshot_json) VALUES (?,'imported',?,?)").bind('Copia importada',JSON.stringify(counts),JSON.stringify(data)).run();
        return json({id:result.meta.last_row_id,message:'Copia importada y verificada. Puedes restaurarla desde la lista.'},201);
      }
      if(url.pathname==='/api/backups'&&request.method==='GET')return await listBackups(env);
      if(url.pathname==='/api/backups'&&request.method==='POST')return json(await createBackup(env),201);
      const restoreMatch=url.pathname.match(/^\/api\/backups\/(\d+)\/restore$/);
      if(restoreMatch&&request.method==='POST'){let body;try{body=await request.json();}catch{return error('Confirma la restauración para continuar.');}if(body.confirm!==true)return error('Confirma la restauración para continuar.');return await restoreBackup(env,Number(restoreMatch[1]));}
      if (url.pathname === '/api/dashboard' && request.method === 'GET') return await dashboard(env);
      if (url.pathname === '/api/income' && request.method === 'GET') return await incomeReport(env, request);

      const checkout = url.pathname.match(/^\/api\/payments\/(\d+)\/checkout$/);
      if (checkout && request.method === 'POST') return await createCheckout(request, env, Number(checkout[1]));

      const paymentRefresh = url.pathname.match(/^\/api\/payments\/(\d+)\/refresh$/);
      if (paymentRefresh && request.method === 'POST') return await refreshMercadoPagoPayment(env, Number(paymentRefresh[1]));
      const review = url.pathname.match(/^\/api\/payments\/(\d+)\/(review|recover)$/);
      if (review && ((review[2] === 'review' && request.method === 'GET') || (review[2] === 'recover' && request.method === 'POST'))) {
        const local = await env.DB.prepare('SELECT * FROM payments WHERE id=?').bind(Number(review[1])).first();
        if (!local) return error('Pago no encontrado.', 404);
        try {
          if (review[2] === 'review') return json(await reviewPayment(local, env.MERCADOPAGO_ACCESS_TOKEN));
          let body; try { body = await request.json(); } catch { return error('El cuerpo debe ser JSON válido.'); }
          const preference = await recoverPreference(local, env.MERCADOPAGO_ACCESS_TOKEN, body?.preferenceId);
          const result = await env.DB.prepare("UPDATE payments SET provider_preference_id=?,checkout_url=?,method='Mercado Pago' WHERE id=? AND provider_preference_id=? AND external_reference=? AND amount=? AND checkout_url=''").bind(preference.id, preference.checkout_url, local.id, local.provider_preference_id, local.external_reference, local.amount).run();
          if (!result.meta.changes) return error('El pago cambió durante la recuperación. Vuelve a consultar.', 409);
          return json({ message:'Enlace verificado y recuperado. No se creó un cobro nuevo.' });
        } catch (cause) { return error(cause.status ? cause.message : 'No se pudo comprobar Mercado Pago. El pago permanece sin cambios.', cause.status || 502); }
      }
      if (url.pathname.startsWith('/api/maintenance')) {
        const maintResp = await handleMaintenance(request, env, url);
        if (maintResp) return maintResp;
      }
      if (url.pathname.startsWith('/api/expenses')) {
        const expResp = await handleExpenses(request, env, url);
        if (expResp) return expResp;
      }
      if (url.pathname.startsWith('/api/quotes')) {
        const quoteResp = await handleQuotes(request, env, url);
        if (quoteResp) return quoteResp;
      }
      if (url.pathname === '/api/calendar' && request.method === 'GET') {
        return await handleCalendar(request, env, url);
      }
      if (/^\/api\/jobs\/\d+\/(parts(\/\d+)?|intake)$/.test(url.pathname)) {
        const jobExtraResp = await handleJobExtras(request, env, url);
        if (jobExtraResp) return jobExtraResp;
      }
      const match = url.pathname.match(/^\/api\/(clients|jobs|projects|inventory|payments)(?:\/(\d+))?$/);
      if (match) return await handleCollection(request, env, match[1], resources[match[1]], match[2] ? Number(match[2]) : null);
      if (url.pathname.startsWith('/api/')) return error('Ruta API no encontrada.', 404);
      return env.ASSETS.fetch(request);
    } catch (cause) {
      console.error('TecPhone Pro Worker error:', cause);
      if(cause.status)return error(cause.message,cause.status);
      const detail = String(cause?.message || '').replace(/\s+/g, ' ').trim().slice(0, 160);
      return error(detail ? `No se pudo completar la solicitud (${detail}).` : 'No se pudo completar la solicitud.', 500);
    }
  }
};


async function refreshMercadoPagoPayment(env, paymentId) {
  if (!env.MERCADOPAGO_ACCESS_TOKEN) return error('Configura el secreto MERCADOPAGO_ACCESS_TOKEN en Cloudflare.', 503);
  const local = await env.DB.prepare('SELECT * FROM payments WHERE id=?').bind(paymentId).first();
  if (!local) return error('Pago no encontrado.', 404);
  if (local.provider !== 'Mercado Pago' || !local.external_reference) return error('Este pago no tiene un link de Mercado Pago asociado.', 409);
  const params = new URLSearchParams({ external_reference: String(local.external_reference), sort: 'date_created', criteria: 'desc', limit: '20' });
  const response = await fetch('https://api.mercadopago.com/v1/payments/search?' + params, { headers: { Authorization: 'Bearer ' + env.MERCADOPAGO_ACCESS_TOKEN } });
  if (!response.ok) {
    console.error('Mercado Pago payment search failed:', response.status);
    return error('No se pudo consultar Mercado Pago. Comprueba el Access Token configurado en Cloudflare.', 502);
  }
  const result = await response.json();
  const decision = reconcile(local, result.results || [], Number(result.paging?.total || 0) > (result.results || []).length);
  if (!decision) return json({ status: local.status, updated: false, message: 'Mercado Pago aún no encuentra un pago válido para este link.' });
  const updated = await applyProviderDecision(env, local, decision);
  return json({ status: updated ? decision.status : local.status, updated, message: updated ? (decision.status === 'Revisión requerida' ? 'Hay reembolsos o intentos incompatibles. Revisa el cobro en Mercado Pago.' : 'Estado consultado: ' + decision.status + '.') : 'El pago cambió durante la consulta. Vuelve a consultar.' });
}

async function applyProviderDecision(env, local, decision) {
  const result = await env.DB.prepare('UPDATE payments SET status=?,provider_payment_id=?,paid_at=? WHERE id=? AND amount=? AND provider_payment_id=? AND status=? AND external_reference=?')
    .bind(decision.status, decision.id, decision.paidAt, local.id, local.amount, local.provider_payment_id, local.status, local.external_reference).run();
  return !!result.meta.changes;
}

export default appWorker;
