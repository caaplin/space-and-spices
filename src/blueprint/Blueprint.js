import { EARTH, FUEL_MASS_PER_UNIT, G0 } from '../config/constants.js';
import { getPartDef } from '../parts/partCatalog.js';

let _uidCounter = 1;
function nextUid() {
  return `bp_${_uidCounter++}`;
}

export class Blueprint {
  constructor(name = 'Custom Rocket', items = []) {
    this.name = name;
    // items: array of { uid, partId, attachedToUid? }
    // Ordered top-to-bottom in UI; physics computes Y from bottom (0) to top (totalHeight)
    this.items = items.map((it) => ({
      uid: it.uid || nextUid(),
      partId: it.partId,
      attachedToUid: it.attachedToUid || null,
    }));
  }

  clone() {
    return new Blueprint(
      this.name,
      this.items.map((it) => ({ ...it }))
    );
  }

  addPart(partId, index = null) {
    const def = getPartDef(partId);
    if (!def) return null;

    if (def.radial) {
      // Attach radially to the bottom-most fuel tank, or bottom-most non-radial part
      const host = this._findBestRadialHost();
      if (!host) return null;
      const item = { uid: nextUid(), partId, attachedToUid: host.uid };
      this.items.push(item);
      return item;
    }

    const item = { uid: nextUid(), partId, attachedToUid: null };
    if (index === null || index < 0 || index > this.items.length) {
      // Smart default placement: nose_cone on top, engines on bottom, others before engines
      if (partId === 'nose_cone') {
        this.items.unshift(item);
      } else if (def.category === 'engine') {
        this.items.push(item);
      } else {
        // Insert before first engine if any
        const firstEngineIdx = this.items.findIndex((x) => {
          const d = getPartDef(x.partId);
          return d && d.category === 'engine';
        });
        if (firstEngineIdx >= 0) {
          this.items.splice(firstEngineIdx, 0, item);
        } else {
          this.items.push(item);
        }
      }
    } else {
      this.items.splice(index, 0, item);
    }
    return item;
  }

  removePart(uid) {
    // Also remove radial attachments bound to this uid
    this.items = this.items.filter((it) => it.uid !== uid && it.attachedToUid !== uid);
  }

  moveStackPart(uid, direction) {
    // direction: -1 (up toward top / lower index) or +1 (down toward bottom / higher index)
    const stackOnly = this.items.filter((it) => !getPartDef(it.partId)?.radial);
    const radials = this.items.filter((it) => getPartDef(it.partId)?.radial);
    const idx = stackOnly.findIndex((it) => it.uid === uid);
    if (idx < 0) return false;
    const target = idx + direction;
    if (target < 0 || target >= stackOnly.length) return false;
    const [moved] = stackOnly.splice(idx, 1);
    stackOnly.splice(target, 0, moved);
    this.items = [...stackOnly, ...radials];
    return true;
  }

  _findBestRadialHost() {
    const tanks = this.items.filter((it) => {
      const d = getPartDef(it.partId);
      return d && d.category === 'fuel';
    });
    if (tanks.length > 0) return tanks[tanks.length - 1];
    const stack = this.items.filter((it) => !getPartDef(it.partId)?.radial);
    return stack.length > 0 ? stack[stack.length - 1] : null;
  }

  /**
   * Computes geometric layout (Y from bottom=0 to top=totalHeight) and engineering summary.
   */
  analyze() {
    const stackItems = this.items.filter((it) => !getPartDef(it.partId)?.radial);
    const radialItems = this.items.filter((it) => getPartDef(it.partId)?.radial);

    // Compute vertical layout from bottom (last stackItem) to top (index 0)
    const placements = [];
    const placementByUid = new Map();
    let cursorY = 0;

    for (let i = stackItems.length - 1; i >= 0; i--) {
      const it = stackItems[i];
      const def = getPartDef(it.partId);
      if (!def) continue;
      const p = {
        uid: it.uid,
        partId: it.partId,
        def,
        yBottom: cursorY,
        yCenter: cursorY + def.height * 0.5,
        yTop: cursorY + def.height,
        radial: false,
        attachedToUid: null,
      };
      placements.unshift(p); // keep top-to-bottom order
      placementByUid.set(it.uid, p);
      cursorY += def.height;
    }

    for (const it of radialItems) {
      const def = getPartDef(it.partId);
      if (!def) continue;
      const host = placementByUid.get(it.attachedToUid) || placements[placements.length - 1];
      if (!host) continue;
      placements.push({
        uid: it.uid,
        partId: it.partId,
        def,
        yBottom: host.yBottom,
        yCenter: host.yBottom + def.height * 0.5,
        yTop: host.yBottom + def.height,
        radial: true,
        attachedToUid: host.uid,
      });
    }

    const totalHeight = cursorY;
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
    let probeCount = 0;
    let torqueAuthority = 0;
    let gimbalTorque = 0;
    let stabilityBonus = 0;
    let dragMultiplier = 1.0;

    let dryMomentY = 0;
    let wetMomentY = 0;

    for (const p of placements) {
      const d = p.def;
      dryMass += d.dryMass;
      dryMomentY += d.dryMass * p.yCenter;
      const fuelMass = d.fuelCapacity * FUEL_MASS_PER_UNIT;
      fuelCapacity += d.fuelCapacity;
      wetMomentY += (d.dryMass + fuelMass) * p.yCenter;

      if (d.isProbe) {
        hasProbe = true;
        probeCount++;
        torqueAuthority += d.torque || 0;
      }
      if (d.category === 'engine') {
        hasEngine = true;
        thrustSL += d.thrustSL;
        thrustVac += d.thrustVac;
        weightedIspVac += d.thrustVac * d.ispVac;
        weightedIspSL += d.thrustSL * d.ispSL;
        gimbalTorque += d.gimbalTorque || 0;
      }
      if (d.id === 'nose_cone' && placements[0]?.uid === p.uid) {
        hasNoseCone = true;
        dragMultiplier *= d.dragFactor;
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
    if (!hasProbe) {
      warnings.push('NO PROBE CORE: Rocket will be UNCONTROLLABLE (WASD & Engine locked).');
    }
    if (!hasEngine) {
      warnings.push('No Engine attached: Rocket has zero thrust.');
    }
    if (fuelCapacity <= 0) {
      warnings.push('No Fuel Tank: Engines will have 0 fuel.');
    }
    if (hasEngine && twrSL < 1.0) {
      warnings.push(`Low Liftoff TWR (${twrSL.toFixed(2)} < 1.00): Too heavy to lift off from Earth.`);
    }
    if (!hasNoseCone && placements.length > 0) {
      warnings.push('No Nose Cone on top: Higher atmospheric drag.');
    }

    return {
      name: this.name,
      placements,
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
      safeLandingSpeed: hasLandingGear ? 28.0 : 14.0,
      torqueAuthority,
      gimbalTorque,
      stabilityBonus,
      dragMultiplier,
      warnings,
      launchReady: placements.length > 0,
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
  const mk1 = new Blueprint('Orbiter Mk1', [
    { partId: 'nose_cone' },
    { partId: 'probe_core' },
    { partId: 'fuel_tank_small' },
    { partId: 'fuel_tank_large' },
    { partId: 'engine_main' },
  ]);
  mk1.addPart('fin_stabilizer');
  mk1.addPart('landing_gear');

  const selene = new Blueprint('Selene Lunar Scout', [
    { partId: 'nose_cone' },
    { partId: 'probe_core' },
    { partId: 'fuel_tank_small' },
    { partId: 'engine_vac' },
  ]);
  selene.addPart('landing_gear');

  const heavy = new Blueprint('Atlas Heavy Lifter', [
    { partId: 'nose_cone' },
    { partId: 'probe_core' },
    { partId: 'fuel_tank_large' },
    { partId: 'fuel_tank_large' },
    { partId: 'engine_main' },
  ]);
  heavy.addPart('fin_stabilizer');
  heavy.addPart('landing_gear');

  const unguided = new Blueprint('Unguided Test (No Probe)', [
    { partId: 'nose_cone' },
    { partId: 'fuel_tank_small' },
    { partId: 'engine_main' },
  ]);

  return [mk1, selene, heavy, unguided];
}
