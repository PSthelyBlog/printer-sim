// Oracles for scripts/lib/geometry.mjs — analytic recomputation, not
// self-reference (C12): exact vertex/triangle censuses, exact bounding
// boxes, unit outward normals, positive signed volume (CCW winding), and
// closed-form tessellated volumes where they are exact.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { tessellate, box, sphere, cylinder, torus, plane, capsule, tube, wedge, prism } from '../scripts/lib/geometry.mjs';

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

describe('v0.3 compatibility (C64)', () => {
  // @clause C64 — a blueprint using no v0.4 feature (no mirror, deform, or new
  // primitive) prints byte-identically to its v0.3 output. The gear/showcase
  // goldens were generated before v0.4; re-printing must still match.
  it('the pre-v0.4 gear and showcase fixtures print byte-identically to their goldens', async () => {
    const { composeScene } = await import('../scripts/lib/compose.mjs');
    const { buildGltf } = await import('../scripts/lib/gltf.mjs');
    const { readFileSync, existsSync } = await import('node:fs');
    const { join, dirname } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const dir = dirname(fileURLToPath(import.meta.url));
    const reader = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null);
    for (const [fx, gold] of [
      [['fixtures', 'gear', 'gear.blueprint.json'], 'gear.gltf'],
      [['fixtures', 'showcase', 'showcase.blueprint.json'], 'showcase.gltf'],
    ]) {
      const res = composeScene(join(dir, ...fx), reader);
      expect(res.ok).toBe(true);
      expect(buildGltf(res.root).json).toBe(readFileSync(join(dir, 'goldens', gold), 'utf8'));
    }
  });
});

describe('capsule (C54)', () => {
  // @clause C54
  it('spans total height = height + 2·radius, radius on x/z, unit outward normals', () => {
    const g = capsule(0.5, 2, 32, 8);
    const { min, max } = bounds(g);
    expect(max[1] - min[1]).toBeCloseTo(2 + 2 * 0.5, 9); // cylinder + two caps
    expect(max[0]).toBeCloseTo(0.5, 9);
    expect(max[2]).toBeCloseTo(0.5, 9);
    checkNormalsUnit(g);
    checkWindingAgreesWithNormals(g);
    checkIndicesInRange(g);
    expect(signedVolume(g)).toBeGreaterThan(0);
  });

  it('volume approaches cylinder + sphere from below (faceted under-estimate)', () => {
    const [r, h] = [0.5, 2];
    const g = capsule(r, h, 64, 16);
    const exact = Math.PI * r * r * h + (4 / 3) * Math.PI * r ** 3;
    expect(signedVolume(g)).toBeGreaterThan(exact * 0.97);
    expect(signedVolume(g)).toBeLessThan(exact);
  });
});

describe('tube (C54)', () => {
  // @clause C54
  it('is hollow: exact ±(height/2) and ±outerRadius bounds, volume = ring prism difference', () => {
    const [ri, ro, h, n] = [0.5, 1, 2, 48];
    const g = tube(ri, ro, h, n);
    const { min, max } = bounds(g);
    expect(min[1]).toBeCloseTo(-1, 9);
    expect(max[1]).toBeCloseTo(1, 9);
    expect(max[0]).toBeCloseTo(ro, 9);
    checkNormalsUnit(g);
    checkWindingAgreesWithNormals(g);
    checkIndicesInRange(g);
    // inscribed-polygon annulus prism: (outer poly − inner poly) area × height
    const polyArea = (r) => 0.5 * n * r * r * Math.sin((2 * Math.PI) / n);
    expect(signedVolume(g)).toBeCloseTo((polyArea(ro) - polyArea(ri)) * h, 8);
  });

  it('has an inner wall whose normals point inward (toward the axis)', () => {
    const g = tube(0.5, 1, 2, 32);
    // a vertex on the inner wall at radius 0.5 has a normal pointing to -radial
    let foundInner = false;
    for (let i = 0; i < g.positions.length; i += 3) {
      const [x, , z] = [g.positions[i], g.positions[i + 1], g.positions[i + 2]];
      const r = Math.hypot(x, z);
      const dot = g.normals[i] * x + g.normals[i + 2] * z; // radial · normal
      // inner-wall vertices: radius 0.5 with a radial (non-cap) normal
      if (Math.abs(r - 0.5) < 1e-9 && Math.abs(dot) > 1e-6) {
        expect(dot).toBeLessThan(0); // inner wall normal points inward
        foundInner = true;
      }
    }
    expect(foundInner).toBe(true);
  });
});

describe('wedge (C54)', () => {
  // @clause C54
  it('is a right triangular prism: exact box bounds, exact half-box volume', () => {
    const g = wedge([2, 1, 3]);
    const { min, max } = bounds(g);
    expect([max[0] - min[0], max[1] - min[1], max[2] - min[2]]).toEqual([2, 1, 3]);
    expect(signedVolume(g)).toBeCloseTo(0.5 * 2 * 1 * 3, 12); // half the bounding box
    checkNormalsUnit(g);
    checkWindingAgreesWithNormals(g);
    checkIndicesInRange(g);
  });
});

describe('prism (C54)', () => {
  // @clause C54
  it('hexagonal prism: exact ±height/2 and hexagon bounds, exact closed-form volume', () => {
    const g = prism(6, 1, 2);
    const { min, max } = bounds(g);
    expect(min[1]).toBeCloseTo(-1, 12);
    expect(max[1]).toBeCloseTo(1, 12);
    // hexagon of circumradius 1: width across flats = √3, across corners = 2
    expect(max[0]).toBeCloseTo(1, 12);
    // exact regular-polygon prism volume: n·½R²·sin(2π/n)·h
    expect(signedVolume(g)).toBeCloseTo(6 * 0.5 * 1 * 1 * Math.sin((2 * Math.PI) / 6) * 2, 10);
    checkNormalsUnit(g);
    checkWindingAgreesWithNormals(g);
    checkIndicesInRange(g);
  });

  it('a triangular prism (3 sides) is the minimum, with 3 flat side faces', () => {
    const g = prism(3, 1, 1);
    expect(signedVolume(g)).toBeCloseTo(3 * 0.5 * 1 * 1 * Math.sin((2 * Math.PI) / 3) * 1, 10);
    checkWindingAgreesWithNormals(g);
  });

  it('more sides converge to a cylinder volume', () => {
    const v = signedVolume(prism(64, 1, 2));
    const cyl = Math.PI * 1 * 1 * 2;
    expect(v).toBeGreaterThan(cyl * 0.99);
    expect(v).toBeLessThan(cyl);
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

  it('routes the v0.4 primitives with their defaults', () => {
    expect(tessellate({ type: 'capsule', radius: 0.5, height: 1 }).positions.length).toBeGreaterThan(0);
    expect(tessellate({ type: 'tube', innerRadius: 0.5, outerRadius: 1, height: 1 }).positions.length).toBeGreaterThan(0);
    expect(tessellate({ type: 'wedge', size: [1, 1, 1] }).positions.length / 3).toBe(18);
    // prism(5): 5 side quads (2 tris each) + 2 fan caps (5 tris each) = 20
    expect(tessellate({ type: 'prism', sides: 5, radius: 1, height: 1 }).indices.length / 3).toBe(5 * 2 + 2 * 5);
  });

  it('throws a named error for unknown types (never silent)', () => {
    expect(() => tessellate({ type: 'teapot' })).toThrow(/no tessellator .* "teapot"/);
  });
});

// --- v0.6 UVs -------------------------------------------------------------
// Analytic UV oracles (C80): a vertex's texture coordinates must equal the
// closed-form parameterization of its POSITION, recomputed here independently
// — exact identities, not range checks. Topology oracles (C81): UV range/
// finiteness census, positive texture-space area for geometrically
// non-degenerate triangles, and a seam census (duplicate position+normal
// pairs may differ in UV only by the documented |Δu| = 1 wrap).

const TAU = 2 * Math.PI;
// angle of (x, z) from +x toward +z as a fraction of a full turn, in [0, 1)
function angleFrac(x, z) {
  const a = Math.atan2(z, x) / TAU;
  return a < 0 ? a + 1 : a;
}
// compare u against an angular fraction, allowing the seam column (0 vs 1)
function expectUWrap(u, frac) {
  const d = Math.abs(u - frac);
  expect(Math.min(d, Math.abs(d - 1))).toBeLessThan(1e-9);
}

function uvAt(geom, i) {
  return [geom.uvs[i * 2], geom.uvs[i * 2 + 1]];
}

function posAt(geom, i) {
  return geom.positions.slice(i * 3, i * 3 + 3);
}

const ALL_PRIMS = () => [
  ['box', box([1.5, 2, 0.5])],
  ['sphere', sphere(1.2, 16, 8)],
  ['cylinder', cylinder(0.7, 0.7, 2, 12)],
  ['cone', cylinder(0, 0.9, 1.5, 12)],
  ['torus', torus(1.5, 0.4, 8, 12)],
  ['plane', plane([2, 1])],
  ['capsule', capsule(0.5, 1.4, 12, 4)],
  ['tube', tube(0.4, 0.9, 1.2, 12)],
  ['wedge', wedge([1, 2, 3])],
  ['prism', prism(6, 1, 2)],
];

describe('UV census (C80, C81)', () => {
  // @clause C80
  it('every primitive emits one finite [0,1]² UV pair per vertex', () => {
    for (const [name, geom] of ALL_PRIMS()) {
      expect(geom.uvs.length, name).toBe((geom.positions.length / 3) * 2);
      for (const c of geom.uvs) {
        expect(Number.isFinite(c), name).toBe(true);
        expect(c, name).toBeGreaterThanOrEqual(0);
        expect(c, name).toBeLessThanOrEqual(1);
      }
    }
  });

  // @clause C81
  it('geometrically non-degenerate triangles have positive texture-space area', () => {
    for (const [name, geom] of ALL_PRIMS()) {
      for (let t = 0; t < geom.indices.length; t += 3) {
        const [ia, ib, ic] = [geom.indices[t], geom.indices[t + 1], geom.indices[t + 2]];
        const a = posAt(geom, ia);
        const b = posAt(geom, ib);
        const c = posAt(geom, ic);
        const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const cx = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
        const geomArea = Math.hypot(...cx) / 2;
        if (geomArea < 1e-9) continue; // degenerate in space (e.g. capsule pole ring) — exempt
        const [ua, va] = uvAt(geom, ia);
        const [ub, vb] = uvAt(geom, ib);
        const [uc, vc] = uvAt(geom, ic);
        const uvArea = Math.abs((ub - ua) * (vc - va) - (uc - ua) * (vb - va)) / 2;
        expect(uvArea, `${name} tri@${t}`).toBeGreaterThan(1e-12);
      }
    }
  });

  // @clause C81
  it('duplicate position+normal vertices differ in UV only by the documented |Δu|=1 seam wrap', () => {
    for (const [name, geom] of ALL_PRIMS()) {
      const seen = new Map();
      const nv = geom.positions.length / 3;
      for (let i = 0; i < nv; i++) {
        const key = [...posAt(geom, i), geom.normals[i * 3], geom.normals[i * 3 + 1], geom.normals[i * 3 + 2]]
          .map((x) => x.toFixed(9)).join(',');
        const uv = uvAt(geom, i);
        if (!seen.has(key)) {
          seen.set(key, uv);
          continue;
        }
        const [u0, v0] = seen.get(key);
        const du = Math.abs(uv[0] - u0);
        const dv = Math.abs(uv[1] - v0);
        const same = du < 1e-12 && dv < 1e-12;
        const seam = Math.abs(du - 1) < 1e-12 && dv < 1e-12;
        // on the vertical axis (sphere/capsule poles) u is genuinely undefined
        const [px, , pz] = posAt(geom, i);
        const pole = Math.hypot(px, pz) < 1e-9 && dv < 1e-12;
        expect(same || seam || pole, `${name} vertex ${i}`).toBe(true);
      }
    }
  });
});

describe('UV parameterizations are the closed forms (C80)', () => {
  // @clause C80
  it('box: every face covers the unit square with all four corners of {0,1}²', () => {
    fc.assert(
      fc.property(dimArb, dimArb, dimArb, (w, h, d) => {
        const geom = box([w, h, d]);
        for (let f = 0; f < 6; f++) {
          const got = [0, 1, 2, 3].map((k) => uvAt(geom, f * 4 + k));
          // the four corners hit all of {0,1}² exactly once (a bijection) — the
          // per-corner ORDER is the orientation, asserted separately below
          expect([...got].sort().map((p) => p.join())).toEqual([[0, 0], [0, 1], [1, 0], [1, 1]].map((p) => p.join()));
        }
      }),
    );
  });

  // @clause C80 — texture ORIENTATION is consistent across faces: image "up"
  // (decreasing v) is world +Y on all four side faces (−Z on the top cap, +Z
  // on the bottom), and image "right" (increasing u) is uAxis = vAxis × normal.
  // Independent of the tessellator's winding tangents — a box textured with a
  // pattern reads upright on every side, not rotated 90° on +x/−z (the 0.6.1 fix).
  it('box: image-up tracks the documented world axis on every face, unmirrored', () => {
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    fc.assert(
      fc.property(dimArb, dimArb, dimArb, (w, h, d) => {
        const geom = box([w, h, d]);
        const half = [w / 2, h / 2, d / 2];
        for (let f = 0; f < 6; f++) {
          const n = posAt(geom, f * 4 + 0).map((_, k) => geom.normals[(f * 4) * 3 + k]);
          const vAxis = n[1] !== 0 ? (n[1] > 0 ? [0, 0, -1] : [0, 0, 1]) : [0, 1, 0];
          const uAxis = cross(vAxis, n);
          const halfU = Math.abs(dot(uAxis, half));
          const halfV = Math.abs(dot(vAxis, half));
          const c = n.map((k, i) => k * half[i]);
          for (let k = 0; k < 4; k++) {
            const p = posAt(geom, f * 4 + k);
            const off = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
            const [u, v] = uvAt(geom, f * 4 + k);
            expect(Math.abs(u - (dot(off, uAxis) / halfU + 1) / 2), `face ${f} u`).toBeLessThan(1e-12);
            expect(Math.abs(v - (1 - (dot(off, vAxis) / halfV + 1) / 2)), `face ${f} v`).toBeLessThan(1e-12);
          }
        }
      }),
    );
  });

  // @clause C80 — the load-bearing user property stated implementation-free:
  // on all four upright (side) faces the top-of-image (v→0) is the +Y end.
  it('box: on every side face the higher-Y vertices sit at the image top', () => {
    const geom = box([2, 3, 4]);
    for (let f = 0; f < 6; f++) {
      const ny = geom.normals[(f * 4) * 3 + 1];
      if (ny !== 0) continue; // caps have no "up"
      let hi = f * 4;
      let lo = f * 4;
      for (let i = f * 4; i < f * 4 + 4; i++) {
        if (posAt(geom, i)[1] > posAt(geom, hi)[1]) hi = i;
        if (posAt(geom, i)[1] < posAt(geom, lo)[1]) lo = i;
      }
      expect(uvAt(geom, hi)[1], `face ${f} top`).toBe(0); // highest Y → image top
      expect(uvAt(geom, lo)[1], `face ${f} bottom`).toBe(1);
    }
  });

  // @clause C80
  it('sphere: u is the longitude fraction from +x toward +z, v the pole-to-pole fraction', () => {
    const r = 1.3;
    const geom = sphere(r, 16, 8);
    const nv = geom.positions.length / 3;
    for (let i = 0; i < nv; i++) {
      const [x, y, z] = posAt(geom, i);
      const [u, v] = uvAt(geom, i);
      expect(Math.abs(v - Math.acos(Math.max(-1, Math.min(1, y / r))) / Math.PI)).toBeLessThan(1e-9);
      if (Math.hypot(x, z) > 1e-9) expectUWrap(u, angleFrac(x, z)); // poles: u is free
    }
  });

  // @clause C80
  it('cylinder wall: u = angle fraction, v = 0 top ring → 1 bottom; caps: planar disc map, v flipped below', () => {
    const r = 0.8;
    const h = 2;
    const n = 12;
    const geom = cylinder(r, r, h, n);
    const nv = geom.positions.length / 3;
    for (let i = 0; i < nv; i++) {
      const [x, y, z] = posAt(geom, i);
      const ny = geom.normals[i * 3 + 1];
      const [u, v] = uvAt(geom, i);
      if (Math.abs(ny) < 1e-9) {
        // wall vertex
        expectUWrap(u, angleFrac(x, z));
        expect(v).toBe(y > 0 ? 0 : 1);
      } else if (Math.hypot(x, z) < 1e-12) {
        expect([u, v]).toEqual([0.5, 0.5]); // cap centers
      } else {
        expect(Math.abs(u - (x / r + 1) / 2)).toBeLessThan(1e-9);
        const expected = ny > 0 ? (z / r + 1) / 2 : (1 - z / r) / 2;
        expect(Math.abs(v - expected)).toBeLessThan(1e-9);
      }
    }
  });

  // @clause C80
  it('torus: u = main-angle fraction, v = tube-angle fraction', () => {
    const R = 1.5;
    const t = 0.4;
    const geom = torus(R, t, 8, 12);
    const nv = geom.positions.length / 3;
    for (let i = 0; i < nv; i++) {
      const [x, y, z] = posAt(geom, i);
      const [u, v] = uvAt(geom, i);
      expectUWrap(u, angleFrac(x, z));
      expectUWrap(v, angleFrac((Math.hypot(x, z) - R) / t, y / t));
    }
  });

  // @clause C80
  it('plane: outline normalized to its bounding square, +y at the image top (exact corners, non-square)', () => {
    // 2×1 plane, larger extent 2: u spans [0,1], v spans [0, 0.5]
    expect(plane([2, 1]).uvs).toEqual([0, 0.5, 1, 0.5, 1, 0, 0, 0]);
    // square plane covers the unit square exactly
    expect(plane([3, 3]).uvs).toEqual([0, 1, 1, 1, 1, 0, 0, 0]);
  });

  // @clause C80
  it('capsule: u = angle fraction, v = arc-length fraction from the +y pole', () => {
    const r = 0.5;
    const h = 1.4;
    const hh = h / 2;
    const L = Math.PI * r + h;
    const geom = capsule(r, h, 12, 4);
    const nv = geom.positions.length / 3;
    for (let i = 0; i < nv; i++) {
      const [x, y, z] = posAt(geom, i);
      const [u, v] = uvAt(geom, i);
      if (Math.hypot(x, z) > 1e-9) expectUWrap(u, angleFrac(x, z));
      let arc;
      if (y > hh + 1e-12) arc = r * Math.acos(Math.max(-1, Math.min(1, (y - hh) / r)));
      else if (y >= -hh - 1e-12) arc = (Math.PI / 2) * r + (hh - y);
      else arc = (Math.PI / 2) * r + h + r * Math.asin(Math.max(-1, Math.min(1, (-hh - y) / r)));
      expect(Math.abs(v - arc / L), `vertex ${i}`).toBeLessThan(1e-9);
    }
  });

  // @clause C80
  it('tube: both walls u = angle fraction / v by ring; caps planar map scaled by the OUTER radius', () => {
    const ri = 0.4;
    const ro = 0.9;
    const geom = tube(ri, ro, 1.2, 12);
    const nv = geom.positions.length / 3;
    for (let i = 0; i < nv; i++) {
      const [x, y, z] = posAt(geom, i);
      const ny = geom.normals[i * 3 + 1];
      const [u, v] = uvAt(geom, i);
      if (Math.abs(ny) < 1e-9) {
        expectUWrap(u, angleFrac(x, z));
        expect(v).toBe(y > 0 ? 0 : 1);
      } else {
        expect(Math.abs(u - (x / ro + 1) / 2)).toBeLessThan(1e-9);
        const expected = ny > 0 ? (z / ro + 1) / 2 : (1 - z / ro) / 2;
        expect(Math.abs(v - expected)).toBeLessThan(1e-9);
      }
    }
  });

  // @clause C80
  it('wedge: quads cover the unit square in corner order; end caps map to (0,1),(1,1),(0,0)', () => {
    const geom = wedge([1, 2, 3]);
    // 3 quads of 4 vertices, then 2 triangles of 3
    for (let f = 0; f < 3; f++) {
      expect([0, 1, 2, 3].map((k) => uvAt(geom, f * 4 + k))).toEqual([[0, 1], [1, 1], [1, 0], [0, 0]]);
    }
    for (let f = 0; f < 2; f++) {
      expect([0, 1, 2].map((k) => uvAt(geom, 12 + f * 3 + k))).toEqual([[0, 1], [1, 1], [0, 0]]);
    }
  });

  // @clause C80
  it('prism: each side face covers the unit square (u along the edge, v = 0 top → 1 bottom); caps planar', () => {
    const sides = 6;
    const r = 1;
    const geom = prism(sides, r, 2);
    for (let f = 0; f < sides; f++) {
      expect([0, 1, 2, 3].map((k) => uvAt(geom, f * 4 + k))).toEqual([[0, 0], [1, 0], [1, 1], [0, 1]]);
    }
    // caps follow the disc map (v flipped on the bottom)
    const nv = geom.positions.length / 3;
    for (let i = sides * 4; i < nv; i++) {
      const [x, , z] = posAt(geom, i);
      const ny = geom.normals[i * 3 + 1];
      const [u, v] = uvAt(geom, i);
      if (Math.hypot(x, z) < 1e-12) {
        expect([u, v]).toEqual([0.5, 0.5]);
      } else {
        expect(Math.abs(u - (x / r + 1) / 2)).toBeLessThan(1e-9);
        expect(Math.abs(v - (ny > 0 ? (z / r + 1) / 2 : (1 - z / r) / 2))).toBeLessThan(1e-9);
      }
    }
  });
});
