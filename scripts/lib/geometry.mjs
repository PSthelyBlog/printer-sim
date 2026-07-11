// Primitive tessellators. Each returns indexed triangles:
//   { positions: number[], normals: number[], indices: number[], doubleSided?: boolean }
// Solids are centered on the origin, watertight, CCW-wound viewed from
// outside, with outward unit normals (contract C12). +Y is up (C15).

export const DEFAULTS = {
  sphere: { widthSegments: 32, heightSegments: 16 },
  cylinder: { radialSegments: 32 },
  cone: { radialSegments: 32 },
  torus: { radialSegments: 24, tubularSegments: 48 },
};

export function tessellate(part) {
  switch (part.type) {
    case 'box':
      return box(part.size);
    case 'sphere':
      return sphere(
        part.radius,
        part.widthSegments ?? DEFAULTS.sphere.widthSegments,
        part.heightSegments ?? DEFAULTS.sphere.heightSegments,
      );
    case 'cylinder':
      return cylinder(part.radius, part.radius, part.height, part.radialSegments ?? DEFAULTS.cylinder.radialSegments);
    case 'cone':
      return cylinder(0, part.radius, part.height, part.radialSegments ?? DEFAULTS.cone.radialSegments);
    case 'torus':
      return torus(
        part.radius,
        part.tube,
        part.radialSegments ?? DEFAULTS.torus.radialSegments,
        part.tubularSegments ?? DEFAULTS.torus.tubularSegments,
      );
    case 'plane':
      return plane(part.size);
    default:
      throw new Error(`no tessellator for part type "${part.type}"`);
  }
}

// 6 faces x 4 vertices, flat normals: 24 vertices, 12 triangles.
export function box([w, h, d]) {
  const hx = w / 2;
  const hy = h / 2;
  const hz = d / 2;
  // [normal, tangent u, tangent v, half-extent along u, half-extent along v]
  // chosen so that u x v = normal (CCW from outside).
  const faces = [
    [[1, 0, 0], [0, 1, 0], [0, 0, 1], hy, hz],
    [[-1, 0, 0], [0, 0, 1], [0, 1, 0], hz, hy],
    [[0, 1, 0], [0, 0, 1], [1, 0, 0], hz, hx],
    [[0, -1, 0], [1, 0, 0], [0, 0, 1], hx, hz],
    [[0, 0, 1], [1, 0, 0], [0, 1, 0], hx, hy],
    [[0, 0, -1], [0, 1, 0], [1, 0, 0], hy, hx],
  ];
  const positions = [];
  const normals = [];
  const indices = [];
  const half = [hx, hy, hz];
  for (const [n, u, v, hu, hv] of faces) {
    const c = n.map((k, i) => k * half[i]);
    const corners = [
      [-hu, -hv],
      [hu, -hv],
      [hu, hv],
      [-hu, hv],
    ];
    const base = positions.length / 3;
    for (const [du, dv] of corners) {
      positions.push(c[0] + u[0] * du + v[0] * dv, c[1] + u[1] * du + v[1] * dv, c[2] + u[2] * du + v[2] * dv);
      normals.push(n[0], n[1], n[2]);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { positions, normals, indices };
}

// UV sphere, smooth normals. (wS+1)*(hS+1) vertices, 2*wS*(hS-1) triangles.
export function sphere(radius, widthSegments, heightSegments) {
  const wS = widthSegments;
  const hS = heightSegments;
  const positions = [];
  const normals = [];
  const indices = [];
  for (let iy = 0; iy <= hS; iy++) {
    const phi = (iy / hS) * Math.PI; // 0 at +y pole
    for (let ix = 0; ix <= wS; ix++) {
      const theta = (ix / wS) * 2 * Math.PI;
      const nx = Math.sin(phi) * Math.cos(theta);
      const ny = Math.cos(phi);
      const nz = Math.sin(phi) * Math.sin(theta);
      positions.push(radius * nx, radius * ny, radius * nz);
      normals.push(nx, ny, nz);
    }
  }
  for (let iy = 0; iy < hS; iy++) {
    for (let ix = 0; ix < wS; ix++) {
      const a = iy * (wS + 1) + ix;
      const d = a + 1;
      const b = a + (wS + 1);
      const c = b + 1;
      if (iy !== 0) indices.push(a, d, c);
      if (iy !== hS - 1) indices.push(a, c, b);
    }
  }
  return { positions, normals, indices };
}

// Generalized cylinder: radiusTop may be 0 (cone). Smooth side normals,
// flat cap fans. Caps exist only where the radius is positive.
export function cylinder(radiusTop, radiusBottom, height, radialSegments) {
  const n = radialSegments;
  const hy = height / 2;
  const positions = [];
  const normals = [];
  const indices = [];

  // side rings (n+1 vertices each so the seam has clean normals)
  const slope = (radiusBottom - radiusTop) / height;
  const sideBase = 0;
  for (const [ringY, r] of [[hy, radiusTop], [-hy, radiusBottom]]) {
    for (let i = 0; i <= n; i++) {
      const theta = (i / n) * 2 * Math.PI;
      const cx = Math.cos(theta);
      const cz = Math.sin(theta);
      positions.push(r * cx, ringY, r * cz);
      const len = Math.hypot(cx, slope, cz);
      normals.push(cx / len, slope / len, cz / len);
    }
  }
  for (let i = 0; i < n; i++) {
    const t0 = sideBase + i;
    const t1 = t0 + 1;
    const b0 = t0 + (n + 1);
    const b1 = b0 + 1;
    if (radiusTop > 0) indices.push(t0, t1, b1);
    indices.push(t0, b1, b0);
  }

  // caps: fan around a center vertex, flat normals
  for (const [capY, r, ny] of [[hy, radiusTop, 1], [-hy, radiusBottom, -1]]) {
    if (r <= 0) continue;
    const center = positions.length / 3;
    positions.push(0, capY, 0);
    normals.push(0, ny, 0);
    for (let i = 0; i <= n; i++) {
      const theta = (i / n) * 2 * Math.PI;
      positions.push(r * Math.cos(theta), capY, r * Math.sin(theta));
      normals.push(0, ny, 0);
    }
    for (let i = 0; i < n; i++) {
      const v0 = center + 1 + i;
      const v1 = v0 + 1;
      if (ny > 0) indices.push(center, v1, v0);
      else indices.push(center, v0, v1);
    }
  }
  return { positions, normals, indices };
}

// Torus lying flat (main circle in the xz-plane, axis +Y — a donut on a
// table, consistent with C15). radius = main circle, tube = cross-section.
export function torus(radius, tube, radialSegments, tubularSegments) {
  const positions = [];
  const normals = [];
  const indices = [];
  for (let iu = 0; iu <= tubularSegments; iu++) {
    const u = (iu / tubularSegments) * 2 * Math.PI; // around the main axis
    for (let iv = 0; iv <= radialSegments; iv++) {
      const v = (iv / radialSegments) * 2 * Math.PI; // around the tube
      const cx = Math.cos(u);
      const cz = Math.sin(u);
      const ring = radius + tube * Math.cos(v);
      positions.push(ring * cx, tube * Math.sin(v), ring * cz);
      normals.push(Math.cos(v) * cx, Math.sin(v), Math.cos(v) * cz);
    }
  }
  const stride = radialSegments + 1;
  for (let iu = 0; iu < tubularSegments; iu++) {
    for (let iv = 0; iv < radialSegments; iv++) {
      const a = iu * stride + iv;
      const b = a + 1;
      const d = a + stride;
      const c = d + 1;
      indices.push(a, b, d, b, c, d);
    }
  }
  return { positions, normals, indices };
}

// Single quad in the xy-plane facing +z (flat, so rendered double-sided).
export function plane([w, h]) {
  const hx = w / 2;
  const hy = h / 2;
  return {
    positions: [-hx, -hy, 0, hx, -hy, 0, hx, hy, 0, -hx, hy, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2, 0, 2, 3],
    doubleSided: true,
  };
}
