import * as THREE from 'three';
import { PART_CATALOG, PART_ORDER } from '../parts/partCatalog.js';
import { RocketMeshBuilder } from '../render/RocketMeshBuilder.js';
import { Blueprint, createPresetBlueprints } from './Blueprint.js';

export class BlueprintEditor {
  constructor(rootEl, assetLoader, { onLaunch }) {
    this.rootEl = rootEl;
    this.assetLoader = assetLoader;
    this.onLaunch = onLaunch;

    this.presets = createPresetBlueprints();
    this.blueprint = this.presets[0].clone();

    // Massive Grid Camera (meters -> pixels)
    this.gridCenterX = 0;
    this.gridCenterY = 5.5;
    this.pxPerMeter = 36;
    this.minPPM = 14;
    this.maxPPM = 90;

    // Interaction state
    this.selectedUid = null;
    this.dragState = null; // { mode: 'new'|'move'|'pan', partId?, uid?, gx, gy, offsetX, offsetY, startX, startY }
    this.hoverUid = null;
    this.show3D = true;

    this.previewScene = null;
    this.previewCamera = null;
    this.previewRenderer = null;
    this.previewGroup = null;
    this.meshBuilder = new RocketMeshBuilder(assetLoader);
    this._previewAngle = 0.4;

    this._renderLayout();
    this._init3DPreview();
    this._bindGridEvents();
    this.refresh();
  }

  _renderLayout() {
    this.rootEl.innerHTML = `
      <div class="bp-shell-v2">
        <!-- MASSIVE GRID CANVAS (LEFT / CENTER) -->
        <section class="bp-grid-stage panel">
          <div class="bp-toolbar">
            <div class="bp-toolbar-left">
              <select id="bp-preset-select" class="input-select" title="Load Preset"></select>
              <input id="bp-name-input" class="input-text" type="text" maxlength="28" />
              <button id="bp-fit-btn" class="btn" title="Fit Grid">Fit</button>
              <button id="bp-3d-toggle" class="btn active" title="Toggle 3D GLB Preview">3D Preview</button>
              <button id="bp-clear-btn" class="btn btn-ghost">Clear</button>
            </div>
            <div class="bp-toolbar-right">
              <div id="bp-probe-pill" class="pill ok">PROBE OK</div>
              <button id="bp-launch-btn" class="btn btn-primary">Build &amp; Launch</button>
            </div>
          </div>

          <div class="bp-canvas-host">
            <canvas id="bp-grid-canvas"></canvas>

            <!-- Floating Live 3D GLB Preview Card -->
            <div id="bp-3d-float" class="bp-3d-float panel">
              <div class="bp-3d-head">
                <span>3D FORMA ASSEMBLY</span>
              </div>
              <div id="bp-preview-canvas-host" class="bp-3d-canvas"></div>
            </div>

            <!-- Grid Hints & Selected Part Quick Delete -->
            <div class="bp-grid-overlay-bottom">
              <div class="bp-stats-strip" id="bp-stats-strip"></div>
              <div id="bp-warnings-bar" class="bp-warnings-bar"></div>
            </div>
          </div>
        </section>

        <!-- PARTS PALETTE ON THE RIGHT -->
        <aside class="bp-palette-right panel">
          <div class="panel-header">
            <h2>Rocket Parts</h2>
            <span class="badge">DRAG TO GRID</span>
          </div>
          <div class="bp-palette-hint">
            Drag parts onto grid or beside tanks for <strong>parallel boosters</strong>. Right-click part on grid to delete.
          </div>
          <div class="bp-part-list" id="bp-part-list"></div>
        </aside>
      </div>
    `;

    this.gridCanvas = this.rootEl.querySelector('#bp-grid-canvas');
    this.gridCtx = this.gridCanvas.getContext('2d');

    // Populate Right-Side Draggable Parts Palette
    const paletteEl = this.rootEl.querySelector('#bp-part-list');
    for (const partId of PART_ORDER) {
      const def = PART_CATALOG[partId];
      const card = document.createElement('div');
      card.className = 'part-card';
      card.draggable = true;
      card.dataset.partId = partId;

      const specs = [`${def.dryMass}kg`];
      if (def.fuelCapacity > 0) specs.push(`${def.fuelCapacity}u Fuel`);
      if (def.thrustVac > 0) specs.push(`${(def.thrustVac / 1000).toFixed(0)}kN`);
      if (def.isProbe) specs.push('PROBE');
      if (def.isDecoupler) specs.push('STAGE');
      if (def.isDockingPort) specs.push('DOCK');
      if (def.isLandingGear) specs.push('GEAR');

      card.innerHTML = `
        <div class="part-card-top">
          <span class="part-swatch" style="background:${def.color}"></span>
          <span class="part-name">${def.name}</span>
          <span class="part-cat">${def.category.toUpperCase()}</span>
        </div>
        <div class="part-specs">${specs.join(' · ')}</div>
        <div class="part-desc">${def.description}</div>
      `;

      // Drag from right palette onto massive grid
      card.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/plain', partId);
        this.dragState = { mode: 'new', partId, gx: 0, gy: 0 };
      });
      card.addEventListener('dragend', () => {
        this.dragState = null;
      });
      // Also allow quick click-to-add onto core stack
      card.addEventListener('click', () => {
        const added = this.blueprint.addPart(partId);
        if (added) this.selectedUid = added.uid;
        this.refresh();
      });

      paletteEl.appendChild(card);
    }

    const presetSel = this.rootEl.querySelector('#bp-preset-select');
    this.presets.forEach((p, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = p.name;
      presetSel.appendChild(opt);
    });
    presetSel.addEventListener('change', (e) => {
      const idx = Number(e.target.value);
      if (this.presets[idx]) {
        this.blueprint = this.presets[idx].clone();
        this.selectedUid = null;
        this.refresh();
        this._fitGridToRocket();
      }
    });

    this.rootEl.querySelector('#bp-name-input').addEventListener('input', (e) => {
      this.blueprint.name = e.target.value || 'Custom Rocket';
    });

    this.rootEl.querySelector('#bp-fit-btn').addEventListener('click', () => {
      this._fitGridToRocket();
    });

    const toggle3dBtn = this.rootEl.querySelector('#bp-3d-toggle');
    const float3d = this.rootEl.querySelector('#bp-3d-float');
    toggle3dBtn.addEventListener('click', () => {
      this.show3D = !this.show3D;
      toggle3dBtn.classList.toggle('active', this.show3D);
      float3d.classList.toggle('hidden', !this.show3D);
    });

    this.rootEl.querySelector('#bp-clear-btn').addEventListener('click', () => {
      this.blueprint = new Blueprint('Custom Rocket', []);
      this.selectedUid = null;
      this.refresh();
    });

    this.rootEl.querySelector('#bp-launch-btn').addEventListener('click', () => {
      const analysis = this.blueprint.analyze();
      if (!analysis.launchReady) return;
      if (this.onLaunch) {
        this.onLaunch(this.blueprint.clone());
      }
    });
  }

  _bindGridEvents() {
    const canvas = this.gridCanvas;

    const clientToGrid = (clientX, clientY) => {
      const rect = canvas.getBoundingClientRect();
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      const gx = this.gridCenterX + (sx - rect.width * 0.5) / this.pxPerMeter;
      const gy = this.gridCenterY - (sy - rect.height * 0.5) / this.pxPerMeter;
      return { gx, gy, sx, sy };
    };

    const hitTestPart = (gx, gy) => {
      const analysis = this.blueprint.analyze();
      // Check radial parts first, then core/booster parts
      const ordered = [...analysis.placements].sort((a, b) => (a.radial === b.radial ? 0 : a.radial ? -1 : 1));
      for (const p of ordered) {
        const hw = p.radial ? 1.5 : 1.05;
        if (
          gx >= p.gx - hw &&
          gx <= p.gx + hw &&
          gy >= p.yBottom &&
          gy <= p.yTop
        ) {
          return p;
        }
      }
      return null;
    };

    // HTML5 Drag & Drop from Right Palette onto Grid Canvas
    canvas.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (!this.dragState || this.dragState.mode !== 'new') return;
      const { gx, gy } = clientToGrid(e.clientX, e.clientY);
      const snapped = this._snapToGridOrPort(this.dragState.partId, gx, gy, null);
      this.dragState.gx = snapped.gx;
      this.dragState.gy = snapped.gy;
    });

    canvas.addEventListener('drop', (e) => {
      e.preventDefault();
      const partId = e.dataTransfer.getData('text/plain') || this.dragState?.partId;
      if (!partId || !PART_CATALOG[partId]) return;
      const { gx, gy } = clientToGrid(e.clientX, e.clientY);
      const snapped = this._snapToGridOrPort(partId, gx, gy, null);

      // Normalize if rocket items had been shifted relative to minY
      const minY = this._getMinRawY();
      const item = this.blueprint.addPartAt(
        partId,
        snapped.gx,
        snapped.gy + minY,
        snapped.attachedToUid
      );
      if (item) this.selectedUid = item.uid;
      this.dragState = null;
      this.refresh();
    });

    // Pointer Dragging of Existing Parts + Panning + Right-Click Delete
    canvas.addEventListener('pointerdown', (e) => {
      const { gx, gy } = clientToGrid(e.clientX, e.clientY);
      if (e.button === 2) {
        const hit = hitTestPart(gx, gy);
        if (hit) {
          this.blueprint.removePart(hit.uid);
          if (this.selectedUid === hit.uid) this.selectedUid = null;
          this.refresh();
        }
        return;
      }

      if (e.button === 0) {
        const hit = hitTestPart(gx, gy);
        if (hit) {
          this.selectedUid = hit.uid;
          this.dragState = {
            mode: 'move',
            uid: hit.uid,
            partId: hit.partId,
            gx: hit.gx,
            gy: hit.yBottom,
            offsetX: gx - hit.gx,
            offsetY: gy - hit.yBottom,
          };
        } else {
          this.selectedUid = null;
          this.dragState = {
            mode: 'pan',
            startX: e.clientX,
            startY: e.clientY,
            origCX: this.gridCenterX,
            origCY: this.gridCenterY,
          };
        }
      }
    });

    window.addEventListener('pointermove', (e) => {
      if (!this.rootEl.offsetParent) return;
      const { gx, gy } = clientToGrid(e.clientX, e.clientY);

      if (!this.dragState) {
        const hit = hitTestPart(gx, gy);
        this.hoverUid = hit ? hit.uid : null;
        canvas.style.cursor = hit ? 'grab' : 'crosshair';
        return;
      }

      if (this.dragState.mode === 'pan') {
        const dx = e.clientX - this.dragState.startX;
        const dy = e.clientY - this.dragState.startY;
        this.gridCenterX = this.dragState.origCX - dx / this.pxPerMeter;
        this.gridCenterY = this.dragState.origCY + dy / this.pxPerMeter;
        return;
      }

      if (this.dragState.mode === 'move') {
        const rawX = gx - this.dragState.offsetX;
        const rawY = gy - this.dragState.offsetY;
        const snapped = this._snapToGridOrPort(
          this.dragState.partId,
          rawX,
          rawY,
          this.dragState.uid
        );
        const minY = this._getMinRawY();
        this.blueprint.movePartTo(
          this.dragState.uid,
          snapped.gx,
          snapped.gy + minY
        );
        const item = this.blueprint.items.find((x) => x.uid === this.dragState.uid);
        if (item && snapped.attachedToUid !== undefined) {
          item.attachedToUid = snapped.attachedToUid;
        }
        this.dragState.gx = snapped.gx;
        this.dragState.gy = snapped.gy;
      }
    });

    window.addEventListener('pointerup', () => {
      if (this.dragState && this.dragState.mode === 'move') {
        this.refresh();
      }
      this.dragState = null;
    });

    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.0012);
        this.pxPerMeter = Math.max(
          this.minPPM,
          Math.min(this.maxPPM, this.pxPerMeter * factor)
        );
      },
      { passive: false }
    );

    window.addEventListener('keydown', (e) => {
      if (!this.rootEl.offsetParent) return;
      if (document.activeElement?.tagName === 'INPUT') return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && this.selectedUid) {
        this.blueprint.removePart(this.selectedUid);
        this.selectedUid = null;
        this.refresh();
      }
    });
  }

  _getMinRawY() {
    if (this.blueprint.items.length === 0) return 0;
    return Math.min(...this.blueprint.items.map((it) => it.gy));
  }

  /**
   * Smart magnetic snap: snaps to top/bottom stack nodes, parallel booster columns (±2.0m),
   * or radial host tank attachment points, falling back to 0.2m grid snap.
   */
  _snapToGridOrPort(partId, rawGx, rawGy, excludeUid) {
    const def = PART_CATALOG[partId];
    if (!def) return { gx: rawGx, gy: rawGy, attachedToUid: null };

    const analysis = this.blueprint.analyze();
    const others = analysis.placements.filter((p) => p.uid !== excludeUid && !p.radial);

    if (others.length === 0) {
      return {
        gx: Math.round(rawGx * 2) / 2,
        gy: Math.round(rawGy * 5) / 5,
        attachedToUid: null,
      };
    }

    if (def.radial) {
      let bestHost = others[0];
      let bestDist = Infinity;
      for (const o of others) {
        const d = Math.hypot(rawGx - o.gx, rawGy + def.height * 0.5 - o.yCenter);
        if (d < bestDist) {
          bestDist = d;
          bestHost = o;
        }
      }
      return {
        gx: bestHost.gx,
        gy: Math.max(bestHost.yBottom, Math.min(bestHost.yTop - 0.5, Math.round(rawGy * 5) / 5)),
        attachedToUid: bestHost.uid,
      };
    }

    // Check magnetic snap to open vertical stack ports or parallel booster sides
    let bestSnap = null;
    let bestDist = 0.85; // snap threshold in meters

    for (const o of others) {
      // Snap on top of o
      const dTop = Math.hypot(rawGx - o.gx, rawGy - o.yTop);
      if (dTop < bestDist) {
        bestDist = dTop;
        bestSnap = { gx: o.gx, gy: o.yTop, attachedToUid: null };
      }
      // Snap underneath o
      const dBot = Math.hypot(rawGx - o.gx, rawGy + def.height - o.yBottom);
      if (dBot < bestDist) {
        bestDist = dBot;
        bestSnap = { gx: o.gx, gy: o.yBottom - def.height, attachedToUid: null };
      }
      // Snap beside o (left or right parallel booster column!)
      for (const side of [-2.0, 2.0]) {
        const targetGx = Math.round((o.gx + side) * 10) / 10;
        const dx = Math.abs(rawGx - targetGx);
        const yAligned = Math.round(rawGy * 5) / 5;
        const yOverlap = Math.min(yAligned + def.height, o.yTop) - Math.max(yAligned, o.yBottom);
        if (dx < 0.75 && yOverlap > 0.25 && dx < bestDist) {
          bestDist = dx;
          // Align bottom with host bottom if close
          const gySnap = Math.abs(rawGy - o.yBottom) < 0.45 ? o.yBottom : yAligned;
          bestSnap = { gx: targetGx, gy: gySnap, attachedToUid: null };
        }
      }
    }

    if (bestSnap) return bestSnap;

    return {
      gx: Math.round(rawGx * 5) / 5,
      gy: Math.round(rawGy * 5) / 5,
      attachedToUid: null,
    };
  }

  _fitGridToRocket() {
    const analysis = this.blueprint.analyze();
    if (analysis.placements.length === 0) {
      this.gridCenterX = 0;
      this.gridCenterY = 5;
      this.pxPerMeter = 36;
      return;
    }
    const h = Math.max(4, analysis.totalHeight);
    this.gridCenterX = 0;
    this.gridCenterY = h * 0.5;
    const hostH = this.gridCanvas.clientHeight || 520;
    this.pxPerMeter = Math.max(18, Math.min(54, (hostH * 0.65) / h));
  }

  _init3DPreview() {
    const host = this.rootEl.querySelector('#bp-preview-canvas-host');
    this.previewScene = new THREE.Scene();
    this.previewScene.background = new THREE.Color(0x160d09);

    this.previewCamera = new THREE.PerspectiveCamera(42, 1, 0.2, 200);
    this.previewRenderer = new THREE.WebGLRenderer({ antialias: true });
    this.previewRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    host.appendChild(this.previewRenderer.domElement);

    const keyLight = new THREE.DirectionalLight(0xffcf99, 2.3);
    keyLight.position.set(8, 14, 10);
    this.previewScene.add(keyLight);

    const fillLight = new THREE.HemisphereLight(0xffa96b, 0x261410, 0.9);
    this.previewScene.add(fillLight);

    const grid = new THREE.GridHelper(12, 12, 0x854422, 0x2d180e);
    this.previewScene.add(grid);
  }

  refresh() {
    const analysis = this.blueprint.analyze();
    this.rootEl.querySelector('#bp-name-input').value = this.blueprint.name;

    const probePill = this.rootEl.querySelector('#bp-probe-pill');
    if (analysis.hasProbe) {
      probePill.className = 'pill ok';
      probePill.textContent = 'PROBE OK';
    } else {
      probePill.className = 'pill err';
      probePill.textContent = 'NO PROBE — LOCKED';
    }

    const statsStrip = this.rootEl.querySelector('#bp-stats-strip');
    statsStrip.innerHTML = `
      <span><b>Parts:</b> ${analysis.connectedParts.length}/${analysis.placements.length}</span>
      <span><b>Fuel:</b> ${analysis.fuelCapacity}u</span>
      <span><b>Mass:</b> ${(analysis.wetMass / 1000).toFixed(2)}t</span>
      <span><b>TWR:</b> <b class="${analysis.twrSL >= 1.0 ? 'good' : 'bad'}">${analysis.twrSL.toFixed(2)}</b></span>
      <span><b>Δv:</b> ${Math.round(analysis.deltaV)} m/s</span>
      <span><b>Landing Max:</b> ${analysis.safeLandingSpeed} m/s</span>
    `;

    const warnBar = this.rootEl.querySelector('#bp-warnings-bar');
    warnBar.innerHTML = analysis.warnings
      .map((w) => `<span class="bp-warn-chip">${w}</span>`)
      .join('');

    const launchBtn = this.rootEl.querySelector('#bp-launch-btn');
    launchBtn.disabled = !analysis.launchReady;

    this.rebuild3DPreview(analysis);
  }

  rebuild3DPreview(analysis = this.blueprint.analyze()) {
    if (!this.previewScene) return;
    if (this.previewGroup) {
      this.previewScene.remove(this.previewGroup);
      this.previewGroup = null;
    }
    const built = this.meshBuilder.buildRocketGroup(analysis);
    built.comMarker.visible = analysis.connectedParts.length > 0;
    this.previewGroup = built.root;
    this.previewScene.add(this.previewGroup);

    const h = Math.max(4, analysis.totalHeight);
    const dist = Math.max(8, h * 1.48);
    this.previewCamera.position.set(dist * 0.72, h * 0.52 + 1.2, dist * 0.88);
    this.previewCamera.lookAt(0, h * 0.48, 0);
  }

  _renderGridCanvas() {
    const canvas = this.gridCanvas;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w <= 0 || h <= 0) return;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }

    const ctx = this.gridCtx;
    ctx.save();
    ctx.scale(dpr, dpr);

    // Rich dark espresso blueprint grid background
    ctx.fillStyle = '#120a07';
    ctx.fillRect(0, 0, w, h);

    const toSX = (gx) => w * 0.5 + (gx - this.gridCenterX) * this.pxPerMeter;
    const toSY = (gy) => h * 0.5 - (gy - this.gridCenterY) * this.pxPerMeter;

    // Grid lines (1m major, 0.5m minor when zoomed in)
    const minGx = Math.floor(this.gridCenterX - (w * 0.5) / this.pxPerMeter) - 1;
    const maxGx = Math.ceil(this.gridCenterX + (w * 0.5) / this.pxPerMeter) + 1;
    const minGy = Math.floor(this.gridCenterY - (h * 0.5) / this.pxPerMeter) - 1;
    const maxGy = Math.ceil(this.gridCenterY + (h * 0.5) / this.pxPerMeter) + 1;

    ctx.lineWidth = 1;
    for (let gx = minGx; gx <= maxGx; gx++) {
      const x = toSX(gx);
      ctx.strokeStyle =
        gx === 0
          ? 'rgba(249, 115, 22, 0.35)'
          : gx % 2 === 0
          ? 'rgba(244, 148, 72, 0.10)'
          : 'rgba(244, 148, 72, 0.04)';
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let gy = minGy; gy <= maxGy; gy++) {
      const y = toSY(gy);
      ctx.strokeStyle =
        gy === 0
          ? 'rgba(251, 191, 36, 0.32)'
          : gy % 2 === 0
          ? 'rgba(244, 148, 72, 0.10)'
          : 'rgba(244, 148, 72, 0.04)';
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    const analysis = this.blueprint.analyze();

    // Draw open snap ports while dragging
    if (this.dragState && (this.dragState.mode === 'new' || this.dragState.mode === 'move')) {
      ctx.fillStyle = 'rgba(251, 191, 36, 0.45)';
      for (const p of analysis.placements) {
        if (p.uid === this.dragState.uid || p.radial) continue;
        for (const [px, py] of [
          [p.gx, p.yTop],
          [p.gx, p.yBottom],
          [p.gx - 2, p.yBottom],
          [p.gx + 2, p.yBottom],
        ]) {
          ctx.beginPath();
          ctx.arc(toSX(px), toSY(py), 4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // Draw all placed parts on the grid (non-radial first, then radial)
    const drawOrder = [...analysis.placements].sort((a, b) =>
      a.radial === b.radial ? 0 : a.radial ? 1 : -1
    );

    for (const p of drawOrder) {
      this._drawGridPart(
        ctx,
        p,
        toSX,
        toSY,
        p.uid === this.selectedUid,
        p.uid === this.hoverUid
      );
    }

    // Draw Ghost when dragging new part from Right Palette
    if (this.dragState && this.dragState.mode === 'new') {
      const def = PART_CATALOG[this.dragState.partId];
      if (def) {
        ctx.save();
        ctx.globalAlpha = 0.6;
        this._drawGridPart(
          ctx,
          {
            uid: 'ghost',
            partId: def.id,
            def,
            gx: this.dragState.gx,
            yBottom: this.dragState.gy,
            yTop: this.dragState.gy + def.height,
            radial: Boolean(def.radial),
            connected: true,
          },
          toSX,
          toSY,
          true,
          false
        );
        ctx.restore();
      }
    }

    // Draw CoM marker on grid
    if (analysis.connectedParts.length > 0) {
      const cx = toSX(0);
      const cy = toSY(analysis.comWetY);
      ctx.strokeStyle = '#fbbf24';
      ctx.fillStyle = '#fbbf24';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, 6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.font = 'bold 10px Inter, sans-serif';
      ctx.fillText('CoM', cx + 9, cy + 3);
    }

    ctx.restore();
  }

  _drawGridPart(ctx, p, toSX, toSY, isSelected, isHover) {
    const xCenter = toSX(p.gx);
    const yTop = toSY(p.yTop);
    const yBot = toSY(p.yBottom);
    const hPx = Math.max(8, yBot - yTop);
    const wPx = 2.0 * this.pxPerMeter;

    const strokeCol = !p.connected
      ? '#fb7185'
      : isSelected
      ? '#fde68a'
      : isHover
      ? '#fb923c'
      : 'rgba(254, 215, 170, 0.45)';

    ctx.save();
    if (!p.connected) ctx.setLineDash([4, 3]);
    ctx.lineWidth = isSelected ? 2.2 : 1.2;

    if (p.partId === 'nose_cone') {
      ctx.fillStyle = '#ede4da';
      ctx.strokeStyle = strokeCol;
      ctx.beginPath();
      ctx.moveTo(xCenter, yTop);
      ctx.lineTo(xCenter - wPx * 0.5, yBot);
      ctx.lineTo(xCenter + wPx * 0.5, yBot);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Carbon tip
      ctx.fillStyle = '#27272a';
      ctx.beginPath();
      ctx.moveTo(xCenter, yTop);
      ctx.lineTo(xCenter - wPx * 0.14, yTop + hPx * 0.25);
      ctx.lineTo(xCenter + wPx * 0.14, yTop + hPx * 0.25);
      ctx.closePath();
      ctx.fill();
    } else if (p.partId === 'probe_core') {
      ctx.fillStyle = '#d99b26';
      ctx.strokeStyle = strokeCol;
      ctx.fillRect(xCenter - wPx * 0.5, yTop, wPx, hPx);
      ctx.strokeRect(xCenter - wPx * 0.5, yTop, wPx, hPx);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(xCenter - wPx * 0.46, yTop + hPx * 0.42, wPx * 0.92, Math.max(2, hPx * 0.16));
    } else if (p.partId === 'docking_port') {
      ctx.fillStyle = '#94a3b8';
      ctx.strokeStyle = strokeCol;
      ctx.fillRect(xCenter - wPx * 0.46, yTop + hPx * 0.2, wPx * 0.92, hPx * 0.8);
      ctx.strokeRect(xCenter - wPx * 0.46, yTop + hPx * 0.2, wPx * 0.92, hPx * 0.8);
      ctx.fillStyle = '#34d399';
      ctx.fillRect(xCenter - wPx * 0.38, yTop, wPx * 0.76, Math.max(3, hPx * 0.25));
    } else if (p.partId === 'decoupler') {
      ctx.fillStyle = '#27272a';
      ctx.strokeStyle = strokeCol;
      ctx.fillRect(xCenter - wPx * 0.5, yTop, wPx, hPx);
      ctx.fillStyle = '#f97316';
      ctx.fillRect(xCenter - wPx * 0.48, yTop + hPx * 0.3, wPx * 0.96, hPx * 0.4);
      ctx.strokeRect(xCenter - wPx * 0.5, yTop, wPx, hPx);
    } else if (p.partId === 'fuel_tank_small' || p.partId === 'fuel_tank_large') {
      ctx.fillStyle = '#e7dfd6';
      ctx.strokeStyle = strokeCol;
      ctx.fillRect(xCenter - wPx * 0.5, yTop, wPx, hPx);
      ctx.fillStyle = p.def.color;
      ctx.fillRect(xCenter - wPx * 0.5, yTop + hPx * 0.35, wPx, hPx * 0.14);
      ctx.strokeRect(xCenter - wPx * 0.5, yTop, wPx, hPx);
      ctx.fillStyle = '#1c120d';
      ctx.font = 'bold 10px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`${p.def.fuelCapacity}u`, xCenter, yTop + hPx * 0.65);
      ctx.textAlign = 'left';
    } else if (p.partId === 'engine_main' || p.partId === 'engine_vac') {
      ctx.fillStyle = '#3f3f46';
      ctx.strokeStyle = strokeCol;
      ctx.fillRect(xCenter - wPx * 0.5, yTop, wPx, hPx * 0.22);
      ctx.beginPath();
      ctx.moveTo(xCenter - wPx * 0.24, yTop + hPx * 0.22);
      ctx.lineTo(xCenter + wPx * 0.24, yTop + hPx * 0.22);
      ctx.lineTo(xCenter + (p.partId === 'engine_vac' ? wPx * 0.45 : wPx * 0.38), yBot);
      ctx.lineTo(xCenter - (p.partId === 'engine_vac' ? wPx * 0.45 : wPx * 0.38), yBot);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (p.partId === 'fin_stabilizer') {
      ctx.fillStyle = '#e2e8f0';
      ctx.strokeStyle = strokeCol;
      const finW = 0.95 * this.pxPerMeter;
      for (const s of [-1, 1]) {
        const bx = xCenter + s * wPx * 0.5;
        ctx.beginPath();
        ctx.moveTo(bx, yTop + hPx * 0.1);
        ctx.lineTo(bx + s * finW, yBot);
        ctx.lineTo(bx, yBot);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    } else if (p.partId === 'landing_gear') {
      ctx.strokeStyle = !p.connected ? '#fb7185' : '#fb923c';
      ctx.lineWidth = 3;
      const legReachX = 1.05 * this.pxPerMeter;
      const legDropY = 1.82 * this.pxPerMeter;
      for (const s of [-1, 1]) {
        const bx = xCenter + s * wPx * 0.48;
        ctx.beginPath();
        ctx.moveTo(bx, yBot - 4);
        ctx.lineTo(bx + s * legReachX, yBot + legDropY);
        ctx.stroke();
        ctx.strokeStyle = '#fbbf24';
        ctx.beginPath();
        ctx.moveTo(bx + s * legReachX - 7, yBot + legDropY);
        ctx.lineTo(bx + s * legReachX + 7, yBot + legDropY);
        ctx.stroke();
        ctx.strokeStyle = !p.connected ? '#fb7185' : '#fb923c';
      }
    }

    if (!p.connected) {
      ctx.fillStyle = '#fecdd3';
      ctx.font = 'bold 9px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('UNCONNECTED', xCenter, yTop - 4);
      ctx.textAlign = 'left';
    }
    ctx.restore();
  }

  renderPreview(dt) {
    if (!this.rootEl.offsetParent) return;
    this._renderGridCanvas();

    if (!this.show3D || !this.previewRenderer) return;
    const host = this.rootEl.querySelector('#bp-preview-canvas-host');
    const w = host.clientWidth;
    const h = Math.max(1, host.clientHeight);
    if (w > 0 && h > 0) {
      this.previewCamera.aspect = w / h;
      this.previewCamera.updateProjectionMatrix();
      this.previewRenderer.setSize(w, h, false);
    }
    if (this.previewGroup) {
      this._previewAngle += dt * 0.55;
      this.previewGroup.rotation.y = this._previewAngle;
    }
    this.previewRenderer.render(this.previewScene, this.previewCamera);
  }
}
