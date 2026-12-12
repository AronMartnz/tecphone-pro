const CACHE='servitec-pro-v51';
const FILES=['/','/styles.css?v=43','/theme-init.js?v=33','/auth.js?v=38','/app.js?v=41','/payments.js?v=32','/maintenance.js?v=6','/calendar.js?v=1','/manifest.json','/icon.svg','/app-icon.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k))).then(()=>self.clients.claim()))));
self.addEventListener('fetch',e=>{
  if(e.request.method!=='GET')return;
  const url=new URL(e.request.url);
  if(url.pathname.startsWith('/api/'))return;
  if(url.pathname==='/'){
    e.respondWith((async()=>{
      const cached=await caches.match('/');
      const net=fetch(e.request).then(res=>{if(res.ok){const copy=res.clone();caches.open(CACHE).then(c=>c.put(e.request,copy));}return res;});
      if(!cached)return net;
      let timer;
      try{
        return await Promise.race([
          net.finally(()=>clearTimeout(timer)),
          new Promise(resolve=>{timer=setTimeout(()=>resolve(cached),600);})
        ]);
      }catch{
        clearTimeout(timer);
        return cached;
      }
    })());
    return;
  }
  e.respondWith(caches.match(e.request).then(cached=>cached||fetch(e.request).then(res=>{if(res.ok){const copy=res.clone();caches.open(CACHE).then(c=>c.put(e.request,copy))}return res}).catch(()=>caches.match('/'))));
});
