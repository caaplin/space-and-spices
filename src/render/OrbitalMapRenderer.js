import { EARTH, MOON } from '../config/constants.js';
import { getMoonState, MOON_SOI_RADIUS } from '../physics/GravityField.js';
import { predictTrajectory } from '../physics/OrbitMath.js';

function formatAlt(m) {
  if (!Number.isFinite(m)) return 'ESC';
  if (Math.abs(m) >= 1000) return `${(m / 1000).toFixed(1)} km`;
  return `${Math.round(m)} m`;
}

export class OrbitalMapRenderer {
  constructor(canvas, entityManager, { isMini = false } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.entityManager = entityManager;
    this.isMini = isMini;

    // Camera in XY orbital plane (world meters)
    this.centerX = 0;
    this.centerY = 0;
    this.pixelsPerMeter = isMini ? 0.00055 : 0.0014;
    this.minPPM = 0.00009;
    this.maxPPM = 0.08;
    this.focusMode = isMini ? 'rocket' : 'earth'; // 'earth' | 'moon' | 'rocket' | 'free'

    this._lastTrajTime = -1;
    this._cachedTrajectories = new Map();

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
      if (dragging && !moved) {
        this._handleClick(e);
      }
      dragging = false;
    });

    window.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - lx;
      const dy = e.clientY - ly;
      if (Math.hypot(dx, dy) > 3) moved = true;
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

    // Check if click landed near any rocket entity marker
    let bestId = null;
    let bestDist = 18;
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
      this.pixelsPerMeter = 0.0018;
    } else if (mode === 'system') {
      this.focusMode = 'earth';
      this.pixelsPerMeter = 0.00045;
    } else if (mode === 'moon') {
      this.pixelsPerMeter = 0.0028;
    } else if (mode === 'rocket') {
      this.pixelsPerMeter = 0.0032;
    }
  }

  resizeToDisplay() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w > 0 && h > 0 && (this.canvas.width !== Math.floor(w * dpr) || this.canvas.height !== Math.floor(h * dpr))) {
      this.canvas.width = Math.floor(w * dpr);
      this.canvas.height = Math.floor(h * dpr);
    }
    return { w, h, dpr };
  }

  render(simTime, realTimeSec) {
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

    // Background
    ctx.fillStyle = this.isMini ? 'rgba(6, 11, 22, 0.92)' : '#050914';
    ctx.fillRect(0, 0, w, h);

    // Subtle distance rings around Earth
    const ex = toScreenX(0);
    const ey = toScreenY(0);
    ctx.strokeStyle = 'rgba(110, 160, 230, 0.10)';
    ctx.lineWidth = 1;
    for (const rKm of [100, 200, 300, 400]) {
      const rPx = rKm * 1000 * this.pixelsPerMeter;
      if (rPx > 20 && rPx < 4000) {
        ctx.beginPath();
        ctx.arc(ex, ey, rPx, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Moon orbit ring
    ctx.strokeStyle = 'rgba(195, 205, 225, 0.22)';
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.arc(ex, ey, MOON.orbitRadius * this.pixelsPerMeter, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Earth Atmosphere glow
    const atmoR = (EARTH.radius + EARTH.atmosphereHeight) * this.pixelsPerMeter;
    const earthR = EARTH.radius * this.pixelsPerMeter;
    const gradAtmo = ctx.createRadialGradient(ex, ey, earthR * 0.9, ex, ey, atmoR);
    gradAtmo.addColorStop(0, 'rgba(64, 156, 255, 0.45)');
    gradAtmo.addColorStop(1, 'rgba(64, 156, 255, 0.0)');
    ctx.fillStyle = gradAtmo;
    ctx.beginPath();
    ctx.arc(ex, ey, atmoR, 0, Math.PI * 2);
    ctx.fill();

    // Earth atmosphere boundary line
    ctx.strokeStyle = 'rgba(100, 185, 255, 0.42)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(ex, ey, atmoR, 0, Math.PI * 2);
    ctx.stroke();

    // Earth body
    ctx.fillStyle = '#1b5fa8';
    ctx.beginPath();
    ctx.arc(ex, ey, Math.max(2, earthR), 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#5ab0ff';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Launchpad marker at top of Earth
    const padX = toScreenX(0);
    const padY = toScreenY(EARTH.radius);
    ctx.fillStyle = '#ffb84d';
    ctx.fillRect(padX - 3, padY - 3, 6, 6);

    // Moon SOI & Moon body
    const mx = toScreenX(moon.x);
    const my = toScreenY(moon.y);
    const soiR = MOON_SOI_RADIUS * this.pixelsPerMeter;
    ctx.strokeStyle = 'rgba(180, 195, 220, 0.25)';
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.arc(mx, my, soiR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    const moonR = Math.max(3, MOON.radius * this.pixelsPerMeter);
    ctx.fillStyle = '#9aa3b2';
    ctx.beginPath();
    ctx.arc(mx, my, moonR, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#cfd7e3';
    ctx.lineWidth = 1;
    ctx.stroke();

    if (!this.isMini) {
      ctx.fillStyle = '#cfd7e3';
      ctx.font = '11px Inter, system-ui, sans-serif';
      ctx.fillText('MOON', mx + moonR + 6, my + 4);
      ctx.fillStyle = '#7fc2ff';
      ctx.fillText('EARTH', ex + earthR + 6, ey + 4);
    }

    // Throttle trajectory prediction recomputation slightly (~10Hz) for efficiency
    const shouldRecompute = realTimeSec - this._lastTrajTime > 0.1;
    if (shouldRecompute) {
      this._lastTrajTime = realTimeSec;
      this._cachedTrajectories.clear();
    }

    // Draw trajectories & entities
    for (const ent of this.entityManager.getAll()) {
      const isActive = active && ent.id === active.id;

      let traj = this._cachedTrajectories.get(ent.id);
      if (!traj) {
        traj = predictTrajectory(ent.pos, ent.vel, simTime, {
          maxSteps: isActive ? 260 : 120,
          dt: 2.2,
        });
        this._cachedTrajectories.set(ent.id, traj);
      }

      if (traj.points.length > 1) {
        ctx.strokeStyle = isActive
          ? ent.hasProbe
            ? '#38e8b0'
            : '#ff6b6b'
          : 'rgba(160, 185, 220, 0.35)';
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

      // Draw Ap/Pe/Impact markers for active rocket
      if (isActive && !this.isMini) {
        if (traj.apoapsis) {
          this._drawNodeMarker(
            ctx,
            toScreenX(traj.apoapsis.x),
            toScreenY(traj.apoapsis.y),
            'Ap',
            formatAlt(traj.apoapsis.alt),
            '#54d6ff'
          );
        }
        if (traj.periapsis) {
          this._drawNodeMarker(
            ctx,
            toScreenX(traj.periapsis.x),
            toScreenY(traj.periapsis.y),
            'Pe',
            formatAlt(traj.periapsis.alt),
            '#ffd166'
          );
        }
        if (traj.impact) {
          this._drawNodeMarker(
            ctx,
            toScreenX(traj.impact.x),
            toScreenY(traj.impact.y),
            '✕',
            `${traj.impact.body} Impact`,
            '#ff5c6c'
          );
        }
        if (traj.moonEncounter) {
          this._drawNodeMarker(
            ctx,
            toScreenX(traj.moonEncounter.x),
            toScreenY(traj.moonEncounter.y),
            'M',
            'Moon SOI',
            '#d5a6ff'
          );
        }
      }

      // Draw Rocket icon
      const rx = toScreenX(ent.pos.x);
      const ry = toScreenY(ent.pos.y);

      ctx.save();
      ctx.translate(rx, ry);
      // Local nose (+Y) projected into XY plane
      const q = ent.quat;
      const upX = 2 * (q.x * q.y - q.w * q.z);
      const upY = 1 - 2 * (q.x * q.x + q.z * q.z);
      const angle = Math.atan2(upX, upY);
      ctx.rotate(angle);

      ctx.fillStyle = isActive ? (ent.hasProbe ? '#ffffff' : '#ff6b6b') : '#9fb4d4';
      ctx.beginPath();
      ctx.moveTo(0, -7);
      ctx.lineTo(4.5, 5);
      ctx.lineTo(-4.5, 5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      if (!this.isMini) {
        ctx.fillStyle = isActive ? '#ffffff' : '#8ea4c8';
        ctx.font = isActive ? '600 11px Inter, system-ui, sans-serif' : '10px Inter, system-ui, sans-serif';
        ctx.fillText(ent.name, rx + 9, ry + 3);
      }
    }

    ctx.restore();
  }

  _drawNodeMarker(ctx, x, y, badge, label, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#050914';
    ctx.font = 'bold 9px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(badge, x, y + 3);
    ctx.textAlign = 'left';

    ctx.fillStyle = color;
    ctx.font = '11px Inter, system-ui, sans-serif';
    ctx.fillText(`${badge}: ${label}`, x + 8, y + 4);
  }
}
