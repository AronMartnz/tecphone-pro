// Extensión de la tabla de pagos para links y consulta de estado de Mercado Pago.
function addMercadoPagoButtons() {
  if (!document.querySelector('#crumb')?.textContent.includes('Pagos')) return;
  const table = document.querySelector('#tableBody');
  if (!table) return;
  table.querySelectorAll('tr').forEach(row => {
    const id = row.querySelector('.edit-record')?.dataset.id;
    if (!id || !row.cells[0]?.textContent.trim()) return;
    const payment = records.find(record => record.id === Number(id));
    if (payment?.status === 'Pagado' && payment.client_phone && !row.querySelector('.wa-thanks')) {
      const phone = String(payment.client_phone).replace(/\D/g, '');
      const whatsappPhone = phone.startsWith('56') ? phone : '56' + phone.replace(/^0/, '');
      const name = payment.client_name || 'cliente';
      const message = 'Hola, ' + name + '. ¡Muchas gracias por confiar en ServiTec Pro! Si quedaste conforme con el servicio, nos ayudaría mucho que nos recomendaras por WhatsApp. ¡Gracias!';
      const thanks = document.createElement('a');
      thanks.href = 'https://wa.me/' + whatsappPhone + '?text=' + encodeURIComponent(message);
      thanks.target = '_blank';
      thanks.rel = 'noopener noreferrer';
      thanks.className = 'payment-link wa-thanks';
      thanks.title = 'Abrir WhatsApp con un mensaje de agradecimiento listo';
      thanks.textContent = 'Agradecer por WhatsApp';
      row.querySelector('.row-actions')?.prepend(thanks);
    }
    if (payment?.provider === 'Mercado Pago' && !row.querySelector('.mp-review')) {
      const review = document.createElement('button');
      review.className = 'small-action mp-review';
      review.dataset.id = id;
      review.textContent = 'Revisar cobro';
      review.title = 'Ver intentos y recuperar un enlace pendiente';
      row.querySelector('.row-actions')?.prepend(review);
    }
    if (row.querySelector('.mp-checkout, .mp-open, .mp-refresh')) return;
    if (payment?.checkout_url) {
      const link = document.createElement('a');
      link.href = payment.checkout_url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.className = 'payment-link mp-open';
      link.textContent = 'Abrir pago';
      row.querySelector('.row-actions')?.prepend(link);
      if (capabilities.paymentRefresh) {
        const refresh = document.createElement('button');
        refresh.className = 'small-action mp-refresh';
        refresh.dataset.id = id;
        refresh.title = 'Consultar estado del pago en Mercado Pago';
        refresh.setAttribute('aria-label', 'Consultar estado del pago en Mercado Pago');
        refresh.textContent = '↻';
        row.querySelector('.row-actions')?.prepend(refresh);
      }
      return;
    }
    if (payment?.provider_preference_id?.startsWith('creating:')) return;
    const button = document.createElement('button');
    button.className = 'small-action mp-checkout';
    button.dataset.id = id;
    button.title = 'Crear link de pago de Mercado Pago';
    button.textContent = '↗';
    row.querySelector('.row-actions')?.prepend(button);
  });
}
new MutationObserver(addMercadoPagoButtons).observe(document.body, { childList: true, subtree: true });
document.addEventListener('click', async event => {
  const review = event.target.closest('.mp-review');
  if (review) { await openPaymentReview(Number(review.dataset.id)); return; }
  const refresh = event.target.closest('.mp-refresh');
  if (refresh) {
    refresh.disabled = true;
    const label = refresh.textContent;
    refresh.textContent = '…';
    try {
      const result = await api('/api/payments/' + refresh.dataset.id + '/refresh', { method: 'POST' });
      notify(result.message);
      if (typeof loadRecords === 'function') await loadRecords('payments');
    } catch (error) {
      refresh.disabled = false;
      refresh.textContent = label;
      notify(error.message);
    }
    return;
  }
  const button = event.target.closest('.mp-checkout');
  if (!button) return;
  const label = button.textContent;
  button.disabled = true;
  button.textContent = '…';
  try {
    const result = await api('/api/payments/' + button.dataset.id + '/checkout', { method: 'POST' });
    const link = document.createElement('a');
    link.href = result.checkout_url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className = 'payment-link mp-open';
    link.textContent = 'Abrir pago';
    button.replaceWith(link);
    notify('Link creado. Puedes abrirlo o copiarlo desde la dirección del navegador.');
  } catch (error) {
    button.disabled = false;
    button.textContent = label;
    notify(error.message);
  }
});

async function openPaymentReview(id) {
  const payment = records.find(record => record.id === id);
  if (!payment) return;
  let dialog = document.querySelector('#paymentReviewDialog');
  if (!dialog) {
    dialog = document.createElement('dialog'); dialog.id = 'paymentReviewDialog'; dialog.className = 'payment-review-dialog';
    dialog.innerHTML = '<div class="modal-heading"><div><div class="eyebrow">MERCADO PAGO</div><h2>Revisar cobro</h2></div><button type="button" class="icon-button review-close" aria-label="Cerrar revisión">✕</button></div><div class="review-summary"></div><p class="review-message" role="status" aria-live="polite"></p><div class="review-attempts"></div><form class="review-recovery"><label class="form-field">Identificador de preferencia<input name="preferenceId" maxlength="200" pattern="[A-Za-z0-9_-]+" required autocomplete="off"></label><p>Introduce la preferencia existente que encontraste en Mercado Pago. Verificaremos que corresponda a este cobro.</p><button class="button primary" type="submit">Verificar y recuperar enlace</button></form><div class="modal-actions"><a class="button secondary" href="https://www.mercadopago.cl/" target="_blank" rel="noopener noreferrer">Abrir Mercado Pago</a><button type="button" class="button primary review-refresh">Consultar estado</button></div>';
    document.body.append(dialog);
    dialog.querySelector('.review-close').onclick = () => dialog.close();
  }
  const summary = dialog.querySelector('.review-summary'), message = dialog.querySelector('.review-message'), attempts = dialog.querySelector('.review-attempts'), form = dialog.querySelector('.review-recovery'), refresh = dialog.querySelector('.review-refresh');
  const version = String(Number(dialog.dataset.reviewVersion || 0) + 1); dialog.dataset.reviewVersion = version;
  summary.innerHTML = `<p><b>${esc(payment.description)}</b> · ${esc(money(payment.amount))}</p><p>Estado: <b>${esc(payment.status)}</b></p><p>Referencia: ${esc(payment.external_reference)}</p>`;
  const uncertain = payment.provider_preference_id?.startsWith('creating:') && !payment.checkout_url;
  form.hidden = !uncertain; form.reset(); message.textContent = uncertain ? 'La creación del enlace quedó sin confirmar. La reserva se conserva hasta verificar una preferencia existente.' : 'Los resultados incompatibles deben revisarse en Mercado Pago. No cambies el importe para resolver una discrepancia.';
  attempts.textContent = 'Consultando intentos…'; refresh.disabled = false;
  refresh.onclick = async () => {
    refresh.disabled = true;
    try {
      const result = await api('/api/payments/' + id + '/refresh', { method:'POST' });
      message.textContent = result.message;
      await loadRecords('payments');
      const updated = records.find(record => record.id === id);
      if (updated) summary.innerHTML = `<p><b>${esc(updated.description)}</b> · ${esc(money(updated.amount))}</p><p>Estado: <b>${esc(updated.status)}</b></p><p>Referencia: ${esc(updated.external_reference)}</p>`;
    } catch (error) { message.textContent = error.message; }
    finally { refresh.disabled = false; }
  };
  form.onsubmit = async event => {
    event.preventDefault(); const button = form.querySelector('button'); button.disabled = true;
    try {
      const preferenceId = new FormData(form).get('preferenceId').trim();
      const result = await api('/api/payments/' + id + '/recover', { method:'POST', body:JSON.stringify({ preferenceId }) });
      message.textContent = result.message; form.hidden = true; await loadRecords('payments');
    } catch (error) { message.textContent = error.message; }
    finally { button.disabled = false; }
  };
  dialog.showModal();
  try {
    const review = await api('/api/payments/' + id + '/review');
    if (!dialog.open || dialog.dataset.reviewVersion !== version) return;
    const labels = { approved:'Aprobado', refunded:'Reembolsado', charged_back:'Contracargo', pending:'Pendiente', in_process:'En proceso', authorized:'Autorizado', rejected:'Rechazado', cancelled:'Cancelado' };
    attempts.innerHTML = review.attempts.length ? '<div class="review-attempt-list">' + review.attempts.map(attempt => `<article><b>Intento ${esc(attempt.id)}</b><span>${esc(labels[attempt.status] || attempt.status)} · ${esc(attempt.currency === 'CLP' ? money(attempt.amount) : attempt.currency + ' ' + attempt.amount)}</span><span>Reembolsado: ${esc(attempt.currency === 'CLP' ? money(attempt.refunded) : attempt.refunded)}</span><small>Referencia: ${esc(attempt.reference)}</small></article>`).join('') + '</div>' : '<p>Mercado Pago no encontró intentos para esta referencia.</p>';
    if (review.incomplete) attempts.insertAdjacentHTML('beforeend','<p>Hay más resultados. Revisa el historial completo en Mercado Pago.</p>');
  } catch (error) { if (dialog.dataset.reviewVersion === version) attempts.textContent = error.message; }
}
