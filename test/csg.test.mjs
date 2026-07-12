// Oracles for scripts/lib/csg.mjs (contract C65–C79). CSG's defining property
// IS set membership, so the primary oracle classifies sampled points two ways
// — against the result mesh (independent ray-parity) and against the operands'
// set rule — and requires agreement. Backed by signed-volume-via-divergence
// with the inclusion–exclusion identities (C70), a watertight edge census
// (C69), metamorphic identities, and the reject paths (C71/C72/C77). Every
// oracle here is independent of csg.mjs's own arithmetic.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { box, cylinder, plane } from '../scripts/lib/geometry.mjs';
import { booleanOf, booleanGeometry, isClosedSurface, assertTriangleBudget, MAX_CSG_TRIANGLES, MAX_BSP_DEPTH } from '../scripts/lib/csg.mjs';
import { composeScene } from '../scripts/lib/compose.mjs';
import { geometryFor } from '../scripts/lib/meshgeom.mjs';
import { buildGltf } from '../scripts/lib/gltf.mjs';
import { buildGlb } from '../scripts/lib/glb.mjs';
import { buildObj } from '../scripts/lib/obj.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const diskReader = (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } };
const csgFixture = () => composeScene(join(here, 'fixtures', 'csg', 'csg.blueprint.json'), diskReader);

// --- independent geometry oracles (no shared code with csg.mjs) ------------
const P = (g, i) => [g.positions[i * 3], g.positions[i * 3 + 1], g.positions[i * 3 + 2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// Signed volume via the divergence theorem: (1/6) Σ v0·(v1×v2). Positive for
// an outward-wound closed mesh.
function signedVolume(g) {
  let V = 0;
  for (let i = 0; i < g.indices.length; i += 3) {
    V += dot(P(g, g.indices[i]), cross(P(g, g.indices[i + 1]), P(g, g.indices[i + 2])));
  }
  return V / 6;
}

// Area-weighted normal integral ∮ n dA. Zero (per component) iff the surface
// is closed — robust to triangulation and T-junctions.
function areaNormalSum(g) {
  const s = [0, 0, 0];
  for (let i = 0; i < g.indices.length; i += 3) {
    const a = P(g, g.indices[i]);
    const n = cross(sub(P(g, g.indices[i + 1]), a), sub(P(g, g.indices[i + 2]), a));
    s[0] += n[0] / 2; s[1] += n[1] / 2; s[2] += n[2] / 2;
  }
  return s;
}

// Point-in-mesh by ray parity (Möller–Trumbore), skew direction to dodge
// axis-aligned faces. Odd crossings ⇒ inside.
const DIR = (() => { const v = [0.31234, 0.57531, 0.75567]; const l = Math.hypot(...v); return [v[0] / l, v[1] / l, v[2] / l]; })();
function crossings(orig, g) {
  let c = 0;
  for (let i = 0; i < g.indices.length; i += 3) {
    const a = P(g, g.indices[i]); const b = P(g, g.indices[i + 1]); const cc = P(g, g.indices[i + 2]);
    const e1 = sub(b, a); const e2 = sub(cc, a);
    const p = cross(DIR, e2); const det = dot(e1, p);
    if (Math.abs(det) < 1e-12) continue;
    const inv = 1 / det; const t0 = sub(orig, a);
    const u = dot(t0, p) * inv; if (u < 0 || u > 1) continue;
    const q = cross(t0, e1); const v = dot(DIR, q) * inv; if (v < 0 || u + v > 1) continue;
    if (dot(e2, q) * inv > 1e-9) c++;
  }
  return c;
}
const inMesh = (g, pt) => crossings(pt, g) % 2 === 1;

// Undirected edge census keyed by position: a watertight, edge-manifold mesh
// has every edge shared by exactly two triangles.
function edgeCounts(g) {
  const m = new Map();
  const key = (i) => `${g.positions[i * 3]},${g.positions[i * 3 + 1]},${g.positions[i * 3 + 2]}`;
  const addEdge = (i, j) => { const a = key(i); const b = key(j); const k = a < b ? `${a}|${b}` : `${b}|${a}`; m.set(k, (m.get(k) ?? 0) + 1); };
  for (let i = 0; i < g.indices.length; i += 3) {
    addEdge(g.indices[i], g.indices[i + 1]);
    addEdge(g.indices[i + 1], g.indices[i + 2]);
    addEdge(g.indices[i + 2], g.indices[i]);
  }
  return [...m.values()];
}

const translateGeom = (g, d) => ({ positions: g.positions.map((v, i) => v + d[i % 3]), normals: g.normals.slice(), indices: g.indices.slice() });
const unitNormals = (g) => { for (let i = 0; i < g.normals.length; i += 3) { if (Math.abs(Math.hypot(g.normals[i], g.normals[i + 1], g.normals[i + 2]) - 1) > 1e-6) return false; } return true; };

// Sample a deterministic grid, skipping a band around every listed axis plane
// so both classifications are unambiguous away from the true boundary.
function sampleGrid(lo, hi, step, keep) {
  const pts = [];
  for (let x = lo; x <= hi; x += step) for (let y = lo; y <= hi; y += step) for (let z = lo; z <= hi; z += step) {
    if (keep([x, y, z])) pts.push([x, y, z]);
  }
  return pts;
}
const BAND = 0.02;
const boxPlanes = [-0.5, 0.5, 0, 1];
const nearBoxPlane = (c) => boxPlanes.some((pl) => Math.abs(c - pl) < BAND);
const awayFromFaces = ([x, y, z]) => !nearBoxPlane(x) && !nearBoxPlane(y) && !nearBoxPlane(z);
// A at origin (±0.5), B shifted [0.5,0.5,0.5] ([0,1]^3): overlap octant [0,0.5]^3,
// NO coplanar faces (generic position ⇒ clean manifold output).
const inA = ([x, y, z]) => x > -0.5 && x < 0.5 && y > -0.5 && y < 0.5 && z > -0.5 && z < 0.5;
const inB = ([x, y, z]) => x > 0 && x < 1 && y > 0 && y < 1 && z > 0 && z < 1;

describe('set membership — the defining property (C68)', () => {
  // @clause C68
  it('union: a point is inside iff inside either operand', () => {
    const A = box([1, 1, 1]);
    const B = translateGeom(box([1, 1, 1]), [0.5, 0.5, 0.5]);
    const U = booleanOf('union', [A, B]);
    const pts = sampleGrid(-0.6, 1.1, 0.1, awayFromFaces);
    expect(pts.length).toBeGreaterThan(200);
    for (const p of pts) expect(inMesh(U, p)).toBe(inA(p) || inB(p));
  });

  // @clause C68
  it('subtract: a point is inside iff inside the first and outside the rest', () => {
    const A = box([1, 1, 1]);
    const B = translateGeom(box([1, 1, 1]), [0.5, 0.5, 0.5]);
    const S = booleanOf('subtract', [A, B]);
    for (const p of sampleGrid(-0.6, 1.1, 0.1, awayFromFaces)) {
      expect(inMesh(S, p)).toBe(inA(p) && !inB(p));
    }
  });

  // @clause C68
  it('intersect: a point is inside iff inside every operand', () => {
    const A = box([1, 1, 1]);
    const B = translateGeom(box([1, 1, 1]), [0.5, 0.5, 0.5]);
    const I = booleanOf('intersect', [A, B]);
    for (const p of sampleGrid(-0.6, 1.1, 0.1, awayFromFaces)) {
      expect(inMesh(I, p)).toBe(inA(p) && inB(p));
    }
  });

  // @clause C68 — a non-box operand: drill a round hole through a plate.
  it('subtract of a cylinder from a plate is a hole (membership)', () => {
    const plate = box([2, 0.5, 2]);
    const drill = cylinder(0.3, 0.3, 1, 32); // through y ∈ [-0.5,0.5], plate is y ∈ [-0.25,0.25]
    const holed = booleanOf('subtract', [plate, drill]);
    const inPlate = ([x, y, z]) => Math.abs(x) < 1 && Math.abs(y) < 0.25 && Math.abs(z) < 1;
    const inHole = ([x, , z]) => Math.hypot(x, z) < 0.3;
    let sampled = 0;
    for (let x = -0.95; x <= 0.95; x += 0.1) for (let y = -0.2; y <= 0.2; y += 0.1) for (let z = -0.95; z <= 0.95; z += 0.1) {
      const r = Math.hypot(x, z);
      if (Math.abs(r - 0.3) < 0.05) continue; // band around the hole wall
      sampled++;
      expect(inMesh(holed, [x, y, z])).toBe(inPlate([x, y, z]) && !inHole([x, y, z]));
    }
    expect(sampled).toBeGreaterThan(100);
  });
});

describe('proper solid — watertight, outward, positive volume (C69)', () => {
  const fixtures = () => {
    const A = box([1, 1, 1]);
    const B = translateGeom(box([1, 1, 1]), [0.5, 0.5, 0.5]);
    return { union: booleanOf('union', [A, B]), subtract: booleanOf('subtract', [A, B]), intersect: booleanOf('intersect', [A, B]) };
  };
  for (const op of ['union', 'subtract', 'intersect']) {
    // @clause C69
    it(`${op} result has positive signed volume and unit normals`, () => {
      const g = fixtures()[op];
      expect(signedVolume(g)).toBeGreaterThan(0);
      expect(unitNormals(g)).toBe(true);
    });
    // @clause C69
    it(`${op} result is a closed surface (∮ n dA = 0)`, () => {
      const s = areaNormalSum(fixtures()[op]);
      for (const c of s) expect(Math.abs(c)).toBeLessThan(1e-9);
    });
    // @clause C69
    it(`${op} result is edge-manifold (every edge shared by exactly 2 triangles)`, () => {
      for (const count of edgeCounts(fixtures()[op])) expect(count).toBe(2);
    });
  }
});

describe('volume algebra and metamorphic identities (C70)', () => {
  const A = () => box([1, 1, 1]);
  const B = () => translateGeom(box([1, 1, 1]), [0.5, 0.5, 0.5]);

  // @clause C70
  it('inclusion–exclusion: vol(A∪B) = vol(A) + vol(B) − vol(A∩B)', () => {
    const a = A(); const b = B();
    const volA = signedVolume(a); const volB = signedVolume(b);
    const volU = signedVolume(booleanOf('union', [a, b]));
    const volI = signedVolume(booleanOf('intersect', [a, b]));
    expect(volU).toBeCloseTo(volA + volB - volI, 6);
  });

  // @clause C70
  it('vol(A−B) = vol(A) − vol(A∩B), and the overlap octant is 0.125', () => {
    const a = A(); const b = B();
    const volA = signedVolume(a);
    const volI = signedVolume(booleanOf('intersect', [a, b]));
    const volS = signedVolume(booleanOf('subtract', [a, b]));
    expect(volI).toBeCloseTo(0.125, 6); // [0,0.5]^3
    expect(volS).toBeCloseTo(volA - volI, 6);
  });

  // @clause C70
  it('idempotence: A∪A and A∩A reproduce A; A−A is empty', () => {
    const a = A();
    expect(signedVolume(booleanOf('union', [a, a]))).toBeCloseTo(1, 6);
    expect(signedVolume(booleanOf('intersect', [a, a]))).toBeCloseTo(1, 6);
    expect(booleanOf('subtract', [a, a]).indices.length).toBe(0);
  });

  // @clause C70
  it('commutativity: A∪B and B∪A agree on volume and membership', () => {
    const a = A(); const b = B();
    const ab = booleanOf('union', [a, b]); const ba = booleanOf('union', [b, a]);
    expect(signedVolume(ab)).toBeCloseTo(signedVolume(ba), 6);
    for (const p of sampleGrid(-0.6, 1.1, 0.15, awayFromFaces)) expect(inMesh(ab, p)).toBe(inMesh(ba, p));
  });

  // @clause C70
  it('a subtract of a disjoint solid leaves volume unchanged', () => {
    const a = A(); const far = translateGeom(box([1, 1, 1]), [5, 5, 5]);
    expect(signedVolume(booleanOf('subtract', [a, far]))).toBeCloseTo(1, 6);
    expect(signedVolume(booleanOf('union', [a, far]))).toBeCloseTo(2, 6);
  });
});

describe('n-ary operations and subtract semantics (C65)', () => {
  const A = box([1, 1, 1]);
  const B = translateGeom(box([1, 1, 1]), [0.5, 0.5, 0.5]);      // +corner octant
  const C = translateGeom(box([1, 1, 1]), [-0.5, -0.5, -0.5]);   // −corner octant (disjoint from B)

  // @clause C65
  it('subtract [A,B,C] = A minus the union of the rest (both corners removed)', () => {
    const g = booleanOf('subtract', [A, B, C]);
    expect(signedVolume(g)).toBeCloseTo(1 - 0.125 - 0.125, 6);
    const inC = ([x, y, z]) => x > -1 && x < 0 && y > -1 && y < 0 && z > -1 && z < 0;
    for (const p of sampleGrid(-0.6, 1.1, 0.12, awayFromFaces)) {
      expect(inMesh(g, p)).toBe(inA(p) && !inB(p) && !inC(p));
    }
  });

  // @clause C65 — three unit boxes; inclusion–exclusion: 3 − vol(A∩B) − vol(A∩C)
  // − vol(B∩C) + vol(A∩B∩C) = 3 − 0.125 − 0.125 − 0 + 0 = 2.75.
  it('union [A,B,C] contains every operand', () => {
    const g = booleanOf('union', [A, B, C]);
    expect(signedVolume(g)).toBeCloseTo(2.75, 6);
    const inC = ([x, y, z]) => x > -1 && x < 0 && y > -1 && y < 0 && z > -1 && z < 0;
    const planes3 = [-1, -0.5, 0, 0.5, 1];
    const keep = ([x, y, z]) => [x, y, z].every((c) => planes3.every((pl) => Math.abs(c - pl) >= BAND));
    for (const p of sampleGrid(-0.9, 1.1, 0.12, keep)) {
      expect(inMesh(g, p)).toBe(inA(p) || inB(p) || inC(p));
    }
  });
});

describe('determinism (C73)', () => {
  // @clause C73
  it('the same operands produce identical positions, normals, and indices', () => {
    const mk = () => booleanOf('union', [box([1, 1, 1]), translateGeom(box([1, 1, 1]), [0.5, 0.5, 0.5])]);
    const a = mk(); const b = mk();
    expect(a.positions).toEqual(b.positions);
    expect(a.normals).toEqual(b.normals);
    expect(a.indices).toEqual(b.indices);
  });
});

describe('operand solidity check (C72)', () => {
  // @clause C72
  it('a closed primitive is a closed surface; an open plane is not', () => {
    expect(isClosedSurface(box([1, 1, 1]))).toBe(true);
    expect(isClosedSurface(cylinder(0.5, 0.5, 1, 24))).toBe(true);
    expect(isClosedSurface(plane([1, 1]))).toBe(false);
  });
});

describe('booleanGeometry pipeline entry — reject paths (C71/C72/C77)', () => {
  const meshNode = (type, translate = [0, 0, 0], scale = [1, 1, 1]) => ({ kind: 'mesh', translate, rotate: [0, 0, 0], scale, part: { type, name: type } });

  // @clause C71
  it('rejects an empty result (the tool removes all geometry), naming the part', () => {
    const gf = (p) => (p.type === 'base' ? box([1, 1, 1]) : box([3, 3, 3]));
    const part = { type: 'subtract', name: 'gone', operands: [meshNode('base'), meshNode('tool')] };
    expect(() => booleanGeometry(part, gf)).toThrow(/"gone".*empty/);
  });

  // @clause C72
  it('rejects a non-solid (open) operand, naming the part', () => {
    const gf = (p) => (p.type === 'a' ? box([1, 1, 1]) : plane([1, 1]));
    const part = { type: 'union', name: 'bad', operands: [meshNode('a'), meshNode('b')] };
    expect(() => booleanGeometry(part, gf)).toThrow(/"bad".*not a closed solid/);
  });

  // @clause C77
  it('rejects an over-ceiling triangle blow-up, naming the part', () => {
    const huge = { positions: [0, 0, 0], normals: [0, 1, 0], indices: new Array(3_000_003).fill(0) };
    const gf = () => huge; // 1,000,001 triangles each ⇒ 2,000,002 > MAX
    const part = { type: 'union', name: 'toobig', operands: [meshNode('a'), meshNode('b')] };
    expect(() => booleanGeometry(part, gf)).toThrow(/"toobig".*exceeding the CSG limit/);
    expect(MAX_CSG_TRIANGLES).toBe(2_000_000);
  });

  // @clause C77 — the budget boundary is exact: accept AT the limit, reject one
  // past it (pins the > vs >= and the count/limit arithmetic in both call sites)
  it('the triangle budget accepts at the limit and rejects one past it', () => {
    expect(() => assertTriangleBudget(10, 'b', 'produced', 10)).not.toThrow();
    expect(() => assertTriangleBudget(11, 'b', 'produced', 10)).toThrow(/"b" produced 11 triangles, exceeding the CSG limit of 10/);
  });

  // @clause C67 — operand transforms are applied (baking): a translated tool
  // drills the same octant as the pre-translated fixture.
  it('bakes each operand by its own transform before the boolean', () => {
    const gf = () => box([1, 1, 1]);
    const part = { type: 'subtract', name: 'x', operands: [meshNode('base'), meshNode('tool', [0.5, 0.5, 0.5])] };
    const g = booleanGeometry(part, gf);
    expect(signedVolume(g)).toBeCloseTo(1 - 0.125, 6);
  });
});

// End-to-end through the real print pipeline (compose -> writers).
describe('end-to-end print (C73, C66)', () => {
  // @clause C73 — the whole pipeline is byte-deterministic for a boolean model
  it('the CSG showcase prints byte-identically to its goldens across gltf/glb/obj', () => {
    const res = csgFixture();
    expect(res.ok).toBe(true);
    expect(buildGltf(res.root).json).toBe(readFileSync(join(here, 'goldens', 'csg.gltf'), 'utf8'));
    expect(buildObj(res.root).text).toBe(readFileSync(join(here, 'goldens', 'csg.obj'), 'utf8'));
    expect(Buffer.compare(buildGlb(res.root).buffer, readFileSync(join(here, 'goldens', 'csg.glb')))).toBe(0);
  });

  // @clause C66 — each boolean is exactly one named mesh; operands are swallowed
  it('each boolean is one named mesh node; operand names do not appear', () => {
    const json = JSON.parse(buildGltf(csgFixture().root).json);
    expect(json.meshes.map((m) => m.name).sort()).toEqual(['drilled-plate', 'peg-blob', 'rounded-cube']);
    const nodeNames = json.nodes.map((n) => n.name);
    for (const swallowed of ['plate', 'bore', 'ball', 'stem', 'cube', 'ball2']) {
      expect(nodeNames, swallowed).not.toContain(swallowed);
    }
    // three declared materials survive (one per boolean, C74)
    expect(json.materials.length).toBe(3);
  });
});

// Operands may be any solid subtree (C75).
describe('composition — operands may be any subtree (C75)', () => {
  const find = (node, name) => (node.name === name ? node : (node.children ?? []).map((c) => find(c, name)).find(Boolean) ?? null);

  // @clause C75 — a boolean over a deformed part, a grid array, and a nested
  // boolean composes, bakes, and merges into one positive-volume solid.
  it('unions a deformed box, a grid array, and a nested subtract into one solid', () => {
    const bpText = JSON.stringify({
      blueprint: 1, name: 'model',
      parts: [{
        type: 'union', name: 'assembly',
        children: [
          { type: 'box', name: 'base', size: [2, 0.3, 2] },
          { type: 'box', name: 'twist', size: [0.4, 1.5, 0.4], translate: [0, 0.7, 0], deform: [{ twist: 90, axis: 'y' }] },
          { type: 'array', name: 'studs', mode: 'grid', counts: [2, 1, 2], spacing: [1.4, 0, 1.4], translate: [-0.7, 0.2, -0.7],
            child: { type: 'cylinder', name: 'stud', radius: 0.15, height: 0.4 } },
          { type: 'subtract', name: 'ring', translate: [0, 0.15, 0], children: [
            { type: 'cylinder', name: 'outer', radius: 0.6, height: 0.3 },
            { type: 'cylinder', name: 'inner', radius: 0.4, height: 0.5 },
          ] },
        ],
      }],
    });
    const res = composeScene('/m/m.json', (p) => (p === '/m/m.json' ? bpText : null));
    expect(res.ok, JSON.stringify(res.errors)).toBe(true);
    const geom = geometryFor(find(res.root, 'assembly').part);
    expect(geom.indices.length).toBeGreaterThan(0);
    expect(signedVolume(geom)).toBeGreaterThan(1.2); // contains the base (vol 1.2) plus additions
    expect(unitNormals(geom)).toBe(true);
  });
});

// Adversarial-input guards for the BSP kernel (C2/C77) and thin-fragment
// robustness (C73). The standing pattern: expr depth, array budget, singular
// Jacobian — and now BSP recursion depth.
describe('BSP depth guard and thin-fragment robustness', () => {
  // N thin slabs stacked along y — a pathological soup whose BSP degenerates
  // toward one level per parallel plane (deep, not wide).
  const stackedSlabs = (n) => {
    const positions = [];
    const normals = [];
    const indices = [];
    let base = 0;
    for (let i = 0; i < n; i++) {
      const b = box([1, 0.02, 1]);
      const dy = i * 0.05;
      for (let k = 0; k < b.positions.length; k += 3) {
        positions.push(b.positions[k], b.positions[k + 1] + dy, b.positions[k + 2]);
        normals.push(b.normals[k], b.normals[k + 1], b.normals[k + 2]);
      }
      for (const idx of b.indices) indices.push(base + idx);
      base += b.positions.length / 3;
    }
    return { positions, normals, indices };
  };

  // @clause C77 — a too-deep BSP is rejected cleanly, never a stack overflow.
  it('booleanOf throws CSG_TOO_DEEP past the depth limit (small limit)', () => {
    const soup = stackedSlabs(40); // ≫ 6 parallel planes ⇒ depth exceeds 6
    expect(() => booleanOf('union', [soup, box([2, 2, 2])], 6)).toThrow(/CSG_TOO_DEEP/);
  });

  // @clause C3 — booleanGeometry renames it to a clean, part-naming rejection.
  it('booleanGeometry reports a too-deep boolean as too complex, naming the part', () => {
    const gf = (p) => (p.type === 'slabs' ? stackedSlabs(40) : box([2, 2, 2]));
    const part = { type: 'union', name: 'toodeep', operands: [
      { kind: 'mesh', translate: [0, 0, 0], rotate: [0, 0, 0], scale: [1, 1, 1], part: { type: 'slabs', name: 's' } },
      { kind: 'mesh', translate: [0, 0, 0], rotate: [0, 0, 0], scale: [1, 1, 1], part: { type: 'box', name: 'b' } },
    ] };
    expect(() => booleanGeometry(part, gf, 6)).toThrow(/"toodeep" is too complex/);
  });

  // @clause C69 — the default limit is generous: a normal boolean is unaffected.
  it('the default depth limit is far above a normal boolean', () => {
    expect(MAX_BSP_DEPTH).toBeGreaterThan(1000);
    expect(() => booleanOf('subtract', [box([1, 1, 1]), translateGeom(box([1, 1, 1]), [0.5, 0.5, 0.5])])).not.toThrow();
  });

  // @clause C69 — a very thin slot cut still yields a watertight positive solid
  // (exercises split fragments; the parent-plane inheritance keeps them valid).
  it('a thin slot subtract is a watertight positive-volume solid', () => {
    const bar = box([2, 1, 1]);
    const slot = box([0.03, 2, 0.5]); // a razor-thin slice through the bar
    const cut = booleanOf('subtract', [bar, slot]);
    expect(signedVolume(cut)).toBeGreaterThan(0);
    for (const c of areaNormalSum(cut)) expect(Math.abs(c)).toBeLessThan(1e-9);
    expect(unitNormals(cut)).toBe(true);
  });
});
