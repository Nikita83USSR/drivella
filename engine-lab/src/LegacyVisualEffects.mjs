import {
  Color3,
  Color4,
  DefaultRenderingPipeline,
  Effect,
  Engine,
  Matrix,
  ShaderStore,
  MaterialPluginBase,
  ShaderLanguage,
  DynamicTexture,
  LensFlare,
  LensFlareSystem,
  Mesh,
  MeshBuilder,
  PointLight,
  PostProcess,
  RenderTargetTexture,
  Scene,
  ShadowGenerator,
  ShaderMaterial,
  Sprite,
  SpriteManager,
  SSAORenderingPipeline,
  SSRRenderingPipeline,
  SpotLight,
  StandardMaterial,
  Texture,
  Vector2,
  Vector3,
  VolumetricLightScatteringPostProcess
} from "@babylonjs/core";
import { Constants } from "@babylonjs/core/Engines/constants.js";
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

// DRIVELLA's original toon renderer did not enumerate model edges. It rendered
// the whole vehicle to a normal/depth mask, then detected discontinuities in
// screen space. Keep the two shaders shared by WebGL and WebGPU so every car
// part, including new parts and moving lamp covers, participates automatically.
const vehicleInkShaderName = "drivellaVehicleInkMask";
const vehicleInkVertexGLSL = `
attribute vec3 position;
attribute vec3 normal;
uniform mat4 world;
uniform mat4 view;
uniform mat4 viewProjection;
uniform float depthReference;
varying vec3 vVehicleInkNormal;
varying float vVehicleInkDepth;
void main(void) {
  vec4 worldPosition = world * vec4(position, 1.0);
  vec4 viewPosition = view * worldPosition;
  vVehicleInkNormal = normalize(mat3(view * world) * normal);
  vVehicleInkDepth = clamp(0.5 + (length(viewPosition.xyz) - depthReference) / 24.0, 0.0, 1.0);
  gl_Position = viewProjection * worldPosition;
}`;

const vehicleInkFragmentGLSL = `
precision highp float;
varying vec3 vVehicleInkNormal;
varying float vVehicleInkDepth;
uniform float coverageOnly;
void main(void) {
  if (coverageOnly > 0.5) {
    gl_FragColor = vec4(1.0);
    return;
  }
  vec3 normal = normalize(vVehicleInkNormal) * 0.5 + 0.5;
  gl_FragColor = vec4(normal, 0.25 + 0.75 * vVehicleInkDepth);
}`;

const vehicleInkVertexWGSL = `
attribute position: vec3f;
attribute normal: vec3f;
uniform world: mat4x4f;
uniform view: mat4x4f;
uniform viewProjection: mat4x4f;
uniform depthReference: f32;
varying vVehicleInkNormal: vec3f;
varying vVehicleInkDepth: f32;
@vertex
fn main(input: VertexInputs) -> FragmentInputs {
  let worldPosition = uniforms.world * vec4f(vertexInputs.position, 1.0);
  let viewPosition = uniforms.view * worldPosition;
  vertexOutputs.vVehicleInkNormal = normalize((uniforms.view * uniforms.world * vec4f(vertexInputs.normal, 0.0)).xyz);
  vertexOutputs.vVehicleInkDepth = clamp(0.5 + (length(viewPosition.xyz) - uniforms.depthReference) / 24.0, 0.0, 1.0);
  vertexOutputs.position = uniforms.viewProjection * worldPosition;
}
`;

const vehicleInkFragmentWGSL = `
varying vVehicleInkNormal: vec3f;
varying vVehicleInkDepth: f32;
uniform coverageOnly: f32;
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  if (uniforms.coverageOnly > 0.5) {
    fragmentOutputs.color = vec4f(1.0);
    return;
  }
  let normal = normalize(fragmentInputs.vVehicleInkNormal) * 0.5 + vec3f(0.5);
  fragmentOutputs.color = vec4f(normal, 0.25 + 0.75 * fragmentInputs.vVehicleInkDepth);
}
`;

const vehicleInkPostProcessName = "drivellaVehicleInk";
const vehicleInkPostProcessGLSL = `
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform sampler2D vehicleInkSampler;
uniform sampler2D vehicleInkCoverageSampler;
uniform vec2 texelSize;
uniform float outlineStrength;

float vehicleInkSampleEdge(vec2 uv, vec3 centerNormal, float centerDepth) {
  vec4 sampleValue = texture2D(vehicleInkSampler, uv);
  if (sampleValue.a < 0.12) return 1.0;
  vec3 neighbourNormal = normalize(sampleValue.rgb * 2.0 - 1.0);
  float neighbourDepth = clamp((sampleValue.a - 0.25) / 0.75, 0.0, 1.0);
  float normalDelta = 1.0 - clamp(abs(dot(centerNormal, neighbourNormal)), 0.0, 1.0);
  float depthDelta = abs(centerDepth - neighbourDepth);
  float normalEdge = smoothstep(0.022, 0.18, normalDelta);
  float depthEdge = smoothstep(0.006, 0.030, depthDelta);
  return max(normalEdge, depthEdge);
}

void main(void) {
  vec4 sceneColor = texture2D(textureSampler, vUV);
  vec4 center = texture2D(vehicleInkSampler, vUV);
  float edge = 0.0;
  float centerCoverage = texture2D(vehicleInkCoverageSampler, vUV).a;

  if (center.a >= 0.12 && outlineStrength > 0.001) {
    vec3 centerNormal = normalize(center.rgb * 2.0 - 1.0);
    float centerDepth = clamp((center.a - 0.25) / 0.75, 0.0, 1.0);

    // Keep normal/depth samples discrete. Silhouette AA comes from its own
    // MSAA coverage texture, so adjacent facets are never averaged together.
    vec2 sampleOffset = texelSize * 0.92;
    edge = max(edge, vehicleInkSampleEdge(vUV + vec2(sampleOffset.x, 0.0), centerNormal, centerDepth));
    edge = max(edge, vehicleInkSampleEdge(vUV - vec2(sampleOffset.x, 0.0), centerNormal, centerDepth));
    edge = max(edge, vehicleInkSampleEdge(vUV + vec2(0.0, sampleOffset.y), centerNormal, centerDepth));
    edge = max(edge, vehicleInkSampleEdge(vUV - vec2(0.0, sampleOffset.y), centerNormal, centerDepth));
    edge = max(edge, vehicleInkSampleEdge(vUV + sampleOffset, centerNormal, centerDepth));
    edge = max(edge, vehicleInkSampleEdge(vUV - sampleOffset, centerNormal, centerDepth));
    edge = max(edge, vehicleInkSampleEdge(vUV + vec2(sampleOffset.x, -sampleOffset.y), centerNormal, centerDepth));
    edge = max(edge, vehicleInkSampleEdge(vUV + vec2(-sampleOffset.x, sampleOffset.y), centerNormal, centerDepth));

    vec2 detailOffset = texelSize * 1.28;
    edge = max(edge, vehicleInkSampleEdge(vUV + vec2(detailOffset.x, 0.0), centerNormal, centerDepth) * 0.56);
    edge = max(edge, vehicleInkSampleEdge(vUV - vec2(detailOffset.x, 0.0), centerNormal, centerDepth) * 0.56);
    edge = max(edge, vehicleInkSampleEdge(vUV + vec2(0.0, detailOffset.y), centerNormal, centerDepth) * 0.56);
    edge = max(edge, vehicleInkSampleEdge(vUV - vec2(0.0, detailOffset.y), centerNormal, centerDepth) * 0.56);
  }

  float derivativeWidth = clamp((abs(dFdx(edge)) + abs(dFdy(edge))) * 0.58, 0.025, 0.18);
  float ink = smoothstep(0.34 - derivativeWidth, 0.34 + derivativeWidth, edge);
  float inkAlpha = clamp(ink * centerCoverage * outlineStrength * 0.84, 0.0, 0.84);
  vec3 inkColor = vec3(0.004, 0.005, 0.008);
  gl_FragColor = vec4(mix(sceneColor.rgb, inkColor, inkAlpha), sceneColor.a);
}
`;

const vehicleInkPostProcessWGSL = `
varying vUV: vec2f;
var textureSamplerSampler: sampler;
var textureSampler: texture_2d<f32>;
var vehicleInkSamplerSampler: sampler;
var vehicleInkSampler: texture_2d<f32>;
var vehicleInkCoverageSamplerSampler: sampler;
var vehicleInkCoverageSampler: texture_2d<f32>;
uniform texelSize: vec2f;
uniform outlineStrength: f32;

fn vehicleInkSampleEdge(uv: vec2f, centerNormal: vec3f, centerDepth: f32) -> f32 {
  let sampleValue = textureSampleLevel(vehicleInkSampler, vehicleInkSamplerSampler, uv, 0.0);
  if (sampleValue.a < 0.12) {
    return 1.0;
  }
  let neighbourNormal = normalize(sampleValue.rgb * 2.0 - vec3f(1.0));
  let neighbourDepth = clamp((sampleValue.a - 0.25) / 0.75, 0.0, 1.0);
  let depthDelta = abs(centerDepth - neighbourDepth);
  let normalDelta = 1.0 - clamp(abs(dot(centerNormal, neighbourNormal)), 0.0, 1.0);
  let normalEdge = smoothstep(0.022, 0.18, normalDelta);
  let depthEdge = smoothstep(0.006, 0.030, depthDelta);
  return max(normalEdge, depthEdge);
}

@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  let sceneColor = textureSample(textureSampler, textureSamplerSampler, fragmentInputs.vUV);
  let center = textureSampleLevel(vehicleInkSampler, vehicleInkSamplerSampler, fragmentInputs.vUV, 0.0);
  let coverage = textureSampleLevel(vehicleInkCoverageSampler, vehicleInkCoverageSamplerSampler, fragmentInputs.vUV, 0.0).a;
  var edge = 0.0;

  if (center.a >= 0.12 && uniforms.outlineStrength > 0.001) {
    let centerNormal = normalize(center.rgb * 2.0 - vec3f(1.0));
    let centerDepth = clamp((center.a - 0.25) / 0.75, 0.0, 1.0);
    let sampleOffset = uniforms.texelSize * 0.92;
    edge = max(edge, vehicleInkSampleEdge(fragmentInputs.vUV + vec2f(sampleOffset.x, 0.0), centerNormal, centerDepth));
    edge = max(edge, vehicleInkSampleEdge(fragmentInputs.vUV - vec2f(sampleOffset.x, 0.0), centerNormal, centerDepth));
    edge = max(edge, vehicleInkSampleEdge(fragmentInputs.vUV + vec2f(0.0, sampleOffset.y), centerNormal, centerDepth));
    edge = max(edge, vehicleInkSampleEdge(fragmentInputs.vUV - vec2f(0.0, sampleOffset.y), centerNormal, centerDepth));
    edge = max(edge, vehicleInkSampleEdge(fragmentInputs.vUV + sampleOffset, centerNormal, centerDepth));
    edge = max(edge, vehicleInkSampleEdge(fragmentInputs.vUV - sampleOffset, centerNormal, centerDepth));
    edge = max(edge, vehicleInkSampleEdge(fragmentInputs.vUV + vec2f(sampleOffset.x, -sampleOffset.y), centerNormal, centerDepth));
    edge = max(edge, vehicleInkSampleEdge(fragmentInputs.vUV + vec2f(-sampleOffset.x, sampleOffset.y), centerNormal, centerDepth));

    let detailOffset = uniforms.texelSize * 1.28;
    edge = max(edge, vehicleInkSampleEdge(fragmentInputs.vUV + vec2f(detailOffset.x, 0.0), centerNormal, centerDepth) * 0.56);
    edge = max(edge, vehicleInkSampleEdge(fragmentInputs.vUV - vec2f(detailOffset.x, 0.0), centerNormal, centerDepth) * 0.56);
    edge = max(edge, vehicleInkSampleEdge(fragmentInputs.vUV + vec2f(0.0, detailOffset.y), centerNormal, centerDepth) * 0.56);
    edge = max(edge, vehicleInkSampleEdge(fragmentInputs.vUV - vec2f(0.0, detailOffset.y), centerNormal, centerDepth) * 0.56);
  }

  let derivativeWidth = clamp((abs(dpdx(edge)) + abs(dpdy(edge))) * 0.58, 0.025, 0.18);
  let ink = smoothstep(0.34 - derivativeWidth, 0.34 + derivativeWidth, edge);
  let inkAlpha = clamp(ink * coverage * uniforms.outlineStrength * 0.84, 0.0, 0.84);
  let inkColor = vec3f(0.004, 0.005, 0.008);
  fragmentOutputs.color = vec4f(mix(sceneColor.rgb, inkColor, inkAlpha), sceneColor.a);
}
`;

class RoadHeadlightMaterialPlugin extends MaterialPluginBase {
  constructor(material, getState) {
    super(material, "DrivellaRoadHeadlights", 150, { DRIVELLA_ROAD_HEADLIGHTS: false });
    this.getState = getState;
    this.bindCount = 0;
    this.lastBound = { intensity: 0, directionY: 0 };
    this._enable(true);
  }

  getClassName() {
    return "RoadHeadlightMaterialPlugin";
  }

  isCompatible(shaderLanguage) {
    return shaderLanguage === ShaderLanguage.GLSL || shaderLanguage === ShaderLanguage.WGSL;
  }

  prepareDefines(defines) {
    defines.DRIVELLA_ROAD_HEADLIGHTS = true;
  }

  getUniforms(shaderLanguage) {
    const ubo = [
      { name: "drivellaRoadHeadlightPositionL", size: 3, type: "vec3" },
      { name: "drivellaRoadHeadlightPositionR", size: 3, type: "vec3" },
      { name: "drivellaRoadHeadlightDirection", size: 3, type: "vec3" },
      { name: "drivellaRoadHeadlightIntensity", size: 1, type: "float" }
    ];
    // WGSL exposes plugin UBO values through its generated uniforms struct;
    // GLSL also needs explicit uniform declarations for non-UBO fallbacks.
    if (shaderLanguage === ShaderLanguage.WGSL) return { ubo };
    return {
      ubo,
      fragment: `
#ifdef DRIVELLA_ROAD_HEADLIGHTS
uniform vec3 drivellaRoadHeadlightPositionL;
uniform vec3 drivellaRoadHeadlightPositionR;
uniform vec3 drivellaRoadHeadlightDirection;
uniform float drivellaRoadHeadlightIntensity;
#endif
`
    };
  }

  bindForSubMesh(uniformBuffer) {
    const state = this.getState?.() ?? {};
    const positionL = state.positionL ?? Vector3.Zero();
    const positionR = state.positionR ?? Vector3.Zero();
    const direction = state.direction ?? new Vector3(0, 0, 1);
    const intensity = Math.max(0, Number(state.intensity) || 0);
    uniformBuffer.updateVector3("drivellaRoadHeadlightPositionL", positionL);
    uniformBuffer.updateVector3("drivellaRoadHeadlightPositionR", positionR);
    uniformBuffer.updateVector3("drivellaRoadHeadlightDirection", direction);
    uniformBuffer.updateFloat("drivellaRoadHeadlightIntensity", intensity);
    this.bindCount += 1;
    this.lastBound = {
      intensity,
      directionY: Number(direction.y.toFixed(4)),
      positionL: positionL.clone(),
      positionR: positionR.clone()
    };
  }

  getCustomCode(shaderType, shaderLanguage) {
    if (shaderType !== "fragment") return null;
    this.lastShaderLanguage = shaderLanguage;

    if (shaderLanguage === ShaderLanguage.WGSL) {
      return {
        CUSTOM_FRAGMENT_DEFINITIONS: `
fn drivellaRoadHeadlightEnergy(
  surfacePosition: vec3f,
  surfaceNormal: vec3f,
  lampPositionL: vec3f,
  lampPositionR: vec3f,
  beamDirectionInput: vec3f,
  roadLightIntensity: f32
) -> f32 {
  if (roadLightIntensity <= 0.001) {
    return 0.0;
  }
  let beamDirection = normalize(beamDirectionInput);
  let deltaL = lampPositionL - surfacePosition;
  let deltaR = lampPositionR - surfacePosition;
  let distSqL = dot(deltaL, deltaL);
  let distSqR = dot(deltaR, deltaR);
  var energy = 0.0;
  if (distSqL < 10000.0) {
    let distL = sqrt(max(distSqL, 0.000001));
    let toL = deltaL / max(distL, 0.001);
    let coneL = smoothstep(0.90, 0.985, dot(beamDirection, -toL));
    let rangeL = 1.0 - smoothstep(48.0, 82.0, distL);
    let attenuationL = 1.0 / (1.0 + distSqL * 0.0012);
    let diffuseL = clamp(max(dot(normalize(surfaceNormal), toL), 0.0) * 2.5, 0.0, 1.0);
    energy += coneL * rangeL * attenuationL * diffuseL;
  }
  if (distSqR < 10000.0) {
    let distR = sqrt(max(distSqR, 0.000001));
    let toR = deltaR / max(distR, 0.001);
    let coneR = smoothstep(0.90, 0.985, dot(beamDirection, -toR));
    let rangeR = 1.0 - smoothstep(48.0, 82.0, distR);
    let attenuationR = 1.0 / (1.0 + distSqR * 0.0012);
    let diffuseR = clamp(max(dot(normalize(surfaceNormal), toR), 0.0) * 2.5, 0.0, 1.0);
    energy += coneR * rangeR * attenuationR * diffuseR;
  }
  return energy * roadLightIntensity;
}
`,
        CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR: `
color = vec4f(
  color.rgb + vec3f(0.36, 0.62, 1.0) * clamp(drivellaRoadHeadlightEnergy(
    fragmentInputs.vPositionW,
    normalW,
    uniforms.drivellaRoadHeadlightPositionL,
    uniforms.drivellaRoadHeadlightPositionR,
    uniforms.drivellaRoadHeadlightDirection,
    uniforms.drivellaRoadHeadlightIntensity
  ) * 0.18, 0.0, 0.48),
  color.a
);
`
      };
    }

    if (shaderLanguage !== ShaderLanguage.GLSL) return null;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: `
#ifdef DRIVELLA_ROAD_HEADLIGHTS
float drivellaRoadHeadlightEnergy(vec3 surfaceNormal) {
  if (drivellaRoadHeadlightIntensity <= 0.001) return 0.0;
  vec3 beamDirection = normalize(drivellaRoadHeadlightDirection);
  vec3 deltaL = drivellaRoadHeadlightPositionL - vPositionW;
  vec3 deltaR = drivellaRoadHeadlightPositionR - vPositionW;
  float distSqL = dot(deltaL, deltaL);
  float distSqR = dot(deltaR, deltaR);
  float energy = 0.0;
  if (distSqL < 10000.0) {
    float distL = sqrt(max(distSqL, 0.000001));
    vec3 toL = deltaL / max(distL, 0.001);
    float coneL = smoothstep(0.90, 0.985, dot(beamDirection, -toL));
    float rangeL = 1.0 - smoothstep(48.0, 82.0, distL);
    float attenuationL = 1.0 / (1.0 + distSqL * 0.0012);
    float diffuseL = clamp(max(dot(normalize(surfaceNormal), toL), 0.0) * 2.5, 0.0, 1.0);
    energy += coneL * rangeL * attenuationL * diffuseL;
  }
  if (distSqR < 10000.0) {
    float distR = sqrt(max(distSqR, 0.000001));
    vec3 toR = deltaR / max(distR, 0.001);
    float coneR = smoothstep(0.90, 0.985, dot(beamDirection, -toR));
    float rangeR = 1.0 - smoothstep(48.0, 82.0, distR);
    float attenuationR = 1.0 / (1.0 + distR * distR * 0.0012);
    float diffuseR = clamp(max(dot(normalize(surfaceNormal), toR), 0.0) * 2.5, 0.0, 1.0);
    energy += coneR * rangeR * attenuationR * diffuseR;
  }
  return energy * drivellaRoadHeadlightIntensity;
}
#endif
`,
      CUSTOM_FRAGMENT_BEFORE_FOG: `
#ifdef DRIVELLA_ROAD_HEADLIGHTS
color.rgb += vec3(0.36, 0.62, 1.0) * clamp(drivellaRoadHeadlightEnergy(normalW) * 0.18, 0.0, 0.48);
#endif
`
    };
  }
}

function makeLensFlarePngUrl() {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable for lens flare texture");
  ctx.clearRect(0, 0, 256, 256);
  const flare = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  // Low-opacity radial texture for the sun only. Headlamp diffraction is a
  // separate additive pass, not an opaque pattern baked into a lens sprite.
  flare.addColorStop(0.000, "rgba(255,255,255,0.44)");
  flare.addColorStop(0.025, "rgba(255,249,239,0.30)");
  flare.addColorStop(0.080, "rgba(255,220,207,0.14)");
  flare.addColorStop(0.180, "rgba(255,166,177,0.045)");
  flare.addColorStop(0.340, "rgba(255,116,157,0.012)");
  flare.addColorStop(0.560, "rgba(130,92,190,0.003)");
  flare.addColorStop(1.000, "rgba(0,0,0,0)");
  ctx.fillStyle = flare;
  ctx.fillRect(0, 0, 256, 256);
  return canvas.toDataURL("image/png");
}

function makeHorizonSunTexture(scene) {
  const texture = new DynamicTexture(
    "drivella-horizon-sun-texture",
    { width: 1024, height: 1024 },
    scene,
    true,
    Texture.TRILINEAR_SAMPLINGMODE
  );
  texture.hasAlpha = true;
  const ctx = texture.getContext();
  const draw = (time = 0) => {
    const size = 1024;
    const center = 512;
    const radius = 292;
    ctx.clearRect(0, 0, size, size);

    const aura = ctx.createRadialGradient(center, center, radius * 0.36, center, center, 430);
    aura.addColorStop(0, "rgba(255,76,45,0.44)");
    aura.addColorStop(0.30, "rgba(255,54,70,0.26)");
    aura.addColorStop(0.66, "rgba(205,34,112,0.11)");
    aura.addColorStop(0.88, "rgba(120,20,88,0.035)");
    aura.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = aura;
    ctx.fillRect(0, 0, size, size);

    ctx.save();
    ctx.beginPath();
    ctx.arc(center, center, radius, 0, Math.PI * 2);
    ctx.clip();
    const disc = ctx.createLinearGradient(0, center - radius, 0, center + radius);
    disc.addColorStop(0, "#ff9957");
    disc.addColorStop(0.29, "#ff593d");
    disc.addColorStop(0.66, "#ef2f69");
    disc.addColorStop(1, "#a82b80");
    ctx.fillStyle = disc;
    ctx.fillRect(center - radius, center - radius, radius * 2, radius * 2);

    const slices = [
      [-0.66, 0.024], [-0.50, 0.027], [-0.35, 0.032],
      [-0.20, 0.041], [-0.04, 0.053], [0.13, 0.066],
      [0.32, 0.084], [0.54, 0.108], [0.78, 0.13]
    ];
    for (let index = 0; index < slices.length; index += 1) {
      const [offset, thickness] = slices[index];
      ctx.fillStyle = index < 3 ? "rgba(75,13,64,0.48)" : "rgba(42,10,57,0.65)";
      ctx.fillRect(center - radius - 4, center + radius * offset, radius * 2 + 8, radius * thickness);
    }
    ctx.fillStyle = "rgba(255,201,156,0.26)";
    ctx.fillRect(center - radius * 0.84, center + radius * 0.04, radius * 1.68, 3);
    ctx.fillRect(center - radius * 0.68, center + radius * 0.48, radius * 1.36, 3);

    const scanY = center - radius + ((time * 0.000055) % 1) * radius * 2;
    const scan = ctx.createLinearGradient(0, scanY - 12, 0, scanY + 12);
    scan.addColorStop(0, "rgba(255,220,180,0)");
    scan.addColorStop(0.5, "rgba(255,211,172,0.24)");
    scan.addColorStop(1, "rgba(255,220,180,0)");
    ctx.fillStyle = scan;
    ctx.fillRect(center - radius, scanY - 12, radius * 2, 24);
    ctx.restore();

    ctx.strokeStyle = "rgba(255,180,140,0.48)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(center, center, radius - 1, 0, Math.PI * 2);
    ctx.stroke();
    texture.update();
  };
  draw(0);
  return { texture, draw };
}

export class LegacyVisualEffects {
  constructor(scene, engine, camera, sunLight, { glowLayer = null, roadSamples = [], roadMaterial = null } = {}) {
    this.scene = scene;
    this.engine = engine;
    this.camera = camera;
    this.sunLight = sunLight;
    this.glowLayer = glowLayer;
    this.roadSamples = roadSamples;
    this.ready = true;
    this.errors = [];
    this.shadowReceivers = new Set();
    this.headlightsEnabled = false;
    this.headlightsDeployed = false;
    this.underglowEnabled = true;
    this.lensFlaresEnabled = true;
    this.outlinesEnabled = true;
    this.outlineMeshes = new Set();
    this.vehicleInkMeshes = [];
    this.vehicleInkRenderTarget = null;
    this.vehicleInkCoverageRenderTarget = null;
    this.vehicleInkMaterial = null;
    this.vehicleInkPostProcess = null;
    this.vehicleInkPostProcessAttached = false;
    this.vehicleInkShaderLanguage = null;
    this.vehicleInkOriginalMaterials = new Map();
    this.vehicleInkRenderPassCount = 0;
    this.vehicleInkCoveragePassCount = 0;
    this.vehicleInkDepthReference = 0;
    this.vehicleInkNormalDepthSamples = 1;
    this.vehicleInkMsaaSamples = 1;
    this.vehicleInkLinearSampling = false;
    this.vehicleInkMaterialsRestored = false;
    this.vehicleInkRestoreCount = 0;
    this.tailMaterial = null;
    this.sunEnabled = true;
    this.atmosphereEnabled = true;
    this.lastSunTextureUpdate = 0;
    this.vehicle = null;
    this.wheelShadows = new Map();
    this.headlampSpots = [];
    this.headlampSpotBySide = new Map();
    this.headlampGlowMeshes = [];
    this.headlampProjectorMeshes = new Map();
    this.tailLampMesh = null;
    this.lampFlareTexture = null;
    this.headlampFlareTexture = null;
    this.lampFlareMaterials = new Map();
    this.lampFlareObjects = [];
    this.lampFlareSpriteManager = null;
    this.lampDiffractionPostProcess = null;
    this.lampDiffractionShaderName = "drivellaLampDiffraction";
    this.lampDiffractionSourceCount = 0;
    this.lampDiffractionSourceTargetCount = 10;
    this.lampFlareSourceCount = 0;
    this.lampFlareTargetCount = 0;
    this.lampFlareSourceCounts = { headlamps: 0, fogLamps: 0, frontSignals: 0, rearSignals: 0, tailLamps: 0 };
    this.headlightRoadProbeEnergy = 0;
    this.headlightRoadProbeCounter = 0;
    this.headlightRoadProbeMeasurementCount = 0;
    this.headlightRoadProbeMaxForwardDot = -1;
    this.headlightRoadProbeNearestDistance = null;
    this.headlightRoadProbeCandidateCount = 0;
    this.headlightRoadPower = 0;
    this.headlightRoadPlugin = null;
    this.headlightRoadBindObserver = null;
    this.headlightRoadObservableBindCount = 0;
    this.lastShaderLanguage = null;
    this.headlightRoadMaterial = roadMaterial ?? null;
    if (roadMaterial) {
      try {
        this.headlightRoadPlugin = new RoadHeadlightMaterialPlugin(roadMaterial, () => this.getRoadHeadlightUniforms());
        // StandardMaterial calls onBindObservable for each road submesh after
        // binding its UBO. Some frozen/unchanged-material paths skip the plugin
        // bind callback, so upload our live UBO values here before ubo.update().
        this.headlightRoadBindObserver = roadMaterial.onBindObservable.add(() => {
          const uniformBuffer = roadMaterial._uniformBuffer;
          if (!uniformBuffer || !this.headlightRoadPlugin) return;
          this.headlightRoadPlugin.bindForSubMesh(uniformBuffer);
          this.headlightRoadObservableBindCount += 1;
        });
      } catch (error) {
        this.recordError("road headlight material plugin", error);
      }
    }
    this.underbodyLights = [];
    this.trackLights = [];
    this.pipeline = null;
    this.ssao = null;
    this.ssaoAttached = false;
    this.ssr = null;
    this.vls = null;
    this.sunMesh = null;
    this.sunMaterial = null;
    this.sunTexture = null;
    this.sunTextureDraw = null;
    this.shadowGenerator = null;
    this.sunFlareSystem = null;
    this.lensFlareSystems = [];
    this.flareTextureUrl = null;
    this.flareTextureKind = "unavailable";
    this.vlsAttached = false;

    this.createAtmosphere();
    this.createHorizonSun();
    this.createShadowSystem();
    this.createPostProcessing();
    this.createSunRays();
    this.createLensFlares();
    this.createLampFlareAssets();
    this.createVehicleInkPass();
    // Babylon's SpriteManager selects its native WGSL shader set when the
    // active engine is WebGPU. The lamp diffraction is rendered by these
    // camera-facing sprites, not a custom StandardMaterial or post-process.
    this.createTrackLights();
    this.scene.onNewMeshAddedObservable.add((mesh) => this.registerShadowReceiver(mesh));
    this.scene.onMeshRemovedObservable.add((mesh) => {
      if (!this.shadowReceivers.delete(mesh)) return;
      this.shadowGenerator?.removeShadowCaster(mesh);
    });
    this.scene.meshes.slice().forEach((mesh) => this.registerShadowReceiver(mesh));
    this.ready = true;
  }

  recordError(name, error) {
    const message = String(error?.message ?? error);
    this.errors.push(name + ": " + message);
    console.warn("DRIVELLA legacy FX " + name + " unavailable:", error);
  }

  createAtmosphere() {
    // Subtle night-blue aerial perspective: distant mountains and horizon
    // fade into the sky instead of ending at a hard geometry cutoff.
    this.scene.fogMode = Scene.FOGMODE_EXP2;
    this.scene.fogColor = new Color3(0.045, 0.055, 0.14);
    this.scene.fogDensity = 0.00112;
    this.scene.fogEnabled = true;
    this.atmosphereEnabled = true;
  }

  createHorizonSun() {
    try {
      const { texture, draw } = makeHorizonSunTexture(this.scene);
      this.sunTexture = texture;
      this.sunTextureDraw = draw;
      const mesh = MeshBuilder.CreatePlane("drivella-horizon-sunset-disc", { size: 680 }, this.scene);
      mesh.parent = this.camera;
      mesh.position.set(0, 38, 820);
      mesh.billboardMode = Mesh.BILLBOARDMODE_ALL;
      mesh.isPickable = false;
      mesh.isBlocker = false;
      mesh.alwaysSelectAsActiveMesh = true;
      mesh.renderingGroupId = 0;
      mesh.applyFog = false;
      mesh.metadata = { ...(mesh.metadata ?? {}), isFX: true, noShadowCaster: true };
      const material = new StandardMaterial("drivella-horizon-sunset-material", this.scene);
      material.disableLighting = true;
      material.fogEnabled = false;
      material.backFaceCulling = false;
      material.diffuseTexture = texture;
      material.opacityTexture = texture;
      material.emissiveTexture = texture;
      material.useAlphaFromDiffuseTexture = true;
      material.emissiveColor = new Color3(1, 0.88, 0.78);
      material.specularColor = Color3.Black();
      mesh.material = material;
      this.sunMesh = mesh;
      this.sunMaterial = material;
      this.sunEnabled = true;
      if (this.glowLayer) this.glowLayer.addExcludedMesh(mesh);
    } catch (error) {
      this.recordError("horizon sun", error);
    }
  }

  createShadowSystem() {
    if (!this.sunLight) return;
    try {
      this.sunLight.shadowEnabled = true;
      this.sunLight.shadowFrustumSize = 560;
      this.sunLight.shadowMinZ = 1;
      this.sunLight.shadowMaxZ = 1500;
      this.shadowGenerator = new ShadowGenerator(1536, this.sunLight);
      this.shadowGenerator.usePercentageCloserFiltering = true;
      this.shadowGenerator.filteringQuality = ShadowGenerator.QUALITY_MEDIUM;
      this.shadowGenerator.bias = 0.00045;
      this.shadowGenerator.normalBias = 0.018;
      this.shadowGenerator.setDarkness(0.38);
      this.shadowGenerator.getShadowMap().refreshRate = 1;
    } catch (error) {
      this.recordError("directional shadows", error);
      this.shadowGenerator = null;
    }
  }

  registerShadowReceiver(mesh) {
    if (!this.shadowGenerator || !mesh || mesh.isDisposed?.() || mesh.metadata?.noShadowCaster || mesh.metadata?.isFX) return;
    if (mesh.name.startsWith("terrain-grid-") || mesh.name.startsWith("axis-")) return;
    if (this.shadowReceivers.has(mesh)) return;
    try {
      mesh.receiveShadows = true;
      mesh.isBlocker = true;
      this.shadowGenerator.addShadowCaster(mesh, false);
      this.shadowReceivers.add(mesh);
    } catch (error) {
      this.recordError("shadow caster " + mesh.name, error);
    }
  }

  createPostProcessing() {
    try {
      this.pipeline = new DefaultRenderingPipeline("drivella-legacy-render-pipeline", true, this.scene, [this.camera]);
      // GlowLayer is the single always-on neon halo. Global bloom is optional
      // and starts off so the same neon pixels are not bloomed twice.
      this.pipeline.bloomEnabled = false;
      this.pipeline.bloomThreshold = 0.94;
      this.pipeline.bloomWeight = 0.11;
      this.pipeline.bloomKernel = 48;
      this.pipeline.bloomScale = 0.5;
      this.pipeline.fxaaEnabled = true;
      this.pipeline.imageProcessingEnabled = true;
    } catch (error) {
      this.recordError("scene bloom pipeline", error);
      try {
        this.pipeline = new DefaultRenderingPipeline("drivella-legacy-render-pipeline-fallback", false, this.scene, [this.camera]);
        this.pipeline.bloomEnabled = false;
        this.pipeline.bloomThreshold = 0.95;
        this.pipeline.bloomWeight = 0.10;
        this.pipeline.bloomKernel = 40;
        this.pipeline.bloomScale = 0.5;
        this.pipeline.fxaaEnabled = true;
      } catch (fallbackError) {
        this.recordError("scene bloom fallback", fallbackError);
      }
    }

    try {
      this.ssao = new SSAORenderingPipeline(
        "drivella-legacy-ssao",
        this.scene,
        { ssaoRatio: 0.55, combineRatio: 1.0 },
        [this.camera]
      );
      this.ssao.radius = 3.2;
      this.ssao.totalStrength = 0.82;
      this.ssao.expensiveBlur = false;
      this.ssaoAttached = true;
    } catch (error) {
      this.recordError("SSAO", error);
      this.ssao = null;
    }

    try {
      this.ssr = new SSRRenderingPipeline(
        "drivella-screen-space-reflections",
        this.scene,
        [this.camera],
        false
      );
      // SSR is optional and starts detached. On activation it uses one
      // ray-march pass: no roughness blur/combine passes or huge ray budget.
      this.ssr.isEnabled = false;
      this.ssr.strength = 0.42;
      this.ssr.reflectivityThreshold = 0.18;
      this.ssr.roughnessFactor = 0;
      this.ssr.maxDistance = 96;
      this.ssr.maxSteps = 14;
      this.ssr.step = 4;
      this.ssr.samples = 1;
      this.ssr.blurDispersionStrength = 0;
      this.ssr.reflectionSpecularFalloffExponent = 2;
      this.ssr.attenuateScreenBorders = true;
    } catch (error) {
      this.recordError("screen-space reflections", error);
      this.ssr = null;
    }
  }

  createSunRays() {
    if (!this.sunMesh) return;
    try {
      this.vls = new VolumetricLightScatteringPostProcess(
        "drivella-horizon-god-rays",
        { postProcessRatio: 1, passRatio: 0.25 },
        this.camera,
        this.sunMesh,
        72,
        Texture.BILINEAR_SAMPLINGMODE,
        this.engine,
        false
      );
      this.vls.invert = true;
      this.vls.exposure = 0.24;
      this.vls.decay = 0.965;
      this.vls.weight = 0.34;
      this.vls.density = 0.82;
      this.vlsAttached = true;
    } catch (error) {
      this.recordError("volumetric God Rays", error);
      this.vls = null;
    }
  }

  createLensFlares() {
    if (!this.sunMesh) return;
    try {
      this.flareTextureUrl = makeLensFlarePngUrl();
      this.flareTextureKind = "canvas-png";
      this.scene.lensFlaresEnabled = true;
      this.sunFlareSystem = new LensFlareSystem("drivella-horizon-lens-flares", this.sunMesh, this.scene);
      this.lensFlareSystems.push(this.sunFlareSystem);
      // Keep one restrained halo at the sun. The older ghost sprites
      // produced distracting screen streaks while orbiting the camera.
      new LensFlare(0.055, 0, new Color3(1, 0.72, 0.56), this.flareTextureUrl, this.sunFlareSystem);
    } catch (error) {
      this.recordError("lens flares", error);
      this.sunFlareSystem = null;
    }
  }

  createLampFlareAssets() {
    try {
      // Rebuild BUILD 183's exact diffraction profile as a single alpha map.
      // Every lamp uses this same eight-ray cross and soft radial aura; only
      // the per-source RGB tint changes. The world-space billboards remain
      // anchored to the real lenses, avoiding the old drifting overlay.
      const size = 256;
      const center = (size - 1) * 0.5;
      const radius = size / 4.5;
      const texture = new DynamicTexture(
        "drivella-vehicle-legacy-lamp-diffraction",
        { width: size, height: size },
        this.scene,
        true
      );
      texture.hasAlpha = true;
      texture.wrapU = Texture.CLAMP_ADDRESSMODE;
      texture.wrapV = Texture.CLAMP_ADDRESSMODE;
      const ctx = texture.getContext();
      ctx.clearRect(0, 0, size, size);

      const image = ctx.createImageData(size, size);
      const smoothstep = (edge0, edge1, value) => {
        const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
        return t * t * (3 - 2 * t);
      };
      const rayProfile = (px, py, dx, dy, lengthFactor, widthFactor) => {
        const along = Math.abs((px * dx + py * dy) / Math.max(lengthFactor, 0.001));
        const across = Math.abs(-px * dy + py * dx);
        const rayLength = 1 - smoothstep(0.48, 1, along);
        const rayWidth = 1 - smoothstep(widthFactor * 0.42, widthFactor * 1.35, across);
        return rayLength * rayWidth;
      };

      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          const px = (x - center) / radius;
          const py = (center - y) / radius;
          const distanceSquared = px * px + py * py;
          const core = 0.38 * Math.exp(-distanceSquared * 22);
          const inner = 0.13 * Math.exp(-distanceSquared * 5.2);
          const aura = 0.105 * Math.exp(-distanceSquared * 1.22);
          const rays =
            rayProfile(px, py, 1, 0, 2.25, 0.095) * 0.22 +
            rayProfile(px, py, 0, 1, 1.28, 0.078) * 0.19 +
            rayProfile(px, py, 0.7071068, 0.7071068, 0.92, 0.070) * 0.115 +
            rayProfile(px, py, -0.7071068, 0.7071068, 0.92, 0.070) * 0.115;
          const alpha = Math.max(0, Math.min(1, core + inner + aura + rays));
          const pixel = (y * size + x) * 4;
          image.data[pixel] = 255;
          image.data[pixel + 1] = 255;
          image.data[pixel + 2] = 255;
          image.data[pixel + 3] = Math.round(alpha * 255);
        }
      }

      ctx.putImageData(image, 0, 0);
      texture.update(false);
      this.lampFlareTexture = texture;
      // Keep the existing diagnostic field, but both names now reference the
      // same legacy optical profile instead of a different blue-only shape.
      this.headlampFlareTexture = texture;

      // SpriteManager has first-party GLSL and WGSL pipelines. On WebGPU its
      // SpriteRenderer asynchronously loads Babylon's native WGSL shaders,
      // avoiding the unsupported/fragile StandardMaterial billboard path.
      const spriteManager = new SpriteManager(
        "drivella-lamp-diffraction-sprites",
        "",
        10,
        size,
        this.scene
      );
      spriteManager.texture = texture;
      spriteManager.blendMode = Engine.ALPHA_ADD;
      spriteManager.disableDepthWrite = true;
      spriteManager.renderingGroupId = 2;
      spriteManager.fogEnabled = false;
      spriteManager.isPickable = false;
      this.lampFlareSpriteManager = spriteManager;
      this.lampDiffractionShaderLanguage = this.engine.isWebGPU ? "WGSL" : "GLSL";
    } catch (error) {
      this.recordError("vehicle lamp starburst assets", error);
      this.lampFlareTexture = null;
      this.headlampFlareTexture = null;
    }
  }

  createLampDiffractionPostProcess() {
    try {
      // Restore the original screen-space diffraction pass. It samples the
      // finished scene and draws the optical cross over it, while every source
      // position still comes from its real lamp mesh in world space.
      const sourceNames = [
        "headlampLeft", "headlampRight",
        "fogLampLeft", "fogLampRight",
        "frontSignalLeft", "frontSignalRight",
        "rearSignalLeft", "rearSignalRight",
        "tailLampLeft", "tailLampRight"
      ];
      const colorNames = sourceNames.map((name) => name + "Tint");
      const glslDiffractionShader = `
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform float screenAspect;
uniform float opticsEnabled;
${sourceNames.map((name) => "uniform vec4 " + name + ";").join("\n")}
${colorNames.map((name) => "uniform vec3 " + name + ";").join("\n")}

float rayProfile(vec2 p, vec2 direction, float lengthFactor, float widthFactor) {
  vec2 perpendicular = vec2(-direction.y, direction.x);
  float along = abs(dot(p, direction) / max(lengthFactor, 0.001));
  float across = abs(dot(p, perpendicular));
  float rayLength = 1.0 - smoothstep(0.48, 1.0, along);
  float rayWidth = 1.0 - smoothstep(widthFactor * 0.42, widthFactor * 1.35, across);
  return rayLength * rayWidth;
}

vec3 lampDiffraction(vec2 uv, vec4 source, vec3 tint) {
  if (source.w <= 0.001) return vec3(0.0);
  vec2 p = vec2((uv.x - source.x) * screenAspect, uv.y - source.y) / max(source.z, 0.0001);
  float d = length(p);
  float core = 0.38 * exp(-d * d * 22.0);
  float inner = 0.13 * exp(-d * d * 5.2);
  float aura = 0.105 * exp(-d * d * 1.22);
  // Original BUILD 183 eight-point star: long horizontal/vertical rays,
  // four short diagonal rays, a bright core and a soft radial aura.
  float rays = rayProfile(p, vec2(1.0, 0.0), 2.25, 0.095) * 0.22
             + rayProfile(p, vec2(0.0, 1.0), 1.28, 0.078) * 0.19
             + rayProfile(p, vec2(0.7071068, 0.7071068), 0.92, 0.070) * 0.115
             + rayProfile(p, vec2(-0.7071068, 0.7071068), 0.92, 0.070) * 0.115;
  return tint * (core + inner + aura + rays) * source.w;
}

void main(void) {
  vec4 sceneColor = texture2D(textureSampler, vUV);
  if (opticsEnabled < 0.5) {
    gl_FragColor = sceneColor;
    return;
  }
  vec3 flare =
      lampDiffraction(vUV, headlampLeft, headlampLeftTint)
    + lampDiffraction(vUV, headlampRight, headlampRightTint)
    + lampDiffraction(vUV, fogLampLeft, fogLampLeftTint)
    + lampDiffraction(vUV, fogLampRight, fogLampRightTint)
    + lampDiffraction(vUV, frontSignalLeft, frontSignalLeftTint)
    + lampDiffraction(vUV, frontSignalRight, frontSignalRightTint)
    + lampDiffraction(vUV, rearSignalLeft, rearSignalLeftTint)
    + lampDiffraction(vUV, rearSignalRight, rearSignalRightTint)
    + lampDiffraction(vUV, tailLampLeft, tailLampLeftTint)
    + lampDiffraction(vUV, tailLampRight, tailLampRightTint);
  gl_FragColor = vec4(sceneColor.rgb + flare, sceneColor.a);
}`;

      const wgslDiffractionShader = `
varying vUV: vec2f;
var textureSamplerSampler: sampler;
var textureSampler: texture_2d<f32>;
uniform screenAspect: f32;
uniform opticsEnabled: f32;
${sourceNames.map((name) => "uniform " + name + ": vec4f;").join("\n")}
${colorNames.map((name) => "uniform " + name + ": vec3f;").join("\n")}

fn rayProfile(p: vec2f, direction: vec2f, lengthFactor: f32, widthFactor: f32) -> f32 {
  let perpendicular = vec2f(-direction.y, direction.x);
  let along = abs(dot(p, direction) / max(lengthFactor, 0.001));
  let across = abs(dot(p, perpendicular));
  let rayLength = 1.0 - smoothstep(0.48, 1.0, along);
  let rayWidth = 1.0 - smoothstep(widthFactor * 0.42, widthFactor * 1.35, across);
  return rayLength * rayWidth;
}

fn lampDiffraction(uv: vec2f, source: vec4f, tint: vec3f) -> vec3f {
  if (source.w <= 0.001) {
    return vec3f(0.0, 0.0, 0.0);
  }
  let p = vec2f((uv.x - source.x) * uniforms.screenAspect, uv.y - source.y) / max(source.z, 0.0001);
  let d = length(p);
  let core = 0.38 * exp(-d * d * 22.0);
  let inner = 0.13 * exp(-d * d * 5.2);
  let aura = 0.105 * exp(-d * d * 1.22);
  let rays = rayProfile(p, vec2f(1.0, 0.0), 2.25, 0.095) * 0.22
           + rayProfile(p, vec2f(0.0, 1.0), 1.28, 0.078) * 0.19
           + rayProfile(p, vec2f(0.7071068, 0.7071068), 0.92, 0.070) * 0.115
           + rayProfile(p, vec2f(-0.7071068, 0.7071068), 0.92, 0.070) * 0.115;
  return tint * (core + inner + aura + rays) * source.w;
}

@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  let sceneColor = textureSample(textureSampler, textureSamplerSampler, input.vUV);
  var flare = vec3f(0.0, 0.0, 0.0);
  if (uniforms.opticsEnabled >= 0.5) {
    flare =
        lampDiffraction(input.vUV, uniforms.headlampLeft, uniforms.headlampLeftTint)
      + lampDiffraction(input.vUV, uniforms.headlampRight, uniforms.headlampRightTint)
      + lampDiffraction(input.vUV, uniforms.fogLampLeft, uniforms.fogLampLeftTint)
      + lampDiffraction(input.vUV, uniforms.fogLampRight, uniforms.fogLampRightTint)
      + lampDiffraction(input.vUV, uniforms.frontSignalLeft, uniforms.frontSignalLeftTint)
      + lampDiffraction(input.vUV, uniforms.frontSignalRight, uniforms.frontSignalRightTint)
      + lampDiffraction(input.vUV, uniforms.rearSignalLeft, uniforms.rearSignalLeftTint)
      + lampDiffraction(input.vUV, uniforms.rearSignalRight, uniforms.rearSignalRightTint)
      + lampDiffraction(input.vUV, uniforms.tailLampLeft, uniforms.tailLampLeftTint)
      + lampDiffraction(input.vUV, uniforms.tailLampRight, uniforms.tailLampRightTint);
  }
  fragmentOutputs.color = vec4f(sceneColor.rgb + flare, sceneColor.a);
}`;

      const useWebGPU = Boolean(this.engine.isWebGPU);
      const shaderLanguage = useWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL;
      if (useWebGPU) {
        ShaderStore.ShadersStoreWGSL[this.lampDiffractionShaderName + "PixelShader"] = wgslDiffractionShader;
      } else {
        Effect.ShadersStore[this.lampDiffractionShaderName + "PixelShader"] = glslDiffractionShader;
      }
      this.lampDiffractionShaderLanguage = useWebGPU ? "WGSL" : "GLSL";

      this.lampDiffractionPostProcess = new PostProcess(
        "drivella-screen-space-lamp-diffraction",
        this.lampDiffractionShaderName,
        [...sourceNames, ...colorNames, "screenAspect", "opticsEnabled"],
        [],
        1.0,
        this.camera,
        Texture.BILINEAR_SAMPLINGMODE,
        this.engine,
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        false,
        undefined,
        shaderLanguage
      );
      this.lampDiffractionPostProcess.onApply = (effect) => {
        const width = Math.max(1, this.engine.getRenderWidth(true));
        const height = Math.max(1, this.engine.getRenderHeight(true));
        effect.setFloat("screenAspect", width / height);
        // Lamp diffraction is rendered by world-space camera billboards at
        // the actual lens anchors. Keeping this screen pass compiled provides
        // the GLSL/WGSL diagnostics, but drawing it as well would create a
        // second, camera-space copy that can appear detached from the lamps.
        effect.setFloat("opticsEnabled", 0);

        const transform = this.camera.getTransformationMatrix();
        const viewport = this.camera.viewport.toGlobal(width, height);
        const sourceByName = new Map(this.lampFlareObjects.map((item) => [item.name, item]));
        const uniforms = [
          ["headlampLeft", "headlamp-left"],
          ["headlampRight", "headlamp-right"],
          ["fogLampLeft", "fog-left"],
          ["fogLampRight", "fog-right"],
          ["frontSignalLeft", "front-signal-left"],
          ["frontSignalRight", "front-signal-right"],
          ["rearSignalLeft", "rear-signal-left"],
          ["rearSignalRight", "rear-signal-right"],
          ["tailLampLeft", "tail-left"],
          ["tailLampRight", "tail-right"]
        ];

        let activeCount = 0;
        for (const [uniformName, sourceName] of uniforms) {
          const item = sourceByName.get(sourceName);
          const world = item?.worldPosition;
          const strength = this.lensFlaresEnabled ? Number(item?.intensity ?? 0) : 0;
          const tint = item?.flareColor ?? [1, 1, 1];
          if (!item || !world || strength <= 0.001) {
            effect.setFloat4(uniformName, 0, 0, 0.03, 0);
            effect.setFloat3(uniformName + "Tint", tint[0], tint[1], tint[2]);
            continue;
          }

          const worldPosition = new Vector3(world[0], world[1], world[2]);
          // Project world positions through Babylon's viewport conversion
          // instead of hand-mapping NDC. This keeps post-process UVs aligned
          // with the rendered scene on both WebGL and WebGPU, including the
          // viewport origin and the API-specific clip-space convention.
          const projected = Vector3.Project(worldPosition, Matrix.Identity(), transform, viewport);
          if (
            projected.z <= 0 || projected.z >= 1 ||
            projected.x < -width * 0.08 || projected.x > width * 1.08 ||
            projected.y < -height * 0.08 || projected.y > height * 1.08
          ) {
            item.projectedScreenPosition = null;
            effect.setFloat4(uniformName, 0, 0, 0.03, 0);
            effect.setFloat3(uniformName + "Tint", tint[0], tint[1], tint[2]);
            continue;
          }

          item.projectedScreenPosition = [
            Number((projected.x / width).toFixed(6)),
            Number((projected.y / height).toFixed(6)),
            Number(projected.z.toFixed(6))
          ];
          const radiusPixels = clamp(Number(item.renderRadiusPixels ?? item.radiusPixels ?? 18), 8, 48);
          effect.setFloat4(
            uniformName,
            projected.x / width,
            projected.y / height,
            radiusPixels / height,
            strength
          );
          effect.setFloat3(uniformName + "Tint", tint[0], tint[1], tint[2]);
          activeCount += 1;
        }
        this.lampDiffractionSourceCount = activeCount;
      };
    } catch (error) {
      this.recordError("screen-space lamp diffraction", error);
      this.lampDiffractionPostProcess = null;
    }
  }

  addLampFlare(name, sourceParent, localCenter, localNormal, kind, radiusPixels) {
    const isHeadlamp = name.startsWith("headlamp-");
    if (
      !sourceParent ||
      !this.lampFlareTexture ||
      !this.lampFlareSpriteManager ||
      (isHeadlamp && !this.headlampFlareTexture)
    ) return null;
    if (!this.lampFlareSpriteManager) return null;
    const sprite = new Sprite("drivella-lamp-star-" + name, this.lampFlareSpriteManager);
    sprite.position.copyFrom(Vector3.Zero());
    sprite.width = 1;
    sprite.height = 1;
    sprite.isVisible = false;
    sprite.color.copyFromFloats(0, 0, 0, 0);
    // The source meshes already sit on their authored lens datums:
    // projector-core geometry carries a 0.013 normal offset (the old flare
    // point used 0.018), while bumper and rear lamp meshes include their own
    // final lens offsets. Only add the 0.005 needed to match the old projector
    // centre; further offsets detach the cross from the actual lens surface.
    const anchorOffset = name.startsWith("headlamp-") ? 0.005 : 0;
    const anchorPosition = localCenter.clone().addInPlace(localNormal.clone().scaleInPlace(anchorOffset));
    const sourceMaterial = name.startsWith("tail-") ? this.tailMaterial : (sourceParent.material ?? null);
    const item = {
      name, sprite, sourceParent, sourceMaterial, anchorPosition,
      sourceCenterLocal: localCenter.clone(), kind, radiusPixels,
      intensity: 0, anchorError: Infinity, sourceResolved: false, flareColor: [1, 1, 1]
    };
    this.lampFlareObjects.push(item);
    return item;
  }

  createVehicleLampFlares() {
    if (!this.vehicle || !this.lampFlareTexture || this.lampFlareObjects.length) return;
    const vehicle = this.vehicle;
    const localCenter = (mesh) => {
      mesh?.computeWorldMatrix?.(true);
      // Babylon's BoundingBox.center is the local-space centre;
      // centerWorld is the transformed world-space value. Keep the anchor
      // local here because updateLampFlares applies the source world matrix.
      const center = mesh?.getBoundingInfo?.()?.boundingBox?.center;
      return center?.clone?.() ?? Vector3.Zero();
    };

    for (const [side, mesh] of this.headlampProjectorMeshes) {
      this.addLampFlare(
        "headlamp-" + (side < 0 ? "left" : "right"),
        mesh,
        localCenter(mesh),
        new Vector3(0, -Math.SQRT1_2, Math.SQRT1_2),
        "headlight",
        34
      );
    }
    for (let index = 0; index < (vehicle.fogLightMeshes?.length ?? 0); index += 1) {
      const mesh = vehicle.fogLightMeshes[index];
      this.addLampFlare(
        "fog-" + (index === 0 ? "left" : "right"),
        mesh,
        localCenter(mesh),
        new Vector3(0, 0.925, 0.38),
        "white",
        20
      );
    }
    for (const [side, mesh] of vehicle.frontSignalMeshes ?? []) {
      this.addLampFlare(
        "front-signal-" + (side < 0 ? "left" : "right"),
        mesh,
        localCenter(mesh),
        new Vector3(0, 0.925, 0.38),
        "amber",
        18
      );
    }
    for (const [side, mesh] of vehicle.rearSignalMeshes ?? []) {
      this.addLampFlare(
        "rear-signal-" + (side < 0 ? "left" : "right"),
        mesh,
        localCenter(mesh),
        new Vector3(0, 0, -1),
        "amber",
        18
      );
    }

    // The imported rear lamp is one shared mesh; anchor two separate red
    // diffraction stars to the measured left/right lens centers on bodyRoot.
    const rearNormal = new Vector3(0, 0, -1);
    for (const side of [-1, 1]) {
      this.addLampFlare(
        "tail-" + (side < 0 ? "left" : "right"),
        vehicle.bodyRoot,
        new Vector3(side * 0.843, 0.815, -2.610),
        rearNormal,
        "red",
        22
      );
    }
    this.lampFlareTargetCount = this.lampFlareObjects.length;
  }

  updateLampFlares(vehicle = this.vehicle) {
    if (!vehicle || !this.lampFlareObjects.length) return;
    this.syncHeadlampTransforms();
    const cameraPosition = this.camera.globalPosition;
    const bodyForward = vehicle.bodyRoot?.getDirection?.(Vector3.Forward())?.normalize?.()
      ?? new Vector3(0, 0, 1);
    const bodyBackward = bodyForward.scale(-1);
    // The front bumper lamps sit on a sloped fascia, not on the body-forward plane.
    const frontLampNormal = Vector3.TransformNormal(
      new Vector3(0, 0.925, 0.38), vehicle.bodyRoot.getWorldMatrix()
    ).normalize();
    const width = Math.max(1, this.engine.getRenderWidth(true));
    const height = Math.max(1, this.engine.getRenderHeight(true));
    const fov = Math.max(0.01, Number(this.camera.fov ?? 0.8));

    // Drive projector flare power directly from the physical pop-up
    // deployment curve. Do not depend on the SpotLight's previous-frame
    // intensity: that update happens after the scene has already rendered.
    const deploy = clamp(Number(vehicle.headlightDeploy ?? 0), 0, 1);
    const deployPower = clamp((deploy - 0.12) / 0.88, 0, 1);
    const headLampPower = new Map();
    for (const [side] of this.headlampSpotBySide) {
      headLampPower.set("headlamp-" + (side < 0 ? "left" : "right"),
        this.headlightsEnabled ? deployPower * 1.82 : 0);
    }
    // Restore the original cool-white fog-lamp diffraction instead of
    // suppressing these two sources when they overlap the pop-up modules.
    const fogMaterial = vehicle.materials?.get?.("fogLamp");
    const fogEmission = fogMaterial?.emissiveColor
      ? Math.max(fogMaterial.emissiveColor.r, fogMaterial.emissiveColor.g, fogMaterial.emissiveColor.b)
      : 0;
    const fogPower = clamp(fogEmission / 0.8, 0, 1) * 0.46;
    const signalPower = (side) => {
      const emission = vehicle.turnSignalMaterials?.get?.(side)?.emissiveColor;
      if (!emission) return 0;
      const level = Math.max(emission.r, emission.g, emission.b);
      return level > 0.8 ? 1.22 : 0;
    };
    const braking = Boolean(vehicle.brake || (vehicle.brakeRequested ?? 0) > 1);
    const tailPower = braking ? 1.20 : 0.92;

    this.lampFlareSourceCount = 0;
    this.lampFlareSourceCounts = { headlamps: 0, fogLamps: 0, frontSignals: 0, rearSignals: 0, tailLamps: 0 };
    for (const item of this.lampFlareObjects) {
      const itemName = item.name;
      let power = 0;
      let facingDirection = bodyForward;
      if (!this.lensFlaresEnabled) power = 0;
      if (itemName.startsWith("headlamp-")) {
        const side = itemName.endsWith("left") ? -1 : 1;
        power = headLampPower.get(itemName) ?? 0;
        const projector = this.headlampProjectorMeshes.get(side);
        if (projector && !projector.isDisposed?.()) {
          projector.computeWorldMatrix(true);
          facingDirection = Vector3.TransformNormal(
            new Vector3(0, -Math.SQRT1_2, Math.SQRT1_2),
            projector.getWorldMatrix()
          ).normalize();
        } else {
          facingDirection = this.headlampSpotBySide.get(side)?.direction ?? bodyForward;
        }
      } else if (itemName.startsWith("fog-")) {
        power = fogPower;
        facingDirection = frontLampNormal;
      } else if (itemName.startsWith("front-signal-")) {
        const side = itemName.endsWith("left") ? -1 : 1;
        power = signalPower(side);
        facingDirection = frontLampNormal;
      } else if (itemName.startsWith("rear-signal-")) {
        const side = itemName.endsWith("left") ? -1 : 1;
        power = signalPower(side);
        facingDirection = bodyBackward;
      } else if (itemName.startsWith("tail-")) {
        power = tailPower;
        facingDirection = bodyBackward;
      }

      item.sourceParent.computeWorldMatrix(true);
      const expectedAnchor = Vector3.TransformCoordinates(item.anchorPosition, item.sourceParent.getWorldMatrix());
      item.sprite.position.copyFrom(expectedAnchor);
      const worldPosition = item.sprite.position;
      item.anchorError = Vector3.Distance(expectedAnchor, worldPosition);
      item.sourceResolved = !item.sourceParent.isDisposed?.();
      item.worldPosition = [worldPosition.x, worldPosition.y, worldPosition.z];
      // Retain a diagnostic projection for automated screenshots and anchor
      // checks. Rendering itself is performed by SpriteManager in world space.
      const viewport = this.camera.viewport.toGlobal(width, height);
      const projected = Vector3.Project(
        worldPosition,
        Matrix.Identity(),
        this.camera.getTransformationMatrix(),
        viewport
      );
      item.projectedScreenPosition = [
        Number((projected.x / width).toFixed(6)),
        Number((projected.y / height).toFixed(6)),
        Number(projected.z.toFixed(6))
      ];
      const toCamera = cameraPosition.subtract(worldPosition);
      const distance = Math.max(1, toCamera.length());
      toCamera.scaleInPlace(1 / distance);
      const facing = Math.max(0, Vector3.Dot(facingDirection.clone().normalize(), toCamera));
      const distanceGain = clamp(19 / distance, 0.58, 1.75);
      const isHeadlamp = itemName.startsWith("headlamp-");
      const intensity = this.lensFlaresEnabled
        ? clamp(power * Math.pow(facing, isHeadlamp ? 0.62 : 0.72) * distanceGain, 0, isHeadlamp ? 2.05 : 2.35)
        : 0;
      item.intensity = intensity;

      // Tint from the actual luminous material. This keeps projector blue,
      // fog cool-white, indicators amber, and tail/brake lamps red. Normalize
      // the RGB hue, then apply intensity once through the diffuse pass only.
      const sourceEmission = item.sourceMaterial?.emissiveColor;
      const sourceDiffuse = item.sourceMaterial?.diffuseColor;
      const emissionLevel = sourceEmission
        ? Math.max(sourceEmission.r, sourceEmission.g, sourceEmission.b)
        : 0;
      const sourceColor = emissionLevel > 0.035 ? sourceEmission : sourceDiffuse;
      const colorPeak = sourceColor
        ? Math.max(sourceColor.r, sourceColor.g, sourceColor.b)
        : 0;
      const fallbackColor = item.kind === "headlight"
        ? new Color3(0.078, 0.36, 1.0)
        : item.kind === "amber"
          ? (itemName.startsWith("rear-signal-") ? new Color3(1, 0.56, 0.16) : new Color3(1, 0.48, 0.10))
          : item.kind === "red"
            ? new Color3(1, 0.045, 0.085)
            : new Color3(0.82, 0.93, 1.0);
      // Keep projector diffraction at the old luminous cyan-blue level:
      // the tiny core mesh is intentionally much more saturated than its halo.
      // Other lamp families inherit their actual live material hue.
      const flareColor = isHeadlamp
        ? fallbackColor
        : colorPeak > 0.001
          ? new Color3(
            sourceColor.r / colorPeak,
            sourceColor.g / colorPeak,
            sourceColor.b / colorPeak
          )
          : fallbackColor;
      item.flareColor = [flareColor.r, flareColor.g, flareColor.b];

      // SpriteManager multiplies the white alpha-map pixels by Sprite.color.
      // Scale RGB once by lamp power; alpha remains fully opaque so the
      // texture's authored radial/ray alpha profile controls the silhouette.
      item.sprite.color.copyFromFloats(
        flareColor.r * intensity,
        flareColor.g * intensity,
        flareColor.b * intensity,
        1
      );
      item.sprite.isVisible = intensity > 0.035;

      // The old shader uses one radius for the aura and eight-point cross.
      // Keep the same world-space lens anchor but size the billboard to the
      // complete 2.25R horizontal diffraction arm for every lamp type.
      const radiusFactor = isHeadlamp
        ? 0.028
        : itemName.startsWith("fog-")
          ? 0.020
          : itemName.startsWith("tail-")
            ? 0.025
            : 0.019;
      const radius = clamp(Math.min(width, height) * radiusFactor * clamp(17 / distance, 0.58, 1.6), 8, 34);
      item.renderRadiusPixels = radius;
      const pixelDiameter = radius * 4.5;
      const worldDiameter = 2 * distance * Math.tan(fov * 0.5) * (pixelDiameter / height);
      item.sprite.width = worldDiameter;
      item.sprite.height = worldDiameter;
      if (intensity > 0.035) {
        this.lampFlareSourceCount += 1;
        if (itemName.startsWith("headlamp-")) this.lampFlareSourceCounts.headlamps += 1;
        else if (itemName.startsWith("fog-")) this.lampFlareSourceCounts.fogLamps += 1;
        else if (itemName.startsWith("front-signal-")) this.lampFlareSourceCounts.frontSignals += 1;
        else if (itemName.startsWith("rear-signal-")) this.lampFlareSourceCounts.rearSignals += 1;
        else if (itemName.startsWith("tail-")) this.lampFlareSourceCounts.tailLamps += 1;
      }
    }
  }

  getLampFlareAnchorDiagnostics() {
    return this.lampFlareObjects.map((item) => {
      const expectedTexture = this.lampFlareTexture;
      const sourceCenterWorld = item.sourceParent && item.sourceCenterLocal
        ? Vector3.TransformCoordinates(item.sourceCenterLocal, item.sourceParent.getWorldMatrix())
        : null;
      const flareWorld = item.worldPosition
        ? new Vector3(item.worldPosition[0], item.worldPosition[1], item.worldPosition[2])
        : null;
      const sourceLensDistance = sourceCenterWorld && flareWorld
        ? Vector3.Distance(sourceCenterWorld, flareWorld)
        : Infinity;
      return {
        name: item.name,
        source: item.sourceParent?.name ?? "",
        sourceResolved: Boolean(item.sourceResolved),
        position: (item.worldPosition ?? item.sprite.position.asArray()).map((value) => Number(value.toFixed(5))),
        error: Number((item.anchorError ?? Infinity).toFixed(6)),
        sourceLensDistance: Number(sourceLensDistance.toFixed(5)),
        screenPosition: item.projectedScreenPosition ?? null,
        billboardVisible: Boolean(item.sprite?.isVisible),
        billboardWorldSize: Number(item.sprite?.width?.toFixed?.(5) ?? 0),
        visible: Number(item.intensity ?? 0) > 0.035,
        radiusPixels: item.radiusPixels,
        intensity: Number((item.intensity ?? 0).toFixed(3)),
        color: item.flareColor.map((value) => Number(value.toFixed(3))),
        colorSource: item.sourceMaterial?.name ?? "",
        textureAttached: Boolean(expectedTexture)
          && this.lampFlareSpriteManager?.texture === expectedTexture
          && this.lampFlareSpriteManager?.sprites?.includes(item.sprite),
        renderOnTop: Boolean(this.lampFlareSpriteManager?.renderingGroupId === 2)
          && this.lampFlareSpriteManager?.disableDepthWrite === true
      };
    });
  }
  createTrackLights() {
    if (!this.roadSamples?.length) return;
    const count = 8;
    for (let index = 0; index < count; index += 1) {
      const sample = this.roadSamples[Math.floor(index * this.roadSamples.length / count)];
      if (!sample) continue;
      const side = index % 2 === 0 ? 1 : -1;
      const light = new PointLight(
        "drivella-track-neon-light-" + index,
        new Vector3(
          sample.x + sample.normalX * side * 8.8,
          sample.y + 2.8,
          sample.z + sample.normalZ * side * 8.8
        ),
        this.scene
      );
      light.diffuse = index % 2 === 0 ? new Color3(0.16, 0.58, 1) : new Color3(0.82, 0.16, 0.56);
      light.specular = light.diffuse.clone();
      light.intensity = 0.62;
      light.range = 34;
      this.trackLights.push(light);
    }
  }

  attachVehicle(vehicle) {
    if (!vehicle || this.vehicle === vehicle) return;
    this.vehicle = vehicle;
    try {
      this.registerShadowReceiver(vehicle.chassis);
      const vehicleInkMeshes = [];
      for (const mesh of vehicle.bodyRoot?.getChildMeshes?.() ?? []) {
        this.registerShadowReceiver(mesh);
        if (mesh.metadata?.headlightOptic && mesh.metadata.headlightPart === "projector-core") {
          this.headlampGlowMeshes.push(mesh);
          this.headlampProjectorMeshes.set(mesh.metadata.headlightSide === "L" ? -1 : 1, mesh);
        }
        if (mesh.material === vehicle.materials?.get?.("bodyTail")) {
          this.tailLampMesh = mesh;
        }
        vehicleInkMeshes.push(mesh);
      }
      for (const pivot of vehicle.wheelPivots?.values?.() ?? []) {
        for (const mesh of pivot.getChildMeshes?.() ?? []) {
          this.registerShadowReceiver(mesh);
          vehicleInkMeshes.push(mesh);
        }
      }
      this.setVehicleInkMeshes(vehicleInkMeshes);

      // Register both projector spots before the decorative underbody points.
      // The road material is intentionally capped at 12 lights (2 sky/sun + 8
      // track + 2 headlights), so the two beams must occupy slots 10 and 11.
      for (const side of [-1, 1]) {
        const spot = new SpotLight(
          "drivella-countach-headlamp-" + side,
          Vector3.Zero(),
          new Vector3(0, -0.75, 0.66),
          Math.PI / 4.5,
          5.0,
          this.scene
        );
        // The lens geometry is expressed in body-space coordinates inside a transformed
        // optics root. Keep the light unparented and update its world pose from that root;
        // parenting a body-space projector point to the root double-transforms its offset.
        spot.position.set(0, 0, 0);
        spot.direction.set(0, -0.75, 0.66);
        spot.diffuse = new Color3(0.34, 0.60, 1);
        spot.specular = new Color3(0.18, 0.38, 0.90);
        spot.range = 72;
        spot.intensity = 0;
        this.headlampSpots.push(spot);
        this.headlampSpotBySide.set(side, spot);

      }

      // Decorative underbody lights follow the projectors in scene order so they
      // cannot push the right headlamp beyond the WebGL-safe road-light budget.
      for (const side of [-1, 1]) {
        const under = new PointLight(
          "drivella-countach-underbody-" + side,
          new Vector3(side * 0.78, -0.13, 0),
          this.scene
        );
        under.parent = vehicle.chassis;
        under.diffuse = new Color3(1, 0.018, 0.035);
        under.specular = new Color3(0.75, 0.012, 0.025);
        under.range = 10.5;
        under.intensity = this.underglowEnabled ? 2.0 : 0;
        this.underbodyLights.push(under);
      }

      for (const key of vehicle.wheelPivots?.keys?.() ?? []) {
        const disc = MeshBuilder.CreateDisc(
          "drivella-tire-contact-shadow-" + key,
          { radius: 0.52, tessellation: 28 },
          this.scene
        );
        disc.rotation.x = Math.PI / 2;
        disc.isPickable = false;
        disc.metadata = { ...(disc.metadata ?? {}), isFX: true, noShadowCaster: true };
        const material = new StandardMaterial("drivella-tire-shadow-material-" + key, this.scene);
        material.disableLighting = true;
        material.diffuseColor = new Color3(0.006, 0.004, 0.012);
        material.emissiveColor = new Color3(0.003, 0.002, 0.006);
        material.specularColor = Color3.Black();
        material.alpha = 0.23;
        material.backFaceCulling = false;
        disc.material = material;
        this.wheelShadows.set(key, disc);
        if (this.glowLayer) this.glowLayer.addExcludedMesh(disc);
      }

      this.tailMaterial = vehicle.tailMaterial ?? vehicle.materials?.get?.("bodyTail") ?? null;
      if (this.tailMaterial) this.tailMaterial.emissiveColor.set(0.56, 0.006, 0.018);
      this.createVehicleLampFlares();
      vehicle.setHeadlightsDeployed?.(this.headlightsDeployed);
      this.setHeadlights(this.headlightsEnabled);
      this.syncHeadlampTransforms();
    } catch (error) {
      this.recordError("vehicle lighting", error);
    }
  }

  createVehicleInkPass() {
    try {
      const useWebGPU = Boolean(this.engine.isWebGPU);
      const shaderLanguage = useWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL;
      this.vehicleInkShaderLanguage = useWebGPU ? "WGSL" : "GLSL";

      if (useWebGPU) {
        ShaderStore.ShadersStoreWGSL[vehicleInkShaderName + "VertexShader"] = vehicleInkVertexWGSL;
        ShaderStore.ShadersStoreWGSL[vehicleInkShaderName + "PixelShader"] = vehicleInkFragmentWGSL;
        ShaderStore.ShadersStoreWGSL[vehicleInkPostProcessName + "PixelShader"] = vehicleInkPostProcessWGSL;
      } else {
        Effect.ShadersStore[vehicleInkShaderName + "VertexShader"] = vehicleInkVertexGLSL;
        Effect.ShadersStore[vehicleInkShaderName + "PixelShader"] = vehicleInkFragmentGLSL;
        Effect.ShadersStore[vehicleInkPostProcessName + "PixelShader"] = vehicleInkPostProcessGLSL;
      }

      this.vehicleInkMaterial = new ShaderMaterial(
        "drivella-vehicle-normal-depth-material",
        this.scene,
        { vertex: vehicleInkShaderName, fragment: vehicleInkShaderName },
        {
          attributes: ["position", "normal"],
          uniforms: ["world", "view", "viewProjection", "depthReference", "coverageOnly"],
          shaderLanguage
        }
      );
      this.vehicleInkMaterial.backFaceCulling = false;
      this.vehicleInkMaterial.setFloat("coverageOnly", 0);

      // Match the old renderer: a discrete, nearest-sampled normal/depth mask.
      // No MSAA resolve is allowed to average normals from adjacent facets.
      this.vehicleInkRenderTarget = new RenderTargetTexture(
        "drivella-vehicle-normal-depth-mask",
        { ratio: 1 },
        this.scene,
        {
          generateMipMaps: false,
          doNotChangeAspectRatio: true,
          type: Constants.TEXTURETYPE_UNSIGNED_BYTE,
          samplingMode: Texture.NEAREST_SAMPLINGMODE,
          generateDepthBuffer: true,
          generateStencilBuffer: false,
          format: Constants.TEXTUREFORMAT_RGBA,
          samples: 1
        }
      );
      this.vehicleInkRenderTarget.gammaSpace = false;
      this.vehicleInkRenderTarget.clearColor = new Color4(0, 0, 0, 0);
      this.vehicleInkRenderTarget.activeCamera = this.camera;
      this.vehicleInkRenderTarget.useCameraPostProcesses = false;
      this.vehicleInkRenderTarget.renderParticles = false;
      this.vehicleInkRenderTarget.renderSprites = false;
      this.vehicleInkNormalDepthSamples = this.vehicleInkRenderTarget.samples;
      this.vehicleInkRenderTarget.refreshRate = 1;

      // A separate coverage-only pass gets MSAA. Its colour is constant white,
      // so resolving it cannot mix normals/depths or create false crease edges.
      const maxSamples = Number(this.engine.getCaps?.()?.maxMSAASamples ?? 1);
      this.vehicleInkCoverageRenderTarget = new RenderTargetTexture(
        "drivella-vehicle-msaa-silhouette-coverage",
        { ratio: 1 },
        this.scene,
        {
          generateMipMaps: false,
          doNotChangeAspectRatio: true,
          type: Constants.TEXTURETYPE_UNSIGNED_BYTE,
          // This target stores only white coverage, never facet normals/depth.
          // Bilinear sampling here interpolates a scalar edge mask safely.
          samplingMode: Texture.BILINEAR_SAMPLINGMODE,
          generateDepthBuffer: true,
          generateStencilBuffer: false,
          format: Constants.TEXTUREFORMAT_RGBA,
          samples: 1
        }
      );
      this.vehicleInkCoverageRenderTarget.gammaSpace = false;
      this.vehicleInkCoverageRenderTarget.clearColor = new Color4(0, 0, 0, 0);
      this.vehicleInkCoverageRenderTarget.activeCamera = this.camera;
      this.vehicleInkCoverageRenderTarget.useCameraPostProcesses = false;
      this.vehicleInkCoverageRenderTarget.renderParticles = false;
      this.vehicleInkCoverageRenderTarget.renderSprites = false;
      this.vehicleInkMsaaSamples = Math.max(1, Math.min(4, maxSamples));
      this.vehicleInkCoverageRenderTarget.samples = this.vehicleInkMsaaSamples;
      this.vehicleInkMsaaSamples = this.vehicleInkCoverageRenderTarget.samples;
      this.vehicleInkLinearSampling = false;
      this.vehicleInkCoverageRenderTarget.refreshRate = 1;

      const beginVehicleInkPass = (coverageOnly) => {
        if (coverageOnly) {
          this.vehicleInkMaterial.setFloat("coverageOnly", 1);
          this.vehicleInkCoveragePassCount += 1;
        } else {
          const cameraPosition = this.camera.getAbsolutePosition?.()
            ?? this.camera.globalPosition
            ?? this.camera.position;
          const vehiclePosition = this.vehicle?.chassis?.getAbsolutePosition?.()
            ?? this.vehicle?.chassis?.position;
          this.vehicleInkDepthReference = cameraPosition && vehiclePosition
            ? Vector3.Distance(cameraPosition, vehiclePosition)
            : 0;
          this.vehicleInkMaterial.setFloat("depthReference", this.vehicleInkDepthReference);
          this.vehicleInkMaterial.setFloat("coverageOnly", 0);
          this.vehicleInkRenderPassCount += 1;
        }
        this.vehicleInkOriginalMaterials.clear();
        for (const mesh of this.vehicleInkMeshes) {
          if (!mesh || mesh.isDisposed?.()) continue;
          this.vehicleInkOriginalMaterials.set(mesh, mesh.material);
          mesh.material = this.vehicleInkMaterial;
        }
        this.vehicleInkMaterialsRestored = false;
      };

      const restoreVehicleInkMaterials = () => {
        for (const [mesh, material] of this.vehicleInkOriginalMaterials) {
          if (!mesh || mesh.isDisposed?.()) continue;
          mesh.material = material;
          this.vehicleInkRestoreCount += 1;
        }
        this.vehicleInkOriginalMaterials.clear();
        this.vehicleInkMaterial.setFloat("coverageOnly", 0);
        this.vehicleInkMaterialsRestored = true;
      };

      this.vehicleInkRenderTarget.onBeforeRenderObservable.add(() => beginVehicleInkPass(false));
      this.vehicleInkRenderTarget.onAfterRenderObservable.add(restoreVehicleInkMaterials);
      this.vehicleInkCoverageRenderTarget.onBeforeRenderObservable.add(() => beginVehicleInkPass(true));
      this.vehicleInkCoverageRenderTarget.onAfterRenderObservable.add(restoreVehicleInkMaterials);

      this.scene.customRenderTargets.push(this.vehicleInkRenderTarget);
      this.scene.customRenderTargets.push(this.vehicleInkCoverageRenderTarget);

      this.vehicleInkPostProcess = new PostProcess(
        "drivella-screen-space-vehicle-ink",
        vehicleInkPostProcessName,
        ["texelSize", "outlineStrength"],
        ["vehicleInkSampler", "vehicleInkCoverageSampler"],
        1.0,
        this.camera,
        Texture.BILINEAR_SAMPLINGMODE,
        this.engine,
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        false,
        undefined,
        shaderLanguage
      );
      this.vehicleInkPostProcess.onApply = (effect) => {
        const width = Math.max(1, this.engine.getRenderWidth(true));
        const height = Math.max(1, this.engine.getRenderHeight(true));
        effect.setTexture("vehicleInkSampler", this.vehicleInkRenderTarget);
        effect.setTexture("vehicleInkCoverageSampler", this.vehicleInkCoverageRenderTarget);
        effect.setVector2("texelSize", new Vector2(1 / width, 1 / height));
        effect.setFloat("outlineStrength", this.outlinesEnabled ? 1 : 0);
      };
      this.vehicleInkPostProcessAttached = true;
    } catch (error) {
      this.vehicleInkOriginalMaterials.clear();
      this.vehicleInkRenderTarget?.dispose();
      this.vehicleInkRenderTarget = null;
      this.vehicleInkCoverageRenderTarget?.dispose();
      this.vehicleInkCoverageRenderTarget = null;
      this.vehicleInkMaterial?.dispose();
      this.vehicleInkMaterial = null;
      this.vehicleInkPostProcess?.dispose();
      this.vehicleInkPostProcess = null;
      this.vehicleInkPostProcessAttached = false;
      this.recordError("separate vehicle normal-depth and MSAA coverage passes", error);
    }
  }

  setVehicleInkMeshes(meshes) {
    const uniqueMeshes = [...new Set(meshes)]
      .filter((mesh) => mesh && !mesh.isDisposed?.());
    this.vehicleInkMeshes = uniqueMeshes;
    this.outlineMeshes.clear();
    for (const mesh of uniqueMeshes) {
      this.outlineMeshes.add(mesh);
      // The screen-space pass owns all vehicle ink; disable any legacy
      // per-mesh outline path left on a mesh by a previously constructed rig.
      mesh.renderOutline = false;
      if (mesh.edgesRenderer) mesh.edgesRenderer.isEnabled = false;
    }
    if (this.vehicleInkRenderTarget) {
      this.vehicleInkRenderTarget.renderList = uniqueMeshes;
    }
    if (this.vehicleInkCoverageRenderTarget) {
      this.vehicleInkCoverageRenderTarget.renderList = uniqueMeshes;
    }
  }

  syncHeadlampTransforms() {
    const vehicle = this.vehicle;
    if (!vehicle) return;
    // The local axis follows the slanted projector face. After the -45° optic
    // counter-rotation it points down the road instead of into the sky.
    const localBeamAxis = new Vector3(0, -0.75, 0.66);
    for (const side of [-1, 1]) {
      const root = vehicle.headlightOpticRoots?.get?.(side);
      const aim = vehicle.headlightProjectorAims?.get?.(side);
      const spot = this.headlampSpotBySide.get(side);
      if (!root || !aim || !spot || root.isDisposed?.()) continue;
      root.computeWorldMatrix(true);
      const world = root.getWorldMatrix();
      const worldPosition = Vector3.TransformCoordinates(aim, world);
      const worldDirection = Vector3.TransformNormal(localBeamAxis, world);
      if (worldDirection.lengthSquared() > 1e-8) worldDirection.normalize();
      else worldDirection.set(0, 0, 1);
      spot.position.copyFrom(worldPosition);
      spot.direction.copyFrom(worldDirection);
    }
  }

  getRoadHeadlightUniforms() {
    const left = this.headlampSpotBySide.get(-1);
    const right = this.headlampSpotBySide.get(1);
    const direction = left && right
      ? left.direction.add(right.direction).normalize()
      : (left?.direction ?? right?.direction ?? new Vector3(0, 0, 1)).clone().normalize();
    return {
      positionL: left?.position ?? Vector3.Zero(),
      positionR: right?.position ?? Vector3.Zero(),
      direction,
      intensity: this.headlightRoadPower
    };
  }

  measureHeadlightRoadProbeEnergy() {
    this.headlightRoadProbeMeasurementCount += 1;
    if (!this.headlightsEnabled || this.headlightRoadPower <= 0.01 || !this.roadSamples?.length) return 0;

    // Mirror the road material shader exactly and retain enough diagnostics to
    // distinguish a direction mismatch from a missing road sample or bad range.
    let maximum = 0;
    let maxForwardDot = -1;
    let nearestDistance = Infinity;
    let candidateCount = 0;
    for (const spot of this.headlampSpots) {
      if (spot.intensity <= 0.01) continue;
      const direction = spot.direction.clone().normalize();
      for (const sample of this.roadSamples) {
        const dx = sample.x - spot.position.x;
        const dy = sample.y - spot.position.y;
        const dz = sample.z - spot.position.z;
        const distanceSquared = dx * dx + dy * dy + dz * dz;
        if (distanceSquared < 0.0001) continue;
        const distance = Math.sqrt(distanceSquared);
        nearestDistance = Math.min(nearestDistance, distance);
        if (distanceSquared >= 10000) continue;
        candidateCount += 1;
        const inverseDistance = 1 / distance;
        const dotValue = (direction.x * dx + direction.y * dy + direction.z * dz) * inverseDistance;
        maxForwardDot = Math.max(maxForwardDot, dotValue);
        const coneT = clamp((dotValue - 0.90) / (0.985 - 0.90), 0, 1);
        const cone = coneT * coneT * (3 - 2 * coneT);
        const range = 1 - clamp((distance - 48) / (82 - 48), 0, 1);
        const attenuation = 1 / (1 + distanceSquared * 0.0012);
        const diffuse = clamp(Math.max(-dy * inverseDistance, 0) * 2.5, 0, 1);
        const energy = clamp(cone * range * attenuation * diffuse * this.headlightRoadPower * 0.18, 0, 0.48);
        if (energy > maximum) maximum = energy;
      }
    }
    this.headlightRoadProbeMaxForwardDot = Number(maxForwardDot.toFixed(4));
    this.headlightRoadProbeNearestDistance = Number(nearestDistance.toFixed(3));
    this.headlightRoadProbeCandidateCount = candidateCount;
    return Number(maximum.toFixed(4));
  }

  syncHeadlightOutput() {
    const deploy = this.vehicle?.headlightDeploy ?? 0;
    const deployPower = clamp((deploy - 0.12) / 0.88, 0, 1);
    const beamPower = this.headlightsEnabled ? deployPower : 0;
    const visibleLensPower = deployPower * (this.headlightsEnabled ? 1 : 0.10);
    this.headlightRoadPower = beamPower * 5.5;
    for (const light of this.headlampSpots) light.intensity = 2.8 * beamPower;
    // The old renderer kept the glass dark and lit only the small projector core.
    // Saturated blue projector core: keep red/green restrained so HDR and
    // GlowLayer do not wash the headlamp toward white.
    const emissive = new Color3(
      0.008 + visibleLensPower * 0.018,
      0.035 + visibleLensPower * 0.085,
      0.24 + visibleLensPower * 0.64
    );
    for (const material of this.vehicle?.headlampCoreMaterials ?? []) {
      material.emissiveColor.copyFrom(emissive);
      // The old pale specular was creating a second near-white hotspot on top
      // of the colored projector star. Keep the core highlight blue as well.
      material.specularColor.set(0.004, 0.026, 0.17);
    }
    for (const mesh of this.headlampGlowMeshes) {
      if (!mesh || mesh.isDisposed?.()) continue;
      if (visibleLensPower > 0.01) {
        mesh.metadata = {
          ...(mesh.metadata ?? {}),
          neonGlowColor: [
            0.004 + visibleLensPower * 0.012,
            0.035 + visibleLensPower * 0.075,
            0.42 + visibleLensPower * 0.62
          ]
        };
      } else if (mesh.metadata?.neonGlowColor) {
        const metadata = { ...mesh.metadata };
        delete metadata.neonGlowColor;
        mesh.metadata = metadata;
      }
    }
    if ((this.headlightRoadProbeCounter++ % 15) === 0) {
      this.headlightRoadProbeEnergy = this.measureHeadlightRoadProbeEnergy();
    }
    return beamPower > 0.01;
  }

  setHeadlights(enabled) {
    this.headlightsEnabled = Boolean(enabled);
    this.syncHeadlightOutput();
    return this.headlightsEnabled;
  }

  toggleHeadlights() {
    return this.setHeadlights(!this.headlightsEnabled);
  }

  setHeadlightsDeployed(enabled) {
    this.headlightsDeployed = Boolean(enabled);
    // Opening the pop-up modules also powers the projectors. Their road beam
    // still fades in with the physical deployment animation in syncHeadlightOutput.
    this.headlightsEnabled = this.headlightsDeployed;
    this.vehicle?.setHeadlightsDeployed?.(this.headlightsDeployed);
    this.syncHeadlightOutput();
    return this.headlightsDeployed;
  }

  toggleHeadlightDeployment() {
    return this.setHeadlightsDeployed(!this.headlightsDeployed);
  }

  setEnabled(name, enabled) {
    const value = Boolean(enabled);
    switch (name) {
      case "bloom":
        if (this.pipeline) this.pipeline.bloomEnabled = value;
        break;
      case "ssao":
        if (this.ssao && this.ssaoAttached !== value) {
          const manager = this.scene.postProcessRenderPipelineManager;
          if (value) manager.attachCamerasToRenderPipeline("drivella-legacy-ssao", [this.camera]);
          else manager.detachCamerasFromRenderPipeline("drivella-legacy-ssao", [this.camera]);
          this.ssaoAttached = value;
        }
        break;
      case "reflections":
        if (!this.ssr?.isSupported) {
          this.recordError("screen-space reflections", "SSR is not supported by this renderer.");
          return false;
        }
        try {
          this.ssr.isEnabled = value;
        } catch (error) {
          this.recordError("screen-space reflections toggle", error);
          return false;
        }
        break;
      case "shadows":
        if (this.sunLight) this.sunLight.shadowEnabled = value;
        break;
      case "sun":
        this.sunEnabled = value;
        this.sunMesh?.setEnabled(value);
        break;
      case "atmosphere":
        this.atmosphereEnabled = value;
        this.scene.fogEnabled = value;
        break;
      case "godRays":
        if (this.vls && this.vlsAttached !== value) {
          if (value) this.camera.attachPostProcess(this.vls);
          else this.camera.detachPostProcess(this.vls);
          this.vlsAttached = value;
        }
        break;
      case "lensFlares":
        this.lensFlaresEnabled = value;
        for (const system of this.lensFlareSystems) system.isEnabled = value;
        break;
      case "underglow":
        this.underglowEnabled = value;
        for (const light of this.underbodyLights) light.intensity = value ? 2.0 : 0;
        for (const shadow of this.wheelShadows.values()) shadow.setEnabled(value);
        break;
      case "outlines":
        this.outlinesEnabled = value;
        if (this.vehicleInkRenderTarget) {
          this.vehicleInkRenderTarget.refreshRate = value ? 1 : 0;
        }
        if (this.vehicleInkCoverageRenderTarget) {
          this.vehicleInkCoverageRenderTarget.refreshRate = value ? 1 : 0;
        }
        if (this.vehicleInkPostProcess && this.vehicleInkPostProcessAttached !== value) {
          if (value) this.camera.attachPostProcess(this.vehicleInkPostProcess);
          else this.camera.detachPostProcess(this.vehicleInkPostProcess);
          this.vehicleInkPostProcessAttached = value;
        }
        break;
      case "headlights":
        this.setHeadlightsDeployed(value);
        break;
      case "headlightLighting":
        this.setHeadlights(value);
        break;
      default:
        return false;
    }
    return true;
  }

  update(vehicle = this.vehicle) {
    if (this.sunEnabled && this.sunTextureDraw && performance.now() - this.lastSunTextureUpdate > 120) {
      const now = performance.now();
      this.sunTextureDraw(now);
      this.lastSunTextureUpdate = now;
      if (this.sunMaterial) {
        const pulse = 0.96 + Math.sin(now * 0.00092) * 0.035;
        this.sunMaterial.emissiveColor.set(pulse, pulse * 0.87, pulse * 0.78);
      }
    }

    if (!vehicle) return;
    this.syncHeadlampTransforms();
    this.syncHeadlightOutput();

    // Match the stable renderer: running lamps are red and the brake state
    // increases red output without washing the lens toward white.
    const braking = Boolean(vehicle.brake || (vehicle.brakeRequested ?? 0) > 1);
    if (this.tailMaterial) {
      const brakeLevel = braking ? 1 : 0;
      this.tailMaterial.emissiveColor.set(
        0.56 + brakeLevel * 0.38,
        0.006 + brakeLevel * 0.012,
        0.018 + brakeLevel * 0.020
      );
    }

    // Indicators follow the same steering side and blink cadence as the old game.
    const steerInput = Number(vehicle.steerInput ?? 0);
    const blinkOn = Math.sin(performance.now() * 0.012) > -0.15;
    for (const [side, material] of vehicle.turnSignalMaterials ?? []) {
      const selected = side < 0 ? steerInput < -0.16 : steerInput > 0.16;
      const active = selected && blinkOn;
      material.emissiveColor.set(active ? 1.55 : 0, active ? 0.48 : 0, active ? 0.055 : 0);
    }
    for (const [key, shadow] of this.wheelShadows) {
      const pivot = vehicle.wheelPivots?.get?.(key);
      if (!pivot || pivot.isDisposed?.()) continue;
      const point = pivot.getAbsolutePosition();
      shadow.position.set(
        point.x,
        point.y - vehicle.metrics.wheelRadius + 0.022,
        point.z
      );
      shadow.scaling.set(1.0, 1.0, 1.18);
    }
  }

  getStatus() {
    const forward = this.vehicle?.bodyRoot?.getDirection?.(Vector3.Forward())?.normalize?.() ?? new Vector3(0, 0, 1);
    const bodyPosition = this.vehicle?.bodyRoot?.getAbsolutePosition?.() ?? Vector3.Zero();
    const roadMeshes = this.headlightRoadMaterial
      ? this.scene.meshes.filter((mesh) => mesh.material === this.headlightRoadMaterial)
      : [];
    const activeMeshes = this.scene.getActiveMeshes?.()?.data ?? [];
    const cameraPlanes = this.camera?.getFrustumPlanes?.() ?? null;
    const roadMeshDiagnostics = roadMeshes.slice(0, 8).map((mesh) => ({
      name: mesh.name,
      enabled: mesh.isEnabled(),
      visible: mesh.isVisible,
      visibility: Number(mesh.visibility ?? 1),
      inFrustum: cameraPlanes ? mesh.isInFrustum(cameraPlanes) : null,
      active: activeMeshes.includes(mesh),
      subMeshes: mesh.subMeshes?.length ?? 0,
      effects: (mesh.subMeshes ?? []).map((subMesh) => ({
        hasEffect: Boolean(subMesh.effect),
        ready: Boolean(subMesh.effect?.isReady?.()),
        compilationError: subMesh.effect?.getCompilationError?.() ?? ""
      }))
    }));
    const lampFlareAnchors = this.getLampFlareAnchorDiagnostics();
    const headlightBeams = [...this.headlampSpotBySide.entries()].map(([side, spot]) => ({
      side: side < 0 ? "L" : "R",
      intensity: Number(spot.intensity ?? 0),
      positionDistance: Number(Vector3.Distance(spot.position, bodyPosition).toFixed(3)),
      forwardAlignment: Number(Vector3.Dot(spot.direction.clone().normalize(), forward).toFixed(3)),
      directionY: Number(spot.direction.y.toFixed(3))
    }));
    return {
      bloom: Boolean(this.pipeline?.bloomEnabled),
      ssao: Boolean(this.ssao && this.ssaoAttached),
      reflections: Boolean(this.ssr?.isSupported && this.ssr?.isEnabled),
      reflectionsSupported: Boolean(this.ssr?.isSupported),
      reflectionsQuality: this.ssr ? {
        strength: this.ssr.strength,
        maxDistance: this.ssr.maxDistance,
        maxSteps: this.ssr.maxSteps,
        step: this.ssr.step,
        blurDispersionStrength: this.ssr.blurDispersionStrength
      } : null,
      bloomSupported: Boolean(this.pipeline),
      bloomWeight: this.pipeline?.bloomWeight ?? null,
      glowIntensity: this.glowLayer?.intensity ?? null,
      shadows: Boolean(this.sunLight?.shadowEnabled),
      sun: Boolean(this.sunEnabled && this.sunMesh?.isEnabled()),
      sunFogExcluded: Boolean(this.sunMesh?.applyFog === false && this.sunMaterial?.fogEnabled === false),
      atmosphere: Boolean(this.atmosphereEnabled && this.scene.fogEnabled),
      godRays: Boolean(this.vls && this.vlsAttached),
      lensFlares: Boolean(this.lensFlareSystems.some((system) => system.isEnabled)),
      lensFlareTextureKind: this.flareTextureKind,
      lensFlareSpriteCount: this.lensFlareSystems.reduce((sum, system) => sum + system.lensFlares.length, 0),
      lensFlareTexturesReady: this.lensFlareSystems.flatMap((system) => system.lensFlares)
        .every((flare) => Boolean(flare.texture?.isReady?.())),
      lampFlareTextureReady: Boolean(this.lampFlareTexture?.isReady?.()),
      headlampFlareTextureReady: Boolean(this.headlampFlareTexture?.isReady?.()),
      headlampCoreEmissive: (this.vehicle?.headlampCoreMaterials ?? []).map((material) => [
        material.emissiveColor.r, material.emissiveColor.g, material.emissiveColor.b
      ]),
      headlampCoreSpecular: (this.vehicle?.headlampCoreMaterials ?? []).map((material) => [
        material.specularColor.r, material.specularColor.g, material.specularColor.b
      ]),
      headlampGlowColors: this.headlampGlowMeshes.map((mesh) => mesh.metadata?.neonGlowColor ?? null),
      lampFlareSpriteCount: this.lampFlareObjects.length,
      lampFlareSourceCount: this.lampFlareSourceCount,
      lampDiffractionPostProcessReady: Boolean(this.lampFlareSpriteManager),
      lampDiffractionShaderReady: Boolean(this.lampFlareSpriteManager?.isReady?.()),
      lampDiffractionShaderLanguage: this.lampFlareSpriteManager?._spriteRenderer?._shaderLanguage === ShaderLanguage.WGSL
        ? "WGSL"
        : (this.lampFlareSpriteManager ? "GLSL" : "unavailable"),
      lampDiffractionSourceCount: this.lampFlareSourceCount,
      lampDiffractionSourceTargetCount: this.lampDiffractionSourceTargetCount,
      lampFlareTargetCount: this.lampFlareTargetCount,
      lampFlareSourceCounts: { ...this.lampFlareSourceCounts },
      lampFlareAnchors,
      lampFlareAnchoringMaxError: lampFlareAnchors.reduce((maximum, item) => Math.max(maximum, item.error), 0),
      tailLampMeshCount: this.tailLampMesh ? 1 : 0,
      lampFlaresEnabled: Boolean(this.lensFlaresEnabled),
      roadSampleCount: this.roadSamples?.length ?? 0,
      roadSampleFirst: this.roadSamples?.[0]
        ? [this.roadSamples[0].x, this.roadSamples[0].y, this.roadSamples[0].z]
        : null,
      headlightRoadProbeEnergy: this.headlightRoadProbeEnergy,
      headlightRoadProbeMeasurementCount: this.headlightRoadProbeMeasurementCount,
      headlightRoadProbeMaxForwardDot: this.headlightRoadProbeMaxForwardDot,
      headlightRoadProbeNearestDistance: this.headlightRoadProbeNearestDistance,
      headlightRoadProbeCandidateCount: this.headlightRoadProbeCandidateCount,
      glassDiffuseColor: this.vehicle?.materials?.get?.("glass")?.diffuseColor
        ? [this.vehicle.materials.get("glass").diffuseColor.r, this.vehicle.materials.get("glass").diffuseColor.g, this.vehicle.materials.get("glass").diffuseColor.b]
        : null,
      headlampGlowMeshCount: this.headlampGlowMeshes.length,
      headlampGlowActiveCount: this.headlampGlowMeshes.filter((mesh) => Boolean(mesh.metadata?.neonGlowColor)).length,
      vehicleOutlineMethod: "screen-space-normal-depth",
      vehicleOutlineShaderLanguage: this.vehicleInkShaderLanguage ?? "unavailable",
      vehicleOutlineNormalDepthSamples: Number(this.vehicleInkNormalDepthSamples ?? 1),
      vehicleOutlineMsaaSamples: Number(this.vehicleInkMsaaSamples ?? 1),
      vehicleOutlineNormalDepthSampling: "nearest",
      vehicleOutlineCoverageSampling: "bilinear",
      vehicleOutlineLinearSampling: true,
      vehicleOutlineMaskSampling: "nearest-normal-depth+bilinear-msaa-coverage",
      vehicleOutlineSampleRadiusPixels: 0.92,
      vehicleOutlineInkOpacity: 0.84,
      vehicleOutlineDepthReference: Number(this.vehicleInkDepthReference.toFixed(3)),
      vehicleOutlineRenderTargetReady: Boolean(this.vehicleInkRenderTarget?.isReady?.()),
      vehicleOutlineCoverageTargetReady: Boolean(this.vehicleInkCoverageRenderTarget?.isReady?.()),
      vehicleOutlineCoverageRenderListCount: this.vehicleInkCoverageRenderTarget?.renderList?.length ?? 0,
      vehicleOutlineCoveragePassCount: this.vehicleInkCoveragePassCount,
      vehicleMirrorMeshCount: this.vehicleInkMeshes.filter((mesh) => Boolean(mesh.metadata?.isSideMirror)).length,
      vehicleMirrorMeshNames: this.vehicleInkMeshes.filter((mesh) => Boolean(mesh.metadata?.isSideMirror)).map((mesh) => mesh.name).sort(),
      vehicleOutlinePostProcessCreated: Boolean(this.vehicleInkPostProcess),
      vehicleOutlinePostProcessReady: Boolean(
        this.vehicleInkPostProcess?.getEffect?.()?.isReady?.()
      ),
      vehicleOutlinePostProcessAttached: Boolean(this.vehicleInkPostProcessAttached),
      vehicleOutlineMeshCount: this.vehicleInkMeshes.length,
      vehicleOutlineMeshNames: this.vehicleInkMeshes.map((mesh) => mesh.name).sort(),
      vehicleOutlineRenderListCount: this.vehicleInkRenderTarget?.renderList?.length ?? 0,
      vehicleOutlineRenderTargetSize: this.vehicleInkRenderTarget?.getRenderSize?.()
        ? {
            width: this.vehicleInkRenderTarget.getRenderSize().width,
            height: this.vehicleInkRenderTarget.getRenderSize().height
          }
        : null,
      vehicleOutlineRenderPassMeshCount: this.outlinesEnabled ? this.vehicleInkMeshes.length : 0,
      vehicleOutlineRenderPassCount: this.vehicleInkRenderPassCount,
      vehicleOutlineMaterialsRestored: this.vehicleInkMaterialsRestored
        && this.vehicleInkOriginalMaterials.size === 0,
      vehicleOutlinePendingMaterialRestoreCount: this.vehicleInkOriginalMaterials.size,
      vehicleOutlineMaterialRestoreCount: this.vehicleInkRestoreCount,
      vehicleOutlineLegacyRenderPassMeshCount: [...this.outlineMeshes]
        .filter((mesh) => Boolean(mesh.renderOutline)).length,
      vehicleOutlineEdgeRendererMeshCount: [...this.outlineMeshes]
        .filter((mesh) => Boolean(mesh.edgesRenderer?.isEnabled)).length,
      glassMeshCount: this.vehicle?.bodyRoot?.getChildMeshes?.().filter((mesh) => mesh.name === "countach-glass").length ?? 0,
      frontTurnSignalCount: this.vehicle?.frontSignalMeshes?.size ?? 0,
      rearTurnSignalCount: this.vehicle?.rearSignalMeshes?.size ?? 0,
      fogLampCount: this.vehicle?.fogLightMeshes?.length ?? 0,
      tailLampEmissive: this.tailMaterial?.emissiveColor ? [this.tailMaterial.emissiveColor.r, this.tailMaterial.emissiveColor.g, this.tailMaterial.emissiveColor.b] : null,
      underglow: Boolean(this.underglowEnabled),
      outlines: Boolean(this.outlinesEnabled),
      headlights: Boolean(this.headlightsDeployed),
      headlightLighting: Boolean(this.headlightsEnabled),
      headlightDeploy: Number(this.vehicle?.headlightDeploy ?? 0),
      headlightBeamIntensity: Number(this.headlampSpots[0]?.intensity ?? 0),
      headlightSourceCount: this.headlampSpots.length,
      headlightBeams,
      headlightRoadPlugin: Boolean(this.headlightRoadPlugin),
      headlightRoadUniformBindCount: this.headlightRoadPlugin?.bindCount ?? 0,
      headlightRoadObservableBindCount: this.headlightRoadObservableBindCount,
      headlightRoadMaterialFrozen: Boolean(this.headlightRoadMaterial?.isFrozen),
      headlightRoadPluginActive: Boolean(this.headlightRoadMaterial?.pluginManager?._activePlugins?.includes(this.headlightRoadPlugin)),
      headlightRoadPluginGlslCompatible: Boolean(this.headlightRoadPlugin?.isCompatible?.(ShaderLanguage.GLSL)),
      headlightRoadPluginWgslCompatible: Boolean(this.headlightRoadPlugin?.isCompatible?.(ShaderLanguage.WGSL)),
      headlightRoadShaderLanguage: this.headlightRoadPlugin?.lastShaderLanguage ?? null,
      headlightRoadBindCallbackAvailable: typeof this.headlightRoadMaterial?._callbackPluginEventBindForSubMesh === "function",
      headlightRoadRunsCodeOnBind: Boolean(this.headlightRoadMaterial?._runsCodeOnBind?.()),
      headlightRoadMeshCount: roadMeshes.length,
      headlightRoadActiveMeshCount: roadMeshDiagnostics.filter((mesh) => mesh.active).length,
      headlightRoadInFrustumMeshCount: roadMeshDiagnostics.filter((mesh) => mesh.inFrustum).length,
      headlightRoadMeshDiagnostics: roadMeshDiagnostics,
      headlightRoadIntensity: Number(this.headlightRoadPlugin?.lastBound?.intensity ?? 0),
      headlightRoadDirectionY: Number(this.headlightRoadPlugin?.lastBound?.directionY ?? 0),
      headlightOpticPartCount: [...(this.vehicle?.headlightOpticRoots?.values?.() ?? [])].reduce((count, root) => count + (root.getChildMeshes?.().length ?? 0), 0),
      errors: this.errors.slice()
    };
  }
}
