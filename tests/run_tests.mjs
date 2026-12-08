import assert from 'node:assert/strict';
import { EARTH, MARS, MOON, SUN, VENUS } from '../src/config/constants.js';
import { Blueprint, createPresetBlueprints } from '../src/blueprint/Blueprint.js';
import { EntityManager } from '../src/entities/EntityManager.js';
import { PhysicsEngine } from '../src/physics/PhysicsEngine.js';
import { computeOrbitalElements, predictTrajectory } from '../src/physics/OrbitMath.js';
import { computeNavigationPlan } from '../src/physics/Navigation.js';
import {
  detectPlanetaryProximity,
  getAtmosphereAtAltitude,
  getBodyState,
  getEarthState,
  getMoonState,
} from '../src/physics/GravityField.js';
import { PlanetChunkTree, SpaceSectorManager } from '../src/world/ChunkManager.js';

let passed = 0;
function test(name, fn) {
  fn();
  console.log(`PASS: ${name}`);
  passed++;
}

test('Blueprint presets & analysis compute mass, fuel, TWR, delta-V, probe & landing gear', () => {
  const presets = createPresetBlueprints();
  const mk1 = presets[0];
  const unguided = presets[3];

  const a1 = mk1.analyze();
  assert.equal(a1.hasProbe, true);
  assert.equal(a1.hasEngine, true);
  assert.equal(a1.hasLandingGear, true);
  assert.equal(a1.safeLandingSpeed, 28.0);
  assert.equal(a1.fuelCapacity, 1000);
  assert.ok(a1.twrSL > 1.3, `Expected TWR > 1.3, got ${a1.twrSL}`);
  assert.ok(a1.deltaV > 2500, `Expected dV > 2500, got ${a1.deltaV}`);

  const aNoProbe = unguided.analyze();
  assert.equal(aNoProbe.hasProbe, false);
  assert.equal(aNoProbe.hasLandingGear, false);
  assert.equal(aNoProbe.safeLandingSpeed, 14.0);
  assert.ok(aNoProbe.warnings.some((w) => w.includes('NO PROBE')));
});

test('CelestialBody classes define realistic Sun/Venus/Earth/Moon/Mars size ratios and atmospheres', () => {
  assert.equal(SUN.radius / EARTH.radius, 109);
  assert.ok(Math.abs(VENUS.radius / EARTH.radius - 0.95) < 0.01);
  assert.ok(Math.abs(MARS.radius / EARTH.radius - 0.532) < 0.01);
  assert.ok(Math.abs(MOON.radius / EARTH.radius - 0.273) < 0.01);

  assert.equal(EARTH.hasReentryBurn, true);
  assert.equal(VENUS.hasReentryBurn, true);
  assert.equal(MARS.hasReentryBurn, true);
  assert.equal(SUN.hasReentryBurn, true);
  assert.equal(MOON.hasAtmosphere, false);
  assert.equal(MOON.hasReentryBurn, false);
});

test('Probe Core is strictly required for engine ignition, landing gear toggle & WASD controls', () => {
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
  assert.equal(probeRocket.toggleGear(), false);
  assert.equal(probeRocket.effectiveSafeLandingSpeed, 14.0);
  assert.equal(probeRocket.toggleGear(), true);
  assert.equal(probeRocket.effectiveSafeLandingSpeed, 28.0);
});

test('Smart fuel physics: bottom-up drain shifts CoM upward and lowers moment of inertia', () => {
  const presets = createPresetBlueprints();
  const em = new EntityManager();
  const rocket = em.spawnRocket(presets[0], 0);

  const initialComY = rocket.comY;
  const initialMoi = rocket.fuelSystem.momentOfInertia;
  const initialWetMass = rocket.wetMass;

  const ratio = rocket.fuelSystem.consumeFuel(500);
  assert.equal(ratio, 1.0);
  assert.equal(rocket.fuelSystem.fuelRemaining, 500);
  assert.ok(rocket.wetMass < initialWetMass);
  assert.ok(rocket.comY > initialComY);
  assert.ok(rocket.fuelSystem.momentOfInertia < initialMoi);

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

test('PhysicsEngine liftoff, heliocentric Earth motion & orbital trajectory prediction', () => {
  const presets = createPresetBlueprints();
  const em = new EntityManager();
  const physics = new PhysicsEngine(em);

  const rocket = em.spawnRocket(presets[0], 0);
  rocket.setEngineEnabled(true);

  const initialFuel = rocket.fuelSystem.fuelRemaining;
  for (let i = 0; i < 400; i++) {
    physics.step(0.05);
  }

  assert.equal(rocket.landed, false);
  assert.ok(rocket.altitudeEarth > 500, `Rocket climbed to ${rocket.altitudeEarth}m`);
  assert.ok(rocket.fuelSystem.fuelRemaining < initialFuel);

  // Circular 15km Earth orbit in heliocentric space
  const earth = getEarthState(0);
  const rOrbit = EARTH.radius + 15000;
  const vCirc = Math.sqrt(EARTH.mu / rOrbit);
  const orbitPos = { x: earth.x, y: earth.y + rOrbit, z: 0 };
  const orbitVel = { x: earth.vx + vCirc, y: earth.vy, z: 0 };
  const elem = computeOrbitalElements(orbitPos, orbitVel, 0);
  assert.equal(elem.referenceBody, 'Earth');
  assert.ok(elem.eccentricity < 0.05, `Circular orbit ecc=${elem.eccentricity}`);
  assert.equal(elem.isEscape, false);

  const traj = predictTrajectory(orbitPos, orbitVel, 0, { maxSteps: 220, dt: 3.0 });
  assert.ok(traj.points.length > 50);
  assert.equal(traj.impact, null);

  const m0 = getMoonState(0);
  const mLater = getMoonState(100);
  assert.ok(Math.hypot(mLater.x - m0.x, mLater.y - m0.y) > 1000);
});

test('Time-Lapse Warp-to-Point automatically scales warp and stops cleanly at targetTime', () => {
  const presets = createPresetBlueprints();
  const em = new EntityManager();
  const physics = new PhysicsEngine(em);
  const rocket = em.spawnRocket(presets[0], 0);

  // Place rocket in Earth orbit
  const earth = getEarthState(0);
  const rOrbit = EARTH.radius + 15000;
  const vCirc = Math.sqrt(EARTH.mu / rOrbit);
  rocket.landed = false;
  rocket.pos = { x: earth.x, y: earth.y + rOrbit, z: 0 };
  rocket.vel = { x: earth.vx + vCirc, y: earth.vy, z: 0 };

  physics.setWarpTarget({ targetTime: 250, label: 'BURN POINT', x: 0, y: 0, z: 0 });
  for (let i = 0; i < 200; i++) {
    physics.step(0.05);
    if (!physics.warpTarget) break;
  }

  assert.equal(physics.warpTarget, null, 'Warp target should clear upon arrival');
  assert.equal(physics.timeWarp, 1, 'Time warp should reset to 1x upon arrival');
  assert.ok(Math.abs(physics.simTime - 250) < 1.0, `Expected simTime ~250, got ${physics.simTime}`);
});

test('EntityManager tracks multiple rockets & unlocks planetary landing achievements', () => {
  const presets = createPresetBlueprints();
  const em = new EntityManager();
  const physics = new PhysicsEngine(em);

  const r1 = em.spawnRocket(presets[0], 0, 'Alpha');
  const r2 = em.spawnRocket(presets[1], 0, 'Beta');
  assert.equal(em.count, 2);
  assert.ok(Math.hypot(r1.pos.x - r2.pos.x, r1.pos.y - r2.pos.y) >= 6.0);

  // Simulate gentle touchdown on Mars with Landing Gear (speed 20 m/s < 28 m/s safe limit!)
  const mars = getBodyState('Mars', 0);
  r1.landed = false;
  r1.pos = { x: mars.x, y: mars.y + MARS.radius + 5, z: 0 };
  r1.vel = { x: mars.vx, y: mars.vy - 20, z: 0 };
  for (let i = 0; i < 15; i++) physics.step(0.05);

  assert.equal(r1.landed, true);
  assert.equal(r1.landedBody, 'Mars');
  assert.equal(r1.crashed, false);
  assert.equal(em.achievements.has('mars_landing'), true);
});

test('ChunkManager subdivides planet quadtree near camera and streams space sectors', () => {
  const tree = new PlanetChunkTree({
    bodyName: 'Earth',
    radius: EARTH.radius,
    maxDepth: 5,
    splitFactor: 2.4,
  });

  const farRes = tree.update(0, EARTH.radius + 350000, 0);
  const nearRes = tree.update(0, EARTH.radius + 50, 0);
  assert.ok(nearRes.total > farRes.total);
  assert.equal(Math.max(...[...nearRes.leaves.values()].map((l) => l.depth)), 5);

  const sectors = new SpaceSectorManager(30000, 1);
  const s1 = sectors.update(0, 0, 0);
  assert.equal(s1.total, 27);
  const s2 = sectors.update(65000, 0, 0);
  assert.ok(s2.added.length > 0 && s2.removed.length > 0);
});

test('Navigation computes burn point, delta-v, and dotted transfer trajectory for Moon, Mars, Venus & Earth', () => {
  const presets = createPresetBlueprints();
  const em = new EntityManager();
  const rocket = em.spawnRocket(presets[0], 0);

  const earth = getEarthState(0);
  const rOrbit = EARTH.radius + 15000;
  const vCirc = Math.sqrt(EARTH.mu / rOrbit);
  rocket.landed = false;
  rocket.pos = { x: earth.x, y: earth.y + rOrbit, z: 0 };
  rocket.vel = { x: earth.vx + vCirc, y: earth.vy, z: 0 };
  rocket.updateTelemetry(0);

  const navMoon = computeNavigationPlan(rocket, 'Moon', 0);
  assert.ok(navMoon && navMoon.burnPoint);
  assert.ok(navMoon.deltaV > 150 && navMoon.deltaV < 450);
  assert.ok(navMoon.transferPoints.length > 30);

  const navMars = computeNavigationPlan(rocket, 'Mars', 0);
  assert.ok(navMars && navMars.burnPoint);
  assert.ok(navMars.deltaV > 150 && navMars.deltaV < 700, `Unexpected Mars dV: ${navMars.deltaV}`);
  assert.ok(navMars.transferPoints.length > 30);

  const navVenus = computeNavigationPlan(rocket, 'Venus', 0);
  assert.ok(navVenus && navVenus.burnPoint);
  assert.ok(navVenus.deltaV > 150 && navVenus.deltaV < 700);
});

test('Class-based reentry burn triggers on Earth/Mars/Venus atmospheres, NOT on airless Moon', () => {
  const earth = getEarthState(0);
  const southPos = { x: earth.x, y: earth.y - (EARTH.radius + 3500), z: 0 };
  const southVel = { x: earth.vx + 180, y: earth.vy + 260, z: 0 };
  const proxEarth = detectPlanetaryProximity(southPos, southVel, 0);
  assert.equal(proxEarth.bodyName, 'Earth');
  assert.equal(proxEarth.surfaceMode, true);
  assert.equal(proxEarth.hasReentryBurn, true);
  assert.equal(proxEarth.isReentry, true);
  assert.ok(proxEarth.reentryIntensity > 0);
  assert.ok(proxEarth.localUp.y < -0.99);

  const mars = getBodyState('Mars', 0);
  const marsPos = { x: mars.x, y: mars.y - (MARS.radius + 2500), z: 0 };
  const marsVel = { x: mars.vx + 120, y: mars.vy + 220, z: 0 };
  const proxMars = detectPlanetaryProximity(marsPos, marsVel, 0);
  assert.equal(proxMars.bodyName, 'Mars');
  assert.equal(proxMars.surfaceMode, true);
  assert.equal(proxMars.hasReentryBurn, true);
  assert.equal(proxMars.isReentry, true);
  assert.ok(proxMars.reentryIntensity > 0);

  const moon = getMoonState(0);
  const moonPos = { x: moon.x, y: moon.y - (MOON.radius + 2000), z: 0 };
  const moonVel = { x: moon.vx, y: moon.vy + 60, z: 0 };
  const proxMoon = detectPlanetaryProximity(moonPos, moonVel, 0);
  assert.equal(proxMoon.bodyName, 'Moon');
  assert.equal(proxMoon.surfaceMode, true);
  assert.equal(proxMoon.hasReentryBurn, false);
  assert.equal(proxMoon.reentryIntensity, 0);
  assert.ok(proxMoon.localUp.y < -0.99);
});

test('Grid Blueprint connectivity excludes disconnected parts and supports parallel boosters', () => {
  const presets = createPresetBlueprints();
  const heavy = presets[1].clone(); // Atlas Parallel Heavy
  const aHeavy = heavy.analyze();
  assert.equal(aHeavy.hasParallelBoosters, true);
  assert.equal(aHeavy.disconnectedCount, 0);
  assert.equal(aHeavy.launchReady, true);
  assert.ok(aHeavy.fuelCapacity === 2500, `Expected 2500u fuel with parallel boosters, got ${aHeavy.fuelCapacity}`);

  // Add a floating disconnected fuel tank at x=8m
  heavy.addPartAt('fuel_tank_large', 8.0, 2.0);
  const aDisc = heavy.analyze();
  assert.equal(aDisc.disconnectedCount, 1);
  assert.equal(aDisc.launchReady, false);
  assert.equal(aDisc.fuelCapacity, 2500, 'Disconnected tank should not add fuel');
});

test('Stage detachment & parallel booster separation spawn independent RocketEntities', () => {
  const presets = createPresetBlueprints();
  const em = new EntityManager();
  const heavy = em.spawnRocket(presets[1], 0, 'Atlas');
  heavy.landed = false;

  // Detach parallel boosters first
  const boosters = em.detachStage(heavy.id, 'detach_boosters', 10);
  assert.equal(boosters.length, 2, 'Should spawn Left & Right booster entities');
  assert.equal(heavy.hasParallelBoosters, false);
  assert.equal(heavy.hasDecoupler, true);

  // Detach Stage 1 at decoupler
  const stage1 = em.detachStage(heavy.id, 'detach_stage', 20);
  assert.equal(stage1.length, 1, 'Should spawn Stage 1 entity');
  assert.equal(heavy.hasDecoupler, false);
  assert.equal(heavy.hasEngine, true, '2nd stage retains engine_vac');
  assert.equal(heavy.hasProbe, true, '2nd stage retains probe_core');
  assert.equal(em.count, 4);
});

test('Orbital Docking merges two spacecraft with docking_ports and Undock separates them', () => {
  const presets = createPresetBlueprints();
  const em = new EntityManager();
  const physics = new PhysicsEngine(em);

  const earth = getEarthState(0);
  const rOrb = EARTH.radius + 16000;
  const vCirc = Math.sqrt(EARTH.mu / rOrb);

  const shipA = em.spawnRocket(presets[2], 0, 'Station'); // Docking Ferry
  const shipB = em.spawnRocket(presets[2], 0, 'Visitor');
  shipA.landed = false;
  shipB.landed = false;
  shipA.pos = { x: earth.x, y: earth.y + rOrb, z: 0 };
  shipA.vel = { x: earth.vx + vCirc, y: earth.vy, z: 0 };
  shipB.pos = { x: earth.x + 6, y: earth.y + rOrb, z: 0 };
  shipB.vel = { x: earth.vx + vCirc - 1.5, y: earth.vy, z: 0 };
  em.setActive(shipA.id);

  const initFuelA = shipA.fuelSystem.fuelRemaining;
  physics.step(0.05); // triggers automatic orbital docking capture

  assert.equal(em.count, 1, 'Docked ships merge into 1 entity');
  assert.equal(em.achievements.has('orbital_docking'), true);
  assert.ok(shipA.fuelSystem.fuelRemaining > initFuelA, 'Combined fuel after docking');
  assert.equal(shipA.dockedModules.length, 1);

  const undocked = em.detachStage(shipA.id, 'undock', physics.simTime);
  assert.equal(undocked.length, 1);
  assert.equal(em.count, 2, 'Undocking restores 2 independent vessels');
});

test('Multi-segment escape trajectory renders past Earth into Sun SOI & planets deflect probes', () => {
  const earth = getEarthState(0);
  const rOrb = EARTH.radius + 15000;
  const vEsc = Math.sqrt((2 * EARTH.mu) / rOrb) + 180; // hyperbolic Earth escape
  const pos = { x: earth.x, y: earth.y + rOrb, z: 0 };
  const vel = { x: earth.vx + vEsc, y: earth.vy, z: 0 };

  const traj = predictTrajectory(pos, vel, 0, { maxSteps: 320, dt: 2.2 });
  assert.ok(traj.segments.length >= 2, `Expected multi-SOI segments, got ${traj.segments.length}`);
  assert.equal(traj.segments[0].refBodyId, 'Earth');
  assert.equal(traj.segments[1].refBodyId, 'Sun');
  const lastSeg = traj.segments[traj.segments.length - 1];
  const lastPt = lastSeg.points[lastSeg.points.length - 1];
  const distFromEarth = Math.hypot(lastPt.x - earth.x, lastPt.y - earth.y);
  assert.ok(distFromEarth > EARTH.soiRadius * 1.5, `Escape trajectory should extend well past Earth SOI (${distFromEarth})`);

  // Verify Mars gravitational deflection on a passing probe
  const presets = createPresetBlueprints();
  const em = new EntityManager();
  const physics = new PhysicsEngine(em);
  const probe = em.spawnRocket(presets[2], 0, 'Flyby');
  const mars = getBodyState('Mars', 0);
  probe.landed = false;
  probe.pos = { x: mars.x - 45000, y: mars.y + 45000, z: 0 };
  probe.vel = { x: mars.vx + 220, y: mars.vy, z: 0 };
  const initVyRel = probe.vel.y - mars.vy;
  for (let i = 0; i < 60; i++) physics.step(0.05);
  const finalVyRel = probe.vel.y - getBodyState('Mars', physics.simTime).vy;
  assert.ok(finalVyRel < initVyRel - 1.0, `Mars gravity should pull probe downward (-Y): ${initVyRel} -> ${finalVyRel}`);
});

console.log(`\nALL ${passed} SIMULATION TESTS PASSED!`);
