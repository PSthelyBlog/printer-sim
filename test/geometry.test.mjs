// Oracles for scripts/lib/geometry.mjs — analytic recomputation, not
// self-reference (C12): exact vertex/triangle censuses, exact bounding
// boxes, unit outward normals, positive signed volume (CCW winding), and
// closed-form tessellated volumes where they are exact.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { tessellate, box, sphere, cylinder, torus, plane } from '../scripts/lib/geometry.mjs';

const dimArb = fc.integer({ min: 1, max: 500 }).map((v) => v / 10); // 0.1..50

function bounds({ positions }) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], positions[i + k]);
      max[k] = Math.max(max[k], positions[i + k]);
    }
  }
  return { min, max };
}

// Divergence-theorem signed volume: positive iff triangles are CCW viewed
// from outside. Exact for closed polyhedra.
function signedVolume({ positions, indices }) {
  let v = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]].map((j) => positions.slice(j * 3, j * 3 + 3));
    v +=
      (a[0] * (b[1] * c[2] - b[2] * c[1]) +
        a[1] * (b[2] * c[0] - b[0] * c[2]) +
        a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  return v;
}

function checkNormalsUnit({ normals }) {
  for (let i = 0; i < normals.length; i += 3) {
    const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
    expect(Math.abs(len - 1)).toBeLessThan(1e-12);
  }
}

// Every triangle's geometric normal must agree with its vertices' shading
// normals — catches inverted winding and inward normals per-face.
function checkWindingAgreesWithNormals({ positions, normals, indices }) {
  for (let i = 0; i < indices.length; i += 3) {
    const [ia, ib, ic] = [indices[i], indices[i + 1], indices[i + 2]];
    const a = positions.slice(ia * 3, ia * 3 + 3);
    const b = positions.slice(ib * 3, ib * 3 + 3);
    const c = positions.slice(ic * 3, ic * 3 + 3);
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const g = [
      e1[1] * e2[2] - e1[2] * e2[1],
      e1[2] * e2[0] - e1[0] * e2[2],
      e1[0] * e2[1] - e1[1] * e2[0],
    ];
    const gLen = Math.hypot(...g);
    if (gLen < 1e-12) continue; // degenerate triangle contributes nothing
    let dot = 0;
    for (const j of [ia, ib, ic]) {
      dot += g[0] * normals[j * 3] + g[1] * normals[j * 3 + 1] + g[2] * normals[j * 3 + 2];
    }
    expect(dot, `triangle at index ${i} winds against its normals`).toBeGreaterThan(0);
  }
}

function checkIndicesInRange({ positions, indices }) {
  const count = positions.length / 3;
  for (const idx of indices) {
    expect(Number.isInteger(idx)).toBe(true);
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(idx).toBeLessThan(count);
  }
  expect(indices.length % 3).toBe(0);
}

describe('box (C12)', () => {
  // @clause C12
  it('unit cube: exact census, exact 1x1x1 bounds, unit axis-aligned normals', () => {
    const g = box([1, 1, 1]);
    expect(g.positions.length / 3).toBe(24);
    expect(g.indices.length / 3).toBe(12);
    expect(bounds(g)).toEqual({ min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] });
    checkNormalsUnit(g);
    for (let i = 0; i < g.normals.length; i += 3) {
      const n = g.normals.slice(i, i + 3);
      expect(n.filter((v) => v === 0).length).toBe(2);
      expect(Math.abs(n.find((v) => v !== 0))).toBe(1);
    }
    checkWindingAgreesWithNormals(g);
    checkIndicesInRange(g);
  });

  // @clause C12
  it('any box: exact bounds and exact volume w*h*d', () => {
    fc.assert(
      fc.property(dimArb, dimArb, dimArb, (w, h, d) => {
        const g = box([w, h, d]);
        const { min, max } = bounds(g);
        expect(max[0] - min[0]).toBeCloseTo(w, 12);
        expect(max[1] - min[1]).toBeCloseTo(h, 12);
        expect(max[2] - min[2]).toBeCloseTo(d, 12);
        expect(signedVolume(g)).toBeCloseTo(w * h * d, 8);
      }),
      { numRuns: 50 },
    );
  });
});

describe('sphere (C12)', () => {
  it('census: (wS+1)*(hS+1) vertices, 2*wS*(hS-1) triangles', () => {
    const g = sphere(1, 8, 6);
    expect(g.positions.length / 3).toBe(9 * 7);
    expect(g.indices.length / 3).toBe(2 * 8 * 5);
    checkIndicesInRange(g);
  });

  it('normals are unit, radial, and winding is outward', () => {
    const g = sphere(2, 12, 8);
    checkNormalsUnit(g);
    for (let i = 0; i < g.positions.length; i += 3) {
      // radial: position = radius * normal
      expect(g.positions[i]).toBeCloseTo(2 * g.normals[i], 10);
      expect(g.positions[i + 1]).toBeCloseTo(2 * g.normals[i + 1], 10);
      expect(g.positions[i + 2]).toBeCloseTo(2 * g.normals[i + 2], 10);
    }
    checkWindingAgreesWithNormals(g);
  });

  it('volume converges to (4/3)πr³ from below', () => {
    const r = 1.5;
    const v = signedVolume(sphere(r, 32, 16));
    const exact = (4 / 3) * Math.PI * r ** 3;
    expect(v).toBeGreaterThan(exact * 0.97);
    expect(v).toBeLessThan(exact);
  });

  it('bounds are exactly ±r on every axis', () => {
    const g = sphere(3, 16, 8);
    const { min, max } = bounds(g);
    expect(min.map((v) => Math.abs(v + 3) < 1e-9)).toEqual([true, true, true]);
    expect(max.map((v) => Math.abs(v - 3) < 1e-9)).toEqual([true, true, true]);
  });
});

describe('cylinder and cone (C12, C15)', () => {
  // @clause C12
  it('cylinder volume is exactly the inscribed-prism volume', () => {
    const [r, h, n] = [1.2, 2.5, 24];
    const g = cylinder(r, r, h, n);
    const ringArea = 0.5 * n * r * r * Math.sin((2 * Math.PI) / n);
    expect(signedVolume(g)).toBeCloseTo(ringArea * h, 8);
    checkNormalsUnit(g);
    checkWindingAgreesWithNormals(g);
    checkIndicesInRange(g);
  });

  it('cone volume is exactly one third of the prism volume', () => {
    const [r, h, n] = [1, 3, 32];
    const g = cylinder(0, r, h, n);
    const ringArea = 0.5 * n * r * r * Math.sin((2 * Math.PI) / n);
    expect(signedVolume(g)).toBeCloseTo((ringArea * h) / 3, 8);
    checkWindingAgreesWithNormals(g);
  });

  // @clause C15
  it('the axis is +Y: height spans y, radius spans x/z', () => {
    const g = cylinder(1, 1, 4, 16);
    const { min, max } = bounds(g);
    expect(min[1]).toBeCloseTo(-2, 12);
    expect(max[1]).toBeCloseTo(2, 12);
    expect(max[0]).toBeCloseTo(1, 12);
    expect(max[2]).toBeCloseTo(1, 12);
  });

  // @clause C12
  it('cone side normals are exactly perpendicular to the slant surface', () => {
    const [r, h, n] = [1, 3, 8];
    const g = cylinder(0, r, h, n);
    // analytic slant normal at angle θ: (cosθ·h, r, sinθ·h) / √(h²+r²)
    const len = Math.hypot(h, r);
    for (let i = 0; i <= n; i++) {
      const theta = (i / n) * 2 * Math.PI;
      // top ring first (n+1 vertices), then bottom ring — same normals
      for (const vi of [i, i + n + 1]) {
        expect(g.normals[vi * 3]).toBeCloseTo((Math.cos(theta) * h) / len, 10);
        expect(g.normals[vi * 3 + 1]).toBeCloseTo(r / len, 10);
        expect(g.normals[vi * 3 + 2]).toBeCloseTo((Math.sin(theta) * h) / len, 10);
      }
    }
  });

  it('cone has no top cap fan but keeps its base cap', () => {
    const nSeg = 8;
    const coneTris = cylinder(0, 1, 1, nSeg).indices.length / 3;
    const cylTris = cylinder(1, 1, 1, nSeg).indices.length / 3;
    // cylinder: 2n side + n top cap + n bottom cap; cone: n side + n bottom cap
    expect(cylTris).toBe(4 * nSeg);
    expect(coneTris).toBe(2 * nSeg);
  });
});

describe('torus (C12, C15)', () => {
  it('lies flat: y-extent is ±tube, x/z extent is ±(radius+tube)', () => {
    const g = torus(2, 0.5, 12, 24);
    const { min, max } = bounds(g);
    expect(min[1]).toBeCloseTo(-0.5, 9);
    expect(max[1]).toBeCloseTo(0.5, 9);
    expect(max[0]).toBeCloseTo(2.5, 9);
    expect(max[2]).toBeCloseTo(2.5, 9);
  });

  it('volume approximates 2π²Rr² from below, normals unit, winding outward', () => {
    const [R, r] = [2, 0.5];
    const g = torus(R, r, 24, 48);
    const exact = 2 * Math.PI * Math.PI * R * r * r;
    const v = signedVolume(g);
    expect(v).toBeGreaterThan(exact * 0.97);
    expect(v).toBeLessThan(exact);
    checkNormalsUnit(g);
    checkWindingAgreesWithNormals(g);
    checkIndicesInRange(g);
  });
});

describe('plane (C14)', () => {
  it('is a single double-sided quad in the xy-plane at z=0 facing +z', () => {
    const g = plane([2, 4]);
    // exact corner census, CCW from bottom-left
    expect(g.positions).toEqual([-1, -2, 0, 1, -2, 0, 1, 2, 0, -1, 2, 0]);
    expect(g.indices).toEqual([0, 1, 2, 0, 2, 3]);
    expect(g.doubleSided).toBe(true);
    for (let i = 0; i < 4; i++) {
      expect(g.positions[i * 3 + 2]).toBe(0);
      expect(g.normals.slice(i * 3, i * 3 + 3)).toEqual([0, 0, 1]);
    }
    const { min, max } = bounds(g);
    expect(min.slice(0, 2)).toEqual([-1, -2]);
    expect(max.slice(0, 2)).toEqual([1, 2]);
    checkWindingAgreesWithNormals(g);
  });
});

describe('tessellate dispatch', () => {
  it('routes every 3D primitive type and applies documented segment defaults', () => {
    expect(tessellate({ type: 'box', size: [1, 1, 1] }).positions.length / 3).toBe(24);
    expect(tessellate({ type: 'sphere', radius: 1 }).positions.length / 3).toBe(33 * 17);
    expect(tessellate({ type: 'cylinder', radius: 1, height: 1 }).indices.length / 3).toBe(4 * 32);
    expect(tessellate({ type: 'cone', radius: 1, height: 1 }).indices.length / 3).toBe(2 * 32);
    expect(tessellate({ type: 'torus', radius: 2, tube: 0.5 }).indices.length / 3).toBe(2 * 24 * 48);
    expect(tessellate({ type: 'plane', size: [1, 1] }).indices.length / 3).toBe(2);
  });

  it('throws a named error for unknown types (never silent)', () => {
    expect(() => tessellate({ type: 'teapot' })).toThrow(/no tessellator .* "teapot"/);
  });
});
