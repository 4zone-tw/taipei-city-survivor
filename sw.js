/* 臺北城倖存者 service worker — cache policy (v0.3.54 boot fix):
   Immutable art/music chunks (assets/a*.js, core.js, bgm*.js) live in a
   STABLE asset cache under a normalized URL (query stripped), so a new
   game version never forces a full ~7MB re-download. On activate, asset
   entries from old version caches are migrated before those caches are
   deleted. Everything else — index.html, style.css, game.js,
   assets/version.json, icons — is network-first with cache:'no-cache';
   cache is offline fallback only. Only ok responses are ever cached
   (a propagation-window 404 must not poison the cache). A request with
   &r= (boot-loader retry) bypasses the cache match. © 2026 4ZONE */
var CACHE = 'taipei-survivor-obt-v0.3.189-v594';
var ASSET_CACHE = 'taipei-survivor-assets-1';
var ASSET_RE = /(^|\/)assets\/(a\d+|core|bgmv[3456]\d+_\d+)\.js$/;
function assetKey(url){
  var u = new URL(url);
  u.search = '';
  return u.href;
}
self.addEventListener('install', function(e){ self.skipWaiting(); });
self.addEventListener('activate', function(e){
  e.waitUntil(caches.keys().then(function(keys){
    var old = keys.filter(function(k){ return k !== CACHE && k !== ASSET_CACHE; });
    return caches.open(ASSET_CACHE).then(function(ac){
      /* migrate asset chunks out of old version caches first */
      return Promise.all(old.map(function(k){
        return caches.open(k).then(function(c){
          return c.keys().then(function(reqs){
            return Promise.all(reqs.filter(function(r){
              return ASSET_RE.test(new URL(r.url).pathname);
            }).map(function(r){
              return c.match(r).then(function(res){
                if (res && res.ok) return ac.put(assetKey(r.url), res);
              });
            }));
          });
        });
      }));
    }).then(function(){
      return Promise.all(old.map(function(k){ return caches.delete(k); }));
    });
  }).then(function(){ return self.clients.claim(); }));
});
self.addEventListener('fetch', function(e){
  if (e.request.method !== 'GET') return;
  var url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  if (ASSET_RE.test(url.pathname)){
    var key = assetKey(e.request.url);
    var bypass = /[?&]r=/.test(url.search);
    e.respondWith(
      (bypass ? Promise.resolve(null)
              : caches.match(key, {cacheName: ASSET_CACHE})
                  .then(function(hit){
                    /* fall back to any legacy cache entry, any query */
                    return hit || caches.match(e.request, {ignoreSearch: true});
                  })
      ).then(function(hit){
        if (hit) return hit;
        return fetch(e.request).then(function(res){
          if (res.ok) {
            var copy = res.clone();
            caches.open(ASSET_CACHE).then(function(c){ c.put(key, copy); });
          }
          return res;
        });
      })
    );
    return;
  }
  e.respondWith(
    fetch(e.request, {cache:'no-cache'}).then(function(res){
      if (res.ok) {
        var copy = res.clone();
        caches.open(CACHE).then(function(c){ c.put(e.request, copy); });
      }
      return res;
    }).catch(function(){
      return caches.match(e.request).then(function(hit){
        return hit || caches.match('./index.html');
      });
    })
  );
});
