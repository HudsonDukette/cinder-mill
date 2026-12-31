# Cinder Mill

A small relaxing grind game for the browser. Feed the fire in a river-town forge, keep the mill wheel turning and watch the coins climb. Plain HTML, CSS and JavaScript: no build step, no libraries, no external files.

## What it is

- **Stoke the fire** by clicking or tapping the scene, pressing `Space`, or pressing the big button. Every stoke pays coins at once and heats the fire (0–100%).
- **A hot fire** makes the wheels turn faster. Passive wheel income runs at 35% when the fire is cold and 100% when it roars. Heat burns down at 4.2 points per second.
- **Spend coins** in the shop on five upgrades:

| Upgrade | What it does | Base cost |
| --- | --- | --- |
| Bigger Bellows | +1.4 coins per stoke per level (15 levels) | 12 |
| Second Wheel | +1 wheel, each worth 1.25 coins/s at full heat (12 levels) | 26 |
| Extra Hands | +0.45 auto stokes/s per level; each pays half a stoke and adds heat (10 levels) | 64 |
| Brick Kiln | ×(1 + 0.5 per level) to all coin income (8 levels) | 150 |
| Wider Weir | ×(1 + 0.35 per level) to wheel output (8 levels) | 340 |

- **Goal:** earn 40,000 coins in one run to light the Mill Festival. A run takes about 2–4 minutes with steady clicking, about 7 minutes when almost idle.
- **Saving:** current run, upgrade levels, best total, wins and the mute setting are stored in `localStorage` under `cinder-mill.save.v1`. The save updates every second and on every stoke, purchase and page hide. Bad save data falls back to a fresh run.
- **Balance tool:** `node tools/balance.mjs` simulates active and casual players in Node and prints how long a run takes.

## How to run

Open `index.html` in any modern browser, or serve this folder with any static file server:

```
python3 -m http.server 8000
# then open http://localhost:8000/
```

The itch build is `cinder-mill-itch.zip`. It holds `index.html`, `style.css` and `js/` at the zip root, ready to unzip and play.

## Controls

| Input | Action |
| --- | --- |
| Click or tap the scene | Stoke the fire (coins pop where you click) |
| **Stoke the fire** button | Stoke the fire |
| `Space` | Stoke the fire |
| Click an upgrade card | Buy that upgrade |
| `1`–`5` | Buy upgrade 1–5 |
| `M` or **Sound** button | Mute / unmute sound |
| `H` or **How to play** button | Open the how-to-play panel |
| `Esc` | Close the open panel |

## How to test

The test suite drives headless Chromium with Playwright, using real mouse clicks, real taps, real key presses and real `localStorage`.

```
cd tests
npm install
npx playwright install chromium
node cinder-mill.spec.mjs
```

It checks:

- the page loads with no console errors, over HTTP and from `file://`;
- first visit shows the how-to-play panel, and the shop lists all 5 upgrades with prices;
- coins increase over time with no input, and real clicks on the forge earn coins at once and heat the fire;
- the Stoke button and the `Space` key stoke, and the `1`–`5` keys buy upgrades;
- every upgrade can be bought with a real click, costs coins, raises its level, changes its derived value and changes its card text;
- sound toggles with `M` and the setting is saved; audio is WebAudio only;
- save and load work across a reload, and bad save data falls back safely;
- a full run plays to the 40,000 coin goal with real clicks and purchases, the win screen shows the summary, the finished run freezes, and a new run resets coins and upgrades but keeps the best total;
- the layout has no overlapping controls and no overflow at 1280×720 and at 390×844, and on a phone the scene and Stoke button are big enough to use;
- the game makes no network requests and no game file has an external URL;
- the stylesheet and canvas palettes have no yellow, gold or amber, and the page background is dark plum;
- all art is drawn in code or inline SVG, with no image files in the game;
- `cover.png` is 630×500 and `screenshots/01-start.png`–`05-win.png` are 1280×720 and all different;
- `PAGE.md` has the price line, the AI note, the genre and tags.

The screenshots are taken by the test during the full run: start, mid run, upgrades, late run and win.
The script prints `PASS`/`FAIL` per check and a final count, writes `tests/last-run.json`, and saves a phone preview at `tests/phone-preview.png`.

### Other tools

- `node tools/balance.mjs` — balance check for a run length, no browser needed.
- `node tools/make-cover.mjs` — renders `tools/cover.html` (canvas art) to `cover.png` at 630×500.
- `node tools/verify.mjs` — checks the zip contents and hashes, and that the zip holds only the files a player needs.
- `.github/workflows/render-art.yml` runs on GitHub Actions on every push to `main`: it renders `cover.png`, runs the test suite (which writes `screenshots/01-start.png`–`05-win.png`), builds `cinder-mill-itch.zip` with fixed file times so the zip hash is stable, and commits the art and zip back to `main`. The workflow ignores its own output commits, so it does not loop.

## Files

```
index.html            game page
style.css             layout, shop and overlays (plum, ember and teal)
js/engine.js          game rules: stoking, income, upgrades, win, save format
js/game.js            canvas scene, particles, sound, input, shop UI, save handling
cover.png             itch cover (630x500)
screenshots/          01-start.png to 05-win.png at 1280x720
cinder-mill-itch.zip  upload build (index.html, style.css, js/)
PAGE.md               itch page copy
tests/                Playwright test suite
tools/                balance check, cover renderer, zip verifier
```
