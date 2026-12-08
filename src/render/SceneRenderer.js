import * as THREE from 'three';
import { EARTH } from '../config/constants.js';
import { getAtmosphereAtAltitude } from '../physics/GravityField.js';
import { CelestialBodiesRenderer } from '../world/CelestialBodies.js';
import { RocketMeshBuilder } from './RocketMeshBuilder.js';

export class SceneRenderer {
  constructor(container, assetLoader, entityManager) {
    this.container = container;
    this.assetLoader = assetLoader;
    this.entityManager = entityManager;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(
      52,
      container.clientWidth / Math.max(1, container.clientHeight),
      0.5,
      3500000
    );

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      logarithmicDepthBuffer: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    container.appendChild(this.renderer.domElement);

    // Lighting
    this.sunLight = new THREE.DirectionalLight(0xfff8ed, 2.6);
    this.sunLight.position.set(120, 140, 180);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.near = 5;
    this.sunLight.shadow.camera.far = 450;
    this.sunLight.shadow.camera.left = -40;
    this.sunLight.shadow.camera.right = 40;
    this.sunLight.shadow.camera.top = 40;
    this.sunLight.shadow.camera.bottom = -40;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.hemiLight = new THREE.HemisphereLight(0x9ecaff, 0x222836, 0.72);
    this.scene.add(this.hemiLight);

    this.celestial = new CelestialBodiesRenderer(this.scene, assetLoader);
    this.rocketBuilder = new RocketMeshBuilder(assetLoader);
    this.rocketVisuals = new Map(); // entityId -> { root, engines, comMarker }

    // Camera spherical orbit state around active rocket's CoM
    this.camDistance = 24;
    this.minDistance = 5;
    this.maxDistance = 680000;
    this.camAzimuth = 0.15; // slight angle around +Z
    this.camElevation = 0.22; // radians above horizon
    this.showComGizmo = false;

    this.floatingOrigin = { x: 0, y: EARTH.radius, z: 0 };
    this._skyColorDay = new THREE.Color(0x4c96e6);
    this._skyColorMid = new THREE.Color(0x132b5e);
    this._skyColorSpace = new THREE.Color(0x03060d);
    this._bgColor = new THREE.Color();

    this._bindCameraInput();
    this._handleResize = () => this.resize();
    window.addEventListener('resize', this._handleResize);
  }

  _bindCameraInput() {
    const dom = this.renderer.domElement;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;

    dom.addEventListener('pointerdown', (e) => {
      if (e.button === 0 || e.button === 2) {
        dragging = true;
        lastX = e.clientX;
        lastY = e.clientY;
      }
    });
    window.addEventListener('pointerup', () => {
      dragging = false;
    });
    window.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      this.camAzimuth -= dx * 0.0065;
      this.camElevation = Math.max(
        -Math.PI * 0.46,
        Math.min(Math.PI * 0.46, this.camElevation + dy * 0.0065)
      );
    });
    dom.addEventListener('contextmenu', (e) => e.preventDefault());

    dom.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = Math.exp(e.deltaY * 0.0012);
        this.zoomBy(factor);
      },
      { passive: false }
    );
  }

  zoomBy(factor) {
    this.camDistance = Math.max(
      this.minDistance,
      Math.min(this.maxDistance, this.camDistance * factor)
    );
  }

  resetCamera() {
    this.camDistance = 24;
    this.camAzimuth = 0.15;
    this.camElevation = 0.22;
  }

  resize() {
    const w = this.container.clientWidth;
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  _syncRocketVisuals(timeSec) {
    const activeEntities = new Set();

    for (const ent of this.entityManager.getAll()) {
      activeEntities.add(ent.id);
      let vis = this.rocketVisuals.get(ent.id);
      if (!vis) {
        vis = this.rocketBuilder.buildRocketGroup(ent.analysis);
        this.scene.add(vis.root);
        this.rocketVisuals.set(ent.id, vis);
      }

      vis.root.position.set(
        ent.pos.x - this.floatingOrigin.x,
        ent.pos.y - this.floatingOrigin.y,
        ent.pos.z - this.floatingOrigin.z
      );
      vis.root.quaternion.set(ent.quat.x, ent.quat.y, ent.quat.z, ent.quat.w);
      this.rocketBuilder.updateRocketVisual(
        vis,
        ent,
        timeSec,
        this.showComGizmo && ent.id === this.entityManager.activeId
      );
    }

    for (const [id, vis] of this.rocketVisuals) {
      if (!activeEntities.has(id)) {
        this.scene.remove(vis.root);
        this.rocketVisuals.delete(id);
      }
    }
  }

  render(simTime, realTimeSec) {
    const active = this.entityManager.getActive();
    let targetX = 0;
    let targetY = EARTH.radius + 6;
    let targetZ = 0;

    if (active) {
      // Focus camera on rocket's midpoint / CoM
      const comOffset = active.comY || active.totalHeight * 0.5;
      // Rotate local (0, comOffset, 0) by entity quat
      const q = active.quat;
      const upX = 2 * (q.x * q.y - q.w * q.z);
      const upY = 1 - 2 * (q.x * q.x + q.z * q.z);
      const upZ = 2 * (q.y * q.z + q.w * q.x);
      targetX = active.pos.x + upX * comOffset;
      targetY = active.pos.y + upY * comOffset;
      targetZ = active.pos.z + upZ * comOffset;
    }

    // Floating origin locked to camera target
    this.floatingOrigin.x = targetX;
    this.floatingOrigin.y = targetY;
    this.floatingOrigin.z = targetZ;

    // Camera offset from target (which is at (0,0,0) in render space!)
    const cosEl = Math.cos(this.camElevation);
    const camLocalX = this.camDistance * cosEl * Math.sin(this.camAzimuth);
    const camLocalY = this.camDistance * Math.sin(this.camElevation);
    const camLocalZ = this.camDistance * cosEl * Math.cos(this.camAzimuth);

    this.camera.position.set(camLocalX, camLocalY, camLocalZ);
    this.camera.lookAt(0, 0, 0);

    // Adaptive near plane prevents clipping/z-fighting across 5m..680km zoom range
    const desiredNear = Math.max(0.3, Math.min(200, this.camDistance * 0.008));
    if (Math.abs(this.camera.near - desiredNear) > desiredNear * 0.15) {
      this.camera.near = desiredNear;
      this.camera.updateProjectionMatrix();
    }

    const worldCamPos = {
      x: this.floatingOrigin.x + camLocalX,
      y: this.floatingOrigin.y + camLocalY,
      z: this.floatingOrigin.z + camLocalZ,
    };

    // Sky color smoothly transitions from Earth daylight -> twilight -> deep space
    const camAlt = Math.max(
      0,
      Math.hypot(worldCamPos.x, worldCamPos.y, worldCamPos.z) - EARTH.radius
    );
    const atmo = getAtmosphereAtAltitude(camAlt);
    const p = atmo.pressureRatio;
    if (p > 0.35) {
      const t = (p - 0.35) / 0.65;
      this._bgColor.copy(this._skyColorMid).lerp(this._skyColorDay, t);
    } else {
      const t = p / 0.35;
      this._bgColor.copy(this._skyColorSpace).lerp(this._skyColorMid, t);
    }
    this.renderer.setClearColor(this._bgColor, 1);

    // Keep shadow-casting sunlight aligned with local target
    this.sunLight.position.set(100, 130, 160);
    this.sunLight.target.position.set(0, 0, 0);

    this.celestial.update(worldCamPos, this.floatingOrigin, simTime);
    this._syncRocketVisuals(realTimeSec);

    this.renderer.render(this.scene, this.camera);
  }
}
