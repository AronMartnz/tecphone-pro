// Extensión de la tabla de pagos para creación de links de Mercado Pago.
function addMercadoPagoButtons() {
  if (!document.querySelector('#crumb')?.textContent.includes('Pagos')) return;
  const table = document.querySelector('#tableBody');
  if (!table) return;
  table.querySelectorAll('tr').forEach(row => {
    if (row.querySelector('.mp-checkout, .payment-link')) return;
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
  const button = event.target.closest('.mp-checkout');
  if (!button) return;
  const label = button.textContent;
  button.disabled = true;
  button.textContent = '…';
  try {
    const result = await api(`/api/payments/${button.dataset.id}/checkout`, { method: 'POST' });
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
