const authGate = document.getElementById('authGate');
const authBody = document.getElementById('authBody');
const profileDialog = document.getElementById('profileDialog');
let authProfile = null;
let removeCurrentPhoto = false;
let pendingAvatarDataUrl = '';

const DEFAULT_PHOTO_HINT = 'PNG, JPG o WebP · Ajuste automático a 256×256 px';
const AUTH_HINT_KEY = 'servitec-auth-hint';
const CAPS_HINT_KEY = 'servitec-caps-hint';
function readHint(key) { try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; } catch { return null; } }
function writeHint(key, val) { try { if (val) localStorage.setItem(key, JSON.stringify(val)); else localStorage.removeItem(key); } catch {} }
(() => {
  const userHint = readHint(AUTH_HINT_KEY);
  const capsHint = readHint(CAPS_HINT_KEY);
  if (capsHint && typeof capsHint === 'object') window.__authCaps = capsHint;
  if (userHint?.username && authGate) {
    applyProfile(userHint);
    authGate.hidden = true;
  }
})();
const EYE_OPEN_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

const AUTH_SLIDES = [
  {
    kicker: 'ÓRDENES Y DIAGNÓSTICO',
    title: 'Tu operación, bajo control.',
    desc: 'Órdenes técnicas, clientes, repuestos y cobros en un solo lugar.',
  },
  {
    kicker: 'COTIZACIONES Y PROYECTOS',
    title: 'Presupuestos listos en un clic.',
    desc: 'Prepara cotizaciones formales y conviértelas en órdenes de trabajo sin duplicar datos.',
  },
  {
    kicker: 'INVENTARIO Y REPUESTOS',
    title: 'Stock preciso en cada orden.',
    desc: 'Controla existencias, repuestos asignados y alertas tempranas de reposición.',
  },
  {
    kicker: 'FINANZAS Y MANTENIMIENTOS',
    title: 'Rentabilidad clara mes a mes.',
    desc: 'Visualiza ingresos netos, gastos del taller, agenda semanal y contratos mensuales.',
  },
];

let authSlideIndex = 0;
let authSlidesPaused = false;
let authSlideTimer = null;

function applyAuthSlide(index, animate = true) {
  authSlideIndex = ((index % AUTH_SLIDES.length) + AUTH_SLIDES.length) % AUTH_SLIDES.length;
  const slide = AUTH_SLIDES[authSlideIndex];
  const content = document.getElementById('authSlideContent');
  const kicker = document.getElementById('authSlideKicker');
  const title = document.getElementById('authSlideTitle');
  const desc = document.getElementById('authSlideDesc');
  if (!kicker || !title || !desc) return;

  if (animate && content) {
    content.classList.remove('is-entering');
    void content.offsetWidth;
    content.classList.add('is-entering');
  }
  kicker.textContent = slide.kicker;
  title.textContent = slide.title;
  desc.textContent = slide.desc;

  document.querySelectorAll('#authSlideDots .auth-slide-dot').forEach((dot, idx) => {
    const active = idx === authSlideIndex;
    dot.classList.toggle('active', active);
    dot.setAttribute('aria-selected', active ? 'true' : 'false');
  });
}

function stopAuthSlideTimer() {
  if (authSlideTimer) {
    clearInterval(authSlideTimer);
    authSlideTimer = null;
  }
}

function startAuthSlideTimer() {
  stopAuthSlideTimer();
  if (authSlidesPaused || !authGate || authGate.hidden) return;
  authSlideTimer = setInterval(() => {
    if (authGate.hidden || authSlidesPaused) {
      stopAuthSlideTimer();
      return;
    }
    applyAuthSlide(authSlideIndex + 1, true);
  }, 5200);
}

function setAuthSlidesPaused(paused) {
  authSlidesPaused = Boolean(paused);
  const pauseBtn = document.getElementById('authPauseBtn');
  if (pauseBtn) {
    pauseBtn.textContent = authSlidesPaused ? 'Reanudar' : 'Pausar';
    pauseBtn.setAttribute('aria-pressed', authSlidesPaused ? 'true' : 'false');
  }
  if (authSlidesPaused) stopAuthSlideTimer();
  else startAuthSlideTimer();
}

function authEscape(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function authMessage(text) {
  return `<p class="auth-error" role="alert">${authEscape(text)}</p>`;
}

function setAvatar(element, profile) {
  if (!element) return;
  element.replaceChildren();
  if (profile?.avatar_data_url) {
    const image = document.createElement('img');
    image.src = profile.avatar_data_url;
    image.alt = 'Foto de perfil';
    image.className = 'profile-preview';
    element.append(image);
  } else {
    element.textContent = (profile?.username || 'ST').slice(0, 2).toUpperCase();
  }
}

function applyProfile(profile) {
  authProfile = profile;
  document.getElementById('sidebarUsername').textContent = profile.username;
  setAvatar(document.getElementById('sidebarAvatar'), profile);
  const topAvatar = document.getElementById('topAvatar');
  topAvatar.title = `Perfil de ${profile.username}`;
  if (profile.avatar_data_url) {
    topAvatar.innerHTML = '';
    const image = document.createElement('img');
    image.src = profile.avatar_data_url;
    image.alt = 'Foto de perfil';
    image.className = 'profile-preview';
    topAvatar.append(image);
  } else {
    topAvatar.textContent = profile.username.slice(0, 2).toUpperCase();
  }
  const greeting = document.getElementById('dashboardGreeting');
  if (greeting && typeof dashboardGreeting === 'function') greeting.textContent = dashboardGreeting();
}

function showProfileAlert(message, tone = 'error') {
  const alertEl = document.getElementById('profileAlert');
  if (!alertEl) return;
  if (!message) {
    alertEl.hidden = true;
    alertEl.textContent = '';
    alertEl.removeAttribute('data-tone');
    return;
  }
  alertEl.hidden = false;
  alertEl.dataset.tone = tone;
  alertEl.textContent = message;
}

function syncHeroPreview() {
  const heroAvatar = document.getElementById('profileHeroAvatar');
  const heroName = document.getElementById('profileHeroName');
  const removeBtn = document.getElementById('removeProfilePhoto');
  const usernameInput = document.getElementById('profileUsername');
  const displayName = (usernameInput?.value || authProfile?.username || 'Técnico').trim() || 'Técnico';
  if (heroName) heroName.textContent = displayName;

  const activeAvatarUrl = removeCurrentPhoto ? '' : (pendingAvatarDataUrl || authProfile?.avatar_data_url || '');
  setAvatar(heroAvatar, { username: displayName, avatar_data_url: activeAvatarUrl });
  if (removeBtn) {
    removeBtn.disabled = !activeAvatarUrl;
  }
}

function resetPasswordControls() {
  document.querySelectorAll('#profileDialog .password-toggle').forEach(btn => {
    const input = document.getElementById(btn.dataset.togglePassword);
    if (input) input.type = 'password';
    btn.innerHTML = EYE_OPEN_SVG;
    btn.setAttribute('aria-pressed', 'false');
  });
  updatePasswordMeter();
}

function updatePasswordMeter() {
  const meter = document.getElementById('passwordMeter');
  const fill = document.getElementById('passwordMeterFill');
  const strengthText = document.getElementById('passwordStrengthText');
  const matchText = document.getElementById('passwordMatchText');
  const newPass = document.getElementById('profileNewPassword')?.value || '';
  const confirmPass = document.getElementById('profileConfirmPassword')?.value || '';

  if (!meter || !fill || !strengthText || !matchText) return;
  if (!newPass && !confirmPass) {
    meter.hidden = true;
    return;
  }
  meter.hidden = false;

  let score = 0;
  if (newPass.length >= 8) score += 1;
  if (newPass.length >= 12) score += 1;
  if (/[A-Z]/.test(newPass) && /[a-z]/.test(newPass)) score += 1;
  if (/\d/.test(newPass) || /[^A-Za-z0-9]/.test(newPass)) score += 1;

  let level = 'weak';
  let label = 'Seguridad: corta (mín. 8 caracteres)';
  let width = '24%';
  if (newPass.length >= 8) {
    if (score >= 4) {
      level = 'strong';
      label = 'Seguridad: alta';
      width = '100%';
    } else if (score >= 2) {
      level = 'medium';
      label = 'Seguridad: media';
      width = '66%';
    } else {
      level = 'weak';
      label = 'Seguridad: básica';
      width = '38%';
    }
  }
  fill.dataset.level = level;
  fill.style.width = newPass ? width : '0%';
  strengthText.textContent = newPass ? label : '';

  if (!confirmPass) {
    matchText.textContent = '';
    matchText.removeAttribute('data-state');
  } else if (newPass === confirmPass) {
    matchText.textContent = 'Coinciden';
    matchText.dataset.state = 'match';
  } else {
    matchText.textContent = 'No coinciden';
    matchText.dataset.state = 'mismatch';
  }
}

function authPasswordField(label, name, id, autocomplete, extra = '') {
  return `<label class="auth-field-label"><span>${label}</span><div class="password-input-wrap"><input name="${name}" id="${id}" type="password" autocomplete="${autocomplete}" ${extra}><button type="button" class="password-toggle auth-text-toggle" data-toggle-password="${id}" data-toggle-mode="text" aria-label="Mostrar u ocultar contraseña" aria-pressed="false">Ver</button></div></label>`;
}

function renderAuth(status, message = '') {
  authGate.hidden = false;
  startAuthSlideTimer();
  if (status.authenticated && status.user?.must_change_password) {
    authBody.innerHTML = `
      <div class="auth-form-kicker">SEGURIDAD REQUERIDA</div>
      <h1>Cambia tu contraseña temporal</h1>
      <p class="auth-form-sub">Por seguridad, crea una contraseña nueva antes de usar ServiTec Pro.</p>
      ${message}
      <form id="forcedPasswordForm" class="auth-fields">
        <label class="auth-field-label"><span>Usuario del sistema</span><input name="username" value="${authEscape(status.user.username)}" minlength="3" maxlength="30" required></label>
        ${authPasswordField('Contraseña temporal', 'currentPassword', 'authForcedCurrent', 'current-password', 'required placeholder="Contraseña temporal"')}
        ${authPasswordField('Contraseña nueva', 'newPassword', 'authForcedNew', 'new-password', 'minlength="8" required placeholder="Mínimo 8 caracteres"')}
        ${authPasswordField('Repite la contraseña nueva', 'confirmPassword', 'authForcedConfirm', 'new-password', 'minlength="8" required placeholder="Repite la contraseña"')}
        <button class="button auth-submit-btn" type="submit">Guardar y continuar</button>
      </form>
      <div class="auth-divider-note">Acceso exclusivo para usuarios autorizados.</div>`;
  } else if (status.connectionError) {
    authBody.innerHTML = `
      <div class="auth-form-kicker">CONEXIÓN TEMPORAL</div>
      <h1>Reconectando con el servidor</h1>
      <p class="auth-form-sub">El servidor se está iniciando o actualizando. Tus datos y tu cuenta siguen guardados.</p>
      ${message}
      <div class="auth-fields">
        <button class="button auth-submit-btn" type="button" id="retryAuthBtn">Reintentar ahora</button>
      </div>
      <div class="auth-divider-note">Sesión protegida · ServiTec Pro</div>`;
  } else if (status.setupRequired) {
    if (!status.setupAvailable) {
      authBody.innerHTML = `<div class="auth-form-kicker">CONFIGURACIÓN PENDIENTE</div><h1>Configura el acceso</h1><p class="auth-form-sub">Para crear la cuenta inicial, el servidor necesita los secretos <b>APP_SETUP_KEY</b> y <b>APP_SESSION_SECRET</b>. Añádelos a tu entorno y recarga esta página.</p>`;
      return;
    }
    authBody.innerHTML = `
      <div class="auth-form-kicker">CONFIGURACIÓN INICIAL</div>
      <h1>Crear tu cuenta</h1>
      <p class="auth-form-sub">Configura el acceso privado para comenzar a gestionar tu taller.</p>
      ${message}
      <form id="setupForm" class="auth-fields">
        ${authPasswordField('Clave de instalación', 'setupKey', 'authSetupKey', 'off', 'required placeholder="Clave configurada en secretos"')}
        <label class="auth-field-label"><span>Usuario del sistema</span><input name="username" minlength="3" maxlength="30" pattern="[A-Za-z0-9_.-]+" autocomplete="username" required placeholder="ej. aron.martinez"></label>
        ${authPasswordField('Contraseña nueva', 'password', 'authSetupPass', 'new-password', 'minlength="8" required placeholder="Mínimo 8 caracteres"')}
        ${authPasswordField('Repite la contraseña', 'confirmPassword', 'authSetupConfirm', 'new-password', 'minlength="8" required placeholder="Repite tu contraseña"')}
        <button class="button auth-submit-btn" type="submit">Crear cuenta</button>
      </form>
      <div class="auth-divider-note">Usa una contraseña única de al menos 8 caracteres para proteger tu taller.</div>`;
  } else {
    authBody.innerHTML = `
      <div class="auth-form-kicker">ACCESO AL SISTEMA</div>
      <h1>Bienvenido de nuevo</h1>
      <p class="auth-form-sub">Ingresa con tu cuenta para continuar.</p>
      ${message}
      <form id="loginForm" class="auth-fields">
        <label class="auth-field-label"><span>Usuario del sistema</span><input name="username" autocomplete="username" required placeholder="Ingresa tu usuario"></label>
        ${authPasswordField('Contraseña', 'password', 'authLoginPass', 'current-password', 'required placeholder="Ingresa tu contraseña"')}
        <button class="button auth-submit-btn" type="submit">Ingresar al sistema</button>
      </form>
      <div class="auth-help-wrap">
        <button type="button" class="auth-help-link" id="authHelpToggle" aria-expanded="false" aria-controls="authHelpBox">¿Necesitas ayuda para ingresar?</button>
        <div class="auth-help-box" id="authHelpBox" hidden>
          Verifica mayúsculas, minúsculas y que no haya espacios adicionales en tu usuario. Si cambiaste tu contraseña, utiliza la más reciente o actualízala desde <b>Mi perfil</b> al entrar.
        </div>
      </div>
      <div class="auth-divider-note">Acceso exclusivo para usuarios autorizados.</div>`;
  }
}

authGate?.addEventListener('click', event => {
  const dot = event.target.closest('.auth-slide-dot');
  if (dot) {
    applyAuthSlide(Number(dot.dataset.slide || 0), true);
    startAuthSlideTimer();
    return;
  }
  if (event.target.closest('#authPauseBtn')) {
    setAuthSlidesPaused(!authSlidesPaused);
    return;
  }
  const helpToggle = event.target.closest('#authHelpToggle');
  if (helpToggle) {
    const box = document.getElementById('authHelpBox');
    if (box) {
      const nextOpen = box.hidden;
      box.hidden = !nextOpen;
      helpToggle.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    }
    return;
  }
  if (event.target.closest('#retryAuthBtn')) {
    window.__authReady = checkAuth();
    window.__authReady.then(ok => {
      if (ok && typeof initializeApp === 'function') initializeApp();
    });
    return;
  }
  const btn = event.target.closest('.password-toggle');
  if (!btn) return;
  const input = document.getElementById(btn.dataset.togglePassword);
  if (!input) return;
  const reveal = input.type === 'password';
  input.type = reveal ? 'text' : 'password';
  if (btn.dataset.toggleMode === 'text') {
    btn.textContent = reveal ? 'Ocultar' : 'Ver';
  } else {
    btn.innerHTML = reveal ? EYE_OFF_SVG : EYE_OPEN_SVG;
  }
  btn.setAttribute('aria-pressed', reveal ? 'true' : 'false');
  input.focus();
});

let authTouchStartX = 0;
let authTouchStartY = 0;
authGate?.addEventListener('touchstart', event => {
  if (!event.target.closest('.auth-showcase') || event.touches.length !== 1) return;
  authTouchStartX = event.touches[0].clientX;
  authTouchStartY = event.touches[0].clientY;
}, { passive: true });
authGate?.addEventListener('touchend', event => {
  if (!authTouchStartX || !event.target.closest('.auth-showcase') || !event.changedTouches.length) return;
  const dx = event.changedTouches[0].clientX - authTouchStartX;
  const dy = event.changedTouches[0].clientY - authTouchStartY;
  authTouchStartX = 0;
  authTouchStartY = 0;
  if (Math.abs(dx) < 36 || Math.abs(dx) < Math.abs(dy)) return;
  applyAuthSlide(authSlideIndex + (dx < 0 ? 1 : -1), true);
  startAuthSlideTimer();
}, { passive: true });

async function checkAuth(retries = 2) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await fetch('/api/auth/status', { credentials: 'same-origin', cache: 'no-store' });
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) throw new Error('Servidor iniciando');
      const status = await response.json();
      if (!response.ok) throw new Error(status.error || 'No se pudo comprobar la sesión.');
      if (status.capabilities && typeof status.capabilities === 'object') {
        window.__authCaps = status.capabilities;
        writeHint(CAPS_HINT_KEY, status.capabilities);
      }
      if (status.authenticated) {
        applyProfile(status.user);
        if (status.user.must_change_password) {
          writeHint(AUTH_HINT_KEY, null);
          renderAuth(status);
          return false;
        }
        writeHint(AUTH_HINT_KEY, { username: status.user.username, avatar_data_url: status.user.avatar_data_url || '' });
        stopAuthSlideTimer();
        authGate.hidden = true;
        return true;
      }
      writeHint(AUTH_HINT_KEY, null);
      renderAuth(status);
      return false;
    } catch (error) {
      if (attempt < retries) {
        await new Promise(resolve => setTimeout(resolve, 350));
        continue;
      }
      writeHint(AUTH_HINT_KEY, null);
      renderAuth({ connectionError: true }, authMessage('No se pudo verificar la sesión en este momento. Intenta de nuevo en unos segundos.'));
      return false;
    }
  }
  return false;
}

async function readImage(file) {
  if (!file) return '';
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('Elige una imagen PNG, JPEG o WebP.');
  if (file.size > 8 * 1024 * 1024) throw new Error('La imagen debe pesar menos de 8 MB.');
  const source = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('No se pudo leer la imagen.'));
    reader.readAsDataURL(file);
  });
  const image = await new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('El archivo no es una imagen válida.'));
    img.src = source;
  });
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  const scale = Math.max(256 / image.width, 256 / image.height);
  const w = image.width * scale;
  const h = image.height * scale;
  ctx.drawImage(image, (256 - w) / 2, (256 - h) / 2, w, h);
  return canvas.toDataURL('image/jpeg', 0.82);
}

document.addEventListener('submit', async event => {
  if (event.target.id === 'forcedPasswordForm') {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.target));
    if (values.newPassword !== values.confirmPassword) {
      renderAuth({ authenticated: true, user: { ...authProfile, must_change_password: true } }, authMessage('Las contraseñas nuevas no coinciden.'));
      return;
    }
    try {
      const response = await fetch('/api/auth/profile', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ username: values.username, currentPassword: values.currentPassword, newPassword: values.newPassword, avatarDataUrl: '', removeAvatar: false }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo cambiar la contraseña.');
      location.reload();
    } catch (error) {
      renderAuth({ authenticated: true, user: { ...authProfile, must_change_password: true } }, authMessage(error.message));
    }
  }
  if (event.target.id === 'loginForm') {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.target));
    values.username = String(values.username || '').trim();
    try {
      const response = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(values) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo iniciar sesión.');
      const verify = await fetch('/api/auth/status', { credentials: 'same-origin', cache: 'no-store' }).then(r => r.json()).catch(() => null);
      if (!verify?.authenticated) {
        throw new Error('La sesión se validó, pero el navegador bloqueó la cookie en esta vista. Abre la app en una pestaña independiente.');
      }
      applyProfile(verify.user);
      if (verify.capabilities && typeof verify.capabilities === 'object') {
        window.__authCaps = verify.capabilities;
        writeHint(CAPS_HINT_KEY, verify.capabilities);
      }
      if (verify.user.must_change_password) {
        writeHint(AUTH_HINT_KEY, null);
        renderAuth(verify);
        return;
      }
      writeHint(AUTH_HINT_KEY, { username: verify.user.username, avatar_data_url: verify.user.avatar_data_url || '' });
      stopAuthSlideTimer();
      authGate.hidden = true;
      window.__authReady = Promise.resolve(true);
      if (typeof initializeApp === 'function') initializeApp();
    } catch (error) {
      const status = await fetch('/api/auth/status', { cache: 'no-store' }).then(r => r.json()).catch(() => ({ connectionError: true }));
      renderAuth(status, authMessage(error.message));
    }
  }
  if (event.target.id === 'setupForm') {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.target));
    values.username = String(values.username || '').trim();
    if (values.password !== values.confirmPassword) {
      renderAuth({ setupRequired: true, setupAvailable: true }, authMessage('Las contraseñas no coinciden.'));
      return;
    }
    try {
      const response = await fetch('/api/auth/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(values) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo crear la cuenta.');
      location.reload();
    } catch (error) {
      const status = await fetch('/api/auth/status', { cache: 'no-store' }).then(r => r.json()).catch(() => ({ setupRequired: true, setupAvailable: true }));
      renderAuth(status, authMessage(error.message));
    }
  }
});

async function openProfile() {
  try {
    const response = await fetch('/api/auth/profile', { credentials: 'same-origin', cache: 'no-store' });
    const profile = await response.json();
    if (!response.ok) throw new Error(profile.error || 'No se pudo abrir el perfil.');
    applyProfile(profile);
    document.getElementById('profileForm').reset();
    document.getElementById('profileUsername').value = profile.username;
    removeCurrentPhoto = false;
    pendingAvatarDataUrl = '';
    showProfileAlert('');
    const hint = document.getElementById('profilePhotoHint');
    if (hint) hint.textContent = DEFAULT_PHOTO_HINT;
    syncHeroPreview();
    resetPasswordControls();
    profileDialog.showModal();
  } catch (error) {
    notify(error.message);
  }
}

document.getElementById('openProfile').addEventListener('click', openProfile);
document.getElementById('topAvatar').addEventListener('click', openProfile);
document.getElementById('closeProfile').addEventListener('click', () => profileDialog.close());
document.getElementById('cancelProfile')?.addEventListener('click', () => profileDialog.close());
profileDialog.addEventListener('click', event => { if (event.target === profileDialog) profileDialog.close(); });

document.getElementById('logoutButton').addEventListener('click', async () => {
  try { localStorage.removeItem('servitec-active-page'); localStorage.removeItem(AUTH_HINT_KEY); } catch {}
  await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  location.reload();
});

document.getElementById('profileUsername')?.addEventListener('input', () => {
  showProfileAlert('');
  syncHeroPreview();
});

document.getElementById('removeProfilePhoto').addEventListener('click', () => {
  removeCurrentPhoto = true;
  pendingAvatarDataUrl = '';
  document.getElementById('profileAvatar').value = '';
  const hint = document.getElementById('profilePhotoHint');
  if (hint) hint.textContent = 'Foto marcada para quitar · Guarda los cambios para aplicar.';
  showProfileAlert('');
  syncHeroPreview();
});

document.getElementById('profileAvatar').addEventListener('change', async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    showProfileAlert('');
    pendingAvatarDataUrl = await readImage(file);
    removeCurrentPhoto = false;
    const hint = document.getElementById('profilePhotoHint');
    if (hint) hint.textContent = 'Vista previa lista · Guarda los cambios para conservarla.';
    syncHeroPreview();
  } catch (error) {
    pendingAvatarDataUrl = '';
    event.target.value = '';
    showProfileAlert(error.message);
    syncHeroPreview();
  }
});

document.querySelectorAll('#profileDialog .password-toggle').forEach(btn => {
  btn.innerHTML = EYE_OPEN_SVG;
  btn.addEventListener('click', () => {
    const input = document.getElementById(btn.dataset.togglePassword);
    if (!input) return;
    const reveal = input.type === 'password';
    input.type = reveal ? 'text' : 'password';
    btn.innerHTML = reveal ? EYE_OFF_SVG : EYE_OPEN_SVG;
    btn.setAttribute('aria-pressed', reveal ? 'true' : 'false');
    input.focus();
  });
});

document.getElementById('profileNewPassword')?.addEventListener('input', () => { showProfileAlert(''); updatePasswordMeter(); });
document.getElementById('profileConfirmPassword')?.addEventListener('input', () => { showProfileAlert(''); updatePasswordMeter(); });
document.getElementById('profileCurrentPassword')?.addEventListener('input', () => showProfileAlert(''));

document.getElementById('profileForm').addEventListener('submit', async event => {
  event.preventDefault();
  showProfileAlert('');
  const form = event.currentTarget;
  const data = new FormData(form);
  const username = String(data.get('username') || '').trim();
  const currentPassword = String(data.get('currentPassword') || '');
  const newPassword = String(data.get('newPassword') || '');
  const confirmPassword = String(data.get('confirmPassword') || '');

  if (!/^[A-Za-z0-9_.-]{3,30}$/.test(username)) {
    showProfileAlert('El nombre de usuario debe tener 3–30 caracteres: letras, números, punto, guion o guion bajo.');
    document.getElementById('profileUsername')?.focus();
    return;
  }
  if (!currentPassword) {
    showProfileAlert('Ingresa tu contraseña actual para guardar los cambios.');
    document.getElementById('profileCurrentPassword')?.focus();
    return;
  }
  if (newPassword && newPassword.length < 8) {
    showProfileAlert('La nueva contraseña debe tener al menos 8 caracteres.');
    document.getElementById('profileNewPassword')?.focus();
    return;
  }
  if (newPassword && newPassword !== confirmPassword) {
    showProfileAlert('Las contraseñas nuevas no coinciden.');
    document.getElementById('profileConfirmPassword')?.focus();
    return;
  }

  const saveBtn = document.getElementById('saveProfileBtn');
  const originalLabel = saveBtn ? saveBtn.innerHTML : '';
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = 'Guardando…';
  }

  try {
    const file = data.get('avatar')?.size ? data.get('avatar') : null;
    const avatar = pendingAvatarDataUrl || (file ? await readImage(file) : '');
    const payload = {
      username,
      currentPassword,
      newPassword: newPassword || '',
      avatarDataUrl: avatar,
      removeAvatar: removeCurrentPhoto,
    };
    const response = await fetch('/api/auth/profile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(payload),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo guardar el perfil.');
    removeCurrentPhoto = false;
    pendingAvatarDataUrl = '';
    applyProfile(result.user);
    profileDialog.close();
    notify('Perfil actualizado.');
  } catch (error) {
    showProfileAlert(error.message);
  } finally {
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.innerHTML = originalLabel;
    }
  }
});

window.__authReady = checkAuth();
