// Oracles for scripts/lib/objmesh.mjs — the Wavefront OBJ parser (C110–C114).
// Falsifiable per-case checks: exact vertex/index census, deterministic
// dedup order, fan triangulation, the vt→v flip, computed-normal correctness
// (unit length and outward on a convex solid), negative-index resolution, and
// every malformed-input rejection naming its line.

import { describe, it, expect } from 'vitest';
import { parseObj } from '../scripts/lib/objmesh.mjs';

// A unit octahedron with NO vn/vt — forces normal computation. Convex and
// centered on the origin, so every correct vertex normal points outward:
// dot(normal, position) > 0.
const OCTA = `
v 1 0 0
v -1 0 0
v 0 1 0
v 0 -1 0
v 0 0 1
v 0 0 -1
f 3 5 1
f 3 1 6
f 3 6 2
f 3 2 5
f 4 1 5
f 4 5 2
f 4 2 6
f 4 6 1
`;

function ok(text) {
  const r = parseObj(text);
  expect(r.ok, r.ok ? '' : r.message).toBe(true);
  return r.geometry;
}

describe('parseObj — census and structure', () => {
  it('parses an 8-face octahedron to 6 shared vertices and 8 triangles', () => {
    const g = ok(OCTA);
    expect(g.positions.length / 3).toBe(6); // v reused across faces, deduped
    expect(g.indices.length).toBe(24); // 8 triangles
    expect(g.normals.length).toBe(g.positions.length);
    expect(g.uvs.length).toBe(g.positions.length / 3 * 2);
  });

  it('every index is in range', () => {
    const g = ok(OCTA);
    const n = g.positions.length / 3;
    for (const i of g.indices) expect(i).toBeGreaterThanOrEqual(0), expect(i).toBeLessThan(n);
  });

  it('fan-triangulates an n-gon: one quad face → 2 triangles', () => {
    const g = ok('v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\n');
    expect(g.positions.length / 3).toBe(4);
    expect(g.indices.length).toBe(6);
    // fan is (0,1,2),(0,2,3)
    expect(Array.from(g.indices)).toEqual([0, 1, 2, 0, 2, 3]);
  });

  it('dedupes identical v/vt/vn triplets and keeps distinct ones apart', () => {
    // two triangles sharing edge 1-2 but with DIFFERENT vt on that edge stay split
    const shared = ok('v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nf 1/1 2/1 3/1\nf 1/1 2/1 3/1\n');
    expect(shared.positions.length / 3).toBe(3); // second identical face adds nothing
    const split = ok('v 0 0 0\nv 1 0 0\nvt 0 0\nvt 1 1\nf 1/1 2/1 2/2\n');
    expect(split.positions.length / 3).toBe(3); // v2 appears with two different vt → two vertices
  });
});

describe('parseObj — attributes', () => {
  it('flips vt v to the image-top convention (OBJ bottom-left → engine top-left, C80)', () => {
    const g = ok('v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0.25 0.9\nf 1/1 2/1 3/1\n');
    expect(g.uvs[0]).toBeCloseTo(0.25, 12);
    expect(g.uvs[1]).toBeCloseTo(0.1, 12); // 1 - 0.9
  });

  it('uses file-provided normals verbatim (normalized), not computed ones', () => {
    const g = ok('v 0 0 0\nv 1 0 0\nv 0 1 0\nvn 0 0 5\nf 1//1 2//1 3//1\n');
    expect([g.normals[0], g.normals[1], g.normals[2]]).toEqual([0, 0, 1]); // 5 → unit
  });

  it('computed normals equal the exact triangle normal — pins every cross-product term', () => {
    // asymmetric triangle, first vertex OFF the origin, no edge operand equal
    // or unit-valued, so each *, / and − in the normal math is load-bearing:
    // e1=(2,3,5), e2=(3,4,2) ⇒ e1×e2 = (−14, 11, −1).
    const g = ok('v 1 1 1\nv 3 4 6\nv 4 5 3\nf 1 2 3\n');
    const len = Math.hypot(-14, 11, -1);
    const unit = [-14 / len, 11 / len, -1 / len];
    for (let v = 0; v < 3; v++) {
      for (let k = 0; k < 3; k++) expect(g.normals[v * 3 + k]).toBeCloseTo(unit[k], 9);
    }
  });

  it('computes unit outward normals when the file omits them (convex solid oracle)', () => {
    const g = ok(OCTA);
    for (let v = 0; v < g.positions.length / 3; v++) {
      const p = g.positions.slice(v * 3, v * 3 + 3);
      const n = g.normals.slice(v * 3, v * 3 + 3);
      expect(Math.hypot(...n)).toBeCloseTo(1, 9); // unit length
      const dot = p[0] * n[0] + p[1] * n[1] + p[2] * n[2];
      expect(dot, `vertex ${v} normal points outward`).toBeGreaterThan(0);
    }
  });

  it('resolves negative (relative) indices against the count so far', () => {
    const g = ok('v 0 0 0\nv 1 0 0\nv 0 1 0\nf -3 -2 -1\n');
    expect(Array.from(g.indices)).toEqual([0, 1, 2]);
  });

  it('is deterministic: the same text parses to identical geometry', () => {
    expect(ok(OCTA)).toEqual(ok(OCTA));
  });

  it('ignores comments, blank lines, and non-geometry statements (o/g/s/usemtl/mtllib)', () => {
    const g = ok('# hi\nmtllib x.mtl\no thing\ng grp\nusemtl m\nv 0 0 0\n\nv 1 0 0\ns 1\nv 0 1 0\nf 1 2 3\n');
    expect(g.positions.length / 3).toBe(3);
    expect(g.indices.length).toBe(3);
  });
});

describe('parseObj — rejections (never throws, names the line)', () => {
  const bad = (text, re) => {
    const r = parseObj(text);
    expect(r.ok).toBe(false);
    if (re) expect(r.message).toMatch(re);
  };
  it('rejects a file with no vertices', () => bad('vt 0 0\n# nothing else\n', /no vertices/));
  it('rejects a file with no faces', () => bad('v 0 0 0\nv 1 0 0\nv 0 1 0\n', /no faces/));
  it('rejects an out-of-range face index, naming the line', () => bad('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 9\n', /line 4/));
  it('rejects a zero face index', () => bad('v 0 0 0\nf 0 0 0\n', /face index/));
  it('rejects a degenerate face with fewer than 3 vertices', () => bad('v 0 0 0\nv 1 0 0\nf 1 2\n', /three vertices/));
  it('rejects a malformed vertex line', () => bad('v 0 0\nf 1 1 1\n', /vertex/));
});
