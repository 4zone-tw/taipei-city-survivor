/* 臺北城倖存者 service worker — versioned assets (assets/*.js, style.css,
   game.js, icons carry ?v= query) are cache-first so re-entry does not
   re-download ~10MB of base64 art; HTML and version.json stay
   network-first so updates land on refresh. © 2026 4ZONE */
var CACHE = 'taipei-survivor-obt-v0.3.47-v431';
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
  var versioned = /[?&]v=/.test(url.search) &&
    /\.(js|css|png|svg|ico|webmanifest)$/.test(url.pathname);
  if (versioned){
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
