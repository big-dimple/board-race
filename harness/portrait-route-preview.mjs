/** Actual-route portrait chase-camera regression. Chromium emulation is not a phone. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, copyFileSync, readdirSync, unlinkSync, rmdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.TURN_PORT || 5227);
const base = `http://127.0.0.1:${port}/?harness=1&mobile=1&tod=day`;
const out = path.resolve(root, process.env.TURN_OUT || 'shots/portrait-turn-preview');
const temp = mkdtempSync(path.join(os.tmpdir(), 'board-turn-preview-'));
const executablePath = process.env.CHROME_PATH || [
  '/usr/bin/google-chrome',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
  cwd: root, stdio: 'ignore', windowsHide: true,
});
let browser;
const result = { cases: [], limitations: [
  'The boat is positioned before each selected route, then continuously simulated through approach, flight, landing, recovery and water handoff; this is not a complete race from the start.',
  'Projected path points, material/layer state and unobstructed thumb rectangles are geometric checks, not proof that rendered pixels are not hidden by waves, effects or HUD. Review milestone screenshots.',
  'Chromium mobile emulation and SwiftShader are not physical-phone GPU, thermal, browser-chrome or touch-hardware validation.',
] };

async function waitForServer() {
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw new Error(`Vite exited with ${server.exitCode}`);
    try { if ((await fetch(base)).ok) return; } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('Vite did not start');
}
async function contextPage(viewport) {
  const context = await browser.newContext({ viewport, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(base, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => window.__harness?.ready, null, { timeout: 60000 });
  return { context, page, errors };
}
/** Capture the already-running game objects via read-only harness wrappers.
 * Geometry projections do not prove pixel visibility through waves or effects;
 * the milestone screenshots still require human review. */
async function installRouteProbe(page) {
  await page.evaluate(async () => {
    const { Course } = await import('/src/game/course.ts');
    const { Stage } = await import('/src/core/stage.ts');
    const { waterHeight } = await import('/src/water/waves.ts');
    const probe = window.__turnRouteProbe = {};
    const update = Course.prototype.updateFlightRoute;
    Course.prototype.updateFlightRoute = function (...args) {
      const result = update.apply(this, args);
      probe.course = this; probe.boats = args[1];
      return result;
    };
    const stats = Stage.prototype.stats;
    Stage.prototype.stats = function (...args) {
      probe.stage = this;
      return stats.apply(this, args);
    };
    window.__harness.stats();
    probe.snapshot = (index) => {
      const course = probe.course, stage = probe.stage, boat = probe.boats?.[0];
      if (!course || !stage || !boat) throw new Error('route probe did not capture the live game objects');
      const camera = stage.camera, guide = course.guidanceStatus();
      const def = course.flightRoutes[index], ownedRoute = course.routeForBoat(boat.id);
      const state = boat.state, now = window.__harness.turnViewState().time;
      camera.updateMatrixWorld();
      const controls = ['left', 'right', 'drift', 'flight'].map((name) => {
        const element = document.querySelector(`[data-mobile-action="${name}"]`);
        if (!element) throw new Error(`missing ${name} control`);
        const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return { name, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
          width: rect.width, height: rect.height,
          visible: style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0,
          hit: hit === element || element.contains(hit) };
      });
      const sample = { u: 0, point: state.position.clone(), tangent: state.position.clone(), distance: 0, routeId: 'surface' };
      const surfaceU = guide.playerSurfaceU;
      if (ownedRoute !== 'surface') course.sample(state.position, sample, ownedRoute);
      const flightU = ownedRoute !== 'surface' ? sample.u : Math.max(def.entryU, surfaceU);
      const project = (routeId, startU, aheadM, endU) => {
        let u = startU + aheadM / course.length;
        if (endU !== null) u = Math.min(endU, u);
        else u = ((u % 1) + 1) % 1;
        const point = course.routePointAt(routeId, u, state.position.clone());
        if (routeId === 'surface' || (state.flightPhase === 'surface' && state.flightRouteState === 'passed')) {
          point.y = waterHeight(point.x, point.z, now) + 0.14;
        }
        const inFront = point.clone().applyMatrix4(camera.matrixWorldInverse).z < -0.1;
        const ndc = point.clone().project(camera);
        const x = (ndc.x + 1) * innerWidth / 2, y = (1 - ndc.y) * innerHeight / 2;
        const inside = inFront && ndc.z >= -1 && ndc.z <= 1 && x >= 0 && x <= innerWidth && y >= 0 && y <= innerHeight;
        const thumb = controls.find((box) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)?.name ?? null;
        const forwardMeters = routeId === 'surface' ? aheadM : Math.max(0, (u - startU) * course.length);
        return { u, aheadM, forwardMeters, x, y, inside, thumb, unblocked: inside && !thumb && forwardMeters > 2 };
      };
      const surface = [20, 40, 65].map((m) => project('surface', surfaceU, m, null));
      const flight = [20, 40, 65].map((m) => project(def.id, flightU, m, def.exitU));
      const upcoming = [10, 30, 50].map((m) => project(def.id, def.entryU, m, def.exitU));
      const green = course.object.getObjectByName('racing-line');
      const greenColor = green?.material?.uniforms?.uColor?.value;
      const visibleInCamera = (mesh) => {
        for (let node = mesh; node; node = node.parent) if (!node.visible) return false;
        return Boolean(mesh && camera.layers.test(mesh.layers) && mesh.material?.visible !== false);
      };
      const ribbon = course.object.getObjectByName(`${def.id}-ribbon`);
      const anchor = def.nodes.reduce((best, node) => Math.abs(node.lateral) > Math.abs(best.lateral) ? node : best, def.nodes[0]);
      const a = course.routePointAt('surface', anchor.u, state.position.clone());
      const b = course.routePointAt(def.id, anchor.u, state.position.clone());
      return {
        ownedRoute, surfaceU, flightU, controls, surface, flight, upcoming,
        green: { visibleInCamera: visibleInCamera(green), color: greenColor ? [greenColor.r, greenColor.g, greenColor.b] : null },
        white: { visibleInCamera: visibleInCamera(ribbon), activeRouteIndex: guide.activeRouteIndex,
          recoveryActive: guide.recoveryActive, recoveryRouteIndex: guide.recoveryRouteIndex,
          recovery: ribbon?.material?.uniforms?.uRecovery?.value ?? 0,
          recoverySurface: ribbon?.material?.uniforms?.uRecoverySurface?.value ?? 0 },
        fifthEntrance: index === 4 ? { baseHalfWidth: def.corridorHalfWidth,
          flareM: def.corridorEntranceFlareM, flareToU: def.corridorEntranceFlareToU, entryU: def.entryU, gateU: def.gateUs[0] } : null,
        branchSeparationM: Math.hypot(a.x - b.x, a.z - b.z),
        landingEvent: boat.landingDebug().event,
      };
    };
  });
}
function checkThumbTargets(pathState, label, viewport) {
  for (const box of pathState.controls) {
    assert.ok(box.visible && box.hit && box.width >= 44 && box.height >= 44 &&
      box.left >= -1 && box.top >= -1 && box.right <= viewport.width + 1 && box.bottom <= viewport.height + 1,
    `${label}: ${box.name} thumb target is hidden, blocked, too small, or outside viewport: ${JSON.stringify(box)}`);
  }
}
function checkForwardRoute(pathState, label, which) {
  const points = pathState[which];
  assert.ok(points.some((point) => point.unblocked),
    `${label}: no sampled forward ${which} route point is in the camera view clear of the thumb regions: ${JSON.stringify(points)}`);
}

async function stage(page, route, preview, options = {}) {
  await page.evaluate(async ({ route, preview, options }) => {
    const { Loop } = await import('/src/core/loop.ts');
    const original = Loop.prototype.start; let active;
    Loop.prototype.start = function (...args) { active = this; return original.apply(this, args); };
    try {
      window.__harness.setPortraitPreview(preview);
      window.__harness.setTurnApproach(options.lateral ?? 0, options.throttle);
      window.__harness.scenario(`portrait-turn-${route}`);
      active?.stop();
    } finally { Loop.prototype.start = original; }
  }, { route, preview, options });
}
async function shot(page, name) {
  await page.evaluate(() => window.__harness.render());
  await page.screenshot({ path: path.join(temp, `${name}.png`) });
}
async function flight(route, preview, viewport = { width: 390, height: 844 }, options = {}) {
  const { context, page, errors } = await contextPage(viewport);
  const name = `r${route}-${preview ? 'after' : 'before'}-${viewport.width}x${viewport.height}`;
  try {
    // Activate the real mobile controls before staging, so the route and the
    // actual thumb hit regions are checked together rather than as separate UI.
    await page.locator('.driver-select-go').tap();
    await page.waitForFunction(() => window.__harness.mobileStatus().activation === 'ready');
    await installRouteProbe(page);
    await stage(page, route, preview, options);
    const approach = await page.evaluate((index) => ({ ...window.__harness.turnViewState(),
      path: window.__turnRouteProbe.snapshot(index) }), route - 1);
    const checkVisibility = preview && viewport.width < viewport.height && !options.allowFailure;
    if (checkVisibility) {
      checkThumbTargets(approach.path, `${name} approach`, viewport);
      assert.equal(approach.path.ownedRoute, 'surface', `${name}: approach did not start on the water route`);
      assert.equal(approach.path.white.activeRouteIndex, route - 1, `${name}: wrong flight preview route`);
      checkForwardRoute(approach.path, `${name} approach`, 'surface');
      checkForwardRoute(approach.path, `${name} approach`, 'upcoming');
    }
    if (route === 5) {
      const entrance = approach.path.fifthEntrance;
      assert.ok(entrance.flareM > 0 && entrance.flareToU > entrance.entryU && entrance.flareToU < entrance.gateU,
        `${name}: fifth flight's authored entrance flare/taper is missing: ${JSON.stringify(entrance)}`);
      assert.ok(approach.path.branchSeparationM > 5, `${name}: test did not distinguish the flight branch from the water route`);
    }
    if (!options.noShots) await shot(page, `${name}-approach`);
    const entry = route === 4 ? 0.515 : 0.635;
    await page.evaluate((entry) => {
      let n = 0;
      while (window.__harness.turnViewState().u < entry + 0.001 && n++ < 240) window.__harness.advance(1 / 60);
      if (n >= 240) throw new Error('approach did not reach the launch point');
      window.__harness.turnLaunch();
    }, entry);
    const landingBefore = await page.evaluate(() => window.__turnRouteProbe.boats[0].landingDebug().event);
    const frames = []; let maxYawStep = 0;
    for (let i = 0; i < 42; i++) {
      const chunk = await page.evaluate(() => {
        let previous = window.__harness.turnViewState().preview.yaw, maxStep = 0, frame;
        for (let n = 0; n < 12; n++) {
          window.__harness.advance(1 / 60);
          frame = window.__harness.turnViewState();
          maxStep = Math.max(maxStep, Math.abs(frame.preview.yaw - previous));
          previous = frame.preview.yaw;
        }
        return { frame, maxStep };
      });
      const frame = chunk.frame;
      frame.path = await page.evaluate((index) => window.__turnRouteProbe.snapshot(index), route - 1);
      frames.push(frame); maxYawStep = Math.max(maxYawStep, chunk.maxStep);
      if (checkVisibility) {
        checkThumbTargets(frame.path, `${name} flight`, viewport);
        if (frame.routeState === 'active' || frame.routeState === 'passed') {
          assert.equal(frame.path.ownedRoute, `flight-${route}`, `${name}: camera is inspecting the wrong owned route`);
          assert.ok(frame.path.white.visibleInCamera, `${name}: owned white flight ribbon is not enabled for the camera`);
          checkForwardRoute(frame.path, `${name} flight`, 'flight');
        }
      }
      assert.equal(frame.guidance.flightOrphan, 0, `${name}: left the owned flight route`);
      assert.equal(frame.guidance.flightDoomed, 0, `${name}: launch became unreachable`);
      assert.ok(Math.abs(frame.preview.yaw) <= 0.241, `${name}: preview exceeds yaw limit`);
      assert.equal(frame.otherOwnerPreview, false, `${name}: preview used another boat's guidance cache`);
      assert.ok(frame.boatBounds.left > -1 && frame.boatBounds.right < 1 &&
        frame.boatBounds.top < 1 && frame.boatBounds.bottom > -1,
      `${name}: player boat bounds leave viewport: ${JSON.stringify(frame.boatBounds)}`);
      if (frame.previewBearing !== null && Math.abs(frame.preview.target) > 1e-5) {
        assert.equal(Math.sign(frame.preview.target), Math.sign(frame.previewBearing), `${name}: camera targeted the opposite side of the authored route`);
      }
      if (!options.noShots && (i === 0 || i === 8 || frame.routeState === 'passed' || frame.routeState === 'failed')) await shot(page, `${name}-${i}`);
      if (frame.routeState === 'passed' || frame.routeState === 'failed') break;
    }
    assert.ok(maxYawStep < 0.026, `${name}: preview yaw changed too quickly in one 60Hz step: ${maxYawStep}`);
    if (!options.allowFailure) assert.equal(frames.at(-1)?.routeState, 'passed', `${name}: did not pass the actual gate`);
    let release = null, recovery = null;
    if (frames.at(-1)?.routeState === 'passed') {
      // Keep the same simulation running through descent, actual water contact,
      // owned recovery and the handoff to the real water spline. Capture on
      // event frames, not a teleported screenshot-only pose.
      const trail = []; let sawLanding = false, sawRecovery = false, sawHandoff = false;
      let afterHandoffChunks = 0;
      for (let i = 0; i < 65; i++) {
        const sample = await page.evaluate(({ index, landingBefore, sawLanding, sawHandoff }) => {
          let frame, event = null;
          for (let step = 0; step < 12; step++) {
            window.__harness.advance(1 / 60);
            frame = window.__harness.turnViewState();
            const probe = window.__turnRouteProbe;
            const landed = probe.boats[0].landingDebug().event > landingBefore;
            const handoff = frame.flightPhase === 'surface' && frame.routeState === 'idle' &&
              probe.course.routeForBoat(0) === 'surface';
            if (!sawLanding && landed) { event = 'landing'; break; }
            if (!sawHandoff && handoff) { event = 'handoff'; break; }
          }
          return { frame: { ...frame, path: window.__turnRouteProbe.snapshot(index) }, event };
        }, { index: route - 1, landingBefore, sawLanding, sawHandoff });
        const frame = sample.frame; trail.push(frame);
        if (frame.path.white.recoveryActive && frame.path.white.recoveryRouteIndex === route - 1) sawRecovery = true;
        if (sample.event === 'landing') sawLanding = true;
        if (sample.event === 'handoff') sawHandoff = true;
        if (!options.noShots && sample.event) await shot(page, `${name}-${sample.event}`);
        if (checkVisibility) {
          checkThumbTargets(frame.path, `${name} recovery`, viewport);
          assert.ok(frame.boatBounds.left > -1 && frame.boatBounds.right < 1 &&
            frame.boatBounds.top < 1 && frame.boatBounds.bottom > -1,
          `${name}: boat left viewport while landing/recovering: ${JSON.stringify(frame.boatBounds)}`);
          if (frame.routeState === 'passed') {
            assert.equal(frame.path.ownedRoute, `flight-${route}`, `${name}: white recovery lost route ownership before handoff`);
            assert.ok(frame.path.white.visibleInCamera, `${name}: recovery ribbon is not enabled for camera`);
          }
          if (sample.event === 'landing') {
            assert.ok(frame.path.flight.some((point) => point.unblocked) || frame.path.surface.some((point) => point.unblocked),
              `${name}: neither recovery nor water path is projected clear of thumb regions at water contact`);
          }
          if (sawHandoff) {
            assert.equal(frame.path.ownedRoute, 'surface', `${name}: handoff did not return to the actual water route`);
            assert.ok(frame.path.green.visibleInCamera, `${name}: water guide mesh is not enabled for camera`);
            const color = frame.path.green.color;
            assert.ok(color && color[1] > color[0] && color[1] > color[2], `${name}: water guide is not green: ${color}`);
            checkForwardRoute(frame.path, `${name} returned water route`, 'surface');
          }
        }
        if (frame.routeState === 'failed') throw new Error(`${name}: route failed after passing its gate`);
        if (sawHandoff && ++afterHandoffChunks >= 4) break;
      }
      assert.ok(sawLanding && sawRecovery && sawHandoff,
        `${name}: did not continuously reach landing, owned recovery and surface handoff: ${JSON.stringify({ sawLanding, sawRecovery, sawHandoff })}`);
      release = trail.at(-1);
      assert.equal(release.preview.target, 0, `${name}: passed route still requests preview`);
      assert.ok(Math.abs(release.preview.yaw) < 0.02, `${name}: passed route preview did not ease away`);
      if (!options.noShots) await shot(page, `${name}-surface-settled`);
      recovery = { sawLanding, sawRecovery, sawHandoff, trail };
    }
    assert.deepEqual(errors, [], `${name}: browser errors`);
    return { name, approach, frames, maxYawStep, release, recovery };
  } finally { await context.close(); }
}
/** Real two-thumb steering/air-brake hold and independent release, sampled each fixed step. */
async function airBrakeHold() {
  const { context, page, errors } = await contextPage({ width: 390, height: 844 });
  const pointerTrace = [];
  let pointerFailure = null;
  try {
    // Real GO activates the mobile adapter; the staged scenario then puts the
    // boat before route 4 and drives normally to the launch point.
    await page.locator('.driver-select-go').tap();
    await page.waitForFunction(() => window.__harness.mobileStatus().activation === 'ready');
    await stage(page, 4, true);
    await page.evaluate(() => {
      let n = 0;
      while (window.__harness.turnViewState().u < 0.516 && n++ < 240) window.__harness.advance(1 / 60);
      if (n >= 240) throw new Error('air-brake approach did not reach launch');
      window.__harness.turnLaunch();
      // Replace the harness pilot with the real mobile input adapter. With no
      // touch held, fly forward briefly before the measured brake hold.
      window.__harness.turnUseTouch();
      window.__harness.advance(0.8);
    });
    const before = await page.evaluate(() => window.__harness.turnViewState());
    assert.notEqual(before.flightPhase, 'surface', 'air-brake sample never became airborne');
    assert.equal(before.input.airBrake, false, 'air brake was already held before the sample');
    const boxes = {};
    for (const name of ['left', 'right', 'drift']) {
      const box = await page.locator(`[data-mobile-action="${name}"]`).boundingBox();
      assert.ok(box && box.width > 0 && box.height > 0, `${name} touch target is not visible`);
      boxes[name] = box;
    }
    const point = (name, id) => ({ id, x: boxes[name].x + boxes[name].width / 2,
      y: boxes[name].y + boxes[name].height / 2, radiusX: 2, radiusY: 2, force: 1 });
    const left = point('left', 71), brake = point('drift', 72), right = point('right', 73);
    const cdp = await context.newCDPSession(page);
    const held = () => page.evaluate(() => [...document.querySelectorAll('[data-mobile-action].held')]
      .map((el) => el.dataset.mobileAction).sort());
    // Native trusted PointerEvents reveal which actual finger Chrome released.
    // Keep the raw log on success and failure, independently of held classes.
    await page.evaluate(() => {
      window.__airBrakePointerEvents = [];
      const owners = new Map();
      for (const type of ['pointerdown', 'pointerup', 'pointercancel']) {
        document.addEventListener(type, (event) => {
          const target = event.target instanceof Element ? event.target.closest('[data-mobile-action]') : null;
          const action = owners.get(event.pointerId) ?? target?.dataset.mobileAction ?? null;
          if (event.type === 'pointerdown' && action) owners.set(event.pointerId, action);
          window.__airBrakePointerEvents.push({ type: event.type, pointerId: event.pointerId,
            pointerType: event.pointerType, action, isTrusted: event.isTrusted,
            x: event.clientX, y: event.clientY, buttons: event.buttons });
          if (event.type === 'pointerup' || event.type === 'pointercancel') owners.delete(event.pointerId);
        }, true);
      }
    });
    const dispatch = async (label, type, touchPoints) => {
      const from = await page.evaluate(() => window.__airBrakePointerEvents.length);
      try {
        await cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
      } catch (error) {
        pointerTrace.push({ label, type, requestedIds: touchPoints.map((point) => point.id), error: error.message });
        throw error;
      }
      const events = await page.evaluate((start) => window.__airBrakePointerEvents.slice(start), from);
      const remainingHeld = await held();
      const step = { label, type, requestedIds: touchPoints.map((point) => point.id), events, remainingHeld };
      pointerTrace.push(step);
      return step;
    };
    const requirePointerRelease = (step, action, retainedAction) => {
      const down = pointerTrace.flatMap((entry) => entry.events ?? []).find((event) =>
        event.type === 'pointerdown' && event.action === action && event.isTrusted);
      const up = step.events.find((event) => event.type === 'pointerup' && event.action === action && event.isTrusted);
      assert.ok(down && up && up.pointerId === down.pointerId,
        `${step.label}: no trusted pointerup for the original ${action} pointer: ${JSON.stringify(step)}`);
      assert.ok(!step.events.some((event) => ['pointerup', 'pointercancel'].includes(event.type) &&
        event.action === retainedAction), `${step.label}: ${retainedAction} pointer also ended: ${JSON.stringify(step)}`);
    };
    const capture = (phase, count) => page.evaluate(({ phase, count }) => {
      const rows = [];
      for (let step = 1; step <= count; step++) {
        window.__harness.advance(1 / 60);
        const state = window.__harness.turnViewState();
        rows.push({ phase, step, time: state.time, u: state.u, speedMps: state.speed,
          flightPhase: state.flightPhase, routeState: state.routeState,
          steer: state.input.steer, airBrake: state.input.airBrake, previewYaw: state.preview.yaw });
      }
      return rows;
    }, { phase, count });

    // Two fingers down: steer left while holding air-brake.
    await dispatch('left-down', 'touchStart', [left]);
    await dispatch('air-brake-down', 'touchStart', [left, brake]);
    assert.deepEqual(await held(), ['drift', 'left'], 'left + air-brake fingers did not hold independently');
    const leftAndBrake = await capture('left-and-air-brake', 15);
    assert.ok(leftAndBrake.every((sample) => sample.airBrake && sample.steer < 0),
      `left steering and air brake did not reach BoatInput together: ${JSON.stringify(leftAndBrake)}`);

    // Release steering only: the other finger must keep air-brake held.
    // This Edge/CDP implementation's non-empty touchEnd list identifies the
    // finger to end. Verify that with native pointerup, not only CSS classes.
    const leftReleased = await dispatch('left-up', 'touchEnd', [left]);
    requirePointerRelease(leftReleased, 'left', 'drift');
    assert.deepEqual(await held(), ['drift'], 'releasing left also released air-brake');
    const brakeOnly = await capture('air-brake-after-left-release', 6);
    assert.ok(brakeOnly.every((sample) => sample.airBrake) && brakeOnly.at(-1).steer === 0,
      `air brake did not survive left release or steering did not settle: ${JSON.stringify(brakeOnly)}`);

    // Reverse the steering finger while the same brake finger stays down.
    await dispatch('right-down', 'touchStart', [brake, right]);
    assert.deepEqual(await held(), ['drift', 'right'], 'right + air-brake fingers did not hold independently');
    const rightAndBrake = await capture('right-and-air-brake', 15);
    assert.ok(rightAndBrake.every((sample) => sample.airBrake && sample.steer > 0),
      `right steering and air brake did not reach BoatInput together: ${JSON.stringify(rightAndBrake)}`);
    const samples = [...leftAndBrake, ...brakeOnly, ...rightAndBrake];
    assert.ok(samples.every((sample) => sample.flightPhase !== 'surface' && Number.isFinite(sample.speedMps)),
      `held-flight speed samples were lost: ${JSON.stringify(samples)}`);

    // Release air-brake only: right steering must continue until its own finger lifts.
    const brakeReleased = await dispatch('air-brake-up', 'touchEnd', [brake]);
    requirePointerRelease(brakeReleased, 'drift', 'right');
    assert.deepEqual(await held(), ['right'], 'releasing air-brake also released right steering');
    const steeringOnly = await capture('right-after-air-brake-release', 6);
    assert.ok(steeringOnly.every((sample) => !sample.airBrake && sample.steer > 0),
      `right steering did not survive air-brake release: ${JSON.stringify(steeringOnly)}`);
    const rightReleased = await dispatch('right-up', 'touchEnd', [right]);
    requirePointerRelease(rightReleased, 'right', null);
    assert.deepEqual(await held(), [], 'final finger release left a held control');
    const allReleased = await capture('all-released', 6);
    assert.ok(allReleased.every((sample) => !sample.airBrake) && allReleased.at(-1).steer === 0,
      `controls did not fully release: ${JSON.stringify(allReleased)}`);

    const speeds = samples.map((sample) => sample.speedMps);
    const maxSpeedMps = Math.max(...speeds), minSpeedMps = Math.min(...speeds);
    assert.ok(maxSpeedMps - speeds.at(-1) > 0.5,
      `measured flight did not slow during held air brake: ${JSON.stringify({ before: before.speed, samples })}`);
    assert.deepEqual(errors, [], 'air-brake case has browser errors');
    return { beforeSpeedMps: before.speed, samples, steeringOnly, allReleased, minSpeedMps, maxSpeedMps,
      afterReleaseSpeedMps: allReleased.at(-1).speedMps, pointerTrace };
  } catch (error) {
    pointerFailure = { name: error.name, message: error.message, stack: error.stack };
    throw error;
  } finally {
    const events = await page.evaluate(() => window.__airBrakePointerEvents ?? []).catch(() => []);
    writeFileSync(path.join(temp, 'airbrake-pointer-events.json'),
      JSON.stringify({ pointerTrace, events, failure: pointerFailure }, null, 2));
    await context.close();
  }
}

async function waterAndOwnerCases() {
  const states = {};
  for (const kind of ['empty', 'qualified']) {
    const { context, page } = await contextPage({ width: 390, height: 844 });
    try {
      await stage(page, kind === 'empty' ? 5 : 1, true);
      await page.evaluate((kind) => {
        if (kind === 'empty') window.__harness.setFlightCharges(0);
        else window.__harness.setTurnQualified();
        window.__harness.advance(1 / 60);
      }, kind);
      const state = await page.evaluate(() => window.__harness.turnViewState());
      assert.equal(state.flightPhase, 'surface', `${kind}: water test left surface`);
      assert.equal(state.preview.target, 0, `${kind}: camera is pulling a water driver toward an unavailable/optional branch`);
      assert.equal(state.otherOwnerPreview, false, `${kind}: wrong owner has preview`);
      states[kind] = state;
    } finally { await context.close(); }
  }
  const { context, page } = await contextPage({ width: 390, height: 844 });
  try {
    await page.evaluate(async () => {
      const { Loop } = await import('/src/core/loop.ts');
      const original = Loop.prototype.start; let active;
      Loop.prototype.start = function (...args) { active = this; return original.apply(this, args); };
      try { window.__harness.scenario('start'); active?.stop(); } finally { Loop.prototype.start = original; }
    });
    const state = await page.evaluate(() => window.__harness.turnViewState());
    assert.equal(state.preview.target, 0, 'ordinary start water has an unrelated branch preview');
    states.start = state;
  } finally { await context.close(); }
  return states;
}
async function rotationAndFailure() {
  const { context, page } = await contextPage({ width: 390, height: 844 });
  try {
    await stage(page, 5, true);
    await page.evaluate(() => {
      let n = 0;
      while (window.__harness.turnViewState().u < 0.636 && n++ < 240) window.__harness.advance(1 / 60);
      window.__harness.turnLaunch(); window.__harness.advance(0.6);
    });
    await page.setViewportSize({ width: 844, height: 390 });
    await page.evaluate(() => window.__harness.advance(0.6));
    const horizontal = await page.evaluate(() => window.__harness.turnViewState());
    assert.equal(horizontal.preview.target, 0, 'landscape rotation retained portrait preview target');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.__harness.advance(0.5));
    const vertical = await page.evaluate(() => window.__harness.turnViewState());
    assert.equal(vertical.otherOwnerPreview, false, 'rotation leaked guidance to another boat');
    await page.evaluate(() => window.__harness.turnForceFailureInput());
    const failed = await page.evaluate(() => {
      let state;
      for (let n = 0; n < 480; n++) {
        window.__harness.advance(1 / 60);
        state = window.__harness.turnViewState();
        if (state.routeState === 'failed') return state;
      }
      throw new Error('real forced-steering route failure did not occur');
    });
    assert.equal(failed.preview.target, 0, 'failed route continued pulling the camera');
    await page.evaluate(() => { window.__harness.setFlightCharges(0); window.__harness.advance(1); });
    const released = await page.evaluate(() => window.__harness.turnViewState());
    assert.ok(Math.abs(released.preview.yaw) < 0.02, 'failed route preview did not ease away');
    return { horizontal, vertical, failed, released };
  } finally { await context.close(); }
}

function compareWorld(before, after) {
  assert.equal(before.frames.length, after.frames.length, 'preview changed flight duration');
  for (let i = 0; i < before.frames.length; i++) {
    const a = before.frames[i], b = after.frames[i];
    assert.equal(a.routeState, b.routeState, `preview changed route state at ${i}`);
    assert.ok(Math.abs(a.speed - b.speed) < 1e-6 && Math.abs(a.u - b.u) < 1e-6 &&
      a.boat.every((value, axis) => Math.abs(value - b.boat[axis]) < 1e-6),
    `preview changed boat simulation at ${i}`);
  }
  assert.equal(before.recovery?.trail.length, after.recovery?.trail.length, 'preview changed recovery duration');
  for (let i = 0; i < (before.recovery?.trail.length ?? 0); i++) {
    const a = before.recovery.trail[i], b = after.recovery.trail[i];
    assert.equal(a.routeState, b.routeState, `preview changed recovery route state at ${i}`);
    assert.equal(a.path.ownedRoute, b.path.ownedRoute, `preview changed route ownership at ${i}`);
    assert.ok(Math.abs(a.speed - b.speed) < 1e-6 &&
      a.boat.every((value, axis) => Math.abs(value - b.boat[axis]) < 1e-6),
    `preview changed recovery boat simulation at ${i}`);
  }
}
try {
  await waitForServer();
  browser = await chromium.launch({ headless: true, executablePath, args: [
    '--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  ] });
  for (const route of [4, 5]) {
    const before = await flight(route, false);
    const after = await flight(route, true);
    compareWorld(before, after);
    // The 70m authored-route sample is less close to the horizontal edge in
    // the real mid-bend frame; this is a visibility regression, not an art score.
    assert.ok(Math.abs(after.frames[8].samples[3].x) < Math.abs(before.frames[8].samples[3].x),
      `route ${route}: look-ahead did not reveal more of the sampled bend`);
    result.cases.push(before, after);
  }
  // Preserve narrow-phone evidence at each milestone, including the actual
  // landing and the return to the green surface line, for human review.
  for (const route of [4, 5]) {
    const narrow = await flight(route, true, { width: 320, height: 568 });
    result.cases.push(narrow);
  }
  const landscape = await flight(5, true, { width: 844, height: 390 }, { noShots: true });
  assert.ok(landscape.frames.every((frame) => Math.abs(frame.preview.yaw) < 1e-8 && Math.abs(frame.preview.target) < 1e-8),
    'landscape unexpectedly received portrait preview');
  result.cases.push(landscape);
  result.airBrakeHold = await airBrakeHold();
  result.waterAndOwner = await waterAndOwnerCases();
  result.rotationAndFailure = await rotationAndFailure();
  for (const lateral of [-6, 6]) {
    const offset = await flight(5, true, { width: 390, height: 844 }, { lateral, throttle: 0.65, noShots: true, allowFailure: true });
    result.cases.push(offset);
  }
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, 'state.json'), JSON.stringify(result, null, 2));
  console.log(`Portrait route preview passed; evidence: ${out}`);
} finally {
  await browser?.close();
  server.kill();
  mkdirSync(out, { recursive: true });
  for (const file of readdirSync(temp)) {
    copyFileSync(path.join(temp, file), path.join(out, file));
    unlinkSync(path.join(temp, file));
  }
  rmdirSync(temp);
}
