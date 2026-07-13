// 2D shapes: polygon / circle / roundedRect outlines, triangulated flat
// meshes in the xy-plane at z=0 (contract C14), and opt-in extrusion into
// closed solids centered on z=0. Same indexed-triangle output as geometry.mjs.
//
// UVs (C80): flat faces and extrusion caps map the outline's own (x, y)
// normalized to its bounding square — both axes divided by the LARGER bbox
// extent, anchored at min-x / max-y so +y is the image top (v = 0). Extrusion
// side walls: u = cumulative perimeter fraction from outline point 0,
// v = 0 on the front (+z) edge → 1 on the back.

export function signedArea(points) {
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[(i + 1) % points.length];
    s += x0 * y1 - x1 * y0;
  }
  return s / 2;
}

export function ensureCCW(points) {
  return signedArea(points) < 0 ? [...points].reverse() : points;
}

function cross2(o, a, b) {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

function pointInTriangle(p, a, b, c) {
  return cross2(a, b, p) >= 0 && cross2(b, c, p) >= 0 && cross2(c, a, p) >= 0;
}

// Ear-clipping triangulation of a simple CCW polygon (no holes).
// Returns triples of indices into `points`.
export function triangulate(points) {
  const remaining = [...points.keys()];
  const triangles = [];
  while (remaining.length > 3) {
    let clipped = false;
    for (let i = 0; i < remaining.length; i++) {
      const i0 = remaining[(i + remaining.length - 1) % remaining.length];
      const i1 = remaining[i];
      const i2 = remaining[(i + 1) % remaining.length];
      const a = points[i0];
      const b = points[i1];
      const c = points[i2];
      if (cross2(a, b, c) <= 0) continue; // reflex or collinear corner — not an ear
      let blocked = false;
      for (const j of remaining) {
        if (j === i0 || j === i1 || j === i2) continue;
        if (pointInTriangle(points[j], a, b, c)) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      triangles.push([i0, i1, i2]);
      remaining.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) {
      throw new Error('polygon is self-intersecting or degenerate — cannot triangulate');
    }
  }
  triangles.push([remaining[0], remaining[1], remaining[2]]);
  return triangles;
}

export function circleOutline(radius, segments) {
  const points = [];
  for (let i = 0; i < segments; i++) {
    const theta = (i / segments) * 2 * Math.PI;
    points.push([radius * Math.cos(theta), radius * Math.sin(theta)]);
  }
  return points;
}

export function roundedRectOutline([w, h], cornerRadius, cornerSegments) {
  const cx = w / 2 - cornerRadius;
  const cy = h / 2 - cornerRadius;
  const corners = [
    [cx, cy, 0],
    [-cx, cy, Math.PI / 2],
    [-cx, -cy, Math.PI],
    [cx, -cy, (3 * Math.PI) / 2],
  ];
  const points = [];
  for (const [ox, oy, start] of corners) {
    for (let i = 0; i <= cornerSegments; i++) {
      const a = start + (i / cornerSegments) * (Math.PI / 2);
      points.push([ox + cornerRadius * Math.cos(a), oy + cornerRadius * Math.sin(a)]);
    }
  }
  return points;
}

export function outlineFor(part) {
  switch (part.type) {
    case 'polygon':
      return ensureCCW(part.points);
    case 'circle':
      return circleOutline(part.radius, part.segments ?? 48);
    case 'roundedRect':
      return roundedRectOutline(part.size, part.cornerRadius, part.cornerSegments ?? 8);
    default:
      throw new Error(`not a 2D shape type: "${part.type}"`);
  }
}

// Planar map of an outline point into its bounding square (C80): both axes
// divided by the larger extent, u = 0 at min-x, v = 0 at max-y (image top).
function outlineUV(outline) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of outline) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const m = Math.max(maxX - minX, maxY - minY);
  return ([x, y]) => [(x - minX) / m, (maxY - y) / m];
}

// Flat mesh at z=0, facing +z, double-sided so it is visible from behind.
export function flatMesh(outline) {
  const positions = [];
  const normals = [];
  const uvs = [];
  const uvOf = outlineUV(outline);
  for (const p of outline) {
    positions.push(p[0], p[1], 0);
    normals.push(0, 0, 1);
    uvs.push(...uvOf(p));
  }
  const indices = [];
  for (const [a, b, c] of triangulate(outline)) indices.push(a, b, c);
  return { positions, normals, uvs, indices, doubleSided: true };
}

// Closed prism: front face at z=+depth/2, back at -depth/2, flat-shaded
// side walls. Watertight, so single-sided like the 3D primitives.
export function extrudeMesh(outline, depth) {
  const hz = depth / 2;
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  const n = outline.length;
  const uvOf = outlineUV(outline);

  // front (+z) and back (-z) faces, separate vertices for flat normals;
  // both caps carry the same planar outline map (C80)
  const tris = triangulate(outline);
  for (const p of outline) {
    positions.push(p[0], p[1], hz);
    normals.push(0, 0, 1);
    uvs.push(...uvOf(p));
  }
  for (const [a, b, c] of tris) indices.push(a, b, c);
  for (const p of outline) {
    positions.push(p[0], p[1], -hz);
    normals.push(0, 0, -1);
    uvs.push(...uvOf(p));
  }
  for (const [a, b, c] of tris) indices.push(n + c, n + b, n + a);

  // side walls: one quad per outline edge, outward flat normal.
  // u = cumulative perimeter fraction, v = 0 front (+z) → 1 back (C80).
  const edgeLen = [];
  let perimeter = 0;
  for (let i = 0; i < n; i++) {
    const [ax, ay] = outline[i];
    const [bx, by] = outline[(i + 1) % n];
    edgeLen.push(Math.hypot(bx - ax, by - ay));
    perimeter += edgeLen[i];
  }
  let along = 0;
  for (let i = 0; i < n; i++) {
    const [ax, ay] = outline[i];
    const [bx, by] = outline[(i + 1) % n];
    const dx = bx - ax;
    const dy = by - ay;
    const len = edgeLen[i];
    const nx = dy / len;
    const ny = -dx / len;
    const u0 = along / perimeter;
    const u1 = (along + len) / perimeter;
    along += len;
    const base = positions.length / 3;
    positions.push(ax, ay, hz, ax, ay, -hz, bx, by, -hz, bx, by, hz);
    for (let k = 0; k < 4; k++) normals.push(nx, ny, 0);
    uvs.push(u0, 0, u0, 1, u1, 1, u1, 0);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { positions, normals, uvs, indices };
}

export function mesh2d(part) {
  const outline = outlineFor(part);
  return part.extrude !== undefined ? extrudeMesh(outline, part.extrude) : flatMesh(outline);
}
