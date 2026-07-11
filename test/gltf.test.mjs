// Oracles for scripts/lib/gltf.mjs — structural glTF 2.0 conformance
// checked from the spec (accessor bounds, alignment, buffer byte math),
// byte-determinism (C1), name preservation (C7), the visible default
// material (C13), and canonical field ordering (C16, documented slack).

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGltf, hexToLinearRgb, srgbChannelToLinear, DEFAULT_MATERIAL } from '../scripts/lib/gltf.mjs';
import { composeScene } from '../scripts/lib/compose.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const diskReader = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null);
const bp = (name, parts) => JSON.stringify({ blueprint: 1, name, parts });

function scene(parts, name = 'model') {
  const result = composeScene('/m/m.json', (p) => (p === '/m/m.json' ? bp(name, parts) : null));
  expect(result.ok).toBe(true);
  return result.root;
}

function parseGltf(json) {
  return JSON.parse(json);
}

function decodeBuffer(gltf) {
  const uri = gltf.buffers[0].uri;
  expect(uri).toMatch(/^data:application\/octet-stream;base64,/);
  return Buffer.from(uri.split(',')[1], 'base64');
}

describe('structural glTF 2.0 conformance (C11)', () => {
  const root = scene([
    { type: 'box', name: 'crate', size: [1, 2, 3], translate: [4, 5, 6] },
    { type: 'sphere', name: 'ball', radius: 2, material: { color: '#ff0000', opacity: 0.5 } },
  ]);
  const { json } = buildGltf(root);
  const gltf = parseGltf(json);

  // @clause C11
  it('has the required asset header and a single self-contained buffer', () => {
    expect(gltf.asset.version).toBe('2.0');
    expect(gltf.buffers.length).toBe(1);
    const buf = decodeBuffer(gltf);
    expect(buf.length).toBe(gltf.buffers[0].byteLength);
  });

  it('every bufferView fits inside the buffer and vertex views are 4-byte aligned', () => {
    const buf = decodeBuffer(gltf);
    for (const view of gltf.bufferViews) {
      expect(view.byteOffset + view.byteLength).toBeLessThanOrEqual(buf.length);
      expect(view.byteOffset % 4).toBe(0);
    }
  });

  it('accessor byte math matches componentType and count', () => {
    const sizes = { 5126: 4, 5123: 2, 5125: 4 };
    const comps = { VEC3: 3, SCALAR: 1 };
    for (const acc of gltf.accessors) {
      const view = gltf.bufferViews[acc.bufferView];
      expect(acc.count * sizes[acc.componentType] * comps[acc.type]).toBe(view.byteLength);
    }
  });

  it('POSITION min/max equal the actual float32 extremes (recomputed from the buffer)', () => {
    const buf = decodeBuffer(gltf);
    for (const mesh of gltf.meshes) {
      const acc = gltf.accessors[mesh.primitives[0].attributes.POSITION];
      const view = gltf.bufferViews[acc.bufferView];
      const floats = new Float32Array(buf.buffer, buf.byteOffset + view.byteOffset, acc.count * 3);
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < floats.length; i += 3) {
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k], floats[i + k]);
          max[k] = Math.max(max[k], floats[i + k]);
        }
      }
      expect(acc.min).toEqual(min);
      expect(acc.max).toEqual(max);
    }
  });

  it('all indices are within their mesh vertex count', () => {
    const buf = decodeBuffer(gltf);
    for (const mesh of gltf.meshes) {
      const prim = mesh.primitives[0];
      const pos = gltf.accessors[prim.attributes.POSITION];
      const idx = gltf.accessors[prim.indices];
      const view = gltf.bufferViews[idx.bufferView];
      const Arr = idx.componentType === 5125 ? Uint32Array : Uint16Array;
      const indices = new Arr(buf.buffer, buf.byteOffset + view.byteOffset, idx.count);
      for (const i of indices) expect(i).toBeLessThan(pos.count);
    }
  });

  it('index bufferViews target ELEMENT_ARRAY_BUFFER, vertex views ARRAY_BUFFER', () => {
    for (const mesh of gltf.meshes) {
      const prim = mesh.primitives[0];
      expect(gltf.bufferViews[gltf.accessors[prim.attributes.POSITION].bufferView].target).toBe(34962);
      expect(gltf.bufferViews[gltf.accessors[prim.indices].bufferView].target).toBe(34963);
    }
  });
});

describe('names and hierarchy are preserved (C7)', () => {
  // @clause C7
  it('every part name appears exactly, case-preserved, as a node name', () => {
    const root = scene([
      { type: 'box', name: 'CamelCase', size: [1, 1, 1] },
      { type: 'group', name: 'MixedGroup', children: [{ type: 'sphere', name: 'inner_ball', radius: 1 }] },
    ], 'Scene-Name');
    const gltf = parseGltf(buildGltf(root).json);
    const names = gltf.nodes.map((n) => n.name);
    expect(names).toEqual(['Scene-Name', 'CamelCase', 'MixedGroup', 'inner_ball']);
    expect(gltf.scenes[0].name).toBe('Scene-Name');
  });

  it('group children are wired by index', () => {
    const root = scene([{ type: 'group', name: 'g', children: [{ type: 'box', name: 'b', size: [1, 1, 1] }] }]);
    const gltf = parseGltf(buildGltf(root).json);
    const g = gltf.nodes.find((n) => n.name === 'g');
    const bIndex = gltf.nodes.findIndex((n) => n.name === 'b');
    expect(g.children).toContain(bIndex);
  });

  it('node TRS: translation, XYZ-degree rotation as quaternion, scale; identity omitted', () => {
    const root = scene([
      { type: 'box', name: 'moved', size: [1, 1, 1], translate: [1, 2, 3], rotate: [0, 0, 90], scale: [2, 1, 1] },
      { type: 'box', name: 'still', size: [1, 1, 1] },
    ]);
    const gltf = parseGltf(buildGltf(root).json);
    const moved = gltf.nodes.find((n) => n.name === 'moved');
    expect(moved.translation).toEqual([1, 2, 3]);
    expect(moved.scale).toEqual([2, 1, 1]);
    const [qx, qy, qz, qw] = moved.rotation;
    expect(qx).toBeCloseTo(0, 12);
    expect(qy).toBeCloseTo(0, 12);
    expect(qz).toBeCloseTo(Math.sin(Math.PI / 4), 12);
    expect(qw).toBeCloseTo(Math.cos(Math.PI / 4), 12);
    const still = gltf.nodes.find((n) => n.name === 'still');
    expect(still.translation).toBeUndefined();
    expect(still.rotation).toBeUndefined();
    expect(still.scale).toBeUndefined();
  });
});

describe('materials (C13)', () => {
  // @clause C13
  it('a part with no material gets the visible neutral default: gray, non-metallic, opaque', () => {
    const gltf = parseGltf(buildGltf(scene([{ type: 'box', name: 'b', size: [1, 1, 1] }])).json);
    expect(gltf.materials.length).toBe(1);
    const pbr = gltf.materials[0].pbrMetallicRoughness;
    const expectedGray = hexToLinearRgb(DEFAULT_MATERIAL.color);
    expect(pbr.baseColorFactor).toEqual([...expectedGray, 1]);
    expect(pbr.baseColorFactor[0]).toBeGreaterThan(0.05); // visibly not black
    expect(pbr.baseColorFactor[3]).toBe(1); // opaque, not invisible
    expect(pbr.metallicFactor).toBe(0);
    expect(gltf.materials[0].alphaMode).toBeUndefined();
  });

  it('sRGB hex converts to linear with the exact transfer function', () => {
    expect(hexToLinearRgb('#ff0000')).toEqual([1, 0, 0]);
    expect(hexToLinearRgb('#000000')).toEqual([0, 0, 0]);
    // spot value: 0x80 = 128 -> (128/255 + 0.055 / 1.055)^2.4 per sRGB
    const half = srgbChannelToLinear(128 / 255);
    expect(hexToLinearRgb('#808080')[1]).toBeCloseTo(half, 15);
    expect(half).toBeCloseTo(0.2158, 3); // known sRGB mid-gray
  });

  it('opacity < 1 sets BLEND and the base color alpha', () => {
    const gltf = parseGltf(buildGltf(scene([
      { type: 'box', name: 'glass', size: [1, 1, 1], material: { opacity: 0.25 } },
    ])).json);
    expect(gltf.materials[0].alphaMode).toBe('BLEND');
    expect(gltf.materials[0].pbrMetallicRoughness.baseColorFactor[3]).toBe(0.25);
  });

  it('identical materials are deduplicated, distinct ones are not', () => {
    const gltf = parseGltf(buildGltf(scene([
      { type: 'box', name: 'a', size: [1, 1, 1], material: { color: '#112233' } },
      { type: 'box', name: 'b', size: [1, 1, 1], material: { color: '#112233' } },
      { type: 'box', name: 'c', size: [1, 1, 1], material: { color: '#445566' } },
    ])).json);
    expect(gltf.materials.length).toBe(2);
  });

  it('flat 2D shapes are double-sided, solids are not', () => {
    const gltf = parseGltf(buildGltf(scene([
      { type: 'plane', name: 'flat', size: [1, 1] },
      { type: 'box', name: 'solid', size: [1, 1, 1] },
    ])).json);
    const flat = gltf.meshes.find((m) => m.name === 'flat');
    const solid = gltf.meshes.find((m) => m.name === 'solid');
    expect(gltf.materials[flat.primitives[0].material].doubleSided).toBe(true);
    expect(gltf.materials[solid.primitives[0].material].doubleSided).toBeUndefined();
  });
});

describe('determinism (C1) and canonical order (C16)', () => {
  // @clause C1
  it('building the same scene twice yields byte-identical JSON', () => {
    const parts = [
      { type: 'torus', name: 't', radius: 2, tube: 0.3, rotate: [15, 30, 45] },
      { type: 'polygon', name: 'p', points: [[0, 0], [2, 0], [1, 1.5]], extrude: 0.2 },
      { type: 'ref', name: 'r', file: 'sub.json' },
    ];
    const files = {
      '/m/m.json': bp('twice', parts),
      '/m/sub.json': bp('sub', [{ type: 'cone', name: 'spike', radius: 0.5, height: 1 }]),
    };
    const a = buildGltf(composeScene('/m/m.json', (p) => files[p] ?? null).root);
    const b = buildGltf(composeScene('/m/m.json', (p) => files[p] ?? null).root);
    expect(a.json).toBe(b.json);
    expect(a.stats).toEqual(b.stats);
  });

  // @clause C16
  it('top-level keys follow the fixed canonical order', () => {
    const gltf = parseGltf(buildGltf(scene([{ type: 'box', name: 'b', size: [1, 1, 1] }])).json);
    expect(Object.keys(gltf)).toEqual([
      'asset', 'scene', 'scenes', 'nodes', 'meshes', 'materials', 'accessors', 'bufferViews', 'buffers',
    ]);
  });

  // In-process golden masters: unlike the CLI golden (which spawns a child
  // process), these run the library in this process, so mutation testing
  // exercises them — they pin every serialization decision end to end.
  // @clause C1, C16
  it('showcase fixture builds byte-identically to the committed golden (in-process)', () => {
    const entry = join(here, 'fixtures', 'showcase', 'showcase.blueprint.json');
    const result = composeScene(entry, diskReader);
    expect(result.ok).toBe(true);
    const { json } = buildGltf(result.root);
    expect(json).toBe(readFileSync(join(here, 'goldens', 'showcase.gltf'), 'utf8'));
  });

  // @clause C1
  it('padding fixture (odd index bytes force alignment padding) matches its golden', () => {
    const entry = join(here, 'fixtures', 'padding', 'padding.blueprint.json');
    const result = composeScene(entry, diskReader);
    expect(result.ok).toBe(true);
    const { json } = buildGltf(result.root);
    expect(json).toBe(readFileSync(join(here, 'goldens', 'padding.gltf'), 'utf8'));
    // and the padding really happened: the triangle's 3 uint16 indices end
    // mid-word, so some later view must start on a padded offset
    const gltf = JSON.parse(json);
    const idxAcc = gltf.accessors.find((a) => a.type === 'SCALAR' && a.count === 3);
    expect(idxAcc).toBeDefined();
    const idxView = gltf.bufferViews[idxAcc.bufferView];
    expect(idxView.byteLength).toBe(6);
    const next = gltf.bufferViews.find((v) => v.byteOffset > idxView.byteOffset);
    expect(next.byteOffset).toBe(idxView.byteOffset + 8); // 6 bytes + 2 padding
  });

  it('stats census matches the scene content', () => {
    const { stats } = buildGltf(scene([
      { type: 'box', name: 'b', size: [1, 1, 1] },
      { type: 'plane', name: 'p', size: [1, 1] },
    ]));
    expect(stats).toEqual({ nodes: 3, meshes: 2, vertices: 24 + 4, triangles: 12 + 2 });
  });
});
