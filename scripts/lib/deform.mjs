// Deformers (contract C55–C60): twist, taper, bend. Each reshapes a mesh
// part's own tessellated geometry along an axis. Positions are remapped and
// normals are recomputed via the deformation's analytic Jacobian —
// n' = normalize( J^{-T} n ) — so flat faces stay flat and lit surfaces are
// correct (not smoothed, not inverted). Stacked deformers apply in order
// (C60). All closed-form and deterministic. degToRad matches the plugin's
// degree convention (C5).

import { degToRad } from './transform.mjs';

const AXES = { x: 0, y: 1, z: 2 };

// --- 3x3 helpers (row-major) ---

// (M^-1)^T of a 3x3 (row-major). Exported for oracles: transpose(result)·M = I.
export function invTranspose3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  // inverse = adj/det; we return (inverse)^T = cofactor/det
  return [
    (e * i - f * h) / det, (f * g - d * i) / det, (d * h - e * g) / det,
    (c * h - b * i) / det, (a * i - c * g) / det, (b * g - a * h) / det,
    (b * f - c * e) / det, (c * d - a * f) / det, (a * e - b * d) / det,
  ];
}

export function mul3(m, [x, y, z]) {
  return [
    m[0] * x + m[1] * y + m[2] * z,
    m[3] * x + m[4] * y + m[5] * z,
    m[6] * x + m[7] * y + m[8] * z,
  ];
}

// Each deformer exposes { point(p) -> p', jac(p) -> 3x3 } in world axes,
// built from the geometry's extent along the deform axis. Exported for
// oracles (analytic jac vs finite-difference of point).
export function makeDeformer(kind, spec, extentInfo) {
  const axis = AXES[spec.axis ?? 'y'];
  const { min, extent, center } = extentInfo[axis];
  // the two cross axes (for twist/taper) and bend's displacement axis
  const b = (axis + 1) % 3;
  const c = (axis + 2) % 3;

  if (kind === 'twist') {
    // rotate the cross-plane by θ(u) = A · (u - min)/extent, so the far face
    // is rotated by exactly A relative to the near face; A = 0 ⇒ identity.
    const A = degToRad(spec.twist);
    const k = extent === 0 ? 0 : A / extent;
    return {
      point(p) {
        const theta = k * (p[axis] - min);
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);
        const out = [...p];
        out[b] = p[b] * cosT - p[c] * sinT;
        out[c] = p[b] * sinT + p[c] * cosT;
        return out;
      },
      jac(p) {
        const theta = k * (p[axis] - min);
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);
        // derivative of (b',c') w.r.t (axis,b,c); axis' = axis
        const m = [0, 0, 0, 0, 0, 0, 0, 0, 0];
        const set = (row, col, v) => { m[row * 3 + col] = v; };
        set(axis, axis, 1);
        // b' = pb cosθ - pc sinθ, θ = k(u-min)
        set(b, axis, k * (-p[b] * sinT - p[c] * cosT));
        set(b, b, cosT);
        set(b, c, -sinT);
        // c' = pb sinθ + pc cosθ
        set(c, axis, k * (p[b] * cosT - p[c] * sinT));
        set(c, b, sinT);
        set(c, c, cosT);
        return m;
      },
    };
  }

  if (kind === 'taper') {
    // scale the cross-plane by s(u) = lerp(1, f, t), t = (u-min)/extent;
    // f = 1 ⇒ identity. Near end (t=0) keeps size, far end (t=1) scales by f.
    const f = spec.taper;
    const slope = extent === 0 ? 0 : (f - 1) / extent;
    const s = (u) => 1 + slope * (u - min);
    return {
      point(p) {
        const sc = s(p[axis]);
        const out = [...p];
        out[b] = p[b] * sc;
        out[c] = p[c] * sc;
        return out;
      },
      jac(p) {
        const sc = s(p[axis]);
        const m = [0, 0, 0, 0, 0, 0, 0, 0, 0];
        const set = (row, col, v) => { m[row * 3 + col] = v; };
        set(axis, axis, 1);
        set(b, axis, slope * p[b]);
        set(b, b, sc);
        set(c, axis, slope * p[c]);
        set(c, c, sc);
        return m;
      },
    };
  }

  // bend: curve the `axis` extent into an arc of total angle A, displacing
  // along cross-axis b (rotation about cross-axis c). A = 0 ⇒ identity.
  const A = degToRad(spec.bend);
  if (A === 0 || extent === 0) {
    return { point: (p) => [...p], jac: () => [1, 0, 0, 0, 1, 0, 0, 0, 1] };
  }
  const R = extent / A;
  return {
    point(p) {
      const u = p[axis] - center;
      const v = p[b];
      const phi = u / R;
      const out = [...p];
      out[axis] = (R - v) * Math.sin(phi);
      out[b] = R - (R - v) * Math.cos(phi);
      // cross-axis c unchanged
      return out;
    },
    jac(p) {
      const u = p[axis] - center;
      const v = p[b];
      const phi = u / R;
      const cosP = Math.cos(phi);
      const sinP = Math.sin(phi);
      const m = [0, 0, 0, 0, 0, 0, 0, 0, 0];
      const set = (row, col, val) => { m[row * 3 + col] = val; };
      // along' = (R-v) sinφ
      set(axis, axis, (R - v) * cosP / R);
      set(axis, b, -sinP);
      // disp' = R - (R-v) cosφ
      set(b, axis, (R - v) * sinP / R);
      set(b, b, cosP);
      // other' = w
      set(c, c, 1);
      return m;
    },
  };
}

const KINDS = ['twist', 'taper', 'bend'];

function extentsOf(positions) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      if (positions[i + k] < min[k]) min[k] = positions[i + k];
      if (positions[i + k] > max[k]) max[k] = positions[i + k];
    }
  }
  return [0, 1, 2].map((k) => ({ min: min[k], extent: max[k] - min[k], center: (min[k] + max[k]) / 2 }));
}

// Apply an ordered list of deformers to a geometry, returning new geometry.
// Each deformer's extent is measured on the geometry as it enters that stage
// (so stacking composes), matching C60's "applied in the order written".
export function applyDeformers(geometry, deforms) {
  let positions = geometry.positions;
  let normals = geometry.normals;
  for (const spec of deforms) {
    const kind = KINDS.find((k) => k in spec);
    const extentInfo = extentsOf(positions);
    const d = makeDeformer(kind, spec, extentInfo);
    const nextP = new Array(positions.length);
    const nextN = new Array(normals.length);
    for (let i = 0; i < positions.length; i += 3) {
      const p = [positions[i], positions[i + 1], positions[i + 2]];
      const np = d.point(p);
      nextP[i] = np[0];
      nextP[i + 1] = np[1];
      nextP[i + 2] = np[2];
      const n0 = [normals[i], normals[i + 1], normals[i + 2]];
      const nt = mul3(invTranspose3(d.jac(p)), n0);
      let len = Math.hypot(nt[0], nt[1], nt[2]);
      // At a singular Jacobian (a taper collapsing the cross-section to a point,
      // or a bend through its own radius) the transformed normal is NaN/zero.
      // The surface normal is genuinely undefined there; fall back to the
      // pre-deform normal so we never emit NaN or a zero-length normal (C58).
      if (!Number.isFinite(len) || len < 1e-12) {
        nt[0] = n0[0];
        nt[1] = n0[1];
        nt[2] = n0[2];
        len = Math.hypot(nt[0], nt[1], nt[2]) || 1;
      }
      nextN[i] = nt[0] / len;
      nextN[i + 1] = nt[1] / len;
      nextN[i + 2] = nt[2] / len;
    }
    positions = nextP;
    normals = nextN;
  }
  return { ...geometry, positions, normals };
}

export { KINDS as DEFORM_KINDS };
