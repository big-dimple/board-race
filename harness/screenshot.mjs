/** Lightweight deterministic screenshots and desktop/mobile smoke checks. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.SHOT_PORT || 5199);
const base = `http://localhost:${port}/?harness=1`;
const chromePath = process.env.CHROME_PATH ||
  (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined);

function parseArgs(argv) {
  const options = {
    mobile: false,
    tilt: false,
    driver: '',
    verifySmoke: false,
    out: process.env.SHOT_OUT || path.join(root, 'shots'),
    settleMs: Number(process.env.SHOT_SETTLE_MS || 160),
    scenarios: [],
  };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--mobile') options.mobile = true;
    else if (arg === '--tilt') options.tilt = true;
    else if (arg === '--driver') options.driver = argv[++index] ?? '';
    else if (arg === '--verify-smoke') options.verifySmoke = true;
    else if (arg === '--out') options.out = path.resolve(root, argv[++index] ?? '');
    else if (arg === '--settle') options.settleMs = Number(argv[++index]);
    else if (arg.startsWith('--')) throw new Error(`unknown option: ${arg}`);
    else options.scenarios.push(arg);
  }
  if (!Number.isFinite(options.settleMs) || options.settleMs < 0 || options.settleMs > 5000) {
    throw new Error('--settle must be between 0 and 5000 milliseconds');
  }
  return options;
}

async function waitForServer(url) {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`dev server did not start at ${url}`);
}

async function activateMobile(page, tilt) {
  const go = page.locator('.driver-select-go');
  if (await go.isVisible()) await go.click();
  else if (await page.locator('.mobile-start').isVisible()) await page.locator('.mobile-start').click();
  await page.waitForFunction(() => window.__harness.mobileStatus().activation === 'ready');
  if (tilt && (await page.evaluate(() => window.__harness.mobileStatus().mode)) !== 'tilt') {
    await page.locator('.mobile-mode').click();
    for (let sample = 0; sample < 8; sample++) {
      await page.evaluate(() => {
        const event = new Event('deviceorientation');
        Object.defineProperties(event, { beta: { value: 0.6 }, gamma: { value: 0.4 } });
        window.dispatchEvent(event);
      });
      await page.waitForTimeout(45);
    }
    await page.waitForFunction(() => window.__harness.mobileStatus().activation === 'ready');
  }
}

async function openHarness(browser, mobile, tilt = false, driver = '') {
  const context = await browser.newContext({
    viewport: mobile ? { width: 844, height: 390 } : { width: 1440, height: 900 },
    deviceScaleFactor: mobile ? 3 : 2,
    reducedMotion: 'no-preference',
    ...(mobile ? { hasTouch: true, isMobile: true } : {}),
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => console.error(`[pageerror] ${error.message}`));
  await page.goto(`${base}${mobile ? '&mobile=1' : ''}`, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => window.__harness?.ready, null, { timeout: 60000 });
  if (driver) await page.evaluate((id) => window.__harness.selectDriver(id), driver);
  if (mobile) await activateMobile(page, tilt);
  return { context, page };
}

async function freezeFlightExtensionImpact(page) {
  await clearImpactHarnessOverrides(page);
  await page.evaluate(() => window.__harness.tapFlight());
  // Mobile popup pacing may hold the card behind the global gap for up to
  // ~1.2s — wait for it to actually present before freezing its animation.
  await page.waitForFunction(() => {
    const copy = document.querySelector(".hud-impact[data-kind='flight-extend'].on .hud-impact-copy");
    return copy instanceof HTMLElement;
  }, null, { timeout: 15000 }).catch(() => {});
  await page.evaluate(() => {
    const copy = document.querySelector(".hud-impact[data-kind='flight-extend'].on .hud-impact-copy");
    if (!(copy instanceof HTMLElement)) throw new Error('flight extension impact did not activate');
    const computed = getComputedStyle(copy);
    copy.dataset.harnessAnimationName = computed.animationName;
    copy.dataset.harnessAnimationDuration = computed.animationDuration;
    copy.style.setProperty('animation', 'none', 'important');
    copy.style.setProperty('opacity', '1', 'important');
  });
}

async function clearImpactHarnessOverrides(page) {
  await page.evaluate(() => {
    for (const copy of document.querySelectorAll('.hud-impact-copy')) {
      if (!(copy instanceof HTMLElement)) continue;
      copy.style.removeProperty('animation');
      copy.style.removeProperty('opacity');
      delete copy.dataset.harnessAnimationName;
      delete copy.dataset.harnessAnimationDuration;
    }
  });
}

async function stage(page, name, settleMs = 0, completeFlightExtension = true) {
  await clearImpactHarnessOverrides(page);
  await page.evaluate((scenario) => window.__harness.scenario(scenario), name);
  await page.evaluate(() => window.__harness.render());
  if (name === 'flight-extension-spool' && completeFlightExtension) await freezeFlightExtensionImpact(page);
  if (settleMs > 0) await page.waitForTimeout(settleMs);
}

async function renderEvidence(page) {
  return page.evaluate(() => {
    window.__harness.render();
    const source = document.querySelector('#app > canvas');
    if (!(source instanceof HTMLCanvasElement)) return null;
    const sample = document.createElement('canvas');
    sample.width = 64;
    sample.height = 36;
    const context = sample.getContext('2d', { willReadFrequently: true });
    context.drawImage(source, 0, 0, sample.width, sample.height);
    const pixels = context.getImageData(0, 0, sample.width, sample.height).data;
    let min = 255;
    let max = 0;
    let opaque = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      const luma = (pixels[index] * 3 + pixels[index + 1] * 6 + pixels[index + 2]) / 10;
      min = Math.min(min, luma);
      max = Math.max(max, luma);
      if (pixels[index + 3] > 240) opaque++;
    }
    return { width: source.clientWidth, height: source.clientHeight, lumaRange: max - min, opaque };
  });
}

async function elementRect(page, selector) {
  return page.evaluate((query) => {
    const value = document.querySelector(query)?.getBoundingClientRect();
    return value && { left: value.left, right: value.right, top: value.top, bottom: value.bottom,
      width: value.width, height: value.height };
  }, selector);
}

async function elementStyle(page, selector) {
  return page.evaluate((query) => {
    const value = document.querySelector(query);
    if (!value) return null;
    const computed = getComputedStyle(value);
    return { display: computed.display, opacity: computed.opacity, visibility: computed.visibility,
      textAlign: computed.textAlign, overflow: computed.overflow, whiteSpace: computed.whiteSpace };
  }, selector);
}

function intersects(a, b, gap = 0) {
  return Boolean(a && b && a.left < b.right + gap && a.right > b.left - gap &&
    a.top < b.bottom + gap && a.bottom > b.top - gap);
}

async function verifyMode(browser, mobile) {
  const label = mobile ? 'mobile-844x390' : 'desktop-1440x900';
  let opened = await openHarness(browser, mobile);
  let { context, page } = opened;

  const callsigns = (await page.locator('.driver-card small').allTextContents())
    .map((value) => value.split(' · ')[0]);
  assert.deepEqual(callsigns, ['盛唐俊杰', '山姆傲慢', '美国豆包', 'KK', '打你嗷', '梁圣梁子'],
    `${label}: driver callsigns drifted`);
  assert.equal(await page.locator('.driver-select-title').textContent(), '别懵逼，选最强',
    `${label}: driver-select joke title drifted`);
  assert.equal(await page.locator('.driver-radar-title').textContent(), '选手能力对比',
    `${label}: driver radar title is ambiguous`);
  assert.equal(await page.locator('.driver-radar-note').textContent(), '影响本局手感 · 不是操作控件',
    `${label}: driver radar did not explain its role`);
  assert.equal(await page.locator('.opening-driver-echo.female').count(), 2,
    `${label}: opening showcase lost its two female competitors`);
  assert.deepEqual(await page.locator('.opening-driver-echo.female .opening-driver-echo-badge').allTextContents(),
    ['女将', '女将'], `${label}: female opening labels are not explicit`);

  const todSeed = await page.evaluate(() => window.__harness.todSeedProbe());
  assert.equal(todSeed.opening, 'day', `${label}: harness opening round must stay day-seeded for deterministic captures`);
  assert.deepEqual(
    [todSeed.h5, todSeed.h6, todSeed.h12, todSeed.h18, todSeed.h23],
    ['night', 'day', 'day', 'night', 'night'],
    `${label}: local-clock seed window drifted from 18:00-05:59 night: ${JSON.stringify(todSeed)}`);

  if (mobile) {
    // Zoom suppression belongs to active landscape racing only: on the driver
    // selector, two quick taps on a game control must stay browser-owned.
    const selectorDoubleTap = await page.evaluate(() => {
      const target = document.querySelector('[data-mobile-action="drift"]');
      if (!(target instanceof HTMLElement)) return { missing: true };
      const tap = (identifier) => {
        const touch = new Touch({ identifier, target });
        const start = new TouchEvent('touchstart', {
          bubbles: true, cancelable: true, touches: [touch], changedTouches: [touch], targetTouches: [touch],
        });
        const end = new TouchEvent('touchend', {
          bubbles: true, cancelable: true, touches: [], changedTouches: [touch], targetTouches: [],
        });
        target.dispatchEvent(start);
        target.dispatchEvent(end);
        return { start: start.defaultPrevented, end: end.defaultPrevented };
      };
      const before = Number(window.__harness.mobileStatus().gestureSuppressions);
      const first = tap(31);
      const second = tap(32);
      const after = Number(window.__harness.mobileStatus().gestureSuppressions);
      return { ...first, secondStart: second.start, secondEnd: second.end, delta: after - before };
    });
    assert.equal(selectorDoubleTap.missing ?? false, false,
      `${label}: mobile drift control is missing from the selector DOM`);
    assert.deepEqual(
      [selectorDoubleTap.start, selectorDoubleTap.end, selectorDoubleTap.secondStart, selectorDoubleTap.secondEnd],
      [false, false, false, false],
      `${label}: selector double tap must remain browser-owned: ${JSON.stringify(selectorDoubleTap)}`);
    assert.equal(selectorDoubleTap.delta, 0,
      `${label}: selector taps must not count as page-gesture suppressions: ${JSON.stringify(selectorDoubleTap)}`);
  }

  const radioOnce = await page.evaluate(() => window.__harness.radioTechniqueCase());
  assert.equal(radioOnce.masteredFresh.activeKey, 'go', `${label}: mastered fresh run did not leave GO as the only active radio`);
  assert.equal(radioOnce.masteredFresh.tipPresented, false,
    `${label}: mastered fresh run presented the technique tip anyway`);
  const activeRadio = radioOnce.activeBeforeBlock;
  assert.equal(activeRadio.activeKey, 'gemini-opening-airbrake-tip', `${label}: technique tip was not active before blocking`);
  assert.equal(activeRadio.on, true, `${label}: Gemini broadcast did not display`);
  assert.equal(activeRadio.sameAnimation, true, `${label}: technique animation was missing before blocking`);
  for (const [kind, blocked] of [
    ['presentation block', radioOnce.presentationBlocked],
    ['flight focus', radioOnce.flightFocusBlocked],
  ]) {
    assert.equal(blocked.activeKey, activeRadio.activeKey, `${label}: ${kind} replaced the active radio notice`);
    assert.equal(blocked.timer, activeRadio.timer, `${label}: ${kind} consumed radio reading time`);
    assert.equal(blocked.revision, activeRadio.revision, `${label}: ${kind} rerendered the radio notice`);
    assert.equal(blocked.on, true, `${label}: ${kind} removed the radio .on state`);
    assert.equal(blocked.blocked, true, `${label}: ${kind} did not mark the radio blocked`);
    assert.equal(blocked.paused, true, `${label}: ${kind} did not mark the radio paused`);
    assert.equal(blocked.display, 'grid', `${label}: ${kind} cancelled the radio animation with display:none`);
    assert.equal(blocked.visibility, 'hidden', `${label}: ${kind} left the blocked radio visible`);
    assert.equal(blocked.animationPlayState, 'paused', `${label}: ${kind} did not pause the radio animation`);
    assert.equal(blocked.sameAnimation, true, `${label}: ${kind} replaced the radio animation`);
  }
  assert.equal(radioOnce.resumed.activeKey, activeRadio.activeKey, `${label}: resume changed the active radio notice`);
  assert.equal(radioOnce.resumed.revision, activeRadio.revision, `${label}: resume rerendered the radio notice`);
  assert.ok(radioOnce.resumed.timer < activeRadio.timer && activeRadio.timer - radioOnce.resumed.timer < 0.02,
    `${label}: resume did not continue the remaining radio timer`);
  assert.equal(radioOnce.resumed.on, true, `${label}: resumed radio lost its .on state`);
  assert.equal(radioOnce.resumed.blocked, false, `${label}: resumed radio stayed blocked`);
  assert.equal(radioOnce.resumed.paused, false, `${label}: resumed radio stayed paused`);
  assert.equal(radioOnce.resumed.animationPlayState, 'running', `${label}: resumed radio animation did not continue`);
  assert.equal(radioOnce.resumed.sameAnimation, true, `${label}: resume restarted the radio animation`);
  assert.equal(radioOnce.resumed.visibility, 'visible', `${label}: resumed radio stayed hidden`);
  assert.equal(radioOnce.sameRunQueued, 0, `${label}: technique tip requeued in the same run`);
  assert.equal(radioOnce.secondVisible, false, `${label}: Gemini broadcast repeated in one page session`);
  assert.equal(radioOnce.secondQueued, 0, `${label}: Gemini broadcast requeued for a new run in one page session`);
  assert.equal(radioOnce.secondActiveKey, '', `${label}: Gemini broadcast restarted in a new run`);

  const finaleSequence = await page.evaluate(() => window.__harness.finaleHonorSequenceCase());
  assert.equal(finaleSequence.afterFinaleShow.finaleVisible, true,
    `${label}: Final Station cinematic did not open`);
  assert.equal(finaleSequence.afterFinaleShow.honorsVisible, false,
    `${label}: honor wall mounted underneath the Final Station cinematic`);
  assert.equal(finaleSequence.afterFinaleShow.pending, true,
    `${label}: successful result did not queue its ceremony`);
  assert.match(finaleSequence.afterFinaleShow.continueLabel, /猛男勋章|继续游戏|查看/,
    `${label}: Final Station action does not explain the next result beat`);
  assert.equal(finaleSequence.afterFinaleShow.mobileControlsHidden, true,
    `${label}: mobile controls leaked into the Final Station presentation`);
  assert.equal(finaleSequence.afterFinaleShow.hudHidden, true,
    `${label}: race HUD leaked into the Final Station presentation`);
  assert.equal(finaleSequence.afterFinaleShow.towerHidden, true,
    `${label}: race tower leaked into the Final Station presentation`);
  assert.equal(finaleSequence.finaleContinue.visible, true,
    `${label}: Final Station did not expose its next-step action`);
  assert.equal(finaleSequence.finaleContinue.enabled, true,
    `${label}: Final Station next-step action stayed disabled after its read time`);
  assert.equal(finaleSequence.finaleContinue.inViewport, true,
    `${label}: Final Station next-step action fell outside the ${label} viewport`);
  assert.ok(finaleSequence.finaleContinue.width >= (mobile ? 180 : 160),
    `${label}: Final Station next-step action is too small to discover or tap`);
  assert.equal(finaleSequence.afterContinue.finaleVisible, false,
    `${label}: Final Station remained visible after opening medal ceremony`);
  assert.equal(finaleSequence.afterContinue.medalVisible, true,
    `${label}: medal ceremony did not open after Final Station confirmation`);
  assert.equal(finaleSequence.afterContinue.honorsVisible, false,
    `${label}: honor wall opened when medal ceremony was requested`);
  assert.match(finaleSequence.afterContinue.medalTitle, /猛男/,
    `${label}: medal ceremony title is missing`);
  assert.ok(finaleSequence.afterContinue.historyMedals >= 1,
    `${label}: medal was not recorded in history`);
  assert.equal(finaleSequence.settledBeforeContinue.continueVisible, true,
    `${label}: successful medal ceremony did not expose the next-round action`);
  assert.equal(finaleSequence.settledBeforeContinue.continueDisabled, false,
    `${label}: next-round action stayed disabled`);
  assert.equal(finaleSequence.afterHonorContinue.medalVisible, false,
    `${label}: medal ceremony remained visible after continuing to the next round`);
  assert.equal(finaleSequence.afterHonorContinue.finaleVisible, false,
    `${label}: finale overlay remained visible after continuing to the next round`);
  assert.equal(finaleSequence.afterHonorContinue.racePhase, 'resume-countdown',
    `${label}: next-round action did not enter the resume countdown`);
  assert.equal(finaleSequence.afterHonorContinue.flightsCleared, 7,
    `${label}: next-round action reset the completed flight progress`);
  console.log(`${label} finale sequence: cinematic-only -> macho-medal-ceremony -> next-round countdown`);

  const autoSequence = await page.evaluate(() => window.__harness.finaleHonorSequenceCase(false, true));
  assert.equal(autoSequence.afterHonorContinue.medalVisible, false,
    `${label}: medal ceremony did not auto-dismiss after its countdown`);
  assert.equal(autoSequence.afterHonorContinue.racePhase, 'resume-countdown',
    `${label}: medal ceremony auto-continue did not enter the next-round countdown`);
  assert.equal(autoSequence.afterHonorContinue.flightsCleared, 7,
    `${label}: automatic next-round action reset the completed flight progress`);

  const autoFlow = await page.evaluate(() => window.__harness.finaleAutoFlowCase());
  assert.equal(autoFlow.skipVisible, true,
    `${label}: the certificate lost its veteran skip action: ${JSON.stringify(autoFlow)}`);
  assert.deepEqual(autoFlow.utilityLayout.overlap, false,
    `${label}: the certificate utility buttons overlap each other: ${JSON.stringify(autoFlow)}`);
  assert.equal(autoFlow.utilityLayout.count, 2,
    `${label}: the certificate utility row lost an action: ${JSON.stringify(autoFlow)}`);
  assert.ok(autoFlow.utilityLayout.minHeight >= 44,
    `${label}: a certificate utility button is under the tap target: ${JSON.stringify(autoFlow)}`);
  assert.ok(autoFlow.utilityLayout.minWidth >= 80,
    `${label}: a certificate utility button is too narrow to read: ${JSON.stringify(autoFlow)}`);
  assert.equal(autoFlow.utilityLayout.inViewport, true,
    `${label}: a certificate utility button fell outside the frame: ${JSON.stringify(autoFlow)}`);
  assert.match(autoFlow.countdownLabel, /(?:猛男勋章|继续游戏|查看).*[0-9]+\s*秒/,
    `${label}: the certificate did not count itself down to the medal ceremony: ${JSON.stringify(autoFlow)}`);
  assert.equal(autoFlow.autoEntered.finaleVisible, false,
    `${label}: the certificate did not walk itself into the medal ceremony: ${JSON.stringify(autoFlow)}`);
  assert.equal(autoFlow.autoEntered.medalVisible, true,
    `${label}: the unattended result flow stopped before the medal ceremony: ${JSON.stringify(autoFlow)}`);
  assert.equal(autoFlow.autoEntered.honorsVisible, false,
    `${label}: honor wall appeared instead of medal ceremony`);
  assert.equal(autoFlow.autoEntered.continueVisible, true,
    `${label}: the auto-entered medal ceremony lost its next-round action: ${JSON.stringify(autoFlow)}`);
  assert.equal(autoFlow.autoContinued.medalVisible, false,
    `${label}: the auto-entered medal ceremony never returned to the run: ${JSON.stringify(autoFlow)}`);
  assert.equal(autoFlow.autoContinued.racePhase, 'resume-countdown',
    `${label}: the unattended result flow did not resume the same run: ${JSON.stringify(autoFlow)}`);
  assert.equal(autoFlow.autoContinued.flightsCleared, 7,
    `${label}: the unattended result flow reset the completed flight progress: ${JSON.stringify(autoFlow)}`);
  assert.equal(autoFlow.skipped.medalVisible, false,
    `${label}: the veteran shortcut still mounted the medal ceremony: ${JSON.stringify(autoFlow)}`);
  assert.equal(autoFlow.skipped.finaleVisible, false,
    `${label}: the veteran shortcut left the certificate on screen: ${JSON.stringify(autoFlow)}`);
  assert.equal(autoFlow.skipped.racePhase, 'resume-countdown',
    `${label}: the veteran shortcut did not start the next round: ${JSON.stringify(autoFlow)}`);
  assert.equal(autoFlow.skipped.flightsCleared, 7,
    `${label}: the veteran shortcut reset the completed flight progress: ${JSON.stringify(autoFlow)}`);
  assert.equal(autoFlow.confirmed.medalVisible, true,
    `${label}: confirming the certificate did not open the medal ceremony: ${JSON.stringify(autoFlow)}`);
  console.log(`${label} finale auto flow: countdown -> macho medal -> same run`);

  if (mobile) {
    await stage(page, 'ready');
    const modeButton = page.locator('.mobile-mode');
    await modeButton.click();
    for (let sample = 0; sample < 8; sample++) {
      await page.evaluate(() => {
        const event = new Event('deviceorientation');
        Object.defineProperties(event, { beta: { value: 0.6 }, gamma: { value: 0.4 } });
        window.dispatchEvent(event);
      });
      await page.waitForTimeout(45);
    }
    await page.waitForFunction(() => window.__harness.mobileStatus().mode === 'tilt' &&
      window.__harness.mobileStatus().activation === 'ready');
    assert.equal(await modeButton.textContent(), '转向 · 体感',
      `${label}: tilt mode still uses the opaque gravity label`);
    assert.equal(await page.locator('.mobile-tilt-meter-title').textContent(), '体感转向',
      `${label}: tilt meter has no semantic title`);
    assert.equal(await page.locator('.mobile-tilt-meter').getAttribute('aria-label'),
      '体感转向：向左或向右倾斜手机，标记回中时船直行',
      `${label}: tilt meter lost its interaction description`);
    assert.deepEqual(await page.locator('.mobile-tilt-meter-left, .mobile-tilt-meter-center, .mobile-tilt-meter-right').allTextContents(),
      ['左', '回中', '右'], `${label}: tilt meter direction labels drifted`);
    await modeButton.click();
    await page.waitForFunction(() => window.__harness.mobileStatus().mode === 'touch');

    // Phones never render below CSS resolution: feeding a sustained slow frame
    // must land on the 1.0x floor, not the performance profile's old 0.5x mush.
    const governor = await page.evaluate(() => window.__harness.qualityGovernorCase());
    assert.ok(governor.soloFloor >= 1 - 1e-6,
      `${label}: a slow full-screen frame shaved the phone below CSS resolution: ${JSON.stringify(governor)}`);
    assert.ok(governor.minPixelRatio >= 1 - 1e-6,
      `${label}: the phone render floor dropped below CSS resolution: ${JSON.stringify(governor)}`);
    assert.ok(governor.goodClimb > governor.start,
      `${label}: sustained good frames did not earn sharpness back: ${JSON.stringify(governor)}`);
    console.log(`${label} resolution governor: floor ${governor.soloFloor}, ` +
      `good-frame climb ${governor.start} -> ${governor.goodClimb}`);
  }

  if (!mobile) {
    const blast = await page.evaluate(() => window.__harness.missileBlastCase());
    assert.equal(blast.activeAfterSpawn, 1,
      `${label}: a near-miss spawned no visible detonation: ${JSON.stringify(blast)}`);
    assert.equal(blast.activeAfterLifetime, 0,
      `${label}: detonations did not retire to zero active blasts: ${JSON.stringify(blast)}`);

    // A freeze must be classifiable after the fact: browser-side gap, shader
    // compile (prog+), texture upload (tex+), governor shift (pr) and sim
    // catch-up all journal with their tag; healthy frames stay silent.
    const stalls = await page.evaluate(() => window.__harness.stallJournalCase());
    assert.equal(stalls.healthyJournaled, false,
      `${label}: a healthy frame landed in the stall journal: ${JSON.stringify(stalls)}`);
    assert.ok(stalls.journaled >= 5 && stalls.journaled <= stalls.ringCapacity,
      `${label}: stall journal ring misbehaved: ${JSON.stringify(stalls)}`);
    const tags = stalls.classified.map((entry) => entry.ctx).join(' | ');
    assert.ok(tags.includes('prog+2'), `${label}: shader-compile stall lost its prog tag: ${tags}`);
    assert.ok(tags.includes('tex+1'), `${label}: texture-upload stall lost its tex tag: ${tags}`);
    assert.ok(tags.includes('pr1.50>1.15'), `${label}: governor-shift stall lost its pr tag: ${tags}`);
    assert.ok(tags.includes('simcatchup'), `${label}: sim catch-up stall lost its tag: ${tags}`);
    const browserSide = stalls.classified.find((entry) => entry.gap === 210);
    assert.ok(browserSide && browserSide.render === 9 && browserSide.other === 197,
      `${label}: browser-side stall misaccounted: ${JSON.stringify(browserSide)}`);

    const offCourse = await page.evaluate(() => window.__harness.offCourseRecoveryCase());
    assert.ok(offCourse.distanceM > offCourse.hardEdgeM,
      `${label}: off-course case did not cross the surface hard edge: ${JSON.stringify(offCourse)}`);
    assert.deepEqual(offCourse.at14_9, { elapsedS: 14.9, phase: 'racing', warning: 'off_course' },
      `${label}: surface recovery window ended before 14.9s`);
    assert.ok(offCourse.failureAfterS >= 15 && offCourse.failureAfterS <= 15 + 1 / 60 + 1e-9,
      `${label}: off-course failure left the 15s fixed-step boundary: ${JSON.stringify(offCourse)}`);
    assert.equal(offCourse.phase, 'defeated', `${label}: sustained off-course run did not end`);
    assert.equal(offCourse.reason, 'off_course', `${label}: sustained off-course reason drifted`);
    console.log(`desktop off-course: distance=${offCourse.distanceM.toFixed(2)}m ` +
      `at14.9=${offCourse.at14_9.phase}/${offCourse.at14_9.warning} ` +
      `failedAt=${offCourse.failureAfterS.toFixed(3)}s reason=${offCourse.reason}`);

    const finalEligibility = await page.evaluate(() => window.__harness.finalEligibilityCase());
    assert.deepEqual(finalEligibility.unqualifiedFinishedIds, [],
      `${label}: an under-qualified rival crossed Final and changed the ranking: ${JSON.stringify(finalEligibility)}`);
    assert.deepEqual(finalEligibility.qualifiedFinishedIds, [0, 1],
      `${label}: a qualified rival lost its legitimate Final crossing: ${JSON.stringify(finalEligibility)}`);
    assert.deepEqual(finalEligibility.finishOrder, [1, 0],
      `${label}: Final crossing order did not use the qualified photo finish: ${JSON.stringify(finalEligibility)}`);
    assert.equal(finalEligibility.phase, 'finished', `${label}: qualified player did not finish Final`);
    assert.equal(finalEligibility.playerPlace, 2,
      `${label}: player place no longer reflects the qualified rival's earlier crossing: ${JSON.stringify(finalEligibility)}`);
    assert.equal(finalEligibility.resultPlace, 2,
      `${label}: result DTO place drifted from the Final crossing order: ${JSON.stringify(finalEligibility)}`);
    console.log(`desktop final eligibility: qualified=${finalEligibility.qualifiedFinishedIds.join(',')} ` +
      `underqualified=${finalEligibility.unqualifiedFinishedIds.length} order=${finalEligibility.finishOrder.join(',')}`);

    const finalCorrection = await page.evaluate(() => window.__harness.finalCorrectionCrossingCase());
    assert.equal(finalCorrection.crossingFinished, true,
      `${label}: a collision correction across the Final portal did not finish the armed run: ${JSON.stringify(finalCorrection)}`);
    assert.equal(finalCorrection.crossingPhase, 'finished',
      `${label}: the corrected Final crossing did not build the finale result: ${JSON.stringify(finalCorrection)}`);
    assert.equal(finalCorrection.shortFinished, false,
      `${label}: a correction short of the Final portal finished the run: ${JSON.stringify(finalCorrection)}`);
    assert.equal(finalCorrection.shortPhase, 'racing',
      `${label}: a correction short of the Final portal changed the race phase: ${JSON.stringify(finalCorrection)}`);
    assert.equal(finalCorrection.teleportFinished, false,
      `${label}: a teleport-scale jump across Final finished the run: ${JSON.stringify(finalCorrection)}`);
    assert.equal(finalCorrection.teleportPhase, 'racing',
      `${label}: a teleport-scale jump across Final changed the race phase: ${JSON.stringify(finalCorrection)}`);
    console.log(`${label} final correction crossing: corrected=${finalCorrection.crossingFinished} ` +
      `short=${finalCorrection.shortFinished} teleport=${finalCorrection.teleportFinished}`);

    const missedCrossing = await page.evaluate(() => window.__harness.finalMissedCrossingCase());
    assert.equal(missedCrossing.nearFinished, true,
      `${label}: a continuous qualified contender just beyond the Final portal was not settled: ${JSON.stringify(missedCrossing)}`);
    assert.equal(missedCrossing.nearPhase, 'finished',
      `${label}: the missed Final crossing seatbelt did not build the finale result: ${JSON.stringify(missedCrossing)}`);
    assert.equal(missedCrossing.teleportFinished, false,
      `${label}: a teleport-scale landing beyond Final finished the run: ${JSON.stringify(missedCrossing)}`);
    assert.equal(missedCrossing.wideFinished, false,
      `${label}: a boat beyond Final but outside the gate finished the run: ${JSON.stringify(missedCrossing)}`);
    console.log(`${label} final missed crossing: near=${missedCrossing.nearFinished} ` +
      `teleport=${missedCrossing.teleportFinished} wide=${missedCrossing.wideFinished}`);

    const wideSkim = await page.evaluate(() => window.__harness.finalWidePillarSkimCase());
    assert.equal(wideSkim.pillarSkimFinished, true,
      `${label}: pillar-skim wave trough crossing at 9.5m missed Final: ${JSON.stringify(wideSkim)}`);
    assert.equal(wideSkim.pillarSkimPhase, 'finished',
      `${label}: pillar-skim crossing did not complete finale: ${JSON.stringify(wideSkim)}`);
    assert.equal(wideSkim.outerFinished, true,
      `${label}: outer corridor crossing at 14m missed Final: ${JSON.stringify(wideSkim)}`);
    assert.equal(wideSkim.wideBypassFinished, false,
      `${label}: 20m wide bypass finished Final: ${JSON.stringify(wideSkim)}`);
    assert.equal(wideSkim.correctionFinished, true,
      `${label}: collision correction seatbelt past plane at 9.5m failed: ${JSON.stringify(wideSkim)}`);
    assert.equal(wideSkim.correctionPhase, 'finished',
      `${label}: collision correction seatbelt past plane did not complete finale: ${JSON.stringify(wideSkim)}`);
    console.log(`${label} final pillar skim: skim=${wideSkim.pillarSkimFinished} ` +
      `outer=${wideSkim.outerFinished} correction=${wideSkim.correctionFinished}`);

    const postSetRank = await page.evaluate(() => window.__harness.postSetRankCase());
    assert.ok(postSetRank.progressAfterDriving > postSetRank.progressAtArming,
      `${label}: armed player stopped banking race distance: ${JSON.stringify(postSetRank)}`);
    assert.equal(postSetRank.placeWhileQualified, 1,
      `${label}: qualified player was demoted by unqualified lap progress: ${JSON.stringify(postSetRank)}`);
    assert.equal(postSetRank.flightsCleared, 7 + 1,
      `${label}: the extra authored route did not clear: ${JSON.stringify(postSetRank)}`);
    assert.equal(postSetRank.placeAfterExtraRoute, 1,
      `${label}: clearing one more route dropped the set-qualified leader: ${JSON.stringify(postSetRank)}`);
    console.log(`${label} post-set rank: place ${postSetRank.placeWhileQualified} -> ` +
      `${postSetRank.placeAfterExtraRoute} progress ${postSetRank.progressAtArming} -> ` +
      `${postSetRank.progressAfterDriving} (rival ${postSetRank.bestRivalProgress})`);

    const singleHonors = await page.evaluate(() => window.__harness.singleHonorCase());
    assert.equal(singleHonors.mode, 'single', `${label}: single result envelope was not marked single`);
    assert.equal(singleHonors.seatCount, 1, `${label}: single result envelope gained a phantom seat`);
    assert.equal(singleHonors.wallVisible, true, `${label}: single-player honor wall did not open`);
    assert.equal(singleHonors.medalIconVisible, false,
      `${label}: macho medal icon remained visible when defeated before gate 3`);
    assert.equal(singleHonors.wallTitle, '成就墙',
      `${label}: wall title should be 成就墙 when defeated before gate 3`);
    assert.doesNotMatch(singleHonors.wallKicker, /猛男勋章/,
      `${label}: wall kicker should not mention 猛男勋章 when defeated before gate 3`);
    assert.equal(singleHonors.standingCount, 6, `${label}: single honor wall lost the six-racer standings`);
    assert.equal(singleHonors.resultPlace, 6,
      `${label}: failure result used a stale pre-failure place: ${JSON.stringify(singleHonors)}`);
    assert.ok(singleHonors.cardCount >= 2,
      `${label}: single-player honors did not retain the earned cards: ${JSON.stringify(singleHonors)}`);
    assert.equal(singleHonors.spotlight, '金币猎手',
      `${label}: single-player Play of the Run did not select the highest earned card`);
    assert.equal(singleHonors.score, 220, `${label}: single honor score did not settle through the result DTO`);
    assert.deepEqual(singleHonors.counts, { 'target.coin': 1, 'flight.ace': 1 },
      `${label}: single honor counts drifted: ${JSON.stringify(singleHonors)}`);
    assert.equal(singleHonors.awardCount, 2, `${label}: single honor awards were duplicated or dropped`);
    assert.equal(singleHonors.failureLesson.visible, true,
      `${label}: failed result skipped the focused failure review`);
    assert.match(singleHonors.failureLesson.reason, /撞柱/,
      `${label}: failure review lost its concrete failure reason`);
    assert.match(singleHonors.failureLesson.copy, /空刹|轻调|中点/,
      `${label}: failure review lost its actionable recommendation`);
    assert.match(singleHonors.failureLesson.action, /查看成就墙|看高光/,
      `${label}: failure review action did not explain the next result beat`);
    assert.equal(singleHonors.continueVisible, false,
      `${label}: failed run incorrectly exposed the next-round action`);
    console.log(`desktop single honors: score=${singleHonors.score} cards=${singleHonors.cardCount}`);

    const continueRank = await page.evaluate(() => window.__harness.finalContinueRankCase());
    assert.equal(continueRank.atFinish.finished, true,
      `${label}: the qualified player did not take the Final portal: ${JSON.stringify(continueRank)}`);
    assert.equal(continueRank.atFinish.resultPlace, 1,
      `${label}: the Final certificate used a stale place: ${JSON.stringify(continueRank)}`);
    assert.ok(continueRank.afterContinue.progress >= continueRank.atFinish.progress,
      `${label}: continuing the run discarded banked lap progress: ${JSON.stringify(continueRank)}`);
    assert.equal(continueRank.afterContinue.place, 1,
      `${label}: the player lost the place it earned at the portal: ${JSON.stringify(continueRank)}`);
    console.log(`${label} final continue rank: place ${continueRank.atFinish.place} -> ` +
      `${continueRank.afterContinue.place} progress ${continueRank.atFinish.progress} -> ` +
      `${continueRank.afterContinue.progress} (rival ${continueRank.afterContinue.bestRivalProgress})`);

    const sparedCircuit = await page.evaluate(() => window.__harness.finalSparedCircuitCase());
    assert.deepEqual(sparedCircuit.sparedMidLap, {
      armedAtGate7: true, finished: true, phase: 'finished', flightsCleared: 6,
    }, `${label}: Final failed to arm/settle on Gate 7 after an earlier spared clip: ${JSON.stringify(sparedCircuit)}`);
    assert.deepEqual(sparedCircuit.sparedFinalGate, {
      armedMidTumble: true, finished: true, phase: 'finished', flightsCleared: 6,
    }, `${label}: Final failed to arm/settle on a spared Gate 7 clip: ${JSON.stringify(sparedCircuit)}`);
    assert.deepEqual(sparedCircuit.turnaround, {
      finishedWideBypass: false,
      backwardsFinished: true,
      backwardsPhase: 'finished',
      cursorAfterContinue: 7,
      cursorMod: 0,
      flightsClearedAfterContinue: 8,
      finalArmedAfterContinue: false,
    }, `${label}: turnaround finish or post-continue Gate 1 alignment failed: ${JSON.stringify(sparedCircuit)}`);
    assert.deepEqual(sparedCircuit.round2Spared, {
      armedAtRound2Start: false, armedAtRound2Gate7: true, finished: true, phase: 'finished',
    }, `${label}: Round 2 Final failed to arm/settle at Gate 7: ${JSON.stringify(sparedCircuit)}`);
    console.log(`${label} final spared-circuit & turnaround: ok`);
  }

  const introCase = await page.evaluate(() => window.__harness.introPrologueCase());
  assert.deepEqual(introCase.gatedBeforeLaunch, { awaitingGesture: true, elapsed: 0 }, `${label}: intro auto-advanced without user gesture`);
  assert.deepEqual(introCase.afterGestureLaunch, { awaitingGesture: false, elapsedGt0: true }, `${label}: intro failed to launch from user gesture`);
  assert.equal(introCase.snaps.length, 6, `${label}: expected 6 intro snaps`);
  assert.deepEqual(
    introCase.snaps.map((s) => s.actIndex),
    [1, 2, 3, 4, 5, 6],
    `${label}: intro act indices drifted: ${JSON.stringify(introCase.snaps)}`,
  );
  assert.deepEqual(
    introCase.snaps.map((s) => s.shaderAct),
    [0, 1, 2, 3, 4, 5],
    `${label}: intro shaderAct indices drifted`,
  );
  assert.deepEqual(
    introCase.snaps.map((s) => s.needsLiveScene),
    [false, false, false, true, true, true],
    `${label}: intro needsLiveScene schedule drifted`,
  );
  assert.equal(introCase.snaps[0].marqueeVisible, false, `${label}: marquee leaked outside Act 2`);
  assert.equal(introCase.snaps[1].marqueeVisible, true, `${label}: Act 2 rolling 6-driver marquee did not engage`);
  assert.equal(introCase.snaps[4].slitHold, true, `${label}: Act 5 silent slit hold did not engage`);
  assert.equal(introCase.snaps[4].slotAZh, '', `${label}: Act 5 silent slit must stay empty`);
  assert.equal(introCase.snaps[5].slotAZh, '是男人，就飞三次。', `${label}: Act 6 dawn catchphrase drifted`);
  assert.deepEqual(introCase.afterComplete, {
    active: false, passActive: false, driverSelectVisible: true,
  }, `${label}: natural intro completion did not hand off to driverSelect`);
  assert.deepEqual(introCase.afterSkip, {
    activeMidReplay: true, active: false, passActive: false, driverSelectVisible: true,
  }, `${label}: replay + skip did not return cleanly to driverSelect`);
  console.log(`${label} intro-prologue 6-act contract: ok`);

  await stage(page, 'lighthouse-inspection');
  const lighthouse = await page.evaluate(() => window.__harness.lighthouseState());
  assert.deepEqual({
    x: lighthouse.x,
    z: lighthouse.z,
    height: lighthouse.height,
    daylightBeam: lighthouse.daylightBeam,
    solidMeshes: lighthouse.solidMeshes,
    effectMeshes: lighthouse.effectMeshes,
  }, { x: 110, z: 190, height: 34, daylightBeam: false, solidMeshes: 5, effectMeshes: 4 },
  `${label}: lighthouse landmark contract drifted`);

  const flaps = await page.evaluate(() => window.__harness.flapCase());
  assert.ok(flaps.drift.commonPitch > flaps.neutral.commonPitch + 0.07,
    `${label}: drift did not visibly flare the active aero: ${JSON.stringify(flaps)}`);
  assert.ok(Math.abs(flaps.drift.differential) > 0.09,
    `${label}: drift steering did not split the two flaps: ${JSON.stringify(flaps.drift)}`);
  assert.ok(flaps.driftRelease.commonPitch < flaps.drift.commonPitch - 0.025,
    `${label}: drift release did not begin a damped return: ${JSON.stringify(flaps)}`);
  assert.ok(flaps.flightLeft.airBrake > 0.8 && flaps.flightLeft.commonPitch > 0.18,
    `${label}: real flight air-brake did not deploy the flaps: ${JSON.stringify(flaps.flightLeft)}`);
  assert.ok(Math.abs(flaps.flightLeft.differential) > 0.12 &&
    Math.abs(flaps.flightRight.differential) > 0.12 &&
    Math.sign(flaps.flightLeft.differential) === -Math.sign(flaps.flightRight.differential),
  `${label}: flight steering reversal did not reverse flap differential: ${JSON.stringify(flaps)}`);
  assert.ok(Math.abs(flaps.flightRelease.leftVelocity) + Math.abs(flaps.flightRelease.rightVelocity) > 0.15,
    `${label}: flight-brake release lost its damped motion: ${JSON.stringify(flaps.flightRelease)}`);
  assert.ok(flaps.flightSettled.airBrake < 0.02 &&
    Math.abs(flaps.flightSettled.leftPitch - flaps.flightSettled.leftTarget) < 0.035 &&
    Math.abs(flaps.flightSettled.rightPitch - flaps.flightSettled.rightTarget) < 0.035,
  `${label}: released flaps did not settle onto live trim: ${JSON.stringify(flaps.flightSettled)}`);

  await context.close();
  opened = await openHarness(browser, mobile);
  ({ context, page } = opened);

  // Helmet identity contract: switching drivers rebuilds the rigid helmet on
  // the head bone (no skinned hair rig exists to lose), and every one of the
  // six silhouettes stays distinct.
  for (const [driver, style] of [['tide', 'tailwing'], ['sol', 'brim'], ['reef', 'angular']]) {
    await page.evaluate((id) => window.__harness.selectDriver(id), driver);
    const helmet = await page.evaluate(() => window.__harness.riderHelmetState());
    assert.equal(helmet.style, style, `${label}: ${driver} helmet style was overridden by the initial rider mesh`);
    assert.ok(helmet.visible && helmet.rigid && helmet.shellVertices > 0 && helmet.visorVertices > 0,
      `${label}: ${driver} rigid helmet lost its head-bone mount: ${JSON.stringify(helmet)}`);
  }

  // Each smoke mode starts from a fresh context, so restore the baseline
  // profile after proving the helmet replacement paths.
  await page.evaluate(() => window.__harness.selectDriver('axle'));

  // Warm racing shaders on the fresh context across 4 rAF commits before starting
  // the 5.65 s wall-clock radio broadcast animation so SwiftShader does not stall
  // past the entire visible hold window in a single compositor commit.
  await stage(page, 'start');
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))));

  // The broadcast animation is the full 5.65 s slide-in/hold/slide-out
  // lifecycle, so any fixed clock offset samples a random phase of it
  // (mid-slide, or already exited off-screen). Wait until the card is
  // actually presenting inside the viewport; the assertions below still
  // decide pass/fail — a card that never presents correctly times out here
  // and fails them as before.
  await stage(page, 'radio-technique', 700);
  await page.waitForFunction(() => {
    const el = document.querySelector('.race-radio.broadcast.on');
    if (!(el instanceof HTMLElement) || el.classList.contains('blocked')) return false;
    if (!(Number(getComputedStyle(el).opacity) > 0)) return false;
    const r = el.getBoundingClientRect();
    return r.left >= 0 && r.right <= window.innerWidth && r.top >= 0 && r.bottom <= window.innerHeight;
  }, null, { timeout: 15000 }).catch(() => {});
  // Measure one active card atomically: cross-frame rectangles can disagree
  // during its slide animation. Visible CJK glyphs can extend below a tight
  // line box without clipping (Windows: scrollHeight 39 vs clientHeight 37).
  // Check the real text/column/card/viewport and clipping ancestors instead.
  await page.evaluate(() => document.fonts.ready);
  const radioSnapshot = await page.evaluate(() => {
    const card = document.querySelector('.race-radio.broadcast.on:not(.blocked)');
    const copy = card?.querySelector('.race-radio-copy');
    const body = card?.querySelector('.race-radio-body');
    const avatar = card?.querySelector('.race-radio-avatar');
    if (!(card instanceof HTMLElement) || !(copy instanceof HTMLElement) || !(body instanceof HTMLElement) ||
        !(avatar instanceof HTMLElement)) return null;
    const rect = (r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height });
    const radio = rect(card.getBoundingClientRect());
    const radioCopy = rect(copy.getBoundingClientRect());
    const radioBody = rect(body.getBoundingClientRect());
    const avatarRect = avatar.getBoundingClientRect();
    const style = getComputedStyle(card);
    const inner = {
      left: radio.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
      right: radio.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight),
      top: radio.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop),
      bottom: radio.bottom - parseFloat(style.borderBottomWidth) - parseFloat(style.paddingBottom),
    };
    const violations = [];
    const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
    let textRects = 0;
    for (let node; (node = walker.nextNode());) {
      if (!node.textContent.trim()) continue;
      const range = document.createRange(); range.selectNodeContents(node);
      for (const r of range.getClientRects()) {
        textRects++;
        const fail = (reason) => violations.push({ reason, text: node.textContent, rect: rect(r) });
        if (r.left < inner.left - 1 || r.right > inner.right + 1 || r.top < inner.top - 1 || r.bottom > inner.bottom + 1) fail('card-content');
        if (r.left < radioCopy.left - 1 || r.right > radioCopy.right + 1) fail('copy-column');
        if (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1) fail('viewport');
        if (r.left < avatarRect.right - 1 && r.right > avatarRect.left + 1 &&
            r.top < avatarRect.bottom - 1 && r.bottom > avatarRect.top + 1) fail('avatar-overlap');
        for (let ancestor = node.parentElement; ancestor; ancestor = ancestor.parentElement) {
          const cs = getComputedStyle(ancestor); const ar = ancestor.getBoundingClientRect();
          const left = ar.left + ancestor.clientLeft, top = ar.top + ancestor.clientTop;
          const clipX = ['hidden', 'clip', 'auto', 'scroll'].includes(cs.overflowX);
          const clipY = ['hidden', 'clip', 'auto', 'scroll'].includes(cs.overflowY);
          if ((clipX && (r.left < left - 1 || r.right > left + ancestor.clientWidth + 1)) ||
              (clipY && (r.top < top - 1 || r.bottom > top + ancestor.clientHeight + 1))) fail(`clipping-ancestor:${ancestor.className}`);
        }
      }
    }
    const metrics = (el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight });
    return { radio, radioCopy, radioBody, textRects, violations,
      visible: style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0,
      metrics: { copy: metrics(copy), body: metrics(body) } };
  });
  assert.ok(radioSnapshot?.visible && radioSnapshot.textRects > 0, `${label}: radio did not present readable content`);
  const { radio, radioCopy, radioBody } = radioSnapshot;
  const viewport = page.viewportSize();
  assert.ok(radio.left >= 0 && radio.right <= viewport.width && radio.top >= 0 && radio.bottom <= viewport.height,
    `${label}: radio is outside the viewport: ${JSON.stringify(radio)}`);
  assert.ok(radioBody.left >= radioCopy.left && radioBody.right <= radioCopy.right + 1 &&
    radioBody.top >= radioCopy.top && radioBody.bottom <= radioCopy.bottom + 1,
    `${label}: radio copy overflows its column: ${JSON.stringify(radioSnapshot)}`);
  assert.deepEqual(radioSnapshot.violations, [], `${label}: radio text is clipped or overlaps: ${JSON.stringify(radioSnapshot)}`);
  if (mobile) {
    const radioCenter = (radio.left + radio.right) / 2;
    const copyCenterDelta = Math.abs((radioCopy.left + radioCopy.right) / 2 - radioCenter);
    const bodyCenterDelta = Math.abs((radioBody.left + radioBody.right) / 2 - radioCenter);
    const copyStyle = await elementStyle(page, '.race-radio-copy');
    const bodyStyle = await elementStyle(page, '.race-radio-body');
    assert.ok(copyCenterDelta <= 1 && bodyCenterDelta <= 1,
      `${label}: radio copy is not centered on the whole card: ${JSON.stringify({ copyCenterDelta, bodyCenterDelta })}`);
    assert.equal(copyStyle.textAlign, 'center', `${label}: radio copy text is not centered`);
    assert.equal(bodyStyle.whiteSpace, 'normal', `${label}: radio body cannot wrap naturally`);
    assert.ok(radio.right <= viewport.width * 0.42, `${label}: radio left the mobile safe lane: ${JSON.stringify(radio)}`);
    for (const selector of ['.mobile-mode', '[data-mobile-action="left"]', '[data-mobile-action="right"]',
      '[data-mobile-action="flight"]', '[data-mobile-action="drift"]']) {
      assert.equal(intersects(radio, await elementRect(page, selector), 8), false,
        `${label}: radio overlaps ${selector}`);
    }
  }

  await stage(page, 'start');
  const pose = await page.evaluate(() => window.__harness.riderPoseState());
  for (const [side, arm] of Object.entries(pose)) {
    assert.ok(arm.handGrip <= 0.025 && arm.elbowAngle >= 0 && arm.elbowAngle <= 0.65 &&
      arm.elbowForward >= 0.14 && arm.elbowForward <= 0.36 && arm.elbowOut >= 0 && arm.elbowOut <= 0.13,
    `${label}: ${side} rider arm lost its grip/pole solve: ${JSON.stringify(pose)}`);
  }
  const state = await page.evaluate(() => window.__harness.playerState());
  const render = await renderEvidence(page);
  assert.equal(state.phase, 'racing', `${label}: start did not reach racing`);
  if (mobile) {
    // Active two-thumb play owns page gestures: iOS maps two quick taps to
    // page zoom without gesturestart, so the second tap's defaults are
    // cancelled while its own pointer flow and held pointers stay untouched.
    await page.waitForFunction(() => window.__harness.mobileStatus().controlPhase === 'racing');
    const gestureGuard = await page.evaluate(() => {
      const target = document.querySelector('[data-mobile-action="drift"]');
      if (!(target instanceof HTMLElement)) return { missing: true };
      const tap = (identifier) => {
        const touch = new Touch({ identifier, target });
        const start = new TouchEvent('touchstart', {
          bubbles: true, cancelable: true, touches: [touch], changedTouches: [touch], targetTouches: [touch],
        });
        const end = new TouchEvent('touchend', {
          bubbles: true, cancelable: true, touches: [], changedTouches: [touch], targetTouches: [],
        });
        target.dispatchEvent(start);
        target.dispatchEvent(end);
        return { start: start.defaultPrevented, end: end.defaultPrevented };
      };
      const status = () => window.__harness.mobileStatus();
      const before = Number(status().gestureSuppressions);
      const pinch = new Event('gesturestart', { bubbles: true, cancelable: true });
      target.dispatchEvent(pinch);
      const pinchPrevented = pinch.defaultPrevented;
      const first = tap(41);
      const second = tap(42);
      const after = Number(status().gestureSuppressions);
      // Capture-rejecting WebViews leave no element-level pointerup when the
      // finger lifts off the button; the window boundary must free the slot.
      const down = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 77 });
      target.dispatchEvent(down);
      const heldAfterDown = target.classList.contains('held');
      const up = new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 77 });
      window.dispatchEvent(up);
      const heldAfterWindowUp = target.classList.contains('held');
      return {
        ...first, secondStart: second.start, secondEnd: second.end,
        pinchPrevented, delta: after - before, heldAfterDown, heldAfterWindowUp,
        scale: Number(status().pageScale),
      };
    });
    assert.equal(gestureGuard.missing ?? false, false,
      `${label}: mobile drift control is missing during racing`);
    assert.equal(gestureGuard.pinchPrevented, true,
      `${label}: racing pinch gestures must stay suppressed: ${JSON.stringify(gestureGuard)}`);
    assert.deepEqual(
      [gestureGuard.start, gestureGuard.end, gestureGuard.secondStart, gestureGuard.secondEnd],
      [false, false, true, true],
      `${label}: racing double tap must cancel only the second tap's defaults: ${JSON.stringify(gestureGuard)}`);
    assert.equal(gestureGuard.delta, 2,
      `${label}: pinch + double-tap suppression counts drifted: ${JSON.stringify(gestureGuard)}`);
    assert.equal(gestureGuard.heldAfterDown, true,
      `${label}: a drift press did not mark the control held: ${JSON.stringify(gestureGuard)}`);
    assert.equal(gestureGuard.heldAfterWindowUp, false,
      `${label}: a hold survived its pointer ending at the window boundary: ${JSON.stringify(gestureGuard)}`);
    assert.ok(Math.abs(gestureGuard.scale - 1) < 1e-6,
      `${label}: gesture suppression must not mutate viewport scale: ${JSON.stringify(gestureGuard)}`);
  }
  assert.ok(render && render.width === (mobile ? 844 : 1440) && render.height === (mobile ? 390 : 900),
    `${label}: renderer does not fill the viewport: ${JSON.stringify(render)}`);
  assert.ok(render.lumaRange > 12 && render.opaque > 1800,
    `${label}: renderer appears blank: ${JSON.stringify(render)}`);
  if (!mobile) {
    // The primer is profile-gated. Earlier deterministic stages can teach the
    // bank rule before this visual sample, so close it only when this run
    // actually presents the dismissible card.
    const primerClose = page.locator('.hud-pc-primer.on .hud-pc-primer-close:not([hidden])');
    if (await primerClose.count()) await primerClose.click();
  }
  if (!mobile) await page.evaluate(() => { window.__harness.advance(1 / 60); window.__harness.render(); });

  await stage(page, 'flight-ready');
  assert.equal(await page.locator('.hud-flight-token').count(), 3, `${label}: inventory rack is not capped at three`);
  assert.equal(await page.locator('.hud-driver-power:not([hidden]) .hud-driver-stock').count(), 3,
    `${label}: near-boat inventory rack is not capped at three`);
  const driverPower = await elementRect(page, '.hud-driver-power.on');
  assert.ok(driverPower && (driverPower.right < viewport.width * 0.48 || driverPower.left > viewport.width * 0.52),
    `${label}: near-boat stock still covers the central rider lane: ${JSON.stringify(driverPower)}`);
  if (mobile) {
    for (const selector of ['[data-mobile-action="flight"]', '[data-mobile-action="drift"]']) {
      assert.equal(intersects(driverPower, await elementRect(page, selector), 8), false,
        `${label}: near-boat stock overlaps ${selector}`);
    }
  }

  await stage(page, 'flight-stock-full');
  const fullInventory = await page.evaluate(() => window.__harness.playerState().flightCharges);
  assert.equal(fullInventory, 3, `${label}: runtime inventory cap is not three`);

  const honorTarget = await page.evaluate(() => window.__harness.honorTargetCase());
  assert.ok(honorTarget.targetY < 2.5 && honorTarget.maxTargetY < 3,
    `${label}: honor targets still read as airborne objects: ${JSON.stringify(honorTarget)}`);
  assert.equal(honorTarget.surfaceLayoutValid, true,
    `${label}: honor targets overlap an authored flight span: ${JSON.stringify(honorTarget)}`);
  assert.ok(honorTarget.minTargetLateral >= 4.5,
    `${label}: honor targets drifted back onto the flight line: ${JSON.stringify(honorTarget)}`);
  assert.equal(honorTarget.targetKinds, 'coin,coin,coin,coin,coin,coin',
    `${label}: live honor props are not all coins: ${JSON.stringify(honorTarget)}`);
  assert.ok(honorTarget.minCoinStartDistanceU >= 0.1,
    `${label}: a coin leaked into the start/finish buffer: ${JSON.stringify(honorTarget)}`);
  assert.equal(honorTarget.centerHits, 2,
    `${label}: straight target contact was not classified as center telemetry: ${JSON.stringify(honorTarget)}`);
  assert.equal(honorTarget.chargesBeforeFirst, 0,
    `${label}: honor target diagnostic did not start empty: ${JSON.stringify(honorTarget)}`);
  assert.equal(honorTarget.chargesAfterFirst, 0,
    `${label}: target contact secretly granted a flight charge: ${JSON.stringify(honorTarget)}`);
  assert.equal(honorTarget.chargesBeforeSecond, 3,
    `${label}: full inventory setup failed: ${JSON.stringify(honorTarget)}`);
  assert.equal(honorTarget.chargesAfterSecond, 3,
    `${label}: target contact changed a full flight inventory: ${JSON.stringify(honorTarget)}`);
  assert.equal(honorTarget.boostingAfterSecond, false,
    `${label}: target contact secretly activated BOOST: ${JSON.stringify(honorTarget)}`);
  assert.ok(honorTarget.firstHonorDelta > 0 && honorTarget.secondHonorDelta > 0,
    `${label}: physical target contacts did not award honors: ${JSON.stringify(honorTarget)}`);
  assert.equal(honorTarget.edgeHits, 1,
    `${label}: a grazing target line was not classified as edge-only: ${JSON.stringify(honorTarget)}`);
  assert.equal(honorTarget.flightCharges, 0,
    `${label}: a grazing target line incorrectly changed the flight inventory: ${JSON.stringify(honorTarget)}`);
  console.log(`${label} surface honor props: center=${honorTarget.centerHits} ` +
    `edge=${honorTarget.edgeHits} charges=${honorTarget.chargesAfterSecond} score=${honorTarget.honorScore}`);

  // Coin pickups deliberately show no popup card (feedback is sound + burst
  // pool + camera punch). The hit above must still have recorded the honor,
  // and no honor-coin card may appear on any device.
  await stage(page, 'honor-coin-hit', 120);
  const coinCard = await page.evaluate(() => {
    const root = document.querySelector(".hud-impact[data-kind='honor-coin']");
    return { present: root instanceof HTMLElement, on: root?.classList.contains('on') ?? false };
  });
  assert.deepEqual(coinCard, { present: false, on: false },
    `${label}: coin pickup raised a popup card after the card was removed: ${JSON.stringify(coinCard)}`);

  await stage(page, 'flight-extension-spool', 280, false);
  const courseBuoys = await page.evaluate(() => window.__harness.buoyState());
  assert.equal(courseBuoys.length, 16,
    `${label}: only the eight authored checkpoint pairs may remain physical`);
  assert.ok(courseBuoys.every((state) => state.kind === 'checkpoint'),
    `${label}: flight navigation created a physical buoy`);
  assert.ok(courseBuoys.every((state) => state.visible),
    `${label}: a physical surface-route buoy disappeared with virtual flight guidance`);
  if (!mobile) await page.waitForFunction(() => {
    const prompt = document.querySelector('.hud-flight-prompt.extend.on');
    return prompt instanceof HTMLElement && Number(getComputedStyle(prompt).opacity) > 0.5;
  });
  if (mobile) {
    const contract = await page.evaluate(() => {
      const face = document.querySelector('[data-mobile-action="flight"] span');
      const rule = face?.querySelector('small');
      if (!(face instanceof HTMLElement) || !(rule instanceof HTMLElement)) return null;
      const a = face.getBoundingClientRect();
      const b = rule.getBoundingClientRect();
      return { rule: rule.textContent?.trim() ?? '', aria: face.parentElement?.getAttribute('aria-label') ?? '',
        fits: b.left >= a.left && b.right <= a.right && b.top >= a.top && b.bottom <= a.bottom &&
          rule.scrollWidth <= rule.clientWidth + 1 && rule.scrollHeight <= rule.clientHeight + 1 };
    });
    assert.ok(contract?.fits, `${label}: mobile extension rule left or overflowed its flight control`);
    assert.match(contract?.rule ?? '', /每飞.*1\s*次/, `${label}: mobile extension limit is missing`);
    assert.match(contract?.aria ?? '', /起飞.*一次.*续航.*一次/, `${label}: mobile action detail is missing`);
  } else {
    const contract = await page.evaluate(() => {
      const prompt = document.querySelector('.hud-flight-prompt.extend.on');
      const rule = prompt?.querySelector('.hud-flight-prompt-rule');
      if (!(prompt instanceof HTMLElement) || !(rule instanceof HTMLElement)) return null;
      const style = getComputedStyle(prompt);
      return { rule: rule.textContent?.trim() ?? '', opacity: Number(style.opacity),
        visible: style.visibility === 'visible' && Number(style.opacity) > 0.5,
        fits: prompt.scrollWidth <= prompt.clientWidth + 1 && prompt.scrollHeight <= prompt.clientHeight + 1 &&
          rule.scrollWidth <= rule.clientWidth + 1 && rule.scrollHeight <= rule.clientHeight + 1 };
    });
    assert.ok(contract?.visible && contract.fits,
      `${label}: desktop extension prompt is hidden or overflows: ${JSON.stringify(contract)}`);
    assert.match(contract?.rule ?? '', /最多.*2\s*格.*起飞\s*1.*续航\s*1/,
      `${label}: desktop flight-consumption rule is missing`);
  }

  await freezeFlightExtensionImpact(page);
  await page.waitForTimeout(160);
  const impact = await elementRect(page, ".hud-impact[data-kind='flight-extend'].on .hud-impact-copy");
  const impactStyle = await elementStyle(page, ".hud-impact[data-kind='flight-extend'].on .hud-impact-copy");
  const impactContract = await page.evaluate(() => {
    const copy = document.querySelector(".hud-impact[data-kind='flight-extend'].on .hud-impact-copy");
    const title = copy?.querySelector('.hud-impact-title');
    return copy instanceof HTMLElement ? {
      animationName: copy.dataset.harnessAnimationName ?? '',
      animationDuration: copy.dataset.harnessAnimationDuration ?? '',
      title: title?.textContent?.trim() ?? '',
      titleSize: title instanceof HTMLElement ? getComputedStyle(title).fontSize : '',
    } : null;
  });
  // As with radio text, a visible glyph below its line box is not clipping.
  // Preserve the width/viewport/placement contracts and check every real clip.
  const impactFlow = await page.evaluate(() => {
    const copy = document.querySelector(".hud-impact[data-kind='flight-extend'].on .hud-impact-copy");
    if (!(copy instanceof HTMLElement)) return null;
    const box = copy.getBoundingClientRect(), violations = [];
    const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
    let textRects = 0;
    for (let node; (node = walker.nextNode());) {
      if (!node.textContent.trim()) continue;
      const range = document.createRange(); range.selectNodeContents(node);
      for (const r of range.getClientRects()) {
        textRects++;
        const fail = (reason) => violations.push({ reason, text: node.textContent,
          left: r.left, right: r.right, top: r.top, bottom: r.bottom });
        if (r.left < box.left - 1 || r.right > box.right + 1) fail('copy-width');
        if (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1) fail('viewport');
        for (let p = node.parentElement; p; p = p.parentElement) {
          const style = getComputedStyle(p), bounds = p.getBoundingClientRect();
          const left = bounds.left + p.clientLeft, top = bounds.top + p.clientTop;
          if ((['hidden', 'clip', 'auto', 'scroll'].includes(style.overflowX) &&
              (r.left < left - 1 || r.right > left + p.clientWidth + 1)) ||
              (['hidden', 'clip', 'auto', 'scroll'].includes(style.overflowY) &&
              (r.top < top - 1 || r.bottom > top + p.clientHeight + 1))) fail('clipping-ancestor:' + p.className);
        }
      }
    }
    return { textRects, violations, scrollWidth: copy.scrollWidth, clientWidth: copy.clientWidth,
      scrollHeight: copy.scrollHeight, clientHeight: copy.clientHeight };
  });
  assert.ok(impact && impact.left >= 0 && impact.right <= viewport.width && impact.top >= 0 &&
    impact.bottom <= viewport.height, `${label}: flight extension feedback is outside the viewport: ${JSON.stringify(impact)}`);
  const impactCenter = impact ? (impact.left + impact.right) / 2 : 0;
  assert.ok(impact && Math.abs(impactCenter - viewport.width / 2) <= viewport.width * 0.04,
    `${label}: flight extension feedback left the central sightline: ${JSON.stringify(impact)}`);
  const impactBand = mobile
    ? impact && impact.top >= viewport.height * 0.14 && impact.bottom <= viewport.height * 0.34
    : impact && impact.top >= viewport.height * 0.18 && impact.bottom <= viewport.height * 0.34;
  assert.ok(impactBand, `${label}: flight extension feedback left its above-boat band: ${JSON.stringify(impact)}`);
  assert.ok(impactFlow?.textRects > 0 && impactFlow.violations.length === 0,
    `${label}: flight extension text is clipped: ${JSON.stringify(impactFlow)}`);
  if (mobile) {
    for (const selector of ['.mobile-mode', '[data-mobile-action="left"]', '[data-mobile-action="right"]',
      '[data-mobile-action="flight"]', '[data-mobile-action="drift"]']) {
      assert.equal(intersects(impact, await elementRect(page, selector), 8), false,
        `${label}: flight extension feedback overlaps ${selector}`);
    }
  }
  assert.ok(impactStyle && impactStyle.visibility === 'visible' && Number(impactStyle.opacity) > 0.5,
    `${label}: flight extension feedback is not visibly captured: ${JSON.stringify(impactStyle)}`);
  assert.deepEqual(impactContract, mobile ? {
    animationName: 'hud-flight-extend-copy', animationDuration: '0.72s', title: '续航 +2.4 秒', titleSize: '34px',
  } : {
    animationName: 'hud-impact-copy', animationDuration: '0.72s', title: '续航 +2.4 秒', titleSize: '44px',
  }, `${label}: flight extension presentation contract drifted`);
  assert.equal((await elementStyle(page, '.hud-impact-flash')).display, 'none', `${label}: extension flash must be disabled`);
  assert.equal((await elementStyle(page, '.hud-impact-lines')).display, 'none', `${label}: extension lines must be disabled`);

  // Pressing flight again after the one allowed extension must answer with
  // the once-per-flight rule in the same card, not read as a broken button.
  await page.evaluate(() => window.__harness.setFlightCharges(2));
  await page.evaluate(() => window.__harness.tapFlight());
  await page.evaluate(() => { window.__harness.advance(0.05); window.__harness.render(); });
  // The card's opacity eases in on the wall clock, not the sim clock — wait
  // for the transition instead of sampling a random phase of it.
  await page.waitForFunction(() => {
    const prompt = document.querySelector('.hud-flight-prompt.spent.on');
    return prompt instanceof HTMLElement && Number(getComputedStyle(prompt).opacity) > 0.5;
  }, null, { timeout: 5000 });
  const spent = await page.evaluate(() => {
    const prompt = document.querySelector('.hud-flight-prompt.spent.on');
    const rule = prompt?.querySelector('.hud-flight-prompt-rule');
    if (!(prompt instanceof HTMLElement) || !(rule instanceof HTMLElement)) return null;
    const style = getComputedStyle(prompt);
    return { rule: rule.textContent?.trim() ?? '',
      visible: style.visibility === 'visible' && Number(style.opacity) > 0.5,
      fits: prompt.scrollWidth <= prompt.clientWidth + 1 && prompt.scrollHeight <= prompt.clientHeight + 1 &&
        rule.scrollWidth <= rule.clientWidth + 1 && rule.scrollHeight <= rule.clientHeight + 1 };
  });
  assert.ok(spent?.visible && spent.fits,
    `${label}: spent flight prompt is hidden or overflows: ${JSON.stringify(spent)}`);
  assert.match(spent?.rule ?? '', /每飞限续\s*1\s*次/, `${label}: spent flight prompt lost the once-per-flight rule`);

  // Relaunching from the water must start a fresh flight, never the extension:
  // the scenario itself asserts the post-tap state and throws on regression.
  await stage(page, 'water-contact-reflight', 60);

  await stage(page, 'gate-copy', 80);
  const gateCopy = await page.evaluate(() => ({
    heading: document.querySelector('.hud-results-place')?.textContent?.trim() ?? '',
    reason: document.querySelector('.hud-results-reason')?.textContent?.trim() ?? '',
  }));
  assert.equal(gateCopy.heading, '第 1 飞 · 撞柱', `${label}: gate heading is stale`);
  assert.equal(gateCopy.reason, '撞柱 · 超出门心 1.4m', `${label}: gate evidence is stale`);

  const stats = await page.evaluate(() => window.__harness.stats());
  console.log(`${label}: calls=${stats.calls} triangles=${stats.triangles} pixels=${stats.drawingPixels} frameMs=${stats.frameMs} lumaRange=${render.lumaRange.toFixed(1)}`);
  const lock = await page.evaluate(async () => {
    const { TacticalReticle } = await import('/src/game/tacticalReticle.ts');
    let active;
    const update = TacticalReticle.prototype.update;
    TacticalReticle.prototype.update = function (...args) {
      active = this;
      return update.apply(this, args);
    };
    try {
      window.__harness.scenario('solo-missile');
      window.__harness.render();
      const firstAngle = active?.object.children[0].rotation.y;
      window.__harness.advance(0.1);
      window.__harness.render();
      const mapped = active?.object.children.filter((child) => child.material?.map).length;
      return { visible: active?.object.visible, mapped,
        moving: firstAngle !== active?.object.children[0].rotation.y };
    } finally { TacticalReticle.prototype.update = update; }
  });
  assert.ok(lock.visible && lock.moving, `${label}: missile lock lost its moving world effect`);
  assert.equal(lock.mapped, 0, `${label}: solo lock recreated the billboard texture`);
  await page.waitForTimeout(300);
  assert.ok(await page.locator('.hud-missile-pip.on').isVisible(), `${label}: launch cue missing`);
  assert.ok(await page.locator('.hud-missile-tutor.on').isVisible(), `${label}: first-missile tutor hint missing`);
  if (mobile) assert.equal(await page.locator('.mobile-mode').isVisible(), false,
    `${label}: steering switch covers the launch cue during racing`);
  const launchArt = await page.locator('.hud-missile-art').evaluate((canvas) => {
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    return pixels.filter((_, index) => index % 4 === 3 && pixels[index] > 0).length;
  });
  assert.ok(launchArt > 1000, `${label}: missile launch illustration is blank`);
  await stage(page, 'ready');
  assert.equal(await page.locator('.hud-missile-pip').evaluate((el) => el.classList.contains('on')), false,
    `${label}: missile cue survives reset`);
  assert.equal(await page.locator('.hud-missile-tutor').evaluate((el) => el.classList.contains('on')), false,
    `${label}: first-missile tutor survives reset`);
  await context.close();
}

async function capture(browser, options) {
  const names = options.scenarios.length ? options.scenarios : ['ready', 'start'];
  mkdirSync(options.out, { recursive: true });
  const { context, page } = await openHarness(browser, options.mobile, options.tilt, options.driver);
  try {
    for (const name of names) {
      await stage(page, name, options.settleMs);
      let render = null;
      let stats = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        render = await renderEvidence(page);
        stats = await page.evaluate(() => window.__harness.stats());
        if (render && render.lumaRange > 8 && Number(stats.calls) > 0) break;
        await page.waitForTimeout(180);
      }
      assert.ok(render && render.lumaRange > 8 && Number(stats?.calls) > 0,
        `${name}: renderer remained blank after retries: ${JSON.stringify({ render, stats })}`);
      const suffix = options.mobile ? (options.tilt ? '-mobile-tilt' : '-mobile') : '';
      const output = path.join(options.out, `${name}${suffix}.png`);
      await page.screenshot({ path: output });
      console.log(`${output}: calls=${stats.calls} triangles=${stats.triangles} pixels=${stats.drawingPixels}`);
    }
  } finally {
    await context.close();
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const server = spawn(process.execPath,
    [path.join(root, 'node_modules/vite/bin/vite.js'), '--port', String(port), '--strictPort'],
    { cwd: root, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, CHOKIDAR_USEPOLLING: '1' } });
  server.stderr.on('data', (data) => process.stderr.write(`[vite] ${data}`));
  let browser;
  try {
    await waitForServer(base);
    browser = await chromium.launch({
      headless: true,
      ...(chromePath ? { executablePath: chromePath } : {}),
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
        '--ignore-gpu-blocklist', '--disable-gpu-sandbox'],
    });
    if (options.verifySmoke) {
      await verifyMode(browser, false);
      await verifyMode(browser, true);
      console.log('smoke contract: OK');
    } else {
      await capture(browser, options);
    }
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
