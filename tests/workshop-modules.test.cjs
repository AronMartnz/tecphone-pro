const { test } = require('node:test');
const assert = require('node:assert/strict');
const { workerFixture, nodeFixture } = require('./helpers/api-fixtures.cjs');

for (const [name, create] of [['Worker/D1 adapter', workerFixture], ['Node/SQLite', nodeFixture]]) {
  test(`${name} supports maintenance, calendar, quotes, expenses, and job parts/intake`, async t => {
    const app = await create();
    t.after(() => app.close());

    const clientRes = await app.request('/api/clients', 'POST', { name: 'Empresa Test', email: 'contacto@test.cl' });
    assert.equal(clientRes.status, 201);
    const client = await clientRes.json();

    // Maintenance contracts, interventions, charges, payments, metrics, export
    const emptyMaint = await app.request('/api/maintenance');
    assert.equal(emptyMaint.status, 200);
    assert.deepEqual((await emptyMaint.json()).contracts, []);

    const contractRes = await app.request('/api/maintenance/contracts', 'POST', {
      client_id: client.id,
      company_name: 'Empresa Test SpA',
      contact_name: 'Ana',
      contact_email: 'ana@test.cl',
      plan_name: 'Plan Pro',
      monthly_fee: 85000,
      start_date: '2026-12-01',
      cf_api_token: 'secret-token-123'
    });
    assert.equal(contractRes.status, 201);
    const contract = await contractRes.json();
    assert.equal(contract.cf_configured, true);
    assert.equal(Object.hasOwn(contract, 'cf_api_token'), false);

    const intRes = await app.request('/api/maintenance/interventions', 'POST', {
      contract_id: contract.id,
      work_date: '2026-12-05',
      category: 'Mantención',
      description: 'Revisión de base D1',
      duration_minutes: 90,
      backups_count: 1
    });
    assert.equal(intRes.status, 201);
    const intervention = await intRes.json();

    const chargeRes = await app.request('/api/maintenance/charges', 'POST', {
      contract_id: contract.id,
      period: '2026-12',
      amount: 85000,
      due_date: '2026-12-31'
    });
    assert.equal(chargeRes.status, 201);
    const charge = await chargeRes.json();

    const payRes = await app.request(`/api/maintenance/charges/${charge.id}/payments`, 'POST', {
      amount: 85000,
      method: 'Transferencia',
      paid_at: '2026-12-10'
    });
    assert.equal(payRes.status, 201);

    const metricRes = await app.request('/api/maintenance/metrics', 'PUT', {
      contract_id: contract.id,
      period: '2026-12',
      requests: 1200,
      worker_errors: 0,
      d1_rows_read: 5000,
      d1_rows_written: 300,
      days_collected: 10,
      days_expected: 10
    });
    assert.equal(metricRes.status, 200);

    const maintView = await app.request(`/api/maintenance?contractId=${contract.id}&period=2026-12`);
    assert.equal(maintView.status, 200);
    const maintData = await maintView.json();
    assert.equal(maintData.summary.interventionsCount, 1);
    assert.equal(maintData.summary.minutesTotal, 90);
    assert.equal(maintData.summary.chargeStatus, 'Pagado');
    assert.equal(maintData.metric.requests, 1200);

    const exportRes = await app.request(`/api/maintenance/contracts/${contract.id}/export`);
    assert.equal(exportRes.status, 200);
    const exported = await exportRes.json();
    assert.equal(exported.interventions.length, 1);
    assert.equal(exported.payments.length, 1);

    // Quotes + conversion to job
    const quoteRes = await app.request('/api/quotes', 'POST', {
      client_id: client.id,
      title: 'Cambio de pantalla',
      type: 'Técnico',
      description: 'Repuesto original',
      amount: 65000,
      valid_until: '2026-12-20',
      status: 'Aprobada'
    });
    assert.equal(quoteRes.status, 201);
    const quote = await quoteRes.json();

    const quotesList = await app.request('/api/quotes?q=pantalla');
    assert.equal(quotesList.status, 200);
    assert.equal((await quotesList.json()).length, 1);

    const convertRes = await app.request(`/api/quotes/${quote.id}/convert`, 'POST', { target: 'job' });
    assert.equal(convertRes.status, 201);
    const converted = await convertRes.json();
    assert.equal(converted.target, 'job');
    assert.equal(converted.quote.status, 'Convertida');

    // Second convert must return 409
    assert.equal((await app.request(`/api/quotes/${quote.id}/convert`, 'POST', { target: 'job' })).status, 409);

    // Expenses + income/dashboard aggregation
    const expRes = await app.request('/api/expenses', 'POST', {
      description: 'Baterías proveedor',
      category: 'Repuestos',
      amount: 25000,
      expense_date: '2026-12-08',
      method: 'Transferencia'
    });
    assert.equal(expRes.status, 201);

    const incomeRes = await app.request('/api/income?month=2026-12');
    assert.equal(incomeRes.status, 200);
    const incomeData = await incomeRes.json();
    assert.equal(incomeData.expensesTotal, 25000);
    assert.equal(incomeData.netProfit, -25000);

    const dashRes = await app.request('/api/dashboard');
    assert.equal(dashRes.status, 200);
    const dashData = await dashRes.json();
    assert.equal(typeof dashData.expenses, 'number');
    assert.equal(typeof dashData.netProfit, 'number');
    assert.equal(typeof dashData.pendingQuotes, 'number');

    // Job intake + parts
    const invRes = await app.request('/api/inventory', 'POST', {
      name: 'Pantalla OLED',
      sku: 'SCR-01',
      quantity: 5,
      min_quantity: 1,
      unit_cost: 30000
    });
    assert.equal(invRes.status, 201);
    const inv = await invRes.json();

    const intakeRes = await app.request(`/api/jobs/${converted.createdId}/intake`, 'PUT', {
      device_model: 'iPhone 14',
      device_serial: 'SN12345',
      accessories: 'Funda',
      checklist: ['Enciende', 'Táctil OK'],
      warranty_days: 90
    });
    assert.equal(intakeRes.status, 200);

    const addPartRes = await app.request(`/api/jobs/${converted.createdId}/parts`, 'POST', {
      inventory_id: inv.id,
      quantity: 2
    });
    assert.equal(addPartRes.status, 201);
    const part = await addPartRes.json();

    const partsListRes = await app.request(`/api/jobs/${converted.createdId}/parts`);
    assert.equal(partsListRes.status, 200);
    const partsData = await partsListRes.json();
    assert.equal(partsData.totalPartsCost, 60000);

    const jobsList = await (await app.request('/api/jobs')).json();
    const jobRow = jobsList.find(j => j.id === converted.createdId);
    assert.equal(jobRow.device_model, 'iPhone 14');
    assert.equal(jobRow.parts_count, 2);

    const delPartRes = await app.request(`/api/jobs/${converted.createdId}/parts/${part.id}`, 'DELETE');
    assert.equal(delPartRes.status, 204);

    // Calendar
    const calRes = await app.request('/api/calendar?from=2026-12-01&to=2026-12-31');
    assert.equal(calRes.status, 200);
    const calData = await calRes.json();
    assert.ok(calData.events.some(e => e.kind === 'job' && e.id === converted.createdId));
    assert.ok(calData.events.some(e => e.kind === 'maintenance' && e.id === contract.id));

    // Clean up intervention
    assert.equal((await app.request(`/api/maintenance/interventions/${intervention.id}`, 'DELETE')).status, 204);
  });
}
