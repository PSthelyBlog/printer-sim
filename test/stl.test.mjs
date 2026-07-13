// Oracles for scripts/lib/stl.mjs (contract C96–C108). STL is faceted
// world-space geometry; the oracles are exact identities, not renders: the
// binary container is decoded byte-by-byte independently of the encoder; the
// facet normal is recomputed from the baked edges (exact, not dot>0); geometry
// parity (count + world bbox) is a differential against the already-trusted
// OBJ writer (the sibling world-space writer); the two encodings are
// cross-checked to the same triangle set; determinism is byte-identity. All
// in-process so mutation testing sees it; every artifact is built inside its
// it().

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildStl, buildStlBinary, buildStlAscii, bakedFacets, faceNormal, binaryHeader } from '../scripts/lib/stl.mjs';
import { buildObj } from '../scripts/lib/obj.mjs';
import { buildGltf } from '../scripts/lib/gltf.mjs';
import { composeScene } from '../scripts/lib/compose.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const diskReader = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null);
const bp = (name, parts) => JSON.stringify({ blueprint: 1, name, parts });

function scene(parts, name = 'model') {
  const result = composeScene('/m/m.json', (p) => (p === '/m/m.json' ? bp(name, parts) : null));
  expect(result.ok).toBe(true);
  return result.root;
}

// --- independent binary STL decoder (does not share code with the encoder) ---
function decodeBinary(buf) {
  const header = buf.subarray(0, 80);
  const count = buf.readUInt32LE(80);
  const facets = [];
  let o = 84;
  for (let t = 0; t < count; t++) {
    const f = [];
    for (let k = 0; k < 4; k++) {
      f.push([buf.readFloatLE(o), buf.readFloatLE(o + 4), buf.readFloatLE(o + 8)]);
      o += 12;
    }
    const attr = buf.readUInt16LE(o);
    o += 2;
    facets.push({ normal: f[0], verts: [f[1], f[2], f[3]], attr });
  }
  return { header, count, facets, bytesConsumed: o };
}

// --- independent ASCII STL decoder ---
function decodeAscii(text) {
  const lines = text.split('\n');
  expect(lines[0].startsWith('solid ')).toBe(true);
  const name = lines[0].slice('solid '.length);
  const facets = [];
  let i = 1;
  while (lines[i] && lines[i].trimStart().startsWith('facet')) {
    const normal = lines[i].trim().split(/\s+/).slice(2).map(Number);
    expect(lines[i + 1].trim()).toBe('outer loop');
    const verts = [i + 2, i + 3, i + 4].map((j) => {
      const p = lines[j].trim().split(/\s+/);
      expect(p[0]).toBe('vertex');
      return p.slice(1).map(Number);
    });
    expect(lines[i + 5].trim()).toBe('endloop');
    expect(lines[i + 6].trim()).toBe('endfacet');
    facets.push({ normal, verts });
    i += 7;
  }
  expect(lines[i]).toBe(`endsolid ${name}`);
  return { name, facets };
}

function bounds(facets) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const { verts } of facets) {
    for (const v of verts) {
      for (let k = 0; k < 3; k++) {
        if (v[k] < min[k]) min[k] = v[k];
        if (v[k] > max[k]) max[k] = v[k];
      }
    }
  }
  return { min, max };
}

// world-space vertices + triangle count parsed out of the trusted OBJ writer
function objWorld(root) {
  const text = buildObj(root).text;
  const verts = [];
  let tris = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('v ')) verts.push(line.slice(2).split(' ').map(Number));
    else if (line.startsWith('f ')) tris += 1;
  }
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const v of verts) for (let k = 0; k < 3; k++) { if (v[k] < min[k]) min[k] = v[k]; if (v[k] > max[k]) max[k] = v[k]; }
  return { tris, min, max };
}

const close = (a, b, eps = 1e-5) => a.every((v, i) => Math.abs(v - b[i]) < eps);

// signed volume via the divergence theorem — positive iff facets are outward-wound
function signedVolume(facets) {
  let vol = 0;
  for (const { verts: [a, b, c] } of facets) {
    vol += (a[0] * (b[1] * c[2] - b[2] * c[1])
      + a[1] * (b[2] * c[0] - b[0] * c[2])
      + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  return vol;
}

// --- binary container (C100, C101) ---

describe('binary STL container (C100, C101)', () => {
  // @clause C100
  it('is an 80-byte header, a uint32 count, and 50 bytes per triangle with attribute bytes 0', () => {
    const { content } = buildStlBinary(scene([{ type: 'box', name: 'b', size: [1, 1, 1] }], 'cube'));
    const dec = decodeBinary(content);
    expect(dec.count).toBe(12); // a box is 12 triangles
    expect(content.length).toBe(84 + 50 * 12); // exact stride
    expect(dec.bytesConsumed).toBe(content.length);
    for (const f of dec.facets) expect(f.attr).toBe(0); // no material (C104)
  });

  // @clause C101
  it('header is the fixed tag + root name, never starts with "solid", carries no timestamp', () => {
    const { content } = buildStlBinary(scene([{ type: 'box', name: 'b', size: [1, 1, 1] }], 'widget'));
    const header = content.subarray(0, 80);
    expect(header.length).toBe(80);
    expect(header.toString('ascii', 0, 15)).toBe('printer-sim STL');
    expect(header.toString('ascii').startsWith('solid')).toBe(false);
    expect(header.toString('ascii')).toContain('widget');
    // trailing bytes are zero padding
    expect(header[79]).toBe(0);
    // binaryHeader is a pure function of the name (determinism, C1), and its
    // exact content is the tag + name (pins the literal header string, not just
    // its prefix)
    expect(binaryHeader('widget').equals(binaryHeader('widget'))).toBe(true);
    expect(binaryHeader('a').equals(binaryHeader('b'))).toBe(false);
    expect(binaryHeader('widget').toString('ascii').replace(/\0+$/, '')).toBe('printer-sim STL widget');
    expect(binaryHeader('widget').length).toBe(80);
  });
});

// --- geometry parity + world baking (C97, C98) ---

describe('STL geometry matches the scene (C97, C98)', () => {
  const fixture = () => scene([
    { type: 'box', name: 'plate', size: [2, 0.4, 2], translate: [1, 0, 0] },
    { type: 'array', name: 'row', mode: 'linear', count: 3, offset: [2, 0, 0],
      child: { type: 'cylinder', name: 'peg', radius: 0.3, height: 1, radialSegments: 8 } },
  ], 'asm');

  // @clause C97
  it('facet count and world bbox equal the same scene\'s glTF and OBJ', () => {
    const root = fixture();
    const { facets } = bakedFacets(root);
    const gltfTris = buildGltf(root).stats.triangles;
    const obj = objWorld(root);
    expect(facets.length).toBe(gltfTris); // same triangle count as glTF
    expect(facets.length).toBe(obj.tris); // and as OBJ
    const b = bounds(facets);
    expect(close(b.min, obj.min)).toBe(true); // same world-space bbox as OBJ
    expect(close(b.max, obj.max)).toBe(true);
  });

  // @clause C98
  it('bakes to world space: translating a part moves its facet vertices', () => {
    const at0 = bounds(bakedFacets(scene([{ type: 'box', name: 'b', size: [1, 1, 1] }])).facets);
    const at5 = bounds(bakedFacets(scene([{ type: 'box', name: 'b', size: [1, 1, 1], translate: [5, 0, 0] }])).facets);
    expect(close(at0.min, [-0.5, -0.5, -0.5])).toBe(true);
    expect(close(at5.min, [4.5, -0.5, -0.5])).toBe(true);
    expect(close(at5.max, [5.5, 0.5, 0.5])).toBe(true);
  });

  // @clause C105 — coordinates are verbatim meters, never scaled to mm
  it('a 2-meter box has a bbox of exactly 2.0, not 2000', () => {
    const b = bounds(bakedFacets(scene([{ type: 'box', name: 'b', size: [2, 2, 2] }])).facets);
    expect(b.max[0] - b.min[0]).toBeCloseTo(2, 10);
  });
});

// --- facet normals & printable solid (C99) ---

describe('facet normals and winding (C99)', () => {
  // @clause C99 — recompute the expected normal INDEPENDENTLY here (a local
  // cross product, not the imported faceNormal), so a sign/edge mutation in
  // stl.mjs's own normal is caught rather than laundered through the same code.
  it('every stored facet normal equals the normalized cross product of its baked edges, and is unit length', () => {
    const root = scene([
      { type: 'sphere', name: 's', radius: 1, widthSegments: 12, heightSegments: 8 },
      { type: 'cone', name: 'c', radius: 0.5, height: 1, translate: [3, 0, 0], radialSegments: 8 },
    ]);
    for (const { normal, verts: [a, b, c] } of bakedFacets(root).facets) {
      const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const cx = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      const len = Math.hypot(...cx);
      expect(len).toBeGreaterThan(1e-9); // no degenerate facets in these solids
      expect(close(normal, [cx[0] / len, cx[1] / len, cx[2] / len], 1e-6)).toBe(true);
      expect(Math.hypot(...normal)).toBeCloseTo(1, 6); // stored normal is unit length
    }
  });

  // @clause C99 — closed solids are outward-wound (positive signed volume)
  it('closed solids have positive signed volume, and a mirrored half is not inside-out', () => {
    for (const part of [
      { type: 'box', name: 'b', size: [1, 2, 3] },
      { type: 'sphere', name: 's', radius: 1.5, widthSegments: 16, heightSegments: 8 },
      { type: 'cylinder', name: 'c', radius: 0.7, height: 2, radialSegments: 16 },
    ]) {
      expect(signedVolume(bakedFacets(scene([part])).facets)).toBeGreaterThan(0);
    }
    // a mirror reflects to negative-determinant world matrix; winding must be
    // reversed so the reflected half stays outward — union volume stays positive
    const mirrored = scene([{
      type: 'mirror', name: 'm', axis: 'x',
      child: { type: 'cone', name: 'spike', radius: 0.3, height: 1, translate: [2, 0, 0], radialSegments: 12 },
    }]);
    expect(signedVolume(bakedFacets(mirrored).facets)).toBeGreaterThan(0);
  });

  // @clause C99 — degenerate-facet guard: a zero-area triangle → [0,0,0], not NaN
  it('a degenerate (zero-area) triangle yields a [0,0,0] normal, never NaN', () => {
    expect(faceNormal([[0, 0, 0], [1, 1, 1], [2, 2, 2]])).toEqual([0, 0, 0]); // collinear
    expect(faceNormal([[1, 1, 1], [1, 1, 1], [1, 1, 1]])).toEqual([0, 0, 0]); // coincident
    // a real facet is a unit vector
    const n = faceNormal([[0, 0, 0], [1, 0, 0], [0, 1, 0]]);
    expect(n).toEqual([0, 0, 1]);
    expect(Math.hypot(...n)).toBeCloseTo(1, 12);
  });

  // @clause C99 — the guard is SCALE-RELATIVE: a valid facet keeps its outward
  // unit normal at any world scale. A tiny (10 µm) or finely-tessellated
  // primitive must NOT have its small-but-valid facets zeroed — an absolute
  // epsilon on the raw cross magnitude did exactly that (review finding).
  it('small and finely-tessellated primitives get real unit normals on every facet, none zeroed', () => {
    // the same triangle scaled down 1e6× is still a valid facet, not degenerate
    const big = faceNormal([[0, 0, 0], [1, 0, 0], [0, 1, 0]]);
    const tiny = faceNormal([[0, 0, 0], [1e-6, 0, 0], [0, 1e-6, 0]]);
    expect(tiny).toEqual(big); // scale-invariant
    for (const part of [
      { type: 'sphere', name: 's', radius: 0.00001, widthSegments: 32, heightSegments: 16 }, // 10 µm
      { type: 'sphere', name: 's', radius: 1, widthSegments: 200, heightSegments: 100 }, // fine tessellation
      { type: 'torus', name: 't', radius: 0.0005, tube: 0.0001 },
      { type: 'cylinder', name: 'c', radius: 0.00002, height: 0.00005, radialSegments: 64 },
    ]) {
      for (const { normal } of bakedFacets(scene([part])).facets) {
        expect(Math.hypot(...normal), `${part.type} r=${part.radius}`).toBeCloseTo(1, 5); // unit, never [0,0,0]
      }
    }
  });
});

// --- ASCII grammar & cross-encoding (C102, C103) ---

describe('ASCII STL and cross-encoding (C102, C103)', () => {
  // @clause C102
  it('follows the solid/facet/outer-loop grammar with the root name and canonical numbers', () => {
    const { content } = buildStlAscii(scene([{ type: 'box', name: 'b', size: [1, 1, 1] }], 'crate'));
    expect(content.startsWith('solid crate\n')).toBe(true);
    expect(content.trimEnd().endsWith('endsolid crate')).toBe(true);
    const dec = decodeAscii(content);
    expect(dec.name).toBe('crate');
    expect(dec.facets).toHaveLength(12);
    expect(content.endsWith('\n')).toBe(true);
  });

  // @clause C103
  it('ASCII and binary describe the same ordered triangle set', () => {
    const root = scene([
      { type: 'prism', name: 'p', sides: 6, radius: 1, height: 2 },
      { type: 'box', name: 'b', size: [0.5, 0.5, 0.5], translate: [2, 0, 0] },
    ], 'mix');
    const a = decodeAscii(buildStlAscii(root).content).facets;
    const b = decodeBinary(buildStlBinary(root).content).facets;
    expect(a.length).toBe(b.length);
    for (let i = 0; i < a.length; i++) {
      expect(close(a[i].normal, b[i].normal, 1e-6)).toBe(true);
      for (let k = 0; k < 3; k++) expect(close(a[i].verts[k], b[i].verts[k], 1e-6)).toBe(true);
    }
  });
});

// --- geometry-only, permissive, determinism, compat (C104, C106, C108) ---

describe('STL policy & determinism (C104, C106, C108)', () => {
  // @clause C104 — no material/texture leaks into STL
  it('a textured/colored blueprint prints byte-identical STL to the plain one (both encodings)', () => {
    const plain = scene([{ type: 'box', name: 'b', size: [1, 1, 1] }], 'm');
    const dressed = scene([{
      type: 'box', name: 'b', size: [1, 1, 1],
      material: { color: '#ff0000', metalness: 0.9, texture: { pattern: 'checker' } },
    }], 'm');
    expect(buildStlBinary(dressed).content.equals(buildStlBinary(plain).content)).toBe(true);
    expect(buildStlAscii(dressed).content).toBe(buildStlAscii(plain).content);
  });

  // @clause C106 — permissive: a flat plane bakes its triangles, no rejection
  it('bakes a flat non-solid part (a plane) instead of rejecting it', () => {
    const { facets, stats } = bakedFacets(scene([{ type: 'plane', name: 'floor', size: [2, 2] }]));
    expect(facets.length).toBe(2); // a plane is two triangles
    expect(stats.triangles).toBe(2);
    expect(stats.vertices).toBe(6); // no vertex sharing (C102/A40)
    expect(stats.meshes).toBe(1); // one baked mesh node
  });

  // @clause C102/A40 — the reported stats count meshes across the scene
  it('stats.meshes counts every baked mesh node (arrays/mirrors expand)', () => {
    const { stats } = bakedFacets(scene([
      { type: 'box', name: 'a', size: [1, 1, 1] },
      { type: 'array', name: 'row', mode: 'linear', count: 3, offset: [2, 0, 0],
        child: { type: 'box', name: 'b', size: [1, 1, 1] } },
    ]));
    expect(stats.meshes).toBe(4); // 1 lone box + 3 array copies
  });

  // @clause C1 — byte-deterministic on repeat, both encodings
  it('prints byte-identically on repeat', () => {
    const root = scene([{ type: 'torus', name: 't', radius: 2, tube: 0.5 }], 'ring');
    expect(buildStl(root).content.equals(buildStl(root).content)).toBe(true);
    expect(buildStl(root, { ascii: true }).content).toBe(buildStl(root, { ascii: true }).content);
  });

  // @clause C108 — STL adds a format without perturbing the prior four
  it('the v0.6.1 goldens re-print byte-identically alongside STL', () => {
    const golden = (file) => readFileSync(join(here, 'goldens', file));
    const fixture = (name) => {
      const r = composeScene(join(here, 'fixtures', name, `${name}.blueprint.json`), diskReader);
      expect(r.ok, name).toBe(true);
      return r.root;
    };
    for (const name of ['showcase', 'padding', 'gear', 'modeling', 'csg']) {
      expect(buildGltf(fixture(name)).json, `${name}.gltf`).toBe(golden(`${name}.gltf`).toString('utf8'));
    }
    for (const name of ['showcase', 'csg']) {
      expect(buildObj(fixture(name)).text, `${name}.obj`).toBe(golden(`${name}.obj`).toString('utf8'));
    }
  });
});
