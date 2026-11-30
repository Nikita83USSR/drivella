import { applyHydrologyCarve, getNearestWaterFeature } from "./HydrologyField.mjs";
import {
  MAIN_ROUTE_CONTROL_POINTS,
  ROAD_PROFILE_BLEND_RADIUS,
  ROAD_PROFILE_CORE_RADIUS,
  ROAD_PROFILE_MAX_GRADE,
  ROAD_SAMPLE_SPACING,
  nearestMainRouteSegment,
  sampleClosedRoutePoints
} from "./WorldLayout.mjs";

function hashGrid(x, z) {
  let hash = Math.imul(x | 0, 0x45d9f3b);
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  hash ^= Math.imul(z | 0, 0x119de1f3);
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4294967295;
}

function smooth01(value) {
  return value * value * (3 - 2 * value);
}

function lerp(a, b, amount) {
  return a + (b - a) * amount;
}

function valueNoise(x, z) {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const tx = smooth01(x - x0);
  const tz = smooth01(z - z0);
  const a = hashGrid(x0, z0);
  const b = hashGrid(x0 + 1, z0);
  const c = hashGrid(x0, z0 + 1);
  const d = hashGrid(x0 + 1, z0 + 1);
  return lerp(lerp(a, b, tx), lerp(c, d, tx), tz);
}

function fbm(x, z, octaves = 5) {
  let sum = 0;
  let amplitude = 0.5;
  let frequency = 1;
  let weight = 0;
  for (let octave = 0; octave < octaves; octave += 1) {
    sum += valueNoise(x * frequency, z * frequency) * amplitude;
    weight += amplitude;
    frequency *= 2.03;
    amplitude *= 0.5;
  }
  return sum / weight;
}

export function rawTerrainHeight(x, z) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    throw new TypeError("terrainHeight expects finite world coordinates.");
  }

  const distance = Math.hypot(x, z);
  const reliefMask = Math.max(0, Math.min(1, (distance - 48) / 96));
  if (reliefMask === 0) return 0;

  const warpX = (fbm(x * 0.0017 + 41.7, z * 0.0017 - 8.3, 4) - 0.5) * 72;
  const warpZ = (fbm(x * 0.0017 - 17.2, z * 0.0017 + 63.1, 4) - 0.5) * 72;
  const worldX = x + warpX;
  const worldZ = z + warpZ;

  const macroTilt = worldX * 0.4;
  const continental = (fbm(worldX * 0.0022, worldZ * 0.0022, 5) - 0.5) * 34;
  const ridgeNoise = fbm(worldX * 0.0062 + 14, worldZ * 0.0062 - 9, 5);
  const ridged = (1 - Math.abs(ridgeNoise * 2 - 1) - 0.42) * 64;
  const detail = (fbm(worldX * 0.018, worldZ * 0.018, 4) - 0.5) * 13;

  const valleyAxis = Math.sin(worldX * 0.0022) * 165;
  const valleyDistance = (worldZ - valleyAxis) / 52;
  const valley = -32 * Math.exp(-(valleyDistance * valleyDistance));

  const baseHeight = reliefMask * (macroTilt + continental + ridged + detail + valley);
  return applyHydrologyCarve(x, z, baseHeight);
}


let roadElevationProfile = null;

const TUNNEL_CORRIDOR_CELL_SIZE = 32;
// Tunnel-only terrain cuts are wider than the road so the 4 m terrain mesh
// cannot interpolate a steep mountain edge back into the vehicle envelope.
const TUNNEL_CORRIDOR_RADIUS = 22;
// The terrain render mesh remains intact as the mountain roof. Only the
// separate Havok terrain collider omits cells inside this bore safety radius.
export const TUNNEL_COLLISION_CLEAR_RADIUS = 18.5;
// Portal windows are cut from the visible heightfield surface. The actual
// tunnel ceiling remains the dark, lined bore below; the rest of the mountain
// roof is kept intact and is hidden from the inside by front-face culling.
export const TUNNEL_PORTAL_RENDER_CUT_RADIUS = 12.0;
// The terrain render mesh is sampled on a 4 m grid. Expand the centre test
// by the cell half-diagonal so no triangle edge can overhang the clear portal.
export const TUNNEL_PORTAL_RENDER_CELL_MARGIN = Math.SQRT2 * 2;
let tunnelCorridorBuckets = new Map();
let tunnelCorridorCount = 0;
let tunnelPortalOpeningBuckets = new Map();
let tunnelPortalOpeningCount = 0;

function tunnelCellKey(x, z) {
  return `${Math.floor(x / TUNNEL_CORRIDOR_CELL_SIZE)}:${Math.floor(z / TUNNEL_CORRIDOR_CELL_SIZE)}`;
}

export function registerTunnelCorridors(tunnels) {
  if (!Array.isArray(tunnels)) throw new TypeError("Tunnel corridor registration requires an array.");
  const buckets = new Map();
  const portalBuckets = new Map();
  let segmentCount = 0;
  let portalCount = 0;

  for (const tunnel of tunnels) {
    for (const portal of [tunnel.start, tunnel.end]) {
      if (!portal || !Number.isFinite(portal.x) || !Number.isFinite(portal.z)) continue;
      const portalRenderRadius = TUNNEL_PORTAL_RENDER_CUT_RADIUS + TUNNEL_PORTAL_RENDER_CELL_MARGIN;
      const minCellX = Math.floor((portal.x - portalRenderRadius) / TUNNEL_CORRIDOR_CELL_SIZE);
      const maxCellX = Math.floor((portal.x + portalRenderRadius) / TUNNEL_CORRIDOR_CELL_SIZE);
      const minCellZ = Math.floor((portal.z - portalRenderRadius) / TUNNEL_CORRIDOR_CELL_SIZE);
      const maxCellZ = Math.floor((portal.z + portalRenderRadius) / TUNNEL_CORRIDOR_CELL_SIZE);
      for (let cellX = minCellX; cellX <= maxCellX; cellX += 1) {
        for (let cellZ = minCellZ; cellZ <= maxCellZ; cellZ += 1) {
          const key = `${cellX}:${cellZ}`;
          if (!portalBuckets.has(key)) portalBuckets.set(key, []);
          portalBuckets.get(key).push(portal);
        }
      }
      portalCount += 1;
    }

    const corridorPath = Array.isArray(tunnel.cutPath) ? tunnel.cutPath : tunnel.path;
    if (!Array.isArray(corridorPath) || corridorPath.length < 2) continue;
    for (let index = 0; index < corridorPath.length - 1; index += 1) {
      const a = corridorPath[index];
      const b = corridorPath[index + 1];
      const segment = { a, b };
      const minCellX = Math.floor((Math.min(a.x, b.x) - TUNNEL_CORRIDOR_RADIUS) / TUNNEL_CORRIDOR_CELL_SIZE);
      const maxCellX = Math.floor((Math.max(a.x, b.x) + TUNNEL_CORRIDOR_RADIUS) / TUNNEL_CORRIDOR_CELL_SIZE);
      const minCellZ = Math.floor((Math.min(a.z, b.z) - TUNNEL_CORRIDOR_RADIUS) / TUNNEL_CORRIDOR_CELL_SIZE);
      const maxCellZ = Math.floor((Math.max(a.z, b.z) + TUNNEL_CORRIDOR_RADIUS) / TUNNEL_CORRIDOR_CELL_SIZE);
      for (let cellX = minCellX; cellX <= maxCellX; cellX += 1) {
        for (let cellZ = minCellZ; cellZ <= maxCellZ; cellZ += 1) {
          const key = `${cellX}:${cellZ}`;
          if (!buckets.has(key)) buckets.set(key, []);
          buckets.get(key).push(segment);
        }
      }
      segmentCount += 1;
    }
  }

  tunnelCorridorBuckets = buckets;
  tunnelCorridorCount = segmentCount;
  tunnelPortalOpeningBuckets = portalBuckets;
  tunnelPortalOpeningCount = portalCount;
  return {
    tunnelCount: tunnels.length,
    segmentCount,
    cellCount: buckets.size,
    portalOpeningCount: portalCount,
    portalOpeningCellCount: portalBuckets.size
  };
}

export function terrainRenderIncludesCellAt(x, z) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    throw new TypeError("Terrain render query expects finite world coordinates.");
  }
  if (!tunnelPortalOpeningCount) return true;
  const portals = tunnelPortalOpeningBuckets.get(tunnelCellKey(x, z));
  if (!portals) return true;
  const clearanceRadius = TUNNEL_PORTAL_RENDER_CUT_RADIUS + TUNNEL_PORTAL_RENDER_CELL_MARGIN;
  return !portals.some((portal) =>
    Math.hypot(x - portal.x, z - portal.z) <= clearanceRadius
  );
}

export function isInsideTunnelCorridor(x, z, radius = TUNNEL_CORRIDOR_RADIUS) {
  if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(radius) || radius < 0) {
    throw new TypeError("Tunnel corridor query requires finite coordinates and a non-negative radius.");
  }
  if (!tunnelCorridorCount) return false;
  const segments = tunnelCorridorBuckets.get(tunnelCellKey(x, z));
  if (!segments) return false;

  for (const segment of segments) {
    const dx = segment.b.x - segment.a.x;
    const dz = segment.b.z - segment.a.z;
    const lengthSquared = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - segment.a.x) * dx + (z - segment.a.z) * dz) / lengthSquared));
    const nearestX = segment.a.x + dx * t;
    const nearestZ = segment.a.z + dz * t;
    if (Math.hypot(x - nearestX, z - nearestZ) <= radius) return true;
  }
  return false;
}

// True means this terrain grid cell may contribute to the static Havok mesh.
// Tunnel lining and asphalt provide the interior collision surfaces instead.
export function terrainCollisionIncludesCellAt(x, z) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    throw new TypeError("Terrain collision query expects finite world coordinates.");
  }
  return !isInsideTunnelCorridor(x, z, TUNNEL_COLLISION_CLEAR_RADIUS);
}

function smoothClosedProfile(values, passes = 2) {
  let current = values.slice();
  for (let pass = 0; pass < passes; pass += 1) {
    const next = new Array(current.length);
    for (let index = 0; index < current.length; index += 1) {
      const previous = current[(index - 1 + current.length) % current.length];
      const value = current[index];
      const following = current[(index + 1) % current.length];
      next[index] = previous * 0.25 + value * 0.5 + following * 0.25;
    }
    current = next;
  }
  return current;
}

function calculateMonotoneProfileTangents(heights, edgeLengths) {
  const count = heights.length;
  const tangents = new Array(count).fill(0);
  for (let index = 0; index < count; index += 1) {
    const previous = (index - 1 + count) % count;
    const next = (index + 1) % count;
    const previousLength = Math.max(edgeLengths[previous], 0.001);
    const nextLength = Math.max(edgeLengths[index], 0.001);
    const previousSlope = (heights[index] - heights[previous]) / previousLength;
    const nextSlope = (heights[next] - heights[index]) / nextLength;
    if (previousSlope === 0 || nextSlope === 0 || previousSlope * nextSlope <= 0) {
      tangents[index] = 0;
      continue;
    }
    const weightPrevious = 2 * nextLength + previousLength;
    const weightNext = nextLength + 2 * previousLength;
    tangents[index] = (weightPrevious + weightNext)
      / (weightPrevious / previousSlope + weightNext / nextSlope);
  }
  return tangents;
}

function evaluateRoadProfileSegment(profile, index, amount) {
  const next = (index + 1) % profile.heights.length;
  const t = Math.max(0, Math.min(1, amount));
  const t2 = t * t;
  const t3 = t2 * t;
  const h0 = profile.heights[index];
  const h1 = profile.heights[next];
  const length = profile.edgeLengths[index];
  const m0 = profile.tangents[index] * length;
  const m1 = profile.tangents[next] * length;
  return (2 * t3 - 3 * t2 + 1) * h0
    + (t3 - 2 * t2 + t) * m0
    + (-2 * t3 + 3 * t2) * h1
    + (t3 - t2) * m1;
}

function evaluateRoadProfileSegmentGrade(profile, index, amount) {
  const next = (index + 1) % profile.heights.length;
  const t = Math.max(0, Math.min(1, amount));
  const t2 = t * t;
  const delta = (profile.heights[next] - profile.heights[index])
    / Math.max(profile.edgeLengths[index], 0.001);
  return 6 * t * (1 - t) * delta
    + (3 * t2 - 4 * t + 1) * profile.tangents[index]
    + (3 * t2 - 2 * t) * profile.tangents[next];
}

function getRoadElevationProfile() {
  if (roadElevationProfile) return roadElevationProfile;

  const route = sampleClosedRoutePoints(MAIN_ROUTE_CONTROL_POINTS, ROAD_SAMPLE_SPACING);
  const heights = route.map((point) => rawTerrainHeight(point.x, point.z));
  const edgeLengths = route.map((point, index) => {
    const next = route[(index + 1) % route.length];
    return Math.hypot(next.x - point.x, next.z - point.z);
  });
  // Keep a 15% interpolation margin so the monotone cubic derivative itself stays below 20%.
  const maxGrade = ROAD_PROFILE_MAX_GRADE * 0.75;
  const anchorHeight = heights[0];
  const cumulative = new Array(route.length).fill(0);
  for (let index = 1; index < route.length; index += 1) {
    cumulative[index] = cumulative[index - 1] + edgeLengths[index - 1];
  }
  const totalLength = cumulative[cumulative.length - 1] + edgeLengths[edgeLengths.length - 1];

  // Construct two globally grade-limited envelopes on the closed loop:
  // the greatest permissible profile below raw terrain and the least
  // permissible profile above it. Their midpoint is also grade-limited.
  const projected = new Array(route.length);
  for (let index = 0; index < route.length; index += 1) {
    let lowerEnvelope = Infinity;
    let upperEnvelope = -Infinity;
    for (let source = 0; source < route.length; source += 1) {
      const along = Math.abs(cumulative[index] - cumulative[source]);
      const loopDistance = Math.min(along, totalLength - along);
      const allowance = maxGrade * loopDistance;
      lowerEnvelope = Math.min(lowerEnvelope, heights[source] + allowance);
      upperEnvelope = Math.max(upperEnvelope, heights[source] - allowance);
    }
    projected[index] = (lowerEnvelope + upperEnvelope) * 0.5;
  }

  // Preserve the actual start/finish elevation while keeping the profile shape.
  const anchorOffset = anchorHeight - projected[0];
  for (let index = 0; index < projected.length; index += 1) {
    heights[index] = projected[index] + anchorOffset;
  }

  // Where a river/lake crosses the route, create a raised road deck with
  // grade-limited approaches. The propagated floor is a 20%-Lipschitz envelope;
  // taking its maximum with the existing profile preserves the grade bound.
  const roadHalfWidth = 6.2;
  const roadSurfaceOffset = 1.05;
  const requiredDeckClearance = 4.0;
  const waterFloorConstraints = [];
  const waterDeckFloor = new Array(route.length).fill(-Infinity);
  // Detect crossings at the same spacing used by the physical road mesh.
  const waterRouteSamples = sampleClosedRoutePoints(MAIN_ROUTE_CONTROL_POINTS, ROAD_SAMPLE_SPACING * 0.4);
  for (const point of waterRouteSamples) {
    const water = getNearestWaterFeature(point.x, point.z, roadHalfWidth + 9);
    if (!water) continue;
    const crossingReach = water.kind === "river"
      ? roadHalfWidth + water.halfWidth + 2.4
      : roadHalfWidth + 3.2;
    if (water.distance > crossingReach) continue;
    const nearest = nearestMainRouteSegment(point.x, point.z);
    if (!nearest) continue;
    const distance = cumulative[nearest.index] + edgeLengths[nearest.index] * nearest.t;
    waterFloorConstraints.push({
      distance,
      floor: water.waterY + requiredDeckClearance - roadSurfaceOffset
    });
  }

  const waterFloorAtDistance = (distance) => {
    let raisedFloor = -Infinity;
    for (const constraint of waterFloorConstraints) {
      const along = Math.abs(distance - constraint.distance);
      const loopDistance = Math.min(along, totalLength - along);
      raisedFloor = Math.max(raisedFloor, constraint.floor - maxGrade * loopDistance);
    }
    return raisedFloor;
  };

  if (waterFloorConstraints.length) {
    for (let index = 0; index < route.length; index += 1) {
      waterDeckFloor[index] = waterFloorAtDistance(cumulative[index]);
      heights[index] = Math.max(heights[index], waterDeckFloor[index]);
    }
  }

  // Smooth short-wave terrain variation while retaining the broad route profile.
  // Then project the smoothed samples back into the same 20% Lipschitz envelope.
  // The maximum of two functions with this grade bound (smoothed upper envelope
  // and continuous water-deck floor) preserves the bound and bridge clearance.
  const smoothedHeights = smoothClosedProfile(heights, 2);
  // The central garage lies on a deliberately flat terrain plateau. Preserve
  // its zero-height samples as bilateral grade constraints instead of applying
  // a global vertical offset to the entire closed route.
  const flatZoneConstraints = [];
  for (let index = 0; index < route.length; index += 1) {
    if (Math.hypot(route[index].x, route[index].z) <= 48) {
      smoothedHeights[index] = 0;
      flatZoneConstraints.push(cumulative[index]);
    }
  }
  const gradeLimitedSmooth = new Array(heights.length);
  for (let index = 0; index < heights.length; index += 1) {
    let upperEnvelope = Infinity;
    let lowerEnvelope = waterDeckFloor[index];
    for (let source = 0; source < heights.length; source += 1) {
      const along = Math.abs(cumulative[index] - cumulative[source]);
      const loopDistance = Math.min(along, totalLength - along);
      upperEnvelope = Math.min(upperEnvelope, smoothedHeights[source] + maxGrade * loopDistance);
    }
    for (const flatDistance of flatZoneConstraints) {
      const along = Math.abs(cumulative[index] - flatDistance);
      const loopDistance = Math.min(along, totalLength - along);
      upperEnvelope = Math.min(upperEnvelope, maxGrade * loopDistance);
      lowerEnvelope = Math.max(lowerEnvelope, -maxGrade * loopDistance);
    }
    gradeLimitedSmooth[index] = Math.max(upperEnvelope, lowerEnvelope);
  }
  for (let index = 0; index < heights.length; index += 1) {
    heights[index] = gradeLimitedSmooth[index];
  }

  roadElevationProfile = Object.freeze({
    route,
    heights: Object.freeze(heights.slice()),
    edgeLengths: Object.freeze(edgeLengths),
    tangents: Object.freeze(calculateMonotoneProfileTangents(heights, edgeLengths)),
    cumulative: Object.freeze(cumulative.slice()),
    totalLength,
    waterFloorConstraints: Object.freeze(waterFloorConstraints.map((constraint) => Object.freeze({ ...constraint }))),
    maxGrade
  });
  return roadElevationProfile;
}

export function getMainRoadElevationStats() {
  const profile = getRoadElevationProfile();
  let maxGrade = 0;
  let minHeight = Infinity;
  let maxHeight = -Infinity;
  let maxInterpolatedGrade = 0;
  let maxGradeStep = 0;
  let previousGrade = null;
  for (let index = 0; index < profile.heights.length; index += 1) {
    const nextIndex = (index + 1) % profile.heights.length;
    const distance = Math.max(profile.edgeLengths[index], 0.001);
    const grade = Math.abs(profile.heights[nextIndex] - profile.heights[index]) / distance;
    maxGrade = Math.max(maxGrade, grade);
    for (let probe = 0; probe <= 8; probe += 1) {
      const interpolatedGrade = evaluateRoadProfileSegmentGrade(profile, index, probe / 8);
      maxInterpolatedGrade = Math.max(maxInterpolatedGrade, Math.abs(interpolatedGrade));
      if (previousGrade !== null) maxGradeStep = Math.max(maxGradeStep, Math.abs(interpolatedGrade - previousGrade));
      previousGrade = interpolatedGrade;
    }
    minHeight = Math.min(minHeight, profile.heights[index]);
    maxHeight = Math.max(maxHeight, profile.heights[index]);
  }
  return { maxGrade, maxInterpolatedGrade, maxGradeStep, minHeight, maxHeight, sampleCount: profile.heights.length };
}

function roadProfileHeightAtNearest(nearest) {
  const profile = getRoadElevationProfile();
  const index = nearest.index;
  const amount = Math.max(0, Math.min(1, nearest.t));
  const cubicHeight = evaluateRoadProfileSegment(profile, index, amount);
  const next = (index + 1) % profile.heights.length;
  if (!profile.waterFloorConstraints.length) return cubicHeight;
  const distance = profile.cumulative[index] + profile.edgeLengths[index] * amount;
  let continuousDeckFloor = -Infinity;
  for (const constraint of profile.waterFloorConstraints) {
    const along = Math.abs(distance - constraint.distance);
    const loopDistance = Math.min(along, profile.totalLength - along);
    continuousDeckFloor = Math.max(
      continuousDeckFloor,
      constraint.floor - profile.maxGrade * loopDistance
    );
  }
  return Math.max(cubicHeight, continuousDeckFloor);
}

export function roadProfileHeightAt(x, z) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    throw new TypeError("roadProfileHeightAt expects finite world coordinates.");
  }
  // Keep the original level garage apron exactly flat at the centre.
  if (Math.hypot(x, z) <= 48) return rawTerrainHeight(x, z);
  const nearest = nearestMainRouteSegment(x, z);
  return nearest ? roadProfileHeightAtNearest(nearest) : rawTerrainHeight(x, z);
}

export function terrainHeight(x, z) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    throw new TypeError("terrainHeight expects finite world coordinates.");
  }

  const rawHeight = rawTerrainHeight(x, z);
  // The garage/start apron is intentionally level; route grading begins outside it.
  if (Math.hypot(x, z) <= 48) return rawHeight;

  // A tunnel is a bore through the mountain, not an open cut. Keep the
  // natural upper terrain surface continuous so it forms the mountain roof.
  // The collision mesh gets a matching hole in this corridor; the tunnel's
  // own arch lining and road mesh provide the interior visual/physics surfaces.
  if (isInsideTunnelCorridor(x, z)) return rawHeight;

  const nearest = nearestMainRouteSegment(x, z);
  if (!nearest || nearest.distance >= ROAD_PROFILE_BLEND_RADIUS) return rawHeight;

  // River/lake channels remain excluded because raised decks must stay above
  // the water surface rather than being buried in an earth embankment.
  const water = getNearestWaterFeature(x, z, ROAD_PROFILE_BLEND_RADIUS + 0.2);
  if (water) {
    const crossingReach = water.kind === "river"
      ? 6.2 + water.halfWidth + 2.4
      : 6.2 + 3.2;
    if (water.distance <= crossingReach) return rawHeight;
  }

  const routeHeight = roadProfileHeightAtNearest(nearest);
  if (nearest.distance <= ROAD_PROFILE_CORE_RADIUS) return routeHeight;
  const blendT = (nearest.distance - ROAD_PROFILE_CORE_RADIUS)
    / (ROAD_PROFILE_BLEND_RADIUS - ROAD_PROFILE_CORE_RADIUS);
  const smoothBlend = blendT * blendT * (3 - 2 * blendT);
  const weight = 1 - smoothBlend;
  return rawHeight + (routeHeight - rawHeight) * weight;
}

export function terrainChunkLayer(chunkX, chunkZ, chunkSize = 128) {
  if (!Number.isInteger(chunkX) || !Number.isInteger(chunkZ)) {
    throw new TypeError("Terrain chunk coordinates must be integers.");
  }
  if (!Number.isFinite(chunkSize) || chunkSize <= 0) {
    throw new RangeError("chunkSize must be a positive finite number.");
  }

  const half = chunkSize * 0.5;
  let heightSum = 0;
  let sampleCount = 0;
  for (let iz = 0; iz <= 4; iz += 1) {
    const worldZ = chunkZ * chunkSize - half + (iz * chunkSize) / 4;
    for (let ix = 0; ix <= 4; ix += 1) {
      const worldX = chunkX * chunkSize - half + (ix * chunkSize) / 4;
      heightSum += terrainHeight(worldX, worldZ);
      sampleCount += 1;
    }
  }

  const averageHeight = heightSum / sampleCount;
  return Math.floor((averageHeight + half) / chunkSize);
}

export function terrainChunkHeightRange(chunkX, chunkZ, chunkSize = 128) {
  if (!Number.isInteger(chunkX) || !Number.isInteger(chunkZ)) {
    throw new TypeError("Terrain chunk coordinates must be integers.");
  }
  const half = chunkSize * 0.5;
  let min = Infinity;
  let max = -Infinity;
  for (let iz = 0; iz <= 8; iz += 1) {
    const worldZ = chunkZ * chunkSize - half + (iz * chunkSize) / 8;
    for (let ix = 0; ix <= 8; ix += 1) {
      const worldX = chunkX * chunkSize - half + (ix * chunkSize) / 8;
      const height = terrainHeight(worldX, worldZ);
      min = Math.min(min, height);
      max = Math.max(max, height);
    }
  }
  return { min, max };
}
export function terrainSlope(x, z) {
  const gradientX = (terrainHeight(x + 2, z) - terrainHeight(x - 2, z)) * 0.25;
  const gradientZ = (terrainHeight(x, z + 2) - terrainHeight(x, z - 2)) * 0.25;
  return Math.hypot(gradientX, gradientZ);
}

export function terrainMoisture(x, z) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    throw new TypeError("terrainMoisture expects finite world coordinates.");
  }
  return fbm(x * 0.0032 + 125.4, z * 0.0032 - 82.1, 5);
}
