// Lightweight pure-JS Quaternion & Vector3 math (Three.js [x, y, z, w] convention)

export function quatIdentity() {
  return { x: 0, y: 0, z: 0, w: 1 };
}

export function quatNormalize(q) {
  const len = Math.hypot(q.x, q.y, q.z, q.w);
  if (len < 1e-12) return quatIdentity();
  const inv = 1 / len;
  return { x: q.x * inv, y: q.y * inv, z: q.z * inv, w: q.w * inv };
}

export function quatMultiply(a, b) {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

export function quatFromAxisAngle(ax, ay, az, angle) {
  const half = angle * 0.5;
  const s = Math.sin(half);
  const len = Math.hypot(ax, ay, az);
  if (len < 1e-12) return quatIdentity();
  const inv = 1 / len;
  return {
    x: ax * inv * s,
    y: ay * inv * s,
    z: az * inv * s,
    w: Math.cos(half),
  };
}

export function rotateVecByQuat(vx, vy, vz, q) {
  // q * v * q^-1
  const qx = q.x;
  const qy = q.y;
  const qz = q.z;
  const qw = q.w;

  const ix = qw * vx + qy * vz - qz * vy;
  const iy = qw * vy + qz * vx - qx * vz;
  const iz = qw * vz + qx * vy - qy * vx;
  const iw = -qx * vx - qy * vy - qz * vz;

  return {
    x: ix * qw + iw * -qx + iy * -qz - iz * -qy,
    y: iy * qw + iw * -qy + iz * -qx - ix * -qz,
    z: iz * qw + iw * -qz + ix * -qy - iy * -qx,
  };
}

/**
 * Computes shortest-arc quaternion rotating unit vector A to unit vector B.
 */
export function quatFromUnitVectors(ax, ay, az, bx, by, bz) {
  const dot = ax * bx + ay * by + az * bz;
  if (dot < -0.999999) {
    // 180 deg rotation around orthogonal axis
    let ox = 1, oy = 0, oz = 0;
    if (Math.abs(ax) > 0.9) {
      ox = 0; oy = 0; oz = 1;
    }
    // cross(a, o)
    const cx = ay * oz - az * oy;
    const cy = az * ox - ax * oz;
    const cz = ax * oy - ay * ox;
    return quatFromAxisAngle(cx, cy, cz, Math.PI);
  }
  const cx = ay * bz - az * by;
  const cy = az * bx - ax * bz;
  const cz = ax * by - ay * bx;
  return quatNormalize({ x: cx, y: cy, z: cz, w: 1 + dot });
}
