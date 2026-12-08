import { BODY_BY_ID, EARTH, MOON, SUN } from '../config/constants.js';
import { getAllBodyStates, getDominantBodyState } from './GravityField.js';
import { computeOrbitalElements, predictTrajectory } from './OrbitMath.js';

function wrapAngle(a) {
  let x = a;
  while (x > Math.PI) x -= 2 * Math.PI;
  while (x < -Math.PI) x += 2 * Math.PI;
  return x;
}

/**
 * Computes orbital transfer navigation plan to any targetBodyId ('Moon', 'Mars', 'Venus', 'Earth', 'Sun').
 * Returns exact burn point, countdown, required delta-v, and dotted transfer trajectory.
 */
export function computeNavigationPlan(rocket, targetBodyId, simTime, currentTraj = null) {
  if (!rocket || !targetBodyId || !BODY_BY_ID[targetBodyId]) return null;

  const targetBody = BODY_BY_ID[targetBodyId];
  const dom = getDominantBodyState(rocket.pos.x, rocket.pos.y, rocket.pos.z, simTime);
  const orbit = rocket.orbit || computeOrbitalElements(rocket.pos, rocket.vel, simTime);
  const statesNow = getAllBodyStates(simTime);

  if (dom.body.id === targetBodyId) {
    return {
      target: targetBodyId,
      status: 'ARRIVED',
      deltaV: 0,
      timeToBurn: 0,
      burnPoint: null,
      transferPoints: [],
      transferRefBodyId: targetBodyId,
      summary: `Inside ${targetBodyId} SOI — burn retrograde at Pe to capture/land`,
    };
  }

  const traj =
    currentTraj ||
    predictTrajectory(rocket.pos, rocket.vel, simTime, { maxSteps: 220, dt: 2.2 });

  // Case 1: Inside Earth SOI targeting Moon
  if (dom.body.id === 'Earth' && targetBodyId === 'Moon') {
    if (rocket.landed || orbit.periapsisAlt < 1000) {
      const rPark = EARTH.radius + 15000;
      const aTrans = 0.5 * (rPark + MOON.orbitRadius);
      const vCirc = Math.sqrt(EARTH.mu / rPark);
      const vTrans = Math.sqrt(EARTH.mu * (2 / rPark - 1 / aTrans));
      const estTLI = Math.max(0, vTrans - vCirc);
      const tTof = Math.PI * Math.sqrt((aTrans ** 3) / EARTH.mu);

      const earthNow = statesNow.Earth;
      const moonRelAngle =
        MOON.initialAngle + MOON.angularVelocity * (simTime + tTof) - Math.PI;
      const bx = earthNow.x + rPark * Math.cos(moonRelAngle);
      const by = earthNow.y + rPark * Math.sin(moonRelAngle);
      const bvx = earthNow.vx - vTrans * Math.sin(moonRelAngle);
      const bvy = earthNow.vy + vTrans * Math.cos(moonRelAngle);

      const preview = predictTrajectory(
        { x: bx, y: by, z: 0 },
        { x: bvx, y: bvy, z: 0 },
        simTime,
        { maxSteps: 120, dt: 4.0 }
      );

      return {
        target: 'Moon',
        status: 'ORBIT_FIRST',
        deltaV: estTLI,
        timeToBurn: null,
        burnPoint: {
          x: bx,
          y: by,
          z: 0,
          rx: bx - earthNow.x,
          ry: by - earthNow.y,
          rz: 0,
        },
        transferPoints: preview.points,
        transferRefBodyId: 'Earth',
        summary: `Reach ~15 km Earth orbit · TLI Δv ~${Math.round(estTLI)} m/s`,
      };
    }

    const pts = traj.points;
    if (!pts || pts.length < 2) return null;
    const period = Number.isFinite(orbit.period) ? orbit.period : 900;
    let best = null;
    let bestErr = Infinity;

    for (let rev = 0; rev <= 8; rev++) {
      const revOffset = rev * period;
      for (let i = 0; i < pts.length; i += 2) {
        const p = pts[i];
        const r1 = Math.hypot(p.rx, p.ry, p.rz);
        if (r1 < EARTH.radius + 2000) continue;

        const aTrans = 0.5 * (r1 + MOON.orbitRadius);
        const tTof = Math.PI * Math.sqrt((aTrans ** 3) / EARTH.mu);
        const tBurn = p.t + revOffset;
        const moonAtArrAngle = MOON.initialAngle + MOON.angularVelocity * (tBurn + tTof);
        const idealDep = moonAtArrAngle - Math.PI;
        const rocketAng = Math.atan2(p.ry, p.rx);
        const err = Math.abs(wrapAngle(rocketAng - idealDep));
        if (err < bestErr) {
          bestErr = err;
          best = { p, r1, aTrans, tBurn };
        }
      }
      if (bestErr < 0.06) break;
    }

    if (!best) return null;
    const { p, r1, aTrans, tBurn } = best;
    const stBurn = getAllBodyStates(tBurn).Earth;
    // Reconstruct world position at tBurn by rotating relative offset to Earth at tBurn
    const bx = stBurn.x + p.rx;
    const by = stBurn.y + p.ry;
    const bz = stBurn.z + p.rz;

    const stP = getAllBodyStates(p.t).Earth;
    const rvx = p.vx - stP.vx;
    const rvy = p.vy - stP.vy;
    const rvz = p.vz - stP.vz;
    const vCur = Math.hypot(rvx, rvy, rvz);
    const vTrans = Math.sqrt(EARTH.mu * (2 / r1 - 1 / aTrans));
    const deltaV = Math.max(0, vTrans - vCur);
    const scale = vCur > 1e-3 ? vTrans / vCur : 1;

    const transfer = predictTrajectory(
      { x: bx, y: by, z: bz },
      { x: stBurn.vx + rvx * scale, y: stBurn.vy + rvy * scale, z: stBurn.vz + rvz * scale },
      tBurn,
      { maxSteps: 160, dt: 4.5 }
    );

    const timeToBurn = Math.max(0, tBurn - simTime);
    return {
      target: 'Moon',
      status: timeToBurn < 12 ? 'BURN_NOW' : 'MANEUVER_PLANNED',
      deltaV,
      timeToBurn,
      burnPoint: { x: bx, y: by, z: bz, rx: p.rx, ry: p.ry, rz: p.rz, t: tBurn },
      transferPoints: transfer.points,
      transferRefBodyId: 'Earth',
      summary:
        timeToBurn < 12
          ? `BURN PROGRADE NOW · Δv ${Math.round(deltaV)} m/s`
          : `Burn in ${Math.round(timeToBurn)}s · Δv ${Math.round(deltaV)} m/s`,
    };
  }

  // Case 2: Inside Planet/Moon SOI targeting an Interplanetary Body (Mars, Venus, Sun, Earth)
  if (dom.body.id !== 'Sun') {
    const parentBody = dom.body.id === 'Moon' ? EARTH : dom.body;
    const rStartSun = parentBody.orbitRadius;
    const rEndSun = targetBody.id === 'Sun' ? SUN.radius * 0.9 : targetBody.orbitRadius;
    const aInter = 0.5 * (rStartSun + rEndSun);
    const vDepSun = Math.sqrt(SUN.mu * (2 / rStartSun - 1 / aInter));
    const vInfReq = Math.abs(vDepSun - parentBody.orbitalSpeed);
    const goingOutward = rEndSun > rStartSun;

    if (rocket.landed || orbit.periapsisAlt < 800) {
      const rPark = dom.body.radius + 15000;
      const vCirc = Math.sqrt(dom.body.mu / rPark);
      const vEsc = Math.sqrt((2 * dom.body.mu) / rPark + vInfReq * vInfReq);
      const estDV = Math.max(0, vEsc - vCirc);

      // Show heliocentric preview transfer arc from current planet to target
      const stParent = statesNow[parentBody.id];
      const scale = parentBody.orbitalSpeed > 1 ? vDepSun / parentBody.orbitalSpeed : 1;
      const preview = predictTrajectory(
        { x: stParent.x, y: stParent.y, z: 0 },
        { x: stParent.vx * scale, y: stParent.vy * scale, z: 0 },
        simTime,
        { maxSteps: 160, fixedDt: 780, forceSunFrame: true }
      );

      return {
        target: targetBodyId,
        status: 'ORBIT_FIRST',
        deltaV: estDV,
        timeToBurn: null,
        burnPoint: null,
        transferPoints: preview.points,
        transferRefBodyId: 'Sun',
        summary: `Reach ${dom.body.name} orbit · Escape Δv ~${Math.round(estDV)} m/s`,
      };
    }

    // Orbiting planet/moon: find ejection burn aligned with +parentVel (outward) or -parentVel (inward)
    const pts = traj.points;
    if (!pts || pts.length < 2) return null;

    let bestPt = pts[0];
    let bestAlign = -Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      const p = pts[i];
      const stDom = getAllBodyStates(p.t)[dom.body.id];
      const rvx = p.vx - stDom.vx;
      const rvy = p.vy - stDom.vy;
      const rvMag = Math.hypot(rvx, rvy);
      const pMag = Math.hypot(stDom.vx, stDom.vy);
      if (rvMag < 1 || pMag < 1) continue;
      const dot = (rvx * stDom.vx + rvy * stDom.vy) / (rvMag * pMag);
      const align = goingOutward ? dot : -dot;
      if (align > bestAlign) {
        bestAlign = align;
        bestPt = p;
      }
    }

    const stBurn = getAllBodyStates(bestPt.t)[dom.body.id];
    const rLocal = Math.hypot(bestPt.rx, bestPt.ry, bestPt.rz);
    const rvx = bestPt.vx - stBurn.vx;
    const rvy = bestPt.vy - stBurn.vy;
    const rvz = bestPt.vz - stBurn.vz;
    const vCur = Math.hypot(rvx, rvy, rvz);
    const vBurnReq = Math.sqrt(vInfReq * vInfReq + (2 * dom.body.mu) / Math.max(rLocal, dom.body.radius + 500));
    const deltaV = Math.max(0, vBurnReq - vCur);
    const scale = vCur > 1e-3 ? vBurnReq / vCur : 1;

    const transfer = predictTrajectory(
      { x: bestPt.x, y: bestPt.y, z: bestPt.z },
      { x: stBurn.vx + rvx * scale, y: stBurn.vy + rvy * scale, z: stBurn.vz + rvz * scale },
      bestPt.t,
      { maxSteps: 165, fixedDt: 780, forceSunFrame: true }
    );
    const timeToBurn = Math.max(0, bestPt.t - simTime);

    return {
      target: targetBodyId,
      status: timeToBurn < 12 ? 'BURN_NOW' : 'MANEUVER_PLANNED',
      deltaV,
      timeToBurn,
      burnPoint: {
        x: bestPt.x,
        y: bestPt.y,
        z: bestPt.z,
        rx: bestPt.rx,
        ry: bestPt.ry,
        rz: bestPt.rz,
        t: bestPt.t,
      },
      transferPoints: transfer.points,
      transferRefBodyId: 'Sun',
      summary:
        timeToBurn < 12
          ? `BURN ESCAPE NOW · Δv ${Math.round(deltaV)} m/s`
          : `Escape Burn in ${Math.round(timeToBurn)}s · Δv ${Math.round(deltaV)} m/s`,
    };
  }

  // Case 3: Heliocentric (Sun SOI) targeting Venus, Earth, Mars, or Sun
  const pts = traj.points;
  if (!pts || pts.length < 2) return null;

  const rTarget = targetBody.id === 'Sun' ? SUN.radius * 0.9 : targetBody.orbitRadius;
  let best = null;
  let bestErr = Infinity;

  for (let i = 0; i < pts.length; i += 2) {
    const p = pts[i];
    const r1 = Math.hypot(p.x, p.y, p.z);
    const aTrans = 0.5 * (r1 + rTarget);
    const tTof = Math.PI * Math.sqrt((aTrans ** 3) / SUN.mu);
    if (targetBody.id === 'Sun') {
      // Drop periapsis at Apoapsis (largest r1)
      const err = -r1;
      if (err < bestErr) {
        bestErr = err;
        best = { p, r1, aTrans };
      }
    } else {
      const targetAngle = targetBody.initialAngle + targetBody.angularVelocity * (p.t + tTof);
      const idealDep = targetAngle - Math.PI;
      const err = Math.abs(wrapAngle(Math.atan2(p.y, p.x) - idealDep));
      if (err < bestErr) {
        bestErr = err;
        best = { p, r1, aTrans };
      }
    }
  }

  if (!best) return null;
  const { p, r1, aTrans } = best;
  const vCur = Math.hypot(p.vx, p.vy, p.vz);
  const vTrans = Math.sqrt(Math.max(0, SUN.mu * (2 / r1 - 1 / aTrans)));
  const deltaV = Math.abs(vTrans - vCur);
  const scale = vCur > 1e-3 ? vTrans / vCur : 1;

  const transfer = predictTrajectory(
    { x: p.x, y: p.y, z: p.z },
    { x: p.vx * scale, y: p.vy * scale, z: p.vz * scale },
    p.t,
    { maxSteps: 165, fixedDt: 780, forceSunFrame: true }
  );
  const timeToBurn = Math.max(0, p.t - simTime);

  return {
    target: targetBodyId,
    status: timeToBurn < 20 ? 'BURN_NOW' : 'MANEUVER_PLANNED',
    deltaV,
    timeToBurn,
    burnPoint: { x: p.x, y: p.y, z: p.z, rx: p.x, ry: p.y, rz: p.z, t: p.t },
    transferPoints: transfer.points,
    transferRefBodyId: 'Sun',
    summary:
      timeToBurn < 20
        ? `BURN NOW · Δv ${Math.round(deltaV)} m/s`
        : `Transfer in ${Math.round(timeToBurn)}s · Δv ${Math.round(deltaV)} m/s`,
  };
}
