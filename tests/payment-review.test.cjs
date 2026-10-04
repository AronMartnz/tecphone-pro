const { test }=require('node:test');
const assert=require('node:assert/strict');
const { workerFixture,nodeFixture }=require('./helpers/api-fixtures.cjs');
const preference={id:'verified-pref',external_reference:'test-review-reference',items:[{currency_id:'CLP',quantity:1,unit_price:1000}],init_point:'https://www.mercadopago.cl/checkout/test'};
for(const name of ['Worker','Node']) test(name+' reviews without writing and recovers only a verified existing preference',async t=>{
  const mockProviderCode=`globalThis.fetch=async(url)=>{
    if(url.includes('/payments/search?')) return Response.json({paging:{total:0},results:[]});
    if(url.endsWith('/verified-pref')) return Response.json(${JSON.stringify(preference)});
    if(url.endsWith('/wrong-pref')) return Response.json({...${JSON.stringify(preference)},id:'wrong-pref',external_reference:'foreign'});
    throw new Error('Unexpected remote call');
  };`;
  const app=name==='Worker'?await workerFixture():await nodeFixture({mockProviderCode});t.after(()=>app.close());
  if(name==='Worker') {app.env.MERCADOPAGO_ACCESS_TOKEN='fake-token';t.mock.method(globalThis,'fetch',async url=>{
    if(url.includes('/payments/search?'))return Response.json({paging:{total:0},results:[]});
    if(url.endsWith('/verified-pref'))return Response.json(preference);
    if(url.endsWith('/wrong-pref'))return Response.json({...preference,id:'wrong-pref',external_reference:'foreign'});
    throw new Error('Unexpected remote call');
  });}
  const payment=await(await app.request('/api/payments','POST',{description:'Recovery',amount:1000})).json();
  app.setPaymentFields(payment.id,{provider:'Mercado Pago',external_reference:'test-review-reference',provider_preference_id:'creating:test'});
  const before=await(await app.request('/api/payments')).json();
  assert.equal((await app.request('/api/payments/'+payment.id+'/review','GET',undefined,false)).status,401);
  assert.equal((await app.request('/api/payments/'+payment.id+'/recover','POST',{preferenceId:'verified-pref'},false)).status,401);
  const review=await app.request('/api/payments/'+payment.id+'/review'); assert.equal(review.status,200);assert.deepEqual((await review.json()).attempts,[]);
  assert.deepEqual(await(await app.request('/api/payments')).json(),before);
  assert.equal((await app.request('/api/payments/'+payment.id+'/recover','POST',{preferenceId:'../foreign'})).status,400);
  assert.equal((await app.request('/api/payments/'+payment.id+'/recover','POST',{preferenceId:'wrong-pref'})).status,409);
  assert.deepEqual(await(await app.request('/api/payments')).json(),before);
  assert.equal((await app.request('/api/payments/'+payment.id+'/recover','POST',{preferenceId:'verified-pref'})).status,200);
  const recovered=(await(await app.request('/api/payments')).json()).find(row=>row.id===payment.id);
  assert.equal(recovered.checkout_url,preference.init_point);assert.equal(recovered.provider_preference_id,'verified-pref');assert.equal(recovered.status,'Pendiente');assert.equal(recovered.amount,1000);
  assert.equal((await app.request('/api/payments/'+payment.id+'/recover','POST',{preferenceId:'verified-pref'})).status,409);
});
test('preference verification rejects wrong amounts, currencies, identities, links and unavailable provider',async t=>{
  const {recoverPreference}=require('../payment-review.cjs');
  const local={provider:'Mercado Pago',provider_preference_id:'creating:test',checkout_url:'',external_reference:'test-review-reference',amount:1000};
  let remote=preference,status=200;
  t.mock.method(globalThis,'fetch',async()=>Response.json(remote,{status}));
  for(const change of [{id:'other'},{external_reference:'foreign'},{items:[]},{items:[{currency_id:'USD',quantity:1,unit_price:1000}]},{items:[{currency_id:'CLP',quantity:1,unit_price:999}]},{init_point:'https://attacker.invalid/checkout'},{init_point:'javascript:alert(1)'}]){remote={...preference,...change};await assert.rejects(recoverPreference(local,'fake-token','verified-pref'));}
  status=503;await assert.rejects(recoverPreference(local,'fake-token','verified-pref'));
});
test('concurrent recovery refuses to overwrite a changed reservation',async t=>{
  const app=await workerFixture();t.after(()=>app.close());app.env.MERCADOPAGO_ACCESS_TOKEN='fake-token';
  const payment=await(await app.request('/api/payments','POST',{description:'Race',amount:1000})).json();
  app.setPaymentFields(payment.id,{provider:'Mercado Pago',external_reference:'test-review-reference',provider_preference_id:'creating:test'});
  t.mock.method(globalThis,'fetch',async()=>{app.setPaymentFields(payment.id,{provider_preference_id:'already-recovered'});return Response.json(preference);});
  assert.equal((await app.request('/api/payments/'+payment.id+'/recover','POST',{preferenceId:'verified-pref'})).status,409);
  assert.equal(app.paymentSnapshot()[0].provider_preference_id,'already-recovered');assert.equal(app.paymentSnapshot()[0].checkout_url,'');
});
