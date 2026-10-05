const { reconcile } = require('./payment-policy.cjs');
function fail(message, status = 409) { const error = new Error(message); error.status = status; throw error; }
async function reviewPayment(local, token) {
  if (!token) fail('Falta configurar Mercado Pago.', 503);
  if (local.provider !== 'Mercado Pago' || !local.external_reference) fail('Este pago no tiene una referencia de Mercado Pago.');
  const params = new URLSearchParams({ external_reference:local.external_reference, sort:'date_created', criteria:'desc', limit:'20' });
  const response = await fetch('https://api.mercadopago.com/v1/payments/search?' + params, { headers:{ Authorization:'Bearer ' + token } });
  if (!response.ok) fail('No se pudo consultar Mercado Pago. El pago permanece sin cambios.', 502);
  const body = await response.json();
  if (!Array.isArray(body.results)) fail('Mercado Pago devolvió una respuesta incompleta.', 502);
  const total = Number(body.paging?.total);
  const incomplete = !Number.isSafeInteger(total) || total !== body.results.length;
  return {
    decision:reconcile(local, body.results, incomplete), incomplete,
    attempts:body.results.map(detail => ({ id:String(detail.id), status:String(detail.status), currency:String(detail.currency_id), amount:detail.transaction_amount, refunded:detail.transaction_amount_refunded || 0, approvedAt:detail.date_approved || '', reference:String(detail.external_reference || '') })),
  };
}
async function recoverPreference(local, token, preferenceId) {
  if (!token) fail('Falta configurar Mercado Pago.', 503);
  if (typeof preferenceId !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(preferenceId)) fail('Introduce un identificador de preferencia válido.', 400);
  if (local.provider !== 'Mercado Pago' || !local.provider_preference_id.startsWith('creating:') || local.checkout_url || !local.external_reference) fail('Este pago no tiene una creación de enlace pendiente.');
  const response = await fetch('https://api.mercadopago.com/checkout/preferences/' + encodeURIComponent(preferenceId), { headers:{ Authorization:'Bearer ' + token } });
  if (!response.ok) fail('No se pudo verificar esa preferencia en Mercado Pago. La reserva se conserva.', 502);
  const preference = await response.json();
  if (String(preference.id) !== preferenceId || preference.external_reference !== local.external_reference || !Array.isArray(preference.items) || !preference.items.length) fail('La preferencia no corresponde a este pago.');
  let amount = 0;
  for (const item of preference.items) {
    if (item.currency_id !== 'CLP' || !Number.isSafeInteger(item.quantity) || item.quantity < 1 || !Number.isSafeInteger(item.unit_price) || item.unit_price < 0) fail('La moneda o los importes de la preferencia no son válidos.');
    amount += item.quantity * item.unit_price;
  }
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount !== local.amount) fail('El importe de la preferencia no coincide con el pago.');
  let url;
  try { url = new URL(preference.init_point); } catch { fail('El enlace verificado no es válido.'); }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || !['www.mercadopago.cl','www.mercadopago.com','www.mercadopago.com.ar','www.mercadopago.com.br'].includes(url.hostname)) fail('El enlace no pertenece a Mercado Pago.');
  return { id:preferenceId, checkout_url:url.href };
}
module.exports = { reviewPayment, recoverPreference };
