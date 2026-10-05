const {test}=require('node:test'),assert=require('node:assert/strict');
const {workerFixture,nodeFixture}=require('./helpers/api-fixtures.cjs');
for(const [name,fixture]of [['Worker',workerFixture],['Node',nodeFixture]]){
test(name+' logout revokes the old cookie and sets browser protection headers',async t=>{
  const app=await fixture();t.after(()=>app.close());
  const before=await app.request('/api/clients');assert.equal(before.status,200);assert.equal(before.headers.get('x-content-type-options'),'nosniff');assert.match(before.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  assert.equal((await app.request('/api/auth/logout','POST',{})).status,200);
  assert.equal((await app.request('/api/clients')).status,401);
  assert.equal((await app.request('/api/auth/status')).status,200);
});
test(name+' concurrent incorrect logins consume the attempt budget atomically',async t=>{
  const app=await fixture();t.after(()=>app.close());
  const replies=await Promise.all(Array.from({length:12},()=>app.request('/api/auth/login','POST',{username:'wrong',password:'wrong-password'},false)));
  assert.ok(replies.some(response=>response.status===429));
  assert.equal((await app.request('/api/auth/login','POST',{username:'wrong',password:'wrong-password'},false)).status,429);
});
}
test('a fresh local installation contains no demo income',async t=>{
  const app=await nodeFixture();t.after(()=>app.close());
  assert.equal((await(await app.request('/api/income')).json()).total,0);
  assert.deepEqual(await(await app.request('/api/clients')).json(),[]);
});
test('backup limits are identical for creation, import and restoration and recovery uses few statements',async t=>{
  const app=await workerFixture();t.after(()=>app.close());
  app.db.exec('BEGIN');const insert=app.db.prepare("INSERT INTO inventory(name) VALUES(?)");for(let i=0;i<2500;i++)insert.run('Item '+i);app.db.exec('COMMIT');
  const created=await app.request('/api/backups','POST',{});assert.equal(created.status,201);const backup=await created.json();
  const exported=await app.request('/api/backups/'+backup.id+'/export');assert.equal(exported.status,200);const snapshot=await exported.json();assert.equal(snapshot.tables.inventory.length,2500);
  insert.run('Too many');assert.equal((await app.request('/api/backups','POST',{})).status,413);
  app.db.prepare("DELETE FROM inventory WHERE name='Too many'").run();
  app.db.prepare("UPDATE inventory SET name='Modified' WHERE id=1").run();app.resetQueryCount();
  assert.equal((await app.request('/api/backups/'+backup.id+'/restore','POST',{confirm:true})).status,200);
  assert.ok(app.queryCount()<25,'restoration must fit a Free-tier query budget');
  assert.equal(app.db.prepare('SELECT name FROM inventory WHERE id=1').get().name,'Item 0');
  const backups=await(await app.request('/api/backups')).json();assert.equal(backups.length,2);
  const safety=await(await app.request('/api/backups/'+backups[0].id+'/export')).json();assert.equal(safety.tables.inventory[0].name,'Modified');
  const imported=await app.request('/api/backups/import','POST',snapshot);assert.equal(imported.status,201);
  const invalid=structuredClone(snapshot);invalid.tables.inventory.push(invalid.tables.inventory[0]);assert.equal((await app.request('/api/backups/import','POST',invalid)).status,409);
});
test('invalid references and oversized UTF-8 backups are rejected before mutation',async t=>{
  const app=await workerFixture();t.after(()=>app.close());
  const client=await(await app.request('/api/clients','POST',{name:'Original'})).json();
  const backup=await(await app.request('/api/backups','POST',{})).json();
  const snapshot=await(await app.request('/api/backups/'+backup.id+'/export')).json();
  snapshot.tables.clients[0].notes='漢'.repeat(300000);
  assert.equal((await app.request('/api/backups/import','POST',snapshot)).status,409);
  assert.equal(app.db.prepare('SELECT name FROM clients WHERE id=?').get(client.id).name,'Original');
  snapshot.tables.clients[0].notes='';snapshot.tables.clients[0].id='1';assert.equal((await app.request('/api/backups/import','POST',snapshot)).status,409);
});
test('a failed restore transaction rolls back the safety copy and every table',async t=>{
  const app=await workerFixture();t.after(()=>app.close());
  await app.request('/api/clients','POST',{name:'Before'});const backup=await(await app.request('/api/backups','POST',{})).json();
  app.db.prepare("UPDATE clients SET name='Current'").run();
  app.db.exec("CREATE TRIGGER prevent_restore BEFORE DELETE ON clients BEGIN SELECT RAISE(ABORT,'test rollback'); END");
  assert.equal((await app.request('/api/backups/'+backup.id+'/restore','POST',{confirm:true})).status,409);
  assert.equal(app.db.prepare('SELECT name FROM clients').get().name,'Current');assert.equal(app.db.prepare('SELECT count(*) n FROM app_backups').get().n,1);
});
test('project and automatic payment are committed together, and editing does not recreate a deleted charge',async t=>{
  const app=await workerFixture();t.after(()=>app.close());
  app.db.exec("CREATE TRIGGER fail_project_payment BEFORE INSERT ON payments BEGIN SELECT RAISE(ABORT,'test atomic project'); END");
  assert.equal((await app.request('/api/projects','POST',{name:'Rollback',budget:1000})).status,500);
  assert.equal(app.db.prepare('SELECT count(*) n FROM projects').get().n,0);
  app.db.exec('DROP TRIGGER fail_project_payment');
  const project=await(await app.request('/api/projects','POST',{name:'Valid',budget:1000})).json();
  assert.equal(app.paymentSnapshot().length,1);
  assert.equal((await app.request('/api/payments/'+app.paymentSnapshot()[0].id,'DELETE')).status,204);
  assert.equal((await app.request('/api/projects/'+project.id,'PUT',{budget:2000})).status,200);
  assert.equal(app.paymentSnapshot().length,0);
});
test('restore rejects concurrent writes instead of overwriting them',async t=>{
  const app=await workerFixture();t.after(()=>app.close());
  await app.request('/api/clients','POST',{name:'Before'});const backup=await(await app.request('/api/backups','POST',{})).json();
  const batch=app.env.DB.batch.bind(app.env.DB);
  t.mock.method(app.env.DB,'batch',async statements=>{app.db.prepare("UPDATE clients SET name='Concurrent'").run();return batch(statements);});
  assert.equal((await app.request('/api/backups/'+backup.id+'/restore','POST',{confirm:true})).status,409);
  assert.equal(app.db.prepare('SELECT name FROM clients').get().name,'Concurrent');assert.equal(app.db.prepare('SELECT count(*) n FROM app_backups').get().n,1);
});

test('Worker stops reading an oversized streamed request before buffering it all',async()=>{
 const fixture=await workerFixture();try{const {default:worker}=await import(require('node:url').pathToFileURL(require('node:path').resolve(__dirname,'../worker.js')).href);let pulled=0,cancelled=false;const stream=new ReadableStream({pull(controller){pulled++;controller.enqueue(new Uint8Array(100000));if(pulled===50)controller.close();},cancel(){cancelled=true;}});const response=await worker.fetch(new Request('https://test.invalid/api/auth/login',{method:'POST',body:stream,duplex:'half'}),fixture.env);assert.equal(response.status,413);assert.equal(cancelled,true);assert.ok(pulled<50);assert.equal(fixture.db.prepare('SELECT COUNT(*) AS n FROM auth_attempts').get().n,0);}finally{await fixture.close();}
});

