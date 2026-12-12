// Módulo de Mantenimientos mensuales para ServiTec Pro.
let maintContractId = null;
let maintPeriod = currentMonthKey();
let maintState = null;

function formatPeriodLabel(period) {
  if (!/^\d{4}-\d{2}$/.test(period || '')) return period || '';
  const [y, m] = period.split('-').map(Number);
  return new Intl.DateTimeFormat('es-CL', { month: 'long', year: 'numeric' }).format(new Date(y, m - 1, 1));
}

function formatNumberCL(value) {
  return new Intl.NumberFormat('es-CL').format(Number(value) || 0);
}

function maintDeltaText(delta, unitSuffix) {
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : '';
  return `${sign}${formatNumberCL(Math.abs(delta))} ${unitSuffix}`;
}

function buildMaintenanceMessage(data) {
  const c = data.activeContract;
  const s = data.summary;
  const periodLabel = formatPeriodLabel(data.period);
  const lines = [
    `Hola ${c.contact_name || c.company_name}, te comparto el resumen de mantenimiento mensual correspondiente a ${periodLabel}:`,
    ``,
    `• Servicio: ${c.plan_name} (${c.company_name})`,
    `• Intervenciones registradas: ${s.interventionsCount}`,
    `• Tiempo trabajado: ${Math.round((s.minutesTotal / 60) * 10) / 10} horas (${s.minutesTotal} min)`,
    `• Mensualidad del período: ${money(s.chargeAmount)} CLP`,
    `• Estado del cobro: ${s.chargeStatus}`,
  ];
  if (data.interventions.length) {
    lines.push('', 'Detalle de intervenciones:');
    for (const item of data.interventions.slice(0, 8)) {
      lines.push(`- ${date(item.work_date)} · ${item.category}: ${item.description}`);
    }
  }
  lines.push('', 'Documento de cobro no tributario. No es boleta ni factura del SII.', '— ServiTec Pro');
  return lines.join('\n');
}

function openMaintenancePdf(data) {
  const c = data.activeContract;
  const s = data.summary;
  const m = data.metric;
  const periodLabel = formatPeriodLabel(data.period);
  const issued = new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date());
  const dialog = $('#documentDialog');

  const sheetHtml = `
    <article id="printableDocument" class="doc-sheet">
      <header class="doc-header">
        <div class="doc-brand"><img src="/app-icon.png" alt="ServiTec Pro"><div><strong>ServiTec Pro</strong><span>Mantenimientos mensuales</span></div></div>
        <div class="doc-folio"><small>RESUMEN DE SERVICIO MENSUAL</small><strong>${esc(data.period)}</strong><span>Emitido el ${esc(issued)}</span></div>
      </header>
      <div class="doc-parties">
        <div>
          <small>Cliente / Contrato</small>
          <b>${esc(c.company_name)}${c.contact_name ? ` · ${esc(c.contact_name)}` : ''}</b>
          ${c.contact_phone ? `<span>${esc(c.contact_phone)}</span>` : ''}
          ${c.contact_email ? `<span>${esc(c.contact_email)}</span>` : ''}
        </div>
        <div>
          <small>Detalle del plan (${esc(periodLabel)})</small>
          <b>${esc(c.plan_name)} · ${money(c.monthly_fee)} CLP/mes</b>
          <span>Intervenciones: ${s.interventionsCount} · Horas: ${Math.round((s.minutesTotal / 60) * 10) / 10} h</span>
          <span>Estado del cobro: ${esc(s.chargeStatus)}</span>
        </div>
      </div>
      <table class="doc-table">
        <thead><tr><th>Fecha</th><th>Categoría</th><th>Descripción</th><th class="num-head">Duración</th></tr></thead>
        <tbody>
          ${data.interventions.length
            ? data.interventions.map(i => `<tr><td>${esc(date(i.work_date))}</td><td>${esc(i.category)}</td><td><b>${esc(i.description)}</b></td><td class="num-cell tabular">${i.duration_minutes} min</td></tr>`).join('')
            : `<tr><td colspan="4">Sin intervenciones puntuales registradas en ${esc(periodLabel)}; servicio activo bajo plan fijo.</td></tr>`}
        </tbody>
      </table>
      ${m ? `<div class="doc-metrics-note"><strong>Medición del sistema (${esc(c.cf_label || c.company_name)}):</strong> ${formatNumberCL(m.requests)} solicitudes · ${formatNumberCL(m.worker_errors)} errores · ${formatNumberCL(m.d1_read_queries)} lecturas / ${formatNumberCL(m.d1_write_queries)} escrituras D1 · Última medición ${esc(m.last_measured_at || '—')}.</div>` : ''}
      <div class="doc-total"><span>Total mensualidad (${esc(periodLabel)})</span><strong class="tabular">${money(s.chargeAmount)}</strong></div>
      <footer class="doc-footer">
        <span>Documento de cobro no tributario. No es boleta ni factura del SII.</span>
        <span>${esc(c.notes || 'Mensualidad fija.')}</span>
      </footer>
    </article>`;

  dialog.innerHTML = `
    <div class="doc-toolbar">
      <h2 id="docTitle" class="doc-bar-title">Resumen y cobro mensual · ${esc(periodLabel)}</h2>
      <div class="doc-toolbar-actions">
        <button type="button" class="button secondary button-sm" id="copyMaintSummaryBtn">Copiar resumen</button>
        <button type="button" class="button primary button-sm" id="printMaintPdfBtn">⎙ Guardar / Imprimir PDF</button>
        <button type="button" class="icon-button" id="closeDocDialog" aria-label="Cerrar">✕</button>
      </div>
    </div>
    <div class="doc-preview-wrap">${sheetHtml}</div>`;

  dialog.querySelector('#closeDocDialog').onclick = () => dialog.close();
  dialog.querySelector('#copyMaintSummaryBtn').onclick = async () => {
    try {
      await navigator.clipboard.writeText(buildMaintenanceMessage(data));
      notify('Resumen copiado al portapapeles.');
    } catch {
      notify('No se pudo copiar automáticamente.');
    }
  };
  dialog.querySelector('#printMaintPdfBtn').onclick = () => {
    const mount = $('#printMount');
    if (mount) mount.innerHTML = dialog.querySelector('#printableDocument').outerHTML;
    window.print();
  };
  dialog.showModal();
}

function openMaintPaymentPdf(contract, payment, charge) {
  const dialog = $('#documentDialog');
  const code = `CM-${String(payment.id).padStart(4, '0')}`;
  const period = payment.period || charge?.period || (payment.paid_at || '').slice(0, 7);
  const periodLabel = period ? formatPeriodLabel(period) : 'Mantenimiento mensual';
  const issued = new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date());
  const summaryText = [
    `*ServiTec Pro — Comprobante de Pago #${code}*`,
    `Cliente: ${contract.company_name}${contract.contact_name ? ` (${contract.contact_name})` : ''}`,
    `Plan: ${contract.plan_name}`,
    `Período: ${periodLabel}`,
    `Fecha de pago: ${date(payment.paid_at)}`,
    `Método: ${payment.method || 'Transferencia'}`,
    `Monto pagado: ${money(payment.amount)} CLP`,
  ].join('\n');

  const sheetHtml = `
    <article id="printableDocument" class="doc-sheet">
      <header class="doc-header">
        <div class="doc-brand"><img src="/app-icon.png" alt="ServiTec Pro"><div><strong>ServiTec Pro</strong><span>Mantenimientos mensuales</span></div></div>
        <div class="doc-folio"><small>COMPROBANTE DE PAGO</small><strong>#${code}</strong><span>Emitido el ${esc(issued)}</span></div>
      </header>
      <div class="doc-parties">
        <div>
          <small>Cliente / Contrato</small>
          <b>${esc(contract.company_name)}${contract.contact_name ? ` · ${esc(contract.contact_name)}` : ''}</b>
          ${contract.contact_phone ? `<span>${esc(contract.contact_phone)}</span>` : ''}
          ${contract.contact_email ? `<span>${esc(contract.contact_email)}</span>` : ''}
        </div>
        <div>
          <small>Datos del pago</small>
          <b>Estado: ${esc(charge?.status || 'Pagado')}</b>
          <span>Método: ${esc(payment.method || 'Transferencia')}</span>
          <span>Fecha de pago: ${esc(date(payment.paid_at))}</span>
        </div>
      </div>
      <table class="doc-table">
        <thead><tr><th>Concepto</th><th>Período</th><th>Cobro</th><th class="num-head">Monto pagado</th></tr></thead>
        <tbody>
          <tr>
            <td><b>${esc(contract.plan_name || 'Plan Integral')} · Mantenimiento mensual</b>${payment.notes ? `<br><small>${esc(payment.notes)}</small>` : ''}</td>
            <td>${esc(periodLabel)}</td>
            <td>Cobro #${payment.charge_id || '—'}</td>
            <td class="num-cell tabular">${money(payment.amount)}</td>
          </tr>
        </tbody>
      </table>
      <div class="doc-total"><span>Total pagado</span><strong class="tabular">${money(payment.amount)}</strong></div>
      <footer class="doc-footer">
        <span>Documento de cobro no tributario. No es boleta ni factura del SII.</span>
        <span>${esc(contract.notes || 'Mensualidad fija.')}</span>
      </footer>
    </article>`;

  dialog.innerHTML = `
    <div class="doc-toolbar">
      <h2 id="docTitle" class="doc-bar-title">Comprobante de pago · #${code}</h2>
      <div class="doc-toolbar-actions">
        <button type="button" class="button secondary button-sm" id="copyMaintPayBtn">Copiar resumen</button>
        <button type="button" class="button primary button-sm" id="printMaintPayPdfBtn">⎙ Guardar / Imprimir PDF</button>
        <button type="button" class="icon-button" id="closeDocDialog" aria-label="Cerrar">✕</button>
      </div>
    </div>
    <div class="doc-preview-wrap">${sheetHtml}</div>`;

  dialog.querySelector('#closeDocDialog').onclick = () => dialog.close();
  dialog.querySelector('#copyMaintPayBtn').onclick = async () => {
    try {
      await navigator.clipboard.writeText(summaryText);
      notify('Comprobante copiado al portapapeles.');
    } catch {
      notify('No se pudo copiar automáticamente.');
    }
  };
  dialog.querySelector('#printMaintPayPdfBtn').onclick = () => {
    const mount = $('#printMount');
    if (mount) mount.innerHTML = dialog.querySelector('#printableDocument').outerHTML;
    window.print();
  };
  dialog.showModal();
}

function openContractModal(contract = null) {
  const dialog = $('#detailDialog');
  const isEdit = Boolean(contract);
  dialog.innerHTML = `
    <div class="detail-head">
      <div><div class="eyebrow">Mantenimientos mensuales</div><h2 id="detailTitle">${isEdit ? 'Editar contrato' : 'Nuevo contrato'}</h2></div>
      <button type="button" class="icon-button detail-close" aria-label="Cerrar">✕</button>
    </div>
    <form id="maintContractForm" class="form-fields">
      <label class="form-field">Empresa o cliente<input name="company_name" value="${esc(contract?.company_name || '')}" required placeholder="ej. Corssen Logística"></label>
      <label class="form-field">Persona de contacto<input name="contact_name" value="${esc(contract?.contact_name || '')}" placeholder="ej. Daniel"></label>
      <label class="form-field">Teléfono / WhatsApp<input name="contact_phone" type="tel" value="${esc(contract?.contact_phone || '')}" placeholder="+56 9 ..."></label>
      <label class="form-field">Correo electrónico<input name="contact_email" type="email" value="${esc(contract?.contact_email || '')}" placeholder="correo@empresa.cl"></label>
      <label class="form-field">Nombre del plan<input name="plan_name" value="${esc(contract?.plan_name || 'Plan Integral')}" required></label>
      <label class="form-field">Mensualidad fija (CLP)<input name="monthly_fee" type="number" min="0" step="1" value="${esc(contract?.monthly_fee ?? 65000)}" required></label>
      <label class="form-field">Fecha de inicio<input name="start_date" type="date" value="${esc(contract?.start_date || localTodayKey())}"></label>
      <label class="form-field">Título panel sistema<input name="cf_label" value="${esc(contract?.cf_label || '')}" placeholder="ej. Cloudflare de Corssen"></label>
      <label class="form-field full">Descripción del sistema<input name="cf_description" value="${esc(contract?.cf_description || '')}" placeholder="ej. Solicitudes, errores y base de datos del sistema de flota"></label>
      <label class="form-field full">Notas del servicio<textarea name="notes" rows="2">${esc(contract?.notes || 'Mensualidad fija. Las horas y el consumo se informan como detalle del servicio.')}</textarea></label>
      <div class="modal-actions full maint-modal-actions">
        ${isEdit ? `<button type="button" class="button ghost-danger" id="deleteMaintContractBtn">Eliminar contrato</button>` : '<span></span>'}
        <div class="profile-actions-right">
          <button type="button" class="button secondary" id="cancelMaintContract">Cancelar</button>
          <button type="submit" class="button primary">${isEdit ? 'Guardar cambios' : 'Crear contrato'} <span>→</span></button>
        </div>
      </div>
    </form>`;

  dialog.querySelector('.detail-close').onclick = () => dialog.close();
  dialog.querySelector('#cancelMaintContract').onclick = () => dialog.close();
  dialog.querySelector('#deleteMaintContractBtn')?.addEventListener('click', async () => {
    const ok = await confirmAction({
      title: '¿Eliminar contrato de mantenimiento?',
      message: `Se eliminará "${contract.company_name}" y todo su historial de intervenciones, métricas y cobros.`,
      confirmLabel: 'Eliminar',
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/api/maintenance/contracts/${contract.id}`, { method: 'DELETE' });
      dialog.close();
      maintContractId = null;
      notify('Contrato eliminado.');
      await renderMaintenance();
    } catch (e) { notify(e.message); }
  });
  dialog.querySelector('#maintContractForm').onsubmit = async e => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(e.currentTarget));
    values.monthly_fee = Number(values.monthly_fee || 0);
    try {
      const saved = await api(isEdit ? `/api/maintenance/contracts/${contract.id}` : '/api/maintenance/contracts', {
        method: isEdit ? 'PUT' : 'POST',
        body: JSON.stringify(values),
      });
      maintContractId = saved.id;
      dialog.close();
      notify(isEdit ? 'Contrato actualizado.' : 'Contrato creado.');
      await renderMaintenance();
    } catch (err) { notify(err.message); }
  };
  dialog.showModal();
}

function openContactModal(contract) {
  const dialog = $('#detailDialog');
  const wa = whatsappLink(contract.contact_phone, `Hola ${contract.contact_name || contract.company_name}, te escribo desde ServiTec Pro por tu mantenimiento mensual.`);
  dialog.innerHTML = `
    <div class="detail-head">
      <div><div class="eyebrow">Datos de contacto</div><h2 id="detailTitle">${esc(contract.company_name)}</h2></div>
      <button type="button" class="icon-button detail-close" aria-label="Cerrar">✕</button>
    </div>
    <div class="detail-meta-grid">
      <div><small>Contacto</small><b>${esc(contract.contact_name || '—')}</b></div>
      <div><small>Teléfono</small><b>${esc(contract.contact_phone || '—')}</b></div>
      <div><small>Correo</small><b>${esc(contract.contact_email || '—')}</b></div>
      <div><small>Plan</small><b>${esc(contract.plan_name)} · ${money(contract.monthly_fee)}</b></div>
    </div>
    <div class="detail-actions-bar">
      ${contract.contact_phone ? `<a class="button secondary button-sm" href="tel:${esc(contract.contact_phone)}">Llamar</a>` : ''}
      ${wa ? `<a class="button secondary button-sm" href="${esc(wa)}" target="_blank" rel="noopener noreferrer">WhatsApp</a>` : ''}
      ${contract.contact_email ? `<a class="button secondary button-sm" href="mailto:${esc(contract.contact_email)}">Correo</a>` : ''}
      <button type="button" class="button primary button-sm" id="editContactContractBtn">✎ Editar datos</button>
    </div>`;
  dialog.querySelector('.detail-close').onclick = () => dialog.close();
  dialog.querySelector('#editContactContractBtn').onclick = () => {
    dialog.close();
    openContractModal(contract);
  };
  dialog.showModal();
}

function openInterventionModal(contractId, item = null) {
  const dialog = $('#detailDialog');
  const isEdit = Boolean(item);
  const cats = ['Soporte', 'Mantención', 'Respaldo', 'Infraestructura', 'Otro'];
  const defaultDate = maintPeriod === currentMonthKey() ? localTodayKey() : `${maintPeriod}-01`;
  dialog.innerHTML = `
    <div class="detail-head">
      <div><div class="eyebrow">Registro técnico</div><h2 id="detailTitle">${isEdit ? 'Editar intervención' : 'Registrar intervención'}</h2></div>
      <button type="button" class="icon-button detail-close" aria-label="Cerrar">✕</button>
    </div>
    <form id="maintInterventionForm" class="form-fields">
      <label class="form-field">Fecha<input name="work_date" type="date" value="${esc(item?.work_date || defaultDate)}" required></label>
      <label class="form-field">Categoría<select name="category">${selectOptions(cats, item?.category || 'Soporte')}</select></label>
      <label class="form-field full">Descripción<input name="description" value="${esc(item?.description || '')}" required placeholder="ej. Mantención, revisión de base de datos, soporte..."></label>
      <label class="form-field">Duración (minutos)<input name="duration_minutes" type="number" min="0" step="15" value="${esc(item?.duration_minutes ?? 60)}" required></label>
      <label class="form-field">Respaldos realizados<input name="backups_count" type="number" min="0" step="1" value="${esc(item?.backups_count ?? 0)}"></label>
      <label class="form-field full">Notas internas<textarea name="notes" rows="2">${esc(item?.notes || '')}</textarea></label>
      <div class="modal-actions full">
        <button type="button" class="button secondary" id="cancelIntervention">Cancelar</button>
        <button type="submit" class="button primary">${isEdit ? 'Guardar cambios' : 'Guardar intervención'} <span>→</span></button>
      </div>
    </form>`;
  dialog.querySelector('.detail-close').onclick = () => dialog.close();
  dialog.querySelector('#cancelIntervention').onclick = () => dialog.close();
  dialog.querySelector('#maintInterventionForm').onsubmit = async e => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.currentTarget));
    v.contract_id = contractId;
    v.duration_minutes = Number(v.duration_minutes || 0);
    v.backups_count = Number(v.backups_count || 0);
    try {
      await api(isEdit ? `/api/maintenance/interventions/${item.id}` : '/api/maintenance/interventions', {
        method: isEdit ? 'PUT' : 'POST',
        body: JSON.stringify(v),
      });
      maintPeriod = v.work_date.slice(0, 7);
      dialog.close();
      notify(isEdit ? 'Intervención actualizada.' : 'Intervención registrada.');
      await renderMaintenance();
    } catch (err) { notify(err.message); }
  };
  dialog.showModal();
}

function openMetricsConfigModal(contract, period, metric) {
  const dialog = $('#detailDialog');
  const numVal = v => Number(v || 0);
  dialog.innerHTML = `
    <div class="detail-head">
      <div><div class="eyebrow">Medición del sistema · ${esc(period)}</div><h2 id="detailTitle">Métricas y conexión Cloudflare</h2></div>
      <button type="button" class="icon-button detail-close" aria-label="Cerrar">✕</button>
    </div>
    <form id="maintMetricsForm" class="form-fields">
      <label class="form-field">Solicitudes<input name="requests" type="number" min="0" value="${esc(metric?.requests ?? 0)}"></label>
      <label class="form-field">Errores del Worker<input name="worker_errors" type="number" min="0" value="${esc(metric?.worker_errors ?? 0)}"></label>
      <label class="form-field">Filas leídas en D1<input name="d1_rows_read" type="number" min="0" value="${esc(metric?.d1_rows_read ?? 0)}"></label>
      <label class="form-field">Filas escritas en D1<input name="d1_rows_written" type="number" min="0" value="${esc(metric?.d1_rows_written ?? 0)}"></label>
      <label class="form-field">Consultas lectura D1<input name="d1_read_queries" type="number" min="0" value="${esc(metric?.d1_read_queries ?? 0)}"></label>
      <label class="form-field">Consultas escritura D1<input name="d1_write_queries" type="number" min="0" value="${esc(metric?.d1_write_queries ?? 0)}"></label>
      <label class="form-field">Pico almacenamiento D1 (MB)<input name="d1_storage_mb" type="number" min="0" step="0.01" value="${esc(metric?.d1_storage_mb ?? 0)}"></label>
      <label class="form-field">Fecha última medición<input name="last_measured_at" type="date" value="${esc(metric?.last_measured_at || localTodayKey())}"></label>
      <label class="form-field">Días recopilados<input name="days_collected" type="number" min="0" max="31" value="${esc(metric?.days_collected ?? 0)}"></label>
      <label class="form-field">Días esperados del período<input name="days_expected" type="number" min="0" max="31" value="${esc(metric?.days_expected ?? 0)}"></label>
      <label class="form-field full">Cloudflare Account ID (para consulta en vivo)<input name="cf_account_id" value="${esc(contract.cf_account_id || '')}" placeholder="${contract.cf_account_configured && !contract.cf_account_id ? '•••••••• (configurado en servidor; deja vacío para mantener)' : 'Account ID de Cloudflare'}"></label>
      <label class="form-field">Nombre del Worker (opcional)<input name="cf_worker_name" value="${esc(contract.cf_worker_name || '')}" placeholder="ej. corssen"></label>
      <label class="form-field">ID base D1 (opcional)<input name="cf_d1_id" value="${esc(contract.cf_d1_id || '')}" placeholder="UUID de D1"></label>
      <label class="form-field full">Token API Cloudflare (solo lectura Analytics, se guarda en servidor)<input name="cf_api_token" type="password" placeholder="${contract.cf_configured ? '•••••••• (ya configurado; deja vacío para mantener)' : 'Pega token con permiso Account Analytics Read'}"></label>
      <div class="profile-alert full" id="maintMetricsError" role="alert" hidden></div>
      <div class="modal-actions full maint-modal-actions">
        <button type="button" class="button secondary" id="cancelMetricsBtn">Cancelar</button>
        <div class="profile-actions-right">
          <button type="submit" class="button secondary" data-mode="save">Guardar</button>
          <button type="submit" class="button primary" data-mode="check">Guardar y consultar <span>→</span></button>
        </div>
      </div>
    </form>`;
  dialog.querySelector('.detail-close').onclick = () => dialog.close();
  dialog.querySelector('#cancelMetricsBtn').onclick = () => dialog.close();
  dialog.querySelector('#maintMetricsForm').onsubmit = async e => {
    e.preventDefault();
    const errBox = dialog.querySelector('#maintMetricsError');
    if (errBox) { errBox.hidden = true; errBox.textContent = ''; }
    const mode = e.submitter?.dataset?.mode || 'save';
    const v = Object.fromEntries(new FormData(e.currentTarget));
    const cfAccountId = String(v.cf_account_id || '').trim();
    const cfWorkerName = String(v.cf_worker_name || '').trim();
    const cfD1Id = String(v.cf_d1_id || '').trim();
    const cfApiToken = String(v.cf_api_token || '').trim();
    const cfChanged = cfAccountId !== (contract.cf_account_id || '')
      || cfWorkerName !== (contract.cf_worker_name || '')
      || cfD1Id !== (contract.cf_d1_id || '')
      || Boolean(cfApiToken);

    const metricChanged = !metric
      ? [v.requests, v.worker_errors, v.d1_rows_read, v.d1_rows_written, v.d1_read_queries, v.d1_write_queries, v.d1_storage_mb, v.days_collected, v.days_expected].some(x => numVal(x) > 0)
      : (
        numVal(v.requests) !== numVal(metric.requests) ||
        numVal(v.worker_errors) !== numVal(metric.worker_errors) ||
        numVal(v.d1_rows_read) !== numVal(metric.d1_rows_read) ||
        numVal(v.d1_rows_written) !== numVal(metric.d1_rows_written) ||
        numVal(v.d1_read_queries) !== numVal(metric.d1_read_queries) ||
        numVal(v.d1_write_queries) !== numVal(metric.d1_write_queries) ||
        numVal(v.d1_storage_mb) !== numVal(metric.d1_storage_mb) ||
        numVal(v.days_collected) !== numVal(metric.days_collected) ||
        numVal(v.days_expected) !== numVal(metric.days_expected) ||
        String(v.last_measured_at || '') !== String(metric.last_measured_at || '')
      );

    try {
      if (cfChanged) {
        await api(`/api/maintenance/contracts/${contract.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            cf_account_id: cfAccountId,
            cf_worker_name: cfWorkerName,
            cf_d1_id: cfD1Id,
            ...(cfApiToken ? { cf_api_token: cfApiToken } : {}),
          }),
        });
      }
      if (metricChanged || (mode === 'save' && !cfChanged)) {
        await api('/api/maintenance/metrics', {
          method: 'PUT',
          body: JSON.stringify({
            contract_id: contract.id,
            period,
            requests: numVal(v.requests),
            worker_errors: numVal(v.worker_errors),
            d1_rows_read: numVal(v.d1_rows_read),
            d1_rows_written: numVal(v.d1_rows_written),
            d1_read_queries: numVal(v.d1_read_queries),
            d1_write_queries: numVal(v.d1_write_queries),
            d1_storage_mb: numVal(v.d1_storage_mb),
            days_collected: numVal(v.days_collected),
            days_expected: numVal(v.days_expected),
            last_measured_at: v.last_measured_at,
          }),
        });
      }
      if (mode === 'check') {
        const res = await api(`/api/maintenance/contracts/${contract.id}/metrics/check`, {
          method: 'POST',
          body: JSON.stringify({ period }),
        });
        dialog.close();
        notify(res.message || 'Métricas actualizadas desde Cloudflare.');
      } else {
        dialog.close();
        notify(cfChanged && !metricChanged ? 'Conexión Cloudflare guardada.' : 'Medición actualizada.');
      }
      await renderMaintenance();
    } catch (err) {
      if (errBox) {
        errBox.textContent = err.message || 'No se pudo consultar Cloudflare.';
        errBox.hidden = false;
      }
      notify(err.message);
      if (cfChanged) await renderMaintenance();
    }
  };
  dialog.showModal();
}

function openMaintPaymentModal(charge) {
  const remaining = Math.max(0, charge.amount - charge.paid_amount);
  const dialog = $('#detailDialog');
  dialog.innerHTML = `
    <div class="detail-head">
      <div><div class="eyebrow">Cobro de mantenimiento · ${esc(charge.period)}</div><h2 id="detailTitle">Registrar pago</h2></div>
      <button type="button" class="icon-button detail-close" aria-label="Cerrar">✕</button>
    </div>
    <form id="maintPayForm" class="form-fields">
      <label class="form-field">Monto recibido (CLP)<input name="amount" type="number" min="1" max="${remaining}" value="${remaining}" required></label>
      <label class="form-field">Método<select name="method">${selectOptions(['Transferencia', 'Efectivo', 'Tarjeta', 'Otro'], 'Transferencia')}</select></label>
      <label class="form-field full">Fecha de pago<input name="paid_at" type="date" value="${localTodayKey()}" required></label>
      <div class="modal-actions full">
        <button type="button" class="button secondary" id="cancelMaintPay">Cancelar</button>
        <button type="submit" class="button primary">Registrar pago <span>→</span></button>
      </div>
    </form>`;
  dialog.querySelector('.detail-close').onclick = () => dialog.close();
  dialog.querySelector('#cancelMaintPay').onclick = () => dialog.close();
  dialog.querySelector('#maintPayForm').onsubmit = async e => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.currentTarget));
    v.amount = Number(v.amount || 0);
    try {
      await api(`/api/maintenance/charges/${charge.id}/payments`, { method: 'POST', body: JSON.stringify(v) });
      dialog.close();
      notify('Pago registrado en el contrato.');
      await renderMaintenance();
    } catch (err) { notify(err.message); }
  };
  dialog.showModal();
}

async function renderMaintenance() {
  try {
    const qs = new URLSearchParams();
    if (maintContractId) qs.set('contractId', String(maintContractId));
    if (maintPeriod) qs.set('period', maintPeriod);
    const data = await api(`/api/maintenance?${qs.toString()}`);
    maintState = data;

    if (!data.activeContract) {
      $('#pageContent').innerHTML = `
        <div class="welcome-row">
          <div>
            <div class="eyebrow">PRIVADO · SOLO PROPIETARIO</div>
            <h1>Mantenimientos mensuales</h1>
            <p class="subtitle">Servicios, recursos y cobros de tus clientes.</p>
          </div>
          <button class="button primary" id="newMaintContractBtn" type="button">＋ Nuevo contrato</button>
        </div>
        <section class="panel"><div class="empty-box"><b>Aún no tienes contratos de mantenimiento</b><p>Crea el primer contrato mensual para registrar intervenciones, horas trabajadas, respaldos y cobros mensuales separados.</p><button class="button primary" id="emptyCreateContract" type="button">＋ Crear primer contrato</button></div></section>`;
      $('#newMaintContractBtn').onclick = () => openContractModal();
      $('#emptyCreateContract').onclick = () => openContractModal();
      return;
    }

    const c = data.activeContract;
    const contractLabel = item => item.company_name || item.linked_client_name || item.cf_label || `Contrato #${item.id}`;
    const activeName = contractLabel(c);
    maintContractId = c.id;
    maintPeriod = data.period;
    const s = data.summary;
    const m = data.metric;
    const periodLabel = formatPeriodLabel(data.period);
    const hoursValue = Math.round((s.minutesTotal / 60) * 10) / 10;
    const catSummary = Object.entries(data.categories).map(([k, v]) => `${esc(k)}: ${v}`).join(' · ') || 'Sin intervenciones este mes';
    const waText = buildMaintenanceMessage(data);
    const waHref = whatsappLink(c.contact_phone, waText) || `https://wa.me/?text=${encodeURIComponent(waText)}`;
    const mailHref = `mailto:${encodeURIComponent(c.contact_email || '')}?subject=${encodeURIComponent(`Resumen mantenimiento mensual · ${activeName} · ${periodLabel}`)}&body=${encodeURIComponent(waText)}`;
    const isCurrentMonth = data.period === currentMonthKey();

    $('#pageContent').innerHTML = `
      <div class="welcome-row">
        <div>
          <div class="eyebrow">PRIVADO · SOLO PROPIETARIO</div>
          <h1>Mantenimientos mensuales</h1>
          <p class="subtitle">Servicios, recursos y cobros de tus clientes.</p>
        </div>
        <button class="button secondary" id="newMaintContractBtn" type="button">＋ Nuevo contrato</button>
      </div>

      <section class="panel maint-card">
        <div class="maint-filters-grid">
          <label class="form-field">
            <span>Cliente</span>
            <select id="maintContractSelect">
              ${data.contracts.map(item => `<option value="${item.id}" ${item.id === c.id ? 'selected' : ''}>${esc(contractLabel(item))}</option>`).join('')}
            </select>
          </label>
          <label class="form-field">
            <span>Período</span>
            <select id="maintPeriodSelect">
              ${data.periods.map(p => `<option value="${p}" ${p === data.period ? 'selected' : ''}>${esc(formatPeriodLabel(p))}</option>`).join('')}
            </select>
          </label>
        </div>
        <div class="maint-top-actions">
          <button class="button secondary" id="maintContactBtn" type="button">Datos de contacto</button>
          <a class="button secondary" id="maintBackupBtn" href="/api/maintenance/contracts/${c.id}/export">Respaldar registros</a>
          <button class="button secondary" id="maintEditContractBtn" type="button">✎ Editar contrato</button>
        </div>
        <div class="maint-contract-summary">
          <h2>${esc(activeName)}${c.contact_name ? ` · ${esc(c.contact_name)}` : ''}</h2>
          <p class="maint-plan-line">${esc(c.plan_name)} · <strong>${money(c.monthly_fee)} CLP/mes</strong>${c.start_date ? ` · Desde ${date(c.start_date)}` : ''}</p>
          <p class="maint-note">${esc(c.notes || 'Mensualidad fija. Las horas y el consumo se informan como detalle del servicio.')}</p>
        </div>
      </section>

      <section class="metric-grid maint-kpi-grid">
        <article class="metric-card">
          <div class="metric-top"><span>Intervenciones</span></div>
          <strong>${s.interventionsCount}</strong>
          <small class="muted">${esc(maintDeltaText(s.interventionsDelta, `frente a ${data.previousPeriod}`))}</small>
        </article>
        <article class="metric-card">
          <div class="metric-top"><span>Horas trabajadas</span></div>
          <strong>${hoursValue}</strong>
          <small class="muted">${esc(maintDeltaText(s.minutesDelta, 'minutos frente al mes anterior'))}</small>
        </article>
        <article class="metric-card">
          <div class="metric-top"><span>Respaldos registrados</span></div>
          <strong>${s.backupsCount}</strong>
          <small class="muted">${esc(maintDeltaText(s.backupsDelta, 'frente al mes anterior'))}</small>
        </article>
        <article class="metric-card">
          <div class="metric-top"><span>Cobro del período</span></div>
          <strong class="money-metric">${money(s.chargeAmount)}</strong>
          <small class="muted">${esc(s.chargeStatus)}</small>
        </article>
      </section>

      <section class="panel maint-card">
        <h2>Intervenciones · ${esc(periodLabel)}</h2>
        <div class="maint-section-bar">
          <button class="button primary maint-wide-btn" id="addInterventionBtn" type="button">＋ Registrar intervención</button>
        </div>
        <p class="maint-cat-summary">${catSummary}</p>
        <div class="table-wrap mobile-cards-table">
          <table>
            <thead>
              <tr><th>Fecha</th><th>Categoría</th><th>Descripción</th><th>Duración</th><th class="actions-head">Acciones</th></tr>
            </thead>
            <tbody>
              ${data.interventions.length
                ? data.interventions.map(i => `
                  <tr>
                    <td data-label="Fecha">${esc(date(i.work_date))}</td>
                    <td data-label="Categoría">${esc(i.category)}</td>
                    <td data-label="Descripción"><b>${esc(i.description)}</b></td>
                    <td data-label="Duración" class="tabular">${i.duration_minutes} min</td>
                    <td class="row-actions" data-label="Acciones">
                      <button type="button" class="small-action maint-edit-int" data-id="${i.id}" title="Editar">✎</button>
                      <button type="button" class="small-action maint-del-int" data-id="${i.id}" title="Eliminar">✕</button>
                    </td>
                  </tr>`).join('')
                : `<tr class="empty-row"><td colspan="5" class="empty-inline">No hay intervenciones registradas en ${esc(periodLabel)}.</td></tr>`}
            </tbody>
          </table>
        </div>
      </section>

      <section class="panel maint-card">
        <h2>${esc(c.cf_label || `Estado del sistema · ${activeName}`)}</h2>
        <div class="maint-cf-actions">
          <button class="button primary maint-wide-btn" id="maintCheckCfBtn" type="button">Consultar ahora</button>
          <button class="button secondary" id="maintConfigCfBtn" type="button">Registrar medición / Configurar</button>
        </div>
        <div class="maint-cf-status">
          <span class="status-dot ${(c.cf_configured && (c.cf_account_id || c.cf_account_configured)) || m ? 'ok' : ''}"></span>
          <strong>${c.cf_configured && (c.cf_account_id || c.cf_account_configured) ? `Conectado${c.cf_worker_name ? ` · Worker ${esc(c.cf_worker_name)}` : ''}${c.cf_from_env ? ' · Servidor' : ''}` : c.cf_configured ? 'Falta Account ID' : (c.cf_account_id || c.cf_account_configured) ? 'Falta Token API' : m ? 'Medición registrada' : 'Sin medición'}</strong>
        </div>
        <div class="profile-alert" id="maintCfError" role="alert" hidden></div>
        <p class="maint-note">· ${esc(c.cf_description || 'Solicitudes, errores y base de datos del sistema del cliente')}</p>
        <div class="table-wrap">
          <table class="maint-metrics-table">
            <thead><tr><th>Medición automática</th><th class="num-head">Valor</th></tr></thead>
            <tbody>
              <tr><td>Solicitudes</td><td class="num-cell tabular">${m ? formatNumberCL(m.requests) : '—'}</td></tr>
              <tr><td>Errores del Worker</td><td class="num-cell tabular">${m ? formatNumberCL(m.worker_errors) : '—'}</td></tr>
              <tr><td>Filas leídas en D1</td><td class="num-cell tabular">${m ? formatNumberCL(m.d1_rows_read) : '—'}</td></tr>
              <tr><td>Filas escritas en D1</td><td class="num-cell tabular">${m ? formatNumberCL(m.d1_rows_written) : '—'}</td></tr>
              <tr><td>Consultas de lectura D1</td><td class="num-cell tabular">${m ? formatNumberCL(m.d1_read_queries) : '—'}</td></tr>
              <tr><td>Consultas de escritura D1</td><td class="num-cell tabular">${m ? formatNumberCL(m.d1_write_queries) : '—'}</td></tr>
              <tr><td>Pico de almacenamiento D1 (MB)</td><td class="num-cell tabular">${m ? esc(String(m.d1_storage_mb)) : '—'}</td></tr>
            </tbody>
          </table>
        </div>
        <div class="maint-cf-footnote">
          <p>${m ? `Días completos recopilados: ${m.days_collected} de ${m.days_expected}.` : 'Todavía no hay días recopilados en este período.'}</p>
          ${m?.note && m.note !== 'Medición sincronizada desde Cloudflare.' ? `<p class="muted">${esc(m.note)}</p>` : ''}
          ${isCurrentMonth ? '<p>El mes todavía está en curso. Este resumen no representa su cierre. Incluye el día actual parcial; las cifras pueden cambiar.</p>' : ''}
          ${m?.last_measured_at ? `<p>▸ Última medición ${esc(m.last_measured_at)}</p>` : ''}
          <small class="muted">Zona horaria: Chile continental. Estas mediciones son informativas del servicio y no generan cargos extra.</small>
        </div>
      </section>

      <section class="panel maint-card">
        <h2>Resumen y cobro mensual</h2>
        <div class="maint-billing-grid">
          <button class="button primary" id="maintEmitChargeBtn" type="button">${s.periodCharge ? (s.periodCharge.status === 'Pagado' ? 'Cobro pagado ✓' : 'Registrar pago') : 'Generar cobro'}</button>
          <button class="button secondary" id="maintPdfBtn" type="button">Descargar PDF</button>
          <button class="button secondary" id="maintSharePdfBtn" type="button">Compartir PDF</button>
          <a class="button secondary" href="${esc(waHref)}" target="_blank" rel="noopener noreferrer">WhatsApp</a>
          <a class="button secondary full-span" href="${esc(mailHref)}">Correo</a>
        </div>
        <div class="maint-disclaimer">
          <p>Documento de cobro no tributario. No es boleta ni factura del SII.</p>
          <p>WhatsApp y correo abren un mensaje editable. Descarga el PDF y adjúntalo, o usa Compartir PDF si tu dispositivo permite compartir archivos. No se crea un enlace público a tus registros.</p>
        </div>
      </section>

      <section class="panel maint-card">
        <h2>Historial de cobros</h2>
        <p class="maint-note">Los cobros de mantenimiento se gestionan aquí y no se duplican en Pagos.</p>
        <div class="table-wrap mobile-cards-table">
          <table>
            <thead><tr><th>Período</th><th>Monto</th><th>Vence</th><th>Pagado</th><th class="actions-head">Acciones</th></tr></thead>
            <tbody>
              ${data.charges.length
                ? data.charges.map(ch => `
                  <tr>
                    <td data-label="Período"><b>${esc(ch.period)}</b></td>
                    <td data-label="Monto" class="tabular">${money(ch.amount)}</td>
                    <td data-label="Vence">${esc(date(ch.due_date))}</td>
                    <td data-label="Pagado" class="tabular">${money(ch.paid_amount)}</td>
                    <td class="row-actions" data-label="Acciones">
                      ${ch.paid_amount < ch.amount ? `<button type="button" class="small-action maint-pay-charge" data-id="${ch.id}" title="Registrar pago">＄</button>` : '<span class="pill ok">Pagado</span>'}
                      ${ch.paid_amount === 0 ? `<button type="button" class="small-action maint-del-charge" data-id="${ch.id}" title="Eliminar cobro">✕</button>` : ''}
                    </td>
                  </tr>`).join('')
                : `<tr class="empty-row"><td colspan="5" class="empty-inline">No hay cobros generados aún para este contrato.</td></tr>`}
            </tbody>
          </table>
        </div>
        <h3 class="maint-subhead">Pagos recibidos</h3>
        <div class="maint-payments-list">
          ${data.payments.length
            ? data.payments.map(p => `
              <div class="maint-payment-row">
                <span class="maint-payment-info">${esc(date(p.paid_at))} · Cobro #${p.charge_id}${p.period ? ` (${esc(p.period)})` : ''} · <strong class="tabular">${money(p.amount)}</strong> · ${esc(String(p.method || '').toLowerCase())}</span>
                <button type="button" class="button secondary button-sm maint-pay-pdf" data-id="${p.id}">⎙ Descargar PDF</button>
              </div>`).join('')
            : `<p class="maint-note">Aún no se registran pagos recibidos.</p>`}
        </div>
      </section>`;

    $('#newMaintContractBtn').onclick = () => openContractModal();
    $('#maintEditContractBtn').onclick = () => openContractModal(c);
    $('#maintContactBtn').onclick = () => openContactModal(c);
    $('#maintContractSelect').onchange = e => { maintContractId = Number(e.target.value); renderMaintenance(); };
    $('#maintPeriodSelect').onchange = e => { maintPeriod = e.target.value; renderMaintenance(); };
    $('#addInterventionBtn').onclick = () => openInterventionModal(c.id);
    $('#maintConfigCfBtn').onclick = () => openMetricsConfigModal(c, data.period, m);

    $('#maintCheckCfBtn').onclick = async () => {
      const btn = $('#maintCheckCfBtn');
      const errBox = $('#maintCfError');
      const prevLabel = btn.textContent;
      if (errBox) { errBox.hidden = true; errBox.textContent = ''; }
      btn.disabled = true;
      btn.textContent = 'Consultando...';
      try {
        const res = await api(`/api/maintenance/contracts/${c.id}/metrics/check`, {
          method: 'POST',
          body: JSON.stringify({ period: data.period }),
        });
        notify(res.message || 'Medición actualizada.');
        await renderMaintenance();
      } catch (err) {
        if (errBox) {
          errBox.textContent = err.message || 'No se pudo consultar Cloudflare.';
          errBox.hidden = false;
        }
        notify(err.message);
      } finally {
        if (btn.isConnected) {
          btn.disabled = false;
          btn.textContent = prevLabel;
        }
      }
    };

    $('#maintEmitChargeBtn').onclick = async () => {
      if (s.periodCharge) {
        if (s.periodCharge.status === 'Pagado') {
          notify('Este período ya figura como pagado.');
          return;
        }
        openMaintPaymentModal(s.periodCharge);
        return;
      }
      try {
        await api('/api/maintenance/charges', {
          method: 'POST',
          body: JSON.stringify({ contract_id: c.id, period: data.period, amount: c.monthly_fee }),
        });
        notify(`Cobro de ${periodLabel} generado.`);
        await renderMaintenance();
      } catch (err) { notify(err.message); }
    };

    $('#maintPdfBtn').onclick = () => openMaintenancePdf(data);
    $('#maintSharePdfBtn').onclick = async () => {
      if (navigator.share) {
        try {
          await navigator.share({ title: `Mantenimiento ${c.company_name} · ${periodLabel}`, text: waText });
          return;
        } catch (err) {
          if (err?.name === 'AbortError') return;
        }
      }
      openMaintenancePdf(data);
    };

    document.querySelectorAll('.maint-edit-int').forEach(btn => {
      btn.onclick = () => {
        const item = data.interventions.find(x => x.id === Number(btn.dataset.id));
        if (item) openInterventionModal(c.id, item);
      };
    });
    document.querySelectorAll('.maint-del-int').forEach(btn => {
      btn.onclick = async () => {
        const ok = await confirmAction({ title: '¿Eliminar intervención?', message: 'Se quitará del registro de este período.', confirmLabel: 'Eliminar', danger: true });
        if (!ok) return;
        try {
          await api(`/api/maintenance/interventions/${btn.dataset.id}`, { method: 'DELETE' });
          notify('Intervención eliminada.');
          await renderMaintenance();
        } catch (err) { notify(err.message); }
      };
    });
    document.querySelectorAll('.maint-pay-charge').forEach(btn => {
      btn.onclick = () => {
        const ch = data.charges.find(x => x.id === Number(btn.dataset.id));
        if (ch) openMaintPaymentModal(ch);
      };
    });
    document.querySelectorAll('.maint-del-charge').forEach(btn => {
      btn.onclick = async () => {
        const ok = await confirmAction({ title: '¿Eliminar cobro pendiente?', message: 'Solo se puede eliminar mientras no tenga pagos registrados.', confirmLabel: 'Eliminar', danger: true });
        if (!ok) return;
        try {
          await api(`/api/maintenance/charges/${btn.dataset.id}`, { method: 'DELETE' });
          notify('Cobro eliminado.');
          await renderMaintenance();
        } catch (err) { notify(err.message); }
      };
    });
    document.querySelectorAll('.maint-pay-pdf').forEach(btn => {
      btn.onclick = () => {
        const payment = data.payments.find(p => p.id === Number(btn.dataset.id));
        if (!payment) return;
        const charge = data.charges.find(ch => ch.id === payment.charge_id) || null;
        openMaintPaymentPdf(c, payment, charge);
      };
    });
  } catch (e) {
    showError(e);
  }
}
