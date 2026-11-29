import assert from "node:assert/strict";
import { SpatialChunkManager } from "../engine-lab/src/SpatialChunkManager.mjs";
import { getMainRoadElevationStats, isInsideTunnelCorridor, rawTerrainHeight, registerTunnelCorridors, roadProfileHeightAt, terrainChunkHeightRange, terrainChunkLayer, terrainHeight, terrainCollisionIncludesCellAt, terrainRenderIncludesCellAt, TUNNEL_COLLISION_CLEAR_RADIUS, TUNNEL_PORTAL_RENDER_CUT_RADIUS, TUNNEL_PORTAL_RENDER_CELL_MARGIN } from "../engine-lab/src/TerrainField.mjs";
import { distanceToMainRoute } from "../engine-lab/src/WorldLayout.mjs";
import { BIOME_IDS, generateBiomePlacements, sampleBiome } from "../engine-lab/src/BiomeField.mjs";
import { buildRoadChunkGeometry, buildRoadFurnitureChunkGeometry, generateMainRoadSamples, getRoadStats, getRoadFurnitureStats, nearestRoadSurfaceHeight, ROAD_HALF_WIDTH, ROAD_SHOULDER_WIDTH, ROAD_SURFACE_OFFSET } from "../engine-lab/src/RoadNetwork.mjs";
import { buildHydrologyChunkGeometry, classifyRoadHydrologyCrossings, getHydrologyStats, getNearestWaterFeature } from "../engine-lab/src/HydrologyField.mjs";
import { buildTunnelChunkGeometry, detectTunnelSegments, getTunnelStats, TUNNEL_CLEAR_HEIGHT, TUNNEL_ROOF_MARGIN, TUNNEL_VEHICLE_CLEARANCE, TUNNEL_PORTAL_MIN_COVER, TUNNEL_COLLISION_EXIT_CLEARANCE, TUNNEL_LINING_RADIUS, TUNNEL_FLOOR_SUPPORT_HALF_WIDTH } from "../engine-lab/src/TunnelNetwork.mjs";

const disposed = [];
const manager = new SpatialChunkManager({
  chunkSize: 128,
  radius: 420,
  onCreate: (chunk) => ({ createdFor: chunk.key }),
  onDispose: (_payload, chunk) => disposed.push(chunk.key)
});

const initial = manager.update({ x: 0, y: 0, z: 0 });
assert.ok(initial.activeCount > 100, "the spherical region should cover a meaningful 3D chunk volume");
assert.equal(initial.chunkSize, 128);
assert.equal(initial.radius, 420);
assert.equal(terrainHeight(0, 0), 0, "the start/garage zone must remain flat");
assert.ok(terrainHeight(384, 0) > 64, "eastern high ground should occupy an upper Y layer");
assert.ok(terrainHeight(-384, 0) < -64, "western low ground should occupy a lower Y layer");
assert.equal(terrainChunkLayer(0, 0, 128), 0);
assert.equal(terrainChunkLayer(3, 0, 128), 1);
assert.equal(terrainChunkLayer(-3, 0, 128), -1);
const eastRange = terrainChunkHeightRange(3, 0, 128);
const westRange = terrainChunkHeightRange(-3, 0, 128);
assert.ok(eastRange.max > 100 && westRange.min < -80, "terrain relief must cross vertical chunk layers");
assert.ok(eastRange.max - eastRange.min > 35, "terrain patches need meaningful relief rather than a flat sheet");
assert.notEqual(terrainHeight(240, 96), terrainHeight(-240, 96), "the terrain field must vary in world space");
assert.equal(terrainHeight(384, 0), terrainHeight(384, 0), "terrain coordinates must resolve deterministically");
const sampledBiomes = new Set();
for (let z = -420; z <= 420; z += 42) {
  for (let x = -420; x <= 420; x += 42) sampledBiomes.add(sampleBiome(x, z).id);
}
assert.ok(sampledBiomes.size >= 4, "world climate and elevation should produce several distinct biomes");
for (const biome of sampledBiomes) assert.ok(BIOME_IDS.includes(biome));

const scatterA = generateBiomePlacements(3, -2, 128, 0x1234abcd, "high");
const scatterB = generateBiomePlacements(3, -2, 128, 0x1234abcd, "high");
assert.deepEqual(scatterA, scatterB, "biome props must remain stable for the same chunk seed");
assert.ok(scatterA.trees.length + scatterA.grass.length + scatterA.reeds.length + scatterA.rocks.length > 0);
for (const group of [scatterA.trees, scatterA.grass, scatterA.reeds, scatterA.rocks]) {
  for (const prop of group) {
    assert.ok(prop.x >= -57 && prop.x <= 57 && prop.z >= -57 && prop.z <= 57,
      "biome placements must remain inside their terrain patch");
  }
}
const lowScatter = generateBiomePlacements(3, -2, 128, 0x1234abcd, "low");
assert.ok(
  lowScatter.trees.length + lowScatter.grass.length + lowScatter.reeds.length + lowScatter.rocks.length
  <= scatterA.trees.length + scatterA.grass.length + scatterA.reeds.length + scatterA.rocks.length,
  "far LOD must not create more objects than near LOD"
);

for (const axis of ["+X", "-X", "+Y", "-Y", "+Z", "-Z"]) {
  assert.equal(initial.axisCoverage[axis], true, `missing symmetric world coverage on ${axis}`);
}

const activeKeys = new Set(manager.getActiveChunks().map((chunk) => chunk.key));
for (const chunk of manager.getActiveChunks()) {
  const opposite = SpatialChunkManager.chunkKey(-chunk.x, -chunk.y, -chunk.z);
  assert.ok(activeKeys.has(opposite), `XYZ volume is not symmetric around origin: ${chunk.key}`);
  assert.equal(chunk.seed, new SpatialChunkManager()._metadata({ x: 0, y: 0, z: 0 }, chunk.x, chunk.y, chunk.z).seed);
}

const diagonalKey = SpatialChunkManager.chunkKey(1, 1, 1);
assert.ok(activeKeys.has(diagonalKey), "diagonal 3D chunks must be included");
assert.ok(activeKeys.has("3:1:0"), "upper terrain chunks must be available in +Y");
assert.ok(activeKeys.has("-3:-1:0"), "lower terrain chunks must be available in -Y");
assert.ok(
  SpatialChunkManager.intersectsSphere({ x: 0, y: 0, z: 0 }, 3, 0, 0, 128, 420),
  "the +X boundary chunk must intersect the same sphere"
);

const beforeCameraTurn = manager.getStats().activeCount;
// Camera direction/frustum are not accepted by update; looking away cannot evict chunks.
manager.update({ x: 0, y: 0, z: 0 });
assert.equal(manager.getStats().activeCount, beforeCameraTurn);

const moved = manager.update({ x: 1024, y: 0, z: 0 });
assert.ok(moved.activeCount > 0);
assert.ok(disposed.length > 0, "chunks outside the player-centered radius should be retired");
assert.ok(
  manager.getActiveChunks().every((chunk) => chunk.x >= 5),
  "chunks behind the new player position should no longer remain active"
);

const deterministicA = new SpatialChunkManager();
const deterministicB = new SpatialChunkManager();
deterministicA.update({ x: -320, y: 64, z: 896 });
deterministicB.update({ x: -320, y: 64, z: 896 });
const seedsA = deterministicA.getActiveChunks().map((chunk) => [chunk.key, chunk.seed]).sort();
const seedsB = deterministicB.getActiveChunks().map((chunk) => [chunk.key, chunk.seed]).sort();
assert.deepEqual(seedsA, seedsB, "the same XYZ world coordinates must always produce the same seeds");

manager.dispose();
deterministicA.dispose();
deterministicB.dispose();

const hydrologyStats = getHydrologyStats();
assert.ok(hydrologyStats.riverCount >= 2, "the world should include a main river and tributary");
assert.ok(hydrologyStats.lakeCount >= 1, "the world should include at least one lake basin");
assert.ok(hydrologyStats.riverSampleCount > 100, "river splines should be densely sampled");
const farRiver = getNearestWaterFeature(385, -235, 30);
assert.ok(farRiver && farRiver.kind === "river", "river spatial queries should find a nearby river segment");
assert.ok(terrainHeight(385, -235) <= farRiver.waterY - 1.4,
  "river terrain must be carved below the water surface rather than leaving water over solid ground");

const waterChunkTotals = {
  chunks: 0,
  riverSegments: 0,
  lakeTriangles: 0,
  shoreVertices: 0,
  waterVertices: 0
};
for (let chunkX = -4; chunkX <= 4; chunkX += 1) {
  for (let chunkZ = -4; chunkZ <= 4; chunkZ += 1) {
    const chunkY = terrainChunkLayer(chunkX, chunkZ, 128);
    const hydro = buildHydrologyChunkGeometry(chunkX, chunkY, chunkZ, 128, terrainHeight);
    assert.ok(hydro.water.positions.every(Number.isFinite), `water chunk ${chunkX}:${chunkZ} has invalid vertices`);
    assert.ok(hydro.shore.positions.every(Number.isFinite), `shore chunk ${chunkX}:${chunkZ} has invalid vertices`);
    assert.equal(hydro.water.indices.length % 3, 0, "water geometry must contain complete triangles");
    assert.equal(hydro.shore.indices.length % 3, 0, "shore geometry must contain complete triangles");
    if (hydro.hasWater || hydro.hasShore) waterChunkTotals.chunks += 1;
    waterChunkTotals.riverSegments += hydro.riverSegments;
    waterChunkTotals.lakeTriangles += hydro.lakeTriangles;
    waterChunkTotals.shoreVertices += hydro.shore.positions.length / 3;
    waterChunkTotals.waterVertices += hydro.water.positions.length / 3;
  }
}
assert.ok(waterChunkTotals.chunks >= 5, "rivers and lakes should stream across multiple world chunks");
assert.ok(waterChunkTotals.riverSegments > 80, "the streamed water network should include river surfaces");
assert.ok(waterChunkTotals.lakeTriangles >= 48, "lake polygons should be triangulated into water surfaces");
assert.ok(waterChunkTotals.shoreVertices > 500, "riverbanks and lake shores should have generated geometry");

const roadSamplesA = generateMainRoadSamples();
const roadSamplesB = generateMainRoadSamples();
assert.deepEqual(roadSamplesA, roadSamplesB, "the main road spline must be deterministic");
assert.ok(roadSamplesA.length > 500, "the route must have enough samples for smooth bends");
assert.ok(Math.abs(roadSamplesA[0].x) < 0.001 && Math.abs(roadSamplesA[0].z) < 0.001,
  "the start/finish point must cross the central garage area");
const roadStats = getRoadStats(roadSamplesA);
const tunnels = detectTunnelSegments(roadSamplesA);
const tunnelStats = getTunnelStats(tunnels);
const tunnelSpatialStats = registerTunnelCorridors(tunnels);
console.log("TUNNEL DETECTION METRICS", JSON.stringify({ ...tunnelStats, tunnelSpatialStats }));
assert.ok(tunnels.length >= 1, "the road should pass beneath at least one naturally overhung mountain section");
console.log("TUNNEL PORTAL CLEARANCE", JSON.stringify(tunnels.map((tunnel) => ({
  id: tunnel.id,
  startIndex: tunnel.startIndex,
  endIndex: tunnel.endIndex,
  boreStartIndex: tunnel.start.index,
  boreEndIndex: tunnel.end.index,
  startCover: tunnel.start.cover,
  endCover: tunnel.end.cover,
  startArchHeadroom: tunnel.start.boreHeadroom,
  endArchHeadroom: tunnel.end.boreHeadroom,
  startBoreStopCover: tunnel.startBoreStopCover,
  endBoreStopCover: tunnel.endBoreStopCover,
  startCollisionStopCover: tunnel.startCollisionStopCover,
  endCollisionStopCover: tunnel.endCollisionStopCover,
  startExtension: tunnel.startBoreExtensionSamples,
  endExtension: tunnel.endBoreExtensionSamples,
  startStop: tunnel.startBoreStopReason,
  endStop: tunnel.endBoreStopReason,
  startPosition: [tunnel.start.x, tunnel.start.y, tunnel.start.z],
  endPosition: [tunnel.end.x, tunnel.end.y, tunnel.end.z]
}))));
assert.ok(tunnels.every((tunnel) =>
  tunnel.length >= 48
  && tunnel.minCover > TUNNEL_CLEAR_HEIGHT
  && tunnel.maxCover >= 12.5
  && tunnel.path.length >= 8
), "detected tunnels must have sufficient length and mountain cover for a vehicle-sized bore");
assert.equal(tunnelSpatialStats.tunnelCount, tunnels.length);
assert.ok(tunnelSpatialStats.segmentCount >= tunnels.length * 7,
  "tunnel cover corridors must be indexed for terrain generation");
let tunnelChunks = 0;
let tunnelSegments = 0;
let boreSegments = 0;
let tunnelPortals = 0;
let tunnelRibs = 0;
let tunnelLightSegments = 0;
let tunnelLiningSegments = 0;
let tunnelLiningPanels = 0;
let tunnelFloorSegments = 0;
let tunnelFloorColliderTriangles = 0;
let fullHeightBoreCount = 0;
for (const tunnel of tunnels) {
  const sample = tunnel.path[Math.floor(tunnel.path.length / 2)];
  assert.ok(isInsideTunnelCorridor(sample.x, sample.z),
    `${tunnel.id} centreline must register a terrain roof corridor`);
  assert.ok(isInsideTunnelCorridor(
    sample.x + sample.normalX * 5,
    sample.z + sample.normalZ * 5
  ), `${tunnel.id} corridor must cover the full road width`);
  assert.ok(!isInsideTunnelCorridor(
    sample.x + sample.normalX * 24,
    sample.z + sample.normalZ * 24
  ), `${tunnel.id} bore must not remove terrain far beyond its safety envelope`);

  // A proper bore preserves the mountain roof visually, but removes the
  // corresponding static terrain collision cells so the vehicle can pass below.
  const centreRoadY = roadProfileHeightAt(sample.x, sample.z);
  const roofY = rawTerrainHeight(sample.x, sample.z);
  assert.ok(roofY - centreRoadY >= TUNNEL_CLEAR_HEIGHT + ROAD_SURFACE_OFFSET - 0.05,
    `${tunnel.id} must retain enough natural rock cover above the road`);
  assert.ok(Math.abs(terrainHeight(sample.x, sample.z) - roofY) < 0.01,
    `${tunnel.id} mountain roof must remain in the visible terrain mesh`);
  assert.equal(terrainCollisionIncludesCellAt(sample.x, sample.z), false,
    `${tunnel.id} terrain collision mesh must have a hole above the road centreline`);
  for (const side of [-1, 1]) {
    const shoulderX = sample.x + sample.normalX * ROAD_HALF_WIDTH * side;
    const shoulderZ = sample.z + sample.normalZ * ROAD_HALF_WIDTH * side;
    assert.ok(Math.abs(terrainHeight(shoulderX, shoulderZ) - rawTerrainHeight(shoulderX, shoulderZ)) < 0.01,
      `${tunnel.id} visible mountain shoulders must be preserved`);
    assert.equal(terrainCollisionIncludesCellAt(shoulderX, shoulderZ), false,
      `${tunnel.id} terrain collider must clear both road shoulders`);
  }
  assert.equal(terrainCollisionIncludesCellAt(
    sample.x + sample.normalX * 24,
    sample.z + sample.normalZ * 24
  ), true, `${tunnel.id} terrain collision must resume outside the bore safety envelope`);

  // Verify the entrance, exit and both portal extensions, not only the
  // tunnel midpoint. The roof remains visible but its terrain collider must
  // stay absent throughout the full vehicle envelope.
  assert.ok(tunnel.cutPath.length >= tunnel.path.length,
    `${tunnel.id} bore collision path must include the complete tunnel route`);
  assert.ok(tunnel.cutStartExtensionSamples >= tunnel.startBoreExtensionSamples
      && tunnel.cutEndExtensionSamples >= tunnel.endBoreExtensionSamples,
    `${tunnel.id} bore metadata must report portal and collision guard extension lengths`);
  assert.equal(tunnel.start, tunnel.borePath[0],
    `${tunnel.id} entrance portal must be placed at the real bore opening`);
  assert.equal(tunnel.end, tunnel.borePath[tunnel.borePath.length - 1],
    `${tunnel.id} exit portal must be placed at the real bore opening`);
  assert.ok(tunnel.borePath.every((point) =>
    point.cover >= TUNNEL_PORTAL_MIN_COVER - 0.001
    && point.boreHeadroom >= TUNNEL_CLEAR_HEIGHT - 0.001
    && point.boreHeadroom <= TUNNEL_CLEAR_HEIGHT
    && point.boreHeadroom <= point.cover - TUNNEL_ROOF_MARGIN + 0.001
  ), `${tunnel.id} tapered bore must preserve vehicle headroom while respecting the natural mountain roof`);
  if (tunnel.borePath.every((point) => point.boreHeadroom >= TUNNEL_CLEAR_HEIGHT - 0.001)) {
    fullHeightBoreCount += 1;
  }
  assert.ok(tunnel.startBoreStopCover < TUNNEL_PORTAL_MIN_COVER
      && tunnel.endBoreStopCover < TUNNEL_PORTAL_MIN_COVER,
    `${tunnel.id} both portals must transition to naturally clear terrain, with or without a gradual roof taper`);
  assert.equal(tunnel.startBoreStopReason, "vehicle-clearance",
    `${tunnel.id} entrance must extend until natural terrain clears the vehicle envelope`);
  assert.equal(tunnel.endBoreStopReason, "vehicle-clearance",
    `${tunnel.id} exit must extend until natural terrain clears the vehicle envelope`);
  assert.ok(tunnel.start.cover >= TUNNEL_PORTAL_MIN_COVER - 0.001
      && tunnel.end.cover >= TUNNEL_PORTAL_MIN_COVER - 0.001,
    `${tunnel.id} both lined portals must retain the full designed tunnel height`);
  assert.ok(tunnel.start.portalBoundary && tunnel.end.portalBoundary,
    `${tunnel.id} portal positions must be interpolated at the actual rock/air intersection`);
  assert.ok(Math.abs(tunnel.start.cover - TUNNEL_PORTAL_MIN_COVER) < 0.001
      && Math.abs(tunnel.end.cover - TUNNEL_PORTAL_MIN_COVER) < 0.001,
    `${tunnel.id} both portal planes must be placed at the exact vehicle-clearance contour`);
  assert.ok(tunnel.start.portalInterpolation >= 0 && tunnel.start.portalInterpolation <= 1
      && tunnel.end.portalInterpolation >= 0 && tunnel.end.portalInterpolation <= 1,
    `${tunnel.id} interpolated portal fractions must remain bounded`);
  assert.equal(terrainRenderIncludesCellAt(tunnel.start.x, tunnel.start.z), false,
    `${tunnel.id} entrance terrain must be cut away at the visible portal`);
  assert.equal(terrainRenderIncludesCellAt(tunnel.end.x, tunnel.end.z), false,
    `${tunnel.id} exit terrain must be cut away at the visible portal`);
  for (const portal of [tunnel.start, tunnel.end]) {
    const conservativeEdge = TUNNEL_PORTAL_RENDER_CUT_RADIUS
      + TUNNEL_PORTAL_RENDER_CELL_MARGIN - 0.1;
    const edgeX = portal.x + portal.normalX * conservativeEdge;
    const edgeZ = portal.z + portal.normalZ * conservativeEdge;
    assert.equal(terrainRenderIncludesCellAt(edgeX, edgeZ), false,
      `${tunnel.id} portal cut must include the complete boundary cells, not only their centres`);
  }
  assert.equal(tunnel.startCollisionStopReason, "vehicle-clearance",
    `${tunnel.id} entrance collision gap must continue until terrain is safe for the vehicle`);
  assert.equal(tunnel.endCollisionStopReason, "vehicle-clearance",
    `${tunnel.id} exit collision gap must continue until terrain is safe for the vehicle`);
  assert.ok(tunnel.startCollisionStopCover <= TUNNEL_COLLISION_EXIT_CLEARANCE
      && tunnel.endCollisionStopCover <= TUNNEL_COLLISION_EXIT_CLEARANCE,
    `${tunnel.id} terrain collision must resume only after natural headroom is safely clear`);
  assert.ok(tunnel.startCollisionStopCover < tunnel.start.cover
      && tunnel.endCollisionStopCover < tunnel.end.cover,
    `${tunnel.id} collision guard must extend beyond both visible tunnel portals`);
  assert.ok(tunnel.cutPortalStartIndex >= 0
      && tunnel.cutPortalEndIndex < tunnel.cutPath.length
      && tunnel.cutPortalEndIndex > tunnel.cutPortalStartIndex,
    `${tunnel.id} cut path must expose exact entry and exit portal indices`);
  const cutProbeIndices = [
    0, Math.min(5, tunnel.cutPath.length - 1),
    tunnel.cutPortalStartIndex,
    tunnel.cutPortalEndIndex,
    Math.floor(tunnel.cutPath.length * 0.5),
    tunnel.cutPath.length - 1
  ];
  let checkedCutProbes = 0;
  let waterCutProbes = 0;
  for (const probeIndex of new Set(cutProbeIndices)) {
    const cutSample = tunnel.cutPath[probeIndex];
    checkedCutProbes += 1;
    assert.ok(isInsideTunnelCorridor(cutSample.x, cutSample.z),
      `${tunnel.id} extended bore path must be spatially registered at each portal`);
    assert.ok(Math.abs(terrainHeight(cutSample.x, cutSample.z)
      - rawTerrainHeight(cutSample.x, cutSample.z)) < 0.01,
      `${tunnel.id} mountain roof must remain intact at portal extension probe ${probeIndex}`);
    assert.equal(terrainCollisionIncludesCellAt(cutSample.x, cutSample.z), false,
      `${tunnel.id} terrain collider must be removed at portal extension probe ${probeIndex}`);
    for (const side of [-1, 1]) {
      const shoulderX = cutSample.x + cutSample.normalX * ROAD_HALF_WIDTH * side;
      const shoulderZ = cutSample.z + cutSample.normalZ * ROAD_HALF_WIDTH * side;
      assert.ok(Math.abs(terrainHeight(shoulderX, shoulderZ)
        - rawTerrainHeight(shoulderX, shoulderZ)) < 0.01,
        `${tunnel.id} portal extension must preserve the natural mountain roof`);
      assert.equal(terrainCollisionIncludesCellAt(shoulderX, shoulderZ), false,
        `${tunnel.id} portal extension collider must clear both shoulders`);
    }
  }
  assert.ok(checkedCutProbes >= 3,
    `${tunnel.id} must verify at least three collision-free points around its portals`);
  assert.ok(tunnel.cutPath.every((point) => point.cover > TUNNEL_COLLISION_EXIT_CLEARANCE - 0.001),
    `${tunnel.id} full terrain collision gap must stay open until the vehicle clearance threshold`);
  if (waterCutProbes) console.log("TUNNEL WATER-PROTECTED CUT PROBES", tunnel.id, waterCutProbes);

  const distantX = sample.x + sample.normalX * 24;
  const distantZ = sample.z + sample.normalZ * 24;
  assert.ok(Math.abs(terrainHeight(distantX, distantZ) - rawTerrainHeight(distantX, distantZ)) < 0.01,
    `${tunnel.id} wide portal excavation must preserve distant natural terrain`);
}
for (const key of roadStats.chunkKeys) {
  const [x, z] = key.split(":").map(Number);
  const y = terrainChunkLayer(x, z, 128);
  const geometry = buildTunnelChunkGeometry(tunnels, x, y, z, 128, {
    roadHalfWidth: ROAD_HALF_WIDTH,
    roadShoulderWidth: ROAD_SHOULDER_WIDTH,
    floorSupportHalfWidth: TUNNEL_FLOOR_SUPPORT_HALF_WIDTH
  });
  assert.ok(geometry.positions.every(Number.isFinite), `tunnel chunk ${key} contains invalid vertices`);
  assert.equal(geometry.indices.length % 3, 0, `tunnel chunk ${key} has incomplete triangles`);
  // A chunk may contain only a portal face at an XY tile boundary. The
  // continuous apron/shell assertion applies to chunks with actual bore spans.
  if (geometry.segmentCount > 0) {
    assert.ok(geometry.floorGeometry.positions.length > 0,
      `tunnel chunk ${key} must build visible shoulder aprons`);
    assert.ok(geometry.floorGeometry.indices.length > 0
        && geometry.floorGeometry.indices.length % 3 === 0,
      `tunnel chunk ${key} must build valid floor apron triangles`);
    assert.ok(geometry.collisionGeometry.positions.length > 0
        && geometry.collisionGeometry.indices.length > geometry.floorGeometry.indices.length
        && geometry.collisionGeometry.indices.length % 3 === 0,
      `tunnel chunk ${key} must build an open-ended physical tunnel shell with roof, walls and support floor`);
    assert.ok(geometry.floorGeometry.positions.every(Number.isFinite)
        && geometry.collisionGeometry.positions.every(Number.isFinite),
      `tunnel chunk ${key} floor/shell geometry contains invalid vertices`);
    assert.equal(geometry.roadOuterHalfWidth, ROAD_HALF_WIDTH + ROAD_SHOULDER_WIDTH);
    assert.ok(geometry.floorVisibleHalfWidth > geometry.roadOuterHalfWidth,
      `tunnel chunk ${key} apron must extend to the tunnel wall`);
    assert.ok(geometry.floorInnerHalfWidth < geometry.roadOuterHalfWidth,
      `tunnel chunk ${key} apron must overlap the road shoulder to avoid a collider seam`);
    assert.equal(geometry.floorSupportHalfWidth, TUNNEL_FLOOR_SUPPORT_HALF_WIDTH);
    assert.ok(
      geometry.floorSupportHalfWidth >= TUNNEL_COLLISION_CLEAR_RADIUS + Math.SQRT2 * 2 - 0.01,
      `tunnel chunk ${key} shell floor must cover the entire 4 m terrain-cell collision gap`
    );
  }
  if (geometry.indices.length) tunnelChunks += 1;
  tunnelSegments += geometry.segmentCount;
  boreSegments += geometry.boreSegmentCount;
  tunnelPortals += geometry.portalCount;
  tunnelRibs += geometry.ribCount;
  tunnelLightSegments += geometry.lightSegments;
  tunnelLiningSegments += geometry.liningSegmentCount;
  tunnelLiningPanels += geometry.liningPanelCount;
  tunnelFloorSegments += geometry.floorGeometry.segmentCount;
  tunnelFloorColliderTriangles += geometry.collisionGeometry.indices.length / 3;
}
assert.ok(tunnelChunks >= 1, "tunnel bores must be generated in streamed world chunks");
assert.ok(tunnelSegments > 0, "mountain bores must cover the detected overhung road sections");
assert.equal(boreSegments, tunnelSegments, "every bore segment must have continuous lining and a matching terrain collision gap");
assert.equal(tunnelPortals, tunnels.length * 2, "every tunnel must have an entrance and an exit portal");
assert.ok(tunnelRibs > 0, "tunnel bores must have repeated structural ribs");
assert.ok(tunnelLightSegments > 0, "tunnel interiors must have continuous local light strips");
assert.equal(tunnelLiningSegments, tunnelSegments,
  "every tunnel segment must have continuous visual arch lining and side walls");
assert.ok(tunnelLiningPanels > tunnelLiningSegments * 10,
  "the bore must include a continuous roof and both side-wall panels between portals");
assert.ok(tunnelFloorSegments >= tunnelLiningSegments * 2,
  "every tunnel segment must add two walkable shoulder apron strips");
assert.ok(tunnelFloorColliderTriangles > tunnelFloorSegments * 2,
  "the open-ended tunnel collision shell must contain the roof, sidewalls and apron support");
assert.equal(fullHeightBoreCount, tunnels.length,
  "every tunnel bore and both portals must keep the full designed headroom instead of tapering to vehicle height");
console.log("MOUNTAIN BORE TEST PASS", JSON.stringify({
  tunnelChunks, tunnelSegments, boreSegments, fullHeightBoreCount, tunnelPortals, tunnelRibs,
  tunnelLightSegments, tunnelLiningSegments, tunnelLiningPanels,
  tunnelFloorSegments, tunnelFloorColliderTriangles
}));

const bridgeClassification = classifyRoadHydrologyCrossings(roadSamplesA);
assert.ok(bridgeClassification.crossings.length >= 1, "the main route should classify at least one river/lake crossing");
assert.ok(
  bridgeClassification.crossings.every((crossing) =>
    Number.isFinite(crossing.minClearance)
    && crossing.minClearance >= 3.95
    && crossing.sampleCount > 0
    && crossing.structure === "bridge-candidate"
  ),
  "every road-water crossing must have a raised road deck with at least 4 m of water clearance"
);
assert.equal(bridgeClassification.unresolvedCount, 0,
  "no route section may remain below the water surface after bridge-profile elevation");
for (const crossing of bridgeClassification.crossings) {
  const water = getNearestWaterFeature(crossing.x, crossing.z, 24);
  assert.ok(water && water.kind === "river", `${crossing.id} must resolve to an actual river segment`);
  assert.ok(terrainHeight(water.x, water.z) <= water.waterY - 1.4,
    `${crossing.id} must preserve an open river channel beneath the raised deck`);
}
console.log("HYDROLOGY TEST PASS", JSON.stringify({ ...hydrologyStats, waterChunkTotals, bridgeClassification }));
assert.ok(roadStats.length > 1200 && roadStats.length < 4000, "main route length must be a coherent closed circuit");
const roadProfileStats = getMainRoadElevationStats();
console.log("ROAD GRADE METRICS", JSON.stringify({ ...roadStats, profile: roadProfileStats }));
assert.ok(roadProfileStats.maxGrade <= 0.2001, "terrain corridor must enforce the 20% max road grade");
assert.ok(roadStats.maxGrade <= 0.201, "the asphalt profile must follow the grade-limited terrain corridor");
assert.ok(distanceToMainRoute(0, 0) < 0.1, "start/finish must match the shared world route layout");

// Every collidable biome rock must clear the full road/vehicle envelope by
// its generated footprint. Large alpine rocks previously extended into the
// 15 m placement exclusion and could block open tunnel portals.
let checkedRoadsideRocks = 0;
for (const key of roadStats.chunkKeys) {
  const [chunkX, chunkZ] = key.split(":").map(Number);
  const seed = (Math.imul(chunkX, 73856093) ^ Math.imul(chunkZ, 19349663)) >>> 0;
  const placements = generateBiomePlacements(chunkX, chunkZ, 128, seed, "high");
  for (const rock of placements.rocks) {
    const worldX = chunkX * 128 + rock.x;
    const worldZ = chunkZ * 128 + rock.z;
    const routeDistance = distanceToMainRoute(worldX, worldZ);
    const maximumHorizontalRadius = rock.size * rock.scale * 0.92 * 1.2;
    const requiredDistance = ROAD_HALF_WIDTH + 1.35 + 1.0 + maximumHorizontalRadius;
    assert.ok(routeDistance >= requiredDistance - 0.01,
      `collidable rock at ${worldX.toFixed(1)},${worldZ.toFixed(1)} overlaps the road envelope: distance=${routeDistance.toFixed(2)}, required=${requiredDistance.toFixed(2)}`);
    checkedRoadsideRocks += 1;
  }
}
console.log("ROAD ROCK COLLISION CLEARANCE PASS", JSON.stringify({ checkedRoadsideRocks, roadChunks: roadStats.chunkKeys.length }));
assert.ok(roadStats.chunkKeys.length >= 8, "the circuit must traverse several world chunks");
const roadFurnitureStats = getRoadFurnitureStats(roadSamplesA);
assert.ok(roadFurnitureStats.transitionSegments > 0, "cached road edge statistics must identify cut/fill sections");
assert.ok(roadFurnitureStats.drainageSegments > 0, "cached road edge statistics must identify drainage sections");
assert.ok(roadFurnitureStats.fencedDropSegments > 0, "cached road edge statistics must identify exposed drops");
assert.ok(Math.abs(nearestRoadSurfaceHeight(0, 0, roadSamplesA) - 1.05) < 0.001,
  "road start/finish elevation must remain 1.05 m above central terrain");
let roadSegments = 0;
let roadVertices = 0;
let roadMarkingSegments = 0;
let roadMarkingVertices = 0;
let transitionSegments = 0;
let drainageSegments = 0;
let fencedDropSegments = 0;
let fencedDropPosts = 0;
let furnitureVertices = 0;
let bridgePiers = 0;
let bridgeGirderSegments = 0;
for (const key of roadStats.chunkKeys) {
  const [x, z] = key.split(":").map(Number);
  const y = terrainChunkLayer(x, z, 128);
  const chunkGeometry = buildRoadChunkGeometry(roadSamplesA, x, y, z, 128);
  roadSegments += chunkGeometry.segmentCount;
  roadVertices += chunkGeometry.positions.length / 3;
  const markingGeometry = chunkGeometry.markingGeometry;
  roadMarkingSegments += markingGeometry.segmentCount;
  roadMarkingVertices += markingGeometry.positions.length / 3;
  assert.ok(chunkGeometry.indices.length > 0, `route chunk ${key} should contain road geometry`);
  assert.ok(chunkGeometry.positions.every(Number.isFinite), `road chunk ${key} has invalid geometry`);
  assert.ok(markingGeometry.positions.every(Number.isFinite), `road markings in chunk ${key} have invalid geometry`);

  const furniture = buildRoadFurnitureChunkGeometry(roadSamplesA, x, y, z, 128);
  transitionSegments += furniture.transitionSegments;
  drainageSegments += furniture.drainageSegments;
  fencedDropSegments += furniture.fencedDropSegments;
  fencedDropPosts += furniture.fencedDropPosts;
  furnitureVertices += furniture.positions.length / 3;
  assert.equal(furniture.guardrailSegments, 0, "no separate metallic guardrail mesh should be rendered");
  assert.equal(furniture.guardrailPosts, 0, "no separate metallic guardrail posts should be rendered");
  bridgePiers += furniture.bridgePiers;
  bridgeGirderSegments += furniture.bridgeGirderSegments;
  assert.ok(furniture.positions.every(Number.isFinite), `road furniture chunk ${key} has invalid geometry`);
  assert.equal(furniture.indices.length % 3, 0, `road furniture chunk ${key} has incomplete triangles`);
}
assert.ok(roadSegments > roadSamplesA.length * 0.9, "road chunks should cover nearly every spline segment");
assert.ok(roadVertices > roadSegments * 15, "asphalt and shoulder mesh must retain their continuous surface geometry");
assert.ok(roadMarkingSegments > roadSegments / 4, "separated white lane dashes must cover the route");
assert.ok(roadMarkingVertices > roadMarkingSegments * 3, "white lane dashes must contain real visible geometry");
assert.ok(transitionSegments > 0, "cut/fill transitions should be dressed where terrain diverges from the road shoulder");
assert.ok(drainageSegments > 0, "uphill road cuts should receive drainage channels");
assert.ok(fencedDropSegments > 0 && fencedDropPosts > 0, "exposed road drops should be covered by the shared neon fence and its posts");
assert.ok(furnitureVertices > 1000, "roadside transition and safety geometry should be generated");
assert.ok(bridgePiers >= 4, "raised river crossings should receive visible structural support piers");
assert.ok(bridgeGirderSegments >= 6, "raised river crossings should receive continuous structural deck girders");

console.log("ROAD NETWORK TEST PASS", JSON.stringify({
  ...roadStats, roadSegments, roadVertices, roadMarkingSegments, roadMarkingVertices,
  transitionSegments, drainageSegments, fencedDropSegments, fencedDropPosts, furnitureVertices, bridgePiers, bridgeGirderSegments
}));

console.log("SPATIAL CHUNK TEST PASS", JSON.stringify(initial));
