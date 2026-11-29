import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { generateMainRoadSamples } from "../engine-lab/src/RoadNetwork.mjs";
import {
  buildTunnelChunkGeometry,
  detectTunnelSegments,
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
const tunnelMeshAt = mainSource.indexOf("const tunnelMesh = createCombinedPropMesh(");
assert.ok(tunnelMeshAt >= 0, "Tunnel render mesh creation must be present.");
const tunnelMeshBlock = mainSource.slice(tunnelMeshAt, tunnelMeshAt + 650);
assert.match(tunnelMeshBlock, /\{\s*neonize:\s*false\s*\}/,
  "Tunnel lining colors must not be brightened by the global neon palette pass.");
assert.match(tunnelMeshBlock, /environmentNeonGlow\.addExcludedMesh\(tunnelMesh\)/,
  "Tunnel lining must be excluded from the global neon glow wash.");

console.log("TUNNEL HEIGHT / DARK LINING PASS", JSON.stringify({
  tunnelCount: tunnels.length,
  minPortalCover: Math.min(...tunnels.flatMap((tunnel) => [tunnel.start.cover, tunnel.end.cover])),
  requiredPortalCover: TUNNEL_PORTAL_MIN_COVER,
  minimumHeadroom: Math.min(...tunnels.flatMap((tunnel) => tunnel.borePath.map((sample) => sample.boreHeadroom))),
  liningPanelCount: geometry.liningPanelCount,
  darkBasaltColor: true,
  neonExcluded: true
}));
