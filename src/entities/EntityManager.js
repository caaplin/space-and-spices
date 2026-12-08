import { Blueprint } from '../blueprint/Blueprint.js';
import { EARTH, LAUNCHPAD_HEIGHT } from '../config/constants.js';
import { getEarthState } from '../physics/GravityField.js';
import { rotateVecByQuat } from '../physics/QuatMath.js';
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
  orbital_docking: {
    id: 'orbital_docking',
    body: 'Orbit',
    title: 'Orbital Rendezvous',
    desc: 'Docked two spacecraft in orbit via Docking Ports.',
  },
};

export class EntityManager {
  constructor() {
    this.entities = new Map();
    this.orderedIds = [];
    this.activeId = null;
    this._nextId = 1;
    this._dockSeq = 1;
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

  _unlockAchievement(achId, rocket) {
    if (!achId || this.achievements.has(achId)) return null;
    this.achievements.add(achId);
    this._saveAchievements();
    const def = ACHIEVEMENT_DEFS[achId];
    for (const fn of this._onAchievementListeners) {
      fn(def, rocket);
    }
    return def;
  }

  recordLanding(rocket, bodyId) {
    let achId = null;
    if (bodyId === 'Moon') achId = 'moon_landing';
    else if (bodyId === 'Mars') achId = 'mars_landing';
    else if (bodyId === 'Venus') achId = 'venus_landing';
    else if (bodyId === 'Earth' && rocket.maxAltitude > EARTH.atmosphereHeight) {
      achId = 'earth_return';
    }
    return this._unlockAchievement(achId, rocket);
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
    const candidates = [0, 9, -9, 18, -18, 27, -27];
    for (const c of candidates) {
      if (!occupiedOffsets.some((ox) => Math.abs(ox - c) < 6.0)) {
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

  _spawnDetachedDebris({ name, blueprint, pos, vel, quat, simTime, landed }) {
    const id = `rocket_${this._nextId++}`;
    const entity = new RocketEntity({
      id,
      name,
      blueprint,
      spawnPosition: pos,
      spawnVelocity: vel,
      launchTime: simTime,
    });
    entity.quat = { ...quat };
    entity.landed = landed;
    entity.landedBody = null;
    entity.dockCooldown = 6.0;
    entity.updateTelemetry(simTime);

    this.entities.set(id, entity);
    this.orderedIds.push(id);
    return entity;
  }

  /**
   * Detaches lower stage (at decoupler), parallel boosters, or docked module.
   * Returns array of newly spawned detached RocketEntity objects.
   */
  detachStage(entityId, actionType = 'auto', simTime = 0) {
    const ent = this.entities.get(entityId);
    if (!ent) return [];

    ent.fuelSystem.syncToBlueprint(ent.blueprint);
    const available = ent.getAvailableDetachActions();
    if (available.length === 0) return [];

    let chosen = actionType;
    if (chosen === 'auto') {
      if (ent.hasParallelBoosters) chosen = 'detach_boosters';
      else if (ent.hasDecoupler) chosen = 'detach_stage';
      else if (ent.dockedModules.length > 0) chosen = 'undock';
    }

    const spawned = [];

    if (chosen === 'undock' && ent.dockedModules.length > 0) {
      const mod = ent.dockedModules.pop();
      const keptItems = ent.blueprint.items.filter(
        (it) => it.dockGroupId !== mod.dockGroupId
      );
      const detachedItems = ent.blueprint.items
        .filter((it) => it.dockGroupId === mod.dockGroupId)
        .map((it) => ({ ...it, dockGroupId: null }));

      if (keptItems.length === 0 || detachedItems.length === 0) return [];

      const minYDet = Math.min(...detachedItems.map((it) => it.gy));
      for (const it of detachedItems) it.gy -= minYDet;

      const fwd = rotateVecByQuat(0, 1, 0, ent.quat);
      const offsetDist = ent.totalHeight + 2.5;
      ent.dockCooldown = 8.0;
      ent.rebuildFromBlueprint(new Blueprint(ent.name, keptItems));

      const modBp = new Blueprint(mod.name, detachedItems);
      const modEnt = this._spawnDetachedDebris({
        name: mod.name,
        blueprint: modBp,
        pos: {
          x: ent.pos.x + fwd.x * offsetDist,
          y: ent.pos.y + fwd.y * offsetDist,
          z: ent.pos.z + fwd.z * offsetDist,
        },
        vel: {
          x: ent.vel.x + fwd.x * 3.0,
          y: ent.vel.y + fwd.y * 3.0,
          z: ent.vel.z + fwd.z * 3.0,
        },
        quat: ent.quat,
        simTime,
        landed: false,
      });
      spawned.push(modEnt);
      this._notify();
      return spawned;
    }

    if (chosen === 'detach_boosters' && ent.hasParallelBoosters) {
      const coreItems = [];
      const leftItems = [];
      const rightItems = [];

      for (const it of ent.blueprint.items) {
        if (it.gx <= -1.4) leftItems.push({ ...it });
        else if (it.gx >= 1.4) rightItems.push({ ...it });
        else coreItems.push({ ...it });
      }

      if (coreItems.length === 0) return [];
      ent.rebuildFromBlueprint(new Blueprint(ent.name, coreItems));

      const sideVec = rotateVecByQuat(1, 0, 0, ent.quat);
      const upVec = rotateVecByQuat(0, 1, 0, ent.quat);

      for (const [label, groupItems, dir] of [
        ['Booster L', leftItems, -1],
        ['Booster R', rightItems, 1],
      ]) {
        if (groupItems.length === 0) continue;
        const avgGx =
          groupItems.reduce((s, it) => s + it.gx, 0) / groupItems.length;
        const minGy = Math.min(...groupItems.map((it) => it.gy));
        for (const it of groupItems) {
          it.gx -= avgGx;
          it.gy -= minGy;
        }
        const bp = new Blueprint(`${ent.name} ${label}`, groupItems);
        const sep = this._spawnDetachedDebris({
          name: `${ent.name} ${label}`,
          blueprint: bp,
          pos: {
            x: ent.pos.x + sideVec.x * avgGx + upVec.x * minGy,
            y: ent.pos.y + sideVec.y * avgGx + upVec.y * minGy,
            z: ent.pos.z + sideVec.z * avgGx + upVec.z * minGy,
          },
          vel: {
            x: ent.vel.x + sideVec.x * dir * 4.5,
            y: ent.vel.y + sideVec.y * dir * 4.5,
            z: ent.vel.z + sideVec.z * dir * 4.5,
          },
          quat: ent.quat,
          simTime,
          landed: false,
        });
        spawned.push(sep);
      }

      this._notify();
      return spawned;
    }

    if (chosen === 'detach_stage' && ent.hasDecoupler) {
      const decY = ent.analysis.lowestDecouplerY;
      if (!Number.isFinite(decY)) return [];

      // Find placement split: upper stage (yBottom > decY + 0.05) vs lower stage (<= decY + 0.05)
      const placementByUid = new Map(
        ent.analysis.placements.map((p) => [p.uid, p])
      );
      const upperItems = [];
      const lowerItems = [];

      for (const it of ent.blueprint.items) {
        const pl = placementByUid.get(it.uid);
        if (pl && pl.yBottom > decY + 0.05) {
          upperItems.push({ ...it });
        } else {
          lowerItems.push({ ...it });
        }
      }

      if (upperItems.length === 0 || lowerItems.length === 0) return [];

      const upperMinY = Math.min(...upperItems.map((it) => it.gy));
      const lowerMinY = Math.min(...lowerItems.map((it) => it.gy));
      const shiftUp = Math.max(0.4, upperMinY - lowerMinY);

      for (const it of upperItems) it.gy -= upperMinY;
      for (const it of lowerItems) it.gy -= lowerMinY;

      const fwd = rotateVecByQuat(0, 1, 0, ent.quat);
      const oldPos = { ...ent.pos };
      const oldVel = { ...ent.vel };

      // Move upper stage forward smoothly and kick lower stage back
      ent.pos.x = oldPos.x + fwd.x * shiftUp;
      ent.pos.y = oldPos.y + fwd.y * shiftUp;
      ent.pos.z = oldPos.z + fwd.z * shiftUp;
      ent.vel.x = oldVel.x + fwd.x * 2.0;
      ent.vel.y = oldVel.y + fwd.y * 2.0;
      ent.vel.z = oldVel.z + fwd.z * 2.0;
      ent.landed = false;
      ent.landedBody = null;
      ent.rebuildFromBlueprint(new Blueprint(ent.name, upperItems));

      const lowerBp = new Blueprint(`${ent.name} Stage 1`, lowerItems);
      const lowerEnt = this._spawnDetachedDebris({
        name: `${ent.name} Stage 1`,
        blueprint: lowerBp,
        pos: {
          x: oldPos.x - fwd.x * 0.6,
          y: oldPos.y - fwd.y * 0.6,
          z: oldPos.z - fwd.z * 0.6,
        },
        vel: {
          x: oldVel.x - fwd.x * 4.5,
          y: oldVel.y - fwd.y * 4.5,
          z: oldVel.z - fwd.z * 4.5,
        },
        quat: ent.quat,
        simTime,
        landed: false,
      });
      spawned.push(lowerEnt);
      this._notify();
      return spawned;
    }

    return [];
  }

  /**
   * Docks targetEnt onto activeEnt via Docking Ports, preserving all fuel & parts.
   */
  dockEntities(activeEnt, targetEnt, simTime = 0) {
    if (!activeEnt || !targetEnt || activeEnt.id === targetEnt.id) return false;
    if (!activeEnt.hasDockingPort || !targetEnt.hasDockingPort) return false;

    activeEnt.fuelSystem.syncToBlueprint(activeEnt.blueprint);
    targetEnt.fuelSystem.syncToBlueprint(targetEnt.blueprint);

    const mA = Math.max(1, activeEnt.wetMass);
    const mB = Math.max(1, targetEnt.wetMass);
    const totalM = mA + mB;

    // Conservation of momentum
    activeEnt.vel.x = (mA * activeEnt.vel.x + mB * targetEnt.vel.x) / totalM;
    activeEnt.vel.y = (mA * activeEnt.vel.y + mB * targetEnt.vel.y) / totalM;
    activeEnt.vel.z = (mA * activeEnt.vel.z + mB * targetEnt.vel.z) / totalM;

    const dockGroupId = `dock_${this._dockSeq++}`;
    const maxY = Math.max(
      ...activeEnt.blueprint.items.map((it) => it.gy),
      0
    );
    const topItem = activeEnt.blueprint.items.find((it) => it.gy === maxY);
    const attachTopY = activeEnt.analysis.totalHeight;

    const minYTarget = Math.min(...targetEnt.blueprint.items.map((it) => it.gy));
    const attachedItems = targetEnt.blueprint.items.map((it) => ({
      ...it,
      gx: topItem ? topItem.gx + it.gx : it.gx,
      gy: attachTopY + (it.gy - minYTarget),
      dockGroupId,
    }));

    activeEnt.dockedModules.push({
      dockGroupId,
      name: targetEnt.name,
      items: attachedItems.map((it) => ({ ...it })),
    });

    const combined = [
      ...activeEnt.blueprint.items.map((it) => ({ ...it })),
      ...attachedItems,
    ];
    activeEnt.rebuildFromBlueprint(new Blueprint(activeEnt.name, combined));
    activeEnt.lastControlAlert = `DOCKED WITH ${targetEnt.name.toUpperCase()}`;
    activeEnt.updateTelemetry(simTime);

    this.removeEntity(targetEnt.id);
    this._unlockAchievement('orbital_docking', activeEnt);
    this._notify();
    return true;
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
