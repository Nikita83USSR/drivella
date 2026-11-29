import { rawTerrainHeight } from "./TerrainField.mjs";
import { getNearestWaterFeature } from "./HydrologyField.mjs";

export const TUNNEL_CHUNK_SIZE = 128;
export const TUNNEL_CLEAR_WIDTH = 19.2;
export const TUNNEL_CLEAR_HEIGHT = 7.15;
export const TUNNEL_ROOF_MARGIN = 0.45;
export const TUNNEL_VEHICLE_CLEARANCE = 2.5;
export const TUNNEL_MIN_ROOF_COVER = TUNNEL_CLEAR_HEIGHT + TUNNEL_ROOF_MARGIN;
// The entrance opens only where the complete tunnel arch can fit. Collision
// clearance remains vehicle-height farther out so the terrain cut still tapers safely.
export const TUNNEL_PORTAL_MIN_COVER = TUNNEL_MIN_ROOF_COVER;
export const TUNNEL_COLLISION_EXIT_CLEARANCE = TUNNEL_VEHICLE_CLEARANCE;
export const TUNNEL_LINING_RADIUS = 9.6;
export const TUNNEL_PORTAL_RADIUS = 15.2;
export const TUNNEL_CORRIDOR_RADIUS = 12.4;
export const TUNNEL_FLOOR_SUPPORT_HALF_WIDTH = 21.5;
export const TUNNEL_SPATIAL_CELL_SIZE = 32;

const TUNNEL_COLORS = Object.freeze({
  // Near-black basalt/concrete keeps the bore roof visibly dark while the
  // separate cyan strips and transverse ribs remain the luminous accents.
  lining: Object.freeze([0.075, 0.086, 0.105]),
  liningShade: Object.freeze([0.026, 0.034, 0.048]),
  floor: Object.freeze([0.045, 0.052, 0.066]),
  floorShade: Object.freeze([0.03, 0.037, 0.05]),
  rib: Object.freeze([0.34, 0.405, 0.465]),
  neon: Object.freeze([0.08, 0.72, 0.96]),
  portal: Object.freeze([0.10, 0.135, 0.17]),
  portalInner: Object.freeze([0.045, 0.055, 0.07]),
  light: Object.freeze([0.12, 0.78, 0.94]),
  warning: Object.freeze([0.88, 0.58, 0.19])
});

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function chunkIndex(value, size) {
  return Math.floor((value + size * 0.5) / size);
}

function nearestOnSegment(x, z, a, b) {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const lengthSquared = dx * dx + dz * dz || 1;
  const t = clamp(((x - a.x) * dx + (z - a.z) * dz) / lengthSquared, 0, 1);
  const px = a.x + dx * t;
  const pz = a.z + dz * t;
  return { x: px, z: pz, t, distance: Math.hypot(x - px, z - pz) };
}

function isWaterApproach(sample, clearance = 18) {
  const water = getNearestWaterFeature(sample.x, sample.z, clearance);
  if (!water) return false;
  const reach = water.kind === "river"
    ? 6.2 + water.halfWidth + 3.5
    : 6.2 + 4.5;
  return water.distance <= reach;
}

function routeDistanceForIndices(samples, indices) {
  let length = 0;
  for (let position = 0; position < indices.length - 1; position += 1) {
    const a = samples[indices[position]];
    const b = samples[indices[position + 1]];
    length += Math.hypot(b.x - a.x, b.z - a.z);
  }
  return length;
}

function routeDistanceForPath(path) {
  let length = 0;
  for (let index = 0; index < path.length - 1; index += 1) {
    const a = path[index];
    const b = path[index + 1];
    length += Math.hypot(b.x - a.x, b.z - a.z);
  }
  return length;
}

// Interpolate the actual rock/air intersection between route samples. A
// fixed sample endpoint can be metres inside a steep mountain face when the
// cover changes abruptly from full rock to open air in one 3.2 m interval.
function interpolatePortalBoundary(outside, inside, targetCover, roadSegmentIndex) {
  const denominator = inside.cover - outside.cover;
  const amount = Math.abs(denominator) < 1e-8
    ? 0
    : clamp((targetCover - outside.cover) / denominator, 0, 1);
  const mix = (key) => outside[key] + (inside[key] - outside[key]) * amount;
  const normalLength = Math.hypot(mix("normalX"), mix("normalZ")) || 1;
  const tangentLength = Math.hypot(mix("tangentX"), mix("tangentZ")) || 1;
  return {
    ...inside,
    index: roadSegmentIndex,
    x: mix("x"),
    y: mix("y"),
    z: mix("z"),
    terrainY: mix("terrainY"),
    cover: targetCover,
    normalX: mix("normalX") / normalLength,
    normalZ: mix("normalZ") / normalLength,
    tangentX: mix("tangentX") / tangentLength,
    tangentZ: mix("tangentZ") / tangentLength,
    bank: mix("bank"),
    portalBoundary: true,
    portalInterpolation: amount
  };
}

/**
 * Find naturally overhung route sections. Each accepted route range gets a
 * continuous terrain/collision bore corridor, extended toward both portals.
 * Water approaches are excluded so bridge structures remain separate.
 */
export function detectTunnelSegments(roadSamples, options = {}) {
  if (!Array.isArray(roadSamples) || roadSamples.length < 8) {
    throw new TypeError("Tunnel detection requires a sampled closed road route.");
  }
  const minPortalCover = options.minPortalCover ?? 7.8;
  const minInteriorCover = options.minInteriorCover ?? 12.5;
  const minLength = options.minLength ?? 48;
  const maxGapSamples = options.maxGapSamples ?? 1;
  if (![minPortalCover, minInteriorCover, minLength].every(Number.isFinite)
    || minPortalCover <= TUNNEL_CLEAR_HEIGHT
    || minInteriorCover <= minPortalCover
    || minLength <= 0
    || !Number.isInteger(maxGapSamples)
    || maxGapSamples < 0
  ) {
    throw new RangeError("Tunnel detection thresholds are invalid.");
  }

  const samples = roadSamples.map((sample, index) => {
    const terrainY = rawTerrainHeight(sample.x, sample.z);
    const cover = terrainY - sample.y;
    return {
      ...sample,
      index,
      terrainY,
      cover,
      eligible: cover >= minPortalCover && !isWaterApproach(sample)
    };
  });

  const groups = [];
  let current = null;
  let pendingGap = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index];
    if (sample.eligible) {
      if (!current) {
        current = { indices: [index] };
      } else {
        if (pendingGap > 0) {
          for (let gap = pendingGap; gap > 0; gap -= 1) {
            const gapIndex = (index - gap + samples.length) % samples.length;
            current.indices.push(gapIndex);
          }
          pendingGap = 0;
        }
        current.indices.push(index);
      }
    } else if (current) {
      pendingGap += 1;
      if (pendingGap > maxGapSamples) {
        if (current.indices.length) groups.push(current);
        current = null;
        pendingGap = 0;
      }
    }
  }
  if (current) {
    if (current.indices.length) groups.push(current);
  }

  // Merge groups that meet across the closed-route seam.
  if (groups.length > 1) {
    const first = groups[0];
    const last = groups[groups.length - 1];
    if (first.indices[0] === 0 && last.indices[last.indices.length - 1] === samples.length - 1) {
      const merged = { indices: [...last.indices, ...first.indices] };
      groups.splice(groups.length - 1, 1);
      groups.splice(0, 1, merged);
    }
  }

  const tunnels = [];
  for (const group of groups) {
    const indices = group.indices;
    if (indices.length < 2) continue;
    const length = routeDistanceForIndices(samples, indices);
    const coverSamples = indices.map((index) => samples[index].cover);
    const minCover = Math.min(...coverSamples);
    const maxCover = Math.max(...coverSamples);
    const averageCover = coverSamples.reduce((sum, value) => sum + value, 0) / coverSamples.length;
    if (length < minLength || maxCover < minInteriorCover || minCover < minPortalCover - 0.01) continue;

    const path = indices.map((index) => samples[index]);
    // Continue the bore until natural rock cover is almost gone, not merely
    // until a full-height tunnel roof no longer fits. The lining height is
    // stored per sample and smoothly tapers toward the vehicle clearance.
    const maxPortalExtensionSamples = Math.min(128, Math.max(0, samples.length - indices.length - 2));
    const startBoreExtension = [];
    const endBoreExtension = [];
    let startBoreStopReason = "extension-limit";
    let endBoreStopReason = "extension-limit";
    let startBoreStopCover = null;
    let endBoreStopCover = null;
    let startOutsideSample = null;
    let endOutsideSample = null;
    for (let offset = 1; offset <= maxPortalExtensionSamples; offset += 1) {
      const candidate = samples[(indices[0] - offset + samples.length) % samples.length];
      if (candidate.cover < TUNNEL_PORTAL_MIN_COVER) {
        startBoreStopReason = "vehicle-clearance";
        startBoreStopCover = candidate.cover;
        startOutsideSample = candidate;
        break;
      }
      startBoreExtension.unshift(candidate);
    }
    for (let offset = 1; offset <= maxPortalExtensionSamples; offset += 1) {
      const candidate = samples[(indices[indices.length - 1] + offset) % samples.length];
      if (candidate.cover < TUNNEL_PORTAL_MIN_COVER) {
        endBoreStopReason = "vehicle-clearance";
        endBoreStopCover = candidate.cover;
        endOutsideSample = candidate;
        break;
      }
      endBoreExtension.push(candidate);
    }

    const startInsideSample = startBoreExtension[0] ?? samples[indices[0]];
    const endInsideSample = endBoreExtension[endBoreExtension.length - 1]
      ?? samples[indices[indices.length - 1]];
    // The portal is placed exactly where the natural ground first provides
    // the required vehicle envelope, not at the last full terrain sample.
    const startPortal = startOutsideSample
      ? interpolatePortalBoundary(
        startOutsideSample, startInsideSample,
        TUNNEL_PORTAL_MIN_COVER, startOutsideSample.index
      )
      : startInsideSample;
    const endPortal = endOutsideSample
      ? interpolatePortalBoundary(
        endInsideSample, endOutsideSample,
        TUNNEL_PORTAL_MIN_COVER, endInsideSample.index
      )
      : endInsideSample;
    const borePath = [startPortal, ...startBoreExtension, ...path, ...endBoreExtension, endPortal]
      .filter((sample, index, samplesForBore) =>
        index === 0 || Math.hypot(
          sample.x - samplesForBore[index - 1].x,
          sample.z - samplesForBore[index - 1].z
        ) > 0.001
      )
      .map((sample) => ({
        ...sample,
        boreHeadroom: Math.min(TUNNEL_CLEAR_HEIGHT, sample.cover - TUNNEL_ROOF_MARGIN)
      }));

    // Keep the separate terrain collision hole beyond the last lined arch
    // until the natural terrain is low enough to restore collision safely.
    // This guard is dynamic too; a fixed two-sample tail is not reliable on
    // steep or procedurally generated mountain exits.
    const startCollisionGuard = [];
    const endCollisionGuard = [];
    let startCollisionStopReason = "extension-limit";
    let endCollisionStopReason = "extension-limit";
    let startCollisionStopCover = null;
    let endCollisionStopCover = null;
    for (let offset = 1; offset <= maxPortalExtensionSamples; offset += 1) {
      const candidate = samples[(indices[0] - startBoreExtension.length - offset + samples.length * 2) % samples.length];
      if (candidate.cover <= TUNNEL_COLLISION_EXIT_CLEARANCE) {
        startCollisionStopReason = "vehicle-clearance";
        startCollisionStopCover = candidate.cover;
        break;
      }
      startCollisionGuard.unshift(candidate);
    }
    for (let offset = 1; offset <= maxPortalExtensionSamples; offset += 1) {
      const candidate = samples[(indices[indices.length - 1] + endBoreExtension.length + offset) % samples.length];
      if (candidate.cover <= TUNNEL_COLLISION_EXIT_CLEARANCE) {
        endCollisionStopReason = "vehicle-clearance";
        endCollisionStopCover = candidate.cover;
        break;
      }
      endCollisionGuard.push(candidate);
    }
    const cutPath = [...startCollisionGuard, ...borePath, ...endCollisionGuard];
    const start = borePath[0];
    const end = borePath[borePath.length - 1];
    const id = `tunnel-${tunnels.length + 1}`;
    tunnels.push({
      id,
      startIndex: indices[0],
      endIndex: indices[indices.length - 1],
      length,
      boreLength: routeDistanceForPath(borePath),
      startPortalInterpolation: startPortal.portalInterpolation ?? 0,
      endPortalInterpolation: endPortal.portalInterpolation ?? 0,
      startPortalInterpolated: Boolean(startPortal.portalBoundary),
      endPortalInterpolated: Boolean(endPortal.portalBoundary),
      minCover,
      maxCover,
      averageCover,
      sampleCount: path.length,
      boreSampleCount: borePath.length,
      minHeadroom: TUNNEL_CLEAR_HEIGHT,
      startBoreExtensionSamples: startBoreExtension.length,
      endBoreExtensionSamples: endBoreExtension.length,
      startBoreStopReason,
      endBoreStopReason,
      startBoreStopCover,
      endBoreStopCover,
      startCollisionStopReason,
      endCollisionStopReason,
      startCollisionStopCover,
      endCollisionStopCover,
      cutStartExtensionSamples: startCollisionGuard.length + startBoreExtension.length,
      cutEndExtensionSamples: endCollisionGuard.length + endBoreExtension.length,
      cutPortalStartIndex: startCollisionGuard.length,
      cutPortalEndIndex: startCollisionGuard.length + borePath.length - 1,
      path: Object.freeze(path),
      borePath: Object.freeze(borePath),
      cutPath: Object.freeze(cutPath),
      start,
      end,
      chunkKeys: Object.freeze([...new Set(borePath.slice(0, -1).map((point, index) => {
        const next = borePath[index + 1];
        return `${chunkIndex((point.x + next.x) * 0.5, TUNNEL_CHUNK_SIZE)}:${chunkIndex((point.z + next.z) * 0.5, TUNNEL_CHUNK_SIZE)}`;
      }))])
    });
  }

  return tunnels;
}

function addVertex(geometry, origin, point, color) {
  const index = geometry.positions.length / 3;
  geometry.positions.push(point.x - origin.x, point.y - origin.y, point.z - origin.z);
  geometry.colors.push(color[0], color[1], color[2], 1);
  return index;
}

function addCollisionQuad(geometry, origin, a, b, c, d) {
  const base = geometry.positions.length / 3;
  for (const point of [a, b, c, d]) {
    geometry.positions.push(
      point.x - origin.x,
      point.y - origin.y,
      point.z - origin.z
    );
  }
  geometry.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

function tunnelApronPoint(sample, lateral, roadHalfWidth, shoulderDrop, apronDrop = 0.035) {
  return {
    x: sample.x + sample.normalX * lateral,
    y: sample.y - shoulderDrop + sample.bank * (lateral / roadHalfWidth) - apronDrop,
    z: sample.z + sample.normalZ * lateral
  };
}

function addQuad(geometry, origin, a, b, c, d, color) {
  const base = geometry.positions.length / 3;
  addVertex(geometry, origin, a, color);
  addVertex(geometry, origin, b, color);
  addVertex(geometry, origin, c, color);
  addVertex(geometry, origin, d, color);
  geometry.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

function tunnelArch(
  sample,
  radius = TUNNEL_LINING_RADIUS,
  divisions = 12,
  maxHeight = null,
  roofMargin = TUNNEL_ROOF_MARGIN
) {
  const targetHeight = Number.isFinite(maxHeight)
    ? maxHeight
    : (sample.boreHeadroom ?? TUNNEL_CLEAR_HEIGHT);
  const roofLimitedHeight = Number.isFinite(sample.cover)
    ? sample.cover - roofMargin
    : targetHeight;
  const archHeight = Math.max(
    TUNNEL_VEHICLE_CLEARANCE,
    Math.min(targetHeight, roofLimitedHeight)
  );
  const baseOffset = Math.min(2.15, archHeight * 0.48);
  const rise = Math.max(0.2, archHeight - baseOffset);
  const points = [];
  for (let index = 0; index <= divisions; index += 1) {
    const angle = (index / divisions) * Math.PI;
    const lateral = Math.cos(angle) * radius;
    points.push({
      x: sample.x + sample.normalX * lateral,
      y: sample.y + baseOffset + Math.sin(angle) * rise,
      z: sample.z + sample.normalZ * lateral
    });
  }
  return points;
}

function tunnelArchInset(sample, inset, divisions = 12) {
  if (!Number.isFinite(inset) || inset < 0 || !Number.isInteger(divisions) || divisions < 2 || divisions % 2 !== 0) {
    throw new RangeError("Tunnel arch inset requires a non-negative offset and an even division count.");
  }
  const radius = TUNNEL_LINING_RADIUS;
  const arch = tunnelArch(sample, radius, divisions);
  const baseOffset = arch[0].y - sample.y;
  const rise = arch[divisions / 2].y - sample.y - baseOffset;
  return arch.map((point, index) => {
    const angle = (index / divisions) * Math.PI;
    const outwardLateral = rise * Math.cos(angle);
    const outwardVertical = radius * Math.sin(angle);
    const normalLength = Math.hypot(outwardLateral, outwardVertical) || 1;
    const lateralInset = -inset * outwardLateral / normalLength;
    const verticalInset = -inset * outwardVertical / normalLength;
    return {
      x: point.x + sample.normalX * lateralInset,
      y: point.y + verticalInset,
      z: point.z + sample.normalZ * lateralInset
    };
  });
}

function tunnelArchPointAtLateral(sample, lateral, inset = 0.24, divisions = 48) {
  const points = tunnelArchInset(sample, inset, divisions);
  let nearest = points[0];
  let nearestDistance = Infinity;
  for (const point of points) {
    const pointLateral = (point.x - sample.x) * sample.normalX
      + (point.z - sample.z) * sample.normalZ;
    const distance = Math.abs(pointLateral - lateral);
    if (distance < nearestDistance) {
      nearest = point;
      nearestDistance = distance;
    }
  }
  return nearest;
}

function tunnelSideBottom(sample, side, radius = TUNNEL_LINING_RADIUS) {
  const lateral = side * radius;
  return {
    x: sample.x + sample.normalX * lateral,
    y: sample.y - 0.47 + sample.bank * (lateral / 6.2) - 0.035,
    z: sample.z + sample.normalZ * lateral
  };
}

function addTunnelPortal(geometry, origin, sample) {
  const inner = tunnelArch(sample, TUNNEL_LINING_RADIUS, 16);
  const outerHeight = Math.min(
    TUNNEL_CLEAR_HEIGHT + 1.0,
    (sample.boreHeadroom ?? TUNNEL_CLEAR_HEIGHT) + 0.85,
    (sample.cover ?? TUNNEL_CLEAR_HEIGHT + 1) + 0.08
  );
  // The cut terrain is gone around the portal. Let the opaque outer arch
  // overlap the natural rock roof slightly so there is no sky slit at entry.
  const outer = tunnelArch(sample, TUNNEL_PORTAL_RADIUS, 16, outerHeight, -0.08);
  for (let index = 0; index < inner.length - 1; index += 1) {
    addQuad(
      geometry, origin,
      inner[index], outer[index], outer[index + 1], inner[index + 1],
      index % 4 === 0 ? TUNNEL_COLORS.warning : TUNNEL_COLORS.portal
    );
  }

  for (const side of [-1, 1]) {
    const innerBottom = tunnelSideBottom(sample, side);
    const outerBottom = tunnelSideBottom(sample, side, TUNNEL_PORTAL_RADIUS);
    const innerTop = inner[side < 0 ? 0 : inner.length - 1];
    const outerTop = outer[side < 0 ? 0 : outer.length - 1];
    addQuad(
      geometry, origin,
      innerBottom, outerBottom, outerTop, innerTop,
      TUNNEL_COLORS.portalInner
    );
  }
  geometry.portalCount += 1;
}

function isSegmentInChunk(a, b, chunkX, chunkZ, chunkSize) {
  return chunkIndex((a.x + b.x) * 0.5, chunkSize) === chunkX
    && chunkIndex((a.z + b.z) * 0.5, chunkSize) === chunkZ;
}

export function buildTunnelChunkGeometry(
  tunnels,
  chunkX,
  chunkY,
  chunkZ,
  chunkSize = TUNNEL_CHUNK_SIZE,
  options = {}
) {
  if (!Array.isArray(tunnels)) throw new TypeError("Tunnel chunk generation requires tunnel segments.");
  if (![chunkX, chunkY, chunkZ].every(Number.isInteger)) {
    throw new TypeError("Tunnel chunk coordinates must be integers.");
  }
  if (!Number.isFinite(chunkSize) || chunkSize <= 0) {
    throw new RangeError("Tunnel chunk size must be a positive finite number.");
  }

  const roadHalfWidth = options.roadHalfWidth ?? 6.2;
  const roadShoulderWidth = options.roadShoulderWidth ?? 2.4;
  const shoulderDrop = options.shoulderDrop ?? 0.47;
  const floorVisibleHalfWidth = options.floorVisibleHalfWidth ?? TUNNEL_LINING_RADIUS;
  const floorSupportHalfWidth = options.floorSupportHalfWidth ?? TUNNEL_FLOOR_SUPPORT_HALF_WIDTH;
  const apronDrop = options.apronDrop ?? 0.035;
  const roadOuterHalfWidth = roadHalfWidth + roadShoulderWidth;
  const floorInnerHalfWidth = Math.max(0, roadOuterHalfWidth - 0.25);
  if (![roadHalfWidth, roadShoulderWidth, shoulderDrop, floorVisibleHalfWidth, floorSupportHalfWidth, apronDrop].every(Number.isFinite)
    || roadHalfWidth <= 0
    || roadShoulderWidth < 0
    || shoulderDrop < 0
    || apronDrop < 0
    || floorVisibleHalfWidth <= roadOuterHalfWidth
    || floorSupportHalfWidth < floorVisibleHalfWidth
  ) {
    throw new RangeError("Tunnel floor support dimensions are invalid.");
  }

  const origin = { x: chunkX * chunkSize, y: chunkY * chunkSize, z: chunkZ * chunkSize };
  const floorGeometry = { positions: [], colors: [], indices: [], segmentCount: 0 };
  const collisionGeometry = { positions: [], indices: [], segmentCount: 0 };
  const neonGeometry = { positions: [], colors: [], indices: [], segmentCount: 0, archCount: 0, serviceRailSegments: 0 };
  const geometry = {
    positions: [],
    colors: [],
    indices: [],
    floorGeometry,
    collisionGeometry,
    neonGeometry,
    roadOuterHalfWidth,
    floorVisibleHalfWidth,
    floorInnerHalfWidth,
    floorSupportHalfWidth,
    segmentCount: 0,
    boreSegmentCount: 0,
    liningSegmentCount: 0,
    liningPanelCount: 0,
    portalCount: 0,
    ribCount: 0,
    lightSegments: 0,
    tunnelIds: []
  };

  for (const tunnel of tunnels) {
    const path = tunnel.borePath ?? tunnel.path;
    if (!path || path.length < 2) continue;
    let includedTunnel = false;

    for (let index = 0; index < path.length - 1; index += 1) {
      const a = path[index];
      const b = path[index + 1];
      if (!isSegmentInChunk(a, b, chunkX, chunkZ, chunkSize)) continue;
      includedTunnel = true;

      // The mountain surface stays intact above this route. Build a continuous
      // opaque arch liner inside the bore so the natural terrain reads as a
      // real rock roof rather than an exposed underside of a heightfield.
      const innerArchA = tunnelArch(a);
      const innerArchB = tunnelArch(b);
      for (let ring = 0; ring < innerArchA.length - 1; ring += 1) {
        const shade = ring >= 4 && ring <= 11
          ? TUNNEL_COLORS.lining
          : TUNNEL_COLORS.liningShade;
        addQuad(
          geometry, origin,
          innerArchA[ring], innerArchB[ring],
          innerArchB[ring + 1], innerArchA[ring + 1],
          shade
        );
        geometry.liningPanelCount += 1;
      }
      for (let ring = 0; ring < innerArchA.length - 1; ring += 1) {
        addCollisionQuad(
          collisionGeometry,
          origin,
          innerArchA[ring], innerArchB[ring],
          innerArchB[ring + 1], innerArchA[ring + 1]
        );
      }
      for (const side of [-1, 1]) {
        const edgeIndex = side > 0 ? 0 : innerArchA.length - 1;
        const wallA = tunnelSideBottom(a, side);
        const wallB = tunnelSideBottom(b, side);
        addQuad(
          geometry, origin,
          wallA, wallB,
          innerArchB[edgeIndex], innerArchA[edgeIndex],
          TUNNEL_COLORS.liningShade
        );
        addCollisionQuad(
          collisionGeometry, origin,
          wallA, wallB,
          innerArchB[edgeIndex], innerArchA[edgeIndex]
        );
        geometry.liningPanelCount += 1;
      }

      // Add continuous dark tunnel aprons just outside the road shoulders.
      // Their hidden static collision strip continues to the outer edge of
      // the terrain-collider cut, so a tyre cannot fall into a physics void
      // the moment it leaves the asphalt.
      for (const side of [-1, 1]) {
        const visibleInnerA = tunnelApronPoint(a, side * floorInnerHalfWidth, roadHalfWidth, shoulderDrop, apronDrop);
        const visibleOuterA = tunnelApronPoint(a, side * floorVisibleHalfWidth, roadHalfWidth, shoulderDrop, apronDrop);
        const visibleOuterB = tunnelApronPoint(b, side * floorVisibleHalfWidth, roadHalfWidth, shoulderDrop, apronDrop);
        const visibleInnerB = tunnelApronPoint(b, side * floorInnerHalfWidth, roadHalfWidth, shoulderDrop, apronDrop);
        addQuad(
          floorGeometry, origin,
          visibleInnerA, visibleOuterA, visibleOuterB, visibleInnerB,
          side > 0 ? TUNNEL_COLORS.floor : TUNNEL_COLORS.floorShade
        );
        floorGeometry.segmentCount += 1;

        const supportOuterA = tunnelApronPoint(a, side * floorSupportHalfWidth, roadHalfWidth, shoulderDrop, apronDrop);
        const supportOuterB = tunnelApronPoint(b, side * floorSupportHalfWidth, roadHalfWidth, shoulderDrop, apronDrop);
        addCollisionQuad(
          collisionGeometry, origin,
          visibleInnerA, supportOuterA, supportOuterB, visibleInnerB
        );
        collisionGeometry.segmentCount += 1;
      }
      geometry.liningSegmentCount += 1;
      geometry.boreSegmentCount += 1;

      // Continuous cyan service rails follow the actual inner arch profile.
      // They sit a quarter metre inside the opaque liner, never inside the rock.
      for (const side of [-1, 1]) {
        const lightA = tunnelArchPointAtLateral(a, side * 7.6, 0.24, 48);
        const lightB = tunnelArchPointAtLateral(b, side * 7.6, 0.24, 48);
        const halfThickness = 0.045;
        const lowerA = { ...lightA, y: lightA.y - halfThickness };
        const upperA = { ...lightA, y: lightA.y + halfThickness };
        const upperB = { ...lightB, y: lightB.y + halfThickness };
        const lowerB = { ...lightB, y: lightB.y - halfThickness };
        addQuad(neonGeometry, origin, lowerA, upperA, upperB, lowerB, TUNNEL_COLORS.neon);
        neonGeometry.serviceRailSegments += 1;
        geometry.lightSegments += 1;
      }

      // Repeated arch-shaped neon ribs. Both offsets are measured along the
      // liner's inward normal, so the complete glowing band is visible in the bore.
      if (index % 4 === 0) {
        const ribOuter = tunnelArchInset(a, 0.28, 16);
        const ribInner = tunnelArchInset(a, 0.50, 16);
        for (let ring = 0; ring < ribInner.length - 1; ring += 1) {
          addQuad(
            neonGeometry, origin,
            ribInner[ring], ribOuter[ring], ribOuter[ring + 1], ribInner[ring + 1],
            TUNNEL_COLORS.neon
          );
        }
        neonGeometry.archCount += 1;
        neonGeometry.segmentCount += 1;
        geometry.ribCount += 1;
      }

      geometry.segmentCount += 1;
    }

    const hasStartPortal = chunkIndex(tunnel.start.x, chunkSize) === chunkX
      && chunkIndex(tunnel.start.z, chunkSize) === chunkZ;
    const hasEndPortal = chunkIndex(tunnel.end.x, chunkSize) === chunkX
      && chunkIndex(tunnel.end.z, chunkSize) === chunkZ;
    if (hasStartPortal) addTunnelPortal(geometry, origin, tunnel.start);
    if (hasEndPortal) addTunnelPortal(geometry, origin, tunnel.end);
    if (includedTunnel || hasStartPortal || hasEndPortal) geometry.tunnelIds.push(tunnel.id);
  }

  return geometry;
}

export function getTunnelStats(tunnels) {
  return {
    count: tunnels.length,
    totalLength: tunnels.reduce((sum, tunnel) => sum + (tunnel.boreLength ?? tunnel.length), 0),
    portalCount: tunnels.length * 2,
    totalSamples: tunnels.reduce((sum, tunnel) => sum + tunnel.sampleCount, 0),
    minCover: tunnels.length ? Math.min(...tunnels.map((tunnel) => tunnel.minCover)) : null,
    maxCover: tunnels.length ? Math.max(...tunnels.map((tunnel) => tunnel.maxCover)) : null,
    chunks: [...new Set(tunnels.flatMap((tunnel) => tunnel.chunkKeys))].length
  };
}

export function isTunnelSampleIndex(index, tunnels, sampleCount) {
  const nextIndex = Number.isInteger(sampleCount) && sampleCount > 0
    ? (index + 1) % sampleCount
    : index + 1;
  return tunnels.some((tunnel) =>
    (tunnel.borePath ?? tunnel.path).some((sample) => sample.index === index || sample.index === nextIndex)
  );
}
