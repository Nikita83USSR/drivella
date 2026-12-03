import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { calculateSafeCameraDistance } from "../engine-lab/src/CameraCollision.mjs";

const origin = { x: 0, y: 0, z: 0 };
const destination = { x: 0, y: 0, z: -10 };

assert.equal(
  calculateSafeCameraDistance(origin, destination, { x: 0, y: 0, z: -5 }, 0.75),
  4.25,
  "The camera must stop before an obstruction and retain the requested clearance."
);
assert.equal(
  calculateSafeCameraDistance(origin, destination, { x: 0, y: 0, z: -0.5 }, 0.75),
  0.05,
  "A nearby obstacle must pull the camera close to its vehicle anchor."
);
assert.equal(
  calculateSafeCameraDistance(origin, destination, { x: 2, y: 0, z: -5 }, 0.75),
  null,
  "A hit outside the camera ray must not be used as an obstruction."
);
assert.equal(
  calculateSafeCameraDistance(origin, destination, { x: 0, y: 0, z: -12 }, 0.75),
  null,
  "A hit beyond the desired camera position must be ignored."
);
assert.equal(
  calculateSafeCameraDistance(origin, origin, origin),
  null,
  "A zero-length camera ray has no usable clearance."
);
assert.throws(
  () => calculateSafeCameraDistance(origin, destination, { x: 0, y: 0, z: -5 }, -1),
  /non-negative tolerances/,
  "Invalid collision tolerances must fail loudly."
);

const mainSource = await readFile(new URL("../engine-lab/src/main.js", import.meta.url), "utf8");
const followStart = mainSource.indexOf("function updateFollowCamera(");
const followEnd = mainSource.indexOf("\nfunction syncAudioControls(", followStart);
assert.ok(followStart >= 0 && followEnd > followStart,
  "The chase-camera controller must remain independently testable.");

const followBlock = mainSource.slice(followStart, followEnd);
assert.ok(
  followBlock.includes("physics.raycastToRef(")
    && followBlock.includes("followCameraRay.hitPointWorld")
    && followBlock.includes("calculateSafeCameraDistance("),
  "Every chase-camera update must check the active physics world before placing the camera."
);
assert.ok(
  followBlock.includes("{ ignoreBody: vehicle.aggregate?.body }"),
  "The camera ray must ignore the player's own vehicle collider."
);
assert.ok(mainSource.includes(
  'import { PhysicsRaycastResult } from "@babylonjs/core/Physics/physicsRaycastResult.js";'
), "The chase camera must use Babylon's PhysicsRaycastResult.");

const modeStart = mainSource.indexOf("function setCameraMode(");
const debugStart = mainSource.indexOf("function toggleDebugCamera(", modeStart);
const followResetStart = mainSource.indexOf("function resetFollowCameraState(");
assert.ok(modeStart >= 0 && debugStart > modeStart && followResetStart >= 0,
  "Camera mode and debug transitions must expose a dedicated follow-state reset.");
const modeBlock = mainSource.slice(modeStart, debugStart);
const debugEnd = mainSource.indexOf("\nfunction updateFollowCamera(", debugStart);
const debugBlock = mainSource.slice(debugStart, debugEnd);
const resetBlock = mainSource.slice(followResetStart, modeStart);
assert.ok(modeBlock.includes("resetFollowCameraState()"),
  "Switching follow-camera modes must not interpolate the camera through the vehicle.");
assert.ok(debugBlock.includes("if (wasDebugCamera) resetFollowCameraState()"),
  "Leaving free debug orbit must rebuild the follow-camera ray from the current vehicle pose.");
assert.ok(
  resetBlock.includes("followCameraPosition = null;")
    && resetBlock.includes("followCameraTarget = null;")
    && resetBlock.includes("followCameraClearanceDistance = NaN;")
    && resetBlock.includes("labState.cameraFollowReady = false;"),
  "Resetting camera state must discard stale position, target and collision clearance.");
assert.ok(mainSource.includes("terrainMaterial.backFaceCulling = true;")
    && mainSource.includes("terrainMaterial.twoSidedLighting = false;")
    && mainSource.includes("terrainMaterial.disableDepthWrite = false;"),
  "The exterior heightfield must discard backfaces and write opaque depth; the separate tunnel liner owns interior visibility.");

const minDepthMatch = mainSource.match(/camera\.minZ\s*=\s*([0-9.]+);/);
const maxDepthMatch = mainSource.match(/camera\.maxZ\s*=\s*([0-9.]+);/);
assert.ok(minDepthMatch && maxDepthMatch,
  "The engine camera must declare an explicit near/far depth range.");
const minDepth = Number(minDepthMatch[1]);
const maxDepth = Number(maxDepthMatch[1]);
assert.equal(minDepth, 0.5, "The near plane must preserve close hood/chase camera geometry.");
assert.equal(maxDepth, 1800, "The far plane must include the streamed world, debug orbit and horizon disc.");
assert.ok(maxDepth / minDepth <= 3600,
  "The depth range must avoid the unnecessarily large default far-plane ratio.");

console.log("CHASE CAMERA / DEPTH RANGE PASS", JSON.stringify({
  blockedDistance: 4.25,
  closeObstacleDistance: 0.05,
  offRayAndOutOfSegmentHitsRejected: true,
  ignoresVehicleCollider: true,
  terrainBackfaceCullingPreserved: true,
  cameraDepthRange: { minZ: minDepth, maxZ: maxDepth, ratio: maxDepth / minDepth }
}));
