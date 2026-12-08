import { EARTH, MOON } from '../config/constants.js';
import {
  getAtmosphereAtAltitude,
  getGravityAcceleration,
  getMoonState,
} from './GravityField.js';
import {
  quatFromAxisAngle,
  quatMultiply,
  quatNormalize,
  rotateVecByQuat,
} from './QuatMath.js';

const CROSS_SECTION_AREA = Math.PI * 1.0 * 1.0; // 3.14 m^2 frontal area
const BASE_CD = 0.42;
const SAFE_LANDING_SPEED = 18.0; // m/s

export class PhysicsEngine {
  constructor(entityManager) {
    this.entityManager = entityManager;
    this.simTime = 0;
    this.timeWarp = 1;
  }

  setTimeWarp(warp) {
    this.timeWarp = Math.max(1, warp);
  }

  step(realDt) {
    const clampedRealDt = Math.min(realDt, 0.05);
    const totalSimDt = clampedRealDt * this.timeWarp;
    if (totalSimDt <= 0) return;

    const entities = this.entityManager.getAll();
    // Choose substep size based on whether any entity is thrusting or in atmosphere
    let needsFineStep = false;
    for (const ent of entities) {
      if (ent.engineOn || (ent.altitudeEarth !== undefined && ent.altitudeEarth < EARTH.atmosphereHeight)) {
        needsFineStep = true;
        break;
      }
    }

    const maxSubDt = needsFineStep ? 0.04 : 0.25;
    const steps = Math.max(1, Math.min(120, Math.ceil(totalSimDt / maxSubDt)));
    const dt = totalSimDt / steps;

    for (let s = 0; s < steps; s++) {
      for (const ent of entities) {
        this._stepEntity(ent, dt, this.simTime);
      }
      this.simTime += dt;
    }

    for (const ent of entities) {
      ent.updateTelemetry(this.simTime);
    }
  }

  _getEarthSurfaceRadius(x, y, z) {
    // Launchpad deck covers radius ~12m around (0, EARTH.radius, 0)
    if (y > 0 && Math.abs(x) < 12 && Math.abs(z) < 12) {
      return EARTH.radius + EARTH.launchpadHeight;
    }
    return EARTH.radius;
  }

  _stepEntity(ent, dt, t) {
    if (ent.crashed) {
      ent.currentThrust = 0;
      ent.currentDrag = 0;
      return;
    }

    const rE = Math.hypot(ent.pos.x, ent.pos.y, ent.pos.z);
    const altEarth = rE - EARTH.radius;

    // 1. Propulsion & Smart Fuel Depletion
    const prop = ent.computePropulsion(altEarth);
    let actualThrust = prop.thrust;

    if (actualThrust > 0 && prop.fuelUnitsPerSec > 0) {
      const requestedUnits = prop.fuelUnitsPerSec * dt;
      const suppliedRatio = ent.fuelSystem.consumeFuel(requestedUnits);
      actualThrust *= suppliedRatio;
      if (suppliedRatio < 0.999) {
        ent.engineOn = false;
        ent.flameout = true;
      }
    }
    ent.currentThrust = actualThrust;
    ent.currentIsp = prop.isp;

    const mass = Math.max(ent.wetMass, 10);

    // 2. Orientation & Attitude Dynamics (Probe required for control!)
    const forward = rotateVecByQuat(0, 1, 0, ent.quat);
    const moi = ent.fuelSystem.momentOfInertia;

    if (!ent.landed) {
      let torqueX = 0;
      let torqueY = 0;
      let torqueZ = 0;

      if (ent.hasProbe) {
        const ctrlAuthority =
          ent.analysis.torqueAuthority +
          (actualThrust > 0 ? ent.analysis.gimbalTorque * ent.throttle : 0);

        torqueX += ent.controls.pitch * ctrlAuthority;
        torqueY += ent.controls.roll * (ent.analysis.torqueAuthority * 0.7);
        torqueZ += ent.controls.yaw * ctrlAuthority;

        // SAS rate damping when user is not commanding that axis
        const sasGain = Math.min(moi * 3.5, ctrlAuthority * 1.4);
        if (ent.sasEnabled) {
          if (Math.abs(ent.controls.pitch) < 0.05) {
            torqueX -= ent.angVel.x * sasGain;
          }
          if (Math.abs(ent.controls.roll) < 0.05) {
            torqueY -= ent.angVel.y * sasGain;
          }
          if (Math.abs(ent.controls.yaw) < 0.05) {
            torqueZ -= ent.angVel.z * sasGain;
          }
        }
      }

      // Passive aerodynamic damping inside atmosphere (fins help stabilize!)
      const atmo = getAtmosphereAtAltitude(altEarth);
      if (atmo.density > 0.001) {
        const aeroDamp = (1 + ent.analysis.stabilityBonus * 4.0) * atmo.density * 450;
        torqueX -= ent.angVel.x * aeroDamp;
        torqueZ -= ent.angVel.z * aeroDamp;
      }

      ent.angVel.x = Math.max(-4, Math.min(4, ent.angVel.x + (torqueX / moi) * dt));
      ent.angVel.y = Math.max(-4, Math.min(4, ent.angVel.y + (torqueY / moi) * dt));
      ent.angVel.z = Math.max(-4, Math.min(4, ent.angVel.z + (torqueZ / moi) * dt));

      // Apply local angular velocity to world quaternion
      const angSpeed = Math.hypot(ent.angVel.x, ent.angVel.y, ent.angVel.z);
      if (angSpeed > 1e-6) {
        const dq = quatFromAxisAngle(
          ent.angVel.x / angSpeed,
          ent.angVel.y / angSpeed,
          ent.angVel.z / angSpeed,
          angSpeed * dt
        );
        ent.quat = quatNormalize(quatMultiply(ent.quat, dq));
      }
    } else {
      ent.angVel.x = 0;
      ent.angVel.y = 0;
      ent.angVel.z = 0;
    }

    // 3. Forces: Gravity + Thrust + Aerodynamic Drag
    const grav = getGravityAcceleration(ent.pos.x, ent.pos.y, ent.pos.z, t);
    const thrustAccX = (actualThrust * forward.x) / mass;
    const thrustAccY = (actualThrust * forward.y) / mass;
    const thrustAccZ = (actualThrust * forward.z) / mass;

    // Atmospheric drag
    const atmo = getAtmosphereAtAltitude(altEarth);
    let dragAccX = 0;
    let dragAccY = 0;
    let dragAccZ = 0;
    let dragForce = 0;

    if (atmo.density > 1e-6) {
      const speed2 =
        ent.vel.x * ent.vel.x + ent.vel.y * ent.vel.y + ent.vel.z * ent.vel.z;
      const speed = Math.sqrt(speed2);
      if (speed > 0.05) {
        // Angle-of-attack factor: sideways flight causes higher drag
        const dot = Math.abs(
          (ent.vel.x * forward.x + ent.vel.y * forward.y + ent.vel.z * forward.z) /
            speed
        );
        const aoaFactor = 1.0 + (1.0 - dot) * 2.5;
        const cd = BASE_CD * ent.analysis.dragMultiplier * aoaFactor;
        dragForce = 0.5 * atmo.density * speed2 * cd * CROSS_SECTION_AREA;
        const dragAcc = dragForce / mass;
        dragAccX = -dragAcc * (ent.vel.x / speed);
        dragAccY = -dragAcc * (ent.vel.y / speed);
        dragAccZ = -dragAcc * (ent.vel.z / speed);
      }
    }
    ent.currentDrag = dragForce;

    // 4. Handle Landed State (Launchpad or Moon/Earth resting)
    if (ent.landed) {
      if (ent.landedBody === 'Moon') {
        const moon = grav.moon;
        const nx = (ent.pos.x - moon.x) / grav.rMoon;
        const ny = (ent.pos.y - moon.y) / grav.rMoon;
        const nz = (ent.pos.z - moon.z) / grav.rMoon;
        // Moon gravity pulls inward (-n); check if thrust lifts off
        const radialThrustAcc =
          thrustAccX * nx + thrustAccY * ny + thrustAccZ * nz;
        const moonGravMag = MOON.mu / (MOON.radius * MOON.radius);
        if (radialThrustAcc > moonGravMag * 1.02) {
          ent.landed = false;
          ent.landedBody = null;
        } else {
          // Stay anchored to Moon surface moving with Moon
          const relX = ent.pos.x - moon.x;
          const relY = ent.pos.y - moon.y;
          const relZ = ent.pos.z - moon.z;
          const moonNext = getMoonState(t + dt);
          const scale = MOON.radius / Math.max(1, Math.hypot(relX, relY, relZ));
          ent.pos.x = moonNext.x + relX * scale;
          ent.pos.y = moonNext.y + relY * scale;
          ent.pos.z = moonNext.z + relZ * scale;
          ent.vel.x = moonNext.vx;
          ent.vel.y = moonNext.vy;
          ent.vel.z = moonNext.vz;
          ent.currentGForce = moonGravMag / 9.81;
          return;
        }
      } else {
        const nx = ent.pos.x / rE;
        const ny = ent.pos.y / rE;
        const nz = ent.pos.z / rE;
        const radialNetAcc =
          (grav.ax + thrustAccX) * nx +
          (grav.ay + thrustAccY) * ny +
          (grav.az + thrustAccZ) * nz;

        if (radialNetAcc > 0.05) {
          ent.landed = false;
          ent.landedBody = null;
        } else {
          const surfaceR = this._getEarthSurfaceRadius(ent.pos.x, ent.pos.y, ent.pos.z);
          ent.pos.x = nx * surfaceR;
          ent.pos.y = ny * surfaceR;
          ent.pos.z = nz * surfaceR;
          ent.vel.x = 0;
          ent.vel.y = 0;
          ent.vel.z = 0;
          ent.currentGForce = 1.0;
          return;
        }
      }
    }

    // 5. Semi-implicit Euler / Velocity-Verlet Integration in Flight
    const totalNonGravAccX = thrustAccX + dragAccX;
    const totalNonGravAccY = thrustAccY + dragAccY;
    const totalNonGravAccZ = thrustAccZ + dragAccZ;

    ent.currentGForce =
      Math.hypot(totalNonGravAccX, totalNonGravAccY, totalNonGravAccZ) / 9.81;

    const accX = grav.ax + totalNonGravAccX;
    const accY = grav.ay + totalNonGravAccY;
    const accZ = grav.az + totalNonGravAccZ;

    ent.vel.x += accX * dt;
    ent.vel.y += accY * dt;
    ent.vel.z += accZ * dt;

    ent.pos.x += ent.vel.x * dt;
    ent.pos.y += ent.vel.y * dt;
    ent.pos.z += ent.vel.z * dt;

    // 6. Surface Collision Check (Earth & Moon)
    const newRE = Math.hypot(ent.pos.x, ent.pos.y, ent.pos.z);
    const surfRE = this._getEarthSurfaceRadius(ent.pos.x, ent.pos.y, ent.pos.z);
    if (newRE <= surfRE) {
      const impactSpeed = Math.hypot(ent.vel.x, ent.vel.y, ent.vel.z);
      const nx = ent.pos.x / newRE;
      const ny = ent.pos.y / newRE;
      const nz = ent.pos.z / newRE;
      ent.pos.x = nx * surfRE;
      ent.pos.y = ny * surfRE;
      ent.pos.z = nz * surfRE;
      ent.vel.x = 0;
      ent.vel.y = 0;
      ent.vel.z = 0;
      ent.landed = true;
      ent.landedBody = 'Earth';
      if (impactSpeed >= SAFE_LANDING_SPEED) {
        ent.crashed = true;
        ent.engineOn = false;
        ent.lastControlAlert = `CRASHED ON EARTH (${impactSpeed.toFixed(1)} m/s)`;
      } else {
        ent.engineOn = false;
      }
      return;
    }

    const moonNext = getMoonState(t + dt);
    const dxM = ent.pos.x - moonNext.x;
    const dyM = ent.pos.y - moonNext.y;
    const dzM = ent.pos.z - moonNext.z;
    const newRM = Math.hypot(dxM, dyM, dzM);
    if (newRM <= MOON.radius) {
      const relVx = ent.vel.x - moonNext.vx;
      const relVy = ent.vel.y - moonNext.vy;
      const relVz = ent.vel.z - moonNext.vz;
      const impactSpeed = Math.hypot(relVx, relVy, relVz);
      const nx = dxM / newRM;
      const ny = dyM / newRM;
      const nz = dzM / newRM;
      ent.pos.x = moonNext.x + nx * MOON.radius;
      ent.pos.y = moonNext.y + ny * MOON.radius;
      ent.pos.z = moonNext.z + nz * MOON.radius;
      ent.vel.x = moonNext.vx;
      ent.vel.y = moonNext.vy;
      ent.vel.z = moonNext.vz;
      ent.landed = true;
      ent.landedBody = 'Moon';
      if (impactSpeed >= SAFE_LANDING_SPEED) {
        ent.crashed = true;
        ent.engineOn = false;
        ent.lastControlAlert = `CRASHED ON MOON (${impactSpeed.toFixed(1)} m/s)`;
      } else {
        ent.engineOn = false;
        ent.lastControlAlert = 'TOUCHDOWN ON MOON!';
      }
    }
  }
}
