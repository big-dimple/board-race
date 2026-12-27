/** Real off-course result flow, isolated Chromium profile. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const port = Number(process.env.FAILURE_REVIEW_PORT || 5230);
const base = `http://127.0.0.1:${port}`;
const out = 'shots/failure-review-regression';
mkdirSync(out, { recursive: true });
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { stdio: 'ignore', windowsHide: true });
const browserPath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const report = { cases: [], limitations: [
  'Chromium touch emulation is not a physical phone or iOS Safari.',
  'The harness stages the boat beyond the boundary; the real 15-second race failure and result flows execute normally.',
  'Only the legacy-no-guide case instruments the lesson entry flag; current production entries request the honor wall.',
] };
let browser;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function installPad() {
  const pad = { id: 'Review regression pad', index: 0, connected: true, mapping: 'standard', timestamp: 0,
    axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })), vibrationActuator: null };
  Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [pad] });
  window.__setReviewPad = (pressed) => { pad.buttons[8].pressed = pressed; pad.buttons[8].value = pressed ? 1 : 0; pad.timestamp++; };
}

async function runCase(action) {
  const context = await browser.newContext({ viewport: { width: 320, height: 568 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  const page = await context.newPage(); page.setDefaultTimeout(30000);
  const row = { action, errors: [] }; report.cases.push(row);
  page.on('pageerror', (error) => row.errors.push(error.message));
  try {
    if (action === 'gamepad') await page.addInitScript(installPad);
    if (action === 'legacy-no-guide') {
      // Exercise the retained no-honors branch without altering application code.
      await page.route('**/src/main.ts*', async (route) => {
        const response = await route.fetch(); let source = await response.text();
        const start = source.indexOf('function completeHighlightVideo()');
        const call = source.indexOf('startRetryLesson(true)', start);
        assert.ok(start >= 0 && call >= 0, 'legacy test instrumentation anchor missing');
        source = source.slice(0, call) + source.slice(call).replace('startRetryLesson(true)', 'startRetryLesson(false)');
        await route.fulfill({ response, body: source });
      });
    }
    await page.goto(`${base}/?harness=1&mobile=1`, { waitUntil: 'load', timeout: 90000 });
    await page.waitForFunction(() => window.__harness?.ready, null, { timeout: 90000 });
    await page.locator('.driver-select-go').tap();
    await page.waitForFunction(() => window.__harness.mobileStatus().activation === 'ready');
    row.failure = await page.evaluate(async () => {
      const { Loop } = await import('/src/core/loop.ts');
      const original = Loop.prototype.start; let active;
      Loop.prototype.start = function (...args) { active = this; return original.apply(this, args); };
      try {
        window.__harness.scenario('start'); active?.stop();
        const failure = window.__harness.offCourseRecoveryCase();
        for (let i = 0; i < 24 && !document.querySelector('.highlight-video-overlay.on'); i++) window.__harness.advance(0.25);
        window.__harness.render(); return failure;
      } finally { Loop.prototype.start = original; }
    });
    assert.equal(row.failure.phase, 'defeated'); assert.equal(row.failure.reason, 'off_course');
    assert.ok(row.failure.failureAfterS >= 15 && row.failure.failureAfterS <= 15 + 1 / 60);
    await page.locator('.highlight-video-overlay.on').waitFor();
    await page.locator('.highlight-btn-play').tap();
    await page.locator('.highlight-btn-continue').tap();
    await page.locator('.hud-retry-lesson.on').waitFor();
    await page.evaluate(() => { window.__harness.advance(1.3); window.__harness.render(); });
    row.metric = await page.locator('.hud-lesson-metric').textContent();
    row.routeBest = await page.evaluate(() => JSON.parse(localStorage.getItem('board-race:challenge:v9')).bestRouteProgress);
    assert.ok(row.routeBest > 0, 'The first off-course run should still save route progress');
    assert.match(row.metric, /BEST 0/);
    assert.doesNotMatch(row.metric, /NEW BEST/, 'Route progress alone is not a flight record');
    row.warning = await page.locator('.hud-wrongway').evaluate((el) => {
      const style = getComputedStyle(el); return { active: el.classList.contains('on'), visibility: style.visibility, animation: style.animationName };
    });
    assert.equal(row.warning.active, true); assert.equal(row.warning.visibility, 'hidden'); assert.equal(row.warning.animation, 'none');
    await page.screenshot({ path: `${out}/${action}-review.png` });
    if (action === 'view-honors') await page.locator('.hud-lesson-continue').tap();
    else if (action === 'escape') await page.keyboard.press('Escape');
    else if (action === 'gamepad') await page.evaluate(() => window.__setReviewPad(true));
    else await page.locator('.hud-lesson-disable').tap();
    row.firstFrame = await page.evaluate(() => {
      window.__harness.advance(1 / 60);
      return { honor: Boolean(document.querySelector('.honor-review.on')), audio: window.__harness.audioState().scene, phase: window.__harness.playerState().phase };
    });
    if (action === 'gamepad') await page.evaluate(() => window.__setReviewPad(false));
    row.after = await page.evaluate(() => {
      window.__harness.advance(0.2); window.__harness.render();
      const saved = JSON.parse(localStorage.getItem('board-race:challenge:v9') || '{}');
      return { honor: Boolean(document.querySelector('.honor-review.on')), ready: Boolean(document.querySelector('.driver-select.on')),
        audio: window.__harness.audioState().scene, phase: window.__harness.playerState().phase,
        score: saved.honorScore, clean: saved.honors?.['clean.run'], coach: saved.coach?.status };
    });
    if (action === 'legacy-no-guide') {
      assert.deepEqual(row.firstFrame, { honor: false, audio: 'ready', phase: 'ready' });
      assert.equal(row.after.ready, true); assert.equal(row.after.honor, false); assert.equal(row.after.coach, 'disabled');
    } else {
      assert.deepEqual(row.firstFrame, { honor: true, audio: 'lesson', phase: 'defeated' });
      assert.equal(row.after.honor, true); assert.equal(row.after.audio, 'lesson');
      assert.equal(row.after.score, 150); assert.equal(row.after.clean, 1);
      assert.equal(row.after.coach, action === 'view-honors' ? 'active' : 'disabled');
    }
    if (action === 'no-guide') {
      await page.evaluate(() => { window.__harness.scenario('launch-doomed'); window.__harness.render(); });
      await page.waitForTimeout(350);
      row.racingWarning = await page.locator('.hud-wrongway.on').evaluate((el) => {
        const style = getComputedStyle(el); return { visibility: style.visibility, opacity: Number(style.opacity), animation: style.animationName };
      });
      assert.equal(row.racingWarning.visibility, 'visible'); assert.ok(row.racingWarning.opacity > 0);
      assert.notEqual(row.racingWarning.animation, 'none');
      await page.screenshot({ path: `${out}/racing-warning.png` });
    }
    assert.deepEqual(row.errors, []); console.log(`${action}: passed`);
  } finally { await context.close(); }
}

try {
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(base)).ok) break; } catch { /* server is starting */ }
    if (attempt === 99) throw new Error('Vite did not start');
    await sleep(250);
  }
  browser = await chromium.launch({ ...(browserPath ? { executablePath: browserPath } : {}), headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-gpu-sandbox'] });
  report.browser = browser.version();
  for (const action of ['no-guide', 'view-honors', 'legacy-no-guide', 'escape', 'gamepad']) await runCase(action);
} catch (error) { report.error = error.stack; process.exitCode = 1; console.error(error); }
finally {
  if (browser) await browser.close();
  server.kill(); writeFileSync(`${out}/results.json`, JSON.stringify(report, null, 2));
  console.log(`Stopped own Vite PID ${server.pid}`);
}
