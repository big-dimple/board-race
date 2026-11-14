/** Portrait missile PiP, first-tutor and notice-queue regression.
 * `node harness/missile-portrait.mjs` starts its own Vite server. Chromium
 * emulation and injected insets do not replace physical-phone validation. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.MISSILE_PORT || 5229);
const base = `http://127.0.0.1:${port}/?harness=1&tod=day`;
const out = path.resolve(root, process.env.MISSILE_OUT || 'shots/missile-portrait-evidence');
const executablePath = process.env.CHROME_PATH || [
  '/usr/bin/google-chrome', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const overlap = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const results = { cases: [], limitations: [
  'Danger-banner coexistence and deflection copy use explicit HUD fixtures; missile launch and tutor lifecycle use the real game system.',
  'Chromium emulation and injected safe insets do not replace physical Android/iOS tests.',
] };

async function waitForServer() {
  for (let n = 0; n < 80; n++) {
    try { if ((await fetch(base)).ok) return; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('missile portrait dev server did not start');
}
async function stage(page, scenario) {
  await page.evaluate(async (name) => {
    const { Loop } = await import('/src/core/loop.ts');
    const original = Loop.prototype.start; let active;
    Loop.prototype.start = function (...args) { active = this; return original.apply(this, args); };
    try { window.__harness.scenario(name); active?.stop(); window.__harness.render(); }
    finally { Loop.prototype.start = original; }
  }, scenario);
  await page.waitForTimeout(250);
}
async function snapshot(page) {
  return page.evaluate(() => {
    const rect = (el) => {
      const r = el.getBoundingClientRect(); const style = getComputedStyle(el);
      const range = document.createRange(); range.selectNodeContents(el); const text = range.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom,
        visible: style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0.5 && r.width > 0 && r.height > 0,
        text: el.textContent.trim(), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
        textLeft: text.left, textRight: text.right, textTop: text.top, textBottom: text.bottom };
    };
    return Object.fromEntries([
      '.hud-missile-pip.on', '.hud-missile-pip-header', '.hud-missile-pip-cue',
      '.hud-missile-tutor.on', '.hud-missile-tutor-main', '.hud-missile-tutor-sub',
      '.hud-topleft', '.race-tower.on', '.race-radio.on', '.hud-wrongway.on',
      '.race-tower.on .race-tower-head, .race-tower.on .race-tower-row',
      '.hud-impact[data-source="missile-lock"].on .hud-impact-copy',
      '[data-mobile-action="flight"]', '[data-mobile-action="drift"]',
    ].map((selector) => [selector, [...document.querySelectorAll(selector)].map(rect)]));
  });
}
function checkLayout(value, width, height, safeBottom, withWarning, label, requireLock = true) {
  const pip = value['.hud-missile-pip.on'][0], tutor = value['.hud-missile-tutor.on'][0];
  const header = value['.hud-missile-pip-header'][0], cue = value['.hud-missile-pip-cue'][0];
  assert.ok(pip?.visible && tutor?.visible && header.text.includes('领跑挑战') && cue.text, `${label}: missing PiP or tutor`);
  for (const box of [pip, tutor]) assert.ok(box.left >= -1 && box.right <= width + 1 &&
    box.top >= (safeBottom ? 24 : 0) - 1 && box.bottom <= height - safeBottom + 1,
  `${label}: outside safe viewport: ${JSON.stringify(box)}`);
  for (const selector of ['.hud-topleft', '.race-tower.on', '.race-radio.on', '[data-mobile-action="flight"]',
    '[data-mobile-action="drift"]', ...(withWarning ? ['.hud-wrongway.on'] : [])]) {
    for (const box of value[selector].filter((item) => item.visible)) {
      assert.equal(overlap(pip, box), false, `${label}: PiP overlaps ${selector}`);
      assert.equal(overlap(tutor, box), false, `${label}: tutor overlaps ${selector}`);
    }
  }
  assert.equal(overlap(pip, tutor), false, `${label}: PiP overlaps tutor`);
  const lock = value['.hud-impact[data-source="missile-lock"].on .hud-impact-copy'][0];
  if (requireLock) assert.ok(lock?.visible && lock.text.includes('飞弹锁定'), `${label}: actual lock notice is missing`);
  if (lock?.visible) {
    assert.ok(lock.text.includes('飞弹锁定'), `${label}: visible lock notice lost its text`);
    // The ranking's container can remain on while its head/list are hidden
    // for an impact. Check actual visible rows, not the invisible container.
    for (const box of [pip, tutor, ...value['.hud-topleft'].filter((item) => item.visible),
      ...value['.race-tower.on .race-tower-head, .race-tower.on .race-tower-row'].filter((item) => item.visible),
      ...value['.race-radio.on'].filter((item) => item.visible), ...value['[data-mobile-action="flight"]'],
      ...value['[data-mobile-action="drift"]'], ...(withWarning ? value['.hud-wrongway.on'] : [])]) {
      assert.equal(overlap(lock, box), false, `${label}: lock notice overlaps another visible item: ${JSON.stringify({ lock, box })}`);
    }
  }
  for (const text of [header, cue, ...(lock?.visible ? [lock] : []), ...value['.hud-missile-tutor-main'], ...value['.hud-missile-tutor-sub']]) {
    assert.ok(text.scrollWidth <= text.clientWidth + 1 && text.textLeft >= -1 && text.textRight <= width + 1 &&
      text.textTop >= -1 && text.textBottom <= height - safeBottom + 1,
    `${label}: text clipped: ${JSON.stringify(text)}`);
  }
}
async function installObservers(page) {
  await page.evaluate(async () => {
    const { HUD } = await import('/src/hud/hud.ts');
    const { SinglePlayerMissilesSystem } = await import('/src/game/singlePlayerMissiles.ts');
    const hudUpdate = HUD.prototype.updateMissilePip, systemUpdate = SinglePlayerMissilesSystem.prototype.update;
    window.__missilePortrait = {};
    HUD.prototype.updateMissilePip = function (...args) {
      window.__missilePortrait.hud = this; window.__missilePortrait.telemetry = { ...args[0] };
      return hudUpdate.apply(this, args);
    };
    SinglePlayerMissilesSystem.prototype.update = function (...args) {
      window.__missilePortrait.system = this; window.__missilePortrait.args = args;
      return systemUpdate.apply(this, args);
    };
    window.__missilePortrait.restore = () => {
      HUD.prototype.updateMissilePip = hudUpdate; SinglePlayerMissilesSystem.prototype.update = systemUpdate;
    };
  });
}
async function portraitCase(browser, width, height, safeBottom) {
  const result = { label: `${width}x${height}-safe${safeBottom}`, checks: [] }; results.cases.push(result);
  const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true });
  const page = await context.newPage(); page.setDefaultTimeout(30000);
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  const cdp = await context.newCDPSession(page);
  try {
    await page.goto(`${base}&mobile=1`, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction(() => window.__harness?.ready, null, { timeout: 60000 });
    await page.locator('.driver-select-go').tap();
    await page.waitForFunction(() => window.__harness.mobileStatus().activation === 'ready');
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: safeBottom ? 24 : 0, right: 0, bottom: safeBottom, left: 0 } });
    await installObservers(page); await stage(page, 'solo-missile');
    result.launch = await snapshot(page); checkLayout(result.launch, width, height, safeBottom, false, result.label);
    await page.screenshot({ path: path.join(out, `${result.label}-launch.png`) });
    // The game's danger banner is deliberately exposed here to verify the
    // coexistence that may occur during a real missile approach.
    await page.evaluate(() => {
      const hud = window.__missilePortrait.hud, slot = hud.impactSlots[0];
      // Expire the prior card and its normal pacing budget in simulation time,
      // then send a fresh lock through the same HUD notice path as the game.
      // Screenshot/render latency must not make this coexistence test depend
      // on a 1.45s animation that already began in the preceding scene.
      const elapsed = Math.max(1.5, slot.timer, slot.cooldown) + 0.05;
      hud.hudTime += elapsed;
      hud.updateImpact(elapsed, true);
      hud.showTransientNotice('大事不妙！入弯漂移 · 浪花诱爆', '飞弹锁定', 'center', undefined, 'missile-lock');
      if (slot.active?.source !== 'missile-lock') throw new Error('fresh lock notice did not activate');
      const warning = document.querySelector('.hud-wrongway');
      warning.textContent = '⚠️ 这一飞无法过门 · 落水后回到航线'; warning.classList.add('on');
    });
    await page.waitForFunction(() => {
      const copy = document.querySelector('.hud-impact[data-source="missile-lock"].on .hud-impact-copy');
      return copy && Number(getComputedStyle(copy).opacity) > 0.5;
    });
    result.warning = await snapshot(page); checkLayout(result.warning, width, height, safeBottom, true, `${result.label}-warning`);
    await page.screenshot({ path: path.join(out, `${result.label}-warning.png`) });
    const restored = await page.evaluate(() => {
      const pip = document.querySelector('.hud-missile-pip'); const before = pip.getBoundingClientRect().top;
      document.querySelector('.hud-wrongway').classList.remove('on');
      return { before, after: pip.getBoundingClientRect().top };
    });
    assert.ok(restored.before - restored.after >= 60, `PiP failed to return after danger: ${JSON.stringify(restored)}`);
    await page.evaluate(() => {
      const probe = window.__missilePortrait, telemetry = probe.system.getTelemetry();
      probe.hud.updateMissilePip({ ...telemetry, active: true, targetedPlayer: true, state: 'deflected', evadeTechnique: 'flight' });
    });
    await page.waitForTimeout(100);
    // The earlier lock notice may naturally expire before deflection; if it
    // remains visible, its geometry and text are still checked.
    result.deflected = await snapshot(page); checkLayout(result.deflected, width, height, safeBottom, false, `${result.label}-deflected`, false);
    assert.match(result.deflected['.hud-missile-pip-cue'][0].text, /诱爆/);
    await page.screenshot({ path: path.join(out, `${result.label}-deflected.png`) });
    // A real airborne deflection may coincide with the route-danger banner
    // and the first-missile tutor; test this combination independently.
    await page.evaluate(() => {
      const warning = document.querySelector('.hud-wrongway');
      warning.textContent = '⚠️ 这一飞无法过门 · 落水后回到航线'; warning.classList.add('on');
    });
    await page.waitForTimeout(100);
    result.deflectedWarning = await snapshot(page);
    checkLayout(result.deflectedWarning, width, height, safeBottom, true, `${result.label}-deflected-warning`, false);
    assert.match(result.deflectedWarning['.hud-missile-pip-cue'][0].text, /诱爆/);
    await page.screenshot({ path: path.join(out, `${result.label}-deflected-warning.png`) });
    await page.evaluate(() => document.querySelector('.hud-wrongway').classList.remove('on'));
    if (width === 320) {
      // The generic reduced-motion rule shortens animations to 0.001ms. A
      // portrait lock card must instead remain readable for its full 1.45s
      // simulation lifetime, not disappear at the animation's final keyframe.
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.evaluate(() => {
        const probe = window.__missilePortrait, hud = probe.hud, slot = hud.impactSlots[0];
        // Do not carry the previous deflection fixture into the lock case.
        hud.updateMissilePip({ ...probe.system.getTelemetry(), active: true, targetedPlayer: true,
          state: 'approaching', isEvadeWindow: true });
        slot.timer = 0; slot.active = null; slot.priority = -1; slot.cooldown = 0;
        slot.queue.length = 0; slot.el.classList.remove('on'); hud.mobileLastPopupAt = -Infinity;
        hud.showTransientNotice('大事不妙！入弯漂移 · 浪花诱爆', '飞弹锁定', 'center', undefined, 'missile-lock');
        const warning = document.querySelector('.hud-wrongway');
        warning.textContent = '⚠️ 这一飞无法过门 · 落水后回到航线'; warning.classList.add('on');
      });
      result.reducedMotion = [];
      let elapsed = 0;
      for (const time of [0, 0.5, 1.0, 1.4]) {
        const delta = time - elapsed; elapsed = time;
        const status = await page.evaluate((step) => {
          const hud = window.__missilePortrait.hud;
          if (step) hud.updateImpact(step, true);
          const slot = hud.impactSlots[0], copy = slot.el.querySelector('.hud-impact-copy');
          const style = getComputedStyle(copy);
          return { timer: slot.timer, on: slot.el.classList.contains('on'), animation: style.animationName,
            opacity: Number(style.opacity), transform: style.transform };
        }, delta);
        await page.waitForTimeout(30);
        const current = await snapshot(page);
        checkLayout(current, width, height, safeBottom, true, `${result.label}-reduced-${time}`);
        assert.ok(status.on && Math.abs(status.timer - (1.45 - time)) < 0.001 &&
          status.animation === 'none' && status.opacity === 1 && status.transform === 'none',
        `reduced-motion lock is not readable at ${time}s: ${JSON.stringify(status)}`);
        result.reducedMotion.push({ time, ...status });
      }
      const expired = await page.evaluate(() => {
        const hud = window.__missilePortrait.hud; hud.updateImpact(0.06, true);
        const slot = hud.impactSlots[0]; return { timer: slot.timer, on: slot.el.classList.contains('on') };
      });
      assert.equal(expired.on, false, `lock did not retire after its 1.45s lifetime: ${JSON.stringify(expired)}`);
      await page.screenshot({ path: path.join(out, `${result.label}-reduced-expired.png`) });
      await page.evaluate(() => document.querySelector('.hud-wrongway').classList.remove('on'));
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      result.checks.push('reduced-motion-lock-readable-for-full-lifetime');
    }
    if (width === 320 && safeBottom === 0) {
      result.lifecycle = await page.evaluate(() => {
        const probe = window.__missilePortrait, visible = () => document.querySelector('.hud-missile-tutor').classList.contains('on');
        const pip = () => document.querySelector('.hud-missile-pip').classList.contains('on');
        const value = { first: visible() };
        probe.system.reset(); probe.hud.updateMissilePip(probe.system.getTelemetry()); value.ended = !visible();
        const [, racers, boats, camera] = probe.args;
        const launch = () => {
          racers[0].place = 1; probe.system.onCheckpoint(racers[0], 1);
          for (let i = 0; i < 61; i++) probe.system.update(1 / 60, racers, boats, camera);
          probe.hud.updateMissilePip(probe.system.getTelemetry());
        };
        launch(); value.secondPip = pip(); value.secondTutor = visible();
        window.__harness.scenario('solo-missile'); value.retryPip = pip(); value.retryTutor = visible();
        probe.system.reset(); probe.hud.resetMissilePip(); probe.hud.showMissileTutor();
        probe.hud.updateMissilePip(probe.system.getTelemetry()); value.pendingAfterIdle = probe.hud.missileTutorRequested && !visible();
        const [, nextRacers, nextBoats, nextCamera] = probe.args;
        nextRacers[0].place = 1; probe.system.onCheckpoint(nextRacers[0], 1);
        for (let i = 0; i < 61; i++) probe.system.update(1 / 60, nextRacers, nextBoats, nextCamera);
        probe.hud.updateMissilePip(probe.system.getTelemetry()); value.firstAfterIdle = pip() && visible();
        return value;
      });
      assert.deepEqual(result.lifecycle, { first: true, ended: true, secondPip: true, secondTutor: false,
        retryPip: true, retryTutor: false, pendingAfterIdle: true, firstAfterIdle: true });
    }
    await page.evaluate(() => window.__missilePortrait.restore());
    assert.deepEqual(errors, []); result.status = 'passed';
    result.checks.push('pip-tutor-status-warning-and-controls-clearance', 'warning-restores-pip', 'deflection-copy-fits',
      'deflection-danger-and-first-tutor-clearance');
    if (result.lifecycle) result.checks.push('one-shot-tutor-lifecycle');
  } catch (error) {
    result.status = 'failed'; result.error = error.stack || String(error);
    await page.screenshot({ path: path.join(out, `${result.label}-failure.png`) }).catch(() => {});
  } finally { result.pageErrors = errors; await context.close(); }
  console.log(`${result.label}: ${result.status}${result.error ? `\n${result.error}` : ''}`);
}
async function queueCase(browser, width, height, mobile) {
  const result = { label: `queue-${width}x${height}`, checks: [] }; results.cases.push(result);
  const context = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile });
  const page = await context.newPage(); page.setDefaultTimeout(30000);
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(`${base}${mobile ? '&mobile=1' : ''}`, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction(() => window.__harness?.ready, null, { timeout: 60000 });
    if (mobile) { await page.locator('.driver-select-go').tap(); await page.waitForFunction(() => window.__harness.mobileStatus().activation === 'ready'); }
    await installObservers(page); await stage(page, 'solo-missile');
    result.queue = await page.evaluate(() => {
      const hud = window.__missilePortrait.hud, slot = hud.impactSlots[0];
      const state = () => ({ on: slot.el.classList.contains('on'), source: slot.el.dataset.source,
        visibility: getComputedStyle(slot.el).visibility, timer: slot.timer, queued: slot.queue.map((item) => item.source ?? '') });
      const reset = () => { slot.timer = 0; slot.active = null; slot.priority = -1; slot.cooldown = 0;
        slot.queue.length = 0; slot.el.classList.remove('on'); hud.mobileLastPopupAt = -Infinity; };
      const value = { pip: hud.root.classList.contains('missile-pip-on') };
      reset(); hud.showTransientNotice('同一发射重复信息', '赛事领跑挑战 · 飞弹来袭', 'center', undefined, 'missile-launch');
      value.launch = state();
      if (value.launch.on) { hud.updateImpact(0.2, true); value.launchAfter = state(); }
      for (const title of ['普通通知', '飞弹锁定', '稳住不要慌', '神技诱爆']) {
        reset(); hud.showTransientNotice('后续信息', title, 'center', undefined,
          title === '飞弹锁定' ? 'missile-lock' : undefined); value[title] = state();
      }
      return value;
    });
    assert.ok(result.queue.pip);
    if (mobile && height > width) {
      assert.equal(result.queue.launch.on, false); assert.ok(!result.queue.launch.queued.includes('missile-launch'));
    } else {
      assert.ok(result.queue.launch.on && result.queue.launch.source === 'missile-launch' &&
        result.queue.launch.visibility === 'visible' && result.queue.launchAfter.timer < result.queue.launch.timer);
    }
    for (const title of ['普通通知', '飞弹锁定', '稳住不要慌', '神技诱爆']) {
      assert.ok(result.queue[title].on && result.queue[title].visibility === 'visible' &&
        result.queue[title].source === (title === '飞弹锁定' ? 'missile-lock' : ''));
    }
    if (width === 320 && height === 568) {
      await page.setViewportSize({ width: 568, height: 320 }); await page.waitForTimeout(50);
      const before = await page.evaluate(() => {
        const hud = window.__missilePortrait.hud, slot = hud.impactSlots[0];
        slot.timer = 0; slot.active = null; slot.queue.length = 0; hud.mobileLastPopupAt = -Infinity;
        hud.showTransientNotice('横屏发射', '赛事领跑挑战 · 飞弹来袭', 'center', undefined, 'missile-launch');
        const launchAt = hud.mobileLastPopupAt;
        // A later battle may legitimately claim the shared throttle while the
        // launch card is still alive. Rotation must not erase that budget.
        hud.hudTime += 1.21;
        hud.activateBattle('overtake', 'OVERTAKE', '2ND', '1ST', 'Opponent', '', 0xffffff);
        return { on: slot.el.classList.contains('on'), source: slot.el.dataset.source,
          launchAt, battleAt: hud.mobileLastPopupAt };
      });
      assert.ok(before.on && before.source === 'missile-launch' && before.battleAt > before.launchAt);
      await page.setViewportSize({ width: 320, height: 568 }); await page.waitForTimeout(50);
      result.rotation = await page.evaluate(() => {
        const probe = window.__missilePortrait, hud = probe.hud, slot = hud.impactSlots[0];
        hud.updateMissilePip({ ...probe.telemetry, active: true, targetedPlayer: true, state: 'approaching' });
        return { on: slot.el.classList.contains('on'), source: slot.el.dataset.source, timer: slot.timer,
          budgetAfter: hud.mobileLastPopupAt, queued: slot.queue.map((item) => item.source ?? '') };
      });
      assert.ok(!result.rotation.on && result.rotation.source === '' && result.rotation.timer === 0 &&
        result.rotation.budgetAfter === before.battleAt && !result.rotation.queued.includes('missile-launch'));
    }
    await page.evaluate(() => window.__missilePortrait.restore());
    assert.deepEqual(errors, []); result.status = 'passed';
    result.checks.push('portrait-duplicate-skips-queue', 'other-lock-hit-deflect-notices-remain-visible', 'landscape-desktop-launch-unchanged');
  } catch (error) { result.status = 'failed'; result.error = error.stack || String(error); }
  finally { result.pageErrors = errors; await context.close(); }
  console.log(`${result.label}: ${result.status}${result.error ? `\n${result.error}` : ''}`);
}

mkdirSync(out, { recursive: true });
const server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), '--port', String(port), '--strictPort'],
  { cwd: root, stdio: 'ignore', windowsHide: true });
let browser;
try {
  await waitForServer();
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}),
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-gpu-sandbox'] });
  results.browser = browser.version();
  for (const [w, h] of [[320, 568], [360, 640]]) for (const safe of [0, 34]) await portraitCase(browser, w, h, safe);
  for (const [w, h, mobile] of [[320, 568, true], [360, 640, true], [844, 390, true], [1280, 720, false]]) await queueCase(browser, w, h, mobile);
  if (results.cases.some((value) => value.status !== 'passed')) process.exitCode = 1;
} catch (error) { results.error = error.stack || String(error); process.exitCode = 1; }
finally {
  if (browser) await browser.close(); server.kill();
  writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  console.log(`Missile portrait evidence: ${out}`);
}
