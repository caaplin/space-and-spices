// Physical and planetary scale constants (1:100 fun-scale solar sub-system)
export const G0 = 9.81; // m/s^2 standard gravity

export const EARTH = {
  name: 'Earth',
  radius: 60000, // 60 km radius
  surfaceGravity: 9.81,
  // mu = g0 * R^2
  mu: 9.81 * 60000 * 60000, // 3.5316e10 m^3/s^2
  atmosphereHeight: 11000, // 11 km atmosphere boundary
  atmosphereScaleHeight: 1900, // exponential scale height
  seaLevelDensity: 1.225, // kg/m^3
  launchpadHeight: 1.2, // steel deck height above radius
};

export const MOON = {
  name: 'Moon',
  radius: 14000, // 14 km radius
  surfaceGravity: 1.62,
  mu: 1.62 * 14000 * 14000, // 3.1752e8 m^3/s^2
  orbitRadius: 360000, // 360 km semi-major axis in XY orbital plane
  initialAngle: 0.55, // rad (~31 deg ahead of +X)
  get angularVelocity() {
    return Math.sqrt(EARTH.mu / (this.orbitRadius ** 3));
  },
  get orbitalSpeed() {
    return Math.sqrt(EARTH.mu / this.orbitRadius);
  },
  get orbitalPeriod() {
    return (2 * Math.PI) / this.angularVelocity;
  },
};

export const FUEL_MASS_PER_UNIT = 4.0; // kg per fuel unit

export const TIME_WARP_LEVELS = [1, 2, 5, 10, 25, 50, 100, 250];
