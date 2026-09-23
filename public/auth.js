const authGate = document.getElementById('authGate');
const authBody = document.getElementById('authBody');
const profileDialog = document.getElementById('profileDialog');
let authProfile = null;
let removeCurrentPhoto = false;

function authEscape(value) { return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function authMessage(text) { return `<p class="auth-error" role="alert">${authEscape(text)}</p>`; }
function setAvatar(element, profile) {
  if (!element) return;
  element.replaceChildren();
  if (profile?.avatar_data_url) {
    const image = document.createElement('img'); image.src = profile.avatar_data_url; image.alt = 'Foto de perfil'; image.className = 'profile-preview'; element.append(image);
  } else element.textContent = (profile?.username || 'TP').slice(0, 2).toUpperCase();
}
function applyProfile(profile) {
  authProfile = profile;
  document.getElementById('sidebarUsername').textContent = profile.username;
  setAvatar(document.getElementById('sidebarAvatar'), profile);
  const topAvatar = document.getElementById('topAvatar');
  topAvatar.title = `Perfil de ${profile.username}`;
  if (profile.avatar_data_url) {
    topAvatar.innerHTML = '';
    const image = document.createElement('img'); image.src = profile.avatar_data_url; image.alt = 'Foto de perfil'; image.className = 'profile-preview'; topAvatar.append(image);
  } else topAvatar.textContent = profile.username.slice(0, 2).toUpperCase();
}

function renderAuth(status, message = '') {
  authGate.hidden = false;
  if (status.authenticated && status.user?.must_change_password) {
    authBody.innerHTML = `<h1>Cambia tu contraseña temporal</h1><p>Por seguridad, crea una contraseña nueva antes de usar TecPhone Pro.</p>${message}<form id="forcedPasswordForm" class="auth-fields"><label>Usuario<input name="username" value="${authEscape(status.user.username)}" minlength="3" maxlength="30" required></label><label>Contraseña temporal<input name="currentPassword" type="password" autocomplete="current-password" required></label><label>Contraseña nueva<input name="newPassword" type="password" minlength="8" autocomplete="new-password" required></label><label>Repite la contraseña nueva<input name="confirmPassword" type="password" minlength="8" autocomplete="new-password" required></label><button class="button primary" type="submit">Guardar y continuar</button></form>`;
  } else if (status.setupRequired) {
    if (!status.setupAvailable) {
      authBody.innerHTML = `<h1>Configura el acceso</h1><p>Para crear la cuenta inicial, el servidor necesita los secretos <b>APP_SETUP_KEY</b> y <b>APP_SESSION_SECRET</b>. Añádelos a .env en local o a los secretos del Worker en Cloudflare y recarga esta página.</p>`;
      return;
    }
    authBody.innerHTML = `<h1>Crear tu cuenta</h1><p>Configura el primer acceso de TecPhone Pro. La clave de instalación se guarda en los secretos del servidor.</p>${message}<form id="setupForm" class="auth-fields"><label>Clave de instalación<input name="setupKey" type="password" autocomplete="off" required></label><label>Nombre de usuario<input name="username" minlength="3" maxlength="30" pattern="[A-Za-z0-9_.-]+" autocomplete="username" required></label><label>Contraseña nueva<input name="password" type="password" minlength="8" autocomplete="new-password" required></label><label>Repite la contraseña<input name="confirmPassword" type="password" minlength="8" autocomplete="new-password" required></label><button class="button primary" type="submit">Crear cuenta</button></form><p class="auth-note">Usa una contraseña única de al menos 8 caracteres. Esta cuenta será la única con acceso a la app.</p>`;
  } else {
    authBody.innerHTML = `<h1>Inicia sesión</h1><p>Entra a tu espacio de trabajo para continuar.</p>${message}<form id="loginForm" class="auth-fields"><label>Nombre de usuario<input name="username" autocomplete="username" required></label><label>Contraseña<input name="password" type="password" autocomplete="current-password" required></label><button class="button primary" type="submit">Iniciar sesión</button></form>`;
  }
}

async function checkAuth() {
  try {
    const response = await fetch('/api/auth/status', { credentials: 'same-origin', cache: 'no-store' });
    const status = await response.json();
    if (!response.ok) throw new Error(status.error || 'No se pudo comprobar la sesión.');
    if (status.authenticated) {
      applyProfile(status.user);
      if (status.user.must_change_password) { renderAuth(status); return; }
      authGate.hidden = true; return;
    }
    renderAuth(status);
  } catch (error) { renderAuth({ setupRequired: true }, error.message); }
}

async function readImage(file) {
  if (!file) return '';
  if (!['image/jpeg','image/png','image/webp'].includes(file.type)) throw new Error('Elige una imagen PNG, JPEG o WebP.');
  if (file.size > 8 * 1024 * 1024) throw new Error('La imagen debe pesar menos de 8 MB.');
  const source = await new Promise((resolve,reject) => { const reader = new FileReader(); reader.onload=()=>resolve(reader.result); reader.onerror=()=>reject(new Error('No se pudo leer la imagen.')); reader.readAsDataURL(file); });
  const image = await new Promise((resolve,reject) => { const img = new Image(); img.onload=()=>resolve(img); img.onerror=()=>reject(new Error('El archivo no es una imagen válida.')); img.src=source; });
  const canvas = document.createElement('canvas'); canvas.width=256; canvas.height=256;
  const ctx = canvas.getContext('2d'); const scale=Math.max(256/image.width,256/image.height); const w=image.width*scale,h=image.height*scale;
  ctx.drawImage(image,(256-w)/2,(256-h)/2,w,h);
  return canvas.toDataURL('image/jpeg',0.8);
}

document.addEventListener('submit', async event => {
  if (event.target.id === 'forcedPasswordForm') {
    event.preventDefault(); const values=Object.fromEntries(new FormData(event.target));
    if(values.newPassword!==values.confirmPassword){renderAuth({authenticated:true,user:{...authProfile,must_change_password:true}},authMessage('Las contraseñas nuevas no coinciden.'));return;}
    try {
      const response=await fetch('/api/auth/profile',{method:'PUT',headers:{'Content-Type':'application/json'},credentials:'same-origin',body:JSON.stringify({username:values.username,currentPassword:values.currentPassword,newPassword:values.newPassword,avatarDataUrl:'',removeAvatar:false})});
      const result=await response.json(); if(!response.ok) throw new Error(result.error||'No se pudo cambiar la contraseña.');
      location.reload();
    } catch(error) { renderAuth({authenticated:true,user:{...authProfile,must_change_password:true}},authMessage(error.message)); }
  }
  if (event.target.id === 'loginForm') {
    event.preventDefault(); const values=Object.fromEntries(new FormData(event.target));
    try {
      const response=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',body:JSON.stringify(values)});
      const result=await response.json(); if(!response.ok) throw new Error(result.error||'No se pudo iniciar sesión.');
      location.reload();
    } catch(error) { const status=await fetch('/api/auth/status',{cache:'no-store'}).then(r=>r.json()).catch(()=>({setupRequired:false})); renderAuth(status,authMessage(error.message)); }
  }
  if (event.target.id === 'setupForm') {
    event.preventDefault(); const values=Object.fromEntries(new FormData(event.target));
    if(values.password!==values.confirmPassword){renderAuth({setupRequired:true},authMessage('Las contraseñas no coinciden.'));return;}
    try {
      const response=await fetch('/api/auth/setup',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',body:JSON.stringify(values)});
      const result=await response.json(); if(!response.ok) throw new Error(result.error||'No se pudo crear la cuenta.');
      location.reload();
    } catch(error) { renderAuth({setupRequired:true},authMessage(error.message)); }
  }
});

async function openProfile() {
  try {
    const response=await fetch('/api/auth/profile',{credentials:'same-origin',cache:'no-store'}); const profile=await response.json();
    if(!response.ok) throw new Error(profile.error||'No se pudo abrir el perfil.');
    applyProfile(profile); document.getElementById('profileUsername').value=profile.username;
    document.getElementById('profileForm').reset(); document.getElementById('profileUsername').value=profile.username; removeCurrentPhoto=false; profileDialog.showModal();
  } catch(error) { notify(error.message); }
}
document.getElementById('openProfile').addEventListener('click',openProfile);
document.getElementById('topAvatar').addEventListener('click',openProfile);
document.getElementById('closeProfile').addEventListener('click',()=>profileDialog.close());
profileDialog.addEventListener('click',event=>{if(event.target===profileDialog)profileDialog.close();});
document.getElementById('logoutButton').addEventListener('click',async()=>{await fetch('/api/auth/logout',{method:'POST',credentials:'same-origin'});location.reload();});
document.getElementById('removeProfilePhoto').addEventListener('click',()=>{removeCurrentPhoto=true;document.getElementById('profileAvatar').value='';notify('Se quitará la foto al guardar el perfil.');});
document.getElementById('profileAvatar').addEventListener('change',()=>{if(document.getElementById('profileAvatar').files.length)removeCurrentPhoto=false;});
document.getElementById('profileForm').addEventListener('submit',async event=>{
  event.preventDefault(); const form=event.currentTarget, data=new FormData(form); const newPassword=data.get('newPassword');
  if(newPassword && newPassword!==data.get('confirmPassword')){notify('Las contraseñas nuevas no coinciden.');return;}
  try {
    const avatar=await readImage(data.get('avatar')?.size?data.get('avatar'):null);
    const payload={username:data.get('username'),currentPassword:data.get('currentPassword'),newPassword:newPassword||'',avatarDataUrl:avatar,removeAvatar:removeCurrentPhoto};
    const response=await fetch('/api/auth/profile',{method:'PUT',headers:{'Content-Type':'application/json'},credentials:'same-origin',body:JSON.stringify(payload)});
    const result=await response.json();if(!response.ok)throw new Error(result.error||'No se pudo guardar el perfil.');
    removeCurrentPhoto=false;applyProfile(result.user);profileDialog.close();notify('Perfil actualizado.');
  } catch(error) { notify(error.message); }
});

checkAuth();
