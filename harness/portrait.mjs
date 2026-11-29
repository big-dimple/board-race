/** Real Chromium portrait regression. Evidence is ignored under shots/. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORTRAIT_PORT || 5207);
const base = `http://localhost:${port}/`;
const out = path.resolve(root, process.env.PORTRAIT_OUT || 'shots/portrait-evidence');
const executablePath = process.env.CHROME_PATH || [
  '/usr/bin/google-chrome',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const matrix = [[320, 568], [360, 640], [390, 844], [430, 932]];
const results = { startedAt: new Date().toISOString(), browser: '', cases: [], limitations: [
  'Chromium mobile emulation is not physical iOS/Android hardware.',
  'SwiftShader validates WebGL rendering, not mobile GPU performance or thermal behavior.',
  'Safari browser chrome, sensor permissions, real fullscreen and OS interruptions require physical-device verification.',
] };
const action = (name) => `[data-mobile-action="${name}"]`;
const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

async function waitForServer() {
  for (let n = 0; n < 80; n++) {
    try { if ((await fetch(base)).ok) return; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('portrait dev server did not start');
}
async function box(page, selector) {
  return page.locator(selector).evaluate((el) => {
    const r = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height,
      visible: style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0,
      hit: hit === el || el.contains(hit), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
  });
}
async function target(page, selector, insets = { top: 0, right: 0, bottom: 0, left: 0 }) {
  const b = await box(page, selector); const v = page.viewportSize();
  assert.ok(b.visible && b.hit, `${selector} is not reachable: ${JSON.stringify(b)}`);
  assert.ok(b.width >= 44 && b.height >= 44, `${selector} touch target below 44px: ${JSON.stringify(b)}`);
  assert.ok(b.left >= insets.left - 1 && b.top >= insets.top - 1 &&
    b.right <= v.width - insets.right + 1 && b.bottom <= v.height - insets.bottom + 1,
  `${selector} outside safe viewport: ${JSON.stringify({ b, v, insets })}`);
  return b;
}
// Verify the actual hit areas, not only the visible circles: the bottom row
// must clear both the phone edge and its safe inset, without riding too high.
async function portraitControls(page, insets = { top: 0, right: 0, bottom: 0, left: 0 }) {
  const bounds = {};
  for (const name of ['left', 'right', 'drift', 'flight']) bounds[name] = await target(page, action(name), insets);
  for (const [i, a] of Object.keys(bounds).entries()) for (const b of Object.keys(bounds).slice(i + 1)) {
    assert.equal(overlaps(bounds[a], bounds[b]), false, `${a}/${b} hitboxes overlap`);
  }
  const height = page.viewportSize().height;
  for (const name of ['left', 'right', 'drift']) {
    const clearance = height - insets.bottom - bounds[name].bottom;
    assert.ok(clearance >= 50 && clearance <= 110,
      `${name} clearance from safe bottom must be 50–110px: ${clearance}`);
  }
  const stackOffset = bounds.drift.bottom - bounds.flight.bottom;
  assert.ok(stackOffset >= 88 && stackOffset <= 104,
    `flight must remain above drift with a clear thumb target: ${stackOffset}`);
  return bounds;
}
async function gritChecks(page, insets, shot) {
  await page.evaluate(() => {
    const el = document.querySelector('.hud-grit');
    el.classList.remove('on', 'settled'); void el.offsetWidth; el.classList.add('on');
  });
  const frames = [];
  for (const time of [0, 120, 240, 300, 400, 500, 600, 700, 800, 900, 1000, 1200, 1400, 1700, 2400, 2800]) {
    await page.evaluate(async (ms) => {
      for (const animation of document.querySelector('.hud-grit').getAnimations({ subtree: true })) {
        animation.pause(); animation.currentTime = ms;
      }
      await new Promise(requestAnimationFrame);
    }, time);
    const state = await page.evaluate(() => {
      const rect = (el) => {
        const r = el.getBoundingClientRect(); const style = getComputedStyle(el);
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom,
          opacity: Number(style.opacity), visibility: style.visibility, text: el.textContent.trim() };
      };
      return { card: rect(document.querySelector('.hud-grit-card')),
        text: [...document.querySelectorAll('.hud-grit-kicker-main, .hud-grit-kicker-sub, .hud-grit-char, .hud-grit-seal')].map(rect) };
    });
    const buttons = await portraitControls(page, insets);
    for (const [name, button] of Object.entries(buttons)) {
      assert.equal(overlaps(state.card, button), false, `grit card overlaps ${name} at ${time}ms`);
      for (const text of state.text.filter((value) => value.opacity > 0.01 && value.visibility !== 'hidden')) {
        assert.equal(overlaps(text, button), false, `grit text overlaps ${name} at ${time}ms: ${JSON.stringify(text)}`);
      }
    }
    const viewport = page.viewportSize();
    for (const text of state.text.filter((value) => value.opacity > 0.01 && value.visibility !== 'hidden')) {
      assert.ok(text.left >= insets.left - 1 && text.right <= viewport.width - insets.right + 1 &&
        text.top >= insets.top - 1 && text.bottom <= viewport.height - insets.bottom + 1,
      `grit text exceeds safe viewport at ${time}ms: ${JSON.stringify(text)}`);
    }
    frames.push({ time, ...state });
    if ([500, 900, 1700].includes(time)) await shot(`grit-${insets.bottom ? 'safe-' : ''}${time}ms`);
  }
  assert.deepEqual(frames.at(-1).text.map((value) => value.text), ['撞柱', '大难不死', '身', '残', '志', '坚', '命硬']);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => {
    const el = document.querySelector('.hud-grit'); el.classList.remove('on'); void el.offsetWidth; el.classList.add('on');
  });
  const names = await page.locator('.hud-grit, .hud-grit-card, .hud-grit-char, .hud-grit-seal')
    .evaluateAll((nodes) => nodes.map((el) => getComputedStyle(el).animationName));
  assert.ok(names.every((name) => name === 'none'), `grit ignores reduced motion: ${names}`);
  await shot(`grit-${insets.bottom ? 'safe-' : ''}reduced-motion`);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => document.querySelector('.hud-grit').classList.remove('on', 'settled'));
  return frames;
}
async function renderEvidence(page) {
  const data = await page.evaluate(() => {
    window.__harness.render();
    const source = document.querySelector('#app > canvas');
    const gl = source.getContext('webgl2');
    const sample = document.createElement('canvas'); sample.width = 64; sample.height = 64;
    const ctx = sample.getContext('2d', { willReadFrequently: true }); ctx.drawImage(source, 0, 0, 64, 64);
    const pixels = ctx.getImageData(0, 0, 64, 64).data;
    let low = 255, high = 0, opaque = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const luma = (pixels[i] * 3 + pixels[i + 1] * 6 + pixels[i + 2]) / 10;
      low = Math.min(low, luma); high = Math.max(high, luma); if (pixels[i + 3] > 240) opaque++;
    }
    return { webgl2: !!gl, width: source.clientWidth, height: source.clientHeight,
      lumaRange: high - low, opaque, stats: window.__harness.stats(),
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
      mobile: window.__harness.mobileStatus() };
  });
  assert.ok(data.webgl2 && data.lumaRange > 12 && data.opaque > 3500 && Number(data.stats.calls) > 0,
    `blank/non-WebGL scene: ${JSON.stringify(data)}`);
  assert.deepEqual([data.width, data.height], [page.viewportSize().width, page.viewportSize().height]);
  assert.equal(data.horizontalOverflow, false, 'horizontal document overflow');
  return data;
}
async function stage(page, scenario) {
  // Freeze only the deterministic harness pump. Manual advance() and real DOM input
  // continue to work; realStart() below separately tests the uninterrupted live loop.
  await page.evaluate(async (name) => {
    for (const el of document.querySelectorAll('.hud-impact-copy')) {
      for (const animation of el.getAnimations()) if (animation.playState === 'paused') animation.play();
    }
    const { Loop } = await import('/src/core/loop.ts');
    const original = Loop.prototype.start; let active;
    Loop.prototype.start = function (...args) { active = this; return original.apply(this, args); };
    try { window.__harness.scenario(name); active?.stop(); window.__harness.render(); }
    finally { Loop.prototype.start = original; }
  }, scenario);
  await page.waitForTimeout(150);
}
async function touchChecks(page, cdp) {
  // Observe the real adapter output without changing input or simulation behavior.
  await page.evaluate(async () => {
    const { MobileControls } = await import('/src/core/mobileControls.ts');
    const original = MobileControls.prototype.read;
    window.__portraitInputProbe = { last: null, flightEdges: 0 };
    MobileControls.prototype.read = function (...args) {
      const value = original.apply(this, args);
      window.__portraitInputProbe.last = { ...value };
      if (value.flightTrigger) window.__portraitInputProbe.flightEdges++;
      return value;
    };
    window.__restorePortraitInputProbe = () => { MobileControls.prototype.read = original; };
  });
  const input = () => page.evaluate(() => {
    window.__harness.advance(0.1);
    return window.__portraitInputProbe;
  });
  const bounds = await portraitControls(page);
  const point = (name, id) => ({ id, x: (bounds[name].left + bounds[name].right) / 2,
    y: (bounds[name].top + bounds[name].bottom) / 2, radiusX: 2, radiusY: 2, force: 1 });
  const held = () => page.evaluate(() => [...document.querySelectorAll('[data-mobile-action].held')]
    .map((el) => el.dataset.mobileAction).sort());
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point('left', 1)] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point('left', 1), point('drift', 2)] });
  assert.deepEqual(await held(), ['drift', 'left'], 'concurrent steering/drift did not hold independently');
  const combined = await input();
  assert.ok(combined.last.steer < 0 && (combined.last.drift || combined.last.airBrake), 'held controls did not reach BoatInput');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [point('drift', 2)] });
  assert.deepEqual(await held(), ['left'], 'releasing drift also released steering');
  const releasedDrift = await input();
  assert.ok(releasedDrift.last.steer < 0 && !releasedDrift.last.drift && !releasedDrift.last.airBrake, 'release did not reach BoatInput');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  assert.deepEqual(await held(), [], 'touch cancellation left a held control');
  const canceled = await input();
  assert.equal(canceled.last.steer, 0, 'cancellation left steering input');
  const edgesBefore = canceled.flightEdges;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point('right', 3), point('flight', 4)] });
  assert.deepEqual(await held(), ['flight', 'right'], 'concurrent steering/flight did not hold');
  const flying = await input();
  assert.ok(flying.last.steer > 0, 'right touch did not reach BoatInput');
  assert.equal(flying.flightEdges - edgesBefore, 1, 'held flight must produce exactly one input edge');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  assert.deepEqual(await held(), [], 'touch release left held controls');
  // Explicitly cover WebViews that reject pointer capture, independently of CDP touch delivery.
  const release = await page.evaluate(() => {
    const drift = document.querySelector('[data-mobile-action="drift"]');
    drift.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 771, pointerType: 'touch' }));
    const down = drift.classList.contains('held');
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 771, pointerType: 'touch' }));
    return { down, released: !drift.classList.contains('held') };
  });
  assert.deepEqual(release, { down: true, released: true });
  await page.evaluate(() => window.__restorePortraitInputProbe());
  return bounds;
}
async function testViewport(browser, width, height) {
  const label = `${width}x${height}`;
  const result = { label, checks: [], screenshots: [] };
  results.cases.push(result);
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 3,
    isMobile: true, hasTouch: true, reducedMotion: 'no-preference' });
  const page = await context.newPage(); page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  const cdp = await context.newCDPSession(page);
  const shot = async (name) => {
    const file = `${label}-${name}.png`; await page.screenshot({ path: path.join(out, file) }); result.screenshots.push(file);
  };
  try {
    await page.goto(`${base}?harness=1&mobile=1`, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction(() => window.__harness?.ready, null, { timeout: 60000 });
    await target(page, '.driver-select-go');
    await target(page, '.driver-switch-next'); await target(page, '.driver-switch-previous');
    const first = await page.locator('.driver-name').textContent();
    await page.locator('.driver-switch-next').tap();
    await page.waitForFunction((name) => document.querySelector('.driver-name').textContent !== name, first);
    await page.locator('.driver-switch-previous').tap();
    await page.waitForFunction((name) => document.querySelector('.driver-name').textContent === name, first);
    result.checks.push('selector-navigation-and-44px-targets'); await shot('ready');
    await page.locator('.driver-select-go').tap();
    await page.waitForFunction(() => window.__harness.mobileStatus().activation === 'ready');
    result.checks.push('portrait-GO-activation');
    await stage(page, 'start');
    await page.waitForFunction(() => window.__harness.mobileStatus().controlPhase === 'racing');
    result.render = await renderEvidence(page);
    result.statusReadouts = await page.evaluate(() => ['.hud-lap-val', '.hud-pos-num'].map((selector) => {
      const el = document.querySelector(selector); const r = el.getBoundingClientRect();
      const range = document.createRange(); range.selectNodeContents(el); const text = range.getBoundingClientRect();
      return { selector, text: el.textContent, lines: range.getClientRects().length,
        left: r.left, right: r.right, top: r.top, bottom: r.bottom,
        textLeft: text.left, textRight: text.right, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
    }));
    for (const value of result.statusReadouts) assert.ok(value.lines === 1 && value.scrollWidth <= value.clientWidth + 1 &&
      value.textLeft >= value.left - 1 && value.textRight <= value.right + 1,
      `status readout wraps or overflows: ${JSON.stringify(value)}`);
    assert.equal(overlaps(...result.statusReadouts), false, 'flight and rank readouts overlap');
    result.checks.push('status-readouts-single-line-no-overflow-or-overlap'); await shot('start');
    result.hitboxes = await touchChecks(page, cdp); result.checks.push('real-multitouch-release-cancel-hitboxes', 'BoatInput-steering-drift-single-flight-edge');
    if (width === 320) {
      const noInsets = { top: 0, right: 0, bottom: 0, left: 0 };
      result.gritFrames = await gritChecks(page, noInsets, shot);
      await page.evaluate(() => document.querySelector('.hud-grit').classList.add('on', 'settled'));
      await touchChecks(page, cdp);
      await page.evaluate(() => document.querySelector('.hud-grit').classList.remove('on', 'settled'));
      result.checks.push('grit-animation-text-clear-of-controls', 'grit-visible-real-multitouch');
    }
    for (const [w, h] of [[height, width], [width, height]]) {
      await page.locator(action('drift')).dispatchEvent('pointerdown', { pointerId: 881, pointerType: 'touch', bubbles: true, cancelable: true });
      assert.equal(await page.locator(`${action('drift')}.held`).count(), 1, 'pre-rotation press not held');
      await page.setViewportSize({ width: w, height: h });
      await page.waitForFunction(({ w, h }) => {
        const canvas = document.querySelector('#app > canvas');
        return canvas?.clientWidth === w && canvas?.clientHeight === h;
      }, { w, h }, { timeout: 10000 });
      assert.equal(await page.locator('[data-mobile-action].held').count(), 0, 'rotation left held pointers');
      await page.evaluate(() => window.__harness.advance(1 / 60));
      await renderEvidence(page);
      assert.equal((await page.evaluate(() => window.__harness.mobileStatus())).activation, 'ready');
      await target(page, action('drift')); await target(page, action('flight'));
    }
    result.checks.push('portrait-landscape-portrait-resize'); await shot('rotated-back');
    if (width === 390) {
      // A viewport resize approximates browser chrome opening and closing; it
      // cannot exercise a real phone browser's address bar or system gestures.
      result.dynamicViewport = [];
      for (const visibleHeight of [height - 60, height]) {
        await page.setViewportSize({ width, height: visibleHeight });
        await page.waitForFunction(({ w, h }) => innerWidth === w && innerHeight === h,
          { w: width, h: visibleHeight });
        const metrics = await page.evaluate(() => {
          const probe = document.createElement('div');
          probe.style.cssText = 'position:fixed;height:100dvh;visibility:hidden;pointer-events:none';
          document.body.appendChild(probe);
          const data = { supportsDvh: CSS.supports('height', '100dvh'),
            cssDvh: probe.getBoundingClientRect().height, visualHeight: visualViewport.height };
          probe.remove(); return data;
        });
        const hitboxes = await portraitControls(page);
        if (metrics.supportsDvh) {
          assert.ok(Math.abs(metrics.cssDvh - metrics.visualHeight) < 1,
            `dvh did not follow the emulated visual viewport: ${JSON.stringify(metrics)}`);
          const expectedBottomGap = 14 + Math.min(60, Math.max(40, metrics.visualHeight * 0.07));
          const bottomGap = visibleHeight - hitboxes.drift.bottom;
          assert.ok(Math.abs(bottomGap - expectedBottomGap) < 1,
            `control lift did not follow the emulated visual viewport: ${bottomGap} / ${expectedBottomGap}`);
        }
        result.dynamicViewport.push({ visibleHeight, ...metrics, bottomGap: visibleHeight - hitboxes.drift.bottom });
      }
      result.checks.push('dynamic-visible-height-control-clearance');
    }
    // Chrome's safe-area override exercises env() insets rather than mocking CSS rules.
    const insets = { top: 24, right: 0, bottom: 34, left: 0 };
    try { await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets }); result.safeAreaSupported = true; }
    catch (error) { result.safeAreaSupported = false; result.safeAreaLimitation = error.message; }
    if (result.safeAreaSupported) {
      await page.waitForTimeout(100);
      result.safeAreaMeasured = await page.evaluate(() => {
        const probe = document.createElement('div');
        probe.style.cssText = 'position:fixed;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)';
        document.body.appendChild(probe);
        const style = getComputedStyle(probe);
        const value = { top: parseFloat(style.paddingTop), bottom: parseFloat(style.paddingBottom) };
        probe.remove(); return value;
      });
      assert.deepEqual(result.safeAreaMeasured, { top: 24, bottom: 34 }, 'browser safe-area override was ineffective');
      result.safeAreaHitboxes = await portraitControls(page, insets);
      for (const name of ['left', 'right', 'drift', 'flight']) {
        const shift = result.hitboxes[name].bottom - result.safeAreaHitboxes[name].bottom;
        assert.ok(Math.abs(shift - 30) < 1, `${name} did not move with the 34px safe inset: ${shift}`);
      }
      await shot('safe-area'); result.checks.push('emulated-24px-top-34px-bottom-safe-area', 'safe-area-adjusted-control-clearance');
      if (width === 320) {
        result.gritSafeFrames = await gritChecks(page, insets, shot);
        result.checks.push('safe-area-grit-animation-and-reduced-motion');
      }
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, right: 0, bottom: 0, left: 0 } });
    }
    if (width === 320 || width === 390) {
      await stage(page, 'flight-ready');
      await page.waitForFunction(() => {
        const el = document.querySelector('.hud-flight-prompt.on');
        return el && Number(getComputedStyle(el).opacity) > 0.5;
      });
      const prompt = await box(page, '.hud-flight-prompt.on');
      assert.ok(prompt.left >= 0 && prompt.right <= width && prompt.top >= 0 && prompt.bottom <= height,
        `flight prompt outside viewport: ${JSON.stringify(prompt)}`);
      for (const selector of ['.race-tower.on', ...['left', 'right', 'drift', 'flight'].map(action)]) {
        const obstacle = await box(page, selector);
        assert.equal(overlaps(prompt, obstacle), false, `flight prompt overlaps ${selector}: ${JSON.stringify({ prompt, obstacle })}`);
      }
      assert.ok(prompt.scrollWidth <= prompt.clientWidth + 1, `flight prompt text overflows: ${JSON.stringify(prompt)}`);
      const radios = await page.locator('.race-radio.on').evaluateAll((nodes) => nodes.map((el) => {
        const style = getComputedStyle(el); const r = el.getBoundingClientRect();
        return { visible: style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0.5 && r.width > 0 && r.height > 0,
          left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      }).filter((value) => value.visible));
      for (const radio of radios) assert.equal(overlaps(prompt, radio), false,
        `flight prompt overlaps visible radio: ${JSON.stringify({ prompt, radio })}`);
      result.flightReadyRadios = radios;
      await shot('flight-ready'); result.checks.push('flight-prompt-clear-of-ranking-radio-and-controls');
      await stage(page, 'launch-doomed');
      await page.evaluate(() => {
        for (const el of document.querySelectorAll('.hud-impact.on .hud-impact-copy')) {
          for (const animation of el.getAnimations()) { animation.pause(); animation.currentTime = 250; }
        }
      });
      result.warningAnimationFrames = await page.locator('.hud-wrongway.on').evaluate((el) => {
        const animations = el.getAnimations(); const frames = [];
        for (const fraction of [0, 0.25, 0.5, 0.75, 0.999]) {
          for (const animation of animations) {
            animation.pause(); animation.currentTime = Number(animation.effect.getTiming().duration) * fraction;
          }
          const r = el.getBoundingClientRect();
          frames.push({ fraction, left: r.left, right: r.right, top: r.top, bottom: r.bottom });
        }
        for (const animation of animations) animation.play();
        return frames;
      });
      for (const frame of result.warningAnimationFrames) assert.ok(frame.left >= -1 && frame.right <= width + 1 &&
        frame.top >= -1 && frame.bottom <= height + 1, `warning animation exceeds viewport: ${JSON.stringify(frame)}`);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      assert.equal(await page.locator('.hud-wrongway.on').evaluate((el) => getComputedStyle(el).animationName), 'none',
        'warning pulse ignores reduced motion');
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      const warning = await box(page, '.hud-wrongway.on');
      const launch = await box(page, '.hud-impact[data-kind="flight-launch"].on .hud-impact-copy');
      assert.ok(warning.visible && launch.visible, 'warning/launch fixture is not visible');
      assert.equal(overlaps(warning, launch), false, `flight warning overlaps launch feedback: ${JSON.stringify({ warning, launch })}`);
      assert.ok(warning.left >= -1 && warning.right <= width + 1 && warning.scrollWidth <= warning.clientWidth + 1,
        `flight warning text exceeds viewport: ${JSON.stringify(warning)}`);
      assert.ok(launch.left >= -1 && launch.right <= width + 1 && launch.scrollWidth <= launch.clientWidth + 1,
        `launch feedback text exceeds viewport: ${JSON.stringify(launch)}`);
      const launchTower = await page.locator('.race-tower[data-side="solo"] .race-tower-head, .race-tower[data-side="solo"] .race-tower-row').evaluateAll((nodes) => nodes.map((el) => {
        const style = getComputedStyle(el); const r = el.getBoundingClientRect();
        return { visible: style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0.5 && r.width > 0 && r.height > 0,
          left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      }).filter((value) => value.visible));
      for (const row of launchTower) assert.equal(overlaps(launch, row), false, 'launch feedback overlaps visible ranking content');
      const qualification = await box(page, '.hud-finallap');
      if (qualification.visible) {
        assert.equal(overlaps(qualification, warning), false, 'warning obscures qualification badge');
        assert.equal(overlaps(qualification, launch), false, 'launch feedback obscures qualification badge');
      }
      result.warningLaunch = { warning, launch, qualification, tower: launchTower };
      await shot('launch-doomed'); result.checks.push('warning-launch-feedback-ranking-readable');
      await page.evaluate(() => { window.__harness.advance(1); window.__harness.render(); });
      assert.equal(await page.locator('.hud-impact[data-kind="flight-launch"].on').count(), 0, 'launch feedback did not retire');
      const towerHead = await box(page, '.race-tower[data-side="solo"] .race-tower-head');
      assert.ok(towerHead.visible, 'ranking header did not return after feedback');
      result.qualificationRecoverySeconds = await page.evaluate(() => {
        for (let seconds = 0; seconds <= 15; seconds += 0.25) {
          if (!document.querySelector('.hud-wrongway.on')) return seconds;
          window.__harness.advance(0.25); window.__harness.render();
        }
        return null;
      });
      assert.notEqual(result.qualificationRecoverySeconds, null, 'real doomed-flight warning never cleared');
      assert.ok((await box(page, '.hud-finallap')).visible, 'qualification badge did not return after warning');
      result.checks.push('qualification-yields-to-warning-and-restores');
      // Airborne flight-focus intentionally hides rows; verify row restoration
      // in the next normal surface scene rather than invalidating that contract.
      await stage(page, 'start');
      const restoredRows = await page.locator('.race-tower[data-side="solo"] .race-tower-row').evaluateAll((nodes) => nodes.filter((el) => {
        const style = getComputedStyle(el); const r = el.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      }).length);
      assert.ok(restoredRows >= 2, 'ranking rows stayed hidden after returning to surface');
      result.checks.push('ranking-restores-after-transient-feedback'); await shot('feedback-retired');
      await stage(page, 'medal-ceremony');
      await page.locator('.hud-medal-ceremony.on').waitFor();
      await page.evaluate(() => { window.__harness.advance(2.9); window.__harness.render(); });
      await page.waitForFunction(() => {
        const el = document.querySelector('.hud-medal-next.on');
        return el && Number(getComputedStyle(el).opacity) > 0.5;
      });
      const copy = await page.evaluate(() => ['.hud-medal-title', '.hud-medal-count', '.hud-medal-tier', '.hud-medal-next', '.hud-medal-foot'].map((selector) => {
        const el = document.querySelector(selector); const r = el.getBoundingClientRect();
        const range = document.createRange(); range.selectNodeContents(el); const textRect = range.getBoundingClientRect();
        const clipping = [];
        for (let ancestor = el; ancestor; ancestor = ancestor.parentElement) {
          const style = getComputedStyle(ancestor); const bounds = ancestor.getBoundingClientRect();
          const clipX = ['hidden', 'clip', 'auto', 'scroll'].includes(style.overflowX);
          const clipY = ['hidden', 'clip', 'auto', 'scroll'].includes(style.overflowY);
          if ((clipX && (textRect.left < bounds.left - 1 || textRect.right > bounds.right + 1)) ||
              (clipY && (textRect.top < bounds.top - 1 || textRect.bottom > bounds.bottom + 1))) {
            clipping.push({ ancestor: ancestor.className, overflowX: style.overflowX, overflowY: style.overflowY,
              left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom });
          }
        }
        return { selector, text: el.textContent.trim(), left: Math.min(r.left, textRect.left), right: Math.max(r.right, textRect.right),
          top: Math.min(r.top, textRect.top), bottom: Math.max(r.bottom, textRect.bottom),
          scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
          overflowX: getComputedStyle(el).overflowX, overflowY: getComputedStyle(el).overflowY,
          clipping, fits: clipping.length === 0 };
      }));
      for (const item of copy) assert.ok(item.text && item.fits && item.left >= -1 && item.right <= width + 1 && item.top >= -1 && item.bottom <= height + 1,
        `medal copy clipped: ${JSON.stringify(item)}`);
      await target(page, '.hud-medal-continue'); await shot('medal-ceremony');
      result.medalCopy = copy; result.checks.push('medal-copy-and-continue-fit');
      await page.locator('.hud-medal-continue').tap();
      await page.waitForFunction(() => !document.querySelector('.hud-medal-ceremony')?.classList.contains('on'));
      // This context was created by this test and has no user session/data. Reset
      // its disposable profile so prior flying cannot mark the one-time tip mastered.
      await page.evaluate(() => localStorage.clear());
      await page.reload({ waitUntil: 'load' });
      await page.waitForFunction(() => window.__harness?.ready, null, { timeout: 60000 });
      await page.locator('.driver-select-go').tap();
      await page.waitForFunction(() => window.__harness.mobileStatus().activation === 'ready');
      await stage(page, 'radio-technique');
      await page.waitForFunction(() => {
        const el = document.querySelector('.race-radio.broadcast.on:not(.blocked)');
        return el && Number(getComputedStyle(el).opacity) > 0.5;
      });
      const broadcast = await box(page, '.race-radio.broadcast.on:not(.blocked)');
      assert.ok(broadcast.left >= 0 && broadcast.right <= width && broadcast.top >= 0 && broadcast.bottom <= height,
        `radio broadcast outside viewport: ${JSON.stringify(broadcast)}`);
      assert.ok(broadcast.scrollWidth <= broadcast.clientWidth + 1, `radio broadcast text overflows: ${JSON.stringify(broadcast)}`);
      for (const name of ['left', 'right', 'drift', 'flight']) assert.equal(overlaps(broadcast, await box(page, action(name))), false,
        `radio broadcast overlaps ${name}`);
      await shot('radio-technique'); result.checks.push('real-radio-broadcast-fit-and-control-clearance');
      await stage(page, 'start');
      result.replayResolution = await page.evaluate(() => {
        const before = Number(window.__harness.stats().pixelRatio);
        window.__harness.playHighlightReplay(); window.__harness.advance(0.1); window.__harness.render();
        return { before, during: Number(window.__harness.stats().pixelRatio), device: devicePixelRatio };
      });
      assert.equal(result.replayResolution.device, 3);
      assert.ok(result.replayResolution.during <= 2, `mobile replay exceeds 2x rendering cap: ${JSON.stringify(result.replayResolution)}`);
      await page.locator('.highlight-video-overlay.on').waitFor();
      for (const selector of ['.highlight-btn-play', '.highlight-btn-restart', '.highlight-btn-continue']) await target(page, selector);
      await page.locator('.highlight-btn-play').tap();
      assert.equal((await page.locator('.highlight-btn-play').textContent()).trim(), '▶', 'replay pause did not respond');
      await shot('highlight-replay-paused');
      await page.locator('.highlight-btn-restart').tap();
      assert.equal((await page.locator('.highlight-btn-play').textContent()).trim(), '❚❚', 'replay restart did not resume');
      await page.locator('.highlight-btn-continue').tap();
      await page.waitForFunction(() => !document.querySelector('.highlight-video-overlay')?.classList.contains('on'));
      result.replayResolution.after = await page.evaluate(() => Number(window.__harness.stats().pixelRatio));
      assert.ok(result.replayResolution.after <= result.replayResolution.before + 1e-6,
        `replay exit retained an enlarged render buffer: ${JSON.stringify(result.replayResolution)}`);
      result.checks.push('real-replay-pause-restart-skip-touch');
      const honor = await page.evaluate(() => {
        const value = window.__harness.singleHonorCase(true);
        window.__harness.advance(5.1); window.__harness.render(); return value;
      });
      assert.equal(honor.wallVisible, true); assert.equal(honor.standingCount, 6);
      assert.ok(honor.cardCount > 0, 'honor wall has no achievement cards');
      await shot('honor-wall');
      for (let i = 0; i < honor.cardCount; i++) {
        const card = page.locator('.honor-review-card').nth(i);
        await card.scrollIntoViewIfNeeded(); await card.tap();
        assert.ok(await card.evaluate((el) => el.classList.contains('selected')), 'honor card selection failed');
      }
      for (const selector of ['.honor-review-retry', '.honor-review-exit']) {
        await page.locator(selector).scrollIntoViewIfNeeded(); await target(page, selector);
        assert.equal(await page.locator(selector).isEnabled(), true, `${selector} disabled after settled`);
      }
      await shot('honor-wall-actions');
      await page.locator('.honor-review-retry').tap();
      await page.waitForFunction(() => !document.querySelector('.honor-review')?.classList.contains('on'));
      result.checks.push('real-failed-run-honor-cards-actions-retry');
    }
    if (width === 390) {
      for (const name of ['night-start', 'flight-extension-spool', 'gate-copy', 'solo-missile']) {
        await stage(page, name); await renderEvidence(page); await shot(name);
      }
      await stage(page, 'start');
      await page.locator(action('drift')).dispatchEvent('pointerdown', { pointerId: 991, pointerType: 'touch', bubbles: true, cancelable: true });
      assert.equal(await page.locator(`${action('drift')}.held`).count(), 1, 'pre-hide control not held');
      await page.evaluate(() => window.__harness.setVisibility(true));
      assert.equal(await page.locator('[data-mobile-action].held').count(), 0);
      await page.evaluate(() => { window.__harness.setVisibility(false); window.__harness.resumeInterruption(); });
      await renderEvidence(page); result.checks.push('visibility-interruption-and-resume');
    }
    assert.deepEqual(errors, [], 'page errors'); result.status = 'passed';
  } catch (error) {
    result.status = 'failed'; result.error = error.stack || String(error);
    await shot('failure').catch(() => {});
  } finally { result.pageErrors = errors; await context.close(); }
  console.log(`${label}: ${result.status}${result.error ? `\n${result.error}` : ''}`);
}
async function realStart(browser) {
  const result = { label: '390x844-real-start', checks: [] }; results.cases.push(result);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage(); page.setDefaultTimeout(15000);
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(`${base}?mobile=1`, { waitUntil: 'load', timeout: 60000 });
    await page.locator('.intro-prologue.is-visible').waitFor({ timeout: 30000 });
    await page.locator('.intro-skip-btn.is-on').waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('.intro-skip-btn').tap();
    await page.locator('.intro-prologue.is-visible').waitFor({ state: 'detached', timeout: 15000 });
    await page.locator('.driver-select-go').tap();
    await page.locator('.kickstart-guide.on').waitFor();
    await target(page, '.kickstart-guide-start');
    await page.locator('.kickstart-guide-start').tap();
    await page.waitForFunction(() => document.querySelector('.mobile-controls')?.classList.contains('racing'), null, { timeout: 90000 });
    await target(page, action('drift')); await target(page, action('flight'));
    await page.screenshot({ path: path.join(out, '390x844-real-start.png') });
    assert.deepEqual(errors, []); result.status = 'passed'; result.checks.push('fresh-profile-guide-GO-opening-racing');
  } catch (error) {
    result.status = 'failed'; result.error = error.stack || String(error);
    result.visibleText = await page.locator('body').innerText().catch(() => 'unavailable');
    await page.screenshot({ path: path.join(out, '390x844-real-start-failure.png') }).catch(() => {});
  } finally { result.pageErrors = errors; await context.close(); }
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
  for (const [width, height] of matrix) await testViewport(browser, width, height);
  await realStart(browser);
  if (results.cases.some((value) => value.status !== 'passed')) process.exitCode = 1;
} catch (error) { results.error = error.stack || String(error); process.exitCode = 1; }
finally {
  if (browser) await browser.close(); server.kill();
  results.finishedAt = new Date().toISOString();
  writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  console.log(`Portrait evidence: ${out}`);
}