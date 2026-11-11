// Shared write contract for Express/SQLite and Workers/D1.
const text = (max, required = false) => ({ kind: 'text', max, required });
const integer = max => ({ kind: 'integer', max: max ?? Number.MAX_SAFE_INTEGER });
const choice = (...values) => ({ kind: 'choice', values });
const reference = table => ({ kind: 'reference', table });
const schemas = {
  clients: { name: text(200, true), phone: text(40), email: { kind: 'email', max: 254 }, address: text(500), notes: text(5000) },
  jobs: { title: text(200, true), client_id: reference('clients'), type: choice('Técnico', 'Programación', 'Instalación', 'Mantención', 'Otro'), status: choice('Pendiente', 'En progreso', 'En espera', 'Completado', 'Cancelado'), priority: choice('Normal', 'Alta', 'Urgente'), description: text(5000), amount: integer(), due_date: { kind: 'date' } },
  projects: { name: text(200, true), client_id: reference('clients'), status: choice('Activo', 'En pausa', 'Completado'), progress: integer(100), budget: integer(), notes: text(5000) },
  inventory: { name: text(200, true), sku: text(100), quantity: integer(), min_quantity: integer(), unit_cost: integer() },
  payments: { job_id: reference('jobs'), client_id: reference('clients'), description: text(200, true), amount: { ...integer(), required: true }, method: choice('Transferencia', 'Efectivo', 'Tarjeta', 'Otro', 'Mercado Pago'), status: choice('Pendiente', 'Pagado', 'Rechazado', 'Cancelado', 'Reembolsado'), paid_at: { kind: 'date' } },
  expenses: { description: text(200, true), category: choice('Repuestos', 'Insumos', 'Herramientas', 'Transporte', 'Servicios', 'Arriendo', 'Otros'), amount: { ...integer(), required: true }, incurred_at: { kind: 'date' }, job_id: reference('jobs'), notes: text(2000) },
};

function validDate(value) {
  if (value === '') return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function chileMonthKey(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit' }).formatToParts(value);
  return `${parts.find(part => part.type === 'year').value}-${parts.find(part => part.type === 'month').value}`;
}
function validateWrite(table, body, previous = null) {
  const schema = schemas[table];
  if (!schema || !body || typeof body !== 'object' || Array.isArray(body)) return { error: 'El cuerpo debe ser un objeto JSON.' };
  const output = {};
  for (const field of Object.keys(body)) {
    if (!Object.hasOwn(schema, field)) return { error: `El campo ${field} no está permitido.` };
    const rule = schema[field];
    let value = body[field];
    if (['text', 'email', 'choice'].includes(rule.kind)) {
      if (typeof value !== 'string') return { error: `El campo ${field} debe ser texto.` };
      if (field !== 'notes' && field !== 'description') value = value.trim();
      if (value.length > (rule.max ?? 50)) return { error: `El campo ${field} supera la longitud permitida.` };
      if (rule.required && !value.trim()) return { error: `El campo ${field} es obligatorio.` };
      if (rule.kind === 'email' && value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return { error: 'El correo electrónico no es válido.' };
      // Preserve a legacy enum already in this record; never introduce an unknown value.
      if (rule.kind === 'choice' && !rule.values.includes(value) && value !== previous?.[field]) return { error: `El valor del campo ${field} no es válido.` };
    } else if (rule.kind === 'integer') {
      if (!Number.isSafeInteger(value) || value < 0 || value > rule.max) return { error: `El campo ${field} debe ser un número entero entre 0 y ${rule.max}.` };
    } else if (rule.kind === 'reference') {
      if (value !== null && (!Number.isSafeInteger(value) || value < 1)) return { error: `La asociación ${field} no es válida.` };
    } else if (rule.kind === 'date' && !validDate(value)) return { error: `La fecha ${field} no es válida.` };
    output[field] = value;
  }
  if (!previous) for (const [field, rule] of Object.entries(schema)) {
    if (rule.required && !Object.hasOwn(output, field)) return { error: `El campo ${field} es obligatorio.` };
  }
  if (!Object.keys(output).length) return { error: 'No hay datos para guardar.' };
  if (table === 'payments' && previous?.provider === 'Mercado Pago') {
    if (Object.hasOwn(output, 'amount') && output.amount !== previous.amount) return { error: 'El importe está fijado por el enlace de Mercado Pago. Crea otro pago para cobrar un importe diferente.', status: 409 };
    delete output.amount;
    for (const field of ['status', 'method', 'paid_at']) {
      if (Object.hasOwn(output, field) && output[field] !== previous[field]) return { error: 'El estado, método y fecha de este pago se consultan en Mercado Pago.', status: 409 };
      // Equal values are omitted too, so a concurrent provider update cannot be reset.
      delete output[field];
    }
  }
  return { data: output, references: Object.entries(output).filter(([field, value]) => schema[field].kind === 'reference' && value !== null).map(([field, id]) => ({ field, table: schema[field].table, id })) };
}
module.exports = { validateWrite, chileMonthKey };
