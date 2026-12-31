/*
 * Balance check: simulates a simple active player (stokes at a steady pace and buys the
 * cheapest useful upgrade when it can afford one) and reports how long a run takes.
 * Run: node tools/balance.mjs
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const E = require('../js/engine.js');

function play(clicksPerSec, label, buyOrder = ['bellows', 'wheel', 'hands', 'kiln', 'weir']) {
  const s = E.newState();
  let t = 0;
  let clickTimer = 0;
  const dt = 1 / 60;
  while (!s.won && t < 1800) {
    clickTimer += dt;
    while (clickTimer >= 1 / clicksPerSec && !s.won) { clickTimer -= 1 / clicksPerSec; E.stoke(s); }
    E.tick(s, dt);
    // buy: cheapest affordable first, in the given order
    let bought = true;
    while (bought && !s.won) {
      bought = false;
      for (const id of buyOrder) {
        const lvl = E.level(s, id);
        const c = E.cost(id, lvl);
        if (c <= s.coins) {
          const r = E.buy(s, id);
          if (r) { bought = true; break; }
        }
      }
    }
    t += dt;
  }
  const order = ['bellows', 'wheel', 'hands', 'kiln', 'weir', 'wheel', 'kiln', 'weir', 'hands', 'bellows'];
  console.log(
    label.padEnd(26),
    'won=' + s.won,
    'time=' + t.toFixed(1) + 's',
    'earned=' + Math.round(s.totalEarned),
    'levels=' + JSON.stringify(s.levels),
    'stokes=' + s.stokes
  );
  return t;
}

play(5, 'active 5 clicks/s');
play(3, 'active 3 clicks/s');
play(1.5, 'casual 1.5 clicks/s');
play(0.4, 'idle-ish 0.4 clicks/s', ['wheel', 'hands', 'bellows', 'kiln', 'weir']);
play(2, 'casual 2 clicks/s');
play(1, 'light 1 click/s');
play(3, 'smart 3 clicks/s', ['kiln', 'weir', 'wheel', 'hands', 'bellows']);
play(1, 'smart 1 click/s', ['kiln', 'weir', 'wheel', 'hands', 'bellows']);
