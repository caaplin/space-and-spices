import assert from 'node:assert/strict';
import { EARTH, MOON } from '../src/config/constants.js';
import { Blueprint, createPresetBlueprints } from '../src/blueprint/Blueprint.js';
import { EntityManager } from '../src/entities/EntityManager.js';
import { PhysicsEngine } from '../src/physics/PhysicsEngine.js';
import { computeOrbitalElements, predictTrajectory } from '../src/physics/OrbitMath.js';
import { computeNavigationPlan } from '../src/physics/Navigation.js';
import {
  detectPlanetaryProximity,
  getAtmosphereAtAltitude,
  getMoonState,
} from '../src/physics/GravityField.js';
import { PlanetChunkTree, SpaceSectorManager } from '../src/world/ChunkManager.js';

let passed = 0;
function test(name, fn) {
  fn();
  console.log(`PASS: ${name}`);
  passed++;
}

test('Blueprint presets & analysis compute mass, fuel, TWR, delta-V, probe status', () => {
  const presets = createPresetBlueprints();
  const mk1 = presets[0];
  const unguided = presets[3];

  const a1 = mk1.analyze();
  assert.equal(a1.hasProbe, true);
  assert.equal(a1.hasEngine, true);
  assert.equal(a1.fuelCapacity, 1000); // 250 + 750
  assert.ok(a1.twrSL > 1.3, `Expected TWR > 1.3, got ${a1.twrSL}`);
  assert.ok(a1.deltaV > 2500, `Expected dV > 2500, got ${a1.deltaV}`);

  const aNoProbe = unguided.analyze();
  assert.equal(aNoProbe.hasProbe, false);
  assert.ok(aNoProbe.warnings.some((w) => w.includes('NO PROBE')));
});

test('Probe Core is strictly required for engine ignition & WASD controls', () => {
  const presets = createPresetBlueprints();
  const em = new EntityManager();
  const noProbeRocket = em.spawnRocket(presets[3], 0);
  assert.equal(noProbeRocket.hasProbe, false);
  assert.equal(noProbeRocket.setEngineEnabled(true), false);
  assert.equal(noProbeRocket.engineOn, false);
  assert.equal(noProbeRocket.setControlInputs(1, -1, 0), false);
  assert.equal(noProbeRocket.controls.pitch, 0);

  const probeRocket = em.spawnRocket(presets[0], 0);
  assert.equal(probeRocket.hasProbe, true);
  assert.equal(probeRocket.setEngineEnabled(true), true);
  assert.equal(probeRocket.engineOn, true);
  assert.equal(probeRocket.setControlInputs(0.5, -1, 0), true);
  assert.equal(probeRocket.controls.yaw, -1);
});

test('Smart fuel physics: bottom-up drain shifts CoM upward and lowers moment of inertia', () => {
  const presets = createPresetBlueprints();
  const em = new EntityManager();
  const rocket = em.spawnRocket(presets[0], 0);

  const initialComY = rocket.comY;
  const initialMoi = rocket.fuelSystem.momentOfInertia;
  const initialWetMass = rocket.wetMass;

  // Drain 500 units (from bottom large tank of 750 units)
  const ratio = rocket.fuelSystem.consumeFuel(500);
  assert.equal(ratio, 1.0);
  assert.equal(rocket.fuelSystem.fuelRemaining, 500);
  assert.ok(rocket.wetMass < initialWetMass);
  assert.ok(
    rocket.comY > initialComY,
    `Bottom-up drain should shift CoM upward (${rocket.comY} > ${initialComY})`
  );
  assert.ok(
    rocket.fuelSystem.momentOfInertia < initialMoi,
    `Moment of inertia should decrease as fuel burns`
  );

  // Drain remaining 500 + extra -> partial supply and flameout
  const ratio2 = rocket.fuelSystem.consumeFuel(600);
  assert.ok(ratio2 > 0.8 && ratio2 < 0.85);
  assert.equal(rocket.fuelSystem.fuelRemaining, 0);
});

test('Atmosphere density decays smoothly to zero above atmosphereHeight', () => {
  const sl = getAtmosphereAtAltitude(0);
  assert.ok(Math.abs(sl.pressureRatio - 1.0) < 1e-6);
  const mid = getAtmosphereAtAltitude(4000);
  assert.ok(mid.pressureRatio > 0 && mid.pressureRatio < 0.3);
  const vac = getAtmosphereAtAltitude(EARTH.atmosphereHeight);
  assert.equal(vac.density, 0);
  assert.equal(vac.pressureRatio, 0);
});

test('PhysicsEngine liftoff, fuel depletion, Moon motion & orbital trajectory prediction', () => {
  const presets = createPresetBlueprints();
  const em = new EntityManager();
  const physics = new PhysicsEngine(em);

  const rocket = em.spawnRocket(presets[0], 0);
  rocket.setEngineEnabled(true);

  const initialAlt = Math.hypot(rocket.pos.x, rocket.pos.y, rocket.pos.z) - EARTH.radius;
  const initialFuel = rocket.fuelSystem.fuelRemaining;

  // Simulate 20 seconds of ascent
  for (let i = 0; i < 400; i++) {
    physics.step(0.05);
  }

  assert.equal(rocket.landed, false);
  assert.ok(rocket.altitudeEarth > initialAlt + 500, `Rocket climbed to ${rocket.altitudeEarth}m`);
  assert.ok(rocket.fuelSystem.fuelRemaining < initialFuel);

  // Test orbital trajectory predictor on an orbital velocity vector
  const orbitPos = { x: 0, y: EARTH.radius + 15000, z: 0 };
  const vCirc = Math.sqrt(EARTH.mu / (EARTH.radius + 15000));
  const orbitVel = { x: vCirc, y: 0, z: 0 };
  const elem = computeOrbitalElements(orbitPos, orbitVel, 0);
  assert.equal(elem.referenceBody, 'Earth');
  assert.ok(elem.eccentricity < 0.05, `Circular orbit ecc=${elem.eccentricity}`);
  assert.equal(elem.isEscape, false);

  const traj = predictTrajectory(orbitPos, orbitVel, 0, { maxSteps: 220, dt: 3.0 });
  assert.ok(traj.points.length > 50);
  assert.equal(traj.impact, null);

  // Moon moves along its orbit over time
  const m0 = getMoonState(0);
  const mLater = getMoonState(100);
  assert.ok(Math.hypot(mLater.x - m0.x, mLater.y - m0.y) > 1000);
});

test('EntityManager supports multiple simultaneous rockets & non-overlapping launchpad slots', () => {
  const presets = createPresetBlueprints();
  const em = new EntityManager();
  const physics = new PhysicsEngine(em);

  const r1 = em.spawnRocket(presets[0], 0, 'Alpha');
  const r2 = em.spawnRocket(presets[1], 0, 'Beta');
  assert.equal(em.count, 2);
  assert.equal(em.getActive().id, r2.id);
  assert.ok(Math.hypot(r1.pos.x - r2.pos.x, r1.pos.y - r2.pos.y) >= 5.5);

  r1.setEngineEnabled(true);
  for (let i = 0; i < 100; i++) physics.step(0.05);

  assert.equal(r1.landed, false);
  assert.equal(r2.landed, true);

  em.setActive(r1.id);
  assert.equal(em.getActive().id, r1.id);
});

test('ChunkManager subdivides planet quadtree near camera and streams space sectors', () => {
  const tree = new PlanetChunkTree({
    bodyName: 'Earth',
    radius: EARTH.radius,
    maxDepth: 5,
    splitFactor: 2.4,
  });

  // Far camera (zoomed out to Moon distance): fewer chunks
  const farRes = tree.update(0, EARTH.radius + 350000, 0);
  // Near camera (on launchpad): subdivides local patches to maxDepth
  const nearRes = tree.update(0, EARTH.radius + 50, 0);

  assert.ok(
    nearRes.total > farRes.total,
    `Near camera should have more LOD chunks (${nearRes.total}) than far (${farRes.total})`
  );
  const maxDepthNear = Math.max(...[...nearRes.leaves.values()].map((l) => l.depth));
  assert.equal(maxDepthNear, 5);

  const sectors = new SpaceSectorManager(30000, 1);
  const s1 = sectors.update(0, 0, 0);
  assert.equal(s1.total, 27);
  const s2 = sectors.update(65000, 0, 0);
  assert.equal(s2.total, 27);
  assert.ok(s2.added.length > 0 && s2.removed.length > 0);
});

test('Navigation computes burn point, delta-v, and dotted transfer trajectory for Moon and Earth', () => {
  const presets = createPresetBlueprints();
  const em = new EntityManager();
  const rocket = em.spawnRocket(presets[0], 0);

  // Place rocket in circular 15km Earth orbit
  const rOrbit = EARTH.radius + 15000;
  const vCirc = Math.sqrt(EARTH.mu / rOrbit);
  rocket.landed = false;
  rocket.pos = { x: 0, y: rOrbit, z: 0 };
  rocket.vel = { x: vCirc, y: 0, z: 0 };
  rocket.updateTelemetry(0);

  const navToMoon = computeNavigationPlan(rocket, 'Moon', 0);
  assert.ok(navToMoon, 'Expected Earth->Moon navigation plan');
  assert.ok(navToMoon.burnPoint, 'Expected burnPoint on orbit');
  assert.ok(navToMoon.deltaV > 150 && navToMoon.deltaV < 450, `Unexpected TLI dV: ${navToMoon.deltaV}`);
  assert.ok(navToMoon.transferPoints.length > 30, 'Expected dotted transfer trajectory points');

  // Place rocket in 4km Moon orbit and navigate back to Earth
  const moon = getMoonState(0);
  const rMoonOrb = MOON.radius + 4000;
  const vMoonCirc = Math.sqrt(MOON.mu / rMoonOrb);
  rocket.pos = { x: moon.x, y: moon.y + rMoonOrb, z: 0 };
  rocket.vel = { x: moon.vx - vMoonCirc, y: moon.vy, z: 0 };
  rocket.updateTelemetry(0);

  const navToEarth = computeNavigationPlan(rocket, 'Earth', 0);
  assert.ok(navToEarth, 'Expected Moon->Earth return plan');
  assert.ok(navToEarth.burnPoint, 'Expected return burnPoint');
  assert.ok(navToEarth.deltaV > 10, `Expected positive return dV, got ${navToEarth.deltaV}`);
  assert.ok(navToEarth.transferPoints.length > 20);
});

test('Reentry & planetary proximity detection triggers horizontal ground frame for Earth and Moon', () => {
  // Bottom of Earth reentry
  const southPos = { x: 0, y: -(EARTH.radius + 3500), z: 0 };
  const southVel = { x: 180, y: 260, z: 0 }; // moving inward (+Y toward surface)
  const proxEarth = detectPlanetaryProximity(southPos, southVel, 0);
  assert.equal(proxEarth.bodyName, 'Earth');
  assert.equal(proxEarth.surfaceMode, true);
  assert.equal(proxEarth.isReentry, true);
  assert.ok(proxEarth.reentryIntensity > 0);
  assert.ok(proxEarth.localUp.y < -0.99, 'South pole localUp should point -Y');

  // Bottom of Moon approach
  const moon = getMoonState(0);
  const moonBottomPos = { x: moon.x, y: moon.y - (MOON.radius + 2000), z: 0 };
  const moonBottomVel = { x: moon.vx, y: moon.vy + 60, z: 0 }; // descending inward (+Y)
  const proxMoon = detectPlanetaryProximity(moonBottomPos, moonBottomVel, 0);
  assert.equal(proxMoon.bodyName, 'Moon');
  assert.equal(proxMoon.surfaceMode, true);
  assert.equal(proxMoon.isReentry, true);
  assert.ok(proxMoon.localUp.y < -0.99, 'Moon bottom localUp should point -Y');

  // Deep space outside surface mode
  const deepProx = detectPlanetaryProximity({ x: 0, y: 180000, z: 0 }, { x: 400, y: 0, z: 0 }, 0);
  assert.equal(deepProx.surfaceMode, false);
});

console.log(`\nALL ${passed} SIMULATION TESTS PASSED!`);
