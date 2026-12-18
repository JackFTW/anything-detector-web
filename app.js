/* Anything Detector! Joke Radar — web copy of the iPhone app.
 * Plain JavaScript, no build step. Everything is unlocked (no ads, no Pro).
 * Tilt logic ported from the iPhone app:
 *   MotionManager.swift  — pitch thresholds + hysteresis
 *   AlarmController.swift — when the alarm starts and stops
 */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var TEST = /[?&]test=1(&|$)/.test(location.search);

  // ---------- Storage (prefixed: every github.io page shares one origin) ----------
  var P = 'ad.';
  function load(key, def) {
    try { var v = localStorage.getItem(P + key); return v === null ? def : JSON.parse(v); } catch (e) { return def; }
  }
  function save(key, val) { try { localStorage.setItem(P + key, JSON.stringify(val)); } catch (e) {} }

  var DEF_NAME = 'Anything Detector';
  var DEF_PHRASE = 'ALERT: Anything Detected!';

  // ---------- Models (RadarTheme.swift, SoundPack.swift) ----------
  var THEMES = [
    ['classicGreen', 'Classic Green',        [.30, .95, .30], [.20, .65, .20], null],
    ['redAlert',     'Red Alert',            [1.0, .20, .20], [.70, .10, .10], [.10, .02, .02]],
    ['police',       'Police',               [.25, .55, 1.0], [1.0, .20, .20], [.04, .05, .12]],
    ['blue',         'Blue Tactical',        [.30, .80, 1.0], [.15, .45, .85], null],
    ['holographic',  'Holographic',          [.60, 1.0, .95], [.45, .80, .90], null],
    ['purple',       'Purple Haze',          [.80, .45, 1.0], [.45, .25, .75], null],
    ['crtRetro',     'CRT Retro',            [1.0, .75, .20], [.85, .55, .15], [.08, .06, .02]],
    ['alienBio',     'Alien Bioluminescent', [.45, 1.0, .70], [.20, .75, .55], null]
  ].map(function (t) { return { id: t[0], name: t[1], p: rgb(t[2]), s: rgb(t[3]), bg: t[4] ? 'rgb(' + rgb(t[4]) + ')' : '#000' }; });
  function rgb(c) { return c.map(function (x) { return Math.round(x * 255); }).join(','); }

  var PACKS = [
    ['classicSub', 'Classic Submarine', null],
    ['policeSiren', 'Police Siren', 'police_siren'],
    ['ambulance', 'Ambulance', 'ambulance'],
    ['fireTruck', 'Fire Truck', 'fire_truck'],
    ['airRaid', 'Air Raid', 'air_raid'],
    ['burglarAlarm', 'Burglar Alarm', 'burglar_alarm'],
    ['battleshipAlarm', 'Battleship Alarm', 'battleship_alarm']
  ].map(function (p) { return { id: p[0], name: p[1], file: p[2] }; });

  function findTheme(id) { return THEMES.filter(function (t) { return t.id === id; })[0] || THEMES[0]; }
  function findPack(id) { return PACKS.filter(function (p) { return p.id === id; })[0] || PACKS[0]; }

  // ---------- State ----------
  var state = {
    power: false, alarm: false, settings: false, tilted: false, monitoring: false,
    name: load('radarDisplayName', DEF_NAME),
    phrase: load('tiltAlarmPhrase', DEF_PHRASE),
    seenReadme: load('hasSeenOnboardingToast', false),
    theme: load('selectedRadarTheme', 'classicGreen'),
    pack: load('selectedSoundPack', 'classicSub'),
    configs: load('savedConfigurations', [])
  };
  if (!Array.isArray(state.configs)) state.configs = [];

  // ================= AUDIO =================
  // iPhone blocks sound until a tap, so the audio engine is created and
  // resumed inside the first touch. 'playback' lets it play with the ring
  // switch on silent (Safari 17+), like the app's .playback session.
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
  var ctx = null, loopSrc = null, playToken = 0, buffers = {}, pending = {};
  function unlockAudio() {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!ctx) { try { ctx = new AC(); } catch (e) { return; } }
    if (ctx.state !== 'running') { try { ctx.resume(); } catch (e) {} }
    try { // one silent sample: the classic iOS unlock
      var s = ctx.createBufferSource(); s.buffer = ctx.createBuffer(1, 1, 22050); s.connect(ctx.destination); s.start(0);
    } catch (e) {}
  }
  ['touchend', 'pointerdown', 'click', 'keydown'].forEach(function (ev) {
    document.addEventListener(ev, unlockAudio, { capture: true, passive: true });
  });

  // Classic Submarine is synthesized in the app (SoundManager.swift):
  // 400 Hz square wave, amplitude 0.3, on for 0.4 s then off for 0.4 s.
  function subBuffer() {
    var sr = ctx.sampleRate, n = Math.round(sr * 0.8), b = ctx.createBuffer(1, n, sr), d = b.getChannelData(0);
    for (var i = 0; i < n; i++) {
      var t = i / sr;
      d[i] = t < 0.4 ? (Math.sin(2 * Math.PI * 400 * t) > 0 ? 0.3 : -0.3) : 0;
    }
    b._loop = [0, b.duration];
    return b;
  }
  // The bundled clips have short silent edges; loop only the audible part.
  function audibleRange(b) {
    var d = b.getChannelData(0), n = d.length, th = 0.003, a = 0, z = n - 1;
    while (a < n && Math.abs(d[a]) < th) a++;
    while (z > a && Math.abs(d[z]) < th) z--;
    if (z - a < b.sampleRate * 0.25) return [0, b.duration];
    return [a / b.sampleRate, (z + 1) / b.sampleRate];
  }
  function getBuffer(pack) {
    if (buffers[pack.id]) return Promise.resolve(buffers[pack.id]);
    if (!pack.file) { buffers[pack.id] = subBuffer(); return Promise.resolve(buffers[pack.id]); }
    if (pending[pack.id]) return pending[pack.id];
    pending[pack.id] = fetch('sounds/' + pack.file + '.mp3')
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); })
      .then(function (ab) { return new Promise(function (res, rej) { ctx.decodeAudioData(ab, res, rej); }); })
      .then(function (b) { b._loop = audibleRange(b); buffers[pack.id] = b; delete pending[pack.id]; return b; })
      .catch(function (e) { delete pending[pack.id]; throw e; });
    return pending[pack.id];
  }
  function preload(packId) { if (ctx) getBuffer(findPack(packId)).catch(function () {}); }
  function playLoop(packId) {
    stopLoop();
    if (!ctx) return;
    if (ctx.state !== 'running') { try { ctx.resume(); } catch (e) {} }
    var token = ++playToken;
    getBuffer(findPack(packId)).then(function (b) {
      if (token !== playToken) return;
      var s = ctx.createBufferSource();
      s.buffer = b; s.loop = true; s.loopStart = b._loop[0]; s.loopEnd = b._loop[1];
      s.connect(ctx.destination);
      s.start(0, b._loop[0]);
      loopSrc = s;
    }).catch(function () {});
  }
  function stopLoop() {
    playToken++;
    if (loopSrc) { try { loopSrc.stop(); } catch (e) {} try { loopSrc.disconnect(); } catch (e) {} loopSrc = null; }
  }

  // ---------- Speech (AVSpeechSynthesizer loop with 0.5 s gap) ----------
  var synth = window.speechSynthesis, speakLoop = false, speakTimer = 0, currentUtt = null, voice = null;
  function pickVoice() {
    if (!synth) return;
    var vs = synth.getVoices().filter(function (v) { return /^en[-_]US$/i.test(v.lang); });
    voice = vs.filter(function (v) { return v.name === 'Samantha'; })[0] || vs[0] || null;
  }
  if (synth) { pickVoice(); if ('onvoiceschanged' in synth) synth.onvoiceschanged = pickVoice; }
  function unlockSpeech() { // iPhone needs one utterance started from a tap
    if (!synth || unlockSpeech.done) return;
    unlockSpeech.done = true;
    try { var u = new SpeechSynthesisUtterance(' '); u.volume = 0; synth.speak(u); } catch (e) {}
  }
  function speakNext() {
    if (!speakLoop || !synth) return;
    var text = state.phrase.trim();
    if (!text) return;
    var u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US'; if (voice) u.voice = voice; u.rate = 1; u.pitch = 1; u.volume = 1;
    u.onend = function () { if (speakLoop && currentUtt === u) speakTimer = setTimeout(speakNext, 500); };
    currentUtt = u; // keep a reference: Safari can drop onend for collected utterances
    synth.speak(u);
  }
  function startSpeech() { if (!synth) return; speakLoop = true; synth.cancel(); speakNext(); }
  function stopSpeech() { speakLoop = false; clearTimeout(speakTimer); currentUtt = null; if (synth) synth.cancel(); }

  // ---------- Vibration (Android; iPhone Safari has none) ----------
  var buzzTimer = 0;
  function startBuzz() {
    if (!navigator.vibrate) return;
    try { navigator.vibrate(6000); } catch (e) {}
    buzzTimer = setInterval(function () { try { navigator.vibrate(6000); } catch (e) {} }, 5000);
  }
  function stopBuzz() { clearInterval(buzzTimer); if (navigator.vibrate) { try { navigator.vibrate(0); } catch (e) {} } }

  // ================= MOTION (MotionManager.swift) =================
  // CoreMotion attitude.pitch: upright portrait = +90°, flat face up = 0°,
  // top edge dipped below flat = negative. The web's equivalent is
  // asin(sin(beta)) from deviceorientation (same value, any gamma).
  var ON_THRESHOLD = -0.01745;  // rad, about -1.0°  (MotionManager.swift:24)
  var OFF_THRESHOLD = -0.01;    // rad, about -0.57° (MotionManager.swift:25)
  var gotReading = false, sensorTimer = 0;

  function handleReading(betaDeg) {
    if (!state.monitoring || betaDeg === null || betaDeg === undefined || isNaN(betaDeg)) return;
    gotReading = true;
    var pitch = Math.asin(Math.sin(betaDeg * Math.PI / 180));
    // Hysteresis: stricter to switch ON than to switch OFF (MotionManager.swift:27-32)
    var next = state.tilted ? pitch <= OFF_THRESHOLD : pitch <= ON_THRESHOLD;
    setTilted(next);
  }
  function onOrientation(e) { handleReading(e.beta); }

  function startMonitoring() {
    if (state.monitoring) return;
    state.monitoring = true;
    gotReading = false;
    window.addEventListener('deviceorientation', onOrientation);
    clearTimeout(sensorTimer);
    sensorTimer = setTimeout(function () {
      if (state.monitoring && !gotReading) showNotice('No tilt sensor found on this device, so the alarm can\u2019t go off. Try it on a phone.');
    }, 2500);
  }
  function stopMonitoring() {
    window.removeEventListener('deviceorientation', onOrientation);
    clearTimeout(sensorTimer);
    state.monitoring = false;
    setTilted(false);
  }

  // ================= ALARM (AlarmController.swift) =================
  // Same rule as the Combine sink in AlarmController.init (lines 39-47):
  // only acts when the tilt state changes.
  function setTilted(next) {
    if (state.tilted === next) return;
    state.tilted = next;
    if (state.power && next && !state.settings) {
      if (!state.alarm) triggerAlarm();
    } else if (state.alarm) {
      stopAlarm();
    }
  }

  function triggerAlarm() {
    state.alarm = true;
    showAlarmOverlay();
    // Sound + voice first, then vibration (same priority as the app).
    setTimeout(function () {
      if (!state.alarm) return;
      playLoop(state.pack);
      startSpeech();
      startBuzz();
    }, 0);
  }
  function stopAlarm() {
    state.alarm = false;
    $('alarm').hidden = true;
    stopLoop(); stopSpeech(); stopBuzz();
    updateReadme();
  }

  function showAlarmOverlay() {
    var box = $('alarmWords');
    box.textContent = '';
    var words = state.phrase.split(' ').filter(Boolean);
    words.forEach(function (w) { var d = document.createElement('div'); d.textContent = w; box.appendChild(d); });
    $('alarm').hidden = false;
    $('readme').hidden = true;
    fitAlarmWords();
  }
  // Each word on its own line at 80 pt, shrunk (down to 20%) to fit, like
  // .lineLimit(1).minimumScaleFactor(0.2) in ContentView.swift.
  function fitAlarmWords() {
    var box = $('alarmWords'); if ($('alarm').hidden) return;
    var cs = getComputedStyle(box);
    var maxW = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    var kids = Array.prototype.slice.call(box.children);
    kids.forEach(function (k) {
      k.style.fontSize = '80px';
      var w = k.scrollWidth;
      k.style.fontSize = Math.max(16, Math.min(80, 80 * maxW / Math.max(w, 1))) + 'px';
    });
    var maxH = box.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    var h = box.scrollHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    if (h > maxH && h > 0) {
      var f = maxH / h;
      kids.forEach(function (k) { k.style.fontSize = Math.max(12, parseFloat(k.style.fontSize) * f) + 'px'; });
    }
  }

  // ================= POWER =================
  var wakeLock = null;
  function requestWake() {
    if (!('wakeLock' in navigator) || wakeLock || document.visibilityState !== 'visible') return;
    navigator.wakeLock.request('screen').then(function (l) {
      wakeLock = l;
      l.addEventListener('release', function () { wakeLock = null; });
      if (!state.power) releaseWake();
    }).catch(function () {});
  }
  function releaseWake() { if (wakeLock) { try { wakeLock.release(); } catch (e) {} wakeLock = null; } }

  function setPower(on) {
    if (state.power === on) return;
    state.power = on;
    document.body.classList.toggle('on', on);
    var sw = $('powerSwitch');
    sw.setAttribute('aria-checked', on ? 'true' : 'false');
    if (navigator.vibrate) { try { navigator.vibrate(15); } catch (e) {} }
    if (on) {
      requestWake();
      preload(state.pack);
    } else {
      releaseWake();
      hideNotice();
      stopMonitoring();
      stopAlarm();
    }
  }

  // Called straight from the tap, so iPhone allows the permission box,
  // sound and speech.
  function powerFromGesture(on) {
    if (on === state.power) return;
    if (!on) { setPower(false); return; }
    unlockAudio();
    unlockSpeech();
    var reqs = [];
    var DOE = window.DeviceOrientationEvent, DME = window.DeviceMotionEvent;
    if (DOE && typeof DOE.requestPermission === 'function') reqs.push(DOE.requestPermission());
    if (DME && typeof DME.requestPermission === 'function') reqs.push(DME.requestPermission());
    setPower(true);
    if (!reqs.length) {
      if (!DOE) showNotice('This browser has no tilt sensor support, so the alarm can\u2019t go off.');
      startMonitoring();
      return;
    }
    Promise.all(reqs.map(function (p) { return p.then(function (r) { return r; }, function () { return 'denied'; }); }))
      .then(function (res) {
        if (!state.power) return;
        if (res[0] === 'granted') { startMonitoring(); return; }
        showNotice('Motion access is off, so tilting can\u2019t set off the alarm. Close this page, open it again, then tap Allow.');
        if (TEST) startMonitoring(); // ?test=1: let __adTest.tilt() drive the alarm with no real sensor
      });
  }

  // Tap toggles; a flick up turns on, a flick down turns off (6 px, like the app).
  (function wireSwitch() {
    var sw = $('powerSwitch'), startY = null, swipedAt = 0;
    sw.addEventListener('pointerdown', function (e) { startY = e.clientY; });
    sw.addEventListener('touchstart', function (e) { startY = e.touches[0].clientY; }, { passive: true });
    function end(y) {
      if (startY === null) return;
      var dy = y - startY; startY = null;
      if (dy < -6) { swipedAt = Date.now(); powerFromGesture(true); }
      else if (dy > 6) { swipedAt = Date.now(); powerFromGesture(false); }
    }
    sw.addEventListener('touchend', function (e) { end(e.changedTouches[0].clientY); });
    sw.addEventListener('mouseup', function (e) { end(e.clientY); });
    sw.addEventListener('click', function () {
      if (Date.now() - swipedAt < 500) return;
      powerFromGesture(!state.power);
    });
  })();

  var noticeTimer = 0;
  function showNotice(msg) {
    var n = $('notice'); n.textContent = msg; n.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(hideNotice, 8000);
  }
  function hideNotice() { clearTimeout(noticeTimer); $('notice').hidden = true; }
  $('notice').addEventListener('click', hideNotice);

  // Leaving the page stops the alarm (AlarmController.handleBackground).
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') { if (state.alarm) stopAlarm(); }
    else if (state.power) requestWake();
  });

  // ================= THEME + TITLE =================
  function applyTheme() {
    var t = findTheme(state.theme), r = document.documentElement.style;
    r.setProperty('--p', t.p); r.setProperty('--s', t.s); r.setProperty('--dish', t.bg);
  }
  function applyName() { $('title').textContent = state.name; }

  // ================= READ ME CARD =================
  function makeCard(onOk) {
    var c = $('cardTpl').content.firstElementChild.cloneNode(true);
    c.querySelector('.ok-btn').addEventListener('click', onOk);
    return c;
  }
  var readmeCard = null;
  function updateReadme() {
    var box = $('readme');
    var show = !state.seenReadme && !state.alarm && !$('splash') ;
    $('settingsBtn').disabled = !state.seenReadme;
    if (!show) { box.hidden = true; return; }
    if (!readmeCard) {
      readmeCard = makeCard(function () {
        state.seenReadme = true; save('hasSeenOnboardingToast', true);
        updateReadme();
      });
      box.appendChild(readmeCard);
    }
    box.hidden = false;
    placeReadme();
  }
  // Same fallbacks as ContentView.onboardingToast: the first one that fits.
  var READ_ME_FITS = [[220, ''], [100, ''], [100, 'compact'], [100, 'compact tight'], [16, 'compact tight']];
  function placeReadme() {
    var box = $('readme'); if (box.hidden || !readmeCard) return;
    box.classList.remove('scroll');
    for (var i = 0; i < READ_ME_FITS.length; i++) {
      box.style.bottom = 'calc(env(safe-area-inset-bottom, 0px) + ' + READ_ME_FITS[i][0] + 'px)';
      readmeCard.className = ('card ' + READ_ME_FITS[i][1]).trim();
      if (readmeCard.offsetHeight <= box.clientHeight) return;
    }
    box.classList.add('scroll');
  }

  // ================= SETTINGS =================
  var nameInput = $('nameInput'), phraseInput = $('phraseInput');
  function openSettings() {
    if (!state.seenReadme) return;
    state.settings = true;
    if (state.alarm) stopAlarm(); // AlarmController: isSettingsOpen didSet
    nameInput.value = state.name;
    phraseInput.value = state.phrase;
    renderSettings();
    showPage('page-main', false);
    $('settings').hidden = false;
  }
  function closeSettings() {
    stopPreview();
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    hideInstructions();
    $('settings').hidden = true;
    state.settings = false;
    checkUpright();
  }
  $('settingsBtn').addEventListener('click', openSettings);
  document.querySelectorAll('[data-close]').forEach(function (b) { b.addEventListener('click', closeSettings); });

  nameInput.addEventListener('input', function () { state.name = nameInput.value; save('radarDisplayName', state.name); applyName(); });
  phraseInput.addEventListener('input', function () { state.phrase = phraseInput.value; save('tiltAlarmPhrase', state.phrase); });
  [nameInput, phraseInput].forEach(function (inp) {
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') inp.blur(); });
  });

  $('saveConfigBtn').addEventListener('click', function () {
    var dup = state.configs.some(function (c) { return c.radarName === state.name && c.alarmPhrase === state.phrase; });
    if (!dup && state.configs.length < 5) {
      state.configs.unshift({ id: String(Date.now()), radarName: state.name, alarmPhrase: state.phrase });
      save('savedConfigurations', state.configs);
    }
    closeSettings();
  });

  function renderSettings() {
    var full = state.configs.length >= 5, sb = $('saveConfigBtn');
    sb.disabled = full;
    var list = $('savedList'); list.textContent = '';
    $('savedSection').hidden = !state.configs.length;
    state.configs.forEach(function (c, i) {
      var row = document.createElement('div'); row.className = 'cfg';
      var b = document.createElement('button'); b.className = 'row'; b.type = 'button';
      var n = document.createElement('span'); n.className = 'cfg-name'; n.textContent = c.radarName;
      var p = document.createElement('span'); p.className = 'cfg-phrase'; p.textContent = c.alarmPhrase;
      b.appendChild(n); b.appendChild(p);
      b.addEventListener('click', function () {
        state.name = c.radarName; state.phrase = c.alarmPhrase;
        save('radarDisplayName', state.name); save('tiltAlarmPhrase', state.phrase);
        nameInput.value = state.name; phraseInput.value = state.phrase; applyName();
      });
      var del = document.createElement('button'); del.className = 'cfg-del'; del.type = 'button'; del.textContent = 'Delete';
      del.setAttribute('aria-label', 'Delete ' + c.radarName);
      del.addEventListener('click', function () {
        state.configs.splice(i, 1); save('savedConfigurations', state.configs); renderSettings();
      });
      row.appendChild(b); row.appendChild(del); list.appendChild(row);
    });
    $('themeValue').textContent = findTheme(state.theme).name;
    $('soundValue').textContent = findPack(state.pack).name;
  }

  // ---- Sub-pages ----
  function showPage(id, animate) {
    document.querySelectorAll('#settings .page').forEach(function (p) {
      p.hidden = p.id !== id;
      p.classList.toggle('push', !!animate && p.id === id);
      if (p.id === id) { var f = p.querySelector('.form'); if (f && animate) f.scrollTop = 0; }
    });
  }
  document.querySelectorAll('[data-go]').forEach(function (b) {
    b.addEventListener('click', function () {
      var id = b.getAttribute('data-go');
      if (id === 'page-themes') renderThemes();
      if (id === 'page-sounds') renderSounds();
      showPage(id, true);
    });
  });
  document.querySelectorAll('[data-back]').forEach(function (b) {
    b.addEventListener('click', function () { stopPreview(); renderSettings(); showPage('page-main', false); });
  });

  function miniRadar(t) {
    return '<div class="mini" style="--tp:' + t.p + '">' +
      '<svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="31" fill="' + t.bg + '" stroke="rgba(' + t.p + ',.8)" stroke-width="2"/>' +
      '<g stroke="rgba(' + t.s + ',.6)" stroke-width=".6" fill="none"><line x1="32" y1="0" x2="32" y2="64"/><line x1="0" y1="32" x2="64" y2="32"/><circle cx="32" cy="32" r="16"/></g></svg>' +
      '<div class="msweep"></div>' +
      '<svg viewBox="0 0 64 64"><circle cx="22.4" cy="28.8" r="2" fill="rgba(' + t.p + ',.55)"/></svg></div>';
  }
  function renderThemes() {
    var list = $('themeList'); list.textContent = '';
    THEMES.forEach(function (t) {
      var sel = t.id === state.theme;
      var b = document.createElement('button'); b.type = 'button'; b.className = 'row theme-row';
      b.innerHTML = miniRadar(t) +
        '<span class="grow"><div class="t-name"></div>' + (sel ? '<div class="t-sel">Selected</div>' : '') + '</span>' +
        '<span class="check' + (sel ? ' on' : '') + '"></span>';
      b.querySelector('.t-name').textContent = t.name;
      b.addEventListener('click', function () { state.theme = t.id; save('selectedRadarTheme', t.id); applyTheme(); renderThemes(); });
      list.appendChild(b);
    });
  }

  // ---- Sound previews (8 s loop, like SoundManager.previewSound) ----
  var previewTimer = 0, previewing = null;
  function startPreview(id) {
    clearTimeout(previewTimer);
    unlockAudio();
    previewing = id;
    playLoop(id);
    previewTimer = setTimeout(stopPreview, 8000);
    markPlaying();
  }
  function stopPreview() {
    clearTimeout(previewTimer);
    if (previewing !== null && !state.alarm) stopLoop();
    previewing = null;
    markPlaying();
  }
  function markPlaying() {
    document.querySelectorAll('#soundList .play').forEach(function (p) { p.classList.toggle('playing', p.getAttribute('data-id') === previewing); });
  }
  function renderSounds() {
    var list = $('soundList'); list.textContent = '';
    PACKS.forEach(function (p) {
      var sel = p.id === state.pack;
      var row = document.createElement('div'); row.className = 'row';
      row.innerHTML = '<span class="check' + (sel ? ' on' : '') + '"></span><span class="grow"></span>' +
        '<button type="button" class="play" data-id="' + p.id + '" aria-label="Preview ' + p.name + '"></button>';
      row.querySelector('.grow').textContent = p.name;
      row.style.cursor = 'pointer';
      row.addEventListener('click', function (e) {
        if (e.target.classList.contains('play')) return;
        stopPreview();
        state.pack = p.id; save('selectedSoundPack', p.id); preload(p.id); renderSounds();
      });
      row.querySelector('.play').addEventListener('click', function () {
        if (previewing === p.id) stopPreview(); else startPreview(p.id);
      });
      list.appendChild(row);
    });
    markPlaying();
  }

  // ---- App Instructions overlay ----
  var instrCard = null;
  $('instructionsBtn').addEventListener('click', function () {
    var box = $('instructions');
    box.textContent = '';
    instrCard = makeCard(hideInstructions);
    box.appendChild(instrCard);
    box.hidden = false;
    placeInstructions();
  });
  $('instructions').addEventListener('click', function (e) { if (e.target === $('instructions')) hideInstructions(); });
  function hideInstructions() { $('instructions').hidden = true; $('instructions').textContent = ''; instrCard = null; }
  function placeInstructions() {
    var box = $('instructions'); if (box.hidden || !instrCard) return;
    box.classList.remove('scroll');
    var cs = getComputedStyle(box);
    var avail = box.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    var fits = ['', 'compact', 'compact tight'];
    for (var i = 0; i < fits.length; i++) {
      instrCard.className = ('card ' + fits[i]).trim();
      if (instrCard.offsetHeight <= avail) return;
    }
    box.classList.add('scroll');
  }

  // ================= UPRIGHT ONLY (UprightOnlyView.swift) =================
  function checkUpright() {
    var a = document.activeElement;
    if (a && a.tagName === 'INPUT') return; // the on-screen keyboard shrinks the window on Android
    var sideways = window.innerWidth > window.innerHeight;
    $('upright').hidden = !sideways;
    if (sideways) {
      setPower(false);
      if (state.settings) closeSettings();
    }
  }

  // ViewThatFits(regularLayout, compactLayout): the roomy layout (60 pt top,
  // 30 pt gaps, full 300 pt radar) only when all of it fits; otherwise the
  // compact one (8 pt top, 12 pt gaps) whose radar shrinks to the space left.
  function chooseLayout() {
    var b = document.body, m = $('main');
    b.classList.remove('regular');
    var cs = getComputedStyle(m);
    var avail = m.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    var fixed = $('title').offsetHeight + document.querySelector('.fun').offsetHeight +
      document.querySelector('.power').offsetHeight + document.querySelector('.panel').offsetHeight + 20;
    if (avail >= fixed + 300 + 52 + 30 * 6) b.classList.add('regular');
  }

  var resizeQueued = false;
  window.addEventListener('resize', function () {
    if (resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(function () {
      resizeQueued = false;
      checkUpright(); chooseLayout(); placeReadme(); placeInstructions(); fitAlarmWords();
    });
  });

  // ================= START =================
  applyTheme();
  applyName();
  checkUpright();
  chooseLayout();
  var splashStart = Date.now();
  function hideSplash() {
    var s = $('splash'); if (!s || s.classList.contains('fade')) return;
    s.classList.add('fade');
    setTimeout(function () { if (s.parentNode) s.parentNode.removeChild(s); updateReadme(); }, 360);
  }
  function revealWhenReady() { setTimeout(hideSplash, Math.max(0, 400 - (Date.now() - splashStart))); }
  if (document.readyState === 'complete') revealWhenReady(); else window.addEventListener('load', revealWhenReady);
  setTimeout(hideSplash, 2500); // hard cap, like maxSplashDuration
  updateReadme();

  // ================= TEST HOOK (?test=1 only) =================
  if (TEST) {
    window.__adTest = {
      // Feeds a fake tilt reading (degrees; 90 = upright, 0 = flat,
      // negative = top dipped below flat) through the real motion handler.
      tilt: function (deg) { handleReading(deg); return { tilted: state.tilted, alarm: state.alarm }; },
      state: function () {
        return { power: state.power, monitoring: state.monitoring, tilted: state.tilted, alarm: state.alarm, settings: state.settings,
                 name: state.name, phrase: state.phrase, theme: state.theme, pack: state.pack, audio: ctx ? ctx.state : 'none',
                 soundPlaying: !!loopSrc, speechLoop: speakLoop, previewing: previewing };
      }
    };
  }
})();
