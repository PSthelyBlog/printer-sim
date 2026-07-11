// 2D shapes: polygon / circle / roundedRect outlines, triangulated flat
// meshes in the xy-plane at z=0 (contract C14), and opt-in extrusion into
// closed solids centered on z=0. Same indexed-triangle output as geometry.mjs.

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

// Flat mesh at z=0, facing +z, double-sided so it is visible from behind.
export function flatMesh(outline) {
  const positions = [];
  const normals = [];
  for (const [x, y] of outline) {
    positions.push(x, y, 0);
    normals.push(0, 0, 1);
  }
  const indices = [];
  for (const [a, b, c] of triangulate(outline)) indices.push(a, b, c);
  return { positions, normals, indices, doubleSided: true };
}

// Closed prism: front face at z=+depth/2, back at -depth/2, flat-shaded
// side walls. Watertight, so single-sided like the 3D primitives.
export function extrudeMesh(outline, depth) {
  const hz = depth / 2;
  const positions = [];
  const normals = [];
  const indices = [];
  const n = outline.length;

  // front (+z) and back (-z) faces, separate vertices for flat normals
  const tris = triangulate(outline);
  for (const [x, y] of outline) {
    positions.push(x, y, hz);
    normals.push(0, 0, 1);
  }
  for (const [a, b, c] of tris) indices.push(a, b, c);
  for (const [x, y] of outline) {
    positions.push(x, y, -hz);
    normals.push(0, 0, -1);
  }
  for (const [a, b, c] of tris) indices.push(n + c, n + b, n + a);

  // side walls: one quad per outline edge, outward flat normal
  for (let i = 0; i < n; i++) {
    const [ax, ay] = outline[i];
    const [bx, by] = outline[(i + 1) % n];
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy);
    const nx = dy / len;
    const ny = -dx / len;
    const base = positions.length / 3;
    positions.push(ax, ay, hz, ax, ay, -hz, bx, by, -hz, bx, by, hz);
    for (let k = 0; k < 4; k++) normals.push(nx, ny, 0);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { positions, normals, indices };
}

export function mesh2d(part) {
  const outline = outlineFor(part);
  return part.extrude !== undefined ? extrudeMesh(outline, part.extrude) : flatMesh(outline);
}
