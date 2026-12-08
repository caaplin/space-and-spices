import * as THREE from 'three';

/**
 * Builds Three.js scene hierarchies for RocketEntity instances using Forma GLB parts,
 * animated engine exhaust plumes, deployable landing gear pivots, CoM marker, and
 * class-tinted atmospheric reentry plasma sheath.
 */
export class RocketMeshBuilder {
  constructor(assetLoader) {
    this.assetLoader = assetLoader;
  }

  buildRocketGroup(analysis) {
    const root = new THREE.Group();
    const engines = [];
    const gearPivots = [];

    for (const p of analysis.placements) {
      if (p.radial) {
        const count = p.def.radialCount || 4;
        for (let i = 0; i < count; i++) {
          const angle = (i / count) * Math.PI * 2;
          const radialRoot = new THREE.Group();
          radialRoot.position.set(0, p.yBottom, 0);
          radialRoot.rotation.y = angle;

          const hingePivot = new THREE.Group();
          hingePivot.position.set(0.96, 0, 0);
          const partMesh = this.assetLoader.instantiate(p.def.glbPath);
          hingePivot.add(partMesh);
          radialRoot.add(hingePivot);
          root.add(radialRoot);

          if (p.def.isLandingGear) {
            gearPivots.push(hingePivot);
          }
        }
        continue;
      }

      const partMesh = this.assetLoader.instantiate(p.def.glbPath);
      partMesh.position.set(0, p.yBottom, 0);
      root.add(partMesh);

      if (p.def.category === 'engine') {
        const plume = this._createPlumeMesh(p.def.id === 'engine_vac');
        plume.position.set(0, p.yBottom + 0.05, 0);
        plume.visible = false;
        root.add(plume);
        engines.push({ plume, isVac: p.def.id === 'engine_vac' });
      }
    }

    const comGeom = new THREE.TorusGeometry(1.18, 0.035, 8, 32);
    const comMat = new THREE.MeshBasicMaterial({
      color: 0xffc83d,
      transparent: true,
      opacity: 0.75,
    });
    const comMarker = new THREE.Mesh(comGeom, comMat);
    comMarker.rotation.x = Math.PI * 0.5;
    comMarker.position.y = analysis.comWetY;
    comMarker.visible = false;
    root.add(comMarker);

    const plasmaH = Math.max(4, analysis.totalHeight * 0.75);
    const plasmaGeom = new THREE.ConeGeometry(1.55, plasmaH, 24, 1, true);
    plasmaGeom.translate(0, analysis.totalHeight - plasmaH * 0.35, 0);
    const plasmaMat = new THREE.MeshBasicMaterial({
      color: 0xff7b29,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const reentryPlasma = new THREE.Mesh(plasmaGeom, plasmaMat);
    reentryPlasma.visible = false;
    root.add(reentryPlasma);

    return {
      root,
      engines,
      comMarker,
      reentryPlasma,
      gearPivots,
    };
  }

  _createPlumeMesh(isVac) {
    const group = new THREE.Group();

    const hOuter = isVac ? 7.5 : 9.0;
    const g1 = new THREE.ConeGeometry(isVac ? 0.82 : 0.66, hOuter, 20, 1, true);
    g1.rotateX(Math.PI);
    g1.translate(0, -hOuter * 0.5, 0);

    const outerMat = new THREE.MeshBasicMaterial({
      color: isVac ? 0x5cc8ff : 0xff8a2b,
      transparent: true,
      opacity: 0.52,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const outerMesh = new THREE.Mesh(g1, outerMat);
    group.add(outerMesh);

    const hInner = isVac ? 3.8 : 4.6;
    const g2 = new THREE.ConeGeometry(isVac ? 0.42 : 0.36, hInner, 16, 1, true);
    g2.rotateX(Math.PI);
    g2.translate(0, -hInner * 0.5, 0);
    const innerMat = new THREE.MeshBasicMaterial({
      color: isVac ? 0xd8f3ff : 0xfff1a8,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const innerMesh = new THREE.Mesh(g2, innerMat);
    group.add(innerMesh);

    return group;
  }

  updateRocketVisual(visual, entity, timeSec, showCom = false) {
    visual.comMarker.visible = showCom;
    visual.comMarker.position.y = entity.comY;

    // Smoothly animate landing gear deploy/retract around local Z hinge
    const targetGearRot = entity.gearDeployed ? 0.0 : 1.35;
    for (const gp of visual.gearPivots) {
      gp.rotation.z += (targetGearRot - gp.rotation.z) * 0.18;
    }

    const firing = entity.engineOn && entity.currentThrust > 10 && !entity.crashed;
    const flicker = 0.92 + 0.16 * Math.sin(timeSec * 48 + entity.id.length);
    const vacExpand = 1.0 + (1.0 - entity.currentPressure) * 0.65;

    for (const eng of visual.engines) {
      eng.plume.visible = firing;
      if (firing) {
        const sLen = Math.max(0.25, entity.throttle) * flicker;
        const sRad = Math.sqrt(Math.max(0.25, entity.throttle)) * vacExpand;
        eng.plume.scale.set(sRad, sLen, sRad);
      }
    }

    if (visual.reentryPlasma) {
      const prox = entity.proximity;
      const heat = prox?.hasReentryBurn ? prox.reentryIntensity || 0 : 0;
      visual.reentryPlasma.visible = heat > 0.03 && !entity.landed && !entity.crashed;
      if (visual.reentryPlasma.visible) {
        visual.reentryPlasma.material.color.setHex(prox.burnColor ?? 0xff7b29);
        visual.reentryPlasma.material.opacity = Math.min(0.78, heat * 0.68 * flicker);
        const pulse = 0.96 + 0.08 * Math.sin(timeSec * 36);
        visual.reentryPlasma.scale.set(pulse, 1, pulse);
      }
    }
  }
}
