// Constructive solid geometry via a BSP-tree kernel (contract C65–C79).
// Zero-dependency and deterministic. Operates on the engine's indexed-triangle
// geometry `{ positions, normals, indices }` and returns the same shape.
//
// The algorithm is the classic BSP boolean: represent each solid as a set of
// polygons, build a BSP tree per operand, recursively clip each operand's
// polygons against the other, and recombine per operation. It is exact and
// iteration-free in ordering — the split plane at each node is its first
// polygon, and operand/triangle order is already deterministic — so the same
// operands always yield the same polygons, hence the same bytes (C1/C73).
//
// Robustness (C72/C73): solids in generic position produce watertight,
// edge-manifold output (coincident split points are bit-identical across a
// shared edge because both sides interpolate with the same formula, so exact
// welding rebuilds the shared topology). Coplanar / near-touching faces are
// best-effort within EPSILON; an operand that is not a closed solid is
// rejected (C72).

import {
  trsMatrix, multiply, applyMatrix, normalMatrix, applyMatrix3, determinant3, identity,
} from './transform.mjs';

// Vertex/plane classification tolerance. At the engine's ~unit model scale,
// 1e-5 separates a point genuinely to one side of a plane from one "on" it.
const EPSILON = 1e-5;

// Ceiling on the triangles a boolean may consume or produce. BSP clipping can
// multiply triangles (each straddling polygon splits), so a pathological pair
// of finely-tessellated overlapping solids could blow up unbounded and OOM the
// process — an uncatchable crash bypassing the clean-rejection guarantee (C2).
// Crossing it is a rejection naming the part (C77), like the array budget.
export const MAX_CSG_TRIANGLES = 2_000_000;

export const BOOLEAN_TYPES = ['union', 'subtract', 'intersect'];

// --- vector helpers (plain [x,y,z], matching the codebase style) -----------
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const len3 = (a) => Math.hypot(a[0], a[1], a[2]);

// --- vertices --------------------------------------------------------------
const vertex = (pos, normal) => ({ pos, normal });
const flipVertex = (v) => ({ pos: v.pos, normal: [-v.normal[0], -v.normal[1], -v.normal[2]] });
const interpolate = (a, b, t) => ({ pos: lerp3(a.pos, b.pos, t), normal: lerp3(a.normal, b.normal, t) });

// --- planes ----------------------------------------------------------------
function planeFromPoints(a, b, c) {
  const n = cross(sub(b, a), sub(c, a));
  const l = len3(n);
  if (l === 0) return null; // degenerate triangle
  const normal = [n[0] / l, n[1] / l, n[2] / l];
  return { normal, w: dot(normal, a) };
}
const flipPlane = (p) => ({ normal: [-p.normal[0], -p.normal[1], -p.normal[2]], w: -p.w });

const COPLANAR = 0, FRONT = 1, BACK = 2, SPANNING = 3;

// Split `polygon` by `plane` into the four buckets. Coplanar polygons go front
// or back by whether they face the same way as the plane; spanning polygons
// are cut, the cut point interpolated identically for whichever side asks —
// the property that keeps a shared edge watertight.
function splitPolygon(plane, polygon, coplanarFront, coplanarBack, front, back) {
  let polygonType = 0;
  const types = [];
  for (const v of polygon.vertices) {
    const t = dot(plane.normal, v.pos) - plane.w;
    const type = t < -EPSILON ? BACK : t > EPSILON ? FRONT : COPLANAR;
    polygonType |= type;
    types.push(type);
  }
  switch (polygonType) {
    case COPLANAR:
      (dot(plane.normal, polygon.plane.normal) > 0 ? coplanarFront : coplanarBack).push(polygon);
      break;
    case FRONT:
      front.push(polygon);
      break;
    case BACK:
      back.push(polygon);
      break;
    case SPANNING: {
      const f = [];
      const b = [];
      const vs = polygon.vertices;
      for (let i = 0; i < vs.length; i++) {
        const j = (i + 1) % vs.length;
        const ti = types[i];
        const tj = types[j];
        const vi = vs[i];
        const vj = vs[j];
        if (ti !== BACK) f.push(vi);
        if (ti !== FRONT) b.push(vi);
        if ((ti | tj) === SPANNING) {
          const t = (plane.w - dot(plane.normal, vi.pos)) / dot(plane.normal, sub(vj.pos, vi.pos));
          const v = interpolate(vi, vj, t);
          f.push(v);
          b.push(v);
        }
      }
      // Split fragments are coplanar with the parent, so they inherit its
      // plane directly — more robust than recomputing (a near-degenerate
      // sliver would give a null plane, and recomputation drifts).
      if (f.length >= 3) front.push({ vertices: f, plane: polygon.plane });
      if (b.length >= 3) back.push({ vertices: b, plane: polygon.plane });
      break;
    }
  }
}

// --- polygons --------------------------------------------------------------
function makePolygon(vertices) {
  return { vertices, plane: planeFromPoints(vertices[0].pos, vertices[1].pos, vertices[2].pos) };
}
function flipPolygon(p) {
  return { vertices: p.vertices.slice().reverse().map(flipVertex), plane: flipPlane(p.plane) };
}

// --- BSP nodes -------------------------------------------------------------
// A node owns the polygons coplanar with its plane, plus front/back subtrees.
const newNode = () => ({ plane: null, front: null, back: null, polygons: [] });

// The BSP tree height is bounded by the number of distinct planes, so a
// pathological operand (e.g. thousands of stacked near-parallel slabs) could
// build a tree deep enough to overflow the call stack — an ugly crash where a
// clean rejection belongs (C2). A generic-position model is only ~tens deep,
// far below this, so crossing it means "too complex" — reject cleanly (the
// standing adversarial-input guard, after expr depth / array budget /
// singular Jacobian). Also caps clipTo/invert/allPolygons, which recurse the
// same tree. Passed as a parameter so a small limit is cheaply testable.
export const MAX_BSP_DEPTH = 4000;

function buildNode(node, polygons, maxDepth, depth = 0) {
  if (polygons.length === 0) return;
  if (depth > maxDepth) {
    throw new Error(`CSG_TOO_DEEP: the operands split into more than ${maxDepth} nested pieces`);
  }
  if (!node.plane) node.plane = polygons[0].plane;
  const front = [];
  const back = [];
  for (const p of polygons) {
    splitPolygon(node.plane, p, node.polygons, node.polygons, front, back);
  }
  if (front.length) {
    if (!node.front) node.front = newNode();
    buildNode(node.front, front, maxDepth, depth + 1);
  }
  if (back.length) {
    if (!node.back) node.back = newNode();
    buildNode(node.back, back, maxDepth, depth + 1);
  }
}

// Clip `polygons` to the volume of the tree rooted at `node`: keep the parts
// in front of every plane (outside the solid), drop the parts behind (inside).
function clipPolygons(node, polygons) {
  if (!node.plane) return polygons.slice();
  let front = [];
  let back = [];
  for (const p of polygons) {
    splitPolygon(node.plane, p, front, back, front, back);
  }
  front = node.front ? clipPolygons(node.front, front) : front;
  back = node.back ? clipPolygons(node.back, back) : [];
  return front.concat(back);
}

function clipTo(node, bsp) {
  node.polygons = clipPolygons(bsp, node.polygons);
  if (node.front) clipTo(node.front, bsp);
  if (node.back) clipTo(node.back, bsp);
}

function invertNode(node) {
  node.polygons = node.polygons.map(flipPolygon);
  if (node.plane) node.plane = flipPlane(node.plane);
  if (node.front) invertNode(node.front);
  if (node.back) invertNode(node.back);
  const t = node.front;
  node.front = node.back;
  node.back = t;
}

function allPolygons(node) {
  let out = node.polygons.slice();
  if (node.front) out = out.concat(allPolygons(node.front));
  if (node.back) out = out.concat(allPolygons(node.back));
  return out;
}

// --- the three set operations (each returns a fresh polygon list) ----------
// Standard BSP boolean recombination. Inputs are cloned so an operand can be
// reused (invert mutates in place).
function unionPolys(polysA, polysB, maxDepth) {
  const a = newNode();
  const b = newNode();
  buildNode(a, clonePolys(polysA), maxDepth);
  buildNode(b, clonePolys(polysB), maxDepth);
  clipTo(a, b);
  clipTo(b, a);
  invertNode(b);
  clipTo(b, a);
  invertNode(b);
  buildNode(a, allPolygons(b), maxDepth);
  return allPolygons(a);
}
function subtractPolys(polysA, polysB, maxDepth) {
  const a = newNode();
  const b = newNode();
  buildNode(a, clonePolys(polysA), maxDepth);
  buildNode(b, clonePolys(polysB), maxDepth);
  invertNode(a);
  clipTo(a, b);
  clipTo(b, a);
  invertNode(b);
  clipTo(b, a);
  invertNode(b);
  buildNode(a, allPolygons(b), maxDepth);
  invertNode(a);
  return allPolygons(a);
}
function intersectPolys(polysA, polysB, maxDepth) {
  const a = newNode();
  const b = newNode();
  buildNode(a, clonePolys(polysA), maxDepth);
  buildNode(b, clonePolys(polysB), maxDepth);
  invertNode(a);
  clipTo(b, a);
  invertNode(b);
  clipTo(a, b);
  clipTo(b, a);
  buildNode(a, allPolygons(b), maxDepth);
  invertNode(a);
  return allPolygons(a);
}

function clonePolys(polys) {
  return polys.map((p) => ({
    vertices: p.vertices.map((v) => vertex(v.pos.slice(), v.normal.slice())),
    plane: { normal: p.plane.normal.slice(), w: p.plane.w },
  }));
}

// --- geometry <-> polygons -------------------------------------------------
function geomToPolygons(geom) {
  const { positions, normals, indices } = geom;
  const polys = [];
  for (let i = 0; i < indices.length; i += 3) {
    const verts = [];
    for (let k = 0; k < 3; k++) {
      const idx = indices[i + k];
      verts.push(vertex(
        [positions[idx * 3], positions[idx * 3 + 1], positions[idx * 3 + 2]],
        [normals[idx * 3], normals[idx * 3 + 1], normals[idx * 3 + 2]],
      ));
    }
    const poly = makePolygon(verts);
    if (poly.plane) polys.push(poly); // skip degenerate (zero-area) triangles
  }
  return polys;
}

// Fan-triangulate the (convex) result polygons into an indexed mesh, welding
// bit-identical (position + normal) vertices so a shared edge is one edge —
// this rebuilds the manifold topology of a generic-position result, while a
// sharp edge (same position, different normal) stays split. Output normals are
// renormalized to unit length (C69).
function polygonsToGeom(polys) {
  const positions = [];
  const normals = [];
  const indices = [];
  const index = new Map();
  const vidxOf = (v) => {
    const n = v.normal;
    const l = len3(n) || 1;
    const nx = n[0] / l;
    const ny = n[1] / l;
    const nz = n[2] / l;
    const key = `${v.pos[0]},${v.pos[1]},${v.pos[2]}|${nx},${ny},${nz}`;
    let idx = index.get(key);
    if (idx === undefined) {
      idx = positions.length / 3;
      positions.push(v.pos[0], v.pos[1], v.pos[2]);
      normals.push(nx, ny, nz);
      index.set(key, idx);
    }
    return idx;
  };
  for (const poly of polys) {
    const vs = poly.vertices;
    const i0 = vidxOf(vs[0]);
    for (let k = 1; k < vs.length - 1; k++) {
      indices.push(i0, vidxOf(vs[k]), vidxOf(vs[k + 1]));
    }
  }
  return { positions, normals, indices };
}

// A baked operand must be a closed surface (C72 dynamic half). The
// area-weighted normal integral ∮ n dA vanishes for any closed mesh and is
// O(surface area) for an open one (a bare plane, a non-watertight shell), so a
// tiny residual relative to total area cleanly rejects open operands. Robust
// to seam/duplicate vertices and triangulation, unlike an exact edge census
// (a cylinder's cap and wall rings are computed separately). Geometric
// self-intersection is not detected here — C73 scopes that as best-effort.
export function isClosedSurface(geom) {
  const { positions, indices } = geom;
  if (indices.length === 0) return false;
  const p = (i) => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
  let sx = 0, sy = 0, sz = 0, area2 = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = p(indices[i]);
    const n = cross(sub(p(indices[i + 1]), a), sub(p(indices[i + 2]), a)); // 2·area·unit-normal
    sx += n[0]; sy += n[1]; sz += n[2];
    area2 += len3(n);
  }
  if (area2 === 0) return false;
  return Math.hypot(sx, sy, sz) <= 1e-6 * area2;
}

function foldOp(type, base, next, maxDepth) {
  if (type === 'union') return unionPolys(base, next, maxDepth);
  if (type === 'subtract') return subtractPolys(base, next, maxDepth);
  return intersectPolys(base, next, maxDepth);
}

// --- pure entry point (geometry-level; used directly by oracles) -----------
// Fold a list of geometries through the boolean `type`. subtract is
// left-folded: ((A-B)-C) = A-(B ∪ C), exactly C65's "first minus the rest".
export function booleanOf(type, geoms, maxDepth = MAX_BSP_DEPTH) {
  let polys = geomToPolygons(geoms[0]);
  for (let i = 1; i < geoms.length; i++) {
    polys = foldOp(type, polys, geomToPolygons(geoms[i]), maxDepth);
  }
  return polygonsToGeom(polys);
}

// --- baking (walk a composed operand subtree into one common-space soup) ---
// Reuses the OBJ world-bake recipe (transform.mjs). Seeded at identity so
// operands are evaluated in the boolean's LOCAL space (C67) — the boolean's
// own placement is applied later by the writer, once the result is a normal
// leaf. Winding is reversed for a reflected (negative-determinant) leaf, which
// is mandatory here for every writer: a merged mirror leaves no reflected node
// downstream for a glTF loader to compensate.
function bakeOperand(node, geometryFor) {
  const positions = [];
  const normals = [];
  const indices = [];
  let base = 0;
  const walk = (n, parentMatrix) => {
    const world = multiply(parentMatrix, trsMatrix(n));
    if (n.kind === 'mesh') {
      const geom = geometryFor(n.part);
      const nm = normalMatrix(world);
      const reflected = determinant3(world) < 0;
      const vc = geom.positions.length / 3;
      for (let i = 0; i < vc; i++) {
        const p = applyMatrix(world, [geom.positions[i * 3], geom.positions[i * 3 + 1], geom.positions[i * 3 + 2]]);
        positions.push(p[0], p[1], p[2]);
        const nn = applyMatrix3(nm, [geom.normals[i * 3], geom.normals[i * 3 + 1], geom.normals[i * 3 + 2]]);
        const l = Math.hypot(nn[0], nn[1], nn[2]) || 1;
        normals.push(nn[0] / l, nn[1] / l, nn[2] / l);
      }
      for (let i = 0; i < geom.indices.length; i += 3) {
        let a = geom.indices[i];
        let b = geom.indices[i + 1];
        let c = geom.indices[i + 2];
        if (reflected) { const t = b; b = c; c = t; }
        indices.push(base + a, base + b, base + c);
      }
      base += vc;
    }
    for (const child of n.children ?? []) walk(child, world);
  };
  walk(node, identity());
  return { positions, normals, indices };
}

// C77: reject a boolean that would consume or produce more triangles than the
// ceiling — an unbounded blow-up would OOM the process, bypassing the
// clean-rejection guarantee (C2). The limit is a parameter so the boundary
// (accept at the limit, reject just past it) is precisely testable.
export function assertTriangleBudget(triangleCount, name, stage, limit = MAX_CSG_TRIANGLES) {
  if (triangleCount > limit) {
    throw new Error(`boolean "${name}" ${stage} ${triangleCount} triangles, exceeding the CSG limit of ${limit} — simplify the operands`);
  }
}

// --- pipeline entry point (used by geometryFor) ----------------------------
// `part` is the compose-synthesized boolean node: { type, name, material,
// operands: Node[] }. geometryFor is injected to avoid a circular import.
// Throws (caught by the print exit-1 path) on an empty result (C71), a
// non-solid operand (C72), or crossing the triangle ceiling (C77).
export function booleanGeometry(part, geometryFor, maxDepth = MAX_BSP_DEPTH) {
  const geoms = part.operands.map((node) => bakeOperand(node, geometryFor));
  assertTriangleBudget(geoms.reduce((s, g) => s + g.indices.length / 3, 0), part.name, 'operands total');
  geoms.forEach((g, i) => {
    if (!isClosedSurface(g)) {
      throw new Error(`boolean "${part.name}" operand ${i} is not a closed solid (open or non-watertight geometry cannot be a boolean operand)`);
    }
  });
  let result;
  try {
    result = booleanOf(part.type, geoms, maxDepth);
  } catch (e) {
    if (String(e.message).startsWith('CSG_TOO_DEEP')) {
      throw new Error(`boolean "${part.name}" is too complex to evaluate (its operands split into too many nested pieces) — simplify or separate the operands`);
    }
    throw e;
  }
  if (result.indices.length === 0) {
    throw new Error(`boolean "${part.name}" produced an empty solid (the operation removed all geometry) — check the operands`);
  }
  assertTriangleBudget(result.indices.length / 3, part.name, 'produced');
  return result;
}
