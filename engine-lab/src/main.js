import {
  ArcRotateCamera,
  Color3,
  Color4,
  DirectionalLight,
  Engine,
  GlowLayer,
  HavokPlugin,
  HemisphericLight,
  Mesh,
  MeshBuilder,
  PhysicsAggregate,
  PhysicsShapeType,
  Scene,
  StandardMaterial,
  Vector3,
  VertexData,
  WebGPUEngine
} from "@babylonjs/core";
import HavokPhysics from "@babylonjs/havok";
import { PhysicsRaycastResult } from "@babylonjs/core/Physics/physicsRaycastResult.js";
import { neonizeGeometryColors } from "./NeonPalette.mjs";
import { LegacyVisualEffects } from "./LegacyVisualEffects.mjs";
import { VehicleController } from "./VehicleController.mjs";
import { DriveAudio } from "./DriveAudio.mjs";
import { SpatialChunkManager } from "./SpatialChunkManager.mjs";
import { registerTunnelCorridors, terrainChunkLayer, terrainCollisionIncludesCellAt, terrainRenderIncludesCellAt, terrainHeight, terrainMoisture } from "./TerrainField.mjs";
import { generateBiomePlacements } from "./BiomeField.mjs";
import { buildHydrologyChunkGeometry, classifyRoadHydrologyCrossings, getHydrologyStats } from "./HydrologyField.mjs";
import { buildRoadChunkGeometry, buildRoadCurbChunkGeometry, buildRoadFurnitureChunkGeometry, generateMainRoadSamples, getRoadStats, getRoadFurnitureStats, nearestRoadSurfaceHeight, nearestRoadSurfaceInfo, ROAD_HALF_WIDTH, ROAD_SHOULDER_WIDTH } from "./RoadNetwork.mjs";
import { buildTunnelChunkGeometry, detectTunnelSegments, getTunnelStats, isTunnelSampleIndex, TUNNEL_FLOOR_SUPPORT_HALF_WIDTH } from "./TunnelNetwork.mjs";

import { createRoadGridExclusionIndex } from "./RoadGridMask.mjs";
import { calculateSafeCameraDistance } from "./CameraCollision.mjs";

const canvas = document.getElementById("renderCanvas");
const statusText = document.getElementById("engineStatus");
const statusDot = document.getElementById("statusDot");
const physicsMeta = document.getElementById("physicsMeta");
const renderMeta = document.getElementById("renderMeta");
const fpsMeta = document.getElementById("fpsMeta");
const worldMeta = document.getElementById("worldMeta");
const roadMeta = document.getElementById("roadMeta");
const waterMeta = document.getElementById("waterMeta");
const tunnelMeta = document.getElementById("tunnelMeta");
const vehicleMeta = document.getElementById("vehicleMeta");
const dropButton = document.getElementById("dropButton");
const resetButton = document.getElementById("resetButton");
const fxToggle = document.getElementById("fxToggle");
const fxPanel = document.getElementById("fxPanel");

const labState = {
  ready: false,
  renderer: "initializing",
  cameraKeyboardEnabled: false,
  neonGlowReady: false,
  terrainGridChunks: 0,
  terrainGridMeshCount: 0,
  terrainColliderMeshCount: 0,
  terrainColliderBodyCount: 0,
  terrainCollisionHoleChunks: 0,
  terrainCollisionHoleTriangles: 0,
  terrainColliderInvalidBodyCount: 0,
  terrainColliderBindingValid: false,
  physicsReady: false,
  physicsMode: "initializing",
  frames: 0,
  probeY: null,
  probeStableFrames: 0,
  probeX: null,
  probeZ: null,
  terrainYAtProbe: null,
  roadYAtProbe: null,
  roadDistanceAtProbe: null,
  roadProbeY: null,
  roadProbeX: null,
  roadProbeZ: null,
  roadProbeYAtRoad: null,
  roadProbeDistanceToRoad: null,
  roadProbeStableFrames: 0,
  roadProbeTargetGrade: null,
  roadChunks: 0,
  roadLength: 0,
  roadGuardrailSegments: 0,
  roadDrainageSegments: 0,
  roadTransitionSegments: 0,
  roadFurnitureChunks: 0,
  roadSampleCount: 0,
  waterChunks: 0,
  shoreChunks: 0,
  riverSegments: 0,
  lakeTriangles: 0,
  riverCount: 0,
  lakeCount: 0,
  bridgeCrossingCount: 0,
  bridgeCandidateCount: 0,
  bridgePiers: 0,
  bridgeGirderSegments: 0,
  unresolvedWaterCrossings: 0,
  bridgeCrossings: [],
  tunnelCount: 0,
  tunnelLength: 0,
  tunnelChunks: 0,
  tunnelPortals: 0,
  tunnelRibs: 0,
  tunnelLights: 0,
  tunnelMinCover: null,
  tunnelMeshCount: 0,
  tunnelBodyCount: 0,
  tunnelFloorMeshCount: 0,
  tunnelShellBodyCount: 0,
  tunnelShellTriangleCount: 0,
  tunnelFloorSupportHalfWidth: 0,
  vehicleReady:false,vehicleWheelbase:null,vehicleTrack:null,vehicleWheelRadius:null,
  cameraMode:1,cameraModeLabel:"CLOSE CHASE",cameraDebugMode:false,cameraFollowReady:false,
  cameraFollowFinite:false,cameraFollowAlpha:null,cameraFollowBeta:null,cameraFollowRadius:null,
  cameraOccluded:false,cameraClearanceDistance:null,
  audioReady:false,audioContextState:"unavailable",musicTrackCount:0,musicTrackNumbers:[],
  currentMusicTrack:null,musicEnabled:true,sfxEnabled:true,
  vehicleWheelContacts:0,vehicleStableFrames:0,vehicleSpeedKmh:0,vehicleRoll:0,vehiclePitch:0,vehiclePitchRate:0,vehiclePitchTorque:0,vehicleYaw:0,vehicleSteer:0,vehicleHandbrake:false,vehicleStabilityEnabled:false,vehicleStabilityActive:false,vehicleStabilityBrakeForce:0,vehicleStabilityBrakeSide:0,vehicleStabilityYawTorque:0,vehicleTargetYawRate:0,vehicleYawRateError:0,vehicleStabilitySlipAngleDegrees:0,vehicleTractionControlActive:false,vehicleTractionControlReduction:0,
  vehicleX:0,vehicleY:0,vehicleZ:0,vehicleBodyMass:0,vehicleGravityFactor:1,vehiclePhysicsStep:0,vehiclePhysicsSubStep:0,vehiclePhysicsTicks:0,vehicleEngineTimeStepMs:0,vehicleDeterministicLockstep:false,vehicleLockstepMaxSteps:0,vehicleDriveRequested:0,vehicleTotalSpringLoad:0,vehicleRearLongitudinalForce:0,vehicleTotalLongitudinalForce:0,
  vehicleSpawnX:null,vehicleSpawnZ:null,vehicleSpawnGrade:null,vehicleSpawnSignedGrade:null,vehicleGradeTestMode:null,vehicleSpawnDistanceFromRoadProbe:null,
  vehicleRoadSurfaceY:null,vehicleRoadDistance:null,vehicleRoadBodyBottomClearance:null,vehicleVelocityX:0,vehicleVelocityY:0,vehicleVelocityZ:0,vehicleMaxSuspensionCompression:0,vehicleAverageSuspensionCompression:0,vehicleAppliedForceX:0,vehicleAppliedForceZ:0,vehicleForwardX:0,vehicleForwardZ:0,vehicleWheelDiagnostics:[],capturePhysicsHistory:false,vehiclePhysicsHistory:[],
  vehicleForwardSpeed:0,vehicleLateralSpeed:0,vehicleSlipAngle:0,vehicleSlipAngleDegrees:0,vehicleYawRate:0,vehicleUnwrappedYaw:0,vehicleYawTurns:0,vehicleRearSlipAngle:0,vehicleRearSlipAngleDegrees:0,vehicleFrontGrip:0,vehicleRearGrip:0,vehicleRearHandbrakeGrip:0,vehicleParked:true,
  error:null,
  spatial: null
};
window.__DRIVELLA_LAB__ = labState;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

let visualEffects = null;
let roadCurbMeshes = new Map();
let roadMarkingMeshes = new Map();

function setStatus(message, state = "warn") {
  statusText.textContent = message;
  statusDot.className = "status-dot " + state;
}

function terrainColorAt(height, slopeAmount, moisture, distanceFromStart) {
  // Match the original black-ground aesthetic; leave just enough tint to read
  // the terrain facets beneath the regular neon grid.
  let base;
  if (distanceFromStart < 80) {
    base = [0.004, 0.004, 0.009];
  } else if (height > 138) {
    base = [0.015, 0.006, 0.022];
  } else if (slopeAmount > 0.58) {
    base = [0.012, 0.005, 0.018];
  } else if (height < -82) {
    base = moisture > 0.52 ? [0.004, 0.010, 0.014] : [0.011, 0.006, 0.018];
  } else if (moisture > 0.555) {
    base = [0.004, 0.009, 0.014];
  } else if (moisture < 0.315) {
    base = [0.016, 0.004, 0.012];
  } else {
    base = [0.006, 0.006, 0.016];
  }
  const slopeBlend = Math.max(0, Math.min(0.28, (slopeAmount - 0.2) * 0.34));
  const rockTint = [0.020, 0.007, 0.026];
  const variation = (moisture - 0.5) * 0.003;
  return [
    Math.max(0, Math.min(0.05, base[0] * (1 - slopeBlend) + rockTint[0] * slopeBlend + variation)),
    Math.max(0, Math.min(0.04, base[1] * (1 - slopeBlend) + rockTint[1] * slopeBlend + variation)),
    Math.max(0, Math.min(0.06, base[2] * (1 - slopeBlend) + rockTint[2] * slopeBlend + variation))
  ];
}

function createTerrainChunk(scene, chunkX, chunkY, chunkZ, chunkSize, material) {
  const segments = 32;
  const half = chunkSize * 0.5;
  const step = chunkSize / segments;
  const positions = [];
  const indices = [];
  const collisionIndices = [];
  const normals = [];
  const colors = [];
  const uvs = [];

  for (let iz = 0; iz <= segments; iz += 1) {
    for (let ix = 0; ix <= segments; ix += 1) {
      const localX = -half + ix * step;
      const localZ = -half + iz * step;
      const worldX = chunkX * chunkSize + localX;
      const worldZ = chunkZ * chunkSize + localZ;
      const worldHeight = terrainHeight(worldX, worldZ);
      positions.push(localX, worldHeight - chunkY * chunkSize, localZ);
      uvs.push(ix / segments, iz / segments);
    }
  }

  for (let iz = 0; iz < segments; iz += 1) {
    for (let ix = 0; ix < segments; ix += 1) {
      const a = iz * (segments + 1) + ix;
      const b = a + 1;
      const c = a + segments + 1;
      const d = c + 1;
      // Each visible terrain cell is emitted once. The previous unconditional
      // push duplicated every face and caused depth-buffer flicker at grazing angles.
      const cellWorldX = chunkX * chunkSize - half + (ix + 0.5) * step;
      const cellWorldZ = chunkZ * chunkSize - half + (iz + 0.5) * step;
      if (terrainRenderIncludesCellAt(cellWorldX, cellWorldZ)) {
        indices.push(a, c, b, b, c, d);
      }
      // The Havok collider separately omits the tunnel channel, while a
      // dedicated support apron closes the gap immediately beyond each road
      // shoulder.
      if (terrainCollisionIncludesCellAt(cellWorldX, cellWorldZ)) {
        collisionIndices.push(a, c, b, b, c, d);
      }
    }
  }

  for (let iz = 0; iz <= segments; iz += 1) {
    for (let ix = 0; ix <= segments; ix += 1) {
      const worldX = chunkX * chunkSize - half + ix * step;
      const worldZ = chunkZ * chunkSize - half + iz * step;
      const worldHeight = terrainHeight(worldX, worldZ);
      const slopeX = (terrainHeight(worldX + 1, worldZ) - terrainHeight(worldX - 1, worldZ)) * 0.5;
      const slopeZ = (terrainHeight(worldX, worldZ + 1) - terrainHeight(worldX, worldZ - 1)) * 0.5;
      const length = Math.sqrt(slopeX * slopeX + 1 + slopeZ * slopeZ);
      const normalX = -slopeX / length;
      const normalY = 1 / length;
      const normalZ = -slopeZ / length;
      normals.push(normalX, normalY, normalZ);
      const rgb = terrainColorAt(worldHeight, 1 - normalY, terrainMoisture(worldX, worldZ), Math.hypot(worldX, worldZ));
      colors.push(rgb[0], rgb[1], rgb[2], 1);
    }
  }

  const vertexData = new VertexData();
  vertexData.positions = positions;
  vertexData.indices = indices;
  vertexData.normals = normals;
  vertexData.colors = colors;
  vertexData.uvs = uvs;

  const terrain = new Mesh(`terrain-chunk-${chunkX}-${chunkY}-${chunkZ}`, scene);
  vertexData.applyToMesh(terrain, true);
  terrain.position.set(chunkX * chunkSize, chunkY * chunkSize, chunkZ * chunkSize);
  terrain.isPickable = false;
  terrain.material = material;
  terrain.metadata = { spatialChunk: true, chunkX, chunkY, chunkZ };

  const collisionMesh = new Mesh(`terrain-collider-${chunkX}-${chunkY}-${chunkZ}`, scene);
  const collisionData = new VertexData();
  collisionData.positions = positions;
  collisionData.indices = collisionIndices;
  collisionData.applyToMesh(collisionMesh, true);
  collisionMesh.position.set(chunkX * chunkSize, chunkY * chunkSize, chunkZ * chunkSize);
  collisionMesh.isVisible = false;
  collisionMesh.visibility = 0;
  collisionMesh.isPickable = false;
  collisionMesh.metadata = {
    spatialChunk: true,
    terrainCollider: true,
    terrainCollisionTriangleCount: collisionIndices.length / 3,
    terrainFullTriangleCount: indices.length / 3,
    tunnelHoleTriangleCount: (indices.length - collisionIndices.length) / 3,
    chunkX,
    chunkY,
    chunkZ
  };

  return { terrainMesh: terrain, collisionMesh };
}

function pushGridQuad(geometry, origin, a, b, c, d) {
  const base = geometry.positions.length / 3;
  for (const point of [a, b, c, d]) {
    geometry.positions.push(point[0] - origin.x, point[1] - origin.y, point[2] - origin.z);
  }
  geometry.indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
}

function createTerrainGridMesh(scene, name, geometry, material, origin) {
  if (!geometry.indices.length) return null;
  const mesh = new Mesh(name, scene);
  const normals = [];
  VertexData.ComputeNormals(geometry.positions, geometry.indices, normals);
  const data = new VertexData();
  data.positions = geometry.positions;
  data.indices = geometry.indices;
  data.normals = normals;
  data.applyToMesh(mesh, true);
  mesh.position.copyFrom(origin);
  mesh.material = material;
  mesh.isPickable = false;
  mesh.alwaysSelectAsActiveMesh = true;
  mesh.metadata = { spatialChunk: true, terrainGrid: true };
  return mesh;
}

function createTerrainGridChunk(scene, chunkX, chunkY, chunkZ, chunkSize, minorMaterial, majorMaterial, roadGridMask = null) {
  const half = chunkSize * 0.5;
  const origin = new Vector3(chunkX * chunkSize, chunkY * chunkSize, chunkZ * chunkSize);
  const minX = chunkX * chunkSize - half;
  const maxX = minX + chunkSize;
  const minZ = chunkZ * chunkSize - half;
  const maxZ = minZ + chunkSize;
  const sampleSegments = Math.ceil(chunkSize / 4);
  const sampleStep = chunkSize / sampleSegments;
  const minor = { positions: [], indices: [] };
  const major = { positions: [], indices: [] };

  const addXLine = (worldX, isMajor) => {
    const target = minor;
    const halfWidth = 0.026;
    for (let segment = 0; segment < sampleSegments; segment += 1) {
      const z0 = minZ + segment * sampleStep;
      const z1 = z0 + sampleStep;
      const y0 = terrainHeight(worldX, z0) + 0.17;
      const y1 = terrainHeight(worldX, z1) + 0.17;
      if (!terrainRenderIncludesCellAt(worldX, z0)
        || !terrainRenderIncludesCellAt(worldX, (z0 + z1) * 0.5)
        || !terrainRenderIncludesCellAt(worldX, z1)
        || (roadGridMask && (roadGridMask.isNearRoad(worldX, z0)
          || roadGridMask.isNearRoad(worldX, (z0 + z1) * 0.5)
          || roadGridMask.isNearRoad(worldX, z1)))) continue;
      pushGridQuad(target, origin,
        [worldX - halfWidth, y0, z0],
        [worldX + halfWidth, y0, z0],
        [worldX + halfWidth, y1, z1],
        [worldX - halfWidth, y1, z1]);
    }
  };

  const addZLine = (worldZ, isMajor) => {
    const target = minor;
    const halfWidth = 0.026;
    for (let segment = 0; segment < sampleSegments; segment += 1) {
      const x0 = minX + segment * sampleStep;
      const x1 = x0 + sampleStep;
      const y0 = terrainHeight(x0, worldZ) + 0.17;
      const y1 = terrainHeight(x1, worldZ) + 0.17;
      if (!terrainRenderIncludesCellAt(x0, worldZ)
        || !terrainRenderIncludesCellAt((x0 + x1) * 0.5, worldZ)
        || !terrainRenderIncludesCellAt(x1, worldZ)
        || (roadGridMask && (roadGridMask.isNearRoad(x0, worldZ)
          || roadGridMask.isNearRoad((x0 + x1) * 0.5, worldZ)
          || roadGridMask.isNearRoad(x1, worldZ)))) continue;
      pushGridQuad(target, origin,
        [x0, y0, worldZ - halfWidth],
        [x1, y1, worldZ - halfWidth],
        [x1, y1, worldZ + halfWidth],
        [x0, y0, worldZ + halfWidth]);
    }
  };

  const firstX = Math.ceil((minX - 0.0001) / 10) * 10;
  for (let worldX = firstX; worldX < maxX - 0.0001; worldX += 10) {
    addXLine(worldX, false);
  }
  const firstZ = Math.ceil((minZ - 0.0001) / 10) * 10;
  for (let worldZ = firstZ; worldZ < maxZ - 0.0001; worldZ += 10) {
    addZLine(worldZ, false);
  }

  return {
    minorMesh: createTerrainGridMesh(scene, "terrain-grid-" + chunkX + "-" + chunkY + "-" + chunkZ, minor, minorMaterial, origin),
    majorMesh: null
  };
}

function pushFlatTriangle(positions, colors, indices, a, b, c, color) {
  const base = positions.length / 3;
  positions.push(...a, ...b, ...c);
  for (let i = 0; i < 3; i += 1) colors.push(color[0], color[1], color[2], 1);
  indices.push(base, base + 1, base + 2);
}

function appendCone(geometry, x, y, z, radius, height, sides, color, rotation = 0) {
  const tip = [x, y + height, z];
  for (let side = 0; side < sides; side += 1) {
    const a0 = rotation + (side / sides) * Math.PI * 2;
    const a1 = rotation + ((side + 1) / sides) * Math.PI * 2;
    const p0 = [x + Math.cos(a0) * radius, y, z + Math.sin(a0) * radius];
    const p1 = [x + Math.cos(a1) * radius, y, z + Math.sin(a1) * radius];
    pushFlatTriangle(geometry.positions, geometry.colors, geometry.indices, p0, p1, tip, color);
  }
}

function appendCylinder(geometry, x, y, z, bottomRadius, topRadius, height, sides, color, rotation = 0) {
  for (let side = 0; side < sides; side += 1) {
    const a0 = rotation + (side / sides) * Math.PI * 2;
    const a1 = rotation + ((side + 1) / sides) * Math.PI * 2;
    const b0 = [x + Math.cos(a0) * bottomRadius, y, z + Math.sin(a0) * bottomRadius];
    const b1 = [x + Math.cos(a1) * bottomRadius, y, z + Math.sin(a1) * bottomRadius];
    const t0 = [x + Math.cos(a0) * topRadius, y + height, z + Math.sin(a0) * topRadius];
    const t1 = [x + Math.cos(a1) * topRadius, y + height, z + Math.sin(a1) * topRadius];
    pushFlatTriangle(geometry.positions, geometry.colors, geometry.indices, b0, b1, t1, color);
    pushFlatTriangle(geometry.positions, geometry.colors, geometry.indices, b0, t1, t0, color);
  }
}

function appendRock(geometry, x, y, z, size, seed) {
  const random = (() => {
    let state = seed >>> 0;
    return () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 4294967296;
    };
  })();
  const sides = 7;
  const rings = [];
  const baseRadius = size * (0.72 + random() * 0.2);
  for (let ring = 0; ring < 3; ring += 1) {
    const radius = ring === 1 ? baseRadius * (0.8 + random() * 0.28) : baseRadius * (ring === 0 ? 0.78 : 0.2);
    const ringY = ring === 0 ? 0 : ring === 1 ? size * (0.38 + random() * 0.18) : size * (0.82 + random() * 0.22);
    const points = [];
    for (let side = 0; side < sides; side += 1) {
      const angle = (side / sides) * Math.PI * 2 + random() * 0.16;
      const wobble = 0.78 + random() * 0.42;
      points.push([
        x + Math.cos(angle) * radius * wobble,
        y + ringY,
        z + Math.sin(angle) * radius * wobble
      ]);
    }
    rings.push(points);
  }
  const tones = [
    [0.24, 0.31, 0.39],
    [0.31, 0.39, 0.48],
    [0.39, 0.47, 0.54]
  ];
  for (let ring = 0; ring < 2; ring += 1) {
    for (let side = 0; side < sides; side += 1) {
      const next = (side + 1) % sides;
      const p00 = rings[ring][side];
      const p01 = rings[ring][next];
      const p10 = rings[ring + 1][side];
      const p11 = rings[ring + 1][next];
      const color = tones[(side + ring) % tones.length];
      pushFlatTriangle(geometry.positions, geometry.colors, geometry.indices, p00, p01, p11, color);
      pushFlatTriangle(geometry.positions, geometry.colors, geometry.indices, p00, p11, p10, color);
    }
  }
}

function createCombinedPropMesh(scene, name, geometry, material, position, options = {}) {
  if (!geometry.indices.length) return null;
  const neonize = options.neonize !== false;
  const neonGlowColor = options.glowColor ?? (neonize ? neonizeGeometryColors(geometry.colors) : null);
  const mesh = new Mesh(name, scene);
  mesh.metadata = { ...(mesh.metadata ?? {}), ...(neonGlowColor ? { neonGlowColor } : {}) };
  const normals = [];
  VertexData.ComputeNormals(geometry.positions, geometry.indices, normals);
  const data = new VertexData();
  data.positions = geometry.positions;
  data.indices = geometry.indices;
  data.normals = normals;
  data.colors = geometry.colors;
  data.applyToMesh(mesh, true);
  mesh.position.copyFrom(position);
  mesh.material = material;
  mesh.isPickable = false;
  return mesh;
}

function createBiomeChunk(scene, chunk, chunkSize, vegetationMaterial, rockMaterial) {
  const placements = generateBiomePlacements(chunk.x, chunk.z, chunkSize, chunk.seed, chunk.lod);
  const vegetation = { positions: [], colors: [], indices: [] };
  const rocks = { positions: [], colors: [], indices: [] };
  const baseY = chunk.y * chunkSize;

  for (const tree of placements.trees) {
    const worldX = chunk.x * chunkSize + tree.x;
    const worldZ = chunk.z * chunkSize + tree.z;
    const base = terrainHeight(worldX, worldZ) - baseY;
    const scale = tree.scale;
    const trunkHeight = tree.height * scale * 0.42;
    appendCylinder(
      vegetation,
      tree.x, base, tree.z,
      0.48 * scale, 0.22 * scale, trunkHeight, 6,
      tree.variant === 2 ? [0.28, 0.18, 0.105] : [0.22, 0.15, 0.09],
      tree.yaw
    );

    const crownBase = base + trunkHeight * 0.68;
    const crown = tree.crown * scale;
    const foliage = tree.variant === 2
      ? [0.16, 0.32, 0.22]
      : [0.055 + (tree.variant ? 0.025 : 0), 0.25 + (tree.variant ? 0.06 : 0), 0.18 + (tree.variant ? 0.035 : 0)];
    appendCone(vegetation, tree.x, crownBase, tree.z, crown, tree.height * scale * 0.62, 7, foliage, tree.yaw);
    if (tree.variant !== 2) {
      appendCone(vegetation, tree.x, crownBase + tree.height * scale * 0.28, tree.z, crown * 0.7, tree.height * scale * 0.52, 7, [0.045, 0.2, 0.16], tree.yaw + 0.12);
    }
  }

  for (const tuft of placements.grass) {
    const worldX = chunk.x * chunkSize + tuft.x;
    const worldZ = chunk.z * chunkSize + tuft.z;
    const base = terrainHeight(worldX, worldZ) - baseY;
    const height = tuft.height * tuft.scale;
    const width = 0.22 * tuft.scale;
    const colors = [[0.28, 0.43, 0.25], [0.36, 0.5, 0.27], [0.19, 0.37, 0.24]];
    for (let blade = 0; blade < 3; blade += 1) {
      const angle = tuft.yaw + blade * Math.PI / 3;
      const dx = Math.cos(angle) * width;
      const dz = Math.sin(angle) * width;
      const lean = 0.3 + blade * 0.16;
      pushFlatTriangle(
        vegetation.positions, vegetation.colors, vegetation.indices,
        [tuft.x - dx, base, tuft.z - dz],
        [tuft.x + dx, base, tuft.z + dz],
        [tuft.x + Math.cos(angle + lean) * width * 0.65, base + height, tuft.z + Math.sin(angle + lean) * width * 0.65],
        colors[blade]
      );
    }
  }

  for (const reed of placements.reeds) {
    const worldX = chunk.x * chunkSize + reed.x;
    const worldZ = chunk.z * chunkSize + reed.z;
    const base = terrainHeight(worldX, worldZ) - baseY;
    const height = reed.height * reed.scale;
    for (let stalk = 0; stalk < 3; stalk += 1) {
      const angle = reed.yaw + stalk * Math.PI * 2 / 3;
      const offsetX = Math.cos(angle) * 0.46;
      const offsetZ = Math.sin(angle) * 0.46;
      appendCylinder(vegetation, reed.x + offsetX, base, reed.z + offsetZ, 0.07, 0.035, height * (0.72 + stalk * 0.09), 5, [0.29, 0.39, 0.22], angle);
      appendCone(vegetation, reed.x + offsetX, base + height * 0.58, reed.z + offsetZ, 0.16, 0.42, 5, [0.52, 0.34, 0.14], angle);
    }
  }

  for (const rock of placements.rocks) {
    const worldX = chunk.x * chunkSize + rock.x;
    const worldZ = chunk.z * chunkSize + rock.z;
    const base = terrainHeight(worldX, worldZ) - baseY;
    appendRock(
      rocks,
      rock.x, base, rock.z,
      rock.size * rock.scale,
      chunk.seed ^ Math.imul(Math.round(rock.x * 10 + rock.z * 17), 0x45d9f3b)
    );
  }

  const chunkOrigin = new Vector3(chunk.x * chunkSize, baseY, chunk.z * chunkSize);
  const vegetationMesh = createCombinedPropMesh(
    scene, `vegetation-${chunk.x}-${chunk.y}-${chunk.z}`, vegetation, vegetationMaterial, chunkOrigin
  );
  const rockMesh = createCombinedPropMesh(
    scene, `rocks-${chunk.x}-${chunk.y}-${chunk.z}`, rocks, rockMaterial, chunkOrigin
  );

  return {
    vegetationMesh,
    rockMesh,
    counts: {
      trees: placements.trees.length,
      grass: placements.grass.length,
      reeds: placements.reeds.length,
      rocks: placements.rocks.length
    },
    biomeCounts: placements.biomeCounts
  };
}

function createAxisBeacon(scene, name, position, color) {
  const marker = MeshBuilder.CreateSphere(name, { diameter: 7, segments: 16 }, scene);
  marker.position.copyFrom(position);
  const material = new StandardMaterial(name + "-material", scene);
  material.emissiveColor = color;
  material.diffuseColor = color.scale(0.45);
  material.specularColor = Color3.Black();
  marker.material = material;
  return marker;
}

function createSpatialReference(scene, worldRadius) {
  const axisLength = worldRadius * 0.92;
  createAxisBeacon(scene, "axis-positive-x", new Vector3(axisLength, 0, 0), new Color3(1, 0.2, 0.32));
  createAxisBeacon(scene, "axis-negative-x", new Vector3(-axisLength, 0, 0), new Color3(0.45, 0.08, 0.18));
  createAxisBeacon(scene, "axis-positive-y", new Vector3(0, axisLength, 0), new Color3(0.18, 1, 0.66));
  createAxisBeacon(scene, "axis-negative-y", new Vector3(0, -axisLength, 0), new Color3(0.08, 0.42, 0.28));
  createAxisBeacon(scene, "axis-positive-z", new Vector3(0, 0, axisLength), new Color3(0.25, 0.64, 1));
  createAxisBeacon(scene, "axis-negative-z", new Vector3(0, 0, -axisLength), new Color3(0.12, 0.28, 0.62));


}

function createEnvironment(scene) {
  const worldRadius = 420;
  const skyLight = new HemisphericLight("sky-fill", new Vector3(0, 1, 0), scene);
  skyLight.intensity = 0.92;
  skyLight.groundColor = new Color3(0.035, 0.055, 0.1);

  const sun = new DirectionalLight("sun", new Vector3(-0.45, -1, 0.3), scene);
  sun.position = new Vector3(70, 130, -40);
  sun.intensity = 1.2;

  const camera = new ArcRotateCamera(
    "world-orbit-camera",
    -Math.PI * 0.72,
    Math.PI * 0.34,
    worldRadius * 0.88,
    new Vector3(0, 5, 0),
    scene
  );
  // The old chase-camera system drives this ArcRotateCamera in normal play.
  // Its native mouse orbit remains detached until middle-click debug mode.
  const cameraKeyboardInput = camera.inputs.attached.keyboard;
  if (cameraKeyboardInput) camera.inputs.remove(cameraKeyboardInput);
  camera.keysUp = [];
  camera.keysDown = [];
  camera.keysLeft = [];
  camera.keysRight = [];
  labState.cameraKeyboardEnabled = Boolean(camera.inputs.attached.keyboard);
  camera.lowerRadiusLimit = 0.55;
  camera.upperRadiusLimit = worldRadius * 2.2;
  camera.lowerBetaLimit = 0.015;
  camera.upperBetaLimit = Math.PI - 0.015;
  camera.wheelPrecision = 34;
  camera.panningSensibility = 75;
  camera.inertia = 0.78;
  // The streamed world radius is 420 units; debug orbit and the camera-parented horizon disc
  // stay inside 1800 units. A tighter clip range improves distant depth precision and reduces
  // Z-fighting where multiple terrain/road layers meet at shallow viewing angles.
  camera.minZ = 0.5;
  camera.maxZ = 1800;
  scene.activeCamera = camera;

  const neonGlow = new GlowLayer("drivella-neon-glow", scene, { blurKernelSize: 18 });
  const environmentNeonGlow = neonGlow;
  // A single, tighter GlowLayer keeps the grid and raised kerbs neon without a second bloom pass.
  neonGlow.intensity = 0.42;
  neonGlow.customEmissiveColorSelector = (mesh, _subMesh, material, result) => {
    const glow = mesh.metadata?.neonGlowColor;
    if (glow) {
      result.set(glow[0], glow[1], glow[2], 1);
    } else if (material?.emissiveColor) {
      result.set(material.emissiveColor.r, material.emissiveColor.g, material.emissiveColor.b, 1);
    } else {
      result.set(0, 0, 0, 0);
    }
  };
  labState.neonGlowReady = true;

  const terrainGridMinorMaterial = new StandardMaterial("terrain-grid-material", scene);
  terrainGridMinorMaterial.diffuseColor = new Color3(0.055, 0.34, 0.54);
  terrainGridMinorMaterial.emissiveColor = new Color3(0.025, 0.17, 0.29);
  terrainGridMinorMaterial.disableLighting = true;
  terrainGridMinorMaterial.alpha = 1;
  terrainGridMinorMaterial.transparencyMode = StandardMaterial.MATERIAL_OPAQUE;
  terrainGridMinorMaterial.disableDepthWrite = false;
  terrainGridMinorMaterial.backFaceCulling = false;
  // Retain the current function signature without adding the second, nested grid.
  const terrainGridMajorMaterial = terrainGridMinorMaterial;

  const terrainMaterial = new StandardMaterial("terrain-material", scene);
  terrainMaterial.diffuseColor = Color3.White();
  terrainMaterial.specularColor = new Color3(0.045, 0.035, 0.075);
  terrainMaterial.specularPower = 12;
  terrainMaterial.emissiveColor = new Color3(0.001, 0.001, 0.003);
  // Keep the heightfield exterior-only. The opaque tunnel liner owns the bore interior,
  // so terrain backfaces must not leak into tunnels.
  terrainMaterial.alpha = 1;
  terrainMaterial.transparencyMode = StandardMaterial.MATERIAL_OPAQUE;
  terrainMaterial.disableDepthWrite = false;
  terrainMaterial.backFaceCulling = true;
  terrainMaterial.twoSidedLighting = false;
  terrainMaterial.useVertexColors = true;

  const roadSamples = generateMainRoadSamples();
  const roadGridMask = createRoadGridExclusionIndex(roadSamples, { radius: 9.9, cellSize: 24 });
  const tunnels = detectTunnelSegments(roadSamples);
  const tunnelSpatialStats = registerTunnelCorridors(tunnels);
  const tunnelStats = getTunnelStats(tunnels);
  const roadStats = getRoadStats(roadSamples);
  const roadFurnitureStats = getRoadFurnitureStats(roadSamples, 128, tunnels);
  const hydrologyStats = getHydrologyStats();
  const bridgeClassification = classifyRoadHydrologyCrossings(roadSamples);
  const waterMeshes = new Map();
  const shoreMeshes = new Map();
  const roadMeshes = new Map();
  const roadFurnitureMeshes = new Map();
  const roadCurbMeshes = new Map();
  const roadMarkingMeshes = new Map();
  const tunnelMeshes = new Map();
  const roadBodies = new Map();
  const roadMaterial = new StandardMaterial("drivella-road-material", scene);
  roadMaterial.diffuseColor = Color3.White();
  roadMaterial.specularColor = new Color3(0.19, 0.23, 0.28);
  roadMaterial.specularPower = 36;
  roadMaterial.emissiveColor = Color3.Black();
  roadMaterial.alpha = 1;
  roadMaterial.transparencyMode = StandardMaterial.MATERIAL_OPAQUE;
  roadMaterial.disableDepthWrite = false;
  roadMaterial.useVertexColors = true;
  roadMaterial.backFaceCulling = false;
  roadMaterial.disableLighting = false;
  // 2 environment + 8 track lights. Headlights are injected as a dedicated
  // road-material shader contribution so they do not consume WebGL light slots.
  roadMaterial.maxSimultaneousLights = 10;
  labState.roadMaxSimultaneousLights = roadMaterial.maxSimultaneousLights;
  const roadMarkingMaterial = new StandardMaterial("drivella-road-marking-material", scene);
  roadMarkingMaterial.diffuseColor = Color3.White();
  roadMarkingMaterial.emissiveColor = new Color3(0.72, 0.72, 0.78);
  roadMarkingMaterial.alpha = 1;
  roadMarkingMaterial.transparencyMode = StandardMaterial.MATERIAL_OPAQUE;
  roadMarkingMaterial.disableDepthWrite = false;
  roadMarkingMaterial.specularColor = Color3.Black();
  roadMarkingMaterial.disableLighting = true;
  roadMarkingMaterial.useVertexColors = true;
  roadMarkingMaterial.backFaceCulling = false;
  const roadCurbMaterial = new StandardMaterial("drivella-neon-fence-material", scene);
  roadCurbMaterial.diffuseColor = Color3.White();
  roadCurbMaterial.emissiveColor = Color3.White();
  roadCurbMaterial.alpha = 1;
  roadCurbMaterial.transparencyMode = StandardMaterial.MATERIAL_OPAQUE;
  roadCurbMaterial.disableDepthWrite = false;
  roadCurbMaterial.specularColor = Color3.Black();
  roadCurbMaterial.disableLighting = true;
  roadCurbMaterial.useVertexColors = true;
  roadCurbMaterial.backFaceCulling = false;
  const roadFurnitureMaterial = new StandardMaterial("drivella-road-furniture-material", scene);
  roadFurnitureMaterial.diffuseColor = Color3.White();
  roadFurnitureMaterial.specularColor = new Color3(0.18, 0.21, 0.22);
  roadFurnitureMaterial.specularPower = 14;
  roadFurnitureMaterial.alpha = 1;
  roadFurnitureMaterial.transparencyMode = StandardMaterial.MATERIAL_OPAQUE;
  roadFurnitureMaterial.disableDepthWrite = false;
  roadFurnitureMaterial.emissiveColor = Color3.Black();
  roadFurnitureMaterial.useVertexColors = true;
  roadFurnitureMaterial.backFaceCulling = false;

  const tunnelMaterial = new StandardMaterial("drivella-tunnel-material", scene);
  tunnelMaterial.diffuseColor = Color3.White();
  tunnelMaterial.emissiveColor = new Color3(0.008, 0.01, 0.014);
  tunnelMaterial.alpha = 1;
  tunnelMaterial.transparencyMode = StandardMaterial.MATERIAL_OPAQUE;
  tunnelMaterial.disableDepthWrite = false;
  tunnelMaterial.specularColor = new Color3(0.055, 0.065, 0.08);
  tunnelMaterial.specularPower = 18;
  tunnelMaterial.useVertexColors = true;
  tunnelMaterial.backFaceCulling = false;
  tunnelMaterial.twoSidedLighting = true;
  tunnelMaterial.forceDepthWrite = true;

  const tunnelNeonMaterial = new StandardMaterial("drivella-tunnel-neon-material", scene);
  tunnelNeonMaterial.diffuseColor = Color3.White();
  tunnelNeonMaterial.emissiveColor = new Color3(0.045, 0.58, 0.82);
  tunnelNeonMaterial.disableLighting = true;
  tunnelNeonMaterial.useVertexColors = true;
  tunnelNeonMaterial.alpha = 1;
  tunnelNeonMaterial.transparencyMode = StandardMaterial.MATERIAL_OPAQUE;
  tunnelNeonMaterial.disableDepthWrite = false;
  tunnelNeonMaterial.backFaceCulling = false;

  const tunnelFloorMaterial = new StandardMaterial("drivella-tunnel-apron-material", scene);
  tunnelFloorMaterial.diffuseColor = Color3.White();
  tunnelFloorMaterial.emissiveColor = new Color3(0.008, 0.01, 0.014);
  tunnelFloorMaterial.alpha = 1;
  tunnelFloorMaterial.transparencyMode = StandardMaterial.MATERIAL_OPAQUE;
  tunnelFloorMaterial.disableDepthWrite = false;
  tunnelFloorMaterial.specularColor = new Color3(0.045, 0.055, 0.07);
  tunnelFloorMaterial.specularPower = 12;
  tunnelFloorMaterial.useVertexColors = true;
  tunnelFloorMaterial.backFaceCulling = false;

  const waterMaterial = new StandardMaterial("drivella-water-material", scene);
  waterMaterial.diffuseColor = Color3.White();
  waterMaterial.emissiveColor = new Color3(0.06, 0.06, 0.06);
  waterMaterial.specularColor = new Color3(0.68, 0.84, 0.9);
  waterMaterial.specularPower = 96;
  waterMaterial.useVertexColors = true;
  // The river/lake surface is the sole intentionally transparent world material.
  // It blends over opaque ground, but opaque road/terrain/tunnel surfaces always win the depth test.
  waterMaterial.alpha = 0.84;
  waterMaterial.transparencyMode = StandardMaterial.MATERIAL_ALPHABLEND;
  waterMaterial.disableDepthWrite = true;
  waterMaterial.backFaceCulling = false;

  const shoreMaterial = new StandardMaterial("drivella-shore-material", scene);
  shoreMaterial.diffuseColor = Color3.White();
  shoreMaterial.emissiveColor = new Color3(0.045, 0.045, 0.045);
  shoreMaterial.alpha = 1;
  shoreMaterial.transparencyMode = StandardMaterial.MATERIAL_OPAQUE;
  shoreMaterial.disableDepthWrite = false;
  shoreMaterial.specularColor = new Color3(0.1, 0.12, 0.1);
  shoreMaterial.specularPower = 10;
  shoreMaterial.useVertexColors = true;
  shoreMaterial.backFaceCulling = false;

  const terrainCollisionMeshes = new Map();
  const terrainGridMeshes = new Map();
  const terrainBodies = new Map();
  const tunnelFloorMeshes = new Map();
  const tunnelShellCollisionMeshes = new Map();
  const tunnelShellBodies = new Map();
  const biomeMeshes = new Map();
  const rockBodies = new Map();
  const biomeMaterial = new StandardMaterial("biome-props-material", scene);
  biomeMaterial.diffuseColor = Color3.White();
  biomeMaterial.specularColor = new Color3(0.06, 0.08, 0.07);
  biomeMaterial.specularPower = 8;
  biomeMaterial.emissiveColor = new Color3(0.045, 0.045, 0.045);
  biomeMaterial.alpha = 1;
  biomeMaterial.transparencyMode = StandardMaterial.MATERIAL_OPAQUE;
  biomeMaterial.disableDepthWrite = false;
  biomeMaterial.useVertexColors = true;
  biomeMaterial.backFaceCulling = false;
  const rockMaterial = new StandardMaterial("biome-rock-material", scene);
  rockMaterial.diffuseColor = Color3.White();
  rockMaterial.specularColor = new Color3(0.14, 0.17, 0.2);
  rockMaterial.specularPower = 18;
  rockMaterial.emissiveColor = new Color3(0.055, 0.055, 0.055);
  rockMaterial.alpha = 1;
  rockMaterial.transparencyMode = StandardMaterial.MATERIAL_OPAQUE;
  rockMaterial.disableDepthWrite = false;
  rockMaterial.useVertexColors = true;
  rockMaterial.backFaceCulling = false;
  const chunkManager = new SpatialChunkManager({
    chunkSize: 128,
    radius: worldRadius,
    maxActiveChunks: 512,
    onCreate: (chunk) => {
      const payload = {
        terrainMesh: null,
        terrainCollisionMesh: null,
        terrainGrid: null,
        biome: null,
        roadMesh: null,
        roadMarkingMesh: null,
        roadCurbMeshes: [],
        roadFurnitureMesh: null,
        roadFurnitureStats: null,
        tunnelMesh: null,
        tunnelNeonMesh: null,
        tunnelFloorMesh: null,
        tunnelShellCollisionMesh: null,
        tunnelGeometryStats: null,
        waterMesh: null,
        shoreMesh: null,
        hydrologyStats: null
      };
      if (chunk.y === terrainChunkLayer(chunk.x, chunk.z, 128)) {
        const terrainChunk = createTerrainChunk(scene, chunk.x, chunk.y, chunk.z, 128, terrainMaterial);
        const mesh = terrainChunk.terrainMesh;
        payload.terrainMesh = mesh;
        payload.terrainCollisionMesh = terrainChunk.collisionMesh;
        terrainCollisionMeshes.set(chunk.key, terrainChunk.collisionMesh);
        const terrainGrid = createTerrainGridChunk(scene, chunk.x, chunk.y, chunk.z, 128, terrainGridMinorMaterial, terrainGridMajorMaterial, roadGridMask);
        payload.terrainGrid = terrainGrid;
        terrainGridMeshes.set(chunk.key, terrainGrid);
        labState.terrainGridChunks = terrainGridMeshes.size;
        labState.terrainGridMeshCount += Number(Boolean(terrainGrid.minorMesh)) + Number(Boolean(terrainGrid.majorMesh));
        const biome = createBiomeChunk(scene, chunk, 128, biomeMaterial, rockMaterial);
        payload.biome = biome;
        if (biome.vegetationMesh || biome.rockMesh) biomeMeshes.set(chunk.key, biome);

        const roadGeometry = buildRoadChunkGeometry(roadSamples, chunk.x, chunk.y, chunk.z, 128);
        const roadCurbGeometry = buildRoadCurbChunkGeometry(roadSamples, chunk.x, chunk.y, chunk.z, 128);
        const roadOrigin = new Vector3(chunk.x * 128, chunk.y * 128, chunk.z * 128);
        const roadMesh = createCombinedPropMesh(
          scene, `road-${chunk.x}-${chunk.y}-${chunk.z}`, roadGeometry, roadMaterial, roadOrigin,
          { neonize: false }
        );
        const roadMarkingMesh = createCombinedPropMesh(
          scene, `road-markings-${chunk.x}-${chunk.y}-${chunk.z}`,
          roadGeometry.markingGeometry, roadMarkingMaterial, roadOrigin, { neonize: false }
        );
        if (roadMarkingMesh) {
          payload.roadMarkingMesh = roadMarkingMesh;
          roadMarkingMeshes.set(chunk.key, roadMarkingMesh);
          // White paint must stay crisp and must not be smeared by the neon bloom.
          environmentNeonGlow.addExcludedMesh(roadMarkingMesh);
        }
        if (roadMesh) {
          payload.roadMesh = roadMesh;
          roadMeshes.set(chunk.key, roadMesh);
          environmentNeonGlow.addExcludedMesh(roadMesh);
          if (scene.getPhysicsEngine()) {
            const roadBody = addPhysicalProbe(scene, roadMesh, 0, PhysicsShapeType.MESH, { friction: 0.94, restitution: 0.02 });
            roadBodies.set(chunk.key, roadBody);
          }
        }
        const furnitureGeometry = buildRoadFurnitureChunkGeometry(roadSamples, chunk.x, chunk.y, chunk.z, 128, tunnels);
        payload.roadFurnitureStats = {
          bridgePiers: furnitureGeometry.bridgePiers,
          bridgeGirderSegments: furnitureGeometry.bridgeGirderSegments
        };
        labState.bridgePiers += furnitureGeometry.bridgePiers;
        labState.bridgeGirderSegments += furnitureGeometry.bridgeGirderSegments;
        const leftFenceMesh = createCombinedPropMesh(
          scene, `road-fence-pink-${chunk.x}-${chunk.y}-${chunk.z}`,
          roadCurbGeometry.left, roadCurbMaterial, roadOrigin,
          { neonize: false, glowColor: [1.25, 0.08, 0.60] }
        );
        const rightFenceMesh = createCombinedPropMesh(
          scene, `road-fence-cyan-${chunk.x}-${chunk.y}-${chunk.z}`,
          roadCurbGeometry.right, roadCurbMaterial, roadOrigin,
          { neonize: false, glowColor: [0.10, 0.92, 1.28] }
        );
        payload.roadCurbMeshes = [leftFenceMesh, rightFenceMesh].filter(Boolean);
        if (payload.roadCurbMeshes.length) roadCurbMeshes.set(chunk.key, payload.roadCurbMeshes);
        const furnitureMesh = createCombinedPropMesh(
          scene, `road-furniture-${chunk.x}-${chunk.y}-${chunk.z}`, furnitureGeometry, roadFurnitureMaterial, roadOrigin,
          { neonize: false }
        );
        if (furnitureMesh) {
          payload.roadFurnitureMesh = furnitureMesh;
          roadFurnitureMeshes.set(chunk.key, furnitureMesh);
          environmentNeonGlow.addExcludedMesh(furnitureMesh);
        }
        const tunnelGeometry = buildTunnelChunkGeometry(
          tunnels, chunk.x, chunk.y, chunk.z, 128,
          {
            roadHalfWidth: ROAD_HALF_WIDTH,
            roadShoulderWidth: ROAD_SHOULDER_WIDTH,
            floorSupportHalfWidth: TUNNEL_FLOOR_SUPPORT_HALF_WIDTH
          }
        );
        payload.tunnelGeometryStats = {
          portalCount: tunnelGeometry.portalCount,
          segmentCount: tunnelGeometry.segmentCount,
          ribCount: tunnelGeometry.ribCount,
          lightSegments: tunnelGeometry.lightSegments,
          floorSegments: tunnelGeometry.floorGeometry.segmentCount,
          neonArches: tunnelGeometry.neonGeometry.archCount,
          neonRails: tunnelGeometry.neonGeometry.serviceRailSegments
        };
        labState.tunnelPortals += tunnelGeometry.portalCount;
        labState.tunnelRibs += tunnelGeometry.ribCount;
        labState.tunnelLights += tunnelGeometry.lightSegments;
        const tunnelMesh = createCombinedPropMesh(
          scene, `tunnel-${chunk.x}-${chunk.y}-${chunk.z}`, tunnelGeometry, tunnelMaterial, roadOrigin,
          { neonize: false }
        );
        if (tunnelMesh) {
          // Keep the basalt lining dark; the global neon pass must not brighten
          // the complete inner bore into a white surface.
          environmentNeonGlow.addExcludedMesh(tunnelMesh);
          payload.tunnelMesh = tunnelMesh;
          tunnelMeshes.set(chunk.key, tunnelMesh);
        }
        const tunnelNeonMesh = createCombinedPropMesh(
          scene, `tunnel-neon-${chunk.x}-${chunk.y}-${chunk.z}`,
          tunnelGeometry.neonGeometry, tunnelNeonMaterial, roadOrigin,
          { neonize: false, glowColor: [0.08, 0.82, 1.28] }
        );
        if (tunnelNeonMesh) {
          // Separate opaque geometry lets the neon glow without washing the basalt shell.
          payload.tunnelNeonMesh = tunnelNeonMesh;
          tunnelNeonMesh.renderingGroupId = 0;
        }

        // Separate walkable shoulder aprons meet the outside road shoulder.
        // The hidden shell collider contains roof, sidewalls and floor strips,
        // but deliberately has no end-cap triangles at either portal.
        const tunnelFloorMesh = createCombinedPropMesh(
          scene,
          `tunnel-floor-${chunk.x}-${chunk.y}-${chunk.z}`,
          tunnelGeometry.floorGeometry,
          tunnelFloorMaterial,
          roadOrigin,
          { neonize: false }
        );
        if (tunnelFloorMesh) {
          payload.tunnelFloorMesh = tunnelFloorMesh;
          tunnelFloorMeshes.set(chunk.key, tunnelFloorMesh);
        }
        const tunnelShellCollisionMesh = createCollisionMeshFromGeometry(
          scene,
          `tunnel-shell-collider-${chunk.x}-${chunk.y}-${chunk.z}`,
          tunnelGeometry.collisionGeometry,
          roadOrigin,
          { tunnelShellCollider: true, floorSupportHalfWidth: tunnelGeometry.floorSupportHalfWidth }
        );
        if (tunnelShellCollisionMesh) {
          payload.tunnelShellCollisionMesh = tunnelShellCollisionMesh;
          tunnelShellCollisionMeshes.set(chunk.key, tunnelShellCollisionMesh);
        }
        labState.tunnelFloorMeshCount = tunnelFloorMeshes.size;
        labState.tunnelFloorSupportHalfWidth = tunnelGeometry.floorSupportHalfWidth;

        const waterGeometry = buildHydrologyChunkGeometry(chunk.x, chunk.y, chunk.z, 128, terrainHeight);
        payload.hydrologyStats = {
          riverSegments: waterGeometry.riverSegments,
          lakeTriangles: waterGeometry.lakeTriangles
        };
        labState.riverSegments += waterGeometry.riverSegments;
        labState.lakeTriangles += waterGeometry.lakeTriangles;
        const waterMesh = createCombinedPropMesh(
          scene, `water-${chunk.x}-${chunk.y}-${chunk.z}`, waterGeometry.water, waterMaterial, roadOrigin
        );
        if (waterMesh) {
          payload.waterMesh = waterMesh;
          waterMeshes.set(chunk.key, waterMesh);
        }
        const shoreMesh = createCombinedPropMesh(
          scene, `shore-${chunk.x}-${chunk.y}-${chunk.z}`, waterGeometry.shore, shoreMaterial, roadOrigin
        );
        if (shoreMesh) {
          payload.shoreMesh = shoreMesh;
          shoreMeshes.set(chunk.key, shoreMesh);
        }
        if (biome.rockMesh && scene.getPhysicsEngine()) {
          const rockBody = addPhysicalProbe(scene, biome.rockMesh, 0, PhysicsShapeType.MESH, { friction: 0.88, restitution: 0.04 });
          rockBodies.set(chunk.key, rockBody);
        }
        if (scene.getPhysicsEngine()) {
          const collisionMesh = payload.terrainCollisionMesh;
          if (collisionMesh?.metadata?.terrainCollider !== true) {
            throw new Error(`Terrain chunk ${chunk.key} has no dedicated collision mesh.`);
          }
          const body = addPhysicalProbe(scene, collisionMesh, 0, PhysicsShapeType.MESH, { friction: 0.96, restitution: 0.02 });
          terrainBodies.set(chunk.key, body);
          updateTerrainCollisionDiagnostics();
          if (payload.tunnelShellCollisionMesh) {
            const floorBody = addPhysicalProbe(
              scene, payload.tunnelShellCollisionMesh, 0, PhysicsShapeType.MESH,
              { friction: 0.94, restitution: 0.01 }
            );
            tunnelShellBodies.set(chunk.key, floorBody);
            labState.tunnelShellBodyCount = tunnelShellBodies.size;
          }
        }
      }
      return payload;
    },
    onDispose: (payload, chunk) => {
      if (payload?.terrainGrid) {
        payload.terrainGrid.minorMesh?.dispose();
        payload.terrainGrid.majorMesh?.dispose();
        terrainGridMeshes.delete(chunk.key);
        labState.terrainGridChunks = terrainGridMeshes.size;
        labState.terrainGridMeshCount = Math.max(0, labState.terrainGridMeshCount
          - Number(Boolean(payload.terrainGrid.minorMesh)) - Number(Boolean(payload.terrainGrid.majorMesh)));
      }
      const body = terrainBodies.get(chunk.key);
      if (body) {
        body.dispose();
        terrainBodies.delete(chunk.key);
      }
      const roadBody = roadBodies.get(chunk.key);
      if (roadBody) {
        roadBody.dispose();
        roadBodies.delete(chunk.key);
      }
      if (payload?.roadMesh) {
        payload.roadMesh.dispose();
        roadMeshes.delete(chunk.key);
      }
      if (payload?.roadMarkingMesh) {
        payload.roadMarkingMesh.dispose();
        roadMarkingMeshes.delete(chunk.key);
      }
      if (payload?.roadCurbMeshes?.length) {
        for (const fenceMesh of payload.roadCurbMeshes) fenceMesh.dispose();
        roadCurbMeshes.delete(chunk.key);
      }
      if (payload?.roadFurnitureMesh) {
        payload.roadFurnitureMesh.dispose();
        roadFurnitureMeshes.delete(chunk.key);
      }
      if (payload?.roadFurnitureStats) {
        labState.bridgePiers = Math.max(0, labState.bridgePiers - payload.roadFurnitureStats.bridgePiers);
        labState.bridgeGirderSegments = Math.max(0, labState.bridgeGirderSegments - payload.roadFurnitureStats.bridgeGirderSegments);
      }
      if (payload?.tunnelGeometryStats) {
        labState.tunnelPortals = Math.max(0, labState.tunnelPortals - payload.tunnelGeometryStats.portalCount);
        labState.tunnelRibs = Math.max(0, labState.tunnelRibs - payload.tunnelGeometryStats.ribCount);
        labState.tunnelLights = Math.max(0, labState.tunnelLights - payload.tunnelGeometryStats.lightSegments);
      }
      if (payload?.tunnelMesh) {
        payload.tunnelMesh.dispose();
        tunnelMeshes.delete(chunk.key);
      }
      if (payload?.tunnelNeonMesh) payload.tunnelNeonMesh.dispose();
      const tunnelFloorBody = tunnelShellBodies.get(chunk.key);
      if (tunnelFloorBody) {
        tunnelFloorBody.dispose();
        tunnelShellBodies.delete(chunk.key);
      }
      const tunnelShellBody = tunnelShellBodies.get(chunk.key);
      if (tunnelShellBody) {
        tunnelShellBody.dispose();
        tunnelShellBodies.delete(chunk.key);
      }
      if (payload?.tunnelShellCollisionMesh) {
        payload.tunnelShellCollisionMesh.dispose();
        tunnelShellCollisionMeshes.delete(chunk.key);
      }
      if (payload?.tunnelFloorMesh) {
        payload.tunnelFloorMesh.dispose();
        tunnelFloorMeshes.delete(chunk.key);
      }
      labState.tunnelFloorMeshCount = tunnelFloorMeshes.size;
      labState.tunnelShellBodyCount = tunnelShellBodies.size;
      labState.tunnelShellTriangleCount = [...tunnelShellCollisionMeshes.values()]
        .reduce((sum, mesh) => sum + (mesh.metadata?.triangleCount ?? 0), 0);
      if (payload?.hydrologyStats) {
        labState.riverSegments = Math.max(0, labState.riverSegments - payload.hydrologyStats.riverSegments);
        labState.lakeTriangles = Math.max(0, labState.lakeTriangles - payload.hydrologyStats.lakeTriangles);
      }
      if (payload?.waterMesh) {
        payload.waterMesh.dispose();
        waterMeshes.delete(chunk.key);
      }
      if (payload?.shoreMesh) {
        payload.shoreMesh.dispose();
        shoreMeshes.delete(chunk.key);
      }
      const rockBody = rockBodies.get(chunk.key);
      if (rockBody) {
        rockBody.dispose();
        rockBodies.delete(chunk.key);
      }
      if (payload?.biome) {
        payload.biome.vegetationMesh?.dispose();
        payload.biome.rockMesh?.dispose();
        biomeMeshes.delete(chunk.key);
      }
      if (payload?.terrainCollisionMesh) {
        payload.terrainCollisionMesh.dispose();
        terrainCollisionMeshes.delete(chunk.key);
      }
      if (payload?.terrainMesh) payload.terrainMesh.dispose();
      updateTerrainCollisionDiagnostics();
    }
  });
  chunkManager.update({ x: 0, y: 0, z: 0 });
  createSpatialReference(scene, worldRadius);

  scene.clearColor = new Color4(0.018, 0.027, 0.052, 1);
  scene.fogMode = Scene.FOGMODE_EXP2;
  scene.fogDensity = 0.000035;
  scene.fogColor = new Color3(0.055, 0.075, 0.09);
  scene.imageProcessingConfiguration.exposure = 1.18;
  scene.imageProcessingConfiguration.contrast = 1.12;

  return {
    camera, sun, neonGlow, roadMaterial, chunkManager,
    terrainCollisionMeshes, terrainGridMeshes, terrainBodies,
    tunnelFloorMeshes, tunnelShellCollisionMeshes, tunnelShellBodies,
    biomeMeshes, rockBodies, roadSamples, roadStats, roadFurnitureStats,
    hydrologyStats, bridgeClassification, tunnels, tunnelStats, tunnelSpatialStats,
    tunnelMeshes, waterMeshes, shoreMeshes, roadMeshes, roadMarkingMeshes,
    roadCurbMeshes, roadFurnitureMeshes, roadBodies
  };
}

function createCollisionMeshFromGeometry(scene, name, geometry, origin, metadata = {}) {
  if (!geometry?.indices?.length) return null;
  const mesh = new Mesh(name, scene);
  const normals = [];
  VertexData.ComputeNormals(geometry.positions, geometry.indices, normals);
  const data = new VertexData();
  data.positions = geometry.positions;
  data.indices = geometry.indices;
  data.normals = normals;
  data.applyToMesh(mesh, true);
  mesh.position.copyFrom(origin);
  mesh.isVisible = false;
  mesh.visibility = 0;
  mesh.isPickable = false;
  mesh.metadata = {
    spatialChunk: true,
    tunnelShellCollider: true,
    triangleCount: geometry.indices.length / 3,
    ...metadata
  };
  return mesh;
}

function addPhysicalProbe(scene, mesh, mass, shape, options = {}) {
  return new PhysicsAggregate(mesh, shape, {
    mass,
    friction: options.friction ?? 0.82,
    restitution: options.restitution ?? 0.12
  }, scene);
}

function updateTerrainCollisionDiagnostics() {
  if (!terrainCollisionMeshes || !terrainBodies) return;
  const meshes = [...terrainCollisionMeshes.values()];
  const holeMeshes = meshes.filter((mesh) => (mesh.metadata?.tunnelHoleTriangleCount ?? 0) > 0);
  const invalidBodyKeys = [...terrainBodies.keys()].filter((key) =>
    terrainCollisionMeshes.get(key)?.metadata?.terrainCollider !== true
  );
  labState.terrainColliderMeshCount = meshes.length;
  labState.terrainColliderBodyCount = terrainBodies.size;
  labState.terrainCollisionHoleChunks = holeMeshes.length;
  labState.terrainCollisionHoleTriangles = holeMeshes.reduce(
    (sum, mesh) => sum + mesh.metadata.tunnelHoleTriangleCount, 0
  );
  labState.terrainColliderInvalidBodyCount = invalidBodyKeys.length;
  labState.terrainColliderBindingValid = meshes.length > 0
    && terrainBodies.size === meshes.length
    && invalidBodyKeys.length === 0;
}

let engine;
let scene;
let camera;
let chunkManager;
let terrainCollisionMeshes;
let terrainGridMeshes;
let terrainBodies;
let tunnelFloorMeshes;
let tunnelShellCollisionMeshes;
let tunnelShellBodies;
let biomeMeshes;
let rockBodies;
let roadSamples;
let roadStats;
let roadMeshes;
let roadFurnitureMeshes;
let waterMeshes;
let shoreMeshes;
let roadBodies;
let tunnels;
let tunnelMeshes;
let havokAttemptRunning = false;
let havokInstance = null;
let vehicle = null;
let driveAudio = null;
let cameraMode = 1;
let cameraDebugMode = false;
let followCameraPosition = null;
let followCameraTarget = null;
const followCameraRay = new PhysicsRaycastResult();
let followCameraClearanceDistance = NaN;
let followLookYaw = 0;
let followLookPitch = 0;
let followLookActive = false;
let followLookReturning = false;
let followLookPointerId = null;
let followLookPointerX = 0;
let followLookPointerY = 0;
let lastVehicleChunkPosition = null;

const CAMERA_MODES = Object.freeze([
  { name: "HOOD", cameraOffset: 1.28, cameraHeight: 1.38, lookAhead: 48, targetHeight: 1.08, fov: 76, positionLag: 0.16, targetLag: 0.10 },
  { name: "CLOSE CHASE", cameraOffset: -7.2, cameraHeight: 2.45, lookAhead: 19, targetHeight: 0.72, fov: 68, positionLag: 0.27, targetLag: 0.15 },
  { name: "WIDE CHASE", cameraOffset: -14, cameraHeight: 4.25, lookAhead: 24, targetHeight: 0.72, fov: 66, positionLag: 0.34, targetLag: 0.19 },
  { name: "LOW CHASE", cameraOffset: -11, cameraHeight: 1.72, lookAhead: 22, targetHeight: 0.65, fov: 70, positionLag: 0.30, targetLag: 0.17 }
]);

function updateCameraLabel() {
  const mode = cameraDebugMode ? "ENGINE ORBIT / DEBUG" : CAMERA_MODES[cameraMode].name;
  labState.cameraMode = cameraMode;
  labState.cameraModeLabel = mode;
  labState.cameraDebugMode = cameraDebugMode;
  const label = document.getElementById("cameraLabel");
  if (label) label.textContent = cameraDebugMode ? "CAM · DEBUG ORBIT" : "CAM " + (cameraMode + 1) + " · " + mode;
}

function resetFollowCameraState() {
  followCameraPosition = null;
  followCameraTarget = null;
  followCameraClearanceDistance = NaN;
  labState.cameraFollowReady = false;
  labState.cameraFollowFinite = false;
}

function setCameraMode(nextMode) {
  const resolvedMode = ((nextMode % CAMERA_MODES.length) + CAMERA_MODES.length) % CAMERA_MODES.length;
  if (resolvedMode !== cameraMode) {
    cameraMode = resolvedMode;
    // Do not interpolate a camera through the car when switching hood/chase modes.
    // Rebuild its target ray on the next frame and test the new position from scratch.
    resetFollowCameraState();
  }
  updateCameraLabel();
}

function toggleDebugCamera(force = !cameraDebugMode) {
  if (!camera) return;
  const wasDebugCamera = cameraDebugMode;
  cameraDebugMode = Boolean(force);
  if (cameraDebugMode) {
    camera.attachControl(canvas, true);
    camera.inertia = 0.78;
  } else {
    camera.detachControl(canvas);
    followLookActive = false;
    followLookPointerId = null;
    followLookReturning = Math.abs(followLookYaw) > 0.004 || Math.abs(followLookPitch) > 0.004;
    if (wasDebugCamera) resetFollowCameraState();
  }
  updateCameraLabel();
}

function updateFollowCamera(force = false) {
  if (!camera || !vehicle || cameraDebugMode) return;
  const telemetry = vehicle.getTelemetry();
  const position = vehicle.getPosition();
  const mode = CAMERA_MODES[cameraMode];
  const dt = clamp((engine?.getDeltaTime?.() ?? 16.667) / 1000, 0, 0.05);
  if (followLookReturning && !followLookActive) {
    const settle = Math.exp(-dt * 17);
    followLookYaw *= settle;
    followLookPitch *= settle;
    if (Math.abs(followLookYaw) < 0.004 && Math.abs(followLookPitch) < 0.004) {
      followLookYaw = 0;
      followLookPitch = 0;
      followLookReturning = false;
    }
  }

  const vehicleYaw = Number.isFinite(telemetry.unwrappedYaw)
    ? telemetry.unwrappedYaw
    : Math.atan2(telemetry.bodyForwardX ?? 0, telemetry.bodyForwardZ ?? 1);
  const yaw = vehicleYaw + followLookYaw;
  const forwardX = Math.sin(yaw);
  const forwardZ = Math.cos(yaw);
  const cameraPosition = new Vector3(
    position.x + forwardX * mode.cameraOffset,
    position.y + mode.cameraHeight,
    position.z + forwardZ * mode.cameraOffset
  );
  const targetPitchLift = clamp(-telemetry.pitch * mode.lookAhead * 0.16, -2.4, 2.4);
  const target = new Vector3(
    position.x + forwardX * mode.lookAhead,
    position.y + mode.targetHeight + targetPitchLift - followLookPitch * 13,
    position.z + forwardZ * mode.lookAhead
  );

  if (force || !followCameraPosition || !followCameraTarget) {
    followCameraPosition = cameraPosition;
    followCameraTarget = target;
  } else {
    const positionAlpha = 1 - Math.exp(-dt / mode.positionLag);
    const targetAlpha = 1 - Math.exp(-dt / mode.targetLag);
    followCameraPosition = Vector3.Lerp(followCameraPosition, cameraPosition, positionAlpha);
    followCameraTarget = Vector3.Lerp(followCameraTarget, target, targetAlpha);
  }

  // The chase camera is a physical observer: never let it cross terrain or tunnel geometry.
  // Terrain is intentionally one-sided, so camera clipping can otherwise look like transparent ground.
  const cameraAnchor = position.add(new Vector3(0, 1.2, 0));
  const desiredCameraOffset = followCameraPosition.subtract(cameraAnchor);
  const desiredCameraDistance = desiredCameraOffset.length();
  let permittedCameraDistance = desiredCameraDistance;
  let cameraOccluded = false;
  const physics = scene?.getPhysicsEngine?.();

  if (physics?.raycastToRef && desiredCameraDistance > 0.5) {
    physics.raycastToRef(
      cameraAnchor,
      followCameraPosition,
      followCameraRay,
      { ignoreBody: vehicle.aggregate?.body }
    );
    if (followCameraRay.hasHit) {
      const safeDistance = calculateSafeCameraDistance(
        cameraAnchor,
        followCameraPosition,
        followCameraRay.hitPointWorld,
        0.85
      );
      if (safeDistance !== null) {
        permittedCameraDistance = safeDistance;
        cameraOccluded = true;
      }
    }
  }

  // Pull inward immediately when an obstruction appears; recover outward gently
  // after the complete ray clears. The resolved position remains on the tested ray.
  if (!Number.isFinite(followCameraClearanceDistance) || force) {
    followCameraClearanceDistance = permittedCameraDistance;
  } else if (cameraOccluded || permittedCameraDistance < followCameraClearanceDistance) {
    followCameraClearanceDistance = permittedCameraDistance;
  } else {
    const recovery = 1 - Math.exp(-dt * 4.5);
    followCameraClearanceDistance += (permittedCameraDistance - followCameraClearanceDistance) * recovery;
  }

  const cameraDirection = desiredCameraDistance > 1e-6
    ? desiredCameraOffset.scale(1 / desiredCameraDistance)
    : new Vector3(0, 0, -1);
  const resolvedCameraPosition = cameraAnchor.add(cameraDirection.scale(followCameraClearanceDistance));
  const offset = resolvedCameraPosition.subtract(followCameraTarget);
  const radius = Math.max(0.65, offset.length());
  labState.cameraOccluded = cameraOccluded;
  labState.cameraClearanceDistance = Number(followCameraClearanceDistance.toFixed(3));
  camera.target.copyFrom(followCameraTarget);
  camera.radius = radius;
  camera.alpha = Math.atan2(offset.z, offset.x);
  camera.beta = Math.acos(clamp(offset.y / radius, -0.999, 0.999));
  camera.fov = mode.fov * Math.PI / 180;
  camera.lowerRadiusLimit = 0.55;
  camera.upperRadiusLimit = 100;
  labState.cameraFollowAlpha = camera.alpha;
  labState.cameraFollowBeta = camera.beta;
  labState.cameraFollowRadius = camera.radius;
  labState.cameraFollowFinite = [
    camera.alpha, camera.beta, camera.radius,
    camera.target.x, camera.target.y, camera.target.z
  ].every(Number.isFinite);
  labState.cameraFollowReady = labState.cameraFollowFinite;
}

function syncAudioControls(status = driveAudio?.getStatus?.()) {
  if (!status) return;
  labState.audioReady = Boolean(driveAudio?.context);
  labState.audioContextState = driveAudio?.context?.state ?? "locked";
  labState.musicTrackCount = status.trackCount;
  labState.musicTrackNumbers = status.trackNumbers;
  labState.currentMusicTrack = status.currentTrack;
  labState.musicEnabled = status.enabled;
  labState.sfxEnabled = status.sfxEnabled;
  const musicLabel = document.getElementById("musicLabel");
  const musicButton = document.getElementById("musicToggle");
  const sfxButton = document.getElementById("sfxToggle");
  if (musicLabel) musicLabel.textContent = driveAudio?.lastStatus ?? "♫ MUSIC SCANNING…";
  if (musicButton) musicButton.textContent = status.enabled ? "MUSIC ON" : "MUSIC OFF";
  if (sfxButton) sfxButton.textContent = status.sfxEnabled ? "SFX ON" : "SFX OFF";
}

function endFollowLook(event = null) {
  if (!followLookActive) return;
  if (event?.pointerId !== undefined && event.pointerId !== followLookPointerId) return;
  const pointerId = followLookPointerId;
  followLookActive = false;
  followLookPointerId = null;
  followLookReturning = Math.abs(followLookYaw) > 0.004 || Math.abs(followLookPitch) > 0.004;
  try {
    if (pointerId !== null && canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
  } catch {}
}
let probeMesh = null;
let roadProbeMesh = null;
let roadProbeStableFrames = 0;
let lastRoadProbePosition = null;
let frameCounter = 0;
let lastProbeY = null;
let probeStableFrames = 0;
const dynamicMeshes = [];

function findStableRoadProbeSample(samples, excludedSample = null, minSeparation = 0) {
  let best = null;
  let bestScore = Infinity;
  for (let index = 0; index < samples.length; index += 1) {
    const previous = samples[(index - 1 + samples.length) % samples.length];
    const current = samples[index];
    if (Math.hypot(current.x, current.z) < 32) continue;
    if (excludedSample && Math.hypot(current.x-excludedSample.x,current.z-excludedSample.z) < minSeparation) continue;
    const next = samples[(index + 1) % samples.length];
    const distance = Math.hypot(next.x - previous.x, next.z - previous.z);
    const grade = Math.abs(next.y - previous.y) / Math.max(distance, 0.001);
    const score = grade + Math.abs(current.bank) * 0.45;
    if (score < bestScore) {
      bestScore = score;
      best = { sample: current, grade, index };
    }
  }
  return best;
}

function findDirectionalGradeRoadSample(samples, tunnelSegments, direction) {
  if (direction !== "uphill" && direction !== "downhill") {
    throw new TypeError("Grade test mode must be uphill or downhill.");
  }
  let best = null;
  let bestDirectionalGrade = 0.035;
  for (let index = 0; index < samples.length; index += 1) {
    if (isTunnelSampleIndex(index, tunnelSegments, samples.length)) continue;
    const previous = samples[(index - 1 + samples.length) % samples.length];
    const current = samples[index];
    const next = samples[(index + 1) % samples.length];
    if (Math.hypot(current.x, current.z) < 32) continue;
    if (Math.abs(current.bank ?? 0) > 0.08) continue;

    const distance = Math.hypot(next.x - previous.x, next.z - previous.z);
    if (distance < 0.001) continue;
    const signedGrade = (next.y - previous.y) / distance;
    const directionalGrade = direction === "uphill" ? signedGrade : -signedGrade;
    if (directionalGrade > bestDirectionalGrade) {
      bestDirectionalGrade = directionalGrade;
      best = {
        sample: current,
        grade: Math.abs(signedGrade),
        signedGrade,
        index
      };
    }
  }
  return best;
}

function spawnDynamicBox(x, y, z) {
  if (!labState.physicsReady) return null;
  const box = MeshBuilder.CreateBox("runtime-test-crate", { size: 5 }, scene);
  box.position.set(x, y, z);
  const mat = new StandardMaterial("runtime-test-crate-material", scene);
  mat.diffuseColor = new Color3(0.025, 0.58, 0.9);
  mat.emissiveColor = new Color3(0.015, 0.24, 0.48);
  mat.metallic = 0.28;
  mat.roughness = 0.42;
  box.material = mat;
  const body = addPhysicalProbe(scene, box, 24, PhysicsShapeType.BOX, { restitution: 0.18 });
  dynamicMeshes.push({ mesh: box, body });
  return box;
}

async function enableHavokPhysics() {
  if (labState.physicsReady || !havokInstance) return;

  try {
    scene.enablePhysics(new Vector3(0, -9.81, 0), new HavokPlugin(true, havokInstance));
    // Babylon Engine deterministic lockstep advances this scene in bounded
    // 60 Hz simulation steps. Havok and VehicleController share the same step;
    // at most four catch-up steps can run for one rendered frame.
    for (const [key, mesh] of terrainCollisionMeshes) {
      if (mesh?.metadata?.terrainCollider !== true) {
        throw new Error(`Havok terrain binding rejected non-collider mesh for chunk ${key}.`);
      }
      if (!terrainBodies.has(key)) {
        const body = addPhysicalProbe(scene, mesh, 0, PhysicsShapeType.MESH, { friction: 0.96, restitution: 0.02 });
        terrainBodies.set(key, body);
      }
    }
    updateTerrainCollisionDiagnostics();
    for (const [key, mesh] of tunnelShellCollisionMeshes) {
      if (!tunnelShellBodies.has(key)) {
        const body = addPhysicalProbe(
          scene, mesh, 0, PhysicsShapeType.MESH,
          { friction: 0.94, restitution: 0.01 }
        );
        tunnelShellBodies.set(key, body);
      }
    }
    labState.tunnelShellBodyCount = tunnelShellBodies.size;
    labState.tunnelShellTriangleCount = [...tunnelShellCollisionMeshes.values()]
      .reduce((sum, mesh) => sum + (mesh.metadata?.triangleCount ?? 0), 0);

    for (const [key, props] of biomeMeshes) {
      if (props.rockMesh && !rockBodies.has(key)) {
        const body = addPhysicalProbe(scene, props.rockMesh, 0, PhysicsShapeType.MESH, { friction: 0.88, restitution: 0.04 });
        rockBodies.set(key, body);
      }
    }
    for (const [key, mesh] of roadMeshes) {
      if (!roadBodies.has(key)) {
        const body = addPhysicalProbe(scene, mesh, 0, PhysicsShapeType.MESH, { friction: 0.94, restitution: 0.02 });
        roadBodies.set(key, body);
      }
    }
    const roadProbeTarget = findStableRoadProbeSample(roadSamples);
    if (!roadProbeTarget) throw new Error("Could not select a flat road segment for Havok contact test.");
    const gradeTestMode = new URLSearchParams(window.location.search).get("gradeTest");
    const vehicleSpawnTarget = gradeTestMode
      ? findDirectionalGradeRoadSample(roadSamples, tunnels, gradeTestMode)
      : findStableRoadProbeSample(roadSamples, roadProbeTarget.sample, 18);
    if (!vehicleSpawnTarget) {
      throw new Error(gradeTestMode
        ? `Could not select a safe non-tunnel road segment for the ${gradeTestMode} test.`
        : "Could not select a second flat road segment for the vehicle.");
    }
    const vehicleSpawnDistance = Math.hypot(
      vehicleSpawnTarget.sample.x-roadProbeTarget.sample.x,
      vehicleSpawnTarget.sample.z-roadProbeTarget.sample.z
    );
    vehicle = await VehicleController.create(scene, { roadSamples, startSample: vehicleSpawnTarget.sample });
    visualEffects?.attachVehicle(vehicle);
    labState.vehicleSpawnX = Number(vehicleSpawnTarget.sample.x.toFixed(3));
    labState.vehicleSpawnZ = Number(vehicleSpawnTarget.sample.z.toFixed(3));
    labState.vehicleSpawnGrade = Number(vehicleSpawnTarget.grade.toFixed(5));
    labState.vehicleSpawnSignedGrade = Number(
      (vehicleSpawnTarget.signedGrade
        ?? ((roadSamples[(vehicleSpawnTarget.index + 1) % roadSamples.length].y
          - roadSamples[(vehicleSpawnTarget.index - 1 + roadSamples.length) % roadSamples.length].y)
          / Math.max(0.001, Math.hypot(
            roadSamples[(vehicleSpawnTarget.index + 1) % roadSamples.length].x
              - roadSamples[(vehicleSpawnTarget.index - 1 + roadSamples.length) % roadSamples.length].x,
            roadSamples[(vehicleSpawnTarget.index + 1) % roadSamples.length].z
              - roadSamples[(vehicleSpawnTarget.index - 1 + roadSamples.length) % roadSamples.length].z
          )))).toFixed(5)
    );
    labState.vehicleGradeTestMode = gradeTestMode;
    labState.vehicleSpawnDistanceFromRoadProbe = Number(vehicleSpawnDistance.toFixed(2));
    chunkManager.update(vehicle.getPosition());
    lastVehicleChunkPosition = vehicle.getPosition();
    labState.vehicleReady = true;
    labState.vehicleWheelbase = vehicle.metrics.wheelbase;
    labState.vehicleTrack = vehicle.metrics.track;
    labState.vehicleWheelRadius = vehicle.metrics.wheelRadius;
    camera.detachControl(canvas);
    cameraMode = 1;
    followCameraPosition = null;
    followCameraTarget = null;
    updateFollowCamera(true);
    updateCameraLabel();
    if (vehicleMeta) vehicleMeta.textContent = "Countach loaded · filtered suspension · ESC / TCS · handbrake drift";

    probeMesh = MeshBuilder.CreateBox("falling-physics-probe", { size: 3 }, scene);
    // Keep the terrain collision probe on the broad, flat garage apron and
    // away from the start/finish asphalt so it tests terrain contact rather
    // than rolling down the surrounding hills.
    probeMesh.position.set(0, 24, 40);
    const probeMaterial = new StandardMaterial("probe-material", scene);
    probeMaterial.diffuseColor = new Color3(0.96, 0.31, 0.12);
    probeMaterial.emissiveColor = new Color3(0.12, 0.025, 0.008);
    probeMaterial.metallic = 0.2;
    probeMaterial.roughness = 0.38;
    probeMesh.material = probeMaterial;
    addPhysicalProbe(scene, probeMesh, 18, PhysicsShapeType.BOX, { friction: 1.8, restitution: 0.01 });

    labState.roadProbeTargetGrade = roadProbeTarget.grade;
    roadProbeMesh = MeshBuilder.CreateBox("road-collision-probe", {
      width: 2,
      height: 2,
      depth: 2
    }, scene);
    roadProbeMesh.position.set(
      roadProbeTarget.sample.x,
      roadProbeTarget.sample.y + 12,
      roadProbeTarget.sample.z
    );
    const roadProbeMaterial = new StandardMaterial("road-probe-material", scene);
    roadProbeMaterial.diffuseColor = new Color3(1, 0.61, 0.16);
    roadProbeMaterial.emissiveColor = new Color3(0.12, 0.055, 0.01);
    roadProbeMaterial.metallic = 0.12;
    roadProbeMaterial.roughness = 0.5;
    roadProbeMesh.material = roadProbeMaterial;
    addPhysicalProbe(scene, roadProbeMesh, 18, PhysicsShapeType.BOX, { friction: 1.8, restitution: 0.01 });

    for (let i = 0; i < 5; i += 1) {
      spawnDynamicBox(44 + (i % 2) * 6, 8 + i * 5.5, 32);
    }

    labState.physicsReady = true;
    labState.physicsMode = "havok-wasm";
    physicsMeta.textContent = "Physics: Havok · 4 raycast spring/damper suspensions";
    dropButton.disabled = false;
    setStatus("3D engine and local physics ready", "ready");
  } catch (error) {
    labState.error = String(error);
    labState.physicsMode = "fallback";
    physicsMeta.textContent = "Physics: reduced mode · " + String(error.message || error);
    setStatus("3D scene active · physics needs retry", "warn");
    window.setTimeout(tryInitializeHavok, 12000);
  }
}

async function tryInitializeHavok() {
  if (havokAttemptRunning || labState.physicsReady) return;
  havokAttemptRunning = true;
  physicsMeta.textContent = "Physics: requesting repository-local WASM";
  try {
    const wasmUrl = new URL("./HavokPhysics.wasm", import.meta.url).href;
    havokInstance = await HavokPhysics({ locateFile: () => wasmUrl });
    await enableHavokPhysics();
  } catch (error) {
    labState.error = String(error);
    labState.physicsMode = "fallback";
    physicsMeta.textContent = "Physics not available yet · scene continues without it";
    setStatus("3D scene active · retrying local physics", "warn");
    window.setTimeout(tryInitializeHavok, 15000);
  } finally {
    havokAttemptRunning = false;
  }
}


function wireVisualEffectsControls() {
  if (!visualEffects) return;
  const controls = fxPanel?.querySelectorAll("[data-effect]") ?? [];
  const initialEffects = visualEffects.getStatus();
  for (const input of controls) {
    if (Object.prototype.hasOwnProperty.call(initialEffects, input.dataset.effect)) input.checked = Boolean(initialEffects[input.dataset.effect]);
    input.addEventListener("change", () => visualEffects.setEnabled(input.dataset.effect, input.checked));
  }
  fxToggle?.addEventListener("click", () => {
    const open = fxPanel?.classList.toggle("open") ?? false;
    fxPanel?.setAttribute("aria-hidden", open ? "false" : "true");
    fxToggle?.setAttribute("aria-expanded", open ? "true" : "false");
  });
  window.addEventListener("keydown", (event) => {
    if (event.repeat) return;
    if (event.key === "F4") {
      event.preventDefault();
      const open = fxPanel?.classList.toggle("open") ?? false;
      fxPanel?.setAttribute("aria-hidden", open ? "false" : "true");
    }
    const key = event.key.toLowerCase();
    if (key === "l") {
      // One key controls the whole pop-up headlamp action: deploy/retract and
      // automatically fade the two road projectors with the moving modules.
      visualEffects.toggleHeadlightDeployment();
      const lamp = fxPanel?.querySelector('[data-effect="headlights"]');
      const beam = fxPanel?.querySelector('[data-effect="headlightLighting"]');
      if (lamp) lamp.checked = visualEffects.headlightsDeployed;
      if (beam) beam.checked = visualEffects.headlightsEnabled;
    }
    if (key === "h") {
      // Optional manual beam override while the pop-up modules are deployed.
      visualEffects.toggleHeadlights();
      const beam = fxPanel?.querySelector('[data-effect="headlightLighting"]');
      if (beam) beam.checked = visualEffects.headlightsEnabled;
    }
  });
}

async function createRenderer() {
  // WebGPU remains experimental until the screen-space vehicle ink passes
  // have been verified on real Chrome GPU drivers. Some browser/driver pairs
  // can stall during device initialization or multisampled render-target setup.
  // Keep the published game on the browser-tested WebGL path by default;
  // opt in to WebGPU explicitly with ?renderer=webgpu for diagnostics.
  const requestedRenderer = new URLSearchParams(location.search).get("renderer");
  if (requestedRenderer === "webgpu" && "gpu" in navigator) {
    try {
      const webgpu = new WebGPUEngine(canvas, {
        antialias: true,
        adaptToDeviceRatio: true,
        powerPreference: "high-performance",
        deterministicLockstep: true,
        lockstepMaxSteps: 4,
        timeStep: 1 / 60
      });
      await webgpu.initAsync();
      return { engine: webgpu, label: "WebGPU (experimental)" };
    } catch (error) {
      console.warn("Experimental WebGPU failed; falling back to WebGL.", error);
    }
  }

  const webgl = new Engine(canvas, true, {
    adaptToDeviceRatio: true,
    powerPreference: "high-performance",
    preserveDrawingBuffer: false,
    stencil: true,
    deterministicLockstep: true,
    lockstepMaxSteps: 4,
    timeStep: 1 / 60
  });
  return { engine: webgl, label: "WebGL " + (webgl.webGLVersion || "fallback") };
}

async function boot() {
  try {
    setStatus("Starting local 3D renderer", "warn");
    const rendererResult = await createRenderer();
    engine = rendererResult.engine;
    labState.renderer = rendererResult.label;
    renderMeta.textContent = "Renderer: " + rendererResult.label;

    scene = new Scene(engine);
    const environment = createEnvironment(scene);
    camera = environment.camera;
    // Resolve the road spline before the lighting controller is created. Both
    // the road renderer and the headlight probe then share the same sample array.
    roadSamples = Array.isArray(environment.roadSamples) ? environment.roadSamples : [];
    visualEffects = new LegacyVisualEffects(scene, engine, camera, environment.sun, {
      glowLayer: environment.neonGlow,
      roadSamples,
      roadMaterial: environment.roadMaterial
    });
    // The follow camera, audio unlock and source-anchored effects are updated
    // at the frame boundary so the view has deliberate inertia without a
    // one-frame lag behind the rendered vehicle.
    scene.onBeforeRenderObservable.add(() => {
      updateFollowCamera();
      visualEffects?.updateLampFlares(vehicle);
    });
    labState.legacyEffectsReady = visualEffects.ready;
    labState.legacyEffects = visualEffects.getStatus();
    wireVisualEffectsControls();
    driveAudio = new DriveAudio({
      onStatus: (_message, status) => syncAudioControls(status)
    });
    syncAudioControls();
    driveAudio.scanMusic();
    chunkManager = environment.chunkManager;
    terrainCollisionMeshes = environment.terrainCollisionMeshes;
    terrainGridMeshes = environment.terrainGridMeshes;
    terrainBodies = environment.terrainBodies;
    tunnelFloorMeshes = environment.tunnelFloorMeshes;
    tunnelShellCollisionMeshes = environment.tunnelShellCollisionMeshes;
    tunnelShellBodies = environment.tunnelShellBodies;
    biomeMeshes = environment.biomeMeshes;
    rockBodies = environment.rockBodies;
    roadStats = environment.roadStats;
    roadMeshes = environment.roadMeshes;
    roadMarkingMeshes = environment.roadMarkingMeshes;
    roadCurbMeshes = environment.roadCurbMeshes;
    roadFurnitureMeshes = environment.roadFurnitureMeshes;
    waterMeshes = environment.waterMeshes;
    shoreMeshes = environment.shoreMeshes;
    roadBodies = environment.roadBodies;
    tunnels = environment.tunnels;
    tunnelMeshes = environment.tunnelMeshes;
    labState.tunnelCount = environment.tunnelStats.count;
    labState.tunnelLength = Number(environment.tunnelStats.totalLength.toFixed(1));
    labState.tunnelChunks = environment.tunnelStats.chunks;
    labState.tunnelMinCover = environment.tunnelStats.minCover === null
      ? null
      : Number(environment.tunnelStats.minCover.toFixed(2));
    labState.roadGuardrailSegments = environment.roadFurnitureStats.fencedDropSegments;
    labState.roadDrainageSegments = environment.roadFurnitureStats.drainageSegments;
    labState.roadTransitionSegments = environment.roadFurnitureStats.transitionSegments;
    labState.roadLength = Number(roadStats.length.toFixed(1));
    labState.roadSampleCount = roadSamples.length;
    labState.riverCount = environment.hydrologyStats.riverCount;
    labState.lakeCount = environment.hydrologyStats.lakeCount;
    labState.bridgeCrossingCount = environment.bridgeClassification.crossings.length;
    labState.bridgeCandidateCount = environment.bridgeClassification.candidateCount;
    labState.unresolvedWaterCrossings = environment.bridgeClassification.unresolvedCount;
    labState.bridgeCrossings = environment.bridgeClassification.crossings;

    scene.onAfterRenderObservable.add(() => {
      // Synchronize the physical chassis, suspension and animated pop-up
      // optics before sampling their flare anchors. Previously the FX update
      // ran first and projected the previous frame's mesh transforms.
      if (vehicle) vehicle.syncVisuals();
      visualEffects?.update(vehicle);
      if (visualEffects) labState.legacyEffects = visualEffects.getStatus();
      frameCounter += 1;
      if(vehicle){
        const t=vehicle.getTelemetry();
        driveAudio?.update(t, labState.vehicleReady);
        syncAudioControls();
        labState.vehicleX=t.x;labState.vehicleY=t.y;labState.vehicleZ=t.z;labState.vehicleSpeedKmh=t.speedKmh;
        labState.vehicleBodyMass=t.bodyMass;labState.vehicleGravityFactor=t.gravityFactor;
        labState.vehiclePhysicsStep=t.physicsStep;labState.vehiclePhysicsSubStep=t.physicsSubStep;labState.vehiclePhysicsTicks=t.physicsTicks;
        labState.vehicleEngineTimeStepMs=t.engineTimeStepMs;labState.vehicleDeterministicLockstep=t.deterministicLockstep;labState.vehicleLockstepMaxSteps=t.lockstepMaxSteps;
        labState.vehicleRoll=t.roll;labState.vehiclePitch=t.pitch;labState.vehiclePitchRate=t.pitchRate;labState.vehiclePitchTorque=t.pitchTorque;labState.vehicleYaw=t.yaw;labState.vehicleSteer=t.steer;labState.vehicleHandbrake=t.handbrake;labState.vehicleStabilityEnabled=t.stabilityControlEnabled;labState.vehicleStabilityActive=t.stabilityControlActive;labState.vehicleStabilityBrakeForce=t.stabilityBrakeForce;labState.vehicleStabilityBrakeSide=t.stabilityBrakeSide;labState.vehicleStabilityYawTorque=t.stabilityYawTorque;labState.vehicleTargetYawRate=t.targetYawRate;labState.vehicleYawRateError=t.yawRateError;labState.vehicleStabilitySlipAngleDegrees=t.stabilitySlipAngleDegrees;labState.vehicleTractionControlActive=t.tractionControlActive;labState.vehicleTractionControlReduction=t.tractionControlReduction;
        labState.vehicleWheelContacts=t.wheelContactCount;
        labState.vehicleForwardSpeed=t.forwardSpeed;labState.vehicleLateralSpeed=t.lateralSpeed;
        labState.vehicleSlipAngle=t.slipAngle;labState.vehicleSlipAngleDegrees=t.slipAngleDegrees;
        labState.vehicleYawRate=t.yawRate;labState.vehicleUnwrappedYaw=t.unwrappedYaw;labState.vehicleYawTurns=t.yawTurns;
        labState.vehicleRearSlipAngle=t.rearSlipAngle;labState.vehicleRearSlipAngleDegrees=t.rearSlipAngleDegrees;
        labState.vehicleFrontGrip=t.frontGrip;labState.vehicleRearGrip=t.rearGrip;labState.vehicleRearHandbrakeGrip=t.rearHandbrakeGrip;labState.vehicleParked=t.parked;
        labState.vehicleDriveRequested=t.driveRequested;labState.vehicleTotalSpringLoad=t.totalSpringLoad;labState.vehicleRearLongitudinalForce=t.rearLongitudinalForce;labState.vehicleTotalLongitudinalForce=t.totalLongitudinalForce;
        labState.vehicleVelocityX=t.velocityX;labState.vehicleVelocityY=t.velocityY;labState.vehicleVelocityZ=t.velocityZ;
        labState.vehicleMaxSuspensionCompression=t.maxSuspensionCompression;labState.vehicleAverageSuspensionCompression=t.averageSuspensionCompression;
        labState.vehicleAppliedForceX=t.appliedDriveForceWorldX;labState.vehicleAppliedForceZ=t.appliedDriveForceWorldZ;
        labState.vehicleForwardX=t.bodyForwardX;labState.vehicleForwardZ=t.bodyForwardZ;labState.vehicleWheelDiagnostics=t.wheels;
        if(labState.capturePhysicsHistory)labState.vehiclePhysicsHistory=vehicle.getPhysicsHistory();
        const roadContact=nearestRoadSurfaceInfo(t.x,t.z,roadSamples);
        labState.vehicleRoadSurfaceY=roadContact?Number(roadContact.y.toFixed(3)):null;
        labState.vehicleRoadDistance=roadContact?Number(roadContact.distance.toFixed(3)):null;
        labState.vehicleRoadBodyBottomClearance=roadContact?Number((t.y-.21-roadContact.y).toFixed(3)):null;
        labState.vehicleStableFrames=t.wheelContactCount===4?labState.vehicleStableFrames+1:0;
        camera.target.copyFrom(vehicle.getCameraTarget());
        if(vehicleMeta)vehicleMeta.textContent=`Countach · ${t.speedKmh.toFixed(0)} km/h · slip ${Math.abs(t.slipAngleDegrees).toFixed(1)}° · wheels ${t.wheelContactCount}/4 · roll ${(Math.abs(t.roll)*57.2958).toFixed(1)}°`;
      }
      labState.frames = frameCounter;
      if (probeMesh) {
        const currentY = probeMesh.position.y;
        labState.probeY = Number(currentY.toFixed(3));
        labState.probeX = Number(probeMesh.position.x.toFixed(3));
        labState.probeZ = Number(probeMesh.position.z.toFixed(3));
        labState.terrainYAtProbe = Number(terrainHeight(probeMesh.position.x, probeMesh.position.z).toFixed(3));
        const roadY = nearestRoadSurfaceHeight(probeMesh.position.x, probeMesh.position.z, roadSamples);
        labState.roadYAtProbe = roadY === null ? null : Number(roadY.toFixed(3));
        if (lastProbeY !== null && Math.abs(currentY - lastProbeY) < 0.05) {
          probeStableFrames += 1;
        } else {
          probeStableFrames = 0;
        }
        lastProbeY = currentY;
        labState.probeStableFrames = probeStableFrames;
      }
      if (roadProbeMesh) {
        const position = roadProbeMesh.position;
        const roadContact = nearestRoadSurfaceInfo(position.x, position.z, roadSamples);
        labState.roadProbeX = Number(position.x.toFixed(3));
        labState.roadProbeY = Number(position.y.toFixed(3));
        labState.roadProbeZ = Number(position.z.toFixed(3));
        labState.roadProbeYAtRoad = roadContact ? Number(roadContact.y.toFixed(3)) : null;
        labState.roadProbeDistanceToRoad = roadContact ? Number(roadContact.distance.toFixed(3)) : null;
        if (lastRoadProbePosition) {
          const movement = Math.hypot(
            position.x - lastRoadProbePosition.x,
            position.y - lastRoadProbePosition.y,
            position.z - lastRoadProbePosition.z
          );
          roadProbeStableFrames = movement < 0.025 ? roadProbeStableFrames + 1 : 0;
        }
        lastRoadProbePosition = { x: position.x, y: position.y, z: position.z };
        labState.roadProbeStableFrames = roadProbeStableFrames;
      }
      
      if(frameCounter%6===0&&chunkManager&&camera){
        const player=vehicle?vehicle.getPosition():camera.target;
        if(!lastVehicleChunkPosition||Vector3.Distance(player,lastVehicleChunkPosition)>18){chunkManager.update(player);lastVehicleChunkPosition=player.clone();}
        const spatial=chunkManager.getStats();
        labState.spatial = spatial;
        const terrainLayers = [...new Set([...terrainCollisionMeshes.values()].map((mesh) => mesh.metadata.chunkY))].sort((a, b) => a - b);
        labState.roadChunks = roadMeshes.size;
        labState.roadFurnitureChunks = roadFurnitureMeshes.size;
        labState.waterChunks = waterMeshes.size;
        labState.shoreChunks = shoreMeshes.size;
        if (waterMeta) {
          waterMeta.textContent = `Water: ${labState.riverCount} rivers · ${labState.lakeCount} lakes · ${waterMeshes.size} chunks · ${labState.bridgeCandidateCount} spans · ${labState.bridgeGirderSegments} girders · ${labState.bridgePiers} piers`;
        }
        labState.tunnelMeshCount = tunnelMeshes.size;
        labState.tunnelBodyCount = 0;
        labState.tunnelFloorMeshCount = tunnelFloorMeshes.size;
        labState.tunnelShellBodyCount = tunnelShellBodies.size;
        labState.tunnelShellTriangleCount = [...tunnelShellCollisionMeshes.values()]
          .reduce((sum, mesh) => sum + (mesh.metadata?.triangleCount ?? 0), 0);
        if (tunnelMeta) {
          tunnelMeta.textContent = `Mountain tunnels: ${labState.tunnelCount} bores · ${labState.tunnelLength} m · ${tunnelMeshes.size} chunks · ${labState.tunnelPortals} entrance frames`;
        }
        const biomeTotals = { trees: 0, grass: 0, reeds: 0, rocks: 0 };
        const biomeDistribution = {};
        for (const props of biomeMeshes.values()) {
          for (const key of Object.keys(biomeTotals)) biomeTotals[key] += props.counts[key];
          for (const [id, count] of Object.entries(props.biomeCounts)) {
            biomeDistribution[id] = (biomeDistribution[id] || 0) + count;
          }
        }
        const biomeTypes = Object.keys(biomeDistribution).filter((id) => biomeDistribution[id] > 0);
        labState.biomes = biomeTotals;
        labState.biomeTypes = biomeTypes;
        labState.biomeDistribution = biomeDistribution;
        labState.roadCurbChunks = roadCurbMeshes.size;
        labState.roadMarkingChunks = roadMarkingMeshes.size;
        worldMeta.textContent = `XYZ chunks: ${spatial.activeCount} · terrain: ${terrainCollisionMeshes.size} patches · Y layers ${terrainLayers.join("/") || "—"} · ${Object.values(spatial.axisCoverage).every(Boolean) ? "6/6 directions" : "coverage check pending"}`;
        roadMeta.textContent = `Road: ${roadMeshes.size} chunks · neon fence ${roadCurbMeshes.size} · white markings ${roadMarkingMeshes.size} · ${Math.round(roadStats.length)} m · transitions ${labState.roadTransitionSegments} · drains ${labState.roadDrainageSegments} · fenced drop zones ${labState.roadGuardrailSegments}`;
        biomeMeta.textContent = `Biomes: ${biomeTypes.slice(0, 4).join("/") || "preparing"} · ${biomeTotals.trees} trees · ${biomeTotals.rocks} rocks`;
      }
    });

    let fpsWindowStart = performance.now();
    let lastFrameStart = null;
    let fpsWindowFrames = 0;
    let frameIntervals = [];
    let renderCosts = [];
    engine.runRenderLoop(() => {
      const frameStart = performance.now();
      if (lastFrameStart !== null) frameIntervals.push(frameStart - lastFrameStart);
      lastFrameStart = frameStart;
      fpsWindowFrames += 1;
      const renderStart = performance.now();
      scene.render();
      renderCosts.push(performance.now() - renderStart);
      const elapsed = frameStart - fpsWindowStart;
      if (elapsed >= 1000) {
        const sortedIntervals = frameIntervals.slice().sort((a, b) => a - b);
        const averageFrameMs = frameIntervals.length
          ? frameIntervals.reduce((sum, value) => sum + value, 0) / frameIntervals.length
          : elapsed / Math.max(1, fpsWindowFrames);
        const p95FrameMs = sortedIntervals.length
          ? sortedIntervals[Math.min(sortedIntervals.length - 1, Math.ceil(sortedIntervals.length * 0.95) - 1)]
          : averageFrameMs;
        const averageRenderMs = renderCosts.length
          ? renderCosts.reduce((sum, value) => sum + value, 0) / renderCosts.length
          : 0;
        const measuredFps = frameIntervals.length * 1000 / elapsed;
        const babylonFps = engine.getFps();
        fpsMeta.textContent = `FPS ${measuredFps.toFixed(0)} (Babylon ${babylonFps.toFixed(0)}) · ${averageFrameMs.toFixed(1)} ms avg / ${p95FrameMs.toFixed(1)} p95 · CPU ${averageRenderMs.toFixed(1)} ms`;
        labState.frameMetrics = {
          measuredFps: Number(measuredFps.toFixed(1)),
          babylonFps: Number(babylonFps.toFixed(1)),
          averageFrameMs: Number(averageFrameMs.toFixed(2)),
          p95FrameMs: Number(p95FrameMs.toFixed(2)),
          averageRenderCpuMs: Number(averageRenderMs.toFixed(2))
        };
        fpsWindowStart = frameStart;
        fpsWindowFrames = 0;
        frameIntervals = [];
        renderCosts = [];
      }
    });
    window.addEventListener("resize", () => engine.resize());

    resetButton.addEventListener("click", () => {
      toggleDebugCamera(false);
      setCameraMode(1);
      followCameraPosition = null;
      followCameraTarget = null;
      updateFollowCamera(true);
    });

    document.getElementById("cameraPrev")?.addEventListener("click", () => setCameraMode(cameraMode - 1));
    document.getElementById("cameraNext")?.addEventListener("click", () => setCameraMode(cameraMode + 1));
    document.getElementById("musicToggle")?.addEventListener("click", () => {
      driveAudio?.unlock();
      driveAudio?.toggleMusic();
      syncAudioControls();
    });
    document.getElementById("musicNext")?.addEventListener("click", () => {
      driveAudio?.unlock();
      driveAudio?.nextTrack();
      syncAudioControls();
    });
    document.getElementById("sfxToggle")?.addEventListener("click", () => {
      driveAudio?.unlock();
      driveAudio?.toggleSfx();
      syncAudioControls();
    });
    document.getElementById("musicVolume")?.addEventListener("input", (event) => {
      driveAudio?.setMusicVolume(Number(event.target.value) / 100);
    });
    document.getElementById("sfxVolume")?.addEventListener("input", (event) => {
      driveAudio?.setSfxVolume(Number(event.target.value) / 100);
    });

    window.addEventListener("keydown", (event) => {
      if (event.repeat) return;
      const key = event.key.toLowerCase();
      driveAudio?.unlock();
      if (key === "c") {
        event.preventDefault();
        setCameraMode(cameraMode + 1);
      } else if (["1", "2", "3", "4"].includes(key)) {
        setCameraMode(Number(key) - 1);
      } else if (key === "m") {
        driveAudio?.toggleMusic();
        syncAudioControls();
      }
    });

    canvas.addEventListener("pointerdown", (event) => {
      if (event.button === 1) {
        event.preventDefault();
        event.stopImmediatePropagation();
        toggleDebugCamera();
        return;
      }
      if (event.button !== 0 || cameraDebugMode) return;
      followLookActive = true;
      followLookReturning = false;
      followLookPointerId = event.pointerId;
      followLookPointerX = event.clientX;
      followLookPointerY = event.clientY;
      try { canvas.setPointerCapture(event.pointerId); } catch {}
      driveAudio?.unlock();
      event.preventDefault();
    });
    canvas.addEventListener("pointermove", (event) => {
      if (!followLookActive || event.pointerId !== followLookPointerId || cameraDebugMode) return;
      const dx = event.clientX - followLookPointerX;
      const dy = event.clientY - followLookPointerY;
      followLookPointerX = event.clientX;
      followLookPointerY = event.clientY;
      followLookYaw = clamp(followLookYaw + dx * 0.006, -Math.PI, Math.PI);
      followLookPitch = clamp(followLookPitch + dy * 0.0045, -0.62, 0.62);
    });
    window.addEventListener("pointerup", endFollowLook);
    window.addEventListener("pointercancel", endFollowLook);
    window.addEventListener("blur", () => endFollowLook());
    canvas.addEventListener("auxclick", (event) => {
      if (event.button === 1) event.preventDefault();
    });
    canvas.addEventListener("contextmenu", (event) => event.preventDefault());

    dropButton.addEventListener("click", () => {
      const target=vehicle?vehicle.getCameraTarget():camera.target;
      spawnDynamicBox(target.x-12,target.y+42,target.z-8);
    });

    labState.ready = true;
    if ("serviceWorker" in navigator && location.protocol !== "file:") {
      navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {});
    }

    setStatus("3D world running · initializing Havok", "warn");
    tryInitializeHavok();
  } catch (error) {
    labState.error = String(error);
    setStatus("Engine startup failed — see console", "warn");
    physicsMeta.textContent = String(error.message || error);
    console.error(error);
  }
}

boot();
