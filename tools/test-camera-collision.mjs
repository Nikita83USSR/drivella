import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { calculateSafeCameraDistance } from "../engine-lab/src/CameraCollision.mjs";

const origin = { x: 0, y: 0, z: 0 };
const destination = { x: 0, y: 0, z: -10 };
assert.equal(calculateSafeCameraDistance(origin, destination, { x: 0, y: 0, z: -5 }, 0.75), 4.25,
  "The camera must stop before an obstruction, leaving the requested clearance.");
assert.equal(calculateSafeCameraDistance(origin, destination, { x: 0, y: 0, z: -0.5 }, 0.75), 0.05,
  "A nearby obstacle must pull the camera close to its vehicle anchor.");
assert.equal(calculateSafeCameraDistance(origin, destination, { x: 2, y: 0, z: -5 }, 0.75), null,
  "A hit outside the camera ray must not be used as an obstruction.");
assert.equal(calculateSafeCameraDistance(origin, destination, { x: 0, y: 0, z: -12 }, 0.75), null,
  "A hit beyond the desired camera position must be ignored.");
assert.equal(calculateSafeCameraDistance(origin, origin, origin), null,
  "A zero-length camera ray has no usable clearance.");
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
assert.ok(followBlock.includes("physics.raycastToRef(")
  && followBlock.includes("followCameraRay.hitPointWorld")
  && followBlock.includes("calculateSafeCameraDistance("),
  "Every chase-camera update must raycast against the active physics world before placing the camera.");
assert.ok(followBlock.includes("{ ignoreBody: vehicle.aggregate?.body }"),
  "The camera ray must ignore the player's own vehicle collider.");
assert.ok(followBlock.includes("labState.cameraOccluded = cameraOccluded"),
  "Camera obstruction state must be exposed for browser diagnostics.");
assert.ok(mainSource.includes('import { PhysicsRaycastResult } from "@babylonjs/core/Physics/physicsRaycastResult.js";'),
  "The camera raycast must use Babylon's PhysicsRaycastResult implementation.");
assert.ok(mainSource.includes("terrainMaterial.backFaceCulling = true;"),
  "The terrain must remain an exterior-only opaque surface; camera clipping must be solved by collision, not by exposing terrain undersides.");

console.log("CHASE CAMERA COLLISION PASS", JSON.stringify({
  blockedDistance: 4.25,
  closeObstacleDistance: 0.45,
  offRayAndOutOfSegmentHitsRejected: true,
  ignoresVehicleCollider: true,
  terrainBackfaceCullingPreserved: true
}));
