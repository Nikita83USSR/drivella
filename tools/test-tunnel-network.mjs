import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { generateMainRoadSamples } from "../engine-lab/src/RoadNetwork.mjs";
import {
  buildTunnelChunkGeometry,
  detectTunnelSegments,
  TUNNEL_PORTAL_RADIUS,
  TUNNEL_CLEAR_HEIGHT,
  TUNNEL_MIN_ROOF_COVER,
  TUNNEL_PORTAL_MIN_COVER,
  TUNNEL_ROOF_MARGIN
} from "../engine-lab/src/TunnelNetwork.mjs";

const samples = generateMainRoadSamples();
const tunnels = detectTunnelSegments(samples);
assert.ok(tunnels.length > 0, "The procedural road must contain mountain tunnels.");
assert.equal(TUNNEL_PORTAL_MIN_COVER, TUNNEL_MIN_ROOF_COVER,
  "Tunnel portals must not begin until the complete roof height fits.");
assert.ok(TUNNEL_PORTAL_MIN_COVER >= TUNNEL_CLEAR_HEIGHT + TUNNEL_ROOF_MARGIN,
  "The portal terrain cover must fit the full tunnel arch and roof margin.");
assert.ok(TUNNEL_PORTAL_RADIUS >= 15.2,
  "The opaque portal surround must reach the edge of the terrain render cut so the entrance has no open side band.");

for (const tunnel of tunnels) {
  for (const portal of [tunnel.start, tunnel.end]) {
    assert.ok(portal.cover >= TUNNEL_PORTAL_MIN_COVER - 1e-6,
      "The opening must not taper to a low vehicle-only slot: " + JSON.stringify({
        id: tunnel.id, cover: portal.cover, required: TUNNEL_PORTAL_MIN_COVER
      }));
  }
  for (const sample of tunnel.borePath) {
    assert.ok(sample.boreHeadroom >= TUNNEL_CLEAR_HEIGHT - 1e-6,
      "Every lined bore segment, including the portal transition, must retain full tunnel headroom: "
        + JSON.stringify({ id: tunnel.id, cover: sample.cover, headroom: sample.boreHeadroom }));
  }
}

const chunkKey = tunnels.find((tunnel) => tunnel.chunkKeys.length)?.chunkKeys[0];
assert.ok(chunkKey, "At least one tunnel chunk must be generated.");
const [chunkX, chunkZ] = chunkKey.split(":").map(Number);
const geometry = buildTunnelChunkGeometry(tunnels, chunkX, 0, chunkZ, 128);
assert.ok(geometry.liningPanelCount > 0 && geometry.colors.length > 0,
  "The dark arch lining must be present in the generated render geometry.");
assert.ok(geometry.neonGeometry && geometry.neonGeometry.indices.length > 0,
  "Tunnel bore chunks must contain a separate luminous neon geometry buffer.");
assert.ok(geometry.neonGeometry.positions.every(Number.isFinite)
    && geometry.neonGeometry.colors.every(Number.isFinite),
  "Tunnel neon arch/rail geometry must contain finite vertices and colours.");
assert.ok(geometry.neonGeometry.archCount > 0 && geometry.neonGeometry.serviceRailSegments > 0,
  "Tunnel neon must include repeated transverse arches and continuous side guide rails.");

function hasRgb(colors, expected) {
  for (let index = 0; index < colors.length; index += 4) {
    if (expected.every((value, channel) => Math.abs(colors[index + channel] - value) < 1e-6)) return true;
  }
  return false;
}
assert.ok(hasRgb(geometry.colors, [0.075, 0.086, 0.105]),
  "The tunnel lining must retain the dark basalt vertex color.");
assert.ok(hasRgb(geometry.colors, [0.026, 0.034, 0.048]),
  "The tunnel shade panels must retain their near-black vertex color.");

const mainSource = await readFile(new URL("../engine-lab/src/main.js", import.meta.url), "utf8");
const terrainBuilderStart = mainSource.indexOf("function createTerrainChunk(");
const terrainBuilderEnd = mainSource.indexOf("function pushGridQuad(", terrainBuilderStart);
assert.ok(terrainBuilderStart >= 0 && terrainBuilderEnd > terrainBuilderStart,
  "The terrain render builder must remain available for occlusion checks.");
const terrainBuilder = mainSource.slice(terrainBuilderStart, terrainBuilderEnd);
assert.equal(terrainBuilder.split("indices.push(a, c, b, b, c, d)").length - 1, 1,
  "Each visible heightfield cell must be emitted once; duplicate coplanar faces cause depth flicker.");
assert.ok(terrainBuilder.includes("if (terrainRenderIncludesCellAt(cellWorldX, cellWorldZ)) {\n        indices.push(a, c, b, b, c, d);\n      }"),
  "The portal visibility mask must control whether a terrain cell exists in the render mesh.");
const terrainMaterialStart = mainSource.indexOf("const terrainMaterial = new StandardMaterial(");
assert.ok(mainSource.includes("terrainMaterial.backFaceCulling = true;")
  && mainSource.includes("terrainMaterial.twoSidedLighting = false;")
  && mainSource.includes("terrainMaterial.disableDepthWrite = false;"),
  "The exterior heightfield must discard backfaces and write opaque depth; the separate tunnel liner owns interior visibility.");
assert.ok(mainSource.includes("tunnelMaterial.backFaceCulling = false;")
  && mainSource.includes("tunnelMaterial.disableDepthWrite = false;")
  && mainSource.includes("tunnelMaterial.twoSidedLighting = true;")
  && mainSource.includes("tunnelMaterial.forceDepthWrite = true;"),
  "The closed tunnel liner must remain visible from inside and write depth.");
for (const name of ["terrainMaterial", "roadMaterial", "roadMarkingMaterial", "roadCurbMaterial", "roadFurnitureMaterial", "tunnelMaterial", "tunnelNeonMaterial", "tunnelFloorMaterial", "shoreMaterial", "biomeMaterial", "rockMaterial"]) {
  assert.ok(mainSource.includes(`${name}.alpha = 1;`), `${name} must be fully opaque.`);
  assert.ok(mainSource.includes(`${name}.transparencyMode = StandardMaterial.MATERIAL_OPAQUE;`), `${name} must use opaque render sorting.`);
  assert.ok(mainSource.includes(`${name}.disableDepthWrite = false;`), `${name} must write the depth buffer.`);
}
assert.equal((mainSource.match(/transparencyMode = StandardMaterial\.MATERIAL_ALPHABLEND/g) ?? []).length, 1,
  "Only water may use alpha blending in streamed world materials.");
assert.ok(mainSource.includes("waterMaterial.alpha = 0.84;")
  && mainSource.includes("waterMaterial.transparencyMode = StandardMaterial.MATERIAL_ALPHABLEND;")
  && mainSource.includes("waterMaterial.disableDepthWrite = true;"),
  "Water remains the explicitly transparent, non-depth-writing world surface.");
const tunnelNeonAt = mainSource.indexOf("const tunnelNeonMesh = createCombinedPropMesh(");
assert.ok(tunnelNeonAt >= 0, "Tunnel neon arches must be rendered as their own mesh.");
const tunnelNeonBlock = mainSource.slice(tunnelNeonAt, tunnelNeonAt + 650);
assert.ok(tunnelNeonBlock.includes("tunnelGeometry.neonGeometry")
  && tunnelNeonBlock.includes("glowColor: [0.08, 0.82, 1.28]"),
  "Tunnel neon must use its dedicated arch geometry and explicit cyan glow colour.");
assert.ok(!tunnelNeonBlock.includes("addExcludedMesh"),
  "The dedicated neon mesh must remain in the glow pass.");
assert.ok(mainSource.includes("if (payload?.tunnelNeonMesh) payload.tunnelNeonMesh.dispose();"),
  "Streamed tunnel neon meshes must be disposed together with their chunk.");
const tunnelMeshAt = mainSource.indexOf("const tunnelMesh = createCombinedPropMesh(");
assert.ok(tunnelMeshAt >= 0, "Tunnel render mesh creation must be present.");
const tunnelMeshBlock = mainSource.slice(tunnelMeshAt, tunnelMeshAt + 650);
assert.match(tunnelMeshBlock, /\{\s*neonize:\s*false\s*\}/,
  "Tunnel lining colors must not be brightened by the global neon palette pass.");
assert.match(tunnelMeshBlock, /environmentNeonGlow\.addExcludedMesh\(tunnelMesh\)/,
  "Tunnel lining must be excluded from the global neon glow wash.");
const tunnelSource = await readFile(new URL("../engine-lab/src/TunnelNetwork.mjs", import.meta.url), "utf8");
assert.match(tunnelSource, /TUNNEL_PORTAL_RADIUS = 15\.2/,
  "The outer portal face must span the terrain aperture rather than leaving a transparent perimeter slit.");
assert.match(tunnelSource, /sample\.cover \?\? TUNNEL_CLEAR_HEIGHT \+ 1\) \+ 0\.08/,
  "The portal outer arch must overlap the natural roof slightly to close the top seam.");
assert.ok(tunnelSource.includes("tunnelArchInset(a, 0.28, 16)")
  && tunnelSource.includes("tunnelArchInset(a, 0.50, 16)"),
  "Transverse neon arches must be offset inside the tunnel lining, not embedded in rock.");
assert.ok(tunnelSource.includes("tunnelArchPointAtLateral(a, side * 7.6, 0.24, 48)"),
  "Longitudinal neon guide rails must follow the actual inner arch profile.");

console.log("TUNNEL HEIGHT / DARK LINING PASS", JSON.stringify({
  tunnelCount: tunnels.length,
  minPortalCover: Math.min(...tunnels.flatMap((tunnel) => [tunnel.start.cover, tunnel.end.cover])),
  requiredPortalCover: TUNNEL_PORTAL_MIN_COVER,
  minimumHeadroom: Math.min(...tunnels.flatMap((tunnel) => tunnel.borePath.map((sample) => sample.boreHeadroom))),
  liningPanelCount: geometry.liningPanelCount,
  portalOuterRadius: TUNNEL_PORTAL_RADIUS,
  darkBasaltColor: true,
  neonExcluded: true
}));
