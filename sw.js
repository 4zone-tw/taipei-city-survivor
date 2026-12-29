/* 臺北城倖存者 service worker — cache policy (v0.3.206 PWA load fix):
   Root cause of repeated installed-PWA loading stalls: (1) cache.put was
   fire-and-forget, so Chrome could kill the SW before large asset chunks
   finished writing — the stable asset cache never filled and every launch
   re-downloaded megabytes; (2) navigation/index/game.js were network-first
   with NO timeout, so one hung fetch (Pages propagation, weak signal)
   froze loading forever despite a usable cache.
   Policy now:
   - Immutable art/music chunks (assets/a*.js, core.js, bgm*.js): stable
     asset cache, query stripped. Puts are kept alive with waitUntil.
   - Versioned game.js/style.css (?v=...): cache-first exact URL (the URL
     changes every version, so a hit is always the right build).
   - Navigation/index.html and assets/version.json: network raced against
     a timeout; a slow network falls back to cache while the fetch still
     completes in the background and refreshes the cache.
   - Only ok responses are cached. &r= (boot retry) bypasses cache match.
   - Activate migration is failure-tolerant and time-boxed; it can never
     block clients.claim. localStorage saves are never touched. © 2026 4ZONE */
var CACHE = 'taipei-survivor-obt-v0.3.569-v787';
var ASSET_CACHE = 'taipei-survivor-assets-1';
var ASSET_RE = /(^|\/)assets\/(a\d+|core|bgmv[3456]\d+_\d+)\.js$/;
var VERSIONED_RE = /(^|\/)(game\.js|style\.css)$/;
function assetKey(url){
  var u = new URL(url);
  u.search = '';
  return u.href;
}
function putKeptAlive(e, cacheName, key, res){
  if (!res || !res.ok) return;
  var copy = res.clone();
  e.waitUntil(caches.open(cacheName).then(function(c){
    return c.put(key, copy);
  }).catch(function(){}));
}
/* v0.3.209 update-press fix: install precaches the new shell
   (index + game.js + style.css, ~3.6MB) and validates build markers
   BEFORE skipWaiting. Previously skipWaiting+claim+activate deleted
   the old version cache immediately, so pressing update bare-reloaded
   into a cover screen that had to re-download everything with no
   fallback — slow networks sat on 載入較久 every update. If precache
   fails or the CDN still serves the previous build (marker mismatch),
   install fails and the OLD SW keeps serving the playable old build;
   the next update check retries. localStorage saves never touched. */
function precacheShell(){
  var m = /-v(\d+\.\d+\.\d+)-v\d+$/.exec(CACHE);
  var ver = m ? m[1] : '';
  var urls = ['./index.html', './game.js?v=' + ver + '-156',
              './style.css?v=' + ver + '-120', './assets/version.json'];
  return caches.open(CACHE).then(function(c){
    return Promise.all(urls.map(function(u){
      return fetch(u, {cache:'reload'}).then(function(res){
        if (!res || !res.ok) throw new Error('precache ' + u);
        var check = (u.indexOf('index') >= 0)
          ? res.clone().text().then(function(t){
              if (t.indexOf('v' + ver) < 0) throw new Error('stale index');
            })
          : (u.indexOf('game.js') >= 0)
          ? res.clone().text().then(function(t){
              if (t.indexOf('TCS_BUILD v' + ver) < 0) throw new Error('stale game.js');
            })
          : Promise.resolve();
        return check.then(function(){ return c.put(u, res); });
      });
    })).then(function(){
      return c.match('./index.html').then(function(hit){
        if (hit) return c.put('./', hit);
      });
    });
  });
}
self.addEventListener('install', function(e){
  e.waitUntil(precacheShell().then(function(){ return self.skipWaiting(); }));
});
self.addEventListener('activate', function(e){
  var work = caches.keys().then(function(keys){
    var old = keys.filter(function(k){ return k !== CACHE && k !== ASSET_CACHE; });
    if (!old.length) return null;
    return caches.open(ASSET_CACHE).then(function(ac){
      /* migrate asset chunks out of old version caches first; skip entries
         the stable cache already has, tolerate per-entry failures */
      return Promise.all(old.map(function(k){
        return caches.open(k).then(function(c){
          return c.keys().then(function(reqs){
            return Promise.all(reqs.filter(function(r){
              return ASSET_RE.test(new URL(r.url).pathname);
            }).map(function(r){
              var key = assetKey(r.url);
              return ac.match(key).then(function(have){
                if (have) return null;
                return c.match(r).then(function(res){
                  if (res && res.ok) return ac.put(key, res);
                  return null;
                });
              }).catch(function(){ return null; });
            }));
          });
        }).catch(function(){ return null; });
      }));
    }).then(function(){
      return Promise.all(old.map(function(k){
        return caches.delete(k).catch(function(){ return false; });
      }));
    });
  }).catch(function(){ return null; });
  /* migration must never hold activation hostage */
  var timed = Promise.race([work, new Promise(function(res){
    setTimeout(res, 30000);
  })]);
  e.waitUntil(timed.then(function(){ return self.clients.claim(); }));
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
                    return hit || caches.match(e.request, {ignoreSearch: true});
                  })
      ).then(function(hit){
        if (hit) return hit;
        return fetch(e.request).then(function(res){
          putKeptAlive(e, ASSET_CACHE, key, res);
          return res;
        });
      })
    );
    return;
  }
  if (VERSIONED_RE.test(url.pathname) && url.search){
    /* immutable per-version URL: cache-first, no revalidation hang */
    e.respondWith(
      caches.match(e.request, {cacheName: CACHE}).then(function(hit){
        if (hit) return hit;
        return fetch(e.request, {cache:'no-cache'}).then(function(res){
          putKeptAlive(e, CACHE, e.request, res);
          return res;
        });
      })
    );
    return;
  }
  /* navigation / index / version.json / icons: network with timeout,
     cache fallback; the fetch keeps running and refreshes the cache */
  var isNav = e.request.mode === 'navigate' ||
    /(^|\/)(index\.html)?$/.test(url.pathname);
  /* v0.3.536: version.json is network-only. The 2.5s race fell back
     to the cached old version on 4G, so the update banner never fired
     and players stayed on the old build thinking nothing changed.
     Navigation gets 8s before cache fallback for the same reason:
     3s on 4G served the previous index right after a push. */
  if (/\/assets\/version\.json$/.test(url.pathname)){
    e.respondWith(fetch(e.request, {cache:'no-store'}));
    return;
  }
  var timeoutMs = isNav ? 8000 : 2500;
  var net = fetch(e.request, {cache:'no-cache'}).then(function(res){
    putKeptAlive(e, CACHE, e.request, res);
    return res;
  });
  e.waitUntil(net.catch(function(){ return null; }));
  e.respondWith(
    Promise.race([
      net,
      new Promise(function(res){ setTimeout(function(){ res(null); }, timeoutMs); })
    ]).then(function(res){
      if (res) return res;
      return caches.match(e.request, {ignoreSearch: isNav}).then(function(hit){
        if (hit) return hit;
        return net.then(function(r){ return r; }, function(){
          return caches.match('./index.html');
        });
      });
    }).catch(function(){
      return caches.match(e.request).then(function(hit){
        return hit || caches.match('./index.html');
      });
    })
  );
});
