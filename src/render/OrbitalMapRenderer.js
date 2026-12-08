import { CELESTIAL_BODIES, EARTH, MOON } from '../config/constants.js';
import { getAllBodyStates } from '../physics/GravityField.js';
import { computeNavigationPlan } from '../physics/Navigation.js';
import { predictTrajectory } from '../physics/OrbitMath.js';

function formatAlt(m) {
  if (!Number.isFinite(m)) return 'ESC';
  if (Math.abs(m) >= 1000000) return `${(m / 1000000).toFixed(2)} Mm`;
  if (Math.abs(m) >= 1000) return `${(m / 1000).toFixed(1)} km`;
  return `${Math.round(m)} m`;
}

function suggestWarpLabel(dtSec) {
  if (dtSec > 900) return '1000x';
  if (dtSec > 120) return '100x';
  if (dtSec > 25) return '25x';
  if (dtSec > 6) return '5x';
  return '2x';
}

export class OrbitalMapRenderer {
  constructor(
    canvas,
    entityManager,
    { isMini = false, onNavChange = null, onWarpRequest = null } = {}
  ) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.entityManager = entityManager;
    this.isMini = isMini;
    this.onNavChange = onNavChange;
    this.onWarpRequest = onWarpRequest;

    this.centerX = EARTH.orbitRadius;
    this.centerY = 0;
    this.pixelsPerMeter = isMini ? 0.00048 : 0.0011;
    this.minPPM = 0.000006; // lets whole 42,000 km Mars orbit & Sun fit in System view
    this.maxPPM = 0.08;
    this.focusMode = isMini ? 'rocket' : 'earth';

    this._lastTrajTime = -1;
    this._cachedTrajectories = new Map();
    this.lastNavPlan = null;
    this._lastSimTime = 0;

    // Hover snap candidate for Time-Lapse Warp-To
    this._hoverPos = null;
    this._snapCandidate = null; // { px, py, targetTime, label, x, y, z }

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
      const rect = this.canvas.getBoundingClientRect();
      this._hoverPos = {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      };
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

    this.canvas.addEventListener('pointerleave', () => {
      this._hoverPos = null;
      this._snapCandidate = null;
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

    // 1. Snapped trajectory or burn point -> Time-lapse Warp here!
    if (this._snapCandidate && Math.hypot(sx - this._snapCandidate.px, sy - this._snapCandidate.py) < 22) {
      if (this.onWarpRequest) {
        this.onWarpRequest(this._snapCandidate);
      }
      return;
    }

    // 2. Check Rocket markers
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

    // 3. Check clickable Celestial Bodies (Sun, Venus, Earth, Moon, Mars)
    const active = this.entityManager.getActive();
    if (!active) return;

    const states = getAllBodyStates(this._lastSimTime);
    for (const body of ['Moon', 'Mars', 'Venus', 'Earth', 'Sun']) {
      const st = states[body];
      const bx = w * 0.5 + (st.x - this.centerX) * this.pixelsPerMeter;
      const by = h * 0.5 - (st.y - this.centerY) * this.pixelsPerMeter;
      const hitR = Math.max(18, st.body.radius * this.pixelsPerMeter + 10);
      if (Math.hypot(sx - bx, sy - by) <= hitR) {
        active.navTarget = active.navTarget === body ? null : body;
        if (this.onNavChange) this.onNavChange(active.navTarget);
        return;
      }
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
    if (mode === 'earth') this.pixelsPerMeter = 0.0014;
    else if (mode === 'moon') this.pixelsPerMeter = 0.0024;
    else if (mode === 'mars') this.pixelsPerMeter = 0.0018;
    else if (mode === 'venus') this.pixelsPerMeter = 0.0014;
    else if (mode === 'sun') this.pixelsPerMeter = 0.00003;
    else if (mode === 'system') this.pixelsPerMeter = 0.0000095;
    else if (mode === 'rocket') this.pixelsPerMeter = 0.0028;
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

    const states = getAllBodyStates(simTime);
    const active = this.entityManager.getActive();

    if (this.focusMode === 'earth') {
      this.centerX = states.Earth.x;
      this.centerY = states.Earth.y;
    } else if (this.focusMode === 'moon') {
      this.centerX = states.Moon.x;
      this.centerY = states.Moon.y;
    } else if (this.focusMode === 'mars') {
      this.centerX = states.Mars.x;
      this.centerY = states.Mars.y;
    } else if (this.focusMode === 'venus') {
      this.centerX = states.Venus.x;
      this.centerY = states.Venus.y;
    } else if (this.focusMode === 'sun' || this.focusMode === 'system') {
      this.centerX = 0;
      this.centerY = 0;
    } else if (this.focusMode === 'rocket' && active) {
      this.centerX = active.pos.x;
      this.centerY = active.pos.y;
    }

    const toScreenX = (wx) => w * 0.5 + (wx - this.centerX) * this.pixelsPerMeter;
    const toScreenY = (wy) => h * 0.5 - (wy - this.centerY) * this.pixelsPerMeter;

    // Background
    ctx.fillStyle = this.isMini ? 'rgba(18, 10, 7, 0.88)' : '#0c0705';
    ctx.fillRect(0, 0, w, h);

    // Sun & Planetary Orbit Rings
    const sxSun = toScreenX(0);
    const sySun = toScreenY(0);

    for (const body of CELESTIAL_BODIES) {
      if (body.orbitRadius <= 0) continue;
      const parentSt = body.parentId ? states[body.parentId] : states.Sun;
      const cx = toScreenX(parentSt.x);
      const cy = toScreenY(parentSt.y);
      const rOrb = body.orbitRadius * this.pixelsPerMeter;
      if (rOrb > 4 && rOrb < 40000) {
        ctx.strokeStyle =
          body.id === 'Moon'
            ? 'rgba(235, 195, 160, 0.22)'
            : 'rgba(249, 138, 60, 0.14)';
        ctx.setLineDash([4, 6]);
        ctx.beginPath();
        ctx.arc(cx, cy, rOrb, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // Draw all 5 Celestial Bodies (realistic proportional radii!)
    for (const body of CELESTIAL_BODIES) {
      const st = states[body.id];
      const bx = toScreenX(st.x);
      const by = toScreenY(st.y);
      const bodyR = Math.max(body.id === 'Sun' ? 6 : 3.5, body.radius * this.pixelsPerMeter);

      // SOI ring (for planets & moon)
      if (body.id !== 'Sun' && Number.isFinite(body.soiRadius)) {
        const soiPx = body.soiRadius * this.pixelsPerMeter;
        if (soiPx > 8 && soiPx < 2500) {
          ctx.strokeStyle = 'rgba(214, 175, 140, 0.16)';
          ctx.setLineDash([3, 4]);
          ctx.beginPath();
          ctx.arc(bx, by, soiPx, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      // Atmosphere glow ring (if class has atmosphere)
      if (body.hasAtmosphere) {
        const atmoR = (body.radius + body.atmosphere.height) * this.pixelsPerMeter;
        if (atmoR > bodyR + 1.5 && atmoR < 3000) {
          const g = ctx.createRadialGradient(bx, by, bodyR * 0.85, bx, by, atmoR);
          g.addColorStop(0, body.id === 'Venus' ? 'rgba(251, 191, 36, 0.45)' : 'rgba(249, 115, 22, 0.48)');
          g.addColorStop(1, 'rgba(249, 115, 22, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(bx, by, atmoR, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Body disc
      ctx.fillStyle = body.mapColor;
      ctx.beginPath();
      ctx.arc(bx, by, bodyR, 0, Math.PI * 2);
      ctx.fill();

      if (body.id === 'Sun') {
        ctx.strokeStyle = '#fde68a';
        ctx.lineWidth = 2;
        ctx.stroke();
      } else {
        ctx.strokeStyle = 'rgba(253, 230, 200, 0.55)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      // Selected navigation target ring
      if (active?.navTarget === body.id) {
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.arc(bx, by, bodyR + 8, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      if (!this.isMini) {
        ctx.fillStyle = active?.navTarget === body.id ? '#fbbf24' : '#e6cbb3';
        ctx.font = '600 11px Inter, system-ui, sans-serif';
        ctx.fillText(body.name.toUpperCase(), bx + bodyR + 6, by + 4);
      }
    }

    // Launchpad marker on Earth
    const padX = toScreenX(states.Earth.x);
    const padY = toScreenY(states.Earth.y + EARTH.radius);
    ctx.fillStyle = '#fbbf24';
    ctx.fillRect(padX - 2.5, padY - 2.5, 5, 5);

    // Trajectories & Hover Snap Calculation
    const shouldRecompute = realTimeSec - this._lastTrajTime > 0.14;
    if (shouldRecompute) {
      this._lastTrajTime = realTimeSec;
      this._cachedTrajectories.clear();
    }

    this.lastNavPlan = null;
    this._snapCandidate = null;
    let bestSnapDist = 18;

    const considerSnap = (px, py, targetTime, label, wx, wy, wz, radiusLimit) => {
      if (!this._hoverPos || targetTime <= simTime + 1) return;
      const d = Math.hypot(this._hoverPos.x - px, this._hoverPos.y - py);
      if (d <= radiusLimit && d < bestSnapDist) {
        bestSnapDist = d;
        this._snapCandidate = {
          px,
          py,
          targetTime,
          label,
          x: wx,
          y: wy,
          z: wz,
        };
      }
    };

    for (const ent of this.entityManager.getAll()) {
      const isActive = active && ent.id === active.id;

      let traj = this._cachedTrajectories.get(ent.id);
      if (!traj) {
        traj = predictTrajectory(ent.pos, ent.vel, simTime, {
          maxSteps: isActive ? 360 : 90,
          dt: 2.2,
        });
        this._cachedTrajectories.set(ent.id, traj);
      }

      const refStNow = states[traj.refBodyId] || states.Sun;
      const segs = traj.segments && traj.segments.length > 0
        ? traj.segments
        : [{ refBodyId: traj.refBodyId, points: traj.points }];

      for (let sIdx = 0; sIdx < segs.length; sIdx++) {
        const seg = segs[sIdx];
        if (seg.points.length < 2) continue;
        const segRefNow = states[seg.refBodyId] || states.Sun;
        ctx.strokeStyle = isActive
          ? sIdx === 0
            ? ent.hasProbe
              ? '#f97316'
              : '#f43f5e'
            : '#38bdf8' // clear sky-blue/amber contrast for post-SOI escape / encounter segments
          : 'rgba(210, 165, 130, 0.28)';
        ctx.lineWidth = isActive ? 2 : 1;
        ctx.beginPath();
        for (let i = 0; i < seg.points.length; i++) {
          const pt = seg.points[i];
          const wx = segRefNow.x + pt.rx;
          const wy = segRefNow.y + pt.ry;
          const px = toScreenX(wx);
          const py = toScreenY(wy);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);

          if (isActive && !this.isMini && (sIdx > 0 || i > 1)) {
            considerSnap(px, py, pt.t, seg.refBodyId === 'Sun' ? 'SOLAR PATH' : 'TRAJECTORY', wx, wy, segRefNow.z + pt.rz, 13);
          }
        }
        ctx.stroke();

        // Mark SOI transition point between segments
        if (sIdx > 0 && isActive && !this.isMini) {
          const firstPt = seg.points[0];
          const sx = toScreenX(segRefNow.x + firstPt.rx);
          const sy = toScreenY(segRefNow.y + firstPt.ry);
          this._drawNodeMarker(ctx, sx, sy, 'S', `${seg.refBodyId} SOI`, '#38bdf8');
        }
      }

      // Navigation Dotted Trajectory + Burn Point
      if (isActive && ent.navTarget) {
        const nav = computeNavigationPlan(ent, ent.navTarget, simTime, traj);
        this.lastNavPlan = nav;

        const navRef = states[nav?.transferRefBodyId || 'Earth'] || states.Sun;

        if (nav && nav.transferPoints && nav.transferPoints.length > 1) {
          ctx.save();
          ctx.strokeStyle = '#fbbf24';
          ctx.lineWidth = 2;
          ctx.setLineDash([6, 6]);
          ctx.beginPath();
          for (let i = 0; i < nav.transferPoints.length; i++) {
            const pt = nav.transferPoints[i];
            const wx =
              nav.transferRefBodyId === 'Sun' ? pt.x : navRef.x + (pt.rx ?? 0);
            const wy =
              nav.transferRefBodyId === 'Sun' ? pt.y : navRef.y + (pt.ry ?? 0);
            const px = toScreenX(wx);
            const py = toScreenY(wy);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
          ctx.restore();
        }

        if (nav && nav.burnPoint && !this.isMini) {
          const bwx =
            traj.refBodyId === 'Sun'
              ? nav.burnPoint.x
              : refStNow.x + (nav.burnPoint.rx ?? 0);
          const bwy =
            traj.refBodyId === 'Sun'
              ? nav.burnPoint.y
              : refStNow.y + (nav.burnPoint.ry ?? 0);
          const bx = toScreenX(bwx);
          const by = toScreenY(bwy);

          const pulse = 6.5 + Math.sin(realTimeSec * 5) * 1.5;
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

          if (nav.burnPoint.t) {
            // Burn point gets generous snap priority!
            considerSnap(
              bx,
              by,
              nav.burnPoint.t,
              'BURN POINT',
              bwx,
              bwy,
              0,
              22
            );
          }
        }
      }

      // Ap / Pe / Impact markers
      if (isActive && !this.isMini) {
        if (traj.apoapsis) {
          const apRef = states[traj.apoapsis.refBodyId || traj.refBodyId] || refStNow;
          const ax = apRef.x + traj.apoapsis.rx;
          const ay = apRef.y + traj.apoapsis.ry;
          const px = toScreenX(ax);
          const py = toScreenY(ay);
          this._drawNodeMarker(ctx, px, py, 'Ap', formatAlt(traj.apoapsis.alt), '#fdba74');
          considerSnap(px, py, traj.apoapsis.t, 'APOAPSIS', ax, ay, 0, 16);
        }
        if (traj.periapsis) {
          const peRef = states[traj.periapsis.refBodyId || traj.refBodyId] || refStNow;
          const ppx = peRef.x + traj.periapsis.rx;
          const ppy = peRef.y + traj.periapsis.ry;
          const px = toScreenX(ppx);
          const py = toScreenY(ppy);
          this._drawNodeMarker(ctx, px, py, 'Pe', formatAlt(traj.periapsis.alt), '#fbbf24');
          considerSnap(px, py, traj.periapsis.t, 'PERIAPSIS', ppx, ppy, 0, 16);
        }
        if (traj.impact) {
          const imRef = states[traj.impact.refBodyId || traj.refBodyId] || refStNow;
          const px = toScreenX(imRef.x + traj.impact.rx);
          const py = toScreenY(imRef.y + traj.impact.ry);
          this._drawNodeMarker(ctx, px, py, '✕', `${traj.impact.body} Impact`, '#f87171');
        }
      }

      // Rocket triangle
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

    // Draw Hover Snap-to-Warp Preview Marker
    if (this._snapCandidate && !this.isMini) {
      const s = this._snapCandidate;
      const dt = Math.max(0, s.targetTime - simTime);
      const warpTag = suggestWarpLabel(dt);

      ctx.strokeStyle = '#fff7ed';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(s.px, s.py, 8, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = 'rgba(20, 11, 7, 0.92)';
      ctx.strokeStyle = '#f97316';
      ctx.lineWidth = 1;
      const msg = `Warp to ${s.label} (${warpTag} · ${Math.round(dt)}s)`;
      ctx.font = '600 11px Inter, system-ui, sans-serif';
      const tw = ctx.measureText(msg).width + 16;
      ctx.beginPath();
      ctx.roundRect(s.px + 12, s.py - 14, tw, 24, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#fef3c7';
      ctx.fillText(msg, s.px + 20, s.py + 2);
      this.canvas.style.cursor = 'pointer';
    } else if (!this.isMini) {
      this.canvas.style.cursor = 'grab';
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
