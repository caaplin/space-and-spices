import { FUEL_MASS_PER_UNIT } from '../config/constants.js';

/**
 * Smart Fuel & Mass Properties System:
 * - Supports multi-stage & parallel-booster fuel preservation (`initialFuel`)
 * - Drains parallel boosters & lower stage tanks before upper stage tanks (below decoupler)
 * - Dynamically recomputes wet mass, Center of Mass (CoM Y), and Moment of Inertia
 */
export class FuelSystem {
  constructor(analysis, drainMode = 'bottom_up') {
    this.drainMode = drainMode;
    this.dryMass = analysis.dryMass;
    this.totalHeight = analysis.totalHeight;
    this.lowestDecouplerY = analysis.lowestDecouplerY ?? -Infinity;

    const partsSrc = analysis.connectedParts || analysis.placements;
    this.parts = partsSrc.map((p) => {
      const startFuel =
        p.initialFuel !== null && p.initialFuel !== undefined
          ? Math.min(p.def.fuelCapacity, Math.max(0, p.initialFuel))
          : p.def.fuelCapacity;
      const isBooster = Math.abs(p.gx || 0) >= 1.4;
      const isLower =
        Number.isFinite(this.lowestDecouplerY) && p.yBottom < this.lowestDecouplerY;
      return {
        uid: p.uid,
        partId: p.partId,
        shortName: p.def.shortName,
        gx: p.gx || 0,
        yCenter: p.yCenter,
        yBottom: p.yBottom,
        height: p.def.height,
        dryMass: p.def.dryMass,
        maxFuel: p.def.fuelCapacity,
        fuel: startFuel,
        stagePriority: isBooster ? 0 : isLower ? 1 : 2,
      };
    });

    // Order tanks: Boosters (0) -> Lower Stage (1) -> Upper Stage (2), then bottom-to-top
    this.tanks = this.parts
      .filter((p) => p.maxFuel > 0)
      .sort((a, b) => a.stagePriority - b.stagePriority || a.yCenter - b.yCenter);

    this.totalFuelMax = this.tanks.reduce((s, t) => s + t.maxFuel, 0);
    this.fuelRemaining = 0;
    this.wetMass = this.dryMass;
    this.comY = analysis.comWetY;
    this.momentOfInertia = 1000;
    this.recomputeMassProperties();
  }

  setDrainMode(mode) {
    if (mode === 'bottom_up' || mode === 'top_down' || mode === 'balanced') {
      this.drainMode = mode;
    }
  }

  consumeFuel(requestedUnits) {
    if (requestedUnits <= 0) return 1.0;
    if (this.fuelRemaining <= 1e-9) {
      this.fuelRemaining = 0;
      return 0.0;
    }

    let remainingToBurn = Math.min(requestedUnits, this.fuelRemaining);
    const suppliedRatio = remainingToBurn / requestedUnits;

    if (this.drainMode === 'balanced') {
      const totalAvail = this.fuelRemaining;
      for (const t of this.tanks) {
        if (t.fuel <= 0) continue;
        const share = remainingToBurn * (t.fuel / totalAvail);
        t.fuel = Math.max(0, t.fuel - share);
      }
    } else {
      const ordered =
        this.drainMode === 'top_down'
          ? [...this.tanks].sort((a, b) => a.stagePriority - b.stagePriority || b.yCenter - a.yCenter)
          : this.tanks;
      for (const t of ordered) {
        if (remainingToBurn <= 1e-12) break;
        if (t.fuel <= 0) continue;
        const take = Math.min(t.fuel, remainingToBurn);
        t.fuel -= take;
        remainingToBurn -= take;
      }
    }

    this.recomputeMassProperties();
    return suppliedRatio;
  }

  /**
   * Writes current tank fuel levels back onto blueprint items (used before stage detach or docking).
   */
  syncToBlueprint(blueprint) {
    const byUid = new Map(this.parts.map((p) => [p.uid, p]));
    for (const it of blueprint.items) {
      const p = byUid.get(it.uid);
      if (p && p.maxFuel > 0) {
        it.initialFuel = p.fuel;
      }
    }
  }

  recomputeMassProperties() {
    let totalMass = 0;
    let momentY = 0;
    let totalFuel = 0;

    for (const p of this.parts) {
      const m = p.dryMass + p.fuel * FUEL_MASS_PER_UNIT;
      totalMass += m;
      momentY += m * p.yCenter;
      totalFuel += p.fuel;
    }

    this.fuelRemaining = totalFuel;
    this.wetMass = totalMass;
    this.comY = totalMass > 0 ? momentY / totalMass : this.totalHeight * 0.5;

    let moi = 0;
    for (const p of this.parts) {
      const m = p.dryMass + p.fuel * FUEL_MASS_PER_UNIT;
      const dy = p.yCenter - this.comY;
      const dx = p.gx;
      const iLocal = (1 / 12) * m * (3 * 1.0 * 1.0 + p.height * p.height);
      moi += iLocal + m * (dy * dy + dx * dx);
    }
    this.momentOfInertia = Math.max(moi, 250);
  }

  getTankStates() {
    return this.tanks.map((t) => ({
      uid: t.uid,
      name: t.shortName,
      fuel: t.fuel,
      maxFuel: t.maxFuel,
      pct: t.maxFuel > 0 ? (t.fuel / t.maxFuel) * 100 : 0,
      yCenter: t.yCenter,
      stagePriority: t.stagePriority,
    }));
  }
}
