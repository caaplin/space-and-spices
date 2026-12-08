import { EARTH, MOON } from '../config/constants.js';
import { getMoonState } from './GravityField.js';
import { computeOrbitalElements, predictTrajectory } from './OrbitMath.js';

function wrapAngle(a) {
  let x = a;
  while (x > Math.PI) x -= 2 * Math.PI;
  while (x < -Math.PI) x += 2 * Math.PI;
  return x;
}

/**
 * Computes orbital transfer navigation plan to targetBodyName ('Moon' or 'Earth').
 * Returns exact burn point, countdown time, required delta-v, and dotted transfer trajectory.
 */
export function computeNavigationPlan(rocket, targetBodyName, simTime, currentTraj = null) {
  if (!rocket || !targetBodyName) return null;

  const orbit = rocket.orbit || computeOrbitalElements(rocket.pos, rocket.vel, simTime);
  const traj =
    currentTraj ||
    predictTrajectory(rocket.pos, rocket.vel, simTime, { maxSteps: 220, dt: 2.2 });

  // Target = Moon (from Earth space)
  if (targetBodyName === 'Moon') {
    if (orbit.inMoonSOI) {
      return {
        target: 'Moon',
        status: 'ARRIVED',
        deltaV: 0,
        timeToBurn: 0,
        burnPoint: null,
        transferPoints: [],
        summary: 'Inside Moon SOI — burn retrograde at Pe to capture/land',
      };
    }

    // If still landed or suborbital (Pe < 1000m), give launch parking-orbit guidance + preview arc
    if (rocket.landed || orbit.periapsisAlt < 1000) {
      const rPark = EARTH.radius + 15000;
      const aTrans = 0.5 * (rPark + MOON.orbitRadius);
      const vCirc = Math.sqrt(EARTH.mu / rPark);
      const vTrans = Math.sqrt(EARTH.mu * (2 / rPark - 1 / aTrans));
      const estTLI = Math.max(0, vTrans - vCirc);
      const tTof = Math.PI * Math.sqrt((aTrans ** 3) / EARTH.mu);
      const moonFuture = getMoonState(simTime + tTof);
      const depAngle = moonFuture.angle - Math.PI;

      const burnPoint = {
        x: rPark * Math.cos(depAngle),
        y: rPark * Math.sin(depAngle),
        z: 0,
      };
      // Direction perpendicular to radius (CCW prograde)
      const vx = -vTrans * Math.sin(depAngle);
      const vy = vTrans * Math.cos(depAngle);
      const preview = predictTrajectory(
        burnPoint,
        { x: vx, y: vy, z: 0 },
        simTime,
        { maxSteps: 140, dt: 4.0 }
      );

      return {
        target: 'Moon',
        status: 'ORBIT_FIRST',
        deltaV: estTLI,
        timeToBurn: null,
        burnPoint,
        transferPoints: preview.points,
        summary: `Reach ~15 km orbit · TLI Δv ~${Math.round(estTLI)} m/s`,
      };
    }

    // Orbiting Earth: search trajectory points + future orbital revs for exact phase alignment
    const pts = traj.points;
    if (!pts || pts.length < 2) return null;

    const period = Number.isFinite(orbit.period) ? orbit.period : 900;
    let bestCandidate = null;
    let bestErr = Infinity;

    // Sample every 2nd trajectory point for speed, across up to 8 future orbital revs
    const maxRevs = 8;
    for (let rev = 0; rev <= maxRevs; rev++) {
      const revOffset = rev * period;
      for (let i = 0; i < pts.length; i += 2) {
        const p = pts[i];
        const r1 = Math.hypot(p.x, p.y, p.z);
        if (r1 < EARTH.radius + 2000) continue;

        const aTrans = 0.5 * (r1 + MOON.orbitRadius);
        const tTof = Math.PI * Math.sqrt((aTrans ** 3) / EARTH.mu);
        const tBurn = p.t + revOffset;
        const moonAtArrival = getMoonState(tBurn + tTof);
        const idealDepAngle = moonAtArrival.angle - Math.PI;
        const rocketAngle = Math.atan2(p.y, p.x);
        const err = Math.abs(wrapAngle(rocketAngle - idealDepAngle));

        if (err < bestErr) {
          bestErr = err;
          bestCandidate = { p, r1, aTrans, tBurn, err };
        }
      }
      if (bestErr < 0.06) break;
    }

    if (!bestCandidate) return null;

    const { p, r1, aTrans, tBurn } = bestCandidate;
    const vCur = Math.hypot(p.vx, p.vy, p.vz);
    const vTrans = Math.sqrt(EARTH.mu * (2 / r1 - 1 / aTrans));
    const deltaV = Math.max(0, vTrans - vCur);

    const scale = vCur > 1e-3 ? vTrans / vCur : 1;
    const burnVel = {
      x: p.vx * scale,
      y: p.vy * scale,
      z: p.vz * scale,
    };

    const transfer = predictTrajectory(
      { x: p.x, y: p.y, z: p.z },
      burnVel,
      tBurn,
      { maxSteps: 170, dt: 4.0 }
    );

    const timeToBurn = Math.max(0, tBurn - simTime);
    return {
      target: 'Moon',
      status: timeToBurn < 12 ? 'BURN_NOW' : 'MANEUVER_PLANNED',
      deltaV,
      timeToBurn,
      burnPoint: { x: p.x, y: p.y, z: p.z, t: tBurn },
      burnDirection: vCur > 1e-3
        ? { x: p.vx / vCur, y: p.vy / vCur, z: p.vz / vCur }
        : { x: 1, y: 0, z: 0 },
      transferPoints: transfer.points,
      summary:
        timeToBurn < 12
          ? `BURN PROGRADE NOW · Δv ${Math.round(deltaV)} m/s`
          : `Burn in ${Math.round(timeToBurn)}s · Δv ${Math.round(deltaV)} m/s`,
    };
  }

  // Target = Earth (from Moon space or Earth orbit reentry)
  if (targetBodyName === 'Earth') {
    if (!orbit.inMoonSOI) {
      // Already in Earth space: compute retrograde deorbit burn at Apoapsis/current point
      const pts = traj.points;
      const refPt = traj.apoapsis
        ? pts.reduce((best, cur) =>
            Math.hypot(cur.x - traj.apoapsis.x, cur.y - traj.apoapsis.y) <
            Math.hypot(best.x - traj.apoapsis.x, best.y - traj.apoapsis.y)
              ? cur
              : best
          , pts[0])
        : pts[0];

      if (!refPt) return null;
      const r1 = Math.hypot(refPt.x, refPt.y, refPt.z);
      const rTargetPe = EARTH.radius + 3000; // deep inside sunset atmosphere for reentry
      const aDeorbit = 0.5 * (r1 + rTargetPe);
      const vCur = Math.hypot(refPt.vx, refPt.vy, refPt.vz);
      const vReq = Math.sqrt(Math.max(0, EARTH.mu * (2 / r1 - 1 / aDeorbit)));
      const deltaV = Math.max(0, vCur - vReq);
      const scale = vCur > 1e-3 ? vReq / vCur : 0;

      const transfer = predictTrajectory(
        { x: refPt.x, y: refPt.y, z: refPt.z },
        { x: refPt.vx * scale, y: refPt.vy * scale, z: refPt.vz * scale },
        refPt.t,
        { maxSteps: 140, dt: 2.5 }
      );
      const timeToBurn = Math.max(0, refPt.t - simTime);
      return {
        target: 'Earth',
        status: timeToBurn < 12 ? 'BURN_NOW' : 'MANEUVER_PLANNED',
        deltaV,
        timeToBurn,
        burnPoint: { x: refPt.x, y: refPt.y, z: refPt.z, t: refPt.t },
        transferPoints: transfer.points,
        summary: `Deorbit Burn in ${Math.round(timeToBurn)}s · Δv ${Math.round(deltaV)} m/s`,
      };
    }

    // Inside Moon SOI: find point on lunar trajectory whose prograde velocity aligns opposite to Moon's Earth-orbit velocity
    const pts = traj.points;
    if (!pts || pts.length < 2) return null;

    let bestPt = pts[0];
    let bestAlign = -Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      const p = pts[i];
      const m = getMoonState(p.t);
      const rvx = p.vx - m.vx;
      const rvy = p.vy - m.vy;
      const rvz = p.vz - m.vz;
      const rvMag = Math.hypot(rvx, rvy, rvz);
      const mMag = Math.hypot(m.vx, m.vy, m.vz);
      if (rvMag < 1 || mMag < 1) continue;
      // Dot with -moonVel (retrograde relative to Earth so trajectory drops back to Earth)
      const align = -(rvx * m.vx + rvy * m.vy + rvz * m.vz) / (rvMag * mMag);
      if (align > bestAlign) {
        bestAlign = align;
        bestPt = p;
      }
    }

    const m = getMoonState(bestPt.t);
    const rx = bestPt.x - m.x;
    const ry = bestPt.y - m.y;
    const rz = bestPt.z - m.z;
    const rMoon = Math.hypot(rx, ry, rz);
    const rvx = bestPt.vx - m.vx;
    const rvy = bestPt.vy - m.vy;
    const rvz = bestPt.vz - m.vz;
    const vCurMoon = Math.hypot(rvx, rvy, rvz);

    // Hyperbolic excess speed v_inf needed to drop Earth periapsis from MOON.orbitRadius to Earth atmosphere
    const aRet = 0.5 * (MOON.orbitRadius + EARTH.radius + 4000);
    const vTransAtMoon = Math.sqrt(EARTH.mu * (2 / MOON.orbitRadius - 1 / aRet));
    const vInfReq = Math.max(40, MOON.orbitalSpeed - vTransAtMoon);
    const vBurnMoon = Math.sqrt(vInfReq * vInfReq + (2 * MOON.mu) / Math.max(rMoon, MOON.radius + 500));
    const deltaV = Math.max(0, vBurnMoon - vCurMoon);

    const scale = vCurMoon > 1e-3 ? vBurnMoon / vCurMoon : 1;
    const burnVel = {
      x: m.vx + rvx * scale,
      y: m.vy + rvy * scale,
      z: m.vz + rvz * scale,
    };

    const transfer = predictTrajectory(
      { x: bestPt.x, y: bestPt.y, z: bestPt.z },
      burnVel,
      bestPt.t,
      { maxSteps: 180, dt: 4.0 }
    );
    const timeToBurn = Math.max(0, bestPt.t - simTime);

    return {
      target: 'Earth',
      status: timeToBurn < 12 ? 'BURN_NOW' : 'MANEUVER_PLANNED',
      deltaV,
      timeToBurn,
      burnPoint: { x: bestPt.x, y: bestPt.y, z: bestPt.z, t: bestPt.t },
      transferPoints: transfer.points,
      summary:
        timeToBurn < 12
          ? `RETURN BURN NOW · Δv ${Math.round(deltaV)} m/s`
          : `Earth Return in ${Math.round(timeToBurn)}s · Δv ${Math.round(deltaV)} m/s`,
    };
  }

  return null;
}
