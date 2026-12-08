import { EARTH } from '../config/constants.js';
import { computeNavigationPlan } from '../physics/Navigation.js';

function fmtDist(m) {
  if (!Number.isFinite(m)) return 'ESC';
  if (Math.abs(m) >= 1000) return `${(m / 1000).toFixed(1)} km`;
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
    this._lastNavCheck = -1;
    this._cachedNav = null;

    this.els = {
      modeBtns: document.querySelectorAll('[data-mode-btn]'),
      warpBtns: document.querySelectorAll('[data-warp]'),
      simClock: document.getElementById('hud-sim-clock'),
      vesselsBtn: document.getElementById('hud-vessels-btn'),
      vesselsDrawer: document.getElementById('hud-vessels-drawer'),
      entityList: document.getElementById('hud-entity-list'),
      entityCount: document.getElementById('hud-entity-count'),
      fuelList: document.getElementById('hud-fuel-list'),
      drainMode: document.getElementById('hud-drain-mode'),
      navPill: document.getElementById('hud-nav-pill'),
      reentryPill: document.getElementById('hud-reentry-pill'),
      alertBanner: document.getElementById('hud-alert-banner'),
      teleAlt: document.getElementById('tele-alt'),
      teleSpeed: document.getElementById('tele-speed'),
      teleFuel: document.getElementById('tele-fuel'),
      teleOrbit: document.getElementById('tele-orbit'),
      engineBtn: document.getElementById('ctrl-engine-btn'),
      throttleSlider: document.getElementById('ctrl-throttle'),
      throttleVal: document.getElementById('ctrl-throttle-val'),
      zoomInBtn: document.getElementById('cam-zoom-in'),
      zoomOutBtn: document.getElementById('cam-zoom-out'),
      mapFocusBtns: document.querySelectorAll('[data-map-focus]'),
      mapZoomIn: document.getElementById('map-zoom-in'),
      mapZoomOut: document.getElementById('map-zoom-out'),
      mapClearNav: document.getElementById('map-clear-nav'),
      mapNavHint: document.getElementById('map-nav-hint'),
      miniMapWrap: document.getElementById('mini-map-wrap'),
      wasdKeys: {
        w: document.getElementById('key-w'),
        a: document.getElementById('key-a'),
        s: document.getElementById('key-s'),
        d: document.getElementById('key-d'),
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
        this.physics.setTimeWarp(Number(btn.dataset.warp));
        this._syncWarpButtons();
      });
    });

    this.els.vesselsBtn.addEventListener('click', () => {
      this.els.vesselsDrawer.classList.toggle('hidden');
      this.els.vesselsBtn.classList.toggle(
        'active',
        !this.els.vesselsDrawer.classList.contains('hidden')
      );
    });

    this.els.drainMode.addEventListener('change', (e) => {
      const active = this.entityManager.getActive();
      if (active) active.fuelSystem.setDrainMode(e.target.value);
    });

    this.els.engineBtn.addEventListener('click', () => {
      const active = this.entityManager.getActive();
      if (active) active.toggleEngine();
    });

    this.els.throttleSlider.addEventListener('input', (e) => {
      const active = this.entityManager.getActive();
      if (active) active.setThrottle(Number(e.target.value) / 100);
    });

    this.els.zoomInBtn.addEventListener('click', () => this.sceneRenderer.zoomBy(0.68));
    this.els.zoomOutBtn.addEventListener('click', () => this.sceneRenderer.zoomBy(1.45));

    this.els.mapFocusBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.orbitalMap.setFocus(btn.dataset.mapFocus);
      });
    });
    this.els.mapZoomIn.addEventListener('click', () => this.orbitalMap.zoomBy(1.5));
    this.els.mapZoomOut.addEventListener('click', () => this.orbitalMap.zoomBy(0.66));
    this.els.mapClearNav.addEventListener('click', () => {
      const active = this.entityManager.getActive();
      if (active) {
        active.navTarget = null;
        this.syncMapNavUI();
      }
    });

    this.els.miniMapWrap.addEventListener('click', () => {
      this.onModeChange('map');
    });
  }

  syncMapNavUI() {
    const active = this.entityManager.getActive();
    const target = active?.navTarget;
    this.els.mapClearNav.classList.toggle('hidden', !target);
    this.els.mapNavHint.textContent = target
      ? `Target: ${target} · Follow dotted path at BURN node`
      : 'Click Moon or Earth to navigate';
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
    if (mode !== 'flight') {
      this.els.vesselsDrawer.classList.add('hidden');
      this.els.vesselsBtn.classList.remove('active');
    }
    this.syncMapNavUI();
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
        ? 'ORBIT'
        : 'ASCENT';

      row.innerHTML = `
        <div class="entity-row-main">
          <div class="entity-title">
            <span class="dot ${ent.hasProbe ? 'ok' : 'err'}"></span>
            <span>${ent.name}</span>
          </div>
          <div class="entity-sub">${stateTag} · ${fuelPct}% fuel · ${fmtDist(ent.altitudeEarth || 0)}</div>
        </div>
        <button class="icon-btn danger" title="Recover">✕</button>
      `;

      row.querySelector('.entity-row-main').addEventListener('click', () => {
        this.entityManager.setActive(ent.id);
        this.renderEntityList();
        this.syncMapNavUI();
      });
      row.querySelector('.icon-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        this.entityManager.removeEntity(ent.id);
      });

      this.els.entityList.appendChild(row);
    }
  }

  update(activeKeys, realTimeSec = 0) {
    const t = Math.floor(this.physics.simTime);
    const mins = String(Math.floor(t / 60)).padStart(2, '0');
    const secs = String(t % 60).padStart(2, '0');
    this.els.simClock.textContent = `T+${mins}:${secs}`;

    const ent = this.entityManager.getActive();
    if (!ent) return;

    // Alert banner (only shown on missing probe / crash / error)
    if (ent.lastControlAlert) {
      this.els.alertBanner.textContent = ent.lastControlAlert;
      this.els.alertBanner.classList.add('visible');
    } else if (!ent.hasProbe) {
      this.els.alertBanner.textContent = 'NO PROBE CORE — UNCONTROLLABLE';
      this.els.alertBanner.classList.add('visible');
    } else {
      this.els.alertBanner.classList.remove('visible');
    }

    // Reentry pill (only during reentry / lunar landing descent)
    const isReentry = Boolean(ent.proximity?.isReentry && !ent.landed && !ent.crashed);
    this.els.reentryPill.classList.toggle('hidden', !isReentry);
    if (isReentry) {
      this.els.reentryPill.textContent =
        ent.proximity.bodyName === 'Moon' ? 'LUNAR DESCENT' : 'REENTRY';
    }

    // Navigation guidance pill (only when a target planet is selected)
    if (ent.navTarget) {
      if (realTimeSec - this._lastNavCheck > 0.25) {
        this._lastNavCheck = realTimeSec;
        this._cachedNav = computeNavigationPlan(
          ent,
          ent.navTarget,
          this.physics.simTime
        );
      }
      if (this._cachedNav) {
        this.els.navPill.classList.remove('hidden');
        this.els.navPill.classList.toggle(
          'burn-now',
          this._cachedNav.status === 'BURN_NOW'
        );
        this.els.navPill.textContent = `NAV → ${ent.navTarget.toUpperCase()} · ${this._cachedNav.summary}`;
      } else {
        this.els.navPill.classList.add('hidden');
      }
    } else {
      this.els.navPill.classList.add('hidden');
    }

    // Minimal Bottom Telemetry Strip: ALT, SPEED, FUEL %, ORBIT (Ap / Pe)
    const alt = ent.orbit?.inMoonSOI ? ent.altitudeMoon : ent.altitudeEarth || 0;
    const speed = ent.orbit ? ent.orbit.speed : 0;
    const fuelPct =
      ent.fuelSystem.totalFuelMax > 0
        ? Math.round((ent.fuelSystem.fuelRemaining / ent.fuelSystem.totalFuelMax) * 100)
        : 0;

    this.els.teleAlt.textContent = fmtDist(alt);
    this.els.teleSpeed.textContent = `${Math.round(speed)} m/s`;
    this.els.teleFuel.textContent = `${fuelPct}%`;
    if (ent.landed) {
      this.els.teleOrbit.textContent = `ON ${ent.landedBody?.toUpperCase() || 'PAD'}`;
    } else if (ent.orbit?.isEscape) {
      this.els.teleOrbit.textContent = `ESC (${fmtDist(ent.orbit.periapsisAlt)} Pe)`;
    } else {
      this.els.teleOrbit.textContent = `${fmtDist(ent.orbit?.apoapsisAlt ?? 0)} / ${fmtDist(ent.orbit?.periapsisAlt ?? 0)}`;
    }

    // Engine & Throttle
    this.els.engineBtn.textContent = ent.engineOn ? 'CUTOFF' : 'IGNITE';
    this.els.engineBtn.classList.toggle('firing', ent.engineOn);
    this.els.engineBtn.disabled = !ent.hasProbe || ent.crashed;

    const thrPct = Math.round(ent.throttle * 100);
    this.els.throttleSlider.value = String(thrPct);
    this.els.throttleSlider.disabled = !ent.hasProbe;
    this.els.throttleVal.textContent = `${thrPct}%`;

    // WASD indicator
    for (const [k, el] of Object.entries(this.els.wasdKeys)) {
      if (el) el.classList.toggle('pressed', Boolean(activeKeys[k]) && ent.hasProbe);
    }

    // Populate tank bars only when drawer is open
    if (!this.els.vesselsDrawer.classList.contains('hidden')) {
      this.els.drainMode.value = ent.fuelSystem.drainMode;
      const tanks = [...ent.fuelSystem.getTankStates()].reverse();
      this.els.fuelList.innerHTML =
        tanks.length === 0
          ? '<div class="muted-note">No fuel tanks</div>'
          : tanks
              .map(
                (tk) => `
          <div class="tank-row">
            <div class="tank-row-top">
              <span>${tk.name}</span>
              <span>${tk.fuel.toFixed(0)} / ${tk.maxFuel}u</span>
            </div>
            <div class="tank-bar-bg">
              <div class="tank-bar-fill" style="width:${tk.pct.toFixed(1)}%"></div>
            </div>
          </div>`
              )
              .join('');
    }
  }
}
