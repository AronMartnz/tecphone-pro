// Agenda semanal unificada para ServiTec Pro.
let calendarAnchorDate = localTodayKey();
let calendarFilter = 'all';

function startOfIsoWeek(isoDate) {
  const d = new Date(`${isoDate}T12:00:00`);
  const day = d.getDay(); // 0=Dom .. 6=Sab
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return d;
}

function addDaysIso(baseDate, offset) {
  const d = new Date(baseDate.getTime());
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function calendarKindMeta(kind) {
  return ({
    job: { label: 'Orden', cls: 'cal-job' },
    maintenance: { label: 'Mantenimiento', cls: 'cal-maint' },
    payment: { label: 'Pago', cls: 'cal-pay' },
    quote: { label: 'Cotización', cls: 'cal-quote' },
  })[kind] || { label: 'Evento', cls: 'cal-job' };
}

async function renderCalendar() {
  const weekStart = startOfIsoWeek(calendarAnchorDate);
  const days = Array.from({ length: 7 }, (_, idx) => {
    const d = new Date(weekStart.getTime());
    d.setDate(d.getDate() + idx);
    const iso = addDaysIso(weekStart, idx);
    const weekday = d.toLocaleDateString('es-CL', { weekday: 'short' }).replace('.', '');
    const dayLabel = d.toLocaleDateString('es-CL', { day: 'numeric', month: 'short' });
    return { iso, weekday, dayLabel };
  });
  const from = days[0].iso;
  const to = days[6].iso;
  const today = localTodayKey();

  $('#pageContent').innerHTML = `
    <div class="welcome-row">
      <div>
        <div class="eyebrow">Planificación semanal</div>
        <h1>Agenda</h1>
        <p class="subtitle">Entregas de órdenes, vencimientos de mantenimientos, cotizaciones y cobros de la semana.</p>
      </div>
      <div class="welcome-actions">
        <button class="button secondary" id="calNewQuoteBtn" type="button">＋ Cotización</button>
        <button class="button primary" id="calNewJobBtn" type="button">＋ Nueva orden</button>
      </div>
    </div>
    <section class="panel cal-toolbar-panel">
      <div class="cal-nav-group">
        <button class="button secondary button-sm" id="calPrevWeek" type="button">‹ Anterior</button>
        <button class="button secondary button-sm" id="calTodayWeek" type="button">Hoy</button>
        <button class="button secondary button-sm" id="calNextWeek" type="button">Siguiente ›</button>
        <strong class="cal-range-title">${esc(days[0].dayLabel)} — ${esc(days[6].dayLabel)}</strong>
      </div>
      <div class="filter-tabs" id="calFilterTabs" role="tablist">
        <button type="button" class="filter-tab ${calendarFilter === 'all' ? 'active' : ''}" data-cal-filter="all">Todo</button>
        <button type="button" class="filter-tab ${calendarFilter === 'job' ? 'active' : ''}" data-cal-filter="job">Órdenes</button>
        <button type="button" class="filter-tab ${calendarFilter === 'maintenance' ? 'active' : ''}" data-cal-filter="maintenance">Mantenimientos</button>
        <button type="button" class="filter-tab ${calendarFilter === 'quote' ? 'active' : ''}" data-cal-filter="quote">Cotizaciones</button>
        <button type="button" class="filter-tab ${calendarFilter === 'payment' ? 'active' : ''}" data-cal-filter="payment">Pagos</button>
      </div>
    </section>
    <div id="calendarGrid" class="cal-week-grid">
      <div class="detail-loading">Cargando agenda semanal…</div>
    </div>`;

  $('#calNewJobBtn').onclick = () => openForm('jobs');
  $('#calNewQuoteBtn').onclick = () => openForm('quotes');
  $('#calPrevWeek').onclick = () => { calendarAnchorDate = addDaysIso(weekStart, -7); renderCalendar(); };
  $('#calNextWeek').onclick = () => { calendarAnchorDate = addDaysIso(weekStart, 7); renderCalendar(); };
  $('#calTodayWeek').onclick = () => { calendarAnchorDate = localTodayKey(); renderCalendar(); };

  try {
    const res = await api(`/api/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    const allEvents = res.events || [];

    const drawGrid = () => {
      const visibleEvents = calendarFilter === 'all' ? allEvents : allEvents.filter(e => e.kind === calendarFilter);
      $('#calendarGrid').innerHTML = days.map(day => {
        const list = visibleEvents.filter(e => e.date === day.iso);
        const isToday = day.iso === today;
        return `
          <article class="panel cal-day-col ${isToday ? 'is-today' : ''}">
            <header class="cal-day-head">
              <div><span class="cal-weekday">${esc(day.weekday)}</span><strong>${esc(day.dayLabel)}</strong></div>
              ${isToday ? '<span class="pill progress">Hoy</span>' : `<span class="cal-count">${list.length}</span>`}
            </header>
            <div class="cal-day-events">
              ${list.length
                ? list.map(ev => {
                  const meta = calendarKindMeta(ev.kind);
                  return `
                    <button type="button" class="cal-event ${meta.cls}" data-ev-kind="${esc(ev.kind)}" data-ev-id="${ev.id}">
                      <div class="cal-event-top"><span>${esc(meta.label)}</span><span class="cal-event-status">${esc(ev.status || '')}</span></div>
                      <b>${esc(ev.title)}</b>
                      <small>${esc(ev.subtitle || '')}${ev.amount ? ` · ${money(ev.amount)}` : ''}</small>
                    </button>`;
                }).join('')
                : '<p class="cal-empty-day">Sin eventos</p>'}
            </div>
          </article>`;
      }).join('');

      $('#calendarGrid').querySelectorAll('.cal-event').forEach(btn => {
        btn.onclick = () => {
          const kind = btn.dataset.evKind;
          const id = Number(btn.dataset.evId);
          if (kind === 'job') openJobDetail(id);
          else if (kind === 'maintenance') { if (typeof maintContractId !== 'undefined') maintContractId = id; setPage('maintenance'); }
          else if (kind === 'quote') setPage('quotes');
          else if (kind === 'payment') setPage('payments');
        };
      });
    };

    $('#calFilterTabs').querySelectorAll('[data-cal-filter]').forEach(btn => {
      btn.onclick = () => {
        calendarFilter = btn.dataset.calFilter;
        $('#calFilterTabs').querySelectorAll('[data-cal-filter]').forEach(b => b.classList.toggle('active', b === btn));
        drawGrid();
      };
    });

    drawGrid();
  } catch (e) {
    $('#calendarGrid').innerHTML = `<div class="error-box"><b>No se pudo cargar la agenda</b><p>${esc(e.message)}</p></div>`;
  }
}
