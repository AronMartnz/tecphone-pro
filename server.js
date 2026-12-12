const {attemptSql,attemptArgs,securityHeaders}=require('./auth-policy.cjs');
const { reconcile } = require('./payment-policy.cjs');
const { reviewPayment, recoverPreference } = require('./payment-review.cjs');
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { validateWrite, chileMonthKey } = require('./validation.cjs');
const backupContract = require('./backup-contract.cjs');

const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
  const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (match && process.env[match[1]] === undefined) process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
}
const Database = require('./sqlite-compat.cjs');

const app = express();
const port = Number(process.env.PORT) || 3000;
const dataDir = path.join(__dirname, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const db = new Database(path.join(dataDir, 'tecphone.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS clients (id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT DEFAULT '', email TEXT DEFAULT '', address TEXT DEFAULT '', notes TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS jobs (id INTEGER PRIMARY KEY, title TEXT NOT NULL, client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL, type TEXT DEFAULT 'Técnico', status TEXT DEFAULT 'Pendiente', priority TEXT DEFAULT 'Normal', description TEXT DEFAULT '', amount REAL DEFAULT 0, due_date TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL, client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL, status TEXT DEFAULT 'Activo', progress INTEGER DEFAULT 0, budget REAL DEFAULT 0, notes TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS inventory (id INTEGER PRIMARY KEY, name TEXT NOT NULL, sku TEXT DEFAULT '', quantity INTEGER DEFAULT 0, min_quantity INTEGER DEFAULT 2, unit_cost REAL DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS payments (id INTEGER PRIMARY KEY, job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL, client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL, description TEXT NOT NULL, amount REAL NOT NULL DEFAULT 0, method TEXT DEFAULT 'Transferencia', status TEXT DEFAULT 'Pendiente', paid_at TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS app_users (id INTEGER PRIMARY KEY CHECK(id=1), username TEXT NOT NULL UNIQUE, password_salt TEXT NOT NULL, password_hash TEXT NOT NULL, avatar_data_url TEXT NOT NULL DEFAULT '', session_version INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS auth_attempts (key TEXT PRIMARY KEY, window_started_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS app_backups (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'manual', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, counts_json TEXT NOT NULL, snapshot_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS maintenance_contracts (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL, company_name TEXT NOT NULL, contact_name TEXT DEFAULT '', contact_phone TEXT DEFAULT '', contact_email TEXT DEFAULT '', plan_name TEXT NOT NULL DEFAULT 'Plan Integral', monthly_fee INTEGER NOT NULL DEFAULT 0, start_date TEXT DEFAULT '', notes TEXT DEFAULT '', cf_label TEXT DEFAULT '', cf_description TEXT DEFAULT '', cf_account_id TEXT DEFAULT '', cf_worker_name TEXT DEFAULT '', cf_d1_id TEXT DEFAULT '', cf_api_token TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS maintenance_interventions (id INTEGER PRIMARY KEY AUTOINCREMENT, contract_id INTEGER NOT NULL REFERENCES maintenance_contracts(id) ON DELETE CASCADE, work_date TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'Soporte', description TEXT NOT NULL, duration_minutes INTEGER NOT NULL DEFAULT 60, backups_count INTEGER NOT NULL DEFAULT 0, notes TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS maintenance_charges (id INTEGER PRIMARY KEY AUTOINCREMENT, contract_id INTEGER NOT NULL REFERENCES maintenance_contracts(id) ON DELETE CASCADE, period TEXT NOT NULL, amount INTEGER NOT NULL DEFAULT 0, due_date TEXT NOT NULL, paid_amount INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'Pendiente', notes TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(contract_id, period));
CREATE TABLE IF NOT EXISTS maintenance_payments (id INTEGER PRIMARY KEY AUTOINCREMENT, charge_id INTEGER NOT NULL REFERENCES maintenance_charges(id) ON DELETE CASCADE, contract_id INTEGER NOT NULL REFERENCES maintenance_contracts(id) ON DELETE CASCADE, amount INTEGER NOT NULL DEFAULT 0, method TEXT NOT NULL DEFAULT 'Transferencia', paid_at TEXT NOT NULL, notes TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS maintenance_metrics (id INTEGER PRIMARY KEY AUTOINCREMENT, contract_id INTEGER NOT NULL REFERENCES maintenance_contracts(id) ON DELETE CASCADE, period TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'manual', requests INTEGER NOT NULL DEFAULT 0, worker_errors INTEGER NOT NULL DEFAULT 0, d1_rows_read INTEGER NOT NULL DEFAULT 0, d1_rows_written INTEGER NOT NULL DEFAULT 0, d1_read_queries INTEGER NOT NULL DEFAULT 0, d1_write_queries INTEGER NOT NULL DEFAULT 0, d1_storage_mb REAL NOT NULL DEFAULT 0, days_collected INTEGER NOT NULL DEFAULT 0, days_expected INTEGER NOT NULL DEFAULT 0, last_measured_at TEXT DEFAULT '', note TEXT DEFAULT '', UNIQUE(contract_id, period));
CREATE TABLE IF NOT EXISTS expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, description TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'Repuestos', amount INTEGER NOT NULL DEFAULT 0, expense_date TEXT NOT NULL, method TEXT NOT NULL DEFAULT 'Transferencia', notes TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS job_parts (id INTEGER PRIMARY KEY AUTOINCREMENT, job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE, inventory_id INTEGER REFERENCES inventory(id) ON DELETE SET NULL, part_name TEXT NOT NULL, quantity INTEGER NOT NULL DEFAULT 1, unit_cost INTEGER NOT NULL DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS job_intake (job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE, device_model TEXT DEFAULT '', device_serial TEXT DEFAULT '', accessories TEXT DEFAULT '', checklist_json TEXT DEFAULT '[]', warranty_days INTEGER NOT NULL DEFAULT 30, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS quotes (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL, title TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'Técnico', description TEXT DEFAULT '', amount INTEGER NOT NULL DEFAULT 0, valid_until TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'Borrador', converted_target TEXT DEFAULT '', notes TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
`);
const userColumns = new Set(db.prepare('PRAGMA table_info(app_users)').all().map(c => c.name));
if (!userColumns.has('must_change_password')) db.exec('ALTER TABLE app_users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0');
const paymentColumns = new Set(db.prepare('PRAGMA table_info(payments)').all().map(c => c.name));
for (const [column, sqlType] of Object.entries({ provider: "TEXT DEFAULT ''", provider_preference_id: "TEXT DEFAULT ''", provider_payment_id: "TEXT DEFAULT ''", checkout_url: "TEXT DEFAULT ''", external_reference: "TEXT DEFAULT ''" })) {
  if (!paymentColumns.has(column)) db.exec(`ALTER TABLE payments ADD COLUMN ${column} ${sqlType}`);
}
if (process.env.SERVITEC_DEMO_MODE==='true' && !db.prepare('SELECT count(*) AS n FROM clients').get().n) {
  const seed = db.transaction(() => {
    const c = db.prepare('INSERT INTO clients (name,phone,email,address) VALUES (?,?,?,?)').run('Cliente de ejemplo', '+56 9 1234 5678', 'cliente@ejemplo.cl', 'Santiago');
    db.prepare('INSERT INTO jobs (title,client_id,type,status,priority,description,amount,due_date) VALUES (?,?,?,?,?,?,?,?)').run('Diagnóstico notebook', c.lastInsertRowid, 'Técnico', 'En progreso', 'Alta', 'Revisión y mantenimiento preventivo.', 35000, new Date(Date.now()+86400000*2).toISOString().slice(0,10));
    db.prepare('INSERT INTO projects (name,client_id,status,progress,budget,notes) VALUES (?,?,?,?,?,?)').run('Sitio web corporativo', c.lastInsertRowid, 'Activo', 65, 480000, 'Diseño y desarrollo frontend.');
    db.prepare('INSERT INTO inventory (name,sku,quantity,min_quantity,unit_cost) VALUES (?,?,?,?,?)').run('Cable USB-C', 'ACC-001', 3, 2, 4500);
    db.prepare('INSERT INTO payments (client_id,description,amount,method,status) VALUES (?,?,?,?,?)').run(c.lastInsertRowid, 'Abono mantenimiento', 20000, 'Transferencia', 'Pagado');
  }); seed();
}
if (!db.prepare('SELECT count(*) AS n FROM maintenance_contracts').get().n && (process.env.SERVITEC_DEMO_MODE==='true' || db.prepare('SELECT count(*) AS n FROM clients').get().n > 0)) {
  const seedMaint = db.transaction(() => {
    const c = db.prepare(`INSERT INTO maintenance_contracts (company_name,contact_name,contact_phone,contact_email,plan_name,monthly_fee,start_date,notes,cf_label,cf_description)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run('Corssen Logística', 'Daniel', '+56 9 8412 3300', 'daniel@corssenlogistica.cl', 'Plan Integral', 65000, '2026-11-01', 'Mensualidad fija. Las horas y el consumo se informan como detalle del servicio.', 'Cloudflare de Corssen', 'Solicitudes, errores y base de datos del sistema de flota');
    const cid = c.lastInsertRowid;
    db.prepare('INSERT INTO maintenance_interventions (contract_id,work_date,category,description,duration_minutes,backups_count) VALUES (?,?,?,?,?,?)').run(cid, '2026-11-08', 'Soporte', 'Ajustes iniciales y monitoreo de flota', 240, 0);
    db.prepare('INSERT INTO maintenance_interventions (contract_id,work_date,category,description,duration_minutes,backups_count) VALUES (?,?,?,?,?,?)').run(cid, '2026-11-15', 'Mantención', 'Optimización de consultas D1', 180, 0);
    db.prepare('INSERT INTO maintenance_interventions (contract_id,work_date,category,description,duration_minutes,backups_count) VALUES (?,?,?,?,?,?)').run(cid, '2026-11-22', 'Infraestructura', 'Revisión de Worker y SSL', 180, 0);
    db.prepare('INSERT INTO maintenance_interventions (contract_id,work_date,category,description,duration_minutes,backups_count) VALUES (?,?,?,?,?,?)').run(cid, '2026-11-28', 'Soporte', 'Asistencia a usuarios', 120, 0);
    db.prepare('INSERT INTO maintenance_interventions (contract_id,work_date,category,description,duration_minutes,backups_count) VALUES (?,?,?,?,?,?)').run(cid, '2026-12-04', 'Soporte', 'Mantención', 180, 0);
    const ch = db.prepare('INSERT INTO maintenance_charges (contract_id,period,amount,due_date,paid_amount,status) VALUES (?,?,?,?,?,?)').run(cid, '2026-11', 65000, '2026-11-30', 65000, 'Pagado');
    db.prepare('INSERT INTO maintenance_payments (charge_id,contract_id,amount,method,paid_at) VALUES (?,?,?,?,?)').run(ch.lastInsertRowid, cid, 65000, 'Transferencia', '2026-11-27');
    db.prepare(`INSERT INTO maintenance_metrics (contract_id,period,source,requests,worker_errors,d1_rows_read,d1_rows_written,d1_read_queries,d1_write_queries,d1_storage_mb,days_collected,days_expected,last_measured_at,note)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(cid, '2026-12', 'manual', 18420, 0, 142500, 9320, 41200, 3810, 4.2, 9, 9, '2026-12-10', 'Medición registrada del período en curso.');
  });
  seedMaint();
}
if (!db.prepare('SELECT count(*) AS n FROM expenses').get().n && (process.env.SERVITEC_DEMO_MODE==='true' || db.prepare('SELECT count(*) AS n FROM clients').get().n > 0)) {
  const today = new Date().toISOString().slice(0, 10);
  const monthPrefix = chileMonthKey();
  const seedExtra = db.transaction(() => {
    db.prepare('INSERT INTO expenses (description,category,amount,expense_date,method,notes) VALUES (?,?,?,?,?,?)').run('Compra pantallas y baterías proveedor', 'Repuestos', 145000, `${monthPrefix}-04`, 'Transferencia', 'Reposición stock móvil');
    db.prepare('INSERT INTO expenses (description,category,amount,expense_date,method,notes) VALUES (?,?,?,?,?,?)').run('Internet fibra taller y telefonía', 'Servicios', 32990, `${monthPrefix}-02`, 'Tarjeta', 'Plan mensual oficina');
    const firstClient = db.prepare('SELECT id FROM clients ORDER BY id LIMIT 1').get();
    db.prepare('INSERT INTO quotes (client_id,title,type,description,amount,valid_until,status,notes) VALUES (?,?,?,?,?,?,?,?)').run(firstClient?.id || null, 'Cambio de módulo + limpieza térmica', 'Técnico', 'Incluye repuesto original, pasta térmica y garantía 90 días.', 78000, new Date(Date.now() + 86400000 * 10).toISOString().slice(0, 10), 'Enviada', 'Pendiente confirmación del cliente.');
    db.prepare('INSERT INTO quotes (client_id,title,type,description,amount,valid_until,status,notes) VALUES (?,?,?,?,?,?,?,?)').run(firstClient?.id || null, 'Sitio web + carrito de pedidos', 'Programación', 'Diseño responsivo, formulario WhatsApp y panel de gestión.', 420000, today, 'Aprobada', 'Listo para convertir a proyecto.');
  });
  seedExtra();
}
if(process.env.APP_TRUST_PROXY)app.set('trust proxy',process.env.APP_TRUST_PROXY.split(',').map(value=>value.trim()));
app.use((req,res,next)=>{res.set(securityHeaders);if(req.path.startsWith('/api/'))res.set('Cache-Control','no-store');next();});
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));
const publicBaseUrl = (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, '');
const mpAccessToken = process.env.MERCADOPAGO_ACCESS_TOKEN || '';
const mpWebhookSecret = process.env.MERCADOPAGO_WEBHOOK_SECRET || '';
const appSetupKey = process.env.APP_SETUP_KEY || '';
const appSessionSecret = process.env.APP_SESSION_SECRET || '';

function usernameIsValid(value) { return typeof value === 'string' && /^[A-Za-z0-9_.-]{3,30}$/.test(value); }
function safeEqual(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function requestIsHttps(req) { return Boolean(req.secure || req.get('x-forwarded-proto') === 'https'); }
function cookieOptions(req) { const isHttps = requestIsHttps(req); return { httpOnly: true, sameSite: isHttps ? 'none' : 'lax', secure: isHttps, ...(isHttps ? { partitioned: true } : {}), path: '/', maxAge: 30 * 24 * 60 * 60 * 1000 }; }
async function passwordHash(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = await new Promise((resolve, reject) => crypto.pbkdf2(password, Buffer.from(salt, 'hex'), 210000, 32, 'sha256', (err, result) => err ? reject(err) : resolve(result.toString('hex'))));
  return { salt, hash };
}
function createSession(user) {
  const payload = Buffer.from(JSON.stringify({id:user.id, version:user.session_version, exp:Date.now()+30*24*60*60*1000})).toString('base64url');
  const signature = crypto.createHmac('sha256', appSessionSecret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}
function sessionUser(req) {
  const token = (req.get('cookie') || '').split(';').map(v=>v.trim()).find(v=>v.startsWith('tp_session='))?.slice('tp_session='.length);
  if (!token || !appSessionSecret || appSessionSecret.length < 32) return null;
  try {
    const [payload, signature] = decodeURIComponent(token).split('.');
    const expected = crypto.createHmac('sha256', appSessionSecret).update(payload).digest();
    const received = Buffer.from(signature, 'base64url');
    if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) return null;
    const session = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (session.id!==1 || !Number.isSafeInteger(session.version) || !Number.isFinite(session.exp) || session.exp < Date.now()) return null;
    const user = db.prepare('SELECT id, username, avatar_data_url, session_version, must_change_password FROM app_users WHERE id=?').get(session.id);
    return user && user.session_version === session.version ? user : null;
  } catch { return null; }
}
function sendSession(req, res, user) { res.cookie('tp_session', createSession(user), cookieOptions(req)); }
function loginAttemptKey(req) { return crypto.createHmac('sha256',appSessionSecret).update(req.ip||'unknown').digest('hex'); }
function loginIsBlocked(key) { const row=db.prepare('SELECT locked_until FROM auth_attempts WHERE key=?').get(key); return Boolean(row&&row.locked_until>Date.now()); }
function reserveLoginAttempt(key) {
  if(loginIsBlocked(key))return false;
  db.prepare(attemptSql).run(...attemptArgs(key,Date.now()));
  return db.prepare('SELECT attempts FROM auth_attempts WHERE key=?').get(key).attempts<=5;
}

app.get('/api/auth/status', (req,res) => {
  const user = db.prepare('SELECT id, username, avatar_data_url, session_version, must_change_password FROM app_users WHERE id=1').get();
  const session = user ? sessionUser(req) : null;
  const capabilities = { income: true, backups: true, downloads: false, paymentRefresh: true, projectPayments: false };
  res.set('Cache-Control','no-store').json({ setupRequired: !user, setupAvailable: Boolean(appSetupKey && appSessionSecret.length >= 32), authenticated: Boolean(session), user: session ? {username:session.username,avatar_data_url:session.avatar_data_url,must_change_password:Boolean(session.must_change_password)} : undefined, capabilities });
});
app.post('/api/auth/setup', async (req,res) => {
  if (!appSetupKey || appSessionSecret.length < 32) return res.status(503).json({error:'Configura APP_SETUP_KEY y APP_SESSION_SECRET en .env antes de crear la cuenta.'});
  if (db.prepare('SELECT id FROM app_users LIMIT 1').get()) return res.status(409).json({error:'La cuenta inicial ya fue creada. Inicia sesión.'});
  const {setupKey,username,password}=req.body||{};
  const cleanUsername = typeof username === 'string' ? username.trim() : '';
  if(!reserveLoginAttempt('setup:'+loginAttemptKey(req)))return res.status(429).json({error:'Demasiados intentos de instalación. Espera 15 minutos.'});
  if (!safeEqual(setupKey||'',appSetupKey)) return res.status(401).json({error:'Clave de instalación incorrecta.'});
  if (!usernameIsValid(cleanUsername)) return res.status(400).json({error:'El nombre de usuario debe tener 3–30 caracteres: letras, números, punto, guion o guion bajo.'});
  if (typeof password!=='string'||password.length<8||password.length>200) return res.status(400).json({error:'La contraseña debe tener entre 8 y 200 caracteres.'});
  const credentials=await passwordHash(password);
  try {
    db.prepare('INSERT INTO app_users (id,username,password_salt,password_hash) VALUES (1,?,?,?)').run(cleanUsername,credentials.salt,credentials.hash);
    sendSession(req,res,db.prepare('SELECT id, username, avatar_data_url, session_version, must_change_password FROM app_users WHERE id=1').get());
    res.status(201).json({ok:true});
  } catch (error) { res.status(409).json({error:'No se pudo crear la cuenta. Comprueba que el usuario esté disponible.'}); }
});
app.post('/api/auth/login', async (req,res) => {
  if (appSessionSecret.length < 32) return res.status(503).json({error:'APP_SESSION_SECRET no está configurado correctamente.'});
  const attemptKey=loginAttemptKey(req); if(!reserveLoginAttempt(attemptKey))return res.status(429).json({error:'Demasiados intentos. Espera 15 minutos e inténtalo de nuevo.'});
  const {username,password}=req.body||{};
  const cleanUsername = typeof username === 'string' ? username.trim() : '';
  if(typeof password!=='string'||password.length>200||!cleanUsername||cleanUsername.length>30)return res.status(400).json({error:'Los datos de acceso no son válidos.'});
  const user=db.prepare('SELECT * FROM app_users WHERE id=1').get();
  if (!user || cleanUsername.toLowerCase()!==user.username.toLowerCase()) {return res.status(401).json({error:'Usuario o contraseña incorrectos.'});}
  const credentials=await passwordHash(password,user.password_salt);
  if (!safeEqual(credentials.hash,user.password_hash)) {return res.status(401).json({error:'Usuario o contraseña incorrectos.'});}
  db.prepare('DELETE FROM auth_attempts WHERE key=?').run(attemptKey);
  sendSession(req,res,user); res.set('Cache-Control','no-store').json({ok:true,user:{username:user.username,avatar_data_url:user.avatar_data_url,must_change_password:Boolean(user.must_change_password)}});
});
app.post('/api/auth/logout', (req,res)=>{const user=sessionUser(req);if(user)db.prepare('UPDATE app_users SET session_version=session_version+1 WHERE id=? AND session_version=?').run(user.id,user.session_version);const isHttps=requestIsHttps(req);res.clearCookie('tp_session',{httpOnly:true,sameSite:isHttps?'none':'lax',secure:isHttps,...(isHttps?{partitioned:true}:{}),path:'/'});res.json({ok:true});});
app.get('/api/capabilities', (req,res)=>res.set('Cache-Control','no-store').json({income:true,backups:true,downloads:false,paymentRefresh:true,projectPayments:false}));

app.use('/api', (req,res,next) => {
  if (['/health','/payments/webhook','/auth/status','/auth/login','/auth/setup','/auth/logout'].includes(req.path)) return next();
  const user=sessionUser(req);
  if (!user) return res.status(appSessionSecret.length<32?503:401).json({error:appSessionSecret.length<32?'Configura APP_SESSION_SECRET en .env.':'Inicia sesión para continuar.'});
  if (user.must_change_password && req.path !== '/auth/profile') return res.status(403).json({error:'Cambia la contraseña temporal antes de continuar.'});
  req.authUser=user; next();
});

app.get('/api/auth/profile',(req,res)=>res.set('Cache-Control','no-store').json({username:req.authUser.username,avatar_data_url:req.authUser.avatar_data_url,must_change_password:Boolean(req.authUser.must_change_password)}));
app.put('/api/auth/profile',async(req,res)=>{
  const {username,currentPassword,newPassword,avatarDataUrl}=req.body||{};
  if (!usernameIsValid(username)) return res.status(400).json({error:'El nombre de usuario debe tener 3–30 caracteres: letras, números, punto, guion o guion bajo.'});
  const user=db.prepare('SELECT * FROM app_users WHERE id=1').get();
  if(typeof currentPassword!=='string'||currentPassword.length>200)return res.status(400).json({error:'La contraseña actual no es válida.'});
  const current=await passwordHash(currentPassword,user.password_salt);
  if (!safeEqual(current.hash,user.password_hash)) return res.status(401).json({error:'La contraseña actual no es correcta.'});
  if (newPassword && (typeof newPassword!=='string'||newPassword.length<8||newPassword.length>200)) return res.status(400).json({error:'La nueva contraseña debe tener entre 8 y 200 caracteres.'});
  if (avatarDataUrl && (typeof avatarDataUrl!=='string'||avatarDataUrl.length>350000||!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(avatarDataUrl))) return res.status(400).json({error:'La foto debe ser JPEG, PNG o WebP y no superar el tamaño permitido.'});
  const existing=db.prepare('SELECT id FROM app_users WHERE lower(username)=lower(?) AND id<>1').get(username);
  if (existing) return res.status(409).json({error:'Ese nombre de usuario ya está en uso.'});
  const credentials=newPassword?await passwordHash(newPassword):{salt:user.password_salt,hash:user.password_hash};
  const avatar=req.body.removeAvatar?'':avatarDataUrl||user.avatar_data_url||'';
  if (user.must_change_password && !newPassword) return res.status(400).json({error:'Debes elegir una contraseña nueva para completar el primer acceso.'});
  db.prepare('UPDATE app_users SET username=?,password_salt=?,password_hash=?,avatar_data_url=?,must_change_password=CASE WHEN ?<>0 THEN 0 ELSE must_change_password END,session_version=session_version+1 WHERE id=1')
    .run(username,credentials.salt,credentials.hash,avatar,newPassword?1:0);
  const updated=db.prepare('SELECT id, username, avatar_data_url, session_version, must_change_password FROM app_users WHERE id=1').get();
  sendSession(req,res,updated); res.set('Cache-Control','no-store').json({ok:true,user:{username:updated.username,avatar_data_url:updated.avatar_data_url}});
});

function captureAppSnapshot() {
  const row = db.prepare(backupContract.snapshotSql).get();
  const parsed = JSON.parse(row.snapshot);
  if (!backupContract.valid(parsed)) {
    const err = new Error('El respaldo no es restaurable: revisa datos, máximo 2.500 registros y 850.000 bytes. No se cambió ningún dato.');
    err.status = 413;
    throw err;
  }
  const counts = Object.fromEntries(backupContract.order.map(table => [table, parsed.tables[table].length]));
  return { snapshot: row.snapshot, counts };
}

app.get('/api/backups', (req, res) => {
  const rows = db.prepare('SELECT id, label, kind, created_at, counts_json, length(snapshot_json) AS size_bytes FROM app_backups ORDER BY id DESC LIMIT 100').all();
  res.json(rows.map(row => ({ id: row.id, label: row.label, kind: row.kind, created_at: row.created_at, counts: JSON.parse(row.counts_json), size_bytes: row.size_bytes })));
});

app.post('/api/backups', (req, res) => {
  try {
    const captured = captureAppSnapshot();
    const result = db.prepare('INSERT INTO app_backups (label, kind, counts_json, snapshot_json) VALUES (?, ?, ?, ?)').run('Copia manual', 'manual', JSON.stringify(captured.counts), captured.snapshot);
    const saved = db.prepare('SELECT id, label, kind, created_at, counts_json, length(snapshot_json) AS size_bytes FROM app_backups WHERE id = ?').get(result.lastInsertRowid);
    res.status(201).json({ id: saved.id, label: saved.label, kind: saved.kind, created_at: saved.created_at, counts: JSON.parse(saved.counts_json), size_bytes: saved.size_bytes });
  } catch (cause) {
    res.status(cause.status || 409).json({ error: cause.message || 'No se pudo crear la copia de seguridad.' });
  }
});

app.get('/api/backups/:id/export', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Identificador de copia no válido.' });
  const backup = db.prepare('SELECT snapshot_json FROM app_backups WHERE id = ?').get(id);
  if (!backup) return res.status(404).json({ error: 'Copia no encontrada.' });
  let parsed;
  try { parsed = JSON.parse(backup.snapshot_json); } catch { return res.status(409).json({ error: 'Copia dañada.' }); }
  if (!backupContract.valid(parsed)) return res.status(409).json({ error: 'La copia no es restaurable.' });
  res.set({
    'Content-Type': 'application/json',
    'Content-Disposition': `attachment; filename="ServiTec-respaldo-${id}.json"`,
    'Cache-Control': 'no-store'
  }).send(backup.snapshot_json);
});

app.post('/api/backups/import', (req, res) => {
  const snapshot = req.body;
  if (!backupContract.valid(snapshot)) return res.status(409).json({ error: 'La copia no es válida o supera los límites seguros.' });
  const counts = Object.fromEntries(backupContract.order.map(table => [table, snapshot.tables[table].length]));
  const result = db.prepare("INSERT INTO app_backups (label, kind, counts_json, snapshot_json) VALUES (?, 'imported', ?, ?)").run('Copia importada', JSON.stringify(counts), JSON.stringify(snapshot));
  res.status(201).json({ id: result.lastInsertRowid, message: 'Copia importada y verificada. Puedes restaurarla desde la lista.' });
});

app.post('/api/backups/:id/restore', (req, res) => {
  if (req.body?.confirm !== true) return res.status(400).json({ error: 'Confirma la restauración para continuar.' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Identificador de copia no válido.' });
  const selected = db.prepare('SELECT id, label, snapshot_json FROM app_backups WHERE id = ?').get(id);
  if (!selected) return res.status(404).json({ error: 'No encontramos ese punto de recuperación.' });
  let target;
  try { target = JSON.parse(selected.snapshot_json); } catch { return res.status(409).json({ error: 'El punto de recuperación está dañado. No se modificó ningún dato.' }); }
  if (!backupContract.valid(target)) return res.status(409).json({ error: 'El punto de recuperación no es compatible o supera el límite seguro. No se modificó ningún dato.' });

  let current;
  try { current = captureAppSnapshot(); } catch (cause) { return res.status(cause.status || 413).json({ error: cause.message || 'No se pudo guardar el estado actual. No se modificó ningún dato.' }); }

  const timestamp = new Date().toISOString();
  const safetyLabel = `Seguridad antes de restaurar · ${selected.label} · ${timestamp.slice(0, 16).replace('T', ' ')}`;

  try {
    const runRestore = db.transaction(() => {
      db.prepare("INSERT INTO app_backups (label, kind, counts_json, snapshot_json, created_at) VALUES (?, 'safety', ?, ?, ?)").run(safetyLabel, JSON.stringify(current.counts), current.snapshot, timestamp);
      for (const table of ['payments', 'jobs', 'projects', 'inventory', 'clients']) {
        db.prepare(`DELETE FROM ${table}`).run();
      }
      for (const table of backupContract.order) {
        const fields = backupContract.schemas[table];
        const insertStmt = db.prepare(`INSERT INTO ${table} (${fields.join(',')}) VALUES (${fields.map(f => `@${f}`).join(',')})`);
        for (const row of target.tables[table]) {
          insertStmt.run(row);
        }
      }
      db.prepare("UPDATE payments SET status='Revisión requerida', paid_at='' WHERE provider='Mercado Pago'").run();
    });
    runRestore();
    res.json({ ok: true, restoredId: selected.id, safetyLabel, message: 'Se restauró el punto elegido y se guardó una copia de seguridad del estado anterior.' });
  } catch (cause) {
    console.error('Backup restore failed:', cause);
    res.status(409).json({ error: 'No se pudo completar la restauración. La base de datos mantuvo su estado anterior.' });
  }
});

function verifyMercadoPagoSignature(req, dataId) {
  if (!mpWebhookSecret) return false;
  const signature = req.get('x-signature') || '';
  const requestId = req.get('x-request-id') || '';
  const parts = Object.fromEntries(signature.split(',').map(item => item.trim().split('=')));
  if (!parts.ts || !parts.v1 || !dataId || !requestId) return false;
  const manifest = `id:${String(dataId).toLowerCase()};request-id:${requestId};ts:${parts.ts};`;
  const expected = crypto.createHmac('sha256', mpWebhookSecret).update(manifest).digest('hex');
  const received = Buffer.from(parts.v1, 'hex');
  const calculated = Buffer.from(expected, 'hex');
  return received.length === calculated.length && crypto.timingSafeEqual(received, calculated);
}

app.post('/api/payments/:id/checkout', async (req, res) => {
  try {
    if (!mpAccessToken) return res.status(503).json({ error: 'Configura MERCADOPAGO_ACCESS_TOKEN en el archivo .env para habilitar los links de pago.' });
    if (!publicBaseUrl || (!publicBaseUrl.startsWith('https://') && !/^http:\/\/localhost(:\d+)?$/.test(publicBaseUrl))) return res.status(503).json({ error: 'Configura PUBLIC_BASE_URL con la dirección HTTPS pública de esta app.' });
    const payment = db.prepare(`SELECT payments.*, clients.name AS client_name, clients.email AS client_email, jobs.title AS job_title
      FROM payments LEFT JOIN clients ON clients.id=payments.client_id LEFT JOIN jobs ON jobs.id=payments.job_id WHERE payments.id=?`).get(req.params.id);
    if (!payment) return res.status(404).json({ error: 'Pago no encontrado.' });
    if (payment.status === 'Pagado') return res.status(409).json({ error: 'Este pago ya está marcado como pagado.' });
    if (payment.checkout_url) return res.json({ id: payment.id, checkout_url: payment.checkout_url, preference_id: payment.provider_preference_id });
    if (!Number.isSafeInteger(payment.amount) || payment.amount <= 0) return res.status(409).json({ error: 'El importe debe ser un entero positivo en CLP.' });
    if (payment.provider_preference_id) return res.status(409).json({ error: 'Hay una creación de enlace pendiente de revisión.' });
    const reservation = 'creating:' + crypto.randomUUID();
    const reference = payment.external_reference || 'servitec-payment:' + crypto.randomUUID();
    const reserved = db.prepare("UPDATE payments SET provider='Mercado Pago',provider_preference_id=?,external_reference=? WHERE id=? AND amount=? AND status=? AND provider_preference_id='' AND checkout_url=''").run(reservation, reference, payment.id, payment.amount, payment.status);
    if (!reserved.changes) return res.status(409).json({ error: 'El pago cambió o ya se está generando su enlace.' });
    const response = await fetch('https://api.mercadopago.com/checkout/preferences', {
      method: 'POST', headers: { Authorization: `Bearer ${mpAccessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [{ id: String(payment.id), title: payment.description, description: payment.job_title || 'Servicio técnico', quantity: 1, currency_id: 'CLP', unit_price: Number(payment.amount) }],
        payer: payment.client_email ? { email: payment.client_email } : undefined,
        external_reference: reference,
        notification_url: `${publicBaseUrl}/api/payments/webhook?source_news=webhooks`,
        back_urls: { success: `${publicBaseUrl}/?payment=success`, failure: `${publicBaseUrl}/?payment=failure`, pending: `${publicBaseUrl}/?payment=pending` },
        auto_return: 'approved', metadata: { tecphone_payment_id: payment.id }
      })
    });
    const preference = await response.json();
    if (!response.ok) {
      if (response.status >= 400 && response.status < 500) db.prepare('UPDATE payments SET provider=?,provider_preference_id=? WHERE id=? AND provider_preference_id=?').run(payment.provider, '', payment.id, reservation);
      console.error('Mercado Pago preference error:', response.status);
      return res.status(502).json({ error: 'Mercado Pago no pudo crear el link. Revisa las credenciales y los datos del pago.' });
    }
    if (!preference.id || typeof preference.init_point !== 'string' || !preference.init_point.startsWith('https://')) return res.status(502).json({ error: 'Respuesta de enlace incompleta; requiere revisión antes de reintentar.' });
    db.prepare(`UPDATE payments SET provider='Mercado Pago', provider_preference_id=?, checkout_url=?, external_reference=?, method='Mercado Pago'
      WHERE id=? AND provider_preference_id=?`).run(String(preference.id), preference.init_point, reference, payment.id, reservation);
    res.status(201).json({ id: payment.id, checkout_url: preference.init_point, preference_id: preference.id });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'No se pudo crear el link de pago.' });
  }
});

app.post('/api/payments/webhook', async (req, res) => {
  const type = req.query.type || req.body?.type;
  const dataId = req.query['data.id'] || req.body?.data?.id;
  if (type !== 'payment' || !dataId) return res.sendStatus(200);
  if (!verifyMercadoPagoSignature(req, dataId)) return res.status(401).json({ error: 'Firma de notificación no válida.' });
  try {
    const response = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(dataId)}`, { headers: { Authorization: `Bearer ${mpAccessToken}` } });
    if (!response.ok) return res.sendStatus(502);
    const detail = await response.json();
    if (String(detail.id) !== String(dataId)) return res.sendStatus(502);
    const local = db.prepare("SELECT * FROM payments WHERE provider='Mercado Pago' AND external_reference=?").get(String(detail.external_reference || ''));
    const decision = local && reconcile(local, [detail]);
    if (decision) db.prepare('UPDATE payments SET status=?,provider_payment_id=?,paid_at=? WHERE id=? AND amount=? AND provider_payment_id=? AND status=? AND external_reference=?').run(decision.status, decision.id, decision.paidAt, local.id, local.amount, local.provider_payment_id, local.status, local.external_reference);
    return res.sendStatus(200);
  } catch (error) {
    console.error('Mercado Pago webhook error:', error);
    return res.sendStatus(500);
  }
});
app.get('/api/payments/:id/review', async (req,res) => {
  res.set('Cache-Control','no-store');
  const local = db.prepare('SELECT * FROM payments WHERE id=?').get(req.params.id);
  if (!local) return res.status(404).json({ error:'Pago no encontrado.' });
  try { res.json(await reviewPayment(local,mpAccessToken)); } catch (cause) { res.status(cause.status || 502).json({ error:cause.status ? cause.message : 'No se pudo comprobar Mercado Pago. El pago permanece sin cambios.' }); }
});
app.post('/api/payments/:id/refresh', async (req,res) => {
  const local = db.prepare('SELECT * FROM payments WHERE id=?').get(req.params.id);
  if (!local) return res.status(404).json({ error:'Pago no encontrado.' });
  try {
    const { decision } = await reviewPayment(local,mpAccessToken);
    if (!decision) return res.json({ updated:false,status:local.status,message:'No hay un pago válido para esta referencia.' });
    const result=db.prepare('UPDATE payments SET status=?,provider_payment_id=?,paid_at=? WHERE id=? AND amount=? AND provider_payment_id=? AND status=? AND external_reference=?').run(decision.status,decision.id,decision.paidAt,local.id,local.amount,local.provider_payment_id,local.status,local.external_reference);
    res.json({ updated:!!result.changes,status:result.changes ? decision.status : local.status,message:result.changes ? 'Estado consultado: ' + decision.status + '.' : 'El pago cambió durante la consulta. Vuelve a consultar.' });
  } catch (cause) { res.status(cause.status || 502).json({ error:cause.status ? cause.message : 'No se pudo comprobar Mercado Pago. El pago permanece sin cambios.' }); }
});
app.post('/api/payments/:id/recover', async (req,res) => {
  const local = db.prepare('SELECT * FROM payments WHERE id=?').get(req.params.id);
  if (!local) return res.status(404).json({ error:'Pago no encontrado.' });
  try {
    const preference=await recoverPreference(local,mpAccessToken,req.body?.preferenceId);
    const result=db.prepare("UPDATE payments SET provider_preference_id=?,checkout_url=?,method='Mercado Pago' WHERE id=? AND provider_preference_id=? AND external_reference=? AND amount=? AND checkout_url=''").run(preference.id,preference.checkout_url,local.id,local.provider_preference_id,local.external_reference,local.amount);
    if (!result.changes) return res.status(409).json({ error:'El pago cambió durante la recuperación. Vuelve a consultar.' });
    res.json({ message:'Enlace verificado y recuperado. No se creó un cobro nuevo.' });
  } catch (cause) { res.status(cause.status || 502).json({ error:cause.status ? cause.message : 'No se pudo comprobar Mercado Pago. El pago permanece sin cambios.' }); }
});
const resources = {
  clients: { fields: ['name','phone','email','address','notes'], required: ['name'] },
  jobs: { fields: ['title','client_id','type','status','priority','description','amount','due_date'], required: ['title'] },
  projects: { fields: ['name','client_id','status','progress','budget','notes'], required: ['name'] },
  inventory: { fields: ['name','sku','quantity','min_quantity','unit_cost'], required: ['name'] },
  payments: { fields: ['job_id','client_id','description','amount','method','status','paid_at'], required: ['description','amount'] }
};
for (const [table, schema] of Object.entries(resources)) {
  app.get(`/api/${table}`, (req,res) => {
    const q = (req.query.q || '').trim();
    const cols = schema.fields.filter(f => !f.endsWith('_id') && !['amount','budget','quantity','progress','min_quantity','unit_cost'].includes(f));
    const where = q ? `WHERE ${cols.map(f=>`CAST(${table}.${f} AS TEXT) LIKE @q`).join(' OR ')}` : '';
    const joins = table === 'jobs'
      ? ' LEFT JOIN clients ON clients.id = jobs.client_id LEFT JOIN job_intake ON job_intake.job_id = jobs.id'
      : table === 'projects' ? ' LEFT JOIN clients ON clients.id = projects.client_id'
      : table === 'payments' ? ' LEFT JOIN clients ON clients.id = payments.client_id LEFT JOIN jobs ON jobs.id = payments.job_id' : '';
    const extras = table === 'jobs'
      ? ", clients.name AS client_name, clients.phone AS client_phone, clients.email AS client_email, clients.address AS client_address, COALESCE(job_intake.device_model,'') AS device_model, COALESCE(job_intake.device_serial,'') AS device_serial, COALESCE(job_intake.accessories,'') AS accessories, COALESCE(job_intake.checklist_json,'[]') AS checklist_json, COALESCE(job_intake.warranty_days,30) AS warranty_days, COALESCE((SELECT sum(jp.quantity*jp.unit_cost) FROM job_parts jp WHERE jp.job_id=jobs.id),0) AS parts_cost, COALESCE((SELECT sum(jp.quantity) FROM job_parts jp WHERE jp.job_id=jobs.id),0) AS parts_count"
      : table === 'projects' ? ', clients.name AS client_name'
      : table === 'payments' ? ', clients.name AS client_name, clients.phone AS client_phone, clients.email AS client_email, clients.address AS client_address, jobs.title AS job_title, payments.checkout_url, payments.provider' : '';
    const orderBy = table === 'payments'
      ? "CASE WHEN COALESCE(payments.paid_at,'')<>'' THEN payments.paid_at ELSE substr(COALESCE(payments.created_at,''),1,10) END DESC, payments.id DESC"
      : `${table}.id DESC`;
    res.json(db.prepare(`SELECT ${table}.*${extras} FROM ${table}${joins} ${where} ORDER BY ${orderBy}`).all(q ? {q:`%${q}%`} : {}));
  });
  app.post(`/api/${table}`, (req,res) => {
    const checked = validateWrite(table, req.body);
    if (checked.error) return res.status(checked.status || 400).json({error:checked.error});
    for (const reference of checked.references) if (!db.prepare(`SELECT id FROM ${reference.table} WHERE id=?`).get(reference.id)) return res.status(400).json({error:`La asociación ${reference.field} no existe.`});
    const fields = Object.keys(checked.data);
    const result = db.prepare(`INSERT INTO ${table} (${fields.join(',')}) VALUES (${fields.map(f=>`@${f}`).join(',')})`).run(checked.data);
    res.status(201).json(db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(result.lastInsertRowid));
  });
  app.put(`/api/${table}/:id`, (req,res) => {
    const previous = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(req.params.id);
    if (!previous) return res.status(404).json({error:'Registro no encontrado.'});
    const checked = validateWrite(table, req.body, previous);
    if (checked.error) return res.status(checked.status || 400).json({error:checked.error});
    for (const reference of checked.references) if (!db.prepare(`SELECT id FROM ${reference.table} WHERE id=?`).get(reference.id)) return res.status(400).json({error:`La asociación ${reference.field} no existe.`});
    const fields = Object.keys(checked.data);
    if (!fields.length) return res.json(previous);
    const result = db.prepare(`UPDATE ${table} SET ${fields.map(f=>`${f}=@${f}`).join(',')} WHERE id=@id`).run({...checked.data,id:req.params.id});
    if(!result.changes) return res.status(404).json({error:'Registro no encontrado.'});
    res.json(db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(req.params.id));
  });
  app.delete(`/api/${table}/:id`, (req,res) => {
    if (table === 'payments' && db.prepare('SELECT provider FROM payments WHERE id=?').get(req.params.id)?.provider === 'Mercado Pago') return res.status(409).json({ error: 'Un pago asociado a Mercado Pago debe conservarse para conciliar sus notificaciones.' });
    const result = db.prepare(`DELETE FROM ${table} WHERE id=?`).run(req.params.id);
    result.changes ? res.status(204).end() : res.status(404).json({error:'Registro no encontrado.'});
  });
}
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
function chileTodayKey(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(value);
  return `${parts.find(part => part.type === 'year').value}-${parts.find(part => part.type === 'month').value}-${parts.find(part => part.type === 'day').value}`;
}
function sanitizeContract(row) {
  if (!row) return null;
  const { cf_api_token, ...safe } = row;
  return { ...safe, cf_configured: Boolean(cf_api_token && cf_api_token.trim()) };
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

app.get('/api/maintenance', (req, res) => {
  const contracts = db.prepare(`SELECT mc.*, c.name AS linked_client_name FROM maintenance_contracts mc LEFT JOIN clients c ON c.id = mc.client_id ORDER BY mc.company_name COLLATE NOCASE ASC, mc.id ASC`).all().map(sanitizeContract);
  const requestedId = Number(req.query.contractId);
  const active = (Number.isSafeInteger(requestedId) && contracts.find(c => c.id === requestedId)) || contracts[0] || null;
  const period = validPeriod(req.query.period) ? req.query.period : chileMonthKey();
  if (!active) {
    return res.json({ contracts: [], activeContract: null, period, previousPeriod: prevPeriod(period), summary: null, interventions: [], categories: {}, charges: [], payments: [], metric: null, periods: [period] });
  }
  const previous = prevPeriod(period);
  const interventions = db.prepare(`SELECT * FROM maintenance_interventions WHERE contract_id=? AND substr(work_date,1,7)=? ORDER BY work_date DESC, id DESC`).all(active.id, period);
  const prevStats = db.prepare(`SELECT count(*) AS count, COALESCE(sum(duration_minutes),0) AS minutes, COALESCE(sum(backups_count),0) AS backups FROM maintenance_interventions WHERE contract_id=? AND substr(work_date,1,7)=?`).get(active.id, previous);
  const curMinutes = interventions.reduce((sum, item) => sum + (Number(item.duration_minutes) || 0), 0);
  const curBackups = interventions.reduce((sum, item) => sum + (Number(item.backups_count) || 0), 0);
  const categories = {};
  for (const item of interventions) categories[item.category] = (categories[item.category] || 0) + 1;
  const charges = db.prepare(`SELECT * FROM maintenance_charges WHERE contract_id=? ORDER BY period DESC, id DESC`).all(active.id);
  const payments = db.prepare(`SELECT mp.*, mc.period FROM maintenance_payments mp LEFT JOIN maintenance_charges mc ON mc.id = mp.charge_id WHERE mp.contract_id=? ORDER BY mp.paid_at DESC, mp.id DESC`).all(active.id);
  const periodCharge = charges.find(c => c.period === period) || null;
  const metric = db.prepare(`SELECT * FROM maintenance_metrics WHERE contract_id=? AND period=?`).get(active.id, period) || null;
  const periodSet = new Set([chileMonthKey(), period, previous]);
  for (const r of db.prepare(`SELECT DISTINCT substr(work_date,1,7) AS p FROM maintenance_interventions WHERE contract_id=?`).all(active.id)) if (validPeriod(r.p)) periodSet.add(r.p);
  for (const ch of charges) if (validPeriod(ch.period)) periodSet.add(ch.period);
  const periods = [...periodSet].sort().reverse();
  res.json({
    contracts,
    activeContract: active,
    period,
    previousPeriod: previous,
    periods,
    summary: {
      interventionsCount: interventions.length,
      interventionsDelta: interventions.length - (Number(prevStats.count) || 0),
      minutesTotal: curMinutes,
      minutesDelta: curMinutes - (Number(prevStats.minutes) || 0),
      backupsCount: curBackups,
      backupsDelta: curBackups - (Number(prevStats.backups) || 0),
      chargeAmount: periodCharge ? periodCharge.amount : active.monthly_fee,
      chargeStatus: periodCharge ? periodCharge.status : 'Sin emitir',
      periodCharge,
    },
    interventions,
    categories,
    charges,
    payments,
    metric,
  });
});

app.post('/api/maintenance/contracts', (req, res) => {
  const b = req.body || {};
  const company_name = typeof b.company_name === 'string' ? b.company_name.trim() : '';
  if (!company_name || company_name.length > 200) return res.status(400).json({ error: 'El nombre de la empresa o cliente es obligatorio.' });
  const monthly_fee = Number(b.monthly_fee ?? 0);
  if (!Number.isSafeInteger(monthly_fee) || monthly_fee < 0) return res.status(400).json({ error: 'La mensualidad debe ser un entero positivo en CLP.' });
  const start_date = typeof b.start_date === 'string' ? b.start_date.trim() : '';
  if (!validIsoDate(start_date)) return res.status(400).json({ error: 'La fecha de inicio no es válida.' });
  const client_id = b.client_id === null || b.client_id === '' || b.client_id === undefined ? null : Number(b.client_id);
  if (client_id !== null && (!Number.isSafeInteger(client_id) || client_id < 1 || !db.prepare('SELECT id FROM clients WHERE id=?').get(client_id))) {
    return res.status(400).json({ error: 'El cliente asociado no existe.' });
  }
  const contact_email = typeof b.contact_email === 'string' ? b.contact_email.trim() : '';
  if (contact_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact_email)) return res.status(400).json({ error: 'El correo de contacto no es válido.' });
  const result = db.prepare(`INSERT INTO maintenance_contracts (client_id,company_name,contact_name,contact_phone,contact_email,plan_name,monthly_fee,start_date,notes,cf_label,cf_description,cf_account_id,cf_worker_name,cf_d1_id,cf_api_token)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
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
  );
  res.status(201).json(sanitizeContract(db.prepare('SELECT * FROM maintenance_contracts WHERE id=?').get(result.lastInsertRowid)));
});

app.put('/api/maintenance/contracts/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Contrato no válido.' });
  const prev = db.prepare('SELECT * FROM maintenance_contracts WHERE id=?').get(id);
  if (!prev) return res.status(404).json({ error: 'Contrato no encontrado.' });
  const b = req.body || {};
  const company_name = Object.hasOwn(b, 'company_name') ? String(b.company_name || '').trim() : prev.company_name;
  if (!company_name || company_name.length > 200) return res.status(400).json({ error: 'El nombre de la empresa o cliente es obligatorio.' });
  const monthly_fee = Object.hasOwn(b, 'monthly_fee') ? Number(b.monthly_fee) : prev.monthly_fee;
  if (!Number.isSafeInteger(monthly_fee) || monthly_fee < 0) return res.status(400).json({ error: 'La mensualidad debe ser un entero positivo en CLP.' });
  const start_date = Object.hasOwn(b, 'start_date') ? String(b.start_date || '').trim() : prev.start_date;
  if (!validIsoDate(start_date)) return res.status(400).json({ error: 'La fecha de inicio no es válida.' });
  const contact_email = Object.hasOwn(b, 'contact_email') ? String(b.contact_email || '').trim() : prev.contact_email;
  if (contact_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact_email)) return res.status(400).json({ error: 'El correo de contacto no es válido.' });
  const cf_api_token = Object.hasOwn(b, 'cf_api_token')
    ? (String(b.cf_api_token || '').trim() || (b.clear_cf_token ? '' : prev.cf_api_token))
    : prev.cf_api_token;
  db.prepare(`UPDATE maintenance_contracts SET company_name=?,contact_name=?,contact_phone=?,contact_email=?,plan_name=?,monthly_fee=?,start_date=?,notes=?,cf_label=?,cf_description=?,cf_account_id=?,cf_worker_name=?,cf_d1_id=?,cf_api_token=? WHERE id=?`).run(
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
  );
  res.json(sanitizeContract(db.prepare('SELECT * FROM maintenance_contracts WHERE id=?').get(id)));
});

app.delete('/api/maintenance/contracts/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Contrato no válido.' });
  const r = db.prepare('DELETE FROM maintenance_contracts WHERE id=?').run(id);
  r.changes ? res.status(204).end() : res.status(404).json({ error: 'Contrato no encontrado.' });
});

app.post('/api/maintenance/interventions', (req, res) => {
  const b = req.body || {};
  const contract_id = Number(b.contract_id);
  if (!Number.isSafeInteger(contract_id) || !db.prepare('SELECT id FROM maintenance_contracts WHERE id=?').get(contract_id)) {
    return res.status(400).json({ error: 'Selecciona un contrato válido.' });
  }
  const work_date = String(b.work_date || '').trim();
  if (!work_date || !validIsoDate(work_date)) return res.status(400).json({ error: 'La fecha de intervención no es válida.' });
  const category = String(b.category || 'Soporte').trim();
  if (!['Soporte', 'Mantención', 'Respaldo', 'Infraestructura', 'Otro'].includes(category)) {
    return res.status(400).json({ error: 'La categoría no es válida.' });
  }
  const description = String(b.description || '').trim();
  if (!description || description.length > 500) return res.status(400).json({ error: 'Describe brevemente la intervención.' });
  const duration_minutes = Number(b.duration_minutes ?? 60);
  if (!Number.isSafeInteger(duration_minutes) || duration_minutes < 0 || duration_minutes > 100000) {
    return res.status(400).json({ error: 'La duración debe ser un entero positivo en minutos.' });
  }
  const backups_count = Number(b.backups_count ?? (category === 'Respaldo' ? 1 : 0));
  if (!Number.isSafeInteger(backups_count) || backups_count < 0 || backups_count > 1000) {
    return res.status(400).json({ error: 'Cantidad de respaldos no válida.' });
  }
  const r = db.prepare('INSERT INTO maintenance_interventions (contract_id,work_date,category,description,duration_minutes,backups_count,notes) VALUES (?,?,?,?,?,?,?)')
    .run(contract_id, work_date, category, description, duration_minutes, backups_count, String(b.notes || '').slice(0, 2000));
  res.status(201).json(db.prepare('SELECT * FROM maintenance_interventions WHERE id=?').get(r.lastInsertRowid));
});

app.put('/api/maintenance/interventions/:id', (req, res) => {
  const id = Number(req.params.id);
  const prev = Number.isSafeInteger(id) && db.prepare('SELECT * FROM maintenance_interventions WHERE id=?').get(id);
  if (!prev) return res.status(404).json({ error: 'Intervención no encontrada.' });
  const b = req.body || {};
  const work_date = Object.hasOwn(b, 'work_date') ? String(b.work_date || '').trim() : prev.work_date;
  if (!work_date || !validIsoDate(work_date)) return res.status(400).json({ error: 'La fecha de intervención no es válida.' });
  const category = Object.hasOwn(b, 'category') ? String(b.category || '').trim() : prev.category;
  if (!['Soporte', 'Mantención', 'Respaldo', 'Infraestructura', 'Otro'].includes(category)) return res.status(400).json({ error: 'La categoría no es válida.' });
  const description = Object.hasOwn(b, 'description') ? String(b.description || '').trim() : prev.description;
  if (!description || description.length > 500) return res.status(400).json({ error: 'La descripción es obligatoria.' });
  const duration_minutes = Object.hasOwn(b, 'duration_minutes') ? Number(b.duration_minutes) : prev.duration_minutes;
  if (!Number.isSafeInteger(duration_minutes) || duration_minutes < 0 || duration_minutes > 100000) return res.status(400).json({ error: 'Duración no válida.' });
  const backups_count = Object.hasOwn(b, 'backups_count') ? Number(b.backups_count) : prev.backups_count;
  if (!Number.isSafeInteger(backups_count) || backups_count < 0 || backups_count > 1000) return res.status(400).json({ error: 'Respaldos no válidos.' });
  db.prepare('UPDATE maintenance_interventions SET work_date=?,category=?,description=?,duration_minutes=?,backups_count=?,notes=? WHERE id=?')
    .run(work_date, category, description, duration_minutes, backups_count, Object.hasOwn(b, 'notes') ? String(b.notes || '').slice(0, 2000) : prev.notes, id);
  res.json(db.prepare('SELECT * FROM maintenance_interventions WHERE id=?').get(id));
});

app.delete('/api/maintenance/interventions/:id', (req, res) => {
  const id = Number(req.params.id);
  const r = Number.isSafeInteger(id) ? db.prepare('DELETE FROM maintenance_interventions WHERE id=?').run(id) : { changes: 0 };
  r.changes ? res.status(204).end() : res.status(404).json({ error: 'Intervención no encontrada.' });
});

app.post('/api/maintenance/charges', (req, res) => {
  const b = req.body || {};
  const contract_id = Number(b.contract_id);
  const contract = Number.isSafeInteger(contract_id) && db.prepare('SELECT * FROM maintenance_contracts WHERE id=?').get(contract_id);
  if (!contract) return res.status(400).json({ error: 'Contrato no encontrado.' });
  const period = String(b.period || '').trim();
  if (!validPeriod(period)) return res.status(400).json({ error: 'El período debe tener formato YYYY-MM.' });
  const existing = db.prepare('SELECT id FROM maintenance_charges WHERE contract_id=? AND period=?').get(contract_id, period);
  if (existing) return res.status(409).json({ error: `Ya existe un cobro generado para ${period}.` });
  const amount = Number(b.amount ?? contract.monthly_fee);
  if (!Number.isSafeInteger(amount) || amount < 0) return res.status(400).json({ error: 'El monto debe ser un entero positivo en CLP.' });
  const due_date = String(b.due_date || endOfMonthDate(period)).trim();
  if (!due_date || !validIsoDate(due_date)) return res.status(400).json({ error: 'La fecha de vencimiento no es válida.' });
  const r = db.prepare('INSERT INTO maintenance_charges (contract_id,period,amount,due_date,paid_amount,status,notes) VALUES (?,?,?,?,?,?,?)')
    .run(contract_id, period, amount, due_date, 0, amount === 0 ? 'Pagado' : 'Pendiente', String(b.notes || '').slice(0, 500));
  res.status(201).json(db.prepare('SELECT * FROM maintenance_charges WHERE id=?').get(r.lastInsertRowid));
});

app.delete('/api/maintenance/charges/:id', (req, res) => {
  const id = Number(req.params.id);
  const charge = Number.isSafeInteger(id) && db.prepare('SELECT * FROM maintenance_charges WHERE id=?').get(id);
  if (!charge) return res.status(404).json({ error: 'Cobro no encontrado.' });
  if (charge.paid_amount > 0) return res.status(409).json({ error: 'No puedes eliminar un cobro que ya tiene pagos registrados.' });
  db.prepare('DELETE FROM maintenance_charges WHERE id=?').run(id);
  res.status(204).end();
});

app.post('/api/maintenance/charges/:id/payments', (req, res) => {
  const chargeId = Number(req.params.id);
  const charge = Number.isSafeInteger(chargeId) && db.prepare('SELECT * FROM maintenance_charges WHERE id=?').get(chargeId);
  if (!charge) return res.status(404).json({ error: 'Cobro no encontrado.' });
  const b = req.body || {};
  const remaining = Math.max(0, charge.amount - charge.paid_amount);
  const amount = Number(b.amount ?? remaining);
  if (!Number.isSafeInteger(amount) || amount < 1) return res.status(400).json({ error: 'El monto pagado debe ser mayor a cero.' });
  if (charge.paid_amount + amount > charge.amount) return res.status(409).json({ error: 'El pago supera el saldo pendiente de este cobro.' });
  const method = String(b.method || 'Transferencia').trim();
  if (!['Transferencia', 'Efectivo', 'Tarjeta', 'Otro'].includes(method)) return res.status(400).json({ error: 'Método de pago no válido.' });
  const paid_at = String(b.paid_at || new Date().toISOString().slice(0, 10)).trim();
  if (!paid_at || !validIsoDate(paid_at)) return res.status(400).json({ error: 'La fecha de pago no es válida.' });
  const tx = db.transaction(() => {
    const pay = db.prepare('INSERT INTO maintenance_payments (charge_id,contract_id,amount,method,paid_at,notes) VALUES (?,?,?,?,?,?)')
      .run(charge.id, charge.contract_id, amount, method, paid_at, String(b.notes || '').slice(0, 500));
    const newPaid = charge.paid_amount + amount;
    const status = newPaid >= charge.amount ? 'Pagado' : 'Parcial';
    db.prepare('UPDATE maintenance_charges SET paid_amount=?, status=? WHERE id=?').run(newPaid, status, charge.id);
    return db.prepare('SELECT * FROM maintenance_payments WHERE id=?').get(pay.lastInsertRowid);
  });
  res.status(201).json(tx());
});

app.put('/api/maintenance/metrics', (req, res) => {
  const b = req.body || {};
  const contract_id = Number(b.contract_id);
  if (!Number.isSafeInteger(contract_id) || !db.prepare('SELECT id FROM maintenance_contracts WHERE id=?').get(contract_id)) {
    return res.status(400).json({ error: 'Contrato no válido.' });
  }
  const period = String(b.period || '').trim();
  if (!validPeriod(period)) return res.status(400).json({ error: 'Período no válido.' });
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
    return res.status(400).json({ error: 'Revisa los valores numéricos de la medición.' });
  }
  const last_measured_at = String(b.last_measured_at || new Date().toISOString().slice(0, 10)).trim();
  if (!validIsoDate(last_measured_at)) return res.status(400).json({ error: 'La fecha de medición no es válida.' });
  const existingMetric = db.prepare('SELECT d1_storage_mb FROM maintenance_metrics WHERE contract_id=? AND period=? LIMIT 1').get(contract_id, period);
  if (existingMetric) {
    db.prepare(`UPDATE maintenance_metrics SET source='manual', requests=?, worker_errors=?, d1_rows_read=?, d1_rows_written=?, d1_read_queries=?, d1_write_queries=?, d1_storage_mb=?, days_collected=?, days_expected=?, last_measured_at=?, note=? WHERE contract_id=? AND period=?`)
      .run(requests, worker_errors, d1_rows_read, d1_rows_written, d1_read_queries, d1_write_queries, d1_storage_mb, days_collected, days_expected, last_measured_at, String(b.note || '').slice(0, 500), contract_id, period);
  } else {
    db.prepare(`INSERT INTO maintenance_metrics (contract_id,period,source,requests,worker_errors,d1_rows_read,d1_rows_written,d1_read_queries,d1_write_queries,d1_storage_mb,days_collected,days_expected,last_measured_at,note)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(contract_id, period, 'manual', requests, worker_errors, d1_rows_read, d1_rows_written, d1_read_queries, d1_write_queries, d1_storage_mb, days_collected, days_expected, last_measured_at, String(b.note || '').slice(0, 500));
  }
  res.json(db.prepare('SELECT * FROM maintenance_metrics WHERE contract_id=? AND period=? LIMIT 1').get(contract_id, period));
});

app.post('/api/maintenance/contracts/:id/metrics/check', async (req, res) => {
  const id = Number(req.params.id);
  const contract = Number.isSafeInteger(id) && db.prepare('SELECT * FROM maintenance_contracts WHERE id=?').get(id);
  if (!contract) return res.status(404).json({ error: 'Contrato no encontrado.' });
  const period = validPeriod(req.body?.period) ? req.body.period : chileMonthKey();
  const cfAccountId = String(contract.cf_account_id || process.env.CF_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID || '').replace(/[\r\n"']+/g, '').trim();
  const cfApiToken = String(contract.cf_api_token || process.env.CF_API_TOKEN || process.env.CLOUDFLARE_API_TOKEN || '').replace(/[\r\n]+/g, '').replace(/^Bearer\s+/i, '').trim();
  if (!cfApiToken || !cfAccountId) {
    const existing = db.prepare('SELECT * FROM maintenance_metrics WHERE contract_id=? AND period=?').get(id, period);
    if (existing) {
      return res.json({ source: existing.source, metric: existing, message: 'Mostrando la última medición guardada. Configura Account ID y Token en el contrato para consultar Cloudflare en vivo.' });
    }
    return res.status(400).json({ error: 'Configura el Account ID y el Token de Cloudflare en el contrato o registra una medición manual.' });
  }
  const cfWorkerName = normalizeCfWorkerName(contract.cf_worker_name || process.env.CF_WORKER_NAME || process.env.CLOUDFLARE_WORKER_NAME);
  const cfD1Id = String(contract.cf_d1_id || process.env.CF_D1_ID || process.env.CLOUDFLARE_D1_ID || '').replace(/[\r\n"']+/g, '').trim();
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
  } catch (err) {
    console.error('Cloudflare check failed:', err?.message || err);
    const safeDetail = String(err?.message || '').replaceAll(cfApiToken, '[redacted]').slice(0, 140);
    return res.status(502).json({ error: `No se pudo conectar con Cloudflare${safeDetail ? ` (${safeDetail})` : '.'}` });
  }

  if (!workerOutcome.ok && !d1Outcome.ok) {
    const rawErr = [workerOutcome.error, d1Outcome.error].filter((v, i, a) => v && a.indexOf(v) === i).join(' · ');
    const retentionHint = period !== chileMonthKey() && /time|date|range|retention|limit|days|window/i.test(rawErr)
      ? ` (Cloudflare Analytics solo conserva ~31 días hacia atrás; prueba consultar en ${chileMonthKey()}).`
      : '';
    return res.status(502).json({ error: (rawErr || 'Cloudflare rechazó la consulta. Verifica Account ID y permisos del token.') + retentionHint });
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

  const existing = db.prepare('SELECT d1_storage_mb FROM maintenance_metrics WHERE contract_id=? AND period=? LIMIT 1').get(id, period);
  const finalStorage = d1_storage_mb > 0 ? d1_storage_mb : Number(existing?.d1_storage_mb || 0);
  if (existing) {
    db.prepare(`UPDATE maintenance_metrics SET source='cloudflare', requests=?, worker_errors=?, d1_rows_read=?, d1_rows_written=?, d1_read_queries=?, d1_write_queries=?, d1_storage_mb=?, days_collected=?, days_expected=?, last_measured_at=?, note=? WHERE contract_id=? AND period=?`)
      .run(requests, worker_errors, d1_rows_read, d1_rows_written, d1_read_queries, d1_write_queries, finalStorage, daysElapsed, daysElapsed, today, note, id, period);
  } else {
    db.prepare(`INSERT INTO maintenance_metrics (contract_id,period,source,requests,worker_errors,d1_rows_read,d1_rows_written,d1_read_queries,d1_write_queries,d1_storage_mb,days_collected,days_expected,last_measured_at,note)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, period, 'cloudflare', requests, worker_errors, d1_rows_read, d1_rows_written, d1_read_queries, d1_write_queries, finalStorage, daysElapsed, daysElapsed, today, note);
  }
  const metric = db.prepare('SELECT * FROM maintenance_metrics WHERE contract_id=? AND period=? LIMIT 1').get(id, period);
  const message = (!workerOutcome.ok || !d1Outcome.ok)
    ? `Métricas actualizadas parcialmente (${!d1Outcome.ok ? `D1: ${d1Outcome.error}` : `Worker: ${workerOutcome.error}`}).`
    : 'Métricas actualizadas desde Cloudflare.';
  res.json({ source: 'cloudflare', metric, message });
});

app.get('/api/maintenance/contracts/:id/export', (req, res) => {
  const id = Number(req.params.id);
  const contract = Number.isSafeInteger(id) && db.prepare('SELECT * FROM maintenance_contracts WHERE id=?').get(id);
  if (!contract) return res.status(404).json({ error: 'Contrato no encontrado.' });
  const payload = {
    exported_at: new Date().toISOString(),
    contract: sanitizeContract(contract),
    interventions: db.prepare('SELECT * FROM maintenance_interventions WHERE contract_id=? ORDER BY work_date DESC').all(id),
    charges: db.prepare('SELECT * FROM maintenance_charges WHERE contract_id=? ORDER BY period DESC').all(id),
    payments: db.prepare('SELECT * FROM maintenance_payments WHERE contract_id=? ORDER BY paid_at DESC').all(id),
    metrics: db.prepare('SELECT * FROM maintenance_metrics WHERE contract_id=? ORDER BY period DESC').all(id),
  };
  res.set({
    'Content-Type': 'application/json',
    'Content-Disposition': `attachment; filename="Mantenimiento-${id}-${new Date().toISOString().slice(0, 10)}.json"`,
    'Cache-Control': 'no-store'
  }).send(JSON.stringify(payload, null, 2));
});

const EXPENSE_CATEGORIES = ['Repuestos', 'Arriendo', 'Servicios', 'Herramientas', 'Traslado', 'Marketing', 'Otro'];
const EXPENSE_METHODS = ['Transferencia', 'Efectivo', 'Tarjeta', 'Otro'];
const QUOTE_TYPES = ['Técnico', 'Programación', 'Instalación', 'Mantención', 'Otro'];
const QUOTE_STATUSES = ['Borrador', 'Enviada', 'Aprobada', 'Rechazada', 'Convertida'];

app.get('/api/expenses', (req, res) => {
  const q = (req.query.q || '').trim();
  const month = req.query.month || 'all';
  if (typeof month !== 'string' || (month !== 'all' && !validPeriod(month))) {
    return res.status(400).json({ error: 'El mes seleccionado no es válido.' });
  }
  const clauses = [];
  const params = {};
  if (q) {
    clauses.push('(description LIKE @q OR category LIKE @q OR method LIKE @q OR notes LIKE @q)');
    params.q = `%${q}%`;
  }
  if (month !== 'all') {
    clauses.push("substr(expense_date,1,7)=@month");
    params.month = month;
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  res.json(db.prepare(`SELECT * FROM expenses ${where} ORDER BY expense_date DESC, id DESC`).all(params));
});

app.post('/api/expenses', (req, res) => {
  const b = req.body || {};
  const description = typeof b.description === 'string' ? b.description.trim() : '';
  if (!description || description.length > 200) return res.status(400).json({ error: 'La descripción del gasto es obligatoria.' });
  const category = typeof b.category === 'string' ? b.category.trim() : 'Repuestos';
  if (!EXPENSE_CATEGORIES.includes(category)) return res.status(400).json({ error: 'La categoría del gasto no es válida.' });
  const amount = Number(b.amount);
  if (!Number.isSafeInteger(amount) || amount < 0) return res.status(400).json({ error: 'El monto debe ser un número entero positivo en CLP.' });
  const expense_date = String(b.expense_date || new Date().toISOString().slice(0, 10)).trim();
  if (!expense_date || !validIsoDate(expense_date)) return res.status(400).json({ error: 'La fecha del gasto no es válida.' });
  const method = typeof b.method === 'string' ? b.method.trim() : 'Transferencia';
  if (!EXPENSE_METHODS.includes(method)) return res.status(400).json({ error: 'El método de pago no es válido.' });
  const r = db.prepare('INSERT INTO expenses (description,category,amount,expense_date,method,notes) VALUES (?,?,?,?,?,?)')
    .run(description, category, amount, expense_date, method, String(b.notes || '').slice(0, 2000));
  res.status(201).json(db.prepare('SELECT * FROM expenses WHERE id=?').get(r.lastInsertRowid));
});

app.put('/api/expenses/:id', (req, res) => {
  const id = Number(req.params.id);
  const prev = Number.isSafeInteger(id) && db.prepare('SELECT * FROM expenses WHERE id=?').get(id);
  if (!prev) return res.status(404).json({ error: 'Gasto no encontrado.' });
  const b = req.body || {};
  const description = Object.hasOwn(b, 'description') ? String(b.description || '').trim() : prev.description;
  if (!description || description.length > 200) return res.status(400).json({ error: 'La descripción del gasto es obligatoria.' });
  const category = Object.hasOwn(b, 'category') ? String(b.category || '').trim() : prev.category;
  if (!EXPENSE_CATEGORIES.includes(category)) return res.status(400).json({ error: 'Categoría no válida.' });
  const amount = Object.hasOwn(b, 'amount') ? Number(b.amount) : prev.amount;
  if (!Number.isSafeInteger(amount) || amount < 0) return res.status(400).json({ error: 'Monto no válido.' });
  const expense_date = Object.hasOwn(b, 'expense_date') ? String(b.expense_date || '').trim() : prev.expense_date;
  if (!expense_date || !validIsoDate(expense_date)) return res.status(400).json({ error: 'Fecha no válida.' });
  const method = Object.hasOwn(b, 'method') ? String(b.method || '').trim() : prev.method;
  if (!EXPENSE_METHODS.includes(method)) return res.status(400).json({ error: 'Método no válido.' });
  db.prepare('UPDATE expenses SET description=?,category=?,amount=?,expense_date=?,method=?,notes=? WHERE id=?')
    .run(description, category, amount, expense_date, method, Object.hasOwn(b, 'notes') ? String(b.notes || '').slice(0, 2000) : prev.notes, id);
  res.json(db.prepare('SELECT * FROM expenses WHERE id=?').get(id));
});

app.delete('/api/expenses/:id', (req, res) => {
  const id = Number(req.params.id);
  const r = Number.isSafeInteger(id) ? db.prepare('DELETE FROM expenses WHERE id=?').run(id) : { changes: 0 };
  r.changes ? res.status(204).end() : res.status(404).json({ error: 'Gasto no encontrado.' });
});

app.get('/api/jobs/:id/parts', (req, res) => {
  const jobId = Number(req.params.id);
  if (!Number.isSafeInteger(jobId) || !db.prepare('SELECT id FROM jobs WHERE id=?').get(jobId)) {
    return res.status(404).json({ error: 'Orden no encontrada.' });
  }
  const parts = db.prepare('SELECT * FROM job_parts WHERE job_id=? ORDER BY id DESC').all(jobId);
  const totalPartsCost = parts.reduce((sum, p) => sum + (Number(p.quantity) * Number(p.unit_cost)), 0);
  res.json({ parts, totalPartsCost });
});

app.post('/api/jobs/:id/parts', (req, res) => {
  const jobId = Number(req.params.id);
  if (!Number.isSafeInteger(jobId) || !db.prepare('SELECT id FROM jobs WHERE id=?').get(jobId)) {
    return res.status(404).json({ error: 'Orden no encontrada.' });
  }
  const b = req.body || {};
  const inventoryId = Number(b.inventory_id);
  const quantity = Number(b.quantity ?? 1);
  if (!Number.isSafeInteger(inventoryId) || inventoryId < 1) return res.status(400).json({ error: 'Selecciona un artículo del inventario.' });
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000) return res.status(400).json({ error: 'La cantidad debe ser un entero entre 1 y 1000.' });
  const tx = db.transaction(() => {
    const item = db.prepare('SELECT * FROM inventory WHERE id=?').get(inventoryId);
    if (!item) { const e = new Error('El artículo no existe en inventario.'); e.status = 404; throw e; }
    if (item.quantity < quantity) { const e = new Error(`Stock insuficiente para ${item.name} (disponible: ${item.quantity}).`); e.status = 409; throw e; }
    db.prepare('UPDATE inventory SET quantity = quantity - ? WHERE id=? AND quantity >= ?').run(quantity, item.id, quantity);
    const ins = db.prepare('INSERT INTO job_parts (job_id,inventory_id,part_name,quantity,unit_cost) VALUES (?,?,?,?,?)')
      .run(jobId, item.id, item.name, quantity, Math.round(Number(item.unit_cost) || 0));
    return db.prepare('SELECT * FROM job_parts WHERE id=?').get(ins.lastInsertRowid);
  });
  try {
    res.status(201).json(tx());
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

app.delete('/api/jobs/:id/parts/:partId', (req, res) => {
  const jobId = Number(req.params.id);
  const partId = Number(req.params.partId);
  if (!Number.isSafeInteger(jobId) || !Number.isSafeInteger(partId)) return res.status(400).json({ error: 'Identificador no válido.' });
  const tx = db.transaction(() => {
    const part = db.prepare('SELECT * FROM job_parts WHERE id=? AND job_id=?').get(partId, jobId);
    if (!part) return false;
    if (part.inventory_id) {
      db.prepare('UPDATE inventory SET quantity = quantity + ? WHERE id=?').run(part.quantity, part.inventory_id);
    }
    db.prepare('DELETE FROM job_parts WHERE id=?').run(part.id);
    return true;
  });
  tx() ? res.status(204).end() : res.status(404).json({ error: 'Repuesto no encontrado en esta orden.' });
});

app.put('/api/jobs/:id/intake', (req, res) => {
  const jobId = Number(req.params.id);
  if (!Number.isSafeInteger(jobId) || !db.prepare('SELECT id FROM jobs WHERE id=?').get(jobId)) {
    return res.status(404).json({ error: 'Orden no encontrada.' });
  }
  const b = req.body || {};
  const device_model = String(b.device_model || '').trim().slice(0, 150);
  const device_serial = String(b.device_serial || '').trim().slice(0, 100);
  const accessories = String(b.accessories || '').trim().slice(0, 300);
  const warranty_days = Number(b.warranty_days ?? 30);
  if (!Number.isSafeInteger(warranty_days) || warranty_days < 0 || warranty_days > 3650) {
    return res.status(400).json({ error: 'Los días de garantía deben estar entre 0 y 3650.' });
  }
  const checklist = Array.isArray(b.checklist)
    ? b.checklist.map(x => String(x).trim().slice(0, 60)).filter(Boolean).slice(0, 15)
    : [];
  const checklist_json = JSON.stringify(checklist);
  db.prepare(`INSERT INTO job_intake (job_id,device_model,device_serial,accessories,checklist_json,warranty_days,updated_at)
    VALUES (?,?,?,?,?,?,CURRENT_TIMESTAMP)
    ON CONFLICT(job_id) DO UPDATE SET
      device_model=excluded.device_model, device_serial=excluded.device_serial,
      accessories=excluded.accessories, checklist_json=excluded.checklist_json,
      warranty_days=excluded.warranty_days, updated_at=CURRENT_TIMESTAMP`)
    .run(jobId, device_model, device_serial, accessories, checklist_json, warranty_days);
  res.json(db.prepare('SELECT * FROM job_intake WHERE job_id=?').get(jobId));
});

app.get('/api/quotes', (req, res) => {
  const q = (req.query.q || '').trim();
  const where = q ? "WHERE (quotes.title LIKE @q OR quotes.description LIKE @q OR quotes.notes LIKE @q OR COALESCE(clients.name,'') LIKE @q)" : '';
  res.json(db.prepare(`SELECT quotes.*, clients.name AS client_name, clients.phone AS client_phone, clients.email AS client_email, clients.address AS client_address
    FROM quotes LEFT JOIN clients ON clients.id = quotes.client_id ${where} ORDER BY quotes.id DESC`).all(q ? { q: `%${q}%` } : {}));
});

app.post('/api/quotes', (req, res) => {
  const b = req.body || {};
  const title = typeof b.title === 'string' ? b.title.trim() : '';
  if (!title || title.length > 200) return res.status(400).json({ error: 'El título de la cotización es obligatorio.' });
  const client_id = b.client_id === null || b.client_id === '' || b.client_id === undefined ? null : Number(b.client_id);
  if (client_id !== null && (!Number.isSafeInteger(client_id) || !db.prepare('SELECT id FROM clients WHERE id=?').get(client_id))) {
    return res.status(400).json({ error: 'El cliente asociado no existe.' });
  }
  const type = String(b.type || 'Técnico').trim();
  if (!QUOTE_TYPES.includes(type)) return res.status(400).json({ error: 'El tipo de cotización no es válido.' });
  const status = String(b.status || 'Borrador').trim();
  if (!QUOTE_STATUSES.includes(status)) return res.status(400).json({ error: 'El estado no es válido.' });
  const amount = Number(b.amount ?? 0);
  if (!Number.isSafeInteger(amount) || amount < 0) return res.status(400).json({ error: 'El monto debe ser un entero positivo en CLP.' });
  const valid_until = String(b.valid_until || '').trim();
  if (!validIsoDate(valid_until)) return res.status(400).json({ error: 'La fecha de validez no es válida.' });
  const r = db.prepare('INSERT INTO quotes (client_id,title,type,description,amount,valid_until,status,notes) VALUES (?,?,?,?,?,?,?,?)')
    .run(client_id, title, type, String(b.description || '').slice(0, 5000), amount, valid_until, status, String(b.notes || '').slice(0, 2000));
  res.status(201).json(db.prepare('SELECT * FROM quotes WHERE id=?').get(r.lastInsertRowid));
});

app.put('/api/quotes/:id', (req, res) => {
  const id = Number(req.params.id);
  const prev = Number.isSafeInteger(id) && db.prepare('SELECT * FROM quotes WHERE id=?').get(id);
  if (!prev) return res.status(404).json({ error: 'Cotización no encontrada.' });
  const b = req.body || {};
  const title = Object.hasOwn(b, 'title') ? String(b.title || '').trim() : prev.title;
  if (!title || title.length > 200) return res.status(400).json({ error: 'El título es obligatorio.' });
  const client_id = Object.hasOwn(b, 'client_id') ? (b.client_id === null || b.client_id === '' ? null : Number(b.client_id)) : prev.client_id;
  if (client_id !== null && (!Number.isSafeInteger(client_id) || !db.prepare('SELECT id FROM clients WHERE id=?').get(client_id))) {
    return res.status(400).json({ error: 'El cliente asociado no existe.' });
  }
  const type = Object.hasOwn(b, 'type') ? String(b.type || '').trim() : prev.type;
  if (!QUOTE_TYPES.includes(type)) return res.status(400).json({ error: 'Tipo no válido.' });
  const status = Object.hasOwn(b, 'status') ? String(b.status || '').trim() : prev.status;
  if (!QUOTE_STATUSES.includes(status)) return res.status(400).json({ error: 'Estado no válido.' });
  const amount = Object.hasOwn(b, 'amount') ? Number(b.amount) : prev.amount;
  if (!Number.isSafeInteger(amount) || amount < 0) return res.status(400).json({ error: 'Monto no válido.' });
  const valid_until = Object.hasOwn(b, 'valid_until') ? String(b.valid_until || '').trim() : prev.valid_until;
  if (!validIsoDate(valid_until)) return res.status(400).json({ error: 'Fecha de validez no válida.' });
  db.prepare('UPDATE quotes SET client_id=?,title=?,type=?,description=?,amount=?,valid_until=?,status=?,notes=? WHERE id=?')
    .run(client_id, title, type, Object.hasOwn(b, 'description') ? String(b.description || '').slice(0, 5000) : prev.description, amount, valid_until, status, Object.hasOwn(b, 'notes') ? String(b.notes || '').slice(0, 2000) : prev.notes, id);
  res.json(db.prepare('SELECT * FROM quotes WHERE id=?').get(id));
});

app.post('/api/quotes/:id/convert', (req, res) => {
  const id = Number(req.params.id);
  const quote = Number.isSafeInteger(id) && db.prepare('SELECT * FROM quotes WHERE id=?').get(id);
  if (!quote) return res.status(404).json({ error: 'Cotización no encontrada.' });
  if (quote.status === 'Convertida') return res.status(409).json({ error: 'Esta cotización ya fue convertida.' });
  const target = req.body?.target === 'project' ? 'project' : 'job';
  const tx = db.transaction(() => {
    let createdId;
    if (target === 'project') {
      const r = db.prepare('INSERT INTO projects (name,client_id,status,progress,budget,notes) VALUES (?,?,?,?,?,?)')
        .run(quote.title, quote.client_id, 'Activo', 0, quote.amount, [quote.description, quote.notes].filter(Boolean).join('\n\n'));
      createdId = r.lastInsertRowid;
    } else {
      const r = db.prepare('INSERT INTO jobs (title,client_id,type,status,priority,description,amount,due_date) VALUES (?,?,?,?,?,?,?,?)')
        .run(quote.title, quote.client_id, QUOTE_TYPES.includes(quote.type) ? quote.type : 'Técnico', 'Pendiente', 'Normal', quote.description || quote.notes, quote.amount, quote.valid_until || '');
      createdId = r.lastInsertRowid;
    }
    const marker = `${target}:${createdId}`;
    db.prepare("UPDATE quotes SET status='Convertida', converted_target=? WHERE id=?").run(marker, quote.id);
    return { createdId, target, quote: db.prepare('SELECT * FROM quotes WHERE id=?').get(quote.id) };
  });
  res.status(201).json(tx());
});

app.delete('/api/quotes/:id', (req, res) => {
  const id = Number(req.params.id);
  const r = Number.isSafeInteger(id) ? db.prepare('DELETE FROM quotes WHERE id=?').run(id) : { changes: 0 };
  r.changes ? res.status(204).end() : res.status(404).json({ error: 'Cotización no encontrada.' });
});

app.get('/api/calendar', (req, res) => {
  const from = String(req.query.from || '').trim();
  const to = String(req.query.to || '').trim();
  if (!validIsoDate(from) || !validIsoDate(to) || !from || !to) {
    return res.status(400).json({ error: 'Indica un rango de fechas válido (from, to).' });
  }
  const events = [];
  const jobs = db.prepare(`SELECT jobs.id, jobs.title, jobs.status, jobs.priority, jobs.due_date, jobs.amount, clients.name AS client_name
    FROM jobs LEFT JOIN clients ON clients.id=jobs.client_id WHERE jobs.due_date BETWEEN ? AND ? ORDER BY jobs.due_date ASC`).all(from, to);
  for (const j of jobs) {
    events.push({ kind: 'job', id: j.id, date: j.due_date, title: j.title, subtitle: j.client_name || 'Particular', status: j.status, priority: j.priority, amount: j.amount });
  }
  const maintCharges = db.prepare(`SELECT mc.id, mc.contract_id, mc.period, mc.amount, mc.due_date, mc.status, c.company_name
    FROM maintenance_charges mc JOIN maintenance_contracts c ON c.id=mc.contract_id WHERE mc.due_date BETWEEN ? AND ? ORDER BY mc.due_date ASC`).all(from, to);
  for (const ch of maintCharges) {
    events.push({ kind: 'maintenance', id: ch.contract_id, date: ch.due_date, title: `Cobro mantenimiento · ${ch.company_name}`, subtitle: `Período ${ch.period}`, status: ch.status, amount: ch.amount });
  }
  const maintInts = db.prepare(`SELECT mi.id, mi.contract_id, mi.work_date, mi.category, mi.description, c.company_name
    FROM maintenance_interventions mi JOIN maintenance_contracts c ON c.id=mi.contract_id WHERE mi.work_date BETWEEN ? AND ? ORDER BY mi.work_date ASC`).all(from, to);
  for (const mi of maintInts) {
    events.push({ kind: 'maintenance', id: mi.contract_id, date: mi.work_date, title: `${mi.category}: ${mi.description}`, subtitle: mi.company_name, status: 'Registrada', amount: 0 });
  }
  const payments = db.prepare(`SELECT p.id, p.description, p.amount, p.status, COALESCE(NULLIF(p.paid_at,''), substr(p.created_at,1,10)) AS event_date, clients.name AS client_name
    FROM payments p LEFT JOIN clients ON clients.id=p.client_id
    WHERE COALESCE(NULLIF(p.paid_at,''), substr(p.created_at,1,10)) BETWEEN ? AND ? ORDER BY event_date ASC`).all(from, to);
  for (const p of payments) {
    events.push({ kind: 'payment', id: p.id, date: p.event_date, title: p.description, subtitle: p.client_name || 'Pago', status: p.status, amount: p.amount });
  }
  const quotes = db.prepare(`SELECT q.id, q.title, q.valid_until, q.status, q.amount, clients.name AS client_name
    FROM quotes q LEFT JOIN clients ON clients.id=q.client_id WHERE q.valid_until BETWEEN ? AND ? AND q.status NOT IN ('Convertida','Rechazada') ORDER BY q.valid_until ASC`).all(from, to);
  for (const q of quotes) {
    events.push({ kind: 'quote', id: q.id, date: q.valid_until, title: `Vence cotización: ${q.title}`, subtitle: q.client_name || 'Prospecto', status: q.status, amount: q.amount });
  }
  res.json({ from, to, events });
});

app.get('/api/dashboard', (req,res) => {
  const month = chileMonthKey();
  const income = db.prepare("SELECT COALESCE(sum(amount),0) n FROM payments WHERE status='Pagado' AND substr(COALESCE(paid_at,''),1,7)=?").get(month).n;
  const expenses = db.prepare("SELECT COALESCE(sum(amount),0) n FROM expenses WHERE substr(expense_date,1,7)=?").get(month).n;
  res.json({
    clients: db.prepare('SELECT count(*) n FROM clients').get().n,
    openJobs: db.prepare("SELECT count(*) n FROM jobs WHERE status NOT IN ('Completado','Cancelado')").get().n,
    activeProjects: db.prepare("SELECT count(*) n FROM projects WHERE status='Activo'").get().n,
    lowStock: db.prepare('SELECT count(*) n FROM inventory WHERE quantity <= min_quantity').get().n,
    income,
    expenses,
    netProfit: income - expenses,
    pendingQuotes: db.prepare("SELECT count(*) n FROM quotes WHERE status IN ('Borrador','Enviada','Aprobada')").get().n,
    pendingPayments: db.prepare("SELECT COALESCE(sum(amount),0) n FROM payments WHERE status='Pendiente'").get().n,
    recentJobs: db.prepare('SELECT jobs.*, clients.name client_name FROM jobs LEFT JOIN clients ON clients.id=jobs.client_id ORDER BY jobs.id DESC LIMIT 5').all()
  });
});
app.get('/api/health', (req,res)=>res.json({ok:true}));
app.get('/api/income', (req,res)=>{
  const month = req.query.month || 'all';
  if (typeof month !== 'string' || (month !== 'all' && !/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month))) return res.status(400).json({error:'El mes seleccionado no es válido.'});
  const filter = month === 'all' ? '' : " AND substr(COALESCE(p.paid_at,''),1,7)=?";
  const expFilter = month === 'all' ? '' : " WHERE substr(expense_date,1,7)=?";
  const params = month === 'all' ? [] : [month];
  const summary = db.prepare(`SELECT COALESCE(sum(p.amount),0) AS total, count(*) AS count FROM payments p WHERE p.status='Pagado'${filter}`).get(...params);
  const expSummary = db.prepare(`SELECT COALESCE(sum(amount),0) AS total, count(*) AS count FROM expenses${expFilter}`).get(...params);
  const payments = db.prepare(`SELECT p.*, clients.name AS client_name, jobs.title AS job_title FROM payments p LEFT JOIN clients ON clients.id=p.client_id LEFT JOIN jobs ON jobs.id=p.job_id WHERE p.status='Pagado'${filter} ORDER BY CASE WHEN p.paid_at='' THEN 1 ELSE 0 END, p.paid_at DESC, p.id DESC`).all(...params);
  const expenses = db.prepare(`SELECT * FROM expenses${expFilter} ORDER BY expense_date DESC, id DESC`).all(...params);
  const total = Number(summary.total) || 0;
  const expensesTotal = Number(expSummary.total) || 0;
  res.set('Cache-Control','no-store').json({month,total,count:Number(summary.count)||0,expensesTotal,expensesCount:Number(expSummary.count)||0,netProfit:total-expensesTotal,payments,expenses});
});
app.use('/api', (req,res)=>res.status(404).json({error:'Ruta API no encontrada.'}));
app.use('/api', (err,req,res,next) => { console.error(err); res.status(400).json({error:'No se pudo procesar la solicitud.'}); });
app.get('*path', (req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
app.listen(port, '0.0.0.0', () => console.log(`TecPhone Pro disponible en http://localhost:${port}`));
