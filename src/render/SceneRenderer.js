import * as THREE from 'three';
import { CELESTIAL_BODIES, EARTH } from '../config/constants.js';
import { getEarthState } from '../physics/GravityField.js';
import { CelestialBodiesRenderer } from '../world/CelestialBodies.js';
import { RocketMeshBuilder } from './RocketMeshBuilder.js';

export class SceneRenderer {
  constructor(container, assetLoader, entityManager, { onRocketRightClick = null } = {}) {
    this.container = container;
    this.assetLoader = assetLoader;
    this.entityManager = entityManager;
    this.onRocketRightClick = onRocketRightClick;
    this._raycaster = new THREE.Raycaster();
    this._ndc = new THREE.Vector2();

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(
      52,
      container.clientWidth / Math.max(1, container.clientHeight),
      0.5,
      60000000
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
    this.renderer.toneMappingExposure = 1.12;
    container.appendChild(this.renderer.domElement);

    // Golden-hour sunset lighting
    this.sunLight = new THREE.DirectionalLight(0xffb56b, 2.75);
    this.sunLight.position.set(160, 55, 130);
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

    this.hemiLight = new THREE.HemisphereLight(0xff9966, 0x261224, 0.78);
    this.scene.add(this.hemiLight);

    this.celestial = new CelestialBodiesRenderer(this.scene, assetLoader);
    this.rocketBuilder = new RocketMeshBuilder(assetLoader);
    this.rocketVisuals = new Map();

    // Camera spherical orbit state around active rocket's CoM
    this.camDistance = 24;
    this.minDistance = 5;
    this.maxDistance = 680000;
    this.camAzimuth = 0.16;
    this.camElevation = 0.22;
    this.showComGizmo = false;

    // Universal horizon-lock camera frame quaternion (spins ground horizontal on reentry for ALL planets)
    this._cameraFrameQuat = new THREE.Quaternion();
    this._targetFrameQuat = new THREE.Quaternion();
    this._basisMat = new THREE.Matrix4();
    this._vecRight = new THREE.Vector3();
    this._vecUp = new THREE.Vector3();
    this._vecBack = new THREE.Vector3();
    this._vecRef = new THREE.Vector3();
    this._camLocal = new THREE.Vector3();
    this._camUpVec = new THREE.Vector3();
    this._lastRealSec = null;
    this._lastActiveId = null;

    this.floatingOrigin = { x: 0, y: EARTH.radius, z: 0 };
    this._skyColorDay = new THREE.Color(0x9e3f28);
    this._skyColorMid = new THREE.Color(0x2c1224);
    this._skyColorSpace = new THREE.Color(0x07040a);
    this._bgColor = new THREE.Color();

    this._bindCameraInput();
    this._handleResize = () => this.resize();
    window.addEventListener('resize', this._handleResize);
  }

  _bindCameraInput() {
    const dom = this.renderer.domElement;
    let dragging = false;
    let downBtn = -1;
    let downX = 0;
    let downY = 0;
    let lastX = 0;
    let lastY = 0;

    dom.addEventListener('pointerdown', (e) => {
      if (e.button === 0 || e.button === 2) {
        dragging = true;
        downBtn = e.button;
        downX = e.clientX;
        downY = e.clientY;
        lastX = e.clientX;
        lastY = e.clientY;
      }
    });
    window.addEventListener('pointerup', (e) => {
      if (dragging && downBtn === 2 && e.target === dom) {
        const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
        if (moved < 5) {
          this._handleRightClick(e);
        }
      }
      dragging = false;
      downBtn = -1;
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

  _handleRightClick(e) {
    if (!this.onRocketRightClick) return;
    const active = this.entityManager.getActive();
    if (!active) return;
    const vis = this.rocketVisuals.get(active.id);
    if (!vis) return;

    const rect = this.renderer.domElement.getBoundingClientRect();
    this._ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this._ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this._raycaster.setFromCamera(this._ndc, this.camera);

    const hits = this._raycaster.intersectObject(vis.root, true);
    if (hits.length > 0) {
      const hitObj = hits[0].object;
      this.onRocketRightClick(e.clientX, e.clientY, {
        entity: active,
        partUid: hitObj.userData?.partUid || null,
        partId: hitObj.userData?.partId || null,
        gx: hitObj.userData?.gx || 0,
        yBottom: hitObj.userData?.yBottom || 0,
        dockGroupId: hitObj.userData?.dockGroupId || null,
      });
    }
  }

  zoomBy(factor) {
    this.camDistance = Math.max(
      this.minDistance,
      Math.min(this.maxDistance, this.camDistance * factor)
    );
  }

  resetCamera() {
    this.camDistance = 24;
    this.camAzimuth = 0.16;
    this.camElevation = 0.22;
  }

  resize() {
    const w = this.container.clientWidth;
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  _updateCameraFrame(active, realTimeSec) {
    const dt =
      this._lastRealSec === null
        ? 0
        : Math.min(0.1, Math.max(0.001, realTimeSec - this._lastRealSec));
    this._lastRealSec = realTimeSec;

    const prox = active?.proximity;
    // Engage horizon-lock surface frame whenever inside any planet's reentry/landing zone
    // (disengage smoothly when zoomed way out past 150 km so solar-system view stays upright)
    const engageSurfaceFrame =
      Boolean(prox && prox.surfaceMode && this.camDistance < 90000);

    if (engageSurfaceFrame) {
      this._vecUp.set(prox.localUp.x, prox.localUp.y, prox.localUp.z).normalize();
      if (Math.abs(this._vecUp.z) < 0.94) {
        this._vecRef.set(0, 0, 1);
      } else {
        this._vecRef.set(1, 0, 0);
      }
      this._vecRight.crossVectors(this._vecUp, this._vecRef).normalize();
      this._vecBack.crossVectors(this._vecRight, this._vecUp).normalize();
      this._basisMat.makeBasis(this._vecRight, this._vecUp, this._vecBack);
      this._targetFrameQuat.setFromRotationMatrix(this._basisMat);
    } else {
      this._targetFrameQuat.identity();
    }

    const activeChanged = (active?.id || null) !== this._lastActiveId;
    this._lastActiveId = active?.id || null;

    if (dt === 0 || activeChanged) {
      this._cameraFrameQuat.copy(this._targetFrameQuat);
    } else {
      // Snappy slerp (~0.45s spin) so reentry immediately aligns ground horizontal
      const alpha = 1 - Math.exp(-5.8 * dt);
      this._cameraFrameQuat.slerp(this._targetFrameQuat, alpha);
    }
  }

  _syncRocketVisuals(timeSec) {
    const activeEntities = new Set();

    for (const ent of this.entityManager.getAll()) {
      activeEntities.add(ent.id);
      let vis = this.rocketVisuals.get(ent.id);
      if (vis && ent.visualDirty) {
        this.scene.remove(vis.root);
        this.rocketVisuals.delete(ent.id);
        vis = null;
        ent.visualDirty = false;
      }
      if (!vis) {
        vis = this.rocketBuilder.buildRocketGroup(ent.analysis);
        this.scene.add(vis.root);
        this.rocketVisuals.set(ent.id, vis);
        ent.visualDirty = false;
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
    const earth = getEarthState(simTime);
    let targetX = earth.x;
    let targetY = earth.y + EARTH.radius + 6;
    let targetZ = earth.z;

    if (active) {
      const comOffset = active.comY || active.totalHeight * 0.5;
      const q = active.quat;
      const upX = 2 * (q.x * q.y - q.w * q.z);
      const upY = 1 - 2 * (q.x * q.x + q.z * q.z);
      const upZ = 2 * (q.y * q.z + q.w * q.x);
      targetX = active.pos.x + upX * comOffset;
      targetY = active.pos.y + upY * comOffset;
      targetZ = active.pos.z + upZ * comOffset;
    }

    this.floatingOrigin.x = targetX;
    this.floatingOrigin.y = targetY;
    this.floatingOrigin.z = targetZ;

    this._updateCameraFrame(active, realTimeSec);

    const cosEl = Math.cos(this.camElevation);
    this._camLocal.set(
      this.camDistance * cosEl * Math.sin(this.camAzimuth),
      this.camDistance * Math.sin(this.camElevation),
      this.camDistance * cosEl * Math.cos(this.camAzimuth)
    );
    this._camLocal.applyQuaternion(this._cameraFrameQuat);

    this._camUpVec.set(0, 1, 0).applyQuaternion(this._cameraFrameQuat);

    this.camera.position.copy(this._camLocal);
    this.camera.up.copy(this._camUpVec);
    this.camera.lookAt(0, 0, 0);

    const desiredNear = Math.max(0.3, Math.min(200, this.camDistance * 0.008));
    if (Math.abs(this.camera.near - desiredNear) > desiredNear * 0.15) {
      this.camera.near = desiredNear;
      this.camera.updateProjectionMatrix();
    }

    const worldCamPos = {
      x: this.floatingOrigin.x + this._camLocal.x,
      y: this.floatingOrigin.y + this._camLocal.y,
      z: this.floatingOrigin.z + this._camLocal.z,
    };

    // Determine nearest body atmosphere for sky dome & clear color
    let skyInfo = { pressureRatio: 0, localUp: { x: 0, y: 1, z: 0 }, atmosphere: null };
    const prox = active?.proximity;
    if (prox && prox.body.hasAtmosphere) {
      const camDx = worldCamPos.x - prox.bodyCenter.x;
      const camDy = worldCamPos.y - prox.bodyCenter.y;
      const camDz = worldCamPos.z - prox.bodyCenter.z;
      const camDist = Math.hypot(camDx, camDy, camDz);
      const camAlt = Math.max(0, camDist - prox.body.radius);
      const atmo = prox.body.getAtmosphereAtAltitude(camAlt);
      const inv = camDist > 1 ? 1 / camDist : 1;
      skyInfo = {
        pressureRatio: atmo.pressureRatio,
        localUp: { x: camDx * inv, y: camDy * inv, z: camDz * inv },
        atmosphere: prox.body.atmosphere,
      };
    }

    const p = skyInfo.pressureRatio;
    if (p > 0.35) {
      const t = (p - 0.35) / 0.65;
      this._bgColor.copy(this._skyColorMid).lerp(this._skyColorDay, t);
    } else {
      const t = p / 0.35;
      this._bgColor.copy(this._skyColorSpace).lerp(this._skyColorMid, t);
    }
    this.renderer.setClearColor(this._bgColor, 1);

    this.sunLight.position.set(150, 50, 120);
    this.sunLight.target.position.set(0, 0, 0);

    this.celestial.update(worldCamPos, this.floatingOrigin, simTime, skyInfo);
    this._syncRocketVisuals(realTimeSec);

    this.renderer.render(this.scene, this.camera);
  }
}
