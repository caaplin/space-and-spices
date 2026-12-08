import { EARTH, TIME_WARP_LEVELS } from '../config/constants.js';

function fmtDist(m) {
  if (!Number.isFinite(m)) return 'ESCAPE';
  if (Math.abs(m) >= 1000) return `${(m / 1000).toFixed(2)} km`;
  return `${Math.round(m)} m`;
}

export class HudController {
  constructor({
    entityManager,
    physicsEngine,
    sceneRenderer,
    orbitalMap,
    onModeChange,
  }) {
    this.entityManager = entityManager;
    this.physics = physicsEngine;
    this.sceneRenderer = sceneRenderer;
    this.orbitalMap = orbitalMap;
    this.onModeChange = onModeChange;

    this.els = {
      modeBtns: document.querySelectorAll('[data-mode-btn]'),
      warpBtns: document.querySelectorAll('[data-warp]'),
      chunkStats: document.getElementById('hud-chunk-stats'),
      simClock: document.getElementById('hud-sim-clock'),
      entityList: document.getElementById('hud-entity-list'),
      entityCount: document.getElementById('hud-entity-count'),
      fuelList: document.getElementById('hud-fuel-list'),
      drainMode: document.getElementById('hud-drain-mode'),
      comReadout: document.getElementById('hud-com-readout'),
      comToggle: document.getElementById('hud-com-toggle'),
      probeStatus: document.getElementById('hud-probe-status'),
      alertBanner: document.getElementById('hud-alert-banner'),
      teleAlt: document.getElementById('tele-alt'),
      teleSpeed: document.getElementById('tele-speed'),
      teleAp: document.getElementById('tele-ap'),
      telePe: document.getElementById('tele-pe'),
      teleTwr: document.getElementById('tele-twr'),
      teleBody: document.getElementById('tele-body'),
      teleAtmo: document.getElementById('tele-atmo'),
      teleMass: document.getElementById('tele-mass'),
      engineBtn: document.getElementById('ctrl-engine-btn'),
      sasBtn: document.getElementById('ctrl-sas-btn'),
      throttleSlider: document.getElementById('ctrl-throttle'),
      throttleVal: document.getElementById('ctrl-throttle-val'),
      zoomInBtn: document.getElementById('cam-zoom-in'),
      zoomOutBtn: document.getElementById('cam-zoom-out'),
      zoomResetBtn: document.getElementById('cam-zoom-reset'),
      mapFocusBtns: document.querySelectorAll('[data-map-focus]'),
      mapZoomIn: document.getElementById('map-zoom-in'),
      mapZoomOut: document.getElementById('map-zoom-out'),
      miniMapWrap: document.getElementById('mini-map-wrap'),
      wasdKeys: {
        w: document.getElementById('key-w'),
        a: document.getElementById('key-a'),
        s: document.getElementById('key-s'),
        d: document.getElementById('key-d'),
        q: document.getElementById('key-q'),
        e: document.getElementById('key-e'),
      },
    };

    this._bindEvents();
    this.entityManager.onChange(() => this.renderEntityList());
    this.renderEntityList();
  }

  _bindEvents() {
    this.els.modeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.onModeChange(btn.dataset.modeBtn);
      });
    });

    this.els.warpBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const w = Number(btn.dataset.warp);
        this.physics.setTimeWarp(w);
        this._syncWarpButtons();
      });
    });

    this.els.drainMode.addEventListener('change', (e) => {
      const active = this.entityManager.getActive();
      if (active) {
        active.fuelSystem.setDrainMode(e.target.value);
      }
    });

    this.els.comToggle.addEventListener('change', (e) => {
      this.sceneRenderer.showComGizmo = e.target.checked;
    });

    this.els.engineBtn.addEventListener('click', () => {
      const active = this.entityManager.getActive();
      if (active) active.toggleEngine();
    });

    this.els.sasBtn.addEventListener('click', () => {
      const active = this.entityManager.getActive();
      if (active) active.toggleSAS();
    });

    this.els.throttleSlider.addEventListener('input', (e) => {
      const active = this.entityManager.getActive();
      if (active) {
        active.setThrottle(Number(e.target.value) / 100);
      }
    });

    this.els.zoomInBtn.addEventListener('click', () => this.sceneRenderer.zoomBy(0.68));
    this.els.zoomOutBtn.addEventListener('click', () => this.sceneRenderer.zoomBy(1.45));
    this.els.zoomResetBtn.addEventListener('click', () => this.sceneRenderer.resetCamera());

    this.els.mapFocusBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.orbitalMap.setFocus(btn.dataset.mapFocus);
      });
    });
    this.els.mapZoomIn.addEventListener('click', () => this.orbitalMap.zoomBy(1.5));
    this.els.mapZoomOut.addEventListener('click', () => this.orbitalMap.zoomBy(0.66));

    this.els.miniMapWrap.addEventListener('click', () => {
      this.onModeChange('map');
    });
  }

  _syncWarpButtons() {
    this.els.warpBtns.forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.warp) === this.physics.timeWarp);
    });
  }

  setModeUI(mode) {
    this.els.modeBtns.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.modeBtn === mode);
    });
  }

  renderEntityList() {
    const all = this.entityManager.getAll();
    const activeId = this.entityManager.activeId;
    this.els.entityCount.textContent = String(all.length);
    this.els.entityList.innerHTML = '';

    for (const ent of all) {
      const row = document.createElement('div');
      row.className = `entity-row ${ent.id === activeId ? 'active' : ''}`;
      const fuelPct =
        ent.fuelSystem.totalFuelMax > 0
          ? Math.round((ent.fuelSystem.fuelRemaining / ent.fuelSystem.totalFuelMax) * 100)
          : 0;
      const stateTag = ent.crashed
        ? 'CRASHED'
        : ent.landed
        ? `ON ${ent.landedBody?.toUpperCase() || 'EARTH'}`
        : ent.orbit?.inMoonSOI
        ? 'MOON SOI'
        : (ent.altitudeEarth || 0) > EARTH.atmosphereHeight
        ? 'SPACE'
        : 'ASCENT';

      row.innerHTML = `
        <div class="entity-row-main">
          <div class="entity-title">
            <span class="dot ${ent.hasProbe ? 'ok' : 'err'}"></span>
            <span>${ent.name}</span>
          </div>
          <div class="entity-sub">${stateTag} · Fuel ${fuelPct}% · ${fmtDist(ent.altitudeEarth || 0)}</div>
        </div>
        <button class="icon-btn danger" title="Recover / Remove">✕</button>
      `;

      row.querySelector('.entity-row-main').addEventListener('click', () => {
        this.entityManager.setActive(ent.id);
        this.renderEntityList();
      });
      row.querySelector('.icon-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        this.entityManager.removeEntity(ent.id);
      });

      this.els.entityList.appendChild(row);
    }
  }

  update(activeKeys) {
    // Clock & chunk stats
    const t = Math.floor(this.physics.simTime);
    const mins = String(Math.floor(t / 60)).padStart(2, '0');
    const secs = String(t % 60).padStart(2, '0');
    this.els.simClock.textContent = `T+${mins}:${secs}`;

    const st = this.sceneRenderer.celestial.stats;
    this.els.chunkStats.textContent = `Chunks E:${st.earthChunks} · M:${st.moonChunks} · S:${st.starSectors}`;

    const ent = this.entityManager.getActive();
    if (!ent) {
      this.els.probeStatus.className = 'pill err';
      this.els.probeStatus.textContent = 'NO ACTIVE ROCKET';
      return;
    }

    // Probe status & alert banner
    if (ent.hasProbe) {
      this.els.probeStatus.className = 'pill ok';
      this.els.probeStatus.textContent = 'PROBE ONLINE';
    } else {
      this.els.probeStatus.className = 'pill err';
      this.els.probeStatus.textContent = 'NO PROBE — UNCONTROLLABLE';
    }

    if (ent.lastControlAlert) {
      this.els.alertBanner.textContent = ent.lastControlAlert;
      this.els.alertBanner.classList.add('visible');
    } else if (!ent.hasProbe) {
      this.els.alertBanner.textContent =
        'NO PROBE CORE INSTALLED: WASD & Engine Ignition Disabled';
      this.els.alertBanner.classList.add('visible');
    } else {
      this.els.alertBanner.classList.remove('visible');
    }

    // Telemetry
    const alt = ent.orbit?.inMoonSOI ? ent.altitudeMoon : ent.altitudeEarth || 0;
    const speed = ent.orbit ? ent.orbit.speed : 0;
    const twr = ent.wetMass > 0 ? ent.currentThrust / (ent.wetMass * 9.81) : 0;

    this.els.teleAlt.textContent = fmtDist(alt);
    this.els.teleSpeed.textContent = `${speed.toFixed(1)} m/s`;
    this.els.teleAp.textContent = fmtDist(ent.orbit?.apoapsisAlt ?? 0);
    this.els.telePe.textContent = fmtDist(ent.orbit?.periapsisAlt ?? 0);
    this.els.teleTwr.textContent = twr.toFixed(2);
    this.els.teleBody.textContent = ent.orbit?.referenceBody || 'Earth';
    this.els.teleAtmo.textContent = `${Math.round(ent.currentPressure * 100)}%`;
    this.els.teleMass.textContent = `${Math.round(ent.wetMass).toLocaleString()} kg`;

    // Engine & Controls
    this.els.engineBtn.textContent = ent.engineOn ? 'ENGINE: ON' : 'ENGINE: OFF';
    this.els.engineBtn.classList.toggle('firing', ent.engineOn);
    this.els.engineBtn.disabled = !ent.hasProbe || ent.crashed;

    this.els.sasBtn.textContent = ent.sasEnabled ? 'SAS: ON' : 'SAS: OFF';
    this.els.sasBtn.classList.toggle('active', ent.sasEnabled && ent.hasProbe);
    this.els.sasBtn.disabled = !ent.hasProbe;

    const thrPct = Math.round(ent.throttle * 100);
    this.els.throttleSlider.value = String(thrPct);
    this.els.throttleSlider.disabled = !ent.hasProbe;
    this.els.throttleVal.textContent = `${thrPct}%`;

    // WASD visualizer
    for (const [k, el] of Object.entries(this.els.wasdKeys)) {
      if (el) el.classList.toggle('pressed', Boolean(activeKeys[k]) && ent.hasProbe);
    }

    // Smart Fuel Manifest
    this.els.drainMode.value = ent.fuelSystem.drainMode;
    this.els.comReadout.textContent = `CoM Y: ${ent.comY.toFixed(2)}m · MoI: ${Math.round(ent.fuelSystem.momentOfInertia).toLocaleString()} kg·m²`;

    const tanks = ent.fuelSystem.getTankStates();
    if (tanks.length === 0) {
      this.els.fuelList.innerHTML = '<div class="muted-note">No fuel tanks installed</div>';
    } else {
      // Display top-to-bottom visually
      const ordered = [...tanks].reverse();
      this.els.fuelList.innerHTML = ordered
        .map(
          (t) => `
        <div class="tank-row">
          <div class="tank-row-top">
            <span>${t.name}</span>
            <span>${t.fuel.toFixed(0)} / ${t.maxFuel}u</span>
          </div>
          <div class="tank-bar-bg">
            <div class="tank-bar-fill" style="width:${t.pct.toFixed(1)}%"></div>
          </div>
        </div>`
        )
        .join('');
    }
  }
}
