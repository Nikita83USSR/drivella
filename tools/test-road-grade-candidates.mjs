import assert from "node:assert/strict";
import { generateMainRoadSamples } from "../engine-lab/src/RoadNetwork.mjs";
import { detectTunnelSegments, isTunnelSampleIndex } from "../engine-lab/src/TunnelNetwork.mjs";
import { getMainRoadElevationStats } from "../engine-lab/src/TerrainField.mjs";

const samples = generateMainRoadSamples();
const tunnels = detectTunnelSegments(samples);
const candidates = [];

for (let index = 0; index < samples.length; index += 1) {
  if (isTunnelSampleIndex(index, tunnels, samples.length)) continue;
  const previous = samples[(index - 1 + samples.length) % samples.length];
  const current = samples[index];
  const next = samples[(index + 1) % samples.length];
  if (Math.hypot(current.x, current.z) < 32) continue;
  if (Math.abs(current.bank ?? 0) > 0.08) continue;

  const horizontalDistance = Math.hypot(next.x - previous.x, next.z - previous.z);
  if (horizontalDistance < 0.001) continue;
  const signedGrade = (next.y - previous.y) / horizontalDistance;

  candidates.push({
    index,
    x: Number(current.x.toFixed(2)),
    z: Number(current.z.toFixed(2)),
    y: Number(current.y.toFixed(2)),
    signedGrade: Number(signedGrade.toFixed(4)),
    bank: Number((current.bank ?? 0).toFixed(4))
  });
}

const uphill = candidates.filter(item => item.signedGrade > 0).sort((a, b) => b.signedGrade - a.signedGrade)[0] ?? null;
const downhill = candidates.filter(item => item.signedGrade < 0).sort((a, b) => a.signedGrade - b.signedGrade)[0] ?? null;

assert.ok(uphill && uphill.signedGrade >= 0.035,
  "The route needs a non-tunnel uphill segment with at least 3.5% grade for the vehicle hill test.");
assert.ok(downhill && downhill.signedGrade <= -0.035,
  "The route needs a non-tunnel downhill segment with at least 3.5% grade for the vehicle hill test.");

console.log("GRADE ROAD CANDIDATES PASS", JSON.stringify({
  sampleCount: samples.length,
  tunnelCount: tunnels.length,
  elevation: getMainRoadElevationStats(),
  candidatesOutsideStartApron: candidates.length,
  uphill,
  downhill,
  strongestUphill: candidates.filter(item => item.signedGrade > 0)
    .sort((a, b) => b.signedGrade - a.signedGrade).slice(0, 5),
  strongestDownhill: candidates.filter(item => item.signedGrade < 0)
    .sort((a, b) => a.signedGrade - b.signedGrade).slice(0, 5)
}));
