// Primitive tessellators. Each returns indexed triangles:
//   { positions: number[], normals: number[], uvs: number[], indices: number[], doubleSided?: boolean }
// Solids are centered on the origin, watertight, CCW-wound viewed from
// outside, with outward unit normals (contract C12). +Y is up (C15).
//
// UVs (C80): every vertex carries texture coordinates in [0,1] following the
// primitive's documented parameterization — computed here unconditionally,
// emitted by writers only when the part's material declares a texture (C95).
// v follows the glTF image convention (v = 0 at the image top). Seams sit at
// the +x meridian for all revolved surfaces. Caps use the planar disc map
// u = (x/r+1)/2, v = (z/r+1)/2 on top, v flipped on the bottom.

export const DEFAULTS = {
  sphere: { widthSegments: 32, heightSegments: 16 },
  cylinder: { radialSegments: 32 },
  cone: { radialSegments: 32 },
  torus: { radialSegments: 24, tubularSegments: 48 },
  capsule: { radialSegments: 32, capSegments: 8 },
  tube: { radialSegments: 32 },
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
    case 'capsule':
      return capsule(part.radius, part.height, part.radialSegments ?? DEFAULTS.capsule.radialSegments, part.capSegments ?? DEFAULTS.capsule.capSegments);
    case 'tube':
      return tube(part.innerRadius, part.outerRadius, part.height, part.radialSegments ?? DEFAULTS.tube.radialSegments);
    case 'wedge':
      return wedge(part.size);
    case 'prism':
      return prism(part.sides, part.radius, part.height);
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
  // chosen so that u x v = normal (CCW from outside). These fix the vertex
  // POSITIONS, normals, and winding and must not change (C12; C95 byte-compat).
  const faces = [
    [[1, 0, 0], [0, 1, 0], [0, 0, 1], hy, hz],
    [[-1, 0, 0], [0, 0, 1], [0, 1, 0], hz, hy],
    [[0, 1, 0], [0, 0, 1], [1, 0, 0], hz, hx],
    [[0, -1, 0], [1, 0, 0], [0, 0, 1], hx, hz],
    [[0, 0, 1], [1, 0, 0], [0, 1, 0], hx, hy],
    [[0, 0, -1], [0, 1, 0], [1, 0, 0], hy, hx],
  ];
  // The UV frame is DECOUPLED from the winding tangents so texture orientation
  // is consistent across faces (C80): image "up" (v) is world +Y on all four
  // side faces (−Z on the top cap, +Z on the bottom), and image "right" (u) is
  // uAxis = vAxis × normal so the mapping isn't mirrored for a viewer outside
  // the face. Deriving UVs from the winding tangents instead (the pre-0.6.1
  // behavior) mapped image-up to a horizontal world axis on the +x and −z
  // faces, rotating a texture 90° on two of the four sides.
  const half = [hx, hy, hz];
  const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  // image-up per face: world +Y on the sides; on a horizontal face pick ∓Z
  const upFor = (n) => (n[1] !== 0 ? (n[1] > 0 ? [0, 0, -1] : [0, 0, 1]) : [0, 1, 0]);
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  for (const [n, u, v, hu, hv] of faces) {
    const c = n.map((k, i) => k * half[i]);
    const vAxis = upFor(n);
    const uAxis = cross3(vAxis, n);
    const halfU = Math.abs(dot3(uAxis, half));
    const halfV = Math.abs(dot3(vAxis, half));
    const corners = [
      [-hu, -hv],
      [hu, -hv],
      [hu, hv],
      [-hu, hv],
    ];
    const base = positions.length / 3;
    for (const [du, dv] of corners) {
      const off = [u[0] * du + v[0] * dv, u[1] * du + v[1] * dv, u[2] * du + v[2] * dv];
      positions.push(c[0] + off[0], c[1] + off[1], c[2] + off[2]);
      normals.push(n[0], n[1], n[2]);
      // each face covers the full unit square, corners exactly {0,1}², oriented
      // by (uAxis, vAxis) so world-up reads as image-up on every side (C80)
      uvs.push((dot3(off, uAxis) / halfU + 1) / 2, 1 - (dot3(off, vAxis) / halfV + 1) / 2);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { positions, normals, uvs, indices };
}

// UV sphere, smooth normals. (wS+1)*(hS+1) vertices, 2*wS*(hS-1) triangles.
export function sphere(radius, widthSegments, heightSegments) {
  const wS = widthSegments;
  const hS = heightSegments;
  const positions = [];
  const normals = [];
  const uvs = [];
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
      // u = longitude fraction from the +x meridian, v = 0 at the +y pole (C80)
      uvs.push(ix / wS, iy / hS);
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
  return { positions, normals, uvs, indices };
}

// Generalized cylinder: radiusTop may be 0 (cone). Smooth side normals,
// flat cap fans. Caps exist only where the radius is positive.
export function cylinder(radiusTop, radiusBottom, height, radialSegments) {
  const n = radialSegments;
  const hy = height / 2;
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  // side rings (n+1 vertices each so the seam has clean normals)
  const slope = (radiusBottom - radiusTop) / height;
  const sideBase = 0;
  for (const [ringY, r, ringV] of [[hy, radiusTop, 0], [-hy, radiusBottom, 1]]) {
    for (let i = 0; i <= n; i++) {
      const theta = (i / n) * 2 * Math.PI;
      const cx = Math.cos(theta);
      const cz = Math.sin(theta);
      positions.push(r * cx, ringY, r * cz);
      const len = Math.hypot(cx, slope, cz);
      normals.push(cx / len, slope / len, cz / len);
      // wall: u = angle fraction from +x, v = 0 top ring → 1 bottom (C80)
      uvs.push(i / n, ringV);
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
    uvs.push(0.5, 0.5);
    for (let i = 0; i <= n; i++) {
      const theta = (i / n) * 2 * Math.PI;
      const cx = Math.cos(theta);
      const cz = Math.sin(theta);
      positions.push(r * cx, capY, r * cz);
      normals.push(0, ny, 0);
      // planar disc map: u = (x/r+1)/2, v = (z/r+1)/2 on top, v flipped below (C80)
      uvs.push((cx + 1) / 2, ny > 0 ? (cz + 1) / 2 : (1 - cz) / 2);
    }
    for (let i = 0; i < n; i++) {
      const v0 = center + 1 + i;
      const v1 = v0 + 1;
      if (ny > 0) indices.push(center, v1, v0);
      else indices.push(center, v0, v1);
    }
  }
  return { positions, normals, uvs, indices };
}

// Torus lying flat (main circle in the xz-plane, axis +Y — a donut on a
// table, consistent with C15). radius = main circle, tube = cross-section.
export function torus(radius, tube, radialSegments, tubularSegments) {
  const positions = [];
  const normals = [];
  const uvs = [];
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
      // u = main-angle fraction, v = tube-angle fraction; seams at +x / outer equator (C80)
      uvs.push(iu / tubularSegments, iv / radialSegments);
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
  return { positions, normals, uvs, indices };
}

// Single quad in the xy-plane facing +z (flat, so rendered double-sided).
// UVs: the outline normalized to its bounding square — both axes divided by
// the larger extent, anchored at the min-x / max-y corner so +y is the image
// top (C80; square patterns stay square on a non-square plane).
export function plane([w, h]) {
  const hx = w / 2;
  const hy = h / 2;
  const m = Math.max(w, h);
  const u = (x) => (x + hx) / m;
  const v = (y) => (hy - y) / m;
  return {
    positions: [-hx, -hy, 0, hx, -hy, 0, hx, hy, 0, -hx, hy, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
    uvs: [u(-hx), v(-hy), u(hx), v(-hy), u(hx), v(hy), u(-hx), v(hy)],
    indices: [0, 1, 2, 0, 2, 3],
    doubleSided: true,
  };
}

// Capsule: a cylinder of `height` between two hemispherical caps of `radius`,
// axis +Y. Total height = height + 2*radius. Smooth radial normals; the
// cylinder wall is the band between the two hemispheres' equator rings.
// capSegments = rings per hemisphere. Watertight, outward unit normals.
export function capsule(radius, height, radialSegments, capSegments) {
  const n = radialSegments;
  const hh = height / 2;
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  const rings = []; // starting vertex index of each full (n+1)-vertex ring
  // v = arc-length fraction from the +y pole: quarter-arc, wall, quarter-arc (C80)
  const L = Math.PI * radius + height;

  // ny = vertical component of the (unit) surface normal; horizontal part is radial
  const addRing = (y, ringRadius, ny, ringV) => {
    const base = positions.length / 3;
    const nh = Math.sqrt(Math.max(0, 1 - ny * ny));
    for (let i = 0; i <= n; i++) {
      const theta = (i / n) * 2 * Math.PI;
      const cx = Math.cos(theta);
      const cz = Math.sin(theta);
      positions.push(ringRadius * cx, y, ringRadius * cz);
      normals.push(nh * cx, ny, nh * cz);
      uvs.push(i / n, ringV);
    }
    rings.push(base);
  };

  // top hemisphere: pole (+y) → top equator (y=hh, r=radius)
  for (let iy = 0; iy <= capSegments; iy++) {
    const phi = (iy / capSegments) * (Math.PI / 2); // 0 at pole, π/2 at equator
    addRing(hh + radius * Math.cos(phi), radius * Math.sin(phi), Math.cos(phi), (phi * radius) / L);
  }
  // bottom hemisphere: bottom equator (y=-hh, r=radius) → pole (−y). The
  // top-equator→bottom-equator stitch forms the cylinder wall (radial normals).
  for (let iy = 0; iy <= capSegments; iy++) {
    const phi = (iy / capSegments) * (Math.PI / 2); // 0 at equator, π/2 at pole
    addRing(-hh - radius * Math.sin(phi), radius * Math.cos(phi), -Math.sin(phi), ((Math.PI / 2) * radius + height + phi * radius) / L);
  }

  for (let r = 0; r < rings.length - 1; r++) {
    const a = rings[r];
    const b = rings[r + 1];
    for (let i = 0; i < n; i++) {
      indices.push(a + i, a + i + 1, b + i + 1, a + i, b + i + 1, b + i);
    }
  }
  return { positions, normals, uvs, indices };
}

// Hollow cylinder, axis +Y: outer wall (outward normals), inner wall (inward
// normals), and two annular end caps. Requires 0 < innerRadius < outerRadius.
export function tube(innerRadius, outerRadius, height, radialSegments) {
  const n = radialSegments;
  const hh = height / 2;
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  const wall = (r, outward) => {
    const base = positions.length / 3;
    for (const [y, ringV] of [[hh, 0], [-hh, 1]]) {
      for (let i = 0; i <= n; i++) {
        const theta = (i / n) * 2 * Math.PI;
        const cx = Math.cos(theta);
        const cz = Math.sin(theta);
        positions.push(r * cx, y, r * cz);
        const s = outward ? 1 : -1;
        normals.push(s * cx, 0, s * cz);
        // both walls: u = angle fraction from +x, v = 0 top → 1 bottom (C80)
        uvs.push(i / n, ringV);
      }
    }
    for (let i = 0; i < n; i++) {
      const t0 = base + i;
      const t1 = t0 + 1;
      const b0 = base + (n + 1) + i;
      const b1 = b0 + 1;
      if (outward) indices.push(t0, t1, b1, t0, b1, b0);
      else indices.push(t0, b1, t1, t0, b0, b1);
    }
  };
  wall(outerRadius, true);
  wall(innerRadius, false);

  // end caps: annulus between inner and outer at each y, normal ±Y.
  // UVs: planar disc map scaled by the OUTER radius; v flipped on the bottom (C80).
  for (const [y, ny] of [[hh, 1], [-hh, -1]]) {
    const base = positions.length / 3;
    const capV = (cz, r) => (ny > 0 ? (cz * r / outerRadius + 1) / 2 : (1 - cz * r / outerRadius) / 2);
    for (let i = 0; i <= n; i++) {
      const theta = (i / n) * 2 * Math.PI;
      const cx = Math.cos(theta);
      const cz = Math.sin(theta);
      positions.push(outerRadius * cx, y, outerRadius * cz);
      normals.push(0, ny, 0);
      uvs.push((cx + 1) / 2, capV(cz, outerRadius));
      positions.push(innerRadius * cx, y, innerRadius * cz);
      normals.push(0, ny, 0);
      uvs.push((cx * innerRadius / outerRadius + 1) / 2, capV(cz, innerRadius));
    }
    for (let i = 0; i < n; i++) {
      const o0 = base + i * 2;
      const in0 = o0 + 1;
      const o1 = base + (i + 1) * 2;
      const in1 = o1 + 1;
      if (ny > 0) indices.push(o0, in0, in1, o0, in1, o1);
      else indices.push(o0, in1, in0, o0, o1, in1);
    }
  }
  return { positions, normals, uvs, indices };
}

// Right triangular prism (a ramp): a box of size [w,h,d] with the +y face
// collapsed to the edge at -x, so the slope faces +x/+y. Flat normals.
export function wedge([w, h, d]) {
  const hx = w / 2;
  const hy = h / 2;
  const hz = d / 2;
  // profile in the xy-plane: right triangle (-hx,-hy) (hx,-hy) (-hx,hy)
  // extruded along z. Faces: bottom, back (-x), slope (hypotenuse), 2 ends.
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  // Face UVs: each quad covers the unit square in its given corner order —
  // (0,1),(1,1),(1,0),(0,0) — and each end-cap triangle maps its corners to
  // (0,1),(1,1),(0,0) (a planar map of the right triangle, C80).
  const QUAD_UV = [[0, 1], [1, 1], [1, 0], [0, 0]];
  const TRI_UV = [[0, 1], [1, 1], [0, 0]];
  const quad = (a, b, c, dd, nx, ny, nz) => {
    const base = positions.length / 3;
    [a, b, c, dd].forEach((p, k) => {
      positions.push(p[0], p[1], p[2]);
      normals.push(nx, ny, nz);
      uvs.push(QUAD_UV[k][0], QUAD_UV[k][1]);
    });
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const tri = (a, b, c, nx, ny, nz) => {
    const base = positions.length / 3;
    [a, b, c].forEach((p, k) => {
      positions.push(p[0], p[1], p[2]);
      normals.push(nx, ny, nz);
      uvs.push(TRI_UV[k][0], TRI_UV[k][1]);
    });
    indices.push(base, base + 1, base + 2);
  };
  // corners
  const A = [-hx, -hy, hz], B = [hx, -hy, hz], C = [-hx, hy, hz]; // front (+z) triangle
  const D = [-hx, -hy, -hz], E = [hx, -hy, -hz], F = [-hx, hy, -hz]; // back (-z) triangle
  // bottom (-y)
  quad(D, E, B, A, 0, -1, 0);
  // back wall (-x)
  quad(A, C, F, D, -1, 0, 0);
  // slope (hypotenuse from (hx,-hy) to (-hx,hy)): normal in xy, pointing +x+y
  const sl = Math.hypot(h, w);
  quad(B, E, F, C, h / sl, w / sl, 0);
  // two end caps (+z, -z)
  tri(A, B, C, 0, 0, 1);
  tri(D, F, E, 0, 0, -1);
  return { positions, normals, uvs, indices };
}

// Regular n-gon prism, axis +Y: n side quads + two n-gon fan caps. n >= 3.
export function prism(sides, radius, height) {
  const n = sides;
  const hh = height / 2;
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  // sides: each face is flat, so give each its own 4 vertices with a face normal.
  // UVs: each side face covers the unit square, u 0→1 along the edge, v 0 top → 1 bottom (C80).
  for (let i = 0; i < n; i++) {
    const t0 = (i / n) * 2 * Math.PI;
    const t1 = ((i + 1) / n) * 2 * Math.PI;
    const x0 = Math.cos(t0), z0 = Math.sin(t0);
    const x1 = Math.cos(t1), z1 = Math.sin(t1);
    const mx = Math.cos((t0 + t1) / 2), mz = Math.sin((t0 + t1) / 2); // face normal (radial midpoint)
    const base = positions.length / 3;
    positions.push(radius * x0, hh, radius * z0, radius * x1, hh, radius * z1, radius * x1, -hh, radius * z1, radius * x0, -hh, radius * z0);
    for (let k = 0; k < 4; k++) normals.push(mx, 0, mz);
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  // caps: planar disc map, v flipped on the bottom (C80)
  for (const [y, ny] of [[hh, 1], [-hh, -1]]) {
    const center = positions.length / 3;
    positions.push(0, y, 0);
    normals.push(0, ny, 0);
    uvs.push(0.5, 0.5);
    for (let i = 0; i < n; i++) {
      const t = (i / n) * 2 * Math.PI;
      const cx = Math.cos(t);
      const cz = Math.sin(t);
      positions.push(radius * cx, y, radius * cz);
      normals.push(0, ny, 0);
      uvs.push((cx + 1) / 2, ny > 0 ? (cz + 1) / 2 : (1 - cz) / 2);
    }
    for (let i = 0; i < n; i++) {
      const v0 = center + 1 + i;
      const v1 = center + 1 + ((i + 1) % n);
      if (ny > 0) indices.push(center, v1, v0);
      else indices.push(center, v0, v1);
    }
  }
  return { positions, normals, uvs, indices };
}
