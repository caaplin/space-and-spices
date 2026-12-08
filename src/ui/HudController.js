import { EARTH } from '../config/constants.js';
import { ACHIEVEMENT_DEFS } from '../entities/EntityManager.js';
import { computeNavigationPlan } from '../physics/Navigation.js';

function fmtDist(m) {
  if (!Number.isFinite(m)) return 'ESC';
  if (Math.abs(m) >= 1000000) return `${(m / 1000000).toFixed(2)} Mm`;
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
    this._toastTimer = null;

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
      achList: document.getElementById('hud-ach-list'),
      achCount: document.getElementById('hud-ach-count'),
      achToast: document.getElementById('hud-achievement-toast'),
      achToastTitle: document.getElementById('ach-toast-title'),
      achToastDesc: document.getElementById('ach-toast-desc'),
      warpPill: document.getElementById('hud-warp-pill'),
      warpText: document.getElementById('hud-warp-text'),
      cancelWarpBtn: document.getElementById('hud-cancel-warp'),
      navPill: document.getElementById('hud-nav-pill'),
      reentryPill: document.getElementById('hud-reentry-pill'),
      alertBanner: document.getElementById('hud-alert-banner'),
      teleAlt: document.getElementById('tele-alt'),
      teleSpeed: document.getElementById('tele-speed'),
      teleFuel: document.getElementById('tele-fuel'),
      teleOrbit: document.getElementById('tele-orbit'),
      engineBtn: document.getElementById('ctrl-engine-btn'),
      gearBtn: document.getElementById('ctrl-gear-btn'),
      detachBtn: document.getElementById('ctrl-detach-btn'),
      rocketCtxMenu: document.getElementById('rocket-context-menu'),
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
    this.entityManager.onAchievement((def) => this.showAchievementToast(def));
    this.renderEntityList();
    this.renderAchievements();
  }

  _bindEvents() {
    this.els.modeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.onModeChange(btn.dataset.modeBtn);
      });
    });

    this.els.warpBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.physics.clearWarpTarget();
        this.physics.setTimeWarp(Number(btn.dataset.warp));
        this._syncWarpButtons();
      });
    });

    this.els.cancelWarpBtn.addEventListener('click', () => {
      this.physics.clearWarpTarget();
      this._syncWarpButtons();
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

    this.els.gearBtn.addEventListener('click', () => {
      const active = this.entityManager.getActive();
      if (active) active.toggleGear();
    });

    this.els.detachBtn.addEventListener('click', () => {
      const active = this.entityManager.getActive();
      if (active) {
        this.entityManager.detachStage(active.id, 'auto', this.physics.simTime);
      }
    });

    window.addEventListener('pointerdown', (e) => {
      if (!this.els.rocketCtxMenu.contains(e.target)) {
        this.els.rocketCtxMenu.classList.add('hidden');
      }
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

  openRocketContextMenu(clientX, clientY, hitInfo) {
    const ent = hitInfo?.entity || this.entityManager.getActive();
    if (!ent) return;
    const actions = ent.getAvailableDetachActions();
    const menu = this.els.rocketCtxMenu;
    menu.innerHTML = '';

    const head = document.createElement('div');
    head.className = 'ctx-head';
    head.textContent = hitInfo?.partId
      ? `${ent.name} · ${hitInfo.partId.replace('_', ' ')}`
      : ent.name;
    menu.appendChild(head);

    if (actions.length === 0) {
      const none = document.createElement('div');
      none.className = 'muted-note';
      none.style.padding = '4px 8px';
      none.textContent = 'No decoupler or docked module';
      menu.appendChild(none);
    } else {
      for (const act of actions) {
        const btn = document.createElement('button');
        btn.className = 'ctx-item';
        btn.textContent = act.label;
        btn.addEventListener('click', () => {
          this.entityManager.detachStage(ent.id, act.type, this.physics.simTime);
          menu.classList.add('hidden');
          this.renderEntityList();
        });
        menu.appendChild(btn);
      }
    }

    menu.style.left = `${Math.min(window.innerWidth - 210, clientX + 8)}px`;
    menu.style.top = `${Math.min(window.innerHeight - 140, clientY + 8)}px`;
    menu.classList.remove('hidden');
  }

  showAchievementToast(def) {
    if (!def) return;
    this.els.achToastTitle.textContent = `ACHIEVEMENT UNLOCKED: ${def.title.toUpperCase()}`;
    this.els.achToastDesc.textContent = def.desc;
    this.els.achToast.classList.remove('hidden');
    this.renderAchievements();

    if (this._toastTimer) clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      this.els.achToast.classList.add('hidden');
    }, 5500);
  }

  renderAchievements() {
    const defs = Object.values(ACHIEVEMENT_DEFS);
    const unlocked = this.entityManager.achievements;
    this.els.achCount.textContent = `${unlocked.size}/${defs.length}`;
    this.els.achList.innerHTML = defs
      .map((d) => {
        const ok = unlocked.has(d.id);
        return `
        <div class="ach-row ${ok ? 'unlocked' : ''}">
          <span>${d.title}</span>
          <span>${ok ? 'UNLOCKED' : d.body}</span>
        </div>`;
      })
      .join('');
  }

  syncMapNavUI() {
    const active = this.entityManager.getActive();
    const target = active?.navTarget;
    this.els.mapClearNav.classList.toggle('hidden', !target);
    this.els.mapNavHint.textContent = target
      ? `Nav: ${target} · Click trajectory or BURN node to warp`
      : 'Click planet to navigate · Click trajectory/burn to warp';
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
        : ent.orbit?.referenceBody !== 'Earth'
        ? ent.orbit?.referenceBody?.toUpperCase() || 'SPACE'
        : (ent.altitudeEarth || 0) > EARTH.atmosphereHeight
        ? 'ORBIT'
        : 'ASCENT';

      row.innerHTML = `
        <div class="entity-row-main">
          <div class="entity-title">
            <span class="dot ${ent.hasProbe ? 'ok' : 'err'}"></span>
            <span>${ent.name}</span>
          </div>
          <div class="entity-sub">${stateTag} · ${fuelPct}% fuel · ${fmtDist(ent.orbit?.altitude ?? 0)}</div>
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
    this._syncWarpButtons();

    // Auto-Warp status pill
    if (this.physics.warpTarget) {
      const rem = Math.max(0, Math.round(this.physics.warpTarget.targetTime - this.physics.simTime));
      this.els.warpPill.classList.remove('hidden');
      this.els.warpText.textContent = `WARPING TO ${this.physics.warpTarget.label} · ${this.physics.timeWarp}x · ${rem}s`;
    } else {
      this.els.warpPill.classList.add('hidden');
    }

    const ent = this.entityManager.getActive();
    if (!ent) return;

    if (ent.lastControlAlert) {
      this.els.alertBanner.textContent = ent.lastControlAlert;
      this.els.alertBanner.classList.add('visible');
    } else if (!ent.hasProbe) {
      this.els.alertBanner.textContent = 'NO PROBE CORE — UNCONTROLLABLE';
      this.els.alertBanner.classList.add('visible');
    } else {
      this.els.alertBanner.classList.remove('visible');
    }

    // Class-based atmospheric reentry burn pill (or airless descent warning)
    const isReentry = Boolean(ent.proximity?.isReentry && !ent.landed && !ent.crashed);
    this.els.reentryPill.classList.toggle('hidden', !isReentry);
    if (isReentry) {
      this.els.reentryPill.textContent = ent.proximity.hasReentryBurn
        ? `REENTRY BURN · ${ent.proximity.bodyName.toUpperCase()}`
        : `DESCENT · ${ent.proximity.bodyName.toUpperCase()}`;
    }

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

    const alt = ent.orbit ? ent.orbit.altitude : ent.altitudeEarth || 0;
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
      this.els.teleOrbit.textContent = `ESC (${ent.orbit.referenceBody})`;
    } else {
      this.els.teleOrbit.textContent = `${fmtDist(ent.orbit?.apoapsisAlt ?? 0)} / ${fmtDist(ent.orbit?.periapsisAlt ?? 0)}`;
    }

    this.els.engineBtn.textContent = ent.engineOn ? 'CUTOFF' : 'IGNITE';
    this.els.engineBtn.classList.toggle('firing', ent.engineOn);
    this.els.engineBtn.disabled = !ent.hasProbe || ent.crashed;

    // Landing Gear button shown when vessel has landing gear
    this.els.gearBtn.classList.toggle('hidden', !ent.hasLandingGear);
    if (ent.hasLandingGear) {
      this.els.gearBtn.textContent = ent.gearDeployed ? 'GEAR: DN' : 'GEAR: UP';
      this.els.gearBtn.classList.toggle('deployed', ent.gearDeployed);
      this.els.gearBtn.disabled = !ent.hasProbe;
    }

    // Detach button shown when rocket has decoupler, parallel boosters, or docked module
    const detachActions = ent.getAvailableDetachActions();
    this.els.detachBtn.classList.toggle('hidden', detachActions.length === 0);
    if (detachActions.length > 0) {
      this.els.detachBtn.textContent =
        detachActions[0].type === 'undock'
          ? 'UNDOCK'
          : detachActions[0].type === 'detach_boosters'
          ? 'DETACH BOOSTERS'
          : 'DETACH STAGE';
    }

    const thrPct = Math.round(ent.throttle * 100);
    this.els.throttleSlider.value = String(thrPct);
    this.els.throttleSlider.disabled = !ent.hasProbe;
    this.els.throttleVal.textContent = `${thrPct}%`;

    for (const [k, el] of Object.entries(this.els.wasdKeys)) {
      if (el) el.classList.toggle('pressed', Boolean(activeKeys[k]) && ent.hasProbe);
    }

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
