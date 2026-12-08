import { CELESTIAL_BODIES } from '../config/constants.js';
import {
  getAllBodyStates,
  getDominantBodyState,
  getGravityAcceleration,
} from './GravityField.js';

/**
 * Computes instantaneous 2-body Keplerian orbital elements around the active SOI body
 * (Moon -> Earth -> Mars -> Venus -> Sun).
 */
export function computeOrbitalElements(pos, vel, t) {
  const dom = getDominantBodyState(pos.x, pos.y, pos.z, t);
  const body = dom.body;
  const mu = body.mu;

  const rx = pos.x - dom.x;
  const ry = pos.y - dom.y;
  const rz = pos.z - dom.z;

  const vx = vel.x - dom.vx;
  const vy = vel.y - dom.vy;
  const vz = vel.z - dom.vz;

  const r = Math.hypot(rx, ry, rz);
  const v2 = vx * vx + vy * vy + vz * vz;
  const v = Math.sqrt(v2);

  if (r < 1) {
    return {
      referenceBody: body.name,
      inMoonSOI: body.id === 'Moon',
      altitude: 0,
      speed: v,
      apoapsisAlt: 0,
      periapsisAlt: 0,
      eccentricity: 0,
      semiMajorAxis: 0,
      period: 0,
      isEscape: false,
      r: 0,
    };
  }

  const hx = ry * vz - rz * vy;
  const hy = rz * vx - rx * vz;
  const hz = rx * vy - ry * vx;
  const h2 = hx * hx + hy * hy + hz * hz;

  const rdotv = rx * vx + ry * vy + rz * vz;
  const factor = v2 - mu / r;
  const ex = (factor * rx - rdotv * vx) / mu;
  const ey = (factor * ry - rdotv * vy) / mu;
  const ez = (factor * rz - rdotv * vz) / mu;
  const ecc = Math.hypot(ex, ey, ez);

  const energy = 0.5 * v2 - mu / r;
  const isEscape = energy >= 0 || ecc >= 1.0;

  let semiMajorAxis = Infinity;
  let periapsisR = (h2 / mu) / (1 + ecc);
  let apoapsisR = Infinity;
  let period = Infinity;

  if (!isEscape) {
    semiMajorAxis = -mu / (2 * energy);
    periapsisR = semiMajorAxis * (1 - ecc);
    apoapsisR = semiMajorAxis * (1 + ecc);
    period =
      2 * Math.PI * Math.sqrt(Math.pow(Math.max(semiMajorAxis, 1), 3) / mu);
  }

  return {
    referenceBody: body.name,
    inMoonSOI: body.id === 'Moon',
    altitude: r - body.radius,
    speed: v,
    apoapsisAlt: isEscape ? Infinity : apoapsisR - body.radius,
    periapsisAlt: periapsisR - body.radius,
    eccentricity: ecc,
    semiMajorAxis,
    period,
    isEscape,
    r,
  };
}

/**
 * Multi-segment RK4 N-body forward trajectory predictor.
 * Automatically transitions SOI segments (e.g. Earth -> Sun -> Mars/Venus/Moon) so
 * escape trajectories render cleanly past Earth across the solar system.
 */
export function predictTrajectory(pos, vel, t0, options = {}) {
  const maxSteps = options.maxSteps ?? 360;
  const baseDt = options.dt ?? 2.0;
  const forceSunFrame = options.forceSunFrame ?? false;

  const startDom = forceSunFrame
    ? { ...getAllBodyStates(t0).Sun }
    : getDominantBodyState(pos.x, pos.y, pos.z, t0);
  let curRefId = startDom.body.id;

  const points = [];
  const segments = [];
  let curSeg = { refBodyId: curRefId, points: [] };
  segments.push(curSeg);

  let x = pos.x;
  let y = pos.y;
  let z = pos.z;
  let vx = vel.x;
  let vy = vel.y;
  let vz = vel.z;
  let t = t0;

  let apoapsis = null;
  let periapsis = null;
  let impact = null;
  let encounter = null;

  const startRelX = x - startDom.x;
  const startRelY = y - startDom.y;
  const startRelZ = z - startDom.z;
  const startR = Math.hypot(startRelX, startRelY, startRelZ);
  const startRelV = Math.hypot(
    vx - startDom.vx,
    vy - startDom.vy,
    vz - startDom.vz
  );

  if (startR <= startDom.body.radius + 15 && startRelV < 5) {
    const pt0 = { x, y, z, rx: startRelX, ry: startRelY, rz: startRelZ, vx, vy, vz, t };
    points.push(pt0);
    curSeg.points.push(pt0);
    return {
      refBodyId: curRefId,
      points,
      segments,
      apoapsis,
      periapsis,
      impact,
      encounter,
      moonEncounter: null,
    };
  }

  let prevR = startR;
  let prevDr = 0;
  let accumulatedAngle = 0;
  let prevAngle = Math.atan2(startRelY, startRelX);
  let segStartR = startR;
  let segStartRelX = startRelX;
  let segStartRelY = startRelY;
  let segStartRelZ = startRelZ;

  const pt0 = {
    x,
    y,
    z,
    rx: startRelX,
    ry: startRelY,
    rz: startRelZ,
    vx,
    vy,
    vz,
    t,
  };
  points.push(pt0);
  curSeg.points.push(pt0);

  for (let i = 0; i < maxSteps; i++) {
    const statesNow = getAllBodyStates(t);
    const refNow = statesNow[curRefId];
    const rRef = Math.hypot(x - refNow.x, y - refNow.y, z - refNow.z);

    // Dynamic step size: fine near planets, smooth solar step once outside planet SOI
    const dt =
      options.fixedDt ??
      (curRefId === 'Sun'
        ? Math.max(40.0, Math.min(480.0, 22.0 * (rRef / 1500000)))
        : Math.max(
            0.9,
            Math.min(45.0, baseDt * (rRef / Math.max(10000, refNow.body.radius)))
          ));

    const k1a = getGravityAcceleration(x, y, z, t);
    const k1vx = vx;
    const k1vy = vy;
    const k1vz = vz;

    const k2a = getGravityAcceleration(
      x + 0.5 * dt * k1vx,
      y + 0.5 * dt * k1vy,
      z + 0.5 * dt * k1vz,
      t + 0.5 * dt
    );
    const k2vx = vx + 0.5 * dt * k1a.ax;
    const k2vy = vy + 0.5 * dt * k1a.ay;
    const k2vz = vz + 0.5 * dt * k1a.az;

    const k3a = getGravityAcceleration(
      x + 0.5 * dt * k2vx,
      y + 0.5 * dt * k2vy,
      z + 0.5 * dt * k2vz,
      t + 0.5 * dt
    );
    const k3vx = vx + 0.5 * dt * k2a.ax;
    const k3vy = vy + 0.5 * dt * k2a.ay;
    const k3vz = vz + 0.5 * dt * k2a.az;

    const k4a = getGravityAcceleration(
      x + dt * k3vx,
      y + dt * k3vy,
      z + dt * k3vz,
      t + dt
    );
    const k4vx = vx + dt * k3a.ax;
    const k4vy = vy + dt * k3a.ay;
    const k4vz = vz + dt * k3a.az;

    x += (dt / 6) * (k1vx + 2 * k2vx + 2 * k3vx + k4vx);
    y += (dt / 6) * (k1vy + 2 * k2vy + 2 * k3vy + k4vy);
    z += (dt / 6) * (k1vz + 2 * k2vz + 2 * k3vz + k4vz);
    vx += (dt / 6) * (k1a.ax + 2 * k2a.ax + 2 * k3a.ax + k4a.ax);
    vy += (dt / 6) * (k1a.ay + 2 * k2a.ay + 2 * k3a.ay + k4a.ay);
    vz += (dt / 6) * (k1a.az + 2 * k2a.az + 2 * k3a.az + k4a.az);
    t += dt;

    const statesNext = getAllBodyStates(t);

    // Check SOI transitions unless forceSunFrame
    if (!forceSunFrame) {
      const nextDom = getDominantBodyState(x, y, z, t);
      if (nextDom.body.id !== curRefId) {
        // Close current segment with boundary point in old frame
        const oldRef = statesNext[curRefId];
        curSeg.points.push({
          x,
          y,
          z,
          rx: x - oldRef.x,
          ry: y - oldRef.y,
          rz: z - oldRef.z,
          vx,
          vy,
          vz,
          t,
        });

        curRefId = nextDom.body.id;
        const newRef = statesNext[curRefId];
        segStartRelX = x - newRef.x;
        segStartRelY = y - newRef.y;
        segStartRelZ = z - newRef.z;
        segStartR = Math.hypot(segStartRelX, segStartRelY, segStartRelZ);
        prevR = segStartR;
        prevDr = 0;
        accumulatedAngle = 0;
        prevAngle = Math.atan2(segStartRelY, segStartRelX);

        curSeg = { refBodyId: curRefId, points: [] };
        segments.push(curSeg);

        if (curRefId !== 'Sun' && curRefId !== startDom.body.id && !encounter) {
          encounter = {
            x,
            y,
            z,
            rx: segStartRelX,
            ry: segStartRelY,
            rz: segStartRelZ,
            body: curRefId,
            dist: segStartR,
            t,
          };
        }
      }
    }

    const refNext = statesNext[curRefId];
    const rx = x - refNext.x;
    const ry = y - refNext.y;
    const rz = z - refNext.z;
    const newR = Math.hypot(rx, ry, rz);

    const pt = { x, y, z, rx, ry, rz, vx, vy, vz, t };
    points.push(pt);
    curSeg.points.push(pt);

    const dr = newR - prevR;
    if (curSeg.points.length > 2) {
      if (prevDr > 0 && dr <= 0 && !apoapsis) {
        apoapsis = {
          x,
          y,
          z,
          rx,
          ry,
          rz,
          refBodyId: curRefId,
          alt: newR - refNext.body.radius,
          t,
        };
      } else if (prevDr < 0 && dr >= 0 && !periapsis) {
        periapsis = {
          x,
          y,
          z,
          rx,
          ry,
          rz,
          refBodyId: curRefId,
          alt: newR - refNext.body.radius,
          t,
        };
      }
    }
    prevDr = dr;
    prevR = newR;

    for (const body of CELESTIAL_BODIES) {
      const bst = statesNext[body.id];
      const distB = Math.hypot(x - bst.x, y - bst.y, z - bst.z);
      if (distB <= body.radius) {
        impact = {
          x,
          y,
          z,
          rx,
          ry,
          rz,
          refBodyId: curRefId,
          body: body.name,
          t,
        };
        break;
      }
      if (
        body.id !== curRefId &&
        body.id !== 'Sun' &&
        distB <= body.soiRadius &&
        !encounter
      ) {
        encounter = {
          x,
          y,
          z,
          rx: x - bst.x,
          ry: y - bst.y,
          rz: z - bst.z,
          body: body.name,
          dist: distB,
          t,
        };
      }
    }
    if (impact) break;

    const curAngle = Math.atan2(ry, rx);
    let dAngle = curAngle - prevAngle;
    if (dAngle > Math.PI) dAngle -= 2 * Math.PI;
    if (dAngle < -Math.PI) dAngle += 2 * Math.PI;
    accumulatedAngle += Math.abs(dAngle);
    prevAngle = curAngle;

    if (
      accumulatedAngle >= Math.PI * 2.06 &&
      Math.hypot(rx - segStartRelX, ry - segStartRelY, rz - segStartRelZ) <
        Math.max(segStartR * 0.45, refNext.body.radius * 0.6)
    ) {
      break;
    }
  }

  return {
    refBodyId: startDom.body.id,
    points,
    segments,
    apoapsis,
    periapsis,
    impact,
    encounter,
    moonEncounter: encounter?.body === 'Moon' ? encounter : null,
  };
}
