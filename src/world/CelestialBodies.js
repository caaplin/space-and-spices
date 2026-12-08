import * as THREE from 'three';
import { EARTH, MARS, MOON, SUN, VENUS } from '../config/constants.js';
import { getAllBodyStates } from '../physics/GravityField.js';
import {
  cubePointToSphere,
  PlanetChunkTree,
  SpaceSectorManager,
} from './ChunkManager.js';

function hash3(x, y, z) {
  const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}

function fbm3(nx, ny, nz) {
  const n1 =
    Math.sin(nx * 3.1 + ny * 2.4) * Math.cos(nz * 2.9 - nx * 1.7) +
    0.5 * Math.sin(ny * 6.3 - nz * 5.1) * Math.cos(nx * 5.7 + ny * 3.3);
  const n2 =
    0.25 * Math.sin(nx * 13.7 + nz * 11.2) * Math.cos(ny * 12.1 - nx * 9.4) +
    0.125 * Math.sin(nx * 29.0 - ny * 24.5) * Math.cos(nz * 27.3);
  return (n1 + n2) * 0.55;
}

function sampleEarthSurface(nx, ny, nz) {
  const padDistApprox = Math.hypot(nx, nz);
  if (ny > 0.99 && padDistApprox < 0.025) {
    const t = Math.max(0, (padDistApprox - 0.004) / 0.021);
    const smooth = t * t * (3 - 2 * t);
    const baseColor =
      padDistApprox < 0.0025 ? [0.28, 0.31, 0.34] : [0.21, 0.44, 0.25];
    return { height: smooth * 2.0, color: baseColor };
  }

  const val = fbm3(nx + 0.35, ny - 0.2, nz + 0.1);
  if (val <= 0.04) {
    const depth = Math.min(1, Math.abs(val - 0.04) * 1.6);
    return {
      height: 0,
      color: [
        0.05 + (1 - depth) * 0.06,
        0.2 + (1 - depth) * 0.16,
        0.46 + (1 - depth) * 0.22,
      ],
    };
  }
  const landElev = val - 0.04;
  const h = Math.pow(landElev, 1.35) * 850;
  if (landElev < 0.06) return { height: h, color: [0.68, 0.65, 0.48] };
  if (landElev < 0.38) {
    return { height: h, color: [0.18, 0.38 + (0.38 - landElev) * 0.4, 0.2] };
  }
  if (landElev < 0.62) return { height: h, color: [0.44, 0.41, 0.36] };
  return { height: h, color: [0.88, 0.9, 0.94] };
}

function sampleMoonSurface(nx, ny, nz) {
  const base = fbm3(nx * 1.8 - 0.7, ny * 1.8 + 0.4, nz * 1.8);
  const c1 = Math.sin(nx * 19.3 + ny * 14.7) * Math.cos(nz * 17.1);
  const crater = c1 > 0.55 ? -(c1 - 0.55) * 420 : 0;
  const h = base * 320 + crater;
  const shade = 0.44 + Math.max(-0.18, Math.min(0.24, base * 0.22 + crater * 0.0004));
  return { height: h, color: [shade, shade * 0.98, shade * 0.95] };
}

function sampleMarsSurface(nx, ny, nz) {
  const base = fbm3(nx * 1.6 + 1.1, ny * 1.6 - 0.5, nz * 1.6);
  const canyon = Math.abs(Math.sin(nx * 9.5 + nz * 7.2)) < 0.14 ? -340 : 0;
  const h = Math.max(-200, base * 550 + canyon);
  if (Math.abs(ny) > 0.92) {
    return { height: h, color: [0.9, 0.87, 0.85] }; // polar ice cap
  }
  const r = 0.68 + base * 0.18;
  const g = 0.28 + base * 0.10;
  const b = 0.16 + base * 0.06;
  return { height: h, color: [r, g, b] };
}

function sampleVenusSurface(nx, ny, nz) {
  const band = Math.sin(ny * 8.0 + fbm3(nx, ny, nz) * 2.2) * 0.5 + 0.5;
  const h = fbm3(nx * 2.1, ny * 2.1, nz * 2.1) * 260;
  return {
    height: h,
    color: [0.85 + band * 0.10, 0.58 + band * 0.16, 0.24 + band * 0.10],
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

function createAtmoLimbMesh(body, cInner, cMid, cOuter) {
  const geom = new THREE.SphereGeometry(
    body.radius + body.atmosphere.height,
    48,
    36
  );
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uCInner: { value: new THREE.Color(...cInner) },
      uCMid: { value: new THREE.Color(...cMid) },
      uCOuter: { value: new THREE.Color(...cOuter) },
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
      uniform vec3 uCInner;
      uniform vec3 uCMid;
      uniform vec3 uCOuter;
      varying vec3 vNormalWorld;
      varying vec3 vViewDir;
      void main() {
        float rim = pow(max(0.0, 0.72 - dot(vNormalWorld, vViewDir)), 2.1);
        float alpha = clamp(rim * 1.15, 0.0, 0.78);
        vec3 col = mix(uCOuter, uCMid, smoothstep(0.05, 0.45, rim));
        col = mix(col, uCInner, smoothstep(0.45, 0.90, rim));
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

export class CelestialBodiesRenderer {
  constructor(scene, assetLoader) {
    this.scene = scene;
    this.assetLoader = assetLoader;

    this.planetConfigs = [
      {
        body: EARTH,
        sampler: sampleEarthSurface,
        tree: new PlanetChunkTree({ bodyName: 'Earth', radius: EARTH.radius, maxDepth: 5, splitFactor: 2.35 }),
        meshes: new Map(),
        group: new THREE.Group(),
        material: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0.04 }),
        atmoMesh: createAtmoLimbMesh(EARTH, [1.0, 0.78, 0.42], [0.98, 0.44, 0.14], [0.45, 0.16, 0.34]),
      },
      {
        body: MOON,
        sampler: sampleMoonSurface,
        tree: new PlanetChunkTree({ bodyName: 'Moon', radius: MOON.radius, maxDepth: 4, splitFactor: 2.3 }),
        meshes: new Map(),
        group: new THREE.Group(),
        material: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0.02 }),
        atmoMesh: null,
      },
      {
        body: MARS,
        sampler: sampleMarsSurface,
        tree: new PlanetChunkTree({ bodyName: 'Mars', radius: MARS.radius, maxDepth: 4, splitFactor: 2.3 }),
        meshes: new Map(),
        group: new THREE.Group(),
        material: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.90, metalness: 0.03 }),
        atmoMesh: createAtmoLimbMesh(MARS, [1.0, 0.65, 0.38], [0.85, 0.35, 0.18], [0.35, 0.12, 0.14]),
      },
      {
        body: VENUS,
        sampler: sampleVenusSurface,
        tree: new PlanetChunkTree({ bodyName: 'Venus', radius: VENUS.radius, maxDepth: 4, splitFactor: 2.3 }),
        meshes: new Map(),
        group: new THREE.Group(),
        material: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.05 }),
        atmoMesh: createAtmoLimbMesh(VENUS, [1.0, 0.88, 0.50], [0.95, 0.65, 0.22], [0.55, 0.32, 0.10]),
      },
    ];

    for (const cfg of this.planetConfigs) {
      this.scene.add(cfg.group);
      if (cfg.atmoMesh) this.scene.add(cfg.atmoMesh);
    }

    // Colossal Sun (radius = 6,540,000 m = 109x Earth)
    this.sunMesh = this._createSunMesh();
    this.scene.add(this.sunMesh);

    this.spaceSectors = new SpaceSectorManager(32000, 1);
    this.sectorMeshes = new Map();
    this.starSectorGroup = new THREE.Group();
    this.scene.add(this.starSectorGroup);

    this.sunsetSkyDome = this._createSunsetSkyDome();
    this.scene.add(this.sunsetSkyDome);

    this.farStars = this._createFarStarDome();
    this.scene.add(this.farStars);

    this.launchpadMesh = this.assetLoader.instantiate('assets/launchpad.glb');
    this.scene.add(this.launchpadMesh);

    this.stats = { earthChunks: 0, moonChunks: 0, starSectors: 0 };
  }

  _createSunMesh() {
    const group = new THREE.Group();
    const core = new THREE.Mesh(
      new THREE.SphereGeometry(SUN.radius, 48, 36),
      new THREE.MeshBasicMaterial({ color: 0xffd275 })
    );
    group.add(core);

    const corona = new THREE.Mesh(
      new THREE.SphereGeometry(SUN.radius * 1.12, 48, 36),
      new THREE.MeshBasicMaterial({
        color: 0xff7b1c,
        transparent: true,
        opacity: 0.28,
        blending: THREE.AdditiveBlending,
        side: THREE.BackSide,
        depthWrite: false,
      })
    );
    group.add(corona);
    return group;
  }

  _createSunsetSkyDome() {
    const geom = new THREE.SphereGeometry(1400000, 48, 32);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uLocalUp: { value: new THREE.Vector3(0, 1, 0) },
        uAtmoPressure: { value: 1.0 },
        uSunDir: { value: new THREE.Vector3(0.85, 0.2, 0.45).normalize() },
        uHorizon: { value: new THREE.Vector3(1.0, 0.56, 0.22) },
        uMid: { value: new THREE.Vector3(0.82, 0.29, 0.18) },
        uZenith: { value: new THREE.Vector3(0.24, 0.1, 0.24) },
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
        uniform vec3 uHorizon;
        uniform vec3 uMid;
        uniform vec3 uZenith;
        varying vec3 vDir;
        void main() {
          if (uAtmoPressure <= 0.002) discard;
          float h = dot(vDir, normalize(uLocalUp));
          float sunGlow = pow(max(0.0, dot(vDir, normalize(uSunDir))), 7.0);

          vec3 twilightDeep = vec3(0.05, 0.03, 0.09);
          vec3 sky = mix(uHorizon, uMid, smoothstep(-0.02, 0.22, h));
          sky = mix(sky, uZenith, smoothstep(0.18, 0.55, h));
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
      const r = 52000000;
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
      size: 80000,
      vertexColors: true,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    const pts = new THREE.Points(geom, mat);
    pts.renderOrder = -20;
    return pts;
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
      color: 0xffd2a6,
      size: 55,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    const pts = new THREE.Points(geom, mat);
    pts.userData.sector = sec;
    return pts;
  }

  update(worldCamPos, floatingOrigin, simTime, skyInfo = null) {
    const states = getAllBodyStates(simTime);

    // Sky Dome tinted by nearest planet atmosphere class
    if (this.sunsetSkyDome) {
      const u = this.sunsetSkyDome.material.uniforms;
      if (skyInfo && skyInfo.pressureRatio > 0.002) {
        u.uLocalUp.value.set(skyInfo.localUp.x, skyInfo.localUp.y, skyInfo.localUp.z);
        u.uAtmoPressure.value = skyInfo.pressureRatio;
        if (skyInfo.atmosphere) {
          u.uHorizon.value.set(...skyInfo.atmosphere.skyHorizon);
          u.uMid.value.set(...skyInfo.atmosphere.skyMid);
          u.uZenith.value.set(...skyInfo.atmosphere.skyZenith);
        }
      } else {
        u.uAtmoPressure.value = 0;
      }
      this.sunsetSkyDome.position.set(0, 0, 0);
    }

    // Update all chunked planets (Earth, Moon, Mars, Venus)
    for (const cfg of this.planetConfigs) {
      const st = states[cfg.body.id];
      const relCamX = worldCamPos.x - st.x;
      const relCamY = worldCamPos.y - st.y;
      const relCamZ = worldCamPos.z - st.z;
      const camDist = Math.hypot(relCamX, relCamY, relCamZ);

      // Only subdivide high LOD when somewhat near the planet
      const upd = cfg.tree.update(relCamX, relCamY, relCamZ);
      for (const k of upd.removed) {
        const m = cfg.meshes.get(k);
        if (m) {
          cfg.group.remove(m);
          m.geometry.dispose();
          cfg.meshes.delete(k);
        }
      }
      for (const desc of upd.added) {
        const segs = desc.depth >= 4 && camDist < cfg.body.radius * 3 ? 12 : 8;
        const geom = buildPlanetChunkGeometry(desc, cfg.sampler, cfg.body.radius, segs);
        const mesh = new THREE.Mesh(geom, cfg.material);
        mesh.receiveShadow = true;
        mesh.userData.centerWorld = desc.centerWorld;
        cfg.group.add(mesh);
        cfg.meshes.set(desc.key, mesh);
      }
      for (const mesh of cfg.meshes.values()) {
        const [cx, cy, cz] = mesh.userData.centerWorld;
        mesh.position.set(
          st.x + cx - floatingOrigin.x,
          st.y + cy - floatingOrigin.y,
          st.z + cz - floatingOrigin.z
        );
      }
      if (cfg.atmoMesh) {
        cfg.atmoMesh.position.set(
          st.x - floatingOrigin.x,
          st.y - floatingOrigin.y,
          st.z - floatingOrigin.z
        );
      }

      if (cfg.body.id === 'Earth') this.stats.earthChunks = upd.total;
      if (cfg.body.id === 'Moon') this.stats.moonChunks = upd.total;
    }

    // Sun position
    this.sunMesh.position.set(
      -floatingOrigin.x,
      -floatingOrigin.y,
      -floatingOrigin.z
    );

    // Launchpad anchored on Earth surface
    const earth = states.Earth;
    this.launchpadMesh.position.set(
      earth.x - floatingOrigin.x,
      earth.y + EARTH.radius - floatingOrigin.y,
      earth.z - floatingOrigin.z
    );

    // Space Sector Chunks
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

    this.farStars.position.set(0, 0, 0);
    this.stats.starSectors = sectorUpdate.total;
  }
}
