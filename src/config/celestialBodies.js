/**
 * CelestialBody class hierarchy defining physical gravity, orbits,
 * and class-based atmospheric reentry burn parameters.
 */
export class CelestialBody {
  constructor({
    id,
    name,
    kind, // 'star' | 'planet' | 'moon'
    parentId = null,
    radius,
    surfaceGravity,
    mu,
    orbitRadius = 0,
    initialAngle = 0,
    parentMu = 0,
    atmosphere = null,
    color = '#ffffff',
    mapColor = '#ffffff',
    safeLandingDefault = 16,
  }) {
    this.id = id;
    this.name = name;
    this.kind = kind;
    this.parentId = parentId;
    this.radius = radius;
    this.surfaceGravity = surfaceGravity;
    this.mu = mu ?? surfaceGravity * radius * radius;
    this.orbitRadius = orbitRadius;
    this.initialAngle = initialAngle;
    this.parentMu = parentMu;
    this.atmosphere = atmosphere; // null or { height, scaleHeight, seaLevelDensity, hasReentryBurn, burnColor, ... }
    this.color = color;
    this.mapColor = mapColor;
    this.safeLandingDefault = safeLandingDefault;

    if (orbitRadius > 0 && parentMu > 0) {
      this.angularVelocity = Math.sqrt(parentMu / (orbitRadius ** 3));
      this.orbitalSpeed = Math.sqrt(parentMu / orbitRadius);
      this.orbitalPeriod = (2 * Math.PI) / this.angularVelocity;
      this.soiRadius = orbitRadius * Math.pow(this.mu / parentMu, 0.4);
    } else {
      this.angularVelocity = 0;
      this.orbitalSpeed = 0;
      this.orbitalPeriod = Infinity;
      this.soiRadius = Infinity;
    }
  }

  get hasAtmosphere() {
    return Boolean(this.atmosphere && this.atmosphere.height > 0);
  }

  get atmosphereHeight() {
    return this.atmosphere ? this.atmosphere.height : 0;
  }

  get hasReentryBurn() {
    return Boolean(this.atmosphere && this.atmosphere.hasReentryBurn);
  }

  /**
   * Computes atmospheric density (kg/m^3) and surface pressure ratio [0..1] at altitude (m).
   */
  getAtmosphereAtAltitude(altitude) {
    if (!this.atmosphere || altitude >= this.atmosphere.height) {
      return { density: 0, pressureRatio: 0 };
    }
    const h = Math.max(0, altitude);
    const rawExp = Math.exp(-h / this.atmosphere.scaleHeight);
    const fadeStart = this.atmosphere.height * 0.85;
    let taper = 1.0;
    if (h > fadeStart) {
      const u = (h - fadeStart) / (this.atmosphere.height - fadeStart);
      taper = Math.max(0, 1 - u * u * (3 - 2 * u));
    }
    const ratio = rawExp * taper;
    return {
      density: this.atmosphere.seaLevelDensity * ratio,
      pressureRatio: ratio,
    };
  }
}

// Realistic planetary size ratios anchored to Earth = 60,000 m
// Sun = 109x Earth (6,540,000 m), Venus = 0.95x Earth, Moon = 0.273x Earth, Mars = 0.532x Earth
const SUN_MU = 2.675e13;

export const SUN = new CelestialBody({
  id: 'Sun',
  name: 'Sun',
  kind: 'star',
  radius: 6540000, // 109x Earth
  surfaceGravity: SUN_MU / (6540000 * 6540000),
  mu: SUN_MU,
  orbitRadius: 0,
  color: '#ffb547',
  mapColor: '#fbbf24',
  atmosphere: {
    height: 450000,
    scaleHeight: 90000,
    seaLevelDensity: 0.4,
    hasReentryBurn: true,
    burnColor: 0xfff0a8,
    skyHorizon: [1.0, 0.85, 0.4],
    skyMid: [1.0, 0.55, 0.15],
    skyZenith: [0.4, 0.12, 0.05],
  },
});

export const VENUS = new CelestialBody({
  id: 'Venus',
  name: 'Venus',
  kind: 'planet',
  parentId: 'Sun',
  radius: 57000, // 0.95x Earth
  surfaceGravity: 8.87,
  orbitRadius: 20000000, // 20,000 km
  initialAngle: 2.15,
  parentMu: SUN_MU,
  color: '#eab668',
  mapColor: '#f5b85c',
  atmosphere: {
    height: 15500,
    scaleHeight: 2400,
    seaLevelDensity: 3.8,
    hasReentryBurn: true,
    burnColor: 0xffd066,
    skyHorizon: [0.98, 0.72, 0.28],
    skyMid: [0.85, 0.48, 0.16],
    skyZenith: [0.42, 0.20, 0.08],
  },
});

export const EARTH = new CelestialBody({
  id: 'Earth',
  name: 'Earth',
  kind: 'planet',
  parentId: 'Sun',
  radius: 60000, // 1.00x reference
  surfaceGravity: 9.81,
  orbitRadius: 28000000, // 28,000 km
  initialAngle: 0.0,
  parentMu: SUN_MU,
  color: '#4a7c59',
  mapColor: '#52825e',
  atmosphere: {
    height: 11000,
    scaleHeight: 1900,
    seaLevelDensity: 1.225,
    hasReentryBurn: true,
    burnColor: 0xff7b29,
    skyHorizon: [1.0, 0.56, 0.22],
    skyMid: [0.82, 0.29, 0.18],
    skyZenith: [0.24, 0.10, 0.24],
  },
});

export const MOON = new CelestialBody({
  id: 'Moon',
  name: 'Moon',
  kind: 'moon',
  parentId: 'Earth',
  radius: 16400, // 0.273x Earth
  surfaceGravity: 1.62,
  orbitRadius: 360000, // 360 km around Earth
  initialAngle: 0.55,
  parentMu: EARTH.mu,
  color: '#bfa892',
  mapColor: '#c4af9a',
  atmosphere: null, // Airless: no reentry burn
});

export const MARS = new CelestialBody({
  id: 'Mars',
  name: 'Mars',
  kind: 'planet',
  parentId: 'Sun',
  radius: 31900, // 0.532x Earth
  surfaceGravity: 3.72,
  orbitRadius: 42000000, // 42,000 km
  initialAngle: 0.34,
  parentMu: SUN_MU,
  color: '#d96b43',
  mapColor: '#e06d44',
  atmosphere: {
    height: 7500,
    scaleHeight: 1400,
    seaLevelDensity: 0.18,
    hasReentryBurn: true,
    burnColor: 0xff6230,
    skyHorizon: [0.92, 0.48, 0.28],
    skyMid: [0.68, 0.26, 0.18],
    skyZenith: [0.26, 0.11, 0.12],
  },
});

export const CELESTIAL_BODIES = [SUN, VENUS, EARTH, MOON, MARS];
export const BODY_BY_ID = Object.fromEntries(
  CELESTIAL_BODIES.map((b) => [b.id, b])
);
