const {attemptSql,attemptArgs,securityHeaders}=require('./auth-policy.cjs');
const { reconcile } = require('./payment-policy.cjs');
const { reviewPayment, recoverPreference } = require('./payment-review.cjs');
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { validateWrite, chileMonthKey } = require('./validation.cjs');
const { validSignatureJson } = require('./intake-signature.cjs');

const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
  const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (match && process.env[match[1]] === undefined) process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
}
const Database = require('better-sqlite3');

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
CREATE TABLE IF NOT EXISTS expenses (id INTEGER PRIMARY KEY, description TEXT NOT NULL, category TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount >= 0), incurred_at TEXT NOT NULL DEFAULT '', job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL, notes TEXT NOT NULL DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_expenses_incurred_at ON expenses(incurred_at);
CREATE INDEX IF NOT EXISTS idx_expenses_job_id ON expenses(job_id);
CREATE TABLE IF NOT EXISTS job_intake_signatures (id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE, signer_name TEXT NOT NULL, signature_json TEXT NOT NULL, condition_notes TEXT NOT NULL DEFAULT '', signed_at TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_job_intake_signatures_job_id ON job_intake_signatures(job_id,id);
CREATE TABLE IF NOT EXISTS app_users (id INTEGER PRIMARY KEY CHECK(id=1), username TEXT NOT NULL UNIQUE, password_salt TEXT NOT NULL, password_hash TEXT NOT NULL, avatar_data_url TEXT NOT NULL DEFAULT '', session_version INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS auth_attempts (key TEXT PRIMARY KEY, window_started_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0);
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
function cookieOptions(req) { return { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/', maxAge: 30 * 24 * 60 * 60 * 1000 }; }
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
  res.set('Cache-Control','no-store').json({ setupRequired: !user, setupAvailable: Boolean(appSetupKey && appSessionSecret.length >= 32), authenticated: Boolean(session), user: session ? {username:session.username,avatar_data_url:session.avatar_data_url,must_change_password:Boolean(session.must_change_password)} : undefined });
});
app.post('/api/auth/setup', async (req,res) => {
  if (!appSetupKey || appSessionSecret.length < 32) return res.status(503).json({error:'Configura APP_SETUP_KEY y APP_SESSION_SECRET en .env antes de crear la cuenta.'});
  if (db.prepare('SELECT id FROM app_users LIMIT 1').get()) return res.status(409).json({error:'La cuenta inicial ya fue creada. Inicia sesión.'});
  const {setupKey,username,password}=req.body||{};
  if(!reserveLoginAttempt('setup:'+loginAttemptKey(req)))return res.status(429).json({error:'Demasiados intentos de instalación. Espera 15 minutos.'});
  if (!safeEqual(setupKey||'',appSetupKey)) return res.status(401).json({error:'Clave de instalación incorrecta.'});
  if (!usernameIsValid(username)) return res.status(400).json({error:'El nombre de usuario debe tener 3–30 caracteres: letras, números, punto, guion o guion bajo.'});
  if (typeof password!=='string'||password.length<8||password.length>200) return res.status(400).json({error:'La contraseña debe tener entre 8 y 200 caracteres.'});
  const credentials=await passwordHash(password);
  try {
    db.prepare('INSERT INTO app_users (id,username,password_salt,password_hash) VALUES (1,?,?,?)').run(username,credentials.salt,credentials.hash);
    sendSession(req,res,db.prepare('SELECT id, username, avatar_data_url, session_version, must_change_password FROM app_users WHERE id=1').get());
    res.status(201).json({ok:true});
  } catch (error) { res.status(409).json({error:'No se pudo crear la cuenta. Comprueba que el usuario esté disponible.'}); }
});
app.post('/api/auth/login', async (req,res) => {
  if (appSessionSecret.length < 32) return res.status(503).json({error:'APP_SESSION_SECRET no está configurado correctamente.'});
  const attemptKey=loginAttemptKey(req); if(!reserveLoginAttempt(attemptKey))return res.status(429).json({error:'Demasiados intentos. Espera 15 minutos e inténtalo de nuevo.'});
  const {username,password}=req.body||{}; if(typeof password!=='string'||password.length>200||typeof username!=='string'||username.length>30)return res.status(400).json({error:'Los datos de acceso no son válidos.'}); const user=db.prepare('SELECT * FROM app_users WHERE id=1').get();
  if (!user || typeof username!=='string' || typeof password!=='string' || username.toLowerCase()!==user.username.toLowerCase()) {return res.status(401).json({error:'Usuario o contraseña incorrectos.'});}
  const credentials=await passwordHash(password,user.password_salt);
  if (!safeEqual(credentials.hash,user.password_hash)) {return res.status(401).json({error:'Usuario o contraseña incorrectos.'});}
  db.prepare('DELETE FROM auth_attempts WHERE key=?').run(attemptKey);
  sendSession(req,res,user); res.set('Cache-Control','no-store').json({ok:true});
});
app.post('/api/auth/logout', (req,res)=>{const user=sessionUser(req);if(user)db.prepare('UPDATE app_users SET session_version=session_version+1 WHERE id=? AND session_version=?').run(user.id,user.session_version);res.clearCookie('tp_session',{httpOnly:true,sameSite:'strict',secure:req.secure,path:'/'});res.json({ok:true});});
app.get('/api/capabilities', (req,res)=>res.set('Cache-Control','no-store').json({income:true,backups:false,downloads:false,paymentRefresh:true,projectPayments:false}));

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
  payments: { fields: ['job_id','client_id','description','amount','method','status','paid_at'], required: ['description','amount'] },
  expenses: { fields: ['description','category','amount','incurred_at','job_id','notes'], required: ['description','category','amount'] }
};
for (const [table, schema] of Object.entries(resources)) {
  app.get(`/api/${table}`, (req,res) => {
    const q = (req.query.q || '').trim();
    const cols = schema.fields.filter(f => !f.endsWith('_id') && !['amount','budget','quantity','progress','min_quantity','unit_cost'].includes(f));
    const where = q ? `WHERE ${cols.map(f=>`CAST(${table}.${f} AS TEXT) LIKE @q`).join(' OR ')}` : '';
    const joins = ['jobs','projects'].includes(table) ? ' LEFT JOIN clients ON clients.id = '+table+'.client_id'
      : table === 'payments' ? ' LEFT JOIN clients ON clients.id = payments.client_id LEFT JOIN jobs ON jobs.id = payments.job_id'
      : table === 'expenses' ? ' LEFT JOIN jobs ON jobs.id = expenses.job_id' : '';
    const extras = table === 'jobs' ? ', clients.name AS client_name, EXISTS(SELECT 1 FROM job_intake_signatures s WHERE s.job_id=jobs.id) AS has_intake_signature'
      : table === 'projects' ? ', clients.name AS client_name'
      : table === 'expenses' ? ', jobs.title AS job_title'
      : table === 'payments' ? ', clients.name AS client_name, jobs.title AS job_title, payments.checkout_url, payments.provider' : '';
    res.json(db.prepare(`SELECT ${table}.*${extras} FROM ${table}${joins} ${where} ORDER BY ${table}.id DESC`).all(q ? {q:`%${q}%`} : {}));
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
app.get('/api/jobs/:id/intake', (req,res) => {
  const job=db.prepare('SELECT id FROM jobs WHERE id=?').get(req.params.id);
  if(!job)return res.status(404).json({error:'Orden no encontrada.'});
  const entries=db.prepare('SELECT id,job_id,signer_name,signature_json,condition_notes,signed_at FROM job_intake_signatures WHERE job_id=? ORDER BY id DESC LIMIT 5').all(req.params.id);
  res.set('Cache-Control','no-store').json({entries});
});
app.post('/api/jobs/:id/intake', (req,res) => {
  const job=db.prepare('SELECT id FROM jobs WHERE id=?').get(req.params.id);
  if(!job)return res.status(404).json({error:'Orden no encontrada.'});
  const body=req.body||{};
  const signerName=typeof body.signer_name==='string'?body.signer_name.trim():'';
  const conditionNotes=typeof body.condition_notes==='string'?body.condition_notes.trim():'';
  if(!signerName||signerName.length>120)return res.status(400).json({error:'Indica el nombre de quien entrega el equipo (máximo 120 caracteres).'});
  if(conditionNotes.length>2000)return res.status(400).json({error:'Las observaciones no pueden superar 2.000 caracteres.'});
  if(body.consent!==true)return res.status(400).json({error:'Confirma que la persona autoriza registrar esta constancia.'});
  if(!validSignatureJson(body.signature_json))return res.status(400).json({error:'La firma no es válida o supera el tamaño permitido.'});
  const count=db.prepare('SELECT count(*) n FROM job_intake_signatures WHERE job_id=?').get(req.params.id).n;
  if(count>=5)return res.status(409).json({error:'Esta orden ya tiene el máximo de cinco constancias de recepción.'});
  const signedAt=new Date().toISOString();
  const result=db.prepare('INSERT INTO job_intake_signatures(job_id,signer_name,signature_json,condition_notes,signed_at) VALUES (?,?,?,?,?)').run(req.params.id,signerName,body.signature_json,conditionNotes,signedAt);
  res.status(201).set('Cache-Control','no-store').json({id:result.lastInsertRowid,job_id:Number(req.params.id),signer_name:signerName,signature_json:body.signature_json,condition_notes:conditionNotes,signed_at:signedAt});
});
app.get('/api/dashboard', (req,res) => {
  const month=chileMonthKey();
  const income=Number(db.prepare("SELECT COALESCE(sum(amount),0) n FROM payments WHERE status='Pagado' AND substr(COALESCE(paid_at,''),1,7)=?").get(month).n)||0;
  const expenses=Number(db.prepare("SELECT COALESCE(sum(amount),0) n FROM expenses WHERE substr(COALESCE(incurred_at,''),1,7)=?").get(month).n)||0;
  res.json({
    clients: db.prepare('SELECT count(*) n FROM clients').get().n,
    openJobs: db.prepare("SELECT count(*) n FROM jobs WHERE status NOT IN ('Completado','Cancelado')").get().n,
    activeProjects: db.prepare("SELECT count(*) n FROM projects WHERE status='Activo'").get().n,
    lowStock: db.prepare('SELECT count(*) n FROM inventory WHERE quantity <= min_quantity').get().n,
    income, expenses, profit: income-expenses,
    pendingPayments: db.prepare("SELECT COALESCE(sum(amount),0) n FROM payments WHERE status='Pendiente'").get().n,
    recentJobs: db.prepare('SELECT jobs.*, clients.name client_name FROM jobs LEFT JOIN clients ON clients.id=jobs.client_id ORDER BY jobs.id DESC LIMIT 5').all()
  });
});
app.get('/api/health', (req,res)=>res.json({ok:true}));
app.get('/api/income', (req,res)=>{
  const month = req.query.month || 'all';
  if (typeof month !== 'string' || (month !== 'all' && !/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month))) return res.status(400).json({error:'El mes seleccionado no es válido.'});
  const filter = month === 'all' ? '' : " AND substr(COALESCE(p.paid_at,''),1,7)=?";
  const params = month === 'all' ? [] : [month];
  const summary = db.prepare(`SELECT COALESCE(sum(p.amount),0) AS total, count(*) AS count FROM payments p WHERE p.status='Pagado'${filter}`).get(...params);
  const payments = db.prepare(`SELECT p.*, clients.name AS client_name, jobs.title AS job_title FROM payments p LEFT JOIN clients ON clients.id=p.client_id LEFT JOIN jobs ON jobs.id=p.job_id WHERE p.status='Pagado'${filter} ORDER BY CASE WHEN p.paid_at='' THEN 1 ELSE 0 END, p.paid_at DESC, p.id DESC`).all(...params);
  const expenseFilter = month === 'all' ? '' : " WHERE substr(COALESCE(incurred_at,''),1,7)=?";
  const expenses = db.prepare(`SELECT COALESCE(sum(amount),0) AS total,count(*) AS count FROM expenses${expenseFilter}`).get(...params);
  const expensesTotal=Number(expenses.total)||0;
  res.set('Cache-Control','no-store').json({month,total:Number(summary.total)||0,count:Number(summary.count)||0,payments,expensesTotal,expenseCount:Number(expenses.count)||0,profit:(Number(summary.total)||0)-expensesTotal});
});
app.use('/api', (req,res)=>res.status(404).json({error:'Ruta API no encontrada.'}));
app.use('/api', (err,req,res,next) => { console.error(err); res.status(400).json({error:'No se pudo procesar la solicitud.'}); });
app.get('*path', (req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
app.listen(port, '0.0.0.0', () => console.log(`TecPhone Pro disponible en http://localhost:${port}`));
