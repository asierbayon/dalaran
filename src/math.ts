/** Column-major 4x4 matrices. Points are column vectors, so `A * B` applies B first. */

export type Mat4 = Float64Array;

export const identity = (): Mat4 => {
  const m = new Float64Array(16);
  m[0] = 1;
  m[5] = 1;
  m[10] = 1;
  m[15] = 1;
  return m;
};

export const multiplyMat4 = (a: Mat4, b: Mat4): Mat4 => {
  const out = new Float64Array(16);
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      out[col * 4 + row] =
        a[row] * b[col * 4] +
        a[4 + row] * b[col * 4 + 1] +
        a[8 + row] * b[col * 4 + 2] +
        a[12 + row] * b[col * 4 + 3];
    }
  }
  return out;
};

export const translation = (x: number, y: number, z: number): Mat4 => {
  const m = identity();
  m[12] = x;
  m[13] = y;
  m[14] = z;
  return m;
};

export const scaleMat = (s: number): Mat4 => {
  const m = identity();
  m[0] = s;
  m[5] = s;
  m[10] = s;
  return m;
};

export const rotationX = (radians: number): Mat4 => {
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  const m = identity();
  m[5] = c;
  m[6] = s;
  m[9] = -s;
  m[10] = c;
  return m;
};

export const rotationY = (radians: number): Mat4 => {
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  const m = identity();
  m[0] = c;
  m[2] = -s;
  m[8] = s;
  m[10] = c;
  return m;
};

export const rotationZ = (radians: number): Mat4 => {
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  const m = identity();
  m[0] = c;
  m[1] = s;
  m[4] = -s;
  m[5] = c;
  return m;
};

const DEG = Math.PI / 180;

/**
 * ADT placement, matching Noggit's `rotation_yzx` in Z-up world axes.
 *
 * Noggit builds `T * Ry * Rz * Rx` with a left-handed axis rotation: +X (90° around Z)
 * lands on -Y, and +Y (90° around X) lands on -Z. That is standard right-handed
 * `T * Ry(ry) * Rz(-rz) * Rx(-rx)`. Positions stay in the same axes as MCNK
 * (no 17066 remap). WMO-local doodads are already Z-up and do not use this.
 */
export const placementMatrix = (
  position: readonly [number, number, number],
  rotationDegrees: readonly [number, number, number],
  scale = 1,
): Mat4 => {
  const spin = multiplyMat4(
    rotationY(rotationDegrees[1] * DEG),
    multiplyMat4(rotationZ(-rotationDegrees[2] * DEG), rotationX(-rotationDegrees[0] * DEG)),
  );
  const placed = multiplyMat4(translation(position[0], position[1], position[2]), spin);
  if (scale === 1) {
    return placed;
  }
  return multiplyMat4(placed, scaleMat(scale));
};

export const quatToMat4 = (x: number, y: number, z: number, w: number): Mat4 => {
  const m = identity();
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;
  m[0] = 1 - (yy + zz);
  m[1] = xy + wz;
  m[2] = xz - wy;
  m[4] = xy - wz;
  m[5] = 1 - (xx + zz);
  m[6] = yz + wx;
  m[8] = xz + wy;
  m[9] = yz - wx;
  m[10] = 1 - (xx + yy);
  return m;
};

/** WMO doodad instance. The file stores a Z-up position and an xyzw quaternion. */
export const doodadMatrix = (
  position: readonly [number, number, number],
  quaternion: readonly [number, number, number, number],
  scale: number,
): Mat4 => {
  const local = multiplyMat4(
    translation(position[0], position[1], position[2]),
    multiplyMat4(quatToMat4(quaternion[0], quaternion[1], quaternion[2], quaternion[3]), scaleMat(scale)),
  );
  return local;
};

export const transformPoint = (m: Mat4, x: number, y: number, z: number): [number, number, number] => {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
};

export const transformNormal = (m: Mat4, x: number, y: number, z: number): [number, number, number] => {
  const nx = m[0] * x + m[4] * y + m[8] * z;
  const ny = m[1] * x + m[5] * y + m[9] * z;
  const nz = m[2] * x + m[6] * y + m[10] * z;
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
};
