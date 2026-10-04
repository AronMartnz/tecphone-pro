const { test } = require('node:test');
const assert = require('node:assert/strict');
const { workerFixture } = require('./helpers/api-fixtures.cjs');

test('listing payments never writes, recreates deleted payments, or scales queries per project', async t => {
  const app = await workerFixture(); t.after(() => app.close());
  for (let i = 0; i < 60; i++) {
    const response = await app.request('/api/projects', 'POST', { name: 'Project ' + i, budget: 1000 + i });
    assert.equal(response.status, 201);
  }
  assert.equal(app.paymentSnapshot().length, 60);
  const removed = app.paymentSnapshot()[0];
  assert.equal((await app.request('/api/payments/' + removed.id, 'DELETE')).status, 204);
  const before = app.paymentSnapshot();
  const changes = app.totalChanges();
  for (const suffix of ['', '?q=Project', '?q=no-match']) {
    app.resetQueryCount();
    const response = await app.request('/api/payments' + suffix);
    assert.equal(response.status, 200);
    const rows = await response.json();
    assert.equal(rows.length, suffix.includes('no-match') ? 0 : 59);
    assert.ok(!rows.some(row => row.id === removed.id));
    assert.deepEqual(app.paymentSnapshot(), before);
    assert.equal(app.totalChanges(), changes, 'GET must execute no writes, even unchanged UPDATEs');
    assert.ok(app.queryCount() <= 3, 'listing must have a constant query count: ' + app.queryCount());
  }
});

test('project creation and edits still synchronize pending manual payments', async t => {
  const app = await workerFixture(); t.after(() => app.close());
  const project = await (await app.request('/api/projects', 'POST', { name: 'Initial', budget: 1234 })).json();
  assert.equal(app.paymentSnapshot().length, 1);
  assert.equal((await app.request('/api/projects/' + project.id, 'PUT', { name: 'Edited', budget: 4321 })).status, 200);
  assert.equal(app.paymentSnapshot().length, 1);
  assert.equal(app.paymentSnapshot()[0].amount, 4321);
  assert.equal(app.paymentSnapshot()[0].description, 'Proyecto: Edited');
  app.setProviderPayment(app.paymentSnapshot()[0].id);
  assert.equal((await app.request('/api/projects/' + project.id, 'PUT', { budget: 9876 })).status, 200);
  assert.equal(app.paymentSnapshot()[0].amount, 4321);
});
