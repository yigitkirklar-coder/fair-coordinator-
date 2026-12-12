/* Fair Coordinator · audio manager (narration + songs), shared by index.html and quiz.html.
   Narration is pre-recorded (natural neural voice, MP3 files listed in audio/voice/manifest.js), so it sounds
   the same in Chrome, Edge, Firefox, Safari and on phones. The browser's own speech engine is only a fallback
   for a line that has no recording or a file that fails to load.
   One narration channel: a new line stops the previous one, so voices never overlap. */
(function () {
  'use strict';
  var VOICE = window.FC_VOICE || {};
  var DIR = 'audio/voice/';
  var SILENT = 'data:audio/mpeg;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjYwLjE2LjEwMAAAAAAAAAAAAAAA//tAwAAAAAAAAAAAAAAAAAAAAAAASW5mbwAAAA8AAAADAAAB7wCTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5PKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysr///////////////////////////////////////////8AAAAATGF2YzYwLjMxAAAAAAAAAAAAAAAAJAKjAAAAAAAAAe8wbOiSAAAAAAD/+xDEAAPAAAGkAAAAIAAANIAAAARMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/7EsQpg8AAAaQAAAAgAAA0gAAABFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/7EMRTg8AAAaQAAAAgAAA0gAAABFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV';
  // same rule as the generator (Unicode Extended_Pictographic), so every key matches its recording
  var EMOJI;
  try { EMOJI = new RegExp('[\\p{Extended_Pictographic}\\uFE0F\\u200D]', 'gu'); }
  catch (e) { EMOJI = /[\uD83C-\uDBFF][\uDC00-\uDFFF]|[\u2600-\u27BF\u231A\u231B\u23F0\u23F3\uFE0F\u200D]/g; }

  function norm(s) {
    return String(s || '').replace(EMOJI, '').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
  }

  var el = new Audio();
  el.preload = 'auto';
  var job = null;            // { btn, queue, i, token }
  var token = 0, unlocked = false, idleWaiters = [], listeners = [];

  /* ---- button states: idle / loading / playing / error ---- */
  function labelOf(btn) {
    if (!btn.dataset.fcLabel) btn.dataset.fcLabel = btn.innerHTML;
    return btn.dataset.fcLabel;
  }
  function hasWords(btn) { return norm(labelOf(btn).replace(/<[^>]*>/g, '')).replace(/[^A-Za-z]/g, '').length > 0; }
  function setBtn(btn, st) {
    if (!btn) return;
    var base = labelOf(btn), words = hasWords(btn);
    btn.classList.remove('is-loading', 'is-playing', 'is-error');
    if (st) btn.classList.add('is-' + st);
    btn.setAttribute('aria-busy', st === 'loading' ? 'true' : 'false');
    btn.innerHTML = st === 'loading' ? (words ? '⏳ Loading…' : '⏳')
      : st === 'playing' ? (words ? '⏹ Stop' : '⏹')
      : st === 'error' ? (words ? '⚠️ Try again' : '⚠️') : base;
    if (st === 'playing') btn.title = 'Stop'; else if (st === 'error') btn.title = 'The sound could not play. Tap to try again.'; else btn.removeAttribute('title');
  }
  function emit(state) { for (var i = 0; i < listeners.length; i++) { try { listeners[i](state); } catch (e) {} } }

  /* ---- fallback: the browser's speech engine (best available English voice) ---- */
  var canSynth = 'speechSynthesis' in window, synthVoice = null;
  function pickVoice() {
    if (!canSynth) return;
    var vs = speechSynthesis.getVoices().filter(function (v) { return /^en/i.test(v.lang); });
    var pref = [/natural|neural|online/i, /google us english|google uk english female/i, /samantha|aria|jenny|libby|sonia|serena|karen/i, /en-GB/i, /en-US/i];
    for (var p = 0; p < pref.length && !synthVoice; p++) synthVoice = vs.filter(function (v) { return pref[p].test(v.name) || pref[p].test(v.lang); })[0] || null;
    if (!synthVoice) synthVoice = vs[0] || null;
  }
  if (canSynth) { pickVoice(); if (speechSynthesis.addEventListener) speechSynthesis.addEventListener('voiceschanged', function () { synthVoice = null; pickVoice(); }); }
  function synth(text, my) {
    if (!canSynth) return fail(my);
    try {
      speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(norm(text));
      u.lang = synthVoice ? synthVoice.lang : 'en-GB'; if (synthVoice) u.voice = synthVoice; u.rate = 0.95; u.pitch = 1.05;
      u.onstart = function () { if (my === token && job) { setBtn(job.btn, 'playing'); emit('playing'); } };
      u.onend = function () { if (my === token) next(my); };
      u.onerror = function () { if (my === token) fail(my); };
      speechSynthesis.speak(u);
    } catch (e) { fail(my); }
  }

  /* ---- playback ---- */
  var watchdog = null;
  function clearWatch() { if (watchdog) { clearTimeout(watchdog); watchdog = null; } }
  function playLine(text, my) {
    var f = VOICE[norm(text)];
    clearWatch();
    if (!f) return synth(text, my);
    el.src = DIR + f + '.mp3';
    el.onplaying = function () { if (my !== token) return; clearWatch(); setBtn(job && job.btn, 'playing'); emit('playing'); };
    el.onended = function () { if (my === token) next(my); };
    el.onerror = function () { if (my === token) { clearWatch(); synth(text, my); } };
    // slow connection: if nothing plays within 9 s, use the fallback voice
    watchdog = setTimeout(function () { if (my === token && el.paused) { el.removeAttribute('src'); el.load(); synth(text, my); } }, 9000);
    var p = el.play();
    if (p && p.catch) p.catch(function (err) {
      if (my !== token) return;
      clearWatch();
      if (err && err.name === 'NotAllowedError') finish(my);   // the browser blocked sound without a tap: stay quiet
      else if (err && err.name === 'AbortError') { /* replaced by a newer line */ }
      else synth(text, my);
    });
  }
  function next(my) {
    if (!job || my !== token) return;
    job.i++;
    if (job.i < job.queue.length) playLine(job.queue[job.i], my); else finish(my);
  }
  function finish(my) {
    if (my !== token || !job) return;
    clearWatch(); setBtn(job.btn, null); job = null; emit('idle');
    var w = idleWaiters; idleWaiters = []; w.forEach(function (fn) { fn(); });
  }
  function fail(my) {
    if (my !== token || !job) return;
    var b = job.btn; clearWatch(); job = null; setBtn(b, 'error'); emit('idle');
    if (b) setTimeout(function () { if (b.classList.contains('is-error')) setBtn(b, null); }, 4000);
    var w = idleWaiters; idleWaiters = []; w.forEach(function (fn) { fn(); });
  }

  function stop() {
    token++; clearWatch();
    try { el.pause(); } catch (e) {}
    if (canSynth) try { speechSynthesis.cancel(); } catch (e) {}
    if (job) { setBtn(job.btn, null); job = null; emit('idle'); }
    var w = idleWaiters; idleWaiters = []; w.forEach(function (fn) { fn(); });
  }

  /* speak(text or [texts], { btn }) — tapping the same button again stops it */
  function speak(texts, opts) {
    opts = opts || {};
    var btn = opts.btn || null;
    if (btn && job && job.btn === btn) { stop(); return; }
    stop();
    var q = (Array.isArray(texts) ? texts : [texts]).map(norm).filter(Boolean);
    if (!q.length) return;
    if (FC.beforeSpeak) try { FC.beforeSpeak(); } catch (e) {}
    var my = token;
    job = { btn: btn, queue: q, i: 0 };
    setBtn(btn, 'loading'); emit('loading');
    playLine(q[0], my);
  }

  /* iPhone/iPad: an audio element may play later only if it first played during a tap */
  function unlock() {
    if (unlocked) return; unlocked = true;
    if (job) return;
    try { el.src = SILENT; var p = el.play(); if (p && p.catch) p.catch(function () { unlocked = false; }); } catch (e) {}
  }
  ['pointerdown', 'touchend', 'keydown'].forEach(function (t) { document.addEventListener(t, unlock, { capture: true, passive: true }); });

  /* wire every .listen button inside root: data-say="elementId" (reads that element, without the Turkish hints) or data-text="…" */
  function wire(root) {
    var list = (root || document).querySelectorAll('.listen');
    Array.prototype.forEach.call(list, function (b) {
      if (b.dataset.wired) return; b.dataset.wired = '1';
      b.setAttribute('type', 'button');
      b.addEventListener('click', function () {
        var text = b.dataset.text;
        if (!text && b.dataset.say) {
          var src = document.getElementById(b.dataset.say);
          if (src) { var c = src.cloneNode(true); Array.prototype.forEach.call(c.querySelectorAll('.tr-hint'), function (n) { n.remove(); }); text = c.textContent; }
        }
        speak(text, { btn: b });
      });
    });
  }

  var FC = window.FCAudio = {
    norm: norm, speak: speak, stop: stop, wire: wire,
    busy: function () { return !!job; },
    has: function (t) { return !!VOICE[norm(t)]; },
    onIdle: function (fn, maxMs) { if (!job) return fn(); var done = false, once = function () { if (!done) { done = true; fn(); } }; idleWaiters.push(once); if (maxMs) setTimeout(once, maxMs); },
    onState: function (fn) { listeners.push(fn); },
    beforeSpeak: null
  };
})();
