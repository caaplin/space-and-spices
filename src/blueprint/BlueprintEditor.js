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

    this.previewScene = null;
    this.previewCamera = null;
    this.previewRenderer = null;
    this.previewGroup = null;
    this.meshBuilder = new RocketMeshBuilder(assetLoader);
    this._previewAngle = 0.4;

    this._renderLayout();
    this._init3DPreview();
    this.refresh();
  }

  _renderLayout() {
    this.rootEl.innerHTML = `
      <div class="bp-shell">
        <aside class="bp-palette panel">
          <div class="panel-header">
            <h2>Rocket Parts</h2>
            <span class="badge">FORMA GLB</span>
          </div>
          <div class="bp-part-list" id="bp-part-list"></div>
        </aside>

        <section class="bp-bay panel">
          <div class="bp-toolbar">
            <div class="bp-toolbar-left">
              <label class="field-label">Preset</label>
              <select id="bp-preset-select" class="input-select"></select>
              <label class="field-label">Name</label>
              <input id="bp-name-input" class="input-text" type="text" maxlength="28" />
            </div>
            <div class="bp-toolbar-right">
              <button id="bp-clear-btn" class="btn btn-ghost">Clear</button>
            </div>
          </div>

          <div class="bp-workspace">
            <div class="bp-schematic">
              <div class="subhead">Blueprint Schematic (Top → Bottom)</div>
              <div id="bp-visual-diagram" class="bp-visual-diagram"></div>
              <div id="bp-stack-list" class="bp-stack-list"></div>
            </div>
            <div class="bp-preview-wrap">
              <div class="subhead">3D Assembly Preview (Yellow = CoM)</div>
              <div id="bp-preview-canvas-host" class="bp-preview-canvas"></div>
            </div>
          </div>
        </section>

        <aside class="bp-specs panel">
          <div class="panel-header">
            <h2>Engineering Specs</h2>
          </div>
          <div id="bp-probe-banner" class="probe-banner"></div>
          <div id="bp-stats-grid" class="stats-grid"></div>
          <div id="bp-warnings" class="bp-warnings"></div>
          <div class="bp-launch-footer">
            <button id="bp-launch-btn" class="btn btn-primary btn-lg">
              Build &amp; Launch to Pad
            </button>
          </div>
        </aside>
      </div>
    `;

    // Populate palette
    const paletteEl = this.rootEl.querySelector('#bp-part-list');
    for (const partId of PART_ORDER) {
      const def = PART_CATALOG[partId];
      const card = document.createElement('button');
      card.className = 'part-card';
      card.type = 'button';

      const specLine = [];
      specLine.push(`${def.dryMass} kg`);
      if (def.fuelCapacity > 0) specLine.push(`${def.fuelCapacity}u Fuel`);
      if (def.thrustVac > 0) specLine.push(`${(def.thrustVac / 1000).toFixed(0)} kN`);
      if (def.isProbe) specLine.push('CONTROL');
      if (def.radial) specLine.push('RADIAL x4');

      card.innerHTML = `
        <div class="part-card-top">
          <span class="part-swatch" style="background:${def.color}"></span>
          <span class="part-name">${def.name}</span>
          <span class="part-cat">${def.category.toUpperCase()}</span>
        </div>
        <div class="part-specs">${specLine.join(' · ')}</div>
        <div class="part-desc">${def.description}</div>
      `;
      card.addEventListener('click', () => {
        this.blueprint.addPart(partId);
        this.refresh();
      });
      paletteEl.appendChild(card);
    }

    // Presets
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
        this.refresh();
      }
    });

    const nameInput = this.rootEl.querySelector('#bp-name-input');
    nameInput.addEventListener('input', (e) => {
      this.blueprint.name = e.target.value || 'Custom Rocket';
    });

    this.rootEl.querySelector('#bp-clear-btn').addEventListener('click', () => {
      this.blueprint = new Blueprint('Custom Rocket', []);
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

    const grid = new THREE.GridHelper(10, 10, 0x854422, 0x2d180e);
    this.previewScene.add(grid);
  }

  refresh() {
    const analysis = this.blueprint.analyze();
    this.rootEl.querySelector('#bp-name-input').value = this.blueprint.name;

    // Stack schematic
    const stackEl = this.rootEl.querySelector('#bp-stack-list');
    stackEl.innerHTML = '';

    if (analysis.placements.length === 0) {
      stackEl.innerHTML = `
        <div class="bp-empty">
          Click parts on the left to assemble your rocket.<br/>
          Tip: Add a <strong>Probe Core</strong> to enable flight controls!
        </div>
      `;
    } else {
      for (const p of analysis.placements) {
        const row = document.createElement('div');
        row.className = `stack-item ${p.def.isProbe ? 'stack-probe' : ''} ${p.radial ? 'stack-radial' : ''}`;
        const fuelInfo = p.def.fuelCapacity > 0 ? `${p.def.fuelCapacity}u fuel` : `${p.def.dryMass} kg`;
        row.innerHTML = `
          <div class="stack-item-main">
            <span class="part-swatch" style="background:${p.def.color}"></span>
            <div>
              <div class="stack-item-title">${p.def.shortName} ${p.radial ? '(Radial)' : ''}</div>
              <div class="stack-item-sub">${fuelInfo} · y=${p.yBottom.toFixed(1)}..${p.yTop.toFixed(1)}m</div>
            </div>
          </div>
          <div class="stack-item-actions">
            ${
              p.radial
                ? ''
                : `<button class="icon-btn" data-act="up" title="Move Up">↑</button>
                   <button class="icon-btn" data-act="down" title="Move Down">↓</button>`
            }
            <button class="icon-btn danger" data-act="del" title="Remove">✕</button>
          </div>
        `;
        row.querySelector('[data-act="up"]')?.addEventListener('click', () => {
          this.blueprint.moveStackPart(p.uid, -1);
          this.refresh();
        });
        row.querySelector('[data-act="down"]')?.addEventListener('click', () => {
          this.blueprint.moveStackPart(p.uid, 1);
          this.refresh();
        });
        row.querySelector('[data-act="del"]').addEventListener('click', () => {
          this.blueprint.removePart(p.uid);
          this.refresh();
        });
        stackEl.appendChild(row);
      }
    }

    // Probe banner
    const probeBanner = this.rootEl.querySelector('#bp-probe-banner');
    if (analysis.hasProbe) {
      probeBanner.className = 'probe-banner ok';
      probeBanner.textContent = 'PROBE CORE INSTALLED — Full WASD & Engine Control';
    } else {
      probeBanner.className = 'probe-banner err';
      probeBanner.textContent = 'NO PROBE CORE — Rocket Will Be Uncontrollable!';
    }

    // Visual Blueprint SVG Cross-Section showing every attached part
    this._renderBlueprintDiagram(analysis);

    // Engineering stats
    const statsEl = this.rootEl.querySelector('#bp-stats-grid');
    statsEl.innerHTML = `
      <div class="stat-cell"><span>Height</span><strong>${analysis.totalHeight.toFixed(1)} m</strong></div>
      <div class="stat-cell"><span>Fuel</span><strong>${analysis.fuelCapacity} u</strong></div>
      <div class="stat-cell"><span>Wet Mass</span><strong>${analysis.wetMass.toLocaleString()} kg</strong></div>
      <div class="stat-cell"><span>Liftoff TWR</span><strong class="${analysis.twrSL >= 1.0 ? 'good' : 'bad'}">${analysis.twrSL.toFixed(2)}</strong></div>
      <div class="stat-cell"><span>Est. Δv</span><strong>${Math.round(analysis.deltaV).toLocaleString()} m/s</strong></div>
      <div class="stat-cell"><span>Touchdown Max</span><strong class="${analysis.hasLandingGear ? 'good' : ''}">${analysis.safeLandingSpeed} m/s</strong></div>
    `;

    // Warnings
    const warnEl = this.rootEl.querySelector('#bp-warnings');
    warnEl.innerHTML = analysis.warnings
      .map((w) => `<div class="bp-warn-item">${w}</div>`)
      .join('');

    const launchBtn = this.rootEl.querySelector('#bp-launch-btn');
    launchBtn.disabled = !analysis.launchReady;

    // Rebuild 3D preview assembly
    this.rebuild3DPreview(analysis);
  }

  _renderBlueprintDiagram(analysis) {
    const host = this.rootEl.querySelector('#bp-visual-diagram');
    if (!host) return;
    if (analysis.placements.length === 0) {
      host.innerHTML = '';
      return;
    }

    const totalH = Math.max(4, analysis.totalHeight);
    const scale = 110 / totalH;
    const cx = 70;
    const bottomY = 128;
    const shapes = [];

    for (const p of analysis.placements) {
      const yTop = bottomY - p.yTop * scale;
      const yBot = bottomY - p.yBottom * scale;
      const h = Math.max(4, yBot - yTop);
      const w = 22;

      if (p.partId === 'nose_cone') {
        shapes.push(`<polygon points="${cx},${yTop} ${cx - w / 2},${yBot} ${cx + w / 2},${yBot}" fill="#f5ede4" stroke="#f97316" stroke-width="1"/>`);
      } else if (p.partId === 'probe_core') {
        shapes.push(`<rect x="${cx - w / 2}" y="${yTop}" width="${w}" height="${h}" rx="2" fill="#d99b26" stroke="#fde68a" stroke-width="1"/>`);
      } else if (p.partId === 'fuel_tank_small' || p.partId === 'fuel_tank_large') {
        shapes.push(`<rect x="${cx - w / 2}" y="${yTop}" width="${w}" height="${h}" rx="2" fill="${p.def.color}" fill-opacity="0.85" stroke="#fed7aa" stroke-width="1"/>`);
      } else if (p.partId === 'engine_main' || p.partId === 'engine_vac') {
        shapes.push(`<polygon points="${cx - w * 0.42},${yTop} ${cx + w * 0.42},${yTop} ${cx + w * 0.55},${yBot} ${cx - w * 0.55},${yBot}" fill="#52525b" stroke="#fdba74" stroke-width="1"/>`);
      } else if (p.partId === 'fin_stabilizer') {
        shapes.push(`<polygon points="${cx - w / 2},${yTop + 2} ${cx - w / 2 - 12},${yBot} ${cx - w / 2},${yBot}" fill="#e2e8f0" stroke="#f97316" stroke-width="0.8"/>`);
        shapes.push(`<polygon points="${cx + w / 2},${yTop + 2} ${cx + w / 2 + 12},${yBot} ${cx + w / 2},${yBot}" fill="#e2e8f0" stroke="#f97316" stroke-width="0.8"/>`);
      } else if (p.partId === 'landing_gear') {
        const legBot = Math.min(138, yBot + 1.8 * scale);
        shapes.push(`<line x1="${cx - w / 2}" y1="${yBot - 2}" x2="${cx - w / 2 - 13}" y2="${legBot}" stroke="#fb923c" stroke-width="2.2"/>`);
        shapes.push(`<line x1="${cx + w / 2}" y1="${yBot - 2}" x2="${cx + w / 2 + 13}" y2="${legBot}" stroke="#fb923c" stroke-width="2.2"/>`);
        shapes.push(`<line x1="${cx - w / 2 - 16}" y1="${legBot}" x2="${cx - w / 2 - 10}" y2="${legBot}" stroke="#fbbf24" stroke-width="2.4"/>`);
        shapes.push(`<line x1="${cx + w / 2 + 10}" y1="${legBot}" x2="${cx + w / 2 + 16}" y2="${legBot}" stroke="#fbbf24" stroke-width="2.4"/>`);
      }
    }

    host.innerHTML = `<svg viewBox="0 0 140 144" class="bp-svg">${shapes.join('')}</svg>`;
  }

  rebuild3DPreview(analysis = this.blueprint.analyze()) {
    if (!this.previewScene) return;
    if (this.previewGroup) {
      this.previewScene.remove(this.previewGroup);
      this.previewGroup = null;
    }
    const built = this.meshBuilder.buildRocketGroup(analysis);
    built.comMarker.visible = analysis.placements.length > 0;
    this.previewGroup = built.root;
    this.previewScene.add(this.previewGroup);

    const h = Math.max(4, analysis.totalHeight);
    const dist = Math.max(7, h * 1.45);
    this.previewCamera.position.set(dist * 0.72, h * 0.55 + 1.2, dist * 0.88);
    this.previewCamera.lookAt(0, h * 0.48, 0);
  }

  renderPreview(dt) {
    if (!this.previewRenderer || !this.rootEl.offsetParent) return;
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
