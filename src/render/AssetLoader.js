import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { PART_CATALOG } from '../parts/partCatalog.js';

/**
 * Loads and caches all Forma-generated .glb models from assets/.
 */
export class AssetLoader {
  constructor() {
    this.loader = new GLTFLoader();
    this.cache = new Map();
    this.loadingPromise = null;
  }

  async preloadAll() {
    if (this.loadingPromise) return this.loadingPromise;

    const paths = new Set(
      Object.values(PART_CATALOG).map((p) => p.glbPath)
    );
    paths.add('assets/launchpad.glb');

    this.loadingPromise = Promise.all(
      [...paths].map((path) => this.loadGLB(path))
    );
    return this.loadingPromise;
  }

  async loadGLB(path) {
    if (this.cache.has(path)) {
      return this.cache.get(path);
    }
    try {
      const gltf = await this.loader.loadAsync(path);
      const root = gltf.scene || gltf.scenes[0];
      root.traverse((obj) => {
        if (obj.isMesh) {
          obj.castShadow = true;
          obj.receiveShadow = true;
        }
      });
      this.cache.set(path, root);
      return root;
    } catch (err) {
      console.warn(`AssetLoader: Failed loading ${path}, using procedural fallback`, err);
      const fallback = this._createFallbackMesh(path);
      this.cache.set(path, fallback);
      return fallback;
    }
  }

  instantiate(path) {
    const proto = this.cache.get(path);
    if (!proto) {
      return this._createFallbackMesh(path);
    }
    return proto.clone(true);
  }

  _createFallbackMesh(path) {
    const g = new THREE.Group();
    const geom = new THREE.CylinderGeometry(0.95, 0.95, 1.5, 16);
    const mat = new THREE.MeshStandardMaterial({ color: 0x8ea4c8, roughness: 0.4 });
    const m = new THREE.Mesh(geom, mat);
    m.position.y = 0.75;
    g.add(m);
    g.name = `fallback_${path}`;
    return g;
  }
}
