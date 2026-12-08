import { EARTH, FUEL_MASS_PER_UNIT, G0 } from '../config/constants.js';
import { getPartDef } from '../parts/partCatalog.js';

let _uidCounter = 1;
export function nextPartUid() {
  return `bp_${_uidCounter++}`;
}

export class Blueprint {
  constructor(name = 'Custom Rocket', items = []) {
    this.name = name;
    // Each item: { uid, partId, gx, gy, attachedToUid?, dockGroupId?, initialFuel? }
    this.items = items.map((it) => ({
      uid: it.uid || nextPartUid(),
      partId: it.partId,
      gx: typeof it.gx === 'number' ? it.gx : null,
      gy: typeof it.gy === 'number' ? it.gy : null,
      attachedToUid: it.attachedToUid || null,
      dockGroupId: it.dockGroupId || null,
      initialFuel: typeof it.initialFuel === 'number' ? it.initialFuel : null,
    }));
    this._normalizeLegacyItems();
  }

  _normalizeLegacyItems() {
    // If any items lack explicit grid coords (legacy list), layout vertically at gx=0
    const needsLayout = this.items.some((it) => it.gx === null || it.gy === null);
    if (!needsLayout) return;

    const stackItems = this.items.filter((it) => !getPartDef(it.partId)?.radial);
    const radialItems = this.items.filter((it) => getPartDef(it.partId)?.radial);

    let cursorY = 0;
    const byUid = new Map();
    for (let i = stackItems.length - 1; i >= 0; i--) {
      const it = stackItems[i];
      const def = getPartDef(it.partId);
      if (!def) continue;
      it.gx = 0;
      it.gy = cursorY;
      byUid.set(it.uid, it);
      cursorY += def.height;
    }

    const tanks = stackItems.filter((it) => getPartDef(it.partId)?.category === 'fuel');
    const defaultHost = tanks[tanks.length - 1] || stackItems[stackItems.length - 1];

    for (const it of radialItems) {
      const host = byUid.get(it.attachedToUid) || defaultHost;
      it.gx = host ? host.gx : 0;
      it.gy = host ? host.gy : 0;
      it.attachedToUid = host ? host.uid : null;
    }
  }

  clone() {
    const uidMap = new Map();
    for (const it of this.items) {
      uidMap.set(it.uid, nextPartUid());
    }
    return new Blueprint(
      this.name,
      this.items.map((it) => ({
        ...it,
        uid: uidMap.get(it.uid),
        attachedToUid: it.attachedToUid ? (uidMap.get(it.attachedToUid) || null) : null,
      }))
    );
  }

  addPartAt(partId, gx, gy, attachedToUid = null) {
    const def = getPartDef(partId);
    if (!def) return null;
    const item = {
      uid: nextPartUid(),
      partId,
      gx: Math.round(gx * 10) / 10,
      gy: Math.round(gy * 10) / 10,
      attachedToUid,
      dockGroupId: null,
      initialFuel: null,
    };
    this.items.push(item);
    return item;
  }

  addPart(partId) {
    const def = getPartDef(partId);
    if (!def) return null;

    if (def.radial) {
      const host = this._findBestRadialHost();
      if (!host) return null;
      return this.addPartAt(partId, host.gx, host.gy, host.uid);
    }

    // Place on core column gx=0 cleanly
    const core = this.items
      .filter((it) => !getPartDef(it.partId)?.radial && Math.abs(it.gx) < 0.5)
      .sort((a, b) => a.gy - b.gy);

    if (core.length === 0) {
      return this.addPartAt(partId, 0, 0);
    }

    if (partId === 'nose_cone' || partId === 'docking_port') {
      const top = core[core.length - 1];
      const topH = getPartDef(top.partId)?.height || 0;
      return this.addPartAt(partId, 0, top.gy + topH);
    }

    if (def.category === 'engine') {
      // Shift existing core parts up by engine height so engine sits at bottom
      for (const it of this.items) {
        it.gy += def.height;
      }
      return this.addPartAt(partId, 0, 0);
    }

    // Insert at top of core stack (below nose_cone if nose_cone is on top)
    const top = core[core.length - 1];
    if (top.partId === 'nose_cone') {
      const insertY = top.gy;
      top.gy += def.height;
      return this.addPartAt(partId, 0, insertY);
    }
    const topH = getPartDef(top.partId)?.height || 0;
    return this.addPartAt(partId, 0, top.gy + topH);
  }

  removePart(uid) {
    this.items = this.items.filter(
      (it) => it.uid !== uid && it.attachedToUid !== uid
    );
  }

  movePartTo(uid, gx, gy) {
    const it = this.items.find((x) => x.uid === uid);
    if (!it) return false;
    it.gx = Math.round(gx * 10) / 10;
    it.gy = Math.round(gy * 10) / 10;
    return true;
  }

  _findBestRadialHost() {
    const tanks = this.items
      .filter((it) => getPartDef(it.partId)?.category === 'fuel')
      .sort((a, b) => a.gy - b.gy);
    if (tanks.length > 0) return tanks[0];
    const nonRadial = this.items.filter((it) => !getPartDef(it.partId)?.radial);
    return nonRadial[0] || null;
  }

  /**
   * Computes geometric bounding, attachment connectivity graph, CoM, CoT, stages, and flight stats.
   * Disconnected parts are flagged `connected = false` and excluded from thrust/fuel/mass!
   */
  analyze() {
    if (this.items.length === 0) {
      return this._emptyAnalysis();
    }

    // Shift raw coords so connected or all lowest part rests at y=0
    let minY = Infinity;
    for (const it of this.items) {
      if (it.gy < minY) minY = it.gy;
    }
    if (!Number.isFinite(minY)) minY = 0;

    const rawPlacements = [];
    for (const it of this.items) {
      const def = getPartDef(it.partId);
      if (!def) continue;
      const yBottom = Math.round((it.gy - minY) * 100) / 100;
      rawPlacements.push({
        uid: it.uid,
        partId: it.partId,
        def,
        gx: it.gx,
        yBottom,
        yCenter: yBottom + def.height * 0.5,
        yTop: yBottom + def.height,
        radial: Boolean(def.radial),
        attachedToUid: it.attachedToUid,
        dockGroupId: it.dockGroupId || null,
        initialFuel: it.initialFuel,
        connected: false,
      });
    }

    // Build adjacency graph between parts
    const adj = new Map();
    for (const p of rawPlacements) adj.set(p.uid, new Set());

    const connect = (a, b) => {
      adj.get(a.uid).add(b.uid);
      adj.get(b.uid).add(a.uid);
    };

    for (let i = 0; i < rawPlacements.length; i++) {
      const a = rawPlacements[i];
      for (let j = i + 1; j < rawPlacements.length; j++) {
        const b = rawPlacements[j];

        // Radial attachment (fins / landing gear) to non-radial body
        if (a.radial !== b.radial) {
          const rad = a.radial ? a : b;
          const body = a.radial ? b : a;
          const dx = Math.abs(rad.gx - body.gx);
          const yOverlap =
            Math.min(rad.yTop + 0.2, body.yTop + 0.2) -
            Math.max(rad.yBottom - 0.2, body.yBottom - 0.2);
          if (rad.attachedToUid === body.uid || (dx <= 1.15 && yOverlap > 0.1)) {
            connect(a, b);
          }
          continue;
        }
        if (a.radial && b.radial) continue;

        const dx = Math.abs(a.gx - b.gx);
        // 1. Vertical stack attachment (same column, touching top-to-bottom)
        if (dx <= 0.45) {
          if (
            Math.abs(a.yTop - b.yBottom) <= 0.25 ||
            Math.abs(b.yTop - a.yBottom) <= 0.25
          ) {
            connect(a, b);
          }
        }
        // 2. Side/parallel booster attachment (adjacent columns touching along Y overlap)
        else if (dx >= 1.5 && dx <= 2.65) {
          const yOverlap =
            Math.min(a.yTop, b.yTop) - Math.max(a.yBottom, b.yBottom);
          if (yOverlap >= 0.25) {
            connect(a, b);
          }
        }
      }
    }

    // Root node for connectivity BFS: prefer Probe Core, else top-most central part
    const nonRadial = rawPlacements.filter((p) => !p.radial);
    const rootNode =
      nonRadial.find((p) => p.def.isProbe && Math.abs(p.gx) < 0.6) ||
      nonRadial.find((p) => p.def.isProbe) ||
      [...nonRadial].sort((a, b) => Math.abs(a.gx) - Math.abs(b.gx) || b.yTop - a.yTop)[0] ||
      rawPlacements[0];

    if (rootNode) {
      const queue = [rootNode];
      rootNode.connected = true;
      while (queue.length > 0) {
        const cur = queue.shift();
        for (const nbUid of adj.get(cur.uid)) {
          const nb = rawPlacements.find((p) => p.uid === nbUid);
          if (nb && !nb.connected) {
            nb.connected = true;
            queue.push(nb);
          }
        }
      }
    }

    // Order placements top-to-bottom for UI consistency
    rawPlacements.sort((a, b) => b.yTop - a.yTop || a.gx - b.gx);

    const connectedParts = rawPlacements.filter((p) => p.connected);
    const disconnectedCount = rawPlacements.length - connectedParts.length;

    let maxTop = 0;
    let minBot = Infinity;
    for (const p of connectedParts) {
      if (p.yTop > maxTop) maxTop = p.yTop;
      if (!p.radial && p.yBottom < minBot) minBot = p.yBottom;
    }
    const totalHeight = Math.max(0, maxTop - (Number.isFinite(minBot) ? minBot : 0));

    let dryMass = 0;
    let fuelCapacity = 0;
    let thrustSL = 0;
    let thrustVac = 0;
    let weightedIspVac = 0;
    let weightedIspSL = 0;
    let hasProbe = false;
    let hasEngine = false;
    let hasNoseCone = false;
    let hasLandingGear = false;
    let hasDecoupler = false;
    let hasDockingPort = false;
    let hasParallelBoosters = false;
    let probeCount = 0;
    let torqueAuthority = 0;
    let gimbalTorque = 0;
    let stabilityBonus = 0;
    let dragMultiplier = 1.0;

    let dryMomentY = 0;
    let wetMomentY = 0;

    // Determine lowest core decoupler Y so upper-stage engines wait until stage separation
    const coreDecouplers = connectedParts
      .filter((p) => p.def.isDecoupler && Math.abs(p.gx) < 0.6)
      .sort((a, b) => a.yBottom - b.yBottom);
    const lowestDecouplerY = coreDecouplers.length > 0 ? coreDecouplers[0].yBottom : -Infinity;

    for (const p of connectedParts) {
      const d = p.def;
      dryMass += d.dryMass;
      dryMomentY += d.dryMass * p.yCenter;
      const fuelAmt = p.initialFuel !== null ? p.initialFuel : d.fuelCapacity;
      const fuelMass = fuelAmt * FUEL_MASS_PER_UNIT;
      fuelCapacity += d.fuelCapacity;
      wetMomentY += (d.dryMass + fuelMass) * p.yCenter;

      if (Math.abs(p.gx) >= 1.4 && !p.radial) {
        hasParallelBoosters = true;
      }
      if (d.isProbe) {
        hasProbe = true;
        probeCount++;
        torqueAuthority += d.torque || 0;
      }
      if (d.category === 'engine') {
        hasEngine = true;
        const isShroudedUpper =
          coreDecouplers.length > 0 && Math.abs(p.gx) < 0.6 && p.yBottom > lowestDecouplerY;
        p.engineActive = !isShroudedUpper;
        if (p.engineActive) {
          thrustSL += d.thrustSL;
          thrustVac += d.thrustVac;
          weightedIspVac += d.thrustVac * d.ispVac;
          weightedIspSL += d.thrustSL * d.ispSL;
          gimbalTorque += d.gimbalTorque || 0;
        }
      }
      if (d.isDecoupler) hasDecoupler = true;
      if (d.isDockingPort) hasDockingPort = true;
      if (d.id === 'nose_cone') {
        hasNoseCone = true;
        dragMultiplier = Math.min(dragMultiplier, d.dragFactor);
      } else if (d.radial) {
        if (d.stabilityBonus) stabilityBonus += d.stabilityBonus;
        if (d.isLandingGear) hasLandingGear = true;
        dragMultiplier *= d.dragFactor;
      }
    }

    const fuelMassTotal = fuelCapacity * FUEL_MASS_PER_UNIT;
    const wetMass = dryMass + fuelMassTotal;
    const comDryY = dryMass > 0 ? dryMomentY / dryMass : 0;
    const comWetY = wetMass > 0 ? wetMomentY / wetMass : 0;
    const avgIspVac = thrustVac > 0 ? weightedIspVac / thrustVac : 0;
    const avgIspSL = thrustSL > 0 ? weightedIspSL / thrustSL : 0;
    const twrSL = wetMass > 0 ? thrustSL / (wetMass * EARTH.surfaceGravity) : 0;
    const deltaV =
      avgIspVac > 0 && dryMass > 0 && wetMass > dryMass
        ? avgIspVac * G0 * Math.log(wetMass / dryMass)
        : 0;

    const warnings = [];
    if (disconnectedCount > 0) {
      warnings.push(
        `${disconnectedCount} part(s) NOT connected to Probe/Core! Connect them on the grid to include them.`
      );
    }
    if (!hasProbe) {
      warnings.push('NO PROBE CORE: Rocket will be UNCONTROLLABLE.');
    }
    if (!hasEngine) {
      warnings.push('No Engine connected: Zero thrust.');
    }
    if (fuelCapacity <= 0) {
      warnings.push('No Fuel Tank connected.');
    }
    if (hasEngine && twrSL < 1.0) {
      warnings.push(`Low Liftoff TWR (${twrSL.toFixed(2)} < 1.00).`);
    }

    return {
      name: this.name,
      placements: rawPlacements,
      connectedParts,
      disconnectedCount,
      adj,
      totalHeight,
      dryMass,
      fuelCapacity,
      fuelMassTotal,
      wetMass,
      comDryY,
      comWetY,
      thrustSL,
      thrustVac,
      avgIspSL,
      avgIspVac,
      twrSL,
      deltaV,
      hasProbe,
      probeCount,
      hasEngine,
      hasNoseCone,
      hasLandingGear,
      hasDecoupler,
      hasDockingPort,
      hasParallelBoosters,
      lowestDecouplerY,
      safeLandingSpeed: hasLandingGear ? 28.0 : 14.0,
      torqueAuthority,
      gimbalTorque,
      stabilityBonus,
      dragMultiplier,
      warnings,
      launchReady: connectedParts.length > 0 && disconnectedCount === 0,
    };
  }

  _emptyAnalysis() {
    return {
      name: this.name,
      placements: [],
      connectedParts: [],
      disconnectedCount: 0,
      adj: new Map(),
      totalHeight: 0,
      dryMass: 0,
      fuelCapacity: 0,
      fuelMassTotal: 0,
      wetMass: 0,
      comDryY: 0,
      comWetY: 0,
      thrustSL: 0,
      thrustVac: 0,
      avgIspSL: 0,
      avgIspVac: 0,
      twrSL: 0,
      deltaV: 0,
      hasProbe: false,
      probeCount: 0,
      hasEngine: false,
      hasNoseCone: false,
      hasLandingGear: false,
      hasDecoupler: false,
      hasDockingPort: false,
      hasParallelBoosters: false,
      safeLandingSpeed: 14.0,
      torqueAuthority: 0,
      gimbalTorque: 0,
      stabilityBonus: 0,
      dragMultiplier: 1.0,
      warnings: ['Add parts onto the Blueprint Grid to build a rocket.'],
      launchReady: false,
    };
  }

  toJSON() {
    return {
      name: this.name,
      items: this.items.map((it) => ({ ...it })),
    };
  }

  static fromJSON(data) {
    return new Blueprint(data.name, data.items || []);
  }
}

export function createPresetBlueprints() {
  // 1. Two-Stage Lunar/Mars Orbiter with Decoupler, Docking Port & Landing Gear
  const twoStage = new Blueprint('Orbiter Mk2 (2-Stage)', [
    { partId: 'nose_cone', gx: 0, gy: 10.7 },
    { partId: 'docking_port', gx: 0, gy: 10.2 },
    { partId: 'probe_core', gx: 0, gy: 9.4 },
    { partId: 'fuel_tank_small', gx: 0, gy: 7.4 },
    { partId: 'engine_vac', gx: 0, gy: 6.0 },
    { partId: 'decoupler', gx: 0, gy: 5.6 },
    { partId: 'fuel_tank_large', gx: 0, gy: 1.6 },
    { partId: 'engine_main', gx: 0, gy: -0.2 },
  ]);
  twoStage.addPartAt('landing_gear', 0, 7.4);
  twoStage.addPartAt('fin_stabilizer', 0, 1.6);

  // 2. Heavy Parallel-Booster Rocket (Core + Left/Right Strap-on Boosters)
  const heavyParallel = new Blueprint('Atlas Parallel Heavy', [
    { partId: 'nose_cone', gx: 0, gy: 10.7 },
    { partId: 'docking_port', gx: 0, gy: 10.2 },
    { partId: 'probe_core', gx: 0, gy: 9.4 },
    { partId: 'fuel_tank_small', gx: 0, gy: 7.4 },
    { partId: 'engine_vac', gx: 0, gy: 6.0 },
    { partId: 'decoupler', gx: 0, gy: 5.6 },
    { partId: 'fuel_tank_large', gx: 0, gy: 1.6 },
    { partId: 'engine_main', gx: 0, gy: -0.2 },
    // Left Parallel Booster
    { partId: 'nose_cone', gx: -2.0, gy: 5.8 },
    { partId: 'fuel_tank_large', gx: -2.0, gy: 1.8 },
    { partId: 'engine_main', gx: -2.0, gy: 0.0 },
    // Right Parallel Booster
    { partId: 'nose_cone', gx: 2.0, gy: 5.8 },
    { partId: 'fuel_tank_large', gx: 2.0, gy: 1.8 },
    { partId: 'engine_main', gx: 2.0, gy: 0.0 },
  ]);
  heavyParallel.addPartAt('landing_gear', 0, 7.4);

  // 3. Compact Docking Orbital Module
  const dockPod = new Blueprint('Docking Ferry', [
    { partId: 'docking_port', gx: 0, gy: 4.2 },
    { partId: 'probe_core', gx: 0, gy: 3.4 },
    { partId: 'fuel_tank_small', gx: 0, gy: 1.4 },
    { partId: 'engine_vac', gx: 0, gy: 0.0 },
  ]);
  dockPod.addPartAt('landing_gear', 0, 1.4);

  // 4. Unguided Test Rocket (No Probe)
  const unguided = new Blueprint('Unguided Test (No Probe)', [
    { partId: 'nose_cone', gx: 0, gy: 3.8 },
    { partId: 'fuel_tank_small', gx: 0, gy: 1.8 },
    { partId: 'engine_main', gx: 0, gy: 0.0 },
  ]);

  return [twoStage, heavyParallel, dockPod, unguided];
}
