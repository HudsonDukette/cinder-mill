/*
 * Cinder Mill - game rules.
 * Pure logic, no DOM: the same file runs in the browser and in Node for balance checks.
 */
(function (root) {
  'use strict';

  var GOAL = 40000;
  var SAVE_KEY = 'cinder-mill.save.v1';
  var HEAT_MAX = 100;
  var HEAT_PER_STOKE = 10;
  var HEAT_DECAY = 4.2;
  var PASSIVE_HEAT_FLOOR = 0.35;

  var UPGRADES = [
    {
      id: 'bellows',
      name: 'Bigger Bellows',
      blurb: 'Push more air through the coals.',
      baseCost: 12,
      growth: 1.62,
      max: 15,
      effect: function (lvl) { return '+' + fmt(1.4 * lvl) + ' coins each stoke'; }
    },
    {
      id: 'wheel',
      name: 'Second Wheel',
      blurb: 'Another wheel in the mill race.',
      baseCost: 26,
      growth: 1.72,
      max: 12,
      effect: function (lvl) { return '+' + lvl + ' wheel' + (lvl === 1 ? '' : 's') + ' (' + fmt(lvl * 1.25) + '/s cold)'; }
    },
    {
      id: 'hands',
      name: 'Extra Hands',
      blurb: 'An apprentice feeds the fire for you.',
      baseCost: 64,
      growth: 1.78,
      max: 10,
      effect: function (lvl) { return fmt(lvl * 0.45) + ' auto stokes/s, keeps heat up'; }
    },
    {
      id: 'kiln',
      name: 'Brick Kiln',
      blurb: 'A steady kiln draws every coin faster.',
      baseCost: 150,
      growth: 1.86,
      max: 8,
      effect: function (lvl) { return 'x' + fmt(1 + 0.5 * lvl) + ' all coin income'; }
    },
    {
      id: 'weir',
      name: 'Wider Weir',
      blurb: 'Raise the weir: more water, faster wheels.',
      baseCost: 340,
      growth: 1.9,
      max: 8,
      effect: function (lvl) { return 'x' + fmt(1 + 0.35 * lvl) + ' wheel output'; }
    }
  ];

  function fmt(n) {
    if (Math.abs(n - Math.round(n)) < 0.005) return String(Math.round(n));
    return (Math.round(n * 100) / 100).toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  }

  function upgradeById(id) {
    for (var i = 0; i < UPGRADES.length; i++) if (UPGRADES[i].id === id) return UPGRADES[i];
    return null;
  }

  function newState() {
    var levels = {};
    for (var i = 0; i < UPGRADES.length; i++) levels[UPGRADES[i].id] = 0;
    return {
      coins: 0,
      totalEarned: 0,
      runTime: 0,
      heat: 0,
      stokes: 0,
      autoStokes: 0,
      autoTimer: 0,
      levels: levels,
      won: false,
      bestTotal: 0,
      bestTime: 0,
      wins: 0,
      runs: 1,
      muted: false
    };
  }

  function level(state, id) {
    return (state.levels && state.levels[id]) || 0;
  }

  function cost(id, lvl) {
    var def = upgradeById(id);
    if (!def) return Infinity;
    if (lvl >= def.max) return Infinity;
    return Math.ceil(def.baseCost * Math.pow(def.growth, lvl));
  }

  /* All the numbers the UI and the renderer need, worked out from the levels and the heat. */
  function derive(state) {
    var lv = {
      bellows: level(state, 'bellows'),
      wheel: level(state, 'wheel'),
      hands: level(state, 'hands'),
      kiln: level(state, 'kiln'),
      weir: level(state, 'weir')
    };
    var kilnMult = 1 + 0.5 * lv.kiln;
    var weirMult = 1 + 0.35 * lv.weir;
    var heatFactor = PASSIVE_HEAT_FLOOR + (1 - PASSIVE_HEAT_FLOOR) * (state.heat / HEAT_MAX);
    var stokeBase = 2 + 1.4 * lv.bellows;
    var stokeValue = stokeBase * kilnMult;
    var wheels = 1 + lv.wheel;
    var wheelEach = 1.25 * weirMult * kilnMult;           /* per second at full heat */
    var passiveFull = wheels * wheelEach;                 /* /s when the fire is roaring */
    var passiveNow = passiveFull * heatFactor;            /* /s at the current heat */
    var autoRate = lv.hands * 0.45;                       /* auto stokes per second */
    var autoValue = 0.5 * stokeValue;                     /* coins per auto stoke */
    var autoPerSec = autoRate * autoValue;
    var rateNow = passiveNow + autoPerSec;
    var rateFull = passiveFull + autoPerSec;
    var heatPerAuto = 5;
    var heatRegen = autoRate * heatPerAuto;
    return {
      levels: lv,
      kilnMult: kilnMult,
      weirMult: weirMult,
      heatFactor: heatFactor,
      stokeValue: stokeValue,
      wheels: wheels,
      wheelEach: wheelEach,
      passiveFull: passiveFull,
      passiveNow: passiveNow,
      autoRate: autoRate,
      autoValue: autoValue,
      autoPerSec: autoPerSec,
      rateNow: rateNow,
      rateFull: rateFull,
      heatRegen: heatRegen
    };
  }

  function addEarned(state, amount) {
    state.coins += amount;
    state.totalEarned += amount;
    if (state.totalEarned > state.bestTotal) state.bestTotal = state.totalEarned;
  }

  function checkWin(state) {
    if (!state.won && state.totalEarned >= GOAL) {
      state.won = true;
      state.wins = (state.wins || 0) + 1;
      if (!state.bestTime || state.runTime < state.bestTime) state.bestTime = state.runTime;
      if (state.totalEarned > state.bestTotal) state.bestTotal = state.totalEarned;
      return true;
    }
    return false;
  }

  /* One manual stoke. Returns the coins earned, or 0 if the run is over. */
  function stoke(state) {
    if (state.won) return 0;
    var d = derive(state);
    state.heat = Math.min(HEAT_MAX, state.heat + HEAT_PER_STOKE);
    state.stokes += 1;
    addEarned(state, d.stokeValue);
    checkWin(state);
    return d.stokeValue;
  }

  var STEP = 0.05;

  /*
   * Advance the game by dt seconds. Subdivides into small steps so the result is the
   * same at any frame rate. Returns a summary of what happened.
   */
  function tick(state, dt, fixedStep) {
    var out = { autoCount: 0, autoCoins: 0, earned: 0, won: false };
    if (state.won || !(dt > 0)) return out;
    var step = fixedStep || STEP;
    var remaining = Math.min(dt, 3600);
    while (remaining > 1e-9 && !state.won) {
      var h = Math.min(step, remaining);
      remaining -= h;
      var d = derive(state);
      /* Passive wheel income uses the heat at the start of the step. */
      var passive = d.passiveNow * h;
      addEarned(state, passive);
      out.earned += passive;
      /* The fire burns down. */
      state.heat = Math.max(0, state.heat - HEAT_DECAY * h);
      /* Apprentices stoke on their own. */
      if (d.autoRate > 0) {
        state.autoTimer += d.autoRate * h;
        while (state.autoTimer >= 1 && !state.won) {
          state.autoTimer -= 1;
          state.autoStokes += 1;
          out.autoCount += 1;
          out.autoCoins += d.autoValue;
          out.earned += d.autoValue;
          state.heat = Math.min(HEAT_MAX, state.heat + 5);
          addEarned(state, d.autoValue);
          if (checkWin(state)) { out.won = true; break; }
        }
      } else {
        state.autoTimer = 0;
      }
      state.runTime += h;
      if (checkWin(state)) out.won = true;
    }
    return out;
  }

  /* Advance by a number of seconds in small fixed steps (used by the save catch-up and tests). */
  function advance(state, seconds) {
    var total = { autoCount: 0, autoCoins: 0, earned: 0, won: false };
    if (!(seconds > 0)) return total;
    var left = seconds;
    while (left > 1e-9) {
      var h = Math.min(STEP, left);
      var r = tick(state, h, STEP);
      total.autoCount += r.autoCount;
      total.autoCoins += r.autoCoins;
      total.earned += r.earned;
      total.won = total.won || r.won;
      left -= h;
      if (state.won) break;
    }
    return total;
  }

  function buy(state, id) {
    var def = upgradeById(id);
    if (!def) return null;
    var lvl = level(state, id);
    if (lvl >= def.max) return null;
    var price = cost(id, lvl);
    if (state.coins + 1e-9 < price) return null;
    state.coins -= price;
    state.levels[id] = lvl + 1;
    return { id: id, level: lvl + 1, price: price, nextCost: cost(id, lvl + 1) };
  }

  /* Start a new run, keep lifetime records and settings. */
  function resetRun(state) {
    var fresh = newState();
    fresh.bestTotal = state.bestTotal || 0;
    fresh.bestTime = state.bestTime || 0;
    fresh.wins = state.wins || 0;
    fresh.runs = (state.runs || 1) + 1;
    fresh.muted = !!state.muted;
    return fresh;
  }

  function serialize(state) {
    return JSON.stringify({
      v: 1,
      coins: state.coins,
      totalEarned: state.totalEarned,
      runTime: state.runTime,
      heat: state.heat,
      stokes: state.stokes,
      autoStokes: state.autoStokes,
      autoTimer: state.autoTimer,
      levels: state.levels,
      won: state.won,
      bestTotal: state.bestTotal,
      bestTime: state.bestTime,
      wins: state.wins,
      runs: state.runs,
      muted: state.muted,
      savedAt: Date.now()
    });
  }

  /* Parse a save. Returns a full state, or a new one if the text is missing or bad. */
  function deserialize(text) {
    var base = newState();
    if (!text) return base;
    var raw;
    try { raw = JSON.parse(text); } catch (e) { return base; }
    if (!raw || typeof raw !== 'object') return base;
    function num(v, fallback, min, max) {
      v = Number(v);
      if (!isFinite(v)) return fallback;
      if (min !== undefined && v < min) v = min;
      if (max !== undefined && v > max) v = max;
      return v;
    }
    base.coins = num(raw.coins, 0, 0);
    base.totalEarned = num(raw.totalEarned, 0, 0);
    base.runTime = num(raw.runTime, 0, 0);
    base.heat = num(raw.heat, 0, 0, HEAT_MAX);
    base.stokes = Math.floor(num(raw.stokes, 0, 0));
    base.autoStokes = Math.floor(num(raw.autoStokes, 0, 0));
    base.autoTimer = num(raw.autoTimer, 0, 0, 1);
    base.won = !!raw.won;
    base.wins = Math.floor(num(raw.wins, 0, 0));
    base.runs = Math.max(1, Math.floor(num(raw.runs, 1, 1)));
    base.muted = !!raw.muted;
    base.bestTotal = Math.max(num(raw.bestTotal, 0, 0), base.totalEarned);
    base.bestTime = num(raw.bestTime, 0, 0);
    if (raw.levels && typeof raw.levels === 'object') {
      for (var i = 0; i < UPGRADES.length; i++) {
        var def = UPGRADES[i];
        base.levels[def.id] = Math.floor(num(raw.levels[def.id], 0, 0, def.max));
      }
    }
    return base;
  }

  root.CinderMillEngine = {
    GOAL: GOAL,
    SAVE_KEY: SAVE_KEY,
    HEAT_MAX: HEAT_MAX,
    HEAT_PER_STOKE: HEAT_PER_STOKE,
    STEP: STEP,
    UPGRADES: UPGRADES,
    newState: newState,
    derive: derive,
    stoke: stoke,
    tick: tick,
    advance: advance,
    buy: buy,
    cost: cost,
    level: level,
    resetRun: resetRun,
    serialize: serialize,
    deserialize: deserialize,
    upgradeById: upgradeById,
    fmt: fmt
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = root.CinderMillEngine;
})(typeof window !== 'undefined' ? window : globalThis);
