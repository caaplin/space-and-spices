import { BlueprintEditor } from './blueprint/BlueprintEditor.js';
import { createPresetBlueprints } from './blueprint/Blueprint.js';
import { EntityManager } from './entities/EntityManager.js';
import { PhysicsEngine } from './physics/PhysicsEngine.js';
import { AssetLoader } from './render/AssetLoader.js';
import { OrbitalMapRenderer } from './render/OrbitalMapRenderer.js';
import { SceneRenderer } from './render/SceneRenderer.js';
import { HudController } from './ui/HudController.js';

class SpaceFlightApp {
  constructor() {
    this.mode = 'flight'; // 'flight' | 'map' | 'blueprint'
    this.keys = {};
    this._lastTime = performance.now();
    this._hudListTimer = 0;

    this.assetLoader = new AssetLoader();
    this.entityManager = new EntityManager();
    this.physics = new PhysicsEngine(this.entityManager);

    this.flightViewEl = document.getElementById('flight-view');
    this.mapViewEl = document.getElementById('map-view');
    this.blueprintViewEl = document.getElementById('blueprint-view');
    this.loadingOverlay = document.getElementById('loading-overlay');
  }

  async init() {
    await this.assetLoader.preloadAll();

    this.sceneRenderer = new SceneRenderer(
      document.getElementById('three-host'),
      this.assetLoader,
      this.entityManager,
      {
        onRocketRightClick: (cx, cy, hitInfo) => {
          this.hud?.openRocketContextMenu(cx, cy, hitInfo);
        },
      }
    );

    this.fullMap = new OrbitalMapRenderer(
      document.getElementById('orbital-map-canvas'),
      this.entityManager,
      {
        isMini: false,
        onNavChange: () => this.hud?.syncMapNavUI(),
        onWarpRequest: (snap) => {
          this.physics.setWarpTarget({
            targetTime: snap.targetTime,
            label: snap.label,
            x: snap.x,
            y: snap.y,
            z: snap.z,
          });
        },
      }
    );
    this.miniMap = new OrbitalMapRenderer(
      document.getElementById('mini-map-canvas'),
      this.entityManager,
      { isMini: true }
    );

    this.blueprintEditor = new BlueprintEditor(
      this.blueprintViewEl,
      this.assetLoader,
      {
        onLaunch: (bp) => {
          this.entityManager.spawnRocket(bp, this.physics.simTime);
          this.setMode('flight');
          this.sceneRenderer.resetCamera();
        },
      }
    );

    this.hud = new HudController({
      entityManager: this.entityManager,
      physicsEngine: this.physics,
      sceneRenderer: this.sceneRenderer,
      orbitalMap: this.fullMap,
      onModeChange: (m) => this.setMode(m),
    });

    // Spawn initial Orbiter Mk1 on the Earth Launchpad so user can launch immediately or customize
    const initialPresets = createPresetBlueprints();
    this.entityManager.spawnRocket(initialPresets[0], 0, 'Orbiter Mk1');

    this._bindKeyboard();
    this.setMode('flight');

    if (this.loadingOverlay) {
      this.loadingOverlay.classList.add('hidden');
    }

    requestAnimationFrame((t) => this._loop(t));
  }

  setMode(nextMode) {
    this.mode = nextMode;
    this.flightViewEl.classList.toggle('hidden', nextMode !== 'flight');
    this.mapViewEl.classList.toggle('hidden', nextMode !== 'map');
    this.blueprintViewEl.classList.toggle('hidden', nextMode !== 'blueprint');
    this.hud.setModeUI(nextMode);

    if (nextMode === 'flight') {
      this.sceneRenderer.resize();
    } else if (nextMode === 'blueprint') {
      this.blueprintEditor.refresh();
    }
  }

  _isTextInputFocused() {
    const tag = document.activeElement?.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  _bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (this._isTextInputFocused()) return;
      const k = e.key.toLowerCase();
      this.keys[k] = true;

      if (e.code === 'Space') {
        e.preventDefault();
        const active = this.entityManager.getActive();
        if (active) active.toggleEngine();
      } else if (k === 'm') {
        this.setMode(this.mode === 'map' ? 'flight' : 'map');
      } else if (k === 'b') {
        this.setMode(this.mode === 'blueprint' ? 'flight' : 'blueprint');
      } else if (k === 't') {
        const active = this.entityManager.getActive();
        if (active) active.toggleSAS();
      } else if (k === 'g') {
        const active = this.entityManager.getActive();
        if (active) active.toggleGear();
      } else if (k === 'z') {
        const active = this.entityManager.getActive();
        if (active) active.setThrottle(1.0);
      } else if (k === 'x') {
        const active = this.entityManager.getActive();
        if (active) {
          active.setThrottle(0.0);
          active.setEngineEnabled(false);
        }
      } else if (k === '[') {
        this.entityManager.cycleActive(-1);
        this.hud.renderEntityList();
      } else if (k === ']') {
        this.entityManager.cycleActive(1);
        this.hud.renderEntityList();
      } else if (k === '=' || k === '+') {
        if (this.mode === 'map') this.fullMap.zoomBy(1.35);
        else this.sceneRenderer.zoomBy(0.75);
      } else if (k === '-' || k === '_') {
        if (this.mode === 'map') this.fullMap.zoomBy(0.74);
        else this.sceneRenderer.zoomBy(1.35);
      }
    });

    window.addEventListener('keyup', (e) => {
      const k = e.key.toLowerCase();
      this.keys[k] = false;
    });
  }

  _applyFlightControls(dt) {
    const active = this.entityManager.getActive();
    if (!active) return;

    const pitch = (this.keys['s'] ? 1 : 0) - (this.keys['w'] ? 1 : 0);
    const yaw = (this.keys['a'] ? 1 : 0) - (this.keys['d'] ? 1 : 0);
    const roll = (this.keys['q'] ? 1 : 0) - (this.keys['e'] ? 1 : 0);

    active.setControlInputs(pitch, yaw, roll);

    if (this.keys['shift']) {
      active.setThrottle(active.throttle + 0.55 * dt);
    }
    if (this.keys['control']) {
      active.setThrottle(active.throttle - 0.55 * dt);
    }
  }

  _loop(nowMs) {
    const dt = Math.min(0.05, (nowMs - this._lastTime) / 1000);
    this._lastTime = nowMs;
    const realSec = nowMs / 1000;

    // Pause physics while designing in Blueprint Builder? Keep space running OR run gently; running always keeps multi-rocket orbital physics alive!
    this._applyFlightControls(dt);
    this.physics.step(dt);

    if (this.mode === 'flight') {
      this.sceneRenderer.render(this.physics.simTime, realSec);
      this.miniMap.render(this.physics.simTime, realSec);
    } else if (this.mode === 'map') {
      this.fullMap.render(this.physics.simTime, realSec);
    } else if (this.mode === 'blueprint') {
      this.blueprintEditor.renderPreview(dt);
    }

    this.hud.update(this.keys, realSec);
    this._hudListTimer += dt;
    if (this._hudListTimer > 0.5) {
      this._hudListTimer = 0;
      this.hud.renderEntityList();
    }

    requestAnimationFrame((t) => this._loop(t));
  }
}

const app = new SpaceFlightApp();
app.init();
