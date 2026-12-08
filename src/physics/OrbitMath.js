import { EARTH, MOON } from '../config/constants.js';
import { getGravityAcceleration, getMoonState, MOON_SOI_RADIUS } from './GravityField.js';

/**
 * Computes instantaneous 2-body Keplerian orbital elements around dominant body (Earth or Moon SOI).
 */
export function computeOrbitalElements(pos, vel, t) {
  const moon = getMoonState(t);
  const dxM = pos.x - moon.x;
  const dyM = pos.y - moon.y;
  const dzM = pos.z - moon.z;
  const distMoon = Math.hypot(dxM, dyM, dzM);

  const inMoonSOI = distMoon <= MOON_SOI_RADIUS;
  const body = inMoonSOI ? MOON : EARTH;
  const mu = body.mu;

  const rx = inMoonSOI ? dxM : pos.x;
  const ry = inMoonSOI ? dyM : pos.y;
  const rz = inMoonSOI ? dzM : pos.z;

  const vx = inMoonSOI ? vel.x - moon.vx : vel.x;
  const vy = inMoonSOI ? vel.y - moon.vy : vel.y;
  const vz = inMoonSOI ? vel.z - moon.vz : vel.z;

  const r = Math.hypot(rx, ry, rz);
  const v2 = vx * vx + vy * vy + vz * vz;
  const v = Math.sqrt(v2);

  if (r < 1) {
    return {
      referenceBody: body.name,
      inMoonSOI,
      altitude: 0,
      speed: v,
      apoapsisAlt: 0,
      periapsisAlt: 0,
      eccentricity: 0,
      semiMajorAxis: 0,
      period: 0,
      isEscape: false,
    };
  }

  // Specific angular momentum h = r x v
  const hx = ry * vz - rz * vy;
  const hy = rz * vx - rx * vz;
  const hz = rx * vy - ry * vx;
  const h2 = hx * hx + hy * hy + hz * hz;

  // Eccentricity vector: e_vec = ((v^2 - mu/r)*r - (r.v)*v) / mu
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
    period = 2 * Math.PI * Math.sqrt(Math.pow(Math.max(semiMajorAxis, 1), 3) / mu);
  }

  return {
    referenceBody: body.name,
    inMoonSOI,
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
 * Numerical RK4 forward trajectory predictor under Earth + Moon time-dependent gravity.
 * Used by the Orbital Map to draw the live predicted trajectory, Ap/Pe markers, and impact/encounter nodes.
 */
export function predictTrajectory(pos, vel, t0, options = {}) {
  const maxSteps = options.maxSteps ?? 260;
  const baseDt = options.dt ?? 2.0;
  const points = [];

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
  let moonEncounter = null;

  let prevRE = Math.hypot(x, y, z);
  let prevDr = 0;

  // If on or very near surface with near-zero velocity, return minimal point
  if (prevRE <= EARTH.radius + 15 && Math.hypot(vx, vy, vz) < 5) {
    return { points: [{ x, y, z, vx, vy, vz, t }], apoapsis, periapsis, impact, moonEncounter };
  }

  const startX = x;
  const startY = y;
  const startZ = z;
  let accumulatedAngle = 0;
  let prevAngle = Math.atan2(y, x);

  points.push({ x, y, z, vx, vy, vz, t });

  for (let i = 0; i < maxSteps; i++) {
    const rE = Math.hypot(x, y, z);
    // Adaptive step size: smaller near Earth/Moon, larger in deep space
    const moonNow = getMoonState(t);
    const rM = Math.hypot(x - moonNow.x, y - moonNow.y, z - moonNow.z);
    const minDist = Math.min(rE, rM);
    const dt = Math.max(0.8, Math.min(18.0, baseDt * (minDist / EARTH.radius)));

    // RK4 step
    const k1a = getGravityAcceleration(x, y, z, t);
    const k1vx = vx;
    const k1vy = vy;
    const k1vz = vz;

    const k2x = x + 0.5 * dt * k1vx;
    const k2y = y + 0.5 * dt * k1vy;
    const k2z = z + 0.5 * dt * k1vz;
    const k2vx = vx + 0.5 * dt * k1a.ax;
    const k2vy = vy + 0.5 * dt * k1a.ay;
    const k2vz = vz + 0.5 * dt * k1a.az;
    const k2a = getGravityAcceleration(k2x, k2y, k2z, t + 0.5 * dt);

    const k3x = x + 0.5 * dt * k2vx;
    const k3y = y + 0.5 * dt * k2vy;
    const k3z = z + 0.5 * dt * k2vz;
    const k3vx = vx + 0.5 * dt * k2a.ax;
    const k3vy = vy + 0.5 * dt * k2a.ay;
    const k3vz = vz + 0.5 * dt * k2a.az;
    const k3a = getGravityAcceleration(k3x, k3y, k3z, t + 0.5 * dt);

    const k4x = x + dt * k3vx;
    const k4y = y + dt * k3vy;
    const k4z = z + dt * k3vz;
    const k4vx = vx + dt * k3a.ax;
    const k4vy = vy + dt * k3a.ay;
    const k4vz = vz + dt * k3a.az;
    const k4a = getGravityAcceleration(k4x, k4y, k4z, t + dt);

    x += (dt / 6) * (k1vx + 2 * k2vx + 2 * k3vx + k4vx);
    y += (dt / 6) * (k1vy + 2 * k2vy + 2 * k3vy + k4vy);
    z += (dt / 6) * (k1vz + 2 * k2vz + 2 * k3vz + k4vz);
    vx += (dt / 6) * (k1a.ax + 2 * k2a.ax + 2 * k3a.ax + k4a.ax);
    vy += (dt / 6) * (k1a.ay + 2 * k2a.ay + 2 * k3a.ay + k4a.ay);
    vz += (dt / 6) * (k1a.az + 2 * k2a.az + 2 * k3a.az + k4a.az);
    t += dt;

    points.push({ x, y, z, vx, vy, vz, t });

    const newRE = Math.hypot(x, y, z);
    const dr = newRE - prevRE;

    if (i > 1) {
      if (prevDr > 0 && dr <= 0 && !apoapsis) {
        apoapsis = { x, y, z, alt: newRE - EARTH.radius, t };
      } else if (prevDr < 0 && dr >= 0 && !periapsis) {
        periapsis = { x, y, z, alt: newRE - EARTH.radius, t };
      }
    }
    prevDr = dr;
    prevRE = newRE;

    // Check Earth surface impact
    if (newRE <= EARTH.radius) {
      impact = { x, y, z, body: 'Earth', t };
      break;
    }

    // Check Moon SOI / impact
    const moonNext = getMoonState(t);
    const distMoon = Math.hypot(x - moonNext.x, y - moonNext.y, z - moonNext.z);
    if (distMoon <= MOON.radius) {
      impact = { x, y, z, body: 'Moon', t };
      break;
    }
    if (distMoon <= MOON_SOI_RADIUS && !moonEncounter) {
      moonEncounter = { x, y, z, distMoon, t };
    }

    // Stop after completing ~1.05 full revolutions around Earth
    const curAngle = Math.atan2(y, x);
    let dAngle = curAngle - prevAngle;
    if (dAngle > Math.PI) dAngle -= 2 * Math.PI;
    if (dAngle < -Math.PI) dAngle += 2 * Math.PI;
    accumulatedAngle += Math.abs(dAngle);
    prevAngle = curAngle;

    if (accumulatedAngle >= Math.PI * 2.08 && Math.hypot(x - startX, y - startY, z - startZ) < EARTH.radius * 0.6) {
      break;
    }
    // Or if escaping very far
    if (newRE > MOON.orbitRadius * 2.2) {
      break;
    }
  }

  return { points, apoapsis, periapsis, impact, moonEncounter };
}
