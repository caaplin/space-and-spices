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

/**
 * Universal planetary proximity & reentry/landing detector for all bodies (Earth & Moon).
 * Determines whether camera should lock to horizontal surface frame (localUp = normal from planet center)
 * and computes atmospheric reentry intensity.
 */
export function detectPlanetaryProximity(pos, vel, simTime) {
  const moon = getMoonState(simTime);

  const rE = Math.hypot(pos.x, pos.y, pos.z);
  const altEarth = rE - EARTH.radius;

  const dxM = pos.x - moon.x;
  const dyM = pos.y - moon.y;
  const dzM = pos.z - moon.z;
  const rM = Math.hypot(dxM, dyM, dzM);
  const altMoon = rM - MOON.radius;

  // Choose closest body by normalized surface proximity
  const inMoonApproach = altMoon <= MOON.radius * 0.85;
  const inEarthApproach = altEarth <= EARTH.atmosphereHeight * 1.18;

  if (inMoonApproach && (!inEarthApproach || altMoon < altEarth)) {
    const invRM = rM > 1e-6 ? 1 / rM : 1;
    const nx = dxM * invRM;
    const ny = dyM * invRM;
    const nz = dzM * invRM;

    const rvx = vel.x - moon.vx;
    const rvy = vel.y - moon.vy;
    const rvz = vel.z - moon.vz;
    const radialVel = rvx * nx + rvy * ny + rvz * nz;
    const relSpeed = Math.hypot(rvx, rvy, rvz);
    const isDescent = altMoon < MOON.radius * 0.5 && radialVel < -12 && relSpeed > 35;

    return {
      bodyName: 'Moon',
      bodyCenter: { x: moon.x, y: moon.y, z: moon.z },
      altitude: altMoon,
      localUp: { x: nx, y: ny, z: nz },
      surfaceMode: true,
      isReentry: isDescent,
      reentryIntensity: 0, // Moon has no atmosphere for plasma heating
    };
  }

  if (inEarthApproach) {
    const invRE = rE > 1e-6 ? 1 / rE : 1;
    const nx = pos.x * invRE;
    const ny = pos.y * invRE;
    const nz = pos.z * invRE;

    const radialVel = vel.x * nx + vel.y * ny + vel.z * nz;
    const speed = Math.hypot(vel.x, vel.y, vel.z);
    const atmo = getAtmosphereAtAltitude(altEarth);
    const isReentry =
      altEarth < EARTH.atmosphereHeight &&
      radialVel < -15 &&
      speed > 180 &&
      atmo.pressureRatio > 0.015;

    const heatRaw = isReentry
      ? Math.min(1, (atmo.pressureRatio * speed) / 280)
      : 0;

    return {
      bodyName: 'Earth',
      bodyCenter: { x: 0, y: 0, z: 0 },
      altitude: altEarth,
      localUp: { x: nx, y: ny, z: nz },
      surfaceMode: true,
      isReentry,
      reentryIntensity: heatRaw,
    };
  }

  // Outside surface envelope: still expose nearest body localUp for reference
  if (rM <= MOON_SOI_RADIUS) {
    const invRM = rM > 1e-6 ? 1 / rM : 1;
    return {
      bodyName: 'Moon',
      bodyCenter: { x: moon.x, y: moon.y, z: moon.z },
      altitude: altMoon,
      localUp: { x: dxM * invRM, y: dyM * invRM, z: dzM * invRM },
      surfaceMode: false,
      isReentry: false,
      reentryIntensity: 0,
    };
  }

  const invRE = rE > 1e-6 ? 1 / rE : 1;
  return {
    bodyName: 'Earth',
    bodyCenter: { x: 0, y: 0, z: 0 },
    altitude: altEarth,
    localUp: { x: pos.x * invRE, y: pos.y * invRE, z: pos.z * invRE },
    surfaceMode: false,
    isReentry: false,
    reentryIntensity: 0,
  };
}
