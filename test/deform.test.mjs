// Oracles for scripts/lib/deform.mjs (contract C55–C60). The load-bearing
// checks are: identity (twist-0 / taper-1 byte-identical), the metamorphic
// far-face mapping (twist rotates the far face by exactly A, taper scales it
// by f), the independent normal check (analytic Jacobian vs central-difference
// of the point map at fixed extent — proves n' = J^-T n is right), and that
// stacked deformers honor order (C60).

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { applyDeformers, makeDeformer, invTranspose3, mul3 } from '../scripts/lib/deform.mjs';
import { box, cylinder } from '../scripts/lib/geometry.mjs';
import { degToRad } from '../scripts/lib/transform.mjs';

const fixedExtent = (min, ext, center) => [0, 1, 2].map(() => ({ min, extent: ext, center }));

function numericJac(d, p, eps = 1e-6) {
  const J = [];
  for (let col = 0; col < 3; col++) {
    const pp = [...p]; pp[col] += eps;
    const pm = [...p]; pm[col] -= eps;
    const fp = d.point(pp); const fm = d.point(pm);
    for (let row = 0; row < 3; row++) J[row * 3 + col] = (fp[row] - fm[row]) / (2 * eps);
  }
  return J;
}

// The normal-transform primitives underpin every deformer's C58 normals.
// Pin them directly and exactly (a loose "points outward" check let subtle
// cofactor/multiply arithmetic errors survive).
describe('normal-transform math (C58)', () => {
  const mat3vec = (m, v) => [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
  const matmul3 = (a, b) => {
    const out = new Array(9).fill(0);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) out[r * 3 + c] += a[r * 3 + k] * b[k * 3 + c];
    return out;
  };
  const transpose3 = (m) => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];

  it('mul3 is the standard matrix·vector product', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: -9, max: 9 }), { minLength: 9, maxLength: 9 }), fc.array(fc.integer({ min: -9, max: 9 }), { minLength: 3, maxLength: 3 }), (m, v) => {
        expect(mul3(m, v)).toEqual(mat3vec(m, v));
      }),
      { numRuns: 100 },
    );
  });

  it('invTranspose3(M) satisfies transpose(result)·M = identity', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: -50, max: 50 }), { minLength: 9, maxLength: 9 }), (m) => {
        const [a, b, c, d, e, f, g, h, i] = m;
        const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
        fc.pre(Math.abs(det) > 1); // invertible, away from singular
        const prod = matmul3(transpose3(invTranspose3(m)), m); // = M^-1 · M = I
        for (let k = 0; k < 9; k++) expect(prod[k]).toBeCloseTo(k % 4 === 0 ? 1 : 0, 6);
      }),
      { numRuns: 150 },
    );
  });

  it('invTranspose3 equals (M^-1)^T for a known matrix', () => {
    // diagonal(2,4,5): inverse diag(1/2,1/4,1/5), transpose same
    expect(invTranspose3([2, 0, 0, 0, 4, 0, 0, 0, 5])).toEqual([0.5, 0, 0, 0, 0.25, 0, 0, 0, 0.2]);
  });
});

describe('identity cases (C55, C56)', () => {
  // @clause C55
  it('twist 0 leaves positions and normals byte-identical', () => {
    const g = box([1, 2, 1]);
    const out = applyDeformers(g, [{ twist: 0, axis: 'y' }]);
    expect(out.positions).toEqual(g.positions);
    expect(out.normals).toEqual(g.normals);
  });

  // @clause C56
  it('taper 1 leaves positions and normals byte-identical', () => {
    const g = box([1, 2, 1]);
    const out = applyDeformers(g, [{ taper: 1, axis: 'y' }]);
    expect(out.positions).toEqual(g.positions);
    expect(out.normals).toEqual(g.normals);
  });

  // @clause C57
  it('bend 0 leaves positions and normals byte-identical', () => {
    const g = box([1, 2, 1]);
    const out = applyDeformers(g, [{ bend: 0, axis: 'y' }]);
    expect(out.positions).toEqual(g.positions);
    expect(out.normals).toEqual(g.normals);
  });
});

describe('twist far-face mapping (C55)', () => {
  // @clause C55
  it('the far face is rotated by exactly the twist angle relative to the near face', () => {
    const g = box([1, 2, 1]); // y in [-1, 1]
    const A = 90;
    const out = applyDeformers(g, [{ twist: A, axis: 'y' }]);
    // near face at y=-1 is unrotated; a corner (0.5, -1, 0.5) stays put
    const near = findVertex(g, 0.5, -1, 0.5);
    expect(out.positions.slice(near, near + 3).map((v) => +v.toFixed(6))).toEqual([0.5, -1, 0.5]);
    // far face at y=+1: xz rotated by 90° about +y (matching the engine's
    // rotation sense, +z→+x, so +x→-z): (0.5,0.5) -> (0.5, -0.5)
    const far = findVertex(g, 0.5, 1, 0.5);
    const p = out.positions.slice(far, far + 3);
    expect(p[1]).toBeCloseTo(1, 9);
    expect(Math.hypot(p[0], p[2])).toBeCloseTo(Math.hypot(0.5, 0.5), 9); // radius preserved
    // relative rotation near->far equals A: angle of far minus angle of near
    const angFar = Math.atan2(p[2], p[0]);
    const angNear = Math.atan2(0.5, 0.5);
    let d = angNear - angFar; // engine twists clockwise about +y for +A
    while (d < 0) d += 2 * Math.PI;
    expect(d).toBeCloseTo(degToRad(A), 6);
  });
});

describe('taper far cross-section (C56)', () => {
  // @clause C56
  it('tapering to factor f scales the far cross-section by exactly f, near unchanged', () => {
    const g = box([2, 2, 2]); // y in [-1,1]; near y=-1 scale 1, far y=+1 scale f
    const f = 0.25;
    const out = applyDeformers(g, [{ taper: f, axis: 'y' }]);
    const near = findVertex(g, 1, -1, 1); // near corner keeps x,z = ±1
    expect(out.positions.slice(near, near + 3).map((v) => +v.toFixed(6))).toEqual([1, -1, 1]);
    const far = findVertex(g, 1, 1, 1);
    const p = out.positions.slice(far, far + 3);
    expect(p[0]).toBeCloseTo(f, 9);
    expect(p[2]).toBeCloseTo(f, 9);
    expect(p[1]).toBeCloseTo(1, 9); // along-axis position unchanged
  });
});

describe('normal correctness — analytic Jacobian vs finite difference (C58)', () => {
  const ext = fixedExtent(-1, 2, 0);
  const sample = [[0.5, 0.7, 0.3], [-0.4, 0.2, -0.6], [0.1, -0.9, 0.8], [0.9, -0.5, -0.2]];
  const specs = [
    { twist: 60, axis: 'y' }, { twist: -120, axis: 'x' },
    { taper: 0.4, axis: 'y' }, { taper: 1.5, axis: 'z' },
    { bend: 45, axis: 'y' }, { bend: 90, axis: 'x' },
  ];
  for (const spec of specs) {
    const kind = Object.keys(spec).find((k) => ['twist', 'taper', 'bend'].includes(k));
    // @clause C58
    it(`${kind} ${spec[kind]} axis ${spec.axis}: analytic jac matches numeric jac`, () => {
      const d = makeDeformer(kind, spec, ext);
      for (const p of sample) {
        const A = d.jac(p);
        const N = numericJac(d, p);
        for (let i = 0; i < 9; i++) expect(Math.abs(A[i] - N[i]), `${kind} entry ${i} at ${p}`).toBeLessThan(1e-5);
      }
    });
  }

  // @clause C58 — the recomputed normals must agree with the DEFORMED faces,
  // not just be unit length. This pins the whole n' = J^-T n path (invTranspose
  // and the matrix-vector multiply): a sign/arithmetic error there flips or
  // skews normals so they disagree with the actual deformed surface.
  it('deformed vertex normals agree with the deformed geometry (outward-facing)', () => {
    for (const spec of [
      { twist: 75, axis: 'y' }, { twist: -100, axis: 'z' },
      { taper: 0.35, axis: 'y' }, { taper: 1.8, axis: 'x' },
      { bend: 60, axis: 'y' },
    ]) {
      const g = applyDeformers(cylinder(0.5, 0.5, 2, 24), [spec]);
      let checked = 0;
      for (let i = 0; i < g.indices.length; i += 3) {
        const [ia, ib, ic] = [g.indices[i], g.indices[i + 1], g.indices[i + 2]];
        const a = g.positions.slice(ia * 3, ia * 3 + 3);
        const b = g.positions.slice(ib * 3, ib * 3 + 3);
        const c = g.positions.slice(ic * 3, ic * 3 + 3);
        const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const face = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
        if (Math.hypot(...face) < 1e-9) continue;
        let dot = 0;
        for (const j of [ia, ib, ic]) dot += face[0] * g.normals[j * 3] + face[1] * g.normals[j * 3 + 1] + face[2] * g.normals[j * 3 + 2];
        expect(dot, `${JSON.stringify(spec)} tri ${i} normal disagrees with deformed face`).toBeGreaterThan(0);
        checked++;
      }
      expect(checked).toBeGreaterThan(10);
    }
  });

  // @clause C58 — end to end: after deform, normals are unit and consistent
  // with the deformed surface (property-based over random twists/tapers)
  it('deformed normals stay unit length for random amounts', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('twist', 'taper', 'bend'),
        fc.constantFrom('x', 'y', 'z'),
        fc.integer({ min: -180, max: 180 }),
        (kind, axis, amt) => {
          const value = kind === 'taper' ? Math.max(0.1, (amt + 200) / 200) : amt;
          const out = applyDeformers(cylinder(0.5, 0.5, 2, 16), [{ [kind]: value, axis }]);
          for (let i = 0; i < out.normals.length; i += 3) {
            const len = Math.hypot(out.normals[i], out.normals[i + 1], out.normals[i + 2]);
            expect(Math.abs(len - 1)).toBeLessThan(1e-9);
          }
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe('singular deformations never emit NaN normals (C58)', () => {
  const finiteUnit = (out, label) => {
    for (let i = 0; i < out.normals.length; i += 3) {
      const [x, y, z] = [out.normals[i], out.normals[i + 1], out.normals[i + 2]];
      expect(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z), `${label}: NaN/Inf normal at ${i}`).toBe(true);
      expect(Math.abs(Math.hypot(x, y, z) - 1), `${label}: non-unit normal at ${i}`).toBeLessThan(1e-9);
    }
    for (const v of out.positions) expect(Number.isFinite(v)).toBe(true);
  };

  // @clause C58 — taper to a point collapses the far cross-section (det = 0 in
  // the Jacobian); normals must stay finite and unit, not NaN.
  it('taper to 0 (a spike) yields finite unit normals', () => {
    finiteUnit(applyDeformers(box([2, 2, 2]), [{ taper: 0, axis: 'y' }]), 'taper-0 box');
    finiteUnit(applyDeformers(cylinder(0.5, 0.5, 2, 24), [{ taper: 0, axis: 'y' }]), 'taper-0 cylinder');
  });

  // @clause C58 — a bend of 360° over the extent curls the part through its own
  // radius of curvature; the Jacobian goes singular at the neutral line.
  it('an extreme bend yields finite unit normals', () => {
    finiteUnit(applyDeformers(box([1, 4, 1]), [{ bend: 360, axis: 'y' }]), 'bend-360 box');
  });

  it('taper through zero (negative far factor) stays finite', () => {
    finiteUnit(applyDeformers(box([2, 2, 2]), [{ taper: -0.5, axis: 'y' }]), 'taper -0.5');
  });
});

describe('stacked deformers honor order (C60)', () => {
  // @clause C60
  it('order matters for non-commuting deformers: twist-x then twist-y ≠ reversed', () => {
    // rotations about different axes do not commute, so the written order
    // must be honored, not normalized
    const g = box([1, 2, 1]);
    const a = applyDeformers(g, [{ twist: 90, axis: 'x' }, { twist: 90, axis: 'y' }]);
    const b = applyDeformers(g, [{ twist: 90, axis: 'y' }, { twist: 90, axis: 'x' }]);
    let maxDiff = 0;
    for (let i = 0; i < a.positions.length; i++) maxDiff = Math.max(maxDiff, Math.abs(a.positions[i] - b.positions[i]));
    expect(maxDiff).toBeGreaterThan(0.1);
  });

  it('twist and taper about the SAME axis commute (isotropic scale ∘ rotation) — order is still honored, just equal here', () => {
    const g = box([1, 2, 1]);
    const a = applyDeformers(g, [{ twist: 90, axis: 'y' }, { taper: 0.3, axis: 'y' }]);
    const b = applyDeformers(g, [{ taper: 0.3, axis: 'y' }, { twist: 90, axis: 'y' }]);
    for (let i = 0; i < a.positions.length; i++) expect(a.positions[i]).toBeCloseTo(b.positions[i], 9);
  });

  it('applies each deformer in sequence (two twists compose additively on the far face)', () => {
    const g = box([1, 2, 1]);
    const once = applyDeformers(g, [{ twist: 90, axis: 'y' }]);
    const twice = applyDeformers(g, [{ twist: 45, axis: 'y' }, { twist: 45, axis: 'y' }]);
    // two 45° twists on the same axis ≈ one 90° twist (extent is re-measured
    // but stays the same since twist preserves the y-extent)
    for (let i = 0; i < once.positions.length; i++) {
      expect(twice.positions[i]).toBeCloseTo(once.positions[i], 6);
    }
  });
});

function findVertex(g, x, y, z) {
  for (let i = 0; i < g.positions.length; i += 3) {
    if (Math.abs(g.positions[i] - x) < 1e-9 && Math.abs(g.positions[i + 1] - y) < 1e-9 && Math.abs(g.positions[i + 2] - z) < 1e-9) return i;
  }
  throw new Error(`vertex ${x},${y},${z} not found`);
}

// --- v0.6: deformers never touch UVs (C90) ---------------------------------
describe('UV passthrough (C90)', () => {
  // @clause C90
  it('twist + taper + bend move positions but leave UVs byte-identical to the undeformed part', () => {
    const before = cylinder(0.7, 0.7, 2, 12);
    const after = applyDeformers(before, [{ twist: 90 }, { taper: 0.5 }, { bend: 45 }]);
    expect(after.uvs).toEqual(before.uvs);
    expect(after.positions).not.toEqual(before.positions); // the deform actually ran
  });
});
