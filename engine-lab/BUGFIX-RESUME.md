# DRIVELLA engine-lab bug-fix handoff

Updated: 2026-12-03

## Read this first when opening a new session

Do not repeat repository discovery. Start by fetching the latest branch head and PR #7, read this file, then inspect only the diff since the last recorded commit.

- Repository: `Nikita83USSR/drivella`
- Target project: `engine-lab/` only
- Base: `main`, baseline commit `6518dd4875fb1205485897cd4f2b809b3e6a7767`
- Working branch: `fix/engine-lab-render-depth-and-vehicle-stability`
- Draft PR: `https://github.com/Nikita83USSR/drivella/pull/7`
- Keep the PR as draft. Do not merge while either primary defect is still unverified.
- Never edit the root-level legacy game during this task.
- The procedural-road work is deliberately deferred until both bugs are fixed.

## User-reported defects

1. Many world surfaces look as if their textures become transparent at different camera angles. Sometimes two surfaces overlap near the horizon and a third layer appears through them.
2. The car bucks / rocks longitudinally during acceleration and on uphill/downhill road sections.

The user cannot provide more screenshots due to their upload limit. Diagnose from source and browser automation; do not make further requests for screenshots.

## Current branch changes

### Camera / render depth
- Added `engine-lab/src/CameraCollision.mjs`, a pure helper for resolving a safe camera distance from a ray hit.
- `engine-lab/src/main.js` now raycasts from the vehicle to the desired chase-camera position through Havok, ignores the vehicle's own collider, moves inward immediately on obstruction and eases outward after the ray clears.
- Added a dedicated follow-camera-state reset when switching camera modes or exiting free debug orbit. This avoids interpolating the camera through the car and collapsing the camera radius.
- Explicit camera clip range: `minZ = 0.5`, `maxZ = 1800`.
- Exposed camera occlusion / clearance telemetry for automation.

These changes solve a real camera penetration / camera-mode transition defect. They do **not** yet prove that the user's general surface-transparency issue is solved.

### Vehicle suspension
- In `VehicleController.mjs`, negative rebound damping is capped at 65% of the current spring compression load. Positive/compression damping is unchanged.
- `tools/test-vehicle-controller.mjs` now asserts the expected positive wheel support during fast rebound and confirms compression damping is unchanged.
- Exposed `vehiclePhysicsTicks` telemetry, incremented by the physics controller, so browser tests can wait for real Havok steps rather than wall-clock pauses. This is important because headless Chromium can render at very low FPS.

The rebound cap is a targeted fix for momentary wheel unloading. Do not change spring stiffness, engine torque, steering, gearing or tyre friction without evidence from the slope test.

## Surface-transparency investigation so far

Verified in source:
- Main terrain, road, road markings, curbs, furniture, tunnel lining, shore, biome and rock materials are configured as opaque and depth-writing.
- Water is intentionally alpha blended and does not write depth; it still participates in depth testing. If a water surface intersects or overlaps another surface, it remains a candidate for targeted testing.
- The camera-parented horizon sun and several post-processing / glow effects use transparency.
- SSAO, sun, atmosphere, god rays and lens flare have been isolated in a controlled A/B browser capture at the parked spawn position. In that tested view, disabling these effects did not materially remove the terrain/horizon appearance. This is not conclusive for all locations.
- Road, water, tunnel and biome meshes are generated in one selected vertical Y layer per X/Z chunk; no duplicated full surface per vertical layer was found.
- Spatial chunk disposal removes owned meshes; no stale chunk mesh leak has been demonstrated.
- Terrain cell faces are emitted once; existing tests guard against duplicate cell faces.
- The terrain heightfield is intentionally one-sided (`backFaceCulling = true`); the tunnel liner is a separate opaque mesh and owns the tunnel interior. A global two-sided-terrain experiment was reverted because it violated the tunnel visibility invariant in `tools/test-tunnel-network.mjs`. Do not bypass that test.
- Camera clipping and the tightened Z range are retained as independent camera/depth improvements, but neither proves the reported material issue is fixed.

Next surface investigation:
1. Inspect `terrainRenderIncludesCellAt` and `terrainCollisionIncludesCellAt` together with portal-cut radii and tunnel liner coverage.
2. Inspect water and other transparent geometry placement at crossings / overlapping feature segments.
3. Inspect terrain vertex winding and the terrain-grid overlay at a targeted steep-slope location.
4. Only then consider a *separate reverse-wound underside mesh* for non-tunnel terrain cells. Do not set the main terrain material to two-sided globally; preserve the tunnel invariant.
5. Build targeted browser captures at an actual steep/horizon location, not only the nearly flat parked spawn.

## Uphill/downhill test status

- Added `tools/test-road-grade-candidates.mjs` and a test-only `?gradeTest=uphill|downhill` spawn selector.
- Grade selection avoids tunnel segments and the start apron (`hypot(x,z) < 32)); it looks for an actual non-tunnel signed grade of at least 3.5%.
- Earlier candidate scan found approximately +20% and -20% sections, but the original browser test was invalid: it sampled wall-clock intervals while CI was rendering at around 1 FPS, and it counted the car's normal initial pitch alignment to the road as suspension oscillation.
- The current branch adds a real physics tick counter and rewrites the grade test to:
  1. wait until throttle is confirmed active and the vehicle is unparked;
  2. wait for 60 physics ticks for normal incline alignment to settle;
  3. collect 12 samples, 15 physics ticks apart;
  4. measure pitch variation only after settling, along with wheel contacts, signed forward speed, drive force, spring support and road distance.
- Treat the hill fix as **not yet verified** until the new Chromium/Havok run reports `UPHILL / DOWNHILL VEHICLE STABILITY PASS` for both directions.
- Do not loosen test thresholds merely to get a green workflow. If it fails, inspect the detailed JSON and failure screenshot.

## Browser diagnostics

`tools/run-engine-lab-smoke.mjs` captures:
- all four chase-camera modes;
- multiple free-orbit diagnostic views;
- parked-spawn A/B captures with atmosphere, horizon sun, SSAO, god rays and lens flares disabled one at a time and as a group;
- a close-chase restore after A/B so later smoke checks see the expected camera mode;
- uphill and downhill physical trials in separate fresh page loads.

Some earlier A/B images were invalid because they were captured after the car had been driven or while the camera was still transitioning. The current script moves A/B captures to the parked spawn before handling tests and waits for stable camera state.

Downloaded historical artifacts may exist under `/mnt/data/engine-lab-*` in the active runtime, but do not assume they survive a new session. Fetch the latest run artifact again when needed.

## Session-resume rule

At the start of a new session:

1. Fetch the branch head and PR #7.
2. Read this file before touching source.
3. Fetch latest workflow runs for the exact branch and identify the run SHA.
4. Compare the latest branch diff against `main`; do not recreate or overwrite existing work.
5. Continue from the first unverified item below.

## Remaining acceptance criteria

- [ ] General terrain / surface transparency reproduced at a meaningful steep or overlapping world location and root cause identified.
- [ ] Surface fix validated with browser captures from multiple angles and no regression to tunnel interiors.
- [ ] Uphill trial passes with four wheel contacts, stable pitch after settling, positive forward speed and no excessive road departure.
- [ ] Downhill trial passes with the same checks.
- [ ] Full engine-foundation workflow and Chromium/Havok smoke pass on the final branch head.
- [ ] Only after both bugs pass: make `engine-lab/` primary, expose legacy DRIVELLA from the main menu, then begin staged procedural-road work.

## Last known progress

- Baseline inspected; all changes isolated on the feature branch.
- Camera-ray obstruction, camera-mode reset and explicit depth range are implemented.
- Rebound damping cap is implemented and covered by unit tests.
- Global two-sided terrain experiment was reverted to preserve tunnel rendering.
- Transparent-effect A/B and multi-angle captures are automated.
- The grade test is being converted from wall-time sampling to deterministic Havok-step sampling. Check the latest CI run before continuing.
