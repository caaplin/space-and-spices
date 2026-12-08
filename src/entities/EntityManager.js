import { EARTH, LAUNCHPAD_HEIGHT } from '../config/constants.js';
import { getEarthState } from '../physics/GravityField.js';
import { RocketEntity } from './RocketEntity.js';

export const ACHIEVEMENT_DEFS = {
  moon_landing: {
    id: 'moon_landing',
    body: 'Moon',
    title: 'Lunar Touchdown',
    desc: 'Safely landed a rocket on the Moon.',
  },
  mars_landing: {
    id: 'mars_landing',
    body: 'Mars',
    title: 'Red Frontier',
    desc: 'Survived Mars reentry and landed on Mars.',
  },
  venus_landing: {
    id: 'venus_landing',
    body: 'Venus',
    title: 'Cloud Diver',
    desc: 'Braved dense Venusian reentry and touched down.',
  },
  earth_return: {
    id: 'earth_return',
    body: 'Earth',
    title: 'Safe Return',
    desc: 'Returned from space and landed safely on Earth.',
  },
};

export class EntityManager {
  constructor() {
    this.entities = new Map();
    this.orderedIds = [];
    this.activeId = null;
    this._nextId = 1;
    this._onChangeListeners = new Set();
    this._onAchievementListeners = new Set();
    this.achievements = new Set(this._loadSavedAchievements());
  }

  _loadSavedAchievements() {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const raw = window.localStorage.getItem('aetheria_achievements');
        return raw ? JSON.parse(raw) : [];
      }
    } catch {
      // ignore
    }
    return [];
  }

  _saveAchievements() {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(
          'aetheria_achievements',
          JSON.stringify([...this.achievements])
        );
      }
    } catch {
      // ignore
    }
  }

  onChange(fn) {
    this._onChangeListeners.add(fn);
    return () => this._onChangeListeners.delete(fn);
  }

  onAchievement(fn) {
    this._onAchievementListeners.add(fn);
    return () => this._onAchievementListeners.delete(fn);
  }

  _notify() {
    for (const fn of this._onChangeListeners) {
      fn(this);
    }
  }

  recordLanding(rocket, bodyId) {
    let achId = null;
    if (bodyId === 'Moon') achId = 'moon_landing';
    else if (bodyId === 'Mars') achId = 'mars_landing';
    else if (bodyId === 'Venus') achId = 'venus_landing';
    else if (bodyId === 'Earth' && rocket.maxAltitude > EARTH.atmosphereHeight) {
      achId = 'earth_return';
    }

    if (!achId || this.achievements.has(achId)) return null;
    this.achievements.add(achId);
    this._saveAchievements();
    const def = ACHIEVEMENT_DEFS[achId];
    for (const fn of this._onAchievementListeners) {
      fn(def, rocket);
    }
    return def;
  }

  getPadSpawnState(simTime = 0) {
    const earth = getEarthState(simTime);
    const padSurfaceR = EARTH.radius + LAUNCHPAD_HEIGHT;
    const occupiedOffsets = [];

    for (const ent of this.entities.values()) {
      const dx = ent.pos.x - earth.x;
      const dy = ent.pos.y - (earth.y + padSurfaceR);
      const dz = ent.pos.z - earth.z;
      if (Math.abs(dy) < 25 && Math.abs(dz) < 25 && Math.abs(dx) < 80) {
        occupiedOffsets.push(dx);
      }
    }

    let offsetX = 0;
    const candidates = [0, 7, -7, 14, -14, 21, -21];
    for (const c of candidates) {
      if (!occupiedOffsets.some((ox) => Math.abs(ox - c) < 4.5)) {
        offsetX = c;
        break;
      }
    }

    const relY = Math.sqrt(Math.max(1, padSurfaceR * padSurfaceR - offsetX * offsetX));
    return {
      position: { x: earth.x + offsetX, y: earth.y + relY, z: earth.z },
      velocity: { x: earth.vx, y: earth.vy, z: earth.vz },
    };
  }

  spawnRocket(blueprint, simTime = 0, customName = null) {
    const id = `rocket_${this._nextId++}`;
    const suffix = this._nextId > 2 ? ` #${this._nextId - 1}` : '';
    const name = customName || `${blueprint.name}${suffix}`;
    const spawn = this.getPadSpawnState(simTime);

    const entity = new RocketEntity({
      id,
      name,
      blueprint,
      spawnPosition: spawn.position,
      spawnVelocity: spawn.velocity,
      launchTime: simTime,
    });

    this.entities.set(id, entity);
    this.orderedIds.push(id);
    this.activeId = id;
    this._notify();
    return entity;
  }

  getActive() {
    if (!this.activeId) return null;
    return this.entities.get(this.activeId) || null;
  }

  setActive(id) {
    if (!this.entities.has(id)) return false;
    this.activeId = id;
    this._notify();
    return true;
  }

  cycleActive(dir = 1) {
    if (this.orderedIds.length === 0) return null;
    const idx = this.orderedIds.indexOf(this.activeId);
    const nextIdx =
      idx < 0
        ? 0
        : (idx + dir + this.orderedIds.length) % this.orderedIds.length;
    this.activeId = this.orderedIds[nextIdx];
    this._notify();
    return this.getActive();
  }

  removeEntity(id) {
    if (!this.entities.has(id)) return false;
    this.entities.delete(id);
    this.orderedIds = this.orderedIds.filter((x) => x !== id);
    if (this.activeId === id) {
      this.activeId = this.orderedIds[0] || null;
    }
    this._notify();
    return true;
  }

  getAll() {
    return this.orderedIds.map((id) => this.entities.get(id)).filter(Boolean);
  }

  get count() {
    return this.entities.size;
  }
}
