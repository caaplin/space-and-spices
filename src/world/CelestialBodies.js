import * as THREE from 'three';
import { EARTH, MOON } from '../config/constants.js';
import { getMoonState } from '../physics/GravityField.js';
import {
  cubePointToSphere,
  PlanetChunkTree,
  SpaceSectorManager,
} from './ChunkManager.js';

function hash3(x, y, z) {
  let n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}

function fbm3(nx, ny, nz) {
  // Smooth multi-octave trigonometric pseudo-noise on unit sphere (fast & seamless across cube faces)
  const n1 =
    Math.sin(nx * 3.1 + ny * 2.4) * Math.cos(nz * 2.9 - nx * 1.7) +
    0.5 * Math.sin(ny * 6.3 - nz * 5.1) * Math.cos(nx * 5.7 + ny * 3.3);
  const n2 =
    0.25 * Math.sin(nx * 13.7 + nz * 11.2) * Math.cos(ny * 12.1 - nx * 9.4) +
    0.125 * Math.sin(nx * 29.0 - ny * 24.5) * Math.cos(nz * 27.3);
  return (n1 + n2) * 0.55;
}

function sampleEarthSurface(nx, ny, nz) {
  // Keep spaceport plateau flat & green around North Pole launchpad (0, 1, 0)
  const padDistApprox = Math.hypot(nx, nz);
  if (ny > 0.99 && padDistApprox < 0.025) {
    const t = Math.max(0, (padDistApprox - 0.004) / 0.021);
    const smooth = t * t * (3 - 2 * t);
    const baseColor =
      padDistApprox < 0.0025
        ? [0.28, 0.31, 0.34] // concrete spaceport apron
        : [0.21, 0.44, 0.25]; // coastal green field
    return {
      height: smooth * 2.0,
      color: baseColor,
    };
  }

  const val = fbm3(nx + 0.35, ny - 0.2, nz + 0.1);
  if (val <= 0.04) {
    // Ocean
    const depth = Math.min(1, Math.abs(val - 0.04) * 1.6);
    return {
      height: 0,
      color: [0.05 + (1 - depth) * 0.06, 0.20 + (1 - depth) * 0.16, 0.46 + (1 - depth) * 0.22],
    };
  }
  const landElev = val - 0.04;
  const h = Math.pow(landElev, 1.35) * 850;
  if (landElev < 0.06) {
    // Coast / beach
    return { height: h, color: [0.68, 0.65, 0.48] };
  }
  if (landElev < 0.38) {
    // Forest / grasslands
    const g = 0.38 + (0.38 - landElev) * 0.4;
    return { height: h, color: [0.18, g, 0.20] };
  }
  if (landElev < 0.62) {
    // Rocky highlands
    return { height: h, color: [0.44, 0.41, 0.36] };
  }
  // Alpine snow peaks
  return { height: h, color: [0.88, 0.90, 0.94] };
}

function sampleMoonSurface(nx, ny, nz) {
  const base = fbm3(nx * 1.8 - 0.7, ny * 1.8 + 0.4, nz * 1.8);
  // Deterministic crater-like basins
  const c1 = Math.sin(nx * 19.3 + ny * 14.7) * Math.cos(nz * 17.1);
  const crater = c1 > 0.55 ? -(c1 - 0.55) * 420 : 0;
  const h = base * 320 + crater;
  const shade = 0.42 + Math.max(-0.18, Math.min(0.24, base * 0.22 + crater * 0.0004));
  return {
    height: h,
    color: [shade, shade * 0.99, shade * 0.97],
  };
}

function buildPlanetChunkGeometry(desc, sampler, radius, gridSegs = 10) {
  const vertsPerRow = gridSegs + 1;
  const vertCount = vertsPerRow * vertsPerRow;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 3);

  const [cx, cy, cz] = desc.centerWorld;
  const du = (desc.uMax - desc.uMin) / gridSegs;
  const dv = (desc.vMax - desc.vMin) / gridSegs;

  let idx = 0;
  for (let iv = 0; iv <= gridSegs; iv++) {
    const v = desc.vMin + iv * dv;
    for (let iu = 0; iu <= gridSegs; iu++) {
      const u = desc.uMin + iu * du;
      const [nx, ny, nz] = cubePointToSphere(desc.face, u, v);
      const s = sampler(nx, ny, nz);
      const r = radius + s.height;

      // Store vertex position relative to chunk centerWorld for jitter-free Float32 precision
      positions[idx * 3] = nx * r - cx;
      positions[idx * 3 + 1] = ny * r - cy;
      positions[idx * 3 + 2] = nz * r - cz;

      normals[idx * 3] = nx;
      normals[idx * 3 + 1] = ny;
      normals[idx * 3 + 2] = nz;

      colors[idx * 3] = s.color[0];
      colors[idx * 3 + 1] = s.color[1];
      colors[idx * 3 + 2] = s.color[2];
      idx++;
    }
  }

  const indices = [];
  for (let iv = 0; iv < gridSegs; iv++) {
    for (let iu = 0; iu < gridSegs; iu++) {
      const a = iv * vertsPerRow + iu;
      const b = a + 1;
      const c = (iv + 1) * vertsPerRow + iu;
      const d = c + 1;
      indices.push(a, b, d);
      indices.push(a, d, c);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.setIndex(indices);
  geom.computeBoundingSphere();
  return geom;
}

export class CelestialBodiesRenderer {
  constructor(scene, assetLoader) {
    this.scene = scene;
    this.assetLoader = assetLoader;

    this.earthTree = new PlanetChunkTree({
      bodyName: 'Earth',
      radius: EARTH.radius,
      maxDepth: 5,
      splitFactor: 2.35,
    });
    this.moonTree = new PlanetChunkTree({
      bodyName: 'Moon',
      radius: MOON.radius,
      maxDepth: 4,
      splitFactor: 2.3,
    });
    this.spaceSectors = new SpaceSectorManager(32000, 1);

    this.earthChunkMeshes = new Map();
    this.moonChunkMeshes = new Map();
    this.sectorMeshes = new Map();

    this.earthMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.82,
      metalness: 0.04,
    });
    this.moonMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.94,
      metalness: 0.02,
    });

    this.earthGroup = new THREE.Group();
    this.moonGroup = new THREE.Group();
    this.starSectorGroup = new THREE.Group();
    this.scene.add(this.earthGroup);
    this.scene.add(this.moonGroup);
    this.scene.add(this.starSectorGroup);

    this.atmosphereMesh = this._createAtmosphereMesh();
    this.scene.add(this.atmosphereMesh);

    this.sunsetSkyDome = this._createSunsetSkyDome();
    this.scene.add(this.sunsetSkyDome);

    this.farStars = this._createFarStarDome();
    this.scene.add(this.farStars);

    // Forma Launchpad anchored on Earth surface at (0, EARTH.radius, 0)
    this.launchpadMesh = this.assetLoader.instantiate('assets/launchpad.glb');
    this.scene.add(this.launchpadMesh);

    this.stats = {
      earthChunks: 0,
      moonChunks: 0,
      starSectors: 0,
    };
  }

  _createAtmosphereMesh() {
    const geom = new THREE.SphereGeometry(
      EARTH.radius + EARTH.atmosphereHeight,
      64,
      48
    );
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: new THREE.Vector3(0.85, 0.25, 0.45).normalize() },
      },
      vertexShader: `
        varying vec3 vNormalWorld;
        varying vec3 vViewDir;
        void main() {
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vNormalWorld = normalize(normalMatrix * normal);
          vViewDir = normalize(-mvPos.xyz);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: `
        varying vec3 vNormalWorld;
        varying vec3 vViewDir;
        void main() {
          float rim = pow(max(0.0, 0.72 - dot(vNormalWorld, vViewDir)), 2.1);
          float alpha = clamp(rim * 1.15, 0.0, 0.78);
          vec3 plum = vec3(0.45, 0.16, 0.34);
          vec3 pumpkin = vec3(0.98, 0.44, 0.14);
          vec3 gold = vec3(1.0, 0.78, 0.42);
          vec3 col = mix(plum, pumpkin, smoothstep(0.05, 0.45, rim));
          col = mix(col, gold, smoothstep(0.45, 0.90, rim));
          gl_FragColor = vec4(col, alpha);
        }
      `,
      side: THREE.BackSide,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    return new THREE.Mesh(geom, mat);
  }

  _createSunsetSkyDome() {
    const geom = new THREE.SphereGeometry(1400000, 48, 32);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uLocalUp: { value: new THREE.Vector3(0, 1, 0) },
        uAtmoPressure: { value: 1.0 },
        uSunDir: { value: new THREE.Vector3(0.85, 0.20, 0.45).normalize() },
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uLocalUp;
        uniform float uAtmoPressure;
        uniform vec3 uSunDir;
        varying vec3 vDir;
        void main() {
          if (uAtmoPressure <= 0.002) discard;
          float h = dot(vDir, normalize(uLocalUp));
          float sunGlow = pow(max(0.0, dot(vDir, normalize(uSunDir))), 7.0);

          vec3 horizonGold = vec3(1.00, 0.56, 0.22);
          vec3 midPumpkin = vec3(0.82, 0.29, 0.18);
          vec3 duskPlum = vec3(0.24, 0.10, 0.24);
          vec3 twilightDeep = vec3(0.05, 0.03, 0.09);

          vec3 sky = mix(horizonGold, midPumpkin, smoothstep(-0.02, 0.22, h));
          sky = mix(sky, duskPlum, smoothstep(0.18, 0.55, h));
          sky = mix(sky, twilightDeep, smoothstep(0.48, 0.95, h));
          sky += vec3(1.0, 0.72, 0.34) * sunGlow * 0.55;

          float alpha = clamp(uAtmoPressure * 1.15, 0.0, 0.94);
          gl_FragColor = vec4(sky, alpha);
        }
      `,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.renderOrder = -10;
    return mesh;
  }

  _createFarStarDome() {
    const count = 2400;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const u = hash3(i, 1, 2);
      const v = hash3(i, 3, 4);
      const theta = u * Math.PI * 2;
      const phi = Math.acos(2 * v - 1);
      const r = 1800000; // 1800 km sky dome radius
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.cos(phi);
      positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);

      const tint = 0.75 + 0.25 * hash3(i, 5, 6);
      colors[i * 3] = tint;
      colors[i * 3 + 1] = tint;
      colors[i * 3 + 2] = Math.min(1, tint + 0.1);
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.PointsMaterial({
      size: 2600,
      vertexColors: true,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    return new THREE.Points(geom, mat);
  }

  _createStarSectorPoints(sec) {
    const count = 48;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const rx = hash3(sec.ix * 31 + i, sec.iy * 17, sec.iz * 13);
      const ry = hash3(sec.ix * 11, sec.iy * 29 + i, sec.iz * 19);
      const rz = hash3(sec.ix * 7, sec.iy * 23, sec.iz * 37 + i);
      positions[i * 3] = rx * sec.size;
      positions[i * 3 + 1] = ry * sec.size;
      positions[i * 3 + 2] = rz * sec.size;
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color: 0xaacbff,
      size: 55,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    const pts = new THREE.Points(geom, mat);
    pts.userData.sector = sec;
    return pts;
  }

  update(worldCamPos, floatingOrigin, simTime, atmoPressure = 0) {
    // Sunset Sky Dome centered on camera render origin
    if (this.sunsetSkyDome) {
      const len = Math.hypot(worldCamPos.x, worldCamPos.y, worldCamPos.z) || 1;
      this.sunsetSkyDome.material.uniforms.uLocalUp.value.set(
        worldCamPos.x / len,
        worldCamPos.y / len,
        worldCamPos.z / len
      );
      this.sunsetSkyDome.material.uniforms.uAtmoPressure.value = atmoPressure;
      this.sunsetSkyDome.position.set(0, 0, 0);
    }

    // 1. Update Earth LOD Chunks
    const earthUpdate = this.earthTree.update(
      worldCamPos.x,
      worldCamPos.y,
      worldCamPos.z
    );
    for (const k of earthUpdate.removed) {
      const m = this.earthChunkMeshes.get(k);
      if (m) {
        this.earthGroup.remove(m);
        m.geometry.dispose();
        this.earthChunkMeshes.delete(k);
      }
    }
    for (const desc of earthUpdate.added) {
      const geom = buildPlanetChunkGeometry(
        desc,
        sampleEarthSurface,
        EARTH.radius,
        desc.depth >= 4 ? 12 : 8
      );
      const mesh = new THREE.Mesh(geom, this.earthMaterial);
      mesh.receiveShadow = true;
      mesh.userData.centerWorld = desc.centerWorld;
      this.earthGroup.add(mesh);
      this.earthChunkMeshes.set(desc.key, mesh);
    }
    for (const mesh of this.earthChunkMeshes.values()) {
      const [cx, cy, cz] = mesh.userData.centerWorld;
      mesh.position.set(
        cx - floatingOrigin.x,
        cy - floatingOrigin.y,
        cz - floatingOrigin.z
      );
    }

    // Atmosphere & Launchpad positioned relative to floatingOrigin
    this.atmosphereMesh.position.set(
      -floatingOrigin.x,
      -floatingOrigin.y,
      -floatingOrigin.z
    );
    this.launchpadMesh.position.set(
      0 - floatingOrigin.x,
      EARTH.radius - floatingOrigin.y,
      0 - floatingOrigin.z
    );

    // 2. Update Moon position and Moon LOD Chunks
    const moon = getMoonState(simTime);
    const moonUpdate = this.moonTree.update(
      worldCamPos.x - moon.x,
      worldCamPos.y - moon.y,
      worldCamPos.z - moon.z
    );
    for (const k of moonUpdate.removed) {
      const m = this.moonChunkMeshes.get(k);
      if (m) {
        this.moonGroup.remove(m);
        m.geometry.dispose();
        this.moonChunkMeshes.delete(k);
      }
    }
    for (const desc of moonUpdate.added) {
      const geom = buildPlanetChunkGeometry(
        desc,
        sampleMoonSurface,
        MOON.radius,
        8
      );
      const mesh = new THREE.Mesh(geom, this.moonMaterial);
      mesh.receiveShadow = true;
      mesh.userData.centerWorld = desc.centerWorld;
      this.moonGroup.add(mesh);
      this.moonChunkMeshes.set(desc.key, mesh);
    }
    for (const mesh of this.moonChunkMeshes.values()) {
      const [cx, cy, cz] = mesh.userData.centerWorld;
      mesh.position.set(
        moon.x + cx - floatingOrigin.x,
        moon.y + cy - floatingOrigin.y,
        moon.z + cz - floatingOrigin.z
      );
    }

    // 3. Update Space Sector Chunks
    const sectorUpdate = this.spaceSectors.update(
      worldCamPos.x,
      worldCamPos.y,
      worldCamPos.z
    );
    for (const k of sectorUpdate.removed) {
      const pts = this.sectorMeshes.get(k);
      if (pts) {
        this.starSectorGroup.remove(pts);
        pts.geometry.dispose();
        pts.material.dispose();
        this.sectorMeshes.delete(k);
      }
    }
    for (const sec of sectorUpdate.added) {
      const pts = this._createStarSectorPoints(sec);
      this.starSectorGroup.add(pts);
      this.sectorMeshes.set(sec.key, pts);
    }
    for (const pts of this.sectorMeshes.values()) {
      const sec = pts.userData.sector;
      pts.position.set(
        sec.originX - floatingOrigin.x,
        sec.originY - floatingOrigin.y,
        sec.originZ - floatingOrigin.z
      );
    }

    // Sky dome stays centered around camera render origin
    this.farStars.position.set(0, 0, 0);

    this.stats.earthChunks = earthUpdate.total;
    this.stats.moonChunks = moonUpdate.total;
    this.stats.starSectors = sectorUpdate.total;
  }
}
