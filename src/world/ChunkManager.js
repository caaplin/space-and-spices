/**
 * Spatial Chunking Manager:
 * 1. Cube-Sphere Quadtree LOD Chunks for Earth & Moon terrain surfaces
 * 2. 3D Space Sector Grid for procedural starfield/space-dust streaming
 */

const CUBE_FACES = [
  { id: 'px', normal: [1, 0, 0], uAxis: [0, 0, -1], vAxis: [0, 1, 0] },
  { id: 'nx', normal: [-1, 0, 0], uAxis: [0, 0, 1], vAxis: [0, 1, 0] },
  { id: 'py', normal: [0, 1, 0], uAxis: [1, 0, 0], vAxis: [0, 0, -1] },
  { id: 'ny', normal: [0, -1, 0], uAxis: [1, 0, 0], vAxis: [0, 0, 1] },
  { id: 'pz', normal: [0, 0, 1], uAxis: [1, 0, 0], vAxis: [0, 1, 0] },
  { id: 'nz', normal: [0, 0, -1], uAxis: [-1, 0, 0], vAxis: [0, 1, 0] },
];

export function cubePointToSphere(face, u, v) {
  const sx = face.normal[0] + u * face.uAxis[0] + v * face.vAxis[0];
  const sy = face.normal[1] + u * face.uAxis[1] + v * face.vAxis[1];
  const sz = face.normal[2] + u * face.uAxis[2] + v * face.vAxis[2];
  // Smooth cube-to-sphere mapping (reduces corner distortion)
  const x2 = sx * sx;
  const y2 = sy * sy;
  const z2 = sz * sz;
  const x = sx * Math.sqrt(Math.max(0, 1 - y2 * 0.5 - z2 * 0.5 + (y2 * z2) / 3));
  const y = sy * Math.sqrt(Math.max(0, 1 - z2 * 0.5 - x2 * 0.5 + (z2 * x2) / 3));
  const z = sz * Math.sqrt(Math.max(0, 1 - x2 * 0.5 - y2 * 0.5 + (x2 * y2) / 3));
  return [x, y, z];
}

export class PlanetChunkTree {
  constructor({ bodyName, radius, maxDepth = 5, splitFactor = 2.4 }) {
    this.bodyName = bodyName;
    this.radius = radius;
    this.maxDepth = maxDepth;
    this.splitFactor = splitFactor;
    this.activeLeaves = new Map(); // key -> chunkDescriptor
  }

  /**
   * Computes desired quadtree leaves given camera position relative to planet center.
   * Returns { leaves, added, removed, total }
   */
  update(relCamX, relCamY, relCamZ) {
    const camDist = Math.hypot(relCamX, relCamY, relCamZ);
    const nextLeaves = new Map();

    const visit = (faceIdx, depth, uMin, uMax, vMin, vMax, quadPath) => {
      const face = CUBE_FACES[faceIdx];
      const uMid = 0.5 * (uMin + uMax);
      const vMid = 0.5 * (vMin + vMax);
      const [nx, ny, nz] = cubePointToSphere(face, uMid, vMid);
      const cx = nx * this.radius;
      const cy = ny * this.radius;
      const cz = nz * this.radius;

      const distToCam = Math.hypot(relCamX - cx, relCamY - cy, relCamZ - cz);
      // Approximate world arc width of this patch
      const span = uMax - uMin;
      const patchSize = span * this.radius * 0.9;

      // Horizon culling: only split patches facing somewhat toward camera when far
      const dotCam =
        camDist > 1
          ? (nx * relCamX + ny * relCamY + nz * relCamZ) / camDist
          : 1;
      const isHorizonVisible = dotCam > -0.25 || distToCam < this.radius * 0.5;

      const shouldSplit =
        depth < this.maxDepth &&
        isHorizonVisible &&
        distToCam < patchSize * this.splitFactor;

      if (shouldSplit) {
        visit(faceIdx, depth + 1, uMin, uMid, vMin, vMid, `${quadPath}0`);
        visit(faceIdx, depth + 1, uMid, uMax, vMin, vMid, `${quadPath}1`);
        visit(faceIdx, depth + 1, uMin, uMid, vMid, vMax, `${quadPath}2`);
        visit(faceIdx, depth + 1, uMid, uMax, vMid, vMax, `${quadPath}3`);
      } else {
        const key = `${this.bodyName}_${face.id}_${depth}_${quadPath}`;
        nextLeaves.set(key, {
          key,
          bodyName: this.bodyName,
          faceIdx,
          face,
          depth,
          uMin,
          uMax,
          vMin,
          vMax,
          centerNormal: [nx, ny, nz],
          centerWorld: [cx, cy, cz],
          patchSize,
        });
      }
    };

    for (let f = 0; f < CUBE_FACES.length; f++) {
      visit(f, 0, -1, 1, -1, 1, 'r');
    }

    const added = [];
    const removed = [];

    for (const [k, desc] of nextLeaves) {
      if (!this.activeLeaves.has(k)) {
        added.push(desc);
      }
    }
    for (const [k] of this.activeLeaves) {
      if (!nextLeaves.has(k)) {
        removed.push(k);
      }
    }

    this.activeLeaves = nextLeaves;
    return {
      leaves: nextLeaves,
      added,
      removed,
      total: nextLeaves.size,
    };
  }
}

export class SpaceSectorManager {
  constructor(sectorSize = 30000, radiusInSectors = 1) {
    this.sectorSize = sectorSize;
    this.radiusInSectors = radiusInSectors;
    this.activeSectors = new Map();
  }

  update(camX, camY, camZ) {
    const sx = Math.floor(camX / this.sectorSize);
    const sy = Math.floor(camY / this.sectorSize);
    const sz = Math.floor(camZ / this.sectorSize);

    const next = new Map();
    const r = this.radiusInSectors;

    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dz = -r; dz <= r; dz++) {
          const ix = sx + dx;
          const iy = sy + dy;
          const iz = sz + dz;
          const key = `${ix},${iy},${iz}`;
          next.set(key, {
            key,
            ix,
            iy,
            iz,
            originX: ix * this.sectorSize,
            originY: iy * this.sectorSize,
            originZ: iz * this.sectorSize,
            size: this.sectorSize,
          });
        }
      }
    }

    const added = [];
    const removed = [];
    for (const [k, sec] of next) {
      if (!this.activeSectors.has(k)) added.push(sec);
    }
    for (const [k] of this.activeSectors) {
      if (!next.has(k)) removed.push(k);
    }

    this.activeSectors = next;
    return { active: next, added, removed, total: next.size };
  }
}
