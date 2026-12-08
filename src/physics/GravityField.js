import { EARTH, MOON } from '../config/constants.js';

/**
 * Returns Moon position and velocity in world XY orbital plane at simulation time t (seconds).
 */
export function getMoonState(t) {
  const angle = MOON.initialAngle + MOON.angularVelocity * t;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const r = MOON.orbitRadius;
  const v = MOON.orbitalSpeed;
  return {
    angle,
    x: r * cosA,
    y: r * sinA,
    z: 0,
    vx: -v * sinA,
    vy: v * cosA,
    vz: 0,
  };
}

/**
 * Returns atmospheric density (kg/m^3) and sea-level pressure ratio [0..1] at Earth altitude (m).
 */
export function getAtmosphereAtAltitude(altitude) {
  if (altitude >= EARTH.atmosphereHeight) {
    return { density: 0, pressureRatio: 0 };
  }
  const h = Math.max(0, altitude);
  // Smooth taper in top 15% of atmosphere so cutoff at atmosphereHeight is C1 continuous
  const rawExp = Math.exp(-h / EARTH.atmosphereScaleHeight);
  const fadeStart = EARTH.atmosphereHeight * 0.85;
  let taper = 1.0;
  if (h > fadeStart) {
    const u = (h - fadeStart) / (EARTH.atmosphereHeight - fadeStart);
    taper = Math.max(0, 1 - u * u * (3 - 2 * u));
  }
  const pressureRatio = rawExp * taper;
  return {
    density: EARTH.seaLevelDensity * pressureRatio,
    pressureRatio,
  };
}

/**
 * Computes combined Earth + Moon Newtonian gravitational acceleration vector (m/s^2).
 */
export function getGravityAcceleration(x, y, z, t) {
  // Earth at origin (0,0,0)
  const rE2 = x * x + y * y + z * z;
  const rE = Math.sqrt(rE2);
  let ax = 0;
  let ay = 0;
  let az = 0;

  if (rE > 1.0) {
    const invRE3 = -EARTH.mu / (rE2 * rE);
    ax += x * invRE3;
    ay += y * invRE3;
    az += z * invRE3;
  }

  // Moon at moonState(t)
  const moon = getMoonState(t);
  const dxM = x - moon.x;
  const dyM = y - moon.y;
  const dzM = z - moon.z;
  const rM2 = dxM * dxM + dyM * dyM + dzM * dzM;
  const rM = Math.sqrt(rM2);

  if (rM > 1.0) {
    const invRM3 = -MOON.mu / (rM2 * rM);
    ax += dxM * invRM3;
    ay += dyM * invRM3;
    az += dzM * invRM3;
  }

  return { ax, ay, az, rEarth: rE, rMoon: rM, moon };
}

export const MOON_SOI_RADIUS =
  MOON.orbitRadius * Math.pow(MOON.mu / EARTH.mu, 0.4); // ~56,800 m
