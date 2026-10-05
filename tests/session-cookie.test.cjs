const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const { workerFixture } = require('./helpers/api-fixtures.cjs');

for (const protocol of ['https:', 'http:']) {
  test(`Worker ${protocol} login issues a valid persistent session cookie`, async t => {
    const app = await workerFixture();
    t.after(() => app.close());
    app.db.exec('DELETE FROM app_users');
    app.env.APP_SETUP_KEY = 'test-only-setup';
    const { default: worker } = await import(pathToFileURL(path.resolve(__dirname, '../worker.js')).href);
    const request = (route, body) => worker.fetch(new Request(`${protocol}//test.invalid${route}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }), app.env);
    const setup = await request('/api/auth/setup', { setupKey: 'test-only-setup', username: 'auditor', password: 'TestPassword42' });
    assert.equal(setup.status, 201);
    const login = await request('/api/auth/login', { username: 'auditor', password: 'TestPassword42' });
    assert.equal(login.status, 200);
    for (const response of [setup, login]) {
      const parts = response.headers.get('set-cookie').split(';').map(part => part.trim());
      assert.ok(parts[0].startsWith('tp_session='));
      const maxAge = parts.find(part => part.startsWith('Max-Age='));
      assert.match(maxAge, /^Max-Age=\d+$/);
      assert.equal(Number(maxAge.slice('Max-Age='.length)), 30 * 24 * 60 * 60);
      assert.equal(parts.includes('Secure'), protocol === 'https:');
      assert.ok(parts.includes('HttpOnly'));
      assert.ok(parts.includes('SameSite=Strict'));
      const status = await worker.fetch(new Request(`${protocol}//test.invalid/api/auth/status`, { headers: { Cookie: parts[0] } }), app.env);
      assert.equal((await status.json()).authenticated, true);
    }
  });
}
