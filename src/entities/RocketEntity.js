import { EARTH, FUEL_MASS_PER_UNIT, G0, MOON } from '../config/constants.js';
import { FuelSystem } from '../physics/FuelSystem.js';
import {
  detectPlanetaryProximity,
  getAtmosphereAtAltitude,
  getMoonState,
} from '../physics/GravityField.js';
import { computeOrbitalElements } from '../physics/OrbitMath.js';
import { quatIdentity } from '../physics/QuatMath.js';

export class RocketEntity {
  constructor({ id, name, blueprint, spawnPosition, launchTime = 0 }) {
    this.id = id;
    this.name = name || blueprint.name || `Rocket-${id}`;
    this.blueprint = blueprint.clone();
    this.analysis = this.blueprint.analyze();
    this.fuelSystem = new FuelSystem(this.analysis, 'bottom_up');

    // Control gate: Probe Core is strictly required!
    this.hasProbe = this.analysis.hasProbe;
    this.hasEngine = this.analysis.hasEngine;

    // Position is the rocket's base (y=0 in rocket local space) in world meters (Float64)
    this.pos = { ...spawnPosition };
    this.vel = { x: 0, y: 0, z: 0 };
    this.quat = quatIdentity();
    // Angular velocity in rocket-local axes (rad/s): x=pitch, y=roll, z=yaw
    this.angVel = { x: 0, y: 0, z: 0 };

    // Engine & Flight controls
    this.engineOn = false;
    this.throttle = 1.0; // [0..1]
    this.sasEnabled = true; // attitude damping when probe present
    this.controls = {
      pitch: 0, // W/S (-1 / +1 around local X)
      yaw: 0,   // A/D (+1 / -1 around local Z)
      roll: 0,  // Q/E (+1 / -1 around local Y)
    };

    // Flight state & telemetry
    this.landed = true;
    this.landedBody = 'Earth';
    this.crashed = false;
    this.flameout = false;
    this.lastControlAlert = '';
    this.launchedAt = launchTime;
    this.maxAltitude = 0;

    // Current instantaneous outputs for HUD / plume rendering
    this.currentThrust = 0;
    this.currentIsp = 0;
    this.currentDrag = 0;
    this.currentPressure = 1.0;
    this.currentGForce = 1.0;
    this.navTarget = null;
    this.orbit = computeOrbitalElements(this.pos, this.vel, launchTime);
    this.proximity = detectPlanetaryProximity(this.pos, this.vel, launchTime);
  }

  get wetMass() {
    return this.fuelSystem.wetMass;
  }

  get dryMass() {
    return this.fuelSystem.dryMass;
  }

  get comY() {
    return this.fuelSystem.comY;
  }

  get totalHeight() {
    return this.analysis.totalHeight;
  }

  setEngineEnabled(enabled) {
    if (!this.hasProbe) {
      this.engineOn = false;
      this.lastControlAlert = 'NO PROBE CORE: Rocket is uncontrollable!';
      return false;
    }
    if (this.crashed) {
      this.engineOn = false;
      return false;
    }
    if (enabled && !this.hasEngine) {
      this.engineOn = false;
      this.lastControlAlert = 'NO ENGINE: Add an engine in Blueprint Builder.';
      return false;
    }
    if (enabled && this.fuelSystem.fuelRemaining <= 0) {
      this.engineOn = false;
      this.flameout = true;
      this.lastControlAlert = 'FUEL DEPLETED: Tanks empty.';
      return false;
    }
    this.engineOn = Boolean(enabled);
    this.flameout = false;
    this.lastControlAlert = '';
    return true;
  }

  toggleEngine() {
    return this.setEngineEnabled(!this.engineOn);
  }

  setThrottle(val) {
    if (!this.hasProbe) {
      this.lastControlAlert = 'NO PROBE CORE: Controls locked!';
      return false;
    }
    this.throttle = Math.max(0, Math.min(1, val));
    return true;
  }

  setControlInputs(pitch, yaw, roll) {
    if (!this.hasProbe || this.crashed) {
      this.controls.pitch = 0;
      this.controls.yaw = 0;
      this.controls.roll = 0;
      return false;
    }
    this.controls.pitch = Math.max(-1, Math.min(1, pitch));
    this.controls.yaw = Math.max(-1, Math.min(1, yaw));
    this.controls.roll = Math.max(-1, Math.min(1, roll));
    return true;
  }

  toggleSAS() {
    if (!this.hasProbe) {
      this.lastControlAlert = 'NO PROBE CORE: SAS unavailable!';
      return false;
    }
    this.sasEnabled = !this.sasEnabled;
    return this.sasEnabled;
  }

  /**
   * Computes current effective thrust (N), Isp (s), and fuel burn rate (units/s) for current altitude.
   */
  computePropulsion(altitudeEarth) {
    const atmo = getAtmosphereAtAltitude(altitudeEarth);
    this.currentPressure = atmo.pressureRatio;

    if (!this.hasProbe || !this.engineOn || !this.hasEngine || this.throttle <= 0.001 || this.crashed) {
      return { thrust: 0, isp: 0, fuelUnitsPerSec: 0 };
    }
    if (this.fuelSystem.fuelRemaining <= 1e-9) {
      this.engineOn = false;
      this.flameout = true;
      return { thrust: 0, isp: 0, fuelUnitsPerSec: 0 };
    }

    // Interpolate SL <-> Vac thrust and Isp by atmospheric pressure ratio
    const p = atmo.pressureRatio;
    const thrustMax =
      this.analysis.thrustVac * (1 - p) + this.analysis.thrustSL * p;
    const isp =
      this.analysis.avgIspVac * (1 - p) + this.analysis.avgIspSL * p;

    const thrust = thrustMax * this.throttle;
    const massFlowKg = isp > 0 ? thrust / (isp * G0) : 0;
    const fuelUnitsPerSec = massFlowKg / FUEL_MASS_PER_UNIT;

    return { thrust, isp, fuelUnitsPerSec };
  }

  updateTelemetry(simTime) {
    this.orbit = computeOrbitalElements(this.pos, this.vel, simTime);
    this.proximity = detectPlanetaryProximity(this.pos, this.vel, simTime);
    const altEarth = Math.hypot(this.pos.x, this.pos.y, this.pos.z) - EARTH.radius;
    if (altEarth > this.maxAltitude) this.maxAltitude = altEarth;

    // Also compute surface altitude relative to landed/nearest body
    const moon = getMoonState(simTime);
    const distMoon = Math.hypot(
      this.pos.x - moon.x,
      this.pos.y - moon.y,
      this.pos.z - moon.z
    );
    this.altitudeEarth = altEarth;
    this.altitudeMoon = distMoon - MOON.radius;
  }
}
