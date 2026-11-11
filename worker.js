import authPolicy from './auth-policy.cjs';
const {attemptSql,attemptArgs,securityHeaders}=authPolicy;
import backupContract from './backup-contract.cjs';
import paymentPolicy from './payment-policy.cjs';
import paymentReview from './payment-review.cjs';
const { reviewPayment, recoverPreference } = paymentReview;
const { reconcile } = paymentPolicy;
import validation from './validation.cjs';
const { validateWrite } = validation;
import intakeSignature from './intake-signature.cjs';
const { validSignatureJson } = intakeSignature;

const resources = {
  clients: { fields: ['name','phone','email','address','notes'], required: ['name'], searchable: ['name','phone','email','address','notes'] },
  jobs: { fields: ['title','client_id','type','status','priority','description','amount','due_date'], required: ['title'], searchable: ['title','type','status','priority','description','due_date'] },
  projects: { fields: ['name','client_id','status','progress','budget','notes'], required: ['name'], searchable: ['name','status','notes'] },
  inventory: { fields: ['name','sku','quantity','min_quantity','unit_cost'], required: ['name'], searchable: ['name','sku'] },
  payments: { fields: ['job_id','client_id','description','amount','method','status','paid_at'], required: ['description','amount'], searchable: ['description','method','status','paid_at'] },
  expenses: { fields: ['description','category','amount','incurred_at','job_id','notes'], required: ['description','amount'], searchable: ['description','category','incurred_at','notes'] }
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
    const q = new URL(request.url).searchParams.get('q')?.trim();
    const joins = ['jobs','projects'].includes(table) ? ' LEFT JOIN clients ON clients.id='+table+'.client_id'
      : table === 'payments' ? ' LEFT JOIN clients ON clients.id=payments.client_id LEFT JOIN jobs ON jobs.id=payments.job_id' : table === 'expenses' ? ' LEFT JOIN jobs ON jobs.id=expenses.job_id' : '';
    const extra = ['jobs','projects'].includes(table) ? ', clients.name AS client_name'+(table==='jobs'?', EXISTS(SELECT 1 FROM job_intake_signatures s WHERE s.job_id=jobs.id) AS has_intake_signature':'')
      : table === 'payments' ? ', clients.name AS client_name, clients.phone AS client_phone, jobs.title AS job_title'
      : table === 'expenses' ? ', jobs.title AS job_title' : '';
    const where = q ? ` WHERE ${schema.searchable.map(field => `CAST(${table}.${field} AS TEXT) LIKE ?`).join(' OR ')}` : '';
    const values = q ? schema.searchable.map(() => `%${q}%`) : [];
    const rows = await env.DB.prepare(`SELECT ${table}.*${extra} FROM ${table}${joins}${where} ORDER BY ${table}.id DESC`).bind(...values).all();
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

async function intakeRoute(request, env, jobId) {
  const job=await env.DB.prepare('SELECT id FROM jobs WHERE id=?').bind(jobId).first();
  if(!job)return error('Orden no encontrada.',404);
  if(request.method==='GET'){
    const rows=await env.DB.prepare('SELECT id,job_id,signer_name,signature_json,condition_notes,signed_at FROM job_intake_signatures WHERE job_id=? ORDER BY id DESC LIMIT 5').bind(jobId).all();
    return json(rows.results||[]);
  }
  if(request.method!=='POST')return error('Método no permitido.',405);
  let body;try{body=await request.json()}catch{return error('El cuerpo debe ser JSON válido.')}
  if(body?.consent!==true)return error('Se requiere consentimiento explícito para registrar la firma.');
  const name=typeof body.signer_name==='string'?body.signer_name.trim():'';
  const notes=typeof body.condition_notes==='string'?body.condition_notes.trim():'';
  if(!name||name.length>120||notes.length>2000||!validSignatureJson(body.signature_json))return error('La firma, el nombre o las observaciones no son válidos.');
  const count=await env.DB.prepare('SELECT count(*) AS n FROM job_intake_signatures WHERE job_id=?').bind(jobId).first();
  if(count.n>=5)return error('Esta orden alcanzó el máximo de registros de recepción.',409);
  const signedAt=new Date().toISOString();
  const result=await env.DB.prepare('INSERT INTO job_intake_signatures (job_id,signer_name,signature_json,condition_notes,signed_at) VALUES (?,?,?,?,?)').bind(jobId,name,body.signature_json,notes,signedAt).run();
  return json({id:result.meta.last_row_id,job_id:jobId,signer_name:name,signature_json:body.signature_json,condition_notes:notes,signed_at:signedAt},201);
}

async function incomeReport(env, request) {
  const month = new URL(request.url).searchParams.get('month') || 'all';
  if (month !== 'all' && !/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month)) return error('El mes seleccionado no es válido.');
  const filter = month === 'all' ? '' : " AND substr(COALESCE(p.paid_at,''),1,7)=?";
  const params = month === 'all' ? [] : [month];
  const expenseFilter=month==='all'?'':" WHERE substr(COALESCE(incurred_at,''),1,7)=?";
  const [summary, rows, expenseSummary] = await Promise.all([
    env.DB.prepare(`SELECT COALESCE(sum(p.amount),0) AS total, count(*) AS count FROM payments p WHERE p.status='Pagado'${filter}`).bind(...params).first(),
    env.DB.prepare(`SELECT p.*, clients.name AS client_name, jobs.title AS job_title
      FROM payments p LEFT JOIN clients ON clients.id=p.client_id LEFT JOIN jobs ON jobs.id=p.job_id
      WHERE p.status='Pagado'${filter}
      ORDER BY CASE WHEN p.paid_at='' THEN 1 ELSE 0 END, p.paid_at DESC, p.id DESC`).bind(...params).all(),
    env.DB.prepare(`SELECT COALESCE(sum(amount),0) AS total, count(*) AS count FROM expenses${expenseFilter}`).bind(...params).first()
  ]);
  const expenses=Number(expenseSummary.total)||0,total=Number(summary.total)||0;
  return json({ month, total, count: Number(summary.count) || 0, expenses, expenseCount:Number(expenseSummary.count)||0, profit:total-expenses, payments: rows.results || [] });
}

async function dashboard(env) {
  const [clients, openJobs, activeProjects, lowStock, income, expenses, pendingPayments, recentJobs] = await Promise.all([
    env.DB.prepare('SELECT count(*) AS n FROM clients').first(),
    env.DB.prepare("SELECT count(*) AS n FROM jobs WHERE status NOT IN ('Completado','Cancelado')").first(),
    env.DB.prepare("SELECT count(*) AS n FROM projects WHERE status='Activo'").first(),
    env.DB.prepare('SELECT count(*) AS n FROM inventory WHERE quantity <= min_quantity').first(),
    env.DB.prepare("SELECT COALESCE(sum(amount),0) AS n FROM payments WHERE status='Pagado' AND substr(COALESCE(paid_at,''),1,7)=?").bind(chileMonthKey()).first(),
    env.DB.prepare("SELECT COALESCE(sum(amount),0) AS n FROM expenses WHERE substr(COALESCE(incurred_at,''),1,7)=?").bind(chileMonthKey()).first(),
    env.DB.prepare("SELECT COALESCE(sum(amount),0) AS n FROM payments WHERE status='Pendiente'").first(),
    env.DB.prepare('SELECT jobs.*, clients.name AS client_name FROM jobs LEFT JOIN clients ON clients.id=jobs.client_id ORDER BY jobs.id DESC LIMIT 5').all()
  ]);
  return json({ clients: clients.n, openJobs: openJobs.n, activeProjects: activeProjects.n, lowStock: lowStock.n, income: income.n, expenses: expenses.n, profit: income.n-expenses.n, pendingPayments: pendingPayments.n, recentJobs: recentJobs.results });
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
async function getSessionUser(request,env) {
  const secret=env.APP_SESSION_SECRET||''; if(secret.length<32)return null;
  const token=(request.headers.get('cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('tp_session='))?.slice('tp_session='.length);
  if(!token)return null;
  try {
    const [payload,signature]=decodeURIComponent(token).split('.');
    const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
    if(!await crypto.subtle.verify('HMAC',key,fromB64url(signature),encoder.encode(payload)))return null;
    const data=JSON.parse(new TextDecoder().decode(fromB64url(payload)));
    if(data.id!==1||!Number.isSafeInteger(data.version)||!Number.isFinite(data.exp)||data.exp<Date.now())return null;
    const user=await env.DB.prepare('SELECT id, username, avatar_data_url, session_version, must_change_password FROM app_users WHERE id=?').bind(data.id).first();
    return user&&user.session_version===data.version?user:null;
  } catch { return null; }
}
function sessionCookie(token,request) {
  const secure=new URL(request.url).protocol==='https:'?'; Secure':'';
  return `tp_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000${secure}`;
}
async function authStatus(request,env) {
  const user=await env.DB.prepare('SELECT id, username, avatar_data_url, session_version, must_change_password FROM app_users WHERE id=1').first();
  const authenticated=user?await getSessionUser(request,env):null;
  return json({setupRequired:!user,setupAvailable:Boolean(env.APP_SETUP_KEY&&(env.APP_SESSION_SECRET||'').length>=32),authenticated:Boolean(authenticated),user:authenticated?{username:authenticated.username,avatar_data_url:authenticated.avatar_data_url,must_change_password:Boolean(authenticated.must_change_password)}:undefined});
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
    env.DB.prepare('DELETE FROM job_intake_signatures'),
    env.DB.prepare('DELETE FROM expenses'),
    env.DB.prepare('DELETE FROM jobs'),
    env.DB.prepare('DELETE FROM projects'),
    env.DB.prepare('DELETE FROM inventory'),
    env.DB.prepare('DELETE FROM clients')
  ];
  for(const table of backupOrder) {
    const rows=target.tables[table]??[];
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
      if (url.pathname === '/api/capabilities' && request.method === 'GET') return json({income:true,backups:true,downloads:Boolean(env.DOWNLOADS),paymentRefresh:true,projectPayments:true});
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
      const intakeMatch=url.pathname.match(/^\/api\/jobs\/(\d+)\/intake$/); if(intakeMatch)return await intakeRoute(request,env,Number(intakeMatch[1]));
      const match = url.pathname.match(/^\/api\/(clients|jobs|projects|inventory|payments|expenses)(?:\/(\d+))?$/);
      if (match) return await handleCollection(request, env, match[1], resources[match[1]], match[2] ? Number(match[2]) : null);
      if (url.pathname.startsWith('/api/')) return error('Ruta API no encontrada.', 404);
      return env.ASSETS.fetch(request);
    } catch (cause) {
      console.error('TecPhone Pro Worker error:', cause);
      if(cause.status)return error(cause.message,cause.status);
      return error('No se pudo completar la solicitud.', 500);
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
