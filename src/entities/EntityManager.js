import { EARTH } from '../config/constants.js';
import { RocketEntity } from './RocketEntity.js';

/**
 * Manages multiple persistent RocketEntity instances in the simulation world.
 * Handles spawning at Earth Launchpad (with automatic pad-offset if occupied),
 * switching active rocket focus, and cleanup/recovery.
 */
export class EntityManager {
  constructor() {
    this.entities = new Map();
    this.orderedIds = [];
    this.activeId = null;
    this._nextId = 1;
    this._onChangeListeners = new Set();
  }

  onChange(fn) {
    this._onChangeListeners.add(fn);
    return () => this._onChangeListeners.delete(fn);
  }

  _notify() {
    for (const fn of this._onChangeListeners) {
      fn(this);
    }
  }

  /**
   * Computes a clear launchpad spawn position near (0, EARTH.radius + padHeight, 0).
   * Offsets slightly along X if another rocket is currently sitting on the pad.
   */
  getPadSpawnPosition() {
    const baseY = EARTH.radius + EARTH.launchpadHeight;
    let offsetX = 0;
    const occupiedOffsets = [];

    for (const ent of this.entities.values()) {
      const dx = ent.pos.x;
      const dy = ent.pos.y - baseY;
      const dz = ent.pos.z;
      if (Math.abs(dy) < 20 && Math.abs(dz) < 20 && Math.abs(dx) < 80) {
        occupiedOffsets.push(dx);
      }
    }

    // Find nearest unoccupied 6m slot (0, +6, -6, +12, -12, ...)
    const candidates = [0, 6, -6, 12, -12, 18, -18, 24, -24];
    for (const c of candidates) {
      if (!occupiedOffsets.some((ox) => Math.abs(ox - c) < 4.0)) {
        offsetX = c;
        break;
      }
    }

    // Project onto Earth surface + pad height so it sits squarely on sphere surface
    const r = EARTH.radius + EARTH.launchpadHeight;
    const y = Math.sqrt(Math.max(1, r * r - offsetX * offsetX));
    return { x: offsetX, y, z: 0 };
  }

  spawnRocket(blueprint, simTime = 0, customName = null) {
    const id = `rocket_${this._nextId++}`;
    const suffix = this._nextId > 2 ? ` #${this._nextId - 1}` : '';
    const name = customName || `${blueprint.name}${suffix}`;
    const spawnPosition = this.getPadSpawnPosition();

    const entity = new RocketEntity({
      id,
      name,
      blueprint,
      spawnPosition,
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
