// Return the maximum safe camera distance along an anchor-to-camera ray.
// A hit outside the segment or materially off the ray is rejected.
export function calculateSafeCameraDistance(origin, destination, hitPoint, margin = 0.75, maxRayError = 1.0) {
  const values = [
    origin?.x, origin?.y, origin?.z,
    destination?.x, destination?.y, destination?.z,
    hitPoint?.x, hitPoint?.y, hitPoint?.z,
    margin, maxRayError
  ];
  if (!values.every(Number.isFinite) || margin < 0 || maxRayError < 0) {
    throw new TypeError("Camera collision requires finite points and non-negative tolerances.");
  }

  const dx = destination.x - origin.x;
  const dy = destination.y - origin.y;
  const dz = destination.z - origin.z;
  const lengthSquared = dx * dx + dy * dy + dz * dz;
  if (lengthSquared < 1e-8) return null;

  const length = Math.sqrt(lengthSquared);
  const t = (
    (hitPoint.x - origin.x) * dx
    + (hitPoint.y - origin.y) * dy
    + (hitPoint.z - origin.z) * dz
  ) / lengthSquared;

  if (t < 0 || t > 1) return null;

  const missX = hitPoint.x - (origin.x + dx * t);
  const missY = hitPoint.y - (origin.y + dy * t);
  const missZ = hitPoint.z - (origin.z + dz * t);
  if (Math.hypot(missX, missY, missZ) > maxRayError) return null;

  return Math.max(0.05, t * length - margin);
}
