const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createHmac } = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const secret = 'test-only-session-secret-0123456789012345';

async function workerFixture() {
  const { default: worker } = await import(pathToFileURL(path.join(root, 'worker.js')).href);
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const file of fs.readdirSync(path.join(root, 'migrations')).sort()) {
    db.exec(fs.readFileSync(path.join(root, 'migrations', file), 'utf8'));
  }
  db.prepare('INSERT INTO app_users(id,username,password_salt,password_hash) VALUES(1,?,?,?)').run('auditor', '00', 'unused');
  const DB = {
    queryCount: 0,
    prepare(sql) {
      DB.queryCount++;
      const stmt = db.prepare(sql); let args = [];
      const prepared = {
        bind(...values) { args = values; return prepared; },
        async first() { return stmt.get(...args) || null; },
        async all() { return { results: stmt.all(...args) }; },
        async run() { const result = stmt.run(...args); return { meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } }; },
      }; return prepared;
    },
    async batch(statements) {
      db.exec('BEGIN');
      try { const values = []; for (const s of statements) values.push(await s.run()); db.exec('COMMIT'); return values; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  };
  const payload = Buffer.from(JSON.stringify({ id: 1, version: 1, exp: Date.now() + 60000 })).toString('base64url');
  const cookie = 'tp_session=' + payload + '.' + createHmac('sha256', secret).update(payload).digest('base64url');
  const env = { DB, APP_SESSION_SECRET: secret, ASSETS: { fetch: async () => new Response('<!doctype html>') } };
  return {
    db,
    env,
    setPaymentFields(id, fields) { const keys = Object.keys(fields); db.prepare('UPDATE payments SET ' + keys.map(key => key + '=?').join(',') + ' WHERE id=?').run(...Object.values(fields), id); },
    resetQueryCount() { DB.queryCount = 0; },
    queryCount() { return DB.queryCount; },
    paymentSnapshot() { return db.prepare('SELECT * FROM payments ORDER BY id').all(); },
    totalChanges() { return db.prepare('SELECT total_changes() AS count').get().count; },
    async request(url, method = 'GET', body, auth = true, headers = {}) {
      return worker.fetch(new Request('https://test.invalid' + url, {
        method, headers: { 'Content-Type': 'application/json', ...(auth ? { cookie } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      }), env);
    },
    setProviderPayment(id) { db.prepare("UPDATE payments SET provider='Mercado Pago',method='Mercado Pago',status='Reembolsado' WHERE id=?").run(id); },
    async close() { db.close(); },
  };
}

async function nodeFixture(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'servitec-api-test-'));
  fs.copyFileSync(path.join(root, 'server.js'), path.join(dir, 'server.js'));
  if (fs.existsSync(path.join(root, 'validation.cjs'))) fs.copyFileSync(path.join(root, 'validation.cjs'), path.join(dir, 'validation.cjs'));
  if (fs.existsSync(path.join(root, 'payment-policy.cjs'))) fs.copyFileSync(path.join(root, 'payment-policy.cjs'), path.join(dir, 'payment-policy.cjs'));
  if (fs.existsSync(path.join(root, 'payment-review.cjs'))) fs.copyFileSync(path.join(root, 'payment-review.cjs'), path.join(dir, 'payment-review.cjs'));
  if (fs.existsSync(path.join(root, 'auth-policy.cjs'))) fs.copyFileSync(path.join(root, 'auth-policy.cjs'), path.join(dir, 'auth-policy.cjs'));
  if (fs.existsSync(path.join(root, 'sqlite-compat.cjs'))) fs.copyFileSync(path.join(root, 'sqlite-compat.cjs'), path.join(dir, 'sqlite-compat.cjs'));
  if (fs.existsSync(path.join(root, 'backup-contract.cjs'))) fs.copyFileSync(path.join(root, 'backup-contract.cjs'), path.join(dir, 'backup-contract.cjs'));
  fs.cpSync(path.join(root, 'public'), path.join(dir, 'public'), { recursive: true });
  const port = 32000 + Math.floor(Math.random() * 2000);
  if (options.mockProviderCode) fs.writeFileSync(path.join(dir, 'mock-provider.cjs'), options.mockProviderCode);
  const child = spawn(process.execPath, [...(options.mockProviderCode ? ['--require', './mock-provider.cjs'] : []), 'server.js'], {
    cwd: dir, env: { ...process.env, NODE_PATH: path.join(root, 'node_modules'), PORT: String(port), APP_SETUP_KEY: 'test-only-setup', APP_SESSION_SECRET: secret, ...(options.mockProviderCode ? { MERCADOPAGO_ACCESS_TOKEN: 'fake-test-token', MERCADOPAGO_WEBHOOK_SECRET: 'fake-webhook-secret', PUBLIC_BASE_URL: 'https://test.invalid' } : {}) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = ''; child.stdout.on('data', data => { logs += data; }); child.stderr.on('data', data => { logs += data; });
  let cookie = '';
  const request = (url, method = 'GET', body, auth = true) => fetch('http://127.0.0.1:' + port + url, {
    method, headers: { 'Content-Type': 'application/json', ...(auth ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) { const stopped = once(child, 'exit'); child.kill(); await stopped; }
    if (path.dirname(dir) !== path.resolve(os.tmpdir()) || !path.basename(dir).startsWith('servitec-api-test-')) throw new Error('Unexpected test cleanup directory');
    fs.rmSync(dir, { recursive: true, force: true });
  };
  try {
    let ready = false;
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw new Error(logs);
      try { if ((await request('/api/health')).ok) { ready = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (!ready) throw new Error('Server did not start: ' + logs);
    const setup = await request('/api/auth/setup', 'POST', { setupKey: 'test-only-setup', username: 'auditor', password: 'TestPassword42' });
    if (setup.status !== 201) throw new Error(await setup.text());
    cookie = setup.headers.get('set-cookie').split(';')[0];
    return { request, close, baseUrl:'http://127.0.0.1:' + port, setPaymentFields(id, fields) {
      const Database = require(path.join(root, 'sqlite-compat.cjs'));
      const db = new Database(path.join(dir, 'data/tecphone.db')); const keys=Object.keys(fields);
      db.prepare('UPDATE payments SET '+keys.map(key=>key+'=?').join(',')+' WHERE id=?').run(...Object.values(fields),id); db.close();
    }, setProviderPayment(id) {
      const Database = require(path.join(root, 'sqlite-compat.cjs'));
      const db = new Database(path.join(dir, 'data/tecphone.db'));
      db.prepare("UPDATE payments SET provider='Mercado Pago',method='Mercado Pago',status='Reembolsado' WHERE id=?").run(id); db.close();
    } };
  } catch (error) { await close(); throw error; }
}
module.exports = { workerFixture, nodeFixture };
