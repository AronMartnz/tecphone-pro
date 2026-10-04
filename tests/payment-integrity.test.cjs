const { test } = require('node:test');
const assert = require('node:assert/strict');
const { workerFixture, nodeFixture } = require('./helpers/api-fixtures.cjs');

for (const [name, fixture] of [['Worker', workerFixture], ['Node', nodeFixture]]) test(name + ' freezes the amount of a provider-managed payment', async t => {
  const app = await fixture(); t.after(() => app.close());
  const payment = await (await app.request('/api/payments', 'POST', { description: 'Test', amount: 1000 })).json();
  app.setProviderPayment(payment.id);
  assert.equal((await app.request('/api/payments/' + payment.id, 'PUT', { amount: 2000 })).status, 409);
  assert.equal((await app.request('/api/payments/' + payment.id, 'PUT', { amount: 1000, description: 'Edited' })).status, 200);
  assert.equal((await (await app.request('/api/payments')).json()).find(row => row.id === payment.id).amount, 1000);
  assert.equal((await app.request('/api/payments/' + payment.id, 'DELETE')).status, 409);
});

test('refund reconciliation does not revive an older approved attempt', async t => {
  const app = await workerFixture(); t.after(() => app.close());
  app.env.MERCADOPAGO_ACCESS_TOKEN = 'fake-test-token';
  const payment = await (await app.request('/api/payments', 'POST', { description: 'Test', amount: 1000 })).json();
  app.setPaymentFields(payment.id, { provider: 'Mercado Pago', external_reference: String(payment.id) });
  const detail = (id, status) => ({ id, status, external_reference: String(payment.id), currency_id: 'CLP', transaction_amount: 1000, date_approved: '2026-01-15T12:00:00Z' });
  t.mock.method(globalThis, 'fetch', async () => Response.json({ paging: { total: 2 }, results: [detail(22, 'refunded'), detail(11, 'approved')] }));
  const result = await app.request('/api/payments/' + payment.id + '/refresh', 'POST');
  assert.equal(result.status, 200);
  assert.equal((await result.json()).status, 'Revisión requerida');
  assert.equal((await (await app.request('/api/income')).json()).total, 0);
});

for (const name of ['Worker', 'Node']) test(name + ' reserves checkout before calling provider and rejects simultaneous checkout or amount changes', async t => {
  const mockProviderCode = `globalThis.fetch = async (url, options) => {
    if (url !== 'https://api.mercadopago.com/checkout/preferences') throw new Error('Unexpected provider call');
    const body = JSON.parse(options.body);
    if (body.items[0].unit_price !== 1000) throw new Error('Wrong provider amount');
    await new Promise(resolve => setTimeout(resolve, 150));
    return Response.json({id:'test-pref',init_point:'https://test.invalid/checkout'});
  };`;
  const app = name === 'Worker' ? await workerFixture() : await nodeFixture({ mockProviderCode }); t.after(() => app.close());
  if (name === 'Worker') { app.env.MERCADOPAGO_ACCESS_TOKEN = 'fake-test-token'; t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.mercadopago.com/checkout/preferences');
    assert.equal(JSON.parse(options.body).items[0].unit_price, 1000);
    await new Promise(resolve => setTimeout(resolve, 150));
    return Response.json({ id:'test-pref', init_point:'https://test.invalid/checkout' });
  }); }
  const payment = await (await app.request('/api/payments', 'POST', { description: 'Concurrent', amount: 1000 })).json();
  const checkout = app.request('/api/payments/' + payment.id + '/checkout', 'POST');
  // Poll for the durable claim, instead of assuming that a timer means it was acquired.
  let claimed = false;
  for (let i = 0; i < 50; i++) {
    const rows = await (await app.request('/api/payments')).json();
    if (rows.find(row => row.id === payment.id).provider_preference_id.startsWith('creating:')) { claimed = true; break; }
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  assert.ok(claimed);
  assert.equal((await app.request('/api/payments/' + payment.id, 'PUT', { amount: 2000 })).status, 409);
  assert.equal((await app.request('/api/payments/' + payment.id + '/checkout', 'POST')).status, 409);
  assert.equal((await checkout).status, 201);
  assert.equal((await app.request('/api/payments/' + payment.id + '/checkout', 'POST')).status, 200);
});

test('project marker survives checkout and editing the project does not duplicate or change the charge', async t => {
  const app = await workerFixture(); t.after(() => app.close()); app.env.MERCADOPAGO_ACCESS_TOKEN = 'fake-test-token';
  const project = await (await app.request('/api/projects', 'POST', { name:'Project', budget:1000 })).json();
  const payment = app.paymentSnapshot()[0];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(JSON.parse(options.body).external_reference, 'servitec-project:' + project.id);
    return Response.json({ id:'test-pref',init_point:'https://test.invalid/checkout' });
  });
  assert.equal((await app.request('/api/payments/' + payment.id + '/checkout', 'POST')).status, 201);
  assert.equal((await app.request('/api/projects/' + project.id, 'PUT', { budget:2000 })).status, 200);
  assert.equal(app.paymentSnapshot().length, 1);
  assert.equal(app.paymentSnapshot()[0].amount, 1000);
});

test('reconciliation validates correlation, refunds, approval date and ambiguous result sets', () => {
  const { reconcile } = require('../payment-policy.cjs');
  const local = { id:1,amount:1000,provider:'Mercado Pago',external_reference:'test',status:'Pendiente',provider_payment_id:'' };
  const detail = { id:42,status:'approved',external_reference:'test',currency_id:'CLP',transaction_amount:1000,date_approved:'2026-01-15T12:00:00Z' };
  assert.equal(reconcile(local,[detail]).status,'Pagado');
  assert.equal(reconcile(local,[{...detail,status:'refunded'}]).status,'Reembolsado');
  assert.equal(reconcile(local,[{...detail,transaction_amount_refunded:100}]).status,'Revisión requerida');
  assert.equal(reconcile(local,[{...detail,date_approved:undefined}]).status,'Revisión requerida');
  assert.equal(reconcile(local,[detail],true).status,'Revisión requerida');
  for (const patch of [{currency_id:'USD'},{transaction_amount:999},{external_reference:'wrong'},{id:'invalid'}]) assert.equal(reconcile(local,[{...detail,...patch}]),null);
  assert.equal(reconcile({...local,status:'Pagado',provider_payment_id:'42'},[{...detail,id:43}]).status,'Revisión requerida');
  assert.equal(reconcile({...local,status:'Pagado',provider_payment_id:'42'},[{...detail,id:43,status:'rejected'}]),null);
  assert.equal(reconcile({...local,status:'Reembolsado',provider_payment_id:'42'},[detail]).status,'Revisión requerida');
});

test('signed webhooks reconcile the matching provider transaction and ignore invalid signatures', async t => {
  const { createHmac } = require('node:crypto');
  const app = await workerFixture(); t.after(() => app.close());
  app.env.MERCADOPAGO_ACCESS_TOKEN = 'fake-test-token'; app.env.MERCADOPAGO_WEBHOOK_SECRET = 'fake-webhook-secret';
  const payment = await (await app.request('/api/payments','POST',{description:'Webhook',amount:1000})).json();
  app.setPaymentFields(payment.id,{provider:'Mercado Pago',external_reference:'servitec-project:99'});
  let detail = {id:42,external_reference:'servitec-project:99',status:'approved',currency_id:'CLP',transaction_amount:1000,date_approved:'2026-01-15T12:00:00Z'};
  let calls=0;
  t.mock.method(globalThis,'fetch',async url=>{ assert.equal(url,'https://api.mercadopago.com/v1/payments/42'); calls++; return Response.json(detail); });
  const path='/api/payments/webhook?type=payment&data.id=42';
  assert.equal((await app.request(path,'POST',{},false)).status,401); assert.equal(calls,0);
  const ts=String(Date.now()), requestId='test-request';
  const signature=createHmac('sha256','fake-webhook-secret').update(`id:42;request-id:${requestId};ts:${ts};`).digest('hex');
  const headers={'x-request-id':requestId,'x-signature':`ts=${ts},v1=${signature}`};
  assert.equal((await app.request(path,'POST',{},false,headers)).status,200);
  assert.equal(app.paymentSnapshot()[0].status,'Pagado'); assert.equal(app.paymentSnapshot()[0].paid_at,'2026-01-15');
  detail={...detail,status:'refunded'};
  assert.equal((await app.request(path,'POST',{},false,headers)).status,200);
  assert.equal(app.paymentSnapshot()[0].status,'Reembolsado'); assert.equal(app.paymentSnapshot()[0].paid_at,'');
  detail={...detail,currency_id:'USD',status:'approved'};
  assert.equal((await app.request(path,'POST',{},false,headers)).status,200);
  assert.equal(app.paymentSnapshot()[0].status,'Reembolsado');
});

test('provider rejection permits retry while an uncertain network result stays reserved', async t => {
  const app=await workerFixture(); t.after(()=>app.close()); app.env.MERCADOPAGO_ACCESS_TOKEN='fake-test-token';
  const payment=await(await app.request('/api/payments','POST',{description:'Failure',amount:1000})).json();
  let mode='reject';
  t.mock.method(globalThis,'fetch',async()=>{ if(mode==='reject') return Response.json({error:'test rejection'},{status:400}); throw new Error('simulated connection loss'); });
  assert.equal((await app.request('/api/payments/'+payment.id+'/checkout','POST')).status,502);
  assert.equal(app.paymentSnapshot()[0].provider,'');
  mode='network';
  assert.equal((await app.request('/api/payments/'+payment.id+'/checkout','POST')).status,500);
  assert.ok(app.paymentSnapshot()[0].provider_preference_id.startsWith('creating:'));
  assert.equal((await app.request('/api/payments/'+payment.id+'/checkout','POST')).status,409);
});
