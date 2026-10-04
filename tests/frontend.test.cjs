const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const publicDir = path.join(__dirname, '..', 'public');

function formHarness(current) {
  const elements = new Map();
  const calls = [];
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, {
      querySelector: () => ({ focus() {} }), showModal() {}, close() {},
    });
    return elements.get(selector);
  };
  const context = vm.createContext({
    current, editing: null, formPage: null, config: {
      jobs: { singular: 'orden', fields: [] },
      clients: { singular: 'cliente', fields: [] },
      payments: { singular: 'pago', fields: [] },
    }, $: element, esc: String, Date,
    FormData: class { constructor(form) { this.form = form; } entries() { return Object.entries(this.form.values); } },
    api: async (url, options) => { if (options) calls.push({ url, ...options }); return []; },
    notify() {}, renderDashboard() {}, loadRecords() {},
  });
  // Exercise the actual browser form functions without starting the unrelated page UI.
  const lines = fs.readFileSync(path.join(publicDir, 'app.js'), 'utf8').split(/\r?\n/);
  vm.runInContext(lines.find(line => line.startsWith('async function openForm(')), context);
  vm.runInContext(lines.find(line => line.startsWith("$('#recordForm').onsubmit=")), context);
  return { context, calls, submit: values => element('#recordForm').onsubmit({ preventDefault() {}, currentTarget: { values } }) };
}

test('quick add from dashboard creates a job, even if the visible page changes', async () => {
  const h = formHarness('dashboard');
  await h.context.openForm('jobs');
  h.context.current = 'clients';
  await h.submit({ title: 'Diagnóstico', amount: '' });
  assert.equal(h.calls[0].url, '/api/jobs');
  assert.equal(h.calls[0].method, 'POST');
  assert.equal(JSON.parse(h.calls[0].body).amount, 0);
});

test('editing keeps the resource and record selected by the form', async () => {
  const h = formHarness('clients');
  await h.context.openForm('clients', { id: 7 });
  h.context.current = 'jobs';
  await h.submit({ name: 'Cliente actualizado' });
  assert.equal(h.calls[0].url, '/api/clients/7');
  assert.equal(h.calls[0].method, 'PUT');
});

test('paid date is filled according to the form resource', async () => {
  const h = formHarness('dashboard');
  await h.context.openForm('payments');
  await h.submit({ description: 'Abono', amount: '1000', status: 'Pagado', paid_at: '' });
  assert.match(JSON.parse(h.calls[0].body).paid_at, /^\d{4}-\d{2}-\d{2}$/);
});

test('service worker installs, activates, serves cached/offline assets and bypasses API', async () => {
  const handlers = {};
  const cached = new Map();
  const deleted = [];
  let installed = [], skipped = false, claimed = false;
  const context = vm.createContext({ URL,
    self: { addEventListener: (name, handler) => { handlers[name] = handler; },
      skipWaiting: async () => { skipped = true; }, clients: { claim: async () => { claimed = true; } } },
    caches: { open: async () => ({ addAll: async files => { installed = [...files]; }, put: async (request, response) => { cached.set(request.url, response); } }),
      keys: async () => ['obsolete-cache', 'servitec-pro-v23'], delete: async key => { deleted.push(key); },
      match: async request => cached.get(typeof request === 'string' ? request : request.url) },
    fetch: async () => { throw new Error('offline'); },
  });
  vm.runInContext(fs.readFileSync(path.join(publicDir, 'sw.js'), 'utf8'), context);
  let work;
  handlers.install({ waitUntil: promise => { work = promise; } }); await work;
  assert.ok(installed.includes('/')); assert.ok(installed.includes('/app.js?v=21')); assert.equal(skipped, true);
  handlers.activate({ waitUntil: promise => { work = promise; } }); await work;
  assert.deepEqual(deleted, ['obsolete-cache']); assert.equal(claimed, true);
  const request = { url: 'https://app.test/styles.css?v=21', method: 'GET' };
  cached.set(request.url, 'cached-style');
  handlers.fetch({ request, respondWith: promise => { work = promise; } }); assert.equal(await work, 'cached-style');
  cached.set('/', 'offline-shell');
  handlers.fetch({ request: { url: 'https://app.test/new-page', method: 'GET' }, respondWith: promise => { work = promise; } }); assert.equal(await work, 'offline-shell');
  handlers.fetch({ request: { url: 'https://app.test/api/jobs', method: 'GET' }, respondWith() { assert.fail('API must bypass cache'); } });
  handlers.fetch({ request: { url: 'https://app.test/jobs', method: 'POST' }, respondWith() { assert.fail('Writes must bypass cache'); } });
});
