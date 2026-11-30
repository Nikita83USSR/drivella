import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { inflateSync } from "node:zlib";
import { calculatePopUpHeadlightAngle, calculateAckermannAngles, calculateAntiRollForces, calculateLateralTireForce, calculateSpeedSteerLimit, calculateStaticSuspensionCompression, calculateVehicleMotionTelemetry, calculateSuspensionLoad, calculateForwardAcceleration, calculateForwardJerk, calculateSuspensionLengthAlongAxis, calculateSuspensionVelocityAlongAxis, calculateSuspensionTravel, calculateSuspensionTravelVelocity, calculateWheelVisualTravel, calculatePitchStabilityTorque, calculateStabilityControl, calculateTractionLimitedDrive, smoothDriveForce, clampTireForce, measureCountachRigMetrics, wrapVehicleAngle } from "../engine-lab/src/VehicleController.mjs";

const assetDir = new URL("../engine-lab/assets/", import.meta.url);
const names = [
  "countach_model_0.js", "countach_model_0a.js", "countach_model_0b.js",
  "countach_model_0c.js", "countach_model_0d.js", "countach_model_1.js",
  "countach_model_2.js", "countach_model_3a.js", "countach_model_3b.js",
  "countach_model_3c.js", "countach_model_3d.js"
];
const source = await Promise.all(names.map(async (name) =>
  readFile(new URL(name, assetDir), "utf8")
));
const metadataMatch = source[0].match(/window\.DRIVELLA_COUNTACH_META=(\{.*?\});/s);
assert.ok(metadataMatch, "Countach v2 rig metadata must be present in the copied model asset.");
const meta = JSON.parse(metadataMatch[1]);
const encoded = source.flatMap((chunk) =>
  [...chunk.matchAll(/DRIVELLA_COUNTACH_DATA\+='([^']*)'/g)].map((match) => match[1])
).join("");
assert.ok(encoded.length > 10000, "All compressed Countach model parts must be present locally.");
const raw = inflateSync(Buffer.from(encoded, "base64"));
assert.equal(raw.byteLength, meta.rawBytes, "Decompressed Countach bytes must match its metadata.");
const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);

// The exported Countach stores the side windows, windshield and rear glass
// inside bodyBlack. Confirm their measured panels remain separate from vents.
const bodyBlackPart = meta.parts.find((entry) => entry.name === "bodyBlack");
assert.ok(bodyBlackPart, "Countach bodyBlack geometry must exist.");
const glassTriangles = { side: 0, windshield: 0, rear: 0 };
for (let index = 0; index < bodyBlackPart.indexCount; index += 3) {
  const points = [];
  for (let vertex = 0; vertex < 3; vertex += 1) {
    const vertexIndex = view.getUint16(bodyBlackPart.indexOffset + (index + vertex) * 2, true);
    const offset = bodyBlackPart.vertexOffset + vertexIndex * 6;
    points.push([
      view.getInt16(offset, true) / meta.unitsPerGameUnit,
      view.getInt16(offset + 2, true) / meta.unitsPerGameUnit,
      view.getInt16(offset + 4, true) / meta.unitsPerGameUnit
    ]);
  }
  const center = [0, 1, 2].map((axis) => (points[0][axis] + points[1][axis] + points[2][axis]) / 3);
  const [x, y, z] = center, ax = Math.abs(x);
  if (ax >= .72 && ax <= 1.13 && y >= 1.0 && y <= 1.36 && z >= -.60 && z <= .90) glassTriangles.side += 1;
  else if (ax <= .91 && y >= 1.0 && y <= 1.30 && z >= .70 && z <= 1.22) glassTriangles.windshield += 1;
  else if (ax <= .28 && y >= 1.28 && y <= 1.40 && z >= -.40 && z <= -.35) glassTriangles.rear += 1;
}
assert.deepEqual(glassTriangles, { side: 16, windshield: 14, rear: 8 },
  "All Countach windows must be split from black vents and body trim.");
console.log("COUNTACH GLASS GEOMETRY PASS", JSON.stringify(glassTriangles));


// The two outboard pairs of the original bodyTail mesh are independent rear
// indicator lenses. Keep exactly two triangles per side out of the red brake lens.
const bodyTailPart=meta.parts.find((entry)=>entry.name==="bodyTail");
assert.ok(bodyTailPart,"Countach bodyTail geometry must exist.");
const rearSignalTriangles={left:0,right:0};
for(let index=0;index<bodyTailPart.indexCount;index+=3){
  const points=[];
  for(let vertex=0;vertex<3;vertex++){
    const vertexIndex=view.getUint16(bodyTailPart.indexOffset+(index+vertex)*2,true);
    const offset=bodyTailPart.vertexOffset+vertexIndex*6;
    points.push([
      view.getInt16(offset,true)/meta.unitsPerGameUnit,
      view.getInt16(offset+2,true)/meta.unitsPerGameUnit,
      view.getInt16(offset+4,true)/meta.unitsPerGameUnit
    ]);
  }
  const centerX=(points[0][0]+points[1][0]+points[2][0])/3;
  if(Math.abs(centerX)>.935)rearSignalTriangles[centerX<0?"left":"right"]++;
}
assert.deepEqual(rearSignalTriangles,{left:2,right:2},
  "Rear amber indicator lenses must remain separate from the red brake-light mesh.");
console.log("COUNTACH REAR SIGNAL GEOMETRY PASS",JSON.stringify(rearSignalTriangles));

function tyreRadius(partName) {
  const part = meta.parts.find((entry) => entry.name === partName);
  assert.ok(part, `Missing ${partName} triangle metadata.`);
  let radius = 0;
  let min = [Infinity, Infinity, Infinity];
  let max = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < part.indexCount; index += 1) {
    const vertexIndex = view.getUint16(part.indexOffset + index * 2, true);
    const offset = part.vertexOffset + vertexIndex * 6;
    const point = [
      view.getInt16(offset, true) / meta.unitsPerGameUnit,
      view.getInt16(offset + 2, true) / meta.unitsPerGameUnit,
      view.getInt16(offset + 4, true) / meta.unitsPerGameUnit
    ];
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], point[axis]);
      max[axis] = Math.max(max[axis], point[axis]);
    }
    // Countach part vertices are authored around each wheel mesh's local origin.
    radius = Math.max(radius, Math.hypot(point[1], point[2]));
  }
  return { radius, min, max };
}

const front = tyreRadius("front_tyre");
const rear = tyreRadius("rear_tyre");
const wheelRadius = (front.radius + rear.radius) * 0.5;
console.log("COUNTACH RAW TYRE MEASUREMENTS", JSON.stringify({ front, rear }));
assert.ok(front.radius > 0 && front.radius < 2, "Front tyre radius must be finite and positive.");
assert.ok(rear.radius > 0 && rear.radius < 2, "Rear tyre radius must be finite and positive.");
const rig = measureCountachRigMetrics(meta, wheelRadius);
assert.ok(Math.abs(rig.track - 1.8548473716) < 1e-6);
assert.ok(Math.abs(rig.wheelbase - 3.2824337110) < 1e-6);
const frontStaticCompression=calculateStaticSuspensionCompression(meta.wheelCenters.front[1],wheelRadius);
const rearStaticCompression=calculateStaticSuspensionCompression(meta.wheelCenters.rear[1],wheelRadius);
assert.ok(frontStaticCompression>.075&&frontStaticCompression<.10,"Front static sag must preload the springs to support the 1,250 kg chassis.");
assert.ok(rearStaticCompression>.065&&rearStaticCompression<.09,"Rear static sag must preload the springs to support the 1,250 kg chassis.");
const staticSuspensionLoad=calculateSuspensionLoad(.06,0);
assert.equal(staticSuspensionLoad.springCompressionForce,3120);
assert.equal(staticSuspensionLoad.damperForce,0);
assert.equal(staticSuspensionLoad.springForce,3120);
assert.equal(calculateForwardAcceleration({x:1,z:2},{x:1,z:2},{x:0,z:1},1/60),0,
  "Changing the car's heading without changing world velocity must not create artificial forward acceleration.");
assert.equal(calculateForwardJerk(2.2,null,1/60),0,
  "The first valid acceleration after a reset must not be compared to an artificial zero sample.");
assert.ok(Math.abs(calculateForwardJerk(2.2,2.0,1/60)-12)<1e-9,
  "Forward jerk must begin only after two valid consecutive acceleration samples.");
assert.equal(calculateForwardAcceleration({x:1,z:2},{x:0,z:2},{x:1,z:0},.1),10,
  "Forward acceleration must come from the world-velocity delta projected onto the current chassis axis.");
assert.throws(()=>calculateForwardAcceleration({x:1,z:2},{x:0,z:2},{x:0,z:0},.1),/non-zero horizontal axis/,
  "An invalid forward axis must be rejected.");
const upwardSuspensionLoad=calculateSuspensionLoad(.06,.20);
const downwardSuspensionLoad=calculateSuspensionLoad(.06,-.20);
assert.ok(upwardSuspensionLoad.damperForce<0&&upwardSuspensionLoad.springForce<staticSuspensionLoad.springForce,
  "The damper must oppose chassis motion toward extension.");
assert.ok(downwardSuspensionLoad.damperForce>0&&downwardSuspensionLoad.springForce>staticSuspensionLoad.springForce,
  "The damper must resist compression instead of amplifying it.");
const fastReboundLoad=calculateSuspensionLoad(.06,1);
assert.equal(fastReboundLoad.damperForce,-2028,
  "Rebound damping must be capped to 65% of the current spring load.");
assert.equal(fastReboundLoad.springForce,1092,
  "A fast rebound must retain positive wheel support instead of unloading the tyre.");
assert.equal(calculateSuspensionLoad(.06,-1).damperForce,7200,
  "The rebound limiter must not reduce compression damping.");
assert.ok(calculateSuspensionLoad(.06,0,.03).springForce<=26000,
  "The progressive bump stop must respect the per-corner force ceiling.");
assert.equal(calculateSuspensionTravel(.02),.12);
assert.equal(calculateSuspensionTravel(.32),.32);
assert.equal(calculateSuspensionTravel(.90),.55);
assert.ok(Math.abs(calculateWheelVisualTravel(.02)-.295)<1e-12,
  "Rendered wheel hubs must stay within 2.5 cm of their axle rest position even at full compression.");
assert.equal(calculateWheelVisualTravel(.32),.32,
  "Rendered wheel hubs must stay at the axle datum when suspension is at rest.");
assert.ok(Math.abs(calculateWheelVisualTravel(.90)-.345)<1e-12,
  "Rendered wheel hubs must never droop more than 2.5 cm from their axle mounts.");
assert.equal(calculateWheelVisualTravel(Number.NaN),.32,
  "A missing physics sample must not fling a visible wheel away from its axle.");
assert.throws(()=>calculateWheelVisualTravel(.3,.32,-.01),/non-negative offset/);
assert.equal(calculateSuspensionTravel(Number.NaN),.55,
  "A missing contact must place the wheel at full droop, never at an arbitrary body offset.");
assert.ok(Math.abs(calculateSuspensionTravelVelocity(.30,.32,.02)+1)<1e-12,
  "Compression of the filtered wheel-to-chassis travel must produce a negative damper velocity.");
assert.ok(Math.abs(calculateSuspensionTravelVelocity(.34,.32,.02)-1)<1e-12,
  "Extension of the filtered wheel-to-chassis travel must produce a positive damper velocity.");
assert.equal(calculateSuspensionTravelVelocity(.50,.10,.02),1.5,
  "A sharp heightfield seam must not create an unbounded damper impulse.");
assert.equal(calculateSuspensionTravelVelocity(.10,.50,.02),-1.5,
  "A sharp compression must be bounded by the same damper speed limit.");
assert.equal(calculateSuspensionTravelVelocity(.32,.32,.02),0);
assert.throws(()=>calculateSuspensionTravelVelocity(.3,.32,0),/positive time/);
assert.equal(calculatePitchStabilityTorque(.30,0),0,
  "A static uphill chassis angle must not be forced back toward world horizontal.");
assert.equal(calculatePitchStabilityTorque(-.30,0),0,
  "A static downhill chassis angle must not be forced back toward world horizontal.");
assert.equal(calculatePitchStabilityTorque(.05,2),-11000,
  "Pitch damping must oppose angular velocity without cancelling static road grade.");
assert.equal(calculatePitchStabilityTorque(-.05,-2),11000,
  "Pitch damping must oppose angular velocity in either direction.");
const slopeAngle=Math.PI/6,tyreRadiusForSlope=.4,slopeAnchor={x:0,y:0,z:0};
for(const direction of [-1,1]){
  const suspensionDown={x:direction*Math.sin(slopeAngle),y:-Math.cos(slopeAngle),z:0};
  const suspensionUp={x:-suspensionDown.x,y:-suspensionDown.y,z:0};
  const wheelCenter={x:suspensionDown.x*.8,y:suspensionDown.y*.8,z:0};
  const contactPoint={
    x:wheelCenter.x-suspensionUp.x*tyreRadiusForSlope,
    y:wheelCenter.y-suspensionUp.y*tyreRadiusForSlope,
    z:0
  };
  const measured=calculateSuspensionLengthAlongAxis(
    slopeAnchor,contactPoint,suspensionUp,tyreRadiusForSlope,suspensionDown
  );
  assert.ok(Math.abs(measured-.8)<1e-9,
    "Suspension travel must remain correct on both uphill and downhill road grades.");
  const tangentVelocity={x:Math.cos(slopeAngle)*.7,y:direction*Math.sin(slopeAngle)*.7,z:0};
  assert.ok(Math.abs(calculateSuspensionVelocityAlongAxis(tangentVelocity,suspensionUp))<1e-9,
    "Velocity along the road must not be mistaken for suspension compression.");
  const damperVelocity=calculateSuspensionVelocityAlongAxis(
    {x:suspensionUp.x*.2,y:suspensionUp.y*.2,z:0},suspensionUp
  );
  assert.ok(Math.abs(damperVelocity-.2)<1e-9,
    "Damper velocity must be measured along the chassis suspension axis.");
}
const driveRampFirst=smoothDriveForce(0,8600,1/60);
const driveRampSecond=smoothDriveForce(driveRampFirst,8600,1/60);
const driveRampRelease=smoothDriveForce(driveRampSecond,0,1/60);
assert.ok(driveRampFirst>0&&driveRampFirst<8600&&driveRampSecond>driveRampFirst&&driveRampRelease<driveRampSecond,
  "RWD torque must ramp smoothly in both directions instead of stepping instantly.");
const tractionLimited=calculateTractionLimitedDrive(4300,1800,3200);
assert.ok(tractionLimited>0&&tractionLimited<4300);
assert.ok(Math.hypot(tractionLimited,1800)<=3200*.92+1e-8,
  "Traction control must keep rear drive force inside the remaining tyre friction circle.");
assert.equal(calculateTractionLimitedDrive(1000,0,3200),1000,
  "Traction control must leave available grip unused rather than reduce healthy drive.");
const normalStability=calculateStabilityControl({
  speed:12,forwardSpeed:12,steerAngle:.22,yawRate:12*Math.tan(.22)/rig.wheelbase,
  lateralSpeed:0,wheelbase:rig.wheelbase,handbrake:false
});
assert.equal(normalStability.enabled,true);
assert.equal(normalStability.active,false,
  "Normal steering with no excess yaw or lateral slip must not trigger stability braking.");
const subDeadbandStability=calculateStabilityControl({
  speed:12,forwardSpeed:12,steerAngle:.22,
  yawRate:12*Math.tan(.22)/rig.wheelbase+.04,
  lateralSpeed:0,wheelbase:rig.wheelbase,handbrake:false
});
assert.equal(subDeadbandStability.yawRateError>.0,true);
assert.ok(Math.abs(subDeadbandStability.yawRateError)<.07);
assert.equal(subDeadbandStability.yawTorque,0,
  "ESP must not apply a micro-correction while yaw error remains inside its deadband.");
assert.equal(subDeadbandStability.brakeForce,0);
assert.equal(subDeadbandStability.active,false,
  "Sub-deadband yaw noise must not activate stability control.");
const aboveDeadbandStability=calculateStabilityControl({
  speed:12,forwardSpeed:12,steerAngle:.22,
  yawRate:12*Math.tan(.22)/rig.wheelbase+.09,
  lateralSpeed:0,wheelbase:rig.wheelbase,handbrake:false
});
assert.ok(Math.abs(aboveDeadbandStability.yawRateError)>.07);
assert.ok(aboveDeadbandStability.yawTorque<0,
  "ESP torque must oppose yaw-rate error only after the deadband is exceeded.");
assert.equal(aboveDeadbandStability.active,true);
const oversteerStability=calculateStabilityControl({
  speed:12,forwardSpeed:12,steerAngle:.22,yawRate:-.5,
  lateralSpeed:2,wheelbase:rig.wheelbase,handbrake:false
});
assert.equal(oversteerStability.enabled,true);
assert.equal(oversteerStability.active,true);
assert.ok(oversteerStability.brakeForce>0&&oversteerStability.brakeForce<=2400);
assert.ok(oversteerStability.yawTorque>0,"A negative yaw-rate error must produce a positive correcting yaw moment.");
assert.equal(oversteerStability.brakeSide,1,
  "Excess negative yaw error must brake the right side to create a correcting yaw moment.");
const handbrakeStability=calculateStabilityControl({
  speed:12,forwardSpeed:12,steerAngle:.22,yawRate:-.5,
  lateralSpeed:2,wheelbase:rig.wheelbase,handbrake:true
});
assert.equal(handbrakeStability.enabled,false);
assert.equal(handbrakeStability.yawTorque,0,"Handbrake must disable the active yaw stabilizer too.");
assert.equal(handbrakeStability.brakeForce,0,
  "Holding the handbrake must disable ESC so the rear axle can intentionally rotate.");

const vehicleSource = await readFile(new URL("../engine-lab/src/VehicleController.mjs", import.meta.url), "utf8");
const buildWheelsBlock = vehicleSource.slice(vehicleSource.indexOf(" buildWheels(){"), vehicleSource.indexOf(" bodyMatrix(){"));
assert.ok(buildWheelsBlock.includes("pivot.parent=this.chassis"),
  "Every rendered wheel pivot must be parented to the rigid chassis, not updated as a free world-space object.");
assert.ok(vehicleSource.includes("calculateForwardJerk(forwardAcceleration,this.lastPhysicsAcceleration,dt)")
  && vehicleSource.includes("if(hasPreviousVelocity)this.lastPhysicsAcceleration=forwardAcceleration;"),
  "Jerk measurements must skip the initial interval after a reset until two valid acceleration samples exist.");
assert.ok(vehicleSource.includes("calculateForwardAcceleration(velocity,this.lastPhysicsVelocity,bodyForward,dt)"),
  "Longitudinal jerk diagnostics must use world-velocity deltas projected onto the current forward axis, not differences between projections on changing yaw axes.");
assert.ok(vehicleSource.includes("releaseAllInputs(){")
  && vehicleSource.includes("this.keys.clear()")
  && vehicleSource.includes("clearPhysicsHistory(){")
  && vehicleSource.includes("this.physicsHistory.length=0"),
  "The deterministic handling tests must be able to clear held controls and isolate fresh physics samples.");
assert.ok(vehicleSource.includes("brake:this.brake,handbrake:this.handbrake"),
  "Physics history must record service-brake and handbrake input on every simulation step.");
assert.ok(vehicleSource.includes("yaw:Number(yaw.toFixed(4))"),
  "The controller must publish chassis yaw for route-following and stability diagnostics.");
const physicsBlock = vehicleSource.slice(vehicleSource.indexOf(" stepPhysics(){"), vehicleSource.indexOf(" getPhysicsHistory(){"));
assert.ok(vehicleSource.includes("reboundDampingLimitRatio:.65")
  && vehicleSource.includes("Math.max(damperDemand,minimumDamperForce)"),
  "The rebound damper must preserve at least 35% of the spring's current support load.");
assert.ok(physicsBlock.includes("smoothDriveForce(previousDrive,tractionDrive,dt,P.driveTractionResponse)"),
  "Traction-limited rear drive force must be filtered per wheel so small spring-load changes do not feed a fore/aft shudder into the chassis.");
assert.ok(physicsBlock.includes("calculateSuspensionTravelVelocity(suspensionLength,previousLength,dt)"),
  "Damper force must use filtered relative wheel travel so bumps are not missed by a chassis-only velocity projection.");
assert.ok(physicsBlock.includes("this.physicsHistory.push(historySample)"),
  "The physics controller must retain per-step wheel loads and longitudinal jerk for diagnostics.");
const syncBlock = vehicleSource.slice(vehicleSource.indexOf(" syncVisuals(){"), vehicleSource.indexOf(" getPosition(){"));
assert.ok(syncBlock.includes("pivot.position.copyFrom(mount);pivot.position.y-=visualTravel"),
  "Rendered wheel hubs must move only along the chassis-local vertical axle axis.");
assert.ok(syncBlock.includes("pivot.rotationQuaternion=steer.multiply(spin)"),
  "Chassis-parented wheel pivots must not receive the chassis world rotation twice.");

console.log("HARD SUSPENSION / PITCH DAMPING PASS",JSON.stringify({
  staticSuspensionLoad,upwardSuspensionLoad,downwardSuspensionLoad,
  pitchTorque:calculatePitchStabilityTorque(.10,0),
  driveRamp:[driveRampFirst,driveRampSecond,driveRampRelease],tractionLimited,normalStability,oversteerStability,handbrakeStability
}));

const right = calculateAckermannAngles(0.7, rig.wheelbase, rig.track);
assert.ok(right.left > 0 && right.right > right.left, "Right-hand turn must steer right wheel tighter.");
const left = calculateAckermannAngles(-0.7, rig.wheelbase, rig.track);
assert.ok(left.right < 0 && Math.abs(left.left) > Math.abs(left.right), "Left-hand turn must steer left wheel tighter.");
assert.deepEqual(calculateAckermannAngles(0, rig.wheelbase, rig.track), { left: 0, right: 0 });
assert.equal(calculateSpeedSteerLimit(0,rig.wheelbase,7,.49),.49);
assert.ok(calculateSpeedSteerLimit(7.5,rig.wheelbase,7,.49)<.49);
assert.ok(calculateSpeedSteerLimit(15,rig.wheelbase,7,.49)<calculateSpeedSteerLimit(7.5,rig.wheelbase,7,.49));
const antiRollLeft=calculateAntiRollForces(.18,.02,26000);
assert.ok(antiRollLeft.leftY>0&&antiRollLeft.rightY<0,"A compressed left suspension must be lifted while the right side is pushed down.");
const antiRollRight=calculateAntiRollForces(.02,.18,26000);
assert.ok(antiRollRight.leftY<0&&antiRollRight.rightY>0,"A compressed right suspension must be lifted while the left side is pushed down.");
assert.deepEqual(calculateAntiRollForces(.08,.08,26000),{leftY:0,rightY:0});
assert.deepEqual(clampTireForce(1800, 900, 4000), { longitudinal: 1800, lateral: 900, scale: 1 });
const saturated = clampTireForce(4000, 3000, 3500);
assert.ok(Math.hypot(saturated.longitudinal, saturated.lateral) <= 3500.000001 && saturated.scale < 1);
assert.ok(calculateLateralTireForce(1, 5000, 4000) < 0, "lateral tyre force must oppose slip");
assert.ok(Math.abs(calculateLateralTireForce(100, 5000, 4000)) <= 3680.000001, "lateral tyre force must obey the grip limit");
const motion = calculateVehicleMotionTelemetry({ x: 3, y: 0, z: 10 }, 0, 0.42);
assert.ok(Math.abs(motion.forwardSpeed - 10) < 1e-9);
assert.ok(Math.abs(motion.lateralSpeed - 3) < 1e-9);
assert.ok(motion.slipAngle > 0 && motion.yawRate === 0.42);
assert.ok(Math.abs(wrapVehicleAngle(Math.PI * 1.5) + Math.PI * 0.5) < 1e-9);

console.log("COUNTACH SOURCE GEOMETRY PASS", JSON.stringify({
  rawBytes: raw.byteLength,
  encodedCharacters: encoded.length,
  frontTyre: front,
  rearTyre: rear,
  wheelbase: rig.wheelbase,
  track: rig.track,
  measuredWheelRadius: rig.wheelRadius
}));
console.log("VEHICLE CONTROLLER UNIT PASS", JSON.stringify({ right, left, saturated, frontStaticCompression, rearStaticCompression,steerLow:calculateSpeedSteerLimit(0,rig.wheelbase,7,.49),steerMid:calculateSpeedSteerLimit(7.5,rig.wheelbase,7,.49),steerHigh:calculateSpeedSteerLimit(15,rig.wheelbase,7,.49),antiRollLeft,antiRollRight }));

const closedHeadlightAngle = calculatePopUpHeadlightAngle(0);
const openHeadlightAngle = calculatePopUpHeadlightAngle(1);
const halfHeadlightAngle = calculatePopUpHeadlightAngle(0.5);
assert.ok(Math.abs(closedHeadlightAngle - Math.PI / 4) < 1e-10,
  "pop-up headlights must sit flush at the original 45-degree stowed angle");
assert.ok(Math.abs(openHeadlightAngle) < 1e-10,
  "pop-up headlights must rotate to the horizontal deployed position");
assert.ok(Math.abs(halfHeadlightAngle - Math.PI / 8) < 1e-10,
  "pop-up headlight interpolation must use a symmetric smoothstep midpoint");
console.log("POP-UP HEADLIGHT HINGE PASS: 45° stowed, 0° deployed, smooth midpoint.");
