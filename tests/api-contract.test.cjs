const { test } = require('node:test');
const assert = require('node:assert/strict');
const { workerFixture, nodeFixture } = require('./helpers/api-fixtures.cjs');

for (const [name, create] of [['Worker/SQLite adapter', workerFixture], ['Node/SQLite', nodeFixture]]) {
  test(name + ' validates writes and supports consistent API contracts', async t => {
    const app = await create(); t.after(() => app.close());
    const write = (table, body, id) => app.request('/api/' + table + (id ? '/' + id : ''), id ? 'PUT' : 'POST', body);
    for (const [label, table, body] of [
      ['negative budget', 'projects', { name: 'Invalid', budget: -100 }],
      ['excess progress', 'projects', { name: 'Invalid', progress: 250 }],
      ['fractional progress', 'projects', { name: 'Invalid', progress: 0.5 }],
      ['negative payment', 'payments', { description: 'Invalid', amount: -500 }],
      ['fractional CLP', 'payments', { description: 'Invalid', amount: 0.5 }],
      ['numeric string', 'inventory', { name: 'Invalid', quantity: '10' }],
      ['invalid enum', 'jobs', { title: 'Invalid', status: 'anything' }],
      ['invalid date', 'jobs', { title: 'Invalid', due_date: '2026-02-30' }],
      ['invalid email', 'clients', { name: 'Invalid', email: 'wrong' }],
      ['required null', 'clients', { name: null }],
      ['object as text', 'clients', { name: { x: 1 } }],
      ['huge title', 'jobs', { title: 'x'.repeat(201) }],
      ['missing reference', 'jobs', { title: 'Invalid', client_id: 999999 }],
      ['unknown field', 'clients', { name: 'Invalid', unexpected: 'x' }],
      ['prototype field', 'clients', JSON.parse('{"name":"Invalid","__proto__":{"polluted":true}}')],
      ['constructor field', 'clients', { name: 'Invalid', constructor: 'x' }],
      ['array body', 'clients', []],
      ['null body', 'clients', null],
    ]) {
      await t.test(label + ' is rejected without writing', async () => {
        // Payments GET has known side effects; check client/job/project/inventory rows by title/name instead.
        const before = table === 'payments' ? null : await (await app.request('/api/' + table)).json();
        const result = await write(table, body); assert.equal(result.status, 400); assert.match(result.headers.get('content-type'), /json/);
        assert.equal(typeof (await result.json()).error, 'string');
        if (before) assert.deepEqual(await (await app.request('/api/' + table)).json(), before);
      });
    }
    const client = await (await write('clients', { name: 'Valid client', email: 'test@example.cl' })).json();
    const job = await (await write('jobs', { title: 'Valid job', client_id: client.id, amount: 0, due_date: '2024-02-29' })).json();
    await t.test('PUT cannot clear a required field', async () => {
      assert.equal((await write('clients', { name: '' }, client.id)).status, 400);
      const clients = await (await app.request('/api/clients')).json(); assert.equal(clients.find(c => c.id === client.id).name, 'Valid client');
    });
    await t.test('relationships can be explicitly cleared', async () => {
      const result = await write('jobs', { client_id: null }, job.id); assert.equal(result.status, 200); assert.equal((await result.json()).client_id, null);
    });
    await t.test('provider fields cannot be overwritten manually', async () => {
      const payment = await (await write('payments', { description: 'Provider test', amount: 1000 })).json(); app.setProviderPayment(payment.id);
      assert.equal((await write('payments', { status: 'Pendiente' }, payment.id)).status, 409);
      const updated = await write('payments', { description: 'Edited description', status: 'Reembolsado', method: 'Mercado Pago' }, payment.id);
      assert.equal(updated.status, 200); assert.equal((await updated.json()).status, 'Reembolsado');
      const unchanged = await write('payments', { status: 'Reembolsado' }, payment.id);
      assert.equal(unchanged.status, 200); assert.equal((await unchanged.json()).status, 'Reembolsado');
    });
    await t.test('income returns only the chosen month', async () => {
      await write('payments', { description: 'January test', amount: 1111, status: 'Pagado', paid_at: '2026-01-15' });
      await write('payments', { description: 'February test', amount: 2222, status: 'Pagado', paid_at: '2026-02-15' });
      const report = await app.request('/api/income?month=2026-01'); assert.equal(report.status, 200);
      const data = await report.json(); assert.equal(data.total, 1111); assert.equal(data.count, 1);
      assert.equal((await app.request('/api/income?month=2026-13')).status, 400);
    });
    await t.test('capabilities describe supported routes and API errors are JSON', async () => {
      const result = await app.request('/api/capabilities', 'GET', undefined, false); assert.equal(result.status, 200);
      const data = await result.json(); assert.equal(data.backups, name.startsWith('Worker')); assert.equal(data.income, true);
      assert.equal((await app.request('/api/clients', 'GET', undefined, false)).status, 401);
      const missing = await app.request('/api/unknown'); assert.equal(missing.status, 404); assert.match(missing.headers.get('content-type'), /json/);
    });
  });
}
