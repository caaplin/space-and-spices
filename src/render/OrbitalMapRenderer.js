import { EARTH, MOON } from '../config/constants.js';
import { getMoonState, MOON_SOI_RADIUS } from '../physics/GravityField.js';
import { computeNavigationPlan } from '../physics/Navigation.js';
import { predictTrajectory } from '../physics/OrbitMath.js';

function formatAlt(m) {
  if (!Number.isFinite(m)) return 'ESC';
  if (Math.abs(m) >= 1000) return `${(m / 1000).toFixed(1)} km`;
  return `${Math.round(m)} m`;
}

export class OrbitalMapRenderer {
  constructor(canvas, entityManager, { isMini = false, onNavChange = null } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.entityManager = entityManager;
    this.isMini = isMini;
    this.onNavChange = onNavChange;

    this.centerX = 0;
    this.centerY = 0;
    this.pixelsPerMeter = isMini ? 0.00048 : 0.0012;
    this.minPPM = 0.00009;
    this.maxPPM = 0.08;
    this.focusMode = isMini ? 'rocket' : 'earth';

    this._lastTrajTime = -1;
    this._cachedTrajectories = new Map();
    this.lastNavPlan = null;

    if (!isMini) {
      this._bindInteractions();
    }
  }

  _bindInteractions() {
    let dragging = false;
    let moved = false;
    let lx = 0;
    let ly = 0;

    this.canvas.addEventListener('pointerdown', (e) => {
      dragging = true;
      moved = false;
      lx = e.clientX;
      ly = e.clientY;
    });

    window.addEventListener('pointerup', (e) => {
      if (dragging && !moved && e.target === this.canvas) {
        this._handleClick(e);
      }
      dragging = false;
    });

    window.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - lx;
      const dy = e.clientY - ly;
      if (Math.hypot(dx, dy) > 4) moved = true;
      lx = e.clientX;
      ly = e.clientY;
      this.focusMode = 'free';
      this.centerX -= dx / this.pixelsPerMeter;
      this.centerY += dy / this.pixelsPerMeter;
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.0014);
        this.zoomBy(factor);
      },
      { passive: false }
    );
  }

  _handleClick(e) {
    const rect = this.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const w = rect.width;
    const h = rect.height;

    // 1. Check Rocket entity markers first
    let bestId = null;
    let bestDist = 16;
    for (const ent of this.entityManager.getAll()) {
      const px = w * 0.5 + (ent.pos.x - this.centerX) * this.pixelsPerMeter;
      const py = h * 0.5 - (ent.pos.y - this.centerY) * this.pixelsPerMeter;
      const d = Math.hypot(sx - px, sy - py);
      if (d < bestDist) {
        bestDist = d;
        bestId = ent.id;
      }
    }
    if (bestId) {
      this.entityManager.setActive(bestId);
      return;
    }

    // 2. Check Planet clicks (Moon & Earth) for orbital navigation target
    const active = this.entityManager.getActive();
    if (!active) return;

    const ex = w * 0.5 + (0 - this.centerX) * this.pixelsPerMeter;
    const ey = h * 0.5 - (0 - this.centerY) * this.pixelsPerMeter;
    const earthHitR = Math.max(18, EARTH.radius * this.pixelsPerMeter + 8);

    const moon = getMoonState(this._lastSimTime || 0);
    const mx = w * 0.5 + (moon.x - this.centerX) * this.pixelsPerMeter;
    const my = h * 0.5 - (moon.y - this.centerY) * this.pixelsPerMeter;
    const moonHitR = Math.max(20, MOON.radius * this.pixelsPerMeter + 12);

    if (Math.hypot(sx - mx, sy - my) <= moonHitR) {
      active.navTarget = active.navTarget === 'Moon' ? null : 'Moon';
      if (this.onNavChange) this.onNavChange(active.navTarget);
      return;
    }

    if (Math.hypot(sx - ex, sy - ey) <= earthHitR) {
      active.navTarget = active.navTarget === 'Earth' ? null : 'Earth';
      if (this.onNavChange) this.onNavChange(active.navTarget);
    }
  }

  zoomBy(factor) {
    this.pixelsPerMeter = Math.max(
      this.minPPM,
      Math.min(this.maxPPM, this.pixelsPerMeter * factor)
    );
  }

  setFocus(mode) {
    this.focusMode = mode;
    if (mode === 'earth') {
      this.pixelsPerMeter = 0.0016;
    } else if (mode === 'system') {
      this.focusMode = 'earth';
      this.pixelsPerMeter = 0.00046;
    } else if (mode === 'moon') {
      this.pixelsPerMeter = 0.0026;
    } else if (mode === 'rocket') {
      this.pixelsPerMeter = 0.003;
    }
  }

  resizeToDisplay() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (
      w > 0 &&
      h > 0 &&
      (this.canvas.width !== Math.floor(w * dpr) ||
        this.canvas.height !== Math.floor(h * dpr))
    ) {
      this.canvas.width = Math.floor(w * dpr);
      this.canvas.height = Math.floor(h * dpr);
    }
    return { w, h, dpr };
  }

  render(simTime, realTimeSec) {
    this._lastSimTime = simTime;
    const { w, h, dpr } = this.resizeToDisplay();
    if (w <= 0 || h <= 0) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);

    const moon = getMoonState(simTime);
    const active = this.entityManager.getActive();

    if (this.focusMode === 'earth') {
      this.centerX = 0;
      this.centerY = 0;
    } else if (this.focusMode === 'moon') {
      this.centerX = moon.x;
      this.centerY = moon.y;
    } else if (this.focusMode === 'rocket' && active) {
      this.centerX = active.pos.x;
      this.centerY = active.pos.y;
    }

    const toScreenX = (wx) => w * 0.5 + (wx - this.centerX) * this.pixelsPerMeter;
    const toScreenY = (wy) => h * 0.5 - (wy - this.centerY) * this.pixelsPerMeter;

    // Pumpkin Spice deep espresso night background
    ctx.fillStyle = this.isMini ? 'rgba(18, 10, 7, 0.88)' : '#0c0705';
    ctx.fillRect(0, 0, w, h);

    // Subtle copper range rings around Earth
    const ex = toScreenX(0);
    const ey = toScreenY(0);
    ctx.strokeStyle = 'rgba(244, 148, 72, 0.08)';
    ctx.lineWidth = 1;
    for (const rKm of [100, 200, 300, 400]) {
      const rPx = rKm * 1000 * this.pixelsPerMeter;
      if (rPx > 20 && rPx < 4000) {
        ctx.beginPath();
        ctx.arc(ex, ey, rPx, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Moon orbit path
    ctx.strokeStyle = 'rgba(235, 195, 160, 0.20)';
    ctx.setLineDash([4, 6]);
    ctx.beginPath();
    ctx.arc(ex, ey, MOON.orbitRadius * this.pixelsPerMeter, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Earth Sunset Atmosphere glow
    const atmoR = (EARTH.radius + EARTH.atmosphereHeight) * this.pixelsPerMeter;
    const earthR = EARTH.radius * this.pixelsPerMeter;
    const gradAtmo = ctx.createRadialGradient(ex, ey, earthR * 0.9, ex, ey, atmoR);
    gradAtmo.addColorStop(0, 'rgba(249, 115, 22, 0.50)');
    gradAtmo.addColorStop(1, 'rgba(249, 115, 22, 0.0)');
    ctx.fillStyle = gradAtmo;
    ctx.beginPath();
    ctx.arc(ex, ey, atmoR, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = 'rgba(251, 146, 60, 0.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(ex, ey, atmoR, 0, Math.PI * 2);
    ctx.stroke();

    // Earth body
    ctx.fillStyle = '#3b4d3e';
    ctx.beginPath();
    ctx.arc(ex, ey, Math.max(2, earthR), 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#fb923c';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Target highlight ring if Earth is selected as nav target
    if (active?.navTarget === 'Earth') {
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.arc(ex, ey, Math.max(8, earthR + 8), 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Launchpad marker
    const padX = toScreenX(0);
    const padY = toScreenY(EARTH.radius);
    ctx.fillStyle = '#fbbf24';
    ctx.fillRect(padX - 2.5, padY - 2.5, 5, 5);

    // Moon SOI & Moon body
    const mx = toScreenX(moon.x);
    const my = toScreenY(moon.y);
    const soiR = MOON_SOI_RADIUS * this.pixelsPerMeter;
    ctx.strokeStyle = 'rgba(214, 175, 140, 0.22)';
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.arc(mx, my, soiR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    const moonR = Math.max(3.5, MOON.radius * this.pixelsPerMeter);
    ctx.fillStyle = '#bfa892';
    ctx.beginPath();
    ctx.arc(mx, my, moonR, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#f3e3d3';
    ctx.lineWidth = 1;
    ctx.stroke();

    if (active?.navTarget === 'Moon') {
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.arc(mx, my, Math.max(10, moonR + 8), 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (!this.isMini) {
      ctx.fillStyle = active?.navTarget === 'Moon' ? '#fbbf24' : '#e6cbb3';
      ctx.font = '600 11px Inter, system-ui, sans-serif';
      ctx.fillText('MOON', mx + moonR + 7, my + 4);
      ctx.fillStyle = active?.navTarget === 'Earth' ? '#fbbf24' : '#fdb985';
      ctx.fillText('EARTH', ex + earthR + 7, ey + 4);
    }

    // Throttle trajectory prediction recomputation (~8Hz)
    const shouldRecompute = realTimeSec - this._lastTrajTime > 0.12;
    if (shouldRecompute) {
      this._lastTrajTime = realTimeSec;
      this._cachedTrajectories.clear();
    }

    this.lastNavPlan = null;

    for (const ent of this.entityManager.getAll()) {
      const isActive = active && ent.id === active.id;

      let traj = this._cachedTrajectories.get(ent.id);
      if (!traj) {
        traj = predictTrajectory(ent.pos, ent.vel, simTime, {
          maxSteps: isActive ? 240 : 100,
          dt: 2.2,
        });
        this._cachedTrajectories.set(ent.id, traj);
      }

      if (traj.points.length > 1) {
        ctx.strokeStyle = isActive
          ? ent.hasProbe
            ? '#f97316'
            : '#f43f5e'
          : 'rgba(210, 165, 130, 0.30)';
        ctx.lineWidth = isActive ? 2 : 1;
        ctx.beginPath();
        for (let i = 0; i < traj.points.length; i++) {
          const pt = traj.points[i];
          const px = toScreenX(pt.x);
          const py = toScreenY(pt.y);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }

      // Navigation Dotted Trajectory + Burn Point + Delta-V
      if (isActive && ent.navTarget) {
        const nav = computeNavigationPlan(ent, ent.navTarget, simTime, traj);
        this.lastNavPlan = nav;

        if (nav && nav.transferPoints && nav.transferPoints.length > 1) {
          ctx.save();
          ctx.strokeStyle = '#fbbf24';
          ctx.lineWidth = 2;
          ctx.setLineDash([6, 6]);
          ctx.beginPath();
          for (let i = 0; i < nav.transferPoints.length; i++) {
            const pt = nav.transferPoints[i];
            const px = toScreenX(pt.x);
            const py = toScreenY(pt.y);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
          ctx.restore();
        }

        if (nav && nav.burnPoint && !this.isMini) {
          const bx = toScreenX(nav.burnPoint.x);
          const by = toScreenY(nav.burnPoint.y);

          // Pulsing burn node ring
          const pulse = 6 + Math.sin(realTimeSec * 5) * 1.5;
          ctx.strokeStyle = '#fbbf24';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(bx, by, pulse, 0, Math.PI * 2);
          ctx.stroke();

          ctx.fillStyle = '#fbbf24';
          ctx.beginPath();
          ctx.arc(bx, by, 3.5, 0, Math.PI * 2);
          ctx.fill();

          const timeLabel =
            nav.timeToBurn === null
              ? 'ORBIT FIRST'
              : nav.timeToBurn < 12
              ? 'BURN NOW'
              : `T-${Math.round(nav.timeToBurn)}s`;
          ctx.fillStyle = '#fef3c7';
          ctx.font = '600 11px Inter, system-ui, sans-serif';
          ctx.fillText(
            `BURN (${timeLabel}) · Δv ${Math.round(nav.deltaV)} m/s`,
            bx + 10,
            by - 6
          );
        }
      }

      // Ap / Pe / Impact markers (only in full Map)
      if (isActive && !this.isMini) {
        if (traj.apoapsis) {
          this._drawNodeMarker(
            ctx,
            toScreenX(traj.apoapsis.x),
            toScreenY(traj.apoapsis.y),
            'Ap',
            formatAlt(traj.apoapsis.alt),
            '#fdba74'
          );
        }
        if (traj.periapsis) {
          this._drawNodeMarker(
            ctx,
            toScreenX(traj.periapsis.x),
            toScreenY(traj.periapsis.y),
            'Pe',
            formatAlt(traj.periapsis.alt),
            '#fbbf24'
          );
        }
        if (traj.impact) {
          this._drawNodeMarker(
            ctx,
            toScreenX(traj.impact.x),
            toScreenY(traj.impact.y),
            '✕',
            `${traj.impact.body} Impact`,
            '#f87171'
          );
        }
      }

      // Rocket triangle icon
      const rx = toScreenX(ent.pos.x);
      const ry = toScreenY(ent.pos.y);

      ctx.save();
      ctx.translate(rx, ry);
      const q = ent.quat;
      const upX = 2 * (q.x * q.y - q.w * q.z);
      const upY = 1 - 2 * (q.x * q.x + q.z * q.z);
      ctx.rotate(Math.atan2(upX, upY));

      ctx.fillStyle = isActive ? (ent.hasProbe ? '#fff7ed' : '#fb7185') : '#c79d7c';
      ctx.beginPath();
      ctx.moveTo(0, -6.5);
      ctx.lineTo(4.2, 4.5);
      ctx.lineTo(-4.2, 4.5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      if (!this.isMini) {
        ctx.fillStyle = isActive ? '#fff7ed' : '#b88d6a';
        ctx.font = isActive
          ? '600 11px Inter, system-ui, sans-serif'
          : '10px Inter, system-ui, sans-serif';
        ctx.fillText(ent.name, rx + 9, ry + 3);
      }
    }

    ctx.restore();
  }

  _drawNodeMarker(ctx, x, y, badge, label, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#140b07';
    ctx.font = 'bold 8.5px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(badge, x, y + 3);
    ctx.textAlign = 'left';

    ctx.fillStyle = color;
    ctx.font = '11px Inter, system-ui, sans-serif';
    ctx.fillText(`${badge}: ${label}`, x + 8, y + 4);
  }
}
