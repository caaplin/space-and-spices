# AETHERIA — Three.js Space Flight Simulator (v1)

A modular Three.js space flight simulator featuring a Pumpkin Spice & sunset aesthetic, Forma-built 3D GLB rocket parts (including decouplers, docking ports, and deployable landing gear), a revamped massive-grid drag-and-drop Blueprint Builder with parallel boosters & connectivity validation, right-click stage detachment, in-orbit docking, a realistic-ratio solar system (**Sun**, **Venus**, **Earth**, **Moon**, **Mars**) with class-based atmospheric reentry burns, multi-SOI trajectory propagation, Time-Lapse Warp-to-Point, reentry horizon-lock camera alignment, landing/docking achievements, and quadtree/sector spatial chunking.

**Live Hosting (GitHub Pages):** `https://caaplin.github.io/space-and-spices/`

## Quick Start

Serve the project over a local HTTP server (required for ES modules and `.glb` loading):

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080` in a modern WebGL browser.

### Run Automated Simulation Tests

```bash
node tests/run_tests.mjs
```

### Rebuild 3D GLB Assets with Forma

```bash
./models/build_assets.sh
```

## Architecture & Directory Layout

- `index.html` — Orchestrates Three.js importmap, Flight View, Orbital Map, Blueprint Builder, and HUD.
- `styles/main.css` — Aerospace HUD, Blueprint Builder, and Orbital Map styling.
- `models/*.forma` & `models/build_assets.sh` — Forma Pipe CAD scripts generating watertight Y-up `.glb` models.
- `assets/*.glb` — Compiled Forma 3D models (`nose_cone.glb`, `probe_core.glb`, `docking_port.glb`, `fuel_tank_small.glb`, `fuel_tank_large.glb`, `decoupler.glb`, `engine_main.glb`, `engine_vac.glb`, `fin_stabilizer.glb`, `landing_gear.glb`, `launchpad.glb`).
- `src/config/celestialBodies.js` & `constants.js` — `CelestialBody` classes (`Sun` 109× Earth, `Venus` 0.95×, `Earth` 1.0×, `Moon` 0.273×, `Mars` 0.532×) with class-driven atmospheres and reentry burn flags.
- `src/parts/partCatalog.js` — Physical definitions (dry mass, fuel capacity, SL/Vac thrust & Isp, probe authority, drag factor).
- `src/blueprint/Blueprint.js` & `BlueprintEditor.js` — Rocket assembly model, engineering stats (TWR, Δv, CoM, probe validation), presets, and live 3D GLB preview.
- `src/physics/` — `FuelSystem.js` (smart tank drain modes, dynamic CoM & Moment of Inertia), `GravityField.js` (Earth+Moon N-body gravity, exponential atmosphere, and universal planetary reentry/proximity detection), `OrbitMath.js` (Keplerian elements + RK4 trajectory predictor), `Navigation.js` (clickable Earth/Moon transfer burn solver with burn point, Δv, and dotted trajectory), `PhysicsEngine.js`, `QuatMath.js`.
- `src/entities/` — `RocketEntity.js` & `EntityManager.js` (multiple simultaneous rockets, non-overlapping launchpad spawn slots, active vessel switching).
- `src/world/` — `ChunkManager.js` (Cube-Sphere Quadtree planetary LOD chunks + 3D Space Sector grid) & `CelestialBodies.js` (Earth terrain, Fresnel atmosphere halo, Moon terrain, Launchpad, starfield).
- `src/render/` — `AssetLoader.js`, `RocketMeshBuilder.js`, `SceneRenderer.js` (floating origin + logarithmic depth + zoom 5m–680km), `OrbitalMapRenderer.js`.
- `src/ui/HudController.js` & `src/main.js` — Telemetry console, Entity switcher, Fuel manifest, input loop.

## Controls

- `W` / `S`: Pitch
- `A` / `D`: Yaw (`D` pitches east into orbital prograde)
- `Q` / `E`: Roll
- `Space`: Engine Ignition On/Off *(requires **Probe Core**)*
- `Shift` / `Ctrl`: Throttle Up / Down (`Z` = 100%, `X` = Cutoff)
- `Right-Click Rocket`: Open detachment menu (`Detach Parallel Boosters`, `Detach Lower Stage`, `Undock Module`)
- `G`: Deploy / Retract Landing Gear
- `T`: Toggle SAS Attitude Damping
- `M`: Toggle Orbital Trajectory Map (click **Moon**, **Mars**, **Venus**, **Earth**, or **Sun** to navigate; hover & click any trajectory or **BURN** node to time-lapse warp there automatically)
- `B`: Toggle Blueprint Builder
- `[` / `]`: Switch Active Rocket Entity
- `Scroll` or `+` / `-`: Zoom In / Out (3D camera & Orbital Map)
