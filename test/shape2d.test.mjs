// Oracles for scripts/lib/shape2d.mjs. The independent oracle for
// triangulation is the shoelace formula: triangle areas must sum to the
// polygon area (metamorphic). Extrusion is checked with the prism identity
// volume = area × depth via the divergence theorem.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  signedArea, ensureCCW, triangulate, circleOutline, roundedRectOutline,
  flatMesh, extrudeMesh, mesh2d,
} from '../scripts/lib/shape2d.mjs';

function triArea2d(a, b, c) {
  return Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
}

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

// Star-shaped simple polygons around the origin: distinct angles on a 5°
// grid, radii >= 1. A polar-sorted vertex list is only guaranteed simple
// when no consecutive angular gap reaches 180°, so such sets are filtered
// out (with a >=180° gap the closing chord passes the origin's far side and
// can cross earlier edges).
const starPolygonArb = fc
  .array(fc.tuple(fc.integer({ min: 0, max: 71 }), fc.integer({ min: 10, max: 100 })), { minLength: 3, maxLength: 12 })
  .map((pairs) => [...new Map(pairs.map(([step, r]) => [step * 5, r])).entries()].sort((a, b) => a[0] - b[0]))
  .filter((entries) => {
    if (entries.length < 3) return false;
    const angles = entries.map(([deg]) => deg);
    let maxGap = 360 - angles[angles.length - 1] + angles[0];
    for (let i = 1; i < angles.length; i++) maxGap = Math.max(maxGap, angles[i] - angles[i - 1]);
    return maxGap < 180;
  })
  .map((entries) =>
    entries.map(([deg, r]) => [(r / 10) * Math.cos((deg * Math.PI) / 180), (r / 10) * Math.sin((deg * Math.PI) / 180)]),
  );

describe('signedArea and ensureCCW', () => {
  it('unit square CCW has area 1, CW has area -1', () => {
    const ccw = [[0, 0], [1, 0], [1, 1], [0, 1]];
    expect(signedArea(ccw)).toBe(1);
    expect(signedArea([...ccw].reverse())).toBe(-1);
  });

  it('ensureCCW makes any simple polygon counterclockwise without changing its area', () => {
    fc.assert(
      fc.property(starPolygonArb, (points) => {
        const flipped = [...points].reverse();
        for (const input of [points, flipped]) {
          const out = ensureCCW(input);
          expect(signedArea(out)).toBeGreaterThan(0);
          expect(Math.abs(signedArea(out))).toBeCloseTo(Math.abs(signedArea(input)), 10);
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe('triangulate (metamorphic area oracle)', () => {
  it('a simple polygon with n vertices yields exactly n-2 triangles covering its area', () => {
    fc.assert(
      fc.property(starPolygonArb, (raw) => {
        const points = ensureCCW(raw);
        const tris = triangulate(points);
        expect(tris.length).toBe(points.length - 2);
        const sum = tris.reduce((s, [a, b, c]) => s + triArea2d(points[a], points[b], points[c]), 0);
        expect(sum).toBeCloseTo(signedArea(points), 8);
      }),
      { numRuns: 150 },
    );
  });

  it('never emits a degenerate triangle, even for a collinear boundary vertex', () => {
    // (1,0) lies collinear between (0,0) and (2,0) — a naive ear test that
    // accepts zero-cross corners would clip a zero-area triangle here
    const poly = [[0, 0], [1, 0], [2, 0], [2, 1], [0, 1]];
    const tris = triangulate(poly);
    expect(tris.length).toBe(poly.length - 2);
    for (const [a, b, c] of tris) {
      expect(triArea2d(poly[a], poly[b], poly[c])).toBeGreaterThan(0);
    }
  });

  it('throws (rather than looping or emitting garbage) when no ear exists', () => {
    // clockwise input violates the CCW precondition: every corner scans reflex
    expect(() => triangulate([[0, 0], [0, 1], [1, 1], [1, 0]])).toThrow(/cannot triangulate/);
  });

  it('handles a concave (L-shaped) polygon', () => {
    const l = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]];
    const tris = triangulate(l);
    expect(tris.length).toBe(4);
    const sum = tris.reduce((s, [a, b, c]) => s + triArea2d(l[a], l[b], l[c]), 0);
    expect(sum).toBeCloseTo(3, 10); // L-shape area = 2x2 minus 1x1
  });
});

describe('outlines', () => {
  it('circle outline: n points all at radius, CCW', () => {
    const pts = circleOutline(2, 16);
    expect(pts.length).toBe(16);
    for (const [x, y] of pts) expect(Math.hypot(x, y)).toBeCloseTo(2, 12);
    expect(signedArea(pts)).toBeGreaterThan(0);
    // inscribed polygon area, exact
    expect(signedArea(pts)).toBeCloseTo(0.5 * 16 * 4 * Math.sin((2 * Math.PI) / 16), 10);
  });

  it('rounded rect outline: stays inside the rect, fills it minus the corner cutouts', () => {
    const pts = roundedRectOutline([4, 2], 0.5, 8);
    for (const [x, y] of pts) {
      expect(Math.abs(x)).toBeLessThanOrEqual(2 + 1e-12);
      expect(Math.abs(y)).toBeLessThanOrEqual(1 + 1e-12);
    }
    const exact = 4 * 2 - (4 - Math.PI) * 0.5 * 0.5; // rect minus square-vs-circle corner loss
    const approx = signedArea(pts);
    expect(approx).toBeGreaterThan(exact * 0.99);
    expect(approx).toBeLessThanOrEqual(exact + 1e-9);
  });
});

describe('flatMesh (C14)', () => {
  // @clause C14
  it('lies entirely in the xy-plane at z=0, faces +z, double-sided', () => {
    const mesh = flatMesh(ensureCCW([[0, 0], [3, 0], [3, 2], [0, 2]]));
    expect(mesh.doubleSided).toBe(true);
    for (let i = 0; i < mesh.positions.length; i += 3) {
      expect(mesh.positions[i + 2]).toBe(0);
      expect(mesh.normals.slice(i, i + 3)).toEqual([0, 0, 1]);
    }
    expect(mesh.indices.length / 3).toBe(2);
  });
});

describe('extrudeMesh (C14)', () => {
  // @clause C14
  it('prism identity: volume equals polygon area times depth, centered on z=0', () => {
    fc.assert(
      fc.property(starPolygonArb, fc.integer({ min: 1, max: 100 }), (raw, d10) => {
        const depth = d10 / 10;
        const points = ensureCCW(raw);
        const mesh = extrudeMesh(points, depth);
        expect(signedVolume(mesh)).toBeCloseTo(signedArea(points) * depth, 6);
        let zMin = Infinity;
        let zMax = -Infinity;
        for (let i = 2; i < mesh.positions.length; i += 3) {
          zMin = Math.min(zMin, mesh.positions[i]);
          zMax = Math.max(zMax, mesh.positions[i]);
        }
        expect(zMin).toBeCloseTo(-depth / 2, 10);
        expect(zMax).toBeCloseTo(depth / 2, 10);
      }),
      { numRuns: 100 },
    );
  });

  it('is watertight: every position-keyed edge is shared by exactly two triangles', () => {
    const mesh = extrudeMesh(ensureCCW([[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]]), 0.5);
    const key = (i) => mesh.positions.slice(i * 3, i * 3 + 3).join(',');
    const edges = new Map();
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const tri = [mesh.indices[i], mesh.indices[i + 1], mesh.indices[i + 2]];
      for (let e = 0; e < 3; e++) {
        const k = [key(tri[e]), key(tri[(e + 1) % 3])].sort().join('|');
        edges.set(k, (edges.get(k) ?? 0) + 1);
      }
    }
    for (const [k, count] of edges) expect(count, `edge ${k}`).toBe(2);
  });

  it('all normals are unit length', () => {
    const mesh = extrudeMesh(ensureCCW([[0, 0], [1, 0], [0.5, 2]]), 1);
    for (let i = 0; i < mesh.normals.length; i += 3) {
      expect(Math.hypot(mesh.normals[i], mesh.normals[i + 1], mesh.normals[i + 2])).toBeCloseTo(1, 12);
    }
  });
});

describe('mesh2d dispatch (C14)', () => {
  // @clause C14
  it('without extrude: flat double-sided mesh; with extrude: closed solid', () => {
    const flat = mesh2d({ type: 'circle', radius: 1, segments: 24 });
    expect(flat.doubleSided).toBe(true);
    const solid = mesh2d({ type: 'circle', radius: 1, segments: 24, extrude: 0.3 });
    expect(solid.doubleSided).toBeUndefined();
    expect(signedVolume(solid)).toBeGreaterThan(0);
  });

  it('routes roundedRect with its segment default, and rejects non-2D types', () => {
    const flat = mesh2d({ type: 'roundedRect', size: [2, 1], cornerRadius: 0.25 });
    expect(flat.doubleSided).toBe(true);
    // default cornerSegments 8 -> 4 corners x 9 points
    expect(flat.positions.length / 3).toBe(36);
    const solid = mesh2d({ type: 'roundedRect', size: [2, 1], cornerRadius: 0.25, cornerSegments: 2, extrude: 0.1 });
    expect(solid.doubleSided).toBeUndefined();
    expect(() => mesh2d({ type: 'box', size: [1, 1, 1] })).toThrow(/not a 2D shape type: "box"/);
  });

  it('polygon input direction does not matter (CW is normalized to CCW)', () => {
    const cw = { type: 'polygon', name: 'p', points: [[0, 1], [1, 0], [0, 0]] };
    const ccw = { type: 'polygon', name: 'p', points: [[0, 0], [1, 0], [0, 1]] };
    expect(mesh2d(cw).positions).toEqual(mesh2d(ccw).positions);
  });
});

// --- v0.6 UVs (C80, C81) ----------------------------------------------------
// Flat faces / extrusion caps: the outline's own (x, y) normalized to its
// bounding SQUARE (both axes over the larger extent), u = 0 at min-x,
// v = 0 at max-y. Walls: u = cumulative perimeter fraction, v = 0 front → 1 back.
describe('UVs (C80, C81)', () => {
  // an L-shaped simple polygon with a known non-square bbox: [0,4]×[0,2], m = 4
  const L = [[0, 0], [4, 0], [4, 1], [1, 1], [1, 2], [0, 2]];

  // @clause C80
  it('flatMesh: UVs are the outline normalized to its bounding square (exact, non-square bbox)', () => {
    const geom = flatMesh(L);
    const expected = L.flatMap(([x, y]) => [(x - 0) / 4, (2 - y) / 4]);
    expect(geom.uvs).toEqual(expected);
    expect(geom.uvs.length).toBe((geom.positions.length / 3) * 2);
  });

  // @clause C80
  it('extrudeMesh: both caps carry the outline map; walls sweep u by exact perimeter fractions', () => {
    const depth = 0.8;
    const geom = extrudeMesh(L, depth);
    const n = L.length;
    const capUV = L.flatMap(([x, y]) => [x / 4, (2 - y) / 4]);
    expect(geom.uvs.slice(0, n * 2)).toEqual(capUV); // front cap
    expect(geom.uvs.slice(n * 2, n * 4)).toEqual(capUV); // back cap
    // walls: recompute the perimeter independently
    const lens = L.map((p, i) => {
      const q = L[(i + 1) % n];
      return Math.hypot(q[0] - p[0], q[1] - p[1]);
    });
    const P = lens.reduce((a, b) => a + b, 0);
    let along = 0;
    for (let i = 0; i < n; i++) {
      const u0 = along / P;
      const u1 = (along + lens[i]) / P;
      along += lens[i];
      const base = (2 * n + i * 4) * 2;
      expect(geom.uvs.slice(base, base + 8)).toEqual([u0, 0, u0, 1, u1, 1, u1, 0]);
    }
  });

  // @clause C81
  it('every 2D mesh emits finite [0,1]² UVs and non-degenerate texture-space triangles', () => {
    const meshes = [
      flatMesh(circleOutline(1.3, 24)),
      flatMesh(roundedRectOutline([2, 1], 0.3, 4)),
      extrudeMesh(ensureCCW(L), 0.5),
    ];
    for (const geom of meshes) {
      expect(geom.uvs.length).toBe((geom.positions.length / 3) * 2);
      for (const c of geom.uvs) {
        expect(Number.isFinite(c)).toBe(true);
        expect(c).toBeGreaterThanOrEqual(0);
        expect(c).toBeLessThanOrEqual(1);
      }
      for (let t = 0; t < geom.indices.length; t += 3) {
        const [ia, ib, ic] = [geom.indices[t], geom.indices[t + 1], geom.indices[t + 2]];
        const [ua, va] = [geom.uvs[ia * 2], geom.uvs[ia * 2 + 1]];
        const [ub, vb] = [geom.uvs[ib * 2], geom.uvs[ib * 2 + 1]];
        const [uc, vc] = [geom.uvs[ic * 2], geom.uvs[ic * 2 + 1]];
        const uvArea = Math.abs((ub - ua) * (vc - va) - (uc - ua) * (vb - va)) / 2;
        expect(uvArea).toBeGreaterThan(1e-12);
      }
    }
  });
});
