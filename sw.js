/* 臺北城倖存者 service worker — cache policy (v0.3.48):
   Only immutable art/music chunks (assets/a*.js, assets/bgm*.js with
   ?v= query) are cache-first. Everything else — index.html, style.css,
   game.js, assets/version.json, icons — is network-first with
   cache:'no-cache' so a deploy can never poison the cache with a
   stale file stored under a new version key (the v0.3.47 mixed-build
   incident). Cache is offline fallback only. © 2026 4ZONE */
var CACHE = 'taipei-survivor-obt-v0.3.53-v437';
self.addEventListener('install', function(e){ self.skipWaiting(); });
self.addEventListener('activate', function(e){
  e.waitUntil(caches.keys().then(function(keys){
    return Promise.all(keys.filter(function(k){return k!==CACHE;}).map(function(k){return caches.delete(k);}));
  }).then(function(){ return self.clients.claim(); }));
});
self.addEventListener('fetch', function(e){
  if (e.request.method !== 'GET') return;
  var url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  var immutable = /[?&]v=/.test(url.search) &&
    /(^|\/)assets\/(a\d+|bgm\d+_\d+)\.js$/.test(url.pathname);
  if (immutable){
    e.respondWith(
      caches.match(e.request).then(function(hit){
        if (hit) return hit;
        return fetch(e.request).then(function(res){
          var copy = res.clone();
          caches.open(CACHE).then(function(c){ c.put(e.request, copy); });
          return res;
        });
      })
    );
    return;
  }
  e.respondWith(
    fetch(e.request, {cache:'no-cache'}).then(function(res){
      var copy = res.clone();
      caches.open(CACHE).then(function(c){ c.put(e.request, copy); });
      return res;
    }).catch(function(){
      return caches.match(e.request).then(function(hit){
        return hit || caches.match('./index.html');
      });
    })
  );
});
