
(function () {
  'use strict';

  /* Asset loading with path fallback: on a shared link the page URL may
     not end in '/', so a plain relative 'assets/...' can resolve one
     level too high and 404 (home background / portraits silently gone).
     Try the plain path first, then the same path under the current
     pathname, then a JPG twin for the home background (old WebP-less
     browsers). */
  function assetCandidates(src){
    var list = [src];
    /* data: URIs are already absolute — a pathname-prefixed copy is a
       garbage candidate that only delays the error fallback */
    if (/^data:/i.test(src)) return list;
    try {
      var p = window.location.pathname || '';
      if (p && p.charAt(p.length - 1) !== '/' && !/\.html?$/i.test(p))
        list.push(p.replace(/\/?$/, '/') + src);
    } catch (e) {}
    if (src.indexOf('main-bg') >= 0 && /\.webp$/i.test(src))
      list.push(src.replace(/\.webp$/i, '.jpg'));
    return list;
  }
  function loadAssetImg(im, src, keepCurrent){
    var cands = assetCandidates(src), i = 0;
    im.onerror = function(){
      i++;
      if (i < cands.length) im.src = cands[i];
      else im.onerror = null;
    };
    if (!keepCurrent) im.src = cands[0];
  }
  (function(){
    var bg = document.getElementById('homeBg');
    if (!bg) return;
    if (bg.complete && bg.naturalWidth === 0)
      loadAssetImg(bg, window.__A[0]); /* already failed: retry chain */
    else if (!bg.complete)
      loadAssetImg(bg, window.__A[0], true); /* arm fallback, keep loading */
  })();

  /* ================= setup ================= */
  var canvas = document.getElementById('game');
  /* alpha:false — drawBackground paints an opaque base every frame, so
     the compositor never has to blend the whole canvas over the page */
  var ctx = canvas.getContext('2d', { alpha:false });
  var W = 0, H = 0, DPR = 1;
  /* ===== game speed + quality / performance state =====
     speed multiplies simulated time (logic, timers, cooldowns, music tempo)
     only while playing; pause / level-up stay at real time.
     quality: auto adjusts the effect level from measured FPS; manual modes
     pin it. Level drives particle/text/fx caps, rain, background detail and
     the canvas resolution cap, so crowded fights stay smooth on phones. */
  var QUALITY_LEVELS = [
    { name:'流暢', partCap:80,  textCap:8,  fxCap:30, rainN:8,  dprCap:1,    spawn:0.4 },
    { name:'標準', partCap:140, textCap:12, fxCap:48, rainN:16, dprCap:1.15, spawn:0.7 },
    { name:'華麗', partCap:220, textCap:16, fxCap:80, rainN:24, dprCap:1.5,  spawn:1 }
  ];
  var sandeAuto = false; /* 神經緩時釋放方式：false=手動，true=充滿自動開啟 */
  var perf = { speed:1, quality:'auto', level:1,
    partCap:140, textCap:12, fxCap:48, rainN:16, dprCap:1.15, spawn:0.7,
    frameMs:16.7, checkAcc:0, upStreak:0 };
  /* crowd load tier, independent of the quality setting (manual 華麗
     included): 0 = normal, 1 = packed street, 2 = swarm / frame time
     already slipping. Particle & fx caps, spawn counts and awakened-fx
     detail all step down by this tier so a full screen + awakened
     skills simplify instead of stuttering. Gameplay numbers never
     change — only how much decoration is drawn/spawned. */
  function crowdLoad(){
    var n = (typeof G !== 'undefined' && G) ? G.enemies.length : 0;
    var load = n >= 60 ? 2 : (n >= 40 ? 1 : 0);
    if (perf.frameMs > 22) load = 2;
    else if (perf.frameMs > 18.5 && load < 1) load = 1;
    return load;
  }
  function partCapEff(){
    var load = crowdLoad();
    return load >= 2 ? Math.min(perf.partCap, 90)
      : (load === 1 ? Math.min(perf.partCap, 130) : perf.partCap);
  }
  function fxCapEff(){
    var load = crowdLoad();
    return load >= 2 ? Math.min(perf.fxCap, 30)
      : (load === 1 ? Math.min(perf.fxCap, 44) : perf.fxCap);
  }
  var suppressHud = false; /* substeps of a sped-up frame update HUD once */
  function applyQualityLevel(lv, announce){
    lv = clamp(Math.round(lv), 0, 2);
    var changed = lv !== perf.level;
    perf.level = lv;
    var q = QUALITY_LEVELS[lv];
    perf.partCap = q.partCap; perf.textCap = q.textCap; perf.fxCap = q.fxCap;
    perf.rainN = q.rainN; perf.spawn = q.spawn;
    if (perf.dprCap !== q.dprCap){ perf.dprCap = q.dprCap; resize(); }
    if (typeof G !== 'undefined' && G){
      while (G.parts.length > perf.partCap) releasePart(G.parts.pop());
      while (G.texts.length > perf.textCap) releaseText(G.texts.shift());
      while (G.fx.length > perf.fxCap) G.fx.shift();
    }
    /* never let a quality toast stomp the first-wave tutorial toast */
    if (announce && changed &&
        !(typeof G !== 'undefined' && G && G.state === 'playing' && G.t < 18))
      showToast('畫質自動調整為「' + q.name + '」' +
      (lv === 0 ? ' — 優先保順暢' : ''));
  }
  function syncSpeedBtn(){
    var b = $('speedBtn'); if (!b) return;
    b.textContent = '▶▶ ' + perf.speed + 'x';
    b.classList.toggle('boost', perf.speed > 1);
  }
  function syncQualityBtns(){
    document.querySelectorAll('[data-quality]').forEach(function(b){
      var on = b.getAttribute('data-quality') === perf.quality;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  /* v0.1.22: the auto switch lives above the sande button in the HUD
     (settings rows removed); this syncs its knob + ON/OFF label
     (v0.1.25: short 自動 ON/OFF pill, same width as the ring). */
  function syncSandeModeBtns(){
    var b = $('sandeAutoBtn'); if (!b) return;
    b.classList.toggle('on', sandeAuto);
    b.setAttribute('aria-pressed', sandeAuto ? 'true' : 'false');
    var st = $('sandeAutoState');
    if (st) st.textContent = sandeAuto ? 'ON' : 'OFF';
  }
  function setSandeMode(mode){
    sandeAuto = mode === 'auto';
    syncSandeModeBtns();
    persistSettings();
    showToast(sandeAuto ? '神經緩時：自動 — 充能充滿立刻開啟'
      : '神經緩時：手動 — 充滿後按空白鍵或點右下按鈕開啟');
    sfx('gem');
  }
  function persistSettings(){
    meta.settings = { speed:perf.speed, quality:perf.quality, sandeAuto:sandeAuto,
      lang:(meta.settings && meta.settings.lang) || 'zh' };
    saveMeta();
  }
  function cycleSpeed(){
    perf.speed = perf.speed === 1 ? 1.5 : (perf.speed === 1.5 ? 2 : 1);
    syncSpeedBtn();
    persistSettings();
    showToast('遊戲速度 ' + perf.speed + 'x' + (perf.speed > 1 ? ' — 計時、冷卻與音樂同步加速' : ''));
    sfx('gem');
  }
  function setQualityMode(mode){
    if (['auto','smooth','standard','fancy'].indexOf(mode) < 0) return;
    perf.quality = mode;
    perf.checkAcc = 0; perf.upStreak = 0;
    if (mode !== 'auto')
      applyQualityLevel(mode === 'smooth' ? 0 : (mode === 'standard' ? 1 : 2), false);
    syncQualityBtns();
    persistSettings();
    showToast('畫質：' + (mode === 'auto'
      ? '自動（目前「' + QUALITY_LEVELS[perf.level].name + '」，依 FPS 調整）'
      : QUALITY_LEVELS[perf.level].name));
    sfx('gem');
  }
  /* restore speed + quality preference from meta (also after save-code import) */
  function restoreSettings(){
    var s = (meta && meta.settings) || {};
    perf.speed = [1, 1.5, 2].indexOf(s.speed) >= 0 ? s.speed : 1;
    perf.quality = ['auto','smooth','standard','fancy'].indexOf(s.quality) >= 0
      ? s.quality : 'auto';
    sandeAuto = s.sandeAuto === true;
    if (perf.quality === 'auto')
      applyQualityLevel(window.innerWidth < 760 ? 1 : 2, false);
    else
      applyQualityLevel(perf.quality === 'smooth' ? 0
        : (perf.quality === 'standard' ? 1 : 2), false);
    syncSpeedBtn();
    syncQualityBtns();
    syncSandeModeBtns();
  }
  /* FPS watchdog for auto quality: downgrade fast, upgrade only when the
     headroom is sustained, so the level does not flap mid-fight. */
  function trackFps(rawDt){
    if (rawDt <= 0) return;
    perf.frameMs += (rawDt * 1000 - perf.frameMs) * 0.1;
    if (perf.quality !== 'auto' || !G || G.t < 2) return;
    perf.checkAcc += rawDt;
    if (perf.checkAcc < 0.5) return;
    perf.checkAcc = 0;
    var fps = 1000 / Math.max(1, perf.frameMs);
    if (fps < 52 && perf.level > 0){
      perf.upStreak = 0;
      /* severe dip (swarm + awakened fx): drop straight to 流暢 */
      applyQualityLevel(perf.level - (fps < 38 ? 2 : 1), true);
    } else if (fps > 59 && perf.level < 2){
      if (++perf.upStreak >= 6){ /* ~3s of headroom before stepping up */
        perf.upStreak = 0;
        applyQualityLevel(perf.level + 1, true);
      }
    } else perf.upStreak = 0;
  }
  function resize() {
    var nw = window.innerWidth, nh = window.innerHeight;
    if (!nw || !nh) return;
    /* backing-store pixel budget: a 2560x1440 fullscreen at DPR 1.5 is
       8.3M px of fill every frame — cap total pixels per quality tier
       so big screens stay smooth; phones are far under the cap. */
    var maxPix = [1600000, 2400000, 3600000][perf.level] || 2400000;
    var nd = Math.min(window.devicePixelRatio || 1, perf.dprCap,
      Math.sqrt(maxPix / Math.max(1, nw * nh)));
    nd = Math.max(0.6, nd);
    if (nw === W && nh === H && Math.abs(nd - DPR) < 0.01 &&
        canvas.width === Math.round(nw * nd)) return;
    W = nw; H = nh; DPR = nd;
    canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    /* 'low' smoothing: sprites are pre-scaled pixel art, the cheaper
       filter is faster on phone GPUs and reads sharper, not softer */
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'low';
  }
  /* fullscreen / rotation / mobile chrome fire resize in bursts;
     reallocating the canvas per event is itself a stutter — coalesce
     to one resize per frame, plus a settle pass after transitions. */
  var resizeQueued = false;
  function queueResize(){
    if (resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(function(){ resizeQueued = false; resize(); });
  }
  window.addEventListener('resize', queueResize);
  window.addEventListener('orientationchange', function(){
    queueResize(); setTimeout(queueResize, 260);
  });
  if (window.visualViewport)
    window.visualViewport.addEventListener('resize', queueResize);
  document.addEventListener('fullscreenchange', function(){
    queueResize(); setTimeout(queueResize, 300);
  });
  resize();
  var $ = function (id) { return document.getElementById(id); };
  function rand(a, b) { return a + Math.random() * (b - a); }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function dist2(ax, ay, bx, by) { var dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; }
  function fmtTime(s) { s = Math.floor(s); var m = Math.floor(s / 60), ss = s % 60;
    return (m < 10 ? '0' : '') + m + ':' + (ss < 10 ? '0' : '') + ss; }
  function hash2(x, y) {
    var n = Math.imul((x * 374761393) | 0, 668265263) ^
            Math.imul((y * 2246822519) | 0, 3266489917);
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  }
  var REDUCED = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  /* short interface glitch: RGB slices on overlay switches / level-up /
     berserk / boss arrival. Never loops, so it cannot fatigue the eyes. */
  var glitchTimer = 0;
  function triggerGlitch(strong){
    if (REDUCED) return;
    var el = $('glitchFx'); if (!el) return;
    /* no forced reflow to restart the animation: re-adding a class that
       is already on just extends the timer, taps stay instant */
    el.classList.add('on');
    el.classList.toggle('strong', !!strong);
    clearTimeout(glitchTimer);
    glitchTimer = setTimeout(function(){ el.classList.remove('on','strong'); }, strong ? 500 : 280);
  }
  /* Run heavy menu rendering only after the browser has painted the
     tap response (double rAF), so page switches feel immediate and the
     content fills in a frame later instead of blocking the click. */
  function deferAfterPaint(fn){
    requestAnimationFrame(function(){ requestAnimationFrame(fn); });
  }
  /* Idle-time warm-up queue: pre-render hidden pages / caches in small
     chunks while the player sits on the menu, never during combat. */
  var warmQueue = [], warmScheduled = false;
  function scheduleWarm(fn){ warmQueue.push(fn); pumpWarm(); }
  function pumpWarm(){
    if (warmScheduled || !warmQueue.length) return;
    warmScheduled = true;
    var run = function(){
      warmScheduled = false;
      if (G && G.state === 'playing'){ pumpWarmRetry(); return; }
      var fn = warmQueue.shift();
      if (fn) { try { fn(); } catch (e) {} }
      pumpWarm();
    };
    if (window.requestIdleCallback) requestIdleCallback(run, { timeout: 5000 });
    else setTimeout(run, 90);
  }
  function pumpWarmRetry(){ setTimeout(pumpWarm, 1200); }
  /* network-interface status strip on every menu panel */
  (function addNetStrips(){
    var labels = {
      startOverlay:'主機介面', equipOverlay:'裝備資料庫', guildOverlay:'幫派頻道',
      levelOverlay:'義體安裝', pauseOverlay:'戰鬥凍結', overOverlay:'訊號中斷'
    };
    Object.keys(labels).forEach(function(id){
      var ov = $(id); if (!ov) return;
      var panel = ov.querySelector('.panel,.equipPanel,.centerPanel');
      if (!panel || panel.querySelector('.netStrip')) return;
      var strip = document.createElement('div');
      strip.className = 'netStrip';
      strip.innerHTML = '<span class="netDot"></span><b>神經接口已連線</b>' +
        '<span class="sig">訊號 ▰▰▰▰▱</span><span>延遲 12ms</span>' +
        '<span>NC-NET // ' + labels[id] + '</span>' +
        '<span class="warnTxt">數據流 0x4E43·2077</span>';
      panel.insertBefore(strip, panel.firstChild);
    });
  })();

  /* ================= audio: layered SFX + dark industrial cyberpunk score =================
     Music is an original WebAudio composition (no sampled / copyrighted melody).
     Music and SFX have separate buses, toggles and volume sliders. */
  var audio = { ctx:null, on:true, musicOn:true, musicVol:0.6, sfxVol:0.6, lastShoot:0, lastHit:0, lastGem:0,
    lastZap:0, lastSlash:0, step:0, nextStep:0, timer:null, noiseBuf:null,
    voices:0, curPrio:1, lastSfx:{}, distCurve:null, appliedMusicGain:-1,
    gainPool:[], filterPool:[], buffers:{}, rendering:false };
  /* ---- node pools: oscillators / buffer sources are one-shot by spec and
     must be created per voice, but gains and filters (the expensive part
     of each voice chain) are pooled and reused, so dense combat does not
     churn the GC or the audio graph. Shared music chains (distortion,
     pad, alarm, lead) replace per-note shaper/filter stacks. ---- */
  function acquireGain(){
    var g = audio.gainPool.pop() || audio.ctx.createGain();
    try { g.disconnect(); } catch (e) {}
    g.gain.cancelScheduledValues(0);
    return g;
  }
  function acquireFilter(){
    var f = audio.filterPool.pop() || audio.ctx.createBiquadFilter();
    try { f.disconnect(); } catch (e) {}
    f.frequency.cancelScheduledValues(0);
    return f;
  }
  function releaseNodes(g, f){
    if (f){ try { f.disconnect(); } catch (e) {}
      if (audio.filterPool.length < 40) audio.filterPool.push(f); }
    if (g){ try { g.disconnect(); } catch (e) {}
      if (audio.gainPool.length < 64) audio.gainPool.push(g); }
  }
  function makeNoiseBuffer(ctx){
    var len = Math.floor(ctx.sampleRate * 0.6);
    var buf = ctx.createBuffer(1, len, ctx.sampleRate);
    var d = buf.getChannelData(0), last = 0;
    for (var i = 0; i < len; i++) { var w = Math.random() * 2 - 1;
      last = (last + 0.04 * w) / 1.04; d[i] = w * 0.72 + last * 1.4; }
    return buf;
  }
  function ensureAudio() {
    if (!audio.ctx) {
      try {
        var AC = window.AudioContext || window.webkitAudioContext;
        try { audio.ctx = new AC({ latencyHint:'interactive' }); }
        catch (e2) { audio.ctx = new AC(); }
        /* master chain: limiter-style compressor -> headroom master gain.
           Bus gains are deliberately low so stacked hits + music layers
           stay under the limiter instead of clipping (爆音). */
        var comp = audio.ctx.createDynamicsCompressor();
        comp.threshold.value = -10; comp.knee.value = 6; comp.ratio.value = 16;
        comp.attack.value = 0.003; comp.release.value = 0.14;
        var master = audio.ctx.createGain(); master.gain.value = 0.82;
        comp.connect(master); master.connect(audio.ctx.destination);
        audio.masterGain = master;
        audio.sfxGain = audio.ctx.createGain(); audio.sfxGain.gain.value = audio.sfxVol * 0.55;
        audio.sfxGain.connect(comp);
        audio.musicGain = audio.ctx.createGain(); audio.musicGain.gain.value = audio.musicVol * 0.34;
        /* slow-time closes this filter so the world sounds muffled and
           stretched while the implant whine stays bright on the sfx bus */
        audio.musicFilter = audio.ctx.createBiquadFilter();
        audio.musicFilter.type = 'lowpass';
        audio.musicFilter.frequency.value = 18000; audio.musicFilter.Q.value = 0.5;
        audio.musicGain.connect(audio.musicFilter); audio.musicFilter.connect(comp);
        /* slow-time delay: a feedback echo that only opens while neural
           slow-time runs. Sends tap the sfx bus (activation, pulses,
           combat) and the muffled music bus; repeats darken through the
           feedback lowpass and the delay time wobbles slightly, so the
           world smears and trails instead of repeating cleanly. Wet
           returns straight to the compressor, never back into a bus,
           so the only loop is the controlled feedback path. */
        var echoIn = audio.ctx.createGain(); echoIn.gain.value = 1;
        var echoDelay = audio.ctx.createDelay(1);
        echoDelay.delayTime.value = 0.32; /* on the pulse grid below */
        var echoFbFilter = audio.ctx.createBiquadFilter();
        echoFbFilter.type = 'lowpass'; echoFbFilter.frequency.value = 620; /* dark repeats: no siren trail */
        echoFbFilter.Q.value = 0.4;
        var echoFb = audio.ctx.createGain(); echoFb.gain.value = 0.42;
        var echoWet = audio.ctx.createGain(); echoWet.gain.value = 0.45;
        echoIn.connect(echoDelay);
        echoDelay.connect(echoFbFilter); echoFbFilter.connect(echoFb);
        echoFb.connect(echoDelay);
        echoDelay.connect(echoWet); echoWet.connect(comp);
        var echoWobble = audio.ctx.createOscillator();
        var echoWobbleG = audio.ctx.createGain();
        echoWobble.type = 'sine'; echoWobble.frequency.value = 0.6;
        echoWobbleG.gain.value = 0.0035;
        echoWobble.connect(echoWobbleG);
        echoWobbleG.connect(echoDelay.delayTime); echoWobble.start();
        audio.echoWet = echoWet;
        audio.sfxEchoSend = audio.ctx.createGain();
        audio.sfxEchoSend.gain.value = 0;
        audio.sfxGain.connect(audio.sfxEchoSend);
        audio.sfxEchoSend.connect(echoIn);
        audio.musicEchoSend = audio.ctx.createGain();
        audio.musicEchoSend.gain.value = 0;
        audio.musicFilter.connect(audio.musicEchoSend);
        audio.musicEchoSend.connect(echoIn);
        /* shared music chains, built once */
        var curve = new Float32Array(128);
        for (var ci = 0; ci < 128; ci++) { var cx = ci / 64 - 1; curve[ci] = Math.tanh(3.4 * cx); }
        audio.distCurve = curve;
        var shaper = audio.ctx.createWaveShaper(); shaper.curve = curve;
        var distF = audio.ctx.createBiquadFilter();
        distF.type = 'lowpass'; distF.frequency.value = 1500; distF.Q.value = 1.1;
        shaper.connect(distF); distF.connect(audio.musicGain);
        audio.distIn = shaper; audio.distFilter = distF;
        function sharedLowpass(freq, q){
          var f = audio.ctx.createBiquadFilter();
          f.type = 'lowpass'; f.frequency.value = freq; f.Q.value = q;
          f.connect(audio.musicGain); return f;
        }
        audio.padIn = sharedLowpass(780, 0.7);
        audio.alarmIn = sharedLowpass(2400, 0.6);
        audio.leadIn = sharedLowpass(2100, 0.6);
        /* main-screen analog chains: CS-style pad bus whose
           cutoff breathes on a slow LFO (the swell opens and closes
           like a held synth chord), and a resonant sequencer bus for
           the 16th-note arpeggio pulse. */
        audio.csPadIn = sharedLowpass(1350, 0.8);
        var padLfo = audio.ctx.createOscillator();
        padLfo.type = 'sine'; padLfo.frequency.value = 0.07;
        var padLfoG = audio.ctx.createGain(); padLfoG.gain.value = 520;
        padLfo.connect(padLfoG); padLfoG.connect(audio.csPadIn.frequency);
        padLfo.start();
        audio.seqIn = sharedLowpass(2300, 7);
        audio.noiseBuf = makeNoiseBuffer(audio.ctx);
        audio.nextStep = audio.ctx.currentTime + 0.06;
        audio.timer = setInterval(musicScheduler, 50); /* 50ms tick, 0.22s lookahead */
        scheduleSfxPrerender();
      } catch (e) { audio.ctx = null; }
    }
    if (audio.ctx && audio.ctx.state !== 'running') {
      var pr = audio.ctx.resume();
      if (pr && pr.catch) pr.catch(function(){});
    }
  }
  /* Unlock audio on ANY first gesture, anywhere on the page (not just a
     tap on the home overlay): browsers keep the context suspended until
     a gesture, and iOS additionally wants a buffer played inside that
     gesture. Re-armed on every gesture so an 'interrupted' context
     (call / lock screen) recovers on the next touch. */
  function unlockAudio(){
    ensureAudio();
    /* file BGM starts inside the gesture itself (see below) and does
       not depend on the WebAudio context, so kick it even if ctx
       creation failed */
    audio.gestureSeen = true;
    kickFileBgm();
    if (!audio.ctx) return;
    if (audio.ctx.state !== 'running') {
      var pr = audio.ctx.resume();
      if (pr && pr.catch) pr.catch(function(){});
    }
    if (!audio.unlocked) {
      try {
        var b = audio.ctx.createBuffer(1, 1, 22050);
        var srcNode = audio.ctx.createBufferSource();
        srcNode.buffer = b;
        srcNode.connect(audio.ctx.destination);
        srcNode.start(0);
        audio.unlocked = true;
      } catch (e) {}
    }
    if (!audio.nextStep || audio.nextStep < audio.ctx.currentTime)
      audio.nextStep = audio.ctx.currentTime + 0.06;
  }
  ['pointerdown', 'touchend', 'keydown', 'click'].forEach(function(ev){
    document.addEventListener(ev, unlockAudio, true);
  });
  document.addEventListener('visibilitychange', function(){
    if (!document.hidden && audio.ctx && audio.ctx.state !== 'running') {
      var pr = audio.ctx.resume();
      if (pr && pr.catch) pr.catch(function(){});
    }
  });
  /* SFX voice management: strict simultaneous-voice caps by priority and
     volume scaled down as voices stack, so dense combat coalesces instead
     of clipping or overloading the render thread. A pre-rendered buffer
     voice counts as ONE voice no matter how many layers it contains.
     Music bus is exempt (scheduled ahead, gain-compensated, pooled). */
  function sfxVoiceGate(bus, vol) {
    if (!bus || bus !== audio.sfxGain) return vol;
    var cap = audio.curPrio >= 3 ? 14 : (audio.curPrio === 2 ? 10 : 7);
    if (audio.voices >= cap) return 0;
    audio.voices++;
    return vol / Math.sqrt(1 + audio.voices * 0.16);
  }
  function voiceDone(){ audio.voices = Math.max(0, audio.voices - 1); }
  /* generic synth primitives: run live (pooled nodes) or into an
     OfflineAudioContext (plain nodes) for SFX pre-rendering */
  function synthTone(ctx, dest, freq, dur, type, vol, slideTo, when, cutoff, onDone, pooled){
    var t = when || ctx.currentTime;
    var o = ctx.createOscillator();
    var g = pooled ? acquireGain() : ctx.createGain();
    var f = null;
    o.type = type || 'triangle';
    o.frequency.setValueAtTime(Math.max(28, freq), t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(28, slideTo), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t + Math.min(0.012, dur * 0.3));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    var node = o;
    if (cutoff) {
      f = pooled ? acquireFilter() : ctx.createBiquadFilter();
      f.type = 'lowpass'; f.frequency.value = cutoff; f.Q.value = 0.6;
      o.connect(f); node = f;
    }
    node.connect(g); g.connect(dest);
    o.onended = function(){ if (pooled) releaseNodes(g, f); if (onDone) onDone(); };
    o.start(t); o.stop(t + dur + 0.03);
  }
  function synthNoise(ctx, dest, noiseBuf, dur, freq, vol, sweepTo, filterType, when, q, onDone, pooled){
    if (!noiseBuf) { if (onDone) onDone(); return; }
    var t = when || ctx.currentTime;
    var src = ctx.createBufferSource(); src.buffer = noiseBuf;
    src.playbackRate.value = rand(0.9, 1.1);
    var f = pooled ? acquireFilter() : ctx.createBiquadFilter();
    f.type = filterType || 'bandpass'; f.Q.value = q || 0.8;
    f.frequency.setValueAtTime(freq, t);
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(Math.max(50, sweepTo), t + dur);
    var g = pooled ? acquireGain() : ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(dest);
    src.onended = function(){ if (pooled) releaseNodes(g, f); if (onDone) onDone(); };
    src.start(t, rand(0, 0.3)); src.stop(t + dur + 0.03);
  }
  function tone(freq, dur, type, vol, slideTo, when, bus, cutoff) {
    if (!audio.ctx) return;
    vol = sfxVoiceGate(bus, vol); if (!vol) return;
    synthTone(audio.ctx, bus || audio.sfxGain, freq, dur, type, vol, slideTo,
      when, cutoff, bus === audio.sfxGain ? voiceDone : null, true);
  }
  function beep(freq, dur, type, vol, slideTo, delay) {
    if (!audio.on || !audio.ctx) return;
    var cutoff = (type === 'square' || type === 'sawtooth') ? 3600 : 0;
    tone(freq, dur, type, vol, slideTo, audio.ctx.currentTime + (delay || 0), audio.sfxGain, cutoff);
  }
  function noiseHit(dur, freq, vol, sweepTo, filterType, when, bus, q) {
    if (!audio.ctx || !audio.noiseBuf) return;
    vol = sfxVoiceGate(bus, vol); if (!vol) return;
    synthNoise(audio.ctx, bus || audio.sfxGain, audio.noiseBuf, dur, freq, vol,
      sweepTo, filterType, when, q, bus === audio.sfxGain ? voiceDone : null, true);
  }
  function noiseBurst(dur, freq, vol, sweepTo) {
    if (!audio.on || !audio.ctx) return;
    noiseHit(dur, freq, vol, sweepTo, 'bandpass', null, audio.sfxGain, 0.8);
  }
  function thump(freq, dur, vol, delay) { beep(freq, dur, 'sine', vol, Math.max(34, freq * 0.34), delay || 0); }
  var SFX_PRIO = { awaken:3, berserk:3, maxtacAlarm:3, berserkEnd:3, die:3, level:3, evo:3,
    sande:3, sandeReady:3, sandeEnd:3, hurt:3, cheatHalf:3, cheatFull:3,
    crit:2, kill:2, boom:2, slashHeavy:2, mantis:2, hackBoom:2 };
  var SFX_THROTTLE = { hit:70, kill:90, crit:110, boom:150, hurt:180, shoot:90,
    gun:80, slash:90, mantis:100, zap:110, gem:95, dash:160, mark:140, hackBoom:140, reflect:90,
    bladeWind:200, maxtacAlarm:5000 };
  /* one recipe per sound, rendered either live (fallback, pooled + gated
     per layer) or offline into a buffer (normal path: playback is a
     single buffer source, so a 9-layer sound costs one voice) */
  function sfxRecipe(name, pitch, ctx, dest, t0, noiseBuf, pooled){
    function gate(vol){ return pooled ? sfxVoiceGate(audio.sfxGain, vol) : vol; }
    function done(){ if (pooled) voiceDone(); }
    function beep2(freq, dur, type, vol, slideTo, delay){
      vol = gate(vol); if (!vol) return;
      synthTone(ctx, dest, freq, dur, type, vol, slideTo, t0 + (delay || 0),
        (type === 'square' || type === 'sawtooth') ? 3600 : 0, pooled ? done : null, pooled);
    }
    function thump2(freq, dur, vol, delay){
      beep2(freq, dur, 'sine', vol, Math.max(34, freq * 0.34), delay || 0);
    }
    function noise2(dur, freq, vol, sweepTo, filterType, delay, q){
      vol = gate(vol); if (!vol) return;
      synthNoise(ctx, dest, noiseBuf, dur, freq, vol, sweepTo, filterType,
        t0 + (delay || 0), q, pooled ? done : null, pooled);
    }
    function burst2(dur, freq, vol, sweepTo){ noise2(dur, freq, vol, sweepTo, 'bandpass', 0, 0.8); }
    if (name === 'shoot') { thump2(170, 0.06, 0.27);
      noise2(0.05, 3200, 0.12, 800, 'bandpass', 0, 0.7);
      noise2(0.03, 7600, 0.055, 3200, 'highpass', 0, 0.7);
      beep2(rand(1500, 1900), 0.035, 'square', 0.028, 700);
      beep2(rand(620, 760), 0.06, 'triangle', 0.06, 220); }
    else if (name === 'hit') { thump2(rand(105, 145), 0.11, 0.44);
      /* flesh: wet low squelch + a short tearing band over the thump,
         so a blade landing in a body reads meat, not a drum */
      noise2(0.1, 340, 0.22, 85, 'lowpass', 0, 0.7);
      beep2(rand(150, 185), 0.1, 'sine', 0.3, 52);
      noise2(0.07, 1900, 0.1, 480, 'bandpass', 0.004, 1.1);
      noise2(0.09, 520, 0.16, 140, 'lowpass', 0, 0.6);
      noise2(0.045, 3400, 0.07, 1500, 'bandpass', 0, 2.2); }
    else if (name === 'crit') { thump2(240, 0.15, 0.46); burst2(0.11, 2800, 0.15, 600);
      /* break-through crack: bright brittle transient + ringing shard
         partials over the flesh thump */
      noise2(0.05, 6800, 0.15, 2600, 'highpass', 0, 0.8);
      noise2(0.08, 4200, 0.11, 1100, 'bandpass', 0.006, 1.6);
      beep2(rand(2900, 3400), 0.13, 'sine', 0.045, 2400, 0.008);
      beep2(rand(4300, 4900), 0.09, 'sine', 0.03, 3600, 0.014);
      noise2(0.14, 640, 0.2, 120, 'lowpass', 0, 0.6);
      beep2(1180, 0.09, 'triangle', 0.1, 540); }
    else if (name === 'kill') { thump2(150 * pitch, 0.18, 0.42); burst2(0.14, 950 * pitch, 0.16, 180);
      /* shatter crack on the killing blow, pitch climbs with the streak */
      noise2(0.055, 7200 * pitch, 0.14, 2400 * pitch, 'highpass', 0, 0.8);
      noise2(0.09, 3600 * pitch, 0.1, 900 * pitch, 'bandpass', 0.008, 1.5);
      noise2(0.2, 480 * pitch, 0.2, 90, 'lowpass', 0, 0.6);
      /* holo shatter: bright fragment pings scattering upward,
         pitch climbs with the kill streak */
      noise2(0.16, 6800 * pitch, 0.1, 2400, 'highpass', 0, 0.8);
      for (var kp = 0; kp < 4; kp++)
        beep2((1900 + kp * 620 + rand(0, 300)) * pitch, 0.09, 'sine',
          0.055 - kp * 0.008, (2600 + kp * 700) * pitch, kp * 0.028);
      beep2(rand(420, 520) * pitch, 0.09, 'triangle', 0.07, 190 * pitch, 0.02); }
    else if (name === 'boom') { thump2(96, 0.4, 0.65); noise2(0.38, 420, 0.34, 70, 'lowpass', 0, 0.5); burst2(0.16, 1500, 0.1, 300); }
    else if (name === 'hurt') { thump2(118, 0.2, 0.55); burst2(0.12, 560, 0.16, 180); beep2(196, 0.14, 'triangle', 0.16, 98); }
    else if (name === 'gem') { beep2(rand(880, 1170) * pitch, 0.07, 'sine', 0.07, 1420 * pitch); }
    else if (name === 'zap') { beep2(1320, 0.15, 'sawtooth', 0.06, 180);
      noise2(0.14, 5600, 0.07, 1300, 'highpass', 0, 0.7);
      for (var zt = 0; zt < 5; zt++)
        beep2(rand(2100, 3400), 0.025, 'square', 0.032, rand(900, 1500), zt * 0.026); }
    else if (name === 'bladeWind') { /* pure cut-wind whoosh for the
         orbiting katana ring: air pushed up then torn down as a blade
         passes, no impact layer — pitch alternates per pass */
      noise2(0.24, 620 * pitch, 0.13, 3300 * pitch, 'bandpass', 0, 1.05);
      noise2(0.2, 3400 * pitch, 0.1, 580 * pitch, 'bandpass', 0.055, 1.25);
      noise2(0.16, 7600 * pitch, 0.035, 3000 * pitch, 'highpass', 0.03, 0.8); }
    else if (name === 'slash') { /* wind body first: air rising into
         the cut, then the edge tearing down through it */
      noise2(0.22, 640, 0.12, 2700, 'bandpass', 0, 0.95);
      noise2(0.19, 4600, 0.18, 420, 'bandpass', 0.02, 1.5);
      noise2(0.13, 900, 0.09, 240, 'bandpass', 0.015, 0.9);
      noise2(0.09, 7200, 0.06, 2400, 'highpass', 0, 0.8);
      /* blade ring + thermal sizzle tail */
      beep2(rand(2300, 2700), 0.14, 'sine', 0.035, 1900, 0.01);
      noise2(0.16, 8200, 0.045, 5200, 'highpass', 0.03, 0.7);
      beep2(rand(1700,2100), 0.08, 'triangle', 0.045, 380); }
    else if (name === 'slashHeavy') { /* heavier blade: deeper wind
         mass under the tear, chest thump where it lands */
      noise2(0.3, 400, 0.17, 1600, 'bandpass', 0, 0.85);
      noise2(0.24, 2600, 0.24, 300, 'bandpass', 0.03, 1.2);
      noise2(0.14, 5400, 0.1, 900, 'highpass', 0, 0.8);
      beep2(880, 0.16, 'sawtooth', 0.07, 140); thump2(120, 0.18, 0.4); }
    else if (name === 'mantis') { noise2(0.2, 720, 0.1, 2900, 'bandpass', 0, 1.0);
      noise2(0.18, 4800, 0.16, 700, 'bandpass', 0.015, 1.7);
      noise2(0.18, 3000, 0.13, 420, 'bandpass', 0.055, 1.5);
      /* metallic clang partials, one per blade */
      beep2(3150, 0.16, 'sine', 0.04, 2900); beep2(4230, 0.11, 'sine', 0.026, 3900, 0.005);
      beep2(2640, 0.15, 'sine', 0.036, 2400, 0.055); beep2(3560, 0.1, 'sine', 0.022, 3250, 0.06);
      beep2(2200, 0.09, 'triangle', 0.045, 500); beep2(1500, 0.1, 'triangle', 0.04, 340, 0.055); }
    else if (name === 'gun') { thump2(118, 0.16, 0.58);
      noise2(0.11, 2200, 0.22, 380, 'bandpass', 0, 0.7);
      noise2(0.1, 620, 0.18, 130, 'lowpass', 0, 0.6);
      noise2(0.04, 6800, 0.07, 2800, 'highpass', 0, 0.7);
      /* pump-action click after the blast */
      noise2(0.03, 3400, 0.07, 1600, 'bandpass', 0.13, 2.4);
      noise2(0.03, 2100, 0.06, 1100, 'bandpass', 0.19, 2.4); }
    else if (name === 'mark') { beep2(1560, 0.06, 'square', 0.05, 1560); beep2(2090, 0.07, 'square', 0.045, 2090, 0.055); }
    else if (name === 'hackBoom') { beep2(1800, 0.2, 'sawtooth', 0.1, 90);
      noise2(0.18, 5600, 0.12, 800, 'highpass', 0, 0.7); thump2(105, 0.2, 0.45); }
    else if (name === 'dash') noise2(0.16, 1900, 0.09, 480, 'bandpass', 0, 1.1);
    else if (name === 'sande') { /* neural slow-time activation, original
         synth in the spirit of the Edgerunners cue: sharp implant
         trigger, metallic spool-up whine, then the whole world pitch
         stretches and dives as time brakes */
      /* trigger: hard electronic click + zap over a heavy chest thump
         and sub weight — the activation hit lands first, then time
         brakes (the live delay echo repeats this whole hit, trailing) */
      /* heavy first: chest thump + sub weight carry the hit, the
         electronic trigger is a short dark click on top, not a siren */
      noise2(0.03, 5200, 0.1, 2600, 'highpass', 0, 0.7);
      noise2(0.22, 720, 0.26, 110, 'lowpass', 0, 0.6);
      thump2(172, 0.4, 0.66);
      thump2(82, 0.68, 0.78, 0.015);
      thump2(48, 0.85, 0.6, 0.03);
      beep2(2400, 0.05, 'square', 0.03, 3400);
      /* spool-up: low implant growl climbing, detuned pair beating —
         kept under ~1.6kHz so it reads as machinery, not a whistle */
      beep2(330, 0.22, 'sawtooth', 0.07, 1240);
      beep2(334, 0.22, 'sawtooth', 0.05, 1258);
      beep2(660, 0.2, 'triangle', 0.04, 1980, 0.01);
      /* turbo blow-off valve: as the spool peaks the valve cracks open
         and dumps pressure — a bright "psshh" hiss sweeping down, with
         short flutter chuffs riding on top as the valve reseats. Kept
         under ~6.5kHz and decaying fast so it reads as vented air,
         not the old siren. The delay echo trails the whole vent. */
      noise2(0.58, 6400, 0.2, 1350, 'bandpass', 0.09, 0.65);
      noise2(0.44, 8800, 0.09, 2900, 'highpass', 0.09, 0.7);
      noise2(0.5, 2300, 0.15, 520, 'bandpass', 0.1, 0.8);
      noise2(0.34, 900, 0.1, 240, 'lowpass', 0.11, 0.6);
      var bovF=[5600,4700,3900,3150], bovD=[0.1,0.19,0.28,0.37];
      for (var bov=0;bov<4;bov++)
        noise2(0.075, bovF[bov], 0.13-bov*0.022, bovF[bov]*0.42, 'bandpass', bovD[bov], 1.6);
      /* dark metallic partials ringing low over the dive */
      beep2(1180, 0.9, 'sine', 0.03, 980, 0.16);
      beep2(1760, 0.7, 'sine', 0.016, 1490, 0.16);
      /* world stretching: everything dives from the growl peak, with a
         second heavier impact where the dive catches */
      thump2(128, 0.5, 0.62, 0.15);
      thump2(58, 0.66, 0.66, 0.17);
      beep2(1240, 0.68, 'sawtooth', 0.06, 82, 0.17);
      beep2(1258, 0.68, 'sawtooth', 0.04, 86, 0.17);
      beep2(620, 0.62, 'square', 0.03, 52, 0.18);
      beep2(360, 0.8, 'sine', 0.28, 38, 0.15);
      noise2(0.72, 3400, 0.08, 180, 'bandpass', 0.14, 1.4);
      noise2(0.62, 820, 0.16, 90, 'lowpass', 0.18, 0.7);
      /* clock ticks stretching apart, pitch sinking with them */
      var tkF=[1180,960,760,580,420], tkD=[0.18,0.27,0.38,0.52,0.7];
      for (var tk=0;tk<5;tk++) beep2(tkF[tk], 0.045, 'square', 0.03-tk*0.003, tkF[tk]*0.8, tkD[tk]); }
    else if (name === 'sandeReady') { beep2(880, 0.08, 'square', 0.045, 880);
      beep2(1175, 0.08, 'square', 0.045, 1175, 0.07);
      beep2(1568, 0.1, 'square', 0.045, 1568, 0.14);
      beep2(2093, 0.22, 'triangle', 0.08, 2637, 0.21);
      beep2(3136, 0.18, 'sine', 0.035, 3136, 0.21); }
    else if (name === 'sandeEnd') { /* time snapping back: world pitch
         rebounds up, ticks compress, then a re-lock click and metallic
         ring as normal speed catches */
      beep2(120, 0.34, 'sawtooth', 0.05, 3100);
      beep2(126, 0.34, 'sawtooth', 0.036, 3150);
      beep2(84, 0.32, 'square', 0.028, 1650, 0.01);
      beep2(46, 0.38, 'sine', 0.15, 440);
      noise2(0.36, 320, 0.1, 7600, 'bandpass', 0, 1.5);
      var ekF=[880,1210,1580,1980,2400], ekD=[0,0.11,0.19,0.25,0.3];
      for (var ek=0;ek<5;ek++) beep2(ekF[ek], 0.035, 'square', 0.026+ek*0.003, ekF[ek]*1.15, ekD[ek]);
      noise2(0.03, 7800, 0.15, 5200, 'highpass', 0.31, 0.7);
      beep2(3290, 0.42, 'sine', 0.03, 3120, 0.31);
      beep2(4930, 0.34, 'sine', 0.018, 4700, 0.31);
      /* dry, heavy re-lock thump: no echo on this one, time is back */
      thump2(112, 0.26, 0.46, 0.3);
      thump2(62, 0.34, 0.4, 0.31); }
    else if (name === 'cheatHalf') { /* trainer cheat half-way: dense success blips */
      var chF=[880,1175,1568,2093,1568,2093,2637];
      for (var ch=0;ch<chF.length;ch++) beep2(chF[ch], 0.07, 'square', 0.055, chF[ch], ch*0.055);
      beep2(3136, 0.16, 'triangle', 0.07, 3136, 0.4); }
    else if (name === 'cheatFull') { /* trainer cheat activated: full dense jingle + final chord */
      var cfF=[784,988,1175,1568,1175,1568,1976,2637,1976,2637,3136,3951];
      for (var cf=0;cf<cfF.length;cf++) beep2(cfF[cf], 0.08, 'square', 0.06, cfF[cf], cf*0.06);
      beep2(1568, 0.42, 'triangle', 0.16, 1568, 0.74);
      beep2(2093, 0.42, 'triangle', 0.14, 2093, 0.74);
      beep2(2637, 0.5, 'sine', 0.12, 2637, 0.74);
      thump2(98, 0.4, 0.4, 0.74); }
    else if (name === 'level') { beep2(523, 0.16, 'triangle', 0.22); beep2(659, 0.16, 'triangle', 0.22, null, 0.09); beep2(784, 0.24, 'triangle', 0.24, null, 0.18); }
    else if (name === 'awaken') { beep2(392, 0.5, 'sawtooth', 0.10, 1568);
      beep2(587, 0.42, 'square', 0.07, 2349, 0.07);
      beep2(880, 0.4, 'triangle', 0.16, 1760, 0.14);
      beep2(1319, 0.55, 'sine', 0.18, 2637, 0.22);
      thump2(64, 0.6, 0.65);
      noise2(0.5, 5200, 0.10, 900, 'bandpass', 0, 1.3);
      for (var aw=0;aw<4;aw++) beep2(1568, 0.07, 'square', 0.05, 1568, aw*0.11); }
    else if (name === 'evo') { beep2(392, 0.18, 'triangle', 0.26); beep2(587, 0.18, 'triangle', 0.26, null, 0.11); beep2(880, 0.22, 'triangle', 0.28, null, 0.22); beep2(1175, 0.36, 'sine', 0.24, null, 0.33); }
    else if (name === 'berserk') { beep2(196, 0.55, 'sawtooth', 0.17, 880); beep2(98, 0.55, 'triangle', 0.32, 440);
      beep2(147, 0.5, 'square', 0.1, 1175, 0.05); thump2(64, 0.55, 0.7); burst2(0.45, 700, 0.16, 2800);
      for (var al=0;al<3;al++) beep2(988, 0.09, 'square', 0.07, 988, al*0.13); }
    else if (name === 'berserkEnd') { beep2(660, 0.5, 'sawtooth', 0.1, 82);
      noise2(0.4, 1600, 0.09, 160, 'lowpass', 0, 0.7); thump2(58, 0.4, 0.42); }
    else if (name === 'armMantis') { noise2(0.22, 680, 0.12, 3100, 'bandpass', 0, 1.0);
      noise2(0.2, 5200, 0.2, 600, 'bandpass', 0.015, 1.8);
      noise2(0.2, 3400, 0.16, 400, 'bandpass', 0.06, 1.6);
      beep2(2600, 0.1, 'triangle', 0.06, 500); thump2(140, 0.16, 0.4); }
    else if (name === 'armWire') { beep2(2400, 0.28, 'sawtooth', 0.06, 300);
      noise2(0.24, 900, 0.09, 3800, 'bandpass', 0, 1.1);
      noise2(0.26, 6800, 0.14, 900, 'highpass', 0, 0.8);
      beep2(1200, 0.2, 'square', 0.04, 2400, 0.05); }
    else if (name === 'armGorilla') { thump2(72, 0.5, 0.8);
      noise2(0.42, 380, 0.36, 60, 'lowpass', 0, 0.5);
      burst2(0.14, 1800, 0.12, 300); }
    else if (name === 'armCannon') { beep2(300, 0.34, 'sawtooth', 0.07, 1500);
      thump2(88, 0.42, 0.7); noise2(0.3, 900, 0.3, 90, 'lowpass', 0, 0.6); }
    else if (name === 'reflect') { beep2(rand(1900,2400) * pitch, 0.12, 'triangle', 0.09, 700);
      noise2(0.1, 6200, 0.12, 1600, 'bandpass', 0, 2); }
    else if (name === 'maxtacAlarm') { /* sedative taskforce arrival —
         low sub-bass hum / buzz (底鳴蜂鳴) with an air-raid siren's
         slow rise-and-fall (空襲警報嗡嗡底鳴), kept down in the floor
         register: a drone rooted at 55Hz whose detuned harmonics beat
         against each other while the whole pitch swells up and sinks
         back twice, faint buzz harmonics on top, one heavy landing
         thump as they hit. No klaxon, no radio chirps. */
      var kpf = [1, 1.2, 1.42, 1.28, 1.05, 1.26, 1.08, 0.98]; /* siren swell */
      for (var kh = 0; kh < 7; kh++){
        var hd = 0.05 + kh * 0.34, hv = 0.11 + kh * 0.02; /* swell */
        var pf = kpf[kh], pn = kpf[kh + 1];
        beep2(55 * pf, 0.72, 'sine', hv, 55 * pn, hd);
        beep2(55.8 * pf, 0.72, 'sine', hv * 0.72, 55.8 * pn, hd); /* beating pair */
        beep2(110 * pf, 0.72, 'triangle', hv * 0.62, 110 * pn, hd);
        beep2(111.1 * pf, 0.72, 'triangle', hv * 0.4, 111.1 * pn, hd);
        beep2(165 * pf, 0.66, 'sawtooth', hv * 0.2, 165 * pn, hd); /* buzz body */
        beep2(220 * pf, 0.6, 'square', hv * 0.11, 220 * pn, hd);
        beep2(330 * pf, 0.52, 'sawtooth', hv * 0.055, 330 * pn, hd); /* buzz edge */
        if (kh % 2 === 0) thump2(46, 0.42, 0.34 + kh * 0.03, hd);
      }
      /* floor rumble under the hum, in segments so it stays present */
      noise2(0.95, 150, 0.13, 95, 'lowpass', 0.02, 0.5);
      noise2(0.95, 135, 0.15, 85, 'lowpass', 0.85, 0.5);
      noise2(0.9, 120, 0.16, 70, 'lowpass', 1.68, 0.5);
      thump2(52, 0.68, 0.62, 2.32);
      noise2(0.34, 420, 0.16, 80, 'lowpass', 2.32, 0.6); }
    else if (name === 'slotStop') { /* reel lock (v0.1.19): hard mechanical
         clunk + latch click + metallic ring; pitch climbs per reel so
         the third stop lands highest */
      thump2(168 * pitch, 0.16, 0.52);
      thump2(84 * pitch, 0.22, 0.42, 0.008);
      noise2(0.035, 7200, 0.16, 3200, 'highpass', 0, 0.7);
      noise2(0.07, 2600 * pitch, 0.14, 900, 'bandpass', 0.004, 1.4);
      noise2(0.1, 520, 0.18, 140, 'lowpass', 0, 0.6);
      beep2(1980 * pitch, 0.2, 'sine', 0.05, 1760 * pitch, 0.012);
      beep2(2970 * pitch, 0.14, 'sine', 0.032, 2640 * pitch, 0.018);
      beep2(1320 * pitch, 0.09, 'triangle', 0.09, 660 * pitch, 0.006); }
    else if (name === 'slotTease') { /* two down and paired: rising
         pinball blips over a held hum while the last reel hangs */
      var stF = [880, 1109, 1319, 1760];
      for (var st = 0; st < 4; st++)
        beep2(stF[st] * pitch, 0.09, 'square', 0.045, stF[st] * pitch, st * 0.09);
      beep2(440 * pitch, 0.42, 'sawtooth', 0.035, 880 * pitch, 0.02);
      thump2(98, 0.3, 0.3, 0.02); }
    else if (name === 'die') { beep2(294, 0.85, 'triangle', 0.3, 49); noise2(0.65, 600, 0.22, 70, 'lowpass', 0, 0.5); thump2(64, 0.7, 0.55); }
  }
  /* pre-render every SFX to a buffer in idle slices after first audio
     unlock — never on the combat main thread path */
  var SFX_DUR = { shoot:0.16, hit:0.2, crit:0.26, kill:0.34, boom:0.56, hurt:0.32,
    gem:0.18, zap:0.24, bladeWind:0.34, slash:0.32, slashHeavy:0.42, mantis:0.38, gun:0.3,
    mark:0.22, hackBoom:0.32, dash:0.26, sande:1.2, sandeReady:0.55, sandeEnd:0.85,
    level:0.52, awaken:0.92, evo:0.82, berserk:0.78, berserkEnd:0.62, cheatHalf:0.62, cheatFull:1.35,
    armMantis:0.38, armWire:0.4, armGorilla:0.58, armCannon:0.56, reflect:0.22, die:1.0,
    slotStop:0.36, slotTease:0.55, maxtacAlarm:2.85 };
  function scheduleSfxPrerender(){
    if (audio.rendering || !window.OfflineAudioContext || !audio.ctx) return;
    audio.rendering = true;
    var names = Object.keys(SFX_DUR), i = 0;
    function idle(fn){
      if (window.requestIdleCallback) requestIdleCallback(fn, { timeout:900 });
      else setTimeout(fn, 70);
    }
    function renderOne(name){
      return new Promise(function(resolve){
        try {
          var sr = Math.min(audio.ctx.sampleRate, 44100);
          var oc = new OfflineAudioContext(1, Math.ceil(sr * SFX_DUR[name]), sr);
          sfxRecipe(name, 1, oc, oc.destination, 0.01, makeNoiseBuffer(oc), false);
          oc.startRendering().then(function(buf){
            audio.buffers[name] = buf; resolve();
          }, function(){ resolve(); });
        } catch (e) { resolve(); }
      });
    }
    function step(){
      var jobs = [], end = Math.min(names.length, i + 2);
      for (; i < end; i++) jobs.push(renderOne(names[i]));
      Promise.all(jobs).then(function(){
        if (i < names.length) idle(step);
        else audio.rendering = false;
      });
    }
    idle(step);
  }
  function sfx(name, pitch) {
    pitch = pitch || 1;
    if (!audio.on || !audio.ctx) return;
    if (name === 'levelup') name = 'level';
    var now = performance.now();
    /* repeat sounds coalesce: same name inside its window is dropped */
    var throttle = SFX_THROTTLE[name] || 0;
    if (throttle && now - (audio.lastSfx[name] || 0) < throttle) return;
    if (name === 'shoot' || name === 'gun') {
      if (now - audio.lastShoot < (name === 'gun' ? 70 : 95)) return;
      audio.lastShoot = now;
    } else if (name === 'hit') {
      if (now - audio.lastHit < 60) return; audio.lastHit = now;
    } else if (name === 'gem') {
      if (now - audio.lastGem < 80) return; audio.lastGem = now;
    } else if (name === 'zap') {
      if (now - audio.lastZap < 90) return; audio.lastZap = now;
    } else if (name === 'slash' || name === 'slashHeavy' || name === 'mantis') {
      if (name === 'slash' && now - audio.lastSlash < 75) return;
      audio.lastSlash = now;
    }
    audio.lastSfx[name] = now;
    audio.curPrio = SFX_PRIO[name] || 1;
    var buf = audio.buffers[name];
    if (buf) {
      /* normal path: one buffer source + one pooled gain = one voice */
      var vol = sfxVoiceGate(audio.sfxGain, 1);
      if (!vol) return;
      var src = audio.ctx.createBufferSource(); src.buffer = buf;
      src.playbackRate.value = pitch * rand(0.97, 1.03);
      var g = acquireGain(); g.gain.setValueAtTime(vol, audio.ctx.currentTime);
      src.connect(g); g.connect(audio.sfxGain);
      src.onended = function(){ releaseNodes(g, null); voiceDone(); };
      src.start();
      return;
    }
    /* fallback until the buffer is rendered (first seconds after unlock) */
    sfxRecipe(name, pitch, audio.ctx, audio.sfxGain, audio.ctx.currentTime,
      audio.noiseBuf, true);
  }

  /* ---- Neural slow-time hum: a live low-frequency layer that runs for
     the WHOLE slow-time window (duration varies with cores / game speed,
     so it cannot be a pre-rendered buffer). Pitch glides down into the
     hum as time brakes; stopSandeHum fades it out as time snaps back.
     Peak gain is capped (~0.10 into the sfx bus, before the master
     limiter) and the music bus ducks underneath, so the layer reads
     clearly without stacking into clipping. Two more layers ride the
     same window: the feedback delay opens (sfx + muffled music echo
     and trail at 0.32s, repeats darkening), and a low pulse thumps
     嘟、嘟、嘟 on that same 0.32s grid, so each pulse's echo lands on
     the next beat and the sustain has a heartbeat. ---- */
  var sandeHum = null;
  function startSandeHum(){
    if (sandeHum || !audio.on || !audio.ctx || !audio.sfxGain) return;
    try {
      var ctx = audio.ctx, t = ctx.currentTime;
      var lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 240; lp.Q.value = 0.6;
      var g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.16, t + 0.42); /* low freq needs level to be felt */
      lp.connect(g); g.connect(audio.sfxGain);
      var nodes = [];
      [[42,'sine',0.68],[84,'triangle',0.34],[126,'sine',0.13]].forEach(function(spec){
        var o = ctx.createOscillator(), og = ctx.createGain();
        o.type = spec[1];
        o.frequency.setValueAtTime(spec[0] * 1.35, t);
        o.frequency.exponentialRampToValueAtTime(spec[0], t + 0.48);
        og.gain.value = spec[2];
        o.connect(og); og.connect(lp); o.start(t);
        nodes.push(o);
      });
      if (audio.noiseBuf){ /* frozen-air hiss under the hum */
        var ns = ctx.createBufferSource(); ns.buffer = audio.noiseBuf; ns.loop = true;
        var nf = ctx.createBiquadFilter(); nf.type = 'lowpass'; nf.frequency.value = 150;
        var ng = ctx.createGain(); ng.gain.value = 0.08;
        ns.connect(nf); nf.connect(ng); ng.connect(lp); ns.start(t);
        nodes.push(ns);
      }
      /* NO high shimmer layer: the old 2.5-5.5kHz resonance read as a
         siren/whistle over frozen time. Sustain is low-frequency only:
         sub drone + dark air + the 嘟嘟嘟 pulse below. */
      var lfo = ctx.createOscillator(), lfoG = ctx.createGain();
      lfo.type = 'sine'; lfo.frequency.value = 1.55; lfoG.gain.value = 0.02;
      lfo.connect(lfoG); lfoG.connect(g.gain); lfo.start(t);
      nodes.push(lfo);
      sandeHum = { gain:g, nodes:nodes };
      if (audio.musicGain && audio.appliedMusicGain >= 0)
        audio.musicGain.gain.setTargetAtTime(audio.appliedMusicGain * 0.22, t, 0.1);
      if (audio.musicFilter) /* world muffled and stretched underneath */
        audio.musicFilter.frequency.setTargetAtTime(360, t, 0.09); /* world muffled deep, no bright edge */
      /* open the delay: activation, pulses and combat sounds echo and
         trail; the muffled music smears behind them */
      if (audio.echoWet)
        audio.echoWet.gain.setTargetAtTime(0.45, t, 0.03);
      if (audio.sfxEchoSend)
        audio.sfxEchoSend.gain.setTargetAtTime(0.5, t, 0.03);
      if (audio.musicEchoSend)
        audio.musicEchoSend.gain.setTargetAtTime(0.32, t, 0.05);
      /* 嘟嘟嘟 low pulse on the delay grid: first beat lands one echo
         period after the activation hit, then keeps thumps (sine
         drop 86->40Hz + a low triangle harmonic so phone speakers still
         feel it). Scheduled on the audio clock, short lookahead so
         stopSandeHum can cut it cleanly at the snap-back. */
      var pulseGain = ctx.createGain(); pulseGain.gain.value = 1;
      pulseGain.connect(audio.sfxGain);
      var nextPulse = t + 0.32;
      function schedulePulse(pt){
        [[86, 40, 'sine', 0.34], [129, 62, 'triangle', 0.09]]
          .forEach(function(spec){
            var o = ctx.createOscillator(), og = ctx.createGain();
            o.type = spec[2];
            o.frequency.setValueAtTime(spec[0], pt);
            o.frequency.exponentialRampToValueAtTime(spec[1], pt + 0.2);
            og.gain.setValueAtTime(0.0001, pt);
            og.gain.exponentialRampToValueAtTime(spec[3], pt + 0.006);
            og.gain.exponentialRampToValueAtTime(0.0001, pt + 0.24);
            o.connect(og); og.connect(pulseGain);
            o.start(pt); o.stop(pt + 0.28);
          });
      }
      sandeHum.pulseGain = pulseGain;
      sandeHum.pulseTimer = setInterval(function(){
        if (!sandeHum) return;
        while (nextPulse < ctx.currentTime + 0.14){
          schedulePulse(nextPulse);
          nextPulse += 0.32;
        }
      }, 70);
    } catch (e) {
      if (sandeHum && sandeHum.pulseTimer) clearInterval(sandeHum.pulseTimer);
      sandeHum = null;
    }
  }
  function stopSandeHum(){
    if (!sandeHum) return;
    var hum = sandeHum; sandeHum = null;
    try {
      var t = audio.ctx.currentTime;
      if (hum.pulseTimer) clearInterval(hum.pulseTimer);
      if (hum.pulseGain){ /* kill any pulse already scheduled ahead */
        hum.pulseGain.gain.cancelScheduledValues(t);
        hum.pulseGain.gain.setTargetAtTime(0.0001, t, 0.02);
      }
      hum.gain.gain.cancelScheduledValues(t);
      hum.gain.gain.setTargetAtTime(0.0001, t, 0.055);
      hum.nodes.forEach(function(n){ try { n.stop(t + 0.32); } catch (e) {} });
      setTimeout(function(){
        try { hum.gain.disconnect(); } catch (e) {}
        if (hum.pulseGain) try { hum.pulseGain.disconnect(); } catch (e) {}
      }, 450);
      /* close the delay sends: no new echoes, the repeats already in
         the loop decay and darken under the dry snap-back hit. If
         sfx was just muted, cut the wet tail too instead of letting
         it ring into the menu. */
      if (audio.sfxEchoSend)
        audio.sfxEchoSend.gain.setTargetAtTime(0, t, 0.04);
      if (audio.musicEchoSend)
        audio.musicEchoSend.gain.setTargetAtTime(0, t, 0.04);
      if (!audio.on && audio.echoWet)
        audio.echoWet.gain.setTargetAtTime(0.0001, t, 0.03);
      if (audio.musicGain && audio.appliedMusicGain >= 0)
        audio.musicGain.gain.setTargetAtTime(audio.appliedMusicGain, t, 0.06);
      if (audio.musicFilter) /* snap the world back into focus */
        audio.musicFilter.frequency.setTargetAtTime(18000, t, 0.045);
    } catch (e) {}
  }
  function pulseSandeBtn(){
    var btn = $('dashBtn'); if (!btn) return;
    btn.classList.remove('readyPop'); void btn.offsetWidth;
    btn.classList.add('readyPop');
    setTimeout(function(){ btn.classList.remove('readyPop'); }, 500);
  }

  /* ---- original dark synthwave / lo-fi jazz score (synthesised) ----
     Direction: neon-night synthwave with a lo-fi, jazz-sample feel —
     extended 9th/maj7 chords on a Rhodes-like EP, heavy sub bass line,
     retro drum machine with swung hats, vinyl crackle in the menu.
     Menu = relaxed half-time groove. Combat adds drive layers;
     berserk / boss adds tempo + density. All original, no samples. */
  var CHORDS = [
    { root:38, tones:[53,57,60,64] },  /* Dm9    */
    { root:38, tones:[53,57,60,64] },  /* Dm9    */
    { root:34, tones:[50,53,57,60] },  /* Bbmaj7 */
    { root:33, tones:[49,52,55,58] },  /* A7#5   */
    { root:38, tones:[53,57,60,64] },  /* Dm9    */
    { root:29, tones:[53,57,60,64] },  /* Fmaj9  */
    { root:31, tones:[50,53,57,62] },  /* Gm9    */
    { root:33, tones:[49,52,55,61] }   /* A7#9   */
  ];
  function mtof(m) { return 440 * Math.pow(2, (m - 69) / 12); }
  function musicIntensity() {
    if (!G || G.state !== 'playing') return 0;
    if (G.player.berserk > 0 || (G.boss && !G.boss.dead) || G.t >= 600) return 2; /* 10:00+ taskforce hunt = full drive */
    return 1;
  }
  /* per-scene BGM (v0.1.10): menu + each stage gets its own track —
     key, tempo, swing, bass line, drum pattern and signature layer
     all differ, sharing only the chord/hook DNA so the game still
     sounds like one world. Pause / level-up keep the stage track at
     the relaxed arrangement; leaving to the menu returns to menu. */
  var MUSIC_TRACKS = {
    /* menu = main-screen WAITING track: Blade Runner analog
       electronics meets a 2077-opening industrial pulse — original
       composition, no copied melody. C minor at 80 BPM, no swing:
       huge detuned CS-style pad swells breathing through a slow-LFO
       filter, a resonant 16th-note sequencer arpeggio (the tech
       pulse), distorted bass on the 8ths, deep half-time electronic
       kick, sparse metallic hits, rain wash, and a lone detuned-saw
       lead holding long notes with dotted echoes (MENU_LEAD below).
       Shares nothing with the level-up / pause relaxed groove (key,
       tempo, instruments all differ), so the two cannot be confused.
       The current combat score is stage 1; later stages get hotter. */
    menu:      { bpm:80,  tr:0,  swing:0, layer:'blade',
      bass:[0,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1],
      kick:[], snare:[],
      chords:[
        { root:36, tones:[48,51,55,58,62] },  /* Cm9    */
        { root:36, tones:[48,51,55,58,62] },  /* Cm9    */
        { root:32, tones:[44,48,51,55,58] },  /* Abmaj9 */
        { root:39, tones:[46,51,55,58,62] },  /* Ebmaj9 */
        { root:41, tones:[44,48,51,55,58] },  /* Fm9    */
        { root:32, tones:[44,48,51,55,58] },  /* Abmaj9 */
        { root:36, tones:[48,51,55,58,62] },  /* Cm9    */
        { root:43, tones:[47,51,53,58] }      /* G7#5   */
      ] },
    sanchong:  { bpm:122, tr:0,  swing:0.09, layer:'market', heat:0,
      bass:[0,-1,0,0,-1,0,-1,7,0,-1,3,-1,0,5,-1,10],
      kick:[0,7,10], snare:[4,12] },
    corp:      { bpm:128, tr:3,  swing:0.03, layer:'metal', heat:1,
      bass:[0,0,-1,0,0,-1,0,0,-1,0,0,-1,3,-1,5,7],
      kick:[0,4,8,12], snare:[4,12] },
    blackwall: { bpm:134, tr:-2, swing:0.12, layer:'glitch', heat:2,
      bass:[0,-1,-1,0,-1,6,-1,-1,0,-1,-1,10,-1,3,-1,1],
      kick:[0,10,14], snare:[8] },
    endless:   { bpm:142, tr:-4, swing:0.06, layer:'alarm', heat:3,
      bass:[0,0,12,0,0,10,0,0,12,0,0,10,7,5,3,1],
      kick:[0,6,8,14], snare:[4,12] }
  };
  function musicScene(){
    /* main screen always gets the waiting track, even if a finished
       or paused run object is still around */
    var so = document.getElementById('startOverlay');
    if (so && so.classList.contains('open')) return 'menu';
    if (!G || G.state === 'over' || !G.stage) return 'menu';
    return MUSIC_TRACKS[G.stage.id] ? G.stage.id : 'sanchong';
  }
  /* Auditioned file tracks (Black's pick): A「Neon Rain」= main-screen
     waiting BGM, B「2077 Opening Industrial」= 黑牆之外 (endless) BGM.
     The exact audition mp3s loop as plain media elements — NOT routed
     through WebAudio. The first version used createMediaElementSource
     into the music bus and only called play() from the 50ms scheduler
     interval: on phones that combination stays silent (media-element
     source output is unreliable on mobile Safari, and play() outside
     a gesture handler gets rejected), so 首頁 and 黑牆之外 had no
     music while the synth stages played fine. Direct playback with
     element.volume keeps the music toggle, volume slider and the
     endless pause/level-up duck; only the 神經緩時 lowpass muffle no
     longer applies to these two tracks (playbackRate still follows
     game speed). If a file cannot load at all (404 / decode), the
     scene falls back to its synth track instead of silence.
     Announced in v0.1.13; still silent for Black after that, so
     v0.1.14 hardens the two holes that version left:
     (1) single-file exports inline the mp3s as
     data:application/octet-stream;base64 — several mobile browsers
     refuse to decode a media element whose data URI is not an audio
     MIME type, and the element then stalls without ever firing
     'error', so the synth fallback never engaged and the scene was
     simply silent. The MIME is rewritten to audio/mpeg at runtime.
     (2) a watchdog: if the wanted track is still not actually
     playing a few seconds after the first gesture (stalled load,
     rejected play(), undecodable source), the scene drops to its
     synth track instead of silence, and switches back to the file
     track if it later becomes playable. */
  var FILE_BGM = {
    menu:    { src:window.__BGM[0]+window.__BGM[1],    comp:1.15, el:null, lastTry:0, failed:false, wantSince:0, watchdogFailed:false },
    endless: { src:window.__BGM[2]+window.__BGM[3], comp:1.7,  el:null, lastTry:0, failed:false, wantSince:0, watchdogFailed:false }
  };
  Object.keys(FILE_BGM).forEach(function(k){
    var f = FILE_BGM[k];
    f.src = f.src.replace(/^data:application\/octet-stream;/i,
      'data:audio/mpeg;');
    f.cands = assetCandidates(f.src); f.candIdx = 0;
    f.el = new Audio();
    f.el.loop = true; f.el.preload = 'auto';
    f.el.id = k === 'menu' ? 'bgmMenu' : 'bgmEndless';
    f.el.setAttribute('aria-hidden', 'true');
    f.el.style.display = 'none';
    if ('preservesPitch' in f.el) f.el.preservesPitch = true;
    f.el.addEventListener('error', function(){
      /* plain relative path can resolve one level too high on shared
         links (same trap as the home background): try the next
         candidate, and only give up — to the synth fallback — when
         every candidate failed */
      f.candIdx++;
      if (f.candIdx < f.cands.length) {
        f.el.src = f.cands[f.candIdx]; f.el.load();
        if (audio.gestureSeen) kickFileBgm();
      } else {
        f.failed = true;
        document.documentElement.dataset.bgmFile = 'synth-fallback';
      }
    });
    /* a watchdog-failed track that later becomes playable (slow
       network finally buffered) takes its scene back from the synth */
    f.el.addEventListener('canplay', function(){
      if (f.failed && f.watchdogFailed) {
        f.failed = false; f.watchdogFailed = false; f.wantSince = 0;
        if (audio.gestureSeen) kickFileBgm();
      }
    });
    f.el.addEventListener('playing', function(){ f.wantSince = 0; });
    f.el.src = f.cands[0];
    if (document.body) document.body.appendChild(f.el);
  });
  function syncFileBgm(scene, inten, speedMul){
    var cur = FILE_BGM[scene] || null;
    Object.keys(FILE_BGM).forEach(function(k){
      var f = FILE_BGM[k];
      if (f !== cur) {
        f.wantSince = 0;
        if (!f.el.paused) { f.el.pause(); f.el.currentTime = 0; }
      }
    });
    if (!cur) return false;
    if (cur.failed) return false; /* synth track takes over, never silence */
    if (!audio.musicOn || audio.musicVol <= 0 || document.hidden) {
      cur.wantSince = 0;
      if (!cur.el.paused) cur.el.pause();
      document.documentElement.dataset.bgmFile = scene;
      return true;
    }
    /* match the old music-bus levels: menu sat at musicVol*0.58,
       combat at musicVol*0.34, each times the track compensation;
       endless pause / level-up (inten 0) ducks under the choice UI */
    var want = audio.musicVol * (scene === 'menu' ? 0.58 : 0.34) * cur.comp *
      (scene === 'endless' && inten === 0 ? 0.55 : 1);
    cur.el.volume = clamp(want, 0, 1);
    cur.el.playbackRate = (scene === 'endless' && inten > 0) ? speedMul : 1;
    /* never attempt play() before the first gesture — browsers reject
       it and log errors; unlockAudio kicks us inside the gesture */
    if (audio.gestureSeen && cur.el.paused &&
        Date.now() - cur.lastTry > 500) {
      cur.lastTry = Date.now();
      var pr = cur.el.play();
      if (pr && pr.catch) pr.catch(function(err){
        /* undecodable source (wrong-MIME data URI, corrupt file):
           drop to the synth track now instead of retrying silence.
           NotAllowedError just means "wait for the next gesture" —
           unlockAudio re-kicks inside every tap. */
        if (err && err.name === 'NotSupportedError') {
          cur.failed = true; cur.watchdogFailed = true;
          document.documentElement.dataset.bgmFile = 'synth-fallback';
        }
      });
    }
    /* watchdog (v0.1.14): a stalled / undecodable element may never
       fire 'error' and its play() promise may never settle — without
       this, syncFileBgm keeps returning true, the synth scheduler
       stays suppressed, and the scene is silent forever. If the
       wanted track is not actually playing 4s after the gesture,
       hand the scene to the synth track; 'canplay' hands it back. */
    if (audio.gestureSeen) {
      if (!cur.el.paused && cur.el.readyState >= 2) {
        cur.wantSince = 0;
      } else if (!cur.wantSince) {
        cur.wantSince = Date.now();
      } else if (Date.now() - cur.wantSince > 4000 &&
                 cur.el.readyState < 2) {
        cur.failed = true; cur.watchdogFailed = true; cur.wantSince = 0;
        document.documentElement.dataset.bgmFile = 'synth-fallback';
        return false; /* synth track plays this scene, never silence */
      }
    }
    document.documentElement.dataset.bgmFile = scene;
    return true;
  }
  /* start/switch the file track for the current scene right now —
     called from unlockAudio so play() runs inside the tap handler,
     and on a slow backup interval so scene switches still land even
     if the WebAudio scheduler never started */
  function kickFileBgm(){
    var inten = musicIntensity();
    syncFileBgm(musicScene(), inten, inten > 0 ? perf.speed : 1);
  }
  setInterval(function(){ if (audio.gestureSeen) kickFileBgm(); }, 400);
  function kick(t, vol) {
    tone(152, 0.24, 'sine', vol, 38, t, audio.musicGain, 0);
    tone(58, 0.2, 'sine', vol * 0.55, 34, t, audio.musicGain, 0);
    noiseHit(0.028, 3600, vol * 0.14, 1500, 'bandpass', t, audio.musicGain, 0.9);
  }
  function hat(t, vol, open) {
    noiseHit(open ? 0.16 : 0.04, 8200, vol, 5600, 'highpass', t, audio.musicGain, 0.8);
    if (open) tone(6200, 0.1, 'square', vol * 0.16, 5900, t, audio.musicGain, 9000);
  }
  function metalHit(t, vol, base) {
    /* inharmonic metallic percussion: filtered noise + clang partials */
    noiseHit(0.1, base * 2.4, vol, base * 1.4, 'bandpass', t, audio.musicGain, 7);
    tone(base * 1.31, 0.14, 'square', vol * 0.32, base * 1.28, t, audio.musicGain, 6500);
    tone(base * 2.76, 0.09, 'square', vol * 0.18, base * 2.7, t, audio.musicGain, 8000);
    tone(base * 4.16, 0.05, 'square', vol * 0.1, null, t, audio.musicGain, 9000);
  }
  function snare(t, vol) {
    noiseHit(0.16, 1900, vol, 850, 'bandpass', t, audio.musicGain, 0.9);
    noiseHit(0.1, 5200, vol * 0.5, 2600, 'highpass', t, audio.musicGain, 0.8);
    tone(192, 0.1, 'triangle', vol * 0.6, 112, t, audio.musicGain, 0);
    metalHit(t, vol * 0.34, 940);
  }
  function distNote(midi, t, dur, vol, hiCut, loCut, type) {
    if (!audio.ctx || !audio.distIn) return;
    /* shared waveshaper -> lowpass chain (built once in ensureAudio);
       per note only two oscillators + one pooled gain. The shared
       filter cutoff follows the note brightness instead of a private
       filter sweep per note. */
    var c = audio.ctx, f = mtof(midi);
    audio.distFilter.frequency.setTargetAtTime(hiCut, t, 0.012);
    var g = acquireGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t + 0.007);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    g.connect(audio.distIn);
    var left = 2;
    [0, -6].forEach(function (det) {
      var o = c.createOscillator(); o.type = type || 'sawtooth';
      o.frequency.value = f; o.detune.value = det;
      o.connect(g);
      o.onended = function(){ if (--left === 0) releaseNodes(g, null); };
      o.start(t); o.stop(t + dur + 0.03);
    });
  }
  function bassNote(midi, t, dur, vol) {
    /* distorted saw riff + clean sub underneath */
    distNote(midi, t, dur, vol, 1250, 240, 'sawtooth');
    tone(mtof(midi), dur, 'sine', vol * 0.85, null, t, audio.musicGain, 0);
  }
  function riffNote(midi, t, dur, vol) {
    distNote(midi, t, dur, vol, 2100, 480, 'sawtooth');
  }
  function padTone(freq, t, dur, vol, detune) {
    if (!audio.ctx || !audio.padIn) return;
    var o = audio.ctx.createOscillator(), g = acquireGain();
    o.type = 'sawtooth'; o.frequency.value = freq; o.detune.value = detune || 0;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + Math.min(0.9, dur * 0.34));
    g.gain.setValueAtTime(vol, t + dur * 0.7);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(audio.padIn);
    o.onended = function(){ releaseNodes(g, null); };
    o.start(t); o.stop(t + dur + 0.05);
  }
  function alarmStab(root, t, vol, stepDur) {
    /* alarm-synth minor stab, pitch sagging, dotted echo tail */
    [12, 15, 19].forEach(function (iv) {
      var f = mtof(root + iv);
      tone(f, 0.24, 'sawtooth', vol, f * 0.965, t, audio.alarmIn, 0);
      tone(f * 1.003, 0.24, 'sawtooth', vol * 0.6, f * 0.968, t, audio.alarmIn, 0);
    });
    if (stepDur) {
      alarmStabEcho(root, t + stepDur * 3, vol * 0.42);
      alarmStabEcho(root, t + stepDur * 6, vol * 0.18);
    }
  }
  function alarmStabEcho(root, t, vol) {
    [12, 15, 19].forEach(function (iv) {
      var f = mtof(root + iv);
      tone(f, 0.16, 'sawtooth', vol, f * 0.97, t, audio.alarmIn, 0);
    });
  }
  function leadNote(midi, t, dur, vol, stepDur) {
    var f = mtof(midi);
    tone(f, dur, 'sawtooth', vol, f * 0.995, t, audio.leadIn, 0);
    tone(f / 2, dur, 'square', vol * 0.4, null, t, audio.leadIn, 0);
    if (stepDur) {
      tone(f, dur * 0.7, 'sawtooth', vol * 0.38, null, t + stepDur * 3, audio.leadIn, 0);
      tone(f, dur * 0.5, 'sawtooth', vol * 0.16, null, t + stepDur * 6, audio.leadIn, 0);
    }
  }
  function glitchTick(t, vol, seed) {
    var f = 1400 + hash2(seed, 7) * 4200;
    noiseHit(0.035, f, vol, f * 0.4, 'bandpass', t, audio.musicGain, 6);
    tone(f * 0.8, 0.045, 'square', vol * 0.55, f * 0.22, t, audio.alarmIn, 0);
  }
  function epStab(tones, t, vol, dur){
    /* Rhodes-like jazz chord: triangle body + sine tine, soft attack */
    for (var i = 0; i < tones.length; i++){
      var f = mtof(tones[i]);
      tone(f, dur, 'triangle', vol, null, t, audio.leadIn, 0);
      tone(f * 2, dur * 0.5, 'sine', vol * 0.32, null, t, audio.leadIn, 0);
      tone(f * 1.003, dur, 'sine', vol * 0.5, null, t, audio.leadIn, 0);
    }
  }
  function vinylCrackle(t, seed){
    if (hash2(seed, 31) > 0.42) return;
    noiseHit(0.012, 3800 + hash2(seed, 7) * 3200, 0.016, 2400,
      'highpass', t + hash2(seed, 13) * 0.05, audio.musicGain, 0.7);
  }
  /* ---- main-screen waiting track voices ----
     Blade Runner analog electronics + 2077-opening industrial pulse,
     original composition. CS-style detuned pad swell, resonant
     sequencer arpeggio, distorted bass pulse, lone saw lead. */
  var MENU_LEAD = [ /* sparse long-note lead phrase, absolute MIDI;
                       value = [midi, lengthInSteps] */
    {},
    { 0:[67,12] },              /* G4 held            */
    { 8:[70,8] },               /* Bb4                */
    { 0:[75,10], 12:[74,4] },   /* Eb5 ... D5         */
    {},
    { 0:[72,12] },              /* C5 held            */
    { 8:[70,8] },               /* Bb4                */
    { 0:[71,14] }               /* B4 -> resolves to C */
  ];
  /* sequencer arpeggio: indices into the chord-tone pool, one per 16th */
  var MENU_SEQ = [0,2,4,2, 1,2,4,2, 0,2,5,2, 3,2,4,2];
  function csPadTone(freq, t, dur, vol){
    /* one chord tone = two saws detuned ±9 cents, slow swell in,
       through the breathing csPadIn filter — the analog pad wash */
    if (!audio.ctx || !audio.csPadIn) return;
    var g = acquireGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol),
      t + Math.min(1.6, dur * 0.42));
    g.gain.setValueAtTime(Math.max(0.0002, vol), t + dur * 0.74);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    g.connect(audio.csPadIn);
    var left = 2;
    [-9, 9].forEach(function(det){
      var o = audio.ctx.createOscillator();
      o.type = 'sawtooth'; o.frequency.value = freq; o.detune.value = det;
      o.connect(g);
      o.onended = function(){ if (--left === 0) releaseNodes(g, null); };
      o.start(t); o.stop(t + dur + 0.05);
    });
  }
  function seqNote(midi, t, stepDur, vol, accent){
    /* short resonant saw blip; accents open the shared filter wider */
    if (!audio.ctx || !audio.seqIn) return;
    audio.seqIn.frequency.setTargetAtTime(accent ? 3400 : 1700, t, 0.008);
    var f = mtof(midi), dur = stepDur * 0.92;
    var o = audio.ctx.createOscillator(), g = acquireGain();
    o.type = 'sawtooth'; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(audio.seqIn);
    o.onended = function(){ releaseNodes(g, null); };
    o.start(t); o.stop(t + dur + 0.03);
    if (accent) tone(f * 2, dur * 0.6, 'square', vol * 0.3, null, t,
      audio.seqIn, 0);
  }
  function bladeLead(midi, t, dur, vol, stepDur){
    /* lone detuned-saw lead, slow attack, dotted echoes into the rain */
    if (!audio.ctx) return;
    var f = mtof(midi);
    [-6, 6].forEach(function(det){
      var o = audio.ctx.createOscillator(), g = acquireGain();
      o.type = 'sawtooth'; o.frequency.value = f; o.detune.value = det;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t + 0.22);
      g.gain.setValueAtTime(Math.max(0.0002, vol), t + dur * 0.7);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(audio.leadIn);
      o.onended = function(){ releaseNodes(g, null); };
      o.start(t); o.stop(t + dur + 0.05);
    });
    tone(f, dur * 0.55, 'sawtooth', vol * 0.32, null, t + stepDur * 3,
      audio.leadIn, 0);
    tone(f, dur * 0.4, 'sawtooth', vol * 0.15, null, t + stepDur * 6,
      audio.leadIn, 0);
  }
  /* the hook: one simple, hummable motif shared by menu and combat —
     D-F-A-G-F-E-D over two bars, answer phrase ends on the leading tone.
     Bars 3/7 displace it by one 16th (rhythm slips, 失序) and a gaudy
     detuned 花車 brass stab + night-market noise swell crash in:
     Katana-ZERO cold underneath, Taiwan street heat on top. */
  var HOOK_A = { steps:[0,3,6,8,11,14], notes:[24,27,31,29,27,24] };
  var HOOK_B = { steps:[0,3,6,10,12,14], notes:[24,27,29,27,25,24] };
  function hookNote(midi, t, dur, vol, inten, stepDur){
    var f = mtof(midi);
    if (inten === 0){
      tone(f, dur, 'triangle', vol, null, t, audio.leadIn, 0);
      tone(f * 2, dur * 0.4, 'sine', vol * 0.3, null, t, audio.leadIn, 0);
    } else {
      tone(f, dur, 'sawtooth', vol, f * 0.995, t, audio.leadIn, 0);
      tone(f * 1.006, dur, 'square', vol * (inten === 2 ? 0.55 : 0.34),
        f * 1.006 * 0.99, t, audio.leadIn, 0);
      if (stepDur) tone(f, dur * 0.6, 'sawtooth', vol * 0.3, null,
        t + stepDur * 3, audio.leadIn, 0);
    }
  }
  function chaosStab(root, t, vol){
    /* gaudy detuned synth-brass: major-third clash over the minor key,
       pitch sagging like a parade float speaker */
    [16, 19, 24].forEach(function(iv){
      var f = mtof(root + iv);
      tone(f, 0.22, 'sawtooth', vol, f * 0.94, t, audio.alarmIn, 0);
      tone(f * 1.008, 0.22, 'square', vol * 0.6, f * 1.008 * 0.94, t, audio.alarmIn, 0);
    });
  }
  function marketNoise(t, dur, vol, seed){
    /* distant night-market crowd / loudspeaker wash, pressed into the mix */
    noiseHit(dur, 750 + hash2(seed, 3) * 500, vol, 1500,
      'bandpass', t, audio.musicGain, 1.6);
    noiseHit(dur * 0.7, 2100, vol * 0.5, 900,
      'bandpass', t + dur * 0.2, audio.musicGain, 2.2);
  }
  function scheduleStep(step, t, inten, stepDur, track) {
    track = track || MUSIC_TRACKS.menu;
    var bar = Math.floor(step / 16) % 8, s16 = step % 16;
    var ch0 = (track.chords || CHORDS)[bar];
    var ch = { root:ch0.root + track.tr,
      tones:ch0.tones.map(function(n){ return n + track.tr; }) };
    var hookBase = 38 + track.tr;
    var lite = perf.level === 0, mid = perf.level <= 1;
    var barDur = stepDur * 16;
    if (track.layer === 'blade') {
      /* MAIN-SCREEN WAITING TRACK — handled before every
         shared layer and returned early, at ANY intensity, so the
         menu can never fall through into the stage arrangement that
         level-up / pause use. C minor, 80 BPM, no swing: CS-style
         pad swell + resonant sequencer arpeggio + distorted bass
         pulse + half-time electronic kick + metallic hits + rain,
         lone saw lead on long notes. Original composition. */
      var arc = bar === 0 ? 0.55 : (bar < 4 ? 0.8 : 1); /* loop builds */
      if (s16 === 0) {
        for (var ci2 = 0; ci2 < ch.tones.length; ci2++)
          csPadTone(mtof(ch.tones[ci2]), t, barDur * 1.1, 0.026);
        tone(mtof(ch.root), barDur * 1.05, 'sine', 0.11, null, t,
          audio.musicGain, 0); /* deep analog sub under the pad */
        noiseHit(barDur * 1.05, 720, 0.005, 520, 'bandpass', t,
          audio.musicGain, 0.55); /* rain wash */
        noiseHit(barDur * 1.05, 4300, 0.002, 3400, 'highpass', t,
          audio.musicGain, 0.7);
      }
      /* sequencer arpeggio over the chord tones, accent on quarters */
      var pool = ch.tones.concat([ch.tones[0] + 12]);
      var seqMidi = pool[MENU_SEQ[s16] % pool.length] + 12;
      seqNote(seqMidi, t, stepDur,
        (s16 % 4 === 0 ? 0.052 : 0.03) * arc, s16 % 4 === 0);
      /* distorted bass pulse on the 8ths (2077-opening pressure) */
      if (s16 % 2 === 0)
        bassNote(ch.root + (s16 === 14 ? 10 : 0), t, stepDur * 1.7,
          (s16 % 4 === 0 ? 0.17 : 0.12) * arc);
      /* half-time electronic kick + quiet tech ticks, no snare */
      if (s16 === 0 || s16 === 8) kick(t, 0.34 * arc);
      if (s16 === 14 && bar >= 4) kick(t, 0.2);
      if (s16 === 4 || s16 === 12) hat(t, 0.014 * arc, false);
      /* sparse industrial metal hit, second half of the loop */
      if (!lite && bar >= 4 && s16 === 12)
        metalHit(t, 0.032, bar % 2 ? 980 : 740);
      /* HUD blips at phrase ends — the tech surface waking up */
      if ((bar === 3 || bar === 7) && s16 === 14) {
        tone(1568, 0.07, 'square', 0.014, null, t, audio.leadIn, 0);
        tone(2093, 0.09, 'square', 0.012, null, t + stepDur, audio.leadIn, 0);
      }
      var lead = MENU_LEAD[bar][s16];
      if (lead) bladeLead(lead[0], t, stepDur * lead[1], 0.042, stepDur);
      return;
    }
    if (s16 % 2 === 1) t += stepDur * track.swing;
    if (s16 === 0) {
      for (var i = 0; i < ch.tones.length; i++) {
        var f = mtof(ch.tones[i] - 12);
        padTone(f, t, barDur * 1.06, inten === 0 ? 0.034 : 0.022, -7);
        padTone(f, t, barDur * 1.06, inten === 0 ? 0.034 : 0.022, 7);
      }
    }
    if (inten === 0) {
      vinylCrackle(t, step);
      if (s16 === 0 || s16 === 7 || s16 === 10)
        epStab(ch.tones, t, s16 === 0 ? 0.052 : 0.04, stepDur * (s16 === 10 ? 5 : 3.4));
      if (s16 === 0) bassNote(ch.root, t, stepDur * 6.5, 0.2);
      if (s16 === 10) bassNote(ch.root + 7, t, stepDur * 3.4, 0.13);
      if (s16 === 14 && bar % 2 === 1) bassNote(ch.root + 10, t, stepDur * 1.8, 0.1);
      if (track.kick.indexOf(s16) >= 0) kick(t, 0.3);
      if (track.snare.indexOf(s16) >= 0) snare(t, 0.09);
      if (s16 % 4 === 2) hat(t, 0.022, s16 === 14);
      if (!lite && s16 % 2 === 1 && bar % 2 === 1) hat(t, 0.01, false);
      var hookM = bar % 2 === 0 ? (track.hookA || HOOK_A) : (track.hookB || HOOK_B);
      var shiftM = (bar === 3 || bar === 7) ? 1 : 0;
      var mi = hookM.steps.indexOf(s16 - shiftM);
      if (mi >= 0)
        hookNote(hookBase + hookM.notes[mi], t, stepDur * 3.4, 0.04, 0, stepDur);
      if (bar === 7 && s16 === 14) chaosStab(hookBase, t, 0.02);
      if (!lite && track.layer === 'market' && bar % 4 === 2 && s16 === 12)
        marketNoise(t, stepDur * 6, 0.012, step);
      return;
    }
    var bassPat = (bar === 7 && track.layer === 'market')
      ? [0,-1,0,-1, 0,-1,10,-1, 12,-1,10,7, 5,3,1,0]
      : track.bass;
    if (bassPat[s16] >= 0)
      bassNote(ch.root + bassPat[s16], t, stepDur * 1.5,
        (s16 % 4 === 0 ? 0.3 : 0.21) + (inten === 2 ? 0.04 : 0));
    if (s16 === 0 || s16 === 7 || (inten === 2 && s16 === 10))
      epStab(ch.tones, t, inten === 2 ? 0.05 : 0.042, stepDur * 3.2);
    if (track.kick.indexOf(s16) >= 0 || (inten === 2 && (s16 === 4 || s16 === 14)))
      kick(t, inten === 2 ? 0.58 : 0.52);
    if (track.snare.indexOf(s16) >= 0) snare(t, inten === 2 ? 0.23 : 0.2);
    if (bar === 7 && s16 >= 12 && inten === 2)
      snare(t, 0.08 + (s16 - 12) * 0.04);
    if (!lite || s16 % 2 === 0)
      hat(t, (s16 % 4 === 2 ? 0.055 : (s16 % 2 === 0 ? 0.036 : 0.02)) *
        (1 + (track.heat || 0) * 0.16), s16 === 14);
    if ((track.heat || 0) >= 1 && s16 === 14) kick(t, 0.42);
    if ((track.heat || 0) >= 2 && s16 === 15) snare(t, 0.1);
    if ((track.heat || 0) >= 3 && s16 === 6) snare(t, 0.12);
    if (s16 === 0 && bar % 2 === 0) hat(t, 0.09, true);
    var hook = bar % 2 === 0 ? (track.hookA || HOOK_A) : (track.hookB || HOOK_B);
    var shift = (bar === 3 || bar === 7) ? 1 : 0;
    var li = hook.steps.indexOf(s16 - shift);
    if (li >= 0){
      hookNote(hookBase + hook.notes[li] + (inten === 2 && bar >= 6 ? 12 : 0),
        t, stepDur * 2.8, inten === 2 ? 0.062 : 0.052, inten, lite ? 0 : stepDur);
      /* 花車 ornament: quick grace-note flick before the downbeat notes */
      if (!lite && (li === 2 || li === 5))
        hookNote(hookBase + hook.notes[li] + 3, t - stepDur * 0.5, stepDur * 0.5,
          0.026, inten, 0);
    }
    if ((bar === 3 || bar === 7) && s16 === 14)
      chaosStab(hookBase, t, inten === 2 ? 0.045 : 0.034);
    /* signature layer per stage */
    if (!lite && track.layer === 'market'){
      if (inten === 2 && bar % 4 === 2 && s16 === 12)
        marketNoise(t, stepDur * 6, 0.016, step);
      if (inten === 2 && bar === 7 && s16 === 8)
        noiseHit(stepDur * 8, 620, 0.045, 4800, 'bandpass', t, audio.musicGain, 2.4);
    } else if (!lite && track.layer === 'metal'){
      /* corporate glass/metal percussion on the offbeats */
      if (s16 === 6 || s16 === 14) metalHit(t, 0.05, bar % 2 ? 1180 : 880);
      if (bar % 4 === 3 && s16 === 12) metalHit(t, 0.07, 660);
    } else if (!lite && track.layer === 'glitch'){
      if (s16 === 3 || s16 === 11) glitchTick(t, 0.035, step);
      if (bar % 2 === 1 && s16 === 0) alarmStab(ch.root, t, 0.028, stepDur);
    } else if (!lite && track.layer === 'alarm'){
      if (bar % 2 === 0 && s16 === 0) alarmStab(ch.root, t, 0.04, stepDur);
      if (s16 === 7 || s16 === 15) glitchTick(t, 0.03, step);
    }
  }
  function musicScheduler() {
    if (!audio.ctx) return;
    var nowT = audio.ctx.currentTime;
    /* Scene switch is IMMEDIATE (v0.1.12): the old bar-line switch let
       the previous track keep playing for up to a whole bar after
       returning to the main screen — at menu tempo that is seconds of
       the level-up groove on the home screen, i.e. "主畫面音樂還是一樣".
       Now entering the menu starts the waiting track from bar 1 at
       once (only notes already queued inside the 0.22s lookahead ring
       out), and entering a stage starts that stage's track at once.
       Tracked even while music is off / tab hidden, so unmuting never
       resumes the wrong scene's track. */
    var scene = musicScene();
    if (scene !== audio.scene) {
      audio.scene = scene;
      audio.step = 0;
      if (audio.nextStep < nowT + 0.05) audio.nextStep = nowT + 0.05;
      document.documentElement.dataset.bgmScene = scene;
    }
    var inten = musicIntensity();
    /* tempo follows game speed in combat; menus / pause / level-up stay put.
       At 1.5x/2x notes arrive denser, so music gain is compensated down
       (1/sqrt(speed)) to keep loudness flat instead of stacking up. */
    var speedMul = inten > 0 ? perf.speed : 1;
    var wantGain = audio.musicVol * (inten === 0 ? 0.58 : 0.34) / Math.sqrt(speedMul);
    if (Math.abs(wantGain - audio.appliedMusicGain) > 0.004) {
      audio.appliedMusicGain = wantGain;
      audio.musicGain.gain.setTargetAtTime(wantGain, nowT, 0.08);
    }
    /* menu (A) / endless (B) play the auditioned file tracks instead
       of the synth scheduler; other scenes pause the files. */
    if (syncFileBgm(audio.scene, inten, speedMul)) {
      audio.nextStep = nowT + 0.08; return;
    }
    if (!audio.musicOn || document.hidden) { audio.nextStep = nowT + 0.08; return; }
    var track = MUSIC_TRACKS[audio.scene] || MUSIC_TRACKS.menu;
    var bpm = (inten === 0 ? Math.min(track.bpm, 92)
      : track.bpm + (inten === 2 ? 10 : 0)) * speedMul;
    var stepDur = 60 / bpm / 4;
    /* lookahead scheduling: 50ms tick schedules 0.22s ahead on the audio
       clock, so main-thread jank / mobile GC pauses don't cause gaps.
       If we somehow fell far behind, resync instead of burst-scheduling;
       a hard cap on steps per tick keeps one tick from blocking a frame. */
    if (audio.ctx.state !== 'running') { audio.nextStep = nowT + 0.08; return; }
    if (audio.nextStep < nowT - 0.25) audio.nextStep = nowT + 0.05;
    var guard = 0;
    while (audio.nextStep < nowT + 0.22 && guard++ < 8) {
      scheduleStep(audio.step, audio.nextStep, inten, stepDur, track);
      audio.step = (audio.step + 1) % 256;
      audio.nextStep += stepDur;
    }
  }

  /* ================= pixel art engine (original sprites, pixel matrices) =================
     Every character / enemy / prop / skill icon is an original pixel-matrix sprite
     rendered to an offscreen canvas and drawn scaled with smoothing off, on a
     unified 4px grid. Player = white/green ring, enemies = red outline + red HP bar. */
var LEGS_A=[
".....KPPPPPPPPPPK.......",
"....KPPPPK..KPPPPK......",
"....KPPPK....KPPPK......",
"...KPPPK......KPPPK.....",
"...KPPK........KPPK.....",
"..KBBBK........KBBBK....",
"..KBBBBK.......KBBBBK...",
"..KKKKKK.......KKKKKK..."];
var LEGS_B=[
".....KPPPPPPPPPPK.......",
"....KPPPPK..KPPPPK......",
".....KPPPK...KPPPK......",
".....KPPK.....KPPPK.....",
"....KPPK.......KPPK.....",
"...KBBBK........KBBK....",
"..KBBBBK.........KBBBK..",
"..KKKKKK.........KKKKK.."];
function withLegs(top){return top.concat(LEGS_A);}
var SPRITES = {
samurai:{pal:{K:'#05070a',H:'#1e202e',S:'#dfa87e',M:'#fcee0a',J:'#232b1e',T:'#10140c',P:'#2c3626',B:'#0b0c10',W:'#e6eef5',C:'#c7d0d8',G:'#fcee0a'},rows:withLegs([
"........KKKKKK..........",
"......KKHHHHHHKK........",
".....KHHHHHHHHHHK.......",
"....KHMHHHHHHHHHHK......",
"....KHMHSSSSSSHHHK......",
"....KHMSSSSSSSSHHK......",
"....KHMSSKSSGSKHHK......",
"....KHMSSSSSSSSHHK......",
"...KHHHKSSSSSSKHHHK.....",
"...KHHH.KSSSSK.HHHK.....",
"..KHHKKJJTTTTJJKKHHK...W",
".KHHKJMTTTTTTMJKHHKKW...",
".KHHKJMTC..CTMJKHKWW....",
"..KHMJMTTCCTTMJKKWW.....",
"..KHMJTTTTTTTTJMKWW.....",
"...KMJTTTTTTTTJMKW......",
"...KMJJTTTTTTJJMK.......",
"....KJJJJJJJJJJK........"])},
netrunner:{pal:{K:'#05070a',H:'#1c2a30',F:'#1e202e',S:'#dfa87e',G:'#00c8d8',J:'#23282c',T:'#14181c',P:'#2a3036',B:'#0b0f13',C:'#fcee0a',D:'#2c343a'},rows:withLegs([
".......KKKKKKK..........",
".....KKHHHHHHHKK........",
"....KHHHHHHHHHHHK.......",
"....KHHHFFFFFFHHK.......",
"....KHSSSSSSSSSHK.......",
"....KHSSKSSGSSSHK.......",
"....KHSSSSSSSSSHK.......",
".....KHSSSSSSHK.........",
"..KKK.KKHHHHHHKK........",
".KDDDKJJTTTTTTJJK.......",
".KDGDKJTTGTGTTJK..KGK...",
".KDDDKJTTTTTTTTJKKKGSGK.",
".KCDDKJTTCTCTTTJK.KGK...",
".KDDDKJTTTTTTTTJK.......",
"..KKK.JTTTTTTTTJJK......",
".....KJJTTTTTTJJK.......",
".....KJJJJJJJJJJK.......",
"......KTTTTTTTTK........"])},
merc:{pal:{K:'#05070a',H:'#1e202e',S:'#dfa87e',G:'#fcee0a',Y:'#c9b458',A:'#454e5e',O:'#d8c832',P:'#333a47',B:'#12141a',W:'#6b7484'},rows:withLegs([
"......KKKKKKKK..........",
"....KKHHHHHHHHKK........",
"....KHHHHHHHHHHK........",
"....KHSSSSSSSSHK........",
"....KHSSSSSSSSHK........",
"....KHSSKSSGSSHK........",
"....KHSSSSSSSSHK........",
".....KSSSSSSSSK.........",
"..KKKKKAAAAAAKKKKKK.....",
".KAAAAKYYYYYYAAAAAAK....",
".KAAAKYYYYYYYYAAAAAKKK..",
".KAAAKYYYKOOOKAAWWWWWWYK",
".KAAAKYYYYOOOKAAWWKWWK..",
"..KAKKAAAAAAAAKKWWK.....",
"...K.KAAAAAAAAK.K.......",
".....KAAAAAAAAK.........",
".....KAAYYYYAAK.........",
"....KAAAAAAAAAAK........"])},
punk:{pal:{K:'#05070a',H:'#fcee0a',S:'#dfa87e',J:'#4a5222',T:'#161a10',P:'#333644',B:'#0b0c10',W:'#b07a42'},rows:withLegs([
".........KKK.......KK...",
"........KHHHK.....KWWK..",
".......KHHHHHK...KWWK...",
".......KHHHHHK..KWWK....",
"......KHHHHHHHK.KWK.....",
".....KKSSSSSSKK.K.......",
".....KSSSSSSSSK.........",
".....KSSKSSKSSK.........",
".....KSSSSSSSSK.........",
"......KSSSSSSK....JJ....",
"...KKKJJTTTTJKKKJJ......",
"..KJJJJTJJTTJJJJK.......",
"..KJJKJTTTTTTJKJK.......",
"..KJK.KTTTTTTK.KK.......",
"..KK..KTTTTTTK..........",
"......KJJJJJJK..........",
".....KJJJJJJJJK.........",
".....KTTTTTTTTK........."])},
runner:{pal:{K:'#05070a',H:'#2a8a3a',C:'#fcee0a',S:'#c98f6d',J:'#2a4a2e',T:'#122016',P:'#2e4034',B:'#8a2432'},rows:withLegs([
".......KKKKKK...........",
".....KKHHHHHHKK.........",
"....KHHCCCCCC HHK.......",
"....KHSSSSSSSSHK........",
"....KSSKSSKSSSSK........",
"....KSSSSSSSSSSK........",
".....KSSSSSSSSK.........",
"...KKKJJTTTTJKKK........",
"..KJJJJTJJTTJJJJK.......",
"..KJJKJTTTTTTJKJK.......",
"..KJK.KTCCTTTK.KK.......",
"..KK..KTTTTTTK..........",
"......KJJJJJJK..........",
".....KJJJJJJJJK.........",
".....KTTTTTTTTK........."])},
brute:{pal:{K:'#05070a',M:'#b3122e',Y:'#ffe600',A:'#4d5566',O:'#e08a2e',P:'#333a47',B:'#12141a'},rows:withLegs([
"......KKKKKKKKKK........",
"....KKAAAAAAAAAAKK......",
"....KAMMMMMMMMMMAK......",
"....KAMYMMMMMMYMAK......",
"....KAMMMMMMMMMMAK......",
".....KMMMMMMMMMMK.......",
"..KKKKKAAAAAAAAKKKKK....",
".KAAAAKAAOOOOAAKAAAAK...",
".KAAAKAAOOOOOOAAKAAAK...",
".KAAAKAAAAAAAAAAKAAAK...",
".KAAAKAAKOOOO KAAKAAAK..",
"..KAK.KAAAAAAAAK.KAK....",
"..KK..KAAAAAAAAK..KK....",
"......KAAAAAAAAK........",
".....KAAAAAAAAAAK.......",
".....KAAAAAAAAAAK.......",
"......KAAAAAAAAK........",
"......KTTTTTTTTK........".replace(/T/g,'A')])},
drone:{pal:{K:'#05070a',A:'#4d5566',a:'#79828f',R:'#e02040',W:'#ffffff',C:'#fcee0a'},rows:[
"KKKKK..........KKKKK....",
"KaaaK..........KaaaK....",
".KKK............KKK.....",
"..KK............KK......",
"...KKKKKKKKKKKKKK.......",
"..KAAAAAAAAAAAAAAK......",
".KAAaAAAAAAAAAAaAAK.....",
".KAAAAKKRRRRKKAAAAK.....",
".KAAAAKRRWWRRKAAAAK.....",
".KAAAAKKRRRRKKAAAAK.....",
"..KAAAAAAAAAAAAAAK......",
"...KKAAKCCCCKAAKK.......",
".....KK.K..K.KK.........",
"....K.K......K.K........"]},
boss:{pal:{K:'#05070a',A:'#434c5e',a:'#5a6474',R:'#e02040',O:'#e08a2e',P:'#333a47',B:'#14171e',W:'#ffd3dc',S:'#6b7484'},rows:[
"..........KKKKKKKKKK............",
"........KKAAAAAAAAAAKK..........",
"........KAKRRRRRRRRKAK..........",
"........KAAAAAAAAAAAAK..........",
"..KKKKKKKAAAAAAAAAAAAKKKKKKK.....",
".KAAAAAAKAAAAAAAAAAAAKAAAAAAK....",
".KAAOOAAKAAKKRRRRKKAAKAAOOAAK....",
".KAAAAAAKAKRRWWRRKAKAAAAAAAK.....",
".KAAAAAAKAAKKRRRRKKAAKAAAAAAK....",
"..KKKKKKKAAAAAAAAAAAAKKKKKKK.....",
"...KSSSK.KAAAAAAAAAAK.KSSSK.....",
"..KSSSSK.KAAOOOOOOAAK.KSSSSK....",
"..KSSSSK.KAAAAAAAAAAK.KSSSSK....",
"..KSSSSK.KAAAAAAAAAAK.KSSSSK....",
"...KKKK..KAAAAAAAAAAK..KKKK.....",
".........KAAAAAAAAAAK...........",
"........KPPPPPPPPPPPPK..........",
".......KPPPPPK..KPPPPPK.........",
"......KPPPPK.....KPPPPK.........",
"......KPPPK.......KPPPK.........",
".....KPPPK.........KPPPK........",
".....KPPK...........KPPK........",
"....KBBBK...........KBBBK.......",
"...KBBBBK...........KBBBBK......",
"...KKKKKK...........KKKKKK......"]}
};

var ICONS = {
katana:{pal:{K:'#05070a',W:'#ffd7f2',M:'#ff2e9e',Y:'#d8c832',H:'#3a2a1c'},rows:[
".....MM......KW.",
"...MM.......KWW.",
"..M........KWW..",
".M........KWW...",
".M.......KWW....",
"..M.....KWW.....",
"...M...KWW......",
"....M.KWW.......",
".....KYYK.......",
"....KHHK........",
"...KHHK.........",
"..KHHK..........",
".KHHK...........",
".KKK............",
"................",
"................"]},
mantis:{pal:{K:'#05070a',W:'#c8f6ff',M:'#ff2e9e',D:'#8a5a6b'},rows:[
"..KK........KK..",
".KWWK......KWWK.",
"KWWWK......KWWWK",
"KWW.K......K.WWK",
".KW.K......K.WK.",
".KW.K......K.WK.",
"..KWK......KWK..",
"..KWWK....KWWK..",
"...KWWK..KWWK...",
"....KWWKKWWK....",
".....KMMMMK.....",
"....KMMMMMMK....",
"....KMKMMKMK....",
".....KKKKKK.....",
"................",
"................"]},
hack:{pal:{K:'#05070a',G:'#00c8d8',D:'#3a3d42',C:'#fcee0a',Y:'#ffe600'},rows:[
"....K.K.K.K.....",
"..KKKKKKKKKKK...",
"..KDDDDDDDDDK...",
".KKDKKKKKKKDKK..",
"..KDKGGGGGGDK...",
"..KDKGYYYGKDK...",
"..KDKGGYYGKDK...",
"..KDKGGYGGKDK...",
"..KDKGYGGGKDK...",
"..KDKGGGGGGDK...",
".KKDKKKKKKKDKK..",
"..KDDDDDDDDDK...",
"..KKKKKKKKKKK...",
"....K.K.K.K.....",
"................",
"................"]},
smart:{pal:{K:'#05070a',A:'#6b7484',D:'#2b3038',Y:'#d8c832',C:'#fcee0a',R:'#e02040'},rows:[
"..........KKK...",
".........KRRRK..",
".........KRWRK..".replace('W','C'),
".........KRRRK..",
"..........KKK...",
".KKKKKKKKKKKK...",
"KAAAAAAAAAAAKK..",
"KADDDDAAAADK.K..",
".KKKKKAAAKKK....",
".....KAAAK......",
".....KAAK.......",
"....KAAK........",
"....KAAK........",
"...KKKK.........",
"................",
"................"]},
speed:{pal:{K:'#05070a',G:'#00c8d8',D:'#3a6a72',W:'#ececea',Y:'#d8c832'},rows:[
"......KKKK......",
".....KGGGGK.....",
".....KGWWGK.....",
".....KGGGGK.....",
".....KGGGGK.....",
"....KGGGGGK.....",
"...KGGGGGGK.....",
"..KGGGGGGGGKKKK.",
".KGGGGGGGGGGGGGK",
"KDDDDDDDDDDDDDDK",
"KKKKKKKKKKKKKKKK",
"..YY...YY...YY..",
".K..K.K..K.K..K.",
"................",
"................",
"................"]},
shield:{pal:{K:'#05070a',C:'#fcee0a',D:'#1f6f7a',W:'#ececea'},rows:[
".....KKKKKK.....",
"...KKCCCCCCKK...",
"..KCCCCCCCCCCK..",
"..KCDDCCCCDDCK..",
"..KCDDCCCCDDCK..",
"..KCCCCWWCCCCK..",
"..KCCCWWWWCCCK..",
"...KCCCWWCCCK...",
"...KCCCCCCCCK...",
"....KCCCCCCK....",
".....KCCCCK.....",
"......KCCK......",
".......KK.......",
"................",
"................",
"................"]},
heart:{pal:{K:'#05070a',R:'#e02040',D:'#8f1457',W:'#ffffff',G:'#00c8d8'},rows:[
"..KKKK....KKKK..",
".KRRRRK..KRRRRK.",
"KRRWRRRKKRRRRRRK",
"KRRRRRRRRRRRRRRK",
"KRRRKKKKKKKKRRRK",
".KRRKGGGGGGKRRK.",
".KRRKKKKGKKKRRK.",
"..KRRRRKGRRRRK..",
"...KRRRKGRRRK...",
"....KRRKGRRK....",
".....KRKGRK.....",
"......KKKK......",
"................",
"................",
"................",
"................"]},
overclock:{pal:{K:'#05070a',O:'#e08a2e',Y:'#ffe600',D:'#5c3a10',R:'#e02040'},rows:[
".......KK.......",
"......KYYK......",
"..K..KYYYYK..K..",
"...KKKOOOO KKK..".replace(' ','K'),
"....KOOOOOOOK...",
"..KKOOKKKKKOOKK.",
"..KOKKYYYYKKOK..",
".KOKKYRRRRYKOK..",
".KOKKYRRRRYKOK..",
"..KOKKYYYYKKOK..",
"..KKOOKKKKKOOKK.",
"....KOOOOOOOK...",
"...KKKOOOO KKK..".replace(' ','K'),
"..K..KYYYYK..K..",
"......KYYK......",
".......KK......."]},
bomb:{pal:{K:'#05070a',Y:'#d8c832',W:'#ffffff',O:'#e08a2e'},rows:[
".......KK.......",
"...K...KYYK...K.",
"....K.KYYYYK.K..",
".....KYYYYYYK...",
"..K.KYYWWWWYYK.K",
"...KYWWWWWWWWYK.",
"..KYWWKYYYYKWWYK",
".KYWWKYYYYYYKWWY",
".KYWWKYYYYYYKWWY",
"..KYWWKYYYYKWWYK",
"...KYWWWWWWWWYK.",
"..K.KYYWWWWYYK.K",
".....KYYYYYYK...",
"....K.KYYYYK.K..",
"...K...KYYK...K.",
".......KK......."]},
heal:{pal:{K:'#05070a',g:'#00c8d8',W:'#f4f7f5',R:'#ff2a4a',G:'#37e08b',D:'#0e3a42'},rows:[
"......KKKK......",
".....KggggK.....",
".....KggggK.....",
"....KKKKKKKK....",
"...KWWWWWWWWK...",
"...KWGGGGGGWK...",
"...KWWWRRWWWK...",
"...KWRRRRRRWK...",
"...KWRRRRRRWK...",
"...KWWWRRWWWK...",
"...KWGGGGGGWK...",
"...KWWDDDDWWK...",
"...KWWDDDDWWK...",
"...KWWWWWWWWK...",
"....KKKKKKKK....",
"..G...G..G...G.."]},
magnet:{pal:{K:'#05070a',C:'#fcee0a',W:'#ececea',R:'#e02040'},rows:[
"...KKKKKKKKKK...",
"..KCCCCCCCCCCK..",
".KCCCK....KCCCK.",
".KCCK......KCCK.",
".KCK........KCK.",
".KCK........KCK.",
".KCK........KCK.",
".KWWK......KWWK.",
".KWWK......KWWK.",
".KRRK......KRRK.",
"..KKK......KKK..",
"................",
"................",
"................",
"................",
"................"]},
chip:{pal:{K:'#05070a',Y:'#d8c832',O:'#e08a2e',C:'#fcee0a',W:'#ffffff',D:'#3a3410'},rows:[
"...K.K.K.K.K....",
"..KKKKKKKKKKK...",
"..KYDDDDDDDDYK..",
".KKYDYYYYYYDYK..",
"..KYDOOOOOODYK..",
"..KYDOCCCCODYK..",
"..KYDO CWWCODYK.".replace(' ','C'),
"..KYDOCCCCODYK..",
"..KYDOOOOOODYK..",
".KKYDYYYYYYDYK..",
"..KYDDDDDDDDYK..",
"..KKKKKKKKKKK...",
"...K.K.K.K.K....",
"................",
"................",
"................"]},
pcoin:{pal:{K:'#05070a',Y:'#d8c832',D:'#0b0b10',P:'#fcee0a',W:'#ffffff'},rows:[
'................',
'....KKKYYKKK....',
'...KYYYDDYYYK...',
'..KYWDDDDDDYYK..',
'.KYYDPPPPPPDYYK.',
'.KYDDPPDDPPDDYK.',
'.KYDDPPDDPPDDYK.',
'.YDDDPPPPPPDDDY.',
'.YDDDPPDDDDDDDY.',
'.KYDDPPDDDDDDYK.',
'.KYDDPPDDDDDDYK.',
'.KYYDPPDDDDDYYK.',
'..KYYDDDDDDYYK..',
'...KYYYDDYYYK...',
'....KKKYYKKK....',
'................']},
crate:{pal:{K:'#05070a',A:'#5a6470',D:'#2b3038',Y:'#d8c832',W:'#e6eef5'},rows:[
"..KKKKKKKKKKKK..",
".KAAAAAAAAAAAAK.",
".KADDDDDDDDDDAK.",
".KADKKKKKKKDAK..".replace('..','K.'),
".KADKYYYYYKDAK..".replace('..','K.'),
".KADKYWWWWKDAK..".replace('..','K.'),
".KADKYWKKWKDAK..".replace('..','K.'),
".KADKYYYYYKDAK..".replace('..','K.'),
".KADKKKKKKKDAK..".replace('..','K.'),
".KADDDDDDDDDDAK.",
".KAAAAAAAAAAAAK.",
"..KKKKKKKKKKKK..",
"................",
"................",
"................",
"................"]},
pistol:{pal:{K:'#05070a',A:'#8a94a2',D:'#2b3038',C:'#fcee0a',Y:'#d8c832',R:'#e02040'},rows:[
"..........KKK...",
".........KRRRK..",
".........KRC RK.".replace(' ','C'),
".........KRRRK..",
".KKKKKKKKKKKKK..",
"KAAAAAAAAAAAADK.",
"KADDDDAAAAADKK..",
".KKKKKAAAKKK....",
".....KAAAK......",
"....KAAAK.......",
"....KAAK........",
"...KAAK.........",
"...KYYK.........",
"...KKKK.........",
"................",
"................"]},
rifle:{pal:{K:'#05070a',A:'#6b7484',D:'#232830',C:'#fcee0a',Y:'#d8c832',R:'#e02040'},rows:[
".......KK.......",
"......KCCK......",
"......KCCK......",
"..KKKKKKKKKKKKK.",
".KAAAAAAAAAAAADK",
"KADDDAAAKAAADKKK",
".KKKKKAAKAAAK...",
".....KAAK.KAK...",
"....KAAK..KAK...",
"....KAK...KKK...",
"...KAK..........",
"...KYYK.........",
"...KKKK.........",
"................",
"................",
"................"]},
arm:{pal:{K:'#05070a',A:'#b8a8e8',D:'#2a1c52',C:'#ff2e9e',Y:'#d8c832',R:'#e02040'},rows:[
"....KKKKKK......",
"...KAAAAAAK.....",
"..KADDDDDDAK....",
"..KADCCCCDAK....",
"...KAAAAAAK.....",
"....KADDAK......",
"....KADDAK..KK..",
"...KADDDDAK.KAK.",
"..KADDDDDDAKKAK.",
"..KADKYYKDAKAK..",
"...KADDDDAKKAK..",
"....KAAAAK.KK...",
"...KAK.KAK......",
"...KK..KK.......",
"................",
"................"]},
armWire:{pal:{K:'#05070a',G:'#00c8d8',W:'#c8f6ff',D:'#123a44'},rows:[
"..KK........KK..",
".KGGK......KGGK.",
"KGGGK......KGGGK",
".KGGK.KKKK.KGGK.",
"..KGKKWWWWKKGK..",
"...KKWGGG GWKK...".replace(/ /g,'G'),
"....KWGGGGWK....",
"...KWGKKKKGWK...",
"..KWGK....KGWK..",
".KWGK......KGWK.",
".KGK........KGK.",
"..KK........KK..",
"................",
"................",
"................",
"................"]},
armGorilla:{pal:{K:'#05070a',A:'#c98f6d',D:'#5c3a22',O:'#ff7a1a',Y:'#fcee0a'},rows:[
"....KKKKKKKK....",
"..KKAAAAAAAAKK..",
".KAAKAAAAAAKAAK.",
".KAAKAAAAAAKAAK.",
".KAAAAAAAAAAAAK.",
"..KAAKAAAAKAAK..",
"..KAAAAAAAAAAK..",
"...KAAOOOOAAK...",
"....KAAAAAAK....",
".....KADD AK.....".replace(/ /g,'D'),
".....KADDAK.....",
"....KADYYDAK....",
"....KADDDDAK....",
".....KKKKKK.....",
"................",
"................"]},
armCannon:{pal:{K:'#05070a',A:'#8a94a2',D:'#2b3038',M:'#ff2e88',Y:'#fcee0a',W:'#ffffff'},rows:[
"......KKKK......",
"....KKMMMMKK....",
"...KMWWWWWW MK...".replace(/ /g,'M'),
"..KMWYYYYYYWMK..",
"..KMYKMMMMK YMK..".replace(/ /g,'M'),
"..KMYMKKKKMYMK..",
"...KMWYYYYWMK...",
"....KKMMMMKK....",
"..KKKAAAAAAKKK..",
".KAAKADDDDAKAAK.",
".KAAKADDDDAKAAK.",
"..KKKAAAAAAKKK..",
"....KADDDDAK....",
"....KADDDDAK....",
".....KKKKKK.....",
"................"]},
spine:{pal:{K:'#05070a',A:'#b8a8e8',C:'#ff2e9e',G:'#00e5ee',Y:'#d8c832',W:'#ffffff'},rows:[
".......KK.......",
"......KCCK......",
"..KKKKKCCKKKKK..",
"..KAAAKCCKAAAK..",
".......CC.......",
"....KKKCCKKK....",
"...KAAKCCKAAK...",
".......CC.......",
"..KKKKKCCKKKKK..",
"..KAAAKCCKAAAK..",
".......CC.......",
"....KKKCCKKK....",
"...KAAKCCKAAK...",
"......KYYK......",
".......KK.......",
"................"]},
vest:{pal:{K:'#05070a',A:'#3a2a72',G:'#8a5cff',D:'#1c2420',Y:'#d8c832',W:'#e6eef5'},rows:[
"..KKK......KKK..",
".KAAAK....KAAAK.",
".KAAA KKKK AAAK.".replace(/ /g,'A'),
".KAAAAAAAAAAAAK.",
".KAGGGGGGGGGGGK.",
".KAGDDDYYDDDGAK.",
".KAGDDDYYDDDGAK.",
".KAGGGGGGGGGGGK.",
".KAAAAAAAAAAAAK.",
".KADDDDDDDDDDAK.",
".KADK.K..K.KDAK.",
".KAAAAAAAAAAAAK.",
"..KKKKKKKKKKKK..",
"................",
"................",
"................"]},
deck:{pal:{K:'#05070a',D:'#141a22',C:'#fcee0a',G:'#00c8d8',Y:'#d8c832',W:'#ffffff',R:'#e02040'},rows:[
"..KKKKKKKKKKKK..",
".KDDDDDDDDDDDDK.",
".KDCCCCCCCCCCDK.",
".KDCWCCCCCCCDK..".replace('..','K.'),
".KDCCCCGGCCCDK..".replace('..','K.'),
".KDCCCGWWGCCDK..".replace('..','K.'),
".KDCCCCGGCCCDK..".replace('..','K.'),
".KDCCCCCCCCCDK..".replace('..','K.'),
".KDDDDDDDDDDDDK.",
".KDKYKKRKKG KDK.".replace(' ','K'),
".KDDDDDDDDDDDDK.",
"..KKKKKKKKKKKK..",
"...K.K....K.K...",
"................",
"................",
"................"]}
};
var PROPS = {
scooter:{pal:{K:'#05070a',A:'#6e3a42',a:'#4a2a30',S:'#22262f',W:'#8a94a2',Y:'#e8d98a'},rows:[
"....................KK..",
"...................KWWK.",
"..................KSSSK.",
".................KAAAK..",
"......KKKKKK....KAAAK...",
"....KKSSSSSSKK.KAAAK....",
"...KAAAAAAAAAAKAAAK.....",
"..KAAAAAAAAAAAAAAK......",
".KAAAKKKKKKKKAAAAK......",
"KKKKK........KKKKK......",
"KWWWK........KWWWK......",
".KKK..........KKK......."]},
stall:{pal:{K:'#05070a',R:'#3d4a42',G:'#7fae8f',W:'#b9cdd6',D:'#2a3138',Y:'#c9b458',S:'#151a20'},rows:[
"....KKKKKKKKKKKKKKKK....",
"...KGGGGGGGGGGGGGGGGK...",
"...KGKKKKKKKKKKKKKKGK...",
"....KKKKKKKKKKKKKKKK....",
"..KRRRRRRRRRRRRRRRRRRK..",
".KRRRRRRRRRRRRRRRRRRRRK.",
"..KKKKKKKKKKKKKKKKKKKK..",
"..KWWWKWWWKWWWKWWWKWWK..",
"..KWWWKWSWKWWWKWWWKWWK..",
"..KWWWKSSSKWWWKWWWKWWK..",
"..KWWWKSSSKWWWKWWWKWWK..",
"..KKKKKKKKKKKKKKKKKKKK..",
"..KDDDDDDDDDDDDDDDDDDK..",
"..KDDDDDDDDDDDDDDDDDDK..",
"..KKKKKKKKKKKKKKKKKKKK.."]},
pole:{pal:{K:'#05070a',A:'#3a3f47',W:'#6b7280',Y:'#c9b458',L:'#e8d98a'},rows:[
"......KKKKKKKKKK..",
".....KAAAAAAAAKLLK",
"......KKKKKKKK.KLK",
".......KAAK.......",
"....KKKKKKKKKK....",
"...KAAAAAAAAAAK...",
".......KAAK.KKK...",
".......KAAKKAAAK..",
".......KAAKAAAK...",
".......KAAKAAAK...",
".......KAAKKKK....",
".......KAAK.......",
"......KYYYYK......",
"......KYKKYK......",
"......KYYYYK......",
".......KAAK.......",
".......KAAK.......",
".......KAAK.......",
".......KAAK.......",
".......KAAK.......",
"......KAAAAK......",
".....KKKKKKKK....."]},
shop:{pal:{K:'#05070a',R:'#46524a',D:'#232830',W:'#8a7a52',S:'#39404c',N:'#a86b8a',C:'#c9b458'},rows:[
"......KKKKKKKKKKKKKKKKKK..",
".....KNNNNNNNNNNNNNNNNNK..",
".....KNKKKKKKKKKKKKKKKNK..",
"......KKKKKKKKKKKKKKKK....",
"..KRRRRRRRRRRRRRRRRRRRRK..",
".KRRRRRRRRRRRRRRRRRRRRRRK.",
"..KKKKKKKKKKKKKKKKKKKKKK..",
"..KWWWWWWKSSSSSSSSSSK.....",
"..KWWWWWWKSKSKSKSKSK......",
"..KWWWWWWKSSSSSSSSSSK.....",
"..KDDDDDDKSSSSSSSSSSK.....",
"..KDDCCDDKSSSSSSSSSSK.....",
"..KDDDDDDKKKKKKKKKKKK.....",
"..KKKKKKKKKKKKKKKKKKKK...."]},
vending:{pal:{K:'#05070a',R:'#7a2a30',W:'#b9cdd6',A:'#c9862e',B:'#fcee0a',G:'#5aa86b',D:'#1c1f26'},rows:[
"..KKKKKKKKKK..",
".KRRRRRRRRRRK.",
".KRWWWWWWWW RK.".replace(' ','R'),
".KRWABGAWAB RK.".replace(' ','R'),
".KRWWWWWWWW RK.".replace(' ','R'),
".KRWGAWABGA RK.".replace(' ','R'),
".KRWWWWWWWW RK.".replace(' ','R'),
".KRDDDDDDDD RK.".replace(' ','R'),
".KRDDDDDDDD RK.".replace(' ','R'),
".KRRRRRRRRRRK.",
"..KKKKKKKKKK.."]},
trash:{pal:{K:'#05070a',A:'#26313d',a:'#35434f',W:'#5a6b7a'},rows:[
".....KK......KK.......",
"....KAAK....KAAK......",
"...KAAAAK..KAAAAK.KK..",
"..KAAWAAAKKAAWAAAKAAK.",
".KAAAAAAAKAAAAAAAKAAAK",
"KAAWAAAAAKAAWAAAAKAAAK",
"KAAAAAAAKAAAAAAAKAAAAK",
".KKKKKKKKKKKKKKKKKKKK."]}
};

  /* punk hair/jacket variants */
  SPRITES.punk1 = { pal:Object.assign({}, SPRITES.punk.pal, { H:'#00c8d8', J:'#23282c' }), rows:SPRITES.punk.rows };
  SPRITES.punk2 = { pal:Object.assign({}, SPRITES.punk.pal, { H:'#7a9a2e', J:'#3d4a26' }), rows:SPRITES.punk.rows };
  /* Night City faction variants (all original pixel designs):
     sakura = acid-green katana duelist, hacker = hooded deep-net cultist,
     corp = white/red corporate security, brute = steel-beast heavy. */
  SPRITES.sakura = { pal:Object.assign({}, SPRITES.samurai.pal,
    { H:'#e8f5d8', M:'#fcee0a', J:'#1e3312', T:'#0c1608', P:'#22301a', C:'#f5f0c8', G:'#fcee0a' }),
    rows:SPRITES.samurai.rows };
  SPRITES.hacker = { pal:Object.assign({}, SPRITES.netrunner.pal,
    { H:'#16262c', F:'#0c1418', J:'#1a2c32', T:'#10181c', P:'#1e2e34', C:'#00c8d8', D:'#16262c', G:'#a8e6ee' }),
    rows:SPRITES.netrunner.rows };
  SPRITES.corp = { pal:Object.assign({}, SPRITES.merc.pal,
    { H:'#20242c', Y:'#dfe6ec', A:'#39424f', O:'#e02040', P:'#232a34', W:'#9aa6b2', G:'#e02040' }),
    rows:SPRITES.merc.rows };
  SPRITES.brute = { pal:Object.assign({}, SPRITES.brute.pal,
    { A:'#4a3a28', O:'#fcee0a', M:'#8f1028', Y:'#ffe600' }), rows:SPRITES.brute.rows };
  /* boss: heavier original full-chrome frame, red core + gold hazard accents */
  SPRITES.boss = { pal:Object.assign({}, SPRITES.boss.pal,
    { A:'#2e3542', a:'#79828f', R:'#ff1744', O:'#fcee0a', P:'#1c212b', S:'#454e5e', W:'#ffffff' }),
    rows:SPRITES.boss.rows };
  /* new skill icons: palette variants of existing original sprites */
  ICONS.pulse = { pal:Object.assign({}, ICONS.bomb.pal,
    { Y:'#00c8d8', O:'#fcee0a' }), rows:ICONS.bomb.rows };
  ICONS.lifesteal = { pal:Object.assign({}, ICONS.heart.pal,
    { R:'#ff003c', D:'#4a0818', G:'#7dff6a' }), rows:ICONS.heart.rows };
  ICONS.critup = { pal:Object.assign({}, ICONS.smart.pal,
    { Y:'#ff003c', C:'#ffffff', R:'#fcee0a' }), rows:ICONS.smart.rows };
  ICONS.xplearn = { pal:Object.assign({}, ICONS.chip.pal,
    { Y:'#00c8d8', C:'#a8e6ee', O:'#fcee0a' }), rows:ICONS.chip.rows };
  ICONS.power = { pal:Object.assign({}, ICONS.overclock.pal,
    { O:'#ff003c', Y:'#fcee0a', D:'#3a060f', R:'#ffffff' }), rows:ICONS.overclock.rows };
  ICONS.regen = { pal:Object.assign({}, ICONS.heal.pal,
    { g:'#37e08b', R:'#7dff6a', G:'#00c8d8', D:'#0a2e1a' }), rows:ICONS.heal.rows };
  /* range-expansion icon: concentric coverage rings, corner brackets */
  /* anti-intrusion aura: hex ring + shield core + outward deflect ticks */
  ICONS.firewall = { pal:{ C:'#00ff41', D:'#063d16', W:'#eaffea', Y:'#7dff6a' }, rows:[
    "Y......CC......Y",".Y...CCCCCC...Y.","....CC....CC....","...C..DDDD..C...",
    "..C..DWWWD..C...","..C..DWWWD..C...",".C...DWWWD...C..",".C....DDDD....C.",
    ".C.....CC.....C.","..C..........C..","..C..C....C..C..","...C..CCCC..C...",
    "....CC....CC....",".Y...CCCCCC...Y.","Y......CC......Y","................"] };
  ICONS.range = { pal:{ C:'#00c8d8', Y:'#fcee0a', W:'#ffffff' }, rows:[
    "CC............CC","C..............C","..CCCCCCCCCCCC..","..C..........C..",
    "..C..YYYYYY..C..","..C..Y....Y..C..","..C..Y....Y..C..","..C..Y.WW.Y..C..",
    "..C..Y.WW.Y..C..","..C..Y....Y..C..","..C..Y....Y..C..","..C..YYYYYY..C..",
    "..C..........C..","..CCCCCCCCCCCC..","C..............C","CC............CC"] };
  ICONS.iaido = { pal:Object.assign({}, ICONS.katana.pal, { M:'#ffffff', W:'#fcee0a', Y:'#ffffff' }), rows:ICONS.katana.rows };
  ICONS.shadow = { pal:Object.assign({}, ICONS.mantis.pal, { W:'#a8ecf7', M:'#00e5ee' }), rows:ICONS.mantis.rows };
  ICONS.cyclone = { pal:Object.assign({}, ICONS.bomb.pal, { Y:'#ff9100', O:'#fcee0a' }), rows:ICONS.bomb.rows };
  ICONS.virus = { pal:Object.assign({}, ICONS.chip.pal, { Y:'#39ff6a', C:'#7dff6a', O:'#0a3d16' }), rows:ICONS.chip.rows };
  ICONS.puppet = { pal:Object.assign({}, ICONS.hack.pal, { G:'#ff2e9e', C:'#b388ff', Y:'#ffffff' }), rows:ICONS.hack.rows };
  ICONS.swarm = { pal:Object.assign({}, ICONS.smart.pal, { Y:'#00c8d8', C:'#a8ecf7', R:'#00e5ee' }), rows:ICONS.smart.rows };
  ICONS.rift = { pal:{ K:'#05070a', R:'#ff003c', D:'#0a0a0c', W:'#ff8aa0' }, rows:[
    ".......KK.......",".....KKRRKK.....","....KRRKKRRK....","...KRKDDDDKRK...",
    "..KRKDDDDDDKRK..","..RKDDKKKKDDKR..",".KRKDKRRRRKDKRK.",".RKDKRWWWW RDKR.".replace(' ','K'),
    ".RKDKRWWWW RDKR.".replace(' ','K'),".KRKDKRRRRKDKRK.","..RKDDKKKKDDKR..",
    "..KRKDDDDDDKRK..","...KRKDDDDKRK...","....KRRKKRRK....",".....KKRRKK.....",".......KK......."] };
  ICONS.turret = { pal:Object.assign({}, ICONS.shield.pal, { C:'#ff7a1a', D:'#3a2a1c' }), rows:ICONS.shield.rows };
  ICONS.quake = { pal:Object.assign({}, ICONS.bomb.pal, { Y:'#ff7a1a', O:'#ff003c', W:'#ececea' }), rows:ICONS.bomb.rows };
  ICONS.bloodrage = { pal:Object.assign({}, ICONS.heart.pal, { R:'#ff1744', D:'#3a060f', G:'#fcee0a' }), rows:ICONS.heart.rows };
  ICONS.fortress = { pal:Object.assign({}, ICONS.shield.pal, { C:'#c9cbce', D:'#ff7a1a', W:'#ffffff' }), rows:ICONS.shield.rows };
  ICONS.coolant = { pal:Object.assign({}, ICONS.chip.pal, { Y:'#a8ecf7', C:'#ffffff', O:'#00c8d8' }), rows:ICONS.chip.rows };
  ICONS.backup = { pal:Object.assign({}, ICONS.heal.pal, { g:'#a8ecf7', R:'#00e5ee', G:'#ffffff' }), rows:ICONS.heal.rows };
  ICONS.thorns = { pal:Object.assign({}, ICONS.shield.pal, { C:'#8a94a2', D:'#39ff6a' }), rows:ICONS.shield.rows };
  ICONS.executioner = { pal:Object.assign({}, ICONS.smart.pal, { Y:'#ff1744', C:'#ffffff', R:'#ff003c' }), rows:ICONS.smart.rows };
  var spriteCache = {}, tintCache = {};
  function spriteDef(name) {
    if (SPRITES[name]) return SPRITES[name];
    if (ICONS[name]) return ICONS[name];
    if (PROPS[name]) return PROPS[name];
    if (name.slice(-1) === 'B' && SPRITES[name.slice(0, -1)]) {
      var base = SPRITES[name.slice(0, -1)];
      return { pal:base.pal, rows:base.rows.slice(0, base.rows.length - 8).concat(LEGS_B) };
    }
    return null;
  }
  function getSprite(name) {
    if (spriteCache[name]) return spriteCache[name];
    var def = spriteDef(name);
    if (!def) return null;
    var w = 0, i, x, y;
    for (i = 0; i < def.rows.length; i++) w = Math.max(w, def.rows[i].length);
    var cv = document.createElement('canvas');
    cv.width = w; cv.height = def.rows.length;
    var c = cv.getContext('2d');
    for (y = 0; y < def.rows.length; y++) {
      var row = def.rows[y];
      for (x = 0; x < row.length; x++) {
        var col = def.pal[row.charAt(x)];
        if (col) { c.fillStyle = col; c.fillRect(x, y, 1, 1); }
      }
    }
    spriteCache[name] = cv;
    return cv;
  }
  function tintSprite(name, color) {
    var key = name + '|' + color;
    if (tintCache[key]) return tintCache[key];
    var src = getSprite(name);
    if (!src) return null;
    var cv = document.createElement('canvas');
    cv.width = src.width; cv.height = src.height;
    var c = cv.getContext('2d');
    c.drawImage(src, 0, 0);
    c.globalCompositeOperation = 'source-in';
    c.fillStyle = color; c.fillRect(0, 0, cv.width, cv.height);
    tintCache[key] = cv;
    return cv;
  }
  /* anchor: bottom-center at (x, y). face -1 flips. tint draws a flat silhouette. */
  function drawSprite(c, name, x, y, scale, face, alpha, tint) {
    var img = tint ? tintSprite(name, tint) : getSprite(name);
    if (!img) return;
    var w = Math.round(img.width * scale), h = Math.round(img.height * scale);
    c.save();
    c.imageSmoothingEnabled = false;
    if (alpha != null) c.globalAlpha = alpha;
    if (face && face < 0) {
      c.translate(Math.round(x), 0); c.scale(-1, 1);
      c.drawImage(img, Math.round(-w / 2), Math.round(y) - h, w, h);
    } else {
      c.drawImage(img, Math.round(x - w / 2), Math.round(y) - h, w, h);
    }
    c.restore();
  }
  function pxSnap(v) { return Math.round(v / 2) * 2; }
  function pxRect(c, x, y, w, h, color) {
    c.fillStyle = color;
    c.fillRect(pxSnap(x), pxSnap(y), Math.max(2, pxSnap(w)), Math.max(2, pxSnap(h)));
  }
  /* dotted pixel ellipse (rings / shields / fx) — no smooth glow arcs.
     Unit-circle points cached per step; no save/restore per ring, this
     runs 2x per enemy per frame. */
  var ELLIPSE_PTS = {};
  function pxEllipse(c, cx, cy, rx, ry, color, size, alpha, stepDeg) {
    var step = stepDeg || 9;
    var pts = ELLIPSE_PTS[step];
    if (!pts){
      pts = [];
      for (var a = 0; a < 360; a += step) {
        var rad = a * Math.PI / 180;
        pts.push(Math.cos(rad), Math.sin(rad));
      }
      ELLIPSE_PTS[step] = pts;
    }
    if (alpha != null) c.globalAlpha = alpha;
    c.fillStyle = color;
    var hs = size / 2;
    for (var i = 0; i < pts.length; i += 2)
      c.fillRect(Math.round((cx + pts[i] * rx) / 2) * 2 - hs,
        Math.round((cy + pts[i + 1] * ry) / 2) * 2 - hs, size, size);
    if (alpha != null) c.globalAlpha = 1;
  }

  /* ===== enemy attack telegraphs: RED ONLY, light -> deep, TONED DOWN =====
     Enemy danger is always red and deepens two ways at once: along the
     attack direction (pale at the source, deep crimson at the far end)
     and over the wind-up (the filled sweep advances, colours saturate,
     rails thicken; filled + deep red = about to hit). No yellow, no
     cyan — yellow/cyan belong to the player's own barrage. Drawn in a
     dedicated pass above player bullets/fx so it can never be buried.
     Opacity/widths cut roughly in half (2026-12-12: "too obvious") —
     the gradient + fill progression still reads, but it no longer
     paints over the fight. After the map was brightened the pale
     early stage washed out, so every shape now sits on a stronger
     near-black backing with a dark rim: contrast comes from the
     backing, not from making the red itself louder. */
  var RED_STOPS = [[255,186,186],[255,110,125],[255,23,68],[168,0,30]];
  function redRamp(k, a){
    k = clamp(k, 0, 1);
    var seg = k < 0.38 ? 0 : (k < 0.72 ? 1 : 2);
    var lo = [0,0.38,0.72][seg], hi = [0.38,0.72,1][seg];
    var f = (k - lo) / (hi - lo), A = RED_STOPS[seg], B = RED_STOPS[seg+1];
    return 'rgba(' + Math.round(A[0]+(B[0]-A[0])*f) + ',' +
      Math.round(A[1]+(B[1]-A[1])*f) + ',' +
      Math.round(A[2]+(B[2]-A[2])*f) + ',' + (a == null ? 1 : a) + ')';
  }
  function teleQuad(c, x, y, dx, dy, s0, s1, halfW, fill){
    var px = -dy, py = dx;
    c.fillStyle = fill;
    c.beginPath();
    c.moveTo(x+dx*s0+px*halfW, y+dy*s0+py*halfW);
    c.lineTo(x+dx*s1+px*halfW, y+dy*s1+py*halfW);
    c.lineTo(x+dx*s1-px*halfW, y+dy*s1-py*halfW);
    c.lineTo(x+dx*s0-px*halfW, y+dy*s0-py*halfW);
    c.closePath(); c.fill();
  }
  /* charge / dash lane: pale full lane, deepening filled sweep, rails */
  function drawTeleLane(c, x, y, dx, dy, len, wid, prog, t){
    var halfW = wid / 2, px = -dy, py = dx;
    teleQuad(c, x, y, dx, dy, 10, len, halfW + 5, 'rgba(10,0,4,.42)');
    teleQuad(c, x, y, dx, dy, 10, len, halfW,
      redRamp(prog * 0.38, 0.16 + prog * 0.16));
    var fillLen = 10 + (len - 10) * prog;
    for (var s0 = 10; s0 < fillLen; s0 += 22){
      var s1 = Math.min(fillLen, s0 + 22);
      teleQuad(c, x, y, dx, dy, s0, s1, halfW,
        redRamp(0.16 + 0.84 * (s0 / len) * (0.35 + 0.65 * prog) + prog * 0.22,
          0.34 + prog * 0.32));
    }
    /* edge rails: square studs, thicker + deeper as the hit nears */
    var stud = 4 + prog * 3.5;
    c.globalAlpha = 0.7 + prog * 0.3;
    for (var rs = 16; rs < len; rs += 20){
      var rCol = redRamp(0.30 + 0.70 * Math.max(prog, rs / len * prog));
      pxRect(c, x + dx*rs + px*halfW - stud/2, y + dy*rs + py*halfW - stud/2, stud, stud, rCol);
      pxRect(c, x + dx*rs - px*halfW - stud/2, y + dy*rs - py*halfW - stud/2, stud, stud, rCol);
    }
    c.globalAlpha = 1;
    /* arrowhead at the far end, deepest red */
    c.fillStyle = redRamp(0.55 + prog * 0.45, 0.78);
    c.beginPath();
    c.moveTo(x + dx*len + px*halfW, y + dy*len + py*halfW);
    c.lineTo(x + dx*(len + 26), y + dy*(len + 26));
    c.lineTo(x + dx*len - px*halfW, y + dy*len - py*halfW);
    c.closePath(); c.fill();
    /* final instant: pale-hot core line flashes = release now */
    if (prog > 0.86 && Math.sin(t * 46) > -0.2)
      teleQuad(c, x, y, dx, dy, 10, len, Math.max(2, halfW * 0.22),
        'rgba(255,226,232,.34)');
  }
  /* scatter fan: pale wedge, filled wedge grows + deepens outward */
  function drawTeleFan(c, x, y, ang, half, len, prog, t){
    function wedge(r, fill){
      c.fillStyle = fill;
      c.beginPath(); c.moveTo(x, y);
      c.arc(x, y, r, ang - half, ang + half);
      c.closePath(); c.fill();
    }
    wedge(len + 7, 'rgba(10,0,4,.40)');
    wedge(len, redRamp(prog * 0.38, 0.15 + prog * 0.15));
    var fillR = len * prog;
    for (var r = fillR; r > 8; r -= 26)
      wedge(r, redRamp(0.18 + 0.82 * (r / len) + prog * 0.18, 0.28 + prog * 0.26));
    var stud = 4 + prog * 3;
    c.globalAlpha = 0.7 + prog * 0.3;
    [-half, 0, half].forEach(function(off){
      var ra = ang + off;
      for (var rl = 30; rl < len; rl += 24)
        pxRect(c, x + Math.cos(ra)*rl - stud/2, y + Math.sin(ra)*rl - stud/2,
          stud, stud, redRamp(0.32 + 0.68 * Math.max(prog, rl / len * prog)));
    });
    for (var ai = 0; ai <= 12; ai++){
      var aa = ang - half + (ai / 12) * half * 2;
      pxRect(c, x + Math.cos(aa)*len - stud/2, y + Math.sin(aa)*len - stud/2,
        stud, stud, redRamp(0.45 + prog * 0.55));
    }
    c.globalAlpha = 1;
    if (prog > 0.8 && Math.sin(t * 46) > -0.2)
      wedge(len, 'rgba(255,226,232,.14)');
  }
  /* slam / missile disc: pale area, inner fill grows + deepens to rim */
  function drawTeleDisc(c, x, y, rx, ry, prog, t, cross){
    c.fillStyle = 'rgba(10,0,4,.42)';
    c.beginPath(); c.ellipse(x, y, rx + 5, ry + 4, 0, 0, Math.PI * 2); c.fill();
    c.fillStyle = redRamp(prog * 0.38, 0.15 + prog * 0.16);
    c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); c.fill();
    for (var f = 1; f > 0.2; f -= 0.2){
      var fr = prog * f;
      if (fr < 0.04) continue;
      c.fillStyle = redRamp(0.16 + 0.84 * fr + prog * 0.16, 0.25 + prog * 0.28);
      c.beginPath(); c.ellipse(x, y, rx * fr, ry * fr, 0, 0, Math.PI * 2); c.fill();
    }
    pxEllipse(c, x, y, rx + 3, ry + 2, 'rgba(10,0,4,1)', 5 + prog * 3.5, 0.55, 6);
    pxEllipse(c, x, y, rx, ry, redRamp(0.42 + prog * 0.58), 4.5 + prog * 3.5, 0.95, 6);
    pxEllipse(c, x, y, rx * 0.86, ry * 0.86, redRamp(0.25 + prog * 0.55), 3, 0.75, 9);
    if (cross){
      var cw = 4 + prog * 3;
      pxRect(c, x - cw/2, y - 15, cw, 30, redRamp(0.75 + prog * 0.25, 0.8));
      pxRect(c, x - 15, y - cw/2, 30, cw, redRamp(0.75 + prog * 0.25, 0.8));
      pxRect(c, x - 4, y - 4, 8, 8, '#ffffff');
    }
    if (prog > 0.84 && Math.sin(t * 46) > 0)
      pxEllipse(c, x, y, rx, ry, '#ffe2e8', 3.5, 0.45, 7);
  }
  /* one pass for every enemy warning, above player bullets/fx */
  function drawEnemyTelegraphs(c, t){
    if (!G) return;
    for (var hi = 0; hi < G.hazards.length; hi++){
      var hz = G.hazards[hi];
      drawTeleDisc(c, hz.x, hz.y, hz.r, hz.r * 0.62,
        clamp(1 - hz.t / hz.maxT, 0, 1), t, true);
    }
    for (var i = 0; i < G.enemies.length; i++){
      var e = G.enemies[i];
      if (e.dead) continue;
      if (e.state === 'windup'){
        var wMax = e.demo ? 0.95 : (e.type === 'boss' ? 0.65
          : (e.type === 'maxtac' ? 0.42
          : (e.elite ? (e.type === 'sakura' ? 0.48 : 0.52) : 0.38)));
        drawTeleLane(c, e.x, e.y - 4, e.lockDx, e.lockDy,
          e.type === 'boss' ? 540 : (e.type === 'maxtac' ? 380 : (e.elite ? 400 : 300)),
          e.type === 'boss' ? 66 : (e.type === 'maxtac' ? 44 : (e.elite ? 48 : 36)),
          clamp(1 - e.stateT / wMax, 0, 1), t);
      } else if (e.state === 'scatterWind'){
        drawTeleFan(c, e.x, e.y - 14, Math.atan2(e.lockDy, e.lockDx),
          0.56, 330, clamp(1 - e.stateT / 0.6, 0, 1), t);
      } else if (e.state === 'slamWind'){
        var sR = e.type === 'boss' ? 188 : (e.elite ? 154 : 104);
        drawTeleDisc(c, e.x, e.y + 6, sR, sR * 0.62,
          clamp(1 - e.stateT / (e.type === 'boss' || e.elite ? 0.58 : 0.48), 0, 1),
          t, false);
      } else if (e.state === 'sandeWind'){
        /* boss slow-time incoming: red rings contract + deepen */
        var sp = clamp(1 - e.stateT / 0.75, 0, 1);
        var bwR = 128 - sp * 44;
        pxEllipse(c, e.x, e.y + 7, bwR + 3, bwR * 0.36 + 2,
          'rgba(10,0,4,1)', 5 + sp * 3.5, 0.5, 8);
        pxEllipse(c, e.x, e.y + 7, bwR, bwR * 0.36,
          redRamp(0.3 + sp * 0.7), 4 + sp * 3.5, 0.92, 8);
        pxEllipse(c, e.x, e.y + 7, bwR * 0.64, bwR * 0.23,
          redRamp(0.55 + sp * 0.45), 3.5 + sp * 3, 0.88, 10);
        pxRect(c, e.x - 4, e.y - 108, 9, 26, redRamp(0.6 + sp * 0.4));
        pxRect(c, e.x - 4, e.y - 74, 9, 9, redRamp(0.6 + sp * 0.4));
      } else if (e.state === 'sandeDash' && e.dashT <= 0){
        drawTeleLane(c, e.x, e.y - 6, e.lockDx, e.lockDy, 340, 46,
          clamp(1 - (e.sandeDashAt || 0) / 0.64, 0, 1), t);
      }
    }
  }

  /* ================= neon-noir action pixel characters (64x50, 4x grid) =================
     Adult proportions, not chibi: small sharp-jawed head, narrow waist,
     long legs, big shoulder/weapon contrast, thick black outlines, vivid
     flat colour blocks, hard pixel edges, exaggerated action poses.
     Fallback identities match the sheet art: swordsman = half-black
     half-yellow spiked hair + yellow sunglasses, black-yellow jacket,
     iaijutsu draw slash; hacker = black long hair over the face + cyan
     sunglasses, tech coat, raised hand crackling with arcs; heavy =
     orange long hair + red sunglasses, enormous mech arms, heavy gun.
     Paper doll / combat hero reflects the five equipped slots. Enemies use
     the same painter at a muted palette so the hero stays loudest. */
  var HD_W = 64, HD_H = 54, HD_SS = 4, hdCache = {}, hdTintCache = {};
  /* Pose table — nobody stands at attention. Hips y28, shoulders y16,
     feet y46: legs are the longest segment, Mega Man X run cycle with
     high knee drive and airborne frames, idle contrapposto weight shift.
     atk0 raise -> atk1 hold/charge -> atk2 strike -> atk3 recover.
     iai0 hand on hilt -> iai1 frozen charge -> iai2 draw slash -> iai3
     resheath pause. sway = hair/coat-tail streaming, hem = tail lift. */
  var HD_POSES = {
    idle0:{bob:1,dx:1,sway:0,hem:1,legL:[[17,30],[9,37],[4,46]],legR:[[23,30],[30,36],[35,46]],armL:[[13,18],[7,27],[6,36]],armR:[[27,18],[32,26],[30,35]]},
    idle1:{bob:0,dx:2,sway:1,hem:1,legL:[[17,30],[9,36],[4,46]],legR:[[23,30],[31,35],[36,45]],armL:[[13,17],[6,25],[5,34]],armR:[[27,17],[33,24],[32,33]]},
    idle2:{bob:1,dx:1,sway:0,hem:2,legL:[[17,30],[10,38],[6,46]],legR:[[23,30],[29,37],[33,46]],armL:[[13,18],[8,27],[9,36]],armR:[[27,18],[33,25],[29,34]]},
    idle3:{bob:2,dx:0,sway:-1,hem:1,legL:[[17,30],[9,38],[5,46]],legR:[[23,30],[30,37],[34,46]],armL:[[13,19],[7,28],[8,37]],armR:[[27,19],[32,27],[29,36]]},
    run0:{bob:0,dx:3,sway:-6,hem:4,legL:[[17,30],[7,34],[0,42]],legR:[[23,30],[32,33],[40,38]],armL:[[13,18],[5,25],[2,34]],armR:[[27,18],[35,20],[36,11]]},
    run1:{bob:1,dx:2,sway:-7,hem:5,legL:[[17,30],[11,38],[8,46]],legR:[[23,30],[31,37],[38,44]],armL:[[13,18],[6,26],[6,35]],armR:[[27,18],[34,22],[31,14]]},
    run2:{bob:-1,dx:3,sway:-7,hem:5,legL:[[17,30],[13,37],[11,46]],legR:[[23,30],[33,31],[30,39]],armL:[[13,18],[7,22],[12,16]],armR:[[27,18],[34,25],[31,34]]},
    run3:{bob:-2,dx:4,sway:-8,hem:6,legL:[[17,30],[8,33],[2,38]],legR:[[23,30],[34,32],[42,37]],armL:[[13,18],[5,23],[3,32]],armR:[[27,18],[36,19],[38,10]]},
    run4:{bob:0,dx:3,sway:-6,hem:4,legL:[[17,30],[8,34],[1,40]],legR:[[23,30],[31,35],[39,44]],armL:[[13,18],[6,21],[12,14]],armR:[[27,18],[35,24],[37,33]]},
    run5:{bob:1,dx:2,sway:-7,hem:5,legL:[[17,30],[10,37],[4,44]],legR:[[23,30],[28,37],[30,46]],armL:[[13,18],[7,23],[11,16]],armR:[[27,18],[34,25],[33,34]]},
    run6:{bob:-1,dx:3,sway:-7,hem:5,legL:[[17,30],[7,32],[10,39]],legR:[[23,30],[26,37],[27,46]],armL:[[13,18],[5,26],[4,35]],armR:[[27,18],[35,20],[32,12]]},
    run7:{bob:-2,dx:4,sway:-8,hem:6,legL:[[17,30],[6,33],[-1,40]],legR:[[23,30],[30,34],[37,38]],armL:[[13,18],[4,21],[2,12]],armR:[[27,18],[35,22],[39,29]]},
    atk0:{bob:1,dx:-1,sway:-2,hem:2,legL:[[17,30],[8,37],[3,46]],legR:[[23,30],[30,36],[35,45]],armL:[[13,18],[5,26],[3,35]],armR:[[27,18],[34,10],[31,1]]},
    atk1:{bob:2,dx:-2,sway:-3,hem:2,legL:[[17,30],[8,38],[2,46]],legR:[[23,30],[31,36],[36,44]],armL:[[13,18],[6,26],[11,32]],armR:[[27,18],[35,9],[28,0]]},
    atk2:{bob:1,dx:4,sway:-8,hem:6,legL:[[17,30],[8,35],[2,44]],legR:[[23,30],[32,36],[40,46]],armL:[[13,18],[4,23],[1,31]],armR:[[27,18],[36,22],[41,31]]},
    atk3:{bob:0,dx:2,sway:-4,hem:3,legL:[[17,30],[10,37],[7,46]],legR:[[23,30],[29,37],[33,45]],armL:[[13,18],[7,26],[9,35]],armR:[[27,18],[33,26],[28,35]]},
    iai0:{bob:2,dx:0,sway:0,hem:1,legL:[[17,30],[8,37],[3,46]],legR:[[23,30],[30,36],[34,45]],armL:[[13,18],[8,25],[13,30]],armR:[[27,18],[29,24],[19,29]]},
    iai1:{bob:3,dx:-1,sway:-1,hem:1,legL:[[17,30],[8,38],[2,46]],legR:[[23,30],[30,37],[34,44]],armL:[[13,18],[8,25],[13,30]],armR:[[27,18],[29,24],[18,29]]},
    iai2:{bob:0,dx:5,sway:-9,hem:6,legL:[[17,30],[8,35],[1,43]],legR:[[23,30],[32,35],[40,46]],armL:[[13,18],[5,23],[2,31]],armR:[[27,18],[33,19],[37,20]]},
    iai3:{bob:1,dx:1,sway:-3,hem:2,legL:[[17,30],[10,37],[6,46]],legR:[[23,30],[28,37],[32,46]],armL:[[13,18],[8,25],[13,30]],armR:[[27,18],[29,25],[21,30]]},
    hurt:{bob:1,dx:-2,sway:2,hem:2,legL:[[17,30],[11,37],[9,46]],legR:[[23,30],[28,37],[32,44]],armL:[[13,18],[5,21],[2,27]],armR:[[27,18],[35,20],[38,26]]}
  };
  var HD_MERC_ARM = {
    atk0:[[27,18],[34,12],[37,6]],    /* hoisting the gun up */
    atk1:[[27,18],[35,15],[38,12]],   /* levelled aim, held */
    atk2:[[27,18],[34,20],[37,23]],   /* firing, arm kicked down-back */
    atk3:[[27,18],[33,26],[30,33]]    /* dropped low, recovering */
  };
  var HD_RARITY_COLOR = { common:'#8a8f96', rare:'#39c2d7', epic:'#ff5c8a', legendary:'#fcee0a' };
  var hdGearCache = { ids:'', info:null };
  function hdGearInfo(){
    var out = { key:'none', weapon:null, armor:null, arms:null, nervous:null, os:null };
    if (typeof meta !== 'object' || !meta || !meta.equipped || typeof gearById !== 'function') return out;
    var ids = ['weapon','armor','arms','nervous','os'].map(function(slot){
      return meta.equipped[slot] || '-';
    }).join('|');
    if (hdGearCache.ids === ids && hdGearCache.info) return hdGearCache.info;
    ['weapon','armor','arms','nervous','os'].forEach(function(slot){
      var g = gearById(meta.equipped[slot]);
      if (!g) return;
      out[slot] = { rarity:g.rarity, color:HD_RARITY_COLOR[g.rarity] || '#8a8f96',
        type:(slot === 'weapon' && typeof gearWtype === 'function') ? gearWtype(g) : null,
        sub:(slot === 'weapon') ? (/螳螂/.test(g.name) ? 'mantis'
          : /手槍/.test(g.name) ? 'pistol'
          : (typeof gearWtype === 'function' && gearWtype(g) === 'heavy') ? 'heavy'
          : (typeof gearWtype === 'function' && gearWtype(g) === 'hackdev') ? 'hack'
          : 'katana') : null,
        name:g.name };
    });
    out.key = ['weapon','armor','arms','nervous','os'].map(function(slot){
      var g = out[slot]; return g ? slot + ':' + (g.type || '') + ':' + (g.sub || '') + ':' + g.rarity : slot + ':-';
    }).join('|');
    hdGearCache = { ids:ids, info:out };
    return out;
  }
  function hdPainter(cv){
    var c = cv.getContext('2d'); c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = 'high';
    c.scale(HD_SS, HD_SS); /* design units, rendered on a 3x finer grid */
    var K = '#050507';
    var p = { c:c, K:K };
    /* design space x -12..51 centred in the 64px canvas: weapon swings + hunch shear fit */
    p.r = function(x,y,w,h,col){ c.fillStyle = col; c.fillRect(x + 12, y + 4, w, h); }; /* +4 headroom for hair */
    p.px = function(x,y,col){ p.r(x,y,1,1,col); };
    p.span = function(y,x0,x1,col){ p.r(x0,y,x1 - x0 + 1,1,col); };
    /* 1px checker dither: fine colour steps, no mosaic blocks */
    p.dither = function(x,y,w,h,col){
      var bx, by;
      for (by=0;by<h;by++) for (bx=0;bx<w;bx++)
        if ((bx+by) % 2 === 0) p.px(x+bx,y+by,col);
    };
    p.line = function(x0,y0,x1,y1,w,col){
      var steps = Math.max(Math.abs(x1-x0), Math.abs(y1-y0), 1), i, x, y;
      for (i=0;i<=steps;i++){
        x = Math.round(x0 + (x1-x0)*i/steps); y = Math.round(y0 + (y1-y0)*i/steps);
        p.r(x - Math.floor(w/2), y - Math.floor(w/2), w, w, col);
      }
    };
    /* tapered limb: thick black outline pass, colour pass, hard highlight */
    p.limb = function(pts,w,col,hi){
      var i;
      for (i=0;i<pts.length-1;i++) p.line(pts[i][0],pts[i][1],pts[i+1][0],pts[i+1][1],w+2,K);
      for (i=0;i<pts.length-1;i++) p.line(pts[i][0],pts[i][1],pts[i+1][0],pts[i+1][1],w,col);
      if (hi) for (i=0;i<pts.length-1;i++)
        p.line(pts[i][0]-1,pts[i][1],pts[i+1][0]-1,pts[i+1][1],1,hi);
    };
    p.box = function(x,y,w,h,col){ p.r(x-2,y-2,w+4,h+4,K); p.r(x,y,w,h,col); };
    p.boots = function(pose,col,accent,wide){
      [pose.legL,pose.legR].forEach(function(leg){
        var x = leg[2][0], y = leg[2][1];
        p.r(x-Math.floor(wide/2)-1,y-3,wide+2,5,K);
        p.r(x-Math.floor(wide/2),y-2,wide,3,col);
        p.r(x-Math.floor(wide/2),y-2,3,1,'#4a5058');
        p.r(x-Math.floor(wide/2),y+1,wide,1,accent);
      });
    };
    p.fist = function(x,y,skin,shadow){
      p.r(x-2,y-3,5,5,K); p.r(x-2,y-2,4,4,skin);
      p.r(x-2,y+1,4,1,shadow); p.px(x,y-1,shadow);
    };
    /* adult face: narrow, long sharp jaw, steep angled brows, implant eye.
       Head is deliberately small against the long body — no chibi. */
    p.face = function(bob,skin,shadow,eye,berserk,mood){
      var rows = [[4,16,24],[5,15,25],[6,15,25],[7,15,25],[8,15,25],
                  [9,15,25],[10,15,25],[11,16,24],[12,16,24],[13,17,23],[14,18,22]];
      rows.forEach(function(rw){ p.span(rw[0]+bob,rw[1]-2,rw[2]+2,K); p.span(rw[0]+bob,rw[1],rw[2],skin); });
      p.r(13,8+bob,2,4,K); p.px(13,9+bob,skin);              /* far ear, 3/4 view */
      p.r(25,8+bob,3,4,K); p.px(26,9+bob,skin); p.px(26,11+bob,shadow); /* near ear */
      p.dither(22,9+bob,3,5,shadow); p.r(15,6+bob,2,7,'#ffd9ae'); /* near cheek light / far shade = 3/4 */
      p.r(25,6+bob,1,6,shadow); /* shaded far cheek edge */
      p.r(17,14+bob,7,1,shadow); p.px(23,13+bob,shadow);      /* jaw shadow */
      /* expression states: idle cold half-lid, attack glare, hurt grit,
         berserk manic wide eyes. Brows + lids + pupil highlight carry it. */
      var glare = mood && (mood.indexOf('atk') === 0 || mood.indexOf('iai') === 0);
      var hurtM = mood === 'hurt';
      if (berserk){                                          /* brows raised, angled wild */
        p.r(15,6+bob,4,2,K); p.px(18,8+bob,K);
        p.r(22,6+bob,4,2,K); p.px(22,8+bob,K);
      } else if (glare || hurtM){                            /* brows slammed down-in */
        p.r(15,7+bob,3,2,K); p.r(18,8+bob,1,1,K);
        p.r(23,7+bob,3,2,K); p.r(22,8+bob,1,1,K);
      } else {                                               /* cold, level brows */
        p.r(15,7+bob,4,2,K); p.r(22,7+bob,4,2,K); p.px(19,8+bob,K); p.px(22,8+bob,K);
      }
      var ec = berserk ? '#ff1744' : eye;
      /* sharp eyes: thick angled lash line, tall iris, one hard highlight,
         almost no white — a glare, not doll eyes */
      [[15,4],[21,5]].forEach(function(exx){
        var ex = exx[0], ew = exx[1];
        p.r(ex,8+bob,ew,1,K);                                /* upper lash */
        p.px(ex-1,9+bob,K); p.px(ex+ew,8+bob,K);             /* lash flicks */
        p.r(ex,9+bob,ew,3,'#f4f0e8');                        /* sclera sliver */
        p.r(ex+1,9+bob,ew-2,3,ec);                           /* tall iris */
        p.r(ex+1,10+bob,ew-2,2,K);                           /* pupil */
        p.px(ex+ew-2,9+bob,'#ffffff');                       /* single highlight */
        p.r(ex,12+bob,ew,1,shadow);                          /* under-eye line */
        if (!glare && !berserk && !hurtM) p.r(ex,9+bob,ew,1,K); /* cold half-lid */
        if (berserk) p.px(ex+1,12+bob,'#ff1744');
      });
      if (berserk){ p.r(13,9+bob,3,1,'#ff1744'); p.r(24,9+bob,3,1,'#ff1744');
                    p.r(16,11+bob,3,1,'#ff1744'); p.r(21,11+bob,3,1,'#ff1744');
                    p.px(17,8+bob,'#ffffff'); p.px(22,8+bob,'#ffffff'); }
      p.r(20,10+bob,1,3,shadow); p.px(19,12+bob,shadow); p.px(21,12+bob,'#ffd9ae'); /* 3/4 nose */
      if (hurtM){                                            /* gritted teeth */
        p.r(17,13+bob,7,2,K); p.r(18,13+bob,5,1,'#ffffff');
        p.px(19,13+bob,K); p.px(21,13+bob,K); p.r(18,14+bob,5,1,'#8a2a2a');
      } else if (berserk){                                   /* manic grin */
        p.r(16,13+bob,9,2,K); p.r(17,13+bob,7,1,'#ffffff');
        p.px(19,13+bob,K); p.px(21,13+bob,K); p.r(18,14+bob,5,1,'#c2183a');
        p.px(16,12+bob,K); p.px(24,12+bob,K);                /* grin corners up */
      } else if (glare){                                     /* tight battle mouth */
        p.r(18,13+bob,5,1,'#5c2418'); p.px(17,13+bob,K); p.px(23,13+bob,K);
        p.px(17,14+bob,shadow); p.px(23,12+bob,shadow);
      } else {                                               /* cold flat mouth, corner down */
        p.r(18,13+bob,5,1,'#5c2418'); p.px(17,13+bob,K); p.px(23,14+bob,K); p.px(22,13+bob,'#8a3a2a');
      }
      p.r(18,15+bob,5,2,shadow);                             /* neck */
    };
    p.gearOverlay = function(gear,pose,bob,clsId){
      if (!gear) return;
      var i, x, y;
      if (gear.armor){
        p.box(8,13+bob,5,3,'#2c3138'); p.box(27,13+bob,5,3,'#2c3138');
        p.r(9,13+bob,3,1,gear.armor.color); p.r(28,13+bob,3,1,gear.armor.color);
        p.dither(8,15+bob,4,2,'#14171c'); p.dither(28,15+bob,4,2,'#14171c');
        p.r(14,23+bob,12,2,gear.armor.color);
        if (gear.armor.rarity === 'legendary'){ p.r(6,10+bob,2,2,'#ffffff'); p.r(31,10+bob,2,2,'#ffffff'); }
      }
      if (gear.arms){
        [pose.armL,pose.armR].forEach(function(arm){
          p.line(arm[1][0],arm[1][1],arm[2][0],arm[2][1],6,K);
          p.line(arm[1][0],arm[1][1],arm[2][0],arm[2][1],4,'#565e68');
          p.line(arm[1][0]-1,arm[1][1],arm[2][0]-1,arm[2][1],1,'#c8ccd2');
          p.r(arm[2][0]-1,arm[2][1]-4,2,2,gear.arms.color);
        });
      }
      if (gear.nervous){
        for (i=0;i<5;i++) p.r(19,14+bob+i*3,2,2,gear.nervous.color);
        p.r(12,10+bob,2,4,gear.nervous.color); p.px(13,14+bob,gear.nervous.color);
      }
      if (gear.os){
        p.box(5,26+bob,6,7,'#101216'); p.r(6,27+bob,4,3,gear.os.color); p.px(7,31+bob,'#ffffff');
        p.box(32,9+bob,5,5,'#101216'); p.r(33,10+bob,3,3,gear.os.color);
        p.px(31,8+bob,gear.os.color); p.px(38,15+bob,gear.os.color);
      }
      if (gear.weapon){
        var wt = gear.weapon.type, wc = gear.weapon.color, sub = gear.weapon.sub || 'katana';
        var hx2 = pose.armR[2][0], hy2 = pose.armR[2][1];
        var ex2 = pose.armR[1][0], ey2 = pose.armR[1][1];
        var ddx = hx2 - ex2, ddy = hy2 - ey2, dl = Math.max(1, Math.sqrt(ddx*ddx + ddy*ddy));
        ddx /= dl; ddy /= dl;
        var classDefault = clsId === 'samurai' ? 'katana' : (clsId === 'netrunner' ? 'hack' : 'heavy');
        if (sub === 'mantis'){
          /* twin forearm blades housed along both arms, tips past the fists */
          [pose.armL, pose.armR].forEach(function(arm){
            var ax = arm[2][0] - arm[1][0], ay = arm[2][1] - arm[1][1];
            var al = Math.max(1, Math.sqrt(ax*ax + ay*ay)); ax /= al; ay /= al;
            var tx = Math.round(arm[2][0] + ax * 13), ty = Math.round(arm[2][1] + ay * 13);
            p.line(arm[1][0],arm[1][1],arm[2][0],arm[2][1],6,K);
            p.line(arm[1][0],arm[1][1],arm[2][0],arm[2][1],4,'#454e5e');
            p.line(arm[2][0],arm[2][1],tx,ty,5,K);
            p.line(arm[2][0],arm[2][1],tx,ty,3,'#e8ecf0');
            p.line(arm[2][0],arm[2][1]-1,tx,ty-1,1,'#ff2e9e');
            p.px(tx,ty,'#ffffff'); p.px(arm[1][0],arm[1][1],wc);
          });
        } else if (sub === 'pistol'){
          var px2 = Math.round(hx2 + ddx * 9), py2 = Math.round(hy2 + ddy * 9);
          p.line(hx2-2,hy2+2,px2,py2,5,K); p.line(hx2-2,hy2+2,px2,py2,3,'#2c3138');
          p.line(hx2-1,hy2,px2,py2-1,1,'#c8ccd2');
          p.r(px2-1,py2-2,3,3,'#14171c'); p.px(px2+1,py2-1,wc);
          p.line(hx2-3,hy2+1,hx2-4,hy2+6,4,K); p.line(hx2-3,hy2+1,hx2-4,hy2+6,2,'#2a2018');
          p.px(hx2+1,hy2-3,wc);
        } else if (sub === 'heavy' && sub !== classDefault){
          var gx2 = Math.round(hx2 + ddx * 15), gy2 = Math.round(hy2 + ddy * 15);
          p.line(hx2-9,hy2+3,gx2,gy2,8,K); p.line(hx2-9,hy2+3,gx2,gy2,5,'#2c3138');
          p.line(hx2-7,hy2+1,gx2-2,gy2-2,1,'#8a94a2');
          p.r(gx2-2,gy2-2,5,4,'#14171c'); p.px(gx2+2,gy2-1,wc);
          p.r(hx2-4,hy2+4,4,6,'#14171c'); p.r(hx2-3,hy2+5,2,2,wc);
          p.r(hx2-2,hy2-5,5,2,'#ff003c');
        } else if (sub === 'hack' && sub !== classDefault){
          p.box(hx2-1,hy2-8,8,10,'#0c1014');
          p.r(hx2,hy2-7,6,5,'#00c8d8'); p.r(hx2+1,hy2-6,4,1,'#ffffff');
          p.px(hx2+1,hy2-1,wc); p.px(hx2+4,hy2-1,'#fcee0a');
          p.line(hx2+6,hy2-8,hx2+10,hy2-13,2,'#565e68'); p.px(hx2+10,hy2-14,'#00e5ee');
          p.line(hx2+2,hy2+2,ex2,ey2,2,'#00c8d8');
        } else if (sub === 'katana' && sub !== classDefault){
          var kx2 = Math.round(hx2 + ddx * 16), ky2 = Math.round(hy2 + ddy * 16);
          p.line(hx2-3,hy2+2,hx2,hy2,4,'#2a1c10');
          p.r(hx2-1,hy2-2,3,3,'#fcee0a');
          p.line(hx2+1,hy2-1,kx2,ky2,5,K);
          p.line(hx2+1,hy2-1,kx2,ky2,3,'#ff2e9e');
          p.line(hx2+1,hy2-2,kx2,ky2-1,1,'#ffffff');
        } else {
          /* class-default weapon already painted: rarity accents on it */
          p.r(hx2+3,hy2-4,2,2,wc); p.r(hx2+6,hy2-3,2,2,wc);
          if (gear.weapon.rarity === 'legendary'){ p.r(hx2+8,hy2-5,2,2,'#ffffff'); p.r(hx2+2,hy2+3,2,2,wc); }
        }
      }
    };
    p.berserkCracks = function(bob){
      [[12,18],[14,22],[24,19],[23,24],[16,27],[22,28],[9,25],[28,25]].forEach(function(pt){
        p.r(pt[0],pt[1]+bob,2,2,'#ff1744'); p.px(pt[0]+2,pt[1]+2+bob,'#ff5c7a');
      });
    };
    return p;
  }

  function paintSamurai(p,pose,poseName,berserk,gear){
    var bob = pose.bob, K = p.K, hair = '#1a120c', hairHi = '#5a3a22';
    var iai = poseName.indexOf('iai') === 0;
    /* long legs: slim dark work pants, knee pads, heavy boots */
    p.limb(pose.legL,3,'#171922','#3a4048'); p.limb(pose.legR,3,'#1e212b','#454e5e');
    [pose.legL,pose.legR].forEach(function(leg){
      p.r(leg[1][0]-2,leg[1][1]-2,5,4,K); p.r(leg[1][0]-1,leg[1][1]-1,3,2,'#3a4048');
      p.px(leg[1][0],leg[1][1],'#fcee0a');
      p.line(leg[1][0]+2,leg[1][1]+1,leg[2][0]+2,leg[2][1]-3,1,'#fcee0a'); /* yellow leg stripe */
    });
    p.boots(pose,'#0c0d10','#fcee0a',6);
    /* jacket tails streaming behind the legs: sway + hem lift per pose */
    var sw = pose.sway || 0, hem = pose.hem || 0;
    p.line(15,29+bob,6+sw,43-hem+bob,5,K); p.line(15,29+bob,6+sw,43-hem+bob,3,'#c9960e');
    p.line(25,29+bob,21+sw,44-hem+bob,5,K); p.line(25,29+bob,21+sw,44-hem+bob,3,'#8a6408');
    p.line(13,30+bob,5+sw,42-hem+bob,1,'#14151c');      /* black hem piping */
    p.r(4+sw,42-hem+bob,4,2,'#fcee0a'); p.r(19+sw,43-hem+bob,4,2,'#fcee0a');
    /* yellow high-collar jacket: broad shoulders, pinched waist, flared
       hem, black side panels — David/V street-merc silhouette */
    var yy, w;
    for (yy=15;yy<30;yy++){
      w = yy<18 ? 7 : (yy<25 ? 5 : 7);
      p.span(yy+bob,20-w-1,19+w+1,K); p.span(yy+bob,20-w,19+w,'#e0aa10');
      p.r(20-w,yy+bob,2,1,'#f6cf3a');              /* lit left panel */
      p.px(20-w,yy+bob,'#fff0a0');
      p.r(18+w,yy+bob,2,1,'#8a6408');              /* shaded right panel */
      p.r(17+w,yy+bob,1,1,'#14151c');              /* black side stripe */
      if (yy>17 && yy<26) p.px(19+w,yy+bob,'#14151c');
    }
    p.dither(22,19+bob,3,8,'#b8860b');
    /* leather sheen + chest strap + dog tag: street-merc jacket */
    p.line(15,17+bob,17,25+bob,1,'#454e5e'); p.line(24,17+bob,22,24+bob,1,'#2c3138');
    p.line(14,20+bob,26,27+bob,2,'#2a2018'); p.r(19,23+bob,2,2,'#c8ccd2');
    p.px(20,21+bob,'#c8ccd2'); p.px(20,22+bob,'#8a94a2');
    /* high collar standing behind the jaw, yellow inner edge */
    p.r(11,9+bob,5,9,K); p.r(12,10+bob,3,7,'#e0aa10'); p.r(14,10+bob,1,7,'#14151c');
    p.r(24,9+bob,5,9,K); p.r(25,10+bob,3,7,'#b8860b'); p.r(25,10+bob,1,7,'#14151c');
    p.r(11,9+bob,18,1,'#f6cf3a'); p.px(12,10+bob,'#fff0a0');
    p.r(13,24+bob,2,2,'#ff2e88');                  /* pink neon tag */
    p.r(22,14+bob,6,3,'#e0aa10'); p.r(22,14+bob,6,1,'#f6cf3a'); p.r(27,14+bob,1,3,'#14151c'); /* yellow shoulder */
    p.r(12,15+bob,3,2,'#262a32'); p.px(12,15+bob,'#fcee0a');
    /* white tee V + red cord */
    [[15,18,21],[16,18,21],[17,18,21],[18,19,20],[19,19,20]].forEach(function(rw){
      p.span(rw[0]+bob,rw[1],rw[2],'#14151c');   /* black tee under the jacket */
    });
    p.r(16,15+bob,2,6,'#14151c'); p.r(22,15+bob,2,6,'#14151c'); /* open jacket front */
    p.r(19,20+bob,2,2,'#ff003c'); p.px(20,22+bob,'#fcee0a');
    p.line(15,16+bob,18,24+bob,1,'#14151c'); p.line(25,16+bob,22,24+bob,1,'#8a6408'); /* lapels */
    p.r(13,26+bob,14,4,K); p.r(14,27+bob,12,2,'#2a2018');      /* belt */
    p.r(18,26+bob,4,4,'#fcee0a'); p.r(19,27+bob,2,2,K);
    /* sleeves + fists */
    p.limb(pose.armL,3,'#c9960e','#f6cf3a'); p.limb(pose.armR,3,'#a87c0a','#e0aa10');
    [pose.armL,pose.armR].forEach(function(arm){
      p.r(arm[2][0]-2,arm[2][1]-4,5,2,'#14151c');
      /* cyberware seam running down each forearm to the hand */
      p.line(arm[1][0]+1,arm[1][1],arm[2][0]+1,arm[2][1]-2,1,'#00c8d8');
      p.px(arm[1][0]+1,arm[1][1],'#fcee0a');
      p.fist(arm[2][0],arm[2][1],'#e8a06a','#b96a3f');
      p.px(arm[2][0]+1,arm[2][1]-1,'#00c8d8');
    });
    /* neck cyberware line + jaw implant */
    p.line(17,14+bob,17,17+bob,1,'#00c8d8'); p.px(23,13+bob,'#fcee0a');
    var hx = pose.armR[2][0], hy = pose.armR[2][1], tip;
    var wsubS = gear && gear.weapon ? gear.weapon.sub : null;
    if (wsubS && wsubS !== 'katana'){ /* equipped weapon drawn by gearOverlay */ }
    else if (iai || poseName.indexOf('run') === 0 || poseName.indexOf('idle') === 0){
      /* katana sheathed at the left hip, diagonal, yellow-tipped scabbard.
         Idle/run he walks with it sheathed — the draw is the statement. */
      var mouthX = 13, mouthY = 28+bob;
      p.line(mouthX,mouthY,2,36+bob,6,K); p.line(mouthX,mouthY,2,36+bob,4,'#8f0f2a');
      p.line(10,30+bob,4,35+bob,2,'#3a4048');
      p.r(0,35+bob,4,3,'#fcee0a'); p.r(0,35+bob,4,1,K);       /* scabbard tip */
      p.r(mouthX-1,mouthY-2,4,4,'#fcee0a'); p.r(mouthX,mouthY-1,2,2,K); /* guard at mouth */
      if (poseName === 'iai0' || poseName === 'iai1'){
        /* right hand crossed over, gripping the hilt; left hand on scabbard.
           iai1: thumb has pushed the guard — a sliver of blade shows. */
        p.line(mouthX+2,mouthY-1,hx,hy,5,K); p.line(mouthX+2,mouthY-1,hx,hy,3,'#2a1c10');
        p.px(hx-2,hy-1,'#ff003c'); p.px(hx-4,hy,'#ff003c');    /* cord wrap */
        p.fist(hx,hy,'#e8a06a','#b96a3f');                     /* grip reads clearly */
        p.fist(pose.armL[2][0],pose.armL[2][1],'#e8a06a','#b96a3f');
        if (poseName === 'iai1'){
          p.r(mouthX+2,mouthY-3,3,2,'#ffffff'); p.r(mouthX+5,mouthY-5,2,2,'#fcee0a');
          p.px(mouthX-2,mouthY-5,'#ffffff');                   /* gathering glint */
        }
      } else if (poseName === 'iai2'){
        /* THE DRAW: blade already horizontal at full extension, the light
           arc still hanging across the whole body from hip to tip */
        var arc = [[4,24],[11,20],[18,17],[25,14],[32,12],[39,11]];
        arc.forEach(function(pt,ai){
          p.r(pt[0],pt[1]+bob,6,2,ai%2 ? '#ffffff' : '#ff2e9e');
          p.r(pt[0]+2,pt[1]+3+bob,3,1,ai%2 ? '#ff7ac8' : '#ffffff');
        });
        p.line(hx-3,hy+1,hx+1,hy-1,4,'#2a1c10');
        p.r(hx,hy-2,4,4,'#fcee0a'); p.r(hx+1,hy-1,2,2,K);
        p.line(hx+2,hy-1,45,hy-3,6,K);
        p.line(hx+2,hy-1,45,hy-3,4,'#ff2e9e');
        p.line(hx+3,hy-3,45,hy-5,2,'#ff7ac8');
        p.line(hx+3,hy-2,45,hy-4,1,'#ffffff');
        p.r(44,hy-5,2,3,'#ffffff');
        p.r(2,20+bob,7,2,'#ffffff'); p.r(0,24+bob,6,2,'#fcee0a'); /* speed lines */
      } else if (poseName === 'iai3'){
        /* resheath pause: blade half home, glint on the mouth, dead still */
        p.line(hx,hy,mouthX+2,mouthY-1,4,K); p.line(hx,hy,mouthX+2,mouthY-1,2,'#e8ecf0');
        p.line(hx+1,hy-2,mouthX+3,mouthY-3,3,'#2a1c10');
        p.r(mouthX+1,mouthY-4,3,3,'#ffffff'); p.px(mouthX+5,mouthY-6,'#fcee0a');
        p.fist(hx,hy,'#e8a06a','#b96a3f');
        p.r(30,10+bob,5,2,'#3a4048'); p.r(32,14+bob,4,2,'#3a4048'); /* settling air */
      } else {
        /* sheathed hilt poking up beside the belt */
        p.line(mouthX+2,mouthY-1,mouthX+7,mouthY-4,5,K);
        p.line(mouthX+2,mouthY-1,mouthX+7,mouthY-4,3,'#2a1c10');
        p.px(mouthX+5,mouthY-4,'#ff003c');
      }
    } else {
      /* overhead chop family: raise -> cocked hold -> chop -> recover */
      if (poseName === 'atk0') tip = [hx-8,hy-10];
      else if (poseName === 'atk1') tip = [hx-13,hy-7];
      else if (poseName === 'atk2') tip = [45,hy+10];
      else if (poseName === 'atk3') tip = [hx+4,hy+11];
      else tip = [hx+9,hy+6];                                  /* hurt */
      if (poseName === 'atk1'){
        p.r(hx-12,hy-9,3,3,'#ffffff'); p.r(hx-6,hy-12,2,2,'#fcee0a'); p.px(hx-15,hy-5,'#fcee0a');
      }
      if (poseName === 'atk2' || poseName === 'atk3'){
        var arc2 = poseName === 'atk2'
          ? [[24,1],[32,2],[38,6],[42,12],[43,19],[42,26]] : [[37,20],[40,26],[40,33]];
        arc2.forEach(function(pt,ai){ p.r(pt[0],pt[1]+bob,4,2,ai%2 ? '#ffffff' : '#fcee0a'); });
      }
      p.line(hx-2,hy+2,hx+1,hy-1,4,'#2a1c10');
      p.r(hx,hy-2,4,4,'#fcee0a'); p.r(hx+1,hy-1,2,2,K);
      p.line(hx+2,hy-1,tip[0],tip[1],6,K);
      p.line(hx+2,hy-1,tip[0],tip[1],4,'#ff2e9e');
      p.line(hx+3,hy-3,tip[0],tip[1]-2,2,'#ff7ac8');
      p.line(hx+3,hy-2,tip[0],tip[1]-1,1,'#ffffff');
      p.r(tip[0]-1,tip[1]-1,2,2,'#ffffff');
    }
    p.gearOverlay(gear,pose,bob,'samurai');
    if (berserk) p.berserkCracks(bob);
    p.face(bob,'#e8a06a','#b96a3f','#c87800',berserk,poseName);
    /* short black hair: sharp swept-back spikes, jagged fringe, side shave */
    [[0,18,21],[1,16,23],[2,15,24],[3,14,25],[4,14,25],[5,14,18],[5,22,25],[6,14,15],[6,24,25]]
      .forEach(function(rw){ p.span(rw[0]+bob,rw[1]-1,rw[2]+1,K); p.span(rw[0]+bob,rw[1],rw[2],hair); });
    p.line(17,1+bob,11,-3+bob,4,K); p.line(17,1+bob,12,-2+bob,3,hair);  /* tall swept-back spike */
    p.line(20,0+bob,19,-4+bob,4,K); p.line(20,0+bob,19,-3+bob,3,hair);  /* crown spike */
    p.line(22,1+bob,27,-2+bob,4,K); p.line(22,1+bob,26,-1+bob,3,hair);  /* front spike */
    p.r(15,2+bob,5,1,hairHi); p.r(21,3+bob,3,1,hairHi); p.px(18,1+bob,'#8a5a34');
    p.line(15,5+bob,19,7+bob,2,hair);                          /* diagonal fringe sweep */
    p.r(22,5+bob,3,2,hair);
    [14,24].forEach(function(sx){                              /* side shave stubble */
      p.r(sx,6+bob,2,5,'#262a32');
      p.px(sx,7+bob,'#3a4048'); p.px(sx+1,9+bob,'#3a4048');
    });
    p.r(14,10+bob,1,3,hair); p.r(24,10+bob,1,3,'#d8b400');    /* sideburns */
    p.px(13,11+bob,'#ff003c');                                 /* earring */
    /* half-black half-yellow: repaint the front half of the hair yellow */
    [[0,20,21],[1,20,23],[2,20,24],[3,20,25],[4,20,25],[5,22,25],[6,24,25]]
      .forEach(function(rw){ p.span(rw[0]+bob,rw[1],rw[2],'#fcee0a'); });
    p.line(22,1+bob,26,-2+bob,3,'#fcee0a');                    /* yellow front spike */
    p.r(21,3+bob,3,1,'#fff6a8');
    /* yellow sunglasses over the eyes (identity read at small size) */
    p.r(14,8+bob,13,4,K);
    p.r(15,9+bob,5,2,'#fcee0a'); p.r(21,9+bob,5,2,'#fcee0a');
    p.r(15,9+bob,2,1,'#ffffff'); p.r(21,9+bob,2,1,'#ffffff');
    if (berserk){ p.r(15,1+bob,10,1,'#ff1744');
      p.r(15,10+bob,5,1,'#ff1744'); p.r(21,10+bob,5,1,'#ff1744'); }
  }

  function paintNetrunner(p,pose,poseName,berserk,gear){
    var bob = pose.bob, K = p.K, hair = '#14181e', hairHi = '#2c3e4a';
    var sway = pose.sway || 0;   /* hair streams with the pose */
    /* long hair mass flowing behind, sharp stepped tips, cyan streak */
    var yy, x0;
    for (yy=3;yy<36;yy++){
      x0 = yy<10 ? 11 : (yy<22 ? 9+sway : 9+sway+Math.floor((yy-22)/3));
      var hcol = yy<23 ? '#1a2028' : '#0e3a44'; /* black hair, deep cyan tips */
      p.span(yy+bob,x0-1,12,K); p.span(yy+bob,x0,11,hcol);
      if (yy>7 && yy%4===0) p.px(x0,yy+bob,'#00c8d8'); /* cyan circuit strand */
    }
    p.r(10+sway,10+bob,1,20,'#00c8d8');
    p.r(8+sway,31+bob,2,5,hair); p.r(11+sway,33+bob,2,4,hair);
    for (yy=5;yy<28;yy++){                                     /* front strand */
      p.span(yy+bob,25,27+(yy>19?-1:0),K);
      p.span(yy+bob,26,26,yy<20 ? '#1a2028' : '#0e3a44');
    }
    p.px(26,9+bob,'#00c8d8'); p.px(26,16+bob,hairHi); p.r(26,22+bob,1,3,'#00c8d8');
    /* long slim legs: dark leggings, cyan stripe, boots */
    p.limb(pose.legL,3,'#14161e','#363c46'); p.limb(pose.legR,3,'#1a1d26','#454e5e');
    [pose.legL,pose.legR].forEach(function(leg){
      p.line(leg[1][0]+2,leg[1][1],leg[2][0]+2,leg[2][1]-3,1,'#00c8d8');
    });
    p.boots(pose,'#0c0e12','#00c8d8',6);
    /* coat tails flying behind, cyan-trimmed */
    var hemN = pose.hem || 0;
    p.line(15,29+bob,5+sway,44-hemN+bob,5,K); p.line(15,29+bob,5+sway,44-hemN+bob,3,'#232833');
    p.line(25,29+bob,20+sway,45-hemN+bob,5,K); p.line(25,29+bob,20+sway,45-hemN+bob,3,'#1a1f28');
    p.line(13,30+bob,4+sway,43-hemN+bob,1,'#00c8d8');
    p.r(3+sway,43-hemN+bob,4,2,'#00c8d8'); p.r(18+sway,44-hemN+bob,4,2,'#00c8d8');
    /* tech coat: grey panels, pinched waist, black core, cyan circuits */
    var w;
    for (yy=15;yy<30;yy++){
      w = yy<18 ? 6 : (yy<24 ? 4 : 7);
      p.span(yy+bob,20-w-1,19+w+1,K); p.span(yy+bob,20-w,19+w,'#23262e');
      p.r(20-w,yy+bob,2,1,'#ff2e9e'); p.r(18+w,yy+bob,2,1,'#00e5ee');
    }
    p.dither(22,19+bob,3,7,'#565e68');
    p.r(13,22+bob,1,5,'#ff2e88'); p.r(25,22+bob,1,5,'#00e5ee');
    for (yy=16;yy<25;yy++) p.span(yy+bob,17,22,'#e8e4da');     /* white top */
    p.box(17,18+bob,6,5,'#062830'); p.r(18,19+bob,4,1,'#00e5ee');
    p.r(18,21+bob,2,1,'#fcee0a'); p.px(21,21+bob,'#ff003c');
    var i;
    for (i=0;i<5;i++){ p.r(14+i,16+i+bob,1,1,'#00e5ee'); p.r(24-i,16+i+bob,1,1,'#fcee0a'); }
    p.line(14,24+bob,26,28+bob,2,'#c8b832');                   /* strap */
    p.r(14,26+bob,12,3,K); p.r(18,26+bob,4,3,'#00c8d8');      /* belt */
    p.r(11,14+bob,4,4,'#a8b2be'); p.r(25,14+bob,4,4,'#454e5e'); /* collar wings */
    p.r(14,12+bob,12,4,K); p.r(15,12+bob,10,2,'#00e5ee'); p.r(15,14+bob,2,2,'#ff2e9e'); p.r(23,14+bob,2,2,'#8a5cff'); /* high tech collar */
    /* arms: left sleeve, right tech arm with cyan joints */
    p.limb(pose.armL,3,'#8e99a8','#c8d2dc');
    p.limb(pose.armR,3,'#363e4a','#00c8d8');
    p.r(pose.armR[1][0]-2,pose.armR[1][1]-2,5,5,K);
    p.r(pose.armR[1][0]-1,pose.armR[1][1]-1,3,3,'#00e5ee');
    p.fist(pose.armL[2][0],pose.armL[2][1],'#f0b183','#c47a4a');
    p.fist(pose.armR[2][0],pose.armR[2][1],'#565e68','#1e222c');
    /* cyberdeck on hip + electric arc from the tech hand */
    var wsubN = gear && gear.weapon ? gear.weapon.sub : null;
    if (!wsubN || wsubN === 'hack'){ p.box(5,24+bob,6,8,'#0c1014'); p.r(6,25+bob,4,4,'#00e5ee'); p.px(7,30+bob,'#fcee0a'); }
    var hx = pose.armR[2][0], hy = pose.armR[2][1];
    function bolt(x0,y0,x1,y1,col){
      var mx = Math.round((x0+x1)/2), my = Math.round((y0+y1)/2);
      p.line(x0,y0,mx,my-3,4,K); p.line(mx,my-3,x1,y1,4,K);
      p.line(x0,y0,mx,my-3,2,col); p.line(mx,my-3,x1,y1,2,col);
      p.px(mx,my-3,'#ffffff');
    }
    if (wsubN && wsubN !== 'hack'){ /* equipped weapon drawn by gearOverlay */ }
    else if (poseName === 'atk0'){                                  /* hand raised, charge gathering */
      p.r(hx-2,hy-9,7,7,K); p.r(hx-1,hy-8,5,5,'#00e5ee'); p.r(hx,hy-7,3,3,'#ffffff');
      bolt(hx+1,hy-10,hx+6,hy-15,'#00e5ee'); bolt(hx-3,hy-6,hx-8,hy-11,'#fcee0a');
      bolt(hx+4,hy-4,hx+9,hy-8,'#00e5ee');
    } else if (poseName === 'atk1'){                           /* full charge held, orb swells */
      p.r(hx-6,hy-12,13,13,K); p.r(hx-5,hy-11,11,11,'#00e5ee'); p.r(hx-3,hy-9,7,7,'#ff2e88'); p.r(hx-2,hy-8,5,5,'#ffffff');
      bolt(hx,hy-12,hx+7,hy-17,'#fcee0a'); bolt(hx-6,hy-8,hx-12,hy-12,'#00e5ee');
      bolt(hx+5,hy-6,hx+11,hy-10,'#00e5ee'); bolt(hx-4,hy-1,hx-9,hy+3,'#fcee0a');
    } else if (poseName === 'atk2'){                           /* release: discharge forward */
      bolt(hx+2,hy-2,45,hy-6,'#00e5ee');
      bolt(hx+2,hy+1,43,hy+4,'#fcee0a');
      bolt(hx+2,hy-5,41,hy-13,'#00e5ee');
      p.r(hx+1,hy-3,5,5,'#ffffff');
    } else if (poseName === 'atk3'){                           /* residual sparks draining down */
      bolt(hx+2,hy+2,hx+10,hy+9,'#00e5ee'); bolt(hx,hy+3,hx+4,hy+11,'#fcee0a');
      p.px(hx+6,hy+6,'#ffffff');
    } else {
      bolt(hx+2,hy-3,hx+7,hy-8,'#00e5ee'); p.px(hx+5,hy+2,'#fcee0a');
    }
    /* two floating hack bits orbiting the shoulders */
    p.r(3,12+bob,4,4,K); p.r(4,13+bob,2,2,'#00e5ee');
    p.r(33,9+bob,4,4,K); p.r(34,10+bob,2,2,'#ff2e88');
    p.px(5,18+bob,'#00e5ee'); p.px(35,15+bob,'#ff2e88');
    p.gearOverlay(gear,pose,bob,'netrunner');
    if (berserk) p.berserkCracks(bob);
    p.face(bob,'#f4c8a8','#c48a62','#00c8d8',berserk,poseName);
    /* cyan sunglasses; black fringe falls over the top of the frame */
    p.r(14,8+bob,13,4,K);
    p.r(15,9+bob,5,2,'#00c8d8'); p.r(21,9+bob,5,2,'#00c8d8');
    p.r(15,9+bob,2,1,'#ffffff'); p.r(21,9+bob,2,1,'#ffffff');
    if (berserk){ p.r(15,10+bob,5,1,'#ff1744'); p.r(21,10+bob,5,1,'#ff1744'); }
    /* long hair over the top: centre part, sharp fringe points */
    [[1,16,23],[2,14,25],[3,13,26],[4,13,17],[4,23,26],[5,13,15],[5,25,26],
     [6,13,14],[6,25,26],[7,13,13],[7,25,26]]
      .forEach(function(rw){ p.span(rw[0]+bob,rw[1]-1,rw[2]+1,K); p.span(rw[0]+bob,rw[1],rw[2],hair); });
    p.r(13,2+bob,5,1,hairHi); p.r(22,2+bob,4,1,hairHi);
    p.r(19,3+bob,1,5,'#00c8d8');                               /* cyan parting streak over face */
    p.r(25,7+bob,3,5,'#0c1014'); p.px(26,8+bob,'#00e5ee');    /* ear deck */
    p.line(26,12+bob,26,17+bob,2,'#00c8d8');
    if (berserk) p.r(13,1+bob,14,1,'#ff1744');
  }

  function paintMerc(p,pose,poseName,berserk,gear){
    var bob = pose.bob, K = p.K;
    /* orange long hair mass behind the shoulders */
    var hyy, hsway = pose.sway || 0;
    for (hyy=3;hyy<34;hyy++){
      var hx0 = (hyy<10 ? 10 : 8+hsway), hx1 = (hyy<10 ? 29 : 31+hsway);
      p.span(hyy+bob,hx0-1,hx1+1,K);
      p.span(hyy+bob,hx0,hx1,hyy<24 ? '#e06a1e' : '#b44a12');
    }
    p.r(9+hsway,12+bob,1,18,'#ffb01a'); p.r(30+hsway,12+bob,1,18,'#ffb01a');
    /* massive long legs, armoured knees, huge boots */
    p.limb(pose.legL,5,'#1e212b','#454e5e'); p.limb(pose.legR,5,'#171922','#363c46');
    [pose.legL,pose.legR].forEach(function(leg){
      p.r(leg[1][0]-3,leg[1][1]-3,7,5,K); p.r(leg[1][0]-2,leg[1][1]-2,5,3,'#454e5e');
      p.r(leg[1][0]-2,leg[1][1]-2,5,1,'#c8ccd2'); p.px(leg[1][0],leg[1][1],'#ff003c');
    });
    p.boots(pose,'#0c0d10','#ff003c',8);
    /* power cables + waist chain swinging against the stride */
    var swM = pose.sway || 0;
    p.line(6,21+bob,3+swM,34+bob,4,K); p.line(6,21+bob,3+swM,34+bob,2,'#ff003c');
    p.line(33,21+bob,35+swM,33+bob,4,K); p.line(33,21+bob,35+swM,33+bob,2,'#565e68');
    p.r(2+swM,34+bob,3,3,'#fcee0a'); p.r(34+swM,33+bob,3,3,'#00c8d8');
    /* barrel torso armour: black plates, red core, hazard stripe */
    var yy, w;
    for (yy=14;yy<29;yy++){
      w = yy<24 ? 10 : 8;
      p.span(yy+bob,20-w-1,19+w+1,K); p.span(yy+bob,20-w,19+w,'#7d1228');
      p.r(20-w,yy+bob,3,1,'#d92a44'); p.r(17+w,yy+bob,3,1,'#3d0614');
    }
    p.dither(23,17+bob,5,8,'#3d0614');
    p.r(11,16+bob,7,7,'#c41430'); p.r(22,16+bob,7,7,'#a81228'); /* red chest plates */
    p.r(12,17+bob,5,2,'#ff8aa0'); p.r(23,17+bob,5,2,'#ff5c7a');
    p.box(17,18+bob,6,6,'#0c0d10');
    p.r(18,19+bob,4,4,berserk ? '#ff1744' : '#ff003c'); p.r(19,20+bob,2,2,'#ffffff');
    var i;
    for (i=0;i<8;i++) p.r(12+i*2,25+bob,2,2,i%2 ? '#d8c832' : '#101116'); /* hazard */
    p.r(12,27+bob,16,3,'#0c0d10');
    for (i=13;i<27;i+=4) p.r(i,27+bob,2,2,'#c8ccd2');
    /* giant shoulder pads */
    p.box(2,11+bob,9,7,'#c41430'); p.r(3,12+bob,7,2,'#ff8aa0'); p.r(3,16+bob,7,1,'#d8c832');
    p.box(29,11+bob,9,7,'#a81228'); p.r(30,12+bob,7,2,'#ff5c7a'); p.r(30,16+bob,7,1,'#d8c832');
    /* huge mech arms: left thick, right enormous */
    var armL = [[8,18+bob],pose.armL[1],pose.armL[2]];
    var armR = [[32,18+bob],pose.armR[1],pose.armR[2]];
    p.limb(armL,5,'#454e5e','#c8ccd2');
    p.limb(armR,7,'#4a3572','#ff2e9e'); p.limb(armR,3,'#6a4aa8','#00e5ee');
    p.r(armR[1][0]-3,armR[1][1]-3,7,7,K); p.r(armR[1][0]-2,armR[1][1]-2,5,5,'#ff003c');
    p.r(armR[1][0]-1,armR[1][1]-1,3,3,'#fcee0a');
    p.r(armL[1][0]-2,armL[1][1]-2,5,5,K); p.r(armL[1][0]-1,armL[1][1]-1,3,3,'#00c8d8');
    [armL,armR].forEach(function(a,ai){
      var x = a[2][0], y = a[2][1], s = ai ? 4 : 3;
      p.r(x-s,y-s,s*2+1,s*2,K); p.r(x-s+1,y-s+1,s*2-1,s*2-2,'#2c3138');
      p.r(x-s+1,y-1,s*2-1,2,'#565e68'); p.px(x,y-2,'#ff003c');
    });
    /* heavy gun: atk0 hoisted up, atk1 levelled aim, atk2 firing sweep,
       atk3 dropped low and smoking — the raise reads before the shot */
    var hx = pose.armR[2][0], hy = pose.armR[2][1];
    var wsubM = gear && gear.weapon ? gear.weapon.sub : null;
    if (wsubM && wsubM !== 'heavy'){ /* equipped weapon drawn by gearOverlay */ }
    else if (poseName === 'atk0' || poseName === 'atk1'){
      var lift = poseName === 'atk0' ? 5 : 0;
      p.line(hx-9,hy+3,hx+5,hy-3-lift,9,K); p.line(hx-9,hy+3,hx+5,hy-3-lift,6,'#2c3138');
      p.line(hx-7,hy+1,hx+4,hy-4-lift,2,'#565e68');
      p.r(hx+4,hy-6-lift,5,4,'#14171c'); p.px(hx+8,hy-5-lift,'#fcee0a');
      p.r(hx-4,hy+4,5,6,'#14171c'); p.r(hx-3,hy+5,3,2,'#fcee0a');   /* magazine */
      p.r(hx-1,hy-6-lift,5,2,'#ff003c'); p.px(hx+1,hy-5-lift,'#ffffff'); /* sight */
      if (poseName === 'atk1'){ p.px(hx+10,hy-4,'#ff003c'); p.px(hx+12,hy-4,'#ff5c7a'); }
    } else if (poseName === 'atk2' || poseName === 'atk3'){
      var drop = poseName === 'atk3' ? 2 : 0;
      p.r(hx-13,hy-5+drop,15,8,K); p.r(hx-12,hy-4+drop,13,6,'#2c3138');
      p.r(hx,hy-3+drop,6,4,'#14171c'); p.r(hx+5,hy-2+drop,3,2,'#565e68');
      p.r(hx-7,hy+2+drop,5,6,'#14171c'); p.r(hx-6,hy+3+drop,3,2,'#fcee0a');
      p.r(hx-5,hy-7+drop,5,2,'#ff003c'); p.px(hx-3,hy-6+drop,'#ffffff');
      if (poseName === 'atk2'){                                    /* muzzle flash */
        p.r(42,hy-5,3,7,'#fcee0a'); p.r(41,hy-3,5,3,'#ffffff');
        p.r(43,hy-8,2,3,'#ff003c'); p.r(43,hy+3,2,3,'#ff003c');
        p.r(hx-3,hy+8,2,3,'#fcee0a');                             /* shell */
        p.r(hx-14,hy-8,3,3,'#ffffff');                            /* recoil sparks */
      } else {                                                     /* smoking barrel */
        p.r(hx+6,hy-4,2,2,'#8a94a2'); p.r(hx+8,hy-7,2,2,'#565e68'); p.px(hx+7,hy-10,'#8a94a2');
      }
    } else {
      p.line(8,29+bob,34,21+bob,9,K); p.line(8,29+bob,34,21+bob,6,'#2c3138');
      p.line(10,27+bob,32,20+bob,2,'#565e68');
      p.r(32,17+bob,12,6,'#14171c'); p.r(33,18+bob,10,2,'#fcee0a');
      p.r(42,18+bob,3,4,'#ff2e4d'); p.px(44,19+bob,'#ffffff');
      p.r(17,26+bob,5,6,'#14171c'); p.r(18,27+bob,3,2,'#fcee0a');
      for (i=0;i<5;i++) p.r(12+i*3,23+bob-Math.floor(i/2),2,2,'#fcee0a'); /* ammo belt */
    }
    p.gearOverlay(gear,pose,bob,'merc');
    if (berserk) p.berserkCracks(bob);
    /* orange hair over the top + red sunglasses */
    p.face(bob,'#e8a06a','#b96a3f','#ff003c',berserk,poseName);
    [[0,17,22],[1,15,24],[2,13,26],[3,13,26],[4,13,15],[4,24,26],
     [5,13,14],[5,25,26],[6,13,13],[6,26,26]]
      .forEach(function(rw){ p.span(rw[0]+bob,rw[1]-1,rw[2]+1,K);
        p.span(rw[0]+bob,rw[1],rw[2],'#e06a1e'); });
    p.r(15,1+bob,6,1,'#ffb01a'); p.r(22,2+bob,3,1,'#ffb01a');
    p.r(13,8+bob,14,4,K);                                      /* red sunglasses */
    p.r(14,9+bob,5,2,'#ff003c'); p.r(21,9+bob,5,2,'#ff003c');
    p.r(14,9+bob,2,1,'#ffffff'); p.r(21,9+bob,2,1,'#ffffff');
    if (berserk){ p.r(14,10+bob,5,1,'#ffffff'); p.r(21,10+bob,5,1,'#ffffff');
      p.r(9,8+bob,2,2,'#ff1744'); p.r(29,8+bob,2,2,'#ff1744'); }
    p.r(27,10+bob,2,4,'#14171c'); p.px(28,11+bob,'#ff003c');   /* ear implant */
  }

  /* enemies: same action-pixel language, deliberately dimmer than the hero */
  /* faction identity at a glance: lime punk / magenta sakura / hooded
     cyan cult / pink runner / orange steel-beast / white-yellow corp */
  var HD_ENEMY = {
    punk:{w:4,leg:3,arm:3,coat:'#6aa80e',coat2:'#a8d83a',pants:'#3a1c5c',skin:'#c98f6d',eye:'#d8ff3a',accent:'#ff2e88'},
    sakura:{w:4,leg:3,arm:3,coat:'#a8144e',coat2:'#e84a8a',pants:'#2a0a1e',skin:'#e8b48c',eye:'#ff5c9e',accent:'#ffd7e8'},
    hacker:{w:5,leg:3,arm:3,coat:'#06333d',coat2:'#0a5a6b',pants:'#04222a',skin:'#b87f5d',eye:'#00e5ee',accent:'#00e5ee'},
    runner:{w:4,leg:3,arm:3,coat:'#e84a8a',coat2:'#ffd7e8',pants:'#1c2a4a',skin:'#b87f5d',eye:'#fcee0a',accent:'#ffffff'},
    brute:{w:10,leg:5,arm:6,coat:'#cc5200',coat2:'#f08a2e',pants:'#33241a',skin:'#a8744f',eye:'#fcee0a',accent:'#fcee0a'},
    corp:{w:6,leg:4,arm:4,coat:'#dcdcd2',coat2:'#f2f2ea',pants:'#14171e',skin:'#c98f6d',eye:'#ff003c',accent:'#fcee0a'},
    boss:{w:9,leg:5,arm:5,coat:'#2c3138',coat2:'#ff003c',pants:'#11141a',skin:'#5c6474',eye:'#ff1744',accent:'#fcee0a'}
  };
  function paintEnemyHD(p,type,variant,pose,poseName){
    var bob = pose.bob, K = p.K, cfg = HD_ENEMY[type] || HD_ENEMY.punk, i, yy;
    if (type === 'sakura'){                                    /* pink-white long hair, streaming */
      var swS = pose.sway || 0;
      for (yy=2;yy<35;yy++){
        var hx0 = (yy<9 ? 11 : 9) + (yy>15 ? swS : 0);
        p.span(yy+bob,hx0-1,12,K); p.span(yy+bob,hx0,11,'#e8c4d4');
        p.span(yy+bob,26,29,K); p.span(yy+bob,27,28,'#e8c4d4');
        if (yy > 8) p.px(hx0+1,yy+bob,'#ff8ac2');
      }
      p.dither(8+swS,16+bob,3,12,'#ff8ac2'); p.dither(28,16+bob,3,12,'#ff8ac2');
      p.r(9+swS,30+bob,3,3,'#ff5c9e'); p.r(28,30+bob,3,3,'#ff5c9e');
    }
    if (type === 'brute'){                                     /* exhaust pipes behind shoulders */
      p.r(1,4+bob,4,10,K); p.r(2,5+bob,2,8,'#565e68'); p.r(2,3+bob,2,2,'#ff7a1a');
      p.r(35,4+bob,4,10,K); p.r(36,5+bob,2,8,'#565e68'); p.r(36,3+bob,2,2,'#ff7a1a');
    }
    if (type === 'punk'){                                      /* one spiked shoulder pad */
      p.box(24,12+bob,8,6,'#ff2e88');
      p.r(26,9+bob,2,3,'#e8ecf0'); p.r(29,10+bob,2,2,'#e8ecf0');
    }
    if (type === 'boss'){                                      /* shoulder cannons */
      p.box(0,11+bob,10,11,'#0e1016'); p.box(30,11+bob,10,11,'#0e1016');
      p.r(2,13+bob,3,3,'#c41430'); p.r(6,13+bob,2,2,'#8a7a14');
      p.r(32,13+bob,2,2,'#8a7a14'); p.r(36,13+bob,3,3,'#c41430');
      p.r(2,18+bob,6,2,'#303842'); p.r(32,18+bob,6,2,'#303842');
      p.r(3,9+bob,2,3,'#4a525e'); p.r(35,9+bob,2,3,'#4a525e');
    }
    if (type === 'brute' || type === 'corp'){
      p.box(5,13+bob,6,13,'#181c24'); p.box(28,13+bob,6,13,'#181c24');
    }
    if (type === 'hacker'){
      p.line(14,13+bob,8,28+bob,2,'#1e8a96'); p.line(25,13+bob,31,28+bob,2,'#8a7a14');
    }
    p.limb(pose.legL,cfg.leg,cfg.pants,cfg.coat2); p.limb(pose.legR,cfg.leg,cfg.pants,cfg.coat2);
    p.boots(pose,'#0a0b0e',cfg.accent,type==='boss'||type==='brute' ? 8 : 6);
    /* coat tails trailing the stride, same language as the hero */
    var swE = pose.sway || 0, hemE = pose.hem || 0;
    p.line(15,28+bob,7+swE,42-hemE+bob,5,K); p.line(15,28+bob,7+swE,42-hemE+bob,3,cfg.coat);
    p.line(25,28+bob,21+swE,43-hemE+bob,5,K); p.line(25,28+bob,21+swE,43-hemE+bob,3,cfg.coat);
    p.r(5+swE,41-hemE+bob,4,2,cfg.accent);
    for (yy=15;yy<29;yy++){
      var w = cfg.w - (yy>24 ? 1 : 0);
      p.span(yy+bob,20-w-1,19+w+1,K); p.span(yy+bob,20-w,19+w,cfg.coat);
      p.r(20-w,yy+bob,2,1,cfg.coat2); p.r(18+w,yy+bob,2,1,'#0a0b0e');
    }
    p.dither(22,18+bob,5,8,'#0a0b0e');
    p.r(20-cfg.w+2,18+bob,4,6,'#0c0e11'); p.r(17+cfg.w-3,18+bob,4,6,'#101218');
    p.r(16,20+bob,8,2,cfg.accent); p.r(18,22+bob,4,3,'#0c0e11'); p.px(19,23+bob,cfg.accent);
    p.r(12,25+bob,16,3,K); p.r(18,25+bob,4,3,cfg.accent);
    if (type === 'sakura'){                                    /* kimono wrap + white obi + petal */
      p.line(13,16+bob,24,24+bob,3,'#ffd7e8'); p.line(26,16+bob,16,24+bob,3,'#8f0f42');
      p.r(12,23+bob,16,3,'#f2f2ea'); p.r(18,23+bob,4,3,'#fcee0a');
      p.px(15,19+bob,'#ffd7e8'); p.px(24,20+bob,'#ffd7e8');
    }
    if (type === 'hacker'){                                    /* robe trapezoid to the feet */
      for (yy=24;yy<44;yy++){
        var rw2 = 8 + Math.floor((yy-24) / 2);
        p.span(yy+bob,20-rw2-2,19+rw2+2,K); p.span(yy+bob,20-rw2,19+rw2,'#06333d');
        p.r(20-rw2,yy+bob,2,1,'#00e5ee'); p.r(18+rw2,yy+bob,2,1,'#04222a');
      }
      p.r(19,26+bob,2,16,'#00e5ee');                           /* glowing robe seam */
      p.r(16,30+bob,8,2,'#0a5a6b'); p.px(19,34+bob,'#fcee0a');
    }
    if (type === 'punk'){                                      /* torn open jacket, bare chest */
      p.span(17+bob,17,22,cfg.skin); p.span(20+bob,18,21,cfg.skin);
      p.r(19,18+bob,2,5,'#8a5f3d'); p.px(20,20+bob,'#ff2e88');
    }
    if (type === 'runner'){ p.r(15,17+bob,10,7,'#f2f2ea'); p.r(19,18+bob,2,5,'#ff5c9e'); }
    if (type === 'corp'){                                      /* white uniform, yellow tie + epaulettes */
      p.r(11,15+bob,6,3,'#fcee0a'); p.r(23,15+bob,6,3,'#fcee0a');
      p.r(19,16+bob,2,9,'#fcee0a'); p.px(19,16+bob,'#14171e');
      p.r(13,20+bob,4,3,'#14171e'); p.px(14,21+bob,'#ff003c');
      p.r(12,25+bob,16,2,'#14171e');
    }
    if (type === 'brute'){                                     /* giant orange shoulder pads */
      p.box(0,10+bob,10,7,'#e65c00'); p.r(1,11+bob,8,2,'#ffc46b'); p.r(1,15+bob,8,1,'#8f3c00');
      p.box(30,10+bob,10,7,'#cc5200'); p.r(31,11+bob,8,2,'#ff2e9e'); p.r(31,15+bob,8,1,'#fcee0a');
      p.r(14,20+bob,12,3,'#14171c'); p.r(18,21+bob,4,2,'#fcee0a');
    }
    if (type === 'boss'){
      p.box(16,18+bob,8,8,'#0c0e11'); p.r(18,20+bob,4,4,'#c41430'); p.r(19,21+bob,2,2,'#e8e8e0');
      p.r(8,14+bob,24,2,'#303842');
      for (i=0;i<6;i++) p.r(9+i*4,26+bob,2,2,i%2 ? '#8a7a14' : '#0e1016');
    }
    if (type === 'brute'){ p.box(17,23+bob,6,4,'#0c0e11'); p.px(19,24+bob,'#fcee0a'); }
    p.limb(pose.armL,cfg.arm,cfg.coat,cfg.coat2); p.limb(pose.armR,cfg.arm,cfg.coat,cfg.coat2);
    [pose.armL,pose.armR].forEach(function(arm){
      p.fist(arm[2][0],arm[2][1],type==='boss'||type==='brute' ? '#303842' : cfg.skin,'#6b4a30');
    });
    if (type === 'sakura'){                                    /* wide kimono sleeves */
      [pose.armL,pose.armR].forEach(function(arm){
        p.r(arm[1][0]-4,arm[1][1]-2,9,9,K);
        p.r(arm[1][0]-3,arm[1][1]-1,7,7,'#a8144e');
        p.r(arm[1][0]-3,arm[1][1]+4,7,2,'#e8c4d4');
      });
    }
    var hx = pose.armR[2][0], hy = pose.armR[2][1];
    if (type === 'punk'){                                      /* nail bat, magenta wrap */
      p.line(hx,hy,hx+10,hy-11,7,K); p.line(hx,hy,hx+10,hy-11,5,'#8a5a2a');
      p.line(hx+6,hy-7,hx+10,hy-11,3,'#ff2e88');
      p.px(hx+8,hy-12,'#ffffff'); p.px(hx+11,hy-9,'#ffffff'); p.px(hx+6,hy-10,'#ffffff');
    } else if (type === 'sakura'){                             /* long neon-pink katana */
      var tipS = poseName === 'atk2' ? [45,hy+8] : (poseName === 'atk0' || poseName === 'atk1')
        ? [hx-11,hy-11] : [hx+13,hy+6];
      p.line(hx+1,hy-1,tipS[0],tipS[1],7,K);
      p.line(hx+1,hy-1,tipS[0],tipS[1],5,'#ff5c9e');
      p.line(hx+2,hy-3,tipS[0],tipS[1]-2,2,'#ffffff');
      p.r(hx-2,hy-3,5,5,'#fcee0a'); p.r(hx-1,hy-2,3,3,K);
      if (poseName === 'atk2'){ p.r(36,10+bob,6,2,'#ff8ac2'); p.r(41,18+bob,5,2,'#ffffff'); }
    } else if (type === 'runner'){                             /* short pink knife */
      var tipR = poseName === 'atk2' ? [42,hy+6] : [hx+9,hy+4];
      p.line(hx+1,hy-1,tipR[0],tipR[1],5,K); p.line(hx+1,hy-1,tipR[0],tipR[1],3,'#e8ecf0');
      p.r(hx-1,hy-2,4,4,'#ff5c9e');
    } else if (type === 'hacker'){                             /* deck + cyan arcs */
      p.box(hx+1,hy-7,7,9,'#0c1014'); p.r(hx+2,hy-6,5,5,'#00e5ee'); p.px(hx+3,hy-1,'#fcee0a');
      p.line(hx+7,hy-5,hx+12,hy-10,3,K); p.line(hx+7,hy-5,hx+12,hy-10,2,'#00e5ee');
      p.line(hx+8,hy+1,hx+13,hy-2,3,K); p.line(hx+8,hy+1,hx+13,hy-2,2,'#ff2e88');
      p.px(hx+12,hy-11,'#ffffff');
    } else if (type === 'corp'){                               /* white-yellow rifle */
      p.r(Math.min(hx-3,30),hy-4,16,7,K); p.r(Math.min(hx-2,31),hy-3,14,5,'#f2f2ea');
      p.r(Math.min(hx+9,42),hy-3,4,3,'#fcee0a'); p.px(Math.min(hx+12,45),hy-2,'#ff003c');
      p.r(Math.min(hx+2,35),hy+2,4,4,'#14171e');
    } else if (type === 'boss'){
      for (i=0;i<3;i++){ p.line(hx+2,hy-3+i*3,hx+9,hy-5+i*3,3,K);
                         p.line(hx+2,hy-3+i*3,hx+9,hy-5+i*3,2,'#b8bcc2'); }
    } else if (type === 'brute'){                              /* giant orange mech fist */
      p.r(hx-6,hy-6,13,12,K); p.r(hx-5,hy-5,11,10,'#ff7a1a');
      p.r(hx-5,hy-5,11,3,'#ffc46b'); p.r(hx-1,hy-2,3,3,'#fcee0a');
      p.r(hx-5,hy+3,11,2,'#8f3c00');
    }
    p.face(bob,cfg.skin,'#8a5f3d',cfg.eye,false,poseName);
    if (type === 'punk'){                                      /* tall lime mohawk */
      var mohawk = ['#8ee63a','#00e5ee','#ff2e88'][variant % 3];
      [[0,18,21],[1,17,22],[2,17,22],[3,16,23],[4,16,23],[5,15,18],[5,21,24],[6,15,15],[6,24,24]]
        .forEach(function(rw){ p.span(rw[0]+bob,rw[1]-1,rw[2]+1,K); p.span(rw[0]+bob,rw[1],rw[2],mohawk); });
      p.r(18,0+bob,3,3,mohawk); p.px(19,0+bob,'#ffffff');
      p.r(13,6+bob,3,5,'#14171e'); p.r(24,6+bob,3,5,'#14171e');
      p.r(14,11+bob,2,2,'#fcee0a');                            /* nose ring glint */
    } else if (type === 'sakura'){
      [[1,16,23],[2,14,25],[3,13,26],[4,13,16],[4,24,26],[5,13,15],[5,25,26],[6,13,14],[6,25,26]]
        .forEach(function(rw){ p.span(rw[0]+bob,rw[1]-1,rw[2]+1,K); p.span(rw[0]+bob,rw[1],rw[2],'#ffd7e8'); });
      p.r(10,6+bob,4,3,'#ff5c9e'); p.px(11,7+bob,'#ffffff');   /* sakura hairpin */
      p.r(19,2+bob,2,3,'#ff8ac2');
    } else if (type === 'hacker'){                             /* pointed hood, shadow face, cyan eyes */
      [[0,19,20],[1,17,22],[2,15,24],[3,13,26],[4,12,27],[5,11,14],[5,25,28],
       [8,11,13],[8,26,28],[11,11,13],[11,26,28],[14,10,14],[14,25,29]].forEach(function(rw){
        p.span(rw[0]+bob,rw[1]-2,rw[2]+2,K); p.span(rw[0]+bob,rw[1],rw[2],'#06333d');
      });
      p.r(19,0+bob,2,3,'#00e5ee');                             /* hood tip light */
      p.r(14,6+bob,12,8,'#02141a');                            /* face in shadow */
      p.r(15,9+bob,3,2,'#00e5ee'); p.r(21,9+bob,3,2,'#00e5ee');
      p.px(16,9+bob,'#ffffff'); p.px(22,9+bob,'#ffffff');
      p.r(13,5+bob,14,2,'#00e5ee');                            /* hood trim */
    } else if (type === 'runner'){                             /* backwards pink cap */
      p.r(13,2+bob,14,5,K); p.r(14,3+bob,12,3,'#e84a8a');
      p.r(4,5+bob,9,2,'#ffd7e8'); p.r(4,5+bob,9,1,K);          /* brim behind */
      p.r(19,3+bob,2,3,'#ffffff'); p.px(20,4+bob,'#ff2e88');
      p.r(13,7+bob,3,5,'#14171e'); p.r(24,7+bob,3,5,'#14171e');
    } else if (type === 'brute'){                              /* horned red mask */
      p.line(13,5+bob,7,0+bob,4,K); p.line(13,5+bob,8,1+bob,2,'#f2e8d8');
      p.line(26,5+bob,32,0+bob,4,K); p.line(26,5+bob,31,1+bob,2,'#f2e8d8');
      p.r(13,3+bob,14,12,K); p.r(14,4+bob,12,10,'#c41430'); p.r(14,4+bob,12,2,'#ff5c7a');
      p.r(14,8+bob,4,3,'#fcee0a'); p.r(22,8+bob,4,3,'#fcee0a');
      p.px(15,9+bob,'#ffffff'); p.px(23,9+bob,'#ffffff');
      p.r(16,12+bob,8,2,'#260a10');
      p.px(17,12+bob,'#ffffff'); p.px(20,12+bob,'#ffffff'); p.px(23,12+bob,'#ffffff');
      p.dither(13,10+bob,14,2,'#6b1022');
    } else if (type === 'corp'){                               /* white cap, yellow brim, red visor */
      p.r(13,2+bob,14,5,K); p.r(14,3+bob,12,3,'#dcdcd2');
      p.r(19,3+bob,2,3,'#fcee0a');
      p.r(22,6+bob,10,2,'#fcee0a'); p.r(22,6+bob,10,1,K);
      p.r(13,8+bob,14,3,K); p.r(14,9+bob,12,1,'#ff003c');
    } else if (type === 'boss'){
      p.r(13,2+bob,14,13,K); p.r(14,3+bob,12,11,'#303842'); p.r(15,3+bob,10,2,'#4a525e');
      p.r(14,7+bob,12,3,'#0c0e11'); p.r(15,8+bob,4,2,'#c41430'); p.r(22,8+bob,4,2,'#c41430');
      p.r(16,12+bob,8,2,'#0c0e11'); p.px(18,12+bob,'#b8bcc2'); p.px(21,12+bob,'#b8bcc2');
      p.dither(14,10+bob,12,2,'#181c24');
      p.r(10,5+bob,3,8,'#1e222c'); p.r(27,5+bob,3,8,'#1e222c');
    }
  }
  function paintDroneHD(p,pose){
    var bob = pose.bob, K = p.K;
    p.r(0,2+bob,13,4,K); p.r(1,3+bob,11,2,'#fcee0a'); p.dither(1,3+bob,11,2,'#14171e');
    p.r(27,2+bob,13,4,K); p.r(28,3+bob,11,2,'#fcee0a'); p.dither(28,3+bob,11,2,'#14171e');
    p.line(8,6+bob,14,10+bob,4,'#565e68'); p.line(32,6+bob,26,10+bob,4,'#565e68');
    p.box(6,8+bob,28,14,'#f2f2ea'); p.r(7,9+bob,26,3,'#fcee0a');
    p.dither(26,13+bob,6,7,'#b8bcc2');
    p.r(10,14+bob,5,5,'#14171e'); p.r(25,14+bob,5,5,'#14171e');
    p.box(15,11+bob,10,10,'#0c0e11'); p.r(17,13+bob,6,6,'#ff1744'); p.r(19,15+bob,2,2,'#ffffff');
    p.r(11,20+bob,18,2,'#14171e'); p.px(13,20+bob,'#fcee0a'); p.px(26,20+bob,'#00e5ee');
    p.line(14,22+bob,11,27+bob,3,'#262c36'); p.line(26,22+bob,29,27+bob,3,'#262c36');
    p.r(19,7+bob,2,2,'#c41430');
  }
  function hdImage(kind,id,poseName,berserk,gear,variant){
    var key = kind + ':' + id + ':' + poseName + ':' + (berserk ? 'bz' : 'nm') + ':' +
      (gear ? gear.key : 'clean') + ':' + (variant || 0);
    if (hdCache[key]) return hdCache[key];
    var cv = document.createElement('canvas');
    cv.width = HD_W * HD_SS; cv.height = (id === 'drone' ? 34 : HD_H) * HD_SS;
    var p = hdPainter(cv), pose = HD_POSES[poseName] || HD_POSES.idle0;
    /* merc keeps the gun arm at shoulder height through the attack stages
       (the shared poses raise the fist overhead for the katana / charge) */
    if (kind === 'hero' && id === 'merc' && HD_MERC_ARM[poseName]){
      pose = Object.assign({}, pose, { armR:HD_MERC_ARM[poseName] });
    }
    if (kind === 'enemy'){
      if (id === 'drone') paintDroneHD(p,pose);
      else paintEnemyHD(p,id,variant || 0,pose,poseName);
    } else if (id === 'netrunner') paintNetrunner(p,pose,poseName,berserk,gear);
    else if (id === 'merc') paintMerc(p,pose,poseName,berserk,gear);
    else paintSamurai(p,pose,poseName,berserk,gear);
    /* baked silhouette: forward hunch shear + low crouch squash anchored
       at the feet — head and shoulders pitch ahead of the hips, legs stay
       planted wide. Swordsman hunches deepest, heavy least. */
    var hunch = id === 'drone' ? 0
      : (kind === 'hero' ? 0.035 : 0.045); /* no front-tilt shear: 3/4 read is baked into face/shoulders */
    var out = document.createElement('canvas');
    out.width = cv.width; out.height = cv.height;
    var oc = out.getContext('2d');
    oc.imageSmoothingEnabled = true; oc.imageSmoothingQuality = 'high';
    if (hunch > 0){
      oc.transform(1, 0, -hunch, 0.985, hunch * cv.height, cv.height * 0.015);
    }
    oc.drawImage(cv, 0, 0);
    /* refined-pixel finish: warm top light, lavender ambient, pink/cyan
       neon edge tint, deep foot shadow — soft colour steps, no mosaic */
    oc.save(); oc.setTransform(1,0,0,1,0,0);
    oc.globalCompositeOperation = 'source-atop';
    var vg = oc.createLinearGradient(0,0,0,out.height);
    vg.addColorStop(0,'rgba(255,220,245,0.05)');
    vg.addColorStop(0.35,'rgba(255,255,255,0.02)');
    vg.addColorStop(0.72,'rgba(70,60,130,0.10)');
    vg.addColorStop(1,'rgba(2,0,12,0.16)');
    oc.fillStyle = vg; oc.fillRect(0,0,out.width,out.height);
    var lg = oc.createLinearGradient(0,0,out.width,0);
    lg.addColorStop(0,'rgba(255,46,158,0.07)');
    lg.addColorStop(0.32,'rgba(255,46,158,0)');
    lg.addColorStop(0.68,'rgba(0,229,238,0)');
    lg.addColorStop(1,'rgba(0,229,238,0.07)');
    oc.fillStyle = lg; oc.fillRect(0,0,out.width,out.height);
    var dg = oc.createLinearGradient(0,0,out.width,out.height);
    dg.addColorStop(0,'rgba(255,238,190,0.10)');
    dg.addColorStop(0.55,'rgba(255,238,190,0)');
    dg.addColorStop(1,'rgba(20,10,50,0.14)');
    oc.fillStyle = dg; oc.fillRect(0,0,out.width,out.height);
    oc.restore();
    cv = out;
    hdCache[key] = cv;
    return cv;
  }
  function hdTint(img,color){
    var key = img.width + 'x' + img.height + ':' + color + ':' +
      (img._hdKey || (img._hdKey = Math.random().toString(36).slice(2)));
    if (hdTintCache[key]) return hdTintCache[key];
    var cv = document.createElement('canvas');
    cv.width = img.width; cv.height = img.height;
    var c = cv.getContext('2d');
    c.drawImage(img,0,0);
    c.globalCompositeOperation = 'source-in';
    c.fillStyle = color; c.fillRect(0,0,cv.width,cv.height);
    hdTintCache[key] = cv;
    return cv;
  }
  /* anchor: bottom-centre at (x,y); face -1 flips.
     fx (optional): { lean, sx, sy } — lean shears the top of the body
     toward the facing direction by that many screen px (feet stay planted,
     pixel rows stay hard), sx/sy squash & stretch around the feet. */
  function drawHD(c,img,x,y,scale,face,alpha,tint,fx){
    var src = tint ? hdTint(img,tint) : img;
    var w = Math.round(src.width / HD_SS * scale), h = Math.round(src.height / HD_SS * scale);
    c.save(); c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high';
    if (alpha != null) c.globalAlpha = alpha;
    if (fx && (fx.lean || fx.sx !== 1 || fx.sy !== 1)){
      c.translate(Math.round(x),Math.round(y));
      c.scale(face && face < 0 ? -1 : 1,1);
      c.transform(fx.sx || 1,0,-(fx.lean || 0)/h,fx.sy || 1,0,0);
      c.drawImage(src,Math.round(-w/2),-h,w,h);
    } else if (face && face < 0){
      c.translate(Math.round(x),0); c.scale(-1,1);
      c.drawImage(src,Math.round(-w/2),Math.round(y)-h,w,h);
    } else c.drawImage(src,Math.round(x-w/2),Math.round(y)-h,w,h);
    c.restore();
  }

  var fineIconCache = (typeof WeakMap !== 'undefined') ? new WeakMap() : null;
  function paintFineIcon(cv, img){
    if (!img) return;
    if (cv.width < 64){ cv.width = 64; cv.height = 64; }
    /* level-up cards / skill dock repaint the same icons on every choice:
       paint the gradient+shadow version once, then stamp the cache */
    var cached = fineIconCache && fineIconCache.get(img);
    if (cached){
      cv.getContext('2d').drawImage(cached, 0, 0, cv.width, cv.height);
      return;
    }
    var off = document.createElement('canvas'); off.width = 64; off.height = 64;
    var c = off.getContext('2d'), W2 = 64, H2 = 64;
    c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high';
    var bg = c.createLinearGradient(0,0,W2,H2);
    bg.addColorStop(0,'#2a0f4e'); bg.addColorStop(.55,'#120a33'); bg.addColorStop(1,'#041a2e');
    c.fillStyle = bg; c.fillRect(0,0,W2,H2);
    c.fillStyle = 'rgba(255,46,158,.35)'; c.fillRect(0,0,W2,3);
    c.fillStyle = 'rgba(0,229,238,.35)'; c.fillRect(0,H2-3,W2,3);
    for (var gy=6;gy<H2-4;gy+=8) for (var gx=6;gx<W2-4;gx+=8)
      if (((gx/8)+(gy/8))%2===0){ c.fillStyle='rgba(138,92,255,.13)'; c.fillRect(gx,gy,4,4); }
    c.save(); c.shadowColor='rgba(255,46,158,.75)'; c.shadowBlur=7;
    c.drawImage(img, 5, 5, W2-10, H2-10); c.restore();
    c.globalCompositeOperation='source-atop';
    var sheen=c.createLinearGradient(0,0,W2,H2);
    sheen.addColorStop(0,'rgba(255,255,255,.20)'); sheen.addColorStop(.42,'rgba(255,255,255,0)');
    sheen.addColorStop(1,'rgba(0,229,238,.16)'); c.fillStyle=sheen; c.fillRect(0,0,W2,H2);
    c.globalCompositeOperation='source-over';
    c.strokeStyle='rgba(255,255,255,.55)'; c.lineWidth=2; c.strokeRect(1,1,W2-2,H2-2);
    if (fineIconCache) fineIconCache.set(img, off);
    cv.getContext('2d').drawImage(off, 0, 0, cv.width, cv.height);
  }
  function paintSkillIcons(scope) {
    var root = scope || document;
    var list = root.querySelectorAll('canvas[data-icon]');
    for (var i = 0; i < list.length; i++) {
      paintFineIcon(list[i], getSprite(list[i].getAttribute('data-icon')));
    }
    var avs = root.querySelectorAll('canvas[data-pavatar]');
    for (var j = 0; j < avs.length; j++)
      paintPlayerAvatar(avs[j], avs[j].getAttribute('data-pavatar'));
  }


  /* ===== SD pixel heroes everywhere =====
     Combat, class cards, paper doll, home and avatars all use the same
     8-direction weaponless SD sheets (menu/avatar show the down frame
     enlarged); the selected weapon is drawn over the hand anchor. */

  /* ===== sprite sheets =====
     Sheets are pre-keyed (black background removed at build time);
     frames are sliced into cached canvases once on load, tinted
     silhouettes (hurt flash, ghosts, auras) are cached per frame.
     fig = figure height as a fraction of cell height,
     feet = feet baseline as a fraction of cell height. */
  var SHEETS = {};
  /* Per-frame anchors, measured from the sheet art. The generated walk
     strips drift: the torso centre moves up to 40px across the 4 cells
     (merc 174->134), so slicing equal cells and centring each one made
     the body jump sideways every frame change — the "teleport" feel.
     Each frame now carries [torsoCx, feetY, figureH, eyeX, eyeY] as
     fractions of the cell, and drawSheet pins torso centre + feet to
     the entity position at a uniform figure height for every frame. */

  /* ===== sunglasses + facial cyberware: baked into the v4 sheet art =====
     The holo8-*.webp hero textures themselves carry, per 8-direction frame:
     the merc-style sunglasses (black frame, trapezoid lenses, bridge,
     temple arms diving under the hair, contact shadow on the cheek) in
     samurai yellow / netrunner cyan / merc red, plus 2077-style cheek-jaw
     implant seams with glow nodes (amber zigzag / cyan curve / red jaw
     seam), clipped to the face and tilted with each head pose. Nothing
     is drawn over the heroes at runtime, so the glasses can never lag,
     detach or vanish on the front frame; combat / class cards / paper
     doll / avatars all read the same pixels. Back frames stay clean
     (hair covers the strap). This pass now only paints the enemies'
     faction implant lines. */
  function paintFaceCyberware(cv, key, idx, anch){
    var w = cv.width, h = cv.height, c = cv.getContext('2d');
    var u = h / 256;                       /* design unit */
    c.save(); c.lineJoin = 'round'; c.lineCap = 'round';
    function line(pts, col, lw, glow){
      if (glow){ c.save(); c.globalCompositeOperation = 'lighter';
        c.globalAlpha = 0.35; c.strokeStyle = col; c.lineWidth = lw * 3.2;
        c.beginPath(); c.moveTo(pts[0][0], pts[0][1]);
        for (var i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]);
        c.stroke(); c.restore(); }
      c.strokeStyle = '#05070a'; c.lineWidth = lw + 2.6 * u;
      c.beginPath(); c.moveTo(pts[0][0], pts[0][1]);
      for (var j = 1; j < pts.length; j++) c.lineTo(pts[j][0], pts[j][1]);
      c.stroke();
      c.strokeStyle = col; c.lineWidth = lw;
      c.beginPath(); c.moveTo(pts[0][0], pts[0][1]);
      for (var k = 1; k < pts.length; k++) c.lineTo(pts[k][0], pts[k][1]);
      c.stroke();
    }
    function dot(x, y, r, col){
      c.save(); c.globalCompositeOperation = 'lighter'; c.globalAlpha = 0.4;
      c.fillStyle = col; c.beginPath(); c.arc(x, y, r * 2.4, 0, 6.2832); c.fill();
      c.restore();
      c.fillStyle = '#05070a'; c.beginPath(); c.arc(x, y, r + 1.3 * u, 0, 6.2832); c.fill();
      c.fillStyle = col; c.beginPath(); c.arc(x, y, r, 0, 6.2832); c.fill();
      c.fillStyle = '#ffffff'; c.beginPath(); c.arc(x, y, r * 0.38, 0, 6.2832); c.fill();
    }
    function ring(x, y, rx, ry, col, lw){
      c.strokeStyle = '#05070a'; c.lineWidth = lw + 2.6 * u;
      c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, 6.2832); c.stroke();
      c.strokeStyle = col; c.lineWidth = lw;
      c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, 6.2832); c.stroke();
    }
    c.restore(); return; /* holo art bakes glasses + implant lines; never paint over it */
    /* enemies: faction implant lines (single top-down pose) */
    var cx = w * 0.5;
    if (key === 'enemy-punk'){
      line([[cx - 52 * u, h * 0.30], [cx - 30 * u, h * 0.36], [cx + 30 * u, h * 0.36],
            [cx + 52 * u, h * 0.30]], '#00e5ee', 3 * u, true);
      dot(cx - 26 * u, h * 0.375, 3 * u, '#ff2e9e');
      dot(cx + 26 * u, h * 0.375, 3 * u, '#ff2e9e');
    } else if (key === 'enemy-katana'){
      line([[cx - 44 * u, h * 0.34], [cx + 44 * u, h * 0.34]], '#ffd7e8', 2.6 * u, false);
      dot(cx - 24 * u, h * 0.375, 3 * u, '#ff5c9e');
      dot(cx + 24 * u, h * 0.375, 3 * u, '#ff5c9e');
      line([[cx, h * 0.16], [cx, h * 0.30]], '#ff5c9e', 2.2 * u, true);
    } else if (key === 'enemy-hacker' || key === 'corp-heavy' || key === 'boss-heavy'){
      var ec = key === 'enemy-hacker' ? '#00e5ee' : '#ff1744';
      dot(cx - 25 * u, h * 0.36, 3.4 * u, ec);
      dot(cx + 25 * u, h * 0.36, 3.4 * u, ec);
      line([[cx - 25 * u, h * 0.36], [cx - 25 * u, h * 0.46], [cx - 12 * u, h * 0.46]],
           ec, 2.2 * u, true);
      line([[cx + 25 * u, h * 0.36], [cx + 25 * u, h * 0.46], [cx + 12 * u, h * 0.46]],
           ec, 2.2 * u, true);
    } else if (key === 'enemy-heavy'){
      line([[cx - 52 * u, h * 0.42], [cx - 18 * u, h * 0.42]], '#ffb01a', 3.4 * u, true);
      line([[cx + 18 * u, h * 0.42], [cx + 52 * u, h * 0.42]], '#ffb01a', 3.4 * u, true);
      line([[cx, h * 0.30], [cx, h * 0.52]], '#ff7a1a', 2.4 * u, false);
      dot(cx, h * 0.55, 2.8 * u, '#ffb01a');
    }
    c.restore();
  }
  function loadSheet(key, src, fig, feet, anchors, frameCount){
    var sh = { frames:null, tints:{}, fig:fig, feet:feet, fw:0, fh:0,
      anchors:anchors };
    SHEETS[key] = sh;
    var im = new Image();
    im.onload = function(){
      var nf = frameCount || 4;
      var fw = Math.floor(im.naturalWidth / nf), fh = im.naturalHeight, fr = [];
      /* pre-scale frames once to ~2x display height: drawing full-size
         sources down to ~60x80 for dozens of enemies every frame was
         the main fill-rate cost on phones. v0.1.21 sheets ship at
         2160x240 (270x240 cells), so 240 is the native frame height —
         no upscale at load, smaller source rects every frame */
      var ph = 240, pw = Math.round(fw * ph / fh);
      for (var i = 0; i < nf; i++){
        var cv = document.createElement('canvas'); cv.width = pw; cv.height = ph;
        var cc = cv.getContext('2d');
        cc.imageSmoothingEnabled = true; cc.imageSmoothingQuality = 'high';
        cc.drawImage(im, i * fw, 0, fw, fh, 0, 0, pw, ph);
        shadeSpriteFrame(cv);
        paintFaceCyberware(cv, key, i, anchors && anchors[i]);
        fr.push(cv);
      }
      sh.frames = fr; sh.fw = pw; sh.fh = ph;
      /* repaint after paint, scoped to the menu: a sheet landing must
         never stall a tap that is already in flight */
      deferAfterPaint(function(){
        if (typeof paintSkillIcons === 'function') paintSkillIcons($('startOverlay'));
        if (typeof paintGuildArt === 'function' && $('guildOverlay'))
          paintGuildArt($('guildOverlay'));
        if (typeof drawPortraits === 'function') drawPortraits();
        if (typeof drawDollCanvases === 'function') drawDollCanvases();
      });
    };
    im.decoding = 'async';
    loadAssetImg(im, src);
    /* decode off the main thread where supported, so slicing in onload
       never stalls a menu tap that lands while sheets are arriving */
    if (im.decode) im.decode().catch(function(){});
  }
  /* Bake light/shadow into every sprite frame once at load (heroes and
     enemies alike): warm key light from top-left, cool shadow pooling
     at the bottom-right, plus a pale rim crescent on the lit edge.
     Zero per-frame cost in combat; SD proportions/readability kept. */
  function shadeSpriteFrame(cv){
    /* holo finish: the sheets already carry neon outline, scanlines and
       glitch fragments, so the bake is only a gentle contrast/saturation
       lift for combat-size readability — no outline growth, no colour
       wash, representative colours stay exact */
    var w = cv.width, h = cv.height, c = cv.getContext('2d');
    var base = document.createElement('canvas');
    base.width = w; base.height = h;
    base.getContext('2d').drawImage(cv, 0, 0);
    c.save();
    c.clearRect(0, 0, w, h);
    try { c.filter = 'contrast(1.10) saturate(1.16) brightness(1.03)'; } catch (e) {}
    c.drawImage(base, 0, 0);
    try { c.filter = 'none'; } catch (e) {}
    c.restore();
  }
  /* tiny top-down chibi sheets: heroes keep a 4-frame walk cycle
     (anchors measured per frame: torso cx / head-aligned feet / figure
     height / eye centre / eye half-separation, all cell fractions);
     the four street enemies are single poses whose walk comes from
     bob + sway in drawEnemy. Corp security and the boss keep the old
     side-view heavy sheet, shrunk to the tiny proportion band. */
  /* 8-direction weaponless SD heroes: frames are directions
     [down, down-left, left, up-left, up, up-right, right, down-right],
     normalised to one figure height / feet line at build time.
     Anchors: [torsoCx, feet, figH, eyeCx, eyeY, eyeHalfSep, eyeCount]
     cell fracs. Eye points are MEASURED per frame from the sheet art
     (samurai eye dashes, merc sunglass lenses; netrunner uses the supplied v2 sheet,
     purple-blue long hair, face visible front/diagonal/profile). The old
     uniform anchor put both eyes at the front-face spot in every
     direction, so turning while berserk left the red eyes floating
     off the face. Count: front/diagonal-fringe = 2, profile and
     diagonal (art shows one eye/lens) = 1, back = 0 (rim tint only). */
  function HERO8_ANCH(eyes){
    return eyes.map(function(e){
      return [0.5, 0.9625, 0.9375, e[0], e[1], e[2], e[3]];
    });
  }
  /* holo 8-direction heroes generated from the approved frontal art
     (yellow samurai / black long-hair cyan netrunner / orange long-hair
     merc, unified set 2026-12-12). All three sheets share one figure
     height / feet line (fig .9375 / feet .9625 of the cell (270x240 since v0.1.21)),
     normalised at build time; do not warp them again.
     Eye anchors below were measured on the current sheets, lens centre
     per direction: front = both lenses, diagonal/profile = the one
     lens the art shows (at the face edge, not the head centre),
     back = none. The bowed front/diagonal heads put the lens line
     lower (.42-.50) than the upright profiles (.32-.44). */
  loadSheet('hero-samurai',   window.__A[2],   0.9375, 0.9625,
    HERO8_ANCH([
      [0.500, 0.490, 0.070, 2], [0.370, 0.465, 0, 1],
      [0.360, 0.435, 0, 1],     [0.500, 0.500, 0, 0],
      [0.500, 0.500, 0, 0],     [0.500, 0.500, 0, 0],
      [0.640, 0.435, 0, 1],     [0.630, 0.475, 0, 1]]), 8);
  loadSheet('hero-netrunner', window.__A[3], 0.9375, 0.9625,
    HERO8_ANCH([
      [0.500, 0.500, 0.075, 2], [0.350, 0.440, 0, 1],
      [0.345, 0.320, 0, 1],     [0.360, 0.220, 0, 1],
      [0.500, 0.500, 0, 0],     [0.640, 0.220, 0, 1],
      [0.655, 0.320, 0, 1],     [0.650, 0.470, 0, 1]]), 8);
  loadSheet('hero-merc',      window.__A[4],      0.9375, 0.9625,
    HERO8_ANCH([
      [0.500, 0.415, 0.075, 2], [0.345, 0.415, 0, 1],
      [0.360, 0.375, 0, 1],     [0.375, 0.240, 0, 1],
      [0.500, 0.500, 0, 0],     [0.625, 0.280, 0, 1],
      [0.640, 0.325, 0, 1],     [0.655, 0.475, 0, 1]]), 8);
  /* holo enemies, 8-direction sheets at hero spec (270x240 cells since v0.1.21,
     fig .9375 / feet .9625, frames [down, down-left, left, up-left,
     up, up-right, right, down-right]): green-mohawk mantis street
     punk, pink night-sakura katana, hooded deep-net cult, armoured
     brute (corp security / boss reuse the brute with their own rings) */
  var ENEMY8_ANCH = [];
  for (var ea = 0; ea < 8; ea++) ENEMY8_ANCH.push([0.5, 0.9625, 0.9375]);
  loadSheet('enemy-punk',   window.__A[5],   0.9375, 0.9625, ENEMY8_ANCH, 8);
  loadSheet('enemy-katana', window.__A[6], 0.9375, 0.9625, ENEMY8_ANCH, 8);
  loadSheet('enemy-hacker', window.__A[7], 0.9375, 0.9625, ENEMY8_ANCH, 8);
  loadSheet('enemy-heavy',  window.__A[8],  0.9375, 0.9625, ENEMY8_ANCH, 8);
  loadSheet('corp-heavy',   window.__A[8],  0.9375, 0.9625, ENEMY8_ANCH, 8);
  loadSheet('boss-heavy',   window.__A[8],  0.9375, 0.9625, ENEMY8_ANCH, 8);
  /* sedative taskforce (10:00+ hunter): black armour, honeycomb green
     multi-eye optical mask, green holo outline — v5 final design */
  loadSheet('enemy-maxtac', window.__A[9], 0.9375, 0.9625, ENEMY8_ANCH, 8);
  function sheetReady(key){ var sh = SHEETS[key]; return !!(sh && sh.frames); }
  function sheetTint(sh, idx, color){
    var k = idx + '|' + color;
    if (sh.tints[k]) return sh.tints[k];
    var src = sh.frames[idx], cv = document.createElement('canvas');
    cv.width = src.width; cv.height = src.height;
    var c = cv.getContext('2d');
    c.drawImage(src, 0, 0);
    c.globalCompositeOperation = 'source-in';
    c.fillStyle = color; c.fillRect(0, 0, cv.width, cv.height);
    sh.tints[k] = cv;
    return cv;
  }
  /* draw one frame anchored at feet (x, feetY); height = figure height.
     opts: face (-1 flips), alpha, tint, lean (head shear px), sx, sy
     (sy negative = wet-ground reflection below the feet).
     Digital glitch (opts.glitch = intensity, main body stamps only):
     RGB-split tinted silhouettes hug the contour, and in short seeded
     bursts 1-2 horizontal slice bands of the figure shear sideways
     with a neon data bar — moderate by default so the figure stays
     readable, stronger in berserk, frozen solid (opts.frozen: the
     slice stops moving) on enemies caught in neural slow-time.
     Cost: 2 small tinted stamps + at most 2 band draws, and only
     where callers pass glitch; crowd/perf gating lives at call sites. */
  function drawSheet(c, key, idx, x, feetY, height, opts){
    var sh = SHEETS[key];
    if (!sh || !sh.frames) return false;
    opts = opts || {};
    /* walk crossfade: in the last 45% of a frame step, blend into the
       next frame so legs interpolate instead of snapping (opts.phase) */
    if (opts.phase != null && opts.blend && sh.frames.length > 1){
      var fp = opts.phase / (Math.PI / 2);
      var fi = Math.floor(fp), frac = fp - fi;
      var baseA = opts.alpha != null ? opts.alpha : 1;
      if (frac > 0.55){
        var k = (frac - 0.55) / 0.45; k = k * k * (3 - 2 * k);
        var o1 = { face:opts.face, tint:opts.tint, lean:opts.lean,
          rot:opts.rot, sx:opts.sx, sy:opts.sy, alpha:baseA * (1 - k),
          glitch:opts.glitch, gSeed:opts.gSeed, frozen:opts.frozen,
          gCols:opts.gCols };
        var o2 = { face:opts.face, tint:opts.tint, lean:opts.lean,
          rot:opts.rot, sx:opts.sx, sy:opts.sy, alpha:baseA * k,
          glitch:opts.glitch, gSeed:opts.gSeed, frozen:opts.frozen,
          gCols:opts.gCols };
        drawSheet(c, key, fi, x, feetY, height, o1);
        drawSheet(c, key, fi + 1, x, feetY, height, o2);
        return true;
      }
      idx = fi;
    }
    idx = ((idx % sh.frames.length) + sh.frames.length) % sh.frames.length;
    var anch = sh.anchors[idx] || sh.anchors[0];
    var src = opts.tint ? sheetTint(sh, idx, opts.tint) : sh.frames[idx];
    var cellH = height / sh.fig, cellW = cellH * sh.fw / sh.fh;
    /* uniform figure height per frame + torso/feet pinned to (x, feetY);
       sub-pixel placement (no rounding) so slow movement glides */
    var fs = sh.fig / anch[2];
    var w = cellW * fs * (opts.sx || 1), h = cellH * fs * (opts.sy || 1);
    var gl = (!opts.tint && h > 0) ? (opts.glitch || 0) : 0;
    if (gl >= 0.4) {
      /* RGB dispersion: cyan / magenta contour ghosts, 1-3px off */
      var gCols = opts.gCols || ['#00e5ee', '#ff2e9e'];
      var gOff = 1 + gl * 1.4;
      var gA = Math.min(0.5, 0.24 + gl * 0.14) *
        (opts.alpha != null ? opts.alpha : 1);
      var gBase = { face:opts.face, lean:opts.lean, rot:opts.rot,
        sx:opts.sx, sy:opts.sy };
      gBase.alpha = gA; gBase.tint = gCols[0];
      drawSheet(c, key, idx, x - gOff, feetY, height, gBase);
      gBase.alpha = gA * 0.85; gBase.tint = gCols[1];
      drawSheet(c, key, idx, x + gOff, feetY - gOff * 0.4, height, gBase);
    }
    c.save();
    if (opts.alpha != null) c.globalAlpha = opts.alpha;
    c.translate(x, feetY);
    c.scale(opts.face && opts.face < 0 ? -1 : 1, 1);
    if (opts.rot && h > 0){ var hip = h * anch[1] * 0.55;
      c.translate(0, -hip); c.rotate(opts.rot); c.translate(0, hip); }
    if (opts.lean) c.transform(1, 0, -opts.lean / Math.max(1, Math.abs(h)), 1, 0, 0);
    c.drawImage(src, -anch[0] * w, -anch[1] * h, w, h);
    if (gl > 0) {
      /* slice burst: seeded, brief; frozen = one static displaced
         band + data bar that never moves (slow-time / menu art) */
      var seed = opts.gSeed || 0;
      var bucket = opts.frozen ? 0
        : Math.floor(performance.now() / 110);
      var burst = opts.frozen ||
        hash2(seed * 13.73 + 4.1, bucket * 0.917) < 0.07 + gl * 0.15;
      if (burst) {
        var nBand = gl > 1.1 ? 2 : 1;
        for (var bi2 = 0; bi2 < nBand; bi2++) {
          var r1 = hash2(seed * 7.31 + bi2 * 31.7, bucket + bi2 * 57);
          var r2 = hash2(seed * 3.17 + bi2 * 17.3, bucket * 1.31 + bi2);
          var bandY = 0.10 + r1 * 0.72;            /* cell-height frac */
          var bandH = 0.05 + r2 * 0.09;
          var dx = (r2 > 0.5 ? 1 : -1) * (2 + gl * 2.6) * (0.6 + r1 * 0.7);
          c.drawImage(src, 0, bandY * src.height, src.width,
            bandH * src.height,
            -anch[0] * w + dx, -anch[1] * h + bandY * h, w, bandH * h);
          c.globalAlpha = (opts.alpha != null ? opts.alpha : 1) *
            Math.min(0.65, 0.3 + gl * 0.2);
          c.fillStyle = bi2 % 2 ? '#ff2e9e' : '#00e5ee';
          if (opts.gCols) c.fillStyle = opts.gCols[bi2 % 2];
          c.fillRect(-anch[0] * w + dx * 0.5,
            -anch[1] * h + (bandY + bandH) * h, w * (0.5 + r1 * 0.5),
            Math.max(1.5, h * 0.018));
          c.globalAlpha = opts.alpha != null ? opts.alpha : 1;
        }
      }
    }
    c.restore();
    return true;
  }
  /* walk-cycle frame from a walkPhase clock; crowd/perf step halves the
     animation rate so a full screen of enemies never drops frames */
  function walkFrame(phase, slow){
    return Math.floor(phase / (slow ? Math.PI : Math.PI / 2)) % 4;
  }
  /* 8-direction facing: frame order on the hero sheets is
     [down, down-left, left, up-left, up, up-right, right, down-right] */
  var DIR_ANG = [Math.PI/2, Math.PI*3/4, Math.PI, -Math.PI*3/4,
    -Math.PI/2, -Math.PI/4, 0, Math.PI/4];
  function dirIndex(ang){
    var i = Math.round((ang - Math.PI/2) / (Math.PI/4)) % 8;
    return i < 0 ? i + 8 : i;
  }
  /* hand anchor per direction, in figure-height units from the torso
     centre / feet line: [dx, up]. The weapon layer is pinned here so it
     rides the walk bob, the facing and the attack swing — one weapon,
     held in the hand, never a second baked one underneath.
     Measured from the skin-colour hand blobs on the current unified
     sheets (2026-12-12), weapon hand per direction; profile hands sit
     near the torso centre because the hair mass offsets the cell
     centre. GRIP8 = samurai (also drives the iaido sheath hip point). */
  var GRIP8 = [
    [ 0.216, 0.205], [ 0.076, 0.207], [ 0.032, 0.205], [ 0.187, 0.210],
    [ 0.190, 0.202], [ 0.187, 0.212], [-0.044, 0.205], [-0.116, 0.210]
  ];
  var GRIP8_BY_CLS = {
    samurai: GRIP8,
    netrunner: [
      [ 0.252, 0.227], [ 0.048, 0.226], [-0.013, 0.234], [ 0.131, 0.244],
      [ 0.182, 0.237], [ 0.047, 0.240], [ 0.046, 0.228], [-0.072, 0.228]
    ],
    merc: [
      [ 0.311, 0.250], [ 0.008, 0.180], [-0.002, 0.183], [ 0.130, 0.230],
      [ 0.222, 0.220], [ 0.186, 0.207], [ 0.043, 0.183], [-0.030, 0.179]
    ]
  };
  function gripPoint(clsId, dir, cx, feetY, height){
    var table = GRIP8_BY_CLS[clsId] || GRIP8;
    var g = table[dir] || table[0];
    return { x: cx + g[0] * height, y: feetY - g[1] * height };
  }
  function weaponLen(clsId, styleId, height){
    if (clsId === 'samurai')
      return height * (styleId === 'odachi' ? 0.78 : styleId === 'dual' ? 0.52 : 0.62);
    return height * (clsId === 'merc' ? 0.60 : 0.68);
  }

  /* ===== weapon appearance overlay =====
     The tiny sprites carry a baked default weapon; this layer draws the
     actually-selected weapon style over the hand so changing weapons
     changes what the character holds — in combat (swinging / recoiling
     with the attack), on the paper doll and on the weapon-pick cards.
     (x,y) is the grip, len the weapon length in px, angle where the
     blade/barrel points. Local space: grip at origin, +x = muzzle. */
  /* style energy colours shared by weapon art, muzzle flash, tracers
     and slash trails so each school reads at a glance */
  /* representative holo colours: yellow thermal katana, cyan hack arc,
     red shotgun blast — styles are shades inside the family */
  var WEAPON_FX = {
    samurai:   { iai:'#ffd23a', dual:'#ffe95e', odachi:'#ffb01a', em:'#fff3b0' },
    netrunner: { track:'#00e5ee', emg:'#37f4ff', virus:'#00c8d8', hackmark:'#7df9ff' },
    merc:      { pump:'#ff2233', auto:'#ff4655', fire:'#ff6a1a', shock:'#ff1744' }
  };
  function weaponFxColor(clsId, styleId){
    var m = WEAPON_FX[clsId] || {};
    return m[styleId] || '#fcee0a';
  }
  /* holo weapon bitmaps cut from the approved weapon sheet:
     yellow thermal katana / cyan smart SMG / red shotgun.
     grip = hand anchor as a fraction of the bitmap, w = width in the
     same 100-unit local space the vector art used */
  var HOLO_WEAPONS = {
    samurai:   { src:window.__A[10],  grip:[0.30,0.52], w:152, img:null, ready:false },
    netrunner: { src:window.__A[11],     grip:[0.42,0.62], w:126, img:null, ready:false },
    merc:      { src:window.__A[12], grip:[0.445,0.66], w:142, img:null, ready:false }
  };
  Object.keys(HOLO_WEAPONS).forEach(function(k){
    var hw = HOLO_WEAPONS[k], im = new Image();
    im.onload = function(){
      hw.img = im; hw.ready = true;
      deferAfterPaint(function(){
        if (typeof renderWeaponPick === 'function'){ weaponPickKey = ''; renderWeaponPick(); }
        if (typeof drawPortraits === 'function'){ portraitKey = ''; drawPortraits(); }
        if (typeof drawDollCanvases === 'function') drawDollCanvases();
      });
    };
    im.decoding = 'async'; loadAssetImg(im, hw.src);
  });
  /* all three classes: weapons pointing into the left half-plane are
     MIRRORED, not rotated 180° — plain rotation put the gun sight
     under the barrel / mag on top (upside-down gun) and the katana
     edge on the wrong side. scale(1,-1) inside the rotation keeps
     sight up / mag down / edge mirrored at every leftward angle.
     flipRef is the facing/attack direction, NOT the blade's instant
     sweep angle, so a slash crossing vertical never pops mid-cut;
     hysteresis band around vertical so carry sway crossing
     straight-down/up never flickers the flip. flipKey separates the
     dual off-hand (always the opposite mirror) from the main hand. */
  var WEAPON_FLIP = {};
  function weaponFlipY(clsId, angle, key){
    var k = key || clsId;
    var ca = Math.cos(angle), cur = WEAPON_FLIP[k] || 1;
    if (ca < -0.10) cur = -1;
    else if (ca > 0.10) cur = 1;
    WEAPON_FLIP[k] = cur;
    return cur;
  }
  function drawWeaponArt(c, clsId, styleId, x, y, len, angle, t, alpha, calm, flipRef, flipKey){
    alpha = alpha == null ? 1 : alpha;
    var hw = HOLO_WEAPONS[clsId];
    if (!hw || !hw.ready){
      c.save(); c.globalAlpha *= alpha;
      drawWeaponArtVector(c, clsId, styleId, x, y, len, angle, t, flipRef, flipKey);
      c.restore();
      return;
    }
    var u = len / 100, fx = weaponFxColor(clsId, styleId);
    var pulse = 0.72 + Math.sin((t || 0) * 9) * 0.28;
    c.save();
    c.translate(x, y); c.rotate(angle);
    c.scale(u, u * weaponFlipY(clsId, flipRef == null ? angle : flipRef, flipKey));
    var W = hw.w, H = W * hw.img.naturalHeight / hw.img.naturalWidth;
    var dx = -hw.grip[0] * W, dy = -hw.grip[1] * H;
    /* style energy halo in the family colour */
    c.save();
    c.globalCompositeOperation = 'lighter';
    c.globalAlpha = (0.20 + pulse * 0.12) * alpha * (1 - (calm||0) * 0.62);
    try { c.shadowColor = fx; c.shadowBlur = 16; } catch (e) {}
    c.drawImage(hw.img, dx, dy, W, H);
    c.restore();
    c.globalAlpha = alpha;
    c.drawImage(hw.img, dx, dy, W, H);
    /* glitch scanline slice: a thin band shears sideways in bursts */
    var bucket = Math.floor((t || 0) * 9);
    if ((calm||0) < 0.5 && hash2(bucket * 0.731, clsId.length * 3.7) < 0.34){
      var bandY = hash2(bucket * 1.37, 4.2) * 0.8 + 0.08;
      var bandH = 0.05 + hash2(bucket * 2.11, 9.1) * 0.07;
      var shear = (hash2(bucket * 3.3, 1.7) > 0.5 ? 1 : -1) * (2.5 + pulse * 2);
      c.drawImage(hw.img, 0, bandY * hw.img.naturalHeight,
        hw.img.naturalWidth, bandH * hw.img.naturalHeight,
        dx + shear, dy + bandY * H, W, bandH * H);
      c.save();
      c.globalCompositeOperation = 'lighter';
      c.globalAlpha = 0.55 * alpha; c.fillStyle = fx;
      c.fillRect(dx + shear * 0.5, dy + (bandY + bandH) * H, W * 0.55, 1.6);
      c.restore();
    }
    /* style accents over the shared holo body */
    c.save();
    c.globalCompositeOperation = 'lighter';
    c.lineJoin = 'round'; c.lineCap = 'round';
    if (clsId === 'samurai' && styleId === 'em'){
      c.strokeStyle = '#00e5ee'; c.lineWidth = 2.2; c.globalAlpha = 0.85 * alpha;
      var ph = Math.floor((t || 0) * 14) % 3;
      c.beginPath();
      c.moveTo(6, -9); c.lineTo(30, -15 + ph * 3); c.lineTo(52, -8);
      c.lineTo(76, -14 - ph * 2); c.lineTo(98, -7); c.stroke();
    } else if (clsId === 'netrunner' && styleId === 'emg'){
      c.strokeStyle = fx; c.lineWidth = 2; c.globalAlpha = 0.8 * alpha;
      var ph2 = Math.floor((t || 0) * 16) % 3;
      c.beginPath();
      c.moveTo(-30, -16); c.lineTo(-6, -22 + ph2 * 3); c.lineTo(20, -15);
      c.lineTo(46, -21 - ph2 * 2); c.stroke();
    } else if (clsId === 'merc' && styleId === 'fire'){
      c.globalAlpha = (0.5 + pulse * 0.3) * alpha; c.fillStyle = '#ff7a1a';
      for (var fi = 0; fi < 5; fi++){
        var fx0 = -34 + fi * 17;
        c.beginPath();
        c.moveTo(fx0, -H * 0.30); c.lineTo(fx0 + 6, -H * 0.30 - 9 - pulse * 5);
        c.lineTo(fx0 + 12, -H * 0.30); c.closePath(); c.fill();
      }
    } else if (styleId === 'odachi' || styleId === 'pump' || styleId === 'hackmark'){
      /* heavy styles: brighter core line along the barrel/blade */
      c.globalAlpha = (0.35 + pulse * 0.3) * alpha; c.fillStyle = '#ffffff';
      c.fillRect(dx + W * 0.34, dy + H * (clsId === 'samurai' ? 0.46 : 0.30),
        W * 0.58, 2.2);
    }
    c.restore();
    c.restore();
  }
  function drawWeaponArtVector(c, clsId, styleId, x, y, len, angle, t, flipRef, flipKey){
    var u = len / 100;
    c.save();
    c.translate(x, y); c.rotate(angle);
    c.scale(u, u * weaponFlipY(clsId, flipRef == null ? angle : flipRef, flipKey));
    c.lineJoin = 'round'; c.lineCap = 'round';
    function R(rx, ry, rw, rh, col){ c.fillStyle = col; c.fillRect(rx, ry, rw, rh); }
    function P(pts, col, stroke){
      c.beginPath(); c.moveTo(pts[0][0], pts[0][1]);
      for (var i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]);
      c.closePath(); c.fillStyle = col; c.fill();
      if (stroke){ c.strokeStyle = stroke; c.lineWidth = 2.2; c.stroke(); }
    }
    function arc(pts, col, w){
      c.beginPath(); c.moveTo(pts[0][0], pts[0][1]);
      for (var i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]);
      c.strokeStyle = col; c.lineWidth = w; c.stroke();
    }
    function glowDot(gx, gy, r, col, core){
      c.save(); c.globalCompositeOperation = 'lighter';
      var g = c.createRadialGradient(gx, gy, 0, gx, gy, r * 2.6);
      g.addColorStop(0, col); g.addColorStop(1, 'rgba(0,0,0,0)');
      c.globalAlpha = 0.55; c.fillStyle = g;
      c.beginPath(); c.arc(gx, gy, r * 2.6, 0, 6.2832); c.fill();
      c.restore();
      c.fillStyle = col;
      c.beginPath(); c.arc(gx, gy, r, 0, 6.2832); c.fill();
      c.fillStyle = core || '#ffffff';
      c.beginPath(); c.arc(gx, gy, r * 0.45, 0, 6.2832); c.fill();
    }
    var fx = weaponFxColor(clsId, styleId);
    var pulse = 0.72 + Math.sin((t || 0) * 9) * 0.28;
    if (clsId === 'samurai'){
      /* cyber thermal katana: dark steel body, molten glowing edge,
         circuit runes etched along the flat, heat sparks off the edge.
         iai = orange heat, dual = pink/violet, odachi = wide red-hot,
         em = cyan arc blade. */
      var wide = styleId === 'odachi', dual = styleId === 'dual',
          em = styleId === 'em';
      var bl = wide ? 92 : (dual ? 64 : 80);
      var bw = wide ? 12 : 6.5;
      var heat2 = styleId === 'iai' ? '#ffd23a'
        : dual ? '#b06bff' : wide ? '#ff7a1a' : '#7df9ff';
      R(-22, -3.4, 22, 6.8, '#100d0a');
      R(-22, -3.4, 22, 2, '#332619');
      for (var hw = 0; hw < 4; hw++){
        P([[-19 + hw * 5, 0], [-16.6 + hw * 5, -2.2], [-14.2 + hw * 5, 0],
           [-16.6 + hw * 5, 2.2]], fx);
      }
      glowDot(-23.5, 0, 2.6, fx);
      c.fillStyle = '#15181f';
      c.beginPath(); c.ellipse(-1, 0, 3.6, bw * 1.05, 0, 0, 6.2832); c.fill();
      c.strokeStyle = fx; c.lineWidth = 1.8; c.stroke();
      c.strokeStyle = '#05070a'; c.lineWidth = 1; c.stroke();
      c.save(); c.globalCompositeOperation = 'lighter';
      c.globalAlpha = 0.20 + pulse * 0.13;
      P([[0,-bw*1.5],[bl*0.84,-bw*1.25],[bl,0],[bl*0.84,bw*1.5],[0,bw*1.5]], fx);
      c.restore();
      P([[0,-bw*0.55],[bl*0.84,-bw*0.42],[bl,-bw*0.08],[bl*0.86,bw*0.42],[0,bw*0.55]],
        em ? '#17333d' : '#232833', '#05070a');
      P([[0,-bw*0.55],[bl*0.84,-bw*0.42],[bl*0.88,-bw*0.16],[0,-bw*0.14]],
        em ? '#2b5a6b' : '#4a5468');
      arc([[3,-bw*0.34],[bl*0.5,-bw*0.26],[bl*0.88,-bw*0.12]], '#dfe9f5', 1.6);
      arc([[1,bw*0.5],[bl*0.55,bw*0.4],[bl*0.9,bw*0.22],[bl,-bw*0.06]], fx, bw * 0.42);
      arc([[1,bw*0.5],[bl*0.55,bw*0.4],[bl*0.9,bw*0.22],[bl,-bw*0.06]],
        '#fff6e0', Math.max(1.4, bw * 0.16));
      var runeN = wide ? 5 : 4;
      for (var ri = 0; ri < runeN; ri++){
        var rx2 = 10 + ri * (bl - 24) / Math.max(1, runeN - 1);
        var ry2 = -bw * 0.02 + Math.sin(ri * 2.1) * bw * 0.1;
        var rr2 = (ri % 2 ? 2.4 : 3.1) * (wide ? 1.25 : 1);
        P([[rx2, ry2 - rr2], [rx2 + rr2, ry2], [rx2, ry2 + rr2], [rx2 - rr2, ry2]],
          ri % 2 ? heat2 : fx);
        if (ri < runeN - 1)
          arc([[rx2 + rr2, ry2], [rx2 + (bl - 24) / Math.max(1, runeN - 1) - rr2, ry2]],
            fx, 1.3);
      }
      if (styleId === 'iai'){
        for (var vi = 0; vi < 3; vi++) R(4 + vi * 6, -bw * 0.62, 3.4, 2.2, fx);
      }
      if (dual) R(6, -bw * 0.55, 5, bw * 1.1, '#b06bff');
      if (wide){
        arc([[6,-bw*0.2],[bl*0.6,-bw*0.14],[bl*0.88,-bw*0.05]], '#0d0f14', 2.6);
        glowDot(bl * 0.3, bw * 0.18, 2.2, fx);
        glowDot(bl * 0.62, bw * 0.14, 2.2, heat2);
      }
      if (em){
        var ph = Math.floor((t || 0) * 14) % 3;
        arc([[8,-bw-3],[22,-bw-9+ph*3],[34,-bw-2],[50,-bw-8-ph*2],[66,-bw-3]],
          '#00e5ee', 2.4);
        arc([[14,bw+4],[30,bw+9-ph*3],[46,bw+3],[60,bw+8]], '#7df9ff', 2);
      }
      c.save(); c.globalCompositeOperation = 'lighter';
      for (var si = 0; si < 5; si++){
        var sf = ((t || 0) * 1.7 + si * 0.23) % 1;
        var sx2 = bl * (0.18 + si * 0.17), sy2 = bw * 0.55 + sf * 7;
        c.globalAlpha = (1 - sf) * 0.8;
        c.fillStyle = si % 2 ? heat2 : fx;
        c.fillRect(sx2, sy2, 2.2, 2.2);
      }
      c.restore();
      glowDot(bl - 2, -bw * 0.05, 2.4, fx);
    } else if (clsId === 'netrunner'){
      /* smart SMG: panelled receiver, top rail + holo sight, energy
         core, glowing circuit traces, curved cell mag, school muzzle */
      var accent = fx;
      P([[-38,-4],[-30,-6],[-30,6],[-36,9]], '#141922', '#05070a');
      R(-32, -7.5, 60, 15, '#232b38'); c.strokeStyle = '#05070a';
      c.lineWidth = 2.2; c.strokeRect(-32, -7.5, 60, 15);
      R(-32, -7.5, 60, 4.5, '#39465a');
      R(-32, 4.5, 60, 3, '#141a24');
      R(-24, -3, 16, 7, '#1a212e'); c.strokeStyle = '#05070a';
      c.lineWidth = 1.4; c.strokeRect(-24, -3, 16, 7);
      for (var vt = 0; vt < 4; vt++) R(12 + vt * 4.4, -4.5, 2.2, 6, '#0d1119');
      [[-29,-5],[-29,5],[24,-5],[24,5]].forEach(function(sc){
        c.fillStyle = '#8a97a8';
        c.beginPath(); c.arc(sc[0], sc[1], 1.5, 0, 6.2832); c.fill();
      });
      arc([[-28,2],[-14,2],[-8,-2],[2,-2]], accent, 1.8);
      arc([[-28,-4],[-16,-4],[-10,0]], accent, 1.4);
      glowDot(6, -1, 4.6, accent);
      c.strokeStyle = '#05070a'; c.lineWidth = 1.6;
      c.beginPath(); c.arc(6, -1, 5.6, 0, 6.2832); c.stroke();
      R(-16, -11, 38, 3.4, '#12161d');
      for (var rl = 0; rl < 7; rl++) R(-14 + rl * 5.4, -12.4, 2.6, 1.8, '#2c3544');
      R(-6, -19, 17, 8.5, '#12161d'); c.strokeStyle = '#05070a';
      c.strokeRect(-6, -19, 17, 8.5);
      R(-3.5, -17, 12, 5, 'rgba(0,229,238,.22)');
      glowDot(2.5, -14.5, 1.9, accent);
      arc([[2.5,-17.5],[2.5,-11.5]], accent, 1.1);
      R(28, -4.5, 24, 8, '#12161d');
      R(28, -4.5, 24, 2.6, '#39465a');
      for (var hg = 0; hg < 4; hg++) R(31 + hg * 5.4, 0.5, 2.6, 2.6, accent);
      P([[-18,7.5],[-8,7.5],[-11,21],[-20,21]], '#12161d', '#05070a');
      arc([[-4,7.5],[2,12],[8,7.5]], '#39465a', 2);
      P([[10,7.5],[21,7.5],[19,27],[8,27]], '#1c2431', '#05070a');
      for (var mc = 0; mc < 3; mc++){
        c.save(); c.globalAlpha = 0.45 + pulse * 0.55;
        R(11.5, 11 + mc * 5.4, 7.5, 3.6, accent); c.restore();
      }
      if (styleId === 'track'){
        R(50, -5.5, 7, 11, '#232a35');
        c.save(); c.globalCompositeOperation = 'lighter'; c.globalAlpha = 0.5;
        R(52, -1.6, 22, 3.2, accent); c.restore();
        c.strokeStyle = accent; c.lineWidth = 2.4;
        c.beginPath(); c.arc(66, 0, 7, 0, 6.2832); c.stroke();
        arc([[66,-11],[66,-4]], accent, 2.2); arc([[66,4],[66,11]], accent, 2.2);
        glowDot(66, 0, 2.2, accent);
      } else if (styleId === 'emg'){
        for (var coil = 0; coil < 3; coil++){
          R(50 + coil * 7, -7, 4.4, 14, coil % 2 ? '#8a4dff' : accent);
          c.strokeStyle = '#05070a'; c.lineWidth = 1.4;
          c.strokeRect(50 + coil * 7, -7, 4.4, 14);
        }
        var ph2 = Math.floor((t || 0) * 16) % 3;
        arc([[-24,-12],[-10,-19+ph2*3],[4,-11],[18,-18-ph2*2],[34,-10]], accent, 2.6);
        arc([[-18,13],[-2,19-ph2*3],[14,12],[30,17]], '#d9b3ff', 2.2);
      } else if (styleId === 'virus'){
        R(50, -6, 16, 12, '#1e3312'); c.strokeStyle = '#05070a';
        c.strokeRect(50, -6, 16, 12);
        R(53, -3.5, 10, 7, accent);
        glowDot(58, 0, 2.6, accent, '#eaffea');
        R(-14, 8, 30, 10, '#223d16'); c.strokeStyle = '#05070a';
        c.strokeRect(-14, 8, 30, 10);
        R(-11, 10.5, 24, 5.5, accent);
        c.fillStyle = '#a8ff5e';
        [[-6,24],[4,28],[14,24]].forEach(function(d){
          c.beginPath(); c.arc(d[0], d[1], 3, 0, 6.2832); c.fill(); });
      } else {
        R(-28, -5, 9, 10, accent); R(-8, -5, 5, 10, accent);
        R(50, -6, 12, 12, '#232a35'); c.strokeStyle = '#05070a';
        c.strokeRect(50, -6, 12, 12);
        R(53, -3, 6, 6, accent);
        P([[74,-10],[83,0],[74,10],[65,0]], accent, '#ffffff');
        R(71.5, -2.5, 5, 5, '#ffffff');
      }
    } else { /* merc shotguns: heavy receiver, heat shield, shell
                holder, energy core, school muzzle + stock */
      var acc2 = fx;
      if (styleId === 'pump'){
        P([[-60,-2],[-40,-6.5],[-40,7.5],[-56,14]], '#8a5a2e', '#05070a');
        R(-58, 0, 17, 3.6, '#b57e42');
        arc([[-56,8],[-46,4]], '#5e3c1c', 2);
      } else if (styleId === 'fire'){
        P([[-54,-4],[-40,-6.5],[-40,7.5],[-52,11]], '#2a1408', '#05070a');
        P([[-52,9],[-46,-2],[-42,9]], '#ff7a1a');
      } else {
        P([[-54,-4],[-40,-6.5],[-40,7.5],[-52,11]], '#12161d', '#05070a');
        R(-52, -1, 10, 3, acc2);
      }
      R(-40, -7, 54, 14.5, '#2b333f'); c.strokeStyle = '#05070a';
      c.lineWidth = 2.2; c.strokeRect(-40, -7, 54, 14.5);
      R(-40, -7, 54, 4.2, '#475364');
      R(-40, 4.5, 54, 3, '#151b24');
      R(-34, -3.5, 18, 8, '#1d242f'); c.strokeStyle = '#05070a';
      c.lineWidth = 1.4; c.strokeRect(-34, -3.5, 18, 8);
      arc([[-36,3],[-22,3],[-16,-1],[-4,-1]], acc2, 1.8);
      glowDot(2, 0, 4.8, acc2);
      c.strokeStyle = '#05070a'; c.lineWidth = 1.6;
      c.beginPath(); c.arc(2, 0, 5.8, 0, 6.2832); c.stroke();
      for (var sh2 = 0; sh2 < 3; sh2++){
        R(-30 + sh2 * 6.4, 8.5, 4.6, 8, '#12161d');
        R(-30 + sh2 * 6.4, 8.5, 4.6, 3, acc2);
      }
      R(-28, -11.5, 40, 3.6, '#12161d');
      for (var rl2 = 0; rl2 < 7; rl2++) R(-26 + rl2 * 5.6, -13, 2.8, 2, '#39465a');
      glowDot(16, -13.5, 1.8, acc2);
      R(14, -5.5, 58, 8.5, '#556274');
      R(14, -5.5, 58, 3, '#8a97a8');
      R(14, 3.5, 52, 5.5, '#12161d');
      for (var hs = 0; hs < 6; hs++){
        c.fillStyle = '#0d1119';
        c.beginPath(); c.arc(22 + hs * 8, -1.2, 2, 0, 6.2832); c.fill();
      }
      P([[-26,7.5],[-15,7.5],[-18,22],[-28,22]], '#12161d', '#05070a');
      if (styleId === 'pump'){
        R(24, 2.5, 26, 9.5, '#8a5a2e'); c.strokeStyle = '#05070a';
        c.strokeRect(24, 2.5, 26, 9.5);
        for (var pw = 0; pw < 4; pw++) R(28 + pw * 6, 3.5, 2.6, 7.5, '#5e3c1c');
        R(68, -7, 10, 12, '#12161d'); R(68, -7, 10, 3, acc2);
      } else if (styleId === 'auto'){
        P([[-2,7.5],[12,7.5],[20,35],[8,39],[-2,21]], '#1c2129', '#05070a');
        for (var ac = 0; ac < 3; ac++){
          c.save(); c.globalAlpha = 0.45 + pulse * 0.55;
          R(2 + ac * 2.4, 14 + ac * 7, 9, 4, acc2); c.restore();
        }
        R(64, -7.5, 13, 13, '#12161d'); R(69, -7.5, 3.4, 13, acc2);
        arc([[70,-11],[70,-7.5]], acc2, 2.4); arc([[70,5.5],[70,10]], acc2, 2.4);
      } else if (styleId === 'fire'){
        [[-36,7],[-24,-5],[-16,7],[-6,-7],[2,7],[12,-5],[20,7]].forEach(function(f2, fi){
          P([[f2[0],7.5],[f2[0]+7,f2[1]],[f2[0]+13,7.5]],
            fi % 2 ? '#ff7a1a' : '#ffb01a'); });
        R(20, -5.5, 46, 4, '#ff5a1a');
        glowDot(76, -1, 5.5, '#ffb01a', '#fff3b0');
      } else {
        R(50, -11.5, 28, 23, '#1c2129'); c.strokeStyle = '#05070a';
        c.strokeRect(50, -11.5, 28, 23);
        R(50, -11.5, 28, 4, '#39465a');
        R(57, -11.5, 4.4, 23, acc2); R(68, -11.5, 4.4, 23, acc2);
        c.fillStyle = '#05070a';
        c.beginPath(); c.ellipse(78, 0, 3.6, 8.5, 0, 0, 6.2832); c.fill();
        glowDot(64, 0, 2.6, acc2);
      }
      arc([[-12,7.5],[-6,12.5],[0,7.5]], '#475364', 2);
    }
    c.restore();
  }
  /* iaido scabbard worn at the hip, pointing back */
  function drawSheath(c, x, y, len, angle){
    c.save(); c.translate(x, y); c.rotate(angle); c.scale(len / 100, len / 100);
    c.fillStyle = '#101216'; c.fillRect(0, -4.5, 88, 9);
    c.strokeStyle = '#05070a'; c.lineWidth = 2.2; c.strokeRect(0, -4.5, 88, 9);
    c.fillStyle = '#fcee0a'; c.fillRect(2, -4.5, 6, 9); c.fillRect(80, -4.5, 6, 9);
    c.fillStyle = '#39424f'; c.fillRect(14, -1.6, 60, 3.2);
    c.restore();
  }

  /* ================= classes & skills ================= */
  var CLASSES = {
    samurai:   { id:'samurai', name:'街頭武士', color:'#fcee0a', weapon:'katana', wtype:'blade', basicName:'武士刀', hp:125, speed:252, shield:0,  armor:0,    psychMult:1.15,  xpMult:1,    sande:2.0, favored:['katana','mantis','iaido','shadow','lifesteal','bloodrage'] },
    netrunner: { id:'netrunner', name:'網路行者', color:'#00c8d8', weapon:'hack', wtype:'hackdev', basicName:'智能衝鋒槍', hp:110, speed:238, shield:0,  armor:0,    psychMult:1,    xpMult:1.35, sande:1.5, favored:['hack','virus','puppet','rift','overclock','firewall'] },
    /* merc = beginner pick: highest fault tolerance (hp/shield/armor,
     fast shield regen, longer contact grace), simplest operation
     (wide auto-aim shotgun), longest slow-time */
    merc:      { id:'merc', name:'重裝傭兵', color:'#ff003c', weapon:'smart', wtype:'heavy', basicName:'散彈槍', hp:195, speed:224, shield:60, armor:0.22, psychMult:0.9,  xpMult:1,    sande:2.5, favored:['smart','turret','quake','shield','fortress','firewall'] }
  };
  var selectedClass = 'samurai';
  /* class-exclusive weapon categories: drops/shop weight toward the
     selected class type; matching weapon grants +8% damage */
  var WEAPON_TYPES = {
    blade:   { name:'武士刀類',     cls:'samurai',   bases:['居合刀','雙刀','大太刀','電磁刀'] },
    hackdev: { name:'智能衝鋒槍類', cls:'netrunner', bases:['追蹤衝鋒槍','電磁衝鋒槍','病毒衝鋒槍','駭入衝鋒槍'] },
    heavy:   { name:'散彈槍類',     cls:'merc',      bases:['泵動散彈槍','自動散彈槍','燃燒散彈槍','衝擊散彈槍'] }
  };
  /* four weapon styles per class — chosen before deploy, changes the basic
     attack form. Gear drops of the same category/style raise its numbers. */
  var WEAPON_STYLES = {
    samurai: [
      { id:'iai',   name:'居合刀', style:'拔刀爆發', icon:'katana', desc:'蓄勢後一閃拔刀，突進長距離斬擊，單發傷害最高、冷卻最長。', stats:'傷害 ★★★★★ · 攻速 ★★ · 範圍 ★★★' },
      { id:'dual',  name:'雙刀',   style:'攻速連斬', icon:'mantis', desc:'左右雙刀高速交替連斬，第四斬雙刀交叉，貼身絞肉機。', stats:'傷害 ★★ · 攻速 ★★★★★ · 範圍 ★★' },
      { id:'odachi',name:'大太刀', style:'大範圍重擊', icon:'katana', desc:'慢速大弧橫掃，範圍與擊退最大，一刀清出空間。', stats:'傷害 ★★★★ · 攻速 ★ · 範圍 ★★★★★' },
      { id:'em',    name:'電磁刀', style:'斬擊電弧鏈', icon:'hack', desc:'斬擊命中後電弧跳向附近敵人，越密集越痛。', stats:'傷害 ★★★ · 攻速 ★★★ · 連鎖 ★★★★' }
    ],
    netrunner: [
      { id:'track', name:'追蹤衝鋒槍', style:'子彈追蹤', icon:'smart', desc:'智能彈自動修正彈道追蹤目標，跑不掉。', stats:'傷害 ★★★ · 攻速 ★★★ · 追蹤 ★★★★★' },
      { id:'emg',   name:'電磁衝鋒槍', style:'麻痺連鎖', icon:'hack', desc:'命中電弧連鎖並麻痺減速，控場壓制。', stats:'傷害 ★★★ · 攻速 ★★★ · 控制 ★★★★' },
      { id:'virus', name:'病毒衝鋒槍', style:'中毒擴散', icon:'deck', desc:'子彈植入病毒持續掉血，宿主死亡時擴散給鄰居。', stats:'傷害 ★★★ · 攻速 ★★★ · 持續 ★★★★★' },
      { id:'hackmark', name:'駭入衝鋒槍', style:'標記引爆', icon:'hack', desc:'命中疊駭入標記，疊滿三層引爆範圍傷害。', stats:'傷害 ★★★★ · 攻速 ★★★★ · 爆發 ★★★★' }
    ],
    merc: [
      { id:'pump',  name:'泵動散彈槍', style:'近距爆發', icon:'rifle', desc:'一發八顆彈丸近距全吃，貼臉傷害爆炸，冷卻長。', stats:'傷害 ★★★★★ · 攻速 ★★ · 射程 ★★' },
      { id:'auto',  name:'自動散彈槍', style:'連發壓制', icon:'smart', desc:'高速連發散彈，火力不停，壓著整條街打。', stats:'傷害 ★★★ · 攻速 ★★★★★ · 射程 ★★★' },
      { id:'fire',  name:'燃燒散彈槍', style:'火焰燃燒', icon:'rifle', desc:'燃燒彈丸點燃敵人，持續燒血並照亮夜街。', stats:'傷害 ★★★ · 攻速 ★★★ · 燃燒 ★★★★★' },
      { id:'shock', name:'衝擊散彈槍', style:'擊退震地', icon:'rifle', desc:'衝擊彈丸強力擊退並震地，誰都別想貼身。', stats:'傷害 ★★★ · 攻速 ★★★ · 擊退 ★★★★★' }
    ]
  };
  function styleById(clsId, id){
    var list = WEAPON_STYLES[clsId] || WEAPON_STYLES.samurai;
    for (var i=0;i<list.length;i++) if (list[i].id===id) return list[i];
    return list[0];
  }
  function chosenStyle(clsId){
    clsId = clsId || selectedClass;
    var saved = (typeof meta !== 'undefined' && meta.weaponChoice) ? meta.weaponChoice[clsId] : null;
    return styleById(clsId, saved);
  }
  function gearStyle(g){
    if (!g || g.slot !== 'weapon') return null;
    var clsId = WEAPON_TYPES[gearWtype(g)].cls;
    if (g.wstyle) return styleById(clsId, g.wstyle);
    var n = g.name || '';
    var map = [['居合','iai'],['雙刀','dual'],['大太刀','odachi'],['電磁刀','em'],
      ['追蹤','track'],['電磁衝鋒','emg'],['病毒','virus'],['駭入','hackmark'],
      ['泵動','pump'],['自動散彈','auto'],['燃燒','fire'],['衝擊','shock']];
    for (var i=0;i<map.length;i++) if (n.indexOf(map[i][0])>=0) return styleById(clsId, map[i][1]);
    return WEAPON_STYLES[clsId][0]; /* legacy weapon: first style of its class */
  }
  /* cyberarms: NOT class-bound. Equipping one adds an auto-triggered arm
     skill; the recommended class gets shorter cooldown + more damage. */
  var ARM_TYPES = {
    mantis:  { id:'mantis', name:'螳螂刀', skill:'突進雙斬', rec:'samurai', icon:'mantis', color:'#fcee0a',
      cd:5.2, dmg:64, desc:'自動突進到最近敵人面前，雙臂 X 型交叉斬，強力擊退。' },
    wire:    { id:'wire', name:'粒子鎌線', skill:'扇形線切', rec:'netrunner', icon:'armWire', color:'#00c8d8',
      cd:6.0, dmg:48, desc:'甩出粒子鎌線扇形切割前方大片敵人，並使其減速。' },
    gorilla: { id:'gorilla', name:'金剛手臂', skill:'震地重拳', rec:'merc', icon:'armGorilla', color:'#ff7a1a',
      cd:7.0, dmg:82, desc:'重拳砸地，範圍震波傷害並擊退所有近身敵人。' },
    cannon:  { id:'cannon', name:'手炮', skill:'蓄力炮擊', rec:null, icon:'armCannon', color:'#ff2e88',
      cd:6.4, dmg:95, desc:'短暫蓄力後轟出穿透炮彈，命中範圍爆炸。全職業通用。' }
  };
  function armTypeOf(g){
    if (!g || g.slot !== 'arms') return null;
    if (g.armType && ARM_TYPES[g.armType]) return ARM_TYPES[g.armType];
    var n = g.name || '';
    if (n.indexOf('螳螂')>=0) return ARM_TYPES.mantis;
    if (n.indexOf('鎌線')>=0 || n.indexOf('碳纖維')>=0) return ARM_TYPES.wire;
    if (n.indexOf('手炮')>=0) return ARM_TYPES.cannon;
    return ARM_TYPES.gorilla; /* legacy 液壓義臂 / 震盪拳套 */
  }
  function armTagHTML(g, short){
    var at = armTypeOf(g); if (!at) return '';
    if (short) return '<span class="wtypeTag armTag' +
      (at.rec === selectedClass ? ' rec' : '') + '">' +
      (at.rec === selectedClass ? '★ ' : '') + '技能「' + at.skill +
      '」' + at.cd + 's</span>';
    var rec = at.rec === selectedClass;
    var recName = at.rec ? CLASSES[at.rec].name + '推薦' : '全職業通用';
    return '<span class="wtypeTag armTag' + (rec ? ' rec' : '') + '">' +
      (rec ? '★ ' : '') + at.name + ' · 技能「' + at.skill + '」冷卻 ' + at.cd + 's · ' + recName +
      (rec ? '（冷卻-20% 傷害+25%）' : '') + '</span>';
  }
  function gearWtype(g){
    if (!g || g.slot !== 'weapon') return null;
    if (g.wtype && WEAPON_TYPES[g.wtype]) return g.wtype;
    var n = g.name || '';
    if (/衝鋒槍|駭客|入侵|黑牆介面|故障發射/.test(n)) return 'hackdev';
    if (/散彈|霰彈|步槍|機槍|手槍|重槍/.test(n)) return 'heavy';
    return 'blade'; /* legacy blades: 武士刀 / 短刀 / 螳螂刃 */
  }
  function isClassWeapon(g, classId){
    return !!g && g.slot === 'weapon' &&
      gearWtype(g) === CLASSES[classId || selectedClass].wtype;
  }
  function weaponTagHTML(g, short){
    if (!g || g.slot !== 'weapon') return '';
    if (short){
      var stS = gearStyle(g);
      return isClassWeapon(g)
        ? '<span class="wtypeTag classWeapon">★ 專屬 +8%' +
          (stS.id === chosenStyle().id ? ' · 同流派 +6%' : '') + '</span>'
        : '<span class="wtypeTag">' + stS.name + '流派</span>';
    }
    var t = WEAPON_TYPES[gearWtype(g)], st = gearStyle(g);
    var styleMatch = isClassWeapon(g) && st.id === chosenStyle().id;
    return isClassWeapon(g)
      ? '<span class="wtypeTag classWeapon">★ ' + t.name + ' · ' + st.name + '流派 · ' +
        CLASSES[selectedClass].name + '專屬 傷害+8%' + (styleMatch ? ' · 同流派再+6%' : '') + '</span>'
      : '<span class="wtypeTag">' + t.name + ' · ' + st.name + '流派（' + CLASSES[t.cls].name + '專屬，非專屬無加成）</span>';
  }

  function skillIcon(id, evo) {
    return '<canvas class="pxIcon" data-icon="' + id + '" width="16" height="16" aria-hidden="true"></canvas>';
  }
  function coinIcon() {
    return '<canvas class="pxIcon coinIcon" data-icon="pcoin" width="16" height="16" aria-hidden="true"></canvas>';
  }

  /* Skill scaling is deliberately steep: every level is visible.
     Level 5 = evolution (name + behaviour change). */
  /* Active skills deal damage; passive skills modify the body.
     Awakening rule: an ACTIVE skill awakens only at Lv.5 AND with its
     paired passive at Lv.3+ (Lv.5 alone is just a stronger form).
     Passives reach a max form at Lv.5. */
  var SKILLS = [
    { id:'katana', kind:'active', pair:'lifesteal', name:'千刃輪盤', evoName:'萬刃龍捲', magenta:false, max:5, weapon:true,
      desc:function(lv){ return lv>=5 ? '覺醒：外環 8 道熱能劍氣半徑 ' + skillRange('katana',5) + '、內環 6 道反向環繞，雙層劍氣龍捲＋劍風外圈，接觸傷害 ' + katanaDmg(5) + '，定期三向扇形劍氣齊發。範圍隨等級擴大。'
        : (lv+1) + ' 道熱能劍氣繞身旋轉，範圍半徑 ' + skillRange('katana',lv) + '（隨等級擴大），接觸傷害 ' + katanaDmg(lv) + '。'; } },
    { id:'hack', kind:'active', pair:'overclock', name:'黑牆電弧', evoName:'黑牆崩落', magenta:false, max:5, weapon:true,
      desc:function(lv){ return lv>=5 ? '覺醒：連鎖跳躍 9 名敵人，跳躍範圍 ' + skillRange('hack',5) + '，每跳 ' + hackDmg(5) + ' 傷害，被擊殺者會爆炸連鎖。'
        : '連鎖電弧跳躍 ' + hackJumps(lv) + ' 名敵人，跳躍範圍 ' + skillRange('hack',lv) + '（隨等級擴大），每跳 ' + hackDmg(lv) + ' 傷害。'; } },
    { id:'mantis', kind:'active', pair:'speed', name:'處刑螳螂刃', evoName:'處刑弧光', magenta:false, max:5, weapon:true,
      desc:function(lv){ return lv>=5 ? '覺醒：朝敵群連續三次雙臂 X 型交叉斬，第三次大弧光範圍 ' + skillRange('mantis',5) + '，每斬 ' + mantisDmg(5) + ' 傷害，強力擊退並回血（暴走中反轉扣血）。'
        : '雙臂交叉揮出 X 型光軌斬擊，斬擊範圍 ' + skillRange('mantis',lv) + '（隨等級擴大），' + mantisDmg(lv) + ' 傷害並擊退。'; } },
    { id:'smart', kind:'active', pair:'critup', name:'智能蜂刺', evoName:'蜂群導彈', magenta:false, max:5, weapon:true,
      desc:function(lv){ return lv>=5 ? '覺醒：一次齊射 7 枚蜂群導彈，每枚 ' + smartDmg(5) + ' 傷害，爆炸範圍 ' + skillRange('smart',5) + ' 連環引爆。'
        : '定期發射 ' + (lv+1) + ' 枚自動追蹤彈，每枚 ' + smartDmg(lv) + ' 傷害，命中爆炸範圍 ' + skillRange('smart',lv) + '（隨等級擴大）。'; } },
    { id:'pulse', kind:'active', pair:'shield', name:'霓虹脈衝', evoName:'霓虹超新星', magenta:false, max:5, weapon:true,
      desc:function(lv){ return lv>=5 ? '覺醒：雙重超新星脈衝範圍 ' + skillRange('pulse',5) + '，每波 ' + pulseDmg(5) + ' 傷害並強力擊退，清除範圍內敵彈。'
        : '定期釋放環形脈衝，脈衝範圍 ' + skillRange('pulse',lv) + '（隨等級擴大），' + pulseDmg(lv) + ' 傷害並擊退敵人。'; } },
    { id:'lifesteal', kind:'passive', name:'血月噬體', evoName:'血月引擎', magenta:false, max:5,
      desc:function(lv){ return lv>=5 ? '滿階：命中吸血 3.5% 傷害、擊殺回復 5 點（菁英/Boss 四倍），越殺越不死。暴走中吸血反轉扣血。'
        : '命中回復造成傷害的 ' + (lv*0.35).toFixed(2) + '% 生命，擊殺再回復 ' + (lv*0.5) + ' 點。暴走中反轉扣血。'; } },
    { id:'critup', kind:'passive', name:'弱點獵殺', evoName:'處刑協議', magenta:false, max:5,
      desc:function(lv){ return lv>=5 ? '滿階：暴擊率 +24%，暴擊傷害倍率 +0.8，弱點全在眼裡。'
        : '暴擊率 +' + (lv*4) + '%，暴擊傷害倍率 +' + (lv*0.12).toFixed(2) + '。'; } },
    { id:'xplearn', kind:'passive', name:'記憶竊取晶片', evoName:'全知晶片', magenta:false, max:5,
      desc:function(lv){ return lv>=5 ? '滿階：經驗值 +80%，拾取範圍 +45%，升級像喝水。'
        : '經驗值 +' + (lv*12) + '%，經驗拾取範圍 +' + (lv*6) + '%。'; } },
    { id:'speed', kind:'passive', name:'神經加速器', evoName:'疾風殘影', magenta:false, max:5,
      desc:function(lv){ return lv>=5 ? '滿階：移速 +45%，拾取範圍 +65%，神經緩時所需擊殺 -8，緩時衝刺留下傷害殘影。'
        : '移動速度 +' + (lv*8) + '%，經驗拾取範圍 +' + (lv*10) + '%。'; } },
    { id:'shield', kind:'passive', name:'奈米壁壘', evoName:'反擊力場', magenta:false, max:5,
      desc:function(lv){ return lv>=5 ? '滿階：132 點護盾快速再生，護盾被打爆時釋放反擊衝擊波。'
        : '獲得 ' + (lv*22) + ' 點可再生護盾，先替你擋傷害。'; } },
    { id:'firewall', kind:'passive', name:'黑牆防壁', evoName:'黑牆絕對防壁', magenta:false, max:5,
      desc:function(lv){ return lv>=5 ? '滿階：半徑 ' + skillRange('firewall',5) + ' 的黑綠紅代碼防壁——敵彈進入光環被反彈回最近敵人（反彈傷害 ' + firewallDmg(5) + ' 起跳），但反彈靠充能：最多 ' + firewallCharges(5) + ' 發、每 ' + firewallRefill(5).toFixed(1) + ' 秒回復 1 發，連續彈幕會漏過；光環每 0.5 秒對圈內敵人造成 ' + firewallTick(5) + ' 傷害。'
        : '展開半徑 ' + skillRange('firewall',lv) + ' 的反入侵光環（隨等級擴大）：敵方遠程攻擊進入光環就被反彈回最近敵人，造成少量傷害（' + firewallDmg(lv) + ' 起跳）。反彈靠充能：最多 ' + firewallCharges(lv) + ' 發、每 ' + firewallRefill(lv).toFixed(1) + ' 秒回復 1 發，充能耗盡時敵彈會穿過；圈內敵人每 0.5 秒受 ' + firewallTick(lv) + ' 傷害。'; } },
    { id:'heart', kind:'passive', name:'不死心臟', evoName:'不死引擎', magenta:false, max:5,
      desc:function(lv){ return lv>=5 ? '滿階：生命上限 +150，每秒回復 3 點，擊殺回血機率大幅提升。暴走中回復反轉扣血。'
        : '生命上限 +30，並立即回復 36 點生命（暴走中反轉扣血）。'; } },
    { id:'range', kind:'passive', name:'領域擴張', evoName:'全域覆蓋', magenta:false, max:5,
      desc:function(lv){ return lv>=5 ? '滿階：全技能範圍 +70%——劍氣半徑、脈衝範圍、電弧跳躍、螳螂斬距離、導彈爆炸、反入侵光環也擴大（幅度減半，避免罩住整條街）。'
        : '全技能範圍 +' + Math.round((rangeMultFor(lv)-1)*100) + '%：劍氣半徑、脈衝範圍、電弧跳躍、螳螂斬距離、導彈爆炸、反入侵光環一起擴大。'; } },
    { id:'overclock', kind:'passive', name:'超頻奇點', evoName:'奇點超頻', magenta:false, max:5,
      desc:function(lv){ return lv>=5 ? '滿階：所有傷害 +88%，射速 +44%，暴擊率 +18%。擊殺會引發連鎖爆炸。'
        : '所有傷害 +' + (lv*14) + '%，射速 +' + (lv*6) + '%。精神病值累積更快。'; } },
    { id:'power', kind:'passive', name:'殲滅增幅', evoName:'殲滅協議', magenta:false, max:5,
      desc:function(lv){ return lv>=5 ? '滿階：所有傷害 +75%——普攻、主動技能、暴走全吃增幅，整條街的火力上限被你抬高。'
        : '所有傷害 +' + Math.round((powerMultFor(lv)-1)*100) + '%：普攻與全部主動技能一起變痛，不加射速、不燒腦。'; } },
    { id:'regen', kind:'passive', name:'奈米再生群', evoName:'永生奈米群', magenta:false, max:5,
      desc:function(lv){ return lv>=5 ? '滿階：每秒回復 6 點生命，奈米群不停工——只要不被一波帶走，就能站回來。暴走中反轉扣血。'
        : '每秒回復 ' + regenPerSec(lv) + ' 點生命，持續修復，不用打人、不用撿道具。暴走中反轉扣血。'; } },
    /* ===== expanded pool: behaviour-first actives (each changes how
       you move / stand / pick targets, not just the damage number) ===== */
    { id:'iaido', kind:'active', pair:'bloodrage', name:'斷線居合', evoName:'斷線・無明斬', magenta:false, max:5, weapon:true,
      desc:function(lv){ return lv>=5 ? '覺醒：白線鎖定最密敵群，三道無明斬沿線交錯切過，每斬 ' + iaidoDmg(5) + ' 傷害，線上的敵人全被切開。'
        : '每隔數秒以白線鎖定最密方向，沿線一閃居合，線上敵人受 ' + iaidoDmg(lv) + ' 傷害。站位決定斬線。'; } },
    { id:'shadow', kind:'active', pair:'speed', name:'殘影協議', evoName:'千影處刑', magenta:false, max:5, weapon:true,
      desc:function(lv){ return lv>=5 ? '覺醒：5 道青白殘影同時現身環繞處刑，每影 ' + shadowDmg(5) + ' 傷害。'
        : '召喚 ' + shadowCount(lv) + ' 道青白殘影在敵群中現身交叉斬，每影 ' + shadowDmg(lv) + ' 傷害。'; } },
    { id:'cyclone', kind:'active', pair:'critup', name:'陀螺裂空', evoName:'裂空陀螺陣', magenta:false, max:5, weapon:true,
      desc:function(lv){ return lv>=5 ? '覺醒：8 枚橙色鋸盤螺旋擴散再收回，來回切割，每擊 ' + cycloneDmg(5) + ' 傷害。'
        : '放出 ' + cycloneCount(lv) + ' 枚橙色鋸盤螺旋向外擴散再收回，來回切割，每擊 ' + cycloneDmg(lv) + ' 傷害。'; } },
    { id:'virus', kind:'active', pair:'xplearn', name:'病毒蔓延', evoName:'記憶瘟疫', magenta:false, max:5, weapon:true,
      desc:function(lv){ return lv>=5 ? '覺醒：綠色代碼瘟疫每秒 ' + virusDps(5) + ' 傷害，宿主死亡爆炸並傳染周圍，整群一起燒。'
        : '感染最近敵人：綠色代碼每秒 ' + virusDps(lv) + ' 傷害，宿主死亡時傳染周圍敵人。'; } },
    { id:'puppet', kind:'active', pair:'overclock', name:'傀儡協議', evoName:'傀儡王座', magenta:false, max:5, weapon:true,
      desc:function(lv){ return lv>=5 ? '覺醒：傀儡線纏住最強敵人 ' + puppetTime(5).toFixed(0) + ' 秒，逼它轉身屠殺自己人，傷害大幅提升。'
        : '駭入一名敵人 ' + puppetTime(lv).toFixed(1) + ' 秒：洋紅傀儡線纏身，它會轉身攻擊自己人。Boss 與鎮靜組免疫。'; } },
    { id:'swarm', kind:'active', pair:'range', name:'蜂群哨戒', evoName:'蜂后協議', magenta:false, max:5, weapon:true,
      desc:function(lv){ return lv>=5 ? '覺醒：5 架青色哨戒無人機環繞你齊射曳光彈，每發 ' + swarmDmg(5) + ' 傷害。'
        : shadowCount(lv) + ' 架青色哨戒無人機環繞你，自動射擊最近敵人，每發 ' + swarmDmg(lv) + ' 傷害。'; } },
    { id:'rift', kind:'active', pair:'firewall', name:'黑牆裂縫', evoName:'牆外之口', magenta:false, max:5, weapon:true,
      desc:function(lv){ return lv>=5 ? '覺醒：在敵群中心撕開黑牆之口：黑芯紅環漩渦強力吸附並每跳 ' + riftDmg(5) + ' 傷害，紅色閃電亂竄。'
        : '在最密敵群撕開黑紅裂縫，漩渦吸附敵人並持續造成 ' + riftDmg(lv) + ' 傷害。'; } },
    { id:'turret', kind:'active', pair:'shield', name:'鎮街炮塔', evoName:'鎮街堡壘', magenta:false, max:5, weapon:true,
      desc:function(lv){ return lv>=5 ? '覺醒：同時維持 2 座鎮街炮塔，橙色曳光彈壓制整條街，每發 ' + turretDmg(5) + ' 傷害。'
        : '在腳下部署一座炮塔自動射擊，持續數秒，每發 ' + turretDmg(lv) + ' 傷害。守住一個點。'; } },
    { id:'quake', kind:'active', pair:'heart', name:'裂街震波', evoName:'裂街斷層', magenta:false, max:5, weapon:true,
      desc:function(lv){ return lv>=5 ? '覺醒：雙重斷層震波向前裂開街道，每波 ' + quakeDmg(5) + ' 傷害並強力擊退。'
        : '朝敵群方向震裂地面，橙色裂紋扇形擴散，' + quakeDmg(lv) + ' 傷害並強力擊退。'; } },
    { id:'bloodrage', kind:'passive', name:'血怒迴路', evoName:'血怒引擎', magenta:false, max:5,
      desc:function(lv){ return lv>=5 ? '滿階：生命越低傷害與攻速越高（最高 +75% 傷害），殘血就是全盛。'
        : '生命越低傷害越高，最高 +' + (lv*9) + '%。殘血打法專用。'; } },
    { id:'fortress', kind:'passive', name:'不動如山', evoName:'鋼鐵壁壘', magenta:false, max:5,
      desc:function(lv){ return lv>=5 ? '滿階：站定不動累積壁壘，最高減傷 +22%、傷害 +30%，腳下展開橙灰六角力場。'
        : '站定不動累積壁壘：減傷最高 +' + (lv*3) + '%、傷害最高 +' + (lv*4) + '%，移動就消散。'; } },
    { id:'coolant', kind:'passive', name:'氮冷協議', evoName:'絕對零度協議', magenta:false, max:5,
      desc:function(lv){ return lv>=5 ? '滿階：全部主動技能冷卻 -38%，青白霜氣纏身，技能像不用冷卻。'
        : '全部主動技能冷卻 -' + (lv*6) + '%。'; } },
    { id:'backup', kind:'passive', name:'備份意識', evoName:'不死備份', magenta:false, max:5,
      desc:function(lv){ return '每局一次：致命傷時意識備份重啟，以 ' + (35+lv*5) + '% 生命復活並釋放清彈衝擊波。'; } },
    { id:'thorns', kind:'passive', name:'荊棘義皮', evoName:'荊棘裝甲', magenta:false, max:5,
      desc:function(lv){ return lv>=5 ? '滿階：減傷 +12%，受擊時灰色荊棘爆射反傷周圍敵人。'
        : '減傷 +' + (lv*1.5) + '%，受擊時荊棘反傷周圍敵人。'; } },
    { id:'executioner', kind:'passive', name:'處刑者鏡片', evoName:'處刑者之眼', magenta:false, max:5,
      desc:function(lv){ return lv>=5 ? '滿階：暴擊傷害倍率 +1.0，對菁英／Boss／鎮靜組傷害 +45%。'
        : '暴擊傷害倍率 +' + (lv*0.15).toFixed(2) + '，對菁英／Boss／鎮靜組傷害 +' + (lv*6) + '%。'; } }
  ];
  /* class-exclusive pools: a bladesman never rolls smartgun, a hacker
     never rolls katana/mantis, heavy never rolls hack/katana/mantis.
     Signature passives follow the same identity (overclock = hacker,
     lifesteal = blade/heavy, shield = heavy/hacker); the rest are shared.
     Awakening pairs stay inside each pool. */
  /* loadout: at most 5 actives + 5 passives owned per run (配裝 5+5);
     pools are wider than the loadout so every run builds differently.
     Samurai moves (iaido line / shadows), netrunner controls
     (virus / puppet / rift), merc holds ground (turret / quake). */
  var LOADOUT_MAX = { active:5, passive:5 };
  var CLASS_POOLS = {
    samurai:   ['katana','mantis','iaido','shadow','cyclone','quake',
                'lifesteal','speed','critup','heart','range','power','regen','xplearn','firewall','bloodrage','coolant','backup','thorns','executioner'],
    netrunner: ['hack','pulse','smart','virus','puppet','swarm','rift','shadow',
                'overclock','shield','speed','critup','heart','range','power','regen','xplearn','firewall','fortress','coolant','backup','executioner'],
    merc:      ['smart','pulse','cyclone','swarm','turret','quake',
                'shield','lifesteal','critup','heart','range','power','regen','xplearn','speed','firewall','bloodrage','fortress','coolant','backup','thorns','executioner']
  };
  function ownedCount(kind){
    var n = 0;
    SKILLS.forEach(function(sk){ if (sk.kind === kind && skillLv(sk.id) > 0) n++; });
    return n;
  }
  function skillInPool(id, clsId){
    var pool = CLASS_POOLS[clsId];
    return !pool || pool.indexOf(id) >= 0;
  }
  function pulseDmg(lv){ return Math.round(26 * Math.pow(1.45, lv-1)); }
  function iaidoDmg(lv){ return Math.round(48 * Math.pow(1.45, lv-1)); }
  function shadowDmg(lv){ return Math.round(30 * Math.pow(1.42, lv-1)); }
  function shadowCount(lv){ return lv>=5 ? 5 : 2 + Math.floor(lv/2); }
  function cycloneDmg(lv){ return Math.round(22 * Math.pow(1.42, lv-1)); }
  function cycloneCount(lv){ return lv>=5 ? 8 : 2 + lv; }
  function virusDps(lv){ return Math.round(15 * Math.pow(1.5, lv-1)); }
  function puppetTime(lv){ return 3 + lv * 0.8; }
  function swarmDmg(lv){ return Math.round(13 * Math.pow(1.42, lv-1)); }
  function riftDmg(lv){ return Math.round(17 * Math.pow(1.45, lv-1)); }
  function turretDmg(lv){ return Math.round(16 * Math.pow(1.42, lv-1)); }
  function quakeDmg(lv){ return Math.round(42 * Math.pow(1.45, lv-1)); }
  function pulseRad(lv){ return 132 + lv * 18; }
  function katanaDmg(lv){ return Math.round(18 * Math.pow(1.42, lv-1)); }
  function katanaRad(lv){ return lv>=5 ? 168 : 64 + lv * 14; } /* Lv1 78, Lv2 92, Lv3 106, Lv4 120, evo outer 168 */
  function hackDmg(lv){ return Math.round(24 * Math.pow(1.45, lv-1)); }
  function hackJumps(lv){ return 2 + lv; }
  function mantisDmg(lv){ return Math.round(36 * Math.pow(1.45, lv-1)); }
  function smartDmg(lv){ return Math.round(20 * Math.pow(1.42, lv-1)); }
  /* anti-intrusion aura: radius grows every level; reflected shots and
     the aura tick both deal deliberately small damage. Reflects run on
     charges (burst cap + slow refill) so even the maxed aura leaks
     under sustained ranged fire instead of deleting ranged enemies. */
  function firewallRad(lv){ return 70 + lv * 13; } /* Lv1 83 ... Lv5 135 */
  function firewallDmg(lv){ return 5 + lv * 4; }   /* + 25% of the enemy shot */
  function firewallTick(lv){ return Math.round(2 + lv * 1.6); }
  function firewallCharges(lv){ return 2 + lv; }        /* Lv1 3 ... Lv5 7 */
  function firewallRefill(lv){ return 1.25 - lv * 0.13; } /* s per charge */
  /* range passive expands the aura at half strength: full +70% on a
     reflect dome would swallow every ranged enemy's firing position */
  function firewallRange(lv){
    return Math.round(firewallRad(lv) * (1 + (rangeMult() - 1) * 0.45));
  }
  /* expandable range: every active skill's reach grows with its own
     level, and the 擴張協議 passive multiplies all of them.
     Lv1 +11% ... Lv4 +44%, Lv5 +70% (full coverage). */
  function rangeMultFor(lv){ return 1 + lv * 0.11 + (lv >= 5 ? 0.15 : 0); }
  /* pure all-damage passive: +12%/lv, Lv5 +75% total. Multiplies with
     overclock inside globalDmg(), so every damage source eats it. */
  function powerMultFor(lv){ return 1 + lv * 0.12 + (lv >= 5 ? 0.15 : 0); }
  /* per-second regen passive: 1/2/3/4 hp/s, Lv5 jumps to 6 hp/s */
  function regenPerSec(lv){ return lv + (lv >= 5 ? 1 : 0); }
  function rangeMult(){ return rangeMultFor(skillLv('range')); }
  function rng(base){ return Math.round(base * rangeMult()); }
  function hackJumpRad(lv){ return lv >= 5 ? 205 : 150 + lv * 9; }
  function hackTargetRad(lv){ return lv >= 5 ? 330 : 260 + lv * 12; }
  function mantisRad(lv){ return lv >= 5 ? 218 : 112 + lv * 11; }
  function smartAoe(lv){ return lv >= 5 ? 78 : 18 + lv * 7; }
  function baseRange(id, lv){
    if (id === 'katana') return katanaRad(lv) + coreLv('katanaCore') * 11;
    if (id === 'hack') return hackJumpRad(lv);
    if (id === 'mantis') return mantisRad(lv);
    if (id === 'smart') return smartAoe(lv);
    if (id === 'pulse') return lv >= 5 ? 250 : pulseRad(lv);
    if (id === 'firewall') return firewallRad(lv);
    if (id === 'iaido') return 300 + lv * 22;
    if (id === 'shadow') return 240 + lv * 18;
    if (id === 'cyclone') return 150 + lv * 20;
    if (id === 'virus') return 150 + lv * 16;
    if (id === 'puppet') return 300 + lv * 20;
    if (id === 'swarm') return 320 + lv * 16;
    if (id === 'rift') return 118 + lv * 15;
    if (id === 'turret') return 320 + lv * 18;
    if (id === 'quake') return 210 + lv * 20;
    return 0;
  }
  function skillRange(id, lv){ return id === 'firewall' ? firewallRange(lv) : Math.round(baseRange(id, lv) * rangeMult()); }
  function skillById(id){ for (var i=0;i<SKILLS.length;i++) if (SKILLS[i].id===id) return SKILLS[i]; return null; }
  /* awakening: active Lv.5 + paired passive Lv.3; passive Lv.5 = max form */
  function skillEvo(id){
    var sk = skillById(id); if (!sk) return false;
    if (skillLv(id) < 5) return false;
    return sk.kind === 'passive' || skillLv(sk.pair) >= 3;
  }
  function pairsForPassive(pid){
    return SKILLS.filter(function(x){ return x.kind === 'active' && x.pair === pid; });
  }

  /* Skill FX tiers: Lv1-2 base, Lv3-4 particles/light-trails, Lv5 awakening
     (form change + dual-colour burst). Colours stay inside the 2077 palette:
     yellow primary, red danger, cyan info, gray-white steel. */
  var SKILL_FX = {
    katana:    { base:'#d8dde2', mid:'#fcee0a', evo:'#fcee0a', evo2:'#ff003c' },
    hack:      { base:'#c2183a', mid:'#ff1744', evo:'#ff003c', evo2:'#0a0a0c' },
    mantis:    { base:'#d8dde2', mid:'#fcee0a', evo:'#ff003c', evo2:'#fcee0a' },
    smart:     { base:'#c9bd00', mid:'#fcee0a', evo:'#fcee0a', evo2:'#e06a1e' },
    speed:     { base:'#3fa7bd', mid:'#00c8d8', evo:'#00c8d8', evo2:'#ffffff' },
    shield:    { base:'#3fa7bd', mid:'#00c8d8', evo:'#00c8d8', evo2:'#fcee0a' },
    heart:     { base:'#b83a52', mid:'#ff003c', evo:'#ff003c', evo2:'#fcee0a' },
    overclock: { base:'#c9bd00', mid:'#fcee0a', evo:'#fcee0a', evo2:'#ff003c' },
    pulse:     { base:'#3fa7bd', mid:'#00c8d8', evo:'#00c8d8', evo2:'#fcee0a' },
    lifesteal: { base:'#b83a52', mid:'#ff003c', evo:'#ff003c', evo2:'#7dff6a' },
    critup:    { base:'#c9bd00', mid:'#ff003c', evo:'#ff003c', evo2:'#ffffff' },
    xplearn:   { base:'#3fa7bd', mid:'#00c8d8', evo:'#00c8d8', evo2:'#fcee0a' },
    range:     { base:'#3fa7bd', mid:'#00c8d8', evo:'#00c8d8', evo2:'#fcee0a' },
    power:     { base:'#b83a52', mid:'#ff003c', evo:'#ff003c', evo2:'#fcee0a' },
    regen:     { base:'#2e8f5b', mid:'#37e08b', evo:'#7dff6a', evo2:'#00c8d8' },
    firewall:  { base:'#0f9d4c', mid:'#00e65c', evo:'#00ff41', evo2:'#ff003c' },
    iaido:     { base:'#ececea', mid:'#ffffff', evo:'#ffffff', evo2:'#fcee0a' },
    shadow:    { base:'#7fd8e8', mid:'#00e5ee', evo:'#a8ecf7', evo2:'#ffffff' },
    cyclone:   { base:'#c96a1e', mid:'#ff9100', evo:'#ff9100', evo2:'#fcee0a' },
    virus:     { base:'#2e8f3a', mid:'#39ff6a', evo:'#7dff6a', evo2:'#0a3d16' },
    puppet:    { base:'#c2187a', mid:'#ff2e9e', evo:'#ff2e9e', evo2:'#b388ff' },
    swarm:     { base:'#3fa7bd', mid:'#00c8d8', evo:'#00e5ee', evo2:'#fcee0a' },
    rift:      { base:'#8a0f24', mid:'#ff1744', evo:'#ff003c', evo2:'#0a0a0c' },
    turret:    { base:'#c96a1e', mid:'#ff7a1a', evo:'#ff9100', evo2:'#ececea' },
    quake:     { base:'#a85a1e', mid:'#ff7a1a', evo:'#ff9100', evo2:'#ff003c' },
    bloodrage: { base:'#8f1028', mid:'#ff1744', evo:'#ff003c', evo2:'#fcee0a' },
    fortress:  { base:'#8a94a2', mid:'#c9cbce', evo:'#ececea', evo2:'#ff7a1a' },
    coolant:   { base:'#7fd8e8', mid:'#a8ecf7', evo:'#ffffff', evo2:'#00c8d8' },
    backup:    { base:'#a8ecf7', mid:'#ffffff', evo:'#ffffff', evo2:'#00e5ee' },
    thorns:    { base:'#5a6474', mid:'#8a94a2', evo:'#c9cbce', evo2:'#39ff6a' },
    executioner:{ base:'#c2183a', mid:'#ff1744', evo:'#ff003c', evo2:'#ffffff' }
  };
  function fxTier(lv){ return lv>=5 ? 3 : (lv>=3 ? 2 : 1); }
  function skillFxColor(id, lv){
    var f = SKILL_FX[id]; if (!f) return '#fcee0a';
    return lv>=5 ? f.evo : (lv>=3 ? f.mid : f.base);
  }
  function skillFxColor2(id, lv){
    var f = SKILL_FX[id]; if (!f) return '#ffffff';
    return lv>=5 ? f.evo2 : skillFxColor(id, lv);
  }
  /* next-level FX preview shown on the level-up card */
  function skillFxPreview(id, next){
    var mid = {
      katana:'特效進階：攻擊輪盤轉速提升，劍氣爪拖出風切軌跡，定期揮出扇形劍氣',
      hack:'特效進階：黑紅閃電變雙股，黑芯紅邊，每跳迸出火花',
      mantis:'特效進階：改為二連 X 斬，刀光帶殘影拖尾',
      smart:'特效進階：追蹤彈帶光軌，命中小範圍爆炸',
      speed:'特效進階：移動拖出青色速度線與粒子',
      shield:'特效進階：護盾變雙層旋轉力場環',
      heart:'特效進階：胸口透出紅色心跳脈衝環',
      overclock:'特效進階：全身迸出黃色電火花粒子',
      pulse:'特效進階：脈衝變雙環，擊退更強',
      lifesteal:'特效進階：命中迸出紅色血霧粒子',
      critup:'特效進階：暴擊數字更大、紅色閃光',
      xplearn:'特效進階：晶片飛向你時拖出青色光軌',
      range:'特效進階：腳下覆蓋環擴大，技能邊緣拖出青色光軌',
      power:'特效進階：命中迸出紅色增幅火花，傷害數字更沉',
      regen:'特效進階：傷口冒出綠色奈米光點，緩緩往上飄',
      firewall:'特效進階：光環變雙層旋轉綠色代碼環，代碼雨加密，反彈時迸出綠色代碼碎片',
      iaido:'特效進階：白線鎖定後拖出雙道斬痕，線尾迸出白黃火花',
      shadow:'特效進階：殘影現身帶青白故障拖尾，交叉斬更亮',
      cyclone:'特效進階：鋸盤邊緣拖出橙色火花軌，螺旋更密',
      virus:'特效進階：感染者頭頂綠色代碼菱形，傳染時綠色碎片飛散',
      puppet:'特效進階：傀儡線變雙股洋紅，傀儡頭頂洋紅菱形',
      swarm:'特效進階：無人機拖出青色光軌，曳光彈帶尾焰',
      rift:'特效進階：裂縫黑芯擴大，紅色閃電向外亂竄',
      turret:'特效進階：炮塔槍口火光加大，射程環更清楚',
      quake:'特效進階：裂紋變雙層，碎石飛濺更遠',
      bloodrage:'特效進階：殘血時全身紅色血霧粒子加密',
      fortress:'特效進階：站定時腳下橙灰六角力場逐格亮起',
      coolant:'特效進階：青白霜氣粒子環繞，技能圖示轉速提升',
      backup:'特效進階：頭頂白色備份菱形緩緩旋轉',
      thorns:'特效進階：受擊時灰色荊棘尖刺向外爆射',
      executioner:'特效進階：菁英與 Boss 頭頂出現紅色處刑眼標記'
    };
    var evo = {
      katana:'覺醒特效：雙層戰鬥陀螺輪盤，外環 8 爪＋內環 6 爪反轉，熱能劍氣與風切拖尾，三向劍氣齊發',
      hack:'覺醒特效：三股黑紅閃電＋黑牆故障爆發，連鎖 9 人',
      mantis:'覺醒特效：三連處刑斬，終斬紅黃大弧光＋螢幕邊緣紅光',
      smart:'覺醒特效：7 枚蜂群導彈螺旋齊射，大範圍連環爆炸',
      speed:'滿階特效：神經緩時所需擊殺 -8，衝刺留下青白傷害殘影鏈',
      shield:'滿階特效：青黃雙環反擊力場，被打爆釋放衝擊波',
      heart:'滿階特效：紅黃雙重心跳脈衝，不死引擎全開',
      overclock:'滿階特效：紅黃電弧光環纏身，擊殺連鎖爆炸',
      pulse:'覺醒特效：雙重超新星脈衝＋清彈，青黃雙環擴散全場',
      lifesteal:'滿階特效：血月光環，擊殺迸出綠色回復粒子',
      critup:'滿階特效：處刑標記，暴擊紅白爆閃',
      xplearn:'滿階特效：全知晶片青金光環，晶片自動吸附',
      range:'滿階特效：全域覆蓋環罩住整條街，青黃雙環標出最大射程',
      power:'滿階特效：紅黃增幅光環纏身，每一下都帶殲滅協議的重量',
      regen:'滿階特效：綠青奈米群環繞全身，傷口以肉眼可見的速度癒合',
      firewall:'滿階特效：黑綠紅三色代碼防壁——綠色代碼雨罩住全身，黑芯環＋紅色外環，敵彈一碰就被彈回去',
      iaido:'覺醒特效：三道白黃無明斬交錯切過整條線，斬痕久久不散',
      shadow:'覺醒特效：五道殘影同時現身，青白交叉斬織成處刑網',
      cyclone:'覺醒特效：八枚鋸盤螺旋陣，橙黃火花軌連成風暴',
      virus:'覺醒特效：記憶瘟疫——綠色代碼爆發傳染，宿主死亡爆炸',
      puppet:'覺醒特效：傀儡王座——洋紅傀儡線纏滿全身，它替你屠殺',
      swarm:'覺醒特效：蜂后協議——五架無人機齊射青黃曳光彈幕',
      rift:'覺醒特效：牆外之口——黑芯漩渦吞噬敵群，紅閃電撕裂街道',
      turret:'覺醒特效：鎮街堡壘——雙炮塔交叉火網，橙色曳光封街',
      quake:'覺醒特效：裂街斷層——雙重震波裂開柏油，碎石沖天',
      bloodrage:'滿階特效：血怒引擎——殘血時紅黃血霧光環全開',
      fortress:'滿階特效：鋼鐵壁壘——橙灰六角力場全亮，站著就是堡壘',
      coolant:'滿階特效：絕對零度——青白霜環纏身，冷卻幾乎消失',
      backup:'滿階特效：不死備份——白色菱形光環，重啟衝擊波清場',
      thorns:'滿階特效：荊棘裝甲——灰綠尖刺環繞，受擊全場反傷',
      executioner:'滿階特效：處刑者之眼——紅白眼標記鎖定所有菁英'
    };
    if (next>=5) return evo[id] || '';
    if (next===3) return mid[id] || '';
    if (next===4) return '特效維持進階形態，數值再強化；下一級覺醒';
    return '';
  }

  /* ================= meta: street cred + equipment (localStorage, preserved) ================= */
  var META_KEY = 'nc-survivor-meta-v1';
  var RARITIES = {
    common:    { name:'普通', color:'#9aa0a8', mult:1 },
    rare:      { name:'稀有', color:'#2fb9dd', mult:1.7 },
    epic:      { name:'史詩', color:'#e5487c', mult:2.6 },
    legendary: { name:'傳說', color:'#fcee0a', mult:4 }
  };
  var RARITY_ORDER = { legendary:4, epic:3, rare:2, common:1 };
  var SLOTS = [
    { id:'weapon',  name:'武器', bases:['居合刀','追蹤衝鋒槍','泵動散彈槍'] },
    { id:'arms',    name:'義體手臂', bases:['螳螂刀義臂','粒子鎌線義臂','金剛手臂','手炮義臂'] },
    { id:'nervous', name:'神經系統', bases:['加速神經束','過載神經網','反射增幅器','狂化晶片組'] },
    { id:'armor',   name:'護甲', bases:['防彈夾克','奈米護甲衣','街頭裝甲背心','複合纖維外套'] },
    { id:'os',      name:'作業系統 / Cyberdeck', bases:['黑市作業系統','街頭 Cyberdeck','超頻核心系統','幽靈協議系統'] }
  ];
  var GEAR_PREFIX = ['霓虹','雨夜','黑市','街頭','幽靈','鉻合金','午夜','故障'];
  var STAT_LABEL = { atk:'傷害', crit:'暴擊率', speed:'移速', psychRes:'暴走充能', hp:'生命上限', armor:'減傷', xp:'經驗值' };
  var STAT_ORDER = ['atk','hp','armor','crit','speed','xp','psychRes'];
  var STAT_CAP = { atk:60, hp:120, armor:30, crit:25, speed:30, xp:60, psychRes:60 };
  var STAT_WEIGHT = { atk:3, crit:4, speed:2.5, psychRes:1, hp:0.6, armor:4, xp:1.5 };
  var SLOT_SOURCE = {
    weapon:'菁英、Boss 與每局結算掉落',
    arms:'菁英、Boss 與每局結算掉落',
    nervous:'菁英、Boss 與每局結算掉落',
    armor:'菁英、Boss 與每局結算掉落',
    os:'菁英、Boss 與每局結算掉落'
  };
  var SLOT_SHORT = { weapon:'武器', arms:'手臂', nervous:'神經', armor:'護甲', os:'系統' };
  var SLOT_COLOR = { weapon:'#fcee0a', arms:'#c9cbce', nervous:'#00c8d8', armor:'#8a8f96', os:'#fcee0a' };
  var RARITY_SHORT = { common:'普通', rare:'稀有', epic:'史詩', legendary:'傳說' };
  var INV_CAP = 90; /* bag enlarged: farming runs bring back 4-7 pieces */
  var gearSeq = 1;
  var invFilter = 'all';        /* backpack slot filter */
  var invSort = 'rarity';       /* backpack sort: rarity | score | level */
  var invSelectedId = null;     /* gear id shown in the detail sheet */
  var invDetailMsg = '';        /* last action result shown inside the sheet */
  var bulkArm = null;           /* armed one-tap dismantle: common | rare | smart */
  var invStrongOnly = false;    /* backpack: only pieces stronger than worn */
  var bulkArmTimer = 0;
  var pendingDeltas = null;     /* stat diffs to animate after an equip action */
  var pendingSlotFlash = null;  /* slot tile to flash after an equip action */
  function slotName(id){ for (var i=0;i<SLOTS.length;i++) if (SLOTS[i].id===id) return SLOTS[i].name; return id; }
  /* every gear piece gets a dedicated pixel icon by slot + weapon type */
  function gearIconName(g){
    if (!g) return 'crate';
    var n = g.name || '';
    if (g.slot === 'weapon'){
      var st = gearStyle(g);
      return st ? st.icon : 'katana';
    }
    if (g.slot === 'arms'){ var at = armTypeOf(g); return at ? at.icon : 'arm'; }
    if (g.slot === 'nervous') return 'spine';
    if (g.slot === 'armor') return 'vest';
    return 'deck';
  }
  function slotIconName(slotId){
    return { weapon:'katana', arms:'arm', nervous:'spine', armor:'vest', os:'deck' }[slotId] || 'crate';
  }
  function gearIconHTML(g, cls, size){
    var s = size || 48;
    return '<canvas class="' + (cls || 'gearIcon') + '" data-gear-icon="' + gearIconName(g) +
      '" width="' + s + '" height="' + s + '" aria-hidden="true"></canvas>';
  }
  function paintGearIcons(scope){
    var root = scope || document;
    root.querySelectorAll('[data-gear-icon]').forEach(function(cv){
      paintFineIcon(cv, getSprite(cv.getAttribute('data-gear-icon')));
    });
  }
  function streetXpNext(lv){ return 100 + (lv-1)*80; }
  function makeGear(slotId, rarity, fixed){
    var slot = SLOTS.filter(function(x){ return x.id===slotId; })[0] || SLOTS[0];
    var m = RARITIES[rarity].mult, stats = {}, qSum = 0, qN = 0;
    function roll(k, lo, hi){
      /* starter gear (fixed name) is deterministic: every new player
         starts identical (weapon atk 6, armor hp 12 / armor 3) so the
         early curve is the same for everyone; drops still roll */
      var v = fixed ? (lo + hi) / 2 : rand(lo,hi);
      qSum += hi > lo ? (v - lo) / (hi - lo) : 0.5; qN++;
      stats[k] = Math.max(1, Math.round(v*m));
    }
    if (slotId==='weapon') roll('atk',4,8);
    else if (slotId==='arms'){ roll('atk',3,6); roll('crit',1,3); }
    else if (slotId==='nervous'){ roll('speed',2,4); roll('psychRes',4,8); }
    else if (slotId==='armor'){ roll('hp',8,16); roll('armor',2,4); }
    else { roll('xp',5,10); roll('atk',2,4); }
    /* good gear reads different: epic sometimes, legendary always rolls
       one extra affix outside the slot's usual stats */
    if (!fixed && (rarity === 'legendary' || (rarity === 'epic' && Math.random() < 0.4))){
      var extraPool = ['atk','crit','speed','hp','armor','xp','psychRes']
        .filter(function(k){ return !stats[k]; });
      var ek = extraPool[Math.floor(rand(0,extraPool.length))];
      var eRange = { atk:[2,4], crit:[1,2], speed:[1,3], hp:[6,12],
        armor:[1,2], xp:[3,6], psychRes:[3,6] }[ek];
      stats[ek] = Math.max(1, Math.round(rand(eRange[0],eRange[1])*m*0.75));
    }
    var wtype = null, baseName, wstyle = null, armType = null;
    if (slotId === 'weapon'){
      if (fixed){ baseName = fixed; }
      else {
        /* drops & shop: 55% the selected class's exclusive category,
           and inside it 45% the currently chosen style */
        var fav = CLASSES[selectedClass].wtype, rollT = Math.random();
        var others = Object.keys(WEAPON_TYPES).filter(function(k){ return k !== fav; });
        wtype = rollT < 0.62 ? fav : others[rollT < 0.81 ? 0 : 1];
        var styles = WEAPON_STYLES[WEAPON_TYPES[wtype].cls];
        var pick = (wtype === fav && Math.random() < 0.5)
          ? chosenStyle() : styles[Math.floor(rand(0,styles.length))];
        wstyle = pick.id;
        baseName = GEAR_PREFIX[Math.floor(rand(0,GEAR_PREFIX.length))] + pick.name;
      }
    } else if (slotId === 'arms' && !fixed){
      /* arm drops: four types, 40% the recommended one for your class */
      var recArm = Object.keys(ARM_TYPES).filter(function(k){
        return ARM_TYPES[k].rec === selectedClass; })[0];
      var armKeys = Object.keys(ARM_TYPES);
      armType = (recArm && Math.random() < 0.48) ? recArm
        : armKeys[Math.floor(rand(0,armKeys.length))];
      baseName = GEAR_PREFIX[Math.floor(rand(0,GEAR_PREFIX.length))] +
        ARM_TYPES[armType].name + (armType === 'gorilla' ? '' : '義臂');
    } else {
      baseName = fixed || (GEAR_PREFIX[Math.floor(rand(0,GEAR_PREFIX.length))] +
        slot.bases[Math.floor(rand(0,slot.bases.length))]);
    }
    var g = { id:'g'+Date.now().toString(36)+(gearSeq++)+Math.floor(rand(0,9999)), slot:slotId, rarity:rarity, level:1,
      name: baseName, stats:stats, q: qN ? Math.round(qSum/qN*100)/100 : 0.5, t: Date.now() };
    if (slotId === 'weapon'){ g.wtype = wtype || gearWtype(g); if (wstyle) g.wstyle = wstyle; }
    if (slotId === 'arms' && armType) g.armType = armType;
    return g;
  }
  /* ================= guild: original NPC gangs (single-player) ================= */
  var GUILDS = {
    sakura: {
      id:'sakura', name:'夜櫻會', en:'NIGHT SAKURA', color:'#a85a7d', badge:'sakura',
      motto:'刀出鞘之前，先想好要為誰收刀。',
      creed:'雨夜巷口的刀手結社。不收保護費，只收「說到做到」的人。花瓣落地的速度，就是他們出手的速度——近身、乾淨、不留第二刀的機會。',
      bonusText:function(lv){ return '近戰系加成：全傷害 <b>+' + (6 + (lv-1)*2) + '%</b> · 暴擊率 <b>+' + (3 + (lv-1)) + '%</b> · 移速 <b>+' + (3 + (lv-1)) + '%</b>（幫派 Lv.' + lv + '）'; },
      members:[
        { id:'sakura_rin', name:'凜', role:'會長 · 一刀流', hair:'#1e202e', hairStyle:'long', skin:'#e8b48c', accent:'#fcee0a',
          bio:'長髮總是遮著半張臉，刀鞘上纏著褪色的櫻色繩。沒人看過她出第二刀。',
          lines:['你身上的殺氣比昨天乾淨。很好，刀要收得住，才配出鞘。','雨夜的街道最誠實——滑倒的人，藉口也站不住。','想學我的步法？先學會在出手前閉嘴。'],
          giftLine:'……櫻餅？我收下了。今晚的巷口，我替你留一盞燈。' },
        { id:'sakura_ken', name:'阿健', role:'副手 · 巷戰教官', hair:'#3a2a1a', hairStyle:'spike', skin:'#c98f6d', accent:'#fcee0a',
          bio:'退役的地下拳手，改拿短刀後脾氣反而變好。負責把新人打到站得起來。',
          lines:['站姿！你剛才那局最後三十秒，腳步全亂了。','打不贏就跑，跑不掉就拼，拼不過——記得喊我名字。','肌肉會騙人，傷疤不會。'],
          giftLine:'哈！這我喜歡。走，我教你一招巷子裡用的。' },
        { id:'sakura_yuki', name:'雪乃', role:'情報 · 檳榔攤眼線', hair:'#e6eef5', hairStyle:'bob', skin:'#f0c8a8', accent:'#00c8d8',
          bio:'白天在檳榔攤上班，晚上整條街的消息都經過她的耳朵。笑起來最危險。',
          lines:['聽說企業的人最近在三重晃。你出門小心點，我可不想少個聊天對象。','消息有價，信任無價。你在我這裡，兩樣都存了不少。','別跟凜說我偷喝她的酒。'],
          giftLine:'哎呀，懂我。這份人情我記在帳本第一頁。' },
        { id:'sakura_old', name:'老刀', role:'元老 · 磨刀師', hair:'#8a94a2', hairStyle:'bald', skin:'#c98f6d', accent:'#00c8d8',
          bio:'磨了四十年刀，眼睛比刀還利。新人的刀，他看一眼就知道主人是什麼貨色。',
          lines:['刀鈍了是小事，心鈍了才是大事。','你這把刀的缺口……昨晚砍了不該砍的東西吧。','慢慢來。櫻花也不是一天開的。'],
          giftLine:'嗯。有心。你的刀，下次我免費幫你磨。' }
      ]
    },
    deepnet: {
      id:'deepnet', name:'深網教團', en:'DEEPNET CULT', color:'#00c8d8', badge:'eye',
      motto:'肉身是終端，靈魂是訊號。',
      creed:'藏在廢棄機房裡的駭客教團，相信意識終將上傳、街道只是暫時的伺服器。他們不打架，他們改寫打架的規則——經驗、資訊、黑牆之後的東西。',
      bonusText:function(lv){ return '駭客系加成：經驗值 <b>+' + (15 + (lv-1)*3) + '%</b> · 全傷害 <b>+' + (3 + (lv-1)) + '%</b> · 暴走充能 <b>+' + (8 + (lv-1)*2) + '%</b>（精神病值累積加快）（幫派 Lv.' + lv + '）'; },
      members:[
        { id:'deep_mother', name:'機母', role:'教主 · 黑牆守門人', hair:'#24404a', hairStyle:'hood', skin:'#dfa87e', accent:'#00c8d8',
          bio:'沒人知道她的真名，聲音永遠帶著一點合成器的尾音。她說黑牆那邊，有東西在回應。',
          lines:['你的訊號越來越清晰了，孩子。黑牆那邊……也有人注意到你了。','不要害怕精神病值。那是肉身在抗議，而我們，終將離開肉身。','今晚的封包很乾淨。像雨後的街道。'],
          giftLine:'供品收到了。願你的訊號永不中斷。' },
        { id:'deep_zero', name:'零號', role:'首席駭客', hair:'#00c8d8', hairStyle:'mohawk', skin:'#e8b48c', accent:'#00c8d8',
          bio:'十六歲破解了企業的門禁系統，從此被通緝，也從此有了家。講話像打字，快且沒標點。',
          lines:['你昨天的走位我看了，第三分鐘有個漏洞，我幫你寫了個走位腳本——開玩笑的，腳本救不了你。','經驗值這種東西，就是別人用命換來的資料。撿好，別浪費。','噓。我在聽一台無人機的自言自語。'],
          giftLine:'哦哦這個型號！你怎麼知道我缺這個？好感度加爆。' },
        { id:'deep_mira', name:'米拉', role:'神經醫師', hair:'#7a2a5a', hairStyle:'bob', skin:'#f0c8a8', accent:'#fcee0a',
          bio:'專門處理義體排斥與精神病前兆。她的診所沒有招牌，只有一個永遠亮著的綠色十字。',
          lines:['手伸出來。嗯，神經傳導又快了——但你的睡眠還是跟垃圾一樣。','暴走不是詛咒，是警報。聽懂警報的人，活得比較久。','下次滿格之前，先想想你想保護什麼。'],
          giftLine:'謝謝。這個正好能用在下一個躺上手術台的笨蛋身上。' },
        { id:'deep_echo', name:'回聲', role:'傳教士 · 街頭廣播', hair:'#1e202e', hairStyle:'long', skin:'#c98f6d', accent:'#fcee0a',
          bio:'每天凌晨在天橋下用改裝喇叭播報「深網福音」。路人當他瘋子，教團當他是活的備份。',
          lines:['聽見了嗎？城市的心跳是 142 BPM，跟你的戰鬥一樣。','我把你的名字編進了今晚的廣播。訊號會替你記住。','肉身會倒下，頻率不會。'],
          giftLine:'這份心意，我會編成一段旋律，今晚播給整條街聽。' }
      ]
    },
    steelbeast: {
      id:'steelbeast', name:'鋼獸幫', en:'STEEL BEASTS', color:'#ff003c', badge:'claw',
      motto:'先站得住，才有資格談夢想。',
      creed:'健身房、修車廠與工地出身的巨漢結社。義體不是裝飾，是把身體鍛造成牆。他們的規矩只有一條：自己人倒下之前，你不准倒。',
      bonusText:function(lv){ return '重裝系加成：生命上限 <b>+' + (25 + (lv-1)*10) + '</b> · 護盾 <b>+' + (15 + (lv-1)*5) + '</b> · 減傷 <b>+' + (3 + (lv-1)) + '%</b>（幫派 Lv.' + lv + '）'; },
      members:[
        { id:'beast_boss', name:'鐵牛', role:'幫主 · 人形裝甲車', hair:'#1e202e', hairStyle:'bald', skin:'#b87a52', accent:'#fcee0a',
          bio:'兩米一的身高，一半是肌肉一半是合金。講話意外地溫柔，撞牆的時候除外。',
          lines:['吃飽了沒？沒吃飽不准上街。蛋白質就是彈藥。','你又瘦了。走，我請你吃滷肉飯，加兩顆蛋。','站我後面。這句話我對自己人說了一輩子。'],
          giftLine:'哈哈！好兄弟！今晚健身房，我親自幫你補重量。' },
        { id:'beast_ada', name:'阿達', role:'改裝師 · 義體工匠', hair:'#e08a2e', hairStyle:'spike', skin:'#dfa87e', accent:'#00c8d8',
          bio:'修車廠長大的天才，什麼義體到他手裡都能多擠出 10% 性能。嘴巴比電鑽還吵。',
          lines:['你的護甲接縫有問題，我三分鐘幫你焊好——別動，火花不長眼。','裝備不是穿好看的，是穿來活命的。記住。','下次撿到好裝備先給我看，我給你友情價。'],
          giftLine:'哇靠這P幣！你從哪弄的？不管了，今晚加班幫你改裝。' },
        { id:'beast_mei', name:'小美', role:'隊醫 · 兼舉重冠軍', hair:'#c2187a', hairStyle:'mohawk', skin:'#e8b48c', accent:'#fcee0a',
          bio:'能單手把傷員扛回來的隊醫。她的急救包比別人的武器箱還重，笑容比急救包還亮。',
          lines:['傷口我看了，死不了。下次記得，帥氣地倒下不如醜陋地活著。','你的心跳很穩。穩的人，路走得遠。','來，這罐營養劑喝掉，不准皺眉。'],
          giftLine:'謝啦！你這樣我會想把最好的急救包留給你。' },
        { id:'beast_stone', name:'石頭', role:'守門人 · 夜班警衛', hair:'#3a424c', hairStyle:'hood', skin:'#c98f6d', accent:'#00c8d8',
          bio:'話最少的人，守了據點大門十年。據說他睡著的時候，耳朵還醒著。',
          lines:['……回來了就好。','門我看著。你去打你的仗。','（他點了點頭。這在石頭的語言裡，是一篇演講。）'],
          giftLine:'……（他把禮物收進胸前口袋，拍了兩下。）' }
      ]
    }
  };
  var GUILD_ORDER = ['sakura','deepnet','steelbeast'];
  var GUILD_TASKS = [
    { id:'kills',   icon:'katana', name:'清街行動',   desc:'今日累計擊殺敵人', target:150, unit:' 名', reward:{ tokens:30, parts:20 } },
    { id:'survive', icon:'shield', name:'站穩腳步',   desc:'今日累計存活時間', target:300, unit:' 秒', reward:{ tokens:30, parts:20 } },
    { id:'sande',   icon:'speed',  name:'時間竊賊',   desc:'今日開啟神經緩時次數', target:8, unit:' 次', reward:{ tokens:25, parts:15 } },
    { id:'berserk', icon:'heart',  name:'與瘋狂共舞', desc:'今日賽博精神病暴走次數', target:2, unit:' 次', reward:{ tokens:40, parts:25 } },
    { id:'elite',   icon:'bomb',   name:'獵殺菁英',   desc:'今日擊殺菁英或 Boss', target:1, unit:' 名', reward:{ tokens:50, gear:'rare' } }
  ];
  var GUILD_SHOP = [
    { id:'partsPack', icon:'pcoin', name:'P幣補給包', price:40, desc:'立即獲得P幣 +60，強化裝備用。' },
    { id:'rareGear', icon:'chip', name:'幫派軍火箱', price:90, desc:'隨機一件稀有裝備，直接進背包。' },
    { id:'epicGear', icon:'deck', name:'幹部專屬軍火', price:220, needLv:3, desc:'隨機一件史詩裝備。幫派 Lv.3 解鎖。' },
    { id:'boostAtk', icon:'overclock', name:'下一局 · 火力全開', price:50, needLv:2, boost:'atk', desc:'下一局全傷害 +15%。幫派 Lv.2 解鎖，購買後自動裝備、開局消耗。' },
    { id:'boostHp', icon:'heart', name:'下一局 · 鋼鐵之軀', price:50, needLv:2, boost:'hp', desc:'下一局生命上限 +40、護盾 +30。幫派 Lv.2 解鎖，購買後自動裝備、開局消耗。' },
    { id:'boostXp', icon:'hack', name:'下一局 · 神經超頻', price:50, needLv:2, boost:'xp', desc:'下一局經驗值 +25%。幫派 Lv.2 解鎖，購買後自動裝備、開局消耗。' }
  ];
  var BOOST_NAMES = { atk:'火力全開（傷害 +15%）', hp:'鋼鐵之軀（生命 +40 · 護盾 +30）', xp:'神經超頻（經驗 +25%）' };
  function defaultGuildState(){
    return { id:null, tokens:0, progress:{}, affinity:{}, milestones:{},
      daily:{ date:'', prog:{}, claimed:{} }, talked:{}, gifted:{},
      cooldownUntil:0, pendingBoost:null, totalContrib:0 };
  }
  function guildToday(){
    var d = new Date();
    return d.getFullYear() + '-' + ('0' + (d.getMonth()+1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }
  function ensureGuild(){
    if (!meta.guild || typeof meta.guild !== 'object') meta.guild = defaultGuildState();
    var g = meta.guild, def = defaultGuildState();
    Object.keys(def).forEach(function(k){ if (g[k] === undefined) g[k] = def[k]; });
    if (g.id && !GUILDS[g.id]) g.id = null;
    g.tokens = Math.max(0, Math.floor(g.tokens) || 0);
    g.cooldownUntil = Math.max(0, Number(g.cooldownUntil) || 0);
    if (!g.daily || typeof g.daily !== 'object') g.daily = def.daily;
    if (!g.daily.prog) g.daily.prog = {};
    if (!g.daily.claimed) g.daily.claimed = {};
    /* daily reset by local date */
    var today = guildToday();
    if (g.daily.date !== today){
      g.daily = { date:today, prog:{}, claimed:{} };
      g.talked = {}; g.gifted = {};
    }
    return g;
  }
  function guildProg(id){
    var g = ensureGuild();
    if (!g.progress[id]) g.progress[id] = { level:1, xp:0 };
    var p = g.progress[id];
    p.level = clamp(Math.floor(p.level) || 1, 1, 10);
    p.xp = Math.max(0, Number(p.xp) || 0);
    return p;
  }
  function guildXpNext(lv){ return 120 + (lv-1)*90; }
  function guildBonuses(){
    var g = ensureGuild(), b = { atk:0, crit:0, speed:0, xp:0, psychRes:0, hp:0, shield:0, armor:0 };
    if (!g.id) return b;
    var lv = guildProg(g.id).level;
    if (g.id === 'sakura'){ b.atk = 6 + (lv-1)*2; b.crit = 3 + (lv-1); b.speed = 3 + (lv-1); }
    else if (g.id === 'deepnet'){ b.xp = 15 + (lv-1)*3; b.atk = 3 + (lv-1); b.psychRes = 8 + (lv-1)*2; }
    else if (g.id === 'steelbeast'){ b.hp = 25 + (lv-1)*10; b.shield = 15 + (lv-1)*5; b.armor = 3 + (lv-1); }
    return b;
  }

  /* ================= stages + core tree (out-of-run progression) =================
     Stages have an endpoint: survive to the target time, kill the final
     boss, clear the stage and unlock the next. Endless keeps the old loop. */
  var STAGES = [
    { id:'sanchong', no:'STAGE 01', name:'三重街區', time:260, diff:1, dmgMult:1, bossMult:1,
      loot:1, shards:6, clearParts:60, clearRarity:'rare', starKills:420,
      bossName:'亞當・碎骨型', bossSub:'全義體化企業殺手',
      desc:'騎樓、鐵皮屋簷與檳榔攤的雨夜街區，各幫派輪番壓上。撐到 <b>4:20</b> 擊敗終點 Boss 通關。' },
    { id:'corp', no:'STAGE 02', name:'企業園區', time:360, diff:1.34, dmgMult:1.14, bossMult:1.55,
      loot:1.55, shards:11, clearParts:110, clearRarity:'epic', starKills:620,
      bossName:'亞當・碎骨型 MK-II', bossSub:'企業園區鎮壓型 · 裝甲與火力強化',
      desc:'玻璃帷幕高樓與全息廣告下，企業保安主場，敵人更硬更痛。撐到 <b>6:00</b> 擊敗 MK-II 通關，掉落明顯更好。' },
    { id:'blackwall', no:'STAGE 03', name:'黑牆邊界', time:420, diff:1.78, dmgMult:1.28, bossMult:2.25,
      loot:2.3, shards:18, clearParts:180, clearRarity:'epic', starKills:850,
      bossName:'亞當・碎骨型 · 黑牆型', bossSub:'黑牆邊界守門人 · 最終鎮壓規格',
      desc:'紅色防火牆光幕與數據廢墟之間，訊號全是雜訊。撐到 <b>7:00</b> 擊敗黑牆型通關——最高掉落與碎片。' },
    { id:'endless', no:'BEYOND THE BLACKWALL', name:'黑牆之外', time:0, diff:1, dmgMult:1, bossMult:1,
      loot:1.15, shards:0, clearParts:0, clearRarity:'rare', starKills:0,
      bossName:'亞當・碎骨型', bossSub:'全義體化企業殺手',
      desc:'黑牆之外沒有終點，只有訊號雜訊與追殺。5:00 碎骨型登場，之後每 3 分鐘再來一隻，10:00 全場急速強化——拚存活與刷碎片。' }
  ];
  var selectedStage = 'sanchong';
  /* ===== stage difficulty tiers: each of the three stages has
     普通 / 困難 / 噩夢. Hard unlocks by clearing that stage on normal,
     nightmare by clearing hard. 黑牆之外 (endless) has no tiers.
     Ladder intent: 三重困難 ≈ 企業普通, 企業困難 ≈ 黑牆普通,
     黑牆噩夢 is the endgame wall for farmed gear. ===== */
  var DIFFS = [
    { id:'normal', name:'普通', color:'#c9cbce', hp:1, dmg:1, boss:1, spd:1,
      spawn:1, elite:1, loot:1, clearParts:1, shards:1, rarityBump:0, legChance:0 },
    { id:'hard', name:'困難', color:'#fcee0a', hp:1.38, dmg:1.18, boss:1.30, spd:1.04,
      spawn:1.18, elite:0.8, loot:1.6, clearParts:1.8, shards:1.7, rarityBump:1, legChance:0.12 },
    { id:'nightmare', name:'噩夢', color:'#ff003c', hp:1.85, dmg:1.35, boss:1.55, spd:1.06,
      spawn:1.28, elite:0.66, loot:2.4, clearParts:2.8, shards:2.6, rarityBump:1, legChance:0.35 }
  ];
  function diffById(id){
    for (var i=0;i<DIFFS.length;i++) if (DIFFS[i].id===id) return DIFFS[i];
    return DIFFS[0];
  }
  function diffIndex(id){ for (var i=0;i<DIFFS.length;i++) if (DIFFS[i].id===id) return i; return 0; }
  function diffStars(stageId, diffId){
    var ds = meta.stage && meta.stage.diffStars && meta.stage.diffStars[stageId];
    return (ds && ds[diffId]) || 0;
  }
  function diffUnlocked(stageId, diffId){
    if (meta && meta.cheat) return true; /* 金手指: every stage + difficulty open */
    var i = diffIndex(diffId);
    if (i === 0) return stageUnlocked(stageId);
    return diffStars(stageId, DIFFS[i-1].id) > 0;
  }
  function stageDiffSel(stageId){
    var sel = meta.stage && meta.stage.diffSel && meta.stage.diffSel[stageId];
    if (!sel || !diffUnlocked(stageId, sel)) return 'normal';
    return sel;
  }
  function bumpRarity(r, bump){
    var order = ['common','rare','epic','legendary'];
    return order[Math.min(2, order.indexOf(r) + bump)]; /* repeat clears cap at epic */
  }
  /* first-clear bonus per stage x difficulty: the farming milestone */
  function firstClearBonus(stage, diff){
    if (!stage.time || diff.id === 'normal')
      return { parts: stage.time ? 60 + stageIndex(stage.id)*40 : 0,
        shards: stage.time ? 4 + stageIndex(stage.id)*2 : 0,
        gear: stage.time ? 'rare' : null };
    if (diff.id === 'hard')
      return { parts: 160 + stageIndex(stage.id)*90,
        shards: 9 + stageIndex(stage.id)*4, gear:'epic' };
    return { parts: 340 + stageIndex(stage.id)*160,
      shards: 16 + stageIndex(stage.id)*7, gear:'legendary' };
  }
  /* effective stage for a run: base stage x chosen difficulty */
  function runStage(stageId){
    var base = stageById(stageId), out = {}, k;
    for (k in base) out[k] = base[k];
    if (!base.time){ out.diffId = null; out.diffName = ''; out.spawnMult = 1;
      out.eliteMult = 1; out.spdMult = 1; out.legChance = 0; return out; }
    var d = diffById(stageDiffSel(stageId));
    out.diffId = d.id; out.diffName = d.name; out.diffColor = d.color;
    out.diff = base.diff * d.hp;
    out.dmgMult = base.dmgMult * d.dmg;
    out.bossMult = base.bossMult * d.boss;
    out.loot = Math.round(base.loot * d.loot * 100) / 100;
    out.clearParts = Math.round(base.clearParts * d.clearParts);
    out.shards = Math.round(base.shards * d.shards);
    out.clearRarity = bumpRarity(base.clearRarity, d.rarityBump);
    out.legChance = d.legChance;
    out.spawnMult = d.spawn; out.eliteMult = d.elite; out.spdMult = d.spd;
    out.starKills = Math.round(base.starKills * d.spawn);
    return out;
  }
  function stageById(id){
    for (var i=0;i<STAGES.length;i++) if (STAGES[i].id===id) return STAGES[i];
    return STAGES[0];
  }
  function stageIndex(id){
    for (var i=0;i<STAGES.length;i++) if (STAGES[i].id===id) return i;
    return 0;
  }
  function stageUnlocked(id){
    if (meta && meta.cheat) return true; /* 金手指: all stages open, progress untouched */
    var i = stageIndex(id);
    return i >= 3 || i < (meta.stage ? meta.stage.unlocked : 1);
  }

  /* Core nodes: street cred level unlocks them one by one; parts + core
     shards (both brought back from runs) pay for upgrades. Permanent. */
  var CORE_NODES = [
    { id:'atkCore', group:'核心屬性', kind:'攻擊核心', name:'火力核心', icon:'overclock', color:'#fcee0a',
      max:5, unlock:1, per:'全傷害 +3%', fx:function(lv){ return '全傷害 +' + lv*3 + '%'; } },
    { id:'hpCore', group:'核心屬性', kind:'生命核心', name:'不死核心', icon:'heart', color:'#ff003c',
      max:5, unlock:2, per:'生命上限 +18', fx:function(lv){ return '生命上限 +' + lv*18; } },
    { id:'speedCore', group:'核心屬性', kind:'速度核心', name:'疾風核心', icon:'speed', color:'#00c8d8',
      max:5, unlock:3, per:'移速 +2%', fx:function(lv){ return '移速 +' + lv*2 + '%'; } },
    { id:'critCore', group:'核心屬性', kind:'暴擊核心', name:'弱點核心', icon:'smart', color:'#fcee0a',
      max:5, unlock:4, per:'暴擊率 +1.5%', fx:function(lv){ return '暴擊率 +' + (lv*1.5) + '%'; } },
    { id:'psychCore', group:'核心屬性', kind:'精神核心', name:'充能核心', icon:'mantis', color:'#ff003c',
      max:5, unlock:5, per:'暴走充能 +8%（精神病值累積加快）',
      note:'暴走是大招：充能越高，精神病值漲得越快、越早變身暴走。',
      fx:function(lv){ return '暴走充能 +' + lv*8 + '%（累積加快）'; } },
    { id:'katanaCore', group:'職業核心', kind:'街頭武士核心', name:'刀氣核心', icon:'katana', color:'#fcee0a',
      max:3, unlock:3, per:'武士刀環繞半徑 +9、刀氣傷害 +14%',
      fx:function(lv){ return '環繞半徑 +' + lv*9 + ' · 刀氣傷害 +' + lv*14 + '%'; } },
    { id:'hackCore', group:'職業核心', kind:'網路行者核心', name:'黑牆核心', icon:'hack', color:'#00c8d8',
      max:3, unlock:4, per:'駭客電擊傷害 +12%（Lv.2 起連鎖 +1 跳）',
      fx:function(lv){ return '電擊傷害 +' + lv*12 + '%' + (lv>=2 ? ' · 連鎖 +1 跳' : ''); } },
    { id:'mercCore', group:'職業核心', kind:'重裝傭兵核心', name:'堡壘核心', icon:'shield', color:'#ff003c',
      max:3, unlock:5, per:'護盾 +18、減傷 +1.2%',
      fx:function(lv){ return '護盾 +' + lv*18 + ' · 減傷 +' + (lv*1.2).toFixed(1) + '%'; } },
    { id:'sandeCore', group:'神經核心', kind:'神經緩時核心', name:'緩時核心', icon:'speed', color:'#00c8d8',
      max:3, unlock:6, per:'神經緩時所需擊殺 -4、緩時 +0.25 秒',
      note:'小招靠擊殺充能：核心讓它更常可用、停得更久。',
      fx:function(lv){ return '所需擊殺 ' + (42-lv*4) + ' 名 · 緩時 ' + (sandeTime(selectedClass)-coreLv('sandeCore')*0.25+lv*0.25).toFixed(2) + ' 秒（依職業）'; } },
    { id:'berserkCore', group:'神經核心', kind:'暴走核心', name:'狂化核心', icon:'mantis', color:'#ff003c',
      max:3, unlock:7, per:'賽博精神病暴走 +0.8 秒',
      fx:function(lv){ return '暴走 ' + (8+lv*0.8).toFixed(1) + ' 秒'; } }
  ];
  function coreNode(id){
    for (var i=0;i<CORE_NODES.length;i++) if (CORE_NODES[i].id===id) return CORE_NODES[i];
    return null;
  }
  function coreLv(id){ return (meta.core && meta.core.nodes && meta.core.nodes[id]) || 0; }
  function coreCost(node, lv){ /* cost to go lv -> lv+1 */
    return { parts: cheatFree(15 + lv*30 + (node.max<=3 ? 15 : 0)),
             shards: cheatFree(lv===0 ? 0 : lv*2) };
  }
  /* total spent on core nodes so far — what 點數返回 refunds in full */
  function coreInvested(){
    var total = { parts:0, shards:0, levels:0 };
    CORE_NODES.forEach(function(n){
      var lv = coreLv(n.id);
      total.levels += lv;
      for (var i=0;i<lv;i++){
        var c = coreCost(n, i);
        total.parts += c.parts; total.shards += c.shards;
      }
    });
    return total;
  }
  var coreRefundArm = false; /* two-tap confirm for the full reset */
  function coreBonuses(){
    return {
      atk: coreLv('atkCore')*3, hp: coreLv('hpCore')*18, speed: coreLv('speedCore')*2,
      crit: coreLv('critCore')*1.5, psychRes: coreLv('psychCore')*8,
      shield: coreLv('mercCore')*18, armor: coreLv('mercCore')*1.2
    };
  }
  function sanitizeStageCore(m){
    if (!m.stage || typeof m.stage !== 'object') m.stage = {};
    m.stage.unlocked = clamp(Math.floor(m.stage.unlocked) || 1, 1, 3);
    if (!m.stage.stars || typeof m.stage.stars !== 'object') m.stage.stars = {};
    STAGES.forEach(function(st){
      m.stage.stars[st.id] = clamp(Math.floor(m.stage.stars[st.id]) || 0, 0, 3);
    });
    if (!m.stage.diffStars || typeof m.stage.diffStars !== 'object') m.stage.diffStars = {};
    if (!m.stage.diffSel || typeof m.stage.diffSel !== 'object') m.stage.diffSel = {};
    STAGES.forEach(function(st){
      if (!m.stage.diffStars[st.id] || typeof m.stage.diffStars[st.id] !== 'object')
        m.stage.diffStars[st.id] = {};
      var ds = m.stage.diffStars[st.id];
      /* older saves: existing stars were earned on what is now 普通 */
      ds.normal = clamp(Math.max(Math.floor(ds.normal) || 0, m.stage.stars[st.id] || 0), 0, 3);
      ds.hard = clamp(Math.floor(ds.hard) || 0, 0, 3);
      ds.nightmare = clamp(Math.floor(ds.nightmare) || 0, 0, 3);
      m.stage.stars[st.id] = ds.normal;
      if (['normal','hard','nightmare'].indexOf(m.stage.diffSel[st.id]) < 0)
        m.stage.diffSel[st.id] = 'normal';
    });
    if (!m.pity || typeof m.pity !== 'object') m.pity = { epic:0, leg:0 };
    m.pity.epic = clamp(Math.floor(m.pity.epic) || 0, 0, 99);
    m.pity.leg = clamp(Math.floor(m.pity.leg) || 0, 0, 999);
    if (['sanchong','corp','blackwall','endless'].indexOf(m.stage.selected) < 0) m.stage.selected = 'sanchong';
    var selIdx = stageIndex(m.stage.selected);
    if (!m.cheat && selIdx < 3 && selIdx >= m.stage.unlocked) m.stage.selected = 'sanchong';
    if (!m.core || typeof m.core !== 'object') m.core = {};
    m.core.shards = Math.max(0, Math.floor(m.core.shards) || 0);
    if (!m.core.nodes || typeof m.core.nodes !== 'object') m.core.nodes = {};
    CORE_NODES.forEach(function(n){
      m.core.nodes[n.id] = clamp(Math.floor(m.core.nodes[n.id]) || 0, 0, n.max);
    });
    return m;
  }
  function ensureStageCore(){
    sanitizeStageCore(meta);
    selectedStage = meta.stage.selected;
  }
  function starHTML(n){
    var out = '';
    for (var i=1;i<=3;i++) out += '<span class="' + (i<=n?'':'off') + '">★</span>';
    return out;
  }
  function renderStageGrid(){
    var grid = $('stageGrid'); if (!grid) return;
    grid.innerHTML = STAGES.map(function(st){
      var un = stageUnlocked(st.id), sel = selectedStage === st.id;
      var stars = st.time ? diffStars(st.id, stageDiffSel(st.id)) : 0;
      var badges = st.time && un
        ? '<div class="stDiffs">' + DIFFS.map(function(d){
            var ds = diffStars(st.id, d.id), dun = diffUnlocked(st.id, d.id);
            return '<span style="--dc:' + d.color + '"' + (ds ? ' class="done"' : '') + '>' +
              d.name + (ds ? ' ★' + ds : (dun ? ' —' : ' 🔒')) + '</span>';
          }).join('') + '</div>'
        : '';
      var foot = !un
        ? '<div class="stLock">✕ 未解鎖 — 通關「' + STAGES[stageIndex(st.id)-1].name + '」後開啟</div>'
        : (st.time
          ? '<div class="stStars">' + starHTML(stars) + (stars ? ' ' + diffById(stageDiffSel(st.id)).name + '已通關' : ' 尚未通關') + '</div>'
          : '<div class="stStars">最佳存活 ' + fmtTime(bestTime) + '</div>');
      return '<button type="button" class="stageCard' + (sel?' selected':'') + '" data-stage="' + st.id + '"' +
        (un ? '' : ' disabled') + ' role="radio" aria-checked="' + (sel?'true':'false') + '">' +
        '<div class="stNo">' + st.no + (st.time ? ' · 目標 ' + fmtTime(st.time) : ' · 無終點') + '</div>' +
        '<h3>' + st.name + '</h3><div class="stGoal">' + st.desc + '</div>' + badges + foot + '</button>';
    }).join('');
    renderDiffRow();
    syncDeploy();
  }
  function renderDiffRow(){
    var row = $('diffRow'); if (!row) return;
    var st = stageById(selectedStage);
    if (!st.time){
      row.innerHTML = '<div class="diffNote"><b>黑牆之外</b>沒有難度分級 — ' +
        '5:00 碎骨型登場、每 3 分鐘再來一隻，10:00 全場急速強化並持續疊加。' +
        '掉落 ×' + st.loot + '，Boss 擊殺給核心碎片，拚最佳存活 <b>' + fmtTime(bestTime) + '</b>。</div>';
      return;
    }
    var sel = stageDiffSel(st.id);
    row.innerHTML = '<div class="diffRow" role="radiogroup" aria-label="「' + st.name + '」難度">' +
      DIFFS.map(function(d){
        var un = diffUnlocked(st.id, d.id), stars = diffStars(st.id, d.id);
        var eff = runStageFor(st, d);
        var fc = firstClearBonus(st, d);
        var lock = !un
          ? '<div class="dfLock">🔒 通關「' + st.name + ' · ' + DIFFS[diffIndex(d.id)-1].name + '」解鎖</div>' : '';
        var first = !stars && un
          ? '<div class="dfReward">首通獎勵：P幣 +' + fc.parts + ' · 核心碎片 +' + fc.shards +
            ' · ' + RARITIES[fc.gear].name + '裝備 ×1</div>' : '';
        return '<button type="button" class="diffChip' + (sel === d.id ? ' selected' : '') +
          '" data-diff="' + d.id + '" style="--dc:' + d.color + '"' + (un ? '' : ' disabled') +
          ' role="radio" aria-checked="' + (sel === d.id) + '">' +
          '<span class="dfStars">' + starHTML(stars) + '</span>' +
          '<span class="dfName">' + d.name + '</span>' +
          '<div class="dfMod">敵人血量 <b>×' + eff.diff.toFixed(2) + '</b> · 傷害 <b>×' + eff.dmgMult.toFixed(2) +
          '</b> · Boss <b>×' + eff.bossMult.toFixed(2) + '</b>' +
          (d.spawn > 1 ? ' · 數量 <b>×' + d.spawn + '</b>' : '') + '</div>' +
          '<div class="dfReward">掉落 ×' + eff.loot + ' · 通關 P幣 +' + eff.clearParts +
          ' · 碎片 +' + eff.shards + ' · 保證' + RARITIES[eff.clearRarity].name + '裝' +
          (d.legChance ? '（' + Math.round(d.legChance*100) + '% 傳說）' : '') + '</div>' +
          first + lock + '</button>';
      }).join('') + '</div>';
  }
  /* effective numbers for an arbitrary stage+difficulty (preview) */
  function runStageFor(base, d){
    return { diff: base.diff * d.hp, dmgMult: base.dmgMult * d.dmg,
      bossMult: base.bossMult * d.boss,
      loot: Math.round(base.loot * d.loot * 100) / 100,
      clearParts: Math.round(base.clearParts * d.clearParts),
      shards: Math.round(base.shards * d.shards),
      clearRarity: bumpRarity(base.clearRarity, d.rarityBump) };
  }

  var weaponPickKey = '';
  function renderWeaponPick(){
    var grid = $('weaponGrid'); if (!grid) return;
    var wpKey = selectedClass + ':' + chosenStyle().id + ':' +
      (meta.equipped.arms || '-') + ':' + (typeof LANG !== 'undefined' ? LANG : 'zh');
    if (wpKey === weaponPickKey && grid.children.length) return;
    weaponPickKey = wpKey;
    var cls = CLASSES[selectedClass], cur = chosenStyle();
    var sub = $('weaponPickSub');
    if (sub) sub.textContent = cls.name + ' · ' + WEAPON_TYPES[cls.wtype].name +
      '四流派，普攻型態不同 · 同流派武器裝備再 +6% 傷害';
    grid.innerHTML = WEAPON_STYLES[selectedClass].map(function(st){
      var on = st.id === cur.id;
      return '<button type="button" class="weaponCard' + (on ? ' selected' : '') +
        '" data-wstyle="' + st.id + '" style="--cc:' + cls.color + '" role="radio" aria-checked="' +
        (on ? 'true' : 'false') + '">' +
        '<canvas class="weaponArt" data-wart="' + st.id + '" width="320" height="108" aria-hidden="true"></canvas>' +
        '<div class="wStyle">' + st.style + '</div><h4>' + st.name + '</h4><p>' + st.desc + '</p>' +
        '<div class="wStats">' + st.stats + '</div></button>';
    }).join('');
    grid.querySelectorAll('canvas[data-wart]').forEach(function(cv){
      var c2 = cv.getContext('2d');
      c2.fillStyle = 'rgba(5,7,10,.55)'; c2.fillRect(0, 0, 320, 108);
      var wid = cv.getAttribute('data-wart');
      if (selectedClass === 'samurai' && wid === 'iai')
        drawSheath(c2, 66, 84, 150, 0.10);
      if (selectedClass === 'samurai' && wid === 'dual')
        drawWeaponArt(c2, selectedClass, wid, 92, 78, 185, 0.16, 0);
      var gripCx = selectedClass === 'merc' ? 132 : selectedClass === 'netrunner' ? 112 : 92;
      drawWeaponArt(c2, selectedClass, wid, gripCx, 50,
        selectedClass === 'samurai' ? 205 : 192, -0.07, 0);
    });
    var note = $('armNote');
    if (note){
      var armG = gearById(meta.equipped.arms), at = armTypeOf(armG);
      var all = Object.keys(ARM_TYPES).map(function(k){
        var a = ARM_TYPES[k];
        return '<b>' + a.name + '</b>「' + a.skill + '」' +
          (a.rec ? '（' + CLASSES[a.rec].name + '推薦）' : '（全職業通用）');
      }).join(' · ');
      note.innerHTML = '義體手臂（不綁職業，裝上額外多一個自動技能）：' + all + '<br>' +
        (at ? '目前裝備：<b>' + escHtml(armG.name) + '</b> — ' + at.desc + ' 冷卻 ' + at.cd + ' 秒' +
          (at.rec === selectedClass ? '，<span class="rec">★ ' + cls.name + '推薦加成生效：冷卻-20%、傷害+25%</span>'
            : (at.rec ? '（' + CLASSES[at.rec].name + '推薦，目前職業照常觸發、無懲罰）' : '，全職業通用、無加成無懲罰'))
          : '目前未裝備義體手臂 — 到「裝備背包」裝上任一型，戰鬥中自動觸發技能（HUD 顯示冷卻）。');
    }
  }
  function syncDeploy(){
    var st = runStage(selectedStage), btn = $('startBtn'), sub = $('deploySub');
    if (!btn) return;
    btn.textContent = '▶ 出戰 · ' + st.name + (st.diffName ? ' · ' + st.diffName : '');
    var armT = armTypeOf(gearById(meta.equipped.arms));
    if (sub) sub.innerHTML = '<b>' + CLASSES[selectedClass].name + '</b> · ' + chosenStyle().name +
      (armT ? ' · ' + armT.name + '「' + armT.skill + '」' : '') + ' 出戰「' + st.name + '」— ' +
      (st.time
        ? '目標 <b>' + fmtTime(st.time) + '</b> 擊敗 <b>' + st.bossName + '</b> 通關' +
          (st.diffId === 'normal' && stageIndex(st.id) < 2
            ? '，解鎖「' + STAGES[stageIndex(st.id)+1].name + '」與本關困難' : '') +
          (st.diffId === 'hard' ? '，解鎖本關噩夢' : '')
        : '黑牆之外生存，5:00 後難度陡升，拚最佳存活與核心碎片') +
      ' · 街頭 Lv.' + meta.streetLevel + ' · 核心碎片 ' + meta.core.shards;
    var goal = $('deployGoal');
    if (goal) goal.textContent = st.time
      ? st.name + ' · ' + st.diffName + ' · 掉落 ×' + st.loot +
        ' · 通關 P幣 +' + st.clearParts + ' · 核心碎片 +' + st.shards +
        (diffStars(st.id, st.diffId) ? '' : ' · 首通另有獎勵')
      : '黑牆之外 · 掉落 ×' + st.loot + ' · Boss 擊殺給核心碎片';
  }
  var coreReturnTo = 'startOverlay';
  function renderCore(msg){
    var body = $('coreBody'); if (!body) return;
    $('coreMsg').textContent = msg || '';
    var nextNode = CORE_NODES.filter(function(n){ return meta.streetLevel < n.unlock; })[0];
    $('coreRes').innerHTML =
      '<span>街頭等級 <b>Lv.' + meta.streetLevel + '</b></span>' +
      '<span>' + coinIcon() + 'P幣 <b>' + partsLabel() + '</b></span>' +
      '<span>核心碎片 <b>' + meta.core.shards + '</b></span>' +
      '<span>' + (nextNode
        ? '下一個節點：街頭 Lv.' + nextNode.unlock + ' 解鎖「' + nextNode.name + '」'
        : '全部核心節點已解鎖') + '</span>';
    var groups = [];
    CORE_NODES.forEach(function(n){ if (groups.indexOf(n.group) < 0) groups.push(n.group); });
    var invested = coreInvested();
    var refundBar = '<div class="coreRefundBar"><div class="crText">' +
      '<b>點數返回</b> — 重置全部核心節點，已投入的 <b>P幣 ' + invested.parts +
      '</b> 與 <b>核心碎片 ' + invested.shards + '</b> 全額退回（共 ' + invested.levels +
      ' 級）。街頭等級與節點解鎖不受影響，退回後可重新分配流派。</div>' +
      '<button type="button" class="coreRefundBtn' + (coreRefundArm ? ' armed' : '') +
      '" data-core-refund="1"' + (invested.levels ? '' : ' disabled') + '>' +
      (invested.levels
        ? (coreRefundArm ? '確定返回？再點一次全額退回' : '點數返回')
        : '尚未投入點數') + '</button></div>';
    body.innerHTML = refundBar + groups.map(function(gname){
      var cards = CORE_NODES.filter(function(n){ return n.group === gname; }).map(function(n){
        var lv = coreLv(n.id), unlocked = meta.streetLevel >= n.unlock, maxed = lv >= n.max;
        var cost = coreCost(n, lv);
        var canPay = meta.parts >= cost.parts && meta.core.shards >= cost.shards;
        var pips = '';
        for (var i=1;i<=n.max;i++) pips += '<span class="' + (i<=lv?'':'off') + '">◆</span>';
        var fxLine = (!unlocked
          ? '每級：' + n.per
          : (lv ? '目前：<b>' + n.fx(lv) + '</b>' : '尚未升級 · 每級：' + n.per) +
            (maxed ? '' : '<br>下一級：<span class="next">' + n.fx(lv+1) + '</span>')) +
          (n.note ? '<span class="coreNote">' + n.note + '</span>' : '');
        var foot;
        if (!unlocked) foot = '<div class="coreCost">✕ 未解鎖 — 街頭聲望升到 <b>Lv.' + n.unlock + '</b> 解鎖</div>' +
          '<button type="button" class="gearBtn ghost coreBtn" disabled>未解鎖</button>';
        else if (maxed) foot = '<div class="coreCost">★ 已強化到上限</div>' +
          '<button type="button" class="gearBtn ghost coreBtn" disabled>已滿級</button>';
        else foot = '<div class="coreCost">升級費用：<span class="' + (meta.parts>=cost.parts?'':'lack') + '">P幣 ' +
            cost.parts + '</span>' + (cost.shards
              ? ' · <span class="' + (meta.core.shards>=cost.shards?'':'lack') + '">核心碎片 ' + cost.shards + '</span>' : '') +
            (canPay ? '' : '<br>材料不足 — 打一局結算帶回P幣與碎片') + '</div>' +
          '<button type="button" class="gearBtn coreBtn" data-core-up="' + n.id + '"' +
            (canPay ? '' : ' disabled') + '>升級 Lv.' + (lv+1) + '</button>';
        return '<div class="coreCard' + (unlocked?' unlocked':' locked') + (maxed?' maxed':'') +
          '" style="--cc:' + n.color + '">' +
          '<div class="coreTop"><div class="coreIcon">' + skillIcon(n.icon, maxed) + '</div><div>' +
          '<div class="coreKind">' + n.kind + ' · 街頭 Lv.' + n.unlock + ' 解鎖</div>' +
          '<h3>' + n.name + ' <span style="color:' + n.color + '">Lv.' + lv + '/' + n.max + '</span></h3>' +
          '<div class="corePips">' + pips + '</div></div></div>' +
          '<div class="coreFx">' + fxLine + '</div>' +
          '<div class="coreFoot">' + foot + '</div></div>';
      }).join('');
      return '<div class="equipSection"><h3>' + gname + '</h3><div class="coreGrid">' + cards + '</div></div>';
    }).join('');
    paintSkillIcons($('coreOverlay'));
  }
  function openCore(from){
    coreReturnTo = from;
    coreRefundArm = false;
    showOverlay('coreOverlay');
    $('coreOverlay').scrollTop = 0;
    deferAfterPaint(function(){
      if ($('coreOverlay').classList.contains('open')) renderCore('');
    });
  }


  /* ================= black market: 妮彩 =================
     Daily stock at deliberately high prices. v0.1.8 published odds,
     rolled independently per piece: common 68% / rare 25% /
     epic 6.76% / legendary 0.24% — any rarity can appear, the higher
     the rarer and the pricier, so the market stays a surprise rather
     than a farm-money shortcut to top gear.
     Each piece can be gambled once: five neon dice, poker hand ranks,
     win = discount by hand strength, lose = +10%, tie = reroll.
     Stock + results persist in meta.blackMarket; a new local date
     restocks for free, manual refresh costs escalating P幣. */
  var BM_HANDS = ['散牌','一對','兩對','三條','順子','葫蘆','鐵支','五同'];
  var BM_DISCOUNT = [0.95, 0.90, 0.85, 0.75, 0.65, 0.55, 0.40, 0.20];
  var BM_DISCOUNT_LABEL = ['九五折','九折','八五折','七五折','六五折','五五折','四折','二折'];
  var BM_LINES = [
    '「沒有命運，只有你擲出的結果。」',
    '「價格肯定高。便宜的東西，早就被企業買走了。」',
    '「輸了別怪骰子，怪你那隻手。」',
    '「上帝已死，骰子還活著。擲吧。」',
    '「我不賣希望，只賣裝備。希望不打折。」'
  ];
  var bmReturnTo = 'startOverlay';
  var bmRolling = false;
  function bmPriceFor(gear){
    /* high prices at every rarity; epic/legendary jump hard so seeing
       one on the shelf is a surprise, not a shortcut around farming */
    var score = gearScore(gear), raw, lo, hi;
    if (gear.rarity === 'legendary'){ raw = 6000 + score*35; lo = 7500; hi = 12000; }
    else if (gear.rarity === 'epic'){ raw = 1600 + score*10; lo = 1800; hi = 3200; }
    else if (gear.rarity === 'rare'){ raw = 520 + score*4; lo = 550; hi = 1150; }
    else { raw = 140 + score*2; lo = 150; hi = 340; }
    return clamp(Math.round(raw/10)*10, lo, hi);
  }
  /* v0.1.8 published odds, per piece: 普通 68% · 稀有 25% ·
     史詩 6.76% · 傳說 0.24% (shown on the black market page) */
  function bmRollRarity(){
    var r = Math.random();
    if (r < 0.0024) return 'legendary';
    if (r < 0.07) return 'epic';        /* 0.0024 + 0.0676 */
    if (r < 0.32) return 'rare';        /* 0.07 + 0.25 */
    return 'common';                    /* remaining 0.68 */
  }
  function bmRollStock(){
    var slots = SLOTS.map(function(x){ return x.id; });
    for (var i=slots.length-1;i>0;i--){
      var j = Math.floor(Math.random()*(i+1));
      var t = slots[i]; slots[i] = slots[j]; slots[j] = t;
    }
    slots.push(SLOTS[Math.floor(Math.random()*SLOTS.length)].id);
    return slots.map(function(slotId){
      /* no guarantees: every piece rolls the published odds on its own */
      var rarity = bmRollRarity();
      var gear = makeGear(slotId, rarity);
      if (gear.q < 0.3) gear = makeGear(slotId, rarity);
      return { gear:gear, price:bmPriceFor(gear), sold:false,
        gambled:false, mult:1, deal:'' };
    });
  }
  function ensureBlackMarket(){
    if (!meta.blackMarket || typeof meta.blackMarket !== 'object')
      meta.blackMarket = { date:'', items:[], refreshCount:0 };
    var bm = meta.blackMarket, today = guildToday();
    bm.refreshCount = Math.max(0, Math.floor(bm.refreshCount) || 0);
    var valid = Array.isArray(bm.items) && bm.items.length === 6 &&
      bm.items.every(function(it){
        return it && it.gear && it.gear.id && it.gear.slot &&
          RARITIES[it.gear.rarity] && it.gear.stats && it.price > 0;
      });
    /* oddsV 2 = v0.1.8 published odds; shelves rolled under the old
       common/rare-only rules restock once for free on update */
    if (bm.date !== today || !valid || bm.oddsV !== 2){
      bm.date = today;
      bm.items = bmRollStock();
      bm.refreshCount = 0;
      bm.oddsV = 2;
      saveMeta();
    }
    return bm;
  }
  function bmRefreshCost(){
    return cheatFree(40 + ensureBlackMarket().refreshCount*30);
  }
  function bmFinalPrice(item){
    return cheatFree(Math.max(5, Math.round(item.price*(item.mult || 1)/5)*5));
  }
  function bmEvalHand(dice){
    var counts = {};
    dice.forEach(function(v){ counts[v] = (counts[v] || 0) + 1; });
    var groups = Object.keys(counts).map(function(v){
      return { v:Number(v), c:counts[v] };
    }).sort(function(a,b){ return b.c - a.c || b.v - a.v; });
    var uniq = groups.map(function(g){ return g.v; }).sort(function(a,b){ return a-b; });
    var straight = uniq.length === 5 && uniq[4] - uniq[0] === 4;
    var rank;
    if (groups[0].c === 5) rank = 7;
    else if (groups[0].c === 4) rank = 6;
    else if (groups[0].c === 3 && groups[1].c === 2) rank = 5;
    else if (straight) rank = 4;
    else if (groups[0].c === 3) rank = 3;
    else if (groups[0].c === 2 && groups[1].c === 2) rank = 2;
    else if (groups[0].c === 2) rank = 1;
    else rank = 0;
    var key = straight ? [uniq[4]] : groups.map(function(g){ return g.v; });
    /* v0.1.7 readable hands: dice sorted with pairs/triples together,
       matched values flagged for the yellow frame, plus a plain-language
       breakdown of what the hand is made of. */
    var sorted = straight ? uniq.slice() : groups.reduce(function(out, g){
      for (var i=0;i<g.c;i++) out.push(g.v);
      return out;
    }, []);
    var matched = straight ? uniq.slice()
      : groups.filter(function(g){ return g.c >= 2; })
          .map(function(g){ return g.v; });
    var kickers = groups.filter(function(g){ return g.c === 1; })
      .map(function(g){ return g.v; });
    var detail;
    if (rank === 7) detail = groups[0].v + ' ×5 · 五顆全同';
    else if (rank === 6) detail = groups[0].v + ' ×4 ＋ 踢腳 ' + kickers[0];
    else if (rank === 5) detail = groups[0].v + ' ×3 ＋ ' + groups[1].v + ' ×2';
    else if (rank === 4) detail = uniq.join('－') + ' · 連號';
    else if (rank === 3) detail = groups[0].v + ' ×3 ＋ 踢腳 ' + kickers.join('、');
    else if (rank === 2) detail = groups[0].v + '對 ＋ ' + groups[1].v +
      '對 · 踢腳 ' + kickers[0];
    else if (rank === 1) detail = '對子 ' + groups[0].v + '・' + groups[0].v +
      ' ＋ 踢腳 ' + kickers.join('、');
    else detail = '沒有對子 · 最高 ' + Math.max.apply(null, dice);
    return { rank:rank, name:BM_HANDS[rank], key:key, sorted:sorted,
      matched:matched, detail:detail };
  }
  function bmCompareHand(a, b){
    if (a.rank !== b.rank) return a.rank > b.rank ? 1 : -1;
    for (var i=0;i<Math.max(a.key.length,b.key.length);i++){
      var d = (a.key[i] || 0) - (b.key[i] || 0);
      if (d) return d > 0 ? 1 : -1;
    }
    return 0;
  }
  var BM_PIPS = {
    1:[[50,50]], 2:[[28,28],[72,72]], 3:[[26,26],[50,50],[74,74]],
    4:[[28,28],[72,28],[28,72],[72,72]],
    5:[[26,26],[74,26],[50,50],[26,74],[74,74]],
    6:[[28,24],[72,24],[28,50],[72,50],[28,76],[72,76]]
  };
  function bmDieHTML(v, dealer, rolling, state){
    /* state: '' plain · 'matched' forms the hand · 'kicker' leftover ·
       'reveal' just flipped open (combines as 'matched reveal' etc.) */
    return '<span class="bmDie' + (dealer ? ' dealer' : '') +
      (rolling ? ' rolling' : '') + (state ? ' ' + state : '') +
      '" role="img" aria-label="骰子 ' + v + '">' +
      BM_PIPS[v].map(function(pt){
        return '<i style="left:' + pt[0] + '%;top:' + pt[1] + '%"></i>';
      }).join('') + '<b class="bmDieNum">' + v + '</b></span>';
  }
  function bmDiceHTML(dice, dealer, rolling, hand, revealCount){
    /* hand: evaluated hand for matched/kicker framing once fully open.
       revealCount: during the staggered flip, dice past it stay covered. */
    return dice.map(function(v, i){
      if (revealCount != null && i >= revealCount)
        return '<span class="bmDie covered' + (dealer ? ' dealer' : '') +
          '" role="img" aria-label="未開的骰子"></span>';
      var state = '';
      if (hand) state = hand.matched.indexOf(v) >= 0 ? 'matched' : 'kicker';
      if (revealCount != null && i === revealCount - 1)
        state = (state ? state + ' ' : '') + 'reveal';
      return bmDieHTML(v, dealer, rolling, state);
    }).join('');
  }
  function bmCoveredHTML(dealer){
    return bmDiceHTML([1,1,1,1,1], dealer, false, null, 0);
  }
  function bmRollDice(){
    var out = [];
    for (var i=0;i<5;i++) out.push(1 + Math.floor(Math.random()*6));
    return out;
  }
  function renderBlackMarket(msg){
    var grid = $('bmGrid'); if (!grid) return;
    var bm = ensureBlackMarket();
    $('bmMsg').textContent = msg || '';
    $('bmParts').textContent = 'P幣 ' + partsLabel();
    var cost = bmRefreshCost();
    var refreshBtn = $('bmRefreshBtn');
    refreshBtn.textContent = '刷新貨架 · P幣 ' + cost;
    refreshBtn.disabled = bmRolling || slotSpinning || meta.parts < cost;
    var soldCount = bm.items.filter(function(it){ return it.sold; }).length;
    $('bmDaily').textContent = '今日貨架 · 明日自動刷新' +
      (bm.refreshCount ? ' · 已手動刷新 ' + bm.refreshCount + ' 次' : '') +
      (soldCount ? ' · 已售出 ' + soldCount + ' 件' : '');
    var seed = bm.date.split('-').join('') * 1 + bm.refreshCount + soldCount;
    $('bmLine').textContent = BM_LINES[Math.abs(seed) % BM_LINES.length];
    grid.innerHTML = bm.items.map(function(item, idx){
      var g = item.gear, r = RARITIES[g.rarity];
      var finalPrice = bmFinalPrice(item);
      var lack = !item.sold && meta.parts < finalPrice;
      var dealTag = item.deal
        ? '<span class="bmDealTag' + ((item.mult || 1) > 1 ? ' lose' : '') + '">' +
          escHtml(item.deal) + '</span>' : '';
      return '<div class="bmCard' + (item.sold ? ' sold' : '') +
        '" style="--rc:' + r.color + '">' +
        '<div class="bmCardTop"><div class="gearIconWrap" style="--rc:' + r.color + '">' +
        gearIconHTML(g) + '</div><div><h4>' + escHtml(g.name) + '</h4>' +
        '<span class="rarityTag" style="background:' + r.color + '">' + r.name + '</span>' +
        '<div class="bmMeta">' + slotName(g.slot) + ' · 評分 ' + gearScore(g) +
        ' · 品質 ' + Math.round((g.q || 0.5)*100) + '%</div>' +
        weaponTagHTML(g, true) + '</div></div>' +
        '<div class="bmStats">' + statsText(g) + compareSummaryHTML(g) + dealTag + '</div>' +
        '<div class="bmPriceRow"><span class="bmPrice">P幣 ' + finalPrice + '</span>' +
        ((item.mult || 1) !== 1
          ? '<span class="bmPriceWas">原價 ' + item.price + '</span>' : '') +
        (lack ? '<span class="bmMeta">P幣不足，還差 ' + (finalPrice - meta.parts) + '</span>' : '') +
        '</div>' +
        '<div class="bmBtns">' +
        '<button type="button" class="bmGambleBtn" data-bm-gamble="' + idx + '"' +
        ((item.sold || item.gambled || bmRolling || slotSpinning) ? ' disabled' : '') + '>' +
        (item.sold ? '已售出' : (item.gambled ? '已賭過' : '賭骰打折')) + '</button>' +
        '<button type="button" class="bmBuyBtn" data-bm-buy="' + idx + '"' +
        ((item.sold || lack || bmRolling || slotSpinning) ? ' disabled' : '') + '>' +
        (item.sold ? '已售出' : '購買') + '</button>' +
        '</div></div>';
    }).join('');
    paintGearIcons(grid);
    updateSlotUI();
  }
  function openBlackMarket(from){
    bmReturnTo = from;
    showOverlay('blackMarketOverlay');
    $('blackMarketOverlay').scrollTop = 0;
    deferAfterPaint(function(){
      if ($('blackMarketOverlay').classList.contains('open'))
        renderBlackMarket('');
    });
  }
  function bmGamble(idx){
    var bm = ensureBlackMarket(), item = bm.items[idx];
    if (!item || item.sold || item.gambled || bmRolling || slotSpinning) return;
    bmRolling = true;
    var arena = $('bmArena'), result = $('bmResult');
    arena.hidden = false;
    arena.classList.remove('suspense');
    $('bmPlayerSide').className = 'bmSide';
    $('bmDealerSide').className = 'bmSide dealerSide';
    $('bmArenaTitle').innerHTML = '霓虹骰局 · 賭「<b>' + escHtml(item.gear.name) +
      '</b>」的折扣';
    $('bmPlayerHand').textContent = '擲骰中…';
    $('bmDealerHand').textContent = '擲骰中…';
    $('bmPlayerDetail').textContent = '';
    $('bmDealerDetail').textContent = '';
    result.className = 'bmResult';
    result.textContent = '';
    renderBlackMarket('骰子在妮彩指尖發光——命運自己擲。');
    arena.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block:'nearest' });

    /* The result is decided up front; everything below is theatre:
       decelerating shuffle -> covered hold -> your dice flip one by one
       -> a held breath -> 妮彩's dice flip one by one -> verdict. */
    var playerDice = bmRollDice(), dealerDice = bmRollDice();
    var player = bmEvalHand(playerDice), dealer = bmEvalHand(dealerDice);
    var fast = REDUCED;
    function after(ms, fn){ setTimeout(fn, fast ? Math.min(ms, 60) : ms); }
    function suspenseText(t){
      result.className = 'bmResult suspenseText';
      result.textContent = t;
    }

    function settle(){
      arena.classList.remove('suspense');
      result.className = 'bmResult';
      var cmp = bmCompareHand(player, dealer);
      bmRolling = false;
      if (cmp !== 0){
        $(cmp > 0 ? 'bmPlayerSide' : 'bmDealerSide').classList.add('winner');
        $(cmp > 0 ? 'bmDealerSide' : 'bmPlayerSide').classList.add('loser');
      }
      if (cmp > 0){
        item.gambled = true;
        item.mult = BM_DISCOUNT[player.rank];
        item.deal = player.name + '贏 · ' + BM_DISCOUNT_LABEL[player.rank];
        saveMeta(); sfx('evo');
        result.innerHTML = '<span class="win">你贏了——' + player.name +
          ' 壓過 ' + dealer.name + '。</span>「' + escHtml(item.gear.name) + '」' +
          BM_DISCOUNT_LABEL[player.rank] + '，P幣 ' + bmFinalPrice(item) + '。';
        renderBlackMarket('妮彩把骰子收回袖口：「這局算你的。」');
      } else if (cmp < 0){
        item.gambled = true;
        item.mult = 1.1;
        item.deal = '賭輸 · 加價一成';
        saveMeta(); sfx('hurt');
        result.innerHTML = '<span class="lose">妮彩贏了——' + dealer.name +
          ' 壓過 ' + player.name + '。</span>「' + escHtml(item.gear.name) +
          '」加價一成，P幣 ' + bmFinalPrice(item) + '。';
        renderBlackMarket('妮彩笑了：「輸了別怪骰子，怪你那隻手。」');
      } else {
        sfx('gem');
        result.innerHTML = '<span class="tie">平手——雙方都是' + player.name +
          '。</span>價格不變，可以再擲一次。';
        renderBlackMarket('平手。妮彩挑眉：「再擲一次，命運還沒說完。」');
      }
    }

    function revealSide(dealerSide, hand, done){
      var diceEl = $(dealerSide ? 'bmDealerDice' : 'bmPlayerDice');
      var handEl = $(dealerSide ? 'bmDealerHand' : 'bmPlayerHand');
      var detailEl = $(dealerSide ? 'bmDealerDetail' : 'bmPlayerDetail');
      var shown = 0;
      (function flip(){
        shown++;
        var last = shown >= 5;
        /* matched/kicker framing lands only once the whole hand is open,
           so the pattern reads in one glance instead of leaking early */
        diceEl.innerHTML = bmDiceHTML(hand.sorted, dealerSide, false,
          last ? hand : null, shown);
        sfx('mark', 0.85 + shown * 0.13);
        if (!last){ after(120, flip); return; }
        handEl.textContent = hand.name;
        detailEl.textContent = hand.detail;
        sfx('gem', dealerSide ? 0.9 : 1.15);
        after(300, done);
      })();
    }

    function coveredHold(){
      arena.classList.add('suspense');
      $('bmPlayerDice').innerHTML = bmCoveredHTML(false);
      $('bmDealerDice').innerHTML = bmCoveredHTML(true);
      $('bmPlayerHand').textContent = '？？？';
      $('bmDealerHand').textContent = '？？？';
      suspenseText('妮彩按住骰子，不讓你看——');
      sfx('mark', 0.6);
      after(380, function(){
        suspenseText('……開你的。');
        sfx('mark', 0.75);
        after(300, function(){
          revealSide(false, player, function(){
            suspenseText('你的牌定了。妮彩的呢——');
            sfx('mark', 0.65);
            after(400, function(){
              suspenseText('……開妮彩的。');
              after(280, function(){ revealSide(true, dealer, settle); });
            });
          });
        });
      });
    }

    /* decelerating shuffle: ticks stretch out as the dice lose energy */
    var delays = fast ? [50, 50, 60]
      : [50, 50, 55, 60, 75, 95, 125, 165];
    var tick = 0;
    (function shuffle(){
      $('bmPlayerDice').innerHTML = bmDiceHTML(bmRollDice(), false, true);
      $('bmDealerDice').innerHTML = bmDiceHTML(bmRollDice(), true, true);
      if (tick % 2 === 0) sfx('mark', 0.8 + tick * 0.06);
      if (tick < delays.length){ setTimeout(shuffle, delays[tick++]); }
      else coveredHold();
    })();
  }
  function bmBuy(idx){
    var bm = ensureBlackMarket(), item = bm.items[idx];
    if (!item || item.sold || bmRolling || slotSpinning) return;
    var price = bmFinalPrice(item);
    if (meta.parts < price){
      renderBlackMarket('P幣不足：需要 ' + price + '，你只有 ' + meta.parts +
        '。打一局結算帶回，或先賭骰把價格壓下來。');
      return;
    }
    if (meta.inventory.length >= INV_CAP){
      renderBlackMarket('背包已滿（' + meta.inventory.length + '/' + INV_CAP +
        '）——先去裝備背包分解弱裝，再回來買。');
      return;
    }
    meta.parts -= price;
    var bought = JSON.parse(JSON.stringify(item.gear));
    bought.t = Date.now();
    meta.inventory.push(bought);
    item.sold = true;
    saveMeta(); sfx('levelup');
    renderBlackMarket('買定離手：「' + bought.name + '」已進背包（P幣 -' + price +
      '）。到裝備頁裝上它，今晚的街會怕你一點。');
    deferAfterPaint(updateStreetUI);
  }
  function bmRefresh(){
    if (bmRolling || slotSpinning) return;
    var bm = ensureBlackMarket(), cost = bmRefreshCost();
    if (meta.parts < cost){
      renderBlackMarket('P幣不足以刷新貨架：需要 ' + cost + '，你只有 ' + meta.parts + '。');
      return;
    }
    meta.parts -= cost;
    bm.items = bmRollStock();
    bm.refreshCount++;
    $('bmArena').hidden = true;
    saveMeta(); sfx('gem');
    renderBlackMarket('妮彩換了一批貨（P幣 -' + cost + '）。新貨架、新骰局——下一次刷新 P幣 ' +
      bmRefreshCost() + '。');
    deferAfterPaint(updateStreetUI);
  }

  /* ================= black market slot: 妮彩拉霸 =================
     Pure P幣 wager, three reels, classic paytable on the machine
     (v0.1.19 graded symbols, v0.1.21 small-win rebalance, v0.1.22
     win-feel rebalance): 777 x420 (jackpot) / BAR BAR BAR x120
     (second prize) / unicorn x60 / ouroboros x50 / katana x40 /
     chip x35 / dice x30 / P-coin x25 / pair of 7s x20 / pair of
     BARs x10 / ordinary pair x3 / single 7 x2 (multipliers are the
     total returned, stake included). Pairs pay in any two
     positions; "single 7" is exactly one 7 with no pair anywhere.
     Every hit now profits — the old single-7 x1 stake-back is gone.
     Why the draw is outcome-first (v0.1.21): three independent reels
     cannot pay an ordinary pair x2 and stay under water — at the old
     reel weights that one line alone returned ~64% and the whole
     machine ~159%, while the old machine hid its return in rare
     triples (hit rate ~18%, median longest losing streak ~28 in a
     1000-spin test). So the result category is drawn first from
     SLOT_OUTCOMES, then faces are built to match it exactly
     (slotEval re-checks the built faces, so paytable and payout can
     never drift). The table sums to a 95.0% theoretical return —
     deliberately NOT shown anywhere in the UI. v0.1.22 trades the
     v0.1.21 frequent stake-back/small-win drip for wins that feel
     like wins: 777 is 4x as likely (mean wait 2500 spins, was
     10000), every multiplier above it rose too, and the average
     hit pays ~5.2x — at the cost of a lower hit rate (~18.4%,
     all profitable; median longest dry streak ~27 per 1000 spins
     in simulation, vs ~21 no-profit under v0.1.21). Symbol face
     frequencies stay close to the old reel weights (w below), so
     the reels look the same; only how often faces line up changed.
     Stop mode is the player's choice, switchable mid-spin: manual
     (three presses, reels never stop on their own) or auto (reels
     lock left-to-right by themselves, pressing early still works).
     Every lock lands with a clunk, a flash and a buzz. */
  var SLOT_SYMBOLS = [
    { g:'7',   name:'7',     color:'#ffe600', w:0.51, mult:420 },
    { g:'BAR', name:'BAR',   color:'#ff2e9e', w:0.90, mult:120, cls:'barSym' },
    { name:'獨角獸', color:'#7df9ff', w:0.97, mult:60,
      art:'<polygon points="52,2 44,20 36,14" fill="currentColor"/>' +
        '<path d="M44 20 L54 34 L58 44 L48 50 L40 44 L44 62 L24 62 L28 50 L18 46 L26 38 L16 32 L25 24 L32 16 Z" fill="currentColor" fill-opacity=".16" stroke="currentColor" stroke-width="3.4" stroke-linejoin="round"/>' +
        '<path d="M31 23 L27 41" stroke="#0b0616" stroke-width="2.4" opacity=".45" stroke-linecap="round"/>' +
        '<path d="M40 32 q4 3.4 8.5 .6" fill="none" stroke="#0b0616" stroke-width="3" stroke-linecap="round"/>' +
        '<circle cx="52" cy="44" r="1.8" fill="#0b0616"/>' },
    { name:'銜尾蛇', color:'#9dff2e', w:1.07, mult:50,
      art:'<path d="M42.5 15.8 A21 21 0 1 0 49.2 22" fill="none" stroke="currentColor" stroke-width="7.5" stroke-linecap="round"/>' +
        '<polygon points="49,22 55,13 53,27" fill="currentColor"/>' +
        '<polygon points="28,4 56,12 42,24 32,15" fill="currentColor"/>' +
        '<path d="M40 12 q3.5 2.6 7 .4" fill="none" stroke="#0b0616" stroke-width="2.6" stroke-linecap="round"/>' +
        '<path d="M56 12 l6-3 M56 12 l6 3" stroke="#ff2e9e" stroke-width="2.4" stroke-linecap="round"/>' +
        '<path d="M18 22 l5 4 M13 36 l6 1 M20 50 l5-3" stroke="#0b0616" stroke-width="2.4" stroke-linecap="round" opacity=".55"/>' },
    { name:'武士刀', color:'#ff1744', w:1.17, mult:40,
      art:'<path d="M52 5 L59 3 L55 17 L29 45 L21 38 Z" fill="currentColor" fill-opacity=".22" stroke="currentColor" stroke-width="3.2" stroke-linejoin="round"/>' +
        '<path d="M54 9 L27 40" stroke="#fff" stroke-width="2" opacity=".75"/>' +
        '<path d="M15 35 L31 51" stroke="#ffe600" stroke-width="5" stroke-linecap="round"/>' +
        '<path d="M20 44 L9 57" stroke="currentColor" stroke-width="7" stroke-linecap="round"/>' +
        '<path d="M16 49 l4 4 M12 53 l4 4" stroke="#0b0616" stroke-width="2"/>' },
    { name:'晶片', color:'#b26bff', w:1.27, mult:35,
      art:'<rect x="17" y="17" width="30" height="30" rx="4" fill="currentColor" fill-opacity=".16" stroke="currentColor" stroke-width="3.4"/>' +
        '<rect x="26" y="26" width="12" height="12" fill="currentColor"/>' +
        '<path d="M24 17 V8 M32 17 V8 M40 17 V8 M24 56 v-9 M32 56 v-9 M40 56 v-9 M17 24 H8 M17 32 H8 M17 40 H8 M56 24 h-9 M56 32 h-9 M56 40 h-9" stroke="currentColor" stroke-width="3.4" stroke-linecap="round"/>' },
    { name:'骰子', color:'#ff9100', w:1.52, mult:30,
      art:'<rect x="12" y="12" width="40" height="40" rx="9" fill="currentColor" fill-opacity=".16" stroke="currentColor" stroke-width="3.6"/>' +
        '<circle cx="23" cy="23" r="4.4" fill="currentColor"/><circle cx="41" cy="23" r="4.4" fill="currentColor"/>' +
        '<circle cx="32" cy="32" r="4.4" fill="currentColor"/>' +
        '<circle cx="23" cy="41" r="4.4" fill="currentColor"/><circle cx="41" cy="41" r="4.4" fill="currentColor"/>' },
    { name:'P幣', color:'#ff2e9e', w:1.90, mult:25,
      art:'<circle cx="32" cy="32" r="22" fill="currentColor" fill-opacity=".16" stroke="currentColor" stroke-width="3.6"/>' +
        '<circle cx="32" cy="32" r="16.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-dasharray="3.5 3.5" opacity=".8"/>' +
        '<text x="32" y="43" text-anchor="middle" font-family="Share Tech Mono,monospace" font-size="30" font-weight="900" fill="currentColor">P</text>' }
  ];
  var SLOT_BETS = [5, 10, 25, 50, 100, 500, 1000];
  var slotBet = 10;
  var slotAuto = false; /* false = 手動停 (default), true = 自動停 */
  var slotSpinning = false;
  var slotRun = null; /* live spin: bet/finalReels/outcome/stopped/timers */
  var slotNet = 0;
  var slotShown = [0, 0, 0];
  /* Outcome table (v0.1.22): [kind, probability, symbol] — symbol is
     set for triples and the 7/BAR pairs, null where the faces are
     built from the face weights. Probabilities sum to 1 and the
     paytable-weighted return is exactly 0.95 (see block comment);
     neither number is ever rendered. */
  var SLOT_OUTCOMES = [
    ['triple',    0.00040, 0], /* 777 x420 — mean wait 2500 spins */
    ['triple',    0.00050, 1], /* BAR x120 */
    ['triple',    0.00050, 2], /* unicorn x60 */
    ['triple',    0.00060, 3], /* ouroboros x50 */
    ['triple',    0.00075, 4], /* katana x40 */
    ['triple',    0.000857, 5], /* chip x35 */
    ['triple',    0.00100, 6], /* dice x30 */
    ['triple',    0.00120, 7], /* P-coin x25 */
    ['sevenPair', 0.00250, 0], /* x20 */
    ['barPair',   0.00500, 1], /* x10 */
    ['pair',      0.10000, -1], /* ordinary pair x3 */
    ['single7',   0.07100, 0], /* x2 — a real win, not stake back */
    ['lose',      0.815693, -1]
  ];
  /* pick one symbol from candidates by face weight w */
  function slotPickFace(cands){
    var total = 0, i;
    for (i=0;i<cands.length;i++) total += SLOT_SYMBOLS[cands[i]].w;
    var r = Math.random() * total;
    for (i=0;i<cands.length;i++){
      r -= SLOT_SYMBOLS[cands[i]].w;
      if (r < 0) return cands[i];
    }
    return cands[cands.length - 1];
  }
  function slotShuffle3(a){
    for (var i=2;i>0;i--){
      var j = Math.floor(Math.random() * (i + 1)), t = a[i];
      a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  /* Draw the result category, then build faces that evaluate to
     exactly that category: a pair's third face is anything but the
     paired symbol, single-7 companions never pair up, and a loss is
     three different faces with no 7 (any 7 or any pair now pays, so
     that is the only losing shape left). */
  function slotDrawReels(){
    var r = Math.random(), i, kind = 'lose', sym = -1;
    for (i=0;i<SLOT_OUTCOMES.length;i++){
      r -= SLOT_OUTCOMES[i][1];
      if (r < 0){ kind = SLOT_OUTCOMES[i][0]; sym = SLOT_OUTCOMES[i][2]; break; }
    }
    var all = [0,1,2,3,4,5,6,7], noSeven = [1,2,3,4,5,6,7];
    if (kind === 'triple') return [sym, sym, sym];
    if (kind === 'sevenPair' || kind === 'barPair'){
      var third = slotPickFace(all.filter(function(v){ return v !== sym; }));
      return slotShuffle3([sym, sym, third]);
    }
    if (kind === 'pair'){
      var s = slotPickFace([2,3,4,5,6,7]);
      var t3 = slotPickFace(all.filter(function(v){ return v !== s; }));
      return slotShuffle3([s, s, t3]);
    }
    if (kind === 'single7'){
      var a = slotPickFace(noSeven);
      var b = slotPickFace(noSeven.filter(function(v){ return v !== a; }));
      return slotShuffle3([0, a, b]);
    }
    var x = slotPickFace(noSeven);
    var y = slotPickFace(noSeven.filter(function(v){ return v !== x; }));
    var z = slotPickFace(noSeven.filter(function(v){ return v !== x && v !== y; }));
    return slotShuffle3([x, y, z]);
  }
  function slotEval(reels){
    var a = reels[0], b = reels[1], c = reels[2];
    if (a === 0 && b === 0 && c === 0)
      return { mult:420, kind:'jackpot', label:'777', win:[0,1,2] };
    if (a === 1 && b === 1 && c === 1)
      return { mult:120, kind:'bar3', label:'BAR三同', win:[0,1,2] };
    if (a === b && b === c)
      return { mult:SLOT_SYMBOLS[a].mult, kind:'triple',
        label:SLOT_SYMBOLS[a].name + '三同', win:[0,1,2] };
    var pairs = [[0,1],[1,2],[0,2]];
    for (var i=0;i<pairs.length;i++){
      var x = pairs[i][0], y = pairs[i][1];
      if (reels[x] === reels[y]){
        if (reels[x] === 0)
          return { mult:20, kind:'sevenPair', label:'77兩同', win:[x,y] };
        if (reels[x] === 1)
          return { mult:10, kind:'barPair', label:'BAR兩同', win:[x,y] };
        /* ordinary pair pays x3 since v0.1.22 — small, but a win
           you can feel, not a drip */
        return { mult:3, kind:'pair',
          label:SLOT_SYMBOLS[reels[x]].name + '兩同', win:[x,y] };
      }
    }
    var sevens = reels.filter(function(v){ return v === 0; }).length;
    if (sevens === 1)
      return { mult:2, kind:'single7', label:'單7', win:[reels.indexOf(0)] };
    return { mult:0, kind:'lose', label:'', win:[] };
  }
  function slotSymInner(s){
    return s.art
      ? '<svg viewBox="0 0 64 64" aria-hidden="true" focusable="false">' + s.art + '</svg>'
      : s.g;
  }
  function slotReelHTML(symIdx, cls, idx){
    var s = SLOT_SYMBOLS[symIdx];
    return '<div class="slotReel' + (cls ? ' ' + cls : '') +
      '" data-slot-reel="' + idx + '">' +
      '<span class="slotSym' + (s.cls ? ' ' + s.cls : '') +
      '" data-sym="' + symIdx + '" style="--sc:' + s.color + '">' +
      slotSymInner(s) + '</span></div>';
  }
  /* Paint in place: rebuilding the reels every spin tick would restart
     the stopped reel's pop animation and kill its flash, so only the
     symbol that actually changed is swapped. */
  function slotPaintReels(classes){
    var wrap = $('slotReels'); if (!wrap) return;
    if (wrap.children.length !== 3){
      wrap.innerHTML = slotShown.map(function(symIdx, i){
        return slotReelHTML(symIdx, classes ? classes[i] : '', i);
      }).join('');
    } else {
      for (var i=0;i<3;i++){
        var reel = wrap.children[i];
        reel.className = 'slotReel' + (classes && classes[i] ? ' ' + classes[i] : '');
        var sym = reel.querySelector('.slotSym');
        if (!sym || Number(sym.getAttribute('data-sym')) !== slotShown[i]){
          var s = SLOT_SYMBOLS[slotShown[i]];
          if (!sym){
            sym = document.createElement('span');
            reel.appendChild(sym);
          }
          sym.className = 'slotSym' + (s.cls ? ' ' + s.cls : '');
          sym.setAttribute('data-sym', slotShown[i]);
          sym.style.setProperty('--sc', s.color);
          sym.innerHTML = slotSymInner(s);
        }
      }
    }
    wrap.setAttribute('aria-label', '拉霸轉輪：' + slotShown.map(function(symIdx){
      return SLOT_SYMBOLS[symIdx].name;
    }).join('、'));
  }
  /* Paytable chips carry the same icons as the reels, rendered from
     SLOT_SYMBOLS so the table can never drift from the payouts. */
  function slotPayIcon(symIdx){
    var s = SLOT_SYMBOLS[symIdx];
    if (symIdx === 0) return '<span class="payIco paySeven">7</span>';
    if (symIdx === 1) return '<span class="payIco payBar">BAR</span>';
    return '<span class="payIco" style="--sc:' + s.color + '">' +
      '<svg viewBox="0 0 64 64" aria-hidden="true" focusable="false">' +
      s.art + '</svg></span>';
  }
  var slotPayPainted = false;
  function slotPaintPay(){
    var wrap = $('slotPay'); if (!wrap || slotPayPainted) return;
    slotPayPainted = true;
    var html = '<span class="slotPay777">' + slotPayIcon(0) +
        '77 大獎 <b>×420</b></span>' +
      '<span class="slotPayBar">' + slotPayIcon(1) +
        'BAR三同 二獎 <b>×120</b></span>';
    for (var i=2;i<SLOT_SYMBOLS.length;i++)
      html += '<span>' + slotPayIcon(i) + SLOT_SYMBOLS[i].name +
        '三同 <b>×' + SLOT_SYMBOLS[i].mult + '</b></span>';
    html += '<span class="slotPay77">' + slotPayIcon(0) +
        '7兩同 <b>×20</b></span>' +
      '<span class="slotPayBar">' + slotPayIcon(1) +
        'BAR兩同 <b>×10</b></span>' +
      '<span>一般兩同 <b>×3</b></span>' +
      '<span>' + slotPayIcon(0) + '單7 <b>×2</b></span>';
    wrap.innerHTML = html;
  }
  function slotBuzz(pattern){
    try { if (navigator.vibrate) navigator.vibrate(pattern); } catch (e) {}
  }
  /* Stop feel: flash burst inside the locked reel + cabinet thunk.
     7 / BAR land hotter (gold-pink, longer). */
  function slotFlashReel(i, hot){
    var wrap = $('slotReels'); if (!wrap || !wrap.children[i]) return;
    var reel = wrap.children[i];
    var old = reel.querySelector('.slotFlash');
    if (old) old.remove();
    var flash = document.createElement('span');
    flash.className = 'slotFlash' + (hot ? ' hot' : '');
    flash.setAttribute('aria-hidden', 'true');
    reel.appendChild(flash);
    setTimeout(function(){ flash.remove(); }, hot ? 600 : 450);
    var machine = $('slotMachine');
    if (machine){
      machine.classList.remove('thunk');
      void machine.offsetWidth; /* restart the thunk */
      machine.classList.add('thunk');
    }
  }
  function slotPaintBulbs(phase){
    var wrap = $('slotBulbs'); if (!wrap) return;
    var html = '';
    for (var i=0;i<14;i++){
      var on = phase != null && ((i + phase) % 2 === 0);
      html += '<i class="' + (on ? 'on' + (i % 2 ? ' pink' : '') : '') + '"></i>';
    }
    wrap.innerHTML = html;
  }
  function slotRemaining(){
    if (!slotRun) return 0;
    return slotRun.stopped.filter(function(v){ return !v; }).length;
  }
  function slotPaintStops(){
    var wrap = $('slotStops'); if (!wrap) return;
    var names = ['左格', '中格', '右格'];
    wrap.innerHTML = [0, 1, 2].map(function(i){
      var done = !!(slotRun && slotRun.stopped[i]);
      var ready = slotSpinning && !done;
      return '<button type="button" class="slotStopBtn' +
        (done ? ' done' : (ready ? ' ready' : '')) +
        '" data-slot-stop="' + i + '"' + (ready ? '' : ' disabled') +
        ' aria-label="' + (done ? names[i] + '已停' : '停' + names[i] + '轉輪') + '">' +
        (done ? '已停' : 'STOP') + '<small>' + names[i] + ' · ' + (i + 1) + '</small></button>';
    }).join('');
  }
  function slotPaintMode(){
    var manualBtn = $('slotModeManual'), autoBtn = $('slotModeAuto');
    if (!manualBtn || !autoBtn) return;
    manualBtn.classList.toggle('on', !slotAuto);
    autoBtn.classList.toggle('on', slotAuto);
    manualBtn.setAttribute('aria-pressed', String(!slotAuto));
    autoBtn.setAttribute('aria-pressed', String(slotAuto));
    var hint = $('slotModeHint');
    if (hint) hint.textContent = slotAuto
      ? '三格由左到右自己轉到停，想提早停一樣可以按。'
      : '三格都不會自己停，按三次、每格時機你決定。';
  }
  function updateSlotUI(){
    var betsWrap = $('slotBets'); if (!betsWrap) return;
    if (!$('slotReels').children.length){ slotPaintReels(null); slotPaintBulbs(null); }
    slotPaintPay();
    slotPaintMode();
    slotPaintStops();
    betsWrap.innerHTML = '<span class="slotBetsCap">押注</span>' +
      SLOT_BETS.map(function(amount){
        return '<button type="button" class="slotBetBtn' +
          (amount === slotBet ? ' on' : '') + '" data-slot-bet="' + amount +
          '"' + (slotSpinning ? ' disabled' : '') +
          ' aria-pressed="' + (amount === slotBet) + '"><b>' + amount +
          '</b><small>P幣</small></button>';
      }).join('');
    var spinBtn = $('slotSpinBtn');
    var afford = meta.cheat || meta.parts >= slotBet;
    /* while spinning the main button stays live as a sequential STOP:
       each press stops the leftmost reel still turning */
    spinBtn.disabled = bmRolling || (!slotSpinning && !afford);
    spinBtn.textContent = slotSpinning
      ? 'STOP · 停下一格（剩 ' + slotRemaining() + ' 格）'
      : (!afford ? 'P幣不足' : 'SPIN · 押 ' + slotBet);
    var netEl = $('slotNet');
    netEl.textContent = (slotNet > 0 ? '+' : '') + slotNet;
    netEl.className = slotNet > 0 ? 'plus' : (slotNet < 0 ? 'minus' : '');
  }
  /* Manual / auto stop (v0.1.18 manual, v0.1.19 choice): SPIN starts
     all three reels. Manual — they keep turning until the player
     stops each one (tapping the reel, its STOP button, keys 1/2/3,
     or pressing the main button to stop the leftmost turning reel;
     three presses, timing and order all the player's). Auto — they
     lock left-to-right on their own, the last one hanging longer
     when the first two pair up; pressing early still stops a reel
     by hand. The mode switch works mid-spin either way. The result
     is drawn up front from the same outcome table in both modes,
     so the paytable never changes with the mode. */
  function slotClearAuto(run){
    if (!run || !run.autoTimers) return;
    run.autoTimers.forEach(function(t){ clearTimeout(t); });
    run.autoTimers = [];
  }
  function slotScheduleAuto(){
    if (!slotAuto || !slotSpinning || !slotRun) return;
    var run = slotRun;
    slotClearAuto(run);
    var remaining = [0,1,2].filter(function(i){ return !run.stopped[i]; });
    if (!remaining.length) return;
    var step = REDUCED ? 340 : 800;
    var delay = step;
    if (remaining.length === 1){
      var down = [0,1,2].filter(function(k){ return run.stopped[k]; });
      /* paired up: let the last reel hang before it falls */
      if (run.finalReels[down[0]] === run.finalReels[down[1]])
        delay = REDUCED ? 550 : 1600;
    }
    var idx = remaining[0];
    run.autoTimers.push(setTimeout(function(){ slotStopReel(idx); }, delay));
  }
  function slotSetMode(auto){
    slotAuto = !!auto;
    slotPaintMode();
    if (!slotSpinning || !slotRun) return;
    if (slotAuto){
      slotScheduleAuto();
      $('slotResult').innerHTML =
        '切換<span class="win">自動停</span>——剩下的格子自己轉到停，想提早停一樣可以按。';
    } else {
      slotClearAuto(slotRun);
      $('slotResult').innerHTML =
        '切換<span class="win">手動停</span>——剩下的格子不會自己停，按下去才算。';
    }
  }
  function slotSpin(){
    if (slotSpinning){ slotStopNext(); return; }
    if (bmRolling) return;
    var bet = slotBet;
    if (!meta.cheat && meta.parts < bet){
      $('slotResult').innerHTML = '<span class="lose">P幣不足：押 ' + bet +
        '，你只有 ' + meta.parts + '。先打一局帶錢回來。</span>';
      return;
    }
    slotSpinning = true;
    meta.parts -= cheatFree(bet);
    saveMeta();
    var machine = $('slotMachine'), result = $('slotResult');
    machine.classList.remove('jackpot', 'suspense', 'thunk');
    result.innerHTML = slotAuto
      ? '轉起來了——<span class="win">自動停</span>，三格由左到右自己落下，想提早停就按。'
      : '轉起來了——<span class="win">三格都由你停</span>，想停哪格就按哪格。';
    var finalReels = slotDrawReels();
    slotRun = {
      bet: bet,
      finalReels: finalReels,
      outcome: slotEval(finalReels),
      stopped: [false, false, false],
      spinTimer: null,
      bulbTimer: null,
      autoTimers: []
    };
    var fast = REDUCED;
    var bulbPhase = 0;
    slotPaintBulbs(0);
    slotRun.bulbTimer = setInterval(function(){
      slotPaintBulbs(++bulbPhase);
    }, fast ? 90 : 140);
    slotRun.spinTimer = setInterval(function(){
      for (var i=0;i<3;i++)
        if (!slotRun.stopped[i])
          slotShown[i] = Math.floor(Math.random() * SLOT_SYMBOLS.length);
      slotPaintReels(slotRun.stopped.map(function(st){
        return st ? 'stopped' : 'spinning canStop';
      }));
    }, fast ? 70 : 65);
    if (!fast) sfx('dash', 0.8);
    slotBuzz(12);
    slotPaintReels(['spinning canStop', 'spinning canStop', 'spinning canStop']);
    renderBlackMarket('');
    slotScheduleAuto();
  }
  function slotStopNext(){
    if (!slotRun) return;
    for (var i=0;i<3;i++)
      if (!slotRun.stopped[i]){ slotStopReel(i); return; }
  }
  function slotStopReel(i){
    if (!slotSpinning || !slotRun || slotRun.stopped[i]) return;
    var run = slotRun;
    slotClearAuto(run); /* rescheduled below if auto is still on */
    var order = run.stopped.filter(function(st){ return st; }).length;
    run.stopped[i] = true;
    slotShown[i] = run.finalReels[i];
    slotPaintReels(run.stopped.map(function(st){
      return st ? 'stopped' : 'spinning canStop';
    }));
    /* stop feel: clunk pitch climbs with each lock, flash burst,
       cabinet thunk, buzz — 7 / BAR land hotter than the rest */
    var sym = run.finalReels[i], hot = sym <= 1;
    sfx('slotStop', 0.88 + order * 0.17);
    if (hot) setTimeout(function(){ sfx('gem', 1.25 + order * 0.1); }, 80);
    slotFlashReel(i, hot);
    slotBuzz(hot ? [26, 34, 26] : 18);
    var left = slotRemaining();
    var machine = $('slotMachine'), result = $('slotResult');
    if (left === 0){ slotSettle(); return; }
    if (left === 1){
      /* two reels down: a matching pair stretches the last decision */
      var down = [0,1,2].filter(function(k){ return run.stopped[k]; });
      if (run.finalReels[down[0]] === run.finalReels[down[1]]){
        machine.classList.add('suspense');
        var pairName = SLOT_SYMBOLS[run.finalReels[down[0]]].name;
        result.innerHTML = '<span class="win">兩個' +
          (pairName === '7' || pairName === 'BAR' ? ' ' : '') + pairName +
          '——最後一格，' + (slotAuto ? '吊著你……' : '在你手上……') + '</span>';
        sfx('slotTease', run.finalReels[down[0]] === 0 ? 1.2 : 1);
        slotBuzz([34, 46, 34, 46, 60]);
      } else {
        result.innerHTML = slotAuto
          ? '停了兩格——<span class="win">最後一格自己落下</span>。'
          : '停了兩格——<span class="win">最後一格由你決定</span>。';
      }
    } else {
      result.innerHTML = slotAuto
        ? '停了一格，還剩兩格——<span class="win">自己轉到停</span>，想提早停就按。'
        : '停了一格，還剩兩格——<span class="win">下一格你決定</span>。';
    }
    updateSlotUI();
    slotScheduleAuto();
  }
  function slotSettle(){
    var run = slotRun;
    if (!run) return;
    var bet = run.bet, finalReels = run.finalReels, outcome = run.outcome;
    clearInterval(run.spinTimer);
    clearInterval(run.bulbTimer);
    slotClearAuto(run);
    var machine = $('slotMachine'), result = $('slotResult');
    machine.classList.remove('suspense');
    slotShown = finalReels.slice();
    var payout = bet * outcome.mult;
    if (payout > 0) meta.parts += payout;
    slotNet += payout - bet;
    slotSpinning = false;
    slotRun = null;
    saveMeta();
    var classes = [0,1,2].map(function(i){
      return outcome.win.indexOf(i) >= 0 ? 'win stopped' : (outcome.mult > 0 ? 'dim stopped' : 'stopped');
    });
    slotPaintReels(classes);
    outcome.win.forEach(function(i){
      slotFlashReel(i, outcome.mult >= 50);
    });
    slotBuzz(outcome.kind === 'jackpot' ? [60, 50, 60, 50, 140]
      : outcome.mult >= 25 ? [40, 40, 80]
      : outcome.mult > 1 ? 45
      : outcome.mult === 1 ? 20 : 12);
    if (outcome.kind === 'jackpot'){
      machine.classList.add('jackpot');
      slotPaintBulbs(0);
      result.innerHTML = '<span class="win">777！！！大獎四百二十倍——P幣 +' + payout +
        '！</span>妮彩都站起來了：「……你這隻手，今晚歸我研究。」';
      sfx('evo'); setTimeout(function(){ sfx('levelup'); }, 220);
    } else if (outcome.kind === 'bar3'){
      slotPaintBulbs(1);
      result.innerHTML = '<span class="win">BAR BAR BAR！二獎一百二十倍，P幣 +' + payout +
        '。</span>妮彩挑眉：「……二獎都被你拉走了。」';
      sfx('evo');
    } else if (outcome.kind === 'triple'){
      slotPaintBulbs(1);
      var tripleName = SLOT_SYMBOLS[finalReels[0]].name;
      result.innerHTML = '<span class="win">' + tripleName + '三同！×' +
        outcome.mult + '，P幣 +' + payout + '。</span>' +
        (finalReels[0] === 2 ? '妮彩眨眼：「獨角獸都低頭了。」'
          : finalReels[0] === 3 ? '妮彩笑了：「銜尾蛇咬住自己——輪迴也會中獎。」'
          : '妮彩挑眉：「運氣不錯。」');
      sfx('evo');
    } else if (outcome.kind === 'sevenPair'){
      result.innerHTML = '<span class="win">77兩同，二十倍——P幣 +' + payout +
        '。</span>妮彩推回籌碼：「拿去。」';
      sfx('gem', 1.2);
    } else if (outcome.kind === 'barPair'){
      result.innerHTML = '<span class="win">BAR兩同，十倍——P幣 +' + payout +
        '。</span>妮彩推回籌碼：「拿去。」';
      sfx('gem', 1.1);
    } else if (outcome.kind === 'single7'){
      result.innerHTML = '<span class="win">單7，兩倍——P幣 +' + payout +
        '。</span>妮彩敲了敲機台：「一個 7 也算贏。」';
      sfx('gem', 0.9);
    } else if (outcome.kind === 'pair'){
      result.innerHTML = '<span class="win">' + outcome.label +
        '，三倍——P幣 +' + payout + '。</span>妮彩敲了敲機台：「小獎也是獎。」';
      sfx('gem', 1.0);
    } else {
      slotPaintBulbs(null);
      result.innerHTML = '<span class="lose">沒中，押注歸黑市（P幣 -' + bet +
        '）。</span>妮彩笑了：「再拉一次？」';
      sfx('hurt', 0.7);
    }
    renderBlackMarket('');
    deferAfterPaint(updateStreetUI);
  }
  /* Leaving mid-spin (close/reload) voids the spin and refunds the
     stake — with manual stops the reels may wait forever, and an
     unfinished spin must never eat the bet. */
  function slotVoidRefund(){
    if (!slotSpinning || !slotRun) return;
    clearInterval(slotRun.spinTimer);
    clearInterval(slotRun.bulbTimer);
    slotClearAuto(slotRun);
    meta.parts += cheatFree(slotRun.bet);
    slotSpinning = false;
    slotRun = null;
    saveMeta();
  }
  window.addEventListener('pagehide', slotVoidRefund);

  function defaultMeta(){
    var w = makeGear('weapon','common','街頭武士刀');
    var a = makeGear('armor','common','防彈夾克');
    return { streetLevel:1, streetXp:0, parts:20, bestTime:0, runs:0, inventory:[w,a],
      equipped:{ weapon:w.id, arms:null, nervous:null, armor:a.id, os:null },
      guild:defaultGuildState(),
      stage:{ unlocked:1, stars:{}, selected:'sanchong' },
      core:{ shards:0, nodes:{} } };
  }
  var meta = defaultMeta(), bestTime = 0;
  /* 金手指 P幣無限: whenever cheat is on, P幣 is pinned to an
     effectively unspendable amount (re-pinned on every saveMeta, so
     spending never dents it) and displayed as ∞ — including legacy
     cheat saves from before snapshots existed, which have cheat on
     but no cheatSnapshot. For those, the balance found at first pin
     is kept in meta.cheatPartsBackup so cancelling cheat restores
     it instead of leaking the pinned amount into the normal save.
     With a snapshot, cancelling restores the snapshot as before. */
  var CHEAT_PARTS = 999999999;
  function pinCheatParts(){
    if (!meta.cheat) return;
    if (!meta.cheatSnapshot &&
        !(typeof meta.cheatPartsBackup === 'number' &&
          isFinite(meta.cheatPartsBackup)))
      meta.cheatPartsBackup = Math.max(0, Math.floor(meta.parts) || 0);
    meta.parts = CHEAT_PARTS;
  }
  function partsLabel(){
    return meta.cheat ? '∞' : meta.parts;
  }
  /* 金手指所有花費0: every cost function routes through here, so
     prices display as 0 and nothing is deducted while cheat is on
     (black-market buy/refresh, gear upgrade, core upgrade in P幣 +
     shards, guild gift, guild-shop tokens). Refund math built on
     the same cost functions (core 點數返回, dismantle upgrade
     payback) also reads 0 while cheat is on, so free upgrades
     cannot be cashed back out. */
  function cheatFree(amount){
    return (typeof meta !== 'undefined' && meta && meta.cheat) ? 0 : amount;
  }
  try {
    var saved = window.localStorage.getItem(META_KEY);
    if (saved) {
      var parsed = JSON.parse(saved);
      if (parsed && Array.isArray(parsed.inventory) && parsed.equipped) {
        /* merge over defaults so older saves gain new fields, then sanitise */
        meta = Object.assign(defaultMeta(), parsed);
        meta.streetLevel = Math.max(1, Math.floor(meta.streetLevel) || 1);
        meta.streetXp = Math.max(0, Number(meta.streetXp) || 0);
        meta.parts = Math.max(0, Math.floor(meta.parts) || 0);
        meta.runs = Math.max(0, Math.floor(meta.runs) || 0);
        meta.inventory = meta.inventory.filter(function(g){
          return g && g.id && g.slot && RARITIES[g.rarity] && g.stats;
        });
        SLOTS.forEach(function(slot){
          if (!gearById(meta.equipped[slot.id])) meta.equipped[slot.id] = null;
        });
      }
    }
  } catch(e) {}
  ensureGuild(); /* older saves gain the guild system without losing progress */
  ensureStageCore(); /* older saves gain stages + core tree, progress kept */
  pinCheatParts(); /* cheat left on last session: P幣 back to ∞ */
  if (meta.cheat) saveMeta(); /* persist pin + legacy balance backup */
  /* restore last class + audio prefs (stable across sessions) */
  if (meta.selectedClass && CLASSES[meta.selectedClass]) selectedClass = meta.selectedClass;
  if (meta.audio) {
    if (typeof meta.audio.on === 'boolean') audio.on = meta.audio.on;
    if (typeof meta.audio.musicOn === 'boolean') audio.musicOn = meta.audio.musicOn;
    if (typeof meta.audio.musicVol === 'number') audio.musicVol = clamp(meta.audio.musicVol, 0, 1);
    if (typeof meta.audio.sfxVol === 'number') audio.sfxVol = clamp(meta.audio.sfxVol, 0, 1);
  }
  if (meta.bestTime) bestTime = meta.bestTime;
  restoreSettings(); /* game speed + quality preference, progress untouched */
  function saveMeta(){
    pinCheatParts();
    meta.bestTime = Math.max(meta.bestTime||0, bestTime||0);
    try { window.localStorage.setItem(META_KEY, JSON.stringify(meta)); } catch(e) {}
  }
  function gearById(id){ for (var i=0;i<meta.inventory.length;i++) if (meta.inventory[i].id===id) return meta.inventory[i]; return null; }
  /* upgrade growth: +18% per level, milestone jumps at Lv.5 (+10%)
     and Lv.10 (+25%) so pushing a piece to the cap is a real goal.
     Half-point steps keep every single upgrade visible on screen. */
  function upgradeFactor(lv){
    return (1 + (lv-1)*0.18) * (lv >= 10 ? 1.25 : (lv >= 5 ? 1.1 : 1));
  }
  function fmtNum(v){
    var r = Math.round(v*10)/10;
    return (r % 1 === 0) ? String(r) : r.toFixed(1);
  }
  function effectiveStats(g){
    var out = {}, f = upgradeFactor(g.level);
    Object.keys(g.stats).forEach(function(k){
      out[k] = Math.round(g.stats[k]*f*2)/2;
    });
    return out;
  }
  function gearBonuses(){
    var b = { atk:0, crit:0, speed:0, psychRes:0, hp:0, armor:0, xp:0 };
    SLOTS.forEach(function(slot){
      var g = gearById(meta.equipped[slot.id]); if (!g) return;
      var st = effectiveStats(g);
      Object.keys(st).forEach(function(k){ b[k] += st[k]; });
    });
    var wornW2 = gearById(meta.equipped.weapon);
    if (isClassWeapon(wornW2)){
      b.atk += 8; /* class-exclusive weapon category */
      if (gearStyle(wornW2).id === chosenStyle().id) b.atk += 6; /* same style */
    }
    /* soft caps: farmed gear stays strong without breaking the game */
    b.crit = Math.min(b.crit, 35); b.armor = Math.min(b.armor, 30);
    b.speed = Math.min(b.speed, 30); b.xp = Math.min(b.xp, 60);
    b.psychRes = Math.min(b.psychRes, 60); b.hp = Math.min(b.hp, 180);
    return b;
  }
  function statsText(g){
    var st = effectiveStats(g);
    return Object.keys(st).map(function(k){ return STAT_LABEL[k] + ' +' + fmtNum(st[k]) + (k==='hp'?'':'%'); }).join(' · ');
  }
  /* ---------- equipment clarity: score, comparison, loadout overview ---------- */
  function statUnit(k){ return k === 'hp' ? '' : '%'; }
  function fmtStat(k, v){ return (v > 0 ? '+' : '') + v + statUnit(k); }
  var scoreMemo = {};
  function gearScore(g){
    if (!g) return 0;
    var memoKey = g.id + '|' + g.level + '|' + selectedClass;
    if (scoreMemo[memoKey] != null) return scoreMemo[memoKey];
    var st = effectiveStats(g), s = 0;
    Object.keys(st).forEach(function(k){ s += st[k] * (STAT_WEIGHT[k] || 1); });
    if (isClassWeapon(g)){
      s += 20; /* exclusive-type bonus counts toward score */
      if (gearStyle(g).id === chosenStyle().id) s += 12;
    }
    var atScore = armTypeOf(g);
    if (atScore && atScore.rec === selectedClass) s += 10; /* recommended arm */
    return scoreMemo[memoKey] = Math.round(s);
  }
  function totalGearScore(){
    var s = 0;
    SLOTS.forEach(function(slot){ s += gearScore(gearById(meta.equipped[slot.id])); });
    return s;
  }
  /* 金手指模式 (origami unicorn easter egg, replaces the old one-click
     god-gear test mode): tap the unicorn under the title 10 times to
     toggle. 5 taps = dense trainer success blips, 10 = full jingle.
     ON: snapshot the whole pre-cheat save first (meta.cheatSnapshot),
     then grant one legendary Lv.10 set per class into the bag (current
     class equipped), every core node maxed, street level 16, and every
     stage + difficulty unlocked (virtual via meta.cheat, no fake stars
     or stage.unlocked written), and P幣無限 (pinned, shown as ∞; see
     pinCheatParts). OFF (10 taps again): restore the
     snapshot exactly, so the player's own progress is never overwritten
     by cheat progress; anything earned while cheat was on is discarded
     with it. Audio/settings preferences are kept across the restore. */
  var CHEAT_SETS = {
    samurai:   { arm:'mantis',  armName:'螳螂刀義臂',   nervousName:'加速神經束',
      armorName:'奈米護甲衣', osName:'幽靈協議系統',
      arms:{ atk:18, crit:9 },  nervous:{ speed:9,  psychRes:24 },
      armor:{ hp:48, armor:9 }, os:{ xp:30, atk:12 } },
    netrunner: { arm:'wire',    armName:'粒子鎌線義臂', nervousName:'黑牆神經束',
      armorName:'幽靈護甲衣', osName:'深網協議系統',
      arms:{ atk:15, crit:12 }, nervous:{ speed:12, psychRes:18 },
      armor:{ hp:40, armor:7 }, os:{ xp:40, atk:10 } },
    merc:      { arm:'gorilla', armName:'金剛手臂',     nervousName:'堡壘神經束',
      armorName:'重裝奈米護甲', osName:'堡壘協議系統',
      arms:{ atk:21, crit:6 },  nervous:{ speed:6,  psychRes:24 },
      armor:{ hp:64, armor:12 }, os:{ xp:24, atk:12 } }
  };
  function cheatGearSet(clsId){
    var cfg = CHEAT_SETS[clsId] || CHEAT_SETS.samurai;
    var style = chosenStyle(clsId);
    function cg(slot, name, stats, extra){
      var g = { id:'cheat-' + clsId + '-' + slot, slot:slot,
        rarity:'legendary', level:10, name:name, lock:true,
        stats:Object.assign({}, stats) };
      if (extra) Object.keys(extra).forEach(function(k){ g[k] = extra[k]; });
      return g;
    }
    return [
      cg('weapon', '金手指·' + style.name + '·傳說', { atk:24 },
        { wtype:CLASSES[clsId].wtype, wstyle:style.id }),
      cg('arms', '金手指·' + cfg.armName + '·傳說', cfg.arms, { armType:cfg.arm }),
      cg('nervous', '金手指·' + cfg.nervousName + '·傳說', cfg.nervous),
      cg('armor', '金手指·' + cfg.armorName + '·傳說', cfg.armor),
      cg('os', '金手指·' + cfg.osName + '·傳說', cfg.os)
    ];
  }
  function syncUnicornBtn(){
    var btn = $('unicornBtn'); if (!btn) return;
    btn.classList.toggle('on', !!meta.cheat);
    btn.classList.remove('half');
    btn.setAttribute('aria-pressed', meta.cheat ? 'true' : 'false');
    btn.title = meta.cheat ? '摺紙獨角獸（金手指開啟中）' : '摺紙獨角獸';
  }
  function activateCheat(){
    if (meta.cheat) return;
    /* snapshot BEFORE any grant: this is the progress OFF restores */
    var snap = JSON.parse(JSON.stringify(meta));
    delete snap.cheat; delete snap.cheatSnapshot; delete snap.cheatPartsBackup;
    snap.selectedClass = selectedClass;
    snap.bestTime = Math.max(snap.bestTime || 0, bestTime || 0);
    if (snap.stage) snap.stage.selected = selectedStage;
    meta.cheatSnapshot = snap;
    /* replace any previous cheat/test pieces instead of duplicating */
    meta.inventory = meta.inventory.filter(function(g){
      return g.id.indexOf('cheat-') !== 0 && g.id.indexOf('test-') !== 0;
    });
    ['samurai','netrunner','merc'].forEach(function(clsId){
      cheatGearSet(clsId).forEach(function(g){
        meta.inventory.push(g);
        if (clsId === selectedClass) meta.equipped[g.slot] = g.id;
      });
    });
    ensureStageCore();
    CORE_NODES.forEach(function(n){ meta.core.nodes[n.id] = n.max; });
    if (meta.streetLevel < 16){ meta.streetLevel = 16; meta.streetXp = 0; }
    meta.cheatPartsBackup = snap.parts; /* second restore path for P幣 */
    meta.parts = CHEAT_PARTS; /* P幣無限 while cheat is on */
    meta.cheat = true;
    invSelectedId = null; bulkArm = null;
    saveMeta();
    syncClassSelection();
    updateStreetUI();
    syncUnicornBtn();
    showToast('金手指模式開啟 — 三職業傳說滿裝已入背包（當前職業已裝備，總評分 ' +
      totalGearScore() + '），核心強化全滿，街頭 Lv.' + meta.streetLevel +
      '，關卡與難度全解鎖，P幣無限、所有花費0。再點獨角獸十下取消，並還原開啟前的進度（P幣與金手指期間的進度不保留）');
  }
  function deactivateCheat(){
    if (!meta.cheat) return;
    var snap = meta.cheatSnapshot;
    var keepAudio = meta.audio, keepSettings = meta.settings;
    if (snap && Array.isArray(snap.inventory) && snap.equipped){
      meta = JSON.parse(JSON.stringify(snap));
      delete meta.cheat; delete meta.cheatSnapshot; delete meta.cheatPartsBackup;
      if (keepAudio) meta.audio = keepAudio;
      if (keepSettings) meta.settings = keepSettings;
      ensureGuild();
      ensureStageCore();
      ensureProfile();
      bestTime = meta.bestTime || 0;
      if (meta.selectedClass && CLASSES[meta.selectedClass])
        selectedClass = meta.selectedClass;
      invSelectedId = null; bulkArm = null;
      saveMeta();
      syncClassSelection();
      updateStreetUI();
      syncUnicornBtn();
      showToast('金手指模式取消 — 已還原開啟前的進度（裝備、P幣、核心、街頭等級、關卡解鎖回到原樣）');
      return;
    }
    /* legacy v80 cheat saves have no snapshot: the original progress was
       already overwritten back then, so only strip the cheat gear and
       keep everything else rather than inventing a restore. P幣 is the
       exception: pinCheatParts backed up the pre-pin balance, so put
       that back instead of leaving the pinned ∞ amount behind. */
    meta.inventory = meta.inventory.filter(function(g){
      return g.id.indexOf('cheat-') !== 0 && g.id.indexOf('test-') !== 0;
    });
    SLOTS.forEach(function(slot){
      if (!gearById(meta.equipped[slot.id])) meta.equipped[slot.id] = null;
    });
    if (typeof meta.cheatPartsBackup === 'number' &&
        isFinite(meta.cheatPartsBackup))
      meta.parts = Math.max(0, Math.floor(meta.cheatPartsBackup) || 0);
    delete meta.cheat; delete meta.cheatSnapshot; delete meta.cheatPartsBackup;
    ensureStageCore();
    invSelectedId = null; bulkArm = null;
    saveMeta();
    syncClassSelection();
    updateStreetUI();
    syncUnicornBtn();
    showToast('金手指模式取消 — 已移除金手指裝備（此存檔開啟金手指時尚無快照，核心與街頭等級保留現況）');
  }
  (function bindUnicorn(){
    var btn = $('unicornBtn'); if (!btn) return;
    syncUnicornBtn();
    var taps = 0, timer = null;
    btn.addEventListener('click', function(){
      ensureAudio();
      taps++;
      clearTimeout(timer);
      timer = setTimeout(function(){
        taps = 0; btn.classList.remove('half');
      }, 4000); /* taps must be consecutive-ish, like a cheat code */
      if (taps === 5){
        btn.classList.add('half');
        sfx('cheatHalf');
      } else if (taps >= 10){
        taps = 0; clearTimeout(timer);
        sfx('cheatFull');
        if (meta.cheat) deactivateCheat(); else activateCheat();
      }
    });
  })();

  /* ================= profile / mercenary rank / titles =================
     Endgame goal: collect top gear -> become 傳奇傭兵. Rank is driven by
     street level + legendary pieces owned + equipped gear score.
     Titles unlock from lifetime stats, one can be equipped for a small
     bonus; profile (name/avatar/title) + stats persist in meta and in
     the save code. Older saves gain defaults via ensureProfile(). */
  function escHtml(t){
    return String(t == null ? '' : t).replace(/[&<>"']/g, function(c){
      return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c];
    });
  }
  var RANKS = [
    { name:'初入臺北城', lv:1,  legend:0, score:0 },
    { name:'街頭新星', lv:4,  legend:0, score:0 },
    { name:'臺北城傭兵', lv:7,  legend:0, score:120 },
    { name:'菁英獵手', lv:10, legend:1, score:250 },
    { name:'黑牆行者', lv:13, legend:2, score:420 },
    { name:'傳奇傭兵', lv:16, legend:4, score:650 }
  ];
  function legendaryOwned(){
    return meta.inventory.filter(function(g){ return g.rarity === 'legendary'; }).length;
  }
  function rankMet(r){
    return meta.streetLevel >= r.lv && legendaryOwned() >= r.legend &&
      totalGearScore() >= r.score;
  }
  function currentRank(){
    var cur = RANKS[0];
    RANKS.forEach(function(r){ if (rankMet(r)) cur = r; });
    return cur;
  }
  function nextRank(){
    var cur = currentRank(), i = RANKS.indexOf(cur);
    return i < RANKS.length - 1 ? RANKS[i + 1] : null;
  }
  function rankProgressText(r){
    var parts = ['街頭 Lv.' + Math.min(meta.streetLevel, r.lv) + '/' + r.lv];
    if (r.legend) parts.push('傳說裝備 ' + Math.min(legendaryOwned(), r.legend) + '/' + r.legend + ' 件');
    if (r.score) parts.push('裝備總評分 ' + Math.min(totalGearScore(), r.score) + '/' + r.score);
    return parts.join(' · ');
  }
  var AVATARS = [
    { id:'samurai',   name:'街頭武士' },
    { id:'netrunner', name:'網路行者' },
    { id:'merc',      name:'重裝傭兵' },
    { id:'punk',      name:'街頭混混' },
    { id:'sakura',    name:'夜櫻刀手' },
    { id:'eye',       name:'深網駭客' },
    { id:'claw',      name:'鋼獸重裝' },
    { id:'gangSakura', name:'夜櫻會' },
    { id:'gangEye',   name:'深網教團' },
    { id:'gangClaw',  name:'鋼獸幫' },
    { id:'heart',     name:'暴走紅眼', title:'berserker' },
    { id:'boss',      name:'碎骨型',   title:'gangbane' },
    { id:'nicai',     name:'妮彩',     cond:'持有 P幣 1,000',
      prog:function(){ return [meta.parts || 0, 1000]; } },
    { id:'maxtac',    name:'鎮靜組',   cond:'賽博精神病暴走 5 次',
      prog:function(){ return [meta.stats.berserk, 5]; } }
  ];
  var TITLES = [
    { id:'rookie',    name:'初入臺北城', bonus:{ hp:10 }, bonusText:'生命上限 +10',
      cond:'出戰 1 局', prog:function(){ return [meta.runs || 0, 1]; } },
    { id:'rising',    name:'街頭新星', bonus:{ atk:2 }, bonusText:'傷害 +2%',
      cond:'累積擊殺 1,000 名', prog:function(){ return [meta.stats.kills, 1000]; } },
    { id:'gangbane',  name:'幫派剋星', bonus:{ crit:2 }, bonusText:'暴擊率 +2%',
      cond:'累積擊敗菁英與 Boss 30 名', prog:function(){ return [meta.stats.eliteKills, 30]; } },
    { id:'blackwall', name:'黑牆行者', bonus:{ xp:5 }, bonusText:'經驗值 +5%',
      cond:'通關「黑牆邊界」', prog:function(){
        return [(meta.stage && meta.stage.stars && meta.stage.stars.blackwall) ? 1 : 0, 1]; } },
    { id:'berserker', name:'暴走者', bonus:{ psychRes:8 }, bonusText:'暴走充能 +8%（精神病值累積加快）',
      cond:'賽博精神病暴走 20 次', prog:function(){ return [meta.stats.berserk, 20]; } },
    { id:'slowmaster', name:'神經緩時大師', bonus:{ speed:3 }, bonusText:'移速 +3%',
      cond:'開啟神經緩時 30 次', prog:function(){ return [meta.stats.sande, 30]; } },
    { id:'rich',      name:'P幣富豪', bonus:{ xp:5 }, bonusText:'經驗值 +5%',
      cond:'持有 P幣 2,000', prog:function(){ return [meta.parts, 2000]; } },
    { id:'collector', name:'傳說收藏家', bonus:{ atk:3 }, bonusText:'傷害 +3%',
      cond:'累積獲得傳說裝備 5 件', prog:function(){ return [meta.stats.legendaryGot, 5]; } },
    { id:'legend',    name:'傳奇傭兵', bonus:{ atk:5, crit:3, hp:30 },
      bonusText:'傷害 +5% · 暴擊率 +3% · 生命上限 +30',
      cond:'達成最高階級「傳奇傭兵」（街頭 Lv.16 · 傳說裝備 4 件 · 總評分 650）',
      prog:function(){
        var r = RANKS[RANKS.length - 1];
        var got = (meta.streetLevel >= r.lv ? 1 : 0) +
          (legendaryOwned() >= r.legend ? 1 : 0) + (totalGearScore() >= r.score ? 1 : 0);
        return [got, 3];
      } }
  ];
  /* avatar frame / background: cosmetic layers over any 大頭貼,
     unlocked by lifetime achievements (same stats the titles read).
     Defaults are always available; locked picks fall back cleanly. */
  var AVATAR_FRAMES = [
    { id:'neon',     name:'霓虹框' },
    { id:'chrome',   name:'鍍鉻框',   cond:'出戰 5 局', prog:function(){ return [meta.runs || 0, 5]; } },
    { id:'sakura',   name:'夜櫻框',   cond:'累積擊殺 500 名', prog:function(){ return [meta.stats.kills, 500]; } },
    { id:'circuit',  name:'電路框',   cond:'開啟神經緩時 15 次', prog:function(){ return [meta.stats.sande, 15]; } },
    { id:'berserk',  name:'暴走框',   cond:'賽博精神病暴走 10 次', prog:function(){ return [meta.stats.berserk, 10]; } },
    { id:'gold',     name:'傳說金框', cond:'累積獲得傳說裝備 3 件', prog:function(){ return [meta.stats.legendaryGot, 3]; } },
    { id:'blackwall',name:'黑牆框',   cond:'通關「黑牆邊界」', prog:function(){
        return [(meta.stage && meta.stage.stars && meta.stage.stars.blackwall) ? 1 : 0, 1]; } },
    { id:'street',   name:'街頭框',   cond:'出戰 10 局', prog:function(){ return [meta.runs || 0, 10]; } },
    { id:'punk',     name:'龐克框',   cond:'累積擊殺 2,000 名', prog:function(){ return [meta.stats.kills, 2000]; } },
    { id:'hunter',   name:'獵手框',   cond:'累積擊敗菁英與 Boss 30 名', prog:function(){ return [meta.stats.eliteKills, 30]; } },
    { id:'slow',     name:'緩時框',   cond:'開啟神經緩時 30 次', prog:function(){ return [meta.stats.sande, 30]; } },
    { id:'rich',     name:'富豪框',   cond:'持有 P幣 2,000', prog:function(){ return [meta.parts || 0, 2000]; } },
    { id:'collector',name:'收藏框',   cond:'累積獲得傳說裝備 5 件', prog:function(){ return [meta.stats.legendaryGot, 5]; } },
    { id:'legend',   name:'傳奇框',   cond:'達成最高階級「傳奇傭兵」', prog:function(){
        var r = RANKS[RANKS.length - 1];
        var got = (meta.streetLevel >= r.lv ? 1 : 0) +
          (legendaryOwned() >= r.legend ? 1 : 0) + (totalGearScore() >= r.score ? 1 : 0);
        return [got, 3]; } }
  ];
  var AVATAR_BGS = [
    { id:'void',     name:'暗夜底' },
    { id:'skyline',  name:'霓虹天際', cond:'出戰 1 局', prog:function(){ return [meta.runs || 0, 1]; } },
    { id:'rain',     name:'雨夜街道', cond:'街頭等級 Lv.5', prog:function(){ return [meta.streetLevel || 1, 5]; } },
    { id:'sakura',   name:'櫻花夜',   cond:'累積擊敗菁英與 Boss 15 名', prog:function(){ return [meta.stats.eliteKills, 15]; } },
    { id:'deepnet',  name:'深網格',   cond:'通關任意關卡 1 次', prog:function(){ return [meta.stats.clears, 1]; } },
    { id:'blackwall',name:'黑牆裂',   cond:'賽博精神病暴走 20 次', prog:function(){ return [meta.stats.berserk, 20]; } },
    { id:'legend',   name:'傳奇金光', cond:'持有傳說裝備 4 件', prog:function(){ return [legendaryOwned(), 4]; } },
    { id:'dawn',     name:'黎明街道', cond:'街頭等級 Lv.10', prog:function(){ return [meta.streetLevel || 1, 10]; } }
  ];
  /* ===== achievements: one readable list over every unlock the
     profile already tracks (titles / avatars / frames / backgrounds
     share conditions, so each milestone appears once with all of
     its rewards). Progress reads the same lifetime stats. ===== */
  function achievementList(){
    var st = meta.stats || {};
    var blackwallClear = (meta.stage && meta.stage.stars &&
      meta.stage.stars.blackwall) ? 1 : 0;
    var legendRank = RANKS[RANKS.length - 1];
    var legendGot = (meta.streetLevel >= legendRank.lv ? 1 : 0) +
      (legendaryOwned() >= legendRank.legend ? 1 : 0) +
      (totalGearScore() >= legendRank.score ? 1 : 0);
    return [
      { name:'初次出戰', cond:'出戰 1 局', reward:'稱號「初入臺北城」· 背景「霓虹天際」',
        prog:[meta.runs || 0, 1] },
      { name:'街頭常客', cond:'出戰 5 局', reward:'邊框「鍍鉻框」',
        prog:[meta.runs || 0, 5] },
      { name:'老練傭兵', cond:'出戰 10 局', reward:'邊框「街頭框」',
        prog:[meta.runs || 0, 10] },
      { name:'五百人斬', cond:'累積擊殺 500 名', reward:'邊框「夜櫻框」',
        prog:[st.kills || 0, 500] },
      { name:'千人斬', cond:'累積擊殺 1,000 名', reward:'稱號「街頭新星」',
        prog:[st.kills || 0, 1000] },
      { name:'兩千人斬', cond:'累積擊殺 2,000 名', reward:'邊框「龐克框」',
        prog:[st.kills || 0, 2000] },
      { name:'菁英獵手', cond:'累積擊敗菁英與 Boss 15 名', reward:'背景「櫻花夜」',
        prog:[st.eliteKills || 0, 15] },
      { name:'幫派剋星', cond:'累積擊敗菁英與 Boss 30 名',
        reward:'稱號「幫派剋星」· 頭貼「碎骨型」· 邊框「獵手框」',
        prog:[st.eliteKills || 0, 30] },
      { name:'第一次暴走', cond:'賽博精神病暴走 5 次', reward:'頭貼「鎮靜組」',
        prog:[st.berserk || 0, 5] },
      { name:'暴走成癮', cond:'賽博精神病暴走 10 次', reward:'邊框「暴走框」',
        prog:[st.berserk || 0, 10] },
      { name:'暴走者', cond:'賽博精神病暴走 20 次',
        reward:'稱號「暴走者」· 頭貼「暴走紅眼」· 背景「黑牆裂」',
        prog:[st.berserk || 0, 20] },
      { name:'緩時入門', cond:'開啟神經緩時 15 次', reward:'邊框「電路框」',
        prog:[st.sande || 0, 15] },
      { name:'神經緩時大師', cond:'開啟神經緩時 30 次',
        reward:'稱號「神經緩時大師」· 邊框「緩時框」',
        prog:[st.sande || 0, 30] },
      { name:'首次通關', cond:'通關任意關卡 1 次', reward:'背景「深網格」',
        prog:[st.clears || 0, 1] },
      { name:'黑牆行者', cond:'通關「黑牆邊界」',
        reward:'稱號「黑牆行者」· 邊框「黑牆框」',
        prog:[blackwallClear, 1] },
      { name:'傳說入手', cond:'累積獲得傳說裝備 3 件', reward:'邊框「傳說金框」',
        prog:[st.legendaryGot || 0, 3] },
      { name:'傳說收藏家', cond:'累積獲得傳說裝備 5 件',
        reward:'稱號「傳說收藏家」· 邊框「收藏框」',
        prog:[st.legendaryGot || 0, 5] },
      { name:'傳說滿身', cond:'持有傳說裝備 4 件', reward:'背景「傳奇金光」',
        prog:[legendaryOwned(), 4] },
      { name:'黑市熟客', cond:'持有 P幣 1,000', reward:'頭貼「妮彩」',
        prog:[meta.parts || 0, 1000] },
      { name:'P幣富豪', cond:'持有 P幣 2,000',
        reward:'稱號「P幣富豪」· 邊框「富豪框」',
        prog:[meta.parts || 0, 2000] },
      { name:'街頭有名', cond:'街頭等級 Lv.5', reward:'背景「雨夜街道」',
        prog:[meta.streetLevel || 1, 5] },
      { name:'街頭傳說', cond:'街頭等級 Lv.10', reward:'背景「黎明街道」',
        prog:[meta.streetLevel || 1, 10] },
      { name:'傳奇傭兵', cond:'達成最高階級「傳奇傭兵」（街頭 Lv.16 · 傳說裝備 4 件 · 總評分 650）',
        reward:'稱號「傳奇傭兵」· 邊框「傳奇框」',
        prog:[legendGot, 3] }
    ];
  }
  function frameById(id){
    for (var i = 0; i < AVATAR_FRAMES.length; i++) if (AVATAR_FRAMES[i].id === id) return AVATAR_FRAMES[i];
    return AVATAR_FRAMES[0];
  }
  function bgById(id){
    for (var i = 0; i < AVATAR_BGS.length; i++) if (AVATAR_BGS[i].id === id) return AVATAR_BGS[i];
    return AVATAR_BGS[0];
  }
  function cosmeticUnlocked(item){
    if (!item || !item.prog) return true;
    var pr = item.prog();
    return pr[0] >= pr[1];
  }
  function ensureProfile(){
    if (!meta.stats || typeof meta.stats !== 'object') meta.stats = {};
    ['kills','eliteKills','bossKills','clears','berserk','sande','legendaryGot'].forEach(function(k){
      meta.stats[k] = Math.max(0, Math.floor(meta.stats[k]) || 0);
    });
    if (!meta.profile || typeof meta.profile !== 'object') meta.profile = {};
    var pf = meta.profile;
    pf.name = String(pf.name || '無名傭兵').slice(0, 16) || '無名傭兵';
    if (!AVATARS.some(function(a){ return a.id === pf.avatar; })) pf.avatar = 'samurai';
    if (pf.title && !TITLES.some(function(t){ return t.id === pf.title; })) pf.title = null;
    /* a locked title/avatar (e.g. after import) falls back cleanly */
    if (pf.title && !titleUnlocked(titleById(pf.title))) pf.title = null;
    var av = AVATARS.filter(function(a){ return a.id === pf.avatar; })[0];
    if (av && ((av.title && !titleUnlocked(titleById(av.title))) ||
        (av.prog && !cosmeticUnlocked(av)))) pf.avatar = 'samurai';
    if (!cosmeticUnlocked(frameById(pf.frame))) pf.frame = 'neon';
    if (!cosmeticUnlocked(bgById(pf.bg))) pf.bg = 'void';
    pf.frame = frameById(pf.frame).id;
    pf.bg = bgById(pf.bg).id;
    return pf;
  }
  function titleById(id){
    for (var i = 0; i < TITLES.length; i++) if (TITLES[i].id === id) return TITLES[i];
    return null;
  }
  function titleUnlocked(t){
    if (!t) return false;
    var pr = t.prog();
    return pr[0] >= pr[1];
  }
  function equippedTitle(){
    ensureProfile();
    return meta.profile.title ? titleById(meta.profile.title) : null;
  }
  function titleBonuses(){
    var b = { atk:0, crit:0, speed:0, xp:0, psychRes:0, hp:0, shield:0, armor:0 };
    var t = equippedTitle();
    if (t) Object.keys(t.bonus).forEach(function(k){ b[k] = (b[k] || 0) + t.bonus[k]; });
    return b;
  }
  /* ===== player avatars: face crops of the current character art =====
     Three heroes cropped from the confirmed big art (punk side-part
     samurai / purple-blue long-hair netrunner / orange-red long-hair
     sunglasses merc), four enemy faces from the combat sprite sheets,
     three gang emblems, and two title unlocks. The old pixel-symbol
     avatars are retired; saved ids that no longer exist fall back to
     the samurai via ensureProfile(). */
  var AVATAR_FRAME = { samurai:0, netrunner:0, merc:0 }; /* SD sheet frame */
  var AVATAR_ENEMY = { /* id -> [sheetKey, head centre xFrac] */
    punk:['enemy-punk',0.5], sakura:['enemy-katana',0.5],
    eye:['enemy-hacker',0.5], claw:['enemy-heavy',0.5],
    boss:['boss-heavy',0.55], maxtac:['enemy-maxtac',0.5] };
  /* approved frontal big art (unified set 2026-12-12): class cards show
     it whole, avatars / 大頭貼 crop the head from the same pixels */
  var HOLO_PORTRAITS = {
    samurai:window.__A[13],
    netrunner:window.__A[14],
    merc:window.__A[15]
  };
  var NICAI_IMG = { img:null };
  (function(){
    var im = new Image();
    im.onload = function(){
      NICAI_IMG.img = im;
      deferAfterPaint(function(){
        document.querySelectorAll('canvas[data-pavatar="nicai"]').forEach(function(cv){
          paintPlayerAvatar(cv, 'nicai');
        });
      });
    };
    im.decoding = 'async'; loadAssetImg(im, window.__A[1]);
  })();
  /* 去背版大頭貼 (v0.1.13): same approved pixels with the black
     backdrop + HUD rings removed (watershed cutout, neon outline and
     glow kept), so the character stands on the chosen avatar
     background instead of an opaque black square. Class cards keep
     the original full portrait; only avatars use the cutouts. */
  var AVATAR_CUTOUTS = {
    samurai:window.__A[16],
    netrunner:window.__A[17],
    merc:window.__A[18],
    nicai:window.__A[19]
  };
  var cutoutImgs = {};
  Object.keys(AVATAR_CUTOUTS).forEach(function(k){
    var im = new Image();
    im.onload = function(){
      cutoutImgs[k] = im;
      deferAfterPaint(function(){
        document.querySelectorAll('canvas[data-pavatar]').forEach(function(cv){
          paintPlayerAvatar(cv, cv.getAttribute('data-pavatar'));
        });
      });
    };
    im.decoding = 'async'; loadAssetImg(im, AVATAR_CUTOUTS[k]);
  });
  var portraitImgs = {};
  Object.keys(HOLO_PORTRAITS).forEach(function(k){
    var im = new Image();
    im.onload = function(){
      portraitImgs[k] = im;
      deferAfterPaint(function(){
        portraitKey = ''; drawPortraits();
        document.querySelectorAll('canvas[data-pavatar]').forEach(function(cv){
          paintPlayerAvatar(cv, cv.getAttribute('data-pavatar'));
        });
      });
    };
    im.decoding = 'async'; loadAssetImg(im, HOLO_PORTRAITS[k]);
  });
  /* head crop per hero as [x, y, side] fractions of the square big art,
     measured on the current portraits so the face fills the avatar */
  var AVATAR_HEAD_CROP = {
    samurai:[0.208, 0.132, 0.583],
    netrunner:[0.194, 0.194, 0.611],
    merc:[0.146, 0.118, 0.708]
  };
  var AVATAR_ACCENT = { samurai:'#fcee0a', netrunner:'#00e5ee', merc:'#ff003c',
    punk:'#ff2e9e', sakura:'#ff7ac8', eye:'#00c8d8', claw:'#ff7a1a',
    gangSakura:'#ff7ac8', gangEye:'#00e5ee', gangClaw:'#ff7a1a',
    heart:'#ff1744', boss:'#ff1744', nicai:'#ff2e9e', maxtac:'#39ff6a' };
  function paintAvatarBg(c, W, accent, bgId){
    bgId = bgId || 'skyline';
    if (bgId === 'void'){
      c.fillStyle = '#05070a'; c.fillRect(0, 0, W, W);
      var vg = c.createRadialGradient(W/2, W*0.42, 0, W/2, W*0.42, W*0.62);
      vg.addColorStop(0, accent + '33'); vg.addColorStop(1, accent + '00');
      c.fillStyle = vg; c.fillRect(0, 0, W, W);
      return;
    }
    if (bgId === 'rain' || bgId === 'sakura' || bgId === 'deepnet' ||
        bgId === 'blackwall' || bgId === 'legend' || bgId === 'dawn'){
      var base = { rain:['#0d1b2e','#060b14'], sakura:['#2a0f26','#12061a'],
        deepnet:['#04222b','#020d14'], blackwall:['#160308','#050102'],
        legend:['#2e2205','#120d02'], dawn:['#3a1650','#160a24'] }[bgId];
      var bg2 = c.createLinearGradient(0, 0, 0, W);
      bg2.addColorStop(0, base[0]); bg2.addColorStop(1, base[1]);
      c.fillStyle = bg2; c.fillRect(0, 0, W, W);
      var i2, x2, y2;
      if (bgId === 'rain'){
        c.strokeStyle = 'rgba(155,234,255,.55)'; c.lineWidth = Math.max(1, W*0.008);
        for (i2 = 0; i2 < 42; i2++){
          x2 = ((i2 * 53) % 100) / 100 * W; y2 = ((i2 * 37) % 100) / 100 * W;
          c.beginPath(); c.moveTo(x2, y2); c.lineTo(x2 - W*0.03, y2 + W*0.09); c.stroke();
        }
        c.fillStyle = 'rgba(255,46,158,.35)'; c.fillRect(0, W*0.86, W, W*0.03);
        c.fillStyle = 'rgba(0,229,238,.35)'; c.fillRect(0, W*0.92, W, W*0.03);
      } else if (bgId === 'sakura'){
        for (i2 = 0; i2 < 26; i2++){
          x2 = ((i2 * 61) % 100) / 100 * W; y2 = ((i2 * 43) % 100) / 100 * W;
          c.save(); c.translate(x2, y2); c.rotate(i2 * 0.7);
          c.fillStyle = i2 % 3 ? 'rgba(255,122,200,.75)' : 'rgba(232,200,212,.9)';
          c.beginPath(); c.ellipse(0, 0, W*0.035, W*0.02, 0, 0, 6.2832); c.fill();
          c.restore();
        }
      } else if (bgId === 'deepnet'){
        c.strokeStyle = 'rgba(0,200,216,.4)'; c.lineWidth = Math.max(1, W*0.007);
        for (i2 = 0; i2 <= 6; i2++){
          c.beginPath(); c.moveTo(W*i2/6, 0); c.lineTo(W*i2/6, W); c.stroke();
          c.beginPath(); c.moveTo(0, W*i2/6); c.lineTo(W, W*i2/6); c.stroke();
        }
        for (i2 = 0; i2 < 14; i2++){
          x2 = ((i2 * 47) % 100) / 100 * W; y2 = ((i2 * 71) % 100) / 100 * W;
          c.fillStyle = i2 % 2 ? '#00e5ee' : '#fcee0a';
          c.fillRect(x2 - W*0.012, y2 - W*0.012, W*0.024, W*0.024);
        }
      } else if (bgId === 'blackwall'){
        var rg2 = c.createRadialGradient(W/2, W/2, 0, W/2, W/2, W*0.7);
        rg2.addColorStop(0, 'rgba(255,23,68,.34)'); rg2.addColorStop(1, 'rgba(255,23,68,0)');
        c.fillStyle = rg2; c.fillRect(0, 0, W, W);
        c.strokeStyle = '#ff1744'; c.lineWidth = Math.max(1.5, W*0.014);
        for (i2 = 0; i2 < 7; i2++){
          x2 = W * (0.12 + (i2 % 3) * 0.36); y2 = W * (i2 / 7);
          c.beginPath(); c.moveTo(x2, y2);
          c.lineTo(x2 + W*0.09, y2 + W*0.1); c.lineTo(x2 + W*0.02, y2 + W*0.19);
          c.lineTo(x2 + W*0.12, y2 + W*0.3); c.stroke();
        }
      } else if (bgId === 'dawn'){
        var dg = c.createRadialGradient(W/2, W*0.78, 0, W/2, W*0.78, W*0.62);
        dg.addColorStop(0, 'rgba(255,150,60,.95)');
        dg.addColorStop(0.35, 'rgba(255,80,120,.55)');
        dg.addColorStop(1, 'rgba(255,80,120,0)');
        c.fillStyle = dg; c.fillRect(0, 0, W, W);
        c.fillStyle = '#ffd9a0';
        c.beginPath(); c.arc(W/2, W*0.78, W*0.17, 0, 6.2832); c.fill();
        c.fillStyle = 'rgba(8,4,18,.92)';
        for (i2 = 0; i2 < 7; i2++){
          var bw2 = W * 0.16, bh2 = W * (0.16 + ((i2 * 37) % 20) / 100);
          c.fillRect(i2 * W * 0.145, W - bh2, bw2, bh2);
        }
        c.fillStyle = 'rgba(0,229,238,.8)';
        for (i2 = 0; i2 < 18; i2++)
          c.fillRect(((i2 * 53) % 100) / 100 * W, W * (0.82 + (i2 % 3) * 0.05),
            Math.max(2, W*0.02), Math.max(2, W*0.02));
      } else { /* legend */
        var lg = c.createRadialGradient(W/2, W*0.45, 0, W/2, W*0.45, W*0.72);
        lg.addColorStop(0, 'rgba(252,238,10,.5)'); lg.addColorStop(1, 'rgba(252,238,10,0)');
        c.fillStyle = lg; c.fillRect(0, 0, W, W);
        c.strokeStyle = 'rgba(252,238,10,.5)'; c.lineWidth = Math.max(1, W*0.01);
        for (i2 = 0; i2 < 12; i2++){
          var la = i2 / 12 * Math.PI * 2;
          c.beginPath();
          c.moveTo(W/2 + Math.cos(la)*W*0.3, W*0.45 + Math.sin(la)*W*0.3);
          c.lineTo(W/2 + Math.cos(la)*W*0.52, W*0.45 + Math.sin(la)*W*0.52);
          c.stroke();
        }
      }
      return;
    }
    var g = c.createLinearGradient(0,0,0,W);
    g.addColorStop(0,'#2a1160'); g.addColorStop(0.55,'#1b0f4e'); g.addColorStop(1,'#07031c');
    c.fillStyle = g; c.fillRect(0,0,W,W);
    /* neon skyline silhouettes */
    for (var i=0;i<6;i++){
      var bw = W*(0.13+((i*37)%10)/90), bh = W*(0.34+((i*53)%40)/100);
      var bx = (i*W*0.19)%W;
      c.fillStyle = i%2 ? 'rgba(13,27,77,.9)' : 'rgba(36,16,77,.9)';
      c.fillRect(bx, W-bh, bw, bh);
      c.fillStyle = i%3===0 ? '#ff2e9e' : (i%3===1 ? '#00e5ee' : '#8a5cff');
      c.fillRect(bx, W-bh, Math.max(2,W*0.02), bh);
      for (var wy=W-bh+W*0.06; wy<W-W*0.05; wy+=W*0.11)
        for (var wx=bx+W*0.04; wx<bx+bw-W*0.03; wx+=W*0.08)
          if (((wx+wy+i)|0)%3!==0){
            c.globalAlpha = 0.8;
            c.fillStyle = ((wx*wy)|0)%4===0 ? '#ff7ac8' : '#9beaff';
            c.fillRect(wx, wy, Math.max(2,W*0.03), Math.max(2,W*0.04));
            c.globalAlpha = 1;
          }
    }
    var glow = c.createRadialGradient(W/2,W*0.42,0,W/2,W*0.42,W*0.62);
    glow.addColorStop(0, accent + '55'); glow.addColorStop(1, accent + '00');
    c.fillStyle = glow; c.fillRect(0,0,W,W);
  }
  function paintAvatarFrame(c, W, accent, frameId){
    frameId = frameId || 'neon';
    var cols = { neon:accent, chrome:'#c9d4de', sakura:'#ff7ac8',
      circuit:'#00e5ee', berserk:'#ff1744', gold:'#fcee0a',
      blackwall:'#ff1744', street:'#8ee63a', punk:'#ff2e9e',
      hunter:'#ff7a1a', slow:'#7df9ff', rich:'#39ff6a',
      collector:'#b388ff', legend:'#ffffff' };
    var col = cols[frameId] || accent;
    c.strokeStyle = col; c.lineWidth = Math.max(3, W*0.045);
    c.strokeRect(c.lineWidth/2, c.lineWidth/2, W-c.lineWidth, W-c.lineWidth);
    if (frameId === 'neon'){
      c.fillStyle = '#ff2e9e'; c.fillRect(0,0,W,Math.max(2,W*0.03));
      c.fillStyle = '#00e5ee'; c.fillRect(0,W-Math.max(2,W*0.03),W,Math.max(2,W*0.03));
      return;
    }
    /* inner hairline shared by the achievement frames */
    c.strokeStyle = frameId === 'blackwall' ? '#05070a' : 'rgba(255,255,255,.75)';
    c.lineWidth = Math.max(1, W*0.012);
    c.strokeRect(W*0.075, W*0.075, W*0.85, W*0.85);
    var i3, cx3, cy3;
    if (frameId === 'chrome' || frameId === 'gold' || frameId === 'collector'){
      [[0,0],[1,0],[0,1],[1,1]].forEach(function(cn){
        cx3 = cn[0] ? W*0.93 : W*0.07; cy3 = cn[1] ? W*0.93 : W*0.07;
        c.save(); c.translate(cx3, cy3); c.rotate(Math.PI/4);
        c.fillStyle = frameId === 'gold' ? '#fcee0a'
          : frameId === 'collector' ? '#b388ff' : '#e8f2f8';
        c.fillRect(-W*0.032, -W*0.032, W*0.064, W*0.064);
        c.fillStyle = '#05070a';
        c.fillRect(-W*0.014, -W*0.014, W*0.028, W*0.028);
        c.restore();
      });
    } else if (frameId === 'sakura'){
      [[0.07,0.07],[0.93,0.07],[0.07,0.93],[0.93,0.93]].forEach(function(cn){
        for (i3 = 0; i3 < 5; i3++){
          var pa = i3 / 5 * Math.PI * 2;
          c.fillStyle = '#ffb7dd';
          c.beginPath();
          c.arc(W*cn[0] + Math.cos(pa)*W*0.032, W*cn[1] + Math.sin(pa)*W*0.032,
            W*0.026, 0, 6.2832); c.fill();
        }
        c.fillStyle = '#ff003c';
        c.beginPath(); c.arc(W*cn[0], W*cn[1], W*0.02, 0, 6.2832); c.fill();
      });
    } else if (frameId === 'circuit' || frameId === 'slow'){
      c.fillStyle = col;
      for (i3 = 0; i3 < 8; i3++){
        var tp = W * (0.14 + i3 * 0.103);
        c.fillRect(tp, 0, W*0.02, W*0.055);
        c.fillRect(tp, W*0.945, W*0.02, W*0.055);
        c.fillRect(0, tp, W*0.055, W*0.02);
        c.fillRect(W*0.945, tp, W*0.055, W*0.02);
      }
    } else if (frameId === 'street' || frameId === 'hunter' ||
               frameId === 'rich' || frameId === 'legend'){
      /* corner brackets; legend adds a gold inner line */
      if (frameId === 'legend'){
        c.strokeStyle = '#fcee0a'; c.lineWidth = Math.max(2, W*0.028);
        c.strokeRect(W*0.045, W*0.045, W*0.91, W*0.91);
      }
      c.fillStyle = col;
      var bl3 = W * 0.2, bt3 = Math.max(3, W * 0.05);
      [[0,0,1,1],[W,0,-1,1],[0,W,1,-1],[W,W,-1,-1]].forEach(function(cn){
        c.fillRect(cn[2] > 0 ? cn[0] : cn[0] - bl3,
          cn[3] > 0 ? cn[1] : cn[1] - bt3, bl3, bt3);
        c.fillRect(cn[2] > 0 ? cn[0] : cn[0] - bt3,
          cn[3] > 0 ? cn[1] : cn[1] - bl3, bt3, bl3);
      });
      if (frameId === 'rich'){
        c.fillStyle = '#fcee0a';
        c.font = '900 ' + Math.round(W * 0.11) + 'px "Share Tech Mono",monospace';
        c.textAlign = 'center'; c.textBaseline = 'middle';
        c.fillText('P', W / 2, W * 0.055);
        c.textAlign = 'left'; c.textBaseline = 'alphabetic';
      }
    } else { /* berserk / blackwall / punk: jagged teeth pointing in */
      c.fillStyle = col;
      for (i3 = 0; i3 < 9; i3++){
        var jp = W * (0.1 + i3 * 0.1), jw = W*0.035, jh = W*(i3 % 2 ? 0.05 : 0.085);
        [[jp,0,0,1],[jp,W,0,-1]].forEach(function(j){
          c.beginPath();
          c.moveTo(j[0]-jw, j[1]); c.lineTo(j[0]+jw, j[1]);
          c.lineTo(j[0], j[1] + j[3]*jh); c.closePath(); c.fill();
        });
        [[0,jp,1],[W,jp,-1]].forEach(function(j){
          c.beginPath();
          c.moveTo(j[0], j[1]-jw); c.lineTo(j[0], j[1]+jw);
          c.lineTo(j[0] + j[2]*jh, j[1]); c.closePath(); c.fill();
        });
      }
    }
  }
  function paintGangEmblem(c, W, id){
    var cx = W/2, cy = W/2;
    c.save();
    if (id === 'gangSakura'){
      c.fillStyle = '#e8c8d4';
      for (var i=0;i<5;i++){
        var a = -Math.PI/2 + i*Math.PI*2/5;
        c.save(); c.translate(cx+Math.cos(a)*W*0.20, cy+Math.sin(a)*W*0.20);
        c.rotate(a+Math.PI/2);
        c.beginPath(); c.ellipse(0,0,W*0.13,W*0.21,0,0,6.2832); c.fill();
        c.restore();
      }
      c.fillStyle = '#ff003c';
      c.beginPath(); c.arc(cx,cy,W*0.13,0,6.2832); c.fill();
      c.fillStyle = '#fcee0a';
      c.beginPath(); c.arc(cx,cy,W*0.055,0,6.2832); c.fill();
      /* slash across the blossom */
      c.strokeStyle = '#ffffff'; c.lineWidth = W*0.045; c.lineCap = 'round';
      c.beginPath(); c.moveTo(W*0.16,W*0.84); c.lineTo(W*0.84,W*0.16); c.stroke();
    } else if (id === 'gangEye'){
      c.fillStyle = '#f4f4ec';
      c.beginPath();
      c.moveTo(W*0.08,cy);
      c.quadraticCurveTo(cx,W*0.10,W*0.92,cy);
      c.quadraticCurveTo(cx,W*0.90,W*0.08,cy);
      c.fill();
      c.fillStyle = '#00c8d8';
      c.beginPath(); c.arc(cx,cy,W*0.20,0,6.2832); c.fill();
      c.fillStyle = '#060608';
      c.beginPath(); c.arc(cx,cy,W*0.095,0,6.2832); c.fill();
      c.fillStyle = '#ffffff';
      c.beginPath(); c.arc(cx-W*0.05,cy-W*0.06,W*0.035,0,6.2832); c.fill();
      c.strokeStyle = '#00e5ee'; c.lineWidth = W*0.04;
      c.beginPath(); c.moveTo(cx,W*0.06); c.lineTo(cx,W*0.20);
      c.moveTo(cx,W*0.80); c.lineTo(cx,W*0.94); c.stroke();
    } else { /* gangClaw */
      for (var k=0;k<3;k++){
        var ox = W*(0.26+k*0.24);
        var grad = c.createLinearGradient(0,W*0.1,0,W*0.9);
        grad.addColorStop(0,'#ffffff'); grad.addColorStop(0.6,'#fcee0a');
        grad.addColorStop(1,'#ff003c');
        c.fillStyle = grad;
        c.beginPath();
        c.moveTo(ox-W*0.055,W*0.10);
        c.quadraticCurveTo(ox+W*0.075,W*0.42,ox-W*0.10,W*0.90);
        c.quadraticCurveTo(ox-W*0.015,W*0.48,ox-W*0.055,W*0.10);
        c.fill();
      }
    }
    c.restore();
  }
  /* draw an art crop with a colour wash clipped to the character's
     own alpha (source-atop), so the wash never paints a square over
     the chosen avatar background */
  var tintCanvas = null;
  function drawTintedCrop(c, img, sx, sy, sw, sh, dx, dy, dw, dh, tint){
    if (!tintCanvas) tintCanvas = document.createElement('canvas');
    var tw = Math.max(1, Math.round(dw)), th = Math.max(1, Math.round(dh));
    if (tintCanvas.width !== tw || tintCanvas.height !== th){
      tintCanvas.width = tw; tintCanvas.height = th;
    }
    var tc = tintCanvas.getContext('2d');
    tc.clearRect(0, 0, tw, th);
    tc.imageSmoothingEnabled = true; tc.imageSmoothingQuality = 'high';
    tc.drawImage(img, sx, sy, sw, sh, 0, 0, tw, th);
    tc.globalCompositeOperation = 'source-atop';
    tc.fillStyle = tint; tc.fillRect(0, 0, tw, th);
    tc.globalCompositeOperation = 'source-over';
    c.drawImage(tintCanvas, dx, dy, dw, dh);
  }
  function paintPlayerAvatar(cv, id){
    if (!cv) return;
    var c = cv.getContext('2d');
    var W = cv.width;
    c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high';
    var accent = AVATAR_ACCENT[id] || '#fcee0a';
    /* frame/background: explicit preview attrs win, else the saved
       profile combo, so every 大頭貼 surface shows the same dressing */
    var pf = (typeof meta !== 'undefined' && meta.profile) ? meta.profile : {};
    var frameId = cv.getAttribute('data-pframe') || pf.frame || 'neon';
    var bgId = cv.getAttribute('data-pbg') || pf.bg || 'void';
    paintAvatarBg(c, W, accent, bgId);
    /* art sits inset so the chosen background + frame stay visible */
    var m = W * 0.07, iw = W - m * 2;
    var drew = false;
    if (id === 'gangSakura' || id === 'gangEye' || id === 'gangClaw'){
      c.save(); c.translate(m, m); c.scale(iw / W, iw / W);
      paintGangEmblem(c, W, id); c.restore(); drew = true;
    } else if (id === 'nicai'){
      var nimg = cutoutImgs.nicai || NICAI_IMG.img;
      if (nimg){
        var nw = nimg.naturalWidth;
        c.drawImage(nimg, nw * 0.22, nw * 0.08, nw * 0.56,
          nw * 0.56, m, m, iw, iw);
        drew = true;
      }
    } else if (AVATAR_ENEMY[id]){
      /* enemy 大頭貼: tight head crop of the new holo8 sheet front frame */
      var spec = AVATAR_ENEMY[id], sh = SHEETS[spec[0]];
      if (sh && sh.frames){
        var fr = sh.frames[0], side = fr.height * 0.64;
        var sx = clamp(fr.width * spec[1] - side / 2, 0, fr.width - side);
        if (id === 'boss'){
          drawTintedCrop(c, fr, sx, 0, side, side, m, m, iw, iw,
            'rgba(255,23,68,.20)');
        } else {
          c.drawImage(fr, sx, 0, side, side, m, m, iw, iw);
        }
        drew = true;
      }
    } else {
      var clsId = id === 'heart' ? 'samurai' : id;
      var pimg = cutoutImgs[clsId] || portraitImgs[clsId];
      var crop = AVATAR_HEAD_CROP[clsId];
      if (pimg && crop){
        /* 大頭貼 straight from the approved big art, face filling frame;
           cutout version lets the chosen background show around it */
        var pw = pimg.naturalWidth;
        if (id === 'heart'){
          drawTintedCrop(c, pimg, crop[0] * pw, crop[1] * pw,
            crop[2] * pw, crop[2] * pw, m, m, iw, iw, 'rgba(120,0,16,.22)');
        } else {
          c.drawImage(pimg, crop[0] * pw, crop[1] * pw, crop[2] * pw,
            crop[2] * pw, m, m, iw, iw);
        }
        drew = true;
        if (id === 'heart'){
          /* berserk red eyes ON the samurai lenses: lens centres
             measured in the head crop at x 0.5±0.129, y 0.654
             (the old y 0.69 sat on the cheeks below the glasses) */
          [-1, 1].forEach(function(sideS){
            var gx = m + iw * (0.5 + sideS * 0.129), gy = m + iw * 0.654;
            var rg = c.createRadialGradient(gx, gy, 0, gx, gy, iw * 0.11);
            rg.addColorStop(0, 'rgba(255,70,70,.98)');
            rg.addColorStop(0.3, 'rgba(255,23,68,.65)');
            rg.addColorStop(1, 'rgba(255,23,68,0)');
            c.fillStyle = rg;
            c.beginPath(); c.arc(gx, gy, iw * 0.11, 0, 6.2832); c.fill();
            /* lens-shaped hot core, wide and flat like the glasses */
            c.fillStyle = 'rgba(255,90,90,.85)';
            c.beginPath();
            c.ellipse(gx, gy, iw * 0.062, iw * 0.03, 0, 0, 6.2832); c.fill();
            c.fillStyle = '#ffe9e9';
            c.beginPath(); c.arc(gx, gy, iw * 0.02, 0, 6.2832); c.fill();
          });
        }
      } else {
        /* big art still loading: head crop of the combat sheet front
           frame (same character), repainted when the portrait lands */
        var sh2 = SHEETS['hero-' + clsId];
        if (sh2 && sh2.frames){
          var fr2 = sh2.frames[AVATAR_FRAME[clsId] || 0];
          var side2 = fr2.height * 0.64;
          var sx2 = clamp(fr2.width / 2 - side2 / 2, 0, fr2.width - side2);
          c.drawImage(fr2, sx2, 0, side2, side2, m, m, iw, iw);
          drew = true;
        }
      }
    }
    if (!drew){
      /* art still loading: accent initial plate, repainted on load */
      c.fillStyle = accent;
      c.font = '900 ' + Math.round(W * 0.44) + 'px "Noto Sans TC",sans-serif';
      c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText('夜', W / 2, W / 2 + 2);
      c.textAlign = 'left'; c.textBaseline = 'alphabetic';
    }
    paintAvatarFrame(c, W, accent, frameId);
  }
  function avatarCanvas(id, size){
    var px = (size || 52) * 2;
    var pf = ensureProfile();
    return '<canvas class="pfAvatar" data-pavatar="' + id +
      '" data-pframe="' + pf.frame + '" data-pbg="' + pf.bg + '" width="' + px +
      '" height="' + px + '" style="border-color:' +
      (AVATAR_ACCENT[id] || '#fcee0a') + '" aria-hidden="true"></canvas>';
  }
  function renderProfile(){
    var bar = $('profileBar'); if (!bar) return;
    var pf = ensureProfile(), rank = currentRank(), next = nextRank(), t = equippedTitle();
    bar.innerHTML = avatarCanvas(pf.avatar, 76) +
      '<div class="pfMain"><div class="pfName">' + escHtml(pf.name) +
      (t ? '<span class="pfTitle">「' + t.name + '」</span>' : '') + '</div>' +
      '<div class="pfRank">傭兵階級 <b>' + rank.name + '</b> · 街頭 Lv.' + meta.streetLevel +
      ' · 傳說裝備 ' + legendaryOwned() + ' 件 · 裝備總評分 ' + totalGearScore() + '<br>' +
      (next
        ? '<span class="next">下一階「' + next.name + '」：' + rankProgressText(next) +
          ' — 收集頂級裝備，成為傳奇傭兵</span>'
        : '<span class="next">已達最高階級 — 你就是這座城的傳說</span>') +
      '</div></div>' +
      '<button class="ghostBtn" id="profileEditBtn" type="button">✎ 檔案 · 成就 / 換頭貼</button>';
    paintSkillIcons(bar);
    var btn = $('profileEditBtn');
    if (btn) btn.addEventListener('click', function(){
      ensureAudio();
      /* dedicated archive page: change avatar / rename / titles,
         never the character (class-pick) page */
      if (typeof showMenuPage === 'function') showMenuPage('profile');
      renderProfilePanel();
    });
    if (!$('profilePanel').hidden) renderProfilePanel();
  }
  function renderProfilePanel(){
    var panel = $('profilePanel'); if (!panel) return;
    panel.hidden = false;
    var pf = ensureProfile();
    var rank = currentRank(), equippedT = equippedTitle();
    var curAvatar = AVATARS.filter(function(a){ return a.id === pf.avatar; })[0];
    var typedName = $('pfNameInput') ? $('pfNameInput').value : null;
    var avatars = AVATARS.map(function(a){
      var locked = (a.title && !titleUnlocked(titleById(a.title))) ||
        (a.prog && !cosmeticUnlocked(a));
      var lockWhy = a.title
        ? '解鎖稱號「' + titleById(a.title).name + '」後可用'
        : '成就解鎖：' + a.cond;
      return '<button type="button" class="avatarBtn' + (pf.avatar === a.id ? ' on' : '') +
        (locked ? ' locked' : '') + '" data-avatar="' + a.id + '"' + (locked ? ' disabled' : '') +
        ' title="' + (locked ? lockWhy : a.name) + '">' +
        '<canvas data-pavatar="' + a.id + '" data-pframe="' + pf.frame +
        '" data-pbg="' + pf.bg + '" width="128" height="128" aria-hidden="true"></canvas>' +
        (locked ? '🔒 ' : '') + a.name +
        (a.cond ? '<span class="pfPickCond">' +
          (locked ? '成就：' + a.cond + '（' +
            Math.min(a.prog()[0], a.prog()[1]).toLocaleString() + ' / ' +
            a.prog()[1].toLocaleString() + '）'
            : '成就已解鎖：' + a.cond) + '</span>' : '') +
        '</button>';
    }).join('');
    function cosmeticGrid(list, curId, attr){
      return list.map(function(it){
        var locked = !cosmeticUnlocked(it);
        var pr = it.prog ? it.prog() : null;
        return '<button type="button" class="avatarBtn' + (curId === it.id ? ' on' : '') +
          (locked ? ' locked' : '') + '" ' + attr + '="' + it.id + '"' +
          (locked ? ' disabled' : '') +
          ' title="' + (locked ? '成就解鎖：' + it.cond : it.name) + '">' +
          '<canvas data-pavatar="' + pf.avatar + '"' +
          (attr === 'data-pframe-pick'
            ? ' data-pframe="' + it.id + '" data-pbg="' + pf.bg + '"'
            : ' data-pframe="' + pf.frame + '" data-pbg="' + it.id + '"') +
          ' width="128" height="128" aria-hidden="true"></canvas>' +
          (locked ? '🔒 ' : '') + it.name +
          '<span class="pfPickCond">' +
          (it.cond
            ? (locked
              ? '成就：' + it.cond + '（' + Math.min(pr[0], pr[1]).toLocaleString() +
                ' / ' + pr[1].toLocaleString() + '）'
              : '成就已解鎖：' + it.cond)
            : '預設可用') +
          '</span></button>';
      }).join('');
    }
    var frames = cosmeticGrid(AVATAR_FRAMES, pf.frame, 'data-pframe-pick');
    var bgs = cosmeticGrid(AVATAR_BGS, pf.bg, 'data-pbg-pick');
    var titles = TITLES.map(function(t){
      var pr = t.prog(), unlocked = pr[0] >= pr[1], equipped = pf.title === t.id;
      var pct = Math.min(100, Math.round(pr[0] / pr[1] * 100));
      return '<div class="titleCard' + (unlocked ? ' unlocked' : ' locked') +
        (equipped ? ' equipped' : '') + '">' +
        '<div class="tName">' + (unlocked ? '★ ' : '🔒 ') + t.name +
        (equipped ? ' · 裝備中' : '') + '</div>' +
        '<div class="tCond">' + t.cond + '</div>' +
        '<div class="tBonus">裝備加成：' + t.bonusText + '</div>' +
        '<div class="tBar"><i style="width:' + pct + '%"></i></div>' +
        '<div class="tProg">進度 ' + Math.min(pr[0], pr[1]).toLocaleString() + ' / ' +
        pr[1].toLocaleString() + (unlocked ? ' · 已解鎖' : '') + '</div>' +
        (unlocked
          ? '<button type="button" class="gearBtn' + (equipped ? ' ghost' : '') +
            '" data-title-equip="' + t.id + '">' + (equipped ? '卸下稱號' : '裝備稱號') + '</button>'
          : '') +
        '</div>';
    }).join('');
    var achs = achievementList().map(function(a, i){
      a._i = i;
      a._done = a.prog[0] >= a.prog[1];
      a._pct = Math.min(100, Math.round(a.prog[0] / a.prog[1] * 100));
      return a;
    });
    var achDone = achs.filter(function(a){ return a._done; }).length;
    /* obtained first, then the closest unfinished ones */
    var achCards = achs.slice().sort(function(a, b){
      if (a._done !== b._done) return a._done ? -1 : 1;
      if (!a._done && a._pct !== b._pct) return b._pct - a._pct;
      return a._i - b._i;
    }).map(function(a){
      return '<div class="titleCard achCard' + (a._done ? ' unlocked' : ' locked') + '">' +
        '<div class="tName">' + (a._done ? '★ ' : '🔒 ') + a.name +
        (a._done ? ' · 已達成' : '') + '</div>' +
        '<div class="tCond">' + a.cond + '</div>' +
        '<div class="tReward">獎勵：' + a.reward + '</div>' +
        '<div class="tBar"><i style="width:' + a._pct + '%"></i></div>' +
        '<div class="tProg">進度 ' + Math.min(a.prog[0], a.prog[1]).toLocaleString() +
        ' / ' + a.prog[1].toLocaleString() + (a._done ? ' · 已達成' : '') + '</div></div>';
    }).join('');
    var achStats = meta.stats || {};
    panel.innerHTML =
      '<div class="pfPageHead"><span class="pfPageTitle">檔案</span>' +
      '<span class="pfPageSub">PROFILE · 成就 · 換頭貼 · 邊框 · 背景 · 改名 · 稱號</span></div>' +
      '<div class="pfPreview">' + avatarCanvas(pf.avatar, 96) +
      '<div class="pfPrevMain"><div class="pfPrevName">' + escHtml(pf.name) +
      (equippedT ? '<span class="pfTitle">「' + equippedT.name + '」</span>' : '') + '</div>' +
      '<div class="pfPrevSub">傭兵階級 <b>' + rank.name + '</b> · 街頭 Lv.' + meta.streetLevel +
      (curAvatar ? '<br>目前頭貼：' + curAvatar.name : '') +
      '<br>成就 <b>' + achDone + ' / ' + achs.length + '</b> 已達成</div></div></div>' +
      '<h3>成就（已達成 ' + achDone + ' / ' + achs.length + '，已達成的排在前面）</h3>' +
      '<p class="achSummary">出戰 <b>' + (meta.runs || 0) + '</b> 局 · 累積擊殺 <b>' +
      (achStats.kills || 0).toLocaleString() + '</b> · 菁英/Boss <b>' +
      (achStats.eliteKills || 0) + '</b> · 通關 <b>' + (achStats.clears || 0) +
      '</b> 次 · 暴走 <b>' + (achStats.berserk || 0) + '</b> 次 · 神經緩時 <b>' +
      (achStats.sande || 0) + '</b> 次</p>' +
      '<div class="titleList">' + achCards + '</div>' +
      '<h3>改名（玩家名稱）</h3><div class="pfNameRow">' +
      '<input id="pfNameInput" maxlength="16" value="' + escHtml(typedName != null ? typedName : pf.name) +
      '" aria-label="玩家名稱" placeholder="無名傭兵">' +
      '<button type="button" class="gearBtn" id="pfNameSave">儲存名稱</button></div>' +
      '<h3>換頭貼（部分由稱號解鎖，點選後確認更換）</h3><div class="avatarGrid">' + avatars + '</div>' +
      '<h3>頭貼邊框（成就解鎖，點選後確認更換）</h3><div class="avatarGrid">' + frames + '</div>' +
      '<h3>頭貼背景（成就解鎖，點選後確認更換）</h3><div class="avatarGrid">' + bgs + '</div>' +
      '<h3>稱號（裝備一個，獲得小額加成並顯示在主畫面與結算）</h3>' +
      '<div class="titleList">' + titles + '</div>';
    paintSkillIcons(panel);
    $('pfNameSave').addEventListener('click', function(){
      var v = $('pfNameInput').value.trim().slice(0, 16);
      meta.profile.name = v || '無名傭兵';
      saveMeta(); ensureAudio(); sfx('level');
      renderProfile();
    });
    function pickPreview(avatarId, frameId, bgId){
      return '<canvas class="pfAvatar" data-pavatar="' + avatarId +
        '" data-pframe="' + frameId + '" data-pbg="' + bgId +
        '" width="224" height="224" aria-hidden="true"></canvas>';
    }
    function pickName(list, id){
      var f = list.filter(function(x){ return x.id === id; })[0];
      return f ? f.name : id;
    }
    panel.querySelectorAll('[data-avatar]').forEach(function(b){
      b.addEventListener('click', function(){
        if (b.disabled) return;
        var id = b.getAttribute('data-avatar');
        if (meta.profile.avatar === id) return;
        askPickConfirm('確認更換頭貼？',
          '換成「<b>' + escHtml(pickName(AVATARS, id)) + '</b>」？<br>取消就維持目前的頭貼。',
          pickPreview(id, meta.profile.frame, meta.profile.bg),
          function(){
            meta.profile.avatar = id;
            saveMeta(); ensureAudio(); sfx('gem');
            renderProfile();
          });
      });
    });
    panel.querySelectorAll('[data-pframe-pick]').forEach(function(b){
      b.addEventListener('click', function(){
        if (b.disabled) return;
        var id = b.getAttribute('data-pframe-pick');
        if (meta.profile.frame === id) return;
        askPickConfirm('確認更換邊框？',
          '換成「<b>' + escHtml(pickName(AVATAR_FRAMES, id)) + '</b>」？<br>取消就維持目前的邊框。',
          pickPreview(meta.profile.avatar, id, meta.profile.bg),
          function(){
            meta.profile.frame = id;
            saveMeta(); ensureAudio(); sfx('gem');
            renderProfile();
          });
      });
    });
    panel.querySelectorAll('[data-pbg-pick]').forEach(function(b){
      b.addEventListener('click', function(){
        if (b.disabled) return;
        var id = b.getAttribute('data-pbg-pick');
        if (meta.profile.bg === id) return;
        askPickConfirm('確認更換背景？',
          '換成「<b>' + escHtml(pickName(AVATAR_BGS, id)) + '</b>」？<br>取消就維持目前的背景。',
          pickPreview(meta.profile.avatar, meta.profile.frame, id),
          function(){
            meta.profile.bg = id;
            saveMeta(); ensureAudio(); sfx('gem');
            renderProfile();
          });
      });
    });
    panel.querySelectorAll('[data-title-equip]').forEach(function(b){
      b.addEventListener('click', function(){
        var id = b.getAttribute('data-title-equip');
        meta.profile.title = meta.profile.title === id ? null : id;
        saveMeta(); ensureAudio(); sfx('levelup');
        renderProfile(); renderLoadout();
      });
    });
  }
  function settleProfileHTML(){
    var pf = ensureProfile(), rank = currentRank(), t = equippedTitle();
    return '<div class="settleProfile">' + avatarCanvas(pf.avatar, 64) +
      '<div><div class="spName">' + escHtml(pf.name) +
      (t ? ' <span style="color:var(--yel,#fcee0a);font-size:13px">「' + t.name + '」</span>' : '') +
      '</div><div class="spSub">傭兵階級 <b>' + rank.name + '</b> · 傳說裝備 ' +
      legendaryOwned() + ' 件 · 裝備總評分 ' + totalGearScore() +
      (nextRank() ? ' · 下一階「' + nextRank().name + '」：' + rankProgressText(nextRank()) : '') +
      '</div></div></div>';
  }
  function equippedCount(){
    return SLOTS.filter(function(slot){ return !!gearById(meta.equipped[slot.id]); }).length;
  }
  function missingSlots(){
    return SLOTS.filter(function(slot){ return !gearById(meta.equipped[slot.id]); });
  }
  function bagCountForSlot(slotId){
    return meta.inventory.filter(function(g){
      return g.slot === slotId && meta.equipped[slotId] !== g.id;
    }).length;
  }
  /* compare a candidate piece against what is currently worn in its slot */
  function compareGear(g){
    var cur = gearById(meta.equipped[g.slot]);
    var curSt = cur ? effectiveStats(cur) : {};
    var newSt = effectiveStats(g);
    var keys = STAT_ORDER.filter(function(k){ return curSt[k] || newSt[k]; });
    var rows = keys.map(function(k){
      var cv = curSt[k] || 0, nv = newSt[k] || 0;
      return { k:k, cur:cv, next:nv, diff:nv - cv };
    });
    var scoreCur = gearScore(cur), scoreNew = gearScore(g), scoreDiff = scoreNew - scoreCur;
    var verdict, verdictClass;
    if (!cur){ verdict = '推薦裝備 · 空欄位'; verdictClass = 'good'; }
    else if (scoreDiff > Math.max(3, scoreCur * 0.05)){ verdict = '推薦換裝'; verdictClass = 'good'; }
    else if (scoreDiff < -Math.max(3, scoreCur * 0.05)){ verdict = '保留目前'; verdictClass = 'bad'; }
    else { verdict = '接近持平 · 看詞條取捨'; verdictClass = 'mid'; }
    return { cur:cur, rows:rows, scoreCur:scoreCur, scoreNew:scoreNew,
      scoreDiff:scoreDiff, verdict:verdict, verdictClass:verdictClass };
  }
  function deltaHTML(diff, k){
    if (diff > 0) return '<span class="cmpDelta up">▲ +' + fmtNum(diff) + statUnit(k) + '</span>';
    if (diff < 0) return '<span class="cmpDelta down">▼ ' + fmtNum(diff) + statUnit(k) + '</span>';
    return '<span class="cmpDelta same">＝ 0' + statUnit(k) + '</span>';
  }
  function compareBoxHTML(g){
    var c = compareGear(g);
    var head = c.cur
      ? '與目前穿戴比較：「' + c.cur.name + '」（' + RARITIES[c.cur.rarity].name + ' · 強化 ' + c.cur.level + '）'
      : '目前「' + slotName(g.slot) + '」欄位未裝備 — 裝上即全部提升';
    var rows = c.rows.map(function(r){
      return '<div class="cmpRow"><span>' + STAT_LABEL[r.k] + '</span>' +
        '<span class="cmpVals">目前 +' + fmtNum(r.cur) + statUnit(r.k) + ' → 換上 +' + fmtNum(r.next) + statUnit(r.k) + '</span>' +
        deltaHTML(r.diff, r.k) + '</div>';
    }).join('');
    return '<div class="compareBox"><div class="cbHead"><span>' + head + '</span>' +
      '<span class="recTag ' + c.verdictClass + '">' + c.verdict + '</span></div>' + rows +
      '<div class="scoreLine">裝備評分 ' + c.scoreCur + ' → ' + c.scoreNew + '　' +
      deltaHTML(c.scoreDiff, 'hp') + '</div></div>';
  }
  /* one-line comparison summary, used on the settlement screen */
  function compareSummaryHTML(g){
    var c = compareGear(g);
    var deltas = c.rows.filter(function(r){ return r.diff !== 0; }).map(function(r){
      return STAT_LABEL[r.k] + ' ' + (r.diff > 0 ? '▲+' + fmtNum(r.diff) : '▼' + fmtNum(r.diff)) + statUnit(r.k);
    }).join(' · ');
    var vs = c.cur
      ? 'vs 目前' + slotName(g.slot) + '「' + c.cur.name + '」評分 ' + c.scoreCur + ' → ' + c.scoreNew
      : '「' + slotName(g.slot) + '」欄位目前未裝備，評分 ' + c.scoreNew;
    return '<div class="lootCompare">' + vs + (deltas ? ' · ' + deltas : ' · 能力相同') +
      '<span class="recTag ' + c.verdictClass + '">' + c.verdict + '</span></div>';
  }
  function bonusDiff(before, after){
    var d = {};
    STAT_ORDER.forEach(function(k){
      var dd = Math.round((after[k] - before[k])*10)/10;
      if (dd) d[k] = dd;
    });
    return d;
  }
  function deltaSummaryText(d){
    var parts = STAT_ORDER.filter(function(k){ return d[k]; }).map(function(k){
      return STAT_LABEL[k] + ' ' + (d[k] > 0 ? '▲+' + fmtNum(d[k]) : '▼' + fmtNum(d[k])) + statUnit(k);
    });
    return parts.length ? parts.join(' · ') : '總能力不變';
  }
  function slotTileHTML(slot, inDoll){
    var g = gearById(meta.equipped[slot.id]);
    var flash = pendingSlotFlash === slot.id ? ' flash' : '';
    var area = g ? ' style="--rc:' + RARITIES[g.rarity].color + '"' : '';
    var openAttr = inDoll
      ? ' data-slot-filter="' + slot.id + '" role="button" tabindex="0" title="點此只看背包的' + slot.name + '"'
      : ' data-open-slot="' + slot.id + '" title="點此打開裝備頁，看背包的' + slot.name + '"';
    if (!g){
      var bag = bagCountForSlot(slot.id);
      var hint = bag > 0
        ? '背包 <b>' + bag + ' 件</b>可裝'
        : '菁英 / Boss / 結算掉落';
      var emptyInner = '<div class="stSlot">' + slot.name + '</div>' +
        '<canvas class="stIcon" data-gear-icon="' + slotIconName(slot.id) + '" width="48" height="48" aria-hidden="true"></canvas>' +
        '<div class="stName">未裝備</div><div class="stHint">' + hint + '</div>';
      return inDoll
        ? '<div class="slotTile empty' + flash + '"' + area + openAttr + '>' + emptyInner + '</div>'
        : '<button type="button" class="slotTile empty' + flash + '"' + area + openAttr + '>' + emptyInner + '</button>';
    }
    var r = RARITIES[g.rarity];
    var inner = '<div class="stSlot">' + slot.name + ' · ' + r.name + '</div>' +
      '<canvas class="stIcon" data-gear-icon="' + gearIconName(g) + '" width="48" height="48" aria-hidden="true"></canvas>' +
      '<div class="stName">' + escHtml(g.name) + '</div>' +
      '<div class="stMeta">Lv.' + g.level + '/10 · 評分 <span class="stScore">' + gearScore(g) + '</span>' +
      weaponTagHTML(g, true) + armTagHTML(g, true) + '</div>' +
      (inDoll ? '<button type="button" class="gearBtn ghost unequipBtn" data-act="unequip" data-id="' + g.id + '">卸下</button>' : '');
    return inDoll
      ? '<div class="slotTile rarity-' + g.rarity + flash + '"' + area + openAttr + '>' + inner + '</div>'
      : '<button type="button" class="slotTile rarity-' + g.rarity + flash + '"' + area + openAttr + '>' + inner + '</button>';
  }
  function dollCenterHTML(compact){
    var cls = CLASSES[selectedClass];
    var miss = missingSlots();
    var metaLine = chosenStyle().name + '流派 · 完整度 ' + equippedCount() +
      ' / 5 · 總評分 ' + totalGearScore() +
      (miss.length
        ? '<br><span class="missingTag">缺：' + miss.map(function(s){ return s.name; }).join('、') + '</span>'
        : '<br><span class="fullTag">五欄位已裝滿</span>');
    return '<canvas class="dollCanvas" width="340" height="' + (compact ? 364 : 408) + '" aria-hidden="true"></canvas>' +
      '<div class="dcName" style="color:' + cls.color + '">' + cls.name + '</div>' +
      '<div class="dcMeta">' + metaLine + '</div>';
  }
  /* menu character animation: breathing idle most of the cycle, then a
     weapon showcase — raise, hold with a pulsing glow, strike, recover.
     offset staggers the three class cards so they never move in unison. */
  /* ===== static menu character presentation =====
     Home doll + class cards use the big character art as a still,
     composed into a neon-city scene: accent disc behind the figure,
     two skyline layers, wet-ground reflection, pink/cyan rim light.
     No animation loop — drawn once per render / image load, so the
     menu costs nothing while open. */
  function drawMenuScene(c, w, h, accent, seed){
    var sky = c.createLinearGradient(0,0,0,h);
    sky.addColorStop(0,'#2a1160'); sky.addColorStop(0.5,'#1b0f4e');
    sky.addColorStop(0.82,'#0d0630'); sky.addColorStop(1,'#07031c');
    c.fillStyle = sky; c.fillRect(0,0,w,h);
    /* distant lit windows / rain sparks in the sky */
    for (var i=0;i<46;i++){
      var sx = hash2(i+seed*7,3)*w, sy = hash2(i,seed+11)*h*0.5;
      c.globalAlpha = 0.25+hash2(i,5)*0.55;
      c.fillStyle = i%4===0 ? '#ff7ac8' : (i%4===1 ? '#9beaff' : '#ffe9a8');
      c.fillRect(sx, sy, 2.4, 2.4);
    }
    c.globalAlpha = 1;
    /* big accent disc behind the figure */
    var dcx = w/2, dcy = h*0.40, dr = Math.min(w,h)*0.375;
    var disc = c.createRadialGradient(dcx,dcy,dr*0.1,dcx,dcy,dr);
    disc.addColorStop(0, accent+'3d'); disc.addColorStop(0.72, accent+'1f');
    disc.addColorStop(0.94, accent+'59'); disc.addColorStop(1, accent+'00');
    c.fillStyle = disc;
    c.beginPath(); c.arc(dcx,dcy,dr,0,6.2832); c.fill();
    c.strokeStyle = accent; c.globalAlpha = 0.55; c.lineWidth = 2.5;
    c.beginPath(); c.arc(dcx,dcy,dr*0.965,0,6.2832); c.stroke();
    c.globalAlpha = 0.28; c.lineWidth = 1.5;
    c.beginPath(); c.arc(dcx,dcy,dr*0.80,0,6.2832); c.stroke();
    c.globalAlpha = 1;
    /* two skyline layers */
    function skyline(base, maxH, colA, colB, winA){
      for (var bi=0;bi<11;bi++){
        var bw = w*(0.09+hash2(bi+seed,21)*0.10);
        var bh = maxH*(0.35+hash2(bi,seed+31)*0.85);
        var bx = (bi/11)*w + hash2(bi,seed+41)*w*0.03 - w*0.02;
        c.fillStyle = bi%2 ? colA : colB;
        c.fillRect(bx, base-bh, bw, bh);
        c.fillStyle = bi%3===0 ? '#ff2e9e' : (bi%3===1 ? '#00e5ee' : '#8a5cff');
        c.globalAlpha = 0.75; c.fillRect(bx, base-bh, 2.5, bh); c.globalAlpha = 1;
        for (var wy=base-bh+7; wy<base-8; wy+=11)
          for (var wx=bx+5; wx<bx+bw-5; wx+=9)
            if (hash2(wx*0.37+seed, wy*0.53) > 0.42){
              c.globalAlpha = winA;
              c.fillStyle = hash2(wx,wy) > 0.72 ? '#ff7ac8'
                : (hash2(wy,wx) > 0.5 ? '#9beaff' : '#ffe9a8');
              c.fillRect(wx, wy, 3.4, 4.6);
              c.globalAlpha = 1;
            }
      }
    }
    skyline(h*0.90, h*0.52, 'rgba(24,14,66,.72)', 'rgba(15,22,64,.72)', 0.5);
    skyline(h*0.92, h*0.34, 'rgba(10,6,36,.94)', 'rgba(7,12,44,.94)', 0.85);
    /* wet ground with neon streaks */
    var gy = h*0.90;
    var ground = c.createLinearGradient(0,gy,0,h);
    ground.addColorStop(0,'#140a36'); ground.addColorStop(1,'#03020f');
    c.fillStyle = ground; c.fillRect(0,gy,w,h-gy);
    c.fillStyle = 'rgba(255,46,158,.30)'; c.fillRect(0,gy,w,2.5);
    c.fillStyle = 'rgba(0,229,238,.26)'; c.fillRect(0,gy+5,w,2);
    for (var si=0;si<16;si++){
      var slx = hash2(si+seed*3,61)*w, sly = gy+8+hash2(si,71)*(h-gy-16);
      c.globalAlpha = 0.16+hash2(si,81)*0.3;
      c.fillStyle = si%3===0 ? '#ff2e9e' : (si%3===1 ? '#00e5ee' : accent);
      c.fillRect(slx, sly, 14+hash2(si,91)*44, 2.2);
    }
    c.globalAlpha = 1;
    /* hazard strip + top accent rule */
    for (var hx=0; hx<w; hx+=16){
      c.fillStyle = (hx/16)%2 ? '#0a0c10' : accent;
      c.fillRect(hx, h-7, 16, 4);
    }
    c.fillStyle = '#05070a'; c.fillRect(0,h-3,w,3);
    c.fillStyle = accent; c.fillRect(0,0,w,4);
    /* vignette */
    var vg = c.createRadialGradient(w/2,h*0.46,Math.min(w,h)*0.34,w/2,h*0.5,Math.max(w,h)*0.78);
    vg.addColorStop(0,'rgba(2,0,14,0)'); vg.addColorStop(1,'rgba(2,0,14,.52)');
    c.fillStyle = vg; c.fillRect(0,0,w,h);
  }
  function drawMenuHero(c, clsId, cx, feetY, height, accent, styleId){
    /* SD pixel hero: ONLY the combat 8-direction sheet's down (front)
       frame, enlarged — face/eyes toward the viewer, no weapon overlay
       on class cards / paper doll / home big art. Weapons are shown in
       the weapon-pick area and anchored to the hand in combat only.
       (styleId kept in the signature for callers; intentionally unused.) */
    var fh = height * 0.88;
    c.save();
    c.fillStyle = 'rgba(0,0,0,.55)';
    c.beginPath(); c.ellipse(cx, feetY+3, fh*0.24, fh*0.04, 0, 0, 6.2832); c.fill();
    c.restore();
    if (sheetReady('hero-' + clsId)){
      c.imageSmoothingEnabled = false;
      drawSheet(c, 'hero-' + clsId, 0, cx, feetY + 4, fh,
        { face:1, alpha:0.16, tint:accent, sy:-0.30 });
      drawSheet(c, 'hero-' + clsId, 0, cx - 3, feetY, fh * 1.004,
        { face:1, alpha:0.30, tint:'#ff2e9e' });
      drawSheet(c, 'hero-' + clsId, 0, cx + 3, feetY, fh * 1.004,
        { face:1, alpha:0.30, tint:'#00e5ee' });
      drawSheet(c, 'hero-' + clsId, 0, cx, feetY, fh,
        { face:1, glitch:0.55, gSeed:clsId.length * 3.3, frozen:true });
      c.save();
      c.globalCompositeOperation = 'lighter';
      var key = c.createRadialGradient(cx, feetY-fh*0.86, 0,
        cx, feetY-fh*0.62, fh*0.62);
      key.addColorStop(0,'rgba(255,244,214,.16)');
      key.addColorStop(0.55, accent+'12');
      key.addColorStop(1,'rgba(0,0,0,0)');
      c.fillStyle = key;
      c.fillRect(cx-fh*0.5, feetY-fh, fh, fh);
      c.restore();
    } else {
      /* sheet still loading: accent plate only (never a side/back
         fallback figure); loadSheet repaints portraits + doll on land */
      c.save();
      c.fillStyle = accent;
      c.font = '900 ' + Math.round(fh * 0.34) + 'px "Noto Sans TC",sans-serif';
      c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText('夜', cx, feetY - fh * 0.48);
      c.restore();
    }
  }
  function drawDollCanvases(){
    var key = selectedClass + ':' + chosenStyle().id + ':' +
      (sheetReady('hero-' + selectedClass) ? 1 : 0) + ':' +
      SLOTS.map(function(sl){ return meta.equipped[sl.id] || '-'; }).join(',');
    document.querySelectorAll('.dollCanvas').forEach(function(cv){
      if (cv.getAttribute('data-doll-key') === key) return;
      cv.setAttribute('data-doll-key', key);
      var c = cv.getContext('2d'), w = cv.width, h = cv.height;
      var accent = CLASSES[selectedClass].color;
      c.imageSmoothingEnabled = false;
      drawMenuScene(c, w, h, accent, selectedClass==='samurai'?1:(selectedClass==='netrunner'?2:3));
      drawMenuHero(c, selectedClass, w/2, h-14, h-30, accent, chosenStyle().id);
    });
  }
  function totalsHTML(){
    var cls = CLASSES[selectedClass], b = gearBonuses(), gb = guildBonuses(), cb = coreBonuses();
    var coreLine = '核心：傷害 +' + cb.atk + '% · 生命 +' + cb.hp + ' · 護盾 +' + cb.shield +
      ' · 減傷 +' + cb.armor.toFixed(1) + '% · 暴擊 +' + cb.crit + '% · 移速 +' + cb.speed +
      '% · 暴走充能 +' + cb.psychRes + '%';
    var guildName = ensureGuild().id ? GUILDS[meta.guild.id].name : null;
    var wornWeapon = gearById(meta.equipped.weapon);
    if (wornWeapon) coreLine += isClassWeapon(wornWeapon)
      ? '　專屬武器傷害 +8% 已計入'
      : '　目前武器非本職業專屬，無 +8%';
    var wornArm2 = gearById(meta.equipped.arms), wornArmT2 = armTypeOf(wornArm2);
    coreLine += '　流派「' + chosenStyle().name + '」';
    if (wornArmT2) coreLine += '　手臂技能「' + wornArmT2.skill + '」冷卻 ' + wornArmT2.cd + 's' +
      (wornArmT2.rec === selectedClass ? '（推薦：冷卻-20%、傷害+25%）' : '');
    var tb = titleBonuses(), eqTitle = equippedTitle();
    if (eqTitle) coreLine += '　稱號「' + eqTitle.name + '」' + eqTitle.bonusText;
    var contrib = {};
    SLOTS.forEach(function(slot){
      var g = gearById(meta.equipped[slot.id]); if (!g) return;
      var st = effectiveStats(g);
      Object.keys(st).forEach(function(k){
        (contrib[k] = contrib[k] || []).push(slot.name + ' +' + st[k] + statUnit(k));
      });
    });
    if (isClassWeapon(wornWeapon)){
      (contrib.atk = contrib.atk || []).push('專屬武器類別 +8%');
      if (gearStyle(wornWeapon).id === chosenStyle().id)
        contrib.atk.push('同流派「' + chosenStyle().name + '」 +6%');
    }
    function row(k, name, valueHTML, barVal, contribText){
      var d = pendingDeltas && pendingDeltas[k];
      var chip = d ? '<span class="deltaChip ' + (d > 0 ? 'up' : 'down') + '">' +
        (d > 0 ? '▲ +' + d : '▼ ' + d) + statUnit(k) + '</span>' : '';
      var pct = clamp(barVal / STAT_CAP[k] * 100, 0, 100);
      return '<div class="statRow' + (d ? ' changed' : '') + '">' +
        '<div class="srTop"><span class="srName">' + name + '</span>' +
        '<span class="srVal">' + valueHTML + chip + '</span></div>' +
        '<div class="statBar"><i style="width:' + pct + '%"></i></div>' +
        '<div class="srContrib">' + contribText + '</div></div>';
    }
    function fromGear(k){
      return contrib[k] ? '裝備：' + contrib[k].join(' · ') : '裝備：—';
    }
    var armorPct = Math.round(clamp(cls.armor + (b.armor + gb.armor + cb.armor) / 100, 0, 0.6) * 100);
    return '<h4>總能力 · ' + cls.name + ' · 裝備總評分 ' + totalGearScore() +
      ' · 完整度 ' + equippedCount() + ' / 5</h4>' +
      '<div class="tpSub">大數字＝進場實際能力；小字＝來源拆分。換裝後即時更新。</div>' +
      row('atk', '攻擊', '+' + (b.atk+gb.atk+cb.atk) + '% <small>倍率 ×' + (1 + (b.atk+gb.atk+cb.atk) / 100).toFixed(2) + (gb.atk ? ' · 幫派 +' + gb.atk + '%' : '') + '</small>', b.atk+gb.atk, fromGear('atk')) +
      row('hp', '生命上限', String(cls.hp + b.hp + gb.hp + cb.hp) + ' <small>職業 ' + cls.hp + ' + 裝備 ' + b.hp + (gb.hp ? ' + 幫派 ' + gb.hp : '') + '</small>', b.hp+gb.hp, fromGear('hp')) +
      row('armor', '減傷', armorPct + '% <small>職業 ' + Math.round(cls.armor * 100) + '% + 裝備 ' + b.armor + '%' + (gb.armor ? ' + 幫派 ' + gb.armor + '%' : '') + '</small>', b.armor+gb.armor+cb.armor, fromGear('armor')) +
      '<div class="statRow"><div class="srTop"><span class="srName">護盾</span>' +
        '<span class="srVal">' + (cls.shield + gb.shield + cb.shield) + ' <small>職業 ' + cls.shield + (gb.shield ? ' + 幫派 ' + gb.shield : '') + '</small></span></div>' +
        '<div class="srContrib">來源：職業被動 · 幫派 · 局內「奈米壁壘」</div></div>' +
      row('crit', '暴擊率', (8 + b.crit + gb.crit + cb.crit) + '% <small>基礎 8% + 裝備 ' + b.crit + '%' + (gb.crit ? ' + 幫派 ' + gb.crit + '%' : '') + '</small>', b.crit+gb.crit+cb.crit, fromGear('crit')) +
      row('speed', '移速', String(Math.round(cls.speed * (1 + (b.speed+gb.speed+cb.speed) / 100))) +
        ' <small>職業 ' + cls.speed + ' · 裝備 +' + b.speed + '%' + (gb.speed ? ' · 幫派 +' + gb.speed + '%' : '') + '</small>', b.speed+gb.speed+cb.speed, fromGear('speed')) +
      row('xp', '經驗值', '+' + (b.xp+gb.xp) + '% <small>職業倍率 ×' + cls.xpMult.toFixed(2) + (gb.xp ? ' · 幫派 +' + gb.xp + '%' : '') + '</small>', b.xp+gb.xp, fromGear('xp')) +
      row('psychRes', '暴走充能', '+' + (b.psychRes+gb.psychRes+cb.psychRes) + '% <small>精神病值累積加快' + (gb.psychRes ? ' · 幫派 +' + gb.psychRes + '%' : '') + '</small>', b.psychRes+gb.psychRes+cb.psychRes, fromGear('psychRes')) + '<div class="tpSub" style="margin-top:8px">' + coreLine + '</div>' +
      (guildName ? '<div class="tpSub" style="margin-top:8px">幫派：「' + guildName + '」Lv.' + guildProg(meta.guild.id).level + ' 加成已計入</div>' : '');
  }
  /* home loadout (gear page) + equipped strip (backpack page);
     stat totals render on the character page only */
  function renderUnlocks(){
    var el = $('unlockList'); if (!el) return;
    var unlocks = [
      [2,'街頭 Lv.2 — 起始P幣 +10，結算聲望 +10%'],
      [2,'街頭 Lv.2 — 史詩裝備開始掉落（保底 12 件必出）'],
      [4,'街頭 Lv.4 — 起始多帶一項隨機技能'],
      [4,'街頭 Lv.4 — 傳說裝備開始掉落（保底 40 件必出）'],
      [8,'街頭 Lv.8 — 菁英更頻繁，掉落更好'],
      [2,'街頭 Lv.2 — 核心「不死核心」解鎖'],
      [3,'街頭 Lv.3 — 核心「疾風」「刀氣」解鎖'],
      [4,'街頭 Lv.4 — 核心「弱點」「黑牆」解鎖'],
      [5,'街頭 Lv.5 — 核心「充能」「堡壘」解鎖'],
      [6,'街頭 Lv.6 — 核心「緩時」解鎖：緩時充能更快、延長'],
      [7,'街頭 Lv.7 — 核心「狂化」解鎖：暴走延長']
    ];
    el.innerHTML = unlocks.map(function(u){
      var done = meta.streetLevel >= u[0];
      return '<li class="' + (done?'done':'') + '">' + (done?'✓ ':'◇ ') + u[1] + '</li>';
    }).join('');
  }
  function renderLoadout(){
    var home = $('homeLoadout');
    if (home){
      var miss = missingSlots();
      home.innerHTML =
        '<div class="loadoutHead"><span class="lhTitle">目前裝備 ' + equippedCount() + ' / 5</span>' +
        '<span class="lhMeta">總評分 ' + totalGearScore() + ' · ' +
        (miss.length
          ? '<span class="missingTag">缺：' + miss.map(function(s){ return s.name; }).join('、') + '</span>'
          : '<span class="fullTag">五欄位已裝滿</span>') +
        ' · 點欄位開背包</span></div>' +
        '<div class="homeTiles"><div class="charTile">' + dollCenterHTML(true) + '</div>' +
        SLOTS.map(function(slot){ return slotTileHTML(slot, false); }).join('') +
        '<div class="scoreTile homeScore"><div class="scCap">裝備總評分</div>' +
        '<div class="scNum">' + totalGearScore() + '</div>' +
        '<div class="scMeta">完整度 ' + equippedCount() + ' / 5</div></div></div>';
      paintGearIcons(home);
    }
    var doll = $('equipDoll');
    if (doll){
      doll.innerHTML = '<div class="charTile">' + dollCenterHTML(true) + '</div>' +
        SLOTS.map(function(slot){ return slotTileHTML(slot, true); }).join('');
      paintGearIcons(doll);
      var wm = $('wornMeta');
      if (wm) wm.textContent = '完整度 ' + equippedCount() + ' / 5 · 總評分 ' +
        totalGearScore() + ' · 點欄位篩選背包';
    }
    var totals = $('charTotals');
    if (totals) totals.innerHTML = totalsHTML();
    renderUnlocks();
    drawDollCanvases();
    if (typeof drawPortraits === 'function') drawPortraits();
    if (typeof renderWeaponPick === 'function') renderWeaponPick();
  }
  var UPGRADE_MULT = { common:1, rare:1.5, epic:2.2, legendary:3.2 };
  function upgradeCostAt(rarity, lv){ /* cost lv -> lv+1 */
    return cheatFree(Math.round((8 + lv*lv*1.6) * UPGRADE_MULT[rarity]));
  }
  function upgradeCost(g){ return upgradeCostAt(g.rarity, g.level); }
  function upgradeCostN(g, n){
    var total = 0;
    for (var lv = g.level; lv < Math.min(10, g.level + n); lv++)
      total += upgradeCostAt(g.rarity, lv);
    return total;
  }
  function upgradeInvested(g){
    var total = 0;
    for (var lv = 1; lv < g.level; lv++) total += upgradeCostAt(g.rarity, lv);
    return total;
  }
  function dismantleValue(g){
    var base = { common:10, rare:18, epic:32, legendary:55 }[g.rarity];
    return base + g.level*4 + Math.round(upgradeInvested(g) * 0.35);
  }
  function rarityWeights(){
    var lv = meta.streetLevel;
    return [['common',52],['rare',32],
      ['epic', lv>=2 ? 7 + Math.min(7,(lv-2)*0.8) : 0],
      ['legendary', lv>=4 ? 1.2 + Math.min(3.3,(lv-4)*0.45) : 0]];
  }
  function dropRatesText(){
    var w = rarityWeights(), total = w.reduce(function(s,x){ return s+x[1]; },0);
    return w.map(function(x){
      return '<span style="color:' + RARITIES[x[0]].color + '">' + RARITIES[x[0]].name +
        ' ' + (x[1]/total*100).toFixed(1) + '%</span>';
    }).join(' · ');
  }
  function rollRarity(minRarity){
    var weights = rarityWeights();
    var total = weights.reduce(function(s,w){ return s+w[1]; },0);
    var roll = Math.random()*total, out = 'common';
    for (var i=0;i<weights.length;i++){ roll -= weights[i][1]; if (roll<=0){ out = weights[i][0]; break; } }
    if (minRarity && RARITY_ORDER[out] < RARITY_ORDER[minRarity]) out = minRarity;
    return out;
  }
  function ensurePity(){
    if (!meta.pity || typeof meta.pity !== 'object') meta.pity = { epic:0, leg:0 };
    return meta.pity;
  }
  function weakestSlot(){
    var worst = SLOTS[0].id, worstScore = Infinity;
    SLOTS.forEach(function(slot){
      var sc = gearScore(gearById(meta.equipped[slot.id]));
      if (sc < worstScore){ worstScore = sc; worst = slot.id; }
    });
    return worst;
  }
  function addGearDrop(minRarity){
    var pity = ensurePity();
    var rarity = rollRarity(minRarity);
    /* pity: 12 drops without epic+ forces epic, 40 without legendary
       forces legendary — farming always moves toward the next good piece */
    if (pity.leg >= 39 && RARITY_ORDER[rarity] < 4) rarity = 'legendary';
    else if (pity.epic >= 11 && RARITY_ORDER[rarity] < 3) rarity = 'epic';
    if (RARITY_ORDER[rarity] >= 3) pity.epic = 0; else pity.epic++;
    if (rarity === 'legendary') pity.leg = 0; else pity.leg++;
    /* 45% the drop targets your weakest slot, so upgrades keep coming */
    var slotId = Math.random() < 0.45 ? weakestSlot()
      : SLOTS[Math.floor(rand(0,SLOTS.length))].id;
    var g = makeGear(slotId, rarity);
    g.isNew = true;
    ensureProfile();
    if (g.rarity === 'legendary') meta.stats.legendaryGot++;
    if (meta.inventory.length >= INV_CAP){
      /* full bag: sacrifice the weakest unlocked spare instead of
         silently converting a good new drop into parts */
      var victim = null;
      meta.inventory.forEach(function(x){
        if (x.lock || meta.equipped[x.slot] === x.id) return;
        if (gearScore(x) >= gearScore(g)) return;
        if (!victim || gearScore(x) < gearScore(victim)) victim = x;
      });
      if (victim){
        var freedParts = dismantleValue(victim);
        meta.inventory = meta.inventory.filter(function(x){ return x.id !== victim.id; });
        meta.parts += freedParts;
        meta.inventory.push(g); saveMeta();
        return { gear:g, autoParts:0, freed:victim.name, freedParts:freedParts };
      }
      meta.parts += dismantleValue(g); saveMeta();
      return { gear:g, autoParts:dismantleValue(g) };
    }
    meta.inventory.push(g); saveMeta();
    return { gear:g, autoParts:0 };
  }
  function updateStreetUI(){
    var need = streetXpNext(meta.streetLevel);
    var pct = clamp(meta.streetXp/need*100,0,100) + '%';
    var line = '街頭聲望 ' + Math.floor(meta.streetXp) + ' / ' + need + ' · 再 ' + Math.max(0, need-Math.floor(meta.streetXp)) + ' 升級';
    $('streetLvText').textContent = String(meta.streetLevel);
    $('streetBarFill').style.width = pct;
    $('streetMetaText').textContent = line;
    $('partsText').textContent = 'P幣 ' + partsLabel();
    if ($('equipParts')) $('equipParts').textContent = 'P幣 ' + partsLabel();
    $('streetHudText').textContent = 'Lv.' + meta.streetLevel;
    if ($('shardText')) $('shardText').textContent = '核心碎片 ' + meta.core.shards;
    renderProfile();
    renderStageGrid();
    renderGuildHome();
    renderLoadout();
    paintSkillIcons($('startOverlay'));
    paintSkillIcons($('equipOverlay'));
  }
  function statsChipsHTML(g){
    var st = effectiveStats(g);
    return '<div class="statChips">' + Object.keys(st).map(function(k){
      return '<span class="statChip">' + STAT_LABEL[k] + ' <b>+' + fmtNum(st[k]) + (k==='hp'?'':'%') + '</b></span>';
    }).join('') + '</div>';
  }
  function upgradePreviewHTML(g){
    if (g.level >= 10)
      return '<div class="upgradePreview">已達強化上限 Lv.10（里程碑加成全開）· 已投入 ' +
        upgradeInvested(g) + ' P幣，分解返還 35%</div>';
    var now = effectiveStats(g), f = upgradeFactor(g.level + 1), parts = [];
    Object.keys(g.stats).forEach(function(k){
      var next = Math.round(g.stats[k] * f * 2) / 2;
      parts.push(STAT_LABEL[k] + ' +' + fmtNum(now[k]) + statUnit(k) +
        ' → <b>+' + fmtNum(next) + statUnit(k) + '</b>');
    });
    var mile = g.level + 1 === 5 ? ' · ★ Lv.5 里程碑：全屬性額外 +10%'
      : g.level + 1 === 10 ? ' · ★ Lv.10 里程碑：全屬性額外 +25%'
      : ' · 里程碑 Lv.5 +10% / Lv.10 +25%';
    return '<div class="upgradePreview">強化 Lv.' + (g.level + 1) + ' 後：' +
      parts.join(' · ') + mile + '</div>';
  }
  function qualityGrade(g){
    if (g.q == null) return null;
    return g.q >= 0.85 ? 'S' : g.q >= 0.65 ? 'A' : g.q >= 0.4 ? 'B' : 'C';
  }
  function mainStatHTML(g){
    var st = effectiveStats(g), best = null, bestW = -1;
    Object.keys(st).forEach(function(k){
      var w = st[k] * (STAT_WEIGHT[k] || 1);
      if (w > bestW){ bestW = w; best = k; }
    });
    return best ? STAT_LABEL[best] + ' <b>+' + fmtNum(st[best]) + statUnit(best) + '</b>' : '';
  }
  /* ---------- backpack grid: one glance per cell ---------- */
  function cellDeltaHTML(g){
    if (meta.equipped[g.slot] === g.id)
      return '<div class="cellDelta worn">✓ 穿戴中</div>';
    var c = compareGear(g);
    if (!c.cur)
      return '<div class="cellDelta up">▲ +' + c.scoreNew + ' 可裝</div>';
    if (c.scoreDiff > 0)
      return '<div class="cellDelta up">▲ +' + c.scoreDiff + ' 更強</div>';
    if (c.scoreDiff < 0)
      return '<div class="cellDelta down">▼ ' + c.scoreDiff + ' 更弱</div>';
    return '<div class="cellDelta same">＝ 相同</div>';
  }
  function invCellHTML(g){
    var r = RARITIES[g.rarity], equipped = meta.equipped[g.slot] === g.id;
    var label = g.name + '，' + r.name + '，' + slotName(g.slot) + '，強化 ' + g.level +
      '，評分 ' + gearScore(g) + (equipped ? '，目前穿戴中' : '') + '。點選看詳細與比較。';
    var qg = qualityGrade(g);
    return '<button type="button" class="invCell rarity-' + g.rarity +
      (equipped ? ' isEquipped' : '') + (invSelectedId === g.id ? ' selected' : '') +
      '" style="--rc:' + r.color + ';--sc:' + SLOT_COLOR[g.slot] + '"' +
      ' data-inv-cell="' + g.id + '" aria-label="' + label + '" aria-pressed="' +
      (invSelectedId === g.id) + '">' +
      '<span class="cellTop"><span class="slotTag">' + SLOT_SHORT[g.slot] + '</span>' +
      '<span class="rarityCorner">' + RARITY_SHORT[g.rarity] + '</span></span>' +
      (equipped ? '<span class="equippedBanner">✓ 已裝備</span>' : '') +
      (g.isNew && !equipped ? '<span class="newBadge">NEW</span>' : '') +
      gearIconHTML(g, 'cellIcon', 96) +
      '<span class="rarityPips">' + '◆'.repeat(RARITY_ORDER[g.rarity]) + '</span>' +
      '<span class="cellName">' + (g.lock ? '🔒 ' : '') + escHtml(g.name) + '</span>' +
      '<span class="cellMain">' + mainStatHTML(g) + '</span>' +
      '<span class="cellMeta"><span>Lv.' + g.level +
      (qg ? ' <span class="qTag q' + qg + '">' + qg + '</span>' : '') + '</span>' +
      '<span>評分 <span class="cmScore">' + gearScore(g) + '</span></span></span>' +
      cellDeltaHTML(g) +
      '</button>';
  }
  function emptySlotHTML(){
    return '<div class="invCell emptySlot" aria-hidden="true"><span class="emptyMark">空</span></div>';
  }
  function sortInventory(list){
    return list.slice().sort(function(x, y){
      var ex = meta.equipped[x.slot] === x.id ? 1 : 0, ey = meta.equipped[y.slot] === y.id ? 1 : 0;
      if (ey !== ex) return ey - ex;                 /* worn pieces first, always findable */
      if (invSort === 'score')
        return (gearScore(y) - gearScore(x)) || (RARITY_ORDER[y.rarity] - RARITY_ORDER[x.rarity]);
      if (invSort === 'level')
        return (y.level - x.level) || (gearScore(y) - gearScore(x));
      if (invSort === 'quality')
        return ((y.q || 0) - (x.q || 0)) || (gearScore(y) - gearScore(x));
      if (invSort === 'new')
        return ((y.t || 0) - (x.t || 0)) || (gearScore(y) - gearScore(x));
      return (RARITY_ORDER[y.rarity] - RARITY_ORDER[x.rarity]) ||
        (gearScore(y) - gearScore(x)) || (y.level - x.level);
    });
  }
  function bulkCandidates(maxRarity){
    return meta.inventory.filter(function(g){
      return RARITY_ORDER[g.rarity] <= RARITY_ORDER[maxRarity] &&
        !g.lock && g.level < 5 &&                   /* locked / invested pieces are safe */
        meta.equipped[g.slot] !== g.id;             /* never dismantle what is worn */
    });
  }
  /* smart cleanup: spares clearly weaker than what is worn in that slot */
  function smartCandidates(){
    return meta.inventory.filter(function(g){
      if (g.lock || g.level > 3 || g.rarity === 'legendary') return false;
      if (meta.equipped[g.slot] === g.id) return false;
      var cur = gearById(meta.equipped[g.slot]);
      return cur && gearScore(g) < gearScore(cur) * 0.92;
    });
  }
  function autoEquipBest(){
    var changed = 0;
    SLOTS.forEach(function(slot){
      var best = null;
      meta.inventory.forEach(function(g){
        if (g.slot !== slot.id) return;
        if (!best || gearScore(g) > gearScore(best)) best = g;
      });
      if (best && meta.equipped[slot.id] !== best.id &&
          gearScore(best) > gearScore(gearById(meta.equipped[slot.id]))){
        meta.equipped[slot.id] = best.id; changed++;
      }
    });
    return changed;
  }
  function renderInvLegend(){
    var counts = { common:0, rare:0, epic:0, legendary:0 };
    meta.inventory.forEach(function(g){ counts[g.rarity]++; });
    $('invLegend').innerHTML = '<span class="lgCap">稀有度</span>' +
      ['common','rare','epic','legendary'].map(function(k){
        return '<span class="lgItem" style="--rc:' + RARITIES[k].color + '"><i></i>' +
          RARITIES[k].name + ' <b>' + counts[k] + '</b></span>';
      }).join('') +
      '<span class="lgCap2">背包 ' + meta.inventory.length + ' / ' + INV_CAP + '</span>' +
      '<div class="dropRates" style="flex-basis:100%">一般掉落率（街頭 Lv.' + meta.streetLevel +
      '）：' + dropRatesText() + ' · 菁英 68% 掉稀有以上、Boss 必掉史詩以上' +
      ' · <b>保底</b>：史詩 ' + ensurePity().epic + '/12 · 傳說 ' + ensurePity().leg + '/40' +
      '（12 件沒出史詩、40 件沒出傳說，下件必出）</div>';
  }
  function renderInvFilters(){
    var chips = [{ id:'all', name:'全部' }].concat(SLOTS.map(function(s){
      return { id:s.id, name:SLOT_SHORT[s.id] };
    }));
    $('invFilters').innerHTML = chips.map(function(ch){
      var n = ch.id === 'all' ? meta.inventory.length
        : meta.inventory.filter(function(g){ return g.slot === ch.id; }).length;
      var style = ch.id === 'all' ? '' : ' style="--sc:' + SLOT_COLOR[ch.id] + '"';
      var dot = ch.id === 'all' ? '' : '<span class="slotDot"></span>';
      return '<button type="button" class="filterChip' + (invFilter === ch.id ? ' on' : '') +
        '"' + style + ' data-inv-filter="' + ch.id + '" aria-pressed="' + (invFilter === ch.id) + '">' +
        dot + ch.name + ' <span class="fcCount">' + n + '</span></button>';
    }).join('') +
      '<button type="button" class="filterChip' + (invStrongOnly ? ' on' : '') +
      '" data-inv-strong aria-pressed="' + invStrongOnly + '">▲ 只看更強</button>';
    document.querySelectorAll('[data-inv-sort]').forEach(function(b){
      var on = b.getAttribute('data-inv-sort') === invSort;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    var smart = smartCandidates();
    var smartParts = smart.reduce(function(s, g){ return s + dismantleValue(g); }, 0);
    $('invBulk').innerHTML = '<span class="tgCap">整理</span>' +
      '<button type="button" class="bulkBtn" data-autoequip>⚙ 一鍵裝最強</button>' +
      '<button type="button" class="bulkBtn' + (bulkArm === 'smart' ? ' armed' : '') +
      '" data-smartclean' + (smart.length ? '' : ' disabled') + '>' +
      (bulkArm === 'smart'
        ? '確定清理 ' + smart.length + ' 件弱裝換 ' + smartParts + ' P幣？再點一次'
        : '清理弱裝 <span class="fcCount">' + smart.length + ' 件 · +' + smartParts + '</span>') +
      '</button>' +
      '<span class="tgCap">一鍵分解</span>' +
      [['common','普通'],['rare','普通＋稀有']].map(function(t){
        var list = bulkCandidates(t[0]);
        var parts = list.reduce(function(s, g){ return s + dismantleValue(g); }, 0);
        var armed = bulkArm === t[0];
        return '<button type="button" class="bulkBtn' + (armed ? ' armed' : '') +
          '" data-bulk="' + t[0] + '"' + (list.length ? '' : ' disabled') + '>' +
          (armed
            ? '確定分解 ' + list.length + ' 件換 ' + parts + ' P幣？再點一次'
            : '分解' + t[1] + ' <span class="fcCount">' + list.length + ' 件 · +' + parts + '</span>') +
          '</button>';
      }).join('');
  }
  /* detail sheet for the tapped cell */
  function renderInvDetail(){
    var sheet = $('invDetail'), section = $('invSection');
    var g = invSelectedId ? gearById(invSelectedId) : null;
    if (!g){
      sheet.className = ''; sheet.innerHTML = '';
      if (section) section.classList.remove('sheetOpen');
      return;
    }
    var r = RARITIES[g.rarity], equipped = meta.equipped[g.slot] === g.id, cost = upgradeCost(g);
    sheet.style.setProperty('--rc', r.color);
    sheet.className = 'open';
    if (section) section.classList.add('sheetOpen');
    sheet.innerHTML =
      '<div class="sheetGrip" aria-hidden="true"></div>' +
      '<div class="detailTop"><div class="detailIconWrap">' + gearIconHTML(g, 'detailIcon', 112) + '</div>' +
      '<div class="detailMain"><div class="detailTags">' +
        '<span class="slotTag" style="--sc:' + SLOT_COLOR[g.slot] + ';background:' + SLOT_COLOR[g.slot] + '">' +
          SLOT_SHORT[g.slot] + ' · ' + slotName(g.slot) + '</span>' +
        '<span class="rarityTag" style="--rc:' + r.color + ';background:' + r.color + '">' + r.name + '</span>' +
        (equipped ? '<span class="recTag good">✓ 已裝備 · 穿戴中</span>' : '') +
        weaponTagHTML(g) + armTagHTML(g) +
      '</div>' +
      '<div class="detailName">' + escHtml(g.name) + '</div>' +
      '<div class="detailSub">強化 Lv.' + g.level + '/10 · 評分 <b>' + gearScore(g) + '</b>' +
        (qualityGrade(g) ? ' · 品質 <b>' + qualityGrade(g) + '</b>（數值 roll ' +
          Math.round((g.q || 0)*100) + '%）' : '') +
        ' · 分解 +' + dismantleValue(g) + ' P幣' +
        (g.level > 1 ? '（含強化返還 ' + Math.round(upgradeInvested(g)*0.35) + '）' : '') +
        (g.lock ? ' · 🔒 已鎖定' : '') + '</div>' +
      statsChipsHTML(g) +
      '</div>' +
      '<button type="button" class="detailClose" data-inv-close aria-label="關閉裝備詳細">✕ <span>關閉</span></button></div>' +
      (equipped
        ? '<div class="compareBox"><div class="cbHead"><span>穿戴中 · 能力已計入角色數值</span>' +
          '<span class="recTag good">穿戴中</span></div></div>'
        : compareBoxHTML(g)) +
      upgradePreviewHTML(g) +
      '<div class="gearBtns">' +
        (!equipped ? '<button type="button" class="gearBtn" data-act="equip" data-id="' + g.id + '">裝備上身</button>'
                    : '<button type="button" class="gearBtn ghost" data-act="unequip" data-id="' + g.id + '">卸下</button>') +
        '<button type="button" class="gearBtn ghost" data-act="upgrade" data-id="' + g.id + '"' +
          (g.level >= 10 || meta.parts < cost ? ' disabled' : '') + '>▲ 強化 · ' + cost + ' P幣' +
          (g.level < 10 && meta.parts < cost ? '（P幣不足）' : '') + '</button>' +
        (g.level < 10
          ? '<button type="button" class="gearBtn ghost" data-act="upgrade5" data-id="' + g.id + '"' +
            (meta.parts < cost ? ' disabled' : '') + '>▲▲ 連升至 Lv.' +
            Math.min(10, g.level + 5) + ' · ' + upgradeCostN(g, 5) + ' P幣</button>' : '') +
        '<button type="button" class="gearBtn ghost" data-act="lock" data-id="' + g.id + '">' +
          (g.lock ? '🔓 解除鎖定' : '🔒 鎖定保護') + '</button>' +
        '<button type="button" class="gearBtn danger" data-act="dismantle" data-id="' + g.id + '"' +
          (g.lock ? ' disabled' : '') + '>分解 +' + dismantleValue(g) + ' P幣' +
          (g.lock ? '（先解鎖）' : '') + '</button>' +
      '</div>' +
      (invDetailMsg ? '<div class="detailMsg" role="status">' + invDetailMsg + '</div>' : '');
    paintGearIcons(sheet);
  }
  function closeInvDetail(){
    invSelectedId = null; invDetailMsg = '';
    renderInvDetail();
    document.querySelectorAll('.invCell.selected').forEach(function(c){
      c.classList.remove('selected'); c.setAttribute('aria-pressed', 'false');
    });
  }
  function renderEquip(msg){
    updateStreetUI();           /* also re-renders doll + totals, consuming pendingDeltas */
    pendingDeltas = null;
    pendingSlotFlash = null;
    $('equipMsg').textContent = msg || '';
    if (invSelectedId && !gearById(invSelectedId)){ invSelectedId = null; invDetailMsg = ''; }
    if (invSelectedId && invFilter !== 'all' &&
        gearById(invSelectedId).slot !== invFilter){ invSelectedId = null; invDetailMsg = ''; }
    renderInvLegend();
    renderInvFilters();
    var inv = sortInventory(meta.inventory);
    var shown = invFilter === 'all' ? inv : inv.filter(function(g){ return g.slot === invFilter; });
    if (invStrongOnly) shown = shown.filter(function(g){
      if (meta.equipped[g.slot] === g.id) return true;
      return gearScore(g) > gearScore(gearById(meta.equipped[g.slot]));
    });
    /* fill the grid out with textured empty slots so the bag reads as a bag */
    var target = Math.max(24, Math.ceil((shown.length + 1) / 6) * 6);
    var cells = shown.map(function(g){ return invCellHTML(g); }).join('');
    for (var i = shown.length; i < target; i++) cells += emptySlotHTML();
    $('invGrid').innerHTML = cells;
    if (!shown.length){
      var note = invStrongOnly
        ? '沒有比目前穿戴更強的裝備 — 打更高難度或強化現有裝備。'
        : invFilter !== 'all'
        ? '還沒有「' + slotName(invFilter) + '」裝備 — 菁英 / Boss / 結算掉落，結算保證一件。'
        : '背包是空的 — 打一局，菁英 / Boss / 結算掉裝備。';
      $('invEmptyNote').innerHTML = '<div class="invEmptyNote">' + note + '</div>';
    } else {
      $('invEmptyNote').innerHTML = '';
    }
    if ($('invHead')) $('invHead').innerHTML = '背包 <small>' + inv.length + ' 件' +
      (invFilter === 'all' ? '' : ' · 只看「' + SLOT_SHORT[invFilter] + '」') +
      ' · 點格看詳情，▲更強 ▼更弱</small>';
    renderInvDetail();
    paintGearIcons($('equipOverlay'));
  }
  /* ---------- guild UI: badges, avatars, page rendering, actions ---------- */
  var BADGE_MAPS = {
    sakura:{ pal:{P:'#a83a5c',p:'#e8c8d4',W:'#f4f4ec',K:'#060608'}, rows:[
      '....PP....','...PppP...','..PpWWpP..','.PpWKKWpP.','PPWK..KWPP',
      '.PpWKKWpP.','..PpWWpP..','...PppP...','....PP....','..P....P..'] },
    eye:{ pal:{G:'#00c8d8',g:'#0e2a30',W:'#f4f4ec',K:'#060608'}, rows:[
      '..GGGGGG..','.G......G.','G..GGGG..G','G.GWWWWG.G','G.GWKKWG.G',
      'G.GWKKWG.G','G.GWWWWG.G','G..GGGG..G','.G......G.','..GGGGGG..'] },
    claw:{ pal:{Y:'#fcee0a',y:'#ff003c',W:'#f4f4ec',K:'#060608'}, rows:[
      '.YY..YY...','.YY..YY.YY','.YW..YW.YW','.yY..yY.yY','..yY..yY..',
      '..yY...yY.','...yY...yY','...yY....Y','....yY....','....yY....'] }
  };
  function paintBadge(cv, kind){
    var map = BADGE_MAPS[kind]; if (!map || !cv) return;
    var c = cv.getContext('2d'); c.imageSmoothingEnabled = false;
    c.fillStyle = '#0a0c10'; c.fillRect(0, 0, cv.width, cv.height);
    c.fillStyle = '#14171e';
    var cell0 = Math.max(4, Math.floor(cv.width / 12));
    for (var by = 0; by < cv.height; by += cell0) for (var bx = 0; bx < cv.width; bx += cell0)
      if (((bx/cell0) + (by/cell0)) % 2 === 0) c.fillRect(bx, by, cell0, cell0);
    var cell = Math.floor(Math.min(cv.width, cv.height) / 10);
    var ox = Math.floor((cv.width - cell*10)/2), oy = Math.floor((cv.height - cell*10)/2);
    map.rows.forEach(function(row, y){
      for (var x = 0; x < row.length; x++){
        var col = map.pal[row.charAt(x)];
        if (col){ c.fillStyle = col; c.fillRect(ox + x*cell, oy + y*cell, cell, cell); }
      }
    });
    c.strokeStyle = '#060608'; c.lineWidth = 4; c.strokeRect(2, 2, cv.width-4, cv.height-4);
  }
  /* guild member 大頭貼: every member gets their own portrait — hair
     style/colour, skin, gang backdrop and a signature trait (scar,
     goggles, headset, beard...) drawn per member id, so no two cards
     share a face. (Was: head crops of one enemy sheet per gang.) */
  var MEMBER_TRAITS = {
    sakura_rin:'eyeCover', sakura_ken:'scar', sakura_yuki:'earring',
    sakura_old:'beardGlasses',
    deep_mother:'mask', deep_zero:'headset', deep_mira:'crossClip',
    deep_echo:'shades',
    beast_boss:'wide', beast_ada:'goggles', beast_mei:'headband',
    beast_stone:'stubble'
  };
  var MEMBER_BG = { sakura:'#2a1220', deep:'#0a2230', beast:'#2c1214' };
  var MEMBER_JACKET = { sakura:'#3a2432', deep:'#16303a', beast:'#3d2a20' };
  function paintAvatar(cv, m){
    if (!cv) return;
    paintAvatarPixel(cv, m);
  }
  function paintAvatarPixel(cv, m){
    if (!cv) return;
    var c = cv.getContext('2d'); c.imageSmoothingEnabled = false;
    var u = cv.width / 16; /* 16x16 pixel portrait */
    function px(x, y, w, h, col){ c.fillStyle = col; c.fillRect(Math.round(x*u), Math.round(y*u), Math.ceil(w*u), Math.ceil(h*u)); }
    var gang = String(m.id).split('_')[0];
    px(0,0,16,16,MEMBER_BG[gang] || '#0a0c10');
    for (var by=0;by<16;by+=2) for (var bx=0;bx<16;bx+=2)
      if (((bx/2)+(by/2))%2===0) px(bx,by,2,2,'rgba(255,255,255,.05)');
    px(0,14,7,2,m.accent); px(12,0,4,2,m.accent);
    /* shoulders / jacket with thick outline, gang-tinted */
    px(1,11,14,5,'#060608'); px(2,12,12,4,MEMBER_JACKET[gang] || '#1c2028');
    px(7,12,2,4,m.accent); px(2,12,12,1,'rgba(255,255,255,.22)');
    /* angular face */
    px(4,3,8,8,'#060608'); px(5,4,6,6,m.skin); px(6,10,4,1,m.skin);
    px(9,5,2,5,'rgba(0,0,0,.18)');
    px(5,6,2,1,'#060608'); px(9,6,2,1,'#060608');          /* angled brows */
    px(6,7,1,1,'#14161f'); px(9,7,1,1,m.accent);           /* implant eye */
    px(7,9,2,1,'#6e3a2a');
    /* hair by style */
    if (m.hairStyle === 'long'){ px(3,1,10,4,m.hair); px(3,4,2,9,m.hair); px(11,4,2,9,m.hair); px(5,2,1,5,m.accent); }
    else if (m.hairStyle === 'bob'){ px(3,1,10,4,m.hair); px(3,4,2,6,m.hair); px(11,4,2,6,m.hair); }
    else if (m.hairStyle === 'spike'){ px(5,0,2,4,m.hair); px(8,0,2,4,m.hair); px(11,1,1,3,m.hair); px(4,3,8,2,m.hair); }
    else if (m.hairStyle === 'mohawk'){ px(7,0,2,5,m.hair); px(4,3,8,1,m.hair); }
    else if (m.hairStyle === 'hood'){ px(2,0,12,4,m.hair); px(2,3,2,10,m.hair); px(12,3,2,10,m.hair); px(7,0,2,1,m.accent); }
    else { px(5,3,6,1,'#f6c491'); px(4,4,1,2,m.skin); px(11,4,1,2,m.skin); } /* bald shine */
    /* implant line */
    px(10,8,1,3,m.accent);
    /* signature trait: what makes this member recognisable at a glance */
    var trait = MEMBER_TRAITS[m.id];
    if (trait === 'eyeCover'){ px(4,3,5,5,m.hair); px(4,7,4,2,m.hair); px(5,4,1,4,'#a85a7d'); }
    else if (trait === 'scar'){ px(5,5,1,4,'#e8c8b8'); px(6,7,1,2,'#e8c8b8'); }
    else if (trait === 'earring'){ px(3,9,1,2,'#fcee0a'); px(12,9,1,2,'#fcee0a'); px(6,9,4,1,'#d84a7d'); }
    else if (trait === 'beardGlasses'){ px(5,9,6,3,'#8a94a2'); px(6,9,4,1,'#6e3a2a');
      px(5,6,2,2,'#0a0c10'); px(9,6,2,2,'#0a0c10'); px(6,7,1,1,'#7df3ff'); px(10,7,1,1,'#7df3ff'); px(7,6,2,1,'#c8ccd2'); }
    else if (trait === 'mask'){ px(5,8,6,3,'#10222c'); px(5,8,6,1,m.accent); px(7,9,2,1,'#7df3ff'); }
    else if (trait === 'headset'){ px(3,4,2,5,'#0a0c10'); px(11,4,2,5,'#0a0c10');
      px(3,5,2,2,m.accent); px(11,5,2,2,m.accent); px(11,9,3,1,'#0a0c10'); px(10,10,2,1,m.accent); }
    else if (trait === 'crossClip'){ px(10,3,1,3,'#39d98a'); px(9,4,3,1,'#39d98a'); px(6,9,4,1,'#b04a6e'); }
    else if (trait === 'shades'){ px(4,6,8,2,'#060608'); px(5,6,2,1,'#3a6a8a'); px(9,6,2,1,'#3a6a8a'); }
    else if (trait === 'wide'){ px(3,4,2,7,m.skin); px(11,4,2,7,m.skin);
      px(0,11,16,5,'#060608'); px(1,12,14,4,MEMBER_JACKET.beast); px(6,11,4,2,m.skin); px(7,13,2,3,m.accent); }
    else if (trait === 'goggles'){ px(4,2,8,2,'#0a0c10'); px(5,2,2,2,'#ff9100'); px(9,2,2,2,'#ff9100'); px(7,3,2,1,'#c8ccd2'); }
    else if (trait === 'headband'){ px(4,3,8,2,m.accent); px(11,4,2,4,m.accent); px(6,9,4,1,'#d84a7d'); }
    else if (trait === 'stubble'){ px(5,9,6,2,'rgba(20,16,12,.55)'); px(5,6,2,1,'#060608'); px(9,6,2,1,'#060608'); }
    px(0,0,16,1,'#060608'); px(0,15,16,1,'#060608');
  }
  function paintGuildArt(scope){
    var root = scope || document;
    root.querySelectorAll('canvas[data-badge]').forEach(function(cv){
      paintBadge(cv, cv.getAttribute('data-badge'));
    });
    root.querySelectorAll('canvas[data-avatar]').forEach(function(cv){
      var id = cv.getAttribute('data-avatar'), found = null;
      GUILD_ORDER.forEach(function(gid){
        GUILDS[gid].members.forEach(function(m){ if (m.id === id) found = m; });
      });
      if (found) paintAvatar(cv, found);
    });
    paintGearIcons(root);
  }
  function badgeHTML(guild, size){
    return '<canvas class="gangBadge" data-badge="' + guild.badge + '" width="' + (size||76) +
      '" height="' + (size||76) + '" aria-hidden="true"></canvas>';
  }
  function cooldownLeft(){
    return Math.max(0, Math.ceil((ensureGuild().cooldownUntil - Date.now())/1000));
  }
  function renderGuildHome(){
    var el = $('guildHome'); if (!el) return;
    var g = ensureGuild();
    if (!g.id){
      var cd = cooldownLeft();
      el.innerHTML = '<canvas class="ghBadge" data-badge="eye" width="52" height="52" aria-hidden="true"></canvas>' +
        '<div class="ghMain"><div class="ghTitle">尚未加入幫派</div>' +
        '<div class="ghMeta">夜櫻會（近戰）· 深網教團（駭客/經驗）· 鋼獸幫（生命/護盾）——加入後每局結算累積貢獻與每日任務，換代幣、裝備與增益。' +
        (cd > 0 ? ' <b>冷卻中：' + cd + ' 秒後可加入</b>' : '') + '</div></div>' +
        '<span class="tokenChip">代幣 ' + g.tokens + '</span>' +
        '<button class="ghostBtn" type="button" data-gact="open">◆ 選幫派</button>';
    } else {
      var guild = GUILDS[g.id], p = guildProg(g.id), need = guildXpNext(p.level);
      var doneTasks = GUILD_TASKS.filter(function(t){
        return (g.daily.prog[t.id]||0) >= t.target && !g.daily.claimed[t.id];
      }).length;
      el.innerHTML = '<canvas class="ghBadge" data-badge="' + guild.badge + '" width="52" height="52" aria-hidden="true"></canvas>' +
        '<div class="ghMain"><div class="ghTitle">' + guild.name + ' · 幫派 Lv.' + p.level + '</div>' +
        '<div class="ghMeta">貢獻 <b>' + Math.floor(p.xp) + ' / ' + need + '</b> · ' + guild.bonusText(p.level) +
        (doneTasks ? ' · <b>有 ' + doneTasks + ' 個每日任務可領獎</b>' : ' · 每日任務進行中') +
        (g.pendingBoost ? ' · <b>下一局增益：' + BOOST_NAMES[g.pendingBoost] + '</b>' : '') + '</div></div>' +
        '<span class="tokenChip">代幣 ' + g.tokens + '</span>' +
        '<button class="ghostBtn" type="button" data-gact="open">◆ 幫派</button>';
    }
    paintGuildArt(el);
  }
  var guildLeaveArmed = false, guildLines = {};
  function renderGuild(msg){
    ensureGuild();
    var g = meta.guild, body = $('guildBody');
    if (!body) return;
    $('guildMsg').textContent = msg || '';
    var html = '';
    if (!g.id){
      var cd = cooldownLeft();
      html += '<div class="equipSection"><h3>選擇你的幫派' +
        (cd > 0 ? '（冷卻中，' + cd + ' 秒後可加入）' : '') + '</h3><div class="guildGrid">' +
        GUILD_ORDER.map(function(gid){
          var guild = GUILDS[gid], p = guildProg(gid);
          return '<div class="gangCard" style="--gc:' + guild.color + '">' + badgeHTML(guild) +
            '<div class="gangEn">' + guild.en + '</div><h3>' + guild.name + '</h3>' +
            '<div class="motto">「' + guild.motto + '」</div>' +
            '<div class="creed">' + guild.creed + '</div>' +
            '<div class="bonusBox">' + guild.bonusText(p.level) +
            (p.level > 1 ? '<br>（你在此幫派的舊進度：Lv.' + p.level + '，回歸直接恢復）' : '') + '</div>' +
            '<div class="creed">成員：' + guild.members.map(function(m){ return m.name + '（' + m.role.split(' · ')[0] + '）'; }).join('、') + '</div>' +
            '<div class="gangBtns"><button type="button" class="gearBtn" data-gact="join" data-id="' + gid + '"' +
            (cd > 0 ? ' disabled' : '') + '>' + (cd > 0 ? '冷卻中 ' + cd + ' 秒' : '加入' + guild.name) + '</button></div></div>';
        }).join('') + '</div></div>';
    } else {
      var guild = GUILDS[g.id], p = guildProg(g.id), need = guildXpNext(p.level);
      var pct = p.level >= 10 ? 100 : clamp(p.xp/need*100, 0, 100);
      html += '<div class="guildHero" style="--gc:' + guild.color + '">' + badgeHTML(guild, 84) +
        '<div class="ghInfo"><h3>' + guild.name + ' · 幫派 Lv.' + p.level + '</h3>' +
        '<div class="ghSub">「' + guild.motto + '」<br>' + guild.bonusText(p.level) +
        '<br>貢獻進度 <b>' + Math.floor(p.xp) + ' / ' + (p.level>=10 ? 'MAX' : need) + '</b> · 累計貢獻 <b>' + Math.floor(g.totalContrib||0) + '</b>' +
        ' · 代幣 <b>' + g.tokens + '</b> · ' + coinIcon() + 'P幣 <b>' + partsLabel() + '</b>' +
        (p.level < 10 ? ' · 再 ' + Math.max(0, need - Math.floor(p.xp)) + ' 貢獻升 Lv.' + (p.level+1) + '（加成提升）' : ' · 已滿級') + '</div>' +
        '<div class="guildBar"><i style="width:' + pct + '%"></i></div>' +
        (g.pendingBoost ? '<span class="boostTag">下一局增益已裝備：' + BOOST_NAMES[g.pendingBoost] + '</span>' : '') +
        '</div><div><button type="button" class="gearBtn danger" data-gact="leave">' +
        (guildLeaveArmed ? '確定退出？再按一次' : '退出幫派') + '</button>' +
        '<div class="guildNote">退出後 30 秒冷卻<br>等級與好感保留</div></div></div>';
      /* daily tasks */
      html += '<div class="equipSection"><h3>每日任務 · ' + g.daily.date + '（凌晨重置，結算自動累積）</h3><div class="taskList">' +
        GUILD_TASKS.map(function(t){
          var prog = Math.floor(g.daily.prog[t.id] || 0), done = prog >= t.target, claimed = !!g.daily.claimed[t.id];
          var reward = '代幣 +' + t.reward.tokens +
            (t.reward.parts ? ' · P幣 +' + t.reward.parts : '') +
            (t.reward.gear ? ' · ' + RARITIES[t.reward.gear].name + '裝備 ×1' : '');
          return '<div class="taskRow' + (claimed ? ' claimed' : (done ? ' done' : '')) + '">' +
            '<canvas class="tIcon" data-gear-icon="' + t.icon + '" width="44" height="44" aria-hidden="true"></canvas>' +
            '<div class="tMain"><div class="tName">' + t.name + (claimed ? ' · 已領取' : (done ? ' · 可領獎' : '')) + '</div>' +
            '<div class="tDesc">' + t.desc + ' ' + t.target + t.unit + '</div>' +
            '<div class="tBar"><i style="width:' + clamp(prog/t.target*100,0,100) + '%"></i></div></div>' +
            '<span class="tProg">' + Math.min(prog, t.target) + ' / ' + t.target + t.unit + '</span>' +
            '<span class="tReward">' + reward + '</span>' +
            '<button type="button" class="gearBtn" data-gact="claim" data-id="' + t.id + '"' +
            (done && !claimed ? '' : ' disabled') + '>' + (claimed ? '已領取' : '領取獎勵') + '</button></div>';
        }).join('') + '</div></div>';
      /* members */
      html += '<div class="equipSection"><h3>成員 · 好感度（對話 +2/日 · 送禮 ' + cheatFree(15) + ' P幣 +8/日 · 里程碑 30/60/100 有獎勵）</h3><div class="memberGrid">' +
        guild.members.map(function(m){
          var aff = clamp(Math.floor(g.affinity[m.id] || 0), 0, 100);
          var talked = !!g.talked[m.id], gifted = !!g.gifted[m.id];
          var tier = aff >= 100 ? '生死之交' : aff >= 60 ? '信賴' : aff >= 30 ? '熟識' : aff > 0 ? '點頭之交' : '陌生';
          return '<div class="memberCard" style="--gc:' + guild.color + '"><div class="memberTop">' +
            '<canvas class="memberAvatar" data-avatar="' + m.id + '" width="128" height="128" aria-hidden="true"></canvas>' +
            '<div><div class="mName">' + m.name + '</div><div class="mRole">' + m.role + '</div>' +
            '<div class="mBio">' + m.bio + '</div></div></div>' +
            '<div class="affRow"><span>好感</span><span class="affBar"><i style="width:' + aff + '%"></i></span>' +
            '<span class="affNum">' + aff + ' / 100</span><span>' + tier + '</span></div>' +
            '<div class="mBtns">' +
            '<button type="button" class="gearBtn ghost" data-gact="talk" data-id="' + m.id + '"' + (talked ? ' disabled' : '') + '>' +
            (talked ? '今日已聊' : '對話') + '</button>' +
            '<button type="button" class="gearBtn" data-gact="gift" data-id="' + m.id + '"' +
            (gifted || meta.parts < cheatFree(15) ? ' disabled' : '') + '>' +
            (gifted ? '今日已送禮' : '送禮 · ' + cheatFree(15) + ' P幣') + '</button></div>' +
            (guildLines[m.id] ? '<div class="mLine show">' + m.name + '：「' + guildLines[m.id] + '」</div>' : '') +
            '</div>';
        }).join('') + '</div></div>';
      /* shop */
      html += '<div class="equipSection"><h3>幫派商店 · 代幣 ' + g.tokens + '（每日任務賺取代幣）</h3><div class="shopGrid">' +
        GUILD_SHOP.map(function(item){
          var locked = item.needLv && p.level < item.needLv;
          var afford = g.tokens >= cheatFree(item.price);
          var boostBusy = item.boost && g.pendingBoost;
          return '<div class="shopCard' + (locked ? ' locked' : '') + '">' +
            '<canvas class="sIcon" data-gear-icon="' + item.icon + '" width="52" height="52" aria-hidden="true"></canvas>' +
            '<h4>' + item.name + '</h4><p>' + item.desc + '</p>' +
            '<div class="sFoot"><span class="sPrice">代幣 ' + cheatFree(item.price) + '</span>' +
            '<button type="button" class="gearBtn" data-gact="buy" data-id="' + item.id + '"' +
            (locked || !afford || boostBusy ? ' disabled' : '') + '>' +
            (locked ? 'Lv.' + item.needLv + ' 解鎖' : boostBusy ? '已有增益待用' : afford ? '兌換' : '代幣不足') +
            '</button></div></div>';
        }).join('') + '</div>' +
        '<p class="guildNote">其他幫派：' + GUILD_ORDER.filter(function(x){ return x !== g.id; }).map(function(x){
          return GUILDS[x].name + '（Lv.' + guildProg(x).level + '）';
        }).join('、') + '——想換幫派先退出，冷卻 30 秒後加入，舊進度保留。</p></div>';
    }
    body.innerHTML = html;
    paintGuildArt(body);
    paintSkillIcons(body);
    renderGuildHome();
  }
  function guildMemberById(id){
    var found = null;
    GUILD_ORDER.forEach(function(gid){
      GUILDS[gid].members.forEach(function(m){ if (m.id === id) found = m; });
    });
    return found;
  }
  function addAffinity(member, amount){
    var g = ensureGuild();
    var before = clamp(Math.floor(g.affinity[member.id] || 0), 0, 100);
    var after = clamp(before + amount, 0, 100);
    g.affinity[member.id] = after;
    var bonus = '';
    [30, 60, 100].forEach(function(mark){
      var key = member.id + ':' + mark;
      if (after >= mark && !g.milestones[key]){
        g.milestones[key] = true;
        if (mark === 30){ g.tokens += 30; bonus += ' 好感里程碑 30：代幣 +30。'; }
        else if (mark === 60){ meta.parts += 50; bonus += ' 好感里程碑 60：P幣 +50。'; }
        else { g.tokens += 80; var drop = addGearDrop('rare');
          bonus += ' 好感滿格：代幣 +80，' + member.name + ' 送你「' + drop.gear.name + '」（' + RARITIES[drop.gear.rarity].name + '）。'; }
      }
    });
    return bonus;
  }
  function guildAction(act, id){
    var g = ensureGuild();
    ensureAudio();
    if (act === 'open'){ openGuild('startOverlay'); return; }
    if (act === 'join'){
      if (cooldownLeft() > 0){ renderGuild('冷卻中，還要 ' + cooldownLeft() + ' 秒才能加入幫派。'); return; }
      g.id = id; guildLeaveArmed = false; saveMeta(); sfx('levelup');
      renderGuild('已加入「' + GUILDS[id].name + '」。' + GUILDS[id].bonusText(guildProg(id).level).replace(/<[^>]+>/g, '') + ' 下一局結算開始累積貢獻與每日任務。');
      return;
    }
    if (act === 'leave'){
      if (!guildLeaveArmed){ guildLeaveArmed = true; renderGuild('確定要退出「' + GUILDS[g.id].name + '」嗎？再按一次「確定退出」。退出後 30 秒冷卻，等級與好感保留。'); return; }
      var leftName = GUILDS[g.id].name;
      g.id = null; g.cooldownUntil = Date.now() + 30000; guildLeaveArmed = false;
      saveMeta(); sfx('mark');
      renderGuild('已退出「' + leftName + '」。冷卻 30 秒，之後可加入其他幫派；舊幫派等級與成員好感都保留。');
      return;
    }
    if (act === 'claim'){
      var task = GUILD_TASKS.filter(function(t){ return t.id === id; })[0];
      if (!task || g.daily.claimed[id] || (g.daily.prog[id]||0) < task.target) return;
      g.daily.claimed[id] = true;
      g.tokens += task.reward.tokens;
      var extra = '';
      if (task.reward.parts){ meta.parts += task.reward.parts; extra += '、P幣 +' + task.reward.parts; }
      if (task.reward.gear){ var drop = addGearDrop(task.reward.gear);
        extra += '、獲得「' + drop.gear.name + '」（' + RARITIES[drop.gear.rarity].name + '，已進背包）'; }
      saveMeta(); sfx('levelup'); updateStreetUI();
      renderGuild('任務「' + task.name + '」完成：代幣 +' + task.reward.tokens + extra + '。目前代幣 ' + g.tokens + '。');
      return;
    }
    if (act === 'talk' || act === 'gift'){
      var member = guildMemberById(id); if (!member) return;
      if (act === 'talk'){
        if (g.talked[id]) return;
        g.talked[id] = true;
        var aff = clamp(Math.floor(g.affinity[id] || 0), 0, 100);
        var idx = Math.min(member.lines.length - 1, Math.floor(aff / 34));
        guildLines[id] = member.lines[idx];
        var bonus = addAffinity(member, 2);
        saveMeta(); sfx('gem');
        renderGuild('與' + member.name + '聊了一會，好感 +2（' + g.affinity[id] + ' / 100）。' + bonus);
      } else {
        if (g.gifted[id] || meta.parts < cheatFree(15)) return;
        g.gifted[id] = true; meta.parts -= cheatFree(15);
        guildLines[id] = member.giftLine;
        var bonus2 = addAffinity(member, 8);
        saveMeta(); sfx('levelup'); updateStreetUI();
        renderGuild('送禮給' + member.name + '（P幣 -' + cheatFree(15) + '），好感 +8（' + g.affinity[id] + ' / 100）。' + bonus2);
      }
      return;
    }
    if (act === 'buy'){
      var item = GUILD_SHOP.filter(function(x){ return x.id === id; })[0];
      if (!item || !g.id) return;
      var lv = guildProg(g.id).level;
      if ((item.needLv && lv < item.needLv) || g.tokens < cheatFree(item.price)) return;
      if (item.boost && g.pendingBoost) return;
      g.tokens -= cheatFree(item.price);
      var msg = '';
      if (item.id === 'partsPack'){ meta.parts += 60; msg = '兌換P幣補給包：P幣 +60（目前 ' + partsLabel() + '）。'; }
      else if (item.id === 'rareGear' || item.id === 'epicGear'){
        var d = addGearDrop(item.id === 'epicGear' ? 'epic' : 'rare');
        msg = '軍火箱開啟：獲得「' + d.gear.name + '」（' + RARITIES[d.gear.rarity].name + ' · ' + slotName(d.gear.slot) +
          ' · ' + statsText(d.gear) + '），已進背包，到裝備頁裝備。';
      } else if (item.boost){
        g.pendingBoost = item.boost;
        msg = '增益「' + BOOST_NAMES[item.boost] + '」已裝備，下一局開局自動生效並消耗。';
      }
      saveMeta(); sfx('levelup'); updateStreetUI();
      renderGuild(msg + ' 代幣剩餘 ' + g.tokens + '。');
      return;
    }
  }
  document.addEventListener('click', function(ev){
    if (!ev.target.closest) return;
    var btn = ev.target.closest('[data-gact]');
    if (!btn || btn.disabled) return;
    guildAction(btn.getAttribute('data-gact'), btn.getAttribute('data-id'));
  });
  function scrollToInventory(){
    var el = $('invSection');
    if (el && el.scrollIntoView) el.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block:'start' });
  }
  document.addEventListener('click', function(ev){
    if (!ev.target.closest) return;
    /* test god gear per class (home loadout + backpack test bar);
       clicking another class mid-test swaps the set, snapshot kept */
    var sortBtn = ev.target.closest('[data-inv-sort]');
    if (sortBtn){
      bulkArm = null;
      invSort = sortBtn.getAttribute('data-inv-sort');
      renderEquip('依' + { rarity:'稀有度', score:'評分', level:'等級',
        quality:'品質', new:'最新' }[invSort] + '排序');
      return;
    }
    if (ev.target.closest('[data-inv-strong]')){
      bulkArm = null;
      invStrongOnly = !invStrongOnly;
      renderEquip(invStrongOnly ? '只看比目前穿戴更強的裝備' : '');
      return;
    }
    if (ev.target.closest('[data-autoequip]')){
      bulkArm = null;
      var beforeScore = totalGearScore();
      var changed = autoEquipBest();
      saveMeta();
      renderEquip(changed
        ? '已一鍵裝上最強裝備（換了 ' + changed + ' 件）· 總評分 ' +
          beforeScore + ' → ' + totalGearScore()
        : '目前穿戴已是背包最強組合（總評分 ' + totalGearScore() + '）');
      if (typeof sfx === 'function') sfx('level');
      return;
    }
    if (ev.target.closest('[data-smartclean]')){
      var smartList = smartCandidates();
      if (!smartList.length) return;
      if (bulkArm !== 'smart'){
        bulkArm = 'smart';
        clearTimeout(bulkArmTimer);
        bulkArmTimer = setTimeout(function(){
          if (bulkArm){ bulkArm = null; renderInvFilters(); }
        }, 5000);
        renderEquip('將清理 ' + smartList.length +
          ' 件弱於目前穿戴的備用裝（鎖定/傳說/強化 Lv.4+ 不動），再點一次確定');
        return;
      }
      clearTimeout(bulkArmTimer); bulkArm = null;
      var smartGained = smartList.reduce(function(sum, x){ return sum + dismantleValue(x); }, 0);
      var smartGone = {};
      smartList.forEach(function(x){ smartGone[x.id] = true; });
      meta.inventory = meta.inventory.filter(function(x){ return !smartGone[x.id]; });
      meta.parts += smartGained;
      if (invSelectedId && smartGone[invSelectedId]){ invSelectedId = null; invDetailMsg = ''; }
      saveMeta();
      renderEquip('已清理 ' + smartList.length + ' 件弱裝 · +' + smartGained + ' P幣');
      if (typeof sfx === 'function') sfx('hurt');
      return;
    }
    /* one-tap dismantle of low rarities: first tap arms, second confirms */
    var bulkBtn = ev.target.closest('[data-bulk]');
    if (bulkBtn){
      if (bulkBtn.disabled) return;
      var threshold = bulkBtn.getAttribute('data-bulk');
      var list = bulkCandidates(threshold);
      if (!list.length) return;
      if (bulkArm !== threshold){
        bulkArm = threshold;
        clearTimeout(bulkArmTimer);
        bulkArmTimer = setTimeout(function(){
          if (bulkArm){ bulkArm = null; renderInvFilters(); }
        }, 5000);
        renderEquip('再點一次確定分解 ' + list.length + ' 件（穿戴中/鎖定/強化 Lv.5+ 不分解）');
        return;
      }
      clearTimeout(bulkArmTimer); bulkArm = null;
      var gained = list.reduce(function(s, x){ return s + dismantleValue(x); }, 0);
      var gone = {};
      list.forEach(function(x){ gone[x.id] = true; });
      meta.inventory = meta.inventory.filter(function(x){ return !gone[x.id]; });
      meta.parts += gained;
      if (invSelectedId && gone[invSelectedId]){ invSelectedId = null; invDetailMsg = ''; }
      saveMeta();
      renderEquip('已分解 ' + list.length + ' 件 · +' + gained + ' P幣');
      if (typeof sfx === 'function') sfx('hurt');
      return;
    }
    /* backpack cell -> detail sheet */
    var cell = ev.target.closest('[data-inv-cell]');
    if (cell){
      bulkArm = null;
      var cid = cell.getAttribute('data-inv-cell');
      if (invSelectedId === cid){ closeInvDetail(); renderInvFilters(); return; }
      invSelectedId = cid; invDetailMsg = '';
      var seen = gearById(cid);
      if (seen && seen.isNew){ seen.isNew = false; saveMeta(); }
      renderEquip('');
      return;
    }
    if (ev.target.closest('[data-inv-close]')){
      closeInvDetail();
      return;
    }
    var btn = ev.target.closest('[data-act]');
    if (!btn){
      /* doll slot tile -> filter backpack to that slot */
      var tile = ev.target.closest('[data-slot-filter]');
      if (tile){
        invFilter = tile.getAttribute('data-slot-filter');
        renderEquip('只看「' + SLOT_SHORT[invFilter] + '」');
        scrollToInventory();
      }
      return;
    }
    if (btn.disabled) return;
    var g = gearById(btn.getAttribute('data-id')); if (!g) return;
    bulkArm = null;
    var fromSheet = !!btn.closest('#invDetail');
    var act = btn.getAttribute('data-act'), msg = '';
    var before = gearBonuses(), scoreBefore = totalGearScore();
    var wasEquipped = meta.equipped[g.slot] === g.id;
    if (act === 'equip'){
      meta.equipped[g.slot] = g.id;
      msg = '已裝備「' + g.name + '」（' + slotName(g.slot) + '）。';
    } else if (act === 'unequip'){
      if (wasEquipped) meta.equipped[g.slot] = null;
      msg = '已卸下「' + g.name + '」，「' + slotName(g.slot) + '」欄位變空。';
    } else if (act === 'upgrade' || act === 'upgrade5'){
      var want = act === 'upgrade5' ? 5 : 1, done = 0;
      while (done < want && g.level < 10 && meta.parts >= upgradeCost(g)){
        meta.parts -= upgradeCost(g); g.level++; done++;
      }
      msg = done
        ? '「' + g.name + '」強化到 Lv.' + g.level +
          (g.level === 5 ? ' ★ 里程碑全屬性 +10%！' : g.level === 10 ? ' ★ 滿級里程碑全屬性 +25%！' : '') +
          (wasEquipped ? '' : '（未裝備，比較評分已更新）') + '。'
        : 'P幣不足，無法強化。';
    } else if (act === 'lock'){
      g.lock = !g.lock;
      msg = g.lock ? '「' + g.name + '」已鎖定 — 一鍵分解與清理弱裝不會動它。'
                   : '「' + g.name + '」已解除鎖定。';
    } else if (act === 'dismantle'){
      if (g.lock){ renderEquip('「' + g.name + '」已鎖定，先解除鎖定才能分解。'); return; }
      var val = dismantleValue(g);
      meta.parts += val;
      if (wasEquipped) meta.equipped[g.slot] = null;
      meta.inventory = meta.inventory.filter(function(x){ return x.id !== g.id; });
      msg = '分解「' + g.name + '」，獲得 ' + val + ' P幣' +
        (wasEquipped ? '；原本穿戴中，「' + slotName(g.slot) + '」欄位變空。' : '。');
    } else return;
    var diff = bonusDiff(before, gearBonuses());
    pendingDeltas = Object.keys(diff).length ? diff : null;
    pendingSlotFlash = g.slot;
    msg += ' ' + deltaSummaryText(diff) +
      ' · 評分 ' + scoreBefore + ' → ' + totalGearScore();
    if (act === 'dismantle' && invSelectedId === g.id){
      invSelectedId = null; invDetailMsg = '';
    } else if (fromSheet){
      invSelectedId = g.id; invDetailMsg = msg;
    }
    saveMeta(); renderEquip(msg);
    if (typeof sfx === 'function') sfx(act === 'dismantle' ? 'hurt' : 'level');
  });
  document.addEventListener('keydown', function(ev){
    if (ev.key === 'Escape' && invSelectedId &&
        $('equipOverlay').classList.contains('open')){
      closeInvDetail();
      return;
    }
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    if (!$('equipOverlay').classList.contains('open')) return;
    var tile = ev.target && ev.target.closest ? ev.target.closest('[data-slot-filter]') : null;
    if (!tile) return;
    ev.preventDefault();
    invFilter = tile.getAttribute('data-slot-filter');
    renderEquip('只看「' + SLOT_SHORT[invFilter] + '」');
    scrollToInventory();
  });

  /* ================= game state =================
     Balance intent (harder build): faction squads rotate every ~45s, enemy
     HP/damage/density climb steeply, ranged units suppress while melee
     encircles, heal drops are scarce. Player growth stays explosive, but a
     normal run feels real pressure around 5:00 when the boss arrives and
     should be fighting for survival through 5-8 minutes. */
  var G = null;
  var keys = {};
  var joy = { active:false, id:null, ox:0, oy:0, dx:0, dy:0 };
  var bannerTimer = 0, toastTimer = 0;

  function xpNeed(level){ return Math.round(4 + level*2.2 + Math.pow(level,1.55)*0.92); } /* L1 needs 8 xp: first upgrade inside ~20s even on shotgun */
  /* ===== 10:00 overdrive: the city stops tolerating you =====
     Past ten minutes enemy strength escalates HARD and keeps
     compounding every minute (survivor-style death pressure), and
     the sedative taskforce (鎮靜特勤組) squads hunt the player.
     HP x1.45 the instant 10:00 hits, then x1.42 per minute;
     damage x1.30 then x1.24/min; speed +10% then +5%/min (capped).
     Density, batch size and elite frequency jump in updateSpawning. */
  var OVERDRIVE_AT = 600;
  /* stage runs are exempt: dragging the endpoint boss past 10:00 must
     not trigger a forced ending; overdrive is 黑牆之外 only */
  function overdriveOn(t){ return t >= OVERDRIVE_AT && !(G && G.stage && G.stage.time); }
  function overdriveMin(t){ return overdriveOn(t) ? (t - OVERDRIVE_AT) / 60 : 0; }
  function overdriveLv(t){ return overdriveOn(t) ? 1 + Math.floor(overdriveMin(t)) : 0; }
  function overdriveHpMult(t){
    return overdriveOn(t) ? 1.35 * Math.pow(1.32, overdriveMin(t)) : 1;
  }
  function overdriveDmgMult(t){
    return overdriveOn(t) ? 1.22 * Math.pow(1.18, overdriveMin(t)) : 1;
  }
  function overdriveSpdMult(t){
    return overdriveOn(t) ? Math.min(1.38, 1.08 + overdriveMin(t) * 0.04) : 1;
  }
  /* 8:00+ damage wall: enemy damage climbs hard past eight minutes
     (x1.28 at 10:00, x1.55 at 12:00) on top of overdrive */
  function lateDmgMult(t){
    return t > 480 ? 1 + Math.min(0.85, (t - 480) / 240 * 0.55) : 1;
  }
  function enemyScale(t){
    /* gentle first minutes, then a steep wall after 5:00 — HP, and via
       spawnEnemy also damage / density / elite frequency. Stage diff
       multiplies the whole curve. Past 10:00 the overdrive
       multiplier compounds on top. */
    var m = t/60, late = Math.max(0, m-5);
    var base = 1 + m*0.38 + Math.max(0, m-2.5)*0.48 + late*0.72 + late*late*0.13;
    return base * overdriveHpMult(t) * ((G && G.stage) ? G.stage.diff : 1);
  }
  function waveClock(t){
    /* faction waves stretch to the stage length so the boss wave lands
       on the stage target time (5:00 / 6:00 / 7:00) */
    var k = (G && G.stage && G.stage.time) ? G.stage.time/300 : 1;
    return t/k;
  }
  /* faction wave director: each squad has a colour, a tactic and a warning */
  var WAVES = [
    { at:0,   label:'街頭混混', banner:'街頭混混圍上來了', sub:'莫西干與球棒 — 他們會從四面八方包圍，別被堵死',
      mix:[['punk',10]] },
    { at:45,  label:'夜櫻會刀手', banner:'夜櫻會刀手參戰', sub:'暗紅刀光蓄勢突進 — 看到閃爍就橫移或開神經緩時',
      mix:[['sakura',6],['punk',4]] },
    { at:90,  label:'深網教團', banner:'深網教團駭客接入', sub:'故障彈會推高精神病值 — 優先切掉後排駭客',
      mix:[['hacker',4],['sakura',3],['punk',3]] },
    { at:135, label:'鋼獸幫重裝', banner:'鋼獸幫重裝壓境', sub:'重裝近身會砸地 — 地面紅圈出現立刻離開',
      mix:[['brute',3],['punk',4],['sakura',3]] },
    { at:180, label:'企業保安', banner:'企業保安與無人機', sub:'三連發加空中壓制 — 保持移動，別在直線上停留',
      mix:[['corp',4],['drone',3],['punk',3]] },
    { at:225, label:'幫派混戰', banner:'全幫派混戰', sub:'刀手突進、駭客遠射、重裝砸地 — 神經緩時留給包圍圈',
      mix:[['sakura',3],['hacker',2],['brute',2],['corp',2],['drone',1],['punk',2]] },
    { at:270, label:'碎骨訊號', banner:'⚠ 神經接口警報', sub:'亞當・碎骨型訊號接近 — 企業保安正在清場，30 秒後登場',
      mix:[['corp',4],['drone',3],['hacker',2],['sakura',2]] },
    { at:300, label:'亞當・碎骨型', banner:'亞當・碎骨型', sub:'全義體化企業殺手已鎖定你',
      mix:[['corp',3],['drone',2],['sakura',2],['hacker',1]] },
    { at:390, label:'全城追殺', banner:'全城追殺', sub:'所有幫派與企業部隊同時壓上 — 活下去就是傳說',
      mix:[['sakura',3],['hacker',2],['brute',2],['corp',3],['drone',2],['punk',2]] }
  ];
  function waveAt(t){
    var w = WAVES[0], wt = waveClock(t);
    for (var i=0;i<WAVES.length;i++) if (wt >= WAVES[i].at) w = WAVES[i];
    return w;
  }
  function phaseLabel(t){
    if (G && G.huntAlive > 0 && !overdriveOn(t))
      return '⚠ 鎮靜特勤組追殺中 ×' + G.huntAlive +
        ((G.boss && !G.boss.dead) ? ' · ' + G.stage.bossName : '');
    if (overdriveOn(t))
      return '⚠ 急速強化 Lv' + overdriveLv(t) +
        ((G && G.huntAlive > 0) ? ' · 特勤組追殺 ×' + G.huntAlive : '') +
        ((G && G.boss && !G.boss.dead) ? ' · ' + G.stage.bossName : '');
    if (G && G.boss && !G.boss.dead) return G.stage.bossName + ' · ' + bossPhaseName(G.boss);
    var base = waveAt(t).label;
    if (G && G.stage && G.stage.time)
      return base + (G.stage.diffId && G.stage.diffId !== 'normal'
        ? ' · ' + G.stage.diffName : '') + ' · 目標 ' + fmtTime(G.stage.time);
    return base;
  }
  function bossPhaseName(e){
    var f = e.hp / Math.max(1,e.maxHp);
    return f > 0.66 ? '第一階段' : (f > 0.33 ? '第二階段' : '最終階段');
  }
  function pickWaveType(t){
    /* past 10:00 the street stops sending street punks: corp / sakura /
       brute heavy mix under the taskforce hunt */
    var mix = overdriveOn(t)
      ? [['corp',4],['sakura',3],['brute',2],['hacker',2],['drone',2],['punk',1]]
      : waveAt(t).mix, total = 0, i;
    for (i=0;i<mix.length;i++) total += mix[i][1];
    var roll = Math.random()*total;
    for (i=0;i<mix.length;i++){ roll -= mix[i][1]; if (roll <= 0) return mix[i][0]; }
    return mix[0][0];
  }

  function newGame(classId){
    var cls = CLASSES[classId], gear = gearBonuses(), gb = guildBonuses(), cb = coreBonuses(), tb = titleBonuses();
    var stage = runStage(selectedStage);
    var boost = ensureGuild().pendingBoost;
    if (boost){ meta.guild.pendingBoost = null; saveMeta(); } /* one-run shop boost, consumed now */
    var maxHp = cls.hp + gear.hp + gb.hp + cb.hp + tb.hp + (boost === 'hp' ? 40 : 0);
    var shield = cls.shield + gb.shield + cb.shield + (boost === 'hp' ? 30 : 0);
    var p = {
      x:0, y:0, vx:0, vy:0, r:10.5, cls:cls, face:1, moveAng:0, moving:false, walkPhase:0, atkAnim:0, atkDur:0.26, atkKind:'', atkSide:1, atkDir:0, basicCd:0.25, combo:0, recoil:0, turnT:0,
      lungeT:0, lungeDur:0.16, lungeX0:0, lungeY0:0, lungeDx:1, lungeDy:0, lungeDist:0, lungeFn:null, lungeTravel:0, trailX:0, trailY:0,
      maxHp: maxHp, hp: maxHp,
      shield: shield, maxShield: shield, shieldBase: shield, shieldRegenAt:0,
      speed: cls.speed * (1 + (gear.speed + gb.speed + cb.speed + tb.speed)/100),
      armor: clamp(cls.armor + (gear.armor + gb.armor + cb.armor)/100, 0, 0.6),
      psych:0, berserk:0, weak:0, psychWarned:false, hurtCd:0, hurtT:0, hurtAng:0, hurtDirT:0, hurtMag:0, dashCd:0, dashCdMax:2.4, dashTime:0, dashDx:1, dashDy:0, dashSpeed:1020,
      sande:0, sandeCharge:0, sandeReadyNotified:false, sandeSeen:false, trailAt:0,
      weaponStyle: chosenStyle(classId).id,
      level:1, xp:0, xpNext: xpNeed(1),
      dmgMult: (1 + (gear.atk + gb.atk + cb.atk + tb.atk)/100) * (boost === 'atk' ? 1.15 : 1),
      crit: Math.min(0.75, 0.08 + (gear.crit + gb.crit + cb.crit + tb.crit)/100),
      xpMult: cls.xpMult * (1 + (gear.xp + gb.xp + tb.xp)/100) * (boost === 'xp' ? 1.25 : 1),
      /* psychRes key kept for save compat; meaning is now berserk charge:
         gear/guild/core all make the psychosis bar fill FASTER (ult sooner) */
      psychMult: cls.psychMult * (1 + clamp(gear.psychRes + gb.psychRes + cb.psychRes + tb.psychRes,0,60)*1.2/100), /* berserk-charge gear/core still felt against the slow base */
      magnet: 152, trail:[],
      tri:{ atk:0, hp:0, spd:0 }, lastTri:'', stillT:0, backupUsed:false, thornAt:0
    };
    /* 白手起家壓力: a fresh account (few runs, little gear) faces a
       denser, harder street; as gear and runs accumulate the factor
       fades to zero and the same stage naturally gets easier. */
    var freshF = clamp(1 - totalGearScore()/280 - (meta.runs||0)*0.055, 0, 1);
    G = {
      state:'playing', t:0, kills:0, streak:0, streakAt:0, bestStreak:0,
      player:p, skills:{}, fresh:freshF, rifts:[], turrets:[], saws:[], shadowFx:[], dropFx:[],
      timers:{ katana:0, katanaWind:0.3, hack:0.6, mantis:0.4, smart:0.3, nova:0, pulse:1.2,
        iaido:1.6, shadow:1.2, cyclone:1.4, virus:0.8, puppet:2.2, swarm:0.5, rift:2.6, turret:1.0, quake:1.8 },
      enemies:[], bullets:[], ebullets:[], gems:[], pickups:[], parts:[], texts:[], fx:[], pending:[], hazards:[],
      spawnAt:2.2, eliteAt:(freshF > 0.55 ? 78 : 92), bossAt:(stage.time || 300), boss:null, bossCount:0, bossKills:0,
      bossFinal:false, cleared:false, stars:0, stage:stage,
      waveIdx:-1, ringAt:118, bossWarned:false, demoAt:(meta.runs ? null : 6.5), /* teaching enemy: first run only */ demoWarned:false, firewallCharges:null,
      overdriveWarned:false, overdriveLv:0, maxtacKills:0, huntAlive:0, berserkHunts:0,
      shake:0, hitstop:0, flash:0, camX:0, camY:0, rain:[], splashes:[],
      runParts:0, runLoot:[], settled:false, levelQueue:0, codeFx:[],
      arm: (function(){
        var ag = gearById(meta.equipped.arms), at = armTypeOf(ag);
        if (!at) return null;
        var rec = at.rec === classId;
        var cdMax = at.cd * (rec ? 0.8 : 1);
        return { type:at.id, def:at, rec:rec, cd:1.2, cdMax:cdMax,
          dmg: at.dmg * (rec ? 1.25 : 1) * (1 + (ag.level - 1) * 0.12) *
            (1 + (RARITIES[ag.rarity].mult - 1) * 0.18), charge:0 };
      })(),
      berserkCount:0, sandeCount:0, eliteKills:0, enemyT:0, sandeDeniedAt:-9, boostUsed:boost || null
    };
    /* basic attack is separate from upgrade skills: no starting skill granted */
    if (meta.streetLevel >= 4){
      var pool = SKILLS.filter(function(s){ return !G.skills[s.id] && skillInPool(s.id, classId); });
      var extra = pool[Math.floor(rand(0,pool.length))];
      G.skills[extra.id] = 1;
    }
    for (var si=0;si<4;si++) spawnEnemy('punk', false, { angle:si/4*Math.PI*2 + 0.6 }); /* gentle opening ring */
    for (var i=0;i<36;i++) G.rain.push({ x:rand(0,2000), y:rand(0,1200), s:rand(520,860), l:rand(12,26) });
    return G;
  }
  function skillLv(id){ return (G && G.skills[id]) || 0; }
  function globalDmg(){
    var oc = skillLv('overclock');
    var m = G.player.dmgMult * (1 + (G.player.tri ? G.player.tri.atk * 0.022 : 0));
    var brLv = skillLv('bloodrage');
    if (brLv) m *= 1 + (1 - clamp(G.player.hp / Math.max(1, G.player.maxHp), 0, 1)) *
      (brLv * 0.09 + (brLv >= 5 ? 0.3 : 0));
    var foLv = skillLv('fortress');
    if (foLv) m *= 1 + fortressK() * (foLv * 0.04 + (foLv >= 5 ? 0.1 : 0));
    if (oc) m *= 1 + oc*0.14 + (oc>=5 ? 0.18 : 0);
    m *= powerMultFor(skillLv('power')); /* 火力增幅: every damage source */
    if (G.player.berserk > 0) m *= 2.6;
    else if (G.player.weak > 0) m *= 0.72;
    return m;
  }
  function fortressK(){ return clamp((G.player.stillT || 0) / 1.2, 0, 1); }
  function fireRateMult(){
    var oc = skillLv('overclock');
    var brLv = skillLv('bloodrage');
    var brK = brLv ? (1 - clamp(G.player.hp / Math.max(1, G.player.maxHp), 0, 1)) * brLv * 0.03 : 0;
    return (1 + oc*0.06 + (oc>=5?0.14:0) + brK + (G.player.berserk>0?1.0:0)) * (G.player.weak>0 && G.player.berserk<=0 ? 0.78 : 1);
  }
  function playerSpeed(){
    var sp = skillLv('speed');
    var m = (1 + sp*0.08 + (sp>=5?0.05:0)) * (1 + (G.player.tri ? G.player.tri.spd * 0.01 : 0));
    if (G.player.berserk > 0) m *= 1.32;
    else if (G.player.weak > 0) m *= 0.76;
    if (G.player.sande > 0) m *= 1.2; /* you stay fast while enemy time crawls */
    return G.player.speed * m;
  }
  function magnetRadius(){
    var sp = skillLv('speed'), xl = skillLv('xplearn');
    return G.player.magnet * (1 + sp*0.10 + (sp>=5?0.15:0) + xl*0.06 + (xl>=5?0.15:0));
  }

  /* ---------- cyberpsychosis: fill -> transform (8s) -> zero + weak ----------
     Root cause of "full but no transform": kill gain was 0.55 against a
     0.55/s decay, so 100 was practically unreachable. Gains are now routed
     through addPsych(), which transforms the instant the bar hits 100 from
     any source (kills / hurt / dash / installing chrome). */
  var ENEMY_TIME_SCALE = 0.15; /* near time-stop: enemies + enemy bullets crawl */
  function berserkTime(){ return 8 + coreLv('berserkCore')*0.8; }
  /* berserk side effect: the body burns and every heal inverts into
     damage; afterwards a long weak window with defence + dodge down */
  var BERSERK_DRAIN = 2.2;      /* hp/s burned for the whole transform */
  var WEAK_TIME = 6;            /* seconds of weakness after berserk */
  var WEAK_ARMOR_PENALTY = 0.15;/* flat damage-reduction loss while weak */
  function effArmor(){
    var p = G.player;
    var a = p.armor + skillLv('thorns') * 0.015 + (skillLv('thorns') >= 5 ? 0.045 : 0);
    var foLv = skillLv('fortress');
    if (foLv) a += fortressK() * (foLv * 0.03 + (foLv >= 5 ? 0.07 : 0));
    return (p.weak > 0 && p.berserk <= 0)
      ? clamp(a - WEAK_ARMOR_PENALTY, -0.10, 0.68) : clamp(a, 0, 0.68);
  }
  /* Single gate for ALL player healing. Outside berserk it heals.
     During berserk the same amount is dealt back as damage instead:
     continuous sources (lifesteal / regen / mantis) are capped per
     second so a lifesteal build cannot one-shot itself, one-off
     bursts (spray / level / heart) cap at 10% max HP per proc, and
     inverted healing alone never drops the player below 1 HP (the
     burn then ends the transform, as before). Returns signed change. */
  function applyPlayerHeal(amount, burst, quiet){
    var p = G.player;
    if (!(amount > 0) || p.hp <= 0) return 0;
    if (p.berserk <= 0){
      var before = p.hp;
      p.hp = clamp(p.hp + amount, 0, p.maxHp);
      return p.hp - before;
    }
    var dmg;
    if (burst){
      dmg = Math.min(amount, Math.max(6, p.maxHp * 0.10));
    } else {
      if (G.t - (p.invertWinAt == null ? -9 : p.invertWinAt) >= 1){
        p.invertWinAt = G.t; p.invertWinAmt = 0;
      }
      var cap = Math.max(4, p.maxHp * 0.03);
      dmg = Math.min(amount, Math.max(0, cap - (p.invertWinAmt || 0)));
      p.invertWinAmt = (p.invertWinAmt || 0) + dmg;
    }
    if (dmg <= 0) return 0;
    var before2 = p.hp;
    p.hp = Math.max(1, p.hp - dmg);
    var dealt = before2 - p.hp;
    if (!quiet && dealt > 0){
      p.invertTextAcc = (p.invertTextAcc || 0) + dealt;
      if (p.invertTextAcc >= 2){
        dmgText(p.x, p.y - 40, '副作用 -' + Math.round(p.invertTextAcc), false, '#ff2e4d');
        p.invertTextAcc = 0;
      }
    }
    return -dealt;
  }
  /* slow-time duration by class: samurai normal 2.0s, netrunner
     -0.5s (1.5s), merc +0.5s (2.5s); core adds +0.25s/lv on top */
  function sandeTime(clsId){
    var id = clsId || (G && G.player ? G.player.cls.id : selectedClass);
    var base = (CLASSES[id] && CLASSES[id].sande) || 2.0;
    return base + coreLv('sandeCore')*0.25;
  }
  /* Neural slow-time is a small ult charged by kills only — no time
     cooldown. 42 kills to fill (core -4/lv, awakened speed skill -8);
     elite +8, boss fills. Deliberately slower so it stays a saved tool. */
  function sandeNeed(){
    return Math.max(18, 42 - coreLv('sandeCore')*4 - (skillLv('speed')>=5 ? 8 : 0));
  }
  function sandeReady(){ return G && G.player.sandeCharge >= sandeNeed(); }
  function addSandeCharge(n){
    if (!G || G.state === 'over') return;
    var p = G.player, need = sandeNeed();
    var was = p.sandeCharge >= need;
    p.sandeCharge = clamp(p.sandeCharge + n, 0, need);
    if (!was && p.sandeCharge >= need && p.sande <= 0 && !p.sandeReadyNotified){
      p.sandeReadyNotified = true;
      if (!sandeAuto){ /* auto mode fires next frame; no manual prompt */
        sfx('sandeReady'); pulseSandeBtn();
        showToast('神經緩時充滿 — ' + (matchMedia('(pointer:coarse)').matches ? '點右下按鈕' : '按空白鍵') + '緩時');
      }
      ringFx(p.x, p.y, 74, '#fcee0a', 5);
      ringFx(p.x, p.y, 48, '#00c8d8', 4);
    }
  }
  function addPsych(amount){
    if (!G || G.state === 'over') return;
    var p = G.player;
    if (p.berserk > 0) return; /* no refilling mid-transform; ends at zero */
    var gain = amount * p.psychMult * (1 + skillLv('overclock') * 0.08);
    if (p.weak > 0) gain *= 0.5;
    p.psych = clamp(p.psych + gain, 0, 100);
    if (p.psych >= 75 && !p.psychWarned && G.state === 'playing'){
      p.psychWarned = true;
      showToast('暴走即將就緒 — 精神病值接近滿格');
      sfx('mark');
    }
    if (p.psych >= 100 && G.state === 'playing') startBerserk();
    /* if it filled during level-up, update() transforms on resume */
  }
  function startBerserk(){
    var p = G.player;
    if (p.berserk > 0 || G.state === 'over') return;
    p.psych = 100;
    G.berserkCount = (G.berserkCount || 0) + 1;
    p.berserk = berserkTime();
    p.weak = 0;
    p.psychWarned = false;
    p.basicCd = Math.min(p.basicCd, 0.04); /* transformed basic fires at once */
    showBanner('賽博精神病暴走', '變身 ' + berserkTime().toFixed(1) + ' 秒 — 普攻暴增、反彈敵彈；副作用：生命燃燒 ' + BERSERK_DRAIN + '/秒、回血反轉扣血，鎮靜特勤組出動追殺');
    triggerGlitch(true);
    $('berserkFx').classList.add('on');
    sfx('berserk');
    addShake(9);
    G.flash = Math.max(G.flash, 0.3);
    G.hitstop = Math.max(G.hitstop, 0.05);
    ringFx(p.x, p.y, 300, '#ff2e88', 10, { tier:3 });
    ringFx(p.x, p.y, 210, '#ff1744', 9, { tier:3 });
    ringFx(p.x, p.y, 130, '#fcee0a', 7, { tier:3 });
    glitchFx(p.x, p.y - 20, '#ff1744');
    glitchFx(p.x, p.y - 34, '#ffffff');
    burst(p.x, p.y - 18, '#ff1744', 20, 340, 0.6, 5);
    burst(p.x, p.y - 18, '#fcee0a', 14, 260, 0.5, 4);
    dmgText(p.x, p.y - 72, '暴走變身', true, '#ff1744');
    spawnBerserkHunt();
    updateHud(true);
  }
  /* Going berserk lights you up: the sedative taskforce deploys a
     hunt squad every transform, not only after 10:00. Squad grows
     with run time (1 early / 2 from 4:00 / 3 from 8:00, +2 past
     10:00, when they deploy as the full unit), total hunters are
     capped so repeated berserks cannot wall the street, and they
     stay on you through the weak window until killed. Pre-10:00
     hunters are a lighter response unit (HP x0.55, XP 30, elite-
     grade drops) so berserk cannot be farmed for guaranteed epic
     gear; past 10:00 they are the full overdrive unit. */
  function spawnBerserkHunt(){
    if (!G || G.cleared || G.state === 'over') return;
    var aliveMt = 0;
    for (var i = 0; i < G.enemies.length; i++)
      if (!G.enemies[i].dead && G.enemies[i].type === 'maxtac') aliveMt++;
    var want = G.t >= OVERDRIVE_AT ? 3 : 2 + (G.t >= 240 ? 1 : 0) + (G.t >= 480 ? 1 : 0);
    var cap = G.t >= OVERDRIVE_AT ? 7 : 5;
    var squad = Math.min(want, Math.max(0, cap - aliveMt));
    if (squad <= 0){
      showToast('⚠ 鎮靜特勤組仍在追殺 — 暴走訊號已被鎖定');
      sfx('maxtacAlarm');
      return;
    }
    /* 空降出場: siren + banner first, green drop markers ring the
       player, then they slam down with shockwave, dust and a beat of
       slow-motion — the street knows they have arrived */
    showBanner('⚠ 鎮靜特勤組空降', '暴走訊號鎖定 — ' + squad + ' 名特勤組正在空降，虛弱時他們還在');
    triggerGlitch(true); sfx('maxtacAlarm');
    addShake(8.5); G.flash = Math.max(G.flash, 0.22);
    var p0 = G.player, sqAng = rand(0, Math.PI * 2);
    for (var sq = 0; sq < squad; sq++){
      (function(idx){
        var ang = sqAng + idx / squad * Math.PI * 2 + rand(-0.25, 0.25);
        var dist = rand(235, 330);
        var lx = p0.x + Math.cos(ang) * dist, ly = p0.y + Math.sin(ang) * dist * 0.82;
        G.dropFx.push({ x:lx, y:ly, t:0.95, maxT:0.95 });
        G.huntAlive = (G.huntAlive || 0) + 1;
        G.pending.push({ t: 0.95 + idx * 0.14, fn: function(){
          if (!G || G.state === 'over' || G.cleared){ G.huntAlive = Math.max(0, (G.huntAlive || 1) - 1); return; }
          var mt = spawnEnemy('maxtac', false, { x:lx, y:ly });
          mt.berserkHunt = true;
          mt.fullUnit = G.t >= OVERDRIVE_AT;
          if (G.t < OVERDRIVE_AT){ mt.hp = mt.maxHp = mt.maxHp * 0.72; mt.xp = 36; }
          mt.atkCd = rand(1.0, 1.6); mt.shootAt = rand(0.5, 0.9);
          /* landing shock: rings, dust, debris, screen kick */
          ringFx(lx, ly, 170, '#39ff6a', 9, { tier:3, color2:'#e02040' });
          ringFx(lx, ly, 105, '#eaffea', 6, { tier:2 });
          ringFx(lx, ly, 58, '#39ff6a', 5, { tier:2 });
          burst(lx, ly - 6, '#8a94a2', 20, 420, 0.65, 6);
          burst(lx, ly - 10, '#39ff6a', 14, 340, 0.55, 5);
          burst(lx, ly - 30, '#ffffff', 8, 260, 0.4, 4);
          glitchFx(lx, ly - 36, '#39ff6a', { tier:3 });
          dmgText(lx, ly - 84, '鎮靜特勤組', true, '#39ff6a');
          addShake(10); G.hitstop = Math.max(G.hitstop, 0.055);
          if (idx === 0){ G.slowmo = REDUCED ? 0 : 0.42; G.flash = Math.max(G.flash, 0.3); sfx('boom'); }
        }});
      })(sq);
    }
    G.berserkHunts = (G.berserkHunts || 0) + squad;
  }
  function endBerserk(){
    var p = G.player;
    p.berserk = 0;
    p.psych = 0;
    p.weak = WEAK_TIME;
    p.psychWarned = false;
    $('berserkFx').classList.remove('on');
    if (p.sande <= 0) $('sandeFx').classList.remove('on');
    showToast('暴走結束 — 虛弱 ' + WEAK_TIME + ' 秒：防禦 -15%、閃避縮短、移速與傷害下降');
    sfx('berserkEnd');
    ringFx(p.x, p.y, 104, '#8a94a2', 5);
    burst(p.x, p.y - 16, '#8a94a2', 10, 170, 0.45, 4);
  }

  /* ---------- spawning ---------- */
  /* radii are ~20% smaller than the previous build, matching sprite scale,
     so the same screen shows more street and more incoming enemies */
  var ENEMY_TYPES = {
    punk:  { hp:58,  speed:96,  dmg:9,  r:10, xp:1, color:'#8ee63a', faction:'街頭混混', role:'melee' },
    sakura:{ hp:74,  speed:128, dmg:13, r:10, xp:2, color:'#ff5c9e', faction:'夜櫻會', role:'lunge' },
    hacker:{ hp:86,  speed:84,  dmg:11, r:10, xp:3, color:'#00e5ee', faction:'深網教團', role:'ranged' },
    runner:{ hp:46,  speed:146, dmg:8,  r:9,  xp:1, color:'#ff8ac2', faction:'夜櫻會', role:'melee' },
    brute: { hp:360, speed:56,  dmg:23, r:16, xp:6, color:'#ff7a1a', faction:'鋼獸幫', role:'slam' },
    corp:  { hp:150, speed:88,  dmg:12, r:11, xp:3, color:'#fcee0a', faction:'企業保安', role:'burst' },
    drone: { hp:92,  speed:86,  dmg:11, r:10, xp:3, color:'#ff7ac8', faction:'企業無人機', role:'ranged' },
    elite: { hp:920, speed:70,  dmg:32, r:20, xp:32, color:'#fcee0a', faction:'菁英', role:'melee' },
    /* sedative taskforce hunter (10:00+ only): black armour, honeycomb
       green multi-eye mask. Fast, knockback-resistant, burst fire +
       telegraphed lunge. HP base is tuned against enemyScale(600). */
    maxtac:{ hp:560, speed:134, dmg:17, r:15, xp:60, color:'#39ff6a', faction:'鎮靜特勤組', role:'maxtac' },
    boss:  { hp:9800, speed:76, dmg:54, r:38, xp:160, color:'#ff1744', faction:'亞當・碎骨型', role:'boss' }
  };
  function spawnEnemy(type, elite, opts){
    opts = opts || {};
    var p = G.player, base = ENEMY_TYPES[type], sc = enemyScale(G.t);
    var ang = opts.angle != null ? opts.angle : rand(0, Math.PI*2);
    var hp = base.hp * sc * rand(0.92,1.12);
    if (type !== 'boss' && type !== 'maxtac') hp *= 1 + 0.16 * (G.fresh || 0); /* 白手起家 */
    if (type==='boss') hp = base.hp * G.stage.bossMult * (1 + Math.max(0,G.bossCount-1)*0.9);
    var ex = opts.x != null ? opts.x : p.x + Math.cos(ang)*(W/2+rand(46,140));
    var ey = opts.y != null ? opts.y : p.y + Math.sin(ang)*(H/2+rand(46,140));
    var e = {
      type:type, x:ex, y:ey,
      hp:hp, maxHp:hp,
      speed:base.speed*rand(0.9,1.13)*(1+Math.min(0.55,G.t/680)+Math.max(0,G.t-300)/1100)*overdriveSpdMult(G.t)*((G.stage && G.stage.spdMult) || 1)*(G.t<50 ? 0.9+0.1*G.t/50 : 1), /* opening closes in fast; no free first minute */
      dmg:base.dmg*(1+Math.max(0,G.t-60)/380+Math.max(0,G.t-300)/240)*overdriveDmgMult(G.t)*lateDmgMult(G.t)*G.stage.dmgMult*(1+0.11*(G.fresh||0))*(G.t<75 ? 0.44+0.16*(G.fresh||0)+0.42*G.t/75 : 1), /* opening already hurts; 8:00+ damage wall; 白手起家加壓 */
      r:base.r, xp:base.xp,
      kx:0, ky:0, hitCd:0, touchCd:0, shootAt:rand(1.1,2.3), flash:0, hitT:0, hitDur:0.22, hitAng:0,
      hpGhostFrac:1, hpGhostT:0, glitchT:0, markT:0, seed:rand(0,100),
      walkPhase:rand(0,6), elite:!!elite, chargeAt:5.2, charging:0, dead:false,
      variant:Math.floor(rand(0,3)),
      atkCd:rand(0.8,2.2), state:'', stateT:0, lockDx:0, lockDy:0,
      burstLeft:0, burstT:0, missileAt:3.4, summonAt:7, slamAt:4.2, phase:1,
      eliteSkillAt:rand(2.4,3.8), sandeAt:10, dashT:0, sandeDashAt:0,
      slotAng:rand(0,Math.PI*2),
      faceAng:Math.atan2(p.y-ey, p.x-ex)
    };
    if (elite){
      /* elites are mini-bosses: 3.6x HP, 1.9x damage, faster skills */
      e.hp = e.maxHp = base.hp*sc*3.6*(1+Math.max(0,G.t-300)/220); e.r = Math.max(20, base.r*1.42); e.xp = 40;
      e.dmg *= 1.9; e.speed *= 1.18; e.eliteSkillAt = rand(1.8, 2.8);
    }
    if (type === 'maxtac'){
      /* relentless but escapable: capped just above base player speed,
         dash / slow-time still breaks contact. First lunge comes soon
         after arrival so the hunt reads immediately. */
      e.speed = Math.min(e.speed, 288);
      e.atkCd = rand(1.4, 2.2); e.shootAt = rand(0.9, 1.6);
      e.eliteSkillAt = rand(3.2, 4.4); e.burstLeft = 0;
    }
    G.enemies.push(e);
    return e;
  }
  function updateSpawning(dt){
    var t = G.t;
    /* faction wave transitions */
    var wi = 0, wt = waveClock(t);
    for (var i=0;i<WAVES.length;i++) if (wt >= WAVES[i].at) wi = i;
    if (wi !== G.waveIdx){
      var first = G.waveIdx < 0;
      G.waveIdx = wi;
      if (!first && wi < WAVES.length-1 || wi === WAVES.length-1){
        if (!(WAVES[wi].at === 300)) { /* boss has its own entrance banner */
          showBanner(WAVES[wi].banner, WAVES[wi].sub);
          triggerGlitch(WAVES[wi].at === 270);
          sfx(WAVES[wi].at === 270 ? 'berserk' : 'mark');
        }
      }
    }
    /* boss approach warning, 8s before every arrival */
    if (!G.bossWarned && t >= G.bossAt - 8 && !(G.boss && !G.boss.dead)){
      G.bossWarned = true;
      showBanner('⚠ ' + G.stage.bossName + '接近中',
        (G.stage.time ? '終點 Boss — 打倒它就通關「' + G.stage.name + '」' : '神經接口被鎖定') +
        '，清出空間，留好你的神經緩時 — 它也會開');
      triggerGlitch(true); sfx('berserk');
    }
    /* ===== 10:00 overdrive director ===== */
    if (!G.overdriveWarned && t >= OVERDRIVE_AT - 30 && !G.cleared && !(G.stage && G.stage.time)){
      G.overdriveWarned = true;
      showBanner('⚠ 全場急速強化接近',
        '30 秒後全場敵人血量／傷害／速度／數量急速加強 — 清出空間，留好神經緩時');
      triggerGlitch(true); sfx('berserk');
    }
    var odLv = overdriveLv(t);
    if (odLv > (G.overdriveLv || 0)){
      var firstOd = (G.overdriveLv || 0) === 0;
      G.overdriveLv = odLv;
      /* the escalation hits the enemies already on screen too, not
         just new spawns — the whole street gets meaner at once */
      for (var oi = 0; oi < G.enemies.length; oi++){
        var oe = G.enemies[oi];
        if (oe.dead || oe.type === 'boss') continue;
        var hpK = firstOd ? 1.30 : 1.16;
        oe.hp *= hpK; oe.maxHp *= hpK;
        oe.dmg *= firstOd ? 1.22 : 1.12;
        oe.speed = Math.min(oe.speed * (firstOd ? 1.08 : 1.03),
          oe.type === 'maxtac' ? 288 : 300);
      }
      showBanner(firstOd ? '⚠ 全場急速強化' : '⚠ 強化 Lv' + odLv,
        firstOd
          ? '超過十分鐘 — 全場敵人血量／傷害／速度／數量急速加強，活下去'
          : '敵人再次急速強化，壓力繼續上升');
      triggerGlitch(true); sfx('berserk'); addShake(9);
      G.flash = Math.max(G.flash, 0.26);
      updateHud(true);
    }
    /* No timed taskforce squads: the sedative taskforce only
       deploys when the player goes berserk (spawnBerserkHunt).
       The 10:00 strength surge above stays. */
    var spawnMult = (G.stage && G.stage.spawnMult) || 1;
    var cap = Math.min(perf.level===0 ? 64 : (perf.level===1 ? 82 : 100),
      (7 + t*0.145 + Math.max(0,t-90)*0.04 + Math.max(0,t-300)*0.065 + (overdriveOn(t) ? 16 : 0)) * spawnMult);
    if (crowdLoad() >= 2) cap = Math.min(cap, 72); /* stop feeding a swarm */
    G.spawnAt -= dt;
    if (G.spawnAt <= 0 && G.enemies.length < cap){
      var interval = clamp(1.0 - t*0.0026 - Math.max(0,t-300)*0.0007, 0.13, 1.0) / spawnMult / (1 + 0.18*(G.fresh||0)) * (t < 90 ? 1.14 - 0.14*t/90 : 1); /* opening pressure, denser while 白手起家 */
      if (overdriveOn(t)) interval *= Math.max(0.34, 0.58 - overdriveMin(t) * 0.04);
      G.spawnAt = interval;
      var batch = t < 40 ? 1 : (t < 110 ? 2 : (t < 200 ? 3 : (t < 320 ? 4 : 5)));
      if (overdriveOn(t)) batch += 2;
      var baseAng = rand(0, Math.PI*2);
      for (var b=0;b<batch && G.enemies.length < cap;b++){
        /* after 2:00 squads arrive from opposite sides: encirclement, not a queue.
           Batch members stagger in over ~0.2s: no same-frame spawn spike. */
        var a = t > 120 ? baseAng + (b%2)*Math.PI + rand(-0.55,0.55)
                        : baseAng + rand(-0.9,0.9);
        if (b === 0) spawnEnemy(pickWaveType(t), false, { angle:a });
        else (function(ang, delay){
          G.pending.push({ t:delay, fn:function(){
            if (G.state === 'playing') spawnEnemy(pickWaveType(G.t), false, { angle:ang });
          }});
        })(a, b * 0.07);
      }
    }
    /* first-wave telegraph demo: one low-damage sakura duelist walks in
       early and does a slow, readable wind-up, so a new player learns
       "pale red -> deep red = enemy attack" before it can kill them */
    if (G.demoAt != null && t >= G.demoAt){
      G.demoAt = null;
      var demoOff = Math.min(292, Math.max(178, W/2 - 40));
      var demo = spawnEnemy('sakura', false,
        { x:G.player.x + demoOff, y:G.player.y - 36 });
      demo.demo = true; demo.atkCd = demoOff > 240 ? 0.55 : 0.16;
      demo.dmg *= 0.45; demo.hp = demo.maxHp = 96; demo.speed *= 0.92;
      dmgText(demo.x, demo.y - 64, '示範敵', true, '#ff8a80');
      showToast('⚠ 示範敵接近 — 看它腳下由淺變深的紅色預警');
      sfx('mark');
    }
    /* scheduled encirclement ring: a full faction circle closes in */
    if (t >= G.ringAt){
      var ringN = t < 200 ? 14 : (t < 330 ? 18 : 23);
      /* ring must fit under the cap whole — it used to overshoot by 23 */
      if (G.enemies.length + ringN > (perf.level===0 ? 72 : 96)){
        G.ringAt = t + 6; /* street too packed: retry shortly */
      } else {
      G.ringAt = t + (overdriveOn(t) ? rand(20,30) : (t > 300 ? rand(30,44) : rand(44,62)));
      var ringType = pickWaveType(t);
      if (ringType === 'brute' || ringType === 'hacker' || ringType === 'corp') ringType = 'sakura';
      var n = ringN;
      var rr = Math.min(Math.max(W,H)*0.55, 560);
      var off = rand(0,Math.PI*2);
      for (var j=0;j<n;j++){
        /* ring closes in over ~0.7s instead of popping in one frame */
        (function(ra, delay){
          G.pending.push({ t:delay, fn:function(){
            if (G.state === 'playing') spawnEnemy(ringType, false, {
              x:G.player.x + Math.cos(ra)*rr, y:G.player.y + Math.sin(ra)*rr*0.82 });
          }});
        })(off + j/n*Math.PI*2, j * 0.03);
      }
      showToast('⚠ ' + ENEMY_TYPES[ringType].faction + '包圍圈形成！');
      triggerGlitch(false); sfx('mark');
      }
    }
    if (t >= G.eliteAt){
      G.eliteAt = t + (overdriveOn(t) ? 19 : (t > 360 ? 29 : (t > 240 ? 36 : 48))) * ((G.stage && G.stage.eliteMult) || 1) / (1 + (Math.min(G.stage.diff,2.2)-1)*0.5) * (meta.streetLevel >= 8 ? 0.85 : 1); /* street Lv.8: elites hunt more often */
      var kinds = t < 90 ? ['sakura','punk'] : (t < 180 ? ['brute','hacker','sakura'] : ['corp','brute','drone','sakura']);
      var ek = kinds[Math.floor(rand(0,kinds.length))];
      spawnEnemy(ek, true);
      showBanner('菁英出現', ENEMY_TYPES[ek].faction + '菁英 — 血厚攻高，有專屬技能：衝鋒／砸地／散射，看紅色預警閃避，打倒它有裝備');
      triggerGlitch(false); sfx('berserk');
    }
    if (t >= G.bossAt && !(G.boss && !G.boss.dead)){
      G.bossFinal = !!G.stage.time; /* stage boss = endpoint; endless repeats */
      G.bossAt = G.stage.time ? Infinity : t + 180;
      G.bossWarned = false;
      G.bossCount++;
      G.boss = spawnEnemy('boss', false, {
        x:G.player.x, y:G.player.y - Math.max(320,H/2+60) });
      G.boss.chargeAt = 4.2; G.boss.missileAt = 2.8; G.boss.summonAt = 6; G.boss.slamAt = 5; G.boss.sandeAt = 9;
      showBanner(G.stage.bossName,
        G.stage.bossSub + ' — 飛彈齊射、衝鋒、扇形彈幕，還會開神經緩時突進，別停下來' +
        (G.bossFinal ? '。打倒它，通關「' + G.stage.name + '」！' : ''));
      triggerGlitch(true);
      sfx('boom'); addShake(10); G.flash = Math.max(G.flash,0.32);
      ringFx(G.boss.x, G.boss.y, 260, '#ff1744', 9);
      glitchFx(G.boss.x, G.boss.y-40, '#ff1744');
      burst(G.boss.x, G.boss.y-30, '#ff1744', 22, 380, 0.65, 5);
      updateHud(true);
    }
  }

  /* ---------- combat helpers ---------- */
  function addShake(n){ if (REDUCED || n < 6) return; G.shake = Math.min(6.5, G.shake + (n - 5) * 0.85); }
  /* ===== object pools: particles / texts / gems / bullets are recycled
     instead of allocated per hit, so crowded fights do not churn the GC.
     Caps come from the quality level and shrink further when the screen
     is packed with enemies. ===== */
  var partPool = [], textPool = [], gemPool = [], bulletPool = [];
  function allocPart(){ return partPool.pop() || {}; }
  function releasePart(pt){ if (partPool.length < 340) partPool.push(pt); }
  function allocText(){ return textPool.pop() || {}; }
  function releaseText(tx){ if (textPool.length < 40) textPool.push(tx); }
  function allocGem(x,y,v){
    var g = gemPool.pop() || {};
    g.x=x; g.y=y; g.v=v; g.vx=rand(-130,130); g.vy=rand(-190,-70); g.z=0; g.vz=rand(160,300);
    g.t=0; g.seed=rand(0,6.28); g.vacuum=false; g.vacuumAt=0; g.magV=260;
    return g;
  }
  function releaseGem(g){ if (gemPool.length < 220) gemPool.push(g); }
  function allocBullet(x,y,vx,vy,dmg,life){
    var b = bulletPool.pop() || { hitSet:[], trail:[] };
    b.x=x; b.y=y; b.vx=vx; b.vy=vy; b.dmg=dmg; b.life=life;
    b.aoe=0; b.pierce=0; b.kind=null; b.tier=1; b.color=null; b.color2=null;
    b.homing=0; b.status=null; b.knock=0; b.reflect=false;
    b.hitSet.length=0; b.trail.length=0; b.trailTick=0;
    return b;
  }
  function releaseBullet(b){ if (bulletPool.length < 160) bulletPool.push(b); }
  /* spawn scale: quality level x crowd density */
  function fxScale(){
    var n = G ? G.enemies.length : 0;
    var k = n >= 68 ? 0.34 : (n >= 44 ? 0.55 : (n >= 30 ? 0.78 : 1));
    if (perf.frameMs > 24) k *= 0.65;
    else if (perf.frameMs > 19.5) k *= 0.85;
    return perf.spawn * k;
  }
  /* ===== spatial grid over enemies (cell 128px, arrays reused) =====
     Bullet hits, katana blades, cones and nearest-target searches query
     only nearby cells instead of scanning every enemy. */
  var GRID_CELL = 128, gridCells = {}, gridUsed = [];
  function buildEnemyGrid(){
    for (var u=0;u<gridUsed.length;u++) gridCells[gridUsed[u]].length = 0;
    gridUsed.length = 0;
    if (!G) return;
    for (var i=0;i<G.enemies.length;i++){
      var e = G.enemies[i]; if (e.dead) continue;
      var key = (Math.floor(e.x/GRID_CELL)+1024)*4096 + (Math.floor(e.y/GRID_CELL)+1024);
      var cell = gridCells[key];
      if (!cell){ cell = []; gridCells[key] = cell; }
      if (cell.length === 0) gridUsed.push(key);
      cell.push(e);
    }
  }
  /* fn(e) may return true to stop early */
  function queryEnemies(x,y,r,fn){
    var cx0=Math.floor((x-r)/GRID_CELL), cx1=Math.floor((x+r)/GRID_CELL);
    var cy0=Math.floor((y-r)/GRID_CELL), cy1=Math.floor((y+r)/GRID_CELL);
    for (var cx=cx0;cx<=cx1;cx++) for (var cy=cy0;cy<=cy1;cy++){
      var cell = gridCells[(cx+1024)*4096 + (cy+1024)];
      if (!cell) continue;
      for (var i=0;i<cell.length;i++) if (fn(cell[i])) return;
    }
  }
  function burst(x,y,color,n,speed,life,size){
    n = Math.max(1, Math.round(n * 0.9 * fxScale()));
    for (var i=0;i<n;i++){
      if (G.parts.length >= partCapEff()) return;
      var a = rand(0,Math.PI*2), s = rand(speed*0.25, speed);
      G.parts.push(Object.assign(allocPart(), { x:x, y:y, vx:Math.cos(a)*s, vy:Math.sin(a)*s-40, life:rand(life*0.5,life),
        maxLife:life, color:color, size:rand(size*0.5,size), grav:560,
        kind:'spark', floorY:y+rand(14,44), bounce:1, settled:false }));
    }
  }
  function isMech(e){ return e.type==='drone' || e.type==='boss' || e.type==='corp' || e.type==='brute' || e.type==='maxtac' || e.elite; }
  /* slash aftermath: directional spray — blood for flesh, sparks/shards/oil
     for machines. Crit = big spray. Particles fall, bounce on the street,
     then settle as a short-lived stain. */
  function sprayHit(e, ang, crit, slash){
    var mech = isMech(e);
    var palette = mech
      ? ['#ffd54a','#fcee0a','#ffffff','#9aa6b2','#fcee0a']
      : (e.type==='brute'
        ? ['#c2183a','#8f1028','#e02040','#ff5c7a','#5c0a1a']
        : ['#e02040','#c2183a','#8f1028','#ff5c7a','#fcee0a']);
    var n = Math.max(3, Math.round((crit ? 32 : (slash ? 20 : 11)) * fxScale()));
    if (G.parts.length > partCapEff()*0.75) n = Math.ceil(n / 2);
    var ox = e.x, oy = e.y - e.r * 0.7;
    for (var i=0;i<n;i++){
      if (G.parts.length >= partCapEff()) return;
      var a = ang + rand(-1,1) * (crit ? 0.85 : 0.58);
      var sp = rand(170, crit ? 680 : 540);
      var life = rand(0.4, crit ? 0.95 : 0.8);
      G.parts.push(Object.assign(allocPart(), { x:ox+rand(-4,4), y:oy+rand(-5,5),
        vx:Math.cos(a)*sp, vy:Math.sin(a)*sp*0.72 - rand(40,190),
        life:life, maxLife:life,
        color:palette[Math.floor(rand(0,palette.length))],
        size:rand(3.5, crit ? 9.5 : 7.5), grav:mech ? 640 : 800,
        kind:mech ? 'spark' : 'blood',
        floorY:e.y + rand(4,22), bounce:mech ? 2 : 1, settled:false }));
    }
    if (crit || slash) sparkFx(ox, oy, ang, mech ? '#ffd54a' : '#ff8fa8', crit ? 14 : 9);
  }
  /* kill shatter: body breaks into pixel chunks that fly, bounce, settle */
  function chunkBurst(e){
    var mech = isMech(e);
    var palette = [ENEMY_TYPES[e.type].color, ENEMY_TYPES[e.type].color,
      '#ffffff', '#e6eef5', mech ? '#ffd54a' : '#2b3038'];
    var n = Math.max(4, Math.round(((e.elite || e.type==='boss') ? 42 : 24) * fxScale()));
    if (G.parts.length > partCapEff()*0.75) n = Math.ceil(n / 2);
    for (var i=0;i<n;i++){
      if (G.parts.length >= partCapEff()) return;
      var a = rand(0,Math.PI*2), sp = rand(110, e.type==='boss' ? 520 : 410);
      var life = rand(0.6, 1.2);
      G.parts.push(Object.assign(allocPart(), { x:e.x+rand(-e.r,e.r)*0.7, y:e.y-e.r*0.6+rand(-8,8),
        vx:Math.cos(a)*sp, vy:Math.sin(a)*sp*0.65 - rand(60,240),
        life:life, maxLife:life,
        color:palette[Math.floor(rand(0,palette.length))],
        size:rand(4.5, e.type==='boss' ? 11 : 9), grav:840,
        kind:'chunk', floorY:e.y + rand(2,24), bounce:2, settled:false }));
    }
  }
  /* holo shatter: the body breaks into horizontal scanline shards in
     the faction representative colour, plus white data fragments */
  function holoShatter(e){
    var col = ENEMY_TYPES[e.type].color;
    var big = e.elite || e.type === 'boss';
    var n = Math.max(5, Math.round((big ? 30 : 15) * fxScale()));
    if (G.parts.length > partCapEff() * 0.75) n = Math.ceil(n / 2);
    for (var i = 0; i < n; i++){
      if (G.parts.length >= partCapEff()) return;
      var a = rand(0, Math.PI * 2), sp = rand(90, big ? 470 : 350);
      var life = rand(0.35, 0.85);
      G.parts.push(Object.assign(allocPart(), {
        x:e.x + rand(-e.r, e.r) * 0.8, y:e.y - e.r * 0.7 + rand(-14, 10),
        vx:Math.cos(a) * sp, vy:Math.sin(a) * sp * 0.6 - rand(30, 170),
        life:life, maxLife:life,
        color: i % 4 === 3 ? '#ffffff' : col,
        size:rand(4, big ? 10 : 8), grav:300,
        kind:'shard', floorY:e.y + rand(6, 26), bounce:0, settled:false }));
    }
    glitchFx(e.x, e.y - 16, col, { tier: big ? 3 : 1, color2:'#ffffff' });
  }
  function trailParticle(x,y,color){
    if (G.parts.length >= partCapEff()) return;
    /* ambient trails are the first thing to thin out under load */
    if (perf.level === 0 && Math.random() < 0.55) return;
    var tlLoad = crowdLoad();
    if (tlLoad >= 2 && Math.random() < 0.75) return;
    if (tlLoad === 1 && Math.random() < 0.45) return;
    var life = rand(0.22,0.4);
    G.parts.push(Object.assign(allocPart(), { x:x+rand(-3,3), y:y+rand(-3,3), vx:rand(-26,26), vy:rand(-34,6),
      life:life, maxLife:life, color:color, size:rand(3,5), grav:140,
      kind:'trail', floorY:y+34, bounce:0, settled:false }));
  }
  function pickupColor(pk){
    if (pk.kind==='heal') return '#37e08b';
    if (pk.kind==='magnet') return '#39c2d7';
    if (pk.kind==='bomb') return '#ff9100';
    if (pk.kind==='parts') return '#fcee0a';
    if (pk.kind==='gear') return RARITIES[pk.drop.gear.rarity].color;
    return '#ffffff';
  }
  function updateParticles(dt){
    for (var i=G.parts.length-1;i>=0;i--){
      var pt=G.parts[i]; pt.life-=dt;
      if (!pt.settled){
        pt.x+=pt.vx*dt; pt.y+=pt.vy*dt; pt.vy+=pt.grav*dt;
        /* ground collision: bounce with friction, then settle as residue */
        if (pt.floorY!=null && pt.y>=pt.floorY && pt.vy>0){
          pt.y=pt.floorY;
          if (pt.vy>95 && pt.bounce>0){
            pt.vy*=-0.42; pt.vx*=0.62; pt.bounce--;
          } else if (pt.kind==='blood' || pt.kind==='chunk' || pt.kind==='spark'){
            pt.settled=true; pt.vx=0; pt.vy=0;
            pt.life=Math.min(pt.life, rand(0.8,1.7));
            pt.maxLife=Math.max(pt.maxLife, pt.life);
          }
        }
      }
      if (pt.life<=0){ /* swap-remove + recycle, no array shifting */
        G.parts[i] = G.parts[G.parts.length-1]; G.parts.pop();
        releasePart(pt);
      }
    }
  }
  /* hard fx cap for EVERY tier: awakened (tier3) fx used to bypass the
     cap entirely, so swarm + several awakened skills stacked hundreds
     of multi-pass shapes. Tier3 now evicts the oldest lower-tier fx
     (or the oldest fx at the hard ceiling) instead of growing the list. */
  function fxFull(tier){
    var cap = fxCapEff();
    if (G.fx.length < cap) return false;
    if (!(tier >= 3)) return true;
    for (var i = 0; i < G.fx.length; i++){
      if ((G.fx[i].tier || 1) < 3){
        G.fx[i] = G.fx[G.fx.length - 1]; G.fx.pop();
        return false;
      }
    }
    if (G.fx.length >= cap + 8){ G.fx.shift(); return false; }
    return false;
  }
  function ringFx(x,y,r,color,width,opts){
    opts = opts || {};
    if (fxFull(opts.tier)) return;
    G.fx.push({ kind:'ring', x:x, y:y, r:6, maxR:r, life:opts.tier>=3?0.45:0.32,
      maxLife:opts.tier>=3?0.45:0.32, color:color, width:width||4,
      tier:opts.tier||1, color2:opts.color2||null });
  }
  function slashFx(x,y,ang,arc,r,color,side,heavy,opts){
    opts = opts || {};
    if (fxFull(opts.tier)) return;
    var life = heavy?0.34:0.26; if (opts.tier>=3) life += 0.08; r = r * 1.22;
    G.fx.push({ kind:'slash', x:x, y:y, ang:ang, arc:arc, r:r, life:life, maxLife:life,
      color:color, side:side||1, heavy:!!heavy, tier:opts.tier||1, color2:opts.color2||null });
  }
  function xSlashFx(x,y,ang,r,color,heavy,opts){
    opts = opts || {};
    if (fxFull(opts.tier)) return;
    var life = heavy?0.3:0.24; if (opts.tier>=3) life += 0.1;
    G.fx.push({ kind:'xslash', x:x, y:y, ang:ang, r:r, life:life, maxLife:life,
      color:color, heavy:!!heavy, tier:opts.tier||1, color2:opts.color2||null });
  }
  function sparkFx(x,y,ang,color,n,opts){
    opts = opts || {};
    if (fxFull(opts.tier)) return;
    G.fx.push({ kind:'spark', x:x, y:y, ang:ang, n:n||6, life:0.18, maxLife:0.18,
      color:color||'#ffffff', seed:Math.random()*100, tier:opts.tier||1, color2:opts.color2||null });
  }
  function glitchFx(x,y,color,opts){
    opts = opts || {};
    if (fxFull(opts.tier)) return;
    G.fx.push({ kind:'glitch', x:x, y:y, life:opts.tier>=3?0.42:0.28,
      maxLife:opts.tier>=3?0.42:0.28, color:color||'#00c8d8', seed:Math.random()*100,
      tier:opts.tier||1, color2:opts.color2||null });
  }
  /* awakening screen-edge burst in the skill's own colours */
  var evoFxTimer = null;
  function evoEdgeFx(id){
    var el = $('evoFx'); if (!el) return;
    var c1 = skillFxColor(id,5), c2 = skillFxColor2(id,5);
    function rgba(hex,a){
      var n = parseInt(hex.slice(1),16);
      return 'rgba(' + (n>>16&255) + ',' + (n>>8&255) + ',' + (n&255) + ',' + a + ')';
    }
    el.style.setProperty('--evo', rgba(c1,0.55));
    el.style.boxShadow = 'inset 0 0 110px 26px ' + rgba(c1,0.55) +
      ', inset 0 0 36px ' + rgba(c2,0.45);
    el.classList.add('on');
    clearTimeout(evoFxTimer);
    evoFxTimer = setTimeout(function(){ el.classList.remove('on'); }, 650);
  }
  function setAtk(kind,dur,side,dir){
    var p=G.player; p.atkKind=kind; p.atkAnim=dur; p.atkDur=dur;
    if (side) p.atkSide=side;
    if (dir!=null) p.atkDir=dir;
  }
  /* face the attack target unless running away from it — flipping the
     sprite against the run direction read as moonwalking/teleporting */
  function faceToward(ang){
    var p=G.player;
    var dot = Math.cos(ang)*Math.cos(p.moveAng) + Math.sin(ang)*Math.sin(p.moveAng);
    if (!p.moving || dot > -0.25) p.face = Math.cos(ang) >= 0 ? 1 : -1;
  }
  /* iaido / mantis travel: a velocity glide, NOT position interpolation.
     The old absolute-position ease-out locked input for the whole slide,
     arrived at zero velocity, then normal movement yanked the body back
     toward the held direction — jump out, run back. Now the lunge is a
     desired-velocity profile blended with live input (steering grows
     toward the end), the landing point stays forward, and exit velocity
     carries into normal movement so it can be chained straight into a
     run. The strike still lands on arrival. */
  function startLunge(ang, dist, dur, fn){
    var p=G.player;
    p.lungeT = 0.0001; p.lungeDur = Math.max(0.08, dur);
    p.lungeX0 = p.x; p.lungeY0 = p.y;
    p.lungeDx = Math.cos(ang); p.lungeDy = Math.sin(ang);
    p.lungeDist = Math.max(0, dist); p.lungeFn = fn || null;
    p.lungeTravel = 0;
    p.face = p.lungeDx >= 0 ? 1 : -1;
    p.trailAt = 0; p.trailX = p.x; p.trailY = p.y;
    if (p.lungeDist <= 2){ /* already in range: strike in place, no slide */
      p.lungeT = 0;
      var fn0 = p.lungeFn; p.lungeFn = null;
      if (fn0) fn0();
    }
  }
  function angDiff(a,b){ return Math.abs(((a-b+Math.PI*3)%(Math.PI*2))-Math.PI); }
  function dmgText(x,y,val,crit,color){
    if (!crit && crowdLoad() >= 2 && G.texts.length >= 6) return;
    while (G.texts.length >= perf.textCap) releaseText(G.texts.shift());
    G.texts.push(Object.assign(allocText(), { x:x+rand(-8,8), y:y-14,
      val:typeof val === 'number' ? Math.round(val) : val, crit:!!crit, color:color||'#fff',
      life:crit?0.9:0.68, maxLife:crit?0.9:0.68, vx:rand(-34,34) }));
  }
  function nearestEnemy(x,y,maxDist){
    var best=null, bd=maxDist*maxDist;
    if (G.enemies.length < 28){ /* small crowds: plain scan is cheapest */
      for (var i=0;i<G.enemies.length;i++){
        var e=G.enemies[i]; if (e.dead || (e.puppetT || 0) > 0) continue;
        var d=dist2(x,y,e.x,e.y);
        if (d<bd){ bd=d; best=e; }
      }
      return best;
    }
    queryEnemies(x,y,maxDist,function(e){
      if (e.dead || (e.puppetT || 0) > 0) return false;
      var d=dist2(x,y,e.x,e.y);
      if (d<bd){ bd=d; best=e; }
      return false;
    });
    return best;
  }
  function damageEnemy(e, raw, kx, ky, opts){
    if (e.dead) return;
    opts = opts || {};
    if ((e.puppetT || 0) > 0 && !opts.puppetHit) return; /* your puppet is not a target */
    var exLv = skillLv('executioner');
    if (exLv && (e.elite || e.type === 'boss' || e.type === 'maxtac'))
      raw *= 1 + exLv * 0.06 + (exLv >= 5 ? 0.15 : 0);
    var cuLv = skillLv('critup');
    var critChance = G.player.crit + cuLv*0.04 + (cuLv>=5 ? 0.04 : 0) +
      (skillLv('overclock')>=5 ? 0.18 : 0) + (G.player.berserk>0 ? 0.22 : 0);
    var crit = Math.random() < critChance;
    var dmg = raw * globalDmg() * (crit ? 2.1 + cuLv*0.12 + (cuLv>=5?0.2:0) + exLv*0.15 + (exLv>=5?0.25:0) : 1) * rand(0.9,1.12);
    var lsLv = skillLv('lifesteal');
    if (lsLv && G.player.hp > 0){
      /* 噬血義體: heal a fraction of damage dealt, batched for perf */
      var pl = G.player;
      pl.lifeAcc = (pl.lifeAcc || 0) + dmg * (lsLv >= 5 ? 0.035 : lsLv * 0.0035);
      if (pl.lifeAcc >= 4){
        var healAmt = Math.floor(pl.lifeAcc);
        pl.lifeAcc -= healAmt;
        var applied = applyPlayerHeal(healAmt, false);
        if (applied > 0)
          dmgText(pl.x, pl.y - 34, '+' + Math.round(applied), false, '#7dff6a');
      }
    }
    var hpBeforeFrac = clamp(e.hp / Math.max(1, e.maxHp), 0, 1);
    e.hp -= dmg;
    var sprayAng = (Math.abs(kx||0)+Math.abs(ky||0) > 1)
      ? Math.atan2(ky, kx)
      : Math.atan2(e.y-G.player.y, e.x-G.player.x);
    /* hit reaction: white flash -> red fade, recoil along the hit
       direction, HP-bar ghost segment. Quiet DoT ticks stay subtle so
       poison/burn does not strobe the whole street. */
    var heavyHit = !!(crit || opts.heavy || opts.slash);
    e.flash = opts.quiet ? Math.max(e.flash, 0.07) : (heavyHit ? 0.2 : 0.16);
    e.hitDur = heavyHit ? 0.3 : 0.23;
    e.hitT = opts.quiet ? Math.max(e.hitT || 0, 0.1) : e.hitDur;
    e.hitAng = sprayAng;
    if ((e.hpGhostT || 0) <= 0 || hpBeforeFrac > (e.hpGhostFrac || 0))
      e.hpGhostFrac = hpBeforeFrac;
    e.hpGhostT = 0.5;
    var kb = e.type==='boss' ? 0.05 : (e.type==='maxtac' ? 0.16 : (e.elite||e.type==='brute' ? 0.42 : (e.type==='corp'?0.75:1.4)));
    var kMag = Math.sqrt((kx||0)*(kx||0) + (ky||0)*(ky||0));
    var kMin = opts.quiet ? 0 : (heavyHit ? 330 : 215);
    if (kMag < kMin){ kx = Math.cos(sprayAng) * kMin; ky = Math.sin(sprayAng) * kMin; }
    e.kx += (kx||0)*kb; e.ky += (ky||0)*kb;
    var kCap = e.type==='boss' ? 150 : (e.type==='maxtac' ? 240 : ((e.elite||e.type==='brute') ? 520 : 920));
    var kNow = Math.sqrt(e.kx*e.kx + e.ky*e.ky);
    if (kNow > kCap){ e.kx *= kCap / kNow; e.ky *= kCap / kNow; }
    if (!opts.quiet && (crit || dmg >= 26 || opts.showText)) dmgText(e.x, e.y-e.r*0.9-8, dmg, crit, crit ? '#fcee0a' : '#ffffff');
    if (crit && G.t - (G.lastCritStop || -9) > 0.14){
      G.lastCritStop = G.t;
      G.hitstop = Math.max(G.hitstop, 0.052);
    }
    if (!opts.quiet){
      /* swarm: ordinary hits keep flash/recoil/text, spray thins out;
         crits and heavy hits always spray (the爽感 stays) */
      if (crit || heavyHit || crowdLoad() < 2 || Math.random() < 0.4)
        sprayHit(e, sprayAng, crit, !!(opts.slash || opts.heavy));
      sfx(crit?'crit':'hit');
    }
    
    if (e.hp <= 0) killEnemy(e, opts);
  }
  function explodeAt(x,y,radius,dmg,color,tier,color2){
    ringFx(x,y,radius,color||'#fcee0a',6,{ tier:tier||1, color2:color2||null });
    burst(x,y,color||'#fcee0a',tier>=3?22:14,300,0.45,4);
    if (color2) burst(x,y,color2,10,240,0.4,4);
    burst(x,y,'#ffffff',5,200,0.28,4);
    sfx('boom');
    queryEnemies(x,y,radius+56,function(e){
      if (e.dead || (e.puppetT || 0) > 0) return false;
      var d2 = dist2(x,y,e.x,e.y);
      if (d2 < (radius+e.r)*(radius+e.r)){
        var d = Math.sqrt(d2)||1;
        damageEnemy(e, dmg, (e.x-x)/d*260, (e.y-y)/d*260, { noChain:true });
      }
      return false;
    });
  }
  function killEnemy(e, opts){
    if (e.dead) return;
    e.dead = true; G.kills++;
    if (e.elite || e.type==='boss' || e.type==='maxtac') G.eliteKills = (G.eliteKills || 0) + 1;
    if (e.type==='maxtac') G.maxtacKills = (G.maxtacKills || 0) + 1;
    if (e.berserkHunt) G.huntAlive = Math.max(0, (G.huntAlive || 1) - 1);
    G.streak++; G.streakAt = G.t;
    if (G.streak > G.bestStreak) G.bestStreak = G.streak;
    if (G.streak>0 && G.streak%50===0) showToast(G.streak + ' 連殺！');
    var p = G.player;
    var lsKill = skillLv('lifesteal');
    if (lsKill && p.hp > 0)
      applyPlayerHeal((lsKill >= 5 ? 5 : lsKill * 0.5) *
        ((e.elite || e.type === 'boss' || e.type === 'maxtac') ? 4 : 1), false);
    addSandeCharge(e.type==='boss' ? sandeNeed() : ((e.elite || e.type==='maxtac') ? 8 : 1));
    addPsych(e.type==='boss' ? 7 : ((e.elite || e.type==='maxtac') ? 2.2 : 0.25 + Math.min(0.06, G.streak * 0.0012))); /* slow burn: kills alone should not fill it in the first minute */
    /* kill shatter: elite/boss always full; in a swarm normal kills
       keep the signature holo shatter and drop the extra chunk+spray
       layers (three particle systems per kill was the main spike) */
    var killLoad = crowdLoad(), killBig = !!(e.elite || e.type === 'boss' || e.type === 'maxtac');
    if (killBig || killLoad < 2) chunkBurst(e);
    holoShatter(e);
    if (killBig || killLoad === 0)
      sprayHit(e, rand(0,Math.PI*2), killBig, true);
    if (e.elite || e.type === 'boss' || e.type === 'maxtac')
      dmgText(e.x, e.y - e.r - 26, e.type === 'maxtac' ? '特勤組擊破！' : '擊破！', true, ENEMY_TYPES[e.type].color);
    else if (G.streak > 0 && G.streak % 10 === 0)
      dmgText(e.x, e.y - e.r - 22, '擊破 ×' + G.streak, true, ENEMY_TYPES[e.type].color);
    burst(e.x, e.y, '#ffffff', 4, 180, 0.28, 4);
    /* neon kill burst grows with the streak tier (capped:爽 but not亂) */
    var streakTier = Math.min(4, Math.floor(G.streak / 15));
    burst(e.x, e.y - 10, ENEMY_TYPES[e.type].color, 10 + streakTier * 6, 360 + streakTier * 70, 0.5, 5);
    if (streakTier >= 2) burst(e.x, e.y - 10, '#ff2e88', 6, 360, 0.4, 3);
    if (killBig || killLoad < 2 || G.streak % 3 === 0)
      ringFx(e.x, e.y, (e.elite||e.type==='maxtac')?110:58 + streakTier * 10, ENEMY_TYPES[e.type].color, 4);
    sfx('kill', 1 + Math.min(G.streak, 80) * 0.016);
    if (G.streak >= 15 && G.streak % 5 === 0 && !REDUCED){
      var chip = $('streakChip');
      chip.classList.remove('pop'); void chip.offsetWidth; chip.classList.add('pop');
    }
    if (G.streak > 0 && G.streak % 25 === 0)
      dmgText(p.x, p.y - 84, G.streak + ' 連殺！', true, '#fcee0a');
    if (e.elite || e.type==='boss' || e.type==='maxtac') { addShake(9); G.hitstop = Math.max(G.hitstop,0.05); }
    else if (G.streak % 10 === 0) G.hitstop = Math.max(G.hitstop, 0.022);
    /* XP chips: one chip per kill; normal kills merge into a nearby
       resting chip (it grows a tier) instead of carpeting the street.
       Value is never lost, entity count stays low. */
    var gemVal = e.xp, chipMerged = false;
    if (!e.elite && e.type !== 'boss' && e.type !== 'maxtac'){
      for (var mi = 0; mi < G.gems.length; mi++){
        var mg = G.gems[mi];
        if (!mg.vacuum && mg.v < 60 && dist2(e.x, e.y, mg.x, mg.y) < 72*72){
          mg.v += gemVal; mg.t = Math.min(mg.t, 0.01); chipMerged = true; break;
        }
      }
    }
    if (!chipMerged){
      if (G.gems.length > 110) G.gems[0].v += gemVal;
      else G.gems.push(allocGem(e.x+rand(-10,10), e.y+rand(-10,10), gemVal));
    }
    /* drops (rates cut ~40% vs before; elite/boss quality up instead):
       heal spray is genuinely scarce, specials are events */
    var heartLv = skillLv('heart');
    var healChance = 0.009 + heartLv*0.0035 + (heartLv>=5?0.016:0);
    if (e.elite || e.type==='boss' || e.type==='maxtac'){
      var mtFull = e.type==='maxtac' && e.fullUnit; /* post-10:00 berserk unit only */
      if (e.type==='boss' || mtFull || Math.random()<0.45)
        G.pickups.push({ kind:'heal', x:e.x-38, y:e.y+6, t:0, vx:-70, vy:-60 });
      if (e.type==='boss' || mtFull || Math.random()<0.5)
        G.pickups.push({ kind:'magnet', x:e.x+38, y:e.y+6, t:0, vx:70, vy:-60 });
      if (e.type==='boss') G.pickups.push({ kind:'bomb', x:e.x, y:e.y-42, t:0, vx:0, vy:-90 });
      /* gear: boss always (epic+, sometimes legendary); elite 62% but
         rare+ with an epic bump — fewer, better */
      var gearDrops = e.type==='boss' || mtFull ||
        Math.random() < (e.berserkHunt ? 0.4 : 0.68);
      var drop = gearDrops ? addGearDrop(e.type==='boss'
        ? (Math.random()<0.35 ? 'legendary' : 'epic')
        : (mtFull
          ? (Math.random()<0.2 ? 'legendary' : 'epic')
          : (Math.random()<0.3 ? 'epic' : 'rare'))) : null;
      /* gear + parts land on the street as glowing pickups; walk close and
         they magnet-fly to you. Gear is already banked to inventory, the
         pickup claims it into this run's settlement list. */
      if (drop) G.pickups.push({ kind:'gear', x:e.x, y:e.y-8, t:0, vx:rand(-30,30), vy:-110, drop:drop });
      G.pickups.push({ kind:'parts', x:e.x+44, y:e.y+24, t:0, vx:90, vy:-70,
        amount:e.type==='boss' ? 100 : (mtFull ? 70 : (drop ? 32 : 48)) });
      if (drop){
        var drCol = RARITIES[drop.gear.rarity].color;
        burst(e.x, e.y - 16, drCol, drop.gear.rarity === 'legendary' ? 26 : 16, 320, 0.6, 5);
        burst(e.x, e.y - 16, '#ffffff', 8, 220, 0.45, 3);
        ringFx(e.x, e.y, drop.gear.rarity === 'legendary' ? 150 : 105, drCol, 6, { tier:2 });
        sfx(drop.gear.rarity === 'legendary' || drop.gear.rarity === 'epic' ? 'evo' : 'level');
      }
      if (drop) showToast((e.type==='boss'?'Boss 掉落裝備：':(e.type==='maxtac'?'特勤組掉落裝備：':'菁英掉落裝備：')) + drop.gear.name +
        '（' + RARITIES[drop.gear.rarity].name + '）— 靠近拾取');
    } else if (Math.random() < healChance){
      G.pickups.push({ kind:'heal', x:e.x, y:e.y, t:0, vx:rand(-40,40), vy:-80 });
    } else if (Math.random() < 0.0036){
      G.pickups.push({ kind: Math.random()<0.5?'magnet':'bomb', x:e.x, y:e.y, t:0, vx:rand(-40,40), vy:-80 });
    }
    /* virus host death: spread to neighbours */
    if ((e.poisonT || 0) > 0){
      burst(e.x, e.y - 12, '#7dff6a', 10, 220, 0.4, 4);
      queryEnemies(e.x, e.y, 150, function(ne){
        if (ne.dead || ne === e || (ne.puppetT || 0) > 0) return false;
        if (dist2(e.x, e.y, ne.x, ne.y) < 150*150){
          ne.poisonT = Math.max(ne.poisonT || 0, 3.6);
          ne.poisonDps = Math.max(ne.poisonDps || 0, e.poisonDps || 9);
          if ((e.virusT || 0) > 0){ ne.virusT = Math.max(ne.virusT || 0, 3.6); ne.virusLv = e.virusLv; }
        }
        return false;
      });
      if ((e.virusT || 0) > 0 && skillEvo('virus') && crowdLoad() < 2){
        e.virusT = 0;
        explodeAt(e.x, e.y, 92, virusDps(e.virusLv || 5) * 1.6, '#39ff6a', 2, '#0a3d16');
      }
    }
    /* chain explosions: evolved hack / evolved overclock / berserk */
    var chainChance = 0;
    if (skillEvo('hack')) chainChance += 0.4;
    if (skillLv('overclock')>=5) chainChance += 0.3;
    if (p.berserk>0) chainChance += 0.3;
    if (!opts || !opts.noChain){
      if (Math.random() < chainChance) explodeAt(e.x, e.y, 64, 30, '#fcee0a');
    }
    if (e === G.boss){
      G.slowmo = REDUCED ? 0 : 1.15;
      G.flash = Math.max(G.flash, 0.3);
      ringFx(e.x, e.y, 260, '#ff2e88', 9, { tier:3 });
      ringFx(e.x, e.y, 180, '#fcee0a', 7, { tier:3 });
      burst(e.x, e.y - 24, '#ff2e88', 30, 460, 0.8, 6);
      burst(e.x, e.y - 24, '#00e5ee', 20, 380, 0.7, 5);
      G.boss = null;
      G.bossKills = (G.bossKills || 0) + 1;
      showBanner(G.stage.bossName + '擊墜', '全義體企業殺手倒下 — 整條街安靜了三秒'); triggerGlitch(true);
      explodeAt(e.x, e.y, 175, 110, '#fcee0a');
      if (G.bossFinal && !G.cleared) stageClear();
    }
  }
  function hurtPlayer(raw, srcX, srcY){
    var p = G.player;
    if (p.dashTime > 0 || G.state !== 'playing' || G.cleared) return;
    var dmg = raw * (1 - effArmor()), absorbed = 0; /* weak: defence down */
    if (p.shield > 0){
      absorbed = Math.min(p.shield, dmg);
      p.shield -= absorbed; dmg -= absorbed;
      p.shieldRegenAt = G.t + (p.cls.id==='merc' ? 1.2 : 2.2); /* merc: shield back sooner */
      if (p.shield <= 0 && skillLv('shield')>=5){
        explodeAt(p.x, p.y, 152, 80, '#fcee0a');
        showToast('反擊力場爆發！');
      }
    }
    /* attack source direction: red chevrons around the hero point at
       whoever hit you, so the next move is a decision, not a guess */
    if (srcX != null && (Math.abs(srcX - p.x) > 2 || Math.abs(srcY - p.y) > 2))
      p.hurtAng = Math.atan2(srcY - p.y, srcX - p.x);
    if (dmg > 0){
      p.hurtT = 0.4;
      p.hurtDirT = 0.9;
      p.hurtMag = clamp(dmg / Math.max(1, p.maxHp) * 4.5, 0.35, 1);
      p.hp -= dmg;
      /* hurt feeds psychosis only a little, scaled by the hit size and
         rate-capped: being surrounded must not be the fastest charger */
      if (G.t - (p.psychHurtAt == null ? -9 : p.psychHurtAt) >= 1.6){
        p.psychHurtAt = G.t;
        addPsych(clamp(dmg / Math.max(1, p.maxHp) * 2.2, 0.08, 0.35));
      }
      dmgText(p.x, p.y-34, dmg, true, '#ff2e4d');
      burst(p.x, p.y - 20, '#ff1744', 7, 260, 0.4, 5);
      burst(p.x, p.y - 20, '#ffffff', 3, 200, 0.3, 4);
      addShake(7.5 + p.hurtMag * 3);
      if (p.hurtMag > 0.72) G.hitstop = Math.max(G.hitstop, 0.035);
      if (p.lungeT <= 0){
        p.vx -= Math.cos(p.hurtAng) * 150 * p.hurtMag;
        p.vy -= Math.sin(p.hurtAng) * 150 * p.hurtMag;
      }
      var hpBarEl = $('hpFill').parentElement;
      hpBarEl.classList.remove('hurtPop'); void hpBarEl.offsetWidth;
      hpBarEl.classList.add('hurtPop');
      $('hurtFx').style.opacity = String(0.35 + p.hurtMag * 0.3);
      setTimeout(function(){ $('hurtFx').style.opacity = '0'; }, 150);
    } else if (absorbed > 0){
      /* shield ate it: cyan ring, no red — blocked is not hurt */
      p.hurtDirT = Math.max(p.hurtDirT || 0, 0.45);
      ringFx(p.x, p.y - 10, 46, '#00c8d8', 5);
      dmgText(p.x, p.y-34, '護盾 -' + Math.round(absorbed), false, '#7fe8f2');
    }
    sfx('hurt');
    var thLv = skillLv('thorns');
    if (thLv && dmg > 0 && G.t >= (p.thornAt || 0)){
      p.thornAt = G.t + 0.5;
      burst(p.x, p.y - 16, '#8a94a2', 12, 320, 0.4, 4);
      burst(p.x, p.y - 16, '#39ff6a', 6, 260, 0.4, 3);
      ringFx(p.x, p.y, 96, '#8a94a2', 5, { tier:2, color2:'#39ff6a' });
      queryEnemies(p.x, p.y, 150, function(e){
        if (e.dead || (e.puppetT || 0) > 0) return false;
        if (dist2(p.x, p.y, e.x, e.y) < 104 * 104){
          var d8 = Math.sqrt(dist2(p.x, p.y, e.x, e.y)) || 1;
          damageEnemy(e, raw * (0.3 + thLv * 0.14), (e.x - p.x) / d8 * 460, (e.y - p.y) / d8 * 460,
            { color:'#c9cbce' });
        }
        return false;
      });
    }
    if (p.hp <= 0){
      var bkLv = skillLv('backup');
      if (bkLv && !p.backupUsed){
        p.backupUsed = true;
        p.hp = Math.round(p.maxHp * (0.35 + bkLv * 0.05));
        p.hurtCd = 2; p.shield = Math.max(p.shield, 40);
        G.ebullets.length = 0;
        showBanner('備份意識重啟', '意識備份接管身體 — 生命 ' + Math.round((0.35 + bkLv * 0.05) * 100) + '%，敵彈全清');
        triggerGlitch(true); sfx('awaken'); addShake(9);
        G.flash = Math.max(G.flash, 0.35);
        ringFx(p.x, p.y, 240, '#ffffff', 9, { tier:3, color2:'#00e5ee' });
        ringFx(p.x, p.y, 150, '#00e5ee', 7, { tier:3, color2:'#ffffff' });
        burst(p.x, p.y - 20, '#ffffff', 24, 380, 0.7, 5);
        burst(p.x, p.y - 20, '#00e5ee', 16, 300, 0.6, 4);
        dmgText(p.x, p.y - 84, '備份重啟', true, '#ffffff');
        updateHud(true);
        return;
      }
      p.hp = 0; gameOver();
    }
  }

  /* ---------- class basic attacks (separate from upgrade skills) ---------- */
  function coneHit(ang, arc, range, dmg, knock, opts){
    opts = opts || {}; opts.slash = true;
    var p=G.player, hits=0;
    queryEnemies(p.x,p.y,range+56,function(e){
      if (e.dead || (e.puppetT || 0) > 0) return false;
      var d2=dist2(p.x,p.y,e.x,e.y), rr=range+e.r;
      if (d2 > rr*rr) return false; /* distance-squared gate before sqrt */
      var d=Math.sqrt(d2);
      var ea=Math.atan2(e.y-p.y,e.x-p.x);
      if (d > 34 && angDiff(ea,ang) > arc/2) return false;
      if ((opts&&opts.heavy) || crowdLoad() === 0 || Math.random() < 0.35)
        sparkFx(e.x, e.y-10, ea, (opts&&opts.spark)||'#ffffff', (opts&&opts.heavy)?13:9);
      damageEnemy(e, dmg, Math.cos(ea)*knock, Math.sin(ea)*knock, opts||{});
      hits++;
      return false;
    });
    if (opts.noHitstop){ /* lunge arrival: keep the glide, no freeze */
    } else if (hits >= 3){ /* cutting a crowd: chain hitstop + shake */
      G.hitstop = Math.max(G.hitstop, Math.min(0.075, 0.03 + hits * 0.008));
      addShake(Math.min(9, 3 + hits));
    } else if (hits >= 1 && opts.heavy) {
      G.hitstop = Math.max(G.hitstop, 0.04);
    }
    return hits;
  }
  function chainArc(fromE, dmg, jumps, color, slow){
    var hitSet = [fromE], from = { x:fromE.x, y:fromE.y };
    for (var j=0;j<jumps;j++){
      var next=null, nd=150*150;
      queryEnemies(from.x,from.y,150,function(cand){
        if (cand.dead || hitSet.indexOf(cand)>=0) return false;
        var d2=dist2(from.x,from.y,cand.x,cand.y);
        if (d2<nd){ nd=d2; next=cand; }
        return false;
      });
      if (!next) break;
      if (!fxFull(2)) G.fx.push({ kind:'bolt', x1:from.x, y1:from.y-12, x2:next.x, y2:next.y-12,
        life:0.18, maxLife:0.18, seed:Math.random()*100, color:color||'#00c8d8', tier:2 });
      next.glitchT=0.3;
      if (slow) next.slowT = Math.max(next.slowT||0, slow);
      hitSet.push(next);
      damageEnemy(next, dmg, rand(-50,50), rand(-50,50), { color:color||'#00c8d8' });
      from = { x:next.x, y:next.y };
    }
    return hitSet.length - 1;
  }
  function fireBullet(ang, speed, dmg, life, opts){
    opts = opts || {};
    var pp = G.player;
    var gx = pp.x + Math.cos(ang)*25, gy = pp.y - 15 + Math.sin(ang)*25;
    var b = allocBullet(gx, gy, Math.cos(ang)*speed, Math.sin(ang)*speed, dmg, life);
    b.homing = opts.homing || 0;
    b.status = opts.status || null;
    b.knock = opts.knock || 0;
    b.pierce = opts.pierce || 0;
    b.aoe = opts.aoe || 0;
    b.kind = opts.kind || 'tracer';
    b.color = opts.color || null;
    b.tier = opts.tier || 1;
    G.bullets.push(b);
    return b;
  }
  function updateBasic(dt){
    var p=G.player, fr=fireRateMult(), bz=p.berserk>0;
    for (var i=G.pending.length-1;i>=0;i--){
      G.pending[i].t-=dt;
      if (G.pending[i].t<=0){
        var fn=G.pending[i].fn;
        G.pending[i]=G.pending[G.pending.length-1]; G.pending.pop();
        fn();
      }
    }
    p.basicCd-=dt;
    if (p.basicCd>0) return;
    var clsId=p.cls.id, style=p.weaponStyle || chosenStyle(clsId).id;
    var bzD = bz ? 1.85 : 1; /* berserk damage scale for basics */

    if (clsId==='samurai'){
      var reach = style==='iai' ? 210 : (style==='odachi' ? 165 : 150);
      var tgt=nearestEnemy(p.x,p.y,bz?reach+60:reach);
      if (!tgt){ p.basicCd=0.1; return; }
      var ang=Math.atan2(tgt.y-p.y,tgt.x-p.x);
      faceToward(ang);
      if (style==='iai'){
        p.basicCd=0.92/fr;
        setAtk('iaido',0.6,1,ang);
        /* glide to just in front of the target and STAY there; the draw
           slash lands on arrival. Duration follows distance so short
           lunges are quick and long ones do not teleport. */
        var tDist = Math.sqrt(dist2(p.x,p.y,tgt.x,tgt.y));
        var ld = clamp(tDist - 20, 30, 138);
        sfx('dash');
        startLunge(ang, ld, clamp(ld / 760, 0.13, 0.21), function(){
          if (!G || G.state==='over') return;
          var pp=G.player, bz2=pp.berserk>0;
          slashFx(pp.x,pp.y-6,ang,1.5,bz2?210:168,'#ffd23a',1,true,{tier:2,color2:'#fff3b0'});
          slashFx(pp.x,pp.y-6,ang,2.2,bz2?180:140,'#ffb01a',1,true,{color2:'#fff3b0'});
          sfx('slashHeavy');
          var h1=coneHit(ang,1.7,bz2?200:160,58*(bz2?1.85:1),620,
            {heavy:true,showText:true,spark:'#ffd23a',noHitstop:true});
          if (h1){ G.hitstop=Math.max(G.hitstop,0.02); addShake(6); }
        });
      } else if (style==='dual'){
        p.basicCd=0.27/fr;
        var side=(p.combo%2)?-1:1, fourth=(p.combo%4===3);
        setAtk('slash',0.3,side,ang);
        slashFx(p.x,p.y-6,ang,fourth?2.4:1.9,bz?128:96,fourth?'#ffffff':'#ffe95e',side,fourth,{color2:'#ffd23a'});
        if (fourth) slashFx(p.x,p.y-6,ang,2.4,bz?128:96,'#ffd23a',-side,true,{color2:'#fff3b0'});
        sfx('slash');
        var h2=coneHit(ang,fourth?2.5:2.0,bz?122:92,(fourth?26:16)*bzD,fourth?420:220,
          {heavy:fourth,showText:fourth,spark:'#ffe95e'});
        if (h2) G.hitstop=Math.max(G.hitstop,fourth?0.035:0.012);
        p.combo++;
      } else if (style==='odachi'){
        p.basicCd=1.08/fr;
        var oside=(p.combo%2)?-1:1;
        setAtk('slashHeavy',0.66,oside,ang);
        slashFx(p.x,p.y-6,ang,3.0,bz?196:158,'#ffb01a',oside,true,{tier:2,color2:'#ffd23a'});
        slashFx(p.x,p.y-6,ang-oside*0.2,2.5,bz?168:134,'#ffd23a',oside,false,{color2:'#fff3b0'});
        sfx('slashHeavy'); addShake(7);
        var h3=coneHit(ang,3.0,bz?190:152,52*bzD,760,{heavy:true,showText:true,spark:'#ffb01a'});
        if (h3) G.hitstop=Math.max(G.hitstop,0.045);
        p.combo++;
      } else { /* em: electromagnetic katana, arcs chain off the cut */
        p.basicCd=0.56/fr;
        var eside=(p.combo%2)?-1:1;
        setAtk('slash',0.42,eside,ang);
        slashFx(p.x,p.y-6,ang,1.9,bz?150:112,'#fff3b0',eside,false,{tier:2,color2:'#00e5ee'});
        sfx('slash'); sfx('zap');
        var h4=coneHit(ang,1.95,bz?146:110,27*bzD,300,{spark:'#00c8d8'});
        if (h4 && !tgt.dead) chainArc(tgt, 17*bzD, bz?5:3, '#00c8d8', 0);
        p.combo++;
      }
    } else if (clsId==='netrunner'){
      var t2=nearestEnemy(p.x,p.y,360);
      if (!t2){ p.basicCd=0.14; return; }
      var ang2=Math.atan2(t2.y-p.y,t2.x-p.x);
      faceToward(ang2);
      var burstN = style==='hackmark' ? 3 : 4;
      p.basicCd=(style==='hackmark'?0.62:0.78)/fr;
      setAtk('gun',0.36,1,ang2); p.recoil=0.85;
      for (var sh=0;sh<burstN;sh++){
        (function(idx, target){
          G.pending.push({ t:idx*0.075, fn:function(){
            if (!G || G.state==='over') return;
            var pp=G.player, bz2=pp.berserk>0;
            var a=(target && !target.dead)
              ? Math.atan2(target.y-(pp.y-26), target.x-pp.x)
              : pp.atkDir;
            a += style==='track' ? rand(-0.16,0.16) : rand(-0.045,0.045);
            faceToward(a);
            setAtk('gun',0.2,1,a); pp.recoil=0.95;
            var gx=pp.x+Math.cos(a)*27, gy=pp.y-15+Math.sin(a)*27;
            if (!fxFull(1)) G.fx.push({ kind:'muzzle', x:gx, y:gy, ang:a, life:0.08, maxLife:0.08, color:weaponFxColor('netrunner', style) });
            sfx('shoot');
            var dmgB=(style==='hackmark'?10:12)*(bz2?1.85:1);
            fireBullet(a, style==='track'?560:820, dmgB, 0.85, {
              homing: style==='track' ? 7.5 : 0,
              status: style==='track' ? null : style,
              color: weaponFxColor('netrunner', style),
              kind:'tracer' });
          }});
        })(sh, t2);
      }
    } else { /* merc: shotgun styles */
      var t3=nearestEnemy(p.x,p.y,style==='pump'?330:370);
      if (!t3){ p.basicCd=0.14; return; }
      var baseAng=Math.atan2(t3.y-p.y,t3.x-p.x);
      faceToward(baseAng);
      var pellets = style==='pump' ? 8 : (style==='auto' ? 5 : 6);
      /* tighter fan + faster cycle: pellets actually land at mid range,
         so the first level-up arrives on time instead of at 0:38+ */
      var spread = style==='pump' ? 0.30 : (style==='auto' ? 0.38 : 0.36);
      var tDist3 = Math.sqrt(dist2(p.x,p.y,t3.x,t3.y));
      var pelletDmg = (style==='pump' ? 16 : (style==='auto' ? 10 : 12)) * bzD *
        (tDist3 < 155 ? 1.4 : 1); /* point-blank: the fan eats whole */
      p.basicCd=(style==='pump'?0.88:(style==='auto'?0.40:0.64))/fr;
      setAtk('gun',0.3,1,baseAng); p.recoil=1.6;
      var gx3=p.x+Math.cos(baseAng)*28, gy3=p.y-15+Math.sin(baseAng)*28;
      if (!fxFull(1)) G.fx.push({ kind:'muzzle', x:gx3, y:gy3, ang:baseAng, life:0.1, maxLife:0.1, color:weaponFxColor('merc', style) });
      burst(gx3,gy3,weaponFxColor('merc', style),5,190,0.24,4);
      sfx('gun'); addShake(style==='pump'?8:6);
      for (var pi2=0;pi2<pellets;pi2++){
        var pa=baseAng+(pellets===1?0:(pi2/(pellets-1)-0.5)*spread)+rand(-0.03,0.03);
        fireBullet(pa, rand(800,920), pelletDmg, style==='pump'?0.44:0.52, {
          status: style==='fire' ? 'fire' : null, pierce: 2,
          knock: style==='shock' ? 520 : (style==='pump' ? 130 : 80),
          color: weaponFxColor('merc', style), kind:'tracer' });
      }
      if (style==='shock'){
        ringFx(p.x+Math.cos(baseAng)*70, p.y+Math.sin(baseAng)*50, 92, '#ff1744', 6, { color2:'#ffffff' });
        coneHit(baseAng,1.1,150,10*bzD,720,{spark:'#ff4655'});
      }
      if (bz){ /* berserk: second blast */
        G.pending.push({ t:0.16, fn:function(){
          if (!G || G.state==='over') return;
          var pp=G.player, tt=nearestEnemy(pp.x,pp.y,340);
          if (!tt) return;
          var a2=Math.atan2(tt.y-pp.y,tt.x-pp.x);
          sfx('gun'); addShake(7);
          for (var q=0;q<pellets;q++)
            fireBullet(a2+(q/(pellets-1)-0.5)*spread, 860, pelletDmg*0.8, 0.4,
              { status: style==='fire'?'fire':null, knock:300, color:weaponFxColor('merc', style), kind:'tracer' });
        }});
      }
    }
  }

  /* ---------- cyberarm skill: auto-triggered, cooldown in HUD ---------- */
  function updateArmSkill(dt){
    var arm=G.arm; if (!arm) return;
    var p=G.player, fr=fireRateMult();
    if (arm.charge>0){
      arm.charge-=dt;
      if (Math.random()<0.8) trailParticle(p.x+rand(-8,8), p.y-rand(18,40), arm.def.color);
      if (arm.charge<=0){
        /* hand cannon fires */
        var ct=nearestEnemy(p.x,p.y,430);
        var ca=ct?Math.atan2(ct.y-p.y,ct.x-p.x):p.atkDir;
        faceToward(ca);
        setAtk('gun',0.4,1,ca); p.recoil=2.0;
        sfx('armCannon'); addShake(9);
        var cb=fireBullet(ca, 760, arm.dmg*(p.berserk>0?1.6:1), 0.8,
          { aoe:86, pierce:3, color:'#ff2e88', tier:2, kind:'orb' });
        cb.color2='#fcee0a';
        ringFx(p.x,p.y-20,64,'#ff2e88',6);
        dmgText(p.x,p.y-78,'手炮 · 蓄力炮擊',true,'#ff2e88');
      }
      return;
    }
    arm.cd-=dt/fr;
    if (arm.cd>0) return;
    var range = arm.type==='gorilla' ? 150 : (arm.type==='wire' ? 235 : (arm.type==='mantis' ? 265 : 400));
    var tgt=nearestEnemy(p.x,p.y,range);
    if (!tgt){ arm.cd=0.12; return; }
    var ang=Math.atan2(tgt.y-p.y,tgt.x-p.x);
    faceToward(ang);
    var dmg=arm.dmg*(p.berserk>0?1.6:1);
    arm.cd=arm.cdMax;
    if (arm.type==='mantis'){
      /* slide to the target, X cross slash on arrival */
      var d=Math.sqrt(dist2(p.x,p.y,tgt.x,tgt.y));
      var step=Math.max(0,d-46);
      var lDur=clamp(step/980,0.11,0.24);
      setAtk('mantis',lDur+0.36,1,ang);
      sfx('dash');
      startLunge(ang, step, lDur, function(){
        if (!G || G.state==='over') return;
        var pp=G.player;
        setAtk('mantis',0.4,1,ang);
        sfx('armMantis');
        xSlashFx(pp.x,pp.y-8,ang,168,'#fcee0a',true,{tier:2,color2:'#ff2e88'});
        slashFx(pp.x,pp.y-6,ang-0.45,1.7,150,'#ffffff',-1,true,{tier:2,color2:'#fcee0a'});
        slashFx(pp.x,pp.y-6,ang+0.45,1.7,150,'#ff2e88',1,true,{tier:2,color2:'#fcee0a'});
        sparkFx(pp.x+Math.cos(ang)*92,pp.y-10+Math.sin(ang)*74,ang,'#fcee0a',12,
          {tier:2,color2:'#ff2e88'});
        burst(pp.x+Math.cos(ang)*92,pp.y-10,'#fcee0a',12,340,0.4,4);
        ringFx(pp.x+Math.cos(ang)*70,pp.y+Math.sin(ang)*56,74,'#fcee0a',5,
          {tier:2,color2:'#ff2e88'});
        var mh=coneHit(ang,2.1,138,dmg,640,{heavy:true,showText:true,spark:'#fcee0a',noHitstop:true});
        if (mh){ G.hitstop=Math.max(G.hitstop,0.02); addShake(6); }
        dmgText(pp.x,pp.y-78,'螳螂刀 · 突進雙斬',true,'#fcee0a');
      });
    } else if (arm.type==='wire'){
      setAtk('hack',0.44,1,ang);
      sfx('armWire');
      for (var wi=-2;wi<=2;wi++)
        slashFx(p.x,p.y-8,ang+wi*0.34,0.5,225,'#00c8d8',wi<0?-1:1,false,{tier:2,color2:'#ffffff'});
      var wh=0;
      queryEnemies(p.x,p.y,245,function(e){
        if (e.dead) return false;
        var dd=Math.sqrt(dist2(p.x,p.y,e.x,e.y));
        if (dd>228+e.r) return false;
        var ea=Math.atan2(e.y-p.y,e.x-p.x);
        if (dd>36 && angDiff(ea,ang)>0.95) return false;
        e.slowT=Math.max(e.slowT||0,1.6);
        sparkFx(e.x,e.y-10,ea,'#00c8d8',7);
        damageEnemy(e,dmg,Math.cos(ea)*380,Math.sin(ea)*380,{color:'#a8ecf7',slash:true});
        wh++;
        return false;
      });
      if (wh) G.hitstop=Math.max(G.hitstop,0.03);
      dmgText(p.x,p.y-78,'粒子鎌線 · 扇形線切',true,'#00c8d8');
    } else if (arm.type==='gorilla'){
      setAtk('slashHeavy',0.52,1,ang);
      sfx('armGorilla'); addShake(10);
      ringFx(p.x,p.y,150,'#ff7a1a',9,{tier:2,color2:'#fcee0a'});
      ringFx(p.x,p.y,96,'#fcee0a',6);
      burst(p.x,p.y,'#ff7a1a',18,380,0.5,5);
      burst(p.x,p.y,'#8a94a2',10,260,0.55,5);
      queryEnemies(p.x,p.y,170,function(e){
        if (e.dead) return false;
        var dd=Math.sqrt(dist2(p.x,p.y,e.x,e.y))||1;
        if (dd>148+e.r) return false;
        e.slowT=Math.max(e.slowT||0,0.7);
        damageEnemy(e,dmg,(e.x-p.x)/dd*720,(e.y-p.y)/dd*720,{heavy:true,showText:true,spark:'#ff7a1a'});
        return false;
      });
      G.hitstop=Math.max(G.hitstop,0.045);
      dmgText(p.x,p.y-84,'金剛手臂 · 震地重拳',true,'#ff7a1a');
    } else { /* cannon: charge first, fire in updateArmSkill charge branch */
      arm.charge=0.55;
      setAtk('gun',0.55,1,ang);
      sfx('mark');
      ringFx(p.x,p.y-24,44,'#ff2e88',5);
      dmgText(p.x,p.y-78,'手炮蓄力…',false,'#ff2e88');
    }
  }

  /* ---------- weapons (upgrade skills) ---------- */
  function updateWeapons(dt){
    updateBasic(dt);
    updateArmSkill(dt);
    var rdt = dt;
    var coolLv = skillLv('coolant');
    if (coolLv) dt = dt * (1 + coolLv * 0.06 + (coolLv >= 5 ? 0.08 : 0)); /* 氮冷協議: skill clocks run faster */
    var p = G.player, fr = fireRateMult();
    /* katana orbit */
    var kLv = skillLv('katana'), kEvo = skillEvo('katana');
    if (kLv){
      G.timers.katana -= dt;
      var kCore = coreLv('katanaCore');
      var blades = kEvo ? 8 : kLv+1;
      var innerBlades = kEvo ? 6 : 0;
      var rad = rng(katanaRad(kLv) + kCore*11);
      var rot = G.t * (2.6 + kLv*0.35) * (p.berserk>0?1.5:1);
      G.katanaState = { blades:blades, inner:innerBlades, rad:rad, rot:rot, lv:(kEvo?5:Math.min(kLv,4)) };
      /* cut-wind: one whoosh per blade pass near the front, paced by
         the ring's rotation so faster/higher rings hiss faster —
         alternating pitch, throttled in sfx() so it never stacks */
      G.timers.katanaWind = (G.timers.katanaWind == null ? 0.3 : G.timers.katanaWind) - dt;
      if (G.timers.katanaWind <= 0){
        var windRate = 2.6 + kLv*0.35;
        G.timers.katanaWind = Math.PI / (windRate * (p.berserk>0?1.5:1)) * (kEvo?0.8:1);
        G.katanaWindFlip = !G.katanaWindFlip;
        sfx('bladeWind', (G.katanaWindFlip ? 0.94 : 1.09) * (kEvo?1.12:1));
      }
      if (G.timers.katana <= 0){
        G.timers.katana = kEvo ? 0.18 : 0.22;
        var ringsHit = [{ n:blades, r:rad, dir:1, mul:1, hit:30 }];
        if (innerBlades) ringsHit.push({ n:innerBlades, r:rad*0.62, dir:-1, mul:0.72, hit:26 });
        ringsHit.forEach(function(ring){
          for (var b=0;b<ring.n;b++){
            var a = ring.dir*rot*(ring.dir<0?1.35:1) + b/ring.n*Math.PI*2;
            var bx = p.x + Math.cos(a)*ring.r, by = p.y + Math.sin(a)*ring.r*0.72;
            if (kLv>=3 && G.parts.length < partCapEff()*0.8 && Math.random() < (kEvo?0.8:0.55) * (crowdLoad()>=2?0.35:1))
              trailParticle(bx, by-18, ring.dir<0 ? '#ff2e4d' : '#ff9100');
            queryEnemies(bx,by,ring.hit+56,function(e){
              if (e.dead) return false;
              if (dist2(bx,by,e.x,e.y) < (ring.hit+e.r)*(ring.hit+e.r)){
                var d = Math.sqrt(dist2(p.x,p.y,e.x,e.y))||1;
                damageEnemy(e, katanaDmg(kLv)*ring.mul, (e.x-p.x)/d*260, (e.y-p.y)/d*260,
                  { color: ring.dir<0 ? '#ffb3c8' : '#f5f0c8', slash:true });
              }
              return false;
            });
          }
        });
      }
      if (kLv>=3){
        G.timers.nova -= dt;
        if (G.timers.nova <= 0){
          var novaTgt = nearestEnemy(p.x,p.y,rng(kEvo?330:255));
          if (novaTgt){
            var kTier = fxTier(kEvo?5:Math.min(kLv,4)), kCol = skillFxColor('katana',kEvo?5:Math.min(kLv,4)),
                kCol2 = skillFxColor2('katana',kEvo?5:Math.min(kLv,4));
            G.timers.nova = (kEvo?2.1:3.6)/fr;
            var na = Math.atan2(novaTgt.y-p.y, novaTgt.x-p.x);
            p.face = Math.cos(na)>=0?1:-1;
            setAtk('slashHeavy',0.54,1,na); sfx('slashHeavy');
            if (kEvo){
              /* awakening: three-way fan of blade waves, red core */
              var waveMul = 1 + coreLv('katanaCore')*0.14;
              [-0.55,0,0.55].forEach(function(off,fi){
                slashFx(p.x,p.y-6,na+off,fi===1?1.6:1.2,rng(fi===1?262:228),
                  fi===1?kCol:'#ffffff',fi===0?-1:1,fi===1,
                  { tier:3, color2:kCol2 });
                coneHit(na+off,fi===1?1.6:1.2,rng(fi===1?262:228),(fi===1?72:44)*waveMul,400,
                  { heavy:fi===1, showText:fi===1, spark:kCol });
              });
              ringFx(p.x,p.y,rad*1.08,kCol,7,{ tier:3, color2:kCol2 });
              ringFx(p.x,p.y,rad+38,kCol2,5,{ tier:3, color2:kCol });
              burst(p.x,p.y-20,kCol2,12,300,0.5,4);
            } else {
              slashFx(p.x,p.y-6,na,1.35,rad+rng(64),kCol,1,true,{ tier:2, color2:'#ffffff' });
              coneHit(na,1.35,rad+rng(64),36,320,{ heavy:true, showText:true, spark:kCol });
            }
            G.hitstop=Math.max(G.hitstop,0.03);
          } else G.timers.nova = 0.2;
        }
      }
    } else G.katanaState = null;

    /* hack chain lightning */
    var hLv = skillLv('hack'), hEvo = skillEvo('hack');
    if (hLv){
      G.timers.hack -= dt;
      if (G.timers.hack <= 0){
        var first = nearestEnemy(p.x,p.y,rng(hackTargetRad(hLv)));
        if (first){
          G.timers.hack = (hEvo?1.0:1.3)/fr;
          setAtk('hack',0.44,1,Math.atan2(first.y-p.y,first.x-p.x)); sfx('zap');
          var jumps = (hEvo ? 9 : hackJumps(hLv)) + (coreLv('hackCore')>=2 ? 1 : 0);
          var hTier = fxTier(hEvo?5:Math.min(hLv,4)), hCol = skillFxColor('hack',hEvo?5:Math.min(hLv,4)),
              hCol2 = skillFxColor2('hack',hEvo?5:Math.min(hLv,4));
          if (hEvo){
            ringFx(first.x,first.y,110,hCol,7,{ tier:3, color2:hCol2 });
            glitchFx(first.x,first.y-16,hCol2,{ tier:3, color2:hCol });
            burst(first.x,first.y-14,hCol2,14,320,0.5,4);
          }
          var hitSet = [], from = { x:p.x, y:p.y-26 }, cur = first;
          for (var j2=0;j2<jumps && cur;j2++){
            if (!fxFull(hTier)) G.fx.push({ kind:'bolt', bw:true, x1:from.x, y1:from.y, x2:cur.x, y2:cur.y-8,
              life:hTier>=3?0.34:0.24, maxLife:hTier>=3?0.34:0.24, seed:Math.random()*100,
              color:hCol, tier:hTier, color2:hCol2 });
            if (hLv>=3) sparkFx(cur.x,cur.y-12,rand(0,6.28),hCol,hTier>=3?9:6,
              { tier:hTier, color2:hCol2 });
            if (Math.random() < 0.3 && G.codeFx.length < (crowdLoad() >= 2 ? 6 : 14))
              G.codeFx.push({ x:cur.x+rand(-14,14), y:cur.y-44, life:0.5, maxLife:0.5, color:'#ff4060',
                glyph:'01アイウエオカキクケコサシスセソ<>/\\#'.charAt(Math.floor(rand(0,24))) });
            hitSet.push(cur); cur.glitchT=0.3;
            damageEnemy(cur, hackDmg(hLv)*(1+coreLv('hackCore')*0.12)*(1-j2*0.06), rand(-60,60), rand(-60,60), { color:hCol });
            from = { x:cur.x, y:cur.y-8 };
            var next=null, jumpR=rng(hackJumpRad(hLv)), nd=jumpR*jumpR;
            queryEnemies(from.x,from.y,jumpR,function(cand){
              if (cand.dead || hitSet.indexOf(cand)>=0) return false;
              var d2=dist2(from.x,from.y,cand.x,cand.y);
              if (d2<nd){ nd=d2; next=cand; }
              return false;
            });
            cur = next;
          }
        } else G.timers.hack = 0.18;
      }
    }

    /* mantis blades: double-arm X cross slash (directional, never a plain ring) */
    var mLv = skillLv('mantis'), mEvo = skillEvo('mantis');
    if (mLv){
      G.timers.mantis -= dt;
      if (G.timers.mantis <= 0){
        var target = nearestEnemy(p.x,p.y, rng(mEvo?275:205));
        if (target){
          G.timers.mantis = (mEvo?1.9:(mLv>=3?1.85:1.55))/fr;
          var strikes = mEvo ? 3 : (mLv>=3 ? 2 : 1);
          for (var ms=0; ms<strikes; ms++){
            (function(idx){
              var doStrike=function(){
                if (!G || G.state==='over') return;
                var pp=G.player;
                var tgt=nearestEnemy(pp.x,pp.y,rng(260));
                var ang=tgt?Math.atan2(tgt.y-pp.y,tgt.x-pp.x):pp.atkDir;
                faceToward(ang);
                var big=(mEvo && idx===2);
                setAtk('mantis', big?0.5:0.42, idx%2?-1:1, ang);
                sfx(big?'slashHeavy':'mantis');
                var range=rng(big?218:mantisRad(mLv)), arc=big?2.45:1.7;
                var mTier=fxTier(mEvo?5:Math.min(mLv,4)), mCol=skillFxColor('mantis',mEvo?5:Math.min(mLv,4)),
                    mCol2=skillFxColor2('mantis',mEvo?5:Math.min(mLv,4));
                xSlashFx(pp.x,pp.y-8,ang,range,mCol,big,{ tier:mTier, color2:mCol2 });
                slashFx(pp.x,pp.y-6,ang-0.5,arc*0.8,range*0.92,'#ffffff',-1,big,
                  { tier:mTier, color2:mCol });
                slashFx(pp.x,pp.y-6,ang+0.5,arc*0.8,range*0.92,mCol,1,big,
                  { tier:mTier, color2:mCol2 });
                /* afterimage claws + edge sparks: the blades tear the air */
                slashFx(pp.x,pp.y-6,ang-0.92,arc*0.62,range*0.8,mCol2,-1,false,
                  { tier:mTier, color2:'#ffffff' });
                slashFx(pp.x,pp.y-6,ang+0.92,arc*0.62,range*0.8,'#ffffff',1,false,
                  { tier:mTier, color2:mCol });
                var tipX = pp.x + Math.cos(ang)*range*0.62,
                    tipY = pp.y - 10 + Math.sin(ang)*range*0.5;
                sparkFx(tipX,tipY,ang,mCol,big?14:9,{ tier:mTier, color2:mCol2 });
                sparkFx(pp.x+Math.cos(ang-0.7)*range*0.5,pp.y-10+Math.sin(ang-0.7)*range*0.42,
                  ang-0.7,'#ffffff',6,{ tier:mTier, color2:mCol });
                sparkFx(pp.x+Math.cos(ang+0.7)*range*0.5,pp.y-10+Math.sin(ang+0.7)*range*0.42,
                  ang+0.7,mCol2,6,{ tier:mTier, color2:'#ffffff' });
                burst(tipX,tipY,mCol,big?16:9,360,0.42,4);
                burst(tipX,tipY,'#ffffff',5,260,0.3,3);
                if (big){
                  G.pending.push({ t:0.07, fn:function(){
                    if (!G || G.state==='over') return;
                    xSlashFx(pp.x,pp.y-8,ang,range*1.08,mCol2,true,{ tier:3, color2:mCol });
                    glitchFx(tipX,tipY-8,mCol,{ tier:3, color2:mCol2 });
                  }});
                  evoEdgeFx('mantis');
                  ringFx(pp.x+Math.cos(ang)*range*0.5,pp.y+Math.sin(ang)*range*0.4,
                    130,mCol,8,{ tier:3, color2:mCol2 });
                  burst(pp.x+Math.cos(ang)*range*0.5,pp.y-16,mCol2,16,340,0.5,4);
                }
                var mDmg=mantisDmg(mLv)*((mLv>=3&&!mEvo)?0.72:1);
                var hits=coneHit(ang,arc,range,mDmg,big?680:520,
                  { heavy:big, showText:big, spark:mCol });
                if (hits){ G.hitstop=Math.max(G.hitstop,big?0.045:0.025); if (big) addShake(8); }
                if (mEvo && hits) applyPlayerHeal(Math.min(10,hits*0.6), false);
              };
              if (idx===0) doStrike();
              else G.pending.push({ t:idx*0.15, fn:doStrike });
            })(ms);
          }
        } else G.timers.mantis = 0.15;
      }
    }

    /* smart missiles */
    var sLv = skillLv('smart'), sEvo = skillEvo('smart');
    if (sLv){
      G.timers.smart -= dt;
      if (G.timers.smart <= 0){
        var tgt = nearestEnemy(p.x,p.y,rng(385));
        if (tgt){
          G.timers.smart = (sEvo?1.3:1.2)/fr;
          setAtk('gun',0.24,1,Math.atan2(tgt.y-p.y,tgt.x-p.x)); p.recoil=0.7; sfx('shoot');
          var count = sEvo ? 7 : sLv+1;
          var sTier = fxTier(sEvo?5:Math.min(sLv,4));
          for (var i4=0;i4<count;i4++){
            var a4 = -Math.PI/2 + (i4-(count-1)/2)*0.34 + rand(-0.08,0.08);
            var vx4 = Math.cos(a4)*330, vy4 = Math.sin(a4)*330;
            if (sEvo){ /* spiral launch: tangential kick, homing bends it back */
              var tang = (i4%2?1:-1)*190;
              vx4 += Math.cos(a4+Math.PI/2)*tang;
              vy4 += Math.sin(a4+Math.PI/2)*tang;
            }
            var mb=allocBullet(p.x, p.y-20, vx4, vy4, smartDmg(sLv), 1.55);
            mb.aoe=rng(smartAoe(sLv)); mb.tier=sTier; mb.homing=6.5;
            mb.color=skillFxColor('smart',sEvo?5:Math.min(sLv,4));
            mb.color2=skillFxColor2('smart',sEvo?5:Math.min(sLv,4));
            G.bullets.push(mb);
          }
          if (sEvo) burst(p.x,p.y-24,skillFxColor2('smart',5),10,220,0.4,4);
        } else G.timers.smart = 0.15;
      }
    }

    /* anti-intrusion aura tick: small damage to enemies inside the ring */
    var fwLv = skillLv('firewall');
    if (fwLv){
      if (G.firewallCharges == null) G.firewallCharges = firewallCharges(fwLv);
      G.timers.firewallRefill = (G.timers.firewallRefill == null ? firewallRefill(fwLv) : G.timers.firewallRefill) - dt;
      if (G.timers.firewallRefill <= 0){
        G.timers.firewallRefill = firewallRefill(fwLv);
        G.firewallCharges = Math.min(firewallCharges(fwLv), G.firewallCharges + 1);
      }
      G.timers.firewall = (G.timers.firewall == null ? 0.5 : G.timers.firewall) - dt;
      if (G.timers.firewall <= 0){
        G.timers.firewall = 0.5;
        var fwRad = firewallRange(fwLv);
        queryEnemies(p.x, p.y, fwRad + 56, function(e){
          if (e.dead) return false;
          var d2 = dist2(p.x, p.y - 18, e.x, e.y), rr = fwRad + e.r;
          if (d2 < rr * rr){
            var d = Math.sqrt(d2) || 1;
            damageEnemy(e, firewallTick(fwLv),
              (e.x - p.x) / d * 120, (e.y - p.y) / d * 120, { quiet:true });
          }
          return false;
        });
      }
    }

    /* clear-screen pulse: periodic ring, awakened = double nova + bullet clear */
    var puLv = skillLv('pulse');
    if (puLv){
      G.timers.pulse = (G.timers.pulse == null ? 1.2 : G.timers.pulse) - dt;
      if (G.timers.pulse <= 0){
        var puEvo = skillEvo('pulse');
        G.timers.pulse = (puEvo ? 3.2 : 3.8 - puLv * 0.22) / fr;
        var firePulse = function(mul){
          if (!G || G.state === 'over') return;
          var pp = G.player, rad2 = rng(puEvo ? 250 : pulseRad(puLv));
          var col = skillFxColor('pulse', puEvo ? 5 : Math.min(puLv, 4));
          ringFx(pp.x, pp.y, rad2, col, puEvo ? 9 : 6,
            { tier: puEvo ? 3 : (puLv >= 3 ? 2 : 1), color2:'#fcee0a' });
          burst(pp.x, pp.y - 16, col, puEvo ? 18 : 10, 320, 0.45, 4);
          sfx('boom');
          if (puEvo){
            G.ebullets = G.ebullets.filter(function(b){
              return dist2(pp.x, pp.y, b.x, b.y) > rad2 * rad2;
            });
          }
          queryEnemies(pp.x, pp.y, rad2 + 56, function(e){
            if (e.dead) return false;
            var d2 = dist2(pp.x, pp.y, e.x, e.y), rr = rad2 + e.r;
            if (d2 < rr * rr){
              var d = Math.sqrt(d2) || 1;
              damageEnemy(e, pulseDmg(puLv) * mul,
                (e.x - pp.x) / d * (puEvo ? 520 : 380),
                (e.y - pp.y) / d * (puEvo ? 520 : 380), { color: col });
            }
            return false;
          });
        };
        firePulse(1);
        if (puEvo) G.pending.push({ t:0.28, fn:function(){ firePulse(0.8); } });
        else if (puLv >= 3) ringFx(p.x, p.y, rng(pulseRad(puLv)) * 0.62,
          skillFxColor('pulse', 3), 4, { tier:2, color2:'#ffffff' });
      }
    }

    /* ===== expanded actives: each has its own shape / colour / verb ===== */
    function densestDir(range){
      var best = null, bestScore = -1;
      for (var di = 0; di < G.enemies.length; di++){
        var de = G.enemies[di];
        if (de.dead || (de.puppetT || 0) > 0) continue;
        var dd = Math.sqrt(dist2(p.x, p.y, de.x, de.y));
        if (dd > range || dd < 30) continue;
        var da = Math.atan2(de.y - p.y, de.x - p.x), score = 0;
        for (var dj = 0; dj < G.enemies.length; dj++){
          var oe = G.enemies[dj];
          if (oe.dead || (oe.puppetT || 0) > 0) continue;
          var od = Math.sqrt(dist2(p.x, p.y, oe.x, oe.y));
          if (od < range && angDiff(Math.atan2(oe.y - p.y, oe.x - p.x), da) < 0.42) score++;
        }
        if (score > bestScore){ bestScore = score; best = de; }
      }
      return best;
    }
    /* 斷線居合: white lock line, then the cut travels along it */
    var iaLv = skillLv('iaido');
    if (iaLv){
      G.timers.iaido -= dt;
      if (G.timers.iaido <= 0){
        var iaTgt = densestDir(rng(skillRange('iaido', iaLv)));
        if (iaTgt){
          var iaEvo = skillEvo('iaido');
          G.timers.iaido = (iaEvo ? 2.1 : 2.6) / fr;
          var iaAng = Math.atan2(iaTgt.y - p.y, iaTgt.x - p.x);
          var iaLen = rng(skillRange('iaido', iaLv));
          faceToward(iaAng); setAtk('slashHeavy', 0.4, 1, iaAng); sfx('slashHeavy');
          var iaCuts = iaEvo ? [-0.16, 0, 0.16] : [0];
          iaCuts.forEach(function(off, ci){
            G.pending.push({ t: ci * 0.09, fn: function(){
              if (!G || G.state === 'over') return;
              var pp = G.player, ca = iaAng + off;
              for (var ls = 0; ls <= 10; ls++){
                var lf = ls / 10;
                trailParticle(pp.x + Math.cos(ca) * iaLen * lf,
                  pp.y - 18 + Math.sin(ca) * iaLen * lf * 0.9,
                  ls % 3 === 0 ? '#fcee0a' : '#ffffff');
              }
              slashFx(pp.x + Math.cos(ca) * iaLen * 0.5, pp.y, ca, 0.5, iaLen * 0.55,
                '#ffffff', ci % 2 ? -1 : 1, true, { tier: iaEvo ? 3 : 2, color2:'#fcee0a' });
              coneHit(ca, 0.34, iaLen, iaidoDmg(iaLv) * (ci === 1 || !iaEvo ? 1 : 0.65), 420,
                { heavy:true, showText: ci === 0, spark:'#ffffff' });
            }});
          });
          dmgText(p.x, p.y - 76, '斷線居合', true, '#ffffff');
        } else G.timers.iaido = 0.25;
      }
    }
    /* 殘影協議: cyan-white clones materialise inside the crowd */
    var shdLv = skillLv('shadow');
    if (shdLv){
      G.timers.shadow -= dt;
      if (G.timers.shadow <= 0){
        var shdTgt = nearestEnemy(p.x, p.y, rng(skillRange('shadow', shdLv)));
        if (shdTgt){
          var shdEvo = skillEvo('shadow');
          G.timers.shadow = (shdEvo ? 2.8 : 3.4) / fr;
          var shdN = shadowCount(shdLv);
          sfx('mantis');
          for (var sci2 = 0; sci2 < shdN; sci2++){
            (function(idx){
              G.pending.push({ t: idx * 0.11, fn: function(){
                if (!G || G.state === 'over') return;
                var pp = G.player;
                var tgt2 = nearestEnemy(pp.x, pp.y, rng(330));
                if (!tgt2) return;
                var ca2 = idx / shdN * Math.PI * 2 + G.t;
                var cx2 = tgt2.x + Math.cos(ca2) * 44, cy2 = tgt2.y + Math.sin(ca2) * 34;
                var fa2 = Math.atan2(tgt2.y - cy2, tgt2.x - cx2);
                G.shadowFx.push({ x:cx2, y:cy2, ang:fa2, life:0.42, maxLife:0.42, evo:shdEvo });
                xSlashFx(cx2, cy2, fa2, shdEvo ? 150 : 118, '#00e5ee', shdEvo,
                  { tier: shdEvo ? 3 : 2, color2:'#ffffff' });
                glitchFx(cx2, cy2 - 20, '#a8ecf7', { tier:2 });
                queryEnemies(cx2, cy2, 150, function(e){
                  if (e.dead || (e.puppetT || 0) > 0) return false;
                  if (dist2(cx2, cy2, e.x, e.y) < 118 * 118)
                    damageEnemy(e, shadowDmg(shdLv), Math.cos(fa2) * 380, Math.sin(fa2) * 380,
                      { slash:true, color:'#a8ecf7' });
                  return false;
                });
              }});
            })(sci2);
          }
        } else G.timers.shadow = 0.3;
      }
    }
    for (var sfi = G.shadowFx.length - 1; sfi >= 0; sfi--){
      G.shadowFx[sfi].life -= rdt;
      if (G.shadowFx[sfi].life <= 0){ G.shadowFx[sfi] = G.shadowFx[G.shadowFx.length-1]; G.shadowFx.pop(); }
    }
    /* 陀螺裂空: orange saw discs spiral out and come back */
    var cyLv = skillLv('cyclone');
    if (cyLv){
      G.timers.cyclone -= dt;
      if (G.timers.cyclone <= 0 && nearestEnemy(p.x, p.y, rng(360))){
        G.timers.cyclone = (skillEvo('cyclone') ? 3.4 : 4.2) / fr;
        var cyN = cycloneCount(cyLv);
        sfx('bladeWind');
        for (var cyi = 0; cyi < cyN; cyi++)
          G.saws.push({ ang: cyi / cyN * Math.PI * 2 + G.t, t:0, dur:1.7,
            maxR: rng(skillRange('cyclone', cyLv)), lv:cyLv, hitAt:0 });
      }
    }
    for (var swi = G.saws.length - 1; swi >= 0; swi--){
      var saw = G.saws[swi];
      saw.t += rdt;
      if (saw.t >= saw.dur){ G.saws[swi] = G.saws[G.saws.length-1]; G.saws.pop(); continue; }
      var sawK = Math.sin(Math.PI * saw.t / saw.dur);
      saw.r = 34 + saw.maxR * sawK;
      saw.ang += rdt * 5.2;
      saw.x = p.x + Math.cos(saw.ang) * saw.r;
      saw.y = p.y - 14 + Math.sin(saw.ang) * saw.r * 0.78;
      if (Math.random() < 0.7) trailParticle(saw.x, saw.y, '#ff9100');
      saw.hitAt -= rdt;
      if (saw.hitAt <= 0){
        saw.hitAt = 0.22;
        queryEnemies(saw.x, saw.y, 74, function(e){
          if (e.dead || (e.puppetT || 0) > 0) return false;
          if (dist2(saw.x, saw.y, e.x, e.y) < 46 * 46){
            var d5 = Math.sqrt(dist2(p.x, p.y, e.x, e.y)) || 1;
            damageEnemy(e, cycloneDmg(saw.lv), (e.x - p.x) / d5 * 300, (e.y - p.y) / d5 * 300,
              { slash:true, color:'#ffb74d' });
          }
          return false;
        });
      }
    }
    /* 病毒蔓延: green code infection, spreads on host death */
    var viLv = skillLv('virus');
    if (viLv){
      G.timers.virus -= dt;
      if (G.timers.virus <= 0){
        var viTgt = null, viBest = 1e9;
        queryEnemies(p.x, p.y, rng(380), function(e){
          if (e.dead || (e.puppetT || 0) > 0 || (e.virusT || 0) > 1) return false;
          var d6 = dist2(p.x, p.y, e.x, e.y);
          if (d6 < viBest){ viBest = d6; viTgt = e; }
          return false;
        });
        if (viTgt){
          G.timers.virus = (skillEvo('virus') ? 1.8 : 2.4) / fr;
          viTgt.virusT = 4.5; viTgt.virusLv = viLv;
          viTgt.poisonT = Math.max(viTgt.poisonT || 0, 4.5);
          viTgt.poisonDps = Math.max(viTgt.poisonDps || 0, virusDps(viLv));
          burst(viTgt.x, viTgt.y - 16, '#39ff6a', 12, 240, 0.45, 4);
          glitchFx(viTgt.x, viTgt.y - 24, '#39ff6a', { tier:2 });
          dmgText(viTgt.x, viTgt.y - 58, '病毒感染', true, '#39ff6a');
          sfx('zap');
        } else G.timers.virus = 0.4;
      }
    }
    /* 傀儡協議: magenta strings, the strongest enemy turns on its own */
    var pu2Lv = skillLv('puppet');
    if (pu2Lv){
      G.timers.puppet -= dt;
      if (G.timers.puppet <= 0){
        var puTgt = null, puBest = -1;
        queryEnemies(p.x, p.y, rng(skillRange('puppet', pu2Lv)), function(e){
          if (e.dead || e.type === 'boss' || e.type === 'maxtac' || (e.puppetT || 0) > 0) return false;
          if (e.elite && pu2Lv < 3) return false;
          if (e.maxHp > puBest){ puBest = e.maxHp; puTgt = e; }
          return false;
        });
        if (puTgt){
          G.timers.puppet = (skillEvo('puppet') ? 5.6 : 7) / fr;
          puTgt.puppetT = puppetTime(pu2Lv); puTgt.puppetLv = pu2Lv; puTgt.puppetAtk = 0.3;
          puTgt.state = ''; puTgt.burstLeft = 0;
          if (!fxFull(2)) G.fx.push({ kind:'bolt', x1:p.x, y1:p.y - 30, x2:puTgt.x, y2:puTgt.y - 34,
            life:0.4, maxLife:0.4, seed:Math.random()*100, color:'#ff2e9e', tier:3, color2:'#b388ff' });
          ringFx(puTgt.x, puTgt.y, 72, '#ff2e9e', 6, { tier:2, color2:'#b388ff' });
          dmgText(puTgt.x, puTgt.y - 66, '傀儡協議', true, '#ff2e9e');
          sfx('hackBoom');
        } else G.timers.puppet = 0.6;
      }
    }
    /* 蜂群哨戒: cyan drones orbit and tracer-fire */
    var swLv = skillLv('swarm');
    if (swLv){
      G.timers.swarm -= dt;
      if (G.timers.swarm <= 0){
        var swTgt = nearestEnemy(p.x, p.y, rng(skillRange('swarm', swLv)));
        if (swTgt){
          G.timers.swarm = 0.55 / fr;
          var swN = shadowCount(swLv);
          var swIdx = (G.swarmIdx = ((G.swarmIdx || 0) + 1) % swN);
          var swPos = dronePos(swIdx, swN);
          var swAng = Math.atan2(swTgt.y - swPos.y, swTgt.x - swPos.x);
          var sb = allocBullet(swPos.x, swPos.y, Math.cos(swAng) * 620, Math.sin(swAng) * 620,
            swarmDmg(swLv), 0.85);
          sb.color = '#00e5ee'; sb.color2 = '#fcee0a'; sb.tier = skillEvo('swarm') ? 3 : 2;
          G.bullets.push(sb);
          sparkFx(swPos.x, swPos.y, swAng, '#00e5ee', 4, { tier:2 });
          sfx('shoot', 1.35);
        } else G.timers.swarm = 0.2;
      }
    }
    /* 黑牆裂縫: black-core red vortex that pulls the crowd in */
    var riLv = skillLv('rift');
    if (riLv){
      G.timers.rift -= dt;
      if (G.timers.rift <= 0){
        var riTgt = densestDir(rng(430));
        if (riTgt){
          G.timers.rift = (skillEvo('rift') ? 4.4 : 5.5) / fr;
          G.rifts.push({ x:riTgt.x, y:riTgt.y, t:0, dur:3 + riLv * 0.35,
            r: rng(skillRange('rift', riLv)), lv:riLv, tickAt:0 });
          ringFx(riTgt.x, riTgt.y, rng(skillRange('rift', riLv)), '#ff1744', 8, { tier:3, color2:'#0a0a0c' });
          glitchFx(riTgt.x, riTgt.y - 20, '#ff1744', { tier:3, color2:'#0a0a0c' });
          dmgText(riTgt.x, riTgt.y - 72, '黑牆裂縫', true, '#ff1744');
          sfx('berserk'); addShake(7.5);
        } else G.timers.rift = 0.4;
      }
    }
    for (var rfi = G.rifts.length - 1; rfi >= 0; rfi--){
      var rf = G.rifts[rfi];
      rf.t += rdt;
      if (rf.t >= rf.dur){ G.rifts[rfi] = G.rifts[G.rifts.length-1]; G.rifts.pop(); continue; }
      rf.tickAt -= rdt;
      var rfTick = rf.tickAt <= 0;
      if (rfTick) rf.tickAt = 0.4;
      queryEnemies(rf.x, rf.y, rf.r + 60, function(e){
        if (e.dead || e.type === 'boss' || (e.puppetT || 0) > 0) return false;
        var d7 = Math.sqrt(dist2(rf.x, rf.y, e.x, e.y)) || 1;
        if (d7 < rf.r + e.r){
          var pull = (e.elite || e.type === 'maxtac') ? 90 : 300;
          e.kx += (rf.x - e.x) / d7 * pull * rdt * 3.2;
          e.ky += (rf.y - e.y) / d7 * pull * rdt * 3.2;
          if (rfTick) damageEnemy(e, riftDmg(rf.lv), 0, 0, { quiet:true, color:'#ff1744' });
          if (Math.random() < 0.3) trailParticle(e.x, e.y - 12, '#ff1744');
        }
        return false;
      });
      if (Math.random() < 0.5)
        trailParticle(rf.x + rand(-rf.r, rf.r) * 0.7, rf.y + rand(-30, 10), '#ff1744');
    }
    /* 鎮街炮塔: hold a point, orange tracers */
    var tuLv = skillLv('turret');
    if (tuLv){
      G.timers.turret -= dt;
      var tuMax = skillEvo('turret') ? 2 : 1;
      if (G.timers.turret <= 0 && G.turrets.length < tuMax){
        G.timers.turret = 6 / fr;
        G.turrets.push({ x:p.x, y:p.y + 6, t:0, dur:8 + tuLv * 1.2, lv:tuLv,
          shootAt:0.3, ang:-Math.PI/2 });
        ringFx(p.x, p.y, 64, '#ff7a1a', 6, { tier:2, color2:'#ececea' });
        burst(p.x, p.y - 8, '#ff7a1a', 12, 240, 0.45, 4);
        dmgText(p.x, p.y - 70, '鎮街炮塔部署', true, '#ff7a1a');
        sfx('boom');
      } else if (G.timers.turret <= 0) G.timers.turret = 0.8;
    }
    for (var tui = G.turrets.length - 1; tui >= 0; tui--){
      var tu = G.turrets[tui];
      tu.t += rdt;
      if (tu.t >= tu.dur){ burst(tu.x, tu.y - 14, '#ff7a1a', 10, 220, 0.4, 4);
        G.turrets[tui] = G.turrets[G.turrets.length-1]; G.turrets.pop(); continue; }
      tu.shootAt -= rdt;
      var tuTgt = nearestEnemy(tu.x, tu.y, rng(skillRange('turret', tu.lv)));
      if (tuTgt){
        tu.ang = Math.atan2(tuTgt.y - (tu.y - 22), tuTgt.x - tu.x);
        if (tu.shootAt <= 0){
          tu.shootAt = 0.45 / fr;
          var tb = allocBullet(tu.x + Math.cos(tu.ang) * 18, tu.y - 22 + Math.sin(tu.ang) * 18,
            Math.cos(tu.ang) * 660, Math.sin(tu.ang) * 660, turretDmg(tu.lv), 0.8);
          tb.color = '#ff9100'; tb.color2 = '#ffffff'; tb.tier = 2;
          G.bullets.push(tb);
          sparkFx(tu.x + Math.cos(tu.ang) * 20, tu.y - 22 + Math.sin(tu.ang) * 20, tu.ang, '#ff9100', 5, { tier:2 });
          sfx('shoot', 0.8);
        }
      }
    }
    /* 裂街震波: orange ground-crack cone, heavy knockback */
    var quLv = skillLv('quake');
    if (quLv){
      G.timers.quake -= dt;
      if (G.timers.quake <= 0){
        var quTgt = densestDir(rng(skillRange('quake', quLv)));
        if (quTgt){
          var quEvo = skillEvo('quake');
          G.timers.quake = (quEvo ? 2.6 : 3.2) / fr;
          var quAng = Math.atan2(quTgt.y - p.y, quTgt.x - p.x);
          faceToward(quAng); setAtk('slashHeavy', 0.42, 1, quAng);
          var quWave = function(mul, delay){
            G.pending.push({ t: delay, fn: function(){
              if (!G || G.state === 'over') return;
              var pp = G.player, quR = rng(skillRange('quake', quLv));
              for (var qs = 0; qs < 14; qs++){
                var qf = qs / 14, qa = quAng + (hash2(qs, G.t) - 0.5) * 1.1;
                burst(pp.x + Math.cos(qa) * quR * qf, pp.y + Math.sin(qa) * quR * qf * 0.85,
                  qs % 3 ? '#ff7a1a' : '#ececea', 3, 260, 0.5, 5);
                trailParticle(pp.x + Math.cos(qa) * quR * qf, pp.y + Math.sin(qa) * quR * qf * 0.85, '#ff9100');
              }
              slashFx(pp.x, pp.y + 6, quAng, 1.15, quR, '#ff7a1a', 1, true,
                { tier: quEvo ? 3 : 2, color2:'#ff003c' });
              coneHit(quAng, 1.15, quR, quakeDmg(quLv) * mul, 760,
                { heavy:true, showText:true, spark:'#ff9100' });
              sfx('boom'); addShake(8.5);
            }});
          };
          quWave(1, 0);
          if (quEvo) quWave(0.75, 0.32);
        } else G.timers.quake = 0.3;
      }
    }
  }
  function dronePos(i, n){
    var p = G.player;
    var a = G.t * 2.1 + i / Math.max(1, n) * Math.PI * 2;
    return { x: p.x + Math.cos(a) * 52, y: p.y - 44 + Math.sin(a) * 20, ang:a };
  }

  /* ---------- main update ---------- */
  function update(dt){
    var p = G.player;
    buildEnemyGrid(); /* weapons / targeting query nearby cells only */
    G.t += dt;
    if (G.t - G.streakAt > 3.5) G.streak = 0;
    /* Sandevistan: player time stays real, enemy time drops to ~15% —
       near time-stop. eDt drives enemy movement, attack rhythm, charges,
       enemy bullets, hazards and the enemy animation clock (G.enemyT). */
    if (p.sande > 0){
      p.sande -= dt;
      if (p.sande <= 0){
        p.sande = 0;
        $('sandeFx').classList.remove('on');
        stopSandeHum();
        sfx('sandeEnd');               /* time snaps back: rebound */
        triggerGlitch(false);
        G.flash = Math.max(G.flash, 0.2);
        G.hitstop = Math.max(G.hitstop, 0.028);
        addShake(7);
        ringFx(p.x, p.y, 190, '#00c8d8', 7);
        ringFx(p.x, p.y, 120, '#fcee0a', 6);
        ringFx(p.x, p.y, 64, '#ffffff', 5);
        dmgText(p.x, p.y - 74, '時間回彈', true, '#00c8d8');
        /* kills during slow-time may already have refilled the charge */
        if (sandeReady() && !p.sandeReadyNotified){
          p.sandeReadyNotified = true;
          if (!sandeAuto){ sfx('sandeReady'); pulseSandeBtn();
            showToast('神經緩時已再次充滿'); }
        }
      }
    }
    if (p.sande > 0) startSandeHum(); /* no-op while already humming */
    /* auto slow-time: full charge releases itself (waits out dash/lunge
       and level-up/pause because update only runs while playing) */
    if (sandeAuto && G.state === 'playing' && p.sande <= 0 &&
        p.dashTime <= 0 && p.lungeT <= 0 && sandeReady()) tryDash();
    var eDt = dt * (p.sande > 0 ? ENEMY_TIME_SCALE : 1);
    G.enemyT = (G.enemyT || 0) + eDt;

    /* movement input */
    var mx = 0, my = 0;
    if (keys['arrowleft']||keys['a']) mx -= 1;
    if (keys['arrowright']||keys['d']) mx += 1;
    if (keys['arrowup']||keys['w']) my -= 1;
    if (keys['arrowdown']||keys['s']) my += 1;
    if (joy.active && (Math.abs(joy.dx)>0.08 || Math.abs(joy.dy)>0.08)){ mx = joy.dx; my = joy.dy; }
    var ml = Math.sqrt(mx*mx+my*my);
    var inputMoving = ml > 0.05;
    p.turnT = Math.max(0, (p.turnT || 0) - dt * 5.5);
    if (inputMoving){
      mx/=Math.max(1,ml); my/=Math.max(1,ml);
      var newAng = Math.atan2(my,mx);
      /* sharp direction change: body twists into the turn for a beat */
      if (angDiff(newAng, p.moveAng) > 1.9) p.turnT = 1;
      p.moveAng = newAng;
      if (Math.abs(mx) > 0.1 && (p.lungeT <= 0 || p.lungeT > p.lungeDur * 0.65)){
        var newFace = mx > 0 ? 1 : -1;
        if (newFace !== p.face) p.turnT = 1;
        p.face = newFace;
      }
    }
    /* velocity-smoothed movement: accelerate/decelerate toward the
       input velocity instead of snapping between 0 and full speed,
       so starts, stops and turns glide. Dash and lunge override. */
    if (p.dashTime > 0){
      p.dashTime -= dt;
      var dashSpd = p.dashSpeed || 1020;
      p.vx = p.dashDx * dashSpd; p.vy = p.dashDy * dashSpd;
      p.x += p.vx * dt; p.y += p.vy * dt;
      if (p.dashTime <= 0){ p.vx *= 0.32; p.vy *= 0.32; }
      if (skillLv('speed')>=5){
        for (var i=0;i<G.enemies.length;i++){
          var de=G.enemies[i]; if (de.dead) continue;
          if (dist2(p.x,p.y,de.x,de.y) < (26+de.r)*(26+de.r) && de.hitCd<=0){
            de.hitCd = 0.4;
            damageEnemy(de, 34, p.dashDx*380, p.dashDy*380, { color:'#b8bcc2', slash:true });
          }
        }
      }
    } else if (p.lungeT > 0){
      p.lungeT += dt;
      /* profile keyed to DISTANCE covered, not time: enters fast,
         peaks mid-slide, exits still moving — never a dead stop,
         never rebound, and arrival timing holds even from a standstill */
      var lk = clamp(p.lungeTravel / Math.max(1, p.lungeDist), 0, 1);
      var lAvg = p.lungeDist / p.lungeDur * 1.12;
      var lSpd = lAvg * (0.85 + 0.65 * Math.sin(Math.PI * lk)) / 1.264;
      var spL = playerSpeed();
      /* live steering: input blends in weakly at first (the cut keeps
         its line), fully by the end (chain straight into movement) */
      var steer = 0.3 + 0.7 * lk;
      var dvxL = p.lungeDx * lSpd + (inputMoving ? mx * spL * steer : 0);
      var dvyL = p.lungeDy * lSpd + (inputMoving ? my * spL * steer : 0);
      /* accelerate toward desired velocity instead of snapping to it */
      var maxDL = 14000 * dt; /* firm but finite: turns sweep, not snap */
      var ddxL = dvxL - p.vx, ddyL = dvyL - p.vy;
      var ddL = Math.sqrt(ddxL * ddxL + ddyL * ddyL);
      if (ddL > maxDL){ ddxL *= maxDL / ddL; ddyL *= maxDL / ddL; }
      p.vx += ddxL; p.vy += ddyL;
      var stepX = p.vx * dt, stepY = p.vy * dt;
      p.x += stepX; p.y += stepY;
      p.lungeTravel += stepX * p.lungeDx + stepY * p.lungeDy;
      if (p.lungeTravel >= p.lungeDist || p.lungeT >= p.lungeDur * 1.9){
        p.lungeT = 0;
        /* exit carry: blend current glide velocity into normal
           movement — landing stays in front, momentum decays through
           the ordinary acceleration curve, no snap-back, no dead stop */
        if (inputMoving){
          p.vx = p.vx * 0.45 + (mx * spL * 0.92 + p.lungeDx * spL * 0.25) * 0.55;
          p.vy = p.vy * 0.45 + (my * spL * 0.92 + p.lungeDy * spL * 0.25) * 0.55;
        } else {
          var fwdV = p.vx * p.lungeDx + p.vy * p.lungeDy;
          var carry = clamp(fwdV, spL * 0.85, spL * 1.55);
          var latX = p.vx - p.lungeDx * fwdV, latY = p.vy - p.lungeDy * fwdV;
          p.vx = p.lungeDx * carry + latX * 0.4;
          p.vy = p.lungeDy * carry + latY * 0.4;
        }
        var lfn = p.lungeFn; p.lungeFn = null;
        if (lfn) lfn();
      }
    } else {
      var sp = playerSpeed();
      var dvx = inputMoving ? mx * sp : 0, dvy = inputMoving ? my * sp : 0;
      var maxD = (inputMoving ? 2700 : 3200) * dt;
      var dvdx = dvx - p.vx, dvdy = dvy - p.vy;
      var dvd = Math.sqrt(dvdx*dvdx + dvdy*dvdy);
      if (dvd > maxD){ dvdx *= maxD / dvd; dvdy *= maxD / dvd; }
      p.vx += dvdx; p.vy += dvdy;
      p.x += p.vx * dt; p.y += p.vy * dt;
    }
    var speedMag = Math.sqrt(p.vx*p.vx + p.vy*p.vy);
    p.moving = speedMag > 26 || p.dashTime > 0 || p.lungeT > 0;
    if (p.moving) p.stillT = Math.max(0, (p.stillT || 0) - dt * 3);
    else p.stillT = Math.min(1.6, (p.stillT || 0) + dt);
    /* stride rate follows actual ground speed, easing in/out with it */
    if (p.moving)
      p.walkPhase += dt * (p.dashTime>0 ? 30 :
        clamp(speedMag/16, 4, 19) * (p.berserk>0 ? 1.22 : 1));
    p.atkAnim = Math.max(0, p.atkAnim - dt);
    p.recoil = Math.max(0, (p.recoil||0) * Math.exp(-dt * 9) - dt * 1.2);
    p.hurtCd = Math.max(0, p.hurtCd - dt);
    p.hurtT = Math.max(0, (p.hurtT || 0) - dt);
    p.hurtDirT = Math.max(0, (p.hurtDirT || 0) - dt);
    /* afterimages: Sandevistan leaves a dense chain of RGB-split ghosts
       (David-style, original drawing); berserk leaves red glitch ghosts */
    p.trailAt -= dt;
    var wantTrail = p.lungeT > 0 ||
                    (p.sande > 0 && (p.dashTime > 0 || p.moving)) ||
                    (p.berserk > 0 && (p.dashTime > 0 || p.moving)) ||
                    (skillLv('speed')>=5 && p.dashTime > 0);
    /* lunge/dash ghosts spawn by DISTANCE travelled (every ~13px), so
       the chain is continuous at any speed instead of time-spaced gaps;
       ambient sande/berserk ghosts stay time-spaced */
    var trailDue = false;
    if (wantTrail && (p.lungeT > 0 || p.dashTime > 0)){
      var tdx = p.x - (p.trailX || 0), tdy = p.y - (p.trailY || 0);
      if (tdx * tdx + tdy * tdy >= 13 * 13) trailDue = true;
    } else if (wantTrail && p.trailAt <= 0) trailDue = true;
    if (trailDue){
      p.trailAt = 0.068;
      p.trailX = p.x; p.trailY = p.y;
      var tKind = p.sande > 0 ? 'sande' : (p.berserk > 0 ? 'berserk' : 'speed');
      var tLife = p.dashTime > 0 ? 0.6 : (p.lungeT > 0 ? 0.4 : 0.52);
      p.trail.push({ x:p.x, y:p.y + 4, face:p.face, dir:dirIndex(p.dirAng != null ? p.dirAng : p.moveAng), life:tLife, maxLife:tLife,
        walk:p.walkPhase, kind:tKind,
        ang:p.dashTime > 0 ? Math.atan2(p.dashDy, p.dashDx) :
          (p.lungeT > 0 ? Math.atan2(p.lungeDy, p.lungeDx) : p.moveAng),
        s:p.berserk > 0 ? 1.38 : 1.2 });
      var trailCap = crowdLoad() >= 2 ? 10 : 18;
      while (p.trail.length > trailCap) p.trail.shift();
    }
    for (var ti=p.trail.length-1; ti>=0; ti--){
      p.trail[ti].life -= dt;
      if (p.trail[ti].life<=0){ p.trail[ti]=p.trail[p.trail.length-1]; p.trail.pop(); }
    }

    /* psych / berserk transform / weak */
    if (p.weak > 0) p.weak = Math.max(0, p.weak - dt);
    if (p.berserk > 0){
      p.berserk -= dt;
      p.psych = clamp(p.berserk / berserkTime() * 100, 0, 100); /* bar burns down */
      p.hp -= BERSERK_DRAIN * dt; /* the transform eats the body */
      if (Math.random() < 0.5)
        trailParticle(p.x + rand(-14,14), p.y - rand(6,46), Math.random()<0.5 ? '#ff1744' : '#fcee0a');
      if (p.hp <= 1){ p.hp = 1; endBerserk(); }
      else if (p.berserk <= 0) endBerserk();
    } else if (p.psych >= 100){
      startBerserk(); /* filled during level-up: transform now */
    } else {
      /* slow decay only; kills / hurt / dash / chrome push it up fast */
      p.psych = clamp(p.psych - dt * 0.025, 0, 100); /* gentle decay: slower gains still accumulate */
      if (p.psych < 60) p.psychWarned = false;
    }
    /* shield regen + heart regen */
    if (G.firewallFlash > 0) G.firewallFlash -= dt;
    var shLv = skillLv('shield');
    p.maxShield = (p.shieldBase != null ? p.shieldBase : p.cls.shield) + shLv*22 + (shLv>=5?22:0); /* guild/core/boost shield survives the per-frame recompute */
    if (G.t > p.shieldRegenAt && p.shield < p.maxShield)
      p.shield = clamp(p.shield + dt*((shLv>=5?30:14) + (p.cls.id==='merc'?12:0)), 0, p.maxShield);
    /* per-second regen: 奈米修復 every level + 義體心臟滿階 bonus */
    var regenRate = regenPerSec(skillLv('regen')) + (skillLv('heart')>=5 ? 3 : 0);
    if (regenRate > 0 && p.hp > 0)
      applyPlayerHeal(dt*regenRate, false); /* inverts during berserk */
    /* ambient passive particles, hard-capped for perf / eye strain */
    var ocLv = skillLv('overclock');
    if (ocLv>=3 && G.parts.length < partCapEff()*0.7 && Math.random() < (ocLv>=5?0.5:0.28))
      trailParticle(p.x + rand(-18,18), p.y - rand(4,48),
        Math.random() < 0.3 && ocLv>=5 ? '#ff003c' : '#fcee0a');
    if (skillLv('heart')>=5 && G.parts.length < partCapEff()*0.7 && Math.random() < 0.3)
      trailParticle(p.x + rand(-12,12), p.y - rand(10,44),
        Math.random() < 0.5 ? '#ff003c' : '#fcee0a');
    var regenLv = skillLv('regen');
    if (regenLv>=3 && p.hp < p.maxHp && G.parts.length < partCapEff()*0.7 &&
        Math.random() < (regenLv>=5 ? 0.42 : 0.24))
      trailParticle(p.x + rand(-14,14), p.y - rand(4,40),
        Math.random() < 0.6 ? '#7dff6a' : '#00c8d8');
    var powerLv = skillLv('power');
    if (powerLv>=3 && G.parts.length < partCapEff()*0.7 &&
        Math.random() < (powerLv>=5 ? 0.42 : 0.24))
      trailParticle(p.x + rand(-18,18), p.y - rand(4,48),
        Math.random() < 0.5 ? '#ff003c' : '#fcee0a');
    /* new passive ambience: each reads differently at a glance */
    var brLv2 = skillLv('bloodrage');
    if (brLv2 && G.parts.length < partCapEff()*0.7){
      var brK2 = 1 - clamp(p.hp / Math.max(1, p.maxHp), 0, 1);
      if (Math.random() < 0.1 + brK2 * 0.55)
        trailParticle(p.x + rand(-16,16), p.y - rand(2,44),
          Math.random() < 0.7 ? '#ff1744' : '#fcee0a');
    }
    if (skillLv('coolant') >= 3 && Math.random() < 0.3)
      trailParticle(p.x + rand(-18,18), p.y - rand(6,46),
        Math.random() < 0.6 ? '#a8ecf7' : '#ffffff');
    if (skillLv('backup') && !p.backupUsed && Math.random() < 0.16)
      trailParticle(p.x + rand(-8,8), p.y - rand(58,72), '#ffffff');
    if (skillLv('thorns') >= 3 && Math.random() < 0.18)
      trailParticle(p.x + rand(-20,20), p.y - rand(2,40),
        Math.random() < 0.5 ? '#8a94a2' : '#39ff6a');

    updateSpawning(eDt);
    updateWeapons(dt);

    for (var dfi = G.dropFx.length - 1; dfi >= 0; dfi--){
      G.dropFx[dfi].t -= dt;
      if (G.dropFx[dfi].t <= 0){ G.dropFx[dfi] = G.dropFx[G.dropFx.length-1]; G.dropFx.pop(); }
    }
    /* missile / slam hazard zones: telegraphed, Sandevistan slows them too */
    for (var hi=G.hazards.length-1;hi>=0;hi--){
      var hz=G.hazards[hi]; hz.t-=eDt;
      if (hz.t<=0){
        ringFx(hz.x,hz.y,hz.r,'#ff1744',8);
        burst(hz.x,hz.y,'#ff5252',16,340,0.5,5);
        burst(hz.x,hz.y,'#ffffff',6,220,0.3,4);
        sfx('boom'); addShake(7);
        if (dist2(hz.x,hz.y,p.x,p.y) < hz.r*hz.r) hurtPlayer(hz.dmg, hz.x, hz.y);
        G.hazards[hi]=G.hazards[G.hazards.length-1]; G.hazards.pop();
      }
    }

    /* enemies: faction tactics — melee encircles, ranged suppresses */
    for (var i2=G.enemies.length-1;i2>=0;i2--){
      var e = G.enemies[i2];
      if (e.dead){ G.enemies[i2]=G.enemies[G.enemies.length-1]; G.enemies.pop(); continue; }
      e.flash = Math.max(0, e.flash-eDt);
      e.hitT = Math.max(0, (e.hitT || 0) - eDt);
      if ((e.hpGhostT || 0) > 0) e.hpGhostT -= eDt;
      else if ((e.hpGhostFrac || 0) > e.hp / Math.max(1, e.maxHp))
        e.hpGhostFrac = Math.max(e.hp / Math.max(1, e.maxHp),
          e.hpGhostFrac - eDt * 1.6);
      e.glitchT = Math.max(0, (e.glitchT||0)-eDt);
      e.markT = Math.max(0, (e.markT||0)-eDt);
      if ((e.virusT || 0) > 0){
        e.virusT -= eDt;
        if (Math.random() < 0.4) trailParticle(e.x + rand(-10,10), e.y - rand(8,38), '#39ff6a');
      }
      if ((e.puppetT || 0) > 0) e.puppetT -= eDt;
      e.hitCd = Math.max(0, e.hitCd-eDt);
      e.touchCd = Math.max(0, e.touchCd-eDt);
      e.atkCd = Math.max(0, (e.atkCd||0)-eDt);
      e.slowT = Math.max(0, (e.slowT||0)-eDt);
      if ((e.poisonT||0)>0 || (e.burnT||0)>0){
        e.poisonT=Math.max(0,(e.poisonT||0)-dt);
        e.burnT=Math.max(0,(e.burnT||0)-dt);
        e.dotT=(e.dotT||0)-dt;
        if (Math.random()<0.35) trailParticle(e.x+rand(-8,8),e.y-rand(8,34),
          (e.burnT>0&&Math.random()<0.6)?'#ff7a1a':'#7dff6a');
        if (e.dotT<=0){
          e.dotT=0.5;
          var dotDmg=((e.poisonT>0?(e.poisonDps||9):0)+(e.burnT>0?(e.burnDps||12):0))*0.5;
          if (dotDmg>0) damageEnemy(e,dotDmg,0,0,{quiet:true,noChain:true,
            color:e.burnT>0?'#ff7a1a':'#7dff6a'});
          if (e.dead){ G.enemies[i2]=G.enemies[G.enemies.length-1]; G.enemies.pop(); continue; }
        }
      }
      var dx = p.x-e.x, dy = p.y-e.y, d = Math.sqrt(dx*dx+dy*dy)||1;
      var ux = dx/d, uy = dy/d, vx = 0, vy = 0;
      var role = ENEMY_TYPES[e.type].role;

      if ((e.puppetT || 0) > 0){
        /* 傀儡協議: magenta strings — it hunts its own faction */
        var puT2 = null, puD2 = 460 * 460;
        for (var pui = 0; pui < G.enemies.length; pui++){
          var pe = G.enemies[pui];
          if (pe.dead || pe === e || (pe.puppetT || 0) > 0) continue;
          var pd2 = dist2(e.x, e.y, pe.x, pe.y);
          if (pd2 < puD2){ puD2 = pd2; puT2 = pe; }
        }
        if (puT2){
          var pdx = puT2.x - e.x, pdy = puT2.y - e.y, pd = Math.sqrt(pdx*pdx + pdy*pdy) || 1;
          vx = pdx / pd * e.speed * 1.25; vy = pdy / pd * e.speed * 1.25;
          e.puppetAtk = (e.puppetAtk || 0) - eDt;
          if (pd < 92 && e.puppetAtk <= 0){
            e.puppetAtk = 0.5;
            slashFx(e.x, e.y - 10, Math.atan2(pdy, pdx), 1.3, 92, '#ff2e9e', 1, true,
              { tier:2, color2:'#b388ff' });
            damageEnemy(puT2, 24 * Math.pow(1.4, (e.puppetLv || 1) - 1) + e.dmg * 1.2,
              pdx / pd * 420, pdy / pd * 420, { puppetHit:true, slash:true, color:'#ff2e9e' });
            sfx('slash');
          }
        } else { vx = ux * e.speed * 0.4; vy = uy * e.speed * 0.4; }
        if (Math.random() < 0.5) trailParticle(e.x + rand(-8,8), e.y - rand(20,48), '#ff2e9e');
        e.walkPhase += eDt * clamp(e.speed / 11, 8, 16);
      } else if (e.type === 'boss'){
        var frac = e.hp/Math.max(1,e.maxHp);
        var newPhase = frac > 0.66 ? 1 : (frac > 0.33 ? 2 : 3);
        if (newPhase > e.phase){
          e.phase = newPhase;
          showBanner(newPhase===2 ? '碎骨型 · 第二階段' : '碎骨型 · 最終階段',
            newPhase===2 ? '飛彈齊射加密 — 它也會開神經緩時了' : '全義體超載 — 飛彈、彈幕與神經緩時全開');
          triggerGlitch(true); sfx('berserk'); addShake(9);
          e.missileAt = Math.min(e.missileAt,0.7); e.summonAt = Math.min(e.summonAt,1.2);
          e.sandeAt = Math.min(e.sandeAt==null?9:e.sandeAt, newPhase===3?4.5:6);
          ringFx(e.x,e.y,220,'#ff1744',8); glitchFx(e.x,e.y-44,'#ff1744');
        }
        e.chargeAt-=eDt; e.missileAt-=eDt; e.summonAt-=eDt; e.slamAt-=eDt; e.shootAt-=eDt;
        e.sandeAt=(e.sandeAt==null?9:e.sandeAt)-eDt;
        e.stateT-=eDt;
        if (e.state==='windup'){
          vx=-ux*26; vy=-uy*26; e.glitchT=Math.max(e.glitchT,0.08);
          if (e.stateT<=0){ e.state='charge'; e.stateT=e.phase===3?0.82:0.72; e.charging=e.stateT; sfx('berserk'); }
        } else if (e.state==='charge'){
          var cSpd=e.phase===3?760:665;
          vx=e.lockDx*cSpd; vy=e.lockDy*cSpd;
          if (Math.random()<0.75) burst(e.x+rand(-34,34),e.y+34,'#ff5252',2,110,0.32,4);
          if (e.stateT<=0){ e.state='recover'; e.stateT=0.55; e.charging=0; }
        } else if (e.state==='slamWind'){
          vx=ux*18; vy=uy*18;
          if (e.stateT<=0){
            e.state='recover'; e.stateT=0.7;
            ringFx(e.x,e.y,188,'#ff1744',10); burst(e.x,e.y,'#ff5252',24,440,0.55,6);
            sfx('boom'); addShake(10);
            if (d<188) hurtPlayer(e.dmg*1.15, e.x, e.y);
          }
        } else if (e.state==='sandeWind'){
          /* boss neural slow-time: 0.75s glitch warning, then dash slashes.
             Driven by eDt, so the player's own slow-time counters it. */
          vx=ux*14; vy=uy*14; e.glitchT=Math.max(e.glitchT,0.1);
          if (Math.random()<0.8) trailParticle(e.x+rand(-30,30),e.y-rand(0,70),Math.random()<0.5?'#ff8a80':'#ff1744');
          if (e.stateT<=0){
            e.state='sandeDash'; e.stateT=e.phase===3?2.0:1.7;
            e.dashT=0; e.sandeDashAt=0.12;
            triggerGlitch(true); sfx('slashHeavy');
            ringFx(e.x,e.y,150,'#ff8a80',7); ringFx(e.x,e.y,96,'#ff1744',6);
          }
        } else if (e.state==='sandeDash'){
          e.sandeDashAt-=eDt; e.glitchT=Math.max(e.glitchT,0.06);
          if (e.dashT>0){
            e.dashT-=eDt;
            vx=e.lockDx*1040; vy=e.lockDy*1040;
            trailParticle(e.x+rand(-16,16),e.y-rand(4,54),'#ff8a80');
            trailParticle(e.x+rand(-16,16),e.y-rand(4,54),'#ff1744');
          } else {
            /* orbit in fast, re-aim at the player's predicted spot */
            vx=(ux-uy*0.55)*380; vy=(uy+ux*0.55)*380;
            if (e.sandeDashAt<=0 && e.stateT>0.25){
              var aimX=p.x+(p.moving?Math.cos(p.moveAng)*playerSpeed()*0.32:0);
              var aimY=p.y+(p.moving?Math.sin(p.moveAng)*playerSpeed()*0.32:0);
              var adx=aimX-e.x, ady=aimY-e.y, ad=Math.sqrt(adx*adx+ady*ady)||1;
              e.lockDx=adx/ad; e.lockDy=ady/ad;
              e.dashT=0.30; e.sandeDashAt=0.64;
              slashFx(e.x,e.y-24,Math.atan2(e.lockDy,e.lockDx),1.5,150,'#ff1744',1,true);
              glitchFx(e.x,e.y-40,'#ff2e63'); sfx('slash');
            }
          }
          if (e.stateT<=0){
            e.state='recover'; e.stateT=0.75; e.dashT=0;
            e.sandeAt=e.phase===3?8:(e.phase===2?9.5:11.5); /* long cooldown, no chaining */
            showToast('碎骨型神經緩時結束 — 反擊窗口！');
          }
        } else if (e.state==='recover'){
          vx=ux*e.speed*0.35; vy=uy*e.speed*0.35;
          if (e.stateT<=0) e.state='';
        } else {
          var bSpd=e.speed*(e.phase===3?1.3:1.05);
          vx=ux*bSpd; vy=uy*bSpd;
          if (e.sandeAt<=0 && d>170 && d<740){
            e.state='sandeWind'; e.stateT=0.75; e.lockDx=ux; e.lockDy=uy;
            showToast('⚠ 碎骨型開啟神經緩時 — 保持移動，或開你的神經緩時對抗！');
            dmgText(e.x,e.y-96,'神經緩時',true,'#ff5252');
            triggerGlitch(true); sfx('berserk'); addShake(8);
            ringFx(e.x,e.y,190,'#ff1744',8); glitchFx(e.x,e.y-48,'#ff2e63');
          } else if (d<150 && e.slamAt<=0){
            e.state='slamWind'; e.stateT=0.58; e.slamAt=e.phase===3?3.4:4.4;
            showToast('碎骨型重擊蓄勢 — 離開紅圈！'); sfx('mark');
          } else if (d>215 && d<680 && e.chargeAt<=0){
            e.state='windup'; e.stateT=0.65; e.lockDx=ux; e.lockDy=uy;
            e.chargeAt=e.phase===3?3.6:4.6;
            showToast('碎骨型衝鋒鎖定 — 橫移或開神經緩時！'); sfx('mark');
          }
        }
        if (e.missileAt<=0 && e.state!=='charge' && e.state!=='sandeDash' && e.state!=='sandeWind' && d<800){
          /* signature missile volley: red ground circles, 1.05s to walk out.
             One locks the player's predicted spot, the rest ring around with
             gaps — always dodgeable by moving, never a guaranteed hit. */
          e.missileAt=e.phase===3?3.5:(e.phase===2?4.2:5.0);
          var mCount=e.phase===3?13:(e.phase===2?10:7);
          var lead=p.moving?70:0;
          for (var mi=0;mi<mCount;mi++){
            var ma=rand(0,Math.PI*2), mr=mi===0?0:rand(105,285);
            G.hazards.push({ x:p.x+Math.cos(ma)*mr+(p.moving?Math.cos(p.moveAng)*lead:0),
              y:p.y+Math.sin(ma)*mr*0.82+(p.moving?Math.sin(p.moveAng)*lead:0),
              r:94,t:1.0,maxT:1.0,dmg:(36+e.phase*7)*lateDmgMult(G.t) });
          }
          /* launch flares from the shoulder pods */
          burst(e.x-46,e.y-84,'#ff8a80',7,260,0.4,5);
          burst(e.x+46,e.y-84,'#ff1744',7,260,0.4,5);
          showToast('碎骨型飛彈齊射 — 離開地面紅圈！'); sfx('mark');
        }
        if (e.summonAt<=0 && G.enemies.length<64 && e.state!=='sandeDash'){
          e.summonAt=e.phase===3?9:12;
          spawnEnemy('corp',false,{x:e.x-90,y:e.y+40});
          spawnEnemy('corp',false,{x:e.x+90,y:e.y+40});
          if (e.phase>=3) spawnEnemy('drone',false,{x:e.x,y:e.y-90});
          showToast('碎骨型召喚企業保安'); glitchFx(e.x,e.y-50,'#ff1744');
        }
        if (e.shootAt<=0 && d<700 && e.state!=='charge' && e.state!=='windup' &&
            e.state!=='sandeDash' && e.state!=='sandeWind'){
          e.shootAt=e.phase===3?2.5:3.0;
          var fan=e.phase===3?14:(e.phase===2?11:8);
          for (var bs=0;bs<fan;bs++){
            var ba=Math.atan2(dy,dx)+(bs-(fan-1)/2)*0.14;
            G.ebullets.push({x:e.x,y:e.y-30,vx:Math.cos(ba)*368,vy:Math.sin(ba)*368,
              dmg:(20+e.phase*5)*lateDmgMult(G.t),life:3.4,kind:'boss',color:'#ff1744'});
          }
          sfx('shoot');
        }
        e.walkPhase+=eDt*((e.state==='charge'||e.state==='sandeDash')?17:clamp(e.speed/13,6,13));
      } else if (e.type === 'maxtac'){
        /* sedative taskforce hunter: relentless chase, 4-round burst
           suppression at mid range, scatter fan, and a telegraphed
           lunge slash. Never gives up the pursuit; far away it
           accelerates to re-engage instead of teleporting. */
        e.stateT -= eDt;
        e.eliteSkillAt = (e.eliteSkillAt == null ? 3.6 : e.eliteSkillAt) - eDt;
        var mtStrafe = Math.sin(G.t * 1.9 + e.seed) * 0.5;
        if (e.state === 'windup'){
          vx = ux * e.speed * 0.12; vy = uy * e.speed * 0.12;
          e.glitchT = Math.max(e.glitchT, 0.06);
          if (e.stateT <= 0){
            e.state = 'lunge'; e.stateT = 0.36; sfx('slashHeavy');
            slashFx(e.x, e.y - 24, Math.atan2(e.lockDy, e.lockDx), 1.25, 120, '#39ff6a', 1, true);
          }
        } else if (e.state === 'lunge'){
          vx = e.lockDx * 865; vy = e.lockDy * 865;
          trailParticle(e.x, e.y - 18, '#39ff6a');
          trailParticle(e.x + rand(-8,8), e.y - rand(6,40), '#baffd2');
          if (e.stateT <= 0){ e.state = ''; e.atkCd = rand(1.8, 2.5); }
        } else if (e.state === 'scatterWind'){
          vx = ux * e.speed * 0.15; vy = uy * e.speed * 0.15;
          e.glitchT = Math.max(e.glitchT, 0.06);
          if (e.stateT <= 0){
            e.state = ''; e.eliteSkillAt = rand(3.3, 4.3);
            var mtBase = Math.atan2(e.lockDy, e.lockDx);
            for (var mts = 0; mts < 9; mts++){
              var mta = mtBase + (mts - 4) * 0.12;
              G.ebullets.push({ x:e.x + Math.cos(mta) * 18, y:e.y - 26 + Math.sin(mta) * 18,
                vx:Math.cos(mta) * 428, vy:Math.sin(mta) * 428,
                dmg:e.dmg * 0.68, life:3.0, kind:'corp', color:'#ff1744' });
            }
            burst(e.x, e.y - 28, '#39ff6a', 7, 220, 0.32, 4);
            sfx('shoot');
          }
        } else {
          /* pursuit: close fast, hold ~190px firing pocket, strafe */
          var mtDir = d > 195 ? 1 : (d < 115 ? -0.5 : 0.22);
          var mtSpd = e.speed * (d > 760 ? 1.45 : (d > 460 ? 1.18 : 1));
          vx = (ux * mtDir - uy * mtStrafe * (d < 340 ? 1 : 0.25)) * mtSpd;
          vy = (uy * mtDir + ux * mtStrafe * (d < 340 ? 1 : 0.25)) * mtSpd;
          /* 4-round burst suppression */
          e.burstT -= eDt;
          if (e.burstLeft > 0 && e.burstT <= 0){
            e.burstLeft--; e.burstT = 0.11;
            var mtBa = Math.atan2(dy, dx) + rand(-0.04, 0.04);
            G.ebullets.push({ x:e.x + ux * 16, y:e.y - 26,
              vx:Math.cos(mtBa) * 452, vy:Math.sin(mtBa) * 452,
              dmg:e.dmg * 0.62, life:3.0, kind:'corp', color:'#ff1744' });
            sfx('shoot');
          }
          e.shootAt -= eDt;
          if (e.shootAt <= 0 && d > 120 && d < 480){
            e.shootAt = rand(1.55, 2.15); e.burstLeft = 6; e.burstT = 0;
          }
          if (d > 125 && d < 345 && e.atkCd <= 0){
            e.state = 'windup'; e.stateT = 0.38; e.lockDx = ux; e.lockDy = uy;
            e.burstLeft = 0;
            dmgText(e.x, e.y - 72, '特勤組突進', true, '#ff1744'); sfx('mark');
          } else if (e.eliteSkillAt <= 0 && d > 150 && d < 520){
            e.state = 'scatterWind'; e.stateT = 0.55; e.lockDx = ux; e.lockDy = uy;
            e.burstLeft = 0;
            dmgText(e.x, e.y - 72, '散射壓制', true, '#ff1744'); sfx('mark');
          }
        }
        e.walkPhase += eDt * clamp(e.speed / 11, 8, 17);
      } else if (role==='ranged' || role==='burst'){
        var want=e.type==='hacker'?238:(e.type==='corp'?252:205);
        var dir=d>want+34?1:(d<want-46?-0.85:0);
        var strafe=Math.sin(G.t*1.5+e.seed)*(e.type==='drone'?0.62:0.42);
        vx=(ux*dir-uy*strafe)*e.speed;
        vy=(uy*dir+ux*strafe)*e.speed;
        e.walkPhase+=eDt*clamp(Math.abs(dir)*e.speed/13,4,13);
        if (e.elite){
          /* elite ranged signature: scatter fan. 0.6s red fan telegraph
             locks a direction, then 7-9 shots — sidestep out of the fan. */
          e.eliteSkillAt=(e.eliteSkillAt==null?3:e.eliteSkillAt)-eDt;
          e.stateT-=eDt;
          if (e.state==='scatterWind'){
            vx*=0.18; vy*=0.18; e.glitchT=Math.max(e.glitchT,0.06);
            if (e.stateT<=0){
              e.state=''; e.eliteSkillAt=rand(3.1,4.3);
              var scN=e.type==='drone'?7:9, scBase=Math.atan2(e.lockDy,e.lockDx);
              for (var sci=0;sci<scN;sci++){
                var sca=scBase+(sci-(scN-1)/2)*0.13;
                G.ebullets.push({x:e.x+Math.cos(sca)*18,y:e.y-22+Math.sin(sca)*18,
                  vx:Math.cos(sca)*372,vy:Math.sin(sca)*372,
                  dmg:e.dmg*0.85,life:3.2,
                  kind:e.type==='hacker'?'hack':(e.type==='corp'?'corp':'drone'),
                  color:'#ff1744'});
              }
              burst(e.x,e.y-24,'#ff1744',8,240,0.35,4);
              sfx(e.type==='hacker'?'zap':'shoot');
            }
          } else if (e.eliteSkillAt<=0 && d>95 && d<540){
            e.state='scatterWind'; e.stateT=0.6; e.lockDx=ux; e.lockDy=uy;
            dmgText(e.x,e.y-64,'散射蓄勢',true,'#ff1744'); sfx('mark');
          }
        }
        if (e.state==='scatterWind'){
          /* telegraphing: hold fire, let the player read the fan */
        } else if (e.type==='hacker' && d<105 && e.atkCd<=0){
          /* deep-net blink: glitch out of melee range */
          burst(e.x,e.y-18,'#00c8d8',10,220,0.4,4); glitchFx(e.x,e.y-24,'#00c8d8');
          var blinkA=Math.atan2(e.y-p.y,e.x-p.x)+rand(-0.7,0.7);
          e.x=p.x+Math.cos(blinkA)*255; e.y=p.y+Math.sin(blinkA)*255;
          e.atkCd=3.6; e.glitchT=0.35; sfx('zap');
        } else if (e.type==='corp'){
          e.burstT-=eDt;
          if (e.burstLeft>0 && e.burstT<=0){
            e.burstLeft--; e.burstT=0.13;
            var ca=Math.atan2(dy,dx)+rand(-0.045,0.045);
            G.ebullets.push({x:e.x+ux*16,y:e.y-22,vx:Math.cos(ca)*398,vy:Math.sin(ca)*398,
              dmg:e.dmg*0.72,life:3,kind:'corp',color:'#ff1744'});
            sfx('shoot');
          }
          e.shootAt-=eDt;
          if (e.shootAt<=0 && d<430){
            e.shootAt=rand(2.1,2.8)*(e.elite?0.72:1);
            e.burstLeft=e.elite?7:3; e.burstT=0;
          }
        } else {
          e.shootAt-=eDt;
          if (e.shootAt<=0 && d<430){
            if (e.type==='hacker'){
              e.shootAt=rand(2.2,3.0)*(e.elite?0.68:1);
              var hShots=(e.elite||G.t>210)?2:1;
              for (var hs=0;hs<hShots;hs++){
                var ha=Math.atan2(dy,dx)+(hs-(hShots-1)/2)*0.16;
                G.ebullets.push({x:e.x,y:e.y-26,vx:Math.cos(ha)*352,vy:Math.sin(ha)*352,
                  dmg:e.dmg,life:3.2,kind:'hack',color:'#ff2e63'});
              }
              sfx('zap');
            } else {
              e.shootAt=rand(1.8,2.6)*(e.elite?0.65:1);
              var dShots=e.elite?3:(G.t>300?2:1);
              for (var ds=0;ds<dShots;ds++){
                var da=Math.atan2(dy,dx)+(ds-(dShots-1)/2)*0.17;
                G.ebullets.push({x:e.x,y:e.y+4,vx:Math.cos(da)*302,vy:Math.sin(da)*302,
                  dmg:e.dmg+2,life:3.2,kind:'drone',color:'#ff5252'});
              }
              sfx('shoot');
            }
          }
        }
      } else {
        /* melee surround: each unit owns a slot on a ring around the player */
        e.slotAng+=eDt*0.34*(e.seed>50?1:-1);
        var tx=p.x+Math.cos(e.slotAng)*36, ty=p.y+Math.sin(e.slotAng)*30;
        var tdx=tx-e.x, tdy=ty-e.y, td=Math.sqrt(tdx*tdx+tdy*tdy)||1;
        var mx2=d<74?ux:tdx/td, my2=d<74?uy:tdy/td;
        e.stateT-=eDt;
        if (e.state==='windup' && (e.type==='sakura' || e.elite)){
          /* charge telegraph (elite melee signature): red line, then dash */
          vx=mx2*e.speed*0.15; vy=my2*e.speed*0.15; e.glitchT=Math.max(e.glitchT,0.06);
          if (e.stateT<=0){ e.state='lunge'; e.stateT=e.elite?0.4:0.3; sfx('slash'); }
        } else if (e.state==='lunge' && (e.type==='sakura' || e.elite)){
          var lSpd=e.elite?745:565;
          vx=e.lockDx*lSpd; vy=e.lockDy*lSpd;
          if (Math.random()<0.8) trailParticle(e.x,e.y-16,e.elite?'#ff1744':'#ff8a80');
          if (e.stateT<=0){ e.state=''; e.atkCd=e.elite?rand(2.0,2.7):rand(2.3,3.1); }
        } else if (e.type==='brute' && e.state==='slamWind'){
          vx=mx2*e.speed*0.15; vy=my2*e.speed*0.15;
          if (e.stateT<=0){
            var slamR2=e.elite?154:104;
            e.state=''; e.atkCd=e.elite?2.3:3.4;
            ringFx(e.x,e.y,slamR2,e.elite?'#ff1744':'#ff5252',9);
            burst(e.x,e.y,'#ff8a80',e.elite?24:16,400,0.55,6);
            sfx('boom'); addShake(e.elite?9:7);
            if (d<slamR2) hurtPlayer(e.dmg*(e.elite?1.5:1.2), e.x, e.y);
          }
        } else {
          var wob=e.type==='runner'?Math.sin(G.t*6+e.seed)*0.45:Math.sin(G.t*2.2+e.seed)*0.16;
          vx=(mx2-my2*wob)*e.speed;
          vy=(my2+mx2*wob)*e.speed;
          if (e.type==='sakura' && d>110 && d<(e.elite?310:240) && e.atkCd<=0){
            e.state='windup'; e.stateT=e.demo?0.95:(e.elite?0.48:0.38); e.lockDx=ux; e.lockDy=uy;
            if (e.demo && !G.demoWarned){
              G.demoWarned = true;
              showToast('紅色由淺變深＝敵人攻擊預警 — 變深紅前橫移躲開！');
              dmgText(e.x,e.y-64,'看紅色預警！',true,'#ff1744'); sfx('mark');
            } else if (e.elite){ dmgText(e.x,e.y-64,'衝鋒鎖定',true,'#ff1744'); sfx('mark'); }
          } else if (e.elite && (e.type==='punk' || e.type==='runner') &&
                     d>135 && d<340 && e.atkCd<=0){
            e.state='windup'; e.stateT=0.52; e.lockDx=ux; e.lockDy=uy;
            dmgText(e.x,e.y-64,'衝鋒鎖定',true,'#ff1744'); sfx('mark');
          } else if (e.type==='brute' && d<(e.elite?138:108) && e.atkCd<=0){
            e.state='slamWind'; e.stateT=e.elite?0.58:0.48;
            if (e.elite){ dmgText(e.x,e.y-76,'範圍砸地',true,'#ff1744'); sfx('mark'); }
          }
        }
        e.walkPhase+=eDt*(e.type==='brute'?clamp(e.speed/15,5,9):clamp(e.speed/12.5,7,15));
      }

      if ((e.slowT||0)>0){ var slowF=e.type==='boss'?0.72:(e.type==='maxtac'?0.6:0.42); vx*=slowF; vy*=slowF; }
      /* hitstun: a landed hit visibly stalls the enemy for a beat.
         Committed lunges/charges keep their line — telegraphs stay true. */
      if ((e.hitT || 0) > 0 && e.state !== 'lunge' && e.state !== 'charge' &&
          e.state !== 'sandeDash'){
        var hkU = clamp(e.hitT / (e.hitDur || 0.23), 0, 1);
        var stunF = e.type === 'boss' ? 1 - 0.08 * hkU
          : (e.type === 'maxtac' ? 1 - 0.16 * hkU
          : ((e.elite || e.type === 'brute') ? 1 - 0.34 * hkU : 1 - 0.58 * hkU));
        vx *= stunF; vy *= stunF;
      }
      /* 8-direction facing follows actual movement; wind-up / dash
         states face their locked direction, a near-still enemy aims
         at the player. Angle is smoothed so direction changes sweep
         through the diagonal frames instead of snapping. */
      var faceTx = vx, faceTy = vy;
      if (e.state==='windup' || e.state==='scatterWind' ||
          e.state==='lunge' || e.state==='charge' || e.state==='sandeDash'){
        faceTx = e.lockDx; faceTy = e.lockDy;
      }
      var faceSp = Math.sqrt(faceTx*faceTx + faceTy*faceTy);
      var faceWant = faceSp > 14 ? Math.atan2(faceTy, faceTx) : Math.atan2(dy, dx);
      if (e.faceAng == null) e.faceAng = faceWant;
      var faceDiff = ((faceWant - e.faceAng + Math.PI*3) % (Math.PI*2)) - Math.PI;
      var faceStep = clamp(faceDiff, -eDt*11, eDt*11);
      e.faceAng += faceStep;
      e.x+=(vx+e.kx)*eDt; e.y+=(vy+e.ky)*eDt;
      if (Math.abs(e.kx)+Math.abs(e.ky)>190 && Math.random()<0.8)
        trailParticle(e.x+rand(-7,7),e.y+rand(-8,6),isMech(e)?'#ffb74d':'#c2183a');
      e.kx*=Math.pow(0.004,eDt); e.ky*=Math.pow(0.004,eDt);
      if (d<e.r+p.r && e.touchCd<=0 && p.hurtCd<=0 && (e.puppetT || 0) <= 0){
        /* contact i-frames: long early so a surround cannot melt you
           before the first upgrade; merc (beginner) keeps the longest */
        var earlyK = G.t<90 ? 1 - G.t/90 : 0;
        e.touchCd=0.62 + earlyK*0.38;
        p.hurtCd=(p.cls.id==='merc'?0.5:0.36) + earlyK*(p.cls.id==='merc'?0.3:0.24);
        var contactMult=(e.state==='sandeDash' && e.dashT>0)?1.5:((e.state==='lunge'||e.state==='charge')?(e.elite||e.type==='boss'||e.type==='maxtac'?1.55:1.35):1);
        hurtPlayer(e.dmg*contactMult, e.x, e.y);
        e.kx-=ux*(170+earlyK*110); e.ky-=uy*(170+earlyK*110);
      }
      if (d>Math.max(W,H)*1.45 && e.type!=='boss' && e.type!=='maxtac' && !e.elite){
        var a2=rand(0,Math.PI*2);
        e.x=p.x+Math.cos(a2)*(W/2+110); e.y=p.y+Math.sin(a2)*(H/2+110);
      }
    }

    /* player bullets (homing) — grid rebuilt after enemies moved */
    buildEnemyGrid();
    for (var bi=G.bullets.length-1;bi>=0;bi--){
      var b = G.bullets[bi];
      b.life -= dt;
      var tgt = b.homing ? nearestEnemy(b.x,b.y,360) : null;
      if (tgt){
        var want2 = Math.atan2(tgt.y-b.y, tgt.x-b.x);
        var cur = Math.atan2(b.vy,b.vx);
        var diff = ((want2-cur+Math.PI*3)%(Math.PI*2))-Math.PI;
        var na = cur + clamp(diff, -b.homing*dt, b.homing*dt);
        var spd = Math.min(560, Math.sqrt(b.vx*b.vx+b.vy*b.vy) + 620*dt);
        b.vx = Math.cos(na)*spd; b.vy = Math.sin(na)*spd;
      }
      b.x += b.vx*dt; b.y += b.vy*dt;
      /* trail points: every frame when fancy, every other frame below */
      if (perf.level===2 || ((++b.trailTick)&1)===0){
        b.trail.push({x:b.x,y:b.y}); if (b.trail.length>9) b.trail.shift();
      }
      var hit = false;
      queryEnemies(b.x,b.y,56,function(en){
        if (en.dead || (en.puppetT || 0) > 0) return false;
        if (b.hitSet.indexOf(en)>=0) return false;
        if (dist2(b.x,b.y,en.x,en.y) < (en.r+8)*(en.r+8)){
          if (b.aoe) explodeAt(b.x,b.y,b.aoe,b.dmg,b.color||'#fcee0a',b.tier||1,b.color2||null);
          else {
            sparkFx(en.x,en.y-10,Math.atan2(b.vy,b.vx),b.color||'#ffe9a8',5);
            var kbMul = b.knock ? b.knock/420 : 0.42;
            damageEnemy(en, b.dmg, b.vx*kbMul*0.42/0.42*0.42, b.vy*kbMul*0.42/0.42*0.42,
              { color:b.color||'#fff6cf' });
            if (b.knock){ var kbl=Math.sqrt(b.vx*b.vx+b.vy*b.vy)||1;
              en.kx += b.vx/kbl*b.knock*(en.type==='boss'?0.05:(en.elite?0.3:1));
              en.ky += b.vy/kbl*b.knock*(en.type==='boss'?0.05:(en.elite?0.3:1)); }
            if (!en.dead && b.status==='emg'){
              en.slowT=Math.max(en.slowT||0,1.4); en.glitchT=0.3;
              chainArc(en, b.dmg*0.55, 2, '#00c8d8', 1.0);
            } else if (!en.dead && b.status==='virus'){
              en.poisonT=Math.max(en.poisonT||0,3.6);
              en.poisonDps=Math.max(en.poisonDps||0,11);
              burst(en.x,en.y-12,'#7dff6a',4,140,0.35,4);
            } else if (!en.dead && b.status==='fire'){
              en.burnT=Math.max(en.burnT||0,2.6);
              en.burnDps=Math.max(en.burnDps||0,14);
              burst(en.x,en.y-12,'#ff7a1a',5,170,0.35,4);
            } else if (!en.dead && b.status==='hackmark'){
              en.hackMark=(en.hackMark||0)+1; en.markT=0.6; en.glitchT=0.25;
              if (en.hackMark>=3){
                en.hackMark=0;
                sfx('hackBoom'); glitchFx(en.x,en.y-12,'#fcee0a');
                explodeAt(en.x,en.y,78,42,'#fcee0a',2,'#00c8d8');
              }
            }
          }
          if (b.pierce){
            b.hitSet.push(en);
            if (b.hitSet.length>=b.pierce){ hit=true; return true; }
          } else { hit = true; return true; }
        }
        return false;
      });
      if (hit || b.life<=0){
        G.bullets[bi]=G.bullets[G.bullets.length-1]; G.bullets.pop();
        releaseBullet(b);
      }
    }
    /* enemy bullets — two reflect fields turn them back as homing
       player bullets: berserk ultimate (strong, class-flavoured:
       samurai blade parry / netrunner hack-redirect / merc armor
       deflect) and the anti-intrusion aura skill (always on, wider
       with level, small reflected damage). Berserk wins when both. */
    var fwLvR = skillLv('firewall');
    var fwRadR = fwLvR ? firewallRange(fwLvR) : 0;
    if (fwLvR && G.firewallCharges == null) G.firewallCharges = firewallCharges(fwLvR);
    for (var ebi=G.ebullets.length-1;ebi>=0;ebi--){
      var eb = G.ebullets[ebi];
      eb.life -= eDt; eb.x += eb.vx*eDt; eb.y += eb.vy*eDt;
      /* aura reflects spend a charge; berserk reflects are free. When
         charges run dry the shot leaks through — ranged stays a threat */
      if ((p.berserk>0 || (fwLvR && G.firewallCharges > 0)) && G.state==='playing'){
        var reflR = p.berserk>0
          ? Math.max(p.cls.id==='netrunner' ? 112 : (p.cls.id==='samurai' ? 96 : 86), fwRadR)
          : fwRadR;
        if (dist2(eb.x,eb.y,p.x,p.y-18) < reflR*reflR){
          var rt=nearestEnemy(eb.x,eb.y,520);
          var ra=rt?Math.atan2(rt.y-eb.y,rt.x-eb.x):Math.atan2(-eb.vy,-eb.vx);
          var rb=allocBullet(eb.x,eb.y,Math.cos(ra)*820,Math.sin(ra)*820,
            p.berserk>0 ? eb.dmg*2.2+20 : firewallDmg(fwLvR) + eb.dmg*0.25,1.1);
          if (p.berserk<=0 && fwLvR) G.firewallCharges--;
          rb.homing=8; rb.reflect=true; rb.kind='tracer';
          rb.color=p.berserk>0 ? p.cls.color : '#00ff41'; rb.tier=2;
          G.bullets.push(rb);
          if (p.berserk<=0){
            /* firewall deflect: green code burst at the contact point;
               awakening adds a red strand + red glyphs (black-green-red) */
            G.firewallFlash = 0.22;
            var fwEvoR = fwLvR >= 5;
            ringFx(eb.x,eb.y+10,38,'#00e65c',6,{ tier:fwEvoR?3:2, color2:fwEvoR?'#ff003c':'#065f2a' });
            sparkFx(eb.x,eb.y,ra,'#00ff41',9,{ tier:fwEvoR?3:2, color2:fwEvoR?'#ff003c':'#065f2a' });
            if (!fxFull(2)) G.fx.push({kind:'bolt',x1:p.x,y1:p.y-34,x2:eb.x,y2:eb.y,
              life:0.2,maxLife:0.2,seed:Math.random()*100,color:'#00ff41',
              color2:'#ff003c',tier:fwEvoR?3:2});
            if (G.codeFx.length < 20) for (var fwcg = 0; fwcg < 3; fwcg++)
              G.codeFx.push({ x:eb.x+rand(-16,16), y:eb.y-rand(4,26), life:0.55, maxLife:0.55,
                color:(fwEvoR && fwcg === 2) ? '#ff1744' : '#00ff41',
                glyph:'01アイウエオカキクケコ<>/|=+*#$'.charAt(Math.floor(Math.random()*21)) });
            sfx('reflect',1.25);
            if (!G.firewallToastAt || G.t-G.firewallToastAt>8){
              G.firewallToastAt=G.t;
              showToast('反入侵光環反彈！敵彈被彈回最近敵人');
            }
          } else if (p.cls.id==='samurai'){
            slashFx(eb.x,eb.y+18,ra,1.6,86,'#fcee0a',1,true,{tier:2,color2:'#ffffff'});
            sfx('reflect',1.1);
          } else if (p.cls.id==='netrunner'){
            glitchFx(eb.x,eb.y,'#00c8d8');
            if (!fxFull(2)) G.fx.push({kind:'bolt',x1:p.x,y1:p.y-34,x2:eb.x,y2:eb.y,life:0.16,maxLife:0.16,
              seed:Math.random()*100,color:'#00c8d8',tier:2});
            sfx('reflect',0.85); sfx('zap');
          } else {
            ringFx(eb.x,eb.y+12,52,'#ff7a1a',6);
            sparkFx(eb.x,eb.y,ra,'#ffe9a8',9);
            sfx('reflect',0.65);
          }
          burst(eb.x,eb.y,p.berserk>0?p.cls.color:'#00e65c',6,260,0.35,4);
          if (p.berserk>0 && (!G.reflectToastAt || G.t-G.reflectToastAt>6)){
            G.reflectToastAt=G.t;
            showToast('暴走反彈！敵彈被' +
              (p.cls.id==='samurai'?'刀光斬回':(p.cls.id==='netrunner'?'駭入轉向':'裝甲彈開')) +
              '，打向最近敵人');
          }
          G.ebullets[ebi]=G.ebullets[G.ebullets.length-1]; G.ebullets.pop();
          continue;
        }
      }
      if (fwLvR && p.berserk<=0 && G.firewallCharges<=0 &&
          dist2(eb.x,eb.y,p.x,p.y-18) < fwRadR*fwRadR &&
          (!G.firewallDryAt || G.t-G.firewallDryAt>9)){
        G.firewallDryAt = G.t;
        showToast('反入侵光環充能耗盡 — 敵彈穿過，等充能回復或先閃');
      }
      if (dist2(eb.x,eb.y,p.x,p.y) < (p.r+6)*(p.r+6)){
        hurtPlayer(eb.dmg, p.x - eb.vx, p.y - eb.vy);
        if (eb.kind==='hack'){
          addPsych(0.2); triggerGlitch(false); /* hack shot: small extra load, not a spike */
          if (!G.hackToastAt || G.t-G.hackToastAt>7){
            G.hackToastAt=G.t; showToast('深網故障彈命中 — 精神病值上升');
          }
        }
        G.ebullets[ebi]=G.ebullets[G.ebullets.length-1]; G.ebullets.pop();
      } else if (eb.life<=0){ G.ebullets[ebi]=G.ebullets[G.ebullets.length-1]; G.ebullets.pop(); }
    }

    /* gems: big magnet, fast vacuum */
    var mag = magnetRadius();
    for (var gi=G.gems.length-1;gi>=0;gi--){
      var g = G.gems[gi]; g.t += dt;
      var gdx = p.x-g.x, gdy = p.y-g.y, gd = Math.sqrt(gdx*gdx+gdy*gdy)||1;
      var vac = (g.vacuum && G.t >= (g.vacuumAt || 0)) || g.t > 4.5; /* aged chips drift home */
      if (gd < mag || vac){
        /* suck-in acceleration: gentle catch, then a fast snap into the body */
        g.magV = Math.min(vac ? 1950 : 1180, (g.magV || 260) + (vac ? 4200 : 3000) * dt);
        var pull = Math.max(clamp(950 - gd*2.2, 340, 950), g.magV * clamp(1 - gd / (vac ? 900 : mag), 0.3, 1));
        var steer = Math.min(1, dt * 11);
        g.vx += (gdx/gd*pull - g.vx) * steer;
        g.vy += (gdy/gd*pull - g.vy) * steer;
        if (Math.random() < 0.4)
          trailParticle(g.x, g.y-6, g.v>=25 ? '#ff2e9e' : (g.v>=5 ? '#ff7ac8' : '#00e5ee'));
      } else { g.magV = 260; g.vx *= Math.pow(0.02,dt); g.vy *= Math.pow(0.02,dt); }
      /* drop pop: chips burst out, bounce twice, then rest */
      if (g.z != null && !(gd < mag || vac)){
        g.z += (g.vz || 0) * dt; g.vz = (g.vz || 0) - 900 * dt;
        if (g.z <= 0){ g.z = 0; g.vz = Math.abs(g.vz) > 130 ? -g.vz * 0.45 : 0; }
      } else if (g.z) g.z = Math.max(0, g.z - 260 * dt);
      g.x += g.vx*dt; g.y += g.vy*dt;
      if (gd < p.r+16){
        gainXp(g.v);
        G.gemChain = (G.t - (G.gemChainAt || -9) < 0.9) ? Math.min(24, (G.gemChain || 0) + 1) : 0;
        G.gemChainAt = G.t;
        sfx('gem', 1 + G.gemChain * 0.045);
        burst(p.x,p.y-14,g.v>=25?'#ff2e9e':(g.v>=5?'#ff7ac8':'#00e5ee'),2,100,0.26,4);
        if (G.gemChain === 10 || G.gemChain === 20) ringFx(p.x,p.y-12,54,'#00e5ee',3);
        G.gems[gi]=G.gems[G.gems.length-1]; G.gems.pop();
        releaseGem(g);
      }
    }
    /* pickups: pop out, bob on a glowing base, magnet-fly when close */
    for (var pi=G.pickups.length-1;pi>=0;pi--){
      var pk = G.pickups[pi]; pk.t += dt;
      var pdx = p.x-pk.x, pdy = (p.y-14)-pk.y, pd = Math.sqrt(pdx*pdx+pdy*pdy)||1;
      var magR = (pk.kind==='gear' || pk.kind==='parts') ? 350
        : (pk.kind==='heal' ? 135 : 210);
      if (pd < magR && pk.t > 0.35){
        /* magnet acceleration: starts gentle, snaps in fast */
        pk.magV = Math.min(1780, (pk.magV || 240) + 3400 * dt);
        var ppull = Math.max(clamp(680 - pd*1.25, 280, 680), pk.magV * clamp(1 - pd / magR, 0.25, 1));
        pk.vx = pdx/pd*ppull; pk.vy = pdy/pd*ppull;
        if (Math.random() < 0.8) trailParticle(pk.x, pk.y-10, pickupColor(pk));
      } else {
        pk.magV = 240;
        pk.vx = (pk.vx||0) * Math.pow(0.002,dt);
        pk.vy = (pk.vy||0) * Math.pow(0.002,dt);
      }
      pk.x += (pk.vx||0)*dt; pk.y += (pk.vy||0)*dt;
      if (pd < p.r+28 && pk.t > 0.2){
        if (pk.kind==='heal'){
          var healed = Math.round(p.maxHp*0.24);
          var sprayApplied = applyPlayerHeal(healed, true, true);
          if (sprayApplied >= 0)
            dmgText(p.x,p.y-44,'修復噴霧 +'+Math.round(sprayApplied),true,'#37e08b');
          else
            dmgText(p.x,p.y-44,'修復噴霧反噬 '+Math.round(sprayApplied),true,'#ff2e4d');
          sfx(sprayApplied >= 0 ? 'level' : 'hurt');
          /* inhaler spray: green-white mist cone rising off the player */
          burst(p.x,p.y-20,'#37e08b',10,150,0.5,4);
          burst(p.x,p.y-26,'#ffffff',6,110,0.42,3);
          for (var mist=0; mist<8; mist++)
            trailParticle(p.x+rand(-16,16), p.y-rand(18,44), mist%2?'#37e08b':'#d8ffe9');
          ringFx(p.x,p.y,64,'#37e08b',4);
        } else if (pk.kind==='magnet'){
          G.gems.forEach(function(gm){
            gm.vacuum = true;
            gm.vacuumAt = G.t + Math.sqrt(dist2(p.x,p.y,gm.x,gm.y)) / 1500;
          });
          G.magnetFx = { t:0, rings:0 };
          showToast('磁吸核心 — 全場經驗晶片飛來！');
          ringFx(p.x,p.y-12,120,'#00e5ee',5,{tier:2,color2:'#ffffff'});
          ringFx(p.x,p.y-12,240,'#39c2d7',4);
          burst(p.x,p.y-18,'#00e5ee',14,300,0.5,4);
          sfx('zap');
        } else if (pk.kind==='gear'){
          G.runLoot.push(pk.drop);
          var gr = RARITIES[pk.drop.gear.rarity];
          var cmp = compareGear(pk.drop.gear);
          showToast('拾取裝備：' + pk.drop.gear.name + '（' + gr.name + ' · ' + slotName(pk.drop.gear.slot) +
            ' · 評分 ' + cmp.scoreNew + (cmp.cur ? '，目前 ' + cmp.scoreCur : '，欄位空著') +
            ' · ' + cmp.verdict + '）');
          dmgText(p.x,p.y-46,gr.name+'裝備',true,gr.color);
          sfx(pk.drop.gear.rarity==='epic'||pk.drop.gear.rarity==='legendary' ? 'evo' : 'level');
          burst(p.x,p.y-18,gr.color,14,240,0.5,5);
          ringFx(p.x,p.y,120,gr.color,5);
        } else if (pk.kind==='parts'){
          G.runParts += pk.amount;
          dmgText(p.x,p.y-40,'+P幣 '+pk.amount,true,'#fcee0a'); sfx('gem');
          burst(p.x,p.y-16,'#d8c832',8,180,0.4,4);
        } else if (pk.kind==='bomb'){
          showBanner('EMP 清場彈','');
          G.flash = 0.22; addShake(10); sfx('boom');
          var bombR = Math.min(Math.max(W,H)*0.42, 430);
          ringFx(p.x,p.y,bombR,'#fcee0a',10);
          ringFx(p.x,p.y,bombR*0.62,'#fcee0a',7);
          queryEnemies(p.x,p.y,bombR+56,function(ce){
            if (ce.dead) return false;
            if (dist2(p.x,p.y,ce.x,ce.y) > (bombR+ce.r)*(bombR+ce.r)) return false;
            if (ce.type==='boss' || ce.elite) damageEnemy(ce, 260, 0, 0, { noChain:true });
            else damageEnemy(ce, 190, 0, 0, { noChain:true });
            return false;
          });
          G.ebullets.length = 0;
        }
        G.pickups[pi]=G.pickups[G.pickups.length-1]; G.pickups.pop();
      }
    }

    /* magnet wave: expanding rings chase the vacuum front across the screen */
    if (G.magnetFx){
      G.magnetFx.t += dt;
      var mRing = Math.floor(G.magnetFx.t / 0.16);
      if (mRing > G.magnetFx.rings && mRing <= 4){
        G.magnetFx.rings = mRing;
        ringFx(p.x,p.y-12,180 + mRing*220,'#00e5ee',3,{tier:2,color2:'#39c2d7'});
      }
      if (G.magnetFx.t > 1.1) G.magnetFx = null;
    }
    /* fx / particles / texts */
    for (var fi=G.fx.length-1;fi>=0;fi--){
      G.fx[fi].life-=dt;
      if (G.fx[fi].life<=0){ G.fx[fi]=G.fx[G.fx.length-1]; G.fx.pop(); }
    }
    for (var ci2=G.codeFx.length-1;ci2>=0;ci2--){
      var cf=G.codeFx[ci2]; cf.life-=dt; cf.y+=46*dt;
      if (cf.life<=0){ G.codeFx[ci2]=G.codeFx[G.codeFx.length-1]; G.codeFx.pop(); }
    }
    updateParticles(dt * (p.sande > 0 ? 0.16 : 1)); /* sparks hang frozen mid-air */
    for (var txi=G.texts.length-1;txi>=0;txi--){
      var tx=G.texts[txi]; tx.life-=dt; tx.y-=62*dt; tx.x+=tx.vx*dt;
      if (tx.life<=0){
        G.texts[txi]=G.texts[G.texts.length-1]; G.texts.pop();
        releaseText(tx);
      }
    }
    /* rain + splashes (screen space) */
    var rainDt = dt * (p.sande > 0 ? 0.1 : 1); /* raindrops hang in the air */
    for (var ri=0;ri<G.rain.length;ri++){
      var rn=G.rain[ri];
      rn.y += rn.s*rainDt; rn.x -= rn.s*0.22*rainDt;
      if (rn.y > H+30){ rn.y = -30; rn.x = rand(0,W+200); }
      if (rn.x < -40) rn.x += W+240;
    }
    if (Math.random()<(p.sande>0?0.02:0.3) && G.splashes.length<16)
      G.splashes.push({ x:rand(0,W), y:rand(0,H), life:0.4, maxLife:0.4 });
    for (var si=G.splashes.length-1;si>=0;si--){
      G.splashes[si].life-=dt;
      if (G.splashes[si].life<=0){ G.splashes[si]=G.splashes[G.splashes.length-1]; G.splashes.pop(); }
    }
    G.shake = Math.max(0, G.shake - dt*27);
    G.flash = Math.max(0, G.flash - dt*2.4);
    G.camX = p.x - W/2; G.camY = p.y - H/2;
    updateHud();
  }

  function gainXp(v){
    var p = G.player;
    var xl = skillLv('xplearn');
    p.xp += v * p.xpMult * (1 + xl*0.12 + (xl>=5?0.2:0));
    while (p.xp >= p.xpNext){
      p.xp -= p.xpNext;
      p.level++;
      p.xpNext = xpNeed(p.level);
      G.levelQueue++;
      /* 三圍輪流小增: every level rotates 攻擊 -> 生命 -> 速度,
         a small permanent bump each time (skills still the main growth) */
      var triIdx = (p.level - 2) % 3;
      if (triIdx === 0){ p.tri.atk++; p.lastTri = '攻擊 +2.2%（累計 +' + (p.tri.atk*2.2).toFixed(1) + '%）'; }
      else if (triIdx === 1){ p.tri.hp++; p.maxHp += 8; applyPlayerHeal(8, true);
        p.lastTri = '生命上限 +8（累計 +' + (p.tri.hp*8) + '）'; }
      else { p.tri.spd++; p.lastTri = '移動速度 +1%（累計 +' + p.tri.spd + '%）'; }
    }
    if (G.levelQueue > 0 && G.state === 'playing') openLevelUp();
  }

  /* ---------- HUD / banner / toast ----------
     DOM writes are cached: text and bar transforms only touch the DOM
     when the displayed value actually changes (bars quantized to 0.5%),
     and sped-up substeps skip the HUD entirely except the last one. */
  var hudCache = {}, hudEls = {}, hudCls = {}, hudFrame = 0;
  function hudEl(id){ return hudEls[id] || (hudEls[id] = $(id)); }
  function hudText(id, val){
    if (hudCache[id] === val) return;
    hudCache[id] = val;
    hudEl(id).textContent = val;
  }
  function hudBar(id, frac){
    var q = Math.round(clamp(frac,0,1) * 200);
    if (hudCache[id] === q) return;
    hudCache[id] = q;
    hudEl(id).style.transform = 'scaleX(' + (q/200) + ')';
  }
  function hudClass(el, name, on){
    var k = el.id + ':' + name;
    if (hudCls[k] === on) return;
    hudCls[k] = on;
    el.classList.toggle(name, on);
  }
  function updateHud(force){
    if (suppressHud) return;
    /* full HUD refresh at ~30Hz (bars/text are quantized anyway); direct
       calls after level-up / berserk / deploy pass force=true */
    if (!force && (++hudFrame & 1)) return;
    var p = G.player;
    hudBar('xpBar', p.xp/p.xpNext);
    hudBar('hpFill', p.hp/p.maxHp);
    hudClass(hudEl('hpFill'), 'low', p.hp/p.maxHp < 0.3);
    hudBar('shieldFill', p.shield/Math.max(1,p.maxShield));
    hudText('hpText', Math.ceil(p.hp) + ' / ' + Math.round(p.maxHp));
    hudText('shieldText', p.maxShield>0 ? Math.ceil(p.shield) + ' / ' + Math.round(p.maxShield) : '未裝備');
    hudText('xpText', 'EXP Lv.' + p.level + ' · ' + Math.floor(p.xp) + '/' + p.xpNext);
    var netSec = Math.floor(G.t*2);
    if (G.netSec !== netSec){
      G.netSec = netSec;
      var ping = 9 + Math.floor(hash2(netSec,7)*16) + (p.berserk>0?38:0) + (G.boss?14:0);
      var sig = p.berserk>0 ? '▰▰▱▱▱' : (G.boss ? '▰▰▰▱▱' : '▰▰▰▰▱');
      hudText('netLine', 'NET ' + sig + ' ' + ping + 'ms');
    }
    hudBar('psychFill', p.psych/100);
    var psychBar = hudEl('psychBar'), psychLabel = hudEl('psychLabel');
    var psychWarn = p.berserk<=0 && p.psych>=75;
    hudClass(psychBar, 'warn', psychWarn);
    hudClass(psychBar, 'critical', p.berserk<=0 && p.psych>=90);
    hudClass(psychBar, 'berserk', p.berserk>0);
    hudClass(psychLabel, 'warn', psychWarn || p.berserk>0);
    hudText('psychText', p.berserk>0 ? 'ACTIVE ' + p.berserk.toFixed(1) + 's'
      : (p.weak>0 ? 'WEAK ' + p.weak.toFixed(1) + 's'
      : (psychWarn ? '⚠ ' + Math.floor(p.psych) + '%'
                   : Math.floor(p.psych) + '%')));
    var sandeBar = hudEl('sandeBar'), sandeLabel = hudEl('sandeLabel');
    var need = sandeNeed(), ready = p.sandeCharge >= need;
    var sandeFrac = p.sande>0 ? clamp(p.sande/sandeTime(),0,1)
      : clamp(p.sandeCharge/need,0,1);
    hudBar('sandeFill', sandeFrac);
    hudClass(sandeBar, 'active', p.sande>0);
    hudClass(sandeBar, 'ready', p.sande<=0 && ready);
    hudClass(sandeLabel, 'active', p.sande>0 || ready);
    hudText('sandeText', p.sande>0 ? '緩時 ' + p.sande.toFixed(1) + 's'
      : (ready ? '就緒！' : '擊殺 ' + Math.floor(p.sandeCharge) + '/' + need));
    var armRow=hudEl('armRow');
    if (G.arm){
      armRow.hidden=false;
      var armFrac=G.arm.charge>0?1:clamp(1-G.arm.cd/G.arm.cdMax,0,1);
      hudBar('armFill',armFrac);
      hudText('armLabel',G.arm.def.name+' · '+G.arm.def.skill+(G.arm.rec?' ★':''));
      hudText('armText',G.arm.charge>0?'蓄力中':(G.arm.cd<=0.05?'就緒':G.arm.cd.toFixed(1)+'s'));
    } else armRow.hidden=true;
    if (hudTextOn()) hudText('attrLine', '攻擊 ×' + globalDmg().toFixed(2) +
      ' · 減傷 ' + Math.round(effArmor()*100) + '%' + (p.weak>0 && p.berserk<=0 ? '↓虛弱' : '') +
      ' · 暴擊 ' + Math.round(p.crit*100) + '%' +
      ' · 移速 ' + Math.round(playerSpeed()) +
      ' · 經驗 ×' + p.xpMult.toFixed(2));
    hudText('timer', fmtTime(G.t));
    hudText('waveLabel', phaseLabel(G.t));
    hudText('lvText', String(p.level));
    hudText('killText', String(G.kills));
    var streakChip = hudEl('streakChip');
    hudClass(streakChip, 'show', G.streak >= 15);
    if (G.streak >= 15) hudText('streakText', String(G.streak));
    var dashBtn = hudEl('dashBtn');
    hudClass(dashBtn, 'charging', p.sande <= 0 && !ready);
    hudClass(dashBtn, 'ready', p.sande <= 0 && ready);
    hudClass(dashBtn, 'active', p.sande > 0);
    var ringQ = Math.round(sandeFrac * 100);
    if (hudCache.dashRing !== ringQ){
      hudCache.dashRing = ringQ;
      dashBtn.style.setProperty('--charge', String(ringQ/100));
    }
    hudText('dashLabel', p.sande > 0 ? '緩時中' : (ready ? '就緒' : '緩時'));
    hudText('dashCount', p.sande > 0 ? p.sande.toFixed(1) + 's'
      : Math.floor(p.sandeCharge) + '/' + need);
    updateSkillDock();
    var bossWrap = hudEl('bossWrap');
    if (G.boss && !G.boss.dead){
      hudClass(bossWrap, 'show', true);
      hudBar('bossFill', G.boss.hp/G.boss.maxHp);
      hudText('bossName', G.stage.bossName + (G.bossFinal ? ' · 終點 Boss' : ''));
      var bossSande = G.boss.state==='sandeWind' || G.boss.state==='sandeDash';
      hudText('bossSub', G.stage.bossSub + ' · ' + bossPhaseName(G.boss) +
        (bossSande ? ' · ⚠ 神經緩時' : '') +
        ' · ' + Math.ceil(G.boss.hp) + ' / ' + Math.round(G.boss.maxHp));
      hudClass(hudEl('bossSandeFx'), 'on', bossSande);
    } else { hudClass(bossWrap, 'show', false); hudClass(hudEl('bossSandeFx'), 'on', false); }
  }
  /* compact skill dock (bottom-left): icon + level badge + cooldown
     ring only. Neural slow-time and cyberpsychosis get larger major
     tiles up front; the rest collapse past 7 tiles (+N). The Aa
     toggle expands names / pair notes / the attribute line, and the
     choice persists in meta.hudText (default: collapsed). */
  var skillTiles = [];
  function hudTextOn(){ return !!(meta && meta.hudText); }
  function applyHudText(){
    var hud = $('hud'), btn = $('hudTextBtn');
    if (hud) hud.classList.toggle('textOn', hudTextOn());
    if (btn) btn.setAttribute('aria-pressed', hudTextOn() ? 'true' : 'false');
  }
  function skillCdFrac(id){
    if (!G) return 1;
    var t = G.timers[id];
    if (t == null) return 1;                    /* passive: ring full */
    var period = { katana:0.22, hack:1.3, mantis:1.7, smart:1.25, pulse:3.4, iaido:2.6, shadow:3.4, cyclone:4.2, virus:2.4, puppet:7, swarm:0.55, rift:5.5, turret:6, quake:3.2 }[id] || 1;
    return clamp(1 - t / period, 0, 1);
  }
  function renderSkillsRow(){
    var cls = G.player.cls;
    var stNow = styleById(cls.id, G.player.weaponStyle);
    function tile(o){
      return '<span class="skillChip' + (o.major ? ' major ' + o.major : '') +
        (o.evo ? ' evolved' : (o.tier2 ? ' tier2' : '')) +
        (o.kind ? ' kind-' + o.kind : '') + '" data-cd="' + o.cd +
        '" style="--cdCol:' + o.col + ';border-color:' + o.col +
        '" title="' + o.name + '"><span class="cdRing"></span>' +
        '<span class="glyph">' + skillIcon(o.icon, o.evo) + '</span>' +
        '<span class="skillName">' + o.name + '</span>' +
        '<span class="lv">' + o.lv + '</span>' + (o.pair || '') + '</span>';
    }
    var majors =
      tile({ major:'sande', cd:'sande', icon:'speed', col:'#00e5ee',
             name:'神經緩時', lv:'0%' }) +
      tile({ major:'psych', cd:'psych', icon:'heart', col:'#ff1744',
             name:'賽博精神病', lv:'0%' });
    var rest = [tile({ cd:'basic', icon:stNow.icon, col:cls.color,
      name:'普攻 · ' + stNow.name, lv:'自動' })];
    if (G.arm) rest.push(tile({ cd:'arm', icon:G.arm.def.icon,
      col:G.arm.def.color, name:G.arm.def.name + ' · ' + G.arm.def.skill +
      (G.arm.rec ? ' ★推薦' : ''), lv:'自動' }));
    var owned = SKILLS.filter(function(sk){ return skillLv(sk.id) > 0; });
    owned.sort(function(a, b){
      var ka = (a.kind === 'active' ? 0 : 2) - (skillEvo(a.id) ? 1 : 0);
      var kb = (b.kind === 'active' ? 0 : 2) - (skillEvo(b.id) ? 1 : 0);
      return ka - kb || skillLv(b.id) - skillLv(a.id);
    });
    owned.forEach(function(sk){
      var lv = skillLv(sk.id), evo = skillEvo(sk.id), pair = '';
      if (!evo && sk.kind === 'active' && lv >= 3)
        pair = '<span class="pairProg">覺醒搭檔「' + skillById(sk.pair).name +
          '」Lv.' + skillLv(sk.pair) + '/3</span>';
      rest.push(tile({ cd:sk.id, icon:sk.id, kind:sk.kind, evo:evo,
        tier2:lv >= 3, col:evo ? '#fcee0a'
          : (sk.kind === 'active' ? 'rgba(255,0,60,.75)' : 'rgba(0,200,216,.75)'),
        name:(evo ? sk.evoName : sk.name) +
          (sk.kind === 'active' ? '（主動）' : '（被動）'),
        lv:evo ? '★' : 'Lv.' + lv, pair:pair }));
    });
    var MAXT = 7, shown = rest, more = '';
    if (!hudTextOn() && rest.length > MAXT){
      shown = rest.slice(0, MAXT);
      more = '<span class="skillChip more" title="其餘技能（點 Aa 展開）">+' +
        (rest.length - MAXT) + '</span>';
    }
    $('skillsRow').innerHTML = majors + shown.join('') + more;
    paintSkillIcons($('skillsRow'));
    skillTiles = Array.prototype.slice.call(
      $('skillsRow').querySelectorAll('[data-cd]'));
    updateSkillDock();
  }
  /* per-frame cooldown rings + major-tile readouts (quantised writes) */
  function updateSkillDock(){
    if (!G || !skillTiles.length) return;
    var p = G.player;
    for (var i = 0; i < skillTiles.length; i++){
      var el = skillTiles[i], id = el._cdId || (el._cdId = el.getAttribute('data-cd')), frac, lvTxt = null;
      if (id === 'sande'){
        var need = sandeNeed();
        frac = p.sande > 0 ? clamp(p.sande / sandeTime(), 0, 1)
                           : clamp(p.sandeCharge / need, 0, 1);
        lvTxt = p.sande > 0 ? p.sande.toFixed(1) + 's'
              : (p.sandeCharge >= need ? 'OK' : Math.floor(frac * 100) + '%');
        if (el._ready !== (p.sande > 0 || p.sandeCharge >= need)){ el._ready = p.sande > 0 || p.sandeCharge >= need; el.classList.toggle('ready', el._ready); }
      } else if (id === 'psych'){
        frac = p.berserk > 0 ? clamp(p.berserk / berserkTime(), 0, 1)
                             : clamp(p.psych / 100, 0, 1);
        lvTxt = p.berserk > 0 ? p.berserk.toFixed(1) + 's'
              : Math.floor(p.psych) + '%';
        if (el._ready !== (p.berserk > 0 || p.psych >= 75)){ el._ready = p.berserk > 0 || p.psych >= 75; el.classList.toggle('ready', el._ready); }
      } else if (id === 'arm'){
        frac = G.arm ? (G.arm.charge > 0 ? 1
          : clamp(1 - G.arm.cd / G.arm.cdMax, 0, 1)) : 1;
      } else if (id === 'basic'){
        frac = p.atkAnim > 0 ? clamp(1 - p.atkAnim / (p.atkDur || 0.26), 0, 1) : 1;
      } else frac = skillCdFrac(id);
      var q = Math.round(frac * 40);
      if (el._cdQ !== q){ el._cdQ = q; el.style.setProperty('--cd', String(q / 40)); }
      if (lvTxt != null && el._lvTxt !== lvTxt){
        el._lvTxt = lvTxt;
        var lvEl = el.querySelector('.lv');
        if (lvEl) lvEl.textContent = lvTxt;
      }
    }
  }
  (function(){
    var btn = $('hudTextBtn');
    if (btn) btn.addEventListener('click', function(){
      meta.hudText = !hudTextOn();
      saveMeta();
      applyHudText();
      if (G) renderSkillsRow();
    });
    applyHudText();
  })();
  function showBanner(title, sub){
    $('bannerTitle').textContent = title;
    $('bannerSub').textContent = sub || '';
    $('banner').classList.add('show');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(function(){ $('banner').classList.remove('show'); }, 2100);
  }
  function showToast(msg){
    var el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function(){ el.classList.remove('show'); }, 2300);
  }

  function skillDelta(s, next){
    var cur = next - 1, out = [];
    function d(label, a, b, suffix){ out.push(label + ' ' + a + ' <b>→ ' + b + (suffix||'') + '</b>'); }
    if (s.id==='katana'){ d('刀數', cur+1, next>=5?'8+6 雙層':next+1); d('傷害', katanaDmg(Math.max(1,cur)), katanaDmg(next)); d('範圍半徑', skillRange('katana',Math.max(1,cur)), skillRange('katana',next)); }
    else if (s.id==='hack'){ d('跳躍', hackJumps(Math.max(1,cur)), next>=5?9:hackJumps(next), ' 名'); d('跳躍範圍', skillRange('hack',Math.max(1,cur)), skillRange('hack',next)); d('每跳傷害', hackDmg(Math.max(1,cur)), hackDmg(next)); }
    else if (s.id==='mantis'){ d('斬擊傷害', mantisDmg(Math.max(1,cur)), mantisDmg(next)); d('斬擊範圍', skillRange('mantis',Math.max(1,cur)), skillRange('mantis',next)); if (next>=5) out.push('回血 <b>開啟</b>'); }
    else if (s.id==='smart'){ d('追蹤彈', cur+1, next>=5?7:next+1, ' 枚'); d('爆炸範圍', skillRange('smart',Math.max(1,cur)), skillRange('smart',next)); d('每枚傷害', smartDmg(Math.max(1,cur)), smartDmg(next)); }
    else if (s.id==='speed'){ d('移速', '+'+(cur*8)+'%', '+'+(next*8)+'%'); d('拾取範圍', '+'+(cur*10)+'%', '+'+(next*10)+'%'); }
    else if (s.id==='shield'){ d('護盾', cur*22, next*22 + (next>=5?22:0)); }
    else if (s.id==='heart'){ out.push('生命上限 <b>+' + (next>=5?60:30) + '</b>'); out.push('立即回復 <b>+36</b>'); }
    else if (s.id==='overclock'){ d('全傷害', '+'+(cur*14)+'%', '+'+(next*14)+'%'); d('射速', '+'+(cur*6)+'%', '+'+(next*6)+'%'); }
    else if (s.id==='pulse'){ d('脈衝傷害', pulseDmg(Math.max(1,cur)), pulseDmg(next)); d('脈衝範圍', skillRange('pulse',Math.max(1,cur)), skillRange('pulse',next)); }
    else if (s.id==='range'){
      d('全技能範圍', '+'+Math.round((rangeMultFor(cur)-1)*100)+'%',
        '+'+Math.round((rangeMultFor(next)-1)*100)+'%');
      var exId = ['katana','pulse','mantis','hack','smart']
        .filter(function(id){ return skillLv(id) > 0; })[0];
      if (exId) d(skillById(exId).name+'範圍',
        Math.round(baseRange(exId, skillLv(exId)) * rangeMultFor(cur)),
        Math.round(baseRange(exId, skillLv(exId)) * rangeMultFor(next)));
      else out.push('劍氣／脈衝／電弧／螳螂／導彈 <b>全部擴大</b>');
    }
    else if (s.id==='lifesteal'){ d('命中吸血', (cur*0.35).toFixed(2)+'%', next>=5?'3.50%':(next*0.35).toFixed(2)+'%'); d('擊殺回復', cur*0.5, next>=5?5:next*0.5); }
    else if (s.id==='critup'){ d('暴擊率', '+'+(cur*4)+'%', '+'+(next*4+(next>=5?4:0))+'%'); d('暴擊倍率', '+'+(cur*0.12).toFixed(2), '+'+(next*0.12+(next>=5?0.2:0)).toFixed(2)); }
    else if (s.id==='xplearn'){ d('經驗值', '+'+(cur*12)+'%', '+'+(next*12+(next>=5?20:0))+'%'); d('拾取範圍', '+'+(cur*6)+'%', '+'+(next*6+(next>=5?15:0))+'%'); }
    else if (s.id==='power'){ d('全傷害', '+'+Math.round((powerMultFor(cur)-1)*100)+'%',
      '+'+Math.round((powerMultFor(next)-1)*100)+'%'); out.push('普攻＋全部技能 <b>一起變痛</b>'); }
    else if (s.id==='regen'){ d('每秒回復', regenPerSec(cur), regenPerSec(next), ' 點'); }
    else if (s.id==='firewall'){ d('光環半徑', skillRange('firewall',Math.max(1,cur)), skillRange('firewall',next)); d('反彈充能', firewallCharges(Math.max(1,cur))+'發', firewallCharges(next)+'發'); d('反彈傷害', firewallDmg(Math.max(1,cur)), firewallDmg(next), ' 起跳'); }
    else if (s.id==='iaido'){ d('斬線傷害', iaidoDmg(Math.max(1,cur)), iaidoDmg(next)); d('斬線長度', skillRange('iaido',Math.max(1,cur)), skillRange('iaido',next)); }
    else if (s.id==='shadow'){ d('殘影數', shadowCount(Math.max(1,cur)), shadowCount(next)); d('每影傷害', shadowDmg(Math.max(1,cur)), shadowDmg(next)); }
    else if (s.id==='cyclone'){ d('鋸盤數', cycloneCount(Math.max(1,cur)), cycloneCount(next)); d('每擊傷害', cycloneDmg(Math.max(1,cur)), cycloneDmg(next)); }
    else if (s.id==='virus'){ d('每秒傷害', virusDps(Math.max(1,cur)), virusDps(next)); out.push('宿主死亡 <b>傳染周圍</b>'); }
    else if (s.id==='puppet'){ d('控制時間', puppetTime(Math.max(1,cur)).toFixed(1)+'秒', puppetTime(next).toFixed(1)+'秒'); out.push('它會 <b>攻擊自己人</b>'); }
    else if (s.id==='swarm'){ d('無人機', shadowCount(Math.max(1,cur)), shadowCount(next), ' 架'); d('每發傷害', swarmDmg(Math.max(1,cur)), swarmDmg(next)); }
    else if (s.id==='rift'){ d('漩渦傷害', riftDmg(Math.max(1,cur)), riftDmg(next)); d('裂縫半徑', skillRange('rift',Math.max(1,cur)), skillRange('rift',next)); }
    else if (s.id==='turret'){ d('每發傷害', turretDmg(Math.max(1,cur)), turretDmg(next)); if (next>=5) out.push('炮塔 <b>2 座</b>'); }
    else if (s.id==='quake'){ d('震波傷害', quakeDmg(Math.max(1,cur)), quakeDmg(next)); d('震波範圍', skillRange('quake',Math.max(1,cur)), skillRange('quake',next)); }
    else if (s.id==='bloodrage'){ d('殘血最高傷害', '+'+(cur*9)+'%', '+'+(next*9+(next>=5?30:0))+'%'); }
    else if (s.id==='fortress'){ d('站定減傷', '+'+(cur*3)+'%', '+'+(next*3+(next>=5?7:0))+'%'); d('站定傷害', '+'+(cur*4)+'%', '+'+(next*4+(next>=5?10:0))+'%'); }
    else if (s.id==='coolant'){ d('技能冷卻', '-'+(cur*6)+'%', '-'+(next*6+(next>=5?8:0))+'%'); }
    else if (s.id==='backup'){ d('復活生命', (35+cur*5)+'%', (35+next*5)+'%'); out.push('每局 <b>一次</b>'); }
    else if (s.id==='thorns'){ d('減傷', '+'+(cur*1.5)+'%', '+'+(next*1.5+(next>=5?4.5:0))+'%'); out.push('受擊 <b>荊棘反傷</b>'); }
    else if (s.id==='executioner'){ d('暴擊倍率', '+'+(cur*0.15).toFixed(2), '+'+(next*0.15+(next>=5?0.25:0)).toFixed(2)); d('對菁英/Boss', '+'+(cur*6)+'%', '+'+(next*6+(next>=5?15:0))+'%'); }
    if (cur===0) out = out.map(function(x){ return x.replace(/^([^ ]+) [^<]+<b>/, '$1 <b>'); });
    return out;
  }
  /* ---------- level up ---------- */
  function openLevelUp(){
    G.state = 'levelup';
    resetJoy(); /* thumb may still be down: no stale run after choosing */
    stopSandeHum();
    triggerGlitch(false);
    sfx('level');
    G.flash = Math.max(G.flash, 0.3);
    ringFx(G.player.x, G.player.y, 190, '#fcee0a', 7, { tier:3, color2:'#ff2e88' });
    ringFx(G.player.x, G.player.y, 120, '#00e5ee', 5, { tier:3 });
    burst(G.player.x, G.player.y-20, '#fcee0a', 22, 340, 0.65, 5);
    burst(G.player.x, G.player.y-20, '#ff2e88', 14, 280, 0.6, 4);
    burst(G.player.x, G.player.y-20, '#00e5ee', 14, 280, 0.6, 4);
    dmgText(G.player.x, G.player.y - 92, 'LEVEL UP!', true, '#fcee0a');
    $('levelTitle').textContent = '等級 ' + G.player.level;
    $('levelSub').textContent = '三圍輪流：' + (G.player.lastTri || '攻擊 +2.2%') +
      ' · 配裝 主動 ' + ownedCount('active') + '/5 · 被動 ' + ownedCount('passive') + '/5 — 再選一項義體';
    var cls = G.player.cls;
    var pool = SKILLS.filter(function(s){
      if (skillLv(s.id) >= s.max || !skillInPool(s.id, cls.id)) return false;
      /* 配裝 5+5: a full kind only offers upgrades to owned skills */
      if (skillLv(s.id) === 0 && ownedCount(s.kind) >= LOADOUT_MAX[s.kind]) return false;
      return true;
    });
    var weighted = [];
    pool.forEach(function(s){
      var w = cls.favored.indexOf(s.id)>=0 ? 3 : 1;
      if (skillLv(s.id)===4) w += 3; /* push Lv.5 into view */
      /* awakening chase: surface the paired passive when its active is
         Lv.4+ (or Lv.5 waiting), and the active when the pair is ready */
      if (s.kind === 'passive'){
        var actsW = pairsForPassive(s.id).filter(function(a){
          return skillInPool(a.id, cls.id); });
        if (actsW.some(function(a){ return skillLv(a.id) >= 4; }) &&
            skillLv(s.id) < 3) w += 5;
      }
      if (s.kind === 'active' && skillLv(s.id) === 4 && skillLv(s.pair) >= 3) w += 3;
      for (var i=0;i<w;i++) weighted.push(s);
    });
    var picks = [];
    while (picks.length < 3 && weighted.length){
      var idx = Math.floor(rand(0,weighted.length));
      var s = weighted[idx];
      if (picks.indexOf(s)<0) picks.push(s);
      weighted = weighted.filter(function(x){ return x!==s; });
    }
    /* build choice every level: guarantee one active-kind and one
       passive-kind offer when both exist in the pool */
    ['active','passive'].forEach(function(kind){
      if (picks.some(function(x){ return x.kind === kind; })) return;
      var cand = pool.filter(function(x){ return x.kind === kind && picks.indexOf(x) < 0; });
      if (cand.length && picks.length >= 3)
        picks[picks.length - 1] = cand[Math.floor(rand(0, cand.length))];
    });
    if (!picks.length){
      /* everything maxed: heal + parts instead of a dead choice */
      var fullApplied = applyPlayerHeal(G.player.maxHp - G.player.hp, true, true);
      G.runParts += 15;
      showToast(fullApplied >= 0 ? '義體全滿 — 生命全回復，P幣 +15'
        : '義體全滿 — 暴走中回復反噬，P幣 +15');
      G.levelQueue = 0; G.state = 'playing';
      return;
    }
    $('cards').innerHTML = picks.map(function(s, i){
      var cur = skillLv(s.id), next = cur+1;
      var pairLv = s.kind === 'active' ? skillLv(s.pair) : 0;
      var willEvo = next >= 5 && (s.kind === 'passive' || pairLv >= 3);
      var tier = willEvo ? 'tier-evo' : (cur===0 ? 'tier-new' : (next===3 ? 'tier-fx' : 'tier-up'));
      var tierName = willEvo ? (s.kind === 'active' ? '★ 覺醒' : '★ 滿階')
        : (cur===0 ? '◆ 新技能' : (next===3 ? '✦ 特效進階' : '▲ 強化'));
      var fxPrev = willEvo || next < 5 ? skillFxPreview(s.id, next) : '';
      var delta = skillDelta(s, next).map(function(x){ return '<span>' + x + '</span>'; }).join('');
      var descText = (next >= 5 && !willEvo)
        ? 'Lv.5 強化形態：數值提升到 5 級，但還沒覺醒。覺醒需要搭配被動「' +
          skillById(s.pair).name + '」Lv.3（目前 Lv.' + pairLv + '），湊齊後自動覺醒成「' + s.evoName + '」。'
        : s.desc(next);
      var awakenLine = '';
      if (s.kind === 'active'){
        awakenLine = willEvo
          ? '<span class="awakenLine ready">★ 覺醒條件達成：本技能 Lv.5 ＋「' +
            skillById(s.pair).name + '」Lv.' + pairLv + '/3 — 選它直接覺醒</span>'
          : '<span class="awakenLine">覺醒條件：本技能 Lv.5（' + Math.min(next,5) + '/5）＋搭配被動「' +
            skillById(s.pair).name + '」Lv.' + pairLv + '/3' +
            (pairLv < 3 ? ' — 還缺「' + skillById(s.pair).name + '」' + (3 - pairLv) + ' 級' : ' — 搭檔已就緒') +
            '</span>';
      } else {
        /* every paired active this class can roll (some passives pair
           with two actives — list them all, not just the first) */
        var acts = pairsForPassive(s.id).filter(function(a){
          return skillInPool(a.id, cls.id); });
        if (acts.length){
          var actList = acts.map(function(a){
            return '「' + a.name + '」Lv.' + skillLv(a.id) + '/5';
          }).join('、');
          var anyReady = acts.some(function(a){ return skillLv(a.id) >= 5; });
          var anyNear = acts.some(function(a){ return skillLv(a.id) >= 4; });
          awakenLine = '<span class="awakenLine' +
            (anyNear && cur < 3 ? ' pairBoost' : '') + '">⬢ 覺醒搭檔：' + actList +
            ' — 本被動「' + s.name + '」Lv.3（' + Math.min(next,3) + '/3）時，' +
            (anyReady ? '已 Lv.5 的搭檔立刻覺醒' : '搭檔升到 Lv.5 即覺醒') +
            '</span>';
        }
      }
      return '<button type="button" class="card kind-' + s.kind + ' ' + tier +
        (s.magenta?' magenta':'') + (willEvo?' evo':'') +
        '" data-skill="' + s.id + '">' +
        '<span class="glyphBig">' + skillIcon(s.id, willEvo) + '</span>' +
        '<span><span class="kindTag ' + s.kind + '">' + (s.kind === 'active' ? '主動' : '被動') + '</span>' +
        '<span class="tierTag">' + tierName + '</span><h3>' + (willEvo ? s.evoName : s.name) + '</h3>' +
        '<span class="lvTag">' + (willEvo ? s.name + ' Lv.5 ' + (s.kind === 'active' ? '覺醒形態' : '滿階形態')
          : (cur ? 'Lv.' + cur + ' → Lv.' + next : '新技能 Lv.1')) + '</span>' +
        '<p>' + descText + '</p>' +
        '<span class="deltaLine">' + delta + '</span>' +
        awakenLine +
        (fxPrev ? '<span class="fxPreview" style="display:block">' + fxPrev + '</span>' : '') +
        '<span class="keyHint">按 ' + (i+1) + ' 選擇 · 點卡片裝上</span></span></button>';
    }).join('');
    paintSkillIcons($('cards'));
    $('levelOverlay').classList.add('open');
    var cards = $('cards').querySelectorAll('.card');
    cards.forEach(function(card){
      card.addEventListener('click', function(){ chooseSkill(card.getAttribute('data-skill')); });
    });
  }
  function awakenCeremony(s){
    var p = G.player;
    sfx('awaken'); addShake(8);
    G.flash = Math.max(G.flash, 0.22);
    $('banner').classList.add('awaken');
    showBanner((s.kind === 'active' ? '覺醒：' : '滿階：') + s.evoName,
      s.kind === 'active'
        ? s.name + ' Lv.5 ＋「' + skillById(s.pair).name + '」Lv.' + skillLv(s.pair) + ' — 大招形態解放'
        : s.name + ' Lv.5 — 滿階形態解放');
    setTimeout(function(){ $('banner').classList.remove('awaken'); }, 2200);
    evoEdgeFx(s.id);
    var aCol = skillFxColor(s.id,5), aCol2 = skillFxColor2(s.id,5);
    ringFx(p.x,p.y,230,aCol,10,{ tier:3, color2:aCol2 });
    ringFx(p.x,p.y,150,aCol2,8,{ tier:3, color2:aCol });
    ringFx(p.x,p.y,84,'#ffffff',6,{ tier:2, color2:aCol });
    burst(p.x,p.y-20,aCol,26,360,0.75,5);
    burst(p.x,p.y-20,aCol2,18,300,0.65,4);
    burst(p.x,p.y-20,'#ffffff',10,240,0.5,4);
    glitchFx(p.x,p.y-26,aCol,{ tier:3, color2:aCol2 });
  }
  function chooseSkill(id){
    var s = skillById(id), p = G.player;
    var wasEvo = skillEvo(id);
    G.skills[id] = skillLv(id) + 1;
    var lv = G.skills[id];
    addPsych(2); /* installing chrome loads the brain; transforms on resume if full */
    if (id==='heart'){
      var gain = lv>=5 ? 60 : 30;
      p.maxHp += gain; applyPlayerHeal(36, true);
    }
    if (id==='shield') /* shieldBase already holds class+guild+core+boost */
      p.shield = p.maxShield = (p.shieldBase != null ? p.shieldBase : p.cls.shield) +
        lv*22 + (lv>=5?22:0);
    if (id==='range'){
      ringFx(p.x, p.y, rng(150), '#00c8d8', 7, { tier:2, color2:'#fcee0a' });
      ringFx(p.x, p.y, rng(96), '#fcee0a', 5, { tier:2 });
      dmgText(p.x, p.y - 68, '範圍 +' + Math.round((rangeMult()-1)*100) + '%',
        true, '#00c8d8');
    }
    if (id==='power'){
      ringFx(p.x, p.y, 132, '#ff003c', 7, { tier:2, color2:'#fcee0a' });
      dmgText(p.x, p.y - 68, '全傷害 +' + Math.round((powerMultFor(lv)-1)*100) + '%',
        true, '#ff003c');
    }
    if (id==='firewall'){
      ringFx(p.x, p.y, firewallRange(lv), '#00e65c', 7, { tier:lv>=5?3:2, color2:lv>=5?'#ff003c':'#065f2a' });
      dmgText(p.x, p.y - 68, '反入侵光環 半徑 ' + firewallRange(lv), true, '#7dff6a');
    }
    if (id==='regen'){
      ringFx(p.x, p.y, 110, '#37e08b', 6, { tier:2, color2:'#00c8d8' });
      dmgText(p.x, p.y - 68, '每秒回復 ' + regenPerSec(lv) + ' 點', true, '#7dff6a');
    }
    /* a passive reaching Lv.3 completes every waiting Lv.5 paired
       active (a passive can pair with two actives — awaken both) */
    var pairActs = (s.kind === 'passive' && lv === 3)
      ? pairsForPassive(id).filter(function(a){ return skillLv(a.id) >= 5; })
      : [];
    if (!wasEvo && skillEvo(id)){
      awakenCeremony(s);
    } else if (pairActs.length){
      showToast(s.name + ' Lv.3 — 覺醒條件湊齊！');
      awakenCeremony(pairActs[0]);
      if (pairActs.length > 1)
        showBanner('覺醒：' + pairActs.map(function(a){ return a.evoName; }).join('＋'),
          s.name + ' Lv.3 — ' + pairActs.map(function(a){ return a.name; }).join('、') +
          ' 同時覺醒，大招形態解放');
    } else if (lv >= 5 && s.kind === 'active'){
      sfx('evo');
      showBanner(s.name + ' Lv.5', '還沒覺醒 — 缺搭配被動「' + skillById(s.pair).name +
        '」Lv.3（目前 Lv.' + skillLv(s.pair) + '），湊齊自動覺醒');
      ringFx(p.x,p.y,150,skillFxColor(id,4),7,{ tier:2, color2:'#ffffff' });
    } else if (lv===3){
      sfx('evo');
      showToast(s.name + ' Lv.3 — 特效進階');
      ringFx(p.x,p.y,130,skillFxColor(id,3),7,{ tier:2, color2:'#ffffff' });
      burst(p.x,p.y-20,skillFxColor(id,3),16,280,0.55,4);
    } else {
      showToast((s.kind === 'active' ? '主動 · ' : '被動 · ') + s.name + ' Lv.' + lv + ' — 變強了');
    }
    G.levelQueue--;
    $('levelOverlay').classList.remove('open');
    if (G.levelQueue > 0){ openLevelUp(); }
    else { G.state = 'playing'; resetJoy(); }
    /* dock rebuild + HUD after the tap has painted, so choosing a card
       never waits on DOM work before combat resumes */
    deferAfterPaint(function(){ if (G){ renderSkillsRow(); updateHud(true); } });
  }

  /* ---------- settlement ---------- */
  function settle(){
    if (G.settled) return null;
    G.settled = true;
    var minutes = G.t/60, stage = G.stage || STAGES[0];
    var streetXp = Math.round((G.kills*0.55 + minutes*38 + G.player.level*3) * stage.loot);
    if (meta.streetLevel>=2) streetXp = Math.round(streetXp*1.1);
    var parts = G.runParts + Math.round((G.kills*0.28 + minutes*12) * stage.loot) +
      (meta.streetLevel>=2?10:0) + (G.cleared ? stage.clearParts : 0);
    /* core shards: time + elites + bosses, clear bonus on stage clear */
    var shards = Math.floor(minutes*1.5) + (G.eliteKills||0) + (G.bossKills||0)*4 +
      (G.cleared ? stage.shards : 0);
    var firstClear = null, unlockedDiff = null;
    if (G.cleared && stage.time){
      var sIdx = stageIndex(stage.id);
      var diffId = stage.diffId || 'normal';
      if (!meta.stage.diffStars[stage.id]) meta.stage.diffStars[stage.id] = {};
      var prevStars = meta.stage.diffStars[stage.id][diffId] || 0;
      meta.stage.diffStars[stage.id][diffId] = Math.max(prevStars, G.stars||1);
      meta.stage.stars[stage.id] = meta.stage.diffStars[stage.id].normal || 0;
      if (sIdx < 2 && diffId === 'normal')
        meta.stage.unlocked = Math.max(meta.stage.unlocked, sIdx+2);
      if (!prevStars){
        firstClear = firstClearBonus(stageById(stage.id), diffById(diffId));
        var di = diffIndex(diffId);
        if (di < 2) unlockedDiff = DIFFS[di+1].name;
      }
    }
    var loot = G.runLoot.slice();
    var clearMin = G.cleared
      ? (stage.legChance && Math.random() < stage.legChance ? 'legendary' : stage.clearRarity)
      : (minutes>=5 ? 'rare' : null);
    loot.push(addGearDrop(clearMin));
    if (G.cleared || (minutes >= 3 && Math.random() < 0.6))
      loot.push(addGearDrop(G.cleared && ((G.stars||0)>=3 || stage.diffId === 'nightmare') ? 'epic' : null));
    if (firstClear){
      parts += firstClear.parts;
      shards += firstClear.shards;
      if (firstClear.gear) loot.push(addGearDrop(firstClear.gear));
    }
    meta.parts += parts;
    meta.core.shards += shards;
    meta.runs = (meta.runs||0)+1;
    ensureProfile();
    meta.stats.kills += G.kills;
    meta.stats.eliteKills += (G.eliteKills || 0);
    meta.stats.bossKills += (G.bossKills || 0);
    meta.stats.berserk += (G.berserkCount || 0);
    meta.stats.sande += (G.sandeCount || 0);
    if (G.cleared && stage.time) meta.stats.clears++;
    var oldLv = meta.streetLevel;
    meta.streetXp += streetXp;
    while (meta.streetXp >= streetXpNext(meta.streetLevel)){
      meta.streetXp -= streetXpNext(meta.streetLevel);
      meta.streetLevel++;
    }
    if (G.t > bestTime) bestTime = G.t;
    /* guild: contribution + daily task progress accumulate at settlement */
    var guildResult = null, gg = ensureGuild();
    if (gg.id){
      var contrib = Math.round(G.kills*0.35 + minutes*22 + (G.berserkCount||0)*6 +
        (G.sandeCount||0)*1.5 + (G.eliteKills||0)*25);
      var gp = guildProg(gg.id), oldGuildLv = gp.level;
      gp.xp += contrib; gg.totalContrib = (gg.totalContrib||0) + contrib;
      while (gp.level < 10 && gp.xp >= guildXpNext(gp.level)){
        gp.xp -= guildXpNext(gp.level); gp.level++;
      }
      if (gp.level >= 10) gp.xp = Math.min(gp.xp, guildXpNext(10));
      var add = { kills:G.kills, survive:Math.floor(G.t), sande:G.sandeCount||0,
        berserk:G.berserkCount||0, elite:G.eliteKills||0 };
      Object.keys(add).forEach(function(k){
        gg.daily.prog[k] = (gg.daily.prog[k]||0) + add[k];
      });
      var claimable = GUILD_TASKS.filter(function(t){
        return (gg.daily.prog[t.id]||0) >= t.target && !gg.daily.claimed[t.id];
      }).map(function(t){ return t.name; });
      guildResult = { name:GUILDS[gg.id].name, contrib:contrib, level:gp.level,
        leveled:gp.level > oldGuildLv, claimable:claimable };
    }
    saveMeta(); updateStreetUI();
    return { streetXp:streetXp, parts:parts, shards:shards, loot:loot,
      leveled: meta.streetLevel>oldLv, newLv:meta.streetLevel, guild:guildResult,
      cleared:!!G.cleared, stars:G.stars||0, stage:stage,
      firstClear:firstClear, unlockedDiff:unlockedDiff };
  }
  function stageClear(){
    if (G.cleared || G.state === 'over') return;
    G.cleared = true;
    var p = G.player;
    /* stars: clear + healthy finish + kill count */
    G.stars = 1 + (p.hp >= p.maxHp*0.4 ? 1 : 0) + (G.kills >= G.stage.starKills ? 1 : 0);
    showBanner('通關「' + G.stage.name + ' · ' + G.stage.diffName + '」',
      G.stars + ' 星 — 終點 Boss 擊墜，帶著P幣與核心碎片回家強化');
    sfx('awaken'); triggerGlitch(true); addShake(9);
    G.flash = Math.max(G.flash, 0.3);
    ringFx(p.x, p.y, 260, '#fcee0a', 10);
    ringFx(p.x, p.y, 170, '#00c8d8', 8);
    burst(p.x, p.y-24, '#fcee0a', 30, 380, 0.8, 5);
    burst(p.x, p.y-24, '#ffffff', 18, 300, 0.7, 4);
    G.enemies.forEach(function(e){ if (!e.dead) burst(e.x, e.y-14, '#fcee0a', 5, 220, 0.5, 4); });
    G.enemies = []; G.ebullets = [];
    /* let the boss-kill slow-motion close-up play before settlement */
    setTimeout(function(){ endRun(true); }, REDUCED ? 350 : 1250);
  }
  function gameOver(){ endRun(false); }
  function endRun(cleared, retreated, reason){
    var updateSettle = reason === 'update';
    if (G.state==='over') return;
    G.state = 'over';
    stopSandeHum(); resetJoy();
    if (cleared){ sfx('levelup'); }
    else if (retreated){ sfx('mark'); }
    else { sfx('die'); addShake(10); G.flash = 0.25;
      burst(G.player.x, G.player.y, G.player.cls.color, 32, 340, 0.85, 4); }
    $('berserkFx').classList.remove('on'); $('sandeFx').classList.remove('on'); $('bossSandeFx').classList.remove('on');
    var result = settle();
    var stage = G.stage || STAGES[0];
    setTimeout(function(){
      $('finalTime').textContent = fmtTime(G.t);
      $('finalKills').textContent = String(G.kills);
      $('finalLevel').textContent = String(G.player.level);
      var starsEl = $('overStars');
      if (updateSettle){
        $('overKicker').textContent = 'UPDATE // ' + stage.no;
        $('overTitle').textContent = '更新結算';
        $('overQuote').textContent = '偵測到新版本 — 本局收益全數結算，重整後進新版。';
        starsEl.hidden = true;
      } else if (retreated){
        $('overKicker').textContent = 'RETREAT // ' + stage.no;
        $('overTitle').textContent = '撤退結算';
        $('overQuote').textContent = '活著離開也是本事 — 戰利品照算，街頭聲望照記。';
        starsEl.hidden = true;
      } else if (cleared){
        $('overKicker').textContent = 'STAGE CLEAR // ' + stage.no;
        $('overTitle').textContent = '通關「' + stage.name + (stage.diffName ? ' · ' + stage.diffName : '') + '」';
        $('overQuote').textContent = stage.bossName + ' 倒下 — 這條街今晚歸你。';
        starsEl.hidden = false;
        starsEl.innerHTML = starHTML(result.stars);
      } else if (stage.time){
        $('overKicker').textContent = 'SIGNAL LOST // ' + stage.no;
        $('overTitle').textContent = '挑戰失敗';
        $('overQuote').textContent = '「' + stage.name + '」目標 ' + fmtTime(stage.time) +
          ' 擊敗 ' + stage.bossName + ' — 你撐到 ' + fmtTime(G.t) + '。現實無法按下退回鍵，但可以再打一次。';
        starsEl.hidden = true;
      } else {
        $('overKicker').textContent = 'SIGNAL LOST // BEYOND THE BLACKWALL';
        $('overTitle').textContent = '你倒下了';
        $('overQuote').textContent = '現實無法按下退回鍵。';
        starsEl.hidden = true;
      }
      var rank = (retreated || updateSettle)
        ? (G.t>=300 ? ['A','全身而退'] : G.t>=180 ? ['B','見好就收'] : G.t>=90 ? ['C','戰術撤退'] : ['D','先撤為敬'])
        : cleared
        ? (result.stars>=3 ? ['S','完美通關'] : result.stars===2 ? ['A','漂亮通關'] : ['B','險勝通關'])
        : (G.t>=420 || G.kills>=900) ? ['S','臺北城傳說']
        : (G.t>=300 || G.kills>=550) ? ['A','碎骨型剋星']
        : (G.t>=180 || G.kills>=300) ? ['B','街頭狠角色']
        : (G.t>=90 || G.kills>=120) ? ['C','站穩腳步'] : ['D','街頭新血'];
      $('rankLetter').textContent = rank[0];
      $('rankTitle').textContent = rank[1];
      var nextStage = (cleared && stage.time && stage.diffId === 'normal' && stageIndex(stage.id) < 2)
        ? STAGES[stageIndex(stage.id)+1] : null;
      var nextBtn = $('nextStageBtn');
      nextBtn.hidden = !nextStage;
      if (nextStage) nextBtn.textContent = '▶ 下一關「' + nextStage.name + '」';
      $('restartBtn2').textContent = cleared ? '▶ 再打一次（刷星與碎片）' : '▶ 再來一局';
      var lootHtml = result.loot.map(function(d){
        var r = RARITIES[d.gear.rarity];
        return '<div class="lootRow"><div class="gearIconWrap" style="--rc:' + r.color + '">' +
          gearIconHTML(d.gear) + '</div><div><span class="lootName" style="color:' + r.color + '">' +
          escHtml(d.gear.name) + '</span> <span class="rarityTag" style="background:' + r.color + '">' + r.name + '</span>' +
          '<div class="lootMeta">' + slotName(d.gear.slot) + weaponTagHTML(d.gear) + ' · ' + statsText(d.gear) + ' · 評分 ' + gearScore(d.gear) +
          (d.autoParts ? ' · 背包已滿，轉P幣 +' + d.autoParts
            : ' · 已進背包，到裝備頁可裝備/強化' +
              (d.freed ? '（背包滿，自動分解弱裝「' + escHtml(d.freed) + '」+' + d.freedParts + ' P幣騰位）' : '')) +
          '</div>' + compareSummaryHTML(d.gear) + '</div></div>';
      }).join('');
      $('settleBox').innerHTML = settleProfileHTML() +
        (updateSettle
          ? '<div><b>更新結算</b> — 存活 <b>' + fmtTime(G.t) + '</b>，本局收益全數結算如下</div>'
          : retreated
          ? '<div><b>主動撤退</b> — 存活 <b>' + fmtTime(G.t) + '</b>，本局收益全數結算如下</div>'
          : stage.time
          ? '<div>' + (cleared
              ? '<b>通關「' + stage.name + ' · ' + stage.diffName + '」' + result.stars + ' 星</b>' +
                (nextStage ? ' — <b>已解鎖「' + nextStage.name + '」</b>' : '') +
                (result.unlockedDiff ? ' — <b>已解鎖本關「' + result.unlockedDiff + '」難度</b>' : '') +
                (stage.diffId === 'nightmare' && !result.unlockedDiff ? ' — 噩夢征服，你是這座城的傳說' : '')
              : '「' + stage.name + ' · ' + stage.diffName + '」未通關 — 目標 ' +
                fmtTime(stage.time) + ' 擊敗 ' + stage.bossName) +
            '</div>' +
            (result.firstClear
              ? '<div><b>★ 首通獎勵</b>：P幣 +' + result.firstClear.parts +
                ' · 核心碎片 +' + result.firstClear.shards +
                (result.firstClear.gear
                  ? ' · ' + RARITIES[result.firstClear.gear].name + '裝備 ×1（見下方掉落）' : '') +
                '</div>' : '')
          : '<div>黑牆之外存活 <b>' + fmtTime(G.t) + '</b></div>') +
        '<div>街頭聲望 <b>+' + result.streetXp + '</b>' +
        (result.leveled ? ' — <b>街頭等級升到 Lv.' + result.newLv + '，新核心節點可能已解鎖！</b>' : '（街頭 Lv.' + meta.streetLevel + '）') + '</div>' +
        '<div>' + coinIcon() + 'P幣 <b>+' + result.parts + '</b> · 核心碎片 <b>+' + result.shards + '</b>' +
        '（到「核心強化」升級局外核心）· 最高連殺 <b>' + G.bestStreak + '</b></div>' +
        (result.guild
          ? '<div>' + result.guild.name + '貢獻 <b>+' + result.guild.contrib + '</b>' +
            (result.guild.leveled ? ' — <b>幫派升到 Lv.' + result.guild.level + '，專屬加成提升！</b>'
              : '（幫派 Lv.' + result.guild.level + '）') +
            ' · 暴走 ' + (G.berserkCount||0) + ' 次 · 神經緩時 ' + (G.sandeCount||0) + ' 次' +
            (result.guild.claimable.length
              ? '<br><b>每日任務可領獎：' + result.guild.claimable.join('、') + '</b>（到幫派頁領取）' : '') +
            '</div>'
          : '<div>尚未加入幫派——到「幫派」選一個，每局結算累積貢獻與每日任務。</div>') +
        lootHtml;
      $('bestLine').textContent = '最佳存活 ' + fmtTime(bestTime) + ' · 已出戰 ' + (meta.runs||0) +
        ' 局 · 街頭 Lv.' + meta.streetLevel + ' · P幣 ' + partsLabel() +
        ' · 核心碎片 ' + meta.core.shards;
      paintGearIcons($('overOverlay'));
      paintSkillIcons($('overOverlay'));
      $('hud').classList.add('hidden');
      triggerGlitch(true);
      $('overOverlay').classList.add('open');
      updateStreetUI(); /* stage stars / unlocks / shards on the home screen */
      /* update check: if a new version was found mid-run, it now starts
         the settle-then-reload countdown on this screen */
      if (window.__tcsOnRunSettled) window.__tcsOnRunSettled();
    }, cleared ? 1500 : ((retreated || updateSettle) ? 350 : 850));
  }


  /* Bridge for the update-check script (separate IIFE below): it polls
     data:application/json;base64,eyJkYXRlIjoiMjAyNi0xMi0xMyIsImxhYmVsIjoiQ0JUIHYwLjEuMjUiLCJ2ZXJzaW9uIjoiMC4xLjI1In0K and, when a newer build appears mid-run, must
     settle this run before reloading — never yank an unsettled run.
     state: 'none' menu/no run · 'active' playing/paused/level-up ·
     'settled' run over, settlement shown or about to show. */
  window.__tcsRunBridge = {
    state: function(){
      if (!G) return 'none';
      return G.state === 'over' ? 'settled' : 'active';
    },
    /* settle the live run for an update; false = nothing worth
       settling (no run / already over / first seconds), caller may
       reload straight away */
    settleForUpdate: function(){
      if (!G || G.state === 'over') return false;
      showOverlay(null);
      if (G.cleared) { endRun(true); return true; }
      if (G.t <= 5) return false;
      endRun(false, true, 'update');
      return true;
    }
  };

  /* ================= art: pixel characters ================= */
  function pxShadow(c, x, y, w) {
    c.save(); c.globalAlpha = 0.4; c.fillStyle = '#05080c';
    c.fillRect(pxSnap(x - w / 2), pxSnap(y - 2), pxSnap(w), 6);
    c.fillRect(pxSnap(x - w / 2) + 6, pxSnap(y + 3), pxSnap(w) - 12, 4);
    c.restore();
  }
  /* opts: x,y (feet), s pixel scale, face, walk, moving, atk 0..1, t,
     alpha, ghost tint, hurt seconds, berserk / weak / sande states, turn.
     Motion language: idle breathes and shifts weight side to side; running
     leans into the stride with landing squash and airborne stretch;
     attacks coil back (raise), tremble (hold), lunge through (strike) and
     settle (recover); turning twists the body narrow for a beat. */
  /* body types are unmistakable at a glance: swordsman tall + slim,
     hacker slender, heavy a wide giant. sx/sy ride on every pose fx. */
  var HERO_BODY = {
    samurai:   { s:1.22, sx:0.95, sy:1.02, rimA:'#fcee0a', rimB:'#00e5ee' },
    netrunner: { s:1.16, sx:0.93, sy:1.02, rimA:'#ff2e9e', rimB:'#00e5ee' },
    merc:      { s:1.22, sx:1.06, sy:1.00, rimA:'#ff2e9e', rimB:'#00e5ee' }
  };
  function heroBody(id){ return HERO_BODY[id] || HERO_BODY.samurai; }
  function drawCharacter(c, clsId, o) {
    var body = heroBody(clsId);
    var s = (o.s || 1.24) * body.s, face = o.face || 1, t = o.t || 0;
    var atk = o.atk || 0, pr = 1 - atk, kind = o.atkKind || '', side = o.atkSide || 1;
    var stage = -1, poseName;
    if (atk > 0){
      if (kind === 'gun') stage = pr < 0.12 ? 0 : (pr < 0.62 ? 2 : 3);
      else if (kind === 'iaido') stage = pr < 0.3 ? 0 : (pr < 0.56 ? 1 : (pr < 0.72 ? 2 : 3));
      else stage = pr < 0.14 ? 0 : (pr < 0.30 ? 1 : (pr < 0.66 ? 2 : 3));
    }
    if ((o.hurt || 0) > 0) poseName = 'hurt';
    else if (atk > 0) poseName = (kind === 'iaido' ? 'iai' : 'atk') + stage;
    else if (o.moving) poseName = 'run' + (Math.floor((o.walk || 0) / (Math.PI / 4)) % 8);
    else poseName = 'idle' + (Math.floor(t * 2.2) % 4);
    var img = hdImage('hero', clsId, poseName, !!o.berserk, o.clean ? null : hdGearInfo(), 0);
    /* dx / leanFx are facing-relative; sx/sy squash around the feet */
    var dx = 0, leanFx = 0, sx = 1, sy = 1, bobY = 0, rec = o.recoil || 0;
    if ((o.hurt || 0) > 0){
      dx = -5; leanFx = -8; sy = 0.95; sx = 1.04; bobY = 2;
    } else if (atk > 0 && kind === 'gun'){
      if (stage === 0){ dx = -2; leanFx = -3; sy = 1.02; }
      else if (stage === 2){
        dx = -6 * rec + Math.sin(t * 95) * 2.4 * rec;
        bobY = Math.cos(t * 110) * 1.8 * rec;
        leanFx = -8 * rec; sy = 1 - 0.04 * rec; sx = 1 + 0.03 * rec;
      } else { dx = -2; leanFx = -2; }
    } else if (atk > 0 && kind === 'hack'){
      if (stage === 0){ dx = -3; leanFx = -5; sy = 1.03; bobY = -2; }
      else if (stage === 1){ dx = -4 + Math.sin(t * 70) * 0.9; leanFx = -6; sy = 1.04; bobY = -3; }
      else if (stage === 2){ dx = 8; leanFx = 9; sy = 0.96; sx = 1.04; bobY = 1; }
      else { dx = 4 * (1 - (pr - 0.66) / 0.34); leanFx = 3; }
    } else if (atk > 0 && kind === 'iaido'){
      /* coil low with hand on hilt, freeze trembling, flash forward on
         the draw, then dead-still resheath — the pause is the point */
      if (stage === 0){ dx = -4; leanFx = -5; sy = 0.96; sx = 1.02; bobY = 2; }
      else if (stage === 1){ dx = -5 + Math.sin(t * 80) * 0.6; leanFx = -7; sy = 0.95; sx = 1.03; bobY = 3; }
      else if (stage === 2){ dx = 16; leanFx = 14; sy = 0.94; sx = 1.07; bobY = 2; }
      else { dx = 9; leanFx = 5; sy = 1.0; sx = 1.0; bobY = 0; }
    } else if (atk > 0){
      var heavy = kind === 'slashHeavy';
      if (stage === 0){ dx = -4; leanFx = -6; sy = 0.96; sx = 1.03; bobY = 2; }
      else if (stage === 1){
        dx = -5 + Math.sin(t * 72) * 0.9; leanFx = -8; sy = 0.95; sx = 1.04; bobY = 2;
      }
      else if (stage === 2){
        dx = heavy ? 14 : 11; leanFx = 12; sy = 0.92; sx = 1.08; bobY = 3;
      }
      else { dx = 5 * (1 - (pr - 0.66) / 0.34); leanFx = 4; sy = 1.02; bobY = -1; }
    } else if (o.moving){
      var ph = o.walk || 0, fr8 = Math.floor(ph / (Math.PI / 4)) % 8;
      leanFx = 5 + Math.sin(ph) * 1.6;
      dx = 2;
      bobY = Math.sin(ph * 2) * 2.6 - 1;
      if (fr8 === 1 || fr8 === 5){ sy = 0.94; sx = 1.05; bobY += 2; }       /* landing squash */
      else if (fr8 === 3 || fr8 === 7){ sy = 1.05; sx = 0.96; bobY -= 3; }  /* airborne stretch */
    } else {
      var breath = Math.sin(t * 3.6), swayW = Math.sin(t * 1.8);
      bobY = breath * 1.7;
      leanFx = 2.5 + swayW * 1.6;
      dx = swayW * 2;
      sy = 1 + breath * 0.018; sx = 1 - breath * 0.012;
    }
    var turn = o.turn || 0;
    if (turn > 0 && atk <= 0){
      leanFx -= turn * 9; sx *= 1 - turn * 0.09; bobY -= turn * 2;
    }
    if (o.berserk){ leanFx += Math.sin(t * 40) * 1.6; sy *= 1.02; }
    var lean = face * dx;
    var gy0 = o.y + bobY;
    var fx = { lean:leanFx, sx:sx * body.sx, sy:sy * body.sy };
    if (!o.ghost) pxShadow(c, o.x, o.y + 2, 36 * s * clamp(1 + bobY * 0.012, 0.88, 1.08));
    /* strike afterimages: the raised/hold pose still hanging behind the chop */
    if (!o.ghost && !o.topOnly && atk > 0 && stage >= 2 && kind !== 'gun'){
      var holdImg = hdImage('hero', clsId, kind === 'iaido' ? 'iai1' : 'atk1', !!o.berserk, o.clean ? null : hdGearInfo(), 0);
      var resA = stage === 2 ? 0.34 : 0.16 * (1 - (pr - 0.66) / 0.34);
      drawHD(c, holdImg, o.x - face * 7, gy0 - 3, s, face, resA,
        kind === 'hack' ? '#00e5ee' : '#ff2e88', { lean:-6, sx:body.sx, sy:1.02 * body.sy });
      drawHD(c, holdImg, o.x - face * 14, gy0 - 5, s, face, resA * 0.55,
        kind === 'hack' ? '#ff2e88' : '#00e5ee', { lean:-9, sx:body.sx, sy:1.03 * body.sy });
    }
    /* run speed streaks kicking off the heels */
    if (!o.ghost && !o.topOnly && o.moving && atk <= 0){
      c.save();
      for (var sk = 0; sk < 3; sk++){
        var skPh = ((o.walk || 0) * 1.4 + sk * 2.1) % 6.28;
        c.globalAlpha = 0.28 + 0.2 * Math.sin(skPh);
        c.fillStyle = sk % 2 ? '#ffffff' : '#fcee0a';
        c.fillRect(pxSnap(o.x - face * (20 + sk * 9 + Math.sin(skPh) * 5)) - 5,
          pxSnap(o.y - 4 - sk * 7) - 2, 11, 4);
      }
      c.restore();
    }
    if (!o.ghost && o.berserk && !o.topOnly) {
      var jit = Math.round(Math.sin(t * 54) * 2);
      drawHD(c, img, o.x + lean + jit, gy0, s, face, 0.2, '#ff1744', fx);
      drawHD(c, img, o.x + lean - jit, gy0 - 2, s, face, 0.15, '#fcee0a', fx);
      c.save();
      for (var ai = 0; ai < 9; ai++) {
        var ph = (t * 1.9 + ai * 0.37) % 1;
        var ax2 = o.x + lean + (ai - 4) * 7 + Math.sin(t * 9 + ai * 2.1) * 4;
        c.globalAlpha = (1 - ph) * 0.75;
        c.fillStyle = ai % 3 === 0 ? '#ffffff' : (ai % 2 ? '#fcee0a' : '#ff1744');
        c.fillRect(pxSnap(ax2) - 2, pxSnap(gy0 - ph * 66) - 5, 4, 10);
      }
      c.restore();
      for (var hi = 0; hi < 6; hi++) {
        var hx = o.x + lean - face * (10 + hi * 2);
        var hy = gy0 - 54 + hi * 3;
        for (var hs = 0; hs < 4; hs++) {
          var wav = Math.sin(t * 17 + hi * 1.7 + hs * 1.3) * 4;
          pxRect(c, hx - face * hs * 7 - 2, hy + hs * 5 + wav - 2, 6, 5,
            hs === 3 ? '#ff1744' : (hi % 2 ? '#1e202e' : '#3a1028'));
        }
      }
    }
    if (!o.ghost && o.sande && !o.topOnly) {
      drawHD(c, img, o.x + lean - face * 3, gy0, s, face, 0.16, '#00c8d8', fx);
      drawHD(c, img, o.x + lean + face * 3, gy0 - 2, s, face, 0.13, '#fcee0a', fx);
    }
    if (o.hero && !o.ghost && !o.topOnly) {
      /* wet-asphalt reflection: flipped neon silhouette under the feet */
      drawHD(c, img, o.x + lean, o.y + 6, s, face, 0.20, body.rimA,
        { lean:fx.lean * 0.4, sx:fx.sx, sy:-0.52 * body.sy });
      drawHD(c, img, o.x + lean + face * 3, o.y + 8, s, face, 0.12, body.rimB,
        { lean:fx.lean * 0.4, sx:fx.sx, sy:-0.40 * body.sy });
    }
    if (o.hero && !o.ghost) {
      /* Katana-Zero rim light: class neon on the lit side, pink/cyan
         counter-rim on the shadow side, black core separation between.
         Enemies keep the red hostile outline instead. */
      var rimLit = [[-1,0],[0,-1]];
      var rimShadow = [[1,0],[0,1]];
      for (var ho = 0; ho < rimLit.length; ho++)
        drawHD(c, img, o.x + lean + face * rimLit[ho][0], gy0 + rimLit[ho][1], s, face, 1, body.rimA, fx);
      for (var ho2 = 0; ho2 < rimShadow.length; ho2++)
        drawHD(c, img, o.x + lean + face * rimShadow[ho2][0], gy0 + rimShadow[ho2][1], s, face, 1, body.rimB, fx);
      var heroOffs2 = [[-1,0],[1,0],[0,-1],[0,1]];
      for (var ho3 = 0; ho3 < heroOffs2.length; ho3++)
        drawHD(c, img, o.x + lean + heroOffs2[ho3][0], gy0 + heroOffs2[ho3][1], s, face, 1, '#05070a', fx);
    }
    drawHD(c, img, o.x + lean, gy0, s, face,
      o.alpha != null ? o.alpha : 1, o.ghost || null, fx);
    if (!o.ghost && o.weak && !o.topOnly)
      drawHD(c, img, o.x + lean, gy0, s, face, 0.3, '#8a94a2', fx);
    if (!o.ghost && (o.hurt || 0) > 0 && !o.topOnly) {
      /* hurt flash: white / red blink over the hurt pose */
      drawHD(c, img, o.x + lean, gy0, s, face, 0.55,
        Math.floor(t * 24) % 2 ? '#ffffff' : '#ff1744', fx);
    }
    if (!o.ghost && o.berserk && !o.topOnly) {
      var eyeY = gy0 - 37 * s;
      [-4, 3].forEach(function(eo) {
        var ex = o.x + lean + face * eo * s;
        pxRect(c, ex - 2, eyeY - 2, 5, 5, '#ff1744');
        pxRect(c, ex - 1, eyeY - 1, 3, 3, '#ffffff');
        for (var es = 1; es <= 3; es++)
          pxRect(c, ex + face * es * 6 - 2, eyeY - 1, 5, 3, es === 1 ? '#ff5c7a' : '#8f1028');
      });
    }
    if (o.ghost || atk <= 0) return;
    var handX = o.x + lean + face * 17, handY = gy0 - 30;
    if (kind === 'iaido') {
      /* horizontal draw-slash light arc: a flat white-yellow blade line
         flashing across at waist height, trailing stepped afterimages */
      var drawP = clamp((pr - 0.54) / 0.16, 0, 1);
      if (drawP > 0 && stage <= 2){
        for (var it = 3; it >= 0; it--){
          var ip = clamp(drawP - it * 0.22, 0, 1);
          if (ip <= 0) continue;
          c.save(); c.globalAlpha = (it === 0 ? 1 : 0.4 - it * 0.1);
          for (var isg = 0; isg <= 7; isg++){
            var ixx = o.x + lean + face * (-26 + ip * 78) * (isg / 7) - face * it * 5;
            var iyy = gy0 - 34 + Math.sin(isg / 7 * Math.PI) * -7 + it * 3;
            pxRect(c, ixx - 4, iyy - 3, 9, it === 0 ? 6 : 5,
              isg > 5 ? '#ffffff' : (it % 2 ? '#00e5ee' : '#ff2e88'));
          }
          c.restore();
        }
      }
    } else if (kind === 'slash' || kind === 'slashHeavy' || kind === 'mantis') {
      if (kind === 'mantis'){
        /* both forearms split open into long curved arm-blades that cross
           in an X in front of the body — housed, jointed, neon-edged */
        var mSweep = clamp((pr - 0.34) / 0.3, 0, 1);
        mSweep = mSweep * mSweep * (3 - 2 * mSweep);
        [-1, 1].forEach(function(ms){
          var shX = o.x + lean + face * 6, shY = gy0 - 34;
          var elX = o.x + lean + face * (ms < 0 ? -4 : 16), elY = gy0 - (ms < 0 ? 18 : 26);
          var tipAng = (face > 0 ? 0 : Math.PI) + ms * (-1.5 + mSweep * 2.6) * (face > 0 ? 1 : -1);
          var tipX2 = elX + Math.cos(tipAng) * 58, tipY2 = elY + Math.sin(tipAng) * 46;
          c.save();
          c.strokeStyle = '#05070a'; c.lineWidth = 11; c.lineCap = 'round';
          c.beginPath(); c.moveTo(shX, shY); c.lineTo(elX, elY); c.stroke();
          c.strokeStyle = '#454e5e'; c.lineWidth = 7;
          c.beginPath(); c.moveTo(shX, shY); c.lineTo(elX, elY); c.stroke();
          c.strokeStyle = '#00c8d8'; c.lineWidth = 2;
          c.beginPath(); c.moveTo(shX, shY - 2); c.lineTo(elX, elY - 2); c.stroke();
          /* curved blade from the elbow housing to the tip */
          var midX = (elX + tipX2) / 2 - Math.sin(tipAng) * ms * 10;
          var midY = (elY + tipY2) / 2 + Math.cos(tipAng) * ms * 10;
          c.strokeStyle = '#05070a'; c.lineWidth = 10;
          c.beginPath(); c.moveTo(elX, elY); c.quadraticCurveTo(midX, midY, tipX2, tipY2); c.stroke();
          c.strokeStyle = '#e8ecf0'; c.lineWidth = 6;
          c.beginPath(); c.moveTo(elX, elY); c.quadraticCurveTo(midX, midY, tipX2, tipY2); c.stroke();
          c.strokeStyle = '#ff2e9e'; c.lineWidth = 2.6;
          c.beginPath(); c.moveTo(elX, elY + 2); c.quadraticCurveTo(midX, midY + 2, tipX2, tipY2); c.stroke();
          c.fillStyle = '#fcee0a'; c.fillRect(elX - 4, elY - 4, 8, 8);
          c.fillStyle = '#ffffff'; c.fillRect(tipX2 - 3, tipY2 - 3, 6, 6);
          c.restore();
        });
      }
      var blades = kind === 'mantis' ? [-1, 1] : [side];
      /* blade stays cocked overhead through raise+hold, then sweeps the
         full overhead arc in the strike window and trails into recover */
      var sweep = clamp((pr - 0.4) / 0.28, 0, 1);
      sweep = sweep * sweep * (3 - 2 * sweep);
      for (var bi = 0; bi < blades.length; bi++) {
        var bs = blades[bi];
        for (var trail = 3; trail >= 0; trail--) {
          var tp = clamp(sweep - trail * 0.16, 0, 1);
          var a = (face > 0 ? 0 : Math.PI) + bs * (-2.35 + tp * 3.3) * (face > 0 ? 1 : -1);
          var bl = kind === 'slashHeavy' ? 42 : 37;
          var alpha = (trail === 0 ? 1 : 0.36 - trail * 0.09) * (sweep > 0 ? 1 : 0.3);
          c.save(); c.globalAlpha = alpha;
          for (var seg = 0; seg <= 6; seg++) {
            var f = seg / 6;
            var bx = handX + Math.cos(a) * bl * f, by = handY + Math.sin(a) * bl * f * 0.82;
            var col = seg < 1 ? '#3a2a1c' : (seg < 2 ? '#fcee0a' : (trail === 0 && seg > 4 ? '#ffffff' : (trail % 2 ? '#00e5ee' : '#ff2e88')));
            pxRect(c, bx - 3, by - 3, trail === 0 ? 7 : 6, trail === 0 ? 7 : 6, col);
          }
          c.restore();
        }
      }
    } else if (kind === 'gun' && stage >= 2) {
      var ga = o.atkDir != null ? o.atkDir : (face > 0 ? 0 : Math.PI);
      var gx = o.x + lean + face * 13, gyy = gy0 - 31;
      for (var gs = 0; gs <= 4; gs++)
        pxRect(c, gx + Math.cos(ga) * gs * 7 - 3, gyy + Math.sin(ga) * gs * 7 - 3, 7, 7,
          gs === 4 ? '#d8c832' : '#39424f');
      if ((o.recoil || 0) > 0.45) {
        var mx = gx + Math.cos(ga) * 38, my = gyy + Math.sin(ga) * 38;
        pxRect(c, mx - 5, my - 5, 11, 11, '#ff2e88');
        pxRect(c, mx - 4, my - 4, 9, 9, '#ffe9a8');
        pxRect(c, mx + Math.cos(ga) * 10 - 3, my + Math.sin(ga) * 10 - 3, 7, 7, '#e08a2e');
        pxRect(c, mx - 2, my - 11, 5, 6, '#ffe9a8');
        pxRect(c, mx - 2, my + 6, 5, 6, '#ffe9a8');
      }
    } else if (kind === 'hack') {
      /* charge orb swells overhead through raise+hold, bursts on release */
      var orbR = stage === 0 ? 8 + pr * 22 : (stage === 1 ? 16 + Math.sin(t * 46) * 2.5
        : (stage === 2 ? 20 : 9));
      var orbX = handX + face * (stage >= 2 ? 12 : 2), orbY = handY - (stage >= 2 ? 8 : 26);
      pxEllipse(c, orbX, orbY, orbR, orbR, '#00e5ee', 4, 0.95, 30);
      pxEllipse(c, orbX, orbY, orbR * 0.62, orbR * 0.62, '#ff2e88', 3, 0.85, 36);
      pxRect(c, orbX - 3, orbY - 3, 7, 7, '#ffffff');
      if (stage === 1)
        for (var sp2 = 0; sp2 < 5; sp2++){
          var sa = t * 9 + sp2 * 1.26;
          pxRect(c, orbX + Math.cos(sa) * (orbR + 6) - 2, orbY + Math.sin(sa) * (orbR + 6) - 2,
            5, 5, sp2 % 2 ? '#fcee0a' : '#00e5ee');
        }
      for (var ci = 0; ci < 4; ci++) {
        var cx2 = handX + face * (2 + ci * 7), cy2 = handY - 18 + ((pr * 26 + ci * 9) % 24);
        pxRect(c, cx2, cy2, 4, 6, ci % 2 ? '#00c8d8' : '#fcee0a');
      }
    }
  }
  /* ================= art: pixel enemies (red outline = hostile) ================= */
  var ENEMY_SPRITE = { punk:'punk', sakura:'sakura', hacker:'hacker', runner:'runner',
    brute:'brute', corp:'corp', drone:'drone', boss:'boss', maxtac:'brute' };
  var ENEMY_SCALE = { punk:0.76, sakura:0.84, hacker:0.81, runner:0.71,
    brute:1.02, corp:0.84, drone:0.66, boss:1.29 };
  /* combat sprite sheets per enemy type (drone keeps its programmatic
     sprite); heights are figure px, in the hero's proportion band so
     nobody reads as a sticker pasted over the street */
  var ENEMY_SHEET = { punk:'enemy-punk', runner:'enemy-punk',
    sakura:'enemy-katana', hacker:'enemy-hacker', corp:'corp-heavy',
    brute:'enemy-heavy', elite:'enemy-heavy', boss:'boss-heavy',
    maxtac:'enemy-maxtac' };
  /* tiny proportion band: hero 56px, street enemies 42-48px just under
     it, brute/elite step up, boss ~110px — screen stays breathable */
  var ENEMY_H = { punk:44, runner:42, sakura:46, hacker:48, corp:44,
    brute:60, elite:66, boss:110, maxtac:62 };
  /* same sheet, different faction read: a light colour wash */
  var ENEMY_WASH = { runner:'#ff8ac2', corp:'#fcee0a' };
  /* faction outline colours: every gang reads by its rim at a glance —
     punk lime / sakura pink / deep-net cyan / steel-beast orange /
     corp yellow / drone violet / taskforce green / boss red.
     The player never uses these: white + class-colour tech ring. */
  var FACTION_COL = { punk:'#8ee63a', runner:'#ff2e9e', sakura:'#ff2e9e',
    hacker:'#00e5ee', brute:'#ff7a1a', corp:'#fcee0a', drone:'#b388ff',
    elite:'#ff7a1a', maxtac:'#39ff6a', boss:'#ff1744' };
  function drawEnemy(c, e, t) {
    var p = G.player;
    var face = e.x < p.x ? 1 : -1;
    var name = ENEMY_SPRITE[e.type] || 'punk';
    var ePose, winding = e.state==='windup' || e.state==='scatterWind' ||
      e.state==='slamWind' || e.state==='sandeWind';
    if (e.flash > 0.06) ePose = 'hurt';
    else if (winding) ePose = (e.stateT || 0) < 0.22 ? 'atk1' : 'atk0';  /* raise, then hold */
    else if (e.state==='lunge' || e.state==='charge' || e.state==='sandeDash') ePose = 'atk2';
    else if (e.state==='recover') ePose = 'atk3';
    else if (e.type === 'drone') ePose = 'idle' + (Math.floor(t * 2.4 + e.seed) % 4);
    else ePose = 'run' + (Math.floor(e.walkPhase / (Math.PI / 4)) % 8);
    var sheetKey = ENEMY_SHEET[e.type];
    var useSheet = !!(sheetKey && sheetReady(sheetKey));
    var eImg = useSheet ? null :
      hdImage('enemy', name, ePose, false, null, e.variant || 0);
    var crowd = G.enemies.length;
    /* 8-direction frame from the smoothed movement facing (same frame
       order as the hero sheets); walk life comes from bob/sway below */
    var eFaceAng = e.faceAng != null ? e.faceAng
      : Math.atan2(p.y - e.y, p.x - e.x);
    var eFrame = dirIndex(eFaceAng);
    var leanDir = Math.cos(eFaceAng) >= 0 ? 1 : -1;
    /* same motion language as the hero, seed-offset so the crowd never
       bobs in unison: stride lean + bounce, wind-up coil, lunge stretch */
    var eLeanFx = 0, eSx = 1, eSy = 1, bob = 0, eDx = 0;
    if (e.type === 'drone'){
      bob = Math.sin(t * 3.4 + e.seed) * 4;
      eLeanFx = Math.sin(t * 2.2 + e.seed) * 5;
      eSy = 1 + Math.sin(t * 5 + e.seed) * 0.03;
    } else if ((e.hitT || 0) > 0){
      /* hit recoil: lean back hard, squash, sink a beat — decays with hitT */
      var hkP = clamp(e.hitT / (e.hitDur || 0.23), 0, 1);
      eLeanFx = -17 * hkP; eSy = 1 - 0.13 * hkP; eSx = 1 + 0.1 * hkP;
      eDx = -6 * hkP; bob = -2 * hkP;
    } else if (winding){
      eLeanFx = -7 + Math.sin(t * 64 + e.seed) * 1.2; eSy = 0.95; eSx = 1.04; bob = 2; eDx = -3;
    } else if (e.state==='lunge' || e.state==='charge' || e.state==='sandeDash'){
      eLeanFx = 13; eSy = 0.93; eSx = 1.07; bob = 2; eDx = 8;
    } else if (e.state==='recover'){
      eLeanFx = 3; eSy = 1.02; bob = -1;
    } else {
      /* continuous stride motion only — the old discrete squash steps
         (sy jumping 0.93<->1.06 on frame boundaries) popped visibly */
      var wpE = e.walkPhase + e.seed;
      eLeanFx = 5 + Math.sin(wpE) * 1.7;
      bob = Math.sin(wpE * 2) * 2.9 - 0.8;
      eDx = Math.sin(wpE) * 1.9;
      eSy = 1 + Math.sin(wpE * 2) * 0.018;
      eSx = 1 - Math.sin(wpE * 2) * 0.014;
    }
    var eFx = { lean:eLeanFx, sx:eSx, sy:eSy };
    var scale = (ENEMY_SCALE[e.type] || 1.02) * (e.elite ? 1.32 : 1);
    var eH = (ENEMY_H[e.type] || 44) * (e.elite ? 1.28 : 1);
    var bodyH = useSheet ? eH : (eImg.height / HD_SS) * scale;
    var feetY = e.y + (e.type === 'drone' ? -18 : 6) + bob;
    var lean = leanDir * eDx;
    /* body stamps shift along the actual hit direction; feet ring and
       telegraphs stay put so the enemy's true position never lies */
    var hitK = (e.hitT || 0) > 0 ? clamp(e.hitT / (e.hitDur || 0.23), 0, 1) : 0;
    var recMag = (e.type === 'boss' ? 3
      : (e.elite || e.type === 'brute' ? 6 : 11)) * hitK;
    var bodyX = e.x + lean + Math.cos(e.hitAng || 0) * recMag;
    var bodyFeetY = feetY + Math.sin(e.hitAng || 0) * recMag * 0.62;
    pxShadow(c, e.x, e.y + 8, Math.max(e.r * 2.1, bodyH * 0.52));
    /* hostile read lives at the feet now (the sheets carry their own red
       rim): thick red marker ring, thin faction ring inside it; elites
       and the boss get gold / pulsing double rings instead */
    if (e.type === 'boss'){
      var bp = 1 + Math.sin(t * 5 + e.seed) * 0.07;
      pxEllipse(c, e.x, e.y + 7, (e.r + 16) * bp, (e.r + 16) * 0.34 * bp, '#ff1744', 7, 0.95, 9);
      pxEllipse(c, e.x, e.y + 7, (e.r + 6) * bp, (e.r + 6) * 0.34 * bp, '#ff7a1a', 5, 0.9, 11);
    } else if (e.type === 'maxtac'){
      /* taskforce marker: pulsing green double ring inside a red
         hostile ring — readable as "hunter" at a glance, distinct
         from gold elite and red boss */
      var mp = 1 + Math.sin(t * 7 + e.seed) * 0.07;
      pxEllipse(c, e.x, e.y + 7, (e.r + 14) * mp, (e.r + 14) * 0.34 * mp, '#39ff6a', 6, 0.95, 9);
      pxEllipse(c, e.x, e.y + 7, e.r + 5, (e.r + 5) * 0.34, '#e02040', 4, 0.9, 11);
    } else if (e.elite){
      var ep = 1 + Math.sin(t * 6 + e.seed) * 0.06;
      pxEllipse(c, e.x, e.y + 7, (e.r + 12) * ep, (e.r + 12) * 0.34 * ep, '#fcee0a', 6, 0.95, 10);
      pxEllipse(c, e.x, e.y + 7, e.r + 4, (e.r + 4) * 0.34, '#e02040', 4, 0.9, 12);
    } else if (crowd > 40) {
      /* crowded street: faction ring + red hostile core, coarser step */
      pxEllipse(c, e.x, e.y + 7, e.r + 10, (e.r + 10) * 0.34,
        FACTION_COL[e.type] || '#e02040', 5, 0.95, 18);
      pxEllipse(c, e.x, e.y + 7, e.r + 4, (e.r + 4) * 0.34, '#e02040', 3, 0.9, 18);
    } else {
      pxEllipse(c, e.x, e.y + 7, e.r + 11, (e.r + 11) * 0.34,
        FACTION_COL[e.type] || '#e02040', 6, 0.95, 12);
      pxEllipse(c, e.x, e.y + 7, e.r + 4, (e.r + 4) * 0.34, '#e02040', 3, 0.92, 14);
    }
    if ((e.puppetT || 0) > 0){
      /* your puppet: magenta ring overrides hostile red */
      pxEllipse(c, e.x, e.y + 7, e.r + 15, (e.r + 15) * 0.34, '#ff2e9e', 5, 0.95, 10);
    }
    if (hitK > 0){
      /* impact shock ring at the feet + ticks trailing the recoil;
         swarm: single ring only (every enemy is hit at once) */
      var impR = e.r + 12 + (1 - hitK) * 18;
      pxEllipse(c, e.x, e.y + 7, impR, impR * 0.34, '#ffffff', 4, 0.85 * hitK, 10);
      if (crowd < 46 || e.elite || e.type === 'boss')
        pxEllipse(c, e.x, e.y + 7, impR * 0.72, impR * 0.25, '#ff1744', 4, 0.8 * hitK, 12);
      for (var itk = (crowd >= 46 && !e.elite && e.type !== 'boss') ? 2 : -1; itk <= 1; itk++){
        var taI = (e.hitAng || 0) + itk * 0.5;
        pxRect(c, e.x + Math.cos(taI) * (e.r + 17) - 3,
          e.y - 12 + Math.sin(taI) * (e.r + 11) - 3, 7, 7,
          itk ? '#ff5a6e' : '#ffffff');
      }
    }
    /* attack telegraphs render in drawEnemyTelegraphs(), a dedicated
       red-gradient pass above player bullets/fx — never buried here */
    /* one body stamp, whichever art path this enemy uses; only the main
       stamp crossfades walk frames, aura/flash stamps stay single */
    var eDirX = p.x - e.x, eDirY = p.y - e.y;
    var eDirL = Math.sqrt(eDirX*eDirX + eDirY*eDirY) || 1;
    var eTilt = (eDirX / eDirL) * 0.10 + (eDirY / eDirL) * 0.05;
    /* glitch budget: full RGB+slice normally; a packed street or low
       perf tier drops ordinary enemies to slice-only bursts so the
       frame rate holds — elites/boss always keep the full effect.
       In neural slow-time the glitch freezes solid on the body. */
    var eGlitch = 0.55;
    if (e.elite || e.type === 'boss' || e.type === 'maxtac') eGlitch = 0.85;
    if ((crowd > 26 || perf.level === 0) && !e.elite && e.type !== 'boss')
      eGlitch = crowd >= 52 ? 0 : 0.22;
    /* slow-time freeze glitch: full RGB split only when the street is
       thin enough to afford 3 stamps per enemy */
    if (p.sande > 0 && (crowd <= 36 || e.elite || e.type === 'boss'))
      eGlitch = Math.max(eGlitch, 0.8);
    else if (p.sande > 0) eGlitch = Math.max(eGlitch, 0.3);
    if ((e.glitchT || 0) > 0) eGlitch = 1.5;
    function drawBody(bx, by, alpha, tint, hMul, main){
      if (useSheet)
        drawSheet(c, sheetKey, eFrame, bx, by, eH * (hMul || 1),
          { face:1, alpha:alpha, tint:tint, lean:leanDir * eLeanFx, sx:eSx, sy:eSy,
            rot:Math.sin(e.walkPhase + e.seed) * 0.05 + eTilt,
            glitch:(main && !tint) ? eGlitch : 0, gSeed:e.seed,
            frozen:p.sande > 0,
            gCols:p.sande > 0 ? ['#00e5ee', '#a8ecf7'] : null });
      else
        drawHD(c, eImg, bx, by, scale * (hMul || 1), face, alpha, tint, eFx);
    }
    /* wet-ground reflection in the faction neon — first thing shed when
       the street gets crowded */
    if (e.type !== 'drone' && perf.level === 2 && crowd <= 28){
      if (useSheet)
        drawSheet(c, sheetKey, eFrame, e.x + lean, e.y + 12, eH,
          { face:1, alpha:0.14, tint:ENEMY_TYPES[e.type].color,
            sx:eSx, sy:-0.42 * eSy });
      else
        drawHD(c, eImg, e.x + lean, e.y + 12, scale, face, 0.15,
          ENEMY_TYPES[e.type].color, { lean:eLeanFx * 0.4, sx:eSx, sy:-0.48 * eSy });
    }
    if (useSheet){
      /* elite / boss aura: breathing tinted silhouette behind the body */
      if (e.elite || e.type === 'boss' || e.type === 'maxtac'){
        var auraA = 0.26 + Math.sin(t * 6 + e.seed) * 0.1;
        var auraCol = e.type === 'boss' ? '#ff1744'
          : (e.type === 'maxtac' ? '#39ff6a' : '#fcee0a');
        drawBody(bodyX, bodyFeetY, auraA, auraCol, 1.07);
        pxEllipse(c, bodyX, bodyFeetY - bodyH * 0.52, bodyH * 0.42, bodyH * 0.56,
          auraCol, 3, 0.28, 16);
      }
      if ((e.glitchT || 0) > 0) {
        var go2 = Math.round(Math.sin(t * 70 + e.seed) * 5);
        drawBody(bodyX + go2, bodyFeetY, 0.45, '#00c8d8');
        drawBody(bodyX - go2, bodyFeetY - 2, 0.4, '#fcee0a');
      }
      /* faction outline: tinted silhouette stamps around the body so
         each gang's rim colour is unmistakable (puppet = magenta) */
      var outCol = (e.puppetT || 0) > 0 ? '#ff2e9e' : (FACTION_COL[e.type] || '#e02040');
      var outW = (e.elite || e.type === 'boss' || e.type === 'maxtac') ? 3 : 2;
      /* swarm: ordinary enemies drop outline stamps (3-5 image draws
         each was the late-game frame cost); faction feet-ring + red
         hostile ring keep gang/hostile readable. Elites/boss keep it. */
      var outOffs = (crowd >= 60 && !e.elite && e.type !== 'boss' &&
          e.type !== 'maxtac') ? []
        : (crowd > 38 && !e.elite && e.type !== 'boss'
        ? [[-outW,0],[outW,0]] : [[-outW,0],[outW,0],[0,-outW],[0,outW]]);
      for (var oi2 = 0; oi2 < outOffs.length; oi2++)
        drawBody(bodyX + outOffs[oi2][0], bodyFeetY + outOffs[oi2][1], 0.92, outCol);
      /* hurt flash: solid white, then a red silhouette fading out —
         distinct from the constant RGB glitch around it */
      if (e.flash > 0.09) drawBody(bodyX, bodyFeetY, 1, '#ffffff', 1, true);
      else {
        drawBody(bodyX, bodyFeetY, 1, null, 1, true);
        if (hitK > 0 && (crowd < 60 || e.elite || e.type === 'boss'))
          drawBody(bodyX, bodyFeetY, 0.62 * hitK, '#ff1744');
        else if (ENEMY_WASH[e.type] && crowd <= 28 && perf.level >= 1)
          drawBody(bodyX, bodyFeetY, 0.16, ENEMY_WASH[e.type]);
      }
    } else {
      /* drone / fallback: faction rim + red hostile outline stamps */
      c.save(); c.shadowColor = ENEMY_TYPES[e.type].color; c.shadowBlur = 10;
      drawHD(c, eImg, bodyX - face * 2, bodyFeetY - 2, scale, face, 0.95,
        ENEMY_TYPES[e.type].color, eFx);
      c.restore();
      var offs = crowd >= 60 && !e.elite ? []
        : (crowd > 38 ? [[-2,0],[2,0]] : [[-2,0],[2,0],[0,-2],[0,2]]);
      for (var i = 0; i < offs.length; i++)
        drawHD(c, eImg, bodyX + offs[i][0], bodyFeetY + offs[i][1], scale, face, 0.92, '#e02040', eFx);
      if ((e.glitchT || 0) > 0) {
        var go = Math.round(Math.sin(t * 70 + e.seed) * 5);
        drawHD(c, eImg, bodyX + go, bodyFeetY, scale, face, 0.45, '#00c8d8', eFx);
        drawHD(c, eImg, bodyX - go, bodyFeetY - 2, scale, face, 0.4, '#fcee0a', eFx);
      }
      if (e.flash > 0.09)
        drawHD(c, eImg, bodyX, bodyFeetY, scale, face, 1, '#ffffff', eFx);
      else {
        drawHD(c, eImg, bodyX, bodyFeetY, scale, face, 1, null, eFx);
        if (hitK > 0)
          drawHD(c, eImg, bodyX, bodyFeetY, scale, face, 0.62 * hitK, '#ff1744', eFx);
      }
      /* same glitch language on the programmatic sprite: seeded
         slice bars, frozen while slow-time holds it */
      var dBucket = p.sande > 0 ? 0 : Math.floor(performance.now() / 110);
      if (p.sande > 0 ||
          hash2(e.seed * 13.73 + 4.1, dBucket * 0.917) < 0.16) {
        var dr = hash2(e.seed * 7.31, dBucket);
        c.save(); c.globalAlpha = 0.55;
        c.fillStyle = dr > 0.5 ? '#ff2e9e' : '#00e5ee';
        c.fillRect(pxSnap(bodyX - bodyH * 0.34 + (dr - 0.5) * 8),
          pxSnap(bodyFeetY - bodyH * (0.25 + dr * 0.55)),
          Math.round(bodyH * 0.68), 3);
        c.restore();
      }
    }
    if ((e.markT || 0) > 0) {
      /* hack mark: green corner brackets + shrinking diamond */
      var mw = e.r + 12, mh = bodyH, mTop = feetY - mh, pulse = Math.sin(t * 26) > 0 ? 3 : 0;
      c.fillStyle = '#00c8d8';
      [[-1,-1],[1,-1],[-1,1],[1,1]].forEach(function(cn){
        var bx2 = e.x + cn[0] * (mw + pulse), by2 = cn[1] < 0 ? mTop - 4 : feetY + 2;
        c.fillRect(pxSnap(bx2) - (cn[0] > 0 ? 12 : 0), pxSnap(by2), 12, 4);
        c.fillRect(pxSnap(bx2) - (cn[0] > 0 ? 4 : 0), pxSnap(by2) - (cn[1] > 0 ? 8 : 0), 4, 12);
      });
      pxRect(c, e.x - 4, mTop - 18, 8, 8, '#00c8d8');
      pxRect(c, e.x - 2, mTop - 16, 4, 4, '#ffffff');
    }
    if ((e.virusT || 0) > 0){
      /* virus host: green code diamond bobbing over the head */
      var vBob = Math.sin(t * 9 + e.seed) * 3;
      pxRect(c, e.x - 6, bodyFeetY - bodyH - 24 + vBob, 12, 12, '#0a3d16');
      pxRect(c, e.x - 4, bodyFeetY - bodyH - 22 + vBob, 8, 8, '#39ff6a');
      pxRect(c, e.x - 1.5, bodyFeetY - bodyH - 19.5 + vBob, 3, 3, '#ffffff');
    }
    if ((e.puppetT || 0) > 0){
      var pBob = Math.sin(t * 7 + e.seed) * 3;
      pxRect(c, e.x - 6, bodyFeetY - bodyH - 26 + pBob, 12, 12, '#3a0a24');
      pxRect(c, e.x - 4, bodyFeetY - bodyH - 24 + pBob, 8, 8, '#ff2e9e');
      pxRect(c, e.x - 1.5, bodyFeetY - bodyH - 21.5 + pBob, 3, 3, '#ffffff');
      /* puppet strings rising off the body */
      c.save(); c.globalAlpha = 0.55; c.strokeStyle = '#ff2e9e'; c.lineWidth = 1.6;
      c.beginPath();
      c.moveTo(e.x - 10, bodyFeetY - bodyH + 8); c.lineTo(e.x - 22, bodyFeetY - bodyH - 44);
      c.moveTo(e.x + 10, bodyFeetY - bodyH + 8); c.lineTo(e.x + 22, bodyFeetY - bodyH - 44);
      c.moveTo(e.x, bodyFeetY - bodyH + 2); c.lineTo(e.x, bodyFeetY - bodyH - 50);
      c.stroke(); c.restore();
    }
    if (skillLv('executioner') >= 3 && (e.elite || e.type === 'boss' || e.type === 'maxtac')){
      /* executioner eye over high-value targets */
      var exY = bodyFeetY - bodyH - 34 + Math.sin(t * 6 + e.seed) * 2;
      pxRect(c, e.x - 9, exY, 18, 9, '#05070a');
      pxRect(c, e.x - 7, exY + 2, 14, 5, '#ff1744');
      pxRect(c, e.x - 2, exY + 2, 4, 5, '#ffffff');
    }
    /* faction gear lives in the HD sprite; only live fx stay here */
    var gyE = bodyFeetY, gxE = bodyX;
    if (e.type==='hacker'){
      for (var hc=0;hc<3;hc++)
        pxRect(c,gxE-16+hc*14,gyE-32-((t*34+hc*13+e.seed)%16),4,6,hc%2?'#fcee0a':'#00c8d8');
    } else if (e.type==='boss'){
      if (e.phase>=3 && Math.sin(t*24+e.seed)>0.25){
        drawBody(gxE+7,gyE,0.32,'#00c8d8');
        drawBody(gxE-7,gyE-3,0.28,'#fcee0a');
      }
      if (e.state==='sandeDash' || e.state==='sandeWind'){
        var gDir=e.dashT>0?-e.lockDx:0;
        drawBody(gxE+gDir*34,gyE,0.5,'#00c8d8');
        drawBody(gxE+gDir*62,gyE-3,0.34,'#ff1744');
        drawBody(gxE+gDir*92,gyE,0.2,'#00c8d8');
        pxRect(c,gxE-7,gyE-72,14,7,'#00c8d8');
        pxRect(c,gxE-3,gyE-76,5,14,'#ffffff');
      }
    }
    if (p.sande > 0) {
      /* frozen hostile: cyan ring + static glitch pixels that do not move */
      pxEllipse(c, e.x, e.y + 7, e.r + 14, (e.r + 14) * 0.34, '#00c8d8', 3, 0.8, 16);
      for (var fz = 0; fz < (crowd >= 46 ? 2 : 4); fz++)
        pxRect(c, e.x + (hash2(e.seed, fz) - 0.5) * (e.r * 2.4) - 2,
          feetY - hash2(fz, e.seed) * bodyH - 2, 5, 3,
          fz % 2 ? '#a8ecf7' : '#00c8d8');
    }
    if (e.elite) {
      var topY = bodyFeetY - bodyH;
      pxEllipse(c, bodyX, topY - 6, 15, 5, '#d8c832', 3, 0.95, 24);
    }
    /* red HP bar on every damaged enemy — friend/foe at a glance.
       On hit the bar pops bigger with a white frame, and the pale
       ghost segment shows the chunk just taken before draining. */
    if (e.hp < e.maxHp && e.type !== 'boss') {
      var w = Math.max(32, e.r * 2) + Math.round(8 * hitK);
      var bh = 5 + Math.round(4 * hitK);
      var bx = pxSnap(bodyX - w / 2);
      var by = pxSnap(bodyFeetY - bodyH - 11 - 4 * hitK);
      var hpFrac = clamp(e.hp / e.maxHp, 0, 1);
      var ghostFrac = clamp(Math.max(e.hpGhostFrac || 0, hpFrac), 0, 1);
      c.fillStyle = hitK > 0.45 ? '#ffffff' : '#05070a';
      c.fillRect(bx - 2, by - 2, w + 4, bh + 4);
      c.fillStyle = '#3a0d16'; c.fillRect(bx, by, w, bh);
      if (ghostFrac > hpFrac){
        c.fillStyle = '#ffd9de';
        c.fillRect(bx + Math.round(w * hpFrac), by,
          Math.max(2, Math.round(w * (ghostFrac - hpFrac))), bh);
      }
      c.fillStyle = e.type === 'maxtac' ? '#39ff6a' : (e.elite ? '#d8c832' : '#e02040');
      c.fillRect(bx, by, Math.round(w * hpFrac), bh);
      if (hitK > 0){
        c.fillStyle = '#ffffff';
        c.fillRect(bx, by, Math.round(w * hpFrac), 2);
      }
    }
  }

  /* ================= art: themed Night City backgrounds =================
     One muted street per stage, never fighting gameplay readability:
       sanchong  台灣夜市街景 — 騎樓、鐵皮屋簷、機車、電線桿、檳榔攤、濕柏油倒影
       corp      企業園區 — 玻璃帷幕高樓、全息廣告、巡邏無人機、警戒線
       blackwall 黑牆邊界 — 數據廢墟、紅色防火牆光幕、故障剪影、漂浮數據碎片
       endless   黑牆之外 — 純黑紅數據荒原、故障廢墟、紅色光幕與碎片
     Buildings and neon signs are pre-rendered to cached canvases (drawImage
     per frame), desaturated and low-contrast; neon is only an accent.
     The menu ambient backdrop follows the selected stage, so switching
     stage cards previews that stage's street behind the panel. */
  var BG_THEMES = {
    sanchong: {
      base:'#120a33', tileA:'#1d1250', tileB:'#150c3d', walk:'#261863',
      walkEdge:'rgba(255,214,150,.06)', curb:'#3a2f16', line:'rgba(220,200,160,.13)',
      puddle:['#ff2e9e','#00e5ee','#8a5cff','#ff7ac8'],
      build:['#1b0f4a','#24104d','#0d1b4d'],
      win:['rgba(255,122,200,.72)','rgba(0,229,238,.62)','rgba(255,233,168,.58)','rgba(138,92,255,.66)'],
      signs:[['檳榔','#00e5ee'],['機車行','#ff7ac8'],['夜市','#ff5a7a'],['拉麵','#ff2e9e'],
        ['義體維修','#39c2d7'],['黑市','#ff4060'],['P幣交易所','#fcee0a'],['修車','#7fd8e8'],
        ['茶','#8a5cff'],['旅社','#ff7ab8'],['24H','#a8ecf7'],['五金','#00e5ee']],
      buildH:[240,300,210,340]
    },
    corp: {
      base:'#120a33', tileA:'#1d1250', tileB:'#150c3d', walk:'#261863',
      walkEdge:'rgba(160,220,255,.07)', curb:'#1d3a44', line:'rgba(170,220,240,.14)',
      puddle:['#00e5ee','#ff2e9e','#8a5cff'],
      build:['#1b0f4a','#24104d','#0d1b4d'],
      win:['rgba(0,229,238,.68)','rgba(255,122,200,.55)','rgba(155,234,255,.62)','rgba(138,92,255,.6)'],
      signs:[['義體中心','#39c2d7'],['P幣交易所','#fcee0a'],['神經連結','#7fd8ff'],
        ['企業安保','#ff5a6e'],['未來義體','#a8ecf7'],['緩時體驗','#ff7ac8'],
        ['淨水','#8a5cff'],['24H','#ff7ac8']],
      buildH:[380,460,340,520]
    },
    blackwall: {
      base:'#120a33', tileA:'#1d1250', tileB:'#150c3d', walk:'#261863',
      walkEdge:'rgba(255,90,110,.06)', curb:'#3d1220', line:'rgba(255,120,140,.11)',
      puddle:['#ff1744','#ff2e88','#8a6bff'],
      build:['#1b0f4a','#24104d','#0d1b4d'],
      win:['rgba(255,46,158,.62)','rgba(138,92,255,.62)','rgba(0,229,238,.5)'],
      signs:[['黑牆','#ff1744'],['訊號遺失','#ff5a7a'],['禁止穿越','#ff4060'],
        ['數據回收','#b88aff'],['404','#ff8aa0'],['防火牆','#ff6a3c'],['深網','#8a6bff']],
      buildH:[300,380,260,430]
    },
    endless: { /* 黑牆之外: pure black-red data wasteland */
      base:'#0a0406', tileA:'#1c0a10', tileB:'#12060a', walk:'#241016',
      walkEdge:'rgba(255,40,70,.09)', curb:'#3d0a12', line:'rgba(255,60,90,.13)',
      puddle:['#ff1744','#ff003c','#8a0f24','#ff5a3c'],
      build:['#180a10','#200c14','#10060c'],
      win:['rgba(255,23,68,.66)','rgba(255,90,60,.5)','rgba(160,16,40,.62)','rgba(255,120,140,.42)'],
      signs:[['黑牆之外','#ff1744'],['訊號遺失','#ff4060'],['禁止回頭','#ff003c'],
        ['404','#ff8aa0'],['深網','#c2183a'],['無訊號','#ff5a7a'],['警告','#ff2e4d']],
      buildH:[340,430,290,480]
    }
  };
  function bgThemeId() {
    var id = (G && G.stage) ? G.stage.id : selectedStage;
    return BG_THEMES[id] ? id : 'endless';
  }
  function bgRand(seed, i) { return hash2(seed * 1.37 + i * 17.13, i * 3.71 - seed * 0.91); }

  /* ---- neon sign: dark backing panel + tube border + multi-layer glow,
         white-hot core. Pre-rendered once per text/colour/orientation;
         flicker is just alpha at draw time, so it costs nothing. ---- */
  var neonSignCache = {};
  if (document.fonts && document.fonts.ready)
    document.fonts.ready.then(function () { neonSignCache = {}; });
  function neonSignCanvas(text, color, vertical) {
    var key = text + '|' + color + '|' + (vertical ? 'v' : 'h');
    if (neonSignCache[key]) return neonSignCache[key];
    var font = '700 17px "DotGothic16","Noto Sans TC",sans-serif';
    ctx.save(); ctx.font = font;
    var tw = ctx.measureText(text).width; ctx.restore();
    var pw = vertical ? 38 : Math.ceil(tw) + 30;
    var ph = vertical ? text.length * 23 + 22 : 38;
    var pad = 20;
    var cv = document.createElement('canvas');
    cv.width = pw + pad * 2; cv.height = ph + pad * 2;
    var c = cv.getContext('2d');
    /* backing panel the sign is mounted on — blends into the facade */
    c.fillStyle = 'rgba(6,9,13,.9)';
    c.fillRect(pad, pad, pw, ph);
    c.fillStyle = 'rgba(255,255,255,.05)';
    c.fillRect(pad, pad, pw, 3);
    /* neon tube border: wide soft glow, then a bright tube line */
    c.save();
    c.strokeStyle = color; c.shadowColor = color;
    c.shadowBlur = 14; c.globalAlpha = 0.55; c.lineWidth = 3;
    c.strokeRect(pad + 3, pad + 3, pw - 6, ph - 6);
    c.shadowBlur = 7; c.globalAlpha = 0.95; c.lineWidth = 2;
    c.strokeRect(pad + 3, pad + 3, pw - 6, ph - 6);
    c.restore();
    /* glyphs: coloured halo passes under a near-white core */
    c.save();
    c.font = font; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.shadowColor = color;
    var cx = pad + pw / 2, cy = pad + ph / 2 + 1, i;
    function glyphs(fill, blur, alpha) {
      c.fillStyle = fill; c.shadowBlur = blur; c.globalAlpha = alpha;
      if (vertical) {
        for (i = 0; i < text.length; i++)
          c.fillText(text.charAt(i), cx, pad + 20 + i * 23);
      } else c.fillText(text, cx, cy);
    }
    glyphs(color, 18, 0.8);
    glyphs(color, 9, 0.95);
    glyphs('#ffffff', 5, 0.88);
    c.restore();
    var out = { cv: cv, w: pw, h: ph, pad: pad };
    neonSignCache[key] = out;
    return out;
  }
  function drawNeonSign(text, color, x, y, seed, t, vertical, scale) {
    var s = neonSignCanvas(text, color, vertical);
    var alpha = 0.96;
    /* a minority of signs sputter occasionally — deterministic per sign,
       off at smooth quality and for reduced motion */
    if (!REDUCED && perf.level >= 1 && bgRand(seed, 77) > 0.68) {
      var cyc = (t * 0.11 + bgRand(seed, 99)) % 1;
      if (cyc > 0.962) alpha = Math.sin(t * 64 + seed * 7) > 0 ? 0.32 : 0.85;
    }
    var k = scale || 1;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.drawImage(s.cv, Math.round(x - (s.w / 2 + s.pad) * k),
      Math.round(y - (s.h / 2 + s.pad) * k),
      Math.round(s.cv.width * k), Math.round(s.cv.height * k));
    ctx.restore();
    return s.h * k;
  }
  function themeSign(th, seed) {
    return th.signs[Math.floor(bgRand(seed, 12) * th.signs.length) % th.signs.length];
  }

  /* ---- building silhouettes: cached per theme/variant, desaturated ---- */
  var bgBuildCache = {};
  function buildingCanvas(themeId, variant) {
    var key = themeId + '_' + variant;
    if (bgBuildCache[key]) return bgBuildCache[key];
    var th = BG_THEMES[themeId];
    var w = [220, 260, 200, 300][variant], bh = th.buildH[variant], pad = 26;
    var cv = document.createElement('canvas');
    cv.width = w + pad * 2; cv.height = bh + pad + 6;
    var c = cv.getContext('2d');
    var x = pad, yTop = pad, yBase = pad + bh, seed = variant * 131 + themeId.length * 17;
    var body = th.build[variant % th.build.length];
    var i, wx, wy;
    if (themeId === 'blackwall' || themeId === 'endless') {
      /* glitch ruin: horizontal slices shifted sideways, chunks missing */
      for (var sy = yTop; sy < yBase; sy += 28) {
        var off = (bgRand(seed, sy) - 0.5) * (bgRand(seed, sy + 1) > 0.68 ? 30 : 7);
        c.fillStyle = body;
        c.fillRect(x + off, sy, w, Math.min(28, yBase - sy));
      }
      c.globalCompositeOperation = 'destination-out';
      for (i = 0; i < 5; i++)
        c.fillRect(x + bgRand(seed, 40 + i) * w * 0.8, yTop + bgRand(seed, 50 + i) * bh * 0.75,
          26 + bgRand(seed, 60 + i) * 54, 18 + bgRand(seed, 70 + i) * 40);
      c.globalCompositeOperation = 'source-over';
      /* red fault cracks */
      c.strokeStyle = themeId === 'endless' ? 'rgba(255,23,68,.55)' : 'rgba(255,23,68,.34)';
      c.lineWidth = themeId === 'endless' ? 3 : 2;
      for (i = 0; i < 3; i++) {
        var cx0 = x + 24 + bgRand(seed, 80 + i) * (w - 48), cy0 = yTop + 16;
        c.beginPath(); c.moveTo(cx0, cy0);
        for (var sg = 0; sg < 5; sg++) {
          cx0 += (bgRand(seed, 90 + i * 7 + sg) - 0.5) * 44;
          cy0 += bh / 6;
          c.lineTo(cx0, cy0);
        }
        c.stroke();
      }
      /* stray glitch bars bleeding past the silhouette */
      for (i = 0; i < 4; i++) {
        c.fillStyle = themeId === 'endless'
          ? (i % 2 ? 'rgba(255,0,60,.22)' : 'rgba(60,4,14,.3)')
          : (i % 2 ? 'rgba(255,0,60,.16)' : 'rgba(120,90,255,.14)');
        c.fillRect(x - 14 + bgRand(seed, 120 + i) * 20,
          yTop + bgRand(seed, 130 + i) * bh * 0.85, w + 28, 5);
      }
    } else {
      c.fillStyle = body; c.fillRect(x, yTop, w, bh);
      c.fillStyle = 'rgba(0,0,0,.28)'; c.fillRect(x + w * 0.82, yTop, w * 0.18, bh);
      c.fillStyle = 'rgba(255,255,255,.07)'; c.fillRect(x, yTop, w, 3);
      c.fillStyle = 'rgba(255,46,158,.55)'; c.fillRect(x, yTop, 3, bh);
      c.fillStyle = 'rgba(0,229,238,.45)'; c.fillRect(x + w - 3, yTop, 3, bh);
      c.fillStyle = 'rgba(138,92,255,.35)'; c.fillRect(x, yTop + bh * 0.42, w, 3);
    }
    /* wall texture: damp stains, streaks, patched plaster (soft, muted) */
    for (i = 0; i < 16; i++) {
      c.globalAlpha = 0.025 + bgRand(seed, 200 + i) * 0.035;
      c.fillStyle = i % 3 === 0 ? '#9a94c4' : (i % 3 === 1 ? '#6a7484' : '#4a4238');
      c.beginPath();
      c.ellipse(x + bgRand(seed, 210 + i) * w, yTop + bgRand(seed, 220 + i) * bh,
        18 + bgRand(seed, 230 + i) * 52, 12 + bgRand(seed, 240 + i) * 34,
        bgRand(seed, 250 + i) * 3, 0, Math.PI * 2);
      c.fill();
    }
    c.globalAlpha = 0.06; c.fillStyle = '#0a0c10';
    for (i = 0; i < 7; i++)
      c.fillRect(x + bgRand(seed, 260 + i) * w, yTop, 3 + bgRand(seed, 270 + i) * 5,
        bh * (0.3 + bgRand(seed, 280 + i) * 0.6));
    c.globalAlpha = 1;
    /* windows: sparse lit panes, the rest barely-there dark glass */
    var cols = Math.floor(w / 22), rows = Math.floor(bh / 26);
    var litP = themeId === 'corp' ? 0.62 : 0.52;
    for (var r = 0; r < rows; r++) for (var col = 0; col < cols; col++) {
      wx = x + 10 + col * 22; wy = yTop + 12 + r * 26;
      var hsh = bgRand(seed, r * 31 + col * 7);
      if (hsh < litP) {
        c.fillStyle = th.win[Math.floor(bgRand(seed, r + col * 13) * th.win.length) % th.win.length];
        c.fillRect(wx, wy, themeId === 'corp' ? 13 : 8, themeId === 'corp' ? 9 : 11);
      } else if (themeId === 'corp') {
        c.fillStyle = 'rgba(140,200,230,.05)';
        c.fillRect(wx, wy, 13, 9);
      }
    }
    if (themeId === 'corp') {
      /* glass curtain mullions + a diagonal sheen */
      c.fillStyle = 'rgba(120,200,235,.1)';
      for (i = 0; i <= cols; i++) c.fillRect(x + 8 + i * 34, yTop, 2, bh);
      c.fillStyle = 'rgba(120,200,235,.06)';
      for (i = 0; i <= rows; i++) c.fillRect(x, yTop + 8 + i * 38, w, 2);
      c.fillStyle = 'rgba(170,225,255,.05)';
      c.beginPath();
      c.moveTo(x + w * 0.15, yBase); c.lineTo(x + w * 0.55, yTop);
      c.lineTo(x + w * 0.8, yTop); c.lineTo(x + w * 0.4, yBase);
      c.closePath(); c.fill();
      /* antenna + beacon, lobby glow at the base */
      c.fillStyle = '#1a2836'; c.fillRect(x + w / 2 - 2, yTop - 22, 4, 22);
      c.fillStyle = 'rgba(255,60,80,.85)'; c.fillRect(x + w / 2 - 3, yTop - 26, 6, 6);
      c.fillStyle = 'rgba(140,220,255,.13)'; c.fillRect(x + 10, yBase - 34, w - 20, 30);
      c.fillStyle = 'rgba(200,240,255,.2)'; c.fillRect(x + 10, yBase - 34, w - 20, 3);
    } else if (themeId === 'sanchong') {
      /* rooftop: 鐵皮加蓋 with corrugated stripes, water tower, AC boxes */
      var rw = w * (0.42 + bgRand(seed, 3) * 0.2), rx = x + 14 + bgRand(seed, 4) * (w - rw - 28);
      c.fillStyle = '#211a12';
      c.fillRect(rx, yTop - 20, rw, 20);
      c.fillStyle = 'rgba(255,255,255,.06)';
      for (i = 0; i < rw; i += 9) c.fillRect(rx + i, yTop - 20, 3, 20);
      c.fillStyle = '#241d14';
      c.fillRect(x + w - 46, yTop - 24, 30, 24);
      c.fillStyle = 'rgba(255,255,255,.08)'; c.fillRect(x + w - 46, yTop - 24, 30, 4);
      for (i = 0; i < 4; i++) {
        c.fillStyle = 'rgba(200,205,210,.13)';
        c.fillRect(x + 12 + bgRand(seed, 20 + i) * (w - 44),
          yTop + 40 + bgRand(seed, 30 + i) * bh * 0.55, 18, 13);
      }
      /* 騎樓 arcade at street level: dark recess, columns, striped awning */
      var ah = 62;
      c.fillStyle = 'rgba(0,0,0,.5)'; c.fillRect(x + 6, yBase - ah, w - 12, ah);
      c.fillStyle = '#2c2418';
      for (i = 0; i <= Math.floor(w / 46); i++)
        c.fillRect(x + 8 + i * 46, yBase - ah, 9, ah);
      c.fillStyle = 'rgba(150,90,50,.4)';
      c.fillRect(x + 2, yBase - ah - 14, w - 4, 14);
      c.fillStyle = 'rgba(0,0,0,.3)';
      for (i = 0; i < w; i += 14) c.fillRect(x + 2 + i, yBase - ah - 14, 6, 14);
      /* warm spill from the arcade mouth */
      c.fillStyle = 'rgba(255,190,110,.11)';
      c.fillRect(x + 6, yBase - ah + 8, w - 12, ah - 8);
    }
    var out = { cv: cv, w: cv.width, h: cv.height, bh: bh, bw: w };
    bgBuildCache[key] = out;
    return out;
  }

  /* wet-asphalt puddle with neon reflection streaks */
  function drawPuddlePx(c, x, y, w, color, seed) {
    /* swarm / smooth: flat dark puddle, no per-tile radial gradient */
    if (perf.level === 0 || (G && G.enemies.length >= 46)){
      c.globalAlpha = 0.85; c.fillStyle = '#0a0c10';
      c.fillRect(pxSnap(x - w / 2), pxSnap(y), pxSnap(w), 8);
      c.globalAlpha = 0.35; c.fillStyle = color;
      c.fillRect(pxSnap(x - w * 0.3), pxSnap(y) + 2, 3, 10);
      c.fillRect(pxSnap(x + w * 0.18), pxSnap(y) + 2, 3, 8);
      c.globalAlpha = 1;
      return;
    }
    c.save();
    /* soft neon pool bleeding into the wet asphalt */
    var pool = c.createRadialGradient(x, y + 6, 2, x, y + 6, w * 0.85);
    pool.addColorStop(0, color); pool.addColorStop(1, 'rgba(0,0,0,0)');
    c.globalAlpha = 0.20; c.fillStyle = pool;
    c.fillRect(x - w * 0.85, y - w * 0.3, w * 1.7, w * 0.72);
    c.globalAlpha = 0.9; c.fillStyle = '#0a0c10';
    c.fillRect(pxSnap(x - w / 2), pxSnap(y), pxSnap(w), 8);
    c.fillRect(pxSnap(x - w / 2) + 8, pxSnap(y) + 8, pxSnap(w) - 16, 6);
    var streaks = perf.level >= 1 ? 7 : 3;
    for (var i = 0; i < streaks; i++) {
      var sx = x - w * 0.38 + i * w * 0.13 + (hash2(seed, i) - 0.5) * 6;
      c.globalAlpha = 0.30 + hash2(i, seed) * 0.30; c.fillStyle = color;
      c.fillRect(pxSnap(sx), pxSnap(y) + 2, 3, 10 + hash2(i, seed) * 16);
    }
    c.globalAlpha = 0.5; c.fillStyle = '#ffffff';
    c.fillRect(pxSnap(x - w * 0.2), pxSnap(y) + 2, 2, 8);
    c.restore();
  }

  /* corp holo advertisement panel */
  function drawHoloAd(x, y, sign, seed, t) {
    var w = 158, h = 96;
    var flick = (!REDUCED && perf.level >= 1 && Math.sin(t * 23 + seed) > 0.97) ? 0.55 : 1;
    ctx.save();
    ctx.globalAlpha = 0.9 * flick;
    ctx.fillStyle = 'rgba(8,28,38,.42)';
    ctx.fillRect(x - w / 2, y - h / 2, w, h);
    ctx.strokeStyle = sign[1]; ctx.globalAlpha = 0.5 * flick; ctx.lineWidth = 2;
    ctx.strokeRect(x - w / 2, y - h / 2, w, h);
    ctx.globalAlpha = 0.1 * flick; ctx.fillStyle = '#bfeaff';
    for (var i = 0; i < h; i += 6) ctx.fillRect(x - w / 2, y - h / 2 + i, w, 2);
    /* fake data bars under the headline */
    ctx.globalAlpha = 0.4 * flick; ctx.fillStyle = sign[1];
    for (i = 0; i < 3; i++)
      ctx.fillRect(x - w / 2 + 14, y + 22 + i * 9, 40 + bgRand(seed, i) * 80, 4);
    ctx.restore();
    drawNeonSign(sign[0], sign[1], x, y - 14, seed, t, false, 0.92);
  }

  /* corp patrol drone with a faint searchlight */
  function drawPatrolDrone(x, y, seed, t) {
    var dx = x + Math.sin(t * 0.32 + seed) * 76;
    var dy = y + Math.cos(t * 0.24 + seed * 2) * 24 + Math.sin(t * 2.1 + seed) * 3;
    ctx.save();
    if (perf.level >= 1) {
      ctx.globalAlpha = 0.05; ctx.fillStyle = '#cfeeff';
      ctx.beginPath();
      ctx.moveTo(dx, dy + 6); ctx.lineTo(dx - 44, dy + 118); ctx.lineTo(dx + 44, dy + 118);
      ctx.closePath(); ctx.fill();
      ctx.globalAlpha = 0.1;
      ctx.fillRect(dx - 30, dy + 114, 60, 5);
    }
    ctx.globalAlpha = 0.92;
    ctx.fillStyle = '#141c26'; ctx.fillRect(dx - 17, dy - 6, 34, 12);
    ctx.fillStyle = '#232f3e'; ctx.fillRect(dx - 17, dy - 6, 34, 4);
    ctx.fillStyle = 'rgba(200,220,235,.5)';
    ctx.fillRect(dx - 26, dy - 9, 14, 3); ctx.fillRect(dx + 12, dy - 9, 14, 3);
    ctx.fillStyle = Math.sin(t * 4.4 + seed * 3) > 0 ? '#ff4060' : '#39c2d7';
    ctx.fillRect(dx - 3, dy + 2, 6, 5);
    ctx.restore();
  }

  /* blackwall firewall light curtain */
  function drawFirewall(x, y, seed, t) {
    var w = 176, h = 216, top = y - h;
    ctx.save();
    var grad = ctx.createLinearGradient(0, top, 0, y);
    grad.addColorStop(0, 'rgba(255,23,68,.15)');
    grad.addColorStop(1, 'rgba(255,23,68,.03)');
    ctx.fillStyle = grad; ctx.fillRect(x - w / 2, top, w, h);
    ctx.fillStyle = 'rgba(255,80,110,.12)';
    for (var i = 0; i <= w; i += 22) ctx.fillRect(x - w / 2 + i, top, 2, h);
    for (i = 0; i <= h; i += 27) ctx.fillRect(x - w / 2, top + i, w, 2);
    if (perf.level >= 1 && !REDUCED) {
      var scan = top + ((t * 46 + seed * 37) % h);
      ctx.fillStyle = 'rgba(255,120,150,.28)';
      ctx.fillRect(x - w / 2, scan, w, 3);
    }
    ctx.fillStyle = 'rgba(255,23,68,.4)';
    ctx.fillRect(x - w / 2 - 3, top, 4, h); ctx.fillRect(x + w / 2 - 1, top, 4, h);
    ctx.fillRect(x - w / 2 - 3, top, w + 6, 4);
    ctx.restore();
  }

  /* blackwall floating data shards */
  function drawDataShards(x, y, seed, t) {
    var n = perf.level >= 1 ? 7 : 4;
    ctx.save();
    for (var i = 0; i < n; i++) {
      var sx = x + (bgRand(seed, i) - 0.5) * 190;
      var sy = y - 30 - bgRand(seed, i + 20) * 150 +
        (REDUCED ? 0 : Math.sin(t * 1.2 + i * 1.7 + seed) * 7);
      var s = 5 + bgRand(seed, i + 40) * 9;
      ctx.globalAlpha = 0.22 + bgRand(seed, i + 60) * 0.3;
      ctx.fillStyle = bgThemeId() === 'endless'
        ? (i % 3 === 0 ? '#0a0a0c' : (i % 3 === 1 ? '#ff1744' : '#8a0f24'))
        : (i % 3 === 0 ? '#8a6bff' : '#ff4060');
      ctx.fillRect(pxSnap(sx), pxSnap(sy), s, s * 0.7);
      if (i % 2 === 0) ctx.fillRect(pxSnap(sx) + s + 3, pxSnap(sy) + 2, 4, 4);
    }
    ctx.restore();
  }

  /* corp warning barrier */
  function drawBarrier(x, y, seed, t) {
    ctx.save();
    pxShadow(ctx, x, y + 2, 104);
    ctx.fillStyle = '#1a222c';
    ctx.fillRect(x - 52, y - 26, 12, 26); ctx.fillRect(x + 40, y - 26, 12, 26);
    for (var i = 0; i < 8; i++) {
      ctx.fillStyle = i % 2 ? '#141414' : 'rgba(216,200,50,.75)';
      ctx.fillRect(x - 46 + i * 12, y - 24, 12, 9);
    }
    ctx.fillStyle = Math.sin(t * 3.6 + seed * 5) > 0 ? '#ff4060' : '#5a1420';
    ctx.fillRect(x - 49, y - 32, 6, 6); ctx.fillRect(x + 43, y - 32, 6, 6);
    ctx.restore();
  }

  function drawBackground(camX, camY, t) {
    var themeId = bgThemeId(), th = BG_THEMES[themeId];
    var crowdBg = G ? G.enemies.length : 0;
    var bgDetail = perf.level >= 1 && crowdBg < 60;
    ctx.fillStyle = th.base; ctx.fillRect(0, 0, W, H);
    /* ---- ground ---- */
    var tile = 128;
    var x0 = Math.floor(camX / tile), x1 = Math.floor((camX + W) / tile);
    var y0 = Math.floor(camY / tile), y1 = Math.floor((camY + H) / tile);
    for (var ty = y0; ty <= y1; ty++) {
      for (var tx = x0; tx <= x1; tx++) {
        var sx = tx * tile - camX, sy = ty * tile - camY;
        var h = hash2(tx, ty);
        var onX = ((tx % 5) + 5) % 5, onY = ((ty % 5) + 5) % 5;
        var sidewalk = onX === 0 || onY === 0;
        ctx.fillStyle = sidewalk ? th.walk : (h > 0.5 ? th.tileA : th.tileB);
        ctx.fillRect(sx, sy, tile, tile);
        if (sidewalk) {
          ctx.fillStyle = th.walkEdge;
          ctx.fillRect(sx, sy, tile, 3); ctx.fillRect(sx, sy, 3, tile);
          if (themeId === 'sanchong' && bgDetail) {
            /* 騎樓 floor tiles */
            ctx.fillStyle = 'rgba(255,220,170,.045)';
            for (var gi = 32; gi < tile; gi += 32) {
              ctx.fillRect(sx + gi, sy, 2, tile); ctx.fillRect(sx, sy + gi, tile, 2);
            }
          }
          if (onX === 0) { ctx.fillStyle = th.curb; ctx.fillRect(sx + tile - 5, sy, 5, tile); }
          if (onY === 0) { ctx.fillStyle = th.curb; ctx.fillRect(sx, sy + tile - 5, tile, 5); }
          if (themeId === 'corp' && onY === 0 && ((tx % 3) + 3) % 3 === 0) {
            /* 警戒線 hatch, only every third tile so it stays an accent */
            for (var hi = 0; hi < 8; hi++) {
              ctx.fillStyle = hi % 2 ? 'rgba(10,10,10,.65)' : 'rgba(216,200,50,.4)';
              ctx.fillRect(sx + hi * 16, sy + tile - 13, 16, 6);
            }
          }
        } else {
          ctx.fillStyle = th.line;
          if (onX === 2 && onY !== 0) ctx.fillRect(sx + tile / 2 - 3, sy + 16, 6, 40);
          if (onY === 2 && onX !== 0) ctx.fillRect(sx + 16, sy + tile / 2 - 3, 40, 6);
          var puddleP = themeId === 'sanchong' ? 0.34 : themeId === 'corp' ? 0.14 : 0.2;
          if (h > 0.45 && h < 0.45 + puddleP)
            drawPuddlePx(ctx, sx + 36 + h * 56, sy + 42 + hash2(ty, tx * 2) * 48,
              44 + h * 40, th.puddle[Math.floor(hash2(tx * 3, ty * 7) * th.puddle.length) % th.puddle.length],
              tx * 13 + ty * 7);
          if ((themeId === 'blackwall' || themeId === 'endless') && bgDetail && h > 0.72 && h < 0.9) {
            /* circuit trace bleeding through cracked ground */
            ctx.strokeStyle = 'rgba(255,60,90,.17)'; ctx.lineWidth = 2;
            var px0 = sx + 18 + h * 40, py0 = sy + 24;
            ctx.beginPath(); ctx.moveTo(px0, py0);
            ctx.lineTo(px0 + 44, py0); ctx.lineTo(px0 + 44, py0 + 38);
            ctx.lineTo(px0 + 78, py0 + 38); ctx.stroke();
            ctx.fillStyle = 'rgba(255,90,120,.3)';
            ctx.fillRect(px0 - 3, py0 - 3, 6, 6);
            ctx.fillRect(px0 + 75, py0 + 35, 6, 6);
          }
          if (themeId === 'corp' && bgDetail) {
            ctx.fillStyle = 'rgba(120,200,235,.045)';
            ctx.fillRect(sx, sy, tile, 2); ctx.fillRect(sx, sy, 2, tile);
          }
          if (h > 0.92) {
            ctx.fillStyle = 'rgba(20,22,26,.9)'; ctx.fillRect(sx + 44, sy + 52, 40, 24);
            ctx.fillStyle = 'rgba(200,220,235,.13)';
            ctx.fillRect(sx + 44, sy + 52, 40, 3); ctx.fillRect(sx + 44, sy + 73, 40, 3);
          }
        }
      }
    }
    /* wet neon reflections streaking the asphalt (kept dim under combat) */
    if (perf.level >= 1 && crowdBg <= 40){
      for (var rfi=0;rfi<14;rfi++){
        var rfx=((hash2(rfi,7)*2400 - camX*0.92)%(W+160)+(W+160))%(W+160)-80;
        var rfy=((hash2(rfi,13)*1600 - camY*0.92)%(H+120)+(H+120))%(H+120)-60;
        ctx.globalAlpha=0.10+hash2(rfi,3)*0.14;
        ctx.fillStyle=(themeId === 'endless'
          ? ['#ff1744','#ff003c','#8a0f24','#ff5a3c']
          : ['#ff2e9e','#00e5ee','#8a5cff','#ff7ac8'])[rfi%4];
        ctx.fillRect(pxSnap(rfx),pxSnap(rfy),3,26+hash2(rfi,5)*54);
        ctx.fillRect(pxSnap(rfx)+7,pxSnap(rfy)+8,2,18+hash2(rfi,9)*34);
      }
      ctx.globalAlpha=1;
    }
    /* ---- far skyline silhouettes (faint, sparse; first shed at low tier) ---- */
    if (perf.level >= 1 && crowdBg <= 52)
      drawBuildingLayer(camX, camY, t, themeId, th, 720, 0.82, 1.28, 0.38, true);
    /* ---- mid buildings with their signs ---- */
    drawBuildingLayer(camX, camY, t, themeId, th, 560, 0.72, 0.86, 0.60, true);
    /* ---- hanging lamps: sparse warm cones over the street ---- */
    if (perf.level >= 1 && crowdBg <= 40) {
      var lampCell = 760;
      var lx0 = Math.floor(camX / lampCell) - 1, lx1 = Math.floor((camX + W) / lampCell) + 1;
      var ly0 = Math.floor(camY / lampCell) - 1, ly1 = Math.floor((camY + H) / lampCell) + 1;
      for (var lgy = ly0; lgy <= ly1; lgy++) for (var lgx = lx0; lgx <= lx1; lgx++) {
        var lseed = lgx * 41 + lgy * 67;
        if (bgRand(lseed, 21) > 0.62) continue;
        var lpx = lgx * lampCell + 190 + bgRand(lseed, 22) * 380 - camX;
        var lpy = lgy * lampCell + 330 + bgRand(lseed, 23) * 300 - camY;
        if (lpx < -190 || lpx > W + 190 || lpy < -60 || lpy > H + 330) continue;
        drawLampCone(lpx, lpy, lseed, t);
      }
    }
    /* ---- sparse street props, themed ---- */
    var cell = 430;
    var cx0 = Math.floor(camX / cell) - 1, cx1 = Math.floor((camX + W) / cell) + 1;
    var cy0 = Math.floor(camY / cell) - 1, cy1 = Math.floor((camY + H) / cell) + 1;
    var poles = [];
    for (var gy = cy0; gy <= cy1; gy++) {
      for (var gx = cx0; gx <= cx1; gx++) {
        var seed = gx * 31 + gy * 57, hh = hash2(gx, gy);
        var px = gx * cell + 90 + hash2(gx * 2, gy) * 240 - camX;
        var py = gy * cell + 110 + hash2(gx, gy * 2) * 220 - camY;
        if (px < -200 || px > W + 200 || py < -260 || py > H + 90) continue;
        var face = hash2(seed, 5) > 0.5 ? 1 : -1;
        if (themeId === 'corp') {
          if (hh < 0.16) drawHoloAd(px, py - 96, themeSign(th, seed), seed, t);
          else if (hh < 0.3) drawPatrolDrone(px, py - 130, seed, t);
          else if (hh < 0.44) drawBarrier(px, py, seed, t);
          else if (hh < 0.56) {
            pxShadow(ctx, px, py + 2, 54);
            drawSprite(ctx, 'vending', px, py, 4, 1, 0.78, null);
          } else if (hh < 0.66) {
            drawSprite(ctx, 'pole', px, py, 4, 1, 0.76, null);
            ctx.fillStyle = Math.sin(t * 3 + seed) > 0 ? '#ff4060' : '#5a1420';
            ctx.fillRect(px - 3, py - 92, 6, 6);
          } else if (hh < 0.74) {
            pxShadow(ctx, px, py + 2, 76);
            drawSprite(ctx, 'scooter', px, py, 3.5, face, 0.76, null);
          }
        } else if (themeId === 'blackwall' || themeId === 'endless') {
          if (hh < (themeId === 'endless' ? 0.24 : 0.18)) {
            drawFirewall(px, py, seed, t);
            if (bgRand(seed, 8) > 0.45) {
              var fs = themeSign(th, seed);
              drawNeonSign(fs[0], fs[1], px, py - 238, seed, t, false, 0.9);
            }
          } else if (hh < 0.42) drawDataShards(px, py, seed, t);
          else if (hh < 0.5 && themeId === 'blackwall') {
            pxShadow(ctx, px, py + 2, 100);
            drawSprite(ctx, 'shop', px, py, 4, face, 0.68, null);
            var bs = themeSign(th, seed);
            drawNeonSign(bs[0], bs[1], px, py - 56, seed, t, false, 0.88);
          } else if (hh < 0.62) {
            /* leaning dead pole */
            ctx.save();
            ctx.translate(px, py); ctx.rotate(0.09 * face);
            drawSprite(ctx, 'pole', 0, 0, 4, 1, 0.8, null);
            ctx.restore();
            poles.push([px + 8 * face, py - 82]);
          } else if (hh < 0.72) {
            pxShadow(ctx, px, py + 2, 54);
            drawSprite(ctx, 'vending', px, py, 4, 1, 0.72, null);
          } else if (hh < 0.8) drawSprite(ctx, 'trash', px, py, 3.5, 1, 0.85, null);
        } else {
          /* sanchong / endless street furniture */
          if (hh < 0.12 && themeId === 'sanchong') {
            /* 檳榔攤 glass booth, green neon */
            pxShadow(ctx, px, py + 2, 92);
            drawSprite(ctx, 'stall', px, py, 4, face, 0.78, null);
            drawNeonSign('檳榔', '#00e5ee', px, py - 52, seed, t, false, 0.9);
          } else if (hh < 0.26) {
            pxShadow(ctx, px, py + 2, 100);
            drawSprite(ctx, 'shop', px, py, 4, face, 0.78, null);
            var ss = themeSign(th, seed);
            if (ss[0] === '檳榔') ss = th.signs[3];
            drawNeonSign(ss[0], ss[1], px, py - 56, seed, t, false, 0.92);
          } else if (hh < 0.4) {
            drawSprite(ctx, 'pole', px, py, 4, 1, 0.78, null);
            poles.push([px, py - 84]);
          } else if (hh < 0.54) {
            pxShadow(ctx, px, py + 2, 76);
            drawSprite(ctx, 'scooter', px, py, 3.5, face, 0.78, null);
          } else if (hh < 0.64) {
            pxShadow(ctx, px, py + 2, 54);
            drawSprite(ctx, 'vending', px, py, 4, 1, 0.78, null);
          } else if (hh < 0.74) {
            drawSprite(ctx, 'trash', px, py, 3.5, 1, 0.76, null);
          } else if (hh < 0.8) {
            pxShadow(ctx, px, py + 2, 130);
            drawSprite(ctx, 'scooter', px - 42, py, 3.5, 1, 0.78, null);
            drawSprite(ctx, 'scooter', px + 48, py + 14, 3.5, -1, 0.78, null);
          }
        }
      }
    }
    /* sagging wires between poles (smooth quality skips them) */
    ctx.fillStyle = 'rgba(5,8,12,.6)';
    for (var wi = 0; perf.level >= 1 && crowdBg <= 36 && wi < poles.length; wi++) {
      for (var wj = wi + 1; wj < poles.length; wj++) {
        var a = poles[wi], b = poles[wj];
        if (dist2(a[0], a[1], b[0], b[1]) < cell * cell * 2.6) {
          for (var f = 0; f <= 1; f += 0.045) {
            var wx = a[0] + (b[0] - a[0]) * f;
            var wy = a[1] + (b[1] - a[1]) * f + Math.sin(f * Math.PI) * 34;
            ctx.fillRect(pxSnap(wx), pxSnap(wy), 4, 3);
          }
        }
      }
    }
  }

  /* hanging work-lamp: chain, shade, warm cone, lit pool on wet ground */
  function drawLampCone(x, y, seed, t) {
    var sway = REDUCED ? 0 : Math.sin(t * 0.7 + seed) * 5;
    var lx = x + sway, topY = y - 300, lampY = y - 252;
    ctx.save();
    /* cone of warm light */
    var bwLamp = bgThemeId() === 'endless';
    var cone = ctx.createLinearGradient(0, lampY, 0, y);
    cone.addColorStop(0, bwLamp ? 'rgba(255,30,60,0.30)' : 'rgba(255,240,200,0.30)');
    cone.addColorStop(0.55, bwLamp ? 'rgba(255,20,50,0.13)' : 'rgba(255,236,190,0.13)');
    cone.addColorStop(1, bwLamp ? 'rgba(255,10,40,0.03)' : 'rgba(255,232,180,0.03)');
    ctx.fillStyle = cone;
    ctx.beginPath();
    ctx.moveTo(lx - 13, lampY + 8); ctx.lineTo(lx + 13, lampY + 8);
    ctx.lineTo(x + 118, y); ctx.lineTo(x - 118, y);
    ctx.closePath(); ctx.fill();
    /* lit pool (fancy tier only: radial gradient per lamp is pricey) */
    if (perf.level >= 2) {
    var pool = ctx.createRadialGradient(x, y, 4, x, y, 122);
    pool.addColorStop(0, 'rgba(255,242,205,0.26)');
    pool.addColorStop(1, 'rgba(255,242,205,0)');
    ctx.fillStyle = pool;
    ctx.beginPath(); ctx.ellipse(x, y, 122, 30, 0, 0, Math.PI * 2); ctx.fill();
    }
    /* chain + shade + bulb */
    ctx.strokeStyle = 'rgba(10,12,16,0.9)'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(x, topY); ctx.lineTo(lx, lampY - 8); ctx.stroke();
    ctx.fillStyle = '#14181f';
    ctx.beginPath();
    ctx.moveTo(lx - 20, lampY + 9); ctx.lineTo(lx + 20, lampY + 9);
    ctx.lineTo(lx + 8, lampY - 9); ctx.lineTo(lx - 8, lampY - 9);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = bwLamp ? '#ff8aa0' : '#ffeec2'; ctx.fillRect(lx - 13, lampY + 7, 26, 3);
    ctx.fillStyle = bwLamp ? '#ffd3dc' : '#fff8e0';
    ctx.beginPath(); ctx.ellipse(lx, lampY + 11, 6, 4, 0, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  /* one sparse layer of building silhouettes; mid layer carries signs */
  function drawBuildingLayer(camX, camY, t, themeId, th, cell, density, scale, alpha, signed) {
    var cx0 = Math.floor(camX / cell) - 1, cx1 = Math.floor((camX + W) / cell) + 1;
    var cy0 = Math.floor(camY / cell) - 1, cy1 = Math.floor((camY + H) / cell) + 1;
    for (var gy = cy0; gy <= cy1; gy++) {
      for (var gx = cx0; gx <= cx1; gx++) {
        var seed = gx * 47 + gy * 83 + (signed ? 7 : 101);
        if (bgRand(seed, 1) > density) continue;
        var variant = Math.floor(bgRand(seed, 2) * 4) % 4;
        var b = buildingCanvas(themeId, variant);
        var px = gx * cell + 120 + bgRand(seed, 3) * (cell - 240) - camX;
        var py = gy * cell + 160 + bgRand(seed, 4) * (cell - 220) - camY;
        var dw = b.w * scale, dh = b.h * scale;
        if (px + dw / 2 < -40 || px - dw / 2 > W + 40 || py < -60 || py - dh > H + 40) continue;
        ctx.globalAlpha = alpha;
        ctx.drawImage(b.cv, Math.round(px - dw / 2), Math.round(py - dh),
          Math.round(dw), Math.round(dh));
        ctx.globalAlpha = 1;
        if (!signed || bgRand(seed, 5) > 0.92) continue;
        var sign = themeSign(th, seed);
        var bw = b.bw * scale, bh = b.bh * scale;
        if (themeId === 'corp' && bgRand(seed, 6) > 0.42) {
          drawHoloAd(px, py - bh * 0.58, sign, seed, t);
        } else if ((themeId === 'sanchong' || themeId === 'endless') && bgRand(seed, 6) > 0.48) {
          /* vertical blade sign mounted on the facade edge, Taiwan style */
          var side = bgRand(seed, 7) > 0.5 ? 1 : -1;
          drawNeonSign(sign[0], sign[1], px + side * (bw / 2 - 6),
            py - bh * 0.52, seed, t, true, 0.92);
        } else {
          drawNeonSign(sign[0], sign[1], px, py - bh * 0.66, seed, t, false, 0.95);
        }
      }
    }
  }

  /* ================= render ================= */
  var ambientT = 0;
  function drawRain(t) {
    ctx.save();
    ctx.fillStyle = bgThemeId() === 'endless' ? 'rgba(255,70,100,.20)' : 'rgba(155,234,255,.22)';
    var drops = G ? G.rain : null;
    if (drops) {
      var rainN = Math.min(drops.length, crowdLoad()>=2 ? Math.min(perf.rainN,8) : perf.rainN);
      for (var i = 0; i < rainN; i++)
        ctx.fillRect(pxSnap(drops[i].x), pxSnap(drops[i].y), 3, 11);
    } else {
      for (var j = 0; j < 34; j++) {
        var rx = (hash2(j, 7) * 2400 + t * 40) % (W + 80) - 40;
        var ry = (hash2(j, 13) * 1400 + t * 620) % (H + 60) - 30;
        ctx.fillRect(pxSnap(rx), pxSnap(ry), 3, 11);
      }
    }
    if (G) {
      ctx.fillStyle = bgThemeId() === 'endless' ? 'rgba(255,23,68,.26)' : 'rgba(255,122,200,.22)';
      for (var si = 0; si < G.splashes.length; si++) {
        var sp = G.splashes[si], pr = 1 - sp.life / sp.maxLife;
        ctx.globalAlpha = 0.5 * (1 - pr);
        ctx.fillRect(pxSnap(sp.x - 4 - pr * 7), pxSnap(sp.y), 8 + pr * 14, 3);
      }
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }

  function draw() {
    var t = G ? G.t : ambientT;
    var camX, camY, shakeX = 0, shakeY = 0;
    if (G) {
      camX = G.camX; camY = G.camY;
      if (G.shake > 0 && !REDUCED) {
        /* smooth noise shake, not per-frame random jumps */
        shakeX = Math.sin(ambientT * 91) * G.shake * 0.8;
        shakeY = Math.cos(ambientT * 113) * G.shake * 0.65;
      }
    } else {
      camX = ambientT * 22; camY = Math.sin(ambientT * 0.11) * 50;
    }
    ctx.save();
    ctx.translate(shakeX, shakeY);
    /* boss-kill slow-motion close-up: ease a cinematic zoom in/out */
    if (G && G.state === 'playing' && (G.slowmo || 0) > 0 && !REDUCED){
      var zoomP = clamp(1 - Math.abs(G.slowmo - 0.55) / 0.55, 0, 1);
      var zoomK = 1 + 0.16 * zoomP * zoomP;
      ctx.translate(W / 2, H / 2); ctx.scale(zoomK, zoomK); ctx.translate(-W / 2, -H / 2);
    }
    drawBackground(camX, camY, t);

    if (G) {
      var p = G.player;
      ctx.save();
      ctx.translate(-camX, -camY);
      /* visible world bounds: anything outside is not drawn at all */
      var vx0=camX-120, vx1=camX+W+120, vy0=camY-150, vy1=camY+H+100;
      function offView(x,y){ return x<vx0 || x>vx1 || y<vy0 || y>vy1; }
      /* missile target markers render in the telegraph pass below */
      /* XP chips: compact black pixel chip (~38% smaller), gold/cyan/red
         edge by tier, circuit traces + pulsing core, pins top and bottom.
         Tier1 cyan (<5) / tier2 gold (5-24) / tier3 red-core gold (25+).
         Flying chips streak a light trail behind them. */
      for (var gi = 0; gi < G.gems.length; gi++) {
        var g = G.gems[gi];
        if (offView(g.x,g.y)) continue;
        var tier = g.v >= 25 ? 3 : (g.v >= 5 ? 2 : 1);
        var cw = tier === 3 ? 25 : (tier === 2 ? 20 : 16);
        var chh = Math.round(cw * 0.78);
        var edge = tier === 3 ? '#ff2e9e' : (tier === 2 ? '#8a5cff' : '#00e5ee');
        var core = tier === 3 ? '#ffffff' : (tier === 2 ? '#ff7ac8' : '#00e5ee');
        var bobG = Math.sin(t * 3.6 + (g.seed || 0)) * 2;
        var cyG = g.y - 8 + bobG - (g.z || 0);
        var spd = Math.sqrt(g.vx*g.vx + g.vy*g.vy);
        /* light streak while magnet-flying */
        if (spd > 230 && perf.level >= 1) {
          var ux = g.vx / spd, uy = g.vy / spd;
          ctx.save();
          for (var seg2 = 1; seg2 <= 4; seg2++) {
            ctx.globalAlpha = 0.34 * (1 - seg2 / 5);
            ctx.fillStyle = core;
            var sw2 = cw * (1 - seg2 * 0.16);
            ctx.fillRect(pxSnap(g.x - ux * seg2 * 8 - sw2 / 2),
              pxSnap(cyG - uy * seg2 * 8 - 2), sw2, 4);
          }
          ctx.restore();
        }
        var gemDetail = perf.level >= 1 && G.enemies.length <= 40;
        pxShadow(ctx, g.x, g.y + 5, cw * 1.5);
        if (gemDetail)
          pxEllipse(ctx, g.x, g.y + 5, cw * 0.72 + Math.sin(t*4+(g.seed||0))*1.5,
            cw * 0.24, edge, 3, 0.55, 20);
        /* clean glowing diamond orb-chip: halo, tier shell, dark glass,
           bright core, one sparkle. Tier1 cyan / tier2 violet-pink /
           tier3 magenta-white. Stretches slightly while vacuum-flying. */
        var ccx = pxSnap(g.x), ccy = pxSnap(cyG);
        if (gemDetail){
          ctx.save();
          ctx.globalAlpha = 0.13; ctx.fillStyle = edge;
          ctx.beginPath(); ctx.ellipse(ccx, ccy, cw * 1.05, cw * 0.82, 0, 0, Math.PI * 2); ctx.fill();
          ctx.globalAlpha = 0.16;
          ctx.beginPath(); ctx.ellipse(ccx, ccy, cw * 0.78, cw * 0.60, 0, 0, Math.PI * 2); ctx.fill();
          ctx.restore();
        }
        ctx.save();
        ctx.translate(ccx, ccy);
        if (spd > 420) ctx.rotate(Math.atan2(g.vy, g.vx));
        ctx.scale(spd > 420 ? 1.22 : 1, 0.86);
        var dr = cw * 0.66;
        function diamond(r, col, alpha){
          ctx.globalAlpha = alpha; ctx.fillStyle = col;
          ctx.beginPath();
          ctx.moveTo(0, -r); ctx.lineTo(r * 0.72, 0);
          ctx.lineTo(0, r); ctx.lineTo(-r * 0.72, 0);
          ctx.closePath(); ctx.fill();
        }
        diamond(dr + 2, '#05070a', 0.92);
        diamond(dr, edge, 1);
        diamond(dr * 0.72, '#0b1220', 0.96);
        diamond(dr * 0.46, core, 0.92);
        var pulse2 = 0.72 + Math.sin(t * 6 + (g.seed || 0) * 2) * 0.28;
        ctx.globalAlpha = 1; ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(0, 0, Math.max(2, dr * 0.20 * pulse2), 0, Math.PI * 2);
        ctx.fill();
        if (gemDetail){
          ctx.globalAlpha = 0.85;
          ctx.fillRect(-1, -dr * 0.92, 2, 5);
          ctx.fillRect(-3, -dr * 0.92 + 2, 6, 2);
        }
        ctx.restore();
        /* value on bigger chips */
        if (tier >= 3 || (tier >= 2 && G.gems.length <= 40)) {
          ctx.save();
          ctx.font = '900 10px "Share Tech Mono",monospace';
          ctx.textAlign = 'center';
          ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,.92)';
          ctx.strokeText('+' + g.v, g.x, g.y + 17);
          ctx.fillStyle = edge;
          ctx.fillText('+' + g.v, g.x, g.y + 17);
          ctx.restore(); ctx.textAlign = 'left';
        }
      }
      /* pickups: compact glowing plate (~40% smaller) + designed icon +
         short label. Every gear drop shoots a rarity pillar — common
         gray-white thin, rare cyan, epic pink, legendary yellow thick
         with rising particles — at a moderate height, and a landing
         ring expands where the gear touches down. */
      for (var pi = 0; pi < G.pickups.length; pi++) {
        var pk = G.pickups[pi];
        if (offView(pk.x,pk.y)) continue;
        var rarity = pk.kind === 'gear' ? pk.drop.gear.rarity : null;
        var pcol = rarity
          ? (rarity === 'legendary' ? '#fcee0a' : rarity === 'epic' ? '#ff4fa3'
            : rarity === 'rare' ? '#00e5ff' : '#cfd4d8')
          : pickupColor(pk);
        var bobY = Math.sin(t * 3.4 + pk.x * 0.05) * 2.5;
        var cyP = pk.y - 15 + bobY;
        /* landing ring: two expanding ellipses as gear touches down */
        if (rarity && pk.t < 0.7) {
          for (var lr = 0; lr < 2; lr++) {
            var lt = (pk.t - lr * 0.14) / 0.55;
            if (lt < 0 || lt > 1) continue;
            pxEllipse(ctx, pk.x, pk.y + 6, 8 + lt * 44, 3 + lt * 15,
              lr ? '#ffffff' : pcol, 4, (1 - lt) * 0.9, 12);
          }
        }
        /* special items: thin beam so a scarce spray/magnet/pulse
           still reads from across the street */
        if (!rarity && pk.kind !== 'parts' && perf.level >= 1) {
          ctx.save();
          for (var seg3 = 0; seg3 < 72; seg3 += 11) {
            ctx.globalAlpha = 0.15 * (1 - seg3 / 72);
            ctx.fillStyle = pcol;
            ctx.fillRect(pxSnap(pk.x - 5), pxSnap(pk.y - seg3 - 10), 11, 8);
          }
          ctx.globalAlpha = 0.55; ctx.fillStyle = '#ffffff';
          ctx.fillRect(pxSnap(pk.x - 1), pxSnap(pk.y - 72), 2, 72);
          ctx.restore();
        }
        /* gear pillar for every rarity, width/height by tier */
        if (rarity) {
          var pw = rarity === 'legendary' ? 20 : (rarity === 'epic' ? 14
            : (rarity === 'rare' ? 10 : 7));
          var ph = (rarity === 'legendary' ? 128 : (rarity === 'epic' ? 104
            : (rarity === 'rare' ? 84 : 64))) * clamp(pk.t / 0.45, 0.15, 1);
          var pAlpha = rarity === 'legendary' ? 0.24 : (rarity === 'epic' ? 0.2
            : (rarity === 'rare' ? 0.16 : 0.13));
          var scan = (t * 70) % 11;
          ctx.save();
          for (var seg = 0; seg < ph; seg += 11) {
            ctx.globalAlpha = pAlpha * (1 - seg / ph);
            ctx.fillStyle = pcol;
            ctx.fillRect(pxSnap(pk.x - pw / 2),
              pxSnap(pk.y - seg - 11 + scan * 0.4), pw, 8);
          }
          ctx.globalAlpha = 0.7; ctx.fillStyle = '#ffffff';
          ctx.fillRect(pxSnap(pk.x - 1), pxSnap(pk.y - ph),
            rarity === 'legendary' ? 3 : 2, ph);
          ctx.restore();
          /* legendary: particles rising through the pillar */
          if (rarity === 'legendary' && perf.level >= 1) {
            ctx.save();
            for (var sp3 = 0; sp3 < 7; sp3++) {
              var prog = (t * 0.85 + sp3 / 7) % 1;
              var spx = pk.x + Math.sin(t * 3 + sp3 * 2.4) * pw * 0.75;
              var spy = pk.y - 6 - prog * (ph - 12);
              var sps = sp3 % 2 ? 3 : 4;
              ctx.globalAlpha = (1 - prog) * 0.95;
              ctx.fillStyle = sp3 % 2 ? '#ffffff' : '#fcee0a';
              ctx.fillRect(pxSnap(spx) - 2, pxSnap(spy) - 2, sps, sps);
            }
            ctx.restore();
          }
        }
        var platePop = pk.t < 0.4 ? 0.6 + (pk.t / 0.4) * 0.55 : 1.15 - clamp((pk.t - 0.4) / 0.25, 0, 1) * 0.15;
        pxShadow(ctx, pk.x, pk.y + 6, 28);
        pxEllipse(ctx, pk.x, pk.y + 5, 21 + Math.sin(t*4.4+pk.x)*2, 7, pcol, 3, 0.85, 16);
        pxEllipse(ctx, pk.x, pk.y + 5, 14, 4, '#ffffff', 2, 0.5, 18);
        /* clean medallion: soft halo, dark glass disc, item/rarity ring,
           inner hairline. Heal / magnet / P-coin / gear all read at a glance
           without a busy square plate. */
        ctx.save();
        ctx.globalAlpha = 0.16; ctx.fillStyle = pcol;
        ctx.beginPath(); ctx.arc(pk.x, cyP, 26 * platePop, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 0.97; ctx.fillStyle = '#0a1018';
        ctx.beginPath(); ctx.arc(pk.x, cyP, 19 * platePop, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 0.22; ctx.fillStyle = pcol;
        ctx.beginPath(); ctx.arc(pk.x, cyP - 6 * platePop, 13 * platePop, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        ctx.strokeStyle = pcol; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(pk.x, cyP, 19 * platePop, 0, Math.PI * 2); ctx.stroke();
        ctx.strokeStyle = 'rgba(255,255,255,.38)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(pk.x, cyP, 15.5 * platePop, 0, Math.PI * 2); ctx.stroke();
        var iconName = pk.kind === 'gear' ? gearIconName(pk.drop.gear)
          : (pk.kind === 'parts' ? 'pcoin' : pk.kind);
        ctx.save();
        ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'medium';
        if (pk.kind === 'parts'){
          /* P-coin spin: squash horizontally like a flipping coin */
          ctx.translate(pk.x, cyP);
          ctx.scale(Math.max(0.22, Math.abs(Math.cos(t * 4.2 + pk.x * 0.05))), 1);
          ctx.translate(-pk.x, -cyP);
        }
        drawSprite(ctx, iconName, pk.x, cyP + 16, 2.0, 1, 1, null);
        ctx.restore();
        /* orbiting sparkles */
        ctx.fillStyle = pcol;
        for (var sp2 = 0; sp2 < 3; sp2++) {
          var sa2 = t * 2.6 + sp2 * 2.09 + pk.x * 0.03;
          ctx.fillStyle = sp2 % 2 ? '#ffffff' : pcol;
          ctx.fillRect(pxSnap(pk.x + Math.cos(sa2) * 22) - 1,
            pxSnap(cyP + Math.sin(sa2) * 18) - 1, 3, 3);
        }
        /* short label: what it is, at a glance */
        var shortSlot = { weapon:'武器', arms:'手臂', nervous:'神經',
          armor:'護甲', os:'系統' };
        var label = pk.kind === 'heal' ? '補血' : pk.kind === 'magnet' ? '磁鐵'
          : pk.kind === 'bomb' ? '清屏' : pk.kind === 'parts' ? 'P幣 +' + pk.amount
          : RARITIES[rarity].name + (shortSlot[pk.drop.gear.slot] || '裝備');
        ctx.save();
        ctx.font = '900 10.5px "Noto Sans TC",sans-serif';
        ctx.textAlign = 'center';
        if (pk._lwLabel !== label){
          pk._lwLabel = label;
          pk._lw = ctx.measureText(label).width + 14;
        }
        var lw = pk._lw;
        ctx.globalAlpha = 0.82; ctx.fillStyle = '#05070a';
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(pk.x - lw / 2, pk.y + 10, lw, 16, 8);
        else ctx.rect(pk.x - lw / 2, pk.y + 10, lw, 16);
        ctx.fill();
        ctx.globalAlpha = 1; ctx.fillStyle = pcol;
        ctx.fillText(label, pk.x, pk.y + 22);
        ctx.restore(); ctx.textAlign = 'left';
      }
      /* ===== expanded skill entities: each silhouette is its own ===== */
      if (G.dropFx) for (var ddi = 0; ddi < G.dropFx.length; ddi++){
        var df = G.dropFx[ddi], dfK = 1 - df.t / df.maxT;
        /* taskforce drop marker: contracting green target + light beam */
        pxEllipse(ctx, df.x, df.y + 6, 74 - dfK * 26, (74 - dfK * 26) * 0.36, '#39ff6a', 6, 0.95, 10);
        pxEllipse(ctx, df.x, df.y + 6, 40 - dfK * 12, (40 - dfK * 12) * 0.36, '#e02040', 4, 0.95, 12);
        ctx.save();
        ctx.globalAlpha = 0.16 + dfK * 0.3; ctx.fillStyle = '#39ff6a';
        ctx.fillRect(pxSnap(df.x - 13), pxSnap(df.y - 340), 26, 340);
        ctx.globalAlpha = 0.5 + dfK * 0.5; ctx.fillStyle = '#eaffea';
        ctx.fillRect(pxSnap(df.x - 2), pxSnap(df.y - 340), 4, 340);
        /* falling silhouette streak */
        ctx.globalAlpha = 0.85; ctx.fillStyle = '#0a1410';
        var fallY = df.y - 300 + dfK * 282;
        ctx.fillRect(pxSnap(df.x - 11), pxSnap(fallY), 22, 34);
        ctx.fillStyle = '#39ff6a';
        ctx.fillRect(pxSnap(df.x - 8), pxSnap(fallY + 7), 5, 5);
        ctx.fillRect(pxSnap(df.x + 3), pxSnap(fallY + 7), 5, 5);
        ctx.restore();
        if (Math.sin(t * 26) > 0) pxRect(ctx, df.x - 4, df.y - 26, 8, 8, '#ff1744');
      }
      if (G.rifts) for (var rdi = 0; rdi < G.rifts.length; rdi++){
        var rf2 = G.rifts[rdi], rfK = clamp(rf2.t / 0.3, 0, 1) * clamp((rf2.dur - rf2.t) / 0.4, 0, 1);
        ctx.save();
        ctx.globalAlpha = 0.82 * rfK; ctx.fillStyle = '#050308';
        ctx.beginPath(); ctx.ellipse(rf2.x, rf2.y - 8, rf2.r * 0.72, rf2.r * 0.5, 0, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        pxEllipse(ctx, rf2.x, rf2.y - 8, rf2.r, rf2.r * 0.66, '#ff1744', 7, 0.9 * rfK, 9);
        pxEllipse(ctx, rf2.x, rf2.y - 8, rf2.r * 0.78, rf2.r * 0.52, '#8a0f24', 5, 0.85 * rfK, 11);
        pxEllipse(ctx, rf2.x, rf2.y - 8, rf2.r * 0.4, rf2.r * 0.27, '#ff5a3c', 4, 0.8 * rfK, 13);
        for (var rtk2 = 0; rtk2 < 10; rtk2++){
          var rta2 = -t * 3.4 + rtk2 / 10 * Math.PI * 2;
          pxRect(ctx, rf2.x + Math.cos(rta2) * rf2.r * 0.9 - 4,
            rf2.y - 8 + Math.sin(rta2) * rf2.r * 0.6 - 4, 8, 8,
            rtk2 % 2 ? '#ff1744' : '#0a0a0c');
        }
      }
      if (G.turrets) for (var tdi = 0; tdi < G.turrets.length; tdi++){
        var tu2 = G.turrets[tdi];
        pxShadow(ctx, tu2.x, tu2.y + 8, 44);
        pxEllipse(ctx, tu2.x, tu2.y + 6, 30, 11, '#ff7a1a', 5, 0.9, 12);
        pxEllipse(ctx, tu2.x, tu2.y + 6, rng(skillRange('turret', tu2.lv)),
          rng(skillRange('turret', tu2.lv)) * 0.42, '#ff7a1a', 2, 0.14, 20);
        ctx.save();
        ctx.fillStyle = '#14171e'; ctx.fillRect(pxSnap(tu2.x - 15), pxSnap(tu2.y - 20), 30, 24);
        ctx.fillStyle = '#3a414e'; ctx.fillRect(pxSnap(tu2.x - 12), pxSnap(tu2.y - 26), 24, 12);
        ctx.fillStyle = '#ff7a1a'; ctx.fillRect(pxSnap(tu2.x - 12), pxSnap(tu2.y - 26), 24, 4);
        ctx.translate(tu2.x, tu2.y - 22); ctx.rotate(tu2.ang);
        ctx.fillStyle = '#05070a'; ctx.fillRect(4, -5, 26, 10);
        ctx.fillStyle = '#ff9100'; ctx.fillRect(24, -3, 8, 6);
        ctx.restore();
        pxRect(ctx, tu2.x - 3, tu2.y - 34, 6, 6, Math.sin(t * 8) > 0 ? '#ff1744' : '#7a0018');
        var tuFrac = clamp(1 - tu2.t / tu2.dur, 0, 1);
        ctx.fillStyle = '#05070a'; ctx.fillRect(pxSnap(tu2.x - 17), pxSnap(tu2.y + 12), 34, 6);
        ctx.fillStyle = '#ff7a1a'; ctx.fillRect(pxSnap(tu2.x - 16), pxSnap(tu2.y + 13), Math.round(32 * tuFrac), 4);
      }
      if (G.saws) for (var sdi = 0; sdi < G.saws.length; sdi++){
        var saw2 = G.saws[sdi];
        if (saw2.x == null) continue;
        ctx.save();
        ctx.translate(saw2.x, saw2.y); ctx.rotate(t * 22 + sdi);
        ctx.fillStyle = '#2a1c0e';
        ctx.beginPath(); ctx.arc(0, 0, 19, 0, Math.PI * 2); ctx.fill();
        for (var sth = 0; sth < 8; sth++){
          ctx.save(); ctx.rotate(sth / 8 * Math.PI * 2);
          ctx.fillStyle = sth % 2 ? '#ff9100' : '#fcee0a';
          ctx.fillRect(13, -4, 11, 8);
          ctx.restore();
        }
        ctx.fillStyle = '#ececea'; ctx.beginPath(); ctx.arc(0, 0, 6, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#ff7a1a'; ctx.beginPath(); ctx.arc(0, 0, 3, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
      if (skillLv('swarm') > 0 && G.state !== 'over'){
        var drN = shadowCount(skillLv('swarm'));
        for (var dri = 0; dri < drN; dri++){
          var dp = dronePos(dri, drN);
          pxEllipse(ctx, dp.x, dp.y + 34, 15, 5, '#00c8d8', 3, 0.4, 14);
          ctx.save();
          ctx.translate(dp.x, dp.y + Math.sin(t * 9 + dri * 2) * 2);
          ctx.fillStyle = '#0a1418'; ctx.fillRect(-11, -6, 22, 12);
          ctx.fillStyle = '#00c8d8'; ctx.fillRect(-11, -6, 22, 3);
          ctx.fillStyle = '#ffffff'; ctx.fillRect(-2, -2, 5, 5);
          var rotW = 16 + Math.sin(t * 60 + dri) * 5;
          ctx.fillStyle = 'rgba(168,236,247,.75)';
          ctx.fillRect(-rotW, -11, rotW * 2, 3);
          ctx.fillStyle = '#fcee0a'; ctx.fillRect(-13, 3, 4, 4); ctx.fillRect(9, 3, 4, 4);
          ctx.restore();
        }
      }
      if (G.shadowFx) for (var sfxi = 0; sfxi < G.shadowFx.length; sfxi++){
        var sfx2 = G.shadowFx[sfxi], sfxK = clamp(sfx2.life / sfx2.maxLife, 0, 1);
        ctx.save();
        ctx.globalAlpha = 0.55 * sfxK;
        ctx.fillStyle = '#00e5ee';
        ctx.beginPath();
        ctx.ellipse(sfx2.x, sfx2.y - 24, 15, 27, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.8 * sfxK; ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.ellipse(sfx2.x, sfx2.y - 40, 8, 10, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        pxEllipse(ctx, sfx2.x, sfx2.y + 4, 24, 9, '#00e5ee', 4, 0.8 * sfxK, 12);
      }
      /* katana orbit = beyblade attack ring: a tilted spinning disc
         around the body — dark metal ring with segmented teeth, and
         each qi blade pitched like an attack-ring claw (never straight
         radial), hooking forward as it sweeps. The disc precesses
         (wobbles) like a real top. Awakening adds a counter-rotating
         inner ring in red-magenta. */
      if (G.katanaState && G.state !== 'over') {
        var ks = G.katanaState, kTierD = fxTier(ks.lv || 1);
        var wob = REDUCED ? 0 : Math.sin(t * 2.3) * 0.05;
        var cyQ = p.y - 22 + (REDUCED ? 0 : Math.sin(t * 3.1) * 2.5);
        var squashQ = 0.66 + wob;
        /* the disc itself: dark translucent plate + rim */
        ctx.save();
        ctx.globalAlpha = kTierD >= 3 ? 0.20 : 0.13;
        ctx.fillStyle = '#14100a';
        ctx.beginPath();
        ctx.ellipse(p.x, cyQ, ks.rad * 1.02, ks.rad * squashQ * 1.02, wob * 0.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.10;
        ctx.fillStyle = '#ff9100';
        ctx.beginPath();
        ctx.ellipse(p.x, cyQ, ks.rad * 0.9, ks.rad * squashQ * 0.9, wob * 0.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        pxEllipse(ctx, p.x, cyQ, ks.rad, ks.rad * squashQ, '#ff9100', 4,
          kTierD >= 3 ? 0.42 : 0.26, 10);
        pxEllipse(ctx, p.x, cyQ, ks.rad * 0.86, ks.rad * squashQ * 0.86, '#fcee0a', 2,
          0.20, 13);
        /* attack-ring teeth: chunky segments riding the rim */
        var teeth = ks.blades * 2;
        for (var th2 = 0; th2 < teeth; th2++) {
          var ta3 = ks.rot * 1.0 + th2 / teeth * Math.PI * 2;
          var tx3 = p.x + Math.cos(ta3) * ks.rad;
          var ty3 = cyQ + Math.sin(ta3) * ks.rad * squashQ;
          ctx.save();
          ctx.translate(tx3, ty3);
          ctx.rotate(ta3 + Math.PI / 2 + 0.55); /* pitched tooth, not radial */
          ctx.globalAlpha = 0.5;
          ctx.fillStyle = th2 % 2 ? '#2a2118' : '#453723';
          ctx.fillRect(-13, -4, 26, 8);
          ctx.globalAlpha = 0.75;
          ctx.fillStyle = th2 % 2 ? '#ff9100' : '#fcee0a';
          ctx.fillRect(7, -4, 6, 8);
          ctx.restore();
        }
        if (kTierD >= 3) {
          var pulseQ = 1 + Math.sin(t * 9) * 0.04;
          pxEllipse(ctx, p.x, cyQ, ks.rad * 0.62 * pulseQ,
            ks.rad * 0.62 * squashQ * pulseQ, '#ff003c', 3, 0.34, 11);
          pxEllipse(ctx, p.x, cyQ, ks.rad * 1.14 * pulseQ,
            ks.rad * 1.14 * squashQ * pulseQ, '#fcee0a', 2, 0.20, 14);
        }
        var rings = kTierD >= 3
          ? [{ scale:1, count:ks.blades, dir:1, heat:0 },
             { scale:0.62, count:ks.inner || 6, dir:-1, heat:1 }]
          : [{ scale:1, count:ks.blades, dir:1, heat:0 }];
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        rings.forEach(function(ring) {
          var rScale = ring.scale, dir = ring.dir;
          var arcLen = (88 + (ks.lv || 1) * 11) *
            (kTierD >= 3 ? (ring.heat ? 0.92 : 1.18) : 1);
          var arcWid = 13 + (ks.lv || 1) * 1.6;
          /* thermal palette: outer gold-orange, inner red-magenta */
          var cols = ring.heat
            ? ['rgba(255,0,60,1)', 'rgba(255,46,120,1)', 'rgba(255,145,0,1)']
            : ['rgba(255,145,0,1)', 'rgba(252,238,10,1)', 'rgba(255,255,255,1)'];
          for (var b = 0; b < ring.count; b++) {
            var a = dir * ks.rot * (ring.heat ? 1.35 : 1) +
              b / ring.count * Math.PI * 2;
            var bx = p.x + Math.cos(a) * ks.rad * rScale;
            var by = cyQ + Math.sin(a) * ks.rad * squashQ * rScale;
            /* wind-cut trails: fading qi arcs left behind the sweep */
            for (var tr = 3; tr >= 1; tr--) {
              var ta2 = a - dir * tr * 0.17;
              ctx.save();
              ctx.translate(p.x + Math.cos(ta2) * ks.rad * rScale,
                cyQ + Math.sin(ta2) * ks.rad * squashQ * rScale);
              ctx.rotate(ta2 + dir * (Math.PI / 2 + 0.52));
              ctx.scale(dir, 1);
              ctx.globalAlpha = (kTierD >= 2 ? 0.20 : 0.13) * (1 - tr / 4);
              ctx.fillStyle = cols[0];
              ctx.beginPath();
              ctx.moveTo(-arcLen * 0.42, 0);
              ctx.quadraticCurveTo(0, -arcWid * (0.60 - tr * 0.10),
                arcLen * 0.42, -arcWid * 0.32);
              ctx.quadraticCurveTo(0, arcWid * 0.10, -arcLen * 0.42, 0);
              ctx.fill();
              ctx.restore();
            }
            /* the qi crescent itself: layered translucent arcs, hot core last.
               No handle, no guard, no steel — pure sword wind. */
            ctx.save();
            ctx.translate(bx, by);
            /* claw pitch: blade hooks forward-outward like a beyblade
               attack ring, ~30 degrees off the tangent */
            ctx.rotate(a + dir * (Math.PI / 2 + 0.52));
            ctx.scale(dir, 1);
            var layers = [
              [1.00, arcWid * 1.55, cols[0], kTierD >= 2 ? 0.30 : 0.20],
              [0.92, arcWid * 1.05, cols[1], 0.42],
              [0.80, arcWid * 0.58, cols[2], 0.75],
              [0.62, arcWid * 0.26, 'rgba(255,255,255,1)', 0.95]
            ];
            for (var li = 0; li < layers.length; li++) {
              var L = layers[li], ll = arcLen * L[0], ww = L[1];
              ctx.globalAlpha = L[3];
              ctx.fillStyle = L[2];
              ctx.beginPath();
              ctx.moveTo(-ll * 0.5, ww * 0.18);
              ctx.quadraticCurveTo(-ll * 0.08, -ww * 0.72, ll * 0.5, -ww * 0.55);
              ctx.quadraticCurveTo(ll * 0.18, ww * 0.28, -ll * 0.28, ww * 0.52);
              ctx.quadraticCurveTo(-ll * 0.46, ww * 0.42, -ll * 0.5, ww * 0.18);
              ctx.fill();
            }
            /* wind streaks slicing off the leading tip */
            ctx.globalAlpha = 0.55;
            ctx.strokeStyle = cols[1];
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(arcLen * 0.30, -arcWid * 0.42);
            ctx.lineTo(arcLen * 0.58, -arcWid * 0.74);
            ctx.moveTo(arcLen * 0.16, -arcWid * 0.08);
            ctx.lineTo(arcLen * 0.44, -arcWid * 0.30);
            ctx.stroke();
            ctx.restore();
          }
        });
        ctx.restore();
      }
      /* entities sorted by y — off-screen enemies are neither sorted nor drawn */
      var drawList = G._drawList || (G._drawList = []);
      drawList.length = 0;
      for (var dli=0; dli<G.enemies.length; dli++){
        var dle=G.enemies[dli];
        if (!dle.dead && !offView(dle.x,dle.y)) drawList.push(dle);
      }
      drawList.sort(function (x, y) { return x.y - y.y; });

      /* shared hero pose: walk bounce + sway + squash, per-class attack
         motion, idle breathing, turn tilt — computed once per frame for
         every body stamp and the berserk eye glow. lean/rot are in
         sprite-local space (forward = +lean); drawSheet applies them
         inside the facing flip, so they follow the face. (The old code
         multiplied by face again, leaning the body backwards whenever
         facing left.) */
      var _poseCore = null;
      function heroPose(x, feetY, height){
        if (!_poseCore){
          var atkP = p.atkAnim>0 ? clamp(p.atkAnim/(p.atkDur||0.26),0,1) : 0;
          var q = atkP>0 ? 1-atkP : 0;              /* attack progress 0..1 */
          /* strike curve: short coil, FAST snap through the target
             (damage lands at cast, so the body/blade must cross early,
             not at mid-animation), then a long follow-through settle */
          var pulse = 0;
          if (atkP>0){
            if (q < 0.10) pulse = -0.30 * (q / 0.10);
            else if (q < 0.34){ var u = (q - 0.10) / 0.24;
              pulse = -0.30 + 1.30 * (1 - Math.pow(1 - u, 3)); }
            else pulse = Math.cos((q - 0.34) / 0.66 * Math.PI / 2);
          }
          /* STATE WEIGHTS (v0.1.10): every state fades in/out on its
             own clock instead of switching in one frame, so fixing
             one pose can never make another state pop. moveK blends
             idle breathing into the stride by ground speed; dash /
             lunge / hurt / weak / berserk each carry a 0..1 weight
             that also drives height and the weapon layer. */
          var K = p._poseK;
          if (!K || t < K.t - 0.001)
            K = p._poseK = { t:t, move:0, dash:0, lunge:0, hurt:0,
              weak:0, berserk:0, hh:56 };
          var pdt = clamp(t - K.t, 0, 0.05); K.t = t;
          function kToward(cur, target, rateIn, rateOut){
            var rate = target > cur ? rateIn : rateOut;
            return cur + (target - cur) * (1 - Math.exp(-rate * pdt));
          }
          var spd = Math.sqrt(p.vx * p.vx + p.vy * p.vy);
          K.move = kToward(K.move,
            (p.moving || p.dashTime > 0 || p.lungeT > 0)
              ? clamp(spd / 175, 0.3, 1) : 0, 9, 6.5);
          K.dash = kToward(K.dash, p.dashTime > 0 ? 1 : 0, 16, 7);
          K.lunge = kToward(K.lunge, p.lungeT > 0 ? 1 : 0, 14, 7);
          K.hurt = kToward(K.hurt, clamp((p.hurtT || 0) / 0.4, 0, 1), 22, 6);
          K.weak = kToward(K.weak, p.weak > 0
            ? clamp(Math.min((WEAK_TIME - p.weak) / 0.45, p.weak / 0.9), 0, 1)
            : 0, 5, 3.5);
          K.berserk = kToward(K.berserk, p.berserk > 0
            ? clamp(Math.min((berserkTime() - p.berserk) / 0.35,
                p.berserk / 0.6), 0, 1) : 0, 7, 4.5);
          K.hh = 56 + 8 * K.berserk - 6 * K.weak * (1 - K.berserk);
          var bob, sway = 0, lean, sx = 1, sy = 1, rot = 0;
          var wp = p.walkPhase, br = Math.sin(t * (2.6 - K.weak * 0.9));
          var mk = K.move;
          bob = (br * 1.8) * (1 - mk) + (Math.abs(Math.sin(wp)) * 3.4) * mk;
          sway = (Math.sin(t*1.3) * 1.2) * (1 - mk) + (Math.sin(wp) * 1.9) * mk;
          sy = 1 + (br * 0.024) * (1 - mk) + (Math.sin(wp*2) * 0.022) * mk;
          sx = 1 - (br * 0.012) * (1 - mk) - (Math.sin(wp*2) * 0.016) * mk;
          lean = (2.5 + Math.sin(t*1.3) * 1.6) * (1 - mk) +
            (5 + Math.sin(wp) * 2.2) * mk;
          rot = (Math.sin(t*1.3) * 0.011) * (1 - mk) +
            (Math.sin(wp) * 0.032) * mk;
          var dx = sway * p.face, dy = -bob;
          var kind = p.atkKind || '';
          var isSlash = kind==='slash' || kind==='slashHeavy' ||
            kind==='iaido' || kind==='mantis';
          if (atkP>0 && isSlash){
            /* katana: torso twists through the cut, body steps into it */
            lean += pulse * 17;
            rot += pulse * 0.15 * (p.atkSide || 1);
            dx += Math.cos(p.atkDir || 0) * Math.max(0, pulse) * 13;
            dy += Math.sin(p.atkDir || 0) * Math.max(0, pulse) * 5;
            /* sink into the cut at strike, rise on the coil */
            dy += Math.max(0, pulse) * 2.4 - Math.max(0, -pulse) * 2.0;
            sx += Math.max(0, pulse) * 0.05;
            sy -= Math.max(0, pulse) * 0.035;
          } else if (atkP>0 && kind==='gun'){
            /* SMG / shotgun: shoulder kicks back against the shot.
               Nonlinear kick: hard snap at the shot, soft settle —
               merc shoves whole torso, netrunner braces lighter */
            var kickRaw = (p.recoil || 0) + Math.max(0, pulse) * 0.35;
            var kick = (kickRaw * kickRaw * 0.55 + kickRaw * 0.45) *
              (p.cls.id === 'merc' ? 1.15 : 0.8);
            lean -= kick * 9;
            rot -= kick * 0.05;
            dx -= Math.cos(p.atkDir || 0) * kick * 9;
            dy -= Math.sin(p.atkDir || 0) * kick * 3 - kick * 1.6;
            sx += kick * 0.02; sy -= kick * 0.012;
          } else if (atkP>0){
            /* wire / hack sweep */
            lean += pulse * 12;
            rot += pulse * 0.11 * (p.atkSide || 1);
            dx += Math.cos(p.atkDir || 0) * Math.max(0, pulse) * 8;
          }
          lean += 16 * K.dash + 13 * K.lunge - 9 * K.hurt +
            6.5 * K.weak * (1 - mk * 0.55);      /* weak: hunched slump */
          rot += (p.turnT || 0) * 0.06 + K.weak * 0.02 * (1 - mk);
          sx += 0.045 * K.dash + 0.035 * K.lunge + 0.02 * K.hurt +
            0.016 * K.weak;
          sy += -0.032 * K.dash - 0.026 * K.lunge - 0.02 * K.hurt -
            0.038 * K.weak + 0.02 * K.berserk;
          /* hurt shove travels away from the hit source, then settles */
          dx -= Math.cos(p.hurtAng || 0) * 6.5 * K.hurt;
          dy -= Math.sin(p.hurtAng || 0) * 3.2 * K.hurt;
          dy += 2.2 * K.weak;                    /* weak sinks lower */
          if (K.berserk > 0.01){
            lean += Math.sin(t*13) * 2 * K.berserk;
            rot += Math.sin(t*11) * 0.016 * K.berserk;
          }
          /* frame = 8-direction facing: attack direction wins while
             attacking, then movement; idle keeps the last facing */
          if (atkP > 0 && kind) p.dirAng = p.atkDir;
          else if (p.dashTime > 0) p.dirAng = Math.atan2(p.dashDy, p.dashDx);
          else if (p.lungeT > 0) p.dirAng = Math.atan2(p.lungeDy, p.lungeDx);
          else if (p.moving) p.dirAng = p.moveAng;
          if (p.dirAng == null) p.dirAng = Math.PI/2;
          var frame = dirIndex(p.dirAng);
          _poseCore = { dx:dx, dy:dy, frame:frame, dirAng:p.dirAng,
            atkP:atkP, q:q, pulse:pulse, hh:K.hh,
            moveK:K.move, dashK:K.dash, lungeK:K.lunge, hurtK:K.hurt,
            weakK:K.weak, berserkK:K.berserk,
            phase:null,
            opts:{ face:1, lean:lean * Math.cos(p.dirAng), rot:rot, sx:sx, sy:sy } };
        }
        return { hx:x + _poseCore.dx, feetY:feetY + _poseCore.dy,
          frame:_poseCore.frame, phase:_poseCore.phase, opts:_poseCore.opts,
          dirAng:_poseCore.dirAng, atkP:_poseCore.atkP, q:_poseCore.q,
          pulse:_poseCore.pulse, hh:_poseCore.hh,
          moveK:_poseCore.moveK, dashK:_poseCore.dashK,
          lungeK:_poseCore.lungeK, hurtK:_poseCore.hurtK,
          weakK:_poseCore.weakK, berserkK:_poseCore.berserkK };
      }
      function drawHeroImage(x, feetY, height, alpha, tint, main){
        var ps = heroPose(x, feetY, height);
        var hOpts = { face:ps.opts.face, alpha:alpha, tint:tint,
          lean:ps.opts.lean, rot:ps.opts.rot, sx:ps.opts.sx, sy:ps.opts.sy,
          phase:main ? ps.phase : null, blend:!!main };
        if (main && !tint) {
          /* the original figure, digital-glitch finish: moderate RGB
             dispersion + slice bursts at rest, tearing harder in
             berserk (red/yellow), streaking cyan in slow-time */
          hOpts.glitch = p.berserk > 0 ? 1.7 : (p.sande > 0 ? 1.1 : 0.65);
          hOpts.gSeed = 7.7;
          hOpts.gCols = p.berserk > 0 ? ['#ff1744', '#fcee0a']
            : (p.sande > 0 ? ['#00e5ee', '#fcee0a'] : null);
        }
        return drawSheet(ctx, 'hero-' + p.cls.id, ps.frame, ps.hx, ps.feetY, height, hOpts);
      }
      /* berserk red eyes: glow points come from the CURRENT 8-direction
         frame's measured eye anchor (same heroPose frame the body was
         just stamped with, same lean/rot/bob transform), so turning
         swaps the eyes in the same instant as the sprite — no lag, no
         leftover glow at the old facing. Front = both eyes, profile /
         diagonal = the one eye the art shows, back = no eyes (the red
         silhouette tint + ground ring carry the berserk read). */
      function drawBerserkEyes(height){
        if (p.berserk<=0 || G.state==='over') return;
        var ps = heroPose(p.x, p.y+4, height);
        var sh = SHEETS['hero-' + p.cls.id];
        var anch = (sh && sh.frames) ? sh.anchors[ps.frame] : null;
        var count = anch ? (anch[6] != null ? anch[6] : 2) : 2;
        if (!count) return; /* back turned: rim tint only, no floating eyes */
        var total = berserkTime();
        var fade = clamp(Math.min((total-p.berserk)/0.35, p.berserk/0.6), 0, 1);
        if (fade<=0) return;
        var ex, ey, eyeSep = height * 0.09;
        if (anch){
          /* measured per-frame eye anchor, run through the exact same
             transform drawSheet applies: torso/feet pin, uniform figure
             scale, lean shear, hip rotation */
          var cellH = height / sh.fig, cellW = cellH * sh.fw / sh.fh;
          var fs = sh.fig / anch[2];
          var w = cellW * fs * ps.opts.sx, h = cellH * fs * ps.opts.sy;
          var lx = (anch[3] - anch[0]) * w;
          var ly = -(anch[1] - anch[4]) * h;
          lx += ps.opts.lean * (anch[1] - anch[4]);       /* shear */
          var hip = h * anch[1] * 0.55;
          var cr = Math.cos(ps.opts.rot), sr = Math.sin(ps.opts.rot);
          ex = ps.hx + lx * cr - (ly + hip) * sr;
          ey = ps.feetY + lx * sr + (ly + hip) * cr - hip;
          eyeSep = (anch[5] || 0) * w;
        } else {
          ex = ps.hx; ey = ps.feetY - height * 0.42; eyeSep = height * 0.085;
        }
        var pulse = 0.78 + Math.sin(t*14)*0.22;
        var a = fade*pulse;
        /* eye points for this facing: pair around the anchor, or the
           single measured eye; streak flares outward from the face */
        var eyes = count === 2
          ? [{ x:ex - eyeSep, y:ey, side:-1 }, { x:ex + eyeSep, y:ey, side:1 }]
          : [{ x:ex, y:ey, side:(ps.frame >= 1 && ps.frame <= 3) ? -1 : 1 }];
        /* light trail behind the eyes, opposite the move direction */
        var tAng = (p.moving || p.dashTime>0)
          ? (p.dashTime>0 ? Math.atan2(p.dashDy,p.dashDx) : p.moveAng)
          : DIR_ANG[ps.frame];
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        eyes.forEach(function(eye){
          for (var i=4;i>=1;i--){
            var tx = eye.x - Math.cos(tAng)*i*6, ty = eye.y - Math.sin(tAng)*i*3.5;
            ctx.globalAlpha = a*0.26*(1-i/5);
            ctx.fillStyle = '#ff1744';
            ctx.beginPath(); ctx.arc(tx, ty, 3.1-i*0.42, 0, 6.2832); ctx.fill();
          }
        });
        /* red light through the lenses: both lenses light as one scan
           bar, same sunglasses on every class */
        if (count === 2){
          ctx.globalAlpha = a * 0.9; ctx.fillStyle = '#ff1744';
          ctx.fillRect(Math.round(eyes[0].x - 7), Math.round(ey - 1.5),
            Math.round(eyes[1].x - eyes[0].x + 14), 3);
          ctx.globalAlpha = a; ctx.fillStyle = '#ffe9e9';
          ctx.fillRect(Math.round(eyes[0].x - 7), Math.round(ey - 0.5),
            Math.round(eyes[1].x - eyes[0].x + 14), 1);
        }
        eyes.forEach(function(eye){
          var R = 8*pulse+4;
          var grad = ctx.createRadialGradient(eye.x,eye.y,0,eye.x,eye.y,R);
          grad.addColorStop(0,'rgba(255,60,60,'+(0.95*a)+')');
          grad.addColorStop(0.35,'rgba(255,23,68,'+(0.55*a)+')');
          grad.addColorStop(1,'rgba(255,23,68,0)');
          ctx.globalAlpha = 1; ctx.fillStyle = grad;
          ctx.beginPath(); ctx.arc(eye.x,eye.y,R,0,6.2832); ctx.fill();
          /* horizontal flare streak pointing out of the face side */
          ctx.globalAlpha = a*0.85; ctx.fillStyle = '#ff3b30';
          ctx.fillRect(Math.round(eye.side > 0 ? eye.x : eye.x - 11),
            Math.round(eye.y - 1), 11, 2);
          ctx.globalAlpha = a; ctx.fillStyle = '#ffe9e9';
          ctx.beginPath(); ctx.arc(eye.x,eye.y,2.3,0,6.2832); ctx.fill();
        });
        ctx.restore();
      }
      function heroArtReady(){
        return sheetReady('hero-' + p.cls.id);
      }
      /* hero marker: class-colour ground light + direction cone/arrow.
         Stamped under the fx and again on top, so the hero is findable
         in any crowd; the ring flashes red while hurt. */
      /* foot-ring representative colours, matching each class's holo
         ring in the approved art: samurai yellow / netrunner cyan /
         merc orange (the merc class colour stays red elsewhere) */
      var RING_COL = { samurai:'#fcee0a', netrunner:'#00e5ee', merc:'#ff7a1a' };
      function drawHeroMarker(alpha, scaleM){
        /* transparent tech halo: glass disc, segmented rotating arcs,
           scan sweep and corner brackets in class colour + white.
           This is the visual anchor of the whole screen — enemies use
           faction rims + red rings, only you get the glass tech ring. */
        var col = (p.hurtT > 0.16 && Math.sin(t * 40) > -0.2)
          ? '#ff1744' : (RING_COL[p.cls.id] || p.cls.color);
        var dirM = (p.atkAnim > 0 && p.atkKind) ? (p.atkDir || 0)
          : (p.dirAng != null ? p.dirAng : p.moveAng);
        var pulseM = 1 + Math.sin(t * 5) * 0.04;
        var rxM = 34 * scaleM * pulseM, ryM = rxM * 0.42;
        var cxM = p.x, cyM = p.y + 5;
        ctx.save();
        /* glass disc: radial gradient, transparent centre */
        var grad = ctx.createRadialGradient(cxM, cyM, 2, cxM, cyM, rxM * 1.25);
        grad.addColorStop(0, 'rgba(255,255,255,' + (0.05 * alpha) + ')');
        grad.addColorStop(0.55, 'rgba(10,20,28,' + (0.10 * alpha) + ')');
        grad.addColorStop(0.85, 'rgba(255,255,255,' + (0.13 * alpha) + ')');
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.ellipse(cxM, cyM, rxM * 1.25, ryM * 1.25, 0, 0, Math.PI * 2);
        ctx.fill();
        /* direction light cone, translucent */
        ctx.globalAlpha = alpha * 0.20; ctx.fillStyle = col;
        ctx.beginPath();
        ctx.moveTo(cxM, cyM);
        ctx.ellipse(cxM, cyM, rxM * 1.9, ryM * 1.9, 0, dirM - 0.38, dirM + 0.38);
        ctx.closePath(); ctx.fill();
        /* scan sweep rotating inside the ring */
        var sweepA = REDUCED ? dirM : t * 2.4;
        ctx.globalAlpha = alpha * 0.30; ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.moveTo(cxM, cyM);
        ctx.ellipse(cxM, cyM, rxM * 0.94, ryM * 0.94, 0, sweepA - 0.5, sweepA);
        ctx.closePath(); ctx.fill();
        ctx.restore();
        /* outer segmented arcs (3, rotating) */
        for (var seg = 0; seg < 3; seg++){
          var segA = (REDUCED ? 0 : t * 1.15) + seg * Math.PI * 2 / 3;
          ctx.save();
          ctx.globalAlpha = alpha * 0.95;
          ctx.strokeStyle = seg === 0 ? '#ffffff' : col;
          ctx.lineWidth = 3.6 * scaleM;
          ctx.beginPath();
          ctx.ellipse(cxM, cyM, rxM, ryM, 0, segA, segA + Math.PI * 0.52);
          ctx.stroke();
          ctx.restore();
        }
        /* inner thin ring + counter-rotating dashed ring */
        ctx.save();
        ctx.globalAlpha = alpha * 0.75; ctx.strokeStyle = col; ctx.lineWidth = 1.8 * scaleM;
        ctx.beginPath(); ctx.ellipse(cxM, cyM, rxM * 0.72, ryM * 0.72, 0, 0, Math.PI * 2); ctx.stroke();
        ctx.globalAlpha = alpha * 0.85; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2.4 * scaleM;
        ctx.setLineDash([7, 9]);
        ctx.lineDashOffset = REDUCED ? 0 : -t * 26;
        ctx.beginPath(); ctx.ellipse(cxM, cyM, rxM * 0.86, ryM * 0.86, 0, 0, Math.PI * 2); ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
        /* corner brackets slowly orbiting */
        for (var cb2 = 0; cb2 < 4; cb2++){
          var cba = (REDUCED ? 0.78 : t * 0.55) + cb2 * Math.PI / 2 + Math.PI / 4;
          var cbx = cxM + Math.cos(cba) * rxM * 1.14;
          var cby = cyM + Math.sin(cba) * ryM * 1.14;
          ctx.save();
          ctx.translate(cbx, cby); ctx.rotate(cba);
          ctx.globalAlpha = alpha * 0.95; ctx.fillStyle = col;
          ctx.fillRect(-1.5, -8 * scaleM, 3, 8 * scaleM);
          ctx.fillRect(-8 * scaleM, -1.5, 8 * scaleM, 3);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(-1.5, -1.5, 3, 3);
          ctx.restore();
        }
        /* tick marks on the ring */
        for (var tk = 0; tk < 8; tk++){
          var ta2 = tk / 8 * Math.PI * 2 + (REDUCED ? 0 : t * 0.8);
          pxRect(ctx, cxM + Math.cos(ta2) * rxM - 2,
            cyM + Math.sin(ta2) * ryM - 2, 4, 4,
            tk % 2 ? col : '#ffffff');
        }
        /* direction chevron: translucent glass arrow, white tip */
        var axM = cxM + Math.cos(dirM) * (rxM + 13 * scaleM);
        var ayM = cyM + Math.sin(dirM) * (ryM + 10 * scaleM);
        ctx.save();
        ctx.translate(axM, ayM); ctx.rotate(dirM);
        ctx.globalAlpha = alpha * 0.92;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.moveTo(13 * scaleM, 0); ctx.lineTo(-7 * scaleM, -10 * scaleM);
        ctx.lineTo(-2.5 * scaleM, 0); ctx.lineTo(-7 * scaleM, 10 * scaleM);
        ctx.closePath(); ctx.fill();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.moveTo(13 * scaleM, 0); ctx.lineTo(2 * scaleM, -3.4 * scaleM);
        ctx.lineTo(5 * scaleM, 0); ctx.lineTo(2 * scaleM, 3.4 * scaleM);
        ctx.closePath(); ctx.fill();
        ctx.restore();
      }
      /* hurt source indicator: red arc + chevrons stepping toward
         whoever hit you, on the top layer where nothing covers it */
      function drawHurtDirection(){
        if ((p.hurtDirT || 0) <= 0 || G.state === 'over') return;
        var aH = clamp(p.hurtDirT / 0.9, 0, 1);
        var blink = Math.sin(t * 34) > -0.35 ? 1 : 0.35;
        ctx.save();
        ctx.translate(p.x, p.y - 16); ctx.rotate(p.hurtAng || 0);
        ctx.globalAlpha = 0.8 * aH * blink;
        ctx.strokeStyle = '#ff1744'; ctx.lineWidth = 7;
        ctx.beginPath(); ctx.arc(0, 0, 54, -0.62, 0.62); ctx.stroke();
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(0, 0, 54, -0.62, 0.62); ctx.stroke();
        for (var ci3 = 0; ci3 < 3; ci3++){
          var cxH = 42 + ci3 * 16, sH = 12 - ci3 * 2;
          ctx.globalAlpha = aH * blink * (1 - ci3 * 0.24);
          ctx.fillStyle = '#05070a';
          ctx.beginPath();
          ctx.moveTo(cxH + sH + 3, 0); ctx.lineTo(cxH - 4, -sH - 3);
          ctx.lineTo(cxH + 1, 0); ctx.lineTo(cxH - 4, sH + 3);
          ctx.closePath(); ctx.fill();
          ctx.fillStyle = ci3 === 0 ? '#ffffff' : '#ff1744';
          ctx.beginPath();
          ctx.moveTo(cxH + sH, 0); ctx.lineTo(cxH - 2, -sH);
          ctx.lineTo(cxH + 2, 0); ctx.lineTo(cxH - 2, sH);
          ctx.closePath(); ctx.fill();
        }
        ctx.restore();
      }
      function drawPlayer() {
        /* Sandevistan speed lines: pixel streaks rushing past the player */
        if (p.sande > 0 && G.state !== 'over') {
          var sAng = Math.atan2(p.dashDy, p.dashDx);
          var sFade = clamp(p.sande / sandeTime(), 0, 1);
          ctx.save();
          for (var sli = 0; sli < 9; sli++) {
            var seedT = Math.floor(t * 26);
            var lx = p.x + (hash2(sli, seedT) - 0.5) * (W * 0.92);
            var ly = p.y - 24 + (hash2(seedT, sli + 40) - 0.5) * (H * 0.8);
            if (Math.abs(lx - p.x) < 46 && Math.abs(ly - p.y) < 46) continue;
            var llen = 26 + hash2(sli + 9, seedT) * 54;
            ctx.globalAlpha = (0.16 + hash2(sli, seedT + 3) * 0.4) * (0.35 + sFade * 0.65);
            ctx.fillStyle = sli % 4 === 0 ? '#fcee0a' : (sli % 3 === 0 ? '#ffffff' : '#00c8d8');
            for (var lseg = 0; lseg < 6; lseg++) {
              var lf = lseg / 9;
              ctx.fillRect(pxSnap(lx - Math.cos(sAng) * llen * lf) - 2,
                pxSnap(ly - Math.sin(sAng) * llen * lf) - 2, 5, 4);
            }
          }
          ctx.restore();
          /* light trail streaming off the body */
          for (var lti = 7; lti >= 1; lti--) {
            ctx.save();
            ctx.globalAlpha = 0.22 * (1 - lti / 8) * (0.4 + sFade * 0.6);
            ctx.fillStyle = lti % 2 ? '#00c8d8' : '#fcee0a';
            var ltx = p.x - Math.cos(sAng) * lti * 15;
            var lty = p.y - 22 - Math.sin(sAng) * lti * 15;
            ctx.fillRect(pxSnap(ltx) - 13, pxSnap(lty) - 3, 26, 6);
            ctx.fillRect(pxSnap(ltx) - 3, pxSnap(lty) - 11, 6, 22);
            ctx.restore();
          }
        }
        /* afterimage chain: each ghost is RGB-split (cyan / magenta / core),
           older ghosts smaller and more transparent — David-style, original */
        for (var ti = 0; ti < p.trail.length; ti++) {
          var tr = p.trail[ti];
          var trFrac = clamp(tr.life / tr.maxLife, 0, 1);
          var trAlpha = Math.pow(trFrac, 1.25);
          var perpX = -Math.sin(tr.ang || 0), perpY = Math.cos(tr.ang || 0);
          var split = 2 + (1 - trFrac) * 5;
          var gScale = (tr.s || 1.2) * (0.92 + trFrac * 0.08);
          if (heroArtReady()){
            var gh = 56 * (tr.s||1.2) / 1.2;
            var gFrame = tr.dir != null ? tr.dir : dirIndex(tr.ang || 0);
            function ghost(gx, gy, ga, gt){
              drawSheet(ctx,'hero-'+p.cls.id,gFrame,gx,gy,gh,
                {face:1,alpha:ga,tint:gt,lean:10});
            }
            if (tr.kind === 'berserk') {
              ghost(tr.x+perpX*split,tr.y+perpY*split+4,trAlpha*0.5,'#ff1744');
              ghost(tr.x-perpX*split,tr.y-perpY*split+4,trAlpha*0.5,'#fcee0a');
            } else {
              ghost(tr.x+perpX*split,tr.y+perpY*split+4,trAlpha*0.56,'#00c8d8');
              ghost(tr.x-perpX*split,tr.y-perpY*split+4,trAlpha*0.42,'#ff2e88');
              if (crowdLoad() < 2) ghost(tr.x,tr.y+4,trAlpha*0.26,'#ececea');
            }
          } else if (tr.kind === 'berserk') {
            drawCharacter(ctx, p.cls.id, { x:tr.x + perpX * split, y:tr.y + perpY * split,
              s:gScale, face:tr.face, walk:tr.walk, moving:true, atk:0, t:t,
              alpha:trAlpha * 0.5, ghost:'#ff1744' });
            drawCharacter(ctx, p.cls.id, { x:tr.x - perpX * split, y:tr.y - perpY * split,
              s:gScale, face:tr.face, walk:tr.walk, moving:true, atk:0, t:t,
              alpha:trAlpha * 0.5, ghost:'#fcee0a' });
          } else {
            drawCharacter(ctx, p.cls.id, { x:tr.x + perpX * split, y:tr.y + perpY * split,
              s:gScale, face:tr.face, walk:tr.walk, moving:true, atk:0, t:t,
              alpha:trAlpha * 0.56, ghost:'#00c8d8' });
            drawCharacter(ctx, p.cls.id, { x:tr.x - perpX * split, y:tr.y - perpY * split,
              s:gScale, face:tr.face, walk:tr.walk, moving:true, atk:0, t:t,
              alpha:trAlpha * 0.42, ghost:'#ff2e88' });
            drawCharacter(ctx, p.cls.id, { x:tr.x, y:tr.y, s:gScale, face:tr.face,
              walk:tr.walk, moving:true, atk:0, t:t,
              alpha:trAlpha * 0.26, ghost:'#ececea' });
            /* glitch bars slicing through the ghost */
            ctx.save();
            ctx.globalAlpha = trAlpha * 0.7;
            ctx.fillStyle = ti % 2 ? '#00c8d8' : '#fcee0a';
            ctx.fillRect(pxSnap(tr.x - 19), pxSnap(tr.y - 38 + (ti % 3) * 13), 38, 3);
            ctx.restore();
          }
        }
        if (G.state === 'over') return;
        drawHeroMarker(0.85, 0.96);
        /* passive tiers: shield field / heart pulse / overclock aura /
           speed streaks — awakening forms are unmistakable */
        var shLvD = skillLv('shield'), htLvD = skillLv('heart'),
            ocLvD = skillLv('overclock'), spLvD = skillLv('speed'),
            rgLvD = skillLv('range');
        if (rgLvD >= 3) {
          /* coverage ring: your expanded reach, marked on the street */
          var covR = rng(118) * (1 + Math.sin(t * 3.2) * 0.02);
          pxEllipse(ctx, p.x, p.y + 3, covR, covR * 0.42,
            skillFxColor('range', rgLvD), 3, rgLvD >= 5 ? 0.5 : 0.32, 14);
          if (rgLvD >= 5)
            pxEllipse(ctx, p.x, p.y + 3, covR * 0.78, covR * 0.33,
              '#fcee0a', 3, 0.4, 16);
        }
        var foLvD = skillLv('fortress');
        if (foLvD > 0 && fortressK() > 0.08) {
          /* 不動如山: orange-grey hex field fills as you hold still */
          var foK = fortressK(), foR = 34 + foK * 10;
          ctx.save();
          ctx.globalAlpha = 0.16 + foK * 0.3; ctx.fillStyle = '#ff7a1a';
          ctx.beginPath();
          for (var fhx = 0; fhx < 6; fhx++){
            var fha = fhx / 6 * Math.PI * 2 + Math.PI / 6;
            var fhX = p.x + Math.cos(fha) * foR, fhY = p.y + 4 + Math.sin(fha) * foR * 0.42;
            if (fhx === 0) ctx.moveTo(fhX, fhY); else ctx.lineTo(fhX, fhY);
          }
          ctx.closePath(); ctx.fill();
          ctx.globalAlpha = 0.5 + foK * 0.5; ctx.strokeStyle = foK >= 1 ? '#fcee0a' : '#c9cbce';
          ctx.lineWidth = 3; ctx.stroke();
          ctx.restore();
        }
        if (skillLv('backup') > 0 && !p.backupUsed) {
          var bkBob = Math.sin(t * 4) * 3;
          pxRect(ctx, p.x - 6, p.y - 84 + bkBob, 12, 12, '#0a2e3a');
          pxRect(ctx, p.x - 4, p.y - 82 + bkBob, 8, 8, '#ffffff');
          pxRect(ctx, p.x - 1.5, p.y - 79.5 + bkBob, 3, 3, '#00e5ee');
        }
        var brLvD = skillLv('bloodrage');
        if (brLvD >= 3) {
          var brKD = 1 - clamp(p.hp / Math.max(1, p.maxHp), 0, 1);
          if (brKD > 0.25)
            pxEllipse(ctx, p.x, p.y - 16, 20 + brKD * 12, 26 + brKD * 14,
              '#ff1744', 4, 0.25 + brKD * 0.55, 11);
        }
        if (ocLvD >= 3) {
          var ocPulse = 1 + Math.sin(t * 11) * 0.08;
          pxEllipse(ctx, p.x, p.y + 3, 22 * ocPulse, 9 * ocPulse,
            skillFxColor('overclock', ocLvD), 4, ocLvD>=5 ? 0.8 : 0.45, 9);
          if (ocLvD >= 5)
            pxEllipse(ctx, p.x, p.y - 16, 20 * ocPulse, 24 * ocPulse,
              '#ff003c', 3, 0.35, 11);
        }
        if (htLvD >= 3) {
          var beat = Math.pow(Math.max(0, Math.sin(t * 4.6)), 3);
          pxEllipse(ctx, p.x, p.y - 17, 12 + beat * 10, 15 + beat * 12,
            skillFxColor('heart', htLvD), 4, 0.25 + beat * 0.5, 12);
          if (htLvD >= 5)
            pxEllipse(ctx, p.x, p.y - 17, 17 + beat * 16, 21 + beat * 17,
              '#fcee0a', 3, 0.18 + beat * 0.4, 10);
          pxRect(ctx, p.x - 3, p.y - 31, 7, 7, '#ff003c');
          pxRect(ctx, p.x - 1, p.y - 29, 3, 3, '#ffffff');
        }
        if (spLvD >= 3 && p.moving && G.state !== 'over') {
          for (var sst = 0; sst < (spLvD>=5 ? 6 : 4); sst++) {
            var ssOff = (sst - 2) * 9;
            var ssLen = 16 + hash2(sst, Math.floor(t * 18)) * 22;
            ctx.save();
            ctx.globalAlpha = spLvD>=5 ? 0.75 : 0.5;
            ctx.fillStyle = sst % 2 ? '#ffffff' : skillFxColor('speed', spLvD);
            for (var sseg = 0; sseg < 5; sseg++) {
              var ssf = sseg / 5;
              ctx.fillRect(pxSnap(p.x - Math.cos(p.moveAng) * (20 + ssLen * ssf)
                  - Math.sin(p.moveAng) * ssOff) - 2,
                pxSnap(p.y - 20 - Math.sin(p.moveAng) * (20 + ssLen * ssf)
                  + Math.cos(p.moveAng) * ssOff) - 2, 5, 4);
            }
            ctx.restore();
          }
        }
        var fwLvD = skillLv('firewall');
        if (fwLvD > 0 && G.state !== 'over') {
          /* anti-intrusion aura: green code-rain dome at the true reflect
             radius. Awakening (Lv5) turns black-green-red: black core
             ring + dark dome tint, red outer ring + red code columns.
             Enemy red telegraphs still draw above it. */
          var fwR = firewallRange(fwLvD);
          var fwEvo = fwLvD >= 5;
          var fwFlash = clamp((G.firewallFlash || 0) / 0.22, 0, 1);
          var fwPulse = 1 + Math.sin(t * 3.4) * 0.015 + fwFlash * 0.05;
          var fwRx = fwR * fwPulse, fwRy = fwR * 0.82 * fwPulse;
          ctx.save();
          ctx.globalAlpha = (fwEvo ? 0.16 : 0.05) + fwFlash * 0.10;
          ctx.fillStyle = fwEvo ? '#02140a' : '#00ff41';
          ctx.beginPath();
          ctx.ellipse(p.x, p.y - 18, fwRx, fwRy, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
          /* code rain: glyph columns falling inside the dome, clipped to
             the ellipse; seeded per column (no random flicker), bright
             head glyph with a fading trail above it */
          ctx.save();
          ctx.beginPath();
          ctx.ellipse(p.x, p.y - 18, fwRx, fwRy, 0, 0, Math.PI * 2);
          ctx.clip();
          ctx.font = '13px "DotGothic16",monospace';
          ctx.textAlign = 'center';
          var fwGlyphs = '01アイウエオカキクケコサシスセソタチツテト<>/|=+*#$';
          var fwStep = perf.level === 0 ? 24 : (fwLvD >= 3 ? 15 : 18);
          var fwTrail = perf.level === 0 ? 4 : (fwLvD >= 3 ? 7 : 5);
          var fwCols = Math.floor(fwRx * 2 / fwStep);
          for (var fwc = 0; fwc <= fwCols; fwc++) {
            var fwDx = -fwRx + fwc * fwStep + fwStep / 2;
            var fwK = fwDx / fwRx;
            if (fwK <= -1 || fwK >= 1) continue;
            var fwHy = fwRy * Math.sqrt(1 - fwK * fwK);
            var fwSeed = hash2(fwc * 7 + 13, 91);
            var fwRed = fwEvo && fwSeed > 0.76;
            var fwSpan = fwHy * 2 + fwTrail * 14;
            var fwHead = REDUCED ? fwSeed * fwSpan
              : (t * (52 + fwSeed * 68) + fwSeed * fwSpan) % fwSpan;
            for (var fwg = 0; fwg < fwTrail; fwg++) {
              var fwGy = p.y - 18 - fwHy + fwHead - fwg * 14;
              if (fwGy < p.y - 18 - fwHy - 6 || fwGy > p.y - 18 + fwHy + 12) continue;
              var fwFade = 1 - fwg / fwTrail;
              ctx.globalAlpha = (fwg === 0 ? 0.85 : 0.14 + fwFade * 0.42)
                * (0.75 + fwFlash * 0.45);
              ctx.fillStyle = fwRed
                ? (fwg === 0 ? '#ffd7de' : '#ff1744')
                : (fwg === 0 ? '#eaffea' : (fwg < 3 ? '#00ff41' : '#0a8a3c'));
              ctx.fillText(fwGlyphs.charAt(Math.floor(
                hash2(fwc * 31 + fwg * 7,
                  Math.floor((REDUCED ? 0 : t * 6) + fwSeed * 40))
                * fwGlyphs.length) % fwGlyphs.length), p.x + fwDx, fwGy);
            }
          }
          ctx.restore();
          pxEllipse(ctx, p.x, p.y - 18, fwRx, fwRy,
            skillFxColor('firewall', fwLvD), 4 + fwFlash * 4,
            0.42 + fwFlash * 0.5, 8);
          if (fwLvD >= 3)
            pxEllipse(ctx, p.x, p.y - 18, fwR * 0.88 * fwPulse, fwR * 0.72 * fwPulse,
              fwEvo ? '#0a0a0c' : '#065f2a', 5, 0.55 + fwFlash * 0.4, 11);
          if (fwEvo) {
            pxEllipse(ctx, p.x, p.y - 18, fwR * 1.03 * fwPulse, fwR * 0.845 * fwPulse,
              '#0a0a0c', 5, 0.6 + fwFlash * 0.4, 12);
            pxEllipse(ctx, p.x, p.y - 18, fwR * 1.06 * fwPulse, fwR * 0.87 * fwPulse,
              '#ff003c', 4, 0.5 + fwFlash * 0.4, 13);
          }
          /* rim studs are the reflect-charge pips: bright = charge ready,
             dark = spent, so a dry aura reads at a glance */
          var fwStuds = firewallCharges(fwLvD);
          var fwReady = G.firewallCharges == null ? fwStuds : G.firewallCharges;
          for (var fst = 0; fst < fwStuds; fst++) {
            var fsa = t * 0.9 + fst / fwStuds * Math.PI * 2;
            pxRect(ctx, p.x + Math.cos(fsa) * fwR * fwPulse - 4,
              p.y - 18 + Math.sin(fsa) * fwR * 0.82 * fwPulse - 4, 9, 9,
              fst < fwReady ? (fst % 2 ? '#ffffff'
                                : (fwEvo && fst % 3 === 2 ? '#ff1744'
                                   : skillFxColor('firewall', fwLvD)))
                            : (fwEvo ? 'rgba(40,4,10,.9)' : 'rgba(6,61,22,.85)'));
          }
        }
        if (p.shield > 0.5) {
          if (shLvD >= 5) {
            pxEllipse(ctx, p.x, p.y - 17, 20, 25, '#00c8d8', 4, 0.55, 10);
            pxEllipse(ctx, p.x, p.y - 17, 16, 21, '#fcee0a', 4, 0.5, 12);
            for (var sht = 0; sht < 8; sht++) {
              var sha = t * 2.6 + sht / 8 * Math.PI * 2;
              pxRect(ctx, p.x + Math.cos(sha) * 27 - 3,
                p.y - 24 + Math.sin(sha) * 34 - 3, 6, 6,
                sht % 2 ? '#fcee0a' : '#00c8d8');
            }
          } else if (shLvD >= 3) {
            pxEllipse(ctx, p.x, p.y - 17, 18, 22, '#00c8d8', 4, 0.5, 10);
            pxEllipse(ctx, p.x, p.y - 17, 14, 18, '#a8e6ee', 3, 0.4, 12);
            for (var sht2 = 0; sht2 < 6; sht2++) {
              var sha2 = t * 2.2 + sht2 / 6 * Math.PI * 2;
              pxRect(ctx, p.x + Math.cos(sha2) * 24 - 2,
                p.y - 24 + Math.sin(sha2) * 30 - 2, 5, 5, '#00c8d8');
            }
          } else {
            pxEllipse(ctx, p.x, p.y - 17, 16, 21, '#3fa7bd', 4, 0.4, 14);
          }
        }
        if (p.sande > 0)
          pxEllipse(ctx, p.x, p.y + 3, 20, 8, '#00c8d8', 5, 0.75, 10);
        if (p.berserk > 0) {
          pxEllipse(ctx, p.x, p.y + 3, 22, 9, '#ff1744', 5, 0.85, 10);
          pxEllipse(ctx, p.x, p.y + 3, 16, 7, '#fcee0a', 4, 0.7, 12);
        }
        if (heroArtReady()){
          var hh = heroPose(p.x, p.y + 4, 56).hh;
          /* hair / coat-tail drag: two fading silhouettes trailing the
             move direction while running, dashing or mid-attack */
          if (perf.level>=1 && crowdLoad()<2 && p.lungeT<=0 && (p.moving || p.dashTime>0 || p.atkAnim>0)){
            var dragA = p.dashTime>0 ? Math.atan2(p.dashDy,p.dashDx) : p.moveAng;
            drawHeroImage(p.x-Math.cos(dragA)*15, p.y+4-Math.sin(dragA)*7, hh, 0.10, p.cls.color);
            drawHeroImage(p.x-Math.cos(dragA)*8, p.y+4-Math.sin(dragA)*4, hh, 0.17, p.cls.color);
          }
          if (p.sande > 0) drawHeroImage(p.x - p.face*7, p.y + 4, hh, 0.4, '#00c8d8');
          drawHeroImage(p.x, p.y + 4, hh * 1.04, 0.32, p.cls.color);
          /* body itself is stamped once by drawHeroTop, above all fx */
          if (p.berserk > 0){
            var bpulse = 0.24 + Math.sin(t*10)*0.14;
            drawHeroImage(p.x, p.y + 4, hh*1.06, bpulse*0.8, '#ff1744');
            drawHeroImage(p.x, p.y + 4, hh, bpulse, '#ff1744');
          }
        } else {
          drawCharacter(ctx, p.cls.id, { x:p.x, y:p.y + 4, hero:true,
            s:p.berserk > 0 ? 1.12 : (p.weak > 0 ? 0.94 : 1.0),
            face:p.face, walk:p.walkPhase,
            moving:p.moving, atk:p.atkAnim > 0 ? clamp(p.atkAnim / (p.atkDur || 0.26), 0, 1) : 0,
            atkKind:p.atkKind, atkSide:p.atkSide, atkDir:p.atkDir, recoil:p.recoil, t:t,
            berserk:p.berserk > 0, weak:p.weak > 0 && p.berserk <= 0, sande:p.sande > 0, hurt:p.hurtT || 0, turn:p.turnT || 0 });
        }
      }
      /* FINAL HERO LAYER: after bullets / fx / particles / damage numbers,
         the body + ring + head marker are stamped once more on very top, so
         no skill effect can ever cover the player. topOnly skips the faint
         aura ghosts so nothing doubles up. */
      function drawHeroTop() {
        if (G.state === 'over') return;
        var sHero = (p._poseK ? p._poseK.hh : 56) / 56;
        drawHeroMarker(1, 1.02);
        if (heroArtReady()){
          var hh2 = heroPose(p.x, p.y + 4, 56).hh;
          /* held weapon: the SD body is weaponless, this single layer is
             pinned to the hand anchor of the current 8-direction frame,
             rides the walk bob, sweeps with the slash arc / aims with
             the bullet direction and kicks back on recoil. Facing up it
             goes behind the body; attacking it always comes forward. */
          var ps2 = heroPose(p.x, p.y + 4, hh2);
          var styleId = p.weaponStyle || chosenStyle(p.cls.id).id;
          var atkP2 = ps2.atkP, q2 = ps2.q;
          var isSlash2 = p.atkKind === 'slash' || p.atkKind === 'slashHeavy' ||
            p.atkKind === 'iaido' || p.atkKind === 'mantis';
          var attacking = atkP2 > 0 && (isSlash2 || p.atkKind === 'gun');
          var behind = !attacking && (ps2.frame === 3 || ps2.frame === 4 || ps2.frame === 5);
          function drawHeldWeapon(){
            /* animation helpers: every weapon motion is eased, the hand
               travels with the weapon, and recovery blends back into the
               idle pose instead of snapping to it */
            function sstep(a, b, x){
              var u = clamp((x - a) / (b - a), 0, 1);
              return u * u * (3 - 2 * u);
            }
            var gp = gripPoint(p.cls.id, ps2.frame, ps2.hx, ps2.feetY, hh2);
            /* grip rides the SAME lean shear + hip rotation drawSheet
               applies to the body, so the hand never drifts off the
               sprite hand mid-dash / mid-swing / while hurt */
            var glx = gp.x - ps2.hx, gly = gp.y - ps2.feetY;
            glx -= ps2.opts.lean / Math.max(1, hh2) * gly;
            var gHip = -hh2 * 0.42;
            var gCr = Math.cos(ps2.opts.rot), gSr = Math.sin(ps2.opts.rot);
            var grx = glx * gCr - (gly - gHip) * gSr;
            var gry = glx * gSr + (gly - gHip) * gCr + gHip;
            /* smooth the grip offset across 8-direction frame swaps
               (measured hand anchors jump up to 8px between frames) */
            var gSm = p._gripSm;
            if (!gSm || t < gSm.t - 0.001)
              gSm = p._gripSm = { x:grx, y:gry, t:t };
            var gdt = clamp(t - gSm.t, 0, 0.05); gSm.t = t;
            var gRate = attacking ? 42 : 17;
            var gK = 1 - Math.exp(-gRate * gdt);
            gSm.x += (grx - gSm.x) * gK;
            gSm.y += (gry - gSm.y) * gK;
            var gx2 = ps2.hx + gSm.x, gy2 = ps2.feetY + gSm.y;
            var len2 = weaponLen(p.cls.id, styleId, hh2);
            /* RESTING CARRY (v0.1.10): out of combat the weapon hangs
               from the hand under gravity instead of pointing out at
               facing height — blade tip down beside the leg, guns in
               low-ready with the muzzle dropped. Carry direction =
               facing pulled toward straight down (katana hangs
               steepest, shotgun heaviest, SMG lightest), so every
               facing reads as held, never floating beside the body.
               Attack recovery already blends back to idleAng, so the
               weapon settles into the carry instead of snapping. */
            var faceAng = DIR_ANG[ps2.frame];
            /* mirror reference: attack direction while attacking,
               facing at rest — stable through the whole swing/aim */
            var flipRef = attacking ? (p.atkDir || 0) : faceAng;
            var mainFlip = weaponFlipY(p.cls.id, flipRef, p.cls.id + ':main');
            var carryF = p.cls.id === 'samurai' ? 0.38
              : p.cls.id === 'merc' ? 0.62 : 0.68;
            var carryD = p.cls.id === 'samurai' ? 1.0
              : p.cls.id === 'merc' ? 0.88 : 0.80;
            var idleAng = Math.atan2(
              Math.sin(faceAng) * carryF + carryD,
              Math.cos(faceAng) * carryF);
            /* state carry: weak droops toward the ground, hurt flinches
               the weapon up, dash/lunge trail it behind the motion */
            if (ps2.weakK > 0.01)
              idleAng += ((Math.PI / 2 - idleAng + Math.PI * 3) %
                (Math.PI * 2) - Math.PI) * 0.42 * ps2.weakK;
            idleAng -= 0.24 * (ps2.hurtK || 0);
            var trailK = Math.max(ps2.dashK || 0, ps2.lungeK || 0);
            if (trailK > 0.01 && !attacking){
              var trailAng = Math.atan2(
                -(p.dashTime > 0 ? p.dashDy : p.lungeDy || 0),
                -(p.dashTime > 0 ? p.dashDx : p.lungeDx || 1));
              idleAng += ((trailAng - idleAng + Math.PI * 3) %
                (Math.PI * 2) - Math.PI) * 0.38 * trailK;
            }
            /* restBlend: 1 at rest, 0 mid-attack, easing back in over
               the recovery tail so grip/breathing never pop */
            var restBlend = attacking ? sstep(0.72, 1, q2) : 1;
            if (restBlend > 0){
              /* grip pulled in against the hip/hand and dropped a
                 touch — the weapon overlaps the body it hangs from */
              gx2 += (ps2.hx - gx2) * 0.16 * restBlend;
              gy2 += hh2 * 0.018 * restBlend +
                (2.4 * (ps2.weakK || 0) + 1.8 * (ps2.hurtK || 0)) * restBlend;
              if (p.moving){
                /* pendulum: weapon swings against the stride and
                   bobs with the step, lagging the body like weight */
                idleAng += Math.sin(p.walkPhase) * 0.10 * restBlend;
                gx2 += Math.sin(p.walkPhase) * 1.1 * restBlend;
                gy2 += Math.abs(Math.sin(p.walkPhase)) * 1.3 * restBlend;
              } else {
                /* breathing: grip rises/falls with the chest (same
                   clock as heroPose), tip sways a degree or two */
                gy2 += Math.sin(t * 2.6) * 0.8 * restBlend;
                idleAng += Math.sin(t * 1.3) * 0.028 * restBlend;
              }
            }
            var ang2 = idleAng;
            /* fist wrapped over the grip, drawn AFTER the weapon so
               the fingers visibly close around the handle — this is
               what sells "held" at combat size. Skin tone matches
               the sprite hands; grooves run across the grip axis. */
            function drawGripHand(hx3, hy3, hang, halpha, hScale, hFlip){
              if (halpha <= 0.02) return;
              var skin = p.cls.id === 'merc' ? '#eec39e' : '#f4cfa8';
              var rx = hh2 * 0.078 * (hScale || 1),
                  ry = hh2 * 0.062 * (hScale || 1);
              ctx.save();
              ctx.globalAlpha = halpha;
              ctx.translate(hx3, hy3); ctx.rotate(hang);
              ctx.scale(1, hFlip || 1); /* thumb mirrors with the weapon */
              ctx.fillStyle = '#05070a';
              ctx.beginPath(); ctx.ellipse(0, 0, rx + 1.3, ry + 1.3, 0, 0, 6.2832); ctx.fill();
              ctx.fillStyle = skin;
              ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, 0, 6.2832); ctx.fill();
              /* thumb bump on the near side */
              ctx.beginPath();
              ctx.ellipse(-rx * 0.55, -ry * 0.75, rx * 0.52, ry * 0.5, -0.5, 0, 6.2832);
              ctx.fill();
              ctx.strokeStyle = 'rgba(90,50,30,.75)'; ctx.lineWidth = 1;
              for (var fi3 = -1; fi3 <= 1; fi3++){
                ctx.beginPath();
                ctx.moveTo(fi3 * rx * 0.52, -ry * 0.82);
                ctx.lineTo(fi3 * rx * 0.52, ry * 0.82);
                ctx.stroke();
              }
              ctx.restore();
            }
            function easeOut(u){ u = clamp(u, 0, 1); return 1 - Math.pow(1 - u, 3); }
            function wrapAng(a){
              return ((a + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
            }
            function angLerp(a, b, u){ return a + wrapAng(b - a) * u; }
            /* blade offset in side-space over one swing: starts cocked
               back, SNAPS through the target early (damage lands at
               cast), relaxes in follow-through, returns to idle */
            function swingU(q, snapQ, idleU, startU, peakU){
              if (q < snapQ){
                /* ease-in-out: blade accelerates through the target and
                   decelerates into follow-through, like a real swing */
                var su = clamp(q / snapQ, 0, 1);
                var se = su < 0.5 ? 4 * su * su * su
                  : 1 - Math.pow(-2 * su + 2, 3) / 2;
                return startU + (peakU - startU) * se;
              }
              var settle = peakU - (peakU - 0.86) * sstep(snapQ, 0.62, q);
              return settle + (idleU - settle) * sstep(0.66, 1, q);
            }
            if (p.cls.id === 'samurai'){
              var side = p.atkSide || 1;
              if (styleId === 'iai' && (!attacking || q2 > 0.7)){
                /* sheath on the hip; fades back in for the resheath */
                ctx.save();
                ctx.globalAlpha = attacking ? sstep(0.7, 0.95, q2) : 1;
                drawSheath(ctx, ps2.hx - GRIP8[ps2.frame][0] * hh2 * 0.8,
                  ps2.feetY - GRIP8[ps2.frame][1] * hh2, hh2 * 0.46,
                  DIR_ANG[ps2.frame] + 2.55);
                ctx.restore();
              }
              if (attacking && isSlash2){
                var snapQ = p.atkKind === 'iaido' ? 0.50
                  : p.atkKind === 'slashHeavy' ? 0.38
                  : p.atkKind === 'mantis' ? 0.42
                  : styleId === 'dual' ? 0.35 : 0.32;
                var startU = styleId === 'odachi' ? -1.45
                  : styleId === 'dual' ? -1.10 : -1.28;
                var peakU = styleId === 'odachi' ? 1.18
                  : styleId === 'dual' ? 0.95 : 1.04;
                var idleU = side * wrapAng(idleAng - (p.atkDir || 0));
                var uNow = swingU(q2, snapQ, idleU, startU, peakU);
                ang2 = (p.atkDir || 0) + side * uNow;
                /* hand sync: grip drives toward the target as the blade
                   crosses, sweeps across the body with the arc, then
                   retracts during recovery */
                var extend = easeOut(q2 / (snapQ + 0.12)) *
                  (1 - 0.55 * sstep(0.7, 1, q2));
                var dirX = Math.cos(p.atkDir || 0), dirY = Math.sin(p.atkDir || 0);
                gx2 += dirX * hh2 * 0.13 * extend +
                  (-dirY) * side * hh2 * 0.045 * clamp(uNow, -1, 1);
                gy2 += dirY * hh2 * 0.08 * extend +
                  dirX * side * hh2 * 0.045 * clamp(uNow, -1, 1) +
                  Math.max(0, ps2.pulse) * 1.8;
                /* blade ghosts along the snap path: speed you can see */
                if (q2 < snapQ + 0.16 && perf.level >= 1 && crowdLoad() < 2){
                  for (var gh = 2; gh >= 1; gh--){
                    var gq = Math.max(0, q2 - gh * 0.045);
                    drawWeaponArt(ctx, p.cls.id, styleId,
                      gx2 - dirX * hh2 * 0.03 * gh,
                      gy2 - dirY * hh2 * 0.02 * gh, len2,
                      (p.atkDir || 0) + side *
                        swingU(gq, snapQ, idleU, startU, peakU),
                      t, gh === 1 ? 0.30 : 0.16, 0, flipRef, p.cls.id + ':main');
                  }
                }
              }
              if (styleId === 'dual'){
                /* off-hand blade trails the main cut by a beat, mirrored,
                   and also settles back into its idle angle */
                var idleL = Math.PI - idleAng; /* mirrored hanging carry */
                var angL = idleL, gxL = ps2.hx - (gx2 - ps2.hx), gyL = gy2 + 1;
                if (attacking && isSlash2){
                  var snapQL = 0.35;
                  var idleUL = side * wrapAng((p.atkDir || 0) - idleL);
                  var uL = swingU(clamp(q2 - 0.07, 0, 1), snapQL, idleUL, -1.10, 0.95);
                  angL = (p.atkDir || 0) - side * uL;
                  var extL = easeOut(clamp(q2 - 0.07, 0, 1) / 0.42) *
                    (1 - 0.55 * sstep(0.7, 1, q2));
                  gxL += Math.cos(p.atkDir || 0) * hh2 * 0.10 * extL;
                  gyL += Math.sin(p.atkDir || 0) * hh2 * 0.06 * extL;
                }
                /* off-hand blade is always the opposite mirror */
                var offFlip = weaponFlipY(p.cls.id, Math.PI - flipRef, p.cls.id + ':off');
                drawWeaponArt(ctx, p.cls.id, styleId, gxL, gyL, len2, angL, t, 1, restBlend,
                  Math.PI - flipRef, p.cls.id + ':off');
                drawGripHand(gxL - Math.cos(angL) * len2 * 0.05,
                  gyL - Math.sin(angL) * len2 * 0.05, angL, 1, 1, offFlip);
              }
            } else if (attacking && p.atkKind === 'gun'){
              /* gun sync: hand + weapon kick back together along the aim
                 line, muzzle climbs, then both settle; aim blends in
                 from idle and back out — no teleporting barrel */
              var aim = p.atkDir || 0;
              var isMerc = p.cls.id === 'merc';
              var rec = p.recoil || 0;
              var recCurve = rec * rec * 0.55 + rec * 0.45;
              var aimBlend = sstep(0, 0.14, q2) * (1 - sstep(0.78, 1, q2));
              var rise = recCurve * (isMerc ? 0.15 : 0.065);
              var aimAng = aim - Math.cos(aim) * rise;
              if (!isMerc) /* SMG buzz: tiny climb jitter while bursting */
                aimAng += Math.sin(t * 90) * 0.012 * Math.min(1, rec);
              ang2 = angLerp(idleAng, aimAng, Math.max(aimBlend, 0.25));
              var kickPx = recCurve * (isMerc ? 8.5 : 5.5);
              gx2 -= Math.cos(aim) * kickPx;
              gy2 -= Math.sin(aim) * kickPx + recCurve * (isMerc ? 2.6 : 1.4);
              gy2 -= Math.abs(Math.sin(aim)) * hh2 * 0.04 * aimBlend;
              /* pump shotgun: rack the fore-end back then forward
                 between shots; auto: short bolt shudder */
              if (isMerc && styleId === 'pump'){
                var pump = Math.sin(clamp((q2 - 0.42) / 0.4, 0, 1) * Math.PI);
                gx2 -= Math.cos(aim) * pump * hh2 * 0.09;
                gy2 -= Math.sin(aim) * pump * hh2 * 0.09 + pump * 1.2;
                ang2 -= Math.cos(aim) * pump * 0.05;
              } else if (isMerc && styleId === 'auto'){
                var bolt = Math.sin(clamp(q2 / 0.5, 0, 1) * Math.PI);
                gx2 -= Math.cos(aim) * bolt * hh2 * 0.035;
                gy2 -= Math.sin(aim) * bolt * hh2 * 0.035;
              }
            }
            /* iaido at rest: blade lives in the sheath — drawing both
               was a second floating weapon. It fades out through the
               resheath as the sheath fades in. */
            var bladeAlpha = 1;
            if (p.cls.id === 'samurai' && styleId === 'iai')
              bladeAlpha = attacking ? 1 - sstep(0.7, 0.95, q2) : 0;
            /* weapon angle never teleports: carry turns ease between
               facings, attack entry blends in from the carry angle
               over the first beat, then the swing owns it outright */
            var wSm = p._wAngSm;
            if (!wSm || t < wSm.t - 0.001)
              wSm = p._wAngSm = { a:ang2, t:t };
            var wdt = clamp(t - wSm.t, 0, 0.05); wSm.t = t;
            if (attacking && q2 > 0.1) wSm.a = ang2;
            else {
              var wRate = attacking ? 30 : 11;
              wSm.a = angLerp(wSm.a, ang2, 1 - Math.exp(-wRate * wdt));
            }
            ang2 = wSm.a;
            if (bladeAlpha > 0.02){
              /* guns flip exactly when the smoothed barrel crosses
                 vertical; katana keeps the attack/facing reference */
              if (p.cls.id !== 'samurai'){
                flipRef = ang2;
                mainFlip = weaponFlipY(p.cls.id, flipRef, p.cls.id + ':main');
              }
              drawWeaponArt(ctx, p.cls.id, styleId, gx2, gy2, len2, ang2, t,
                bladeAlpha, restBlend, flipRef, p.cls.id + ':main');
              /* fist sits on the handle: just behind the tsuba for the
                 katana, dropped onto the pistol grip for guns — the
                 drop side mirrors with the weapon */
              var fistOff = p.cls.id === 'samurai' ? -len2 * 0.055 : 0;
              var fistDrop = p.cls.id === 'samurai' ? 0 : len2 * 0.055 * mainFlip;
              drawGripHand(
                gx2 + Math.cos(ang2) * fistOff - Math.sin(ang2) * fistDrop,
                gy2 + Math.sin(ang2) * fistOff + Math.cos(ang2) * fistDrop,
                ang2, bladeAlpha, 1, mainFlip);
              if (p.cls.id === 'samurai'){
                /* second hand stacked behind the first on the tsuka,
                   firm through the cut, loose at rest */
                drawGripHand(
                  gx2 + Math.cos(ang2) * (fistOff - len2 * 0.1),
                  gy2 + Math.sin(ang2) * (fistOff - len2 * 0.1),
                  ang2, bladeAlpha * (attacking ? 0.95 : 0.4), 0.88, mainFlip);
              } else {
                /* support hand on the fore-end: two-handed carry and
                   aim, riding recoil/pump with the gun itself */
                var supOff = len2 * (p.cls.id === 'merc' ? 0.4 : 0.36);
                var supDrop = len2 * 0.045 * mainFlip;
                drawGripHand(
                  gx2 + Math.cos(ang2) * supOff - Math.sin(ang2) * supDrop,
                  gy2 + Math.sin(ang2) * supOff + Math.cos(ang2) * supDrop,
                  ang2, bladeAlpha * (attacking ? 0.95 : 0.85), 0.9, mainFlip);
              }
            }
          }
          if (behind) drawHeldWeapon();
          /* hurt: white impact frame, then red silhouette fading out */
          drawHeroImage(p.x, p.y + 4, hh2, 1, p.hurtT > 0.3 ? '#ffffff' : null, true);
          if (p.hurtT > 0.03)
            drawHeroImage(p.x, p.y + 4, hh2,
              clamp(p.hurtT / 0.4, 0, 1) * 0.72, '#ff1744');
          if (p.berserk > 0)
            drawHeroImage(p.x, p.y + 4, hh2, 0.22+Math.sin(t*10)*0.12, '#ff1744');
          if (!behind) drawHeldWeapon();
          if (p.berserk > 0) drawBerserkEyes(hh2);
        } else {
          drawCharacter(ctx, p.cls.id, { x:p.x, y:p.y + 4, hero:true, topOnly:true,
            s:sHero, face:p.face, walk:p.walkPhase,
            moving:p.moving, atk:p.atkAnim > 0 ? clamp(p.atkAnim / (p.atkDur || 0.26), 0, 1) : 0,
            atkKind:p.atkKind, atkSide:p.atkSide, atkDir:p.atkDir, recoil:p.recoil, t:t,
            berserk:p.berserk > 0, weak:p.weak > 0 && p.berserk <= 0, sande:p.sande > 0, hurt:p.hurtT || 0, turn:p.turnT || 0 });
          if (p.hurtT > 0.03)
            drawCharacter(ctx, p.cls.id, { x:p.x, y:p.y + 4, hero:true, topOnly:true,
              s:sHero, face:p.face, walk:p.walkPhase, moving:p.moving, atk:0, t:t,
              alpha:clamp(p.hurtT / 0.4, 0, 1) * 0.72,
              ghost:p.hurtT > 0.3 ? '#ffffff' : '#ff1744', hurt:p.hurtT || 0 });
        }
        /* head marker: big class-colour triangle, black border, white
           core, bobbing — red while hurt. Hurt-source chevrons last,
           above everything. */
        var mkCol = p.hurtT > 0.16 ? '#ff1744' : (RING_COL[p.cls.id] || p.cls.color);
        var mkY = p.y + 4 - (heroArtReady() ? (p._poseK ? p._poseK.hh : 56) : 62 * sHero)
          - 14 + Math.round(Math.sin(t * 5) * 3);
        ctx.save();
        ctx.translate(p.x, mkY);
        ctx.fillStyle = '#05070a';
        ctx.beginPath();
        ctx.moveTo(-13, -8); ctx.lineTo(13, -8); ctx.lineTo(0, 11);
        ctx.closePath(); ctx.fill();
        ctx.fillStyle = mkCol;
        ctx.beginPath();
        ctx.moveTo(-9.5, -5.5); ctx.lineTo(9.5, -5.5); ctx.lineTo(0, 8);
        ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.moveTo(-4, -3.5); ctx.lineTo(4, -3.5); ctx.lineTo(0, 3.5);
        ctx.closePath(); ctx.fill();
        ctx.fillStyle = mkCol;
        ctx.fillRect(-7, -13, 14, 3);
        ctx.restore();
        drawHurtDirection();
      }
      /* enemies first, hero always on top of the crowd — never buried */
      for (var ei = 0; ei < drawList.length; ei++) drawEnemy(ctx, drawList[ei], G.enemyT || 0);
      drawPlayer();
      /* TIME-STOP WASH: world drawn so far (street, enemies, hero base)
         desaturates to cyan-grey; bullets, fx and the hero top layer drawn
         after stay saturated and pop — you are the only thing still moving
         in colour. One composite fill, only while Sandevistan runs. */
      if (p.sande > 0 && G.state !== 'over') {
        /* slow-motion noir: world drains to indigo, hero stays saturated,
           cinematic letterbox bars with neon pink/cyan edges slide in */
        ctx.save();
        ctx.globalCompositeOperation = 'saturation';
        ctx.globalAlpha = 0.72;
        ctx.fillStyle = '#808080';
        ctx.fillRect(camX - 80, camY - 80, W + 160, H + 160);
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        ctx.fillStyle = 'rgba(18,8,64,.34)';
        ctx.fillRect(camX - 80, camY - 80, W + 160, H + 160);
        var barH = Math.round(H * 0.075);
        ctx.fillStyle = 'rgba(2,0,8,.92)';
        ctx.fillRect(camX - 80, camY - 80, W + 160, barH + 80);
        ctx.fillRect(camX - 80, camY + H - barH, W + 160, barH + 80);
        ctx.fillStyle = '#ff2e88';
        ctx.fillRect(camX - 80, camY + barH, W + 160, 2);
        ctx.fillStyle = '#00e5ee';
        ctx.fillRect(camX - 80, camY + H - barH - 2, W + 160, 2);
        ctx.restore();
      }

      /* bullets: pixel squares (yellow/cyan = yours, RED = theirs, always) */
      for (var bi = 0; bi < G.bullets.length; bi++) {
        var bl = G.bullets[bi];
        if (offView(bl.x,bl.y)) continue;
        if (bl.kind === 'tracer') {
          var ba = Math.atan2(bl.vy, bl.vx);
          var tCol = bl.color || '#ffe9a8';
          var tsN = (perf.level===0 || crowdLoad() >= 2) ? 3 : 5;
          for (var ts = tsN; ts >= 0; ts--) {
            var tx2 = bl.x - Math.cos(ba) * ts * 8, ty2 = bl.y - Math.sin(ba) * ts * 8;
            ctx.globalAlpha = 0.9 - ts * 0.15;
            pxRect(ctx, tx2 - 3, ty2 - 3, ts === 0 ? 8 : 6, ts === 0 ? 8 : 6,
              ts === 0 ? '#ffffff' : tCol);
          }
          ctx.globalAlpha = 1;
          if (crowdLoad() < 2){
            ctx.save(); ctx.globalCompositeOperation = 'lighter';
            ctx.globalAlpha = 0.5; ctx.fillStyle = tCol;
            ctx.beginPath(); ctx.arc(bl.x, bl.y, 9, 0, 6.2832); ctx.fill();
            ctx.restore();
          }
          continue;
        }
        ctx.save();
        ctx.globalAlpha = bl.tier>=3 ? 0.65 : (bl.tier>=2 ? 0.5 : 0.35);
        ctx.fillStyle = bl.color || '#d8c832';
        for (var tri = 0; tri < bl.trail.length; tri += ((perf.level===0||crowdLoad()>=2)?4:(bl.tier>=2?2:3)))
          ctx.fillRect(pxSnap(bl.trail[tri].x) - 2, pxSnap(bl.trail[tri].y) - 2,
            bl.tier>=3?7:5, bl.tier>=3?7:5);
        ctx.restore();
        if (bl.tier>=3) pxRect(ctx, bl.x - 7, bl.y - 7, 15, 15, bl.color2 || '#e06a1e');
        pxRect(ctx, bl.x - 4, bl.y - 4, 9, 9, bl.color || '#d8c832');
        pxRect(ctx, bl.x - 2, bl.y - 2, 4, 4, '#ffffff');
      }
      for (var ebi = 0; ebi < G.ebullets.length; ebi++) {
        var eb = G.ebullets[ebi];
        if (offView(eb.x,eb.y)) continue;
        var ebCol = eb.color || '#e02040';
        if (p.sande > 0) {
          /* frozen in time: dotted trail hanging behind the bullet and a
             cyan halo — the shot is still there, it just cannot arrive */
          var ebSpd = Math.sqrt(eb.vx*eb.vx + eb.vy*eb.vy) || 1;
          var ebUx = eb.vx/ebSpd, ebUy = eb.vy/ebSpd;
          ctx.save();
          for (var fdot = 1; fdot <= (crowdLoad()>=1?3:6); fdot++) {
            ctx.globalAlpha = 0.75 * (1 - fdot/7);
            ctx.fillStyle = fdot % 2 ? '#ffffff' : ebCol;
            var fds = 7 - fdot;
            ctx.fillRect(pxSnap(eb.x - ebUx*fdot*13) - fds/2,
              pxSnap(eb.y - ebUy*fdot*13) - fds/2, fds, fds);
          }
          ctx.globalAlpha = 0.9;
          ctx.strokeStyle = '#00c8d8'; ctx.lineWidth = 2;
          ctx.strokeRect(pxSnap(eb.x)-11, pxSnap(eb.y)-11, 22, 22);
          ctx.restore();
        }
        if (eb.kind==='hack'){
          var jx=Math.round(Math.sin(t*46+ebi*2.7)*4);
          pxRect(ctx, eb.x-7+jx, eb.y-4, 14, 8, '#05070a');
          pxRect(ctx, eb.x-5+jx, eb.y-3, 10, 6, ebCol);
          pxRect(ctx, eb.x-2-jx, eb.y-8, 5, 5, '#7a0018');
          pxRect(ctx, eb.x-1, eb.y-1, 3, 3, '#ffffff');
        } else {
          var ebS=eb.kind==='boss'?13:11;
          pxRect(ctx, eb.x-ebS/2-3, eb.y-ebS/2-3, ebS+6, ebS+6, 'rgba(168,0,30,.55)');
          pxRect(ctx, eb.x-ebS/2-1, eb.y-ebS/2-1, ebS+2, ebS+2, '#05070a');
          pxRect(ctx, eb.x-ebS/2, eb.y-ebS/2, ebS, ebS, ebCol);
          pxRect(ctx, eb.x-1, eb.y-1, 3, 3, '#ffffff');
        }
      }
      /* fx: stepped pixel shapes, low alpha. Awakened-fx simplified
         mode: in a packed street (load 1/2) tier3 shapes keep their
         silhouette and colours but shed ghost passes, bands and ticks
         — the single biggest fillRect multiplier in the game. */
      var fxLoad = crowdLoad();
      for (var fi2 = 0; fi2 < G.fx.length; fi2++) {
        var fx = G.fx[fi2], pr = 1 - fx.life / fx.maxLife;
        if (fx.kind === 'ring') {
          var rr = fx.r + (fx.maxR - fx.r) * pr;
          pxEllipse(ctx, fx.x, fx.y - 12, rr, rr * 0.62, fx.color, 5, 0.5 * (1 - pr), 8);
          if (fx.tier >= 2)
            pxEllipse(ctx, fx.x, fx.y - 12, rr * 0.72, rr * 0.45,
              fx.color2 || '#ffffff', 4, 0.42 * (1 - pr), 9);
          if (fx.tier >= 3) {
            if (fxLoad < 2)
              pxEllipse(ctx, fx.x, fx.y - 12, rr * 0.45, rr * 0.28,
                fx.color2 || '#ffffff', 4, 0.5 * (1 - pr), 10);
            var tickN = fxLoad >= 2 ? 6 : 12;
            for (var rtk = 0; rtk < tickN; rtk++) {
              var rta = rtk / tickN * Math.PI * 2 + pr * 0.7;
              pxRect(ctx, fx.x + Math.cos(rta) * rr - 3,
                fx.y - 12 + Math.sin(rta) * rr * 0.62 - 3, 7, 7,
                rtk % 2 ? fx.color : (fx.color2 || '#ffffff'));
            }
          }
        } else if (fx.kind === 'slash') {
          /* crescent blade light: bright outer edge, translucent body, sweep trail */
          var side2 = fx.side || 1;
          var sweep = fx.ang + side2 * ((1 - Math.pow(1 - pr, 3)) - 0.5) * fx.arc * 0.62;
          var steps = fxLoad >= 2 ? 12 : (fxLoad === 1 ? 16 : 20);
          var ghostN = fx.tier>=3 ? (fxLoad >= 2 ? 1 : (fxLoad === 1 ? 2 : 3))
            : (fx.tier>=2 ? (fxLoad >= 2 ? 1 : 2) : 1);
          var bandList = fxLoad >= 2 ? [0, 2, 4] : [0, 1, 2, 3, 4];
          for (var ghost = ghostN; ghost >= 0; ghost--) {
            var gAng = sweep - side2 * ghost * 0.34;
            ctx.save();
            for (var si2 = 0; si2 <= steps; si2++) {
              var f3 = si2 / steps;
              var sa = gAng - fx.arc / 2 + fx.arc * f3;
              var edgeFade = Math.sin(f3 * Math.PI);
              for (var bandI = 0; bandI < bandList.length; bandI++) {
                var band = bandList[bandI];
                var br = fx.r * (0.42 + band * 0.145) * (0.82 + pr * 0.3);
                var isEdge = band === 4;
                ctx.globalAlpha = (ghost ? 0.20 - ghost*0.045 : (isEdge ? 0.95 : 0.38)) * (1 - pr * 0.85) * (0.35 + edgeFade * 0.65);
                ctx.fillStyle = isEdge ? '#ffffff'
                  : ((fx.color2 && band === 1) ? fx.color2 : fx.color);
                var psz2 = (isEdge ? (fx.heavy ? 10 : 8) : 7) + (fx.tier>=3 ? 2 : 0);
                ctx.fillRect(pxSnap(fx.x + Math.cos(sa) * br) - psz2 / 2,
                  pxSnap(fx.y - 22 + Math.sin(sa) * br * 0.86) - psz2 / 2, psz2, psz2);
              }
            }
            ctx.restore();
          }
          /* holo scanline fragments shearing off the blade edge */
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          var sfgN = fxLoad >= 2 ? 4 : 9;
          for (var sfg = 0; sfg < sfgN; sfg++) {
            var sfa = sweep - fx.arc / 2 + fx.arc * (sfg / Math.max(1, sfgN - 1));
            var sfr = fx.r * (0.98 + pr * 0.34) + (hash2(sfg, fx.r) - 0.5) * 18;
            ctx.globalAlpha = (1 - pr) * 0.75;
            ctx.fillStyle = sfg % 3 === 2 ? '#ffffff' : fx.color;
            var sfw = 12 + hash2(fx.r, sfg) * 22;
            ctx.fillRect(pxSnap(fx.x + Math.cos(sfa) * sfr - sfw / 2),
              pxSnap(fx.y - 22 + Math.sin(sfa) * sfr * 0.86) - 2, sfw, 3.5);
          }
          ctx.restore();
          if (fx.tier >= 3) {
            ctx.save();
            var sspN = fxLoad >= 2 ? 4 : 8;
            for (var ssp = 0; ssp <= sspN; ssp++) {
              var ssa = sweep - fx.arc / 2 + fx.arc * ssp / sspN;
              var ssr = fx.r * (1.02 + pr * 0.3);
              ctx.globalAlpha = (1 - pr) * 0.95;
              ctx.fillStyle = ssp % 2 ? (fx.color2 || '#ff003c') : '#ffffff';
              ctx.fillRect(pxSnap(fx.x + Math.cos(ssa) * ssr) - 4,
                pxSnap(fx.y - 22 + Math.sin(ssa) * ssr * 0.86) - 4, 8, 8);
            }
            ctx.restore();
          }
        } else if (fx.kind === 'xslash') {
          /* mantis X: two crossing blade lines in front of the player */
          var cx3 = fx.x + Math.cos(fx.ang) * fx.r * 0.52;
          var cy3 = fx.y - 22 + Math.sin(fx.ang) * fx.r * 0.45;
          var grow = 0.55 + pr * 0.6;
          var xPasses = (fx.tier>=2 && fxLoad < 2) ? [0, 1] : [0];
          var xStep = fxLoad >= 2 ? 2 : 1;
          xPasses.forEach(function(pass) {
            [-0.88, 0.88].forEach(function(off, li) {
              var la = fx.ang + off;
              var pox = pass ? Math.cos(la + Math.PI/2) * 11 : 0;
              var poy = pass ? Math.sin(la + Math.PI/2) * 9 : 0;
              for (var ls = -8; ls <= 8; ls += xStep) {
                var lf = ls / 8, dist3 = lf * fx.r * 0.62 * grow;
                var lx = cx3 + pox + Math.cos(la) * dist3,
                    ly = cy3 + poy + Math.sin(la) * dist3 * 0.86;
                ctx.globalAlpha = (pass ? 0.45 : 1) * (1 - pr) * (1 - Math.abs(lf) * 0.45);
                ctx.fillStyle = pass ? (fx.color2 || '#ffffff') : fx.color;
                var xsz = (fx.heavy ? 12 : 10) + (fx.tier>=3 ? 3 : 0);
                ctx.fillRect(pxSnap(lx) - xsz/2, pxSnap(ly) - xsz/2, xsz, xsz);
                if (!pass) {
                  ctx.fillStyle = '#ffffff';
                  ctx.fillRect(pxSnap(lx) - 3, pxSnap(ly) - 3, 6, 6);
                }
              }
            });
          });
          ctx.globalAlpha = 1;
          pxRect(ctx, cx3 - 5, cy3 - 5, 10, 10, '#ffffff');
          if (fx.tier >= 3)
            pxEllipse(ctx, cx3, cy3, 26 + pr * 60, (26 + pr * 60) * 0.62,
              fx.color2 || '#fcee0a', 5, 0.65 * (1 - pr), 9);
        } else if (fx.kind === 'spark') {
          ctx.save();
          for (var spi = 0; spi < Math.min(fx.n || 6, fxLoad >= 2 ? 6 : 14); spi++) {
            var spa = fx.ang + (hash2(fx.seed, spi) - 0.5) * 1.7;
            var spd = 14 + pr * 46 * (0.5 + hash2(spi, fx.seed));
            ctx.globalAlpha = (1 - pr) * 0.95;
            ctx.fillStyle = spi % 2 ? '#ffffff' : fx.color;
            ctx.fillRect(pxSnap(fx.x + Math.cos(spa) * spd) - 3,
              pxSnap(fx.y + Math.sin(spa) * spd * 0.85) - 3, 6, 6);
          }
          ctx.restore();
        } else if (fx.kind === 'glitch') {
          ctx.save();
          for (var gli = 0; gli < (fx.tier>=3 ? (fxLoad>=2?6:12) : 7); gli++) {
            var gw = 16 + hash2(fx.seed, gli) * 44;
            var gx2 = fx.x - gw / 2 + (hash2(gli, fx.seed) - 0.5) * 34;
            var gy3 = fx.y - 30 + gli * 9 + (hash2(fx.seed + gli, gli) - 0.5) * 6;
            ctx.globalAlpha = (1 - pr) * 0.8;
            ctx.fillStyle = gli % 3 === 2 ? (fx.color2 || '#ffffff')
              : (gli % 2 ? fx.color : '#ffffff');
            ctx.fillRect(pxSnap(gx2), pxSnap(gy3), pxSnap(gw), fx.tier>=3 ? 5 : 4);
          }
          ctx.restore();
        } else if (fx.kind === 'muzzle') {
          var mCol = fx.color || '#ffe9a8';
          var mGrow = 0.7 + pr * 0.7;
          ctx.save(); ctx.globalAlpha = 1 - pr;
          ctx.globalCompositeOperation = 'lighter';
          ctx.fillStyle = mCol;
          ctx.beginPath(); ctx.arc(fx.x, fx.y, 15 * mGrow, 0, 6.2832); ctx.fill();
          ctx.globalCompositeOperation = 'source-over';
          pxRect(ctx, fx.x - 7, fx.y - 7, 15, 15, mCol);
          pxRect(ctx, fx.x + Math.cos(fx.ang) * 18 * mGrow - 4,
            fx.y + Math.sin(fx.ang) * 18 * mGrow - 4, 9, 9, mCol);
          pxRect(ctx, fx.x + Math.cos(fx.ang) * 31 * mGrow - 3,
            fx.y + Math.sin(fx.ang) * 31 * mGrow - 3, 6, 6, '#ffffff');
          var mpx = -Math.sin(fx.ang), mpy = Math.cos(fx.ang);
          pxRect(ctx, fx.x + mpx * 15 * mGrow - 3, fx.y + mpy * 15 * mGrow - 3, 6, 6, '#ffffff');
          pxRect(ctx, fx.x - mpx * 15 * mGrow - 3, fx.y - mpy * 15 * mGrow - 3, 6, 6, '#ffffff');
          pxRect(ctx, fx.x - 3, fx.y - 3, 7, 7, '#ffffff');
          /* blast scanline bars shearing sideways */
          for (var mfg = 0; mfg < 5; mfg++) {
            var mfa = fx.ang + (hash2(mfg, fx.x) - 0.5) * 1.1;
            var mfr = (16 + mfg * 9) * mGrow;
            ctx.globalAlpha = (1 - pr) * 0.8;
            ctx.fillStyle = mfg % 2 ? '#ffffff' : mCol;
            ctx.fillRect(pxSnap(fx.x + Math.cos(mfa) * mfr - 11),
              pxSnap(fx.y + Math.sin(mfa) * mfr) - 2, 22, 3.5);
          }
          ctx.restore();
        } else if (fx.kind === 'bolt') {
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          for (var bfg = 0; bfg < (fxLoad>=2?3:6); bfg++) {
            var bfEnd = bfg % 2, bfT = hash2(fx.seed, bfg + 40);
            var bfx = (bfEnd ? fx.x2 : fx.x1) + (bfT - 0.5) * 44;
            var bfy = (bfEnd ? fx.y2 : fx.y1) + (hash2(bfg, fx.seed) - 0.5) * 30;
            ctx.globalAlpha = (1 - pr) * 0.8;
            ctx.fillStyle = fx.bw
              ? (bfg % 3 === 2 ? '#0a0a0c' : '#ff1744')
              : (bfg % 3 === 2 ? '#ffffff' : (fx.color || '#00e5ee'));
            ctx.fillRect(pxSnap(bfx - 9), pxSnap(bfy - 2), 18, 3.5);
          }
          ctx.restore();
          /* strands = tier: base single cyan, mid double, awakening triple
             with a red blackwall strand */
          var strands = Math.min(fx.tier || 1, fxLoad >= 2 ? 2 : 3);
          var bdx = fx.x2 - fx.x1, bdy = fx.y2 - fx.y1;
          var bl2 = Math.sqrt(bdx*bdx + bdy*bdy) || 1;
          var bpx = -bdy / bl2, bpy = bdx / bl2;
          for (var strand = 0; strand < strands; strand++) {
            ctx.save();
            ctx.globalAlpha = (strand === 0 ? 0.85 : 0.55) * (1 - pr * 0.6);
            var segs = fxLoad >= 2 ? 6 : 9;
            var soff = strand === 0 ? 0 : (strand === 1 ? 9 : -9);
            for (var sg = 0; sg <= segs; sg++) {
              var f2 = sg / segs;
              var jx = sg === 0 || sg === segs ? 0
                : (hash2(fx.seed + strand * 37, sg) - 0.5) * (fx.tier>=3 ? 40 : 30);
              var jy = sg === 0 || sg === segs ? 0
                : (hash2(sg, fx.seed + strand * 53) - 0.5) * (fx.tier>=3 ? 40 : 30);
              /* blackwall bolt: red glow halo squares under a black core */
              var bxx = fx.x1 + bdx * f2 + jx + bpx * soff * Math.sin(f2*Math.PI);
              var byy = fx.y1 + bdy * f2 + jy + bpy * soff * Math.sin(f2*Math.PI);
              var bsz = strand === 0 ? (fx.tier>=3 ? 9 : 7) : 5;
              if (fx.bw && strand === 0){
                ctx.globalAlpha = (1 - pr * 0.6) * 0.9;
                ctx.fillStyle = '#ff1744';
                ctx.fillRect(pxSnap(bxx) - (bsz+6)/2, pxSnap(byy) - (bsz+6)/2, bsz+6, bsz+6);
                ctx.fillStyle = '#0a0a0c';
                ctx.fillRect(pxSnap(bxx) - bsz/2, pxSnap(byy) - bsz/2, bsz, bsz);
                ctx.fillStyle = '#ff8aa0';
                ctx.fillRect(pxSnap(bxx) - 1.5, pxSnap(byy) - 1.5, 3, 3);
              } else {
                ctx.fillStyle = fx.bw
                  ? (strand === 2 ? '#8a0f24' : (sg % 2 ? '#ff5a3c' : '#ff1744'))
                  : (strand === 2 ? (fx.color2 || '#ff003c')
                    : (sg % 2 ? '#ffffff' : (fx.color || '#00c8d8')));
                ctx.fillRect(pxSnap(bxx) - bsz/2, pxSnap(byy) - bsz/2, bsz, bsz);
              }
              /* fork branch off the main strand */
              if (fx.bw && strand === 0 && sg > 0 && sg < segs && sg % 3 === 0 && fxLoad < 2){
                var forkA = Math.atan2(bdy, bdx) + (hash2(fx.seed, sg) > 0.5 ? 0.9 : -0.9);
                for (var fk = 1; fk <= 3; fk++){
                  ctx.globalAlpha = (1 - pr) * (0.75 - fk * 0.18);
                  ctx.fillStyle = fk === 1 ? '#0a0a0c' : '#ff1744';
                  var fsz = 6 - fk;
                  ctx.fillRect(pxSnap(bxx + Math.cos(forkA) * fk * 13) - fsz/2,
                    pxSnap(byy + Math.sin(forkA) * fk * 13) - fsz/2, fsz, fsz);
                }
              }
            }
            ctx.restore();
          }
        }
      }
      /* code glyphs */
      ctx.save();
      ctx.font = '14px "DotGothic16",monospace';
      for (var ci = 0; ci < G.codeFx.length; ci++) {
        var cf = G.codeFx[ci];
        ctx.globalAlpha = clamp(cf.life / cf.maxLife, 0, 1) * 0.65;
        ctx.fillStyle = cf.color || '#00c8d8';
        ctx.fillText(cf.glyph, cf.x, cf.y);
      }
      ctx.restore();
      /* particles: blood / sparks / body chunks / trails / settled stains */
      for (var ppi = 0; ppi < G.parts.length; ppi++) {
        var pt = G.parts[ppi];
        if (offView(pt.x,pt.y)) continue;
        var pa = clamp(pt.life / pt.maxLife, 0, 1);
        if (pt.settled) {
          /* residue on the wet street: flat, dark, fading */
          ctx.globalAlpha = pa * 0.5;
          ctx.fillStyle = pt.color;
          var sw = Math.max(8, pt.size * 2.4);
          ctx.fillRect(pxSnap(pt.x - sw / 2), pxSnap(pt.y - 2), sw, 4);
          ctx.fillRect(pxSnap(pt.x - sw / 4), pxSnap(pt.y + 2), sw / 2, 3);
          continue;
        }
        ctx.globalAlpha = pa * (pt.kind === 'trail' ? 0.55 : 0.92);
        var psz = Math.max(3, Math.round(pt.size));
        if (pt.kind === 'shard') {
          /* holo scanline fragment: wide thin bar, bright core line.
             Packed street: plain bars, no per-particle composite switch */
          var swd = psz * 3.1;
          if (fxLoad >= 1){
            ctx.fillStyle = pt.color;
            ctx.fillRect(pxSnap(pt.x - swd / 2), pxSnap(pt.y - 2), swd, 4);
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(pxSnap(pt.x - swd / 4), pxSnap(pt.y - 1), swd / 2, 2);
          } else {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.fillStyle = pt.color;
            ctx.fillRect(pxSnap(pt.x - swd / 2), pxSnap(pt.y - 2), swd, 4);
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(pxSnap(pt.x - swd / 4), pxSnap(pt.y - 1), swd / 2, 2);
            ctx.restore();
          }
          continue;
        }
        if (pt.kind === 'chunk') {
          ctx.fillStyle = '#05070a';
          ctx.fillRect(pxSnap(pt.x) - psz / 2 - 1, pxSnap(pt.y) - psz / 2 - 1, psz + 2, psz + 2);
        }
        ctx.fillStyle = pt.color;
        ctx.fillRect(pxSnap(pt.x) - psz / 2, pxSnap(pt.y) - psz / 2,
          psz, pt.kind === 'blood' ? Math.max(3, psz * 0.75) : psz);
        if ((pt.kind === 'spark' || pt.kind === 'chunk') && psz >= 6) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(pxSnap(pt.x) - 2, pxSnap(pt.y) - 2, 4, 4);
        }
      }
      ctx.globalAlpha = 1;
      /* ENEMY WARNINGS ON TOP: red light->deep telegraphs above the
         player's barrage/fx, below damage numbers + hero top layer */
      drawEnemyTelegraphs(ctx, t);
      /* damage numbers: crits and big hits only */
      ctx.save(); ctx.textAlign = 'center';
      for (var txi = 0; txi < G.texts.length; txi++) {
        var tx = G.texts[txi];
        if (offView(tx.x,tx.y)) continue;
        ctx.globalAlpha = clamp(tx.life / tx.maxLife * 1.6, 0, 1);
        var txAge = 1 - tx.life / tx.maxLife;
        var txPop = txAge < 0.16 ? 0.55 + (txAge / 0.16) * 0.75
          : 1.3 - Math.min(0.3, (txAge - 0.16) * 0.8);
        if (tx.crit) txPop *= 1.25;
        ctx.font = '900 ' + Math.round((tx.crit ? 26 : 16) * txPop) + 'px "DotGothic16","Noto Sans TC",sans-serif';
        ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(0,0,0,.85)';
        ctx.strokeText(String(tx.val), tx.x, tx.y);
        ctx.fillStyle = tx.color;
        ctx.fillText(String(tx.val), tx.x, tx.y);
      }
      ctx.restore(); ctx.textAlign = 'left';
      drawHeroTop();
      ctx.restore();
    }
    ctx.restore();
    drawRain(t);
    if (G && G.flash > 0) $('flashFx').style.opacity = String(clamp(G.flash, 0, 0.18));
    else $('flashFx').style.opacity = '0';
  }

  /* ================= class-card portraits (static) =================
     Big card art = the approved frontal holo portrait itself (circle,
     scanlines, glitch kept), cover-cropped into the card canvas */
  /* HOLO_PORTRAITS / portraitImgs load with the avatar section above */
  var portraitKey = '';
  function drawPortraits() {
    var key = ['samurai','netrunner','merc'].map(function(id){
      return id + ':' + chosenStyle(id).id + ':' + (sheetReady('hero-' + id) ? 1 : 0) +
        ':' + (portraitImgs[id] ? 1 : 0);
    }).join('|');
    if (key === portraitKey) return; /* nothing changed: skip repaint */
    portraitKey = key;
    document.querySelectorAll('.portrait').forEach(function (cv, ci) {
      var clsId = cv.getAttribute('data-portrait');
      var c = cv.getContext('2d');
      var w = cv.width, h = cv.height;
      var neon = CLASSES[clsId].color;
      var pimg = portraitImgs[clsId];
      if (pimg){
        c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high';
        c.fillStyle = '#000'; c.fillRect(0, 0, w, h);
        /* figure size unified on the samurai portrait (unified set
           2026-12-12): samurai figure fills ~.61 of its square art,
           netrunner ~.56 (scaled up), merc ~.73 (scaled down), so all
           three land at the same figure height on the cards */
        var figScale = clsId === 'netrunner' ? 1.09
          : (clsId === 'merc' ? 0.84 : 1);
        var sc = Math.max(w / pimg.naturalWidth, h / pimg.naturalHeight) * 1.12 * figScale;
        var dw = pimg.naturalWidth * sc, dh = pimg.naturalHeight * sc;
        c.drawImage(pimg, (w - dw) / 2, (h - dh) / 2 - h * 0.02, dw, dh);
        /* scanline veil + accent rule, matching the holo art */
        c.save();
        c.globalAlpha = 0.10; c.fillStyle = '#000';
        for (var sy = 0; sy < h; sy += 4) c.fillRect(0, sy, w, 1.6);
        c.restore();
        c.fillStyle = neon; c.fillRect(0, 0, w, 4);
        var vg2 = c.createRadialGradient(w/2, h*0.46, Math.min(w,h)*0.36,
          w/2, h*0.5, Math.max(w,h)*0.78);
        vg2.addColorStop(0, 'rgba(0,0,0,0)'); vg2.addColorStop(1, 'rgba(0,0,0,.45)');
        c.fillStyle = vg2; c.fillRect(0, 0, w, h);
      } else {
        c.imageSmoothingEnabled = false;
        drawMenuScene(c, w, h, neon, ci + 1);
      }
      /* vertical neon sign plate, top-right */
      c.fillStyle = 'rgba(6,6,8,.92)'; c.fillRect(w - 46, 14, 34, 76);
      c.strokeStyle = neon; c.lineWidth = 3; c.strokeRect(w - 44.5, 15.5, 31, 73);
      c.fillStyle = '#f4f4ec';
      c.font = '24px "DotGothic16","Noto Sans TC",sans-serif';
      c.textAlign = 'center';
      var word = clsId === 'samurai' ? '刀' : (clsId === 'netrunner' ? '網' : '傭');
      c.fillText(word, w - 29, 48); c.fillText('夜', w - 29, 80);
      c.textAlign = 'left';
      if (!pimg)
        drawMenuHero(c, clsId, w/2 - 6, h - 14, h - 30, neon, chosenStyle(clsId).id);
    });
  }

  /* ================= input ================= */
  window.addEventListener('keydown',function(ev){
    var k=ev.key.toLowerCase();
    keys[k]=true;
    if (['arrowup','arrowdown','arrowleft','arrowright',' '].indexOf(k)>=0) ev.preventDefault();
    if (!G) return;
    if ((k===' '||k==='shift') && G.state==='playing') tryDash();
    if (k==='f' && (G.state==='playing'||G.state==='paused')) cycleSpeed();
    if (k==='p'||k==='escape'){
      if (G.state==='playing') pauseGame();
      else if (G.state==='paused') resumeGame();
    }
    if (G.state==='levelup' && ['1','2','3'].indexOf(k)>=0){
      var cards=$('cards').querySelectorAll('.card');
      var card=cards[Number(k)-1];
      if (card) chooseSkill(card.getAttribute('data-skill'));
    }
  });
  window.addEventListener('keyup',function(ev){ keys[ev.key.toLowerCase()]=false; });

  function tryDash(){
    var p=G.player;
    if (p.sande>0 || p.dashTime>0 || p.lungeT>0) return;
    if (!sandeReady()){ /* not charged: shake the ring, show the count */
      var btn=$('dashBtn');
      btn.classList.remove('denied'); void btn.offsetWidth; btn.classList.add('denied');
      if (G.t - (G.sandeDeniedAt||-9) > 1.6){
        G.sandeDeniedAt = G.t;
        sfx('mark');
        showToast('充能中 — 擊殺 ' + Math.floor(p.sandeCharge) + '/' + sandeNeed() + '（菁英 +8）');
      }
      return;
    }
    var dx,dy;
    if (joy.active && (Math.abs(joy.dx)>0.1||Math.abs(joy.dy)>0.1)){ dx=joy.dx; dy=joy.dy; }
    else if (p.moving){ dx=Math.cos(p.moveAng); dy=Math.sin(p.moveAng); }
    else { dx=p.face; dy=0; }
    var l=Math.sqrt(dx*dx+dy*dy)||1;
    p.dashDx=dx/l; p.dashDy=dy/l;
    p.face=p.dashDx>=0?1:-1;
    var weakDash = p.weak > 0 && p.berserk <= 0;
    p.dashTime = weakDash ? 0.14 : 0.24;   /* weak: dodge window shrinks */
    p.dashSpeed = weakDash ? 760 : 1020;   /* weak: dodge distance shrinks */
    /* Sandevistan small ult: spend the kill charge, ~2s near time-stop */
    p.sandeCharge=0; p.sandeReadyNotified=false;
    G.sandeCount = (G.sandeCount || 0) + 1;
    p.sande=sandeTime()*(weakDash ? 0.6 : 1); /* weak: slow-time only 60% */
    if (weakDash) showToast('虛弱中 — 閃避縮短，神經緩時只剩六成');
    G.hitstop = Math.max(G.hitstop, 0.035); /* time catches */
    p.trailAt=0;
    $('sandeFx').classList.add('on');
    /* hum/delay/pulse first so the activation hit itself feeds the
       echo from its first sample and trails through the sustain */
    startSandeHum(); sfx('sande');
    burst(p.x,p.y-10,'#00c8d8',8,200,0.32,4);
    burst(p.x,p.y-10,'#fcee0a',6,170,0.3,4);
    ringFx(p.x,p.y,230,'#00e5ee',8,{ tier:3 });
    ringFx(p.x,p.y,150,'#ff2e88',6,{ tier:3 });
    ringFx(p.x,p.y,96,'#fcee0a',6);
    burst(p.x,p.y-18,'#00e5ee',16,340,0.5,4);
    burst(p.x,p.y-18,'#ff2e88',10,280,0.45,3);
    if (!p.sandeSeen){
      p.sandeSeen=true;
      showToast('神經緩時 — 時間幾乎暫停');
    }
    addPsych(0.3); /* neural load: slow-time dash also feeds cyberpsychosis */
  }
  $('dashBtn').addEventListener('pointerdown',function(ev){
    ev.preventDefault(); ev.stopPropagation();
    ensureAudio();
    if (G && G.state==='playing') tryDash();
  });

  /* Touch joystick — following origin. The base is dragged along once
     the thumb travels past the radius, so the knob never separates
     from the finger ("觸控跑掉": with a fixed origin the thumb slides
     out of the base, direction sticks at full tilt, and reversing
     means dragging all the way back across the origin). A second
     finger can never steal/teleport the stick, and any interruption
     (level-up, pause, tab hidden, browser gesture) resets it so the
     character never keeps running on a stale direction. */
  var JOY_MAX = 52, JOY_DEAD = 0.12;
  function placeJoy(){
    $('joyBase').style.transform =
      'translate3d(' + joy.ox + 'px,' + joy.oy + 'px,0) translate(-50%,-50%)';
    $('joyKnob').style.transform =
      'translate3d(' + (joy.ox + (joy.kx||0)) + 'px,' +
      (joy.oy + (joy.ky||0)) + 'px,0) translate(-50%,-50%)';
  }
  function resetJoy(){
    joy.active=false; joy.id=null; joy.dx=0; joy.dy=0; joy.kx=0; joy.ky=0;
    $('joyBase').style.display='none'; $('joyKnob').style.display='none';
  }
  canvas.addEventListener('pointerdown',function(ev){
    ensureAudio();
    if (!G || G.state!=='playing') return;
    if (ev.pointerType==='mouse') return;
    if (joy.active) return; /* second finger: dash button has its own handler */
    ev.preventDefault();
    joy.active=true; joy.id=ev.pointerId;
    joy.ox=ev.clientX; joy.oy=ev.clientY; joy.dx=0; joy.dy=0; joy.kx=0; joy.ky=0;
    $('joyBase').style.display='block'; $('joyKnob').style.display='block';
    placeJoy();
    try { canvas.setPointerCapture(ev.pointerId); } catch (e) {}
  });
  canvas.addEventListener('pointermove',function(ev){
    if (!joy.active || ev.pointerId!==joy.id) return;
    if (!G || G.state!=='playing'){ resetJoy(); return; }
    ev.preventDefault();
    var dx=ev.clientX-joy.ox, dy=ev.clientY-joy.oy;
    var d=Math.sqrt(dx*dx+dy*dy);
    if (d>JOY_MAX){
      /* drag the origin with the thumb: knob stays under the finger */
      joy.ox=ev.clientX-dx/d*JOY_MAX;
      joy.oy=ev.clientY-dy/d*JOY_MAX;
      dx=dx/d*JOY_MAX; dy=dy/d*JOY_MAX; d=JOY_MAX;
    }
    joy.kx=dx; joy.ky=dy; /* knob tracks the finger exactly */
    var m=d/JOY_MAX;
    if (m<JOY_DEAD){ joy.dx=0; joy.dy=0; }
    else {
      var s=(m-JOY_DEAD)/(1-JOY_DEAD)/m; /* rescale past the deadzone */
      joy.dx=dx/JOY_MAX*s; joy.dy=dy/JOY_MAX*s;
    }
    placeJoy();
  });
  function endJoy(ev){
    if (ev.pointerId!==joy.id) return;
    resetJoy();
  }
  canvas.addEventListener('pointerup',endJoy);
  canvas.addEventListener('pointercancel',endJoy);
  canvas.addEventListener('lostpointercapture',endJoy);
  /* long-press callout / context menu and iOS pinch must not hijack play */
  canvas.addEventListener('contextmenu',function(ev){ ev.preventDefault(); });
  document.addEventListener('gesturestart',function(ev){ ev.preventDefault(); });
  window.addEventListener('blur',resetJoy);
  document.addEventListener('visibilitychange',function(){
    if (document.hidden) resetJoy();
  });

  /* ================= flow / wiring ================= */
  var equipReturnTo='startOverlay', guildReturnTo='startOverlay', guildCdTimer=null;
  function showOverlay(id){
    if (id) triggerGlitch(false);
    ['startOverlay','equipOverlay','guildOverlay','coreOverlay','blackMarketOverlay','levelOverlay','pauseOverlay','overOverlay'].forEach(function(x){
      $(x).classList.toggle('open',x===id);
    });
    if (guildCdTimer){ clearInterval(guildCdTimer); guildCdTimer=null; }
    if (id==='guildOverlay' && cooldownLeft()>0){
      guildCdTimer=setInterval(function(){
        if (!$('guildOverlay').classList.contains('open') || cooldownLeft()<=0){
          clearInterval(guildCdTimer); guildCdTimer=null;
          if ($('guildOverlay').classList.contains('open')) renderGuild('冷卻結束，可以加入幫派了。');
          return;
        }
        renderGuild('冷卻中，還要 ' + cooldownLeft() + ' 秒才能加入幫派。');
      },1000);
    }
  }
  function openGuild(from){
    guildReturnTo=from;
    guildLeaveArmed=false;
    showOverlay('guildOverlay');
    $('guildOverlay').scrollTop=0;
    deferAfterPaint(function(){
      if ($('guildOverlay').classList.contains('open')) renderGuild('');
    });
  }
  function startRun(){
    /* a fresh run must never be yanked by a pending update countdown;
       the update script cancels it and re-checks for a new version */
    if (window.__tcsOnRunStart) window.__tcsOnRunStart();
    ensureAudio(); stopSandeHum(); resetJoy();
    newGame(selectedClass);
    showOverlay(null);
    $('hud').classList.remove('hidden');
    $('classChip').textContent=CLASSES[selectedClass].name+' · '+chosenStyle().name;
    $('classChip').style.borderColor=CLASSES[selectedClass].color;
    $('berserkFx').classList.remove('on'); $('sandeFx').classList.remove('on'); $('bossSandeFx').classList.remove('on');
    renderSkillsRow(); updateHud(true);
    $('streetHudText').textContent = 'Lv.' + meta.streetLevel;
    var gg = ensureGuild();
    triggerGlitch(false);
    showBanner(G.stage.name + (G.stage.diffName ? ' · ' + G.stage.diffName : '') + ' 開打',
      (G.stage.time
        ? '目標 ' + fmtTime(G.stage.time) + ' 擊敗 ' + G.stage.bossName + ' 通關' +
          ' · 掉落 ×' + G.stage.loot
        : '黑牆之外 — 5:00 碎骨型登場，之後每 3 分鐘一隻') +
      (gg.id ? ' · ' + GUILDS[gg.id].name + ' Lv.' + guildProg(gg.id).level + ' 加成生效' : ' · 職業色光圈是你，紅邊是敵人') +
      (G.boostUsed ? ' · 增益：' + BOOST_NAMES[G.boostUsed] : ''));
  }
  function pauseGame(){
    if (!G || G.state!=='playing') return;
    G.state='paused'; stopSandeHum(); resetJoy();
    var p = G.player;
    $('pauseSummary').innerHTML =
      '<span>' + p.cls.name + '</span><span>' + G.stage.name +
      (G.stage.diffName ? ' · ' + G.stage.diffName : '') +
      (G.stage.time ? ' 目標 ' + fmtTime(G.stage.time) : '') + '</span><span>時間 ' + fmtTime(G.t) + '</span>' +
      '<span>等級 ' + p.level + '</span><span>擊殺 ' + G.kills + '</span>' +
      '<span>生命 ' + Math.ceil(p.hp) + ' / ' + Math.round(p.maxHp) + '</span>' +
      '<span>街頭 Lv.' + meta.streetLevel + '</span>' +
      (ensureGuild().id ? '<span>' + GUILDS[meta.guild.id].name + ' Lv.' + guildProg(meta.guild.id).level + '</span>' : '') +
      '<span>暴走 ' + (G.berserkCount||0) + ' 次</span><span>神經緩時 ' + (G.sandeCount||0) + ' 次</span>';
    showOverlay('pauseOverlay');
  }
  function resumeGame(){
    if (!G || G.state!=='paused') return;
    G.state='playing'; showOverlay(null); resetJoy();
  }
  /* ===== pick confirm modal =====
     Character / avatar / frame / background / stage picks ask first;
     nothing is applied until 確認. Cancel, backdrop tap and Esc all
     keep the current pick exactly as it was. */
  var pickConfirmCb = null;
  function closePickConfirm(){
    pickConfirmCb = null;
    $('pickConfirm').hidden = true;
  }
  function askPickConfirm(title, bodyHtml, previewHtml, onConfirm){
    $('pickConfirmTitle').textContent = title;
    $('pickConfirmBody').innerHTML = bodyHtml;
    var pv = $('pickConfirmPreview');
    pv.innerHTML = previewHtml || '';
    pv.style.display = previewHtml ? '' : 'none';
    pickConfirmCb = onConfirm;
    $('pickConfirm').hidden = false;
    if (previewHtml) paintSkillIcons($('pickConfirm'));
    ensureAudio(); sfx('gem');
    $('pickConfirmYes').focus();
  }
  $('pickConfirmYes').addEventListener('click',function(){
    var cb = pickConfirmCb;
    closePickConfirm();
    if (cb) cb();
  });
  $('pickConfirmNo').addEventListener('click',function(){
    ensureAudio(); sfx('gem');
    closePickConfirm();
  });
  $('pickConfirm').addEventListener('click',function(ev){
    if (ev.target === $('pickConfirm')) closePickConfirm();
  });
  document.addEventListener('keydown',function(ev){
    if (ev.key === 'Escape' && !$('pickConfirm').hidden) closePickConfirm();
  });
  function backToStart(){
    stopSandeHum();
    if (G && (G.state==='playing'||G.state==='paused') && G.t>5){
      /* mid-run exit: show the settlement screen, never settle silently */
      showOverlay(null);
      endRun(false, true);
      return;
    }
    G=null;
    ctx.save(); ctx.setTransform(1,0,0,1,0,0);
    ctx.fillStyle = '#05070b'; ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.restore();
    $('hud').classList.add('hidden');
    $('berserkFx').classList.remove('on'); $('sandeFx').classList.remove('on'); $('bossSandeFx').classList.remove('on');
    showOverlay('startOverlay');
    if (window.__tcsOnBackToStart) window.__tcsOnBackToStart();
    showMenuPage('home');   /* straight to the home menu, not a sub-page */
    deferAfterPaint(function(){ updateStreetUI(); drawPortraits(); });
  }
  function openEquip(from){
    equipReturnTo=from;
    bulkArm = null; invSelectedId = null; invDetailMsg = '';
    showOverlay('equipOverlay');
    $('equipOverlay').scrollTop = 0;
    deferAfterPaint(function(){
      if ($('equipOverlay').classList.contains('open')) renderEquip('');
    });
  }
  function syncSoundButtons(){
    var sLabel='✦ 音效 '+(audio.on?'開':'關');
    var mLabel='♪ 音樂 '+(audio.musicOn?'開':'關');
    ['soundBtnVol','soundBtnStart','soundBtnPause'].forEach(function(id){ if ($(id)) $(id).textContent=sLabel; });
    ['musicBtnVol','musicBtnStart','musicBtnPause'].forEach(function(id){ if ($(id)) $(id).textContent=mLabel; });
    var allMuted = !audio.on && !audio.musicOn;
    ['volBtnMenu','volBtnHud'].forEach(function(id){
      if ($(id)) $(id).classList.toggle('muted', allMuted);
    });
    if ($('muteAllBtn')) $('muteAllBtn').textContent = allMuted ? '取消靜音' : '全部靜音';
  }
  function persistAudio(){
    meta.audio = { on:audio.on, musicOn:audio.musicOn, musicVol:audio.musicVol, sfxVol:audio.sfxVol };
    saveMeta();
  }
  function toggleSound(){
    ensureAudio();
    audio.on=!audio.on;
    if (!audio.on) stopSandeHum();
    persistAudio();
    syncSoundButtons();
    if (audio.on) sfx('gem');
  }
  function toggleMusic(){
    ensureAudio();
    audio.musicOn=!audio.musicOn;
    persistAudio();
    if (audio.ctx) audio.nextStep=audio.ctx.currentTime+0.06;
    kickFileBgm(); /* file BGM starts/stops with the toggle, in-gesture */
    syncSoundButtons();
  }
  function toggleMuteAll(){
    ensureAudio();
    var target = !(audio.on || audio.musicOn);   /* any on -> all off; all off -> all on */
    audio.on = target; audio.musicOn = target;
    if (!audio.on) stopSandeHum();
    persistAudio();
    if (audio.ctx) audio.nextStep = audio.ctx.currentTime + 0.06;
    kickFileBgm();
    syncSoundButtons();
    if (audio.on) sfx('gem');
  }
  function closeVolPanel(){
    var panel = $('volPanel'); if (!panel) return;
    panel.classList.remove('on');
    ['volBtnMenu','volBtnHud'].forEach(function(id){
      if ($(id)) $(id).setAttribute('aria-expanded','false');
    });
  }
  function toggleVolPanel(btn){
    var panel = $('volPanel'); if (!panel) return;
    if (panel.classList.contains('on')){ closeVolPanel(); return; }
    ensureAudio(); applyVolumes(); syncSoundButtons();
    var r = btn.getBoundingClientRect();
    panel.style.top = (r.bottom + 8) + 'px';
    panel.style.right = Math.max(8, window.innerWidth - r.right) + 'px';
    panel.classList.add('on');
    btn.setAttribute('aria-expanded','true');
  }
  function applyVolumes(){
    if (audio.ctx && audio.musicGain) {
      audio.appliedMusicGain = audio.musicVol * 0.34;
      audio.musicGain.gain.setTargetAtTime(audio.appliedMusicGain, audio.ctx.currentTime, 0.03);
    }
    if (audio.ctx && audio.sfxGain)
      audio.sfxGain.gain.setTargetAtTime(audio.sfxVol * 0.55, audio.ctx.currentTime, 0.03);
    document.querySelectorAll('.musicVol').forEach(function(el){ el.value = Math.round(audio.musicVol*100); });
    document.querySelectorAll('.sfxVol').forEach(function(el){ el.value = Math.round(audio.sfxVol*100); });
    document.querySelectorAll('.musicVolVal').forEach(function(el){ el.textContent = Math.round(audio.musicVol*100)+'%'; });
    document.querySelectorAll('.sfxVolVal').forEach(function(el){ el.textContent = Math.round(audio.sfxVol*100)+'%'; });
    kickFileBgm(); /* slider moves the file tracks' volume at once */
    persistAudio();
  }

  /* ---------- save code: export / import all progress as copyable text ----------
     Format: NCS1.<g|p><base64url>.<fnv1a-checksum>
     g = gzip-compressed JSON, p = plain JSON (fallback). Import validates
     version + checksum + shape first and only overwrites after the player
     confirms the summary — a bad code never touches current progress. */
  var pendingImport = null;
  function saveMsg(text, kind){
    var el = $('saveMsg'); if (!el) return;
    el.textContent = text || '';
    el.className = 'scMsg' + (kind ? ' ' + kind : '');
  }
  function fnv1a(str){
    var h = 0x811c9dc5;
    for (var i=0;i<str.length;i++){
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return ('0000000' + h.toString(16)).slice(-8);
  }
  function bytesToB64url(bytes){
    var bin = '', CH = 0x8000;
    for (var i=0;i<bytes.length;i+=CH)
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i+CH));
    return btoa(bin).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  }
  function b64urlToBytes(s){
    var b64 = s.replace(/-/g,'+').replace(/_/g,'/');
    while (b64.length % 4) b64 += '=';
    var bin = atob(b64), bytes = new Uint8Array(bin.length);
    for (var i=0;i<bin.length;i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  function gzipBytes(bytes){
    if (typeof CompressionStream === 'undefined') return Promise.resolve(null);
    var stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Response(stream).arrayBuffer().then(function(buf){ return new Uint8Array(buf); });
  }
  function gunzipBytes(bytes){
    if (typeof DecompressionStream === 'undefined')
      return Promise.reject(new Error('unsupported'));
    var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).arrayBuffer().then(function(buf){ return new Uint8Array(buf); });
  }
  function snapshotMeta(){
    meta.selectedClass = selectedClass;
    meta.audio = { on:audio.on, musicOn:audio.musicOn, musicVol:audio.musicVol, sfxVol:audio.sfxVol };
    meta.bestTime = Math.max(meta.bestTime||0, bestTime||0);
    return JSON.parse(JSON.stringify(meta));
  }
  function makeSaveCode(){
    var payload = { v:1, app:'nc-survivor', ts:Date.now(), meta:snapshotMeta() };
    var json = JSON.stringify(payload);
    var bytes = new TextEncoder().encode(json);
    return gzipBytes(bytes).then(function(gz){
      var flag = gz ? 'g' : 'p';
      var data = flag + bytesToB64url(gz || bytes);
      return 'NCS1.' + data + '.' + fnv1a(data);
    }).catch(function(){
      var data = 'p' + bytesToB64url(bytes);
      return 'NCS1.' + data + '.' + fnv1a(data);
    });
  }
  function copyText(text, el){
    function fallback(){
      if (el){ el.focus(); el.select(); el.setSelectionRange(0, el.value.length); }
      try { return document.execCommand('copy'); } catch(e){ return false; }
    }
    if (navigator.clipboard && navigator.clipboard.writeText)
      return navigator.clipboard.writeText(text).then(function(){ return true; },
        function(){ return fallback(); });
    return Promise.resolve(fallback());
  }
  function sanitizeImportedMeta(parsed, isSnapshot){
    if (!parsed || typeof parsed !== 'object') return null;
    if (!Array.isArray(parsed.inventory) || !parsed.equipped ||
        typeof parsed.equipped !== 'object') return null;
    if (parsed.inventory.length > 200) return null;
    var m = Object.assign(defaultMeta(), parsed);
    m.streetLevel = Math.max(1, Math.min(999, Math.floor(m.streetLevel) || 1));
    m.streetXp = Math.max(0, Number(m.streetXp) || 0);
    m.parts = Math.max(0, Math.floor(m.parts) || 0);
    m.runs = Math.max(0, Math.floor(m.runs) || 0);
    m.bestTime = Math.max(0, Number(m.bestTime) || 0);
    var slotIds = {};
    SLOTS.forEach(function(s){ slotIds[s.id] = true; });
    m.inventory = m.inventory.filter(function(g){
      return g && typeof g.id === 'string' && slotIds[g.slot] &&
        RARITIES[g.rarity] && g.stats && typeof g.stats === 'object';
    }).map(function(g){
      var stats = {};
      Object.keys(g.stats).forEach(function(k){
        var v = Number(g.stats[k]);
        if (STAT_LABEL[k] && isFinite(v)) stats[k] = Math.max(0, Math.min(999, Math.round(v)));
      });
      var out = { id:g.id.replace(/[^A-Za-z0-9_-]/g,'').slice(0,64) || 'gear', slot:g.slot, rarity:g.rarity,
        level:Math.max(1, Math.min(10, Math.floor(g.level) || 1)),
        name:String(g.name || '裝備').replace(/[<>&"']/g,'').slice(0,40), stats:stats };
      out._origId = g.id;
      if (g.slot === 'weapon') out.wtype = WEAPON_TYPES[g.wtype] ? g.wtype : gearWtype(out);
      if (typeof g.wstyle === 'string') out.wstyle = g.wstyle.slice(0,32);
      if (typeof g.armType === 'string') out.armType = g.armType.slice(0,32);
      if (g.lock) out.lock = true;
      return out;
    });
    var ids = {};
    m.inventory.forEach(function(g){ ids[g._origId] = g; ids[g.id] = g; delete g._origId; });
    var equipped = {};
    SLOTS.forEach(function(slot){
      var g = ids[m.equipped[slot.id]];
      equipped[slot.id] = (g && g.slot === slot.id) ? g.id : null;
    });
    m.equipped = equipped;
    if (!CLASSES[m.selectedClass]) m.selectedClass = 'samurai';
    if (!m.audio || typeof m.audio !== 'object') m.audio = null;
    if (!m.guild || typeof m.guild !== 'object') m.guild = defaultGuildState();
    if (isSnapshot){ delete m.cheat; delete m.cheatSnapshot; delete m.cheatPartsBackup; }
    else {
      m.cheat = !!parsed.cheat;
      m.cheatSnapshot = (m.cheat && parsed.cheatSnapshot)
        ? sanitizeImportedMeta(parsed.cheatSnapshot, true) : null;
      if (m.cheat && typeof parsed.cheatPartsBackup === 'number' &&
          isFinite(parsed.cheatPartsBackup))
        m.cheatPartsBackup = Math.max(0, Math.floor(parsed.cheatPartsBackup) || 0);
      else delete m.cheatPartsBackup;
      if (!m.cheat) delete m.cheatSnapshot;
    }
    sanitizeStageCore(m);
    /* profile / titles / lifetime stats ride along in the save code */
    var keepMeta = meta; meta = m; ensureProfile(); meta = keepMeta;
    return m;
  }
  function parseSaveCode(code){
    var raw = String(code || '').replace(/\s+/g, '');
    if (!raw) return Promise.reject(new Error('empty'));
    var parts = raw.split('.');
    if (parts.length !== 3 || parts[0].indexOf('NCS') !== 0)
      return Promise.reject(new Error('format'));
    if (parts[0] !== 'NCS1') return Promise.reject(new Error('version'));
    var data = parts[1], check = parts[2].toLowerCase();
    if (!/^[gp][A-Za-z0-9_-]+$/.test(data) || !/^[0-9a-f]{8}$/.test(check))
      return Promise.reject(new Error('format'));
    if (fnv1a(data) !== check) return Promise.reject(new Error('checksum'));
    var bytes;
    try { bytes = b64urlToBytes(data.slice(1)); }
    catch(e){ return Promise.reject(new Error('format')); }
    var plain = data.charAt(0) === 'g' ? gunzipBytes(bytes) : Promise.resolve(bytes);
    return plain.then(function(buf){
      var payload;
      try { payload = JSON.parse(new TextDecoder().decode(buf)); }
      catch(e){ throw new Error('corrupt'); }
      if (!payload || payload.app !== 'nc-survivor' || payload.v !== 1)
        throw new Error('version');
      var m = sanitizeImportedMeta(payload.meta);
      if (!m) throw new Error('shape');
      return { meta:m, ts:Number(payload.ts) || 0 };
    });
  }
  function saveCodeErrorText(err){
    var k = err && err.message;
    if (k === 'empty') return '還沒貼上存檔碼 — 把 NCS1. 開頭的那串文字貼進匯入欄位。';
    if (k === 'version') return '這串存檔碼的版本不支援（需要 NCS1 開頭）。目前進度沒有被覆蓋。';
    if (k === 'checksum') return '校驗失敗：存檔碼可能複製不完整或被改過。請整串重新複製再貼一次。目前進度沒有被覆蓋。';
    if (k === 'unsupported') return '這台裝置的瀏覽器太舊，解不開壓縮存檔碼。換新版瀏覽器再匯入。目前進度沒有被覆蓋。';
    if (k === 'corrupt' || k === 'shape') return '存檔碼內容損壞或不是本遊戲的進度。目前進度沒有被覆蓋。';
    return '這不是有效的存檔碼（格式錯誤）。請確認整串貼上、沒有少字。目前進度沒有被覆蓋。';
  }
  function importSummaryHTML(m, ts){
    var equippedN = SLOTS.filter(function(s){ return m.equipped[s.id]; }).length;
    var guildLine = '未加入幫派';
    if (m.guild && m.guild.id && GUILDS[m.guild.id]){
      var gp = m.guild.progress && m.guild.progress[m.guild.id];
      guildLine = GUILDS[m.guild.id].name + ' Lv.' + ((gp && gp.level) || 1) +
        ' · 代幣 ' + Math.max(0, Math.floor(m.guild.tokens) || 0);
    }
    var when = ts ? new Date(ts).toLocaleString('zh-TW') : '未知時間';
    return '存檔產生時間：<b>' + when + '</b><br>' +
      '街頭等級 <b>Lv.' + m.streetLevel + '</b> · P幣 <b>' +
      (m.cheat ? '∞（金手指）' : m.parts) + '</b> · 出戰 <b>' +
      m.runs + '</b> 局 · 最佳存活 <b>' + fmtTime(m.bestTime) + '</b><br>' +
      '背包裝備 <b>' + m.inventory.length + '</b> 件 · 已穿戴 <b>' + equippedN + ' / 5</b> · ' +
      '職業 <b>' + CLASSES[m.selectedClass].name + '</b><br>幫派：<b>' + guildLine + '</b><br>' +
      '玩家 <b>' + escHtml((m.profile && m.profile.name) || '無名傭兵') + '</b>' +
      ((m.profile && m.profile.title && titleById(m.profile.title))
        ? '「' + titleById(m.profile.title).name + '」' : '') + '<br>' +
      '關卡解鎖 <b>' + (m.cheat ? '全解鎖（金手指）' : m.stage.unlocked + ' / 3') + '</b> · 核心碎片 <b>' + m.core.shards + '</b> · 核心節點總等級 <b>' +
      CORE_NODES.reduce(function(sum,n){ return sum + (m.core.nodes[n.id]||0); }, 0) + '</b>';
  }
  function applyImportedMeta(m){
    meta = m;
    ensureGuild();
    ensureStageCore();
    bestTime = meta.bestTime || 0;
    selectedClass = meta.selectedClass;
    if (meta.audio){
      if (typeof meta.audio.on === 'boolean') audio.on = meta.audio.on;
      if (typeof meta.audio.musicOn === 'boolean') audio.musicOn = meta.audio.musicOn;
      if (typeof meta.audio.musicVol === 'number') audio.musicVol = clamp(meta.audio.musicVol, 0, 1);
      if (typeof meta.audio.sfxVol === 'number') audio.sfxVol = clamp(meta.audio.sfxVol, 0, 1);
    }
    bulkArm = null; invSelectedId = null; invDetailMsg = '';
    restoreSettings(); /* imported speed + quality preference */
    saveMeta();
    syncUnicornBtn();
    updateStreetUI();
    syncClassSelection();
    syncSoundButtons();
    applyVolumes();
    drawPortraits();
  }
  function hideSaveConfirm(){
    pendingImport = null;
    $('saveConfirm').hidden = true;
  }

  function syncClassSelection(deferHeavy){
    document.querySelectorAll('.classCard').forEach(function(x){
      var on = x.getAttribute('data-class') === selectedClass;
      x.classList.toggle('selected', on);
      x.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    syncDeploy();
    if (deferHeavy) deferAfterPaint(renderLoadout);
    else renderLoadout();
  }
  document.querySelectorAll('.classCard').forEach(function(card){
    card.addEventListener('click',function(){
      var id = card.getAttribute('data-class');
      if (id === selectedClass) return;
      askPickConfirm('確認更換人物？',
        '出戰人物換成「<b>' + escHtml(CLASSES[id].name) + '</b>」？<br>取消就維持目前的人物。',
        avatarCanvas(id, 112),
        function(){
          ensureAudio(); sfx('gem');
          selectedClass = id;
          meta.selectedClass = selectedClass; saveMeta();
          syncClassSelection(true);
        });
    });
  });
  $('weaponGrid').addEventListener('click',function(ev){
    var card = ev.target.closest ? ev.target.closest('[data-wstyle]') : null;
    if (!card) return;
    ensureAudio(); sfx('gem');
    if (!meta.weaponChoice) meta.weaponChoice = {};
    meta.weaponChoice[selectedClass] = card.getAttribute('data-wstyle');
    saveMeta();
    renderWeaponPick(); syncDeploy();
    deferAfterPaint(renderLoadout);
  });
  $('startBtn').addEventListener('click',startRun);
  $('stageGrid').addEventListener('click',function(ev){
    var card = ev.target.closest ? ev.target.closest('[data-stage]') : null;
    if (!card || card.disabled) return;
    var id = card.getAttribute('data-stage');
    if (id === selectedStage) return;
    var st = STAGES.filter(function(x){ return x.id === id; })[0];
    askPickConfirm('確認選擇關卡？',
      '出戰關卡選「<b>' + escHtml(st ? st.no + ' · ' + st.name : id) + '</b>」？<br>取消就維持目前的關卡。',
      '',
      function(){
        ensureAudio(); sfx('gem');
        selectedStage = id;
        meta.stage.selected = selectedStage; saveMeta();
        renderStageGrid();
      });
  });
  $('diffRow').addEventListener('click',function(ev){
    var chip = ev.target.closest ? ev.target.closest('[data-diff]') : null;
    if (!chip || chip.disabled) return;
    var id = chip.getAttribute('data-diff');
    var cur = (meta.stage.diffSel && meta.stage.diffSel[selectedStage]) || 'normal';
    if (id === cur) return;
    var df = DIFFS.filter(function(x){ return x.id === id; })[0];
    askPickConfirm('確認選擇難度？',
      '難度選「<b>' + escHtml(df ? df.name : id) + '</b>」？<br>取消就維持目前的難度。',
      '',
      function(){
        ensureAudio(); sfx('gem');
        if (!meta.stage.diffSel) meta.stage.diffSel = {};
        meta.stage.diffSel[selectedStage] = id;
        saveMeta();
        renderStageGrid();
      });
  });
  $('coreBtn').addEventListener('click',function(){ ensureAudio(); openCore('startOverlay'); });
  $('coreBtnOver').addEventListener('click',function(){ ensureAudio(); openCore('overOverlay'); });
  $('coreCloseBtn').addEventListener('click',function(){
    showOverlay(coreReturnTo);
    deferAfterPaint(updateStreetUI);
  });
  $('coreBody').addEventListener('click',function(ev){
    var refundBtn = ev.target.closest ? ev.target.closest('[data-core-refund]') : null;
    if (refundBtn && !refundBtn.disabled){
      ensureAudio();
      var invested = coreInvested();
      if (!invested.levels) return;
      if (!coreRefundArm){
        coreRefundArm = true; sfx('gem');
        renderCore('再點一次「確定返回」：全部核心節點歸零，P幣 ' + invested.parts +
          ' 與核心碎片 ' + invested.shards + ' 全額退回。');
        return;
      }
      coreRefundArm = false;
      CORE_NODES.forEach(function(n){ meta.core.nodes[n.id] = 0; });
      meta.parts += invested.parts;
      meta.core.shards += invested.shards;
      saveMeta(); sfx('evo');
      renderCore('點數已返回：核心節點全部重置，退回P幣 ' + invested.parts +
        '、核心碎片 ' + invested.shards + '。重新分配你的流派吧。');
      deferAfterPaint(updateStreetUI);
      return;
    }
    var btn = ev.target.closest ? ev.target.closest('[data-core-up]') : null;
    if (!btn || btn.disabled) return;
    var node = coreNode(btn.getAttribute('data-core-up')); if (!node) return;
    var lv = coreLv(node.id), cost = coreCost(node, lv);
    if (meta.streetLevel < node.unlock || lv >= node.max) return;
    if (meta.parts < cost.parts || meta.core.shards < cost.shards){
      renderCore('材料不足：需要P幣 ' + cost.parts + (cost.shards ? '、核心碎片 ' + cost.shards : '') +
        '。打一局結算帶回，通關關卡給更多碎片。');
      return;
    }
    coreRefundArm = false;
    meta.parts -= cost.parts; meta.core.shards -= cost.shards;
    meta.core.nodes[node.id] = lv + 1;
    saveMeta(); ensureAudio(); sfx('levelup');
    renderCore('「' + node.name + '」升到 Lv.' + (lv+1) + ' — ' + node.fx(lv+1) + '，永久生效，下一局自動套用。');
    deferAfterPaint(updateStreetUI);
  });
  $('nextStageBtn').addEventListener('click',function(){
    var idx = stageIndex(selectedStage);
    if (idx < 2 && stageUnlocked(STAGES[idx+1].id)){
      selectedStage = STAGES[idx+1].id;
      meta.stage.selected = selectedStage; saveMeta();
    }
    startRun();
  });
  $('equipBtn').addEventListener('click',function(){ ensureAudio(); invFilter='all'; openEquip('startOverlay'); });
  $('equipBtnOver').addEventListener('click',function(){ invFilter='all'; openEquip('overOverlay'); });
  $('equipCloseBtn').addEventListener('click',function(){
    bulkArm = null;
    closeInvDetail();
    showOverlay(equipReturnTo);
    deferAfterPaint(updateStreetUI);
  });
  $('guildBtn').addEventListener('click',function(){ ensureAudio(); openGuild('startOverlay'); });
  $('guildBtnOver').addEventListener('click',function(){ ensureAudio(); openGuild('overOverlay'); });
  $('guildCloseBtn').addEventListener('click',function(){
    showOverlay(guildReturnTo);
    deferAfterPaint(updateStreetUI);
  });
  $('blackMarketCloseBtn').addEventListener('click',function(){
    showOverlay(bmReturnTo);
    deferAfterPaint(updateStreetUI);
  });
  $('bmRefreshBtn').addEventListener('click',function(){ ensureAudio(); bmRefresh(); });
  $('slotSpinBtn').addEventListener('click',function(){ ensureAudio(); slotSpin(); });
  $('slotStops').addEventListener('click',function(ev){
    var stopBtn = ev.target.closest ? ev.target.closest('[data-slot-stop]') : null;
    if (!stopBtn || stopBtn.disabled) return;
    ensureAudio();
    slotStopReel(Number(stopBtn.getAttribute('data-slot-stop')));
  });
  $('slotReels').addEventListener('click',function(ev){
    var reel = ev.target.closest ? ev.target.closest('[data-slot-reel]') : null;
    if (!reel || !slotSpinning) return;
    ensureAudio();
    slotStopReel(Number(reel.getAttribute('data-slot-reel')));
  });
  document.addEventListener('keydown',function(ev){
    if (!slotSpinning || ev.repeat || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    var t = ev.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    var idx = { '1':0, '2':1, '3':2 }[ev.key];
    if (idx == null) return;
    if (!$('blackMarketOverlay').classList.contains('open')) return;
    ensureAudio();
    slotStopReel(idx);
  });
  $('slotBets').addEventListener('click',function(ev){
    var betBtn = ev.target.closest ? ev.target.closest('[data-slot-bet]') : null;
    if (!betBtn || betBtn.disabled || slotSpinning) return;
    ensureAudio();
    slotBet = Number(betBtn.getAttribute('data-slot-bet')) || 10;
    sfx('mark', 1.1);
    updateSlotUI();
  });
  $('slotModeManual').addEventListener('click',function(){
    ensureAudio(); sfx('mark', 0.95); slotBuzz(10); slotSetMode(false);
  });
  $('slotModeAuto').addEventListener('click',function(){
    ensureAudio(); sfx('mark', 1.25); slotBuzz(10); slotSetMode(true);
  });
  $('bmGrid').addEventListener('click',function(ev){
    var gambleBtn = ev.target.closest ? ev.target.closest('[data-bm-gamble]') : null;
    if (gambleBtn && !gambleBtn.disabled){
      ensureAudio();
      bmGamble(Number(gambleBtn.getAttribute('data-bm-gamble')));
      return;
    }
    var buyBtn = ev.target.closest ? ev.target.closest('[data-bm-buy]') : null;
    if (buyBtn && !buyBtn.disabled){
      ensureAudio();
      bmBuy(Number(buyBtn.getAttribute('data-bm-buy')));
    }
  });

  $('saveExportBtn').addEventListener('click',function(){
    ensureAudio();
    saveMsg('產生中…');
    makeSaveCode().then(function(code){
      var el = $('saveExportText');
      el.value = code;
      return copyText(code, el).then(function(copied){
        saveMsg(copied
          ? '✓ 存檔碼已複製（' + code.length + ' 字）— 貼到備忘錄或傳給自己保存，換手機貼回來就能還原。'
          : '存檔碼已產生（' + code.length + ' 字），但自動複製被擋下 — 長按上方文字全選複製保存。',
          copied ? 'ok' : '');
        sfx('level');
      });
    }).catch(function(){
      saveMsg('產生存檔碼失敗，請再試一次。目前進度不受影響。', 'err');
    });
  });
  $('saveCopyBtn').addEventListener('click',function(){
    var el = $('saveExportText');
    if (!el.value){ saveMsg('還沒有存檔碼 — 先按「產生存檔碼並複製」。', 'err'); return; }
    copyText(el.value, el).then(function(copied){
      saveMsg(copied ? '✓ 已再次複製存檔碼。'
        : '自動複製被擋下 — 長按存檔碼文字全選複製。', copied ? 'ok' : '');
    });
  });
  $('saveImportBtn').addEventListener('click',function(){
    ensureAudio();
    hideSaveConfirm();
    saveMsg('驗證中…');
    parseSaveCode($('saveImportText').value).then(function(result){
      pendingImport = result;
      $('saveSummary').innerHTML = importSummaryHTML(result.meta, result.ts);
      $('saveConfirm').hidden = false;
      saveMsg('驗證通過 — 確認下方內容無誤，再按「確認覆蓋並還原」。');
      $('saveConfirm').scrollIntoView({ behavior:'smooth', block:'nearest' });
    }).catch(function(err){
      hideSaveConfirm();
      saveMsg(saveCodeErrorText(err), 'err');
      sfx('hurt');
    });
  });
  $('saveImportClearBtn').addEventListener('click',function(){
    $('saveImportText').value = '';
    hideSaveConfirm();
    saveMsg('');
  });
  $('saveCancelBtn').addEventListener('click',function(){
    hideSaveConfirm();
    saveMsg('已取消匯入，目前進度沒有被覆蓋。');
  });
  $('saveConfirmBtn').addEventListener('click',function(){
    if (!pendingImport){ saveMsg('沒有待匯入的存檔碼 — 先貼上並驗證。', 'err'); return; }
    var m = pendingImport.meta;
    hideSaveConfirm();
    applyImportedMeta(m);
    $('saveImportText').value = '';
    saveMsg('✓ 還原完成：街頭 Lv.' + meta.streetLevel + ' · 背包 ' + meta.inventory.length +
      ' 件裝備 · 設定已套用。可以直接出戰。', 'ok');
    sfx('evo');
  });
  $('pauseBtn').addEventListener('click',function(){ ensureAudio(); pauseGame(); });
  $('speedBtn').addEventListener('click',function(ev){
    ev.stopPropagation(); ensureAudio(); cycleSpeed();
  });
  document.querySelectorAll('[data-quality]').forEach(function(b){
    b.addEventListener('click',function(){
      ensureAudio(); setQualityMode(b.getAttribute('data-quality'));
    });
  });
  $('sandeAutoBtn').addEventListener('click',function(ev){
    ev.stopPropagation(); ensureAudio();
    setSandeMode(sandeAuto ? 'manual' : 'auto');
  });
  $('resumeBtn').addEventListener('click',resumeGame);
  $('restartBtn1').addEventListener('click',function(){ if (G&&G.t>5) settle(); startRun(); });
  $('restartBtn2').addEventListener('click',startRun);
  $('changeClassBtn1').addEventListener('click',backToStart);
  $('changeClassBtn2').addEventListener('click',backToStart);
  /* settlement confirm: same road home as the corner 回首頁 button */
  $('settleConfirmBtn').addEventListener('click',backToStart);
  $('soundBtnVol').addEventListener('click',toggleSound);
  $('soundBtnStart').addEventListener('click',toggleSound);
  $('soundBtnPause').addEventListener('click',toggleSound);
  $('musicBtnVol').addEventListener('click',toggleMusic);
  $('muteAllBtn').addEventListener('click',toggleMuteAll);
  ['volBtnMenu','volBtnHud'].forEach(function(id){
    $(id).addEventListener('click',function(ev){
      ev.stopPropagation(); toggleVolPanel($(id));
    });
  });
  document.addEventListener('click',function(ev){
    var panel = $('volPanel');
    if (panel && panel.classList.contains('on') && !panel.contains(ev.target))
      closeVolPanel();
  });
  document.addEventListener('keydown',function(ev){
    if (ev.key === 'Escape') closeVolPanel();
  });
  $('musicBtnStart').addEventListener('click',toggleMusic);
  $('musicBtnPause').addEventListener('click',toggleMusic);
  document.querySelectorAll('.musicVol').forEach(function(el){
    el.addEventListener('input',function(){ ensureAudio(); audio.musicVol = Number(el.value)/100; applyVolumes(); });
  });
  document.querySelectorAll('.sfxVol').forEach(function(el){
    el.addEventListener('input',function(){ ensureAudio(); audio.sfxVol = Number(el.value)/100; applyVolumes(); });
    el.addEventListener('change',function(){ sfx('gem'); });
  });
  document.addEventListener('visibilitychange',function(){
    if (document.hidden && G && G.state==='playing') pauseGame();
  });

  /* ================= main loop =================
     Game speed scales simulated time only while playing. The sped-up step
     is split into fixed substeps (max 1/60s each) so collisions, cooldowns
     and timers behave exactly as at 1x — just more of them per frame.
     Pause / level-up never enter this branch, so they stay real-time. */
  var lastTs=performance.now(), dtSmooth=1/60;
  var overlayEls = null;
  function anyOverlayOpen(){
    if (!overlayEls) overlayEls = ['startOverlay','equipOverlay','guildOverlay',
      'coreOverlay','levelOverlay','pauseOverlay','overOverlay'].map($);
    for (var i=0;i<overlayEls.length;i++)
      if (overlayEls[i] && overlayEls[i].classList.contains('open')) return true;
    return false;
  }
  function frame(ts){
    requestAnimationFrame(frame);
    var realDt=Math.min(0.05,Math.max(0,(ts-lastTs)/1000));
    lastTs=ts;
    /* smooth the frame time: a single long frame (GC, audio, image
       decode) used to move the world 3x as far in one step, reading
       as a teleport. Exponential smoothing spreads the catch-up over
       a few frames; sustained low fps still converges to real time. */
    dtSmooth += (realDt-dtSmooth)*0.45;
    var rawDt=dtSmooth;
    ambientT+=rawDt;
    if (G && G.state==='playing'){
      trackFps(realDt);
      var simDt=rawDt*perf.speed;
      if ((G.slowmo || 0) > 0){ G.slowmo -= rawDt; simDt *= 0.2; }
      if (G.hitstop>0){
        G.hitstop-=rawDt; /* hitstop is a real-time beat, not sped up */
        simDt*=0.12;
      }
      /* substep ceiling drops when frame time slips: simulating 6
         steps to catch up is what turns a dip into a spiral */
      var stepCap = perf.frameMs > 24 ? 2 : (perf.frameMs > 19.5 ? 3 : 6);
      var steps=Math.min(stepCap,Math.max(1,Math.ceil(simDt/(1/60))));
      var stepDt=simDt/steps;
      for (var s=0;s<steps;s++){
        if (!G || G.state!=='playing') break; /* level-up / death mid-frame */
        suppressHud = s<steps-1;
        update(stepDt);
      }
      suppressHud=false;
    } else if (G && G.state==='over'){
      dtSmooth=1/60;
      /* let particles finish behind the panel */
      updateParticles(rawDt);
      G.shake=Math.max(0,G.shake-rawDt*27);
      G.flash=Math.max(0,G.flash-rawDt*2.4);
    }
    /* Menu / level-up / pause / gear pages are full overlays: redrawing the
       whole combat scene behind them at 60fps was stealing the frame from
       taps, scrolling and card choices. The frozen last frame stays as the
       backdrop; combat resumes drawing the moment the overlay closes. */
    if (!document.hidden && !anyOverlayOpen()) draw();
  }
  /* UI press feedback: one delegated listener, short neon click, no lag */
  document.addEventListener('pointerdown',function(ev){
    var b=ev.target.closest&&ev.target.closest('button');
    if(!b||b.disabled) return;
    ensureAudio(); sfx('mark', b.classList.contains('bigBtn')?0.82:1.12);
    if(navigator.vibrate&&ev.pointerType==='touch') navigator.vibrate(6);
  },{passive:true});
  document.querySelectorAll('[data-quick]').forEach(function(b){
    b.addEventListener('click',function(){
      var q=b.getAttribute('data-quick');
      if(q==='equip') $('equipBtn').click();
      else if(q==='core') $('coreBtn').click();
      else if(q==='guild') $('guildBtn').click();
      else { var el=$('classHead'); if(el) el.scrollIntoView({behavior:REDUCED?'auto':'smooth',block:'start'}); }
    });
  });

  /* ================= i18n: 繁體中文 / English =================
     Dictionary-driven translation layer: DOM text nodes + attributes and
     canvas fillText/strokeText/measureText all pass through trText, so
     static markup, dynamically generated UI and in-game canvas labels
     switch together. Originals are kept per node to restore Chinese. */
  var I18N = {"確認":"Confirm","確認 · 回首頁":"Confirm · Home","自動緩時":"Auto Slow","返回上一頁":"Back","公開機率 · 每件上架獨立判定":"Published Odds · Rolled Per Piece","任何稀有度都可能上架，越高等越罕見，傳說更是天價":"Any rarity can appear — the higher, the rarer, and Legendary is priced like it","黑市 · 妮彩":"Black Market · Nicai","黑市商人":"Black Market Dealer","妮彩":"Nicai","點數返回":"Refund Points","賭骰打折":"Dice for Discount","刷新貨架":"Restock","已售出":"Sold","已賭過":"Gambled","購買":"Buy","原價":"Was","加價一成":"Price +10%","五同":"Five of a Kind","鐵支":"Four of a Kind","葫蘆":"Full House","順子":"Straight","三條":"Three of a Kind","兩對":"Two Pair","一對":"One Pair","散牌":"High Card","平手":"Tie","你贏了":"You Win","妮彩贏了":"Nicai Wins","擲骰中":"Rolling","霓虹骰局":"Neon Dice Duel","今日貨架":"Today's Stock","明日自動刷新":"Restocks Tomorrow","P幣不足":"Not Enough P-Coin","買定離手":"Sold, No Refunds","黑牆之外":"Beyond the Blackwall","噩夢":"Nightmare","首通獎勵":"First-Clear Bonus","一鍵裝最強":"Equip Best","清理弱裝":"Clean Weak Gear","只看更強":"Upgrades Only","鎖定保護":"Lock","解除鎖定":"Unlock","已鎖定":"Locked","品質":"Quality","連升至":"Upgrade to","保底":"Pity","一般掉落率":"Base drop rates","困難":"Hard","普通":"Normal","換頭貼改名":"Change Avatar / Name","換頭貼":"Change Avatar","改名":"Rename","目前頭貼":"Current Avatar","點選立即更換":"Tap to apply instantly","臺北城倖存者":"TAIPEI CITY SURVIVOR","臺北城":"Taipei City","P幣":"P-Coin","神經緩時":"Neural Slowtime","賽博精神病":"Cyberpsychosis","精神病值":"Psychosis","精神病":"Psychosis","暴走":"Berserk","緩時":"Slowtime","街頭武士":"Street Samurai","網路行者":"Netrunner","重裝傭兵":"Heavy Merc","刀客":"Bladesman","駭客":"Hacker","重裝":"Heavy","夜櫻會":"Night Sakura","深網教團":"Deep Net Cult","鋼獸幫":"Steel Beast Gang","企業保安":"Corp Security","亞當・碎骨型":"Adam the Bonebreaker","碎骨型":"Bonebreaker","街頭混混":"Street Punk","無人機":"Drone","三重街區":"Sanchong District","企業園區":"Corporate Park","黑牆邊界":"Blackwall Border","黑牆之外":"Beyond the Blackwall","出戰":"Deploy","選擇關卡":"Select Stage","選擇職業":"Select Class","選職業":"Class","裝備養成":"Gear","裝備背包":"Backpack","回首頁":"Home","角色數值":"Character Stats","已裝備":"Equipped","總能力":"Total Stats","核心強化":"Core Upgrades","幫派":"Gang","選幫派":"Choose Guild","裝備":"Gear","核心":"Core","幫派":"Gang","背包":"Backpack","商店":"Shop","結算":"Results","存檔碼":"Save Code","街頭等級":"Street Level","街頭聲望":"Street Cred","核心碎片":"Core Shards","傳說裝備":"Legendary Gear","傳奇傭兵":"Legendary Merc","無名傭兵":"Nameless Merc","傭兵階級":"Merc Rank","武器":"Weapon","義體手臂":"Cyberarms","神經系統":"Nervous System","護甲":"Armor","作業系統":"Operating System","未裝備":"Not Equipped","已裝備":"Equipped","裝備完整度":"Loadout","總評分":"Total Score","評分":"Score","傷害":"Damage","暴擊率":"Crit Rate","暴擊":"Crit","生命上限":"Max HP","生命":"HP","護盾":"Shield","移速":"Move Speed","移動速度":"Move Speed","攻擊速度":"Attack Speed","攻速":"Atk Speed","射速":"Fire Rate","經驗值":"XP","經驗":"XP","拾取範圍":"Pickup Range","回復":"Regen","減傷":"Damage Reduction","受傷":"Damage Taken","擊殺":"Kills","存活":"Survival","目標":"Goal","通關":"Clear","未通關":"Not Cleared","尚未通關":"Not Cleared","已解鎖":"Unlocked","未解鎖":"Locked","解鎖":"Unlock","升級":"Level Up","等級":"Level","技能":"Skill","主動技能":"Active Skill","被動技能":"Passive Skill","主動":"Active","被動":"Passive","新技能":"New Skill","覺醒":"Awakening","滿階":"Max Rank","冷卻":"Cooldown","音樂":"Music","音效":"SFX","音量":"Volume","全部靜音":"Mute All","取消靜音":"Unmute","音量設定":"Volume Settings","畫質":"Quality","自動":"Auto","流暢":"Smooth","標準":"Standard","華麗":"Fancy","開":"On","關":"Off","暫停":"Pause","繼續":"Resume","返回":"Back","確定":"Confirm","取消":"Cancel","關閉":"Close","語言":"Language","繁體中文":"繁體中文","設定":"Settings","操作":"Controls","音效與操作":"Audio & Controls","普通":"Common","稀有":"Rare","史詩":"Epic","傳說":"Legendary","強化":"Upgrade","卸下":"Unequip","裝上":"Equip","欄位":"Slot","格子":"Slot","目前":"Current","身上":"Equipped","比較":"Compare","上升":"Up","下降":"Down","成員":"Members","好感度":"Affinity","好感":"Affinity","對話":"Talk","送禮":"Gift","里程碑":"Milestone","獎勵":"Reward","每日任務":"Daily Quests","任務":"Quests","貢獻":"Contribution","代幣":"Tokens","加入":"Join","退出":"Leave","成就":"Achievements","已達成":"Completed","獎勵":"Reward","累積擊殺":"Total Kills","首次通關":"First Clear","初次出戰":"First Run","稱號":"Title","檔案":"Profile","名字":"Name","頭像":"Avatar","紙娃娃":"Paper Doll","中央角色":"Center Character","今晚的威脅":"Tonight's Threats","你":"You","敵人":"Enemies","幫派":"Gang","關卡":"Stage","下一關":"Next Stage","最佳存活":"Best Survival","最佳":"Best","紀錄":"Record","時間":"Time","波次":"Wave","連殺":"Kill Streak","經驗條":"XP Bar","血條":"HP Bar","充能":"Charge","滿格":"Full","變身":"Transform","虛弱":"Weakened","義體":"Cyberware","流派":"Style","專屬武器":"Signature Weapon","專屬":"Signature","普攻":"Basic Attack","範圍":"Range","射程":"Range","連鎖":"Chain","控制":"Control","追蹤":"Homing","持續":"Sustain","燃燒":"Burn","擊退":"Knockback","爆發":"Burst","速度":"Speed","攻擊":"Attack","生存":"Survival","屬性":"Stats","全屬性":"All Stats","提升":"Boost","增加":"Increase","減少":"Reduce","獲得":"Gain","掉落":"Drop","拾取":"Pickup","磁吸":"Magnet","修復噴霧":"Repair Spray","磁吸核心":"Magnet Core","清場彈":"EMP Charge","道具":"Items","晶片":"Chips","菁英":"Elite","飛彈":"Missiles","衝鋒":"Charge","砸地":"Slam","散射":"Scatter","彈幕":"Barrage","預警":"Telegraph","走位":"Reposition","閃":"Dodge","清場":"Clearing","包圍":"Surround","突進":"Dash","斬擊":"Slash","射擊":"Shoot","子彈":"Bullets","敵彈":"Enemy Bullets","反彈":"Reflect","爆炸":"Explode","連鎖爆炸":"Chain Explosion","吸血":"Lifesteal","命中":"Hit","回復生命":"Heal","回血":"Heal","再生":"Regen","衝擊波":"Shockwave","殘影":"Afterimage","衝刺":"Dash","電弧":"Arc","麻痺":"Paralyze","中毒":"Poison","標記":"Tag","引爆":"Detonate","黑牆":"Blackwall","企業":"Corp","街頭":"Street","雨夜":"Rainy Night","巷口":"Alley","騎樓":"Arcade","鐵皮屋簷":"Tin Eaves","檳榔攤":"Betel Stand","濕柏油":"Wet Asphalt","像素":"Pixel","霓虹":"Neon","夜市":"Night Market","武士刀":"Katana","散彈槍":"Shotgun","智能衝鋒槍":"Smart SMG","居合刀":"Iaido Blade","雙刀":"Twin Blades","大太刀":"Odachi","電磁刀":"Arc Blade","智能彈":"Smart Rounds","病毒彈":"Virus Rounds","蜂群導彈":"Swarm Missiles","螳螂刃":"Mantis Blades","螳螂刀":"Mantis Blades","粒子鎌線":"Particle Scythe","金剛手臂":"Gorilla Arms","手炮":"Hand Cannon","奈米護盾":"Nano Shield","反入侵光環防護罩":"Anti-Intrusion Aura Shield","反入侵光環":"Anti-Intrusion Aura","黑牆絕對防壁":"Blackwall Absolute Barrier","新手推薦":"Beginner Pick","容錯最高":"Most Forgiving","操作最簡單":"Simplest to Play","噬血義體":"Blooddrinker","加速義體":"Speedware","武士刀旋風":"Katana Vortex","駭客電弧":"Hacker Arc","智慧槍追蹤彈":"Smart Homing Rounds","超頻核心":"Overclock Core","緩時核心":"Slowtime Core","不死核心":"Undying Core","疾風核心":"Gale Core","刀氣核心":"Blade Aura Core","弱點核心":"Weakpoint Core","充能核心":"Charge Core","堡壘核心":"Fortress Core","狂化核心":"Frenzy Core","核心節點":"Core Node","街頭武士刀":"Street Katana","防彈夾克":"Bulletproof Jacket","四流派":"Four Styles","拔刀爆發":"Draw Burst","攻速連斬":"Rapid Slashes","大範圍重擊":"Wide Heavy Strike","斬擊電弧鏈":"Arc Slash Chain","覺醒特效":"Awakened FX","特效進階":"FX Upgrade","特效":"FX","光軌":"Light Trail","刀氣":"Blade Aura","刀光":"Blade Flash","力場":"Force Field","脈衝":"Pulse","光環":"Aura","粒子":"Particles","火花":"Sparks","閃光":"Flash","下一局":"Next Run","本局":"This Run","每局":"Each Run","局外":"Meta","局內":"In-Run","開局":"Run Start","結算帶回":"Results Bring Back","帶回":"Bring Back","累積":"Accumulate","生效":"Active","永久生效":"Permanent","產生存檔碼並複製":"Generate & Copy Save Code","產生存檔碼":"Generate Save Code","存檔碼並複製":"Save Code & Copy","複製":"Copy","貼上":"Paste","匯入":"Import","驗證":"Verify","覆蓋":"Overwrite","還原":"Restore","備份":"Backup","目前進度":"Current Progress","進度":"Progress","保存":"Saved","保存在":"Saved in","這台裝置":"This Device","瀏覽器":"Browser","換手機":"Switch Phone","清除":"Clears","資料":"Data","校驗":"Checksum","格式":"Format","失敗":"Failed","成功":"Success","錯誤":"Error","損壞":"Corrupted","不支援":"Unsupported","版本":"Version","請再試一次":"Please Try Again","再試一次":"Try Again","不受影響":"Unaffected","沒有被覆蓋":"Not Overwritten","長按":"Long-Press","全選":"Select All","文字":"Text","按鈕":"Button","上方":"Above","下方":"Below","選擇一項":"Choose One","裝上身體":"Install","每次升級":"Each Level-Up","變強":"Strengthens","打不贏就跑":"Run If You Can't Win","跑不掉就拼":"Fight If You Can't Run","記得喊我名字":"Call My Name","消息有價，信任無價":"Info Has a Price, Trust Doesn't","暴走不是詛咒，是警報":"Berserk Isn't a Curse, It's an Alarm","聽懂警報的人，活得比較久":"Those Who Hear the Alarm Live Longer","三連發":"Triple Burst","空中壓制":"Air Suppression","保持移動":"Keep Moving","別在直線上停留":"Don't Stay in the Line","同時壓上":"Push at Once","活下去就是傳說":"Surviving Is the Legend","減速":"Slow","扇形":"Fan","切割":"Cut","前方":"Ahead","大片":"Wide Area","敵群":"Enemy Pack","紅色防火牆光幕":"Red Firewall Curtain","數據廢墟":"Data Ruins","訊號全是雜訊":"Signal Is All Noise","訊號":"Signal","雜訊":"Noise","防火牆":"Firewall","廢墟":"Ruins","玻璃帷幕高樓":"Glass Towers","全息廣告":"Holo Ads","主場":"Home Turf","更硬更痛":"Tougher and Deadlier","掉落明顯更好":"Much Better Drops","最高掉落":"Best Drops","鎮壓型":"Suppression Type","守門人":"Gatekeeper","最終":"Final","規格":"Spec","階段":"Phase","第一階段":"Phase One","全義體":"Full-Cyberware","企業殺手":"Corp Killer","超載":"Overload","全開":"Full Blast","安靜了三秒":"Went Quiet for Three Seconds","整條街":"Whole Street","清掉":"Clear Out","腳下職業色光圈":"Class-Colour Ring Underfoot","方向光錐箭頭":"Direction Light-Cone Arrow","頭頂職業色三角":"Class-Colour Triangle Overhead","被打時畫面紅閃震動，紅色箭簇指向攻擊來源":"When hit the screen flashes red and shakes; red chevrons point at the attacker","腳下黃圈":"Yellow Ring Underfoot","頭頂黃色標記":"Yellow Marker Overhead","紅色標記環":"Red Marker Rings","特效也不會蓋住你":"FX Won't Bury You","輪番壓上":"Take Turns Pushing In","遠射":"Ranged Fire","三連發加":"Triple Burst Plus","別被堵死":"Don't Get Cornered","四面八方包圍":"Surround From All Sides","莫西干與球棒":"Mohawks and Bats","球棒":"Bat","釘棒":"Nail Bat","紫褲":"Purple Pants","螢光綠":"Neon Green","暗紅刀光":"Dark-Red Blade Flash","蓄勢":"Wind-Up","閃爍":"Flashing","橫移":"Sidestep","故障彈":"Glitch Rounds","推高":"Raise","後排":"Back Line","優先切掉":"Kill First","頭頂金環":"Gold Ring Overhead","血厚攻高":"Tanky and Hard-Hitting","依幫派有":"By Gang:","地面與直線紅色預警可閃":"Dodge Red Ground and Line Telegraphs","地面紅圈":"Red Ground Circle","紅圈":"Red Circle","離開":"Leave","立刻":"Instantly","出現":"Appears","重擊地面":"Ground Slam","重拳砸地":"Heavy Ground Punch","範圍震波":"Shockwave","近身敵人":"Nearby Enemies","近身":"Melee","心跳脈衝":"Heartbeat Pulse","不死引擎":"Undying Engine","血月光環":"Blood Moon Aura","綠色回復粒子":"Green Heal Particles","全知晶片":"Omniscience Chip","青金光環":"Cyan-Gold Aura","自動吸附":"Auto-Attract","吸附":"Attract","數值再強化":"Stats Boosted Further","下一級覺醒":"Awakens Next Level","強化形態":"Enhanced Form","還沒覺醒":"Not Yet Awakened","覺醒需要搭配被動":"Awakening Needs Passive","需搭配指定被動":"Needs Designated Passive","指定":"Designated","紅標":"Red Tag","青標":"Cyan Tag","升級卡":"Level-Up Card","顯示":"Shows","缺的被動":"Missing Passive","缺":"Missing","處刑斬":"Execution Slash","終斬":"Final Slash","大弧光":"Great Arc","處刑標記":"Execution Mark","紅白爆閃":"Red-White Burst Flash","暴擊數字更大":"Bigger Crit Numbers","暴擊傷害倍率":"Crit Damage Multiplier","倍率":"Multiplier","立即回復":"Instantly Heal","點生命":"HP","點護盾":"Shield","快速再生":"Fast Regen","被打爆":"When Broken","反擊衝擊波":"Counter Shockwave","反擊力場":"Counter Field","青黃雙環":"Cyan-Yellow Twin Rings","紅黃雙重":"Red-Yellow Double","電弧光環纏身":"Arc Aura","纏身":"Wreathed","連鎖跳躍":"Chain Jumps","每跳":"Per Jump","跳向":"Jumps To","附近敵人":"Nearby Enemies","越密集越痛":"Denser Packs Hurt More","宿主死亡時擴散":"Spreads on Host Death","鄰居":"Neighbors","持續掉血":"Damage Over Time","植入病毒":"Implants a Virus","病毒":"Virus","擴散":"Spread","一發七顆彈丸":"Seven Pellets per Shot","彈丸":"Pellets","貼臉":"Point-Blank","冷卻長":"Long Cooldown","高速連發散彈":"Rapid-Fire Scatter","火力不停":"Nonstop Firepower","壓著整條街打":"Suppress the Whole Street","燃燒彈丸":"Incendiary Pellets","點燃敵人":"Ignites Enemies","持續燒血":"Burns Over Time","照亮夜街":"Lights the Night Street","衝擊彈丸":"Impact Pellets","強力擊退並震地":"Heavy Knockback and Ground Shake","震地":"Ground Shake","誰都別想貼身":"Nobody Gets Close","智能彈自動修正彈道":"Smart Rounds Auto-Correct","修正彈道":"Course-Correct","追蹤目標":"Track Targets","跑不掉":"No Escape","疊駭入標記":"Stack Hack Marks","駭入":"Hack","疊滿三層":"At Three Stacks","三層":"Three Stacks","範圍傷害":"Area Damage","慢速大弧橫掃":"Slow Wide Arc Sweep","一刀清出空間":"One Swing Clears Space","清出空間":"Clear Space","蓄勢後一閃拔刀":"Charged Iai Draw","突進長距離斬擊":"Long-Range Dash Slash","單發傷害最高":"Highest Single Hit","冷卻最長":"Longest Cooldown","左右雙刀高速交替連斬":"Alternating Twin-Blade Slashes","第四斬雙刀交叉":"Fourth Slash Crosses Both Blades","貼身絞肉機":"Point-Blank Meat Grinder","短暫蓄力後轟出穿透炮彈":"Charged Piercing Shell","蓄力":"Charge","穿透炮彈":"Piercing Shell","命中範圍爆炸":"Explodes on Hit","全職業通用":"All Classes","通用":"Universal","不綁職業":"Not Class-Bound","額外多一個自動技能":"Grants an Extra Auto Skill","自動技能":"Auto Skill","推薦":"Recommended","加成生效":"Bonus Active","推薦加成":"Recommended Bonus","無懲罰":"No Penalty","懲罰":"Penalty","目前職業":"Current Class","照常觸發":"Triggers Normally","觸發":"Trigger","無專屬加成":"No Signature Bonus","專屬加成":"Signature Bonus","材料不足":"Not Enough Materials","打一局":"Play a Run","保證掉一件裝備":"Guaranteed Gear Drop","先打一局":"Play a Run First","隨機一件":"Random","直接進背包":"Straight to Backpack","已進背包":"Added to Backpack","到裝備頁可裝備":"Equip It on the Gear Page","兌換":"Exchange","補給包":"Supply Pack","立即獲得":"Gain Now","強化裝備用":"For Gear Upgrades","購買後自動裝備":"Auto-Equips on Purchase","開局消耗":"Consumed at Run Start","自動生效並消耗":"Auto-Activates and Is Consumed","已裝備，下一局開局":"Equipped, Next Run","商店換裝備":"Trade for Gear","下一局增益":"Next-Run Buff","增益":"Buff","火力全開":"Full Firepower","神經超頻":"Neural Overclock","鋼鐵之軀":"Body of Steel","小招靠擊殺充能":"Minor Skill Charges on Kills","核心讓它更常可用、停得更久":"Core Makes It More Available and Longer","更常可用":"More Available","停得更久":"Lasts Longer","所需擊殺":"Kills Required","衝刺留下":"Dash Leaves","傷害殘影":"Damage Afterimage","青白傷害殘影鏈":"Cyan-White Afterimage Chain","殘影鏈":"Afterimage Chain","速度線":"Speed Lines","青色":"Cyan","黃色":"Yellow","紅色":"Red","雙股青色光軌":"Twin Cyan Trails","每跳迸出火花":"Sparks per Jump","二連":"Double","刀光帶殘影拖尾":"Blade Flash with Afterimage Trail","拖尾":"Trail","環繞半徑":"Orbit Radius","半徑":"Radius","外環":"Outer Ring","內環":"Inner Ring","反向環繞":"Counter-Orbit","雙層龍捲":"Double Tornado","龍捲":"Tornado","三向刀氣齊發":"Three-Way Blade Aura","齊發":"Volley","齊射":"Volley","螺旋齊射":"Spiral Volley","連環爆炸":"Chain Explosions","大範圍":"Wide Area","超新星脈衝":"Supernova Pulse","雙重":"Double","每波":"Per Wave","追蹤彈帶光軌":"Homing Rounds with Trails","命中小範圍爆炸":"Small Explosion on Hit","小範圍":"Small Area","雙臂交叉揮出":"Crossed-Arms Swing","雙臂":"Both Arms","交叉斬":"Cross Slash","自動突進到最近敵人面前":"Dash to Nearest Enemy","最近敵人":"Nearest Enemy","連續三次":"Three Times in a Row","第三次大弧光":"Third Is a Great Arc","每斬":"Per Slash","覺醒：朝敵群":"Awakening: Into the Pack","覺醒：雙重":"Awakening: Double","覺醒：一次齊射":"Awakening: One Volley of","覺醒：連鎖跳躍":"Awakening: Chain Jumps to","覺醒：":"Awakening: ","暴走結束":"Berserk Ended","精神病值歸零":"Psychosis Reset","歸零":"Reset","暴走即將就緒":"Berserk Almost Ready","接近滿格":"Nearly Full","就緒":"Ready","反擊窗口":"Counter Window","窗口":"Window","飛彈齊射加密":"Denser Missile Volley","它也會開神經緩時了":"It Can Use Neural Slowtime Too","它也會開":"It Can Use It Too","留好你的神經緩時":"Save Your Neural Slowtime","鎖定":"Lock-On","衝鋒鎖定":"Charge Lock-On","重擊蓄勢":"Heavy Strike Wind-Up","登場":"Arrives","之後每":"Then Every","分鐘一隻":"Minutes","難度陡升":"Difficulty Spikes","拚最佳存活與核心碎片":"Chase Best Survival and Core Shards","拚存活與刷碎片":"Survive and Farm Shards","刷碎片":"Farm Shards","訊號接近":"Signal Approaching","正在清場":"Clearing the Field","秒後登場":"Seconds Until Arrival","終點":"Endpoint","打倒它就通關":"Defeat It to Clear","打倒它有裝備":"Defeat It for Gear","打倒它通關":"Defeat It to Clear","星 — 終點":"Star — Endpoint","擊墜":"Defeated","帶著":"Bring Home","回家強化":"and Upgrade","回家":"Home","現實無法按下退回鍵，但可以再打一次":"Reality Has No Undo Key, but You Can Run It Again","退回鍵":"Undo Key","義體全滿":"Cyberware Full","生命全回復":"Full Heal","全回復":"Full Heal","角色裝備總覽":"Loadout Overview","目前穿什麼、缺什麼":"What You're Wearing, What's Missing","穿什麼":"Wearing","這件正穿在身上":"Currently Worn","正穿在身上":"Currently Worn","能力已計入上方總能力面板":"Stats Included in the Panel Above","總能力面板":"Total Stats Panel","總能力":"Total Stats","能力":"Stats","面板":"Panel","計入":"Included","裝備貢獻：無":"Gear Contribution: None","裝備貢獻":"Gear Contribution","相關欄位未裝備或詞條為":"Slot Empty or Stat Is","詞條":"Stat","貢獻：無":"Contribution: None","無（":"None (","點欄位可篩選背包同欄位裝備":"Tap a Slot to Filter Backpack Gear","篩選":"Filter","同欄位":"Same Slot","點格看完整數值與逐項比較":"Tap for Full Stats and Comparison","完整數值":"Full Stats","數值":"Stats","逐項比較":"Line-by-Line Comparison","穿戴中":"Worn","穿戴":"Worn","目前穿戴":"Currently Worn","評分差":"Score Difference","格子底下是":"Below Each Slot Is","格子底是":"Slot Footer Shows","圖示下是等級與評分":"Level and Score Under Icons","圖示":"Icon","欄位未裝備 — 裝上即全部提升":"Slot Empty — Equip for a Full Boost","裝上即全部提升":"Equip for a Full Boost","背包是空的":"Backpack Is Empty","空的":"Empty","掉的裝備會落在這些格子裡":"Dropped Gear Lands in These Slots","菁英、Boss 與結算會掉落裝備":"Elites, Bosses and Results Drop Gear","菁英、Boss 與每局結算掉落":"Dropped by Elites, Bosses and Run Results","取得方式":"How to Get","取得":"Get","方式":"How","想換幫派先退出":"Leave Your Gang First to Switch","秒後加入":"Seconds Then Join","舊進度保留":"Old Progress Kept","舊幫派等級與成員好感都保留":"Old Gang Level and Affinity Kept","等級與好感保留":"Level and Affinity Kept","內不能加入任何幫派":"Cannot Join Any Gang Yet","各幫派的等級與好感會保留":"Gang Levels and Affinity Are Kept","確定退出":"Confirm Leave","再按一次":"Press Again","退出後":"After Leaving","秒冷卻":"s Cooldown","尚未加入幫派":"No Gang Yet","選一個幫派加入":"Choose a Gang to Join","選一個":"Choose One","加入後每局結算累積貢獻與每日任務":"Join to Earn Contribution and Daily Quests Each Run","戰鬥結算會自動累積":"Auto-Earns at Results","自動累積":"Auto-Earn","任務獎勵的":"Quest Reward","進度，幫派升級後專屬加成變強":"Progress; Gang Level-Ups Strengthen Its Bonus","幫派升級":"Gang Level-Up","成員都是":"Members Are","對話、送禮提升好感":"Talk and Gift to Raise Affinity","提升好感":"Raise Affinity","好感里程碑有獎勵":"Affinity Milestones Give Rewards","里程碑有獎勵":"Milestones Give Rewards","可在商店換裝備、P幣與下一局增益":"Trade for Gear, P-Coin and Next-Run Buffs","分解":"Salvage","一鍵分解低稀有度裝備":"Salvage Low-Rarity Gear","低稀有度":"Low Rarity","稀有度":"Rarity","背包容量":"Backpack Capacity","容量":"Capacity","圖例":"Legend","排序":"Sort","排最前":"First","永遠排最前":"Always First","其餘依":"Rest By","穿戴中永遠排最前":"Worn Always First","穿戴中的不會被分解":"Worn Gear Won't Be Salvaged","穿戴中的裝備未受影響":"Worn Gear Unaffected","再點一次紅色按鈕，確定分解":"Tap the Red Button Again to Salvage","紅色按鈕":"Red Button","覺醒條件達成":"Awakening Condition Met","覺醒條件":"Awakening Condition","條件達成":"Condition Met","還沒覺醒 — 缺搭配被動":"Not Awakened — Missing Passive","缺搭配被動":"Missing Paired Passive","搭配被動":"Paired Passive","覺醒搭檔：與主動技能":"Awakening Partner: Active Skill","覺醒搭檔":"Awakening Partner","搭檔":"Partner","湊齊後自動覺醒成":"Complete the Pair to Awaken Into","湊齊":"Complete","自動覺醒":"Auto-Awaken","三關全通，你是這座城的傳說":"All Three Stages Cleared — Legend of This City","三關全通":"All Three Stages Cleared","這座城的傳說":"Legend of This City","神經緩時 — 時間幾乎暫停":"Neural Slowtime — Time Nearly Stops","時間幾乎暫停":"Time Nearly Stops","遊戲速度切換":"Game Speed Toggle","遊戲速度":"Game Speed","速度切換":"Speed Toggle","倍":"x","計時、冷卻與音樂同步加速":"Timer, Cooldowns and Music Speed Up Together","同步加速":"Speed Up Together","計時":"Timer","加速（計時、冷卻、音樂同步加速，暫停與升級時不加速）":"Speed-Up (Timer, Cooldowns, Music; Not While Paused or Leveling)","暫停與升級時不加速":"Not While Paused or Leveling","每升一級解鎖新的核心節點":"Each Level Unlocks New Core Nodes","下一個節點":"Next Node","全部核心節點已解鎖":"All Core Nodes Unlocked","新核心節點可能已解鎖":"New Core Node May Be Unlocked","未解鎖 — 街頭聲望升到":"Locked — Raise Street Cred to","聲望升到":"Cred to","街頭等級升到":"Street Level Up to","先站得住，才有資格談夢想":"Stand Your Ground Before Talking Dreams","今日擊殺菁英或 Boss":"Defeat Elites or Bosses Today","今日":"Today","擊敗終點 Boss 通關":"Defeat the Endpoint Boss to Clear","賽博精神病暴走":"Cyberpsychosis Berserk","累積獲得傳說裝備":"Collect Legendary Gear","累積擊敗":"Defeat in Total","開啟神經緩時":"Activated Neural Slowtime","今日開啟神經緩時次數":"Neural Slowtime Uses Today","今日賽博精神病暴走次數":"Berserk Count Today","次數":"Count","次":"Times","今日累計擊殺敵人":"Enemies Defeated Today","今日累計存活時間":"Survival Time Today","累計":"Total","凌晨重置，結算自動累積":"Resets at Dawn, Auto-Counts at Results","凌晨重置":"Resets at Dawn","重置":"Reset","個每日任務可領獎":"Daily Quests Ready to Claim","可領獎":"Ready to Claim","領獎":"Claim","領取":"Claim","到幫派頁領取":"Claim on the Gang Page","每日任務賺取代幣":"Daily Quests Earn Tokens","賺取":"Earn","接近持平 · 看詞條取捨":"Nearly Even — Judge by Stats","接近持平":"Nearly Even","看詞條取捨":"Judge by Stats","點此打開裝備頁，看背包的":"Tap to Open Gear Page and View Backpack","點此打開裝備頁":"Tap to Open Gear Page","點此只看背包的":"Tap to View Backpack Only","點此查看與比較":"Tap to View and Compare","查看與比較":"View and Compare","點選看詳細與比較":"Tap for Details and Comparison","詳細與比較":"Details and Comparison","詳細":"Details","已裝備，總能力同步上升":"Equipped — Total Stats Up","總能力同步上升":"Total Stats Up","未裝備，先不影響總能力":"Not Equipped — No Effect on Total Stats Yet","先不影響總能力":"No Effect on Total Stats Yet","不影響":"No Effect","未裝備，比較評分已更新":"Not Equipped — Comparison Updated","比較評分已更新":"Comparison Updated","已更新":"Updated","與目前穿戴比較":"Compared to Worn","目前穿戴比較":"Worn Comparison","每局起始多帶一項隨機技能":"Start Each Run with a Random Skill","每局起始":"Run Start","多帶一項隨機技能":"Extra Random Skill","隨機技能":"Random Skill","隨機":"Random","菁英出現更頻繁，掉落更好":"Elites Appear More Often with Better Drops","出現更頻繁":"Appear More Often","更頻繁":"More Often","掉落更好":"Better Drops","更好":"Better","你在此幫派的舊進度":"Your Old Progress in This Gang","在此幫派":"In This Gang","舊進度":"Old Progress","全義體化企業殺手已鎖定你":"Full-Cyberware Corp Killer Has Locked Onto You","已鎖定你":"Has Locked Onto You","鎖定你":"Locked Onto You","倒下 — 這條街今晚歸你":"Down — This Street Is Yours Tonight","今晚歸你":"Yours Tonight","這條街今晚歸你":"This Street Is Yours Tonight","冷卻結束，可以加入幫派了":"Cooldown Over — You Can Join a Gang","冷卻結束":"Cooldown Over","可以加入幫派了":"You Can Join a Gang","永久生效，下一局自動套用":"Permanent, Auto-Applies Next Run","下一局自動套用":"Auto-Applies Next Run","自動套用":"Auto-Apply","套用":"Apply","永久生效、所有職業共用":"Permanent, Shared by All Classes","所有職業共用":"Shared by All Classes","共用":"Shared","存檔碼 · 換手機還原":"Save Code · Restore on a New Phone","換手機還原":"Restore on a New Phone","四種流派，普攻型態不同":"Four Styles, Different Basic Attacks","普攻型態不同":"Different Basic Attacks","普攻型態":"Basic Attack Form","普攻型態依流派":"Basic Attack by Style","依流派":"By Style","出戰武器流派":"Deploy Weapon Style","選擇出戰武器流派":"Select Deploy Weapon Style","出戰武器":"Deploy Weapon","每關終點":"Endpoint of Each Stage","把武士刀繞身旋轉":"Katana Orbits Around You","繞身旋轉":"Orbits Around You","定期釋放環形脈衝":"Periodic Ring Pulse","定期":"Periodic","環形脈衝":"Ring Pulse","環形":"Ring","三股青紅電弧":"Triple Cyan-Red Arcs","清彈，青黃雙環擴散全場":"Clears Bullets, Cyan-Yellow Rings Expand","清彈":"Clears Bullets","擴散全場":"Expand Across the Field","全場":"Whole Field","肉身是終端，靈魂是訊號":"Body Is the Terminal, Soul Is the Signal","肉身是終端":"Body Is the Terminal","靈魂是訊號":"Soul Is the Signal","門我看著。你去打你的仗":"I'll Watch the Door. Go Fight Your Fight","頭像（部分由稱號解鎖）":"Avatars (Some Unlocked by Titles)","部分由稱號解鎖":"Some Unlocked by Titles","編輯玩家檔案與稱號":"Edit Profile and Title","玩家檔案":"Player Profile","檔案 · 稱號":"Profile · Title","好感滿格：代幣":"Affinity Max: Tokens","聊了一會，好感":"Chatted a While, Affinity","聊了一會":"Chatted a While","已進背包，到裝備頁裝備":"Added to Backpack — Equip on Gear Page","到裝備頁裝備":"Equip on Gear Page","裝備頁":"Gear Page","扇形線切":"Fan Line Cut","震地重拳":"Ground-Slam Fist","突進雙斬":"Dash Twin Slash","蓄力炮擊":"Charged Cannon Shot","再打一次（刷星與碎片）":"Run Again (Farm Stars and Shards)","再打一次":"Run Again","刷星與碎片":"Farm Stars and Shards","刷星":"Farm Stars","臺北城倖存者遊戲畫面":"Taipei City Survivor Game Screen","遊戲畫面":"Game Screen","定期三向扇形刀氣齊發":"Periodic Three-Way Blade Aura Volley","三向扇形":"Three-Way Fan","傷害，強力擊退並回血":"Damage, Heavy Knockback and Heal","並回血":"and Heal","強力擊退":"Heavy Knockback","肌肉會騙人，傷疤不會":"Muscles Lie, Scars Don't","情報 · 檳榔攤眼線":"Intel · Betel Stand Informant","眼線":"Informant","情報":"Intel","別跟凜說我偷喝她的酒":"Don't Tell Rin I Drank Her Wine","教主 · 黑牆守門人":"Cult Leader · Blackwall Gatekeeper","教主":"Cult Leader","傳教士 · 街頭廣播":"Preacher · Street Broadcast","傳教士":"Preacher","街頭廣播":"Street Broadcast","肉身會倒下，頻率不會":"Bodies Fall, Frequencies Don't","重裝系加成：生命上限":"Heavy Bonus: Max HP","重裝系加成":"Heavy Bonus","近戰系加成：全傷害":"Melee Bonus: All Damage","近戰系加成":"Melee Bonus","駭客系加成：經驗值":"Hacker Bonus: XP","駭客系加成":"Hacker Bonus","系加成":"Bonus","全傷害":"All Damage","幫主 · 人形裝甲車":"Gang Leader · Human Armored Vehicle","幫主":"Gang Leader","人形裝甲車":"Human Armored Vehicle","改裝師 · 義體工匠":"Modder · Cyberware Craftsman","改裝師":"Modder","義體工匠":"Cyberware Craftsman","隊醫 · 兼舉重冠軍":"Medic · Weightlifting Champion","隊醫":"Medic","舉重冠軍":"Weightlifting Champion","守門人 · 夜班警衛":"Gatekeeper · Night Guard","夜班警衛":"Night Guard","會長 · 一刀流":"President · One-Blade Style","會長":"President","一刀流":"One-Blade Style","元老 · 磨刀師":"Elder · Blade Sharpener","元老":"Elder","磨刀師":"Blade Sharpener","副手 · 巷戰教官":"Lieutenant · Alley Combat Instructor","副手":"Lieutenant","巷戰教官":"Alley Combat Instructor","下一局 · 火力全開":"Next Run · Full Firepower","下一局 · 鋼鐵之軀":"Next Run · Body of Steel","下一局 · 神經超頻":"Next Run · Neural Overclock","推薦裝備 · 空欄位":"Recommended Gear · Empty Slot","空欄位":"Empty Slot","欄位目前未裝備，評分":"Slot Empty, Score","可裝，點此查看與比較":"Can Equip — Tap to View and Compare","可裝":"Can Equip","傷害 +8% 已計入":"Damage +8% Included","專屬武器類別":"Signature Weapon Category","武器類別":"Weapon Category","基礎 8% + 裝備":"Base 8% + Gear","基礎":"Base","紙娃娃 · 目前裝備":"Paper Doll · Current Gear","穿戴中排最前，其餘依":"Worn First, Rest By","送禮 · 15 P幣":"Gift · 15 P-Coin","碎骨型 · 第二階段":"Bonebreaker · Phase Two","碎骨型 · 最終階段":"Bonebreaker · Final Phase","第二階段":"Phase Two","最終階段":"Final Phase","碎骨型 MK-II":"Bonebreaker MK-II","碎骨型 · 黑牆型":"Bonebreaker · Blackwall Type","黑牆型":"Blackwall Type","選擇 · 點卡片裝上":"Select · Tap Card to Equip","點卡片裝上":"Tap Card to Equip","卡片":"Card","背包已滿，轉P幣":"Backpack Full — Converted to P-Coin","背包已滿":"Backpack Full","轉P幣":"Converted to P-Coin","職業色光圈是你，紅邊是敵人":"Class-Colour Ring Is You, Red Edge Is Enemy","紅邊是敵人":"Red Edge Is Enemy","黃圈是你":"Yellow Ring Is You","還原完成：街頭":"Restore Complete: Street","還原完成":"Restore Complete","護盾 SHIELD":"Shield SHIELD","結算帶回P幣與碎片":"Results Bring Back P-Coin and Shards","確認覆蓋目前進度":"Confirm Overwrite Current Progress","確認覆蓋並還原":"Confirm Overwrite and Restore","要匯入的存檔碼":"Save Code to Import","匯入：貼上存檔碼":"Import: Paste Save Code","把存檔碼貼在這裡":"Paste Save Code Here","貼在這裡":"Paste Here","開頭的那串文字貼進匯入欄位":"Paste the Text Into the Import Field","匯入欄位":"Import Field","還沒貼上存檔碼 — 把":"No Save Code Pasted Yet — Paste the","沒有待匯入的存檔碼 — 先貼上並驗證":"No Save Code to Import — Paste and Verify First","待匯入":"To Import","先貼上並驗證":"Paste and Verify First","驗證通過 — 確認下方內容無誤":"Verified — Check the Details Below","驗證通過":"Verified","確認下方內容無誤":"Check the Details Below","內容無誤":"Details Correct","再按":"Then Press","覆蓋後無法復原":"Cannot Be Undone After Overwrite","無法復原":"Cannot Be Undone","還沒備份目前進度的話":"If You Haven't Backed Up Yet","先按「取消」，產生目前的存檔碼保存，再回來匯入":"Press Cancel, Generate a Save Code, Then Come Back to Import","已取消匯入，目前進度沒有被覆蓋":"Import Cancelled — Progress Not Overwritten","已取消匯入":"Import Cancelled","尚未產生 — 按上方按鈕產生":"Not Generated Yet — Press the Button Above","按上方按鈕產生":"Press the Button Above","還沒有存檔碼 — 先按":"No Save Code Yet — Press First","自動複製被擋下 — 長按存檔碼文字全選複製":"Auto-Copy Blocked — Long-Press to Select and Copy","自動複製被擋下":"Auto-Copy Blocked","長按存檔碼文字全選複製":"Long-Press to Select All and Copy","你的存檔碼（產生後出現，長按可全選複製）":"Your Save Code (Appears After Generating; Long-Press to Copy)","產生後出現":"Appears After Generating","長按可全選複製":"Long-Press to Select and Copy","已再次複製存檔碼":"Save Code Copied Again","再次複製":"Copy Again","產生存檔碼失敗，請再試一次。目前進度不受影響":"Failed to Generate Save Code — Try Again. Progress Unaffected","校驗失敗：存檔碼可能複製不完整或被改過。請整串重新複製再貼一次。目前進度沒有被覆蓋":"Checksum Failed: Code May Be Incomplete or Altered. Copy the Whole String and Paste Again. Progress Not Overwritten","校驗失敗":"Checksum Failed","可能複製不完整或被改過":"May Be Incomplete or Altered","請整串重新複製再貼一次":"Copy the Whole String and Paste Again","這不是有效的存檔碼（格式錯誤）。請確認整串貼上、沒有少字。目前進度沒有被覆蓋":"Not a Valid Save Code (Bad Format). Paste the Whole String. Progress Not Overwritten","不是有效的存檔碼":"Not a Valid Save Code","有效的":"Valid","格式錯誤":"Bad Format","請確認整串貼上、沒有少字":"Paste the Whole String, Nothing Missing","這串存檔碼的版本不支援（需要 NCS1 開頭）。目前進度沒有被覆蓋":"Unsupported Save Code Version (Needs NCS1 Prefix). Progress Not Overwritten","版本不支援":"Unsupported Version","需要":"Needs","開頭":"Prefix","存檔碼內容損壞或不是本遊戲的進度。目前進度沒有被覆蓋":"Save Code Corrupted or Not From This Game. Progress Not Overwritten","內容損壞":"Content Corrupted","不是本遊戲的進度":"Not From This Game","本遊戲":"This Game","這台裝置的瀏覽器太舊，解不開壓縮存檔碼。換新版瀏覽器再匯入。目前進度沒有被覆蓋":"This Browser Is Too Old to Decode Compressed Save Codes. Use a Newer Browser. Progress Not Overwritten","瀏覽器太舊":"Browser Too Old","解不開壓縮存檔碼":"Cannot Decode Compressed Save Code","壓縮":"Compressed","換新版瀏覽器再匯入":"Use a Newer Browser to Import","字），但自動複製被擋下 — 長按上方文字全選複製保存":"Chars), but Auto-Copy Was Blocked — Long-Press to Copy and Save","長按上方文字全選複製保存":"Long-Press to Select, Copy and Save","字）— 貼到備忘錄或傳給自己保存，換手機貼回來就能還原":"Chars) — Save It in Notes or Send It to Yourself; Paste It Back on a New Phone to Restore","貼到備忘錄或傳給自己保存":"Save It in Notes or Send It to Yourself","備忘錄":"Notes","傳給自己":"Send to Yourself","換手機貼回來就能還原":"Paste Back on a New Phone to Restore","件裝備 · 設定已套用。可以直接出戰":"Gear · Settings Applied. Ready to Deploy","設定已套用":"Settings Applied","可以直接出戰":"Ready to Deploy","材料不足：需要P幣":"Not Enough Materials: Need P-Coin","需要P幣":"Need P-Coin","軍火箱開啟：獲得":"Arsenal Crate Opened: Got","軍火箱":"Arsenal Crate","開啟：獲得":"Opened: Got","獲得「":"Got “","幫派商店 · 代幣":"Gang Shop · Tokens","神經緩時已再次充滿":"Neural Slowtime Fully Charged Again","已再次充滿":"Fully Charged Again","碎骨型召喚企業保安":"Bonebreaker Summons Corp Security","召喚":"Summon","幫派頁":"Gang Page","畫質自動調整為":"Quality Auto-Adjusted to","自動調整為":"Auto-Adjusted to","優先保順暢":"Smoothness First","依 FPS 調整":"Adjusted by FPS","自動依 FPS 調整，手機建議自動或流暢":"Auto-Adjusts by FPS; Auto or Smooth Recommended on Mobile","手機建議自動或流暢":"Auto or Smooth Recommended on Mobile","手機建議":"Mobile Recommended","自動會依 FPS 調整特效與解析度，怪多技能多時優先保順暢":"Auto-Adjusts FX and Resolution by FPS; Smoothness First When Crowded","調整特效與解析度":"Adjust FX and Resolution","解析度":"Resolution","怪多技能多時":"When Crowded","戰鬥中按":"In Combat Press","或 F 切換":"or F to Toggle","切換":"Toggle","神經接口已連線":"Neural Link Connected","神經接口":"Neural Link","已連線":"Connected","延遲":"Latency","常用功能快捷列":"Quick Actions","快捷列":"Quick Bar","街頭等級與裝備":"Street Level and Gear","角色裝備欄位圖":"Loadout Slots","依欄位篩選背包":"Filter Backpack by Slot","篩選背包":"Filter Backpack","同流派再":"Same Style Extra","同流派":"Same Style","傷害並範圍爆炸":"Damage and Area Explosion","傷害並擊退敵人":"Damage and Knockback","擊殺給核心碎片":"Kills Grant Core Shards","持有 P幣":"P-Coin Held","持有":"Held","五個欄位已裝滿":"All Five Slots Filled","五個欄位":"Five Slots","已裝滿":"Filled","史詩裝備開始掉落":"Epic Gear Starts Dropping","傳說裝備開始掉落":"Legendary Gear Starts Dropping","開始掉落":"Starts Dropping","尚未加入幫派":"No Gang Yet","下一局增益已裝備":"Next-Run Buff Equipped","顯示背包全部裝備":"Show All Backpack Gear","顯示背包":"Show Backpack","全部裝備":"All Gear","街頭混混圍上來了":"Street Punks Closing In","圍上來了":"Closing In","深網教團駭客接入":"Deep Net Hacker Jacked In","接入":"Jacked In","企業保安與無人機":"Corp Security and Drones","神經緩時充滿":"Neural Slowtime Full","暴走反彈！敵彈被":"Berserk Reflect! Enemy Bullets","暴走反彈":"Berserk Reflect","就能讓主動技能":"Lets the Active Skill","未通關 — 目標":"Not Cleared — Goal","充能中 — 擊殺":"Charging — Kills","充能中":"Charging","黑牆之外 —":"Endless Mode —","核心強化：傷害":"Core Upgrade: Damage","已強化到上限":"Upgraded to Max","上限":"Max","已裝備 · 穿戴中":"Equipped · Worn","確定退出？再按一次":"Confirm Leave? Press Again","未解鎖 — 通關":"Locked — Clear","通關「黑牆邊界」":"Clear “Blackwall Border”","通關「":"Clear “","精神病值累積更快":"Psychosis Builds Faster","累積更快":"Builds Faster","精神病值累積加快":"Psychosis Builds Faster","累積加快":"Builds Faster","暴走充能":"Berserk Charge","經驗拾取範圍":"XP Pickup Range","命中回復造成傷害的":"Heals for a Portion of Damage Dealt","造成傷害的":"of Damage Dealt","命中吸血":"On-Hit Lifesteal","擊殺再回復":"Kills Heal Extra","再回復":"Heal Extra","生命，擊殺再回復":"HP, Kills Heal Extra","枚自動追蹤彈，每枚":"Auto-Homing Rounds, Each","自動追蹤彈":"Auto-Homing Rounds","每枚":"Each","刀氣外圈，接觸傷害":"Blade Aura Outer Ring, Contact Damage","接觸傷害":"Contact Damage","外圈":"Outer Ring","起連鎖 +1 跳":"Chain +1 Jump","連鎖 +1 跳":"Chain +1 Jump","跳）":"Jumps)","傷害，被擊殺者會爆炸連鎖":"Damage; Slain Enemies Explode and Chain","被擊殺者會爆炸連鎖":"Slain Enemies Explode and Chain","覺醒：外環 8 把刀半徑":"Awakening: Outer Ring of 8 Blades, Radius","把刀":"Blades","覺醒特效：雙重超新星脈衝":"Awakened FX: Double Supernova Pulse","覺醒特效：三股青紅電弧":"Awakened FX: Triple Cyan-Red Arcs","街頭 Cyberdeck":"Street Cyberdeck","護盾 +18、減傷":"Shield +18, Damage Reduction","全職業通用、無加成無懲罰":"All Classes, No Bonus No Penalty","無加成無懲罰":"No Bonus No Penalty","無加成":"No Bonus","專屬，非專屬無加成":"Signature; Non-Signature No Bonus","非專屬":"Non-Signature","專屬 傷害+8%":"Signature Damage +8%","專屬武器類別 +8%":"Signature Weapon Category +8%","推薦，目前職業照常觸發、無懲罰":"Recommended; Triggers Normally, No Penalty","推薦，目前職業無加成也不懲罰":"Recommended; No Bonus, No Penalty","無加成也不懲罰":"No Bonus, No Penalty","推薦：冷卻-20%、傷害+25%":"Recommended: Cooldown -20%, Damage +25%","冷卻-20% 傷害+25%":"Cooldown -20% Damage +25%","推薦加成生效：冷卻-20%、傷害+25%":"Recommended Bonus Active: Cooldown -20%, Damage +25%","自動觸發":"Auto-Triggers","已計入進場能力":"Included in Entry Stats","進場能力":"Entry Stats","進場自動套用":"Auto-Applies on Entry","進場":"Enter","幫派加成來自":"Gang Bonus From","幫派加成":"Gang Bonus","升級幫派可提升":"Upgrade Gang to Improve","升級幫派":"Upgrade Gang","背包裡還沒有":"Backpack Has No","還沒有":"None Yet","每日任務進行中":"Daily Quest in Progress","進行中":"In Progress","回歸直接恢復":"Restored on Return","秒才能加入幫派":"Seconds Before Joining a Gang","才能加入幫派":"Before Joining a Gang","完成：代幣":"Complete: Tokens","原本穿戴中":"Was Worn","夜櫻會刀手參戰":"Night Sakura Blades Join the Fight","夜櫻會刀手":"Night Sakura Blade","鋼獸幫重裝壓境":"Steel Beast Heavies Advance","鋼獸幫重裝":"Steel Beast Heavy","神經接口被鎖定":"Neural Link Locked","被鎖定":"Locked","打倒它，通關":"Defeat It to Clear","反擊力場爆發":"Counter Field Burst","覺醒搭檔：把":"Awakening Partner: Pair","配合（它":"Together (It","配合":"Together","覺醒條件湊齊":"Awakening Conditions Complete","幫派升到":"Gang Level Up to","專屬加成提升":"Signature Bonus Improved","加成提升":"Bonus Improved","每日任務可領獎":"Daily Quest Ready to Claim","件 · 已穿戴":"Gear · Worn","已穿戴":"Worn","核心節點總等級":"Total Core Node Level","總等級":"Total Level","存檔碼已複製":"Save Code Copied","存檔碼已產生":"Save Code Generated","已複製":"Copied","已產生":"Generated","義體手臂技能":"Cyberarm Skill","目前裝備總覽":"Current Loadout","裝備總覽":"Loadout","產生的存檔碼":"Generated Save Code","驗證並匯入":"Verify and Import","選擇出戰武器":"Select Deploy Weapon","街頭等級解鎖":"Street Level Unlock","裝備詳細資料":"Gear Details","詳細資料":"Details","局外永久強化":"Permanent Meta Upgrades","永久強化":"Permanent Upgrades","自動（目前":"Auto (Currently","智能衝鋒槍類":"Smart SMG Class","連鎖電弧跳躍":"Chain Arc Jumps","名敵人，每跳":"Enemies, Per Jump","弱點全在眼裡":"Weakpoints in Plain Sight","神經學習晶片":"Neural Learning Chip","學習晶片":"Learning Chip","螢幕邊緣紅光":"Red Screen-Edge Glow","螢幕邊緣":"Screen Edge","粒子鎌線義臂":"Particle Scythe Arm","街頭裝甲背心":"Street Armor Vest","裝甲背心":"Armor Vest","複合纖維外套":"Composite Fiber Coat","纖維外套":"Fiber Coat","黑市作業系統":"Black Market OS","黑市":"Black Market","超頻核心系統":"Overclock Core System","幽靈協議系統":"Ghost Protocol System","幽靈協議":"Ghost Protocol","幹部專屬軍火":"Officer-Only Arsenal","幹部":"Officer","軍火":"Arsenal","街頭武士核心":"Street Samurai Core","網路行者核心":"Netrunner Core","重裝傭兵核心":"Heavy Merc Core","神經緩時核心":"Neural Slowtime Core","電擊傷害":"Shock Damage","刀氣傷害":"Blade Aura Damage","無盡生存":"Endless Survival","出戰 1 局":"Deploy 1 Run","累積擊殺":"Total Kills","神經緩時大師":"Neural Slowtime Master","以目前職業":"With Current Class","職業倍率":"Class Multiplier","強化到":"Upgrade to","關閉裝備詳細":"Close Gear Details","選擇你的幫派":"Choose Your Gang","秒後可加入":"Seconds Until You Can Join","可加入":"Can Join","貢獻升":"Contribution Level Up","已有增益待用":"Buff Ready to Use","待用":"Ready","冷卻中，還要":"On Cooldown,","冷卻中":"On Cooldown","還要":"Remaining","確定要退出":"Confirm Leaving","一鍵分解完成":"Salvage Complete","一鍵分解":"Salvage All","神經接口警報":"Neural Link Alert","警報":"Alert","包圍圈形成":"Encirclement Forming","包圍圈":"Encirclement","菁英掉落裝備":"Elite Dropped Gear","打向最近敵人":"Fires at Nearest Enemy","選它直接覺醒":"Pick It to Awaken Now","直接覺醒":"Awaken Now","本被動":"This Passive","大招形態解放":"Ultimate Form Unleashed","滿階形態解放":"Max-Rank Form Unleashed","形態解放":"Form Unleashed","大招形態":"Ultimate Form","大招":"Ultimate","黑牆之外存活":"Endless Survival","存檔產生時間":"Save Generated At","產生時間":"Generated At","選關卡出戰":"Select Stage and Deploy","裝備資料庫":"Gear Database","資料庫":"Database","追蹤衝鋒槍":"Homing SMG","電磁衝鋒槍":"Arc SMG","病毒衝鋒槍":"Virus SMG","駭入衝鋒槍":"Hack SMG","泵動散彈槍":"Pump Shotgun","自動散彈槍":"Auto Shotgun","燃燒散彈槍":"Incendiary Shotgun","衝擊散彈槍":"Impact Shotgun","故障發射":"Glitch Launch","霓虹超新星":"Neon Supernova","螳螂刀義臂":"Mantis Blade Arm","加速神經束":"Speed Nerve Bundle","神經束":"Nerve Bundle","過載神經網":"Overload Neural Net","神經網":"Neural Net","反射增幅器":"Reflex Amplifier","增幅器":"Amplifier","狂化晶片組":"Frenzy Chipset","晶片組":"Chipset","奈米護甲衣":"Nano Armor Suit","護甲衣":"Armor Suit","回來了就好":"Good to Have You Back","與瘋狂共舞":"Dance with Madness","幫派軍火箱":"Gang Arsenal Crate","初入臺北城":"New to Taipei City","臺北城傭兵":"Taipei City Merc","傳說收藏家":"Legend Collector","收藏家":"Collector","解鎖稱號":"Title Unlocked","總能力不變":"Total Stats Unchanged","不變":"Unchanged","目前穿戴中":"Currently Worn","今日已送禮":"Gifted Today","已送禮":"Gifted","件未穿戴的":"Unworn Gear","未穿戴":"Unworn","全幫派混戰":"All-Gang Melee","混戰":"Melee","點右下按鈕":"Tap the Bottom-Right Button","右下按鈕":"Bottom-Right Button","企業無人機":"Corp Drone","手炮蓄力":"Hand Cannon Charging","搭檔已就緒":"Partner Ready","已就緒":"Ready","臺北城傳說":"Taipei City Legend","碎骨型剋星":"Bonebreaker Bane","剋星":"Bane","街頭狠角色":"Street Tough","狠角色":"Tough","未加入幫派":"No Gang","出戰目標":"Deploy Target","角色狀態":"Character Status","戰鬥資訊":"Combat Info","目前技能":"Current Skills","方向箭頭":"Direction Arrow","遊戲流程":"Game Flow","選關卡出戰 › 選職業 › 裝備養成 › 核心強化 › 幫派 › 結算帶回P幣與碎片":"Select Stage › Class › Gear › Core › Gang › Results Bring Back P-Coin and Shards","選關卡":"Select Stage","深網故障彈命中 — 精神病值上升":"Deep Net Glitch Round Hit — Psychosis Rising","精神病值上升":"Psychosis Rising","磁吸核心 — 全場經驗晶片飛來":"Magnet Core — All XP Chips Fly In","全場經驗晶片飛來":"All XP Chips Fly In","飛來":"Fly In","經驗晶片":"XP Chips","晶片飛向你時拖出青色光軌":"Chips Trail Cyan Light Toward You","飛向你時":"Toward You","移動拖出青色速度線與粒子":"Movement Trails Cyan Speed Lines and Particles","拖出":"Trails","胸口透出紅色心跳脈衝環":"Red Heartbeat Ring From the Chest","胸口":"Chest","透出":"Emits","心跳":"Heartbeat","全身迸出黃色電火花粒子":"Yellow Electric Sparks Burst Out","全身":"Whole Body","迸出":"Burst Out","電火花":"Electric Sparks","護盾變雙層旋轉力場環":"Shield Becomes Double Rotating Field Rings","雙層旋轉力場環":"Double Rotating Field Rings","旋轉":"Rotating","脈衝變雙環，擊退更強":"Pulse Becomes Double Ring, Stronger Knockback","擊退更強":"Stronger Knockback","命中迸出紅色血霧粒子":"Hits Burst Red Blood-Mist Particles","血霧":"Blood Mist","刀身拖出黃色光軌，定期揮出扇形刀氣":"Blade Trails Yellow Light, Periodic Fan Blade Aura","刀身":"Blade","揮出":"Swings Out","電弧變雙股青色光軌，每跳迸出火花":"Arc Becomes Twin Cyan Trails, Sparks per Jump","改為二連 X 斬，刀光帶殘影拖尾":"Becomes Double X Slash with Afterimage Trail","改為":"Becomes","追蹤彈帶光軌，命中小範圍爆炸":"Homing Rounds with Trails, Small Explosion on Hit","青黃雙環反擊力場，被打爆釋放衝擊波":"Cyan-Yellow Counter Field, Shockwave When Broken","被打爆釋放":"When Broken, Releases","釋放":"Releases","紅黃雙重心跳脈衝，不死引擎全開":"Red-Yellow Double Heartbeat Pulse, Undying Engine Full Blast","紅黃電弧光環纏身，擊殺連鎖爆炸":"Red-Yellow Arc Aura, Kills Chain-Explode","擊殺連鎖爆炸":"Kills Chain-Explode","血月光環，擊殺迸出綠色回復粒子":"Blood Moon Aura, Kills Burst Green Heal Particles","擊殺迸出":"Kills Burst","全知晶片青金光環，晶片自動吸附":"Omniscience Chip Cyan-Gold Aura, Chips Auto-Attract","處刑標記，暴擊紅白爆閃":"Execution Mark, Crit Red-White Burst","暴擊紅白爆閃":"Crit Red-White Burst","暴擊數字更大、紅色閃光":"Bigger Crit Numbers, Red Flash","三連處刑斬，終斬紅黃大弧光":"Triple Execution Slash, Final Red-Yellow Great Arc","外環 8 刀大半徑":"Outer Ring 8 Blades, Large Radius","大半徑":"Large Radius","7 枚蜂群導彈螺旋齊射，大範圍連環爆炸":"7 Swarm Missiles Spiral Volley, Wide Chain Explosions","一次齊射 7 枚蜂群導彈，每枚":"One Volley of 7 Swarm Missiles, Each","連續三次雙臂 X 型交叉斬，第三次大弧光，每斬":"Three Crossed-Arms X Slashes, Third a Great Arc, Per Slash","雙重超新星脈衝半徑":"Double Supernova Pulse Radius","連鎖跳躍 9 名敵人，每跳":"Chain Jumps to 9 Enemies, Per Jump","名敵人":"Enemies","黑牆故障爆發，連鎖 9 人":"Blackwall Glitch Burst, Chains 9 Targets","故障爆發":"Glitch Burst","人":"Targets","內環 6 刀反轉，刀氣外圈與粒子拖尾，三向刀氣齊發":"Inner Ring 6 Blades Reverse, Aura Outer Ring and Particle Trails, Three-Way Volley","反轉":"Reverse","刀氣外圈":"Aura Outer Ring","粒子拖尾":"Particle Trails","滿階：移速 +45%，拾取範圍 +65%，神經緩時所需擊殺 -8，緩時衝刺留下傷害殘影":"Max: Move Speed +45%, Pickup +65%, Slowtime Kills -8, Slowtime Dash Leaves Damage Afterimage","滿階：所有傷害 +88%，射速 +44%，暴擊率 +18%。擊殺會引發連鎖爆炸":"Max: All Damage +88%, Fire Rate +44%, Crit +18%. Kills Trigger Chain Explosions","所有傷害":"All Damage","擊殺會引發連鎖爆炸":"Kills Trigger Chain Explosions","引發":"Trigger","滿階：生命上限 +150，每秒回復 3 點，擊殺回血機率大幅提升":"Max: Max HP +150, Regen 3/s, Kill Heal Chance Greatly Up","每秒回復":"Regen per Second","每秒":"Per Second","點，擊殺回血機率大幅提升":"Kill Heal Chance Greatly Up","擊殺回血機率":"Kill Heal Chance","機率":"Chance","大幅提升":"Greatly Up","滿階：經驗值 +80%，拾取範圍 +45%，升級像喝水":"Max: XP +80%, Pickup +45%, Level-Ups Like Water","升級像喝水":"Level-Ups Like Water","滿階：110 點護盾快速再生，護盾被打爆時釋放反擊衝擊波":"Max: 110 Shield Fast Regen, Counter Shockwave When Broken","護盾被打爆時":"When Shield Breaks","滿階：暴擊率 +24%，暴擊傷害倍率":"Max: Crit +24%, Crit Damage Multiplier","滿階特效：神經緩時所需擊殺 -8，衝刺留下青白傷害殘影鏈":"Max FX: Slowtime Kills -8, Dash Leaves Cyan-White Afterimage Chain","特效維持進階形態，數值再強化；下一級覺醒":"FX Stays Enhanced, Stats Up; Awakens Next Level","維持進階形態":"Stays Enhanced Form","進階形態":"Enhanced Form","強化形態：數值提升到 5 級，但還沒覺醒。覺醒需要搭配被動":"Enhanced: Stats to Level 5, Not Yet Awakened. Awakening Needs Passive","數值提升到":"Stats to","級，但還沒覺醒":"Level, Not Yet Awakened","幫派總覽":"Gang Overview","總覽":"Overview","音樂音量":"Music Volume","音效音量":"SFX Volume","畫質模式":"Quality Mode","範圍砸地":"Area Slam","左上色標":"Top-Left Color Tag","色標":"Color Tag","背包排序":"Backpack Sort","背包格子":"Backpack Slots","幫派貢獻":"Gang Contribution","幫派代幣":"Gang Tokens","義體升級":"Cyberware Upgrade","繼續戰鬥":"Continue Fighting","重新開始":"Restart","你倒下了":"You Fell","本局評級":"Run Rating","評級":"Rating","街頭新血":"Street Newblood","新血":"Newblood","存活時間":"Survival Time","再來一局":"One More Run","主機介面":"Host Interface","幫派頻道":"Gang Channel","頻道":"Channel","義體安裝":"Cyberware Install","戰鬥凍結":"Combat Frozen","訊號中斷":"Signal Lost","武士刀類":"Katana Class","散彈槍類":"Shotgun Class","子彈追蹤":"Bullet Homing","麻痺連鎖":"Paralyze Chain","中毒擴散":"Poison Spread","標記引爆":"Mark Detonation","近距爆發":"Close-Range Burst","近距":"Close Range","連發壓制":"Rapid Suppression","火焰燃燒":"Flame Burn","擊退震地":"Knockback Quake","電磁衝鋒":"Arc SMG","自動散彈":"Auto Shotgun","黑牆介面":"Blackwall Interface","千刃龍捲":"Thousand-Blade Tornado","千刃":"Thousand Blades","黑牆崩落":"Blackwall Collapse","崩落":"Collapse","處刑弧光":"Execution Arc","定期發射":"Periodic Fire","清屏脈衝":"Screen-Clear Pulse","擴張協議":"Expansion Protocol","全域覆蓋":"Full Coverage","全技能範圍":"All Skill Range","範圍半徑":"Range Radius","跳躍範圍":"Jump Range","斬擊範圍":"Slash Range","爆炸範圍":"Blast Range","脈衝範圍":"Pulse Range","隨等級擴大":"grows with level","全部擴大":"All Expanded","整條街都在你的射程內":"the whole street is in range","覆蓋環擴大，技能邊緣拖出青色光軌":"coverage ring widens, cyan trails on skill edges","全域覆蓋環罩住整條街，青黃雙環標出最大射程":"coverage ring spans the street, cyan-yellow rings mark max range","清屏":"Screen Clear","血月引擎":"Blood Moon Engine","獵殺協議":"Hunt Protocol","處刑協議":"Execution Protocol","協議":"Protocol","疾風殘影":"Gale Afterimage","義體心臟":"Cyber Heart","奇點超頻":"Singularity Overclock","奇點":"Singularity","手炮義臂":"Hand Cannon Arm","首席駭客":"Chief Hacker","首席":"Chief","神經醫師":"Neural Doctor","醫師":"Doctor","清街行動":"Street-Clearing Op","站穩腳步":"Find Your Footing","時間竊賊":"Time Thief","獵殺菁英":"Elite Hunter","幣補給包":"Coin Supply Pack","核心屬性":"Core Stats","攻擊核心":"Attack Core","火力核心":"Firepower Core","生命核心":"Life Core","速度核心":"Speed Core","暴擊核心":"Crit Core","精神核心":"Psych Core","職業核心":"Class Core","神經核心":"Neural Core","暴走核心":"Berserk Core","目前裝備":"Current Gear","升級費用":"Upgrade Cost","費用":"Cost","街頭新星":"Street Rising Star","新星":"Rising Star","菁英獵手":"Elite Hunter","獵手":"Hunter","黑牆行者":"Blackwall Walker","行者":"Walker","夜櫻刀手":"Night Sakura Blade","深網駭客":"Deep Net Hacker","鋼獸重裝":"Steel Beast Heavy","暴走紅眼":"Berserk Red Eyes","紅眼":"Red Eyes","幫派剋星":"Gang Bane","下一階":"Next Rank","裝備加成":"Gear Bonus","卸下稱號":"Unequip Title","裝備稱號":"Equip Title","玩家名稱":"Player Name","儲存名稱":"Save Name","儲存":"Save","推薦換裝":"Recommended Swap","換裝":"Swap","保留目前":"Keep Current","換上":"Swap In","裝備評分":"Gear Score","能力相同":"Same Stats","相同":"Same","武器裝備":"Weapon Gear","裝備上身":"Gear Equipped","幣不足":"Not Enough Coin","不足":"Not Enough","背包（共":"Backpack (Total","共":"Total","貢獻進度":"Contribution Progress","累計貢獻":"Total Contribution","退出幫派":"Leave Gang","領取獎勵":"Claim Reward","生死之交":"Life-and-Death Bond","點頭之交":"Acquaintance","今日已聊":"Chatted Today","已聊":"Chatted","代幣不足":"Not Enough Tokens","其他幫派":"Other Gangs","已加入":"Joined","已退出":"Left","目前代幣":"Current Tokens","代幣剩餘":"Tokens Left","剩餘":"Left","已裝備「":"Equipped “","已卸下「":"Unequipped “","欄位變空":"Slot Emptied","變空":"Emptied","幫派混戰":"Gang Melee","碎骨訊號":"Bonebreaker Signal","全城追殺":"Citywide Hunt","追殺":"Hunt","按空白鍵":"Press Space","空白鍵":"Space","暴走變身":"Berserk Transform","菁英出現":"Elite Appears","掉落裝備":"Gear Drop","靠近拾取":"Walk Over to Pick Up","靠近":"Approach","時間回彈":"Time Rebound","散射蓄勢":"Scatter Wind-Up","刀光斬回":"Blade Slash Back","駭入轉向":"Hack Redirect","轉向":"Redirect","裝甲彈開":"Armor Deflect","彈開":"Deflect","拾取裝備":"Pick Up Gear","欄位空著":"Slot Empty","空著":"Empty","即將暴走":"Berserk Imminent","即將":"Imminent","每跳傷害":"Damage per Jump","斬擊傷害":"Slash Damage","每枚傷害":"Damage per Missile","脈衝傷害":"Pulse Damage","擊殺回復":"Kill Heal","暴擊倍率":"Crit Multiplier","立刻覺醒":"Awaken Now","覺醒形態":"Awakened Form","滿階形態":"Max-Rank Form","挑戰失敗":"Challenge Failed","完美通關":"Perfect Clear","漂亮通關":"Clean Clear","險勝通關":"Narrow Clear","險勝":"Narrow Win","漂亮":"Clean","完美":"Perfect","下一關「":"Next Stage “","已解鎖「":"Unlocked “","義體維修":"Cyberware Repair","維修":"Repair","幣交易所":"Coin Exchange","交易所":"Exchange","義體中心":"Cyberware Center","神經連結":"Neural Link","企業安保":"Corp Security","未來義體":"Future Cyberware","緩時體驗":"Slowtime Trial","訊號遺失":"Signal Lost","遺失":"Lost","體驗":"Trial","安保":"Security","連結":"Link","中心":"Center","下一階「街頭新星」：街頭":"Next Rank “Street Rising Star”: Street","收集頂級裝備，成為傳奇傭兵":"Collect Top Gear, Become a Legendary Merc","頂級裝備":"Top Gear","頂級":"Top","傳說裝備 0 件":"Legendary Gear 0","件":"Gear","裝備總評分":"Total Gear Score","再":"More","出戰 · 三重街區":"Deploy · Sanchong District","目標 05:00":"Goal 05:00","騎樓、鐵皮屋簷與檳榔攤的雨夜街區，各幫派輪番壓上。撐到":"Rainy-night district of arcades, tin eaves and betel stands; gangs push in turns. Survive to","玻璃帷幕高樓與全息廣告下，企業保安主場，敵人更硬更痛。撐到":"Glass towers and holo ads, corp security turf, tougher and deadlier. Survive to","擊敗 MK-II 通關，掉落明顯更好":"Defeat MK-II to Clear, Much Better Drops","未解鎖 — 通關「三重街區」後開啟":"Locked — Clear “Sanchong District” to Unlock","後開啟":"to Unlock","開啟":"Unlock","紅色防火牆光幕與數據廢墟之間，訊號全是雜訊。撐到":"Between red firewall curtains and data ruins, signal is all noise. Survive to","擊敗黑牆型通關——最高掉落與碎片":"Defeat Blackwall Type to Clear — Best Drops and Shards","臺北城通用街景，沒有終點。":"Taipei City streets, no endpoint.","沒有終點":"No Endpoint","碎骨型登場，之後每 3 分鐘再來一隻，難度陡升——拚存活與刷碎片":"Bonebreaker arrives, then one every 3 minutes, difficulty spikes — survive and farm shards","最佳存活 00:00":"Best Survival 00:00","像素雨夜，鐵皮屋簷、檳榔攤、濕柏油。選一個身分進場——一直移動，普攻自動朝最近的敵人出手，把整條街清掉。":"Pixel rainy night, tin eaves, betel stands, wet asphalt. Pick an identity and enter — keep moving, basic attacks auto-target the nearest enemy, clear the whole street.","選一個身分進場":"Pick an Identity and Enter","身分":"Identity","一直移動":"Keep Moving","普攻自動朝最近的敵人出手":"Basic Attacks Auto-Target the Nearest Enemy","朝最近的敵人出手":"Target the Nearest Enemy","出手":"Strike","把整條街清掉":"Clear the Whole Street","你是全場唯一腳下職業色光圈＋方向光錐箭頭＋頭頂職業色三角標記，敵人腳下都是紅色標記環，特效也不會蓋住你。":"You're the only one with a class-colour ground ring, direction light-cone arrow and class-colour overhead triangle; enemies have red rings, and FX won't bury you.","你是全場唯一":"You're the Only One","唯一":"Only","臺北城各幫派會輪番壓上：夜櫻會突進、深網教團遠射、鋼獸幫砸地、企業保安三連發；關卡有終點：撐到目標時間、擊敗終點 Boss 就通關解鎖下一關（黑牆之外保留）；5 分鐘後敵人血量、傷害與密度陡升，別戀戰。":"Taipei City gangs push in turns: Night Sakura dashes, Deep Net snipes, Steel Beast slams, corp security triple-bursts. Stages have endpoints: survive to the goal time and defeat the endpoint Boss to unlock the next stage (Endless stays). After 5 minutes enemy HP, damage and density spike — don't linger.","關卡有終點":"Stages Have Endpoints","撐到目標時間":"Survive to the Goal Time","目標時間":"Goal Time","就通關解鎖下一關":"to Clear and Unlock the Next Stage","黑牆之外保留":"Endless Stays","保留":"Stays","分鐘後敵人血量、傷害與密度陡升，別戀戰":"Minutes In, Enemy HP, Damage and Density Spike — Don't Linger","血量":"HP","密度":"Density","別戀戰":"Don't Linger","戀戰":"Linger","菁英與 Boss 明顯變強：菁英有衝鋒／砸地／散射專屬技能，碎骨型有飛彈齊射紅圈、衝鋒預警、扇形彈幕，還會開神經緩時突進連斬，全部看預警走位閃。":"Elites and Bosses are much stronger: elites have charge/slam/scatter skills; the Bonebreaker has missile red circles, charge telegraphs, fan barrages, and Neural Slowtime dash slashes — watch telegraphs and reposition.","明顯變強":"Much Stronger","飛彈齊射紅圈":"Missile Red Circles","衝鋒預警":"Charge Telegraphs","扇形彈幕":"Fan Barrages","還會開神經緩時突進連斬":"And Neural Slowtime Dash Slashes","突進連斬":"Dash Slashes","全部看預警走位閃":"Watch Telegraphs and Reposition","看預警":"Watch Telegraphs","走位閃":"Reposition","義體越強，腦子越燙：精神病值慢慢累積、滿格變身暴走（暴走充能裝備與核心可加快累積）。":"Stronger cyberware, hotter brain: psychosis builds slowly, full meter transforms into Berserk (Berserk-charge gear and core speed it up).","義體越強，腦子越燙":"Stronger Cyberware, Hotter Brain","腦子越燙":"Hotter Brain","慢慢累積":"Builds Slowly","滿格變身暴走":"Full Meter Transforms into Berserk","暴走充能裝備與核心可加快累積":"Berserk-Charge Gear and Core Speed It Up","可加快累積":"Speed It Up","加快":"Speed Up","神經緩時是小招：靠擊殺充能（42 名充滿，菁英 +8、Boss 直接充滿），充滿後開啟約 2 秒緩時——敵人與敵彈降至約 15% 速度、幾乎凝固，你維持高速穿梭。":"Neural Slowtime is the minor skill: charges on kills (42 to full, elites +8, Boss instant full), about 2s of slowtime — enemies and bullets drop to ~15% speed, nearly frozen, while you move at full speed.","神經緩時是小招":"Neural Slowtime Is the Minor Skill","是小招":"Is the Minor Skill","小招":"Minor Skill","靠擊殺充能":"Charges on Kills","名充滿":"Kills to Full","直接充滿":"Instant Full","充滿後開啟約":"When Full, About","秒緩時":"s of Slowtime","敵人與敵彈降至約":"Enemies and Bullets Drop to About","速度、幾乎凝固":"Speed, Nearly Frozen","幾乎凝固":"Nearly Frozen","凝固":"Frozen","你維持高速穿梭":"You Move at Full Speed","維持高速":"Full Speed","穿梭":"Move","每局帶回的P幣與核心碎片，用來升級局外「核心強化」——街頭聲望每升一級，解鎖新的核心節點":"P-Coin and Core Shards brought back each run upgrade meta Core Upgrades — each Street Cred level unlocks new core nodes","每局帶回的":"Brought Back Each Run","用來升級局外":"Upgrade Meta","街頭聲望每升一級":"Each Street Cred Level","解鎖新的核心節點":"Unlocks New Core Nodes","新的":"New","桌面：":"Desktop: ","或方向鍵移動；":"or Arrow Keys to Move; ","方向鍵移動":"Arrow Keys to Move","方向鍵":"Arrow Keys","移動":"Move","神經緩時是小招，靠擊殺充能（42 名充滿，菁英 +8、Boss 直接充滿），充滿按":"Neural Slowtime is the minor skill, charges on kills (42 to full, elites +8, Boss instant), press","開啟約 2 秒緩時：敵人與敵彈降至約 15% 速度、動作與粒子幾乎凝固，你維持高速並留下青黃殘影":"for about 2s slowtime: enemies and bullets at ~15% speed, motion and particles nearly frozen, you stay fast leaving cyan-yellow afterimages","動作與粒子幾乎凝固":"Motion and Particles Nearly Frozen","動作":"Motion","並留下青黃殘影":"Leaving Cyan-Yellow Afterimages","留下":"Leaving","青黃殘影":"Cyan-Yellow Afterimages","手機：按住畫面拖曳移動，右下霓虹圓環按鈕顯示充能進度，充滿發光脈動，點按開啟緩時":"Mobile: hold and drag to move; the bottom-right neon ring shows charge, glows when full — tap to activate slowtime","手機：":"Mobile: ","按住畫面拖曳移動":"Hold and Drag to Move","按住畫面":"Hold Screen","拖曳":"Drag","右下霓虹圓環按鈕顯示充能進度":"Bottom-Right Neon Ring Shows Charge","圓環按鈕":"Ring Button","充能進度":"Charge Progress","充滿發光脈動，點按開啟緩時":"Glows When Full — Tap to Activate Slowtime","發光脈動":"Glows and Pulses","點按開啟緩時":"Tap to Activate Slowtime","點按":"Tap","開啟緩時":"Activate Slowtime","賽博精神病靠擊殺、受傷、開啟神經緩時與裝義體慢慢累積（基礎累積偏慢，暴走充能裝備、幫派與「充能核心」加成會明顯加快），75/100 起閃爍提示暴走即將就緒，滿格變身暴走（基礎 8 秒，狂化核心可延長），結束歸零並虛弱 3 秒":"Cyberpsychosis builds from kills, damage taken, Neural Slowtime and installed cyberware (base rate is slow; Berserk-charge gear, gang and Charge Core speed it up). At 75/100 it flashes Berserk-ready; full meter transforms (base 8s, Frenzy Core extends), then resets with 3s weakness","靠擊殺、受傷、開啟神經緩時與裝義體慢慢累積":"Builds From Kills, Damage Taken, Neural Slowtime and Cyberware","裝義體":"Installed Cyberware","基礎累積偏慢":"Base Rate Is Slow","累積偏慢":"Slow Rate","偏慢":"Slow","暴走充能裝備、幫派與「充能核心」加成會明顯加快":"Berserk-Charge Gear, Guild and Charge Core Speed It Up","加成會明顯加快":"Bonuses Speed It Up","明顯加快":"Speed Up Notably","起閃爍提示暴走即將就緒":"Flashes Berserk-Ready","閃爍提示":"Flashes","提示":"Hint","基礎 8 秒，狂化核心可延長":"Base 8s, Frenzy Core Extends","可延長":"Extends","延長":"Extend","結束歸零並虛弱":"Then Resets with Weakness","結束":"End","並虛弱":"with Weakness","撿經驗晶片升級（黑底金邊晶片，越大顆經驗越多，附近的晶片會合併），三選一裝上新義體；道具掉落偏稀有——修復噴霧回血、磁吸核心吸全場晶片、EMP 清場彈清場，菁英與 Boss 掉裝備與 P幣，量少但品質好；主動技能（紅標）Lv.5 需搭配指定被動（青標）Lv.3 才覺醒成大招形態，升級卡會顯示覺醒進度與缺的被動；":"Pick up XP chips to level up (black chips with gold trim; bigger means more XP, nearby chips merge), choose 1 of 3 cyberware. Item drops are rare — Repair Spray heals, Magnet Core pulls all chips, EMP clears the field; elites and Bosses drop gear and P-Coin, few but high quality. Active skills (red) at Lv.5 need their designated passive (cyan) at Lv.3 to awaken into ultimate form; level-up cards show awakening progress and missing passives;","撿經驗晶片升級":"Pick Up XP Chips to Level Up","黑底金邊晶片":"Black Chips with Gold Trim","黑底金邊":"Black with Gold Trim","金邊":"Gold Trim","越大顆經驗越多":"Bigger Means More XP","附近的晶片會合併":"Nearby Chips Merge","附近":"Nearby","合併":"Merge","三選一裝上新義體":"Choose 1 of 3 Cyberware","三選一":"Choose 1 of 3","新義體":"New Cyberware","道具掉落偏稀有":"Item Drops Are Rare","偏稀有":"Rare","修復噴霧回血":"Repair Spray Heals","磁吸核心吸全場晶片":"Magnet Core Pulls All Chips","吸全場晶片":"Pulls All Chips","清場彈清場":"EMP Clears the Field","掉裝備與":"Drop Gear and","量少但品質好":"Few but High Quality","品質好":"High Quality","品質":"Quality","量少":"Few","才覺醒成大招形態":"to Awaken into Ultimate Form","覺醒成大招形態":"Awaken into Ultimate Form","升級卡會顯示覺醒進度與缺的被動":"Level-Up Cards Show Awakening Progress and Missing Passives","覺醒進度":"Awakening Progress","暫停，":"Pause, ","或戰鬥中":"or in Combat","按鈕切換":"Button Toggles","音樂與音效可分開開關：暗色 synthwave／lo-fi 爵士配樂——爵士九和弦 EP、沉重貝斯線、復古鼓機與黑膠雜訊；主畫面放鬆，戰鬥加層驅動，暴走與 Boss 再加速":"Music and SFX toggle separately: dark synthwave / lo-fi jazz score — jazz ninth-chord EP, heavy bassline, retro drum machine and vinyl crackle; relaxed on the menu, driving in combat, faster in Berserk and Boss fights","音樂與音效可分開開關":"Music and SFX Toggle Separately","可分開開關":"Toggle Separately","分開":"Separately","暗色":"Dark","爵士配樂":"Jazz Score","配樂":"Score","爵士九和弦":"Jazz Ninth Chords","九和弦":"Ninth Chords","沉重貝斯線":"Heavy Bassline","貝斯線":"Bassline","復古鼓機":"Retro Drum Machine","鼓機":"Drum Machine","黑膠雜訊":"Vinyl Crackle","黑膠":"Vinyl","主畫面放鬆":"Relaxed on the Menu","主畫面":"Menu","放鬆":"Relaxed","戰鬥加層驅動":"Driving in Combat","加層驅動":"Layered Drive","驅動":"Drive","暴走與 Boss 再加速":"Faster in Berserk and Boss Fights","再加速":"Faster","你 — 腳下職業色光圈＋方向光錐箭頭＋頭頂職業色三角，永遠找得到自己；敵人腳下是紅色標記環。被打時畫面紅閃震動，紅色箭簇指向攻擊來源":"You — class-colour ground ring, direction light-cone arrow and class-colour overhead triangle; always find yourself. Enemies have red rings. When hit, the screen flashes red and shakes, and red chevrons point at the attacker","永遠找得到自己":"Always Find Yourself","找得到自己":"Find Yourself","敵人腳下是紅色標記環":"Enemies Have Red Rings","腳下是":"Underfoot","街頭混混 — 螢光綠莫西干、機械臂螳螂刀，成群包圍撲上來":"Street Punks — neon-green mohawks, purple pants, nail bats; they swarm and surround you","成群包圍撲上來":"Swarm and Surround You","撲上來":"Lunge In","夜櫻會刀手 — 粉紅長髮、黑金櫻花和服、腰間武士刀，蓄勢後突進斬擊，別站直線":"Night Sakura Blades — pink-white hair, magenta kimono, neon pink blades; wind-up dash slash, don't stand in line","粉白長髮":"Pink-White Hair","長髮":"Long Hair","洋紅和服":"Magenta Kimono","和服":"Kimono","霓虹粉刀":"Neon Pink Blade","粉刀":"Pink Blade","蓄勢後突進斬擊":"Wind-Up Dash Slash","別站直線":"Don't Stand in Line","站直線":"Stand in Line","直線":"Line","深網教團駭客 — 黑兜帽長袍、金紋電路布滿全身與面具 — 遠程故障彈，被打中會推高精神病值":"Deep Net Hackers — pointed-hood robes, cyan arcs; ranged glitch rounds raise psychosis on hit","尖兜帽長袍":"Pointed-Hood Robes","兜帽":"Hood","長袍":"Robes","青色電弧":"Cyan Arcs","遠程故障彈":"Ranged Glitch Rounds","遠程":"Ranged","被打中會推高精神病值":"Raise Psychosis on Hit","被打中":"On Hit","推高精神病值":"Raise Psychosis","鋼獸幫重裝 — 灰黑巨型重裝甲、黃色電路紋與機械臂，近身會重擊地面":"Steel Beast Heavies — orange giant armor, horned red mask; ground slam up close","橘色巨型重裝":"Orange Giant Armor","橘色":"Orange","巨型":"Giant","牛角紅面甲":"Horned Red Mask","牛角":"Horns","面甲":"Mask","近身會重擊地面":"Ground Slam Up Close","重擊":"Heavy Strike","企業保安＋無人機 — 重裝甲企業保安、黃黑無人機 — 三連發與空中壓制，專門逼你走位":"Corp Security + Drones — white-yellow uniforms, yellow-black drones; triple bursts and air suppression force you to move","白黃制服白帽":"White-Yellow Uniforms and Caps","制服":"Uniform","白帽":"White Cap","黃黑無人機":"Yellow-Black Drones","三連發與空中壓制":"Triple Bursts and Air Suppression","專門逼你走位":"Force You to Move","逼你走位":"Force You to Move","菁英 — 頭頂金環，血厚攻高，依幫派有專屬技能（衝鋒／範圍砸地／散射彈），地面與直線紅色預警可閃；掉裝備":"Elites — gold ring overhead, tanky and hard-hitting, gang skills (charge / area slam / scatter); dodge red ground and line telegraphs; drop gear","衝鋒／範圍砸地／散射彈":"Charge / Area Slam / Scatter","散射彈":"Scatter Rounds","地面與直線":"Ground and Line","紅色預警":"Red Telegraphs","可閃":"Dodgeable","掉裝備":"Drop Gear","亞當・碎骨型 — 每關終點 Boss（4:20／6:00／7:00，後兩關是強化型）：招牌飛彈齊射（多個地面紅圈預警後爆炸，走位閃）、直線衝鋒預警、扇形彈幕、重擊、召喚保安；它也會開啟神經緩時高速連斬——用你的神經緩時或走位應對。三階段越打越瘋，打倒它通關":"Adam the Bonebreaker — endpoint Boss of each stage (5:00/6:00/7:00, later stages enhanced): signature missile volleys (red ground circles explode after telegraphs — reposition), line charge telegraphs, fan barrages, heavy strikes, summons security; it also uses Neural Slowtime dash slashes — answer with your own slowtime or positioning. Three phases, madder as it goes; defeat it to clear","後兩關是強化型":"Later Stages Enhanced","強化型":"Enhanced Type","招牌飛彈齊射":"Signature Missile Volleys","招牌":"Signature","多個地面紅圈預警後爆炸，走位閃":"Red Ground Circles Explode After Telegraphs — Reposition","多個":"Multiple","預警後爆炸":"Explode After Telegraphs","直線衝鋒預警":"Line Charge Telegraphs","召喚保安":"Summons Security","保安":"Security","它也會開啟神經緩時高速連斬":"It Also Uses Neural Slowtime Dash Slashes","高速連斬":"Dash Slashes","用你的神經緩時或走位應對":"Answer with Your Own Slowtime or Positioning","應對":"Answer","走位應對":"Positioning","三階段越打越瘋":"Three Phases, Madder as It Goes","越打越瘋":"Madder the Longer He Fights","禁止穿越":"No Crossing","數據回收":"Data Recovery","未知時間":"Unknown Time","背包裝備":"Backpack Gear","關卡解鎖":"Stage Unlocked","產生中":"Generating","驗證中":"Verifying","已選擇":"Selected","倖存者":"Survivor","綠更強":"Green Stronger","紅更弱":"Red Weaker","更強":"Stronger","更弱":"Weaker","升級花":"Upgrade Costs","花":"Costs","換職業":"Switch Class","碳纖維":"Carbon Fiber","鉻合金":"Chrome Alloy","衝鋒槍":"SMG","手槍":"Pistol","步槍":"Rifle","機槍":"Machine Gun","重槍":"Heavy Gun","霰彈":"Buckshot","散彈":"Scatter","居合":"Iaido","泵動":"Pump","鎌線":"Scythe","入侵":"Intrusion","已通關":"Cleared","無終點":"Endless","下一級":"Next Level","已滿級":"Max Level","暴走者":"Berserker","幣富豪":"Coin Tycoon","富豪":"Tycoon","後可用":"Available Later","裝備中":"Equipping","背包有":"Backpack Has","只看":"Show Only","送你":"Gives You","送禮給":"Gift to","背包依":"Backpack By","件換得":"Gear Exchanged For","接近中":"Approaching","連殺！":"Kill Streak!","蓄力中":"Charging","緩時中":"Slowtime Active","待覺醒":"Awaiting Awakening","還缺":"Still Missing","時覺醒":"Awakens Then","變強了":"Got Stronger","你撐到":"You Survived To","已出戰":"Deployed","機車行":"Scooter Shop","邊框":"Border","白底":"White Base","阿健":"A-Jian","雪乃":"Yukino","老刀":"Old Blade","機母":"Machine Mother","零號":"Zero","米拉":"Mira","回聲":"Echo","鐵牛":"Iron Ox","阿達":"A-Da","小美":"Xiaomei","石頭":"Stone","凜":"Rin","擊敗":"Defeat","每級":"Per Level","全部":"All","件換":"Gear For","信賴":"Trusted","熟識":"Familiar","陌生":"Stranger","刀數":"Blade Count","跳躍":"Jump","檳榔":"Betel","拉麵":"Ramen","修車":"Auto Repair","旅社":"Inn","五金":"Hardware","淨水":"Water","噴霧":"Spray","開打":"Fight","玩家":"Player","手臂":"Arms","神經":"Neural","系統":"System","義臂":"Cyberarm","午夜":"Midnight","故障":"Glitch","幽靈":"Ghost","北城":"Taipei City","清空":"Clear","桌面":"Desktop","已領取":"Claimed","任務「":"Quest “","增益「":"Buff “","分解「":"Salvage “","技能「":"Skill “","武器「":"Weapon “","稱號「":"Title “","出戰「":"Deploy “","解鎖「":"Unlock “","缺「":"Missing “","只看「":"Show Only “","目前「":"Current “","同流派「":"Same Style “","義體手臂「":"Cyberarms “","覺醒搭檔「":"Awakening Partner “","搭配被動「":"Paired Passive “","已加入「":"Joined “","已退出「":"Left “","送你「":"Gives You “","進入遊戲":"Enter Game","角色":"Character","設定/語言":"Settings / Language","返回主選單":"Back to Main Menu","主選單":"Main Menu","半黑半黃刺蝟頭、黑黃夾克、黃色墨鏡，黃色熱能刀不離手。居合爆發、雙刀連斬、大太刀橫掃、電磁刀帶電弧——貼身切割，越打越瘋。":"Half-shaved black hair, yellow-black high-collar jacket, cyber lines on his face, neon katana never leaves his hand. Iaido bursts, twin-blade combos, odachi sweeps, arc blade lightning — point-blank cutting, madder the longer he fights.","半剃黑髮":"Half-Shaved Black Hair","黃黑高領夾克":"Yellow-Black High-Collar Jacket","高領夾克":"High-Collar Jacket","臉側義體線路":"Cyber Lines on Face","霓虹武士刀不離手":"Neon Katana Never Leaves His Hand","不離手":"Never Leaves His Hand","居合爆發":"Iaido Bursts","雙刀連斬":"Twin-Blade Combos","大太刀橫掃":"Odachi Sweeps","電磁刀帶電弧":"Arc Blade Lightning","帶電弧":"With Arcs","貼身切割":"Point-Blank Cutting","被動：精神病累積 +40%，暴走來得更快；移速最高。":"Passive: Psychosis builds +40%, Berserk comes faster; highest move speed.","暴走來得更快":"Berserk Comes Faster","來得更快":"Comes Faster","移速最高":"Highest Move Speed","最高":"Highest","紫色長髮、黑底夾克纏著青色電路紋、青色墨鏡。智能衝鋒槍子彈會追蹤、麻痺、放毒、疊標記引爆；不碰你，也能燒掉你的神經。":"Purple long hair, black jacket wrapped in cyan arcs, circuit tattoos on her face. Smart SMG rounds track, paralyze, poison, stack marks and detonate; she never touches you, yet burns your nerves.","紫色長髮":"Purple Long Hair","紫色":"Purple","黑夾克纏著青色電弧":"Black Jacket Wrapped in Cyan Arcs","黑夾克":"Black Jacket","纏著":"Wrapped In","臉側電路紋":"Circuit Tattoos on Face","電路紋":"Circuit Tattoos","智能衝鋒槍子彈會追蹤、麻痺、放毒、疊標記引爆":"Smart SMG Rounds Track, Paralyze, Poison, Stack Marks and Detonate","子彈會追蹤":"Rounds Track","放毒":"Poison","疊標記引爆":"Stack Marks and Detonate","不碰你，也能燒掉你的神經":"Never Touches You, Yet Burns Your Nerves","不碰你":"Never Touches You","燒掉你的神經":"Burns Your Nerves","你的神經":"Your Nerves","被動：經驗值 +35%，升級最快；生命較低。":"Passive: XP +35%, fastest leveling; lower HP.","升級最快":"Fastest Leveling","生命較低":"Lower HP","較低":"Lower","橘紅長髮、紅色墨鏡，紅色重型戰術夾克掛滿彈藥包。散彈槍近距爆發、連發壓制、燃燒、衝擊震地；站著把火力吃下來，再還回去。":"Orange-red long hair, sunglasses, cybernetic face, high-collar heavy jacket, humanoid cyberarms with visible seams. Shotgun close bursts, rapid suppression, burning, impact quakes; he eats the fire standing, then returns it.","橘紅長髮":"Orange-Red Long Hair","橘紅":"Orange-Red","墨鏡":"Sunglasses","面部義體化":"Cybernetic Face","面部":"Face","高領重型夾克":"High-Collar Heavy Jacket","重型夾克":"Heavy Jacket","人形義體手臂看得出接縫":"Humanoid Cyberarms with Visible Seams","人形義體手臂":"Humanoid Cyberarms","看得出接縫":"Visible Seams","接縫":"Seams","散彈槍近距爆發":"Shotgun Close Bursts","衝擊震地":"Impact Quakes","站著把火力吃下來，再還回去":"Eats the Fire Standing, Then Returns It","站著把火力吃下來":"Eats the Fire Standing","火力":"Firepower","再還回去":"Then Returns It","還回去":"Returns It","被動：生命 175、自帶 40 護盾、受傷 -18%；移速較慢。":"Passive: HP 175, built-in 40 shield, damage taken -18%; slower move speed.","自帶":"Built-In","移速較慢":"Slower Move Speed","較慢":"Slower","三職業各有專屬武器類別與四種流派（下方選出戰武器，普攻型態跟著變）· 專屬武器傷害 +8%、同流派再 +6% · 義體手臂不綁職業，裝上多一個自動技能":"Three classes, each with a signature weapon category and four styles (pick deploy weapon below, basic attack changes) · Signature weapon damage +8%, same style +6% more · Cyberarms aren't class-bound and grant an extra auto skill","三職業各有專屬武器類別與四種流派":"Three Classes, Each with a Signature Weapon Category and Four Styles","各有":"Each With","下方選出戰武器，普攻型態跟著變":"Pick Deploy Weapon Below, Basic Attack Changes","下方選":"Pick Below","跟著變":"Changes","專屬武器傷害":"Signature Weapon Damage","義體手臂不綁職業，裝上多一個自動技能":"Cyberarms Aren't Class-Bound and Grant an Extra Auto Skill","裝上多一個自動技能":"Grant an Extra Auto Skill","多一個":"Extra","刀客 · 專屬武器：武士刀（四流派）":"Bladesman · Signature: Katana (Four Styles)","駭客 · 專屬武器：智能衝鋒槍（四流派）":"Hacker · Signature: Smart SMG (Four Styles)","重裝 · 專屬武器：散彈槍（四流派）":"Heavy · Signature: Shotgun (Four Styles)","街頭武士 · 武士刀類四流派，普攻型態不同 · 同流派武器裝備再 +6% 傷害":"Street Samurai · Four Katana Styles, Different Basic Attacks · Same-Style Gear +6% Damage","武士刀類四流派":"Four Katana Styles","同流派武器裝備再":"Same-Style Gear Extra","武器裝備再":"Gear Extra","蓄勢後一閃拔刀，突進長距離斬擊，單發傷害最高、冷卻最長。":"Charged flash draw, long-range dash slash, highest single-hit damage, longest cooldown.","左右雙刀高速交替連斬，第四斬雙刀交叉，貼身絞肉機。":"Alternating twin-blade slashes at high speed; fourth slash crosses both blades. Point-blank meat grinder.","慢速大弧橫掃，範圍與擊退最大，一刀清出空間。":"Slow wide arc sweep, max range and knockback, one swing clears space.","範圍與擊退最大":"Max Range and Knockback","斬擊命中後電弧跳向附近敵人，越密集越痛。":"On slash hit, arcs jump to nearby enemies; denser packs hurt more.","義體手臂（不綁職業，裝上額外多一個自動技能）：螳螂刀「突進雙斬」（街頭武士推薦） · 粒子鎌線「扇形線切」（網路行者推薦） · 金剛手臂「震地重拳」（重裝傭兵推薦） · 手炮「蓄力炮擊」（全職業通用）":"Cyberarms (not class-bound, grant an extra auto skill): Mantis Blades “Dash Twin Slash” (Samurai recommended) · Particle Scythe “Fan Line Cut” (Netrunner recommended) · Gorilla Arms “Ground-Slam Fist” (Heavy recommended) · Hand Cannon “Charged Cannon Shot” (all classes)","裝上額外多一個自動技能":"Grant an Extra Auto Skill","額外":"Extra","推薦）":"Recommended)","目前未裝備義體手臂 — 到「裝備養成」裝上任一型，戰鬥中自動觸發技能（HUD 顯示冷卻）。":"No cyberarms equipped — equip any type in Gear; it auto-triggers in combat (HUD shows cooldown).","目前未裝備義體手臂":"No Cyberarms Equipped","到「裝備養成」裝上任一型":"Equip Any Type in Gear","裝上任一型":"Equip Any Type","任一型":"Any Type","戰鬥中自動觸發技能":"Auto-Triggers in Combat","戰鬥中":"In Combat","顯示冷卻":"Shows Cooldown","雨夜巷口的刀手結社。不收保護費，只收「說到做到」的人。花瓣落地的速度，就是他們出手的速度——近身、乾淨、不留第二刀的機會。":"A bladesmen's society in rainy-night alleys. They don't take protection money, only people who keep their word. Petals fall at the speed they strike — close, clean, no second blade.","雨夜巷口的刀手結社":"Bladesmen's Society in Rainy-Night Alleys","刀手結社":"Bladesmen's Society","結社":"Society","不收保護費，只收「說到做到」的人":"They Don't Take Protection Money, Only People Who Keep Their Word","保護費":"Protection Money","說到做到":"Keep Their Word","花瓣落地的速度，就是他們出手的速度":"Petals Fall at the Speed They Strike","花瓣":"Petals","落地":"Fall","出手的速度":"Speed They Strike","近身、乾淨、不留第二刀的機會":"Close, Clean, No Second Blade","乾淨":"Clean","不留第二刀的機會":"No Second Blade","第二刀":"Second Blade","機會":"Chance","藏在廢棄機房裡的駭客教團，相信意識終將上傳、街道只是暫時的伺服器。他們不打架，他們改寫打架的規則——經驗、資訊、黑牆之後的東西。":"A hacker cult hidden in abandoned server rooms, believing consciousness will upload and streets are only temporary servers. They don't fight; they rewrite the rules of fighting — XP, information, and what lies beyond the Blackwall.","藏在廢棄機房裡的駭客教團":"Hacker Cult Hidden in Abandoned Server Rooms","廢棄機房":"Abandoned Server Rooms","機房":"Server Rooms","教團":"Cult","相信意識終將上傳":"Believing Consciousness Will Upload","意識":"Consciousness","終將上傳":"Will Upload","上傳":"Upload","街道只是暫時的伺服器":"Streets Are Only Temporary Servers","街道":"Streets","暫時的伺服器":"Temporary Servers","暫時":"Temporary","伺服器":"Servers","他們不打架，他們改寫打架的規則":"They Don't Fight; They Rewrite the Rules of Fighting","不打架":"Don't Fight","改寫":"Rewrite","打架的規則":"Rules of Fighting","規則":"Rules","經驗、資訊、黑牆之後的東西":"XP, Information, and What Lies Beyond the Blackwall","資訊":"Information","黑牆之後的東西":"What Lies Beyond the Blackwall","之後":"Beyond","東西":"Things","健身房、修車廠與工地出身的巨漢結社。義體不是裝飾，是把身體鍛造成牆。他們的規矩只有一條：自己人倒下之前，你不准倒。":"A society of giants from gyms, auto shops and construction sites. Cyberware isn't decoration; it forges the body into a wall. One rule only: before our own fall, you don't fall.","健身房、修車廠與工地出身的巨漢結社":"Society of Giants From Gyms, Auto Shops and Construction Sites","健身房":"Gyms","修車廠":"Auto Shops","工地":"Construction Sites","出身":"From","巨漢":"Giants","義體不是裝飾，是把身體鍛造成牆":"Cyberware Isn't Decoration; It Forges the Body into a Wall","不是裝飾":"Isn't Decoration","裝飾":"Decoration","把身體鍛造成牆":"Forges the Body into a Wall","身體":"Body","鍛造":"Forge","牆":"Wall","他們的規矩只有一條：自己人倒下之前，你不准倒":"One Rule Only: Before Our Own Fall, You Don't Fall","規矩只有一條":"One Rule Only","規矩":"Rule","只有一條":"Only One","自己人倒下之前":"Before Our Own Fall","自己人":"Our Own","倒下之前":"Before Falling","你不准倒":"You Don't Fall","不准":"Don't","夜櫻會（近戰）· 深網教團（駭客/經驗）· 鋼獸幫（生命/護盾）——加入後每局結算累積貢獻與每日任務，換代幣、裝備與增益。":"Night Sakura (melee) · Deep Net Cult (hacker/XP) · Steel Beast Gang (HP/shield) — join to earn contribution and daily quests each run, trade for tokens, gear and buffs.","近戰":"Melee","換代幣、裝備與增益":"Trade for Tokens, Gear and Buffs","尚未加入幫派——到「幫派」選一個，每局結算累積貢獻與每日任務。":"No gang yet — pick one in Gang; earn contribution and daily quests each run.","到「幫派」選一個":"Pick One in Gang","每局結算累積貢獻與每日任務":"Earn Contribution and Daily Quests Each Run","街頭等級、P幣、關卡進度、核心強化、裝備與幫派保存在這台裝置的瀏覽器（localStorage）；換裝置或清除瀏覽資料前，先用下方「存檔碼」備份。":"Street level, P-Coin, stage progress, core upgrades, gear and gang are saved in this device's browser (localStorage); back up with the Save Code below before switching devices or clearing browser data.","關卡進度":"Stage Progress","保存在這台裝置的瀏覽器":"Saved in This Device's Browser","換裝置或清除瀏覽資料前":"Before Switching Devices or Clearing Browser Data","換裝置":"Switching Devices","裝置":"Device","清除瀏覽資料":"Clearing Browser Data","瀏覽資料":"Browser Data","先用下方「存檔碼」備份":"Back Up With the Save Code Below","先用下方":"Use Below First","進度保存在這台裝置的瀏覽器（localStorage）。每局結算依存活時間與擊殺獲得街頭聲望；菁英、Boss 與結算會掉落裝備與P幣。":"Progress is saved in this device's browser (localStorage). Each run grants Street Cred by survival time and kills; elites, Bosses and results drop gear and P-Coin.","進度保存在":"Progress Saved in","每局結算依存活時間與擊殺獲得街頭聲望":"Each Run Grants Street Cred by Survival Time and Kills","依存活時間與擊殺":"By Survival Time and Kills","獲得街頭聲望":"Grants Street Cred","中央紙娃娃是目前職業與五個欄位的實際外觀：換武器、護甲、義體手臂、神經系統或作業系統，角色身上立刻跟著變。點任一欄位打開裝備頁看背包同欄位與逐項比較（▲ 上升 / ▼ 下降）。":"The center paper doll shows your current class and five slots as they really look: swap weapon, armor, cyberarms, nervous system or OS and the character changes instantly. Tap any slot to open the gear page for same-slot backpack items and line-by-line comparison (▲ up / ▼ down).","中央紙娃娃是目前職業與五個欄位的實際外觀":"Center Paper Doll Shows Current Class and Five Slots","中央紙娃娃":"Center Paper Doll","中央":"Center","實際外觀":"Real Appearance","外觀":"Appearance","換武器、護甲、義體手臂、神經系統或作業系統":"Swap Weapon, Armor, Cyberarms, Nervous System or OS","角色身上立刻跟著變":"Character Changes Instantly","身上立刻":"Instantly","點任一欄位打開裝備頁看背包同欄位與逐項比較":"Tap Any Slot to Open Gear Page for Same-Slot Items and Comparison","點任一欄位":"Tap Any Slot","任一":"Any","打開裝備頁":"Open Gear Page","看背包同欄位":"View Same-Slot Backpack","中央角色即時反映武器、護甲、義體手臂、神經與系統外觀":"Center Character Instantly Reflects Weapon, Armor, Cyberarms, Neural and System Look","即時反映":"Instantly Reflects","反映":"Reflects","神經與系統外觀":"Neural and System Look","進度平常存在這台裝置。按「產生存檔碼」複製保存（貼到備忘錄或傳給自己），換手機或清資料後，在這裡貼上匯入就能還原。存檔碼含版本標記與校驗，複製不完整會被擋下，不會覆蓋。":"Progress normally lives on this device. Press Generate Save Code to copy and save it (notes or send to yourself); after switching phones or clearing data, paste it here to restore. Save codes carry version and checksum; incomplete copies are rejected and won't overwrite.","進度平常存在這台裝置":"Progress Normally Lives on This Device","平常存在":"Normally Lives On","按「產生存檔碼」複製保存":"Press Generate Save Code to Copy and Save","複製保存":"Copy and Save","貼到備忘錄或傳給自己":"Notes or Send to Yourself","換手機或清資料後":"After Switching Phones or Clearing Data","清資料":"Clearing Data","在這裡貼上匯入就能還原":"Paste Here to Restore","在這裡":"Here","貼上匯入":"Paste to Import","就能還原":"to Restore","存檔碼含版本標記與校驗":"Save Codes Carry Version and Checksum","含版本標記與校驗":"Carry Version and Checksum","版本標記":"Version Tag","複製不完整會被擋下，不會覆蓋":"Incomplete Copies Are Rejected and Won't Overwrite","複製不完整":"Incomplete Copies","不完整":"Incomplete","會被擋下":"Are Rejected","被擋下":"Rejected","不會覆蓋":"Won't Overwrite","街頭等級 / P幣 / 關卡 / 核心強化 / 裝備 / 背包 / 幫派 / 設定，一串文字帶著走":"Street Level / P-Coin / Stages / Core / Gear / Backpack / Gang / Settings — one string to carry","一串文字帶著走":"One String to Carry","一串文字":"One String","帶著走":"To Carry","缺：義體手臂、神經系統、作業系統 / Cyberdeck":"Missing: Cyberarms, Nervous System, OS / Cyberdeck","出戰武器：居合刀（拔刀爆發）":"Deploy Weapon: Iaido Blade (Draw Burst)","武器裝備：街頭武士刀":"Weapon: Street Katana","義體手臂：未裝備（裝上多一個自動技能）":"Cyberarms: Not Equipped (Grants an Extra Auto Skill)","護甲：防彈夾克":"Armor: Bulletproof Jacket","缺：":"Missing: ","計算：大數字是進場時的實際能力，底下拆出每個欄位貢獻多少。裝備、卸下、升級後這裡即時更新，▲▼ 是剛才的變化。":"How it's calculated: big numbers are your real entry stats; below breaks down each slot's contribution. Equipping, unequipping and upgrading update instantly; ▲▼ shows the latest change.","計算：大數字是進場時的實際能力":"How It's Calculated: Big Numbers Are Real Entry Stats","計算":"Calculation","大數字":"Big Numbers","進場時的實際能力":"Real Entry Stats","實際能力":"Real Stats","底下拆出每個欄位貢獻多少":"Below Breaks Down Each Slot's Contribution","底下拆出":"Below Breaks Down","每個欄位貢獻多少":"Each Slot's Contribution","每個":"Each","貢獻多少":"Contribution","裝備、卸下、升級後這裡即時更新":"Equipping, Unequipping and Upgrading Update Instantly","升級後":"After Upgrading","這裡即時更新":"Update Instantly","即時更新":"Update Instantly","是剛才的變化":"Shows the Latest Change","剛才的變化":"Latest Change","變化":"Change","成員 · 好感度（對話 +2/日 · 送禮 15 P幣 +8/日 · 里程碑 30/60/100 有獎勵）":"Members · Affinity (Talk +2/day · Gift 15 P-Coin +8/day · Milestones 30/60/100 give rewards)","對話 +2/日":"Talk +2/day","送禮 15 P幣 +8/日":"Gift 15 P-Coin +8/day","里程碑 30/60/100 有獎勵":"Milestones 30/60/100 Give Rewards","有獎勵":"Give Rewards","日":"Day","可在商店換裝備、P幣與下一局增益。成員都是 NPC——對話、送禮提升好感，好感里程碑有獎勵。退出後":"Trade in the shop for gear, P-Coin and next-run buffs. Members are NPCs — talk and gift to raise affinity; milestones give rewards. After leaving","成員都是 NPC":"Members Are NPCs","兩者都靠每局結算帶回：打得越久、殺菁英與 Boss、通關關卡，帶回越多。核心加成":"Both come from run results: longer runs, elite/Boss kills and stage clears bring back more. Core bonuses","兩者都靠每局結算帶回":"Both Come From Run Results","兩者":"Both","都靠":"Come From","打得越久":"Longer Runs","越久":"Longer","殺菁英與 Boss":"Elite/Boss Kills","通關關卡":"Stage Clears","帶回越多":"Bring Back More","越多":"More","核心加成":"Core Bonuses","欄位 — 格子底下是和目前穿戴同欄位裝備的評分差，點格看逐項比較。":"Slots — below each slot is the score difference vs your worn same-slot gear; tap for line-by-line comparison.","格子底下是和目前穿戴同欄位裝備的評分差":"Below Each Slot Is Score Difference vs Worn Same-Slot Gear","和目前穿戴同欄位裝備的評分差":"Score Difference vs Worn Same-Slot Gear","點格看逐項比較":"Tap for Line-by-Line Comparison","點格看":"Tap to View","欄位、圖示下是等級與評分。格子底是和身上同欄位裝備比的評分差。":"Slots and icons show level and score below. Slot footer is score difference vs worn same-slot gear.","格子底是和身上同欄位裝備比的評分差":"Slot Footer Is Score Difference vs Worn Gear","和身上同欄位裝備比的評分差":"Score Difference vs Worn Gear","比的":"vs","背包是空的。打一局，菁英、Boss 與結算會掉裝備，掉的裝備會落在這些格子裡。":"Backpack is empty. Play a run — elites, Bosses and results drop gear into these slots.","會掉裝備":"Drop Gear","落在這些格子裡":"Into These Slots","落在":"Into","這些格子":"These Slots","全屬性提升：傷害 +3% · 生命上限 +4 · 回復 6 — 再選一項義體":"All Stats Up: Damage +3% · Max HP +4 · Heal 6 — Choose Another Cyberware","再選一項義體":"Choose Another Cyberware","再選一項":"Choose Another","一項":"One","選擇一項裝上身體 — 每次升級，全屬性都會變強":"Choose One to Install — Each Level-Up, All Stats Grow Stronger","全屬性都會變強":"All Stats Grow Stronger","都會變強":"Grow Stronger","你昨天的走位我看了，第三分鐘有個漏洞，我幫你寫了個走位腳本——開玩笑的，腳本救不了你":"I watched your movement yesterday — a hole at minute three. I wrote you a movement script — kidding, scripts can't save you","普攻自動攻擊 · 精神病滿格變身暴走 · P 暫停 · F 或 ▶▶ 加速 1x":"Auto basic attacks · Full psychosis = Berserk · P pause · F or ▶▶ speed 1x","方向鍵移動 · 擊殺充能神經緩時，充滿按空白鍵開啟（敵人與敵彈降至 15%）":"Arrow keys move · Kills charge Neural Slowtime, press Space when full (enemies and bullets to 15%)","十六歲破解了企業的門禁系統，從此被通緝，也從此有了家。講話像打字，快且沒標點":"Cracked a corp access system at sixteen; wanted ever since, and home ever since. Talks like typing — fast, no punctuation","每天凌晨在天橋下用改裝喇叭播報「深網福音」。路人當他瘋子，教團當他是活的備份":"Every dawn under the overpass he broadcasts the Deep Net Gospel through a modded speaker. Passersby call him mad; the cult calls him a living backup","沒人知道她的真名，聲音永遠帶著一點合成器的尾音。她說黑牆那邊，有東西在回應":"Nobody knows her real name; her voice always trails a synth tail. She says something beyond the Blackwall answers back","專門處理義體排斥與精神病前兆。她的診所沒有招牌，只有一個永遠亮著的綠色十字":"Specializes in cyberware rejection and psychosis signs. Her clinic has no sign, only an ever-lit green cross","修車廠長大的天才，什麼義體到他手裡都能多擠出 10% 性能。嘴巴比電鑽還吵":"Genius raised in an auto shop; any cyberware in his hands squeezes out 10% more performance. Mouth louder than a drill","能單手把傷員扛回來的隊醫。她的急救包比別人的武器箱還重，笑容比急救包還亮":"Medic who carries the wounded back one-handed. Her medkit is heavier than others' weapon cases; her smile brighter than the medkit","磨了四十年刀，眼睛比刀還利。新人的刀，他看一眼就知道主人是什麼貨色":"Forty years sharpening blades, eyes sharper than steel. One look at a rookie's blade and he knows what its owner is worth","兩米一的身高，一半是肌肉一半是合金。講話意外地溫柔，撞牆的時候除外":"Two meters ten, half muscle half alloy. Surprisingly gentle voice — except when hitting walls","長髮總是遮著半張臉，刀鞘上纏著褪色的櫻色繩。沒人看過她出第二刀":"Long hair always covers half her face; faded sakura cord wraps her scabbard. Nobody has seen her second blade","退役的地下拳手，改拿短刀後脾氣反而變好。負責把新人打到站得起來":"Retired underground boxer; temper improved after switching to short blades. Beats rookies until they can stand","白天在檳榔攤上班，晚上整條街的消息都經過她的耳朵。笑起來最危險":"Betel stand by day; by night every street rumor passes her ears. Most dangerous when smiling","聽說企業的人最近在三重晃。你出門小心點，我可不想少個聊天對象":"Heard corp people are around Sanchong lately. Watch yourself — I don't want to lose a chat partner","話最少的人，守了據點大門十年。據說他睡著的時候，耳朵還醒著":"Fewest words of anyone; guarded the base gate ten years. They say his ears stay awake while he sleeps","你的訊號越來越清晰了，孩子。黑牆那邊……也有人注意到你了":"Your signal grows clearer, child. Beyond the Blackwall… someone has noticed you too","手伸出來。嗯，神經傳導又快了——但你的睡眠還是跟垃圾一樣":"Hand out. Hm, neural conduction faster again — but your sleep is still garbage","你的護甲接縫有問題，我三分鐘幫你焊好——別動，火花不長眼":"Your armor seam is off; three minutes to weld it — don't move, sparks don't aim","不要害怕精神病值。那是肉身在抗議，而我們，終將離開肉身":"Don't fear the psychosis meter. It's the flesh protesting; we will leave the flesh behind","聽見了嗎？城市的心跳是 142 BPM，跟你的戰鬥一樣":"Hear it? The city's heartbeat is 142 BPM, same as your fighting","傷口我看了，死不了。下次記得，帥氣地倒下不如醜陋地活著":"Checked the wound — you won't die. Remember: falling beautifully beats nothing; living ugly wins","經驗值這種東西，就是別人用命換來的資料。撿好，別浪費":"XP is data others paid for with their lives. Pick it up, don't waste it","你身上的殺氣比昨天乾淨。很好，刀要收得住，才配出鞘":"Your killing intent is cleaner than yesterday. Good — a blade that can stay sheathed deserves to be drawn","哇靠這P幣！你從哪弄的？不管了，今晚加班幫你改裝":"Whoa, this P-Coin! Where'd you get it? Whatever — overtime tonight modding for you","打不贏就跑，跑不掉就拼，拼不過——記得喊我名字":"Run if you can't win, fight if you can't run, and if that fails — call my name","消息有價，信任無價。你在我這裡，兩樣都存了不少":"Info has a price, trust doesn't. You've banked plenty of both with me","謝謝。這個正好能用在下一個躺上手術台的笨蛋身上":"Thanks. This will serve the next idiot on my operating table","哦哦這個型號！你怎麼知道我缺這個？好感度加爆":"Ooh, this model! How'd you know I needed it? Affinity maxed","我把你的名字編進了今晚的廣播。訊號會替你記住":"I wove your name into tonight's broadcast. The signal will remember for you","這份心意，我會編成一段旋律，今晚播給整條街聽":"I'll weave this kindness into a melody and play it for the whole street tonight","他點了點頭。這在石頭的語言裡，是一篇演講。":"He nodded. In Stone's language, that was a speech.","雨夜的街道最誠實——滑倒的人，藉口也站不住":"Rainy-night streets are the most honest — when you slip, excuses can't stand either","櫻餅？我收下了。今晚的巷口，我替你留一盞燈":"Sakura mochi? Accepted. Tonight at the alley mouth, I'll keep a light for you","哈哈！好兄弟！今晚健身房，我親自幫你補重量":"Haha! Brother! Gym tonight — I'll spot your weights myself","你這把刀的缺口……昨晚砍了不該砍的東西吧":"This nick in your blade… you cut something you shouldn't have last night","吃飽了沒？沒吃飽不准上街。蛋白質就是彈藥":"Eaten yet? No street on an empty stomach. Protein is ammunition","站姿！你剛才那局最後三十秒，腳步全亂了":"Stance! Last thirty seconds of that run, your footwork fell apart","哈！這我喜歡。走，我教你一招巷子裡用的":"Ha! I like this. Come, I'll teach you an alley trick","你又瘦了。走，我請你吃滷肉飯，加兩顆蛋":"You lost weight again. Come, braised pork rice on me, two eggs","謝啦！你這樣我會想把最好的急救包留給你":"Thanks! Keep this up and I'll save my best medkit for you","哎呀，懂我。這份人情我記在帳本第一頁":"Ah, you get me. This favor goes on page one of my ledger","站我後面。這句話我對自己人說了一輩子":"Stand behind me. I've said that to my own people all my life","裝備不是穿好看的，是穿來活命的。記住":"Gear isn't for looks, it's for staying alive. Remember that","下次撿到好裝備先給我看，我給你友情價":"Next good gear you find, show me first — friend price","嗯。有心。你的刀，下次我免費幫你磨":"Hm. Thoughtful. Your blade — next sharpening is free","他把禮物收進胸前口袋，拍了兩下。":"He put the gift in his chest pocket and patted it twice.","想學我的步法？先學會在出手前閉嘴":"Want my footwork? First learn to shut up before striking","下次滿格之前，先想想你想保護什麼":"Before the next full meter, think about what you want to protect","今晚的封包很乾淨。像雨後的街道":"Tonight's packets are clean. Like streets after rain","供品收到了。願你的訊號永不中斷":"Offering received. May your signal never break","噓。我在聽一台無人機的自言自語":"Shh. I'm listening to a drone talk to itself","你的心跳很穩。穩的人，路走得遠":"Your heartbeat is steady. Steady people go far","刀出鞘之前，先想好要為誰收刀":"Before the blade leaves the sheath, decide who you'll sheath it for","刀鈍了是小事，心鈍了才是大事":"A dull blade is small; a dull heart is the real problem","來，這罐營養劑喝掉，不准皺眉":"Here, drink this nutrient can. No frowning","城市不會等你，但這一刻可以":"The city won't wait for you, but this moment can","慢慢來。櫻花也不是一天開的":"Take it slow. Sakura doesn't bloom in a day either","散射專屬技能，碎骨型有飛彈齊射紅圈、衝鋒預警、扇形彈幕，還會開神經緩時突進連斬，全部看預警走位閃。":"Scatter skills; the Bonebreaker has missile red circles, charge telegraphs, fan barrages and Neural Slowtime dash slashes — watch telegraphs and reposition.","散射專屬技能":"Scatter Skills","嗎？再按一次「確定退出」。退出後 30 秒冷卻，等級與好感保留":"? Press Confirm Leave again. 30s cooldown after leaving; level and affinity kept","冷卻 30 秒，之後可加入其他幫派；舊幫派等級與成員好感都保留":"30s cooldown, then you may join another gang; old gang level and member affinity kept","傷害、擊殺回復 5 點（菁英/Boss 四倍），越殺越不死":"Damage, kills heal 5 (elites/Bosses x4) — the more you kill, the harder to die","四倍":"x4","越殺越不死":"Harder to Die the More You Kill","秒 — 普攻暴增，專屬大招範圍反彈敵彈打回去，生命持續燃燒":"s — basic attacks surge, signature ultimate reflects enemy bullets in an area, HP keeps burning","普攻暴增":"Basic Attacks Surge","暴增":"Surge","專屬大招範圍反彈敵彈打回去":"Signature Ultimate Reflects Enemy Bullets","打回去":"Back","生命持續燃燒":"HP Keeps Burning","持續燃燒":"Keeps Burning","出戰按鈕在主畫面最上方 · 音樂 / 音效分開開關與音量":"Deploy button at top of menu · Music / SFX separate toggles and volume","出戰按鈕在主畫面最上方":"Deploy Button at Top of Menu","最上方":"Top","分開開關與音量":"Separate Toggles and Volume","碎骨型開啟神經緩時 — 保持移動，或開你的神經緩時對抗！":"Bonebreaker activated Neural Slowtime — keep moving, or counter with your own!","或開你的神經緩時對抗":"Or Counter with Your Own Slowtime","對抗":"Counter","星 — 終點 Boss 擊墜，帶著P幣與核心碎片回家強化":"Star — Endpoint Boss defeated; bring P-Coin and Core Shards home to upgrade","飛彈齊射、衝鋒、扇形彈幕，還會開神經緩時突進，別停下來":"Missile volleys, charges, fan barrages, Neural Slowtime dashes — don't stop","還會開神經緩時突進":"Neural Slowtime Dashes","別停下來":"Don't Stop","停下來":"Stop","自動突進到最近敵人面前，雙臂 X 型交叉斬，強力擊退":"Auto-dash to the nearest enemy, crossed-arms X slash, heavy knockback","暴走是大招：充能越高，精神病值漲得越快、越早變身暴走":"Berserk is the ultimate: higher charge, faster psychosis growth, earlier transformation","暴走是大招":"Berserk Is the Ultimate","充能越高":"Higher Charge","越高":"Higher","精神病值漲得越快":"Faster Psychosis Growth","漲得越快":"Grows Faster","越早變身暴走":"Earlier Transformation","越早":"Earlier","核心節點「緩時核心」解鎖：神經緩時充能更快、緩時延長":"Core node “Slowtime Core” unlocked: faster Neural Slowtime charge, longer slowtime","神經緩時充能更快":"Faster Neural Slowtime Charge","充能更快":"Faster Charge","緩時延長":"Longer Slowtime","刀手突進、駭客遠射、重裝砸地 — 神經緩時留給包圍圈":"Blade dashes, hacker sniping, heavy slams — save Neural Slowtime for encirclement","刀手突進":"Blade Dashes","駭客遠射":"Hacker Sniping","重裝砸地":"Heavy Slams","神經緩時留給包圍圈":"Save Neural Slowtime for Encirclement","留給":"Save For","稱號（裝備一個，獲得小額加成並顯示在主畫面與結算）":"Titles (equip one for a small bonus, shown on menu and results)","裝備一個":"Equip One","獲得小額加成":"Small Bonus","小額加成":"Small Bonus","小額":"Small","並顯示在主畫面與結算":"Shown on Menu and Results","顯示在":"Shown On","精神病值累積加快，到「核心強化」升級，永久生效":"Psychosis builds faster; upgrade in Core Upgrades, permanent","到「核心強化」升級":"Upgrade in Core Upgrades","升級局外核心":"Upgrade Meta Core","局外核心":"Meta Core","最高連殺":"Best Kill Streak","護盾來自職業被動、幫派加成與局內技能「奈米護盾」":"Shield comes from class passive, gang bonus and in-run skill “Nano Shield”","護盾來自":"Shield Comes From","來自":"From","職業被動":"Class Passive","局內技能":"In-Run Skill","莫西干與球棒 — 他們會從四面八方包圍，別被堵死":"Mohawks and bats — they surround from all sides; don't get cornered","他們會從四面八方包圍":"They Surround From All Sides","從四面八方":"From All Sides","四面八方":"All Sides","暗紅刀光蓄勢突進 — 看到閃爍就橫移或開神經緩時":"Dark-red blade flash wind-up dash — sidestep on the flash or use Neural Slowtime","看到閃爍就橫移":"Sidestep on the Flash","看到閃爍":"On the Flash","就橫移":"Sidestep","或開神經緩時":"Or Use Neural Slowtime","通關解鎖下一關 · 收集傳說裝備，成為傳奇傭兵":"Clear to unlock the next stage · Collect legendary gear, become a legendary merc","所有幫派與企業部隊同時壓上 — 活下去就是傳說":"All gangs and corp forces push at once — surviving is the legend","所有幫派與企業部隊":"All Gangs and Corp Forces","企業部隊":"Corp Forces","部隊":"Forces","甩出粒子鎌線扇形切割前方大片敵人，並使其減速":"Fling a particle scythe fan-cutting a wide area ahead and slowing enemies","甩出粒子鎌線":"Fling a Particle Scythe","扇形切割前方大片敵人":"Fan-Cutting a Wide Area Ahead","並使其減速":"And Slowing Enemies","使其":"Making Them","子彈植入病毒持續掉血，宿主死亡時擴散給鄰居":"Rounds implant a virus dealing damage over time; spreads to neighbors on host death","一發七顆彈丸近距全吃，貼臉傷害爆炸，冷卻長":"Seven pellets per shot, all hit up close; point-blank damage explosion, long cooldown","近距全吃":"All Hit Up Close","全吃":"All Hit","貼臉傷害爆炸":"Point-Blank Damage Explosion","生命上限 +30，並立即回復 36 點生命":"Max HP +30 and instantly heal 36 HP","並立即回復":"And Instantly Heal","故障彈會推高精神病值 — 優先切掉後排駭客":"Glitch rounds raise psychosis — kill back-line hackers first","螢光綠莫西干、機械臂螳螂刀，成群包圍撲上來":"Neon-green mohawks, purple pants, nail bats — swarming in to surround you","重拳砸地，範圍震波傷害並擊退所有近身敵人":"Heavy ground punch; shockwave damages and knocks back all nearby enemies","範圍震波傷害":"Shockwave Damage","並擊退所有近身敵人":"Knocks Back All Nearby Enemies","所有":"All","每局起始P幣 +10，結算聲望 +10%":"Run-start P-Coin +10, results cred +10%","結算聲望":"Results Cred","重裝近身會砸地 — 地面紅圈出現立刻離開":"Heavies slam up close — leave the red ground circle immediately","重裝近身會砸地":"Heavies Slam Up Close","地面紅圈出現立刻離開":"Leave the Red Ground Circle Immediately","出現立刻離開":"Leave Immediately When It Appears","暴走結束 — 精神病值歸零，虛弱 3 秒":"Berserk ended — psychosis reset, weakened 3s","全義體企業殺手倒下 — 整條街安靜了三秒":"Full-cyberware corp killer down — the whole street went quiet for three seconds","全義體超載 — 飛彈、彈幕與神經緩時全開":"Full-cyberware overload — missiles, barrages and Neural Slowtime all out","斬擊命中後電弧跳向附近敵人，越密集越痛":"On slash hit, arcs jump to nearby enemies; denser packs hurt more","斬擊命中後":"On Slash Hit","命中後":"On Hit","電弧跳向附近敵人":"Arcs Jump to Nearby Enemies","核心節點「不死核心」解鎖（核心強化頁）":"Core node “Undying Core” unlocked (Core Upgrades page)","核心強化頁":"Core Upgrades Page","碎骨型衝鋒鎖定 — 橫移或開神經緩時！":"Bonebreaker charge lock-on — sidestep or use Neural Slowtime!","燃燒彈丸點燃敵人，持續燒血並照亮夜街":"Incendiary pellets ignite enemies, burning over time and lighting the night street","達成最高階級「傳奇傭兵」（街頭":"Reached top rank “Legendary Merc” (Street","達成最高階級":"Reached Top Rank","最高階級":"Top Rank","達成":"Reached","已達最高階級 — 你就是這座城的傳說":"Top rank reached — you are this city's legend","已達":"Reached","你就是這座城的傳說":"You Are This City's Legend","你就是":"You Are","菁英 — 血厚攻高，有專屬技能：衝鋒":"Elites — tanky and hard-hitting, with gang skills: charge","有專屬技能":"With Gang Skills","神經緩時：擊殺充能，充滿後開啟緩時":"Neural Slowtime: charges on kills; activate when full","充滿後開啟緩時":"Activate When Full","企業園區鎮壓型 · 裝甲與火力強化":"Corporate Park Suppression Type · Armor and Firepower Enhanced","裝甲與火力強化":"Armor and Firepower Enhanced","裝甲":"Armor","累積擊敗菁英與 Boss 30 名":"Defeat 30 Elites and Bosses in Total","名":"Count","散射，看紅色預警閃避，打倒它有裝備":"Scatter — dodge red telegraphs; defeat it for gear","看紅色預警閃避":"Dodge Red Telegraphs","閃避":"Dodge","打一局結算帶回，通關關卡給更多碎片":"Brought back from run results; stage clears give more shards","通關關卡給更多碎片":"Stage Clears Give More Shards","給更多碎片":"Give More Shards","更多":"More","命中電弧連鎖並麻痺減速，控場壓制":"Hits chain arcs, paralyze and slow — crowd control suppression","命中電弧連鎖":"Hits Chain Arcs","並麻痺減速":"Paralyze and Slow","控場壓制":"Crowd Control Suppression","控場":"Crowd Control","壓制":"Suppression","黑牆邊界守門人 · 最終鎮壓規格":"Blackwall Border Gatekeeper · Final Suppression Spec","最終鎮壓規格":"Final Suppression Spec","鎮壓":"Suppression","後難度陡升，拚最佳存活與核心碎片":"Then difficulty spikes; chase best survival and core shards","通關解鎖下一關 · 本關掉落":"Clear to unlock next stage · This stage drops","本關掉落":"This Stage Drops","本關":"This Stage","下一局結算開始累積貢獻與每日任務":"Contribution and daily quests start accumulating next run","結算開始累積":"Start Accumulating at Results","開始累積":"Start Accumulating","開始":"Start","全義體化企業殺手 · 第一階段":"Full-Cyberware Corp Killer · Phase One","全義體化":"Full-Cyberware","數據流":"Data Stream","內環 6 把反向環繞，雙層龍捲":"Inner ring 6 blades counter-orbit, double tornado","把反向環繞":"Blades Counter-Orbit","傷害並強力擊退，清除範圍內敵彈":"Damage and heavy knockback, clears enemy bullets in area","清除範圍內敵彈":"Clears Enemy Bullets in Area","範圍內":"In Area","雙臂交叉揮出 X 型光軌斬擊":"Crossed-arms X light-trail slash","交叉揮出":"Crossed Swing","型光軌斬擊":"Light-Trail Slash","點可再生護盾，先替你擋傷害":"Regenerating shield that blocks damage first","可再生護盾":"Regenerating Shield","可再生":"Regenerating","先替你擋傷害":"Blocks Damage First","擋傷害":"Block Damage","局外養成 · 每局結算累積":"Meta progression · Accumulates each run","局外養成":"Meta Progression","養成":"Progression","每局結算累積":"Accumulates Each Run","覺醒條件達成：本技能":"Awakening condition met: this skill","覺醒條件：本技能":"Awakening condition: this skill","本技能":"This Skill","稀有度圖例與背包容量":"Rarity Legend and Backpack Capacity","尚未升級 · 每級":"Not Upgraded Yet · Per Level","尚未升級":"Not Upgraded Yet","現實無法按下退回鍵":"Reality Has No Undo Key","無法按下":"No","按下":"Press","與":"and","的":"'s","了":"","是":"Is","在":"In","有":"Has","就":"Then","也":"Also","都":"All","會":"Will","被":"By","把":"Take","給":"Give","讓":"Let","使":"Make","其":"Its","之":"Of","而":"And","但":"But","或":"Or","及":"And","等":"Etc","追蹤彈":"Homing Rounds","亞當":"Adam","衝擊":"Impact","螳螂":"Mantis","加成":"Bonus","職業":"Class","雙層":"Double","深網":"Deep Net","完整度":"Completeness","幣":"Coin","安裝到桌面":"Install App","試玩回饋":"Playtest Feedback","已安裝到桌面":"Installed","加入主畫面":"Add to Home Screen","安裝應用程式":"Install App","全螢幕":"Fullscreen","退出全螢幕":"Exit Fullscreen","重整更新":"Reload / Update","有新版 · 重整更新":"Update Ready · Reload","更新公告":"Patch Notes","有新版本":"New version","已上線":"is live","重整就能更新到最新版":"Reload to get the latest build","立即重整":"Reload Now","先不要":"Not now","最新":"Latest","重整中…":"Reloading…","本局結算後自動重整更新，不打斷這一局":"This run will settle first, then auto-reload into the update","立即結算重整":"Settle & Reload Now","更新結算":"Update Settlement","偵測到新版本 — 本局收益全數結算，重整後進新版。":"New version detected — this run is fully settled; reloading into the new build.","本局已結算":"This run is settled","秒後自動重整更新":"s until auto-reload into the update","立即重整更新":"Reload Into Update Now","取消自動重整":"Cancel Auto-Reload","本局收益全數結算如下":"all run rewards settled below"};
  Object.assign(I18N, {"妮彩拉霸":"Nicai Slots","本次淨輸贏":"Session Net","本次盈虧":"Session P&L","押注":"Bet","轉動中":"Spinning","三同":"Three of a Kind","兩同":"Pair","單7":"Single 7","大獎":"Jackpot","二獎":"Second Prize","其他三同":"Other Three of a Kind","77兩同":"Pair of 7s","BAR兩同":"Pair of BARs","BAR三同":"Three BARs","一般兩同":"Ordinary Pair","一般符號":"ordinary symbols","兩同是任意兩個位置":"pairs count in any two positions","一百二十倍":"120x","二十倍":"20x","十倍":"10x","三倍":"Triple","兩倍":"Double","小獎也是獎":"A small win is still a win","妮彩敲了敲機台":"Nicai taps the cabinet","倍率含押注":"Multipliers include your stake","退回押注":"stake returned","純賭P幣":"Pure P-Coin wager","拉霸轉輪":"Slot reels","拉霸賠率表":"Slot paytable","押注金額":"Bet amount","菱形":"Diamond","星星":"Star","骷髏":"Skull","愛心":"Heart","黑桃":"Spade","圓圈":"Circle","三角":"Triangle","停輪方式":"Stop Mode","手動停":"Manual Stop","自動停":"Auto Stop","自己按三次":"Press Three Times","自己轉到停":"Stops Itself","獨角獸":"Unicorn","銜尾蛇":"Ouroboros","武士刀":"Katana","晶片":"Chip","骰子":"Dice","逐格停輪":"Stop each reel","三格都不會自己停，按三次、每格時機你決定。":"No reel stops on its own — three presses, every timing is yours.","三格由左到右自己轉到停，想提早停一樣可以按。":"Reels lock left to right on their own — press early to stop one by hand."});
  var I18N_KEYS = Object.keys(I18N).sort(function(a,b){ return b.length - a.length; });
  var LANG = (meta.settings && meta.settings.lang === 'en') ? 'en' : 'zh';
  function trText(s){
    if (LANG !== 'en' || typeof s !== 'string' || !/[\u4e00-\u9fff]/.test(s)) return s;
    var out = s;
    for (var i = 0; i < I18N_KEYS.length; i++){
      var k = I18N_KEYS[i];
      if (out.indexOf(k) >= 0) out = out.split(k).join(I18N[k]);
    }
    out = out.replace(/「/g,'“').replace(/」/g,'”').replace(/『/g,'“').replace(/』/g,'”')
      .replace(/（/g,' (').replace(/）/g,') ').replace(/，/g,', ').replace(/。/g,'. ')
      .replace(/：/g,': ').replace(/；/g,'; ').replace(/！/g,'! ').replace(/？/g,'? ')
      .replace(/、/g,', ').replace(/／/g,' / ').replace(/\s{2,}/g,' ')
      .replace(/\s+([,.!?;:%)])/g,'$1').replace(/([(])\s+/g,'$1');
    return out;
  }
  var nodeOrig = new WeakMap(), nodeSet = new WeakMap(), attrOrig = new WeakMap();
  var translating = false;
  function translateNode(node){
    if (node.nodeType === 3){
      var cur = node.nodeValue;
      if (!cur) return;
      if (!/[\u4e00-\u9fff]/.test(cur) && nodeSet.get(node) === cur &&
          nodeOrig.get(node) == null) return;
      if (nodeSet.get(node) !== cur) nodeOrig.set(node, cur);
      var orig = nodeOrig.get(node);
      if (orig == null) return;
      var want = LANG === 'en' ? trText(orig) : orig;
      if (cur !== want){ nodeSet.set(node, want); node.nodeValue = want; }
      else nodeSet.set(node, cur);
      return;
    }
    if (node.nodeType !== 1) return;
    var tag = node.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEXTAREA') return;
    ['title','placeholder','aria-label'].forEach(function(a){
      var v = node.getAttribute && node.getAttribute(a);
      if (!v) return;
      var store = attrOrig.get(node) || {};
      if (store[a] == null || (store[a+'_set'] !== v)) store[a] = v;
      var want = LANG === 'en' ? trText(store[a]) : store[a];
      store[a+'_set'] = want; attrOrig.set(node, store);
      if (v !== want) node.setAttribute(a, want);
    });
    var walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    var n; while ((n = walker.nextNode())) translateNode(n);
    node.querySelectorAll && node.querySelectorAll('[title],[placeholder],[aria-label]')
      .forEach(function(el){ translateNode(el); });
  }
  function translateAll(){
    translating = true;
    translateNode(document.body);
    document.title = LANG === 'en' ? 'Taipei City Survivor' : '臺北城倖存者';
    document.documentElement.lang = LANG === 'en' ? 'en' : 'zh-Hant';
    translating = false;
  }
  var i18nObserver = new MutationObserver(function(muts){
    if (translating || LANG !== 'en') return;
    translating = true;
    muts.forEach(function(m){
      if (m.type === 'characterData') translateNode(m.target);
      else m.addedNodes.forEach(function(n){ translateNode(n); });
    });
    translating = false;
  });
  /* canvas labels (banners, floating text, shop signs) */
  ['fillText','strokeText'].forEach(function(m){
    var orig = CanvasRenderingContext2D.prototype[m];
    CanvasRenderingContext2D.prototype[m] = function(text){
      var args = Array.prototype.slice.call(arguments);
      if (LANG === 'en' && typeof text === 'string') args[0] = trText(text);
      return orig.apply(this, args);
    };
  });
  var origMeasure = CanvasRenderingContext2D.prototype.measureText;
  CanvasRenderingContext2D.prototype.measureText = function(text){
    return origMeasure.call(this,
      (LANG === 'en' && typeof text === 'string') ? trText(text) : text);
  };
  function syncLangBtns(){
    document.querySelectorAll('[data-lang]').forEach(function(b){
      b.classList.toggle('on', b.getAttribute('data-lang') === LANG);
      b.setAttribute('aria-pressed', b.getAttribute('data-lang') === LANG ? 'true' : 'false');
    });
    var q = $('langQuick');
    if (q) q.textContent = LANG === 'en' ? '繁體中文' : 'ENGLISH';
  }
  function setLang(l){
    LANG = l === 'en' ? 'en' : 'zh';
    if (!meta.settings) meta.settings = {};
    meta.settings.lang = LANG;
    saveMeta();
    translateAll();
    syncLangBtns();
    if (typeof updateStreetUI === 'function') updateStreetUI();
    if (typeof syncClassSelection === 'function') syncClassSelection();
    if (typeof syncSoundButtons === 'function') syncSoundButtons();
    translateAll();
  }

  /* ================= network-node main menu =================
     Clean desktop-style menu: title + glowing portal nodes joined by a
     light trail. Each feature lives on its own page; a fixed back
     button returns home. Core/guild/gear-full open their overlays. */
  var menuPage = 'home';
  function buildMenu(){
    var panel = document.querySelector('#startOverlay .panel.wide');
    if (!panel) return;
    var titleBlock = panel.querySelector('.titleBlock');
    var profileBar = $('profileBar'), profilePanel = $('profilePanel');
    function mkPage(name){
      var d = document.createElement('div');
      d.className = 'menuPage'; d.setAttribute('data-page', name);
      panel.appendChild(d); return d;
    }
    var pages = { game:mkPage('game'), char:mkPage('char'),
      gear:mkPage('gear'), profile:mkPage('profile'), settings:mkPage('settings') };
    function move(sel, page){
      var el = typeof sel === 'string' ? panel.querySelector(sel) : sel;
      if (el) pages[page].appendChild(el);
      return el;
    }
    move('.deployPanel','game'); move('.subtitle','game');
    move('.hazard','game'); move('.flowSteps','game');
    move('#classHead','char');
    move('#classGrid','char'); move('#weaponPick','char'); move('#charStats','char');
    move(profilePanel,'profile'); /* dedicated archive page: avatar / name / titles */
    if (profilePanel) profilePanel.hidden = false;
    /* section 01 header + street panel + notes + guild/loadout home */
    var secHeads = panel.querySelectorAll(':scope > .secHead');
    if (secHeads[0]) pages.gear.appendChild(secHeads[0]);
    move('.streetPanel','gear');
    panel.querySelectorAll(':scope > .saveNote').forEach(function(el){
      pages.gear.appendChild(el); });
    move('#guildHome','gear'); move('#homeLoadout','gear');
    move('.saveCodePanel','settings');
    var audioBlock = $('musicBtnStart');
    while (audioBlock && audioBlock.parentElement !== panel)
      audioBlock = audioBlock.parentElement;
    if (audioBlock) pages.settings.appendChild(audioBlock);
    move('.legend','settings');
    var quick = panel.querySelector('.quickNav');
    if (quick) quick.style.display = 'none';

    /* language row at the top of settings */
    var langRow = document.createElement('div');
    langRow.className = 'langRow';
    langRow.innerHTML = '<span class="langCap">語言 / Language</span>' +
      '<button type="button" class="langBtn" data-lang="zh">繁體中文</button>' +
      '<button type="button" class="langBtn" data-lang="en">English</button>';
    pages.settings.insertBefore(langRow, pages.settings.firstChild);
    langRow.querySelectorAll('[data-lang]').forEach(function(b){
      b.addEventListener('click', function(){ setLang(b.getAttribute('data-lang')); });
    });

    /* portal node menu on the home page */
    var nodes = [
      { page:'game', icon:'▶', label:'進入遊戲', sub:'ENTER GAME', primary:true },
      { page:'char', icon:'◉', label:'角色', sub:'CHARACTER' },
      { page:'gear', icon:'⚙', label:'裝備', sub:'GEAR' },
      { page:'core', icon:'⬢', label:'核心強化', sub:'CORE UPGRADES' },
      { page:'guild', icon:'◆', label:'幫派', sub:'GANG' },
      { page:'blackmarket', icon:'☠', label:'黑市 · 妮彩', sub:'BLACK MARKET' },
      { page:'settings', icon:'✦', label:'設定/語言', sub:'SETTINGS' }
    ];
    var menu = document.createElement('nav');
    menu.className = 'nodeMenu'; menu.id = 'nodeMenu';
    menu.setAttribute('aria-label','主選單');
    nodes.forEach(function(nd){
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'menuNode' + (nd.primary ? ' primary' : '');
      b.setAttribute('data-node', nd.page);
      b.innerHTML = '<span class="nodePortal"><span class="nodeRipple"></span>' +
        nd.icon + '</span><span><span class="nodeLabel">' + nd.label + '</span>' +
        '<span class="nodeSub">' + nd.sub + '</span></span>';
      b.addEventListener('click', function(ev){ enterNode(nd.page, b, ev); });
      menu.appendChild(b);
    });
    if (profileBar && profileBar.parentElement === panel)
      panel.insertBefore(menu, profileBar.nextSibling);
    else panel.appendChild(menu);

    var back = document.createElement('button');
    back.id = 'menuBack'; back.type = 'button';
    back.innerHTML = '<span class="navArrow" aria-hidden="true">⌂</span><span>回首頁</span>';
    back.title = '回首頁（Esc）';
    back.addEventListener('click', function(){ showMenuPage('home'); });
    document.body.appendChild(back);
    var lq = document.createElement('button');
    lq.id = 'langQuick'; lq.type = 'button';
    lq.addEventListener('click', function(){
      setLang(LANG === 'en' ? 'zh' : 'en'); });
    document.body.appendChild(lq);
    showMenuPage('home');
  }
  function showMenuPage(name){
    menuPage = name;
    var homePanel = document.querySelector('#startOverlay .panel.wide');
    if (homePanel) homePanel.classList.toggle('homePage', name === 'home');
    document.querySelectorAll('.menuPage').forEach(function(p){
      p.classList.toggle('on', p.getAttribute('data-page') === name);
    });
    var menu = $('nodeMenu');
    if (menu) menu.style.display = name === 'home' ? '' : 'none';
    var back = $('menuBack');
    if (back) back.classList.toggle('on',
      name !== 'home' && $('startOverlay').classList.contains('open'));
    var ov = $('startOverlay');
    if (ov) ov.scrollTop = 0;
    /* page is already visible above; refresh its heavy content after
       the tap has painted so switching never feels stuck */
    if (name === 'char') deferAfterPaint(function(){
      if (menuPage === 'char') drawPortraits();
    });
    if (name === 'gear') deferAfterPaint(function(){
      if (menuPage === 'gear') updateStreetUI();
    });
    if (name === 'profile') renderProfilePanel();
  }
  /* back / language buttons only live on the menu overlay */
  new MutationObserver(function(){
    var open = $('startOverlay').classList.contains('open');
    var back = $('menuBack'), lq = $('langQuick'), vb = $('volBtnMenu');
    if (back) back.classList.toggle('on', open && menuPage !== 'home');
    if (lq) lq.style.display = open ? '' : 'none';
    if (vb) vb.classList.toggle('on', open);
    if (!open) closeVolPanel();
  }).observe($('startOverlay'), { attributes:true, attributeFilter:['class'] });
  /* tapping the archive bar on home opens its own page (avatar/name),
     not the character page */
  document.addEventListener('click', function(ev){
    var bar = $('profileBar');
    if (bar && bar.contains(ev.target) && menuPage === 'home')
      showMenuPage('profile');
  });
  function enterNode(page, btn, ev){
    /* Switch NOW, in the same frame as the tap; the portal ripple is a
       non-blocking overlay that plays over the transition instead of
       gating it (the old 210ms wait read as input lag on phones). */
    if (page === 'core'){ var c = $('coreBtn'); if (c) c.click(); }
    else if (page === 'guild'){ var g = $('guildBtn'); if (g) g.click(); }
    else if (page === 'blackmarket'){ ensureAudio(); openBlackMarket('startOverlay'); }
    else showMenuPage(page);
    /* no fullscreen portal flash: the page switch itself is the feedback,
       and a clip-path repaint over it read as lag on phones */
  }
  buildMenu();
  /* Esc goes back one level, same as the yellow top-left button.
     Gear detail sheet, patch notes and the volume panel close first. */
  document.addEventListener('keydown', function(ev){
    if (ev.key !== 'Escape') return;
    if ($('invDetail').classList.contains('open')) return;
    var cl = $('changelogOverlay');
    if (cl && cl.classList.contains('open')) return;
    var vp = $('volPanel');
    if (vp && vp.classList.contains('on')) return;
    var pairs = [['equipOverlay','equipCloseBtn'],['guildOverlay','guildCloseBtn'],
      ['coreOverlay','coreCloseBtn'],['blackMarketOverlay','blackMarketCloseBtn']];
    for (var i = 0; i < pairs.length; i++){
      if ($(pairs[i][0]).classList.contains('open')){ $(pairs[i][1]).click(); return; }
    }
    if (menuPage !== 'home' && $('startOverlay').classList.contains('open'))
      showMenuPage('home');
  });
  if ($('volBtnMenu'))
    $('volBtnMenu').classList.toggle('on',
      $('startOverlay').classList.contains('open'));
  i18nObserver.observe(document.body,
    { childList:true, subtree:true, characterData:true });
  if (LANG === 'en') translateAll();
  syncLangBtns();

  updateStreetUI();
  syncClassSelection();
  syncSoundButtons();
  syncSpeedBtn();
  syncQualityBtns();
  syncSandeModeBtns();
  applyVolumes();
  drawPortraits();
  /* Pre-render the hidden core / guild / gear pages in idle chunks so
     the first tap on those nodes only has to flip visibility. Each
     render is skipped if its page is already open by then. */
  scheduleWarm(function(){
    if (!$('coreOverlay').classList.contains('open')) renderCore('');
  });
  scheduleWarm(function(){
    if (!$('guildOverlay').classList.contains('open')) renderGuild('');
  });
  scheduleWarm(function(){
    if (!$('equipOverlay').classList.contains('open')) renderEquip('');
  });
  /* Create the AudioContext on first menu touch (pointerdown fires
     before click), so no click handler pays for audio init. */
  $('startOverlay').addEventListener('pointerdown', function warmAudio(){
    unlockAudio();
    $('startOverlay').removeEventListener('pointerdown', warmAudio);
  });
  requestAnimationFrame(frame);
})();
