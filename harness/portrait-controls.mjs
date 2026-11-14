/** Portrait control / near-boat HUD regression in real Chromium emulation.
 * Run: node harness/portrait-controls.mjs (CONTROLS_PORT, CONTROLS_OUT and
 * CHROME_PATH may be set). This does not replace physical-device testing. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.CONTROLS_PORT || 5229);
const base = `http://localhost:${port}/`;
const out = path.resolve(root, process.env.CONTROLS_OUT || 'shots/portrait-controls-evidence');
const executablePath = process.env.CHROME_PATH || [
  '/usr/bin/google-chrome',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const results = { cases: [], limitations: [
  'Rider projections are injected into the real HUD update for boundary coverage; the scene itself is not moved.',
  'Chromium mobile emulation and injected safe insets do not replace physical Android/iOS validation.',
] };

async function waitForServer() {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(base)).ok) return; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('portrait control dev server did not start');
}
async function stage(page, scenario) {
  await page.evaluate(async (name) => {
    const { Loop } = await import('/src/core/loop.ts');
    const original = Loop.prototype.start; let active;
    Loop.prototype.start = function (...args) { active = this; return original.apply(this, args); };
    try { window.__harness.scenario(name); active?.stop(); window.__harness.render(); }
    finally { Loop.prototype.start = original; }
  }, scenario);
  await page.waitForTimeout(200);
}
async function viewportCase(browser, width, height) {
  const result = { label: `${width}x${height}`, samples: 0, checks: [], screenshots: [] };
  results.cases.push(result);
  const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true });
  const page = await context.newPage(); page.setDefaultTimeout(30000);
  const pageErrors = []; page.on('pageerror', (error) => pageErrors.push(error.message));
  const cdp = await context.newCDPSession(page);
  try {
    await page.goto(`${base}?harness=1&mobile=1`, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction(() => window.__harness?.ready, null, { timeout: 60000 });
    await page.locator('.driver-select-go').tap();
    await page.waitForFunction(() => window.__harness.mobileStatus().activation === 'ready');
    if (await page.locator('.kickstart-guide-start').isVisible()) await page.locator('.kickstart-guide-start').tap();
    // Capture the live HUD owner and the current race/boat inputs; only the
    // projected rider point is varied, not the game physics or rendering.
    await page.evaluate(async () => {
      const { HUD } = await import('/src/hud/hud.ts');
      const original = HUD.prototype.updateSeatDriverPower;
      window.__portraitRailProbe = { original };
      HUD.prototype.updateSeatDriverPower = function (...args) {
        window.__portraitRailProbe.instance = this; window.__portraitRailProbe.args = args;
        return original.apply(this, args);
      };
      window.__portraitRailProbe.restore = () => { HUD.prototype.updateSeatDriverPower = original; };
    });
    for (const scenario of ['drift-charge', 'flight-ready', 'flight-extension-spool']) {
      await stage(page, scenario);
      for (const safeBottom of [0, 34]) {
        await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: safeBottom ? 24 : 0, right: 0, bottom: safeBottom, left: 0 } });
        await page.waitForTimeout(100);
        const file = `${width}x${height}-${scenario}-safe${safeBottom}.png`;
        await page.screenshot({ path: path.join(out, file) }); result.screenshots.push(file);
        for (const x of [0.1, 0.5, 0.9]) for (const y of [0.2, 0.42, 0.58, 0.8]) {
          const state = await page.evaluate(({ x, y }) => {
            const probe = window.__portraitRailProbe;
            if (!probe.instance || !probe.args) throw new Error('live HUD update was not observed');
            const [, race, player, seat, split] = probe.args;
            const camera = probe.instance.seatCameras[seat] ?? probe.instance.camera;
            const original = player.riderMount.getWorldPosition;
            player.riderMount.getWorldPosition = function (target) {
              return target.set(x * 2 - 1, 1 - y * 2, 0.5).unproject(camera);
            };
            try { probe.original.call(probe.instance, 1, race, player, seat, split); }
            finally { player.riderMount.getWorldPosition = original; }
            const rect = (el) => {
              const r = el.getBoundingClientRect(); const style = getComputedStyle(el);
              return { left: r.left, right: r.right, top: r.top, bottom: r.bottom,
                visible: style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0,
                text: el.textContent.trim(), className: el.className };
            };
            const rail = document.querySelector('.hud-driver-power.on');
            if (!rail) throw new Error('near-boat HUD did not become active');
            const shown = [...rail.querySelectorAll('.hud-driver-rail.on, .hud-driver-stock.on, .hud-driver-label')]
              .filter((el) => el.classList.contains('on') || el.textContent.trim()).map(rect).filter((el) => el.visible);
            const buttons = [...document.querySelectorAll('[data-mobile-action]')].map(rect);
            const prompt = document.querySelector('.hud-flight-prompt.on');
            const warning = document.querySelector('.hud-wrongway.on');
            return { rail: rect(rail), shown, buttons, prompt: prompt ? rect(prompt) : null,
              warning: warning ? rect(warning) : null };
          }, { x, y });
          assert.ok(state.rail.visible && state.shown.length, `${scenario}: visible rail missing`);
          const flight = state.buttons.find((button) => button.text.includes('FLIGHT') || button.text.includes('续航'))
            ?? state.buttons.at(-1);
          assert.equal(overlaps(state.rail, flight), false,
            `${scenario} safe=${safeBottom} rider=${x},${y}: rail box overlaps flight: ${JSON.stringify(state)}`);
          for (const item of state.shown) for (const button of state.buttons) {
            assert.equal(overlaps(item, button), false,
              `${scenario} safe=${safeBottom} rider=${x},${y}: visible rail content overlaps button: ${JSON.stringify({ item, button })}`);
          }
          if (state.warning?.visible && state.prompt?.visible) {
            assert.equal(overlaps(state.warning, state.prompt), false, 'warning overlaps launch/extension prompt');
            assert.equal(overlaps(state.prompt, state.rail), false, 'prompt overlaps near-boat HUD');
            for (const button of state.buttons) assert.equal(overlaps(state.prompt, button), false, 'prompt overlaps a control');
          }
          result.samples++;
        }
        if (scenario === 'flight-extension-spool') {
          // The warning animation must stay clear in every pulse frame; after
          // the warning leaves, the prompt returns to its usual top position.
          for (const fraction of [0, 0.25, 0.5, 0.75, 0.999]) {
            const boxes = await page.evaluate((value) => {
              const warning = document.querySelector('.hud-wrongway.on');
              for (const animation of warning.getAnimations()) {
                animation.pause(); animation.currentTime = Number(animation.effect.getTiming().duration) * value;
              }
              const rect = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
              return { warning: rect(warning), prompt: rect(document.querySelector('.hud-flight-prompt.on')),
                rail: rect(document.querySelector('.hud-driver-power.on')), flight: rect(document.querySelector('[data-mobile-action="flight"]')) };
            }, fraction);
            assert.equal(overlaps(boxes.warning, boxes.prompt), false, 'warning animation overlaps prompt');
            assert.equal(overlaps(boxes.prompt, boxes.rail), false, 'warning-state prompt overlaps rail');
            assert.equal(overlaps(boxes.prompt, boxes.flight), false, 'warning-state prompt overlaps flight target');
          }
          const restored = await page.evaluate(() => {
            const warning = document.querySelector('.hud-wrongway.on');
            const prompt = document.querySelector('.hud-flight-prompt.on');
            const before = prompt.getBoundingClientRect().top;
            warning.classList.remove('on'); const after = prompt.getBoundingClientRect().top;
            warning.classList.add('on'); return { before, after };
          });
          assert.ok(restored.before - restored.after >= 25, `prompt did not recover after warning: ${JSON.stringify(restored)}`);
          // With the two shared variables absent, the standalone HUD CSS must
          // still calculate the same cap instead of invalidating top to auto.
          const fallback = await page.evaluate(() => {
            const hud = document.querySelector('.hud'); const rail = document.querySelector('.hud-driver-power.on');
            const oldY = rail.style.getPropertyValue('--driver-power-y'); rail.style.setProperty('--driver-power-y', '999px');
            const before = rail.getBoundingClientRect().top;
            hud.style.setProperty('--portrait-control-bottom', 'initial'); hud.style.setProperty('--portrait-action-height', 'initial');
            const after = rail.getBoundingClientRect().top;
            hud.style.removeProperty('--portrait-control-bottom'); hud.style.removeProperty('--portrait-action-height');
            rail.style.setProperty('--driver-power-y', oldY); return { before, after };
          });
          assert.ok(Number.isFinite(fallback.after) && Math.abs(fallback.before - fallback.after) < 1,
            `standalone rail fallback changed its cap: ${JSON.stringify(fallback)}`);
        }
      }
    }
    await page.evaluate(() => window.__portraitRailProbe.restore());
    assert.deepEqual(pageErrors, []); result.status = 'passed';
    result.checks.push('144-total-projected-rider-boundaries-across-two-viewports', 'visible-rails-labels-and-whole-box-clear-of-controls',
      'warning-animation-prompt-rail-control-clearance-and-restoration', 'missing-custom-property-fallback');
  } catch (error) {
    result.status = 'failed'; result.error = error.stack || String(error);
    await page.screenshot({ path: path.join(out, `${width}x${height}-failure.png`) }).catch(() => {});
  } finally { result.pageErrors = pageErrors; await context.close(); }
  console.log(`${result.label}: ${result.status}${result.error ? `\n${result.error}` : ''}`);
}

mkdirSync(out, { recursive: true });
const server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), '--port', String(port), '--strictPort'],
  { cwd: root, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, CHOKIDAR_USEPOLLING: '1' } });
server.stderr.on('data', (data) => appendFileSync(path.join(out, 'vite.log'), data));
let browser;
try {
  await waitForServer();
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}),
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-gpu-sandbox'] });
  results.browser = browser.version();
  for (const [width, height] of [[320, 568], [360, 640]]) await viewportCase(browser, width, height);
  if (results.cases.some((value) => value.status !== 'passed')) process.exitCode = 1;
} catch (error) { results.error = error.stack || String(error); process.exitCode = 1; }
finally {
  if (browser) await browser.close(); server.kill();
  writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  console.log(`Portrait control evidence: ${out}`);
}
