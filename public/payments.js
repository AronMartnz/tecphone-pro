// Extensión de la tabla de pagos para links y consulta de estado de Mercado Pago.
function addMercadoPagoButtons() {
  if (!document.querySelector('#crumb')?.textContent.includes('Pagos')) return;
  const table = document.querySelector('#tableBody');
  if (!table) return;
  table.querySelectorAll('tr').forEach(row => {
    const id = row.querySelector('.edit-record')?.dataset.id;
        const payment = records.find(record => record.id === Number(id));
        if (payment?.status === 'Pagado' && payment.client_phone) {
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
        if (row.querySelector('.mp-checkout, .payment-link, .mp-refresh, .wa-thanks')) return;
    const id = row.querySelector('.edit-record')?.dataset.id;
    if (!id || !row.cells[0]?.textContent.trim()) return;
    const payment = records.find(record => record.id === Number(id));
    if (payment?.checkout_url) {
      const link = document.createElement('a');
      link.href = payment.checkout_url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.className = 'payment-link';
      link.textContent = 'Abrir pago';
      row.querySelector('.row-actions')?.prepend(link);
      if (payment.status !== 'Pagado' && payment.status !== 'Reembolsado') {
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
    link.className = 'payment-link';
    link.textContent = 'Abrir pago';
    button.replaceWith(link);
    notify('Link creado. Puedes abrirlo o copiarlo desde la dirección del navegador.');
  } catch (error) {
    button.disabled = false;
    button.textContent = label;
    notify(error.message);
  }
});
