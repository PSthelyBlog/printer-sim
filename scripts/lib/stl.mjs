// STL writer (contract C96–C108). The scene's triangles are baked to world
// space — exactly like the OBJ writer (C98) — and emitted as flat facets: STL
// has no vertex sharing, no per-vertex normals, no materials, no units. Each
// facet stores the outward face normal computed from its baked, winding-
// corrected vertices (C99). Binary is the default container (C100) with a
// deterministic 80-byte header (C101); `--stl-ascii` selects the ASCII grammar
// (C102). Both encodings describe the same triangle set (C103) and print
// byte-identically on repeat (C1/C108). Coordinates are the blueprint's own
// meter-space values, never scaled (C105).
//
// This module deliberately does NOT share code with obj.mjs: OBJ emits indexed
// per-vertex geometry while STL emits flat per-facet triangles, and touching
// obj.mjs would risk shifting its golden bytes. The shared layer is
// transform.mjs (ADR-007).

import { geometryFor } from './meshgeom.mjs';
import { trsMatrix, multiply, applyMatrix, determinant3 } from './transform.mjs';

// Every baked triangle of the scene, in scene order, as world-space vertices
// with winding already corrected for reflections (C98, C99). Yields
// { normal:[nx,ny,nz], verts:[[x,y,z],[x,y,z],[x,y,z]] }. Shared by both
// encoders so they describe the same triangle set (C103).
export function bakedFacets(root) {
  const facets = [];
  const stats = { meshes: 0, vertices: 0, triangles: 0 };

  function walk(node, parentMatrix) {
    const world = multiply(parentMatrix, trsMatrix(node));
    if (node.kind === 'mesh') {
      const geom = geometryFor(node.part);
      // A reflection (negative-determinant world matrix, e.g. under a mirror)
      // flips CCW winding to CW; reverse each triangle so the facet normal
      // (computed below from the winding) still points outward (C99, like C52).
      const reflected = determinant3(world) < 0;
      for (let i = 0; i < geom.indices.length; i += 3) {
        const tri = [geom.indices[i], geom.indices[i + 1], geom.indices[i + 2]];
        if (reflected) tri.reverse();
        const verts = tri.map((j) => applyMatrix(world, geom.positions.slice(j * 3, j * 3 + 3)));
        facets.push({ normal: faceNormal(verts), verts });
      }
      stats.meshes += 1;
      stats.triangles += geom.indices.length / 3;
    }
    for (const child of node.children ?? []) walk(child, world);
  }

  walk(root, trsMatrix({}));
  stats.vertices = stats.triangles * 3; // STL shares no vertices (C102/A40)
  return { facets, stats };
}

// Outward unit face normal = normalize((v1-v0) × (v2-v0)) over the baked,
// winding-corrected vertices (C99). A truly degenerate triangle (collinear or
// coincident vertices) has no defined normal; emit the conventional [0,0,0]
// sentinel rather than NaN (ADR-007 degenerate-facet guard).
//
// The degeneracy test is SCALE-RELATIVE: |e1 × e2| = |e1||e2| sinθ, so a small
// absolute cross magnitude does NOT mean degenerate — it can just mean a small
// (but perfectly valid) triangle on a tiny or finely-tessellated primitive.
// Comparing against |e1||e2| tests sinθ directly, so a valid facet keeps its
// normal at any world scale (a fixed absolute epsilon wrongly zeroed the
// pole facets of, e.g., a 10 µm sphere).
export function faceNormal([a, b, c]) {
  const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const n = [
    e1[1] * e2[2] - e1[2] * e2[1],
    e1[2] * e2[0] - e1[0] * e2[2],
    e1[0] * e2[1] - e1[1] * e2[0],
  ];
  const len = Math.hypot(n[0], n[1], n[2]);
  const scale = Math.hypot(e1[0], e1[1], e1[2]) * Math.hypot(e2[0], e2[1], e2[2]);
  // degenerate iff sinθ ≈ 0 (collinear) or an edge is zero-length (scale = 0)
  if (!(len > 1e-9 * scale)) return [0, 0, 0];
  return [n[0] / len, n[1] / len, n[2] / len];
}

// The fixed 80-byte binary header (C101): the ASCII tag plus the root name,
// written into a zero-filled 80-byte buffer and truncated at 80. No timestamp,
// no version bytes — a pure function of the name. Never starts with "solid"
// (it starts with "printer-sim"), so sniffers don't misread it as ASCII.
export function binaryHeader(name, generator = 'printer-sim') {
  const header = Buffer.alloc(80); // zero-filled
  header.write(`${generator} STL ${name}`, 0, 80, 'ascii');
  return header;
}

export function buildStlBinary(root, { generator = 'printer-sim' } = {}) {
  const { facets, stats } = bakedFacets(root);
  const buffer = Buffer.alloc(84 + 50 * facets.length);
  binaryHeader(root.name, generator).copy(buffer, 0);
  buffer.writeUInt32LE(facets.length, 80);
  let o = 84;
  for (const { normal, verts } of facets) {
    for (const v of [normal, ...verts]) {
      buffer.writeFloatLE(v[0], o); buffer.writeFloatLE(v[1], o + 4); buffer.writeFloatLE(v[2], o + 8);
      o += 12;
    }
    buffer.writeUInt16LE(0, o); // attribute byte count (C100/C104: no material)
    o += 2;
  }
  return { content: buffer, stats };
}

export function buildStlAscii(root, { generator: _g = 'printer-sim' } = {}) {
  const { facets, stats } = bakedFacets(root);
  const lines = [`solid ${root.name}`];
  for (const { normal, verts } of facets) {
    lines.push(` facet normal ${normal[0]} ${normal[1]} ${normal[2]}`);
    lines.push('  outer loop');
    for (const v of verts) lines.push(`   vertex ${v[0]} ${v[1]} ${v[2]}`);
    lines.push('  endloop');
    lines.push(' endfacet');
  }
  lines.push(`endsolid ${root.name}`);
  return { content: `${lines.join('\n')}\n`, stats };
}

// C100/C102: binary by default, ASCII under the --stl-ascii flag.
export function buildStl(root, { ascii = false, generator = 'printer-sim' } = {}) {
  return ascii ? buildStlAscii(root, { generator }) : buildStlBinary(root, { generator });
}
