import {
  BODY_BY_ID,
  CELESTIAL_BODIES,
  EARTH,
  MARS,
  MOON,
  SUN,
  VENUS,
} from '../config/constants.js';

export const MOON_SOI_RADIUS = MOON.soiRadius;

function computeCircularOrbit(body, t) {
  const angle = body.initialAngle + body.angularVelocity * t;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const r = body.orbitRadius;
  const v = body.orbitalSpeed;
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
 * Returns world-space state { body, x, y, z, vx, vy, vz, angle } for any CelestialBody at time t.
 */
export function getBodyState(bodyId, t) {
  const body = BODY_BY_ID[bodyId];
  if (!body || body.id === 'Sun') {
    return { body: SUN, angle: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
  }
  if (!body.parentId || body.parentId === 'Sun') {
    const o = computeCircularOrbit(body, t);
    return { body, ...o };
  }
  // Moon around parent planet (Earth)
  const parent = getBodyState(body.parentId, t);
  const rel = computeCircularOrbit(body, t);
  return {
    body,
    angle: rel.angle,
    x: parent.x + rel.x,
    y: parent.y + rel.y,
    z: parent.z + rel.z,
    vx: parent.vx + rel.vx,
    vy: parent.vy + rel.vy,
    vz: parent.vz + rel.vz,
  };
}

export function getAllBodyStates(t) {
  const earth = getBodyState('Earth', t);
  const moonRel = computeCircularOrbit(MOON, t);
  const moon = {
    body: MOON,
    angle: moonRel.angle,
    x: earth.x + moonRel.x,
    y: earth.y + moonRel.y,
    z: earth.z + moonRel.z,
    vx: earth.vx + moonRel.vx,
    vy: earth.vy + moonRel.vy,
    vz: earth.vz + moonRel.vz,
  };
  const venus = getBodyState('Venus', t);
  const mars = getBodyState('Mars', t);
  const sun = { body: SUN, angle: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
  return { Sun: sun, Venus: venus, Earth: earth, Moon: moon, Mars: mars };
}

export function getMoonState(t) {
  return getBodyState('Moon', t);
}

export function getEarthState(t) {
  return getBodyState('Earth', t);
}

export function getAtmosphereAtAltitude(altitude, body = EARTH) {
  return body.getAtmosphereAtAltitude(altitude);
}

/**
 * Computes combined N-body Newtonian gravitational acceleration from Sun, Venus, Earth, Moon, Mars.
 */
export function getGravityAcceleration(x, y, z, t) {
  const states = getAllBodyStates(t);
  let ax = 0;
  let ay = 0;
  let az = 0;

  let rEarth = Infinity;
  let rMoon = Infinity;

  for (const id of ['Sun', 'Venus', 'Earth', 'Moon', 'Mars']) {
    const st = states[id];
    const dx = x - st.x;
    const dy = y - st.y;
    const dz = z - st.z;
    const r2 = dx * dx + dy * dy + dz * dz;
    const r = Math.sqrt(r2);

    if (id === 'Earth') rEarth = r;
    if (id === 'Moon') rMoon = r;

    if (r > 1.0) {
      const invR3 = -st.body.mu / (r2 * r);
      ax += dx * invR3;
      ay += dy * invR3;
      az += dz * invR3;
    }
  }

  return {
    ax,
    ay,
    az,
    rEarth,
    rMoon,
    earth: states.Earth,
    moon: states.Moon,
    states,
  };
}

/**
 * Returns the active Sphere of Influence (SOI) body state for position (x, y, z) at time t.
 */
export function getDominantBodyState(x, y, z, t) {
  const states = getAllBodyStates(t);
  // Check innermost SOIs first: Moon -> Earth / Mars / Venus -> Sun
  for (const id of ['Moon', 'Earth', 'Mars', 'Venus']) {
    const st = states[id];
    const d = Math.hypot(x - st.x, y - st.y, z - st.z);
    if (d <= st.body.soiRadius) {
      return { ...st, distance: d };
    }
  }
  const sun = states.Sun;
  return { ...sun, distance: Math.hypot(x, y, z) };
}

/**
 * Universal planetary proximity & class-based atmospheric reentry detector for ALL bodies.
 * Triggers horizontal ground camera lock in surface/reentry zones and reentry burn ONLY on
 * bodies whose CelestialBody class defines an atmosphere with hasReentryBurn=true.
 */
export function detectPlanetaryProximity(pos, vel, simTime) {
  const states = getAllBodyStates(simTime);

  let best = null;
  let bestScore = Infinity;

  for (const body of CELESTIAL_BODIES) {
    const st = states[body.id];
    const dx = pos.x - st.x;
    const dy = pos.y - st.y;
    const dz = pos.z - st.z;
    const dist = Math.hypot(dx, dy, dz);
    const alt = dist - body.radius;

    const atmoHeight = body.atmosphere ? body.atmosphere.height : 0;
    const surfaceRange = Math.max(atmoHeight * 1.2, body.radius * 0.65);
    const inSurfaceZone = alt <= surfaceRange;

    // Prioritize bodies inside their surface/atmosphere envelope, or closest normalized distance
    const score = inSurfaceZone ? alt / Math.max(1, surfaceRange) : 10 + dist / body.radius;
    if (score < bestScore) {
      bestScore = score;
      const invD = dist > 1e-6 ? 1 / dist : 1;
      const nx = dx * invD;
      const ny = dy * invD;
      const nz = dz * invD;

      const rvx = vel.x - st.vx;
      const rvy = vel.y - st.vy;
      const rvz = vel.z - st.vz;
      const radialVel = rvx * nx + rvy * ny + rvz * nz;
      const relSpeed = Math.hypot(rvx, rvy, rvz);

      let isReentry = false;
      let reentryIntensity = 0;

      if (body.hasReentryBurn && alt < atmoHeight) {
        const atmo = body.getAtmosphereAtAltitude(alt);
        if (radialVel < -12 && relSpeed > 150 && atmo.pressureRatio > 0.008) {
          isReentry = true;
          reentryIntensity = Math.min(
            1,
            (atmo.density * relSpeed) / (body.id === 'Mars' ? 45 : 260)
          );
        }
      } else if (!body.hasAtmosphere && inSurfaceZone && alt < body.radius * 0.45 && radialVel < -10 && relSpeed > 35) {
        // Airless descent warning (e.g. Moon landing approach) without atmospheric reentry burn
        isReentry = true;
        reentryIntensity = 0;
      }

      best = {
        body,
        bodyName: body.name,
        bodyCenter: { x: st.x, y: st.y, z: st.z },
        altitude: alt,
        localUp: { x: nx, y: ny, z: nz },
        surfaceMode: inSurfaceZone,
        hasAtmosphere: body.hasAtmosphere,
        hasReentryBurn: body.hasReentryBurn,
        burnColor: body.atmosphere?.burnColor ?? 0xff7b29,
        isReentry,
        reentryIntensity,
      };
    }
  }

  return best;
}
