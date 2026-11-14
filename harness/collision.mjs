import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.COLLISION_PORT || 5208);
const useBundledChromium = process.env.PLAYWRIGHT_BUNDLED === '1';
const chrome = useBundledChromium ? undefined : (process.env.CHROME_PATH || (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined));
const server = spawn(process.execPath, [
  path.join(root, 'node_modules/vite/bin/vite.js'),
  '--host', '127.0.0.1',
  '--port', String(port),
  '--strictPort',
], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, CHOKIDAR_USEPOLLING: '1' },
});
let serverError = '';
server.stderr.on('data', (chunk) => { serverError += String(chunk); });

async function waitForServer() {
  for (let i = 0; i < 120; i++) {
    if (server.exitCode !== null) throw new Error(`collision Vite server exited (${server.exitCode}): ${serverError}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`collision Vite server was not ready on ${port}: ${serverError}`);
}

try {
  await waitForServer();
  const browser = await chromium.launch({
    headless: true,
    ...(chrome ? { executablePath: chrome } : {}),
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-gpu-sandbox'],
  });
  const page = await browser.newPage({ viewport: { width: 844, height: 390 } });
  page.on('pageerror', (error) => console.error(`[collision pageerror] ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') {
      console.error(`[collision console.${message.type()}] ${message.text()}`);
    }
  });
  console.log(`collision browser: ${chrome ? 'configured-system-browser' : 'playwright-chromium'}`);
  await page.goto(`http://127.0.0.1:${port}/?harness=1&quality=performance`, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => window.__harness?.ready, null, { timeout: 120000 });

  const run = (name) => page.evaluate((caseName) => window.__harness.collisionCase(caseName), name);

  const courseBuoys = await page.evaluate(() => window.__harness.buoyState());
  assert.equal(courseBuoys.length, 16, 'only the eight checkpoint pairs may remain physical');
  assert.ok(courseBuoys.every((state) => state.kind === 'checkpoint'),
    'flight navigation must not create physical buoys');
  assert.ok(courseBuoys.every((state) => state.visible),
    'surface-route buoys must not inherit virtual flight-guide visibility');

  const buoy = await page.evaluate(() => window.__harness.buoyCase());
  assert.ok(buoy.maxHeight >= 5 && buoy.maxHeight <= 7,
    `buoy comedy arc must peak 5-7m above contact: ${JSON.stringify(buoy)}`);
  assert.ok(buoy.distance >= 30 && buoy.distance <= 45,
    `buoy comedy arc must travel 30-45m: ${JSON.stringify(buoy)}`);
  assert.equal(buoy.visibleDuringFlight, true, 'a knocked buoy must stay visible through its flight');
  assert.equal(buoy.landed, true, 'a knocked buoy must complete its water landing');
  assert.equal(buoy.respawned, true, 'a knocked buoy must return after its full lifecycle');
  assert.equal(buoy.visibleAfterRespawn, true, 'a checkpoint buoy must be visible after respawn');

  const feedback = await page.evaluate(() => window.__harness.collisionFeedbackCase());
  assert.equal(feedback.hits, 1, 'the integrated collision path must receive the physical hit');
  assert.equal(feedback.finite, true);
  assert.ok(feedback.musicDuck <= 0.55, `collision impact must clear space in the mix: ${feedback.musicDuck}`);
  assert.equal(feedback.collisionAudioEvents, 1, 'same-frame player hits must coalesce to one audio event');
  assert.ok(['impact', ''].includes(String(feedback.hapticLane)),
    `collision feedback must use the impact lane: ${feedback.hapticLane}`);
  assert.equal(feedback.radioVisible, true, 'a player collision must reach the race-radio UI');
  assert.match(feedback.radioText, /接触|碰撞/, 'radio copy must explain the physical event');
  assert.doesNotMatch(feedback.radioText, /艇况正常/, 'heavy contact must not fall back to mechanical status filler');
  assert.equal(feedback.lightRadioVisible, false, 'light contact must stay out of the radio slot');
  assert.equal(feedback.lightRadioQueued, 0, 'light contact must not queue delayed chatter');
  assert.equal(feedback.collisionFxBursts, 1,
    'same-frame player contacts must create one pooled world-space spray burst');
  assert.equal(feedback.cameraImpactLevel, 'standard');
  assert.ok(Math.abs(feedback.cameraImpactSide) > 0.04,
    `collision feedback must preserve the physical impact side: ${JSON.stringify(feedback)}`);
  assert.ok(Math.abs(feedback.cameraImpactRoll) > 0.001,
    `directional impact must include a restrained roll cue: ${JSON.stringify(feedback)}`);
  assert.equal(feedback.radioPriority, 'critical');

  const cameraImpact = await page.evaluate(() => window.__harness.cameraImpactCase());
  assert.ok(Math.abs(cameraImpact.standard.side) > Math.abs(cameraImpact.weak.side) * 1.9,
    `weak camera impact must be materially calmer: ${JSON.stringify(cameraImpact)}`);
  assert.ok(Math.abs(cameraImpact.weak.side) > 0,
    `weak camera impact must retain side information: ${JSON.stringify(cameraImpact)}`);
  assert.equal(cameraImpact.off.side, 0);
  assert.equal(cameraImpact.off.roll, 0);

  const side = await run('side-boost');
  assert.equal(side.finite, true);
  assert.equal(side.hits, 1, 'boost side impact should report one cooled-down collision event');
  assert.ok(side.toi >= 0 && side.toi <= 1, `side impact TOI ${side.toi}`);
  assert.ok(side.opponentVX > 7, `side impact should throw the opponent laterally, vx=${side.opponentVX}`);
  assert.ok(side.playerSpeed >= side.opponentSpeed * 0.75,
    `boost attacker should preserve the route instead of losing all speed: ${side.playerSpeed}/${side.opponentSpeed}`);

  const headOn = await run('head-on-ccd');
  assert.equal(headOn.finite, true);
  assert.equal(headOn.hits, 1, 'two hulls crossing fully between frames must still collide');
  assert.ok(headOn.toi > 0 && headOn.toi < 1, `head-on CCD TOI ${headOn.toi}`);
  assert.ok(headOn.playerSpeed <= 50 && headOn.opponentSpeed <= 50, 'impact may not create a speed explosion');

  const rear = await run('rear-end');
  assert.equal(rear.hits, 1);
  assert.ok(rear.opponentVZ > 24, `rear-end contact should transfer forward speed, vz=${rear.opponentVZ}`);
  assert.ok(rear.playerVZ < 42, `attacker should pay a bounded impact cost, vz=${rear.playerVZ}`);

  const separated = await run('height-separated');
  assert.equal(separated.hits, 0, 'boats separated vertically must not collide');

  const resting = await run('resting-overlap');
  assert.equal(resting.hits, 0, 'resting separation should not spam impact feedback');
  assert.equal(resting.finite, true);
  assert.ok(resting.maxCorrection <= 0.4 + 1e-5, `bounded correction ${resting.maxCorrection}`);
  assert.ok(resting.centerDistance > 0.2, 'three solver passes should separate an overlap');

  const matrix = await run('pair-matrix');
  assert.equal(matrix.pairCount, 15, 'six boats must exercise all 15 unordered collision pairs');
  assert.equal(matrix.hitPairs, 15, 'collision behavior must not depend on boat id/order');
  assert.equal(matrix.finite, true);
  assert.ok(matrix.minOpponentThrow > 7, `every defender should receive a useful side throw: ${matrix.minOpponentThrow}`);
  assert.ok(matrix.maxSpeed <= 50, `the pair matrix must remain energy bounded: ${matrix.maxSpeed}`);
  assert.ok(matrix.maxCorrection <= 0.4 + 1e-5, `matrix correction bound ${matrix.maxCorrection}`);

  const pileup = await run('three-boat-pileup');
  assert.equal(pileup.finite, true);
  assert.ok(pileup.distinctPairs >= 2, `a three-boat sandwich should solve both sides: ${pileup.distinctPairs}`);
  assert.ok(pileup.maxSpeed <= 50, `multi-contact must not create a velocity explosion: ${pileup.maxSpeed}`);
  assert.ok(pileup.maxCorrection <= 0.4 + 1e-5, `pileup correction bound ${pileup.maxCorrection}`);

  const cooldown = await run('contact-cooldown');
  assert.equal(cooldown.finite, true);
  assert.equal(cooldown.firstWindowEvents, 1, 'sustained rubbing may emit only one initial feedback event');
  assert.ok(cooldown.totalEvents >= 2 && cooldown.totalEvents <= 3,
    `contact feedback should rearm after cooldown without firing every frame: ${cooldown.totalEvents}`);

  const flightIsolation = await run('flight-gate-isolation');
  assert.equal(flightIsolation.finite, true);
  assert.ok(flightIsolation.signedBefore < 0 && flightIsolation.signedAfter > 0,
    `the contact correction must physically cross the flight gate: ${flightIsolation.signedBefore}/${flightIsolation.signedAfter}`);
  assert.equal(flightIsolation.gateBefore, 0);
  assert.equal(flightIsolation.gateAfter, 0, 'contact-only correction must never award a flight gate');
  assert.equal(flightIsolation.routeState, 'active');

  const route4Inside = await run('route4-inside');
  assert.equal(route4Inside.finite, true);
  assert.equal(route4Inside.configuredLimit, 8, 'route 4 pass rule must be exactly 8m');
  assert.equal(route4Inside.visualHalfWidth, 8, 'route 4 visual portal must match its pass rule');
  assert.equal(route4Inside.corridorHalfWidth, 8, 'route 4 corridor must not be narrower than its portal');
  assert.equal(route4Inside.routeState, 'passed', '7.95m inside the route 4 portal must pass');
  assert.equal(route4Inside.flights, 4);

  const route4Outside = await run('route4-outside');
  assert.equal(route4Outside.finite, true);
  assert.equal(route4Outside.routeState, 'failed', '8.05m outside the route 4 portal must fail');
  assert.equal(route4Outside.gates, 0);
  assert.ok(['gate_left', 'gate_right'].includes(route4Outside.reason));

  const route5Flare = await run('route5-entrance-flare');
  assert.equal(route5Flare.finite, true);
  assert.equal(route5Flare.passHalfWidth, 5.775, 'route 5 scoring portal must stay exactly 5.775m');
  assert.equal(route5Flare.gateHalfWidth, 5.5, 'route 5 visual portal must stay exactly 5.5m');
  assert.equal(route5Flare.corridorHalfWidth, 7, 'route 5 mid-lane corridor must stay exactly 7m');
  assert.ok(route5Flare.configuredFlareM > 0 && route5Flare.configuredFlareToU > 0,
    `route 5 must keep an authored entrance flare: ${JSON.stringify(route5Flare)}`);
  assert.equal(route5Flare.routeState, 'active',
    `12m outside the route 5 mouth must ride the flare without failing: ${JSON.stringify(route5Flare)}`);
  assert.equal(route5Flare.failedAtStep, -1,
    `a 3s hold inside the flared mouth must never trip the corridor: ${JSON.stringify(route5Flare)}`);

  const route5Limit = await run('route5-entrance-limit');
  assert.equal(route5Limit.finite, true);
  assert.equal(route5Limit.routeState, 'failed',
    `20m outside the route 5 mouth must still fail: ${JSON.stringify(route5Limit)}`);
  assert.equal(route5Limit.reason, 'corridor',
    `the entrance limit must fail as corridor, not as a gate miss: ${JSON.stringify(route5Limit)}`);
  assert.ok(route5Limit.failedAtStep > 0,
    'the entrance limit hold must record the step it failed at');

  const checkpointIsolation = await run('checkpoint-isolation');
  assert.equal(checkpointIsolation.finite, true);
  assert.ok(checkpointIsolation.signedBefore < 0 && checkpointIsolation.signedAfter > 0,
    `the contact correction must physically cross the checkpoint plane: ${checkpointIsolation.signedBefore}/${checkpointIsolation.signedAfter}`);
  assert.equal(checkpointIsolation.checkpointDelta, 0, 'contact-only correction must never award a race checkpoint');
  assert.ok(Math.abs(checkpointIsolation.progressDelta) < 0.2,
    `contact baseline sync should absorb progress correction: ${checkpointIsolation.progressDelta}`);

  const gantry = await run('start-gantry-solid');
  assert.equal(gantry.finite, true);
  assert.equal(gantry.pillarCount, 2, 'the start gantry must expose two solid tower shafts');
  assert.ok(gantry.events >= 1, `a 30 m/s head-on must report at least one gantry hit: ${gantry.events}`);
  assert.ok(gantry.minDist >= 1.7,
    `the hull center must never reach the tower shaft surface: ${gantry.minDist}`);
  assert.ok(gantry.distAfter > 2.0 && gantry.awaySpeed > 2,
    `a head-on must bounce back clear of the tower: ${gantry.distAfter}m at ${gantry.awaySpeed} m/s`);
  assert.equal(gantry.corrected, true, 'a gantry bounce must request route re-base');
  assert.equal(gantry.airborneEvents, 0, 'an airborne hull must pass the gantry freely');
  assert.equal(gantry.airborneMoved, 0, 'an airborne hull must not be pushed by the towers');
  assert.equal(gantry.airborneCorrected, false, 'airborne contact must not request route re-base');
  assert.equal(gantry.restingEvents, 0, 'resting separation must not spam impact feedback');
  assert.ok(gantry.restingDist >= 2.05 && gantry.restingSpeed <= 1,
    `a resting hull must settle outside the shaft calmly: ${gantry.restingDist}m at ${gantry.restingSpeed} m/s`);

  console.log('collision contract: OK');
  console.log(JSON.stringify({
    feedback,
    side,
    headOn,
    rear,
    separated,
    resting,
    matrix,
    pileup,
    cooldown,
    flightIsolation,
    route4Inside,
    route4Outside,
    route5Flare,
    route5Limit,
    checkpointIsolation,
    gantry,
  }, null, 2));
  await browser.close();
} finally {
  server.kill('SIGTERM');
}
