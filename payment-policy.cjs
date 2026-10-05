const states = { approved: 'Pagado', pending: 'Pendiente', in_process: 'Pendiente', authorized: 'Pendiente', rejected: 'Rechazado', cancelled: 'Cancelado', refunded: 'Reembolsado', charged_back: 'Reembolsado' };
function matchesPayment(local, detail) {
  return local.provider === 'Mercado Pago' && !!local.external_reference &&
    String(detail.external_reference || '') === String(local.external_reference) &&
    detail.currency_id === 'CLP' && Number.isSafeInteger(Number(detail.transaction_amount)) &&
    Number(detail.transaction_amount) === Number(local.amount) && /^\d+$/.test(String(detail.id));
}
function paymentState(detail) {
  if (Number(detail.transaction_amount_refunded) > 0 && detail.status === 'approved') return 'Revisión requerida';
  return states[detail.status];
}
function reconcile(local, details, truncated = false) {
  const matches = details.filter(detail => matchesPayment(local, detail) && paymentState(detail));
  if (!matches.length) return null;
  if (local.provider_payment_id && ['Pagado','Reembolsado','Revisión requerida'].includes(local.status) && matches.every(detail => String(detail.id) !== String(local.provider_payment_id) && !['Pagado','Reembolsado','Revisión requerida'].includes(paymentState(detail)))) return null;
  const financial = matches.filter(detail => ['Pagado', 'Reembolsado', 'Revisión requerida'].includes(paymentState(detail)));
  const foreignSettlement = financial.some(detail => local.provider_payment_id && String(detail.id) !== String(local.provider_payment_id)) && ['Pagado', 'Reembolsado', 'Revisión requerida'].includes(local.status);
  if (truncated || new Set(financial.map(detail => String(detail.id))).size > 1 || foreignSettlement) return { status: 'Revisión requerida', id: local.provider_payment_id || '', paidAt: '' };
  const tracked = matches.find(detail => String(detail.id) === String(local.provider_payment_id));
  const detail = tracked || financial[0] || matches[0];
  const status = paymentState(detail);
  if (['Reembolsado','Revisión requerida'].includes(local.status) && status === 'Pagado') return { status:'Revisión requerida', id:local.provider_payment_id || String(detail.id), paidAt:'' };
  const date = typeof detail.date_approved === 'string' && Number.isFinite(Date.parse(detail.date_approved)) ? new Date(detail.date_approved).toISOString().slice(0,10) : '';
  // An approved payment without its provider approval date needs review, never today's date.
  return { status: status === 'Pagado' && !date ? 'Revisión requerida' : status, id: String(detail.id), paidAt: status === 'Pagado' ? date : '' };
}
module.exports = { matchesPayment, reconcile };
