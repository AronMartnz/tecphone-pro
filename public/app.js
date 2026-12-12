const $=s=>document.querySelector(s);const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));const money=n=>new Intl.NumberFormat('es-CL',{style:'currency',currency:'CLP',maximumFractionDigits:0}).format(Number(n)||0);const date=s=>s?new Date(`${s.slice(0,10)}T12:00:00`).toLocaleDateString('es-CL',{day:'numeric',month:'short',year:'numeric'}):'—';
const config={
  clients:{label:'Clientes',singular:'cliente',icon:'♙',desc:'Mantén a mano los datos de las personas y empresas que confían en tu trabajo.',cols:[['name','Nombre'],['phone','Teléfono'],['email','Correo'],['address','Dirección']],fields:[['name','Nombre completo','text',true],['phone','Teléfono','tel'],['email','Correo electrónico','email'],['address','Dirección','text'],['notes','Notas','textarea']]},
  jobs:{label:'Órdenes de trabajo',singular:'orden',icon:'◷',desc:'Organiza las solicitudes, prioridades, fechas y valores de tus trabajos.',filters:[['all','Todas'],['Pendiente','Pendientes'],['En progreso','En progreso'],['Completado','Completadas']],cols:[['title','Trabajo'],['client_name','Cliente'],['type','Tipo'],['status','Estado'],['priority','Prioridad'],['due_date','Fecha límite'],['amount','Valor']],fields:[['title','Nombre del trabajo','text',true],['client_id','Cliente','client'],['type','Tipo','select',['Técnico','Programación','Instalación','Mantención','Otro']],['status','Estado','select',['Pendiente','En progreso','En espera','Completado','Cancelado']],['priority','Prioridad','select',['Normal','Alta','Urgente']],['description','Descripción','textarea'],['amount','Valor estimado (CLP)','number'],['due_date','Fecha límite','date']]},
  quotes:{label:'Cotizaciones',singular:'cotización',icon:'◳',desc:'Prepara presupuestos formales para clientes y conviértelos en órdenes o proyectos en un clic.',filters:[['all','Todas'],['Borrador','Borrador'],['Enviada','Enviadas'],['Aprobada','Aprobadas'],['Convertida','Convertidas']],cols:[['title','Cotización'],['client_name','Cliente'],['type','Tipo'],['valid_until','Válida hasta'],['status','Estado'],['amount','Total']],fields:[['title','Título del presupuesto','text',true],['client_id','Cliente','client'],['type','Tipo','select',['Técnico','Programación','Instalación','Mantención','Otro']],['status','Estado','select',['Borrador','Enviada','Aprobada','Rechazada']],['amount','Total cotizado (CLP)','number',true],['valid_until','Válida hasta','date'],['description','Detalle / alcance','textarea'],['notes','Condiciones y garantía','textarea']]},
  projects:{label:'Proyectos',singular:'proyecto',icon:'◫',desc:'Sigue el avance y el presupuesto de tus proyectos de principio a fin.',cols:[['name','Proyecto'],['client_name','Cliente'],['status','Estado'],['progress','Avance'],['budget','Presupuesto']],fields:[['name','Nombre del proyecto','text',true],['client_id','Cliente','client'],['status','Estado','select',['Activo','En pausa','Completado']],['progress','Avance (%)','number'],['budget','Presupuesto (CLP)','number'],['notes','Notas','textarea']]},
  inventory:{label:'Inventario',singular:'artículo',icon:'▤',desc:'Controla tus repuestos, herramientas y niveles de existencias.',cols:[['name','Artículo'],['sku','Código SKU'],['quantity','Disponible'],['min_quantity','Mínimo'],['unit_cost','Costo unitario']],fields:[['name','Nombre del artículo','text',true],['sku','Código SKU','text'],['quantity','Cantidad disponible','number'],['min_quantity','Avisarme al llegar a','number'],['unit_cost','Costo unitario (CLP)','number']]},
  payments:{label:'Pagos',singular:'pago',icon:'＄',desc:'Registra los cobros de cada trabajo y lleva el control de pagos pendientes.',filters:[['all','Todos'],['Pendiente','Pendientes'],['Pagado','Pagados'],['Revisión requerida','Revisión']],cols:[['description','Concepto'],['client_name','Cliente'],['amount','Monto'],['method','Método'],['status','Estado'],['paid_at','Fecha de pago']],fields:[['description','Concepto del pago','text',true],['client_id','Cliente','client'],['job_id','Orden asociada','job'],['amount','Monto (CLP)','number',true],['method','Método de pago','select',['Transferencia','Efectivo','Tarjeta','Otro']],['status','Estado','select',['Pendiente','Pagado']],['paid_at','Fecha de pago','date']]},
  expenses:{label:'Gastos',singular:'gasto',icon:'↙',desc:'Registra compras de repuestos, insumos, servicios y costos fijos del taller.',filters:[['all','Todos'],['Repuestos','Repuestos'],['Servicios','Servicios'],['Herramientas','Herramientas'],['Arriendo','Arriendo'],['Traslado','Traslado'],['Otro','Otros']],cols:[['description','Concepto'],['category','Categoría'],['expense_date','Fecha'],['method','Método'],['amount','Monto']],fields:[['description','Descripción del gasto','text',true],['category','Categoría','select',['Repuestos','Arriendo','Servicios','Herramientas','Traslado','Marketing','Otro']],['amount','Monto (CLP)','number',true],['expense_date','Fecha del gasto','date',true],['method','Método de pago','select',['Transferencia','Efectivo','Tarjeta','Otro']],['notes','Notas','textarea']]}
};
const currentMonthKey=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`};
const localTodayKey=()=>{const d=new Date();return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10)};
const localDatePlusDays=days=>{const d=new Date();d.setDate(d.getDate()+days);return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10)};
let capabilities={income:true,backups:false,downloads:false,paymentRefresh:false,projectPayments:false};
let listRequest=0;let current='dashboard',query='',statusFilter='all',records=[],editing=null,formPage=null,installEvent=null,incomeMonth=currentMonthKey();
const themeSelect=$('#themeSelect'),themeMedia=window.matchMedia('(prefers-color-scheme: dark)');
function applyTheme(choice){const selected=['system','light','dark'].includes(choice)?choice:'system';const dark=selected==='dark'||(selected==='system'&&themeMedia.matches);document.documentElement.dataset.theme=dark?'dark':'light';document.documentElement.dataset.themeChoice=selected;document.querySelector('meta[name="theme-color"]')?.setAttribute('content',dark?'#0f1117':'#f4f6fa');if(themeSelect)themeSelect.value=selected;}
applyTheme(localStorage.getItem('servitec-theme')||'system');
themeSelect?.addEventListener('change',()=>{const choice=themeSelect.value;try{localStorage.setItem('servitec-theme',choice)}catch{}applyTheme(choice)});
themeMedia.addEventListener?.('change',()=>{if((localStorage.getItem('servitec-theme')||'system')==='system')applyTheme('system')});
$('#today').textContent=new Intl.DateTimeFormat('es-CL',{weekday:'short',day:'numeric',month:'short',year:'numeric'}).format(new Date());
async function api(url,options={}){const r=await fetch(url,{headers:{'Content-Type':'application/json',...options.headers},...options});if(!r.ok){if(r.status===401){try{localStorage.removeItem('servitec-auth-hint')}catch{}}const err=await r.json().catch(()=>({}));throw Error(err.error||'No se pudo completar la operación.')}return r.status===204?null:r.json()}

function csvCell(v){const s=String(v??'').replace(/\r?\n/g,' ');return /[",;\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s}
function downloadCsv(filename,headers,rows){
  const csv='\uFEFF'+[headers.map(csvCell).join(','),...rows.map(row=>row.map(csvCell).join(','))].join('\r\n');
  const blob=new Blob([csv],{type:'text/csv;charset=utf-8;'});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function whatsappLink(phone,text=''){
  const clean=String(phone||'').replace(/\D/g,'');
  if(!clean)return '';
  const num=clean.startsWith('56')?clean:'56'+clean.replace(/^0/,'');
  return 'https://wa.me/'+num+(text?'?text='+encodeURIComponent(text):'');
}
function dueDateStatus(dueDate,status){
  if(!dueDate||['Completado','Cancelado'].includes(status))return null;
  const due=dueDate.slice(0,10),today=localTodayKey(),soon=localDatePlusDays(3);
  if(due<today)return {kind:'overdue',label:'Vencida'};
  if(due===today)return {kind:'today',label:'Vence hoy'};
  if(due<=soon)return {kind:'soon',label:'Pronto'};
  return null;
}

async function renderDownloads(){
  $('#pageContent').innerHTML=`<div class="welcome-row"><div><div class="eyebrow">Aplicaciones de escritorio</div><h1>Descargas</h1><p class="subtitle">Instala ServiTec Pro en tu computador. Los paquetes están guardados de forma privada y disponibles desde tu sesión.</p></div></div><section class="metric-grid download-grid"><article class="metric-card"><div class="metric-top"><span>Windows</span><span class="metric-icon blue">⊞</span></div><strong>ServiTec Pro</strong><small class="muted">Paquete de instalación para Windows</small><a class="button primary download-button" href="/api/downloads/windows">Descargar para Windows</a></article><article class="metric-card"><div class="metric-top"><span>macOS</span><span class="metric-icon purple">⌘</span></div><strong>ServiTec Pro</strong><small class="muted">Paquete de instalación para macOS</small><a class="button primary download-button" href="/api/downloads/macos">Descargar para macOS</a></article><article class="metric-card"><div class="metric-top"><span>Linux</span><span class="metric-icon green">🐧</span></div><strong>ServiTec Pro</strong><small class="muted">Paquete de instalación para Linux</small><a class="button primary download-button" href="/api/downloads/linux">Descargar para Linux</a></article></section><section class="panel records-panel"><div style="padding-bottom:20px"><h2>Cómo instalar</h2><p class="subtitle">Descarga el paquete de tu sistema y descomprímelo. En Windows, ejecuta el instalador MSI o NSIS que viene dentro. Mantén tu sesión abierta en ServiTec Pro para acceder a las descargas.</p></div></section>`;
}
function closeSidebar(){$('#mobileMenu')?.classList.remove('on');$('.sidebar')?.classList.remove('show');$('#sidebarBackdrop')?.classList.remove('show');}
function openSidebar(){$('.sidebar')?.classList.add('show');$('#sidebarBackdrop')?.classList.add('show');}
const ACTIVE_PAGE_KEY='servitec-active-page';
const SPECIAL_PAGES=['dashboard','income','backups','downloads','maintenance','calendar'];
function isValidPage(page){return Boolean(page&&(config[page]||SPECIAL_PAGES.includes(page)))}
function setPage(page){
  if(!isValidPage(page))page='dashboard';
  if(['backups','downloads'].includes(page)&&!capabilities[page]){notify('Esta sección no está disponible en esta instalación.');page='dashboard'}
  current=page;query='';statusFilter='all';
  try{localStorage.setItem(ACTIVE_PAGE_KEY,page)}catch{}
  if(location.hash!=='#'+page){try{history.replaceState(null,'','#'+page)}catch{location.hash='#'+page}}
  $('#navigation').querySelectorAll('.nav-link').forEach(a=>a.classList.toggle('active',a.dataset.page===page));
  $('#mobileNavigation')?.querySelectorAll('[data-page]').forEach(a=>{const active=a.dataset.page===page;a.classList.toggle('active',active);if(active)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});
  $('#crumb').textContent=page==='dashboard'?'Resumen':page==='backups'?'Copias de seguridad':page==='income'?'Ingresos y rentabilidad':page==='downloads'?'Descargas':page==='maintenance'?'Mantenimientos mensuales':page==='calendar'?'Agenda semanal':config[page]?.label;
  closeSidebar();
  page==='dashboard'?renderDashboard():page==='backups'?renderBackups():page==='income'?renderIncome():page==='downloads'?renderDownloads():page==='maintenance'?renderMaintenance():page==='calendar'?renderCalendar():renderList(page);
}
function dashboardGreeting(){const hour=new Date().getHours(),name=$('#sidebarUsername')?.textContent||'';return (hour>=5&&hour<12?'Buenos días':hour>=12&&hour<19?'Buenas tardes':'Buenas noches')+(name?', '+name:'')}
setInterval(()=>{const greeting=document.getElementById('dashboardGreeting');if(greeting)greeting.textContent=dashboardGreeting()},60_000);
async function renderDashboard(){
  try{
    const d=await api('/api/dashboard');
    $('#jobsBadge').textContent=d.openJobs||'';
    $('#pageContent').innerHTML=`
      <div class="welcome-row">
        <div>
          <div class="eyebrow">Espacio de trabajo</div>
          <h1 id="dashboardGreeting">${esc(dashboardGreeting())}</h1>
          <p class="subtitle">Resumen operativo de órdenes, clientes, proyectos y cobros del taller.</p>
        </div>
        <button class="button primary" id="quickAdd" type="button"><span>＋</span> Nuevo trabajo</button>
      </div>
      <div class="metric-grid">
        <article class="metric-card">
          <div class="metric-top"><span>Trabajos abiertos</span><span class="metric-icon purple">◷</span></div>
          <strong>${d.openJobs}</strong>
          <small class="muted">Pendientes y en progreso</small>
        </article>
        <article class="metric-card">
          <div class="metric-top"><span>Clientes registrados</span><span class="metric-icon blue">♙</span></div>
          <strong>${d.clients}</strong>
          <small class="muted">En tu cartera de clientes</small>
        </article>
        <article class="metric-card">
          <div class="metric-top"><span>Proyectos activos</span><span class="metric-icon green">◫</span></div>
          <strong>${d.activeProjects}</strong>
          <small class="muted">En curso actualmente</small>
        </article>
        <article class="metric-card">
          <div class="metric-top"><span>Ganancia neta del mes</span><span class="metric-icon amber">＄</span></div>
          <strong class="money-metric">${money(d.netProfit ?? d.income)}</strong>
          <small class="muted">Ingresos ${money(d.income)} − Gastos ${money(d.expenses || 0)}</small>
          <button class="metric-link" data-go="income" type="button">Ver rentabilidad e ingresos →</button>
        </article>
      </div>
      <div class="dashboard-grid">
        <section class="panel recent-panel">
          <div class="panel-heading">
            <div><h2>Órdenes recientes</h2><p>Últimos trabajos ingresados</p></div>
            <button class="text-button" data-go="jobs" type="button">Ver todas →</button>
          </div>
          <div id="recentJobs">${d.recentJobs.length?d.recentJobs.map(j=>{const due=dueDateStatus(j.due_date,j.status);return `<div class="recent-row"><span class="job-dot ${j.status==='Completado'?'done':''}">${j.status==='Completado'?'✓':'◷'}</span><span class="recent-title"><b>${esc(j.title)}</b><small>${esc(j.client_name||'Sin cliente')}${j.type?` · ${esc(j.type)}`:''}${j.due_date?` · ${date(j.due_date)}`:''}${due?` · ${esc(due.label)}`:''}</small></span><span class="pill ${statusClass(j.status)}">${esc(j.status)}</span></div>`}).join(''):`<div class="empty-inline">Todavía no hay trabajos. Crea el primero para empezar.</div>`}</div>
          <button class="wide-link" data-go="jobs" type="button">Ver todas las órdenes →</button>
        </section>
        <section class="panel side-panel">
          <div class="panel-heading">
            <div><h2>Resumen del taller</h2><p>Indicadores que requieren atención</p></div>
          </div>
          <div class="attention-line">
            <span class="attention-icon orange">◉</span>
            <div><b>Pagos pendientes</b><small>Por cobrar a clientes</small></div>
            <strong>${money(d.pendingPayments)}</strong>
          </div>
          <div class="attention-line">
            <span class="attention-icon red">▤</span>
            <div><b>Inventario bajo</b><small>Artículos en o bajo el mínimo</small></div>
            <strong>${d.lowStock}</strong>
          </div>
          <div class="quick-links">
            <button data-go="calendar" type="button"><span>◰</span> Agenda semanal <i>→</i></button>
            <button data-go="quotes" type="button"><span>◳</span> Cotizaciones (${d.pendingQuotes || 0}) <i>→</i></button>
            <button data-go="expenses" type="button"><span>↙</span> Registrar gasto <i>→</i></button>
            <button data-go="payments" type="button"><span>＄</span> Registrar pago <i>→</i></button>
          </div>
        </section>
      </div>`;
    $('#quickAdd').onclick=()=>openForm('jobs');
    document.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>setPage(b.dataset.go));
  }catch(e){showError(e)}
}

function incomeMonthLabel(value){if(value==='all')return 'Todos los meses';const d=new Date(`${value}-15T12:00:00`);return d.toLocaleDateString('es-CL',{month:'long',year:'numeric'})}
function recentMonths(count=6){
  const list=[];const now=new Date();
  for(let i=count-1;i>=0;i--){
    const d=new Date(now.getFullYear(),now.getMonth()-i,1);
    const key=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
    const label=d.toLocaleDateString('es-CL',{month:'short'});
    list.push({key,label});
  }
  return list;
}
async function renderIncome(){
  const selected=incomeMonth;
  let loadedPayments=[];
  $('#pageContent').innerHTML=`
    <div class="welcome-row">
      <div><div class="eyebrow">Rentabilidad del taller</div><h1>Ingresos y gastos</h1><p class="subtitle">Balance mensual entre pagos recibidos y gastos registrados. Haz clic en un mes del gráfico para filtrarlo.</p></div>
      <div class="welcome-actions"><button class="button secondary" id="exportIncomeCsv" type="button">⇩ Exportar CSV</button><button class="button secondary" id="manageExpenses" type="button">Ver gastos →</button><button class="button secondary" id="managePayments" type="button">Ver pagos →</button></div>
    </div>
    <section class="panel income-filter-panel">
      <div><h2>Filtrar período</h2><p>Consulta un mes específico o revisa el historial completo.</p></div>
      <div class="income-filters">
        <label for="incomeMonth">Mes</label>
        <input id="incomeMonth" type="month" value="${selected==='all'?'':esc(selected)}">
        <button class="button secondary" id="allIncome" type="button">Ver todos los meses</button>
      </div>
    </section>
    <div id="incomeSummary" class="metric-grid">
      <article class="metric-card"><div class="metric-top"><span>Ingresos · ${esc(incomeMonthLabel(selected))}</span><span class="metric-icon green">↗</span></div><strong class="money-metric">Cargando…</strong><small class="muted">Pagos recibidos</small></article>
      <article class="metric-card"><div class="metric-top"><span>Gastos · ${esc(incomeMonthLabel(selected))}</span><span class="metric-icon amber">↙</span></div><strong class="money-metric">—</strong><small class="muted">Egresos del taller</small></article>
      <article class="metric-card"><div class="metric-top"><span>Ganancia neta</span><span class="metric-icon purple">＄</span></div><strong class="money-metric">—</strong><small class="muted">Ingresos menos gastos</small></article>
      <article class="metric-card"><div class="metric-top"><span>Pagos recibidos</span><span class="metric-icon blue">✓</span></div><strong>—</strong><small class="muted">En el período</small></article>
    </div>
    <section class="panel income-chart-panel">
      <div class="panel-heading"><div><h2>Tendencia últimos 6 meses</h2><p>Suma de pagos recibidos por mes</p></div></div>
      <div id="incomeChart" class="income-chart-bars"></div>
    </section>
    <section class="panel records-panel income-records-panel">
      <div class="list-toolbar"><div><h2>Registro de ingresos</h2><p id="incomeCount">Cargando pagos…</p></div></div>
      <div id="incomeList" class="income-record-list"></div>
    </section>`;
  $('#managePayments').onclick=()=>setPage('payments');
  $('#manageExpenses').onclick=()=>setPage('expenses');
  $('#incomeMonth').onchange=e=>{incomeMonth=e.target.value||'all';renderIncome()};
  $('#allIncome').onclick=()=>{incomeMonth='all';renderIncome()};
  $('#exportIncomeCsv').onclick=()=>{
    if(!loadedPayments.length){notify('No hay ingresos para exportar en este período.');return}
    downloadCsv(`ServiTec-ingresos-${selected}.csv`,['Fecha de pago','Concepto','Cliente','Orden','Método','Monto (CLP)'],loadedPayments.map(p=>[p.paid_at||'',p.description||'',p.client_name||'',p.job_title||'',p.method||'',Number(p.amount)||0]));
    notify('Archivo CSV descargado');
  };
  try{
    const [report,allReport]=await Promise.all([
      api(`/api/income?month=${encodeURIComponent(selected)}`),
      selected==='all'?Promise.resolve(null):api('/api/income?month=all').catch(()=>null)
    ]);
    loadedPayments=report.payments||[];
    const period=incomeMonthLabel(selected);
    const netVal=Number(report.netProfit ?? report.total) || 0;
    $('#incomeSummary').innerHTML=`
      <article class="metric-card"><div class="metric-top"><span>Ingresos · ${esc(period)}</span><span class="metric-icon green">↗</span></div><strong class="money-metric">${money(report.total)}</strong><small class="muted">${report.count} pagos recibidos</small></article>
      <article class="metric-card"><div class="metric-top"><span>Gastos · ${esc(period)}</span><span class="metric-icon amber">↙</span></div><strong class="money-metric">${money(report.expensesTotal || 0)}</strong><button class="metric-link" id="incomeGoExpenses" type="button">${report.expensesCount || 0} gastos registrados →</button></article>
      <article class="metric-card"><div class="metric-top"><span>Ganancia neta</span><span class="metric-icon purple">＄</span></div><strong class="money-metric ${netVal < 0 ? 'net-negative' : 'net-positive'}">${money(netVal)}</strong><small class="muted">Ingresos − Gastos del período</small></article>
      <article class="metric-card"><div class="metric-top"><span>Pagos recibidos</span><span class="metric-icon blue">✓</span></div><strong>${report.count}</strong><small class="muted">En el período seleccionado</small></article>`;
    $('#incomeGoExpenses')?.addEventListener('click',()=>setPage('expenses'));
    const sourcePayments=(allReport||report).payments||[];
    const months=recentMonths(6);
    const totals=new Map(months.map(m=>[m.key,0]));
    for(const p of sourcePayments){const k=(p.paid_at||'').slice(0,7);if(totals.has(k))totals.set(k,totals.get(k)+(Number(p.amount)||0))}
    const maxVal=Math.max(1,...totals.values());
    $('#incomeChart').innerHTML=months.map(m=>{
      const val=totals.get(m.key)||0;
      const pct=val?Math.max(10,Math.round((val/maxVal)*100)):6;
      return `<button type="button" class="chart-col ${selected===m.key?'active':''}" data-month="${m.key}" title="${esc(incomeMonthLabel(m.key))}: ${money(val)}"><span class="chart-val">${val?money(val):'$0'}</span><div class="chart-bar-wrap"><div class="chart-bar" style="height:${pct}%"></div></div><span class="chart-lbl">${esc(m.label)}</span></button>`;
    }).join('');
    $('#incomeChart').querySelectorAll('[data-month]').forEach(btn=>btn.addEventListener('click',()=>{incomeMonth=btn.dataset.month;renderIncome()}));
    $('#incomeCount').textContent=`${report.count} ${report.count===1?'pago recibido':'pagos recibidos'} · ${period}`;
    $('#incomeList').innerHTML=report.payments.length?report.payments.map(p=>`<article class="income-entry"><time class="income-entry-date">${p.paid_at?date(p.paid_at):'Sin fecha'}</time><div class="income-entry-info"><b>${esc(p.description)}</b><small>${esc(p.client_name||'Sin cliente')}${p.job_title?` · ${esc(p.job_title)}`:''}</small></div><span class="pill complete">Pagado</span><span class="income-entry-method">${renderPaymentMethod(p.method)}</span><strong class="tabular">${money(p.amount)}</strong></article>`).join(''):`<div class="empty-state"><div class="empty-icon">＄</div><b>No hay ingresos en este período</b><p>Cuando marques un pago como pagado, aparecerá aquí.</p><button class="button secondary" id="emptyManagePayments" type="button">Ir a pagos</button></div>`;
    $('#emptyManagePayments')?.addEventListener('click',()=>setPage('payments'));
  }catch(e){$('#incomeCount').textContent='No se pudo cargar el registro';$('#incomeList').innerHTML=`<div class="error-box"><b>No se pudieron cargar los ingresos</b><p>${esc(e.message)}</p><button class="button secondary" id="retryIncome" type="button">Intentar de nuevo</button></div>`;$('#retryIncome')?.addEventListener('click',renderIncome)}
}

async function renderBackups(){
  $('#pageContent').innerHTML=`<div class="welcome-row"><div><div class="eyebrow">Protección de datos</div><h1>Copias de seguridad</h1><p class="subtitle">Crea puntos de recuperación locales, descárgalos en JSON o restaura un estado anterior.</p></div><button class="button primary" id="createBackup" type="button"><span>＋</span> Crear copia ahora</button></div><section class="panel backup-intro"><div class="backup-safety-icon">✓</div><div><h2>Restauración con vuelta atrás</h2><p>Antes de restaurar cualquier respaldo, ServiTec Pro guarda automáticamente una copia de seguridad del estado actual para que puedas volver atrás sin perder datos.</p><small>Incluye clientes, órdenes de trabajo, proyectos, inventario y pagos. La cuenta de usuario permanece intacta.</small></div></section><section class="panel records-panel"><div class="list-toolbar"><div><h2>Puntos guardados</h2><p id="backupCount">Cargando copias…</p></div><div class="toolbar-controls"><label class="button secondary">Importar copia JSON<input type="file" id="importBackup" accept="application/json,.json" hidden></label></div></div><div id="backupList" class="backup-list"></div></section>`;
  $('#importBackup').onchange=async event=>{const file=event.target.files[0];if(!file)return;if(file.size>850000){notify('El archivo supera el límite admitido.');return}try{const text=await file.text();JSON.parse(text);const result=await api('/api/backups/import',{method:'POST',body:text});notify(result.message);await renderBackups()}catch(error){notify('No se pudo importar: '+error.message)}};
  $('#createBackup').onclick=async()=>{const button=$('#createBackup');button.disabled=true;button.innerHTML='Guardando…';try{await api('/api/backups',{method:'POST',body:'{}'});notify('Copia creada.');await renderBackups()}catch(e){notify(e.message);button.disabled=false;button.innerHTML='<span>＋</span> Crear copia ahora'}};
  try{
    const backups=await api('/api/backups');$('#backupCount').textContent=`${backups.length} ${backups.length===1?'punto guardado':'puntos guardados'}`;
    $('#backupList').innerHTML=backups.length?backups.map(b=>{const d=new Date(b.created_at);const counts=b.counts||{};const detail=[['clientes','clients'],['órdenes','jobs'],['proyectos','projects'],['artículos','inventory'],['pagos','payments']].map(([label,key])=>`${Number(counts[key])||0} ${label}`).join(' · ');const kindLabel=b.kind==='safety'?'Previo a restauración':b.kind==='automatic'?'Automática':b.kind==='imported'?'Importada':'Manual';return `<article class="backup-row"><div class="backup-row-icon">${b.kind==='safety'?'↶':b.kind==='automatic'?'⟳':'◷'}</div><div class="backup-row-main"><b>${esc(b.label)}</b><small>${Number.isNaN(d.getTime())?'Fecha desconocida':d.toLocaleString('es-CL',{dateStyle:'medium',timeStyle:'short'})} · ${detail}</small></div><span class="backup-kind ${b.kind==='safety'?'safety':b.kind==='automatic'?'automatic':''}">${kindLabel}</span><a class="button secondary" href="/api/backups/${b.id}/export" download>Exportar</a><button class="button secondary backup-restore" type="button" data-backup-id="${b.id}" data-backup-label="${esc(b.label)}">Restaurar</button></article>`}).join(''):`<div class="empty-state"><div class="empty-icon">⟲</div><b>Aún no hay copias guardadas</b><p>Crea tu primera copia de respaldo ahora o importa un archivo JSON previo.</p></div>`;
    $('#backupList').onclick=async event=>{const button=event.target.closest('[data-backup-id]');if(!button)return;const label=button.dataset.backupLabel;const ok=await confirmAction({title:`¿Restaurar “${label}”?`,message:'Antes de aplicar el respaldo guardaremos automáticamente una copia de seguridad del estado actual para poder volver atrás.',confirmLabel:'Restaurar copia',danger:false});if(!ok)return;button.disabled=true;button.textContent='Restaurando…';try{const result=await api(`/api/backups/${button.dataset.backupId}/restore`,{method:'POST',body:JSON.stringify({confirm:true})});notify(result.message);await renderBackups()}catch(e){notify(e.message);button.disabled=false;button.textContent='Restaurar'}};
  }catch(e){$('#backupCount').textContent='No se pudieron cargar los puntos';$('#backupList').innerHTML=`<div class="error-box"><b>No se pudieron cargar las copias</b><p>${esc(e.message)}</p><button class="button secondary" id="retryBackups" type="button">Intentar de nuevo</button></div>`;}
  $('#retryBackups')?.addEventListener('click',renderBackups);
}

function statusClass(s){return ({'Pendiente':'pending','En progreso':'progress','En espera':'waiting','Completado':'complete','Cancelado':'cancelled','Activo':'progress','En pausa':'waiting','Pagado':'complete','Revisión requerida':'review','Reembolsado':'cancelled','Rechazado':'cancelled','Borrador':'pending','Enviada':'progress','Aprobada':'complete','Rechazada':'cancelled','Convertida':'complete'})[s]||'pending'}
function currentFilteredRecords(){if(statusFilter==='all')return records;return records.filter(r=>(current==='expenses'?r.category:r.status)===statusFilter)}
async function renderList(page){
  const c=config[page];
  const filterHtml=c.filters?`<div class="filter-tabs" role="tablist" aria-label="Filtrar por estado">${c.filters.map(([val,lbl])=>`<button type="button" class="filter-tab ${statusFilter===val?'active':''}" data-status="${esc(val)}">${esc(lbl)}</button>`).join('')}</div>`:'';
  $('#pageContent').innerHTML=`
    <div class="welcome-row">
      <div><div class="eyebrow">Gestión del taller</div><h1>${c.label}</h1><p class="subtitle">${c.desc}</p></div>
      <div class="welcome-actions"><button class="button secondary" id="exportCsv" type="button">⇩ Exportar CSV</button><button class="button primary" id="addRecord" type="button"><span>＋</span> Nuevo ${c.singular}</button></div>
    </div>
    <section class="panel records-panel">
      <div class="list-toolbar">
        <div><h2>Todos los ${c.label.toLowerCase()}</h2><p id="resultCount">Cargando registros…</p></div>
        <div class="toolbar-controls">
          ${filterHtml}
          <label class="search-box"><span>⌕</span><input id="searchInput" type="search" placeholder="Buscar ${c.label.toLowerCase()}…" value="${esc(query)}"></label>
        </div>
      </div>
      <div class="table-wrap mobile-cards-table ${page==='payments'?'payments-table-wrap':''}">
        <table>
          <thead><tr>${c.cols.map(([k,lbl])=>`<th class="${['amount','budget','unit_cost','quantity','min_quantity'].includes(k)?'num-head':''}">${lbl}</th>`).join('')}<th class="actions-head">Acciones</th></tr></thead>
          <tbody id="tableBody"></tbody>
        </table>
      </div>
      <div id="emptyState" class="empty-state" hidden><div class="empty-icon">${c.icon}</div><b>No hay registros todavía</b><p>Agrega tu primer ${c.singular} y aparecerá aquí.</p><button class="button primary" id="emptyAdd" type="button">＋ Crear ${c.singular}</button></div>
    </section>`;
  $('#addRecord').onclick=()=>openForm(page);
  $('#emptyAdd').onclick=()=>openForm(page);
  $('#exportCsv').onclick=()=>{
    const list=currentFilteredRecords();
    if(!list.length){notify('No hay registros visibles para exportar.');return}
    downloadCsv(`ServiTec-${page}-${localTodayKey()}.csv`,c.cols.map(([,lbl])=>lbl),list.map(r=>c.cols.map(([k])=>r[k]??'')));
    notify('Archivo CSV descargado');
  };
  $('#searchInput').oninput=e=>{query=e.target.value;loadRecords(page)};
  document.querySelectorAll('.filter-tab').forEach(btn=>btn.addEventListener('click',()=>{
    statusFilter=btn.dataset.status;
    document.querySelectorAll('.filter-tab').forEach(b=>b.classList.toggle('active',b===btn));
    renderRows(page);
  }));
  await loadRecords(page);
}
function isNumericCol(key){return ['amount','budget','unit_cost','quantity','min_quantity'].includes(key)}
function renderPaymentMethod(method){
  const label=method||'—';
  if(method==='Tarjeta'){
    return `<span class="method-badge"><svg class="method-art" viewBox="0 0 44 28" aria-hidden="true"><rect x="0.5" y="0.5" width="43" height="27" rx="4.5" fill="#0f172a" stroke="#475569"/><path d="M1 4.5A3.5 3.5 0 0 1 4.5 1h35A3.5 3.5 0 0 1 43 4.5V12H1V4.5z" fill="#1e293b" fill-opacity="0.85"/><rect x="5" y="6.5" width="8.5" height="6" rx="1.2" fill="#eab308"/><path d="M7.5 6.5v6M10.8 6.5v6M5 9.5h8.5" stroke="#854d0e" stroke-width="0.7"/><path d="M16.5 8a3.5 3.5 0 0 1 0 3M18.8 6.7a5.5 5.5 0 0 1 0 5.6" fill="none" stroke="#94a3b8" stroke-width="1.1" stroke-linecap="round"/><rect x="5" y="18" width="14" height="2" rx="1" fill="#64748b"/><circle cx="32.5" cy="19.5" r="4" fill="#ef4444" fill-opacity="0.92"/><circle cx="36.5" cy="19.5" r="4" fill="#f59e0b" fill-opacity="0.92"/></svg><span class="method-label">${esc(label)}</span></span>`;
  }
  if(method==='Transferencia'){
    return `<span class="method-badge"><svg class="method-art" viewBox="0 0 44 28" aria-hidden="true"><rect x="0.5" y="0.5" width="43" height="27" rx="4.5" fill="#171b2e" stroke="#6366f1" stroke-opacity="0.7"/><path d="M1 4.5A3.5 3.5 0 0 1 4.5 1h35A3.5 3.5 0 0 1 43 4.5V12H1V4.5z" fill="#1e2542" fill-opacity="0.75"/><path d="M13 10.5L22 5.8l9 4.7H13z" fill="#818cf8"/><rect x="14.5" y="12" width="2" height="6.5" rx="0.6" fill="#c7d2fe"/><rect x="18.8" y="12" width="2" height="6.5" rx="0.6" fill="#c7d2fe"/><rect x="23.2" y="12" width="2" height="6.5" rx="0.6" fill="#c7d2fe"/><rect x="27.5" y="12" width="2" height="6.5" rx="0.6" fill="#c7d2fe"/><rect x="12" y="19.5" width="20" height="2" rx="0.8" fill="#6366f1"/><path d="M33 8.5h5.5m0 0l-1.8-1.8M38.5 8.5l-1.8 1.8" stroke="#34d399" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg><span class="method-label">${esc(label)}</span></span>`;
  }
  if(method==='Efectivo'){
    return `<span class="method-badge"><svg class="method-art" viewBox="0 0 44 28" aria-hidden="true"><rect x="0.5" y="0.5" width="43" height="27" rx="4" fill="#0d382a" stroke="#10b981" stroke-opacity="0.75"/><rect x="3.5" y="3.5" width="37" height="21" rx="2" fill="none" stroke="#34d399" stroke-opacity="0.5" stroke-dasharray="2 1.5"/><circle cx="22" cy="14" r="6.4" fill="#10b981" fill-opacity="0.24" stroke="#34d399" stroke-width="1"/><text x="22" y="17.3" text-anchor="middle" font-family="sans-serif" font-size="9.5" font-weight="800" fill="#6ee7b7">$</text><circle cx="8" cy="14" r="1.6" fill="#6ee7b7" fill-opacity="0.75"/><circle cx="36" cy="14" r="1.6" fill="#6ee7b7" fill-opacity="0.75"/></svg><span class="method-label">${esc(label)}</span></span>`;
  }
  if(method==='Mercado Pago'){
    return `<span class="method-badge"><svg class="method-art" viewBox="0 0 44 28" aria-hidden="true"><rect x="0.5" y="0.5" width="43" height="27" rx="4.5" fill="#008ad0" stroke="#38bdf8" stroke-opacity="0.8"/><path d="M1 4.5A3.5 3.5 0 0 1 4.5 1h35A3.5 3.5 0 0 1 43 4.5V11H1V4.5z" fill="#00a2ea" fill-opacity="0.65"/><ellipse cx="22" cy="14" rx="11.5" ry="7.2" fill="#ffffff" fill-opacity="0.96"/><path d="M16 14.2c1.6-1.8 3.6-2 6 0 2.4-2 4.4-1.8 6 0-1.7 1.8-4.2 2.4-6 1.1-1.8 1.3-4.3.7-6-1.1z" fill="#009ee3"/></svg><span class="method-label">${esc(label)}</span></span>`;
  }
  return `<span class="method-badge"><svg class="method-art" viewBox="0 0 44 28" aria-hidden="true"><rect x="0.5" y="0.5" width="43" height="27" rx="4.5" fill="#1f2430" stroke="#475569"/><rect x="7" y="8" width="30" height="12" rx="2" fill="none" stroke="#94a3b8" stroke-width="1.2"/><circle cx="31" cy="14" r="2" fill="#a78bfa"/></svg><span class="method-label">${esc(label)}</span></span>`;
}
function formatCell(key,v,r,page){
  if(key==='amount'||key==='budget'||key==='unit_cost')return `<span class="tabular">${money(v)}</span>`;
  if(key==='method')return renderPaymentMethod(v);
  if(key==='progress')return `<div class="progress-cell"><div class="progress-track"><i style="width:${Math.max(0,Math.min(100,Number(v)||0))}%"></i></div><span>${Number(v)||0}%</span></div>`;
  if(key==='quantity'){const low=Number(v)<=Number(r.min_quantity);return `<div class="stock-cell"><button type="button" class="stock-step" data-stock-id="${r.id}" data-delta="-1" title="Restar 1 unidad" aria-label="Restar 1 unidad" ${Number(v)<=0?'disabled':''}>−</button><span class="quantity ${low?'low':'nominal'}">${low?'⚠ ':''}${esc(v??0)}${low?' · Bajo':''}</span><button type="button" class="stock-step" data-stock-id="${r.id}" data-delta="1" title="Sumar 1 unidad" aria-label="Sumar 1 unidad">+</button></div>`}
  if(key==='min_quantity')return `<span class="tabular">${esc(v??0)}</span>`;
  if(key==='sku')return v?`<span class="mono">${esc(v)}</span>`:'—';
  if(key==='due_date'){const due=dueDateStatus(v,r.status);return due?`<span class="due-cell"><span class="tabular">${date(v)}</span><span class="due-tag ${due.kind}">${due.label}</span></span>`:`<span class="tabular">${date(v)}</span>`}
  if(key==='paid_at'||key==='expense_date'||key==='valid_until')return `<span class="tabular">${date(v)}</span>`;
  if(key==='status'||key==='priority')return `<span class="pill ${statusClass(v)}">${esc(v||'—')}</span>`;
  if(key==='category')return `<span class="pill pending">${esc(v||'—')}</span>`;
  if((page==='clients'&&key==='name')||(page==='jobs'&&key==='title'))return `<button type="button" class="cell-link detail-record" data-id="${r.id}" title="Ver ficha completa">${esc(v||'—')}</button>`;
  if(key==='title'||key==='name'||key==='description')return `<span class="cell-primary">${esc(v||'—')}</span>`;
  return esc(v||'—');
}
function rowExtraActions(page,r){
  const parts=[];
  if(page==='clients'||page==='jobs')parts.push(`<button type="button" class="small-action detail-record" data-id="${r.id}" title="Ver ficha completa">Ver</button>`);
  if(page==='jobs'||page==='payments'||page==='quotes')parts.push(`<button type="button" class="small-action doc-record" data-id="${r.id}" title="${page==='jobs'?'Orden o presupuesto PDF':page==='quotes'?'Presupuesto PDF':'Comprobante PDF'}" aria-label="Generar PDF">${page==='payments'?'⎙ PDF':'⎙'}</button>`);
  if(page==='quotes'&&r.status!=='Convertida'){
    parts.push(`<button type="button" class="small-action quote-convert" data-id="${r.id}" data-target="job" title="Convertir a orden de trabajo">→ Orden</button>`);
    parts.push(`<button type="button" class="small-action quote-convert" data-id="${r.id}" data-target="project" title="Convertir a proyecto">→ Proyecto</button>`);
  }
  return parts.join('');
}
function renderRows(page){
  const filtered=currentFilteredRecords();
  const tbody=$('#tableBody');
  tbody.innerHTML=filtered.map(r=>`<tr class="${page==='payments'?'payment-record-row':''}">${config[page].cols.map(([k,label])=>`<td class="${isNumericCol(k)?'num-cell':''}" data-label="${esc(label)}">${formatCell(k,r[k],r,page)}</td>`).join('')}<td class="row-actions" data-label="Acciones">${rowExtraActions(page,r)}<button type="button" class="small-action edit-record" data-id="${r.id}" title="Editar">✎</button><button type="button" class="small-action delete-record" data-id="${r.id}" title="Eliminar">×</button></td></tr>`).join('');
  $('#resultCount').textContent=`${filtered.length} ${filtered.length===1?'registro':'registros'}`;
  const empty=filtered.length===0;
  $('.table-wrap').hidden=empty;
  $('#emptyState').hidden=!empty;
}
async function adjustStock(id,delta,button){
  const item=records.find(r=>r.id===id);if(!item)return;
  const nextQty=Math.max(0,(Number(item.quantity)||0)+delta);
  if(button)button.disabled=true;
  try{
    const updated=await api(`/api/inventory/${id}`,{method:'PUT',body:JSON.stringify({quantity:nextQty})});
    records=records.map(r=>r.id===id?{...r,...updated}:r);
    renderRows('inventory');
    if(nextQty<=Number(updated.min_quantity))notify(`Stock bajo en ${updated.name}: quedan ${nextQty}.`);
  }catch(e){notify(e.message);renderRows('inventory')}
}
async function convertQuote(quoteId,target){
  const label=target==='project'?'proyecto':'orden de trabajo';
  const ok=await confirmAction({title:`¿Convertir cotización a ${label}?`,message:`Se creará un nuevo registro de ${label} con los datos y monto de esta cotización.`,confirmLabel:`Crear ${label}`,danger:false});
  if(!ok)return;
  try{
    await api(`/api/quotes/${quoteId}/convert`,{method:'POST',body:JSON.stringify({target})});
    notify(`Cotización convertida a ${label}.`);
    await loadRecords('quotes');
  }catch(e){notify(e.message)}
}
async function loadRecords(page){
  const request=++listRequest,search=query;
  try{
    const loaded=await api(`/api/${page}${search?`?q=${encodeURIComponent(search)}`:''}`);
    if(request!==listRequest||current!==page)return;
    records=loaded;
    renderRows(page);
    $('#tableBody').onclick=e=>{
      const stockBtn=e.target.closest('.stock-step');
      if(stockBtn){adjustStock(Number(stockBtn.dataset.stockId),Number(stockBtn.dataset.delta),stockBtn);return}
      const convertBtn=e.target.closest('.quote-convert');
      if(convertBtn){convertQuote(Number(convertBtn.dataset.id),convertBtn.dataset.target);return}
      const button=e.target.closest('button[data-id]');if(!button)return;
      const id=Number(button.dataset.id),rec=records.find(r=>r.id===id);
      if(button.classList.contains('detail-record')){page==='clients'?openClientDetail(id):openJobDetail(id)}
      else if(button.classList.contains('doc-record')){openDocumentModal(page==='jobs'?'job':page==='quotes'?'quote':'payment',rec,page==='jobs'?'order':'quote')}
      else if(button.classList.contains('edit-record'))openForm(page,rec);
      else if(button.classList.contains('delete-record'))removeRecord(page,id);
    };
  }catch(e){if(request===listRequest&&current===page)showError(e)}
}

async function openClientDetail(clientId){
  const dialog=$('#detailDialog');
  dialog.innerHTML=`<div class="modal-heading"><div><div class="eyebrow">Ficha de cliente</div><h2 id="detailTitle">Cargando…</h2></div><button type="button" class="icon-button detail-close" aria-label="Cerrar">✕</button></div><div class="detail-loading">Cargando historial del cliente…</div>`;
  dialog.querySelector('.detail-close').onclick=()=>dialog.close();
  dialog.showModal();
  try{
    const [clientsList,jobsList,projectsList,paymentsList]=await Promise.all([
      api('/api/clients'),api('/api/jobs'),api('/api/projects'),api('/api/payments')
    ]);
    const client=clientsList.find(c=>c.id===clientId);
    if(!client){dialog.close();notify('Cliente no encontrado.');return}
    const clientJobs=jobsList.filter(j=>j.client_id===clientId);
    const clientProjects=projectsList.filter(p=>p.client_id===clientId);
    const clientPayments=paymentsList.filter(p=>p.client_id===clientId);
    const paidSum=clientPayments.filter(p=>p.status==='Pagado').reduce((a,b)=>a+(Number(b.amount)||0),0);
    const pendingSum=clientPayments.filter(p=>p.status==='Pendiente').reduce((a,b)=>a+(Number(b.amount)||0),0);
    const waUrl=whatsappLink(client.phone,`Hola ${client.name}, te escribimos desde ServiTec Pro.`);

    dialog.innerHTML=`
      <div class="modal-heading">
        <div><div class="eyebrow">Ficha de cliente</div><h2 id="detailTitle">${esc(client.name)}</h2></div>
        <button type="button" class="icon-button detail-close" aria-label="Cerrar">✕</button>
      </div>
      <div class="detail-meta-bar">
        ${client.phone?`<span>📞 ${esc(client.phone)}</span>`:''}
        ${client.email?`<span>✉ ${esc(client.email)}</span>`:''}
        ${client.address?`<span>📍 ${esc(client.address)}</span>`:''}
        ${!client.phone&&!client.email&&!client.address?'<span>Sin datos de contacto registrados</span>':''}
      </div>
      ${client.notes?`<p class="detail-notes">${esc(client.notes)}</p>`:''}
      <div class="detail-stats">
        <div class="detail-stat"><span>Órdenes</span><strong>${clientJobs.length}</strong></div>
        <div class="detail-stat"><span>Pagado</span><strong class="tabular">${money(paidSum)}</strong></div>
        <div class="detail-stat"><span>Pendiente</span><strong class="tabular">${money(pendingSum)}</strong></div>
      </div>
      <div class="detail-actions-bar">
        ${waUrl?`<a class="button secondary button-sm" href="${esc(waUrl)}" target="_blank" rel="noopener noreferrer">WhatsApp ↗</a>`:''}
        ${client.phone?`<a class="button secondary button-sm" href="tel:${esc(client.phone.replace(/\s+/g,''))}">Llamar</a>`:''}
        ${client.email?`<a class="button secondary button-sm" href="mailto:${esc(client.email)}">Correo</a>`:''}
        <button type="button" class="button secondary button-sm" id="detailNewJob">＋ Nueva orden</button>
        <button type="button" class="button primary button-sm" id="detailEditClient">Editar ficha</button>
      </div>
      <div class="detail-section">
        <h3>Órdenes de trabajo (${clientJobs.length})</h3>
        ${clientJobs.length?`<div class="detail-list">${clientJobs.map(j=>`<button type="button" class="detail-item" data-open-job="${j.id}"><span><b>${esc(j.title)}</b><small>${esc(j.type||'Técnico')}${j.due_date?` · ${date(j.due_date)}`:''} · ${money(j.amount)}</small></span><span class="pill ${statusClass(j.status)}">${esc(j.status)}</span></button>`).join('')}</div>`:`<p class="detail-empty">Sin órdenes registradas para este cliente.</p>`}
      </div>
      ${clientProjects.length?`<div class="detail-section"><h3>Proyectos (${clientProjects.length})</h3><div class="detail-list">${clientProjects.map(p=>`<div class="detail-item static"><span><b>${esc(p.name)}</b><small>${Number(p.progress)||0}% completado · ${money(p.budget)}</small></span><span class="pill ${statusClass(p.status)}">${esc(p.status)}</span></div>`).join('')}</div></div>`:''}
      <div class="detail-section">
        <h3>Historial de pagos (${clientPayments.length})</h3>
        ${clientPayments.length?`<div class="detail-list">${clientPayments.map(p=>`<div class="detail-item static"><span><b>${esc(p.description)}</b><small>${esc(p.method||'—')}${p.paid_at?` · ${date(p.paid_at)}`:''} · <strong class="tabular">${money(p.amount)}</strong></small></span><span class="pill ${statusClass(p.status)}">${esc(p.status)}</span></div>`).join('')}</div>`:`<p class="detail-empty">Sin pagos registrados aún.</p>`}
      </div>`;

    dialog.querySelector('.detail-close').onclick=()=>dialog.close();
    dialog.querySelector('#detailEditClient').onclick=()=>{dialog.close();openForm('clients',client)};
    dialog.querySelector('#detailNewJob').onclick=async()=>{dialog.close();await openForm('jobs');const sel=$('#recordForm [name="client_id"]');if(sel)sel.value=String(client.id)};
    dialog.querySelectorAll('[data-open-job]').forEach(btn=>btn.onclick=()=>openJobDetail(Number(btn.dataset.openJob)));
  }catch(e){dialog.close();notify(e.message)}
}

const RECEPTION_CHECKLIST=['Enciende','Pantalla sin trizaduras','Carga batería','Botones y puertos','Audio y micrófono','WiFi / Señal'];
function parseChecklist(raw){try{const arr=JSON.parse(raw||'[]');return Array.isArray(arr)?arr:[]}catch{return []}}
function warrantyUntilDate(job){
  const days=Number(job.warranty_days);if(!days||days<1)return '';
  const base=(job.due_date||job.created_at||'').slice(0,10);if(!base)return '';
  const d=new Date(`${base}T12:00:00`);if(Number.isNaN(d.getTime()))return '';
  d.setDate(d.getDate()+days);
  return d.toISOString().slice(0,10);
}
function openJobIntakeModal(job){
  const dialog=$('#detailDialog');
  const checked=new Set(parseChecklist(job.checklist_json));
  dialog.innerHTML=`
    <div class="modal-heading">
      <div><div class="eyebrow">Orden #OS-${String(job.id).padStart(4,'0')}</div><h2 id="detailTitle">Ficha de equipo y garantía</h2></div>
      <button type="button" class="icon-button detail-close" aria-label="Cerrar">✕</button>
    </div>
    <form id="jobIntakeForm" class="form-fields">
      <label class="form-field">Equipo / Modelo<input name="device_model" value="${esc(job.device_model||'')}" placeholder="ej. iPhone 14 Pro / Lenovo T14"></label>
      <label class="form-field">N° Serie o IMEI<input name="device_serial" value="${esc(job.device_serial||'')}" placeholder="Serie / IMEI"></label>
      <label class="form-field">Accesorios recibidos<input name="accessories" value="${esc(job.accessories||'')}" placeholder="ej. Cargador, funda, cable"></label>
      <label class="form-field">Garantía (días)<input name="warranty_days" type="number" min="0" max="3650" value="${esc(job.warranty_days??30)}"></label>
      <div class="form-field full">
        <span>Checklist de recepción</span>
        <div class="intake-checks">${RECEPTION_CHECKLIST.map(item=>`<label class="intake-check"><input type="checkbox" name="checklist" value="${esc(item)}" ${checked.has(item)?'checked':''}><span>${esc(item)}</span></label>`).join('')}</div>
      </div>
      <div class="modal-actions full">
        <button type="button" class="button secondary" id="backToJobDetail">Volver</button>
        <button type="submit" class="button primary">Guardar ficha <span>→</span></button>
      </div>
    </form>`;
  dialog.querySelector('.detail-close').onclick=()=>dialog.close();
  dialog.querySelector('#backToJobDetail').onclick=()=>openJobDetail(job.id);
  dialog.querySelector('#jobIntakeForm').onsubmit=async e=>{
    e.preventDefault();
    const fd=new FormData(e.currentTarget);
    const payload={
      device_model:String(fd.get('device_model')||''),
      device_serial:String(fd.get('device_serial')||''),
      accessories:String(fd.get('accessories')||''),
      warranty_days:Number(fd.get('warranty_days')||0),
      checklist:fd.getAll('checklist'),
    };
    try{
      await api(`/api/jobs/${job.id}/intake`,{method:'PUT',body:JSON.stringify(payload)});
      notify('Ficha de equipo y garantía guardada.');
      if(current==='jobs')await loadRecords('jobs');
      await openJobDetail(job.id);
    }catch(err){notify(err.message)}
  };
}

async function openJobDetail(jobId){
  const dialog=$('#detailDialog');
  dialog.innerHTML=`<div class="modal-heading"><div><div class="eyebrow">Detalle de orden</div><h2 id="detailTitle">Cargando…</h2></div><button type="button" class="icon-button detail-close" aria-label="Cerrar">✕</button></div><div class="detail-loading">Cargando información de la orden…</div>`;
  dialog.querySelector('.detail-close').onclick=()=>dialog.close();
  dialog.showModal();
  try{
    const [jobsList,paymentsList,partsData,inventoryList]=await Promise.all([
      api('/api/jobs'),api('/api/payments'),api(`/api/jobs/${jobId}/parts`),api('/api/inventory')
    ]);
    const job=jobsList.find(j=>j.id===jobId);
    if(!job){dialog.close();notify('Orden no encontrada.');return}
    const relatedPayments=paymentsList.filter(p=>p.job_id===jobId);
    const parts=partsData.parts||[];
    const partsCost=Number(partsData.totalPartsCost)||0;
    const estMargin=(Number(job.amount)||0)-partsCost;
    const due=dueDateStatus(job.due_date,job.status);
    const statuses=['Pendiente','En progreso','En espera','Completado','Cancelado'];
    const checklist=parseChecklist(job.checklist_json);
    const warrantyEnd=warrantyUntilDate(job);
    const availInventory=inventoryList.filter(i=>Number(i.quantity)>0);

    dialog.innerHTML=`
      <div class="modal-heading">
        <div><div class="eyebrow">Orden #OS-${String(job.id).padStart(4,'0')} · ${esc(job.type||'Técnico')}</div><h2 id="detailTitle">${esc(job.title)}</h2></div>
        <button type="button" class="icon-button detail-close" aria-label="Cerrar">✕</button>
      </div>
      <div class="detail-meta-bar">
        ${job.client_name?`<button type="button" class="cell-link" id="detailOpenClient">♙ ${esc(job.client_name)}</button>`:'<span>Sin cliente asignado</span>'}
        <span>· Prioridad: <b>${esc(job.priority||'Normal')}</b></span>
        ${job.due_date?`<span>· Entrega: <b class="tabular">${date(job.due_date)}</b>${due?` <em class="due-tag ${due.kind}">${due.label}</em>`:''}</span>`:''}
        <span>· Valor: <b class="tabular">${money(job.amount)}</b></span>
      </div>
      ${job.description?`<p class="detail-notes">${esc(job.description)}</p>`:`<p class="detail-empty">Sin descripción adicional.</p>`}
      <div class="detail-section">
        <div class="detail-section-head">
          <h3>Equipo, checklist y garantía</h3>
          <button type="button" class="button secondary button-sm" id="detailEditIntake">✎ Ficha técnica</button>
        </div>
        <div class="intake-summary-box">
          <div><small>Equipo / Modelo</small><b>${esc(job.device_model||'Sin especificar')}</b></div>
          <div><small>Serie / IMEI</small><b class="mono">${esc(job.device_serial||'—')}</b></div>
          <div><small>Accesorios</small><b>${esc(job.accessories||'Ninguno registrado')}</b></div>
          <div><small>Garantía</small><b>${Number(job.warranty_days)||0} días${warrantyEnd?` (hasta ${date(warrantyEnd)})`:''}</b></div>
        </div>
        ${checklist.length?`<div class="intake-pills">${checklist.map(c=>`<span class="pill complete">✓ ${esc(c)}</span>`).join('')}</div>`:`<p class="detail-empty">Sin ítems de recepción marcados todavía.</p>`}
      </div>
      <div class="detail-section">
        <div class="detail-section-head">
          <h3>Repuestos utilizados (${parts.length})</h3>
          <span class="tabular parts-margin-badge">Costo: ${money(partsCost)} · Margen: <strong>${money(estMargin)}</strong></span>
        </div>
        <form id="jobAddPartForm" class="job-part-form">
          <select name="inventory_id" ${availInventory.length?'':'disabled'}>
            ${availInventory.length?availInventory.map(i=>`<option value="${i.id}">${esc(i.name)} (disp: ${i.quantity} · ${money(i.unit_cost)})</option>`).join(''):'<option value="">Sin stock disponible en inventario</option>'}
          </select>
          <input name="quantity" type="number" min="1" value="1" ${availInventory.length?'':'disabled'} aria-label="Cantidad">
          <button type="submit" class="button secondary button-sm" ${availInventory.length?'':'disabled'}>＋ Descontar</button>
        </form>
        ${parts.length?`<div class="detail-list">${parts.map(p=>`<div class="detail-item static"><span><b>${esc(p.part_name)}</b><small>${p.quantity} × ${money(p.unit_cost)} = <strong class="tabular">${money(p.quantity*p.unit_cost)}</strong></small></span><button type="button" class="small-action remove-job-part" data-part-id="${p.id}" title="Quitar y devolver stock">×</button></div>`).join('')}</div>`:`<p class="detail-empty">No se han descontado repuestos del inventario para esta orden.</p>`}
      </div>
      <div class="detail-section">
        <h3>Cambiar estado rápido</h3>
        <div class="status-switcher">${statuses.map(st=>`<button type="button" class="filter-tab ${job.status===st?'active':''}" data-quick-status="${esc(st)}">${esc(st)}</button>`).join('')}</div>
      </div>
      <div class="detail-actions-bar">
        <button type="button" class="button secondary button-sm" id="detailPrintJob">⎙ Orden / Presupuesto PDF</button>
        <button type="button" class="button secondary button-sm" id="detailEditJob">✎ Editar orden</button>
        <button type="button" class="button primary button-sm" id="detailCreatePayment">＄ Crear cobro asociado</button>
      </div>
      <div class="detail-section">
        <h3>Cobros asociados (${relatedPayments.length})</h3>
        ${relatedPayments.length?`<div class="detail-list">${relatedPayments.map(p=>`<div class="detail-item static"><span><b>${esc(p.description)}</b><small>${esc(p.method||'—')}${p.paid_at?` · ${date(p.paid_at)}`:''} · <strong class="tabular">${money(p.amount)}</strong></small></span><span class="pill ${statusClass(p.status)}">${esc(p.status)}</span></div>`).join('')}</div>`:`<p class="detail-empty">Aún no hay pagos asociados a esta orden.</p>`}
      </div>`;

    dialog.querySelector('.detail-close').onclick=()=>dialog.close();
    dialog.querySelector('#detailOpenClient')?.addEventListener('click',()=>openClientDetail(job.client_id));
    dialog.querySelector('#detailEditIntake').onclick=()=>openJobIntakeModal(job);
    dialog.querySelector('#detailEditJob').onclick=()=>{dialog.close();openForm('jobs',job)};
    dialog.querySelector('#detailPrintJob').onclick=()=>{dialog.close();openDocumentModal('job',{...job,_parts:parts},'order')};
    dialog.querySelector('#jobAddPartForm').onsubmit=async e=>{
      e.preventDefault();
      const fd=new FormData(e.currentTarget);
      try{
        await api(`/api/jobs/${job.id}/parts`,{method:'POST',body:JSON.stringify({inventory_id:Number(fd.get('inventory_id')),quantity:Number(fd.get('quantity')||1)})});
        notify('Repuesto asignado y descontado de inventario.');
        if(current==='jobs')await loadRecords('jobs');
        await openJobDetail(job.id);
      }catch(err){notify(err.message)}
    };
    dialog.querySelectorAll('.remove-job-part').forEach(btn=>btn.onclick=async()=>{
      try{
        await api(`/api/jobs/${job.id}/parts/${btn.dataset.partId}`,{method:'DELETE'});
        notify('Repuesto devuelto al inventario.');
        if(current==='jobs')await loadRecords('jobs');
        await openJobDetail(job.id);
      }catch(err){notify(err.message)}
    });
    dialog.querySelector('#detailCreatePayment').onclick=async()=>{
      dialog.close();
      await openForm('payments');
      const form=$('#recordForm');
      if(form.querySelector('[name="description"]'))form.querySelector('[name="description"]').value=job.title;
      if(form.querySelector('[name="client_id"]')&&job.client_id)form.querySelector('[name="client_id"]').value=String(job.client_id);
      if(form.querySelector('[name="job_id"]'))form.querySelector('[name="job_id"]').value=String(job.id);
      if(form.querySelector('[name="amount"]')&&job.amount)form.querySelector('[name="amount"]').value=String(job.amount);
    };
    dialog.querySelectorAll('[data-quick-status]').forEach(btn=>btn.onclick=async()=>{
      const nextStatus=btn.dataset.quickStatus;
      if(nextStatus===job.status)return;
      try{
        await api(`/api/jobs/${job.id}`,{method:'PUT',body:JSON.stringify({status:nextStatus})});
        notify(`Orden marcada como ${nextStatus}`);
        if(current==='jobs')await loadRecords('jobs');else if(current==='dashboard')await renderDashboard();
        await openJobDetail(job.id);
      }catch(e){notify(e.message)}
    });
  }catch(e){dialog.close();notify(e.message)}
}

function buildDocumentText(kind,rec,mode){
  if(kind==='payment'){
    return `*ServiTec Pro — Comprobante de Pago #CP-${String(rec.id).padStart(4,'0')}*\nConcepto: ${rec.description}\nCliente: ${rec.client_name||'Particular'}\n${rec.job_title?`Orden: ${rec.job_title}\n`:''}Método: ${rec.method||'—'}\nEstado: ${rec.status}\nFecha: ${rec.paid_at?date(rec.paid_at):'Pendiente'}\nTotal: ${money(rec.amount)}`;
  }
  if(kind==='quote'){
    return `*ServiTec Pro — Presupuesto #CT-${String(rec.id).padStart(4,'0')}*\nServicio: ${rec.title}\nCliente: ${rec.client_name||'Particular'}\nTipo: ${rec.type||'Técnico'}\n${rec.valid_until?`Válido hasta: ${date(rec.valid_until)}\n`:''}${rec.description?`Alcance: ${rec.description}\n`:''}Total cotizado: ${money(rec.amount)}`;
  }
  const title=mode==='quote'?'Presupuesto':'Orden de Servicio';
  const code=mode==='quote'?`PR-${String(rec.id).padStart(4,'0')}`:`OS-${String(rec.id).padStart(4,'0')}`;
  return `*ServiTec Pro — ${title} #${code}*\nTrabajo: ${rec.title}\nCliente: ${rec.client_name||'Particular'}\n${rec.device_model?`Equipo: ${rec.device_model}${rec.device_serial?` (${rec.device_serial})`:''}\n`:''}Tipo: ${rec.type||'Técnico'} · Estado: ${rec.status}\n${rec.due_date?`Fecha límite: ${date(rec.due_date)}\n`:''}${rec.warranty_days?`Garantía: ${rec.warranty_days} días\n`:''}${rec.description?`Detalle: ${rec.description}\n`:''}Valor estimado: ${money(rec.amount)}`;
}
function renderDocumentSheet(kind,rec,mode){
  const issued=new Intl.DateTimeFormat('es-CL',{day:'numeric',month:'long',year:'numeric'}).format(new Date());
  if(kind==='payment'){
    const code=`CP-${String(rec.id).padStart(4,'0')}`;
    return `
      <article id="printableDocument" class="doc-sheet">
        <header class="doc-header">
          <div class="doc-brand"><img src="/app-icon.png" alt="ServiTec Pro"><div><strong>ServiTec Pro</strong><span>Servicios técnicos y programación</span></div></div>
          <div class="doc-folio"><small>COMPROBANTE DE PAGO</small><strong>#${code}</strong><span>Emitido el ${esc(issued)}</span></div>
        </header>
        <div class="doc-parties">
          <div><small>Cliente</small><b>${esc(rec.client_name||'Cliente particular')}</b>${rec.client_phone?`<span>${esc(rec.client_phone)}</span>`:''}${rec.client_email?`<span>${esc(rec.client_email)}</span>`:''}${rec.client_address?`<span>${esc(rec.client_address)}</span>`:''}</div>
          <div><small>Datos del cobro</small><b>Estado: ${esc(rec.status)}</b><span>Método: ${esc(rec.method||'—')}</span><span>Fecha de pago: ${rec.paid_at?esc(date(rec.paid_at)):'Pendiente'}</span></div>
        </div>
        <table class="doc-table">
          <thead><tr><th>Concepto</th><th>Orden asociada</th><th class="num-head">Monto</th></tr></thead>
          <tbody><tr><td><b>${esc(rec.description)}</b></td><td>${esc(rec.job_title||'Cobro directo')}</td><td class="num-cell tabular">${money(rec.amount)}</td></tr></tbody>
        </table>
        <div class="doc-total"><span>Total del comprobante</span><strong class="tabular">${money(rec.amount)}</strong></div>
        <footer class="doc-footer"><span>Gracias por confiar en ServiTec Pro.</span><span>Documento emitido por el sistema de gestión.</span></footer>
      </article>`;
  }
  if(kind==='quote'){
    const code=`CT-${String(rec.id).padStart(4,'0')}`;
    return `
      <article id="printableDocument" class="doc-sheet">
        <header class="doc-header">
          <div class="doc-brand"><img src="/app-icon.png" alt="ServiTec Pro"><div><strong>ServiTec Pro</strong><span>Servicios técnicos y programación</span></div></div>
          <div class="doc-folio"><small>COTIZACIÓN / PRESUPUESTO</small><strong>#${code}</strong><span>Emitido el ${esc(issued)}</span></div>
        </header>
        <div class="doc-parties">
          <div><small>Cliente</small><b>${esc(rec.client_name||'Cliente particular')}</b>${rec.client_phone?`<span>${esc(rec.client_phone)}</span>`:''}${rec.client_email?`<span>${esc(rec.client_email)}</span>`:''}${rec.client_address?`<span>${esc(rec.client_address)}</span>`:''}</div>
          <div><small>Condiciones</small><b>Estado: ${esc(rec.status)}</b><span>Tipo: ${esc(rec.type||'Técnico')}</span><span>Válida hasta: ${rec.valid_until?esc(date(rec.valid_until)):'15 días corridos'}</span></div>
        </div>
        <table class="doc-table">
          <thead><tr><th>Servicio cotizado</th><th>Alcance técnico</th><th class="num-head">Total</th></tr></thead>
          <tbody><tr><td><b>${esc(rec.title)}</b></td><td>${esc(rec.description||'Cotización de servicio profesional.')}</td><td class="num-cell tabular">${money(rec.amount)}</td></tr></tbody>
        </table>
        <div class="doc-total"><span>Total cotizado</span><strong class="tabular">${money(rec.amount)}</strong></div>
        <footer class="doc-footer"><span>${esc(rec.notes||'Presupuesto no tributario sujeto a aprobación del cliente.')}</span><span>ServiTec Pro</span></footer>
      </article>`;
  }
  const isQuote=mode==='quote';
  const heading=isQuote?'PRESUPUESTO DE SERVICIO':'ORDEN DE SERVICIO';
  const code=(isQuote?'PR-':'OS-')+String(rec.id).padStart(4,'0');
  const checks=parseChecklist(rec.checklist_json);
  const parts=rec._parts||[];
  return `
    <article id="printableDocument" class="doc-sheet">
      <header class="doc-header">
        <div class="doc-brand"><img src="/app-icon.png" alt="ServiTec Pro"><div><strong>ServiTec Pro</strong><span>Servicios técnicos y programación</span></div></div>
        <div class="doc-folio"><small>${heading}</small><strong>#${code}</strong><span>Emitido el ${esc(issued)}</span></div>
      </header>
      <div class="doc-parties">
        <div><small>Cliente</small><b>${esc(rec.client_name||'Cliente particular')}</b>${rec.client_phone?`<span>${esc(rec.client_phone)}</span>`:''}${rec.client_email?`<span>${esc(rec.client_email)}</span>`:''}${rec.client_address?`<span>${esc(rec.client_address)}</span>`:''}</div>
        <div><small>Detalles de recepción</small><b>Estado: ${esc(rec.status)}</b><span>Tipo: ${esc(rec.type||'Técnico')} · Prioridad: ${esc(rec.priority||'Normal')}</span><span>Fecha compromiso: ${rec.due_date?esc(date(rec.due_date)):'Por confirmar'}</span>${rec.device_model?`<span>Equipo: ${esc(rec.device_model)}${rec.device_serial?` · Serie: ${esc(rec.device_serial)}`:''}</span>`:''}${rec.accessories?`<span>Accesorios: ${esc(rec.accessories)}</span>`:''}</div>
      </div>
      <table class="doc-table">
        <thead><tr><th>Servicio solicitado</th><th>Detalle técnico</th><th class="num-head">${isQuote?'Valor cotizado':'Valor estimado'}</th></tr></thead>
        <tbody>
          <tr><td><b>${esc(rec.title)}</b></td><td>${esc(rec.description||'Diagnóstico y ejecución según requerimiento.')}</td><td class="num-cell tabular">${money(rec.amount)}</td></tr>
          ${parts.map(p=>`<tr><td>Repuesto: ${esc(p.part_name)}</td><td>${p.quantity} unidad(es)</td><td class="num-cell tabular">Incluido</td></tr>`).join('')}
        </tbody>
      </table>
      ${checks.length?`<div class="doc-metrics-note"><strong>Checklist de recepción:</strong> ${checks.map(esc).join(' · ')}</div>`:''}
      <div class="doc-total"><span>${isQuote?'Total presupuesto':'Total estimado'}</span><strong class="tabular">${money(rec.amount)}</strong></div>
      <footer class="doc-footer"><span>${Number(rec.warranty_days)>0?`Garantía de servicio: ${Number(rec.warranty_days)} días desde la entrega.`:'Documento de respaldo para cliente.'}</span><span>${isQuote?'Presupuesto sujeto a revisión final al recibir el equipo.':'Orden emitida por ServiTec Pro.'}</span></footer>
    </article>`;
}
function openDocumentModal(kind,rec,initialMode='order'){
  if(!rec)return;
  let mode=initialMode;
  const dialog=$('#documentDialog');
  const render=()=>{
    const switcher=kind==='job'?`<div class="filter-tabs"><button type="button" class="filter-tab ${mode==='order'?'active':''}" data-doc-mode="order">Orden de servicio</button><button type="button" class="filter-tab ${mode==='quote'?'active':''}" data-doc-mode="quote">Presupuesto</button></div>`:`<h2 id="docTitle" class="doc-bar-title">${kind==='quote'?'Presupuesto / Cotización':'Comprobante de pago'}</h2>`;
    dialog.innerHTML=`
      <div class="doc-toolbar">
        ${switcher}
        <div class="doc-toolbar-actions">
          <button type="button" class="button secondary button-sm" id="copyDocBtn">Copiar resumen</button>
          <button type="button" class="button primary button-sm" id="printDocBtn">⎙ Imprimir / Guardar PDF</button>
          <button type="button" class="icon-button" id="closeDocDialog" aria-label="Cerrar">✕</button>
        </div>
      </div>
      <div class="doc-preview-wrap">${renderDocumentSheet(kind,rec,mode)}</div>`;
    dialog.querySelector('#closeDocDialog').onclick=()=>dialog.close();
    dialog.querySelectorAll('[data-doc-mode]').forEach(btn=>btn.onclick=()=>{mode=btn.dataset.docMode;render()});
    dialog.querySelector('#copyDocBtn').onclick=async()=>{
      try{await navigator.clipboard.writeText(buildDocumentText(kind,rec,mode));notify('Resumen copiado al portapapeles')}catch{notify('No se pudo copiar automáticamente.')}
    };
    dialog.querySelector('#printDocBtn').onclick=()=>{
      const mount=$('#printMount');
      if(mount)mount.innerHTML=dialog.querySelector('#printableDocument').outerHTML;
      window.print();
    };
  };
  render();
  dialog.showModal();
}

function selectOptions(values,value){const options=values.includes(value)||!value?values:[...values,value];return options.map(option=>`<option ${option===value?'selected':''}>${esc(option)}</option>`).join('')}
function providerFieldLocked(page,key,record){return page==='payments'&&record?.provider==='Mercado Pago'&&['status','method','paid_at'].includes(key)}
async function openForm(page,record=null){editing=record;formPage=page;const c=config[page],dialog=$('#formDialog');$('#formTitle').textContent=record?`Editar ${c.singular}`:`Nuevo ${c.singular}`;$('#formEyebrow').textContent=record?'Editar registro':'Nuevo registro';const clients=page!=='clients'&&page!=='expenses'?await api('/api/clients').catch(()=>[]):[],jobs=page==='payments'?await api('/api/jobs').catch(()=>[]):[];$('#formFields').innerHTML=c.fields.map(([key,label,type,extra])=>{const value=record?.[key]??(key==='status'?({jobs:'Pendiente',projects:'Activo',payments:'Pendiente',quotes:'Borrador'}[page]||''):key==='category'?'Repuestos':key==='expense_date'?new Date().toISOString().slice(0,10):(key==='type'?'Técnico':key==='priority'?'Normal':key==='method'?'Transferencia':''));if(type==='textarea')return `<label class="form-field full">${label}<textarea name="${key}" rows="3">${esc(value)}</textarea></label>`;if(type==='select'){const opts=selectOptions(extra,value);return `<label class="form-field">${label}<select name="${key}" ${providerFieldLocked(page,key,record)?'disabled':''}>${opts}</select></label>`}if(type==='client'||type==='job'){const opts=(type==='client'?clients:jobs).map(x=>`<option value="${x.id}" ${Number(value)===x.id?'selected':''}>${esc(type==='client'?x.name:x.title)}</option>`).join('');return `<label class="form-field">${label}<select name="${key}"><option value="">Sin asignar</option>${opts}</select></label>`}return `<label class="form-field">${label}<input name="${key}" type="${type}" value="${esc(value)}" ${extra===true?'required':''} ${type==='number'?'min="0" step="1"'+(key==='progress'?' max="100"':''):''} ${providerFieldLocked(page,key,record)?'disabled':''}></label>`}).join('');dialog.showModal();$('#formFields').querySelector('input,select,textarea')?.focus()}
function confirmAction({title,message,confirmLabel='Confirmar',danger=true}){return new Promise(resolve=>{const dialog=document.createElement('dialog');dialog.className='confirm-dialog';dialog.setAttribute('aria-labelledby','actionConfirmTitle');dialog.innerHTML=`<h2 id="actionConfirmTitle">${esc(title)}</h2><p>${esc(message)}</p><div class="confirm-actions"><button type="button" class="button secondary" data-cancel>Cancelar</button><button type="button" class="button ${danger?'danger':'primary'}" data-confirm>${esc(confirmLabel)}</button></div>`;document.body.append(dialog);dialog.addEventListener('close',()=>{const confirmed=dialog.returnValue==='confirm';dialog.remove();resolve(confirmed)},{once:true});dialog.querySelector('[data-cancel]').onclick=()=>dialog.close('cancel');dialog.querySelector('[data-confirm]').onclick=()=>dialog.close('confirm');dialog.showModal()})}
function confirmDelete(page){return confirmAction({title:`¿Eliminar ${config[page]?.singular||'registro'}?`,message:page==='payments'?'Se quitará de ServiTec Pro. Si ya fue pagado, esto no cancela ni devuelve el dinero en Mercado Pago.':'Se quitará este registro de ServiTec Pro.',confirmLabel:'Eliminar',danger:true})}
async function removeRecord(page,id){if(!await confirmDelete(page))return;try{await api(`/api/${page}/${id}`,{method:'DELETE'});notify('Registro eliminado');await loadRecords(page)}catch(e){notify(e.message)}}
$('#recordForm').onsubmit=async e=>{e.preventDefault();const form=new FormData(e.currentTarget),payload=Object.fromEntries(form.entries()),resource=formPage;if(!resource)return;if(resource==='payments'&&payload.status==='Pagado'&&!payload.paid_at){const today=new Date();payload.paid_at=new Date(today.getTime()-today.getTimezoneOffset()*60000).toISOString().slice(0,10)}for(const k of ['client_id','job_id'])if(payload[k]!==undefined)payload[k]=payload[k]===''?null:Number(payload[k]);for(const k of ['amount','budget','progress','quantity','min_quantity','unit_cost'])if(payload[k]!==undefined)payload[k]=payload[k]===''?0:Number(payload[k]);try{await api(`/api/${resource}${editing?`/${editing.id}`:''}`,{method:editing?'PUT':'POST',body:JSON.stringify(payload)});$('#formDialog').close();notify('Cambios guardados correctamente');current==='dashboard'?renderDashboard():loadRecords(current)}catch(err){notify(err.message)}};
function closeForm(){$('#formDialog').close()}$('#closeDialog').onclick=closeForm;$('#cancelForm').onclick=closeForm;$('#formDialog').onclick=e=>{if(e.target===$('#formDialog'))closeForm()};
$('#detailDialog')?.addEventListener('click',e=>{if(e.target===$('#detailDialog'))$('#detailDialog').close()});
$('#documentDialog')?.addEventListener('click',e=>{if(e.target===$('#documentDialog'))$('#documentDialog').close()});
function notify(msg){const el=$('#toast');el.textContent=msg;el.classList.add('show');setTimeout(()=>el.classList.remove('show'),2800)}function showError(e){$('#pageContent').innerHTML=`<div class="error-box"><b>No se pudo cargar esta sección</b><p>${esc(e.message)}. Comprueba que el servidor esté funcionando.</p><button class="button secondary" id="retrySection" type="button">Intentar de nuevo</button></div>`;$('#retrySection').onclick=()=>location.reload()}
$('#navigation').addEventListener('click',e=>{const link=e.target.closest('[data-page]');if(link){e.preventDefault();setPage(link.dataset.page)}});$('#mobileMenu').onclick=()=>{$('.sidebar').classList.contains('show')?closeSidebar():openSidebar()};$('#sidebarClose')?.addEventListener('click',closeSidebar);$('#sidebarBackdrop')?.addEventListener('click',closeSidebar);$('#mobileNavigation').addEventListener('click',e=>{const link=e.target.closest('[data-page]');if(link){e.preventDefault();setPage(link.dataset.page)}});window.addEventListener('hashchange',()=>{const page=location.hash.slice(1);if(isValidPage(page))setPage(page)});initializeApp();if('serviceWorker'in navigator)window.addEventListener('load',()=>navigator.serviceWorker.register('/sw.js?v=51').catch(()=>{}));function appIsInstalled(){return window.matchMedia('(display-mode: standalone)').matches||navigator.standalone===true}
function updateInstallButton(){const button=$('#installBtn');if(button)button.hidden=appIsInstalled()}
function showInstallGuide(){const platform=(navigator.userAgentData?.platform||navigator.platform||'').toLowerCase(),ua=navigator.userAgent.toLowerCase();let intro='La instalación depende del navegador que estés usando. La aplicación funciona desde el navegador en cualquier sistema.';let steps=[];
if(platform.includes('mac')&&(/safari/i.test(ua)||!(/chrome|chromium|edg/i.test(ua)))){intro='En macOS puedes añadir ServiTec Pro al Dock desde Safari.';steps=['Abre ServiTec Pro en Safari.','En la barra superior, elige Archivo → Añadir al Dock.','Confirma el nombre y pulsa Añadir.'];}
else if(platform.includes('win')){intro='En Windows, puedes instalarla como una aplicación independiente desde Edge o Chrome.';steps=['Abre ServiTec Pro en Microsoft Edge o Google Chrome.','Pulsa el botón de instalación de esta barra si aparece; si no, abre el menú ⋯ o ⋮ del navegador.','Elige Aplicaciones → Instalar este sitio como una aplicación (Edge) o Instalar ServiTec Pro (Chrome).'];}
else if(platform.includes('linux')){intro='En Linux, la instalación de aplicaciones web está disponible en Chrome, Chromium y algunos navegadores basados en Chromium.';steps=['Abre ServiTec Pro en Chrome, Chromium o Edge.','Pulsa el botón de instalación de esta barra si aparece; si no, abre el menú del navegador.','Elige Instalar aplicación o Instalar ServiTec Pro. Firefox para escritorio no ofrece instalación de PWAs; puedes seguir usando la app allí desde el navegador.'];}
else if(platform.includes('mac')){intro='En macOS puedes instalarla desde Chrome o Edge, y en versiones recientes de Safari añadirla al Dock.';steps=['En Chrome o Edge, abre el menú del navegador y elige Instalar ServiTec Pro.','En Safari, elige Archivo → Añadir al Dock.','Confirma la instalación.'];}
else{intro='Puedes instalar ServiTec Pro desde un navegador compatible o seguir usándola en el navegador.';steps=['En Chrome, Edge o un navegador basado en Chromium, abre el menú del navegador.','Elige Instalar aplicación o Instalar ServiTec Pro.','En Safari para macOS, elige Archivo → Añadir al Dock.'];}
$('#installIntro').textContent=intro;$('#installSteps').innerHTML=steps.map(step=>'<li>'+esc(step)+'</li>').join('');$('#installDialog').showModal()}
updateInstallButton();window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();installEvent=e});
window.addEventListener('appinstalled',()=>{installEvent=null;updateInstallButton();notify('ServiTec Pro quedó instalada.')});
$('#installBtn').onclick=async()=>{if(installEvent){const prompt=installEvent;installEvent=null;await prompt.prompt();await prompt.userChoice;updateInstallButton()}else showInstallGuide()};
$('#closeInstallDialog').onclick=$('#installDone').onclick=()=>$('#installDialog').close();
window.matchMedia('(display-mode: standalone)').addEventListener?.('change',updateInstallButton);

async function initializeApp(){try{if(window.__authReady){const ok=await window.__authReady;if(!ok)return}capabilities=window.__authCaps||await api('/api/capabilities');for(const page of ['backups','downloads'])document.querySelectorAll(`[data-page="${page}"]`).forEach(link=>{link.hidden=!capabilities[page]});const sysLabel=document.getElementById('systemNavLabel');if(sysLabel)sysLabel.hidden=!capabilities.backups&&!capabilities.downloads;const hashPage=location.hash.slice(1);let savedPage='';try{savedPage=localStorage.getItem(ACTIVE_PAGE_KEY)||''}catch{}setPage(isValidPage(hashPage)?hashPage:isValidPage(savedPage)?savedPage:'dashboard')}catch(error){showError(error)}}
