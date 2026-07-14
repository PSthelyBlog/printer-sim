// Oracles for the imported `mesh` part (C110–C114): validation, compose-time
// resolution of the .obj relative to the declaring blueprint, geometry flowing
// through the single geometryFor path (so transforms, arrays, mirror, and
// deformers compose over it), SVG rejection of 3D content, OBJ/STL export, and
// a byte-identical golden. The parser itself is covered by objmesh.test.mjs.

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateBlueprint } from '../scripts/lib/validate.mjs';
import { composeScene } from '../scripts/lib/compose.mjs';
import { geometryFor } from '../scripts/lib/meshgeom.mjs';
import { buildGltf } from '../scripts/lib/gltf.mjs';
import { buildObj } from '../scripts/lib/obj.mjs';
import { buildSvg } from '../scripts/lib/svg.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const diskReader = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null);

// A minimal 2-triangle quad OBJ, enough to exercise composition end to end.
const QUAD = 'v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\n';
// in-memory reader mapping a blueprint file and its sibling mesh.obj
function reader(blueprintJson, obj = QUAD, dir = '/m') {
  return (p) => (p === `${dir}/m.json` ? blueprintJson : p === `${dir}/mesh.obj` ? obj : null);
}
const bp = (parts) => JSON.stringify({ blueprint: 1, name: 'model', parts });
const findNode = (node, name) => node.name === name ? node : (node.children ?? []).reduce((h, c) => h ?? findNode(c, name), null);

describe('mesh validation (C110)', () => {
  it('accepts a mesh part with a file', () => {
    const { ok } = validateBlueprint({ blueprint: 1, name: 'm', parts: [{ type: 'mesh', name: 'g', file: 'gem.obj' }] });
    expect(ok).toBe(true);
  });
  it('rejects a mesh with no file', () => {
    const { ok, errors } = validateBlueprint({ blueprint: 1, name: 'm', parts: [{ type: 'mesh', name: 'g' }] });
    expect(ok).toBe(false);
    expect(errors.find((e) => e.path === 'parts[0].file')).toBeDefined();
  });
  it('rejects an empty-string file', () => {
    const { ok, errors } = validateBlueprint({ blueprint: 1, name: 'm', parts: [{ type: 'mesh', name: 'g', file: '' }] });
    expect(ok).toBe(false);
    expect(errors.find((e) => e.path === 'parts[0].file')).toBeDefined();
  });
  it('accepts a material and a deform on a mesh (it is a first-class mesh part)', () => {
    const { ok } = validateBlueprint({ blueprint: 1, name: 'm', parts: [
      { type: 'mesh', name: 'g', file: 'g.obj', material: { color: '#334455' }, deform: [{ twist: 30, axis: 'y' }] },
    ] });
    expect(ok).toBe(true);
  });
  it('rejects an unknown field on a mesh', () => {
    const { ok, errors } = validateBlueprint({ blueprint: 1, name: 'm', parts: [{ type: 'mesh', name: 'g', file: 'g.obj', radius: 2 }] });
    expect(ok).toBe(false);
    expect(errors.find((e) => e.path === 'parts[0].radius')).toBeDefined();
  });
});

describe('mesh resolution (C111, C113)', () => {
  it('resolves the .obj relative to the blueprint and attaches parsed geometry', () => {
    const r = composeScene('/m/m.json', reader(bp([{ type: 'mesh', name: 'g', file: 'mesh.obj' }])));
    expect(r.ok).toBe(true);
    const g = findNode(r.root, 'g');
    expect(g.kind).toBe('mesh');
    expect(g.part.mesh.positions.length / 3).toBe(4);
    expect(g.part.mesh.indices.length).toBe(6);
  });
  it('rejects a missing mesh file, naming the referencing part path', () => {
    const r = composeScene('/m/m.json', reader(bp([{ type: 'mesh', name: 'g', file: 'nope.obj' }])));
    expect(r.ok).toBe(false);
    expect(r.errors[0].path).toBe('parts[0].file');
    expect(r.errors[0].message).toMatch(/not found/);
  });
  it('rejects a malformed .obj, naming the part and the offending line', () => {
    const r = composeScene('/m/m.json', reader(bp([{ type: 'mesh', name: 'g', file: 'mesh.obj' }]), 'v 0 0 0\n'));
    expect(r.ok).toBe(false);
    expect(r.errors[0].path).toBe('parts[0].file');
    expect(r.errors[0].message).toMatch(/no faces/);
  });
  it('parses one .obj once even when several parts reference it (per-run cache)', () => {
    const r = composeScene('/m/m.json', reader(bp([
      { type: 'mesh', name: 'a', file: 'mesh.obj' },
      { type: 'mesh', name: 'b', file: 'mesh.obj' },
    ])));
    expect(r.ok).toBe(true);
    // the two parts share the very same geometry object (cache hit, not a re-parse)
    expect(findNode(r.root, 'a').part.mesh).toBe(findNode(r.root, 'b').part.mesh);
  });
});

describe('mesh geometry flows through the single geometryFor path (C114)', () => {
  it('emits POSITION/NORMAL accessors and is addressable by name in glTF', () => {
    const r = composeScene('/m/m.json', reader(bp([{ type: 'mesh', name: 'g', file: 'mesh.obj' }])));
    const gltf = JSON.parse(buildGltf(r.root).json);
    const node = gltf.nodes.find((n) => n.name === 'g');
    expect(node.mesh).toBeDefined();
    const prim = gltf.meshes[node.mesh].primitives[0];
    expect(gltf.accessors[prim.attributes.POSITION].count).toBe(4);
    expect(prim.attributes.NORMAL).toBeDefined();
  });
  it('composes through a radial array: one obj, N placed copies with suffixed names', () => {
    const r = composeScene('/m/m.json', reader(bp([
      { type: 'array', name: 'ring', mode: 'radial', count: 3, radius: 1, axis: 'y',
        child: { type: 'mesh', name: 'g', file: 'mesh.obj' } },
    ])));
    expect(r.ok).toBe(true);
    for (const n of ['g_0', 'g_1', 'g_2']) expect(findNode(r.root, n), n).toBeTruthy();
  });
  it('composes through a mirror: original plus a _mirror copy', () => {
    const r = composeScene('/m/m.json', reader(bp([
      { type: 'mirror', name: 'sym', axis: 'x', child: { type: 'mesh', name: 'g', file: 'mesh.obj', translate: [1, 0, 0] } },
    ])));
    expect(r.ok).toBe(true);
    expect(findNode(r.root, 'g')).toBeTruthy();
    expect(findNode(r.root, 'g_mirror')).toBeTruthy();
  });
  it('a deformer reshapes an imported mesh without mutating the shared source', () => {
    const r = composeScene('/m/m.json', reader(bp([
      { type: 'mesh', name: 'flat', file: 'mesh.obj' },
      { type: 'mesh', name: 'bent', file: 'mesh.obj', deform: [{ twist: 90, axis: 'y' }] },
    ])));
    const flat = findNode(r.root, 'flat');
    const bent = findNode(r.root, 'bent');
    const deformed = geometryFor(bent.part);
    // the twist moved geometry...
    expect(deformed.positions).not.toEqual(bent.part.mesh.positions);
    // ...but the un-deformed sibling (shared source) is untouched
    expect(geometryFor(flat.part).positions).toEqual(flat.part.mesh.positions);
  });
});

describe('mesh across writers', () => {
  it('SVG rejects an imported mesh — it is 3D content (C24)', () => {
    const r = composeScene('/m/m.json', reader(bp([{ type: 'mesh', name: 'g', file: 'mesh.obj' }])));
    const svg = buildSvg(r.root);
    expect(svg.ok).toBe(false);
    expect(svg.errors[0].message).toMatch(/3D part type "mesh"/);
  });
  it('OBJ export bakes the imported triangles to world space', () => {
    const r = composeScene('/m/m.json', reader(bp([{ type: 'mesh', name: 'g', file: 'mesh.obj', translate: [10, 0, 0] }])));
    const { text, stats } = buildObj(r.root);
    expect(stats.triangles).toBe(2);
    expect(text).toMatch(/^o g$/m);
    expect(text).toMatch(/^v 10 /m); // vertex baked to the translated world position
  });
});

describe('hybrid golden (mesh + emissive, in-process)', () => {
  // @clause C1
  it('the hybrid fixture builds byte-identically to its committed golden', () => {
    const entry = join(here, 'fixtures', 'hybrid', 'hybrid.blueprint.json');
    const result = composeScene(entry, diskReader);
    expect(result.ok).toBe(true);
    expect(buildGltf(result.root).json).toBe(readFileSync(join(here, 'goldens', 'hybrid.gltf'), 'utf8'));
  });
});
