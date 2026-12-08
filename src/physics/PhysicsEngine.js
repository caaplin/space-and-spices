import {
  CELESTIAL_BODIES,
  EARTH,
  LAUNCHPAD_HEIGHT,
} from '../config/constants.js';
import {
  getAllBodyStates,
  getBodyState,
  getGravityAcceleration,
} from './GravityField.js';
import {
  quatFromAxisAngle,
  quatMultiply,
  quatNormalize,
  rotateVecByQuat,
} from './QuatMath.js';

const CROSS_SECTION_AREA = Math.PI * 1.0 * 1.0;
const BASE_CD = 0.42;

export class PhysicsEngine {
  constructor(entityManager) {
    this.entityManager = entityManager;
    this.simTime = 0;
    this.timeWarp = 1;
    this.warpTarget = null; // { targetTime, label, x, y, z }
  }

  setTimeWarp(warp) {
    this.timeWarp = Math.max(1, warp);
  }

  setWarpTarget(target) {
    if (!target || target.targetTime <= this.simTime + 0.5) {
      this.warpTarget = null;
      return false;
    }
    this.warpTarget = { ...target };
    return true;
  }

  clearWarpTarget() {
    if (this.warpTarget) {
      this.warpTarget = null;
      this.timeWarp = 1;
    }
  }

  _updateAutoWarp(realDt) {
    if (!this.warpTarget) return realDt * this.timeWarp;
    const rem = this.warpTarget.targetTime - this.simTime;
    if (rem <= 0.5) {
      this.warpTarget = null;
      this.timeWarp = 1;
      return 0;
    }
    // Distance/time-adaptive warp rate: 1000x -> 100x -> 25x -> 10x -> 5x
    if (rem > 600) this.timeWarp = 1000;
    else if (rem > 120) this.timeWarp = 100;
    else if (rem > 20) this.timeWarp = 25;
    else if (rem > 4) this.timeWarp = 10;
    else this.timeWarp = 5;

    return Math.min(rem, realDt * this.timeWarp);
  }

  step(realDt) {
    const clampedRealDt = Math.min(realDt, 0.05);
    const totalSimDt = this._updateAutoWarp(clampedRealDt);
    if (totalSimDt <= 0) return;

    const entities = this.entityManager.getAll();
    let needsFineStep = false;
    for (const ent of entities) {
      if (ent.engineOn || ent.proximity?.surfaceMode) {
        needsFineStep = true;
        break;
      }
    }

    const maxSubDt = needsFineStep ? 0.05 : Math.max(0.25, totalSimDt / 80);
    const steps = Math.max(1, Math.min(160, Math.ceil(totalSimDt / maxSubDt)));
    const dt = totalSimDt / steps;

    for (let s = 0; s < steps; s++) {
      for (const ent of entities) {
        if (ent.dockCooldown > 0) ent.dockCooldown = Math.max(0, ent.dockCooldown - dt);
        this._stepEntity(ent, dt, this.simTime);
      }
      this.simTime += dt;
    }

    for (const ent of entities) {
      ent.updateTelemetry(this.simTime);
    }

    this._checkOrbitalDocking();

    if (this.warpTarget && this.simTime >= this.warpTarget.targetTime - 0.5) {
      this.warpTarget = null;
      this.timeWarp = 1;
    }
  }

  _checkOrbitalDocking() {
    const all = this.entityManager.getAll();
    if (all.length < 2) return;
    const active = this.entityManager.getActive();
    if (!active || active.landed || active.crashed || !active.hasDockingPort || active.dockCooldown > 0) {
      return;
    }
    for (const other of all) {
      if (
        other.id === active.id ||
        other.landed ||
        other.crashed ||
        !other.hasDockingPort ||
        other.dockCooldown > 0
      ) {
        continue;
      }
      const dist = Math.hypot(
        active.pos.x - other.pos.x,
        active.pos.y - other.pos.y,
        active.pos.z - other.pos.z
      );
      if (dist <= 14.0) {
        const relV = Math.hypot(
          active.vel.x - other.vel.x,
          active.vel.y - other.vel.y,
          active.vel.z - other.vel.z
        );
        if (relV <= 8.0) {
          this.entityManager.dockEntities(active, other, this.simTime);
          break;
        }
      }
    }
  }

  _getSurfaceRadiusForBody(body, relX, relY, relZ) {
    if (
      body.id === 'Earth' &&
      relY > 0 &&
      Math.abs(relX) < 12 &&
      Math.abs(relZ) < 12
    ) {
      return EARTH.radius + LAUNCHPAD_HEIGHT;
    }
    return body.radius;
  }

  _stepEntity(ent, dt, t) {
    if (ent.crashed) {
      ent.currentThrust = 0;
      ent.currentDrag = 0;
      return;
    }

    // Cancel auto-warp if user ignites engines
    if (ent.engineOn && this.warpTarget) {
      this.clearWarpTarget();
    }

    const states = getAllBodyStates(t);
    const statesNext = getAllBodyStates(t + dt);

    // Find nearest body for atmospheric drag/pressure
    let nearestSt = states.Earth;
    let nearestAlt = Infinity;
    for (const body of CELESTIAL_BODIES) {
      const st = states[body.id];
      const d = Math.hypot(ent.pos.x - st.x, ent.pos.y - st.y, ent.pos.z - st.z);
      const alt = d - body.radius;
      if (alt < nearestAlt) {
        nearestAlt = alt;
        nearestSt = st;
      }
    }

    const atmo = nearestSt.body.getAtmosphereAtAltitude(nearestAlt);

    // 1. Propulsion & Smart Fuel Depletion
    const prop = ent.computePropulsion(atmo.pressureRatio);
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
    const forward = rotateVecByQuat(0, 1, 0, ent.quat);
    const moi = ent.fuelSystem.momentOfInertia;

    // 2. Orientation & Attitude Dynamics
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

        const sasGain = Math.min(moi * 3.5, ctrlAuthority * 1.4);
        if (ent.sasEnabled) {
          if (Math.abs(ent.controls.pitch) < 0.05) torqueX -= ent.angVel.x * sasGain;
          if (Math.abs(ent.controls.roll) < 0.05) torqueY -= ent.angVel.y * sasGain;
          if (Math.abs(ent.controls.yaw) < 0.05) torqueZ -= ent.angVel.z * sasGain;
        }
      }

      if (atmo.density > 0.001) {
        const aeroDamp = (1 + ent.analysis.stabilityBonus * 4.0) * atmo.density * 450;
        torqueX -= ent.angVel.x * aeroDamp;
        torqueZ -= ent.angVel.z * aeroDamp;
      }

      ent.angVel.x = Math.max(-4, Math.min(4, ent.angVel.x + (torqueX / moi) * dt));
      ent.angVel.y = Math.max(-4, Math.min(4, ent.angVel.y + (torqueY / moi) * dt));
      ent.angVel.z = Math.max(-4, Math.min(4, ent.angVel.z + (torqueZ / moi) * dt));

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

    // 3. Forces: N-Body Gravity + Thrust + Planet-Relative Drag
    const grav = getGravityAcceleration(ent.pos.x, ent.pos.y, ent.pos.z, t);
    const thrustAccX = (actualThrust * forward.x) / mass;
    const thrustAccY = (actualThrust * forward.y) / mass;
    const thrustAccZ = (actualThrust * forward.z) / mass;

    let dragAccX = 0;
    let dragAccY = 0;
    let dragAccZ = 0;
    let dragForce = 0;

    if (atmo.density > 1e-6) {
      const rvx = ent.vel.x - nearestSt.vx;
      const rvy = ent.vel.y - nearestSt.vy;
      const rvz = ent.vel.z - nearestSt.vz;
      const speed2 = rvx * rvx + rvy * rvy + rvz * rvz;
      const speed = Math.sqrt(speed2);
      if (speed > 0.05) {
        const dot = Math.abs(
          (rvx * forward.x + rvy * forward.y + rvz * forward.z) / speed
        );
        const aoaFactor = 1.0 + (1.0 - dot) * 2.5;
        const cd = BASE_CD * ent.analysis.dragMultiplier * aoaFactor;
        dragForce = 0.5 * atmo.density * speed2 * cd * CROSS_SECTION_AREA;
        const dragAcc = dragForce / mass;
        dragAccX = -dragAcc * (rvx / speed);
        dragAccY = -dragAcc * (rvy / speed);
        dragAccZ = -dragAcc * (rvz / speed);
      }
    }
    ent.currentDrag = dragForce;

    // 4. Handle Landed State on any planet/moon
    if (ent.landed) {
      const bodyId = ent.landedBody || 'Earth';
      const bNow = states[bodyId];
      const bNext = statesNext[bodyId];
      const relX = ent.pos.x - bNow.x;
      const relY = ent.pos.y - bNow.y;
      const relZ = ent.pos.z - bNow.z;
      const r = Math.max(1, Math.hypot(relX, relY, relZ));
      const nx = relX / r;
      const ny = relY / r;
      const nz = relZ / r;

      const radialThrustAcc = thrustAccX * nx + thrustAccY * ny + thrustAccZ * nz;
      const surfG = bNow.body.surfaceGravity;

      if (radialThrustAcc > surfG * 1.01) {
        ent.landed = false;
        ent.landedBody = null;
      } else {
        const surfR = this._getSurfaceRadiusForBody(bNow.body, relX, relY, relZ);
        ent.pos.x = bNext.x + nx * surfR;
        ent.pos.y = bNext.y + ny * surfR;
        ent.pos.z = bNext.z + nz * surfR;
        ent.vel.x = bNext.vx;
        ent.vel.y = bNext.vy;
        ent.vel.z = bNext.vz;
        ent.currentGForce = surfG / 9.81;
        return;
      }
    }

    // 5. 4th-Order Runge-Kutta (RK4) Integration for accurate orbital & planetary gravity physics
    const nonGravX = thrustAccX + dragAccX;
    const nonGravY = thrustAccY + dragAccY;
    const nonGravZ = thrustAccZ + dragAccZ;
    ent.currentGForce = Math.hypot(nonGravX, nonGravY, nonGravZ) / 9.81;

    const x0 = ent.pos.x;
    const y0 = ent.pos.y;
    const z0 = ent.pos.z;
    const vx0 = ent.vel.x;
    const vy0 = ent.vel.y;
    const vz0 = ent.vel.z;

    const k1ax = grav.ax + nonGravX;
    const k1ay = grav.ay + nonGravY;
    const k1az = grav.az + nonGravZ;

    const g2 = getGravityAcceleration(
      x0 + 0.5 * dt * vx0,
      y0 + 0.5 * dt * vy0,
      z0 + 0.5 * dt * vz0,
      t + 0.5 * dt
    );
    const k2vx = vx0 + 0.5 * dt * k1ax;
    const k2vy = vy0 + 0.5 * dt * k1ay;
    const k2vz = vz0 + 0.5 * dt * k1az;
    const k2ax = g2.ax + nonGravX;
    const k2ay = g2.ay + nonGravY;
    const k2az = g2.az + nonGravZ;

    const g3 = getGravityAcceleration(
      x0 + 0.5 * dt * k2vx,
      y0 + 0.5 * dt * k2vy,
      z0 + 0.5 * dt * k2vz,
      t + 0.5 * dt
    );
    const k3vx = vx0 + 0.5 * dt * k2ax;
    const k3vy = vy0 + 0.5 * dt * k2ay;
    const k3vz = vz0 + 0.5 * dt * k2az;
    const k3ax = g3.ax + nonGravX;
    const k3ay = g3.ay + nonGravY;
    const k3az = g3.az + nonGravZ;

    const g4 = getGravityAcceleration(
      x0 + dt * k3vx,
      y0 + dt * k3vy,
      z0 + dt * k3vz,
      t + dt
    );
    const k4vx = vx0 + dt * k3ax;
    const k4vy = vy0 + dt * k3ay;
    const k4vz = vz0 + dt * k3az;
    const k4ax = g4.ax + nonGravX;
    const k4ay = g4.ay + nonGravY;
    const k4az = g4.az + nonGravZ;

    ent.pos.x = x0 + (dt / 6) * (vx0 + 2 * k2vx + 2 * k3vx + k4vx);
    ent.pos.y = y0 + (dt / 6) * (vy0 + 2 * k2vy + 2 * k3vy + k4vy);
    ent.pos.z = z0 + (dt / 6) * (vz0 + 2 * k2vz + 2 * k3vz + k4vz);
    ent.vel.x = vx0 + (dt / 6) * (k1ax + 2 * k2ax + 2 * k3ax + k4ax);
    ent.vel.y = vy0 + (dt / 6) * (k1ay + 2 * k2ay + 2 * k3ay + k4ay);
    ent.vel.z = vz0 + (dt / 6) * (k1az + 2 * k2az + 2 * k3az + k4az);

    // 6. Universal Surface Collision & Landing Achievements
    for (const body of CELESTIAL_BODIES) {
      const bNext = statesNext[body.id];
      const dx = ent.pos.x - bNext.x;
      const dy = ent.pos.y - bNext.y;
      const dz = ent.pos.z - bNext.z;
      const dist = Math.hypot(dx, dy, dz);
      const surfR = this._getSurfaceRadiusForBody(body, dx, dy, dz);

      if (dist <= surfR) {
        const invD = dist > 1e-6 ? 1 / dist : 1;
        const nx = dx * invD;
        const ny = dy * invD;
        const nz = dz * invD;

        const rvx = ent.vel.x - bNext.vx;
        const rvy = ent.vel.y - bNext.vy;
        const rvz = ent.vel.z - bNext.vz;
        const impactSpeed = Math.hypot(rvx, rvy, rvz);

        ent.pos.x = bNext.x + nx * surfR;
        ent.pos.y = bNext.y + ny * surfR;
        ent.pos.z = bNext.z + nz * surfR;
        ent.vel.x = bNext.vx;
        ent.vel.y = bNext.vy;
        ent.vel.z = bNext.vz;
        ent.landed = true;
        ent.landedBody = body.id;
        ent.engineOn = false;

        if (body.id === 'Sun' || impactSpeed >= ent.effectiveSafeLandingSpeed) {
          ent.crashed = true;
          ent.lastControlAlert =
            body.id === 'Sun'
              ? 'VAPORIZED IN SOLAR CORONA'
              : `CRASHED ON ${body.name.toUpperCase()} (${impactSpeed.toFixed(1)} m/s)`;
        } else {
          this.entityManager.recordLanding(ent, body.id);
        }
        return;
      }
    }
  }
}
