# DRIVELLA engine-lab bug-fix handoff

Updated: 2026-12-03

## Scope

Work only in `engine-lab/` until the two known defects are resolved:

1. World surfaces sometimes look transparent / reveal geometry behind them at certain camera angles and overlaps.
2. The car bucks or rocks longitudinally during acceleration and on uphill/downhill sections.

Do not change the root-level legacy game, menu routing, or the planned procedural-road work in this task.

## Safe starting point

- Repository: `Nikita83USSR/drivella`
- Baseline branch: `main`
- Baseline commit: `6518dd4875fb1205485897cd4f2b809b3e6a7767`
- Working branch: `fix/engine-lab-render-depth-and-vehicle-stability`
- The working branch was created from the baseline above. Keep all fixes isolated here until reviewed.
- Do not merge PR #6 wholesale. It mixes camera and suspension work with road-profile, terrain-sampling and tunnel changes; its CI run failed in `tools/test-spatial-chunks.mjs` on the road-grade assertion.

## Findings already verified in source

### Rendering / apparent transparency

- Most opaque world materials (`terrain`, `road`, markings, curbs, furniture, tunnel, shore, biome and rocks) are already set to alpha 1, opaque transparency mode and depth writing.
- Water is intentionally alpha blended and does not write depth.
- The terrain mesh is emitted once per heightfield cell; `tools/test-tunnel-network.mjs` already guards against duplicate cell faces.
- `SpatialChunkManager` streams a 3D chunk grid, but `main.js` creates the terrain surface only for the Y layer selected by `terrainChunkLayer(x,z,128)`.
- The chase camera currently has no world-geometry obstruction check. Terrain is intentionally one-sided (`backFaceCulling = true`), so if the camera enters the terrain, the exterior surface can disappear from the inside and look transparent.
- `LegacyVisualEffects` also adds a camera-parented horizon-sun plane with alpha texture, SSAO and other post-processing. If camera collision does not eliminate the reported issue, isolate these effects and inspect depth ordering / coincident geometry rather than changing opaque material alpha blindly.
- Explicit camera near/far clipping values are currently not set in `main.js`; do not tune them until a focused test demonstrates a depth-precision problem.

### Vehicle motion

- `VehicleController.mjs` currently computes rebound damping as `-P.damper * suspensionVelocity`.
- At fast extension, this can exceed the current spring compression force; the combined wheel support is then clamped to zero.
- `tools/test-vehicle-controller.mjs` currently expects that zero-load case. That expectation should be replaced with a positive-support invariant if rebound damping is capped.
- PR #6 contains a candidate cap at 65% of spring compression load, but also contains unrelated changes. Port the small suspension change independently and keep the existing pitch/drive response values unless a test proves they are the source.

## Work sequence

1. Preserve this handoff note and work from the feature branch only.
2. Add a focused chase-camera obstruction check and a unit test for its distance calculation. Do not copy PR #6's road-profile/tunnel changes.
3. Run the existing engine-foundation workflow and inspect diagnostics. If the surface issue remains, isolate camera-parented alpha effects, water, SSAO/Glow and depth overlap in controlled toggles; add visual evidence or a targeted automated scene test before changing render state.
4. Independently cap rebound damping so fast rebound cannot unload a wheel to zero; update the pure unit test and run the Playwright vehicle acceleration / grade checks.
5. After each defect-specific patch, verify build + existing tests. Keep each patch small and record the commit/test result below.
6. Only after both defects are verified fixed, return to the separately requested staged procedural-road plan.

## Session-resume rule

At the start of any new session, read this file first, fetch the current head of `fix/engine-lab-render-depth-and-vehicle-stability`, inspect its diff against `main`, and continue from the last recorded step. Do not restart repository discovery or overwrite later work.

## Progress log

- 2026-12-03: baseline inspected; work branch created from main commit `6518dd4`.
- 2026-12-03: added `CameraCollision.mjs`; `main.js` now raycasts from the vehicle to the desired chase-camera position, ignores the vehicle collider, moves inward immediately on obstruction and eases outward after clearance.
- 2026-12-03: added `tools/test-camera-collision.mjs` and wired it into the engine-foundation workflow.
- 2026-12-03: set the engine camera depth range explicitly to `minZ=0.5`, `maxZ=1800`. The 1800-unit far plane covers the 420-unit streamed world, wide debug orbit and camera-parented horizon disc while tightening the depth ratio. The regression test guards these bounds.
- 2026-12-03: capped rebound damping at 65% of current spring compression load; updated `tools/test-vehicle-controller.mjs` to require positive support under fast rebound without changing compression damping.
- Validation before depth-range adjustment: draft PR CI passed the engine build, all unit tests and Playwright Chromium/Havok vehicle smoke. Validation must be rerun after the depth-range adjustment. CI screenshots are startup/handling views only and do not confirm the user's reported multi-angle transparency defect.
- Important: the rendering fix currently addresses camera penetration into one-sided terrain/tunnel geometry. If the reported multi-surface / horizon transparency persists, continue with controlled isolation of camera-parented alpha effects, water, SSAO/Glow, coincident geometry and depth precision. Do not treat this patch as proof that all Z-fighting is solved.
