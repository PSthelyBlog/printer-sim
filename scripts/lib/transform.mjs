// Pure matrix / Euler / quaternion math for blueprint transforms.
// Blueprint rotations are degrees, applied X then Y then Z — the exact
// semantics of Three.js's default Euler order (contract C5, C18), so a
// printed node behaves like `object.rotation.set(rx, ry, rz)` in Three.js.
// Matrices are 4x4 column-major (m[col*4 + row]), the glTF/Three.js layout.

export function degToRad(deg) {
  return (deg * Math.PI) / 180;
}

export function identity() {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

export function multiply(a, b) {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = s;
    }
  }
  return out;
}

// Rotation matrix for Euler angles in degrees, XYZ order (C18).
export function rotationXYZ([rxDeg, ryDeg, rzDeg]) {
  const x = degToRad(rxDeg);
  const y = degToRad(ryDeg);
  const z = degToRad(rzDeg);
  const a = Math.cos(x);
  const b = Math.sin(x);
  const c = Math.cos(y);
  const d = Math.sin(y);
  const e = Math.cos(z);
  const f = Math.sin(z);
  const ae = a * e;
  const af = a * f;
  const be = b * e;
  const bf = b * f;
  return [
    c * e, af + be * d, bf - ae * d, 0,
    -c * f, ae - bf * d, be + af * d, 0,
    d, -b * c, a * c, 0,
    0, 0, 0, 1,
  ];
}

// Local matrix M = T · R · S for a part's transform fields.
export function trsMatrix({ translate = [0, 0, 0], rotate = [0, 0, 0], scale = [1, 1, 1] } = {}) {
  const m = rotationXYZ(rotate);
  const [sx, sy, sz] = scale;
  return [
    m[0] * sx, m[1] * sx, m[2] * sx, 0,
    m[4] * sy, m[5] * sy, m[6] * sy, 0,
    m[8] * sz, m[9] * sz, m[10] * sz, 0,
    translate[0], translate[1], translate[2], 1,
  ];
}

export function applyMatrix(m, [x, y, z]) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

// Normal matrix: inverse-transpose of the world matrix's upper 3x3,
// column-major (m3[col*3 + row]). Required to transform normals under
// non-uniform scale (a rotated normal would skew). Determinant is never 0
// here: scale components are validated > 0 and rotations are proper.
export function normalMatrix(m4) {
  const a = m4[0], b = m4[1], c = m4[2];
  const d = m4[4], e = m4[5], f = m4[6];
  const g = m4[8], h = m4[9], i = m4[10];
  const det = a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e);
  // inverse = adjugate / det; transpose(inverse) = cofactor matrix / det
  return [
    (e * i - f * h) / det, -(d * i - f * g) / det, (d * h - e * g) / det,
    -(b * i - c * h) / det, (a * i - c * g) / det, -(a * h - b * g) / det,
    (b * f - c * e) / det, -(a * f - c * d) / det, (a * e - b * d) / det,
  ];
}

// Determinant of a 4x4 matrix's upper-left 3x3 — negative under a reflection
// (odd number of axis flips), which tells a writer to reverse triangle winding.
export function determinant3(m4) {
  const a = m4[0], b = m4[1], c = m4[2];
  const d = m4[4], e = m4[5], f = m4[6];
  const g = m4[8], h = m4[9], i = m4[10];
  return a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e);
}

export function applyMatrix3(m3, [x, y, z]) {
  return [
    m3[0] * x + m3[3] * y + m3[6] * z,
    m3[1] * x + m3[4] * y + m3[7] * z,
    m3[2] * x + m3[5] * y + m3[8] * z,
  ];
}

// Unit quaternion [x, y, z, w] for Euler angles in degrees, XYZ order —
// what the glTF node carries so loaders reconstruct the same rotation.
export function quaternionXYZ([rxDeg, ryDeg, rzDeg]) {
  const x = degToRad(rxDeg) / 2;
  const y = degToRad(ryDeg) / 2;
  const z = degToRad(rzDeg) / 2;
  const c1 = Math.cos(x);
  const c2 = Math.cos(y);
  const c3 = Math.cos(z);
  const s1 = Math.sin(x);
  const s2 = Math.sin(y);
  const s3 = Math.sin(z);
  return [
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 + s1 * s2 * c3,
    c1 * c2 * c3 - s1 * s2 * s3,
  ];
}
