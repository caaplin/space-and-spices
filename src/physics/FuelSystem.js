import { FUEL_MASS_PER_UNIT } from '../config/constants.js';

/**
 * Smart Fuel & Mass Properties System:
 * - Tracks per-tank fuel levels in rocket stack
 * - Supports realistic drain modes ('bottom_up', 'top_down', 'balanced')
 * - Dynamically recomputes wet mass, Center of Mass (CoM Y), and Moment of Inertia
 */
export class FuelSystem {
  constructor(analysis, drainMode = 'bottom_up') {
    this.drainMode = drainMode;
    this.dryMass = analysis.dryMass;
    this.totalHeight = analysis.totalHeight;
    this.parts = analysis.placements.map((p) => ({
      uid: p.uid,
      partId: p.partId,
      shortName: p.def.shortName,
      yCenter: p.yCenter,
      height: p.def.height,
      dryMass: p.def.dryMass,
      maxFuel: p.def.fuelCapacity,
      fuel: p.def.fuelCapacity,
    }));

    // Order tanks from bottom (lowest yCenter) to top (highest yCenter)
    this.tanks = this.parts
      .filter((p) => p.maxFuel > 0)
      .sort((a, b) => a.yCenter - b.yCenter);

    this.totalFuelMax = this.tanks.reduce((s, t) => s + t.maxFuel, 0);
    this.fuelRemaining = this.totalFuelMax;
    this.wetMass = this.dryMass + this.fuelRemaining * FUEL_MASS_PER_UNIT;
    this.comY = analysis.comWetY;
    this.momentOfInertia = 1000;
    this.recomputeMassProperties();
  }

  setDrainMode(mode) {
    if (mode === 'bottom_up' || mode === 'top_down' || mode === 'balanced') {
      this.drainMode = mode;
    }
  }

  /**
   * Consumes `requestedUnits` of fuel according to drainMode.
   * Returns fraction [0..1] of requested fuel actually supplied (for thrust scaling on flameout).
   */
  consumeFuel(requestedUnits) {
    if (requestedUnits <= 0) return 1.0;
    if (this.fuelRemaining <= 1e-9) {
      this.fuelRemaining = 0;
      return 0.0;
    }

    let remainingToBurn = Math.min(requestedUnits, this.fuelRemaining);
    const suppliedRatio = remainingToBurn / requestedUnits;

    if (this.drainMode === 'balanced') {
      // Proportional draw across non-empty tanks
      const totalAvail = this.fuelRemaining;
      for (const t of this.tanks) {
        if (t.fuel <= 0) continue;
        const share = remainingToBurn * (t.fuel / totalAvail);
        t.fuel = Math.max(0, t.fuel - share);
      }
    } else {
      const ordered =
        this.drainMode === 'top_down' ? [...this.tanks].reverse() : this.tanks;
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

    // Parallel-axis theorem for pitch/yaw rotational inertia around CoM
    let moi = 0;
    for (const p of this.parts) {
      const m = p.dryMass + p.fuel * FUEL_MASS_PER_UNIT;
      const dy = p.yCenter - this.comY;
      const iLocal = (1 / 12) * m * (3 * 1.0 * 1.0 + p.height * p.height);
      moi += iLocal + m * dy * dy;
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
    }));
  }
}
