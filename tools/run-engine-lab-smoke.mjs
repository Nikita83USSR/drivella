import { createServer } from "node:http";
import { mkdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const root = process.cwd();
const port = 4173;
const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm"
};

const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
    let filePath = path.resolve(root, "." + pathname);
    if (!filePath.startsWith(root)) {
      res.writeHead(403).end("Forbidden");
      return;
    }
    if (pathname.endsWith("/")) filePath = path.join(filePath, "index.html");
    const fileStat = await stat(filePath);
    if (!fileStat.isFile()) throw new Error("Not a file");
    const body = await readFile(filePath);
    res.writeHead(200, {
      "Content-Type": mime[path.extname(filePath)] || "application/octet-stream",
      "Content-Length": body.length,
      "Cache-Control": "no-store"
    });
    res.end(body);
  } catch {
    res.writeHead(404).end("Not found");
  }
});

const browser = await chromium.launch({
  headless: true,
  args: [
    "--enable-webgl",
    "--ignore-gpu-blocklist",
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader"
  ]
});

let externalRequests = [];
let pageErrors = [];
let browserConsoleErrors = [];
const musicProbeResponses = new Map();
try {
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  const page = await browser.newPage({ viewport: { width: 1024, height: 640 } });
  page.on("request", (request) => {
    const requestUrl = new URL(request.url());
    if (requestUrl.origin !== "http://127.0.0.1:" + port) externalRequests.push(request.url());
  });
  page.on("response", (response) => {
    try {
      const url = new URL(response.url());
      const match = url.pathname.match(/^\/assets\/music\/(\d+)\.mp3$/);
      const number = Number(match?.[1]);
      if (response.request().method() === "HEAD" && Number.isInteger(number) && number >= 1 && number <= 20) {
        musicProbeResponses.set(number, response.status());
      }
    } catch {}
  });
  page.on("pageerror", (error) => pageErrors.push(error?.stack ?? String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") browserConsoleErrors.push(message.text());
  });

  await page.goto("http://127.0.0.1:" + port + "/engine-lab/", { waitUntil: "load" });
  try {
    await page.waitForFunction(() => window.__DRIVELLA_LAB__?.ready === true, null, { timeout: 120000 });
  } catch (error) {
    const diagnostic = await page.evaluate(() => window.__DRIVELLA_LAB__ || null);
    await mkdir("artifacts", { recursive: true });
    await page.screenshot({ path: "artifacts/engine-lab-startup-timeout.png" }).catch(() => {});
    throw new Error("3D scene did not reach ready state. Diagnostic: " + JSON.stringify(diagnostic) + " · pageErrors=" + JSON.stringify(pageErrors) + " · " + String(error));
  }

  // Verify the legacy graphics stack while fully enabled, then lower the
  // headless SwiftShader workload for the separate Havok driving test.
  const initialEffects = await page.evaluate(() => {
    const state = window.__DRIVELLA_LAB__;
    return {
      ready: state?.legacyEffectsReady === true,
      renderer: state?.renderer ?? null,
      effects: state?.legacyEffects ?? null,
      frames: state?.frames ?? 0
    };
  });
  const requiredEffects = ["bloomSupported", "ssao", "shadows", "sun", "sunFogExcluded", "atmosphere", "godRays", "lensFlares", "underglow", "outlines"];
  const missingEffects = requiredEffects.filter((name) => initialEffects.effects?.[name] !== true);
  if (!initialEffects.ready || !initialEffects.renderer?.startsWith("WebGL")
      || missingEffects.length || initialEffects.effects?.bloom !== false
      || initialEffects.effects?.reflections !== false || initialEffects.effects?.reflectionsSupported !== true) {
    throw new Error("Native visual-effects stack did not initialize with the expected SSR-on-demand profile: "
      + JSON.stringify({ initialEffects, missingEffects }));
  }

  // SSR remains user-triggered and is verified as supported/default-off above.
  // Do not force its ray-march pass on SwiftShader: this software backend can
  // stall for tens of seconds even though native GPU builds run it normally.
  const reflectionTogglePass = {
    enabled: false,
    disabled: initialEffects.effects?.reflections === false,
    skippedOnSoftwareRenderer: true,
    reason: "SSR is on-demand; headless SwiftShader is not a representative GPU target."
  };

  // Keep the default visual effects verified above, then turn off the three
  // most expensive optional passes only for the software-rendered physics run.
  await page.locator("#fxToggle").click();
  for (const effect of ["ssao", "shadows", "godRays"]) {
    await page.locator('[data-effect="' + effect + '"]').uncheck();
  }
  await page.locator("#fxToggle").click();

  try {
    await page.waitForFunction(() => window.__DRIVELLA_LAB__?.physicsReady === true, null, { timeout: 90000 });
  } catch (error) {
    const diagnostic = await page.evaluate(() => window.__DRIVELLA_LAB__ || null);
    await mkdir("artifacts", { recursive: true });
    await page.screenshot({ path: "artifacts/engine-lab-physics-init-timeout.png" }).catch(() => {});
    throw new Error("Havok did not initialize. Diagnostic: " + JSON.stringify(diagnostic) + " · pageErrors=" + JSON.stringify(pageErrors) + " · " + String(error));
  }
  try {
    await page.waitForFunction(() => window.__DRIVELLA_LAB__?.musicTrackNumbers?.length >= 1,
      null, { timeout: 15000 });
  } catch (error) {
    throw new Error("Numbered music discovery did not complete: "
      + JSON.stringify(await page.evaluate(() => ({
        count: window.__DRIVELLA_LAB__?.musicTrackCount,
        numbers: window.__DRIVELLA_LAB__?.musicTrackNumbers
      }))) + " · " + String(error));
  }

  try {
    await page.waitForFunction(() =>
      window.__DRIVELLA_LAB__?.vehicleReady === true
      && window.__DRIVELLA_LAB__?.vehicleWheelContacts === 4
      && window.__DRIVELLA_LAB__?.vehicleStableFrames >= 24,
      null, { timeout: 90000 }
    );
  } catch (error) {
    const diagnostic = await page.evaluate(() => window.__DRIVELLA_LAB__ || null);
    await mkdir("artifacts", { recursive: true });
    await page.screenshot({ path: "artifacts/engine-lab-vehicle-contact-timeout.png" }).catch(() => {});
    throw new Error("Countach did not settle on four independent wheel contacts. Diagnostic: " + JSON.stringify(diagnostic) + " · pageErrors=" + JSON.stringify(pageErrors) + " · consoleErrors=" + JSON.stringify(browserConsoleErrors) + " · " + String(error));
  }

  // L must operate the complete pop-up headlamp assembly: deploy both
  // modules and automatically energize their projectors without a second key.
  await page.locator("canvas").click({ position: { x: 512, y: 320 } });
  const roadProbeBaseline = await page.evaluate(
    () => window.__DRIVELLA_LAB__?.legacyEffects?.headlightRoadProbeMeasurementCount ?? 0
  );
  await page.keyboard.press("l");
  try {
    await page.waitForFunction(() => {
      const effects = window.__DRIVELLA_LAB__?.legacyEffects;
      return effects?.headlights === true
        && effects?.headlightDeploy >= 0.90
        && effects?.headlightLighting === true
        && effects?.headlightBeamIntensity > 1.5;
    }, null, { timeout: 15000 });
  } catch (error) {
    const diagnostic = await page.evaluate(() => ({
      renderer: window.__DRIVELLA_LAB__?.renderer ?? null,
      legacyEffects: window.__DRIVELLA_LAB__?.legacyEffects ?? null,
      vehicleReady: window.__DRIVELLA_LAB__?.vehicleReady ?? null,
      activeElement: document.activeElement?.tagName ?? null
    }));
    await mkdir("artifacts", { recursive: true });
    await page.screenshot({ path: "artifacts/engine-lab-headlight-key-timeout.png" }).catch(() => {});
    throw new Error("Pop-up headlight key did not deploy the lamps: " + JSON.stringify(diagnostic)
      + " · pageErrors=" + JSON.stringify(pageErrors)
      + " · consoleErrors=" + JSON.stringify(browserConsoleErrors)
      + " · " + String(error));
  }
  const deployedHeadlights = await page.evaluate(() => window.__DRIVELLA_LAB__?.legacyEffects ?? null);
  if (!deployedHeadlights || deployedHeadlights.headlightSourceCount !== 2
      || deployedHeadlights.headlightOpticPartCount !== 12
      || deployedHeadlights.headlightLighting !== true) {
    throw new Error("Pop-up headlights did not deploy and illuminate together from L: " + JSON.stringify(deployedHeadlights));
  }
  // The road-light diagnostic is sampled every 15 render frames. Wait for
  // a fresh measurement after L has opened the lamps and enabled the beams.
  try {
    await page.waitForFunction((baseline) => {
      const effects = window.__DRIVELLA_LAB__?.legacyEffects;
      return (effects?.headlightRoadProbeMeasurementCount ?? 0) > baseline;
    }, roadProbeBaseline, { timeout: 5000 });
  } catch (error) {
    const diagnostic = await page.evaluate(() => window.__DRIVELLA_LAB__?.legacyEffects ?? null);
    throw new Error("Headlight road probe did not produce a fresh sample after the projectors were enabled: "
      + JSON.stringify(diagnostic) + " · " + String(error));
  }

  try {
    await page.waitForFunction(() => {
      const effects = window.__DRIVELLA_LAB__?.legacyEffects;
      return effects?.lensFlareTextureKind === "canvas-png"
        && effects?.lensFlareSpriteCount >= 1
        && effects?.lensFlareTexturesReady === true
        && effects?.frontTurnSignalCount === 2
        && effects?.rearTurnSignalCount === 2
        && effects?.fogLampCount === 2
        && effects?.glassMeshCount === 1
        && effects?.headlampGlowMeshCount === 2
        && effects?.headlampGlowActiveCount === 2
        && effects?.vehicleOutlineMethod === "screen-space-normal-depth"
        && ["GLSL", "WGSL"].includes(effects?.vehicleOutlineShaderLanguage)
        && effects?.vehicleOutlineDepthReference > 0
        && effects?.vehicleOutlineMsaaSamples >= 2
        && effects?.vehicleOutlineMsaaSamples <= 4
        && effects?.vehicleOutlineNormalDepthSamples === 1
        && effects?.vehicleOutlineCoverageTargetReady === true
        && effects?.vehicleOutlineCoverageRenderListCount === effects?.vehicleOutlineMeshCount
        && effects?.vehicleOutlineCoveragePassCount > 0
        && effects?.vehicleOutlineNormalDepthSampling === "nearest"
        && effects?.vehicleOutlineCoverageSampling === "bilinear"
        && effects?.vehicleOutlineLinearSampling === true
        && effects?.vehicleOutlineMaskSampling === "nearest-normal-depth+bilinear-msaa-coverage"
        && effects?.vehicleOutlineSampleRadiusPixels === 0.92
        && effects?.vehicleOutlineInkOpacity === 0.84
        && effects?.vehicleMirrorMeshCount === 2
        && effects?.vehicleMirrorMeshNames?.includes("countach-sideMirror_bodyPlastic")
        && effects?.vehicleMirrorMeshNames?.includes("countach-sideMirror_bodyPlastic-left")
        && effects?.vehicleOutlineRenderTargetReady === true
        && effects?.vehicleOutlinePostProcessCreated === true
        && effects?.vehicleOutlinePostProcessReady === true
        && effects?.vehicleOutlinePostProcessAttached === true
        && effects?.vehicleOutlineMeshCount >= 20
        && effects?.vehicleOutlineRenderListCount === effects?.vehicleOutlineMeshCount
        && effects?.vehicleOutlineRenderPassMeshCount === effects?.vehicleOutlineMeshCount
        && effects?.vehicleOutlineMeshNames?.includes("countach-bodyPaint")
        && effects?.vehicleOutlineMeshNames?.includes("countach-popup-hood-cap-L")
        && effects?.vehicleOutlineMeshNames?.includes("countach-popup-hood-cap-R")
        && effects?.vehicleOutlineMeshNames?.filter((name) => /_tyre$/.test(name)).length === 4
        && effects?.vehicleOutlineRenderPassCount > 0
        && effects?.vehicleOutlineMaterialRestoreCount >= effects?.vehicleOutlineMeshCount * 2
        && effects?.vehicleOutlineMaterialsRestored === true
        && effects?.vehicleOutlinePendingMaterialRestoreCount === 0
        && effects?.vehicleOutlineLegacyRenderPassMeshCount === 0
        && effects?.vehicleOutlineEdgeRendererMeshCount === 0
        && effects?.glassDiffuseColor?.every((channel) => channel <= 0.04)
        && (effects?.tailLampEmissive?.[0] ?? 0) > 0.3;
    }, null, { timeout: 12000 });
  } catch (error) {
    const diagnostic = await page.evaluate(() => ({
      legacyEffects: window.__DRIVELLA_LAB__?.legacyEffects ?? null,
      legacyEffectsErrors: window.__DRIVELLA_LAB__?.legacyEffects?.errors ?? [],
      vehicle: {
        ready: window.__DRIVELLA_LAB__?.vehicleReady,
        x: window.__DRIVELLA_LAB__?.vehicleX,
        z: window.__DRIVELLA_LAB__?.vehicleZ
      }
    }));
    await mkdir("artifacts", { recursive: true });
    await page.screenshot({ path: "artifacts/engine-lab-lamp-flare-anchor-timeout.png" }).catch(() => {});
    throw new Error("Lamp flare world-anchor test timed out: " + JSON.stringify(diagnostic) + " · " + String(error));
  }
  const illuminatedState = await page.evaluate(() => ({
    effects: window.__DRIVELLA_LAB__?.legacyEffects ?? null,
    roadMaxSimultaneousLights: window.__DRIVELLA_LAB__?.roadMaxSimultaneousLights ?? 0,
    roadMarkingChunks: window.__DRIVELLA_LAB__?.roadMarkingChunks ?? 0,
    neonFenceChunks: window.__DRIVELLA_LAB__?.roadCurbChunks ?? 0
  }));
  const illuminatedHeadlights = illuminatedState.effects;
  const invalidHeadlightBeams = (illuminatedHeadlights?.headlightBeams ?? []).filter((beam) =>
    beam.intensity < 1.5 || beam.positionDistance > 4.0 || beam.forwardAlignment < 0.82 || beam.directionY > -0.05
  );
  const invalidLampFlareScreenPositions = (illuminatedHeadlights?.lampFlareAnchors ?? []).filter((anchor) => {
    if (!anchor.visible) return false;
    const screen = anchor.screenPosition;
    return !Array.isArray(screen) || screen.length !== 3
      || !screen.every(Number.isFinite)
      || screen[0] < -0.08 || screen[0] > 1.08
      || screen[1] < -0.08 || screen[1] > 1.08
      || screen[2] <= 0 || screen[2] >= 1;
  });
  const invalidLampFlareColors = (illuminatedHeadlights?.lampFlareAnchors ?? []).filter((anchor) => {
    const [r, g, b] = anchor.color ?? [];
    if (![r, g, b].every(Number.isFinite) || !anchor.colorSource) return true;
    if (anchor.name.startsWith("headlamp-")) return !(b >= 0.95 && g >= 0.30 && g <= 0.60 && r <= 0.15);
    if (anchor.name.startsWith("fog-")) return !(b >= g && g >= r);
    if (anchor.name.startsWith("front-signal-") || anchor.name.startsWith("rear-signal-")) return !(r > g && g > b);
    if (anchor.name.startsWith("tail-")) return !(r > g * 3 && r > b * 3);
    return true;
  });
  const invalidLampFlareRendering = (illuminatedHeadlights?.lampFlareAnchors ?? []).filter((anchor) =>
    // The restored default chase camera sits behind the car, so the forward
    // projectors correctly face away and their diffraction billboards are
    // camera-angle culled. Their source/texture/depth binding must still exist.
    !anchor.textureAttached
    || !anchor.renderOnTop
  );
  const invalidHeadlampCoreColors = (illuminatedHeadlights?.headlampCoreEmissive ?? []).filter(([r, g, b]) =>
    !(b >= 0.78 && g <= 0.15 && r <= 0.04 && b > g * 5 && g > r * 2)
  );
  const invalidHeadlampSpecularColors = (illuminatedHeadlights?.headlampCoreSpecular ?? []).filter(([r, g, b]) =>
    !(b >= 0.14 && g <= 0.04 && r <= 0.008 && b > g * 3 && g > r * 2)
  );
  const invalidHeadlampGlowColors = (illuminatedHeadlights?.headlampGlowColors ?? []).filter((color) =>
    !Array.isArray(color) || color.length !== 3
      || !(color[2] >= 0.90 && color[1] <= 0.12 && color[0] <= 0.02 && color[2] > color[1] * 6)
  );
  if (invalidLampFlareScreenPositions.length || invalidLampFlareColors.length || invalidLampFlareRendering.length
      || invalidHeadlampCoreColors.length || invalidHeadlampSpecularColors.length
      || invalidHeadlampGlowColors.length || illuminatedHeadlights?.headlampGlowColors?.length !== 2
      || illuminatedHeadlights?.headlampFlareTextureReady !== true) {
    throw new Error("Vehicle lamp starbursts/core/glow must preserve the correct saturated lamp colors: "
      + JSON.stringify({
        invalidLampFlareScreenPositions, invalidLampFlareColors, invalidLampFlareRendering,
        invalidHeadlampCoreColors, invalidHeadlampSpecularColors, invalidHeadlampGlowColors,
        headlampFlareTextureReady: illuminatedHeadlights?.headlampFlareTextureReady
      }));
  }
  await mkdir("artifacts", { recursive: true });
  // Capture the active projectors before the independent road-probe acceptance
  // checks, so the optics remain inspectable even if a physics diagnostic fails.
  await page.screenshot({ path: "artifacts/engine-lab-popup-headlights-preview.png" });

  // A/B isolate the diffraction post-process from all other blue lamp glow.
  await page.locator("#fxToggle").click();
  await page.locator('[data-effect="lensFlares"]').uncheck();
  await page.locator("#fxToggle").click();
  await page.waitForFunction(() => {
    const effects = window.__DRIVELLA_LAB__?.legacyEffects;
    return effects?.lensFlares === false && effects?.lampDiffractionSourceCount === 0;
  }, null, { timeout: 5000 });
  await page.screenshot({ path: "artifacts/engine-lab-lamp-flares-disabled.png" });
  await page.locator("#fxToggle").click();
  await page.locator('[data-effect="lensFlares"]').check();
  await page.locator("#fxToggle").click();
  await page.waitForFunction(() => {
    const effects = window.__DRIVELLA_LAB__?.legacyEffects;
    // In the default rear chase view, forward-facing headlamp stars are
    // correctly culled; the two rear lamps remain visible diffraction sources.
    return effects?.lensFlares === true && effects?.lampDiffractionSourceCount >= 2;
  }, null, { timeout: 5000 });
  if (illuminatedHeadlights?.headlightSourceCount !== 2 || illuminatedHeadlights?.headlightOpticPartCount !== 12
      || illuminatedHeadlights.headlightBeamIntensity < 1.5 || illuminatedHeadlights.headlightBeams?.length !== 2
      || invalidHeadlightBeams.length || !illuminatedHeadlights.headlightRoadPlugin
      || !illuminatedHeadlights.headlightRoadPluginActive
      || illuminatedHeadlights.headlightRoadMeshCount < 1
      || illuminatedHeadlights.headlightRoadObservableBindCount < 1
      || illuminatedHeadlights.headlightRoadUniformBindCount < 1
      || illuminatedHeadlights.headlightRoadIntensity < 4.6
      || illuminatedHeadlights.headlightRoadProbeEnergy < 0
      || illuminatedHeadlights.headlightRoadProbeEnergy > 0.48
      || illuminatedHeadlights.headlightRoadDirectionY > -0.05
      || illuminatedHeadlights.lensFlareTextureKind !== "canvas-png"
      || illuminatedHeadlights.lensFlareSpriteCount < 1
      || !illuminatedHeadlights.lensFlareTexturesReady
      || illuminatedHeadlights.frontTurnSignalCount !== 2
      || illuminatedHeadlights.rearTurnSignalCount !== 2
      || illuminatedHeadlights.fogLampCount !== 2
      || illuminatedHeadlights.glassMeshCount !== 1
      || illuminatedHeadlights.headlampGlowMeshCount !== 2
      || illuminatedHeadlights.headlampGlowActiveCount !== 2
      || illuminatedHeadlights.vehicleOutlineMethod !== "screen-space-normal-depth"
      || !["GLSL", "WGSL"].includes(illuminatedHeadlights.vehicleOutlineShaderLanguage)
      || illuminatedHeadlights.vehicleOutlineDepthReference <= 0
      || illuminatedHeadlights.vehicleOutlineMsaaSamples < 2
      || illuminatedHeadlights.vehicleOutlineMsaaSamples > 4
      || illuminatedHeadlights.vehicleOutlineNormalDepthSamples !== 1
      || illuminatedHeadlights.vehicleOutlineCoverageTargetReady !== true
      || illuminatedHeadlights.vehicleOutlineCoverageRenderListCount !== illuminatedHeadlights.vehicleOutlineMeshCount
      || illuminatedHeadlights.vehicleOutlineCoveragePassCount <= 0
      || illuminatedHeadlights.vehicleOutlineNormalDepthSampling !== "nearest"
      || illuminatedHeadlights.vehicleOutlineCoverageSampling !== "bilinear"
      || illuminatedHeadlights.vehicleOutlineLinearSampling !== true
      || illuminatedHeadlights.vehicleOutlineMaskSampling !== "nearest-normal-depth+bilinear-msaa-coverage"
      || illuminatedHeadlights.vehicleOutlineSampleRadiusPixels !== 0.92
      || illuminatedHeadlights.vehicleOutlineInkOpacity !== 0.84
      || illuminatedHeadlights.vehicleMirrorMeshCount !== 2
      || !illuminatedHeadlights.vehicleMirrorMeshNames?.includes("countach-sideMirror_bodyPlastic")
      || !illuminatedHeadlights.vehicleMirrorMeshNames?.includes("countach-sideMirror_bodyPlastic-left")
      || illuminatedHeadlights.vehicleOutlineRenderTargetReady !== true
      || illuminatedHeadlights.vehicleOutlinePostProcessCreated !== true
      || illuminatedHeadlights.vehicleOutlinePostProcessReady !== true
      || illuminatedHeadlights.vehicleOutlinePostProcessAttached !== true
      || illuminatedHeadlights.vehicleOutlineMeshCount < 20
      || illuminatedHeadlights.vehicleOutlineRenderListCount !== illuminatedHeadlights.vehicleOutlineMeshCount
      || illuminatedHeadlights.vehicleOutlineRenderPassMeshCount !== illuminatedHeadlights.vehicleOutlineMeshCount
      || !illuminatedHeadlights.vehicleOutlineMeshNames?.includes("countach-bodyPaint")
      || !illuminatedHeadlights.vehicleOutlineMeshNames?.includes("countach-popup-hood-cap-L")
      || !illuminatedHeadlights.vehicleOutlineMeshNames?.includes("countach-popup-hood-cap-R")
      || illuminatedHeadlights.vehicleOutlineMeshNames?.filter((name) => /_tyre$/.test(name)).length !== 4
      || illuminatedHeadlights.vehicleOutlineRenderPassCount <= 0
      || illuminatedHeadlights.vehicleOutlineMaterialRestoreCount < illuminatedHeadlights.vehicleOutlineMeshCount * 2
      || illuminatedHeadlights.vehicleOutlineMaterialsRestored !== true
      || illuminatedHeadlights.vehicleOutlinePendingMaterialRestoreCount !== 0
      || illuminatedHeadlights.vehicleOutlineLegacyRenderPassMeshCount !== 0
      || illuminatedHeadlights.vehicleOutlineEdgeRendererMeshCount !== 0
|| !illuminatedHeadlights.headlightRoadPluginGlslCompatible
      || !illuminatedHeadlights.headlightRoadPluginWgslCompatible
      || !illuminatedHeadlights.glassDiffuseColor?.every((channel) => channel <= 0.04)
      || illuminatedState.roadMarkingChunks < 1
      || illuminatedState.neonFenceChunks < 1
      || (illuminatedHeadlights.tailLampEmissive?.[0] ?? 0) < 0.3
      || illuminatedState.roadMaxSimultaneousLights !== 10) {
    throw new Error("Both pop-up projectors and the dedicated road shader must be active, correctly aimed and bound: "
      + JSON.stringify({ illuminatedHeadlights, invalidHeadlightBeams, roadMaxSimultaneousLights: illuminatedState.roadMaxSimultaneousLights, pageErrors, browserConsoleErrors }));
  }
  await page.keyboard.press("l");
  await page.waitForFunction(() => {
    const effects = window.__DRIVELLA_LAB__?.legacyEffects;
    return effects?.headlights === false
      && effects?.headlightDeploy <= 0.1
      && effects?.headlightLighting === false
      && effects?.headlightBeamIntensity <= 0.01;
  }, null, { timeout: 15000 });
  console.log("POP-UP HEADLIGHTS PASS", JSON.stringify({ deployedHeadlights, illuminatedHeadlights }));

  try {
    await page.waitForFunction(() => window.__DRIVELLA_LAB__?.probeStableFrames >= 30, null, { timeout: 60000 });
  } catch (error) {
    const diagnostic = await page.evaluate(() => window.__DRIVELLA_LAB__ || null);
    await mkdir("artifacts", { recursive: true });
    await page.screenshot({ path: "artifacts/engine-lab-physics-timeout.png" }).catch(() => {});
    throw new Error("Terrain collision probe did not settle. Diagnostic: " + JSON.stringify(diagnostic) + " · " + String(error));
  }
  try {
    await page.waitForFunction(() => window.__DRIVELLA_LAB__?.roadProbeStableFrames >= 30, null, { timeout: 60000 });
  } catch (error) {
    const diagnostic = await page.evaluate(() => window.__DRIVELLA_LAB__ || null);
    await mkdir("artifacts", { recursive: true });
    await page.screenshot({ path: "artifacts/engine-lab-road-physics-timeout.png" }).catch(() => {});
    throw new Error("Road asphalt collision probe did not settle. Diagnostic: " + JSON.stringify(diagnostic) + " · " + String(error));
  }
  const sampleVehicle = () => page.evaluate(() => {
    const s=window.__DRIVELLA_LAB__;
    return {
      x:s.vehicleX,z:s.vehicleZ,yaw:s.vehicleYaw,unwrappedYaw:s.vehicleUnwrappedYaw,
      bodyMass:s.vehicleBodyMass,gravityFactor:s.vehicleGravityFactor,physicsStep:s.vehiclePhysicsStep,physicsSubStep:s.vehiclePhysicsSubStep,physicsTicks:s.vehiclePhysicsTicks,
      engineTimeStepMs:s.vehicleEngineTimeStepMs,deterministicLockstep:s.vehicleDeterministicLockstep,lockstepMaxSteps:s.vehicleLockstepMaxSteps,
      yawTurns:s.vehicleYawTurns,speedKmh:s.vehicleSpeedKmh,forwardSpeed:s.vehicleForwardSpeed,
      lateralSpeed:s.vehicleLateralSpeed,slipDegrees:s.vehicleSlipAngleDegrees,
      rearSlipDegrees:s.vehicleRearSlipAngleDegrees,yawRate:s.vehicleYawRate,
      steer:s.vehicleSteer,contacts:s.vehicleWheelContacts,handbrake:s.vehicleHandbrake,roll:s.vehicleRoll,pitch:s.vehiclePitch,pitchRate:s.vehiclePitchRate,pitchTorque:s.vehiclePitchTorque,stabilityEnabled:s.vehicleStabilityEnabled,stabilityActive:s.vehicleStabilityActive,stabilityBrakeForce:s.vehicleStabilityBrakeForce,stabilityBrakeSide:s.vehicleStabilityBrakeSide,stabilityYawTorque:s.vehicleStabilityYawTorque,targetYawRate:s.vehicleTargetYawRate,yawRateError:s.vehicleYawRateError,stabilitySlipDegrees:s.vehicleStabilitySlipAngleDegrees,tractionControlActive:s.vehicleTractionControlActive,tractionControlReduction:s.vehicleTractionControlReduction,parked:s.vehicleParked,
      driveRequested:s.vehicleDriveRequested,totalSpringLoad:s.vehicleTotalSpringLoad,rearLongitudinalForce:s.vehicleRearLongitudinalForce,totalLongitudinalForce:s.vehicleTotalLongitudinalForce,
      velocityX:s.vehicleVelocityX,velocityY:s.vehicleVelocityY,velocityZ:s.vehicleVelocityZ,
      maxCompression:s.vehicleMaxSuspensionCompression,averageCompression:s.vehicleAverageSuspensionCompression,
      wheels:s.vehicleWheelDiagnostics?.map(w=>({key:w.key,compression:w.compression,springForce:w.springForce,damperForce:w.damperForce,bumpForce:w.bumpForce,rawSpringForce:w.rawSpringForce,anchorX:w.anchorX,anchorY:w.anchorY,anchorZ:w.anchorZ,wheelCenterX:w.wheelCenterX,wheelCenterY:w.wheelCenterY,wheelCenterZ:w.wheelCenterZ,lateralOffset:w.lateralOffset,suspensionTravel:w.suspensionTravel,suspensionVelocity:w.suspensionVelocity,longitudinalForce:w.longitudinalForce,suspensionLength:w.suspensionLength,pointVelocityY:w.pointVelocityY,contactY:w.contactY})) ,
      lampFlareAnchors:s.legacyEffects?.lampFlareAnchors ?? [],lampFlareAnchoringMaxError:s.legacyEffects?.lampFlareAnchoringMaxError ?? null,
      bottomClearance:s.vehicleRoadBodyBottomClearance,appliedForceX:s.vehicleAppliedForceX,appliedForceZ:s.vehicleAppliedForceZ,
      forwardX:s.vehicleForwardX,forwardZ:s.vehicleForwardZ,roadY:s.vehicleRoadSurfaceY,roadDistance:s.vehicleRoadDistance,
      spawnX:s.vehicleSpawnX,spawnZ:s.vehicleSpawnZ,spawnGrade:s.vehicleSpawnGrade,spawnSignedGrade:s.vehicleSpawnSignedGrade,gradeMode:s.vehicleGradeTestMode,spawnToProbe:s.vehicleSpawnDistanceFromRoadProbe,
      bodyBottomClearance:s.vehicleRoadBodyBottomClearance,wheelDiagnostics:s.vehicleWheelDiagnostics
    };
  });
  const setHandbrakeInput=pressed=>page.evaluate(pressed=>{
    window.dispatchEvent(new KeyboardEvent(pressed?"keydown":"keyup",{
      key:" ",code:"Space",bubbles:true,cancelable:true
    }));
  },pressed);
  const beforeDrive=await sampleVehicle();
  await page.evaluate(()=>{window.__DRIVELLA_LAB__.capturePhysicsHistory=true;});
  if(beforeDrive.speedKmh>1.0||beforeDrive.parked!==true||beforeDrive.contacts!==4)throw new Error("Vehicle must remain parked with four wheel ray contacts before driver input: "+JSON.stringify(beforeDrive));
  if(Math.abs(beforeDrive.bodyMass-1250)>.5||Math.abs(beforeDrive.gravityFactor-1)>.001)throw new Error("Havok vehicle mass/gravity mismatch: "+JSON.stringify(beforeDrive));
  if(Math.abs(beforeDrive.physicsStep-1/60)>.00001||Math.abs(beforeDrive.physicsSubStep)>.001||Math.abs(beforeDrive.engineTimeStepMs-1000/60)>.02||beforeDrive.deterministicLockstep!==true||beforeDrive.lockstepMaxSteps!==4)throw new Error("Babylon Engine and Havok are not using bounded deterministic 60 Hz lockstep: "+JSON.stringify(beforeDrive));
  // Controlled A/B render captures: keep the scene, vehicle pose and camera fixed,
  // then disable one visual layer at a time. Restore the exact initial checkbox state
  // after every capture so this diagnostic never changes the player's saved setup.
  const fxInputs = page.locator('#fxPanel input[data-effect]');
  const fxDefaults = await fxInputs.evaluateAll(inputs => inputs.map(input => ({
    name: input.dataset.effect,
    checked: input.checked
  })));
  const setFx = async (name, enabled) => {
    const input = page.locator('#fxPanel input[data-effect="' + name + '"]');
    const current = await input.isChecked();
    if (current !== enabled) {
      if (enabled) await input.check();
      else await input.uncheck();
    }
  };
  const restoreFxDefaults = async () => {
    for (const item of fxDefaults) await setFx(item.name, item.checked);
  };
  await page.keyboard.press("3");
  await page.waitForFunction(() => {
    const cameraState = window.__DRIVELLA_LAB__;
    return cameraState?.cameraMode === 2
      && cameraState.cameraFollowReady === true
      && cameraState.cameraFollowFinite === true
      && Number.isFinite(cameraState.cameraClearanceDistance)
      && (!cameraState.cameraOccluded || cameraState.cameraClearanceDistance >= 0.75);
  });
  await page.waitForTimeout(220);
  await page.keyboard.press("F4");
  await page.waitForFunction(() =>
    document.querySelector("#fxPanel")?.getAttribute("aria-hidden") === "false"
  );
  await page.waitForTimeout(250);
  await page.screenshot({ path: "artifacts/engine-lab-fx-baseline-wide.png" });
  const fxScenarios = [
    { name: "no-atmosphere", off: ["atmosphere"] },
    { name: "no-horizon-sun", off: ["sun"] },
    { name: "no-ssao", off: ["ssao"] },
    { name: "no-god-rays", off: ["godRays"] },
    { name: "no-lens-flares", off: ["lensFlares"] },
    { name: "no-transparent-atmosphere-stack", off: ["sun", "atmosphere", "godRays", "lensFlares"] }
  ];
  for (const scenario of fxScenarios) {
    await restoreFxDefaults();
    for (const effect of scenario.off) await setFx(effect, false);
    await page.waitForTimeout(260);
    await page.screenshot({ path: "artifacts/engine-lab-fx-" + scenario.name + ".png" });
  }
  await restoreFxDefaults();
  await page.waitForTimeout(260);
  await page.keyboard.press("F4");
  await page.waitForFunction(() =>
    document.querySelector("#fxPanel")?.getAttribute("aria-hidden") === "true"
  );
  // Restore the standard close-chase camera before downstream smoke assertions.
  await page.keyboard.press("2");
  await page.waitForFunction(() => {
    const cameraState = window.__DRIVELLA_LAB__;
    return cameraState?.cameraMode === 1
      && cameraState.cameraModeLabel === "CLOSE CHASE"
      && cameraState.cameraFollowReady === true
      && cameraState.cameraFollowFinite === true;
  });
  await page.waitForTimeout(180);
  console.log("RENDER FX A-B PASS", JSON.stringify({
    captured: ["baseline-wide", ...fxScenarios.map(scenario => scenario.name)],
    restoredInitialFxState: fxDefaults
  }));

  const handlingSamples={beforeDrive};
  await page.keyboard.down("w");
  await page.waitForTimeout(180);
  handlingSamples.accelerationT180=await sampleVehicle();
  if(handlingSamples.accelerationT180.contacts!==4)throw new Error("Vehicle lost a real Havok wheel ray contact immediately after PARKED-to-DYNAMIC: "+JSON.stringify(handlingSamples.accelerationT180));
  await page.waitForTimeout(320);
  handlingSamples.accelerationT500=await sampleVehicle();
  await page.waitForTimeout(500);
  handlingSamples.accelerationT1000=await sampleVehicle();
  if (handlingSamples.accelerationT1000.lampFlareAnchors.length !== 10
      || handlingSamples.accelerationT1000.lampFlareAnchoringMaxError >= 0.001
      || handlingSamples.accelerationT1000.lampFlareAnchors.some((anchor) => !anchor.sourceResolved || anchor.error >= 0.001)) {
    throw new Error("Lamp starbursts detached from their source meshes while the vehicle was moving: "
      + JSON.stringify(handlingSamples.accelerationT1000.lampFlareAnchors));
  }
  const accelerationSweep=[];
  for(let i=0;i<8;i++){
    await page.waitForTimeout(100);
    accelerationSweep.push(await sampleVehicle());
  }
  handlingSamples.accelerationSweep=accelerationSweep;
  const accelerationStability=[handlingSamples.accelerationT180,handlingSamples.accelerationT500,handlingSamples.accelerationT1000,...accelerationSweep];
  const maxPitchDelta=Math.max(...accelerationStability.map(sample=>Math.abs(sample.pitch-beforeDrive.pitch)));
  const maxPitchRate=Math.max(...accelerationStability.map(sample=>Math.abs(sample.pitchRate)));
  const maxWheelLateralOffset=Math.max(...accelerationStability.flatMap(sample=>(sample.wheels??[]).map(wheel=>wheel.lateralOffset??Infinity)));
  const minContacts=Math.min(...accelerationStability.map(sample=>sample.contacts));
  const physicsHistory=await page.evaluate(()=>window.__DRIVELLA_LAB__?.vehiclePhysicsHistory??[]);
  const maxAbsSuspensionVelocity=Math.max(0,...physicsHistory.flatMap(sample=>(sample.wheels??[]).map(wheel=>Math.abs(wheel.suspensionVelocity??0))));
  const maxAbsLongitudinalJerk=Math.max(0,...physicsHistory.map(sample=>Math.abs(sample.forwardJerk??0)));
  let maxSpringForceStep=0,maxLongitudinalForceStep=0;
  for(let i=1;i<physicsHistory.length;i++)for(const wheel of physicsHistory[i].wheels??[]){
    const previous=physicsHistory[i-1].wheels?.find(item=>item.key===wheel.key);
    if(!previous)continue;
    maxSpringForceStep=Math.max(maxSpringForceStep,Math.abs((wheel.springForce??0)-(previous.springForce??0)));
    maxLongitudinalForceStep=Math.max(maxLongitudinalForceStep,Math.abs((wheel.longitudinalForce??0)-(previous.longitudinalForce??0)));
  }
  if(minContacts!==4||maxPitchDelta>.18||maxPitchRate>3.5||maxWheelLateralOffset>.003){
    throw new Error("Suspension/acceleration stability failed: "+JSON.stringify({
      minContacts,maxPitchDelta,maxPitchRate,maxWheelLateralOffset,accelerationStability
    }));
  }
  console.log("VEHICLE SUSPENSION STABILITY PASS",JSON.stringify({
    minContacts,maxPitchDelta,maxPitchRate,maxWheelLateralOffset,
    physicsHistorySamples:physicsHistory.length,maxAbsSuspensionVelocity,maxAbsLongitudinalJerk,maxSpringForceStep,maxLongitudinalForceStep,
    driveRampSamples:accelerationStability.map(sample=>({speedKmh:sample.speedKmh,pitch:sample.pitch,pitchRate:sample.pitchRate,driveRequested:sample.driveRequested}))
  }));
  await mkdir("artifacts", { recursive: true });
  await page.screenshot({ path: "artifacts/engine-lab-lamp-flare-follow-preview.png" });
  await page.waitForTimeout(500);
  handlingSamples.acceleration=await sampleVehicle();
  await page.keyboard.up("w");
  await page.keyboard.down("s");
  await page.waitForTimeout(220);
  await page.keyboard.up("s");
  handlingSamples.preCorner=await sampleVehicle();
  await page.locator("#renderCanvas").evaluate(canvas=>{canvas.tabIndex=0;canvas.focus();});
  await page.keyboard.down("d");
  await page.waitForFunction(()=>window.__DRIVELLA_LAB__?.vehicleSteer>.2,
    null,{timeout:5000});
  await page.waitForTimeout(500);
  handlingSamples.corner=await sampleVehicle();
  await setHandbrakeInput(true);
  await page.waitForFunction(()=>window.__DRIVELLA_LAB__?.vehicleHandbrake===true,null,{timeout:3000});
  await page.waitForTimeout(240);
  handlingSamples.handbrake=await sampleVehicle();
  await page.keyboard.up("d");
  await setHandbrakeInput(false);
  await page.waitForFunction(()=>window.__DRIVELLA_LAB__?.vehicleHandbrake===false,null,{timeout:3000});
  await page.keyboard.down("a");
  await page.waitForTimeout(450);
  handlingSamples.countersteer=await sampleVehicle();
  await page.keyboard.up("a");
  if(handlingSamples.corner.stabilityEnabled!==true||handlingSamples.corner.stabilityActive!==true){
    throw new Error("ESP drift guard did not intervene during a normal non-handbrake corner: "+JSON.stringify(handlingSamples.corner));
  }
  if(Math.abs(handlingSamples.corner.rearSlipDegrees)>5.5){
    throw new Error("Normal steering exceeded the rear-axle slip envelope: "+JSON.stringify(handlingSamples.corner));
  }
  if(handlingSamples.handbrake.handbrake!==true||handlingSamples.handbrake.stabilityEnabled!==false||handlingSamples.handbrake.stabilityBrakeForce!==0
      ||handlingSamples.handbrake.tractionControlActive!==false){
    throw new Error("Handbrake must release ESC/TCS intervention to permit an intentional rear slide: "+JSON.stringify(handlingSamples.handbrake));
  }
  if(Math.abs(handlingSamples.handbrake.rearSlipDegrees)<Math.abs(handlingSamples.corner.rearSlipDegrees)+2.5){
    throw new Error("Handbrake did not create a clearly larger slip angle than normal steering: "+JSON.stringify({
      normalRearSlipDegrees:handlingSamples.corner.rearSlipDegrees,handbrakeRearSlipDegrees:handlingSamples.handbrake.rearSlipDegrees,normalCorner:handlingSamples.corner,handbrake:handlingSamples.handbrake
    }));
  }
  console.log("DRIFT GUARD / HANDBRAKE SPLIT PASS",JSON.stringify({
    normalSlipDegrees:handlingSamples.corner.slipDegrees,
    handbrakeSlipDegrees:handlingSamples.handbrake.slipDegrees,
    normalRearSlipDegrees:handlingSamples.corner.rearSlipDegrees,
    handbrakeRearSlipDegrees:handlingSamples.handbrake.rearSlipDegrees,
    normalStabilityActive:handlingSamples.corner.stabilityActive,
    handbrakeStabilityEnabled:handlingSamples.handbrake.stabilityEnabled,
    handbrakeTractionControlActive:handlingSamples.handbrake.tractionControlActive
  }));
  await page.keyboard.up("w");

  await page.keyboard.down("w");
  await page.waitForTimeout(250);
  const spinStart=await sampleVehicle();
  await page.keyboard.down("w");
  await page.keyboard.down("d");
  await setHandbrakeInput(true);
  await page.waitForFunction(()=>window.__DRIVELLA_LAB__?.vehicleHandbrake===true,null,{timeout:3000});
  await page.waitForTimeout(180);
  await setHandbrakeInput(false);
  await page.waitForFunction(()=>window.__DRIVELLA_LAB__?.vehicleHandbrake===false,null,{timeout:3000});
  await page.waitForTimeout(700);
  handlingSamples.spin=await sampleVehicle();
  await setHandbrakeInput(false);
  await page.waitForFunction(()=>window.__DRIVELLA_LAB__?.vehicleHandbrake===false,null,{timeout:3000});
  await page.keyboard.up("d");
  await page.keyboard.up("w");
  await page.keyboard.down("s");
  await page.waitForTimeout(800);
  await page.keyboard.up("s");
  await page.waitForTimeout(250);
  const finalVehicle=await sampleVehicle();
  console.log("VEHICLE HANDLING PHASES",JSON.stringify({
    ...handlingSamples,
    spinStart,
    spinYawDelta:finalVehicle.unwrappedYaw-spinStart.unwrappedYaw,
    finalVehicle
  }));

  const state = await page.evaluate(() => ({
    cameraKeyboardEnabled: window.__DRIVELLA_LAB__.cameraKeyboardEnabled,
    cameraMode: window.__DRIVELLA_LAB__.cameraMode,
    cameraModeLabel: window.__DRIVELLA_LAB__.cameraModeLabel,
    cameraDebugMode: window.__DRIVELLA_LAB__.cameraDebugMode,
    cameraFollowReady: window.__DRIVELLA_LAB__.cameraFollowReady,
    cameraFollowFinite: window.__DRIVELLA_LAB__.cameraFollowFinite,
    cameraFollowAlpha: window.__DRIVELLA_LAB__.cameraFollowAlpha,
    cameraFollowBeta: window.__DRIVELLA_LAB__.cameraFollowBeta,
    cameraFollowRadius: window.__DRIVELLA_LAB__.cameraFollowRadius,
    audioReady: window.__DRIVELLA_LAB__.audioReady,
    audioContextState: window.__DRIVELLA_LAB__.audioContextState,
    musicTrackCount: window.__DRIVELLA_LAB__.musicTrackCount,
    musicTrackNumbers: window.__DRIVELLA_LAB__.musicTrackNumbers,
    currentMusicTrack: window.__DRIVELLA_LAB__.currentMusicTrack,
    musicEnabled: window.__DRIVELLA_LAB__.musicEnabled,
    sfxEnabled: window.__DRIVELLA_LAB__.sfxEnabled,
    neonGlowReady: window.__DRIVELLA_LAB__.neonGlowReady,
    terrainGridChunks: window.__DRIVELLA_LAB__.terrainGridChunks,
    terrainGridMeshCount: window.__DRIVELLA_LAB__.terrainGridMeshCount,
    terrainColliderMeshCount: window.__DRIVELLA_LAB__.terrainColliderMeshCount,
    terrainColliderBodyCount: window.__DRIVELLA_LAB__.terrainColliderBodyCount,
    terrainCollisionHoleChunks: window.__DRIVELLA_LAB__.terrainCollisionHoleChunks,
    terrainCollisionHoleTriangles: window.__DRIVELLA_LAB__.terrainCollisionHoleTriangles,
    terrainColliderInvalidBodyCount: window.__DRIVELLA_LAB__.terrainColliderInvalidBodyCount,
    terrainColliderBindingValid: window.__DRIVELLA_LAB__.terrainColliderBindingValid,
    renderer: window.__DRIVELLA_LAB__.renderer,
    frames: window.__DRIVELLA_LAB__.frames,
    legacyEffectsReady: window.__DRIVELLA_LAB__.legacyEffectsReady,
    legacyEffects: window.__DRIVELLA_LAB__.legacyEffects,
    roadCurbChunks: window.__DRIVELLA_LAB__.roadCurbChunks,
    physicsMode: window.__DRIVELLA_LAB__.physicsMode,
    vehicleReady:window.__DRIVELLA_LAB__.vehicleReady,vehicleWheelbase:window.__DRIVELLA_LAB__.vehicleWheelbase,
    vehicleTrack:window.__DRIVELLA_LAB__.vehicleTrack,vehicleWheelRadius:window.__DRIVELLA_LAB__.vehicleWheelRadius,
    vehicleWheelContacts:window.__DRIVELLA_LAB__.vehicleWheelContacts,vehicleStableFrames:window.__DRIVELLA_LAB__.vehicleStableFrames,
    vehicleSpeedKmh:window.__DRIVELLA_LAB__.vehicleSpeedKmh,vehicleRoll:window.__DRIVELLA_LAB__.vehicleRoll,
    vehiclePitch:window.__DRIVELLA_LAB__.vehiclePitch,vehicleYaw:window.__DRIVELLA_LAB__.vehicleYaw,
    vehicleX:window.__DRIVELLA_LAB__.vehicleX,vehicleY:window.__DRIVELLA_LAB__.vehicleY,vehicleZ:window.__DRIVELLA_LAB__.vehicleZ,
    vehicleBodyMass:window.__DRIVELLA_LAB__.vehicleBodyMass,vehicleGravityFactor:window.__DRIVELLA_LAB__.vehicleGravityFactor,
    vehiclePhysicsStep:window.__DRIVELLA_LAB__.vehiclePhysicsStep,vehiclePhysicsSubStep:window.__DRIVELLA_LAB__.vehiclePhysicsSubStep,
    vehicleEngineTimeStepMs:window.__DRIVELLA_LAB__.vehicleEngineTimeStepMs,vehicleDeterministicLockstep:window.__DRIVELLA_LAB__.vehicleDeterministicLockstep,vehicleLockstepMaxSteps:window.__DRIVELLA_LAB__.vehicleLockstepMaxSteps,
    vehicleDriveRequested:window.__DRIVELLA_LAB__.vehicleDriveRequested,vehicleTotalSpringLoad:window.__DRIVELLA_LAB__.vehicleTotalSpringLoad,
    vehicleRoadSurfaceY:window.__DRIVELLA_LAB__.vehicleRoadSurfaceY,vehicleRoadDistance:window.__DRIVELLA_LAB__.vehicleRoadDistance,vehicleRoadBodyBottomClearance:window.__DRIVELLA_LAB__.vehicleRoadBodyBottomClearance,
    vehicleVelocityX:window.__DRIVELLA_LAB__.vehicleVelocityX,vehicleVelocityY:window.__DRIVELLA_LAB__.vehicleVelocityY,vehicleVelocityZ:window.__DRIVELLA_LAB__.vehicleVelocityZ,
    vehicleMaxSuspensionCompression:window.__DRIVELLA_LAB__.vehicleMaxSuspensionCompression,vehicleAverageSuspensionCompression:window.__DRIVELLA_LAB__.vehicleAverageSuspensionCompression,
    vehicleAppliedForceX:window.__DRIVELLA_LAB__.vehicleAppliedForceX,vehicleAppliedForceZ:window.__DRIVELLA_LAB__.vehicleAppliedForceZ,
    vehicleRearLongitudinalForce:window.__DRIVELLA_LAB__.vehicleRearLongitudinalForce,vehicleTotalLongitudinalForce:window.__DRIVELLA_LAB__.vehicleTotalLongitudinalForce,
    vehicleForwardSpeed:window.__DRIVELLA_LAB__.vehicleForwardSpeed,vehicleLateralSpeed:window.__DRIVELLA_LAB__.vehicleLateralSpeed,
    vehicleSlipAngleDegrees:window.__DRIVELLA_LAB__.vehicleSlipAngleDegrees,vehicleYawRate:window.__DRIVELLA_LAB__.vehicleYawRate,
    vehicleUnwrappedYaw:window.__DRIVELLA_LAB__.vehicleUnwrappedYaw,vehicleYawTurns:window.__DRIVELLA_LAB__.vehicleYawTurns,
    vehicleRearSlipAngleDegrees:window.__DRIVELLA_LAB__.vehicleRearSlipAngleDegrees,
    probeY: window.__DRIVELLA_LAB__.probeY,
    probeStableFrames: window.__DRIVELLA_LAB__.probeStableFrames,
    probeX: window.__DRIVELLA_LAB__.probeX,
    probeZ: window.__DRIVELLA_LAB__.probeZ,
    terrainYAtProbe: window.__DRIVELLA_LAB__.terrainYAtProbe,
    spatial: window.__DRIVELLA_LAB__.spatial,
    biomes: window.__DRIVELLA_LAB__.biomes,
    biomeTypes: window.__DRIVELLA_LAB__.biomeTypes,
    roadChunks: window.__DRIVELLA_LAB__.roadChunks,
    roadLength: window.__DRIVELLA_LAB__.roadLength,
    roadSampleCount: window.__DRIVELLA_LAB__.roadSampleCount,
    roadFurnitureChunks: window.__DRIVELLA_LAB__.roadFurnitureChunks,
    roadGuardrailSegments: window.__DRIVELLA_LAB__.roadGuardrailSegments,
    roadDrainageSegments: window.__DRIVELLA_LAB__.roadDrainageSegments,
    roadTransitionSegments: window.__DRIVELLA_LAB__.roadTransitionSegments,
    waterChunks: window.__DRIVELLA_LAB__.waterChunks,
    shoreChunks: window.__DRIVELLA_LAB__.shoreChunks,
    riverSegments: window.__DRIVELLA_LAB__.riverSegments,
    lakeTriangles: window.__DRIVELLA_LAB__.lakeTriangles,
    riverCount: window.__DRIVELLA_LAB__.riverCount,
    lakeCount: window.__DRIVELLA_LAB__.lakeCount,
    bridgeCrossingCount: window.__DRIVELLA_LAB__.bridgeCrossingCount,
    bridgeCandidateCount: window.__DRIVELLA_LAB__.bridgeCandidateCount,
    bridgePiers: window.__DRIVELLA_LAB__.bridgePiers,
    bridgeGirderSegments: window.__DRIVELLA_LAB__.bridgeGirderSegments,
    unresolvedWaterCrossings: window.__DRIVELLA_LAB__.unresolvedWaterCrossings,
    tunnelCount: window.__DRIVELLA_LAB__.tunnelCount,
    tunnelLength: window.__DRIVELLA_LAB__.tunnelLength,
    tunnelChunks: window.__DRIVELLA_LAB__.tunnelChunks,
    tunnelPortals: window.__DRIVELLA_LAB__.tunnelPortals,
    tunnelRibs: window.__DRIVELLA_LAB__.tunnelRibs,
    tunnelLights: window.__DRIVELLA_LAB__.tunnelLights,
    tunnelMinCover: window.__DRIVELLA_LAB__.tunnelMinCover,
    tunnelMeshCount: window.__DRIVELLA_LAB__.tunnelMeshCount,
    tunnelBodyCount: window.__DRIVELLA_LAB__.tunnelBodyCount,
    tunnelFloorMeshCount: window.__DRIVELLA_LAB__.tunnelFloorMeshCount,
    tunnelShellBodyCount: window.__DRIVELLA_LAB__.tunnelShellBodyCount,
    tunnelShellTriangleCount: window.__DRIVELLA_LAB__.tunnelShellTriangleCount,
    tunnelFloorSupportHalfWidth: window.__DRIVELLA_LAB__.tunnelFloorSupportHalfWidth,
    bridgeCrossings: window.__DRIVELLA_LAB__.bridgeCrossings,
    roadYAtProbe: window.__DRIVELLA_LAB__.roadYAtProbe,
    roadDistanceAtProbe: window.__DRIVELLA_LAB__.roadDistanceAtProbe,
    roadProbeY: window.__DRIVELLA_LAB__.roadProbeY,
    roadProbeX: window.__DRIVELLA_LAB__.roadProbeX,
    roadProbeZ: window.__DRIVELLA_LAB__.roadProbeZ,
    roadProbeYAtRoad: window.__DRIVELLA_LAB__.roadProbeYAtRoad,
    roadProbeDistanceToRoad: window.__DRIVELLA_LAB__.roadProbeDistanceToRoad,
    roadProbeStableFrames: window.__DRIVELLA_LAB__.roadProbeStableFrames,
    roadProbeTargetGrade: window.__DRIVELLA_LAB__.roadProbeTargetGrade
  }));

  if (state.cameraKeyboardEnabled !== false) {
    throw new Error("Camera keyboard input is still attached; vehicle steering keys must not orbit the camera: " + JSON.stringify(state));
  }
  if (state.neonGlowReady !== true || state.terrainGridChunks < 1 || state.terrainGridMeshCount < 1) {
    throw new Error("Neon scene presentation did not initialize a glow layer and terrain grid: " + JSON.stringify(state));
  }
  if (
    state.terrainColliderBindingValid !== true
    || state.terrainColliderMeshCount < 1
    || state.terrainColliderBodyCount !== state.terrainColliderMeshCount
    || state.terrainCollisionHoleChunks < 1
    || state.terrainCollisionHoleTriangles <= 0
    || state.terrainColliderInvalidBodyCount !== 0
  ) {
    throw new Error("Havok must bind every loaded terrain chunk to its dedicated tunnel-cut collision mesh: " + JSON.stringify(state));
  }
  console.log("TERRAIN COLLIDER BINDING PASS", JSON.stringify({
    terrainColliderMeshCount: state.terrainColliderMeshCount,
    terrainColliderBodyCount: state.terrainColliderBodyCount,
    terrainCollisionHoleChunks: state.terrainCollisionHoleChunks,
    terrainCollisionHoleTriangles: state.terrainCollisionHoleTriangles
  }));
  if(state.frames<30)throw new Error("Render loop did not advance enough frames.");
  if (
    state.cameraMode !== 1
    || state.cameraModeLabel !== "CLOSE CHASE"
    || state.cameraDebugMode !== false
    || state.cameraFollowReady !== true
    || state.cameraFollowFinite !== true
    || ![state.cameraFollowAlpha, state.cameraFollowBeta, state.cameraFollowRadius].every(Number.isFinite)
    || state.musicTrackCount < 1
    || !Array.isArray(state.musicTrackNumbers)
    || state.musicTrackNumbers.some((number) => !Number.isInteger(number) || number < 1 || number > 20)
    || new Set(state.musicTrackNumbers).size !== state.musicTrackNumbers.length
    || state.sfxEnabled !== true
  ) {
    throw new Error("Restored chase camera, telemetry-driven SFX and numbered music discovery did not initialize: "
      + JSON.stringify(state));
  }
  console.log("DRIVE AUDIO DISCOVERY PASS", JSON.stringify({
    trackCount: state.musicTrackCount,
    trackNumbers: state.musicTrackNumbers,
    sfxEnabled: state.sfxEnabled
  }));

  // Capture every production chase-camera mode for offline inspection of rendering/depth artifacts.
  await mkdir("artifacts", { recursive: true });
  const cameraSweep = [];
  const chaseModes = [
    { key: "1", mode: 0, name: "hood" },
    { key: "2", mode: 1, name: "close" },
    { key: "3", mode: 2, name: "wide" },
    { key: "4", mode: 3, name: "low" }
  ];
  for (const mode of chaseModes) {
    await page.keyboard.press(mode.key);
    await page.waitForFunction(expected =>
      window.__DRIVELLA_LAB__?.cameraMode === expected
      && window.__DRIVELLA_LAB__?.cameraFollowReady === true,
      mode.mode
    );
    await page.waitForTimeout(140);
    const cameraState = await page.evaluate(() => ({
      mode: window.__DRIVELLA_LAB__?.cameraMode,
      label: window.__DRIVELLA_LAB__?.cameraModeLabel,
      occluded: window.__DRIVELLA_LAB__?.cameraOccluded,
      clearanceDistance: window.__DRIVELLA_LAB__?.cameraClearanceDistance
    }));
    if (!Number.isFinite(cameraState.clearanceDistance) || cameraState.clearanceDistance <= 0) {
      throw new Error("Chase camera did not resolve a finite collision-safe distance: " + JSON.stringify(cameraState));
    }
    if (!cameraState.occluded && cameraState.clearanceDistance < 0.75) {
      throw new Error("Camera mode transition left the camera collapsed against the vehicle without a world obstruction: "
        + JSON.stringify(cameraState));
    }
    cameraSweep.push(cameraState);
    await page.screenshot({ path: "artifacts/engine-lab-follow-camera-" + mode.name + ".png" });
  }


  // Debug orbit is separate from follow cameras. Capture several oblique terrain/road/mountain/tunnel views.
  await page.mouse.click(512, 320, { button: "middle" });
  await page.waitForFunction(() => window.__DRIVELLA_LAB__?.cameraDebugMode === true);
  await page.waitForTimeout(120);
  await page.screenshot({ path: "artifacts/engine-lab-camera-orbit-00.png" });
  const orbitViews = [
    { dx: 240, dy: 70, file: "artifacts/engine-lab-camera-orbit-01.png" },
    { dx: 280, dy: -130, file: "artifacts/engine-lab-camera-orbit-02.png" },
    { dx: -320, dy: 80, file: "artifacts/engine-lab-camera-orbit-03.png" },
    { dx: -220, dy: -100, file: "artifacts/engine-lab-camera-orbit-04.png" }
  ];
  for (const view of orbitViews) {
    await page.mouse.move(512, 320);
    await page.mouse.down({ button: "left" });
    await page.mouse.move(512 + view.dx, 320 + view.dy, { steps: 12 });
    await page.mouse.up({ button: "left" });
    await page.waitForTimeout(140);
    await page.screenshot({ path: view.file });
  }
  await page.mouse.click(512, 320, { button: "middle" });
  await page.waitForFunction(() => window.__DRIVELLA_LAB__?.cameraDebugMode === false);
  await page.keyboard.press("2");
  await page.waitForFunction(() =>
    window.__DRIVELLA_LAB__?.cameraMode === 1
    && window.__DRIVELLA_LAB__?.cameraFollowReady === true
  );
  const debugOrbitToggle = await page.evaluate(
    () => window.__DRIVELLA_LAB__?.cameraDebugMode === false
  );
  if (!debugOrbitToggle) throw new Error("Debug orbit camera did not return to follow mode.");
  console.log("CHASE CAMERA SWEEP PASS", JSON.stringify({
    followModes: cameraSweep,
    debugOrbitViews: orbitViews.map(view => view.file),
    debugOrbitToggle
  }));


  if (!state.legacyEffectsReady || state.roadCurbChunks < 1) {
    throw new Error("Legacy FX or neon kerbs did not initialize in the scene: " + JSON.stringify({
      legacyEffectsReady: state.legacyEffectsReady,
      legacyEffects: state.legacyEffects,
      roadCurbChunks: state.roadCurbChunks
    }));
  }
  if(!state.vehicleReady||state.vehicleWheelContacts!==4||state.vehicleStableFrames<24)throw new Error("Countach lost one or more independent wheel contacts: "+JSON.stringify(state));
  if(!Number.isFinite(state.vehicleRoadDistance)||state.vehicleRoadDistance>7)throw new Error("Handling smoke left the asphalt corridor: "+JSON.stringify(state));
  const travelled=Math.hypot(state.vehicleX-beforeDrive.x,state.vehicleZ-beforeDrive.z);
  const yawDelta=Math.abs(state.vehicleUnwrappedYaw-beforeDrive.unwrappedYaw);
  const yawSamples=[beforeDrive,...Object.values(handlingSamples),finalVehicle]
    .map(sample=>sample?.unwrappedYaw).filter(Number.isFinite);
  const yawExcursion=yawSamples.length?Math.max(...yawSamples)-Math.min(...yawSamples):0;
  const maxSteerInput=Math.max(0,...Object.values(handlingSamples).map(sample=>Math.abs(sample?.steer??0)));
  const accelerationSpeedKmh=Math.max(
    handlingSamples.accelerationT180?.speedKmh??0,
    handlingSamples.accelerationT500?.speedKmh??0,
    handlingSamples.accelerationT1000?.speedKmh??0,
    handlingSamples.acceleration?.speedKmh??0
  );
  // Countersteering can return the final heading close to its starting value.
  // Check the full heading excursion and measured steering input instead of
  // comparing only the net angle after opposite steering phases.
  if(travelled<.25||accelerationSpeedKmh<1.5||yawExcursion<.001||maxSteerInput<.25)
    throw new Error("WASD failed to move and steer the Countach: "+JSON.stringify({beforeDrive,state,travelled,yawDelta,yawExcursion,maxSteerInput,accelerationSpeedKmh,handlingSamples}));
  if(!Number.isFinite(state.vehicleWheelbase)||Math.abs(state.vehicleWheelbase-3.282433711)>.002)throw new Error("Countach wheelbase mismatch: "+JSON.stringify(state));
  if(!Number.isFinite(state.vehicleTrack)||Math.abs(state.vehicleTrack-1.854847372)>.002)throw new Error("Countach track mismatch: "+JSON.stringify(state));
  if(!Number.isFinite(state.vehicleWheelRadius)||state.vehicleWheelRadius<.22||state.vehicleWheelRadius>.55)throw new Error("Tyre radius was not decoded from Countach geometry: "+JSON.stringify(state));
  if(Math.abs(state.vehicleRoll)>.18||Math.abs(state.vehiclePitch)>.32)throw new Error("Chassis roll/pitch exceeded controlled test limits: "+JSON.stringify(state));
  if (!state.physicsMode.startsWith("havok")) throw new Error("Havok Physics V2 was not initialized.");
  if (state.probeStableFrames < 30) throw new Error("Physics probe did not settle after collision.");
  const probeClearance = state.probeY - 1.5 - state.terrainYAtProbe;
  if (!Number.isFinite(probeClearance) || probeClearance < -0.8 || probeClearance > 8) {
    throw new Error("Physics probe is not resting against the visible terrain surface: " + JSON.stringify({ probeClearance, state }));
  }
  if (!state.biomes || !state.biomeTypes || state.biomeTypes.length < 2) {
    throw new Error("The browser scene did not populate multiple biome regions: " + JSON.stringify(state));
  }
  const propCount = Object.values(state.biomes).reduce((sum, count) => sum + count, 0);
  if (propCount < 8) throw new Error("Biome decoration did not create enough world props: " + JSON.stringify(state.biomes));
  if (!Number.isFinite(state.roadLength) || state.roadLength < 1200 || state.roadChunks < 8) {
    throw new Error("The spline road was not streamed into the world chunks: " + JSON.stringify(state));
  }
  if (
    state.roadFurnitureChunks < 1
    || state.roadTransitionSegments < 1
    || state.roadDrainageSegments < 1
    || state.roadGuardrailSegments < 1
  ) {
    throw new Error("Roadside cut/fill, drainage and exposed-edge safety geometry was not generated: " + JSON.stringify(state));
  }
  if (
    state.riverCount < 2
    || state.lakeCount < 1
    || state.waterChunks < 1
    || state.shoreChunks < 1
    || state.riverSegments < 1
    || state.bridgeCrossingCount < 1
    || !Array.isArray(state.bridgeCrossings)
  ) {
    throw new Error("Streamed water bodies, shorelines or road-water crossing classification are incomplete: " + JSON.stringify(state));
  }
  if (
    state.unresolvedWaterCrossings !== 0
    || state.bridgeCandidateCount !== state.bridgeCrossingCount
    || state.bridgePiers < 4
    || state.bridgeGirderSegments < 6
    || !state.bridgeCrossings.every((crossing) =>
      Number.isFinite(crossing.minClearance)
      && crossing.minClearance >= 3.95
      && crossing.structure === "bridge-candidate"
      && crossing.sampleCount > 0
    )
  ) {
    throw new Error("At least one road-water crossing lacks safe raised-deck clearance: " + JSON.stringify(state.bridgeCrossings));
  }
  if (
    state.tunnelCount < 1
    || state.tunnelLength < 48
    || state.tunnelChunks < 1
    || state.tunnelMeshCount < 1
    || state.tunnelBodyCount !== 0
    || state.tunnelPortals < 2
    || state.tunnelRibs < 1
    || state.tunnelLights < 1
    || !Number.isFinite(state.tunnelMinCover)
    || state.tunnelMinCover < 7.8
  ) {
    throw new Error("Open mountain passes must keep their portal/rib visuals and remain free of blocking Havok tunnel colliders: " + JSON.stringify(state));
  }
  if (
    state.tunnelFloorMeshCount < 1
    || state.tunnelShellBodyCount !== state.tunnelFloorMeshCount
    || state.tunnelShellTriangleCount < state.tunnelFloorMeshCount * 8
    || !Number.isFinite(state.tunnelFloorSupportHalfWidth)
    || state.tunnelFloorSupportHalfWidth < 12
  ) {
    throw new Error("Every streamed tunnel section must have an open-ended Havok shell with walkable shoulder support and no end caps: " + JSON.stringify(state));
  }
  console.log("OPEN TUNNEL SHELL PASS", JSON.stringify({
    floorMeshes: state.tunnelFloorMeshCount,
    shellBodies: state.tunnelShellBodyCount,
    shellTriangles: state.tunnelShellTriangleCount,
    supportHalfWidth: state.tunnelFloorSupportHalfWidth
  }));
  if (state.roadProbeStableFrames < 30) {
    throw new Error("Dedicated road probe did not settle on the asphalt collision mesh: " + JSON.stringify(state));
  }
  const roadProbeClearance = state.roadProbeY - 1 - state.roadProbeYAtRoad;
  if (
    !Number.isFinite(roadProbeClearance)
    || !Number.isFinite(state.roadProbeDistanceToRoad)
    || roadProbeClearance < -0.35
    || roadProbeClearance > 0.35
    || state.roadProbeDistanceToRoad > 2.5
  ) {
    throw new Error("Dedicated physics probe is not in contact with the asphalt surface: " + JSON.stringify({ roadProbeClearance, state }));
  }
  if (!Number.isFinite(state.roadProbeTargetGrade) || state.roadProbeTargetGrade > 0.20) {
    throw new Error("Road contact test selected a route point above the target grade: " + JSON.stringify(state));
  }
  if (!state.spatial || Object.values(state.spatial.axisCoverage).some((covered) => !covered)) {
    throw new Error("Spatial chunk coverage is incomplete in one or more XYZ directions.");
  }
  if (externalRequests.length) throw new Error("Third-party runtime requests detected: " + externalRequests.join(", "));
  if (pageErrors.length) throw new Error("Browser page errors: " + pageErrors.join(" | "));
  const expectedMusicNumbers = [...musicProbeResponses.entries()]
    .filter(([, status]) => status === 200)
    .map(([number]) => number)
    .sort((a, b) => a - b);
  const discoveredMusicNumbers = [...state.musicTrackNumbers].sort((a, b) => a - b);
  const expectedMissingMusic404Count = [...musicProbeResponses.values()]
    .filter((status) => status === 404).length;
  const observed404ConsoleErrors = browserConsoleErrors.filter((message) => message.includes("404 (Not Found)"));
  if (
    musicProbeResponses.size !== 20
    || expectedMusicNumbers.length !== state.musicTrackCount
    || JSON.stringify(expectedMusicNumbers) !== JSON.stringify(discoveredMusicNumbers)
    || musicProbeResponses.size !== expectedMusicNumbers.length + expectedMissingMusic404Count
  ) {
    throw new Error("Music scanner must probe every 1..20 path and only the genuinely absent tracks may return 404: "
      + JSON.stringify({
        responses: [...musicProbeResponses.entries()],
        expectedMusicNumbers,
        discoveredMusicNumbers,
        expectedMissingMusic404Count,
        observed404ConsoleErrors
      }));
  }
  console.log("MUSIC FILE RANGE PASS", JSON.stringify({
    probed: musicProbeResponses.size,
    discovered: expectedMusicNumbers,
    intentionallyMissing: expectedMissingMusic404Count
  }));
  // Chromium may surface handled fetch(HEAD) 404s for the absent music
  // slots as console errors. Suppress only the exact, pre-counted number;
  // all other 404s and all other console errors remain fatal.
  // Depending on Chromium's fetch implementation, handled HEAD 404 responses
  // may produce no console message, or one message per absent track. Accept
  // only those two precise outcomes and suppress them only when all 14 match.
  if (observed404ConsoleErrors.length !== 0
    && observed404ConsoleErrors.length !== expectedMissingMusic404Count) {
    throw new Error("Unexpected browser 404 count outside the verified music slots: "
      + JSON.stringify({
        expectedMissingMusic404Count,
        observed404ConsoleErrors: observed404ConsoleErrors.length,
        musicProbeResponses: [...musicProbeResponses.entries()]
      }));
  }
  const suppressExpectedMusic404s = observed404ConsoleErrors.length === expectedMissingMusic404Count;
  let suppressedMusic404Count = 0;
  const unexpectedConsoleErrors = browserConsoleErrors.filter((message) => {
    if (suppressExpectedMusic404s
      && message.includes("404 (Not Found)")
      && suppressedMusic404Count < expectedMissingMusic404Count) {
      suppressedMusic404Count += 1;
      return false;
    }
    const expectedWebGpuFallback = state.renderer.startsWith("WebGL")
      && message.includes("A fatal error occurred during WebGPU creation/initialization");
    return !expectedWebGpuFallback;
  });
  const expectedSuppressedMusic404Count = suppressExpectedMusic404s
    ? expectedMissingMusic404Count
    : 0;
  if (suppressedMusic404Count !== expectedSuppressedMusic404Count) {
    throw new Error("Not all expected missing music slots were accounted for: "
      + JSON.stringify({ expectedSuppressedMusic404Count, suppressedMusic404Count }));
  }
  if (unexpectedConsoleErrors.length) {
    throw new Error("Unexpected browser console errors: " + unexpectedConsoleErrors.join(" | "));
  }

  await page.locator("#fxToggle").click();
  for (const effect of ["ssao", "shadows", "godRays"]) {
    await page.locator('[data-effect="' + effect + '"]').check();
  }
  await page.locator("#fxToggle").click();
  await page.waitForTimeout(300);
  const restoredEffects = await page.evaluate(() => window.__DRIVELLA_LAB__?.legacyEffects ?? null);
  if (requiredEffects.some((name) => restoredEffects?.[name] !== true)
      || restoredEffects?.bloom !== false
      || restoredEffects?.reflections !== false
      || restoredEffects?.reflectionsSupported !== true) {
    throw new Error("Native graphics effects did not restore their expected profile after the physics smoke test: "
      + JSON.stringify(restoredEffects));
  }

  await mkdir("artifacts", { recursive: true });
  await page.screenshot({ path: "artifacts/engine-lab-spatial-preview.png" });
  console.log("NATIVE GRAPHICS EFFECTS PASS", JSON.stringify({ initialEffects, reflectionTogglePass, restoredEffects }));

  // Separate fresh-scene trials on the steepest non-tunnel uphill and downhill
  // road samples. This closes the gap in the original flat-road-only acceleration test.
  const gradeTrialResults = [];
  for (const direction of ["uphill", "downhill"]) {
    await page.goto("http://127.0.0.1:" + port + "/engine-lab/?gradeTest=" + direction, {
      waitUntil: "load"
    });
    try {
      await page.waitForFunction(() => window.__DRIVELLA_LAB__?.ready === true, null, { timeout: 120000 });
      await page.waitForFunction(() =>
        window.__DRIVELLA_LAB__?.vehicleReady === true
        && window.__DRIVELLA_LAB__?.vehicleStableFrames >= 24
        && window.__DRIVELLA_LAB__?.cameraFollowReady === true,
        null,
        { timeout: 120000 }
      );
    } catch (error) {
      const diagnostic = await page.evaluate(() => window.__DRIVELLA_LAB__ || null);
      await page.screenshot({ path: "artifacts/engine-lab-" + direction + "-grade-startup-failure.png" }).catch(() => {});
      throw new Error(direction + " grade trial did not initialize: " + JSON.stringify(diagnostic) + " · " + String(error));
    }

    const start = await sampleVehicle();
    if (start.gradeMode !== direction
        || !Number.isFinite(start.spawnSignedGrade)
        || (direction === "uphill" ? start.spawnSignedGrade < 0.035 : start.spawnSignedGrade > -0.035)
        || start.contacts !== 4) {
      throw new Error(direction + " trial did not spawn on the requested road grade: " + JSON.stringify(start));
    }

    await page.locator("#renderCanvas").evaluate(canvas => {
      canvas.tabIndex = 0;
      canvas.focus();
    });
    await page.locator("#renderCanvas").evaluate(canvas => {
      canvas.tabIndex = 0;
      canvas.focus();
    });
    const gradePhysicsStart = start.physicsTicks;
    const gradePhysicsStart = start.physicsTicks;
    await page.keyboard.down("w");
    try {
      // Do not count wall-clock pauses as simulation time. CI may render at only 1 FPS,
      // while Havok advances in bounded deterministic substeps.
      await page.waitForFunction(({ baseline }) => {
        const s = window.__DRIVELLA_LAB__;
        return s?.vehiclePhysicsTicks >= baseline + 6
          && s.vehicleParked === false
          && s.vehicleDriveRequested >= 1500;
      }, { baseline: gradePhysicsStart }, { timeout: 90000 });
    } catch (error) {
      const diagnostic = await sampleVehicle();
      await page.screenshot({ path: "artifacts/engine-lab-" + direction + "-grade-throttle-failure.png" }).catch(() => {});
      throw new Error(direction + " grade test never established sustained throttle: "
        + JSON.stringify(diagnostic) + " · " + String(error));
    }

    const throttleActive = await sampleVehicle();
    await page.waitForFunction(({ baseline }) =>
      window.__DRIVELLA_LAB__?.vehiclePhysicsTicks >= baseline + 60,
      { baseline: throttleActive.physicsTicks },
      { timeout: 120000 }
    );
    const settled = await sampleVehicle();
    if (settled.parked || settled.driveRequested < 1500 || settled.contacts !== 4) {
      await page.screenshot({ path: "artifacts/engine-lab-" + direction + "-grade-settle-failure.png" }).catch(() => {});
      throw new Error(direction + " grade vehicle did not settle with throttle and four contacts: "
        + JSON.stringify(settled));
    }

    // The chassis naturally pitches to match a slope when released from its static
    // parked pose. Measure pitch oscillation only after that expected alignment settles.
    const samples = [];
    let lastTicks = settled.physicsTicks;
    for (let index = 0; index < 12; index += 1) {
      await page.waitForFunction(({ baseline }) =>
        window.__DRIVELLA_LAB__?.vehiclePhysicsTicks >= baseline + 15,
        { baseline: lastTicks },
        { timeout: 90000 }
      );
      const sample = await sampleVehicle();
      samples.push(sample);
      lastTicks = sample.physicsTicks;
    }
    await page.keyboard.up("w");
    await page.waitForTimeout(200);

    const pitches = samples.map(sample => sample.pitch);
    const maxPitchRange = Math.max(...pitches) - Math.min(...pitches);
    const maxPitchRate = Math.max(...samples.map(sample => Math.abs(sample.pitchRate)));
    const minWheelContacts = Math.min(...samples.map(sample => sample.contacts));
    const maxRoadDistance = Math.max(...samples.map(sample => sample.roadDistance ?? Infinity));
    const peakSpeedKmh = Math.max(settled.speedKmh, ...samples.map(sample => sample.speedKmh));
    const peakForwardSpeed = Math.max(settled.forwardSpeed, ...samples.map(sample => sample.forwardSpeed));
    const maxDriveRequested = Math.max(settled.driveRequested, ...samples.map(sample => sample.driveRequested));
    const maxRearLongitudinalForce = Math.max(settled.rearLongitudinalForce, ...samples.map(sample => sample.rearLongitudinalForce));
    const maxTotalLongitudinalForce = Math.max(settled.totalLongitudinalForce, ...samples.map(sample => sample.totalLongitudinalForce));
    const minTotalSpringLoad = Math.min(settled.totalSpringLoad, ...samples.map(sample => sample.totalSpringLoad));
    const result = {
      direction,
      signedGrade: start.spawnSignedGrade,
      physicsTicks: { start: gradePhysicsStart, throttleActive: throttleActive.physicsTicks, settled: settled.physicsTicks, final: lastTicks },
      settledPitch: settled.pitch,
      minWheelContacts,
      maxPitchRange,
      maxPitchRate,
      maxRoadDistance,
      peakSpeedKmh,
      peakForwardSpeed,
      maxDriveRequested,
      maxRearLongitudinalForce,
      maxTotalLongitudinalForce,
      minTotalSpringLoad,
      samples: samples.map(sample => ({
        physicsTicks: sample.physicsTicks,
        speedKmh: sample.speedKmh,
        forwardSpeed: sample.forwardSpeed,
        pitch: sample.pitch,
        pitchRate: sample.pitchRate,
        contacts: sample.contacts,
        driveRequested: sample.driveRequested,
        rearLongitudinalForce: sample.rearLongitudinalForce,
        totalLongitudinalForce: sample.totalLongitudinalForce,
        totalSpringLoad: sample.totalSpringLoad,
        roadDistance: sample.roadDistance
      }))
    };
    if (minWheelContacts !== 4
        || maxPitchRange > 0.12
        || maxPitchRate > 1.25
        || maxRoadDistance > 7
        || maxDriveRequested < 1500
        || maxRearLongitudinalForce < 1000
        || minTotalSpringLoad <= 0
        || peakSpeedKmh < 1.5
        || peakForwardSpeed < 0.5) {
      await page.screenshot({ path: "artifacts/engine-lab-" + direction + "-grade-failure.png" }).catch(() => {});
      throw new Error(direction + " grade acceleration stability failed: " + JSON.stringify(result));
    }
    gradeTrialResults.push(result);
  }
  console.log("UPHILL / DOWNHILL VEHICLE STABILITY PASS", JSON.stringify(gradeTrialResults));
  console.log("ENGINE LAB PASS", JSON.stringify(state));
  console.log("VEHICLE HANDLING ACCEPTANCE DATA",JSON.stringify(handlingSamples));
  console.log("RUNTIME NETWORK PASS: same-origin requests only.");
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
