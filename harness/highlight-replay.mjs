/** Actual replay presentation and input regression, one isolated browser. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const port = Number(process.env.HIGHLIGHT_REPLAY_PORT || 5230);
const base = `http://127.0.0.1:${port}`;
const out = 'shots/highlight-replay-regression';
mkdirSync(out, { recursive: true });
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { stdio: 'ignore', windowsHide: true });
const browserPath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const report = { cases: [], limitations: [
  'Chromium touch emulation is not a physical phone or iOS Safari.',
  'The harness advances the real replay and race fixed-step loop; the failure test stages the boat beyond the course boundary.',
] };
let browser;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function state(page, seconds = 0) {
  return page.evaluate((dt) => {
    if (dt) window.__harness.advance(dt);
    window.__harness.render();
    const slider = document.querySelector('.highlight-scrubber-track');
    return { on: Boolean(document.querySelector('.highlight-video-overlay.on')),
      time: document.querySelector('.highlight-time-display').textContent,
      progress: Number(slider.getAttribute('aria-valuenow')),
      button: document.querySelector('.highlight-btn-play').textContent };
  }, seconds);
}

async function setup(page, mobile) {
  await page.goto(`${base}/?harness=1${mobile ? '&mobile=1' : ''}`, { waitUntil: 'load', timeout: 90000 });
  await page.waitForFunction(() => window.__harness?.ready, null, { timeout: 90000 });
  if (mobile) {
    await page.locator('.driver-select-go').tap();
    await page.waitForFunction(() => window.__harness.mobileStatus().activation === 'ready');
  }
  await page.evaluate(async () => {
    const { Loop } = await import('/src/core/loop.ts');
    const original = Loop.prototype.start; let active;
    Loop.prototype.start = function (...args) { active = this; return original.apply(this, args); };
    try {
      window.__harness.scenario('start'); active?.stop(); window.__harness.advance(3);
      window.__harness.playHighlightReplay(); window.__harness.advance(0.2); window.__harness.render();
    } finally { Loop.prototype.start = original; }
  });
  await page.locator('.highlight-video-overlay.on').waitFor();
  assert.match(await page.locator('.highlight-btn-continue').innerText(), /失败回顾/);
  assert.doesNotMatch(await page.locator('.highlight-stunt-banner').textContent(), /穿云过门|穿透光门|穿过光门/);
}

async function mobileCase(browser, width, height) {
  const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true });
  const page = await context.newPage(); page.setDefaultTimeout(30000);
  const row = { width, height, errors: [] }; report.cases.push(row);
  page.on('pageerror', (error) => row.errors.push(error.message));
  try {
    await setup(page, true);
    await page.evaluate(() => {
      window.__replayEvents = [];
      for (const type of ['pointerdown', 'pointerup', 'click']) {
        document.addEventListener(type, (event) => {
          const target = event.target;
          if (target instanceof Element && (target.closest('.highlight-scrubber-track') || target.closest('.highlight-btn-play'))) {
            window.__replayEvents.push({ type, target: target.className, pointerId: event.pointerId, pointerType: event.pointerType, time: performance.now() });
          }
        }, true);
      }
    });
    const track = await page.locator('.highlight-scrubber-track').boundingBox();
    const play = await page.locator('.highlight-btn-play').boundingBox();
    const cdp = await context.newCDPSession(page);
    const x = (fraction) => track.x + track.width * fraction, y = track.y + track.height / 2;
    const start = (px, py = y) => cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 1, x: px, y: py }] });
    const move = (px) => cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ id: 1, x: px, y }] });
    const end = () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

    await start(x(0.15)); await move(x(0.85));
    row.held = await state(page, 0.1);
    assert.ok(row.held.on && Math.abs(row.held.progress - 85) < 0.5 && row.held.button === '▶');
    await end(); row.released = await state(page, 0.2);
    assert.ok(row.released.on && row.released.progress > row.held.progress && row.released.button === '❚❚');

    // A fast follow-up uses native browser touch and its native click; no click is synthesized by this test.
    await sleep(50);
    await start(play.x + play.width / 2, play.y + play.height / 2); await end();
    await page.waitForFunction(() => document.querySelector('.highlight-btn-play').textContent === '▶', null, { timeout: 3000 });
    row.rapidEvents = await page.evaluate(() => window.__replayEvents);
    assert.ok(row.rapidEvents.some((event) => event.type === 'click' && event.target === 'highlight-btn-play'));
    const trackUp = row.rapidEvents.find((event) => event.type === 'pointerup' && event.target === 'highlight-scrubber-track');
    const playDown = row.rapidEvents.find((event) => event.type === 'pointerdown' && event.target === 'highlight-btn-play');
    row.rapidGapMs = playDown.time - trackUp.time;
    assert.ok(row.rapidGapMs >= 0 && row.rapidGapMs < 500, `follow-up was not rapid: ${row.rapidGapMs}ms`);

    await start(x(0.5)); await move(x(1) + 5); await end();
    row.endpoint = await state(page, 0.2);
    assert.ok(row.endpoint.on && row.endpoint.progress === 100 && row.endpoint.button === '▶');
    await start(x(0.9)); await move(x(0.4)); await end();
    row.back = await state(page, 0.2);
    assert.ok(row.back.on && Math.abs(row.back.progress - 40) < 0.5 && row.back.button === '▶');

    await page.locator('.highlight-btn-play').tap();
    await page.waitForFunction(() => document.querySelector('.highlight-btn-play').textContent === '❚❚');
    await start(x(0.2)); await move(x(0.5));
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    row.cancel1 = await state(page, 0.2); row.cancel2 = await state(page, 0.2);
    assert.ok(row.cancel1.on && row.cancel1.button === '❚❚' && row.cancel2.progress > row.cancel1.progress,
      'cancellation must release the pointer and restore prior playback');

    await start(x(0.2)); await move(x(0.5));
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    row.blur1 = await state(page, 0.2); row.blur2 = await state(page, 0.2);
    assert.ok(row.blur1.on && row.blur1.button === '❚❚' && row.blur2.progress > row.blur1.progress,
      'blur must end the scrub and restore prior playback');
    await end();

    await start(x(0.2)); await move(x(0.5));
    const pointerId = await page.evaluate(() => [...window.__replayEvents].reverse().find((event) =>
      event.type === 'pointerdown' && String(event.target).includes('highlight-scrubber')).pointerId);
    await page.locator('.highlight-scrubber-track').evaluate((element, id) => element.releasePointerCapture(id), pointerId);
    // Chromium processes pending capture changes before the next pointer event.
    await move(x(0.55));
    row.lostCapture1 = await state(page, 0.2); row.lostCapture2 = await state(page, 0.2);
    assert.ok(row.lostCapture1.on && row.lostCapture1.button === '❚❚' && row.lostCapture2.progress > row.lostCapture1.progress,
      'lost pointer capture must end the scrub and restore prior playback');
    await end();

    await start(x(0.2)); await move(x(0.5));
    // A native mouse click is a lifecycle trigger while touch remains down.
    await page.locator('.highlight-btn-continue').click();
    assert.equal((await state(page)).on, false);
    await move(x(0.8)); await end();
    await page.evaluate(() => { window.__harness.playHighlightReplay(); window.__harness.advance(0.1); window.__harness.render(); });
    row.reopened = await state(page);
    assert.ok(row.reopened.on && row.reopened.progress < 5, 'hidden replay kept stale pointer state');
    await page.screenshot({ path: `${out}/${width}x${height}.png` });
    assert.deepEqual(row.errors, []); console.log(`${width}x${height} touch: passed`);
  } finally { await context.close(); }
}

async function keyboardCase(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage(); const row = { width: 1280, height: 720, errors: [] }; report.cases.push(row);
  page.on('pageerror', (error) => row.errors.push(error.message));
  try {
    await setup(page, false);
    await page.locator('.highlight-btn-play').focus(); await page.keyboard.press('Enter'); row.playEnter = await state(page, 0.1);
    assert.ok(row.playEnter.on && row.playEnter.button === '▶');
    await page.keyboard.press('Space'); row.playSpace = await state(page, 0.1);
    assert.ok(row.playSpace.on && row.playSpace.button === '❚❚');
    const slider = page.locator('.highlight-scrubber-track'); await slider.focus();
    const before = await state(page); await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Space'); await page.keyboard.press('Enter'); row.sliderKeys = await state(page, 0.1);
    assert.ok(row.sliderKeys.on && row.sliderKeys.progress > before.progress);
    await page.locator('.highlight-btn-restart').focus(); await page.keyboard.press('Space'); row.restart = await state(page, 0.1);
    assert.ok(row.restart.on && row.restart.progress < 5);
    await page.keyboard.press('r'); row.rKey = await state(page, 0.1);
    assert.ok(row.rKey.on && row.rKey.progress < 5);
    await slider.focus(); await page.keyboard.press('End'); row.end = await state(page, 0.2);
    assert.ok(row.end.on && row.end.progress === 100 && row.end.button === '▶');
    await page.keyboard.press('ArrowLeft'); row.back = await state(page, 0.2);
    assert.ok(row.back.on && row.back.progress < 100 && row.back.button === '▶');
    await page.screenshot({ path: `${out}/desktop-keyboard.png` });

    row.natural = await page.evaluate(() => {
      const failure = window.__harness.offCourseRecoveryCase();
      for (let i = 0; i < 30 && !document.querySelector('.highlight-video-overlay.on'); i++) window.__harness.advance(0.25);
      const replay = Boolean(document.querySelector('.highlight-video-overlay.on'));
      for (let i = 0; i < 60 && !document.querySelector('.hud-retry-lesson.on'); i++) window.__harness.advance(0.25);
      return { failure, replay, lesson: Boolean(document.querySelector('.hud-retry-lesson.on')) };
    });
    assert.equal(row.natural.failure.phase, 'defeated'); assert.equal(row.natural.replay, true); assert.equal(row.natural.lesson, true);
    assert.deepEqual(row.errors, []); console.log('desktop keyboard and natural finish: passed');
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
  await mobileCase(browser, 320, 568); await mobileCase(browser, 390, 844); await keyboardCase(browser);
} catch (error) { report.error = error.stack; process.exitCode = 1; console.error(error); }
finally {
  if (browser) await browser.close();
  server.kill(); writeFileSync(`${out}/results.json`, JSON.stringify(report, null, 2));
  console.log(`Stopped own Vite PID ${server.pid}`);
}
