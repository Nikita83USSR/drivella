import assert from "node:assert/strict";
import { getMainRoadElevationStats } from "../engine-lab/src/TerrainField.mjs";
import { generateMainRoadSamples, getRoadStats } from "../engine-lab/src/RoadNetwork.mjs";
import { ROAD_PROFILE_MAX_GRADE } from "../engine-lab/src/WorldLayout.mjs";

const profile = getMainRoadElevationStats();
const samples = generateMainRoadSamples();
const road = getRoadStats(samples);
const spacings = samples.map((sample, index) => {
  const next = samples[(index + 1) % samples.length];
  return Math.hypot(next.x - sample.x, next.z - sample.z);
});
const maxMeshSpacing = Math.max(...spacings);

assert.ok(profile.sampleCount > 300, "The closed route elevation profile must contain its expected control samples.");
assert.ok(Number.isFinite(profile.maxInterpolatedGrade)
  && profile.maxInterpolatedGrade <= ROAD_PROFILE_MAX_GRADE * 1.25 + 1e-6,
  "The monotone cubic elevation interpolation must remain inside a controlled grade envelope.");
assert.ok(Number.isFinite(profile.maxGradeStep),
  "The road profile must expose a finite adjacent grade-change diagnostic.");
assert.ok(samples.length >= profile.sampleCount * 1.8,
  "The physical road mesh must use roughly twice the horizontal sample density of the elevation control profile.");
assert.ok(maxMeshSpacing <= 1.61,
  "Road cross-sections must be no more than 1.61 m apart to soften triangle-normal changes.");
assert.ok(road.length > 1000 && Number.isFinite(road.maxGrade),
  "The denser road mesh must remain a valid continuous closed route.");
assert.ok(road.maxGrade <= ROAD_PROFILE_MAX_GRADE * 1.25 + 1e-6,
  "The denser physical road triangles must not introduce abrupt over-grade segments.");

console.log("SMOOTH ROAD PROFILE PASS", JSON.stringify({
  profileSamples: profile.sampleCount,
  roadMeshSamples: samples.length,
  sampleRatio: Number((samples.length / profile.sampleCount).toFixed(3)),
  maxMeshSpacing: Number(maxMeshSpacing.toFixed(3)),
  maxDiscreteGrade: Number(profile.maxGrade.toFixed(4)),
  maxInterpolatedGrade: Number(profile.maxInterpolatedGrade.toFixed(4)),
  maxGradeStep: Number(profile.maxGradeStep.toFixed(4)),
  roadLength: Number(road.length.toFixed(2)),
  roadMaxGrade: Number(road.maxGrade.toFixed(4))
}));
