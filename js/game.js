/*
 * Cinder Mill - scene, sound, input, shop and save handling.
 * Rules live in js/engine.js. Everything here is drawn in code on one canvas.
 */
(function () {
  'use strict';

  var E = window.CinderMillEngine;
  var SAVE_KEY = E.SAVE_KEY;

  function $(id) { return document.getElementById(id); }

  function readSave() {
    try { return window.localStorage.getItem(SAVE_KEY); } catch (e) { return null; }
  }

  var savedText = readSave();
  var state = E.deserialize(savedText);
  var firstVisit = !savedText;

  var els = {
    canvas: $('scene'),
    coins: $('coins'), rate: $('rate'), best: $('best'),
    goalFill: $('goalFill'), goalText: $('goalText'), goalBar: $('goalBar'),
    heatFill: $('heatFill'), heatText: $('heatText'),
    stokeBtn: $('stokeBtn'), stokeValue: $('stokeValue'),
    shopIncome: $('shopIncome'), upgrades: $('upgrades'),
    btnSound: $('btnSound'), btnHelp: $('btnHelp'),
    help: $('help'), win: $('win'),
    btnCloseHelp: $('btnCloseHelp'), btnAgain: $('btnAgain'), btnCloseWin: $('btnCloseWin'),
    winLine: $('winLine'), winTime: $('winTime'), winStokes: $('winStokes'), winAuto: $('winAuto'), winBest: $('winBest')
  };

  var ctx = els.canvas.getContext('2d');
  var W = 800, H = 480, DPR = 1;
  var L = {};
  var wheelAngle = 0, lastTime = 0, saveTimer = 0, uiTimer = 0;
  var cards = {};
  var hudCache = {};
  var popups = [], sparks = [], smoke = [], embers = [], rings = [];
  var smokeTimer = 0, emberTimer = 0, lastAutoSound = 0, resetKey = 0;
  var overlayOpen = null; /* 'help' | 'win' | null */

  /* ---------------------------------------------------------------- sound */

  var audio = (function () {
    var actx = null;
    var noise = null;

    function ac() {
      if (state.muted) return null;
      try {
        if (!actx) {
          var C = window.AudioContext || window.webkitAudioContext;
          if (!C) return null;
          actx = new C();
          var len = Math.floor(actx.sampleRate * 0.5);
          noise = actx.createBuffer(1, len, actx.sampleRate);
          var data = noise.getChannelData(0);
          for (var i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
        }
        if (actx.state === 'suspended') actx.resume();
        return actx;
      } catch (e) { return null; }
    }

    function tone(a, freq, dur, type, gain, slideTo, delay) {
      var t0 = a.currentTime + (delay || 0);
      var o = a.createOscillator();
      var g = a.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, t0);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(gain, t0 + Math.min(0.02, dur * 0.3));
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g); g.connect(a.destination);
      o.start(t0); o.stop(t0 + dur + 0.03);
    }

    function whoosh(a, dur, freq, q, gain) {
      if (!noise) return;
      var t0 = a.currentTime;
      var src = a.createBufferSource();
      src.buffer = noise;
      src.loop = true;
      var f = a.createBiquadFilter();
      f.type = 'bandpass';
      f.Q.value = q;
      f.frequency.setValueAtTime(freq, t0);
      f.frequency.exponentialRampToValueAtTime(Math.max(80, freq * 0.45), t0 + dur);
      var g = a.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(gain, t0 + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(f); f.connect(g); g.connect(a.destination);
      src.start(t0); src.stop(t0 + dur + 0.03);
    }

    return {
      unlock: function () { ac(); },
      stoke: function (hot) {
        var a = ac(); if (!a) return;
        var jitter = 0.9 + Math.random() * 0.25;
        whoosh(a, 0.2, (520 + hot * 260) * jitter, 0.9, 0.2);
        tone(a, (130 + hot * 30) * jitter, 0.15, 'sine', 0.16, 58);
      },
      auto: function (value) {
        var a = ac(); if (!a) return;
        var now = a.currentTime;
        if (now - lastAutoSound < 0.07) return;
        lastAutoSound = now;
        var f = 520 + Math.min(600, value * 6);
        tone(a, f, 0.09, 'triangle', 0.028, f * 1.35);
      },
      buy: function () {
        var a = ac(); if (!a) return;
        tone(a, 523.25, 0.12, 'triangle', 0.1);
        tone(a, 783.99, 0.18, 'triangle', 0.1, null, 0.07);
        whoosh(a, 0.12, 1800, 1.2, 0.05);
      },
      win: function () {
        var a = ac(); if (!a) return;
        var notes = [392, 523.25, 659.25, 783.99, 1046.5];
        for (var i = 0; i < notes.length; i++) {
          tone(a, notes[i], 0.55, 'triangle', 0.1, null, i * 0.11);
          tone(a, notes[i] / 2, 0.5, 'sine', 0.06, null, i * 0.11);
        }
      },
      soft: function () {
        var a = ac(); if (!a) return;
        tone(a, 220, 0.1, 'sine', 0.05, 180);
      }
    };
  })();

  /* ------------------------------------------------------------- helpers */

  function fmtInt(n) {
    return Math.round(n).toLocaleString('en-US');
  }
  function fmtRate(n) {
    if (n >= 1000) return fmtInt(n);
    if (n >= 100) return String(Math.round(n));
    return (Math.round(n * 10) / 10).toFixed(1);
  }
  function fmtTime(sec) {
    sec = Math.max(0, Math.floor(sec));
    var m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function rand(a, b) { return a + Math.random() * (b - a); }
  function setText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }

  function save() {
    try { window.localStorage.setItem(SAVE_KEY, E.serialize(state)); } catch (e) { /* storage full or off */ }
  }

  /* --------------------------------------------------------------- layout */

  function resize() {
    var wrap = els.canvas.parentNode;
    var r = wrap.getBoundingClientRect();
    W = Math.max(240, Math.round(r.width));
    H = Math.max(160, Math.round(r.height));
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    var pw = Math.round(W * DPR), ph = Math.round(H * DPR);
    if (els.canvas.width !== pw || els.canvas.height !== ph) {
      els.canvas.width = pw;
      els.canvas.height = ph;
    }
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    computeLayout();
  }

  function computeLayout() {
    var riverY = Math.round(H * 0.60);
    var R = Math.min(H * 0.155, W * 0.098);
    var wheel1 = { x: W * 0.42, y: riverY + R * 0.18, r: R };
    var wheel2 = { x: wheel1.x + R * 2.08, y: wheel1.y, r: R * 0.92 };
    var wheel3 = { x: wheel1.x + R * 3.86, y: wheel1.y, r: R * 0.78 };
    var millW = R * 1.72, millH = H * 0.30;
    var millRight = wheel1.x - R * 0.62;
    var millLeft = millRight - millW;
    var millBottom = riverY + R * 0.12;
    var millTop = millBottom - millH;
    var forge = {
      x: millLeft + millW * 0.48,
      y: millBottom,
      w: millW * 0.46,
      h: H * 0.125
    };
    L = {
      riverY: riverY,
      R: R,
      w1: wheel1, w2: wheel2, w3: wheel3,
      mill: { x: millLeft, w: millW, top: millTop, bottom: millBottom, h: millH, right: millRight },
      forge: forge,
      chim: { x: millLeft + millW * 0.80, top: millTop - H * 0.085 },
      weir: { x: W * 0.68, y: riverY, w: W * 0.31, h: H * 0.075 }
    };
  }

  /* ------------------------------------------------------------ particles */

  function spawnPopup(x, y, text, kind) {
    popups.push({
      x: x, y: y, text: text, kind: kind || 'stoke',
      age: 0, life: kind === 'auto' ? 0.85 : 1.05,
      vy: kind === 'auto' ? -30 : -46,
      drift: rand(-12, 12),
      size: kind === 'auto' ? 15 : (kind === 'upgrade' ? 22 : 24)
    });
    if (popups.length > 40) popups.shift();
  }

  function spawnBurst(x, y, count, power) {
    for (var i = 0; i < count; i++) {
      var a = rand(-Math.PI * 0.92, -Math.PI * 0.08);
      var sp = rand(40, 150) * (power || 1);
      sparks.push({
        x: x + rand(-4, 4), y: y + rand(-4, 4),
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 20,
        age: 0, life: rand(0.45, 1.0), size: rand(1.4, 3.1),
        color: Math.random() < 0.35 ? '#ffe0c4' : (Math.random() < 0.6 ? '#ff8a52' : '#e2582f')
      });
    }
    rings.push({ x: x, y: y, age: 0, life: 0.4, r0: 8, r1: 46 });
    if (sparks.length > 220) sparks.splice(0, sparks.length - 220);
  }

  function spawnCelebration() {
    for (var i = 0; i < 70; i++) {
      sparks.push({
        x: rand(W * 0.15, W * 0.85), y: rand(H * 0.1, H * 0.55),
        vx: rand(-30, 30), vy: rand(-90, -20),
        age: -rand(0, 0.6), life: rand(1.0, 2.2), size: rand(1.6, 3.4),
        color: Math.random() < 0.4 ? '#ffe0c4' : (Math.random() < 0.6 ? '#ff8a52' : '#7fc4c7')
      });
    }
  }

  function ageParticles(dt) {
    var i;
    for (i = popups.length - 1; i >= 0; i--) {
      var p = popups[i];
      p.age += dt;
      p.y += p.vy * dt;
      p.x += p.drift * dt;
      p.vy *= (1 - 1.6 * dt);
      if (p.age >= p.life) popups.splice(i, 1);
    }
    for (i = sparks.length - 1; i >= 0; i--) {
      var s = sparks[i];
      s.age += dt;
      if (s.age < 0) continue;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.vy += 55 * dt;
      s.vx *= (1 - 1.1 * dt);
      if (s.age >= s.life) sparks.splice(i, 1);
    }
    for (i = rings.length - 1; i >= 0; i--) {
      rings[i].age += dt;
      if (rings[i].age >= rings[i].life) rings.splice(i, 1);
    }
    for (i = smoke.length - 1; i >= 0; i--) {
      var m = smoke[i];
      m.age += dt;
      m.x += (m.vx + Math.sin(m.age * 1.3 + m.seed) * 10) * dt;
      m.y += m.vy * dt;
      m.r += m.grow * dt;
      if (m.age >= m.life) smoke.splice(i, 1);
    }
  }

  function spawnSceneParticles(dt) {
    var d = E.derive(state);
    var heatFrac = state.heat / E.HEAT_MAX;
    if (L.riverY) {
      /* chimney smoke */
      smokeTimer += dt * (1.7 + heatFrac * 2.2 + d.levels.kiln * 0.25);
      while (smokeTimer >= 1) {
        smokeTimer -= 1;
        smoke.push({
          x: L.chim.x + rand(-2, 2), y: L.chim.top + rand(-2, 2),
          vx: rand(6, 20), vy: rand(-34, -20), r: rand(5, 9), grow: rand(6, 11),
          age: 0, life: rand(2.6, 4.0), seed: rand(0, 6.28)
        });
      }
      /* forge embers, more when hot */
      var er = 1.2 + heatFrac * 13;
      emberTimer += dt * er;
      while (emberTimer >= 1) {
        emberTimer -= 1;
        embers.push({
          x: L.forge.x + rand(-L.forge.w * 0.34, L.forge.w * 0.34),
          y: L.forge.y - rand(4, L.forge.h * 0.75),
          vx: rand(-9, 9), vy: rand(-46, -22),
          age: 0, life: rand(0.9, 2.1), size: rand(1.1, 2.4),
          seed: rand(0, 6.28)
        });
      }
      for (var i = embers.length - 1; i >= 0; i--) {
        var e = embers[i];
        e.age += dt;
        e.x += (e.vx + Math.sin(e.age * 4 + e.seed) * 14) * dt;
        e.y += e.vy * dt;
        if (e.age >= e.life) embers.splice(i, 1);
      }
      if (embers.length > 160) embers.splice(0, embers.length - 160);
      if (smoke.length > 70) smoke.splice(0, smoke.length - 70);
    }
  }

  /* -------------------------------------------------------------- actions */

  function fireCenter() {
    if (L.forge) return { x: L.forge.x, y: L.forge.y - L.forge.h * 0.55 };
    return { x: W * 0.5, y: H * 0.5 };
  }

  function doStoke(x, y) {
    if (state.won) return 0;
    var d = E.derive(state);
    var heatBefore = state.heat;
    var wonBefore = state.won;
    var v = E.stoke(state);
    if (!v) return 0;
    var c = fireCenter();
    spawnBurst(c.x, c.y, 9, 0.9 + (state.heat / 100) * 0.5);
    spawnBurst(x, y, 5, 0.7);
    spawnPopup(x, y - 8, '+' + E.fmt(v), 'stoke');
    audio.stoke(state.heat / 100);
    pulse(els.coins, 'bump');
    pulse(els.stokeBtn, 'pressed', 90);
    if (heatBefore < 1 && state.heat > 0) { /* first stoke of a run */ }
    if (state.won && !wonBefore) onWin();
    save();
    updateHud(true);
    return v;
  }

  function buyUpgrade(id) {
    if (state.won) return false;
    var r = E.buy(state, id);
    if (!r) { audio.soft(); return false; }
    audio.buy();
    var card = cards[id];
    if (card) {
      pulse(card.el, 'flash', 330);
      var b = card.el.getBoundingClientRect(), wrap = els.canvas.getBoundingClientRect();
      spawnPopup(clamp(b.left - wrap.left + 40, 40, W - 40), clamp(b.top - wrap.top, 30, H - 30), 'Lv ' + r.level, 'upgrade');
    }
    spawnCelebrationSmall();
    save();
    updateHud(true);
    return true;
  }

  function spawnCelebrationSmall() {
    var c = fireCenter();
    for (var i = 0; i < 14; i++) {
      var a = rand(-Math.PI, 0);
      var sp = rand(50, 130);
      sparks.push({
        x: c.x + rand(-20, 20), y: c.y + rand(-10, 10),
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
        age: 0, life: rand(0.5, 1.0), size: rand(1.5, 3),
        color: i % 3 === 0 ? '#7fc4c7' : '#ffb08a'
      });
    }
  }

  function pulse(el, cls, ms) {
    if (!el) return;
    el.classList.remove(cls);
    /* restart the animation */
    void el.offsetWidth;
    el.classList.add(cls);
    if (ms) window.setTimeout(function () { el.classList.remove(cls); }, ms);
  }

  function toggleSound() {
    state.muted = !state.muted;
    els.btnSound.textContent = 'Sound: ' + (state.muted ? 'Off' : 'On');
    els.btnSound.setAttribute('aria-pressed', state.muted ? 'true' : 'false');
    if (!state.muted) audio.unlock();
    save();
  }

  /* --------------------------------------------------------------- shop UI */

  var ICONS = {
    bellows: '<svg viewBox="0 0 32 32" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 11h9l6-4v18l-6-4H4z"/><path d="M24 11l4-2M24 16h5M24 21l4 2"/></svg>',
    wheel: '<svg viewBox="0 0 32 32" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="16" cy="16" r="11"/><circle cx="16" cy="16" r="3"/><path d="M16 5v8M16 19v8M5 16h8M19 16h8M8.2 8.2l5.6 5.6M18.2 18.2l5.6 5.6M23.8 8.2l-5.6 5.6M13.8 18.2l-5.6 5.6"/></svg>',
    hands: '<svg viewBox="0 0 32 32" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 27v-8.5a2 2 0 014 0V17V6.5a2 2 0 014 0V15v-2a2 2 0 014 0v3.5a2 2 0 013 1.7V22c0 3-2 5-5 5z"/></svg>',
    kiln: '<svg viewBox="0 0 32 32" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 27V19a12 12 0 0124 0v8z"/><path d="M12 27v-5a4 4 0 018 0v5"/><path d="M16 4V1M9 8L7 6M23 8l2-2"/></svg>',
    weir: '<svg viewBox="0 0 32 32" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M3 12c3-3 6 3 9 0s6 3 9 0 5 3 8 0"/><path d="M3 20c3-3 6 3 9 0s6 3 9 0 5 3 8 0"/><path d="M8 6v20M24 6v20"/></svg>'
  };

  function buildShop() {
    els.upgrades.innerHTML = '';
    E.UPGRADES.forEach(function (def, idx) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'upgrade';
      btn.dataset.id = def.id;
      btn.innerHTML =
        '<span class="up-key">' + (idx + 1) + '</span>' +
        '<span class="up-ico" aria-hidden="true">' + ICONS[def.id] + '</span>' +
        '<span class="up-main">' +
          '<span class="up-top"><span class="up-name">' + def.name + '</span><span class="up-lvl">Lv 0</span></span>' +
          '<span class="up-blurb">' + def.blurb + '</span>' +
          '<span class="up-effect"></span>' +
        '</span>' +
        '<span class="up-buy"><span class="up-cost">0</span><span class="up-buy-label">Buy</span></span>';
      btn.addEventListener('click', function () { audio.unlock(); buyUpgrade(def.id); });
      els.upgrades.appendChild(btn);
      cards[def.id] = {
        el: btn,
        lvl: btn.querySelector('.up-lvl'),
        effect: btn.querySelector('.up-effect'),
        cost: btn.querySelector('.up-cost'),
        buyLabel: btn.querySelector('.up-buy-label'),
        sig: '',
        canBuy: null
      };
    });
  }

  function updateCards(d) {
    for (var i = 0; i < E.UPGRADES.length; i++) {
      var def = E.UPGRADES[i];
      var c = cards[def.id];
      if (!c) continue;
      var lvl = d.levels[def.id];
      var maxed = lvl >= def.max;
      var price = E.cost(def.id, lvl);
      var canBuy = !maxed && !state.won && state.coins + 1e-9 >= price;
      var sig = lvl + '|' + (maxed ? 'max' : price) + '|' + (canBuy ? 1 : 0) + '|' + (state.won ? 1 : 0);
      if (sig === c.sig) { updateCardAfford(c, canBuy); continue; }
      var wasCanBuy = c.canBuy;
      c.canBuy = canBuy;
      c.sig = sig;
      c.lvl.textContent = 'Lv ' + lvl;
      if (maxed) {
        c.effect.innerHTML = 'Maxed: <b>' + def.effect(lvl) + '</b>';
        c.cost.textContent = 'MAX';
        c.buyLabel.textContent = 'Done';
      } else {
        var nowTxt = lvl > 0 ? 'Now <b>' + def.effect(lvl) + '</b> &rarr; ' : 'Next: ';
        c.effect.innerHTML = nowTxt + (lvl > 0 ? '<b>' + def.effect(lvl + 1) + '</b>' : '<b>' + def.effect(1) + '</b>');
        c.cost.textContent = fmtInt(price);
        c.buyLabel.textContent = 'Buy';
      }
      c.el.classList.toggle('maxed', maxed);
      c.el.disabled = !canBuy;
      c.el.setAttribute('aria-disabled', canBuy ? 'false' : 'true');
      c.el.classList.toggle('can-buy', canBuy);
      if (canBuy && wasCanBuy === false) pulse(c.el, 'ready', 460);
    }
  }

  function updateCardAfford(c, canBuy) {
    if (c.affordState === canBuy) return;
    c.affordState = canBuy;
    c.el.disabled = !canBuy;
    c.el.setAttribute('aria-disabled', canBuy ? 'false' : 'true');
    c.el.classList.toggle('can-buy', canBuy);
    if (canBuy && c.canBuy === null && c.sig) pulse(c.el, 'ready', 460);
  }

  function updateHud(force) {
    var d = E.derive(state);
    setText(els.coins, fmtInt(Math.floor(state.coins)));
    setText(els.rate, '+' + fmtRate(d.rateNow) + '/s');
    setText(els.best, fmtInt(Math.floor(state.bestTotal)));
    var pct = clamp(state.totalEarned / E.GOAL, 0, 1);
    var w = (pct * 100).toFixed(1) + '%';
    if (hudCache.goalW !== w) { hudCache.goalW = w; els.goalFill.style.width = w; els.goalBar.setAttribute('aria-valuenow', String(Math.floor(state.totalEarned))); }
    setText(els.goalText, fmtInt(Math.floor(state.totalEarned)) + ' / ' + fmtInt(E.GOAL));
    var hw = clamp(state.heat, 0, 100).toFixed(0) + '%';
    if (hudCache.heatW !== hw) { hudCache.heatW = hw; els.heatFill.style.width = hw; }
    setText(els.heatText, Math.round(state.heat) + '%');
    setText(els.stokeValue, '+' + E.fmt(d.stokeValue) + ' per stoke');
    setText(els.shopIncome, fmtInt(d.rateNow) + '/s now');
    updateCards(d);
    if (force) { /* immediate refresh */ }
  }

  /* --------------------------------------------------------------- overlays */

  function showOverlay(which) {
    overlayOpen = which;
    els.help.classList.toggle('hidden', which !== 'help');
    els.win.classList.toggle('hidden', which !== 'win');
  }

  function showHelp() {
    audio.unlock();
    showOverlay('help');
    els.btnCloseHelp.focus();
  }
  function closeHelp() {
    showOverlay(null);
    els.btnHelp.focus();
    save();
  }

  function fillWinStats() {
    els.winLine.textContent = 'You earned ' + fmtInt(E.GOAL) + ' coins in ' + fmtTime(state.runTime) + '. The mill is the heart of the town.';
    els.winTime.textContent = fmtTime(state.runTime);
    els.winStokes.textContent = fmtInt(state.stokes);
    els.winAuto.textContent = fmtInt(state.autoStokes);
    els.winBest.textContent = fmtInt(Math.floor(state.bestTotal));
  }

  function onWin() {
    fillWinStats();
    audio.win();
    spawnCelebration();
    save();
    showOverlay('win');
  }

  function newRun() {
    state = E.resetRun(state);
    popups = []; sparks = []; smoke = []; embers = []; rings = [];
    wheelAngle = 0; smokeTimer = 0; emberTimer = 0;
    hudCache = {};
    Object.keys(cards).forEach(function (k) { cards[k].sig = ''; cards[k].affordState = undefined; cards[k].canBuy = null; });
    closeWinToGame();
    save();
    updateHud(true);
    spawnCelebration();
    audio.buy();
    pulse(els.stokeBtn, 'pressed', 90);
  }

  function closeWinToGame() {
    showOverlay(null);
    if (els.stokeBtn) els.stokeBtn.focus();
  }

  /* ------------------------------------------------------------- main loop */

  function step(dt) {
    var wonBefore = state.won;
    var ev = E.tick(state, dt);
    var d = E.derive(state);
    /* wheel speed follows the water and the fire */
    var speed = 0.55 + 0.55 * d.wheels * d.weirMult * (0.35 + 0.65 * d.heatFactor);
    wheelAngle += dt * speed * (state.won ? 0.55 : 1);
    spawnSceneParticles(dt);
    ageParticles(dt);
    if (ev.autoCount > 0) {
      var c = fireCenter();
      spawnPopup(c.x + rand(-26, 26), c.y - rand(20, 46), '+' + E.fmt(ev.autoCoins), 'auto');
      audio.auto(ev.autoCoins);
      for (var i = 0; i < Math.min(3, ev.autoCount); i++) {
        sparks.push({
          x: c.x + rand(-L.forge.w * 0.3, L.forge.w * 0.3), y: c.y + rand(-6, 10),
          vx: rand(-24, 24), vy: rand(-70, -30), age: 0, life: rand(0.4, 0.8),
          size: rand(1.2, 2.2), color: '#ffb08a'
        });
      }
    }
    if (state.won && !wonBefore) onWin();
    saveTimer += dt;
    if (saveTimer >= 1) { saveTimer = 0; save(); }
  }

  function draw(time) {
    if (!ctx || !L.riverY) return;
    var d = E.derive(state);
    var heatFrac = clamp(state.heat / E.HEAT_MAX, 0, 1);
    var t = time;

    /* ---- sky ---- */
    var sky = ctx.createLinearGradient(0, 0, 0, L.riverY);
    sky.addColorStop(0, '#1a0f1b');
    sky.addColorStop(0.45, '#371a28');
    sky.addColorStop(0.8, '#6b2a2c');
    sky.addColorStop(1, '#a4432f');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, L.riverY + 2);

    /* stars */
    ctx.save();
    for (var i = 0; i < 46; i++) {
      var sx = ((i * 197.3) % 1) * W;
      var sy = ((i * 91.7 + 13) % 1) * L.riverY * 0.62;
      var tw = 0.35 + 0.35 * Math.sin(t * (0.6 + (i % 5) * 0.17) + i * 1.7);
      ctx.globalAlpha = tw * (0.95 - sy / (L.riverY * 0.9));
      ctx.fillStyle = i % 4 === 0 ? '#ffd9c4' : '#f6e7d9';
      ctx.beginPath();
      ctx.arc(sx, sy, i % 7 === 0 ? 1.5 : 1, 0, 6.283);
      ctx.fill();
    }
    ctx.restore();

    /* crescent moon */
    ctx.save();
    var mx = W * 0.83, my = H * 0.15, mr = Math.max(11, H * 0.045);
    var halo = ctx.createRadialGradient(mx, my, mr * 0.4, mx, my, mr * 4.2);
    halo.addColorStop(0, 'rgba(255, 196, 160, 0.22)');
    halo.addColorStop(1, 'rgba(255, 196, 160, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath(); ctx.arc(mx, my, mr * 4.2, 0, 6.283); ctx.fill();
    ctx.fillStyle = '#f6d9c4';
    ctx.beginPath(); ctx.arc(mx, my, mr, 0, 6.283); ctx.fill();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath(); ctx.arc(mx - mr * 0.42, my - mr * 0.22, mr * 0.88, 0, 6.283); ctx.fill();
    ctx.restore();

    /* ---- far hills ---- */
    function hill(baseY, amp, phase, color) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, baseY);
      for (var x = 0; x <= W; x += 12) {
        var y = baseY - amp * (0.55 + 0.45 * Math.sin(x * 0.008 + phase)) - amp * 0.3 * Math.sin(x * 0.021 + phase * 2.1);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(W, L.riverY + 2);
      ctx.lineTo(0, L.riverY + 2);
      ctx.closePath();
      ctx.fill();
    }
    hill(L.riverY - H * 0.10, H * 0.075, 0.6, '#3a1c2b');
    hill(L.riverY - H * 0.045, H * 0.05, 2.4, '#2b1523');

    /* ---- far town skyline ---- */
    ctx.fillStyle = '#241120';
    var townBase = L.riverY + 1;
    var bx = W * 0.60;
    var roofs = [[0.045, 0.040, 0], [0.050, 0.062, 1], [0.036, 0.048, 0], [0.055, 0.036, 1], [0.042, 0.070, 0], [0.050, 0.052, 1], [0.048, 0.042, 0], [0.060, 0.064, 1], [0.044, 0.046, 0]];
    var windows = [];
    for (var b = 0; b < roofs.length; b++) {
      var bw = roofs[b][0] * W, bh = roofs[b][1] * H;
      ctx.fillRect(bx, townBase - bh, bw, bh);
      ctx.beginPath();
      ctx.moveTo(bx - 2, townBase - bh);
      ctx.lineTo(bx + bw / 2, townBase - bh - 0.022 * H);
      ctx.lineTo(bx + bw + 2, townBase - bh);
      ctx.closePath();
      ctx.fill();
      if (roofs[b][2]) {
        windows.push([bx + bw * 0.3, townBase - bh * 0.52]);
        windows.push([bx + bw * 0.62, townBase - bh * 0.52]);
      } else {
        windows.push([bx + bw * 0.46, townBase - bh * 0.5]);
      }
      bx += bw + 2;
      if (bx > W) break;
    }
    ctx.save();
    for (var wi = 0; wi < windows.length; wi++) {
      var flick = 0.55 + 0.35 * Math.sin(t * 1.3 + wi * 2.3);
      ctx.globalAlpha = flick;
      ctx.fillStyle = '#ffb078';
      ctx.fillRect(windows[wi][0], windows[wi][1], Math.max(2, W * 0.004), Math.max(3, H * 0.012));
    }
    ctx.restore();

    /* ---- river ---- */
    var river = ctx.createLinearGradient(0, L.riverY, 0, H);
    river.addColorStop(0, '#25414d');
    river.addColorStop(0.4, '#1b303d');
    river.addColorStop(1, '#101a26');
    ctx.fillStyle = river;
    ctx.fillRect(0, L.riverY, W, H - L.riverY);

    /* warm reflections of the forge and the sky on the water */
    ctx.save();
    var glow = ctx.createRadialGradient(L.forge.x, L.riverY, 4, L.forge.x, L.riverY, W * 0.42);
    var glowA = 0.20 + 0.42 * heatFrac;
    glow.addColorStop(0, 'rgba(255, 132, 82, ' + glowA + ')');
    glow.addColorStop(0.4, 'rgba(226, 88, 47, ' + (glowA * 0.4) + ')');
    glow.addColorStop(1, 'rgba(226, 88, 47, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, L.riverY, W, H - L.riverY);
    ctx.restore();

    /* ripples */
    ctx.save();
    ctx.lineCap = 'round';
    for (var r = 0; r < 14; r++) {
      var fy = L.riverY + 8 + (r / 14) * (H - L.riverY - 8);
      var depth = (r + 1) / 14;
      var amp = 1.2 + depth * 2.6;
      var alpha = 0.06 + depth * 0.10;
      ctx.strokeStyle = 'rgba(124, 196, 199, ' + alpha.toFixed(3) + ')';
      ctx.lineWidth = 1 + depth * 1.3;
      for (var seg = 0; seg < 3; seg++) {
        var x0 = ((r * 137 + seg * 311 + t * (14 + depth * 22) * (seg % 2 ? -1 : 1)) % (W + 160)) - 80;
        if (x0 < 0) x0 += W + 160;
        var len = 28 + depth * 70 + ((r * 53 + seg * 29) % 40);
        ctx.beginPath();
        for (var k = 0; k <= 10; k++) {
          var px = x0 + (k / 10) * len;
          var py = fy + Math.sin(t * 1.6 + k * 0.8 + r * 1.1 + seg) * amp;
          if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    }
    ctx.restore();

    /* ---- weir (Wider Weir upgrade) ---- */
    if (d.levels.weir > 0 && L.weir.x < W) {
      var wl = d.levels.weir;
      var wv = L.weir;
      /* raised water behind the weir */
      ctx.fillStyle = 'rgba(60, 122, 132, 0.55)';
      ctx.fillRect(wv.x, L.riverY - 3 - wl * 0.9, W - wv.x, 5 + wl * 0.9);
      /* wooden posts and beam */
      ctx.fillStyle = '#3c2228';
      var posts = 5;
      for (var p = 0; p < posts; p++) {
        var pxp = wv.x + (p / (posts - 1)) * (wv.w - 6);
        ctx.fillRect(pxp, L.riverY - wv.h - 3, 5, wv.h + 8);
      }
      ctx.fillStyle = '#5d332b';
      ctx.fillRect(wv.x - 4, L.riverY - wv.h - 5, wv.w + 6, 4);
      /* falling water lines */
      ctx.save();
      ctx.strokeStyle = 'rgba(150, 220, 222, ' + (0.22 + 0.05 * wl).toFixed(2) + ')';
      ctx.lineWidth = 1.6;
      ctx.lineCap = 'round';
      for (var q = 0; q < 9; q++) {
        var lx = wv.x + 8 + (q / 8) * (wv.w - 18);
        var phase = (t * (1.4 + (q % 4) * 0.22) + q * 0.37) % 1;
        var ly = L.riverY - wv.h - 2 + phase * (wv.h + 16);
        ctx.globalAlpha = (1 - phase) * 0.75;
        ctx.beginPath();
        ctx.moveTo(lx, ly);
        ctx.lineTo(lx, ly + 8);
        ctx.stroke();
      }
      ctx.restore();
    }

    /* ---- quay / bank strip under the mill ---- */
    var mill = L.mill;
    ctx.fillStyle = '#160c11';
    ctx.fillRect(0, L.riverY - 2, Math.max(0, mill.right + L.R * 1.0), 6);

    /* ---- brick kiln (Brick Kiln upgrade) ---- */
    if (d.levels.kiln > 0) {
      var kl = d.levels.kiln;
      var kw = L.R * 0.86 + kl * 0.9;
      var kh = L.R * 0.92 + kl * 1.2;
      var kx = mill.x - kw * 0.72;
      var ky = mill.bottom;
      if (kx < 4) kx = 4;
      ctx.save();
      /* dome */
      var kg = ctx.createLinearGradient(kx - kw * 0.5, ky - kh, kx + kw * 0.5, ky);
      kg.addColorStop(0, '#6a3a32');
      kg.addColorStop(1, '#3a1d23');
      ctx.fillStyle = kg;
      ctx.beginPath();
      ctx.moveTo(kx - kw * 0.5, ky);
      ctx.quadraticCurveTo(kx - kw * 0.52, ky - kh, kx, ky - kh);
      ctx.quadraticCurveTo(kx + kw * 0.52, ky - kh, kx + kw * 0.5, ky);
      ctx.closePath();
      ctx.fill();
      /* brick bands */
      ctx.strokeStyle = 'rgba(20, 10, 14, 0.45)';
      ctx.lineWidth = 1;
      for (var kb = 1; kb <= 3; kb++) {
        var by = ky - (kb / 4) * kh;
        ctx.beginPath();
        ctx.moveTo(kx - kw * 0.44, by);
        ctx.quadraticCurveTo(kx, by - 3, kx + kw * 0.44, by);
        ctx.stroke();
      }
      /* kiln mouth */
      var mw = kw * 0.42, mh = kh * 0.42;
      ctx.fillStyle = '#170b0f';
      ctx.beginPath();
      ctx.moveTo(kx - mw / 2, ky);
      ctx.lineTo(kx - mw / 2, ky - mh * 0.55);
      ctx.quadraticCurveTo(kx, ky - mh * 1.15, kx + mw / 2, ky - mh * 0.55);
      ctx.lineTo(kx + mw / 2, ky);
      ctx.closePath();
      ctx.fill();
      var km = ctx.createRadialGradient(kx, ky - mh * 0.35, 1, kx, ky - mh * 0.35, mw * 0.8);
      km.addColorStop(0, 'rgba(255, 214, 184, ' + (0.65 + 0.3 * heatFrac).toFixed(2) + ')');
      km.addColorStop(0.5, 'rgba(255, 122, 69, ' + (0.5 + 0.3 * heatFrac).toFixed(2) + ')');
      km.addColorStop(1, 'rgba(255, 122, 69, 0)');
      ctx.fillStyle = km;
      ctx.beginPath();
      ctx.ellipse(kx, ky - mh * 0.3, mw * 0.42, mh * 0.42, 0, 0, 6.283);
      ctx.fill();
      ctx.restore();
    }

    /* ---- mill building ---- */
    drawMill(mill, L.chim, heatFrac, t, d);

    /* ---- water wheels ---- */
    drawWheel(L.w1, wheelAngle, d, heatFrac, t);
    if (d.wheels >= 2) drawWheel(L.w2, wheelAngle * 0.92 + 0.5, d, heatFrac * 0.8, t);
    if (d.wheels >= 3) drawWheel(L.w3, wheelAngle * 0.85 + 1.3, d, heatFrac * 0.7, t);

    /* ---- apprentices (Extra Hands upgrade) ---- */
    if (d.levels.hands > 0) drawHands(d.levels.hands, t, mill, heatFrac);

    /* ---- smoke ---- */
    ctx.save();
    for (var s = 0; s < smoke.length; s++) {
      var sm = smoke[s];
      var k = sm.age / sm.life;
      ctx.globalAlpha = (1 - k) * 0.26;
      ctx.fillStyle = k < 0.35 ? '#d9b8a8' : '#b48f86';
      ctx.beginPath();
      ctx.arc(sm.x, sm.y, sm.r, 0, 6.283);
      ctx.fill();
    }
    ctx.restore();

    /* ---- embers ---- */
    ctx.save();
    for (var e = 0; e < embers.length; e++) {
      var em = embers[e];
      var ek = em.age / em.life;
      ctx.globalAlpha = (1 - ek) * (0.55 + 0.45 * Math.sin(em.age * 18 + em.seed));
      ctx.fillStyle = ek < 0.4 ? '#ffe0c4' : '#ff8a52';
      ctx.beginPath();
      ctx.arc(em.x, em.y, em.size * (1 - ek * 0.5), 0, 6.283);
      ctx.fill();
    }
    ctx.restore();

    /* ---- click rings ---- */
    ctx.save();
    for (var rg = 0; rg < rings.length; rg++) {
      var rr = rings[rg];
      var rk = rr.age / rr.life;
      ctx.globalAlpha = (1 - rk) * 0.6;
      ctx.strokeStyle = '#ffb08a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(rr.x, rr.y, rr.r0 + (rr.r1 - rr.r0) * Math.sqrt(rk), 0, 6.283);
      ctx.stroke();
    }
    ctx.restore();

    /* ---- sparks ---- */
    ctx.save();
    for (var sp = 0; sp < sparks.length; sp++) {
      var sk = sparks[sp];
      if (sk.age < 0) continue;
      var kk = sk.age / sk.life;
      ctx.globalAlpha = 1 - kk * kk;
      ctx.fillStyle = sk.color;
      ctx.beginPath();
      ctx.arc(sk.x, sk.y, sk.size * (1 - kk * 0.6), 0, 6.283);
      ctx.fill();
    }
    ctx.restore();

    /* ---- floating numbers ---- */
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (var p = 0; p < popups.length; p++) {
      var pp = popups[p];
      var pk = pp.age / pp.life;
      var scale = pk < 0.16 ? 0.7 + (pk / 0.16) * 0.45 : 1.15 - Math.min(0.15, (pk - 0.16) * 0.4);
      ctx.globalAlpha = pk > 0.65 ? Math.max(0, 1 - (pk - 0.65) / 0.35) : 1;
      ctx.font = '700 ' + Math.round(pp.size * scale) + 'px Georgia, "Times New Roman", serif';
      ctx.lineWidth = Math.max(3, pp.size * 0.2);
      ctx.strokeStyle = 'rgba(22, 12, 17, 0.92)';
      ctx.strokeText(pp.text, pp.x, pp.y);
      ctx.fillStyle = pp.kind === 'auto' ? '#ffb08a' : (pp.kind === 'upgrade' ? '#7fc4c7' : '#ffe6d2');
      ctx.fillText(pp.text, pp.x, pp.y);
    }
    ctx.restore();

    /* ---- soft vignette ---- */
    var vg = ctx.createRadialGradient(W / 2, H * 0.48, Math.min(W, H) * 0.42, W / 2, H * 0.48, Math.max(W, H) * 0.78);
    vg.addColorStop(0, 'rgba(10, 5, 8, 0)');
    vg.addColorStop(1, 'rgba(10, 5, 8, 0.5)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, W, H);
  }

  function drawMill(m, chim, heatFrac, t, d) {
    var x = m.x, w = m.w, top = m.top, bottom = m.bottom, h = m.h;

    /* stone wall */
    var wall = ctx.createLinearGradient(x, top, x + w, bottom);
    wall.addColorStop(0, '#4a2a2c');
    wall.addColorStop(0.55, '#35201f');
    wall.addColorStop(1, '#241318');
    ctx.fillStyle = wall;
    ctx.fillRect(x, top + h * 0.30, w, h * 0.70);

    /* stone courses */
    ctx.save();
    ctx.strokeStyle = 'rgba(18, 9, 13, 0.45)';
    ctx.lineWidth = 1;
    var rows = 6;
    for (var r = 1; r < rows; r++) {
      var ry = top + h * 0.30 + (r / rows) * h * 0.70;
      ctx.beginPath(); ctx.moveTo(x, ry); ctx.lineTo(x + w, ry); ctx.stroke();
      var cols = 4;
      for (var c = 0; c < cols; c++) {
        var off = (r % 2) * (w / cols / 2);
        var cx = x + off + (c / cols) * w;
        if (cx > x && cx < x + w) {
          ctx.beginPath(); ctx.moveTo(cx, ry - h * 0.70 / rows); ctx.lineTo(cx, ry); ctx.stroke();
        }
      }
    }
    ctx.restore();

    /* upper timber storey gable */
    ctx.fillStyle = '#3f2326';
    ctx.beginPath();
    ctx.moveTo(x - w * 0.03, top + h * 0.33);
    ctx.lineTo(x + w * 0.5, top + h * 0.02);
    ctx.lineTo(x + w * 1.03, top + h * 0.33);
    ctx.closePath();
    ctx.fill();
    /* timber beams */
    ctx.strokeStyle = '#6f3d2d';
    ctx.lineWidth = Math.max(2, w * 0.028);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x + w * 0.5, top + h * 0.04); ctx.lineTo(x + w * 0.5, top + h * 0.33);
    ctx.moveTo(x + w * 0.18, top + h * 0.30); ctx.lineTo(x + w * 0.5, top + h * 0.10); ctx.lineTo(x + w * 0.82, top + h * 0.30);
    ctx.moveTo(x - w * 0.02, top + h * 0.335); ctx.lineTo(x + w * 1.02, top + h * 0.335);
    ctx.moveTo(x + w * 0.06, top + h * 0.335); ctx.lineTo(x + w * 0.06, bottom);
    ctx.moveTo(x + w * 0.94, top + h * 0.335); ctx.lineTo(x + w * 0.94, bottom);
    ctx.stroke();

    /* roof */
    ctx.fillStyle = '#24131f';
    ctx.beginPath();
    ctx.moveTo(x - w * 0.09, top + h * 0.34);
    ctx.lineTo(x + w * 0.5, top - h * 0.02);
    ctx.lineTo(x + w * 1.09, top + h * 0.34);
    ctx.lineTo(x + w * 1.03, top + h * 0.39);
    ctx.lineTo(x + w * 0.5, top + h * 0.06);
    ctx.lineTo(x - w * 0.03, top + h * 0.39);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#8a4a36';
    ctx.lineWidth = Math.max(1.4, w * 0.016);
    ctx.beginPath();
    ctx.moveTo(x - w * 0.06, top + h * 0.34);
    ctx.lineTo(x + w * 0.5, top - h * 0.015);
    ctx.lineTo(x + w * 1.06, top + h * 0.34);
    ctx.stroke();

    /* little loft window with warm glow */
    var lx = x + w * 0.5, ly = top + h * 0.21, lr = w * 0.075;
    ctx.fillStyle = '#1b0e13';
    ctx.beginPath();
    ctx.moveTo(lx - lr, ly + lr);
    ctx.lineTo(lx - lr, ly);
    ctx.quadraticCurveTo(lx, ly - lr * 1.35, lx + lr, ly);
    ctx.lineTo(lx + lr, ly + lr);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 150, 96, ' + (0.55 + 0.35 * heatFrac).toFixed(2) + ')';
    ctx.beginPath();
    ctx.moveTo(lx - lr * 0.62, ly + lr * 0.82);
    ctx.lineTo(lx - lr * 0.62, ly + lr * 0.05);
    ctx.quadraticCurveTo(lx, ly - lr * 0.8, lx + lr * 0.62, ly + lr * 0.05);
    ctx.lineTo(lx + lr * 0.62, ly + lr * 0.82);
    ctx.closePath();
    ctx.fill();

    /* chimney */
    var cw = w * 0.13;
    ctx.fillStyle = '#3d2226';
    ctx.fillRect(chim.x - cw / 2, chim.top, cw, top + h * 0.12 - chim.top);
    ctx.fillStyle = '#2a161c';
    ctx.fillRect(chim.x - cw * 0.66, chim.top - cw * 0.22, cw * 1.32, cw * 0.32);

    /* forge arch on the ground floor */
    var f = L.forge;
    ctx.fillStyle = '#150a0e';
    ctx.beginPath();
    ctx.moveTo(f.x - f.w / 2, f.y);
    ctx.lineTo(f.x - f.w / 2, f.y - f.h * 0.52);
    ctx.quadraticCurveTo(f.x, f.y - f.h * 1.22, f.x + f.w / 2, f.y - f.h * 0.52);
    ctx.lineTo(f.x + f.w / 2, f.y);
    ctx.closePath();
    ctx.fill();

    /* stone arch rim */
    ctx.strokeStyle = '#6a3c30';
    ctx.lineWidth = Math.max(2, w * 0.03);
    ctx.beginPath();
    ctx.moveTo(f.x - f.w / 2, f.y);
    ctx.lineTo(f.x - f.w / 2, f.y - f.h * 0.52);
    ctx.quadraticCurveTo(f.x, f.y - f.h * 1.22, f.x + f.w / 2, f.y - f.h * 0.52);
    ctx.lineTo(f.x + f.w / 2, f.y);
    ctx.stroke();

    /* fire inside the forge */
    var flick = 0.92 + 0.08 * Math.sin(t * 13.7) + 0.05 * Math.sin(t * 7.3 + 1.2);
    var inner = clamp(0.16 + 0.84 * heatFrac, 0, 1) * flick;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(f.x - f.w / 2 + 3, f.y - 1);
    ctx.lineTo(f.x - f.w / 2 + 3, f.y - f.h * 0.52);
    ctx.quadraticCurveTo(f.x, f.y - f.h * 1.18, f.x + f.w / 2 - 3, f.y - f.h * 0.52);
    ctx.lineTo(f.x + f.w / 2 - 3, f.y - 1);
    ctx.closePath();
    ctx.clip();
    /* coal bed */
    ctx.fillStyle = 'rgba(190, 66, 40, ' + (0.35 + 0.45 * heatFrac).toFixed(2) + ')';
    ctx.beginPath();
    ctx.ellipse(f.x, f.y, f.w * 0.42, f.h * 0.22, 0, 0, 6.283);
    ctx.fill();
    /* flame glow */
    var fg = ctx.createRadialGradient(f.x, f.y - f.h * 0.28, 2, f.x, f.y - f.h * 0.28, f.w * (0.42 + 0.3 * inner));
    fg.addColorStop(0, 'rgba(255, 228, 206, ' + (0.55 + 0.4 * inner).toFixed(2) + ')');
    fg.addColorStop(0.35, 'rgba(255, 150, 92, ' + (0.45 + 0.4 * inner).toFixed(2) + ')');
    fg.addColorStop(0.7, 'rgba(226, 88, 47, ' + (0.3 + 0.4 * inner).toFixed(2) + ')');
    fg.addColorStop(1, 'rgba(160, 50, 34, 0)');
    ctx.fillStyle = fg;
    ctx.fillRect(f.x - f.w, f.y - f.h * 1.4, f.w * 2, f.h * 1.6);
    /* small flame tongues */
    if (heatFrac > 0.08) {
      ctx.fillStyle = 'rgba(255, 214, 184, ' + (0.35 + 0.5 * heatFrac).toFixed(2) + ')';
      for (var fl = 0; fl < 3; fl++) {
        var fx = f.x + (fl - 1) * f.w * 0.2;
        var fh = f.h * (0.28 + 0.34 * heatFrac) * (0.85 + 0.15 * Math.sin(t * 11 + fl * 2.4));
        ctx.beginPath();
        ctx.moveTo(fx - f.w * 0.09, f.y - f.h * 0.06);
        ctx.quadraticCurveTo(fx - f.w * 0.06, f.y - fh * 0.6, fx + Math.sin(t * 9 + fl) * f.w * 0.04, f.y - fh);
        ctx.quadraticCurveTo(fx + f.w * 0.08, f.y - fh * 0.5, fx + f.w * 0.09, f.y - f.h * 0.06);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();

    /* forge light spilling onto the wall */
    var spill = ctx.createRadialGradient(f.x, f.y - f.h * 0.3, f.w * 0.2, f.x, f.y - f.h * 0.3, w * (0.6 + 0.35 * heatFrac));
    spill.addColorStop(0, 'rgba(255, 122, 69, ' + (0.16 + 0.24 * heatFrac).toFixed(2) + ')');
    spill.addColorStop(1, 'rgba(255, 122, 69, 0)');
    ctx.fillStyle = spill;
    ctx.beginPath();
    ctx.arc(f.x, f.y - f.h * 0.3, w * (0.6 + 0.35 * heatFrac), 0, 6.283);
    ctx.fill();
  }

  function drawWheel(w, angle, d, heatFrac, t) {
    var R = w.r, cx = w.x, cy = w.y;
    ctx.save();
    /* glow on the water under the wheel */
    var wg = ctx.createRadialGradient(cx, L.riverY + R * 0.25, 2, cx, L.riverY + R * 0.25, R * 1.5);
    wg.addColorStop(0, 'rgba(150, 210, 214, ' + (0.10 + 0.10 * heatFrac).toFixed(2) + ')');
    wg.addColorStop(1, 'rgba(150, 210, 214, 0)');
    ctx.fillStyle = wg;
    ctx.beginPath();
    ctx.ellipse(cx, L.riverY + R * 0.25, R * 1.5, R * 0.55, 0, 0, 6.283);
    ctx.fill();

    /* paddles (drawn behind the rim for a slight depth) */
    var paddles = 8;
    for (var p = 0; p < paddles; p++) {
      var a = angle + (p / paddles) * Math.PI * 2;
      var px = cx + Math.cos(a) * R * 0.94, py = cy + Math.sin(a) * R * 0.94;
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(a);
      var pg = ctx.createLinearGradient(-R * 0.05, 0, R * 0.26, 0);
      pg.addColorStop(0, '#7a4632');
      pg.addColorStop(1, '#4a2a26');
      ctx.fillStyle = pg;
      ctx.fillRect(-R * 0.05, -R * 0.24, R * 0.24, R * 0.48);
      ctx.restore();
    }

    /* rim ring */
    ctx.strokeStyle = '#5f362b';
    ctx.lineWidth = R * 0.15;
    ctx.beginPath(); ctx.arc(cx, cy, R * 0.82, 0, 6.283); ctx.stroke();
    ctx.strokeStyle = '#9a5a3e';
    ctx.lineWidth = R * 0.045;
    ctx.beginPath(); ctx.arc(cx, cy, R * 0.875, 0, 6.283); ctx.stroke();
    ctx.strokeStyle = 'rgba(30, 16, 20, 0.7)';
    ctx.lineWidth = R * 0.03;
    ctx.beginPath(); ctx.arc(cx, cy, R * 0.74, 0, 6.283); ctx.stroke();

    /* spokes */
    ctx.strokeStyle = '#6f3d2d';
    ctx.lineWidth = Math.max(2, R * 0.075);
    ctx.lineCap = 'round';
    for (var s = 0; s < 8; s++) {
      var sa = angle + (s / 8) * Math.PI * 2 + Math.PI / 8;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(sa) * R * 0.12, cy + Math.sin(sa) * R * 0.12);
      ctx.lineTo(cx + Math.cos(sa) * R * 0.8, cy + Math.sin(sa) * R * 0.8);
      ctx.stroke();
    }

    /* hub */
    ctx.fillStyle = '#3a2026';
    ctx.beginPath(); ctx.arc(cx, cy, R * 0.2, 0, 6.283); ctx.fill();
    ctx.fillStyle = '#b5684a';
    ctx.beginPath(); ctx.arc(cx, cy, R * 0.1, 0, 6.283); ctx.fill();

    /* warm edge light from the forge side */
    ctx.strokeStyle = 'rgba(255, 150, 100, ' + (0.22 + 0.3 * heatFrac).toFixed(2) + ')';
    ctx.lineWidth = R * 0.05;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.82, Math.PI * 0.72, Math.PI * 1.22);
    ctx.stroke();

    /* water splash line at the bottom of the wheel */
    ctx.strokeStyle = 'rgba(160, 224, 224, 0.5)';
    ctx.lineWidth = Math.max(1.5, R * 0.035);
    ctx.beginPath();
    for (var q = 0; q <= 12; q++) {
      var qx = cx - R * 0.7 + (q / 12) * R * 1.4;
      var qy = L.riverY + 2 + Math.sin(t * 5 + q * 0.9 + cx) * 2.2;
      if (q === 0) ctx.moveTo(qx, qy); else ctx.lineTo(qx, qy);
    }
    ctx.stroke();
    ctx.restore();
  }

  function drawHands(count, t, mill, heatFrac) {
    var shown = Math.min(3, Math.ceil(count / 3));
    var baseX = mill.right + L.R * 0.12;
    var baseY = mill.bottom + 1;
    for (var i = 0; i < shown; i++) {
      var bob = Math.sin(t * (2.2 + i * 0.5) + i * 1.9) * 1.6;
      var swing = Math.sin(t * (3.4 + i * 0.4) + i) * 0.5;
      var hx = clamp(baseX + i * L.R * 0.2, 10, W - 10);
      var hy = baseY + bob;
      var s = Math.max(0.62, L.R / 70);
      ctx.save();
      ctx.translate(hx, hy);
      ctx.scale(s, s);
      /* legs */
      ctx.strokeStyle = '#241319';
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-3, -10); ctx.lineTo(-4, 0);
      ctx.moveTo(3, -10); ctx.lineTo(4, 0);
      ctx.stroke();
      /* body */
      ctx.fillStyle = '#7a4435';
      ctx.beginPath();
      ctx.moveTo(-6, -10);
      ctx.lineTo(-5, -23);
      ctx.quadraticCurveTo(0, -27, 5, -23);
      ctx.lineTo(6, -10);
      ctx.closePath();
      ctx.fill();
      /* arm toward the forge, swinging */
      ctx.strokeStyle = '#7a4435';
      ctx.lineWidth = 3.4;
      ctx.beginPath();
      ctx.moveTo(-4, -20);
      ctx.lineTo(-9, -17 + swing * 4);
      ctx.stroke();
      /* head */
      ctx.fillStyle = '#e0b49e';
      ctx.beginPath(); ctx.arc(0, -28, 4.2, 0, 6.283); ctx.fill();
      /* cap */
      ctx.fillStyle = '#3b2029';
      ctx.beginPath();
      ctx.arc(0, -29.5, 4.6, Math.PI, 0);
      ctx.fill();
      ctx.fillRect(-5.2, -30.2, 10.4, 1.8);
      ctx.restore();
    }
  }

  /* --------------------------------------------------------------- input */

  function canvasPoint(ev) {
    var r = els.canvas.getBoundingClientRect();
    var cx = ev.clientX, cy = ev.clientY;
    if (ev.touches && ev.touches.length) { cx = ev.touches[0].clientX; cy = ev.touches[0].clientY; }
    return { x: clamp(cx - r.left, 8, W - 8), y: clamp(cy - r.top, 8, H - 8) };
  }

  function bind() {
    els.canvas.addEventListener('pointerdown', function (ev) {
      if (ev.button !== undefined && ev.button !== 0) return;
      ev.preventDefault();
      audio.unlock();
      var p = canvasPoint(ev);
      doStoke(p.x, p.y);
    });
    /* stop double-tap zoom and long-press menus on the scene */
    els.canvas.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });
    els.canvas.addEventListener('touchstart', function (ev) { if (ev.cancelable) ev.preventDefault(); }, { passive: false });

    els.stokeBtn.addEventListener('click', function () {
      audio.unlock();
      var c = fireCenter();
      doStoke(c.x + rand(-L.forge.w * 0.2, L.forge.w * 0.2), c.y + rand(-10, 10));
    });
    els.btnSound.addEventListener('click', function () { audio.unlock(); toggleSound(); });
    els.btnHelp.addEventListener('click', showHelp);
    els.btnCloseHelp.addEventListener('click', closeHelp);
    els.btnAgain.addEventListener('click', newRun);
    els.btnCloseWin.addEventListener('click', closeWinToGame);
    els.help.addEventListener('click', function (ev) { if (ev.target === els.help) closeHelp(); });
    els.win.addEventListener('click', function (ev) { if (ev.target === els.win) closeWinToGame(); });

    window.addEventListener('keydown', function (ev) {
      var key = ev.key;
      var tag = (ev.target && ev.target.tagName) || '';
      if (overlayOpen === 'help') {
        if (key === 'Escape') { ev.preventDefault(); closeHelp(); }
        return;
      }
      if (overlayOpen === 'win') {
        if (key === 'Escape') { ev.preventDefault(); closeWinToGame(); }
        return;
      }
      if (key === ' ' || ev.code === 'Space') {
        if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'A') return;
        ev.preventDefault();
        audio.unlock();
        if (!ev.repeat) {
          var c = fireCenter();
          doStoke(c.x + rand(-L.forge.w * 0.18, L.forge.w * 0.18), c.y);
        }
        return;
      }
      if (key === 'm' || key === 'M') { toggleSound(); return; }
      if (key === 'h' || key === 'H' || key === '?') { showHelp(); return; }
      if (key >= '1' && key <= '9') {
        var idx = Number(key) - 1;
        if (idx < E.UPGRADES.length) { audio.unlock(); buyUpgrade(E.UPGRADES[idx].id); }
      }
    });

    window.addEventListener('resize', resize);
    window.addEventListener('orientationchange', function () { window.setTimeout(resize, 120); });
    document.addEventListener('visibilitychange', function () { if (document.hidden) save(); });
    window.addEventListener('pagehide', save);
    if (window.ResizeObserver) {
      new ResizeObserver(function () { resize(); }).observe(els.canvas.parentNode);
    }
  }

  /* ------------------------------------------------------------- main loop */

  function frame(now) {
    var t = now / 1000;
    var dt = lastTime ? Math.min(0.1, Math.max(0, t - lastTime)) : 0;
    lastTime = t;
    if (dt > 0) step(dt);
    uiTimer += dt;
    if (uiTimer >= 0.033 || dt === 0) { uiTimer = 0; updateHud(); }
    draw(t);
    window.requestAnimationFrame(frame);
  }

  /* Advance the simulation without waiting for real time. Used by the tests. */
  function advance(seconds) {
    var wonBefore = state.won;
    var ev = E.advance(state, seconds);
    wheelAngle += seconds * 2.4;
    ageParticles(Math.min(seconds, 2));
    if (state.won && !wonBefore) onWin();
    updateHud(true);
    draw(performance.now() / 1000);
    save();
    return ev;
  }

  function init() {
    buildShop();
    bind();
    els.btnSound.textContent = 'Sound: ' + (state.muted ? 'Off' : 'On');
    els.btnSound.setAttribute('aria-pressed', state.muted ? 'true' : 'false');
    resize();
    updateHud(true);
    if (state.won) {
      fillWinStats();
      showOverlay('win');
    } else if (firstVisit) {
      showOverlay('help');
    }
    window.requestAnimationFrame(frame);
  }

  window.CinderMill = {
    engine: E,
    getState: function () { return state; },
    advance: advance,
    stoke: function () { var c = fireCenter(); return doStoke(c.x, c.y); },
    buy: buyUpgrade,
    save: save,
    reload: function () { state = E.deserialize(readSave()); hudCache = {}; updateHud(true); },
    newRun: newRun,
    closeOverlay: function () { showOverlay(null); },
    showHelp: showHelp,
    closeHelp: closeHelp,
    overlay: function () { return overlayOpen; },
    constants: { W: function () { return W; }, H: function () { return H; }, layout: function () { return L; } }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
