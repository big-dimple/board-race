/** Fresh-profile guide layout and input regression in real Chromium/WebGL. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.KICKSTART_PORT || 5228);
const base = `http://127.0.0.1:${port}/`;
const out = path.resolve(root, process.env.KICKSTART_OUT || 'shots/kickstart-evidence');
const executablePath = process.env.CHROME_PATH || [
  '/usr/bin/google-chrome', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const results = { cases: [], limitations: [
  'Chromium mobile emulation and injected safe-area insets are not physical phone or iOS Safari verification.',
  'SwiftShader validates the WebGL path but not real mobile GPU performance.',
] };
let serverError = '';
const server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'),
  '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] });
server.stderr.on('data', (chunk) => { serverError += String(chunk); });

async function waitForServer() {
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw new Error(`Vite exited: ${serverError}`);
    try { if ((await fetch(base)).ok) return; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Vite did not start: ${serverError}`);
}

async function openFresh(browser, width, height, mobile = true, padMode = '') {
  const context = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile });
  if (padMode) await context.addInitScript((mode) => {
    const custom = mode === 'custom';
    const pad = { id: 'Guide Acceptance Pad', index: 0, connected: true, mapping: custom ? '' : 'standard', timestamp: 0,
      axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
      vibrationActuator: null };
    if (custom) localStorage.setItem('board-race.gamepad.v1', JSON.stringify({
      'Guide Acceptance Pad||a4|b17': { steerAxis: 1, steerScale: 1, steerLeftButton: null, steerRightButton: null,
        driftButton: 4, flightButton: 5, confirmButton: 5 },
    }));
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [pad] });
    window.__guidePad = (index, pressed) => {
      pad.buttons[index].pressed = pressed; pad.buttons[index].value = pressed ? 1 : 0; pad.timestamp++;
    };
    window.__guideAxis = (index, value) => { pad.axes[index] = value; pad.timestamp++; };
    window.__guideFullscreenCalls = [];
    Element.prototype.requestFullscreen = () => {
      window.__guideFullscreenCalls.push(navigator.userActivation.isActive);
      return Promise.reject(new Error('Guide test declines fullscreen'));
    };
  }, padMode);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${base}${mobile ? '?mobile=1' : ''}`, { waitUntil: 'load', timeout: 90000 });
  const skipBtn = page.locator('.intro-skip-btn.is-on');
  await skipBtn.waitFor({ state: 'visible', timeout: 20000 });
  if (mobile) await skipBtn.tap();
  else await skipBtn.click();
  await page.locator('.intro-prologue.is-visible').waitFor({ state: 'detached', timeout: 15000 });
  if (!mobile) {
    const inputCapabilities = await page.evaluate(() => ({
      forcedMobile: new URLSearchParams(location.search).has('mobile'),
      touchPoints: navigator.maxTouchPoints,
      coarsePointer: matchMedia('(pointer: coarse)').matches,
    }));
    assert.deepEqual(inputCapabilities, { forcedMobile: false, touchPoints: 0, coarsePointer: false },
      'desktop guide must run without mobile or touch emulation');
    // Desktop starts at the actual mode directory, unlike touch-first boot.
    await page.locator('.team-mode-single').waitFor({ state: 'visible', timeout: 90000 });
    await page.locator('.team-mode-single').click();
  }
  await page.locator('.driver-select-go').waitFor({ state: 'visible', timeout: 90000 });
  assert.equal(await page.evaluate(() => !!document.querySelector('#app > canvas')?.getContext('webgl2')), true, 'WebGL2 unavailable');
  return { context, page, errors };
}

async function firstGo(page, mobile = true) {
  if (mobile) await page.locator('.driver-select-go').tap(); else await page.locator('.driver-select-go').click();
  await page.locator('.kickstart-guide.on').waitFor();
}

async function safeArea(page, insets) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets });
  const measured = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
    document.body.appendChild(probe);
    const style = getComputedStyle(probe);
    const value = { top: parseFloat(style.paddingTop), right: parseFloat(style.paddingRight),
      bottom: parseFloat(style.paddingBottom), left: parseFloat(style.paddingLeft) };
    probe.remove(); return value;
  });
  assert.deepEqual(measured, insets, 'safe-area override did not take effect');
  return cdp;
}

async function target(page, selector, insets = { top: 0, right: 0, bottom: 0, left: 0 }) {
  const box = await page.locator(selector).evaluate((el) => {
    const r = el.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height,
      hit: hit === el || el.contains(hit) };
  });
  const view = page.viewportSize();
  assert.ok(box.hit && box.width >= 44 && box.height >= 44, `${selector}: inaccessible target ${JSON.stringify(box)}`);
  assert.ok(box.left >= insets.left - 1 && box.top >= insets.top - 1 &&
    box.right <= view.width - insets.right + 1 && box.bottom <= view.height - insets.bottom + 1,
  `${selector}: outside safe area ${JSON.stringify(box)}`);
}

async function textAndLayout(page, insets) {
  await target(page, '.kickstart-guide-start', insets);
  if (await page.locator('.kickstart-guide-skip').isVisible()) await target(page, '.kickstart-guide-skip', insets);
  const copy = await page.locator('.kickstart-guide-cards').innerText();
  for (const fact of ['船会自动前进', '黄线', '松开', '1 格', '白雾', '起飞', '穿过门', '自动降落']) {
    assert.ok(copy.includes(fact), `missing teaching fact: ${fact}`);
  }
  assert.equal(await page.locator('.kickstart-card').count(), 3);
  for (let i = 0; i < 3; i++) {
    const card = page.locator('.kickstart-card').nth(i);
    await card.scrollIntoViewIfNeeded();
    const check = await card.evaluate((el) => {
      const cardRect = el.getBoundingClientRect();
      const clip = document.querySelector('.kickstart-guide-cards').getBoundingClientRect();
      const selectors = ['.kickstart-step-num', '.kickstart-card-title', '.kickstart-key-badge', '.kickstart-card-copy'];
      const elements = selectors.map((selector) => el.querySelector(selector));
      const blocks = elements.map((node) => {
        const range = document.createRange(); range.selectNodeContents(node);
        const rects = [...range.getClientRects()].filter((r) => r.width && r.height)
          .map((r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom }));
        const style = getComputedStyle(node);
        return { text: node.textContent, fontSize: parseFloat(style.fontSize), width: node.clientWidth,
          scrollWidth: node.scrollWidth, rects };
      });
      return { card: { left: cardRect.left, right: cardRect.right, top: cardRect.top, bottom: cardRect.bottom },
        clip: { left: clip.left, right: clip.right, top: clip.top, bottom: clip.bottom }, blocks,
        bodyWidth: el.querySelector('.kickstart-card-body').clientWidth,
        documentOverflow: document.documentElement.scrollWidth > innerWidth };
    });
    assert.equal(check.documentOverflow, false, 'document overflow');
    assert.ok(check.bodyWidth >= 130, `step ${i + 1} squeezed to ${check.bodyWidth}px`);
    check.blocks.forEach((block, index) => {
      assert.ok(block.rects.length && block.scrollWidth <= block.width + 1, `step ${i + 1}: clipped ${JSON.stringify(block)}`);
      assert.ok(block.fontSize >= (index === 0 ? 15 : index === 1 ? 16 : 14), `step ${i + 1}: small text`);
      for (const r of block.rects) {
        for (const bound of [check.card, check.clip]) assert.ok(r.left >= bound.left - 1 && r.right <= bound.right + 1 &&
          r.top >= bound.top - 1 && r.bottom <= bound.bottom + 1, `step ${i + 1}: actual text clipped ${JSON.stringify({ r, bound })}`);
      }
    });
    const overlap = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
    for (let a = 0; a < check.blocks.length; a++) for (let b = a + 1; b < check.blocks.length; b++) {
      for (const x of check.blocks[a].rects) for (const y of check.blocks[b].rects) {
        assert.equal(overlap(x, y), false, `step ${i + 1}: text/number overlap`);
      }
    }
  }
}

async function swipe(page, cdp, upwards) {
  const box = await page.locator('.kickstart-guide-cards').boundingBox();
  const x = box.x + box.width / 2;
  const from = box.y + box.height * (upwards ? .8 : .2);
  const to = box.y + box.height * (upwards ? .2 : .8);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: from, id: 1 }] });
  for (let i = 1; i <= 8; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: from + (to - from) * i / 8, id: 1 }] });
    await page.waitForTimeout(25);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(250);
}

async function layoutCases(browser) {
  for (const [width, height] of [[320, 568], [360, 640], [390, 844], [430, 932], [844, 390], [1366, 768]]) {
    const mobile = width < 1000; const label = `${width}x${height}`;
    const { context, page, errors } = await openFresh(browser, width, height, mobile);
    try {
      await firstGo(page, mobile);
      await textAndLayout(page);
      await page.locator('.kickstart-guide-cards').evaluate((el) => { el.scrollTop = 0; });
      await page.screenshot({ path: path.join(out, `${label}.png`) });
      const checks = ['first-GO', 'actual-text-bounds', 'buttons', 'WebGL2'];
      if (width === 320 || width === 390) {
        await page.locator(width === 320 ? '.kickstart-guide-skip' : '.kickstart-guide-start').tap();
        await page.waitForFunction(() => document.querySelector('.driver-select')?.classList.contains('launch-pending'));
        assert.equal(await page.locator('.kickstart-guide.on').count(), 0);
        assert.equal(await page.evaluate(() => localStorage.getItem('board_race_kickstart_seen_v1')), '1');
        checks.push(width === 320 ? 'skip-queues-start' : 'start-queues-start');
      }
      assert.deepEqual(errors, []); results.cases.push({ label, status: 'passed', checks });
    } catch (error) {
      await page.screenshot({ path: path.join(out, `${label}-failure.png`) }).catch(() => {});
      throw new Error(`${label}: ${error.stack || error}`);
    } finally { await context.close(); }
  }
}

async function shortAndRotate(browser) {
  const { context, page, errors } = await openFresh(browser, 320, 430);
  try {
    await firstGo(page);
    const insets = { top: 24, right: 20, bottom: 34, left: 20 };
    const cdp = await safeArea(page, insets);
    await page.waitForTimeout(150);
    await target(page, '.kickstart-guide-start', insets); await target(page, '.kickstart-guide-skip', insets);
    assert.equal(await page.locator('.kickstart-guide-scroll-hint').isVisible(), true, 'missing scroll cue');
    await page.screenshot({ path: path.join(out, 'short-before-swipe.png') });
    await swipe(page, cdp, true);
    assert.ok(await page.locator('.kickstart-guide-cards').evaluate((el) => el.scrollTop) > 0, 'touch swipe did not scroll');
    await textAndLayout(page, insets);
    await page.screenshot({ path: path.join(out, 'short-last-step.png') });
    await swipe(page, cdp, false);
    assert.ok(await page.locator('.kickstart-guide-cards').evaluate((el) => el.scrollTop) < 3, 'touch swipe did not return to first step');
    await page.setViewportSize({ width: 844, height: 390 });
    const landscapeInsets = { top: 0, right: 44, bottom: 21, left: 44 };
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: landscapeInsets });
    await page.waitForTimeout(150); await textAndLayout(page, landscapeInsets);
    await page.screenshot({ path: path.join(out, 'rotated-landscape.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    const portraitInsets = { top: 24, right: 0, bottom: 34, left: 0 };
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: portraitInsets });
    await page.waitForTimeout(150); await textAndLayout(page, portraitInsets);
    await page.screenshot({ path: path.join(out, 'rotated-back-safe.png') });
    assert.deepEqual(errors, []); results.cases.push({ label: 'short-safe-swipe-and-rotation', status: 'passed' });
  } catch (error) {
    await page.screenshot({ path: path.join(out, 'short-safe-failure.png') }).catch(() => {});
    throw new Error(`short-safe-swipe-and-rotation: ${error.stack || error}`);
  } finally { await context.close(); }
}

async function keyboardDirectoryTransition(browser, key) {
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 }, isMobile: false, hasTouch: false });
  const page = await context.newPage(); page.setDefaultTimeout(20000);
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(base, { waitUntil: 'load', timeout: 90000 });
    const skipBtn = page.locator('.intro-skip-btn.is-on');
    await skipBtn.waitFor({ state: 'visible', timeout: 20000 });
    await skipBtn.click();
    await page.locator('.intro-prologue.is-visible').waitFor({ state: 'detached', timeout: 15000 });
    const single = page.locator('.team-mode-single');
    await single.waitFor({ state: 'visible', timeout: 90000 });
    for (let i = 0; i < 50 && !(await single.evaluate((el) => document.activeElement === el)); i++) {
      await page.keyboard.press('Tab');
    }
    assert.equal(await single.evaluate((el) => document.activeElement === el), true, 'keyboard could not focus single mode');
    await page.keyboard.press(key);
    await page.locator('.driver-select-go').waitFor({ state: 'visible', timeout: 90000 });
    assert.equal(await page.evaluate(() => document.activeElement?.className), 'driver-select-go', 'focus was not handed to GO');
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator('.kickstart-guide.on').count(), 0, 'directory confirmation opened guide without a second press');
    assert.equal(await page.locator('.driver-select.launch-pending').count(), 0, 'directory confirmation started race');
    assert.equal(await page.evaluate(() => localStorage.getItem('board_race_kickstart_seen_v1')), null);
    await page.keyboard.press(key);
    await page.locator('.kickstart-guide.on').waitFor();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator('.kickstart-guide.on').count(), 1, 'second press also dismissed guide');
    assert.equal(await page.locator('.driver-select.launch-pending').count(), 0);
    assert.deepEqual(errors, []);
  } catch (error) {
    await page.screenshot({ path: path.join(out, `directory-${key}-failure.png`) }).catch(() => {});
    throw new Error(`directory-${key}: ${error.stack || error}`);
  } finally { await context.close(); }
}

async function watchGamepadPoll(page) {
  await page.evaluate(async () => {
    const { GamepadInput } = await import('/src/core/gamepadInput.ts');
    const readPads = navigator.getGamepads.bind(navigator);
    const originalPoll = GamepadInput.prototype.poll;
    const probe = { seq: 0, last: null };
    window.__guidePadPollProbe = probe;
    let inPoll = null;
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => {
      const pads = readPads();
      const pad = pads[0];
      if (inPoll && pad?.connected && pad.id === 'Guide Acceptance Pad') {
        inPoll.sample = { connected: true, buttons: Array.from(pad.buttons, (button) => button.pressed || button.value > .55) };
      }
      return pads;
    } });
    GamepadInput.prototype.poll = function (...args) {
      const observation = { sample: null };
      inPoll = observation;
      try { return originalPoll.apply(this, args); }
      finally {
        inPoll = null;
        if (observation.sample) probe.last = { seq: ++probe.seq, ...observation.sample };
      }
    };
  });
  await page.waitForFunction(() => window.__guidePadPollProbe?.last?.connected === true);
}

async function releaseAfterSample(page, button) {
  const before = await page.evaluate((index) => {
    const seq = window.__guidePadPollProbe.seq;
    window.__guidePad(index, false);
    return seq;
  }, button);
  try {
    await page.waitForFunction(({ index, seq }) => {
      const last = window.__guidePadPollProbe.last;
      return last && last.seq > seq && last.buttons[index] === false;
    }, { index: button, seq: before });
  } catch (error) {
    const last = await page.evaluate(() => window.__guidePadPollProbe.last).catch(() => null);
    throw new Error(`button ${button} release was not sampled by GamepadInput.poll after seq ${before}; last=${JSON.stringify(last)}: ${error}`);
  }
  return page.evaluate(() => window.__guidePadPollProbe.last.seq);
}

async function keyboardAndPad(browser, onlyGamepad = false) {
  if (!onlyGamepad) {
  const desktop = await openFresh(browser, 1366, 768, false);
  try {
    for (const key of ['Enter', 'Space', 'Escape']) {
      await desktop.page.locator('.driver-coach-button').click();
      await desktop.page.locator('.kickstart-guide.on').waitFor();
      assert.equal(await desktop.page.locator('.driver-coach-button').getAttribute('aria-expanded'), 'true');
      assert.equal(await desktop.page.locator('.kickstart-guide-start').innerText(), '关闭');
      if (key === 'Enter') {
        assert.equal(await desktop.page.locator('.kickstart-guide').getAttribute('aria-labelledby'), 'kickstart-guide-title');
        await desktop.page.keyboard.press('Tab');
        assert.equal(await desktop.page.evaluate(() => document.activeElement?.className), 'kickstart-guide-cards');
        await desktop.page.keyboard.press('Shift+Tab');
        assert.equal(await desktop.page.evaluate(() => document.activeElement?.className), 'kickstart-guide-start');
      }
      await desktop.page.keyboard.press(key);
      await desktop.page.waitForFunction(() => !document.querySelector('.kickstart-guide').classList.contains('on'));
      assert.equal(await desktop.page.evaluate(() => document.activeElement?.className), 'driver-coach-button');
      assert.equal(await desktop.page.locator('.driver-coach-button').getAttribute('aria-expanded'), 'false');
      assert.equal(await desktop.page.locator('.driver-select.launch-pending').count(), 0);
    }
    // After viewing the guide, the next GO starts without presenting it again.
    await desktop.page.locator('.driver-select-go').click();
    await desktop.page.waitForFunction(() => document.querySelector('.driver-select')?.classList.contains('launch-pending'));
    assert.equal(await desktop.page.locator('.kickstart-guide.on').count(), 0);
    assert.deepEqual(desktop.errors, []); results.cases.push({ label: 'keyboard-close-focus', status: 'passed' });
  } catch (error) {
    await desktop.page.screenshot({ path: path.join(out, 'keyboard-close-failure.png') }).catch(() => {});
    throw new Error(`keyboard-close-focus: ${error.stack || error}`);
  } finally { await desktop.context.close(); }

  for (const key of ['Enter', 'Space']) {
    const first = await openFresh(browser, 1000, 700, false);
    try {
      if (key === 'Enter') {
        const cdp = await first.context.newCDPSession(first.page);
        const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...enter, text: '\r', unmodifiedText: '\r' });
        await first.page.locator('.kickstart-guide.on').waitFor();
        assert.equal(await first.page.evaluate(() => document.activeElement?.className), 'kickstart-guide-start');
        await first.page.evaluate(() => {
          window.__guideRepeatProbe = { window: [], document: 0 };
          window.addEventListener('keydown', (event) => {
            if (event.code === 'Enter') window.__guideRepeatProbe.window.push({ repeat: event.repeat, prevented: event.defaultPrevented });
          }, true);
          document.addEventListener('keydown', (event) => {
            if (event.code === 'Enter') window.__guideRepeatProbe.document++;
          }, true);
        });
        for (let i = 0; i < 3; i++) {
          await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...enter, text: '\r', unmodifiedText: '\r', autoRepeat: true });
        }
        const repeats = await first.page.evaluate(() => window.__guideRepeatProbe);
        assert.equal(repeats.window.length, 3, 'CDP repeat events were not delivered');
        assert.ok(repeats.window.every((event) => event.repeat && event.prevented), 'repeated Enter was not prevented');
        assert.equal(repeats.document, 0, 'repeated Enter propagated beyond the modal');
        assert.equal(await first.page.locator('.kickstart-guide.on').count(), 1, 'held Enter dismissed guide');
        assert.equal(await first.page.locator('.driver-select.launch-pending').count(), 0, 'held Enter started race');
        assert.equal(await first.page.evaluate(() => localStorage.getItem('board_race_kickstart_seen_v1')), null);
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
        assert.equal(await first.page.locator('.kickstart-guide.on').count(), 1, 'releasing held Enter dismissed guide');
      } else await first.page.keyboard.press(key);
      await first.page.locator('.kickstart-guide.on').waitFor();
      assert.equal(await first.page.locator('.driver-select.launch-pending').count(), 0, `${key} bypassed first guide`);
      await first.page.keyboard.press(key);
      await first.page.waitForFunction(() => document.querySelector('.driver-select')?.classList.contains('launch-pending'));
      assert.equal(await first.page.locator('.kickstart-guide.on').count(), 0);
      assert.deepEqual(first.errors, []);
    } catch (error) {
      await first.page.screenshot({ path: path.join(out, `fresh-${key}-failure.png`) }).catch(() => {});
      throw new Error(`fresh-${key}: ${error.stack || error}`);
    } finally { await first.context.close(); }
    await keyboardDirectoryTransition(browser, key);
    results.cases.push({ label: `fresh-${key}`, status: 'passed', checks: ['pointer-directory-immediate', 'keyboard-directory-no-through'] });
  }
  }

  const pad = await openFresh(browser, 320, 568, true, 'standard');
  try {
    await watchGamepadPoll(pad.page);
    const cdp = await pad.context.newCDPSession(pad.page);
    for (const button of [0, 8]) {
      await pad.page.locator('.driver-coach-button').tap();
      await pad.page.locator('.kickstart-guide.on').waitFor();
      await pad.page.setViewportSize({ width: 320, height: 430 });
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 24, right: 20, bottom: 34, left: 20 } });
      await pad.page.waitForTimeout(100);
      assert.equal(await pad.page.locator('.kickstart-key-steer').innerText(), '左手按方向键', 'connected idle pad replaced touch labels');
      const driver = await pad.page.locator('.driver-name').innerText();
      await pad.page.evaluate(() => window.__guidePad(15, true));
      await pad.page.waitForFunction(() => document.querySelector('.kickstart-guide-cards').scrollTop > 0);
      await releaseAfterSample(pad.page, 15);
      assert.equal(await pad.page.locator('.driver-name').innerText(), driver, 'pad navigation changed selection behind modal');
      assert.match(await pad.page.locator('.kickstart-key-drift').innerText(), /X \/ LB \/ RB/);
      await textAndLayout(pad.page, { top: 24, right: 20, bottom: 34, left: 20 });
      await swipe(pad.page, cdp, false);
      await pad.page.waitForFunction(() => document.querySelector('.kickstart-key-steer').textContent === '左手按方向键');
      assert.equal(await pad.page.locator('.kickstart-guide.on').count(), 1, 'touching the guide dismissed it');
      assert.equal(await pad.page.locator('.driver-select.launch-pending').count(), 0, 'touch scrolling started a race');
      await pad.page.evaluate((value) => window.__guidePad(value, true), button);
      await pad.page.waitForFunction(() => !document.querySelector('.kickstart-guide').classList.contains('on'));
      await releaseAfterSample(pad.page, button);
      assert.equal(await pad.page.locator('.driver-select.launch-pending').count(), 0, 'manual pad close started race');
      assert.equal(await pad.page.evaluate(() => document.activeElement?.className), 'driver-coach-button');
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, right: 0, bottom: 0, left: 0 } });
      await pad.page.setViewportSize({ width: 320, height: 568 });
    }
    await pad.page.evaluate(() => localStorage.removeItem('board_race_kickstart_seen_v1'));
    await pad.page.evaluate(() => window.__guidePad(0, true));
    await pad.page.locator('.kickstart-guide.on').waitFor();
    assert.equal(await pad.page.locator('.driver-select.launch-pending').count(), 0, 'pad bypassed first guide');
    const releasedAtPoll = await releaseAfterSample(pad.page, 0);
    await pad.page.evaluate(() => window.__guidePad(0, true));
    await pad.page.waitForFunction(() => document.querySelector('.driver-select')?.classList.contains('launch-pending'));
    assert.equal(await pad.page.locator('.kickstart-guide.on').count(), 0, 'gamepad confirmation left dialog open');
    assert.equal(await pad.page.evaluate(() => window.__guideFullscreenCalls.length), 0, 'gamepad poll attempted fullscreen outside a gesture');
    assert.deepEqual(pad.errors, []); results.cases.push({ label: 'gamepad-confirm-back-and-first-GO', status: 'passed',
      checks: ['A-release-sampled-by-GamepadInput.poll-before-second-confirm'], releasedAtPoll });
  } catch (error) {
    await pad.page.screenshot({ path: path.join(out, 'gamepad-failure.png') }).catch(() => {});
    throw new Error(`gamepad-confirm-back-and-first-GO: ${error.stack || error}`);
  } finally { await pad.context.close(); }

  if (onlyGamepad) return;

  const custom = await openFresh(browser, 390, 844, true, 'custom');
  try {
    await firstGo(custom.page);
    assert.equal(await custom.page.locator('.kickstart-key-steer').innerText(), '左手按方向键');
    await custom.page.evaluate(() => window.__guideAxis(1, .8));
    await custom.page.waitForFunction(() => document.querySelector('.kickstart-key-steer').textContent === '摇杆轴 2');
    assert.equal(await custom.page.locator('.kickstart-key-drift').innerText(), '按住 B5');
    assert.equal(await custom.page.locator('.kickstart-key-flight').innerText(), '按 B6');
    await textAndLayout(custom.page);
    await custom.page.evaluate(() => { window.__guideAxis(1, 0); window.__guidePad(5, true); });
    await custom.page.waitForFunction(() => document.querySelector('.driver-select')?.classList.contains('launch-pending'));
    assert.equal(await custom.page.locator('.kickstart-guide.on').count(), 0);
    assert.equal(await custom.page.evaluate(() => window.__guideFullscreenCalls.length), 0);
    assert.deepEqual(custom.errors, []); results.cases.push({ label: 'custom-gamepad-mapping', status: 'passed' });
  } catch (error) {
    await custom.page.screenshot({ path: path.join(out, 'custom-gamepad-failure.png') }).catch(() => {});
    throw new Error(`custom-gamepad-mapping: ${error.stack || error}`);
  } finally { await custom.context.close(); }

  const fallback = await openFresh(browser, 390, 844);
  try {
    // READY normally uses the visible driver GO; invoke the otherwise hidden
    // mobile fallback's real handler to verify its queued edge cannot bypass
    // the fresh-profile guide either.
    await fallback.page.locator('.mobile-start').evaluate((button) => button.click());
    await fallback.page.locator('.kickstart-guide.on').waitFor();
    assert.equal(await fallback.page.locator('.driver-select.launch-pending').count(), 0);
    await fallback.page.locator('.kickstart-guide-start').tap();
    await fallback.page.waitForFunction(() => document.querySelector('.driver-select')?.classList.contains('launch-pending'));
    assert.deepEqual(fallback.errors, []); results.cases.push({ label: 'mobile-fallback-synthetic-click', status: 'passed' });
  } catch (error) {
    await fallback.page.screenshot({ path: path.join(out, 'mobile-fallback-failure.png') }).catch(() => {});
    throw new Error(`mobile-fallback-synthetic-click: ${error.stack || error}`);
  } finally { await fallback.context.close(); }

  const tilt = await openFresh(browser, 390, 844);
  try {
    // The mode button is shown during play; drive its real handler and feed
    // stable synthetic sensor events before revisiting the READY guide.
    await tilt.page.locator('.mobile-mode').evaluate((button) => button.click());
    for (let i = 0; i < 9; i++) {
      await tilt.page.evaluate(() => {
        const event = new Event('deviceorientation');
        Object.defineProperties(event, { beta: { value: .4 }, gamma: { value: .6 } });
        window.dispatchEvent(event);
      });
      await tilt.page.waitForTimeout(50);
    }
    await tilt.page.waitForFunction(() => !document.querySelector('.mobile-controls').classList.contains('touch-steer') &&
      document.querySelector('.mobile-controls').dataset.activation === 'ready');
    await tilt.page.locator('.driver-coach-button').tap();
    await tilt.page.locator('.kickstart-guide.on').waitFor();
    assert.equal(await tilt.page.locator('.kickstart-key-steer').innerText(), '倾斜手机');
    await tilt.page.locator('.kickstart-guide-start').tap();
    await tilt.page.locator('.mobile-mode').evaluate((button) => button.click());
    await tilt.page.locator('.driver-coach-button').tap();
    await tilt.page.locator('.kickstart-guide.on').waitFor();
    assert.equal(await tilt.page.locator('.kickstart-key-steer').innerText(), '左手按方向键');
    assert.deepEqual(tilt.errors, []); results.cases.push({ label: 'touch-and-tilt-labels-synthetic-sensor', status: 'passed' });
  } catch (error) {
    await tilt.page.screenshot({ path: path.join(out, 'tilt-label-failure.png') }).catch(() => {});
    throw new Error(`touch-and-tilt-labels-synthetic-sensor: ${error.stack || error}`);
  } finally { await tilt.context.close(); }
}

mkdirSync(out, { recursive: true });
let browser;
try {
  await waitForServer();
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}),
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-gpu-sandbox'] });
  results.browser = browser.version();
  const selectedCase = process.env.KICKSTART_CASE || 'all';
  if (selectedCase === 'gamepad') await keyboardAndPad(browser, true);
  else if (selectedCase === 'all') { await layoutCases(browser); await shortAndRotate(browser); await keyboardAndPad(browser); }
  else throw new Error(`Unknown KICKSTART_CASE: ${selectedCase}`);
} catch (error) { results.error = error.stack || String(error); process.exitCode = 1; }
finally {
  if (browser) await browser.close();
  if (server.exitCode === null) {
    server.kill();
    await new Promise((resolve) => { server.once('exit', resolve); setTimeout(resolve, 1000); });
  }
  writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  console.log(JSON.stringify(results, null, 2));
}
