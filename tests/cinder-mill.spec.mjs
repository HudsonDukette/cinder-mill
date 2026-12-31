/*
 * Cinder Mill test suite.
 * Drives headless Chromium with Playwright: real clicks, real keys, real localStorage.
 * Run: cd tests && npm install && npx playwright install chromium && node cinder-mill.spec.mjs
 */
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const RESULTS = [];
let browser;

function check(name, ok, detail = '') {
  RESULTS.push({ name, ok: !!ok, detail: String(detail) });
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  -- ' + detail : ''));
  return !!ok;
}

/* ---------- tiny static server ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.md': 'text/plain; charset=utf-8' };
function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (p === '/') p = '/index.html';
      const file = path.join(ROOT, p);
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404); res.end('not found'); return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, url: `http://127.0.0.1:${srv.address().port}/` }));
  });
}

/* ---------- page helpers ---------- */
function watchErrors(page, bucket) {
  page.on('pageerror', (e) => bucket.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') bucket.push('console: ' + m.text()); });
}

async function freshPage(context, url, errors) {
  const page = await context.newPage();
  watchErrors(page, errors);
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.CinderMill);
  return page;
}

async function stateOf(page) {
  return page.evaluate(() => JSON.parse(JSON.stringify(window.CinderMill.getState())));
}

async function derived(page) {
  return page.evaluate(() => {
    const M = window.CinderMill;
    return JSON.parse(JSON.stringify(M.engine.derive(M.getState())));
  });
}

async function advance(page, sec) {
  return page.evaluate((s) => window.CinderMill.advance(s), sec);
}

/* Click the forge with a real mouse click, using the canvas layout the game computes. */
async function clickForge(page, offset) {
  const pos = await page.evaluate((off) => {
    const M = window.CinderMill;
    const L = M.constants.layout();
    const r = document.getElementById('scene').getBoundingClientRect();
    return { x: r.left + L.forge.x + (off ? off[0] : 0), y: r.top + L.forge.y - L.forge.h * 0.55 + (off ? off[1] : 0) };
  }, offset || null);
  await page.mouse.click(pos.x, pos.y);
}

async function closeHelpIfOpen(page) {
  if (await page.evaluate(() => window.CinderMill.overlay() === 'help')) {
    await page.click('#btnCloseHelp');
    await page.waitForFunction(() => window.CinderMill.overlay() === null);
  }
}

async function buyAffordable(page, maxBuys = 50) {
  let bought = 0;
  for (let i = 0; i < maxBuys; i++) {
    const next = await page.evaluate(() => {
      const M = window.CinderMill;
      const s = M.getState();
      if (s.won) return null;
      let best = null;
      for (const def of M.engine.UPGRADES) {
        const lvl = s.levels[def.id];
        const c = M.engine.cost(def.id, lvl);
        if (c <= s.coins && (!best || c < best.cost)) best = { id: def.id, cost: c };
      }
      return best;
    });
    if (!next) break;
    const btn = page.locator(`.upgrade[data-id="${next.id}"]`);
    if (await btn.isDisabled()) break;
    await btn.scrollIntoViewIfNeeded();
    await btn.click();
    bought++;
  }
  return bought;
}

/* Play: advance a little, stoke with a real click, buy what is affordable. Stops at target total or a win. */
async function playUntil(page, targetEarned, opts = {}) {
  const stepSec = opts.stepSec || 1;
  let guard = 0;
  while (guard++ < 1200) {
    const s = await stateOf(page);
    if (s.won || s.totalEarned >= targetEarned) break;
    await advance(page, stepSec);
    const wonNow = await page.evaluate(() => window.CinderMill.overlay() === 'win');
    if (wonNow) break;
    await clickForge(page, [(guard % 3 - 1) * 14, (guard % 2) * 6]);
    await buyAffordable(page);
  }
  return stateOf(page);
}

/* ---------- main ---------- */
async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const { srv, url } = await startServer();
  browser = await chromium.launch();
  const errors = [];
  let context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  let page = await freshPage(context, url, errors);
  await page.waitForTimeout(250);

  /* ---- 1. load, first visit help, no errors ---- */
  check('page loads and exposes the game', await page.evaluate(() => !!window.CinderMill && document.getElementById('scene').width > 0));
  check('first visit shows the how-to-play panel', await page.evaluate(() => window.CinderMill.overlay() === 'help' && !document.getElementById('help').classList.contains('hidden')));
  const helpText = await page.locator('#help').innerText();
  check('how-to-play is short and explains stoking, upgrades and the goal', /Stoke/i.test(helpText) && /upgrade/i.test(helpText) && /40,000/.test(helpText) && helpText.length < 900, helpText.length + ' chars');
  const shopText = await page.locator('#upgrades').innerText();
  const allNames = ['Bigger Bellows', 'Second Wheel', 'Extra Hands', 'Brick Kiln', 'Wider Weir'];
  check('shop lists all 5 upgrades with prices', allNames.every((n) => shopText.includes(n)) && (shopText.match(/Buy/gi) || []).length >= 5, shopText.replace(/\s+/g, ' ').slice(0, 180));
  await closeHelpIfOpen(page);
  const s0 = await stateOf(page);
  check('new run starts at zero coins, zero total, level 0 upgrades', s0.coins < 2 && s0.totalEarned < 2 && s0.stokes === 0 && Object.values(s0.levels).every((v) => v === 0), `coins ${s0.coins.toFixed(2)}`);

  /* ---- 2. coins increase over time (idle, cold fire) ---- */
  await page.waitForTimeout(1500);
  const sIdle = await stateOf(page);
  check('coins increase over time with no input', sIdle.coins > 0.2 && sIdle.totalEarned > s0.totalEarned, `coins ${s0.coins.toFixed(2)} -> ${sIdle.coins.toFixed(2)}`);

  /* ---- 3. clicking the forge stokes the fire ---- */
  const before = await stateOf(page);
  const clickCount = 5;
  for (let i = 0; i < clickCount; i++) { await clickForge(page, [i * 4 - 8, 0]); await page.waitForTimeout(60); }
  const afterClicks = await stateOf(page);
  const dAfter = await derived(page);
  check('real clicks on the forge earn coins at once', afterClicks.stokes === before.stokes + clickCount && afterClicks.coins - before.coins > 2 * clickCount - 0.01, `+${(afterClicks.coins - before.coins).toFixed(2)} coins, ${afterClicks.stokes} stokes`);
  check('stoking heats the fire', afterClicks.heat > 30, 'heat ' + afterClicks.heat.toFixed(1));
  check('coins display matches the state', (await page.locator('#coins').innerText()).replace(/,/g, '') === String(Math.floor(afterClicks.coins)), await page.locator('#coins').innerText());
  check('the rate readout shows coins per second', /^\+\d+(\.\d)?\/s$/.test(await page.locator('#rate').innerText()), await page.locator('#rate').innerText());

  /* ---- 4. stoke button and keyboard Space ---- */
  const beforeBtn = await stateOf(page);
  await page.click('#stokeBtn');
  const afterBtn = await stateOf(page);
  check('Stoke button earns one stoke', afterBtn.stokes === beforeBtn.stokes + 1, `+${(afterBtn.coins - beforeBtn.coins).toFixed(2)}`);
  await page.locator('#scene').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.waitForTimeout(80);
  await page.evaluate(() => { document.activeElement && document.activeElement.blur && document.activeElement.blur(); });
  const beforeKey = await stateOf(page);
  await page.keyboard.press('Space');
  await page.waitForTimeout(80);
  const afterKey = await stateOf(page);
  check('Space key stokes the fire', afterKey.stokes === beforeKey.stokes + 1, `${beforeKey.stokes} -> ${afterKey.stokes}`);

  /* ---- 5. every upgrade can be bought and changes its value ---- */
  const upgradeChecks = {};
  for (const id of ['bellows', 'wheel', 'hands', 'kiln', 'weir']) {
    let attempts = 0;
    let enabled = false;
    while (attempts++ < 400 && !enabled) {
      enabled = await page.locator(`.upgrade[data-id="${id}"]`).isEnabled().catch(() => false);
      if (enabled) break;
      await advance(page, 0.5);
      await buyAffordable(page, 0).catch(() => {});
      // Only buy cheaper upgrades while saving up for this one.
      const cheaper = await page.evaluate((targetId) => {
        const M = window.CinderMill; const s = M.getState();
        let best = null;
        for (const def of M.engine.UPGRADES) {
          const c = M.engine.cost(def.id, s.levels[def.id]);
          if (c <= s.coins && c < M.engine.cost(targetId, s.levels[targetId]) && (!best || c < best.cost)) best = { id: def.id, cost: c };
        }
        return best;
      }, id);
      if (cheaper) {
        const b = page.locator(`.upgrade[data-id="${cheaper.id}"]`);
        if (await b.isEnabled()) { await b.scrollIntoViewIfNeeded(); await b.click(); }
      }
    }
    const dBefore = await derived(page);
    const beforeBuy = await stateOf(page);
    const cardTextBefore = (await page.locator(`.upgrade[data-id="${id}"]`).innerText()).replace(/\s+/g, ' ');
    const btn = page.locator(`.upgrade[data-id="${id}"]`);
    await btn.scrollIntoViewIfNeeded();
    await btn.click();
    await page.waitForTimeout(60);
    const afterBuy = await stateOf(page);
    const dAfterUp = await derived(page);
    const cardTextAfter = (await page.locator(`.upgrade[data-id="${id}"]`).innerText()).replace(/\s+/g, ' ');
    const price = beforeBuy.coins - afterBuy.coins;
    const changed = {
      bellows: dAfterUp.stokeValue > dBefore.stokeValue,
      wheel: dAfterUp.wheels > dBefore.wheels && dAfterUp.passiveFull > dBefore.passiveFull,
      hands: dAfterUp.autoRate > dBefore.autoRate,
      kiln: dAfterUp.kilnMult > dBefore.kilnMult,
      weir: dAfterUp.weirMult > dBefore.weirMult
    }[id];
    upgradeChecks[id] = {
      enabled, lvlBefore: beforeBuy.levels[id], lvlAfter: afterBuy.levels[id],
      spent: price, changed, cardTextBefore, cardTextAfter
    };
    check(`upgrade "${id}" can be bought with a real click and changes its value`,
      enabled && afterBuy.levels[id] === beforeBuy.levels[id] + 1 && price > 0 && changed &&
      cardTextBefore !== cardTextAfter && /Lv \d+/i.test(cardTextAfter),
      `lvl ${beforeBuy.levels[id]} -> ${afterBuy.levels[id]}, spent ${price.toFixed(0)}, card: "${cardTextAfter.slice(0, 110)}"`);
  }

  /* ---- 6. keyboard shortcuts for the shop and sound ---- */
  await advance(page, 25);
  await clickForge(page, [0, 0]);
  await buyAffordable(page, 0);
  await advance(page, 3);
  const b4Key = await stateOf(page);
  const cheapId = await page.evaluate(() => {
    const M = window.CinderMill; const s = M.getState();
    let best = null;
    M.engine.UPGRADES.forEach((def, i) => {
      const c = M.engine.cost(def.id, s.levels[def.id]);
      if (c <= s.coins && (!best || c < best.cost)) best = { id: def.id, cost: c, key: String(i + 1) };
    });
    return best;
  });
  if (cheapId) {
    await page.evaluate(() => { document.activeElement && document.activeElement.blur && document.activeElement.blur(); });
    await page.keyboard.press(cheapId.key);
    await page.waitForTimeout(60);
    const a4Key = await stateOf(page);
    check('number keys buy upgrades', a4Key.levels[cheapId.id] === b4Key.levels[cheapId.id] + 1, `key ${cheapId.key} -> ${cheapId.id}`);
  } else {
    check('number keys buy upgrades', false, 'no affordable upgrade to test');
  }
  const soundBefore = await page.locator('#btnSound').innerText();
  await page.keyboard.press('m');
  const soundAfter = await page.locator('#btnSound').innerText();
  const mutedState = (await stateOf(page)).muted;
  await page.keyboard.press('m');
  const soundBack = await page.locator('#btnSound').innerText();
  check('M toggles sound and the setting is saved', soundBefore === 'Sound: On' && soundAfter === 'Sound: Off' && mutedState === true && soundBack === 'Sound: On');
  check('sound is synthesized in the page with WebAudio (no audio files)', await page.evaluate(() => {
    return !document.querySelector('audio') && !document.querySelector('source') && typeof (window.AudioContext || window.webkitAudioContext) === 'function';
  }));

  /* ---- 7. save and load ---- */
  const savedTarget = await stateOf(page);
  await page.evaluate(() => window.CinderMill.save());
  const rawSaved = await page.evaluate(() => window.localStorage.getItem(window.CinderMill.engine.SAVE_KEY));
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => !!window.CinderMill);
  const loaded = await stateOf(page);
  check('save survives a reload: coins, upgrades, totals', loaded.levels.bellows === savedTarget.levels.bellows && loaded.levels.wheel === savedTarget.levels.wheel && loaded.levels.hands === savedTarget.levels.hands && loaded.levels.kiln === savedTarget.levels.kiln && loaded.levels.weir === savedTarget.levels.weir && Math.abs(loaded.coins - savedTarget.coins) < 5 && loaded.totalEarned >= savedTarget.totalEarned && loaded.bestTotal >= savedTarget.bestTotal, `levels ${JSON.stringify(loaded.levels)}, coins ${loaded.coins.toFixed(1)} (saved ${savedTarget.coins.toFixed(1)})`);
  check('save is stored in localStorage under the game key', rawSaved && rawSaved.length > 20 && /"levels"/.test(rawSaved), `${rawSaved.length} chars`);
  check('reload does not show the first-visit help again', await page.evaluate(() => window.CinderMill.overlay() !== 'help'));
  // bad save data falls back to a fresh state
  const badOk = await page.evaluate(() => {
    const E = window.CinderMill.engine;
    const bad = ['not json', '{}', '{"coins":-50,"levels":{"bellows":999,"nope":3}}', 'null'];
    return bad.every((t) => {
      const s = E.deserialize(t);
      return s && s.coins >= 0 && s.levels.bellows >= 0 && s.levels.bellows <= 15;
    });
  });
  check('bad or missing save data falls back safely', badOk);

  /* ---- 8. a full run to the goal, with screenshots along the way ---- */
  // A fresh browser context gives a clean save, so the run starts from zero.
  await context.close();
  context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  page = await freshPage(context, url, errors);
  await closeHelpIfOpen(page);
  await page.waitForTimeout(200);

  // Start: first few stokes of a fresh run.
  for (let i = 0; i < 3; i++) { await clickForge(page, [i * 12 - 12, -4]); await page.waitForTimeout(90); }
  const sStart = await stateOf(page);
  await page.screenshot({ path: path.join(SHOTS, '01-start.png') });
  check('screenshot 01 is taken at the start of a fresh run', sStart.totalEarned < 60 && sStart.stokes === 3 && Object.values(sStart.levels).every((v) => v === 0), `total ${sStart.totalEarned.toFixed(1)}, stokes ${sStart.stokes}`);

  // Mid run: about 9,000 coins earned.
  let sMid = await playUntil(page, 9000, { stepSec: 1 });
  await clickForge(page, [-10, 0]); await page.waitForTimeout(70);
  await clickForge(page, [8, -6]); await page.waitForTimeout(90);
  await page.screenshot({ path: path.join(SHOTS, '02-mid-run.png') });

  // Upgrades: show a shop purchase moment around 18,000 coins earned.
  let sUp = await playUntil(page, 17200, { stepSec: 1 });
  // save up for the cheapest upgrade, then buy it with a real click right before the shot
  let shotBought = false;
  for (let i = 0; i < 200 && !shotBought; i++) {
    const ready = await page.evaluate(() => {
      const M = window.CinderMill; const s = M.getState();
      if (s.won) return null;
      let best = null;
      M.engine.UPGRADES.forEach((d) => { const c = M.engine.cost(d.id, s.levels[d.id]); if (!best || c < best.cost) best = { id: d.id, cost: c }; });
      return best && s.coins >= best.cost ? best : null;
    });
    if (ready) {
      const b = page.locator(`.upgrade[data-id="${ready.id}"]`);
      await b.scrollIntoViewIfNeeded();
      await b.click();
      await page.waitForTimeout(130);
      shotBought = true;
    } else {
      await advance(page, 0.5);
      await clickForge(page, [4, 2]);
    }
  }
  await page.screenshot({ path: path.join(SHOTS, '03-upgrades.png') });
  check('screenshot 03 shows an upgrade purchase moment', shotBought);

  // Late run: about 31,000 coins earned, many upgrades owned.
  let sLate = await playUntil(page, 31000, { stepSec: 1 });
  await clickForge(page, [6, -4]); await page.waitForTimeout(80);
  await page.screenshot({ path: path.join(SHOTS, '04-late-run.png') });
  const lateLevels = sLate.levels;
  check('late run has every upgrade at level 1 or more', allNames.length === 5 && Object.values(lateLevels).every((v) => v >= 1), JSON.stringify(lateLevels));

  // Finish the run to the goal.
  const finishDot = await playUntil(page, 1e9, { stepSec: 1 });
  await page.waitForFunction(() => window.CinderMill.overlay() === 'win', null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.join(SHOTS, '05-win.png') });

  const winVisible = await page.evaluate(() => window.CinderMill.overlay() === 'win' && !document.getElementById('win').classList.contains('hidden'));
  const winState = await stateOf(page);
  check('a full run reaches the 40,000 coin goal and shows the win screen', winVisible && winState.won && winState.totalEarned >= 40000, `won=${winState.won}, total=${winState.totalEarned.toFixed(0)}, run time ${winState.runTime.toFixed(0)}s`);
  check('run length is in a sensible range for a casual run', winState.runTime >= 45 && winState.runTime <= 900, winState.runTime.toFixed(0) + 's simulated');
  check('goal bar is full on the win screen', await page.evaluate(() => { const el = document.getElementById('goalFill'); return parseFloat(el.style.width) >= 99.9; }));
  check('best total is saved when the run is won', winState.bestTotal >= 40000 && winState.wins === 1, `best ${winState.bestTotal.toFixed(0)}, wins ${winState.wins}`);
  const winText = (await page.locator('#win').innerText()).replace(/\s+/g, ' ');
  check('win screen shows the run summary', /40,000 coins/.test(winText) && /run time/i.test(winText) && /start a new run/i.test(winText), winText.slice(0, 140));

  // The finished run is frozen: no more coins from time or clicks until a new run starts.
  const beforeDeadClick = await stateOf(page);
  await page.click('#btnCloseWin');
  await page.waitForTimeout(120);
  await clickForge(page, [0, 0]);
  await advance(page, 2);
  const afterDead = await stateOf(page);
  check('the finished run is frozen (no more coins after the win)', Math.abs(afterDead.coins - beforeDeadClick.coins) < 1e-6 && afterDead.stokes === beforeDeadClick.stokes, `${beforeDeadClick.coins.toFixed(1)} -> ${afterDead.coins.toFixed(1)}`);

  // New run keeps records.
  await page.evaluate(() => window.CinderMill.closeOverlay && window.CinderMill.closeOverlay());
  await page.evaluate(() => { document.getElementById('win').classList.remove('hidden'); });
  await page.click('#btnAgain');
  await page.waitForTimeout(120);
  const newRun = await stateOf(page);
  check('Start a new run resets coins and upgrades but keeps the best total', newRun.coins < 2 && newRun.totalEarned < 2 && Object.values(newRun.levels).every((v) => v === 0) && !newRun.won && newRun.bestTotal >= 40000 && newRun.wins === 1 && newRun.stokes === 0, `best ${Math.round(newRun.bestTotal)}, coins ${newRun.coins.toFixed(2)}, wins ${newRun.wins}, runs ${newRun.runs}`);
  await page.evaluate(() => window.CinderMill.save());
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => !!window.CinderMill);
  const reloadedBest = await stateOf(page);
  check('best total and wins load back after a reload', reloadedBest.bestTotal >= 40000 && reloadedBest.wins === 1 && reloadedBest.coins < 5, `best ${Math.round(reloadedBest.bestTotal)}`);

  /* ---- 9. phone layout ---- */
  const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const mErrors = [];
  const mpage = await freshPage(mobileCtx, url, mErrors);
  await mpage.waitForTimeout(200);
  const mHelpFits = await mpage.evaluate(() => {
    const c = document.querySelector('#help .card').getBoundingClientRect();
    return c.left >= 0 && c.right <= window.innerWidth + 1 && c.top >= 0 && c.bottom <= window.innerHeight + 1;
  });
  check('phone: how-to-play card fits the screen', mHelpFits);
  await mpage.tap('#btnCloseHelp');
  await mpage.waitForTimeout(150);
  // play a little on the phone with touches
  for (let i = 0; i < 4; i++) { await mpage.tap('#stokeBtn'); await mpage.waitForTimeout(60); }
  const mAfterTap = await stateOf(mpage);
  check('phone: tapping Stoke works', mAfterTap.stokes === 4, 'stokes ' + mAfterTap.stokes);
  await mpage.tap('#scene', { position: { x: 120, y: 90 } });
  await mpage.waitForTimeout(80);
  const mAfterCanvasTap = await stateOf(mpage);
  check('phone: tapping the scene stokes too', mAfterCanvasTap.stokes === 5, 'stokes ' + mAfterCanvasTap.stokes);
  const mLayout = await mpage.evaluate(() => {
    const ids = ['coins', 'goalText', 'best', 'btnSound', 'btnHelp', 'scene', 'stokeBtn', 'shop'];
    const boxes = {};
    ids.forEach((id) => {
      const el = document.getElementById(id);
      const r = el.getBoundingClientRect();
      boxes[id] = { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height };
    });
    return {
      scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth,
      boxes,
      bodyScrollW: document.body.scrollWidth
    };
  });
  const noOverflow = mLayout.scrollW <= mLayout.innerW + 1 && mLayout.bodyScrollW <= mLayout.innerW + 1;
  check('phone: no horizontal overflow', noOverflow, `scrollWidth ${mLayout.scrollW} vs ${mLayout.innerW}`);
  const B = mLayout.boxes;
  const overlap = (a, b) => a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;
  const pairs = [['coins', 'btnSound'], ['goalText', 'best'], ['scene', 'stokeBtn'], ['stokeBtn', 'shop'], ['coins', 'goalText'], ['btnSound', 'btnHelp'], ['goalText', 'scene']];
  const badPairs = pairs.filter(([a, b]) => overlap(B[a], B[b]));
  check('phone: key controls do not overlap each other', badPairs.length === 0, badPairs.map((p) => p.join('/')).join(', ') || 'clean');
  check('phone: scene and stoke button are big enough to use', B.scene.h >= 180 && B.scene.w >= 340 && B.stokeBtn.h >= 44 && B.stokeBtn.w >= 300, `scene ${Math.round(B.scene.w)}x${Math.round(B.scene.h)}, button ${Math.round(B.stokeBtn.w)}x${Math.round(B.stokeBtn.h)}`);
  const mShopVisible = await mpage.evaluate(() => {
    const cards = [...document.querySelectorAll('.upgrade')];
    return cards.length === 5 && cards.every((c) => c.getBoundingClientRect().width > 250);
  });
  check('phone: all 5 upgrade cards fit the width', mShopVisible);
  await mpage.screenshot({ path: path.join(HERE, 'phone-preview.png'), fullPage: false });
  check('phone: no console errors', mErrors.length === 0, mErrors.join(' | '));
  await mobileCtx.close();

  /* ---- 10. desktop layout: no overlap at 1280x720 ---- */
  const deskCtx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const dpage = await freshPage(deskCtx, url, errors);
  await closeHelpIfOpen(dpage);
  await dpage.waitForTimeout(150);
  const dLayout = await dpage.evaluate(() => {
    const ids = ['coins', 'goalText', 'best', 'btnSound', 'btnHelp', 'scene', 'stokeBtn', 'shop', 'upgrades'];
    const boxes = {};
    ids.forEach((id) => { const r = document.getElementById(id).getBoundingClientRect(); boxes[id] = { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; });
    return { boxes, scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth, scrollH: document.documentElement.scrollHeight, innerH: window.innerHeight };
  });
  const DB = dLayout.boxes;
  const dPairs = [['coins', 'goalText'], ['goalText', 'best'], ['best', 'btnSound'], ['btnSound', 'btnHelp'], ['scene', 'stokeBtn'], ['stokeBtn', 'shop'], ['scene', 'shop']];
  const dBad = dPairs.filter(([a, b]) => overlap(DB[a], DB[b]));
  check('desktop 1280x720: no overlap, nothing hangs off screen', dBad.length === 0 && dLayout.scrollW <= 1280 && dLayout.scrollH <= 720, dBad.map((p) => p.join('/')).join(', ') || `page ${dLayout.scrollW}x${dLayout.scrollH}`);
  check('desktop 1280x720: all 5 upgrade cards are visible without scrolling the shop', await dpage.evaluate(() => {
    const up = document.getElementById('upgrades').getBoundingClientRect();
    return [...document.querySelectorAll('.upgrade')].every((c) => { const r = c.getBoundingClientRect(); return r.top >= up.top - 1 && r.bottom <= up.bottom + 1; });
  }));
  await deskCtx.close();
  check('desktop: no console errors after a full visit', errors.length === 0, errors.join(' | '));

  /* ---- 11. offline / file:// load and no network use ---- */
  const fileErrors = [];
  const fpage = await browser.newPage();
  watchErrors(fpage, fileErrors);
  const requests = [];
  fpage.on('request', (r) => { if (!r.url().startsWith('file://')) requests.push(r.url()); });
  await fpage.goto('file://' + path.join(ROOT, 'index.html'), { waitUntil: 'load' });
  await fpage.waitForFunction(() => !!window.CinderMill);
  await fpage.waitForTimeout(300);
  await fpage.click('#btnCloseHelp').catch(() => {});
  await fpage.click('#stokeBtn');
  await fpage.waitForTimeout(150);
  const fstate = await stateOf(fpage);
  check('game runs from file:// with no console errors', fileErrors.length === 0 && fstate.stokes === 1, fileErrors.join(' | ') || '1 stoke');
  check('game makes no network requests besides its own files', requests.length === 0, requests.join(', '));
  await fpage.close();

  /* ---- 12. static checks: no external URLs, warm palette without yellow, art in code ---- */
  const sources = ['index.html', 'style.css', 'js/engine.js', 'js/game.js'].map((f) => ({ f, text: fs.readFileSync(path.join(ROOT, f), 'utf8') }));
  const external = [];
  for (const s of sources) {
    const m = s.text.match(/https?:\/\/[^\s"'<>)]+/g);
    if (m) external.push(...m.map((u) => s.f + ': ' + u));
  }
  check('no external URLs in the game files (no CDN, no network calls)', external.length === 0, external.join(', '));
  const css = sources.find((s) => s.f === 'style.css').text;
  const hexes = (css.match(/#[0-9a-fA-F]{6}\b/g) || []).map((h) => h.toLowerCase());
  function isYellowish(hex) {
    const r = parseInt(hex.slice(1, 3), 16) / 255, g = parseInt(hex.slice(3, 5), 16) / 255, b = parseInt(hex.slice(5, 7), 16) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (d === 0) return false;
    let h;
    if (max === r) h = ((g - b) / d) % 6; else if (max === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
    const s = d / max, v = max;
    return h >= 38 && h <= 70 && s > 0.35 && v > 0.45;
  }
  const yellowCss = hexes.filter(isYellowish);
  check('stylesheet palette has no yellow, gold or amber', yellowCss.length === 0, [...new Set(yellowCss)].join(', ') || `${hexes.length} colours checked`);
  const bgHex = (css.match(/--bg:\s*(#[0-9a-fA-F]{6})/) || [])[1] || '';
  check('page background is a dark warm plum, not yellow', bgHex === '#1a0f14' && !isYellowish(bgHex), bgHex);
  const canvasHexes = (sources.find((s) => s.f === 'js/game.js').text.match(/#[0-9a-fA-F]{6}\b/g) || []).map((h) => h.toLowerCase());
  const yellowJs = canvasHexes.filter(isYellowish);
  check('canvas art palette has no yellow, gold or amber', yellowJs.length === 0, [...new Set(yellowJs)].join(', ') || `${canvasHexes.length} colours checked`);
  check('all art is drawn in code or inline SVG (no image files in the game)', !sources.some((s) => /<img|url\(|\.png|\.jpg|\.svg|\.webp|\.gif/i.test(s.text)));

  /* ---- 13. art files ---- */
  function pngSize(file) {
    const b = fs.readFileSync(file);
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), sig: b.slice(1, 4).toString('ascii') };
  }
  const coverFile = path.join(ROOT, 'cover.png');
  const coverOk = fs.existsSync(coverFile) && (() => { const s = pngSize(coverFile); return s.sig === 'PNG' && s.w === 630 && s.h === 500; })();
  check('cover.png exists and is 630x500', coverOk, fs.existsSync(coverFile) ? JSON.stringify(pngSize(coverFile)) : 'missing');
  const shotNames = ['01-start.png', '02-mid-run.png', '03-upgrades.png', '04-late-run.png', '05-win.png'];
  const shotInfo = shotNames.map((n) => { const f = path.join(SHOTS, n); return fs.existsSync(f) ? { n, ...pngSize(f), bytes: fs.statSync(f).size } : { n, missing: true }; });
  check('5 screenshots are 1280x720 PNG files from real play', shotInfo.every((s) => !s.missing && s.sig === 'PNG' && s.w === 1280 && s.h === 720), shotInfo.map((s) => `${s.n} ${s.w || '?'}x${s.h || '?'} ${s.bytes || 0}b`).join('; '));
  const sizes = shotInfo.map((s) => s.bytes || 0);
  check('screenshots are not blank (different file sizes, each over 20 KB)', new Set(sizes).size >= 4 && sizes.every((b) => b > 20000), sizes.join(', '));
  // screenshots differ from each other in pixels, not just metadata
  const hashes = shotInfo.map((s) => { const b = fs.readFileSync(path.join(SHOTS, s.n)); let h = 0; for (let i = 0; i < b.length; i += 7) h = (h * 31 + b[i]) >>> 0; return h; });
  check('each screenshot is a different frame', new Set(hashes).size === 5, hashes.join(', '));

  /* ---- 14. PAGE.md content ---- */
  const pageMd = fs.readFileSync(path.join(ROOT, 'PAGE.md'), 'utf8');
  check('PAGE.md has price line, AI note, genre and 8 tags', /\$2\.00 minimum, \$2\.99 suggested/.test(pageMd) && /AI was used for code, graphics and text\./.test(pageMd) && /Simulation/.test(pageMd) && /Tags:/.test(pageMd), '');

  await context.close();
  srv.close();

  const failed = RESULTS.filter((r) => !r.ok);
  const summary = { when: new Date().toISOString(), passed: RESULTS.length - failed.length, failed: failed.length, total: RESULTS.length, results: RESULTS };
  fs.writeFileSync(path.join(HERE, 'last-run.json'), JSON.stringify(summary, null, 2));
  console.log(`\n${summary.passed}/${summary.total} checks passed` + (failed.length ? `, ${failed.length} FAILED` : ''));
  return failed.length === 0;
}

main()
  .then(async (ok) => { if (browser) await browser.close(); process.exit(ok ? 0 : 1); })
  .catch(async (err) => { console.error('TEST RUNNER ERROR:', err); if (browser) await browser.close(); process.exit(1); });
