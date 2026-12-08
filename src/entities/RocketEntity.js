import { EARTH, FUEL_MASS_PER_UNIT, G0, MOON } from '../config/constants.js';
import { FuelSystem } from '../physics/FuelSystem.js';
import {
  detectPlanetaryProximity,
  getAllBodyStates,
} from '../physics/GravityField.js';
import { computeOrbitalElements } from '../physics/OrbitMath.js';
import { quatIdentity } from '../physics/QuatMath.js';

export class RocketEntity {
  constructor({
    id,
    name,
    blueprint,
    spawnPosition,
    spawnVelocity = { x: 0, y: 0, z: 0 },
    launchTime = 0,
  }) {
    this.id = id;
    this.name = name || blueprint.name || `Rocket-${id}`;
    this.blueprint = blueprint.clone();
    this.analysis = this.blueprint.analyze();
    this.fuelSystem = new FuelSystem(this.analysis, 'bottom_up');

    this.hasProbe = this.analysis.hasProbe;
    this.hasEngine = this.analysis.hasEngine;
    this.hasLandingGear = this.analysis.hasLandingGear;
    this.hasDecoupler = this.analysis.hasDecoupler;
    this.hasDockingPort = this.analysis.hasDockingPort;
    this.hasParallelBoosters = this.analysis.hasParallelBoosters;
    this.safeLandingSpeed = this.analysis.safeLandingSpeed || 14.0;
    this.gearDeployed = true;

    this.dockedModules = []; // { dockGroupId, name, items }
    this.dockCooldown = 0; // seconds before allowing re-docking after undock
    this.visualDirty = false;

    this.pos = { ...spawnPosition };
    this.vel = { ...spawnVelocity };
    this.quat = quatIdentity();
    this.angVel = { x: 0, y: 0, z: 0 };

    this.engineOn = false;
    this.throttle = 1.0;
    this.sasEnabled = true;
    this.controls = { pitch: 0, yaw: 0, roll: 0 };

    this.landed = true;
    this.landedBody = 'Earth';
    this.crashed = false;
    this.flameout = false;
    this.lastControlAlert = '';
    this.launchedAt = launchTime;
    this.maxAltitude = 0;

    this.currentThrust = 0;
    this.currentIsp = 0;
    this.currentDrag = 0;
    this.currentPressure = 1.0;
    this.currentGForce = 1.0;
    this.navTarget = null;
    this.orbit = computeOrbitalElements(this.pos, this.vel, launchTime);
    this.proximity = detectPlanetaryProximity(this.pos, this.vel, launchTime);
    this.altitudeEarth = 0;
    this.altitudeMoon = MOON.orbitRadius;
  }

  rebuildFromBlueprint(nextBlueprint) {
    this.blueprint = nextBlueprint.clone();
    this.analysis = this.blueprint.analyze();
    this.fuelSystem = new FuelSystem(this.analysis, this.fuelSystem.drainMode);
    this.hasProbe = this.analysis.hasProbe;
    this.hasEngine = this.analysis.hasEngine;
    this.hasLandingGear = this.analysis.hasLandingGear;
    this.hasDecoupler = this.analysis.hasDecoupler;
    this.hasDockingPort = this.analysis.hasDockingPort;
    this.hasParallelBoosters = this.analysis.hasParallelBoosters;
    this.safeLandingSpeed = this.analysis.safeLandingSpeed || 14.0;
    if (!this.hasProbe || !this.hasEngine) {
      this.engineOn = false;
    }
    this.visualDirty = true;
  }

  getAvailableDetachActions() {
    const actions = [];
    if (this.dockedModules.length > 0) {
      actions.push({ type: 'undock', label: 'Undock Module' });
    }
    if (this.hasParallelBoosters) {
      actions.push({ type: 'detach_boosters', label: 'Detach Parallel Boosters' });
    }
    if (this.hasDecoupler) {
      actions.push({ type: 'detach_stage', label: 'Detach Lower Stage' });
    }
    return actions;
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

  toggleGear() {
    if (!this.hasLandingGear) return false;
    if (!this.hasProbe) {
      this.lastControlAlert = 'NO PROBE CORE: Gear actuator locked!';
      return false;
    }
    this.gearDeployed = !this.gearDeployed;
    return this.gearDeployed;
  }

  get effectiveSafeLandingSpeed() {
    return this.hasLandingGear && this.gearDeployed ? 28.0 : 14.0;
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

  computePropulsion(pressureRatio) {
    this.currentPressure = pressureRatio;

    if (
      !this.hasProbe ||
      !this.engineOn ||
      !this.hasEngine ||
      this.throttle <= 0.001 ||
      this.crashed
    ) {
      return { thrust: 0, isp: 0, fuelUnitsPerSec: 0 };
    }
    if (this.fuelSystem.fuelRemaining <= 1e-9) {
      this.engineOn = false;
      this.flameout = true;
      return { thrust: 0, isp: 0, fuelUnitsPerSec: 0 };
    }

    const p = Math.min(1, pressureRatio);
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
    const states = getAllBodyStates(simTime);
    const e = states.Earth;
    const m = states.Moon;
    this.altitudeEarth =
      Math.hypot(this.pos.x - e.x, this.pos.y - e.y, this.pos.z - e.z) -
      EARTH.radius;
    this.altitudeMoon =
      Math.hypot(this.pos.x - m.x, this.pos.y - m.y, this.pos.z - m.z) -
      MOON.radius;
    if (this.altitudeEarth > this.maxAltitude) {
      this.maxAltitude = this.altitudeEarth;
    }
  }
}
